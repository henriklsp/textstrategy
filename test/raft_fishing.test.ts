import * as path from 'path';
import { EventParser } from '../src/classes/EventParser';
import { Dialog } from '../src/classes/Dialog';
import { DataModel } from '../src/classes/DataModel';
import { Person } from '../src/classes/Person';
import { createDefaultCharacters } from '../src/classes/DefaultCharacters';

// Building mechanics, first slice: the raft is the first building that allows
// assigning a person to the fishing task (Henrik's 2026-11-29 design ruling;
// the dock enables fishing later in the tech tree as well).
// Engine behavior only, no prose assertions.

const noop = { onDialogEnd: () => {}, onDialogUpdated: () => {} };

// A data model with the default cast and the starting resources of Main.initialize()
function newDataModel(): DataModel {
    const dataModel = new DataModel();
    for (const person of createDefaultCharacters()) {
        dataModel.addPerson(person);
    }
    dataModel.setCurrentDay(1);
    dataModel.set('population', 5);
    dataModel.set('food', 10);
    dataModel.set('wood', 0);
    dataModel.setBounty(10);
    return dataModel;
}

// A dialog over one of the game's text files; scheduled events are recorded.
function startEvent(file: string, dataModel: DataModel): Dialog {
    const parser = new EventParser();
    const event = parser.parseFileSync(path.join(__dirname, '..', file));
    expect(parser.getIssues()).toEqual([]);
    const dialog = new Dialog(event, dataModel, noop);
    dialog.setEffectScheduler(() => {});
    dialog.start();
    return dialog;
}

describe('Raft enables the fishing task', () => {
    test('fishing is gated until a raft is completed', () => {
        const dm = newDataModel();
        expect(dm.canPerformTask('fishing')).toBe(false);
        dm.completeBuilding('raft');
        expect(dm.canPerformTask('fishing')).toBe(true);
    });

    test('the dock still enables fishing (the raft is the first, not the only enabler)', () => {
        const dm = newDataModel();
        dm.completeBuilding('dock');
        expect(dm.canPerformTask('fishing')).toBe(true);
    });

    test('shelter and fence do not enable fishing', () => {
        const dm = newDataModel();
        dm.completeBuilding('shelter');
        expect(dm.canPerformTask('fishing')).toBe(false);
        dm.completeBuilding('fence');
        expect(dm.canPerformTask('fishing')).toBe(false);
    });

    test('a fishing assignment produces food only once the raft is completed', () => {
        // No raft: the daily update skips the gated fishing assignment entirely
        const withoutRaft = new DataModel();
        withoutRaft.addPerson(new Person('Fisher', 'life', 'magic', 'harmony'));
        withoutRaft.set('population', 1);
        withoutRaft.assignPersonToTask('Fisher', 'fishing');
        withoutRaft.updateDailyResources();
        // Fishing produces 2 food, but the task is gated without a completed raft
        expect(withoutRaft.get('food')).toBe(0);

        // With the raft: 2 food from fishing, minus 0.2 eaten by the one person
        const withRaft = new DataModel();
        withRaft.addPerson(new Person('Fisher', 'life', 'magic', 'harmony'));
        withRaft.set('population', 1);
        withRaft.completeBuilding('raft');
        withRaft.assignPersonToTask('Fisher', 'fishing');
        withRaft.updateDailyResources();
        expect(withRaft.get('food')).toBeCloseTo(2 - 0.2);
    });

    test('the council (can fish) gate opens with a completed raft', () => {
        const dm = newDataModel();
        // Before the raft: the council agenda offers no Fishing choice
        const before = startEvent('text/workinprogress/council.txt', dm);
        expect(before.getCurrentChoices().map(c => c.getText())).not.toContain('Fishing');

        // After the raft: Fishing is on the agenda, and the fishing section
        // can assign a real person
        dm.completeBuilding('raft');
        const after = startEvent('text/workinprogress/council.txt', dm);
        const fishing = after.getCurrentChoices().find(c => c.getText() === 'Fishing');
        expect(fishing).toBeDefined();
        after.dialogChoiceSelected(fishing!);
        const fisher = after.getCurrentChoices()[0].getText();
        after.dialogChoiceSelected(after.getCurrentChoices()[0]);
        expect(dm.getTaskForPerson(fisher)).toBe('fishing');
    });
});
