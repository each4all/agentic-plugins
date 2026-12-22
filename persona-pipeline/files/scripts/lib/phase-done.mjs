// ADR-0074 Decision 5, item 2 (W1b) — what completes a phase of a
// /<persona>:start lifecycle. The shape of the record (`phase_done`) and when
// it reads current are lib/continuation-records.mjs's; this module holds the
// writer's rule and the check's: where a phase was entered, which result
// settled since then completes it, and which writes since the record the
// check can account for. Pure: the state CLI reads the workflow under its
// lock and writes what this returns.
//
// A verb and a settled result can both be an earlier run's of the same phase,
// and a failed run settles a result too. So each entry of a declared phase
// leaves one marker line in the body, which names the revision its write gave
// and the last results there were before it; only a result settled after the
// last marker is the phase's. The marker opens with `<!-- agentic:`, which
// ends the note before it (lib/direction-records.mjs), so an approval bound to
// that note stays as it was.

import { CONTINUE_CLAIM_KEY, PHASE_DONE_NO_RUN_REASONS, decodeDocument, projectDirection, projectRevision } from './continuation-records.mjs';
import { REVIEW_ATTEMPTS_KEY, decodeReviewAttempts, isReviewType } from './review-attempts.mjs';
import { REFINE_RUNS_KEY, completedSynthesis, projectRefineRuns } from './refine-runs.mjs';

const ENTRY_PREFIX = '<!-- agentic: phase entry ';
const CLOSED_PREFIX = '<!-- agentic: critique closed ';
const ENTRY_RE = /^<!-- agentic: phase entry (\{.*\}) -->$/;
const REVIEW_VERBS = new Set(['compose', 'critique']);
const RUN_VERBS = new Set(['investigate', 'frame', 'decide']);
// The verdicts of a non-review run whose synthesis was made. Every other word
// (failed, degraded, aborted, one this version does not know) completes no
// phase. A `conflict` completes one only once the owner resolved it.
const SYNTHESIZED = new Set(['agreed', 'resolved', 'pass', 'concerns', 'conflict']);

const idOrNull = (v) => (typeof v === 'string' && v !== '' ? v : null);
const rowsOf = (fm) => (Array.isArray(fm.ensemble_results) ? fm.ensemble_results : []);
const attemptsOf = (fm) => {
  const d = decodeReviewAttempts(fm[REVIEW_ATTEMPTS_KEY]);
  if (d.state === 'absent') return { ok: true, attempts: [] };
  return d.state === 'ok' ? { ok: true, attempts: d.doc.attempts } : { ok: false, why: `the review attempts read ${d.state}` };
};

const pendingOf = (fm) => (Array.isArray(fm.pending_ensemble) ? fm.pending_ensemble : []).map((e) => idOrNull(e?.run_id)).filter((id) => id !== null);

/**
 * The marker line of an entry to `phase` (`verb` its verb) whose write gives
 * the workflow `revision`: the last ensemble result, review attempt and ended
 * refine run the workflow held before it, or null where it held none; the
 * runs dispatched and not settled yet, whose results are an earlier phase's
 * whenever they land; and the direction approval recorded, which is no answer
 * to a decision this phase makes anew.
 */
export function phaseEntryMarker(frontmatter, { phase, verb, revision }) {
  const reviews = attemptsOf(frontmatter);
  const refine = projectRefineRuns(frontmatter[REFINE_RUNS_KEY]);
  return `${ENTRY_PREFIX}${JSON.stringify({
    phase, verb, revision,
    run: idOrNull(rowsOf(frontmatter).at(-1)?.run_id),
    attempt: idOrNull(reviews.ok ? reviews.attempts.at(-1)?.id : null),
    refine: idOrNull(refine.last_ended?.id),
    pending: pendingOf(frontmatter),
    approval: idOrNull(projectDirection(frontmatter).approval.doc?.id),
  })} -->`;
}

/**
 * The line under a lifecycle critique's closing note that names the review
 * attempt its finish settled, and so took through the critique cap: a review
 * settled after it has no finish of its own.
 */
