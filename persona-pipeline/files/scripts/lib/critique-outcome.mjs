// ADR-0072 groundwork — the structured outcome of a subtask's latest critique
// under an autopilot run, the evidence ADR-0072 Decisions 1 and 2 read from
// durable state rather than a worker's prose.
//
// One frontmatter key, `critique_outcome`: the JSON text of one document in a
// double-quoted scalar, as `review_attempts` is. It stays text in the parsed
// frontmatter and is decoded here on demand, so a document this reader cannot
// use never makes the workflow unreadable, and an older release (which does
// not know the key) carries it through its forward-compat carrier byte for
// byte and never updates it.
//
// The document (v 1):
//
//   run              the critique run identity it records (state.mjs
//                    critiqueRunIdentity); a later critique run makes it stale
//   attempt          the autopilot run and step that wrote it ({run_id, step?})
//   round, limit     the critique cap's count after this run, and the cap
//   status           recorded   the findings were recorded from their source
//                    peer-failed  the critique's launched peer attempt failed
//                    unreviewed   the critique's attempt launched no run for a
//                                 reason other than local-only (an unavailable
//                                 peer, a privacy gate, a skip): no review it
//                                 can vouch for (critiqueAttemptVouches)
//                    unrecorded   no source this release can vouch for (no
//                                 findings file, a ledger open, replaced or
//                                 unreadable, a settled attempt not found)
//                    oversize     the ledger's findings would exceed the cap
//   source           findings (the file the runbook wrote, a code
//                    deliverable) | ledger (the review ledger, a document) |
//                    null
//   review_attempt   the closed review attempt this finalize settled
//   settled_run_id   its run id, or null when no run launched
//   findings_digest  the sha256 of the findings file (source findings)
//   open_critical, open_major   the findings left open, null unless recorded
//   deferred         [{id, severity, limit, deferred_at_cap, deferred_round,
//                    ledger?}]: `deferred_at_cap` when it was deferred by a
//                    critique at its cap, `ledger` the review ledger id of a
//                    finding the ledger deferred (a ledger's ids repeat after
//                    a reset, so a carried deferral matches on both)
//   ledger           {id, generation} for source ledger
//   protected        [{id, flags}]: the findings a findings file flagged
//                    `conflict`, `veto` or `recurring`, or listed open as a
//                    CRITICAL (`critical`, C3-F1), or that a recorded
//                    findings file listed open as a CRITICAL or MAJOR (`open`
//                    in its own run, `was-open` from the next run on, C4-F2)
//                    (`flags`, sorted), in this or an earlier critique run, a
//                    run that reviewed nothing included (C2-F1), carried
//                    forward as `deferred` is;
//                    absent when there is none. A later
//                    findings file must list each of them, whatever its
//                    severity, never deferred, and one still open is
//                    protected whether or not it is flagged again: the cap
//                    tells it without a ledger (ADR-0072 Decision 2, item 2;
//                    C2-F1); an `open` mark alone protects nothing, and a
//                    `was-open` finding listed open again or deferred
//                    recurred (C4-F2). A document's ledger keeps its own.
//   pending          {id, after}: the no-run attempt a finalize's preflight
//                    registered (state.mjs critique-outcome-check) and the
//                    review attempt listed last then (null when none was),
//                    absent otherwise: the record it replaced stops vouching
//                    from that check on; a finish binds a no-run attempt only
//                    when it is this one (or the attempt the record already
//                    names), and a launched one only when it is listed after
//                    `after` (registered since)
//   since            {after, truncated, orphans, gaps} the review attempt
//                    listed last when this critique run began (`after` null
//                    when none was), which the critique run's own attempts
//                    follow; the count of attempts compaction had dropped
//                    then (one dropped since leaves the run's attempts
//                    unknown); the critique review results with no attempt
//                    then (`orphans`, their run ids, sorted), and the coverage
//                    gaps the attempts document showed then (`gaps`); null
//                    when that is
//                    not known (the run began with no record of it, under an
//                    older release or interactively), which binds no attempt
//   tree             {head, worktree_tree} of what the critique reviewed, or
//                    null when nothing records it
//   recorded_at
//
// A reader takes it as current only when it decodes at this version, its
// `run` is the workflow's critique run identity now, the workflow's verb is
// critique, its status is `recorded`, its review attempt is still the critique
// attempt listed last (a retry registered since, open, failed or superseded,
// makes it stale) and a review that vouches (critiqueAttemptVouches), and, for a ledger source, the ledger's last generation is
// still the closed one it names (currentCritiqueOutcome). Anything else is
// unknown, and a reader fails closed on unknown. The scalar is the encoder's
// canonical text: one edited by hand (a duplicate member, other spacing)
// reads unreadable. `tree: null` is a
// current record that names no tree: a reader that needs the reviewed tree
// (ADR-0072 Decision 1's commit check) fails closed on it too.
//
// The pure functions take and return plain values; nothing here writes.

import { createHash } from 'node:crypto';

import { REVIEW_ATTEMPTS_KEY, decodeReviewAttempts, isReviewType, projectReviewOutcomes } from './review-attempts.mjs';
import { BLOCKING_SEVERITIES, DEFERRAL_ROUND, recurredFindings } from './review-scope.mjs';

export const CRITIQUE_OUTCOME_KEY = 'critique_outcome';
export const CRITIQUE_OUTCOME_VERSION = 1;
// The encoded document's ceiling. Nothing is truncated to fit: a findings file
// whose record would exceed it is refused before the finalize's first write,
// and a ledger whose would is recorded `oversize` (no findings, unknown).
export const CRITIQUE_OUTCOME_MAX_BYTES = 16384;
// The findings file's ceiling, read before it is parsed.
export const CRITIQUE_FINDINGS_MAX_BYTES = 65536;
export const CRITIQUE_FINDINGS_FILE = 'critique-findings.json';

