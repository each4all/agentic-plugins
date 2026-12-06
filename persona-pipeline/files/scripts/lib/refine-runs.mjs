// ADR-0073 Decision 1 (implementation note of 2026-12-06) — the refine-run
// record: each refine run, each of its passes and the run's budget, kept in
// the workflow's `refine_runs` frontmatter scalar, a JSON document
// `{v, runs, dropped?}`. Its identities are its own: a run id `rr-<utc>-<hex>`
// and a pass id `<run id>.p<n>`, independent of peer attempt ids and of the
// review ledger's `R<generation>` entries. A review attempt is attached to a
// settled pass as its evidence, never used as its key.
//
// The rules this module holds (Decision 1, items 1 to 5, and Decision 7,
// item 2):
// - A pass is opened before its batch's first edit and keeps its id until it
//   is settled (or, from S3, rolled back). Opening again while one is open
//   returns that pass: a resume opens nothing new.
// - A pass settles once, keyed on its id. A rerun of the settle, a resumed
//   settle, or a retry from a fresh text directory whose new no-run attempt
//   is offered as evidence counts nothing more: the pass already holds its
//   evidence, and the count is the number of settled passes.
// - The evidence is a closed refine-verify attempt of the refine phase that
//   began after the pass opened (attemptBegan; listed after the last attempt
//   the record held then), and is a completed synthesis (completedSynthesis); a
//   launched run that failed leaves the pass open for its synthesis to be
//   retried on the same edits (item 1). An attempt is the evidence of one
//   pass only.
// - Every write that acts on the open run names it (`runId`): a delayed or
//   replayed call never opens a pass in, or ends, a newer run.
// - The budget is two passes. A third opens only while the final-pass grant
//   is open (Decision 3, exit (a)), and settling it spends the grant; no run
//   settles more than three.
// - A run ends once, `complete` or `incomplete`, with no pass open. A start
//   while a run is open resumes it (a resume, or a re-entry from a pending
//   gate, resets nothing); after a run ended `incomplete`, a new run starts
//   only once a critique begun since has closed with a completed synthesis
//   (item 3). A workflow with no record
//   (a refine run that began before this shipped) starts at zero, so its
//   first pass settled under this record is pass 1.
//
// This module is pure: it validates and edits the document and projects what
// a reader sees. The state CLI takes the lock, reads the review attempts and
// the owner gate for it, and keeps every writer inert under an autopilot run
// (Decision 1, item 6). The final-pass grant and an `incomplete` end are
// written only by refine's dedicated `refine-cap` writer (slice S8), which
// calls grantFinalPass and endRun here; the generic CLI ends a run
// `complete` only.

import { randomBytes } from 'node:crypto';

export const REFINE_RUNS_KEY = 'refine_runs';
export const REFINE_RUNS_VERSION = 1;
// The passes a run settles within its budget, and with the final pass.
export const REFINE_PASS_BUDGET = 2;
export const REFINE_PASS_LIMIT = 3;
// Runs kept: past this, the oldest ended runs are dropped and counted.
export const REFINE_RUNS_MAX = 20;
// Passes one run may list, rolled back ones included (S3).
const PASSES_MAX = 12;

