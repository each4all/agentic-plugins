// tests/orchestrator/test-autopilot-policy.mjs
//
// ADR-0063 D3/D4 — the autopilot's pure gate policy (plugins/orchestrator/
// adapters/claude/autopilot/policy.mjs): `decide` over every step of the D3
// table and every halt reason of D4, the order its rules apply in, the owner's
// `--next`, `verifyStep` (worker failure, the D11 report cross-check, the
// per-step postconditions, no-progress, oversize) and the fingerprint.
//
// Views are built by hand here; tests/orchestrator/test-autopilot-observe.mjs
// checks that the observer builds the same shapes from real state files.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, strictEqual, throws } from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
const P = await import(resolve(REPO_ROOT, 'plugins/orchestrator/adapters/claude/autopilot/policy.mjs'));
const { decide, verifyStep, fingerprint, renderStep, parseForcedStep, modelFor, HALT_REASONS, STEP_KINDS } = P;

const MACRO = 'macro-plan-20261001T000000Z-abcdef';
const RUN = 'autopilot-20261001T000000Z-123456';
const ENG_A = 'compose-20261001T000100Z-aaaaaa';
const ENG_B = 'compose-20261001T000200Z-bbbbbb';

// Every halt reason any test below produced, for the coverage check at the end.
const SEEN = new Set();
const reasonOf = (d) => {
  if (d?.outcome === 'halt') SEEN.add(d.reason.startsWith('awaiting-owner:') ? 'awaiting-owner' : d.reason);
  return d?.reason;
};

function sub(id, status, extra = {}) {
  return { id, label: id, verb: 'compose', profile: 'backend', branch: `feat/${id.toLowerCase()}`, blocked_by: [], status, ...extra };
}

function child(id, over = {}) {
  return {
    location: 'active',
    path: `/r/.agentic-plugins/state/engineer/workflows/${id}.md`,
    relPath: `.agentic-plugins/state/engineer/workflows/${id}.md`,
    workflow_id: id,
    branch: 'feat/a',
    current_phase: 'phase-2-presented',
    terminal_marker: false,
    next_step: { kind: 'verb', verb: 'critique', confidence: 'HIGH' },
    awaiting_owner: null,
    workflow_type: 'verb-chain',
    parent_detached: false,
    pending_ensemble: 0,
    pending_runs: [],
    ensemble_results: 1,
    commit_manifest: 1,
    progress: 3,
    parent_workflow: MACRO,
    originating_subtask: 'A',
    ...over,
  };
}

/** A view: A and B, B blocked by A, approved, clean, on main, nothing dispatched. */
function view(over = {}) {
  const subtasks = over.subtasks ?? [sub('A', 'pending'), sub('B', 'blocked', { blocked_by: ['A'] })];
  const ready = over.ready !== undefined ? over.ready : { ready: subtasks.find((s) => s.status === 'pending') ?? null, approval: { status: 'approved', hash_ok: true } };
  return {
    repoRoot: '/r',
    git: { branch: 'main', head: 'h0', porcelain: '', clean: true, detached: false, ...(over.git ?? {}) },
    brief: over.brief !== undefined ? over.brief : { disposition: 'lead', leading: { command: '/orchestrator:resume' }, rows: [] },
    briefError: over.briefError ?? null,
    macro: over.macro !== undefined ? over.macro : {
      id: MACRO,
      path: `/r/.agentic-plugins/state/orchestrator/workflows/${MACRO}.md`,
      relPath: `.agentic-plugins/state/orchestrator/workflows/${MACRO}.md`,
      archived: false,
      fm: {
        workflow_id: MACRO, current_phase: 'phase-2-presented', terminal_marker: false,
        plan_approval_status: 'approved', plan_approval_plan_hash: 'f'.repeat(64),
        git_baseline: { branch: 'main' }, plan: { subtasks }, host_history: [],
        ...(over.fm ?? {}),
      },
    },
    macroLookupError: over.macroLookupError ?? null,
    ready,
    readyError: over.readyError ?? null,
    children: over.children ?? {},
    foreign: over.foreign ?? null,
    claims: over.claims ?? Object.entries(over.children ?? {})
      .filter(([, c]) => c.location === 'active')
      .map(([id, c]) => ({ id: c.workflow_id, path: c.path, relPath: c.relPath, originating_subtask: id, branch: c.branch })),
    claimsError: over.claimsError ?? null,
    landing: over.landing ?? {},
  };
}

/** A in progress with an active child, on its branch. */
const inProgressA = (childOver = {}, over = {}) => view({
  subtasks: [sub('A', 'in_progress', { engineer_workflow_id: ENG_A }), sub('B', 'blocked', { blocked_by: ['A'] })],
  ready: { ready: null, reason: 'in_progress_or_blocked', readiness: [], approval: { status: 'approved', hash_ok: true } },
  git: { branch: 'feat/a' },
  children: { A: child(ENG_A, childOver) },
  ...over,
});

/** A committed and archived (commit-complete), waiting on its landing. */
const archivedA = (landing, childOver = {}, over = {}) => view({
  subtasks: [sub('A', 'in_progress', { engineer_workflow_id: ENG_A }), sub('B', 'blocked', { blocked_by: ['A'] })],
  ready: { ready: null, reason: 'in_progress_or_blocked', readiness: [], approval: { status: 'approved', hash_ok: true } },
  git: { branch: 'feat/a' },
  children: {
    A: child(ENG_A, {
      location: 'archived', path: `/r/.agentic-plugins/state/engineer/archive/${ENG_A}.md`,
      relPath: `.agentic-plugins/state/engineer/archive/${ENG_A}.md`,
      current_phase: 'commit-complete', terminal_marker: true, ...childOver,
    }),
  },
  claims: [],
  landing: { A: landing },
  ...over,
});

const ctx = (over = {}) => ({ runId: RUN, macroId: MACRO, forced: null, finalizeAttempted: false, ...over });

describe('decide — the D3 step table', () => {
  it('dispatches the ready subtask of an approved plan on a clean tree', () => {
    const d = decide(view(), ctx());
    deepStrictEqual([d.outcome, d.step.kind, d.step.subtaskId], ['step', 'dispatch', 'A']);
    strictEqual(renderStep(d.step, { macroId: MACRO, runId: RUN }), `/orchestrator:next A --workflow=${MACRO}`);
  });

  it('runs the next verb an active child recorded at HIGH confidence', () => {
    const d = decide(inProgressA(), ctx());
    deepStrictEqual([d.step.kind, d.step.verb, d.step.subtaskId], ['verb', 'critique', 'A']);
    strictEqual(renderStep(d.step, { macroId: MACRO, runId: RUN }), '/engineer:critique');
  });

  it('routes next step commit and done to /engineer:commit', () => {
    for (const kind of ['commit', 'done']) {
      const d = decide(inProgressA({ next_step: { kind, verb: null, confidence: 'HIGH' } }), ctx());
      deepStrictEqual([d.step.kind, renderStep(d.step, { macroId: MACRO, runId: RUN })], ['commit', '/engineer:commit'], kind);
    }
  });

  it('records a landed subtask with /orchestrator:done', () => {
    const d = decide(archivedA({ ok: true, commit: 'c'.repeat(40) }), ctx());
    deepStrictEqual([d.step.kind, renderStep(d.step, { macroId: MACRO, runId: RUN })], ['done', `/orchestrator:done A --workflow=${MACRO}`]);
  });

  it('closes a subtask that landed nothing with /orchestrator:done --no-commit and a fixed reason', () => {
    const d = decide(archivedA(undefined, { current_phase: 'close-complete' }), ctx());
    strictEqual(d.step.kind, 'done-no-commit');
    const cmd = renderStep(d.step, { macroId: MACRO, runId: RUN });
    ok(cmd.startsWith(`/orchestrator:done A --no-commit --workflow=${MACRO} Autopilot run ${RUN}: engineer workflow ${ENG_A} closed without a commit`), cmd);
  });

  it('finalizes when every subtask completed and the macro is still active', () => {
    const v = view({ subtasks: [sub('A', 'completed'), sub('B', 'completed')], ready: { ready: null, reason: 'all_terminal', approval: { status: 'approved', hash_ok: true } } });
    const d = decide(v, ctx());
    deepStrictEqual([d.step.kind, renderStep(d.step, { macroId: MACRO, runId: RUN })], ['finalize', `/orchestrator:finalize --workflow=${MACRO}`]);
  });

  it('reports completion from the archived macro, not from a finalize step', () => {
    const v = view({ subtasks: [sub('A', 'completed'), sub('B', 'completed')], ready: { ready: null, reason: 'all_terminal', approval: { status: 'approved', hash_ok: true } } });
    v.macro.archived = true;
    v.macro.fm.terminal_marker = true;
    v.macro.fm.current_phase = 'commit-complete';
    strictEqual(decide(v, ctx()).outcome, 'completed');
  });

  it('dispatches beside a subtask that waits to land (D23: several may be in progress)', () => {
    const v = archivedA({ ok: false, reason: 'no_pr', detail: 'no PR' }, {}, {
      subtasks: [sub('A', 'in_progress', { engineer_workflow_id: ENG_A }), sub('C', 'pending')],
    });
    v.ready = { ready: sub('C', 'pending'), approval: { status: 'approved', hash_ok: true } };
    deepStrictEqual([decide(v, ctx()).step.kind, decide(v, ctx()).step.subtaskId], ['dispatch', 'C']);
  });

  it('every step kind is produced by some view and renders', () => {
    const produced = new Set();
    for (const v of [view(), inProgressA(), inProgressA({ next_step: { kind: 'commit', verb: null, confidence: 'HIGH' } }),
      archivedA({ ok: true }), archivedA(undefined, { current_phase: 'close-complete' }),
      view({ subtasks: [sub('A', 'completed')], ready: { ready: null, reason: 'all_terminal', approval: { status: 'approved', hash_ok: true } } })]) {
      const d = decide(v, ctx());
      produced.add(d.step.kind);
      ok(renderStep(d.step, { macroId: MACRO, runId: RUN }).startsWith('/'));
    }
    // ADR-0068 Decision 5 — the driver's own step, in a run that offers
    // verification: a label in the step ledger, never a worker's prompt.
    const v = decide(inProgressA({ next_step: { kind: 'verify', verb: null, confidence: 'HIGH' } }), { ...ctx(), verify: { offered: true, facts: {} } });
    produced.add(v.step.kind);
    strictEqual(renderStep(v.step, { macroId: MACRO, runId: RUN }), 'verify');
    deepStrictEqual([...produced].sort(), [...STEP_KINDS].sort());
  });
});