export const OUTCOME_STATUSES = Object.freeze(['recorded', 'peer-failed', 'unreviewed', 'unrecorded', 'oversize']);
export const OUTCOME_SOURCES = Object.freeze(['findings', 'ledger']);
export const FINDING_SEVERITIES = Object.freeze(['CRITICAL', 'MAJOR', 'MINOR', 'SUGGESTION']);
export const FINDING_STATES = Object.freeze(['open', 'deferred', 'resolved']);

const DOC_KEYS = new Set([
  'v', 'run', 'attempt', 'round', 'limit', 'status', 'source', 'review_attempt', 'settled_run_id',
  'findings_digest', 'open_critical', 'open_major', 'deferred', 'ledger', 'tree', 'since', 'pending', 'protected', 'recorded_at',
]);
// The protected findings a record carries at most.
const PROTECTED_MAX = 128;
const DEFERRED_KEYS = new Set(['id', 'severity', 'limit', 'deferred_at_cap', 'deferred_round', 'ledger']);
const FINDING_KEYS = new Set(['id', 'severity', 'state', 'limit', 'conflict', 'veto', 'recurring']);
const ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;
const RUN_ID_RE = /^[A-Za-z0-9._:-]{1,160}$/;
const AUTOPILOT_RE = /^autopilot-\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const STEP_RE = /^[1-9][0-9]{0,8}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const HASH_RE = /^[0-9a-f]{7,64}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const LEDGER_ID_RE = /^[0-9a-f]{16,64}$/;
// A known limit: one line, 2000 characters at most (the review ledger's
// defer reasons included: one longer is never shortened, and the ledger's
// outcome reads unrecorded instead).
const LIMIT_MAX = 2000;

export class CritiqueOutcomeError extends Error {}

// The findings a critique at its cap may never defer (ADR-0072 Decision 2,
// item 2): one a peer contested, one a persona veto gate raised, or a
// recurring one, sorted. A CRITICAL is never deferred either, and counts on
// its own.
const PROTECTED_FLAGS = Object.freeze(['conflict', 'recurring', 'veto']);
// The marks a record's `protected` entry carries, sorted: the flags above,
// and `critical` for a finding a findings file listed open as a CRITICAL
// (C3-F1). A fresh critique may simply not find a prior CRITICAL again; the
// mark makes every later findings file account for it, open or resolved.
//
// C4-F2 — two more marks give a code deliverable the durable history the
// review ledger keeps for a document: `open`, a CRITICAL or MAJOR this
// critique run's recorded findings file listed open, and `was-open`, one an
// earlier critique run's did (an `open` mark turns into `was-open` when the
// next critique run begins, or when a record of another run is carried). They
// protect nothing on their own; a `was-open` finding a later file lists open
// again, or defers, came back after the refine between the two runs, and so
// recurred: it is marked `recurring` from then on and never deferred, whether
// or not the agent flags it.
const PROTECTED_MARKS = Object.freeze(['conflict', 'critical', 'open', 'recurring', 'veto', 'was-open']);
// The marks that keep an open finding protected at the cap.
const GUARD_MARKS = Object.freeze(['conflict', 'critical', 'recurring', 'veto', 'was-open']);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = (v) => Number.isInteger(v) && v >= 0;
const safeId = (v, re = ID_RE) => typeof v === 'string' && re.test(v) && !v.includes('..');
const str = (v, re) => typeof v === 'string' && re.test(v);
const limitText = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= LIMIT_MAX && !/[\x00-\x1f\x7f]/.test(v);

