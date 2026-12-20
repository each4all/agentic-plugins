// tests/persona-pipeline/test-bounded-refine-documents.mjs
//
// The recorded passes of a standalone refine (ADR-0073 Decisions 1 to 5), as
// the generated reference gives them to both hosts
// (core/skills/_shared/references/bounded-refine.md): its blocks run as written,
// in bash, against temporary repositories with the persona's real scripts.
// Each main path and refusal named below runs in one persona that has it; the
// writers' own branches are their suites' (test-refine-cap.mjs, test-refine-runs*.mjs).
// Here: a document's limits and evidence, and the designer's convergence.

import { describe, it } from 'node:test';
import { strictEqual, deepStrictEqual, match, ok } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { bounded, cls, row } from './_bounded-refine-fixture.mjs';

describe('founder: the recorded refine of a document (medium)', () => {
  it('exit (b): the limit is proposed, written and deferred in one block that can run again, and only then the gate clears', async () => {
    const R = await bounded('founder');
    const companions = await R.F.stubCompanions();
    const S = await import(pathToFileURL(R.F.STATE).href);
    const { runInCommandDirectory } = await import(pathToFileURL(R.F.P.path('scripts/lib/state-root.mjs')).href);
    try {
      await R.F.withRepo(async (dir) => {
        const D = R.drive(dir);
        writeFileSync(join(dir, 'plan.md'), '# Plan\n\nContext paragraph.\n\nDecision paragraph.\n');
        const wf = R.F.createWorkflow(dir, 'critique');
        const inRepo = (fn) => runInCommandDirectory(dir, fn);
        const scope = await inRepo(() => S.openCritiqueScope({ workflowPath: wf, repoRoot: dir, env: process.env }));
        strictEqual(scope.recorded, true, JSON.stringify(scope));
        await inRepo(() => S.closeCritiqueScope({ workflowPath: wf, repoRoot: dir, ledgerId: scope.ledger, generation: scope.generation, env: process.env,
          input: { findings: [{ id: 'NEW', severity: 'MAJOR', location: 'plan.md:3', text: 'the context is thin' }, { id: 'NEW', severity: 'MAJOR', location: 'plan.md:5', text: 'the decision is vague' }] } }));
        const [limit, blocker] = (await inRepo(() => S.readReviewStatus({ workflowPath: wf }))).findings.map((x) => x.id);
        // The refine run starts a second later than its critique closed.
        await new Promise((done) => { setTimeout(done, 1100); });
        const id = D.start();
        const doc = (rows) => cls(rows.map((x) => ({ ...x, path: 'plan.md' })), { deliverable: 'document' });
        const open = doc([row(limit, 'deferrable'), row(blocker, 'blocker')]);
        const only = doc([row(limit, 'deferrable')]);
        let r;
        for (const [n, classification] of [['a', open], ['b', only]]) {
          const p = D.open(id);
          writeFileSync(join(dir, 'plan.md'), `# Plan\n\nContext paragraph.\n\nDecision paragraph ${n}.\n`);
          r = D.good('targets', { TEXT_DIR: await D.texts({ 'targets.txt': blocker }) });
          match(r.stdout, /"recorded": true/);
          const runDir = await R.F.dispatched(R.F.launch(dir, wf, 'refine', 'refine-verify', `refine-verify-${n}`, companions));
          const d = await D.passDir(classification);
          r = D.settle(p, d, { DISPATCH_DIR: runDir, DISPATCH_TEXT_DIR: runDir, VERDICT: 'concerns', NO_RUN_REASON: '' });
          strictEqual(r.status, 0, r.stderr);
          strictEqual((r = D.judge(id, p, d)).status, 0, r.stderr);
        }
        const gate = R.capOf(wf).gate;
        deepStrictEqual([gate.reason, gate.exits], ['budget', ['a', 'b', 'c']]);
        const clearB = async () => D.run('clear', { TEXT_DIR: await D.texts({ 'resolution.txt': 'Close with the limit.' }), REFINE_RUN_ID: id, GATE_ID: gate.id, EXIT: 'b' });
        // Not proved: the gate stays.
        r = await clearB();
        strictEqual(r.status, 1);
        match(r.stderr, /not proved yet/);
        strictEqual(R.capOf(wf).gate.id, gate.id);
        const limits = { path: 'plan.md', limits: [{ finding: limit, statement: 'The context stays thin.', why: 'It changes no verdict.', revisit: 'At the next plan.' }] };
        // Evidence the clear would refuse (here the last pass's attempt with
        // no reviewed tree) gets no proposal: nothing is written on it.
        strictEqual(R.runsOf(wf).open_run.evidence_problem, null);
        const saved = readFileSync(wf, 'utf8');
        const passAttempt = R.runsOf(wf).open_run.last_pass.attempt.id;
        writeFileSync(wf, saved.split('\n').map((l) => {
          if (!l.startsWith('review_attempts: ')) return l;
          const doc = JSON.parse(JSON.parse(l.slice('review_attempts: '.length)));
          doc.attempts = doc.attempts.map((x) => (x.id === passAttempt ? { ...x, tree: null, tree_reason: 'not-isolated' } : x));
          return `review_attempts: ${JSON.stringify(JSON.stringify(doc))}`;
        }).join('\n'));
        r = D.run('documentLimits', { TEXT_DIR: await D.texts({ 'limits.json': limits }), REFINE_RUN_ID: id });
        strictEqual(r.status, 1, r.stdout);
        match(r.stderr, /^✗ the evidence of refine run rr-\S+ \(pass 2, \S+\) reads evidence-no-tree:not-isolated: the clear would refuse it/m);
        strictEqual(readFileSync(join(dir, 'plan.md'), 'utf8').includes('The context stays thin.'), false);
        writeFileSync(wf, saved);
        for (let n = 0; n < 2; n++) {
          r = D.run('documentLimits', { TEXT_DIR: await D.texts({ 'limits.json': limits }), REFINE_RUN_ID: id });
          strictEqual(r.status, 0, r.stderr);
        }
        const written = readFileSync(join(dir, 'plan.md'), 'utf8');
        strictEqual(written.split('The context stays thin.').length - 1, 1, written);
        // A finding no critique judged is refused, with the way back.
        r = D.run('documentLimits', { TEXT_DIR: await D.texts({ 'limits.json': { ...limits, limits: [{ ...limits.limits[0], finding: 'G9-F9' }] } }), REFINE_RUN_ID: id });
        strictEqual(r.status, 1);
        match(r.stderr, /hold is left to critique/);
        strictEqual((r = await clearB()).status, 0, r.stderr);
        deepStrictEqual([R.capOf(wf).gate, R.runsOf(wf).last_ended.state], [null, 'complete']);
        strictEqual((r = await D.finalize(id, { NEXT_STEP_KIND: 'done', NEXT_STEP_VERB: '' })).status, 0, r.stderr);
        deepStrictEqual([(await R.fm(wf)).terminal_marker, (await R.fm(wf)).next_step_kind], [true, 'done']);
      });
    } finally { await rm(companions, { recursive: true, force: true }); }
  });
});

