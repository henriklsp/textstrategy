import { GameLoop } from '../src/classes/GameLoop.ts';
import { EventParser } from '../src/classes/EventParser.ts';
import { DataModel } from '../src/classes/DataModel.ts';
import { Person } from '../src/classes/Person.ts';
import { PersonSelection } from '../src/classes/PersonSelection.ts';
import { NamePool } from '../src/classes/NamePool.ts';
import { JoinEffect } from '../src/classes/JoinEffect.ts';
import { Dialog } from '../src/classes/Dialog.ts';
import { IGameUI } from '../src/classes/UI.ts';

// The generated-character join event (population growth, first slice):
// *E: new role lines create a fresh Person instead of scoring the cast,
// and the [join E] effect adds that person to the group (cast + population).
// The tyrolfenemy bool is set by every outcome that leaves Tyrolf alive
// and angry (runaway2 §27, §51, §53, §63, §65, §70): all outcomes except the
// unstopped murder (§64, he is dead), the successful bribe (§61, he leaves
// paid) and the reject (§41, he leaves with his child).
// Engine behavior only, no prose assertions.

describe('Generated-character roles (*E: new)', () => {

    test('"E: new" parses as a traitless generated role', () => {
        const selection = PersonSelection.parse('E: new')!;
        expect(selection).not.toBeNull();
        expect(selection.isGeneratedRole()).toBe(true);
        expect(selection.getSetTraits()).toEqual([]);
        expect(selection.isTaskBased()).toBe(false);
    });

    test('"E: new -life" and "E: new life, harmony" carry the set traits with signs', () => {
        const negative = PersonSelection.parse('E: new -life')!;
        expect(negative.isGeneratedRole()).toBe(true);
        expect(negative.getSetTraits().map(t => [t.traitName, t.isNegative]))
            .toEqual([['life', true]]);

        const mixed = PersonSelection.parse('E: new life, -harmony')!;
        expect(mixed.getSetTraits().map(t => [t.traitName, t.isNegative]))
            .toEqual([['life', false], ['harmony', true]]);
    });

    test('existing role parsing is untouched: normal roles are not generated', () => {
        const trait = PersonSelection.parse('A: magic')!;
        expect(trait.isGeneratedRole()).toBe(false);
        expect(trait.getTraitRequirements().map(t => t.traitName)).toEqual(['magic']);

        const task = PersonSelection.parse('A: scavenge')!;
        expect(task.isGeneratedRole()).toBe(false);
        expect(task.isTaskBased()).toBe(true);

        const traitless = PersonSelection.parse('D:')!;
        expect(traitless.isGeneratedRole()).toBe(false);
        expect(traitless.getTraitRequirements()).toEqual([]);
    });

    test('a generated role resolves to a fresh Person, never a cast member', () => {
        const parser = new EventParser();
        const event = parser.parseText(
            '§1\n*E: new -life\nHere comes <E>.\n#2 Take them in\n\n§2\n[join E]\nDone.');
        expect(parser.getIssues().length).toBe(0);

        const dataModel = new DataModel();
        dataModel.addPerson(new Person('Arik', 'divinity', 'harmony', 'life'));
        dataModel.set('population', 1);

        // Deterministic generation: always the male name pool, always the first pick
        const originalRandom = Math.random;
        Math.random = () => 0.0;
        try {
            const dialog = new Dialog(event, dataModel, { onDialogEnd: () => {}, onDialogUpdated: () => {} });
            dialog.start();

            const person = dialog.getPersonForRole('E')!;
            expect(person).toBeDefined();
            expect(dataModel.getCast().some(p => p.getName() === person.getName())).toBe(false);
            expect(person.getGender()).toBe('male');
            expect(person.getTraitType('life')).toBe('negative');

            const text = dialog.getCurrentText();
            expect(text).toContain(person.getName());
            expect(text).not.toMatch(/<[^>]+>/); // no raw tags leak
            expect(text).not.toContain('ERROR');
        } finally {
            Math.random = originalRandom;
        }
    });
});

