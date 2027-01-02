import { GameLoop } from '../src/classes/GameLoop.ts';
import { DataModel } from '../src/classes/DataModel.ts';
import { Person } from '../src/classes/Person.ts';
import { EventParser } from '../src/classes/EventParser.ts';
import { Dialog } from '../src/classes/Dialog.ts';

// Engine-triggered starvation and low-health events: when the camp starves
// (food below what the population needs) or a character is first demoted to
// rest by health (their forced-rest threshold), the engine itself schedules
// the matching story event (workinprogress/starving, workinprogress/weak)
// for that same day. Episode semantics: each fires once per contiguous
// episode, so a camp that starves every day sees the event only on the first
// starving day. The weak trigger carries the day's demotions (person + the
// task they were doing, worst off first), and GameLoop binds them to the
// event's roles: A is the collapsed person, B the second one if two went
// down the same day (pinned unbound otherwise). The engine also remembers
// each demoted person's former task, so they return to it automatically once
// fit again (a player assignment always wins).
// Engine behavior only: choices are picked structurally (by index), never by
// authored prose, and no assertion reads event text.
describe('Engine-triggered starvation and low-health events', () => {

    // A camp of five that cannot feed itself (population 5 needs 1 food a day)
    const starvingModel = (food = 0): DataModel => {
        const model = new DataModel();
        model.set('population', 5);
        model.set('food', food);
        return model;
    };

    test('the first starving day queues exactly one starving trigger', () => {
        const model = starvingModel(0);
        model.updateDailyResources();
        expect(model.consumePendingTriggers())
            .toEqual([{ eventName: 'workinprogress/starving' }]);
    });

    test('a second consecutive starving day queues nothing new', () => {
        const model = starvingModel(0);
        model.updateDailyResources();
        model.consumePendingTriggers();
        model.updateDailyResources();
        expect(model.consumePendingTriggers()).toEqual([]);
    });

    test('a well-fed day ends the episode and a later starving day re-triggers', () => {
        const model = starvingModel(0);
        model.updateDailyResources();
        model.consumePendingTriggers();

        // Well-fed day (1 food >= 1 needed): the episode ends
        model.set('food', 1);
        model.updateDailyResources();
        expect(model.consumePendingTriggers()).toEqual([]);

        // The next starving day is a new episode and announces again
        model.set('food', 0);
        model.updateDailyResources();
        expect(model.consumePendingTriggers())
            .toEqual([{ eventName: 'workinprogress/starving' }]);
    });

    test('a well-fed camp never queues a starving trigger', () => {
        const model = starvingModel(3);
        model.updateDailyResources();
        model.updateDailyResources();
        expect(model.consumePendingTriggers()).toEqual([]);
    });

    describe('low-health (weak) trigger', () => {
        // A default cast member is demoted to rest at health fraction 0.25
        test('a health demotion to forced rest queues one weak trigger carrying the demotion', () => {
            const model = new DataModel();
            const worker = new Person('Weka', 'life', 'magic', 'harmony');
            model.addPerson(worker);
            model.assignPersonToTask('Weka', 'scavenge');
            worker.setHealth(20); // below the 0.25 forced-rest threshold

            model.updateDailyResources();

            expect(model.getTaskForPerson('Weka')).toBe('rest');
            const triggers = model.consumePendingTriggers();
            expect(triggers.length).toBe(1);
            expect(triggers[0].eventName).toBe('workinprogress/weak');
            expect(triggers[0].demotions).toEqual([{ person: 'Weka', formerTask: 'scavenge' }]);
        });

        test('a person already resting never queues the weak trigger', () => {
            const model = new DataModel();
            const worker = new Person('Weka', 'life', 'magic', 'harmony');
            model.addPerson(worker);
            model.assignPersonToTask('Weka', 'rest');
            worker.setHealth(20); // below the threshold, but already resting

            model.updateDailyResources();

            expect(model.getTaskForPerson('Weka')).toBe('rest');
            expect(model.consumePendingTriggers()).toEqual([]);
        });

        test('the demotion payload is ordered by health ascending, ties by cast order', () => {
            const model = new DataModel();
            const first = new Person('Alpha', 'life', 'magic', 'harmony');
            const second = new Person('Beta', 'life', 'magic', 'harmony');
            const third = new Person('Gamma', 'life', 'magic', 'harmony');
            model.addPerson(first);
            model.addPerson(second);
            model.addPerson(third);
            model.assignPersonToTask('Alpha', 'scavenge');
            model.assignPersonToTask('Beta', 'woodcutting');
            model.assignPersonToTask('Gamma', 'scavenge');
            second.setHealth(10); // worst off
            first.setHealth(20);  // and Gamma (tie at 20) is later in cast order
            third.setHealth(20);

            model.updateDailyResources();

            const triggers = model.consumePendingTriggers();
            expect(triggers.length).toBe(1);
            expect(triggers[0].eventName).toBe('workinprogress/weak');
            expect(triggers[0].demotions).toEqual([
                { person: 'Beta', formerTask: 'woodcutting' },
                { person: 'Alpha', formerTask: 'scavenge' },
                { person: 'Gamma', formerTask: 'scavenge' }
            ]);
        });

        test('recovery above the threshold ends the episode; a relapse re-triggers', () => {
            const model = new DataModel();
            const worker = new Person('Weka', 'life', 'magic', 'harmony');
            model.addPerson(worker);
            model.assignPersonToTask('Weka', 'scavenge');
            worker.setHealth(20);

            model.updateDailyResources();
            model.consumePendingTriggers();

            // Recover (rest heals), go back to work: the episode ends
            worker.setHealth(80);
            model.assignPersonToTask('Weka', 'scavenge');
            model.updateDailyResources();
            expect(model.consumePendingTriggers()).toEqual([]);

            // Collapse again: a new episode announces again
            worker.setHealth(20);
            model.assignPersonToTask('Weka', 'scavenge');
            model.updateDailyResources();
            const triggers = model.consumePendingTriggers();
            expect(triggers.length).toBe(1);
            expect(triggers[0].eventName).toBe('workinprogress/weak');
        });

        test('a healthy benched builder demotion does not queue the weak trigger', () => {
            const model = new DataModel();
            const builder = new Person('Bodil', 'life', 'magic', 'harmony');
            model.addPerson(builder);
            // Nothing is under construction, so the build task cannot be performed
            model.assignPersonToTask('Bodil', 'build');

            model.updateDailyResources();

            expect(model.getTaskForPerson('Bodil')).toBe('rest');
            expect(model.consumePendingTriggers()).toEqual([]);
        });

        test('a healthy cast working valid tasks queues nothing', () => {
            const model = new DataModel();
            const worker = new Person('Weka', 'life', 'magic', 'harmony');
            model.addPerson(worker);
            model.assignPersonToTask('Weka', 'scavenge');

            model.updateDailyResources();

            expect(model.consumePendingTriggers()).toEqual([]);
        });

        describe('former-task memory (auto-return to work)', () => {
            test('a health demotion remembers the abandoned task', () => {
                const model = new DataModel();
                const worker = new Person('Weka', 'life', 'magic', 'harmony');
                model.addPerson(worker);
                model.assignPersonToTask('Weka', 'woodcutting');
                worker.setHealth(20);

                model.updateDailyResources();

                expect(model.getTaskForPerson('Weka')).toBe('rest');
                expect(model.getFormerTaskForPerson('Weka')).toBe('woodcutting');
            });

            test('a fit-again person still resting returns to the remembered task', () => {
                const model = new DataModel();
                const worker = new Person('Weka', 'life', 'magic', 'harmony');
                model.addPerson(worker);
                model.assignPersonToTask('Weka', 'woodcutting');
                worker.setHealth(20);

                model.updateDailyResources(); // demoted, memory recorded
                expect(model.getTaskForPerson('Weka')).toBe('rest');

                // The next update finds them fit again and still resting
                worker.setHealth(80);
                model.updateDailyResources();

                expect(model.getTaskForPerson('Weka')).toBe('woodcutting');
                expect(model.getFormerTaskForPerson('Weka')).toBeNull(); // memory used up
            });

            test('a player assignment always wins over the remembered task', () => {
                const model = new DataModel();
                const worker = new Person('Weka', 'life', 'magic', 'harmony');
                model.addPerson(worker);
                model.assignPersonToTask('Weka', 'woodcutting');
                worker.setHealth(20);

                model.updateDailyResources(); // demoted, memory recorded

                // The player decides otherwise while the person recovers
                worker.setHealth(80);
                model.assignPersonToTask('Weka', 'scavenge');
                model.updateDailyResources();

                expect(model.getTaskForPerson('Weka')).toBe('scavenge');
                expect(model.getFormerTaskForPerson('Weka')).toBeNull(); // memory dropped
            });

            test('the former-task memory survives a save and restore', () => {
                const model = new DataModel();
                const worker = new Person('Weka', 'life', 'magic', 'harmony');
                model.addPerson(worker);
                model.assignPersonToTask('Weka', 'woodcutting');
                worker.setHealth(20);
                model.updateDailyResources();
                expect(model.getFormerTaskForPerson('Weka')).toBe('woodcutting');

                const restored = DataModel.fromJSON(JSON.parse(JSON.stringify(model.toJSON())) as any);
                expect(restored.getFormerTaskForPerson('Weka')).toBe('woodcutting');

                // And the restored memory still resumes work
                restored.getPersonByName('Weka')!.setHealth(80);
                restored.updateDailyResources();
                expect(restored.getTaskForPerson('Weka')).toBe('woodcutting');
            });
        });
    });

    describe('GameLoop wiring', () => {
        // A working camp with one exhausted woodcutter (health below the
        // forced-rest threshold), by name: the default cast's first member
        const campWithExhausted = (health = 20): { gameLoop: GameLoop; name: string } => {
            const gameLoop = new GameLoop();
            const model = gameLoop.getDataModel();
            const worker = model.getCast()[0];
            model.assignPersonToTask(worker.getName(), 'woodcutting');
            worker.setHealth(health);
            return { gameLoop, name: worker.getName() };
        };

        test('advanceDay on a starving camp schedules the starving event due today and it plays', () => {
            const gameLoop = new GameLoop();
            const model = gameLoop.getDataModel();
            model.set('population', 5);
            model.set('food', 0);

            gameLoop.advanceDay();

            expect(gameLoop.getEventQueue())
                .toEqual([{ day: 1, eventName: 'workinprogress/starving' }]);

            gameLoop.next();
            const dialog = gameLoop.getCurrentDialog();
            expect(dialog).not.toBeNull();
            const text = dialog!.getCurrentText();
            expect(text).not.toMatch(/<[^>]+>/); // no raw tags leak into prose
            expect(text).not.toContain('ERROR');
            expect(dialog!.getCurrentChoices().length).toBe(2);
        });

        test('the second starving day schedules no new event', () => {
            const gameLoop = new GameLoop();
            const model = gameLoop.getDataModel();
            model.set('population', 5);
            model.set('food', 0);

            gameLoop.advanceDay();
            gameLoop.next();
            gameLoop.endCurrentDialog();

            gameLoop.advanceDay();
            expect(gameLoop.getEventQueue()).toEqual([]);
        });

        test('the council choice (choices[0]) chains the council meeting for the same day', () => {
            const gameLoop = new GameLoop();
            const model = gameLoop.getDataModel();
            model.set('population', 5);
            model.set('food', 0);

            gameLoop.advanceDay();
            gameLoop.next();
            const dialog = gameLoop.getCurrentDialog()!;
            const councilChoice = dialog.getCurrentChoices()[0];

            gameLoop.dialogChoiceSelected(councilChoice);
            expect(gameLoop.getCurrentDialog()!.getCurrentChoices()).toEqual([]);
            expect(gameLoop.getEventQueue())
                .toEqual([{ day: 1, eventName: 'workinprogress/council' }]);

            gameLoop.endCurrentDialog();
            const councilDialog = gameLoop.getCurrentDialog();
            expect(councilDialog).not.toBeNull();
            expect(councilDialog!.getCurrentText()).not.toContain('ERROR');
        });

        test('the leave-it choice (choices[1]) ends without scheduling anything new', () => {
            const gameLoop = new GameLoop();
            const model = gameLoop.getDataModel();
            model.set('population', 5);
            model.set('food', 0);

            gameLoop.advanceDay();
            gameLoop.next();
            const dialog = gameLoop.getCurrentDialog()!;
            const laterChoice = dialog.getCurrentChoices()[1];

            gameLoop.dialogChoiceSelected(laterChoice);
            expect(gameLoop.getCurrentDialog()!.getCurrentChoices()).toEqual([]);
            gameLoop.endCurrentDialog();
            expect(gameLoop.getCurrentDialog()).toBeNull();
            expect(gameLoop.getEventQueue()).toEqual([]);
        });

        test('a collapse schedules weak due today, and role A is bound to the collapsed person', () => {
            const { gameLoop, name } = campWithExhausted();
            gameLoop.advanceDay();

            expect(gameLoop.getEventQueue()[0].eventName).toBe('workinprogress/weak');
            expect(gameLoop.getEventQueue()[0].roleBindings)
                .toEqual([{ role: 'A', person: name }, { role: 'B', person: null }]);

            gameLoop.next();
            const dialog = gameLoop.getCurrentDialog()!;
            expect(dialog.getPersonForRole('A')!.getName()).toBe(name);
            // Single collapse: B is pinned unbound, so B's prose stays hidden
            expect(dialog.getPersonForRole('B')).toBeUndefined();

            const text = dialog.getCurrentText();
            expect(text).not.toMatch(/<[^>]+>/); // no raw tags (the B arm is gone)
            expect(text).not.toContain('ERROR');
            // The abandoned work is named truthfully (<A task original>)
            expect(text).toContain('cutting wood');
            // The log line names the collapsed person
            expect(gameLoop.getDataModel().getEventLogEntries()[0]).toContain(name);
        });

        test('two collapses the same day bind A to the worst off and B to the second', () => {
            const gameLoop = new GameLoop();
            const model = gameLoop.getDataModel();
            const [first, second] = model.getCast();
            model.assignPersonToTask(first.getName(), 'woodcutting');
            model.assignPersonToTask(second.getName(), 'scavenge');
            second.setHealth(10); // worst off -> role A
            first.setHealth(20); // second -> role B

            gameLoop.advanceDay();
            expect(gameLoop.getEventQueue()[0].roleBindings)
                .toEqual([{ role: 'A', person: second.getName() }, { role: 'B', person: first.getName() }]);

            gameLoop.next();
            const dialog = gameLoop.getCurrentDialog()!;
            expect(dialog.getPersonForRole('A')!.getName()).toBe(second.getName());
            expect(dialog.getPersonForRole('B')!.getName()).toBe(first.getName());

            // Both collapsed persons are named; the B arm of the prose shows
            const text = dialog.getCurrentText();
            expect(text).toContain(second.getName());
            expect(text).not.toMatch(/<[^>]+>/);
            expect(text).not.toContain('ERROR');
        });

        test('the weak event with no engine bindings still resolves its roles by scoring', () => {
            // An old-style trigger without a payload: nothing breaks, the
            // roles fall back to today's role scoring.
            const parser = new EventParser();
            const event = parser.parseFileSync(parser.eventPath('workinprogress/weak'));
            const model = new DataModel();
            for (const person of [new Person('Ada', 'life', 'magic', 'harmony'),
                                  new Person('Bea', 'life', 'magic', 'harmony')]) {
                model.addPerson(person);
            }
            const dialog = new Dialog(event, model, { onDialogEnd: () => {}, onDialogUpdated: () => {} });
            dialog.start();
            const text = dialog.getCurrentText();
            expect(text).not.toContain('ERROR');
            expect(dialog.getCurrentChoices().length).toBe(2);
        });
    });

    describe('person-task substitutions and person-stat conditions', () => {
        const parseDialog = (text: string, model: DataModel,
                             bindings?: { role: string; person: string | null }[]): Dialog => {
            const parser = new EventParser();
            const event = parser.parseText(text, 'inline');
            expect(parser.getIssues()).toEqual([]);
            const dialog = new Dialog(event, model, { onDialogEnd: () => {}, onDialogUpdated: () => {} }, bindings);
            dialog.start();
            return dialog;
        };

        const twoPersonModel = (): DataModel => {
            const model = new DataModel();
            const ada = new Person('Ada', 'life', 'magic', 'harmony');
            const bea = new Person('Bea', 'life', 'magic', 'harmony');
            model.addPerson(ada);
            model.addPerson(bea);
            model.assignPersonToTask('Ada', 'fishing');
            model.assignPersonToTask('Bea', 'woodcutting');
            return model;
        };

        test('<A task> renders the bound person\'s current task as prose', () => {
            const model = twoPersonModel();
            const dialog = parseDialog('*A:\n\n*B:\n\n§1\nAda is <A task> and Bea is <B task>.\n', model,
                [{ role: 'A', person: 'Ada' }, { role: 'B', person: 'Bea' }]);
            expect(dialog.getCurrentText()).toBe('Ada is fishing and Bea is cutting wood.');
        });

        test('<A working> is the same tag, and an unbound role keeps the tag visible', () => {
            const model = twoPersonModel();
            const dialog = parseDialog('*A:\n\n§1\nAda is <A working>. The other: <C working>.\n', model,
                [{ role: 'A', person: 'Ada' }]);
            expect(dialog.getCurrentText()).toBe('Ada is fishing. The other: <C working>.');
        });

        test('<A task original> renders the remembered former task, falling back to the current one', () => {
            const model = twoPersonModel();
            model.assignPersonToTask('Ada', 'woodcutting');
            const ada = model.getPersonByName('Ada')!;
            ada.setHealth(20);
            model.updateDailyResources(); // demoted: former task = woodcutting
            expect(model.getFormerTaskForPerson('Ada')).toBe('woodcutting');

            const dialog = parseDialog('*A:\n\n§1\nAda was <A task original>.\n', model,
                [{ role: 'A', person: 'Ada' }]);
            expect(dialog.getCurrentText()).toBe('Ada was cutting wood.');

            // Bea has no memory: the current task renders instead
            const dialog2 = parseDialog('*B:\n\n§1\nBea was <B task original>.\n', model,
                [{ role: 'B', person: 'Bea' }]);
            expect(dialog2.getCurrentText()).toBe('Bea was cutting wood.');
        });

        test('person stat conditions use >= semantics; unbound roles render nothing', () => {
            const model = twoPersonModel();
            const ada = model.getPersonByName('Ada')!;
            ada.setHealth(30);
            const dialog = parseDialog(
                '*A:\n\n*B:\n\n§1\n<A health 25?strong;weak>|<A attitude 50?devoted;grudging>|<A injured?down;>|<B injured?down;>\n',
                model, [{ role: 'A', person: 'Ada' }]);
            // A bound at health 30 (>= 25, attitude 50): strong, devoted, not injured.
            // B unbound: its whole tag renders empty (the engine's unbound-role rule)
            expect(dialog.getCurrentText()).toBe('strong|devoted||');

            // A bound but badly hurt: the false arm renders, injured shows
            ada.setHealth(10);
            const dialog2 = parseDialog(
                '*A:\n\n§1\n<A health 25?strong;weak>|<A injured?down;>\n',
                model, [{ role: 'A', person: 'Ada' }]);
            expect(dialog2.getCurrentText()).toBe('weak|down');
        });

        test('an injured bound person satisfies the injured condition and gates a choice', () => {
            const model = twoPersonModel();
            const bea = model.getPersonByName('Bea')!;
            bea.setHealth(20);
            model.assignPersonToTask('Bea', 'rest');
            const dialog = parseDialog(
                '*A:\n\n*B:\n\n§1\nText.\n#2 (B injured?) Only when B is down\n#3 Always here\n',
                model, [{ role: 'A', person: 'Ada' }, { role: 'B', person: 'Bea' }]);
            expect(dialog.getCurrentText()).toBe('Text.');
            expect(dialog.getCurrentChoices().length).toBe(2);

            // With B unbound (single-injury case) the gated choice hides
            const dialog2 = parseDialog(
                '*A:\n\n*B:\n\n§1\nText.\n#2 (B injured?) Only when B is down\n#3 Always here\n',
                model, [{ role: 'A', person: 'Ada' }, { role: 'B', person: null }]);
            expect(dialog2.getCurrentChoices().length).toBe(1);
        });
    });

    test('episode flags are transient and never serialized', () => {
        const model = starvingModel(0);
        model.updateDailyResources();
        expect(model.consumePendingTriggers().length).toBe(1);

        const saved = JSON.stringify(model.toJSON());
        expect(saved).not.toContain('pendingTriggers');
        expect(saved).not.toContain('starvingEpisodeAnnounced');
        expect(saved).not.toContain('weakEpisodeAnnounced');

        // A restored model starts unannounced: the next starving day re-triggers
        const restored = DataModel.fromJSON(JSON.parse(saved) as any);
        restored.set('population', 5);
        restored.set('food', 0);
        restored.updateDailyResources();
        expect(restored.consumePendingTriggers())
            .toEqual([{ eventName: 'workinprogress/starving' }]);
    });
});