export const REFINE_RUN_STATES = Object.freeze(['open', 'complete', 'incomplete']);
export const REFINE_PASS_STATES = Object.freeze(['open', 'settled', 'rolled-back']);
export const FINAL_GRANT_STATES = Object.freeze(['none', 'open', 'spent']);
// A settled synthesis, peer or local-only (Decision 1, item 1): the outcomes
// a review attempt records once its synthesis completed. A launched run counts
// with a usable answer, or `unavailable` when its peer was never reached (its
// CLI not found, or not logged in — companions/contract.md exit 3), so the
// runbook made the synthesis locally. `peer_invocation_error`, the third
// kind, is also reported for a peer killed by a signal after some output, so
// it proves no such thing and is retried. A run that launched and failed
// otherwise leaves the synthesis to be retried. An attempt for which no run launched (`no-launch`) is a local-only
// synthesis only when its reason says one was made: `local-only` and
// `privacy-gate` (`skipped`), or `peer-unavailable` (`unavailable`, the peer
// not found before any run) — lib/review-attempts.mjs NO_RUN_REASONS. A skip
// with no reason given (`unspecified`) or the owner's (`owner-skip`), the
// review gate's blocking skip reasons, vouches for no synthesis.
export const COUNTING_OUTCOMES = Object.freeze(['passed', 'concerns', 'conflict', 'skipped', 'unavailable']);
const COUNTING_SET = new Set(COUNTING_OUTCOMES);
const LAUNCHED_COUNTING = new Set(['passed', 'concerns', 'conflict']);
// The error kinds of a launched run closed `unavailable` (lib/review-attempts.mjs
// outcomeOf) that prove its peer was never reached.
const PEER_NEVER_ANSWERED = new Set(['peer_cli_not_found', 'peer_unauthenticated']);
const NO_RUN_COUNTING = Object.freeze({ 'local-only': 'skipped', 'privacy-gate': 'skipped', 'peer-unavailable': 'unavailable' });

/** Whether a review attempt was recorded with no run launched. */
export const isNoRunAttempt = (attempt) => attempt?.tree_reason === 'no-launch' && (attempt.run_id === undefined || attempt.run_id === null);

/** Whether a closed review attempt is a completed synthesis that counts. */
export function completedSynthesis(attempt) {
  if (attempt?.state !== 'closed') return false;
  if (!isNoRunAttempt(attempt)) {
    return LAUNCHED_COUNTING.has(attempt.outcome)
      || (attempt.outcome === 'unavailable' && PEER_NEVER_ANSWERED.has(attempt.error_kind ?? attempt.reason));
  }
  return Object.hasOwn(NO_RUN_COUNTING, attempt.reason) && NO_RUN_COUNTING[attempt.reason] === attempt.outcome;
}

/**
 * When an attempt began, to order it against a pass or a run's end: a
 * launched run's registration at its dispatch, or a no-run attempt's record,
 * which it is created closed by. A launched run with no registration recorded
 * (its pending write failed) has no instant, and orders after nothing; nor
 * has a time the review record's shape check passes but no calendar holds
 * (February 30, month 99), which would parse to another day or to nothing.
 */
export function attemptBegan(attempt) {
  const at = isNoRunAttempt(attempt) ? attempt?.recorded_at : attempt?.registered_at;
  return isIso(at) ? at : null;
}
export const REFINE_PHASE = 'refine';
export const REFINE_VERIFY_TYPE = 'refine-verify';

const RUN_ID_RE = /^rr-\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const PASS_ID_RE = /^(rr-\d{8}T\d{6}Z-[0-9a-f]{6})\.p([1-9][0-9]?)$/;
const ATTEMPT_ID_RE = /^[A-Za-z0-9._:-]{1,160}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const RUN_KEYS = new Set(['id', 'state', 'started_at', 'ended_at', 'passes', 'rejected_batches', 'final_grant']);
const PASS_KEYS = new Set(['id', 'state', 'opened_at', 'after_attempt', 'final', 'recritique_only', 'number', 'settled_at', 'attempt', 'converged']);

export class RefineRunError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'RefineRunError';
    this.code = code;
  }
}

export const isRefineRunId = (v) => typeof v === 'string' && RUN_ID_RE.test(v);
export const isRefinePassId = (v) => typeof v === 'string' && PASS_ID_RE.test(v) && !v.includes('..');
// The shape and a time the calendar holds: month 99 has the shape, parses to
// NaN, and NaN orders nothing, so a pass opened then would take any evidence.
const isIso = (v) => typeof v === 'string' && ISO_RE.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 19) === v.slice(0, 19);
const ms = (iso) => Date.parse(iso);