describe('The [join E] effect', () => {

    test('joining adds the newcomer to the cast and grows the population by one', async () => {
        const gameLoop = new GameLoop({ show: () => {} } as IGameUI);
        const dataModel = gameLoop.getDataModel();
        dataModel.set('currentDay', 1);
        dataModel.set('population', 5);
        dataModel.set('food', 10);
        const event = await gameLoop.getParser().loadEvent('runaway2');
        expect(gameLoop.getParser().getIssues().length).toBe(0);

        const castBefore = dataModel.getCast().length;
        // The camp's harmony character is displeased at not helping
        const harmonyBefore = dataModel.getCast()
            .find(p => p.hasPositiveTrait('harmony'))!.getAttitude();
        gameLoop.addEvent(event, 1);
        gameLoop.next();
        const pick = (fragment: string): void => {
            const choice = gameLoop.getCurrentDialog()!.getCurrentChoices()
                .find(c => c.getText().includes(fragment))!;
            expect(choice).toBeDefined();
            gameLoop.dialogChoiceSelected(choice);
        };
        // §1 arrival -> questions -> the search -> Tyrolf arrives at the camp
        pick('Why are you here?');
        pick("Let's have a word with Tyrolf");
        pick('Head back to camp');

        // Refuse the runaway: nothing changes except the harmony voice's mood
        pick('Send');
        expect(gameLoop.getCurrentDialog()!.getCurrentChoices()).toEqual([]); // choiceless ending
        gameLoop.endCurrentDialog();
        expect(dataModel.getCast().length).toBe(castBefore);
        expect(dataModel.get('population')).toBe(5);
        expect(dataModel.isSet('tyrolfenemy')).toBe(false);
        const harmonyAfter = dataModel.getCast()
            .find(p => p.hasPositiveTrait('harmony'))!.getAttitude();
        expect(harmonyAfter).toBe(harmonyBefore - 3);
    });

    test('the accepted runaway joins: cast +1, population +1, and both survive save/load', async () => {
        const gameLoop = new GameLoop({ show: () => {} } as IGameUI);
        const dataModel = gameLoop.getDataModel();
        dataModel.set('currentDay', 1);
        dataModel.set('population', 5);
        dataModel.set('food', 10);
        dataModel.set('weapons', 1); // the armed threat can succeed
        const event = await gameLoop.getParser().loadEvent('runaway2');
        gameLoop.addEvent(event, 1);
        gameLoop.next();

        const castBefore = dataModel.getCast().length;
        const pick = (fragment: string): void => {
            const choice = gameLoop.getCurrentDialog()!.getCurrentChoices()
                .find(c => c.getText().includes(fragment))!;
            expect(choice).toBeDefined();
            gameLoop.dialogChoiceSelected(choice);
        };
        pick('Why are you here?');
        pick("Let's have a word with Tyrolf");
        pick('Head back to camp');
        pick('Stand between');
        pick('Threaten');
        pick('Raise your weapon'); // weapons 1 path

        // The intimidation-success section joins the runaway; the old man
        // leaves humiliated and grudging, so the grudge bool is set
        expect(dataModel.getCast().length).toBe(castBefore + 1);
        expect(dataModel.get('population')).toBe(6);
        expect(dataModel.isSet('tyrolfenemy')).toBe(true);
        expect(gameLoop.getCurrentDialog()!.getCurrentChoices()).toEqual([]);

        // The newcomer persists through serialization
        const saved = JSON.stringify(dataModel.toJSON());
        const restored = DataModel.fromJSON(JSON.parse(saved) as any);
        expect(restored.getCast().length).toBe(castBefore + 1);
        expect(restored.get('population')).toBe(6);
        expect(saved).toContain(dataModel.getCast()[castBefore].getName());
    });

    test('joinGroup throws on a duplicate name instead of corrupting the cast', () => {
        const dataModel = new DataModel();
        dataModel.addPerson(new Person('Arik', 'divinity', 'harmony', 'life'));
        dataModel.set('population', 1);
        expect(() => dataModel.joinGroup(new Person('Arik'))).toThrow();
        expect(dataModel.getCast().length).toBe(1);
        expect(dataModel.get('population')).toBe(1);
    });

    test('the join effect surfaces an unresolved role as an error, never a silent no-op', () => {
        const dataModel = new DataModel();
        dataModel.set('population', 1);
        expect(() => new JoinEffect('E').takeEffect(dataModel, undefined)).toThrow();
    });

    test('an exhausted name pool falls back to a distinguishing suffix instead of throwing', () => {
        const maleNames: string[] = (NamePool as any).maleNames;
        const cast = maleNames.map(name => new Person(name));
        // Deterministic: force the male pool, which is fully taken
        const originalRandom = Math.random;
        Math.random = () => 0.0;
        try {
            const person = NamePool.generate([], cast);
            expect(person.getName()).toContain('the Younger');
            expect(person.getName().length).toBeGreaterThan(0);
        } finally {
            Math.random = originalRandom;
        }
    });
});

