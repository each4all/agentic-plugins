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
//   is settled or rolled back. Opening again while one is open returns that
//   pass: a resume opens nothing new.
// - A pass's pending batch (Decision 6, implementation note of 2026-12-11)
//   lives on the pass as `batch`: its baseline, taken before the first edit,
//   each row as it was applied (its finding id, the rows it depends on, and
//   for a git baseline the working tree after it), the table the owner was
//   shown, the owner's row decisions and the rollback's result. The
//   decisions and the run's count of batches rejected entirely are written
//   together, once, before any rollback; a batch rejected entirely rolls its
//   pass back and spends no pass. A pass with a batch settles only once its
//   batch is accepted or its partial rollback is done, on evidence begun
//   after that (listed after the last attempt the record held then). The
//   second batch rejected entirely ends the loop: no further pass opens, and
//   the refine-cap gate (slice S8) is set from the recorded count.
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
/**
 * Whether `v` is a review attempt id as the refine-run record holds one: the
 * one rule a refine-cap decision's evidence attempt follows too
 * (lib/review-scope.mjs).
 */
export const isAttemptId = (v) => typeof v === 'string' && ATTEMPT_ID_RE.test(v) && !v.includes('..');
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const RUN_KEYS = new Set(['id', 'state', 'started_at', 'ended_at', 'passes', 'rejected_batches', 'final_grant']);
const PASS_KEYS = new Set(['id', 'state', 'opened_at', 'after_attempt', 'final', 'recritique_only', 'number', 'settled_at', 'attempt', 'converged', 'batch']);

// ADR-0073 Decision 6 (implementation note of 2026-12-11) — a pass's pending
// batch. `applying` from its baseline until its table is shown (`presented`);
// the owner's decision makes it `accepted` (no row rejected) or `decided`
// (rows rejected, the rollback still to run), and the rollback `rolled-back`.
export const BATCH_STATES = Object.freeze(['applying', 'presented', 'decided', 'accepted', 'rolled-back']);
export const BATCH_BASELINE_KINDS = Object.freeze(['git', 'agent-copy']);
export const BATCH_ROWS_MAX = 64;
export const BATCH_TABLE_MAX = 32768;
export const BATCH_PATHS_MAX = 1000;
// The batches rejected entirely that end a run's loop (Decision 6).
export const REJECTED_BATCHES_LIMIT = 2;
const BATCH_KEYS = new Set(['id', 'state', 'begun_at', 'baseline', 'targets_before', 'rows', 'presented_at', 'table', 'after_tree', 'decision', 'planned', 'rollback', 'verify_after']);
const ROW_KEYS = new Set(['id', 'depends_on', 'recorded_at', 'tree']);
const DECISION_KEYS = new Set(['at', 'requested', 'rejected', 'abandoned', 'all']);
const ROLLBACK_KEYS = new Set(['at', 'reverted', 'kept_unreviewed', 'manifest_removed', 'withdrawn_targets']);
const OBJECT_ID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const ROW_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const LEDGER_ATTEMPT_RE = /^R(?:0|[1-9][0-9]*)$/;
export const isBatchRowId = (v) => typeof v === 'string' && ROW_ID_RE.test(v) && !v.includes('..');
// A repository-relative path as git prints it: no leading slash, no `.` or
// `..` component, no control character.
export const isRepoPath = (v) => typeof v === 'string' && v.length > 0 && v.length <= 4096 && !v.startsWith('/')
  && !/[\x00-\x1f\x7f]/.test(v) && v.split('/').every((c) => c !== '' && c !== '.' && c !== '..');
const isPathList = (v) => Array.isArray(v) && v.length <= BATCH_PATHS_MAX && v.every(isRepoPath) && new Set(v).size === v.length;
const isIdList = (v) => Array.isArray(v) && v.every(isBatchRowId) && new Set(v).size === v.length;

/** The rows a rejection takes with it: the rows named, and every row that depends on one, transitively. */
export function rejectionClosure(rows, requested) {
  const rejected = new Set(requested);
  for (const row of rows) if (row.depends_on.some((d) => rejected.has(d))) rejected.add(row.id);
  // Rows depend only on earlier rows, so one pass in order closes the set.
  return rows.map((r) => r.id).filter((id) => rejected.has(id));
}

