import { Person } from './Person.ts';
import type { SerializedPerson } from './Person.ts';
import { BuildingDefinitions } from './BuildingDefinitions.ts';
import type { ResourceCosts } from './BuildingDefinitions.ts';
import type { BuildingType } from './BuildingDefinitions.ts';
import type { BuildingDefinition } from './BuildingDefinitions.ts';

// Global state container. Key-value store using separate maps for numbers and booleans.
// A name is either a number or a boolean flag, never both.
// Known variables (resources, currentDay and mandaysspent) default to 0 if not explicitly set.

// Resource variables can never go below 0
export const RESOURCES = ['food', 'gold', 'silver', 'weapons', 'population', 'iron', 'copper', 'wood'] as const;
export type Resource = typeof RESOURCES[number];
const RESOURCE_VARIABLES = new Set<string>(RESOURCES);

// mandaysspent: man-days of work available for construction. Excess labour from a
// finished building stays in the same variable and counts toward the next one.
const KNOWN_VARIABLES = new Set<string>([...RESOURCES, 'currentDay', 'mandaysspent']);

// Bounty system for scavenging
const MAX_BOUNTY = 10;
const MIN_BOUNTY = 0;
const MAX_REPLENISHMENT_RATE = 3.0;
const MIN_SCAVENGE_PRODUCTION = 0.2;
const MAX_SCAVENGE_PRODUCTION = 1.0;

// Starvation, health and rest system.
// One unit of food is a basket that feeds a family for a day: each character eats 0.2 food per day.
const FOOD_PER_PERSON_PER_DAY = 0.2;
// Health lost per starving day (healing via rest is deliberately slower than starving)
const STARVATION_HEALTH_LOSS = 5;
// Health regained per day by a character assigned to the rest task
const REST_HEAL_PER_DAY = 3;
// Attitude lost per starving day (before harmony trait modifiers)
const STARVATION_ATTITUDE_LOSS = 4;
// Fraction of max health below which a character works at reduced efficiency (before divinity modifiers)
const DEFAULT_WORK_PENALTY_THRESHOLD = 0.5;
// Fraction of max health at or below which a character is moved to the rest task (before divinity modifiers)
const DEFAULT_FORCED_REST_THRESHOLD = 0.25;

// Debug info is always on during development
const DEBUG_MODE = true;

// Task types available in the game
export const TASK_TYPES = ['scavenge', 'hunting', 'fishing', 'farming', 'woodcutting', 'mining', 'build', 'craft', 'storage', 'rest'] as const;
export type TaskType = typeof TASK_TYPES[number];

export function isTaskType(value: string): value is TaskType {
    return (TASK_TYPES as readonly string[]).includes(value);
}

// Normalize task name with fuzzy matching
// Accepts variations like "hunt", "Hunt", "hunter", "hunting" → "hunting"
export function normalizeTaskName(input: string): TaskType {
    const lower = input.toLowerCase().trim();

    // Exact match
    if (isTaskType(lower)) return lower as TaskType;

    // Prefix/fuzzy matching
    const taskMappings: Record<string, TaskType> = {
        'hunt': 'hunting',
        'hunter': 'hunting',
        'fish': 'fishing',
        'fisher': 'fishing',
        'farm': 'farming',
        'farmer': 'farming',
        'wood': 'woodcutting',
        'woodcut': 'woodcutting',
        'mine': 'mining',
        'miner': 'mining',
        'build': 'build',
        'building': 'build',
        'craft': 'craft',
        'crafting': 'craft',
        'scav': 'scavenge',
        'scavenge': 'scavenge',
        'scavenging': 'scavenge',
        'storage': 'storage',
        'rest': 'rest',
        'resting': 'rest',
    };

    if (taskMappings[lower]) {
        return taskMappings[lower];
    }

    // No match found
    throw new Error(`Invalid task name: '${input}'. Valid tasks are: ${TASK_TYPES.join(', ')}`);
}

// Re-export BuildingType from BuildingDefinitions
export { BuildingDefinitions };
export type { ResourceCosts };
export type { BuildingType };
export type { BuildingDefinition };

// Information about a building under construction
interface BuildingConstruction {
    buildingType: BuildingType;
    startDay: number;
    daysToBuild: number;
}

// Tasks that only produce when a completed building provides the given capability
// (see the effects in BuildingDefinitions)
const TASK_REQUIRES: Partial<Record<TaskType, string>> = {
    farming: 'enables_farming',
    fishing: 'enables_fishing',
    mining: 'enables_mining',
    craft: 'enables_crafting'
};

// Information about a task assignment
interface TaskAssignment {
    personName: string;
    taskType: TaskType;
}

