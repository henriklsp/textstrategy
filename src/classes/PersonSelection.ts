import { Person } from './Person';
import { DataModel, TaskType, normalizeTaskName } from './DataModel';

// Represents a trait requirement for a role
export class TraitRequirement {
    constructor(
        public readonly traitName: string,
        public readonly isNegative: boolean
    ) {}
}

// Represents a role selection requirement for dialog.
// Parsed from lines like *A: magic or *B: -magic or *C: magic, life
// Can also be task-based: *A: scavenge or *B: build
// Or traitless: *D: with no requirements - any person is equally good for the role
// Or generated: *E: new or *E: new life or *E: new -life, -harmony - a role for a
// NEW character the engine creates for this dialog instead of picking from the
// cast (see NamePool): the newcomer gets a generated name and exactly the
// listed set traits, with a sign preserved (-trait adds a negative trait).
// When Dialog enters a Section with PersonSelections, it resolves them
// by finding the best overall assignment of Persons from DataModel's castOfCharacters.
export class PersonSelection {
    private readonly roleName: string;
    private readonly traitRequirements: TraitRequirement[];
    private readonly taskType: TaskType | null;
    // For generated roles (*E: new): whether this is a generated selection,
    // and the set traits the new character receives (sign preserved).
    private readonly isGenerated: boolean;
    private readonly setTraits: TraitRequirement[];

    constructor(roleName: string, traitRequirements: TraitRequirement[], taskType: TaskType | null = null,
                isGenerated: boolean = false, setTraits: TraitRequirement[] = []) {
        this.roleName = roleName;
        this.traitRequirements = traitRequirements;
        this.taskType = taskType;
        this.isGenerated = isGenerated;
        this.setTraits = setTraits;
    }

    // Convenience constructor for single trait (backward compatibility)
    static createSingle(roleName: string, traitName: string, isNegative: boolean = false): PersonSelection {
        return new PersonSelection(roleName, [new TraitRequirement(traitName, isNegative)]);
    }

    // Constructor for task-based selection
    static createForTask(roleName: string, taskType: TaskType): PersonSelection {
        return new PersonSelection(roleName, [], taskType);
    }

    public getRoleName(): string {
        return this.roleName;
    }

    public getTraitRequirements(): TraitRequirement[] {
        return this.traitRequirements;
    }

    public getTaskType(): TaskType | null {
        return this.taskType;
    }

    public isTaskBased(): boolean {
        return this.taskType !== null;
    }

    // Whether this is a generated-character role (*E: new): the dialog wants a
    // fresh Person created for it rather than a cast member assigned to it.
    public isGeneratedRole(): boolean {
        return this.isGenerated;
    }

    // The set traits a generated character receives (sign preserved)
    public getSetTraits(): TraitRequirement[] {
        return this.setTraits;
    }

    // Calculate score for matching a Person to this selection
    // For trait-based selections: sums scores for all trait requirements
    // For task-based selections: prefers someone who is fit for work, not
    // already doing the task, and ideally free (resting) and healthy.
    // When a DataModel is provided, the current task assignments and health
    // are taken into account; without one, only the small trait bonus applies.
    // Scoring per trait:
    // - 10 points: perfect match (positive role to positive person OR negative role to negative person)
    // - 4 points: positive role to tertiary person
    // - -9 points: mismatch (positive to negative or negative to positive)
    // - -3 points: negative role to tertiary person
    // - 0 points: Person doesn't have this trait at all
    public calculateScore(person: Person, dataModel: DataModel | null = null): number {
        if (this.isTaskBased()) {
            // For task-based selection, use task criteria and trait mapping
            return this.calculateTaskScore(person, dataModel);
        }

        let totalScore = 0;
        for (const req of this.traitRequirements) {
            const traitType = person.getTraitType(req.traitName);

            if (traitType === null) {
                // Person doesn't have this trait at all - 0 points
                continue;
            }

            if (req.isNegative) {
                // Role requires negative trait
                switch (traitType) {
                    case "negative": totalScore += 10; break; // perfect match
                    case "tertiary": totalScore += -3; break; // negative role to tertiary
                    case "positive": totalScore += -9; break; // mismatch
                }
            } else {
                // Role requires positive trait
                switch (traitType) {
                    case "positive": totalScore += 10; break; // perfect match
                    case "tertiary": totalScore += 4; break;  // positive role to tertiary
                    case "negative": totalScore += -9; break; // mismatch
                }
            }
        }
        return totalScore;
    }

