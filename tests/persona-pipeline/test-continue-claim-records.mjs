// ADR-0074 Decision 4, item 3 (implementation note of 2026-12-09, B2): the
// continued-step budget and its claim, as the pure reducer decides them
// (persona-pipeline/files/scripts/lib/continuation-records.mjs, byte-copied to
// the orchestrator). Small: function calls only. The CLI that resolves the
// level, the executor, its liveness and the reconciliation facts, and writes
// under the workflow's lock, is held in test-continue-claim-cli.mjs.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, strictEqual, throws } from 'node:assert/strict';

import {
  abandonClaim,
  claimIdFor,
  claimState,
  decodeDocument,
  openOwnerBudget,
  progressEqual,
  releaseClaim,
  sameExecutor,
  takeClaim,
} from '../../persona-pipeline/files/scripts/lib/continuation-records.mjs';

const KEY = 'continue_claim';
const NOW = new Date('2026-12-09T05:00:00Z');
const LATER = new Date('2026-12-09T05:10:00Z');
const NEXT = { kind: 'verb', verb: 'critique', confidence: 'HIGH' };
const OTHER_NEXT = { kind: 'verb', verb: 'refine', confidence: 'HIGH' };
const fp = (starttime) => ({ kind: 'linux_proc_starttime', starttime, command: 'claude' });
const ME = { host: 'claude', session: 'sess-me', pid: 4242, fingerprint: fp('100') };
const THEM = { host: 'claude', session: 'sess-them', pid: 5151, fingerprint: fp('200') };
const BEFORE = { next: NEXT, tree: 'a'.repeat(40), evidence_digest: 'e'.repeat(64) };
const ID1 = claimIdFor(NOW, '0000aaaa');
const ID2 = claimIdFor(LATER, '0000bbbb');

const take = (raw, over = {}) => takeClaim(raw, {
  revision: 7, transition: 'verb:critique', next: NEXT, executor: ME, before: BEFORE, now: NOW, claimId: ID1, budgetLimit: 20, ...over,
});
const doc = (raw) => decodeDocument(KEY, raw).doc;