/** Why `doc` is not a valid document of this version, or null. */
export function critiqueOutcomeProblem(doc) {
  if (!isObject(doc)) return 'not an object';
  if (doc.v !== CRITIQUE_OUTCOME_VERSION) return `v is not ${CRITIQUE_OUTCOME_VERSION}`;
  for (const k of Object.keys(doc)) if (!DOC_KEYS.has(k)) return `unknown field ${JSON.stringify(k)}`;
  if (!count(doc.run)) return 'run is not a critique run identity';
  if (doc.attempt !== null) {
    if (!isObject(doc.attempt) || !str(doc.attempt.run_id, AUTOPILOT_RE)) return 'attempt names no autopilot run';
    for (const k of Object.keys(doc.attempt)) if (k !== 'run_id' && k !== 'step') return `attempt: unknown field ${JSON.stringify(k)}`;
    if (doc.attempt.step !== undefined && !(Number.isInteger(doc.attempt.step) && STEP_RE.test(String(doc.attempt.step)))) return 'attempt.step is not a step';
  }
  if (!count(doc.round) || !(Number.isInteger(doc.limit) && doc.limit >= 1)) return 'round or limit is not a count';
  if (!OUTCOME_STATUSES.includes(doc.status)) return `status is not one of ${OUTCOME_STATUSES.join(', ')}`;
  if (doc.source !== null && !OUTCOME_SOURCES.includes(doc.source)) return 'source is not findings, ledger or null';
  if ((doc.status === 'recorded') !== (doc.source !== null)) return 'source goes with status recorded only';
  if (doc.review_attempt !== null && !safeId(doc.review_attempt, RUN_ID_RE)) return 'review_attempt is not an attempt id';
  if (doc.settled_run_id !== null && !safeId(doc.settled_run_id, RUN_ID_RE)) return 'settled_run_id is not a run id';
  if (doc.status === 'recorded' && doc.review_attempt === null) return 'a recorded outcome names its review attempt';
  if (doc.findings_digest !== null && !(typeof doc.findings_digest === 'string' && DIGEST_RE.test(doc.findings_digest))) return 'findings_digest is not a sha256';
  if ((doc.source === 'findings') !== (doc.findings_digest !== null)) return 'findings_digest goes with source findings only';
  const recorded = doc.status === 'recorded';
  for (const k of ['open_critical', 'open_major']) {
    if (recorded ? !count(doc[k]) : doc[k] !== null) return `${k} is ${recorded ? 'not a count' : 'set on an outcome not recorded'}`;
  }
  if (!Array.isArray(doc.deferred)) return 'deferred is not a list';
  const ids = new Set();
  for (const [i, d] of doc.deferred.entries()) {
    const at = `deferred[${i}]`;
    if (!isObject(d)) return `${at} is not an object`;
    for (const k of Object.keys(d)) if (!DEFERRED_KEYS.has(k)) return `${at}: unknown field ${JSON.stringify(k)}`;
    if (!safeId(d.id)) return `${at}.id is not a finding id`;
    if (ids.has(d.id)) return `${at}.id ${d.id} is listed twice`;
    ids.add(d.id);
    if (d.severity !== 'MAJOR') return `${at}.severity is not MAJOR (only a MAJOR is deferred)`;
    if (!limitText(d.limit)) return `${at}.limit is not a one-line known limit`;
    if (typeof d.deferred_at_cap !== 'boolean') return `${at}.deferred_at_cap is not true or false`;
    if (d.deferred_round !== null && !count(d.deferred_round)) return `${at}.deferred_round is not a round`;
    if (d.ledger !== undefined && !str(d.ledger, LEDGER_ID_RE)) return `${at}.ledger is not a review ledger id`;
  }
  if (doc.protected !== undefined) {
    if (!Array.isArray(doc.protected) || doc.protected.length === 0 || doc.protected.length > PROTECTED_MAX) return `protected is not a list of 1 to ${PROTECTED_MAX} findings`;
    const seen = new Set();
    for (const [i, p] of doc.protected.entries()) {
      const at = `protected[${i}]`;
      if (!isObject(p) || Object.keys(p).some((k) => k !== 'id' && k !== 'flags')) return `${at} is not {id, flags}`;
      if (!safeId(p.id)) return `${at}.id is not a finding id`;
      if (seen.has(p.id)) return `${at}.id ${p.id} is listed twice`;
      seen.add(p.id);
      if (!Array.isArray(p.flags) || p.flags.length === 0 || !p.flags.every((f, j, all) => PROTECTED_MARKS.includes(f) && (j === 0 || all[j - 1] < f))) {
        return `${at}.flags is not a sorted list of ${PROTECTED_MARKS.join(', ')}`;
      }
    }
  }
  if (doc.ledger !== undefined) {
    if (doc.source !== 'ledger') return 'ledger goes with source ledger only';
    if (!isObject(doc.ledger) || !str(doc.ledger.id, LEDGER_ID_RE) || !(Number.isInteger(doc.ledger.generation) && doc.ledger.generation >= 1)) return 'ledger is not {id, generation}';
    for (const k of Object.keys(doc.ledger)) if (k !== 'id' && k !== 'generation') return `ledger: unknown field ${JSON.stringify(k)}`;
  } else if (doc.source === 'ledger') {
    return 'source ledger names no ledger';
  }
  if (doc.tree !== null) {
    if (!isObject(doc.tree)) return 'tree is not an object or null';
    for (const k of Object.keys(doc.tree)) if (k !== 'head' && k !== 'worktree_tree') return `tree: unknown field ${JSON.stringify(k)}`;
    if (!(doc.tree.head === null || (typeof doc.tree.head === 'string' && HASH_RE.test(doc.tree.head)))) return 'tree.head is not a commit or null';
    if (!(typeof doc.tree.worktree_tree === 'string' && HASH_RE.test(doc.tree.worktree_tree))) return 'tree.worktree_tree is not a tree';
  }
  if (doc.since !== null) {
    if (!isObject(doc.since) || Object.keys(doc.since).some((k) => !['after', 'truncated', 'orphans', 'gaps'].includes(k))) return 'since is not {after, truncated, orphans, gaps} or null';
    if (!(doc.since.after === null || safeId(doc.since.after, RUN_ID_RE))) return 'since.after is not an attempt id or null';
    if (!count(doc.since.truncated)) return 'since.truncated is not a count';
    if (!Array.isArray(doc.since.orphans) || doc.since.orphans.length > 64 || !doc.since.orphans.every((id, i, all) => safeId(id, RUN_ID_RE) && (i === 0 || all[i - 1] < id))) return 'since.orphans is not a sorted list of run ids';
    if (!Array.isArray(doc.since.gaps) || !doc.since.gaps.every((g) => typeof g === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(g))) return 'since.gaps is not a list of tokens';
  }
  if (doc.status === 'recorded' && doc.since === null) return 'a recorded outcome names where its critique run began';
  if (doc.pending !== undefined) {
    if (!isObject(doc.pending) || Object.keys(doc.pending).some((k) => k !== 'id' && k !== 'after')
      || !safeId(doc.pending.id, RUN_ID_RE) || !(doc.pending.after === null || safeId(doc.pending.after, RUN_ID_RE))) return 'pending is not {id, after}';
    if (doc.status === 'recorded') return 'a recorded outcome names no pending attempt';
  }
  if (!str(doc.recorded_at, ISO_RE)) return 'recorded_at is not an ISO UTC time';
  return null;
}

/**
 * Decode the scalar as the frontmatter holds it. Never throws.
 *
 * @returns {{state: 'absent'|'ok'|'later-version'|'unreadable', doc: object|null, diagnostic: string|null}}
 */