const acceptedEntry = (cap) => ({
  'path.txt': 'plan.md',
  'request.json': { upsert: [{ key: 'finding:F1', accepted: true, severity: 'MAJOR', statement: 'F1: The plan stays thin.', effect: 'The forecast is a range.', gate: 'recurring-finding', decision: cap.resolved.at(-1).resolved_at, revisit: 'At the next plan.' }] },
});

describe('engineer: a document limit and the commit (medium)', () => {
  it('the block that writes the document lists it for the commit', async () => {
    const R = await bounded('engineer');
    // Both blocks that write a document, the proposed limits' among them.
    const writers = ['documentLimits', 'accepted'].map((n) => R.named(n));
    for (const b of writers) ok(b.indexOf('record-refine-file ') > b.indexOf('known-limits-write '), b);
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      writeFileSync(join(dir, 'plan.md'), '# Plan\n');
      const wf = R.F.createWorkflow(dir, 'refine');
      const id = D.start();
      await D.pass(id, cls([row('F1', 'blocker', { protected: 'recurring', changes_verdict: false, path: 'plan.md' })], { deliverable: 'document' }));
      D.good('recurring', { TEXT_DIR: await D.texts({ 'resolution.txt': 'Keep it.' }), REFINE_RUN_ID: id, GATE_ID: R.capOf(wf).gate.id, ANSWER: 'defer' });
      D.good('accepted', { TEXT_DIR: await D.texts(acceptedEntry(R.capOf(wf))) });
      deepStrictEqual((await R.fm(wf)).commit_manifest.map((m) => m.path), ['plan.md']);
    });
  });
});