// Why `batch` is not a valid batch of `pass`, or null.
function batchProblem(batch, pass, at) {
  const bat = `${at}.batch`;
  if (batch === null || typeof batch !== 'object' || Array.isArray(batch)) return `${bat} is not an object`;
  for (const k of Object.keys(batch)) if (!BATCH_KEYS.has(k)) return `${bat}: unknown field ${JSON.stringify(k)}`;
  if (batch.id !== `${pass.id}.b`) return `${bat}.id is not ${pass.id}.b`;
  if (pass.recritique_only) return `${at} is re-critique-only but has a batch`;
  if (!BATCH_STATES.includes(batch.state)) return `${bat}.state is not one of ${BATCH_STATES.join(', ')}`;
  if (!isIso(batch.begun_at)) return `${bat}.begun_at is not an ISO UTC time`;
  const b = batch.baseline;
  if (b === null || typeof b !== 'object' || Array.isArray(b) || !BATCH_BASELINE_KINDS.includes(b.kind)) return `${bat}.baseline is not a baseline`;
  const git = b.kind === 'git';
  if (git) {
    if (Object.keys(b).some((k) => !['kind', 'head', 'tree'].includes(k))) return `${bat}.baseline has an unknown field`;
    if (!OBJECT_ID_RE.test(b.head ?? '') || !OBJECT_ID_RE.test(b.tree ?? '')) return `${bat}.baseline does not name a commit and a tree`;
  } else if (Object.keys(b).length !== 1) return `${bat}.baseline of kind agent-copy has another field`;
  const t = batch.targets_before;
  if (t !== undefined && !(t !== null && typeof t === 'object' && !Array.isArray(t)
    && Object.keys(t).every((k) => ['ledger_id', 'attempt', 'targets'].includes(k))
    && typeof t.ledger_id === 'string' && t.ledger_id !== '' && LEDGER_ATTEMPT_RE.test(t.attempt ?? '')
    && Array.isArray(t.targets) && t.targets.every((x) => typeof x === 'string'))) return `${bat}.targets_before is not {ledger_id, attempt, targets}`;
  if (!Array.isArray(batch.rows) || batch.rows.length > BATCH_ROWS_MAX) return `${bat}.rows is not a list of at most ${BATCH_ROWS_MAX}`;
  const ids = new Set();
  for (const [k, row] of batch.rows.entries()) {
    const rat = `${bat}.rows[${k}]`;
    if (row === null || typeof row !== 'object' || Array.isArray(row)) return `${rat} is not an object`;
    for (const key of Object.keys(row)) if (!ROW_KEYS.has(key)) return `${rat}: unknown field ${JSON.stringify(key)}`;
    if (!isBatchRowId(row.id)) return `${rat}.id is not a row id`;
    if (ids.has(row.id)) return `${rat}.id ${row.id} is listed twice`;
    // A row depends only on rows applied before it.
    if (!isIdList(row.depends_on) || row.depends_on.some((d) => !ids.has(d))) return `${rat}.depends_on names a row not applied before it`;
    if (!isIso(row.recorded_at)) return `${rat}.recorded_at is not an ISO UTC time`;
    if (git ? !OBJECT_ID_RE.test(row.tree ?? '') : row.tree !== undefined) return `${rat}.tree ${git ? 'is not a tree' : 'is recorded on an agent-copy baseline'}`;
    ids.add(row.id);
  }
  const shown = batch.state !== 'applying';
  const presented = batch.presented_at !== undefined || batch.table !== undefined;
  if (presented && !(isIso(batch.presented_at) && typeof batch.table === 'string' && batch.table.trim() !== '' && batch.table.length <= BATCH_TABLE_MAX)) {
    return `${bat} is presented without a time and a table of at most ${BATCH_TABLE_MAX} characters`;
  }
  if (presented && batch.rows.length === 0) return `${bat} is presented with no row`;
  if (presented && batch.state === 'applying') return `${bat} is applying but has a table`;
  if (git ? (shown ? !OBJECT_ID_RE.test(batch.after_tree ?? '') : batch.after_tree !== undefined) : batch.after_tree !== undefined) {
    return `${bat}.after_tree is ${git && shown ? 'missing' : 'recorded'} on a batch ${batch.state}${git ? '' : ' with an agent-copy baseline'}`;
  }
  const d = batch.decision;
  const pl = batch.planned;
  if (pl !== undefined && !(git && (batch.state === 'decided' || batch.state === 'rolled-back') && pl !== null && typeof pl === 'object' && !Array.isArray(pl)
    && Object.keys(pl).every((k) => ['at', 'from_tree', 'to_tree'].includes(k)) && isIso(pl.at) && OBJECT_ID_RE.test(pl.from_tree ?? '') && OBJECT_ID_RE.test(pl.to_tree ?? ''))) {
    return `${bat}.planned is not {at, from_tree, to_tree} on a decided git batch`;
  }
  // The evidence a pass with this batch settles on begins after it reached
  // the tree that evidence reviews: when accepted, or when a partial rollback
  // is done.
  const va = batch.verify_after;
  const reviewable = batch.state === 'accepted' || (batch.state === 'rolled-back' && d?.all === false);
  if (reviewable ? !(va !== null && typeof va === 'object' && !Array.isArray(va) && Object.keys(va).every((k) => k === 'at' || k === 'after_attempt')
    && isIso(va.at) && (va.after_attempt === undefined || (typeof va.after_attempt === 'string' && ATTEMPT_ID_RE.test(va.after_attempt)))) : va !== undefined) {
    return `${bat}.verify_after is ${reviewable ? 'not {at, after_attempt?}' : 'recorded'} on a batch ${batch.state}${reviewable ? '' : ' no refine-verify reviews'}`;
  }
  if (batch.state === 'applying' || batch.state === 'presented') {
    if (d !== undefined || batch.rollback !== undefined) return `${bat} is ${batch.state} but has a decision`;
    if (batch.state === 'presented' && !presented) return `${bat} is presented with no table`;
    return null;
  }
  if (d === null || typeof d !== 'object' || Array.isArray(d)) return `${bat} is ${batch.state} with no decision`;
  for (const k of Object.keys(d)) if (!DECISION_KEYS.has(k)) return `${bat}.decision: unknown field ${JSON.stringify(k)}`;
  if (!isIso(d.at) || typeof d.abandoned !== 'boolean' || typeof d.all !== 'boolean') return `${bat}.decision is not {at, requested, rejected, abandoned, all}`;
  if (!isIdList(d.requested) || d.requested.some((r) => !ids.has(r))) return `${bat}.decision.requested names a row the batch does not list`;
  if (d.requested.join('\n') !== batch.rows.map((r) => r.id).filter((id) => d.requested.includes(id)).join('\n')) return `${bat}.decision.requested is not in row order`;
  // An abandon is a rejection of every row, a table shown or not; any other
  // decision follows a table, and its rejection is the closure of the rows
  // the owner named.
  const closure = d.abandoned ? batch.rows.map((r) => r.id) : rejectionClosure(batch.rows, d.requested);
  if (!d.abandoned && !presented) return `${bat} was decided with no table shown (only an abandon is)`;
  if (d.abandoned && d.requested.length !== batch.rows.length) return `${bat}.decision is an abandon that does not name every row`;
  if (!isIdList(d.rejected) || d.rejected.join('\n') !== closure.join('\n')) return `${bat}.decision.rejected is not the rows named with every row depending on them`;
  if (d.all !== (d.abandoned || d.rejected.length === batch.rows.length)) return `${bat}.decision.all does not say whether every row was rejected`;
  if (batch.state === 'accepted') {
    if (d.rejected.length !== 0 || d.abandoned) return `${bat} is accepted with rows rejected`;
    if (batch.rollback !== undefined) return `${bat} is accepted but has a rollback`;
    return null;
  }
  if (d.rejected.length === 0 && !d.abandoned) return `${bat} is ${batch.state} with no row rejected`;
  if (batch.state === 'decided') return batch.rollback === undefined ? null : `${bat} is decided but has a rollback`;
  const r = batch.rollback;
  if (r === null || typeof r !== 'object' || Array.isArray(r)) return `${bat} is rolled back with no rollback record`;
  for (const k of Object.keys(r)) if (!ROLLBACK_KEYS.has(k)) return `${bat}.rollback: unknown field ${JSON.stringify(k)}`;
  if (!isIso(r.at) || !isPathList(r.reverted) || !isPathList(r.kept_unreviewed) || !isPathList(r.manifest_removed) || !isIdList(r.withdrawn_targets)) {
    return `${bat}.rollback is not {at, reverted, kept_unreviewed, manifest_removed, withdrawn_targets}`;
  }
  // Only a batch rejected entirely leaves edits no synthesis will review: a
  // partial one is reviewed, as it stands, by its pass's refine-verify.
  if (!d.all && r.kept_unreviewed.length > 0) return `${bat}.rollback records unreviewed edits on a batch partly kept`;
  if (r.withdrawn_targets.some((x) => !d.rejected.includes(x))) return `${bat}.rollback withdraws a target no rejected row names`;
  return null;
}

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
/** An ISO UTC time that is a calendar time (no 2026-02-30); the code limits record's check too. */
export const isIsoUtc = isIso;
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
        && !isAttemptId(pass.after_attempt)) return `${pat}.after_attempt is not an attempt id`;
      // A pass opened once the budget is spent is the final pass, and only it:
      // a third pass with no grant, or a final one before pass 2, is refused.
      if (pass.final !== (settled >= REFINE_PASS_BUDGET)) return `${pat}.final is ${pass.final}, but ${settled} passes settled before it`;
      // A final pass rolled back (S3) leaves the grant open for its replacement.
      if (pass.final && pass.state !== 'rolled-back') finals += 1;
      if (pass.batch !== undefined) {
        const problem = batchProblem(pass.batch, pass, pat);
        if (problem !== null) return problem;
      }
      // A pass is rolled back only with its batch, rejected entirely; a pass
      // settles with a batch only once it is accepted or its partial rollback
      // is done; an open pass's batch rejected entirely is still rolling back.
      const bs = pass.batch?.state;
      if (pass.state === 'rolled-back' && !(bs === 'rolled-back' && pass.batch.decision.all)) return `${pat} is rolled back without its batch rolled back entirely`;
      if (pass.state === 'settled' && bs !== undefined && !(bs === 'accepted' || (bs === 'rolled-back' && !pass.batch.decision.all))) return `${pat} is settled with its batch ${bs}`;
      if (pass.state === 'open' && bs === 'rolled-back' && pass.batch.decision.all) return `${pat} is open but its batch was rolled back entirely`;
      if (pass.state === 'settled') {
        settled += 1;
        if (pass.number !== settled) return `${pat}.number is not ${settled}`;
        if (!isIso(pass.settled_at)) return `${pat}.settled_at is not an ISO UTC time`;
        const a = pass.attempt;
        if (a === null || typeof a !== 'object' || Array.isArray(a) || Object.keys(a).some((k) => k !== 'id' && k !== 'outcome')) return `${pat}.attempt is not {id, outcome}`;
        if (!isAttemptId(a.id)) return `${pat}.attempt.id is not an attempt id`;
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
    // Each batch rejected entirely is counted once, in the write that records
    // its decision (Decision 7, item 2).
    const rejectedEntirely = run.passes.filter((p) => p.batch?.decision?.all === true).length;
    if (run.rejected_batches !== rejectedEntirely) return `${at}.rejected_batches is ${run.rejected_batches}, but ${rejectedEntirely} of its batches were rejected entirely`;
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

/**
 * Decode the scalar as a writer or a judgment reads it: only the encoder's
 * own text is `ok`; a duplicate member (which JSON.parse reads as its last
 * value) or a hand edit is unreadable, so no run another member held is ever
 * hidden or rewritten away (ADR-0073, implementation note of 2026-12-13).
 */
export function decodeRefineRunsStrict(raw) {
  const d = decodeRefineRuns(raw);
  if (d.state === 'ok' && JSON.stringify(d.doc) !== raw) {
    return { state: 'unreadable', doc: null, diagnostic: `${REFINE_RUNS_KEY} is not the encoder's canonical text (a duplicate member, or edited by hand)` };
  }
  return d;
}

/** Encode a document, refusing one this version cannot read back. */
export function encodeRefineRuns(doc) {
  const problem = refineRunsProblem(doc);
  if (problem !== null) throw new RefineRunError(`${REFINE_RUNS_KEY}: refusing to write an invalid record (${problem})`, 'invalid');
  return JSON.stringify(doc);
}

// The document to edit: a copy of the decoded one, or a new one. A record
// this version cannot read is never overwritten: its runs would be lost.
// Only the encoder's own text is edited (ADR-0073, implementation note of
// 2026-12-13): a duplicate member, which JSON.parse reads as its last value,
// would otherwise be rewritten as that value, and a run the other one held
// would be lost for good.
function editable(raw) {
  const d = decodeRefineRunsStrict(raw);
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

// The step a pending batch waits on: rows still to apply, its table to show,
// the owner's decision, its rollback, or its pass's refine-verify.
const BATCH_NEXT = Object.freeze({ applying: 'apply', presented: 'decide', decided: 'rollback', accepted: 'verify', 'rolled-back': 'verify' });

/** What a reader sees of a batch: everything a resume shows again. */
export function batchView(batch) {
  if (batch === undefined || batch === null) return null;
  return {
    id: batch.id,
    state: batch.state,
    next: BATCH_NEXT[batch.state],
    baseline: batch.baseline.kind,
    rows: batch.rows.map((r) => ({ id: r.id, depends_on: [...r.depends_on] })),
    ...(batch.table === undefined ? {} : { table: batch.table, presented_at: batch.presented_at }),
    ...(batch.decision === undefined ? {} : { decision: structuredClone(batch.decision) }),
    // A rollback whose writes began: a resume completes it from its plan.
    ...(batch.planned === undefined || batch.rollback !== undefined ? {} : { rollback_begun_at: batch.planned.at }),
    ...(batch.rollback === undefined ? {} : { rollback: structuredClone(batch.rollback) }),
    ...(batch.verify_after === undefined ? {} : { verify_after: batch.verify_after.at }),
  };
}

// The edits a rollback kept that no synthesis has reviewed: those of each
// batch rejected entirely since the last settled pass (a later pass's
// refine-verify reviews the tree as it stands, them included). While any is
// listed, refine-cap's exit (b) is unavailable (Decision 3).
function keptUnreviewed(run) {
  const out = [];
  for (const p of run.passes) {
    if (p.state === 'settled') out.length = 0;
    else if (p.state === 'rolled-back' && p.batch.rollback.kept_unreviewed.length > 0) out.push({ pass: p.id, paths: [...p.batch.rollback.kept_unreviewed] });
  }
  return out;
}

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
    open_pass: open ? { id: open.id, final: open.final, recritique_only: open.recritique_only, opened_at: open.opened_at, batch: batchView(open.batch) } : null,
    // The last settled pass, for a resume to judge it again (Decision 7,
    // item 3): its evidence, and a re-critique-only pass's convergence.
    last_pass: last ? {
      id: last.id, number: last.number, final: last.final, recritique_only: last.recritique_only,
      attempt: last.attempt, ...(last.recritique_only ? { converged: last.converged } : {}), settled_at: last.settled_at,
    } : null,
    final_grant: run.final_grant,
    rejected_batches: run.rejected_batches,
    kept_unreviewed: keptUnreviewed(run),
  };
}

