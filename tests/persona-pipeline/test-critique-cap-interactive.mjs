// ADR-0074 Decision 4, item 1 (B1-critique-cap) — the interactive critique
// round count and its cap writer, in every persona the units reach:
//
//   - the level (lib/continuation-level.mjs): any named autopilot run, a
//     runtime that does not resolve, a run that fails or prints no level all
//     read off; a report's own off keeps its reason; local and land read as
//     given
//   - the count (lib/continuation-records.mjs, state.mjs commitEnsemble):
//     a critique-phase review attempt closed with passed, concerns or conflict
//     counts once, with continuation on, never under an autopilot run, never
//     for another phase or outcome; a replay, a pruned row or a concurrent
//     settle counts nothing more; a full record counts nothing until a grant;
//     an unreadable record is kept
//   - the disposition (state.mjs disposeInteractiveCap): below the cap and
//     with continuation off it writes nothing; a CRITICAL or a protected
//     finding sets critique-cap (dispatch_target off included); an open MAJOR
//     is refused with nothing written; deferred MAJORs are recorded where
//     Phase 7 reads the known limits; a conflict keeps its route; an
//     unreadable count stops it
//   - the gate's clear: a grant raises the interactive limit, a clear that
//     starts another round at the cap without one is refused, and an
//     autopilot limit that has not reached its cap is never lowered

for (const name of Object.keys(process.env)) if (name.startsWith('AGENTIC_')) delete process.env[name];

import { describe, it } from 'node:test';
import { deepStrictEqual, ok, rejects, strictEqual, throws } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { personaInfo, personasFor } from './_personas.mjs';
import { tmpDir } from '../_tmp.mjs';

const T0 = '2026-12-08T10:00:00Z';
const TREE = 'a'.repeat(40);
const AUTO = { AGENTIC_AUTOPILOT: 'autopilot-20261208T000000Z-0a0a0a' };
const LOCAL = async () => ({ level: 'local', reason: null, detail: null });
const OFF = async () => ({ level: 'off', reason: 'not-yet-enabled', detail: null });
const KEY = 'critique_rounds_interactive';

// ---------------------------------------------------------------------------
// The level (pure, through its seams)

for (const persona of personasFor('scripts/lib/continuation-level.mjs')) {
  const L = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/continuation-level.mjs')).href);
  const S = await import(pathToFileURL(personaInfo(persona).path('scripts/state.mjs')).href);
  const root = async () => '/runtime';
  const ran = (report, extra = {}) => async () => ({ status: 0, stdout: typeof report === 'string' ? report : JSON.stringify(report), stderr: '', error: null, ...extra });

  describe(`${persona}: the interactive_continue level (lib/continuation-level.mjs)`, () => {
    it('reads local and land as the runtime reports them, against the checkout it is given, at the capability floor', async () => {
      let asked = null;
      const discover = async (args) => { asked = args; return '/runtime'; };
      let ranWith = null;
      const run = async (args) => { ranWith = args; return { status: 0, stdout: JSON.stringify({ ok: true, level: 'land', reason: 'user' }), stderr: '', error: null }; };
      deepStrictEqual(await L.resolveContinuationLevel({ autopilot: false, repoRoot: '/repo', env: {}, discover, run }), { level: 'land', reason: 'user', detail: null, stepBudget: null });
      deepStrictEqual(ranWith, { root: '/runtime', repoRoot: '/repo', env: {} });
      deepStrictEqual(asked, { env: {} });
      strictEqual((await L.resolveContinuationLevel({ autopilot: false, repoRoot: '/repo', env: {}, discover: root, run: ran({ ok: true, level: 'local' }) })).level, 'local');
      // The budget's default the runtime declares (B2), a whole number from 1 to 64, or none.
      for (const [step_budget, want] of [[20, 20], [1, 1], [64, 64], [0, null], [65, null], ['20', null], [2.5, null]]) {
        strictEqual((await L.resolveContinuationLevel({ autopilot: false, repoRoot: '/repo', env: {}, discover: root, run: ran({ ok: true, level: 'local', step_budget }) })).stepBudget, want, String(step_budget));
      }
      strictEqual(L.CONTINUATION_RUNTIME_FLOOR, '0.106.0');
      strictEqual(L.CONTINUATION_CAPABILITY, 'interactive-continue.mjs');
    });

    it('reads off under any named autopilot run, with no runtime, on a failed or unreadable run, or a failed report; a report\'s own off keeps its reason; it never throws', async () => {
      const never = async () => { throw new Error('not asked'); };
      deepStrictEqual(await L.resolveContinuationLevel({ repoRoot: '/repo', autopilot: S.autopilotNamed(AUTO), env: AUTO, discover: never, run: never }), { level: 'off', reason: 'autopilot-run', detail: null, stepBudget: null });
      // A caller that does not say reads off, and only state.mjs reads the variable.
      strictEqual((await L.resolveContinuationLevel({ repoRoot: '/repo', env: {}, discover: never, run: never })).reason, 'autopilot-unknown');
      deepStrictEqual([S.autopilotNamed({ AGENTIC_AUTOPILOT: 'x' }), S.autopilotNamed({ AGENTIC_AUTOPILOT: '' }), S.autopilotNamed({})], [true, false, false]);
      strictEqual((await L.resolveContinuationLevel({ autopilot: false, repoRoot: '/repo', env: {}, discover: async () => null, run: never })).reason, 'runtime-unresolved');
      strictEqual((await L.resolveContinuationLevel({ autopilot: false, repoRoot: '/repo', env: {}, discover: root, run: ran('', { status: 1, stderr: 'boom' }) })).reason, 'level-failed');
      strictEqual((await L.resolveContinuationLevel({ autopilot: false, repoRoot: '/repo', env: {}, discover: root, run: ran('', { error: new Error('ETIMEDOUT') }) })).reason, 'level-failed');
      strictEqual((await L.resolveContinuationLevel({ autopilot: false, repoRoot: '/repo', env: {}, discover: root, run: ran('not json') })).reason, 'level-unreadable');
      strictEqual((await L.resolveContinuationLevel({ autopilot: false, repoRoot: '/repo', env: {}, discover: root, run: ran({ level: 'full' }) })).reason, 'level-unreadable');
      for (const ok of [false, undefined, 'true']) {
        deepStrictEqual(await L.resolveContinuationLevel({ autopilot: false, repoRoot: '/repo', env: {}, discover: root, run: ran({ ok, level: 'local' }) }), { level: 'off', reason: 'level-unreadable', detail: 'the level report does not say it succeeded', stepBudget: null });
      }
      deepStrictEqual(await L.resolveContinuationLevel({ autopilot: false, repoRoot: '/repo', env: {}, discover: root, run: ran({ ok: true, level: 'off', reason: 'not-yet-enabled', step_budget: 20 }) }), { level: 'off', reason: 'not-yet-enabled', detail: null, stepBudget: null });
      strictEqual((await L.resolveContinuationLevel({ autopilot: false, repoRoot: '/repo', env: {}, discover: async () => { throw new Error('x'); }, run: never })).reason, 'level-failed');
      strictEqual((await L.resolveContinuationLevel({ autopilot: false, repoRoot: '', env: {}, discover: never, run: never })).reason, 'no-checkout');
      deepStrictEqual(['off', 'local', 'land'].map(L.continuationOn), [false, true, true]);
    });
  });
}