// Why `doc` is not a valid document of this version, or null.
export function refineRunsProblem(doc) {
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return 'not an object';
  for (const k of Object.keys(doc)) if (!['v', 'runs', 'dropped'].includes(k)) return `unknown field ${JSON.stringify(k)}`;
  if (doc.v !== REFINE_RUNS_VERSION) return `v is not ${REFINE_RUNS_VERSION}`;
  if (!Array.isArray(doc.runs)) return 'runs is not a list';
  if (doc.runs.length > REFINE_RUNS_MAX) return `runs lists more than ${REFINE_RUNS_MAX}`;
  if (doc.dropped !== undefined && !(Number.isInteger(doc.dropped) && doc.dropped >= 1)) return 'dropped is not a positive integer';
  const runIds = new Set();
  const attemptIds = new Set();
  for (const [i, run] of doc.runs.entries()) {
    const at = `runs[${i}]`;
    if (run === null || typeof run !== 'object' || Array.isArray(run)) return `${at} is not an object`;
    for (const k of Object.keys(run)) if (!RUN_KEYS.has(k)) return `${at}: unknown field ${JSON.stringify(k)}`;
    if (!isRefineRunId(run.id)) return `${at}.id is not a refine-run id`;
    if (runIds.has(run.id)) return `${at}.id ${run.id} is listed twice`;
    runIds.add(run.id);
    if (!REFINE_RUN_STATES.includes(run.state)) return `${at}.state is not one of ${REFINE_RUN_STATES.join(', ')}`;
    // Only the last run may be open: a start resumes it rather than open another.
    if (run.state === 'open' && i !== doc.runs.length - 1) return `${at} is open but is not the last run`;
    if (!isIso(run.started_at)) return `${at}.started_at is not an ISO UTC time`;
    if (run.state === 'open') {
      if (run.ended_at !== undefined) return `${at} is open but has ended_at`;
    } else if (!isIso(run.ended_at)) return `${at} has ended with no ended_at`;
    if (!(Number.isInteger(run.rejected_batches) && run.rejected_batches >= 0)) return `${at}.rejected_batches is not a count`;
    if (!FINAL_GRANT_STATES.includes(run.final_grant)) return `${at}.final_grant is not one of ${FINAL_GRANT_STATES.join(', ')}`;
    if (!Array.isArray(run.passes)) return `${at}.passes is not a list`;
    if (run.passes.length > PASSES_MAX) return `${at}.passes lists more than ${PASSES_MAX}`;
    let settled = 0;
    let finals = 0;
    for (const [j, pass] of run.passes.entries()) {
      const pat = `${at}.passes[${j}]`;
      if (pass === null || typeof pass !== 'object' || Array.isArray(pass)) return `${pat} is not an object`;
      for (const k of Object.keys(pass)) if (!PASS_KEYS.has(k)) return `${pat}: unknown field ${JSON.stringify(k)}`;
      if (pass.id !== `${run.id}.p${j + 1}`) return `${pat}.id is not ${run.id}.p${j + 1}`;
      if (!REFINE_PASS_STATES.includes(pass.state)) return `${pat}.state is not one of ${REFINE_PASS_STATES.join(', ')}`;
      if (pass.state === 'open' && (j !== run.passes.length - 1 || run.state !== 'open')) return `${pat} is open but is not the last pass of an open run`;
      if (!isIso(pass.opened_at)) return `${pat}.opened_at is not an ISO UTC time`;
      if (typeof pass.final !== 'boolean') return `${pat}.final is not true or false`;
      if (typeof pass.recritique_only !== 'boolean') return `${pat}.recritique_only is not true or false`;
      if (pass.after_attempt !== undefined && pass.after_attempt !== null
        && !(typeof pass.after_attempt === 'string' && ATTEMPT_ID_RE.test(pass.after_attempt) && !pass.after_attempt.includes('..'))) return `${pat}.after_attempt is not an attempt id`;
      // A pass opened once the budget is spent is the final pass, and only it:
      // a third pass with no grant, or a final one before pass 2, is refused.
      if (pass.final !== (settled >= REFINE_PASS_BUDGET)) return `${pat}.final is ${pass.final}, but ${settled} passes settled before it`;
      // A final pass rolled back (S3) leaves the grant open for its replacement.
      if (pass.final && pass.state !== 'rolled-back') finals += 1;
      if (pass.state === 'settled') {
        settled += 1;
        if (pass.number !== settled) return `${pat}.number is not ${settled}`;
        if (!isIso(pass.settled_at)) return `${pat}.settled_at is not an ISO UTC time`;
        const a = pass.attempt;
        if (a === null || typeof a !== 'object' || Array.isArray(a) || Object.keys(a).some((k) => k !== 'id' && k !== 'outcome')) return `${pat}.attempt is not {id, outcome}`;
        if (!(typeof a.id === 'string' && ATTEMPT_ID_RE.test(a.id) && !a.id.includes('..'))) return `${pat}.attempt.id is not an attempt id`;
        if (!COUNTING_SET.has(a.outcome)) return `${pat}.attempt.outcome is not one of ${COUNTING_OUTCOMES.join(', ')}`;
        if (attemptIds.has(a.id)) return `${pat}.attempt ${a.id} is the evidence of another pass`;
        attemptIds.add(a.id);
        if (pass.recritique_only && typeof pass.converged !== 'boolean') return `${pat} is a re-critique-only pass settled with no convergence evidence`;
        if (!pass.recritique_only && pass.converged !== undefined) return `${pat}.converged is recorded on a pass that is not re-critique-only`;
      } else {
        for (const k of ['number', 'settled_at', 'attempt', 'converged']) if (pass[k] !== undefined) return `${pat} is ${pass.state} but has ${k}`;
      }
    }
    if (settled > REFINE_PASS_LIMIT) return `${at} settles more than ${REFINE_PASS_LIMIT} passes`;
    if (finals > 1) return `${at} has more than one final pass`;
    const lastSettled = [...run.passes].reverse().find((p) => p.state === 'settled');
    if (run.state === 'complete' && lastSettled?.recritique_only && lastSettled.converged === false) return `${at} is complete, but its last settled pass is a re-critique that did not converge`;
    const settledFinal = run.passes.some((p) => p.final && p.state === 'settled');
    if (run.final_grant === 'none' && run.passes.some((p) => p.final)) return `${at} has a final pass with no final-pass grant`;
    if (run.final_grant === 'spent' && !settledFinal) return `${at}.final_grant is spent with no final pass settled`;
    if (run.final_grant === 'open' && settledFinal) return `${at}.final_grant is open but its final pass settled`;
    if (run.final_grant !== 'none' && settled < REFINE_PASS_BUDGET) return `${at} has a final-pass grant before pass ${REFINE_PASS_BUDGET} settled`;
    if (settled === REFINE_PASS_LIMIT && !settledFinal) return `${at} settled pass ${REFINE_PASS_LIMIT} without a final-pass grant`;
  }
  return null;
}

