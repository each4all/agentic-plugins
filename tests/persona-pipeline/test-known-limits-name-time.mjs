// ADR-0073 Decision 5, items 1 and 4 (amendment of 2026-12-12, the fifth
// critique of the Known limits write): the heading-name match takes time
// linear in the heading, and so does the check of an interrupted write's
// replay that a text it no longer reads ends in the section at the start of a
// line. Large tier (scripts/data/test-tiers.json): each case runs in a
// child process bounded in real time, far above what a linear match takes
// (milliseconds) and far below what a pattern that reads one character two
// ways takes on these headings (hours: a numeral letter that is also a letter,
// a `)` the label's tail also takes). A child, since a match that backtracks
// holds its thread: no timer in it fires until the match ends.

import { describe, it } from 'node:test';
import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { personaInfo, personasFor } from './_personas.mjs';

const personas = personasFor('scripts/lib/known-limits.mjs');
deepStrictEqual(personas, ['designer', 'engineer', 'founder']);

// Each heading as an expression the child evaluates: a million-character one
// passes in no argument.
const CASES = [
  ['a dotted chain of numeral letters', "`${'i.'.repeat(80)}i z`"],
  ['one in parentheses', "`(${'x.'.repeat(80)}x z`"],
  ['one after a section sign', "`\\u00a7${'v-'.repeat(80)}v z`"],
  ['a run of closing parentheses after the label', "`known limits (${')'.repeat(1_000_000)}a`"],
  // The runs of symbols set aside before and after the name (amendment of
  // the sixth critique): a pattern anchored at the end retried the run from
  // each of its characters.
  ['a run of symbols after the name, then a letter', "`known limits ${'\\u2605 '.repeat(200_000)}a`"],
  ['a run of symbols before another word', "`${'\\u2605 '.repeat(200_000)}a known limits`"],
];

for (const persona of personas) {
  const lib = pathToFileURL(personaInfo(persona).path('scripts/lib/known-limits.mjs')).href;
  describe(`${persona}: the Known limits heading name, in linear time`, () => {
    for (const [what, expr] of CASES) {
      it(`reads a heading built to backtrack (${what}) as another heading at once`, () => {
        const code = `const K = await import(${JSON.stringify(lib)});
const E1 = { key: 'finding:F1', severity: 'MAJOR', statement: 'S.', why: 'W.', revisit: 'R.' };
const t = K.planWrite('# Plan\\n\\n## ' + ${expr} + '\\n\\nText.\\n', { upsert: [E1] }).target;
process.stdout.write(String((t.match(/^## Known limits$/gm) ?? []).length));`;
        const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 60_000 });
        strictEqual(r.signal, null, `the match was stopped after 60 s (${what})`);
        strictEqual(r.status, 0, r.stderr);
        strictEqual(r.stdout, '1');
      });
    }
    it('reads a replayed text with a long blank run before a space and the section as no written section at once', () => {
      // Line endings mixed above, so the document is not read in the
      // writer's form, and 300 000 blank lines: a check that retried the
      // blank run from each line break took minutes here.
      const code = `const K = await import(${JSON.stringify(lib)});
const E1 = { key: 'finding:F1', severity: 'MAJOR', statement: 'S.', why: 'W.', revisit: 'R.' };
const plan = K.planWrite('# Plan\\n', { upsert: [E1] });
const op = { from_sha256: 'x', to_sha256: 'y', from_region: '', to_region: plan.target.slice(plan.cut) };
const section = op.to_region.replace(/^(?:[ \\t]*\\r?\\n)*/, '');
process.stdout.write(K.pendingState(op, '# Plan\\r\\n\\n' + '\\n'.repeat(300000) + ' ' + section));`;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 60_000 });
      strictEqual(r.signal, null, 'the check was stopped after 60 s');
      strictEqual(r.status, 0, r.stderr);
      strictEqual(r.stdout, 'third');
    });
  });
}
