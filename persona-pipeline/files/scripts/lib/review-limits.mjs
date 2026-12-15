// ADR-0073 Decision 5, item 6 (implementation note of 2026-12-15, S9) — the
// Known limits list a critique or refine-verify prompt carries, built from
// what the deliverable already records, so a later review does not report a
// limit again as new and reports a reopening against the limit's id.
//
// A `K-<n>` id is unique within one document only (Decision 5, item 1): two
// documents of one review may each hold a K-1. Every entry is therefore named
// by a qualified id, `<path>#K-<n>` for a document's section entry and `K-<n>`
// for the engineer's code limits record (one record per workflow), and the
// reply of a reviewer names that qualified id. The list maps each qualified id
// back to what records it, never by the K-id alone.
//
// Three sources, read by the caller (state.mjs readReviewLimits) and passed in
// as plain values; nothing here reads a file or writes:
//
//   documents  each document's closing Known limits section, as
//              lib/known-limits.mjs reads it: the content of a limit (its
//              statement, why or accepted effect, revisit condition). The
//              documents are those the known-limits record wrote and those a
//              ledger limit names.
//   ledger     the review ledger's active refine-cap limits (review-scope.mjs
//              activeLimit): which ledger finding holds which `<path>#K-<n>`.
//              Only such an entry is reopened in the ledger, through the
//              critique close's `reopen` (`{"limit": "K-<n>", "why": ...}` on
//              that finding, K-4); every other entry's reopening is recorded
//              in the review's note (`reopen: "note"`).
//   code       the engineer's code limits record's active entries
//              (code-limits.mjs activeCodeLimits); null for a persona that
//              keeps none.
//
// What cannot be read is listed in `problems` and makes the list incomplete
// (`complete: false`): a review is never told "no limits" on evidence it does
// not have. A ledger limit whose section entry is gone, or shows another
// severity, is a problem too, not an entry: its finding may be open again (the
// reconcile settles it), so it suppresses nothing. So is an entry the
// reconcile has yet to settle (`ledger.settling`, state.mjs outstandingLimits):
// one a critique reopened or resolved whose removal is outstanding, and one
// that no longer holds the severity and statement its decision wrote, which
// the reconcile lapses.

export const REVIEW_LIMITS_VERSION = 1;


/** The qualified id of a document's entry, or of a code limit (path null). */
export function qualifiedLimitId(path, id) {
  return path === null ? id : `${path}#${id}`;
}

function entryContent(e) {
  return e.accepted === true || e.state === 'accepted'
    ? { state: 'accepted', effect: e.effect ?? null, gate: e.gate ?? e.accepted_by?.gate ?? null, decision: e.decision ?? e.accepted_by?.decided_at ?? null }
    : { state: 'deferred', why: e.why ?? null };
}

/**
 * The list. `documents`: [{ path, state: 'ok' | 'unreadable', section:
 * { entries } | null, diagnostic }]; `ledger`: { state: 'ok' | 'absent' |
 * 'unreadable', ledger_id, limits: [{ finding, k_id, path }], diagnostic };
 * `settling`: [{ path, k_id, finding, reason? }], the entries the reconcile
 * has yet to remove or lapse; `code`: null, or { state: 'ok' | 'absent' | <other>, entries, diagnostic }.
 */
