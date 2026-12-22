// Mutation spec — do the continue check's tests catch the defects they exist
// for? (ADR-0074 Decision 5, items 1 and 2, and Decision 2, C2-continue-check:
// the decision in lib/continue-check.mjs, the gatherer in state.mjs and the
// context reading in lib/context-reading.mjs)
//
// Run: npm run mutate -- scripts/mutation-specs/continue-check.mjs
//
// WHY THIS NEEDS A SPEC AT ALL. The check is an admission that fails closed:
// a chain continues only when every condition of Decision 2 is shown, so
// each guard removed would let a chain run past what the owner keeps: a
// proposal below HIGH, a host where no claim can be verified, an autopilot
// run (which the driver decides), a verb that never made its last write, a
// plan approval lifted by a review older than the direction it reviews, a
// conflict nobody resolved, a refine left incomplete, a review hold at a verb
// step, an archive with no Phase 7 commit, a close result that is no file,
// and a context reading of a shape or a day the advice does not take. The cases edit
// engineer's generated copies, which the suites import for engineer, so only
// their engineer cases see them.

const TCORE = 'tests/persona-pipeline/test-continue-check-core.mjs';
const TCLI = 'tests/persona-pipeline/test-continue-check-cli.mjs';
const TCTX = 'tests/persona-pipeline/test-context-reading.mjs';

const CORE = 'plugins/engineer/scripts/lib/continue-check.mjs';
const STATE = 'plugins/engineer/scripts/state.mjs';
const READING = 'plugins/engineer/scripts/lib/context-reading.mjs';

const TORCH = 'tests/orchestrator/test-continue-check.mjs';
const TDONE = 'tests/orchestrator/test-done-runbook.mjs';
const OSTATE = 'plugins/orchestrator/scripts/state.mjs';

export const TESTS = [TCORE, TCLI, TCTX, TORCH, TDONE];

