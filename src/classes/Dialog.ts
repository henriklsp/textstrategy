import { Event } from './Event';
import { Section } from './Section';
import { Choice } from './Choice';
import { DataModel } from './DataModel';
import { EffectContext } from './Effect';
import { Person } from './Person';
import { PersonSelection } from './PersonSelection';
import { NamePool } from './NamePool';
import { TextSubstitution, TextSubstitutionContext } from './TextSubstitution';
import { RoleAssigner } from './RoleAssigner';
import { PrerequisiteContext } from './Prerequisite';

// Callback interface for dialog events
export interface DialogCallback {
    onDialogEnd: () => void;
    onDialogUpdated: () => void;
    onError?: (error: string | Error) => void;
}

// Scheduler callback for effects (optional; needed for EventEffect)
export type EffectScheduler = (eventName: string, delayDays: number) => void;

// Handles all dialog logic: navigation, effects, and completion.
// UI calls dialogChoiceSelected when user makes a choice.
// A choice that points to a non-existent section ends the dialog.
// A section without (visible) choices is the end of the dialog: the UI decides how
// to let the player move on, and calls endDialog().
export class Dialog implements EffectContext, TextSubstitutionContext, PrerequisiteContext {
    public readonly dataModel: DataModel;
    private event: Event;
    private currentSection: Section | null = null;
    private callback: DialogCallback;
    private effectScheduler: EffectScheduler | null = null;
    private isActive: boolean = false;
    private roleToPerson: Map<string, Person>;
    // Role bindings pinned before any role scoring (role letter -> person name,
    // or null for a role pinned unbound). Engine triggers use this so an event
    // can be about a specific cast member the engine itself chose, e.g. the
    // weak trigger binds its collapsed persons to roles A and B. A role pinned
    // unbound (null) is never scored and stays unassigned for this dialog.
    private readonly preassignedRoles: ReadonlyMap<string, string | null>;
    private readonly substitution: TextSubstitution;
    // Random subsection picks (<?a;b>) for the current section, by order of occurrence.
    // Picked once when the section is entered, so showing the text again does not change it.
    private randomPicks: number[] = [];
    private randomCursor = 0;
    // Choice variables: capture player choices for use in text and effects
    private choiceVariables: Map<string, string> = new Map();
    private pendingChoiceCapture: string | null = null;

    constructor(event: Event, dataModel: DataModel, callback: DialogCallback,
                preassignedRoles?: { role: string; person: string | null }[]) {
        this.event = event;
        this.dataModel = dataModel;
        this.callback = callback;
        this.roleToPerson = new Map<string, Person>();
        this.preassignedRoles = new Map((preassignedRoles ?? []).map(b => [b.role, b.person]));
        this.substitution = new TextSubstitution(this);
    }

    // Set the scheduler callback for effects that need to schedule events
    public setEffectScheduler(scheduler: EffectScheduler): void {
        this.effectScheduler = scheduler;
    }

    // Start the dialog at the first section
    public start(): void {
        try {
            const startingSection = this.event.getStartingSection();
            if (!startingSection) {
                const errorMsg = "No starting section found in event";
                console.error(errorMsg);
                this.reportError(errorMsg);
                this.isActive = false;
                this.callback.onDialogEnd();
                return;
            }
            this.isActive = true;
            // Reset choice variables at dialog start
            this.choiceVariables.clear();
            this.pendingChoiceCapture = null;
            this.enterSection(startingSection);
        } catch (error) {
            this.reportError(error as Error);
            this.isActive = false;
            this.callback.onDialogEnd();
        }
    }

    // Current section (null before start or if the event has no sections)
    public getCurrentSection(): Section | null {
        return this.currentSection;
    }

    // EffectContext / TextRenderContext: the Person selected for a dialog role (A, B, ...)
    public getPersonForRole(roleName: string): Person | undefined {
        return this.roleToPerson.get(roleName);
    }

    // EffectContext: Set pending choice capture for the next choice
    public setPendingChoiceCapture(variableName: string): void {
        this.pendingChoiceCapture = variableName;
    }

    // EffectContext: Get a previously captured choice variable
    public getChoiceVariable(variableName: string): string | undefined {
        return this.choiceVariables.get(variableName);
    }

    // EffectContext: schedule an event (used by EventEffect)
    public scheduleEvent(eventName: string, delayDays: number): void {
        if (this.effectScheduler) {
            this.effectScheduler(eventName, delayDays);
        }
    }

    // TextRenderContext: random pick for the next <?...> in the current section
    public pickRandom(count: number): number {
        const k = this.randomCursor++;
        let index = this.randomPicks[k];
        if (index === undefined || index >= count) {
            index = Math.floor(Math.random() * count);
            this.randomPicks[k] = index;
        }
        return index;
    }

    // Report an error through the callback if available
    private reportError(error: string | Error): void {
        if (this.callback.onError) {
            this.callback.onError(error);
        }
    }

    // Get the text of the current section with variable substitutions.
    // Line breaks from the source text are kept; the UI decides how to lay them out.
    public getCurrentText(): string {
        if (!this.currentSection) return "";
        this.randomCursor = 0;
        return this.substitution.substitute(this.currentSection.getText());
    }