export function reviewLimitsList({ documents = [], ledger = { state: 'absent', limits: [] }, code = null }) {
  const entries = [];
  const problems = [];
  const byQid = new Map();
  if (ledger.state === 'unreadable') problems.push({ source: 'ledger', reason: `the review ledger cannot be read${ledger.diagnostic ? ` (${ledger.diagnostic})` : ''}` });
  const ledgerLimits = ledger.state === 'ok' ? ledger.limits : [];
  const settling = ledger.settling ?? [];
  const settles = (path, id) => settling.find((s) => s.path === path && s.k_id === id);
  // A ledger finding that once held the entry and is no longer an active
  // limit (reopened, resolved, deferred again by a critique): a deferred
  // entry it names, still shown, suppresses nothing. One the section no
  // longer shows, or one the owner accepted since, is no concern of it.
  const former = ledger.state === 'ok' ? (ledger.former ?? []) : [];
  const formerly = (path, id) => former.find((s) => s.path === path && s.k_id === id);
  const reported = new Set();
  for (const doc of documents) {
    if (doc.state !== 'ok') {
      problems.push({ source: 'document', path: doc.path, reason: `the Known limits section cannot be read${doc.diagnostic ? ` (${doc.diagnostic})` : ''}` });
      continue;
    }
    for (const e of doc.section?.entries ?? []) {
      const qid = qualifiedLimitId(doc.path, e.id);
      const pending = settles(doc.path, e.id);
      if (pending !== undefined) {
        reported.add(qid);
        problems.push({ source: 'ledger', path: doc.path, qid, finding: pending.finding ?? null, reason: `an entry the reconcile has yet to settle${pending.reason ? ` (${pending.reason})` : ''}: run known-limits-reconcile; its finding is not suppressed` });
        continue;
      }
      const was = formerly(doc.path, e.id);
      if (was !== undefined && entryContent(e).state === 'deferred' && !ledgerLimits.some((l) => l.path === doc.path && l.k_id === e.id)) {
        reported.add(qid);
        problems.push({ source: 'ledger', path: doc.path, qid, finding: was.finding ?? null, reason: 'its ledger finding is no longer an active limit (reopened or resolved), yet the section still shows it as deferred: it suppresses nothing' });
        continue;
      }
      const held = ledgerLimits.find((l) => l.path === doc.path && l.k_id === e.id);
      const entry = {
        qid, source: 'document', path: doc.path, id: e.id, severity: e.severity, statement: e.statement,
        ...entryContent(e), revisit: e.revisit ?? null,
        ledger_finding: held === undefined ? null : held.finding,
        reopen: held === undefined ? 'note' : 'ledger',
      };
      byQid.set(qid, entry);
      entries.push(entry);
    }
  }
  const unreadable = new Set(documents.filter((d) => d.state !== 'ok').map((d) => d.path));
  for (const l of ledgerLimits) {
    if (unreadable.has(l.path) || settles(l.path, l.k_id) !== undefined) continue;
    const qid = qualifiedLimitId(l.path, l.k_id);
    const shown = byQid.get(qid);
    if (shown === undefined || shown.ledger_finding !== l.finding) {
      problems.push({ source: 'ledger', path: l.path, qid, finding: l.finding, reason: 'a ledger limit its document\'s section does not show: run known-limits-reconcile; its finding is not suppressed' });
    }
  }
  // A settling entry the section no longer shows (its section removed, or the
  // entry gone) is a problem too (C1-F1): the reconcile has not settled it.
  for (const s of settling) {
    const qid = qualifiedLimitId(s.path, s.k_id);
    if (reported.has(qid) || unreadable.has(s.path)) continue;
    reported.add(qid);
    problems.push({ source: 'ledger', path: s.path, qid, finding: s.finding ?? null, reason: `an entry the reconcile has yet to settle${s.reason ? ` (${s.reason})` : ''}, no longer shown in its section: run known-limits-reconcile; its finding is not suppressed` });
  }
  if (code !== null) {
    if (code.state !== 'ok' && code.state !== 'absent') {
      problems.push({ source: 'code', reason: `the code limits record cannot be read (${code.state}${code.diagnostic ? `: ${code.diagnostic}` : ''})` });
    } else {
      for (const e of code.entries ?? []) {
        entries.push({
          qid: qualifiedLimitId(null, e.id), source: 'code', path: null, id: e.id, severity: e.severity, statement: e.statement,
          ...entryContent(e), revisit: e.revisit ?? null, ledger_finding: null, reopen: 'note',
        });
      }
    }
  }
  return { v: REVIEW_LIMITS_VERSION, complete: problems.length === 0, entries, problems };
}