export const critiqueClosedMarker = (frontmatter) => {
  const reviews = attemptsOf(frontmatter);
  const last = reviews.ok ? reviews.attempts.filter(isCritiqueReview).at(-1) : undefined;
  return `${CLOSED_PREFIX}${JSON.stringify(idOrNull(last?.id))} -->`;
};

/** The attempt the body's last closing note names, or null for none. */
export function closedCritiqueAttempt(body) {
  const line = String(body ?? '').split('\n').map((l) => l.replace(/\r$/, '')).findLast((l) => l.startsWith(CLOSED_PREFIX) && l.endsWith(' -->'));
  if (line === undefined) return null;
  try { return idOrNull(JSON.parse(line.slice(CLOSED_PREFIX.length, -' -->'.length))); } catch { return null; }
}

const isCritiqueReview = (a) => a !== null && typeof a === 'object' && a.phase === 'critique' && a.type !== 'refine-verify' && a.type !== 'plan-verify';

/**
 * A note or a heading a caller gives, with any marker in it broken: only the
 * write that enters a phase notes an entry, and text that quotes one (a review
 * of a workflow, a pasted record) begins no phase's evidence again.
 */
export function quoteEntryMarkers(text) {
  if (typeof text !== 'string') return text;
  return [ENTRY_PREFIX, CLOSED_PREFIX].reduce((t, prefix) => t.replaceAll(prefix, `<!-- quoted: ${prefix.slice('<!-- '.length)}`), text);
}

/**
 * The entries the body notes, oldest first. A line that is no marker this
 * version writes is none; one that names a revision the workflow has not
 * reached is a quoted or hand-made one, and is none either.
 */
export function phaseEntries(body, { revision = Infinity } = {}) {
  const out = [];
  for (const raw of String(body ?? '').split('\n')) {
    const m = ENTRY_RE.exec(raw.replace(/\r$/, ''));
    if (m === null) continue;
    let e;
    try { e = JSON.parse(m[1]); } catch { continue; }
    if (e === null || typeof e !== 'object' || typeof e.phase !== 'string' || typeof e.verb !== 'string') continue;
    if (!Number.isSafeInteger(e.revision) || e.revision < 1 || e.revision > revision) continue;
    // An entry's revision only grows: an older marker quoted in a later note
    // is not another entry.
    if (out.length > 0 && e.revision <= out.at(-1).revision) continue;
    out.push({ phase: e.phase, verb: e.verb, revision: e.revision, run: idOrNull(e.run), attempt: idOrNull(e.attempt), refine: idOrNull(e.refine),
      pending: Array.isArray(e.pending) ? e.pending.filter((id) => typeof id === 'string') : [], approval: idOrNull(e.approval) });
  }
  return out;
}

const no = (why) => ({ ok: false, why });
const yes = (result, entryRevision) => ({ ok: true, result, entry_revision: entryRevision });

// The rows of a list after the one the entry names as its last. A named row no
// longer listed (pruned) leaves the boundary unknown.
function since(list, last, idOf) {
  if (last === null) return list;
  const i = list.findIndex((x) => idOf(x) === last);
  return i < 0 ? null : list.slice(i + 1);
}

/**
 * Whether the workflow, as a write leaves it, completes the lifecycle phase
 * `phase` (its declaration), and with which result. `{ ok: true, result,
 * entry_revision }`, or `{ ok: false, why }`.
 *
 * - `lifecycle`: the persona's declaration, for the plan's verification.
 * - `noRun`: why no run launched, for a phase whose verb dispatches no review
 *   (such a settle records nothing on the workflow, so its caller names it).
 * - `conflictOpen(rows)`: whether a recorded conflict still stands.
 * - `holdOpen`: whether a refine run's follow-up hold waits on the owner.
 * - `critiqueClosed`: whether the critique phase that feeds the refine phase
 *   ended with its finish (its ledger closed, its attempt settled, the critique
 *   cap judged, its note written): a settled attempt alone does not show it.
 * - `feeding`: the critique attempt that fed the refine run `last_ended`, for
 *   a run closed with no settled pass; null when it cannot be told.
 */
