// ADR-0074 Decision 5, items 1 and 2, and Decision 2 (C2-continue-check): the
// continue check's pure decision (lib/continue-check.mjs), in process. Small.
// The gatherer and the CLI are held by test-continue-check-cli.mjs.

import { describe, it } from 'node:test';
import { deepStrictEqual, ok, strictEqual, throws } from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { personaInfo, personasFor } from './_personas.mjs';

const ON = { level: 'local', reason: null };
// The facts of a step every rule admits.
const admitted = () => ({ level: ON, step: { completed: true }, next: { state: 'fresh' }, confidence: 'HIGH', pendingRuns: 0, claim: { state: 'claimed' } });
const ctx = (over = {}) => ({ persona: 'engineer', host: 'claude', boundary: 'verb', transition: 'verb:critique', args: {}, checkout: '/w', workflowId: 'compose-20261210T000000Z-abcdef', revision: 4, digest: 'a'.repeat(64), evidence: {}, ...over });

for (const persona of personasFor('scripts/lib/continue-check.mjs')) {
  const P = personaInfo(persona);
  const C = await import(pathToFileURL(join(P.root, 'scripts/lib/continue-check.mjs')).href);
  const R = await import(pathToFileURL(join(P.root, 'scripts/lib/continuation-records.mjs')).href);

  describe(`${persona}: continue-check core (ADR-0074 Decision 5)`, () => {
    it('reads the caller\'s environment: the one given, process.env itself with no check holding it, and a copy with the saved values put back while one does (refine-verify of C3-F1)', () => {
      const saved = { holds: globalThis[C.READ_ONLY_HOLDS], value: process.env.GIT_CONFIG_PARAMETERS };
      try {
        const given = { A: '1' };
        strictEqual(C.callerEnvironment(given), given);
        globalThis[C.READ_ONLY_HOLDS] = { count: 0, prior: undefined };
        strictEqual(C.callerEnvironment(undefined), process.env, 'no hold: the platform\'s own lookup');
        strictEqual(C.callerEnvironment(process.env), process.env);
        process.env.GIT_CONFIG_PARAMETERS = "'core.fsmonitor'='false'";
        globalThis[C.READ_ONLY_HOLDS] = { count: 2, prior: { GIT_CONFIG_PARAMETERS: undefined } };
        for (const env of [undefined, process.env]) {
          const got = C.callerEnvironment(env);
          ok(got !== process.env);
          strictEqual(Object.hasOwn(got, 'GIT_CONFIG_PARAMETERS'), false);
        }
        globalThis[C.READ_ONLY_HOLDS] = { count: 1, prior: { GIT_CONFIG_PARAMETERS: "'x.y'='z'" } };
        strictEqual(C.callerEnvironment(undefined).GIT_CONFIG_PARAMETERS, "'x.y'='z'");
      } finally {
        globalThis[C.READ_ONLY_HOLDS] = saved.holds;
        if (saved.value === undefined) delete process.env.GIT_CONFIG_PARAMETERS;
        else process.env.GIT_CONFIG_PARAMETERS = saved.value;
      }
    });

    it('keeps its closed sets frozen, with every stop a reason and admitted the one continue', () => {
      for (const set of [C.DECISIONS, C.BOUNDARIES, C.PERSONA_BOUNDARIES, C.MACRO_BOUNDARIES, C.TRANSITION_KINDS, C.REASONS, C.STOP_REASONS, C.RULE_ORDER, C.CLAIM_ADMISSION]) ok(Object.isFrozen(set));
      deepStrictEqual(C.DECISIONS, ['continue', 'stop']);
      deepStrictEqual(C.TRANSITION_KINDS, ['verb', 'phase', 'verify', 'commit', 'close', 'archive', 'land', 'merge', 'done', 'none']);
      strictEqual(new Set(C.REASONS).size, C.REASONS.length);
      deepStrictEqual(C.STOP_REASONS, C.REASONS.filter((r) => r !== 'admitted'));
      for (const r of Object.values(C.CLAIM_ADMISSION)) ok(r === null || C.STOP_REASONS.includes(r), r);
    });

    it('maps every state the claim reducer answers, and executor-unknown', () => {
      // The states takeClaim returns (continuation-records.mjs), each one the
      // dry take may read; a new state fails here until it is mapped.
      const states = ['claimed', 'replay', 'takeover', 'held', 'release-first', 'budget-reached', 'chain-stopped', 'budget-undeclared', 'reconcile-first', 'unreadable', 'basis-moved'];
      deepStrictEqual(Object.keys(C.CLAIM_ADMISSION).sort(), [...states, 'executor-unknown'].sort());
      // An unreadable record reaches the reducer's own answer, not a throw.
      strictEqual(R.takeClaim('{', { revision: 1, transition: 'verb:critique', executor: {}, before: {}, now: new Date(), claimId: 'x' }).state, 'unreadable');
    });

    it('admits a step every rule passes, and stops at the first rule in order', () => {
      strictEqual(C.firstStop(admitted()), null);
      const answer = C.continueCheckAnswer(admitted(), ctx());
      deepStrictEqual([answer.decision, answer.reason, answer.next_command, C.continueCheckExit(answer)], ['continue', 'admitted', `/engineer:critique`, 0]);
      // Each later fact set alongside an earlier one: the earlier rule wins.
      const stops = [
        ['autopilot', { autopilot: true }],
        ['level-off', { level: { level: 'off', reason: 'not-yet-enabled' } }],
        ['unreadable', { unreadable: { what: 'the workflow', why: 'x' } }],
        ['owner-gate', { ownerGate: { gate: 'scope-routing', known: true } }],
        ['owner-decision', { ownerDecision: true }],
        ['synthesis-conflict', { conflict: { run_id: 'r' } }],
        ['macro-hold', { hold: { why: 'held' } }],
        ['boundary-mismatch', { mismatch: { why: 'm' } }],
        ['step-incomplete', { step: { completed: false, why: 's' } }],
        ['next-step-missing', { next: { state: 'missing', why: 'n' } }],
        ['confidence-below-high', { confidence: 'MEDIUM' }],
        ['peer-run-pending', { pendingRuns: 1 }],
        ['critical-open', { critique: { criticalOpen: true, why: 'c' } }],
        ['refine-incomplete', { refine: { incomplete: true, why: 'r' } }],
        ['critique-cap', { cap: { governs: true, atCap: true, why: 'cap' } }],
        ['plan-approval', { approval: { reason: 'plan-approval', why: 'p' } }],
        ['review-hold', { commit: { reviewHold: 'h', subjectRuleAbsent: 's', askUser: 'a' } }],
        ['review-binding-inactive', { edge: { kind: 'review-binding-inactive', why: 'v1' } }],
        ['claim-held', { claim: { state: 'held', why: 'h' } }],
        ['context-threshold', { context: { atOrOverThreshold: true, measuredAt: '2026-12-10T00:00:00Z', source: 'sensor' } }],
      ];
      for (let i = 0; i < stops.length; i++) {
        let facts = admitted();
        for (const [, f] of stops.slice(i)) facts = { ...facts, ...f };
        strictEqual(C.firstStop(facts)?.reason, stops[i][0], `rule ${i}`);
      }
      // Codex: no claim is ever verified, so the chain stops there.
      strictEqual(C.continueCheckAnswer(admitted(), ctx({ host: 'codex' })).reason, 'host-no-claim');
    });

    it('a stop names the resume command, and the advice needs the conversation for an owner judgment', () => {
      const a = C.continueCheckAnswer({ ...admitted(), ownerGate: { gate: 'scope-routing', known: true } }, ctx());
      deepStrictEqual([a.decision, a.reason, a.detail.gate, a.resume_command, C.continueCheckExit(a)], ['stop', 'owner-gate', 'scope-routing', '/engineer:resume', 2]);
      strictEqual(a.session_advice.session, 'same');
      // A context reading at the threshold stops a chain; the advice reads it too.
      const ctxStop = C.continueCheckAnswer({ ...admitted(), context: { atOrOverThreshold: true, measuredAt: '2026-12-10T00:00:00Z', source: 'sensor' } }, ctx());
      strictEqual(ctxStop.reason, 'context-threshold');
      strictEqual(ctxStop.session_advice.session, 'new');
    });

    it('the advice reads every stop: an owner judgment behind an earlier stop keeps the conversation, and names its gate', () => {
      const off = { level: { level: 'off', reason: 'not-yet-enabled' } };
      const hot = { context: { atOrOverThreshold: true, measuredAt: '2026-12-10T00:00:00Z', source: 'sensor' } };
      // The level off, alone and with the context over its threshold: no
      // judgment waits, so the reading decides.
      strictEqual(C.continueCheckAnswer({ ...admitted(), ...off, ...hot }, ctx()).session_advice.session, 'new');
      // An owner gate, a conflict or an approval behind the level off: the
      // decision is the level's, the advice the judgment's.
      for (const [facts, gate] of [
        [{ ownerGate: { gate: 'scope-routing', known: true } }, 'scope-routing'],
        [{ conflict: { run_id: 'r' } }, undefined],
        [{ approval: { reason: 'plan-approval', why: 'p' } }, undefined],
      ]) {
        const a = C.continueCheckAnswer({ ...admitted(), ...off, ...hot, ...facts }, ctx());
        deepStrictEqual([a.reason, a.session_advice.session, a.detail.gate], ['level-off', 'same', gate]);
      }
      // The end of the deliverable behind the level off is still a clean seam.
      const end = C.continueCheckAnswer({ ...admitted(), ...off, edge: { kind: 'end-of-deliverable', why: 'e' } }, ctx());
      deepStrictEqual([end.reason, end.session_advice.session], ['level-off', 'new']);
      // A stop about the workflow before them decides the advice, as it does
      // the decision: a done proposed below HIGH is no clean seam, and a step
      // not complete needs no approval its declaration names yet.
      const tentative = C.continueCheckAnswer({ ...admitted(), ...off, confidence: 'MEDIUM', edge: { kind: 'end-of-deliverable', why: 'e' } }, ctx());
      deepStrictEqual([tentative.reason, tentative.session_advice.session], ['level-off', 'either']);
      const early = C.continueCheckAnswer({ ...admitted(), ...off, ...hot, step: { completed: false, why: 's' }, approval: { reason: 'direction-approval', why: 'd' } }, ctx());
      deepStrictEqual([early.reason, early.session_advice.session], ['level-off', 'new']);
      // An owner gate already read stays the advice's beside an unreadable
      // fact (an ensemble list at its cap); a derived stop behind one does not.
      const capped = C.continueCheckAnswer({ ...admitted(), ...off, ...hot, unreadable: { what: C.ENSEMBLE_RESULTS_CAPPED, why: 'cap' }, ownerGate: { gate: 'scope-routing', known: true } }, ctx());
      deepStrictEqual([capped.reason, capped.session_advice.session, capped.detail.gate], ['level-off', 'same', 'scope-routing']);
      // Any other unreadable fact vouches for nothing behind it.
      strictEqual(C.continueCheckAnswer({ ...admitted(), ...off, ...hot, unreadable: { what: 'the workflow', why: 'terminal marker unset' }, ownerGate: { gate: 'peer-conflict', known: true } }, ctx()).session_advice.session, 'new');
      const derived = C.continueCheckAnswer({ ...admitted(), ...off, ...hot, unreadable: { what: 'x', why: 'y' }, approval: { reason: 'plan-approval', why: 'p' } }, ctx());
      strictEqual(derived.session_advice.session, 'new');
      // Phase 7's questions to the owner keep the conversation.
      for (const commit of [{ askUser: 'a' }, { subjectRuleAbsent: 's' }]) {
        strictEqual(C.continueCheckAnswer({ ...admitted(), ...off, ...hot, commit }, ctx()).session_advice.session, 'same');
      }
      // The archive's ready seam stands only where no stop about the workflow does.
      strictEqual(C.continueCheckAnswer({ ...admitted(), ...off }, ctx({ cleanSeam: 'ready-to-archive' })).session_advice.session, 'new');
      strictEqual(C.continueCheckAnswer({ ...admitted(), ...off, review: { held: true, why: 'h' } }, ctx({ cleanSeam: 'ready-to-archive' })).session_advice.session, 'either');
      // The host or the claim stopping a ready archive leaves its seam standing.
      strictEqual(C.continueCheckAnswer({ ...admitted(), ...off }, ctx({ host: 'codex', cleanSeam: 'ready-to-archive' })).session_advice.session, 'new');
      strictEqual(C.continueCheckAnswer({ ...admitted(), ...off, claim: { state: 'budget-undeclared', why: 'b' } }, ctx({ cleanSeam: 'ready-to-archive' })).session_advice.session, 'new');
      // A claim another live session holds is no seam a new session can take.
      strictEqual(C.continueCheckAnswer({ ...admitted(), ...off, claim: { state: 'held', why: 'h' } }, ctx({ cleanSeam: 'ready-to-archive' })).session_advice.session, 'either');
    });

    it('renders typed invocations in the host syntax, and none past one line', () => {
      const inv = C.invocationOf({ persona, transition: 'verb:compose', args: { profile: 'code', request: 'implement it' } });
      deepStrictEqual(inv, { command: `${persona}:compose`, args: { profile: 'code', request: 'implement it' } });
      strictEqual(C.displayCommand(inv, 'claude'), `/${persona}:compose --profile=code implement it`);
      strictEqual(C.displayCommand(inv, 'codex'), `$${persona}:compose --profile=code implement it`);
      strictEqual(C.displayCommand({ command: 'x:y', args: { request: 'a\nb' } }, 'claude'), null);
      strictEqual(C.displayCommand({ command: 'x:y', args: { request: 'a'.repeat(600) } }, 'claude'), null);
      deepStrictEqual(C.invocationOf({ persona, transition: 'done', subtask: 'C2' }), { command: 'orchestrator:done', args: { subtask: 'C2', no_commit: true } });
      strictEqual(C.invocationOf({ persona, transition: 'phase:phase-3-plan' }), null);
      strictEqual(C.resumeCommandOf({ persona, host: 'claude', macro: true, workflowId: 'w-1' }), '/orchestrator:next --workflow=w-1');
      for (const bad of ['verb', 'verb:', 'phase:X', 'nope', 'commit:x']) ok(!C.isTransition(bad), bad);
      throws(() => C.invocationOf({ persona, transition: 'nope' }), C.ContinueCheckError);
      // An unknown transition renders as none, never a command.
      strictEqual(C.continueCheckAnswer(admitted(), ctx({ transition: 'bogus' })).transition, 'none');
    });
  });
}
