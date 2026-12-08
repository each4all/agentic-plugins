// ADR-0074 Decision 7, item 2 (implementation note of 2026-12-06) — the
// continuation records, read before any writer emits them. This module fixes
// their shapes (ADR-0074 § Left to the implementation, the parts settled here)
// and projects what a reader sees; it writes nothing and is pure.
//
// Eight frontmatter keys on a persona workflow, two of them on a macro:
//
// - `next_step_session` (flat, `new | either`) and `next_step_detail` (JSON)
//   are the next step's companions: written by the write that records
//   `next_step_*` (A2, C1), and deleted with them by every write that
//   replaces or clears the next step, readable or not.
// - `revision` (flat integer, the compare-and-swap field B2 bumps and C1
//   checks), `continue_claim` (the continued-step budget and claim, B2),
//   `critique_rounds_interactive` (B1), `verify_allowances` (V1),
//   `direction_approval` and `compose_within_direction` (D1) are
//   workflow-scoped: no write that does not own one touches it.
//
// The rules a reader keeps (each JSON document is text in a double-quoted
// scalar, decoded here on demand, as lib/refine-runs.mjs does):
// - A document whose JSON does not parse, whose `v` is not 1, or that breaks
//   any rule below reads `unreadable`: never interpreted, never a read error,
//   so an older reader meeting a newer document refuses it rather than
//   misreads it, and a later writer refuses to overwrite it.
// - A flat key is strict: a value out of its form is a read error (the state
//   CLI's parser), as the `next_step_*` enums are.
// - A pairing a writer older than these keys can break, by carrying a key it
//   does not know while it rewrites the keys it does, is a projection
//   (`stale`), never a read error: `next_step_session` without a next step,
//   a detail of another next step, a mark of another approval.
// - A next step's companions are `fresh` only while no write that changes the
//   workflow has followed the one that recorded them: the detail holds the
//   publication digest of that write (the state CLI's publicationDigest: the
//   whole workflow but every continuation record, a snapshot and the fields
//   every write stamps), so such a write by any writer, of any version, makes
//   them `stale`, a same-tuple replacement included.

import { createHash } from 'node:crypto';

export const CONTINUATION_VERSION = 1;

export const NEXT_STEP_SESSION_KEY = 'next_step_session';
export const NEXT_STEP_DETAIL_KEY = 'next_step_detail';
export const REVISION_KEY = 'revision';
export const CONTINUE_CLAIM_KEY = 'continue_claim';
export const CRITIQUE_ROUNDS_INTERACTIVE_KEY = 'critique_rounds_interactive';
export const VERIFY_ALLOWANCES_KEY = 'verify_allowances';
export const DIRECTION_APPROVAL_KEY = 'direction_approval';
export const WITHIN_DIRECTION_KEY = 'compose_within_direction';

/** The next step's companions, deleted with `next_step_*`. */
export const NEXT_STEP_COMPANION_KEYS = Object.freeze([NEXT_STEP_SESSION_KEY, NEXT_STEP_DETAIL_KEY]);
/** Every continuation key of a persona workflow, in key order (the tail). */
export const PERSONA_CONTINUATION_KEYS = Object.freeze([
  NEXT_STEP_SESSION_KEY,
  NEXT_STEP_DETAIL_KEY,
  REVISION_KEY,
  CONTINUE_CLAIM_KEY,
  CRITIQUE_ROUNDS_INTERACTIVE_KEY,
  VERIFY_ALLOWANCES_KEY,
  DIRECTION_APPROVAL_KEY,
  WITHIN_DIRECTION_KEY,
]);
/** The continuation keys of a macro workflow. */
export const MACRO_CONTINUATION_KEYS = Object.freeze([REVISION_KEY, CONTINUE_CLAIM_KEY]);
/** The JSON-document keys among them. */
export const CONTINUATION_DOCUMENT_KEYS = Object.freeze([
  NEXT_STEP_DETAIL_KEY,
  CONTINUE_CLAIM_KEY,
  CRITIQUE_ROUNDS_INTERACTIVE_KEY,
  VERIFY_ALLOWANCES_KEY,
  DIRECTION_APPROVAL_KEY,
  WITHIN_DIRECTION_KEY,
]);

// ADR-0074 Decision 6, item 5: `same` depends on the session that would
// write it and is never persisted.
export const NEXT_STEP_SESSIONS = Object.freeze(['new', 'either']);
export const CLAIM_OUTCOMES = Object.freeze(['done', 'stopped', 'abandoned']);
export const BUDGET_OPENERS = Object.freeze(['default', 'owner']);
export const ALLOWANCE_STATES = Object.freeze(['reserved', 'used']);
export const WITHIN_CONFIDENCES = Object.freeze(['HIGH', 'MEDIUM']);
export const DECISION_SIZES = Object.freeze(['minor', 'standard', 'major']);
const NEXT_STEP_KINDS = new Set(['verb', 'commit', 'owner-decision', 'done', 'verify']);
const VERBS = new Set(['investigate', 'frame', 'decide', 'compose', 'critique', 'refine']);
const CONFIDENCES = new Set(['HIGH', 'MEDIUM', 'LOW']);
const HOSTS = new Set(['claude', 'codex']);