export function decodeCritiqueOutcome(raw) {
  if (raw === undefined) return { state: 'absent', doc: null, diagnostic: null };
  if (typeof raw !== 'string') return { state: 'unreadable', doc: null, diagnostic: `${CRITIQUE_OUTCOME_KEY} is not a JSON document in a string scalar` };
  if (Buffer.byteLength(raw, 'utf8') > CRITIQUE_OUTCOME_MAX_BYTES) {
    return { state: 'unreadable', doc: null, diagnostic: `${CRITIQUE_OUTCOME_KEY} is over ${CRITIQUE_OUTCOME_MAX_BYTES} bytes` };
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    return { state: 'unreadable', doc: null, diagnostic: `${CRITIQUE_OUTCOME_KEY} is not JSON (${err.message})` };
  }
  if (isObject(doc) && Number.isInteger(doc.v) && doc.v > CRITIQUE_OUTCOME_VERSION) {
    return { state: 'later-version', doc: null, diagnostic: `${CRITIQUE_OUTCOME_KEY} is a later version (v ${doc.v}) than this reader's (v ${CRITIQUE_OUTCOME_VERSION})` };
  }
  // The check never throws for a value it cannot use: whatever the JSON
  // holds, it reads unreadable (unknown), and the next critique replaces it.
  let problem;
  try {
    problem = critiqueOutcomeProblem(doc);
  } catch (err) {
    problem = `not checkable (${err?.message ?? err})`;
  }
  if (problem !== null) return { state: 'unreadable', doc: null, diagnostic: `${CRITIQUE_OUTCOME_KEY}: ${problem}` };
  // Only the encoder's own text: a duplicate member (which JSON.parse reads
  // as its last value) or any hand edit reads unreadable, never another value.
  if (JSON.stringify(doc) !== raw) return { state: 'unreadable', doc: null, diagnostic: `${CRITIQUE_OUTCOME_KEY} is not the encoder's canonical text (a duplicate member, or edited by hand)` };
  return { state: 'ok', doc, diagnostic: null };
}

/** The scalar to store; refuses a document this version cannot read back. */
export function encodeCritiqueOutcome(doc) {
  const problem = critiqueOutcomeProblem(doc);
  if (problem !== null) throw new CritiqueOutcomeError(`${CRITIQUE_OUTCOME_KEY}: refusing to write an invalid outcome (${problem})`);
  const raw = JSON.stringify(doc);
  if (Buffer.byteLength(raw, 'utf8') > CRITIQUE_OUTCOME_MAX_BYTES) {
    throw new CritiqueOutcomeError(`${CRITIQUE_OUTCOME_KEY}: the outcome is over ${CRITIQUE_OUTCOME_MAX_BYTES} bytes, and is never truncated`);
  }
  return raw;
}

// The outcomes of a launched review that are a synthesis of the peer's answer
// (state.mjs SYNTHESIZED_REVIEW_OUTCOMES).
const SYNTHESIZED = new Set(['passed', 'concerns', 'conflict']);

/**
 * Whether a closed critique attempt is a review a recorded outcome may stand
 * on, the one rule the writer (state.mjs projectCritiqueOutcome) and the
 * reader (currentCritiqueOutcome) share: a launched attempt whose outcome is
 * a synthesis of the peer's answer, or a no-run attempt that ran without a
 * peer by design (`skipped`, reason `local-only`). A no-run attempt for any
 * other reason (an unavailable peer, a privacy gate, a skip, none given)
 * vouches for nothing.
 */
export function critiqueAttemptVouches(attempt) {
  if (!isObject(attempt) || attempt.state !== 'closed') return false;
  if (typeof attempt.run_id === 'string') return SYNTHESIZED.has(attempt.outcome);
  return attempt.outcome === 'skipped' && attempt.reason === 'local-only';
}

/** The critique attempt listed last in the frontmatter's review attempts, null when none is, undefined when the document cannot be read. */
export function latestCritiqueAttempt(frontmatter) {
  const decoded = decodeReviewAttempts(frontmatter?.[REVIEW_ATTEMPTS_KEY]);
  if (decoded.state !== 'ok' && decoded.state !== 'absent') return undefined;
  return (decoded.doc?.attempts ?? []).filter((a) => a?.phase === 'critique').at(-1) ?? null;
}

/** The count of attempts compaction has dropped from the frontmatter's review attempts (0 with none), undefined when it cannot be read. */
function truncatedAttempts(frontmatter) {
  const decoded = decodeReviewAttempts(frontmatter?.[REVIEW_ATTEMPTS_KEY]);
  if (decoded.state !== 'ok' && decoded.state !== 'absent') return undefined;
  return decoded.doc?.coverage.truncated ?? 0;
}

/**
 * Whether the outcome the frontmatter holds is the current critique's:
 * `{ current, reason, state, doc }`. `identity` is the workflow's critique run
 * identity now (state.mjs critiqueRunIdentity); `ledger`, the review ledger as
 * read now (`{ state, ledger }`), which a ledger-sourced record needs. Only a
 * `recorded` document of this version, for this run, on a workflow whose verb
 * is critique, whose review attempt is still the critique attempt listed last,
 * and whose ledger generation (for source ledger) is still the ledger's last
 * and closed, is current; every other case is unknown (`current: false`,
 * with the reason).
 */