/** Decode the scalar. Never throws: absent, ok, or unreadable with why. */
export function decodeRefineRuns(raw) {
  if (raw === undefined || raw === null) return { state: 'absent', doc: null, diagnostic: null };
  if (typeof raw !== 'string') return { state: 'unreadable', doc: null, diagnostic: `${REFINE_RUNS_KEY} is not a JSON document in a string scalar` };
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    return { state: 'unreadable', doc: null, diagnostic: `${REFINE_RUNS_KEY} is not JSON (${err.message})` };
  }
  const problem = refineRunsProblem(doc);
  if (problem !== null) return { state: 'unreadable', doc: null, diagnostic: `${REFINE_RUNS_KEY}: ${problem}` };
  return { state: 'ok', doc, diagnostic: null };
}

/** Encode a document, refusing one this version cannot read back. */
export function encodeRefineRuns(doc) {
  const problem = refineRunsProblem(doc);
  if (problem !== null) throw new RefineRunError(`${REFINE_RUNS_KEY}: refusing to write an invalid record (${problem})`, 'invalid');
  return JSON.stringify(doc);
}

// The document to edit: a copy of the decoded one, or a new one. A record
// this version cannot read is never overwritten: its runs would be lost.
function editable(raw) {
  const d = decodeRefineRuns(raw);
  if (d.state === 'unreadable') throw new RefineRunError(`the refine-run record cannot be read (${d.diagnostic}); nothing was written`, 'unreadable');
  return d.doc === null ? { v: REFINE_RUNS_VERSION, runs: [] } : structuredClone(d.doc);
}

