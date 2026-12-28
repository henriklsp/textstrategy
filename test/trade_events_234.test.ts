import { GameLoop } from '../src/classes/GameLoop.ts';
import { EventParser } from '../src/classes/EventParser.ts';
import { IGameUI } from '../src/classes/UI.ts';

// Trade events 2-4 (the returning Thyri, Henrik's commissioned series
// 2026-12-20, scope ruled 2026-12-27): trade2 buys food (2 silver for one
// basket, 3 for two) and sells copper items (2 silver for 2 coins' worth,
// from day 5); trade3 buys wood (1 silver for 2 stacks, 2 silver for 4) and
// sells copper items (from day 8); trade4 buys one finished weapon (4
// silver) and sells raw iron (2 silver for 2 bars, from day 12). Each
// event gates ONLY on event 1's mettrader bool plus its own currentDay
// threshold - no event of the series chains on another; the pool's
// random-within-tier pick orders the eligible visits ("no particular
// order" is a pool mechanic). Every outcome sets its own arrival bool
// (mettrader2/3/4). Engine behavior only, no prose assertions.

interface EndingSpec {
    pick: string;
    gate?: { resource: string; value: number };
    deltas: { [resource: string]: number };
}

interface EventSpec {
    name: string;
    hub?: string; // trade2 has no hub section: arrival and offer are one section (Henrik, 2026-12-28)
    bool: string;
    day: number;
    buyChoices: EndingSpec[]; // she buys these goods from the camp
    sellChoice: EndingSpec; // the camp buys her goods with silver
    refuseFragment: string;
}

const SPECS: EventSpec[] = [
    {
        name: 'workinprogress/trade2',
        bool: 'mettrader2',
        day: 5,
        buyChoices: [
            { pick: 'Sell one basket', gate: { resource: 'food', value: 1 }, deltas: { food: -1, silver: 2 } },
            { pick: 'Sell two baskets', gate: { resource: 'food', value: 2 }, deltas: { food: -2, silver: 3 } },
        ],
        sellChoice: { pick: 'Buy two coins', gate: { resource: 'silver', value: 2 }, deltas: { silver: -2, copper: 2 } },
        refuseFragment: 'Send her off',
    },
    {
        name: 'workinprogress/trade3',
        hub: 'Hear her offer',
        bool: 'mettrader3',
        day: 8,
        buyChoices: [
            { pick: 'Sell two stacks', gate: { resource: 'wood', value: 2 }, deltas: { wood: -2, silver: 1 } },
            { pick: 'Sell four stacks', gate: { resource: 'wood', value: 4 }, deltas: { wood: -4, silver: 2 } },
        ],
        sellChoice: { pick: 'Buy two coins', gate: { resource: 'silver', value: 2 }, deltas: { silver: -2, copper: 2 } },
        refuseFragment: 'Send her on',
    },
    {
        name: 'workinprogress/trade4',
        hub: 'Hear her offer',
        bool: 'mettrader4',
        day: 12,
        buyChoices: [
            { pick: 'Sell one weapon', gate: { resource: 'weapons', value: 1 }, deltas: { weapons: -1, silver: 4 } },
        ],
        sellChoice: { pick: 'Buy two iron', gate: { resource: 'silver', value: 2 }, deltas: { silver: -2, iron: 2 } },
        refuseFragment: 'Send her off',
    },
];

const ui: IGameUI = { show: () => {} };

