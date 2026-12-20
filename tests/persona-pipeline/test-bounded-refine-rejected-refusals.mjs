// tests/persona-pipeline/test-bounded-refine-rejected-refusals.mjs
//
// ADR-0073 Decision 5 item 1 (implementation note of 2026-12-20, S13) — exit
// (b) for a document after two batches rejected entirely: the refine run
// settled no pass, so the limits proposal names the critique that fed the run
// as its evidence (refine-run-status's `fed_by`). Through the bounded refine
// reference's blocks, in bash, on S12's lifecycle ledger: the refusals for a feeding critique that is local-only or not the decision's, and for a gate that does not offer exit (b).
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
  it('a local-only feeding critique, one not the decision\'s, and a gate without exit (b) prove no limit: the gate stays', async () => {
    const L = await lifecycleCritique('founder');
    const companions = await L.F.stubCompanions();
    try {
      // Local-only: its review ran no peer, so no writing is proved on it;
      // the builder refuses before the section or the ledger is written.
      await L.F.withRepo(async (dir) => {
        const X = await rejectedTwice(L, dir, companions, { local: true });
        strictEqual(L.R.runsOf(X.wf).open_run.evidence_problem, 'evidence-local-only');
        const before = [readFileSync(X.wf, 'utf8'), readFileSync(join(dir, 'plan.md'), 'utf8')];
        const r = X.D.run('documentLimits', { TEXT_DIR: await X.D.texts({ 'limits.json': limitsOf(X.limit) }), REFINE_RUN_ID: X.id });
        strictEqual(r.status, 1, r.stdout);
        match(r.stderr, /^✗ the evidence of refine run rr-\S+ \(the critique that fed it, \S+\) reads evidence-local-only: the clear would refuse it, so no limit is written on it/m);
        deepStrictEqual([readFileSync(X.wf, 'utf8'), readFileSync(join(dir, 'plan.md'), 'utf8')], before, 'nothing was written');
      });
      // Not the decision's: the limit was proposed on the critique that fed
      // the run, which is gone since, and another reads as the feeding one now
      // (its id renamed here); the clear holds the decision's attempt.
      await L.F.withRepo(async (dir) => {
        const X = await rejectedTwice(L, dir, companions);
        const fed = L.R.runsOf(X.wf).open_run.fed_by.attempt;
        X.D.good('documentLimits', { TEXT_DIR: await X.D.texts({ 'limits.json': limitsOf(X.limit) }), REFINE_RUN_ID: X.id });
        const other = fed.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
        rewriteAttempts(X.wf, (doc) => ({ ...doc, attempts: doc.attempts.map((a) => (a.id === fed ? { ...a, id: other } : a)) }));
        strictEqual(L.R.runsOf(X.wf).open_run.fed_by.attempt, other);
        const r = await X.clear();
        strictEqual(r.status, 1, r.stdout);
        match(r.stdout, new RegExp(`"problems":\\["the evidence reads unavailable \\(evidence-not-the-decision's:${fed}\\)"\\]`));
        strictEqual(L.R.capOf(X.wf).gate.id, X.gate.id);
      });
      // A gate that offers exit (c) alone (an open blocker): no proposal.
      await L.F.withRepo(async (dir) => {
        const X = await rejectedTwice(L, dir, companions);
        rewriteCap(X.wf, (doc) => ({ ...doc, gate: { ...doc.gate, exits: ['c'] } }));
        const before = readFileSync(join(dir, 'plan.md'), 'utf8');
        const r = X.D.run('documentLimits', { TEXT_DIR: await X.D.texts({ 'limits.json': limitsOf(X.limit) }), REFINE_RUN_ID: X.id });
        strictEqual(r.status, 1, r.stdout);
        match(r.stderr, /^✗ refine run rr-\S+ settled no pass, and its pending gate \S+ offers \(c\), not exit \(b\): take one of those/m);
        strictEqual(readFileSync(join(dir, 'plan.md'), 'utf8'), before);
      });
    } finally { await rm(companions, { recursive: true, force: true }); }
  });
});