const openRunOf = (doc) => (doc.runs.at(-1)?.state === 'open' ? doc.runs.at(-1) : null);
const settledCount = (run) => run.passes.filter((p) => p.state === 'settled').length;
const openPassOf = (run) => (run.passes.at(-1)?.state === 'open' ? run.passes.at(-1) : null);

// The open run, which must be the one `runId` names: a delayed or replayed
// call never acts on a newer run.
function boundRun(doc, runId) {
  if (!isRefineRunId(runId)) throw new RefineRunError(`${JSON.stringify(runId)} is not a refine-run id (the id start printed)`, 'bad-run-id');
  const run = openRunOf(doc);
  if (!run) throw new RefineRunError('no refine run is open: start one first (refine-run --action start)', 'no-open-run');
  if (run.id !== runId) throw new RefineRunError(`refine run ${runId} is not the open run (${run.id} is); nothing was written`, 'run-mismatch');
  return run;
}

/** A new run id, from the time and random bytes. */
export function newRefineRunId(nowIso, random = randomBytes) {
  const compact = nowIso.replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
  return `rr-${compact}-${random(3).toString('hex')}`;
}

const lastSettledOf = (run) => [...run.passes].reverse().find((p) => p.state === 'settled') ?? null;

function summary(run) {
  if (run === null || run === undefined) return null;
  const open = openPassOf(run);
  const last = lastSettledOf(run);
  return {
    id: run.id,
    state: run.state,
    started_at: run.started_at,
    ...(run.ended_at ? { ended_at: run.ended_at } : {}),
    pass_count: settledCount(run),
    passes: run.passes.map((p) => p.id),
    open_pass: open ? { id: open.id, final: open.final, recritique_only: open.recritique_only, opened_at: open.opened_at } : null,
    // The last settled pass, for a resume to judge it again (Decision 7,
    // item 3): its evidence, and a re-critique-only pass's convergence.
    last_pass: last ? {
      id: last.id, number: last.number, final: last.final, recritique_only: last.recritique_only,
      attempt: last.attempt, ...(last.recritique_only ? { converged: last.converged } : {}), settled_at: last.settled_at,
    } : null,
    final_grant: run.final_grant,
    rejected_batches: run.rejected_batches,
  };
}

/**
 * What a reader sees: the record's state, the run open now (or null), and the
 * last run that ended (or null). An unreadable record reads `unreadable`,
 * never as no run.
 */
export function projectRefineRuns(raw) {
  const d = decodeRefineRuns(raw);
  if (d.state !== 'ok') return { state: d.state, diagnostic: d.diagnostic, open_run: null, last_ended: null, runs: 0 };
  const ended = [...d.doc.runs].reverse().find((r) => r.state !== 'open') ?? null;
  return {
    state: 'ok',
    diagnostic: null,
    open_run: summary(openRunOf(d.doc)),
    last_ended: summary(ended),
    runs: d.doc.runs.length,
    ...(d.doc.dropped ? { dropped: d.doc.dropped } : {}),
  };
}

// Drop the oldest ended runs past the cap, and count them.
function trim(doc) {
  while (doc.runs.length > REFINE_RUNS_MAX) {
    const i = doc.runs.findIndex((r) => r.state !== 'open');
    if (i < 0) break;
    doc.runs.splice(i, 1);
    doc.dropped = (doc.dropped ?? 0) + 1;
  }
}

