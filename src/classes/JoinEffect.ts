import { Effect, EffectContext } from './Effect';
import { DataModel } from './DataModel';
import { Person } from './Person';

// Adds a person to the player's group: the newcomer becomes a named cast
// member and the population grows by one. The person is referenced by dialog
// role (E, G, ...), typically a generated character (*E: new) the event
// introduced and the player chose to accept. DataModel.joinGroup does the
// actual cast + population bookkeeping, so the two can never drift apart.
export class JoinEffect implements Effect {
    private readonly roleName: string;

    constructor(roleName: string) {
        this.roleName = roleName;
    }

    public takeEffect(dataModel: DataModel, context?: EffectContext): void {
        const person: Person | undefined = context?.getPersonForRole(this.roleName);
        if (!person) {
            throw new Error(`No person assigned to role '${this.roleName}'`);
        }
        dataModel.joinGroup(person);
    }

    public getRoleName(): string {
        return this.roleName;
    }
}