// Loads the event directly (not through the pool) so choice gates can be
// exercised below the header thresholds too, mirroring trade_event.test.ts.
const setup = async (spec: EventSpec, resources: { [resource: string]: number }) => {
    const gameLoop = new GameLoop(ui);
    const dataModel = gameLoop.getDataModel();
    dataModel.set('currentDay', spec.day);
    dataModel.set('population', 5);
    dataModel.set('mettrader', true);
    for (const [resource, value] of Object.entries(resources)) dataModel.set(resource, value);
    const event = await gameLoop.getParser().loadEvent(spec.name);
    expect(gameLoop.getParser().getIssues().length).toBe(0);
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

// trade2's offer lives in its arrival section, so there is no hub choice to pick
const pickHub = (gameLoop: GameLoop, spec: EventSpec): void => {
    if (spec.hub) pick(gameLoop, spec.hub);
};

describe('Trade events 2-4: files, prerequisites and pool gating', () => {
    for (const spec of SPECS) {
        test(`${spec.name} parses cleanly with two header prerequisites`, async () => {
            const parser = new EventParser();
            const event = await parser.loadEvent(spec.name);
            expect(parser.getIssues().length).toBe(0);
            expect(event.getSections().length).toBeGreaterThan(0);
            // (mettrader?) + (currentDay N?), both in the header
            expect(event.getPrerequisites().length).toBe(2);
        });

        test(`${spec.name} gates on mettrader AND its own day threshold`, async () => {
            const gameLoop = new GameLoop(ui);
            const dataModel = gameLoop.getDataModel();
            const event = await gameLoop.getParser().loadEvent(spec.name);

            dataModel.set('currentDay', spec.day);
            expect(event.arePrerequisitesMet(dataModel)).toBe(false); // mettrader unset

            dataModel.set('mettrader', true);
            dataModel.set('currentDay', spec.day - 1);
            expect(event.arePrerequisitesMet(dataModel)).toBe(false); // day below threshold

            dataModel.set('currentDay', spec.day);
            expect(event.arePrerequisitesMet(dataModel)).toBe(true);
        });

        test(`${spec.name} fires once from the pool when eligible and stays in the pool without mettrader`, async () => {
            const gameLoop = new GameLoop(ui);
            const dataModel = gameLoop.getDataModel();
            dataModel.set('currentDay', spec.day);
            dataModel.set('population', 5);
            dataModel.set('food', 10);
            const event = await gameLoop.getParser().loadEvent(spec.name);
            gameLoop.registerEvent(spec.name, event);
            gameLoop.registerPoolEvent(spec.name);

            gameLoop.next();
            expect(gameLoop.getCurrentDialog()).toBeNull(); // mettrader unset: stays in the pool
            expect(gameLoop.getPool()).toEqual([spec.name]);

            dataModel.set('mettrader', true);
            gameLoop.next();
            expect(gameLoop.getCurrentDialog()).not.toBeNull(); // fires when eligible
            expect(gameLoop.getCurrentDialog()!.getCurrentText()).toContain('Thyri');
            expect(gameLoop.getPool()).toEqual([]); // fires once, then leaves the pool
            gameLoop.endCurrentDialog();
            expect(gameLoop.getCurrentDialog()).toBeNull();
        });
    }

    test('with mettrader set at day 12 all three visits are eligible and the pool holds all three until one fires', async () => {
        const gameLoop = new GameLoop(ui);
        const dataModel = gameLoop.getDataModel();
        dataModel.set('currentDay', 12);
        dataModel.set('population', 5);
        dataModel.set('food', 10);
        dataModel.set('mettrader', true);
        for (const spec of SPECS) {
            const event = await gameLoop.getParser().loadEvent(spec.name);
            gameLoop.registerEvent(spec.name, event);
            gameLoop.registerPoolEvent(spec.name);
        }
        expect(gameLoop.getPool()).toEqual(SPECS.map(s => s.name));

        gameLoop.next(); // one fires (random pick within the tier)
        expect(gameLoop.getCurrentDialog()).not.toBeNull();
        expect(gameLoop.getPool().length).toBe(2);
        gameLoop.endCurrentDialog(); // advancing the day fires the next one

        expect(gameLoop.getCurrentDialog()).not.toBeNull();
        expect(gameLoop.getPool().length).toBe(1);
        gameLoop.endCurrentDialog();

        expect(gameLoop.getCurrentDialog()).not.toBeNull();
        expect(gameLoop.getPool()).toEqual([]);
        gameLoop.endCurrentDialog();
        expect(gameLoop.getCurrentDialog()).toBeNull();
    });
});

describe('Trade events 2-4: choice gating and outcomes', () => {
    const BASE: { [resource: string]: number } = { food: 10, wood: 6, silver: 0, copper: 0, weapons: 1, iron: 0 };

    for (const spec of SPECS) {
        for (const ending of [...spec.buyChoices, spec.sellChoice]) {
            test(`${spec.name}: "${ending.pick}" applies the exact deltas, sets ${spec.bool}, and logs one entry`, async () => {
                const resources = { ...BASE, silver: 2 };
                const { gameLoop, dataModel } = await setup(spec, resources);
                pickHub(gameLoop, spec);
                pick(gameLoop, ending.pick);
                expect(gameLoop.getCurrentDialog()!.getCurrentChoices()).toEqual([]); // choiceless ending
                gameLoop.endCurrentDialog();
                for (const [resource, delta] of Object.entries(ending.deltas)) {
                    expect(dataModel.get(resource)).toBe((resources[resource] ?? 0) + delta);
                }
                expect(dataModel.isSet(spec.bool)).toBe(true);
                expect(dataModel.getEventLogEntries().length).toBe(1);
            });
        }

        test(`${spec.name}: refusing changes nothing except ${spec.bool} and a log entry`, async () => {
            const resources = { ...BASE, silver: 2 };
            const { gameLoop, dataModel } = await setup(spec, resources);
            pickHub(gameLoop, spec);
            pick(gameLoop, spec.refuseFragment);
            gameLoop.endCurrentDialog();
            for (const resource of ['food', 'wood', 'silver', 'copper', 'weapons', 'iron']) {
                expect(dataModel.get(resource)).toBe(resources[resource]);
            }
            expect(dataModel.isSet(spec.bool)).toBe(true);
            expect(dataModel.getEventLogEntries().length).toBe(1);
        });

        test(`${spec.name}: resource-poor gates hide the buy-good choices and silver hides the buy-her-goods choice`, async () => {
            const poor = { ...BASE, silver: 0, food: 0, wood: 0, weapons: 0 };
            const { gameLoop } = await setup(spec, poor);
            pickHub(gameLoop, spec);
            for (const ending of spec.buyChoices) {
                expect(hasChoice(gameLoop, ending.pick)).toBe(false);
            }
            expect(hasChoice(gameLoop, spec.sellChoice.pick)).toBe(false);
            expect(hasChoice(gameLoop, spec.refuseFragment)).toBe(true); // refusal is always allowed
            gameLoop.endCurrentDialog();
        });

        test(`${spec.name}: a sale at exactly the gate threshold clamps at zero instead of going negative`, async () => {
            const gate = spec.buyChoices[spec.buyChoices.length - 1].gate!;
            const resources = { ...BASE, silver: 0, [gate.resource]: gate.value };
            const { gameLoop, dataModel } = await setup(spec, resources);
            pickHub(gameLoop, spec);
            pick(gameLoop, spec.buyChoices[spec.buyChoices.length - 1].pick);
            gameLoop.endCurrentDialog();
            expect(dataModel.get(gate.resource)).toBe(0);
        });

        test(`${spec.name}: the negotiation renders differently with and without two silver, with no raw tags`, async () => {
            const poor = await setup(spec, { ...BASE, silver: 0 });
            pickHub(poor.gameLoop, spec);
            const poorText = poor.gameLoop.getCurrentDialog()!.getCurrentText();
            poor.gameLoop.endCurrentDialog();

            const rich = await setup(spec, { ...BASE, silver: 2 });
            pickHub(rich.gameLoop, spec);
            const richText = rich.gameLoop.getCurrentDialog()!.getCurrentText();
            rich.gameLoop.endCurrentDialog();

            expect(poorText).not.toEqual(richText); // the <silver 2?> prose arm
            for (const text of [poorText, richText]) {
                expect(text).not.toMatch(/<[^>]+>/); // no raw tags leak
                expect(text).not.toContain('ERROR');
            }
        });
    }
});
