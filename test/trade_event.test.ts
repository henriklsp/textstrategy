import { GameLoop } from '../src/classes/GameLoop.ts';
import { EventParser } from '../src/classes/EventParser.ts';
import { IGameUI } from '../src/classes/UI.ts';

// Trade event 1 (starving woman buys food for silver, Henrik's 2026-12-20
// design, repriced per his chat ruling 2026-12-23): the (food 4?) header
// prerequisite gates the pool fire ("excess food"); the buy-copper choice
// rides (silver 2?); the basket sales ride (food 2?) and (food 3?); every
// outcome sets the mettrader bool (the prerequisite for the commissioned
// trade events 2-4 is the encounter, not a completed trade); copper has no
// mechanical sink yet by design. Engine behavior only, no prose assertions.

describe('Trade event 1: file, pool and gating', () => {
    const ui: IGameUI = { show: () => {} };

    test('the trade event file parses cleanly with sections and a header prerequisite', async () => {
        const parser = new EventParser();
        const event = await parser.loadEvent('workinprogress/trade');
        expect(parser.getIssues().length).toBe(0);
        expect(event.getSections().length).toBeGreaterThan(0);
        // The excess-food trigger rides the header prerequisite
        expect(event.getPrerequisites().length).toBeGreaterThan(0);
    });

    test('the excess-food prerequisite is met at 4 baskets and not below', async () => {
        const gameLoop = new GameLoop(ui);
        const dataModel = gameLoop.getDataModel();
        const event = await gameLoop.getParser().loadEvent('workinprogress/trade');

        dataModel.set('food', 3);
        expect(event.arePrerequisitesMet(dataModel)).toBe(false);

        dataModel.set('food', 4);
        expect(event.arePrerequisitesMet(dataModel)).toBe(true);
    });

    test('an idle day fires the trade event once when the camp has excess food, then it leaves the pool', async () => {
        const gameLoop = new GameLoop(ui);
        const dataModel = gameLoop.getDataModel();
        dataModel.set('currentDay', 1);
        dataModel.set('population', 5);
        dataModel.set('food', 6); // one day's consumption still leaves >= 4
        const event = await gameLoop.getParser().loadEvent('workinprogress/trade');
        gameLoop.registerEvent('workinprogress/trade', event);
        gameLoop.registerPoolEvent('workinprogress/trade');

        gameLoop.next();
        // The pool event fired for today: the dialog is running
        expect(gameLoop.getCurrentDialog()).not.toBeNull();
        expect(gameLoop.getPool()).toEqual([]);
        gameLoop.endCurrentDialog();
        expect(gameLoop.getCurrentDialog()).toBeNull();
        expect(gameLoop.getEventQueue().length).toBe(0);
    });

    test('a lean camp fires another pool event and the trade event stays in the pool', async () => {
        const gameLoop = new GameLoop(ui);
        const dataModel = gameLoop.getDataModel();
        dataModel.set('currentDay', 1);
        dataModel.set('population', 5);
        dataModel.set('food', 2); // below the excess-food threshold
        const parser = gameLoop.getParser();
        const trade = await parser.loadEvent('workinprogress/trade');
        gameLoop.registerEvent('workinprogress/trade', trade);
        gameLoop.registerPoolEvent('workinprogress/trade');
        const foraging = parser.parseText('§1\nForaging event');
        expect(parser.getIssues().length).toBe(0);
        gameLoop.registerEvent('workinprogress/foraging', foraging);
        gameLoop.registerPoolEvent('workinprogress/foraging');

        gameLoop.next();
        // The ungated foraging event fired; the trade event did not
        expect(gameLoop.getCurrentDialog()!.getCurrentText()).toContain('Foraging event');
        expect(gameLoop.getPool()).toEqual(['workinprogress/trade']);
        gameLoop.endCurrentDialog();
    });
});