// Bounds. A document past DOCUMENT_MAX_BYTES, or nested deeper than
// DOCUMENT_MAX_DEPTH, reads unreadable.
export const DOCUMENT_MAX_BYTES = 16384;
export const DOCUMENT_MAX_DEPTH = 32;
const TEXT_MAX_BYTES = 4000;
const TARGET_MAX_BYTES = 512;
const DIRECTION_MAX_BYTES = 200;
export const ALLOWANCES_MAX = 50;

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const TREE_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const CLAIM_ID_RE = /^cs-\d{8}T\d{6}Z-[0-9a-f]{8}$/;
const APPROVAL_ID_RE = /^da-\d{8}T\d{6}Z-[0-9a-f]{8}$/;
const ATTEMPT_ID_RE = /^[A-Za-z0-9._:-]{1,160}$/;
const WORKFLOW_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SESSION_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const TRANSITION_RE = /^[a-z0-9][a-z0-9:-]{0,63}$/;
const PROFILE_RE = /^[A-Za-z0-9._:][A-Za-z0-9._:-]{0,63}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
// Text may hold line breaks and tabs, never another control character.
// eslint-disable-next-line no-control-regex
const TEXT_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export class ContinuationRecordError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ContinuationRecordError';
  }
}

const bytes = (s) => Buffer.byteLength(s, 'utf8');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isPositive = (v) => Number.isSafeInteger(v) && v >= 1;
const isAttemptId = (v) => typeof v === 'string' && ATTEMPT_ID_RE.test(v) && !v.includes('..');

/** A real UTC instant: the form, and a calendar that holds it. */
export function isRealInstant(v) {
  if (typeof v !== 'string' || !ISO_RE.test(v)) return false;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return false;
  const iso = new Date(t).toISOString();
  return v.length === 20 ? iso.replace(/\.\d{3}Z$/, 'Z') === v : iso === v;
}

function nonBlankText(v, max) {
  return typeof v === 'string' && v.trim() !== '' && bytes(v) <= max && !TEXT_CONTROL_RE.test(v);
}

// Every member named, none other: the first unknown or missing one.
function membersProblem(obj, at, required, optional = []) {
  const allowed = new Set([...required, ...optional]);
  for (const k of Object.keys(obj)) if (!allowed.has(k)) return `${at}: unknown field ${JSON.stringify(k)}`;
  for (const k of required) if (!Object.hasOwn(obj, k)) return `${at}: missing field ${JSON.stringify(k)}`;
  return null;
}

// --- the flat keys (a read error) --------------------------------------------------

/** `next_step_session`: throws unless it is `new` or `either`. */
export function validateNextStepSession(value) {
  if (!NEXT_STEP_SESSIONS.includes(value)) {
    throw new ContinuationRecordError(
      `${NEXT_STEP_SESSION_KEY} must be one of ${NEXT_STEP_SESSIONS.join(', ')} (got ${JSON.stringify(value)}) (ADR-0074 Decision 6, item 5)`,
    );
  }
}

/** `revision`: throws unless it is a safe integer of zero or more. */
export function validateRevision(value) {
  if (!isCount(value)) {
    throw new ContinuationRecordError(
      `${REVISION_KEY} must be a whole number of zero or more (got ${JSON.stringify(value)}) (ADR-0074 Decision 4, item 3)`,
    );
  }
}

/** The revision a reader works from: the key's value, or 0 when absent. */
export function projectRevision(frontmatter) {
  return Object.hasOwn(frontmatter ?? {}, REVISION_KEY) ? frontmatter[REVISION_KEY] : 0;
}

// --- the documents (unreadable, never a read error) ---------------------------------

function nextStepProblem(next, at) {
  if (!isObject(next)) return `${at} is not an object`;
  const m = membersProblem(next, at, ['kind', 'verb', 'confidence']);
  if (m) return m;
  if (!NEXT_STEP_KINDS.has(next.kind)) return `${at}.kind is not a next-step kind`;
  if (next.kind === 'verb' ? !VERBS.has(next.verb) : next.verb !== null) return `${at}.verb must be a verb exactly when kind is verb, else null`;
  if (!CONFIDENCES.has(next.confidence)) return `${at}.confidence is not HIGH, MEDIUM or LOW`;
  return null;
}

/**
 * The arguments a proposed invocation may carry, by verb (ADR-0074 Decision 5,
 * item 2): `profile` only for a verb that declares profiles, from that list
 * (`verbProfiles`, the persona's declaration; with none given, by form);
 * `decision_size` only for decide, which also needs its `request`; `request`
 * and `target` for any verb. A next step that is not a verb takes none.
 */
