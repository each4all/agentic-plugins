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

    it('advises the step\'s own command where no stop about the workflow stands, and the resume where one does (W1a)', () => {
      const off = { level: { level: 'off', reason: 'not-yet-enabled' } };
      const c = ctx({ persona, transition: 'verb:frame', args: { request: 'sample' } });
      const a = C.continueCheckAnswer({ ...admitted(), ...off }, c);
      deepStrictEqual([a.decision, a.reason, a.next_command, a.session_advice.command, a.resume_command], ['stop', 'level-off', `/${persona}:frame sample`, `/${persona}:frame sample`, `/${persona}:resume`]);
      // The same with the level on but the budget spent: the owner types it.
      strictEqual(C.continueCheckAnswer({ ...admitted(), claim: { state: 'budget-reached', why: 'b' } }, c).session_advice.command, `/${persona}:frame sample`);
      // A stop about the workflow resumes it, the level off or not.
      strictEqual(C.continueCheckAnswer({ ...admitted(), ...off, confidence: 'MEDIUM' }, c).session_advice.command, `/${persona}:resume`);
      // An invocation that does not fit one line falls back to the resume.
      strictEqual(C.continueCheckAnswer({ ...admitted(), ...off }, ctx({ persona, transition: 'verb:frame', args: { request: 'a'.repeat(600) } })).session_advice.command, `/${persona}:resume`);
      // The session's hints reach the advice: a background task keeps it here.
      const bg = C.continueCheckAnswer({ ...admitted(), ...off }, { ...c, adviceHints: { backgroundTask: 'peer run r-1' } });
      deepStrictEqual([bg.session_advice.session, bg.session_advice.new_session.startsWith('none: ')], ['same', true]);
    });

    it('takes the orchestrator\'s advice keys and refuses every other (W1a)', () => {
      deepStrictEqual(C.ADVICE_HINT_KEYS, ['backgroundTask', 'needsConversation', 'checkout']);
      deepStrictEqual(C.checkAdviceHints({ backgroundTask: 'run r', checkout: '/w2', needsConversation: null }), { backgroundTask: 'run r', checkout: '/w2' });
      for (const bad of [null, [], { command: '/x' }, { chainContinues: true }, { checkout: 'rel' }, { needsConversation: 'a\nb' }, { backgroundTask: '' }]) {
        throws(() => C.checkAdviceHints(bad), /advice file/, JSON.stringify(bad));
      }
    });

    describe('the step an answer leads to (W1a)', () => {
      const go = (transition, args = {}, over = {}) => C.continueCheckAnswer(admitted(), ctx({ persona, transition, args, ...over }));
      it('dispatches a verb from its typed invocation, with its arguments as data, never the resume command', () => {
        const a = go('verb:frame', { request: 'sample' });
        const plan = C.continueStepPlan(a, { persona });
        deepStrictEqual(plan, { kind: 'dispatch', transition: 'verb:frame', boundary: 'verb', reason: 'admitted', claim: { transition: 'verb:frame', expect_revision: 4, expect_digest: 'a'.repeat(64) }, persona, verb: 'frame', args: { request: 'sample' }, command: `/${persona}:frame sample` });
        deepStrictEqual(C.continueStepLines(plan, { answer: a }).at(-1), `continue: verb:frame — /${persona}:frame sample`);
      });
      it('stops before any dispatch on an invocation it cannot run', () => {
        // Over the display bound: the check renders no command.
        const long = C.continueStepPlan(go('verb:frame', { request: 'a'.repeat(600) }), { persona });
        deepStrictEqual([long.kind, long.reason], ['stop', 'invocation-unrepresentable']);
        // Another persona's invocation.
        const other = C.continueStepPlan({ ...go('verb:frame'), invocation: { command: 'x:frame', args: {} } }, { persona });
        deepStrictEqual([other.kind, other.reason], ['stop', 'invocation-unrepresentable']);
        // An argument no verb takes.
        const odd = C.continueStepPlan({ ...go('verb:frame'), invocation: { command: `${persona}:frame`, args: { rm: 'x' } } }, { persona });
        deepStrictEqual([odd.kind, odd.reason], ['stop', 'invocation-unrepresentable']);
        // A transition no verb boundary continues.
        const phase = C.continueStepPlan(go('phase:phase-3-plan'), { persona });
        deepStrictEqual([phase.kind, phase.reason], ['stop', 'transition-unsupported']);
        strictEqual(C.continueStepPlan(go('commit'), { persona }).reason, 'transition-unsupported');
      });
      it('enters a lifecycle phase in the same turn, from a start boundary only, and never the commit', () => {
        for (const boundary of ['start-phase', 'plan-approval']) {
          const a = go('phase:phase-3-plan', {}, { boundary });
          const plan = C.continueStepPlan(a, { persona });
          deepStrictEqual([plan.kind, plan.persona, plan.phase, plan.claim.transition], ['phase', persona, 'phase-3-plan', 'phase:phase-3-plan']);
          strictEqual(C.continueStepLines(plan, { answer: a }).at(-1), "continue: phase:phase-3-plan — the lifecycle's phase-3-plan, entered in this turn");
          // A phase has no command: an answer naming one is not run.
          strictEqual(C.continueStepPlan({ ...a, invocation: { command: `${persona}:compose`, args: {} } }, { persona }).reason, 'invocation-unrepresentable');
        }
        // ADR-0074 Decision 7, item 3: the commit keeps its confirmation.
        strictEqual(C.continueStepPlan(go('commit', {}, { boundary: 'start-phase' }), { persona }).kind, 'stop');
      });
      it('plans the close, the archive and the macro\'s done', () => {
        deepStrictEqual([C.continueStepPlan(go('close'), { persona }).kind, C.continueStepPlan(go('close'), { persona }).command], ['close', `/${persona}:commit`]);
        strictEqual(C.continueStepPlan(go('archive'), { persona }).kind, 'archive');
        const CR = '/tmp/agentic-text.Ab12/close-result.json';
        const done = C.continueStepPlan(go('done', {}, { subtask: 'W1a', closeResult: CR, boundary: 'close-done' }), { persona });
        deepStrictEqual([done.kind, done.subtask, done.command], ['done-parent', 'W1a', `/orchestrator:done W1a --no-commit --close-result=${CR} --expect-revision=4 --expect-digest=${'a'.repeat(64)}`]);
        // The macro's basis rides in the command and nothing else checks it: a
        // done without the close result, or without the basis, is the owner's
        // (critique of W1a).
        strictEqual(C.continueStepPlan(go('done', {}, { subtask: 'W1a', boundary: 'close-done' }), { persona }).reason, 'invocation-unrepresentable');
        const bare = go('done', {}, { subtask: 'W1a', closeResult: CR, boundary: 'close-done' });
        const { expect_revision: _r, expect_digest: _d, ...noBasis } = bare.invocation.args;
        strictEqual(C.continueStepPlan({ ...bare, invocation: { ...bare.invocation, args: noBasis } }, { persona }).reason, 'invocation-unrepresentable');
        strictEqual(C.continueStepPlan(go('done', {}, { boundary: 'close-done' }), { persona }).reason, 'invocation-unrepresentable');
        // The command line the owner's host parses: a subtask id outside the
        // orchestrator's grammar, or a close result's path with a blank, would
        // parse as other arguments (peer round W1a #1).
        strictEqual(C.continueStepPlan(go('done', {}, { subtask: 'A --no-commit -- reason', boundary: 'close-done' }), { persona }).reason, 'invocation-unrepresentable');
        strictEqual(C.continueStepPlan(go('done', {}, { subtask: 'W1a', closeResult: '/tmp/a b/close-result.json', boundary: 'close-done' }), { persona }).reason, 'invocation-unrepresentable');
        strictEqual(C.continueStepPlan(go('done', {}, { subtask: 'W1a', closeResult: '/tmp/agentic-text.Ab12/close-result.json', boundary: 'close-done' }), { persona }).kind, 'done-parent');
      });
      it('runs only the command its validated invocation renders, and no free text that reads as a flag (critique of W1a)', () => {
        const a = go('verb:frame', { request: 'sample' });
        deepStrictEqual(C.continueStepPlan({ ...a, next_command: `/${persona}:frame other` }, { persona }).reason, 'invocation-unrepresentable');
        for (const request of ['--size=minor Choose X or Y', 'choose -x']) {
          deepStrictEqual(C.continueStepPlan(go('verb:frame', { request }), { persona }).reason, 'invocation-unrepresentable', request);
        }
        strictEqual(C.continueStepPlan(go('verb:frame', { request: 'a well-formed x-y request' }), { persona }).kind, 'dispatch');
        const CR = '/tmp/agentic-text.Ab12/close-result.json';
        const done = go('done', {}, { subtask: 'W1a', closeResult: CR, parentWorkflow: 'macro-plan-20261220T000000Z-abcdef', boundary: 'close-done' });
        const plan = C.continueStepPlan(done, { persona });
        deepStrictEqual([plan.kind, plan.command.includes(' --workflow=macro-plan-20261220T000000Z-abcdef ')], ['done-parent', true]);
        strictEqual(C.continueStepPlan({ ...done, next_command: '/orchestrator:done S2 --no-commit other' }, { persona }).reason, 'invocation-unrepresentable');
      });
      it('refuses an answer of another shape, never planning a stop from it', () => {
        const a = go('verb:frame');
        for (const bad of [null, { ...a, v: 2 }, { ...a, decision: 'maybe' }, { ...a, reason: 'admitted', decision: 'stop' }, { ...a, transition: 'nope' }, { ...a, boundary: 'x' }, { ...a, revision: null }, { ...a, digest: 'abc' }]) {
          throws(() => C.continueStepPlan(bad, { persona }), C.ContinueCheckError, JSON.stringify(bad)?.slice(0, 60));
        }
      });
      it('at a stop prints the proposal\'s own session lines, and the stop only where the continuation is on', () => {
        const off = C.continueCheckAnswer({ ...admitted(), level: { level: 'off', reason: 'not-yet-enabled' } }, ctx({ persona, transition: 'verb:frame' }));
        const plan = C.continueStepPlan(off, { persona });
        deepStrictEqual([plan.kind, plan.reason], ['stop', 'level-off']);
        const given = ['- session:  either — x', '            new session: y'];
        deepStrictEqual(C.continueStepLines(plan, { answer: off, adviceLines: given }), given, 'byte for byte, nothing added');
        const on = C.continueCheckAnswer({ ...admitted(), confidence: 'MEDIUM' }, ctx({ persona, transition: 'verb:frame' }));
        const lines = C.continueStepLines(C.continueStepPlan(on, { persona }), { answer: on, adviceLines: given });
        deepStrictEqual(lines.slice(0, 2), given);
        ok(lines[2].startsWith('stop: confidence-below-high — '), lines[2]);
      });
    });
  });
}