/**
 * Start a refine run, or resume the one open. `ownerGate` is the gate the
 * workflow holds (or null); `critiqueSince(iso)` says whether a critique has
 * run since that time.
 */
export function startRun(raw, { now, ownerGate = null, critiqueSince = () => false, random = randomBytes }) {
  const doc = editable(raw);
  const open = openRunOf(doc);
  if (open) return { raw: encodeRefineRuns(doc), changed: false, resumed: true, run: summary(open) };
  if (ownerGate === 'refine-cap') {
    throw new RefineRunError('the owner gate refine-cap is pending and no refine run is open: resolve the gate first; no new refine run starts while it is pending (ADR-0073 Decision 1, item 3)', 'gate-pending');
  }
  const last = doc.runs.at(-1);
  if (last?.state === 'incomplete' && !critiqueSince(last.ended_at)) {
    throw new RefineRunError(`refine run ${last.id} ended incomplete at ${last.ended_at}, and no critique has run since: a new budget starts only when refine is reached again through a new critique (ADR-0073 Decision 1, item 3)`, 'needs-critique');
  }
  const id = newRefineRunId(now, random);
  if (doc.runs.some((r) => r.id === id)) throw new RefineRunError(`refine-run id ${id} is already listed; retry`, 'id-collision');
  const run = { id, state: 'open', started_at: now, passes: [], rejected_batches: 0, final_grant: 'none' };
  doc.runs.push(run);
  trim(doc);
  return { raw: encodeRefineRuns(doc), changed: true, resumed: false, run: summary(run) };
}

/**
 * Open the next pass of the open run, before its batch's first edit, or return
 * the pass already open. No pass opens while an owner gate is pending, nor
 * past the budget without the final-pass grant.
 */
export function openPass(raw, { runId, now, recritiqueOnly = false, ownerGate = null, afterAttempt = null }) {
  const doc = editable(raw);
  const run = boundRun(doc, runId);
  const open = openPassOf(run);
  if (open) {
    if (open.recritique_only !== recritiqueOnly) {
      throw new RefineRunError(`pass ${open.id} is open as ${open.recritique_only ? 'a re-critique-only pass' : 'a pass with a batch'}; settle it (or roll it back) before opening another kind`, 'open-pass-kind');
    }
    return { raw: encodeRefineRuns(doc), changed: false, resumed: true, pass: { id: open.id, final: open.final, recritique_only: open.recritique_only }, run: summary(run) };
  }
  if (ownerGate !== null) {
    throw new RefineRunError(`the owner gate ${ownerGate} is pending: it is resolved before any further edit, so no pass opens (ADR-0073 Decision 3, One gate at a time)`, 'gate-pending');
  }
  const settled = settledCount(run);
  let final = false;
  if (settled >= REFINE_PASS_LIMIT) {
    throw new RefineRunError(`refine run ${run.id} has settled ${REFINE_PASS_LIMIT} passes, its limit: no further pass opens (ADR-0073 Decision 3, exit (a))`, 'pass-limit');
  }
  if (settled >= REFINE_PASS_BUDGET) {
    if (run.final_grant !== 'open') {
      throw new RefineRunError(`refine run ${run.id} has spent its budget of ${REFINE_PASS_BUDGET} passes${run.final_grant === 'spent' ? ' and its final pass' : ''}: a further pass opens only through the owner's final-pass grant at refine-cap (ADR-0073 Decision 1, item 5)`, 'budget-spent');
    }
    final = true;
  }
  if (run.passes.length >= PASSES_MAX) throw new RefineRunError(`refine run ${run.id} lists ${PASSES_MAX} passes, the most one run records`, 'passes-max');
  // The last review attempt listed when the pass opens: its evidence must be
  // listed after it, which orders attempts the timestamps cannot (one second).
  const pass = {
    id: `${run.id}.p${run.passes.length + 1}`, state: 'open', opened_at: now,
    ...(typeof afterAttempt === 'string' ? { after_attempt: afterAttempt } : {}),
    final, recritique_only: recritiqueOnly,
  };
  run.passes.push(pass);
  return { raw: encodeRefineRuns(doc), changed: true, resumed: false, pass: { id: pass.id, final, recritique_only: recritiqueOnly }, run: summary(run) };
}