export function currentCritiqueOutcome(frontmatter, identity, { ledger } = {}) {
  const decoded = decodeCritiqueOutcome(frontmatter?.[CRITIQUE_OUTCOME_KEY]);
  const out = (current, reason) => ({ current, reason, state: decoded.state, doc: decoded.doc, diagnostic: decoded.diagnostic });
  if (decoded.state !== 'ok') return out(false, decoded.state);
  if (frontmatter.verb !== 'critique') return out(false, 'not-critique');
  if (decoded.doc.run !== identity) return out(false, 'stale');
  if (decoded.doc.status !== 'recorded') return out(false, decoded.doc.status);
  // A retry registered since (open, failed or superseded) is the critique's
  // latest review, whatever it ends with: the record is no longer its outcome.
  // So is a retry dispatched and not yet registered as an attempt (its
  // pending row alone).
  const latest = latestCritiqueAttempt(frontmatter);
  if (latest === undefined) return out(false, 'attempts-unreadable');
  if (latest === null || latest.id !== decoded.doc.review_attempt) return out(false, 'superseded');
  const pending = Array.isArray(frontmatter.pending_ensemble) ? frontmatter.pending_ensemble : [];
  if (pending.some((e) => e?.phase === 'critique' && e.run_id !== decoded.doc.review_attempt)) return out(false, 'superseded');
  // The attempt it names must still be the one it was recorded with: closed,
  // a review that vouches (critiqueAttemptVouches: a launched one with a
  // synthesis, a no-run one local-only by design), and none dropped by
  // compaction since the run began (an attempt dropped and added back under
  // the same id is another record).
  if (latest.state !== 'closed') return out(false, 'superseded');
  if (!critiqueAttemptVouches(latest)) return out(false, 'unreviewed');
  if (truncatedAttempts(frontmatter) !== decoded.doc.since.truncated) return out(false, 'attempts-truncated');
  // A critique review result with no attempt behind it (a commit that
  // recorded no outcome, an older writer's) that was not there when the run
  // began is a review this record never saw, wherever retention sorted it. A
  // gap the attempts document noted since the run began (missing-outcome,
  // legacy-writer) counts too, so a pruned row still makes it stale, the
  // first of its kind at least: the gaps are a set, so a second orphan of a
  // kind the run began with leaves no trace once retention prunes it (a known
  // limit: such a result comes from an older writer or a hand edit beside a
  // run already under way).
  const attemptsDoc = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]).doc;
  const ids = new Set((attemptsDoc?.attempts ?? []).flatMap((a) => [a.id, a.run_id]));
  const results = Array.isArray(frontmatter.ensemble_results) ? frontmatter.ensemble_results : [];
  const before = new Set(decoded.doc.since.orphans);
  if (results.some((r) => r?.phase === 'critique' && isReviewType(r.ensemble_type) && !ids.has(r.run_id) && !before.has(r.run_id))) return out(false, 'superseded');
  // Rows an older writer pruned unseen since (pruned-unseen) count as well.
  const gapsNow = new Set([...(attemptsDoc?.coverage.reasons ?? []), ...projectReviewOutcomes(frontmatter).coverage.reasons]);
  if (['missing-outcome', 'legacy-writer', 'pruned-unseen'].some((g) => gapsNow.has(g) && !decoded.doc.since.gaps.includes(g))) return out(false, 'superseded');
  if (decoded.doc.source === 'ledger') {
    const gen = ledger?.state === 'ok' ? ledger.ledger?.generations?.at(-1) : undefined;
    if (!gen || ledger.ledger.ledger_id !== decoded.doc.ledger.id || gen.id !== decoded.doc.ledger.generation || gen.state !== 'closed') {
      return out(false, 'ledger-moved');
    }
  }
  return out(true, 'current');
}

export const findingsDigest = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * Parse and check the findings file a critique's runbook wrote for a code
 * deliverable: `{"findings": [{id, severity, state, limit?, conflict?, veto?,
 * recurring?}]}`. An explicit empty list records no finding; a file that is
 * absent is no record (the caller's `unrecorded`). Throws
 * CritiqueOutcomeError naming the first problem.
 *
 * @param {Buffer|string} bytes
 * @returns {{findings: object[], digest: string}}
 */
export function parseCritiqueFindings(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), 'utf8');
  if (buf.length > CRITIQUE_FINDINGS_MAX_BYTES) {
    throw new CritiqueOutcomeError(`the findings file is over ${CRITIQUE_FINDINGS_MAX_BYTES} bytes`);
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new CritiqueOutcomeError('the findings file is not UTF-8 text');
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new CritiqueOutcomeError(`the findings file is not JSON (${err.message})`);
  }
  if (!isObject(doc) || Object.keys(doc).some((k) => k !== 'findings') || !Array.isArray(doc.findings)) {
    throw new CritiqueOutcomeError('the findings file is not {"findings": [...]}');
  }
  const ids = new Set();
  const findings = doc.findings.map((f, i) => {
    const at = `findings[${i}]`;
    if (!isObject(f)) throw new CritiqueOutcomeError(`${at} is not an object`);
    for (const k of Object.keys(f)) if (!FINDING_KEYS.has(k)) throw new CritiqueOutcomeError(`${at}: unknown field ${JSON.stringify(k)}`);
    if (!safeId(f.id)) throw new CritiqueOutcomeError(`${at}.id is not a finding id (letters, digits, . _ : -, 80 at most)`);
    if (ids.has(f.id)) throw new CritiqueOutcomeError(`${at}.id ${f.id} is listed twice`);
    ids.add(f.id);
    if (!FINDING_SEVERITIES.includes(f.severity)) throw new CritiqueOutcomeError(`${at}.severity is not one of ${FINDING_SEVERITIES.join(', ')}`);
    if (!FINDING_STATES.includes(f.state)) throw new CritiqueOutcomeError(`${at}.state is not one of ${FINDING_STATES.join(', ')}`);
    for (const k of ['conflict', 'veto', 'recurring']) {
      if (f[k] !== undefined && typeof f[k] !== 'boolean') throw new CritiqueOutcomeError(`${at}.${k} is not true or false`);
    }
    if (f.state === 'deferred') {
      if (f.severity !== 'MAJOR') throw new CritiqueOutcomeError(`${at} is deferred but ${f.severity}: only a MAJOR is deferred (a CRITICAL never is)`);
      for (const k of ['conflict', 'veto', 'recurring']) {
        if (f[k] === true) throw new CritiqueOutcomeError(`${at} is deferred but marked ${k}: such a finding is never deferred`);
      }
      if (!limitText(f.limit)) throw new CritiqueOutcomeError(`${at} is deferred with no one-line known limit (limit, ${LIMIT_MAX} characters at most)`);
    } else if (f.limit !== undefined) {
      throw new CritiqueOutcomeError(`${at} names a known limit but is not deferred`);
    }
    // ADR-0072 Decision 2 — a flag kept on the finding (true only), so the
    // cap decision (capFindings) can tell a finding the gate keeps open.
    const flags = Object.fromEntries(['conflict', 'veto', 'recurring'].filter((k) => f[k] === true).map((k) => [k, true]));
    return { id: f.id, severity: f.severity, state: f.state, ...(f.limit === undefined ? {} : { limit: f.limit.trim() }), ...flags };
  });
  return { findings, digest: findingsDigest(buf) };
}