describe('takeClaim (ADR-0074 Decision 4, item 3)', () => {
  it('opens the budget with the declared default and takes the first slot', () => {
    const r = take(undefined);
    strictEqual(r.state, 'claimed');
    const d = doc(r.raw);
    deepStrictEqual(d.budget, { limit: 20, used: 1, opened_at: '2026-12-09T05:00:00Z', opened_by: 'default' });
    deepStrictEqual([d.claim.id, d.claim.revision, d.claim.transition, d.last], [ID1, 7, 'verb:critique', null]);
    deepStrictEqual(d.claim.executor, ME);
  });

  it('refuses to open a budget the runtime does not declare, and keeps a stored one without it', () => {
    strictEqual(take(undefined, { budgetLimit: null }).state, 'budget-undeclared');
    strictEqual(take(undefined, { budgetLimit: 0 }).state, 'budget-undeclared');
    const released = releaseClaim(take(undefined).raw, { claimId: ID1, executor: ME, outcome: 'done', now: LATER }).raw;
    const again = take(released, { budgetLimit: null, claimId: ID2 });
    deepStrictEqual([again.state, doc(again.raw).budget.used], ['claimed', 2]);
  });

  it('stops on a moved basis or an unreadable record, writing nothing', () => {
    const moved = take(undefined, { basisMoved: 'revision 8 is not 7' });
    deepStrictEqual([moved.state, moved.raw, moved.diagnostic], ['basis-moved', null, 'revision 8 is not 7']);
    const bad = take('{"v":2}');
    deepStrictEqual([bad.state, bad.raw], ['unreadable', null]);
  });

  it('keeps a live competing executor out, and one whose liveness cannot be judged', () => {
    const raw = take(undefined).raw;
    for (const liveness of ['live', 'unknown', null]) {
      const r = take(raw, { executor: THEM, liveness, claimId: ID2 });
      deepStrictEqual([r.state, r.raw], ['held', null]);
    }
  });

  it('replays the same step for its own executor while nothing was written since, and asks it to release before another step', () => {
    const raw = take(undefined).raw;
    // The claim's write gave revision 7: a retry now reads 7, and would write 8.
    const replay = take(raw, { claimId: ID2, revision: 8 });
    deepStrictEqual([replay.state, replay.raw, replay.reconcile, replay.claim.id], ['replay', null, true, ID1]);
    // Written since: the step is running, and the same session asking again is
    // another of its agents.
    const second = take(raw, { claimId: ID2, revision: 9 });
    deepStrictEqual([second.state, second.raw], ['held', null]);
    // A fact that keeps every step out stops a replay too, and a commit to
    // record admits the commit step alone.
    strictEqual(take(raw, { claimId: ID2, revision: 8, reconcileOpen: true }).state, 'reconcile-first');
    strictEqual(take(raw, { claimId: ID2, revision: 8, commitPending: true }).state, 'reconcile-first');
    strictEqual(take(raw, { transition: 'verb:refine', next: OTHER_NEXT, claimId: ID2 }).state, 'release-first');
    // The same token for another next step is another step.
    strictEqual(take(raw, { next: OTHER_NEXT, claimId: ID2 }).state, 'release-first');
  });

  it('takes over the same step once its executor is gone: a new id, the same slot, the old id abandoned', () => {
    const raw = take(undefined).raw;
    const r = take(raw, { executor: THEM, liveness: 'gone', claimId: ID2, now: LATER, revision: 9 });
    strictEqual(r.state, 'takeover');
    strictEqual(r.reconcile, true);
    const d = doc(r.raw);
    deepStrictEqual([d.claim.id, d.claim.revision, d.budget.used, d.last], [ID2, 9, 1, { id: ID1, ended_at: '2026-12-09T05:10:00Z', outcome: 'abandoned' }]);
    deepStrictEqual(d.claim.before, BEFORE);
    // The old executor's late release writes nothing: it reads its claim's end.
    const late = releaseClaim(r.raw, { claimId: ID1, executor: ME, outcome: 'done', now: LATER });
    deepStrictEqual([late.state, late.raw, late.outcome], ['replay', null, 'abandoned']);
    strictEqual(releaseClaim(r.raw, { claimId: ID2, executor: ME, outcome: 'done', now: LATER }).state, 'not-executor');
  });

  it('a takeover response lost: the new executor asking again gets a replay that still reconciles', () => {
    const raw = take(take(undefined).raw, { executor: THEM, liveness: 'gone', claimId: ID2 }).raw;
    const r = take(raw, { executor: THEM, claimId: claimIdFor(LATER, '0000cccc'), revision: 8 });
    deepStrictEqual([r.state, r.reconcile, r.claim.id], ['replay', true, ID2]);
  });

  it('another step after an interrupted one waits for its reconciliation, then abandons it and takes a slot', () => {
    const raw = take(undefined).raw;
    const other = { executor: THEM, liveness: 'gone', transition: 'verb:refine', next: OTHER_NEXT, claimId: ID2 };
    deepStrictEqual([take(raw, { ...other, reconcileOpen: true }).state, take(raw, { ...other, reconcileOpen: true }).raw], ['reconcile-first', null]);
    const r = take(raw, other);
    strictEqual(r.state, 'claimed');
    deepStrictEqual([doc(r.raw).budget.used, doc(r.raw).last.outcome, r.abandoned], [2, 'abandoned', ID1]);
  });

  it('budget reached across a resume: no new step, but the step holding the last slot is taken over', () => {
    let raw = take(undefined, { budgetLimit: 1 }).raw;
    strictEqual(doc(raw).budget.used, 1);
    const sameStep = take(raw, { executor: THEM, liveness: 'gone', claimId: ID2 });
    deepStrictEqual([sameStep.state, doc(sameStep.raw).budget.used], ['takeover', 1]);
    const otherStep = take(raw, { executor: THEM, liveness: 'gone', transition: 'verb:refine', next: OTHER_NEXT, claimId: ID2 });
    deepStrictEqual([otherStep.state, otherStep.raw], ['budget-reached', null]);
    raw = releaseClaim(raw, { claimId: ID1, executor: ME, outcome: 'done', now: LATER }).raw;
    strictEqual(take(raw, { claimId: ID2 }).state, 'budget-reached');
  });
});

