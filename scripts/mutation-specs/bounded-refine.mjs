// Mutation spec — do the bounded refine tests catch the defects they exist for?
// (ADR-0073 Decisions 1 to 3, amendment of 2026-12-16: the reference
// core/skills/_shared/references/bounded-refine.md and finish-verb's refusal)
//
// Run (seven checks of at most 6 ids):
//      npm run mutate -- scripts/mutation-specs/bounded-refine.mjs --only B1,B2,B3,B4,B5,B6
//      npm run mutate -- scripts/mutation-specs/bounded-refine.mjs --only B7,B8,B9,B10,B11,B12
//      npm run mutate -- scripts/mutation-specs/bounded-refine.mjs --only B13,B14,B15,B16
//      npm run mutate -- scripts/mutation-specs/bounded-refine.mjs --only B17,B18,B19,B20,B21,B22
//      npm run mutate -- scripts/mutation-specs/bounded-refine.mjs --only B23,B24,B25,B26
//      npm run mutate -- scripts/mutation-specs/bounded-refine.mjs --only B27,B28,B29
//      npm run mutate -- scripts/mutation-specs/bounded-refine.mjs --only B30,B31,B32,B33,B34,B35,B36,B37
//
// WHY THIS NEEDS A SPEC AT ALL. The record counts passes only when the
// runbook's blocks hold their order: a pass opened over an unjudged one, a
// refine closed with its run open, or a lifecycle counted as a standalone
// refine each passes the bound unseen. Each guard below fails closed, and its
// case removes it.

const T = 'tests/persona-pipeline/test-bounded-refine.mjs';
const GATES = 'tests/persona-pipeline/test-bounded-refine-gates.mjs';

const REF = 'plugins/engineer/core/skills/_shared/references/bounded-refine.md';
const FOUNDER_REF = 'plugins/founder/core/skills/_shared/references/bounded-refine.md';
const FOUNDER_STATE = 'plugins/founder/scripts/state.mjs';

const DOCS = 'tests/persona-pipeline/test-bounded-refine-documents.mjs';
const LIFE = 'tests/persona-pipeline/test-bounded-refine-lifecycle.mjs';
const REJECTED = ['limits', 'refusals', 'evidence'].map((n) => `tests/persona-pipeline/test-bounded-refine-rejected-${n}.mjs`);
const BATCH = 'tests/persona-pipeline/test-refine-batch.mjs';
const STATE = 'plugins/engineer/scripts/state.mjs';

export const TESTS = [T, GATES, DOCS, LIFE, BATCH, ...REJECTED];