// A person the engine moved to forced rest on a given day, with the task they
// were doing at the time (or null if unknown): the payload of the weak trigger.
export interface WeakDemotion {
    person: string;
    formerTask: TaskType | null;
}

// An engine-triggered story event waiting to be scheduled by GameLoop.
export interface EngineTrigger {
    eventName: string;
    // The day's forced-rest demotions (the weak trigger only): ordered by
    // health ascending, ties by cast order, so the first entry is the worst off.
    demotions?: WeakDemotion[];
}

// Serializable representation of the full data model state
export interface SerializedDataModel {
    numericData: [string, number][];
    booleanData: string[];
    cast: SerializedPerson[];
    taskAssignments: TaskAssignment[];
    buildingsUnderConstruction: BuildingConstruction[];
    completedBuildings: BuildingType[];
    formerBuilders: string[];
    // Task each person was doing when the engine moved them to forced rest
    // (their remembered former task). They auto-return to it once they are fit
    // for work again and still resting (a player assignment always wins),
    // mirroring formerBuilders. Serialized so the memory survives a save.
    formerTasks: [string, TaskType][];
    eventLog: string[];
}

export class DataModel {
    private numericData: Map<string, number>;
    private booleanData: Set<string>;
    private castOfCharacters: Person[];
    private taskAssignments: TaskAssignment[];
    private buildingsUnderConstruction: BuildingConstruction[];
    private completedBuildings: Set<BuildingType>;
    // Builders the forced-rest fallback moved to rest when a construction finished:
    // they auto-resume the build task when the next construction starts.
    private formerBuilders: string[];
    // The task each person was doing when the engine moved them to forced rest
    // (their remembered former task, by name). When the daily update later finds
    // them healthy again and still resting, they go back to it automatically;
    // a player-assigned task always wins and clears the memory. Serialized.
    private formerTasks: Map<string, TaskType>;
    // One-line summaries of recent story events, logged by the [log ...] text
    // effect so the council's recent-events report can mention what happened
    // since the last council. Consumed at council adjourn ([log clear]).
    // Serialized so pending reports survive a save; capped at the last 10 entries.
    private eventLog: string[];
    // Engine-triggered story events waiting to be scheduled: produced by the
    // daily update when the engine itself (not an event effect) makes something
    // happen, e.g. a construction completed. GameLoop consumes them right after
    // the update and schedules each as an event due that same day. Transient by
    // design: triggers never survive a save, they are consumed the same day.
    private pendingTriggers: EngineTrigger[];
    // Episode flags for the starvation and weak story-event triggers: each fires
    // once per contiguous crisis episode, so a camp that starves every day still
    // sees the starving event only on the first day of the episode. The starving
    // flag clears on any well-fed day; the weak flag clears on a daily update
    // where no cast member is at or below their forced rest threshold.
    // Transient like pendingTriggers: never serialized.
    private starvingEpisodeAnnounced: boolean;
    private weakEpisodeAnnounced: boolean;

    constructor() {
        this.numericData = new Map<string, number>();
        this.booleanData = new Set<string>();
        this.castOfCharacters = [];
        this.taskAssignments = [];
        this.buildingsUnderConstruction = [];
        this.completedBuildings = new Set<BuildingType>();
        this.formerBuilders = [];
        this.formerTasks = new Map();
        this.eventLog = [];
        this.pendingTriggers = [];
        this.starvingEpisodeAnnounced = false;
        this.weakEpisodeAnnounced = false;
    }

    // Add a Person to the cast of available characters
    public addPerson(person: Person): void {
        if (this.castOfCharacters.some(p => p.getName() === person.getName())) {
            throw new Error(`Person '${person.getName()}' already in cast`);
        }
        this.castOfCharacters.push(person);
    }

    // A newcomer joins the player's group: they become a named cast member and
    // the population grows by one (population counts the cast, so the two are
    // kept together here and can never drift apart). Used by the [join role]
    // effect when the player accepts someone into the group.
    public joinGroup(person: Person): void {
        this.addPerson(person);
        this.adjust('population', 1);
    }

    // Add a one-line event summary to the event log (reported at the next
    // council). Only the last 10 entries are kept; older ones are dropped.
    public addEventLogEntry(text: string): void {
        this.eventLog.push(text);
        if (this.eventLog.length > 10) {
            this.eventLog = this.eventLog.slice(-10);
        }
    }

    // All logged event summaries, oldest first (empty if nothing was logged)
    public getEventLogEntries(): string[] {
        return [...this.eventLog];
    }

    // Empty the event log: called when the council adjourns, so the next
    // council's recent-events report covers only what happened since then.
    public clearEventLog(): void {
        this.eventLog = [];
    }

