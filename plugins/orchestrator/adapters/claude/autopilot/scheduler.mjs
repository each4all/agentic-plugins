// plugins/orchestrator/adapters/claude/autopilot/scheduler.mjs
//
// ADR-0067 Decision 6 — the scheduler of a run with lanes (`--lanes N`, N of
// 2 or more). driver.mjs starts the run as it starts a serial one (preflight,
// locks, the dead-run cleanup, the open-run record, the first landing report)
// and hands it here; a serial run never comes here.
//
// One turn: settle every step that ended (each is observed, verified and
// recorded before anything new starts, so a halt that came with a success in
// the same turn is handled first); pick up the parked lanes whose record
// changed or that the owner released; look at the macro from the driver's
// checkout; decide with `decideLanes`; park each lane the decision halts;
// start what may start — forced steps, then the driver's step (done,
// finalize), then the steps of lanes already started, then new lanes — up to
// N workers in flight; then wait for the next event: a step's end, a
// rate-limit event that changes the throttle, the throttle's reset, a signal,
// or the wake-up tick.
//
// Before each spawn a step reserves its budget (budget.mjs), a new lane passes
// the throttle (throttle.mjs), a lane is created once its first step is
// admitted (lanes.mjs), and the checks that read a checkout run on the
// checkout the step runs in, from a fresh look at it. A lane step is judged
// by its lane's fingerprint and its own gates (policy.mjs).
//
// ADR-0068 Decision 1 — a halt has a scope (policy.mjs `haltScope`). A lane
// halt (a gate, a judgment halt, a failed step or creation of that lane)
// parks its lane: it starts no new step, holds no capacity, and the other
// lanes go on. Each park is kept in the macro's records (parks.mjs) with the
// lane's fingerprint, so a relaunch or a crash never loses it, and a step
// that wrote nothing is never retried on an unchanged record. A parked lane
// is picked up again once its fingerprint changes (the owner cleared the
// gate, recorded a next step, moved the branch) or the owner releases it.
// Every 30 s a tick reads a cheap digest of what resolves a park (the
// lane's records, its child, its git HEAD, ref and index, the macro file)
// and wakes the loop once one changed and has stayed so for a whole interval
// (a gate resolution writes twice, seconds apart), so a lane is picked up
// without waiting for another lane's worker to end.
//
// ADR-0068 Decision 2 — a held subtask is left alone (hold-ops.mjs
// `holdGate`, read right before each action), its handoff completed at the
// loop's settlement boundary. A release is compared once before its lane
// steps, at the run's start, at each turn and before the run ends: equal
// consumes it and gives the lane back; different rejects it, and the lane
// parks until a new hold and release. The tick also watches the owner's hold
// records and retries each pending handoff.
//
// A run-wide halt — version drift, an exhausted budget, an invalidated plan
// approval, a gate on the macro, a halt that names no lane, the run's
// footing, a step outside every lane, a worker group that outlived SIGKILL —
// drains the run (W2): nothing new starts, the steps in flight end and are
// recorded (a commit still reports landing-ready), then halt.json records the
// halt, the open parks beside it, and one entry per lane, and the run exits 2.
// The run also ends, exit 2, when nothing is in flight and nothing can start:
// every remaining lane parked, waiting to land, or behind one of those; it
// first takes each parked lane's fingerprint again. SIGINT, SIGTERM and SIGHUP
// abort every worker group instead, during a drain too.
//
// What runs where: the loop itself, the policy, the budget, the throttle, the
// locks and the ledger run here, in process. Everything synchronous that
// reads or writes outside the driver runs in a child process (offloop.mjs),
// so that while it runs every worker's stream, timeout and abort, and every
// signal, are still served: a look, a lane's creation and removal, a prepared
// lane's baseline check, the landing-ready report and a peer run's
// cancellation. A lane-layer failure there is that lane's, never the run's:
// a creation that fails is the lane's halt (it parks, and the worktree it may
// have left stays, part of the lane's fingerprint), unless the run's footing
// failed in it; a removal that fails keeps the lane. The reconciliation
// before the loop runs in process, with no worker in flight.
//
// A task's group is held as a worker's is: it goes on the macro lock and on
// the lock of the checkout it acts in before it has its input, it is emptied
// and confirmed empty before its entries and the caller's locks go, and one
// that outlives SIGKILL keeps the run's locks. On an interrupt the tasks that
// only read (a look, a baseline fetch, the landing report) are killed at once;
// a lane's creation or removal or a peer cancellation already under way gets
// a short bound to finish (offloop.mjs, INTERRUPT_BOUND_MS); after it no lane
// is created or removed, no landing report runs, and the look that settles a
// step runs without its fetch.
//
// No lane is left without its step (Decision 5): an admission that refuses
// after it created its lane removes that lane at once, and before the run
// ends — any end but an interrupt or a crash — every lane it created that no
// step used is removed, except a parked one (ADR-0068 Decision 1, item 5). An
// interrupted run keeps its lanes.

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { createBudget } from './budget.mjs';
import { holdLane, laneGitDir, laneHome, lanePath, reconcileLanes, refTip, stepPlacement } from './lanes.mjs';
import { deliverAtBoundary, rebindDue, stillHeldDetail } from './rebind-boundary.mjs';
import {
  admissionRecheck, applicationLine, applyAtBoundary, countDeferral, DEFER_STATES, deferredHaltDetail, INSTRUCT_DEFER_TRIES, instructedStep, instructionEvent,
  forcedStepRefusal, instructionLedger, instructionsDue, instructionsKey, instructionsWatch, launchEntries, launchPending, pendingInstructionSteps, stepApplication,
} from './instruct-boundary.mjs';
import { instructionsDigest, readInstructions } from '../../../scripts/lib/instructions.mjs';
import {
  appendLaneEvent, appendStep, LockHeldError, processFingerprint, relaunchCommand, releaseCommand, workerStreamPath, writeRun,
} from './ledger.mjs';
import { createTaskRunner, offLoop as defaultOffLoop } from './offloop.mjs';
import {
  deletePark, newRecordId, PARK_SCHEMA, parkPath, readPark, readParks, retiring, stepVerdict, writePark,
} from './parks.mjs';
import { describeOperations, holdStateOf, listRecordIds, openOperations, recordPath, withHoldsLock } from '../../../scripts/lib/holds.mjs';
import {
  branchLane, compareRelease, completeHandoff, finishConsumption, holdGate, orphanStale, repairHoldFence, retireSubtaskHolds, sweepDeadExclusions,
} from '../../../scripts/lib/hold-ops.mjs';
import { parseWorkflowFile } from '../../../scripts/state.mjs';
import {
  afterUnread, checkoutProblem, compareKept, consensusProposals, decideLanes, fingerprint, forcedForLanes, haltScope,
  laneFingerprint, stepModel, PARK_FINGERPRINT_VERSION, parkFingerprint, peersOnlyProgress, proposalsAtEnd, renderStep, reviewOutcomesText, reviewResolutionText, stepEvidence,
  RUN_WIDE_REASONS, STEP_KINDS, settledStill, verifyStep, waitingToLand,
} from './policy.mjs';
import { driftOf, PLUGINS, resolveRoots } from './roots.mjs';
import { checkEnvOf, noteGateStep, personaEnvOf, requestKnownIn, selectionBase, suiteArgvOf, verifyFacts } from './verify-run.mjs';
import { lingerReason, lingers, readyOf, workerEnv } from './worker.mjs';
import {
  applyRateLimitEvent, createThrottleState, gateNewLane, judgeThrottle, throttleSnapshot, throttleText,
} from './throttle.mjs';

// How long a wait for the throttle's reset at `sec` (Unix seconds) sleeps
// before the run decides again: a second past the reset, and never past the
// longest delay setTimeout holds (a longer one fires at once). A reset may be
// days off (a seven-day window), and a run has no deadline: the wait is slept
// in pieces, each wake-up deciding again.
const MAX_TIMER_MS = 2 ** 31 - 1;
export const resetDelayMs = (sec, nowMs) => Math.min(Math.max(0, sec * 1000 - nowMs) + 1000, MAX_TIMER_MS);

// ADR-0068 Decision 1, item 6 — how often a run with lanes reads its wake
// sources. A parked lane is picked up once what changed has stayed unchanged
// for one whole interval: a gate's resolution clears the gate, then records
// the next step, seconds apart, and the driver must not step a lane between
// the two.
export const WAKE_INTERVAL_MS = 30_000;

/**
 * ADR-0068 Decision 1, item 9 — the closed vocabulary of a lane's `state` in
 * halt.json, run.json and the final report; `note` keeps the detail.
 */
export const LANE_STATES = Object.freeze(['active', 'parked', 'held', 'waiting-to-land', 'removed', 'kept', 'creation-failed', 'not-created', 'halted']);
const NOTE_STATES = Object.freeze({
  created: 'active', adopted: 'active', prepared: 'active', resumed: 'active', 'created, not used': 'active',
  removed: 'removed', 'removed (no step used it)': 'removed', 'creation failed': 'creation-failed', 'never created': 'not-created',
  halted: 'halted',
});
export function laneState(entry, { parked = false } = {}) {
  // ADR-0068 Decision 2, item 11 — the owner's lane: held, its handoff done or
  // pending, its records unreadable, or its release not compared yet. A
  // rejected release parks its lane, and is `parked`.
  if (entry.held) return 'held';
  if (parked) return 'parked';
  if (entry.waiting) return 'waiting-to-land';
  const note = entry.note ?? null;
  if (note === null) return entry.path ? 'active' : 'not-created';
  if (note.startsWith('kept')) return 'kept';
  return NOTE_STATES[note] ?? 'active';
}

// A file's identity and size and time, for the wake digest: no content is read.
const statKey = (f) => {
  if (typeof f !== 'string') return '-';
  try {
    const s = statSync(f);
    return `${s.ino}:${s.size}:${s.mtimeMs}`;
  } catch (e) {
    return e?.code ?? 'error';
  }
};
const textOf = (f) => {
  try { return readFileSync(f, 'utf8').trim(); } catch { return '-'; }
};

const canonical = (p) => {
  try { return realpathSync(p); } catch { return resolve(p); }
};

// A spawn that threw: the step ends there, and is charged as a spawn error is
// (its whole reservation, since it reported no cost).
function spawnFailure(e, sessionId) {
  return {
    sessionId, exitCode: null, signal: null, spawnError: e?.message ?? String(e), aborted: null, abortReason: null,
    abortDetail: null, timeoutSec: null, lastResult: null, report: null, costUsd: null, turns: 0, model: null,
    plugins: null, peakCtx: 0, contextWindow: null, peakPct: null, denials: [], stderrTail: '', rawTruncated: false,
    rateLimit: null, groupTeardown: 'empty', pgid: null,
  };
}

// A halt from the policy ({outcome, reason, …}), the lane layer ({reason,
// detail, subtaskId}) or the throttle, in one shape.
const asHalt = (h, extra = {}) => ({ outcome: 'halt', ...h, ...extra });
const DONE_KINDS = new Set(['done', 'done-no-commit']);

// Why a look cannot list the peer runs a step on subtask `id` left pending,
// or null: the macro or the claims could not be read, or the subtask's child
// was not read as the child it records. Only a child read as itself lists its
// peers — active or archived with its linkage, or none recorded yet (the
// claims then hold any workflow of the subtask) — so every other state is
// unlisted, a new one included: a child that could not be read, two archived
// files, a recorded child in no home the run reads (`missing`), another
// workflow on its branch (`linkage-mismatch`). newPendingRuns finds nothing in
// what was not read, and nothing found is not nothing pending.
const LISTED_CHILD = new Set(['active', 'archived', 'unrecorded']);
export function peersUnlisted(view, id) {
  if (!id) return null;
  if (view.lookError) return `the look failed: ${view.lookError}`;
  if (view.macroLookupError) return `the macro could not be read: ${view.macroLookupError}`;
  if (view.claimsError) return `the engineer workflows that claim the macro could not be listed: ${view.claimsError}`;
  const child = view.children?.[id];
  if (child && !LISTED_CHILD.has(child.location)) {
    const why = child.location === 'missing' ? `${child.workflow_id ?? 'the workflow it records'} is in no home the run reads`
      : child.location === 'linkage-mismatch' ? `the workflow read for it is not the child it records (${child.detail ?? 'its linkage differs'})`
        : child.detail ?? child.location;
    return `subtask ${id}'s engineer workflow could not be read: ${why}`;
  }
  return null;
}

// Why a look that does not list a subtask that waited cannot say it stopped
// waiting, or null when it reads that it did: the subtask is no longer in
// progress, its engineer workflow is active again (a new attempt) or closed
// with no commit, or its pull request merged. Anything else — a workflow that
// could not be read, a landing check that failed or refused (gh unavailable,
// for one) — is no answer, and the subtask keeps its place.
function waitingUnread(view, id) {
  const s = (view.macro?.fm?.plan?.subtasks ?? []).find((x) => x?.id === id);
  if (s?.status !== 'in_progress') return null;
  const child = view.children?.[id];
  if (child?.location === 'active') return null;
  if (child?.location !== 'archived') return `subtask ${id}'s engineer workflow could not be read${child?.detail ? ` (${child.detail})` : ''}`;
  if (child.current_phase === 'close-complete') return null;
  const landing = view.landing?.[id];
  if (landing?.ok === true) return null;
  if (!landing || landing.error) return `subtask ${id}'s landing could not be checked${landing?.error ? ` (${landing.error})` : ''}`;
  return `subtask ${id}'s landing check answered ${landing.reason ?? 'no reason'}${landing.detail ? ` (${landing.detail})` : ''}`;
}

// The subtasks a look reads as landed since a lane it keeps was judged: any
// whose pull request merged and that is not yet recorded completed, listed
// before or not (its landing check may have failed until now), and one that
// waited (`departed`) and leaves recorded completed with its commit. The
// integration branch has moved past the tip an earlier look judged a branch
// against. A completion with no commit lands nothing.
function landingsSeen(view, departed) {
  return (view.macro?.fm?.plan?.subtasks ?? []).filter((s) => s?.id != null && (
    (s.status === 'in_progress' && view.landing?.[s.id]?.ok === true)
    || (departed.has(s.id) && s.status === 'completed' && typeof s.commit === 'string' && s.commit !== '')
  )).map((s) => s.id);
}

// A waiting subtask whose freshness the run cannot confirm: the tip it was
// judged against stays, its commands go.
const unknownSync = (w, detail) => ({ ...w, sync: { state: 'unknown', base_commit: w.sync?.base_commit ?? null, detail, commands: [], note: null } });

/**
 * The waiting subtasks a look lists, with the commit, freshness and overlap
 * `report` (the landing-ready report, or null) found for each: `withheld`
 * marks one an unfetched look could not call ready. One the report does not
 * list keeps no freshness.
 */
export function landingFactsOf(list, report) {
  if (!report || list.length === 0) return list;
  return list.map((w) => {
    const e = report.entries.find((x) => x.subtaskId === w.subtaskId);
    return { ...w, commit: e?.commit ?? null, sync: e?.sync ?? null, ...(e?.overlap ? { overlap: e.overlap } : {}), ...(e?.withheld ? { withheld: true } : {}) };
  });
}

/**
 * What a look lists waiting, for `reconcileWaiting` (C128): nothing when it
 * failed or could not read the macro; with `report`'s facts when that report
 * was made from this look (`reported`); otherwise marked `unreported`, since
 * another look's report does not speak for it.
 */
export function foundWaiting(view, reported, report) {
  const found = view.lookError || view.macroLookupError ? [] : waitingToLand(view);
  return reported ? landingFactsOf(found, report) : found.map((w) => ({ ...w, unreported: true }));
}

/**
 * The subtasks waiting to land after a look (docket C128), each with a
 * freshness: the report the run ends with lists them, and the owner acts on
 * it. Every look the run takes goes through here — the first look's report,
 * each look of the run's loop, each step's look as it settles, a drain's last
 * look, the look the run's end takes for its proposals — so the list is
 * always the latest observation the run holds, and a subtask once known to
 * wait is never dropped by a look that could not read it. `found` is what the
 * look lists waiting, with the report's facts (empty when the look failed). A
 * subtask that waited before leaves only when the look reads that it stopped
 * waiting (`waitingUnread`); otherwise — the whole look failed, the macro,
 * its engineer workflow or its landing check could not be read — it keeps
 * its place, `unknown`. One the look found with no freshness (its report
 * failed) is `unknown` too. A look adds nothing to what it could not judge:
 * one its report withheld (not fetched in that look) keeps the freshness it
 * had at the same commit, and a look that had no report of its own
 * (`unreported`: the end's look for its proposals, a look an interrupt or an
 * error cut off before its report) keeps every entry as it was listed, and
 * lists what it newly found waiting `unknown` — another look's report never
 * speaks for it. Neither keeps a `ready` past a landing it saw itself
 * (`landingsSeen`: a merged pull request not yet recorded completed, or a
 * subtask that waited and leaves completed with its commit): the integration
 * branch has moved past the tip that `ready` was judged against, so each
 * `ready` such a look would keep is `unknown` instead, and a look that fetches
 * judges it again; a `needs-sync` stands, since a branch behind the old tip is
 * behind the new one too. A failure to read the macro's readiness is none of these:
 * the look still reads every subtask.
 */
export function reconcileWaiting(previous, view, found) {
  const whole = view.lookError ?? (view.macroLookupError ? `the macro could not be read: ${view.macroLookupError}` : null);
  const failed = (w, why) => unknownSync(w, `the run's last look failed (${why})`);
  const before = new Map(previous.map((w) => [w.subtaskId, w]));
  const listed = new Set(found.map((w) => w.subtaskId));
  const kept = [];
  const departed = new Set();
  for (const w of previous) {
    if (listed.has(w.subtaskId)) continue;
    const why = whole ?? waitingUnread(view, w.subtaskId);
    if (why) kept.push(failed(w, why));
    else departed.add(w.subtaskId);
  }
  const landed = landingsSeen(view, departed);
  // What this look keeps from an earlier one (it judged nothing new itself).
  const keep = (w) => (landed.length && w.sync?.state === 'ready'
    ? unknownSync(w, `subtask${landed.length > 1 ? 's' : ''} ${landed.join(', ')} landed after the look that judged it ready, and this look did not fetch`)
    : w);
  const now = found.map(({ withheld, unreported, ...w }) => {
    const p = before.get(w.subtaskId);
    if (unreported) return p ? keep(p) : unknownSync(w, 'no report was made for the look that found it');
    if (withheld && p?.sync && w.commit && p.commit === w.commit) return keep({ ...w, sync: p.sync });
    return w.sync ? w : failed(w, 'its landing report did not complete');
  });
  return [...now, ...kept];
}

/**
 * C128 — the list a run ends with when it ends without its last look (an
 * interrupt, an error): nothing it lists can be confirmed, so every entry is
 * `unknown`, and the next run's first look reports each again.
 */
export function endedUnlooked(waiting, why) {
  return waiting.map((w) => unknownSync(w, `the run ended before its last look (${why})`));
}

// The look's view with the subtask's child kept only when it was read as the
// child the subtask records: a workflow read in its place (linkage-mismatch)
// is not the step's, so the step's peer cancellation never takes its runs.
// The claims still give every workflow that names the subtask, and what is
// left unlisted keeps the open-run record for the cleanup, which cancels
// only the peers that name the run.
export function ownChildOnly(view, id) {
  const child = id ? view?.children?.[id] : null;
  if (!child || LISTED_CHILD.has(child.location)) return view;
  const { [id]: _notTheStep, ...children } = view.children;
  return { ...view, children };
}

// What a failed step's peer cancellation leaves, in the serial run and in a
// lane alike: the verdict's detail names the peers cancelled, those whose
// cancellation did not go through, and why the step's pending runs could not
// be listed (`unlisted`, peersUnlisted's answer). `keep` is true when any of
// them may still run: the run then keeps its open-run record, so the next
// run's cleanup (or stop) cancels the peers that name it.
export function peerCancellationOutcome(verdict, cancelled, unlisted) {
  const done = cancelled.filter((x) => x.exit === 0).map((x) => x.run_id);
  const open = cancelled.filter((x) => x.exit !== 0).map((x) => x.run_id);
  let { detail } = verdict;
  if (done.length) detail = `${detail}; cancelled the step's pending peer run(s) ${done.join(', ')}`;
  if (open.length) detail = `${detail}; could not cancel the step's pending peer run(s) ${open.join(', ')}, so the run keeps its open-run record for the next run's cleanup`;
  if (unlisted) detail = `${detail}; the step's pending peer runs could not be listed (${unlisted}), so the run keeps its open-run record for the next run's cleanup`;
  return { verdict: { ...verdict, detail }, keep: open.length > 0 || Boolean(unlisted) };
}

// C127 — what settling a step's abandoned peers leaves (driver.mjs
// settleAbandonedPeers), in the serial run and in a lane alike. Settled runs
// pass. A run whose cancellation did not go through may still run: the run
// keeps its open-run record (`keep`), as on the failure path. A run that was
// not settled (a completed answer no synthesis took, a refusal) keeps its
// pending row, which the policy halts on until it is settled. Either halts
// the step for the owner, with the command to run; so does a run the look
// listed twice (`conflicts`), which was neither cancelled nor settled.
// The engineer peer-runner command a halt names for the owner to run by hand.
const shellWord = (x) => (/^[\w@%+=:,./-]+$/.test(x) ? x : `'${String(x).replace(/'/g, "'\\''")}'`);
export function peerRunnerCommand(roots, args) {
  return ['node', join(roots.engineer, 'scripts', 'peer-runner.mjs'), ...args].map(shellWord).join(' ');
}