describe('recovery and fencing', () => {
  it('a retry of a take whose answer was lost replays its claim, whatever basis it read', () => {
    const held = take(undefined).raw;
    const retry = take(held, { basisMoved: 'the publication digest moved', claimId: ID2, revision: 8 });
    deepStrictEqual([retry.state, retry.claim.id, retry.raw], ['replay', ID1, null]);
    strictEqual(take(held, { basisMoved: 'moved', executor: THEM, liveness: 'gone' }).state, 'basis-moved', 'another executor still compares the basis');
  });

  it('a peer run to settle keeps every step out, the interrupted step\'s own rerun included; a commit to record keeps out all but that rerun and a commit step', () => {
    const held = take(undefined).raw;
    const gone = { executor: THEM, liveness: 'gone', claimId: ID2, now: LATER };
    deepStrictEqual([take(held, { ...gone, reconcileOpen: true }).state, take(held, { ...gone, reconcileOpen: true }).raw], ['reconcile-first', null]);
    // A commit to record admits the commit step alone, whatever claim stands:
    // not the interrupted critique's rerun, nor another verb.
    strictEqual(take(held, { ...gone, commitPending: true }).state, 'reconcile-first');
    strictEqual(take(held, { ...gone, commitPending: true, transition: 'verb:refine', next: OTHER_NEXT }).state, 'reconcile-first');
    const COMMIT = { kind: 'commit', verb: null, confidence: 'HIGH' };
    const commitStep = take(held, { ...gone, commitPending: true, transition: 'commit', next: COMMIT });
    deepStrictEqual([commitStep.state, commitStep.abandoned], ['claimed', ID1]);
    const heldCommit = take(undefined, { transition: 'commit', next: COMMIT, before: { ...BEFORE, next: COMMIT } }).raw;
    strictEqual(take(heldCommit, { ...gone, commitPending: true, transition: 'commit', next: COMMIT }).state, 'takeover');
    // A commit next step admits a commit transition only.
    strictEqual(take(undefined, { commitPending: true, transition: 'verb:refine', next: COMMIT }).state, 'reconcile-first');
    strictEqual(take(held, { ...gone, commitPending: true, transition: 'verb:refine', next: COMMIT }).state, 'reconcile-first');
    // No claim held: facts read on the workflow still count.
    strictEqual(take(undefined, { reconcileOpen: true }).state, 'reconcile-first');
    strictEqual(take(undefined, { commitPending: true }).state, 'reconcile-first');
    strictEqual(take(undefined, { commitPending: true, transition: 'commit', next: { kind: 'commit', verb: null, confidence: 'HIGH' } }).state, 'claimed');
  });

  it('an abandon leaves a claim whose executor still runs; one gone or that cannot be judged ends', () => {
    const held = take(undefined).raw;
    // Retried after a later take, an abandon replays, as a release does.
    const ended = abandonClaim(held, { claimId: ID1, now: LATER, liveness: 'gone' }).raw;
    deepStrictEqual([abandonClaim(take(ended, { claimId: ID2, now: LATER }).raw, { claimId: ID1, now: LATER }).state], ['replay']);
    deepStrictEqual([abandonClaim(held, { claimId: ID1, now: LATER, liveness: 'live' }).state, abandonClaim(held, { claimId: ID1, now: LATER, liveness: 'live' }).raw], ['held', null]);
    strictEqual(abandonClaim(held, { claimId: ID1, now: LATER, liveness: 'unknown' }).state, 'abandoned');
    strictEqual(abandonClaim(held, { claimId: ID1, now: LATER, liveness: 'gone' }).state, 'abandoned');
  });

  it('an executor is one only in the clock its fingerprint was read in; a side read as none is compared by the rest', () => {
    const at = (clock, fingerprint = fp('100')) => ({ ...ME, fingerprint: { ...fingerprint, clock } });
    strictEqual(sameExecutor(at('b/t/p'), at('b/t/p')), true);
    strictEqual(sameExecutor(at('b/t/p'), at('b2/t/p')), false);
    strictEqual(sameExecutor(at('b/t/p', { kind: 'none' }), at('b/t/p')), true);
    strictEqual(sameExecutor(at('b/t/p', { kind: 'none' }), at('b2/t/p')), false);
    // A macOS boot time moves when the wall clock is set: the start read at
    // the fork tells the process.
    const mac = (clock, lstart) => at(clock, { kind: 'macos_lstart_command', lstart: 'sha256:x', command: 'sha256:y', pinned: { lstart, command: 'sha256:y' } });
    strictEqual(sameExecutor(mac('darwin-boot/1.0', 'Wed Dec  9 05:00:00 2026'), mac('darwin-boot/7.0', 'Wed Dec  9 05:00:00 2026')), true);
    strictEqual(sameExecutor(mac('darwin-boot/1.0', 'Wed Dec  9 05:00:00 2026'), mac('darwin-boot/1.0', 'Wed Dec  9 05:00:01 2026')), false);
    // A command line the process rewrote leaves it the same process.
    const rewritten = { ...mac('darwin-boot/1.0', 'Wed Dec  9 05:00:00 2026'), fingerprint: { ...mac('darwin-boot/1.0', 'Wed Dec  9 05:00:00 2026').fingerprint, pinned: { lstart: 'Wed Dec  9 05:00:00 2026', command: 'sha256:z' } } };
    strictEqual(sameExecutor(mac('darwin-boot/1.0', 'Wed Dec  9 05:00:00 2026'), rewritten), true);
  });

  it('a release retried after a later take replays the outcome it recorded', () => {
    const released = releaseClaim(take(undefined).raw, { claimId: ID1, executor: ME, outcome: 'done', now: NOW }).raw;
    const next = take(released, { claimId: ID2, now: LATER }).raw;
    const retry = releaseClaim(next, { claimId: ID1, executor: ME, outcome: 'done', now: LATER });
    deepStrictEqual([retry.state, retry.raw, retry.outcome], ['replay', null, 'done']);
  });

  it('a retry of the owner\'s open after a stop keeps the budget it opened', () => {
    const stopped = releaseClaim(take(undefined).raw, { claimId: ID1, executor: ME, outcome: 'stopped', now: NOW }).raw;
    const opened = openOwnerBudget(stopped, { limit: 20, now: NOW });
    strictEqual(opened.state, 'opened');
    const retry = openOwnerBudget(opened.raw, { limit: 20, now: LATER });
    deepStrictEqual([retry.state, retry.raw], ['kept', null]);
    // Opened in the same second as the stop: a take goes on.
    strictEqual(take(opened.raw, { claimId: ID2 }).state, 'claimed');
  });
});

