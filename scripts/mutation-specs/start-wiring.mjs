// Mutation spec — do the tests of the start lifecycle's continuation wiring
// catch the defects they exist for? (ADR-0074, amendment of 2026-12-21, W1b:
// lib/phase-done.mjs, state.mjs continueResume, the continued accept and the lifecycle's blocks)
//
// Run: npm run mutate -- scripts/mutation-specs/start-wiring.mjs --only <up to 6 ids>
//
// WHY THIS NEEDS A SPEC AT ALL. A phase recorded as completed lets the chain
// enter the next one with nobody asked, and a phase entered with a claim
// passes a confirmation. Each case removes one guard, and the lifecycle then
// goes on over evidence that is not the phase's, a write it did not see, or a
// decision that is the owner's. The cases edit engineer's generated copies,
// so only its engineer cases see them.

const TW = 'tests/persona-pipeline/test-phase-done-writer.mjs';
const TB = 'tests/persona-pipeline/test-phase-boundary-runbook.mjs';
const TR = 'tests/persona-pipeline/test-bounded-refine-lifecycle.mjs';
const TC = 'tests/persona-pipeline/test-continue-check-cli.mjs';
const TL = 'tests/persona-pipeline/test-lifecycle-critique.mjs';

const DONE = 'plugins/engineer/scripts/lib/phase-done.mjs';
const STATE = 'plugins/engineer/scripts/state.mjs';
const BOUNDARY = 'plugins/engineer/core/skills/_shared/references/phase-boundary.md';
const CRITIQUE = 'plugins/engineer/core/skills/_shared/references/lifecycle-critique.md';

export const TESTS = [TW, TB, TR, TC, TL];