export const MUTATIONS = [
  {
    id: 'B1', file: REF, tests: [T],
    from: 'process.exit(noted||run.final_grant==="open"||fix?0:1)',
    to: 'process.exit(0)',
    why: 'pass 2 opens over a pass 1 nobody judged, so an open recurring finding or an unfixable blocker never reaches the owner',
  },
  {
    id: 'B2', file: FOUNDER_STATE, tests: [T],
    from: '      if (open !== null) throw new Error(`finish-verb: ${open}; nothing was written`);',
    to: '      if (false) throw new Error(`finish-verb: ${open}; nothing was written`);',
    why: 'a refine closes its workflow with its run open, so what it left open is judged by no one',
  },
  {
    id: 'B3', file: REF, tests: [T], count: 2,
    from: 'process.stdout.write("stopped "+r.open_run.id+" at gate "+c.gate.id);else process.exit(3)}',
    to: 'process.stdout.write("stopped "+r.open_run.id+" at gate "+c.gate.id);else process.stdout.write("stopped "+r.open_run.id+" at gate none")}',
    why: 'the finalize (standalone or a lifecycle\'s, which compute the end alike) records a stop for the owner while a pass is open and no gate is set, so the command ends with nothing to answer',
  },
  {
    id: 'B4', file: REF, tests: [T],
    from: '      NEXT_STEP_KIND=commit\n      NEXT_STEP_VERB=\'\'\n',
    to: '',
    why: 'a run that left known limits closes its workflow on the critique, so the commit body never lists them',
  },
  {
    id: 'B5', file: REF, tests: [T],
    from: 'if(f.verb!=="refine"||f.current_phase==="phase-7-commit"||f.current_phase==="phase-0-resume")process.exit(4);',
    to: '',
    why: 'a lifecycle starts a refine run before its refine phase, so a run is counted for a phase that never reached refine',
  },
  {
    id: 'B6', file: REF, tests: [GATES],
    from: 'if(typeof m.workflow_path!=="string"||!same(m.workflow_path,w))process.exit(2);process.stdout.write(id)\' "$DISPATCH_DIR"',
    to: 'process.stdout.write(id)\' "$DISPATCH_DIR"',
    why: 'a pass settles the run of another workflow, so it counts a review that never saw its edits',
  },
  {
    id: 'B7', file: REF, tests: [T],
    from: '&&e.critique_since!==true',
    to: '&&f.next_step_kind',
    why: 'a resume that cleared the next step makes a completed run read as done, and the refine starts another run with a new budget',
  },
  {
    id: 'B8', file: REF, tests: [GATES],
    from: 'process.exit(put&&!has("### Refine run "+run.id+" entry judged: ")?1:0)',
    to: 'process.exit(0)',
    why: 'after a deferral at the entry a pass opens before the entry is judged again',
  },
  {
    id: 'B9', file: REF, tests: [T],
    from: '  --classification-file "$TEXT_DIR/classification.json" > /dev/null \\\n  || {',
    to: '  --classification-file "$TEXT_DIR/classification.json" > /dev/null \\\n  || true || {',
    why: 'a pass is settled and counted with a classification no judgment accepts, so the run has no way on',
  },
  {
    id: 'B10', file: REF, tests: [GATES],
    from: '|| [ -z "$CHANGES" ] || {',
    to: '|| true || {',
    why: 'a hold is left to close over a change, which the commit command then refuses, the hold spent',
  },
  {
    id: 'B11', file: FOUNDER_REF, tests: [DOCS],
    from: 'process.exit(r.outcome==="blocked"?1:0)',
    to: 'process.exit(0)',
    why: 'exit (b) not proved reads as cleared, so the limits it waits for are never written',
  },
  {
    id: 'B12', file: REF, tests: [T],
    from: '[ "$HOST" != codex ] || set -- --current-phase phase-0-resume',
    to: ':',
    why: 'a Codex refine after a commit that stopped is refused every time, with no write that moves the workflow on',
  },
  {
    id: 'B13', file: REF, tests: [T],
    from: 'e.state==="complete"&&f.terminal_marker',
    to: 'e.state==="complete"&&f.verb==="refine"&&f.terminal_marker',
    why: 'a critique that took the workflow over and did not complete makes a completed run start over with a new budget',
  },
  {
    id: 'B14', file: REF, tests: [GATES],
    from: '[ "$HOLD_TO" != commit ] || [ -n "$CHANGES" ]',
    to: 'true || [ -n "$CHANGES" ]',
    why: 'a hold is left to a commit with nothing to commit, which refuses, the hold spent',
  },
  {
    id: 'B15', file: REF, tests: [GATES],
    from: '    --classification-file "$TEXT_DIR/classification.json" > /dev/null \\\n    || {',
    to: '    --classification-file "$TEXT_DIR/classification.json" > /dev/null \\\n    || true || {',
    why: 'an entry classification the judgment refuses stays the recorded one after it was corrected',
  },
  {
    id: 'B16', file: REF, tests: [T],
    from: '&&e.critique_since!==true',
    to: '',
    why: 'a new critique never ends a completed run, so no other refine can start on the workflow',
  },
  // The refine phase of a start lifecycle (S11, its critique's findings).
  {
    id: 'B17', file: FOUNDER_REF, tests: [LIFE],
    from: '||f.current_phase==="phase-0-resume")process.exit(4);',
    to: ')process.exit(4);',
    why: 'a single verb\'s resume write, made at another phase, makes the lifecycle a refine, and a run starts outside its refine phase',
  },
  {
    id: 'B18', file: FOUNDER_REF, tests: [LIFE],
    from: 'if(f.workflow_type!=="start")process.exit(4);const ids=',
    to: 'const ids=',
    why: 'the refine phase\'s write lands on a standalone refine, moving its phase for nothing',
  },
  {
    id: 'B19', file: STATE, tests: [LIFE],
    from: "if (to === 'close' && !handoffClose && frontmatter.workflow_type === 'start') throw",
    to: 'if (false) throw',
    why: 'a lifecycle\'s follow-up hold is used up on a close its commit step refuses, leaving it with no way on',
  },
  {
    id: 'B20', file: REF, tests: [LIFE],
    from: 'process.exit(r&&r.id===process.argv[1]&&!r.open_pass&&!r.last_pass?0:1)\' -- "$REFINE_RUN_ID"',
    to: 'process.exit(0)\' -- "$REFINE_RUN_ID"',
    why: 'an entry judged while a batch is pending keeps its classification note though the judgment refuses',
  },
  {
    id: 'B21', file: STATE, tests: [BATCH],
    from: "if (action === 'begin' && frontmatter.workflow_type !== 'start') throw",
    to: 'if (false) throw',
    why: 'a standalone refine begins a batch, counting a rejected batch where each change is confirmed (Decision 6)',
  },
  {
    id: 'B22', file: STATE, tests: [LIFE],
    from: "if (named?.state === 'open' && !named.recritique_only && named.batch === undefined) throw",
    to: 'if (false) throw',
    why: 'a lifecycle pass with revisions settles through the writer with no batch, its changes never confirmed (Decision 6)',
  },
  {
    id: 'B23', file: FOUNDER_REF, tests: [LIFE],
    from: 'if(!want.includes(process.argv[1]))process.exit(5);',
    to: '',
    why: 'a lifecycle enters a phase that is not its refine phase, and a run opens there',
  },
  {
    id: 'B24', file: FOUNDER_REF, tests: [LIFE],
    from: 'process.exit(f.terminal_marker===true?6:0)\' -- "$PHASE"',
    to: 'process.exit(0)\' -- "$PHASE"',
    why: 'an ended lifecycle is made a refine again, its terminal marker left set',
  },
  {
    id: 'B25', file: REF, tests: [LIFE],
    from: '&&!r.open_pass&&!r.last_pass?0:1)',
    to: '&&!r.open_pass?0:1)',
    why: 'an entry judged on a run with a settled pass keeps its note though the judgment refuses the stale evidence',
  },
  {
    id: 'B26', file: FOUNDER_REF, tests: [LIFE],
    from: "?6:0)' -- \"$PHASE\"",
    to: "?6:0)' \"$PHASE\"",
    why: 'a PHASE that node reads as its own option (-v) ends the check with success, and an ended lifecycle is entered',
  },
  // ADR-0073 Decision 5 item 1 (implementation note of 2026-12-20, S13): the
  // limits proposal of a run that settled no pass.
  {
    id: 'B27', file: FOUNDER_REF, tests: REJECTED,
    from: 'if(!lp&&!(run.fed_by&&run.fed_by.attempt))no(',
    to: 'if(!lp)no(',
    why: 'a run stopped after two batches rejected entirely gets no proposal, so exit (b) on the critique that fed it is closed to the owner although the evidence holds',
  },
  {
    id: 'B28', file: FOUNDER_REF, tests: REJECTED,
    from: 'if(!lp&&!(run.fed_by&&run.fed_by.attempt))no(',
    to: 'if(false)no(',
    why: 'a run no critique fed reaches the proposal with nothing to name, and the owner is not told that exit (b) rests on no review and the way on is exit (c)',
  },
  {
    id: 'B29', file: FOUNDER_REF, tests: REJECTED,
    from: 'if(!lp&&!(run.rejected_batches>=2))no(',
    to: 'if(false)no(',
    why: 'a run that settled no pass before two batches were rejected reaches the proposal, and the owner is not told to settle a pass first',
  },
  // The second review of S13: what the clear would refuse only after the
  // section and the ledger were written, and the decision's own evidence.
  {
    id: 'B30', file: FOUNDER_REF, tests: REJECTED,
    from: 'if(run.evidence_problem)no(',
    to: 'if(false)no(',
    why: 'evidence the clear refuses (a local-only feeding critique here) gets a proposal: the limit is written and deferred before the clear refuses it, and stays deferred when the owner takes exit (c)',
  },
  {
    id: 'B31', file: FOUNDER_REF, tests: REJECTED,
    from: 'if(ex==="b"&&!(g&&g.kind==="refine-cap"',
    to: 'if(false&&!(g&&g.kind==="refine-cap"',
    why: 'a gate that offers exit (c) alone (an open blocker) still gets an exit (b) proposal, and the limit is written and deferred where the gate takes none',
  },
  {
    id: 'B32', file: FOUNDER_STATE, tests: REJECTED,
    from: "if (bound.length > 0 && (bound.length > 1 || bound[0] !== fed.id)) {",
    to: 'if (false) {',
    why: "the clear selects the feeding critique again: with the decision's attempt pruned, another critique stands in for it and the gate clears on evidence the decision never named",
  },
  {
    id: 'B33', file: FOUNDER_STATE, tests: REJECTED,
    from: '    if (decision.pass === null) bound.push(decision.evidence_attempt);\n',
    to: '',
    why: "the clear passes no decision's attempt to the evidence, so the binding never holds",
  },
  {
    id: 'B34', file: FOUNDER_STATE, tests: [DOCS],
    from: 'evidence_problem: evidenceProblem(frontmatter, open.last_pass.attempt?.id)',
    to: 'evidence_problem: null',
    why: 'a settled pass whose attempt the clear refuses (local-only, no reviewed tree) gets a proposal, and its limit is written and deferred before the clear refuses it',
  },
  {
    id: 'B35', file: FOUNDER_STATE, tests: [DOCS],
    from: "  if ((attempt.tree?.worktree_tree ?? null) === null) return `evidence-no-tree:${attempt.tree_reason ?? 'none'}`;\n",
    to: '',
    why: 'evidence with no reviewed tree reads as usable, so a limit is written on it that the clear then refuses',
  },
  {
    id: 'B36', file: FOUNDER_REF, tests: REJECTED,
    from: '  --expected-file "$TEXT_DIR/precheck.json" --precheck true)" \\\n',
    to: '  --expected-file "$TEXT_DIR/precheck.json" --precheck true)" \\\n  || true \\\n',
    why: "the clear's judgment before the write is ignored: a limit on stale evidence, or in a checkout the clear cannot compare, is written and deferred before the clear refuses it",
  },
  {
    id: 'B37', file: FOUNDER_STATE, tests: REJECTED,
    from: '  if (precheck) for (const o of runOps) scope.add(o.path);\n',
    to: '',
    why: "the check before a second document's limits judges the first document's write as a change outside its scope, so limits in two documents can never be written",
  },
];
