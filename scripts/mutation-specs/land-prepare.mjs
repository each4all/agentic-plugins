// Mutation spec — do the landing preparation helper's tests catch the defects
// its gates exist for (ADR-0062, amendment of 2026-11-11)?
//
// Run: npm run mutate -- scripts/mutation-specs/land-prepare.mjs
//
// Each case removes one gate that fails quietly: a push over a remote someone
// else moved, CI read from an older commit, a rebase that dropped a commit, a
// ref moved under a worktree that has the branch checked out, a run inside an
// autopilot step, a dry run that acts, a push with no committed comparison
// recorded, an inherited GIT_DIR that leads the scratch rebase to the checkout,
// a lineage that forgets its earlier pairs, a push to another repository than
// the one read, a Release-As line in a pull request body, a pull request body
// that loses or doubles the known limits deferred at the critique cap or the
// refine cap, an older engineer's unreadable record read as none, a second
// copy of the child left unread.

const T_PLAN = 'tests/orchestrator/test-land-prepare-plan.mjs';
const T_CLI = 'tests/orchestrator/test-land-prepare.mjs';

const LIB = 'plugins/orchestrator/scripts/lib/land-prepare-plan.mjs';
const CLI = 'plugins/orchestrator/scripts/land-prepare.mjs';

export const TESTS = [T_PLAN, T_CLI];