export function argumentsProblem(args, next, { verbProfiles = null } = {}) {
  const at = 'args';
  if (!isObject(args)) return `${at} is not an object`;
  if (next.kind !== 'verb') {
    return Object.keys(args).length === 0 ? null : `${at} must be empty for a ${next.kind} next step`;
  }
  const declared = verbProfiles === null ? null : (verbProfiles[next.verb] ?? []);
  const optional = ['request', 'target'];
  if (declared === null || declared.length > 0) optional.push('profile');
  const required = [];
  if (next.verb === 'decide') required.push('decision_size', 'request');
  const m = membersProblem(args, at, required, optional);
  if (m) return m;
  if (Object.hasOwn(args, 'profile')) {
    if (typeof args.profile !== 'string' || !PROFILE_RE.test(args.profile)) return `${at}.profile is not a profile word`;
    if (declared !== null && !declared.includes(args.profile)) return `${at}.profile ${JSON.stringify(args.profile)} is not a profile of ${next.verb} (${declared.join(', ')})`;
  }
  if (Object.hasOwn(args, 'decision_size') && !DECISION_SIZES.includes(args.decision_size)) return `${at}.decision_size is not one of ${DECISION_SIZES.join(', ')}`;
  if (Object.hasOwn(args, 'request') && !nonBlankText(args.request, TEXT_MAX_BYTES)) return `${at}.request is not non-blank text of at most ${TEXT_MAX_BYTES} bytes`;
  if (Object.hasOwn(args, 'target')) {
    const t = args.target;
    if (typeof t !== 'string' || t.trim() === '' || bytes(t) > TARGET_MAX_BYTES || CONTROL_RE.test(t)) return `${at}.target is not a path or id of at most ${TARGET_MAX_BYTES} bytes`;
  }
  return null;
}

function nextStepDetailProblem(doc, ctx) {
  const m = membersProblem(doc, 'detail', ['v', 'published_digest', 'for', 'session', 'recorded_at', 'args', 'rationale']);
  if (m) return m;
  if (typeof doc.published_digest !== 'string' || !DIGEST_RE.test(doc.published_digest)) return 'published_digest is not a sha256 digest';
  const p = nextStepProblem(doc.for, 'for');
  if (p) return p;
  if (doc.session !== null && !NEXT_STEP_SESSIONS.includes(doc.session)) return `session is not ${NEXT_STEP_SESSIONS.join(', ')} or null`;
  if (!isRealInstant(doc.recorded_at)) return 'recorded_at is not a real UTC instant';
  const a = argumentsProblem(doc.args, doc.for, ctx);
  if (a) return a;
  if (doc.for.kind === 'done') {
    if (!nonBlankText(doc.rationale, TEXT_MAX_BYTES)) return `rationale is required for a done next step: non-blank text of at most ${TEXT_MAX_BYTES} bytes`;
  } else if (doc.rationale !== null) return 'rationale is recorded only for a done next step';
  return null;
}

// A C-locale macOS start time (process-identity.mjs, MACOS_LSTART: its day
// space- or zero-padded) naming a moment that exists, and a Linux start time
// in clock ticks, spelled as /proc spells it (no leading zero, which the
// comparer's string equality would tell apart): the identity fields each
// fingerprint kind the process-identity comparer reads must carry.
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MACOS_LSTART_RE = /^([A-Z][a-z]{2}) ([A-Z][a-z]{2}) ( [1-9]|0[1-9]|[12]\d|3[01]) ([01]\d|2[0-3]):([0-5]\d):([0-5]\d) (\d{4})$/;
const LINUX_STARTTIME_RE = /^(0|[1-9]\d{0,19})$/;

// A local date and time as `ps -o lstart` prints it in the C locale, with a
// weekday that date has: a reading no process can have (`Fri Feb 31`) would
// compare as another process while the recorded one still runs (critique of
// 2026-12-06, round 2). The weekday of a calendar date is the same in every
// zone, so the fields are checked as UTC ones.
function isCLocaleStart(text) {
  const m = typeof text === 'string' ? MACOS_LSTART_RE.exec(text) : null;
  if (m === null) return false;
  const weekday = WEEKDAYS.indexOf(m[1]);
  const month = MONTHS.indexOf(m[2]);
  if (weekday < 0 || month < 0) return false;
  const day = Number(m[3]);
  const year = Number(m[7]);
  const at = new Date(Date.UTC(2000, month, day));
  at.setUTCFullYear(year);
  return at.getUTCMonth() === month && at.getUTCDate() === day && at.getUTCDay() === weekday;
}

// The executor's fingerprint, held to the identity fields of its kind
// (process-identity.mjs, fingerprintForPid and fingerprintComparison): a
// fingerprint the comparer cannot use, or one of a kind this reader does not
// know, would read as another process while the recorded one still runs,
// and a recovery could take over a live claim (critique of 2026-12-06,
// C1-F2). Such a record reads unreadable instead. Other members (`clock`,
// `ancestors`) are kept as written. Its size is bounded by the document's
// (DOCUMENT_MAX_BYTES) alone: a macOS fingerprint carries its command line
// twice, and a cap of its own refused what the producer writes.
function fingerprintProblem(fp, at) {
  if (fp === null) return null;
  if (!isObject(fp)) return `${at} is not an object or null`;
  if (fp.clock !== undefined && fp.clock !== null && typeof fp.clock !== 'string') return `${at}.clock is not a string or null`;
  switch (fp.kind) {
    case 'none':
      return null;
    case 'linux_proc_starttime':
      if (typeof fp.starttime !== 'string' || !LINUX_STARTTIME_RE.test(fp.starttime)) return `${at}.starttime is not a Linux start time (clock ticks)`;
      if (typeof fp.command !== 'string') return `${at}.command is not a string`;
      return null;
    case 'macos_lstart_command':
      if (typeof fp.lstart !== 'string' || fp.lstart === '') return `${at}.lstart is not a start time`;
      if (typeof fp.command !== 'string') return `${at}.command is not a string`;
      if (fp.pinned !== undefined && !(isObject(fp.pinned) && isCLocaleStart(fp.pinned.lstart) && typeof fp.pinned.command === 'string')) return `${at}.pinned is not a C-locale start time and command`;
      return null;
    default:
      return `${at}.kind is not a fingerprint kind this reader knows (none, linux_proc_starttime, macos_lstart_command)`;
  }
}

