// Mutation spec — do the continued-step claim's tests catch the defects they
// exist for? (ADR-0074 Decision 4, item 3, implementation note of
// 2026-12-09: the claim's reducer in lib/continuation-records.mjs, its
// resolvers in lib/continue-claim.mjs and the writer in state.mjs)
//
// Run: npm run mutate -- scripts/mutation-specs/continue-claim.mjs
//
// WHY THIS NEEDS A SPEC AT ALL. The claim is an admission that fails closed:
// a second session that cannot prove the first one gone stays out, a check
// whose workflow moved since stops, an interrupted step's peer run or
// commit is reconciled before another step runs, a record this reader cannot
// read is never replaced, an executor that is not this session's host process
// takes nothing, and a snapshot is no change the check would stop on. Each
// case removes one guard. The reducer's cases edit the canonical library,
// which the small reducer tests import; the others edit engineer's generated
// copies, so only its engineer cases see them.

const TR = 'tests/persona-pipeline/test-continue-claim-records.mjs';
const TC = 'tests/persona-pipeline/test-continue-claim-cli.mjs';
const T = 'tests/persona-pipeline/test-continuation-records.mjs';
const TL = 'tests/persona-pipeline/test-continue-claim-executor-live.mjs';

const RECORDS = 'persona-pipeline/files/scripts/lib/continuation-records.mjs';
const CLAIM = 'plugins/engineer/scripts/lib/continue-claim.mjs';
const STATE = 'plugins/engineer/scripts/state.mjs';

export const TESTS = [TR, TC, T, TL];