/**
 * Settle a pass once, keyed on its id, with a review attempt as its evidence.
 * `attempt` is the attempt as the review record lists it (or null), and
 * `attemptId` the id offered. A pass already settled counts nothing more.
 */
export function settlePass(raw, { passId, attemptId, attempt = null, attemptOrder = [], converged = undefined, now }) {
  if (!isRefinePassId(passId)) throw new RefineRunError(`${JSON.stringify(passId)} is not a refine pass id`, 'bad-pass-id');
  const doc = editable(raw);
  const runId = passId.match(PASS_ID_RE)[1];
  const run = doc.runs.find((r) => r.id === runId);
  const pass = run?.passes.find((p) => p.id === passId);
  if (!pass) throw new RefineRunError(`pass ${passId} is not in the refine-run record`, 'no-such-pass');
  if (pass.state === 'settled') {
    return {
      raw: encodeRefineRuns(doc), changed: false, counted: false, already: true,
      pass: { id: pass.id, number: pass.number, attempt: pass.attempt, final: pass.final },
      ...(attemptId !== pass.attempt.id ? { note: `pass ${pass.id} settled earlier with attempt ${pass.attempt.id}; ${attemptId} counts nothing more` } : {}),
      run: summary(run),
    };
  }
  if (pass.state !== 'open') throw new RefineRunError(`pass ${passId} is ${pass.state}; it settles nothing`, 'not-open');
  if (attempt === null) throw new RefineRunError(`attempt ${attemptId} is not in the review record: settle the review attempt first, then the pass`, 'no-attempt');
  if (attempt.phase !== REFINE_PHASE || attempt.type !== REFINE_VERIFY_TYPE) {
    throw new RefineRunError(`attempt ${attempt.id} is ${attempt.type} of phase ${attempt.phase}; a pass settles on a refine-verify attempt of the refine phase`, 'wrong-attempt');
  }
  if (attempt.state !== 'closed') throw new RefineRunError(`attempt ${attempt.id} is still open: settle the review attempt first, then the pass`, 'attempt-open');
  if (!completedSynthesis(attempt)) {
    throw new RefineRunError(`attempt ${attempt.id} is ${attempt.outcome}${attempt.tree_reason === 'no-launch' ? '' : ' from a launched run'}, not a completed synthesis: the pass stays open; retry its synthesis on the same edits (a completed local-only synthesis counts), with no new edit meanwhile (ADR-0073 Decision 1, item 1)`, 'not-counting');
  }
  const began = attemptBegan(attempt);
  const stale = () => new RefineRunError(`attempt ${attempt.id} began before pass ${pass.id} opened (${pass.opened_at}), or records no time it began; it is not this pass's evidence`, 'stale-attempt');
  if (began === null || ms(began) < ms(pass.opened_at)) throw stale();
  // Listed no later than the last attempt at the pass's opening: older, even
  // within the same second. When that attempt is no longer listed (the record
  // dropped its oldest), the second cannot order them: only an attempt that
  // began in a later second counts. A pass opened on an empty list has no mark,
  // and every attempt listed since is newer.
  if (typeof pass.after_attempt === 'string') {
    const mark = attemptOrder.indexOf(pass.after_attempt);
    if (mark >= 0 ? attemptOrder.indexOf(attempt.id) <= mark : ms(began) <= ms(pass.opened_at)) throw stale();
  }
  for (const r of doc.runs) {
    const other = r.passes.find((p) => p.attempt?.id === attempt.id);
    if (other) throw new RefineRunError(`attempt ${attempt.id} is already the evidence of pass ${other.id}`, 'attempt-used');
  }
  if (pass.recritique_only && typeof converged !== 'boolean') {
    throw new RefineRunError(`pass ${pass.id} is re-critique-only: its settle records whether the re-critique converged (--converged true|false) (ADR-0073 Decision 6, implementation note of 2026-12-06)`, 'needs-converged');
  }
  if (!pass.recritique_only && converged !== undefined) {
    throw new RefineRunError(`pass ${pass.id} has a batch; --converged is for a re-critique-only pass`, 'converged-not-recritique');
  }
  pass.number = settledCount(run) + 1;
  pass.state = 'settled';
  pass.settled_at = now;
  pass.attempt = { id: attempt.id, outcome: attempt.outcome };
  if (pass.recritique_only) pass.converged = converged;
  if (pass.final) run.final_grant = 'spent';
  return {
    raw: encodeRefineRuns(doc), changed: true, counted: true, already: false,
    pass: { id: pass.id, number: pass.number, attempt: pass.attempt, final: pass.final },
    run: summary(run),
  };
}