export const MUTATIONS = [
  {
    id: 'S1', file: DONE, tests: [TW],
    from: "  return i < 0 ? null : list.slice(i + 1);",
    to: "  return list;",
    why: 'a run settled before the phase was entered completes it',
  },
  {
    id: 'S2', file: DONE, tests: [TW],
    from: "  if (!completedSynthesis(last)) return no(",
    to: "  if (false) return no(",
    why: 'a failed or unavailable review completes its phase',
  },
  {
    id: 'S3', file: DONE, tests: [TW],
    from: "  return moved <= known ? null : `",
    to: "  return true ? null : `",
    why: 'writes that undo each other after a completion go unnoticed',
  },
  {
    id: 'S4', file: STATE, tests: [TB],
    from: "    if (status.mine !== true && status.liveness !== 'gone') {",
    to: "    if (false) {",
    why: 'a resume ends the claim of another session that still runs',
  },
  {
    id: 'S5', file: STATE, tests: [TR],
    from: "  if (phase?.verb !== 'refine' || frontmatter.verb !== 'refine' || claim?.transition !== `phase:${phase.id}`) return",
    to: "  if (claim === null) return null;\n  if (false) return",
    why: 'a batch passes without the owner in a session that holds no claim of the refine phase',
  },
  {
    id: 'S6', file: CRITIQUE, tests: [TL],
    from: '    DISPOSED="$(node "<plugin-root>/scripts/state.mjs" critique-cap-dispose \\\n',
    to: '    DISPOSED="$(printf \'{"disposition":"below-cap"}\' || true \\\n',
    why: 'a lifecycle goes on past the critique cap with a finding nobody deferred',
  },
  {
    id: 'S7', file: STATE, tests: [TR],
    from: "  if (ownerGate !== null) return `the owner gate ${ownerGate} is pending`;",
    to: "  if (false) return '';",
    why: 'a batch passes without the owner while a gate asks for them',
  },
  {
    id: 'S8', file: STATE, tests: [TC],
    from: "    if (approval?.state === 'current' && approval.doc.id !== before) return null;",
    to: "    if (approval?.state === 'current') return null;",
    why: 'an approval of an earlier decision answers the one made again',
  },
  {
    id: 'S9', file: DONE, tests: [TW],
    from: " && !entry.pending.includes(r.run_id)).at(-1);",
    to: ").at(-1);",
    why: 'a run of an earlier phase that settles late completes this one',
  },
  {
    id: 'S10', file: DONE, tests: [TW],
    from: "  if (phase.verb === 'critique' && !verification && !critiqueClosed()) return no(",
    to: "  if (false) return no(",
    why: 'a critique the cap refused, or one with no last write, completes its phase',
  },
  {
    id: 'S11', file: DONE, tests: [TW],
    from: "(phase.verb === 'critique' || afterPlan)",
    to: "phase.verb === 'critique'",
    why: 'a plan-verify completes the implementation',
  },
  {
    id: 'S12', file: STATE, tests: [TB],
    from: "  if (held !== null || moved || projectRevision(left.frontmatter) !== expected) return",
    to: "  if (false) return",
    why: 'a write another session makes during the resume is taken for its own',
  },
  {
    id: 'S13', file: STATE, tests: [TC],
    from: "${quoteEntryMarkers(phaseNote)}",
    to: "${phaseNote}",
    why: 'a note that quotes an entry marker begins a phase, whose evidence then starts elsewhere',
  },
  {
    id: 'S14', file: STATE, tests: [TB],
    from: "    if (r.revision !== undefined && r.revision !== next) moved = true;\n",
    to: "",
    why: 'a write another session makes between the resume\'s own two is taken for its own',
  },
  {
    id: 'S15', file: STATE, tests: [TC],
    from: "    if ((context.phase_entry ?? null) !== lastPhaseEntry(frontmatter, body)) {",
    to: "    if (false) {",
    why: 'an answer the owner gave before the decide was entered again approves the new one',
  },
  {
    id: 'S16', file: DONE, tests: [TW],
    from: "a.phase === phase.verb && a.type !== 'refine-verify' && ",
    to: "a.phase === phase.verb && ",
    why: 'a check of a refine\'s fixes completes the critique',
  },
  {
    id: 'S17', file: STATE, tests: [TB],
    from: " && fm.next_step_kind !== 'owner-decision';\n  const out",
    to: ";\n  const out",
    why: 'a resume goes past a judgment left to the owner',
  },
  {
    id: 'S18', file: STATE, tests: [TC],
    from: "toId !== 'end' && endChosen) {",
    to: "toId !== 'end' && false) {",
    why: 'the chain enters refine after the owner accepted the findings at the critique cap',
  },
  {
    id: 'S19', file: STATE, tests: [TC, TB],
    from: "    if (!keepsStep) applyNextStepWrite(",
    to: "    applyNextStepWrite(",
    why: 'a resume discards the owner\'s decision, and the lifecycle goes on without it',
  },
  {
    id: 'S20', file: DONE, tests: [TW],
    from: " && closedCritiqueAttempt(body) !== last.id) return",
    to: " && false) return",
    why: 'a review settled after the critique\'s finish completes the phase past the critique cap',
  },
  {
    id: 'S21', file: BOUNDARY, tests: [TB],
    from: ' --clear-next-step true \\\n',
    to: ' \\\n',
    why: 'a next step an earlier phase left holds the phase entered after it',
  },
  {
    id: 'S22', file: DONE, tests: [TW],
    from: " && a.type !== 'refine-verify' && a.type !== 'plan-verify';",
    to: ";",
    why: 'the critique\'s closing note names a check of a refine, and a critique it closed completes nothing',
  },
  {
    id: 'S23', file: STATE, tests: [TC],
    from: "!autopilotMode({ env, host }).active && frontmatter.workflow_type === 'start'",
    to: "!autopilotNamed(env) && frontmatter.workflow_type === 'start'",
    why: 'an autopilot variable a Codex resume ignores still drops the owner\'s decision',
  },
  {
    id: 'S24', file: CRITIQUE, tests: [TL],
    from: '    set --\n    echo "critique cap: the owner answered',
    to: '    set -- --clear-next-step true\n    echo "critique cap: the owner answered',
    why: 'a finish run again after the owner\'s answer at the cap drops the commit or the end they chose',
  },
  {
    id: 'S25', file: STATE, tests: [TL],
    from: "disposition: judged === null ? 'off' : 'gate', level: level.level, reason: level.reason ?? null, ...judged }",
    to: "disposition: 'off', level: level.level, reason: level.reason ?? null }",
    why: 'a finish run again with continuation off drops the owner\'s answer at the cap',
  },
  {
    id: 'S26', file: 'plugins/founder/scripts/state.mjs', tests: [TL],
    from: "return judged === null ? done('below-cap', { recorded: false }) : done('gate', judged);",
    to: "return done('below-cap', { recorded: false });",
    why: 'a finish run again after a grant drops the owner\'s answer where dispatch_target is off',
  },
  {
    id: 'S27', file: CRITIQUE, tests: [TL],
    from: '    set --\n    echo "critique cap: the owner answered',
    to: '    set -- --next-action "$NEXT_ACTION"\n    echo "critique cap: the owner answered',
    why: 'a finish run again after the owner\'s answer at the cap replaces their next action',
  },
  {
    id: 'S28', file: STATE, tests: [TC],
    from: " || (fm.verb === 'critique' && fm.next_step_kind === 'verb')));",
    to: '));',
    why: 'a resume drops the critique the owner chose at a gate, and the lifecycle goes on to refine',
  },
  {
    id: 'S29', file: 'plugins/founder/scripts/state.mjs', tests: [TC],
    from: "!phase.next.includes(toId) && !(toId === 'end' && endChosen)",
    to: '!phase.next.includes(toId)',
    why: 'the end the owner chose at the cap leads nowhere where the critique phase declares only refine',
  },
  {
    id: 'S30', file: 'plugins/founder/scripts/state.mjs', tests: [TC],
    from: "if (feedsRefine && ownerChoseEnd(fm)) toId = 'end';\n      else if",
    to: 'if',
    why: 'a boundary with no phase named takes the refine phase over the end the owner chose',
  },
  {
    id: 'S31', file: STATE, tests: [TC],
    from: "fm.next_step_kind === 'verb' && fm.next_step_verb === 'critique') {\n      facts.mismatch",
    to: 'false) {\n      facts.mismatch',
    why: 'the refine phase is admitted over the critique the owner chose',
  },
  {
    id: 'S32', file: STATE, tests: [TB],
    from: "  if (autopilotMode({ env, host }).active) return { state: 'autopilot', position",
    to: "  if (autopilotNamed(env)) return { state: 'autopilot', position",
    why: 'a variable a Codex resume ignores passes over another session\'s claim',
  },
  {
    id: 'S33', file: STATE, tests: [TC],
    from: "    if (outcome.state !== 'ok' && outcome.state !== 'absent') facts.unreadable",
    to: "    if (false) facts.unreadable",
    why: 'a critique outcome that cannot be read passes as no CRITICAL open at the plan approval',
  },
  {
    id: 'S34', file: STATE, tests: [TC],
    from: "const feedsRefine = phase.verb === 'critique' && phase.next.some(",
    to: "const feedsRefine = phase.verb === 'critique' || phase.next.some(",
    why: 'a commit left at the plan verification ends the lifecycle before its implementation',
  },
  {
    id: 'S35', file: STATE, tests: [TC],
    from: "if (toId === 'end' && feedsRefine",
    to: "if (false && feedsRefine",
    why: 'the end is admitted over the refine the owner chose',
  },
  {
    id: 'S36', file: STATE, tests: [TB],
    from: "  if (last.state === 'unreadable') return { ...out",
    to: "  if (false) return { ...out",
    why: 'a claim record that turned unreadable during the resume is passed over',
  },
  {
    id: 'S37', file: 'plugins/engineer/commands/start.md', tests: [TB],
    from: "  if grep -q -e \"case 'continue-resume'\"",
    to: "  if [ -z \"${AGENTIC_AUTOPILOT:-}\" ] && grep -q -e \"case 'continue-resume'\"",
    why: 'the resume block skips the claim check for a variable the command ignores',
  },
  {
    id: 'S38', file: STATE, tests: [TC],
    from: "if (toId === 'end' && feedsRefine",
    to: "if (toId === 'end' && !facts.step.completed && feedsRefine",
    why: 'the end is admitted over the refine the owner chose once the critique is completed',
  },
  {
    id: 'S39', file: 'plugins/engineer/commands/start.md', tests: [TB],
    from: '  elif [ $? -gt 1 ]; then',
    to: '  elif false; then',
    why: 'a search that failed reads as an older install, and the claim check is skipped',
  },
];
