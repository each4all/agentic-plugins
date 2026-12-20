// tests/persona-pipeline/test-bounded-refine-rejected-evidence.mjs
//
// ADR-0073 Decision 5 item 1 (implementation note of 2026-12-20, S13) — exit
// (b) for a document after two batches rejected entirely: the refine run
// settled no pass, so the limits proposal names the critique that fed the run
// as its evidence (refine-run-status's `fed_by`). Through the bounded refine
// reference's blocks, in bash, on S12's lifecycle ledger: the refusals for a feeding critique that is stale, pruned or unreadable, and for a checkout the clear cannot compare.
// Split in three files to keep each under the suite's per-file bound; the
// shared scenario is in _bounded-refine-rejected-fixture.mjs.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, strictEqual } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { bounded, cls, row } from './_bounded-refine-fixture.mjs';
import { lifecycleCritique } from './_lifecycle-critique-fixture.mjs';
import { BODY, attemptsOf, limitsOf, rejectedTwice, rewriteAttempts, rewriteCap } from './_bounded-refine-rejected-fixture.mjs';

describe('founder: exit (b) after two batches rejected entirely, on the critique that fed the run (medium)', () => {
  it('a stale feeding critique, a checkout the clear cannot compare and a pruned or unreadable record prove no limit: the gate stays', async () => {
    const L = await lifecycleCritique('founder');
    const companions = await L.F.stubCompanions();
    try {
      // Stale: the document changed after its critique and before the run.
      await L.F.withRepo(async (dir) => {
        const X = await rejectedTwice(L, dir, companions, { before: () => writeFileSync(join(dir, 'plan.md'), `${BODY}\nA paragraph no review saw.\n`) });
        // The clear's own judgment, run before the write, refuses it: no
        // limit is written on evidence the clear would refuse.
        const before = readFileSync(join(dir, 'plan.md'), 'utf8');
        let r = X.D.run('documentLimits', { TEXT_DIR: await X.D.texts({ 'limits.json': limitsOf(X.limit) }), REFINE_RUN_ID: X.id });
        strictEqual(r.status, 1, r.stdout);
        match(r.stderr, /"reason":"unrecorded-change"/);
        match(r.stderr, /^✗ The clear would refuse this evidence/m);
        strictEqual(readFileSync(join(dir, 'plan.md'), 'utf8'), before);
        r = await X.clear();
        strictEqual(r.status, 1, r.stdout);
        match(r.stderr, /not proved yet/);
        strictEqual(L.R.capOf(X.wf).gate.id, X.gate.id);
      });
      // A checkout the clear cannot compare (core.filemode false): nothing is
      // written. (A limit named for another document than its finding's is
      // refused by the proposal, test-refine-cap-ledger.mjs, wrong-path.)
      await L.F.withRepo(async (dir) => {
        const X = await rejectedTwice(L, dir, companions);
        const before = readFileSync(join(dir, 'plan.md'), 'utf8');
        execFileSync('git', ['-C', dir, 'config', 'core.filemode', 'false']);
        const r = X.D.run('documentLimits', { TEXT_DIR: await X.D.texts({ 'limits.json': limitsOf(X.limit) }), REFINE_RUN_ID: X.id });
        strictEqual(r.status, 1, r.stdout);
        match(r.stderr, /"reasons":\["core-filemode-false"\]/);
        strictEqual(readFileSync(join(dir, 'plan.md'), 'utf8'), before);
        strictEqual(L.R.capOf(X.wf).gate.id, X.gate.id);
      });
      // Pruned: the feeding critique's attempt is gone from the record, so no
      // critique fed the run; the builder refuses before any write.
      await L.F.withRepo(async (dir) => {
        const X = await rejectedTwice(L, dir, companions);
        rewriteAttempts(X.wf, (doc) => ({ ...doc, attempts: doc.attempts.filter((a) => a.phase !== 'critique') }));
        strictEqual(L.R.runsOf(X.wf).open_run.fed_by, null);
        const before = readFileSync(join(dir, 'plan.md'), 'utf8');
        const r = X.D.run('documentLimits', { TEXT_DIR: await X.D.texts({ 'limits.json': limitsOf(X.limit) }), REFINE_RUN_ID: X.id });
        strictEqual(r.status, 1, r.stdout);
        // The builder's own refusal, the line it prints: never a crash whose
        // echoed source holds the same words.
        match(r.stderr, /^✗ refine run rr-\S+ settled no pass, and no critique with a completed synthesis was recorded before it started/m);
        strictEqual(/TypeError/.test(r.stderr), false, r.stderr);
        strictEqual(readFileSync(join(dir, 'plan.md'), 'utf8'), before);
        strictEqual(L.R.capOf(X.wf).gate.id, X.gate.id);
        // A record that cannot be read is said so, never read as no critique.
        const text = readFileSync(X.wf, 'utf8').split('\n');
        text[text.findIndex((l) => l.startsWith('review_attempts: '))] = 'review_attempts: "not json"';
        writeFileSync(X.wf, text.join('\n'));
        deepStrictEqual([L.R.runsOf(X.wf).open_run.fed_by, L.R.runsOf(X.wf).open_run.fed_by_reason], [null, 'critiques-unreadable']);
        const u = X.D.run('documentLimits', { TEXT_DIR: await X.D.texts({ 'limits.json': limitsOf(X.limit) }), REFINE_RUN_ID: X.id });
        strictEqual(u.status, 1, u.stdout);
        match(u.stderr, /^✗ the review attempts cannot be read \(critiques-unreadable\), so the critique that fed refine run rr-\S+ is not known/m);
      });
    } finally { await rm(companions, { recursive: true, force: true }); }
  });
});