/**
 * Open the final-pass grant of the open run: refine's dedicated `refine-cap`
 * writer only (Decision 3, exit (a)). Once per run; idempotent while open.
 */
export function grantFinalPass(raw, { runId }) {
  const doc = editable(raw);
  const run = boundRun(doc, runId);
  if (run.final_grant === 'open') return { raw: encodeRefineRuns(doc), changed: false, run: summary(run) };
  if (run.final_grant === 'spent') throw new RefineRunError(`refine run ${run.id} has spent its final pass; no second one is granted (ADR-0073 Decision 3)`, 'grant-spent');
  if (settledCount(run) !== REFINE_PASS_BUDGET) throw new RefineRunError(`refine run ${run.id} has settled ${settledCount(run)} passes; the final pass is granted only after pass ${REFINE_PASS_BUDGET}`, 'grant-early');
  if (openPassOf(run)) throw new RefineRunError(`pass ${openPassOf(run).id} is open; settle it first`, 'pass-open');
  run.final_grant = 'open';
  return { raw: encodeRefineRuns(doc), changed: true, run: summary(run) };
}

/**
 * End the open run `complete` or `incomplete`, once. With no run open, a rerun
 * naming the state the last run ended in changes nothing.
 */
export function endRun(raw, { runId, state, now, ownerGate = null }) {
  if (state !== 'complete' && state !== 'incomplete') throw new RefineRunError(`${JSON.stringify(state)} is not complete or incomplete`, 'bad-state');
  if (!isRefineRunId(runId)) throw new RefineRunError(`${JSON.stringify(runId)} is not a refine-run id (the id start printed)`, 'bad-run-id');
  const doc = editable(raw);
  const named = doc.runs.find((r) => r.id === runId);
  if (named && named.state !== 'open') {
    if (named.state === state) return { raw: encodeRefineRuns(doc), changed: false, already: true, run: summary(named) };
    throw new RefineRunError(`refine run ${named.id} already ended ${named.state}; it is not ended again`, 'ended');
  }
  const run = boundRun(doc, runId);
  if (ownerGate !== null && ownerGate !== 'refine-cap') {
    throw new RefineRunError(`the owner gate ${ownerGate} is pending: it is resolved before the run ends (ADR-0073 Decision 3, One gate at a time)`, 'gate-pending');
  }
  const open = openPassOf(run);
  if (open) throw new RefineRunError(`pass ${open.id} is open: settle it (or roll it back) before the run ends`, 'pass-open');
  // K-2: a re-critique that did not converge is the designer's evidence that
  // the completion predicate does not hold.
  const last = lastSettledOf(run);
  if (state === 'complete' && last?.recritique_only && last.converged === false) {
    throw new RefineRunError(`pass ${last.id}, the last settled, is a re-critique that did not converge: the run does not complete on it (ADR-0073 Decision 1, items 1 and 4)`, 'not-converged');
  }
  run.state = state;
  run.ended_at = now;
  return { raw: encodeRefineRuns(doc), changed: true, already: false, run: summary(run) };
}
