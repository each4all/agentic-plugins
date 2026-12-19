// ADR-0073 Decision 6 and Decision 7, items 2 and 3 (implementation note of
// 2026-12-11): a refine pass's pending batch. Its baseline is taken before
// the first edit, each row is recorded as it is applied, the owner's row
// decisions are recorded with the count of batches rejected entirely in one
// write before any rollback, and the rollback takes each rejected row (and the
// rows depending on it) out by a three-way merge, refusing with nothing
// written where an edit's owner cannot be proved. The rules are held in
// process through the pure module, the rollback through the function the CLI
// calls (writeRefineBatch) on a real checkout, and one CLI call per persona
// covers the dispatcher's own branches.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, rejects, strictEqual, throws } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { personaInfo, personasFor } from './_personas.mjs';

const T0 = '2026-12-11T10:00:00Z';
const RUN = 'rr-20261211T100000Z-abcdef';
const P1 = `${RUN}.p1`;
const at = (min) => `2026-12-11T10:${String(min).padStart(2, '0')}:00Z`;
const fixedRandom = (hex) => () => Buffer.from(hex, 'hex');
const TREE = (n) => String(n).repeat(40).slice(0, 40);
const HEAD = 'c'.repeat(40);
const GIT_BASE = { kind: 'git', head: HEAD, tree: TREE(0) };
const verify = (id, registered) => ({ id, phase: 'refine', type: 'refine-verify', state: 'closed', outcome: 'concerns', run_id: id, tree_reason: 'not-isolated', registered_at: registered });
const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_')));
const AUTOPILOT_ENV = () => ({ ...noEnv(), AGENTIC_AUTOPILOT: 'autopilot-20261211T100000Z-abcdef' });

const personas = personasFor('scripts/lib/refine-runs.mjs');
deepStrictEqual(personasFor('scripts/lib/refine-rollback.mjs'), personas);