describe('decide — the D4 halts', () => {
  const cases = [
    ['no macro', view({ macro: null, ready: null }), 'owner-choice', /no active macro/],
    ['a macro lookup error', view({ macroLookupError: 'ambiguous' }), 'owner-choice', /macro lookup failed: ambiguous/],
    ['entry-brief failure (fail closed)', view({ briefError: 'boom' }), 'owner-choice', /entry-brief failed/],
    ['entry-brief indeterminate', view({ brief: { disposition: 'indeterminate', leading: null, rows: [] } }), 'owner-choice', /indeterminate/],
    ['entry-brief no-branch-context', view({ brief: { disposition: 'no-branch-context', leading: null, rows: [] } }), 'owner-choice', /no branch context/],
    ['two live workflows compete (duplicate-workflow)', view({ brief: { disposition: 'owner-choice-required', leading: null, rows: [
      { source: 'persona-workflow', id: 'x', state: 'active' }, { source: 'macro-active', id: MACRO, state: 'active' }] } }), 'owner-choice', /2 live workflows compete/],
    ['a lead outside the step table', view({ brief: { disposition: 'lead', leading: { command: '/orchestrator:plan' }, rows: [] } }), 'owner-choice', /not a step this run takes/],
    ['detached HEAD', view({ git: { branch: '', detached: true } }), 'owner-choice', /detached/],
    ['next-ready failed', view({ ready: null, readyError: 'exit 1' }), 'owner-choice', /next-ready failed/],
    ['no approval recorded', view({ ready: { ready: sub('A', 'pending'), approval: { status: 'absent', hash_ok: null } } }), 'plan-unapproved', /no approval recorded/],
    ['pending approval', view({ ready: { ready: sub('A', 'pending'), approval: { status: 'pending', hash_ok: null } }, fm: { awaiting_owner_gate: 'plan-approval' } }), 'plan-unapproved', /pending approval \(plan-approval\)/],
    ['plan edited after approval', view({ ready: { ready: sub('A', 'pending'), approval: { status: 'approved', hash_ok: false } } }), 'plan-unapproved', /changed since it was approved/],
    ['dirty tree before a dispatch', view({ git: { porcelain: '?? x', clean: false } }), 'dirty-tree', /not clean before dispatching A: \?\? x/],
    ['a child owner gate', inProgressA({ awaiting_owner: { gate: 'decide-conflict', pointer: 'p#ensemble-synthesis' } }), 'awaiting-owner:decide-conflict', /waits for the owner/],
    // ADR-0073 — never set under autopilot, but a pending one (an interactive
    // refine left it) halts on its own gate, never as an unknown one.
    ['a pending refine-cap', inProgressA({ awaiting_owner: { gate: 'refine-cap', pointer: 'p#refine-cap' } }), 'awaiting-owner:refine-cap', /waits for the owner \(refine-cap\)/],
    ['low confidence', inProgressA({ next_step: { kind: 'verb', verb: 'refine', confidence: 'MEDIUM' } }), 'low-confidence', /verb:refine @ MEDIUM/],
    ['owner decision', inProgressA({ next_step: { kind: 'owner-decision', verb: null, confidence: 'HIGH' } }), 'owner-decision', /asks the owner to decide/],
    ['no next step recorded', inProgressA({ next_step: null }), 'owner-choice', /no next step is recorded/],
    ['a next step outside the enums', inProgressA({ next_step: { kind: 'verb', verb: 'deploy', confidence: 'HIGH' } }), 'owner-choice', /outside the closed enums/],
    ['an /engineer:start workflow', inProgressA({ workflow_type: 'start' }), 'owner-choice', /stays interactive/],
    ['a detached child', inProgressA({ parent_detached: true }), 'owner-choice', /detached from its macro/],
    ['a pending peer ensemble', inProgressA({ pending_ensemble: 1, pending_runs: ['plan-verify-x'] }), 'owner-choice', /peer ensemble is still pending \(plan-verify-x\); let it finish, or settle it from its run ledger with the persona's peer-runner\.mjs settle --run-id <id>/],
    ['the child on another branch', inProgressA({}, { git: { branch: 'main' } }), 'owner-choice', /never switches branches/],
    ['a child that belongs to another attempt', inProgressA({ location: 'linkage-mismatch', detail: 'branch=feat/z' }), 'owner-choice', /does not belong to this attempt: branch=feat\/z/],
    ['an unreadable child', inProgressA({ location: 'error', detail: 'EACCES' }), 'owner-choice', /could not be read: EACCES/],
    ['a recorded child that is gone', inProgressA({ location: 'missing' }), 'owner-choice', /neither active nor archived/],
    ['in progress with no child at all', inProgressA({ location: 'unrecorded' }), 'owner-choice', /no engineer workflow recorded/],
    ['a child archived without finishing', archivedA(undefined, { current_phase: 'phase-1-compose', terminal_marker: false }), 'owner-choice', /archived without finishing/],
    ['a landing refusal other than waiting', archivedA({ ok: false, reason: 'base_mismatch', detail: 'merged into dev' }), 'owner-choice', /landing refused \(base_mismatch\): merged into dev/],
    ['resolve-landing failing outright', archivedA({ error: 'exit 2' }), 'owner-choice', /resolve-landing failed: exit 2/],
    ['a foreign workflow on the branch', view({ foreign: { id: 'investigate-x', path: '/r/x.md', relPath: 'x.md', detail: 'its parent is none' } }), 'owner-choice', /does not belong to this macro/],
    ['a terminal macro still active', view({ fm: { terminal_marker: true } }), 'owner-choice', /terminal but still active/],
    ['a deferred subtask at the end', view({ subtasks: [sub('A', 'completed'), sub('B', 'deferred')], ready: { ready: null, reason: 'all_terminal', approval: { status: 'approved', hash_ok: true } } }), 'owner-choice', /not all completed: B=deferred/],
    ['an empty plan', view({ subtasks: [], ready: { ready: null, reason: 'empty_plan', approval: { status: 'approved', hash_ok: true } } }), 'owner-choice', /has no subtasks/],
    ['a ready id that could carry text into a prompt', view({ subtasks: [sub('A x; rm', 'pending')] }), 'owner-choice', /outside \[A-Za-z0-9._-\]/],
  ];
  for (const [name, v, reason, detail] of cases) {
    it(name, () => {
      const d = decide(v, ctx());
      strictEqual(reasonOf(d), reason, JSON.stringify(d));
      ok(detail.test(d.detail), d.detail);
    });
  }

  it('awaiting-landing lists each waiting branch with the push and pull-request commands', () => {
    const d = decide(archivedA({ ok: false, reason: 'no_pr', detail: 'No pull request' }), ctx());
    strictEqual(reasonOf(d), 'awaiting-landing');
    deepStrictEqual(d.waiting[0].commands, ['git push -u origin feat/a', 'gh pr create --base main --head feat/a --fill']);
    const open = decide(archivedA({ ok: false, reason: 'not_merged', detail: 'Pull request #7 is open' }), ctx());
    strictEqual(reasonOf(open), 'awaiting-landing');
    deepStrictEqual(open.waiting[0].commands, [], 'an open pull request needs a merge, not a push');
  });

  it('awaiting-landing never prints a command for a branch outside the safe alphabet', () => {
    const v = archivedA({ ok: false, reason: 'no_pr', detail: '' });
    v.macro.fm.plan.subtasks[0].branch = 'feat/$(id)';
    v.children.A.branch = 'feat/$(id)';
    const d = decide(v, ctx());
    deepStrictEqual(d.waiting[0].commands, []);
    ok(/push it by hand/.test(d.waiting[0].note));
  });

  it('an archived summary-complete child (an interactive Stop archive) still waits to land, with a note', () => {
    const d = decide(archivedA({ ok: false, reason: 'no_pr', detail: '' }, { current_phase: 'summary-complete' }), ctx());
    strictEqual(reasonOf(d), 'awaiting-landing');
    ok(/archived by a Stop hook after an interactive summary-complete/.test(d.waiting[0].note));
  });

  it('a pointer is repo-relative and names the field that blocks', () => {
    const d = decide(inProgressA({ next_step: { kind: 'verb', verb: 'refine', confidence: 'LOW' } }), ctx());
    strictEqual(d.pointer, `.agentic-plugins/state/engineer/workflows/${ENG_A}.md#next_step`);
    const u = decide(view({ ready: { ready: sub('A', 'pending'), approval: { status: 'approved', hash_ok: false } } }), ctx());
    strictEqual(u.pointer, `.agentic-plugins/state/orchestrator/workflows/${MACRO}.md#macro-plan`);
  });
});

describe('decide — the order its rules apply in', () => {
  it('approval is checked before the macro gate a pending plan carries (V1: an edit halts plan-unapproved)', () => {
    const v = view({ ready: { ready: sub('A', 'pending'), approval: { status: 'pending', hash_ok: null } }, fm: { awaiting_owner_gate: 'plan-approval', awaiting_owner_pointer: 'm.md#macro-plan' } });
    const d = decide(v, ctx());
    strictEqual(reasonOf(d), 'plan-unapproved');
    strictEqual(d.pointer, 'm.md#macro-plan');
  });

  it('a macro gate on an approved plan still halts (defensive)', () => {
    const d = decide(view({ fm: { awaiting_owner_gate: 'plan-conflict' } }), ctx());
    strictEqual(reasonOf(d), 'awaiting-owner:plan-conflict');
  });

  it('an archived macro whose plan was edited during the last step is not completed', () => {
    const v = view({ subtasks: [sub('A', 'completed')], ready: { ready: null, reason: 'all_terminal', approval: { status: 'pending', hash_ok: null } } });
    v.macro.archived = true;
    v.macro.fm.terminal_marker = true;
    const d = decide(v, ctx());
    strictEqual(reasonOf(d), 'plan-unapproved');
    ok(/completed and was archived, but the plan is pending approval/.test(d.detail), d.detail);
  });

  it('an archived macro with work left open is an owner choice, not completion', () => {
    const v = view({ subtasks: [sub('A', 'completed'), sub('B', 'deferred')] });
    v.macro.archived = true;
    v.macro.fm.terminal_marker = true;
    v.macro.fm.current_phase = 'finalized';
    strictEqual(reasonOf(decide(v, ctx())), 'owner-choice');
  });

  it('a gate wins over the commit recovery a commit phase would pick', () => {
    const d = decide(inProgressA({ current_phase: 'commit-complete', terminal_marker: false, awaiting_owner: { gate: 'staging-set', pointer: 'w.md#phase7-plan' } }), ctx());
    strictEqual(reasonOf(d), 'awaiting-owner:staging-set');
  });

  it('an interrupted commit (phase-7-commit) recovers through /engineer:commit, not the stale next step', () => {
    const d = decide(inProgressA({ current_phase: 'phase-7-commit', next_step: { kind: 'verb', verb: 'critique', confidence: 'HIGH' } }), ctx());
    deepStrictEqual([d.step.kind, d.step.recovery], ['commit', true]);
  });

  it('a commit an answered request\'s on_pass began recovers through /engineer:commit, never the P7 guard\'s verb (ADR-0068 Decision 5)', () => {
    // beginCommit keeps the next step and the request's answer, and the commit
    // changed the tree the guard reads: the guard would resume the requesting
    // verb on a half-committed workflow.
    const answered = { request_id: 'r1', answered_by: 'b1', batches: 1, results: 1, last_end: 'passed', last_batch: 'b1', recorded_at: null };
    const guard = { verify: { offered: true, facts: { A: { guard: { batch_id: 'b1', verb: 'compose', why: 'the tree changed after its batch passed' } } } } };
    const mid = decide(inProgressA({ current_phase: 'phase-7-commit', verify: answered, next_step: { kind: 'commit', verb: null, confidence: 'HIGH' } }), ctx(guard));
    deepStrictEqual([mid.step.kind, mid.step.recovery], ['commit', true]);
    // Before the commit began, the guard holds.
    const before = decide(inProgressA({ verify: answered, next_step: { kind: 'commit', verb: null, confidence: 'HIGH' } }), ctx(guard));
    deepStrictEqual([before.step.kind, before.step.verb, before.step.resume], ['verb', 'compose', 'verify']);
  });

  it('a live commit-complete workflow (its archive did not run) recovers through /engineer:commit', () => {
    const d = decide(inProgressA({ current_phase: 'commit-complete', terminal_marker: true, next_step: { kind: 'commit', verb: null, confidence: 'LOW' } }), ctx());
    deepStrictEqual([d.step.kind, d.step.recovery], ['commit', true]);
  });

  it('commit-complete with the marker off follows the next step (an owner resolution cleared the gate)', () => {
    const d = decide(inProgressA({ current_phase: 'commit-complete', terminal_marker: false }), ctx());
    deepStrictEqual([d.step.kind, d.step.verb], ['verb', 'critique']);
  });

  it('an interactive summary-complete child continues from its live next step', () => {
    const d = decide(inProgressA({ current_phase: 'summary-complete', terminal_marker: true }), ctx());
    deepStrictEqual([d.step.kind, d.step.verb], ['verb', 'critique']);
  });

  it('records landings before it continues the active child', () => {
    const v = archivedA({ ok: true }, {}, {
      subtasks: [sub('A', 'in_progress', { engineer_workflow_id: ENG_A }), sub('C', 'in_progress', { engineer_workflow_id: ENG_B, branch: 'feat/a' })],
    });
    v.children.C = child(ENG_B, { originating_subtask: 'C' });
    v.claims = [{ id: ENG_B, path: v.children.C.path, relPath: v.children.C.relPath, originating_subtask: 'C', branch: 'feat/a' }];
    strictEqual(decide(v, ctx()).step.kind, 'done');
  });

  it('a judgment halt of the active child halts even when a landing could be recorded (R2)', () => {
    const v = archivedA({ ok: true }, {}, {
      subtasks: [sub('A', 'in_progress', { engineer_workflow_id: ENG_A }), sub('C', 'in_progress', { engineer_workflow_id: ENG_B, branch: 'feat/a' })],
    });
    v.children.C = child(ENG_B, { originating_subtask: 'C', next_step: { kind: 'verb', verb: 'refine', confidence: 'LOW' } });
    v.claims = [{ id: ENG_B, path: v.children.C.path, relPath: v.children.C.relPath, originating_subtask: 'C', branch: 'feat/a' }];
    strictEqual(reasonOf(decide(v, ctx())), 'low-confidence');
  });

  it('two active children halt rather than pick one', () => {
    const v = inProgressA({}, { subtasks: [sub('A', 'in_progress', { engineer_workflow_id: ENG_A }), sub('C', 'in_progress', { engineer_workflow_id: ENG_B, branch: 'feat/a' })] });
    v.children.C = child(ENG_B, { originating_subtask: 'C' });
    v.claims.push({ id: ENG_B, path: v.children.C.path, relPath: v.children.C.relPath, originating_subtask: 'C', branch: 'feat/a' });
    ok(/more than one subtask has an active engineer workflow/.test(decide(v, ctx()).detail));
  });

  it('an interrupted dispatch (a child claims a subtask still pending) halts instead of dispatching again', () => {
    const v = view();
    v.claims = [{ id: ENG_A, path: '/r/w.md', relPath: 'w.md', originating_subtask: 'A', branch: 'feat/a' }];
    const d = decide(v, ctx());
    strictEqual(reasonOf(d), 'owner-choice');
    ok(/claims subtask A, which is pending: a dispatch stopped before it recorded/.test(d.detail), d.detail);
  });

  it('a claim the plan does not know, and a claim that is not the subtask\'s child, both halt', () => {
    const v = view();
    v.claims = [{ id: ENG_A, path: '/r/w.md', relPath: 'w.md', originating_subtask: 'Z', branch: 'feat/z' }];
    ok(/not in the plan/.test(decide(v, ctx()).detail));
    const w = inProgressA();
    w.claims.push({ id: ENG_B, path: '/r/other.md', relPath: 'other.md', originating_subtask: 'A', branch: 'feat/a' });
    ok(/whose active child is/.test(decide(w, ctx()).detail));
    strictEqual(reasonOf(decide(view({ claimsError: 'EACCES' }), ctx())), 'owner-choice');
  });

  it('finalize runs once per run', () => {
    const v = view({ subtasks: [sub('A', 'completed')], ready: { ready: null, reason: 'all_terminal', approval: { status: 'approved', hash_ok: true } } });
    ok(/finalize ran, but macro/.test(decide(v, ctx({ finalizeAttempted: true })).detail));
  });

  it('the entry-capture lead and a leaderless owner-choice-required are normal between steps', () => {
    strictEqual(decide(view({ brief: { disposition: 'lead', leading: { command: '/runtime:context status --slot' }, rows: [] } }), ctx()).outcome, 'step');
    strictEqual(decide(view({ brief: { disposition: 'owner-choice-required', leading: null, rows: [{ source: 'macro-bridge', state: 'in_progress_or_blocked' }] } }), ctx()).outcome, 'step');
  });
});

describe('decide — the owner\'s --next', () => {
  it('replaces a low-confidence halt of the child it names', () => {
    const d = decide(inProgressA({ next_step: { kind: 'verb', verb: 'refine', confidence: 'LOW' } }), ctx({ forced: parseForcedStep('/engineer:refine') }));
    deepStrictEqual([d.step.kind, d.step.verb, d.step.forced], ['verb', 'refine', true]);
  });

  it('never replaces a gate, the approval, or a dirty tree', () => {
    strictEqual(reasonOf(decide(inProgressA({ awaiting_owner: { gate: 'pr-handling', pointer: 'x#y' } }), ctx({ forced: parseForcedStep('/engineer:commit') }))), 'awaiting-owner:pr-handling');
    strictEqual(reasonOf(decide(view({ ready: { ready: sub('A', 'pending'), approval: { status: 'pending', hash_ok: null } } }), ctx({ forced: parseForcedStep('/orchestrator:next A') }))), 'plan-unapproved');
    strictEqual(reasonOf(decide(view({ git: { porcelain: ' M f', clean: false } }), ctx({ forced: parseForcedStep('/orchestrator:next') }))), 'dirty-tree');
  });

  it('goes through its step\'s prerequisites', () => {
    const blocked = decide(view(), ctx({ forced: parseForcedStep('/orchestrator:next B') }));
    ok(/B is blocked, not pending|waits on A/.test(blocked.detail), blocked.detail);
    const waits = view({ subtasks: [sub('A', 'pending'), sub('B', 'pending', { blocked_by: ['A'] })] });
    ok(/waits on A, which have not landed/.test(decide(waits, ctx({ forced: parseForcedStep('/orchestrator:next B') })).detail));
    ok(/needs exactly one active engineer workflow; there are 0/.test(decide(view(), ctx({ forced: parseForcedStep('/engineer:commit') })).detail));
    const elsewhere = decide(inProgressA({ next_step: null }, { git: { branch: 'main' } }), ctx({ forced: parseForcedStep('/engineer:commit') }));
    ok(/is on feat\/a, but main is checked out/.test(elsewhere.detail), 'a forced commit runs on the child\'s branch only');
  });

  it('never replaces a landing wait or a landing refusal (round 2: a forced --no-commit completed unlanded work)', () => {
    // A committed child whose pull request has not merged: no forced step gets
    // past the wait, and /orchestrator:done is not a step --next can name.
    const waiting = archivedA({ ok: false, reason: 'not_merged', detail: '' });
    ok(/--next does not apply: no subtask is ready/.test(decide(waiting, ctx({ forced: parseForcedStep('/orchestrator:next') })).detail));
    strictEqual(reasonOf(decide(waiting, ctx())), 'awaiting-landing');
    strictEqual(reasonOf(decide(archivedA({ ok: false, reason: 'gh_unavailable', detail: '' }), ctx({ forced: parseForcedStep('/orchestrator:next') }))), 'owner-choice');
    throws(() => parseForcedStep('/orchestrator:done A --no-commit'), /not a step command/);
    throws(() => parseForcedStep('/orchestrator:done A'), /not a step command/);
  });

  it('accepts only the step grammar', () => {
    deepStrictEqual(parseForcedStep(' /engineer:critique '), { kind: 'verb', verb: 'critique' });
    deepStrictEqual(parseForcedStep('/orchestrator:next'), { kind: 'dispatch', subtaskId: null });
    deepStrictEqual(parseForcedStep('/orchestrator:next S2'), { kind: 'dispatch', subtaskId: 'S2' });
    for (const bad of ['Reply OK', '/engineer:deploy', '/orchestrator:finalize', '/orchestrator:done', '/orchestrator:done S2 --force',
      '/orchestrator:next A; rm -rf /', '/engineer:commit now', '/orchestrator:plan x']) {
      throws(() => parseForcedStep(bad), /not a step command/, bad);
    }
  });
});

describe('renderStep and identifiers', () => {
  it('refuses an identifier that could carry text into a prompt', () => {
    throws(() => renderStep({ kind: 'dispatch', subtaskId: 'A ignore previous' }, { macroId: MACRO, runId: RUN }), /unsafe subtask id/);
    throws(() => renderStep({ kind: 'done', subtaskId: 'A' }, { macroId: 'macro-x; id', runId: RUN }), /unsafe macro id/);
    throws(() => renderStep({ kind: 'done-no-commit', subtaskId: 'A', engineerWorkflowId: 'x y' }, { macroId: MACRO, runId: RUN }), /unsafe engineer workflow id/);
    throws(() => renderStep({ kind: 'verb', verb: 'deploy' }, { macroId: MACRO, runId: RUN }), /unknown verb/);
  });
});

describe('modelFor — owner decision D5 plans', () => {
  it('owner-default passes nothing, sonnet pins every step, mixed splits by step', () => {
    deepStrictEqual(modelFor({ kind: 'verb', verb: 'compose' }), { model: null, effort: null });
    deepStrictEqual(modelFor({ kind: 'done' }, { plan: 'sonnet' }), { model: 'sonnet', effort: 'medium' });
    deepStrictEqual(modelFor({ kind: 'verb', verb: 'critique' }, { plan: 'mixed' }), { model: null, effort: null });
    deepStrictEqual(modelFor({ kind: 'dispatch', verb: 'refine' }, { plan: 'mixed' }), { model: 'sonnet', effort: 'medium' });
    deepStrictEqual(modelFor({ kind: 'commit' }, { plan: 'mixed' }), { model: 'sonnet', effort: 'low' });
    deepStrictEqual(modelFor({ kind: 'commit' }, { plan: 'mixed', override: { effort: 'high' } }), { model: 'sonnet', effort: 'high' });
    throws(() => modelFor({ kind: 'verb', verb: 'compose' }, { plan: 'cheap' }), /unknown model plan/);
  });
});

describe('resolveModelTable — ADR-0071 D3 precedence, per coordinate', () => {
  const { resolveModelTable, stepModel, modelStep, MODEL_SUGGESTIONS } = P;
  const set = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { value: v, layer: 'repo' }]));
  const SETTINGS = set({
    autopilot_model: 'opus', autopilot_effort: 'high',
    autopilot_compose_model: 'sonnet', autopilot_commit_effort: 'low', autopilot_done_model: 'haiku',
  });

  it('with no preset: the step key, then the run-wide key, then the host default, each coordinate on its own', () => {
    const t = resolveModelTable({ settings: SETTINGS });
    deepStrictEqual(stepModel({ kind: 'verb', verb: 'compose' }, t), { model: 'sonnet', effort: 'high' });
    deepStrictEqual(stepModel({ kind: 'commit' }, t), { model: 'opus', effort: 'low' });
    deepStrictEqual(stepModel({ kind: 'verb', verb: 'critique' }, t), { model: 'opus', effort: 'high' });
    strictEqual(t.steps.compose.model_source, 'autopilot_compose_model (repo)');
    strictEqual(t.steps.compose.effort_source, 'autopilot_effort (repo)');
    const none = resolveModelTable({});
    deepStrictEqual(stepModel({ kind: 'verb', verb: 'compose' }, none), { model: null, effort: null });
    strictEqual(none.steps.compose.model_source, 'host default');
  });

  it('a flag beats everything for its coordinate only; a partial flag leaves the other coordinate to the settings', () => {
    const t = resolveModelTable({ flags: { model: 'x1' }, settings: SETTINGS });
    deepStrictEqual(stepModel({ kind: 'verb', verb: 'compose' }, t), { model: 'x1', effort: 'high' });
    deepStrictEqual(stepModel({ kind: 'commit' }, t), { model: 'x1', effort: 'low' });
    deepStrictEqual(stepModel({ kind: 'commit' }, resolveModelTable({ preset: 'mixed', flags: { effort: 'max' }, settings: SETTINGS })), { model: 'sonnet', effort: 'max' });
  });

  it('a selected preset fixes all of its row against populated settings, its nulls included', () => {
    for (const [name, rows] of Object.entries(MODEL_SUGGESTIONS)) {
      const t = resolveModelTable({ preset: name, settings: SETTINGS });
      for (const [step, r] of Object.entries(rows)) {
        deepStrictEqual({ model: t.steps[step].model, effort: t.steps[step].effort }, { model: r.model, effort: r.effort }, `${name} ${step}`);
        strictEqual(t.steps[step].model_source, `--models ${name}`);
      }
    }
    // owner-default chosen is the host default on every step, not the settings.
    deepStrictEqual(stepModel({ kind: 'verb', verb: 'critique' }, resolveModelTable({ preset: 'owner-default', settings: SETTINGS })), { model: null, effort: null });
    throws(() => resolveModelTable({ preset: 'cheap' }), /unknown model plan/);
  });

  it('a dispatch counts as its verb, done-no-commit as done, and verify uses the run-wide row', () => {
    const t = resolveModelTable({ settings: SETTINGS });
    strictEqual(modelStep({ kind: 'dispatch', verb: 'compose' }), 'compose');
    deepStrictEqual(stepModel({ kind: 'dispatch', verb: 'compose' }, t), { model: 'sonnet', effort: 'high' });
    deepStrictEqual(stepModel({ kind: 'done-no-commit' }, t), { model: 'haiku', effort: 'high' });
    strictEqual(modelStep({ kind: 'verify' }), null);
    deepStrictEqual(stepModel({ kind: 'verify' }, t), { model: 'opus', effort: 'high' });
    strictEqual(modelStep({ kind: 'dispatch', subtaskId: 'S1' }), null);
    // Under a preset, a dispatch with no verb keeps what the plans gave it.
    deepStrictEqual(stepModel({ kind: 'dispatch', subtaskId: 'S1' }, resolveModelTable({ preset: 'sonnet' })), { model: 'sonnet', effort: 'medium' });
    deepStrictEqual(stepModel({ kind: 'dispatch', subtaskId: 'S1' }, resolveModelTable({ preset: 'sonnet', flags: { effort: 'high' } })), { model: 'sonnet', effort: 'high' });
    deepStrictEqual(stepModel({ kind: 'dispatch', subtaskId: 'S1' }, resolveModelTable({ preset: 'mixed' })), { model: null, effort: null });
  });
});

