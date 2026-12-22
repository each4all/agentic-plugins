// Mutation spec — do the lifecycle critique tests catch the defects they exist for?
// (ADR-0073 Decision 6, amendment of 2026-12-20, S12: the reference
// core/skills/_shared/references/lifecycle-critique.md, the stage reader in
// scripts/lib/review-scope.mjs and the engineer start command's Phase 5 entry)
//
// Run (two checks of at most 6 ids):
//      npm run mutate -- scripts/mutation-specs/lifecycle-critique.mjs --only L1,L2,L3,L4,L5,L6
//      npm run mutate -- scripts/mutation-specs/lifecycle-critique.mjs --only L7,L8,L9,L10,L11,L12
//
// WHY THIS NEEDS A SPEC AT ALL. The ledger counts one critique per
// critique-run marker and vouches for a scoped critique only over a close the
// lifecycle finished: a second entry, a note written past a failed reconcile,
// a finish bound to a generation the close never closed, or a stage that
// takes another critique's generation for this one's each leaves a ledger
// that vouches for what it never recorded. Each guard below fails closed, and
// its case removes it.

const T = 'tests/persona-pipeline/test-lifecycle-critique.mjs';

const REF = 'plugins/founder/core/skills/_shared/references/lifecycle-critique.md';
const LIB = 'plugins/founder/scripts/lib/review-scope.mjs';
const START = 'plugins/engineer/core/skills/_shared/references/phase-boundary.md';

export const TESTS = [T];

export const MUTATIONS = [
  {
    id: 'L1', file: REF, tests: [T],
    from: '      || { echo "✗ The reconcile did not bring the Known limits section in line with the close',
    to: '      || true || { echo "✗ The reconcile did not bring the Known limits section in line with the close',
    why: 'a reconcile that fails after the close is passed over: the attempt settles and the note closes the critique with the Known limits section out of line with the ledger',
  },
  {
    id: 'L2', file: LIB, tests: [T],
    from: 'const thisRun = open && last !== null && last.critique_entries === entries ? last : null;',
    to: 'const thisRun = open && last !== null ? last : null;',
    why: 'a re-entry reads the last critique\'s closed generation as its own, so its finish reconciles and notes a critique whose review never opened a generation',
  },
  {
    id: 'L3', file: REF, tests: [T],
    from: 'if(s.stage!=="reconcile"||!s.ledger||s.ledger.id!==l||String(s.generation)!==g)process.exit(5)',
    to: '',
    why: 'the position check passes a finish bound to a ledger or generation the close never closed: only the reconcile\'s own binding stops it, and its refusal sends the owner to fix the reconcile instead of closing the critique first',
  },
  {
    id: 'L4', file: REF, tests: [T],
    from: 'if(s.stage!=="enter"&&s.stage!=="closed"){process.stdout.write(s.stage);process.exit(4)}',
    to: '',
    why: 'a critique in progress is entered again: a second marker, so the ledger counts a critique it never recorded and the next scope is full',
  },
  {
    id: 'L5', file: START, tests: [T],
    from: '      enter|closed|autopilot) ;;',
    to: '      enter|closed|autopilot|scope|review|reconcile) ;;',
    why: 'the engineer\'s Phase 5 block, run again during its critique, notes a second marker for one critique',
  },
  {
    id: 'L6', file: LIB, tests: [T],
    from: '(?:Lifecycle critique closed$|Refine run ',
    to: '(?:Refine run ',
    why: 'the phase note no longer ends the critique: a finished critique reads as one in progress, and its finish never reports it closed',
  },
  {
    id: 'L7', file: REF, tests: [T],
    from: '    if [ "$SETTLED_VERDICT" = conflict ] && [ "$VERDICT" != conflict ]; then',
    to: '    if false; then',
    why: 'a run settled earlier as a conflict is finished under another VERDICT: the note.md written for that verdict closes the critique, its synthesis contradicting the conflict the workflow records',
  },
  {
    id: 'L8', file: REF, tests: [T],
    from: '  [ -z "$PENDING" ] || { echo',
    to: '  true || { echo',
    why: 'a review begun again leaves its earlier run pending with no outcome, and the critique is closed over it',
  },
  {
    id: 'L9', file: REF, tests: [T],
    from: 'process.exit(s.ledger===null?0:7)',
    to: 'process.exit(0)',
    why: 'with no ledger named, a ledger the critique did not record (an unreadable one) lets the note close the critique with no close and no reconcile',
  },
  {
    id: 'L10', file: START, tests: [T],
    from: 'lifecycle-critique.md says what comes next); nothing was written." >&2; exit 1 ;;',
    to: 'lifecycle-critique.md says what comes next); nothing was written." >&2 ;;',
    why: 'the engineer\'s Phase 5 block, run while an owner gate is pending, falls through to a second marker',
  },
  {
    id: 'L11', file: REF, tests: [T],
    from: 'if(m.run_id!==id){process.stdout.write(m.run_id||"(none launched)");process.exit(3)}',
    to: '',
    why: 'a rerun of the finish names another run, or none, than the one it settled as a conflict, and closes the critique past the conflict gate',
  },
  {
    id: 'L12', file: LIB, tests: [T],
    from: "  else if (refineHold) stage = 'refine-hold';\n",
    to: '',
    why: 'a refine run\'s follow-up hold not yet taken lets a critique be entered before the owner routes it',
  },
];
