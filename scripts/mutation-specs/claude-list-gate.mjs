// Mutation spec — do the tests catch a Claude plugin list that is parsed, or
// read as a definite answer, when its command did not succeed? (C15)
//
// Run: npm run mutate -- scripts/mutation-specs/claude-list-gate.mjs
//
// The Claude mirror of the Codex gate (ADR-0034, amendment of 2026-09-15). A
// timed-out, nonzero or signalled `claude plugin list` can leave a complete-
// looking partial stdout, and parsing it turns a list that decided nothing into
// install rows: bootstrap counts them `installed`, doctor reads their status.
// G1 removes the gate in machine-probe; G2 has doctor read a list that could
// not decide as a definite absence, which collapses unknown list evidence into
// the answer a successful list gives. G3 lets the settings executor run a Claude
// install planned from that unknown evidence (the peer review's finding). The
// critique's findings: G4 has doctor's Claude readiness row read unknown list
// evidence on a consumer checkout (no source, no cache) as `not_installed`; G5
// drops the unknown inventory from the hashed action, so a hash taken over the
// unknown plan admits the executable install a later empty list plans (§1.6); G6
// has bootstrap read a selection whose plugin list could not decide as
// `not-needed`, presenting the executor without a hash. The refine-verify's: G7
// feeds a failed list's text to the Claude feature detection; G8 has doctor's
// aggregate read a plugin as not_installed while the Claude list could not decide;
// G9 presents the unhashed executor for a mixed plan whose settings hash failed.

const T_PROBE = 'tests/runtime/test-machine-probe.mjs';
const T_DOCTOR = 'tests/runtime/test-doctor.mjs';
const T_PLAN = 'tests/runtime/test-plugin-management-plan.mjs';
const T_BOOT = 'tests/runtime/test-bootstrap-cli.mjs';

export const TESTS = [T_PROBE, T_DOCTOR, T_PLAN, T_BOOT];

export const MUTATIONS = [
  {
    id: 'G1', file: 'plugins/runtime/scripts/lib/machine-probe.mjs', tests: [T_PROBE, T_DOCTOR],
    from: "  const claudePluginList = claudePluginListEvidence.status === 'available'\n",
    to: '  const claudePluginList = true\n',
    why: 'a failed list command is parsed, so its partial stdout becomes install rows that bootstrap counts installed and doctor reads as list evidence',
    killed_by: [/a timed-out list gives no rows and unknown list evidence/, /a failed list with no independent evidence/],
  },
  {
    id: 'G2', file: 'plugins/runtime/scripts/doctor.mjs', tests: [T_DOCTOR],
    from: "  if (evidence.status !== 'available') {\n",
    to: '  if (false) {\n',
    why: 'doctor records a list that could not decide as a definite absence, so unknown Claude list evidence reads like a successful list that omits the plugin',
    killed_by: [/a failed list with no independent evidence/, /a failed list with independent evidence/],
  },
  {
    id: 'G3', file: 'plugins/runtime/scripts/lib/plugin-management-plan.mjs', tests: [T_PLAN],
    from: "  if (recommendation.host === 'claude' && recommendation.action === 'install-plugin' && recommendation.claude_inventory === 'unknown') {\n",
    to: '  if (false) {\n',
    why: 'runtime:settings executes a claude plugin install planned while the Claude list could not say whether the plugin is installed',
    killed_by: /a failed list: the install is blocked, not executable/,
  },
  {
    id: 'G4', file: 'plugins/runtime/scripts/doctor.mjs', tests: [T_DOCTOR],
    from: "    if (claudeList?.status === 'unknown') {\n",
    to: '    if (false) {\n',
    why: 'doctor reads a Claude list that could not decide, with no cache or source, as not_installed, and the experience criterion tells the operator to install',
    killed_by: /a failed list on a consumer checkout/,
  },
  {
    id: 'G5', file: 'plugins/runtime/scripts/lib/plugin-management-plan.mjs', tests: [T_PLAN],
    from: '      ...(plan.claude_inventory ? { claude_inventory: plan.claude_inventory } : {}),\n',
    to: '',
    why: 'the blocked install planned from unknown evidence hashes like the executable install a later successful empty list plans, so --expected-plan-hash admits an install whose need was never decided',
    killed_by: /the unknown→absent transition changes the plan hash/,
  },
  {
    id: 'G6', file: 'plugins/runtime/scripts/bootstrap.mjs', tests: [T_BOOT],
    from: '    : undecided.length > 0\n',
    to: '    : false\n',
    why: 'bootstrap labels plugin management not-needed while a selected plugin list could not decide, and presents the settings executor without a hash',
    killed_by: /a failed Claude plugin list leaves plugin management undecided/,
  },
  {
    id: 'G7', file: 'plugins/runtime/scripts/lib/machine-probe.mjs', tests: [T_PROBE],
    from: "  const claudeListText = pluginRaw.ok ? `${pluginRaw.stdout}\\n${pluginRaw.stderr}` : '';\n",
    to: "  const claudeListText = `${pluginRaw.stdout}\\n${pluginRaw.stderr}`;\n",
    why: "a failed list's error text marks Claude install and update commands available, which the settings gate accepts",
    killed_by: /a failed list's text never reaches the Claude feature detection/,
  },
  {
    id: 'G8', file: 'plugins/runtime/scripts/doctor.mjs', tests: [T_DOCTOR],
    from: "  if (!source?.present) return claudeListUnknown ? 'unverified' : 'not_installed';\n",
    to: "  if (!source?.present) return 'not_installed';\n",
    why: "doctor's plugin summary reports a definite absence while the Claude list could not decide",
    killed_by: /a failed list on a consumer checkout/,
  },
  {
    id: 'G9', file: 'plugins/runtime/scripts/bootstrap.mjs', tests: [T_BOOT],
    from: "  if (planHash.status === 'undecided' || (!planHash.hash && undecided.length > 0)) {\n",
    to: "  if (planHash.status === 'undecided') {\n",
    why: 'a mixed plan whose settings hash failed presents the unhashed executor, which plans afresh and may install a plugin whose list never decided',
    killed_by: /a mixed plan with undecided plugins and no settings hash/,
  },
];