describe('Trade event 1: choice gating and outcomes', () => {
    const ui: IGameUI = { show: () => {} };

    const setup = async (food: number, silver: number) => {
        const gameLoop = new GameLoop(ui);
        const dataModel = gameLoop.getDataModel();
        dataModel.set('currentDay', 1);
        dataModel.set('population', 5);
        dataModel.set('food', food);
        dataModel.set('silver', silver);
        const event = await gameLoop.getParser().loadEvent('workinprogress/trade');
        expect(gameLoop.getParser().getIssues().length).toBe(0);
        // Loaded directly (not through the pool) so the food-3 sale gates can
        // be exercised below the header's excess-food threshold too
        gameLoop.addEvent(event, 1);
        gameLoop.next();
        return { gameLoop, dataModel };
    };

    const pick = (gameLoop: GameLoop, fragment: string): void => {
        const choice = gameLoop.getCurrentDialog()!.getCurrentChoices()
            .find(c => c.getText().includes(fragment))!;
        expect(choice).toBeDefined();
        gameLoop.dialogChoiceSelected(choice);
    };

    const hasChoice = (gameLoop: GameLoop, fragment: string): boolean =>
        gameLoop.getCurrentDialog()!.getCurrentChoices()
            .some(c => c.getText().includes(fragment));

    test('the buy-copper choice is hidden without two silver and shown with it', async () => {
        const poor = await setup(6, 0);
        pick(poor.gameLoop, 'Ask what she can pay');
        expect(hasChoice(poor.gameLoop, 'Sell two baskets')).toBe(true);
        expect(hasChoice(poor.gameLoop, 'Sell three baskets')).toBe(true);
        expect(hasChoice(poor.gameLoop, 'Buy two coins')).toBe(false);
        poor.gameLoop.endCurrentDialog();

        const rich = await setup(6, 2);
        pick(rich.gameLoop, 'Ask what she can pay');
        expect(hasChoice(rich.gameLoop, 'Buy two coins')).toBe(true);
        rich.gameLoop.endCurrentDialog();
    });

    test('the food-sale choices are hidden below their basket thresholds', async () => {
        const { gameLoop, dataModel } = await setup(6, 2);
        // The dialog is under way; a later shortfall hides the sale choices
        dataModel.set('food', 2);
        pick(gameLoop, 'Ask what she can pay');
        expect(hasChoice(gameLoop, 'Sell two baskets')).toBe(true); // food 2 >= 2
        expect(hasChoice(gameLoop, 'Sell three baskets')).toBe(false); // food 2 < 3
        expect(hasChoice(gameLoop, 'Buy two coins')).toBe(true); // silver deal needs no food
        gameLoop.endCurrentDialog();
    });

    test('selling two baskets for silver: -2 food, +3 silver, mettrader set, one log entry', async () => {
        const { gameLoop, dataModel } = await setup(6, 0);
        pick(gameLoop, 'Ask what she can pay');
        pick(gameLoop, 'Sell two baskets');
        expect(gameLoop.getCurrentDialog()!.getCurrentChoices()).toEqual([]); // choiceless ending
        gameLoop.endCurrentDialog();
        expect(dataModel.get('food')).toBe(4);
        expect(dataModel.get('silver')).toBe(3);
        expect(dataModel.get('copper')).toBe(0);
        expect(dataModel.isSet('mettrader')).toBe(true);
        expect(dataModel.getEventLogEntries().length).toBe(1);
    });

    test('selling three baskets for silver: -3 food, +4 silver, mettrader set', async () => {
        const { gameLoop, dataModel } = await setup(6, 0);
        pick(gameLoop, 'Ask what she can pay');
        pick(gameLoop, 'Sell three baskets');
        gameLoop.endCurrentDialog();
        expect(dataModel.get('food')).toBe(3);
        expect(dataModel.get('silver')).toBe(4);
        expect(dataModel.get('copper')).toBe(0);
        expect(dataModel.isSet('mettrader')).toBe(true);
        expect(dataModel.getEventLogEntries().length).toBe(1);
    });

    test('buying her copper with silver: -2 silver, +2 copper, food unchanged', async () => {
        const { gameLoop, dataModel } = await setup(6, 2);
        pick(gameLoop, 'Ask what she can pay');
        pick(gameLoop, 'Buy two coins');
        gameLoop.endCurrentDialog();
        expect(dataModel.get('food')).toBe(6);
        expect(dataModel.get('silver')).toBe(0);
        expect(dataModel.get('copper')).toBe(2);
        expect(dataModel.isSet('mettrader')).toBe(true);
        expect(dataModel.getEventLogEntries().length).toBe(1);
    });

    test('refusing: nothing changes except mettrader and a log entry', async () => {
        const { gameLoop, dataModel } = await setup(6, 2);
        pick(gameLoop, 'Ask what she can pay');
        pick(gameLoop, 'Send her off');
        gameLoop.endCurrentDialog();
        expect(dataModel.get('food')).toBe(6);
        expect(dataModel.get('silver')).toBe(2);
        expect(dataModel.get('copper')).toBe(0);
        expect(dataModel.isSet('mettrader')).toBe(true);
        expect(dataModel.getEventLogEntries().length).toBe(1);
    });

    test('a two-basket sale clamps at zero instead of going negative', async () => {
        const { gameLoop, dataModel } = await setup(6, 0);
        dataModel.set('food', 2);
        pick(gameLoop, 'Ask what she can pay');
        pick(gameLoop, 'Sell two baskets');
        gameLoop.endCurrentDialog();
        expect(dataModel.get('food')).toBe(0);
        expect(dataModel.get('silver')).toBe(3);
    });

    test('the negotiation renders differently with and without silver, with no raw tags', async () => {
        const poor = await setup(6, 0);
        pick(poor.gameLoop, 'Ask what she can pay');
        const poorText = poor.gameLoop.getCurrentDialog()!.getCurrentText();
        poor.gameLoop.endCurrentDialog();

        const rich = await setup(6, 2);
        pick(rich.gameLoop, 'Ask what she can pay');
        const richText = rich.gameLoop.getCurrentDialog()!.getCurrentText();
        rich.gameLoop.endCurrentDialog();

        expect(poorText).not.toEqual(richText); // state-dependent prose arms
        for (const text of [poorText, richText]) {
            expect(text).not.toMatch(/<[^>]+>/); // no raw tags leak
            expect(text).not.toContain('ERROR');
        }
    });
});