    // Get available choices for the current section with the same tag substitution
    // as section text (roles, pronouns like <E him>, variables). The UI renders the
    // text as returned and does not substitute anything itself.
    // Choices that contain unassigned roles are hidden (treated as if prerequisites are false).
    // An empty list means the dialog is at its end (see endDialog).
    public getCurrentChoices(): Choice[] {
        if (!this.currentSection) return [];
        return this.getVisibleChoices(this.currentSection)
            .filter(choice => {
                // Hide choices that contain unassigned role tags (checked on the raw text)
                const roleTagMatch = choice.getText().match(/<([A-Za-z]\w*)>/);
                if (roleTagMatch && !this.roleToPerson.has(roleTagMatch[1])) {
                    return false;
                }
                return true;
            })
            .map(choice => {
                const originalText = choice.getText();
                const processedText = this.substitution.substitute(originalText);

                // If the text changed, create a new Choice with the processed text
                // Keep the same prerequisites and section reference
                if (processedText !== originalText) {
                    return new Choice(processedText, choice.getPrerequisites(), choice.getSection());
                }
                return choice;
            });
    }

    // Called by UI when user selects a choice
    public dialogChoiceSelected(choice: Choice): void {
        if (!this.isActive) return;

        try {
            // Capture choice if pending
            if (this.pendingChoiceCapture) {
                const choiceText = choice.getText();
                this.choiceVariables.set(this.pendingChoiceCapture, choiceText);
                this.pendingChoiceCapture = null;
            }

            const targetSection = choice.getSection();
            if (!targetSection) {
                // Target section does not exist - dialog ends
                this.endDialog();
                return;
            }

            // Navigate to the target section (resolves roles and applies its effects)
            this.enterSection(targetSection);

            // Update the UI with the new section
            this.callback.onDialogUpdated();
        } catch (error) {
            this.reportError(error as Error);
            this.callback.onDialogUpdated();
        }
    }

    // End the dialog (e.g. when the player moves on from a section without choices)
    public endDialog(): void {
        if (!this.isActive) return;
        this.isActive = false;
        this.callback.onDialogEnd();
    }

    // Choices whose prerequisites are met (checked against this Dialog, so
    // prerequisites can use the DataModel and the current role assignments)
    private getVisibleChoices(section: Section): Choice[] {
        return section.getChoices().filter(choice => choice.arePrerequisitesMet(this));
    }

    // Enter a section: reset random picks, resolve roles, then apply effects
    private enterSection(section: Section): void {
        this.currentSection = section;
        this.randomPicks = [];
        try {
            this.resolvePersonSelections();
            this.applyCurrentSectionEffects();
        } catch (error) {
            this.reportError(error as Error);
            throw error;
        }
    }

    // Resolve PersonSelections for the current section.
    // Generated-character roles (*E: new) do not participate in the scoring:
    // instead the engine creates a fresh Person for them (NamePool: a name not
    // used by the cast or another role of this dialog, a random gender, and
    // exactly one positive, one negative and one tertiary trait, three different
    // aspects). The generated Person then behaves as a normal
    // role, and because roleToPerson persists across sections, later sections
    // (and the [join role] effect) keep referring to the same newcomer.
    // For the remaining roles: find the assignment of Persons with the highest
    // total score. Assigns as many roles as possible; unassigned roles remain
    // undefined.
    // Caveat: a role letter that was generated (*E: new) in one section must not
    // reappear as a normal (non-generated) role in a later section of the same
    // dialog: normal scoring would then reassign it and overwrite roleToPerson,
    // losing the generated newcomer.
    private resolvePersonSelections(): void {
        if (!this.currentSection) return;

        const selections = this.currentSection.getPersonSelections();
        if (selections.length === 0) return;

        const generated = selections.filter(selection => selection.isGeneratedRole());
        const normal = selections.filter(selection => !selection.isGeneratedRole());

        for (const selection of generated) {
            // Keep the person already created for this role on an earlier
            // section of the same dialog; generate only on first appearance.
            if (this.roleToPerson.has(selection.getRoleName())) continue;
            const person = NamePool.generate(
                selection.getSetTraits(),
                this.dataModel.getCast(),
                Array.from(this.roleToPerson.values())
            );
            this.roleToPerson.set(selection.getRoleName(), person);
        }

        if (normal.length === 0) return;

        // Engine-provided role bindings win over scoring (see preassignedRoles).
        // The bound person takes the role and is not available to the other
        // roles' scoring; a role pinned unbound stays unassigned. A binding to
        // a person who is not in the cast pins the role unbound as well.
        const boundPersons: Person[] = [];
        for (const selection of normal) {
            const roleName = selection.getRoleName();
            if (!this.preassignedRoles.has(roleName)) continue;
            const boundName = this.preassignedRoles.get(roleName)!;
            const person = boundName === null ? null : this.dataModel.getPersonByName(boundName);
            if (person === null) {
                this.roleToPerson.delete(roleName);
                continue;
            }
            this.roleToPerson.set(roleName, person);
            boundPersons.push(person);
        }
        const toScore = normal.filter(selection => !this.preassignedRoles.has(selection.getRoleName()));
        if (toScore.length === 0) return;

        const cast = this.dataModel.getCast().filter(p => !boundPersons.includes(p));
        const best = RoleAssigner.findBestAssignment(toScore, cast, this.dataModel);
        toScore.forEach((selection, i) => {
            const person = best[i];
            if (person) {
                this.roleToPerson.set(selection.getRoleName(), person);
            } else {
                // Role is unassigned - ensure it's not in the map
                this.roleToPerson.delete(selection.getRoleName());
            }
        });
    }

    // Apply effects from the current section
    private applyCurrentSectionEffects(): void {
        if (!this.currentSection) return;
        for (const effect of this.currentSection.getEffects()) {
            try {
                effect.takeEffect(this.dataModel, this);
            } catch (error) {
                this.reportError(error as Error);
                throw error;
            }
        }
    }
}

