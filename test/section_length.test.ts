import * as fs from 'fs';
import * as path from 'path';
import { EventParser } from '../src/classes/EventParser';

// Every section in every story file must contain at least 100 words of
// narrative text. Counted via the parser's Section.getText(), so // comment
// lines, [effect] lines, *role* headers, and #choice lines are excluded
// (the parser already separates them from the section's text). Substitution
// tags (<...>) are stripped before counting; variation arms count as written.
// A section under 100 words is invalid content (Henrik, 2026-01-01), so this
// is a content-validity check, not a prose pin.
// workinprogress/ files join the floor as their prose rewrites land; the two
// engine-triggered crisis events landed with cycle 10. The remaining
// workinprogress files (placeholder or redo-gated) wait for their rewrites.

const textDir = path.join(__dirname, '..', 'text');

// pool.txt is a manifest, style-examples.txt is a style reference.
const EXCLUDED = new Set(['pool.txt', 'style-examples.txt']);

// Rewritten drafts that now meet the floor (path relative to text/)
const WORKINPROGRESS_INCLUDED = ['starving.txt', 'weak.txt'];

const storyFiles = fs
    .readdirSync(textDir)
    .filter(name => name.endsWith('.txt') && !EXCLUDED.has(name))
    .filter(name => fs.statSync(path.join(textDir, name)).isFile())
    .map(name => path.join(textDir, name))
    .concat(WORKINPROGRESS_INCLUDED.map(name =>
        path.join(textDir, 'workinprogress', name)));

function wordCount(text: string): number {
    const withoutTags = text.replace(/<[^>]*>/g, ' ');
    return (withoutTags.match(/\S+/g) || []).length;
}

describe('section length', () => {
    test('every section in every story file has at least 100 words', () => {
        expect(storyFiles.length).toBeGreaterThan(0);

        const tooShort: string[] = [];

        for (const file of storyFiles) {
            const parser = new EventParser();
            const event = parser.parseFileSync(file);
            for (const section of event.getSections()) {
                const words = wordCount(section.getText());
                if (words < 100) {
                    tooShort.push(`${file} §${section.getSectionNumber()}: ${words} words`);
                }
            }
        }

        // A failure lists every section that is too short, with its word count.
        if (tooShort.length > 0) {
            console.error('Sections with fewer than 100 words:');
            for (const s of tooShort) console.error('  ' + s);
        }
        expect(tooShort.join('\n')).toBe('');
    });
});
