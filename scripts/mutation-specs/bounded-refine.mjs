// Mutation spec — do the bounded refine tests catch the defects they exist for?
// (ADR-0073 Decisions 1 to 3, amendment of 2026-12-16: the reference
// core/skills/_shared/references/bounded-refine.md and finish-verb's refusal)
//
// Run (three checks of at most 6 ids):
//      npm run mutate -- scripts/mutation-specs/bounded-refine.mjs --only B1,B2,B3,B4,B5,B6
//      npm run mutate -- scripts/mutation-specs/bounded-refine.mjs --only B7,B8,B9,B10,B11,B12
//      npm run mutate -- scripts/mutation-specs/bounded-refine.mjs --only B13,B14,B15,B16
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

export const TESTS = [T, GATES, DOCS];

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
    id: 'B3', file: REF, tests: [T],
    from: 'process.stdout.write("stopped "+r.open_run.id+" at gate "+c.gate.id);else process.exit(3)}',
    to: 'process.stdout.write("stopped "+r.open_run.id+" at gate "+c.gate.id);else process.stdout.write("stopped "+r.open_run.id+" at gate none")}',
    why: 'the finalize records a stop for the owner while a pass is open and no gate is set, so the command ends with nothing to answer',
  },
  {
    id: 'B4', file: REF, tests: [T],
    from: '      NEXT_STEP_KIND=commit\n      NEXT_STEP_VERB=\'\'\n',
    to: '',
    why: 'a run that left known limits closes its workflow on the critique, so the commit body never lists them',
  },
  {
    id: 'B5', file: REF, tests: [T],
    from: 'process.exit(f.workflow_type==="start"||process.argv[1]?1:0)',
    to: 'process.exit(0)',
    why: 'a lifecycle starts a refine run its own settlement never settles, so its refine phase cannot end',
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
];
