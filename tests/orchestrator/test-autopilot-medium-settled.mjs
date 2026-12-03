// tests/orchestrator/test-autopilot-medium-settled.mjs
//
// ADR-0072 Decision 1, item 2 — a commit (or a done over a changed tree)
// recorded at MEDIUM runs without the low-confidence halt only on evidence
// durable state already settled: the commit gate holds (a batch passed the
// whole suite on the lane's tree as it is, in a run that offers verification
// over a declaration with the suite kind), and the subtask's current critique
// outcome names its reviewed tree and left 0 CRITICAL and 0 MAJOR open.
//
//   - the policy, serial and with lanes: each part missing keeps the halt,
//     naming it, a critique of another tree than the one the suite passed on
//     included; LOW, a verb at MEDIUM and an owner decision are unchanged;
//     the review gate still holds a settled commit; the step carries the
//     gate's record as one at HIGH does, and the outcome it was decided on;
//   - the admission's check of that outcome in a fresh look (settledStill);
//   - the observer's projection of the persona's reader (critiqueSummary);
//   - the fingerprint: a lane parked on it is picked up when the outcome
//     changes, a child with none keeps the fingerprint it had, and a park
//     kept before the outcome facts is never compared.
// Function calls only.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, notStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const AP = resolve(fileURLToPath(import.meta.url), '../../../plugins/orchestrator/adapters/claude/autopilot');
const P = await import(join(AP, 'policy.mjs'));
const O = await import(join(AP, 'observe.mjs'));

const MACRO = 'macro-plan-20261001T000000Z-abcdef';
const ENG_A = 'critique-20261001T000100Z-aaaaaa';
const ENG_B = 'critique-20261001T000200Z-bbbbbb';
const TREE = 'a'.repeat(64);
const CONTENT = 'c'.repeat(64);
const REVIEWED = 'd'.repeat(40);

// What the persona's `critique-outcome` prints for a current, clean record.
const READ = {
  state: 'ok', current: true, reason: 'current', diagnostic: null, identity: 3,
  outcome: { v: 1, run: 3, status: 'recorded', review_attempt: 'review-4', open_critical: 0, open_major: 0, deferred: [{ id: 'F2' }], tree: { head: 'e'.repeat(40), worktree_tree: 'd'.repeat(40) } },
  prior_deferred: ['F2'],
};
const CLEAN = O.critiqueSummary(READ);

const sub = (id, c) => ({ id, label: id, verb: 'compose', branch: c.branch, blocked_by: [], status: 'in_progress', engineer_workflow_id: c.workflow_id });
const child = (id, over = {}) => ({
  location: 'active', path: `/r/.agentic-plugins/state/engineer/workflows/${id}.md`, relPath: `.agentic-plugins/state/engineer/workflows/${id}.md`,
  workflow_id: id, branch: 'feat/a', current_phase: 'phase-2-presented', terminal_marker: false, verb: 'critique',
  next_step: { kind: 'commit', verb: null, confidence: 'MEDIUM' }, awaiting_owner: null, workflow_type: 'verb-chain',
  parent_detached: false, pending_ensemble: 0, pending_runs: [], ensemble_results: 1, commit_manifest: 1, progress: 3,
  parent_workflow: MACRO, originating_subtask: 'A', critique: CLEAN, ...over,
});
function view(children, branch = 'feat/a') {
  return {
    repoRoot: '/r', git: { branch, head: 'h0', porcelain: '', clean: true, detached: false },
    brief: { disposition: 'lead', leading: { command: '/orchestrator:resume' }, rows: [] }, briefError: null,
    macro: {
      id: MACRO, path: `/r/m/${MACRO}.md`, relPath: `m/${MACRO}.md`, archived: false,
      fm: { workflow_id: MACRO, current_phase: 'phase-2-presented', terminal_marker: false, git_baseline: { branch: 'main' }, plan: { subtasks: Object.entries(children).map(([id, c]) => sub(id, c)) }, host_history: [] },
    },
    macroLookupError: null, ready: { ready: null, reason: 'in_progress_or_blocked', readiness: [], approval: { status: 'approved', hash_ok: true } }, readyError: null,
    children, foreign: null, claims: Object.entries(children).map(([id, c]) => ({ id: c.workflow_id, path: c.path, relPath: c.relPath, originating_subtask: id, branch: c.branch })),
    claimsError: null, landing: {},
  };
}
const fact = (over = {}) => ({ ok: true, batch_id: 'b1', why: null, dirty: true, tree: TREE, content: CONTENT, recovery: false, resumed: false, worktree_tree: REVIEWED, ...over });
const gate = (suite = fact(), over = {}) => ({ offered: true, why: null, suite: true, facts: { A: { suite } }, ...over });
const one = (over = {}) => view({ A: child(ENG_A, over) });
const stepOf = (d) => (d.outcome === 'step' ? [d.step.kind, d.step.verb ?? null, d.step.resume ?? null] : [d.outcome, d.reason]);

