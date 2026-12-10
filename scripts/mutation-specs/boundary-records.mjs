// Mutation spec — do the boundary records' tests catch the defects they
// exist for? (ADR-0074 Decision 5, item 2, implementation note of
// 2026-12-10: the first write's basis, the commit's projection and the next
// step's detail, in state.mjs, phase7-commit.mjs and the finalize runbooks)
//
// Run: npm run mutate -- scripts/mutation-specs/boundary-records.mjs
//
// WHY THIS NEEDS A SPEC AT ALL. Each piece fails closed: a continued step's
// first write refuses a workflow that moved since its check read it, by the
// revision or, for a writer that moves none, by the digest; the commit's
// admission refuses a basis that moved; the orchestrator's writeback refuses
// a macro that moved; a detail file changed since its check is refused; the
// finalize stops before its first write on a file the last write would
// refuse; and a verb next step recorded without its arguments records no
// detail, so it never reads as complete. Each case removes one of them. The
// cases edit engineer's generated copies (and the orchestrator's own
// state.mjs), so only the engineer suites, and the orchestrator's, see them.
// The cases of the critique of 2026-12-10 (B2 on) hold the driver's wiring
// to the locked compare, which its read-only precheck hides from any stale
// basis given before it: the tests move the workflow after the precheck
// through git's fsmonitor hook, which Phase 7's scans run.

const TB = 'tests/persona-pipeline/test-first-write-basis.mjs';
const TW = 'tests/persona-pipeline/test-next-step-detail-writer.mjs';
const TO = 'tests/orchestrator/test-first-write-basis.mjs';
const TV = 'tests/persona-pipeline/test-verify-runbooks.mjs';

const STATE = 'plugins/engineer/scripts/state.mjs';
const PHASE7 = 'plugins/engineer/scripts/phase7-commit.mjs';
const STOP = 'plugins/engineer/scripts/stop-archive.mjs';
const ORCH = 'plugins/orchestrator/scripts/state.mjs';
const COMPOSE = 'plugins/engineer/commands/compose.md';

export const TESTS = [TB, TW, TO, TV];

export const MUTATIONS = [
  {
    id: 'P1', file: STATE, tests: [TB],
    from: '    assertFirstWriteBasis(frontmatter, body, expected, workflowPath);\n    if (projected !== undefined && projected.projected !== projection.expected) {',
    to: '    if (projected !== undefined && projected.projected !== projection.expected) {',
    why: "Phase 7's execute commits over a workflow that changed since the continue check read it",
  },
  {
    id: 'D1', file: STATE, tests: [TB],
    from: '  const digestMoved = digestNow !== expected.digest;',
    to: '  const digestMoved = false;',
    why: 'a first write goes on over a change by a writer that moves no revision (an older release)',
  },
  {
    id: 'H1', file: STATE, tests: [TW],
    from: '  if (sha256 !== sha) {\n    throw new Error(`--next-step-detail-file ${file} changed since next-step-detail-check read it;',
    to: '  if (false) {\n    throw new Error(`--next-step-detail-file ${file} changed since next-step-detail-check read it;',
    why: 'the last write records a next-step.json other than the one the check held to the rules',
  },
  {
    id: 'O1', file: ORCH, tests: [TO],
    from: '    assertFirstWriteBasis(frontmatter, body, expected, workflowPath);\n    ensureMutable(frontmatter);',
    to: '    ensureMutable(frontmatter);',
    why: "the orchestrator's writeback records a subtask over a macro that changed since the check read it",
  },
  {
    id: 'W1', file: COMPOSE, tests: [TV],
    from: '      || { echo "✗ The last write would refuse next-step.json in TEXT_DIR',
    to: "      || DETAIL_SHA='' || { echo \"✗ The last write would refuse next-step.json in TEXT_DIR",
    why: 'the finalize settles and writes the note before the last write drops a next-step.json it refused',
  },
  {
    id: 'N1', file: STATE, tests: [TW],
    from: '  if (input === undefined) return takesInput ? null : { args: {}, rationale: null };',
    to: '  if (input === undefined) return { args: {}, rationale: null };',
    why: 'a verb next step recorded without its arguments reads as one whose invocation needs none',
  },
  // Critique of 2026-12-10: the driver's wiring to the locked compare, which
  // its own read-only precheck hides from every stale basis given before it.
  {
    id: 'B2', file: PHASE7, tests: [TB],
    from: '  if (basis !== undefined) out.basis = basis;\n',
    to: '',
    why: "Phase 7's commit and recovery paths stop passing the basis to beginCommit, so a write after the precheck commits",
  },
  {
    id: 'S2', file: PHASE7, tests: [TB],
    from: '      recordDetail: true,\n      basis,\n',
    to: '      recordDetail: true,\n',
    why: "autopilot's staging-set gate records its gate over a workflow that changed after the precheck",
  },
  {
    id: 'G1', file: PHASE7, tests: [TB],
    from: "  if (BASIS_FLAGS.some((k) => flags[k] !== undefined)) process.env.GIT_OPTIONAL_LOCKS = '0';\n",
    to: '',
    why: "a refused continued commit rewrites the index's stat cache, so 'nothing written' does not hold for the index",
  },
  {
    id: 'R1', file: PHASE7, tests: [TB],
    from: "    if (basis !== undefined && basis !== null) {\n      return basisRefusal(",
    to: "    if (false) {\n      return basisRefusal(",
    why: 'a continued step whose workflow was archived since the check exits 1 with no basis-moved refusal, so its caller never runs the check again',
  },
  {
    id: 'E1', file: PHASE7, tests: [TB],
    from: "    if (optionalLocks === undefined) delete process.env.GIT_OPTIONAL_LOCKS;\n    else process.env.GIT_OPTIONAL_LOCKS = optionalLocks;\n",
    to: '',
    why: "an in-process caller of main() keeps the GIT_OPTIONAL_LOCKS=0 a continued step set, and its later git commands inherit it",
  },
  {
    id: 'C2', file: PHASE7, tests: [TB],
    from: "projection_checked: checks?.projection === true }",
    to: "projection_checked: true }",
    why: 'a close or the staging-set gate says it compared a projection it never compared',
  },
  {
    id: 'A1', file: STOP, tests: [TB],
    from: '  if (basis === undefined) {\n    try {\n      await snapshot({',
    to: '  if (true) {\n    try {\n      await snapshot({',
    why: 'the checked archive writes a snapshot before its compare, so a refused or gated continued archive writes',
  },
  {
    id: 'T1', file: STATE, tests: [TB],
    from: '          // its detail, as at every writer of one.\n          recordDetail: cliNextStep(flags) !== undefined,\n',
    to: '          // its detail, as at every writer of one.\n',
    why: 'set-terminal writes a next step with no detail, which every reader takes as missing',
  },
];