describe('Runaway event outcomes', () => {
    const ui: IGameUI = { show: () => {} };
    let gameLoop: GameLoop;
    let dataModel: DataModel;
    const pick = (fragment: string): void => {
        const choice = gameLoop.getCurrentDialog()!.getCurrentChoices()
            .find(c => c.getText().includes(fragment))!;
        expect(choice).toBeDefined();
        gameLoop.dialogChoiceSelected(choice);
    };

    beforeEach(async () => {
        gameLoop = new GameLoop(ui);
        dataModel = gameLoop.getDataModel();
        dataModel.set('currentDay', 1);
        dataModel.set('population', 5);
        dataModel.set('food', 10);
        const event = await gameLoop.getParser().loadEvent('runaway2');
        gameLoop.addEvent(event, 1);
        gameLoop.next();
        // Walk the arrival: questions, the search for Tyrolf, then his arrival
        pick('Why are you here?');
        pick("Let's have a word with Tyrolf");
        pick('Head back to camp');
        pick('Stand between');
    });

    test('unarmed threat: the fists path ends in the fight, a new enemy, and the runaway joins', () => {
        dataModel.set('weapons', 0);
        pick('Threaten');
        // Unarmed: the weapon choice is hidden, fists and reason remain
        const choices = gameLoop.getCurrentDialog()!.getCurrentChoices().map(c => c.getText());
        expect(choices.length).toBe(2);
        pick('fists');
        pick('Fight him');

        expect(dataModel.isSet('tyrolfenemy')).toBe(true);
        expect(dataModel.getCast().length).toBe(6); // default cast of five + the runaway
        expect(dataModel.get('population')).toBe(6);

        // The harmony defender is injured past the forced-rest threshold,
        // so the engine's weak trigger fires on the next daily update
        const bearfriends = dataModel.getCast().filter(p => p.hasPositiveTrait('harmony'));
        expect(bearfriends.length).toBeGreaterThan(0);
        const injured = bearfriends.find(p => p.getHealth() < 100)!;
        expect(injured).toBeDefined();
        expect(injured.getHealthFraction()).toBeLessThanOrEqual(0.25);

        // The weak event fires when the injured character is demoted from
        // their assigned task by the daily update (a working camp)
        dataModel.assignPersonToTask(injured.getName(), 'scavenge');
        gameLoop.advanceDay();
        const dueWeak = gameLoop.getEventQueue().some(e => e.day === 2 && e.eventName === 'workinprogress/weak');
        expect(dueWeak).toBe(true);
    });

    test('successful bribery costs BOTH silver and food, and the runaway joins', () => {
        dataModel.set('silver', 3);
        dataModel.set('food', 5);
        pick('Offer');
        // silver 2+ : only the full-price bribe is offered
        const choices = gameLoop.getCurrentDialog()!.getCurrentChoices().map(c => c.getText());
        expect(choices.length).toBe(1);
        pick('Count out two silver coins');
        expect(dataModel.get('silver')).toBe(1);
        expect(dataModel.get('food')).toBe(3);
        expect(dataModel.getCast().length).toBe(6);
        expect(dataModel.get('population')).toBe(6);
        // He leaves paid and satisfied: no grudge
        expect(dataModel.isSet('tyrolfenemy')).toBe(false);
        expect(gameLoop.getCurrentDialog()!.getCurrentChoices()).toEqual([]);
    });

    test('failed bribery: minor injury only, no weak trigger on the next day', () => {
        dataModel.set('silver', 0);
        dataModel.set('food', 5);
        pick('Offer');
        // No silver for the full price: only the meagre offer remains
        const choices = gameLoop.getCurrentDialog()!.getCurrentChoices().map(c => c.getText());
        expect(choices.length).toBe(1);
        pick('what little there is');

        // Without a weapon in camp, only the drive-him-off choice shows
        const after = gameLoop.getCurrentDialog()!.getCurrentChoices().map(c => c.getText());
        expect(after.length).toBe(1);
        pick('Drive him off');

        expect(dataModel.isSet('tyrolfenemy')).toBe(true);
        expect(dataModel.get('food')).toBe(4); // the spoiled basket
        expect(dataModel.getCast().length).toBe(6);

        // The beaten harmony character took a minor hit only: no forced rest
        const injured = dataModel.getCast().find(p => p.hasPositiveTrait('harmony') && p.getHealth() < 100)!;
        expect(injured).toBeDefined();
        expect(injured.getHealthFraction()).toBeGreaterThan(0.25);

        gameLoop.advanceDay();
        expect(gameLoop.getEventQueue()).toEqual([]);
    });

    test('the murder beat appears only with an armed divinity-of-a-hard-corner present', () => {
        dataModel.set('silver', 0);
        dataModel.set('food', 5);
        dataModel.set('weapons', 1);
        pick('Offer');
        pick('what little there is');

        const texts = gameLoop.getCurrentDialog()!.getCurrentChoices().map(c => c.getText());
        expect(texts.length).toBe(3); // Stop, Let, Drive him off

        pick('Stop');
        expect(dataModel.isSet('tyrolfenemy')).toBe(true);
        expect(dataModel.getCast().length).toBe(6);
        expect(gameLoop.getCurrentDialog()!.getCurrentChoices()).toEqual([]);
    });

    test('the unstopped murder beat: the tyrant dies in prose, no enemy bool, mood cost', () => {
        dataModel.set('silver', 0);
        dataModel.set('food', 5);
        dataModel.set('weapons', 1);
        pick('Offer');
        pick('what little there is');
        pick('Let');
        expect(dataModel.isSet('tyrolfenemy')).toBe(false); // he does not come back
        expect(dataModel.getCast().length).toBe(6);
        // The avenger pays a mood cost
        const avenger = dataModel.getCast().find(p => p.hasPositiveTrait('divinity') && p.hasNegativeTrait('harmony'))!;
        expect(avenger).toBeDefined();
        expect(avenger.getAttitude()).toBeLessThan(50);
        expect(gameLoop.getCurrentDialog()!.getCurrentChoices()).toEqual([]);
    });

    test('the brawl: serious injury, a new enemy, and the runaway joins', () => {
        pick('Punch him');
        expect(dataModel.isSet('tyrolfenemy')).toBe(true);
        expect(dataModel.getCast().length).toBe(6);
        expect(dataModel.get('population')).toBe(6);
        const injured = dataModel.getCast().find(p => p.hasPositiveTrait('harmony') && p.getHealth() < 100)!;
        expect(injured).toBeDefined();
        expect(injured.getHealthFraction()).toBeLessThanOrEqual(0.25);
        expect(gameLoop.getCurrentDialog()!.getCurrentChoices()).toEqual([]);
    });
});

describe('Pool registration of the runaway event', () => {

    test('the finished runaway2 event is registered in the pool at the lowest priority (swap-in 2026-12-31)', async () => {
        const gameLoop = new GameLoop({ show: () => {} } as IGameUI);
        await gameLoop.loadPoolManifest('text/pool.txt');
        expect(gameLoop.getPool()).not.toContain('workinprogress/runaway');
        expect(gameLoop.getPool()).not.toContain('workinprogress/runaway2');
        // Lowest tier, foraging, runaway2 and the trade events 1-4, all without a priority header
        expect(gameLoop.getPool()).toEqual([
            'workinprogress/foraging',
            'runaway2',
            'trade',
            'trade2',
            'trade3',
            'trade4',
        ]);
    });
});