export const MUTATIONS = [
  {
    id: 'L1', file: RECORDS, tests: [TR],
    from: "    if (liveness !== 'gone') {\n      return claimResult('held',",
    to: "    if (liveness === 'live') {\n      return claimResult('held',",
    why: 'a claim whose executor cannot be judged is taken over while that executor may still run',
  },
  {
    id: 'B1', file: STATE, tests: [TC],
    from: '      const basisMoved = revisionNow !== expectRevision ?',
    to: '      const basisMoved = false ?',
    why: 'a step claims over a workflow that changed since its check read the revision',
  },
  {
    id: 'R1', file: RECORDS, tests: [TR],
    from: "    if (keptOut) return unreconciled(`claim ${held.id} (${held.transition}), interrupted,`);",
    to: "    if (false) return unreconciled(`claim ${held.id} (${held.transition}), interrupted,`);",
    why: 'a step runs past an interrupted one whose peer run or commit is not reconciled',
  },
  {
    id: 'R2', file: RECORDS, tests: [TR],
    from: "    if (keptOut) return unreconciled(`claim ${held.id} (${held.transition})`);",
    to: "    if (false) return unreconciled(`claim ${held.id} (${held.transition})`);",
    why: 'a replayed step goes on while a peer run is pending, launching it again',
  },
  {
    id: 'F1', file: RECORDS, tests: [TR],
    from: '    if (revision - 1 !== held.revision) {',
    to: '    if (false) {',
    why: 'a second agent of one session replays a running step\'s claim and runs the step beside it',
  },
  {
    id: 'K1', file: RECORDS, tests: [TR],
    from: "  const keptOut = reconcileOpen || (commitPending && !commitStep);",
    to: '  const keptOut = reconcileOpen;',
    why: 'a step other than the commit step runs past commits the workflow made and has not recorded',
  },
  {
    id: 'K2', file: RECORDS, tests: [TR],
    from: "  const commitStep = next?.kind === 'commit' && typeof transition === 'string' && /^commit(:|$)/.test(transition);",
    to: "  const commitStep = next?.kind === 'commit';",
    why: 'a transition other than the commit runs past unrecorded commits because the next step names the commit',
  },
  {
    id: 'C1', file: RECORDS, tests: [TR],
    from: 'const endedIn = (last, budget) => Boolean(last && budget && budget.used > 0);',
    to: 'const endedIn = (last, budget) => Boolean(last && budget);',
    why: 'a stopped chain stays stopped after the owner opened a new budget, or, the other way, the fence is read from the clock',
  },
  {
    id: 'A1', file: RECORDS, tests: [TR],
    from: "  if (liveness === 'live') return { state: 'held',",
    to: "  if (false) return { state: 'held',",
    why: 'a second session abandons a claim whose executor still runs, and takes the workflow from under it',
  },
  {
    id: 'P1', file: CLAIM, tests: [TC],
    from: "pinned: { lstart: p.lstart, command: sealed(p.command) }",
    to: "pinned: { lstart: p.lstart, command: p.command }",
    why: 'a claim records the host\'s raw command line, which may carry a prompt, in the workflow',
  },
  {
    id: 'P2', file: CLAIM, tests: [TC],
    from: 'lstart: sealed(read.lstart),',
    to: 'lstart: read.lstart,',
    why: 'a macOS start ps printed in a locale the reader cannot split carries the whole command line into the workflow',
  },
  {
    id: 'U1', file: RECORDS, tests: [TR],
    from: "  const d = decodeDocument(CONTINUE_CLAIM_KEY, raw);\n  if (d.state === 'unreadable') return claimResult('unreadable', { diagnostic: d.diagnostic });\n",
    to: "  const d = decodeDocument(CONTINUE_CLAIM_KEY, raw);\n  if (d.state === 'unreadable') d.doc = null;\n",
    why: 'a claim record this reader cannot read is replaced by a new claim',
  },
  {
    id: 'E1', file: CLAIM, tests: [TL],
    from: '  if (ancestor === null) return unknown(',
    to: '  if (false) return unknown(',
    why: 'a process that is not this session\'s host is recorded as the executor',
  },
  {
    id: 'A2', file: STATE, tests: [TC],
    from: '      if (heldClaim) frontmatter[CONTINUE_CLAIM_KEY] = abandonClaim(',
    to: '      if (false) frontmatter[CONTINUE_CLAIM_KEY] = abandonClaim(',
    why: 'an archived workflow keeps a claim held, which no release can reach',
  },
  {
    id: 'D1', file: CLAIM, tests: [TC],
    from: "const USABLE_OUTCOMES = new Set(['passed', 'concerns', 'conflict']);",
    to: "const USABLE_OUTCOMES = new Set(['passed', 'concerns', 'conflict', 'skipped']);",
    why: 'a step that only recorded a skipped review reads as progress, so the chain goes on with no evidence',
  },
  {
    id: 'V1', file: RECORDS, tests: [TR],
    from: "  if ((before.evidence_digest ?? null) === null || (after.evidence_digest ?? null) === null) return true;",
    to: "",
    why: 'a step whose review evidence could not be read reads as progress, so the chain goes on with nothing to show',
  },
  {
    id: 'H1', file: STATE, tests: [TC],
    from: '    if (end < 0 || ((grows || holds) && fmBytes > FRONTMATTER_READ_MAX_BYTES)) {',
    to: '    if (end < 0 || (grows && fmBytes > FRONTMATTER_READ_MAX_BYTES)) {',
    why: 'a takeover that shrinks the record leaves a held claim in a frontmatter the entry brief cannot read',
  },
  {
    id: 'G1', file: STATE, tests: [TC],
    from: '    if (end < 0 || ((grows || holds) && fmBytes > FRONTMATTER_READ_MAX_BYTES)) {',
    to: '    if (end < 0 || fmBytes > FRONTMATTER_READ_MAX_BYTES) {',
    why: 'a release over a large frontmatter is refused, leaving the claim held',
  },
  {
    id: 'S1', file: STATE, tests: [T],
    from: '    await writeWorkflow(workflowPath, frontmatter, body, ownership, { keepRevision: true });\n',
    to: '    await writeWorkflow(workflowPath, frontmatter, body, ownership);\n',
    why: 'a turn end\'s snapshot moves the revision, so a chain resumed after it stops as if the workflow had changed',
  },
];