export function phaseCompletion(frontmatter, body, { phase, lifecycle, noRun = null, conflictOpen = () => false, holdOpen = false, critiqueClosed = () => false, feeding = () => null }) {
  const fm = frontmatter ?? {};
  if (fm.workflow_type !== 'start') return no('the workflow is not a start lifecycle');
  if (fm.terminal_marker === true) return no('the workflow has made its terminal write');
  if (fm.current_phase !== phase.id) return no(`the workflow is at ${JSON.stringify(fm.current_phase ?? null)}, not ${phase.id}`);
  if (fm.verb !== phase.verb) return no(`the workflow's verb is ${fm.verb}, not ${phase.id}'s ${phase.verb}`);
  if (typeof fm.awaiting_owner_gate === 'string' && fm.awaiting_owner_gate !== '') return no(`the owner gate ${fm.awaiting_owner_gate} is pending`);
  if (holdOpen) return no('a refine run left a follow-up hold the owner has not taken');
  if (Array.isArray(fm.pending_ensemble) && fm.pending_ensemble.length > 0) return no('a peer run is dispatched and not settled');
  const refine = projectRefineRuns(fm[REFINE_RUNS_KEY]);
  if (refine.state !== 'ok' && refine.state !== 'absent') return no('the refine runs cannot be read');
  if (refine.open_run) return no(`refine run ${refine.open_run.id} is open`);
  const entries = phaseEntries(body, { revision: projectRevision(fm) });
  const entry = entries.at(-1);
  if (entry === undefined || entry.phase !== phase.id || entry.verb !== phase.verb) return no(`no entry of ${phase.id} is the workflow's last (an older release entered it, or another phase was entered since)`);
  if (noRun !== null && !PHASE_DONE_NO_RUN_REASONS.includes(noRun)) return no(`${JSON.stringify(noRun)} is not a no-run reason (${PHASE_DONE_NO_RUN_REASONS.join(', ')})`);
  const standing = () => conflictOpen(rowsOf(fm));

  if (RUN_VERBS.has(phase.verb)) {
    const rows = since(rowsOf(fm), entry.run, (r) => r?.run_id);
    if (rows === null) return no('the ensemble results no longer list the last one before the phase');
    // A run in flight when the phase was entered is an earlier phase's,
    // whenever it settles.
    const row = rows.filter((r) => r?.phase === phase.verb && !isReviewType(r?.ensemble_type) && !entry.pending.includes(r.run_id)).at(-1);
    if (row === undefined) return noRun === null ? no(`no ${phase.verb} run settled since ${phase.id} was entered, and no reason names why none launched`) : yes({ no_run: noRun }, entry.revision);
    if (noRun !== null) return no(`run ${row.run_id} settled in ${phase.id}: a run launched`);
    if (!SYNTHESIZED.has(row.verdict)) return no(`run ${row.run_id} settled ${row.verdict}`);
    if (row.verdict === 'conflict' && standing()) return no(`the conflict of run ${row.run_id} stands`);
    return yes({ run: row.run_id, verdict: row.verdict }, entry.revision);
  }
  if (noRun !== null) return no(`${phase.id}'s review names its own no-run reason in its settle`);

  if (phase.verb === 'refine') {
    const run = refine.last_ended;
    if (!run || run.id === entry.refine) return no(`no refine run ended since ${phase.id} was entered`);
    if (run.state !== 'complete') return no(`refine run ${run.id} ended ${run.state}`);
    if (run.last_pass === null) {
      const fed = feeding(run);
      return typeof fed === 'string' ? yes({ refine_run: run.id, feeding_attempt: fed }, entry.revision) : no(`the critique that fed refine run ${run.id} cannot be told`);
    }
    const reviews = attemptsOf(fm);
    if (!reviews.ok) return no(reviews.why);
    const id = run.last_pass.attempt?.id;
    const a = reviews.attempts.find((x) => x?.id === id);
    if (a === undefined) return no(`the attempt of refine run ${run.id}'s last pass is not recorded`);
    if (!completedSynthesis(a)) return no(`the attempt ${a.id} of refine run ${run.id}'s last pass is no completed synthesis`);
    if (a.outcome === 'conflict' && standing()) return no(`the conflict of attempt ${a.id} stands`);
    return yes({ attempt: a.id, outcome: a.outcome }, entry.revision);
  }

  if (!REVIEW_VERBS.has(phase.verb)) return no(`${phase.verb} is not a verb a phase runs`);
  const reviews = attemptsOf(fm);
  if (!reviews.ok) return no(reviews.why);
  // The plan's verification (the phase the plan approval follows) judges the
  // plan-verify its plan phase settled: the compose verb's own review, which
  // no critique count reads. So its evidence begins at that phase's entry, and
  // only when that is the entry right before this one: a verification entered
  // again needs a plan-verify of its own, since the plan may have changed.
  const verification = phase.gate === 'plan-approval';
  let from = entry;
  if (verification) {
    const before = entries.at(-2);
    const leads = before === undefined ? undefined : lifecycle.phases.find((p) => p.id === before.phase);
    if (leads !== undefined && leads.next.includes(phase.id)) from = before;
  }
  const list = since(reviews.attempts, from.attempt, (a) => a?.id);
  if (list === null) return no('the review attempts no longer list the last one before the phase');
  // A plan-verify judges a plan: it is no critique, and no review of what is
  // composed once the plan was verified. A refine-verify judges a refine's
  // fixes, whatever phase it was settled under: it completes neither.
  const planned = lifecycle.phases.findIndex((p) => p.gate === 'plan-approval');
  const afterPlan = planned >= 0 && lifecycle.phases.findIndex((p) => p.id === phase.id) > planned;
  const judges = (a) => (verification ? a.type === 'plan-verify' : a.phase === phase.verb && a.type !== 'refine-verify' && !(a.type === 'plan-verify' && (phase.verb === 'critique' || afterPlan)));
  const mine = list.filter((a) => a !== null && typeof a === 'object' && judges(a));
  const open = mine.find((a) => a.state === 'open');
  if (open !== undefined) return no(`review attempt ${open.id} is open`);
  const last = mine.at(-1);
  if (last === undefined) return no(`no ${verification ? 'plan-verify' : phase.verb} review settled since ${from.phase} was entered`);
  if (!completedSynthesis(last)) return no(`review attempt ${last.id} settled ${last.outcome}: no completed synthesis`);
  if (phase.verb === 'critique' && !verification && !critiqueClosed()) return no(`the critique of ${phase.id} has not made its last write (its finish: the note Lifecycle critique closed)`);
  if (phase.verb === 'critique' && !verification && closedCritiqueAttempt(body) !== last.id) return no(`the critique's finish did not settle review attempt ${last.id}, so the critique cap never judged it: enter ${phase.id} again`);
  if (last.outcome === 'conflict' && standing()) return no(`the conflict of review attempt ${last.id} stands`);
  return yes({ attempt: last.id, outcome: last.outcome }, entry.revision);
}

/**
 * Whether every write since a current `phase_done` (`doc`) is one the check
 * can account for. The digest already shows that nothing the workflow holds
 * changed; two writes that undo each other restore it, so the revisions
 * between the record and now are counted against the claim record: the entered
 * step's claim released, an owner's budget opened, a claim taken. Null when
 * they are accounted for, else why not.
 */
export function unaccountedWrites(frontmatter, doc) {
  const moved = projectRevision(frontmatter) - doc.revision;
  if (moved === 0) return null;
  const d = decodeDocument(CONTINUE_CLAIM_KEY, frontmatter[CONTINUE_CLAIM_KEY]);
  if (d.state === 'unreadable') return 'the claim record cannot be read, so the writes since the phase completed cannot be told';
  const at = Date.parse(doc.recorded_at);
  const after = (iso) => Date.parse(iso) >= at;
  let known = 0;
  if (d.doc?.last && after(d.doc.last.ended_at)) known += 1;
  if (d.doc?.budget?.opened_by === 'owner' && after(d.doc.budget.opened_at)) known += 1;
  if (d.doc?.claim && d.doc.claim.revision > doc.revision) known += 1;
  return moved <= known ? null : `${moved} write(s) followed the phase's completion, and its claims account for ${known}`;
}
