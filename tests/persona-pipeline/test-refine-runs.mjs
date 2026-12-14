// ADR-0073 Decision 1 (implementation note of 2026-12-06): the refine-run
// record. A pass settles once, keyed on its stable id, with a closed
// refine-verify attempt attached as evidence, so a rerun or a retry from a
// fresh text directory counts nothing more; the budget is two passes, a third
// only through the final-pass grant; a resume resets nothing, and a run that
// began before the record has its first settled pass as pass 1. The rules are
// held in process through the pure module, then through the function the CLI
// calls (writeRefineRun) on a real workflow file; one CLI call per persona
// covers the dispatcher's own branches.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, rejects, strictEqual, throws } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { personaInfo, personasFor } from './_personas.mjs';

const BASELINE = {
  branch: 'test',
  head: '0000000000000000000000000000000000000000',
  status_digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
};
const T0 = '2026-12-06T10:00:00Z';
const RUN = 'rr-20261206T100000Z-abcdef';
const at = (min) => `2026-12-06T10:${String(min).padStart(2, '0')}:00Z`;
const fixedRandom = (hex) => () => Buffer.from(hex, 'hex');
// A closed refine-verify attempt as the review record lists it: a launched
// run by default (a run id, registered at its dispatch), or one for which no
// run launched (created closed when recorded, with the reason why).
const NO_RUN_REASON_OF = { skipped: 'local-only', unavailable: 'peer-unavailable' };
const verify = (id, { outcome = 'concerns', registered = at(5), recorded = undefined, phase = 'refine', type = 'refine-verify', state = 'closed', noRun = false, reason = NO_RUN_REASON_OF[outcome], errorKind = undefined } = {}) => ({
  id, phase, type, state, ...(state === 'closed' ? { outcome } : {}), ...(errorKind === undefined ? {} : { error_kind: errorKind, reason: errorKind }),
  ...(noRun
    ? { tree_reason: 'no-launch', recorded_at: registered, ...(reason === undefined ? {} : { reason }) }
    : { run_id: id, tree_reason: 'not-isolated', ...(registered === null ? {} : { registered_at: registered }), ...(recorded === undefined ? {} : { recorded_at: recorded }) }),
});

const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_')));
const AUTOPILOT_ENV = () => ({ ...noEnv(), AGENTIC_AUTOPILOT: 'autopilot-20261206T100000Z-abcdef' });