for (const persona of personas) {
  const P = personaInfo(persona);
  const R = await import(pathToFileURL(P.path('scripts/lib/refine-runs.mjs')).href);
  const raise = (fn, code) => throws(fn, (err) => err instanceof R.RefineRunError && err.code === code);
  // An open run with pass 1 open.
  const opened = () => R.openPass(R.startRun(undefined, { now: T0, random: fixedRandom('abcdef') }).raw, { runId: RUN, now: at(1) }).raw;
  // Pass 1's batch with rows `ids` (each a row on the one before it when
  // `chain`), shown with a table; git trees numbered from 1.
  function shown(ids = ['F1', 'F2', 'F3'], { deps = {}, base = GIT_BASE } = {}) {
    let raw = R.beginBatch(opened(), { passId: P1, now: at(2), baseline: base }).raw;
    ids.forEach((id, i) => {
      raw = R.recordRow(raw, { passId: P1, now: at(3 + i), rowId: id, dependsOn: deps[id] ?? [], ...(base.kind === 'git' ? { tree: TREE(i + 1) } : {}) }).raw;
    });
    return R.presentBatch(raw, { passId: P1, now: at(20), table: '| row | fix |', ...(base.kind === 'git' ? { afterTree: TREE(9) } : {}) }).raw;
  }
  const doc = (raw) => JSON.parse(raw);

  describe(`${persona}: the pending batch, in process`, () => {
    it('a batch is begun, applied row by row and shown; its pass settles only once it is accepted', () => {
      const raw = shown();
      const view = R.projectRefineRuns(raw).open_run.open_pass.batch;
      strictEqual(view.id, `${P1}.b`);
      strictEqual(view.state, 'presented');
      strictEqual(view.next, 'decide');
      strictEqual(view.table, '| row | fix |');
      deepStrictEqual(view.rows.map((r) => r.id), ['F1', 'F2', 'F3']);
      // The pass is still the open one: a resume opens nothing new.
      strictEqual(R.openPass(raw, { runId: RUN, now: at(21) }).changed, false);
      raise(() => R.settlePass(raw, { passId: P1, attemptId: 'v1', attempt: verify('v1', at(22)), now: at(23) }), 'batch-pending');
      const accepted = R.decideBatch(raw, { passId: P1, now: at(21) });
      strictEqual(accepted.batch.state, 'accepted');
      strictEqual(accepted.run.rejected_batches, 0);
      const settled = R.settlePass(accepted.raw, { passId: P1, attemptId: 'v1', attempt: verify('v1', at(22)), now: at(23) });
      strictEqual(settled.counted, true);
      strictEqual(settled.run.pass_count, 1);
    });

    it('a rejected row takes the rows depending on it, and the rollback undoes them latest first', () => {
      const raw = shown(['F1', 'F2', 'F3', 'F4'], { deps: { F2: ['F1'], F3: ['F2'] } });
      const decided = R.decideBatch(raw, { passId: P1, now: at(21), reject: ['F1'] });
      deepStrictEqual(decided.batch.decision.requested, ['F1']);
      deepStrictEqual(decided.batch.decision.rejected, ['F1', 'F2', 'F3']);
      strictEqual(decided.batch.decision.all, false);
      strictEqual(decided.run.rejected_batches, 0);
      const batch = doc(decided.raw).runs[0].passes[0].batch;
      deepStrictEqual(R.rollbackSteps(batch), [
        { rows: ['F3'], from: TREE(3), to: TREE(2) },
        { rows: ['F2'], from: TREE(2), to: TREE(1) },
        { rows: ['F1'], from: TREE(1), to: TREE(0) },
      ]);
      raise(() => R.settlePass(decided.raw, { passId: P1, attemptId: 'v1', attempt: verify('v1', at(22)), now: at(23) }), 'batch-pending');
      const done = R.finishRollback(decided.raw, { passId: P1, now: at(22), reverted: ['a.md'] });
      strictEqual(done.batch.state, 'rolled-back');
      // Partly kept: the pass stays open for its refine-verify, and settles.
      strictEqual(done.run.open_pass.id, P1);
      const settled = R.settlePass(done.raw, { passId: P1, attemptId: 'v1', attempt: verify('v1', at(23)), now: at(24) });
      strictEqual(settled.counted, true);
      // A rollback run again once its pass settled answers from the record.
      const again = R.finishRollback(settled.raw, { passId: P1, now: at(25) });
      strictEqual(again.changed, false);
      strictEqual(again.resumed, true);
    });

    it('a batch rejected entirely is counted in its decision\'s write, spends no pass, and rolls its pass back', () => {
      const decided = R.decideBatch(shown(), { passId: P1, now: at(21), reject: ['F3', 'F1', 'F2'] });
      // The count is up before any rollback runs; the pass is open until it does.
      strictEqual(decided.run.rejected_batches, 1);
      strictEqual(decided.run.open_pass.id, P1);
      deepStrictEqual(decided.batch.decision.requested, ['F1', 'F2', 'F3']);
      // Every row rejected, still undone row by row: an edit made between
      // the rows' records or after the table belongs to none of them.
      deepStrictEqual(R.rollbackSteps(doc(decided.raw).runs[0].passes[0].batch), [
        { rows: ['F3'], from: TREE(3), to: TREE(2) },
        { rows: ['F2'], from: TREE(2), to: TREE(1) },
        { rows: ['F1'], from: TREE(1), to: TREE(0) },
      ]);
      const done = R.finishRollback(decided.raw, { passId: P1, now: at(22), reverted: ['a.md'], keptUnreviewed: ['b.md'] });
      strictEqual(done.run.open_pass, null);
      strictEqual(done.run.pass_count, 0);
      deepStrictEqual(done.run.kept_unreviewed, [{ pass: P1, paths: ['b.md'] }]);
      // A replay of the decision once the rollback closed its pass answers
      // the decision recorded; another is refused.
      strictEqual(R.decideBatch(done.raw, { passId: P1, now: at(23), reject: ['F1', 'F2', 'F3'] }).changed, false);
      raise(() => R.decideBatch(done.raw, { passId: P1, now: at(23), reject: ['F1'] }), 'decided');
      // The next pass is pass 2 of the record, its first settled pass number 1,
      // and once it settles nothing unreviewed is left.
      const next = R.openPass(done.raw, { runId: RUN, now: at(30) });
      strictEqual(next.pass.id, `${RUN}.p2`);
      let raw = R.beginBatch(next.raw, { passId: next.pass.id, now: at(30), baseline: { kind: 'agent-copy' } }).raw;
      raw = R.recordRow(raw, { passId: next.pass.id, now: at(31), rowId: 'F9' }).raw;
      raw = R.presentBatch(raw, { passId: next.pass.id, now: at(32), table: 't' }).raw;
      raw = R.decideBatch(raw, { passId: next.pass.id, now: at(33) }).raw;
      const s = R.settlePass(raw, { passId: next.pass.id, attemptId: 'v2', attempt: verify('v2', at(34)), now: at(35) });
      strictEqual(s.pass.number, 1);
      deepStrictEqual(s.run.kept_unreviewed, []);
    });

    it('the second batch rejected entirely ends the loop: no further pass opens, whatever the pass count', () => {
      let raw = R.finishRollback(R.decideBatch(shown(), { passId: P1, now: at(21), abandon: true }).raw, { passId: P1, now: at(22), reverted: [], keptUnreviewed: [] }).raw;
      const second = R.openPass(raw, { runId: RUN, now: at(30) });
      raw = R.beginBatch(second.raw, { passId: second.pass.id, now: at(30), baseline: { kind: 'agent-copy' } }).raw;
      raw = R.decideBatch(raw, { passId: second.pass.id, now: at(31), abandon: true }).raw;
      strictEqual(R.projectRefineRuns(raw).open_run.rejected_batches, 2);
      raw = R.finishRollback(raw, { passId: second.pass.id, now: at(32), keptUnreviewed: [] }).raw;
      raise(() => R.openPass(raw, { runId: RUN, now: at(33) }), 'batches-rejected');
      raise(() => R.openPass(raw, { runId: RUN, now: at(33), recritiqueOnly: true }), 'batches-rejected');
    });

    it('a pass settles only on evidence begun after its batch reached the tree that evidence reviews', () => {
      const decided = R.decideBatch(shown(), { passId: P1, now: at(21), reject: ['F2'] });
      const done = R.finishRollback(decided.raw, { passId: P1, now: at(25), afterAttempt: 'v0' });
      strictEqual(done.batch.verify_after, at(25));
      // Begun after the pass opened, but before the rollback was done.
      raise(() => R.settlePass(done.raw, { passId: P1, attemptId: 'v1', attempt: verify('v1', at(24)), now: at(26) }), 'stale-attempt');
      // In the rollback's second, ordered by the attempts listed then.
      raise(() => R.settlePass(done.raw, { passId: P1, attemptId: 'v1', attempt: verify('v1', at(25)), attemptOrder: ['v1', 'v0'], now: at(26) }), 'stale-attempt');
      strictEqual(R.settlePass(done.raw, { passId: P1, attemptId: 'v1', attempt: verify('v1', at(25)), attemptOrder: ['v0', 'v1'], now: at(26) }).counted, true);
      // An accepted batch: evidence begun before the owner accepted it reviewed edits not yet decided.
      const accepted = R.decideBatch(shown(), { passId: P1, now: at(21) });
      raise(() => R.settlePass(accepted.raw, { passId: P1, attemptId: 'v1', attempt: verify('v1', at(20)), now: at(26) }), 'stale-attempt');
    });

    it('a rollback plan is recorded once, on a decided git batch', () => {
      const decided = R.decideBatch(shown(), { passId: P1, now: at(21), reject: ['F2'] }).raw;
      const planned = R.recordRollbackPlan(decided, { passId: P1, now: at(22), fromTree: TREE(9), toTree: TREE(8) });
      strictEqual(planned.batch.rollback_begun_at, at(22));
      strictEqual(R.recordRollbackPlan(planned.raw, { passId: P1, now: at(23), fromTree: TREE(9), toTree: TREE(8) }).changed, false);
      raise(() => R.recordRollbackPlan(planned.raw, { passId: P1, now: at(23), fromTree: TREE(9), toTree: TREE(7) }), 'planned');
      raise(() => R.recordRollbackPlan(R.decideBatch(shown(), { passId: P1, now: at(21) }).raw, { passId: P1, now: at(22), fromTree: TREE(9), toTree: TREE(8) }), 'not-decided');
      const done = R.finishRollback(planned.raw, { passId: P1, now: at(24), reverted: ['a.md'] });
      strictEqual(done.batch.rollback_begun_at, undefined);
    });

    it('each write is once only: a rerun changes nothing, another decision is refused', () => {
      const raw = shown();
      const decided = R.decideBatch(raw, { passId: P1, now: at(21), reject: ['F2'] });
      const rerun = R.decideBatch(decided.raw, { passId: P1, now: at(25), reject: ['F2', 'F2'] });
      strictEqual(rerun.changed, false);
      strictEqual(rerun.raw, decided.raw);
      raise(() => R.decideBatch(decided.raw, { passId: P1, now: at(25), reject: ['F1'] }), 'decided');
      raise(() => R.decideBatch(decided.raw, { passId: P1, now: at(25), abandon: true }), 'decided');
      raise(() => R.presentBatch(decided.raw, { passId: P1, now: at(25), table: 'other' }), 'table-differs');
      const done = R.finishRollback(decided.raw, { passId: P1, now: at(22) });
      strictEqual(R.finishRollback(done.raw, { passId: P1, now: at(23) }).changed, false);
      // All rejected: the rerun names the pass it rolled back.
      const all = R.finishRollback(R.decideBatch(raw, { passId: P1, now: at(21), abandon: true }).raw, { passId: P1, now: at(22) });
      const again = R.finishRollback(all.raw, { passId: P1, now: at(23) });
      strictEqual(again.changed, false);
      strictEqual(again.run.rejected_batches, 1);
    });

    it('a row rerun after an interruption takes the tree as it is now; any other repeat is refused', () => {
      let raw = R.beginBatch(opened(), { passId: P1, now: at(2), baseline: GIT_BASE }).raw;
      raw = R.recordRow(raw, { passId: P1, now: at(3), rowId: 'F1', tree: TREE(1) }).raw;
      raw = R.recordRow(raw, { passId: P1, now: at(4), rowId: 'F2', dependsOn: ['F1'], tree: TREE(2) }).raw;
      const again = R.recordRow(raw, { passId: P1, now: at(5), rowId: 'F2', dependsOn: ['F1'], tree: TREE(3) });
      strictEqual(again.changed, true);
      strictEqual(doc(again.raw).runs[0].passes[0].batch.rows[1].tree, TREE(3));
      strictEqual(R.recordRow(again.raw, { passId: P1, now: at(6), rowId: 'F2', dependsOn: ['F1'], tree: TREE(3) }).changed, false);
      raise(() => R.recordRow(raw, { passId: P1, now: at(5), rowId: 'F2', tree: TREE(3) }), 'row-differs');
      raise(() => R.recordRow(raw, { passId: P1, now: at(5), rowId: 'F1', tree: TREE(3) }), 'row-listed');
      raise(() => R.recordRow(raw, { passId: P1, now: at(5), rowId: 'F3', dependsOn: ['F4'], tree: TREE(3) }), 'bad-dependency');
      raise(() => R.recordRow(raw, { passId: P1, now: at(5), rowId: 'F3' }), 'bad-row-tree');
      raise(() => R.recordRow(raw, { passId: P1, now: at(5), rowId: '../x', tree: TREE(3) }), 'bad-row-id');
      // The begin again returns the batch begun, its baseline kept.
      const begun = R.beginBatch(raw, { passId: P1, now: at(7), baseline: { kind: 'agent-copy' } });
      strictEqual(begun.changed, false);
      strictEqual(begun.batch.baseline, 'git');
    });

    it('only an abandon decides a batch whose table was not shown, and it takes every edit since the baseline', () => {
      let raw = R.beginBatch(opened(), { passId: P1, now: at(2), baseline: GIT_BASE }).raw;
      raw = R.recordRow(raw, { passId: P1, now: at(3), rowId: 'F1', tree: TREE(1) }).raw;
      raise(() => R.decideBatch(raw, { passId: P1, now: at(4), reject: ['F1'] }), 'not-presented');
      raise(() => R.decideBatch(raw, { passId: P1, now: at(4), abandon: true }), 'bad-after-tree');
      raise(() => R.decideBatch(raw, { passId: P1, now: at(4), abandon: true, reject: ['F1'] }), 'bad-decision');
      const abandoned = R.decideBatch(raw, { passId: P1, now: at(4), abandon: true, afterTree: TREE(7) });
      deepStrictEqual(abandoned.batch.decision, { at: at(4), requested: ['F1'], rejected: ['F1'], abandoned: true, all: true });
      deepStrictEqual(R.rollbackSteps(doc(abandoned.raw).runs[0].passes[0].batch), [{ rows: ['F1'], from: TREE(7), to: TREE(0) }]);
      raise(() => R.presentBatch(abandoned.raw, { passId: P1, now: at(5), table: 't', afterTree: TREE(8) }), 'batch-decided');
      // Abandoned once shown, the batch keeps the tree recorded then.
      raise(() => R.decideBatch(shown(), { passId: P1, now: at(21), abandon: true, afterTree: TREE(8) }), 'bad-after-tree');
      raise(() => R.decideBatch(shown(), { passId: P1, now: at(21), reject: ['F7'] }), 'bad-row-id');
    });

    it('every write names the open pass; no batch starts or grows while an owner gate is pending', () => {
      raise(() => R.beginBatch(opened(), { passId: `${RUN}.p2`, now: at(2), baseline: GIT_BASE }), 'pass-mismatch');
      raise(() => R.recordRow(opened(), { passId: P1, now: at(2), rowId: 'F1', tree: TREE(1) }), 'no-batch');
      const recritique = R.openPass(R.startRun(undefined, { now: T0, random: fixedRandom('abcdef') }).raw, { runId: RUN, now: at(1), recritiqueOnly: true }).raw;
      raise(() => R.beginBatch(recritique, { passId: P1, now: at(2), baseline: GIT_BASE }), 'recritique-only');
      raise(() => R.beginBatch(opened(), { passId: P1, now: at(2), baseline: GIT_BASE, ownerGate: 'recurring-finding' }), 'gate-pending');
      let raw = R.beginBatch(opened(), { passId: P1, now: at(2), baseline: GIT_BASE }).raw;
      raise(() => R.recordRow(raw, { passId: P1, now: at(3), rowId: 'F1', tree: TREE(1), ownerGate: 'scope-routing' }), 'gate-pending');
      raw = R.recordRow(raw, { passId: P1, now: at(3), rowId: 'F1', tree: TREE(1) }).raw;
      raise(() => R.presentBatch(raw, { passId: P1, now: at(4), table: 't', afterTree: TREE(2), ownerGate: 'refine-cap' }), 'gate-pending');
      raise(() => R.presentBatch(raw, { passId: P1, now: at(4), table: ' \n' }), 'bad-table');
      raise(() => R.presentBatch(R.beginBatch(opened(), { passId: P1, now: at(2), baseline: GIT_BASE }).raw, { passId: P1, now: at(4), table: 't', afterTree: TREE(2) }), 'no-rows');
    });

    it('a record whose batch breaks a rule is refused', () => {
      const base = doc(R.decideBatch(shown(['F1', 'F2', 'F3'], { deps: { F2: ['F1'] } }), { passId: P1, now: at(21), reject: ['F1'] }).raw);
      const broken = (edit) => {
        const d = structuredClone(base);
        edit(d.runs[0], d.runs[0].passes[0], d.runs[0].passes[0].batch);
        return R.refineRunsProblem(d);
      };
      strictEqual(R.refineRunsProblem(base), null);
      match(broken((run) => { run.rejected_batches = 1; }), /rejected_batches is 1, but 0 of its batches were rejected entirely/);
      match(broken((_r, _p, b) => { b.decision.rejected = ['F1']; }), /rejected is not the rows named with every row depending on them/);
      match(broken((_r, _p, b) => { b.decision.requested = ['F2', 'F1']; b.decision.rejected = ['F1', 'F2']; }), /not in row order/);
      match(broken((_r, _p, b) => { b.rows[0].depends_on = ['F2']; }), /depends_on names a row not applied before it/);
      match(broken((_r, _p, b) => { delete b.after_tree; }), /after_tree is missing/);
      match(broken((_r, p) => { p.state = 'rolled-back'; }), /rolled back without its batch rolled back entirely/);
      match(broken((_r, _p, b) => { b.state = 'rolled-back'; b.rollback = { at: at(22), reverted: [], kept_unreviewed: ['x'], manifest_removed: [], withdrawn_targets: [] }; b.verify_after = { at: at(22) }; }), /unreviewed edits on a batch partly kept/);
      match(broken((_r, _p, b) => { b.state = 'rolled-back'; b.rollback = { at: at(22), reverted: ['../x'], kept_unreviewed: [], manifest_removed: [], withdrawn_targets: [] }; b.verify_after = { at: at(22) }; }), /rollback is not/);
      match(broken((_r, _p, b) => { b.state = 'rolled-back'; b.rollback = { at: at(22), reverted: [], kept_unreviewed: [], manifest_removed: [], withdrawn_targets: ['F9'] }; b.verify_after = { at: at(22) }; }), /withdraws a target no rejected row names/);
      match(broken((_r, p) => { p.recritique_only = true; }), /re-critique-only but has a batch/);
      match(broken((_r, p, b) => { p.state = 'settled'; p.number = 1; p.settled_at = at(22); p.attempt = { id: 'v', outcome: 'concerns' }; b.state = 'decided'; }), /settled with its batch decided/);
      match(broken((_r, _p, b) => { b.decision.abandoned = true; }), /abandon that does not name every row/);
      match(broken((_r, _p, b) => { b.baseline = { kind: 'agent-copy' }; }), /tree is recorded on an agent-copy baseline/);
      match(broken((_r, _p, b) => { b.verify_after = { at: at(22) }; }), /verify_after is recorded on a batch decided no refine-verify reviews/);
      match(broken((_r, _p, b) => { b.state = 'rolled-back'; b.rollback = { at: at(22), reverted: [], kept_unreviewed: [], manifest_removed: [], withdrawn_targets: [] }; }), /verify_after is not \{at, after_attempt\?\} on a batch rolled-back/);
      match(broken((_r, _p, b) => { b.planned = { at: at(22), from_tree: TREE(1), to_tree: 'x' }; }), /planned is not \{at, from_tree, to_tree\}/);
    });
  });
}