/**
 * The counts and the deferred list of a findings file, carried forward from
 * the prior record (`prior`, a decoded v1 document of an earlier critique run,
 * or null): a deferred finding of the prior record that the file does not
 * list stays deferred as it was; one the file lists takes the file's state.
 * A finding deferred anew takes this round, and `deferred_at_cap` when this
 * critique is at its cap; one deferred anew before the critique's second round
 * (`DEFERRAL_ROUND`, the review ledger's rule) is refused.
 */
export function projectFindings(parsed, { prior = null, round, atCap, sameRun = true }) {
  const listed = new Map(parsed.findings.map((f) => [f.id, f]));
  // Only the file's own deferrals are matched by id: a ledger's (tagged with
  // its ledger) is another source's finding, carried while the file does not
  // name its id, and never lends its provenance to a finding the file names.
  const priorDeferred = new Map((prior?.deferred ?? []).filter((d) => d.ledger === undefined).map((d) => [d.id, d]));
  const deferred = [];
  for (const d of prior?.deferred ?? []) if (!listed.has(d.id)) deferred.push(d);
  // Checked first: a finding an earlier critique protected, or one that came
  // back after a refine (C4-F2), is never deferred, whatever the round.
  const guarded = protectedOf(parsed, prior, sameRun);
  for (const f of parsed.findings) {
    if (f.state !== 'deferred') continue;
    const was = priorDeferred.get(f.id);
    // At the cap (ADR-0072 Decision 2, item 1) every open MAJOR is deferred
    // whatever its path, so the round rule does not hold there.
    if (was === undefined && round < DEFERRAL_ROUND && !atCap) {
      throw new CritiqueOutcomeError(
        `finding ${f.id} is deferred in round ${round}: a MAJOR is deferred as a known limit only from a critique's second round (ADR-0063, amendment of 2026-11-09); record it open`,
      );
    }
    deferred.push(was === undefined
      ? { id: f.id, severity: 'MAJOR', limit: f.limit, deferred_at_cap: atCap, deferred_round: round }
      : { ...was, limit: f.limit });
  }
  const open = parsed.findings.filter((f) => f.state === 'open');
  return {
    open_critical: open.filter((f) => f.severity === 'CRITICAL').length,
    open_major: open.filter((f) => f.severity === 'MAJOR').length,
    deferred,
    ...(guarded === undefined ? {} : { protected: guarded }),
  };
}

/**
 * C4-F2 — a record's `protected` list as a later critique run carries it: each
 * `open` mark (a finding its run left open) becomes `was-open`. `sameRun`
 * leaves the list as it is. An entry is kept whole otherwise.
 */
export function carryPriorMarks(list, sameRun) {
  if (list === undefined || sameRun) return list;
  return list.map((p) => {
    if (!p.flags.includes('open')) return p;
    const set = new Set(p.flags.filter((k) => k !== 'open'));
    set.add('was-open');
    return { id: p.id, flags: PROTECTED_MARKS.filter((k) => set.has(k)) };
  });
}

/**
 * C2-F1 — the protected findings a recorded findings file records (the
 * `protected` list of the record, never empty: undefined for none): each one
 * the prior record lists, its marks joined with the file's, then each the file
 * flags anew, lists open as a CRITICAL (C3-F1) or lists open as a CRITICAL or
 * MAJOR (`open`, C4-F2). The prior record's `open` marks are its run's (with
 * `sameRun`, an earlier attempt's of this run, which this file replaces), or
 * an earlier run's (`was-open`). A `was-open` finding the file lists open, or
 * defers, recurred (C4-F2). Throws CritiqueOutcomeError when the file leaves
 * a finding the prior record lists out, or defers one it guards: a recurring,
 * contested or vetoed finding, a CRITICAL, or one that came back after a
 * refine is never a known limit, and stays one the cap can tell without a
 * ledger (ADR-0072 Decision 2, item 2).
 */