function claimProblem(claim, at) {
  if (!isObject(claim)) return `${at} is not an object or null`;
  const m = membersProblem(claim, at, ['id', 'transition', 'revision', 'claimed_at', 'executor', 'before']);
  if (m) return m;
  if (typeof claim.id !== 'string' || !CLAIM_ID_RE.test(claim.id)) return `${at}.id is not a claim id (cs-<yyyymmddThhmmssZ>-<8 hex>)`;
  if (typeof claim.transition !== 'string' || !TRANSITION_RE.test(claim.transition)) return `${at}.transition is not a transition token`;
  if (!isCount(claim.revision)) return `${at}.revision is not a whole number`;
  if (!isRealInstant(claim.claimed_at)) return `${at}.claimed_at is not a real UTC instant`;
  const e = claim.executor;
  if (!isObject(e)) return `${at}.executor is not an object`;
  const em = membersProblem(e, `${at}.executor`, ['host', 'session', 'pid', 'fingerprint']);
  if (em) return em;
  if (!HOSTS.has(e.host)) return `${at}.executor.host is not claude or codex`;
  if (typeof e.session !== 'string' || !SESSION_RE.test(e.session)) return `${at}.executor.session is not a session id`;
  if (!isPositive(e.pid)) return `${at}.executor.pid is not a process id`;
  const f = fingerprintProblem(e.fingerprint, `${at}.executor.fingerprint`);
  if (f) return f;
  const b = claim.before;
  if (!isObject(b)) return `${at}.before is not an object`;
  const bm = membersProblem(b, `${at}.before`, ['next', 'tree', 'evidence_digest']);
  if (bm) return bm;
  if (b.next !== null) {
    const p = nextStepProblem(b.next, `${at}.before.next`);
    if (p) return p;
  }
  if (b.tree !== null && !(typeof b.tree === 'string' && TREE_RE.test(b.tree))) return `${at}.before.tree is not a tree id or null`;
  if (b.evidence_digest !== null && !(typeof b.evidence_digest === 'string' && DIGEST_RE.test(b.evidence_digest))) return `${at}.before.evidence_digest is not a sha256 digest or null`;
  return null;
}

function continueClaimProblem(doc) {
  const m = membersProblem(doc, 'claim record', ['v', 'budget', 'claim', 'last']);
  if (m) return m;
  const g = doc.budget;
  if (!isObject(g)) return 'budget is not an object';
  const gm = membersProblem(g, 'budget', ['limit', 'used', 'opened_at', 'opened_by']);
  if (gm) return gm;
  if (!isPositive(g.limit)) return 'budget.limit is not a whole number of one or more';
  if (!isCount(g.used)) return 'budget.used is not a whole number';
  if (g.used > g.limit) return `budget.used ${g.used} is past budget.limit ${g.limit}`;
  if (!isRealInstant(g.opened_at)) return 'budget.opened_at is not a real UTC instant';
  if (!BUDGET_OPENERS.includes(g.opened_by)) return `budget.opened_by is not one of ${BUDGET_OPENERS.join(', ')}`;
  if (doc.claim !== null) {
    const c = claimProblem(doc.claim, 'claim');
    if (c) return c;
    if (g.used < 1) return 'a claim is held, but budget.used is 0';
  }
  if (doc.last !== null) {
    const l = doc.last;
    if (!isObject(l)) return 'last is not an object or null';
    const lm = membersProblem(l, 'last', ['id', 'ended_at', 'outcome']);
    if (lm) return lm;
    if (typeof l.id !== 'string' || !CLAIM_ID_RE.test(l.id)) return 'last.id is not a claim id';
    if (!isRealInstant(l.ended_at)) return 'last.ended_at is not a real UTC instant';
    if (!CLAIM_OUTCOMES.includes(l.outcome)) return `last.outcome is not one of ${CLAIM_OUTCOMES.join(', ')}`;
    if (doc.claim !== null && doc.claim.id === l.id) return 'last names the claim that is still held';
  }
  return null;
}

function critiqueRoundsProblem(doc) {
  const m = membersProblem(doc, 'rounds', ['v', 'since', 'limit', 'counted']);
  if (m) return m;
  if (!isRealInstant(doc.since)) return 'since is not a real UTC instant';
  if (!isPositive(doc.limit)) return 'limit is not a whole number of one or more';
  if (!Array.isArray(doc.counted)) return 'counted is not a list';
  if (doc.counted.length > doc.limit) return `counted lists ${doc.counted.length} rounds, past limit ${doc.limit}`;
  const seen = new Set();
  for (const [i, r] of doc.counted.entries()) {
    const at = `counted[${i}]`;
    if (!isObject(r)) return `${at} is not an object`;
    const rm = membersProblem(r, at, ['attempt', 'at']);
    if (rm) return rm;
    if (!isAttemptId(r.attempt)) return `${at}.attempt is not an attempt id`;
    if (seen.has(r.attempt)) return `${at}.attempt ${r.attempt} is counted twice`;
    seen.add(r.attempt);
    if (!isRealInstant(r.at)) return `${at}.at is not a real UTC instant`;
    if (Date.parse(r.at) < Date.parse(doc.since)) return `${at} was counted before since`;
  }
  return null;
}