describe('a commit at MEDIUM on settled evidence (serial)', () => {
  it('goes, carrying the gate\'s record as a commit at HIGH does, and the outcome it was decided on', () => {
    const d = P.decide(one(), { verify: gate() });
    deepStrictEqual(stepOf(d), ['commit', null, null]);
    deepStrictEqual(d.step.suite, { batch_id: 'b1', content: CONTENT, tree: TREE });
    deepStrictEqual(d.step.critique, { run: 3, review_attempt: 'review-4', reviewed_tree: REVIEWED });
    // Control: the same commit at HIGH, which carries no outcome.
    const { critique, ...rest } = d.step;
    deepStrictEqual(P.decide(one({ next_step: { kind: 'commit', verb: null, confidence: 'HIGH' } }), { verify: gate() }).step, rest);
  });

  it('a done over a changed tree goes too; over a tree with no change it halts', () => {
    const done = { kind: 'done', verb: null, confidence: 'MEDIUM' };
    deepStrictEqual(stepOf(P.decide(one({ next_step: done }), { verify: gate() })), ['commit', null, null]);
    const clean = P.decide(one({ next_step: done }), { verify: gate(fact({ dirty: false })) });
    deepStrictEqual(stepOf(clean), ['halt', 'low-confidence']);
    match(clean.detail, /no change is not one evidence settles/);
  });

  for (const [name, over, verify, why] of [
    ['the run offers no verification', {}, { offered: false, why: 'no capability', suite: true, facts: {} }, /does not offer verification/],
    ['no test-suite check is declared (suiteGate null is no evidence)', {}, gate(fact(), { suite: false }), /declares no test-suite check/],
    ['no batch passed the whole suite on the tree as it is', {}, gate(fact({ ok: false, why: 'the tree changed' })), /no batch passed the whole suite.*the tree changed/],
    ['the fact was never read', {}, { offered: true, suite: true, facts: {} }, /no batch passed the whole suite/],
    ['no critique outcome is recorded', { critique: null }, gate(), /records no critique outcome/],
    ['an older persona carries it unread', { critique: { current: false, reason: 'older-persona' } }, gate(), /not current \(older-persona\)/],
    ['it is not current', { critique: { ...CLEAN, current: false, reason: 'superseded' } }, gate(), /not current \(superseded\)/],
    ['it names no reviewed tree', { critique: { ...CLEAN, tree: false } }, gate(), /names no reviewed tree/],
    ['a CRITICAL is open', { critique: { ...CLEAN, open_critical: 1 } }, gate(), /left 1 CRITICAL and 0 MAJOR open/],
    ['a MAJOR is open', { critique: { ...CLEAN, open_major: 2 } }, gate(), /left 0 CRITICAL and 2 MAJOR open/],
    ['the critique reviewed another tree than the one the suite passed on', {}, gate(fact({ worktree_tree: 'f'.repeat(40) })), /reviewed another tree than the one the suite passed on/],
    ['the lane\'s working tree cannot be read as a snapshot would hold it', {}, gate(fact({ worktree_tree: null })), /working tree cannot be read as a review snapshot would hold it/],
  ]) {
    it(`halts low-confidence when ${name}`, () => {
      const d = P.decide(one(over), { verify });
      deepStrictEqual(stepOf(d), ['halt', 'low-confidence']);
      match(d.detail, /commit @ MEDIUM: /);
      match(d.detail, why);
      match(d.detail, /ADR-0072 Decision 1/);
      strictEqual(d.subtaskId, 'A');
    });
  }

  it('LOW, a verb at MEDIUM and an owner decision are unchanged', () => {
    const low = P.decide(one({ next_step: { kind: 'commit', verb: null, confidence: 'LOW' } }), { verify: gate() });
    deepStrictEqual(stepOf(low), ['halt', 'low-confidence']);
    strictEqual(low.detail, 'subtask A: commit @ LOW');
    const verb = P.decide(one({ next_step: { kind: 'verb', verb: 'refine', confidence: 'MEDIUM' } }), { verify: gate() });
    deepStrictEqual(stepOf(verb), ['halt', 'low-confidence']);
    strictEqual(verb.detail, 'subtask A: verb:refine @ MEDIUM');
    deepStrictEqual(stepOf(P.decide(one({ next_step: { kind: 'owner-decision', verb: null, confidence: 'MEDIUM' } }), { verify: gate() })), ['halt', 'owner-decision']);
  });

  it('the review gate still holds a settled commit', () => {
    const d = P.decide(one({ review: { held: true, blocking: true, latest: { id: 'review-4', outcome: 'failed', open: false }, acceptance: { state: 'none' }, outcomes: [], history_incomplete: false, reasons: [] } }), { verify: gate() });
    deepStrictEqual(stepOf(d), ['halt', 'awaiting-owner:review-outcome']);
  });
});

