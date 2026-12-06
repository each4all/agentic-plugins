// Mutation spec — do the refine-run record's tests catch the defects they
// exist for? (ADR-0073 Decision 1, implementation note of 2026-12-06:
// lib/refine-runs.mjs and state.mjs writeRefineRun)
//
// Run: npm run mutate -- scripts/mutation-specs/refine-runs.mjs
//
// WHY THIS NEEDS A SPEC AT ALL. The record bounds an interactive refine loop:
// a pass counted twice spends the owner's budget early, a pass counted on a
// synthesis that never completed spends it on nothing, and a third pass
// opened without the owner's grant, or a run ended on a newer run's behalf,
// takes the decision from the owner. Each guard below fails closed, and its
// case removes it.
//
// Groups: S the once-only settle and its evidence, B the budget, R the run
// binding, K the re-critique-only pass (K-2), C the critique that starts a
// new budget, L the review record the evidence comes from, V the record's own
// validation. The edits go to engineer's generated copies, so only its
// engineer cases see them.

const T = 'tests/persona-pipeline/test-refine-runs.mjs';

const LIB = 'plugins/engineer/scripts/lib/refine-runs.mjs';
const STATE = 'plugins/engineer/scripts/state.mjs';

export const TESTS = [T];

export const MUTATIONS = [
  // ---- S: the once-only settle and its evidence ----------------------------
  {
    id: 'S1', file: LIB, tests: [T],
    from: "  if (pass.state === 'settled') {\n    return {",
    to: "  if (pass.state === 'never') {\n    return {",
    why: 'a rerun of a settle, or a retry with a fresh attempt, is not answered as already settled',
  },
  {
    id: 'S2', file: LIB, tests: [T],
    from: "      || (attempt.outcome === 'unavailable' && PEER_NEVER_ANSWERED.has(attempt.error_kind ?? attempt.reason));\n",
    to: "      || attempt.outcome === 'unavailable';\n",
    why: 'a launched run that closed unavailable with no kind saying its peer never answered spends a pass',
  },
  {
    id: 'S7', file: LIB, tests: [T],
    from: "      || (attempt.outcome === 'unavailable' && PEER_NEVER_ANSWERED.has(attempt.error_kind ?? attempt.reason));\n",
    to: "      || false;\n",
    why: 'on a host where the peer is missing or logged out, every pass stays open although its synthesis was made locally',
  },
  {
    id: 'S8', file: LIB, tests: [T],
    from: "const PEER_NEVER_ANSWERED = new Set(['peer_cli_not_found', 'peer_unauthenticated']);\n",
    to: "const PEER_NEVER_ANSWERED = new Set(['peer_cli_not_found', 'peer_unauthenticated', 'peer_invocation_error']);\n",
    why: 'a peer killed by a signal after some output (an invocation error) spends a pass as if it never answered',
  },
  {
    id: 'S3', file: LIB, tests: [T],
    from: '    if (mark >= 0 ? attemptOrder.indexOf(attempt.id) <= mark : ms(began) <= ms(pass.opened_at)) throw stale();\n',
    to: '    if (mark >= 0 && attemptOrder.indexOf(attempt.id) <= mark) throw stale();\n',
    why: 'once the review record dropped the pass\'s mark, an attempt begun in the second the pass opened settles it',
  },
  {
    id: 'S4', file: LIB, tests: [T],
    from: '  return Object.hasOwn(NO_RUN_COUNTING, attempt.reason) && NO_RUN_COUNTING[attempt.reason] === attempt.outcome;\n',
    to: "  return attempt.outcome === 'skipped' || attempt.outcome === 'unavailable';\n",
    why: 'a skip with no reason given (unspecified) or the owner\'s spends a pass with no synthesis made',
  },
  {
    id: 'S5', file: LIB, tests: [T],
    from: '  const at = isNoRunAttempt(attempt) ? attempt?.recorded_at : attempt?.registered_at;\n',
    to: '  const at = attempt?.registered_at ?? attempt?.recorded_at;\n',
    why: 'a launched run with no registration recorded qualifies on its closing time',
  },
  {
    id: 'S6', file: LIB, tests: [T],
    from: "  return isIso(at) ? at : null;\n",
    to: "  return typeof at === 'string' ? at : null;\n",
    why: 'an attempt whose start time no calendar holds (month 99, February 30) settles a pass or reopens a budget',
  },
  // ---- B: the budget --------------------------------------------------------
  {
    id: 'B1', file: LIB, tests: [T],
    from: "    if (run.final_grant !== 'open') {\n",
    to: "    if (run.final_grant !== 'open' && false) {\n",
    why: 'a third pass opens without the owner\'s final-pass grant',
  },
  // ---- R: the run binding ---------------------------------------------------
  {
    id: 'R1', file: LIB, tests: [T],
    from: "  if (run.id !== runId) throw new RefineRunError(`refine run ${runId} is not the open run (${run.id} is); nothing was written`, 'run-mismatch');\n",
    to: '',
    why: 'a delayed or replayed call opens a pass in, or ends, a newer run',
  },
  // ---- K: the re-critique-only pass (K-2) -----------------------------------
  {
    id: 'K1', file: LIB, tests: [T],
    from: "  if (state === 'complete' && last?.recritique_only && last.converged === false) {\n",
    to: '  if (false) {\n',
    why: 'a run completes on a re-critique that did not converge (the designer\'s convergence evidence is ignored)',
  },
  {
    id: 'K2', file: LIB, tests: [T],
    from: "    if (run.state === 'complete' && lastSettled?.recritique_only && lastSettled.converged === false) return",
    to: '    if (false) return',
    why: 'a record that ended complete on a re-critique that did not converge reads as valid',
  },
  // ---- C: the critique that starts a new budget ------------------------------
  {
    id: 'C1', file: STATE, tests: [T],
    from: "          return listed.some((a) => a?.phase === 'critique' && CRITIQUE_REVIEW_TYPES.has(a?.type) && completedSynthesis(a)\n",
    to: "          return listed.some((a) => a?.phase === 'critique' && CRITIQUE_REVIEW_TYPES.has(a?.type)\n",
    why: 'a critique whose run failed starts a new budget after an incomplete end',
  },
  {
    id: 'C2', file: STATE, tests: [T],
    from: '            && attemptBegan(a) !== null && Date.parse(attemptBegan(a)) > Date.parse(iso));\n',
    to: "            && Date.parse(a.recorded_at ?? '') > Date.parse(iso));\n",
    why: 'a critique begun before an incomplete end, closed after it, starts a new budget',
  },
  {
    id: 'C3', file: STATE, tests: [T],
    from: "          return listed.some((a) => a?.phase === 'critique' && CRITIQUE_REVIEW_TYPES.has(a?.type) && completedSynthesis(a)\n",
    to: "          return listed.some((a) => a?.phase === 'critique' && completedSynthesis(a)\n",
    why: 'a plan-verify recorded under the critique phase starts a new budget after an incomplete end',
  },
  {
    id: 'V1', file: LIB, tests: [T],
    from: '&& ISO_RE.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 19) === v.slice(0, 19);\n',
    to: '&& ISO_RE.test(v);\n',
    why: 'a record whose pass opened at a time no calendar holds reads as valid, and that pass takes stale evidence',
  },
  // ---- L: the review record the evidence comes from ----------------------------
  {
    id: 'L1', file: STATE, tests: [T],
    from: "        if (reviewUnusable) throw unusable('no pass opens, since no attempt could be recorded to settle it');\n",
    to: '',
    why: 'a pass opens on a review record this reader cannot use, and no attempt could settle it',
  },
];
