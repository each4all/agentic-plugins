// ADR-0074 Decision 3, item 2 (implementation note of 2026-12-08,
// D1-direction-approval) — what the two direction records are bound to, read
// from a workflow's body. The records' shapes and their reader are
// lib/continuation-records.mjs's; this module finds the notes they name and
// says whether a record still names the latest one. It is pure and writes
// nothing.
//
// - The direction approval (`direction_approval`) is bound to a decide
//   result: the latest note labelled DECIDE_NOTE_LABEL (the decide finalize's
//   label, which the start lifecycle's Phase 1 uses too), its digest, and the
//   run the decide settled when that note says a run launched.
// - The "within direction" mark (`compose_within_direction`) is bound to a
//   plan: the latest note labelled with one of PLAN_NOTE_LABELS (the compose
//   finalize's, the start lifecycle's Phase 3 plan note), its digest; a
//   compose note whose synthesis heading names a profile other than plan (a
//   code compose shares the label) is passed over.
//
// A note runs from its heading line to the next heading a writer puts at a
// note's start, or the end of the body: a phase label (`### Phase `), the
// resume marker (`### Resume`), a peer consultation (`### [Peer] `), an owner
// gate's resolution (`### Owner gate resolved: `, the one heading a state
// write adds outside a phase label) or a run marker (`<!-- agentic:`). Its
// digest is of that text with its trailing blank lines dropped, so a later
// write, which adds blank lines and a final newline, leaves it as it was. A
// record names the note it was written for; a later decide or a later plan
// makes the record not current here (directionBinding), never by a write of
// its own. A note that holds a line beginning with one of those headings ends
// early at it: the runbooks tell the agent to write none, and the digest is
// still that of a fixed segment.

import { randomBytes } from 'node:crypto';

import { projectDirection, sha256Hex } from './continuation-records.mjs';
import { REVIEW_ATTEMPTS_KEY, decodeReviewAttempts } from './review-attempts.mjs';

const decodeAttempts = (fm) => decodeReviewAttempts(fm[REVIEW_ATTEMPTS_KEY]).doc;

export const DECIDE_NOTE_LABEL = 'Phase 1: Decide (synthesized)';
export const PLAN_NOTE_LABELS = Object.freeze(['Phase 1: Compose (synthesized)', 'Phase 3: Plan (synthesized)']);

const BOUNDARY_RE = /^(?:### Phase |### Resume\s*$|### \[Peer\] |### Owner gate resolved: |<!-- agentic:)/;
const LAUNCHED_RE = /^### Ensemble launched: decide\b/;
const SKIPPED_RE = /^### Ensemble skipped: decide\b/;

// The body's lines with the offset each starts at, a CR before its LF kept
// out of the line's text (a file written on Windows reads the same).
function lines(body) {
  const out = [];
  let at = 0;
  for (const raw of String(body ?? '').split('\n')) {
    out.push({ at, text: raw.endsWith('\r') ? raw.slice(0, -1) : raw });
    at += raw.length + 1;
  }
  return out;
}

/**
 * The latest note whose heading is `### <label>` for one of `labels`: its
 * label and its text, from the heading line to the next boundary (exclusive),
 * as written; null when the body has none.
 */
export function latestNote(body, labels, accept = () => true) {
  const wanted = new Set(Array.isArray(labels) ? labels : [labels]);
  const ls = lines(body);
  const starts = [];
  for (let i = 0; i < ls.length; i += 1) {
    const m = /^### (.+?)\s*$/.exec(ls[i].text);
    if (m && wanted.has(m[1])) starts.push({ i, label: m[1] });
  }
  for (const { i: start, label } of starts.reverse()) {
    let end = ls.length;
    for (let i = start + 1; i < ls.length; i += 1) {
      if (BOUNDARY_RE.test(ls[i].text)) {
        end = i;
        break;
      }
    }
    const text = String(body).slice(ls[start].at, end < ls.length ? ls[end].at : String(body).length);
    const note = { label, text, lines: ls.slice(start, end).map((l) => l.text) };
    if (accept(note)) return note;
  }
  return null;
}

/** The digest a record holds for a note: sha256 of its text as written, trailing blank lines dropped. */
export const noteDigest = (note) => sha256Hex(note.text.replace(/\s+$/, ''));

/**
 * The decide result an approval is bound to, or null when the body has no
 * decide note: the workflow id, the run the decide settled (the latest
 * `decide` row of `ensemble_results` when the note's first ensemble heading
 * says a run launched; null when it says skipped, or names neither), and the
 * note's digest.
 */
export function decideBinding({ workflowId, body, ensembleResults }) {
  const note = latestNote(body, DECIDE_NOTE_LABEL);
  if (note === null) return null;
  const first = note.lines.find((l) => LAUNCHED_RE.test(l) || SKIPPED_RE.test(l));
  let runId = null;
  if (first !== undefined && LAUNCHED_RE.test(first)) {
    const rows = Array.isArray(ensembleResults) ? ensembleResults : [];
    const row = rows.filter((r) => r && typeof r === 'object' && r.phase === 'decide').at(-1);
    runId = typeof row?.run_id === 'string' && row.run_id !== '' ? row.run_id : null;
  }
  return { workflow_id: workflowId, run_id: runId, note_digest: noteDigest(note) };
}

// A compose note is a plan's unless its first compose synthesis heading
// (`### Ensemble synthesis: compose (profile=<p>) verdict=…`, after the
// launched or skipped heading, which names no profile) names another
// profile: a code compose shares the label. A note with no synthesis heading
// counts. Only the first is read, so an example quoted in the plan decides
// nothing.
const COMPOSE_HEADING_RE = /^### Ensemble synthesis: compose\b/;
const COMPOSE_PROFILE_RE = /\(profile=([^)\s]*)\)/;
const isPlanNote = (note) => {
  if (note.label !== 'Phase 1: Compose (synthesized)') return true;
  const first = note.lines.find((l) => COMPOSE_HEADING_RE.test(l));
  const m = first === undefined ? null : COMPOSE_PROFILE_RE.exec(first);
  return m === null || m[1] === 'plan';
};