export const MUTATIONS = [
  {
    id: 'K1', file: CORE, tests: [TCORE],
    from: "f.confidence !== undefined && f.confidence !== null && f.confidence !== 'HIGH' ?",
    to: "f.confidence !== undefined && f.confidence !== null && false ?",
    why: 'a next step proposed at MEDIUM or LOW continues, where only HIGH does (Decision 2, item 2)',
  },
  {
    id: 'K2', file: CORE, tests: [TCORE],
    from: "['host-no-claim', (f) => (f.host === 'codex' ?",
    to: "['host-no-claim', (f) => (false ?",
    why: 'a chain on Codex continues with no claim any process can verify (Decision 4, item 3)',
  },
  {
    id: 'K3', file: STATE, tests: [TCLI],
    from: '  if (autopilotNamed(env)) return continueCheckAnswer({ autopilot: true }, ctx);\n',
    to: '',
    why: 'under an autopilot run the interactive check reads and may continue, where the driver decides every step (Decision 1, item 6)',
  },
  {
    id: 'K4', file: STATE, tests: [TCLI],
    from: "    facts.step = { completed: fm.terminal_marker === true, why: 'the verb has not made its last write (the terminal marker is unset)' };",
    to: "    facts.step = { completed: true, why: 'the verb has not made its last write (the terminal marker is unset)' };",
    why: 'a chain continues past a verb that has not made its last write',
  },
  {
    id: 'K5', file: STATE, tests: [TCLI],
    from: '  if (!(Number.isFinite(registered) && registered > approved)) {',
    to: '  if (false) {',
    why: 'a plan-verify made before the direction approval lifts the plan approval, so a plan reviewed against another direction runs on (Decision 3, item 2)',
  },
  {
    id: 'K7', file: STATE, tests: [TCLI],
    from: "  if (legacy) return stopWith(`plan-verify run ${legacy.run_id} is recorded with no attempt, so the latest review cannot be told`);",
    to: '',
    why: 'a newer plan-verify an older writer recorded with no attempt leaves an older attempt\'s pass lifting the plan approval',
  },
  {
    id: 'K8', file: STATE, tests: [TCLI],
    from: "    if (basename(dirname(path)) !== 'archive') {",
    to: '    if (false) {',
    why: 'a close result naming an active workflow is read as a finished close',
  },
  {
    id: 'K9', file: STATE, tests: [TCLI],
    from: '  return declared?.default_profile ?? null;',
    to: '  return p ?? null;',
    why: 'a compose given no profile is not read as the plan compose its command runs, so its plan approval is skipped (C1-F1)',
  },
  {
    id: 'K10', file: STATE, tests: [TCLI],
    from: '    if (paths !== null && regularFileProblem(paths.resolved) === null) continue;',
    to: '    continue;',
    why: 'every conflict reads as resolved, so a conflict the owner never saw continues (C1-F2)',
  },
  {
    id: 'K11', file: STATE, tests: [TCLI],
    from: "  return attempts.some((a) => a?.phase === 'critique' && CRITIQUE_REVIEW_TYPES.has(a?.type) && completedSynthesis(a)\n",
    to: "  return attempts.some((a) => a?.phase === 'critique' && CRITIQUE_REVIEW_TYPES.has(a?.type)\n",
    why: 'a critique whose run failed lifts the hold of a refine run that ended incomplete (C1-F3)',
  },
  {
    id: 'K12', file: STATE, tests: [TCLI],
    from: '  if (!gate.blocking) return;',
    to: '  return;',
    why: 'a review hold stops the commit only, and a verb step runs past a failed or unreadable review (C1-F4)',
  },
  {
    id: 'K13', file: STATE, tests: [TCLI],
    from: "    if (fm.current_phase !== 'commit-complete' || fm.terminal_marker !== true) return false;\n",
    to: '',
    why: 'a marked commit with no Phase 7 commit-complete write admits the archive (C1-F5)',
  },
  {
    id: 'K14', file: STATE, tests: [TCLI],
    from: '  if (notFile !== null) return { ok: false, why: `the close result cannot be read (${notFile})` };\n',
    to: '',
    why: 'a close result that is no regular file is opened, and a FIFO hangs the check (C1-F9)',
  },
  {
    id: 'K15', file: STATE, tests: [TCLI],
    from: '    if (--holds.count === 0) {',
    to: '    if (--holds.count >= 0) {',
    why: 'the first of two overlapping checks to end restores the environment while the other still reads, so its git reads take optional locks (C1-F6)',
  },
  {
    id: 'K16', file: READING, tests: [TCTX],
    from: "  return back === s || back === s.replace(/Z$/, '.000Z');",
    to: '  return true;',
    why: 'a reading measured on a day no calendar holds is cited (C1-F10)',
  },
  {
    id: 'K17', file: READING, tests: [TCTX],
    from: "    if ((report.reason !== null && report.reason !== undefined) || (report.status !== undefined && report.status !== 'measured')) {",
    to: '    if (false) {',
    why: 'a report that says it is no measurement is cited for the measured_context beside it (C1-F10)',
  },
  {
    id: 'K18', file: STATE, tests: [TCLI],
    from: '  const rows = Array.isArray(fm.ensemble_results) ? fm.ensemble_results : [];',
    to: '  const rows = Array.isArray(fm.ensemble_results) ? fm.ensemble_results.filter((r) => r?.phase === fm.verb) : [];',
    why: 'a conflict another phase left, its verb interrupted before its gate, is skipped by the next verb\'s step (refine-verify of C1-F2)',
  },
  {
    id: 'K19', file: STATE, tests: [TCLI],
    from: '    if (paths !== null && regularFileProblem(paths.resolved) === null) continue;',
    to: "    if (paths !== null && !/ENOENT/.test(regularFileProblem(paths.resolved) ?? '')) continue;",
    why: 'anything at the resolved name, a directory included, retires the conflict (refine-verify of C1-F2)',
  },
  {
    id: 'K20', file: STATE, tests: [TCLI],
    from: "  if (typeof p === 'string' && p !== '' && (declared?.profiles ?? []).includes(p)) return p;",
    to: "  if (typeof p === 'string' && p !== '') return p;",
    why: 'a compose recorded with a profile it does not know, which its command runs as a plan, skips the plan approval (refine-verify of C1-F1)',
  },
  {
    id: 'K21', file: STATE, tests: [TCLI],
    from: '        conflictFacts(fm, path, facts);\n',
    to: '',
    why: 'the archive runs past a conflict nobody resolved (refine-verify of C1-F4)',
  },
  {
    id: 'K22', file: STATE, tests: [TCLI],
    from: '        await holdFacts({ fm, leaving: true, facts });\n',
    to: '',
    why: 'the archive runs past a review hold or an incomplete refine run (refine-verify of C1-F3, C1-F4)',
  },
  {
    id: 'K23', file: STATE, tests: [TCLI],
    from: '  const holds = (globalThis[OPTIONAL_LOCKS_HOLDS] ??= { count: 0, prior: undefined });',
    to: '  const holds = (continueCheck.holds ??= { count: 0, prior: undefined });',
    why: 'each persona module counts its own checks, so one persona\'s check restores the environment under another\'s (refine-verify of C1-F6)',
  },
  {
    id: 'K24', file: STATE, tests: [TCLI],
    from: "    GIT_CONFIG_PARAMETERS: `${prior}'core.fsmonitor'='false'`,",
    to: "    GIT_CONFIG_PARAMETERS: `${prior}'core.fsmonitor.unused'='false'`,",
    why: 'a filesystem monitor hook the checkout configures runs during the check\'s git status, a write (refine-verify of C1-F4)',
  },
  {
    id: 'K25', file: STATE, tests: [TCLI],
    from: '  if (rows.length >= ENSEMBLE_RESULTS_RETENTION_CAP) {',
    to: '  if (false) {',
    why: 'a conflict the retention prune cut from a full list reads as no conflict (refine-verify of C1-F2)',
  },
  {
    id: 'K26', file: CORE, tests: [TCORE],
    from: '  const past = hits.filter((h) => !SITUATIONAL_STOPS.has(h.reason));',
    to: '  const past = hits;',
    why: 'an owner gate behind the level off is advised a new session, away from the conversation its resolution needs (critique 2 C2-F1)',
  },
  {
    id: 'K27', file: STATE, tests: [TCLI],
    from: "  if (gate === null && proposedVerb === 'refine') return { reason: 'owner-approval',",
    to: "  if (gate === null && proposedVerb === 'refine' && completedVerb !== 'decide' && completedVerb !== 'compose') return { reason: 'owner-approval',",
    why: 'a refine proposed after an approved direction or plan continues without the owner confirming its changes (critique 2 C2-F2)',
  },
  {
    id: 'K28', file: CORE, tests: [TCORE],
    from: "  const advised = past[0] ?? null;",
    to: '  const advised = hits.find((h) => Object.hasOwn(NEEDS_CONVERSATION, h.reason) || h.reason === \'end-of-deliverable\') ?? null;',
    why: 'a done proposed below HIGH reads as a clean seam, and a phase not yet complete as needing the conversation (refine-verify of C2-F1)',
  },
  {
    id: 'K29', file: CORE, tests: [TCORE],
    from: '      : capped && EXPLICIT_JUDGMENTS.has(past[1]?.reason) ? past[1] : null;',
    to: '      : null;',
    why: 'an owner gate already read is advised a new session because an ensemble list beside it is at its cap (refine-verify pass 2 of C2-F1)',
  },
  {
    id: 'K30', file: CORE, tests: [TCORE],
    from: "advised === null ? (ctx.cleanSeam ?? null) : null,",
    to: '(ctx.cleanSeam ?? null),',
    why: 'an archive a review hold stops is advised a new session as ready to archive (refine-verify pass 2 of C2-F1)',
  },
  {
    id: 'K31', file: CORE, tests: [TCORE],
    from: "const SITUATIONAL_STOPS = new Set(['level-off', 'host-no-claim',",
    to: "const SITUATIONAL_STOPS = new Set(['level-off', 'host-no-claim-x',",
    why: 'a ready archive on Codex is advised as an ordinary stop, not the new session its seam calls for (refine-verify pass 3 of C2-F1)',
  },
  {
    id: 'K32', file: CORE, tests: [TCORE],
    from: "  const capped = advised?.reason === 'unreadable' && facts?.unreadable?.what === ENSEMBLE_RESULTS_CAPPED;",
    to: "  const capped = advised?.reason === 'unreadable';",
    why: 'a gate read from a workflow the check cannot vouch for (an invalid close result) is advised as the owner\'s pending judgment (refine-verify pass 3 of C2-F1)',
  },
  {
    id: 'K33', file: CORE, tests: [TCORE],
    from: "'executor-unknown', 'context-threshold']);",
    to: "'executor-unknown', 'context-threshold', 'claim-held']);",
    why: 'a ready archive whose claim another live session holds is advised a new session, which cannot take the claim either (refine-verify pass 4 of C2-F1)',
  },
  {
    id: 'K34', file: STATE, tests: [TCLI],
    from: "facts.level = await resolveLevel({ repoRoot: checkout, autopilot: false, env: levelEnv });",
    to: "facts.level = await resolveLevel({ repoRoot: checkout, autopilot: false, env });",
    why: 'the level reads the read-only environment the check sets, whose GIT_CONFIG_PARAMETERS the runtime reads as a checkout override: every check reads off (critique 3 C3-F1)',
  },
  {
    id: 'K35', file: STATE, tests: [TCLI],
    from: "  facts.ownerDecision = fm.next_step_kind === 'owner-decision';",
    to: '  facts.ownerDecision = false;',
    why: 'a next step that is the owner\'s decision is passed over (critique 3 C3-F5)',
  },
  {
    id: 'K36', file: STATE, tests: [TCLI],
    from: '  facts.pendingRuns = Array.isArray(fm.pending_ensemble) ? fm.pending_ensemble.length : 0;',
    to: '  facts.pendingRuns = 0;',
    why: 'a chain continues while a peer run is still pending on the workflow (critique 3 C3-F5)',
  },
  {
    id: 'K37', file: STATE, tests: [TCLI],
    from: "  if (proposedVerb === 'critique' && target.phase?.gate !== 'plan-approval') {",
    to: '  if (false) {',
    why: 'the refine-critique loop loses its interactive cap (critique 3 C3-F5)',
  },
  {
    id: 'K38', file: STATE, tests: [TCLI],
    from: 'facts.critique = { criticalOpen: (read.doc.open_critical ?? 0) > 0,',
    to: 'facts.critique = { criticalOpen: false,',
    why: 'a chain leaves a critique past an open CRITICAL (critique 3 C3-F5)',
  },
  {
    id: 'K39', file: STATE, tests: [TCLI],
    from: "    if (approval?.state === 'current' && approval.doc.id !== before) return null;",
    to: '    if (engineer) return null;',
    why: 'compose runs after decide with no direction approval on record (critique 3 C3-F5)',
  },
  {
    id: 'K40', file: STATE, tests: [TCLI],
    from: "    facts.claim = { state: 'unreadable', why: `the claim cannot be read:",
    to: "    facts.claim = null && { state: 'unreadable', why: `the claim cannot be read:",
    why: 'a claim read that throws leaves no claim fact, and the step is admitted (critique 3 C3-F6)',
  },
  {
    id: 'K41', file: CORE, tests: [TCORE, TCLI],
    from: '  if (env !== undefined && env !== process.env) return env;',
    to: '  if (env !== undefined) return env;',
    why: 'a check that hands in the live process.env while another check holds it has the read-only GIT_CONFIG_PARAMETERS read as its own, and the level reads off (refine-verify of C3-F1)',
  },
  {
    id: 'K42', file: 'plugins/orchestrator/scripts/state.mjs', tests: ['tests/orchestrator/test-continue-check.mjs'],
    from: 'autopilot: false, env: callerEnvironment(env) }) };',
    to: 'autopilot: false, env }) };',
    why: 'a macro check overlapping a persona check reads the read-only environment, and the level reads off (refine-verify of C3-F1)',
  },
  {
    id: 'K6', file: READING, tests: [TCTX],
    from: "  if (keys !== 'atOrOverThreshold,measuredAt,source') return null;\n",
    to: '',
    why: 'a reading of another shape is cited as the measured context',
  },
  // W2-orch-wiring (ADR-0074 Decision 5, item 3, and Decision 6; O2 and O3 of
  // 2026-12-11) — done --no-commit's carried reason is a fail-closed binding:
  // each case lets a reason the close did not record, or one a close still
  // running wrote, complete a subtask in its owner's name.
  {
    id: 'W1', file: OSTATE, tests: [TORCH],
    from: "  if (claim.active) refuse(",
    to: "  if (false) refuse(",
    why: 'a close result is carried while the owner is still active: its close did not finish',
  },
  {
    id: 'W2', file: OSTATE, tests: [TORCH],
    from: "  if (values.terminal_marker !== 'true' || markerLines.length !== 1 || !/^terminal_marker:[ \\t]*true\\r?$/.test(markerLines[0])) {",
    to: "  if (false) {",
    why: 'an archived owner whose close never finished (no terminal marker) carries its reason',
  },
  {
    id: 'W3', file: OSTATE, tests: [TORCH, TDONE],
    from: "  if (recorded !== doc.close_reason) refuse(",
    to: "  if (false) refuse(",
    why: 'a close_reason the agent wrote, not the rationale the archived file records, is recorded as the reason',
  },
  {
    // The shared reducer's, since W1a (each persona's check takes the same
    // keys): the orchestrator's copy, which its check runs.
    id: 'W4', file: 'plugins/orchestrator/scripts/lib/continue-check.mjs', tests: [TORCH],
    from: "    if (!ADVICE_HINT_KEYS.includes(k)) {",
    to: "    if (false) {",
    why: 'the advice file names the command, a seam or a context reading, which are the check\'s own',
  },
  {
    id: 'W5', file: 'plugins/orchestrator/commands/done.md', tests: [TDONE],
    from: '[ -n "$CLOSE_RESULT" ] && [ "$WAIVE_DISPATCH" != true ] && [ "$HAS_REASON" -eq 0 ]; then CARRY_REASON=1; fi',
    to: '[ -n "$CLOSE_RESULT" ] && [ "$HAS_REASON" -eq 0 ]; then CARRY_REASON=1; fi',
    why: 'a --waive-dispatch completion takes its reason from the close result, where the owner must type one',
  },
  {
    id: 'W6', file: 'plugins/orchestrator/commands/done.md', tests: [TDONE],
    from: '  if [ "$CARRY_REASON" -eq 1 ]; then\n    node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" close-result-check',
    to: '  if false; then\n    node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" close-result-check',
    why: 'the block skips the check and records an empty reason for --no-commit --close-result',
  },
  {
    id: 'W7', file: OSTATE, tests: [TORCH],
    from: "  if (values.current_phase !== 'close-complete') refuse(",
    to: "  if (false) refuse(",
    why: 'a commit\'s archive, which printed no close result, carries the rationale its detail kept (critique of W2, peer finding 3)',
  },
  {
    id: 'W8', file: 'plugins/orchestrator/scripts/lib/command-args.mjs', tests: ['tests/orchestrator/test-command-args.mjs'],
    from: "  if (given.has('close-result') && fields.reason !== '' && !reasonAfterDashes) {",
    to: "  if (false) {",
    why: 'a --close-result path holding a space leaves its rest as a typed reason, which wins over the close result (critique of W2, peer finding 4)',
  },
  {
    id: 'W9', file: OSTATE, tests: [TORCH],
    from: "  if (!entry.isFile()) refuse(",
    to: "  if (false) refuse(",
    why: 'a link in an archive home stands for a file outside every home and vouches for its rationale (critique C1-F4)',
  },
  {
    id: 'W11', file: OSTATE, tests: [TORCH],
    from: "  if (values.terminal_marker !== 'true' || markerLines.length !== 1 || !/^terminal_marker:[ \\t]*true\\r?$/.test(markerLines[0])) {",
    to: "  if (values.terminal_marker !== 'true') {",
    why: 'a quoted "true", a second marker line or text after the value passes as a finished close (critique C1-F7, refine-verify)',
  },
  {
    id: 'W12', file: OSTATE, tests: [TORCH],
    from: "      cleanSeam: seamStands ? proposal.cleanSeam : null,",
    to: "      cleanSeam: proposal.cleanSeam,",
    why: 'a pending peer run, a stop that is no seam, gets the advice of a new deliverable (critique C1-F5)',
  },
  {
    id: 'W13', file: OSTATE, tests: [TORCH],
    from: "  const file = claim.files.find((f) => {",
    to: "  const file = [...claim.files, { path: doc.archived_to }].find((f) => {",
    why: 'an archived file of another subtask\'s owner is taken for this subtask\'s close: the owner match passes it on to the checks after (critique C1-F6; refine-verify: a removed guard only dereferenced undefined)',
  },
  {
    id: 'W14', file: OSTATE, tests: [TORCH],
    from: "  const workflowStop = allStops({ ...facts, host }).find((h) => h.reason !== 'level-off') ?? null;",
    to: "  const workflowStop = allStops({ ...facts, host }).find(() => true) ?? null;",
    why: 'at the default level (off) the first next after an approval loses the advice of a new deliverable (critique C2-F9)',
  },
  {
    id: 'W15', file: OSTATE, tests: [TORCH],
    from: "    if (Array.isArray(archiveBlocked) && archiveBlocked.length > 0) return out(",
    to: "    if (false) return out(",
    why: 'a terminal macro the Stop hook\'s gates block is proposed a manual archive (critique C2-F1)',
  },
  {
    id: 'W16', file: OSTATE, tests: [TORCH],
    from: "    if (children !== 0) archiveBlocked.push('no_active_engineer_children');",
    to: "    if (false) archiveBlocked.push('no_active_engineer_children');",
    why: 'an active engineer child of a terminal macro does not block its archive proposal (critique C2-F1)',
  },
  {
    id: 'W17', file: OSTATE, tests: [TORCH],
    from: "    if (typeof fm?.plan_approval_status === 'string') return out(",
    to: "    if (false) return out(",
    why: 'a plan written with no subtasks is proposed the plan that just ran, never its close (critique C2-F10)',
  },
  {
    id: 'W18', file: OSTATE, tests: [TORCH],
    from: "      children = await noActiveEngineerChildrenScan(checkout, ctx.workflowId);",
    to: "      children = await noActiveEngineerChildrenScan(repoRoot, ctx.workflowId);",
    why: 'a relative --repo-root makes the child scan refuse, so a ready archive reads blocked (refine-verify of C2-F1)',
  },
  {
    id: 'W19', file: OSTATE, tests: [TORCH],
    from: "    if (gate !== null && gate !== 'plan-approval') return out('/orchestrator:resume', `owner-gate:${gate}`, needs);",
    to: "    if (false) return out('/orchestrator:resume', `owner-gate:${gate}`, needs);",
    why: 'an empty plan whose conflict the owner has not resolved is proposed its close (refine-verify of C2-F10)',
  },
];
