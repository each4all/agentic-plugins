// ADR-0073 Decision 5, items 1, 4 and 5 (amendments of 2026-12-11 and 12): a
// document's closing Known limits section. Its form, its ids and the proof
// that one recorded write changed it and nothing else are held in process
// through the pure module; the write protocol (recorded pending, written,
// acknowledged, completed after an interruption, refused in a third state or
// beside a concurrent edit) and the K-3 evidence (an exact limits write is
// carried, an adjacent edit is left) through the functions the CLI calls on a
// real checkout; one CLI call per persona covers the dispatcher's own
// branches.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, rejects, strictEqual, throws } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { personaInfo, personasFor } from './_personas.mjs';

const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_')));
const personas = personasFor('scripts/lib/known-limits.mjs');
deepStrictEqual(personas, ['designer', 'engineer', 'founder']);

const E1 = { key: 'finding:F1', severity: 'MAJOR', statement: 'Pricing tiers are untested.', why: 'The plan names them as hypotheses.', revisit: 'After the first pilot.' };
const E2 = { key: 'finding:F2', severity: 'MINOR', statement: 'The glossary is short.', why: 'No decision rests on it.', revisit: 'At the next revision.' };
const SECTION_1 = '## Known limits\n\n<!-- next K-2 -->\n\n- **K-1** (MAJOR) Pricing tiers are untested.\n'
  + '  - Why it does not change the verdict: The plan names them as hypotheses.\n  - Revisit when: After the first pilot.\n';