function allowancesProblem(doc) {
  const m = membersProblem(doc, 'allowances', ['v', 'entries']);
  if (m) return m;
  if (!Array.isArray(doc.entries)) return 'entries is not a list';
  if (doc.entries.length > ALLOWANCES_MAX) return `entries lists more than ${ALLOWANCES_MAX}`;
  const seen = new Set();
  for (const [i, e] of doc.entries.entries()) {
    const at = `entries[${i}]`;
    if (!isObject(e)) return `${at} is not an object`;
    const em = membersProblem(e, at, ['base', 'tree', 'state', 'reserved_at', 'attempt', 'used_at']);
    if (em) return em;
    if (typeof e.base !== 'string' || !TREE_RE.test(e.base)) return `${at}.base is not a commit or tree id`;
    if (typeof e.tree !== 'string' || !TREE_RE.test(e.tree)) return `${at}.tree is not a tree id`;
    const key = `${e.base}:${e.tree}`;
    if (seen.has(key)) return `${at} repeats the change ${key}`;
    seen.add(key);
    if (!ALLOWANCE_STATES.includes(e.state)) return `${at}.state is not one of ${ALLOWANCE_STATES.join(', ')}`;
    if (!isRealInstant(e.reserved_at)) return `${at}.reserved_at is not a real UTC instant`;
    if (e.attempt !== null && !isAttemptId(e.attempt)) return `${at}.attempt is not an attempt id or null`;
    if (e.state === 'used') {
      if (e.attempt === null) return `${at} is used with no attempt`;
      if (!isRealInstant(e.used_at)) return `${at} is used with no real used_at`;
      if (Date.parse(e.used_at) < Date.parse(e.reserved_at)) return `${at} was used before it was reserved`;
    } else if (e.used_at !== null) return `${at} is reserved but has used_at`;
  }
  return null;
}

function directionApprovalProblem(doc) {
  const m = membersProblem(doc, 'approval', ['v', 'id', 'approved_at', 'decide', 'shown_digest', 'direction']);
  if (m) return m;
  if (typeof doc.id !== 'string' || !APPROVAL_ID_RE.test(doc.id)) return 'id is not an approval id (da-<yyyymmddThhmmssZ>-<8 hex>)';
  if (!isRealInstant(doc.approved_at)) return 'approved_at is not a real UTC instant';
  const d = doc.decide;
  if (!isObject(d)) return 'decide is not an object';
  const dm = membersProblem(d, 'decide', ['workflow_id', 'run_id', 'note_digest']);
  if (dm) return dm;
  if (typeof d.workflow_id !== 'string' || !WORKFLOW_ID_RE.test(d.workflow_id) || d.workflow_id.includes('..')) return 'decide.workflow_id is not a workflow id';
  if (d.run_id !== null && !isAttemptId(d.run_id)) return 'decide.run_id is not a run id or null';
  if (typeof d.note_digest !== 'string' || !DIGEST_RE.test(d.note_digest)) return 'decide.note_digest is not a sha256 digest';
  if (typeof doc.shown_digest !== 'string' || !DIGEST_RE.test(doc.shown_digest)) return 'shown_digest is not a sha256 digest';
  if (!nonBlankText(doc.direction, DIRECTION_MAX_BYTES) || /[\r\n]/.test(doc.direction)) return `direction is not one non-blank line of at most ${DIRECTION_MAX_BYTES} bytes`;
  return null;
}

function withinDirectionProblem(doc) {
  const m = membersProblem(doc, 'mark', ['v', 'recorded_at', 'confidence', 'approval_id', 'plan_digest', 'plan_verify_attempt']);
  if (m) return m;
  if (!isRealInstant(doc.recorded_at)) return 'recorded_at is not a real UTC instant';
  if (!WITHIN_CONFIDENCES.includes(doc.confidence)) return `confidence is not one of ${WITHIN_CONFIDENCES.join(', ')}`;
  if (typeof doc.approval_id !== 'string' || !APPROVAL_ID_RE.test(doc.approval_id)) return 'approval_id is not an approval id';
  if (typeof doc.plan_digest !== 'string' || !DIGEST_RE.test(doc.plan_digest)) return 'plan_digest is not a sha256 digest';
  if (doc.plan_verify_attempt !== null && !isAttemptId(doc.plan_verify_attempt)) return 'plan_verify_attempt is not an attempt id or null';
  return null;
}

const PROBLEMS = Object.freeze({
  [NEXT_STEP_DETAIL_KEY]: nextStepDetailProblem,
  [CONTINUE_CLAIM_KEY]: continueClaimProblem,
  [CRITIQUE_ROUNDS_INTERACTIVE_KEY]: critiqueRoundsProblem,
  [VERIFY_ALLOWANCES_KEY]: allowancesProblem,
  [DIRECTION_APPROVAL_KEY]: directionApprovalProblem,
  [WITHIN_DIRECTION_KEY]: withinDirectionProblem,
});

