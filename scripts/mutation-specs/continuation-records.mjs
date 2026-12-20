// Mutation spec — do the continuation records' tests catch the defects they
// exist for? (ADR-0074 Decision 7, item 2, implementation note of 2026-12-06:
// lib/continuation-records.mjs, read before any writer emits a record)
//
// Run: npm run mutate -- scripts/mutation-specs/continuation-records.mjs
//
// WHY THIS NEEDS A SPEC AT ALL. These readers ship a release before any
// writer, so that a session still running the older reader never misreads a
// newer record. Each guard below fails closed: a newer document interpreted,
// an orphan session turned into a read error that would stop every older
// workflow, a companion that outlives the next step it was written for, a
// detail taken as fresh after a later write, a key given twice letting a
// later value hide the first, a workflow-scoped record lost to an unrelated
// write, a claim whose executor no identity check can tell apart, a claim
// that turns its own step's detail stale. Each case removes one. The edits go to engineer's generated copies,
// so only its engineer cases see them.

const T = 'tests/persona-pipeline/test-continuation-records.mjs';
const TV = 'tests/persona-pipeline/test-verify-record.mjs';
const TP = 'tests/persona-pipeline/test-phase-done-records.mjs';

const LIB = 'plugins/engineer/scripts/lib/continuation-records.mjs';
const STATE = 'plugins/engineer/scripts/state.mjs';

export const TESTS = [T, TV, TP];

export const MUTATIONS = [
  {
    id: 'V1', file: LIB, tests: [T],
    from: '  if (doc.v !== CONTINUATION_VERSION) {\n',
    to: '  if (!Number.isSafeInteger(doc.v)) {\n',
    why: 'a document of a newer version is interpreted as this one instead of reading unreadable',
  },
  {
    id: 'O1', file: STATE, tests: [T],
    from: "  if (NEXT_STEP_SESSION_KEY in fm) validateNextStepSession(fm[NEXT_STEP_SESSION_KEY]);\n",
    to: "  if (NEXT_STEP_SESSION_KEY in fm) validateNextStepSession(fm[NEXT_STEP_SESSION_KEY]);\n  if (NEXT_STEP_SESSION_KEY in fm && !('next_step_kind' in fm)) throw new Error('next_step_session without a next step');\n",
    why: 'a session an older writer left beside a cleared next step makes the workflow unreadable',
  },
  {
    id: 'C1', file: STATE, tests: [T, TV],
    from: 'const NEXT_STEP_CLEAR_KEYS = Object.freeze([...NEXT_STEP_KEYS, ...NEXT_STEP_COMPANION_KEYS]);\n',
    to: 'const NEXT_STEP_CLEAR_KEYS = Object.freeze([...NEXT_STEP_KEYS]);\n',
    why: 'the companions outlive the next step a writer replaced or cleared',
  },
  {
    id: 'D1', file: LIB, tests: [T],
    from: "  } else if (typeof digest !== 'string' || decoded.doc.published_digest !== digest) {\n",
    to: "  } else if (typeof digest !== 'string') {\n",
    why: 'a detail reads fresh after a later write moved the workflow on',
  },
  {
    id: 'K1', file: STATE, tests: [T],
    from: '    if (CONTINUATION_KEY_SET.has(key) && Object.hasOwn(fm, key)) {\n',
    to: '    if (false) {\n',
    why: 'a continuation key given twice reads, its later value hiding the first',
  },
  {
    id: 'W1', file: STATE, tests: [T],
    from: 'const NEXT_STEP_CLEAR_KEYS = Object.freeze([...NEXT_STEP_KEYS, ...NEXT_STEP_COMPANION_KEYS]);\n',
    to: "const NEXT_STEP_CLEAR_KEYS = Object.freeze([...NEXT_STEP_KEYS, ...NEXT_STEP_COMPANION_KEYS, 'revision']);\n",
    why: 'a write that replaces the next step deletes a workflow-scoped record it does not own',
  },
  {
    id: 'F1', file: LIB, tests: [T],
    from: "      return `${at}.kind is not a fingerprint kind this reader knows (none, linux_proc_starttime, macos_lstart_command)`;\n",
    to: '      return null;\n',
    why: 'a claim whose executor fingerprint no identity check can use reads current, so a recovery could take over a live claim',
  },
  {
    id: 'P1', file: STATE, tests: [T],
    from: "  for (const k of [...PERSONA_CONTINUATION_KEYS, 'verify_handoff', 'verify_attempt', 'updated_at', 'last_snapshot']) delete fm[k];\n",
    to: "  for (const k of [...NEXT_STEP_COMPANION_KEYS, 'verify_handoff', 'verify_attempt', 'updated_at', 'last_snapshot']) delete fm[k];\n",
    why: 'the claim that reserves a step makes its detail stale, so a resume after a crash cannot replay it',
  },
  {
    id: 'N1', file: LIB, tests: [T],
    from: '  if (nestedDeeperThan(doc, DOCUMENT_MAX_DEPTH)) return',
    to: '  if (false) return',
    why: 'a document nested thousands deep in a member no validator walks reads current, and state.mjs read overflows formatting it',
  },
  {
    id: 'M1', file: LIB, tests: [T],
    from: '  return at.getUTCMonth() === month && at.getUTCDate() === day && at.getUTCDay() === weekday;\n',
    to: '  return true;\n',
    why: 'a pinned macOS start time no process has (Fri Feb 31) reads current, so the identity comparer takes the live executor for another process',
  },
  // W1b0 — phase_done, read a release before its writer (ADR-0063 D6).
  {
    id: 'PD1', file: LIB, tests: [TP],
    from: "  const form = PHASE_DONE_RESULT_FORMS.find((f) => f.length === keys.length && [...f].sort().every((k, i) => k === keys[i]));\n",
    to: "  const form = PHASE_DONE_RESULT_FORMS.find((f) => f.every((k) => keys.includes(k)));\n",
    why: 'a result naming two forms, or a form with extra members, reads current, so a writer\'s record is read by whichever form matches first',
  },
  {
    id: 'PD2', file: LIB, tests: [TP],
    from: "  if (typeof doc.phase !== 'string' || !PHASE_ID_RE.test(doc.phase) || bytes(doc.phase) > PHASE_ID_MAX_BYTES) return",
    to: "  if (typeof doc.phase !== 'string') return",
    why: 'any text reads as a phase id, so a record names a phase no lifecycle grammar admits',
  },
  {
    id: 'PD3', file: LIB, tests: [TP],
    from: "  else if (d.doc.verb !== fm.verb) why = 'the workflow runs another verb';\n",
    to: '',
    why: 'a record of another verb reads current at the same phase, though its own key is outside the digest that would show the change',
  },
  {
    id: 'PD4', file: LIB, tests: [TP],
    from: '  if (CANONICAL_TEXT_KEYS.has(key) && JSON.stringify(doc) !== raw) {\n',
    to: '  if (false) {\n',
    why: 'a record with a member given twice reads current with JSON.parse\'s last value, so a result of two forms or two verdicts hides the first',
  },
];