// ---------------------------------------------------------------------------
// The count and the cap state (pure)

for (const persona of personasFor('scripts/lib/continuation-records.mjs')) {
  const C = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/continuation-records.mjs')).href);

  describe(`${persona}: the interactive critique count (countInteractiveRound, interactiveCapState, grantInteractiveRounds)`, () => {
    it('counts each attempt once from the first round, stops counting at the limit until a grant raises it, and keeps a record it cannot read', () => {
      let out = C.countInteractiveRound(undefined, { attempt: 'review-1', at: T0 });
      strictEqual(out.state, 'counted');
      deepStrictEqual(JSON.parse(out.raw), { v: 1, since: T0, limit: 3, counted: [{ attempt: 'review-1', at: T0 }] });
      const one = out.raw;
      strictEqual(C.countInteractiveRound(one, { attempt: 'review-1', at: '2026-12-08T11:00:00Z' }).state, 'replay');
      // A clock that went back is counted at `since`, never before it.
      out = C.countInteractiveRound(one, { attempt: 'review-2', at: '2026-12-08T09:00:00Z' });
      deepStrictEqual(JSON.parse(out.raw).counted[1], { attempt: 'review-2', at: T0 });
      out = C.countInteractiveRound(out.raw, { attempt: 'review-3', at: '2026-12-08T12:00:00Z' });
      deepStrictEqual([out.state, out.rounds, out.limit], ['counted', 3, 3]);
      const full = out.raw;
      deepStrictEqual(C.interactiveCapState({ [KEY]: full }), { state: 'current', rounds: 3, limit: 3, at_cap: true, counted: ['review-1', 'review-2', 'review-3'], since: T0, diagnostic: null });
      const past = C.countInteractiveRound(full, { attempt: 'review-4', at: '2026-12-08T13:00:00Z' });
      deepStrictEqual([past.state, past.raw], ['past-cap', full]);
      const granted = C.grantInteractiveRounds(full, 2);
      strictEqual(JSON.parse(granted).limit, 5);
      strictEqual(C.countInteractiveRound(granted, { attempt: 'review-4', at: '2026-12-08T13:00:00Z' }).state, 'counted');
      // A grant never lowers the limit it holds.
      strictEqual(JSON.parse(C.grantInteractiveRounds(granted, 1)).limit, 5);
      const bad = '{"v":1,"since":"nope"}';
      deepStrictEqual(C.countInteractiveRound(bad, { attempt: 'review-5', at: T0 }).raw, bad);
      strictEqual(C.countInteractiveRound(bad, { attempt: 'review-5', at: T0 }).state, 'unreadable');
      throws(() => C.grantInteractiveRounds(bad, 1), /no readable count/);
      throws(() => C.grantInteractiveRounds(undefined, 1), /no readable count/);
      throws(() => C.countInteractiveRound(undefined, { attempt: '../x', at: T0 }), /not an attempt id/);
    });

    it('a grant reaches the ceiling and no further, and a full record of the longest attempt ids fits the size cap (C1-F4)', () => {
      let raw;
      for (let i = 0; i < 3; i++) raw = C.countInteractiveRound(raw, { attempt: `review-${i}`, at: T0 }).raw;
      strictEqual(JSON.parse(C.grantInteractiveRounds(raw, C.INTERACTIVE_CRITIQUE_LIMIT_MAX - 3)).limit, C.INTERACTIVE_CRITIQUE_LIMIT_MAX);
      throws(() => C.grantInteractiveRounds(raw, C.INTERACTIVE_CRITIQUE_LIMIT_MAX - 2), /a grant past/);
      let full = C.grantInteractiveRounds(raw, C.INTERACTIVE_CRITIQUE_LIMIT_MAX - 3);
      full = JSON.stringify({ ...JSON.parse(full), counted: [] });
      for (let i = 0; i < C.INTERACTIVE_CRITIQUE_LIMIT_MAX; i++) {
        const out = C.countInteractiveRound(full, { attempt: `${String(i).padStart(4, '0')}${'x'.repeat(156)}`, at: T0 });
        strictEqual(out.state, 'counted', `round ${i + 1}`);
        full = out.raw;
      }
      strictEqual(C.interactiveCapState({ [KEY]: full }).rounds, C.INTERACTIVE_CRITIQUE_LIMIT_MAX);
    });

    it('reads an absent count as nothing counted and an unreadable one as a stop', () => {
      deepStrictEqual(C.interactiveCapState({}), { state: 'absent', rounds: 0, limit: 3, at_cap: false, counted: [], since: null, diagnostic: null });
      const u = C.interactiveCapState({ [KEY]: '{' });
      deepStrictEqual([u.state, u.at_cap, u.rounds], ['unreadable', true, null]);
    });
  });
}

// ---------------------------------------------------------------------------
// The writers, on real workflow files