describe('a stopped chain', () => {
  it('takes no new step after a stop, until the owner opens a budget after it', () => {
    const stopped = releaseClaim(take(undefined).raw, { claimId: ID1, executor: ME, outcome: 'done', after: { ...BEFORE }, now: LATER }).raw;
    const r = take(stopped, { claimId: ID2, now: LATER });
    deepStrictEqual([r.state, r.raw], ['chain-stopped', null]);
    strictEqual(take(releaseClaim(take(undefined).raw, { claimId: ID1, executor: ME, outcome: 'stopped', now: LATER }).raw, { claimId: ID2 }).state, 'chain-stopped');
    const opened = openOwnerBudget(stopped, { limit: 20, now: new Date('2026-12-09T05:20:00Z') }).raw;
    strictEqual(take(opened, { claimId: ID2, now: new Date('2026-12-09T05:21:00Z') }).state, 'claimed');
    // The fence is the budget's count, not the clock: a clock set back between
    // the stop and the owner's budget changes nothing.
    const early = new Date('2026-12-09T04:00:00Z');
    const openedEarly = openOwnerBudget(stopped, { limit: 20, now: early });
    strictEqual(openedEarly.state, 'opened');
    strictEqual(take(openedEarly.raw, { claimId: ID2, now: early }).state, 'claimed');
    deepStrictEqual([openOwnerBudget(openedEarly.raw, { limit: 20, now: early }).state], ['kept']);
    // A step released done, or a claim abandoned, does not stop the chain.
    const done = releaseClaim(take(undefined).raw, { claimId: ID1, executor: ME, outcome: 'done', after: { ...BEFORE, tree: 'f'.repeat(40) }, now: LATER }).raw;
    strictEqual(take(done, { claimId: ID2, now: LATER }).state, 'claimed');
    const abandoned = abandonClaim(take(undefined).raw, { claimId: ID1, now: LATER }).raw;
    strictEqual(take(abandoned, { claimId: ID2, now: LATER }).state, 'claimed');
  });
});

