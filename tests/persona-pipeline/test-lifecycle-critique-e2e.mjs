// tests/persona-pipeline/test-lifecycle-critique-e2e.mjs
//
// ADR-0073 Decision 6 (amendment of 2026-12-20, S12) — the happy path of a
// /<persona>:start lifecycle's critique phase recorded in the review ledger,
// end to end through the lifecycle critique reference's blocks, in every
// shell the runbook may run in (bash, and zsh when installed): a founder
// document's critique entered, scoped, reviewed by a stub companion's run,
// closed, reconciled, settled and noted, then the refine phase reading the
// ledger's carry and closing with a known limit (exit (b) after a settled
// pass). Large tier: one run per shell. The branches and refusals run once, in
// bash, in test-lifecycle-critique.mjs.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, strictEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { cls, row } from './_bounded-refine-fixture.mjs';
import { lifecycleCritique } from './_lifecycle-critique-fixture.mjs';

const SHELLS = ['bash', 'zsh'].filter((sh) => spawnSync(sh, ['-c', 'true']).status === 0);

describe('founder: a lifecycle critique recorded, then its refine phase closing on a known limit (large)', () => {
  for (const shell of SHELLS) {
    it(`${shell}: one marker, one close, the attempt settled, the carry read, exit (b)`, async () => {
      const L = await lifecycleCritique('founder');
      const companions = await L.F.stubCompanions();
      try {
        await L.F.withRepo(async (dir) => {
          // The lifecycle at its compose phase, its draft saved in the checkout.
          L.draft(dir);
          const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
          const C = L.driveCritique(dir, { shell });
          strictEqual(C.stage(), 'enter');
          C.good('enter');
          deepStrictEqual([(await L.R.fm(wf)).verb, (await L.R.fm(wf)).current_phase], ['critique', 'phase-3-critique']);
          strictEqual(C.stage(), 'scope');
          const scoped = C.scope();
          deepStrictEqual([scoped.recorded, scoped.mode], [true, 'full'], JSON.stringify(scoped));
          strictEqual(C.stage(), 'review');
          // The review's peer: the stub companion's run, launched by the
          // reference's dispatch block, run on Claude (the stub is codex).
          const runDir = await C.D.texts({ 'prompt.xml': '<task>fixture</task>', 'subject.json': { shown: ['plan.md'], covered: ['plan.md'] } });
          let r = C.run('dispatch', { TEXT_DIR: runDir, HOST: 'claude' }, { AGENTIC_COMPANIONS_ROOT: companions });
          strictEqual(r.status, 0, r.stderr);
          const runId = JSON.parse(readFileSync(join(runDir, 'prompt.xml.run.json'), 'utf8')).run_id;
          match(runId, /^review-/);
          r = await C.close(scoped, [
            { id: 'NEW', severity: 'MAJOR', location: 'plan.md:3', text: 'the context is thin' },
            { id: 'NEW', severity: 'MAJOR', location: 'plan.md:5', text: 'the decision is vague' },
          ]);
          strictEqual(r.status, 0, r.stderr);
          strictEqual(C.stage(), 'reconcile');
          r = await C.finish(scoped, { DISPATCH_DIR: runDir, DISPATCH_TEXT_DIR: runDir, VERDICT: 'concerns', NO_RUN_REASON: '' });
          strictEqual(r.status, 0, r.stderr);
          strictEqual(existsSync(runDir), false, 'the dispatch directory is released');
          strictEqual(C.stage(), 'closed');
          const fm = await L.R.fm(wf);
          deepStrictEqual([L.markers(wf), L.R.count(wf, '### Lifecycle critique closed'), fm.verb, fm.current_phase, fm.terminal_marker === true],
            [1, 1, 'critique', 'phase-3-critique', false]);
          // The review's attempt, settled once, before the note.
          deepStrictEqual([(fm.ensemble_results ?? []).map((e) => [e.run_id, e.verdict, e.ensemble_type]), (fm.pending_ensemble ?? []).length],
            [[[runId, 'concerns', 'review']], 0]);
          // The refine phase, entered and reading the ledger's carry.
          const D = C.D;
          D.good('enter', { PHASE: 'phase-4-refine' });
          match(D.good('position').stdout, /^MODE=lifecycle$/m);
          const [limit, blocker] = JSON.parse(L.F.state('review-status', '--workflow-path', wf)).findings.map((x) => x.id);
          await new Promise((done) => { setTimeout(done, 1100); });
          const id = D.start();
          const doc = (rows) => cls(rows.map((x) => ({ ...x, path: 'plan.md' })), { deliverable: 'document' });
          // Pass 1 fixes the blocker, its batch confirmed once.
          const p1 = D.open(id);
          await D.batch(p1, [{ id: blocker }], { edit: () => writeFileSync(join(dir, 'plan.md'), '# Plan\n\nContext paragraph.\n\nDecision paragraph, decided.\n') });
          D.good('targets', { TEXT_DIR: await D.texts({ 'targets.txt': blocker }) });
          let d = await D.passDir(doc([row(limit, 'deferrable')]));
          strictEqual((r = D.settle(p1, d)).status, 0, r.stderr);
          strictEqual((r = D.judge(id, p1, d)).status, 0, r.stderr);
          // Pass 2 tightens the same passage: the deferrable finding is left.
          const p2 = D.open(id);
          await D.batch(p2, [{ id: blocker }], { edit: () => writeFileSync(join(dir, 'plan.md'), '# Plan\n\nContext paragraph.\n\nDecision paragraph, decided now.\n') });
          D.good('targets', { TEXT_DIR: await D.texts({ 'targets.txt': blocker }) });
          // Its refine-verify ran on the peer: the evidence exit (b) reads.
          const verifyDir = await L.F.dispatched(L.F.launch(dir, wf, 'refine', 'refine-verify', 'refine-verify-lc-2', companions));
          d = await D.passDir(doc([row(limit, 'deferrable')]));
          strictEqual((r = D.settle(p2, d, { DISPATCH_DIR: verifyDir, DISPATCH_TEXT_DIR: verifyDir, VERDICT: 'concerns', NO_RUN_REASON: '' })).status, 0, r.stderr);
          strictEqual((r = D.judge(id, p2, d)).status, 0, r.stderr);
          const gate = L.R.capOf(wf).gate;
          deepStrictEqual([gate.reason, gate.exits], ['budget', ['a', 'b', 'c']]);
          const limits = { path: 'plan.md', limits: [{ finding: limit, statement: 'The context stays thin.', why: 'It changes no verdict.', revisit: 'At the next plan.' }] };
          D.good('documentLimits', { TEXT_DIR: await D.texts({ 'limits.json': limits }), REFINE_RUN_ID: id });
          match(readFileSync(join(dir, 'plan.md'), 'utf8'), /The context stays thin\./);
          r = D.run('clear', { TEXT_DIR: await D.texts({ 'resolution.txt': 'Close with the limit.' }), REFINE_RUN_ID: id, GATE_ID: gate.id, EXIT: 'b' });
          strictEqual(r.status, 0, r.stderr + r.stdout);
          deepStrictEqual([L.R.capOf(wf).gate, L.R.runsOf(wf).last_ended.state], [null, 'complete']);
          strictEqual((r = await D.lifecycleFinalize(id)).status, 0, r.stderr);
          const after = await L.R.fm(wf);
          // The lifecycle's own terminal write comes later; one critique only.
          deepStrictEqual([after.terminal_marker === true, L.markers(wf)], [false, 1]);
        });
      } finally { await rm(companions, { recursive: true, force: true }); }
    });
  }
});
