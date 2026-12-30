import { GameLoop } from '../src/classes/GameLoop.ts';
import { EventParser } from '../src/classes/EventParser.ts';
import { DataModel } from '../src/classes/DataModel.ts';
import { Person } from '../src/classes/Person.ts';
import { EffectFactory, ParseIssue } from '../src/classes/EffectFactory.ts';
import { LogEffect } from '../src/classes/LogEffect.ts';
import { ClearLogEffect } from '../src/classes/ClearLogEffect.ts';
import { Dialog } from '../src/classes/Dialog.ts';
import { IGameUI } from '../src/classes/UI.ts';

// The event-log-to-council effect: story events log one-line summaries with
// [log ...], the council's agenda reports them via <recentevents>, and the
// council's adjourn section empties the log with [log clear] (so the report
// covers exactly the events since the last council, and survives the agenda's
// loop-backs after each task assignment). Engine behavior only, no prose pins.

describe('[log ...] parsing', () => {

    test('[log message] parses as a LogEffect carrying the whole message', () => {
        const issues: ParseIssue[] = [];
        const effect = EffectFactory.parseEffect('log The camp finished building the shelter.', 1, issues);
        expect(issues).toEqual([]);
        expect(effect).toBeInstanceOf(LogEffect);
        expect((effect as LogEffect).getMessage()).toBe('The camp finished building the shelter.');
    });

    test('[log] with an empty message reports a parse issue', () => {
        const issues: ParseIssue[] = [];
        const effect = EffectFactory.parseEffect('log', 1, issues);
        expect(effect).toBeNull();
        expect(issues.length).toBe(1);
    });

    test('[log clear] parses as a ClearLogEffect, distinct from a message', () => {
        const issues: ParseIssue[] = [];
        const effect = EffectFactory.parseEffect('log clear', 1, issues);
        expect(issues).toEqual([]);
        expect(effect).toBeInstanceOf(ClearLogEffect);
    });

    test('all event files using [log] parse with no issues', () => {
        for (const name of ['workinprogress/council', 'runaway2', 'workinprogress/starving',
            'workinprogress/weak', 'workinprogress/completedshelter',
            'workinprogress/completedfence', 'workinprogress/completedraft']) {
            const parser = new EventParser();
            parser.parseFileSync(parser.eventPath(name));
            expect(parser.getIssues()).toEqual([]);
        }
    });
});

describe('The event log in the DataModel', () => {

    test('LogEffect stores its message; the log keeps only the last 10 entries', () => {
        const dataModel = new DataModel();
        const effect = new LogEffect('Something happened.');
        effect.takeEffect(dataModel);
        expect(dataModel.getEventLogEntries()).toEqual(['Something happened.']);

        for (let i = 1; i <= 12; i++) {
            new LogEffect('Entry ' + i + '.').takeEffect(dataModel);
        }
        const entries = dataModel.getEventLogEntries();
        expect(entries.length).toBe(10);
        expect(entries[0]).toBe('Entry 3.');
        expect(entries[9]).toBe('Entry 12.');
    });

    test('ClearLogEffect empties the log', () => {
        const dataModel = new DataModel();
        new LogEffect('One.').takeEffect(dataModel);
        new ClearLogEffect().takeEffect(dataModel);
        expect(dataModel.getEventLogEntries()).toEqual([]);
    });

    test('log entries survive save/load; an old save without eventLog restores to empty', () => {
        const dataModel = new DataModel();
        new LogEffect('Kept across days.').takeEffect(dataModel);
        const restored = DataModel.fromJSON(JSON.parse(JSON.stringify(dataModel.toJSON())));
        expect(restored.getEventLogEntries()).toEqual(['Kept across days.']);

        const saved = dataModel.toJSON();
        delete (saved as Record<string, unknown>).eventLog;
        const legacy = DataModel.fromJSON(JSON.parse(JSON.stringify(saved)) as never);
        expect(legacy.getEventLogEntries()).toEqual([]);

        // A foreign or hand-edited save may exceed the cap; the restore
        // applies the same last-10 rule as addEventLogEntry
        const oversized = dataModel.toJSON();
        oversized.eventLog = [];
        for (let i = 1; i <= 12; i++) oversized.eventLog.push('Old entry ' + i + '.');
        const trimmed = DataModel.fromJSON(JSON.parse(JSON.stringify(oversized)) as never);
        expect(trimmed.getEventLogEntries().length).toBe(10);
        expect(trimmed.getEventLogEntries()[0]).toBe('Old entry 3.');
    });

    test('role name tags are substituted at log time; an unresolved role throws', () => {
        const parser = new EventParser();
        const event = parser.parseText(
            '§1\n*E: new\nHere comes <E>.\n#2 Take them in\n\n§2\n[join E]\n[log <E> came out of the dunes and stayed with the camp.]\nIt is done.');
        expect(parser.getIssues().length).toBe(0);

        const dataModel = new DataModel();
        dataModel.addPerson(new Person('Arik', 'divinity', 'harmony', 'life'));
        dataModel.set('population', 1);

        const originalRandom = Math.random;
        Math.random = () => 0.0;
        try {
            const dialog = new Dialog(event, dataModel, { onDialogEnd: () => {}, onDialogUpdated: () => {} });
            dialog.start();
            const newcomer = dialog.getPersonForRole('E')!;
            expect(newcomer).toBeDefined();
            dialog.dialogChoiceSelected(dialog.getCurrentChoices()[0]);

            const entries = dataModel.getEventLogEntries();
            expect(entries.length).toBe(1);
            expect(entries[0]).toContain(newcomer.getName());
            expect(entries[0]).not.toContain('<E>');
        } finally {
            Math.random = originalRandom;
        }

        const unresolved = new LogEffect('<E> fails.');
        expect(() => unresolved.takeEffect(new DataModel(), {
            getPersonForRole: () => undefined
        } as never)).toThrow();
    });
});