describe('releaseClaim', () => {
  const held = () => take(undefined).raw;

  it('ends the claim it names for its executor; a repeat replays the recorded outcome', () => {
    const r = releaseClaim(held(), { claimId: ID1, executor: ME, outcome: 'done', after: { ...BEFORE, tree: 'c'.repeat(40) }, now: LATER });
    deepStrictEqual([r.state, r.outcome], ['released', 'done']);
    deepStrictEqual(doc(r.raw).last, { id: ID1, ended_at: '2026-12-09T05:10:00Z', outcome: 'done' });
    strictEqual(doc(r.raw).claim, null);
    const again = releaseClaim(r.raw, { claimId: ID1, executor: ME, outcome: 'done', now: LATER });
    deepStrictEqual([again.state, again.outcome, again.raw], ['replay', 'done', null]);
  });

  it('records a done with no progress as stopped', () => {
    const r = releaseClaim(held(), { claimId: ID1, executor: ME, outcome: 'done', after: { ...BEFORE }, now: LATER });
    deepStrictEqual([r.state, r.outcome, doc(r.raw).last.outcome], ['no-progress', 'stopped', 'stopped']);
  });

  it('refuses another claim id, another executor, an outcome out of the set and an unreadable record', () => {
    strictEqual(releaseClaim(held(), { claimId: ID2, executor: ME, outcome: 'done', now: LATER }).state, 'not-held');
    strictEqual(releaseClaim(held(), { claimId: ID1, executor: THEM, outcome: 'done', now: LATER }).state, 'not-executor');
    strictEqual(releaseClaim(undefined, { claimId: ID1, executor: ME, outcome: 'done', now: LATER }).state, 'not-held');
    strictEqual(releaseClaim('nope', { claimId: ID1, executor: ME, outcome: 'done', now: LATER }).state, 'unreadable');
    throws(() => releaseClaim(held(), { claimId: ID1, executor: ME, outcome: 'finished', now: LATER }), /a claim ends/);
  });
});