const resultText = (r) => (r && typeof r === 'object' ? (r.reason ?? r.status ?? JSON.stringify(r)) : String(r ?? 'no answer'));
export function peerSettlementOutcome(settlements, conflicts = []) {
  const parts = [];
  let keep = conflicts.length > 0;
  for (const x of settlements) {
    if (x.cancel?.exit !== 0) {
      keep = true;
      parts.push(`peer run ${x.run_id} could not be cancelled (${resultText(x.cancel?.result)}), so the run keeps its open-run record for the next run's cleanup${x.command ? `: ${x.command}` : ''}`);
    } else if (x.settle?.exit !== 0) {
      parts.push(`peer run ${x.run_id} on ${x.workflow_id ?? x.workflow_path} was not settled (${resultText(x.settle?.result)}); its pending row stays, and the run halts on it until it is settled${x.command ? `: ${x.command}` : ''}`);
    }
  }
  if (conflicts.length) parts.push(`${conflicts.join('; ')}, so it was neither cancelled nor settled and the run keeps its open-run record`);
  const verdict = parts.length
    ? { outcome: 'halt', reason: 'owner-choice', detail: `the step finished on its report and left peer runs it had not collected: ${parts.join('; ')}` }
    : null;
  return { verdict, keep };
}

// A step closed on its report whose look cannot list its peers: they may be
// among the tasks it abandoned, so the run halts and keeps its record.
export function reportClosePeersUnlisted(unlisted, id) {
  return {
    outcome: 'halt', reason: 'owner-choice', subtaskId: id ?? null,
    detail: `the step finished on its report with background tasks pending, and its peer runs could not be listed (${unlisted}), so the run keeps its open-run record for the next run's cleanup`,
  };
}

// The step line's note of a close on a report: the tasks it abandoned.
export function abandonedText(w) {
  if (w.reportEof !== true) return '';
  const names = (w.abandonedBackground ?? []).map((t) => t.task_id ?? '?');
  return ` closed-on-report${names.length ? ` abandoned=${names.join(',')}` : ''}${w.reportTeardown ? ` (${w.reportTeardown})` : ''}`;
}

/**
 * Run the macro with lanes until it completes, halts or is interrupted.
 * Resolves to the exit code `c.finish` returns.
 *
 * @param c  what driver.mjs's start resolved: { repoRoot, options, env, out, now, roots, pinned, remotes,
 *           stateRoot, token, record, runId, runDir, run, mainRoot, macroId, view (observed under the locks),
 *           driverLock, macroLock, locks (the run's lock handles: a lane's lock joins them while it is held),
 *           finish(status, d, lanes), markLingering(), keepOpenRecord(), setLastSessionId(id),
 *           reportLanding(view, seq, runTask) (a promise: the report runs in a child, through runTask),
 *           landing(), interrupted(), onInterrupt(fn), groupsInFlight(fn) (fn lists the groups the
 *           driver's exit kills), observeAsync(args, { offLoop }), offLoop (offloop.mjs's, a test seam),
 *           startWorker, terminateGroup, helpers: { provenanceProblem, newPendingRuns, newPendingTargets },
 *           test seams: wakeIntervalMs (WAKE_INTERVAL_MS), quietMs (how long a parked lane's digest stays
 *           unchanged before it is judged; the wake interval by default), laneBusy(id, view) (whether a
 *           persona operation is open in the lane; by default, the child's operation entries and the
 *           macro's operation records, holds.mjs openOperations), busyWaitMs (how long a run with nothing
 *           running waits on lanes laneBusy holds back before it ends; the step timeout by default),
 *           resolveRoots (the drift check),
 *           scratch: the run's temporary root (scratch.mjs: stepDir, checkDir, make, release), or absent,
 *           stallOf({ seq, lane, subtaskId }) => { stall, onStall }: the run's stall detector for a step
 *           (driver.mjs, ADR-0068 Decision 3) }
 */