// --- The rollback on a real checkout, through writeRefineBatch -------------

const persona = 'engineer';
const P = personaInfo(persona);
const S = await import(pathToFileURL(P.path('scripts/state.mjs')).href);
const RR = await import(pathToFileURL(P.path('scripts/lib/refine-rollback.mjs')).href);
const RS = await import(pathToFileURL(P.path('scripts/lib/review-scope.mjs')).href);

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...noEnv(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_AUTHOR_DATE: '2026-12-11T10:00:00Z', GIT_COMMITTER_DATE: '2026-12-11T10:00:00Z' } });
const LINES = (n, tag = '') => Array.from({ length: n }, (_, i) => `line ${i + 1}${tag}`).join('\n') + '\n';
const edit = (file, from, to) => writeFileSync(file, readFileSync(file, 'utf8').replace(from, to));

// A checkout on branch `test` with a.txt (20 lines) and b.txt committed, and
// a workflow of the persona in its state home, with a refine run whose pass 1
// is open.
async function checkout(t, { workflowType = 'start' } = {}) {
  const repoRoot = tmpDir(t, `${persona}-refine-batch-`);
  git(repoRoot, 'init', '-q', '-b', 'test');
  writeFileSync(join(repoRoot, 'a.txt'), LINES(20));
  writeFileSync(join(repoRoot, 'b.txt'), 'b\n');
  git(repoRoot, 'add', '-A');
  git(repoRoot, 'commit', '-q', '-m', 'base');
  const head = git(repoRoot, 'rev-parse', 'HEAD').trim();
  await S.createWorkflow({
    repoRoot, verb: 'refine', host: 'claude', persona, originalRequest: 'refine batch', env: noEnv(), workflowType,
    gitBaseline: { branch: 'test', head, status_digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
  });
  const [workflowPath] = await S.listWorkflowFiles(repoRoot);
  const run = await S.writeRefineRun({ workflowPath, action: 'start', env: noEnv() });
  const pass = await S.writeRefineRun({ workflowPath, action: 'pass-open', runId: run.run.id, env: noEnv() });
  const batch = (action, extra = {}) => S.writeRefineBatch({ workflowPath, repoRoot, action, passId: pass.pass.id, env: noEnv(), ...extra });
  return { repoRoot, workflowPath, passId: pass.pass.id, runId: run.run.id, batch, file: (n) => join(repoRoot, n) };
}

// Rows F1 (line 2 of a.txt), F2 (a new file c.txt) and F3 (line 15 of
// a.txt), then the table.
async function applied(c) {
  await c.batch('begin');
  edit(c.file('a.txt'), 'line 2\n', 'line 2 F1\n');
  await S.recordComposedFile({ workflowPath: c.workflowPath, path: 'a.txt', op: 'edit', env: noEnv() });
  await c.batch('row', { rowId: 'F1' });
  writeFileSync(c.file('c.txt'), 'new by F2\n');
  await S.recordComposedFile({ workflowPath: c.workflowPath, path: 'c.txt', op: 'create', env: noEnv() });
  await c.batch('row', { rowId: 'F2' });
  edit(c.file('a.txt'), 'line 15\n', 'line 15 F3\n');
  await c.batch('row', { rowId: 'F3' });
  await c.batch('present', { table: '| F1 | F2 | F3 |' });
}

const manifestPaths = (workflowPath) => (S.parseWorkflowFile(readFileSync(workflowPath, 'utf8')).frontmatter.commit_manifest ?? []).map((e) => e.path);

describe(`${persona}: the rollback on a checkout`, () => {
  it('no batch begins on a standalone refine, which confirms each change (Decision 6)', async (t) => {
    const c = await checkout(t, { workflowType: 'verb-chain' });
    const before = readFileSync(c.workflowPath, 'utf8');
    await rejects(c.batch('begin'), (err) => err.code === 'not-lifecycle');
    strictEqual(readFileSync(c.workflowPath, 'utf8'), before, 'nothing written');
  });

  it('a rejected row is undone in a file another row kept, and an edit made since in another part is kept', async (t) => {
    const c = await checkout(t);
    await applied(c);
    // After the table: an edit of no row, in a.txt away from F1's line, and in b.txt.
    edit(c.file('a.txt'), 'line 9\n', 'line 9 later\n');
    writeFileSync(c.file('b.txt'), 'b later\n');
    await c.batch('decide', { reject: ['F1', 'F2'] });
    const done = await c.batch('rollback');
    strictEqual(done.changed, true);
    strictEqual(done.batch.state, 'rolled-back');
    deepStrictEqual(done.batch.rollback.reverted.sort(), ['a.txt', 'c.txt']);
    deepStrictEqual(done.batch.rollback.kept_unreviewed, []);
    // F1 undone, F3 and the later edit kept; F2's new file gone, and its
    // manifest entry with it (the path is as HEAD has it); a.txt keeps its own.
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20).replace('line 9\n', 'line 9 later\n').replace('line 15\n', 'line 15 F3\n'));
    strictEqual(existsSync(c.file('c.txt')), false);
    strictEqual(readFileSync(c.file('b.txt'), 'utf8'), 'b later\n');
    deepStrictEqual(done.batch.rollback.manifest_removed, ['c.txt']);
    deepStrictEqual(manifestPaths(c.workflowPath), ['a.txt']);
    // The pass is open for its refine-verify; a rerun changes nothing.
    strictEqual(done.run.open_pass.id, c.passId);
    strictEqual((await c.batch('rollback')).changed, false);
  });

  it('an edit since that overlaps the rejected row\'s change refuses the rollback with nothing written, and it runs once resolved', async (t) => {
    const c = await checkout(t);
    await applied(c);
    edit(c.file('a.txt'), 'line 2 F1\n', 'line 2 F1 and more\n');
    await c.batch('decide', { reject: ['F1'] });
    const before = readFileSync(c.file('a.txt'), 'utf8');
    await rejects(c.batch('rollback'), /owner cannot be proved; nothing was written[\s\S]*a\.txt: an edit since the row overlaps the row's own change \(a shared hunk\) \(row F1\)/);
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), before);
    strictEqual((await S.readRefineRuns({ workflowPath: c.workflowPath })).open_run.open_pass.batch.next, 'rollback');
    edit(c.file('a.txt'), 'line 2 F1 and more\n', 'line 2 F1\n');
    const done = await c.batch('rollback');
    strictEqual(done.batch.state, 'rolled-back');
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20).replace('line 15\n', 'line 15 F3\n'));
  });

  it('a record that is not its encoder\'s text refuses the rollback before any file is written, a recorded plan\'s included', { skip: process.getuid?.() === 0 && 'root ignores the read-only directory the interruption needs' }, async (t) => {
    const c = await checkout(t);
    await c.batch('begin');
    edit(c.file('a.txt'), 'line 2\n', 'line 2 F1\n');
    await c.batch('row', { rowId: 'F1' });
    mkdirSync(c.file('zz'));
    writeFileSync(c.file('zz/new.txt'), 'by F2\n');
    await c.batch('row', { rowId: 'F2', dependsOn: ['F1'] });
    await c.batch('present', { table: 't' });
    await c.batch('decide', { reject: ['F1'] });
    // The plan is recorded, and the writes stop at the read-only directory.
    chmodSync(c.file('zz'), 0o555);
    try {
      await rejects(c.batch('rollback'), /EACCES|EPERM/);
    } finally {
      chmodSync(c.file('zz'), 0o755);
    }
    edit(c.file('a.txt'), 'line 2\n', 'line 2 F1\n');
    const text = readFileSync(c.workflowPath, 'utf8');
    const line = text.match(/^refine_runs: (.*)$/m);
    const raw = JSON.parse(line[1]);
    writeFileSync(c.workflowPath, text.replace(line[0], () => `refine_runs: ${JSON.stringify(raw.replace('{"v":1,', '{"v":1,"runs":[],'))}`));
    await rejects(c.batch('rollback'), /canonical text/);
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20).replace('line 2\n', 'line 2 F1\n'));
    strictEqual(existsSync(c.file('zz/new.txt')), true);
  });

  it('every row rejected keeps an edit made after the last row was recorded, before the table', async (t) => {
    const c = await checkout(t);
    await c.batch('begin');
    edit(c.file('a.txt'), 'line 2\n', 'line 2 F1\n');
    await c.batch('row', { rowId: 'F1' });
    writeFileSync(c.file('b.txt'), 'b by no row\n');
    await c.batch('present', { table: 't' });
    await c.batch('decide', { reject: ['F1'] });
    const done = await c.batch('rollback');
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20));
    strictEqual(readFileSync(c.file('b.txt'), 'utf8'), 'b by no row\n');
    deepStrictEqual(done.batch.rollback.kept_unreviewed, ['b.txt']);
  });

  it('a rollback interrupted between its writes completes from its recorded plan, rows on the same line included', { skip: process.getuid?.() === 0 && 'root ignores the read-only directory the interruption needs' }, async (t) => {
    const c = await checkout(t);
    await c.batch('begin');
    edit(c.file('a.txt'), 'line 2\n', 'line 2 F1\n');
    await c.batch('row', { rowId: 'F1' });
    edit(c.file('a.txt'), 'line 2 F1\n', 'line 2 F2\n');
    mkdirSync(c.file('zz'));
    writeFileSync(c.file('zz/new.txt'), 'by F2\n');
    await c.batch('row', { rowId: 'F2', dependsOn: ['F1'] });
    await c.batch('present', { table: 't' });
    await c.batch('decide', { reject: ['F1'] });
    // a.txt is written first; the delete in a directory that refuses it stops the writes.
    chmodSync(c.file('zz'), 0o555);
    try {
      await rejects(c.batch('rollback'), /EACCES|EPERM/);
    } finally {
      chmodSync(c.file('zz'), 0o755);
    }
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20));
    strictEqual((await S.readRefineRuns({ workflowPath: c.workflowPath })).open_run.open_pass.batch.next, 'rollback');
    const done = await c.batch('rollback');
    strictEqual(done.batch.state, 'rolled-back');
    strictEqual(existsSync(c.file('zz/new.txt')), false);
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20));
  });

  it('a staged edit on a path a rejected row changed refuses the rollback even when no write is left there', async (t) => {
    const c = await checkout(t);
    await applied(c);
    git(c.repoRoot, 'add', 'a.txt');
    // The working copy already without F1; the index still holds it.
    edit(c.file('a.txt'), 'line 2 F1\n', 'line 2\n');
    await c.batch('decide', { reject: ['F1'] });
    await rejects(c.batch('rollback'), /a\.txt: its staged content differs from HEAD/);
  });

  it('an entry of another kind on any side is a conflict, never compared as equal', async (t) => {
    const c = await checkout(t);
    await c.batch('begin');
    unlinkSync(c.file('b.txt'));
    symlinkSync('a.txt', c.file('b.txt'));
    await c.batch('row', { rowId: 'F1' });
    await c.batch('present', { table: 't' });
    unlinkSync(c.file('b.txt'));
    symlinkSync('c.txt', c.file('b.txt'));
    await c.batch('decide', { reject: ['F1'] });
    await rejects(c.batch('rollback'), /b\.txt: not a regular file on every side/);
    strictEqual(readlinkSync(c.file('b.txt')), 'c.txt');
  });

  it('a path below a directory that became a symlink is never read or written through it', async (t) => {
    const c = await checkout(t);
    mkdirSync(c.file('d'));
    writeFileSync(c.file('d/x.txt'), LINES(5));
    git(c.repoRoot, 'add', '-A');
    git(c.repoRoot, 'commit', '-q', '-m', 'd');
    await c.batch('begin');
    edit(c.file('d/x.txt'), 'line 2\n', 'line 2 F1\n');
    await c.batch('row', { rowId: 'F1' });
    await c.batch('present', { table: 't' });
    // d now points outside the checkout, at a file as the row left it.
    const out = tmpDir(t, `${persona}-refine-batch-outside-`);
    writeFileSync(join(out, 'x.txt'), readFileSync(c.file('d/x.txt')));
    unlinkSync(c.file('d/x.txt'));
    rmdirSync(c.file('d'));
    symlinkSync(out, c.file('d'));
    await c.batch('decide', { reject: ['F1'] });
    await rejects(c.batch('rollback'), /d\/x\.txt: not a regular file on every side/);
    strictEqual(readFileSync(join(out, 'x.txt'), 'utf8'), LINES(5).replace('line 2\n', 'line 2 F1\n'));
  });

  it('a file git stores with other line endings is merged as git stores it and written as it checks it out', async (t) => {
    const c = await checkout(t);
    writeFileSync(c.file('.gitattributes'), '*.crlf text eol=crlf\n');
    writeFileSync(c.file('w.crlf'), LINES(20).replaceAll('\n', '\r\n'));
    git(c.repoRoot, 'add', '-A');
    git(c.repoRoot, 'commit', '-q', '-m', 'crlf');
    await c.batch('begin');
    edit(c.file('w.crlf'), 'line 2\r\n', 'line 2 F1\r\n');
    await c.batch('row', { rowId: 'F1' });
    edit(c.file('w.crlf'), 'line 15\r\n', 'line 15 F2\r\n');
    await c.batch('row', { rowId: 'F2' });
    await c.batch('present', { table: 't' });
    await c.batch('decide', { reject: ['F1'] });
    strictEqual((await c.batch('rollback')).batch.state, 'rolled-back');
    strictEqual(readFileSync(c.file('w.crlf'), 'utf8'), LINES(20).replace('line 15\n', 'line 15 F2\n').replaceAll('\n', '\r\n'));
  });

  it('a file git stored with CRLF before core.autocrlf was set is compared as the checkout holds it', async (t) => {
    const c = await checkout(t);
    writeFileSync(c.file('legacy.txt'), LINES(20).replaceAll('\n', '\r\n'));
    git(c.repoRoot, '-c', 'core.autocrlf=false', 'add', 'legacy.txt');
    git(c.repoRoot, 'commit', '-q', '-m', 'legacy');
    git(c.repoRoot, 'config', 'core.autocrlf', 'true');
    await c.batch('begin');
    edit(c.file('legacy.txt'), 'line 2\r\n', 'line 2 F1\r\n');
    await c.batch('row', { rowId: 'F1' });
    edit(c.file('legacy.txt'), 'line 15\r\n', 'line 15 F2\r\n');
    await c.batch('row', { rowId: 'F2' });
    await c.batch('present', { table: 't' });
    await c.batch('decide', { reject: ['F1'] });
    strictEqual((await c.batch('rollback')).batch.state, 'rolled-back');
    strictEqual(readFileSync(c.file('legacy.txt'), 'utf8'), LINES(20).replace('line 15\n', 'line 15 F2\n').replaceAll('\n', '\r\n'));
  });

  it('execute bits change only with the mode: a content rollback keeps them, a mode rollback clears them', async (t) => {
    const c = await checkout(t);
    for (const n of ['own.sh', 'group.txt', 'made.sh']) writeFileSync(c.file(n), LINES(5));
    chmodSync(c.file('own.sh'), 0o744);
    chmodSync(c.file('group.txt'), 0o654);
    git(c.repoRoot, 'add', '-A');
    git(c.repoRoot, 'commit', '-q', '-m', 'modes');
    await c.batch('begin');
    for (const n of ['own.sh', 'group.txt', 'made.sh']) edit(c.file(n), 'line 2\n', 'line 2 F1\n');
    chmodSync(c.file('made.sh'), 0o755);
    await c.batch('row', { rowId: 'F1' });
    edit(c.file('made.sh'), 'line 4\n', 'line 4 F2\n');
    await c.batch('row', { rowId: 'F2' });
    await c.batch('present', { table: 't' });
    await c.batch('decide', { reject: ['F1'] });
    strictEqual((await c.batch('rollback')).batch.state, 'rolled-back');
    strictEqual(statSync(c.file('own.sh')).mode & 0o777, 0o744);
    strictEqual(statSync(c.file('group.txt')).mode & 0o777, 0o654);
    strictEqual(statSync(c.file('made.sh')).mode & 0o777, 0o644);
    strictEqual(readFileSync(c.file('made.sh'), 'utf8'), LINES(5).replace('line 4\n', 'line 4 F2\n'));
  });

  it('a file git does not text-merge (the binary attribute) is never merged', async (t) => {
    const c = await checkout(t);
    writeFileSync(c.file('.gitattributes'), '*.dat binary\n');
    writeFileSync(c.file('w.dat'), LINES(20));
    git(c.repoRoot, 'add', '-A');
    git(c.repoRoot, 'commit', '-q', '-m', 'dat');
    await c.batch('begin');
    edit(c.file('w.dat'), 'line 2\n', 'line 2 F1\n');
    await c.batch('row', { rowId: 'F1' });
    await c.batch('present', { table: 't' });
    edit(c.file('w.dat'), 'line 15\n', 'line 15 later\n');
    await c.batch('decide', { reject: ['F1'] });
    await rejects(c.batch('rollback'), /w\.dat: a binary file changed by the row and since/);
  });

  it('a file the rejected row created below a directory that became a symlink is never deleted through it', async (t) => {
    const c = await checkout(t);
    mkdirSync(c.file('d'));
    writeFileSync(c.file('d/keep.txt'), 'k\n');
    git(c.repoRoot, 'add', '-A');
    git(c.repoRoot, 'commit', '-q', '-m', 'd');
    await c.batch('begin');
    writeFileSync(c.file('d/new.txt'), 'new\n');
    await c.batch('row', { rowId: 'F1' });
    await c.batch('present', { table: 't' });
    const out = tmpDir(t, `${persona}-refine-batch-outside-`);
    for (const n of ['keep.txt', 'new.txt']) { writeFileSync(join(out, n), readFileSync(c.file(`d/${n}`))); unlinkSync(c.file(`d/${n}`)); }
    rmdirSync(c.file('d'));
    symlinkSync(out, c.file('d'));
    await c.batch('decide', { reject: ['F1'] });
    await rejects(c.batch('rollback'), /d\/new\.txt: not a regular file on every side/);
    strictEqual(readFileSync(join(out, 'new.txt'), 'utf8'), 'new\n');
  });

  it('a batch rejected entirely keeps no edit for a file restored exactly under an eol attribute', async (t) => {
    const c = await checkout(t);
    writeFileSync(c.file('.gitattributes'), '*.bat text eol=crlf\n');
    writeFileSync(c.file('w.bat'), LINES(5).replaceAll('\n', '\r\n'));
    git(c.repoRoot, 'add', '-A');
    git(c.repoRoot, 'commit', '-q', '-m', 'bat');
    await c.batch('begin');
    edit(c.file('w.bat'), 'line 2\r\n', 'line 2 F1\r\n');
    await c.batch('row', { rowId: 'F1' });
    await c.batch('present', { table: 't' });
    await c.batch('decide', { reject: ['F1'] });
    const done = await c.batch('rollback');
    strictEqual(done.batch.state, 'rolled-back');
    strictEqual(readFileSync(c.file('w.bat'), 'utf8'), LINES(5).replaceAll('\n', '\r\n'));
    deepStrictEqual(done.batch.rollback.kept_unreviewed, []);
  });

  it('a rejected row that changed .gitignore is refused, so a draft it uncovered is never deleted; the owner restores by hand', async (t) => {
    const c = await checkout(t);
    writeFileSync(c.file('.gitignore'), 'draft.txt\n');
    git(c.repoRoot, 'add', '-A');
    git(c.repoRoot, 'commit', '-q', '-m', 'ignore');
    writeFileSync(c.file('draft.txt'), 'the owner\'s draft\n');
    await c.batch('begin');
    writeFileSync(c.file('.gitignore'), '');
    edit(c.file('a.txt'), 'line 2\n', 'line 2 F1\n');
    await c.batch('row', { rowId: 'F1' });
    edit(c.file('a.txt'), 'line 15\n', 'line 15 F2\n');
    await c.batch('row', { rowId: 'F2' });
    await c.batch('present', { table: 't' });
    await c.batch('decide', { reject: ['F1'] });
    await rejects(c.batch('rollback'), /\.gitignore: a rejected row changed which files git sees/);
    strictEqual(readFileSync(c.file('draft.txt'), 'utf8'), 'the owner\'s draft\n');
    writeFileSync(c.file('.gitignore'), 'draft.txt\n');
    edit(c.file('a.txt'), 'line 2 F1\n', 'line 2\n');
    const done = await c.batch('rollback', { restored: true });
    strictEqual(done.batch.state, 'rolled-back');
    strictEqual(readFileSync(c.file('draft.txt'), 'utf8'), 'the owner\'s draft\n');
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20).replace('line 15\n', 'line 15 F2\n'));
  });

  it('an edit on the line next to a rejected row is refused, the owner resolves it by hand and reports it, and --restored answers only a refusal', async (t) => {
    const c = await checkout(t);
    await c.batch('begin');
    edit(c.file('a.txt'), 'line 2\n', 'line 2 F1\n');
    await c.batch('row', { rowId: 'F1' });
    edit(c.file('a.txt'), 'line 3\n', 'line 3 F2\n');
    await c.batch('row', { rowId: 'F2' });
    await c.batch('present', { table: 't' });
    await c.batch('decide', { reject: ['F1'] });
    await rejects(c.batch('rollback'), /a\.txt: an edit since the row overlaps/);
    edit(c.file('a.txt'), 'line 2 F1\n', 'line 2\n');
    await rejects(c.batch('rollback'), /a\.txt: an edit since the row overlaps/);
    const done = await c.batch('rollback', { restored: true });
    strictEqual(done.batch.state, 'rolled-back');
    deepStrictEqual(done.batch.rollback.reverted, ['a.txt']);
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20).replace('line 3\n', 'line 3 F2\n'));

    const d = await checkout(t);
    await d.batch('begin');
    edit(d.file('a.txt'), 'line 2\n', 'line 2 F1\n');
    await d.batch('row', { rowId: 'F1' });
    await d.batch('present', { table: 't' });
    await d.batch('decide', { reject: ['F1'] });
    await rejects(d.batch('rollback', { restored: true }), /rolls back without help: run the rollback without --restored/);
    strictEqual((await d.batch('rollback')).batch.state, 'rolled-back');
  });

  it('a file older than the batch that a rejected row seems to have made (uncovered through .git/info/exclude) is never deleted, and a copied or moved one is', async (t) => {
    const c = await checkout(t);
    const exclude = join(c.repoRoot, '.git', 'info', 'exclude');
    mkdirSync(dirname(exclude), { recursive: true });
    writeFileSync(exclude, 'draft.txt\n');
    writeFileSync(c.file('draft.txt'), 'the owner\'s draft\n');
    const d = await checkout(t);
    const e = await checkout(t);
    mkdirSync(e.file('mod'));
    writeFileSync(e.file('mod/x.txt'), 'x\n');
    git(e.repoRoot, 'add', '-A');
    git(e.repoRoot, 'commit', '-q', '-m', 'mod');
    // The inode change time no test can set: the batch begins over a second later.
    await new Promise((done) => setTimeout(done, 1100));
    await c.batch('begin');
    writeFileSync(exclude, '');
    edit(c.file('a.txt'), 'line 2\n', 'line 2 F1\n');
    await c.batch('row', { rowId: 'F1' });
    edit(c.file('a.txt'), 'line 15\n', 'line 15 F2\n');
    await c.batch('row', { rowId: 'F2' });
    await c.batch('present', { table: 't' });
    await c.batch('decide', { reject: ['F1'] });
    await rejects(c.batch('rollback'), /draft\.txt: the rollback would delete it as a rejected row's new file, but it is older than the batch/);
    strictEqual(readFileSync(c.file('draft.txt'), 'utf8'), 'the owner\'s draft\n');
    edit(c.file('a.txt'), 'line 2 F1\n', 'line 2\n');
    strictEqual((await c.batch('rollback', { restored: true })).batch.state, 'rolled-back');
    strictEqual(readFileSync(c.file('draft.txt'), 'utf8'), 'the owner\'s draft\n');
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20).replace('line 15\n', 'line 15 F2\n'));

    // A copy that keeps the old modification time (cp -p) still sets the
    // file's change time.
    await d.batch('begin');
    copyFileSync(d.file('b.txt'), d.file('c.txt'));
    const past = new Date(Date.now() - 3600 * 1000);
    utimesSync(d.file('c.txt'), past, past);
    await d.batch('row', { rowId: 'F1' });
    edit(d.file('a.txt'), 'line 15\n', 'line 15 F2\n');
    await d.batch('row', { rowId: 'F2' });
    await d.batch('present', { table: 't' });
    await d.batch('decide', { reject: ['F1'] });
    strictEqual((await d.batch('rollback')).batch.state, 'rolled-back');
    strictEqual(existsSync(d.file('c.txt')), false);

    // A directory renamed keeps its files' own change times: the move is
    // known by the bytes a rejected row deleted.
    await e.batch('begin');
    renameSync(e.file('mod'), e.file('lib'));
    await e.batch('row', { rowId: 'F1' });
    edit(e.file('a.txt'), 'line 15\n', 'line 15 F2\n');
    await e.batch('row', { rowId: 'F2' });
    await e.batch('present', { table: 't' });
    await e.batch('decide', { reject: ['F1'] });
    strictEqual((await e.batch('rollback')).batch.state, 'rolled-back');
    strictEqual(existsSync(e.file('lib/x.txt')), false);
    strictEqual(readFileSync(e.file('mod/x.txt'), 'utf8'), 'x\n');
  });

  it('a conflict names every rejected row that changed its path, so a by-hand report leaves none of them', async (t) => {
    const c = await checkout(t);
    await c.batch('begin');
    edit(c.file('a.txt'), 'line 2\n', 'line 2 R1\n');
    await c.batch('row', { rowId: 'R1' });
    edit(c.file('a.txt'), 'line 15\n', 'line 15 R2\n');
    await c.batch('row', { rowId: 'R2' });
    await c.batch('present', { table: 't' });
    edit(c.file('a.txt'), 'line 2 R1\n', 'line 2 R1 owner\n');
    await c.batch('decide', { reject: ['R1', 'R2'] });
    await rejects(c.batch('rollback'), /a\.txt: an edit since the row overlaps[^\n]*\(row R1, R2\)/);
  });

  it('a by-hand report never waives a staged edit, and the writes the rollback can prove are still made', async (t) => {
    const c = await checkout(t);
    await c.batch('begin');
    edit(c.file('a.txt'), 'line 2\n', 'line 2 F1\n');
    writeFileSync(c.file('c.txt'), 'new by F1\n');
    await c.batch('row', { rowId: 'F1' });
    edit(c.file('a.txt'), 'line 3\n', 'line 3 F2\n');
    await c.batch('row', { rowId: 'F2' });
    await c.batch('present', { table: 't' });
    await c.batch('decide', { reject: ['F1'] });
    git(c.repoRoot, 'add', 'a.txt');
    edit(c.file('a.txt'), 'line 2 F1\n', 'line 2\n');
    await rejects(c.batch('rollback', { restored: true }), /a\.txt: its staged content differs from HEAD[^\n]*unstage it first/);
    git(c.repoRoot, 'restore', '--staged', 'a.txt');
    const done = await c.batch('rollback', { restored: true });
    strictEqual(done.batch.state, 'rolled-back');
    strictEqual(existsSync(c.file('c.txt')), false);
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20).replace('line 3\n', 'line 3 F2\n'));
  });

  it('a merge driver other than text is refused by name, and merge=text merges', async (t) => {
    for (const [attr, ok] of [['merge=union', false], ['merge=text', true]]) {
      const c = await checkout(t);
      writeFileSync(c.file('.gitattributes'), `a.txt ${attr}\n`);
      git(c.repoRoot, 'add', '-A');
      git(c.repoRoot, 'commit', '-q', '-m', 'attr');
      await c.batch('begin');
      edit(c.file('a.txt'), 'line 2\n', 'line 2 F1\n');
      await c.batch('row', { rowId: 'F1' });
      edit(c.file('a.txt'), 'line 15\n', 'line 15 F2\n');
      await c.batch('row', { rowId: 'F2' });
      await c.batch('present', { table: 't' });
      await c.batch('decide', { reject: ['F1'] });
      if (ok) strictEqual((await c.batch('rollback')).batch.state, 'rolled-back');
      else await rejects(c.batch('rollback'), /a\.txt: a file git merges with the union driver/);
    }
  });

  it('a file the rollback rewrites keeps its own permissions, and a long name leaves room for the temporary file', async (t) => {
    const c = await checkout(t);
    const name = `${'n'.repeat(236)}.txt`;
    writeFileSync(c.file(name), LINES(5));
    chmodSync(c.file(name), 0o600);
    git(c.repoRoot, 'add', '-A');
    git(c.repoRoot, 'commit', '-q', '-m', 'private');
    await c.batch('begin');
    edit(c.file(name), 'line 2\n', 'line 2 F1\n');
    await c.batch('row', { rowId: 'F1' });
    await c.batch('present', { table: 't' });
    await c.batch('decide', { reject: ['F1'] });
    strictEqual((await c.batch('rollback')).batch.state, 'rolled-back');
    strictEqual(readFileSync(c.file(name), 'utf8'), LINES(5));
    strictEqual(statSync(c.file(name)).mode & 0o777, 0o600);
  });

  it('a batch rejected entirely writes nothing while an edit it would keep is at a path the record cannot hold', async (t) => {
    const c = await checkout(t);
    await applied(c);
    writeFileSync(c.file('notes\tdraft.txt'), 'later\n');
    await c.batch('decide', { reject: ['F1', 'F2', 'F3'] });
    const before = readFileSync(c.file('a.txt'), 'utf8');
    await rejects(c.batch('rollback'), /nothing was written[\s\S]*"notes\\tdraft\.txt": an edit the rollback keeps unreviewed is at a path the record cannot hold/);
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), before);
    strictEqual(existsSync(c.file('c.txt')), true);
    unlinkSync(c.file('notes\tdraft.txt'));
    strictEqual((await c.batch('rollback')).batch.state, 'rolled-back');
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20));
  });

  it('the plan\'s trees hold each written path as the plan read it, not as the capture had it', async (t) => {
    const c = await checkout(t);
    const base = git(c.repoRoot, 'rev-parse', 'HEAD^{tree}').trim();
    const file = (text) => ({ kind: 'file', mode: '100644', content: Buffer.from(text) });
    const { fromTree, toTree } = RR.planTrees(c.repoRoot, base, [
      { path: 'a.txt', content: Buffer.from('made\n'), mode: '100644', expect: file('read\n') },
      { path: 'b.txt', content: null, expect: file('b read\n') },
    ]);
    strictEqual(git(c.repoRoot, 'show', `${fromTree}:a.txt`), 'read\n');
    strictEqual(git(c.repoRoot, 'show', `${fromTree}:b.txt`), 'b read\n');
    strictEqual(git(c.repoRoot, 'show', `${toTree}:a.txt`), 'made\n');
    strictEqual(git(c.repoRoot, 'ls-tree', toTree, '--', 'b.txt'), '');
  });

  it('a file the rejected row created and that changed since is a conflict, never deleted', async (t) => {
    const c = await checkout(t);
    await applied(c);
    writeFileSync(c.file('c.txt'), 'new by F2\nand an edit since\n');
    await c.batch('decide', { reject: ['F2'] });
    await rejects(c.batch('rollback'), /c\.txt: the row created the file, and it changed since \(row F2\)/);
    strictEqual(readFileSync(c.file('c.txt'), 'utf8'), 'new by F2\nand an edit since\n');
  });

  it('a staged edit on a path the rollback writes, or HEAD moved since the baseline, refuses it', async (t) => {
    const c = await checkout(t);
    await applied(c);
    await c.batch('decide', { reject: ['F3'] });
    git(c.repoRoot, 'add', 'a.txt');
    await rejects(c.batch('rollback'), /a\.txt: its staged content differs from HEAD/);
    git(c.repoRoot, 'reset', '-q', '--', 'a.txt');
    git(c.repoRoot, 'commit', '-q', '--allow-empty', '-m', 'moved');
    await rejects(c.batch('rollback'), /baseline drifted/);
    git(c.repoRoot, 'reset', '-q', '--soft', 'HEAD~1');
    strictEqual((await c.batch('rollback')).batch.state, 'rolled-back');
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20).replace('line 2\n', 'line 2 F1\n'));
  });

  it('a rollback interrupted after its writes completes from the record without asking again', async (t) => {
    const c = await checkout(t);
    await applied(c);
    await c.batch('decide', { reject: ['F1', 'F3'] });
    // The writes, made as the rollback makes them, and then the interruption.
    const fm = S.parseWorkflowFile(readFileSync(c.workflowPath, 'utf8')).frontmatter;
    const batch = JSON.parse(fm.refine_runs).runs[0].passes[0].batch;
    const top = git(c.repoRoot, 'rev-parse', '--show-toplevel').trim();
    const plan = RR.planRollback(top, (await import(pathToFileURL(P.path('scripts/lib/refine-runs.mjs')).href)).rollbackSteps(batch));
    deepStrictEqual(plan.conflicts, []);
    RR.applyWrites(top, plan.writes);
    const done = await c.batch('rollback');
    strictEqual(done.batch.state, 'rolled-back');
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20));
    strictEqual(readFileSync(c.file('c.txt'), 'utf8'), 'new by F2\n');
  });

  it('a batch rejected entirely rolls its pass back, keeps the edits of no row as unreviewed, and withdraws the targets it added', async (t) => {
    const c = await checkout(t);
    // A document ledger whose refine attempt R1 targets G1-F1 already.
    const wf = S.parseWorkflowFile(readFileSync(c.workflowPath, 'utf8')).frontmatter.workflow_id;
    const ledgerFile = join(dirname(dirname(c.workflowPath)), 'reviews', `${wf}.json`);
    const finding = (id, by) => ({ id, severity: 'MAJOR', disposition: 'open', targeted_by: by, history: [{ generation: 1, verdict: 'new' }] });
    const ledger = {
      ...RS.emptyLedger(wf, '0123456789abcdef'),
      generations: [{ id: 1, mode: 'full', state: 'closed', critique_entries: 1, tree: 't', artifact: ['a.txt'], targets: [], passages: [] }],
      findings: [finding('G1-F1', ['R1']), finding('G1-F2', [])],
      refines: [{ attempt: 'R1', after_generation: 1, targets: ['G1-F1'], tree_after: 't', recorded_at: T0 }],
    };
    mkdirSync(dirname(ledgerFile), { recursive: true });
    writeFileSync(ledgerFile, JSON.stringify(ledger));
    await c.batch('begin');
    edit(c.file('a.txt'), 'line 2\n', 'line 2 G1-F1\n');
    await c.batch('row', { rowId: 'G1-F1' });
    edit(c.file('a.txt'), 'line 4\n', 'line 4 G1-F2\n');
    await c.batch('row', { rowId: 'G1-F2' });
    await c.batch('present', { table: 't' });
    // The refine's record of its targets, made during the batch.
    const during = { ...ledger, findings: [finding('G1-F1', ['R1']), finding('G1-F2', ['R1'])], refines: [{ ...ledger.refines[0], targets: ['G1-F1', 'G1-F2'] }] };
    writeFileSync(ledgerFile, JSON.stringify(during));
    writeFileSync(c.file('b.txt'), 'b by no row\n');
    const decided = await c.batch('decide', { reject: ['G1-F1', 'G1-F2'] });
    strictEqual(decided.run.rejected_batches, 1);
    const done = await c.batch('rollback');
    strictEqual(done.run.open_pass, null);
    deepStrictEqual(done.batch.rollback.kept_unreviewed, ['b.txt']);
    deepStrictEqual(done.run.kept_unreviewed, [{ pass: c.passId, paths: ['b.txt'] }]);
    // G1-F2 was added during the batch: withdrawn. G1-F1 was a target before it: kept.
    deepStrictEqual(done.batch.rollback.withdrawn_targets, ['G1-F2']);
    const after = JSON.parse(readFileSync(ledgerFile, 'utf8'));
    deepStrictEqual(after.refines[0].targets, ['G1-F1']);
    deepStrictEqual(after.findings.map((f) => f.targeted_by), [['R1'], []]);
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20));
  });

  it('an abandon of a batch still applying takes every edit since its baseline', async (t) => {
    const c = await checkout(t);
    await c.batch('begin');
    edit(c.file('a.txt'), 'line 2\n', 'line 2 F1\n');
    await c.batch('row', { rowId: 'F1' });
    edit(c.file('a.txt'), 'line 6\n', 'line 6 unrecorded\n');
    await c.batch('decide', { abandon: true });
    await c.batch('rollback');
    strictEqual(readFileSync(c.file('a.txt'), 'utf8'), LINES(20));
  });

  it('an agent-copy baseline is restored by the agent, who reports it', async (t) => {
    const c = await checkout(t);
    await c.batch('begin', { baseline: 'agent-copy' });
    await c.batch('row', { rowId: 'F1' });
    await c.batch('present', { table: 't' });
    await c.batch('decide', { reject: ['F1'] });
    await rejects(c.batch('rollback'), /restore the rejected rows \(F1\) from your copy/);
    await rejects(c.batch('rollback', { restored: true }), /names the edits it kept, with --kept-unreviewed-file/);
    const done = await c.batch('rollback', { restored: true, keptUnreviewed: [] });
    strictEqual(done.batch.state, 'rolled-back');
    strictEqual(done.run.open_pass, null);
  });

  it('under an autopilot run every action is inert', async (t) => {
    const c = await checkout(t);
    const before = readFileSync(c.workflowPath, 'utf8');
    for (const action of S.REFINE_BATCH_ACTIONS) {
      strictEqual((await S.writeRefineBatch({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, action, passId: c.passId, rowId: 'F1', table: 't', env: AUTOPILOT_ENV(), host: 'claude' })).inert, true, action);
    }
    strictEqual(readFileSync(c.workflowPath, 'utf8'), before);
  });
});