    // Get all Persons in the cast
    public getCast(): Person[] {
        return [...this.castOfCharacters];
    }

    // Remove a Person from the cast
    public removePerson(person: Person): boolean {
        const index = this.castOfCharacters.indexOf(person);
        if (index !== -1) {
            this.castOfCharacters.splice(index, 1);
            return true;
        }
        return false;
    }

    public set(name: string, value: number | boolean): void {
        if (typeof value === 'boolean') {
            if (KNOWN_VARIABLES.has(name) || this.numericData.has(name)) {
                throw new Error(`Cannot set integer variable '${name}' to boolean`);
            }
            if (value) {
                this.booleanData.add(name);
            } else {
                this.booleanData.delete(name);
            }
        } else {
            this.assertNotFlag(name);
            this.numericData.set(name, this.clamp(name, value));
        }
    }

    private assertNotFlag(name: string): void {
        if (this.booleanData.has(name)) {
            throw new Error(`Cannot set boolean variable '${name}' to numeric`);
        }
    }

    // Resources are clamped so they cannot go below 0
    private clamp(name: string, value: number): number {
        return RESOURCE_VARIABLES.has(name) ? Math.max(0, value) : value;
    }

    public get(name: string): number {
        if (!this.numericData.has(name)) {
            if (KNOWN_VARIABLES.has(name)) {
                return 0;
            }
            throw new Error(`Numeric variable '${name}' is not defined`);
        }
        return this.numericData.get(name) as number;
    }

    // True if name is a numeric variable (set, or a known variable that defaults to 0)
    public has(name: string): boolean {
        return this.numericData.has(name) || KNOWN_VARIABLES.has(name);
    }

    public isSet(name: string): boolean {
        return this.booleanData.has(name);
    }

    // Adjust a numeric variable; an unknown variable starts at 0
    public adjust(name: string, delta: number): void {
        this.assertNotFlag(name);
        const current = this.numericData.has(name) ? (this.numericData.get(name) as number) : 0;
        const newValue = current + delta;
        if (!isFinite(newValue)) {
            throw new Error(`Adjusting '${name}' by ${delta} results in non-finite value`);
        }
        this.numericData.set(name, this.clamp(name, newValue));
    }

    // Get current day
    public getCurrentDay(): number {
        return this.numericData.has('currentDay') ? (this.numericData.get('currentDay') as number) : 0;
    }

    // Set current day
    public setCurrentDay(day: number): void {
        this.numericData.set('currentDay', day);
    }

    // Advance to next day
    public nextDay(): void {
        const currentDay = this.getCurrentDay();
        this.setCurrentDay(currentDay + 1);
    }

    // Assign a person (by person name) to a task.
    // Dialog roles (A, B, ...) must be resolved to a Person before calling this.
    // Note: this allows assigning any person name; only persons in the cast contribute to production/consumption.
    public assignPersonToTask(personName: string, taskType: TaskType): void {
        // Remove any existing assignment for this person
        this.taskAssignments = this.taskAssignments.filter(a => a.personName !== personName);
        // Add new assignment
        this.taskAssignments.push({ personName, taskType });
    }

    // Get all task assignments
    public getTaskAssignments(): TaskAssignment[] {
        return [...this.taskAssignments];
    }

    // Get task for a specific person by name.
    // Every cast member has precisely one task; a cast member with no explicit
    // assignment is resting by default (mirrored in getPersonsForTask).
    public getTaskForPerson(personName: string): TaskType | null {
        const assignment = this.taskAssignments.find(a => a.personName === personName);
        if (assignment) return assignment.taskType;
        const person = this.getPersonByName(personName);
        return person !== null ? 'rest' : null;
    }

    // Get persons assigned to a specific task.
    // Unassigned cast members are resting by default, so they are part of the
    // 'rest' list (rest healing, council report, <working rest>).
    public getPersonsForTask(taskType: TaskType): string[] {
        if (taskType === 'rest') {
            const explicit = this.taskAssignments
                .filter(a => a.taskType === 'rest')
                .map(a => a.personName);
            const assignedNames = new Set(this.taskAssignments.map(a => a.personName));
            const defaultResting = this.castOfCharacters
                .filter(p => !assignedNames.has(p.getName()))
                .map(p => p.getName());
            return [...explicit, ...defaultResting];
        }
        return this.taskAssignments
            .filter(a => a.taskType === taskType)
            .map(a => a.personName);
    }