export const MUTATIONS = [
  {
    id: 'L1', file: LIB, tests: [T_PLAN, T_CLI],
    from: "  return `origin's branch is at ${remote.slice(0, 12)}",
    to: "  return null; `origin's branch is at ${remote.slice(0, 12)}",
    why: 'a remote branch someone else moved is accepted, and the push replaces their commit',
  },
  {
    id: 'L2', file: LIB, tests: [T_PLAN, T_CLI],
    from: '.filter((r) => r && r.headSha === head);',
    to: '.filter((r) => r);',
    why: 'a CI run on an older commit decides the readiness of the current head',
  },
  {
    id: 'L3', file: CLI, tests: [T_CLI],
    from: "      if (problem) refuse('rebase-changed-series',",
    to: "      if (false) refuse('rebase-changed-series',",
    why: 'a rebase that dropped a commit already upstream moves the branch',
  },
  {
    id: 'L4', file: CLI, tests: [T_CLI],
    from: '      else if (field === `branch refs/heads/${branch}` && at !== null) out.push(at);',
    to: '      else if (field === `branch refs/heads/${branch}` && at !== null) void at;',
    why: 'the branch ref moves while a worktree has it checked out, leaving its index behind (both checks)',
  },
  {
    id: 'L5', file: CLI, tests: [T_CLI],
    from: "  if (typeof env.AGENTIC_AUTOPILOT === 'string' && env.AGENTIC_AUTOPILOT !== '') {",
    to: '  if (false) {',
    why: 'the helper pushes from inside an autopilot step, past the worker no-push boundary',
  },
  {
    id: 'L6', file: CLI, tests: [T_CLI],
    from: '    if (!execute) break;',
    to: '    void 0;',
    why: 'a dry run rebases, pushes and opens a pull request',
  },
  {
    id: 'L7', file: CLI, tests: [T_CLI],
    from: "      if (!r.ok || !out || out.recorded !== true || out.commit !== commit) {",
    to: "      if (!out) {",
    why: 'a committed comparison the engineer did not record still lets the branch be pushed',
  },
  {
    id: 'L8', file: CLI, tests: [T_CLI],
    from: '  for (const k of SELECTOR_VARS) delete out[k];',
    to: '  void SELECTOR_VARS;',
    why: 'an inherited GIT_DIR points the scratch rebase at the checkout',
  },
  {
    id: 'L9', file: CLI, tests: [T_CLI],
    from: 'pairs.push({ before: r.before, after: r.after });',
    to: 'pairs.splice(0, pairs.length, { before: r.before, after: r.after });',
    why: 'the lineage keeps only its last pair, so a recorded rebase whose ref move never happened makes every later run refuse remote-moved (critique F2)',
  },
  {
    id: 'L10', file: CLI, tests: [T_CLI],
    from: "    if (problem && execute) refuse('push-destination',",
    to: "    if (false) refuse('push-destination',",
    why: 'a pushurl or url rewrite sends the push to another repository than the one whose pull request and CI are read (critique F3)',
  },
  {
    id: 'L11', file: LIB, tests: [T_PLAN],
    from: '    if (RELEASE_AS_RE.test(bare)) return',
    to: '    if (false) return',
    why: 'a Release-As line in a pull request body reaches the squash message, and release-please overrides the version (critique F4)',
  },
  {
    id: 'L12', file: CLI, tests: [T_CLI],
    from: '      const text = squashText(pr);',
    to: '      const text = effectiveText(commits);',
    why: "the printed squash command takes this invocation's inputs or the commit's text instead of the pull request the owner reviewed (critique round 2, G1)",
  },
  {
    id: 'L13', file: CLI, tests: [T_CLI],
    from: '        pr = prAgain.pr;\n',
    to: '        void prAgain;\n',
    why: 'the squash text comes from the pull request as read before this run edited it, so an override passed to an open pull request misses the squash command (refine-verify of G1)',
  },
  {
    id: 'L14', file: CLI, tests: [T_CLI],
    from: "      if (execute) refuse('limits-unknown', `the known limits engineer workflow ${child}'s critique deferred",
    to: "      if (false) refuse('limits-unknown', `the known limits engineer workflow ${child}'s critique deferred",
    why: 'a critique outcome the helper cannot read lets the pull request open without the known limits deferred at the cap (ADR-0072 Decision 2, item 3)',
  },
  {
    id: 'L15', file: LIB, tests: [T_PLAN, T_CLI],
    from: "    if (!headings.includes(line)) {",
    to: "    if (true) {",
    why: 'a body that already holds a known limits section (the commit body, an earlier run, an owner edit) gets a second one (ADR-0072 Decision 2, item 3; ADR-0073 Decision 5, item 2)',
  },
  {
    id: 'L16', file: CLI, tests: [T_CLI],
    from: "        bodyText = limitsBodyFor(pr);",
    to: "        bodyText = null;",
    why: 'an open pull request opened without the known limits section, or with a stale list, keeps that body while CI blocks landing (failed or still running), so its readers never see the known limits (ADR-0072 Decision 2, item 3)',
  },
  {
    id: 'L17', file: CLI, tests: [T_CLI],
    from: "        if (fix === null) break;",
    to: "        break;",
    why: 'an owner edit during the CI wait that removed the known limits section is not put right, and the merge commands are printed for a body without them (critique round 1, peer)',
  },
  {
    id: 'L18', file: LIB, tests: [T_PLAN, T_CLI],
    from: "  if (doc.status !== 'recorded') return unknown(",
    to: "  if (false) return unknown(",
    why: 'a record that is not recorded (oversize, unrecorded, a failed or unreviewed critique) carries only the earlier list, so the pull request publishes it as complete and misses what the latest critique deferred at its cap (critique round 1, C1-F3)',
  },
  {
    id: 'L19', file: CLI, tests: [T_CLI],
    from: "  const limitsWithheld = limitsUnknown.length > 0 || report.deferred_limits.carried === false || report.refine_limits.carried === false;",
    to: "  const limitsWithheld = false;",
    why: 'a ready pull request whose body does not carry the known limits as recorded, or whose limits cannot be read, still gets merge commands, so a merge publishes it without them (critique round 1, C1-F1; refine-verify)',
  },
  // ADR-0073 Decision 5, item 2 (S7) — the refine cap's limits, read from the
  // engineer's code limits record.
  {
    id: 'L20', file: CLI, tests: [T_CLI],
    from: "      if (execute) refuse('limits-unknown', `the known limits engineer workflow ${child}'s refine run",
    to: "      if (false) refuse('limits-unknown', `the known limits engineer workflow ${child}'s refine run",
    why: 'a code limits record the helper cannot read lets the pull request open without the limits the refine run left (ADR-0073 Decision 5, item 2)',
  },
  {
    id: 'L21', file: CLI, tests: [T_CLI],
    from: "  if (!r.ok) {\n    return { state: 'unknown', limits: [], reason: r.code === 2",
    to: "  if (!r.ok) {\n    return { state: 'none', limits: [], reason: r.code === 2",
    why: 'an installed engineer too old to read the code limits record reads as no limits, so the pull request lands without them (S7: unknown, never none)',
  },
  {
    id: 'L22', file: CLI, tests: [T_CLI],
    from: " || report.deferred_limits.carried === false || report.refine_limits.carried === false;",
    to: " || report.deferred_limits.carried === false;",
    why: "a ready pull request whose body lost only the refine cap's section still gets merge commands, so a merge publishes it without those limits (S7 plan v2, peer)",
  },
  {
    id: 'L23', file: CLI, tests: [T_CLI],
    from: "      if (reads.some((r) => !same(r, reads[0]))) {",
    to: "      if (false) {",
    why: 'a second archived copy of the child holding limits the first does not is never read, so the pull request lands without them (S7 owner decision O2)',
  },
];
