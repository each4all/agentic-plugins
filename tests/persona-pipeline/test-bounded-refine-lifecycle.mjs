// tests/persona-pipeline/test-bounded-refine-lifecycle.mjs
//
// ADR-0073 Decision 6 — the refine phase of a /<persona>:start lifecycle:
// one batch confirmation per pass, after applying and before refine-verify,
// through the bounded refine reference's blocks. Each branch and refusal runs
// once, in bash; the happy path in every shell is
// test-bounded-refine-lifecycle-e2e.mjs (large tier).

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, rejects, strictEqual } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { bounded, cls, row } from './_bounded-refine-fixture.mjs';

const commitFiles = (dir, files) => {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  execFileSync('git', ['add', ...Object.keys(files)], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'chore: files', '--no-verify'], { cwd: dir });
};
const openPass = (R, wf) => R.runsOf(wf).open_run?.open_pass ?? null;
// A state CLI call that must refuse: its standard error.
const refused = (R, ...args) => {
  try { R.F.state(...args); } catch (err) { return String(err.stderr); }
  throw new Error(`state.mjs ${args[0]} was not refused`);
};

describe('engineer: the lifecycle batch (medium)', () => {
  it('rejected rows roll back, the rest is kept, and the pass settles on a refine-verify after the rollback', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      commitFiles(dir, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
      const wf = R.F.createWorkflow(dir, 'refine', { type: 'start' });
      const D = R.drive(dir);
      const id = D.start();
      const p = D.open(id);
      const edits = { F1: 'a.txt', F2: 'b.txt' };
      const { dir: batchDir, decided } = await D.batch(p, [{ id: 'F1' }, { id: 'F2', depends_on: [] }], {
        edit: (k) => writeFileSync(join(dir, edits[k]), `${k} fixed\n`), decision: 'reject', reject: ['F2'],
      });
      match(decided.stderr, /roll them back next/);
      // A pending batch: no settle before its rollback.
      const early = D.settle(p, await D.passDir(cls([])));
      strictEqual(early.status, 1, early.stdout);
      match(early.stderr, /not accepted or rolled back yet/);
      const read = JSON.parse(R.F.state('read', '--workflow-path', wf));
      strictEqual((read.frontmatter ?? read).review_attempts ?? null, null, 'no attempt recorded');
      const rb = D.run('batchRollback', { TEXT_DIR: batchDir, PASS_ID: p, RESTORED: 'false' });
      strictEqual(rb.status, 0, rb.stderr);
      deepStrictEqual([readFileSync(join(dir, 'a.txt'), 'utf8'), readFileSync(join(dir, 'b.txt'), 'utf8')], ['F1 fixed\n', 'b\n']);
      deepStrictEqual([openPass(R, wf)?.id, openPass(R, wf)?.batch.state], [p, 'rolled-back']);
      const d = await D.passDir(cls([]));
      const s = D.settle(p, d);
      strictEqual(s.status, 0, s.stderr);
      // The entry judgment is for a run with no pass settled: it writes no note.
      const entry = D.judge(id, 'none', d);
      strictEqual(entry.status, 1, entry.stdout);
      match(entry.stderr, /a pass of it settled/);
      strictEqual(R.count(wf, `### Refine run ${id} entry`), 0);
      const dashed = D.judge('-v', 'none', d);
      strictEqual(dashed.status, 1, dashed.stdout);
      strictEqual(R.count(wf, '### Refine run -v entry'), 0);
      const j = D.judge(id, p, d);
      strictEqual(j.status, 0, j.stderr);
      strictEqual(R.runsOf(wf).last_ended?.state, 'complete');
      strictEqual(JSON.parse(R.F.state('refine-run-status', '--workflow-path', wf)).last_ended.pass_count, 1, 'the partly kept batch spent its pass once');
    });
  });

  it('a pass with revisions settles only on its batch, and CONVERGED fits the pass; nothing is recorded before', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const wf = R.F.createWorkflow(dir, 'refine', { type: 'start' });
      const D = R.drive(dir);
      const id = D.start();
      const p = D.open(id);
      const noAttempt = () => {
        const read = JSON.parse(R.F.state('read', '--workflow-path', wf));
        strictEqual((read.frontmatter ?? read).review_attempts ?? null, null, 'no attempt recorded');
      };
      // Interrupted after the pass opened, before its batch began.
      const bare = D.settle(p, await D.passDir(cls([])));
      strictEqual(bare.status, 1, bare.stdout);
      match(bare.stderr, /has no batch/);
      // A convergence named on a pass with revisions.
      const conv = D.settle(p, await D.passDir(cls([])), { CONVERGED: 'true' });
      strictEqual(conv.status, 1, conv.stdout);
      match(conv.stderr, /CONVERGED does not fit/);
      noAttempt();
      // The writer refuses it too, whatever attempt it is handed.
      match(refused(R, 'refine-run', '--workflow-path', wf, '--action', 'pass-settle', '--pass-id', p, '--attempt-id', 'ra-any'), /has revisions and no batch/);
      strictEqual(openPass(R, wf)?.id, p);
      // Once its batch is accepted, the same pass settles.
      await D.batch(p, [{ id: 'F1' }], { edit: () => writeFileSync(join(dir, 'README.md'), '# r, fixed\n') });
      const s = D.settle(p, await D.passDir(cls([])));
      strictEqual(s.status, 0, s.stderr);
    });
  });

  it('a lifecycle whose commit step began starts no run there, and each finalize refuses the other workflow', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      // A commit that stopped between two passes: the refine phase's own write
      // (§ Enter the refine phase) moves the lifecycle back first.
      const wf = R.F.createWorkflow(dir, 'refine', { type: 'start' });
      R.F.state('append', '--workflow-path', wf, '--host', 'claude', '--current-phase', 'phase-6-resolve');
      const id = D.start();
      const first = await D.pass(id, cls([row('F1', 'blocker')]), { open: { RECRITIQUE_ONLY: 'true' }, settle: { CONVERGED: 'false' } });
      strictEqual(first.judged.outcome, 'continue', JSON.stringify(first.judged));
      R.F.state('append', '--workflow-path', wf, '--host', 'claude', '--current-phase', 'phase-7-commit');
      const atCommit = D.run('start');
      strictEqual(atCommit.status, 1, atCommit.stdout);
      match(atCommit.stderr, /its commit step began/);
      strictEqual(D.run('enter', { PHASE: 'phase-7-commit' }).status, 1);
      D.good('enter', { PHASE: 'phase-6-resolve' });
      // The run resumes with its count: the same run, one pass spent.
      strictEqual(D.start(), id);
      deepStrictEqual([R.runsOf(wf).open_run.id, R.runsOf(wf).open_run.pass_count], [id, 1]);
      // A lifecycle's run: the standalone finalize, whose terminal write would
      // close the lifecycle, refuses it.
      const lifecycleRun = await D.finalize(id);
      strictEqual(lifecycleRun.status, 1, lifecycleRun.stdout);
      match(lifecycleRun.stderr, /finalize its refine phase with § Finalize in a lifecycle/);
      R.F.archive(dir, wf);
      // A standalone refine's run: the lifecycle finalize refuses it.
      R.F.createWorkflow(dir, 'refine');
      const id2 = D.start();
      const standalone = await D.lifecycleFinalize(id2);
      strictEqual(standalone.status, 1, standalone.stdout);
      match(standalone.stderr, /finalize a standalone refine with § Finalize/);
    });
  });

  it('a lifecycle whose text makes no phase write (Codex) enters the refine phase through its block; a standalone refine needs none', async () => {
    const R = await bounded('founder');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      const wf = R.F.createWorkflow(dir, 'critique', { type: 'start' });
      const before = D.run('start');
      strictEqual(before.status, 1, before.stdout);
      match(before.stderr, /§ Enter the refine phase/);
      // A single verb's resume write (a refine command run at another phase)
      // makes it a refine at phase-0-resume: still no refine phase.
      R.F.state('append', '--workflow-path', wf, '--host', 'codex', '--verb', 'refine', '--current-phase', 'phase-0-resume');
      const moved = D.run('start');
      strictEqual(moved.status, 1, moved.stdout);
      match(moved.stderr, /a single verb's resume moved it/);
      strictEqual(R.runsOf(wf).state, 'absent');
      // Only the persona's own refine phase is entered.
      const wrong = D.run('enter', { PHASE: 'phase-6-resolve' });
      strictEqual(wrong.status, 1, wrong.stdout);
      match(wrong.stderr, /not this lifecycle's refine phase/);
      // A value read as a node option is still only a value.
      const dash = D.run('enter', { PHASE: '-v' });
      strictEqual(dash.status, 1, dash.stdout);
      match(dash.stderr, /not this lifecycle's refine phase/);
      D.good('enter', { PHASE: 'phase-4-refine' });
      D.start();
      strictEqual(typeof R.runsOf(wf).open_run?.id, 'string');
      R.F.archive(dir, wf);
      const sw = R.F.createWorkflow(dir, 'refine');
      const standalone = D.run('enter', { PHASE: 'phase-4-refine' });
      strictEqual(standalone.status, 1, standalone.stdout);
      match(standalone.stderr, /not a start lifecycle/);
      // A lifecycle that ended (its terminal marker set) has no refine phase
      // to enter.
      R.F.archive(dir, sw);
      const ended = R.F.createWorkflow(dir, 'critique', { type: 'start' });
      const text = readFileSync(ended, 'utf8');
      ok(!/^terminal_marker:/m.test(text) && text.startsWith('---\n'), 'a created workflow carries no marker');
      writeFileSync(ended, text.replace(/\n---\n/, '\nterminal_marker: true\n---\n'));
      const marked = JSON.parse(R.F.state('read', '--workflow-path', ended));
      strictEqual((marked.frontmatter ?? marked).terminal_marker, true);
      const late = D.run('enter', { PHASE: 'phase-4-refine' });
      strictEqual(late.status, 1, late.stdout);
      match(late.stderr, /has ended/);
      strictEqual(R.runsOf(ended).state, 'absent');
    });
  });

  it('a follow-up hold in a lifecycle is not left to a close its commit step cannot make; the hold stays', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      const wf = R.F.createWorkflow(dir, 'refine', { type: 'start' });
      const id = D.start();
      const open = cls([row('F1', 'blocker')]);
      const recritique = { open: { RECRITIQUE_ONLY: 'true' }, settle: { CONVERGED: 'false' } };
      await D.pass(id, open, recritique);
      await D.pass(id, open, recritique);
      const gate = R.capOf(wf).gate.id;
      let r = D.run('clear', { TEXT_DIR: await D.texts({ 'resolution.txt': 'Stop here.', 'follow-up.txt': 'Ask the platform team.' }), REFINE_RUN_ID: id, GATE_ID: gate, EXIT: 'c', ROUTE: 'follow-up' });
      strictEqual(r.status, 0, r.stderr);
      const fm = () => { const w = JSON.parse(R.F.state('read', '--workflow-path', wf)); return w.frontmatter ?? w; };
      match(fm().next_action, /refine-hold --to critique\|commit\)/, 'the hold offers no close in a lifecycle');
      strictEqual((r = await D.lifecycleFinalize(id)).status, 0, r.stderr);
      r = D.run('hold', { TEXT_DIR: await D.texts({ 'note.txt': 'Drop it.' }), REFINE_RUN_ID: id, GATE_ID: gate, HOLD_TO: 'close' });
      strictEqual(r.status, 1, r.stdout);
      match(r.stderr, /closes only through its commit step/);
      strictEqual(R.capOf(wf).hold !== null, true);
      // The writer refuses it as well, and the hold is not spent.
      const note = join(await D.texts({ 'note.txt': 'Drop it.' }), 'note.txt');
      match(refused(R, 'refine-hold', '--workflow-path', wf, '--run-id', id, '--gate-id', gate, '--to', 'close', '--note-file', note), /closes only through its commit step/);
      strictEqual(R.capOf(wf).hold.consumed, null);
      // Every refusal that names the way on names the same destinations.
      match(refused(R, 'refine-run', '--workflow-path', wf, '--action', 'start'), /refine-hold --to critique\|commit\);/);
    });
  });

  it('a reject file that reads as no row is refused, and the batch stays undecided', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      commitFiles(dir, { 'a.txt': 'a\n' });
      const wf = R.F.createWorkflow(dir, 'refine', { type: 'start' });
      const D = R.drive(dir);
      const id = D.start();
      const p = D.open(id);
      D.good('batchBegin', { PASS_ID: p, BASELINE: 'git' });
      const d = await D.texts({ 'row.json': { id: 'F1' }, 'table.txt': '| F1 | MAJOR | fix |' });
      writeFileSync(join(dir, 'a.txt'), 'changed\n');
      D.good('batchRow', { TEXT_DIR: d, PASS_ID: p });
      D.good('batchPresent', { TEXT_DIR: d, PASS_ID: p });
      // CONTINUED accepts only for the session that holds the phase's claim,
      // and never rejects (ADR-0074 Decision 3; W1b): none is held here.
      for (const [decision, why] of [['accept', /no claim of a continued refine phase is held/], ['abandon', /goes with accept only|goes with a decide that accepts the whole batch/]]) {
        const c = D.run('batchDecide', { TEXT_DIR: d, PASS_ID: p, DECISION: decision, CONTINUED: 'yes' });
        strictEqual(c.status, 1, c.stdout);
        match(c.stderr, why);
      }
      strictEqual(openPass(R, wf).batch.state, 'presented');
      writeFileSync(join(d, 'reject.txt'), '\uFEFF\n');
      const r = D.run('batchDecide', { TEXT_DIR: d, PASS_ID: p, DECISION: 'reject', CONTINUED: '' });
      strictEqual(r.status, 1, r.stdout);
      match(r.stderr, /names no row/);
      strictEqual(openPass(R, wf).batch.state, 'presented');
    });
  });

  it('a continued batch is accepted by its own write alone: this session\'s claim of the phase, no owner gate, the whole batch', async () => {
    const R = await bounded('engineer');
    const S = await import(pathToFileURL(R.F.P.path('scripts/state.mjs')).href);
    await R.F.withRepo(async (dir) => {
      commitFiles(dir, { 'a.txt': 'a\n' });
      const wf = R.F.createWorkflow(dir, 'refine', { type: 'start' });
      R.F.state('append', '--workflow-path', wf, '--host', 'claude', '--current-phase', 'phase-6-resolve');
      const read = () => S.parseWorkflowFile(readFileSync(wf, 'utf8'));
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_')));
      const me = (session) => ({ host: 'claude', session, pid: 4242, fingerprint: { kind: 'linux_proc_starttime', starttime: '100', command: 'claude', clock: null } });
      const seams = (session) => ({ executorOf: async () => ({ ok: true, executor: me(session) }) });
      const D = R.drive(dir);
      const id = D.start();
      const before = read();
      const took = await S.continueClaim({
        op: 'take', workflowPath: wf, repoRoot: dir, transition: 'phase:phase-6-resolve', expectRevision: before.frontmatter.revision, expectDigest: S.publicationDigest(before.frontmatter, before.body),
        env, resolveLevel: async () => ({ level: 'local', reason: null, detail: null, stepBudget: 3 }), livenessOf: async () => 'live', ...seams('sess-me'),
      });
      ok(took.claim, JSON.stringify(took));
      const p = D.open(id);
      D.good('batchBegin', { PASS_ID: p, BASELINE: 'git' });
      const d = await D.texts({ 'row.json': { id: 'F1' }, 'table.txt': '| F1 | MAJOR | fix |' });
      writeFileSync(join(dir, 'a.txt'), 'changed\n');
      D.good('batchRow', { TEXT_DIR: d, PASS_ID: p });
      D.good('batchPresent', { TEXT_DIR: d, PASS_ID: p });
      const decide = (session = 'sess-me', over = {}) => S.writeRefineBatch({ workflowPath: wf, repoRoot: dir, host: 'claude', action: 'decide', passId: p, continued: true, env, ...seams(session), ...over });
      await rejects(decide('sess-me', { reject: ['F1'] }), /rejecting or abandoning rows is the owner's/);
      await rejects(decide('sess-other'), /this session holds no claim of the refine phase/);
      // A gate raised after the table was shown is the owner's.
      const presented = readFileSync(wf, 'utf8');
      writeFileSync(wf, presented.replace('\n---\n', '\nawaiting_owner_gate: scope-routing\nawaiting_owner_since: "2026-12-21T10:00:00Z"\nawaiting_owner_pointer: "docs/scope.md#open"\n---\n'));
      await rejects(decide(), /the owner gate scope-routing is pending: the batch is the owner's/);
      writeFileSync(wf, presented);
      strictEqual(openPass(R, wf).batch.state, 'presented');
      await decide();
      strictEqual(openPass(R, wf).batch.state, 'accepted');
    });
  });

  it('two batches rejected entirely spend no pass and end the loop on the cap gate; the finalize records the stop and closes nothing', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      commitFiles(dir, { 'a.txt': 'a\n' });
      const wf = R.F.createWorkflow(dir, 'refine', { type: 'start' });
      const D = R.drive(dir);
      const id = D.start();
      const edit = () => writeFileSync(join(dir, 'a.txt'), 'changed\n');
      // An abandon: every row rejected, the pass rolled back, no pass spent.
      const p1 = D.open(id);
      const b1 = await D.batch(p1, [{ id: 'F1' }], { edit, decision: 'abandon' });
      strictEqual(D.run('batchRollback', { TEXT_DIR: b1.dir, PASS_ID: p1, RESTORED: 'false' }).status, 0);
      strictEqual(readFileSync(join(dir, 'a.txt'), 'utf8'), 'a\n');
      let runs = R.runsOf(wf).open_run;
      deepStrictEqual([runs.open_pass, runs.rejected_batches, runs.pass_count, runs.last_pass], [null, 1, 0, null]);
      // The second, every row named: the record opens no further pass.
      const p2 = D.open(id);
      const b2 = await D.batch(p2, [{ id: 'F1' }], { edit, decision: 'reject', reject: ['F1'] });
      // Judged before the rollback: refused, with no entry note kept.
      const early = D.judge(id, 'none', await D.passDir(cls([row('F1', 'blocker')])));
      strictEqual(early.status, 1, early.stdout);
      match(early.stderr, /a pass of it is open/);
      strictEqual(R.count(wf, `### Refine run ${id} entry`), 0);
      strictEqual(D.run('batchRollback', { TEXT_DIR: b2.dir, PASS_ID: p2, RESTORED: 'false' }).status, 0);
      runs = R.runsOf(wf).open_run;
      strictEqual(runs.rejected_batches, 2);
      strictEqual(D.run('open', { REFINE_RUN_ID: id, RECRITIQUE_ONLY: 'false' }).status, 1);
      const d = await D.passDir(cls([row('F1', 'blocker')]));
      const j = D.judge(id, 'none', d);
      strictEqual(j.status, 0, j.stderr);
      const cap = R.capOf(wf);
      deepStrictEqual([cap.gate?.kind, cap.gate?.reason], ['refine-cap', 'batches-rejected']);
      const before = await R.fm(wf);
      const fin = await D.lifecycleFinalize(id);
      strictEqual(fin.status, 0, fin.stderr);
      match(fin.stdout, new RegExp(`^ENDED=stopped ${id} at gate `, 'm'));
      const after = await R.fm(wf);
      deepStrictEqual([after.terminal_marker === true, after.current_phase, after.awaiting_owner_gate], [false, before.current_phase, 'refine-cap']);
      strictEqual(R.count(wf, `### Refine run ${id} at gate `), 1);
      // Again: one note per stop.
      strictEqual((await D.lifecycleFinalize(id)).status, 0);
      strictEqual(R.count(wf, `### Refine run ${id} at gate `), 1);
    });
  });

  it('a re-critique-only pass has no batch, and a pass open with no gate is not finalized', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const wf = R.F.createWorkflow(dir, 'refine', { type: 'start' });
      const D = R.drive(dir);
      const id = D.start();
      const p = D.open(id, { RECRITIQUE_ONLY: 'true' });
      const begun = D.run('batchBegin', { PASS_ID: p, BASELINE: 'git' });
      strictEqual(begun.status, 1, begun.stdout);
      match(begun.stderr, /re-critique-only/);
      strictEqual(openPass(R, wf).batch ?? null, null);
      const fin = await D.lifecycleFinalize(id);
      strictEqual(fin.status, 1, fin.stdout);
      strictEqual(R.count(wf, '### Refine run '), 0);
    });
  });
});