    // Start construction of a building. Pays the building's resource costs.
    // Returns false (and changes nothing) if the building is already built or under
    // construction, or if the resources are not available.
    // daysToBuild is stored as the base value: the man-days of work needed to finish the
    // building. The mandaysspent variable accumulates the builders' effort each day; the
    // building completes when daysToBuild man-days have been spent on it. Excess labour
    // on completion stays in mandaysspent (capped at daysToBuild) for the next one.
    public startBuildingConstruction(buildingType: BuildingType, daysToBuild?: number): boolean {
        if (!this.canStartConstruction(buildingType)) {
            console.warn(`Cannot start construction of '${buildingType}'`);
            return false;
        }
        const costs = BuildingDefinitions.getCosts(buildingType);
        this.adjust('wood', -costs.wood);
        this.adjust('copper', -costs.copper);
        this.adjust('iron', -costs.iron);

        // Use provided daysToBuild, or default from BuildingDefinitions if not provided
        const baseDaysToBuild = daysToBuild !== undefined && daysToBuild > 0
            ? daysToBuild
            : BuildingDefinitions.getDaysToBuild(buildingType);

        // Any excess labour in mandaysspent carries over to the new construction as is

        this.buildingsUnderConstruction.push({
            buildingType,
            startDay: this.getCurrentDay(),
            daysToBuild: baseDaysToBuild
        });

        // Auto-resume: builders the forced-rest fallback benched when the previous
        // construction finished return to the new site. Only builders still resting
        // are resumed: a player assignment to other work wins over the memory.
        const stillBenched: string[] = [];
        for (const name of this.formerBuilders) {
            if (this.getTaskForPerson(name) !== 'rest') continue;
            if (this.canPersonPerformTask(name, 'build')) {
                this.assignPersonToTask(name, 'build');
            } else {
                stillBenched.push(name); // too unhealthy to build: stays benched
            }
        }
        this.formerBuilders = stillBenched;
        return true;
    }

    // True if construction of this building could start right now:
    //   - the building is not already completed or under construction
    //   - no other building is under construction (one construction site at a time)
    //   - the resource costs (wood, copper, iron) are available
    //   - other building-specific prerequisites are met (none exist yet; add them here)
    // Single source of truth for the engine (startBuildingConstruction) and the
    // "canbuild <building>" dialog condition, so they can never disagree.
    public canStartConstruction(buildingType: BuildingType): boolean {
        if (this.isBuildingCompleted(buildingType) || this.isBuildingUnderConstruction(buildingType)) {
            return false;
        }
        if (this.buildingsUnderConstruction.length > 0) {
            return false;
        }
        if (!BuildingDefinitions.canAfford(buildingType, this.get('wood'), this.get('copper'), this.get('iron'))) {
            return false;
        }
        return true;
    }

    // Get buildings under construction
    public getBuildingsUnderConstruction(): BuildingConstruction[] {
        return [...this.buildingsUnderConstruction];
    }

    // Get completed buildings
    public getCompletedBuildings(): BuildingType[] {
        return Array.from(this.completedBuildings);
    }

    // Check if a building is completed
    public isBuildingCompleted(buildingType: BuildingType): boolean {
        return this.completedBuildings.has(buildingType);
    }

    // Complete a building by type
    public completeBuilding(buildingType: BuildingType): void {
        this.completedBuildings.add(buildingType);
        // Remove from under construction
        this.buildingsUnderConstruction = this.buildingsUnderConstruction.filter(
            b => b.buildingType !== buildingType
        );
        // The engine itself announces the completion: queue a trigger for
        // GameLoop to schedule the building's completion event this same day.
        this.pendingTriggers.push({ eventName: DataModel.constructionCompleteEventName(buildingType) });
    }

    // Story event for the completion of a building: workinprogress/completed<type>.
    // One event file per building type, so each building gets its own scene and
    // the same event is never re-triggered by another building. The single place
    // that maps a building type to its completion event: adding a building means
    // adding its event file, nothing else. A building type without an event file
    // is handled by GameLoop's unknown-event skip.
    private static constructionCompleteEventName(buildingType: BuildingType): string {
        return `workinprogress/completed${buildingType}`;
    }

    // Hand out (and clear) the engine triggers produced by the daily update.
    // Each trigger is delivered exactly once; callers schedule them as events
    // due the day the update ran.
    public consumePendingTriggers(): EngineTrigger[] {
        const triggers = this.pendingTriggers;
        this.pendingTriggers = [];
        return triggers;
    }

    // Check if a building is under construction
    public isBuildingUnderConstruction(buildingType: BuildingType): boolean {
        return this.buildingsUnderConstruction.some(b => b.buildingType === buildingType);
    }