export async function runLanes(c) {
  const { repoRoot, options, env, out, now, roots, pinned, stateRoot, runId, runDir, run, macroId, record, mainRoot } = c;
  // ADR-0068 Decision 4 — the driver's publications (driver.mjs): each event
  // beside the record it points at. A halt is published once run.json records
  // it, by a drain as it is met or by the driver's finish for the halt that
  // ends the run, once by what it says: the owner's interrupt once, any other
  // once per reason and lane. A release once per release id.
  const pub = c.publish ?? { emit: () => {}, halt: () => {}, stepEnd: () => {}, stepFailed: () => {}, lanesFile: join(runDir, 'lanes.jsonl') };
  const publishedHalts = new Set();
  const publishHalt = (h) => {
    const key = h.reason === 'interrupted' ? 'interrupted' : `${h.reason}\0${h.subtaskId ?? ''}`;
    if (publishedHalts.has(key)) return;
    publishedHalts.add(key);
    pub.halt(h);
  };
  const publishedReleases = new Set();
  // A release a crash left part way (its comparison recorded, its park's
  // end not done; or rejected) is recorded here first when this run finishes
  // it, so its line points at a lane event of this run.
  const publishRelease = (id, holdId, releaseId, verdict, { recovered = false } = {}) => {
    if (publishedReleases.has(releaseId)) return;
    publishedReleases.add(releaseId);
    if (recovered) appendLaneEvent(runDir, { event: 'released', subtask_id: id, hold_id: holdId ?? null, release_id: releaseId, verdict, recovered: true, run_id: runId, at: at() });
    pub.emit('lane-released', { hold_id: holdId ?? null, release_id: releaseId, verdict, pointer: pub.lanesFile }, id);
  };
  // A resumption's cause, a code each caller names (ADR-0068 Decision 4, item
  // 3): `record-changed`, `release` (bare, consumed, or one before its park
  // was recorded), `hold-ended` (its hold ended without one), `forced`. Never
  // read from the lanes.jsonl wording, which a reword would change silently;
  // a code outside the set is refused by the writer and counted.
  const publishResumed = (id, cause) => pub.emit('lane-resumed', { cause, pointer: pub.lanesFile }, id);
  // No look the run takes refreshes an index (ADR-0068 Decision 1, item 6):
  // the wake digest reads a parked lane's index, and the run's own looks must
  // not wake it.
  const lookEnv = { ...env, GIT_OPTIONAL_LOCKS: '0' };
  const N = options.lanes;
  const home = laneHome(repoRoot);
  const commonDir = home.problem ? null : join(home.mainRoot, '.git');
  const baseline = c.view.macro?.fm?.git_baseline?.branch ?? null;
  const wakeMs = c.wakeIntervalMs ?? WAKE_INTERVAL_MS;
  const quietMs = c.quietMs ?? wakeMs;
  // ADR-0068 Decision 2, item 7 — a persona operation open in the lane: the
  // child's entries and the records under the macro's ops directory, read
  // fresh (an operation that writes nothing for a long while is still seen).
  // What it answers names them, and the owner's way out when one's session
  // is gone (`holdBack` prints it): an open operation has no expiry.
  const laneBusy = c.laneBusy ?? ((id, view) => {
    const childPath = view?.children?.[id]?.path ?? lastGlobal?.children?.[id]?.path ?? null;
    const open = openOperations({ mainRoot, macroId, subtaskId: id, childPath }).open;
    if (open.length === 0) return false;
    const clears = open.filter((o) => !o.error).map((o) => `agentic-autopilot writer-clear ${id} --macro ${macroId} --operation ${o.id}`);
    return `a persona operation is open in it: ${describeOperations(open)}; when its session is gone, the owner clears it: ${clears.length ? clears.join('; ') : `agentic-autopilot writer-clear ${id} --macro ${macroId} --operation <id>`}`;
  });
  // ADR-0068 Decision 2, item 3 — the hold, read right before each action on
  // a lane: null, or why the driver leaves the subtask alone.
  const gateOf = (id) => (id ? holdGate({ mainRoot, macroId, subtaskId: id }) : null);
  // What the report says of a lane the owner holds (Decision 2, item 11): why,
  // and the command that gives it back; null for a lane that is not held, or
  // whose release was rejected (its park says what to do).
  const heldOf = (id) => {
    const why = gateOf(id);
    if (!why) return null;
    const ids = listRecordIds(mainRoot, macroId, 'holds');
    if (ids.state === 'unreadable') return { why, release: null };
    const st = holdStateOf(mainRoot, macroId, id);
    if (st.state === 'rejected') return null;
    if (st.state === 'unreadable') return { why, release: `agentic-autopilot release ${id} --macro ${macroId} --discard-unreadable` };
    if (st.state === 'released-uncompared') return { why, release: null };
    return { why, release: `agentic-autopilot release ${id} --macro ${macroId} --hold ${st.hold.record.hold_id}` };
  };
  // The lanes reconciliation passed by at the run's start (Decision 2, item
  // 11): the run holds none of them, and one given back is reconciled first.
  const passedBy = new Set();
  const resolveRootsNow = c.resolveRoots ?? resolveRoots;
  // No removal takes what the run needs (Decision 2).
  const protect = [repoRoot, runDir, stateRoot.root];
  const budget = createBudget({
    maxSteps: options.maxSteps, maxCostUsd: options.maxCostUsd, stepBudgetUsd: options.stepBudgetUsd,
    stepTimeoutSec: options.stepTimeoutSec,
  });
  const throttle = createThrottleState();
  const lanes = new Map(); // subtask id → { path, laneId, branch, subtaskId, state, lock }
  const report = new Map(); // subtask id → what the final report says of its lane
  const started = new Set(); // the lanes whose worker stepped in this run (the throttle gates their first worker only; a verification batch is none)
  const unused = new Set(); // the lanes this run created that no step has used yet (Decision 5)
  const inflight = new Map(); // seq → the step in flight
  const ended = []; // steps whose worker ended, not yet settled here
  // The step being settled, out of `inflight`, until its finished line is
  // written: a run that stops on an error meanwhile publishes its step-failed,
  // as the serial run does for its `active` step (driver.mjs).
  let settling = null;
  const halts = []; // the run-wide halts the run met (the first drains it)
  // ADR-0068 Decision 1 — the parked lanes: subtask id → the park record the
  // run keeps (parks.mjs), `kept` false when the macro's records could not
  // take it. The markers the run wrote before a lane's creation or spawn:
  // subtask id → record id. The lanes laneBusy held back until the next tick.
  const parked = new Map();
  const markers = new Map();
  const busy = new Set();
  let busyDue = false;
  // What each lane laneBusy holds back waits for, as last printed.
  const busyNotes = new Map();
  // Since when nothing has run or started while a lane laneBusy holds back
  // remained (null while anything runs): an open operation has no expiry, but
  // a run with every remaining lane waiting still ends. It waits for one as
  // long as a step may take (a person's verb in the lane, a gate's resolution),
  // then ends naming each operation and its writer-clear (ADR-0068 I13).
  let busyIdleSince = null;
  const busyWaitMs = c.busyWaitMs ?? (options.stepTimeoutSec ?? 3600) * 1000;
  // The lanes whose child the run told at their boundary and whose step has
  // not been admitted since (ADR-0068 Decision 8, item 4): one still held
  // then parks, as the serial run halts, instead of being told again.
  const toldLanes = new Set();
  // ADR-0068 Decision 7, item 3 — the lanes whose verification batch has
  // started and not ended (between two of its checks included): at no
  // boundary for an instruction. And, per lane, the record as the last
  // attempt that applied nothing left it, with that attempt's result and the
  // loop pass it was made in (`instructPass`), so an attempt is not repeated
  // on a record left as it was while what it met cannot have changed (see
  // applyInstructions); one whose command failed (`failed`) is not tried
  // again while its lane stays parked on that record.
  // And the lanes whose last attempt left their instructions pending for a
  // reason that may pass (instruct-boundary.mjs DEFER_STATES): their recorded
  // step is not started over them, and each is tried again at the next tick,
  // the attempts on one record counted (`{ key, tries }`) up to
  // INSTRUCT_DEFER_TRIES, when the lane parks.
  const openBatches = new Set();
  const instructTried = new Map();
  let instructPass = 0;
  const instructDeferred = new Map();
  // Per parked lane, its wake digest as the tick last read it, since when,
  // and the digest it was last judged at (the park's own, at first).
  const seen = new Map();
  // Parked lanes to judge again before the next decision: a release, or a
  // digest that changed and has stayed so for a whole interval.
  const candidates = new Set();
  let tickTimer = null;
  let quietTimer = null;
  // The last look of the driver's checkout that read the macro: what a halt's
  // scope, a lane with no worktree and the wake digest are judged from.
  let lastGlobal = c.view;
  const loaded = {};
  let forced = new Map();
  // The instructions pending when the run took its forced steps
  // (instruct-boundary.mjs launchPending): a lane whose pending entries are
  // all among them has them applied before its untaken forced step.
  let launchInstructions = new Map();
  let draining = null;
  // The verification batch in flight (ADR-0068 Decision 5): { seq, subtaskId,
  // cwd, handle, result, state, waiting, groups }, or null.
  let verifyActive = null;
  let seq = 0;
  let finalizeAttempted = false;
  // C128 — the run's one list of waiting subtasks: the driver's, which its
  // looks before the scheduler (before the locks, under them, and the first
  // report) have fed, so nothing they found is lost here.
  let waiting = c.waiting?.() ?? [];
  let throttleNote = null;
  let resetTimer = null;

  // Wake-ups: a step's end, a rate-limit event that changes the throttle,
  // the throttle's reset, a signal, and the tick that found a parked lane to
  // judge again (ADR-0068 Decision 1, item 6). One pending wake-up is kept,
  // so an event during a look is not lost.
  let woken = false;
  let waiter = null;
  const wake = () => {
    woken = true;
    if (waiter) { const w = waiter; waiter = null; w(); }
  };
  const nextEvent = async () => {
    if (!woken) await new Promise((r) => { waiter = r; });
    woken = false;
  };
  const onRateLimit = (info) => {
    const nowSec = now() / 1000;
    const was = judgeThrottle(throttle, nowSec).state;
    applyRateLimitEvent(throttle, info);
    if (judgeThrottle(throttle, nowSec).state !== was) wake();
  };

  // The synchronous lane and peer work, in a child (offloop.mjs): { value } or
  // { error }. Each task's group goes on the locks it acts under, as a
  // worker's does: the macro lock, and the lock of the checkout it acts in —
  // a lane's while the run holds it, otherwise the driver's.
  // A task group that outlived SIGKILL keeps the run's locks, and nothing
  // more starts beside it: it drains the run (ADR-0068 Decision 1, item 1).
  // Each group records the subtask it acts for, whatever checkout it runs in
  // (ADR-0068 Decision 2, item 4): a hold's handoff judges a lane busy by it,
  // and a group that names none keeps every lane of the run busy.
  const tasks = createTaskRunner({
    offLoop: c.offLoop ?? defaultOffLoop,
    onLingering: () => {
      c.markLingering();
      drain({ reason: 'worker-failed', detail: 'a process of an off-loop task\'s group is still there after SIGKILL; the run keeps its locks until that group is empty', scope: 'run' });
    },
  });
  const lockAt = (at) => {
    const where = canonical(at);
    for (const [id, l] of lanes) if (l.lock && canonical(l.path) === where) return { lock: l.lock, lane: id };
    return { lock: c.driverLock, lane: null };
  };
  const holdAt = (at, subtaskId = null) => async (group) => {
    const { lock, lane: laneId } = lockAt(at);
    const added = [];
    try {
      for (const l of [c.macroLock, lock]) added.push(l.addWorkerGroup({ ...group, lane: laneId, subtask_id: subtaskId ?? laneId, cwd: at }));
    } catch (e) {
      for (const a of added) a.release();
      throw e;
    }
    return added;
  };
  const runAt = (at, subtaskId = null) => (name, args, o = {}) => tasks.run(name, args, { ...o, hold: holdAt(at, subtaskId) });
  const task = (name, args, at = repoRoot, subtaskId = null) => runAt(at, subtaskId)(name, args, { env, cwd: at });
  // After an interrupt a look reads what is here, without the fetch. Every
  // look feeds the run's list of waiting subtasks as it returns, before its
  // report (C128): an interrupt, an error or a later look can then no longer
  // keep what it found from the list, and one that failed leaves what the
  // list holds unknown (`reconcileWaiting`).
  const look = async (checkout, fetch) => {
    const v = await c.observeAsync({ repoRoot: checkout, roots, macroId, fetch: fetch && !c.interrupted(), env: lookEnv }, { offLoop: runAt(checkout) });
    feed(v, false);
    return v;
  };
  // A worker whose host has returned its result (`e.w`) has had its group
  // emptied, and the loop has not settled it yet: nothing signals that group
  // id again, which may be another process's group by then. One that outlived
  // SIGKILL (`lingering`) is still the run's. A step kept only for its scope
  // (C181) is not: its group is empty, and its id may be another's by now.
  const running = (e) => !e.w;
  c.onInterrupt(() => {
    for (const e of inflight.values()) if (running(e)) e.worker?.abort('interrupted');
    verifyActive?.handle?.abort('interrupted');
    tasks.interrupt();
    wake();
  });
  // What the driver's exit kills when the run could not unwind: every worker
  // and task group in flight.
  c.groupsInFlight?.(() => [...[...inflight.values()].filter((e) => running(e) || e.w.groupTeardown === 'lingering').map((e) => e.worker?.pid), ...tasks.groups(), ...(verifyActive ? [...verifyActive.groups] : [])].filter(Number.isInteger));
  const pathOf = (id) => {
    try { return home.problem ? null : lanePath(home, macroId, id); } catch { return null; }
  };
  // A look that could not list the claims, once more: a child archived
  // between the scan and its read is a legitimate transition.
  const lookGlobal = async () => {
    let v = await look(repoRoot, true);
    if (v.claimsError) v = await look(repoRoot, true);
    if (!v.lookError && !v.macroLookupError && v.macro) lastGlobal = v;
    return v;
  };

  const lane = (id) => {
    if (!report.has(id)) report.set(id, { subtask_id: id, path: null, branch: null, state: null, note: null, last_step: null, halt: null, park: null, removal: null });
    return report.get(id);
  };
  // A run-wide halt (an interrupt too): the first one drains the run; the
  // marker of its lane's step, if it has one, is settled.
  const drain = (h) => {
    const hh = asHalt(h);
    halts.push(hh);
    if (hh.subtaskId) {
      unmark(hh.subtaskId);
      if (report.has(hh.subtaskId) || lanes.has(hh.subtaskId)) {
        lane(hh.subtaskId).halt = { reason: hh.reason, detail: hh.detail, ...(hh.review ? { review: hh.review } : {}) };
        if (hh.proposals?.length) lane(hh.subtaskId).proposals = hh.proposals;
      }
    }
    if (!draining) {
      draining = hh;
      run.status = 'draining';
      writeRun(runDir, run);
      out(`■ ${hh.subtaskId ? `lane ${hh.subtaskId}: ` : ''}${hh.reason} — ${hh.detail}`);
      if (inflight.size > 0) out(`  draining: ${inflight.size} step(s) in flight run to their end; nothing new starts`);
    } else {
      out(`  also ${hh.subtaskId ? `lane ${hh.subtaskId}: ` : ''}${hh.reason} — ${hh.detail}`);
    }
    if (hh.review) out(`  ${reviewOutcomesText(hh.review)}`);
    // Once run.json records the run draining (the first halt).
    publishHalt(hh);
  };
  // ADR-0068 Decision 1, item 1 — a halt by its scope: a lane halt parks its
  // lane, any other drains the run. `hint` is a look of the lane the halt
  // was judged from, which the park's fingerprint reuses; `facts` the
  // decision's look, whose macro and child the fingerprint takes.
  const halted = async (h, hint = null, facts = null) => {
    const hh = asHalt(h);
    if (haltScope(hh, lastGlobal) === 'lane') return park(hh, hint, facts);
    return drain(hh);
  };

  // -------------------------------------------------------------------
  // Kept parks (ADR-0068 Decision 1, items 2 to 5; parks.mjs).

  const at = () => new Date(now()).toISOString();
  const subtaskOf = (id) => (lastGlobal?.macro?.fm?.plan?.subtasks ?? []).find((s) => s?.id === id) ?? null;
  const parkRecord = (id, fields) => ({
    schema: PARK_SCHEMA, record_id: newRecordId(), macro_id: macroId, subtask_id: id, run_id: runId, run_dir: runDir, at: at(), ...fields,
  });
  // The run's changes to its kept parks, one at a time and in the order the
  // run made them (parks.mjs's lock orders them against other processes): a
  // settlement a drain started is done before any later write of that lane,
  // and the run's end awaits the last one.
  let parkOps = Promise.resolve();
  const parkOp = (fn) => {
    const p = parkOps.then(fn);
    parkOps = p.then(() => {}, () => {});
    return p;
  };
  // A marker before a lane's creation or its step's spawn: a run that dies
  // after it leaves the lane for the next run to judge from the ledger.
  const mark = async (id, state, fields = {}) => {
    const rec = parkRecord(id, { state, ...fields });
    const w = await parkOp(() => writePark(mainRoot, macroId, rec, { expect: markers.get(id) ?? null }));
    if (!w.ok) throw new Error(`subtask ${id}'s park record changed under the run (${w.current.state === 'ok' ? `record ${w.current.record.record_id}, ${w.current.record.state}` : w.current.error ?? w.current.state})`);
    markers.set(id, rec.record_id);
  };
  const unmark = (id) => {
    const rid = markers.get(id);
    if (!rid) return Promise.resolve();
    markers.delete(id);
    return parkOp(() => deletePark(mainRoot, macroId, id, { expect: rid, event: 'settled', fields: { run_id: runId } })).catch((e) => {
      out(`⚠ lane ${id}: its step's marker could not be removed (${e?.message ?? e}); the next run judges it from this run's ledger`);
    });
  };
  // A look that could not read what a park's fingerprint hashes (the look,
  // the macro, the subtask's child): its facts are never the owner's change.
  const unreadable = (v, id) => !v || Boolean(v.lookError || v.macroLookupError) || !v.macro || v.children?.[id]?.location === 'error';
  // The lane's fingerprint now, with the form it was taken in: its own look
  // while a worktree is at its path, else the driver's checkout's with the
  // branch tip in the main repository. With `facts` (the look a halt was
  // decided from) the macro and the child are that look's, so a gate the
  // owner clears while the park is recorded is a change after the park, never
  // part of it. None (`unread`) when what it hashes could not be read.
  // `fresh` when every fact it hashes was read by this call, so a digest read
  // before it is one it has judged (`watch`); `fresh` names a look the
  // caller took for it as this call's own.
  const fingerprintNow = async (id, hint = null, facts = null, { fresh: hintFresh = false } = {}) => {
    const p = pathOf(id);
    const same = (v, where) => v && !v.lookError && v.repoRoot && canonical(v.repoRoot) === canonical(where);
    const usable = facts && !unreadable(facts, id) ? facts : null;
    if (p && existsSync(p)) {
      const reused = same(hint, p);
      const look1 = reused ? hint : await look(p, false);
      const v = usable && !look1.lookError ? { ...look1, macro: usable.macro, children: usable.children } : look1;
      if (unreadable(v, id)) return { form: 'lane', fingerprint: null, unread: true, fresh: false };
      return { form: 'lane', fingerprint: parkFingerprint(v, id, { form: 'lane' }), fresh: !usable && (!reused || hintFresh) };
    }
    const fromHint = same(hint, repoRoot) && hint.macro;
    const g = usable ?? (fromHint ? hint : lastGlobal);
    if (unreadable(g, id)) return { form: 'no-worktree', fingerprint: null, unread: true, fresh: false };
    const branch = (g.macro.fm?.plan?.subtasks ?? []).find((s) => s?.id === id)?.branch ?? null;
    return { form: 'no-worktree', fingerprint: parkFingerprint(g, id, { form: 'no-worktree', branch, branchTip: refTip(commonDir, branch) }), fresh: !usable && Boolean(fromHint) && hintFresh };
  };
  // What resolves a park, for halt.json: the pointer, the record change or
  // the release, then the relaunch.
  // A claim problem's repair, /orchestrator:next, is refused beside a live
  // run, and the claiming workflow lies outside the lane's record (Decision 1,
  // items 3 and 4).
  // A rejected release (Decision 2, item 7) is resolved by a new hold and
  // release only: a bare release refuses on it, and no record change passes it.
  const resolutionOf = (h, id, releaseOnly) => (h.rejectedRelease ? {
    pointer: null,
    change: `stop editing and close the session, then hold the lane and release it again: agentic-autopilot hold ${id} --macro ${macroId}`,
    release: null, relaunch: relaunchCommand({ macroId, lanes: N, repoRoot }), release_only: true,
  } : {
    pointer: h.pointer ?? null,
    change: h.claim ? `stop the run, re-attach the claiming workflow with /orchestrator:next ${id} or archive it with /engineer:resume on its branch`
      : releaseOnly ? null
      // C163 A1b — the review gate is derived, never stored: there is no gate to clear.
      : h.review ? reviewResolutionText(h.review, id)
      : 'a change to the lane\'s record picks it up again: clear its gate, record a next step, commit, or move its branch',
    release: releaseCommand({ subtaskId: id, macroId, repoRoot }),
    relaunch: relaunchCommand({ macroId, lanes: N, repoRoot }),
    release_only: releaseOnly,
  });
  const showPark = (rec) => ({
    reason: rec.reason, detail: rec.detail, pointer: rec.pointer ?? null, since: rec.since ?? rec.at ?? null,
    run_id: rec.run_id ?? null, release_only: rec.release_only === true, resolution: rec.resolution ?? null, kept: rec.kept !== false,
  });
  // The wake digest of a parked lane (Decision 1, item 6): files only, no
  // content but HEAD's, and the status of a lane parked dirty-tree.
  const digestOf = (id, reason = parked.get(id)?.reason) => {
    const p = pathOf(id);
    const gd = p && existsSync(p) ? laneGitDir(p) : null;
    const branch = subtaskOf(id)?.branch ?? null;
    // A lane parked dirty-tree is resolved by cleaning its tree, which none of
    // the files above may show: its status, then, with no optional lock.
    const status = gd && reason === 'dirty-tree'
      ? (spawnSync('git', ['-C', p, 'status', '--porcelain', '--untracked-files=normal'], { env: lookEnv, encoding: 'utf8', timeout: 10_000 }).stdout ?? '-')
      : '';
    return [
      statKey(lastGlobal?.macro?.path), statKey(lastGlobal?.children?.[id]?.path),
      ...(gd ? [textOf(join(gd, 'HEAD')), statKey(join(gd, 'index'))] : ['no worktree']),
      refTip(commonDir, branch) ?? '-', status,
    ].join('|');
  };
  // A parked lane watched from now: `judged` the digest read before the facts
  // its fingerprint was taken from, or null when those facts came from a look
  // before the park (the decision's): a change made between that look and
  // this digest is then not taken as judged, and the tick has the lane judged
  // once its digest has been quiet for a whole interval. `base` is what a
  // change is told from until it is judged.
  const watch = (id, judged = null) => {
    const d = digestOf(id);
    seen.set(id, { digest: d, at: now(), judged, base: judged ?? d });
  };

  async function park(h, hint = null, facts = null) {
    const id = h.subtaskId;
    // A second halt of a lane already parked: the first stands.
    if (parked.has(id)) { await unmark(id); return; }
    // The digest before the fingerprint's facts, judged only when those facts
    // are read now; one read after facts taken earlier would count a change
    // between them as judged (`watch`).
    const d0 = digestOf(id, h.reason);
    const fp = await fingerprintNow(id, hint, facts);
    const before = fp.fresh ? d0 : null;
    const releaseOnly = h.releaseOnly === true || fp.fingerprint === null;
    const rec = parkRecord(id, {
      state: 'parked', reason: h.reason, detail: h.detail, pointer: h.pointer ?? null, proposals: h.proposals ?? [],
      release_only: releaseOnly, form: fp.form, fingerprint: fp.fingerprint, fingerprint_version: PARK_FINGERPRINT_VERSION,
      lane_path: pathOf(id), branch: subtaskOf(id)?.branch ?? null, seq: h.seq ?? null, step_kind: h.stepKind ?? null,
      since: at(), resolution: resolutionOf(h, id, releaseOnly),
      ...(h.rejectedRelease ? { rejected_release: h.rejectedRelease } : {}),
      // C163 A1b — a review-outcome halt's record of the lane's review outcomes.
      ...(h.review ? { review: h.review } : {}),
    });
    let kept = true;
    const expect = markers.get(id) ?? null;
    try {
      const w = await parkOp(() => writePark(mainRoot, macroId, rec, { expect }));
      if (!w.ok && expect !== null && w.current.state === 'absent') {
        // The owner released the marker (a dead run's) while the park was
        // recorded: the release stands, and the lane is judged afresh.
        markers.delete(id);
        appendLaneEvent(runDir, { event: 'resumed', subtask_id: id, why: 'released before its park was recorded', record_id: expect, run_id: runId, at: at() });
        publishResumed(id, 'release');
        out(`  lane ${id}: released while its park was recorded; it is judged afresh`);
        return;
      }
      if (!w.ok) {
        kept = false;
        out(`⚠ lane ${id}: its park could not be kept in the macro's records (${w.current.state === 'ok' ? `record ${w.current.record.record_id} is there` : w.current.error ?? w.current.state})`);
      }
    } catch (e) {
      kept = false;
      out(`⚠ lane ${id}: its park could not be kept in the macro's records (${e?.message ?? e})`);
    }
    markers.delete(id);
    parked.set(id, { ...rec, kept });
    watch(id, before);
    // C163 A1b (critique of 2026-11-07, MAJOR 5) — the lane's report keeps
    // its review record, as its kept park does.
    Object.assign(lane(id), { halt: { reason: h.reason, detail: h.detail, ...(h.review ? { review: h.review } : {}) }, park: showPark({ ...rec, kept }) });
    if (h.proposals?.length) lane(id).proposals = h.proposals;
    appendLaneEvent(runDir, { event: 'parked', subtask_id: id, reason: h.reason, detail: h.detail, record_id: rec.record_id, form: fp.form, fingerprint: fp.fingerprint, release_only: releaseOnly, run_id: runId, at: rec.since });
    // The kept park, or, when the records could not take it, the lane event.
    pub.emit('lane-parked', { reason: h.reason, step: Number.isInteger(h.seq) ? h.seq : null, kept, pointer: kept ? parkPath(mainRoot, macroId, id) : pub.lanesFile }, id);
    out(`■ lane ${id}: ${h.reason} — ${h.detail}`);
    if (h.review) out(`  ${reviewOutcomesText(h.review)}`);
    out(`  other lanes continue${releaseOnly ? `; this lane waits for the owner${rec.resolution?.release ? `'s release: ${rec.resolution.release}` : ''}` : ''}`);
    publish();
  }

  // ADR-0068 Decision 2, item 3 — the subtasks the decision leaves out, as a
  // lane with a step in flight is: held, pending, unreadable, a release not
  // compared yet or rejected.
  function heldSubtasks(view) {
    const plan = Array.isArray(view?.macro?.fm?.plan?.subtasks) ? view.macro.fm.plan.subtasks : [];
    return plan.map((x) => x?.id).filter((id) => typeof id === 'string' && gateOf(id));
  }

  // ADR-0068 Decision 2, item 4 — complete each pending handoff at the loop's
  // settlement boundary: a lane with a step in flight stays pending (the step
  // runs to its end, settled and recorded, first). The run's own lane-lock
  // entry is handed over beside the fence, never a rival of it.
  const announcedHeld = new Set();
  const pendingNotes = new Map();
  // A hold set after the run's last handoffs, while its lock entries were
  // still there, saw a live run and left its handoff to it: once every entry
  // of the run is gone (`finish`, or the driver's error path, removed them),
  // the run tries each pending handoff once more, as a command with no live
  // run does, whatever ended it (an interrupt and an error included). A hold
  // set after this finds no live run and no entry of it, and completes its
  // own handoff. A group that outlived SIGKILL keeps its entries, and the
  // lane stays busy (laneBusy).
  const lastHandoffs = () => handoffs({ after: true }).catch((e) => out(`⚠ the holds' handoffs after the run could not run (${e?.message ?? e})`));
  c.afterRelease?.(lastHandoffs);
  async function handoffs({ after = false } = {}) {
    const ids = listRecordIds(mainRoot, macroId, 'holds');
    if (ids.state !== 'ok') return;
    for (const id of ids.ids) {
      const st = holdStateOf(mainRoot, macroId, id);
      if (after ? st.state !== 'pending' : (st.state !== 'pending' && !(st.state === 'held' && !announcedHeld.has(st.hold.record.hold_id)))) continue;
      // A handoff that cannot run now (the holds lock another command holds,
      // a record it cannot write) stays pending, and the tick tries it again:
      // it never stops the run's other lanes.
      let r;
      try {
        r = await completeHandoff({
          mainRoot, macroId, subtaskId: id, stateRoots: [...new Set([mainRoot, stateRoot.root])],
          // After the run, every step it had in flight is torn down: what is
          // left of one (a group that outlived SIGKILL) is laneBusy's to judge.
          busy: (sid) => (!after && [...inflight.values()].some((e) => e.subtaskId === sid) ? `a step of subtask ${sid} is in flight`
            : !after && verifyActive?.subtaskId === sid ? `a verification check of subtask ${sid} is in flight` : null),
          exclude: [lanes.get(id)?.lock?.entry].filter(Boolean),
        });
      } catch (e) {
        r = { state: 'pending', holdId: st.hold.record.hold_id, blocker: `the handoff could not run (${e?.message ?? e})` };
      }
      // What a pending handoff waits for, printed when it changes.
      if (r.state === 'pending' && r.blocker && pendingNotes.get(id) !== r.blocker) {
        pendingNotes.set(id, r.blocker);
        out(`  lane ${id}: hold ${r.holdId} waits for its handoff: ${r.blocker}`);
      }
      if (r.state === 'held' && !announcedHeld.has(r.holdId)) {
        announcedHeld.add(r.holdId);
        appendLaneEvent(runDir, { event: 'held', subtask_id: id, hold_id: r.holdId, run_id: runId, at: at() });
        pub.emit('lane-held', { hold_id: r.holdId, pointer: pub.lanesFile }, id);
        out(`  lane ${id}: held (hold ${r.holdId}) — the owner's to work; release: agentic-autopilot release ${id} --macro ${macroId} --hold ${r.holdId}`);
        Object.assign(lane(id), { note: 'held' });
      }
    }
  }

  // ADR-0068 Decision 2, item 7 — the driver's one comparison of each release
  // not compared yet, before its lane steps: behind the writer exclusion and
  // under the holds lock (hold-ops.mjs `compareRelease`), with the lane's
  // basis taken off the loop. Equal consumes it: the kept park it recorded
  // ends, by that record's id only, and a lane the run knows is reconsidered
  // (Decision 1, item 4). Different rejects it for good: the lane parks
  // `owner-choice`, a park only a new hold and release end. A consumption a
  // crash left part way is finished, and a rejection whose park went is parked
  // again (I3). Resolves to whether a lane changed state.
  const stateRoots = [...new Set([mainRoot, stateRoot.root])];
  // The releases a pass left to do (a comparison an open operation refused,
  // or one that failed; a consumption whose park's end failed), which the
  // tick tries again, and what each last printed.
  const releaseRetry = new Set();
  const releaseNotes = new Map();
  const releaseDue = (id) => {
    const st = holdStateOf(mainRoot, macroId, id);
    return st.state === 'released-uncompared' || (st.state === 'consumed' && st.release.record.park_ended !== true);
  };
  const noteRelease = (id, line) => {
    if (releaseNotes.get(id) !== line) out(line);
    releaseNotes.set(id, line);
  };
  const releaseBasis = c.releaseBasis ?? (async (id, a) => {
    const r = await task('releaseBasis', { ...a, mainRoot, macroId, subtaskId: id, roots }, repoRoot, id);
    if (r.error) throw new Error(r.error);
    return r.value;
  });
  const endParkOf = (id) => (recordId) => parkOp(() => deletePark(mainRoot, macroId, id, {
    expect: recordId, event: 'resumed', fields: { run_id: runId, why: 'its release was consumed' },
  }));
  // ADR-0068 Decision 2, items 8 and 11 — at the run's start, before any
  // release is compared or any row acts: a hold its subtask no longer matches
  // (the subtask left the plan, or its branch changed) is orphaned, and the
  // records a completed subtask kept (its hold, release, kept park) are
  // retired, unless a persona operation or a process still holds its lane.
  // What it cannot do is said, and tried again by the next run or done.
  // The plan as the macro's file holds it now (null when it cannot be read):
  // each retirement judges it under the holds lock, never the run's look.
  const planNow = () => {
    try {
      const fm = parseWorkflowFile(readFileSync(c.view.macro.path, 'utf8')).frontmatter;
      return Array.isArray(fm.plan?.subtasks) ? fm.plan.subtasks : [];
    } catch {
      return null;
    }
  };
  async function retireEnded() {
    const subtasks = Array.isArray(c.view.macro?.fm?.plan?.subtasks) ? c.view.macro.fm.plan.subtasks : [];
    try {
      const laneOf = (s) => branchLane(mainRoot, s.branch);
      for (const o of await orphanStale({ mainRoot, macroId, planNow, stateRoots, laneOf, now: () => new Date(now()) })) {
        out(`  lane ${o.subtaskId}: its hold ${o.holdId} is orphaned: ${o.why}`);
        appendLaneEvent(runDir, { event: 'orphaned', subtask_id: o.subtaskId, hold_id: o.holdId, why: o.why, run_id: runId, at: at() });
      }
      for (const s of subtasks.filter((x) => x?.status === 'completed' && typeof x.id === 'string')) {
        const stillCompleted = () => planNow()?.find((x) => x?.id === s.id)?.status === 'completed';
        const r = await retireSubtaskHolds({ mainRoot, macroId, subtaskId: s.id, branch: s.branch ?? null, stateRoots, exceptRun: runId, stillCompleted, now: () => new Date(now()) });
        // Decision 7, item 6 — what done's completion dropped, published.
        if (r.instructionsDropped?.length) {
          const dropped = r.instructionsDropped.map((id) => ({ id, cause: 'completed' }));
          out(`  lane ${s.id}: completed: ${dropped.length} instruction(s) none applied dropped`);
          appendLaneEvent(runDir, { event: 'instruction', subtask_id: s.id, ...instructionLedger({ state: 'none', dropped }), run_id: runId, at: at() });
          const ev = instructionEvent({ state: 'none', dropped }, pub.lanesFile);
          if (ev) pub.emit('instruction', ev, s.id);
        }
        if (r.state === 'retired') {
          out(`  lane ${s.id}: completed: its hold records are retired`);
          appendLaneEvent(runDir, { event: 'retired', subtask_id: s.id, hold_id: r.holdId, run_id: runId, at: at() });
        } else if (r.state === 'waiting' || r.state === 'unreadable') {
          out(`  lane ${s.id}: completed, but its hold records are not retired yet: ${r.why}`);
        }
      }
    } catch (e) {
      out(`⚠ the macro's ended holds could not be retired (${e?.message ?? e}); the next run or done tries again`);
    }
  }
  async function consumeReleases() {
    const ids = listRecordIds(mainRoot, macroId, 'releases');
    if (ids.state !== 'ok') return false;
    let changed = false;
    for (const id of ids.ids) {
      if (c.interrupted() || draining) break;
      try {
        // I3 — what a crash left first: the exclusion record of a release or
        // a comparison whose process is gone, and a released hold's fence.
        await withHoldsLock(mainRoot, macroId, () => sweepDeadExclusions({ mainRoot, macroId, subtaskId: id }));
        await repairHoldFence({ mainRoot, macroId, subtaskId: id });
      } catch (e) {
        noteRelease(id, `⚠ lane ${id}: what a stopped release left could not be cleared (${e?.message ?? e}); it is tried again`);
      }
      const st = holdStateOf(mainRoot, macroId, id);
      const holdId = st.hold?.record?.hold_id ?? null;
      try {
        if (st.state === 'consumed' && st.release.record.park_ended !== true) {
          // A comparison whose park's end failed after it was recorded
          // consumed: its line, once (by release id), if it was not written.
          publishRelease(id, holdId, st.release.record.release_id, 'consumed', { recovered: true });
          const f = await finishConsumption({ mainRoot, macroId, subtaskId: id, endPark: endParkOf(id) });
          if (f.finished && await givenBack(id, st.release.record.park_record_id)) changed = true;
          continue;
        }
        if (st.state === 'rejected') {
          publishRelease(id, holdId, st.release.record.release_id, 'rejected', { recovered: true });
          if (await parkRejected(id, holdId, st.release.record.release_id)) changed = true;
          continue;
        }
        if (st.state !== 'released-uncompared') continue;
        const r = await compareRelease({
          mainRoot, macroId, subtaskId: id, stateRoots, endPark: endParkOf(id), now: () => new Date(now()),
          basisOf: (a) => releaseBasis(id, a),
        });
        if (r.verdict === 'refused') {
          noteRelease(id, `  lane ${id}: its release waits to be compared: ${r.why}`);
          continue;
        }
        if (r.verdict !== 'consumed' && r.verdict !== 'rejected') continue;
        appendLaneEvent(runDir, { event: 'released', subtask_id: id, hold_id: holdId, release_id: r.release.release_id, verdict: r.verdict, run_id: runId, at: at() });
        publishRelease(id, holdId, r.release.release_id, r.verdict);
        changed = true;
        if (r.verdict === 'consumed') {
          out(`  lane ${id}: its release (hold ${holdId}) is consumed: the lane is the run's again`);
          await givenBack(id, r.release.park_record_id);
        } else {
          await parkRejected(id, holdId, r.release.release_id);
        }
      } catch (e) {
        noteRelease(id, `⚠ lane ${id}: its release could not be compared or settled (${e?.message ?? e}); it is tried again before the lane steps`);
      } finally {
        if (releaseDue(id)) releaseRetry.add(id);
        else { releaseRetry.delete(id); releaseNotes.delete(id); }
      }
    }
    return changed;
  }
  // A consumed release gives the lane back: a lane the run parked or holds is
  // reconsidered, its kept park (the one the release recorded) already ended;
  // one it knows nothing of is judged from the next look, as any other (a
  // lane the relaunch passed by is reconciled by `passedBack`, the turn's
  // next pass). A park other than the one the release recorded stands.
  async function givenBack(id, parkRecordId) {
    const p = parked.get(id);
    // A park the run could not keep in the records is its own, and goes with
    // the release; a kept one other than the release's stands.
    if (p && p.kept !== false && (p.record_id === null || p.record_id !== parkRecordId)) return false;
    if (!p && !lanes.has(id)) return true;
    return resume(id, 'its release was consumed', 'release', { parkEnded: true });
  }
  // A lane the relaunch passed by whose gate went (its release consumed, or
  // its hold ended without one: a pending hold withdrawn, a hold retired or
  // orphaned) is the run's again: its rows are judged before its next step,
  // never a lane created over its worktree. It stays passed by until then,
  // through any new hold. Resolves to whether one was taken back.
  async function passedBack() {
    let changed = false;
    for (const id of [...passedBy]) {
      if (c.interrupted() || draining) break;
      if (gateOf(id)) continue;
      // A park the lane keeps stands (one `givenBack` left, or one the relaunch
      // applied): its own resolution picks the lane up, through `resume`,
      // which judges its rows then.
      if (parked.has(id)) continue;
      // Its gate went with its release consumed (givenBack leaves a lane the
      // run neither parks nor holds to this pass), or with no release.
      const consumed = holdStateOf(mainRoot, macroId, id).state === 'consumed';
      if (await resume(id, consumed ? 'its release was consumed' : 'its hold ended', consumed ? 'release' : 'hold-ended')) changed = true;
    }
    return changed;
  }
  // The park of a rejected release, its own, replacing any the lane had.
  async function parkRejected(id, holdId, releaseId) {
    // Applied already: kept, or one the records could not take, whose record
    // is written again as it is. That is no change of the lane (it is parked
    // already, and the run's judgment of it stands, never watched afresh), so
    // a park that still cannot be kept never keeps the run from ending.
    const mine = parked.get(id);
    if (mine?.rejected_release === releaseId) {
      if (mine.kept !== false) return false;
      const { kept: _, ...rec } = mine;
      try {
        const w = await parkOp(() => writePark(mainRoot, macroId, rec, { expect: null }));
        if (w.ok) {
          parked.set(id, { ...mine, kept: true });
          lane(id).park = showPark({ ...mine, kept: true });
        }
      } catch { /* the next pass tries it again */ }
      return false;
    }
    const cur = readPark(mainRoot, macroId, id);
    if (cur.state === 'ok') {
      if (cur.record.rejected_release === releaseId && cur.record.state === 'parked') {
        // Kept by an earlier run: applied again as it is (Decision 1, item 3).
        parked.set(id, { ...cur.record, kept: true });
        watch(id);
        Object.assign(lane(id), { park: showPark(cur.record), halt: { reason: cur.record.reason, detail: cur.record.detail, ...(cur.record.review ? { review: cur.record.review } : {}) } });
        return true;
      }
      markers.set(id, cur.record.record_id);
    }
    parked.delete(id);
    seen.delete(id);
    await park({
      reason: 'owner-choice', subtaskId: id, releaseOnly: true, rejectedRelease: releaseId,
      detail: `the lane changed after its release (hold ${holdId}); stop editing, close the session, then hold and release it again`,
    });
    return true;
  }

  // A parked lane picked up again: its kept park ends, it is a new lane for
  // the throttle, and a lane whose worktree is there is reconciled first,
  // whether the run holds it or not: its rows (Decision 5: its ownership
  // lock, its identity, its branch) are judged again before its next step, as
  // at a run's start. Resolves to false when it parked again, or the run
  // drains.
  async function resume(id, why, cause, { parkEnded = false } = {}) {
    // A held lane is passed by: no row acts on it (Decision 2, items 3, 11).
    // A kept park the owner released meanwhile is no park of the run's any
    // more: it is let go, unjudged, and the hold alone keeps the lane (judged
    // again, a record that is gone would wake the run at every tick).
    if (gateOf(id)) {
      if (why === 'released') {
        parked.delete(id);
        seen.delete(id);
        Object.assign(lane(id), { park: null, halt: null });
        publish();
      }
      return false;
    }
    const rec = parked.get(id);
    // A release (bare, or consumed) has ended the kept park already.
    if (why !== 'released' && !parkEnded && rec?.kept && rec.record_id) {
      try {
        await parkOp(() => deletePark(mainRoot, macroId, id, { expect: rec.record_id, event: 'resumed', fields: { run_id: runId, why } }));
      } catch (e) {
        out(`⚠ lane ${id}: its kept park could not be removed (${e?.message ?? e})`);
      }
    }
    parked.delete(id);
    seen.delete(id);
    started.delete(id);
    // A lane the relaunch passed by is the run's again only once its rows
    // are judged here: a new gate before this keeps it passed by.
    passedBy.delete(id);
    appendLaneEvent(runDir, { event: 'resumed', subtask_id: id, why, record_id: rec?.record_id ?? null, run_id: runId, at: at() });
    publishResumed(id, cause);
    out(`  lane ${id}: picked up again (${why})`);
    Object.assign(lane(id), { park: null, halt: null, resumed_at: at() });
    const p = pathOf(id);
    // A lane the run holds whose worktree went while it was parked: let it
    // go, so its next step creates it again (or its rows say why not).
    const was = lanes.get(id);
    if (was && !existsSync(was.path)) {
      letGo(was);
      lanes.delete(id);
    }
    if (p && existsSync(p)) {
      const r = await task('reconcileLane', { home, checkout: repoRoot, macroId, view: lastGlobal, baseline, subtaskId: id, runId, runDir, nowMs: now() }, repoRoot, id);
      if (r.error) {
        await halted({ reason: 'owner-choice', detail: `subtask ${id}'s lane ${p} could not be reconciled: ${r.error}`, subtaskId: id });
        return false;
      }
      for (const line of r.value.reports ?? []) out(`  ${line}`);
      const held = lanes.get(id) ?? null;
      const same = held && r.value.lane && canonical(held.path) === canonical(r.value.lane.path);
      // A held lane its rows no longer give the run, or give at another
      // path, is let go: the run steps only a lane its rows hold.
      if (held && !same) {
        letGo(held);
        lanes.delete(id);
      }
      if (same) {
        // Held, and still the run's: its lock stays the one it holds.
        lanes.set(id, { ...held, ...r.value.lane, state: r.value.lane.state === 'adopt' ? 'adopted' : r.value.lane.state, lock: held.lock });
        Object.assign(lane(id), { path: r.value.lane.path, branch: r.value.lane.branch, note: 'resumed' });
      } else if (r.value.lane) {
        try {
          lanes.set(id, { ...r.value.lane, state: r.value.lane.state === 'adopt' ? 'adopted' : r.value.lane.state, lock: await holdFor(r.value.lane) });
          Object.assign(lane(id), { path: r.value.lane.path, branch: r.value.lane.branch, note: 'resumed' });
        } catch (e) {
          await halted({ reason: 'owner-choice', detail: `the lane ${p}: ${e instanceof LockHeldError ? e.message : `its worktree lock could not be taken (${e?.message ?? e})`}`, subtaskId: id, releaseOnly: true });
          return false;
        }
      }
      for (const h of r.value.halts ?? []) await halted(h);
      if (parked.has(id) || draining) return false;
    }
    publish();
    return true;
  }

  // ADR-0068 Decision 7, item 3 — apply each lane's pending instructions at
  // its boundary: no step of it in flight, no verification batch of it
  // started and not ended, no forced step of it untaken when an instruction
  // was written after the run took it (item 5; one pending then is applied
  // before it), not held and no release of it awaiting its comparison
  // (holds.mjs holdGate; the writer checks again, with the open operations,
  // the pending settlement, a batch the child records open and an
  // interrupted commit, state.mjs applyLaneInstructions). The writer is a
  // worker group of the run while it writes. A draining run applies none.
  // Resolves to whether the loop should look again (something applied, or a
  // halt).
  async function applyInstructions() {
    if (draining || c.interrupted()) return false;
    const plan = lastGlobal?.macro ?? c.view.macro;
    if (!plan?.path) return false;
    let again = false;
    // The records as this pass reads them, before it reads what is due: a
    // write that lands while it runs still wakes the loop (item 3).
    const seenThrough = instructionsSeen.begin();
    const due = instructionsDue(mainRoot, macroId, plan.fm?.plan?.subtasks);
    // A deferral lasts only while the lane has an instruction pending.
    const dueIds = new Set(due.map((x) => x.subtaskId));
    for (const id of [...instructDeferred.keys()]) if (!dueIds.has(id)) instructDeferred.delete(id);
    for (const { subtaskId: id } of due) {
      if (draining || c.interrupted()) break;
      // A lane at no boundary is not deferred either: its step in flight, its
      // batch, its forced step or its hold comes first (item 5). An untaken
      // forced step waits only for what was written after the run took it:
      // instructions already pending then are applied before it (item 3),
      // and the application takes those alone (`onlyEntries`).
      const onlyEntries = forced.has(id) ? launchEntries(mainRoot, macroId, id, launchInstructions) : null;
      const forcedFirst = onlyEntries !== null && onlyEntries.length === 0;
      if (subtasksInFlight().has(id) || openBatches.has(id) || verifyActive?.subtaskId === id || forcedFirst || gateOf(id)) {
        instructDeferred.delete(id);
        continue;
      }
      const key = instructionsKey(mainRoot, macroId, id);
      // A record left as it was is tried again only once what the last
      // attempt met may have changed: a lane whose attempt applied nothing is
      // decided as before (its step is what the instruction waits for), so a
      // skip that outlived that attempt's cause would let the lane's recorded
      // step start over the instruction (item 5). `not-at-boundary` (an
      // operation open, a settlement pending) is tried at every call, the
      // boundary opening at any time; `no-child` and `none` once per loop
      // pass (nothing between the pass's two calls makes a child or an entry,
      // and a step's end starts a new pass); `inactive` (a persona that
      // cannot make the write visible, which no step changes) and a deferral
      // (its lane parked in the decision until then) once per tick. One whose
      // command failed parked its lane: it is tried again once the owner
      // changes the record (the tick then forgets every attempt) or the lane
      // is no longer parked.
      const tried = instructTried.get(id);
      if (tried && tried.key === key) {
        if (tried.failed && parked.has(id)) continue;
        if ((tried.state === 'inactive' || DEFER_STATES.has(tried.state)) && now() - tried.at < wakeMs) continue;
        if ((tried.state === 'no-child' || tried.state === 'none') && tried.pass === instructPass) continue;
      }
      const held = lanes.get(id);
      const a = await (c.applyInstructions ?? applyAtBoundary)({
        roots, macroPath: plan.path, subtaskId: id, env, runId, token: c.token,
        hold: holdAt(held?.path ?? repoRoot, id),
        onLingering: () => c.markLingering(),
        ...(onlyEntries ? { onlyEntries } : {}),
      });
      if (a.lingering) { await halted({ reason: 'worker-failed', detail: a.detail, subtaskId: id, scope: 'run' }); return true; }
      if (!a.ok) {
        instructTried.set(id, { key, at: now(), failed: true });
        instructDeferred.delete(id);
        await halted({ reason: 'owner-choice', detail: a.detail, subtaskId: id });
        again = true;
        continue;
      }
      const r = a.result;
      const changed = r.state === 'applied' || (r.dropped ?? []).length > 0;
      if (changed) {
        out(`  lane ${id}: ${applicationLine(id, r)}`);
        appendLaneEvent(runDir, { event: 'instruction', subtask_id: id, ...instructionLedger(r), run_id: runId, at: at() });
        const ev = instructionEvent(r, pub.lanesFile);
        if (ev) pub.emit('instruction', ev, id);
        // Its fingerprint changed: a parked lane is judged again (Decision 1,
        // item 4), from a fresh look.
        if (parked.has(id)) candidates.add(id);
        again = true;
      }
      if (DEFER_STATES.has(r.state)) {
        // Left pending for a reason that may pass: the lane's recorded step
        // is not started over the instructions (decideLanes takes the lane
        // as parked), and the next tick tries again; the last attempt parks
        // the lane for the owner.
        const tries = countDeferral(instructDeferred, id, key);
        instructTried.set(id, { key, at: now(), pass: instructPass, state: r.state });
        if (!changed) out(`  lane ${id}: ${applicationLine(id, r)}`);
        if (tries >= INSTRUCT_DEFER_TRIES) {
          instructDeferred.delete(id);
          instructTried.set(id, { key, at: now(), failed: true });
          await halted({ reason: 'owner-choice', detail: deferredHaltDetail(id, macroId, r, tries, mainRoot), subtaskId: id });
          again = true;
        }
        continue;
      }
      if (r.state === 'not-at-boundary' && r.step_first !== true) {
        // At no boundary only for now (an operation open, a hold the writer
        // saw, a child that cannot be read): the lane's recorded step is not
        // started over the instructions either, or one that closes between
        // this attempt and the step's start would let it run first. The lane
        // waits as a deferred one, tried again at every call (the tick wakes
        // it); no attempt is counted, and after as long as a lane laneBusy
        // holds back is waited for (an operation left open by a killed worker
        // never closes by itself) the lane parks for the owner.
        const was = instructDeferred.get(id);
        const since = was?.boundarySince ?? now();
        instructDeferred.set(id, { key, tries: 0, boundarySince: since });
        const line = applicationLine(id, r);
        instructTried.set(id, { key, at: now(), pass: instructPass, state: r.state, line });
        if (tried?.line !== line) out(`  lane ${id}: ${line}`);
        if (now() - since >= busyWaitMs) {
          instructDeferred.delete(id);
          instructTried.set(id, { key, at: now(), failed: true });
          await halted({ reason: 'owner-choice', detail: deferredHaltDetail(id, macroId, r, `${Math.round((now() - since) / 1000)} s of`, mainRoot), subtaskId: id });
          again = true;
        }
        continue;
      }
      instructDeferred.delete(id);
      if (changed) {
        instructTried.delete(id);
        continue;
      }
      // Said once while it stays the same: a lane at no boundary is tried at
      // every call.
      const line = applicationLine(id, r);
      instructTried.set(id, { key, at: now(), pass: instructPass, state: r.state, line });
      if (r.state !== 'none' && tried?.line !== line) out(`  lane ${id}: ${line}`);
    }
    // The driver's own writes are no wake (the digest leaves them out), and
    // what the pass read at its start is seen; a write since is not.
    seenThrough();
    return again;
  }

  // Judge parked lanes again (R9: only in the loop's body, every ended step
  // settled, before the decision): the tick's candidates, or, as the run
  // would end, every one. A lane whose record the owner released, or whose
  // fingerprint changed, is picked up. Resolves to whether one was.
  async function reconsider(all = false) {
    const ids = all ? [...parked.keys()] : [...candidates].filter((id) => parked.has(id));
    candidates.clear();
    let resumed = false;
    // Every digest before any look: what each look judged is at least that,
    // and a change after it shows at a later tick.
    const digests = new Map(ids.map((id) => [id, digestOf(id)]));
    // A lane with no worktree is judged from a fresh look of the driver's
    // checkout (its subtask's fields), taken once for all of them.
    let global = null;
    const hintFor = async (id) => {
      const p = pathOf(id);
      if (p && existsSync(p)) return null;
      if (!global) {
        global = await look(repoRoot, false);
        if (!global.lookError && !global.macroLookupError && global.macro) lastGlobal = global;
      }
      return global;
    };
    for (const id of ids) {
      if (c.interrupted() || draining || ended.length > 0) break;
      const rec = parked.get(id);
      if (!rec) continue;
      let why = null;
      let cause = null;
      if (rec.kept) {
        let cur;
        try { cur = readPark(mainRoot, macroId, id); } catch { cur = null; }
        if (cur && (cur.state === 'absent' || (cur.state === 'ok' && cur.record.record_id !== rec.record_id))) [why, cause] = ['released', 'release'];
      }
      // A gated lane is never judged by its fingerprint: the comparison, or
      // a new hold and release, decides it (pollWake).
      if (!why && rec.state === 'parked' && !gateOf(id)) {
        // Judged at the digest read before the look, from before the look: a
        // tick during it that reads a later digest makes the lane a candidate
        // only once that digest has been quiet for a whole interval, never
        // for the digest this look judges. A look that could not be read
        // judged nothing, and is not asked again until the digest changes
        // either: the end's last pass, or a later change, judges the lane
        // again (a look asked at every tick would keep the run from ever
        // reaching its end).
        const s = seen.get(id);
        if (s) s.judged = digests.get(id);
        const fp = await fingerprintNow(id, await hintFor(id), null, { fresh: true });
        if (compareKept(rec, fp) === 'changed') [why, cause] = ['its record changed', 'record-changed'];
      }
      if (why && await resume(id, why, cause)) resumed = true;
    }
    return resumed;
  }

  // ADR-0068 Decision 2 — the owner's hold records as the tick watches them:
  // each subtask's record under `holds/`, by identity, size and time. `hold`
  // and `release` write there, and the driver never does: its handoffs, its
  // comparisons, its exclusion records and the holds lock lie elsewhere, so
  // its own activity wakes nothing.
  const holdsKey = () => {
    const ids = listRecordIds(mainRoot, macroId, 'holds');
    if (ids.state !== 'ok') return ids.state;
    return ids.ids.map((id) => `${id}=${statKey(recordPath(mainRoot, macroId, 'holds', id))}`).join('|');
  };
  let holdsSeen = holdsKey();
  // Decision 7, item 3 — the instruction records are wake sources: one
  // written, revised or withdrawn wakes the loop within the poll.
  const instructionsSeen = instructionsWatch(() => instructionsDigest(mainRoot, macroId));
  // And at a step's admission: an instruction written since the lane's last
  // application attempt yields the step (launch; impl-instruct critique 9 F1).
  const instructionsUntried = admissionRecheck(mainRoot, macroId);
  const pendingHandoffs = () => {
    const ids = listRecordIds(mainRoot, macroId, 'holds');
    return ids.state === 'ok' ? ids.ids.filter((id) => holdStateOf(mainRoot, macroId, id).state === 'pending') : [];
  };

  // The tick (Decision 1, item 6): a release, a parked lane quiet for a whole
  // interval since its digest changed, a lane laneBusy held back, or a hold
  // record the owner wrote, wakes the loop. It reads files only, and never
  // judges: the loop's look does.
  const pollWake = () => {
    // A lane laneBusy held back is due again once a tick has passed; the loop
    // lets it go at its next decision. The tick never clears it itself: one
    // during the busy refusal's own cleanup would leave nothing to retry it,
    // and the run would end beside it.
    let found = busy.size > 0;
    if (found) busyDue = true;
    // A lane whose instructions an attempt left pending is tried again at
    // the tick (Decision 7, item 3), its step deferred until then.
    if (instructDeferred.size > 0) found = true;
    // The owner's hold records (Decision 2): a hold set, a release.
    const hk = holdsKey();
    if (instructionsSeen.poll()) { instructTried.clear(); found = true; }
    if (hk !== holdsSeen) { holdsSeen = hk; found = true; }
    // A handoff still pending is retried at each tick (Decision 1, item 6),
    // what blocks it can go away without touching a source; one whose lane
    // has a step in flight waits for that step's end, which wakes the loop.
    else if (pendingHandoffs().some((id) => !subtasksInFlight().has(id))) found = true;
    // So is a release a pass left to do: what refused or failed it (an open
    // operation, a lock, a basis that could not be taken) goes away without
    // touching a hold record either.
    else if ([...releaseRetry].some(releaseDue)) found = true;
    const t = now();
    for (const [id, rec] of parked) {
      if (rec.kept) {
        const cur = readPark(mainRoot, macroId, id);
        if (cur.state === 'absent' || (cur.state === 'ok' && cur.record.record_id !== rec.record_id)) {
          candidates.add(id);
          found = true;
          continue;
        }
      }
      // A lane a hold or an unconsumed release keeps from stepping is the
      // owner's: its changes are the person's work, never a resolution, and
      // what ends its gate (a hold record, a comparison) wakes the loop.
      if (gateOf(id)) continue;
      const s = seen.get(id);
      if (!s) continue;
      const d = digestOf(id);
      if (d !== s.digest) { s.digest = d; s.at = t; continue; }
      if ((s.judged === null || d !== s.judged) && t - s.at >= quietMs) { candidates.add(id); found = true; }
    }
    return found;
  };
  const tick = () => {
    tickTimer = null;
    try {
      if (pollWake()) wake();
    } catch { /* the next tick, or the run's end, reads it again */ }
    tickTimer = setTimeout(tick, wakeMs);
  };
  const stopTick = () => {
    clearTimeout(tickTimer);
    tickTimer = null;
    clearTimeout(quietTimer);
    quietTimer = null;
  };
  // How long the run must wait before it ends, in ms, or 0: a parked lane
  // whose digest changed less than the quiet period ago may be in the middle
  // of its resolution. The wait wakes the loop by itself, whatever the tick.
  const quietLeft = () => {
    const t = now();
    let left = 0;
    for (const [id, s] of seen) {
      if (!parked.has(id)) continue;
      // A gated lane's changes are its person's, never its resolution: the
      // run does not wait on them (pollWake).
      if (gateOf(id)) continue;
      const d = digestOf(id);
      if (d !== s.digest) { s.digest = d; s.at = t; }
      // A lane not judged since its park waits only on a change since then:
      // the end's last pass judges it.
      if (d !== (s.judged ?? s.base) && t - s.at < quietMs) {
        const r = quietMs - (t - s.at);
        left = left === 0 ? r : Math.min(left, r);
      }
    }
    return left;
  };
  // The run's lane entries in run.json while it lives, for `status`.
  const publish = () => {
    run.lanes = { n: N, lanes: lanesSummary() };
    writeRun(runDir, run);
  };

  // A park a dead run left (`creating`, `in-flight`), judged from its ledger
  // before the run acts on the lane: a verdict that drains, an interrupt, an
  // error or a pass ends it; a lane verdict, or none, parks the lane.
  async function recover(rec) {
    const id = rec.subtask_id;
    const fin = rec.state === 'in-flight' ? stepVerdict(rec.run_dir, rec.seq) : null;
    const outcome = fin?.outcome ?? null;
    // The scope the run judged the verdict in, recorded on its finished line;
    // a line from before it has its reason and teardown only.
    const scope = fin?.halt_scope ?? null;
    const runWide = scope ? scope !== 'lane' : (RUN_WIDE_REASONS.includes(outcome) || fin?.group_teardown === 'lingering' || (fin?.scope_teardown != null && fin.scope_teardown.state !== 'gone'));
    if (outcome === 'ok' || outcome === 'interrupted' || outcome === 'error' || runWide) {
      await parkOp(() => deletePark(mainRoot, macroId, id, { expect: rec.record_id, event: 'settled', fields: { run_id: runId, recovered_from: rec.run_id, outcome } }));
      return;
    }
    markers.set(id, rec.record_id);
    const what = rec.state === 'creating' ? `the creation of its lane in run ${rec.run_id}` : `step ${rec.seq} of run ${rec.run_id} (${rec.step_kind ?? '?'})`;
    await park({
      reason: outcome ?? 'owner-choice', subtaskId: id, seq: rec.seq ?? null, stepKind: rec.step_kind ?? null,
      detail: outcome
        ? `${what} ended ${outcome}, and that run stopped before it recorded the park`
        : `${what} ended with no verdict: that run stopped before it judged it, so what it did is not known`,
    });
  }

  // At a run's start (Decision 1, item 3), before reconciliation: every park
  // the macro keeps. One that no longer applies retires; one the owner's
  // `--lane <id> --next` names ends; a marker a dead run left is judged from
  // its ledger; a park whose fingerprint is unchanged, or cannot be compared,
  // parks its lane again at once, and one whose record changed is picked up.
  async function loadKept() {
    const r = readParks(mainRoot, macroId);
    if (r.problem) {
      drain({ reason: 'owner-choice', detail: `the macro's kept parks cannot be read (${r.problem})`, scope: 'run' });
      return;
    }
    const retire = new Set(retiring(r.records, c.view));
    for (const e of r.records) {
      const id = e.subtaskId;
      // What this run read there: a record id, or the bytes of one that
      // cannot be read; either is all that this run ends.
      const read = e.state === 'ok' ? { expect: e.record.record_id } : { expectDigest: e.digest ?? null };
      const rid = read.expect;
      if (retire.has(id)) {
        await parkOp(() => deletePark(mainRoot, macroId, id, { ...read, event: 'retired', fields: { run_id: runId } }));
        continue;
      }
      if (forced.has(id)) {
        await parkOp(() => deletePark(mainRoot, macroId, id, { ...read, event: 'forced', fields: { run_id: runId } }));
        appendLaneEvent(runDir, { event: 'resumed', subtask_id: id, why: 'forced', record_id: rid ?? null, run_id: runId, at: at() });
        publishResumed(id, 'forced');
        out(`  lane ${id}: its kept park ends: --lane ${id} --next names it`);
        continue;
      }
      if (e.state !== 'ok') {
        const rec = {
          subtask_id: id, state: 'unreadable', record_id: null, kept: true, release_only: true, reason: 'owner-choice',
          detail: `its park record ${e.file} cannot be read (${e.error}); release it to drop the record`, pointer: e.file, since: at(),
          resolution: resolutionOf({ pointer: e.file }, id, true),
        };
        parked.set(id, rec);
        Object.assign(lane(id), { park: showPark(rec), halt: { reason: rec.reason, detail: rec.detail } });
        out(`■ lane ${id}: ${rec.reason} — ${rec.detail}`);
        continue;
      }
      const rec = e.record;
      if (rec.state !== 'parked') { await recover(rec); continue; }
      // A lane a hold or an unconsumed release keeps from stepping (Decision
      // 2, items 7 and 11) keeps its park as it is, never compared: the
      // release's consumption ends it, a rejection's park replaces it, and no
      // change the person made while it was held picks it up.
      if (gateOf(id)) {
        // A rejection's park this run's first comparison wrote is applied already.
        if (parked.get(id)?.record_id === rec.record_id) continue;
        parked.set(id, { ...rec, kept: true });
        watch(id);
        Object.assign(lane(id), { park: showPark(rec), halt: { reason: rec.reason, detail: rec.detail, ...(rec.review ? { review: rec.review } : {}) }, ...(rec.proposals?.length ? { proposals: rec.proposals } : {}) });
        out(`■ lane ${id}: ${rec.reason} — ${rec.detail} (kept since run ${rec.run_id}; ${gateOf(id)})`);
        continue;
      }
      // The digest before the look the fingerprint is taken from (`watch`).
      const before = digestOf(id, rec.reason);
      const fp = await fingerprintNow(id);
      // A look that could not be read keeps the park as it is.
      const cmp = fp.unread ? 'unchanged' : compareKept(rec, fp);
      if (cmp === 'changed') {
        await parkOp(() => deletePark(mainRoot, macroId, id, { expect: rec.record_id, event: 'resumed', fields: { run_id: runId, why: 'its record changed' } }));
        appendLaneEvent(runDir, { event: 'resumed', subtask_id: id, why: `its record changed since run ${rec.run_id} parked it`, record_id: rec.record_id, run_id: runId, at: at() });
        publishResumed(id, 'record-changed');
        out(`  lane ${id}: picked up again (its record changed since run ${rec.run_id} parked it)`);
        continue;
      }
      parked.set(id, { ...rec, kept: true });
      watch(id, fp.fresh ? before : null);
      Object.assign(lane(id), { park: showPark(rec), halt: { reason: rec.reason, detail: rec.detail, ...(rec.review ? { review: rec.review } : {}) }, ...(rec.proposals?.length ? { proposals: rec.proposals } : {}) });
      out(`■ lane ${id}: ${rec.reason} — ${rec.detail} (kept since run ${rec.run_id}${cmp === 'incomparable' ? `; release it to pick it up: ${rec.resolution?.release ?? releaseCommand({ subtaskId: id, macroId, repoRoot })}` : ''})`);
    }
  }
  const holdFor = async (l) => {
    const lock = await holdLane(l, { record, now });
    c.locks.push(lock);
    return lock;
  };
  const letGo = (l) => {
    if (!l?.lock) return;
    const i = c.locks.indexOf(l.lock);
    if (i !== -1) c.locks.splice(i, 1);
    l.lock.release();
    l.lock = null;
  };

  // Every subtask with a step in flight, the done's own included (Decision 6:
  // left alone until that step ends).
  // A lane whose verification batch is open is left out of the decision, as
  // a lane with a step in flight is (ADR-0068 Decision 5, P10).
  const subtasksInFlight = () => new Set([...[...inflight.values()].filter((e) => e.subtaskId).map((e) => e.subtaskId), ...(verifyActive ? [verifyActive.subtaskId] : [])]);
  const driverBusy = () => [...inflight.values()].some((e) => !e.lane);

  // -------------------------------------------------------------------
  // ADR-0068 Decision 5 — verification batches (verify-run.mjs). One at a
  // time across the lanes, in the order their requests were recorded. A batch
  // waiting or running holds no worker capacity (room() counts workers), takes
  // no reservation and is charged nothing, and is no step of --max-steps. Only
  // a running check is in flight: a hold's handoff waits for it and the run
  // does not end before it; a request that waits in the queue is not in
  // flight, and the workflow keeps it for the next decision or run. A hold, a
  // drain or the run's interrupt is read before each check (the interrupt
  // also stops a running one); the tree digest and the selection run off the
  // loop, and the persona's writes in child processes, so the run's other
  // workers are supervised meanwhile.
  const vcfg = c.verify ?? { offer: { offered: false, why: 'this driver was given no offer' } };
  const offer = vcfg.offer;
  const verifyQueue = new Map(); // subtask id → { step, recordedAt, view }
  // Each lane's last verification step that changed nothing (its request and
  // outcome): one slot per lane, so two lanes whose such steps alternate are
  // each still caught on their second in a row.
  const verifyNoop = new Map(); // subtask id → key
  const verifyOps = vcfg.ops ?? {
    treeDigest: async (lanePath) => {
      const r = await task('verifyTree', { lane: lanePath }, lanePath);
      if (r.error) throw new Error(r.error);
      return r.value;
    },
    select: async (a) => {
      const r = await task('verifySelect', a, a.lane);
      if (r.error) throw new Error(r.error);
      return r.value;
    },
  };
  // The commit gate's reads of a lane besides its tree digest (its status,
  // its content without HEAD, its selection base), off the loop too: one
  // task per lane and read (`ops.gateRead`, when the caller gives one, in
  // its place). An answer that cannot be had throws, and the fact fails
  // closed.
  const gateReadOf = async (lanePath) => {
    const a = { lane: lanePath, integration: baseline, baseline: offer.baseline };
    if (typeof vcfg.ops?.gateRead === 'function') return vcfg.ops.gateRead(a);
    const r = await task('gateRead', a, lanePath);
    if (r.error) throw new Error(r.error);
    return r.value;
  };
  // The queue is the decision's: each turn, the lanes it gives a verification
  // step, each kept with the time its request was recorded; a request a person
  // replaced (a held lane's verb) leaves it. A batch spawns no worker, so the
  // throttle of new workers never holds it back (`newLane`).
  const syncVerifyQueue = (steps, view) => {
    const now1 = new Set(steps.map((x) => x.subtaskId));
    for (const id of [...verifyQueue.keys()]) if (!now1.has(id)) verifyQueue.delete(id);
    for (const x of steps) {
      const recordedAt = view.children?.[x.subtaskId]?.verify?.recorded_at ?? at();
      const was = verifyQueue.get(x.subtaskId);
      verifyQueue.set(x.subtaskId, { step: { ...x, newLane: false }, recordedAt: was?.recordedAt === recordedAt ? was.recordedAt : recordedAt, view });
    }
  };
  // The first request in order whose lane admits it starts (`admit`, as a
  // worker step's: the lane prepared, no persona operation open in it, an
  // owner's rebinding told first); a lane laneBusy holds back, or a hold
  // stops, waits, and the next request may start. A refusal that halts parks
  // its lane or drains the run; a yield ends the turn's pump, and the run
  // decides again (`again`).
  async function pumpVerify() {
    if (verifyActive || draining || c.interrupted() || verifyQueue.size === 0) return { again: false };
    // An exhausted budget starts nothing, a batch included; the request survives.
    if (budget.exhausted()) return { again: false };
    const order = [...verifyQueue.entries()].sort((a, b) => String(a[1].recordedAt).localeCompare(String(b[1].recordedAt)) || String(a[0]).localeCompare(String(b[0])));
    for (const [id, q] of order) {
      if (gateOf(id) || parked.has(id)) continue;
      const r = await admit(q.step, q.view);
      if (r.admitted) { verifyQueue.delete(id); return { again: false }; }
      if (r.halt) {
        verifyQueue.delete(id);
        await halted(r.halt, null, q.view);
        if (draining || c.interrupted()) return { again: false };
        continue;
      }
      if (r.busy || r.held) continue;
      return { again: r.again === true };
    }
    return { again: false };
  }
  // A verification batch, once its admission passed (`launch`, Admitted).
  function startVerifyStep(s, held, view, before) {
    const id = s.subtaskId;
    const child = view.children?.[id];
    seq += 1;
    const mine = seq;
    // The owner's forced step is taken here, and given back when the batch
    // yields before it starts (`stopped`): it has not run yet.
    const forcedStep = s.forced ? forced.get(id) ?? null : null;
    if (s.forced) forced.delete(id);
    // A batch spawns no worker: the lane's first worker in this run is still
    // a new lane's, which the throttle gates (`started` is the workers').
    unused.delete(id);
    busyNotes.delete(id);
    delete lane(id).waits_for;
    const command = renderStep(s, { macroId, runId });
    appendStep(runDir, {
      event: 'started', seq: mine, lane: id, kind: 'verify', command, subtask_id: id, forced: s.forced === true, cwd: held.path,
      step_budget_usd: 0, started_at: new Date(now()).toISOString(), fingerprint_before: laneFingerprint(before, id),
    });
    out(`[${mine}] lane ${id}: verify${s.forced ? ' · the owner\'s rerun' : ''}`);
    lane(id).last_step = { seq: mine, kind: 'verify', verb: null, command, outcome: 'running' };
    // A pending instruction with a next step, which replaces a request not
    // running, or a record that cannot be read (whether it holds one cannot
    // be told); never beside the owner's rerun, which one written since waits
    // for.
    const stepPending = () => {
      if (s.forced === true) return false;
      const p = pendingInstructionSteps(mainRoot, macroId, id, { subtask: (view.macro?.fm?.plan?.subtasks ?? []).find((x) => x?.id === id) });
      return Boolean(p?.entries || p?.unreadable);
    };
    const job = {
      runId, seq: mine, runDir, mainRoot, workflowPath: child.path, workflowId: child.workflow_id, subtaskId: id, lane: held.path,
      engineerRoot: roots.engineer, offer, verb: child.verb ?? null, forcedRerun: s.forced === true && s.rerun === true,
      // C168: the owner's forced step, whose batch authorizes the request's
      // checks at LOW (verify-journal.mjs forcedAuthority).
      forced: s.forced === true,
      requestKnown: requestKnownIn([repoRoot, mainRoot], id),
      // Decision 7, item 5 — once a batch a dead driver left open is ended,
      // what is left of it is a request not running, which a pending
      // instruction with a step replaces: the step gives the lane back
      // rather than continue it. Not for the owner's rerun, which an
      // instruction written since waits for.
      yieldsToInstruction: stepPending,
      // Item 5 at the batch's start (impl-instruct critique 10 F1): one
      // written while the batch was prepared, after this admission's
      // recheck, replaces the request too; once per record, as there.
      instructionWrittenSince: () => stepPending() && instructionsUntried(id, instructTried.get(id)?.key ?? null),
      base: selectionBase({ lane: held.path, integration: baseline, baseline: offer.baseline }),
      checkEnv: checkEnvOf(workerEnv(env, { runId, seq: mine, roots, remotes: c.remotes ?? {}, stateBase: stateRoot.root, autopilotToken: c.token })),
      personaEnv: personaEnvOf(env),
      // Each check's own TMPDIR (verify-run.mjs runStep; scratch.mjs).
      scratch: c.scratch ?? null,
    };
    const entry = { seq: mine, subtaskId: id, cwd: held.path, before: view, result: null, state: 'running', waiting: null, groups: new Set(), forcedStep };
    const note = () => {
      run.verifying = { seq: mine, subtask_id: id, state: entry.state, ...(entry.waiting ? { holder: entry.waiting.holder, holder_pid: entry.waiting.pid ?? null } : {}) };
      try { writeRun(runDir, run); } catch { /* the next write records it */ }
    };
    entry.handle = vcfg.startVerify({
      job, ops: verifyOps, now, ...(vcfg.bounds ? { bounds: vcfg.bounds } : {}),
      // An exhausted budget drains the run (another lane's step may have spent
      // the last of it): no check starts after it.
      stopCause: () => (gateOf(id) ? 'hold' : (draining || budget.exhausted()) ? 'drain' : null),
      onWait: (w) => {
        entry.state = w ? 'waiting' : 'running';
        entry.waiting = w;
        if (w) out(`  lane ${id}: verification waits for the heavy-work lock, held by ${w.holder}${w.pid ? ` (pid ${w.pid})` : ''}`);
        note();
      },
      register: async (g) => {
        const group = { pid: g.pid, pgid: g.pgid, fingerprint: await processFingerprint(g.pid), session_id: null, lane: id, subtask_id: id, cwd: held.path, verify: true };
        const added = [];
        try {
          for (const l of [c.macroLock, held.lock]) added.push(l.addWorkerGroup(group));
        } catch (e) {
          for (const a of added) a.release();
          throw e;
        }
        entry.groups.add(g.pgid);
        return [{ release: () => { entry.groups.delete(g.pgid); for (const a of added) a.release(); } }];
      },
    });
    verifyActive = entry;
    note();
    entry.handle.done.then((r) => { entry.result = r; wake(); });
    return { admitted: true };
  }
  async function settleVerify(entry) {
    verifyActive = null;
    const r = entry.result;
    const id = entry.subtaskId;
    if (r.batch && !r.batch.end) openBatches.add(id);
    else openBatches.delete(id);
    // A group that outlived SIGKILL keeps the run's locks from now. The look
    // comes next, and the verdict after it: an interrupt that comes while it
    // awaits is judged as one that came during the batch.
    if (r.lingering || r.retained) c.markLingering();
    // A batch that yielded before it started ran nothing: the owner's rerun
    // it carried stays for the batch that runs.
    if (r.outcome === 'stopped' && entry.forcedStep && !forced.has(id)) forced.set(id, entry.forcedStep);
    const after = await look(entry.cwd, false);
    let verdict = null;
    if (r.lingering) {
      verdict = { reason: 'worker-failed', detail: `a verification check's process group (${r.lingering}) is still there after SIGKILL; the run keeps its locks until that group is empty (ps -g ${r.lingering})`, scope: 'run' };
    } else if (r.retained) {
      // ADR-0023, the harness bullet (C154): the check's harness ownership
      // was not let go; the run keeps the check's locks and scratch.
      verdict = { reason: 'worker-failed', detail: `a verification check's mutation harness left work that is not over: ${r.retained}; while this driver lives it keeps its locks, and once it has ended its open-run record and the check's temporary directory stay (heavy work waits behind the harness's own lock ownership) until that work reads gone — another run's other work is not held back`, scope: 'run' };
    } else if (c.interrupted()) {
      // The owner's interrupt is judged before what the step returned: a
      // Ctrl-C reaches the persona's writes too, and the step they fail is no
      // lane's to park (ADR-0068 Decision 1, item 1), as a worker step's
      // settle (after its look) and the serial driver judge it.
      verdict = { reason: 'interrupted', detail: 'the owner interrupted the run' };
    } else if (r.outcome === 'halt') {
      verdict = { ...r.halt, subtaskId: id };
    } else if (r.outcome === 'error') {
      verdict = { reason: 'owner-choice', detail: `the verification step of subtask ${id} failed: ${r.detail}`, subtaskId: id };
    } else if (r.outcome === 'stopped') {
      // A batch that yielded before it started. One the driver's own read
      // stopped is the owner's hold (or a drain), however often it comes and
      // goes; a hold this run reads keeps the request queued (pumpVerify
      // passes a held lane by), and a drain or a spent budget starts no batch
      // again. One that only the persona's refusal named, which this run does
      // not read at the settle either (a hold withdrawn since, or a hold
      // protocol the run cannot read), is decided again; a second such yield
      // in a row on the same request parks the lane no-progress rather than
      // loop, a verification step being no step of --max-steps.
      const key = `${id}:${entry.before.children?.[id]?.verify?.request_id ?? ''}:stopped:${r.cause ?? ''}`;
      if (r.refusal !== true || gateOf(id) || draining || budget.exhausted()) verifyNoop.delete(id);
      else {
        if (verifyNoop.get(id) === key) verdict = { reason: 'no-progress', detail: `the verification step of subtask ${id} yielded twice in a row to a ${r.cause ?? 'stop'} this run does not read (${r.detail}): the persona refuses the lane's writes as a held lane's`, subtaskId: id };
        verifyNoop.set(id, key);
      }
    } else if (r.instruction === true) {
      // A batch that yielded to an instruction written while it was prepared
      // (item 5): each such yield takes an owner's write, so it is no step
      // that changed nothing.
      verifyNoop.delete(id);
    } else if (!r.wrote && (r.outcome === 'none' || r.outcome === 'resume')) {
      const key = `${id}:${entry.before.children?.[id]?.verify?.request_id ?? ''}:${r.outcome}`;
      if (verifyNoop.get(id) === key) verdict = { reason: 'no-progress', detail: `the verification step of subtask ${id} changed nothing twice (${r.detail ?? r.outcome})`, subtaskId: id };
      verifyNoop.set(id, key);
    } else {
      verifyNoop.delete(id);
    }
    appendStep(runDir, {
      event: 'finished', seq: entry.seq, lane: id, kind: 'verify', ended_at: new Date(now()).toISOString(), cost_usd: 0, cost_charged_usd: 0,
      verify: {
        outcome: r.outcome, follow: r.follow ?? null,
        batch: r.batch ? { batch_id: r.batch.batch_id, continues: r.batch.continues ?? null, restart: r.batch.restart === true, end: r.batch.end ?? null, cause: r.batch.cause ?? null, checks: r.batch.checks ?? [], total: r.batch.total ?? null } : null,
      },
      fingerprint_after: after.lookError ? null : laneFingerprint(after, id), outcome: verdict ? verdict.reason : 'ok',
    });
    run.verifying = null;
    writeRun(runDir, run);
    if (report.get(id)?.last_step?.seq === entry.seq) report.get(id).last_step.outcome = verdict ? verdict.reason : 'ok';
    out(`    [${entry.seq}] lane ${id} verify ${r.batch ? `batch ${r.batch.batch_id}: ${r.batch.end ?? 'open'} after ${(r.batch.checks ?? []).length} of ${r.batch.total ?? '?'} check(s)` : r.outcome}${verdict ? ` → ${verdict.reason}` : ''}`);
    if (verdict) await halted({ ...verdict, seq: entry.seq, stepKind: 'verify' }, after.lookError ? null : after);
  }

  const driftNow = async () => (seq > 0 ? driftOf(pinned, await resolveRootsNow({ env })) : []);
  // The plugin code the first worker loaded is pinned at its init, not at its
  // end: workers run at once, and a second one must load the same paths.
  const checkInit = (cwd) => (plugins) => {
    const problem = c.helpers.provenanceProblem(plugins, { pinned, repoRoot, loaded })
      ?? (cwd === repoRoot ? null : c.helpers.provenanceProblem(plugins, { pinned, repoRoot: cwd, loaded }));
    if (problem) return problem;
    for (const name of PLUGINS) {
      const p = (plugins ?? []).find((x) => x?.name === name && /@agentic-plugins$/.test(x?.source ?? '')) ?? (plugins ?? []).find((x) => x?.name === name);
      if (p?.path && !loaded[name]) loaded[name] = canonical(p.path);
    }
    return null;
  };
  // Every step that ended is settled before anything new starts, and an
  // admission that awaited (a look, a lock, the roots) asks again.
  const mustYield = () => c.interrupted() || draining || ended.length > 0;
  // The throttle's answer for a new lane now, with the workers in flight now:
  // the turn asks it, and an admission asks it again before it creates the
  // lane and before it spawns.
  const gate = (refreshable = false) => gateNewLane(throttle, { nowSec: now() / 1000, inFlight: inflight.size, refreshable });
  // Why a new lane waits, printed when it changes.
  const noteThrottle = (why) => {
    if (why && why !== throttleNote) out(`  ${why}`);
    throttleNote = why ?? null;
  };

  // ---------------------------------------------------------------------
  // One step: admitted, placed, checked, spawned.

  // A lane laneBusy holds back until the next tick, and what it waits for,
  // printed when it changes and kept in its report: the run never waits on
  // an open operation without naming it.
  function holdBack(id, why) {
    busy.add(id);
    const line = typeof why === 'string' ? why : 'a persona operation is open in it';
    if (busyNotes.get(id) === line) return;
    busyNotes.set(id, line);
    out(`  lane ${id}: waits: ${line}`);
    lane(id).waits_for = line;
    publish();
  }

  async function admit(s, view) {
    if (!STEP_KINDS.includes(s.kind)) throw new Error(`policy returned an unknown step kind ${s.kind}`);
    // A verification batch takes no reservation (Decision 5): it is charged
    // nothing, and the queue has already asked the budget.
    if (s.kind === 'verify') return admitWith(s, view, null);
    const r = budget.reserve();
    if (r.exhausted) return { halt: asHalt({ reason: 'budget', detail: r.detail }) };
    if (r.wait) return { stop: true, why: r.why };
    return admitWith(s, view, r.reservation);
  }
  async function admitWith(s, view, reservation) {
    // A refusal with no halt is a yield: something changed while the step was
    // admitted, and the run decides again.
    const refuse = (h) => {
      if (reservation) budget.settle(reservation, { spawned: false });
      return h ? { halt: asHalt(h) } : { stop: true, again: true };
    };
    try {
      const r = await launch(s, view, reservation, refuse);
      if (!r.admitted && s.subtaskId) {
        // A refusal that parks the lane keeps its marker, which the park
        // takes over, and the worktree a failed creation may have left, part
        // of the lane's fingerprint (ADR-0068 Decision 1, item 5); any other
        // settles the marker.
        const parks = Boolean(r.halt) && haltScope(r.halt, view) === 'lane';
        if (!parks) await unmark(s.subtaskId);
        // A lane this admission created and then did not use goes at once
        // (Decision 5: a yield, a throttle, a drain leaves no lane without its
        // step); an interrupted run keeps it, as it keeps every lane.
        if (!parks && unused.has(s.subtaskId) && !c.interrupted()) await removeUnused(s.subtaskId);
      }
      return r;
    } catch (e) {
      // An error before the step was in flight releases its reservation; one
      // after is the unwind's (every step in flight is settled there).
      if (reservation && (!inflight.has(seq) || inflight.get(seq).reservation !== reservation)) budget.settle(reservation, { spawned: false });
      throw e;
    }
  }

  async function launch(s, view, reservation, refuse) {
    const id = s.subtaskId ?? null;
    // A held subtask is never dispatched, stepped or recorded done: a hold set
    // between the decision and this admission stops it here.
    if (gateOf(id)) return { ...refuse(null), again: false, held: true };
    const inLane = s.lane === true;
    // A verification batch is admitted to its lane as a worker step is, and
    // only there: the lane prepared, the persona operations and the owner's
    // rebinding asked, the plan's approval and the checkout read (ADR-0068
    // Decision 5, items 1 and 9). It spawns no worker, so the step's
    // placement is not its (its persona writes take no state base).
    const batch = s.kind === 'verify';

    // A lane is created once its first step is admitted (Decision 5), and
    // only while that step may still start: a draining or throttled run
    // creates no lane. What the lane layer fails at is this lane's halt.
    // ADR-0068 Decision 1, item 6: no worker spawns into a lane with a persona
    // operation open, and no lane is created for one; the lane waits for the
    // next tick. Asked again after the creation's marker, which awaits a
    // lock, and right before the spawn.
    const occupied = inLane ? laneBusy(id, view) : false;
    if (occupied) {
      holdBack(id, occupied);
      return { ...refuse(null), again: false, busy: true };
    }

    // ADR-0068 Decision 8, item 4 — a note the owner's approval did not
    // finish telling reaches the child before its next step, never mid-step:
    // the lane is idle here, and no persona operation is open in it (the
    // check above; rebind-boundary.mjs). Told, the step yields, and the run
    // admits it again from a fresh look, every check below included, with the
    // note in its progress baseline. The writer is a group of the run's
    // locks while it writes. A note that cannot be told parks this lane only,
    // as does a child the binding writes' told check refuses (rebindDue's
    // 'refused'), with the check's own way out: the recorded owner, or, with
    // none, the child this look selected.
    const due = id ? rebindDue(view.macro?.fm, id, { macroPath: view.macro?.path, selected: view.children?.[id]?.workflow_id ?? null }) : null;
    const toldBefore = toldLanes.delete(id);
    if (due && toldBefore) {
      return refuse({
        reason: 'owner-choice', subtaskId: id,
        detail: stillHeldDetail({ macroPath: view.macro?.path, macroId, subtaskId: id, due: due.due, why: due.why ?? null }),
      });
    }
    if (due) {
      const told = await (c.deliverRebindings ?? deliverAtBoundary)({
        roots, macroPath: view.macro.path, macroId, subtaskId: id, repoRoot, env, runId, token: c.token, due: due.due, why: due.why ?? null,
        hold: holdAt(repoRoot, id),
        // A group that outlived SIGKILL keeps the run's locks, and nothing
        // more starts beside it: it drains the run, as a task's does.
        onLingering: () => c.markLingering(),
      });
      if (told.lingering) return refuse({ reason: 'worker-failed', detail: told.detail, subtaskId: id, scope: 'run' });
      if (!told.ok) return refuse({ reason: 'owner-choice', detail: told.detail, subtaskId: id });
      out(`  lane ${id}: told its child the owner's instruction change before its next step`);
      toldLanes.add(id);
      return refuse(null);
    }
    let createdNow = false;
    if (inLane && !lanes.has(id)) {
      if (mustYield() || (s.newLane && !gate().start)) return refuse(null);
      const subtask = (view.macro?.fm?.plan?.subtasks ?? []).find((x) => x?.id === id);
      // The marker goes up before the creation (ADR-0068 Decision 1, item 3).
      // It awaits the park records' lock: what changed meanwhile is asked
      // again before the creation, and a refusal settles it (`admit`).
      await mark(id, 'creating', { step_kind: s.kind });
      if (mustYield() || (s.newLane && !gate().start)) return refuse(null);
      // A hold that appeared while the marker awaited its lock stops the
      // creation here (Decision 2, item 3).
      if (gateOf(id)) return { ...refuse(null), again: false, held: true };
      const occupiedNow = laneBusy(id, view);
      if (occupiedNow) {
        holdBack(id, occupiedNow);
        return { ...refuse(null), again: false, busy: true };
      }
      const created = await task('createLane', { home, checkout: repoRoot, macroId, subtask, view, baseline, runId, runDir, nowMs: now() }, repoRoot, id);
      const made = created.error
        ? { ok: false, failed: true, halt: { reason: 'owner-choice', detail: `subtask ${id}'s lane could not be created: ${created.error}` } }
        : created.value;
      for (const line of made.lines ?? []) out(`  ${line}`);
      // A lane exists, or may (a creation that failed part way): this run
      // created it, and no step has used it yet.
      if (made.ok || made.lane || made.failed) unused.add(id);
      if (!made.ok) {
        Object.assign(lane(id), {
          path: made.lane?.path ?? (made.failed ? pathOf(id) : null), branch: subtask?.branch ?? null,
          note: made.failed ? 'creation failed' : (made.lane ? 'created, not used' : 'never created'),
        });
        return refuse({ ...made.halt, subtaskId: id });
      }
      let lock;
      try {
        lock = await holdFor(made.lane);
      } catch (e) {
        Object.assign(lane(id), { path: made.lane.path, branch: made.lane.branch, note: 'created, not used' });
        // Another participant in the lane's lock lies outside its fingerprint.
        return refuse({ reason: 'owner-choice', detail: `the lane ${made.lane.path}: ${e instanceof LockHeldError ? e.message : `its worktree lock could not be taken (${e?.message ?? e})`}`, subtaskId: id, releaseOnly: true });
      }
      lanes.set(id, { ...made.lane, state: 'created', lock });
      createdNow = true;
      Object.assign(lane(id), { path: made.lane.path, branch: made.lane.branch, note: 'created' });
      out(`  lane ${id}: created ${made.lane.path} on ${made.lane.branch} (${made.lane.form})`);
    }
    const held = inLane ? lanes.get(id) : null;
    const cwd = inLane ? held.path : repoRoot;

    // The checks that read a checkout, on the checkout the step runs in, from
    // a fresh look at it; a lane step is judged against that look.
    // The driver's own checkout is every lane's (each done runs there): what
    // it fails drains the run (ADR-0068 Decision 1, item 1).
    const before = inLane ? await look(cwd, false) : view;
    if (mustYield()) return refuse(null);
    const own = inLane ? {} : { scope: 'run' };
    if (before.lookError) return refuse({ reason: 'owner-choice', detail: `the look at ${cwd} failed: ${before.lookError}`, subtaskId: id, ...own });
    const problem = checkoutProblem(before);
    if (problem) return refuse({ ...problem, subtaskId: id, ...own });
    if (inLane) {
      const approval = before.ready?.approval;
      if (!(approval?.status === 'approved' && approval?.hash_ok === true)) {
        return refuse({ reason: 'plan-unapproved', detail: `the plan's approval no longer holds (${approval?.status ?? 'no approval facts were read'}${approval?.status === 'approved' ? ', the plan changed since' : ''}); review it and approve it with /orchestrator:approve --workflow=${macroId}` });
      }
    }
    // A lane this admission did not create — a prepared one (row 4) — was
    // cut from the baseline as it was then: its dispatch is checked against
    // the baseline as it is now. A lane created by this admission was cut
    // from it just now, and one an admission created and did not use is gone.
    if (inLane && s.kind === 'dispatch' && !createdNow) {
      // The baseline is the run's footing, not the lane's (Decision 1, item 1).
      const fetched = await task('fetchBaseline', { checkout: repoRoot, baseline });
      if (mustYield()) return refuse(null);
      if (fetched.error) return refuse({ reason: 'owner-choice', detail: `the baseline of the prepared lane ${cwd} could not be read: ${fetched.error}`, subtaskId: id, scope: 'run' });
      const f = fetched.value;
      if (!f.ok) return refuse({ ...f.halt, subtaskId: id, scope: 'run' });
      // Its branch is never advised away unconditionally: one the baseline
      // was rewound under carries commits it lacks (ADR-0062 Decision 2,
      // amendment of 2026-10-27).
      if (before.git.head !== f.tip) {
        return refuse({ reason: 'owner-choice', detail: `the prepared lane ${cwd} (subtask ${id}, branch ${held.branch}) is at ${before.git.head?.slice(0, 12) ?? '?'}, but ${f.ref} is at ${f.tip.slice(0, 12)}: the baseline moved since the lane was cut; remove the lane (git worktree unlock ${cwd} && git worktree remove ${cwd}), then relaunch. Delete ${held.branch} too only when git rev-list ${f.ref}..${held.branch} prints nothing: otherwise it carries commits the baseline lacks, and the next run judges it as a branch with no lane (row 12)`, subtaskId: id });
      }
    }
    // The lane's marker names this step before its worker exists (ADR-0068
    // Decision 1, item 3): a run that dies before it records the step's
    // verdict leaves the lane for the next run to judge from this ledger.
    // A done's too: a done whose worker could not spawn parks its lane. It
    // is written before the admission's last await, so every check below
    // runs after it, with nothing awaited between them and the spawn; a
    // refusal settles it (`admit`). A batch has none: a run that dies during
    // it leaves the batch open, which the next run's step ends from the
    // journal (Decision 5, item 10), where a marker would park the lane; the
    // marker of the lane's creation is settled before it.
    // The commit gate, at the admission: the lane was prepared since the
    // decision read its tree, so the tree is digested afresh, and a commit
    // decided on another tree is not started; the run decides again, on the
    // tree as it is. A tree that cannot be digested here parks the lane: the
    // decision would meet the same tree again, with no step to end the turn.
    // Before the admission's last await, so the checks below it (a signal, a
    // drain, a step that ended meanwhile) run after this one too.
    // An interrupted commit taken up on the content of its admission
    // (`s.suite.admitted`) is compared by that content, since its own commit
    // moved the tree digest; every other gated commit, by the tree.
    if (!batch && inLane && s.kind === 'commit' && s.suite) {
      const byContent = s.suite.admitted === true;
      let treeNow = null;
      try { treeNow = byContent ? ((await gateReadOf(cwd))?.content ?? null) : await verifyOps.treeDigest(cwd); } catch { treeNow = null; }
      if (typeof treeNow !== 'string') return refuse({ reason: 'owner-choice', detail: `the lane's tree cannot be read as its commit is admitted, so the commit gate cannot say the suite passed on it; the step did not start`, subtaskId: id });
      if (treeNow !== (byContent ? s.suite.content : s.suite.tree)) {
        out(`  lane ${id}: its tree is not the one the commit gate read; deciding again`);
        return refuse(null);
      }
    }
    // ADR-0072 Decision 1 — a commit settled at MEDIUM (`s.critique`, the
    // outcome it was decided on) is admitted only while the lane's fresh look
    // shows that outcome still current and clean: one a new critique, a moved
    // ledger or a retry made stale since the decision is decided again.
    if (!batch && inLane && s.kind === 'commit' && s.critique) {
      const stale = settledStill(s.critique, before.children?.[id]?.critique ?? null);
      if (stale !== null) {
        out(`  lane ${id}: ${stale}; deciding again`);
        return refuse(null);
      }
    }
    if (batch) await unmark(id);
    else if (id && (inLane || DONE_KINDS.has(s.kind))) await mark(id, 'in-flight', { seq: seq + 1, step_kind: s.kind });
    const drift = await driftNow();
    if (drift.length > 0) return refuse({ reason: 'version-drift', detail: drift.join('; ') });
    // What changed while this admission awaited: a step ended (settled
    // first), a signal, a drain, or the throttle's answer for a new lane (an
    // event, or a part that expired: a five-hour utilization dropped at its
    // reset is unknown, and holds a new lane back beside a worker in flight).
    if (mustYield()) return refuse(null);
    if (s.newLane) {
      const g = gate();
      if (!g.start) { noteThrottle(g.why); return refuse(null); }
    }
    const place = batch ? {} : stepPlacement(s, { lanes, checkout: repoRoot, stateRoot });
    if (place.problem) return refuse({ reason: 'owner-choice', detail: place.problem, subtaskId: id });
    if (gateOf(id)) return { ...refuse(null), again: false, held: true };
    // ADR-0068 Decision 7, item 3 — the owner's instructions are applied
    // before the run chooses the lane's next step: one written since the
    // lane's last application attempt (during the look, the landing report or
    // this admission) yields the step, and the next pass applies it, or
    // defers the lane, before the decision (impl-instruct critique 9 F1).
    // Nothing is awaited from here to the spawn. A lane a pass does not try
    // is left out, as applyInstructions leaves it: its batch open, or its
    // untaken forced step first.
    if (id && !openBatches.has(id) && verifyActive?.subtaskId !== id
      && !(forced.has(id) && launchEntries(mainRoot, macroId, id, launchInstructions).length === 0)
      && instructionsUntried(id, instructTried.get(id)?.key ?? null)) {
      out(`  lane ${id}: an instruction written since its last application attempt comes before this step; deciding again`);
      return refuse(null);
    }
    const occupiedLast = inLane ? laneBusy(id, before) : false;
    if (occupiedLast) {
      holdBack(id, occupiedLast);
      return { ...refuse(null), again: false, busy: true };
    }
    if (batch) {
      const child = view.children?.[id];
      if (!inLane || !child?.path || !child.workflow_id) return refuse({ reason: 'owner-choice', detail: `subtask ${id}'s verification step has no lane or no workflow to run in`, subtaskId: id });
      return startVerifyStep(s, held, view, before);
    }
    // The whole per-step timeout, however long the lane took to prepare: no
    // run clock takes from it (ADR-0063 D1, amendment of 2026-10-13).
    const timeoutSec = reservation.timeoutSec;

    // The commit gate's own record (verify-run.mjs noteGateStep), before the
    // step's; one that cannot be written starts no step.
    try {
      const wfId = id ? before.children?.[id]?.workflow_id : null;
      if (typeof wfId === 'string') noteGateStep({ mainRoot, workflowId: wfId, step: s, runId, seq: seq + 1, at: new Date(now()).toISOString() });
    } catch (e) {
      return refuse({ reason: 'owner-choice', detail: `the commit gate's record could not be written (${String(e?.message ?? e).slice(0, 200)}); the step did not start`, subtaskId: id });
    }
    // Admitted.
    seq += 1;
    const mine = seq;
    if (s.forced && id) forced.delete(id);
    if (inLane) {
      started.add(id);
      unused.delete(id);
      busyNotes.delete(id);
      delete lane(id).waits_for;
    }
    const command = renderStep(s, { macroId, runId });
    // ADR-0071 D5 — the table startRun prepared and recorded.
    const { model, effort } = stepModel(s, options.modelTable);
    const sessionId = randomUUID();
    // The step's own TMPDIR (scratch.mjs), on record before it is made.
    const tmpDir = c.scratch ? c.scratch.stepDir(mine) : null;
    appendStep(runDir, {
      event: 'started', seq: mine, lane: inLane ? id : null, kind: s.kind, command, subtask_id: id, forced: s.forced === true,
      ...(s.suite ? { suite_evidence: s.suite } : {}), ...(s.resume === 'final-verify' ? { resume: 'final-verify' } : {}),
      ...(() => { const ia = stepApplication(mainRoot, macroId, s, before.children?.[id]?.path); return ia ? { instruction_application: ia } : {}; })(),
      session_id: sessionId, model, effort, step_budget_usd: reservation.usd, step_timeout_sec: timeoutSec, cwd,
      stall_detector: options.stallDetector === 'on' ? 'on' : 'log',
      started_at: new Date(now()).toISOString(), fingerprint_before: inLane ? laneFingerprint(before, id) : fingerprint(before),
      ...(tmpDir ? { tmp_dir: tmpDir } : {}),
    });
    out(`[${mine}] ${inLane ? `lane ${id}: ` : ''}${command}${!inLane && id ? ` (subtask ${id})` : ''}${model || effort ? ` · ${model ?? 'default'}/${effort ?? 'default'}` : ''}`);
    // The lane's report names its last step, the done in the driver's checkout included.
    if (id && (inLane || report.has(id))) lane(id).last_step = { seq: mine, kind: s.kind, verb: s.verb ?? null, command, outcome: 'running' };
    const entry = { seq: mine, step: s, subtaskId: id, lane: inLane ? id : null, cwd, before, reservation, groups: [], worker: null, w: null, done: null, tmpDir };
    // The locks a step's group goes on: the macro lock and the lock of the
    // checkout it runs in, never another lane's.
    const groupLocks = () => [c.macroLock, inLane ? held.lock : c.driverLock];
    inflight.set(mine, entry);
    try {
      // A directory that cannot be made fails the step as a spawn that
      // throws does: no step runs with the driver's own TMPDIR.
      if (tmpDir) c.scratch.make(tmpDir);
      entry.worker = c.startWorker({
        cwd, prompt: command, stepKind: s.kind, runId, seq: mine, roots, sessionId, tmpDir,
        stepBudgetUsd: reservation.usd, stepTimeoutSec: timeoutSec, model, effort, rawPath: workerStreamPath(runDir, mine), env,
        remotes: c.remotes, stateBase: place.stateBase, autopilotToken: c.token, onRateLimit,
        // ADR-0068 Decision 5, item 11 — the run's offer, to every worker.
        verifyBaseline: offer.offered ? offer.baseline : null,
        checkInit: checkInit(cwd),
        // ADR-0068 Decision 3 — the run's sampler and this step's recorder
        // of its verdicts (driver.mjs stallOf).
        ...(c.stallOf ? c.stallOf({ seq: mine, lane: inLane ? id : null, subtaskId: id }) : {}),
        ...(c.terminateGroup ? { terminateGroup: c.terminateGroup } : {}),
        // C181 (ADR-0023, the autopilot worker) — the step's scope record, on
        // the step's record and its group's lock entries before the word; a
        // write that fails throws, and a scoped launch then launches nothing.
        recordScope: async (record) => {
          appendStep(runDir, { event: 'scope', seq: mine, lane: inLane ? id : null, scope: record, at: new Date(now()).toISOString() });
          if (record?.state !== 'scoped' && record?.state !== 'abandoned') return;
          // An abandoned record replaces the scoped one: its entries go, and
          // the child that will get the prompt is registered once ready.
          for (const g of entry.groups.splice(0)) g.release();
          if (record.state !== 'scoped') return;
          const pid = record.identity.gate.pid;
          const group = {
            pid, pgid: process.platform === 'win32' ? null : pid, fingerprint: await processFingerprint(pid),
            session_id: sessionId, lane: inLane ? id : null, subtask_id: id, cwd, seq: mine, scope: record,
          };
          for (const l of groupLocks()) entry.groups.push(l.addWorkerGroup(group));
        },
      });
    } catch (e) {
      entry.w = spawnFailure(e, sessionId);
      entry.done = Promise.resolve();
      ended.push(entry);
      wake();
      return { admitted: true };
    }
    entry.done = entry.worker.done.then((w) => { entry.w = w; ended.push(entry); wake(); });
    // The group is on the locks before it has anything to do: the macro lock
    // and the lock of the checkout it runs in, never another lane's. The
    // child registered is the one that will get the prompt; a scoped one is
    // on them already, with its scope (recordScope above).
    const w = entry.worker;
    const ready = await readyOf(w);
    if (ready && Number.isInteger(ready.pid) && !(ready.scoped && entry.groups.length > 0)) {
      const group = {
        pid: ready.pid, pgid: ready.pgid, fingerprint: await processFingerprint(ready.pid),
        session_id: sessionId, lane: inLane ? id : null, subtask_id: id, cwd, seq: mine,
      };
      for (const l of groupLocks()) entry.groups.push(l.addWorkerGroup(group));
    }
    w.begin();
    return { admitted: true };
  }

  // ---------------------------------------------------------------------
  // One step's end: settled, observed, verified, recorded.

  async function settle(entry) {
    const { step: s, subtaskId: id } = entry;
    const w = entry.w;
    inflight.delete(entry.seq);
    settling = entry;
    // C181 — a step scope not read gone is kept as a lingering group is.
    if (lingers(w)) c.markLingering();
    else for (const g of entry.groups) g.release();
    entry.groups = [];
    c.setLastSessionId(w.sessionId);
    if (s.kind === 'finalize') finalizeAttempted = true;
    if (!w.aborted && Array.isArray(w.plugins)) {
      for (const name of PLUGINS) {
        const p = w.plugins.find((x) => x?.name === name);
        if (p?.path && !loaded[name]) loaded[name] = canonical(p.path);
      }
      if (!run.loaded_plugins && Object.keys(loaded).length) run.loaded_plugins = { ...loaded };
    }
    // A step that reported no cost (killed, or a spawn error) is charged its
    // whole reservation.
    const cost = budget.settle(entry.reservation, { spawned: true, costUsd: w.costUsd });
    run.steps = budget.taken;
    run.cost_usd = budget.spent;
    run.cost_complete = budget.costComplete;
    run.accounted_seqs.push(entry.seq);

    // A look that failed, or that could not read the step's peers, once more:
    // a child archived between the scan and its read is a legitimate
    // transition (lookGlobal's rule).
    let after = await look(entry.cwd, !entry.lane);
    if (after.lookError || peersUnlisted(after, id)) after = await look(entry.cwd, !entry.lane);
    let verdict;
    // Whether this step's peers are unaccounted for: the run keeps its
    // open-run record, and the step's finished line says so, so the next
    // run's cleanup searches this step for them (dead-runs.mjs).
    let unaccounted = false;
    const keep = () => { unaccounted = true; c.keepOpenRecord(); };
    // The owner's interrupt is judged first, before a look that failed: an
    // owner stop never parks a lane (ADR-0068 Decision 1, item 1).
    if (after.lookError) keep();
    if ((c.interrupted() && !w.aborted) || w.aborted === 'interrupted') {
      verdict = asHalt({ reason: 'interrupted', detail: 'the owner interrupted the run' });
    } else if (after.lookError && !lingers(w)) {
      // A group that outlived SIGKILL is judged by verifyStep below, whatever
      // the look: it drains the run (ADR-0068 Decision 1, item 1).
      // Unverified, and its peers unknown: the run halts, and keeps its
      // open-run record, so the next run's cleanup cancels the peers that name
      // it (dead-runs.mjs).
      verdict = asHalt({ reason: 'owner-choice', detail: `the look at ${entry.cwd} after step ${entry.seq} failed (${after.lookError}); the step's result could not be verified` });
    } else {
      verdict = verifyStep({ step: s, worker: w, before: entry.before, after });
      // A look that could not read the macro, its readiness or the step's
      // child cannot account for the step's peers: the run keeps its open-run
      // record, as on a failed look, whatever the verdict says.
      if (afterUnread(after, id)) keep();
    }
    let cancelled = [];
    if (verdict && (w.aborted || verdict.reason === 'worker-failed' || verdict.reason === 'interrupted')) {
      const runIds = c.helpers.newPendingRuns(ownChildOnly(entry.before, id), ownChildOnly(after, id), id);
      if (runIds.length > 0) {
        const r = await task('cancelPeerRuns', { runIds, roots, checkout: entry.cwd }, entry.cwd, entry.subtaskId ?? null);
        cancelled = r.error ? runIds.map((runId) => ({ run_id: runId, exit: null, result: r.error })) : r.value;
      }
      // A peer whose cancellation did not go through, or that the look could
      // not list, may still run: the run keeps its open-run record, so the
      // next run's cleanup (or stop) cancels it.
      const settled = peerCancellationOutcome(verdict, cancelled, after.lookError ? null : peersUnlisted(after, id));
      if (settled.keep) keep();
      verdict = settled.verdict;
    }
    // C127: a step that passed after its host closed stdin on its finished
    // report (whatever came after): the peer runs it left on its own subtask's workflows are
    // cancelled and settled, in the checkout it ran in (driver.mjs, as in the
    // serial run). The loop's next look reads what that left.
    let settlements = [];
    if (!verdict && w.reportEof === true) {
      const unlisted = peersUnlisted(after, id);
      if (unlisted) {
        keep();
        verdict = asHalt(reportClosePeersUnlisted(unlisted, id));
      } else {
        const { targets, conflicts } = c.helpers.newPendingTargets(ownChildOnly(entry.before, id), ownChildOnly(after, id), id);
        if (targets.length > 0) {
          const r = await task('settlePeerRuns', { targets, roots, checkout: entry.cwd }, entry.cwd, entry.subtaskId ?? null);
          settlements = r.error
            ? targets.map((t) => ({ ...t, cancel: { exit: null, result: r.error }, settle: null, command: peerRunnerCommand(roots, ['cancel', '--run-id', t.run_id, '--repo-root', entry.cwd]) }))
            : r.value;
        }
        const o = peerSettlementOutcome(settlements, conflicts);
        if (o.keep) keep();
        if (o.verdict) verdict = asHalt({ ...o.verdict, subtaskId: id });
        // A step whose only change was the peer it left: no progress.
        else if (targets.length > 0) verdict = peersOnlyProgress({ step: s, before: entry.before, after });
      }
    }
    // C163 — a step that runs a verb must leave that verb's work in its
    // child's phase notes; judged once the peers it left are accounted for.
    if (!verdict) verdict = stepEvidence({ step: s, before: entry.before, after });
    // The verdict as the run judges it, and its scope, recorded on the
    // finished line so the next run recovers a marker in that scope. A step
    // outside every lane (finalize, a done) is the run's; a done whose worker
    // could not spawn ran nothing, and parks its subtask's lane, waiting to
    // land (ADR-0068 Decision 1, item 1).
    const v = verdict ? { ...verdict, subtaskId: verdict.subtaskId ?? id, seq: entry.seq, stepKind: s.kind } : null;
    if (v && !entry.lane && !(DONE_KINDS.has(s.kind) && w.spawnError)) v.scope = 'run';
    const scope = v ? haltScope(asHalt(v), lastGlobal) : null;
    appendStep(runDir, {
      event: 'finished', seq: entry.seq, lane: entry.lane, ended_at: new Date(now()).toISOString(),
      exit: w.exitCode, signal: w.signal, aborted: w.aborted, abort_detail: w.abortDetail ?? null,
      spawn_error: w.spawnError, is_error: w.lastResult?.is_error ?? null, result_subtype: w.lastResult?.subtype ?? null,
      turns: w.turns, cost_usd: w.costUsd, cost_charged_usd: cost, peak_ctx: w.peakCtx, peak_pct: w.peakPct,
      context_window: w.contextWindow, permission_denials: w.denials, report: w.report, raw_truncated: w.rawTruncated,
      group_teardown: w.groupTeardown, scope_teardown: w.scopeTeardown ?? null, pipe_held: w.pipeHeld === true, rate_limit: w.rateLimit ?? null,
      report_eof: w.reportEof === true, closed_on_report: w.closedOnReport === true, abandoned_background: w.abandonedBackground ?? [], report_teardown: w.reportTeardown ?? null,
      peer_cancellations: cancelled, peer_settlements: settlements, peers_unaccounted: unaccounted,
      stall: w.stall ?? null,
      fingerprint_after: entry.lane ? laneFingerprint(after, id) : fingerprint(after),
      outcome: verdict ? verdict.reason : 'ok', halt_scope: scope,
    });
    // The step's peers are settled: its TMPDIR goes, in the background,
    // unless its group outlived SIGKILL or its peers are unaccounted for
    // (the run then holds it, as it keeps its locks or its open-run record).
    if (entry.tmpDir) c.scratch.release(entry.tmpDir, lingers(w) ? lingerReason(w) : unaccounted ? 'the step\'s peers are unaccounted for' : null);
    settling = null;
    pub.stepEnd(entry.seq, s, id, verdict, w.aborted);
    writeRun(runDir, run);
    const pct = w.peakPct == null ? '?' : `${(w.peakPct * 100).toFixed(1)}%`;
    out(`    [${entry.seq}]${entry.lane ? ` lane ${id}` : ''} exit=${w.exitCode ?? w.signal} cost=$${(w.costUsd ?? cost).toFixed(2)}${w.costUsd === null ? ' (unreported; budget charged)' : ''} peak=${w.peakCtx} (${pct}) denials=${w.denials.length}${abandonedText(w)}${verdict ? ` → ${verdict.reason}` : ''}`);
    if (id && report.get(id)?.last_step?.seq === entry.seq) report.get(id).last_step.outcome = verdict ? verdict.reason : 'ok';
    // A commit stands whatever the verdict on its step, and is reported; after
    // an interrupt the next run's first look reports it (Decision 7).
    const reported = !c.interrupted();
    if (reported) await c.reportLanding(after, entry.seq, runAt(repoRoot));
    // This look feeds the run's list as every look does, after an interrupt
    // too: a lane that committed while the run drains joins it, and one
    // already listed takes what this look found (C128, `reconcileWaiting`).
    feed(after, reported);
    if (v) {
      await halted(v, after);
      return;
    }
    if (id) await unmark(id);
    // ADR-0067 Decision 8 — a step that ended on its conflict gate passed;
    // the next look halts the lane on it, but a drain takes no next look, so
    // the lane keeps the proposal now, and the run's end judges it again.
    const ownerGate = id ? after.children?.[id]?.awaiting_owner?.gate : null;
    if (ownerGate) {
      const proposals = consensusProposals(after, { outcome: 'halt', reason: `awaiting-owner:${ownerGate}`, subtaskId: id });
      if (proposals.length) lane(id).proposals = proposals;
    }
    // An interrupted run keeps its lanes (Decision 6): the next one removes it.
    if (DONE_KINDS.has(s.kind) && lanes.has(id) && !c.interrupted()) await retire(id);
  }

  // A lane is removed once /orchestrator:done has recorded its subtask
  // completed, or once the run that created it ends or yields without
  // using it (`unusedLane`); the run lets go of its lock either way.
  async function retire(id, { unusedLane = false } = {}) {
    // A held subtask's lane is never removed.
    if (gateOf(id)) { lane(id).note = 'held: kept'; return; }
    const l = lanes.get(id) ?? null;
    lanes.delete(id);
    const where = l?.path ?? lane(id).path ?? pathOf(id);
    const removed = await task('removeLane', { home, macroId, subtaskId: id, runId, runDir, nowMs: now(), ownLaneLock: l?.lock?.entry ?? null, protect }, repoRoot, id);
    letGo(l);
    // A removal that failed keeps the lane: the next reconciliation judges it.
    const r = removed.error ? { outcome: 'kept', why: `its removal failed (${removed.error})` } : removed.value;
    // A creation that failed before the worktree existed left nothing.
    if (unusedLane && r.outcome === 'absent') return;
    lane(id).note = r.outcome === 'removed' ? (unusedLane ? 'removed (no step used it)' : 'removed') : `kept (${r.outcome})`;
    lane(id).removal = r.why ?? null;
    out(`  lane ${id}: ${r.outcome === 'removed' ? `removed ${where}${unusedLane ? ': no step of this run used it' : ''}` : `kept ${where}${r.why ? `: ${r.why}` : ''}`}`);
  }
  const removeUnused = (id) => {
    unused.delete(id);
    return retire(id, { unusedLane: true });
  };

  // ---------------------------------------------------------------------
  // What a turn may start.

  async function startWhatMay(d0, view) {
    const res = { waitUntilSec: null, again: false };
    // Verification steps go to the batch queue, outside the workers' room;
    // each is admitted to its lane as a worker step is (`pumpVerify`).
    const vsteps = d0.laneSteps.filter((x) => x.kind === 'verify');
    const d = { ...d0, laneSteps: d0.laneSteps.filter((x) => x.kind !== 'verify') };
    syncVerifyQueue(vsteps, view);
    if ((await pumpVerify()).again) res.again = true;
    if (vsteps.length > 0 && !verifyActive && inflight.size === 0) {
      const spentOut = budget.exhausted();
      if (spentOut) { drain({ reason: 'budget', detail: spentOut }); return res; }
    }
    if (draining || c.interrupted()) return res;
    const room = () => N - inflight.size;
    // A refusal that parks its lane leaves the wave going (ADR-0068
    // Decision 1, item 2); one that drains the run ends it.
    const tryOne = async (s) => {
      const r = await admit(s, view);
      if (r.halt) { await halted(r.halt, null, view); return !draining && !c.interrupted(); }
      // A lane laneBusy holds back waits for the tick; the others go on.
      if (r.busy) return true;
      // So does a lane a hold set since the decision stops (Decision 2, item
      // 3): the others go on, and the run decides again, without it.
      if (r.held) { res.again = true; return true; }
      if (r.stop) { if (r.again) res.again = true; return false; }
      return true;
    };
    // Each lane the decision halts parks first; an aggregate halt, which
    // names no lane, drains the run, and nothing then starts.
    for (const h of d.laneHalts) {
      await halted(h, null, view);
      if (draining || c.interrupted()) return res;
    }
    // What may run this turn, beside the workers in flight, and bring a newer
    // rate-limit event: a step of a lane already started, or the driver's
    // step.
    const refreshable = d.laneSteps.some((x) => !x.newLane) || d.driverStep !== null;
    // A new lane — a lane's first step in this run, forced or not — starts
    // only through the throttle. false: it may not start now.
    const passes = () => {
      const g = gate(refreshable);
      if (g.start) { throttleNote = null; return true; }
      // Exhausted is exhausted: no wait for a reset that could not spend.
      const spentOut = budget.exhausted();
      if (spentOut && inflight.size === 0) { drain({ reason: 'budget', detail: spentOut }); return false; }
      if (g.halt) { drain({ ...g.halt, scope: 'run' }); return false; }
      if (g.waitUntilSec) res.waitUntilSec = g.waitUntilSec;
      noteThrottle(g.why);
      return false;
    };
    // The forced steps start first, and a forced new lane the throttle holds
    // back leaves the others to start; a judgment halt that persists in
    // another lane parked it above (Decision 1, item 8). Before each admission
    // the turn asks again what changed while the last one awaited.
    for (const s of d.laneSteps.filter((x) => x.forced)) {
      if (room() <= 0 || mustYield()) break;
      if (s.newLane && !passes()) continue;
      if (!(await tryOne(s))) break;
    }
    if (mustYield()) return res;
    if (d.driverStep && room() > 0) {
      const ok = await tryOne(d.driverStep);
      if (!ok || mustYield()) return res;
    }
    const steps = d.laneSteps.filter((x) => !x.forced);
    for (const s of steps.filter((x) => !x.newLane)) {
      if (room() <= 0 || mustYield()) return res;
      if (!(await tryOne(s))) return res;
    }
    for (const s of steps.filter((x) => x.newLane)) {
      if (room() <= 0 || mustYield()) return res;
      if (!passes() || !(await tryOne(s))) return res;
    }
    return res;
  }

  const armReset = (sec) => {
    clearTimeout(resetTimer);
    resetTimer = setTimeout(wake, resetDelayMs(sec, now()));
  };

  // A look's observation feeds the run's list (C128, `reconcileWaiting`,
  // `foundWaiting`): with the facts of its own report when one just ran
  // (`reported`), and otherwise with none.
  function feed(v, reported) {
    waiting = reconcileWaiting(waiting, v, foundWaiting(v, reported, c.landing()));
  }

  // The lane report, from the run's list as it stands: a lane the list no
  // longer holds waits no more.
  // Each entry's `state` is one of LANE_STATES (ADR-0068 Decision 1, item 9),
  // `note` its detail, and a parked lane's `park` its reason, since when and
  // its resolution.
  function lanesSummary() {
    for (const [id, l] of lanes) {
      const r = lane(id);
      if (!r.path) Object.assign(r, { path: l.path, branch: l.branch, note: l.state });
    }
    for (const r of report.values()) delete r.waiting;
    for (const w of waiting) lane(w.subtaskId).waiting = { branch: w.branch, reason: w.reason, commit: w.commit ?? null, sync: w.sync ?? null };
    const plan = (lastGlobal?.macro?.fm?.plan?.subtasks ?? []).map((x) => x?.id).filter((id) => typeof id === 'string');
    for (const id of new Set([...plan, ...report.keys()])) {
      const h = heldOf(id);
      if (h) lane(id).held = h;
      else if (report.has(id)) delete report.get(id).held;
    }
    for (const [id, r] of report) {
      if (!parked.has(id)) r.park = null;
      r.state = laneState(r, { parked: parked.has(id) });
    }
    return [...report.values()].sort((a, b) => String(a.subtask_id).localeCompare(String(b.subtask_id)));
  }

  // The halt of the first lane still parked, in plan order (Decision 1, item
  // 9). A held lane's kept park is no halt (Decision 2, item 11): it is listed
  // held, with its release.
  const firstParked = () => {
    const order = (lastGlobal?.macro?.fm?.plan?.subtasks ?? []).map((x) => x?.id);
    const ids = [...parked.keys()].filter((id) => !heldOf(id)).sort((a, b) => (order.indexOf(a) === -1 ? 1e9 : order.indexOf(a)) - (order.indexOf(b) === -1 ? 1e9 : order.indexOf(b)));
    if (ids.length === 0) return null;
    const p = parked.get(ids[0]);
    return {
      outcome: 'halt', reason: p.reason, detail: p.detail, subtaskId: ids[0], ...(p.pointer ? { pointer: p.pointer } : {}),
      ...(p.proposals?.length ? { proposals: p.proposals } : {}), ...(p.review ? { review: p.review } : {}), resolution: p.resolution ?? null,
    };
  };

  // Every lane the owner holds as the run ends, in plan order, each with the
  // command that gives it back (Decision 2, item 11).
  function heldAtEnd() {
    const order = (lastGlobal?.macro?.fm?.plan?.subtasks ?? []).map((x) => x?.id).filter((id) => typeof id === 'string');
    return order.map((id) => [id, heldOf(id)]).filter(([, h]) => h)
      .map(([id, h]) => ({ reason: 'owner-choice', detail: h.release ? `${h.why}; release: ${h.release}` : h.why, subtask_id: id, held: true, release: h.release }));
  }
  // The end of a run whose lanes left are the owner's (Decision 1, item 7;
  // Decision 2, item 11): the first held lane names it, every other one is in
  // its `also`, each with its release.
  function firstHeld() {
    const h = heldAtEnd()[0];
    if (!h) return null;
    return { outcome: 'halt', reason: 'owner-choice', detail: `every lane left waits on the owner: ${h.detail}`, subtaskId: h.subtask_id, resolution: h.release ? { release: h.release } : null };
  }

  // Every lane laneBusy still holds back as the run ends, in plan order, each
  // with what it waits for (its operations and their writer-clear).
  function busyAtEnd() {
    const order = (lastGlobal?.macro?.fm?.plan?.subtasks ?? []).map((x) => x?.id);
    return [...busy].filter((id) => !parked.has(id) && !heldOf(id))
      .sort((a, b) => (order.indexOf(a) === -1 ? 1e9 : order.indexOf(a)) - (order.indexOf(b) === -1 ? 1e9 : order.indexOf(b)))
      .map((id) => ({ reason: 'owner-choice', detail: busyNotes.get(id) ?? 'a persona operation is open in it', subtask_id: id, busy: true }));
  }
  function firstBusy() {
    const b = busyAtEnd()[0];
    if (!b) return null;
    return { outcome: 'halt', reason: 'owner-choice', detail: `every lane left waits on an open persona operation: lane ${b.subtask_id}: ${b.detail}`, subtaskId: b.subtask_id, resolution: null };
  }

  async function end(status, d = null) {
    // A halt that ends the run and no drain published (an idle end, a
    // refusal, an interrupt): published by the driver's finish once run.json
    // records it, never before (the handoffs and removals below take time,
    // and may throw).
    const endHalt = d;
    clearTimeout(resetTimer);
    stopTick();
    // A holds directory that cannot be read gates every lane (holdGate): the
    // run ends, and says so.
    const holdsRead = listRecordIds(mainRoot, macroId, 'holds');
    if (holdsRead.state === 'unreadable') out(`⚠ the holds of ${macroId} cannot be read (${holdsRead.error}): every lane was left alone; repair the directory, then relaunch`);
    // The run's last handoffs (Decision 2, item 4), before its records end.
    await handoffs().catch((e) => out(`⚠ the holds' last handoffs could not run (${e?.message ?? e})`));
    // Before the run ends, any end but an interrupt, every lane it created
    // that no step used is removed (Decision 5): the backstop for an
    // admission's own removal (every refusal goes through admit today, so
    // nothing is left here unless a later path bypasses it). A parked lane's
    // worktree stays: it is part of its fingerprint (ADR-0068 Decision 1,
    // item 5). No removal starts after an interrupt.
    for (const id of [...unused]) {
      if (c.interrupted()) break;
      if (parked.has(id)) continue;
      await removeUnused(id);
    }
    const nowSec = now() / 1000;
    // `also`: the other run-wide halts the run met, then every open park
    // beside the reason (Decision 1, item 9).
    if (d) {
      const also = [
        ...halts.filter((h) => h !== d).map((h) => ({ reason: h.reason, detail: h.detail, subtask_id: h.subtaskId ?? null, ...(h.review ? { review: h.review } : {}) })),
        ...[...parked.values()].filter((p) => p.subtask_id !== d.subtaskId && !heldOf(p.subtask_id)).map((p) => ({ reason: p.reason, detail: p.detail, subtask_id: p.subtask_id, parked: true, release_only: p.release_only === true, ...(p.review ? { review: p.review } : {}) })),
        ...heldAtEnd().filter((x) => x.subtask_id !== d.subtaskId),
        ...busyAtEnd().filter((x) => x.subtask_id !== d.subtaskId),
      ];
      if (also.length) d = { ...d, also };
    }
    // ADR-0067 Decision 8, items 1 and 5 — every proposal the run met, its
    // lanes' included, once each, in the halt record and its report, each
    // naming its subtask and gate. A proposal is printed only while its task
    // file is current, and a gate may be cleared, or its file retired, while
    // the run drains or goes on to complete: what the run met is judged again
    // from one look (no fetch) as it ends, halted or not, and what that look
    // cannot confirm is dropped.
    // C128 — every end, before its report is built: the run's list holds the
    // latest observation (every look feeds it as it returns, that one
    // included), and an interrupted run, which took no last look of its own,
    // confirms nothing. The halt's list is built here, from it, and nowhere
    // else: an awaiting-landing halt lists what the run's list holds, not what
    // its decision's look found.
    d = await proposalsAtEnd(() => look(repoRoot, false), d, [...report.values()]);
    if (c.interrupted()) waiting = endedUnlooked(waiting, 'the owner interrupted the run');
    if (d?.reason === 'awaiting-landing' && c.withLanding) d = c.withLanding(d, waiting);
    run.lanes = { n: N, lanes: lanesSummary() };
    run.rate_limit = throttleSnapshot(throttle, nowSec);
    // Every change to the kept parks this run started is done before its locks go.
    await parkOps;
    // The driver's finish runs the last handoffs (afterRelease) once the run's
    // lock entries are gone, before the run's run-ended.
    return await c.finish(status, d, {
      lanes: run.lanes.lanes, rateLimit: throttleText(throttle, nowSec), publishHalt: () => { if (endHalt) publishHalt(endHalt); },
    });
  }

  // ---------------------------------------------------------------------
  // The run.

  try {
    out(`  lanes: up to ${N} at a time · ${throttleText(throttle, now() / 1000)}`);
    // --next with lanes is judged per lane (Forced resume).
    // ADR-0068 Decision 2, item 7 — every release not compared yet is
    // compared first, so a forced step and the kept parks see what it gave
    // back; nothing of the run holds a lane yet. Ended holds go before it.
    await retireEnded();
    await consumeReleases();
    if (options.forcedPairs?.length) {
      // The commit gate is not judged here: no lane is held yet, so no lane's
      // tree can be read. Each decision judges a forced commit on its lane's
      // tree before it starts (policy.mjs decideLanesStep).
      const f = forcedForLanes(options.forcedPairs, c.view);
      if (f.halt) return await end('halted', f.halt);
      // A forced step on a held lane, or one whose release was rejected or
      // could not be compared, is refused (Decision 1, item 8): the owner's
      // release, or a new hold and release, gives it back.
      // What is pending as the run takes its forced steps, read before the
      // refusal below: an entry written after this look waits for the forced
      // step; one already here is applied before it (Decision 7, items 3, 5).
      const launch = launchPending(mainRoot, macroId);
      for (const id of f.forced.keys()) {
        const g = gateOf(id);
        if (g) return await end('halted', asHalt({ reason: 'owner-choice', subtaskId: id, detail: `--next does not apply: ${g}; ${/rejected/.test(g) ? `hold and release it again: agentic-autopilot hold ${id} --macro ${macroId}` : 'release it first'}` }));
        // ADR-0068 Decision 7, item 5 — refused beside a pending instruction
        // that carries a next step and still applies (item 6), naming it: a
        // verb, the commit and the owner's rerun of a verification alike (a
        // dispatch's lane has no child, so no instruction with a step).
        const step = f.forced.get(id);
        const subtask = (c.view.macro?.fm?.plan?.subtasks ?? []).find((x) => x?.id === id);
        const refused = step && step.kind !== 'dispatch'
          ? forcedStepRefusal(pendingInstructionSteps(mainRoot, macroId, id, { subtask }), { what: `--lane ${id} --next`, subtaskId: id, macroId })
          : null;
        if (refused) return await end('halted', asHalt({ reason: 'owner-choice', subtaskId: id, detail: refused }));
      }
      forced = f.forced;
      launchInstructions = launch;
    }
    // ADR-0068 Decision 1, item 3 — the kept parks, before the lanes: a
    // relaunch parks again at once each lane whose record is unchanged, and a
    // step a dead run left without its verdict parks its lane.
    if (!home.problem) {
      await loadKept();
      publish();
    }
    // Reconciliation (Decision 5), under the macro lock, from the look taken
    // under it. Each lane the run drives is held with its worktree lock. A
    // parked lane is held as any other, and its rows' halts pass it by: it
    // already waits on its kept park. A row's halt of another lane parks it.
    // A held lane, and one whose release is not compared yet or was rejected,
    // is passed by (Decision 2, item 11): no row acts on it.
    const rec = await reconcileLanes({ home, checkout: repoRoot, macroId, view: c.view, baseline, runId, runDir, now, env, out: (x) => out(`  ${x}`), protect, passBy: gateOf });
    for (const line of rec.reports) out(`  ${line}`);
    for (const p of rec.passedBy ?? []) {
      passedBy.add(p.subtaskId);
      Object.assign(lane(p.subtaskId), { ...(p.path ? { path: p.path } : {}), note: 'passed by' });
    }
    for (const e of rec.plan?.lanes ?? []) {
      // What its row would have done is not what happened to a lane passed by.
      if (passedBy.has(e.subtaskId)) continue;
      Object.assign(lane(e.subtaskId), { path: e.lane.path, branch: e.lane.branch, note: { adopt: 'adopted', prepared: 'prepared', keep: 'kept', remove: 'removed', halt: 'halted' }[e.action] ?? e.action });
    }
    for (const [id, l] of rec.lanes) {
      try {
        lanes.set(id, { ...l, state: l.state === 'adopt' ? 'adopted' : l.state, lock: await holdFor(l) });
      } catch (e) {
        if (!parked.has(id)) await halted({ reason: 'owner-choice', detail: `the lane ${l.path}: ${e instanceof LockHeldError ? e.message : `its worktree lock could not be taken (${e?.message ?? e})`}`, subtaskId: id, releaseOnly: true });
      }
    }
    for (const h of rec.halts ?? []) {
      if (h.subtaskId && parked.has(h.subtaskId)) continue;
      await halted(h);
    }
    // The wake-up tick, for the whole run (Decision 1, item 6).
    tickTimer = setTimeout(tick, wakeMs);

    for (;;) {
      // Every step that ended is settled before anything new starts.
      while (ended.length > 0) await settle(ended.shift());
      if (verifyActive?.result) await settleVerify(verifyActive);
      if (c.interrupted()) {
        if (inflight.size > 0 || verifyActive) { await nextEvent(); continue; }
        return await end('halted', asHalt({
          reason: 'interrupted',
          detail: draining ? `the owner interrupted the run while it drained after ${draining.reason}: ${draining.detail}` : 'the owner interrupted the run',
          ...(draining?.subtaskId ? { subtaskId: draining.subtaskId } : {}),
        }));
      }
      if (draining) {
        if (inflight.size > 0 || verifyActive) { await nextEvent(); continue; }
        // A lane's look after its step does not fetch, so the report holds
        // back a commit the stale tip calls ready (landing-ready.mjs), for a
        // later look that fetches; a drain takes no later look, so it takes
        // one here and reports before the run ends (C128), and the lanes it
        // reports wait as that look found them. Not after an interrupt (the
        // loop's top ends the run on it; the next run's first look reports).
        // What that look could not read leaves no freshness standing
        // (`reconcileWaiting`); an interrupt during it still leaves the run's
        // list as the look found it, for the interrupted end to judge.
        const v = await lookGlobal();
        const reported = !c.interrupted() && !v.lookError && !v.macroLookupError;
        if (reported) await c.reportLanding(v, seq, runAt(repoRoot));
        feed(v, reported);
        if (c.interrupted()) continue;
        return await end('halted', draining);
      }

      // ADR-0068 Decision 7, item 3 — the owner's instructions are applied
      // before the parked lanes are judged again and before the decision
      // (P7), to idle and parked lanes alike: a lane they changed is a
      // candidate, judged from a fresh look. Each turn of the loop is a pass of
      // its own (applyInstructions' once-per-pass attempts).
      instructPass += 1;
      if (await applyInstructions()) continue;
      // A look the loop sets aside here (an interrupt, a step that ended) has
      // already fed the run's list, as every look does when it returns.
      // The parked lanes the tick found released, or changed and quiet since,
      // are judged before the decision (R9).
      if (candidates.size > 0) {
        await reconsider();
        if (c.interrupted() || draining || ended.length > 0) continue;
      }
      await handoffs();
      // A release is compared before its lane steps (Decision 2, item 7).
      await consumeReleases();
      await passedBack();
      if (c.interrupted() || draining || ended.length > 0) continue;
      // ADR-0068 Decision 7, item 5 — a held lane's instruction is applied
      // once its release's comparison has been consumed, before the lane is
      // decided: the comparison above may have just given it back.
      if (await applyInstructions()) continue;
      const view = await lookGlobal();
      if (c.interrupted() || ended.length > 0) continue;
      // While a done or finalize is in flight the macro is that step's to
      // change: its Stop hook moves it to the archive, and a look whose read
      // of the macro or of its readiness met the move is judged once the step
      // has ended (transient states are not halts).
      if ((view.macroLookupError || view.readyError) && driverBusy()) { await nextEvent(); continue; }
      await c.reportLanding(view, seq, runAt(repoRoot));
      // What this look reported waiting, before any branch below can halt or
      // end the run: what waits is the look's to say, not the decision's,
      // which leaves out a subtask whose step is still in flight (C128).
      feed(view, true);
      const drift = await driftNow();
      if (drift.length > 0) { drain({ reason: 'version-drift', detail: drift.join('; ') }); continue; }
      // The lanes laneBusy held back, once a tick has passed since, are
      // decided again (`pollWake`).
      if (busyDue) { busy.clear(); busyDue = false; }
      // ADR-0068 Decision 5 — what the policy takes from the journal and the
      // lanes' trees, for a run that offers verification.
      // Amendment of 2026-11-10 (C178), the commit gate: each lane at a
      // commit, and each a forced commit names, gets the suite's evidence for
      // its tree as it is at this decision.
      // The gate's other reads run off the loop, one task per lane a
      // decision reads (`gateReads`), shared by the three readers.
      const gateReads = new Map();
      const gateReadAt = (root) => {
        if (!gateReads.has(root)) gateReads.set(root, gateReadOf(root));
        return gateReads.get(root);
      };
      const vfacts = await verifyFacts({
        view, mainRoot, laneOf: (id) => lanes.get(id)?.path ?? null, treeOf: verifyOps.treeDigest, offer,
        baseOf: async (id) => {
          const base = (await gateReadAt(lanes.get(id)?.path ?? repoRoot))?.base;
          if (typeof base !== 'string') throw new Error('the lane\'s base was not read');
          return base;
        },
        dirtyOf: async (root) => {
          const dirty = (await gateReadAt(root))?.dirty;
          if (typeof dirty !== 'boolean') throw new Error('the lane\'s status was not read');
          return dirty;
        },
        contentOf: async (root) => (await gateReadAt(root))?.content ?? null,
        forcedCommit: new Set([...forced].filter(([, f]) => f?.kind === 'commit').map(([id]) => id)),
      });
      if (c.interrupted() || ended.length > 0 || verifyActive?.result) continue;
      // P2 — an instruction's step, with no worker step since, replaces the
      // step an answered batch would have dispatched (Decision 7, item 5).
      for (const [id, f] of Object.entries(vfacts ?? {})) {
        if (f?.guard && instructedStep(mainRoot, macroId, id, view.children?.[id]?.path)) vfacts[id] = { ...f, guard: null };
      }
      const d = decideLanes(view, {
        inFlight: subtasksInFlight(), parked: new Set([...parked.keys(), ...busy, ...heldSubtasks(view), ...instructDeferred.keys()]), driverBusy: driverBusy(), lanes, started, forced, finalizeAttempted,
        verify: { offered: offer.offered === true, why: offer.why ?? null, suite: suiteArgvOf(offer) !== null, facts: vfacts },
      });
      if (d.outcome === 'completed') {
        if (inflight.size > 0 || verifyActive) { await nextEvent(); continue; }
        out(`[${seq + 1}] ${d.detail}`);
        return await end('completed');
      }
      if (d.outcome === 'halt') { await halted(d); continue; }

      const r = await startWhatMay(d, view);
      if (draining || c.interrupted()) continue;
      if (inflight.size > 0 || ended.length > 0 || verifyActive) { busyIdleSince = null; await nextEvent(); continue; }
      if (r.waitUntilSec) {
        busyIdleSince = null;
        armReset(r.waitUntilSec);
        await nextEvent();
        continue;
      }
      if (r.again || candidates.size > 0) continue;
      // Nothing runs and nothing can start (Decision 1, item 7). A parked lane
      // in the middle of its resolution is waited for, and one laneBusy holds
      // back for as long as a step may take (`busyWaitMs`: an operation left
      // open by a worker that was killed never closes by itself); then every
      // pending release is consumed and each parked lane's fingerprint taken
      // again, so a lane fixed without a wake-up is picked up. The end lists
      // what waits: the first lane still parked, in plan order, then the
      // first held and the first held back, before the idle halt.
      if (busy.size > 0) {
        if (busyIdleSince === null) {
          busyIdleSince = now();
          out(`  nothing runs: waiting up to ${Math.round(busyWaitMs / 1000)} s for the operation${busy.size === 1 ? '' : 's'} open in lane${busy.size === 1 ? '' : 's'} ${[...busy].sort().join(', ')}; then the run ends`);
        }
        if (now() - busyIdleSince < busyWaitMs) { await nextEvent(); continue; }
      } else {
        busyIdleSince = null;
      }
      // A lane whose instructions an attempt left pending is waited for: the
      // tick tries it again, and the last attempt parks it (Decision 7, item
      // 3), so the run never ends beside an instruction it did not try.
      if (instructDeferred.size > 0) { await nextEvent(); continue; }
      const left = quietLeft();
      if (left > 0) {
        clearTimeout(quietTimer);
        quietTimer = setTimeout(wake, left + 5);
        await nextEvent();
        continue;
      }
      if (await reconsider(true)) continue;
      if (draining || c.interrupted()) continue;
      // A release recorded since this turn's comparison, its last look
      // included, is not lost (Decision 1, item 7): every pending one is
      // compared before the run ends.
      if (await consumeReleases()) continue;
      // So is an instruction the owner wrote since the last pass read the
      // records (Decision 7, item 3): one written during this turn's looks,
      // the end's own included, is applied before the run ends, though a
      // tick's poll took it as seen and the wake it queued is not waited for
      // here (impl-instruct critique 8 F1). It forgets every attempt, as the
      // tick does at an owner write.
      if (instructionsSeen.sincePass()) { instructTried.clear(); continue; }
      return await end('halted', firstParked() ?? (d.idle?.reason !== 'awaiting-landing' ? firstHeld() ?? firstBusy() : null) ?? d.idle);
    }
  } catch (e) {
    // The run cannot go on: every step in flight is torn down and settled,
    // every group's entry released (a group that outlived SIGKILL keeps its
    // entries and the run's locks), and the driver records the error. The
    // markers of the steps in flight stay: their `error` verdict ends them at
    // the next run.
    clearTimeout(resetTimer);
    stopTick();
    // The step the error met while it was settled: its worker has ended, and
    // its finished line was not written; it fails with the run.
    if (settling) pub.stepFailed(settling.seq, settling.subtaskId, 'error', settling.w?.aborted ?? null);
    const open = [...inflight.values()];
    for (const entry of open) if (running(entry)) entry.worker?.abort('interrupted');
    // A verification batch in flight is cut short by the driver's end, and
    // its checks' groups leave the locks as they end (verify-run.mjs).
    const batch = verifyActive;
    if (batch) {
      batch.handle?.abort('interrupted');
      const ended = await batch.handle?.done.catch(() => null);
      // A check group that outlived SIGKILL, or a check whose harness
      // ownership was not let go (C154), keeps the run's locks here too.
      if (ended?.lingering || ended?.retained) c.markLingering();
      try {
        appendStep(runDir, { event: 'finished', seq: batch.seq, lane: batch.subtaskId, kind: 'verify', ended_at: new Date(now()).toISOString(), cost_usd: 0, cost_charged_usd: 0, outcome: 'error' });
      } catch { /* the next run's journal recovery reads the batch */ }
      verifyActive = null;
    }
    await Promise.all(open.map((entry) => entry.done ?? Promise.resolve()));
    for (const entry of open) {
      try {
        if (lingers(entry.w)) c.markLingering();
        else for (const g of entry.groups) g.release();
        const charged = budget.settle(entry.reservation, { spawned: true, costUsd: entry.w?.costUsd ?? null });
        run.accounted_seqs.push(entry.seq);
        appendStep(runDir, { event: 'finished', seq: entry.seq, lane: entry.lane, ended_at: new Date(now()).toISOString(), aborted: entry.w?.aborted ?? 'error', cost_usd: entry.w?.costUsd ?? null, cost_charged_usd: charged, group_teardown: entry.w?.groupTeardown ?? null, stall: entry.w?.stall ?? null, outcome: 'error' });
        pub.stepFailed(entry.seq, entry.subtaskId, 'error', entry.w?.aborted ?? null);
      } catch { /* the dead-run cleanup counts what was not written */ }
    }
    run.steps = budget.taken;
    run.cost_usd = budget.spent;
    run.cost_complete = budget.costComplete;
    // C128 — the run ends without its last look: what it lists is unknown.
    waiting = endedUnlooked(waiting, `the run stopped on an error: ${e?.message ?? e}`);
    run.lanes = { n: N, lanes: lanesSummary() };
    await parkOps;
    throw e;
  }
}