/** Why a decoded document of `key` is not one this version reads, or null. */
export function documentProblem(key, doc, ctx = {}) {
  const check = Object.hasOwn(PROBLEMS, key) ? PROBLEMS[key] : undefined;
  if (check === undefined) throw new ContinuationRecordError(`${key} is not a continuation document`);
  if (!isObject(doc)) return 'it is not a JSON object';
  if (doc.v !== CONTINUATION_VERSION) {
    return Number.isSafeInteger(doc.v) && doc.v > CONTINUATION_VERSION
      ? `its version ${doc.v} is newer than this reader's ${CONTINUATION_VERSION}`
      : `its version is not ${CONTINUATION_VERSION}`;
  }
  return check(doc, ctx);
}

// Whether a decoded value nests objects and lists deeper than `max`, walked
// without recursion: a member a validator keeps as written (a fingerprint's
// `ancestors`) is never walked by it, and a reader that formats the document
// (`state.mjs read`) would overflow its stack on it (critique of 2026-12-06,
// C2-F4).
function nestedDeeperThan(value, max) {
  const stack = [[value, 0]];
  while (stack.length > 0) {
    const [v, depth] = stack.pop();
    if (v === null || typeof v !== 'object') continue;
    if (depth + 1 > max) return true;
    for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push([child, depth + 1]);
  }
  return false;
}

/**
 * Decode one document's scalar. Never throws: `absent`, `ok` with the
 * document, or `unreadable` with why (malformed, too large, or newer).
 */
export function decodeDocument(key, raw, ctx = {}) {
  if (raw === undefined || raw === null) return { state: 'absent', doc: null, diagnostic: null };
  if (typeof raw !== 'string') return { state: 'unreadable', doc: null, diagnostic: `${key} is not a JSON document in a string scalar` };
  if (bytes(raw) > DOCUMENT_MAX_BYTES) return { state: 'unreadable', doc: null, diagnostic: `${key} is larger than ${DOCUMENT_MAX_BYTES} bytes` };
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    return { state: 'unreadable', doc: null, diagnostic: `${key} is not JSON (${err.message})` };
  }
  if (nestedDeeperThan(doc, DOCUMENT_MAX_DEPTH)) return { state: 'unreadable', doc: null, diagnostic: `${key} is nested deeper than ${DOCUMENT_MAX_DEPTH} levels` };
  // A document nested deeper than a validator can walk throws: it is a
  // document this version does not read, never a read error.
  let problem;
  try {
    problem = documentProblem(key, doc, ctx);
  } catch (err) {
    if (err instanceof ContinuationRecordError) throw err;
    problem = 'it cannot be checked (nested too deeply)';
  }
  if (problem !== null) return { state: 'unreadable', doc: null, diagnostic: `${key}: ${problem}` };
  return { state: 'ok', doc, diagnostic: null };
}

/** Encode a document for a writer, refusing one this version cannot read back. */
export function encodeDocument(key, doc, ctx = {}) {
  let problem = isObject(doc) ? documentProblem(key, doc, ctx) : 'it is not a JSON object';
  if (problem === null && nestedDeeperThan(doc, DOCUMENT_MAX_DEPTH)) problem = `it is nested deeper than ${DOCUMENT_MAX_DEPTH} levels`;
  if (problem !== null) throw new ContinuationRecordError(`${key}: refusing to write an invalid record (${problem})`);
  const text = JSON.stringify(doc);
  if (bytes(text) > DOCUMENT_MAX_BYTES) throw new ContinuationRecordError(`${key}: refusing to write a record larger than ${DOCUMENT_MAX_BYTES} bytes`);
  return text;
}

// --- the projections --------------------------------------------------------------

/** The current next step as the detail's `for` spells it, or null. */
export function currentNextStep(frontmatter) {
  const fm = frontmatter ?? {};
  if (!Object.hasOwn(fm, 'next_step_kind')) return null;
  return {
    kind: fm.next_step_kind,
    verb: fm.next_step_kind === 'verb' ? (fm.next_step_verb ?? null) : null,
    confidence: fm.next_step_confidence ?? null,
  };
}

const sameNextStep = (a, b) => a !== null && b !== null && a.kind === b.kind && a.verb === b.verb && a.confidence === b.confidence;

/**
 * The next step's companions as a reader sees them. `digest` is the
 * workflow's publication digest now (the state CLI's publicationDigest).
 * - detail: `absent`, `unreadable`, `stale` (another next step, or a write
 *   has followed the one that recorded it) or `fresh`;
 * - session: `absent`, `stale` (no fresh detail recording the same value, or
 *   no next step) or `fresh` with its value.
 */
