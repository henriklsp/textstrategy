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

    // Create a new Person for a generated dialog role: a random name from the
    // pool (never one already used by the cast or another generated role in
    // the same dialog), a random gender, and exactly the given set traits
    // (unset trait slots stay empty, like any person lacking the trait).
    // An exhausted pool falls back to a distinguishing suffix rather than throw.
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
        for (const trait of setTraits) {
            if (trait.isNegative) {
                person.addNegativeTrait(trait.traitName);
            } else {
                person.addPositiveTrait(trait.traitName);
            }
        }
        return person;
    }
}
