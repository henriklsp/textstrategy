import { Prerequisite, PrerequisiteContext } from './Prerequisite';
import { Person } from './Person';

// Prerequisite on a specific person's stats: the person assigned to a dialog
// role, compared against a number with >= semantics exactly like the variable
// conditions ("B health 25" is met when B's health is at least 25), or the
// threshold-relative "injured" keyword (B is injured when their health is at
// or below their own forced-rest threshold, which is per-person - it depends
// on their divinity trait - and so cannot be written as one absolute number).
// Parsed from condition expressions (see PrerequisiteParser.parseCondition):
//   B injured     - the person in role B is at or below their forced-rest threshold
//   B health 25   - the person in role B has health >= 25
//   B attitude 50 - the person in role B has attitude >= 50
// Also works in text conditionals (<B injured?a;b>, <B health 25?a;b>) and
// choice gates ((B injured?) ...), like every prerequisite type.
// Not met if the role has no person assigned: an unbound role's condition is
// safely false, so a single-injury render simply leaves the second-person arm out.
// Adding a new Person stat later means adding one line to STATS below.
export class PersonStatPrerequisite extends Prerequisite {
    // Numeric stats a condition can compare, by name (one line per stat).
    // "injured" is handled separately because it is threshold-relative.
    private static readonly STATS: Record<string, (person: Person) => number> = {
        'health': person => person.getHealth(),
        'attitude': person => person.getAttitude(),
    };

    private readonly roleName: string;
    private readonly stat: string;      // a key of STATS, or 'injured'
    private readonly threshold: number; // unused for 'injured'

    constructor(roleName: string, stat: string, threshold: number = 0) {
        super(() => false); // Not used: isMet is overridden
        this.roleName = roleName;
        this.stat = stat;
        this.threshold = threshold;
    }

    public getRoleName(): string {
        return this.roleName;
    }

    public getStat(): string {
        return this.stat;
    }

    public getThreshold(): number {
        return this.threshold;
    }

    // The person in the role must satisfy the stat condition
    public isMet(context: PrerequisiteContext): boolean {
        const person = context.getPersonForRole(this.roleName);
        if (!person) {
            return false; // unbound role: safely not met
        }
        if (this.stat === 'injured') {
            return !context.dataModel.isFitForWork(person);
        }
        const value = PersonStatPrerequisite.STATS[this.stat](person);
        return value >= this.threshold;
    }

    // Parse a condition expression (without outer parentheses; trailing '?'
    // already stripped by PrerequisiteParser.parseCondition) like "B injured"
    // or "B health 25". Returns the prerequisite, or null if no match.
    // Must be tried before PersonTraitPrerequisite, so "B injured" is not read
    // as a (nonexistent) "injured" trait.
    public static parseCondition(condition: string): PersonStatPrerequisite | null {
        // Role (a single letter, like the *A: person selection roles), then
        // the threshold-relative keyword "injured"
        const injured = condition.match(/^([A-Za-z])\s+injured$/);
        if (injured) {
            return new PersonStatPrerequisite(injured[1], 'injured');
        }
        // Role, a stat name, and a number (>= semantics, like variable conditions)
        const stat = condition.match(/^([A-Za-z])\s+(\w+)\s+(\d+)$/);
        if (!stat) {
            return null;
        }
        if (!(stat[2] in PersonStatPrerequisite.STATS)) {
            return null; // "<role> <name> <number>" with a non-stat name: not ours
        }
        return new PersonStatPrerequisite(stat[1], stat[2], parseInt(stat[3], 10));
    }
}