describe('a commit at MEDIUM on settled evidence (lanes)', () => {
  const lanesCtx = (facts) => ({ verify: { offered: true, why: null, suite: true, facts }, inFlight: new Set(), parked: new Set(), lanes: new Map(), started: new Set(), forced: new Map() });
  it('the settled lane commits while the lane with an open MAJOR halts, each on its own lane', () => {
    const v = view({ A: child(ENG_A), B: { ...child(ENG_B, { branch: 'feat/b', originating_subtask: 'B' }), critique: { ...CLEAN, open_major: 1 } } }, 'main');
    const d = P.decideLanes(v, lanesCtx({ A: { suite: fact() }, B: { suite: fact() } }));
    strictEqual(d.outcome, 'lanes', JSON.stringify(d));
    deepStrictEqual(d.laneSteps.map((s) => [s.subtaskId, s.kind, s.suite?.batch_id ?? null]), [['A', 'commit', 'b1']]);
    deepStrictEqual(d.laneHalts.map((h) => [h.subtaskId, h.reason]), [['B', 'low-confidence']]);
  });
});

describe('the admission\'s check of the outcome a settled commit was decided on', () => {
  const carried = { run: 3, review_attempt: 'review-4', reviewed_tree: REVIEWED };
  it('the same current, clean outcome admits it; a step that carries none is not judged', () => {
    strictEqual(P.settledStill(carried, CLEAN), null);
    strictEqual(P.settledStill(undefined, null), null);
  });
  for (const [name, now, why] of [
    ['none is read', null, /no longer current \(none is recorded\)/],
    ['it is no longer current', { ...CLEAN, current: false, reason: 'ledger-moved' }, /no longer current \(ledger-moved\)/],
    ['it now leaves a MAJOR open', { ...CLEAN, open_major: 1 }, /CRITICAL or MAJOR open/],
    ['a new critique run', { ...CLEAN, run: 4 }, /changed since the commit was decided/],
    ['a new review attempt', { ...CLEAN, review_attempt: 'review-5' }, /changed since the commit was decided/],
    ['another reviewed tree', { ...CLEAN, reviewed_tree: 'f'.repeat(40) }, /changed since the commit was decided/],
  ]) {
    it(`refuses it when ${name}`, () => match(P.settledStill(carried, now) ?? '', why));
  }
});

describe('the observer\'s projection of the persona\'s reader', () => {
  it('keeps whether it is current, the counts, the deferred count and whether it names a tree', () => {
    deepStrictEqual(CLEAN, { current: true, reason: 'current', run: 3, review_attempt: 'review-4', open_critical: 0, open_major: 0, deferred: 1, reviewed_tree: REVIEWED, tree: true });
  });

  it('a current read with no counts, or anything it does not know, is not current', () => {
    strictEqual(O.critiqueSummary({ ...READ, outcome: { ...READ.outcome, open_major: null } }).current, false);
    strictEqual(O.critiqueSummary({ ...READ, outcome: null }).current, false);
    strictEqual(O.critiqueSummary({ ...READ, outcome: { ...READ.outcome, open_critical: -1 } }).current, false);
    deepStrictEqual(O.critiqueSummary(undefined), { current: false, reason: 'unreadable' });
    strictEqual(O.critiqueSummary({ ...READ, current: 'yes' }).current, false);
    strictEqual(O.critiqueSummary({ ...READ, reason: 'Not a code!' }).reason, 'unknown');
    strictEqual(O.critiqueSummary({ ...READ, current: false, reason: 'stale' }).reason, 'stale');
  });

  it('current only on the reader\'s own success state, over a recorded record of the known version naming a real tree id', () => {
    const unrec = (over, outcome = {}) => O.critiqueSummary({ ...READ, ...over, outcome: { ...READ.outcome, ...outcome } });
    deepStrictEqual([unrec({ reason: 'unknown' }).current, unrec({ reason: 'unknown' }).reason], [false, 'unknown']);
    deepStrictEqual([unrec({}, { v: 2 }).current, unrec({}, { v: 2 }).reason], [false, 'unrecognized']);
    strictEqual(unrec({}, { status: 'peer-failed' }).current, false);
    deepStrictEqual([unrec({}, { tree: { head: 'e'.repeat(40), worktree_tree: '' } }).tree, unrec({}, { tree: { head: 'e'.repeat(40), worktree_tree: '' } }).reviewed_tree], [false, null]);
    strictEqual(unrec({}, { tree: null }).reviewed_tree, null);
    strictEqual(unrec({}, { tree: { head: 'e'.repeat(40), worktree_tree: 'not-a-tree' } }).tree, false);
    strictEqual(unrec({}, { tree: { head: 'e'.repeat(40), worktree_tree: 'f'.repeat(64) } }).tree, true, 'control: sha256');
    // An unrecognized current read never authorizes a commit at MEDIUM.
    deepStrictEqual(stepOf(P.decide(one({ critique: unrec({}, { v: 2 }) }), { verify: gate() })), ['halt', 'low-confidence']);
    deepStrictEqual(stepOf(P.decide(one({ critique: unrec({}, { tree: { worktree_tree: '' } }) }), { verify: gate() })), ['halt', 'low-confidence']);
  });
});

