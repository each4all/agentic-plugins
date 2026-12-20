// tests/persona-pipeline/test-bounded-refine-rejected-limits.mjs
//
// ADR-0073 Decision 5 item 1 (implementation note of 2026-12-20, S13) — exit
// (b) for a document after two batches rejected entirely: the refine run
// settled no pass, so the limits proposal names the critique that fed the run
// as its evidence (refine-run-status's `fed_by`). Through the bounded refine
// reference's blocks, in bash, on S12's lifecycle ledger: the close, in one document and in two.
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
  it('the proposal names the feeding critique, the limit is written and deferred, and the gate clears', async () => {
    const L = await lifecycleCritique('founder');
    const companions = await L.F.stubCompanions();
    try {
      await L.F.withRepo(async (dir) => {
        const X = await rejectedTwice(L, dir, companions);
        const fed = L.R.runsOf(X.wf).open_run.fed_by;
        const critique = attemptsOf(X.wf).attempts.filter((a) => a.phase === 'critique').at(-1);
        deepStrictEqual([fed?.attempt, critique.outcome], [critique.id, 'concerns']);
        const textDir = await X.D.texts({ 'limits.json': limitsOf(X.limit) });
        let r = X.D.run('documentLimits', { TEXT_DIR: textDir, REFINE_RUN_ID: X.id });
        strictEqual(r.status, 0, r.stderr);
        const decision = JSON.parse(r.stdout.split('\n')[0]).decision;
        deepStrictEqual([decision.exit, decision.pass, decision.evidence_attempt], ['b', null, critique.id]);
        match(readFileSync(join(dir, 'plan.md'), 'utf8'), /The context stays thin\./);
        strictEqual((r = await X.clear()).status, 0, r.stderr + r.stdout);
        deepStrictEqual([L.R.capOf(X.wf).gate, L.R.runsOf(X.wf).last_ended.state], [null, 'complete']);
      });
    } finally { await rm(companions, { recursive: true, force: true }); }
  });

  it('limits in two documents, one block each: the second block judges the first one\'s write with its own, and the gate clears', async () => {
    const L = await lifecycleCritique('founder');
    const companions = await L.F.stubCompanions();
    try {
      await L.F.withRepo(async (dir) => {
        const X = await rejectedTwice(L, dir, companions, { notes: true });
        let r = X.D.run('documentLimits', { TEXT_DIR: await X.D.texts({ 'limits.json': limitsOf(X.limit) }), REFINE_RUN_ID: X.id });
        strictEqual(r.status, 0, r.stderr);
        const notesLimits = { path: 'notes.md', limits: [{ finding: X.second, statement: 'The note stays thin.', why: 'It changes no verdict.', revisit: 'At the next plan.' }] };
        r = X.D.run('documentLimits', { TEXT_DIR: await X.D.texts({ 'limits.json': notesLimits }), REFINE_RUN_ID: X.id });
        strictEqual(r.status, 0, r.stderr);
        match(readFileSync(join(dir, 'notes.md'), 'utf8'), /The note stays thin\./);
        strictEqual((r = await X.clear()).status, 0, r.stderr + r.stdout);
        deepStrictEqual([L.R.capOf(X.wf).gate, L.R.runsOf(X.wf).last_ended.state], [null, 'complete']);
      });
    } finally { await rm(companions, { recursive: true, force: true }); }
  });
});

describe('founder: a refine run that settled no pass before two batches were rejected (medium)', () => {
  it('has no evidence for exit (b), whatever critique preceded it: the builder refuses, writing nothing', async () => {
    const R = await bounded('founder');
    const S = await import(pathToFileURL(R.F.STATE).href);
    const { runInCommandDirectory } = await import(pathToFileURL(R.F.P.path('scripts/lib/state-root.mjs')).href);
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      writeFileSync(join(dir, 'plan.md'), BODY);
      const wf = R.F.createWorkflow(dir, 'critique');
      const inRepo = (fn) => runInCommandDirectory(dir, fn);
      // A ledger closed with a finding, but no critique attempt recorded.
      const scope = await inRepo(() => S.openCritiqueScope({ workflowPath: wf, repoRoot: dir, env: process.env }));
      await inRepo(() => S.closeCritiqueScope({ workflowPath: wf, repoRoot: dir, ledgerId: scope.ledger, generation: scope.generation, env: process.env,
        input: { findings: [{ id: 'NEW', severity: 'MAJOR', location: 'plan.md:3', text: 'the context is thin' }] } }));
      const [limit] = (await inRepo(() => S.readReviewStatus({ workflowPath: wf }))).findings.map((x) => x.id);
      const id = D.start();
      strictEqual(R.runsOf(wf).open_run.fed_by, null);
      const before = readFileSync(wf, 'utf8');
      const r = D.run('documentLimits', { TEXT_DIR: await D.texts({ 'limits.json': limitsOf(limit) }), REFINE_RUN_ID: id });
      strictEqual(r.status, 1, r.stdout);
      match(r.stderr, /^✗ refine run rr-\S+ has settled no pass and had no two batches rejected entirely: no review judges its text yet, so settle a pass first/m);
      strictEqual(/TypeError/.test(r.stderr), false, r.stderr);
      strictEqual(readFileSync(wf, 'utf8'), before, 'nothing was written');
      strictEqual(readFileSync(join(dir, 'plan.md'), 'utf8'), BODY);
    });
  });
});