/** The lines of the final report for one lane. */
export function laneBlock(l) {
  const lines = [`  lane ${l.subtask_id}${l.branch ? ` · ${l.branch}` : ''}${l.path ? ` · ${l.path}` : ''} · ${l.state ?? 'not-created'}${l.note && l.note !== l.state ? ` (${l.note})` : ''}`];
  if (l.last_step) lines.push(`      last [${l.last_step.seq}] ${l.last_step.command} → ${l.last_step.outcome}`);
  if (l.held) {
    // The owner's lane (ADR-0068 Decision 2, item 11): why, and its release.
    lines.push(`      held: ${l.held.why}`);
    if (l.held.release) lines.push(`      give it back: ${l.held.release}`);
  }
  // A lane held back while a persona operation is open (Decision 1, item 6).
  if (l.waits_for) lines.push(`      waits: ${l.waits_for}`);
  if (l.waiting) {
    const state = { ready: 'ready', 'needs-sync': 'needs a sync with the integration branch', unknown: 'freshness unknown' }[l.waiting.sync?.state];
    lines.push(`      waiting to land: ${l.waiting.branch} (${l.waiting.reason})${l.waiting.commit ? ` at ${l.waiting.commit}` : ''}${state ? ` · ${state}` : ''}`);
  }
  if (l.park) {
    // A parked lane: since when, why, and what picks it up (ADR-0068 Decision 1, item 9).
    lines.push(`      parked since ${l.park.since ?? '?'}: ${l.park.reason} — ${l.park.detail}`);
    if (l.park.pointer) lines.push(`      pointer: ${l.park.pointer}`);
    const r = l.park.resolution;
    if (r?.change && !r.release_only) lines.push(`      ${r.change}, or release it: ${r.release}`);
    else {
      if (r?.change) lines.push(`      ${r.change}`);
      if (r?.release) lines.push(`      its cause lies outside its record: release it: ${r.release}`);
    }
    if (r?.relaunch) lines.push(`      then relaunch: ${r.relaunch}`);
  } else if (l.halt) {
    lines.push(`      halted: ${l.halt.reason} — ${l.halt.detail}`);
  }
  if (l.removal) lines.push(`      ${l.removal}`);
  return lines;
}

/** The path a lane of the macro has, for a preview. */
export const plannedLanePath = (checkout, macroId, subtaskId) => {
  const home = laneHome(checkout);
  return home.problem ? null : lanePath(home, macroId, subtaskId);
};