function protectedOf(parsed, prior, sameRun = true) {
  const listed = new Map(parsed.findings.map((f) => [f.id, f]));
  const out = new Map();
  for (const p of carryPriorMarks(prior?.protected, sameRun) ?? []) {
    const f = listed.get(p.id);
    // This run's own `open` marks are recomputed from the file below, and a
    // `was-open` finding the file resolves is history no later file must list.
    const flags = p.flags.filter((k) => k !== 'open' && !(k === 'was-open' && f?.state === 'resolved'));
    if (f === undefined) {
      throw new CritiqueOutcomeError(
        `finding ${p.id} is protected (${p.flags.join(', ')}) by an earlier critique, and the findings file leaves it out: ` +
          'list it with its state (open, or resolved), whatever its severity; a protected finding is never dropped or deferred (ADR-0072 Decision 2, item 2)',
      );
    }
    const recurred = flags.includes('was-open') && (f.state === 'open' || f.state === 'deferred');
    if (f.state === 'deferred' && (recurred || flags.some((k) => GUARD_MARKS.includes(k)))) {
      throw new CritiqueOutcomeError(
        recurred
          ? `finding ${p.id} is deferred, but an earlier critique run left it open and a refine addressed it since: it recurred, and a recurring finding is never a known limit; record it open or resolved (ADR-0072 Decision 2, item 2)`
          : `finding ${p.id} is deferred, but an earlier critique protected it (${p.flags.join(', ')}): such a finding is never a known limit; record it open or resolved (ADR-0072 Decision 2, item 2)`,
      );
    }
    if (flags.length === 0) continue;
    const set = new Set(flags);
    if (recurred) set.add('recurring');
    out.set(p.id, set);
  }
  return withMarks(out, parsed, { open: true });
}

// The marks a finding of a findings file earns (PROTECTED_MARKS): its flags,
// `critical` when it is listed open as a CRITICAL (C3-F1), and, for a
// recorded file (`open`), `open` when it is listed open as a CRITICAL or
// MAJOR (C4-F2).
function marksOf(f, { open = false } = {}) {
  const marks = PROTECTED_FLAGS.filter((k) => f[k] === true);
  if (f.severity === 'CRITICAL' && f.state === 'open') marks.push('critical');
  if (open && f.state === 'open' && BLOCKING_SEVERITIES.includes(f.severity)) marks.push('open');
  return marks;
}

// `out` (id → Set of marks) with the marks of each finding of `parsed` joined
// in, as a record's `protected` list (undefined for none).
function withMarks(out, parsed, opts = {}) {
  for (const f of parsed?.findings ?? []) {
    const marks = marksOf(f, opts);
    if (marks.length === 0) continue;
    const set = out.get(f.id) ?? new Set();
    for (const k of marks) set.add(k);
    out.set(f.id, set);
  }
  if (out.size === 0) return undefined;
  if (out.size > PROTECTED_MAX) {
    throw new CritiqueOutcomeError(`the critique protects more than ${PROTECTED_MAX} findings, which its outcome cannot hold: the owner judges this critique`);
  }
  return [...out].map(([id, set]) => ({ id, flags: PROTECTED_MARKS.filter((k) => set.has(k)) }));
}

/**
 * C2-F1 — the protected findings a record carries when its findings file is
 * not recorded as the outcome (a run that reviewed nothing, a peer that
 * failed, an attempt not bound): the prior record's (its `open` marks turned
 * `was-open` when it is another run's), with the marks the file submits
 * joined in, never fewer. Such a file vouches for no state, so it cannot
 * drop or settle a protected finding, nor mark one open, but a veto,
 * contested, recurring or CRITICAL finding it reports stays protected from
 * then on.
 */
export function carriedProtected(parsed, prior, sameRun = true) {
  const out = new Map((carryPriorMarks(prior?.protected, sameRun) ?? []).map((p) => [p.id, new Set(p.flags)]));
  return withMarks(out, parsed);
}

/**
 * The ids of `entries` (a record's `protected` list) that stay protected while
 * a findings file lists them open: those with a mark that guards (every mark
 * but `open`, the current run's own).
 */
export function guardedIds(entries) {
  return (entries ?? []).filter((p) => p.flags.some((k) => GUARD_MARKS.includes(k))).map((p) => p.id);
}

/**
 * The counts and the deferred list the review ledger's last generation
 * records, or null when that generation is not this critique's closed one:
 * the ledger's last generation must have been opened by this critique run
 * (`critique_entries` equal to the body's raw critique entries, `entries`)
 * and be closed. A finding open or left open counts; a deferred one carries
 * its `defer_reason`.
 */