    // Task-based scoring. In order of importance:
    // - Disqualified (large negative score): already doing this task, or health
    //   too low to work. The least bad candidate is still chosen if nobody
    //   qualifies, so the dialog can always resolve its roles.
    // - Preferred: someone currently resting or unassigned (free to work),
    //   and the healthier the better.
    // - Small bonus for traits that help with the task (no skill system yet).
    private calculateTaskScore(person: Person, dataModel: DataModel | null): number {
        let score = 0;

        if (dataModel !== null) {
            const currentTask = dataModel.getTaskForPerson(person.getName());
            if (currentTask === this.taskType) {
                score -= 1000; // already doing this task
            }
            if (!dataModel.isFitForWork(person)) {
                score -= 1000; // health too low to work
            }
            if (currentTask === 'rest' || currentTask === null) {
                score += 20; // not doing anything: free to take on the task
            }
            score += Math.round(10 * person.getHealthFraction()); // healthier is better
        }

        // Task-to-trait mapping for simple bonuses
        const traitBonuses: Partial<Record<TaskType, string[]>> = {
            scavenge: [],
            hunting: ['life', 'magic'],
            fishing: ['life', 'harmony'],
            farming: ['life'],
            woodcutting: [],
            mining: ['magic'],
            build: ['divinity'],
            craft: ['magic'],
            storage: ['harmony'],
            rest: ['life']
        };

        const relevantTraits = traitBonuses[this.taskType!] || [];
        for (const trait of relevantTraits) {
            const traitType = person.getTraitType(trait);
            if (traitType === 'positive') {
                score += 5;
            } else if (traitType === 'tertiary') {
                score += 2;
            }
        }

        return score;
    }

    // Parse a PersonSelection from text like "A: magic" or "B: -magic" or "C: magic, life" or "A: scavenge" or "D:" (no requirements)
    // Supports up to two comma-separated trait requirements, or a single task type,
    // or nothing at all: a traitless role (e.g. *D:) has no requirements and any
    // person is equally good for it.
    public static parse(text: string): PersonSelection | null {
        // Match pattern: RoleName: something (the something may be empty)
        const match = text.match(/^([A-Za-z]\w*):\s*(.*)$/);
        if (!match) {
            return null;
        }
        const roleName = match[1];
        const contentText = match[2].trim();

        // Traitless role selection (e.g. "D:"): no requirements, any person fits
        if (contentText === '') {
            return new PersonSelection(roleName, []);
        }

        // Generated-character role (e.g. "E: new", "E: new life", "E: new -life, harmony"):
        // a new character is created for this role instead of picking from the cast.
        // Checked before the task-name test so "new" is never read as a task type.
        // Note: the "new," prefix (comma directly after "new") is matched here but then
        // rejected below via the empty-trait-name path, so such input is treated as a
        // malformed trait list (returns null) rather than a generated role.
        if (contentText === 'new' || contentText.startsWith('new ') || contentText.startsWith('new,')) {
            const rest = contentText.replace(/^new\b\s?/, '').trim();
            const traitStrings = rest === '' ? [] : rest.split(',').map(s => s.trim());
            if (traitStrings.length > 2) {
                return null;
            }
            const setTraits: TraitRequirement[] = [];
            for (const traitStr of traitStrings) {
                const isNegative = traitStr.startsWith('-');
                const traitName = isNegative ? traitStr.substring(1).trim() : traitStr.trim();
                if (!traitName) {
                    return null;
                }
                setTraits.push(new TraitRequirement(traitName, isNegative));
            }
            return new PersonSelection(roleName, [], null, true, setTraits);
        }

        // Check if this is a task-based selection (single word that normalizes
        // to a task type, e.g. "fish" or "woodcut" as well as "fishing")
        try {
            const taskType = normalizeTaskName(contentText);
            return new PersonSelection(roleName, [], taskType);
        } catch (e) {
            // Not a task name: fall through and treat as trait-based selection
        }

        // Otherwise treat as trait-based selection
        // Split by comma to get individual trait requirements
        const traitStrings = contentText.split(',').map(s => s.trim());

        if (traitStrings.length === 0 || traitStrings.length > 2) {
            return null;
        }

        const traitRequirements: TraitRequirement[] = [];
        for (const traitStr of traitStrings) {
            const isNegative = traitStr.startsWith('-');
            const traitName = isNegative ? traitStr.substring(1).trim() : traitStr.trim();

            if (traitName) {
                traitRequirements.push(new TraitRequirement(traitName, isNegative));
            }
        }

        if (traitRequirements.length === 0) {
            return null;
        }

        return new PersonSelection(roleName, traitRequirements);
    }
}
