// ADR-0073 Decision 3 (implementation note of 2026-12-15): the refine-cap
// gate's judgment, its set and clears, the recurring-finding answer inside a
// refine run, the required checks bound to the working tree, and the
// follow-up hold exit (c) leaves. The rules are held in process through the
// pure module (lib/refine-cap.mjs), then through the functions the CLI calls
// (state.mjs writeRefineCap, writeRefineHold) on a real workflow file; one
// CLI call covers the dispatcher.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, rejects, strictEqual, throws } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { personaInfo, personasFor } from './_personas.mjs';

const BASELINE = { branch: 'test', head: '0000000000000000000000000000000000000000', status_digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' };
const T0 = '2026-12-15T10:00:00Z';
const RUN = 'rr-20261215T100000Z-abcdef';
const at = (min) => `2026-12-15T10:${String(min).padStart(2, '0')}:00Z`;
const fixedRandom = (hex) => () => Buffer.from(hex, 'hex');
const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_')));
const AUTOPILOT_ENV = () => ({ ...noEnv(), AGENTIC_AUTOPILOT: 'autopilot-20261215T100000Z-abcdef' });
const verify = (id, registered) => ({ id, phase: 'refine', type: 'refine-verify', state: 'closed', outcome: 'concerns', run_id: id, tree_reason: 'not-isolated', registered_at: registered });

const row = (key, extra = {}) => ({ key, severity: 'MAJOR', kind: 'deferrable', protected: 'none', changes_verdict: false, fixable_by_pass: true, ...extra });
const blocker = (key, extra = {}) => row(key, { severity: 'CRITICAL', kind: 'blocker', protected: 'critical', changes_verdict: true, ...extra });
// A recurring MAJOR that does not change the verdict: the one a deferral makes a known limit.
const recurringRow = (key, extra = {}) => row(key, { kind: 'blocker', protected: 'recurring', ...extra });
const cls = (rows, extra = {}) => ({ v: 1, deliverable: 'code', rows, required_checks: [], ...extra });
const PASS = (n) => (n === 0 ? null : `${RUN}.p${n}`);
const answer = (exit, extra = {}) => ({ exit, at: at(30), pass: `${RUN}.p1`, row: exit === 'defer' ? { key: 'F3', path: null, severity: 'MAJOR', changes_verdict: false, fixable_by_pass: true } : null, ...extra });
const deferred = (key) => ({ key: `finding:${key}`, severity: 'MAJOR', statement: `limit ${key}`, why: 'off the primary path', revisit: 'when it is' });

function setRecord(workflowPath, key, raw) {
  const text = readFileSync(workflowPath, 'utf8');
  const line = `${key}: ${JSON.stringify(raw)}`;
  const re = new RegExp(`^${key}: .*$`, 'm');
  writeFileSync(workflowPath, re.test(text) ? text.replace(re, () => line) : text.replace(/\n---\n/, () => `\n${line}\n---\n`));
}

for (const persona of personasFor('scripts/lib/refine-cap.mjs')) {
  const P = personaInfo(persona);
  const C = await import(pathToFileURL(P.path('scripts/lib/refine-cap.mjs')).href);
  const R = await import(pathToFileURL(P.path('scripts/lib/refine-runs.mjs')).href);
  const S = await import(pathToFileURL(P.path('scripts/state.mjs')).href);
  const engineer = P.declaration.capabilities?.commit_surface === true;
  const raise = (fn, code) => throws(fn, (err) => err instanceof C.RefineCapError && err.code === code);

  // A refine run with `n` settled passes (the third through the grant).
  function settledRaw(n) {
    let raw = R.startRun(undefined, { now: T0, random: fixedRandom('abcdef') }).raw;
    for (let i = 1; i <= n; i += 1) {
      if (i === 3) raw = R.grantFinalPass(raw, { runId: RUN }).raw;
      const opened = R.openPass(raw, { runId: RUN, now: at(i * 10) });
      raw = R.settlePass(opened.raw, { passId: opened.pass.id, attemptId: `v${i}`, attempt: verify(`v${i}`, at(i * 10 + 1)), now: at(i * 10 + 2) }).raw;
    }
    return raw;
  }
  const runOf = (raw) => JSON.parse(raw).runs.at(-1);

  describe(`${persona}: the refine-cap judgment, in process`, () => {
    it('validates the classification: a kind its facts contradict is refused', () => {
      const ok1 = C.checkClassification(cls([row('F1'), blocker('F2'), row('F3', { severity: 'MINOR', kind: 'minor' })]));
      deepStrictEqual(ok1.deferrable.map((r) => r.key), ['F1']);
      deepStrictEqual(ok1.blockers.map((r) => r.key), ['F2']);
      raise(() => C.checkClassification(cls([row('F1', { changes_verdict: true })])), 'contradiction');
      raise(() => C.checkClassification(cls([row('F1', { severity: 'MINOR', protected: 'contested' })])), 'contradiction');
      raise(() => C.checkClassification(cls([row('F1', { severity: 'CRITICAL', kind: 'blocker' })])), 'contradiction');
      // A CRITICAL always changes the verdict (Decision 4): no deferral makes it a limit.
      raise(() => C.checkClassification(cls([blocker('F1', { protected: 'recurring', changes_verdict: false })])), 'contradiction');
      raise(() => C.checkClassification(cls([row('F1'), row('F1')])), 'bad-classification');
      raise(() => C.checkClassification(cls([row('F1')], { deliverable: 'document' })), 'bad-classification');
      // The deliverable's form is the persona's: its record proves the limits.
      raise(() => C.checkClassification(cls([row('F1')], { deliverable: 'designer-post-code' }), { persona: 'founder', commitSurface: false }), 'bad-deliverable');
      raise(() => C.checkClassification(cls([row('F1')]), { persona: 'designer', commitSurface: false }), 'bad-deliverable');
      raise(() => C.checkClassification(cls([], { accessibility_gate: 'PASS' }), { persona: 'engineer', commitSurface: true }), 'bad-classification');
      // The digest names the rows: another classification is another digest.
      ok(C.checkClassification(cls([row('F1')])).sha256 !== C.checkClassification(cls([row('F2')])).sha256);
    });

    it('judges continue while a pass is left, then gates at the budget, and completes on a clean pass', () => {
      const one = runOf(settledRaw(1));
      strictEqual(C.judge({ run: one, classification: C.checkClassification(cls([row('F1')])) }).outcome, 'continue');
      strictEqual(C.judge({ run: one, classification: C.checkClassification(cls([])) }).outcome, 'complete');
      const two = runOf(settledRaw(2));
      const g = C.judge({ run: two, classification: C.checkClassification(cls([row('F1')])) });
      deepStrictEqual([g.outcome, g.reason, g.exits, g.limits], ['gate', 'budget', ['a', 'b', 'c'], ['F1']]);
      const withBlocker = C.judge({ run: two, classification: C.checkClassification(cls([row('F1'), blocker('F2')])) });
      deepStrictEqual(withBlocker.exits, ['a', 'c']);
      // After the final pass: complete with the limits left, or route only.
      const three = runOf(settledRaw(3));
      strictEqual(C.judge({ run: three, classification: C.checkClassification(cls([row('F1')])) }).outcome, 'complete');
      deepStrictEqual(C.judge({ run: three, classification: C.checkClassification(cls([blocker('F2')])) }).exits, ['c']);
    });

    it('orders the reasons: batches rejected, then unfixable, then the budget; recurring first of all', () => {
      const one = runOf(settledRaw(1));
      const rejected = { ...one, rejected_batches: 2 };
      deepStrictEqual(C.judge({ run: rejected, classification: C.checkClassification(cls([row('F1')])) }).exits, ['b', 'c']);
      deepStrictEqual(C.judge({ run: rejected, classification: C.checkClassification(cls([blocker('F2', { fixable_by_pass: false })])) }).reason, 'batches-rejected');
      deepStrictEqual(C.judge({ run: rejected, classification: C.checkClassification(cls([row('F1')])), keptUnreviewed: ['a.md'] }).exits, ['c']);
      const unfixable = C.judge({ run: one, classification: C.checkClassification(cls([blocker('F2', { fixable_by_pass: false })])) });
      deepStrictEqual([unfixable.reason, unfixable.exits], ['unfixable', ['c']]);
      const recurring = C.checkClassification(cls([recurringRow('F3')]));
      deepStrictEqual(C.judge({ run: rejected, classification: recurring }), { outcome: 'recurring', keys: ['F3'], evidence_pass: `${RUN}.p1` });
      // Deferred by the owner, it is no blocker: a limit to prove, kept when a
      // later classification no longer lists it.
      deepStrictEqual(C.judge({ run: one, classification: recurring, answers: new Map([['F3', answer('defer')]]) }).limits, ['F3']);
      deepStrictEqual(C.judge({ run: one, classification: C.checkClassification(cls([])), answers: new Map([['F3', answer('defer')]]) }).limits, ['F3']);
      strictEqual(C.judge({ run: one, classification: recurring, answers: new Map([['F3', answer('fix-now')]]) }).outcome, 'continue');
      // A fix-now answers the pass it authorizes: recurring again on a later settled pass, the owner answers again.
      // Decided by the pass's identity: an answer on an earlier pass, whatever its time, is no answer here.
      deepStrictEqual(C.judge({ run: one, classification: recurring, answers: new Map([['F3', answer('fix-now', { pass: null, at: at(50) })]]) }), { outcome: 'recurring', keys: ['F3'], evidence_pass: `${RUN}.p1` });
      // A deferred finding a peer now contests is a blocker again, whatever the deferral said.
      const contested = C.checkClassification(cls([row('F3', { kind: 'blocker', protected: 'contested' })]));
      deepStrictEqual(C.judge({ run: one, classification: contested, answers: new Map([['F3', answer('defer')]]) }).blockers, ['F3']);
      // A deferral answers the severity the owner accepted: regraded, the finding is the owner's again, or a blocker when not recurring.
      const minor = answer('defer', { row: { key: 'F3', path: null, severity: 'MINOR', changes_verdict: false, fixable_by_pass: true } });
      deepStrictEqual(C.judge({ run: one, classification: recurring, answers: new Map([['F3', minor]]) }).keys, ['F3']);
      deepStrictEqual(C.judge({ run: one, classification: C.checkClassification(cls([row('F3')])), answers: new Map([['F3', minor]]) }).blockers, ['F3']);
      // Once deferred as verdict-changing, a later deferral as a MAJOR does not lift it.
      deepStrictEqual(C.judge({ run: one, classification: recurring, answers: new Map([['F3', answer('defer', { verdict: true })]]) }).blockers, ['F3']);
      // ... nor a later fix-now that leaves it open as a MINOR.
      deepStrictEqual(C.judge({ run: one, classification: C.checkClassification(cls([row('F3', { severity: 'MINOR', kind: 'minor' })])), answers: new Map([['F3', answer('fix-now', { verdict: true })]]) }).blockers, ['F3']);
      // A deferred finding that changes the verdict stays a blocker.
      const verdict = C.judge({ run: one, classification: recurring, answers: new Map([['F3', answer('defer', { row: { key: 'F3', path: null, severity: 'MAJOR', changes_verdict: true, fixable_by_pass: true } })]]) });
      deepStrictEqual([verdict.outcome, verdict.blockers], ['continue', ['F3']]);
      // So does one deferred as a limit that the latest classification now says changes the verdict.
      const escalated = C.checkClassification(cls([recurringRow('F3', { changes_verdict: true, fixable_by_pass: false })]));
      const raised = C.judge({ run: one, classification: escalated, answers: new Map([['F3', answer('defer')]]) });
      deepStrictEqual([raised.reason, raised.blockers, raised.limits], ['unfixable', ['F3'], []]);
      // A deferred blocker no pass can fix keeps that fact when a later classification omits it.
      const kept = C.judge({ run: one, classification: C.checkClassification(cls([])), answers: new Map([['F3', answer('defer', { row: { key: 'F3', path: null, severity: 'CRITICAL', changes_verdict: true, fixable_by_pass: false } })]]) });
      deepStrictEqual([kept.reason, kept.exits], ['unfixable', ['c']]);
      // A latest re-critique that did not converge holds any persona's run open.
      const unconvergedRun = { ...one, passes: [...one.passes.slice(0, -1), { ...one.passes.at(-1), recritique_only: true, converged: false }] };
      strictEqual(C.judge({ run: unconvergedRun, classification: C.checkClassification(cls([])) }).outcome, 'continue');
      // A key such as constructor is no answer.
      strictEqual(C.judge({ run: one, classification: C.checkClassification(cls([blocker('constructor', { protected: 'recurring' })])) }).outcome, 'recurring');
      // A required check recorded failed is a blocker a pass can fix.
      deepStrictEqual(C.judge({ run: one, classification: C.checkClassification(cls([])), failedChecks: ['npm-test'] }).blockers, ['check:npm-test']);
    });

    it('the designer completes only on positive convergence evidence', () => {
      const one = runOf(settledRaw(1));
      strictEqual(C.judge({ run: one, classification: C.checkClassification(cls([])), designer: true }).outcome, 'continue');
      strictEqual(C.judge({ run: one, classification: C.checkClassification(cls([], { accessibility_gate: 'PASS' })), designer: true }).outcome, 'complete');
      strictEqual(C.judge({ run: one, classification: C.checkClassification(cls([], { accessibility_gate: 'FAIL' })), designer: true }).outcome, 'continue');
      // A converged re-critique never outweighs an accessibility FAIL.
      const converged = { ...one, passes: [...one.passes.slice(0, -1), { ...one.passes.at(-1), recritique_only: true, converged: true }] };
      strictEqual(C.judge({ run: converged, classification: C.checkClassification(cls([], { accessibility_gate: 'FAIL' })), designer: true }).outcome, 'continue');
      strictEqual(C.judge({ run: converged, classification: C.checkClassification(cls([])), designer: true }).outcome, 'complete');
      // A latest re-critique that did not converge holds it open, whatever the verdict.
      const unconverged = { ...one, passes: [...one.passes.slice(0, -1), { ...one.passes.at(-1), recritique_only: true, converged: false }] };
      strictEqual(C.judge({ run: unconverged, classification: C.checkClassification(cls([], { accessibility_gate: 'PASS' })), designer: true }).outcome, 'continue');
      // An accepted entry counts as closed only once a re-critique settled
      // after the deferral converged: a PASS alone does not.
      const deferral = new Map([['F3', answer('defer', { at: at(50) })]]);
      strictEqual(C.judge({ run: one, classification: C.checkClassification(cls([], { accessibility_gate: 'PASS' })), answers: deferral, designer: true }).outcome, 'continue');
      strictEqual(C.judge({ run: converged, classification: C.checkClassification(cls([])), answers: new Map([['F3', answer('defer', { at: at(1) })]]), designer: true }).outcome, 'complete');
    });

    it('refuses the generic complete past the budget, after two rejected batches, and with a gate recorded', () => {
      const two = runOf(settledRaw(2));
      strictEqual(C.genericCompleteProblem(two, null), null);
      match(C.genericCompleteProblem({ ...two, rejected_batches: 2 }, null), /rejected entirely/);
      match(C.genericCompleteProblem(runOf(settledRaw(3)), null), /past its budget/);
      // Exit (a) granted, its pass not yet run: the judgment ends it.
      match(C.genericCompleteProblem(runOf(R.grantFinalPass(settledRaw(2), { runId: RUN }).raw), null), /past its budget/);
      const doc = { v: 1, run: RUN, gate: { id: 'rc-20261215T100000Z-000001' }, resolved: [], hold: null, checks: [] };
      match(C.genericCompleteProblem(two, doc), /gate of its own/);
    });

    it('a resolved gate answers already on the same resolution; any other clear is refused', () => {
      const classification = C.checkClassification(cls([row('F1')]));
      const judgment = C.judge({ run: runOf(settledRaw(2)), classification });
      const id = 'rc-20261215T100000Z-000001';
      const doc = C.setGate(C.editableRefineCap(undefined, RUN), { judgment, classification, now: at(30), gateId: id });
      strictEqual(C.decodeRefineCap(C.encodeRefineCap(doc)).state, 'ok');
      raise(() => C.resolveGate(doc, { gateId: 'rc-20261215T100000Z-000002', kind: 'refine-cap', exit: 'a', resolution: {}, now: at(31) }), 'stale-gate');
      raise(() => C.resolveGate(doc, { gateId: id, kind: 'recurring-finding', exit: 'defer', resolution: {}, now: at(31) }), 'wrong-gate');
      const first = C.resolveGate(doc, { gateId: id, kind: 'refine-cap', exit: 'a', resolution: { exit: 'a' }, now: at(31) });
      strictEqual(C.resolveGate(first.doc, { gateId: id, kind: 'refine-cap', exit: 'a', resolution: { exit: 'a' }, now: at(32) }).already, true);
      raise(() => C.resolveGate(first.doc, { gateId: id, kind: 'refine-cap', exit: 'c', resolution: { exit: 'c' }, now: at(32) }), 'resolved-otherwise');
      const cOnly = C.setGate(C.editableRefineCap(undefined, RUN), { judgment: { ...judgment, exits: ['c'] }, classification, now: at(30), gateId: id });
      raise(() => C.resolveGate(cOnly, { gateId: id, kind: 'refine-cap', exit: 'b', resolution: {}, now: at(31) }), 'exit-not-offered');
      // A hand edit, or a duplicate member, reads unreadable.
      strictEqual(C.decodeRefineCap(C.encodeRefineCap(doc).replace('{"v":1,', '{"v":1,"v":1,')).state, 'unreadable');
    });

    it('routes exit (c) to the declared phases, and a follow-up to the hold phase', () => {
      deepStrictEqual(C.routePosition({ route: 'decide', persona: 'engineer', start: true }), { verb: 'decide', phase: 'phase-1-brainstorm-decide' });
      deepStrictEqual(C.routePosition({ route: 'investigate', persona: 'founder', start: true }), { verb: 'investigate', phase: 'phase-1-discover' });
      deepStrictEqual(C.routePosition({ route: 'decide', persona: 'designer', start: true }), { verb: 'decide', phase: 'phase-1-decide' });
      deepStrictEqual(C.routePosition({ route: 'follow-up', persona: 'designer', start: true }), { verb: 'refine', phase: C.HOLD_PHASE });
      deepStrictEqual(C.routePosition({ route: 'decide', persona: 'engineer', start: false }), { verb: 'decide', phase: null });
      // Every persona declares each phase a route can move a start workflow to.
      const phases = P.declaration.lifecycle.phases.map((p) => p.id);
      for (const route of C.CAP_ROUTES) ok(phases.includes(C.routePosition({ route, persona, start: true }).phase), `${persona} declares ${route}'s phase`);
    });
  });

  describe(`${persona}: writeRefineCap and writeRefineHold on a workflow file`, () => {
    async function workflow(t, { runs = settledRaw(2), workflowType = 'verb-chain' } = {}) {
      const repoRoot = tmpDir(t, `${persona}-refine-cap-`);
      await S.createWorkflow({ repoRoot, verb: 'refine', host: 'claude', persona, gitBaseline: BASELINE, originalRequest: 'refine cap', workflowType, env: noEnv() });
      const [workflowPath] = await S.listWorkflowFiles(repoRoot);
      setRecord(workflowPath, 'refine_runs', runs);
      return { repoRoot, workflowPath };
    }
    const fm = (workflowPath) => S.parseWorkflowFile(readFileSync(workflowPath, 'utf8')).frontmatter;
    const call = (workflowPath, args) => S.writeRefineCap({ workflowPath, runId: RUN, env: noEnv(), now: new Date(at(40)), random: fixedRandom('000001'), ...args });
    const GATE = 'rc-20261215T104000Z-000001';
    const deliverable = engineer ? 'code' : persona === 'designer' ? 'designer-post-code' : 'document';
    // A row as this persona's deliverable holds it (a document's, with its path).
    const prow = (key, extra = {}) => row(key, { ...(deliverable === 'document' ? { path: 'plan.md' } : {}), ...extra });
    const pblocker = (key, extra = {}) => blocker(key, { ...(deliverable === 'document' ? { path: 'plan.md' } : {}), ...extra });

    it('sets the gate once, refuses a stale or replayed different clear, and exit (a) grants the final pass', async (t) => {
      const { workflowPath } = await workflow(t);
      const classification = cls([prow('F1')], { deliverable });
      // The classification reads the latest settled pass, never an earlier one.
      await rejects(call(workflowPath, { action: 'judge', classification, evidencePass: PASS(1) }), /latest settled pass/);
      const set = await call(workflowPath, { action: 'judge', classification, evidencePass: PASS(2) });
      deepStrictEqual([set.outcome, set.gate, set.gate_id, set.reason], ['gate', 'refine-cap', GATE, 'budget']);
      strictEqual(fm(workflowPath).awaiting_owner_gate, 'refine-cap');
      match(readFileSync(workflowPath, 'utf8'), /### Refine cap reached\n\n<a id="refine-cap"><\/a>/);
      await rejects(call(workflowPath, { action: 'judge', classification, evidencePass: PASS(2) }), /is pending/);
      await rejects(S.writeRefineRun({ workflowPath, action: 'end', state: 'complete', runId: RUN, env: noEnv() }), /refine-cap is pending|pending/);
      await rejects(call(workflowPath, { action: 'clear', gateId: 'rc-20261215T104000Z-000002', exit: 'a' }), /not the pending gate/);
      await rejects(call(workflowPath, { action: 'clear', gateId: GATE, exit: 'a', classification }), /only judge takes a classification/);
      // A record edited by hand (the limits emptied) is not the gate its
      // classification gives: refused.
      const raw = fm(workflowPath).refine_cap;
      const edited = JSON.parse(raw);
      edited.gate.limits = [];
      setRecord(workflowPath, 'refine_cap', JSON.stringify(edited));
      await rejects(call(workflowPath, { action: 'clear', gateId: GATE, exit: 'a' }), /not the one its classification gives now/);
      setRecord(workflowPath, 'refine_cap', raw);
      const a = await call(workflowPath, { action: 'clear', gateId: GATE, exit: 'a' });
      strictEqual(a.exit, 'a');
      const after = fm(workflowPath);
      strictEqual(after.awaiting_owner_gate, undefined);
      strictEqual(JSON.parse(after.refine_runs).runs[0].final_grant, 'open');
      deepStrictEqual([after.next_step_kind, after.next_step_verb], ['verb', 'refine']);
      strictEqual((await call(workflowPath, { action: 'clear', gateId: GATE, exit: 'a' })).already, true);
      // A replay with another resolution text is another decision.
      await rejects(call(workflowPath, { action: 'clear', gateId: GATE, exit: 'a', resolution: 'something else' }), /resolved already/);
      await rejects(call(workflowPath, { action: 'clear', gateId: GATE, exit: 'c', route: 'decide' }), /resolved already/);
      // With the final pass granted, the generic complete is the judgment's.
      await rejects(S.writeRefineRun({ workflowPath, action: 'end', state: 'complete', runId: RUN, env: noEnv() }), /past its budget/);
    });

    it('judges nothing while another owner gate is pending (one gate at a time)', async (t) => {
      const { workflowPath } = await workflow(t, { runs: settledRaw(1) });
      await S.setAwaitingOwner({ workflowPath, host: 'claude', gate: 'scope-routing', anchor: 'scope', env: noEnv() });
      const before = readFileSync(workflowPath, 'utf8');
      await rejects(call(workflowPath, { action: 'judge', classification: cls([], { deliverable }), evidencePass: PASS(1) }), /scope-routing is pending/);
      strictEqual(readFileSync(workflowPath, 'utf8'), before);
    });

    if (engineer) {
      it('exit (b) is refused until every deferrable key has a limit of the run, then completes the run', async (t) => {
        const { workflowPath } = await workflow(t);
        const classification = cls([row('F1'), row('F2')]);
        await call(workflowPath, { action: 'judge', classification, evidencePass: PASS(2) });
        const before = readFileSync(workflowPath, 'utf8');
        const blocked = await call(workflowPath, { action: 'clear', gateId: GATE, exit: 'b' });
        deepStrictEqual([blocked.outcome, blocked.problems.length], ['blocked', 2]);
        match(blocked.problems.join(' '), /F1: no code limits entry.*F2: no code limits entry/);
        strictEqual(readFileSync(workflowPath, 'utf8'), before);
        await S.writeCodeLimits({ workflowPath, runId: RUN, request: { upsert: [deferred('F1')] }, env: noEnv(), now: new Date(at(41)) });
        // An entry of another severity is not the limit of a MAJOR finding.
        await S.writeCodeLimits({ workflowPath, runId: RUN, request: { upsert: [{ ...deferred('F2'), severity: 'MINOR' }] }, env: noEnv(), now: new Date(at(41)) });
        match((await call(workflowPath, { action: 'clear', gateId: GATE, exit: 'b' })).problems.join(' '), /F2: its entry is not a deferred MAJOR entry/);
        await S.writeCodeLimits({ workflowPath, runId: RUN, request: { upsert: [deferred('F2')] }, env: noEnv(), now: new Date(at(41)) });
        const b = await call(workflowPath, { action: 'clear', gateId: GATE, exit: 'b' });
        deepStrictEqual(b.limits, ['F1', 'F2']);
        const after = fm(workflowPath);
        strictEqual(JSON.parse(after.refine_runs).runs[0].state, 'complete');
        strictEqual(after.next_step_kind, 'commit');
      });

      it('recurring-finding inside a run: the judgment sets it, the generic writers refuse it, a deferral writes its accepted entry', async (t) => {
        const { workflowPath } = await workflow(t, { runs: settledRaw(1) });
        const classification = cls([recurringRow('F3')]);
        // finish-verb's gate is refused inside the open run, as the generic set is.
        await rejects(S.appendPhase({ workflowPath, host: 'claude', verb: 'refine', phaseLabel: 'p', phaseNote: 'n', ownerGate: { gate: 'recurring-finding', anchor: 'r' }, env: noEnv() }), /refine-cap --action judge/);
        const set = await call(workflowPath, { action: 'judge', classification, evidencePass: PASS(1) });
        deepStrictEqual([set.gate, set.keys], ['recurring-finding', ['F3']]);
        await rejects(S.clearAwaitingOwner({ workflowPath, host: 'claude', gate: 'recurring-finding', nextStep: { kind: 'verb', verb: 'refine', confidence: 'HIGH' }, env: noEnv() }), /refine-cap --action recurring/);
        // A pass opens only once the gate is resolved, the generic key aside.
        await rejects(S.writeRefineRun({ workflowPath, action: 'pass-open', runId: RUN, env: noEnv() }), /pending/);
        // A code deferral writes the accepted entries of the gate's findings, in the same write.
        await rejects(call(workflowPath, { action: 'recurring', gateId: GATE, answer: 'defer' }), /in the same write/);
        const accepted = { key: 'finding:F3', accepted: true, severity: 'MAJOR', statement: 's', effect: 'e', revisit: 'r' };
        // An accepted entry keeps its finding's severity.
        await rejects(call(workflowPath, { action: 'recurring', gateId: GATE, answer: 'defer', codeLimits: { upsert: [{ ...accepted, severity: 'SUGGESTION' }] } }), /keeps its finding's severity/);
        await rejects(call(workflowPath, { action: 'recurring', gateId: GATE, answer: 'defer', codeLimits: { upsert: [accepted, { ...accepted, key: 'finding:F9' }] } }), /only accepted entries of the gate's findings/);
        const answered = await call(workflowPath, { action: 'recurring', gateId: GATE, answer: 'defer', codeLimits: { upsert: [accepted] } });
        strictEqual(answered.answer, 'defer');
        const after = fm(workflowPath);
        strictEqual(after.awaiting_owner_gate, undefined);
        strictEqual(JSON.parse(after.code_limits).entries[0].state, 'accepted');
        // Judged again, the accepted entry covers it: the run completes.
        const done = await S.writeRefineCap({ workflowPath, runId: RUN, action: 'judge', classification, evidencePass: PASS(1), env: noEnv(), now: new Date(at(45)), random: fixedRandom('000002') });
        strictEqual(done.outcome, 'complete');
      });

      it('fix now is refused on a finding no pass can fix: deferred, a verdict-changing one still routes the run (exit (c))', async (t) => {
        const { workflowPath } = await workflow(t, { runs: settledRaw(1) });
        const classification = cls([blocker('F3', { protected: 'recurring', fixable_by_pass: false })]);
        await call(workflowPath, { action: 'judge', classification, evidencePass: PASS(1) });
        await rejects(call(workflowPath, { action: 'recurring', gateId: GATE, answer: 'fix-now' }), /no refine pass can fix F3/);
        const accepted = { key: 'finding:F3', accepted: true, severity: 'CRITICAL', statement: 's', effect: 'e', revisit: 'r' };
        await call(workflowPath, { action: 'recurring', gateId: GATE, answer: 'defer', codeLimits: { upsert: [accepted] } });
        const routed = await S.writeRefineCap({ workflowPath, runId: RUN, action: 'judge', classification, evidencePass: PASS(1), env: noEnv(), now: new Date(at(45)), random: fixedRandom('000002') });
        deepStrictEqual([routed.reason, routed.exits], ['unfixable', ['c']]);
      });

      it('exit (c) to a follow-up leaves a hold: a new run and the direct commit decision are refused until it is left, once', async (t) => {
        const { workflowPath } = await workflow(t);
        const classification = cls([blocker('F2')]);
        await call(workflowPath, { action: 'judge', classification, evidencePass: PASS(2) });
        await rejects(call(workflowPath, { action: 'clear', gateId: GATE, exit: 'c', route: 'follow-up' }), /follow-up the owner names/);
        const c = await call(workflowPath, { action: 'clear', gateId: GATE, exit: 'c', route: 'follow-up', followUp: 'Rework the parser first.' });
        strictEqual(c.route, 'follow-up');
        strictEqual(JSON.parse(fm(workflowPath).refine_runs).runs[0].state, 'incomplete');
        await rejects(S.writeRefineRun({ workflowPath, action: 'start', env: noEnv() }), /follow-up hold/);
        await rejects(S.allowRefineCommit({ workflowPath, runId: RUN, note: 'ship it', env: noEnv() }), /refine-hold --to commit/);
        match(S.refineCommitAdmission(fm(workflowPath), { workflowPath: 'w.md' }).message, /refine-hold --workflow-path w.md --run-id .* --gate-id .* --to commit/);
        const left = await S.writeRefineHold({ workflowPath, runId: RUN, gateId: GATE, to: 'commit', note: 'ship it', env: noEnv() });
        strictEqual(left.already, false);
        strictEqual(S.refineCommitAdmission(fm(workflowPath)), null);
        strictEqual((await S.writeRefineHold({ workflowPath, runId: RUN, gateId: GATE, to: 'commit', note: 'ship it', env: noEnv() })).already, true);
        await rejects(S.writeRefineHold({ workflowPath, runId: RUN, gateId: GATE, to: 'commit', note: 'another reason', env: noEnv() }), /with another note/);
        await rejects(S.writeRefineHold({ workflowPath, runId: RUN, gateId: GATE, to: 'close', note: 'x', env: noEnv() }), /left already/);
      });

      it('binds a required check to the working tree it ran on', async (t) => {
        const { repoRoot, workflowPath } = await workflow(t, { runs: settledRaw(1) });
        const git = (...a) => execFileSync('git', a, { cwd: repoRoot, encoding: 'utf8', env: noEnv() });
        git('init', '-q', '-b', 'test');
        git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base');
        writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
        const classification = cls([], { required_checks: ['npm-test'] });
        const judge = () => call(workflowPath, { action: 'judge', classification, evidencePass: PASS(1), repoRoot });
        const blocked = await judge();
        deepStrictEqual([blocked.outcome, blocked.problems], ['complete-blocked', ['check npm-test: not recorded (refine-cap --action check)']]);
        // A check recorded failed is a blocker: another pass, never a close.
        await call(workflowPath, { action: 'check', repoRoot, check: { name: 'npm-test', result: 'failed' } });
        deepStrictEqual([(await judge()).outcome, (await judge()).blockers], ['continue', ['check:npm-test']]);
        await call(workflowPath, { action: 'check', repoRoot, check: { name: 'npm-test', result: 'passed' } });
        writeFileSync(join(repoRoot, 'a.txt'), 'two\n');
        match((await judge()).problems[0], /another working tree/);
        await call(workflowPath, { action: 'check', repoRoot, check: { name: 'npm-test', result: 'passed' } });
        strictEqual((await judge()).outcome, 'complete');
      });

      it('a gate set on a failed check stays resolvable once the check is recorded again or the tree is edited', async (t) => {
        const { repoRoot, workflowPath } = await workflow(t);
        const git = (...a) => execFileSync('git', a, { cwd: repoRoot, encoding: 'utf8', env: noEnv() });
        git('init', '-q', '-b', 'test');
        git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base');
        const classification = cls([], { required_checks: ['npm-test'] });
        await call(workflowPath, { action: 'check', repoRoot, check: { name: 'npm-test', result: 'failed' } });
        const set = await call(workflowPath, { action: 'judge', classification, evidencePass: PASS(2), repoRoot });
        deepStrictEqual([set.reason, set.exits, set.blockers], ['budget', ['a', 'c'], ['check:npm-test']]);
        await call(workflowPath, { action: 'check', repoRoot, check: { name: 'npm-test', result: 'passed' } });
        writeFileSync(join(repoRoot, 'a.txt'), 'edited\n');
        const routed = await call(workflowPath, { action: 'clear', gateId: GATE, exit: 'c', route: 'decide', repoRoot });
        strictEqual(routed.route, 'decide');
      });
    } else {
      it('exit (c) moves a start workflow to its declared phase; the hold has no commit here', async (t) => {
        const { workflowPath } = await workflow(t, { workflowType: 'start' });
        const classification = cls([pblocker('F2')], { deliverable });
        await call(workflowPath, { action: 'judge', classification, evidencePass: PASS(2) });
        await call(workflowPath, { action: 'clear', gateId: GATE, exit: 'c', route: 'decide' });
        const after = fm(workflowPath);
        deepStrictEqual([after.verb, after.current_phase, after.next_step_verb], ['decide', 'phase-1-decide', 'decide']);
      });

      it('the follow-up hold closes as a manual handoff (K-1), which only it writes', async (t) => {
        const { workflowPath } = await workflow(t, { workflowType: 'start' });
        const classification = cls([pblocker('F2')], { deliverable });
        await call(workflowPath, { action: 'judge', classification, evidencePass: PASS(2) });
        await call(workflowPath, { action: 'clear', gateId: GATE, exit: 'c', route: 'follow-up', followUp: 'Owner reworks the flow.' });
        strictEqual(fm(workflowPath).current_phase, C.HOLD_PHASE);
        await rejects(S.writeRefineHold({ workflowPath, runId: RUN, gateId: GATE, to: 'commit', note: 'x', env: noEnv() }), /no commit surface/);
        // The generic terminal write never reaches the manual handoff.
        await rejects(S.setTerminal({ workflowPath, host: 'claude', terminalPhase: 'handoff-complete', terminalMarker: true, nextAction: 'x', env: noEnv() }), /only by refine-hold --to close/);
        // Nor does the generic writer, past the hold or into the handoff's phase, however spelled.
        await rejects(S.appendPhase({ workflowPath, host: 'claude', phaseLabel: 'p', phaseNote: 'n', currentPhase: ['handoff-complete'], env: noEnv() }), /only by refine-hold --to close/);
        await rejects(S.setTerminal({ workflowPath, host: 'claude', terminalPhase: 'summary-complete', terminalMarker: true, nextAction: 'x', nextStep: { kind: 'done', confidence: 'HIGH' }, env: noEnv() }), /follow-up hold not yet taken/);
        await rejects(S.appendPhase({ workflowPath, host: 'claude', phaseLabel: 'p', phaseNote: 'n', currentPhase: 'handoff-complete', env: noEnv() }), /only by refine-hold --to close/);
        await S.writeRefineHold({ workflowPath, runId: RUN, gateId: GATE, to: 'close', note: 'Handed over as it stands.', env: noEnv() });
        const after = fm(workflowPath);
        deepStrictEqual([after.current_phase, after.terminal_marker], ['handoff-complete', true]);
        strictEqual(S.lifecycleEnded(after), true);
        match(readFileSync(workflowPath, 'utf8'), /no convergence-gated publish follows/);
      });

      it('the follow-up hold left to critique returns a start workflow to its working phase', async (t) => {
        const { workflowPath } = await workflow(t, { workflowType: 'start' });
        await call(workflowPath, { action: 'judge', classification: cls([pblocker('F2')], { deliverable }), evidencePass: PASS(2) });
        await call(workflowPath, { action: 'clear', gateId: GATE, exit: 'c', route: 'follow-up', followUp: 'Owner reworks the flow.' });
        await S.writeRefineHold({ workflowPath, runId: RUN, gateId: GATE, to: 'critique', env: noEnv() });
        deepStrictEqual([fm(workflowPath).verb, fm(workflowPath).current_phase, fm(workflowPath).terminal_marker], ['critique', 'phase-3-critique', false]);
      });
    }

    if (persona === 'designer') {
      it('exit (b) of the post-code deliverable takes a handoff whose section names each deferred finding', async (t) => {
        const { workflowPath } = await workflow(t);
        await call(workflowPath, { action: 'judge', classification: cls([row('F1')], { deliverable, accessibility_gate: 'PASS' }), evidencePass: PASS(2) });
        const close = (handoff) => call(workflowPath, { action: 'clear', gateId: GATE, exit: 'b', handoff });
        strictEqual((await close('F1 is fixed\n### Known limits (deferred)\nNone\n')).outcome, 'blocked');
        strictEqual((await close('### Known limits (deferred)\n\n- F2 elsewhere\n\n## Next\n- F1 named past the section\n')).outcome, 'blocked');
        strictEqual((await close('See ### Known limits (deferred)\n- F1 inline\n')).outcome, 'blocked');
        // The item describes the limit: its key and severity alone do not.
        strictEqual((await close('### Known limits (deferred)\n\n- F1 (MAJOR)\n')).outcome, 'blocked');
        strictEqual((await close('### Known limits (deferred)\n\n- F1 (Major)\n')).outcome, 'blocked');
        strictEqual((await close('### Known limits (deferred)\n\n- F1: 버튼 잘림, 개편 때 검토.\n')).outcome, 'closed');
      });
    }

    it('a final pass whose limits cannot be proved stops at the gate, exit (c), not with no way on', async (t) => {
      const { workflowPath } = await workflow(t, { runs: settledRaw(3) });
      const r = await call(workflowPath, { action: 'judge', classification: cls([prow('F1')], { deliverable, ...(deliverable === 'designer-post-code' ? { accessibility_gate: 'PASS' } : {}) }), evidencePass: PASS(3) });
      deepStrictEqual([r.outcome, r.reason, r.exits], ['gate', 'budget', ['c']]);
      // The gate clears by its exit: the run is routed, not stranded.
      const c = await call(workflowPath, { action: 'clear', gateId: GATE, exit: 'c', route: 'follow-up', followUp: 'Carry F1 to the next change.' });
      strictEqual(c.route, 'follow-up');
    });

    it('a generic terminal write waits for the pending gate, and a follow-up leaves the workflow open', async (t) => {
      const { workflowPath } = await workflow(t);
      await call(workflowPath, { action: 'judge', classification: cls([pblocker('F2')], { deliverable }), evidencePass: PASS(2) });
      await rejects(S.setTerminal({ workflowPath, host: 'claude', terminalPhase: 'summary-complete', terminalMarker: true, nextAction: 'x', nextStep: { kind: 'done', confidence: 'HIGH' }, env: noEnv() }), /gate .* is pending/);
      writeFileSync(workflowPath, readFileSync(workflowPath, 'utf8').replace(/^terminal_marker: .*$/m, 'terminal_marker: true'));
      await call(workflowPath, { action: 'clear', gateId: GATE, exit: 'c', route: 'follow-up', followUp: 'Rework it first.' });
      strictEqual(fm(workflowPath).terminal_marker, false);
      // A record no reader can parse rules out no hold: the terminal write waits.
      setRecord(workflowPath, 'refine_cap', JSON.stringify({ v: 9 }));
      await rejects(S.setTerminal({ workflowPath, host: 'claude', terminalPhase: 'summary-complete', terminalMarker: true, nextAction: 'x', nextStep: { kind: 'done', confidence: 'HIGH' }, env: noEnv() }), /cannot be read/);
    });

    it('refuses a workflow of another persona', async (t) => {
      const { workflowPath } = await workflow(t);
      setRecord(workflowPath, 'persona', persona === 'designer' ? 'founder' : 'designer');
      await rejects(call(workflowPath, { action: 'judge', classification: cls([prow('F1')], { deliverable }), evidencePass: PASS(2) }), /the workflow is \w+'s, not/);
      await rejects(S.writeRefineHold({ workflowPath, runId: RUN, gateId: GATE, to: 'critique', env: noEnv() }), /the workflow is \w+'s, not/);
    });

    it(`under an autopilot run the judgment is ${engineer ? 'inert on Claude and interactive on Codex' : 'interactive'}, and the owner's resolutions are refused`, async (t) => {
      const { workflowPath } = await workflow(t);
      const classification = cls([prow('F1')], { deliverable });
      const before = readFileSync(workflowPath, 'utf8');
      if (engineer) {
        const env = { ...AUTOPILOT_ENV(), AGENTIC_HOST: 'claude' };
        strictEqual((await S.writeRefineCap({ workflowPath, runId: RUN, action: 'judge', classification, evidencePass: PASS(2), env })).inert, true);
      }
      // An owner's resolution is refused under any autopilot run, on either host.
      for (const host of ['claude', 'codex']) {
        const env = { ...AUTOPILOT_ENV(), AGENTIC_HOST: host };
        await rejects(S.writeRefineCap({ workflowPath, runId: RUN, action: 'clear', gateId: GATE, exit: 'c', route: 'decide', env }), /autopilot/);
        await rejects(S.writeRefineHold({ workflowPath, runId: RUN, gateId: GATE, to: 'critique', env }), /autopilot/);
      }
      strictEqual(readFileSync(workflowPath, 'utf8'), before);
      const set = await S.writeRefineCap({ workflowPath, runId: RUN, action: 'judge', classification, evidencePass: PASS(2), env: { ...AUTOPILOT_ENV(), AGENTIC_HOST: engineer ? 'codex' : 'claude' }, now: new Date(at(40)), random: fixedRandom('000001') });
      strictEqual(set.gate_id, GATE);
    });

    it('the CLI judges from a classification file and reads the record back', async (t) => {
      const { workflowPath } = await workflow(t);
      const file = join(tmpDir(t, `${persona}-cls-`), 'cls.json');
      writeFileSync(file, JSON.stringify(cls([prow('F1')], { deliverable })));
      const cli = (...args) => spawnSync(process.execPath, [P.path('scripts/state.mjs'), ...args], { encoding: 'utf8', env: noEnv() });
      const r = cli('refine-cap', '--workflow-path', workflowPath, '--run-id', RUN, '--action', 'judge', '--classification-file', file, '--evidence-pass', PASS(2));
      strictEqual(r.status, 0, r.stderr);
      strictEqual(JSON.parse(r.stdout).gate, 'refine-cap');
      const status = JSON.parse(cli('refine-cap-status', '--workflow-path', workflowPath).stdout);
      deepStrictEqual([status.state, status.gate.kind, status.gate.limits], ['ok', 'refine-cap', ['F1']]);
    });
  });
}