describe('founder: a deferral the last review cannot prove (medium)', () => {
  it('blocks the completion, and the next pass opens on it', async () => {
    const R = await bounded('founder');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      writeFileSync(join(dir, 'plan.md'), '# Plan\n');
      const wf = R.F.createWorkflow(dir, 'refine');
      const id = D.start();
      const recurs = cls([row('F1', 'blocker', { protected: 'recurring', changes_verdict: false, path: 'plan.md' })], { deliverable: 'document' });
      const one = await D.pass(id, recurs);
      strictEqual(one.judged.outcome, 'gate');
      D.good('recurring', { TEXT_DIR: await D.texts({ 'resolution.txt': 'Keep it.' }), REFINE_RUN_ID: id, GATE_ID: R.capOf(wf).gate.id, ANSWER: 'defer' });
      D.good('accepted', { TEXT_DIR: await D.texts(acceptedEntry(R.capOf(wf))) });
      match(readFileSync(join(dir, 'plan.md'), 'utf8'), /The plan stays thin\./);
      const r = D.judge(id, one.id, await D.texts({ 'classification.json': recurs }));
      strictEqual(r.status, 0, r.stderr);
      strictEqual(JSON.parse(r.stdout.split('\n')[0]).outcome, 'complete-blocked', r.stdout);
      // Its review ran no peer: no writing proves it, a re-critique may.
      match(r.stdout, /evidence-local-only/);
      D.open(id, { RECRITIQUE_ONLY: 'true' });
    });
  });
});

describe('designer: the recorded refine converges from the record (medium)', () => {
  it('the same clean classification does not complete a run whose re-critique did not converge', async () => {
    const R = await bounded('designer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      R.F.createWorkflow(dir, 'refine');
      const id = D.start();
      const { judged } = await D.pass(id, cls([], { deliverable: 'document', accessibility_gate: 'PASS' }), { open: { RECRITIQUE_ONLY: 'true' }, settle: { CONVERGED: 'false' } });
      strictEqual(judged.outcome, 'continue');
    });
  });

  it('a post-code limit is proved by the handoff that names it, at exit (b)', async () => {
    const R = await bounded('designer');
    const companions = await R.F.stubCompanions();
    try {
      await R.F.withRepo(async (dir) => {
        const D = R.drive(dir);
        const wf = R.F.createWorkflow(dir, 'refine');
        const id = D.start();
        const open = cls([row('F2', 'deferrable')], { deliverable: 'designer-post-code', accessibility_gate: 'PASS' });
        for (const n of ['a', 'b']) {
          const p = D.open(id);
          const runDir = await R.F.dispatched(R.F.launch(dir, wf, 'refine', 'refine-verify', `refine-verify-${n}`, companions));
          const d = await D.passDir(open);
          strictEqual(D.settle(p, d, { DISPATCH_DIR: runDir, DISPATCH_TEXT_DIR: runDir, VERDICT: 'concerns', NO_RUN_REASON: '' }).status, 0);
          strictEqual(D.judge(id, p, d).status, 0);
        }
        const clear = async (files) => D.run('clear', { TEXT_DIR: await D.texts({ 'resolution.txt': 'Close.', ...files }), REFINE_RUN_ID: id, GATE_ID: R.capOf(wf).gate.id, EXIT: 'b' });
        strictEqual((await clear({})).status, 1);
        const r = await clear({ 'handoff.txt': '### Known limits (deferred)\n\n- F2 (MAJOR): the empty state shows no next step. Open until the list ships.' });
        strictEqual(r.status, 0, r.stderr);
        strictEqual(R.runsOf(wf).last_ended.state, 'complete');
      });
    } finally { await rm(companions, { recursive: true, force: true }); }
  });

  it('a re-critique-only pass states whether it converged, and a converged one completes the run', async () => {
    const R = await bounded('designer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      const wf = R.F.createWorkflow(dir, 'refine');
      const id = D.start();
      const clean = cls([], { deliverable: 'document', accessibility_gate: 'PASS' });
      const p = D.open(id, { RECRITIQUE_ONLY: 'true' });
      const d = await D.passDir(clean);
      const before = readFileSync(wf, 'utf8');
      let r = D.settle(p, d);
      strictEqual(r.status, 1, 'a re-critique-only pass names its convergence');
      match(r.stderr, /CONVERGED does not fit/);
      strictEqual(readFileSync(wf, 'utf8'), before, 'the refusal recorded nothing');
      // Refused before any write: the settle from another directory records the first attempt.
      const d2 = await D.passDir(clean);
      r = D.settle(p, d2, { CONVERGED: 'true' });
      strictEqual(r.status, 0, r.stderr);
      match(D.good('position').stdout, /^refine_attempts=\S+$/m);
      r = D.judge(id, p, d);
      strictEqual(r.status, 0, r.stderr);
      strictEqual(JSON.parse(r.stdout.split('\n')[0]).outcome, 'complete', r.stdout);
      strictEqual((r = await D.finalize(id, { NEXT_STEP_KIND: 'done', NEXT_STEP_VERB: '' })).status, 0, r.stderr);
      strictEqual((await R.fm(wf)).terminal_marker, true);
    });
  });
});