describe('founder: the lifecycle batch on an agent copy (medium)', () => {
  it('the rollback waits for the restore the agent reports', async () => {
    const R = await bounded('founder');
    await R.F.withRepo(async (dir) => {
      const wf = R.F.createWorkflow(dir, 'refine', { type: 'start' });
      const D = R.drive(dir);
      const id = D.start();
      const p = D.open(id);
      const b = await D.batch(p, [{ id: 'F1' }, { id: 'F2', depends_on: ['F1'] }], { baseline: 'agent-copy', decision: 'reject', reject: ['F1'] });
      // F2 depends on F1: rejected with it, so the batch is rejected entirely.
      deepStrictEqual(openPass(R, wf).batch.decision.rejected, ['F1', 'F2']);
      const refused = D.run('batchRollback', { TEXT_DIR: b.dir, PASS_ID: p, RESTORED: 'false' });
      strictEqual(refused.status, 1, refused.stdout);
      match(refused.stderr, /restore the rejected rows/);
      writeFileSync(join(b.dir, 'kept.txt'), '');
      const done = D.run('batchRollback', { TEXT_DIR: b.dir, PASS_ID: p, RESTORED: 'true' });
      strictEqual(done.status, 0, done.stderr);
      const run = R.runsOf(wf).open_run;
      deepStrictEqual([run.open_pass, run.rejected_batches, run.pass_count, run.last_pass], [null, 1, 0, null]);
    });
  });
});