describe('fingerprint', () => {
  it('ignores snapshots, updated_at and landing answers; moves on any semantic field', () => {
    const a = inProgressA();
    const base = fingerprint(a);
    const b = inProgressA();
    b.macro.fm.host_history = [{ event: 'snapshot' }];
    b.macro.fm.updated_at = 'later';
    b.landing = { A: { ok: false, reason: 'no_pr' } };
    strictEqual(fingerprint(b), base);
    for (const mutate of [
      (v) => { v.git.head = 'h1'; },
      (v) => { v.git.porcelain = '?? n'; },
      (v) => { v.children.A.next_step = { kind: 'commit', verb: null, confidence: 'HIGH' }; },
      (v) => { v.children.A.awaiting_owner = { gate: 'staging-set' }; },
      (v) => { v.children.A.location = 'archived'; },
      (v) => { v.macro.fm.plan.subtasks[0].status = 'completed'; },
      (v) => { v.macro.fm.plan_approval_plan_hash = 'e'.repeat(64); },
      (v) => { v.macro.fm.host_history = [{ event: 'updated' }]; },
    ]) {
      const c = inProgressA();
      mutate(c);
      ok(fingerprint(c) !== base, String(mutate));
    }
  });
});

describe('the step report (C127)', () => {
  const finished = { outcome: 'completed', workflow: 'compose-x', next_step: { kind: 'verb', verb: 'critique', confidence: 'HIGH' }, awaiting_owner: null, summary: 's', waiting_on_background: false };
  it('the schema requires waiting_on_background, a boolean', () => {
    ok(P.STEP_REPORT_SCHEMA.required.includes('waiting_on_background'));
    deepStrictEqual(P.STEP_REPORT_SCHEMA.properties.waiting_on_background, { type: 'boolean' });
  });
  it('reportSaysFinished: only a report valid in every field, with waiting_on_background false', () => {
    strictEqual(P.reportSaysFinished(finished), true);
    strictEqual(P.reportSaysFinished({ ...finished, next_step: null, workflow: null, awaiting_owner: 'scope-routing', outcome: 'needs_owner' }), true);
    const { waiting_on_background: _w, ...missing } = finished;
    const { summary: _s, ...noSummary } = finished;
    for (const [label, r] of [
      ['waiting', { ...finished, waiting_on_background: true }],
      ['missing', missing], ['a string', { ...finished, waiting_on_background: 'false' }], ['null', { ...finished, waiting_on_background: null }],
      ['no summary', noSummary], ['a long summary', { ...finished, summary: 'x'.repeat(401) }],
      ['a bad outcome', { ...finished, outcome: 'done' }], ['a numeric workflow', { ...finished, workflow: 7 }],
      ['a bad next step', { ...finished, next_step: { kind: 'verb', verb: 'critique' } }],
      ['a next step with an extra key', { ...finished, next_step: { ...finished.next_step, why: 'x' } }],
      ['an unknown verb', { ...finished, next_step: { kind: 'verb', verb: 'ship', confidence: 'HIGH' } }],
      ['an unknown gate', { ...finished, awaiting_owner: 'nobody' }], ['an extra field', { ...finished, extra: 1 }],
      ['null', null], ['an array', [finished]], ['a string report', 'done'],
    ]) strictEqual(P.reportSaysFinished(r), false, label);
    strictEqual(P.stepReportProblem(missing), 'no waiting_on_background');
    strictEqual(P.stepReportProblem({ ...finished, waiting_on_background: 'false' }), 'waiting_on_background', 'a mistyped value is invalid, not only not finished');
    strictEqual(P.stepReportProblem(finished), null);
  });
});

