import { Person } from './Person';
import { TraitRequirement } from './PersonSelection';

// Generates named characters for story events (a "someone wants to join" role,
// written *E: new). Curated Norse-style name lists in the intro's naming
// register, one half male and one half female. All generation randomness goes
// through Math.random so the seeded e2e run stays reproducible.
export class NamePool {
    // Names in the register of the intro's cast (Agnar, Eya, Arik, Elrid class);
    // the default cast's own names are additionally filtered out at generation.
    private static readonly maleNames: string[] = [
        'Halvard', 'Orm', 'Ketil', 'Steinarr', 'Thorgils', 'Vidar', 'Egil',
        'Skeggi', 'Gorm', 'Hrafn', 'Kolbein', 'Ulf', 'Ragnvald', 'Arne'
    ];

    private static readonly femaleNames: string[] = [
        'Ylva', 'Thora', 'Sigrid', 'Astrid', 'Gro', 'Hjordis', 'Ragna',
        'Gudrun', 'Ingrid', 'Svala', 'Bergliot', 'Liv', 'Tove', 'Vedis'
    ];

    // The four deific aspects. Every generated character is dealt its trait
    // slots from these, and never the same aspect twice.
    private static readonly aspects: string[] = ['divinity', 'magic', 'life', 'harmony'];

    // Create a new Person for a generated dialog role: a random name from the
    // pool (never one already used by the cast or another generated role in
    // the same dialog), a random gender, and exactly one positive, one
    // negative and one tertiary trait, always three different traits. Traits
    // given in the role line (*E: new life, -harmony) keep their slot; every
    // empty slot is dealt a random unused aspect. An exhausted name pool
    // falls back to a distinguishing suffix rather than throw.
    public static generate(setTraits: TraitRequirement[], cast: Person[], extraPeople: Person[] = []): Person {
        const gender = Math.random() < 0.5 ? 'male' : 'female';
        const pool = gender === 'male' ? this.maleNames : this.femaleNames;
        const taken = new Set<string>([
            ...cast.map(p => p.getName()),
            ...extraPeople.map(p => p.getName())
        ]);
        const candidates = pool.filter(name => !taken.has(name));
        let name: string;
        if (candidates.length > 0) {
            name = candidates[Math.floor(Math.random() * candidates.length)];
        } else {
            // Every name in this gender's list is taken: reuse one with a
            // distinguishing suffix. Never throws: the event must always play.
            name = pool[Math.floor(Math.random() * pool.length)] + ' the Younger';
        }

        const person = new Person(name);
        person.setGender(gender);
        const used = new Set<string>();
        for (const trait of setTraits) {
            used.add(trait.traitName);
            if (trait.isNegative) {
                person.addNegativeTrait(trait.traitName);
            } else {
                person.addPositiveTrait(trait.traitName);
            }
        }
        // Fill every empty slot with a random aspect not already used, so the
        // three traits are always different: nothing else is possible.
        const deal = (add: (trait: string) => void): void => {
            const candidates = NamePool.aspects.filter(t => !used.has(t));
            const pick = candidates[Math.floor(Math.random() * candidates.length)];
            used.add(pick);
            add(pick);
        };
        if (!setTraits.some(t => !t.isNegative)) deal(t => person.addPositiveTrait(t));
        if (!setTraits.some(t => t.isNegative)) deal(t => person.addNegativeTrait(t));
        deal(t => person.addTertiaryTrait(t));
        return person;
    }
}

