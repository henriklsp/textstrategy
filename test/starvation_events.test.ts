import { GameLoop } from '../src/classes/GameLoop.ts';
import { DataModel } from '../src/classes/DataModel.ts';
import { Person } from '../src/classes/Person.ts';

// Engine-triggered starvation and low-health events: when the camp starves
// (food below what the population needs) or a character is first demoted to
// rest by health (their forced-rest threshold), the engine itself schedules
// the matching story event (workinprogress/starving, workinprogress/weak)
// for that same day. Episode semantics: each fires once per contiguous
// episode, so a camp that starves every day sees the event only on the first
// starving day. Engine behavior only, no prose assertions.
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
        test('a health demotion to forced rest queues exactly one weak trigger', () => {
            const model = new DataModel();
            const worker = new Person('Weka', 'life', 'magic', 'harmony');
            model.addPerson(worker);
            model.assignPersonToTask('Weka', 'scavenge');
            worker.setHealth(20); // below the 0.25 forced-rest threshold

            model.updateDailyResources();

            expect(model.getTaskForPerson('Weka')).toBe('rest');
            expect(model.consumePendingTriggers())
                .toEqual([{ eventName: 'workinprogress/weak' }]);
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
            expect(model.consumePendingTriggers())
                .toEqual([{ eventName: 'workinprogress/weak' }]);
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
    });

    describe('GameLoop wiring', () => {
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

        test('the council choice chains the council meeting for the same day', () => {
            const gameLoop = new GameLoop();
            const model = gameLoop.getDataModel();
            model.set('population', 5);
            model.set('food', 0);

            gameLoop.advanceDay();
            gameLoop.next();
            const dialog = gameLoop.getCurrentDialog()!;
            const councilChoice = dialog.getCurrentChoices()
                .find(c => c.getText().includes('Call the others together'))!;
            expect(councilChoice).toBeDefined();

            gameLoop.dialogChoiceSelected(councilChoice);
            expect(gameLoop.getCurrentDialog()!.getCurrentChoices()).toEqual([]);
            expect(gameLoop.getEventQueue())
                .toEqual([{ day: 1, eventName: 'workinprogress/council' }]);

            gameLoop.endCurrentDialog();
            const councilDialog = gameLoop.getCurrentDialog();
            expect(councilDialog).not.toBeNull();
            expect(councilDialog!.getCurrentText()).not.toContain('ERROR');
        });

        test('the leave-it choice ends without scheduling anything new', () => {
            const gameLoop = new GameLoop();
            const model = gameLoop.getDataModel();
            model.set('population', 5);
            model.set('food', 0);

            gameLoop.advanceDay();
            gameLoop.next();
            const dialog = gameLoop.getCurrentDialog()!;
            const laterChoice = dialog.getCurrentChoices()
                .find(c => c.getText().includes('Leave it for now'))!;
            expect(laterChoice).toBeDefined();

            gameLoop.dialogChoiceSelected(laterChoice);
            expect(gameLoop.getCurrentDialog()!.getCurrentChoices()).toEqual([]);
            gameLoop.endCurrentDialog();
            expect(gameLoop.getCurrentDialog()).toBeNull();
            expect(gameLoop.getEventQueue()).toEqual([]);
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