for (const persona of personas) {
  const P = personaInfo(persona);
  const K = await import(pathToFileURL(P.path('scripts/lib/known-limits.mjs')).href);
  const refused = (fn, code) => throws(fn, (err) => err instanceof K.KnownLimitsError && err.code === code);
  const mark = (plan) => ({ issued: plan.issued, keys: plan.keys });

  describe(`${persona}: the Known limits section, in process`, () => {
    it('adds the closing section once, owning the blank run before it, and a rerun of the same entry changes nothing', () => {
      for (const [doc, prefix] of [['# Plan\n\nBody.\n', '# Plan\n\nBody.'], ['# Plan\n\nBody.', '# Plan\n\nBody.'], ['# Plan\n\nBody.\n\n\n  \n', '# Plan\n\nBody.'], ['', '']]) {
        const plan = K.planWrite(doc, { upsert: [E1] });
        strictEqual(plan.target, prefix === '' ? SECTION_1 : `${prefix}\n\n${SECTION_1}`);
        strictEqual(plan.cut, prefix.length);
        strictEqual(plan.from_region, doc.slice(prefix.length));
        deepStrictEqual(plan.assigned, [{ id: 'K-1', key: 'finding:F1', new: true }]);
        const again = K.planWrite(plan.target, { upsert: [E1] }, mark(plan));
        strictEqual(again.unchanged, true);
        strictEqual(again.target, plan.target);
        const op = {
          cut: plan.cut, from_region: plan.from_region, to_region: plan.to_region,
          from_sha256: K.sha256(doc), to_sha256: K.sha256(plan.target), prefix_sha256: K.sha256(doc.slice(0, plan.cut)),
        };
        strictEqual(K.proveOperation(doc, plan.target, op), null);
        if (prefix !== '') {
          // A record made over two versions whose text before the section
          // differs (same length) proves nothing, its hashes notwithstanding.
          const forged = doc.replace('Body', 'Bodz');
          strictEqual(K.proveOperation(forged, plan.target, { ...op, from_sha256: K.sha256(forged) }), 'the text before the section differs');
        }
      }
    });

    it('keeps the trailing blanks of the last line of text, which are text before the section, not its separator', () => {
      for (const doc of ['# Plan\n\nBody.  \n', '# Plan\n\nBody.\t \n\n  \n', '# Plan\n\nBody.  ']) {
        const plan = K.planWrite(doc, { upsert: [E1] });
        strictEqual(plan.target.slice(0, plan.cut), doc.slice(0, doc.indexOf('Body.') + 'Body.'.length) + (doc.includes('\t') ? '\t ' : '  '));
        ok(plan.target.endsWith(`\n\n${SECTION_1}`));
      }
    });

    it('keeps a CRLF document CRLF, and refuses a bare CR or mixed line endings', () => {
      const plan = K.planWrite('# Plan\r\n\r\nBody.\r\n', { upsert: [E1] });
      strictEqual(plan.target, `# Plan\r\n\r\nBody.\r\n\r\n${SECTION_1.replaceAll('\n', '\r\n')}`);
      deepStrictEqual(K.documentEntries(plan.target).map((e) => e.id), ['K-1']);
      refused(() => K.planWrite('a\rb\n', { upsert: [E1] }), 'line-endings');
      refused(() => K.planWrite('a\r\nb\n', { upsert: [E1] }), 'line-endings');
    });

    it('updates an entry by its key or id, never reuses a removed id, and the counter travels with the document', () => {
      const one = K.planWrite('# Plan\n', { upsert: [E1, E2] });
      deepStrictEqual(one.assigned.map((a) => a.id), ['K-1', 'K-2']);
      const byKey = K.planWrite(one.target, { upsert: [{ ...E1, statement: 'Changed.' }] }, mark(one));
      deepStrictEqual(byKey.assigned, [{ id: 'K-1', key: 'finding:F1', new: false }]);
      const removed = K.planWrite(byKey.target, { remove: ['K-2'] }, mark(byKey));
      deepStrictEqual(removed.removed, ['K-2']);
      match(removed.target, /<!-- next K-3 -->/);
      // With no record at all (another workflow), the counter alone keeps K-2 retired.
      const fresh = K.planWrite(removed.target, { upsert: [{ ...E2, key: 'finding:F9' }] });
      deepStrictEqual(fresh.assigned.map((a) => a.id), ['K-3']);
      // The record's mark keeps it retired when the counter was cut back by hand.
      const cutBack = removed.target.replace('next K-3', 'next K-2');
      deepStrictEqual(K.planWrite(cutBack, { upsert: [{ ...E2, key: 'finding:F9' }] }, mark(removed)).assigned.map((a) => a.id), ['K-3']);
      // A key whose entry was removed gets a new id; an update of a removed id is refused.
      deepStrictEqual(K.planWrite(removed.target, { upsert: [E2] }, mark(removed)).assigned, [{ id: 'K-3', key: 'finding:F2', new: true }]);
      refused(() => K.planWrite(removed.target, { upsert: [{ ...E2, id: 'K-2' }] }, mark(removed)), 'unknown-id');
      // Removing a retired id again changes nothing; one never issued is refused.
      strictEqual(K.planWrite(removed.target, { remove: ['K-2'] }, mark(removed)).unchanged, true);
      refused(() => K.planWrite(removed.target, { remove: ['K-7'] }, mark(removed)), 'unknown-id');
    });

    it('renders an accepted entry with its effect, gate and decision, and a CRITICAL only as accepted', () => {
      const accepted = { key: 'ledger:0123456789abcdef:G2-F1', severity: 'CRITICAL', accepted: true, statement: 'Contrast fails on the hero.', effect: 'The verdict is conditional on it.', gate: 'critique-cap', decision: '2026-12-11T10:00:00Z', revisit: 'When the palette changes.' };
      const plan = K.planWrite('# Spec\n', { upsert: [accepted], label: '알려진 한계' });
      strictEqual(plan.target, '# Spec\n\n## Known limits (알려진 한계)\n\n<!-- next K-2 -->\n\n- **K-1** (CRITICAL, accepted) Contrast fails on the hero.\n'
        + '  - Effect on the verdict: The verdict is conditional on it.\n  - Accepted at: critique-cap, owner decision of 2026-12-11T10:00:00Z\n  - Revisit when: When the palette changes.\n');
      deepStrictEqual(K.documentEntries(plan.target)[0], { id: 'K-1', severity: 'CRITICAL', accepted: true, statement: 'Contrast fails on the hero.', effect: 'The verdict is conditional on it.', gate: 'critique-cap', decision: '2026-12-11T10:00:00Z', revisit: 'When the palette changes.' });
      // The ledger finding id lives in the record's key, never in the section.
      deepStrictEqual(plan.keys, { 'ledger:0123456789abcdef:G2-F1': 'K-1' });
      refused(() => K.planWrite('# Spec\n', { upsert: [{ ...E1, severity: 'CRITICAL' }] }), 'bad-entry');
      refused(() => K.planWrite('# Spec\n', { upsert: [{ ...accepted, gate: 'scope-routing' }] }), 'bad-entry');
    });

    it('refuses a discovery label in a field, the label or an entry already in the section', () => {
      refused(() => K.planWrite('# Plan\n', { upsert: [{ ...E1, statement: 'Found by [Peer] review.' }] }), 'bad-field');
      refused(() => K.planWrite('# Plan\n', { upsert: [{ ...E1, why: 'A PEER-ONLY finding.' }] }), 'bad-field');
      refused(() => K.planWrite('# Plan\n', { upsert: [E1], label: '[Both]' }), 'bad-field');
      refused(() => K.planWrite('# Plan\n', { upsert: [{ ...E1, statement: 'Seen by [Claude Code].' }] }), 'bad-field');
      refused(() => K.planWrite('# Plan\n', { upsert: [{ ...E1, why: 'From [codex-cli].' }] }), 'bad-field');
      // Prose that only uses the words is no label.
      ok(K.planWrite('# Plan\n', { upsert: [{ ...E1, why: 'A local-only synthesis covered it.' }] }).target.includes('local-only'));
      const labelled = SECTION_1.replace('Pricing tiers are untested.', 'Pricing [codex] tiers.');
      refused(() => K.planWrite(`# Plan\n\n${labelled}`, { upsert: [E2] }), 'bad-field');
    });

    it('refuses a document whose section is not the closing one, is hand-edited, or is named in another form', () => {
      const doc = `# Plan\n\nBody.\n\n${SECTION_1}`;
      // Something after the section: a heading, a Setext heading, prose, a fence.
      for (const tail of ['\n# Appendix\n', '\nAppendix\n===\n', '\nA closing remark.\n', '\n```\ncode\n```\n']) {
        refused(() => K.planWrite(doc + tail, { upsert: [E2] }), 'not-closing');
      }
      // A hand edit inside the section: a changed separator line, an entry out of form.
      refused(() => K.planWrite(doc.replace('  - Revisit when:', '  - Revisit:'), { upsert: [E2] }), 'section-form');
      refused(() => K.planWrite(doc.replace('<!-- next K-2 -->\n\n', '<!-- next K-2 -->\n\n\n'), { upsert: [E2] }), 'section-form');
      refused(() => K.planWrite(doc.replace('next K-2', 'next K-1'), { upsert: [E2] }), 'counter');
      // Entries out of id order parse, but are not the form this writer keeps.
      const two = K.planWrite('# Plan\n', { upsert: [E1, E2] }).target;
      const [head, rest] = [two.slice(0, two.indexOf('- **K-1**')), two.slice(two.indexOf('- **K-1**'))];
      const swapped = head + rest.slice(rest.indexOf('- **K-2**')) + rest.slice(0, rest.indexOf('- **K-2**'));
      refused(() => K.planWrite(swapped, { upsert: [E1] }), 'section-form');
      // A CRITICAL already in the section, not accepted, is no known limit.
      refused(() => K.planWrite(doc.replace('(MAJOR)', '(CRITICAL)'), { upsert: [E2] }), 'bad-entry');
      refused(() => K.planWrite(doc + SECTION_1.slice(SECTION_1.indexOf('- **K-1**')), { upsert: [E2] }), 'duplicate-id');
      // The heading in another form or place.
      refused(() => K.planWrite('# Plan\n\nKnown limits\n------------\n', { upsert: [E1] }), 'heading-form');
      refused(() => K.planWrite('# Plan\n\n### Known limits\n', { upsert: [E1] }), 'heading-form');
      refused(() => K.planWrite('# Plan\n\n## Known   limits\n', { upsert: [E1] }), 'heading-form');
      refused(() => K.planWrite('# Plan\n\n- ## Known limits\n', { upsert: [E1] }), 'heading-form');
      // A Setext heading over two lines, a section number, a colon or full
      // stop, an invisible format character: the same name, in another form.
      for (const h of [
        'Known\nlimits\n---', '## 7. Known limits', '## 1) Known limits', '## A.2 Known limits', '## Known limits:', '## Known limits.',
        '## Known\u200b limits', '## Known lim\u00adits', '## Known lim\u200eits',
        // Section numbers: Roman, in parentheses, after a section sign, with
        // a dash or a colon, full-width, of four digits, dotted with a letter.
        '## II. Known limits', '## IV. Known limits', '## (1) Known limits', '## \u00a77 Known limits', '## 7 - Known limits', '## 7: Known limits',
        '## \uff17. Known limits', '## 1000. Known limits', '## 1.a Known limits',
        // A run of punctuation after the name, the words joined or hyphenated,
        // and other characters a reader does not see.
        '## Known limits...', '## Known limits\u2026', '## Known limits!', '## Known-limits', '## Known\u200blimits', '## Known\u034f limits', '## Kno\ufe0fwn limits',
        // Any punctuation or symbol ends the name; a number may carry a letter
        // or more digits.
        '## Known limits;', '## Known limits \u2014', '## Known limits *', '## Known limits\u3002', '## 7a. Known limits', '## 12345. Known limits',
        '## Known limits (a) and (b)', '## Known limits (draft).',
        // Symbols before the name, spaces inside the marks, a numeral up to
        // XXXIX, more than one closing parenthesis.
        '## \u26a0\ufe0f Known limits', '## \ud83d\udea7 Known limits', '## \u00a77 \u2014 Known limits', '## ( 7 ) Known limits', '## 7 : Known limits',
        '## XXXIX. Known limits', '## IX) Known limits', '## Known limits (draft))',
        // A dotted number ending in a dash, a pictograph a normalization
        // turns into letters.
        '## A.2a \u2014 Known limits', '## A.2: Known limits', '## \u2139\ufe0f Known limits', '## \u2122 Known limits', '## \u200b\u2139\ufe0f Known limits', '## \u2605 Known limits', '## \u200b\u24b6. Known limits',
        // A dash after the symbols, a keycap, a symbol after the name that a
        // normalization turns into a letter.
        '## \u26a0\ufe0f \u2014 Known limits', '## 1\ufe0f\u20e3 Known limits', '## #\ufe0f\u20e3 Known limits', '## Known limits \u2139\ufe0f', '## Known limits (draft) \u2139\ufe0f',
        '## Known limits \u2139\ufe0f:', '## Known limits \u2139\ufe0f!',
      ]) {
        refused(() => K.planWrite(`# Plan\n\n${h}\n\nText.\n`, { upsert: [E1] }), 'heading-form');
      }
      // Other words before or after the name make another heading: a bare
      // number or letter is a word, and a label closed before more words.
      for (const h of [
        '## Our known limits', '## Known limits: memory and speed', '## Known limits: (memory) and performance',
        '## 3 known limits', '## 10 Known limits', '## A known limits', '## Known limits (memory) and performance', '## 7. Known limits (prototype) and next steps',
        // A word that is no Roman numeral is no section number.
        '## Mild: known limits', '## Civil. Known limits',
        // An acronym, a numeral past XXXIX, digits with a letter before a
        // colon or a dash, digits past six.
        '## CLI: Known limits', '## ML - known limits', '## CD. Known limits', '## 3D: Known limits', '## MIX. Known limits', '## XL. Known limits', '## 1234567. Known limits',
        // Symbols set aside, the words after the name still make another.
        '## \u26a0\ufe0f Known limits: memory', '## Known limits of \u2605',
      ]) {
        ok(K.planWrite(`# Plan\n\n${h}\n\nText.\n`, { upsert: [E1] }).target.endsWith(SECTION_1), h);
      }
      refused(() => K.planWrite(`${doc}\n## Known limits\n`, { upsert: [E1] }), 'duplicate-section');
      // An unclosed fence at the end would swallow the section: refused, nothing planned.
      refused(() => K.planWrite('# Plan\n\n```\nopen fence\n', { upsert: [E1] }), 'end-unfit');
    });

    it('reads a real heading between two fences as the section, and one inside a fence as text', () => {
      const between = `\`\`\`\na\n\`\`\`\n\n${SECTION_1}`;
      deepStrictEqual(K.documentEntries(between).map((e) => e.id), ['K-1']);
      const fenced = '# Plan\n\n```\n## Known limits\n```\n';
      const plan = K.planWrite(fenced, { upsert: [E1] });
      strictEqual(plan.target, `${fenced}\n${SECTION_1}`);
    });

    it('refuses a byte-order mark, a line separator, a C1 control or a lone surrogate in a field, and a ledger finding that is no string; reads a longer heading as another one', () => {
      refused(() => K.planWrite('\ufeff# Plan\n', { upsert: [E1] }), 'bom');
      refused(() => K.documentEntries(`\ufeff${SECTION_1}`), 'bom');
      for (const bad of ['a\u2028b', 'a\u0085b', 'a\ud800b', '\ufeffa']) refused(() => K.checkRequest({ upsert: [{ ...E1, statement: bad }] }), 'bad-field');
      const { key: _k, ...noKey } = E1;
      refused(() => K.checkRequest({ upsert: [{ ...noKey, ledger: { id: 12345678, finding: 1 } }] }), 'bad-entry');
      // A label whose entity or escape decodes to a parenthesis is refused, as
      // a request's label and as a section already there.
      refused(() => K.planWrite('# Plan\n', { upsert: [E1], label: 'Costs &lpar;tax&rpar;' }), 'bad-field');
      refused(() => K.planWrite('# Plan\n', { upsert: [E1], label: 'Costs \\(tax\\)' }), 'bad-field');
      refused(() => K.planWrite(`# Plan\n\n${SECTION_1.replace('## Known limits', '## Known limits (Costs &lpar;tax&rpar;)')}`, { upsert: [E2] }), 'bad-field');
      // A label left open is still this heading, in another form.
      refused(() => K.planWrite(`# Plan\n\n${SECTION_1.replace('## Known limits', '## Known limits (Costs')}`, { upsert: [E2] }), 'heading-form');
      // "Known limits of pricing" is another heading, not the section.
      const doc = '# Plan\n\n## Known limits of pricing\n\nTiers.\n';
      strictEqual(K.planWrite(doc, { upsert: [E1] }).target, `${doc}\n${SECTION_1}`);
      // The separator the write owns starts at the first line break of the
      // trailing blank run; blanks before it and blank runs inside the text stay.
      const text = `a  \n\n \t\nb${'\n'.repeat(5000)}c \t\n\n  \n`;
      strictEqual(K.planWrite(text, { upsert: [E1] }).cut, text.indexOf('c') + 3);
    });

    it('refuses a request that repeats a key or an id, or both upserts and removes one', () => {
      refused(() => K.checkRequest({ upsert: [E1, E1] }), 'bad-request');
      refused(() => K.checkRequest({ upsert: [{ ...E1, id: 'K-1' }], remove: ['K-1'] }), 'bad-request');
      refused(() => K.checkRequest({ upsert: [{ severity: 'MAJOR', statement: 's', why: 'w', revisit: 'r' }] }), 'bad-entry');
      refused(() => K.checkRequest({ upsert: [{ ...E1, extra: 1 }] }), 'bad-entry');
      refused(() => K.checkRequest({}), 'bad-request');
      // A key and an id naming one entry, a key bound anew to a live id, and
      // an upsert of an id the request removes.
      const one = K.planWrite('# Plan\n', { upsert: [E1] });
      const m = { issued: one.issued, keys: one.keys };
      const { key: _unused, ...byIdOnly } = E2;
      refused(() => K.planWrite(one.target, { upsert: [E1, { ...byIdOnly, id: 'K-1' }] }, m), 'bad-request');
      const ledgered = K.planWrite(one.target, { upsert: [{ ...E1, id: 'K-1', key: 'ledger:0123456789abcdef:G1-F1' }] }, m);
      deepStrictEqual(ledgered.assigned, [{ id: 'K-1', key: 'ledger:0123456789abcdef:G1-F1', new: false }]);
      refused(() => K.planWrite(one.target, { upsert: [{ ...E1, id: 'K-1', key: 'ledger:fedcba9876543210:G1-F1' }] }, { issued: ledgered.issued, keys: ledgered.keys }), 'key-mismatch');
      refused(() => K.planWrite(one.target, { upsert: [E1], remove: ['K-1'] }, m), 'bad-request');
      // An update by id under a key bound to another id.
      const two = K.planWrite('# Plan\n', { upsert: [E1, E2] });
      throws(() => K.planWrite(two.target, { upsert: [{ ...E1, id: 'K-2' }] }, { issued: two.issued, keys: two.keys }),
        (err) => err instanceof K.KnownLimitsError && err.code === 'key-mismatch' && /finding:F1 was written as K-1, not K-2/.test(err.message));
      // The finding key still names its entry once a ledger key is bound to it.
      const lm = { issued: ledgered.issued, keys: ledgered.keys };
      deepStrictEqual(K.planWrite(ledgered.target, { upsert: [{ ...E1, statement: 'Changed.' }] }, lm).assigned, [{ id: 'K-1', key: 'finding:F1', new: false }]);
    });

    it('refuses an update by id under a ledger key bound to another entry written under a finding key', () => {
      // The entry it names was written under a finding key, which a ledger key
      // may later join: only the bound key's own check refuses it.
      const lk = 'ledger:0123456789abcdef:G1-F1';
      const three = K.planWrite('# Plan\n', { upsert: [{ ...E1, key: lk }, E2] });
      throws(() => K.planWrite(three.target, { upsert: [{ ...E2, id: 'K-2', key: lk }] }, mark(three)),
        (err) => err instanceof K.KnownLimitsError && err.code === 'key-mismatch' && /ledger:0123456789abcdef:G1-F1 was written as K-1, not K-2/.test(err.message));
    });

    it('proves an operation only with its section at the recorded cut, and bounds the section the record keeps', () => {
      const doc = '# Plan\n\nBody.\n';
      const plan = K.planWrite(doc, { upsert: [E1] });
      // A record whose region puts a paragraph between the text before and
      // the section: its hashes agree, but the section is not at the cut.
      const toRegion = `\n\nInserted.${plan.to_region}`;
      const after = doc.slice(0, plan.cut) + toRegion;
      const op = {
        cut: plan.cut, from_region: plan.from_region, to_region: toRegion,
        from_sha256: K.sha256(doc), to_sha256: K.sha256(after), prefix_sha256: K.sha256(doc.slice(0, plan.cut)),
      };
      strictEqual(K.proveOperation(doc, after, op), 'the section is not where the operation put it');
      // Six entries with fields at their longest exceed the section's own bound.
      const long = (n) => ({ key: `finding:L${n}`, severity: 'MINOR', statement: 's'.repeat(1000), why: 'w'.repeat(1000), revisit: 'r'.repeat(1000) });
      throws(() => K.planWrite(doc, { upsert: [1, 2, 3, 4, 5, 6].map(long) }),
        (err) => err instanceof K.KnownLimitsError && err.code === 'section-full' && /longer than 16384 characters/.test(err.message));
    });

    it('records an operation pending, then applied, keeps a pending one past its bounds, and decodes a later version as such', () => {
      const plan = K.planWrite('# Plan\n', { upsert: [E1] });
      const empty = K.decodeKnownLimits(undefined).doc;
      const pending = K.recordPending(empty, { opId: 'kl-20261211T100000Z-abcdef', path: 'plan.md', run: null, requestSha: 'a'.repeat(64), plan, before: '# Plan\n', mode: 0o644, now: '2026-12-11T10:00:00Z' });
      strictEqual(K.pendingState(pending.ops[0], '# Plan\n'), 'before');
      strictEqual(K.pendingState(pending.ops[0], plan.target), 'after');
      strictEqual(K.pendingState(pending.ops[0], '# Plan, edited\n'), 'third');
      // A text this module no longer reads (a heading in another form above)
      // that ends in the section inside a fence left open is not written.
      const section = plan.target.slice(plan.target.indexOf('## Known limits'));
      strictEqual(K.pendingState(pending.ops[0], `# Plan\n\n## II. Known limits\n\n\`\`\`\n\n${section}`), 'third');
      // A bare CR before the section, or a byte-order mark put before a
      // document that opens on it, leaves the section the write made.
      strictEqual(K.pendingState(pending.ops[0], `# Plan\r\r${section}`), 'written');
      strictEqual(K.pendingState(pending.ops[0], `\ufeff${section}`), 'written');
      strictEqual(K.pendingState(pending.ops[0], `# Plan\r\n\n ${section}`), 'third');
      strictEqual(K.pendingTarget(pending.ops[0], '# Plan\n'), plan.target);
      // Withdrawn, its ids stay issued and the keys go back to those it found.
      deepStrictEqual(K.recordWithdrawn(pending, { opId: pending.ops[0].id }).paths['plan.md'], { issued: 1, keys: {} });
      // A binding whose whole entry the closing section holds as the write
      // made it is kept: the rest of the section edited (in its form, or out
      // of it by a line written by hand), the text above it edited, the line
      // endings changed, or a copy of the entry in a fence above the section.
      const withdraw = (current) => K.recordWithdrawn(pending, { opId: pending.ops[0].id, current }).paths['plan.md'];
      const kept = { issued: 1, keys: { 'finding:F1': 'K-1' } };
      deepStrictEqual(withdraw(plan.target.replace('<!-- next K-2 -->', '<!-- next K-5 -->').replace('# Plan', '# Plan, edited').replaceAll('\n', '\r\n')), kept);
      deepStrictEqual(withdraw(plan.target.replace('<!-- next K-2 -->\n', '<!-- next K-2 -->\n\nA note by hand.\n')), kept);
      const entry = SECTION_1.slice(SECTION_1.indexOf('- **K-1**'));
      deepStrictEqual(withdraw(plan.target.replace('# Plan\n', `# Plan\n\n\`\`\`\n${entry}\`\`\`\n`)), kept);
      // The fence above with the section out of the writer's form: the
      // section is found from its heading on, the fence not read.
      deepStrictEqual(withdraw(plan.target.replace('# Plan\n', `# Plan\n\n\`\`\`\n${entry}\`\`\`\n`).replace('<!-- next K-2 -->\n', '<!-- next K-2 -->\n\nA note by hand.\n')), kept);
      // A blank line of spaces after the entry is no line of it, and a copy
      // in a fence after the entry is text, no entry.
      deepStrictEqual(withdraw(`${plan.target}  \n`), kept);
      deepStrictEqual(withdraw(`${plan.target}\n\`\`\`\n${entry}\`\`\`\n`), kept);
      // Out of the writer's form, the section ends at the next heading of its
      // level: an entry-shaped item in a section added after it is no entry
      // of this one. A byte-order mark put before a document that opens on
      // the section hides no heading.
      deepStrictEqual(withdraw(`${plan.target}\n## Examples\n\n${entry}`), kept);
      deepStrictEqual(withdraw(`\ufeff${SECTION_1}`), kept);
      // A bold broken over two lines renders `K- 1`: no second entry.
      deepStrictEqual(withdraw(`${plan.target}\n${entry.replace('**K-1**', '**K-\n  1**')}`), kept);
      // A hard break (a backslash at the line's end) renders a line break: no id either.
      deepStrictEqual(withdraw(`${plan.target}\n${entry.replace('**K-1**', '**K-\\\n  1**')}`), kept);

      deepStrictEqual(withdraw('# Plan, edited\n'), { issued: 1, keys: {} });
      // Another finding's entry under the same id, any line of the entry
      // edited (its first, or the one below it: a known limit), a line added
      // to it (indented two or four spaces, lazy, or a nested item after a
      // blank line: every line CommonMark gives the entry), a second entry
      // for the id in the section (a space before it or after its marker, or
      // numbered), or two sections
      // named Known limits keep nothing.
      for (const current of [
        plan.target.replace('Pricing tiers are untested.', 'Hiring is slow.'),
        plan.target.replace('(MAJOR)', '(MINOR)'),
        plan.target.replace('The plan names them', 'The plan lists them'),
        plan.target.replace('After the first pilot.\n', 'After the first pilot.\n  - Owner: the founder.\n'),
        plan.target.replace('After the first pilot.\n', 'After the first pilot.\n    and the second.\n'),
        plan.target.replace('After the first pilot.\n', 'After the first pilot.\nand the second.\n'),
        `${plan.target}\n  - Owner: the founder.\n`,
        `${plan.target}${entry}`,
        `${plan.target}\n ${entry}`,
        `${plan.target}\n-  ${entry.slice(2)}`,
        `${plan.target}\n1. ${entry.slice(2)}`,
        `${plan.target}\n${entry.replace('**K-1**', '**K\\-1**')}`,
        `${plan.target}\n${entry.replace('**K-1**', '**K&#45;1**')}`,
        `${plan.target}\n${entry.replace('**K-1**', '**_K-1_**')}`,
        `${plan.target}\n${entry.replace('**K-1**', '**[K-1](#k-1)**')}`,
        // The id in code inside the bold, or the bold alone inside an
        // emphasis or a link.
        `${plan.target}\n${entry.replace('**K-1**', '**`K-1`**')}`,
        `${plan.target}\n${entry.replace('**K-1**', '***K-1***')}`,
        `${plan.target}\n${entry.replace('**K-1**', '[**K-1**](#k-1)')}`,
        `${plan.target}\n## Known limits\n`,
      ]) {
        deepStrictEqual(withdraw(current), { issued: 1, keys: {} }, current);
      }
      // An accepted entry whose first line is the one the write made, but
      // whose owner decision is another, is another finding's: nothing kept.
      const EA = { key: 'finding:F1', severity: 'MAJOR', accepted: true, statement: 'Pricing tiers are untested.', effect: 'The verdict waits on them.', gate: 'critique-cap', decision: '2026-12-11T10:00:00Z', revisit: 'After the first pilot.' };
      const planA = K.planWrite('# Plan\n', { upsert: [EA] });
      const pendingA = K.recordPending(empty, { opId: 'kl-20261211T100003Z-abcdef', path: 'plan.md', run: null, requestSha: 'c'.repeat(64), plan: planA, before: '# Plan\n', mode: 0o644, now: '2026-12-11T10:00:03Z' });
      const withdrawA = (current) => K.recordWithdrawn(pendingA, { opId: 'kl-20261211T100003Z-abcdef', current }).paths['plan.md'];
      deepStrictEqual(withdrawA(planA.target), kept);
      deepStrictEqual(withdrawA(planA.target.replace('owner decision of 2026-12-11T10:00:00Z', 'owner decision of 2026-12-11T11:00:00Z')), { issued: 1, keys: {} });
      deepStrictEqual(withdrawA(planA.target.replace('The verdict waits on them.', 'None.')), { issued: 1, keys: {} });
      // A new key bound by an update of an entry already there: kept on the
      // same evidence.
      const { key: _f, ...byId } = E1;
      const ledgerKey = 'ledger:0123456789abcdef:G1-F1';
      const update = K.planWrite(plan.target, { upsert: [{ ...byId, id: 'K-1', key: ledgerKey, revisit: 'Later.' }] }, mark(plan));
      deepStrictEqual(update.assigned, [{ id: 'K-1', key: ledgerKey, new: false }]);
      const applied = K.recordApplied(pending, { opId: pending.ops[0].id, now: '2026-12-11T10:00:01Z' });
      const updating = K.recordPending(applied, { opId: 'kl-20261211T100002Z-abcdef', path: 'plan.md', run: null, requestSha: 'b'.repeat(64), plan: update, before: plan.target, mode: 0o644, now: '2026-12-11T10:00:02Z' });
      deepStrictEqual(K.recordWithdrawn(updating, { opId: 'kl-20261211T100002Z-abcdef', current: update.target.replaceAll('\n', '\r\n') }).paths['plan.md'].keys, { 'finding:F1': 'K-1', [ledgerKey]: 'K-1' });
      // An update by id alone binds no key, so its withdrawal binds none
      // either: the record gains no key named "null".
      const bare = K.planWrite(plan.target, { upsert: [{ ...byId, id: 'K-1', revisit: 'Later.' }] }, mark(plan));
      deepStrictEqual(bare.assigned, [{ id: 'K-1', key: null, new: false }]);
      const bareing = K.recordPending(applied, { opId: 'kl-20261211T100004Z-abcdef', path: 'plan.md', run: null, requestSha: 'd'.repeat(64), plan: bare, before: plan.target, mode: 0o644, now: '2026-12-11T10:00:04Z' });
      deepStrictEqual(K.recordWithdrawn(bareing, { opId: 'kl-20261211T100004Z-abcdef', current: bare.target }).paths['plan.md'].keys, { 'finding:F1': 'K-1' });
      // Many applied operations are pruned oldest first, the pending one never.
      let doc = pending;
      for (let i = 0; i < K.KNOWN_LIMITS_OPS_MAX + 4; i++) {
        doc = structuredClone(doc);
        doc.ops.unshift({ ...pending.ops[0], id: `kl-20261211T09${String(i).padStart(4, '0')}Z-abcdef`, state: 'applied', applied_at: '2026-12-11T09:00:00Z' });
      }
      const decoded = K.decodeKnownLimits(K.encodeKnownLimits(doc));
      strictEqual(decoded.state, 'ok');
      strictEqual(decoded.doc.ops.length, K.KNOWN_LIMITS_OPS_MAX);
      strictEqual(decoded.doc.ops.at(-1).state, 'pending');
      strictEqual(decoded.doc.dropped, 5);
      deepStrictEqual(decoded.doc.paths['plan.md'], { issued: 1, keys: { 'finding:F1': 'K-1' } });
      strictEqual(K.decodeKnownLimits(JSON.stringify({ v: 2, anything: true })).state, 'later-version');
      strictEqual(K.decodeKnownLimits('{"v":1}').state, 'unreadable');
    });
  });
}