for (const persona of personasFor('scripts/lib/refine-runs.mjs')) {
  const P = personaInfo(persona);
  const R = await import(pathToFileURL(P.path('scripts/lib/refine-runs.mjs')).href);
  const S = await import(pathToFileURL(P.path('scripts/state.mjs')).href);
  const raise = (fn, code) => throws(fn, (err) => err instanceof R.RefineRunError && err.code === code);
  const started = () => R.startRun(undefined, { now: T0, random: fixedRandom('abcdef') }).raw;

  // A run with `n` settled passes, in process; the third through the grant.
  function settled(n) {
    let raw = started();
    for (let i = 1; i <= n; i += 1) {
      if (i === 3) raw = R.grantFinalPass(raw, { runId: RUN }).raw;
      const opened = R.openPass(raw, { runId: RUN, now: at(i * 10) });
      raw = R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: `v${i}`, attempt: verify(`v${i}`, { registered: at(i * 10 + 1) }), now: at(i * 10 + 2) }).raw;
    }
    return raw;
  }

  describe(`${persona}: the refine-run record, in process`, () => {
    it('a start opens a run at zero, and a start while it is open resumes it', () => {
      const first = R.startRun(undefined, { now: T0, random: fixedRandom('abcdef') });
      strictEqual(first.changed, true);
      strictEqual(first.run.id, RUN);
      strictEqual(first.run.pass_count, 0);
      const again = R.startRun(first.raw, { now: at(1), ownerGate: 'refine-cap', random: fixedRandom('123456') });
      strictEqual(again.changed, false);
      strictEqual(again.resumed, true);
      strictEqual(again.run.id, first.run.id);
    });

    it('a pass keeps its id until it settles: a second open returns it', () => {
      const opened = R.openPass(started(), { runId: RUN, now: at(1) });
      strictEqual(opened.pass.id, `${RUN}.p1`);
      const again = R.openPass(opened.raw, { runId: RUN, now: at(2) });
      strictEqual(again.changed, false);
      strictEqual(again.pass.id, opened.pass.id);
      raise(() => R.openPass(opened.raw, { runId: RUN, now: at(2), recritiqueOnly: true }), 'open-pass-kind');
    });

    it('a write names the open run: a delayed call never acts on a newer one', () => {
      const first = R.endRun(started(), { runId: RUN, state: 'complete', now: at(1) }).raw;
      const newer = R.startRun(first, { now: at(2), random: fixedRandom('123456') });
      const NEWER = 'rr-20261206T100200Z-123456';
      strictEqual(newer.run.id, NEWER);
      // The first run's end, replayed: it ended complete already, and the newer run stays open.
      const replay = R.endRun(newer.raw, { runId: RUN, state: 'complete', now: at(3) });
      strictEqual(replay.already, true);
      strictEqual(R.projectRefineRuns(replay.raw).open_run.id, NEWER);
      raise(() => R.endRun(newer.raw, { runId: RUN, state: 'incomplete', now: at(3) }), 'ended');
      raise(() => R.openPass(newer.raw, { runId: 'rr-20261206T100000Z-ffffff', now: at(3) }), 'run-mismatch');
      raise(() => R.openPass(newer.raw, { now: at(3) }), 'bad-run-id');
    });

    it('a pass settles once: a rerun, or a retry with a fresh attempt, counts nothing more', () => {
      const opened = R.openPass(started(), { runId: RUN, now: at(1) });
      const once = R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: 'v1', attempt: verify('v1'), now: at(6) });
      strictEqual(once.counted, true);
      strictEqual(once.pass.number, 1);
      deepStrictEqual(once.pass.attempt, { id: 'v1', outcome: 'concerns' });
      const rerun = R.settlePass(once.raw, { passId: opened.pass.id, attemptId: 'v1', attempt: verify('v1'), now: at(7) });
      strictEqual(rerun.counted, false);
      strictEqual(rerun.already, true);
      strictEqual(rerun.changed, false);
      // A local-only retry from a fresh text directory records a new no-run
      // attempt; offered for the same pass, it counts nothing.
      const retry = R.settlePass(once.raw, { passId: opened.pass.id, attemptId: 'local-2', attempt: verify('local-2', { outcome: 'skipped', noRun: true }), now: at(8) });
      strictEqual(retry.counted, false);
      strictEqual(retry.run.pass_count, 1);
      match(retry.note, /settled earlier with attempt v1; local-2 counts nothing more/);
    });

    it('a synthesis that did not complete leaves the pass open; other evidence is refused', () => {
      const opened = R.openPass(started(), { runId: RUN, now: at(1) });
      const settle = (attempt) => () => R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: attempt?.id ?? 'x', attempt, now: at(9) });
      // A launched run that failed. `unavailable` with no kind that says its
      // peer never answered is not one the runner records.
      for (const outcome of ['failed', 'degraded', 'malformed', 'superseded', 'unavailable', 'skipped']) raise(settle(verify('v', { outcome })), 'not-counting');
      raise(settle(verify('v', { outcome: 'failed', errorKind: 'peer_timeout' })), 'not-counting');
      raise(settle(verify('v', { outcome: 'unavailable', errorKind: 'peer_timeout' })), 'not-counting');
      // A peer killed by a signal is reported as an invocation error even
      // after some output: it may have answered, so it is retried.
      raise(settle(verify('v', { outcome: 'unavailable', errorKind: 'peer_invocation_error' })), 'not-counting');
      for (const errorKind of ['peer_cli_not_found', 'peer_unauthenticated']) strictEqual(R.completedSynthesis(verify('v', { outcome: 'unavailable', errorKind })), true);
      for (const outcome of ['failed', 'passed']) raise(settle(verify('v', { outcome, noRun: true })), 'not-counting');
      // A skip with no reason given, or the owner's, made no synthesis; a
      // reason that does not match its outcome is not one either.
      for (const reason of ['unspecified', 'owner-skip', 'peer-unavailable']) raise(settle(verify('v', { outcome: 'skipped', noRun: true, reason })), 'not-counting');
      raise(settle(verify('v', { outcome: 'unavailable', noRun: true, reason: 'local-only' })), 'not-counting');
      raise(settle(verify('v', { outcome: 'skipped', noRun: true, reason: null })), 'not-counting');
      raise(settle(verify('v', { state: 'open' })), 'attempt-open');
      raise(settle(verify('v', { type: 'review' })), 'wrong-attempt');
      raise(settle(verify('v', { phase: 'critique' })), 'wrong-attempt');
      // Registered before the pass opened: an older attempt, a pre-record
      // pass's included, is not this pass's evidence.
      raise(settle(verify('v', { registered: '2026-12-06T09:59:59Z' })), 'stale-attempt');
      // A launched run with no registration recorded orders after nothing,
      // even when it closed after the pass opened.
      raise(settle(verify('v', { registered: null, recorded: at(6) })), 'stale-attempt');
      // A time the review record's shape accepts but no calendar holds.
      for (const odd of ['2026-99-01T11:00:00Z', '2026-12-32T11:00:00Z']) raise(settle(verify('v', { registered: odd })), 'stale-attempt');
      strictEqual(R.attemptBegan(verify('v', { registered: '2026-04-31T11:00:00Z' })), null);
      raise(settle(verify('v', { registered: '2026-12-06T09:59:59Z', noRun: true, outcome: 'skipped' })), 'stale-attempt');
      raise(settle(null), 'no-attempt');
      // A completed local-only synthesis counts, the peer not found before any run included.
      for (const outcome of ['skipped', 'unavailable']) {
        strictEqual(R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: 'l', attempt: verify('l', { outcome, noRun: true }), now: at(9) }).counted, true);
      }
    });

    it('an attempt listed before the pass opened is stale, even within the same second', () => {
      const opened = R.openPass(started(), { runId: RUN, now: at(1), afterAttempt: 'old' });
      const same = verify('older', { registered: at(1) });
      raise(() => R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: 'older', attempt: same, attemptOrder: ['older', 'old'], now: at(1) }), 'stale-attempt');
      raise(() => R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: 'old', attempt: verify('old', { registered: at(1) }), attemptOrder: ['older', 'old'], now: at(1) }), 'stale-attempt');
      strictEqual(R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: 'new', attempt: verify('new', { registered: at(1) }), attemptOrder: ['older', 'old', 'new'], now: at(1) }).counted, true);
      // The mark no longer listed (the review record dropped its oldest): the
      // second cannot order them, so only a later second counts.
      raise(() => R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: 'older', attempt: same, attemptOrder: ['older', 'new'], now: at(1) }), 'stale-attempt');
      strictEqual(R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: 'new', attempt: verify('new', { registered: at(2) }), attemptOrder: ['older', 'new'], now: at(2) }).counted, true);
      // A pass opened on an empty list has no mark: every attempt is newer.
      const bare = R.openPass(started(), { runId: RUN, now: at(1) });
      strictEqual(R.settlePass(bare.raw, { passId: bare.pass.id, attemptId: 'first', attempt: verify('first', { registered: at(1) }), attemptOrder: ['first'], now: at(1) }).counted, true);
    });

    it('an attempt is the evidence of one pass only', () => {
      const opened = R.openPass(settled(1), { runId: RUN, now: at(20) });
      raise(() => R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: 'v1', attempt: verify('v1', { registered: at(21) }), now: at(22) }), 'attempt-used');
    });

    it('the budget is two passes; a third opens only through the grant, which it spends', () => {
      const two = settled(2);
      raise(() => R.openPass(two, { runId: RUN, now: at(30) }), 'budget-spent');
      raise(() => R.grantFinalPass(settled(1), { runId: RUN }), 'grant-early');
      const granted = R.grantFinalPass(two, { runId: RUN });
      strictEqual(granted.run.final_grant, 'open');
      strictEqual(R.grantFinalPass(granted.raw, { runId: RUN }).changed, false);
      const final = R.openPass(granted.raw, { runId: RUN, now: at(30) });
      strictEqual(final.pass.final, true);
      const spent = R.settlePass(final.raw, { passId: final.pass.id, attemptId: 'v3', attempt: verify('v3', { registered: at(31) }), now: at(32) });
      strictEqual(spent.pass.number, 3);
      strictEqual(spent.run.final_grant, 'spent');
      raise(() => R.openPass(spent.raw, { runId: RUN, now: at(40) }), 'pass-limit');
      raise(() => R.grantFinalPass(spent.raw, { runId: RUN }), 'grant-spent');
    });

    it('a final pass rolled back leaves the grant open for its replacement (S3)', () => {
      const final = R.openPass(R.grantFinalPass(settled(2), { runId: RUN }).raw, { runId: RUN, now: at(30) });
      // S3's rollback: the final batch rejected entirely rolls its pass back.
      const passId = final.pass.id;
      let raw = R.beginBatch(final.raw, { passId, now: at(30), baseline: { kind: 'agent-copy' } }).raw;
      raw = R.recordRow(raw, { passId, now: at(31), rowId: 'F1' }).raw;
      raw = R.presentBatch(raw, { passId, now: at(32), table: '| F1 | fix |' }).raw;
      raw = R.decideBatch(raw, { passId, now: at(33), reject: ['F1'] }).raw;
      raw = R.finishRollback(raw, { passId, now: at(34) }).raw;
      const doc = JSON.parse(raw);
      strictEqual(doc.runs[0].passes[2].state, 'rolled-back');
      strictEqual(doc.runs[0].rejected_batches, 1);
      strictEqual(doc.runs[0].final_grant, 'open');
      const replacement = R.openPass(raw, { runId: RUN, now: at(40) });
      strictEqual(replacement.pass.id, `${RUN}.p4`);
      strictEqual(replacement.pass.final, true);
      const spent = R.settlePass(replacement.raw, { passId: replacement.pass.id, attemptId: 'v4', attempt: verify('v4', { registered: at(41) }), now: at(42) });
      strictEqual(spent.pass.number, 3);
      strictEqual(spent.run.final_grant, 'spent');
    });

    it('no pass opens while an owner gate is pending, and no new run starts on a pending refine-cap', () => {
      const run = started();
      for (const gate of ['refine-cap', 'recurring-finding', 'scope-routing']) raise(() => R.openPass(run, { runId: RUN, now: at(1), ownerGate: gate }), 'gate-pending');
      const ended = R.endRun(run, { runId: RUN, state: 'complete', now: at(2) }).raw;
      raise(() => R.startRun(ended, { now: at(3), ownerGate: 'refine-cap' }), 'gate-pending');
    });

    it('a run ends once; after an incomplete end a new run needs a critique since', () => {
      const run = settled(1);
      const open = R.openPass(run, { runId: RUN, now: at(20) });
      raise(() => R.endRun(open.raw, { runId: RUN, state: 'complete', now: at(21) }), 'pass-open');
      raise(() => R.endRun(run, { runId: RUN, state: 'complete', now: at(21), ownerGate: 'recurring-finding' }), 'gate-pending');
      const done = R.endRun(run, { runId: RUN, state: 'complete', now: at(21) });
      strictEqual(done.run.state, 'complete');
      strictEqual(R.endRun(done.raw, { runId: RUN, state: 'complete', now: at(22) }).already, true);
      raise(() => R.endRun(done.raw, { runId: RUN, state: 'incomplete', now: at(22) }), 'ended');
      // A new run after a complete one starts at zero.
      const next = R.startRun(done.raw, { now: at(23), random: fixedRandom('123456') });
      strictEqual(next.run.pass_count, 0);
      // The dedicated writer's incomplete end (S8) needs a critique before
      // the next budget.
      const cut = R.endRun(next.raw, { runId: next.run.id, state: 'incomplete', now: at(24) }).raw;
      raise(() => R.startRun(cut, { now: at(25), critiqueSince: () => false, random: fixedRandom('654321') }), 'needs-critique');
      strictEqual(R.startRun(cut, { now: at(25), critiqueSince: (iso) => iso === at(24), random: fixedRandom('654321') }).changed, true);
    });

    it('a re-critique-only pass records whether the re-critique converged, and a run does not complete on a no (K-2)', () => {
      const opened = R.openPass(started(), { runId: RUN, now: at(1), recritiqueOnly: true });
      strictEqual(opened.pass.recritique_only, true);
      raise(() => R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: 'v', attempt: verify('v'), now: at(6) }), 'needs-converged');
      const done = R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: 'v', attempt: verify('v'), converged: false, now: at(6) });
      deepStrictEqual(R.projectRefineRuns(done.raw).open_run.last_pass, {
        id: opened.pass.id, number: 1, final: false, recritique_only: true, attempt: { id: 'v', outcome: 'concerns' }, converged: false, settled_at: at(6),
      });
      raise(() => R.endRun(done.raw, { runId: RUN, state: 'complete', now: at(7) }), 'not-converged');
      // A record that says otherwise is refused on read too.
      const forged = JSON.parse(done.raw);
      Object.assign(forged.runs[0], { state: 'complete', ended_at: at(7) });
      match(R.refineRunsProblem(forged), /complete, but its last settled pass is a re-critique that did not converge/);
      const batch = R.openPass(done.raw, { runId: RUN, now: at(10) });
      raise(() => R.settlePass(batch.raw, { passId: batch.pass.id, attemptId: 'w', attempt: verify('w', { registered: at(11) }), converged: true, now: at(12) }), 'converged-not-recritique');
      const converged = R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: 'v', attempt: verify('v'), converged: true, now: at(6) });
      strictEqual(R.endRun(converged.raw, { runId: RUN, state: 'complete', now: at(7) }).changed, true);
    });

    it('a record this version cannot read is never overwritten, and a tampered record is refused', () => {
      for (const raw of ['not json', JSON.stringify({ v: 2, runs: [] })]) {
        strictEqual(R.projectRefineRuns(raw).state, 'unreadable');
        raise(() => R.startRun(raw, { now: T0 }), 'unreadable');
      }
      const doc = JSON.parse(settled(2));
      doc.runs[0].passes[1].number = 3;
      match(R.refineRunsProblem(doc), /number is not 2/);
      const third = JSON.parse(settled(2));
      third.runs[0].passes.push({ id: `${RUN}.p3`, state: 'open', opened_at: at(30), final: false, recritique_only: false });
      match(R.refineRunsProblem(third), /final is false, but 2 passes settled before it/);
      third.runs[0].passes[2].final = true;
      match(R.refineRunsProblem(third), /final pass with no final-pass grant/);
      // A time with the shape but no place in the calendar orders nothing,
      // so a record holding one is refused.
      for (const bad of ['2026-99-06T11:00:00Z', '2026-02-30T11:00:00Z']) {
        const odd = JSON.parse(settled(1));
        odd.runs[0].passes[0].opened_at = bad;
        match(R.refineRunsProblem(odd), /opened_at is not an ISO UTC time/);
      }
      strictEqual(R.projectRefineRuns(undefined).state, 'absent');
    });
  });

  describe(`${persona}: writeRefineRun on a workflow file`, () => {
    async function workflow(t) {
      const repoRoot = tmpDir(t, `${persona}-refine-runs-`);
      await S.createWorkflow({ repoRoot, verb: 'refine', host: 'claude', persona, gitBaseline: BASELINE, originalRequest: 'refine runs', env: noEnv() });
      const [workflowPath] = await S.listWorkflowFiles(repoRoot);
      return workflowPath;
    }
    // A closed attempt as the runner records one: launched (a run id), or with no run.
    // A launched one is registered at its dispatch (`registered`, else when
    // it closes); a no-run one is created closed, with its reason.
    const attemptOf = (workflowPath, id, { phase = 'refine', type = 'refine-verify', outcome = 'concerns', noRun = false, reason = NO_RUN_REASON_OF[outcome], errorKind = undefined, registered = undefined, now = new Date() } = {}) => S.recordReviewAttempt({
      workflowPath, env: noEnv(), now,
      attempt: {
        id, phase, type, state: 'closed', outcome, ...(noRun && reason !== undefined ? { reason } : {}),
        ...(errorKind === undefined ? {} : { error_kind: errorKind, reason: errorKind }),
        ...(noRun
          ? { tree: null, tree_reason: 'no-launch' }
          : { run_id: id, tree: null, tree_reason: 'not-isolated', registered_at: (registered ?? now).toISOString().replace(/\.\d{3}Z$/, 'Z') }),
      },
    });
    const write = (workflowPath, action, extra = {}) => S.writeRefineRun({ workflowPath, action, env: noEnv(), ...extra });

    it('a pre-record workflow starts at zero; its first settled pass is pass 1, and a retry counts nothing', async (t) => {
      const workflowPath = await workflow(t);
      // A refine-verify settled before the record existed: it is no pass's evidence.
      await attemptOf(workflowPath, 'before', { now: new Date('2026-12-06T09:00:00Z') });
      const run = await write(workflowPath, 'start', { now: new Date(T0) });
      strictEqual(run.run.pass_count, 0);
      const pass = await write(workflowPath, 'pass-open', { runId: run.run.id, now: new Date(at(1)) });
      await rejects(write(workflowPath, 'pass-settle', { passId: pass.pass.id, attemptId: 'before', now: new Date(at(2)) }), /began before pass/);
      await attemptOf(workflowPath, 'v1', { now: new Date(at(3)) });
      const once = await write(workflowPath, 'pass-settle', { passId: pass.pass.id, attemptId: 'v1', now: new Date(at(4)) });
      strictEqual(once.pass.number, 1);
      // The retry from a fresh text directory: another no-run attempt, offered for the same pass.
      await attemptOf(workflowPath, 'local-retry', { outcome: 'skipped', noRun: true, now: new Date(at(5)) });
      const before = readFileSync(workflowPath, 'utf8');
      const retry = await write(workflowPath, 'pass-settle', { passId: pass.pass.id, attemptId: 'local-retry', now: new Date(at(6)) });
      strictEqual(retry.counted, false);
      strictEqual(readFileSync(workflowPath, 'utf8'), before);
      const status = await S.readRefineRuns({ workflowPath });
      strictEqual(status.open_run.pass_count, 1);
      deepStrictEqual(status.open_run.passes, [pass.pass.id]);
    });

    it('a launched run whose peer never answered settles a pass on its local synthesis, as a no-run one does', async (t) => {
      const workflowPath = await workflow(t);
      const run = await write(workflowPath, 'start', { now: new Date(T0) });
      const pass = await write(workflowPath, 'pass-open', { runId: run.run.id, now: new Date(at(1)) });
      await attemptOf(workflowPath, 'timeout', { outcome: 'failed', errorKind: 'peer_timeout', now: new Date(at(2)) });
      await rejects(write(workflowPath, 'pass-settle', { passId: pass.pass.id, attemptId: 'timeout', now: new Date(at(3)) }), /failed from a launched run, not a completed synthesis/);
      // A finalize that left the reason empty records a skip that made no synthesis.
      await attemptOf(workflowPath, 'blank', { outcome: 'skipped', noRun: true, reason: 'unspecified', now: new Date(at(4)) });
      await rejects(write(workflowPath, 'pass-settle', { passId: pass.pass.id, attemptId: 'blank', now: new Date(at(5)) }), /not a completed synthesis/);
      // The peer CLI not found once the run launched: the synthesis was local.
      await attemptOf(workflowPath, 'absent', { outcome: 'unavailable', errorKind: 'peer_cli_not_found', now: new Date(at(6)) });
      strictEqual((await write(workflowPath, 'pass-settle', { passId: pass.pass.id, attemptId: 'absent', now: new Date(at(7)) })).counted, true);
      const second = await write(workflowPath, 'pass-open', { runId: run.run.id, now: new Date(at(8)) });
      await attemptOf(workflowPath, 'local', { outcome: 'unavailable', noRun: true, now: new Date(at(9)) });
      strictEqual((await write(workflowPath, 'pass-settle', { passId: second.pass.id, attemptId: 'local', now: new Date(at(10)) })).counted, true);
    });

    it('a pass opened in the second an earlier attempt began marks it, so only a later attempt settles the pass', async (t) => {
      const workflowPath = await workflow(t);
      const run = await write(workflowPath, 'start', { now: new Date(T0) });
      await attemptOf(workflowPath, 'old', { registered: new Date(at(1)), now: new Date(at(1)) });
      const pass = await write(workflowPath, 'pass-open', { runId: run.run.id, now: new Date(at(1)) });
      await attemptOf(workflowPath, 'new', { registered: new Date(at(1)), now: new Date(at(1)) });
      await rejects(write(workflowPath, 'pass-settle', { passId: pass.pass.id, attemptId: 'old', now: new Date(at(1)) }), /began before pass/);
      strictEqual((await write(workflowPath, 'pass-settle', { passId: pass.pass.id, attemptId: 'new', now: new Date(at(1)) })).counted, true);
    });

    it('a review record this reader cannot use opens no pass, and a settle names it', async (t) => {
      const workflowPath = await workflow(t);
      const run = await write(workflowPath, 'start', { now: new Date(T0) });
      const pass = await write(workflowPath, 'pass-open', { runId: run.run.id, now: new Date(at(1)) });
      await attemptOf(workflowPath, 'v1', { now: new Date(at(2)) });
      const text = readFileSync(workflowPath, 'utf8');
      writeFileSync(workflowPath, text.replace(/^review_attempts: .*$/m, () => `review_attempts: ${JSON.stringify(JSON.stringify({ v: 99, attempts: [] }))}`));
      await rejects(write(workflowPath, 'pass-settle', { passId: pass.pass.id, attemptId: 'v1', now: new Date(at(3)) }), /review attempts cannot be read .*later version/);
      writeFileSync(workflowPath, text);
      strictEqual((await write(workflowPath, 'pass-settle', { passId: pass.pass.id, attemptId: 'v1', now: new Date(at(3)) })).counted, true);
      writeFileSync(workflowPath, readFileSync(workflowPath, 'utf8').replace(/^review_attempts: .*$/m, () => 'review_attempts: "not json"'));
      // The settled pass still answers from its own record.
      strictEqual((await write(workflowPath, 'pass-settle', { passId: pass.pass.id, attemptId: 'v1', now: new Date(at(4)) })).already, true);
      await rejects(write(workflowPath, 'pass-open', { runId: run.run.id, now: new Date(at(5)) }), /review attempts cannot be read .*no pass opens/);
    });

    it('after an incomplete end, only a critique closed with a completed synthesis starts a new budget', async (t) => {
      const workflowPath = await workflow(t);
      const run = await write(workflowPath, 'start', { now: new Date(T0) });
      // S8's incomplete end, as its writer will leave the record.
      const text = readFileSync(workflowPath, 'utf8');
      const ended = R.endRun(S.parseWorkflowFile(text).frontmatter.refine_runs, { runId: run.run.id, state: 'incomplete', now: at(10) }).raw;
      writeFileSync(workflowPath, text.replace(/^refine_runs: .*$/m, () => `refine_runs: ${JSON.stringify(ended)}`));
      strictEqual((await S.readRefineRuns({ workflowPath })).last_ended.state, 'incomplete');
      await rejects(write(workflowPath, 'start', { now: new Date(at(11)) }), /no critique has run since/);
      await attemptOf(workflowPath, 'crit-failed', { phase: 'critique', type: 'review', outcome: 'failed', now: new Date(at(12)) });
      await rejects(write(workflowPath, 'start', { now: new Date(at(13)) }), /no critique has run since/);
      // Registered before the end, closed after it: it began before, and
      // brought nothing back.
      await attemptOf(workflowPath, 'crit-early', { phase: 'critique', type: 'review', outcome: 'concerns', registered: new Date(at(9)), now: new Date(at(13)) });
      await rejects(write(workflowPath, 'start', { now: new Date(at(13)) }), /no critique has run since/);
      // Another review type recorded under the critique phase is no critique.
      await attemptOf(workflowPath, 'crit-plan', { phase: 'critique', type: 'plan-verify', outcome: 'concerns', now: new Date(at(13)) });
      await rejects(write(workflowPath, 'start', { now: new Date(at(14)) }), /no critique has run since/);
      await attemptOf(workflowPath, 'crit', { phase: 'critique', type: 'review', outcome: 'concerns', now: new Date(at(14)) });
      strictEqual((await write(workflowPath, 'start', { now: new Date(at(15)) })).changed, true);
    });

    it('a pending owner gate stops a pass; the generic end takes complete only, and names its run', async (t) => {
      const workflowPath = await workflow(t);
      const run = await write(workflowPath, 'start', { now: new Date(T0) });
      await rejects(write(workflowPath, 'end', { state: 'complete' }), /needs --run-id/);
      // recurring-finding inside the run is refine-cap's own (test-refine-cap.mjs).
      await S.setAwaitingOwner({ workflowPath, host: 'claude', gate: 'scope-routing', pointer: 'x.md#y', env: noEnv() });
      await rejects(write(workflowPath, 'pass-open', { runId: run.run.id }), /owner gate scope-routing is pending/);
      await rejects(write(workflowPath, 'end', { runId: run.run.id, state: 'incomplete' }), /takes --state complete only/);
    });

    it(`under an autopilot run every action is ${P.capabilities.dispatch_target ? 'inert' : 'written: the persona is no autopilot subject'}`, async (t) => {
      const workflowPath = await workflow(t);
      const actions = [
        ['start', {}], ['pass-open', { runId: RUN }], ['pass-settle', { passId: `${RUN}.p1`, attemptId: 'v1' }], ['end', { runId: RUN, state: 'complete' }],
      ];
      if (P.capabilities.dispatch_target) {
        const before = readFileSync(workflowPath, 'utf8');
        for (const [action, extra] of actions) {
          strictEqual((await S.writeRefineRun({ workflowPath, action, env: AUTOPILOT_ENV(), host: 'claude', ...extra })).inert, true, action);
        }
        strictEqual(readFileSync(workflowPath, 'utf8'), before);
        // On Codex autopilot does not apply: the run is written, the host
        // named or read from AGENTIC_HOST as the lock reads it.
        strictEqual((await S.writeRefineRun({ workflowPath, action: 'start', env: { ...AUTOPILOT_ENV(), AGENTIC_HOST: 'codex' } })).changed, true);
        strictEqual((await S.writeRefineRun({ workflowPath, action: 'start', env: AUTOPILOT_ENV(), host: 'codex' })).changed, false);
      } else {
        strictEqual((await S.writeRefineRun({ workflowPath, action: 'start', env: AUTOPILOT_ENV(), host: 'claude' })).changed, true);
      }
    });

    it('the CLI dispatches refine-run and refine-run-status', async (t) => {
      const workflowPath = await workflow(t);
      const cli = (...args) => spawnSync(process.execPath, [P.path('scripts/state.mjs'), ...args], { encoding: 'utf8', env: noEnv() });
      const begun = cli('refine-run', '--workflow-path', workflowPath, '--action', 'start');
      strictEqual(begun.status, 0, begun.stderr);
      const runId = JSON.parse(begun.stdout).run.id;
      ok(R.isRefineRunId(runId));
      const bad = cli('refine-run', '--workflow-path', workflowPath, '--action', 'pass-open', '--run-id', runId, '--recritique-only', 'yes');
      strictEqual(bad.status, 1);
      match(bad.stderr, /--recritique-only must be 'true' or 'false'/);
      const opened = cli('refine-run', '--workflow-path', workflowPath, '--action', 'pass-open', '--run-id', runId);
      strictEqual(opened.status, 0, opened.stderr);
      const status = cli('refine-run-status', '--workflow-path', workflowPath);
      strictEqual(status.status, 0, status.stderr);
      strictEqual(JSON.parse(status.stdout).open_run.open_pass.id, `${runId}.p1`);
    });
  });
}