    // Perform daily resource update
    public updateDailyResources(): void {
        const currentDay = this.getCurrentDay();

        // Step 0: Characters too weak to work are moved to the rest task
        this.enforceForcedRest();

        // Step 1: Replenish bounty at the start of the day
        const replenishment = this.getBountyReplenishment();
        const currentBounty = this.getBounty();
        this.setBounty(currentBounty + replenishment);

        // Step 2: Process buildings under construction (copy: completeBuilding modifies the list)
        for (const building of [...this.buildingsUnderConstruction]) {
            // Buildings are built by man-days, not calendar days: each day the
            // builders' total work efficiency is added to mandaysspent, and the
            // building completes when mandaysspent reaches daysToBuild. Low health
            // reduces a builder's contribution: each builder counts as their work
            // efficiency (1.0 at full strength, proportionally less below their
            // work penalty threshold), so weak builders build slower, and days
            // without any builder assigned make no progress.
            const builderEffort = this.getPersonsForTask('build')
                .map(name => this.getPersonByName(name))
                .filter((builder): builder is Person => builder !== null)
                .reduce((sum, builder) => sum + this.getWorkEfficiency(builder), 0);

            const spent = this.get('mandaysspent') + builderEffort;
            if (spent >= building.daysToBuild) {
                if (builderEffort > 0) {
                    // Excess labour stays in mandaysspent for the next construction,
                    // but never more than one building's worth
                    this.set('mandaysspent', Math.min(building.daysToBuild, spent - building.daysToBuild));
                    this.completeBuilding(building.buildingType);
                } else {
                    // Nobody is building today: banked man-days cannot finish the site
                    this.set('mandaysspent', spent);
                }
            } else {
                this.set('mandaysspent', spent);
            }
        }

        // Step 3: Resource production based on task assignments
        // Track food produced by scavenging to reduce bounty
        let foodFromScavenging = 0;
        
        for (const assignment of this.taskAssignments) {
            if (assignment.taskType === 'rest') continue;
            if (!this.canPerformTask(assignment.taskType)) continue;
            const production = this.getDailyProductionForTask(assignment.taskType);

            // Characters below their work penalty threshold work at reduced efficiency
            const person = this.getPersonByName(assignment.personName);
            const efficiency = person !== null ? this.getWorkEfficiency(person) : 1;

            // Track food from scavenging before applying
            if (assignment.taskType === 'scavenge' && production.food) {
                foodFromScavenging += production.food * efficiency;
            }

            this.applyProduction(production, efficiency);
        }

        // Step 4: Reduce bounty by food produced from scavenging (each unit reduces bounty by 1)
        // Bounty cannot go below 0
        if (foodFromScavenging > 0) {
            const newBounty = this.getBounty() - foodFromScavenging;
            this.setBounty(newBounty);
        }

        // Resource consumption (population eats food, etc.)
        this.applyConsumption();
    }

    // True if the task needs no building, or a completed building enables it
    public canPerformTask(taskType: TaskType): boolean {
        if (taskType === 'build') {
            return this.buildingsUnderConstruction.length > 0;
        }
        const required = TASK_REQUIRES[taskType];
        if (!required) return true;
        return this.getCompletedBuildings().some(b => BuildingDefinitions.get(b).effects.includes(required));
    }

    // Get the name of the building currently under construction (or empty string if none)
    public getCurrentConstruction(): string {
        if (this.buildingsUnderConstruction.length === 0) {
            return '';
        }
        return this.buildingsUnderConstruction[0].buildingType;
    }

    // Get daily production rates for each task type
    private getDailyProductionForTask(taskType: TaskType): Partial<Record<Resource, number>> {
        const production: Partial<Record<Resource, number>> = {};

        switch (taskType) {
            case 'scavenge':
                // Bounty-based production: varies from 0.2 to 1.0 based on bounty level
                production.food = this.getScavengeProductionRate();
                break;
            case 'hunting':
                production.food = 2;
                break;
            case 'fishing':
                production.food = 2;
                break;
            case 'farming':
                production.food = 3;
                break;
            case 'woodcutting':
                production.wood = 2;
                break;
            case 'mining':
                production.iron = 1;
                production.copper = 1;
                break;
            case 'build':
                // Build task doesn't produce resources directly
                // It enables buildings which enable other production
                break;
            case 'craft':
                // Craft produces tools/weapons
                production.weapons = 1;
                break;
            case 'storage':
                // Storage reduces resource loss
                break;
            case 'rest':
                // Resting produces nothing; it restores health instead (see applyConsumption)
                break;
        }

        return production;
    }

    // Get the current bounty level
    public getBounty(): number {
        return this.numericData.has('bounty') ? (this.numericData.get('bounty') as number) : MAX_BOUNTY;
    }

    // Set bounty to a specific value (clamped to valid range)
    public setBounty(value: number): void {
        this.numericData.set('bounty', Math.max(MIN_BOUNTY, Math.min(MAX_BOUNTY, value)));
    }