for (const name of personas) {
  const Q = personaInfo(name);
  const SQ = await import(pathToFileURL(Q.path('scripts/state.mjs')).href);
  describe(`${name}: the CLI dispatches refine-batch`, () => {
    it('reads the row, table, reject and kept files, and refuses a malformed one', async (t) => {
      const repoRoot = tmpDir(t, `${name}-refine-batch-cli-`);
      await SQ.createWorkflow({ repoRoot, verb: 'refine', host: 'claude', persona: name, gitBaseline: { branch: 'test', head: '0'.repeat(40), status_digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' }, originalRequest: 'cli', env: noEnv(), workflowType: 'start' });
      const [workflowPath] = await SQ.listWorkflowFiles(repoRoot);
      const cli = (...args) => spawnSync(process.execPath, [Q.path('scripts/state.mjs'), ...args], { encoding: 'utf8', env: noEnv() });
      const runId = JSON.parse(cli('refine-run', '--workflow-path', workflowPath, '--action', 'start').stdout).run.id;
      const passId = JSON.parse(cli('refine-run', '--workflow-path', workflowPath, '--action', 'pass-open', '--run-id', runId).stdout).pass.id;
      const files = tmpDir(t, `${name}-refine-batch-files-`);
      const put = (n, text) => { writeFileSync(join(files, n), text); return join(files, n); };
      const batch = (...args) => cli('refine-batch', '--workflow-path', workflowPath, '--pass-id', passId, ...args);
      let r = batch('--action', 'begin', '--baseline', 'agent-copy');
      strictEqual(r.status, 0, r.stderr);
      r = batch('--action', 'row', '--row-file', put('bad.json', '{"id": "F1", "extra": 1}'));
      strictEqual(r.status, 1);
      match(r.stderr, /--row-file: .* is not \{"id"/);
      r = batch('--action', 'row', '--row-file', put('row.json', '{"id": "F1"}'));
      strictEqual(r.status, 0, r.stderr);
      r = batch('--action', 'present', '--table-file', put('table.md', '| F1 | fix | a → b |\n'));
      strictEqual(r.status, 0, r.stderr);
      r = batch('--action', 'decide', '--reject-files', put('typo.txt', 'F1\n'));
      strictEqual(r.status, 1);
      match(r.stderr, /unexpected flag --reject-files/);
      r = batch('--action', 'decide', '--reject-file', put('reject.txt', 'F1\n\n'), '--reject-file', put('none.txt', ''));
      strictEqual(r.status, 2);
      match(r.stderr, /--reject-file is given more than once/);
      r = batch('--action', 'decide', '--reject-file', put('reject.txt', 'F1\n\n'));
      strictEqual(r.status, 0, r.stderr);
      strictEqual(JSON.parse(r.stdout).run.rejected_batches, 1);
      r = batch('--action', 'rollback', '--restored', 'true', '--kept-unreviewed-file', put('kept.txt', '../out\n'));
      strictEqual(r.status, 1);
      match(r.stderr, /"\.\.\/out" .* is not a repository-relative path/);
      r = batch('--action', 'rollback', '--restored', 'true', '--kept-unreviewed-file', put('kept2.txt', ''));
      strictEqual(r.status, 0, r.stderr);
      strictEqual(JSON.parse(cli('refine-run-status', '--workflow-path', workflowPath).stdout).open_run.open_pass, null);
      ok(true);
    });
  });
}