describe('The council recent-events report', () => {

    const newCouncilLoop = (): GameLoop => {
        const gameLoop = new GameLoop({ show: () => {} } as IGameUI);
        const dataModel = gameLoop.getDataModel();
        dataModel.set('currentDay', 1);
        dataModel.set('population', 5);
        dataModel.set('food', 10);
        return gameLoop;
    };

    const playCouncil = (gameLoop: GameLoop, pickFragment: string): void => {
        const dialog = gameLoop.getCurrentDialog()!;
        const choice = dialog.getCurrentChoices().find(c => c.getText().includes(pickFragment))!;
        expect(choice).toBeDefined();
        gameLoop.dialogChoiceSelected(choice);
    };

    const startCouncil = async (gameLoop: GameLoop): Promise<void> => {
        const event = await gameLoop.getParser().loadEvent('workinprogress/council');
        expect(gameLoop.getParser().getIssues().length).toBe(0);
        gameLoop.addEvent(event, gameLoop.getDataModel().getCurrentDay());
        gameLoop.next();
        expect(gameLoop.getCurrentDialog()).not.toBeNull();
    };

    test('an empty log renders the nothing-happened arm; a logged entry renders in the report', async () => {
        const gameLoop = newCouncilLoop();
        await startCouncil(gameLoop);
        let text = gameLoop.getCurrentDialog()!.getCurrentText();
        expect(text).toContain('little has happened');
        expect(text).not.toMatch(/<[^>]+>/); // no raw tags leak
        expect(text).not.toContain('ERROR');

        gameLoop.getDataModel().addEventLogEntry('A visitor came and went.');
        text = gameLoop.getCurrentDialog()!.getCurrentText();
        expect(text).toContain('A visitor came and went.');
        gameLoop.endCurrentDialog();
    });

    test('a task assignment loops back to the agenda WITHOUT clearing the log', async () => {
        const gameLoop = newCouncilLoop();
        gameLoop.getDataModel().addEventLogEntry('Something to report still.');
        await startCouncil(gameLoop);

        playCouncil(gameLoop, 'Scavenging');     // agenda -> §5 (who forages)
        const forager = gameLoop.getCurrentDialog()!.getCurrentChoices()[0];
        gameLoop.dialogChoiceSelected(forager);    // §5's person choices are rendered names
        playCouncil(gameLoop, 'Back to business');  // §7 -> back to §1

        const text = gameLoop.getCurrentDialog()!.getCurrentText();
        expect(text).toContain('Something to report still.');
        expect(gameLoop.getDataModel().getEventLogEntries()).toEqual(['Something to report still.']);
        gameLoop.endCurrentDialog();
    });

    test('adjourning the council clears the log', async () => {
        const gameLoop = newCouncilLoop();
        gameLoop.getDataModel().addEventLogEntry('Reported at this council.');
        await startCouncil(gameLoop);
        playCouncil(gameLoop, 'Nothing. All is good.'); // agenda -> §6 adjourn

        expect(gameLoop.getDataModel().getEventLogEntries()).toEqual([]);
        gameLoop.endCurrentDialog();
    });

    test('a played event logs its outcome, the next council reports it, and adjourn clears it', async () => {
        const gameLoop = newCouncilLoop();
        const dataModel = gameLoop.getDataModel();

        // Play the runaway2 event and send the newcomer back with the father:
        // the reject ending logs the visit with the generated name substituted in
        const runaway = await gameLoop.getParser().loadEvent('runaway2');
        gameLoop.addEvent(runaway, dataModel.getCurrentDay());
        gameLoop.next();
        const pick = (fragment: string): void => {
            const choice = gameLoop.getCurrentDialog()!.getCurrentChoices()
                .find(c => c.getText().includes(fragment))!;
            expect(choice).toBeDefined();
            gameLoop.dialogChoiceSelected(choice);
        };
        pick('Why are you here?');
        pick("Let's have a word with Tyrolf");
        pick('Head back to camp');
        pick('Send');
        gameLoop.endCurrentDialog();

        const entries = dataModel.getEventLogEntries();
        expect(entries.length).toBe(1);
        expect(entries[0]).toContain('asking for shelter');
        expect(entries[0]).not.toContain('<E>');
        expect(entries[0]).not.toContain('ERROR');

        // The next council reports the logged event
        await startCouncil(gameLoop);
        const report = gameLoop.getCurrentDialog()!.getCurrentText();
        expect(report).toContain('asking for shelter');
        playCouncil(gameLoop, 'Nothing. All is good.');
        expect(dataModel.getEventLogEntries()).toEqual([]);
        gameLoop.endCurrentDialog();

        // And a later council, with nothing logged since, reports quiet days
        dataModel.set('currentDay', dataModel.getCurrentDay() + 10);
        await startCouncil(gameLoop);
        expect(gameLoop.getCurrentDialog()!.getCurrentText()).toContain('little has happened');
        gameLoop.endCurrentDialog();
    });
});

