import { Effect } from './Effect';
import { DataModel } from './DataModel';

// Empties the event log. Called when the council adjourns, so the recent-events
// report covers exactly the events since the last council and is not emptied
// while rendering (the council loops back to its agenda after each task
// assignment, and the report must survive those re-renders).
export class ClearLogEffect implements Effect {
    public takeEffect(dataModel: DataModel): void {
        dataModel.clearEventLog();
    }
}
