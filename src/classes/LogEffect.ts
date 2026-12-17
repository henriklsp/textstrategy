import { Effect, EffectContext } from './Effect';
import { DataModel } from './DataModel';

// Logs a one-line summary of an event for the council's recent-events report
// (council.txt renders the log with <recentevents> and clears it on adjourn).
// Everything after the "log" keyword inside the bracket is the message, stored
// as written. Role NAME tags are substituted when the line is logged, not when
// it is reported: <E> becomes the assigned person's name (a generated newcomer
// must survive into the next council, where the role no longer exists). An
// unresolved role is an error, never a silent no-op. Any other tag shape is
// stored raw and stays visible in the report, like unknown tags elsewhere.
export class LogEffect implements Effect {
    private readonly message: string;

    constructor(message: string) {
        this.message = message;
    }

    public takeEffect(dataModel: DataModel, context?: EffectContext): void {
        const resolved = this.message.replace(/<([A-Z])>/g, (whole, role: string) => {
            const person = context?.getPersonForRole(role);
            if (!person) {
                throw new Error(`No person assigned to role '${role}'`);
            }
            return person.getName();
        });
        dataModel.addEventLogEntry(resolved);
    }

    public getMessage(): string {
        return this.message;
    }
}
