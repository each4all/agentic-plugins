// Mutation spec — do the refine-cap tests catch the defects they exist for?
// (ADR-0073 Decision 3, implementation note of 2026-12-15: lib/refine-cap.mjs
// and state.mjs writeRefineCap, writeRefineHold)
//
// Run (one check, 6 ids):
//      npm run mutate -- scripts/mutation-specs/refine-cap.mjs --only S1,S2,S3,S4,S5,S6
//
// WHY THIS NEEDS A SPEC AT ALL. The gate is where a refine run that has run
// out of budget either keeps going, closes with its open findings written
// down as known limits, or is routed elsewhere. A judgment that sets the gate
// beside another one, a clear that takes a stale gate's id, a close whose
// limits or checks are not proved, a generic end that completes a run the
// gate should judge, or a commit out of a hold for a persona with no commit
// surface would each let an unfinished deliverable pass as finished. Each
// guard below fails closed, and its case removes it.

const T = 'tests/persona-pipeline/test-refine-cap.mjs';

const LIB = 'plugins/engineer/scripts/lib/refine-cap.mjs';
const STATE = 'plugins/engineer/scripts/state.mjs';
const DESIGNER_STATE = 'plugins/designer/scripts/state.mjs';

export const TESTS = [T];

export const MUTATIONS = [
  {
    id: 'S1', file: STATE, tests: [T],
    from: "      if (pending !== undefined) throw new Error(`${what}: the owner gate ${pending} is pending",
    to: "      if (false) throw new Error(`${what}: the owner gate ${pending} is pending",
    why: 'a judgment beside another pending owner gate completes the run under it, so two gates are decided at once',
  },
  {
    id: 'S2', file: LIB, tests: [T],
    from: "  if (doc.gate.id !== gateId) fail(",
    to: "  if (false) fail(",
    why: 'a clear naming a stale gate id resolves the pending gate, so a delayed or replayed answer decides a newer gate',
  },
  {
    id: 'S3', file: STATE, tests: [T],
    from: "      if (e === undefined) problems.push(`${key}: no code limits entry of refine run",
    to: "      if (e === undefined) {} else if (false) problems.push(`${key}: no code limits entry of refine run",
    why: 'exit (b) closes with a deferrable finding that has no limit written, so the commit body never lists it',
  },
  {
    id: 'S4', file: LIB, tests: [T],
    from: "    else if (c.tree !== tree) missing.push({ name, why: 'recorded on another working tree' });",
    to: "    else if (false) missing.push({ name, why: 'recorded on another working tree' });",
    why: 'a check that passed on an earlier working tree counts for the tree as it stands, so an edit after it is closed unchecked',
  },
  {
    id: 'S5', file: LIB, tests: [T],
    from: "  if (run.rejected_batches >= 2) return `two batches of refine run",
    to: "  if (false) return `two batches of refine run",
    why: 'the generic end completes a run whose two batches were rejected entirely, so the gate that should route it is skipped',
  },
  {
    id: 'S6', file: DESIGNER_STATE, tests: [T],
    from: "  if (to === 'commit' && !capabilityOn('commit_surface')) throw new Error(",
    to: "  if (false) throw new Error(",
    why: 'a persona with no commit surface leaves the hold to a commit, so the designer\'s incomplete run passes as a converged deliverable (K-1)',
  },
];
