// Mutation spec — do the critique outcome tests catch the defects they exist
// for? (ADR-0072 groundwork: lib/critique-outcome.mjs and state.mjs
// projectCritiqueOutcome)
//
// Run: npm run mutate -- scripts/mutation-specs/critique-outcome.mjs
//
// WHY THIS NEEDS A SPEC AT ALL. ADR-0072's readers will let a subtask proceed
// on this record alone, so a reader that takes a stale, failed or unrecorded
// critique as current, or a writer that binds the record to an attempt that
// is not this critique's, would let a change through with nobody seeing it
// at the time.
//
// Groups: C the currency rule (the reader), B the binding to the settled
// attempt (the writer), E the rule of which attempts vouch, R a no-run
// attempt's registration at its preflight, S the staged input a finish takes,
// L and P the ledger generation bound to its attempt and pinned from preflight
// to finish. The
// edits go to engineer's generated copies, so only its engineer cases see
// them.

const T = 'tests/persona-pipeline/test-critique-outcome.mjs';

const LIB = 'plugins/engineer/scripts/lib/critique-outcome.mjs';
const STATE = 'plugins/engineer/scripts/state.mjs';

export const TESTS = [T];

export const MUTATIONS = [
  // ---- C: the currency rule --------------------------------------------------
  {
    id: 'C1', file: LIB, tests: [T],
    from: "  if (decoded.doc.run !== identity) return out(false, 'stale');\n",
    to: '',
    why: 'a record of an earlier critique run reads current after a new critique began (an interrupted critique leaves the clean one current)',
  },
  {
    id: 'C4', file: LIB, tests: [T],
    from: "  if (latest === null || latest.id !== decoded.doc.review_attempt) return out(false, 'superseded');\n",
    to: '',
    why: 'a retry registered after the record (open, failed or superseded) leaves the earlier clean outcome current',
  },
  // ---- B: the binding to the settled attempt ----------------------------------
  {
    id: 'B1', file: STATE, tests: [T],
    from: "  } else if (attempt.placeholder ? (attempt.noRun === true || attempt.judged === true) && !critiqueAttemptVouches(attempt) : !critiqueAttemptVouches(attempt)) {\n",
    to: "  } else if (attempt.placeholder ? (attempt.noRun === true || attempt.judged === true) && !critiqueAttemptVouches(attempt) : typeof attempt.run_id !== 'string' && !critiqueAttemptVouches(attempt)) {\n",
    why: 'a critique whose launched peer attempt failed records its findings as a clean outcome',
  },
  // ---- E: which attempts vouch (C2-F1) ----------------------------------------
  {
    id: 'E1', file: STATE, tests: [T],
    from: "  } else if (attempt.placeholder ? (attempt.noRun === true || attempt.judged === true) && !critiqueAttemptVouches(attempt) : !critiqueAttemptVouches(attempt)) {\n",
    to: "  } else if (attempt.placeholder ? (attempt.noRun === true || attempt.judged === true) && !critiqueAttemptVouches(attempt) : typeof attempt.run_id === 'string' && !critiqueAttemptVouches(attempt)) {\n",
    why: 'a critique whose peer was unavailable (a no-run attempt other than local-only) records its findings as a clean outcome',
  },
  // ---- R: a no-run attempt registered at its preflight (C2-F2) ---------------
  {
    id: 'R1', file: STATE, tests: [T],
    from: "    await registerNoRunCritiqueAttempt(workflowPath, { attemptId: id, host, env });\n",
    to: "",
    why: 'a no-run retry in flight, interrupted or refused at its preflight, leaves the earlier attempt\'s clean outcome current',
  },
  {
    id: 'B2', file: STATE, tests: [T],
    from: "  if (launched) return latest.run_id === settledRunId && typeof latest.registered_at === 'string' ? latest : null;\n",
    to: "  if (launched) return latest;\n",
    why: 'the record binds to whatever attempt is listed last, not the run its finalize settled (a replayed finish takes a retry\'s outcome)',
  },
  {
    id: 'B3', file: STATE, tests: [T],
    from: "  return all.slice(from).filter((a) => a?.phase === 'critique');\n",
    to: "  return all.filter((a) => a?.phase === 'critique');\n",
    why: 'an attempt of an earlier critique run, settled after the next Phase 0, is bound to the new run',
  },
  {
    id: 'S1', file: STATE, tests: [T],
    from: "  const name = stageFileName(target.runId, attemptId);\n",
    to: "  const name = names.find((n) => n !== stageFileName(target.runId, attemptId)) ?? stageFileName(target.runId, attemptId);\n",
    why: 'a finish takes whichever input is staged in its operation, not the one its own finalize staged (a replay records a later attempt\'s findings)',
  },
  // ---- L: the ledger generation bound to its attempt --------------------------
  {
    id: 'L1', file: STATE, tests: [T],
    from: "    const projected = pinned && ledgerGenerationOf(gen, attempt, runAttempts)\n",
    to: "    const projected = pinned\n",
    why: 'a retry publishes the generation an earlier attempt of the run closed, which it never reviewed',
  },
  {
    id: 'P1', file: STATE, tests: [T],
    from: "    const pinned = assumeSettled || samePin(input.stagedLedger ?? null, critiqueLedgerPin(ledger));\n",
    to: "    const pinned = true;\n",
    why: 'a generation another critique-scope opened and closed between the preflight and the finish is published as this critique\'s',
  },
];