export function projectLedger(ledger, { entries, prior = null, round, atCap }) {
  const gen = ledger?.generations?.at(-1);
  if (!gen || gen.critique_entries !== entries || gen.state !== 'closed') return null;
  // A deferred finding is a MAJOR (closeGeneration defers nothing else); one
  // that reads CRITICAL now is counted open, never recorded as deferred, and a
  // MINOR or SUGGESTION blocks nothing either way.
  // A left-open finding (outside a scoped critique's passages) is unresolved,
  // so it is counted open here, though the ledger's convergence leaves it out.
  const open = ledger.findings.filter((f) => f.disposition === 'open' || f.disposition === 'left-open'
    || (f.disposition === 'deferred' && f.severity === 'CRITICAL'));
  // A carried deferral is the ledger's own: the same finding id in the same
  // ledger (a reset ledger numbers its findings afresh).
  const priorDeferred = new Map((prior?.deferred ?? []).filter((d) => d.ledger === ledger.ledger_id).map((d) => [d.id, d]));
  const deferredMajor = ledger.findings.filter((f) => f.disposition === 'deferred' && f.severity === 'MAJOR');
  // A deferral whose known limit the record cannot hold whole (none, or not
  // one line of 2000 characters at most) is never shortened: the ledger's
  // outcome is not recorded.
  if (deferredMajor.some((f) => !limitText(f.defer_reason))) return null;
  const deferred = deferredMajor.map((f) => {
    const was = priorDeferred.get(f.id);
    const limit = f.defer_reason.trim();
    // Deferred at the cap: by this generation's close at the cap, or by a
    // close whose critique run recorded no outcome (its peer failed); the
    // ledger keeps the fact on the finding.
    const atCapNow = (f.deferred_in === gen.id && atCap) || f.deferred_at_cap === true;
    if (was !== undefined) {
      // A carried deferral keeps its provenance, unless the cap deferred it
      // again (an earlier deferral this critique reopened, then swept at the
      // cap): it is a deferral at the cap from then on, and the commit body
      // lists it (C1-F7).
      if (!atCapNow || was.deferred_at_cap === true) return { ...was, severity: 'MAJOR', limit };
      // Its round is this critique's: the close at the cap ran in it, or in a
      // run of the same round whose peer failed (no round was counted since).
      return { ...was, severity: 'MAJOR', limit, deferred_at_cap: true, deferred_round: round };
    }
    // Deferred in this generation, or at the cap by a close whose critique run
    // recorded no outcome (its peer failed): the ledger kept the fact.
    const now = f.deferred_in === gen.id || f.deferred_at_cap === true;
    return { id: f.id, severity: 'MAJOR', limit, deferred_at_cap: atCapNow, deferred_round: now ? round : null, ledger: ledger.ledger_id };
  });
  return {
    open_critical: open.filter((f) => f.severity === 'CRITICAL').length,
    open_major: open.filter((f) => f.severity === 'MAJOR').length,
    deferred,
    ledger: { id: ledger.ledger_id, generation: gen.id },
    tree: typeof gen.tree === 'string' && HASH_RE.test(gen.tree) ? { head: typeof gen.head === 'string' && HASH_RE.test(gen.head) ? gen.head : null, worktree_tree: gen.tree } : null,
  };
}

// The findings a critique at its cap may never defer: PROTECTED_FLAGS above.

/**
 * ADR-0072 Decision 2 — what the critique at its cap leaves open, the one
 * input of the cap decision (state.mjs critiqueCapRefusal), from durable
 * sources only: `{ known, reason, open_critical, open_major, protected }`.
 *
 * - `findings`: a parsed findings file (parseCritiqueFindings), a code
 *   deliverable's source; its open CRITICAL and MAJOR findings count, and an
 *   open one flagged `conflict`, `veto` or `recurring` is protected.
 * - `ledger`: the review ledger, a document's source, used only when its last
 *   generation is this critique's closed one (`entries`, the body's raw
 *   critique entries, as projectLedger checks): an open or left-open CRITICAL
 *   or MAJOR counts, and one flagged `veto` or `conflict` (sticky across the
 *   ledger's generations), recurred (recurredFindings: whatever its
 *   severity now, so one a later critique reported lower stays protected),
 *   or a refine-cap limit this critique reopened (its close refuses to
 *   defer it), is protected.
 *
 * With neither, `known` is false, and the caller fails closed: at the cap a
 * critique proceeds only on findings it can read.
 */
export function capFindings({ findings = null, ledger = null, entries = null, protectedIds = [] } = {}) {
  const unknown = (reason) => ({ known: false, reason, open_critical: null, open_major: null, critical: [], protected: [] });
  if (findings !== null) {
    const open = findings.findings.filter((f) => f.state === 'open');
    // An id an earlier critique protected (`protectedIds`, the record's
    // `protected` that guard, guardedIds) stays protected while open, flagged
    // again or not (C2-F1); one an earlier run left open (`was-open`) and this
    // file lists open again recurred (C4-F2).
    const sticky = new Set(protectedIds);
    return {
      known: true,
      reason: 'findings',
      open_critical: open.filter((f) => f.severity === 'CRITICAL').length,
      open_major: open.filter((f) => f.severity === 'MAJOR').length,
      critical: open.filter((f) => f.severity === 'CRITICAL').map((f) => f.id),
      // A flagged finding is protected whatever its severity: the gate fires
      // on a veto or a contested finding, not only a blocking one.
      protected: open.filter((f) => sticky.has(f.id) || PROTECTED_FLAGS.some((k) => f[k] === true)).map((f) => f.id),
    };
  }
  if (ledger !== null) {
    const gen = ledger.generations?.at(-1);
    if (!gen || gen.critique_entries !== entries || gen.state !== 'closed') return unknown('ledger-not-this-critique');
    // A deferral whose limit the outcome cannot hold makes projectLedger record
    // nothing, which the locked write refuses: so is it unknown here.
    if (ledger.findings.some((f) => f.disposition === 'deferred' && f.severity === 'MAJOR' && !limitText(f.defer_reason))) {
      return unknown('ledger-limit-unrecordable');
    }
    const unresolved = ledger.findings.filter((f) => f.disposition === 'open' || f.disposition === 'left-open'
      || (f.disposition === 'deferred' && f.severity === 'CRITICAL'));
    const open = unresolved.filter((f) => BLOCKING_SEVERITIES.includes(f.severity));
    const recurring = new Set(recurredFindings(ledger));
    // A refine-cap limit this critique reopened (K-4, ADR-0073 Decision 5
    // item 1): its close never defers it, at the cap included, so only the
    // owner's critique-cap gate ends it.
    const reopened = (f) => f.history.some((h) => h.generation === gen.id && h.limit === 'reopened');
    return {
      known: true,
      reason: 'ledger',
      open_critical: open.filter((f) => f.severity === 'CRITICAL').length,
      open_major: open.filter((f) => f.severity === 'MAJOR').length,
      critical: open.filter((f) => f.severity === 'CRITICAL').map((f) => f.id),
      protected: unresolved.filter((f) => f.veto === true || f.conflict === true || recurring.has(f.id) || reopened(f)).map((f) => f.id),
    };
  }
  return unknown('no-findings');
}