    // Get scavenge production rate based on current bounty
    // At max bounty (10): 1.0 per scavenger per day
    // At min bounty (0): 0.2 per scavenger per day
    // Linear interpolation between these values
    private getScavengeProductionRate(): number {
        const bounty = this.getBounty();
        const bountyRatio = bounty / MAX_BOUNTY;
        return MIN_SCAVENGE_PRODUCTION + (bountyRatio * (MAX_SCAVENGE_PRODUCTION - MIN_SCAVENGE_PRODUCTION));
    }

    // Calculate daily bounty replenishment
    // At max bounty (10): +1.0 per day
    // At min bounty (0): +3.0 per day
    // Linear interpolation: the lower the bounty, the faster it replenishes
    private getBountyReplenishment(): number {
        const bounty = this.getBounty();
        const bountyRatio = bounty / MAX_BOUNTY;
        return MAX_REPLENISHMENT_RATE - (bountyRatio * (MAX_REPLENISHMENT_RATE - 1.0));
    }

    // Apply production to resources
    private applyProduction(production: Partial<Record<Resource, number>>, efficiency: number = 1): void {
        for (const [resource, amount] of Object.entries(production)) {
            if (amount !== undefined) {
                this.adjust(resource, amount * efficiency);
            }
        }
    }

    // Apply daily consumption: each character eats FOOD_PER_PERSON_PER_DAY food.
    // If the food runs out, the stores are emptied and everyone starves:
    // health and attitude drop (attitude loss is modified by the harmony trait).
    private applyConsumption(): void {
        // Consumption counts the population variable, not the cast of named
        // characters: population >= cast, and may include unnamed people later.
        const people = this.get('population');
        const needed = people * FOOD_PER_PERSON_PER_DAY;
        const available = this.get('food');

        if (available >= needed) {
            // Well fed: pay the food and let resters recover health.
            // A well-fed day also ends any starvation episode, so a later
            // starving day can announce itself again.
            this.adjust('food', -needed);
            this.starvingEpisodeAnnounced = false;
            for (const name of this.getPersonsForTask('rest')) {
                const person = this.getPersonByName(name);
                if (person !== null) {
                    person.setHealth(person.getHealth() + this.getRestHealRate(person));
                }
            }
        } else {
            // Starvation: no one recovers, everyone loses health and attitude.
            // The engine announces the crisis in prose on the first starving day
            // of the episode (workinprogress/starving), once per episode.
            this.set('food', 0);
            if (!this.starvingEpisodeAnnounced) {
                this.starvingEpisodeAnnounced = true;
                this.pendingTriggers.push({ eventName: 'workinprogress/starving' });
            }
            for (const person of this.castOfCharacters) {
                person.setHealth(person.getHealth() - this.getStarvationHealthLoss(person));
                person.adjustAttitude(-this.getStarvationAttitudeLoss(person));
            }
        }

        // Resource decay (unless we have storage)
        if (!this.isBuildingCompleted('storage')) {
            // Lose 10% of resources due to poor storage
            const food = this.get('food');
            const wood = this.get('wood');
            this.adjust('food', -Math.floor(food * 0.1));
            this.adjust('wood', -Math.floor(wood * 0.1));
        }
    }

    // Find a cast member by name (or null if not in the cast)
    public getPersonByName(name: string): Person | null {
        return this.castOfCharacters.find(p => p.getName() === name) || null;
    }

    // True if this person may currently be assigned to this task:
    // characters at or below their forced rest threshold can only rest.
    public canPersonPerformTask(personName: string, taskType: TaskType): boolean {
        if (taskType !== 'rest') {
            const person = this.getPersonByName(personName);
            if (person !== null && person.getHealthFraction() <= this.getForcedRestThreshold(person)) {
                return false;
            }
        }
        return this.canPerformTask(taskType);
    }

    // True if a person's health is high enough to work:
    // above their forced rest threshold.
    public isFitForWork(person: Person): boolean {
        return person.getHealthFraction() > this.getForcedRestThreshold(person);
    }

    // True if the task can be performed (building requirements met) and at least
    // one cast member is fit for work and not already assigned to that task,
    // i.e. someone is actually available to take it on.
    public hasFreeWorkerFor(taskType: TaskType): boolean {
        if (!this.canPerformTask(taskType)) {
            return false;
        }
        return this.castOfCharacters.some(person =>
            this.isFitForWork(person) &&
            this.getTaskForPerson(person.getName()) !== taskType
        );
    }