for (const persona of personasFor('scripts/state.mjs')) {
  const P = personaInfo(persona);
  const S = await import(pathToFileURL(P.path('scripts/state.mjs')).href);
  const P7 = personasFor('scripts/phase7-commit.mjs').includes(persona) ? await import(pathToFileURL(P.path('scripts/phase7-commit.mjs')).href) : null;
  const findings = (list) => Buffer.from(JSON.stringify({ findings: list }));
  const OPEN = (id, severity = 'MAJOR', extra = {}) => ({ id, severity, state: 'open', ...extra });
  const DEFERRED = (id, limit = 'a known limit') => ({ id, severity: 'MAJOR', state: 'deferred', limit });

  async function workflow(t) {
    const dir = tmpDir(t, `${persona}-cap-interactive-`);
    execFileSync('git', ['init', '-q', '-b', 'feat/x'], { cwd: dir, stdio: 'ignore' });
    const { filePath } = await S.createWorkflow({
      repoRoot: dir, verb: 'compose', host: 'claude', gitBaseline: { branch: 'feat/x', head: '0'.repeat(40), status_digest: '' }, originalRequest: 'cap-interactive',
    });
    return { wf: filePath, dir };
  }
  const front = async (wf) => S.parseWorkflowFile(await readFile(wf, 'utf8')).frontmatter;
  const count = async (wf) => (await front(wf))[KEY];
  const resume = (wf) => S.appendPhase({ workflowPath: wf, host: 'claude', verb: 'critique', phaseLabel: 'Phase 0: Resume into critique', env: {} });
  let seq = 0;
  const nextId = () => `review-20261208T000000Z-${String(++seq).padStart(6, '0')}`;
  // `at`: [registered, settled] times, for a test that places a review
  // ledger generation between them; the clock's otherwise.
  const settle = async (wf, { id = nextId(), outcome = 'concerns', level = 'local', phase = 'critique', type = 'review', env = {}, register = true, at = null } = {}) => {
    if (register) await S.recordPendingEnsemble({ workflowPath: wf, phase, ensemble_type: type, run_id: id, env: {}, ...(at ? { now: new Date(at[0]) } : {}) });
    const out = await S.commitEnsemble({
      workflowPath: wf, run_id: id, phase, ensemble_type: type, verdict: outcome === 'passed' ? 'agreed' : outcome, summary: 's',
      review: { outcome, tree: { head: TREE, index_tree: TREE, worktree_tree: TREE } }, continuationLevel: level, env,
      ...(at ? { now: new Date(at[1]), completed_at: at[1] } : {}),
    });
    return { id, out };
  };
  // Three critiques settled with continuation on: the workflow at its cap,
  // the third critique's attempt the one judged.
  async function atCap(wf) {
    let last;
    for (let i = 0; i < 3; i++) {
      await resume(wf);
      last = await settle(wf);
    }
    return last.id;
  }
  const dispose = (wf, dir, extra = {}) => S.disposeInteractiveCap({ workflowPath: wf, repoRoot: dir, host: 'claude', resolveLevel: LOCAL, env: {}, ...extra });

  describe(`${persona}: the interactive round count at settle (commitEnsemble)`, () => {
    it('counts a critique review closed with passed, concerns or conflict once, with continuation on; a replay counts nothing more', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const a = await settle(wf, { outcome: 'passed' });
      deepStrictEqual(a.out.interactiveRound, { state: 'counted', rounds: 1, limit: 3 });
      const b = await settle(wf, { outcome: 'conflict' });
      strictEqual(b.out.interactiveRound.rounds, 2);
      // The same settle again: its result row is there, nothing is counted.
      const again = await settle(wf, { id: b.id, outcome: 'conflict', register: false });
      strictEqual(again.out.interactiveRound, null);
      // The row pruned by retention (a later result, a cap of one): the
      // attempt is closed, so its settle again counts nothing.
      await S.commitEnsemble({
        workflowPath: wf, run_id: 'plan-verify-20261208T000000Z-ffffff', phase: 'compose', ensemble_type: 'plan-verify', verdict: 'agreed', summary: 's',
        completed_at: '2099-01-01T00:00:00Z', cap: 1, env: {},
      });
      ok(!(await front(wf)).ensemble_results.some((r) => r.run_id === b.id));
      const replay = await settle(wf, { id: b.id, outcome: 'conflict', register: false });
      strictEqual(replay.out.interactiveRound, null);
      deepStrictEqual(JSON.parse(await count(wf)).counted.map((r) => r.attempt), [a.id, b.id]);
    });

    it('counts nothing with continuation off, under an autopilot run, for another phase or type, or for an outcome that counts no round', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      await settle(wf, { level: 'off' });
      await settle(wf, { env: AUTO });
      await settle(wf, { phase: 'compose', type: 'plan-verify' });
      // A refine pass settles its review in its own phase (C1-F5).
      await settle(wf, { phase: 'refine', type: 'review' });
      await settle(wf, { phase: 'refine', type: 'refine-verify' });
      for (const outcome of ['failed', 'degraded', 'malformed', 'unavailable']) await settle(wf, { outcome });
      strictEqual(await count(wf), undefined);
    });

    it('two concurrent settles of one attempt count it once; a full count takes nothing more until a grant; an unreadable count is kept', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const id = nextId();
      await S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: id, env: {} });
      await Promise.all([settle(wf, { id, register: false }), settle(wf, { id, register: false })]);
      deepStrictEqual(JSON.parse(await count(wf)).counted.map((r) => r.attempt), [id]);
      await settle(wf);
      await settle(wf);
      const full = await count(wf);
      const past = await settle(wf);
      strictEqual(past.out.interactiveRound.state, 'past-cap');
      strictEqual(await count(wf), full);
      // Unreadable: kept byte for byte.
      const text = await readFile(wf, 'utf8');
      await writeFile(wf, text.replace(/^critique_rounds_interactive: .*$/m, 'critique_rounds_interactive: "{}"'));
      const kept = await settle(wf);
      strictEqual(kept.out.interactiveRound.state, 'unreadable');
      strictEqual(await count(wf), '{}');
    });
  });

  describe(`${persona}: ADR-0072 D2 at the interactive cap (disposeInteractiveCap)`, () => {
    it('writes nothing with continuation off; below the cap it records the round\'s outcome (dispatch_target) with no note; refused under an autopilot run', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const { id } = await settle(wf);
      const before = await readFile(wf, 'utf8');
      deepStrictEqual((await dispose(wf, dir, { resolveLevel: OFF, settledRunId: id })).disposition, 'off');
      // Only a run this persona and host act on refuses (critique of W1a): an
      // inherited variable a persona without dispatch_target, or Codex,
      // ignores leaves the command interactive, and the dispose decides.
      if (P.capabilities.dispatch_target) {
        await rejects(dispose(wf, dir, { env: AUTO, settledRunId: id }), /refused under an autopilot run/);
        deepStrictEqual((await dispose(wf, dir, { env: AUTO, host: 'codex', resolveLevel: OFF, settledRunId: id })).disposition, 'off');
      } else {
        deepStrictEqual((await dispose(wf, dir, { env: AUTO, resolveLevel: OFF, settledRunId: id })).disposition, 'off');
      }
      strictEqual(await readFile(wf, 'utf8'), before);
      const out = await dispose(wf, dir, { settledRunId: id, findingsBytes: findings([OPEN('F1', 'CRITICAL'), OPEN('F2', 'MAJOR', { veto: true })]) });
      deepStrictEqual([out.disposition, out.recorded], ['below-cap', P.capabilities.dispatch_target]);
      const fm = await front(wf);
      strictEqual(fm.awaiting_owner_gate, undefined);
      ok(!(await readFile(wf, 'utf8')).includes('### Critique cap'));
      if (!P.capabilities.dispatch_target) {
        strictEqual(await readFile(wf, 'utf8'), before);
        return;
      }
      const read = await S.readCritiqueOutcome({ workflowPath: wf });
      deepStrictEqual([read.current, read.outcome.round, read.outcome.open_critical], [true, 1, 1]);
      // The same call again writes nothing; another findings file is refused.
      const text = await readFile(wf, 'utf8');
      strictEqual((await dispose(wf, dir, { settledRunId: id, findingsBytes: findings([OPEN('F1', 'CRITICAL'), OPEN('F2', 'MAJOR', { veto: true })]) })).already, true);
      await rejects(dispose(wf, dir, { settledRunId: id, findingsBytes: findings([]) }), /already recorded from another findings file/);
      strictEqual(await readFile(wf, 'utf8'), text);
    });

    it('a finding flagged or a CRITICAL listed below the cap stays protected at the cap: left out, or restated plain and deferred, it is refused (dispatch_target)', async (t) => {
      if (!P.capabilities.dispatch_target) return;
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const one = await settle(wf);
      await dispose(wf, dir, { settledRunId: one.id, findingsBytes: findings([OPEN('F1', 'MAJOR', { veto: true })]) });
      await resume(wf);
      const two = await settle(wf);
      await dispose(wf, dir, { settledRunId: two.id, findingsBytes: findings([OPEN('F1', 'MAJOR', { veto: true })]) });
      await resume(wf);
      const three = await settle(wf);
      const before = await readFile(wf, 'utf8');
      await rejects(dispose(wf, dir, { settledRunId: three.id, findingsBytes: findings([]) }), /F1/);
      await rejects(dispose(wf, dir, { settledRunId: three.id, findingsBytes: findings([DEFERRED('F1')]) }), /F1/);
      // Left out beside a new CRITICAL: refused too, never a gate that names F2 alone.
      await rejects(dispose(wf, dir, { settledRunId: three.id, findingsBytes: findings([OPEN('F2', 'CRITICAL')]) }), /F1/);
      strictEqual(await readFile(wf, 'utf8'), before);
      // Still open, unflagged: protected, so the gate.
      strictEqual((await dispose(wf, dir, { settledRunId: three.id, findingsBytes: findings([OPEN('F1')]) })).disposition, 'gate');
    });

    it('sets critique-cap for a CRITICAL or a protected finding, with a note naming them, in every persona', async (t) => {
      for (const list of [[OPEN('F1', 'CRITICAL')], [OPEN('F2', 'MAJOR', { veto: true })], [OPEN('F3', 'MINOR', { recurring: true })]]) {
        const { wf, dir } = await workflow(t);
        const id = await atCap(wf);
        const out = await dispose(wf, dir, { settledRunId: id, findingsBytes: findings(list) });
        strictEqual(out.disposition, 'gate', JSON.stringify(out));
        const fm = await front(wf);
        strictEqual(fm.awaiting_owner_gate, 'critique-cap');
        const note = (await readFile(wf, 'utf8')).split('### Critique cap reached')[1] ?? '';
        ok(note.includes(list[0].id), `the gate note names ${list[0].id}`);
        // Again: the gate stands, nothing more is written.
        const text = await readFile(wf, 'utf8');
        strictEqual((await dispose(wf, dir, { settledRunId: id, findingsBytes: findings(list) })).already, true);
        strictEqual(await readFile(wf, 'utf8'), text);
        // The owner accepts the findings and clears the gate: the same call
        // again finds this attempt judged and leaves the decision standing.
        await S.clearAwaitingOwner({ workflowPath: wf, host: 'claude', gate: 'critique-cap', nextStep: { kind: 'done', confidence: 'HIGH' }, resolution: `accept ${list[0].id}`, env: {} });
        const cleared = await readFile(wf, 'utf8');
        deepStrictEqual(await dispose(wf, dir, { settledRunId: id, findingsBytes: findings(list) }).then((o) => [o.disposition, o.already, o.resolved]), ['gate', true, true]);
        strictEqual(await readFile(wf, 'utf8'), cleared);
        strictEqual((await front(wf)).awaiting_owner_gate, undefined);
        // A later attempt registered since: the call naming this one is stale, not `already`.
        await S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: nextId(), env: {} });
        await rejects(dispose(wf, dir, { settledRunId: id, findingsBytes: findings(list) }), /is not the critique attempt listed last/);
      }
    });

    it('refuses while a MAJOR is open, writing nothing; deferred, the known limits are recorded where Phase 7 reads them, once', async (t) => {
      const { wf, dir } = await workflow(t);
      const id = await atCap(wf);
      const before = await readFile(wf, 'utf8');
      await rejects(dispose(wf, dir, { settledRunId: id, findingsBytes: findings([OPEN('F1')]) }), /1 MAJOR finding\(s\) are still open[\s\S]*Nothing was written/);
      strictEqual(await readFile(wf, 'utf8'), before);
      const file = findings([DEFERRED('F1', 'the edge case stays slow'), { id: 'F2', severity: 'MINOR', state: 'open' }]);
      const out = await dispose(wf, dir, { settledRunId: id, findingsBytes: file });
      deepStrictEqual([out.disposition, out.limits], ['deferred', [{ id: 'F1', severity: 'MAJOR', limit: 'the edge case stays slow' }]]);
      strictEqual((await front(wf)).awaiting_owner_gate, undefined);
      const text = await readFile(wf, 'utf8');
      ok(text.includes('- F1 (MAJOR): the edge case stays slow'));
      // The record Phase 7 reads is dispatch_target's; with it off the note is all.
      strictEqual(out.recorded, P.capabilities.dispatch_target);
      ok(text.includes(P.capabilities.dispatch_target ? 'the commit and the pull request list' : 'this persona makes no commit'));
      // A retry of the call writes no second note, the note alone keeping it
      // where no record does (C1-F6); another findings file is refused.
      strictEqual((await dispose(wf, dir, { settledRunId: id, findingsBytes: file })).already, true);
      strictEqual(await readFile(wf, 'utf8'), text);
      await rejects(dispose(wf, dir, { settledRunId: id, findingsBytes: findings([OPEN('F9', 'CRITICAL')]) }), /from another findings file/);
      strictEqual(await readFile(wf, 'utf8'), text);
      if (!P.capabilities.dispatch_target) {
        // The line quoted elsewhere in the body (a fenced example) is no note.
        const quoted = await workflow(t);
        const qid = await atCap(quoted.wf);
        const body = await readFile(quoted.wf, 'utf8');
        await writeFile(quoted.wf, `${body}\n\n\`\`\`markdown\n### Critique cap: known limits recorded\n\nCritique attempt ${qid} disposed at the interactive cap.\n\`\`\`\n`);
        strictEqual((await dispose(quoted.wf, quoted.dir, { settledRunId: qid, findingsBytes: findings([OPEN('F1', 'CRITICAL')]) })).disposition, 'gate');
        return;
      }
      const read = await S.readCritiqueOutcome({ workflowPath: wf });
      deepStrictEqual([read.state, read.current, read.outcome.status, read.outcome.round, read.outcome.limit], ['ok', true, 'recorded', 3, 3]);
      if (P7 !== null) deepStrictEqual(P7.deferredAtCapLimits(read), [{ id: 'F1', severity: 'MAJOR', limit: 'the edge case stays slow' }]);
    });

    it('judges the attempt named while it is the latest: a review settled past the cap is judged; a stale or unsettled one, an unreadable count, or findings it cannot judge stop it', async (t) => {
      const conflict = await workflow(t);
      for (let i = 0; i < 2; i++) { await resume(conflict.wf); await settle(conflict.wf); }
      await resume(conflict.wf);
      const c = await settle(conflict.wf, { outcome: 'conflict' });
      strictEqual((await dispose(conflict.wf, conflict.dir, { settledRunId: c.id, findingsBytes: findings([OPEN('F1', 'CRITICAL')]) })).disposition, 'conflict');

      const { wf, dir } = await workflow(t);
      const third = await atCap(wf);
      const before = await readFile(wf, 'utf8');
      // No findings file and no review ledger: nothing it can judge.
      await rejects(dispose(wf, dir, { settledRunId: third }), /cannot be judged \(no-findings\)/);
      await rejects(dispose(wf, dir, { settledRunId: third, findingsBytes: Buffer.from('{') }), /not JSON/);
      await rejects(dispose(wf, dir, { findingsBytes: findings([]) }), /name the critique attempt/);
      strictEqual(await readFile(wf, 'utf8'), before);
      // A fourth review, settled past the cap (not counted): the latest, so
      // the third is stale and the fourth is judged.
      const fourth = await settle(wf);
      strictEqual(fourth.out.interactiveRound.state, 'past-cap');
      await rejects(dispose(wf, dir, { settledRunId: third, findingsBytes: findings([]) }), /is not the critique attempt listed last[\s\S]*stale/);
      // A fifth registered and not settled: the fourth is stale too.
      const fifth = nextId();
      await S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: fifth, env: {} });
      await rejects(dispose(wf, dir, { settledRunId: fifth, findingsBytes: findings([]) }), /is not closed/);
      await S.commitEnsemble({ workflowPath: wf, run_id: fifth, phase: 'critique', ensemble_type: 'review', verdict: 'concerns', summary: 's', review: { outcome: 'concerns', tree: { head: TREE, index_tree: TREE, worktree_tree: TREE } }, continuationLevel: 'local', env: {} });
      strictEqual((await dispose(wf, dir, { settledRunId: fifth, findingsBytes: findings([OPEN('F9', 'CRITICAL')]) })).disposition, 'gate');
      const later = await workflow(t);
      const id = await atCap(later.wf);
      await writeFile(later.wf, (await readFile(later.wf, 'utf8')).replace(/^critique_rounds_interactive: .*$/m, 'critique_rounds_interactive: "{}"'));
      await rejects(dispose(later.wf, later.dir, { settledRunId: id, findingsBytes: findings([]) }), /cannot be read[\s\S]*reads as a stop/);
    });

    it('an attempt that reviewed nothing records nothing below the cap and is refused at it; a local-only no-run attempt is judged by its id (C1-F1)', async (t) => {
      const below = await workflow(t);
      await resume(below.wf);
      const failed = await settle(below.wf, { outcome: 'failed' });
      const text = await readFile(below.wf, 'utf8');
      deepStrictEqual(await dispose(below.wf, below.dir, { settledRunId: failed.id, findingsBytes: findings([]) }).then((o) => [o.disposition, o.recorded, o.reason]),
        ['below-cap', false, P.capabilities.dispatch_target ? 'unreviewed' : undefined]);
      strictEqual(await readFile(below.wf, 'utf8'), text);

      const { wf, dir } = await workflow(t);
      await atCap(wf);
      const peerFailed = await settle(wf, { outcome: 'failed' });
      const before = await readFile(wf, 'utf8');
      await rejects(dispose(wf, dir, { settledRunId: peerFailed.id, findingsBytes: findings([DEFERRED('F1')]) }), /reviewed nothing a record vouches for: its peer run ended failed/);
      const skipped = 'review-norun-000001';
      await S.recordReviewAttempt({ workflowPath: wf, env: {}, attempt: { id: skipped, phase: 'critique', type: 'review', state: 'closed', outcome: 'skipped', reason: 'owner-skip', tree: null, tree_reason: 'no-launch' } });
      const unreviewed = await readFile(wf, 'utf8');
      await rejects(dispose(wf, dir, { attemptId: skipped, findingsBytes: findings([]) }), /it launched no peer run \(owner-skip\)/);
      strictEqual(await readFile(wf, 'utf8'), unreviewed);
      ok(before !== unreviewed);
      const local = 'review-norun-000002';
      await S.recordReviewAttempt({ workflowPath: wf, env: {}, attempt: { id: local, phase: 'critique', type: 'review', state: 'closed', outcome: 'skipped', reason: 'local-only', tree: null, tree_reason: 'no-launch' } });
      // Named by its run id, a no-run attempt is not found; by its id it is judged.
      await rejects(dispose(wf, dir, { settledRunId: local, findingsBytes: findings([]) }), /is not the critique attempt listed last/);
      strictEqual((await dispose(wf, dir, { attemptId: local, findingsBytes: findings([OPEN('F1', 'CRITICAL')]) })).disposition, 'gate');
    });

    it('a conflict keeps its route with its peer-conflict gate pending; another owner gate, another critique run pending or another verb refuses (C1-F9)', async (t) => {
      const { wf, dir } = await workflow(t);
      for (let i = 0; i < 2; i++) { await resume(wf); await settle(wf); }
      await resume(wf);
      const c = await settle(wf, { outcome: 'conflict' });
      await S.setAwaitingOwner({ workflowPath: wf, host: 'claude', gate: 'peer-conflict', anchor: 'ensemble-synthesis', env: {} });
      strictEqual((await dispose(wf, dir, { settledRunId: c.id, findingsBytes: findings([]) })).disposition, 'conflict');

      const other = await workflow(t);
      const id = await atCap(other.wf);
      await S.setAwaitingOwner({ workflowPath: other.wf, host: 'claude', gate: 'scope-routing', anchor: 'routing-recommendation', env: {} });
      await rejects(dispose(other.wf, other.dir, { settledRunId: id, findingsBytes: findings([]) }), /owner gate scope-routing is pending/);
      // A conflict with another owner gate pending resolves that gate first.
      const both = await workflow(t);
      for (let i = 0; i < 2; i++) { await resume(both.wf); await settle(both.wf); }
      await resume(both.wf);
      const bc = await settle(both.wf, { outcome: 'conflict' });
      await S.setAwaitingOwner({ workflowPath: both.wf, host: 'claude', gate: 'scope-routing', anchor: 'routing-recommendation', env: {} });
      await rejects(dispose(both.wf, both.dir, { settledRunId: bc.id, findingsBytes: findings([]) }), /owner gate scope-routing is pending/);

      const run = await workflow(t);
      const runId = await atCap(run.wf);
      await S.recordPendingEnsemble({ workflowPath: run.wf, phase: 'critique', ensemble_type: 'review', run_id: nextId(), env: {} });
      await rejects(dispose(run.wf, run.dir, { settledRunId: runId, findingsBytes: findings([]) }), /is not the critique attempt listed last/);
      // An earlier run still pending, the one named the latest and closed.
      const early = await workflow(t);
      for (let i = 0; i < 2; i++) { await resume(early.wf); await settle(early.wf); }
      await resume(early.wf);
      const stuck = nextId();
      await S.recordPendingEnsemble({ workflowPath: early.wf, phase: 'critique', ensemble_type: 'review', run_id: stuck, env: {} });
      const lastId = (await settle(early.wf)).id;
      await rejects(dispose(early.wf, early.dir, { settledRunId: lastId, findingsBytes: findings([]) }), /another critique run is pending/);

      const verb = await workflow(t);
      const verbId = await atCap(verb.wf);
      await S.appendPhase({ workflowPath: verb.wf, host: 'claude', verb: 'refine', phaseLabel: 'Phase 0: Resume into refine', env: {} });
      await rejects(dispose(verb.wf, verb.dir, { settledRunId: verbId, findingsBytes: findings([]) }), /only a critique judges its cap; this workflow's verb is refine/);
    });

    it('a judged attempt stays judged: a stale call with the gate standing is refused; a retry after a grant, or past an unclosed fence, writes nothing (critique round 2)', async (t) => {
      const crit = findings([OPEN('F1', 'CRITICAL')]);
      const standing = await workflow(t);
      const sid = await atCap(standing.wf);
      strictEqual((await dispose(standing.wf, standing.dir, { settledRunId: sid, findingsBytes: crit })).disposition, 'gate');
      await S.recordPendingEnsemble({ workflowPath: standing.wf, phase: 'critique', ensemble_type: 'review', run_id: nextId(), env: {} });
      await rejects(dispose(standing.wf, standing.dir, { settledRunId: sid, findingsBytes: crit }), /is not the critique attempt listed last/);

      // The CRITICAL the gated round found stays protected in the round a
      // grant opens: left out, it is refused (critique round 3).
      if (P.capabilities.dispatch_target) {
        const kept = await workflow(t);
        const kid = await atCap(kept.wf);
        strictEqual((await dispose(kept.wf, kept.dir, { settledRunId: kid, findingsBytes: findings([OPEN('C9', 'CRITICAL')]) })).disposition, 'gate');
        await S.clearAwaitingOwner({ workflowPath: kept.wf, host: 'claude', gate: 'critique-cap', nextStep: { kind: 'verb', verb: 'refine', confidence: 'HIGH' }, grantCritiqueRounds: 1, env: {} });
        await resume(kept.wf);
        const fourth = await settle(kept.wf);
        await rejects(dispose(kept.wf, kept.dir, { settledRunId: fourth.id, findingsBytes: findings([]) }), /C9/);
        strictEqual((await dispose(kept.wf, kept.dir, { settledRunId: fourth.id, findingsBytes: findings([{ id: 'C9', severity: 'CRITICAL', state: 'resolved' }]) })).disposition, 'deferred');
      }

      // A record over its size cap never blocks the gate: it is set without it.
      if (P.capabilities.dispatch_target) {
        const big = await workflow(t);
        const bid = await atCap(big.wf);
        const many = [OPEN('C1', 'CRITICAL'), ...Array.from({ length: 9 }, (_, i) => DEFERRED(`D${i}`, `${'a long known limit '.repeat(100)}${i}`))];
        const before = (await front(big.wf)).critique_outcome;
        strictEqual((await dispose(big.wf, big.dir, { settledRunId: bid, findingsBytes: findings(many) })).disposition, 'gate');
        deepStrictEqual([(await front(big.wf)).awaiting_owner_gate, (await front(big.wf)).critique_outcome], ['critique-cap', before]);
      }

      // Granted: the count is below its raised cap, the attempt still the latest.
      const granted = await workflow(t);
      const gid = await atCap(granted.wf);
      await dispose(granted.wf, granted.dir, { settledRunId: gid, findingsBytes: crit });
      await S.clearAwaitingOwner({ workflowPath: granted.wf, host: 'claude', gate: 'critique-cap', nextStep: { kind: 'verb', verb: 'refine', confidence: 'HIGH' }, grantCritiqueRounds: 1, env: {} });
      const after = await readFile(granted.wf, 'utf8');
      // Every persona finds the attempt judged, whatever the limit or the
      // level is now (F36, F38); engineer refuses another findings file.
      const retry = await dispose(granted.wf, granted.dir, { settledRunId: gid, findingsBytes: crit });
      deepStrictEqual([retry.disposition, retry.already, retry.resolved], ['gate', true, true]);
      const offAfter = await dispose(granted.wf, granted.dir, { settledRunId: gid, findingsBytes: crit, resolveLevel: OFF });
      deepStrictEqual([offAfter.disposition, offAfter.resolved], ['gate', true]);
      if (P.capabilities.dispatch_target) await rejects(dispose(granted.wf, granted.dir, { settledRunId: gid, findingsBytes: findings([]) }), /from another findings file/);
      strictEqual(await readFile(granted.wf, 'utf8'), after);

      // An earlier note left a fence open: the gate note after it is still read.
      const open = await workflow(t);
      await writeFile(open.wf, `${await readFile(open.wf, 'utf8')}\n\n\`\`\`text\nan unfinished example\n`);
      const oid = await atCap(open.wf);
      strictEqual((await dispose(open.wf, open.dir, { settledRunId: oid, findingsBytes: crit })).disposition, 'gate');
      await S.clearAwaitingOwner({ workflowPath: open.wf, host: 'claude', gate: 'critique-cap', nextStep: { kind: 'done', confidence: 'HIGH' }, resolution: 'accept F1', env: {} });
      const cleared = await readFile(open.wf, 'utf8');
      strictEqual((await dispose(open.wf, open.dir, { settledRunId: oid, findingsBytes: crit })).already, true);
      strictEqual(await readFile(open.wf, 'utf8'), cleared);
    });

    it('counts a round only while the checkout the level was read from has the workflow\'s branch, checked under the lock (refine-verify of critique round 2)', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const id = nextId();
      await S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: id, env: {} });
      execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/other'], { cwd: dir });
      const out = await S.commitEnsemble({
        workflowPath: wf, run_id: id, phase: 'critique', ensemble_type: 'review', verdict: 'concerns', summary: 's',
        review: { outcome: 'concerns', tree: { head: TREE, index_tree: TREE, worktree_tree: TREE } }, continuationLevel: 'local', continuationCheckout: dir, env: {},
      });
      strictEqual(out.interactiveRound, null);
      strictEqual(await count(wf), undefined);
      execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/feat/x'], { cwd: dir });
      await resume(wf);
      const back = nextId();
      await S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: back, env: {} });
      const counted = await S.commitEnsemble({
        workflowPath: wf, run_id: back, phase: 'critique', ensemble_type: 'review', verdict: 'concerns', summary: 's',
        review: { outcome: 'concerns', tree: { head: TREE, index_tree: TREE, worktree_tree: TREE } }, continuationLevel: 'local', continuationCheckout: dir, env: {},
      });
      strictEqual(counted.interactiveRound?.state, 'counted');
    });

    it('names the checkout through a link: the same files, judged (critique round 2)', async (t) => {
      const { wf, dir } = await workflow(t);
      const id = await atCap(wf);
      const links = tmpDir(t, `${persona}-cap-interactive-link-`);
      const link = join(links, 'checkout');
      symlinkSync(dir, link);
      strictEqual((await dispose(wf, link, { settledRunId: id, findingsBytes: findings([OPEN('F1', 'CRITICAL')]) })).disposition, 'gate');
      // The workflow named through a link: the lock and the write take the real file.
      const second = await workflow(t);
      const sid = await atCap(second.wf);
      const wfLink = join(links, 'workflow.md');
      symlinkSync(second.wf, wfLink);
      strictEqual((await dispose(wfLink, second.dir, { settledRunId: sid, findingsBytes: findings([OPEN('F1', 'CRITICAL')]) })).disposition, 'gate');
      strictEqual((await front(second.wf)).awaiting_owner_gate, 'critique-cap');
    });

    it('a link in another checkout\'s workflow home to this workflow makes that checkout hold nothing (critique round 3)', async (t) => {
      const { wf, dir } = await workflow(t);
      const id = await atCap(wf);
      const other = await workflow(t);
      const home = dirname(other.wf);
      symlinkSync(wf, join(home, basename(wf)));
      const before = await readFile(wf, 'utf8');
      await rejects(dispose(wf, other.dir, { settledRunId: id, findingsBytes: findings([OPEN('F1', 'CRITICAL')]) }), /is not a checkout whose workflow homes hold/);
      strictEqual(await readFile(wf, 'utf8'), before);
      strictEqual((await dispose(wf, dir, { settledRunId: id, findingsBytes: findings([OPEN('F1', 'CRITICAL')]) })).disposition, 'gate');
    });

    it('fails closed on a review ledger it cannot read, a findings file given or not, and on a checkout whose branch git cannot tell (critique round 2)', async (t) => {
      const { wf, dir } = await workflow(t);
      const id = await atCap(wf);
      const reviews = join(dirname(dirname(wf)), 'reviews');
      mkdirSync(reviews, { recursive: true });
      writeFileSync(join(reviews, `${(await front(wf)).workflow_id}.json`), '{');
      const before = await readFile(wf, 'utf8');
      await rejects(dispose(wf, dir, { settledRunId: id, findingsBytes: findings([]) }), /review ledger cannot be read/);
      await rejects(dispose(wf, dir, { settledRunId: id }), /review ledger cannot be read/);
      strictEqual(await readFile(wf, 'utf8'), before);

      // A directory that is no git checkout, holding the workflow.
      const plain = tmpDir(t, `${persona}-cap-interactive-plain-`);
      const { filePath } = await S.createWorkflow({
        repoRoot: plain, verb: 'compose', host: 'claude', gitBaseline: { branch: 'feat/x', head: '0'.repeat(40), status_digest: '' }, originalRequest: 'plain',
      });
      const plainId = await atCap(filePath);
      await rejects(dispose(filePath, plain, { settledRunId: plainId, findingsBytes: findings([]) }), /a detached HEAD or no branch git can tell, not the workflow's branch feat\/x/);
    });

    it('the level is the workflow\'s own checkout\'s: another checkout, or one on another branch, is refused before anything is written', async (t) => {
      const { wf, dir } = await workflow(t);
      const id = await atCap(wf);
      const other = await workflow(t);
      const before = await readFile(wf, 'utf8');
      let asked = 0;
      const counting = async () => { asked += 1; return { level: 'local', reason: null, detail: null }; };
      await rejects(dispose(wf, other.dir, { settledRunId: id, findingsBytes: findings([]), resolveLevel: counting }), /is not a checkout whose workflow homes hold/);
      strictEqual(asked, 0);
      execFileSync('git', ['checkout', '-q', '-b', 'feat/other'], { cwd: dir, stdio: 'ignore' });
      await rejects(dispose(wf, dir, { settledRunId: id, findingsBytes: findings([]) }), /not the workflow's branch feat\/x/);
      strictEqual(await readFile(wf, 'utf8'), before);
    });

    it('the clear of the gate: another round takes a grant, which raises the interactive limit, at most to 64; an autopilot limit below its cap is not lowered', async (t) => {
      const { wf, dir } = await workflow(t);
      const id = await atCap(wf);
      await dispose(wf, dir, { settledRunId: id, findingsBytes: findings([OPEN('F1', 'CRITICAL')]) });
      const clear = (extra) => S.clearAwaitingOwner({
        workflowPath: wf, host: 'claude', gate: 'critique-cap', nextStep: { kind: 'verb', verb: 'refine', confidence: 'HIGH' }, nextAction: 'refine', env: {}, ...extra,
      });
      await rejects(clear({}), /interactive critique cap is reached \(3 of 3 rounds\)/);
      await rejects(clear({ grantCritiqueRounds: 62 }), /a grant past 64 interactive critique rounds is refused/);
      strictEqual((await front(wf)).awaiting_owner_gate, 'critique-cap');
      await clear({ grantCritiqueRounds: 2 });
      const fm = await front(wf);
      deepStrictEqual([JSON.parse(fm[KEY]).limit, fm.awaiting_owner_gate, fm.critique_round_limit], [5, undefined, undefined]);
      ok((await readFile(wf, 'utf8')).includes('the interactive critique cap is now 5 (3 counted)'));
      // The next critique counts again.
      await resume(wf);
      strictEqual((await settle(wf)).out.interactiveRound.rounds, 4);
    });

    it('with dispatch_target off, critique-cap stands only on an interactive count at its cap; a grant there is refused', async (t) => {
      if (P.capabilities.dispatch_target) return;
      const { wf } = await workflow(t);
      await resume(wf);
      await rejects(S.setAwaitingOwner({ workflowPath: wf, host: 'claude', gate: 'critique-cap', anchor: 'critique-cap', env: {} }), /has not reached its cap/);
      await atCap(wf);
      await S.setAwaitingOwner({ workflowPath: wf, host: 'claude', gate: 'critique-cap', anchor: 'critique-cap', env: {} });
      strictEqual((await front(wf)).awaiting_owner_gate, 'critique-cap');
      const other = await workflow(t);
      await resume(other.wf);
      await S.setAwaitingOwner({ workflowPath: other.wf, host: 'claude', gate: 'peer-conflict', anchor: 'x', env: {} });
      await rejects(S.clearAwaitingOwner({
        workflowPath: other.wf, host: 'claude', gate: 'peer-conflict', nextStep: { kind: 'verb', verb: 'refine', confidence: 'HIGH' }, grantCritiqueRounds: 1, env: {},
      }), /no critique cap to grant rounds on here/);
    });

    it('critique-cap-check reports the interactive count', async (t) => {
      const { wf } = await workflow(t);
      await atCap(wf);
      deepStrictEqual((await S.critiqueCapCheck({ workflowPath: wf, host: 'claude', env: {} })).interactive, { state: 'current', rounds: 3, limit: 3, at_cap: true });
    });
  });

  describe(`${persona}: ADR-0072 D2 at the interactive cap — a document's review ledger`, () => {
    // A document workflow on its own branch; `round(list)` runs one critique
    // of it (scope opened, review registered, scope closed, review settled).
    async function docWorkflow(t) {
    const dir = tmpDir(t, `${persona}-cap-interactive-doc-`);
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
    git('init', '-q', '-b', 'feat/d');
    git('config', 'user.name', 'cap');
    git('config', 'user.email', 'cap@example.invalid');
    git('config', 'commit.gpgsign', 'false');
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'plan.md'), '# Plan\n\nDraft.\n');
    git('add', '.');
    git('commit', '-qm', 'chore: baseline', '--no-verify');
    writeFileSync(join(dir, 'docs', 'plan.md'), '# Plan\n\nA document deliverable.\n');
    const { filePath: wf } = await S.createWorkflow({
      repoRoot: dir, verb: 'compose', host: 'claude', gitBaseline: { branch: 'feat/d', head: git('rev-parse', 'HEAD'), status_digest: '' }, originalRequest: 'doc',
    });
    // Every time in order, a second apart (the binding is strict, to the second).
    let s = 0;
    const tick = () => new Date(Date.parse('2026-12-08T10:00:00Z') + 1000 * ++s).toISOString().replace(/\.\d{3}Z$/, 'Z');
    // A critique of the document: its scope opened, its review registered,
    // the scope closed with the findings, the review settled. The close takes
    // its level from the case, never from the machine's runtime and config.
    const round = async (list, { closeLevel = OFF } = {}) => {
      await resume(wf);
      const opened = await S.openCritiqueScope({ workflowPath: wf, repoRoot: dir, env: {}, host: 'claude', now: tick() });
      strictEqual(opened.recorded, true, JSON.stringify(opened));
      const registered = tick();
      const closedAt = tick();
      const settledAt = tick();
      const id = nextId();
      await S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: id, env: {}, now: new Date(registered) });
      const closed = await S.closeCritiqueScope({ workflowPath: wf, repoRoot: dir, ledgerId: opened.ledger, generation: opened.generation, input: { findings: list }, env: {}, host: 'claude', now: closedAt, resolveLevel: closeLevel });
      await settle(wf, { id, register: false, at: [registered, settledAt] });
      round.closed = closed;
      return id;
    };
      return { wf, dir, round, tick };
    }

    it('judges the generation this attempt closed: an open MAJOR is refused; a retry that reuses it binds none; with none open it records the outcome from the ledger', async (t) => {
      const { wf, dir, round, tick } = await docWorkflow(t);
      const gap = { id: 'NEW', severity: 'MAJOR', location: 'docs/plan.md:3', text: 'a gap' };
      await round([gap]);
      await round([{ id: 'G1-F1', verdict: 'unresolved', location: 'docs/plan.md:3' }]);
      const third = await round([{ id: 'G1-F1', verdict: 'unresolved', location: 'docs/plan.md:3' }]);
      const before = await readFile(wf, 'utf8');
      await rejects(dispose(wf, dir, { settledRunId: third }), /MAJOR finding\(s\) are still open/);
      await rejects(dispose(wf, dir, { settledRunId: third, findingsBytes: findings([]) }), /recorded its findings in the review ledger/);
      strictEqual(await readFile(wf, 'utf8'), before);
      // A retry in the same critique, with no scope of its own: the generation
      // is the third attempt's, so the retry's findings cannot be judged.
      const retry = nextId();
      const at = [tick(), tick()];
      await settle(wf, { id: retry, at });
      await rejects(dispose(wf, dir, { settledRunId: retry }), /cannot be judged \(no-findings\)/);

      // Granted, a next critique whose close resolves the gap.
      await S.setAwaitingOwner({ workflowPath: wf, host: 'claude', gate: 'critique-cap', anchor: 'critique-cap', env: {} });
      await S.clearAwaitingOwner({ workflowPath: wf, host: 'claude', gate: 'critique-cap', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' }, grantCritiqueRounds: 1, env: {} });
      const fifth = await round([{ id: 'G1-F1', verdict: 'resolved', location: 'docs/plan.md:3' }, { id: 'NEW', severity: 'MINOR', location: 'docs/plan.md:1', text: 'a nit' }]);
      const out = await dispose(wf, dir, { settledRunId: fifth });
      strictEqual(out.disposition, 'deferred', JSON.stringify(out));
      if (!P.capabilities.dispatch_target) return;
      const read = await S.readCritiqueOutcome({ workflowPath: wf });
      deepStrictEqual([read.current, read.outcome.source, read.outcome.round, read.outcome.limit], [true, 'ledger', 4, 4]);
    });

    // W1a — interactively, with continuation on, the close judges the
    // interactive cap with the round taken as counted (the settle after it
    // counts it): at the cap it defers each open MAJOR and protects a
    // CRITICAL, so the dispose after the settle goes on, or sets the gate.
    it('with continuation on, the close at the interactive cap defers an open MAJOR and keeps a CRITICAL open; below the cap or off it defers none (W1a)', async (t) => {
      const { wf, dir, round } = await docWorkflow(t);
      const gap = { id: 'NEW', severity: 'MAJOR', location: 'docs/plan.md:3', text: 'a gap' };
      await round([gap], { closeLevel: LOCAL });
      deepStrictEqual([round.closed.at_cap, round.closed.deferred_at_cap], [false, []]);
      await round([{ id: 'G1-F1', verdict: 'unresolved', location: 'docs/plan.md:3' }], { closeLevel: LOCAL });
      strictEqual(round.closed.at_cap, false, 'two rounds counted after it: below the cap');
      const third = await round([{ id: 'G1-F1', verdict: 'unresolved', location: 'docs/plan.md:3' }], { closeLevel: LOCAL });
      deepStrictEqual([round.closed.at_cap, round.closed.deferred_at_cap], [true, ['G1-F1']], JSON.stringify(round.closed));
      strictEqual((await dispose(wf, dir, { settledRunId: third })).disposition, 'deferred');

      // Off, the same close at the cap defers nothing: the dispose refuses.
      const off = await docWorkflow(t);
      await off.round([gap], { closeLevel: OFF });
      await off.round([{ id: 'G1-F1', verdict: 'unresolved', location: 'docs/plan.md:3' }], { closeLevel: OFF });
      const offThird = await off.round([{ id: 'G1-F1', verdict: 'unresolved', location: 'docs/plan.md:3' }], { closeLevel: OFF });
      strictEqual(off.round.closed.at_cap, false);
      await rejects(dispose(off.wf, off.dir, { settledRunId: offThird }), /MAJOR finding\(s\) are still open/);

      // A CRITICAL found at the cap is never deferred: the gate.
      const crit = await docWorkflow(t);
      await crit.round([], { closeLevel: LOCAL });
      await crit.round([], { closeLevel: LOCAL });
      const critThird = await crit.round([{ id: 'NEW', severity: 'CRITICAL', location: 'docs/plan.md:3', text: 'broken' }, gap], { closeLevel: LOCAL });
      deepStrictEqual([crit.round.closed.at_cap, crit.round.closed.deferred_at_cap.length], [true, 1], JSON.stringify(crit.round.closed));
      strictEqual((await dispose(crit.wf, crit.dir, { settledRunId: critThird })).disposition, 'gate');
    });

    it('a record read from the ledger carries the marks an earlier round\'s findings file left, as the autopilot record does (critique round 2)', async (t) => {
      if (!P.capabilities.dispatch_target) return;
      const { wf, dir, round } = await docWorkflow(t);
      await resume(wf);
      const first = await settle(wf);
      strictEqual((await dispose(wf, dir, { settledRunId: first.id, findingsBytes: findings([OPEN('F9', 'MINOR', { veto: true })]) })).recorded, true);
      await round([]);
      const third = await round([]);
      strictEqual((await dispose(wf, dir, { settledRunId: third })).disposition, 'deferred');
      const read = await S.readCritiqueOutcome({ workflowPath: wf });
      strictEqual(read.outcome.source, 'ledger');
      ok((read.outcome.protected ?? []).some((m) => m.id === 'F9'), JSON.stringify(read.outcome.protected));
    });
  });
}