/** The plan a mark is bound to: the latest plan note's label and digest, or null. */
export function planBinding(body) {
  const note = latestNote(body, PLAN_NOTE_LABELS, isPlanNote);
  return note === null ? null : { label: note.label, plan_digest: noteDigest(note) };
}

/**
 * The latest `plan-verify` attempt in ledger order (the review attempts
 * document's list, as lib/review-attempts.mjs reads "latest"), or null: an
 * attempt of another type never stands in for it, and no timestamp decides.
 */
export function latestPlanVerifyAttempt(attemptsDoc) {
  const attempts = Array.isArray(attemptsDoc?.attempts) ? attemptsDoc.attempts : [];
  const last = attempts.filter((a) => a && typeof a === 'object' && a.type === 'plan-verify').at(-1);
  return typeof last?.id === 'string' ? last.id : null;
}

/**
 * The plan-verify review a mark is judged after, from the review attempts
 * document: the latest plan-verify attempt's id and a digest of its whole
 * entry (so an attempt settled, or its outcome changed, since reads as a
 * different review), or `readable: false` when the document cannot be read
 * by this version (a mark is then not judged against it).
 */
export function planVerifyState(frontmatter) {
  const decoded = decodeReviewAttempts((frontmatter ?? {})[REVIEW_ATTEMPTS_KEY]);
  if (decoded.state !== 'ok' && decoded.state !== 'absent') return { readable: false, attempt: null, open: false, digest: null, why: decoded.diagnostic };
  const attempts = Array.isArray(decoded.doc?.attempts) ? decoded.doc.attempts : [];
  const last = attempts.filter((a) => a && typeof a === 'object' && a.type === 'plan-verify').at(-1);
  if (last === undefined || typeof last.id !== 'string') return { readable: true, attempt: null, open: false, digest: null, why: null };
  return { readable: true, attempt: last.id, open: last.state === 'open', digest: sha256Hex(JSON.stringify(last)), why: null };
}

/** A new approval id, `da-<yyyymmddThhmmssZ>-<8 hex>`. */
export function newApprovalId(now = new Date(), bytes = randomBytes(4)) {
  const stamp = now.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
  return `da-${stamp}-${Buffer.from(bytes).toString('hex').slice(0, 8)}`;
}

/**
 * The two records against the body they were written for (ADR-0074 Decision
 * 3, item 2), for continue-check (C2) and `direction-context`:
 * - approval: `absent`, `unreadable`, `not-current` (the latest decide note
 *   is not the one it approved: a later decide, or no decide note) or
 *   `current`;
 * - mark: `absent`, `unreadable`, `not-current` (judged against another
 *   approval, against an approval that is not current, for another plan than
 *   the latest plan note, or with another plan-verify attempt than the
 *   latest) or `current`.
 * Whether its plan-verify attempt reads passed or concerns is the caller's
 * to judge from the review record.
 */
export function directionBinding(frontmatter, body) {
  const fm = frontmatter ?? {};
  const { approval, within } = projectDirection(fm);
  const decide = decideBinding({ workflowId: fm.workflow_id, body, ensembleResults: fm.ensemble_results });
  let a;
  if (approval.state !== 'current') a = { state: approval.state, doc: null, why: approval.diagnostic };
  else if (decide === null) a = { state: 'not-current', doc: approval.doc, why: 'the workflow holds no decide note' };
  else if (approval.doc.decide.note_digest !== decide.note_digest) a = { state: 'not-current', doc: approval.doc, why: 'a later decide note is not the one it approved' };
  else a = { state: 'current', doc: approval.doc, why: null };
  const plan = planBinding(body);
  let m;
  if (within.state === 'absent' || within.state === 'unreadable') m = { state: within.state, doc: null, why: within.diagnostic };
  else if (within.state === 'stale') m = { state: 'not-current', doc: within.doc, why: within.diagnostic };
  else if (a.state !== 'current') m = { state: 'not-current', doc: within.doc, why: 'its approval is not current' };
  else if (plan === null || within.doc.plan_digest !== plan.plan_digest) m = { state: 'not-current', doc: within.doc, why: 'the latest plan note is not the one it was judged for' };
  else if ((within.doc.plan_verify_attempt ?? null) !== latestPlanVerifyAttempt(decodeAttempts(fm))) m = { state: 'not-current', doc: within.doc, why: 'a plan-verify attempt was recorded after it was judged' };
  else m = { state: 'current', doc: within.doc, why: null };
  return { approval: a, mark: m, decide, plan };
}