    // True if a person can be assigned to this task right now:
    // able to perform it (health and building requirements, see
    // canPersonPerformTask) and not already doing it.
    public canPersonTakeTask(person: Person, taskType: TaskType): boolean {
        if (this.getTaskForPerson(person.getName()) === taskType) {
            return false; // already doing this task
        }
        return this.canPersonPerformTask(person.getName(), taskType);
    }

    // Move every character at or below their forced rest threshold (who is not
    // already resting) to the rest task. Called at the start of each daily update.
    // A health demotion remembers the person's former task (see formerTasks),
    // and the day's demotions are carried on the weak trigger so the event can
    // name who went down and what work stopped.
    private enforceForcedRest(): void {
        // A day where everyone is above their forced rest threshold ends any
        // weak episode, so a later collapse can announce itself again.
        if (this.castOfCharacters.every(person => this.isFitForWork(person))) {
            this.weakEpisodeAnnounced = false;
        }
        const demotions: WeakDemotion[] = [];
        for (const assignment of [...this.taskAssignments]) {
            if (assignment.taskType === 'rest') continue;
            if (!this.canPersonPerformTask(assignment.personName, assignment.taskType)) {
                // A healthy builder benched because there is nothing to build is
                // remembered, so the next construction can resume them automatically
                const person = this.getPersonByName(assignment.personName);
                const isHealthDemotion = person !== null
                    && person.getHealthFraction() <= this.getForcedRestThreshold(person);
                if (assignment.taskType === 'build' && person !== null
                    && this.canPerformTask('build') === false
                    && !this.formerBuilders.includes(assignment.personName)) {
                    this.formerBuilders.push(assignment.personName);
                }
                if (isHealthDemotion) {
                    // The engine remembers what the collapsed person was doing,
                    // so they can return to it when they are healthy again and
                    // the weak event can speak of the abandoned work truthfully.
                    this.formerTasks.set(assignment.personName, assignment.taskType);
                    demotions.push({ person: assignment.personName, formerTask: assignment.taskType });
                }
                this.assignPersonToTask(assignment.personName, 'rest');
            }
        }

        // The engine announces a collapse in prose the first time a character
        // is demoted to rest by health (not a benched builder) in an episode
        // (workinprogress/weak), once per episode. The trigger carries the
        // day's demotions, ordered by health ascending (worst off first), ties
        // by cast order, so the event's roles name the two worst off.
        if (demotions.length > 0 && !this.weakEpisodeAnnounced) {
            this.weakEpisodeAnnounced = true;
            const castOrder = new Map(this.castOfCharacters.map((p, i) => [p.getName(), i]));
            demotions.sort((a, b) => {
                const pa = this.getPersonByName(a.person)!;
                const pb = this.getPersonByName(b.person)!;
                const byHealth = pa.getHealth() - pb.getHealth();
                if (byHealth !== 0) return byHealth;
                return (castOrder.get(a.person) ?? 0) - (castOrder.get(b.person) ?? 0);
            });
            this.pendingTriggers.push({ eventName: 'workinprogress/weak', demotions });
        }

        // Former-task resume: a person the engine moved to rest goes back to
        // their remembered task once the update finds them fit for work again.
        // A player-assigned task always wins (the memory is dropped); somebody
        // still resting is resumed. A task that cannot be performed right now
        // (e.g. build with no construction site) keeps its memory until the
        // work exists again, the same way formerBuilders is kept.
        for (const [name, task] of [...this.formerTasks.entries()]) {
            const person = this.getPersonByName(name);
            if (person === null) {
                this.formerTasks.delete(name); // left the cast
                continue;
            }
            const currentTask = this.getTaskForPerson(name);
            if (currentTask !== 'rest') {
                this.formerTasks.delete(name); // the player decided otherwise
                continue;
            }
            if (!this.isFitForWork(person)) continue; // still recovering
            if (this.canPersonPerformTask(name, task)) {
                this.assignPersonToTask(name, task);
                this.formerTasks.delete(name);
            }
        }
    }

    // The task this person was doing when the engine moved them to forced rest,
    // or null if no such memory exists (see enforceForcedRest). Used by the
    // <A task original> text substitution.
    public getFormerTaskForPerson(personName: string): TaskType | null {
        return this.formerTasks.get(personName) ?? null;
    }

    // Work efficiency of a person: 1.0 at or above their work penalty threshold,
    // then proportionally lower, with a floor of 0.1 so the weakest still contribute a little.
    public getWorkEfficiency(person: Person): number {
        const threshold = this.getWorkPenaltyThreshold(person);
        const fraction = person.getHealthFraction();
        if (fraction >= threshold) return 1;
        return Math.max(0.1, fraction / threshold);
    }