describe('the observer asks the persona only for an active child that holds the key', () => {
  const o = { cwd: process.cwd(), env: process.env };
  const NONE = '/nonexistent/engineer/scripts/state.mjs';
  it('none for a child with no key, or an archived one; an older persona carrying it unread is unknown, with no call', () => {
    strictEqual(O.observeCritique({ verb: 'critique' }, 'active', '/w.md', { engCli: NONE, o }), null);
    strictEqual(O.observeCritique({ critique_outcome: '{}' }, 'archived', '/w.md', { engCli: NONE, o }), null);
    deepStrictEqual(O.observeCritique({ _forward_compat_unknowns: [{ key: 'critique_outcome', value: '{}', raw: 'x' }] }, 'active', '/w.md', { engCli: NONE, o }), { current: false, reason: 'older-persona' });
  });
  it('a reader that fails (an engineer without the command) is unknown', () => {
    deepStrictEqual(O.observeCritique({ critique_outcome: '{}' }, 'active', '/w.md', { engCli: NONE, o }), { current: false, reason: 'unreadable' });
  });
});

describe('the fingerprint takes the outcome', () => {
  it('a lane parked on it is picked up when the outcome changes, and a child with none keeps the fingerprint it had', () => {
    const fp = (critique) => P.parkFingerprint(view({ A: child(ENG_A, { critique }) }), 'A', { form: 'lane' });
    notStrictEqual(fp(CLEAN), fp({ ...CLEAN, open_major: 1 }), 'its counts');
    notStrictEqual(fp(CLEAN), fp({ ...CLEAN, current: false, reason: 'superseded' }), 'whether it is current');
    notStrictEqual(fp(CLEAN), fp({ ...CLEAN, run: 4 }), 'a new critique run');
    strictEqual(fp(CLEAN), fp({ ...CLEAN }), 'the same outcome');
    // A child with none hashes as before the key existed.
    const plain = child(ENG_A);
    delete plain.critique;
    strictEqual(fp(null), P.parkFingerprint(view({ A: plain }), 'A', { form: 'lane' }));
  });

  it('without peers, whether it is current is left out, the record kept', () => {
    const lf = (critique) => P.laneFingerprint(view({ A: child(ENG_A, { critique }) }), 'A', { withoutPeers: true });
    strictEqual(lf(CLEAN), lf({ ...CLEAN, current: false, reason: 'superseded' }));
    notStrictEqual(lf(CLEAN), lf({ ...CLEAN, open_major: 1 }));
  });

  it('a park kept before the outcome facts (fingerprint version 4) is never compared', () => {
    ok(P.PARK_FINGERPRINT_VERSION >= 5);
    const now = P.parkFingerprint(view({ A: child(ENG_A) }), 'A', { form: 'lane' });
    strictEqual(P.compareKept({ fingerprint_version: 4, form: 'lane', fingerprint: 'x' }, { fingerprint: now, form: 'lane' }), 'incomparable');
    strictEqual(P.compareKept({ fingerprint_version: P.PARK_FINGERPRINT_VERSION, form: 'lane', fingerprint: 'x' }, { fingerprint: now, form: 'lane' }), 'changed', 'control');
  });
});