export function projectNextStep(frontmatter, { digest, verbProfiles = null } = {}) {
  const fm = frontmatter ?? {};
  const decoded = decodeDocument(NEXT_STEP_DETAIL_KEY, fm[NEXT_STEP_DETAIL_KEY], { verbProfiles });
  const current = currentNextStep(fm);
  let detail;
  if (decoded.state !== 'ok') {
    detail = { state: decoded.state, doc: null, diagnostic: decoded.diagnostic };
  } else if (!sameNextStep(decoded.doc.for, current)) {
    detail = { state: 'stale', doc: decoded.doc, diagnostic: 'it describes another next step' };
  } else if (typeof digest !== 'string' || decoded.doc.published_digest !== digest) {
    detail = { state: 'stale', doc: decoded.doc, diagnostic: 'a write has followed the one that recorded it' };
  } else {
    detail = { state: 'fresh', doc: decoded.doc, diagnostic: null };
  }
  let session;
  if (!Object.hasOwn(fm, NEXT_STEP_SESSION_KEY)) {
    session = { state: 'absent', value: null };
  } else if (detail.state === 'fresh' && detail.doc.session === fm[NEXT_STEP_SESSION_KEY]) {
    session = { state: 'fresh', value: fm[NEXT_STEP_SESSION_KEY] };
  } else {
    session = { state: 'stale', value: null };
  }
  return { detail, session };
}

/**
 * The close reason a no-change close carries to `done --no-commit` (ADR-0074
 * Decision 5, item 3): the rationale of a readable detail of the current
 * `done` next step, fresh or not (an archive moves the file, and an archive's
 * own write follows the one that recorded it), or null.
 */
export function closeReason(frontmatter, { verbProfiles = null } = {}) {
  const fm = frontmatter ?? {};
  const decoded = decodeDocument(NEXT_STEP_DETAIL_KEY, fm[NEXT_STEP_DETAIL_KEY], { verbProfiles });
  if (decoded.state !== 'ok' || decoded.doc.for.kind !== 'done') return null;
  return sameNextStep(decoded.doc.for, currentNextStep(fm)) ? decoded.doc.rationale : null;
}

/**
 * The direction approval and the within-direction mark (ADR-0074 Decision 3,
 * item 2): the approval `absent`, `unreadable` or `current`; the mark
 * `absent`, `unreadable`, `stale` (no readable approval, or another one) or
 * `current`. Whether a plan-verify attempt made after the approval reads
 * passed or concerns is continue-check's to judge from the review record.
 */
export function projectDirection(frontmatter) {
  const fm = frontmatter ?? {};
  const a = decodeDocument(DIRECTION_APPROVAL_KEY, fm[DIRECTION_APPROVAL_KEY]);
  const approval = a.state === 'ok' ? { state: 'current', doc: a.doc, diagnostic: null } : { state: a.state, doc: null, diagnostic: a.diagnostic };
  const w = decodeDocument(WITHIN_DIRECTION_KEY, fm[WITHIN_DIRECTION_KEY]);
  let within;
  if (w.state !== 'ok') within = { state: w.state, doc: null, diagnostic: w.diagnostic };
  else if (approval.state !== 'current') within = { state: 'stale', doc: w.doc, diagnostic: 'no readable direction approval' };
  else if (w.doc.approval_id !== approval.doc.id) within = { state: 'stale', doc: w.doc, diagnostic: 'it was judged against another approval' };
  else within = { state: 'current', doc: w.doc, diagnostic: null };
  return { approval, within };
}

/** One workflow-scoped document as a reader sees it: `absent`, `current` or `unreadable`. */
export function projectDocument(frontmatter, key) {
  const d = decodeDocument(key, (frontmatter ?? {})[key]);
  return { state: d.state === 'ok' ? 'current' : d.state, doc: d.doc, diagnostic: d.diagnostic };
}

/** Every continuation record of a persona workflow, for `state.mjs read`. */
export function projectContinuation(frontmatter, { digest, verbProfiles = null } = {}) {
  const next = projectNextStep(frontmatter, { digest, verbProfiles });
  const direction = projectDirection(frontmatter);
  return {
    revision: projectRevision(frontmatter),
    next_step_session: next.session,
    next_step_detail: next.detail,
    continue_claim: projectDocument(frontmatter, CONTINUE_CLAIM_KEY),
    critique_rounds_interactive: projectDocument(frontmatter, CRITIQUE_ROUNDS_INTERACTIVE_KEY),
    verify_allowances: projectDocument(frontmatter, VERIFY_ALLOWANCES_KEY),
    direction_approval: direction.approval,
    compose_within_direction: direction.within,
  };
}

/** Every continuation record of a macro workflow. */
export function projectMacroContinuation(frontmatter) {
  return {
    revision: projectRevision(frontmatter),
    continue_claim: projectDocument(frontmatter, CONTINUE_CLAIM_KEY),
  };
}

// --- the interactive critique count (ADR-0074 Decision 4, item 1; B1) ----------
//
// `critique_rounds_interactive` counts the critiques a workflow settles while
// continuation is on (the level is the writer's to resolve, before its lock):
// each critique-phase review attempt that closes with a counting outcome, once,
// by its id. `since` is when the first round was counted, and stays as it is
// when continuation is turned off and on again; `limit` is the cap, which an
// owner's grant raises. A record this version cannot read is never replaced
// and reads as a stop (interactiveCapState). Pure: the caller writes the
// returned scalar in its own locked write.