describe('peersOnlyProgress (C127)', () => {
  it('a step that changed nothing but a peer row (pending, then settled) made no progress; any other change is progress', () => {
    const s = { kind: 'verb', verb: 'critique', subtaskId: 'A', branch: 'feat/a' };
    const before = inProgressA();
    const peersOnly = inProgressA();
    peersOnly.children.A = { ...peersOnly.children.A, pending_ensemble: 0, ensemble_results: (peersOnly.children.A.ensemble_results ?? 0) + 1 };
    const d = P.peersOnlyProgress({ step: s, before, after: peersOnly });
    strictEqual(reasonOf(d), 'no-progress');
    strictEqual(P.peersOnlyProgress({ step: { ...s, lane: true }, before, after: peersOnly })?.reason, 'no-progress', 'a lane step, by its lane');
    strictEqual(P.peersOnlyProgress({ step: s, before, after: inProgressA({ progress: 9 }) }), null);
    ok(P.fingerprint(before) !== P.fingerprint(peersOnly), 'control: the plain fingerprint sees the peer rows');
  });
});

describe('verifyStep', () => {
  const okWorker = (over = {}) => ({
    exitCode: 0, signal: null, aborted: null, spawnError: null,
    lastResult: { is_error: false, subtype: 'success' },
    report: { outcome: 'completed', workflow: ENG_A, next_step: { kind: 'commit', verb: null, confidence: 'HIGH' }, awaiting_owner: null, summary: 's' },
    denials: [], peakPct: 0.05, ...over,
  });
  const verbStep = { kind: 'verb', verb: 'critique', subtaskId: 'A', branch: 'feat/a' };
  const before = inProgressA();
  const after = inProgressA({ next_step: { kind: 'commit', verb: null, confidence: 'HIGH' }, progress: 4 });
  const verify = (over = {}) => verifyStep({ step: verbStep, worker: okWorker(over.worker), before: over.before ?? before, after: over.after ?? after });

  it('continues after a verb whose report matches the state it changed', () => {
    strictEqual(verify(), null);
  });

  it('halts a step whose process group outlived SIGKILL, however well it went otherwise (round 4)', () => {
    const d = verify({ worker: { groupTeardown: 'lingering', pgid: 4242 } });
    strictEqual(d.reason, 'worker-failed');
    ok(/process group \(4242\) is still there after SIGKILL; the run keeps its locks/.test(d.detail), d.detail);
    for (const g of ['empty', 'terminated', 'killed']) strictEqual(verify({ worker: { groupTeardown: g } }), null, g);
  });

  const cases = [
    ['an interrupt', { worker: { aborted: 'interrupted' } }, 'interrupted'],
    ['a PreCompact event', { worker: { aborted: 'compaction-imminent' } }, 'compaction-imminent'],
    ['a timeout', { worker: { aborted: 'timeout', timeoutSec: 5 } }, 'worker-failed'],
    ['plugins loaded from elsewhere', { worker: { aborted: 'provenance', abortReason: 'version-drift', abortDetail: 'engineer 0.23.0' } }, 'version-drift'],
    ['a spawn failure', { worker: { spawnError: 'ENOENT', lastResult: null } }, 'worker-failed'],
    ['no result', { worker: { lastResult: null, exitCode: 1 } }, 'worker-failed'],
    ['a non-zero exit', { worker: { exitCode: 1 } }, 'worker-failed'],
    ['an error result (budget exhausted)', { worker: { lastResult: { is_error: true, subtype: 'error_max_budget_usd' } } }, 'worker-failed'],
    ['no report', { worker: { report: null } }, 'owner-choice'],
    ['a report of failure', { worker: { report: { outcome: 'failed', workflow: ENG_A, next_step: null, awaiting_owner: null, summary: 'x' } } }, 'worker-failed'],
    ['a reported gate the state does not hold', { worker: { report: { outcome: 'needs_owner', workflow: ENG_A, next_step: null, awaiting_owner: 'scope-routing', summary: 'x' } } }, 'owner-choice'],
    ['needs_owner with no owner decision recorded', { worker: { report: { outcome: 'needs_owner', workflow: ENG_A, next_step: { kind: 'commit', verb: null, confidence: 'HIGH' }, awaiting_owner: null, summary: 'x' } } }, 'owner-choice'],
    ['a next step the state does not record', { worker: { report: { outcome: 'completed', workflow: ENG_A, next_step: { kind: 'verb', verb: 'refine', confidence: 'HIGH' }, awaiting_owner: null, summary: 'x' } } }, 'owner-choice'],
    ['a report about another workflow (the macro proposal)', { worker: { report: { outcome: 'completed', workflow: null, next_step: { kind: 'commit', verb: null, confidence: 'HIGH' }, awaiting_owner: null, summary: 'x' } } }, 'owner-choice'],
    ['no state change', { after: inProgressA(), worker: { report: { outcome: 'completed', workflow: ENG_A, next_step: { kind: 'verb', verb: 'critique', confidence: 'HIGH' }, awaiting_owner: null, summary: 'x' } } }, 'no-progress'],
    ['no state change with denials', { after: inProgressA(), worker: { denials: [{ tool: 'Bash' }], report: { outcome: 'completed', workflow: ENG_A, next_step: { kind: 'verb', verb: 'critique', confidence: 'HIGH' }, awaiting_owner: null, summary: 'x' } } }, 'permission-denied'],
  ];
  for (const [name, over, reason] of cases) {
    it(name, () => {
      const d = verify(over);
      strictEqual(reasonOf(d), reason, JSON.stringify(d));
    });
  }

  describe('C127: a step closed on its finished report', () => {
    const closed = { closedOnReport: true, exitCode: null, signal: 'SIGTERM', reportTeardown: 'signalled' };
    it('passes whatever its exit after the teardown, when that report is still its last and not an error', () => {
      strictEqual(verify({ worker: closed }), null);
      strictEqual(verify({ worker: { ...closed, exitCode: 143, signal: null } }), null);
    });
    it('is judged as any other when the close was not on its report (the close after every task ended), or the result is an error', () => {
      strictEqual(reasonOf(verify({ worker: { ...closed, closedOnReport: false } })), 'worker-failed', 'closedOnReport unset: the exit is judged');
      strictEqual(reasonOf(verify({ worker: { exitCode: null, signal: 'SIGTERM' } })), 'worker-failed', 'an older worker result without the field');
      strictEqual(reasonOf(verify({ worker: { ...closed, lastResult: { is_error: true, subtype: 'error_during_execution' } } })), 'worker-failed');
    });
    it('aborts and failure keep their precedence', () => {
      strictEqual(reasonOf(verify({ worker: { ...closed, aborted: 'compaction-imminent' } })), 'compaction-imminent');
      strictEqual(reasonOf(verify({ worker: { ...closed, aborted: 'timeout' } })), 'worker-failed');
      strictEqual(reasonOf(verify({ worker: { ...closed, groupTeardown: 'lingering' } })), 'worker-failed');
      strictEqual(reasonOf(verify({ worker: { ...closed, report: { outcome: 'failed', workflow: ENG_A, next_step: null, awaiting_owner: null, summary: 'x', waiting_on_background: false } } })), 'worker-failed');
    });
    it('a last report that still waits, from a worker that exited: failed is a failure, any other outcome the owner\'s', () => {
      const base = { workflow: ENG_A, next_step: { kind: 'commit', verb: null, confidence: 'HIGH' }, awaiting_owner: null, summary: 'waiting for t1', waiting_on_background: true };
      strictEqual(reasonOf(verify({ worker: { report: { ...base, outcome: 'failed' } } })), 'worker-failed', 'the provisional report a host exits on');
      const d = verify({ worker: { report: { ...base, outcome: 'completed' } } });
      strictEqual(reasonOf(d), 'owner-choice');
      match(d.detail, /still waits on background work, but the worker exited: waiting for t1/);
      strictEqual(verify({ worker: { report: { ...base, outcome: 'completed', waiting_on_background: false } } }), null);
    });
  });

  it('records a step\'s size and never judges it: a peak of 90% of the window passes (ADR-0063 D7, amendment of 2026-10-13)', () => {
    strictEqual(verify({ worker: { peakPct: 0.9 } }), null);
    strictEqual(verifyStep({ step: verbStep, worker: okWorker({ peakPct: 0.9 }), before, after, oversizePct: 0.25 }), null, 'an older caller\'s threshold is not read');
    ok(!HALT_REASONS.includes('step-oversized'));
  });

  describe('a look after the step that could not read what the checks compare (C92)', () => {
    const report = (over = {}) => ({ outcome: 'completed', workflow: ENG_A, next_step: { kind: 'commit', verb: null, confidence: 'HIGH' }, awaiting_owner: null, summary: 's', ...over });
    const unread = [
      ['the macro', (v) => ({ ...v, macro: null, macroLookupError: 'two files hold it', ready: null }), /the look after the step could not read the macro \(two files hold it\)/],
      ['its readiness', (v) => ({ ...v, ready: null, readyError: 'orchestrator next-ready exited 1' }), /the look after the step could not read the macro's readiness \(orchestrator next-ready exited 1\)/],
      ['the step\'s own child', (v) => ({ ...v, children: { ...v.children, A: { location: 'error', detail: 'its frontmatter could not be read' } } }), /the look after the step could not read subtask A's engineer workflow \(its frontmatter could not be read\)/],
    ];
    for (const [what, broken, re] of unread) {
      it(`${what}: halts owner-choice naming the read, before the gate and next-step cross-checks and the postcondition`, () => {
        const d = verify({ after: broken(after) });
        strictEqual(reasonOf(d), 'owner-choice');
        match(d.detail, re);
        match(d.detail, /so the step's result could not be verified: s$/);
        strictEqual(d.subtaskId, 'A');
        // A reported gate the broken look cannot confirm, a dispatch its
        // postcondition would call a failure: the read is what is reported.
        match(verify({ after: broken(after), worker: { report: report({ awaiting_owner: 'scope-routing' }) } }).detail, re);
        const dispatch = verifyStep({ step: { kind: 'dispatch', subtaskId: 'A' }, worker: okWorker(), before: view(), after: broken(inProgressA({ next_step: { kind: 'commit', verb: null, confidence: 'HIGH' } })) });
        match(dispatch.detail, re);
        // The worker's own failure, and a missing or failed report, come first.
        strictEqual(verify({ after: broken(after), worker: { exitCode: 1 } }).reason, 'worker-failed');
        match(verify({ after: broken(after), worker: { report: null } }).detail, /no step report/);
        strictEqual(verify({ after: broken(after), worker: { report: report({ outcome: 'failed' }) } }).reason, 'worker-failed');
      });
    }

    it('another subtask\'s unreadable child is not the step\'s, and afterUnread reads nothing else', () => {
      strictEqual(verify({ after: { ...after, children: { ...after.children, B: { location: 'error', detail: 'x' } } } }), null);
      strictEqual(P.afterUnread(after, 'A'), null);
      strictEqual(P.afterUnread({ ...after, claimsError: 'x' }, 'A'), null, 'the claims are the peers\' listing, judged by the scheduler');
      strictEqual(P.afterUnread({ ...after, children: { A: { location: 'error', detail: 'x' } } }, null), null, 'a step with no subtask has no child');
    });
  });

  it('a reported gate the state does hold is consistent', () => {
    const gated = inProgressA({ next_step: { kind: 'owner-decision', verb: null, confidence: 'HIGH' }, awaiting_owner: { gate: 'decide-conflict', pointer: 'w#x' } });
    strictEqual(verifyStep({ step: verbStep, before, after: gated, worker: okWorker({ report: { outcome: 'needs_owner', workflow: ENG_A, next_step: { kind: 'owner-decision', verb: null, confidence: 'HIGH' }, awaiting_owner: 'decide-conflict', summary: 'x' } }) }), null);
  });

  describe('postconditions', () => {
    const report = { outcome: 'completed', workflow: null, next_step: null, awaiting_owner: null, summary: 's' };
    it('a dispatch must leave the subtask in progress with an active child', () => {
      const s = { kind: 'dispatch', subtaskId: 'A' };
      const dispatched = inProgressA();
      strictEqual(verifyStep({ step: s, before: view(), after: dispatched, worker: okWorker({ report: { ...report, workflow: ENG_A, next_step: dispatched.children.A.next_step } }) }), null);
      const notRecorded = view({ git: { branch: 'feat/a' } });
      ok(/left subtask A pending/.test(verifyStep({ step: s, before: view(), after: notRecorded, worker: okWorker({ report }) }).detail));
    });
    it('a commit must archive, commit or set a gate — a recovery that changed only bookkeeping halts', () => {
      const s = { kind: 'commit', subtaskId: 'A', recovery: true };
      const stuckBefore = inProgressA({ current_phase: 'commit-complete', terminal_marker: true });
      const stuckAfter = inProgressA({ current_phase: 'commit-complete', terminal_marker: true, progress: 9 });
      const d = verifyStep({ step: s, before: stuckBefore, after: stuckAfter, worker: okWorker({ report }) });
      strictEqual(reasonOf(d), 'owner-choice');
      ok(/archive the Stop hook should run did not run/.test(d.detail), d.detail);
      strictEqual(verifyStep({ step: s, before: stuckBefore, after: archivedA({ ok: false, reason: 'no_pr' }), worker: okWorker({ report }) }), null);
      const moved = inProgressA({ current_phase: 'phase-7-commit', progress: 9 }, { git: { branch: 'feat/a', head: 'h9' } });
      strictEqual(verifyStep({ step: s, before: stuckBefore, after: moved, worker: okWorker({ report }) }), null);
    });
    it('a done must complete the subtask; a finalize must archive the macro', () => {
      const done = { kind: 'done', subtaskId: 'A' };
      ok(/left subtask A in_progress/.test(verifyStep({ step: done, before: archivedA({ ok: true }), after: archivedA({ ok: true }, { progress: 9 }), worker: okWorker({ report }) }).detail));
      // ADR-0069 Decision 3 (refine-verify of 2026-11-08, fourth pass, B): a
      // done step completed with no landed commit took --no-commit, which no
      // comparison of the landing reads; only done-no-commit completes that way.
      const completed = (extra) => view({ subtasks: [sub('A', 'completed', extra)], fm: { host_history: [{ event: 'updated' }] } });
      strictEqual(verifyStep({ step: done, before: archivedA({ ok: true }), after: completed({ commit: 'c'.repeat(40) }), worker: okWorker({ report }) }), null);
      ok(/completed subtask A with no landed commit/.test(verifyStep({ step: done, before: archivedA({ ok: true }), after: completed({}), worker: okWorker({ report }) })?.detail ?? ''));
      strictEqual(verifyStep({ step: { kind: 'done-no-commit', subtaskId: 'A' }, before: archivedA({ ok: true }), after: completed({}), worker: okWorker({ report }) }), null);
      // Critique of 2026-11-08, fifth pass, MAJOR 3: done of the last subtask
      // archives the macro, and the archived view still carries its plan.
      const archivedMacro = (extra) => {
        const v = completed(extra);
        return { ...v, macro: { ...v.macro, archived: true } };
      };
      ok(/completed subtask A with no landed commit/.test(verifyStep({ step: done, before: archivedA({ ok: true }), after: archivedMacro({}), worker: okWorker({ report }) })?.detail ?? ''), 'the last subtask, with the macro archived');
      strictEqual(verifyStep({ step: done, before: archivedA({ ok: true }), after: archivedMacro({ commit: 'c'.repeat(40) }), worker: okWorker({ report }) }), null);
      strictEqual(verifyStep({ step: { kind: 'done-no-commit', subtaskId: 'A' }, before: archivedA({ ok: true }), after: archivedMacro({}), worker: okWorker({ report }) }), null);
      const fin = { kind: 'finalize' };
      const active = view({ subtasks: [sub('A', 'completed')], fm: { host_history: [{ event: 'updated' }] } });
      ok(/left macro .* active/.test(verifyStep({ step: fin, before: view({ subtasks: [sub('A', 'completed')] }), after: active, worker: okWorker({ report }) }).detail));
    });
  });
});

describe('lanes — ADR-0067 Decision 6', () => {
  const { decideLanes, laneFingerprint, forcedForLanes, checkoutProblem } = P;
  const approved = { status: 'approved', hash_ok: true };
  // A and B independent, C waits on both.
  const three = (a = 'pending', b = 'pending', extra = {}) => [
    sub('A', a, a === 'in_progress' ? { engineer_workflow_id: ENG_A } : {}),
    sub('B', b, b === 'in_progress' ? { engineer_workflow_id: ENG_B } : {}),
    sub('C', 'blocked', { blocked_by: ['A', 'B'] }),
    ...(extra.more ?? []),
  ];
  const lanesView = (over = {}) => view({ ready: { ready: null, reason: 'in_progress_or_blocked', readiness: [], approval: approved }, ...over });
  const childB = (over = {}) => child(ENG_B, { branch: 'feat/b', originating_subtask: 'B', ...over });
  const childA = (over = {}) => child(ENG_A, { branch: 'feat/a', ...over });

  describe('laneFingerprint', () => {
    const base = () => lanesView({ subtasks: three('in_progress', 'in_progress'), children: { A: childA(), B: childB() }, git: { branch: 'feat/a', head: 'a1' } });
    it('another lane\'s progress, and the macro\'s own bookkeeping, leave a lane\'s fingerprint as it was', () => {
      const before = base();
      const after = lanesView({
        subtasks: three('in_progress', 'in_progress'), git: { branch: 'feat/a', head: 'a1' },
        children: { A: childA(), B: childB({ progress: 9, next_step: { kind: 'commit', verb: null, confidence: 'HIGH' } }) },
        fm: { host_history: [{ event: 'updated' }] },
      });
      strictEqual(laneFingerprint(before, 'A'), laneFingerprint(after, 'A'));
      ok(fingerprint(before) !== fingerprint(after), 'the run-wide fingerprint moves');
    });
    it('its own git, child and subtask fields move it', () => {
      const before = base();
      ok(laneFingerprint(before, 'A') !== laneFingerprint(lanesView({ subtasks: three('in_progress', 'in_progress'), children: { A: childA(), B: childB() }, git: { branch: 'feat/a', head: 'a2' } }), 'A'), 'HEAD');
      ok(laneFingerprint(before, 'A') !== laneFingerprint(lanesView({ subtasks: three('in_progress', 'in_progress'), children: { A: childA({ progress: 4 }), B: childB() }, git: { branch: 'feat/a', head: 'a1' } }), 'A'), 'child');
      const committed = three('in_progress', 'in_progress');
      committed[0].commit = 'c0ffee';
      ok(laneFingerprint(before, 'A') !== laneFingerprint(lanesView({ subtasks: committed, children: { A: childA(), B: childB() }, git: { branch: 'feat/a', head: 'a1' } }), 'A'), 'subtask commit');
    });
    it('verifyStep judges a lane step by its lane: another lane\'s progress during it is no progress', () => {
      const before = base();
      const after = lanesView({ subtasks: three('in_progress', 'in_progress'), children: { A: childA(), B: childB({ progress: 9 }) }, git: { branch: 'feat/a', head: 'a1' } });
      const report = { outcome: 'completed', workflow: ENG_A, next_step: { kind: 'verb', verb: 'critique', confidence: 'HIGH' }, awaiting_owner: null, summary: 's' };
      const worker = { exitCode: 0, lastResult: { is_error: false }, report, denials: [], peakPct: 0.1 };
      strictEqual(verifyStep({ step: { kind: 'verb', verb: 'critique', subtaskId: 'A', lane: true }, worker, before, after })?.reason, 'no-progress');
      strictEqual(verifyStep({ step: { kind: 'verb', verb: 'critique', subtaskId: 'A' }, worker, before, after }), null, 'a serial step keeps the run-wide fingerprint');
    });
    it('a lane step that reports an owner gate only another lane\'s child records is not taken at its word', () => {
      const before = base();
      const after = lanesView({
        subtasks: three('in_progress', 'in_progress'), git: { branch: 'feat/a', head: 'a1' },
        children: { A: childA({ next_step: { kind: 'owner-decision', verb: null, confidence: 'HIGH' }, progress: 4 }), B: childB({ awaiting_owner: { gate: 'scope-routing' } }) },
      });
      const report = { outcome: 'needs_owner', workflow: ENG_A, next_step: { kind: 'owner-decision', verb: null, confidence: 'HIGH' }, awaiting_owner: 'scope-routing', summary: 's' };
      const worker = { exitCode: 0, lastResult: { is_error: false }, report, denials: [], peakPct: 0.1 };
      const d = verifyStep({ step: { kind: 'verb', verb: 'critique', subtaskId: 'A', lane: true }, worker, before, after });
      strictEqual(d?.reason, 'owner-choice');
      ok(/records no owner gate/.test(d.detail), d.detail);
      strictEqual(verifyStep({ step: { kind: 'verb', verb: 'critique', subtaskId: 'A' }, worker, before, after }), null, 'a serial step reads every gate, as before');
    });
  });

  describe('decideLanes', () => {
    it('two independent ready subtasks are two new lanes, in plan order; their successor waits', () => {
      const d = decideLanes(lanesView({ subtasks: three() }));
      strictEqual(d.outcome, 'lanes');
      deepStrictEqual(d.laneSteps.map((s) => [s.kind, s.subtaskId, s.newLane, s.needsLane]), [['dispatch', 'A', true, true], ['dispatch', 'B', true, true]]);
      deepStrictEqual(d.laneHalts, []);
      strictEqual(d.driverStep, null);
    });

    it('more than one active child is allowed, each a step in its own lane', () => {
      const lanes = new Map([['A', { branch: 'feat/a', path: '/l/A' }], ['B', { branch: 'feat/b', path: '/l/B' }]]);
      const d = decideLanes(lanesView({ subtasks: three('in_progress', 'in_progress'), children: { A: childA(), B: childB({ next_step: { kind: 'commit', verb: null, confidence: 'HIGH' } }) } }), { lanes, started: new Set(['A']) });
      deepStrictEqual(d.laneSteps.map((s) => [s.kind, s.subtaskId, s.newLane, s.needsLane]), [['verb', 'A', false, false], ['commit', 'B', true, false]]);
      strictEqual(decide(lanesView({ subtasks: three('in_progress', 'in_progress'), children: { A: childA(), B: childB() } })).outcome, 'halt', 'a serial run keeps its single-child rule');
    });

    it('a subtask with a step in flight is left alone: a pending subtask claimed by its new child is not a claim problem then', () => {
      const claimed = lanesView({ subtasks: three(), claims: [{ id: ENG_A, path: '/x', relPath: 'x', originating_subtask: 'A', branch: 'feat/a' }] });
      // ADR-0068 Decision 1, item 1: between steps the claim halts A's lane
      // only, and A is left out of readiness in the same decision (R3).
      const between = decideLanes(claimed);
      strictEqual(between.outcome, 'lanes', 'between steps it halts the lane, not the run');
      deepStrictEqual(between.laneHalts.map((h) => [h.reason, h.subtaskId]), [['owner-choice', 'A']]);
      match(between.laneHalts[0].detail, /claims subtask A, which is pending/);
      strictEqual(P.haltScope(between.laneHalts[0], claimed), 'lane');
      deepStrictEqual([between.laneHalts[0].releaseOnly, between.laneHalts[0].claim], [true, true], 'the claiming workflow lies outside the lane\'s record');
      deepStrictEqual(between.laneSteps.map((s) => s.subtaskId), ['B'], 'A is never dispatched beside its claim');
      const d = decideLanes(claimed, { inFlight: new Set(['A']) });
      strictEqual(d.outcome, 'lanes');
      deepStrictEqual(d.laneHalts, []);
      deepStrictEqual(d.laneSteps.map((s) => s.subtaskId), ['B']);
    });

    it('a claim that names no subtask of the plan, or claims that cannot be listed, stay run-wide', () => {
      const stray = decideLanes(lanesView({ subtasks: three(), claims: [{ id: ENG_A, path: '/x', relPath: 'x', originating_subtask: 'Z', branch: 'feat/z' }] }));
      deepStrictEqual([stray.outcome, stray.reason, stray.scope], ['halt', 'owner-choice', 'run']);
      match(stray.detail, /claims subtask Z, which is not in the plan/);
      const unlisted = decideLanes(lanesView({ subtasks: three(), claimsError: 'boom' }));
      deepStrictEqual([unlisted.outcome, unlisted.scope], ['halt', 'run']);
    });

    it('a parked lane is left out as a lane in flight is: no step, not ready, no claim check, and its successors still wait', () => {
      const v = lanesView({
        subtasks: three('in_progress', 'pending'),
        children: { A: childA({ awaiting_owner: { gate: 'scope-routing' } }) },
        claims: [{ id: 'compose-20261001T000300Z-cccccc', path: '/y', relPath: 'y', originating_subtask: 'B', branch: 'feat/b' }],
      });
      const open = decideLanes(v);
      deepStrictEqual(open.laneHalts.map((h) => [h.reason, h.subtaskId]).sort(), [['awaiting-owner:scope-routing', 'A'], ['owner-choice', 'B']]);
      const d = decideLanes(v, { parked: new Set(['A', 'B']) });
      deepStrictEqual([d.outcome, d.laneSteps, d.laneHalts], ['lanes', [], []]);
      ok(!d.laneSteps.some((s) => s.subtaskId === 'C'), 'C waits on A');
    });

    it('a pending peer ensemble or a commit phase in a lane with a step in flight is not judged until the step ends', () => {
      const v = lanesView({ subtasks: three('in_progress', 'pending'), children: { A: childA({ pending_ensemble: 1, pending_runs: ['r1'] }) } });
      ok(decideLanes(v).laneHalts.some((h) => /peer ensemble is still pending/.test(h.detail)));
      deepStrictEqual(decideLanes(v, { inFlight: new Set(['A']) }).laneHalts, []);
    });

    it('a landed subtask\'s done runs in the driver\'s checkout beside the lanes, one at a time', () => {
      const v = lanesView({
        subtasks: three('in_progress', 'in_progress'),
        children: { A: childA({ location: 'archived', current_phase: 'commit-complete', terminal_marker: true }), B: childB() },
        claims: [{ id: ENG_B, path: childB().path, relPath: childB().relPath, originating_subtask: 'B', branch: 'feat/b' }],
        landing: { A: { ok: true } },
      });
      const d = decideLanes(v, { lanes: new Map([['B', { branch: 'feat/b', path: '/l/B' }]]) });
      deepStrictEqual(d.driverStep, { kind: 'done', subtaskId: 'A' });
      deepStrictEqual(d.laneSteps.map((s) => s.subtaskId), ['B']);
      strictEqual(decideLanes(v, { driverBusy: true }).driverStep, null);
    });

    it('a lane waiting to land holds no capacity: an independent subtask still gets a lane, and the successor waits for the landing', () => {
      const v = lanesView({
        subtasks: three('in_progress', 'pending'),
        children: { A: childA({ location: 'archived', current_phase: 'commit-complete', terminal_marker: true }) },
        claims: [],
        landing: { A: { ok: false, reason: 'no_pr', detail: '' } },
      });
      const d = decideLanes(v);
      deepStrictEqual(d.laneSteps.map((s) => [s.kind, s.subtaskId]), [['dispatch', 'B']]);
      deepStrictEqual(d.waiting.map((w) => w.subtaskId), ['A']);
      strictEqual(d.idle.reason, 'awaiting-landing');
      ok(!d.laneSteps.some((s) => s.subtaskId === 'C'), 'C waits on A, which has not landed');
    });

    it('approval, macro gates and the terminal marker stay run-wide', () => {
      strictEqual(decideLanes(lanesView({ subtasks: three(), ready: { ready: null, reason: 'x', approval: { status: 'approved', hash_ok: false } } })).reason, 'plan-unapproved');
      strictEqual(decideLanes(lanesView({ subtasks: three(), fm: { awaiting_owner_gate: 'plan-approval' } })).reason, 'awaiting-owner:plan-approval');
      strictEqual(decideLanes(lanesView({ subtasks: three(), fm: { terminal_marker: true } })).reason, 'owner-choice');
    });

    it('the macro\'s terminal marker is judged once no done or finalize is in flight: the last done writes it before its Stop hook archives the macro', () => {
      const v = lanesView({
        subtasks: [sub('A', 'completed'), sub('B', 'completed')],
        ready: { ready: null, reason: 'all_terminal', readiness: [], approval: approved },
        fm: { terminal_marker: true },
      });
      strictEqual(decideLanes(v).reason, 'owner-choice');
      const d = decideLanes(v, { driverBusy: true, inFlight: new Set(['B']) });
      deepStrictEqual([d.outcome, d.driverStep, d.laneSteps, d.laneHalts], ['lanes', null, [], []]);
    });

    it('a forced step replaces only its own lane\'s judgment halt, and starts first; another lane\'s judgment halt stands', () => {
      const v = lanesView({
        subtasks: three('in_progress', 'in_progress'),
        children: { A: childA({ next_step: { kind: 'verb', verb: 'refine', confidence: 'MEDIUM' } }), B: childB({ next_step: { kind: 'verb', verb: 'critique', confidence: 'LOW' } }) },
      });
      const { forced } = forcedForLanes([{ lane: 'B', step: { kind: 'verb', verb: 'refine' } }], v);
      const d = decideLanes(v, { forced });
      deepStrictEqual(d.laneSteps.map((s) => [s.subtaskId, s.kind, s.verb, s.forced === true]), [['B', 'verb', 'refine', true]]);
      deepStrictEqual(d.laneHalts.map((h) => [h.reason, h.subtaskId]), [['low-confidence', 'A']]);
    });

    it('finalize waits until nothing is in flight', () => {
      const v = lanesView({ subtasks: [sub('A', 'completed'), sub('B', 'completed')], ready: { ready: null, reason: 'all_terminal', approval: approved } });
      deepStrictEqual(decideLanes(v).driverStep, { kind: 'finalize' });
      strictEqual(decideLanes(v, { inFlight: new Set(['B']) }).driverStep, null);
    });
  });

  describe('forcedForLanes', () => {
    const twoActive = () => lanesView({ subtasks: three('in_progress', 'in_progress'), children: { A: childA(), B: childB() } });
    it('with more than one active child, --next needs --lane', () => {
      ok(/--lane <subtask-id>/.test(forcedForLanes([{ lane: null, step: { kind: 'commit' } }], twoActive()).halt.detail));
      deepStrictEqual([...forcedForLanes([{ lane: 'A', step: { kind: 'commit' } }], twoActive()).forced.keys()], ['A']);
    });
    it('is judged on the targeted lane alone: a verb needs that lane\'s child active, a dispatch none on that subtask', () => {
      ok(/no active engineer workflow/.test(forcedForLanes([{ lane: 'C', step: { kind: 'verb', verb: 'critique' } }], twoActive()).halt.detail));
      ok(/still has an active/.test(forcedForLanes([{ lane: 'A', step: { kind: 'dispatch', subtaskId: null } }], twoActive()).halt.detail));
      const oneActive = lanesView({ subtasks: three('in_progress', 'pending'), children: { A: childA() } });
      deepStrictEqual(forcedForLanes([{ lane: 'B', step: { kind: 'dispatch', subtaskId: null } }], oneActive).forced.get('B'), { kind: 'dispatch', subtaskId: 'B', verb: 'compose' });
      ok(/C is blocked, not pending/.test(forcedForLanes([{ lane: 'C', step: { kind: 'dispatch', subtaskId: null } }], oneActive).halt.detail));
      const pendingC = lanesView({ subtasks: [...three('in_progress', 'pending').slice(0, 2), sub('C', 'pending', { blocked_by: ['A', 'B'] })], children: { A: childA() } });
      ok(/waits on A, B/.test(forcedForLanes([{ lane: 'C', step: { kind: 'dispatch', subtaskId: null } }], pendingC).halt.detail));
    });
    it('one pair per lane', () => {
      ok(/more than one --next/.test(forcedForLanes([{ lane: 'A', step: { kind: 'commit' } }, { lane: 'A', step: { kind: 'verb', verb: 'refine' } }], twoActive()).halt.detail));
    });
  });

  describe('checkoutProblem', () => {
    it('reads the checkout a step runs in: its brief, its HEAD and a foreign workflow there', () => {
      strictEqual(checkoutProblem(view()), null);
      ok(/HEAD is detached in \/r/.test(checkoutProblem(view({ git: { detached: true, branch: '' } })).detail));
      ok(/indeterminate/.test(checkoutProblem(view({ brief: { disposition: 'indeterminate' } })).detail));
      ok(/does not belong/.test(checkoutProblem(view({ foreign: { id: ENG_B, detail: 'other', path: '/x' } })).detail));
    });
  });

  // ADR-0068 Decision 1, item 1 — a halt's scope is set by its cause.
  describe('haltScope', () => {
    const { haltScope } = P;
    const v = lanesView({ subtasks: three() });
    it('the closed run-wide list wins over the code and over a subtask the halt names', () => {
      for (const reason of ['version-drift', 'budget', 'plan-unapproved']) {
        strictEqual(haltScope({ reason, detail: 'x', subtaskId: 'A' }, v), 'run', `${reason} with a lane`);
        strictEqual(haltScope({ reason, detail: 'x' }, v), 'run', reason);
      }
    });
    it('a halt marked run-wide at its source, or naming no subtask of the plan, drains; an interrupt aborts', () => {
      strictEqual(haltScope({ reason: 'worker-failed', subtaskId: 'A', scope: 'run' }, v), 'run', 'a group that outlived SIGKILL');
      strictEqual(haltScope({ reason: 'owner-choice', subtaskId: 'A', scope: 'run' }, v), 'run', 'the run\'s footing');
      strictEqual(haltScope({ reason: 'awaiting-owner:plan-approval' }, v), 'run', 'a macro gate names no lane');
      strictEqual(haltScope({ reason: 'owner-choice', subtaskId: 'Z' }, v), 'run', 'an id outside the plan');
      strictEqual(haltScope({ reason: 'interrupted', subtaskId: 'A' }, v), 'interrupted');
    });
    it('every other halt of a plan subtask parks its lane', () => {
      for (const reason of ['awaiting-owner:recurring-finding', 'owner-decision', 'low-confidence', 'owner-choice', 'worker-failed', 'no-progress', 'permission-denied', 'compaction-imminent', 'dirty-tree']) {
        strictEqual(haltScope({ reason, detail: 'x', subtaskId: 'B' }, v), 'lane', reason);
      }
    });
    it('verifyStep marks a lingering group and an unread macro run-wide, an unread own child not', () => {
      const lingering = verifyStep({ step: { kind: 'verb', verb: 'critique', subtaskId: 'A', lane: true }, worker: { groupTeardown: 'lingering', pgid: 7 }, before: v, after: v });
      deepStrictEqual([lingering.reason, lingering.scope], ['worker-failed', 'run']);
      const report = { outcome: 'completed', workflow: ENG_A, next_step: null, awaiting_owner: null, summary: 's', waiting_on_background: false };
      const worker = { exitCode: 0, lastResult: { is_error: false }, report, denials: [] };
      const macroUnread = verifyStep({ step: { kind: 'verb', verb: 'critique', subtaskId: 'A', lane: true }, worker, before: v, after: { ...v, macroLookupError: 'gone' } });
      strictEqual(haltScope(macroUnread, v), 'run');
      const childUnread = verifyStep({ step: { kind: 'verb', verb: 'critique', subtaskId: 'A', lane: true }, worker, before: v, after: { ...v, children: { A: { location: 'error', detail: 'torn' } } } });
      strictEqual(haltScope(childUnread, v), 'lane');
    });
  });

  // ADR-0068 Decision 1, item 3 — the kept park's fingerprint.
  describe('parkFingerprint and compareKept', () => {
    const { parkFingerprint, compareKept, PARK_FINGERPRINT_VERSION } = P;
    const lane = lanesView({ subtasks: three('in_progress'), children: { A: childA() }, git: { branch: 'feat/a', head: 'a1', porcelain: '' } });
    const kept = (over = {}) => ({ fingerprint: parkFingerprint(lane, 'A', { form: 'lane' }), form: 'lane', fingerprint_version: PARK_FINGERPRINT_VERSION, release_only: false, ...over });
    it('is changed by what resolves a park, a pending peer ensemble settled included, in either form', () => {
      // A lane parked on a pending ensemble: settling it moves only the peer
      // bookkeeping, and that is the owner's change.
      const pending = { ...lane, children: { A: childA({ pending_ensemble: 1, ensemble_results: 3 }) } };
      const settled = { ...lane, children: { A: childA({ pending_ensemble: 0, ensemble_results: 4 }) } };
      for (const [form, o] of [['lane', { form: 'lane' }], ['no-worktree', { form: 'no-worktree', branch: 'feat/a', branchTip: 't1' }]]) {
        const parkedOn = kept({ form, fingerprint: parkFingerprint(pending, 'A', o) });
        strictEqual(compareKept(parkedOn, { fingerprint: parkFingerprint(pending, 'A', o), form }), 'unchanged', form);
        strictEqual(compareKept(parkedOn, { fingerprint: parkFingerprint(settled, 'A', o), form }), 'changed', `${form}: the ensemble settled`);
      }
      const cleared = { ...lane, children: { A: childA({ next_step: { kind: 'commit', verb: null, confidence: 'HIGH' } }) } };
      strictEqual(compareKept(kept(), { fingerprint: parkFingerprint(cleared, 'A', { form: 'lane' }), form: 'lane' }), 'changed');
      const moved = { ...lane, git: { ...lane.git, head: 'a2' } };
      strictEqual(compareKept(kept(), { fingerprint: parkFingerprint(moved, 'A', { form: 'lane' }), form: 'lane' }), 'changed');
    });
    it('never counts a record of another fingerprint version, or a park outside its record, as changed', () => {
      const other = { fingerprint: 'f'.repeat(64), form: 'lane' };
      strictEqual(compareKept(kept({ fingerprint_version: PARK_FINGERPRINT_VERSION + 1 }), other), 'incomparable');
      strictEqual(compareKept(kept({ release_only: true }), other), 'incomparable');
      strictEqual(compareKept(kept(), { fingerprint: null, form: 'lane' }), 'incomparable');
    });
    it('a worktree that appeared or went at the lane\'s path is a change; with none, the branch tip in the main repository counts', () => {
      const none = (tip) => parkFingerprint(lane, 'A', { form: 'no-worktree', branch: 'feat/a', branchTip: tip });
      strictEqual(compareKept(kept(), { fingerprint: none('t1'), form: 'no-worktree' }), 'changed');
      const noWorktree = kept({ form: 'no-worktree', fingerprint: none('t1') });
      strictEqual(compareKept(noWorktree, { fingerprint: none('t1'), form: 'no-worktree' }), 'unchanged');
      strictEqual(compareKept(noWorktree, { fingerprint: none('t2'), form: 'no-worktree' }), 'changed');
    });
  });
});

describe('an indeterminate entry-brief names what it skipped', () => {
  const TODAY = 'entry-brief is indeterminate (the branch moved while it read, or a source it could not read could outrank the rest)';
  const indeterminate = (extra) => view({ brief: { disposition: 'indeterminate', leading: null, rows: [], ...extra } });

  it('relays each skipped source and its reason, a null kind and a null reason as runtime prints them', () => {
    const d = decide(indeterminate({ sources_skipped: 2, skipped_sources: [{ source: 'persona-workflow', kind: 'engineer', reason: 'read-failed' }, { source: 'macro', kind: null, reason: null }] }), ctx());
    strictEqual(reasonOf(d), 'owner-choice');
    strictEqual(d.detail, `${TODAY}; skipped: persona-workflow/engineer: read-failed, macro: unclassified`);
  });

  it('keeps today\'s text when an older runtime names none, and drops an entry of any other shape', () => {
    for (const extra of [{}, { skipped_sources: [] }, { skipped_sources: 'macro' }, { skipped_sources: [null, 7, ['macro'],
      { source: 'macro; rm -rf /', kind: null, reason: null }, { source: 'macro', kind: 'Engineer', reason: null },
      { source: 'macro', kind: null }, { source: 'macro', kind: null, reason: 'read failed' }] }]) {
      strictEqual(decide(indeterminate(extra), ctx()).detail, TODAY, JSON.stringify(extra));
    }
    const mixed = decide(indeterminate({ skipped_sources: [{ source: 'macro', kind: null }, { source: 'handoff-slot', kind: null, reason: 'over-read-bound' }] }), ctx());
    strictEqual(mixed.detail, `${TODAY}; skipped: handoff-slot: over-read-bound`, 'a malformed entry is dropped, the rest relayed');
  });

  it('relays at most the schema\'s eleven', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ source: 'macro', kind: null, reason: `read-failed-${i}` }));
    strictEqual(P.skippedSourcesText({ skipped_sources: many }).split(', ').length, 11);
  });
});

describe('the closed reason set', () => {
  it('every D4 halt reason but the driver\'s budget is produced by the policy above', () => {
    const expected = HALT_REASONS.filter((r) => r !== 'budget');
    deepStrictEqual([...SEEN].sort(), [...expected].sort());
  });
});