// --- The write and the evidence on a real checkout -------------------------

const persona = 'founder';
const P = personaInfo(persona);
const S = await import(pathToFileURL(P.path('scripts/state.mjs')).href);
const K = await import(pathToFileURL(P.path('scripts/lib/known-limits.mjs')).href);
const SNAP = await import(pathToFileURL(P.path('scripts/lib/peer-snapshot.mjs')).href);

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...noEnv(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_AUTHOR_DATE: '2026-12-11T10:00:00Z', GIT_COMMITTER_DATE: '2026-12-11T10:00:00Z' } });
const PLAN = '# Venture plan\n\n## Market\n\nThe market is small.\n\n## Pricing\n\nThree tiers.\n';
const isoNow = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString().replace(/\.\d{3}Z$/, 'Z');

// A checkout on branch `test` with plan.md and notes.md committed, a founder
// workflow, and a refine run with pass 1 open.
async function checkout(t, { gitRepo = true } = {}) {
  const repoRoot = tmpDir(t, `${persona}-known-limits-`);
  writeFileSync(join(repoRoot, 'plan.md'), PLAN);
  writeFileSync(join(repoRoot, 'notes.md'), 'notes\n');
  let head = '0'.repeat(40);
  if (gitRepo) {
    git(repoRoot, 'init', '-q', '-b', 'test');
    git(repoRoot, 'add', '-A');
    git(repoRoot, 'commit', '-q', '-m', 'base');
    head = git(repoRoot, 'rev-parse', 'HEAD').trim();
  }
  await S.createWorkflow({
    repoRoot, verb: 'refine', host: 'claude', persona, originalRequest: 'known limits', env: noEnv(),
    gitBaseline: { branch: 'test', head, status_digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
  });
  const [workflowPath] = await S.listWorkflowFiles(repoRoot);
  const run = await S.writeRefineRun({ workflowPath, action: 'start', env: noEnv() });
  const pass = await S.writeRefineRun({ workflowPath, action: 'pass-open', runId: run.run.id, env: noEnv() });
  // Each write is dated two seconds on, so it is recorded in a later second
  // than a review the test registers now (the evidence counts no write of the
  // review's own second).
  const write = (request, extra = {}) => S.writeKnownLimits({ workflowPath, repoRoot, path: 'plan.md', request, env: noEnv(), now: new Date(Date.now() + 2000), ...extra });
  return { repoRoot, workflowPath, runId: run.run.id, passId: pass.pass.id, write, file: (n) => join(repoRoot, n) };
}

const frontmatterOf = (workflowPath) => S.parseWorkflowFile(readFileSync(workflowPath, 'utf8'));
function rewrite(workflowPath, edit) {
  const { frontmatter, body } = frontmatterOf(workflowPath);
  edit(frontmatter);
  writeFileSync(workflowPath, S.assembleWorkflowFile(frontmatter, body));
}
const record = (workflowPath) => K.decodeKnownLimits(frontmatterOf(workflowPath).frontmatter.known_limits).doc;

// The refine-verify of pass 1 reviewed the working tree as it is now: its
// attempt records the captured tree (none for a local-only one), and the pass
// settles on it.
async function reviewed(c, { noRun = false, at = isoNow(), passId = c.passId } = {}) {
  const captured = await SNAP.captureWorkingTree({ cwd: c.repoRoot });
  const id = `refine-verify-${isoNow().replace(/[-:]/g, '')}-${randomBytes(3).toString('hex')}`;
  const attempt = noRun
    ? { id, phase: 'refine', type: 'refine-verify', state: 'closed', outcome: 'skipped', reason: 'local-only', tree_reason: 'no-launch', recorded_at: at }
    : { id, phase: 'refine', type: 'refine-verify', state: 'closed', outcome: 'concerns', run_id: id, tree: { head: captured.head, worktree_tree: captured.tree }, registered_at: at, recorded_at: at };
  rewrite(c.workflowPath, (fm) => {
    const prior = fm.review_attempts ? JSON.parse(fm.review_attempts).attempts : [];
    fm.review_attempts = JSON.stringify({ v: 1, attempts: [...prior, attempt], coverage: { history_incomplete: false, reasons: [] } });
  });
  await S.writeRefineRun({ workflowPath: c.workflowPath, action: 'pass-settle', passId, attemptId: id, env: noEnv() });
  return { attempt, tree: captured.tree };
}
const evidence = (c, limits = { 'plan.md': ['K-1'] }) => S.knownLimitsEvidence({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, runId: c.runId, expected: { limits } });

describe(`${persona}: the Known limits write on a checkout`, () => {
  it('writes the section, records the operation applied with the run, and a rerun adds no duplicate', async (t) => {
    const c = await checkout(t);
    const mode = statSync(c.file('plan.md')).mode & 0o7777;
    const out = await c.write({ upsert: [E1] });
    strictEqual(out.changed, true);
    strictEqual(out.run, c.runId);
    deepStrictEqual(out.entries, ['K-1']);
    strictEqual(readFileSync(c.file('plan.md'), 'utf8'), `${PLAN}\n${SECTION_1}`);
    strictEqual(statSync(c.file('plan.md')).mode & 0o7777, mode);
    const r = record(c.workflowPath);
    deepStrictEqual(r.ops.map((o) => [o.state, o.path, o.run]), [['applied', 'plan.md', c.runId]]);
    deepStrictEqual(r.paths['plan.md'], { issued: 1, keys: { 'finding:F1': 'K-1' } });
    // The same request again: done already. A fresh request for the same key: no change.
    const again = await c.write({ upsert: [E1] });
    strictEqual(again.changed, false);
    strictEqual(again.already, true);
    strictEqual((await c.write({ upsert: [E1], label: undefined })).changed, false);
    strictEqual(readFileSync(c.file('plan.md'), 'utf8'), `${PLAN}\n${SECTION_1}`);
    strictEqual(record(c.workflowPath).ops.length, 1);
  });

  it('keeps a key bound to an entry by a write that leaves the bytes as they are', async (t) => {
    const c = await checkout(t);
    await c.write({ upsert: [E1] });
    const { key: _unused, ...rest } = E1;
    const ledgerKey = 'ledger:0123456789abcdef:G1-F1';
    const bound = await c.write({ upsert: [{ ...rest, id: 'K-1', key: ledgerKey }] });
    strictEqual(bound.changed, false);
    strictEqual(record(c.workflowPath).paths['plan.md'].keys[ledgerKey], 'K-1');
    const again = await c.write({ upsert: [{ ...rest, key: ledgerKey, statement: 'Pricing tiers are still untested.' }] });
    deepStrictEqual(again.assigned, [{ id: 'K-1', key: ledgerKey, new: false }]);
    deepStrictEqual(again.entries, ['K-1']);
  });

  it('completes a write interrupted after its record from the text it was made from, and acknowledges one interrupted after the file', async (t) => {
    const c = await checkout(t);
    await rejects(c.write({ upsert: [E1] }, { hooks: { afterRecord: () => { throw new Error('killed after the record'); } } }), /killed after the record/);
    strictEqual(readFileSync(c.file('plan.md'), 'utf8'), PLAN);
    strictEqual(record(c.workflowPath).ops[0].state, 'pending');
    // The rerun is a fresh request with the same entry: the pending write is
    // applied first, then the request finds nothing to change.
    const resumed = await c.write({ upsert: [E1] });
    deepStrictEqual(resumed.replayed.map((r) => r.from), ['before']);
    strictEqual(resumed.changed, false);
    strictEqual(readFileSync(c.file('plan.md'), 'utf8'), `${PLAN}\n${SECTION_1}`);
    deepStrictEqual(record(c.workflowPath).ops.map((o) => o.state), ['applied']);

    await rejects(c.write({ upsert: [E2] }, { hooks: { afterFileWrite: () => { throw new Error('killed after the file'); } } }), /killed after the file/);
    strictEqual(record(c.workflowPath).ops.at(-1).state, 'pending');
    const acked = await c.write({ upsert: [E2] });
    deepStrictEqual(acked.replayed.map((r) => r.from), ['after']);
    strictEqual(acked.changed, false);
    deepStrictEqual(K.documentEntries(readFileSync(c.file('plan.md'), 'utf8')).map((e) => e.id), ['K-1', 'K-2']);
  });

  it('withdraws a pending write whose file is in a third state, or edited during its completion, and a write beside a concurrent edit', async (t) => {
    const c = await checkout(t);
    await rejects(c.write({ upsert: [E1] }, { hooks: { afterRecord: () => { throw new Error('killed'); } } }), /killed/);
    writeFileSync(c.file('plan.md'), `${PLAN}An edit since.\n`);
    await rejects(c.write({ upsert: [E1] }), /neither the text it was made from nor the text it writes.*withdrawn \(its ids stay issued\).*not written/);
    strictEqual(readFileSync(c.file('plan.md'), 'utf8'), `${PLAN}An edit since.\n`);
    // Withdrawn, the id it issued stays issued: the next write takes K-2.
    deepStrictEqual(record(c.workflowPath).ops, []);
    writeFileSync(c.file('plan.md'), PLAN);
    deepStrictEqual((await c.write({ upsert: [E1] })).entries, ['K-2']);
    git(c.repoRoot, 'checkout', '--', 'plan.md');
    rewrite(c.workflowPath, (fm) => { delete fm.known_limits; });
    // Edited while the interrupted write is completed: withdrawn too.
    await rejects(c.write({ upsert: [E1] }, { hooks: { afterRecord: () => { throw new Error('killed'); } } }), /killed/);
    await rejects(c.write({ upsert: [E1] }, { hooks: { beforeRename: () => writeFileSync(c.file('plan.md'), 'meanwhile\n') } }), /changed after it was read.*withdrawn/);
    deepStrictEqual(record(c.workflowPath).ops, []);
    writeFileSync(c.file('plan.md'), PLAN);
    rewrite(c.workflowPath, (fm) => { delete fm.known_limits; });
    await rejects(c.write({ upsert: [E1] }, { hooks: { afterRecord: () => { throw new Error('killed'); } } }), /killed/);
    strictEqual((await c.write({ upsert: [E1] })).replayed[0].from, 'before');
    // A mode changed beside the write is an edit too.
    await rejects(c.write({ upsert: [E2] }, { hooks: { beforeRename: () => chmodSync(c.file('plan.md'), 0o755) } }), /changed after it was read.*withdrawn/);
    strictEqual(statSync(c.file('plan.md')).mode & 0o777, 0o755);
    chmodSync(c.file('plan.md'), 0o644);

    await rejects(c.write({ upsert: [E2] }, { hooks: { beforeRename: () => writeFileSync(c.file('plan.md'), 'replaced meanwhile\n') } }), /changed after it was read.*withdrawn/);
    strictEqual(readFileSync(c.file('plan.md'), 'utf8'), 'replaced meanwhile\n');
    const r = record(c.workflowPath);
    deepStrictEqual(r.ops.map((o) => o.state), ['applied']);
    // Each withdrawn write's id (K-2, then K-3) stays issued; their key
    // bindings are let go.
    deepStrictEqual(r.paths['plan.md'], { issued: 3, keys: { 'finding:F1': 'K-1' } });
    deepStrictEqual((await c.write({ upsert: [E2] })).entries, ['K-4']);
  });

  it('withdraws a pending write whose document is gone or whose mode changed, and removes the temporary file it left', async (t) => {
    const c = await checkout(t);
    const notes = (request) => S.writeKnownLimits({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, path: 'notes.md', request, env: noEnv(), now: new Date(Date.now() + 2000) });
    const kill = { hooks: { afterRecord: () => { throw new Error('killed'); } } };
    // The document renamed while its write was pending: withdrawn, so a write
    // of another document goes on; K-1 stays issued for plan.md.
    await rejects(c.write({ upsert: [E1] }, kill), /killed/);
    git(c.repoRoot, 'mv', 'plan.md', 'plan2.md');
    await rejects(notes({ upsert: [E1] }), /cannot be reached now.*withdrawn \(its ids stay issued\)/);
    deepStrictEqual(record(c.workflowPath).ops, []);
    deepStrictEqual(record(c.workflowPath).paths['plan.md'], { issued: 1, keys: {} });
    strictEqual((await notes({ upsert: [E1] })).changed, true);
    git(c.repoRoot, 'mv', 'plan2.md', 'plan.md');
    // The mode changed while the write was pending: withdrawn, the file as it is.
    await rejects(c.write({ upsert: [E1] }, kill), /killed/);
    chmodSync(c.file('plan.md'), 0o755);
    await rejects(c.write({ upsert: [E1] }), /mode changed since it was recorded \(6[46]4 to 755\).*withdrawn/);
    strictEqual(readFileSync(c.file('plan.md'), 'utf8'), PLAN);
    chmodSync(c.file('plan.md'), 0o644);
    // A process killed after its temporary file was made: the withdrawal
    // removes the file it left.
    await rejects(c.write({ upsert: [E1] }, kill), /killed/);
    const tmp = c.file(`.plan.md.${record(c.workflowPath).ops.at(-1).id}.tmp`);
    writeFileSync(tmp, 'half a write');
    writeFileSync(c.file('plan.md'), `${PLAN}An edit since.\n`);
    await rejects(c.write({ upsert: [E1] }), /withdrawn/);
    strictEqual(git(c.repoRoot, 'status', '--porcelain', '--untracked-files=all').includes('.tmp'), false);
  });

  it('sizes the acknowledgement before the file is replaced: near the record\'s bound a write completes or is refused untouched', async (t) => {
    const c = await checkout(t);
    const attempt = async (pad) => {
      writeFileSync(c.file('plan.md'), PLAN);
      // Revision 8: the record and its acknowledgement are written at 9 and
      // 10, a digit more than the frontmatter read.
      rewrite(c.workflowPath, (fm) => { delete fm.known_limits; fm.original_request = 'x'.repeat(pad); fm.revision = 8; });
      let refusedWith = null;
      try { await c.write({ upsert: [E1] }); } catch (err) { refusedWith = err.message; }
      const changed = readFileSync(c.file('plan.md'), 'utf8') !== PLAN;
      const ops = record(c.workflowPath)?.ops.map((o) => o.state) ?? [];
      if (refusedWith === null) deepStrictEqual([changed, ops], [true, ['applied']], `pad ${pad}`);
      else deepStrictEqual([changed, ops], [false, []], `pad ${pad}: ${refusedWith}`);
      return refusedWith === null;
    };
    // The largest padding that still completes, by bisection, then every
    // padding around it: none may leave the file written and the write pending.
    let lo = 0;
    let hi = 256 * 1024;
    ok(await attempt(lo));
    ok(!(await attempt(hi)));
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (await attempt(mid)) lo = mid; else hi = mid;
    }
    for (let pad = lo - 60; pad <= lo + 60; pad += 3) await attempt(pad);
  });

  it('keeps a write already in the file pending while its acknowledgement does not fit, and never withdraws it', async (t) => {
    const c = await checkout(t);
    await c.write({ upsert: [E1] });
    await rejects(c.write({ upsert: [E2] }, { hooks: { afterFileWrite: () => { throw new Error('killed'); } } }), /killed/);
    const saved = readFileSync(c.workflowPath, 'utf8');
    const written = readFileSync(c.file('plan.md'), 'utf8');
    const attempt = async (pad) => {
      writeFileSync(c.workflowPath, saved);
      rewrite(c.workflowPath, (fm) => { fm.original_request = 'x'.repeat(pad); });
      let refusedWith = null;
      try { await c.write({ upsert: [E2] }); } catch (err) { refusedWith = err.message; }
      strictEqual(readFileSync(c.file('plan.md'), 'utf8'), written, `pad ${pad}`);
      const r = record(c.workflowPath);
      if (refusedWith === null) {
        // Acknowledged, the older applied write dropped from the record when
        // only that makes room (never the one acknowledged).
        ok(r.ops.every((o) => o.state === 'applied') && r.ops.at(-1).assigned[0].id === 'K-2', `pad ${pad}`);
        strictEqual(r.ops.length === 1, r.dropped === 1, `pad ${pad}`);
        return true;
      }
      match(refusedWith, /is in the file, but its acknowledgement cannot be recorded.*left pending/, `pad ${pad}`);
      deepStrictEqual([r.ops.map((o) => o.state), r.paths['plan.md'].keys], [['applied', 'pending'], { 'finding:F1': 'K-1', 'finding:F2': 'K-2' }], `pad ${pad}`);
      return false;
    };
    let lo = 0;
    let hi = 240 * 1024;
    ok(await attempt(lo));
    ok(!(await attempt(hi)));
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (await attempt(mid)) lo = mid; else hi = mid;
    }
    // At the last size that fits, only the dropped older write made room.
    ok(await attempt(lo));
    deepStrictEqual([record(c.workflowPath).ops.length, record(c.workflowPath).dropped], [1, 1]);

    // With no older write to drop, an acknowledgement of a write the file
    // already holds fits up to the bound itself: the room a preflight keeps
    // is for a file not yet replaced.
    const a = await checkout(t);
    await rejects(a.write({ upsert: [E1] }, { hooks: { afterFileWrite: () => { throw new Error('killed'); } } }), /killed/);
    const savedA = readFileSync(a.workflowPath, 'utf8');
    let bound = null;
    const ack = async (pad) => {
      writeFileSync(a.workflowPath, savedA);
      rewrite(a.workflowPath, (fm) => { fm.original_request = 'x'.repeat(pad); fm.verify_handoff = { v: 1, generation: 9, handoff: '0'.repeat(64) }; });
      // A handoff left stale at generation 9: the acknowledgement's write
      // stamps it 10, a byte more than the frontmatter read.
      const stale = readFileSync(a.workflowPath, 'utf8').replace(/\\"generation\\":10,\\"handoff\\":\\"[0-9a-f]{64}\\"/, `\\"generation\\":9,\\"handoff\\":\\"${'0'.repeat(64)}\\"`);
      ok(stale.includes('\\"generation\\":9,'), 'the handoff is stale');
      writeFileSync(a.workflowPath, stale);
      try {
        await a.write({ upsert: [E1] });
        return true;
      } catch (err) {
        bound ??= Number(/past (\d+) bytes/.exec(err.message)?.[1]);
        return false;
      }
    };
    let alo = 0;
    let ahi = 240 * 1024;
    ok(await ack(alo));
    ok(!(await ack(ahi)));
    while (ahi - alo > 1) {
      const mid = (alo + ahi) >> 1;
      if (await ack(mid)) alo = mid; else ahi = mid;
    }
    ok(await ack(alo));
    const fmBytes = Buffer.byteLength(/^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(readFileSync(a.workflowPath, 'utf8'))[0]);
    ok(Number.isInteger(bound) && fmBytes > bound - 256 && fmBytes <= bound, `${fmBytes} bytes against a bound of ${bound}`);
  });

  it('keeps a write pending while its document cannot be read, and refuses a write whose revision cannot move on', async (t) => {
    const c = await checkout(t);
    if (process.getuid?.() !== 0) {
      await rejects(c.write({ upsert: [E1] }, { hooks: { afterFileWrite: () => { throw new Error('killed'); } } }), /killed/);
      chmodSync(c.file('plan.md'), 0o000);
      try {
        await rejects(c.write({ upsert: [E1] }), /cannot be completed while its document cannot be read.*left pending/);
      } finally {
        chmodSync(c.file('plan.md'), 0o644);
      }
      deepStrictEqual(record(c.workflowPath).ops.map((o) => o.state), ['pending']);
      deepStrictEqual((await c.write({ upsert: [E1] })).replayed.map((r) => r.from), ['after']);
      deepStrictEqual(record(c.workflowPath).paths['plan.md'], { issued: 1, keys: { 'finding:F1': 'K-1' } });
    }
    rewrite(c.workflowPath, (fm) => { fm.revision = Number.MAX_SAFE_INTEGER - 1; });
    const text = readFileSync(c.file('plan.md'), 'utf8');
    await rejects(c.write({ upsert: [E2] }), /revision cannot move on/);
    strictEqual(readFileSync(c.file('plan.md'), 'utf8'), text);
  });

  it('withdraws a write whose accepted entry lost its recorded resolution before the write was made, and refuses it again', async (t) => {
    const c = await checkout(t);
    const note = '\n### Owner gate resolved: critique-cap at 2026-12-11T10:00:00Z\n\nAccepted F3.\n';
    const accepted = { key: 'finding:F3', severity: 'MAJOR', accepted: true, statement: 's', effect: 'e', gate: 'critique-cap', decision: '2026-12-11T10:00:00Z', revisit: 'r' };
    const setNote = (on) => {
      const { frontmatter, body } = frontmatterOf(c.workflowPath);
      writeFileSync(c.workflowPath, S.assembleWorkflowFile(frontmatter, on ? body + note : body.replace(note, '')));
    };
    setNote(true);
    await rejects(c.write({ upsert: [accepted] }, { hooks: { afterRecord: () => { throw new Error('killed'); } } }), /killed/);
    setNote(false);
    await rejects(c.write({ upsert: [accepted] }), /K-1 is accepted.*no longer records.*withdrawn/);
    strictEqual(readFileSync(c.file('plan.md'), 'utf8'), PLAN);
    deepStrictEqual(record(c.workflowPath).ops, []);
    // Written with its resolution, the same request again once the resolution
    // is gone is refused, not answered as done.
    setNote(true);
    strictEqual((await c.write({ upsert: [accepted] })).changed, true);
    setNote(false);
    await rejects(c.write({ upsert: [accepted] }), /does not record/);
  });

  it('refuses a symbolic link, a state file, another branch and an accepted entry with no recorded resolution; inert under autopilot', async (t) => {
    const c = await checkout(t);
    symlinkSync('plan.md', c.file('link.md'));
    await rejects(S.writeKnownLimits({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, path: 'link.md', request: { upsert: [E1] }, env: noEnv() }), /not a regular file/);
    mkdirSync(c.file('real'), { recursive: true });
    writeFileSync(c.file('real/doc.md'), '# Doc\n');
    symlinkSync('real', c.file('via'));
    await rejects(S.writeKnownLimits({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, path: 'via/doc.md', request: { upsert: [E1] }, env: noEnv() }), /through a symbolic link/);
    await rejects(S.writeKnownLimits({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, path: '.agentic-plugins/state/x.md', request: { upsert: [E1] }, env: noEnv() }), /state home/);
    // As a case-insensitive file system resolves it.
    await rejects(S.writeKnownLimits({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, path: '.Agentic-Plugins/STATE/x.md', request: { upsert: [E1] }, env: noEnv() }), /state home/);
    for (const path of ['.git/description', '.claude/agentic-engineer/x.md']) {
      await rejects(S.writeKnownLimits({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, path, request: { upsert: [E1] }, env: noEnv() }), /git's directory or a state home/, path);
    }
    const accepted = { key: 'finding:F3', severity: 'MAJOR', accepted: true, statement: 's', effect: 'e', gate: 'critique-cap', decision: '2026-12-11T10:00:00Z', revisit: 'r' };
    await rejects(c.write({ upsert: [accepted] }), /does not record.*Owner gate resolved: critique-cap at 2026-12-11T10:00:00Z/);
    const { frontmatter, body } = frontmatterOf(c.workflowPath);
    writeFileSync(c.workflowPath, S.assembleWorkflowFile(frontmatter, `${body}\n### Owner gate resolved: critique-cap at 2026-12-11T10:00:00Z\n\nAccepted F3.\n`));
    strictEqual((await c.write({ upsert: [accepted] })).changed, true);
    git(c.repoRoot, 'switch', '-q', '-c', 'other');
    await rejects(c.write({ upsert: [E1] }), /not the workflow's branch/);
    git(c.repoRoot, 'switch', '-q', 'test');
    // The founder is no autopilot subject (dispatch_target off): a named run
    // is ignored there, and the engineer's writer is inert under one.
    const autopilot = { ...noEnv(), AGENTIC_AUTOPILOT: 'autopilot-20261211T100000Z-abcdef' };
    const SE = await import(pathToFileURL(personaInfo('engineer').path('scripts/state.mjs')).href);
    const inert = await SE.writeKnownLimits({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, path: 'plan.md', request: { upsert: [E1] }, env: autopilot });
    strictEqual(inert.inert, true);
    strictEqual(readFileSync(c.file('plan.md'), 'utf8').includes('Pricing tiers'), false);
  });

  it('writes a document outside git in the workflow\'s own root, and its evidence is unavailable', async (t) => {
    const c = await checkout(t, { gitRepo: false });
    const out = await c.write({ upsert: [E1] });
    strictEqual(out.changed, true);
    strictEqual(readFileSync(c.file('plan.md'), 'utf8'), `${PLAN}\n${SECTION_1}`);
    rewrite(c.workflowPath, (fm) => {
      fm.review_attempts = JSON.stringify({ v: 1, attempts: [{ id: 'rv-1', phase: 'refine', type: 'refine-verify', state: 'closed', outcome: 'skipped', reason: 'local-only', tree_reason: 'no-launch', recorded_at: isoNow() }], coverage: { history_incomplete: false, reasons: [] } });
    });
    await S.writeRefineRun({ workflowPath: c.workflowPath, action: 'pass-settle', passId: c.passId, attemptId: 'rv-1', env: noEnv() });
    const ev = await evidence(c);
    strictEqual(ev.outcome, 'unavailable');
    deepStrictEqual(ev.reasons, ['evidence-local-only']);
  });
});

describe(`${persona}: the K-3 evidence on a checkout`, () => {
  it('carries the exact limits write made after the last synthesis', async (t) => {
    const c = await checkout(t);
    await reviewed(c);
    await c.write({ upsert: [E1] });
    await c.write({ upsert: [E2] });
    const ev = await evidence(c, { 'plan.md': ['K-1', 'K-2'] });
    strictEqual(ev.outcome, 'carried', JSON.stringify(ev));
    deepStrictEqual(ev.paths.map((p) => [p.path, p.outcome, p.operations.length]), [['plan.md', 'carried', 2]]);
    deepStrictEqual(ev.limits['plan.md'], { expected: ['K-1', 'K-2'], found: ['K-1', 'K-2'], match: true });
    // The expected set must be the full one.
    const short = await evidence(c, { 'plan.md': ['K-1'] });
    strictEqual(short.outcome, 'left');
    deepStrictEqual(short.paths.filter((p) => p.outcome !== 'carried').map((p) => p.reason), ['limit-set-mismatch']);
  });

  it('refuses a document write over a refine-run record that is not its encoder\'s text, before the document is touched', async (t) => {
    const c = await checkout(t);
    rewrite(c.workflowPath, (fm) => { fm.refine_runs = fm.refine_runs.replace('{"v":1,', '{"v":1,"runs":[],'); });
    const workflowBefore = readFileSync(c.workflowPath, 'utf8');
    await rejects(c.write({ upsert: [E1] }), /refine-run record cannot be read/);
    strictEqual(readFileSync(c.file('plan.md'), 'utf8'), PLAN);
    strictEqual(readFileSync(c.workflowPath, 'utf8'), workflowBefore);
  });

  it('reads a refine-run record that is not its encoder\'s text as unreadable, as the commit\'s admission does', async (t) => {
    const c = await checkout(t);
    await reviewed(c);
    await c.write({ upsert: [E1] });
    strictEqual((await evidence(c)).outcome, 'carried');
    rewrite(c.workflowPath, (fm) => { fm.refine_runs = fm.refine_runs.replace('{"v":1,', '{"v":1,"runs":[],'); });
    const ev = await evidence(c);
    strictEqual(ev.outcome, 'not-comparable', JSON.stringify(ev));
    match(ev.reasons.join(' '), /^refine-runs-unreadable:/);
  });

  it('leaves an adjacent content edit, one made before the write, a hand edit in the section and an edit in a second file', async (t) => {
    for (const [name, act] of [
      ['adjacent', async (c) => { await c.write({ upsert: [E1] }); writeFileSync(c.file('plan.md'), readFileSync(c.file('plan.md'), 'utf8').replace('Three tiers.', 'Four tiers.')); }],
      ['before', async (c) => { writeFileSync(c.file('plan.md'), PLAN.replace('Three tiers.', 'Four tiers.')); await c.write({ upsert: [E1] }); }],
      ['in-section', async (c) => { await c.write({ upsert: [E1] }); writeFileSync(c.file('plan.md'), readFileSync(c.file('plan.md'), 'utf8').replace('After the first pilot.', 'Never.')); }],
      ['second-file', async (c) => { await c.write({ upsert: [E1] }); writeFileSync(c.file('notes.md'), 'notes, edited\n'); }],
    ]) {
      const c = await checkout(t);
      await reviewed(c);
      await act(c);
      const ev = await evidence(c);
      strictEqual(ev.outcome, 'left', `${name}: ${JSON.stringify(ev)}`);
      const reasons = ev.paths.filter((p) => p.outcome === 'left').map((p) => `${p.path}:${p.reason}`);
      if (name === 'second-file') deepStrictEqual(reasons, ['notes.md:outside-scope'], name);
      else if (name === 'in-section') deepStrictEqual(reasons, ['plan.md:unrecorded-change'], name);
      else deepStrictEqual(reasons, ['plan.md:unrecorded-change'], name);
    }
  });

  it('carries no write made before the review began, reads only the workflow\'s own checkout, and holds back a pending write on an unchanged file', async (t) => {
    const c = await checkout(t);
    await c.write({ upsert: [E1] });
    const written = readFileSync(c.file('plan.md'), 'utf8');
    const op = record(c.workflowPath).ops[0];
    writeFileSync(c.file('plan.md'), PLAN);
    const later = new Date(Date.parse(op.recorded_at) + 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    await reviewed(c, { at: later });
    // The write's text restored by hand after the review: not this review's write.
    writeFileSync(c.file('plan.md'), written);
    const early = await evidence(c);
    strictEqual(early.outcome, 'left');
    deepStrictEqual(early.paths.map((p) => p.reason), ['operation-before-the-review']);
    writeFileSync(c.file('plan.md'), PLAN);

    // Another clone on the branch, which holds the reviewed tree.
    const other = tmpDir(t, `${persona}-known-limits-clone-`);
    git(other, 'clone', '-q', '-b', 'test', c.repoRoot, '.');
    const clone = await S.knownLimitsEvidence({ workflowPath: c.workflowPath, repoRoot: other, runId: c.runId, expected: { limits: { 'plan.md': [] } } });
    strictEqual(clone.outcome, 'not-comparable');
    match(clone.reasons[0], /^checkout-not-the-workflow's:/);

    // A write recorded, not yet made: the file is still the reviewed one.
    await rejects(c.write({ upsert: [E2] }, { hooks: { afterRecord: () => { throw new Error('killed'); } } }), /killed/);
    const pending = await evidence(c, { 'plan.md': [] });
    strictEqual(pending.outcome, 'not-comparable');
    deepStrictEqual(pending.paths.map((p) => p.reason), ['operation-pending']);
  });

  it('reads each limit set from the captured tree, and leaves a byte-order mark and a write of the review\'s own second', async (t) => {
    const c = await checkout(t);
    await reviewed(c);
    // An edit right after the capture puts K-1 and unreviewed prose in the
    // file: the set is the captured tree's, which holds no K-1.
    const raced = await S.knownLimitsEvidence({
      workflowPath: c.workflowPath, repoRoot: c.repoRoot, runId: c.runId, expected: { limits: { 'plan.md': ['K-1'] } },
      hooks: { afterCapture: () => writeFileSync(c.file('plan.md'), `${PLAN}Unreviewed prose.\n\n${SECTION_1}`) },
    });
    strictEqual(raced.outcome, 'left');
    deepStrictEqual(raced.limits['plan.md'].found, []);
    writeFileSync(c.file('plan.md'), PLAN);
    await c.write({ upsert: [E1] });
    strictEqual((await evidence(c)).outcome, 'carried');
    // A byte-order mark put before the written text is a change no write made.
    const written = readFileSync(c.file('plan.md'));
    writeFileSync(c.file('plan.md'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), written]));
    const bom = await evidence(c);
    strictEqual(bom.outcome, 'not-comparable');
    deepStrictEqual(bom.paths.map((p) => p.reason.replace(/:.*/s, '')), ['section-unreadable', 'unrecorded-change']);

    // A write recorded in the second the review registered may have come
    // before it: its text restored by hand is no write of the review.
    const s = await checkout(t);
    await s.write({ upsert: [E1] });
    const text = readFileSync(s.file('plan.md'), 'utf8');
    writeFileSync(s.file('plan.md'), PLAN);
    await reviewed(s, { at: record(s.workflowPath).ops[0].recorded_at });
    writeFileSync(s.file('plan.md'), text);
    const same = await evidence(s);
    strictEqual(same.outcome, 'left');
    deepStrictEqual(same.paths.map((p) => p.reason), ['operation-before-the-review']);
  });

  it('shows a gitlink git is told to ignore, refuses a path that is not UTF-8 and the attributes or settings that mask bytes, and an accepted entry with no resolution', async (t) => {
    const c = await checkout(t);
    const sub = c.file('sub');
    mkdirSync(sub);
    git(sub, 'init', '-q', '-b', 'main');
    writeFileSync(join(sub, 'a'), 'a\n');
    git(sub, 'add', '-A');
    git(sub, 'commit', '-q', '-m', 'a');
    writeFileSync(c.file('.gitmodules'), '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = all\n');
    // Since git 2.54, `git add <submodule>` skips a submodule set to
    // ignore=all unless forced; -f stages it on every version.
    git(c.repoRoot, 'add', '-f', '.gitmodules', 'sub');
    await reviewed(c);
    writeFileSync(join(sub, 'a'), 'b\n');
    git(sub, 'commit', '-q', '-am', 'b');
    git(c.repoRoot, 'add', '-f', 'sub');
    await c.write({ upsert: [E1] });
    const moved = await evidence(c);
    strictEqual(moved.outcome, 'left');
    deepStrictEqual(moved.paths.filter((p) => p.outcome !== 'carried').map((p) => `${p.path}:${p.reason}`), ['sub:outside-scope']);

    const m = await checkout(t);
    await reviewed(m);
    await m.write({ upsert: [E1] });
    strictEqual((await evidence(m)).outcome, 'carried');
    // An attribute that changes the bytes git stores, on any path: an edit it
    // hides keeps the stored blob, so the path never shows as changed.
    // `filter=unset` names a filter called "unset", printed as `-filter` is.
    for (const [line, reason] of [
      ['plan.md ident', 'ident-attribute:plan.md'],
      ['notes.md ident', 'ident-attribute:notes.md'],
      ['plan.md filter=unset', 'filter-attribute:plan.md'],
      ['notes.md working-tree-encoding=UTF-8', 'working-tree-encoding-attribute:notes.md'],
    ]) {
      writeFileSync(join(m.repoRoot, '.git', 'info', 'attributes'), `${line}\n`);
      deepStrictEqual((await evidence(m)).reasons, [reason], line);
    }
    // A rule removed right after the capture was read before it.
    writeFileSync(join(m.repoRoot, '.git', 'info', 'attributes'), 'plan.md ident\n');
    const raced = await S.knownLimitsEvidence({
      workflowPath: m.workflowPath, repoRoot: m.repoRoot, runId: m.runId, expected: { limits: { 'plan.md': ['K-1'] } },
      hooks: { afterCapture: () => writeFileSync(join(m.repoRoot, '.git', 'info', 'attributes'), '') },
    });
    deepStrictEqual(raced.reasons, ['ident-attribute:plan.md']);
    writeFileSync(join(m.repoRoot, '.git', 'info', 'attributes'), '');
    // A filter driver named "unspecified" is printed as no filter.
    git(m.repoRoot, 'config', 'filter.unspecified.clean', 'cat');
    deepStrictEqual((await evidence(m)).reasons, ['filter-attribute:(a filter driver named "unspecified")']);
    git(m.repoRoot, 'config', '--unset', 'filter.unspecified.clean');
    git(m.repoRoot, 'config', 'core.filemode', 'false');
    deepStrictEqual((await evidence(m)).reasons, ['core-filemode-false']);
    git(m.repoRoot, 'config', 'core.filemode', 'true');
    // A configuration in the environment holds for the capture, not for the
    // evidence's own reads of it.
    process.env.GIT_CONFIG_COUNT = '0';
    try {
      deepStrictEqual((await evidence(m)).reasons, ['git-environment:GIT_CONFIG_COUNT']);
    } finally {
      delete process.env.GIT_CONFIG_COUNT;
    }
    // Named in any case, as git on Windows reads its environment.
    process.env.Git_Attr_Nosystem = '1';
    try {
      deepStrictEqual((await evidence(m)).reasons, ['git-environment:Git_Attr_Nosystem']);
    } finally {
      delete process.env.Git_Attr_Nosystem;
    }
    strictEqual((await evidence(m)).outcome, 'carried');
    // core.symlinks false captures a link from the index: not comparable
    // once either tree holds one, and no matter otherwise.
    git(m.repoRoot, 'config', 'core.symlinks', 'false');
    strictEqual((await evidence(m)).outcome, 'carried');
    const l = await checkout(t);
    symlinkSync('notes.md', l.file('link'));
    git(l.repoRoot, 'add', 'link');
    git(l.repoRoot, 'commit', '-q', '-m', 'link');
    await reviewed(l);
    await l.write({ upsert: [E1] });
    strictEqual((await evidence(l)).outcome, 'carried');
    git(l.repoRoot, 'config', 'core.symlinks', 'false');
    deepStrictEqual((await evidence(l)).reasons, ['core-symlinks-false']);
    writeFileSync(Buffer.concat([Buffer.from(`${m.repoRoot}/copy-`), Buffer.from([0xff]), Buffer.from('.md')]), 'x\n');
    strictEqual((await evidence(m)).outcome, 'not-comparable');

    // An accepted entry the workflow records no resolution of: left, and no
    // write keeps it.
    const a = await checkout(t);
    const forged = K.renderSection({ counter: 2, entries: [{ id: 'K-1', severity: 'CRITICAL', accepted: true, statement: 'Forged.', effect: 'None.', gate: 'critique-cap', decision: '2026-12-11T10:00:00Z', revisit: 'Never.' }] });
    writeFileSync(a.file('plan.md'), `${PLAN}\n${forged}`);
    await reviewed(a);
    const unresolved = await evidence(a);
    strictEqual(unresolved.outcome, 'left');
    deepStrictEqual(unresolved.paths.map((p) => p.reason), ['accepted-without-resolution:K-1']);
    await rejects(a.write({ upsert: [E2] }), /K-1 is accepted.*does not record.*or remove the entry/);
    strictEqual((await a.write({ remove: ['K-1'] })).changed, true);
  });

  it('leaves a mode change, and answers a pending write, a local-only or pruned evidence attempt and another run for what they are', async (t) => {
    const c = await checkout(t);
    await reviewed(c);
    await c.write({ upsert: [E1] });
    chmodSync(c.file('plan.md'), 0o755);
    const moded = await evidence(c);
    strictEqual(moded.outcome, 'left');
    deepStrictEqual(moded.paths.map((p) => p.reason), ['mode-changed']);
    chmodSync(c.file('plan.md'), 0o644);
    strictEqual((await evidence(c)).outcome, 'carried');
    // A write recorded for another run is no write of this one.
    const own = record(c.workflowPath).ops[0].run;
    rewrite(c.workflowPath, (fm) => { fm.known_limits = fm.known_limits.replace(own, 'rr-20261211T000000Z-000000'); });
    const other = await evidence(c);
    strictEqual(other.outcome, 'left');
    deepStrictEqual(other.paths.map((p) => p.reason), ['operation-of-another-run']);
    rewrite(c.workflowPath, (fm) => { fm.known_limits = fm.known_limits.replace('rr-20261211T000000Z-000000', own); });
    await rejects(c.write({ upsert: [E2] }, { hooks: { afterFileWrite: () => { throw new Error('killed'); } } }), /killed/);
    const pending = await evidence(c, { 'plan.md': ['K-1', 'K-2'] });
    strictEqual(pending.outcome, 'not-comparable');
    deepStrictEqual(pending.paths.map((p) => p.reason), ['operation-pending']);
    strictEqual((await evidence(c, { 'plan.md': ['K-1', 'K-2'] })).outcome, 'not-comparable');
    // The review record no longer lists the evidence attempt.
    rewrite(c.workflowPath, (fm) => { fm.review_attempts = JSON.stringify({ v: 1, attempts: [], coverage: { history_incomplete: false, reasons: [] } }); });
    deepStrictEqual((await evidence(c)).reasons, ['evidence-attempt-pruned']);
    deepStrictEqual((await S.knownLimitsEvidence({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, runId: 'rr-20261211T000000Z-000000', expected: { limits: { 'plan.md': [] } } })).reasons, ['no-such-run']);

    const l = await checkout(t);
    await reviewed(l, { noRun: true });
    await l.write({ upsert: [E1] });
    deepStrictEqual((await evidence(l)).reasons, ['evidence-local-only']);
  });

  it('hashes every file again: an edit of the same size with its times put back, and a file named as a tracked one but for case, are seen', async (t) => {
    // The capture copies the live index, whose stat data git trusts: with
    // ctime not trusted and an index newer than the file, an edit of the same
    // size whose mtime is put back keeps the old blob there.
    const c = await checkout(t);
    git(c.repoRoot, 'config', 'core.trustctime', 'false');
    git(c.repoRoot, 'config', 'core.checkStat', 'minimal');
    await new Promise((r) => setTimeout(r, 1100));
    git(c.repoRoot, 'update-index', '--refresh');
    await reviewed(c);
    await c.write({ upsert: [E1] });
    const st = statSync(c.file('notes.md'));
    writeFileSync(c.file('notes.md'), 'NOTES\n');
    utimesSync(c.file('notes.md'), st.atime, st.mtime);
    const stale = await evidence(c);
    strictEqual(stale.outcome, 'left', JSON.stringify(stale));
    deepStrictEqual(stale.paths.filter((p) => p.outcome !== 'carried').map((p) => `${p.path}:${p.reason}`), ['notes.md:outside-scope']);

    // With core.ignoreCase, `add -A` folds a new file into the tracked one
    // whose name it shares but for case, and an ignore rule matches a path
    // but for case: hashed with the setting and without, the two trees
    // differ, and the evidence cannot tell which is meant.
    const d = await checkout(t);
    git(d.repoRoot, 'config', 'core.ignoreCase', 'true');
    await reviewed(d);
    await d.write({ upsert: [E1] });
    strictEqual((await evidence(d)).outcome, 'carried');
    writeFileSync(d.file('Notes.md'), 'an unreviewed new file\n');
    const folded = await evidence(d);
    strictEqual(folded.outcome, 'not-comparable', JSON.stringify(folded));
    deepStrictEqual(folded.reasons, ['core-ignorecase-differs']);
    const e = await checkout(t);
    git(e.repoRoot, 'config', 'core.ignoreCase', 'true');
    writeFileSync(e.file('.gitignore'), '/scratch/\n');
    mkdirSync(e.file('Scratch'));
    writeFileSync(e.file('Scratch/draft.md'), 'ignored\n');
    await reviewed(e);
    await e.write({ upsert: [E1] });
    deepStrictEqual((await evidence(e)).reasons, ['core-ignorecase-differs']);
  });

  it('reads and writes only from the workflow\'s own checkout, not a worktree forced onto its branch', async (t) => {
    const c = await checkout(t);
    await reviewed(c);
    await c.write({ upsert: [E1] });
    const forced = join(tmpDir(t, `${persona}-known-limits-forced-`), 'wt');
    git(c.repoRoot, 'worktree', 'add', '-q', '--force', forced, 'test');
    const ev = await S.knownLimitsEvidence({ workflowPath: c.workflowPath, repoRoot: forced, runId: c.runId, expected: { limits: { 'plan.md': ['K-1'] } } });
    strictEqual(ev.outcome, 'not-comparable');
    match(ev.reasons[0], /^checkout-not-the-workflow's:.*not the workflow's own checkout/);
    await rejects(S.writeKnownLimits({ workflowPath: c.workflowPath, repoRoot: forced, path: 'plan.md', request: { upsert: [E2] }, env: noEnv() }), /not the workflow's own checkout/);
  });

  it('leaves a file read back other than the captured tree holds', async (t) => {
    const c = await checkout(t);
    await reviewed(c);
    await c.write({ upsert: [E1] });
    const written = readFileSync(c.file('plan.md'), 'utf8');
    // The capture holds an unreviewed edit; the file is put back to the
    // written text right after it, so the text read proves back to the
    // review while the captured tree does not.
    writeFileSync(c.file('plan.md'), written.replace('Three tiers.', 'Four tiers.'));
    const raced = await S.knownLimitsEvidence({
      workflowPath: c.workflowPath, repoRoot: c.repoRoot, runId: c.runId, expected: { limits: { 'plan.md': ['K-1'] } },
      hooks: { afterCapture: () => writeFileSync(c.file('plan.md'), written) },
    });
    strictEqual(raced.outcome, 'not-comparable', JSON.stringify(raced));
    deepStrictEqual(raced.paths.map((p) => p.reason), ['changed-during-read']);
  });

  it('acknowledges an interrupted write whose section closes the file under an edit made above it since, and completes none from a forged record', async (t) => {
    const c = await checkout(t);
    await rejects(c.write({ upsert: [E1] }, { hooks: { afterFileWrite: () => { throw new Error('killed'); } } }), /killed/);
    writeFileSync(c.file('plan.md'), readFileSync(c.file('plan.md'), 'utf8').replace('Three tiers.', 'Four tiers.'));
    const out = await c.write({ upsert: [E1] });
    deepStrictEqual(out.replayed.map((r) => r.from), ['written']);
    strictEqual(out.changed, false);
    deepStrictEqual(record(c.workflowPath).ops.map((o) => o.state), ['applied']);
    deepStrictEqual(record(c.workflowPath).paths['plan.md'], { issued: 1, keys: { 'finding:F1': 'K-1' } });
    strictEqual(readFileSync(c.file('plan.md'), 'utf8'), `${PLAN.replace('Three tiers.', 'Four tiers.')}\n${SECTION_1}`);
    // The blank line before the section removed since: still the section the
    // write made.
    const b = await checkout(t);
    await rejects(b.write({ upsert: [E1] }, { hooks: { afterFileWrite: () => { throw new Error('killed'); } } }), /killed/);
    writeFileSync(b.file('plan.md'), `${PLAN}${SECTION_1}`);
    deepStrictEqual((await b.write({ upsert: [E1] })).replayed.map((r) => r.from), ['written']);
    deepStrictEqual(record(b.workflowPath).paths['plan.md'], { issued: 1, keys: { 'finding:F1': 'K-1' } });
    // The blank line made CRLF in an LF document: line endings now mixed, a
    // text the writer no longer reads, but still closing on the section.
    const m = await checkout(t);
    await rejects(m.write({ upsert: [E1] }, { hooks: { afterFileWrite: () => { throw new Error('killed'); } } }), /killed/);
    writeFileSync(m.file('plan.md'), `${PLAN}\r\n${SECTION_1}`);
    // The interrupted write is acknowledged; the new request is refused on
    // the mixed line endings.
    await rejects(m.write({ upsert: [E1] }), /mixes CRLF and LF line endings \(the interrupted operation .* was completed first\)/);
    deepStrictEqual(record(m.workflowPath).ops.map((o) => o.state), ['applied']);
    deepStrictEqual(record(m.workflowPath).paths['plan.md'], { issued: 1, keys: { 'finding:F1': 'K-1' } });

    // A record edited by hand: its region and that region's hash agree, but
    // the section it writes would no longer close the document.
    const f = await checkout(t);
    await rejects(f.write({ upsert: [E1] }, { hooks: { afterRecord: () => { throw new Error('killed'); } } }), /killed/);
    const before = readFileSync(f.file('plan.md'), 'utf8');
    rewrite(f.workflowPath, (fm) => {
      const doc = K.decodeKnownLimits(fm.known_limits).doc;
      const op = doc.ops[0];
      op.to_region += '\nInjected.\n';
      op.to_sha256 = K.sha256(before.slice(0, op.cut) + op.to_region);
      fm.known_limits = K.encodeKnownLimits(doc);
    });
    await rejects(f.write({ upsert: [E1] }), /does not prove against its record/);
    strictEqual(readFileSync(f.file('plan.md'), 'utf8'), before);
    deepStrictEqual(record(f.workflowPath).ops.map((o) => o.state), ['pending']);
  });

  it('withdraws a write in the file whose section was edited since, keeping the key of the entry it added: a retry adds no duplicate', async (t) => {
    // An edit elsewhere in the section, the line endings changed, or that
    // edit with a copy of the entry in a fence above the section.
    const fenced = (text) => text.replace('\n## Known limits', `\n\`\`\`\n${SECTION_1.slice(SECTION_1.indexOf('- **K-1**'))}\`\`\`\n\n## Known limits`).replace('<!-- next K-2 -->', '<!-- next K-5 -->');
    for (const edit of [(text) => text.replace('<!-- next K-2 -->', '<!-- next K-5 -->'), (text) => text.replaceAll('\n', '\r\n'), fenced]) {
      const c = await checkout(t);
      await rejects(c.write({ upsert: [E1] }, { hooks: { afterFileWrite: () => { throw new Error('killed'); } } }), /killed/);
      writeFileSync(c.file('plan.md'), edit(readFileSync(c.file('plan.md'), 'utf8')));
      await rejects(c.write({ upsert: [E1] }), /neither the text it was made from nor the text it writes.*withdrawn/);
      deepStrictEqual(record(c.workflowPath).paths['plan.md'], { issued: 1, keys: { 'finding:F1': 'K-1' } });
      const retry = await c.write({ upsert: [E1] });
      deepStrictEqual(retry.assigned, [{ id: 'K-1', key: 'finding:F1', new: false }]);
      deepStrictEqual(K.documentEntries(readFileSync(c.file('plan.md'), 'utf8')).map((e) => e.id), ['K-1']);
    }
    // A new key bound to an entry already there, by an update of its id: kept
    // too, so a retry under that key updates the entry.
    const u = await checkout(t);
    await u.write({ upsert: [E1] });
    const { key: _k, ...byId } = E1;
    const ledgerKey = 'ledger:0123456789abcdef:G1-F1';
    await rejects(u.write({ upsert: [{ ...byId, id: 'K-1', key: ledgerKey, revisit: 'After the second pilot.' }] }, { hooks: { afterFileWrite: () => { throw new Error('killed'); } } }), /killed/);
    writeFileSync(u.file('plan.md'), readFileSync(u.file('plan.md'), 'utf8').replaceAll('\n', '\r\n'));
    await rejects(u.write({ upsert: [{ ...byId, key: ledgerKey }] }), /withdrawn/);
    deepStrictEqual(record(u.workflowPath).paths['plan.md'].keys, { 'finding:F1': 'K-1', [ledgerKey]: 'K-1' });
    // A document whose K-1 is now another finding's keeps no binding the
    // interrupted write made: the retry takes a new id.
    const o = await checkout(t);
    await rejects(o.write({ upsert: [E1] }, { hooks: { afterFileWrite: () => { throw new Error('killed'); } } }), /killed/);
    writeFileSync(o.file('plan.md'), readFileSync(o.file('plan.md'), 'utf8').replace('Pricing tiers are untested.', 'Hiring is slow.'));
    await rejects(o.write({ upsert: [E1] }), /withdrawn/);
    deepStrictEqual(record(o.workflowPath).paths['plan.md'].keys, {});
  });

  it('keeps a write pending while its directory cannot be read, and withdraws one its directory refuses to take', async (t) => {
    if (process.getuid?.() === 0) return;
    const c = await checkout(t);
    mkdirSync(c.file('docs'));
    writeFileSync(c.file('docs/plan.md'), PLAN);
    const write = (dir, extra = {}) => S.writeKnownLimits({ workflowPath: dir.workflowPath, repoRoot: dir.repoRoot, path: 'docs/plan.md', request: { upsert: [E1] }, env: noEnv(), now: new Date(Date.now() + 2000), ...extra });
    await rejects(write(c, { hooks: { afterFileWrite: () => { throw new Error('killed'); } } }), /killed/);
    chmodSync(c.file('docs'), 0o000);
    try {
      await rejects(write(c), /cannot be completed while its document cannot be read.*left pending/);
    } finally {
      chmodSync(c.file('docs'), 0o755);
    }
    deepStrictEqual(record(c.workflowPath).ops.map((o) => o.state), ['pending']);
    deepStrictEqual((await write(c)).replayed.map((r) => r.from), ['after']);

    // A directory that takes no new file: the file is as it was, and the
    // write, new or interrupted, is withdrawn rather than left to hold back
    // every later one.
    const d = await checkout(t);
    mkdirSync(d.file('docs'));
    writeFileSync(d.file('docs/plan.md'), PLAN);
    await rejects(write(d, { hooks: { afterRecord: () => { throw new Error('killed'); } } }), /killed/);
    chmodSync(d.file('docs'), 0o555);
    try {
      await rejects(write(d), /could not be completed.*withdrawn/);
      deepStrictEqual(record(d.workflowPath).ops, []);
      await rejects(write(d), /could not be replaced.*withdrawn/);
    } finally {
      chmodSync(d.file('docs'), 0o755);
    }
    deepStrictEqual(record(d.workflowPath).ops, []);
    strictEqual(readFileSync(d.file('docs/plan.md'), 'utf8'), PLAN);
  });

  it('never drops the write it acknowledges to fit the record, and leaves no temporary file behind a write that failed', async (t) => {
    // A write already in the file, its record within the bound while
    // pending and past it once acknowledged (the time it was applied added):
    // it stays pending, never acknowledged out of the record.
    const c = await checkout(t);
    await rejects(c.write({ upsert: [E1] }, { hooks: { afterFileWrite: () => { throw new Error('killed'); } } }), /killed/);
    const applied = ',"applied_at":"2026-12-12T00:00:00Z"';
    rewrite(c.workflowPath, (fm) => {
      const doc = K.decodeKnownLimits(fm.known_limits).doc;
      const size = () => Buffer.byteLength(JSON.stringify(doc), 'utf8');
      for (let i = 0; size() + 4200 < K.KNOWN_LIMITS_RECORD_MAX_BYTES; i++) doc.paths[`pad/${i}/${'p'.repeat(4000)}.md`] = { issued: 0, keys: {} };
      const last = 'pad/last/';
      doc.paths[`${last}.md`] = { issued: 0, keys: {} };
      const room = K.KNOWN_LIMITS_RECORD_MAX_BYTES - size() - applied.length + 1;
      delete doc.paths[`${last}.md`];
      doc.paths[`${last}${'q'.repeat(room)}.md`] = { issued: 0, keys: {} };
      ok(size() <= K.KNOWN_LIMITS_RECORD_MAX_BYTES && size() + applied.length > K.KNOWN_LIMITS_RECORD_MAX_BYTES, `${size()}`);
      fm.known_limits = JSON.stringify(doc);
    });
    await rejects(c.write({ upsert: [E1] }), /acknowledgement cannot be recorded.*left pending/);
    deepStrictEqual(record(c.workflowPath).ops.map((o) => o.state), ['pending']);

    // A failure while the temporary file is written removes it.
    const f = await checkout(t);
    await rejects(f.write({ upsert: [E1] }, { hooks: { afterTmpOpen: () => { throw new Error('disk full'); } } }), /could not be replaced \(disk full\).*withdrawn/);
    deepStrictEqual(readdirSync(f.repoRoot).filter((n) => n.endsWith('.tmp')), []);
    strictEqual(readFileSync(f.file('plan.md'), 'utf8'), PLAN);
    deepStrictEqual(record(f.workflowPath).ops, []);
  });

  it("compares a path with git's directories by identity: a separate git dir, a case-folded name, a deep path, inodes past 2^53 or 0, and a directory that cannot be compared", async (t) => {
    // git's directory under another name (`--separate-git-dir`) is no
    // deliverable either.
    const g = await checkout(t);
    git(g.repoRoot, 'init', '-q', '--separate-git-dir', join(g.repoRoot, 'meta'));
    await rejects(S.writeKnownLimits({ workflowPath: g.workflowPath, repoRoot: g.repoRoot, path: 'meta/description', request: { upsert: [E1] }, env: noEnv() }), /git's directory or a state home/);
    // Named as it but for case: git's directory where the file system folds
    // case, another directory where it does not.
    // The identity decides, not the spelling: a directory on the path that is
    // git's by device and inode (as a case- or normalization-insensitive file
    // system reaches it) is refused, another let through, and one that cannot
    // be compared refused; a git dir that does not exist holds nothing.
    const fakeStat = (ids) => (p) => {
      if (ids[p] instanceof Error) throw ids[p];
      if (ids[p] === undefined) throw Object.assign(new Error(`ENOENT ${p}`), { code: 'ENOENT' });
      return ids[p];
    };
    const id = (ino) => ({ dev: 1, ino });
    const tree = { '/': id(1), '/r': id(2), '/r/meta': id(7) };
    strictEqual(S.knownLimitsInGitDir('/r/META/description', ['/r/meta'], fakeStat({ ...tree, '/r/META': id(7) })), true);
    strictEqual(S.knownLimitsInGitDir('/r/META/notes.md', ['/r/meta'], fakeStat({ ...tree, '/r/META': id(8) })), false);
    // Two levels up, and above it the root, reached.
    strictEqual(S.knownLimitsInGitDir('/r/META/refs/heads/main', ['/r/meta'], fakeStat({ ...tree, '/r/META': id(7), '/r/META/refs': id(10), '/r/META/refs/heads': id(11) })), true);
    strictEqual(S.knownLimitsInGitDir('/r/docs/a/b/plan.md', ['/r/meta'], fakeStat({ ...tree, '/r/docs': id(9), '/r/docs/a': id(12), '/r/docs/a/b': id(13) })), false);
    strictEqual(S.knownLimitsInGitDir('/r/docs/plan.md', ['/r/gone'], fakeStat({ ...tree, '/r/docs': id(9) })), false);
    // A directory that cannot be compared for now throws with its code, as a
    // read does: refused, and an interrupted write left pending.
    const eacces = Object.assign(new Error('EACCES'), { code: 'EACCES' });
    throws(() => S.knownLimitsInGitDir('/r/docs/plan.md', ['/r/meta'], fakeStat({ ...tree, '/r/docs': id(9), '/r/meta': eacces })), (err) => err.readCode === 'EACCES');
    throws(() => S.knownLimitsInGitDir('/r/docs/plan.md', ['/r/meta'], fakeStat({ ...tree, '/r/docs': eacces })), (err) => err.readCode === 'EACCES');
    throws(() => S.knownLimitsInGitDir('/r/META/notes.md', ['/r/meta'], fakeStat(tree)), (err) => err.readCode === 'ENOENT');
    // Inodes compared whole: two above 2^53 that a number would round apart
    // are told apart; a git dir whose file system reports no inode holds
    // nothing it can compare.
    const inodes = { '/': 1n, '/r': 2n, '/r/meta': 2n ** 60n, '/r/docs': 2n ** 60n + 1n };
    const bigStat = (p, opts) => (opts?.bigint ? { dev: 1n, ino: inodes[p] } : { dev: 1, ino: Number(inodes[p]) });
    strictEqual(S.knownLimitsInGitDir('/r/docs/plan.md', ['/r/meta'], bigStat), false);
    strictEqual(S.knownLimitsInGitDir('/r/docs/plan.md', ['/r/meta'], fakeStat({ '/': id(0), '/r': id(0), '/r/meta': id(0), '/r/docs': id(0) })), false);
    strictEqual(S.knownLimitsInGitDir('/r/meta/description', ['/r/meta'], () => { throw new Error('not called'); }), true);
    const folds = existsSync(join(g.repoRoot, 'META'));
    if (!folds) {
      mkdirSync(join(g.repoRoot, 'META'));
      writeFileSync(join(g.repoRoot, 'META', 'notes.md'), '# Notes\n');
    }
    const other = S.writeKnownLimits({ workflowPath: g.workflowPath, repoRoot: g.repoRoot, path: folds ? 'META/description' : 'META/notes.md', request: { upsert: [E1] }, env: noEnv() });
    if (folds) await rejects(other, /git's directory or a state home/);
    else strictEqual((await other).changed, true);
  });

  it('walks back through this run\'s writes in their recorded order, and compares with the latest settled pass', async (t) => {
    // X, the section as the writer makes it; W, the reviewed text, its
    // statement edited by hand. op1 turns X into Y; op2, recorded after it,
    // turns W into X. Y now came from the review only by edits no write
    // made, though op2 then op1 read backwards reach W.
    const c = await checkout(t);
    const X = `${PLAN}\n${SECTION_1}`;
    const W = X.replace('Pricing tiers are untested.', 'Pricing tiers are unknown.');
    writeFileSync(c.file('plan.md'), W);
    await reviewed(c);
    writeFileSync(c.file('plan.md'), X);
    await c.write({ upsert: [{ ...E1, id: 'K-1', statement: 'Pricing tiers are still untested.' }] });
    const Y = readFileSync(c.file('plan.md'), 'utf8');
    writeFileSync(c.file('plan.md'), W);
    await c.write({ upsert: [{ ...E1, id: 'K-1' }] });
    strictEqual(readFileSync(c.file('plan.md'), 'utf8'), X);
    writeFileSync(c.file('plan.md'), Y);
    const ev = await evidence(c);
    strictEqual(ev.outcome, 'left', JSON.stringify(ev));
    deepStrictEqual(ev.paths.map((p) => p.reason), ['unrecorded-change']);

    // Two settled passes: the evidence compares with the second's tree.
    const s = await checkout(t);
    await reviewed(s);
    writeFileSync(s.file('notes.md'), 'notes, edited\n');
    const pass = await S.writeRefineRun({ workflowPath: s.workflowPath, action: 'pass-open', runId: s.runId, env: noEnv() });
    await reviewed(s, { passId: pass.pass.id });
    await s.write({ upsert: [E1] });
    strictEqual((await evidence(s)).outcome, 'carried');
  });
});

for (const name of personas) {
  const Q = personaInfo(name);
  const SQ = await import(pathToFileURL(Q.path('scripts/state.mjs')).href);
  describe(`${name}: the CLI dispatches the known-limits subcommands`, () => {
    it('writes from a request file, reads the record and the section, and refuses a malformed request or expected file', async (t) => {
      const repoRoot = tmpDir(t, `${name}-known-limits-cli-`);
      writeFileSync(join(repoRoot, 'doc.md'), '# Doc\n');
      await SQ.createWorkflow({ repoRoot, verb: 'refine', host: 'claude', persona: name, gitBaseline: { branch: 'test', head: '0'.repeat(40), status_digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' }, originalRequest: 'cli', env: noEnv() });
      const [workflowPath] = await SQ.listWorkflowFiles(repoRoot);
      const cli = (...args) => spawnSync(process.execPath, [Q.path('scripts/state.mjs'), ...args], { encoding: 'utf8', env: noEnv() });
      const files = tmpDir(t, `${name}-known-limits-files-`);
      const put = (n, text) => { writeFileSync(join(files, n), text); return join(files, n); };
      let r = cli('known-limits-write', '--workflow-path', workflowPath, '--repo-root', repoRoot, '--path', 'doc.md', '--request-file', put('bad.json', '{"upsert": [{"key": "finding:F1"}]}'));
      strictEqual(r.status, 1);
      match(r.stderr, /severity is not one of/);
      r = cli('known-limits-write', '--workflow-path', workflowPath, '--repo-root', repoRoot, '--path', 'doc.md', '--request-file', put('req.json', JSON.stringify({ upsert: [E1] })), '--request-file', put('req2.json', '{}'));
      strictEqual(r.status, 2);
      match(r.stderr, /--request-file is given more than once/);
      r = cli('known-limits-write', '--workflow-path', workflowPath, '--repo-root', repoRoot, '--path', 'doc.md', '--request-file', put('req.json', JSON.stringify({ upsert: [E1] })));
      strictEqual(r.status, 0, r.stderr);
      deepStrictEqual(JSON.parse(r.stdout).entries, ['K-1']);
      r = cli('known-limits-read', '--workflow-path', workflowPath, '--repo-root', repoRoot, '--path', 'doc.md');
      strictEqual(r.status, 0, r.stderr);
      deepStrictEqual(JSON.parse(r.stdout).document.section.entries.map((e) => e.id), ['K-1']);
      r = cli('known-limits-evidence', '--workflow-path', workflowPath, '--repo-root', repoRoot, '--run-id', 'rr-20261211T000000Z-000000', '--expected-file', put('exp.json', '{"limits": {}}'));
      strictEqual(r.status, 1);
      match(r.stderr, /naming at least one path/);
      r = cli('known-limits-evidence', '--workflow-path', workflowPath, '--repo-root', repoRoot, '--run-id', 'rr-20261211T000000Z-000000', '--expected-file', put('exp2.json', '{"limits": {"doc.md": ["K-1"]}}'));
      strictEqual(r.status, 2, r.stderr);
      strictEqual(JSON.parse(r.stdout).outcome, 'unavailable');
    });
  });
}