    // Health fraction below which a person works at reduced efficiency.
    // Positive divinity characters keep working at lower health;
    // negative divinity characters give up more easily.
    private getWorkPenaltyThreshold(person: Person): number {
        const traitType = person.getTraitType('divinity');
        if (traitType === 'positive') return 0.3;
        if (traitType === 'negative') return 0.75;
        return DEFAULT_WORK_PENALTY_THRESHOLD;
    }

    // Health fraction at or below which a person is moved to the rest task.
    private getForcedRestThreshold(person: Person): number {
        const traitType = person.getTraitType('divinity');
        if (traitType === 'positive') return 0.15;
        if (traitType === 'negative') return 0.375;
        return DEFAULT_FORCED_REST_THRESHOLD;
    }

    // Health lost per starving day. Negative divinity characters suffer more.
    private getStarvationHealthLoss(person: Person): number {
        return person.getTraitType('divinity') === 'negative'
            ? STARVATION_HEALTH_LOSS * 1.25
            : STARVATION_HEALTH_LOSS;
    }

    // Health regained per day of rest. Positive life trait heals 1.5x,
    // negative life trait heals only half as fast.
    private getRestHealRate(person: Person): number {
        const traitType = person.getTraitType('life');
        if (traitType === 'positive') return REST_HEAL_PER_DAY * 1.5;
        if (traitType === 'negative') return REST_HEAL_PER_DAY * 0.5;
        return REST_HEAL_PER_DAY;
    }

    // Attitude lost per starving day. Positive harmony characters take it with
    // patience (half loss), negative harmony characters are more easily angered (double loss).
    private getStarvationAttitudeLoss(person: Person): number {
        const traitType = person.getTraitType('harmony');
        if (traitType === 'positive') return STARVATION_ATTITUDE_LOSS * 0.5;
        if (traitType === 'negative') return STARVATION_ATTITUDE_LOSS * 2;
        return STARVATION_ATTITUDE_LOSS;
    }

    // Expose internal data for UI formatting (read-only interface)
    public getNumericVariables(): ReadonlyMap<string, number> {
        return this.numericData;
    }

    public getBooleanVariables(): ReadonlySet<string> {
        return this.booleanData;
    }

    public getKnownVariables(): ReadonlySet<string> {
        return KNOWN_VARIABLES;
    }

    public getTaskAssignmentsForDebug(): ReadonlyArray<{ personName: string; taskType: TaskType }> {
        return this.taskAssignments;
    }

    public getBuildingsForDebug(): { under: BuildingConstruction[]; completed: BuildingType[] } {
        return { under: this.buildingsUnderConstruction, completed: Array.from(this.completedBuildings) };
    }

    // Check if debug mode is enabled
    public static isDebugMode(): boolean {
        return DEBUG_MODE;
    }

    // Serializable representation of the full data model state
    public toJSON(): SerializedDataModel {
        return {
            numericData: Array.from(this.numericData.entries()),
            booleanData: Array.from(this.booleanData),
            cast: this.castOfCharacters.map(p => p.toJSON()),
            taskAssignments: this.taskAssignments.map(a => ({ ...a })),
            buildingsUnderConstruction: this.buildingsUnderConstruction.map(b => ({ ...b })),
            completedBuildings: Array.from(this.completedBuildings),
            formerBuilders: [...this.formerBuilders],
            formerTasks: Array.from(this.formerTasks.entries()),
            eventLog: [...this.eventLog]
        };
    }

    // Restore state from its serialized form. Replaces all current content.
    public static fromJSON(data: SerializedDataModel): DataModel {
        const model = new DataModel();
        for (const [name, value] of data.numericData) {
            model.numericData.set(name, value);
        }
        for (const name of data.booleanData) {
            model.booleanData.add(name);
        }
        for (const personData of data.cast) {
            model.castOfCharacters.push(Person.fromJSON(personData));
        }
        for (const assignment of data.taskAssignments) {
            model.taskAssignments.push({ ...assignment });
        }
        for (const building of data.buildingsUnderConstruction) {
            model.buildingsUnderConstruction.push({ ...building });
        }
        for (const buildingType of data.completedBuildings) {
            model.completedBuildings.add(buildingType);
        }
        for (const name of data.formerBuilders ?? []) {
            model.formerBuilders.push(name);
        }
        // Tolerant restore: an old save has no former tasks
        for (const [name, task] of data.formerTasks ?? []) {
            model.formerTasks.set(name, task);
        }
        // Tolerant restore: an old save has no event log, and a foreign or
        // hand-edited save may exceed the cap, so the same last-10 rule as
        // addEventLogEntry applies here as well.
        for (const entry of (data.eventLog ?? []).slice(-10)) {
            model.eventLog.push(entry);
        }
        return model;
    }
}