export const INTERACTIVE_CRITIQUE_CAP_DEFAULT = 3;
/**
 * The highest interactive critique limit a grant may set: that many counted
 * entries, each with an attempt id of the longest form (160 bytes) and its
 * time, fit the record's size cap (DOCUMENT_MAX_BYTES) with room to spare
 * (C1-F4: 100 did not).
 */
export const INTERACTIVE_CRITIQUE_LIMIT_MAX = 64;
/** The review outcomes a counted round settles with (Decision 4, item 1). */
export const COUNTING_OUTCOMES = Object.freeze(['passed', 'concerns', 'conflict']);

/**
 * Count one critique attempt: `{ state, raw, rounds, limit, diagnostic }`.
 * `state` is `counted` (`raw` the new scalar), `replay` (the attempt is
 * counted already), `past-cap` (the record is full: nothing is counted until
 * a grant raises the limit) or `unreadable` (the record is kept as it is).
 * `at` is the settle's time; one earlier than `since` (a clock that went back)
 * is counted at `since`.
 */
export function countInteractiveRound(raw, { attempt, at, limit = INTERACTIVE_CRITIQUE_CAP_DEFAULT } = {}) {
  if (!isAttemptId(attempt)) throw new ContinuationRecordError(`${CRITIQUE_ROUNDS_INTERACTIVE_KEY}: ${JSON.stringify(attempt)} is not an attempt id`);
  if (!isRealInstant(at)) throw new ContinuationRecordError(`${CRITIQUE_ROUNDS_INTERACTIVE_KEY}: ${JSON.stringify(at)} is not a real UTC instant`);
  const decoded = decodeDocument(CRITIQUE_ROUNDS_INTERACTIVE_KEY, raw);
  if (decoded.state === 'unreadable') return { state: 'unreadable', raw, rounds: null, limit: null, diagnostic: decoded.diagnostic };
  const doc = decoded.doc ?? { v: CONTINUATION_VERSION, since: at, limit, counted: [] };
  const rounds = doc.counted.length;
  if (doc.counted.some((r) => r.attempt === attempt)) return { state: 'replay', raw, rounds, limit: doc.limit, diagnostic: null };
  if (rounds >= doc.limit) return { state: 'past-cap', raw, rounds, limit: doc.limit, diagnostic: null };
  const when = Date.parse(at) < Date.parse(doc.since) ? doc.since : at;
  const next = { ...doc, counted: [...doc.counted, { attempt, at: when }] };
  return { state: 'counted', raw: encodeDocument(CRITIQUE_ROUNDS_INTERACTIVE_KEY, next), rounds: rounds + 1, limit: doc.limit, diagnostic: null };
}

/**
 * Where a workflow stands against its interactive critique cap:
 * `{ state, rounds, limit, at_cap, counted, since, diagnostic }`. `absent`
 * has counted nothing (the default limit); `current` is the record's; an
 * `unreadable` record is a stop (`at_cap` true, no count), never a pass.
 */
export function interactiveCapState(frontmatter) {
  const d = decodeDocument(CRITIQUE_ROUNDS_INTERACTIVE_KEY, (frontmatter ?? {})[CRITIQUE_ROUNDS_INTERACTIVE_KEY]);
  if (d.state === 'unreadable') return { state: 'unreadable', rounds: null, limit: null, at_cap: true, counted: [], since: null, diagnostic: d.diagnostic };
  if (d.state === 'absent') return { state: 'absent', rounds: 0, limit: INTERACTIVE_CRITIQUE_CAP_DEFAULT, at_cap: false, counted: [], since: null, diagnostic: null };
  const rounds = d.doc.counted.length;
  return { state: 'current', rounds, limit: d.doc.limit, at_cap: rounds >= d.doc.limit, counted: d.doc.counted.map((r) => r.attempt), since: d.doc.since, diagnostic: null };
}

/**
 * The owner's grant of `grant` further rounds on a readable record: the limit
 * becomes the rounds counted plus the grant, never lower than it was. Returns
 * the new scalar; throws on a record that is absent or cannot be read.
 */
export function grantInteractiveRounds(raw, grant) {
  if (!isPositive(grant)) throw new ContinuationRecordError(`the critique rounds a grant adds are a whole number of one or more (got ${JSON.stringify(grant)})`);
  const d = decodeDocument(CRITIQUE_ROUNDS_INTERACTIVE_KEY, raw);
  if (d.state !== 'ok') throw new ContinuationRecordError(`${CRITIQUE_ROUNDS_INTERACTIVE_KEY}: no readable count to grant rounds on (${d.diagnostic ?? d.state})`);
  const limit = Math.max(d.doc.limit, d.doc.counted.length + grant);
  // Every counted attempt id is kept in the record, under the document size
  // cap: a limit past INTERACTIVE_CRITIQUE_LIMIT_MAX would fail a later
  // count's write.
  if (limit > INTERACTIVE_CRITIQUE_LIMIT_MAX) {
    throw new ContinuationRecordError(`${CRITIQUE_ROUNDS_INTERACTIVE_KEY}: a grant past ${INTERACTIVE_CRITIQUE_LIMIT_MAX} interactive critique rounds is refused (the limit would be ${limit})`);
  }
  return encodeDocument(CRITIQUE_ROUNDS_INTERACTIVE_KEY, { ...d.doc, limit });
}

/** sha256 hex of a text, the digest form every record uses. */
export const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');
