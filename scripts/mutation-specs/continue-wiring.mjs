// Mutation spec — do the tests of the verbs' continuation wiring catch the
// defects they exist for? (ADR-0074, implementation note of 2026-12-20, W1a:
// continue-step's begin, basis and release in state.mjs, and the continued
// step's entry in the runbooks)
//
// Run: npm run mutate -- scripts/mutation-specs/continue-wiring.mjs
//
// WHY THIS NEEDS A SPEC AT ALL. A continued step writes only over the basis
// its check read, under the claim it took: a write after the take, a basis
// of another workflow or claim, advice the check would not take, and a
// first write that never compares the basis each let a step run over a
// workflow it did not read. Each case removes one guard. The cases edit
// engineer's generated copies, so only its engineer cases see them.

const TC = 'tests/persona-pipeline/test-continue-check-cli.mjs';
const TE = 'tests/persona-pipeline/test-continue-chain-e2e.mjs';
const TK = 'tests/persona-pipeline/test-continue-check-core.mjs';

const STATE = 'plugins/engineer/scripts/state.mjs';
const FRAME = 'plugins/engineer/commands/frame.md';
const COMPOSE = 'plugins/engineer/commands/compose.md';
const CHECK = 'plugins/engineer/scripts/lib/continue-check.mjs';

export const TESTS = [TC, TE, TK];

export const MUTATIONS = [
  // W1 (the revision compared after the take) is gone: every content write
  // moves the publication digest too, which W6 holds, so removing the
  // revision comparison alone is an equivalent mutation.
  {
    id: 'W2', file: STATE, tests: [TC],
    from: "  if (status?.claim?.id !== b.claim_id) throw refuse(",
    to: "  if (false) throw refuse(",
    why: 'a step enters on a basis whose claim another step holds now, or none does',
  },
  {
    id: 'W3', file: STATE, tests: [TC],
    from: "  if (typeof workflowPath !== 'string' || workflowPath === '' || real(workflowPath) !== real(b.workflow_path)) throw refuse(",
    to: "  if (typeof workflowPath !== 'string' || workflowPath === '') throw refuse(",
    why: 'a step of one workflow writes on the basis another workflow\'s check read',
  },
  {
    id: 'W4', file: STATE, tests: [TC],
    from: "      sessionAdviceFromInput({ host, inputText: JSON.stringify(advice), defaultCheckout: resolvePath(repoRoot), format: 'text', measuredContext: null });",
    to: '      void 0;',
    why: 'advice the session-advice reader refuses is taken into the check',
  },
  {
    id: 'W5', file: FRAME, tests: [TE],
    from: '  set -- --expect-revision "${BASIS_LINE%% *}" --expect-digest "${BASIS_LINE#* }"\n',
    to: '  :\n',
    why: 'a continued step\'s resume writes without the basis its check read',
  },
  {
    id: 'W6', file: STATE, tests: [TC],
    from: '    if (projectRevision(frontmatter) !== taken.revision || digest !== out.plan.claim.expect_digest || claimId === null) {',
    to: '    if (projectRevision(frontmatter) !== taken.revision || claimId === null) {',
    why: 'a body edited by hand between the claim and the basis (no revision moved) is taken as the basis',
  },
  {
    id: 'W7', file: STATE, tests: [TC],
    from: "  if (status.mine !== true) throw refuse(",
    to: "  if (false) throw refuse(",
    why: 'another session holding the directory enters on this session\'s claim',
  },
  {
    id: 'W8', file: STATE, tests: [TC],
    from: "  if (status.claim.revision !== b.revision) throw refuse(",
    to: "  if (false) throw refuse(",
    why: 'a basis.json edited to a later revision lets a step write over a workflow its check never read',
  },
  {
    id: 'W9', file: STATE, tests: [TC],
    from: "  if (typeof transition !== 'string' || transition === '' || transition !== b.transition) throw refuse(",
    to: "  if (false) throw refuse(",
    why: 'a basis taken for one step lets another step write',
  },
  // The critique of W1a (2026-12-20).
  {
    id: 'W10', file: COMPOSE, tests: [TE],
    from: "trap 'ENTRY_RC=$?; continue_entry_failed' EXIT\n",
    to: ':\n',
    why: 'an entry that stops before its basis check leaves the claim held',
  },
  {
    id: 'W11', file: STATE, tests: [TC],
    from: "    if (!isDeepStrictEqual(given, step.args)) throw refuse(",
    to: "    if (false) throw refuse(",
    why: 'args.json replaced after the begin runs another target under the claim',
  },
  {
    id: 'W12', file: CHECK, tests: [TK],
    from: "  const rendersAs = (command) => typeof command === 'string' && ['claude', 'codex'].some((h) => displayCommand(inv, h) === command);",
    to: "  const rendersAs = (command) => typeof command === 'string';",
    why: 'an answer whose command is not its validated invocation is run',
  },
  {
    id: 'W13', file: CHECK, tests: [TK],
    from: "      if (/(^|\\s)-/.test(v)) return unrepresentable(",
    to: "      if (false) return unrepresentable(",
    why: 'free text that reads as a flag (--size=minor) overrides the typed arguments',
  },
  {
    id: 'W14', file: STATE, tests: [TC],
    from: "    if (CONTINUE_RELEASE_ENDED.has(r?.state)) return '';",
    to: "    return '';",
    why: 'a release after the take that did not end the claim is silent',
  },
];