/**
 * What a reader sees: the record's state, the run open now (or null), and the
 * last run that ended (or null). An unreadable record reads `unreadable`,
 * never as no run; read as admission reads it (decodeRefineRunsStrict), so a
 * status or a continuation never shows a run list another member hides.
 */
export function projectRefineRuns(raw) {
  const d = decodeRefineRunsStrict(raw);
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
  if ((run.rejected_batches ?? 0) >= REJECTED_BATCHES_LIMIT) {
    throw new RefineRunError(`refine run ${run.id} has had ${run.rejected_batches} batches rejected entirely: its loop ends on refine-cap, whatever the pass count, and no further pass opens (ADR-0073 Decision 6)`, 'batches-rejected');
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
  if (pass.batch !== undefined && pass.batch.state !== 'accepted' && pass.batch.state !== 'rolled-back') {
    throw new RefineRunError(`pass ${pass.id}'s batch is ${pass.batch.state}: it is accepted, or its rejected rows rolled back, before its refine-verify settles the pass (ADR-0073 Decision 6)`, 'batch-pending');
  }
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
  // The batch's own mark: evidence begun before the batch reached the tree it
  // reviews (an accepted batch, or one whose partial rollback is done) reviewed
  // edits the owner has since rejected, or not yet decided.
  const va = pass.batch?.verify_after;
  if (va !== undefined) {
    const before = () => new RefineRunError(`attempt ${attempt.id} began before batch ${pass.batch.id} reached the tree its refine-verify reviews (${va.at}); it is not this pass's evidence`, 'stale-attempt');
    if (ms(began) < ms(va.at)) throw before();
    if (typeof va.after_attempt === 'string') {
      const mark = attemptOrder.indexOf(va.after_attempt);
      if (mark >= 0 ? attemptOrder.indexOf(attempt.id) <= mark : ms(began) <= ms(va.at)) throw before();
    }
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

// ---------------------------------------------------------------------------
// ADR-0073 Decision 6 and Decision 7, items 2 and 3 (implementation note of
// 2026-12-11) — the pending batch. Every write names the open pass it acts on
// (`passId`), so a delayed or replayed call never touches a newer pass. The
// state CLI takes the snapshots (the working tree as a tree object, through
// the checkout's own capture) and runs the rollback's file writes; these
// functions only check and record.

// The open pass `passId` names, with a batch unless `fresh`.
const verifyMark = (at, afterAttempt) => ({ at, ...(typeof afterAttempt === 'string' ? { after_attempt: afterAttempt } : {}) });

function boundPass(doc, passId, { fresh = false } = {}) {
  if (!isRefinePassId(passId)) throw new RefineRunError(`${JSON.stringify(passId)} is not a refine pass id`, 'bad-pass-id');
  const run = openRunOf(doc);
  const pass = run ? openPassOf(run) : null;
  if (!pass) throw new RefineRunError('no refine pass is open: open one first (refine-run --action pass-open)', 'no-open-pass');
  if (pass.id !== passId) throw new RefineRunError(`pass ${passId} is not the open pass (${pass.id} is); nothing was written`, 'pass-mismatch');
  if (pass.recritique_only) throw new RefineRunError(`pass ${pass.id} is re-critique-only: it has no batch (ADR-0073 Decision 1, item 1)`, 'recritique-only');
  if (!fresh && pass.batch === undefined) throw new RefineRunError(`pass ${pass.id} has no batch: begin it before the first edit (refine-batch --action begin)`, 'no-batch');
  return { run, pass };
}

const gateRefusal = (ownerGate, what) => new RefineRunError(`the owner gate ${ownerGate} is pending: it is resolved before any further edit, so no batch ${what} (ADR-0073 Decision 3, One gate at a time)`, 'gate-pending');

/**
 * Begin the open pass's batch, before its first edit: its baseline (`git`,
 * with the commit and the working tree as a tree, or `agent-copy`, a document
 * the agent keeps a copy of until C195), and the review ledger's targets as
 * they stood (`targetsBefore`, or null with no ledger). Again on the same
 * pass, it returns the batch begun.
 */
export function beginBatch(raw, { passId, now, baseline, targetsBefore = null, ownerGate = null }) {
  const doc = editable(raw);
  const { run, pass } = boundPass(doc, passId, { fresh: true });
  if (pass.batch !== undefined) return { raw: encodeRefineRuns(doc), changed: false, resumed: true, batch: batchView(pass.batch), run: summary(run) };
  if (ownerGate !== null) throw gateRefusal(ownerGate, 'begins');
  pass.batch = {
    id: `${pass.id}.b`, state: 'applying', begun_at: now, baseline: structuredClone(baseline),
    ...(targetsBefore === null ? {} : { targets_before: structuredClone(targetsBefore) }),
    rows: [],
  };
  return { raw: encodeRefineRuns(doc), changed: true, resumed: false, batch: batchView(pass.batch), run: summary(run) };
}

/**
 * Record a row of the batch once its edits are made: its finding id, the rows
 * it builds on (applied before it), and for a git baseline the working tree
 * after it (`tree`). Again for the last row, after an interruption, it takes
 * the tree as it is now: the row's edits are everything since the row before.
 */
export function recordRow(raw, { passId, now, rowId, dependsOn = [], tree = undefined, ownerGate = null }) {
  const doc = editable(raw);
  const { run, pass } = boundPass(doc, passId);
  const batch = pass.batch;
  if (batch.state !== 'applying') throw new RefineRunError(`batch ${batch.id} is ${batch.state}: its rows are recorded (ADR-0073 Decision 6)`, 'batch-shown');
  if (ownerGate !== null) throw gateRefusal(ownerGate, 'row is recorded');
  if (!isBatchRowId(rowId)) throw new RefineRunError(`${JSON.stringify(rowId)} is not a row id (a finding id: letters, digits, . _ : -)`, 'bad-row-id');
  const git = batch.baseline.kind === 'git';
  if (git !== (typeof tree === 'string')) throw new RefineRunError(git ? 'a row of a git baseline records the working tree after it' : 'a row of an agent-copy baseline records no tree', 'bad-row-tree');
  const last = batch.rows.at(-1);
  if (last?.id === rowId) {
    if (last.depends_on.join('\n') !== [...dependsOn].join('\n')) throw new RefineRunError(`row ${rowId} is recorded with other dependencies (${last.depends_on.join(', ') || 'none'}); nothing was written`, 'row-differs');
    if (!git || last.tree === tree) return { raw: encodeRefineRuns(doc), changed: false, resumed: true, batch: batchView(batch), run: summary(run) };
    last.tree = tree;
    last.recorded_at = now;
    return { raw: encodeRefineRuns(doc), changed: true, resumed: true, batch: batchView(batch), run: summary(run) };
  }
  if (batch.rows.some((r) => r.id === rowId)) throw new RefineRunError(`row ${rowId} is already recorded, and is not the last row; nothing was written`, 'row-listed');
  const known = new Set(batch.rows.map((r) => r.id));
  const unknown = dependsOn.find((d) => !known.has(d));
  if (unknown !== undefined) throw new RefineRunError(`row ${rowId} depends on ${JSON.stringify(unknown)}, which is not a row applied before it`, 'bad-dependency');
  if (new Set(dependsOn).size !== dependsOn.length) throw new RefineRunError(`row ${rowId} names a dependency twice`, 'bad-dependency');
  if (batch.rows.length >= BATCH_ROWS_MAX) throw new RefineRunError(`batch ${batch.id} lists ${BATCH_ROWS_MAX} rows, the most one batch records`, 'rows-max');
  batch.rows.push({ id: rowId, depends_on: [...dependsOn], recorded_at: now, ...(git ? { tree } : {}) });
  return { raw: encodeRefineRuns(doc), changed: true, resumed: false, batch: batchView(batch), run: summary(run) };
}

/**
 * Record the table the owner is shown, once every row is applied: `table`,
 * and for a git baseline the working tree now (`afterTree`). An edit made
 * after it belongs to no row, and a rollback keeps it. Again with the same
 * table, it changes nothing; a resume shows the table recorded.
 */
export function presentBatch(raw, { passId, now, table, afterTree = undefined, ownerGate = null }) {
  const doc = editable(raw);
  const { run, pass } = boundPass(doc, passId);
  const batch = pass.batch;
  if (typeof table !== 'string' || table.trim() === '') throw new RefineRunError('the batch table is empty', 'bad-table');
  if (table.length > BATCH_TABLE_MAX) throw new RefineRunError(`the batch table is longer than ${BATCH_TABLE_MAX} characters`, 'bad-table');
  if (batch.state === 'presented' || (batch.table !== undefined && batch.state !== 'applying')) {
    if (batch.table === table) return { raw: encodeRefineRuns(doc), changed: false, resumed: true, batch: batchView(batch), run: summary(run) };
    throw new RefineRunError(`batch ${batch.id} was shown with another table; a resume shows the one recorded (refine-run-status)`, 'table-differs');
  }
  if (batch.state !== 'applying') throw new RefineRunError(`batch ${batch.id} is ${batch.state}; it is shown once, before its decision`, 'batch-decided');
  if (ownerGate !== null) throw gateRefusal(ownerGate, 'is shown');
  if (batch.rows.length === 0) throw new RefineRunError(`batch ${batch.id} has no row: record each row as it is applied (refine-batch --action row)`, 'no-rows');
  const git = batch.baseline.kind === 'git';
  if (git !== (typeof afterTree === 'string')) throw new RefineRunError(git ? 'a git baseline records the working tree when the table is shown' : 'an agent-copy baseline records no tree', 'bad-after-tree');
  batch.state = 'presented';
  batch.presented_at = now;
  batch.table = table;
  if (git) batch.after_tree = afterTree;
  return { raw: encodeRefineRuns(doc), changed: true, resumed: false, batch: batchView(batch), run: summary(run) };
}

/**
 * Record the owner's decision on a shown batch, in one write with the run's
 * count of batches rejected entirely (Decision 7, item 2): `reject`, the rows
 * the owner rejected (empty accepts the batch), or `abandon`, a rejection of
 * every row, which an undecided batch takes whether or not its table was shown
 * (for a git baseline still applying, `afterTree` is the working tree now:
 * every edit since the baseline is the batch's). The rows depending on a
 * rejected row are rejected with it. Again with the same decision it changes
 * nothing, so an interrupted rollback continues from the record without
 * asking again; another decision is refused.
 */
export function decideBatch(raw, { passId, now, reject = [], abandon = false, afterTree = undefined, afterAttempt = null }) {
  const doc = editable(raw);
  // A pass its batch's rollback, or its settle, has closed answers a replay of
  // the decision it recorded; every other decision acts on the open pass.
  const current = openRunOf(doc);
  const closed = current?.passes.find((p) => p.id === passId && p.state !== 'open' && p.batch?.decision !== undefined);
  const { run, pass } = closed ? { run: current, pass: closed } : boundPass(doc, passId);
  const batch = pass.batch;
  if (!Array.isArray(reject) || reject.some((r) => !isBatchRowId(r))) throw new RefineRunError('the rows rejected are not row ids', 'bad-row-id');
  if (abandon && reject.length > 0) throw new RefineRunError('an abandon rejects every row; it names none', 'bad-decision');
  // In row order, so the same rows named in another order are the same decision.
  const named = new Set(reject);
  const unknown = [...named].find((r) => !batch.rows.some((row) => row.id === r));
  if (unknown !== undefined) throw new RefineRunError(`row ${JSON.stringify(unknown)} is not a row of batch ${batch.id}`, 'bad-row-id');
  const requested = abandon ? batch.rows.map((r) => r.id) : batch.rows.map((r) => r.id).filter((id) => named.has(id));
  const rejected = abandon ? requested : rejectionClosure(batch.rows, requested);
  if (batch.decision !== undefined) {
    const same = batch.decision.abandoned === abandon && batch.decision.requested.join('\n') === requested.join('\n');
    if (same) return { raw: encodeRefineRuns(doc), changed: false, resumed: true, batch: batchView(batch), run: summary(run) };
    throw new RefineRunError(`batch ${batch.id} is decided already (${batch.decision.abandoned ? 'abandoned' : `rejected: ${batch.decision.rejected.join(', ') || 'none'}`}); a decision is recorded once`, 'decided');
  }
  if (!abandon && batch.state !== 'presented') throw new RefineRunError(`batch ${batch.id} is ${batch.state}: its table is shown before the owner decides its rows (only an abandon needs none)`, 'not-presented');
  const git = batch.baseline.kind === 'git';
  if (batch.state === 'applying') {
    if (git !== (typeof afterTree === 'string')) throw new RefineRunError(git ? 'an abandon of a batch still applying records the working tree now' : 'an agent-copy baseline records no tree', 'bad-after-tree');
    if (git) batch.after_tree = afterTree;
  } else if (afterTree !== undefined && afterTree !== batch.after_tree) {
    throw new RefineRunError(`batch ${batch.id} recorded its working tree when it was shown; an abandon now keeps the edits made since`, 'bad-after-tree');
  }
  const all = abandon || rejected.length === batch.rows.length;
  batch.decision = { at: now, requested, rejected, abandoned: abandon, all };
  batch.state = rejected.length === 0 && !abandon ? 'accepted' : 'decided';
  if (batch.state === 'accepted') batch.verify_after = verifyMark(now, afterAttempt);
  if (all) run.rejected_batches += 1;
  return { raw: encodeRefineRuns(doc), changed: true, resumed: false, batch: batchView(batch), run: summary(run) };
}

/**
 * The rollback a decided batch needs: one step a rejected row, latest first,
 * from the tree after it back to the tree before it, so an edit made between
 * rows' records or after the table is kept, every row rejected or not. An
 * abandon of a batch whose table was never shown takes every edit since the
 * baseline instead (the row being applied included): one step from its tree
 * then. For a git baseline only; an agent-copy baseline is restored by the
 * agent.
 */
export function rollbackSteps(batch) {
  if (batch?.baseline?.kind !== 'git' || batch.decision === undefined) return null;
  if (batch.presented_at === undefined) return [{ rows: [...batch.decision.rejected], from: batch.after_tree, to: batch.baseline.tree }];
  const steps = [];
  for (let k = batch.rows.length - 1; k >= 0; k -= 1) {
    const row = batch.rows[k];
    if (batch.decision.rejected.includes(row.id)) steps.push({ rows: [row.id], from: row.tree, to: k === 0 ? batch.baseline.tree : batch.rows[k - 1].tree });
  }
  return steps;
}

/**
 * Record a decided batch's rollback done: the paths it reverted, the paths
 * that differ from the baseline after a batch rejected entirely (edits no
 * synthesis reviewed, which make refine-cap's exit (b) unavailable until a
 * later pass settles), the commit-manifest paths it removed and the ledger
 * targets it withdrew. A batch rejected entirely rolls its pass back, so it
 * spends no pass; one partly kept leaves its pass open for refine-verify.
 * Again once done, it changes nothing.
 */
export function finishRollback(raw, { passId, now, reverted = [], keptUnreviewed = [], manifestRemoved = [], withdrawnTargets = [], afterAttempt = null }) {
  const doc = editable(raw);
  const run = openRunOf(doc);
  // A pass its rollback closed (a batch rejected entirely) or its settle closed
  // (a batch partly kept) answers a rerun that names it.
  const pass = run?.passes.find((p) => p.id === passId);
  if (pass !== undefined && pass.state !== 'open' && pass.batch?.state === 'rolled-back') {
    return { raw: encodeRefineRuns(doc), changed: false, resumed: true, batch: batchView(pass.batch), run: summary(run) };
  }
  const { pass: open } = boundPass(doc, passId);
  const batch = open.batch;
  if (batch.state === 'rolled-back') return { raw: encodeRefineRuns(doc), changed: false, resumed: true, batch: batchView(batch), run: summary(run) };
  if (batch.state !== 'decided') throw new RefineRunError(`batch ${batch.id} is ${batch.state}: only a batch with rows rejected is rolled back`, 'not-decided');
  if (!batch.decision.all && keptUnreviewed.length > 0) throw new RefineRunError('a batch partly kept is reviewed by its pass\'s refine-verify: it records no unreviewed edit', 'bad-rollback');
  batch.rollback = {
    at: now, reverted: [...reverted], kept_unreviewed: [...keptUnreviewed], manifest_removed: [...manifestRemoved], withdrawn_targets: [...withdrawnTargets],
  };
  batch.state = 'rolled-back';
  if (batch.decision.all) open.state = 'rolled-back';
  else batch.verify_after = verifyMark(now, afterAttempt);
  return { raw: encodeRefineRuns(doc), changed: true, resumed: false, batch: batchView(batch), run: summary(run) };
}

/**
 * Record a git rollback's plan before its first write: the working tree it
 * read (`fromTree`) and the one it makes (`toTree`). A rerun completes from
 * them. Again with the same plan it changes nothing; another is refused.
 */
export function recordRollbackPlan(raw, { passId, now, fromTree, toTree }) {
  const doc = editable(raw);
  const { run, pass } = boundPass(doc, passId);
  const batch = pass.batch;
  if (batch.state !== 'decided' || batch.baseline.kind !== 'git') throw new RefineRunError(`batch ${batch.id} is ${batch.state}${batch.baseline.kind === 'git' ? '' : ' with an agent-copy baseline'}: only a decided git batch records a rollback plan`, 'not-decided');
  if (!OBJECT_ID_RE.test(fromTree ?? '') || !OBJECT_ID_RE.test(toTree ?? '')) throw new RefineRunError('a rollback plan names two trees', 'bad-plan');
  if (batch.planned !== undefined) {
    if (batch.planned.from_tree === fromTree && batch.planned.to_tree === toTree) return { raw: encodeRefineRuns(doc), changed: false, resumed: true, batch: batchView(batch), run: summary(run) };
    throw new RefineRunError(`batch ${batch.id} recorded its rollback plan already: a rerun completes from it`, 'planned');
  }
  batch.planned = { at: now, from_tree: fromTree, to_tree: toTree };
  return { raw: encodeRefineRuns(doc), changed: true, resumed: false, batch: batchView(batch), run: summary(run) };
}

// ---------------------------------------------------------------------------
// ADR-0073 Decision 3, exit (c) (implementation note of 2026-12-13) — the
// commit hold. A workflow whose last ended refine run ended `incomplete` is
// not committed until a later refine run completes, or the owner decides
// otherwise in a decision recorded on the workflow and bound to that run:
// `refine_commit_override`, the JSON text of one document `{v, run,
// run_ended_at, decided_at, note_sha256}` in a double-quoted scalar, beside
// this record and never inside it (a field here would make every release
// that reads this record at its version read it unreadable). The override
// counts only while it names the last ended run and the time that run ended;
// a later run that ends replaces the judgment. While a later run is open, the
// judgment stays on the last ended run, and a commit is refused too while that
// open run has a pass open (its edits, a pending batch among them, not yet
// settled): the owner's decision covered the run it names, not edits since.
// A record either reader cannot use is unknown, and unknown holds the commit.

export const REFINE_COMMIT_OVERRIDE_KEY = 'refine_commit_override';
export const REFINE_COMMIT_OVERRIDE_VERSION = 1;
const OVERRIDE_KEYS = ['v', 'run', 'run_ended_at', 'decided_at', 'note_sha256'];
const SHA256_RE = /^[0-9a-f]{64}$/;

/** Why `doc` is not an override of this version, or null. */
export function refineCommitOverrideProblem(doc) {
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return 'not an object';
  for (const k of Object.keys(doc)) if (!OVERRIDE_KEYS.includes(k)) return `unknown field ${JSON.stringify(k)}`;
  if (doc.v !== REFINE_COMMIT_OVERRIDE_VERSION) return `v is not ${REFINE_COMMIT_OVERRIDE_VERSION}`;
  if (!isRefineRunId(doc.run)) return 'run is not a refine-run id';
  if (!isIso(doc.run_ended_at)) return 'run_ended_at is not an ISO UTC time';
  if (!isIso(doc.decided_at)) return 'decided_at is not an ISO UTC time';
  if (typeof doc.note_sha256 !== 'string' || !SHA256_RE.test(doc.note_sha256)) return 'note_sha256 is not a sha256 digest';
  return null;
}

/** Decode the override scalar. Never throws: absent, ok, later-version or unreadable. */
export function decodeRefineCommitOverride(raw) {
  if (raw === undefined || raw === null) return { state: 'absent', doc: null, diagnostic: null };
  if (typeof raw !== 'string') return { state: 'unreadable', doc: null, diagnostic: `${REFINE_COMMIT_OVERRIDE_KEY} is not a JSON document in a string scalar` };
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    return { state: 'unreadable', doc: null, diagnostic: `${REFINE_COMMIT_OVERRIDE_KEY} is not JSON (${err.message})` };
  }
  if (doc !== null && typeof doc === 'object' && Number.isInteger(doc.v) && doc.v > REFINE_COMMIT_OVERRIDE_VERSION) {
    return { state: 'later-version', doc: null, diagnostic: `${REFINE_COMMIT_OVERRIDE_KEY} is a later version (v ${doc.v}) than this reader's (v ${REFINE_COMMIT_OVERRIDE_VERSION})` };
  }
  const problem = refineCommitOverrideProblem(doc);
  if (problem !== null) return { state: 'unreadable', doc: null, diagnostic: `${REFINE_COMMIT_OVERRIDE_KEY}: ${problem}` };
  if (JSON.stringify(doc) !== raw) return { state: 'unreadable', doc: null, diagnostic: `${REFINE_COMMIT_OVERRIDE_KEY} is not the encoder's canonical text (a duplicate member, or edited by hand)` };
  return { state: 'ok', doc, diagnostic: null };
}

const lastEndedOf = (doc) => [...doc.runs].reverse().find((r) => r.state !== 'open') ?? null;

/**
 * Whether a commit is held by the refine runs `runsRaw` and the override
 * `overrideRaw` record: null when it is not; otherwise `{state, reason, run,
 * ended_at, diagnostic}`, `state` `held` (the last ended run ended
 * incomplete, with no override for it, or with one while a later run has a
 * pass open) or `unknown` (a record that cannot be read, which holds too).
 * The refine-run record is read only in its encoder's canonical text here: a
 * hand edit or a duplicate member reads unknown, so it never hides a run.
 */
export function refineCommitHold(runsRaw, overrideRaw) {
  const unknown = (diagnostic) => ({ state: 'unknown', reason: 'unreadable', run: null, ended_at: null, diagnostic });
  const runs = decodeRefineRunsStrict(runsRaw);
  if (runs.state === 'unreadable') return unknown(runs.diagnostic);
  const override = decodeRefineCommitOverride(overrideRaw);
  if (override.state === 'unreadable' || override.state === 'later-version') return unknown(override.diagnostic);
  if (runs.state === 'absent') return null;
  // A pass open in the open run (its pending batch included) holds whatever
  // run ended before it: its edits are neither reviewed nor rolled back.
  const open = openRunOf(runs.doc);
  const openPass = open ? openPassOf(open) : null;
  const last = lastEndedOf(runs.doc);
  const doc = override.doc;
  const incomplete = last !== null && last.state === 'incomplete' && (doc === null || doc.run !== last.id || doc.run_ended_at !== last.ended_at)
    ? { run: last.id, ended_at: last.ended_at }
    : null;
  // The open pass is named first; an incomplete run before it, which still
  // holds once the pass is settled, is named with it (`incomplete`).
  if (openPass) return { state: 'held', reason: 'pass-open', run: open.id, ended_at: null, open_pass: openPass.id, incomplete, diagnostic: null };
  if (incomplete !== null) return { state: 'held', reason: 'incomplete', run: incomplete.run, ended_at: incomplete.ended_at, diagnostic: null };
  return null;
}

/**
 * Record the owner's decision to commit after the incomplete run `runId`:
 * it must be the last ended run, and have ended incomplete. The same decision
 * again changes nothing. `noteSha256` is the digest of the owner's note,
 * which the caller records in the workflow's body in the same write.
 */
export function applyRefineCommitOverride(runsRaw, overrideRaw, { runId, now, noteSha256 }) {
  if (!isRefineRunId(runId)) throw new RefineRunError(`${JSON.stringify(runId)} is not a refine-run id`, 'bad-run-id');
  if (!isIso(now)) throw new RefineRunError('now is not an ISO UTC time', 'bad-time');
  const runs = decodeRefineRunsStrict(runsRaw);
  if (runs.state === 'absent') throw new RefineRunError('the refine-run record is absent: there is no incomplete run to decide on; nothing was written', 'no-record');
  if (runs.state !== 'ok') throw new RefineRunError(`the refine-run record cannot be read (${runs.diagnostic}); nothing was written`, 'unreadable');
  const override = decodeRefineCommitOverride(overrideRaw);
  if (override.state === 'unreadable' || override.state === 'later-version') {
    throw new RefineRunError(`the commit override cannot be read (${override.diagnostic}), and is never overwritten; nothing was written`, 'unreadable');
  }
  const last = lastEndedOf(runs.doc);
  if (last === null || last.id !== runId) throw new RefineRunError(`refine run ${runId} is not the last ended run${last ? ` (${last.id} is)` : ''}; nothing was written`, 'not-last');
  if (last.state !== 'incomplete') throw new RefineRunError(`refine run ${runId} ended ${last.state}: only an incomplete run holds a commit; nothing was written`, 'not-incomplete');
  const doc = override.doc;
  if (doc !== null && doc.run === last.id && doc.run_ended_at === last.ended_at) return { raw: overrideRaw, changed: false, override: doc };
  const next = { v: REFINE_COMMIT_OVERRIDE_VERSION, run: last.id, run_ended_at: last.ended_at, decided_at: now, note_sha256: noteSha256 };
  const problem = refineCommitOverrideProblem(next);
  if (problem !== null) throw new RefineRunError(`refusing to write an invalid override (${problem})`, 'invalid');
  return { raw: JSON.stringify(next), changed: true, override: next };
}