describe('openOwnerBudget and abandonClaim', () => {
  it('opens a new budget after the budget was used up, keeping the last claim', () => {
    const used = releaseClaim(take(undefined, { budgetLimit: 1 }).raw, { claimId: ID1, executor: ME, outcome: 'done', now: LATER }).raw;
    const r = openOwnerBudget(used, { limit: 20, now: LATER });
    strictEqual(r.state, 'opened');
    deepStrictEqual(doc(r.raw).budget, { limit: 20, used: 0, opened_at: '2026-12-09T05:10:00Z', opened_by: 'owner' });
    strictEqual(doc(r.raw).last.id, ID1);
  });

  it('opens after a stop, keeps a running budget, and never opens over a held claim', () => {
    const stopped = releaseClaim(take(undefined).raw, { claimId: ID1, executor: ME, outcome: 'stopped', now: LATER }).raw;
    strictEqual(openOwnerBudget(stopped, { limit: 20, now: LATER }).state, 'opened');
    const done = releaseClaim(take(undefined).raw, { claimId: ID1, executor: ME, outcome: 'done', now: LATER }).raw;
    deepStrictEqual([openOwnerBudget(done, { limit: 20, now: LATER }).state, openOwnerBudget(done, { limit: 20, now: LATER }).raw], ['kept', null]);
    const held = take(undefined).raw;
    for (const liveness of ['live', 'unknown']) strictEqual(openOwnerBudget(held, { limit: 20, now: LATER, liveness }).state, 'held');
    strictEqual(openOwnerBudget(held, { limit: 20, now: LATER, liveness: 'gone', reconcileOpen: true }).state, 'reconcile-first');
    const r = openOwnerBudget(held, { limit: 20, now: LATER, liveness: 'gone' });
    deepStrictEqual([r.state, r.abandoned, doc(r.raw).last.outcome, doc(r.raw).claim], ['opened', ID1, 'abandoned', null]);
    strictEqual(openOwnerBudget(undefined, { limit: null, now: LATER }).state, 'budget-undeclared');
  });

  it('abandons the claim it names, whoever holds it', () => {
    const held = take(undefined).raw;
    strictEqual(abandonClaim(held, { claimId: ID2, now: LATER }).state, 'not-held');
    const r = abandonClaim(held, { claimId: ID1, now: LATER });
    deepStrictEqual([r.state, doc(r.raw).last.outcome], ['abandoned', 'abandoned']);
    strictEqual(abandonClaim(r.raw, { claimId: ID1, now: LATER }).state, 'replay');
  });
});

describe('claimState, sameExecutor, progressEqual, claimIdFor', () => {
  it('projects the record for a reader; an unreadable one leaves no budget', () => {
    deepStrictEqual(claimState(undefined).state, 'absent');
    const s = claimState(take(undefined).raw, { liveness: 'live' });
    deepStrictEqual([s.state, s.remaining, s.claim.id, s.liveness], ['current', 19, ID1, 'live']);
    deepStrictEqual([claimState('x').state, claimState('x').remaining], ['unreadable', 0]);
  });

  it('tells executors apart by session, pid and start time', () => {
    strictEqual(sameExecutor(ME, { ...ME }), true);
    strictEqual(sameExecutor(ME, { ...ME, session: 'other' }), false);
    strictEqual(sameExecutor(ME, { ...ME, pid: 1 }), false);
    strictEqual(sameExecutor(ME, { ...ME, fingerprint: fp('101') }), false);
    strictEqual(sameExecutor(ME, { ...ME, fingerprint: null }), false);
  });

  it('compares a step\'s progress by next step, tree and evidence', () => {
    strictEqual(progressEqual(BEFORE, { ...BEFORE }), true);
    strictEqual(progressEqual(BEFORE, { ...BEFORE, next: OTHER_NEXT }), false);
    strictEqual(progressEqual(BEFORE, { ...BEFORE, tree: 'f'.repeat(40) }), false);
    strictEqual(progressEqual(BEFORE, { ...BEFORE, evidence_digest: 'd'.repeat(64) }), false);
    // Evidence that could not be read, on either side, shows no progress.
    strictEqual(progressEqual(BEFORE, { ...BEFORE, next: null, evidence_digest: null }), true);
    strictEqual(progressEqual({ ...BEFORE, evidence_digest: null }, { ...BEFORE, tree: 'f'.repeat(40) }), true);
  });

  it('forms a claim id the record reads', () => {
    match(ID1, /^cs-20261209T050000Z-0000aaaa$/);
    throws(() => claimIdFor(NOW, 'XYZ'), /8 lowercase hex/);
  });
});
