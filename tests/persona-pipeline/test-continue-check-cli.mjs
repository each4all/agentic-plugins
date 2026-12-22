// ADR-0074 Decision 5, items 1 and 2, and Decision 2 (C2-continue-check): the
// continue check as the state CLI gathers it, through the function the CLI
// calls (continueCheck), on real workflows in a temporary git checkout, with
// the level, the context reading and the executor as seams. Medium: git. The
// decision's rules are held in process by test-continue-check-core.mjs; one
// CLI call covers the dispatcher's flags, output and exit codes.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, notStrictEqual, ok, rejects, strictEqual } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { personaInfo, personasFor } from './_personas.mjs';

const NOW = new Date('2026-12-10T05:00:00Z');
const fp = { kind: 'linux_proc_starttime', starttime: '100', command: 'claude', clock: null };
const ME = { host: 'claude', session: 'sess-me', pid: 4242, fingerprint: fp };
const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_')));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...noEnv(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
const ON = async () => ({ level: 'local', reason: null, detail: null, stepBudget: 3 });
const NO_READING = async () => ({ measured: null, sensor: { state: 'unavailable', reason: 'window-undeclared' } });
const seams = { executorOf: async () => ({ ok: true, executor: ME }), livenessOf: async () => 'live' };
const detail = (args = {}, rationale = null) => ({ args, rationale });

for (const persona of personasFor('scripts/lib/continue-check.mjs')) {
  const P = personaInfo(persona);
  const S = await import(pathToFileURL(join(P.root, 'scripts/state.mjs')).href);
  const engineer = P.capabilities.commit_surface === true;

  describe(`${persona}: continue-check (ADR-0074 Decision 5)`, () => {
    async function checkout(t, { workflowType = 'verb-chain' } = {}) {
      const repoRoot = tmpDir(t, `${persona}-cc-`);
      git(repoRoot, 'init', '-q', '-b', 'work');
      writeFileSync(join(repoRoot, 'a.txt'), 'a\n');
      git(repoRoot, 'add', 'a.txt');
      git(repoRoot, 'commit', '-q', '-m', 'base');
      const head = git(repoRoot, 'rev-parse', 'HEAD');
      await S.createWorkflow({ repoRoot, verb: 'investigate', host: 'claude', persona, workflowType, gitBaseline: { branch: 'work', head, status_digest: '' }, originalRequest: 'check', env: noEnv() });
      const [workflowPath] = await S.listWorkflowFiles(repoRoot);
      return { repoRoot, workflowPath };
    }
    const finished = async (c, nextStep = { kind: 'verb', verb: 'frame', confidence: 'HIGH' }, d = detail()) => {
      await S.finishVerb({ workflowPath: c.workflowPath, host: 'claude', nextAction: 'Go on', nextStep, nextStepDetail: d ?? undefined, env: noEnv() });
      return c;
    };
    const check = (c, boundary, over = {}) => S.continueCheck({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, boundary, env: noEnv(), now: NOW, resolveLevel: ON, readContext: NO_READING, ...over, seams: { ...seams, ...(over.seams ?? {}) } });

    it('continues past a verb whose last write recorded a fresh HIGH next step, reading and writing nothing else', async (t) => {
      const c = await finished(await checkout(t));
      const bytes = readFileSync(c.workflowPath, 'utf8');
      const index = statSync(join(c.repoRoot, '.git', 'index')).mtimeMs;
      const a = await check(c, 'verb');
      deepStrictEqual([a.decision, a.reason, a.transition, a.next_command], ['continue', 'admitted', 'verb:frame', `/${persona}:frame`]);
      const { frontmatter, body } = S.parseWorkflowFile(bytes);
      deepStrictEqual([a.revision, a.digest], [frontmatter.revision, S.publicationDigest(frontmatter, body)], 'the basis a claim takes');
      strictEqual(a.session_advice.command, `/${persona}:frame`);
      strictEqual(readFileSync(c.workflowPath, 'utf8'), bytes);
      strictEqual(statSync(join(c.repoRoot, '.git', 'index')).mtimeMs, index, 'no index refresh');
    });

    it('reads the level through the runtime\'s own level command from the caller\'s environment, not the read-only one the check sets (C3-F1)', async (t) => {
      const c = await finished(await checkout(t));
      const home = tmpDir(t, `${persona}-cc-home-`);
      mkdirSync(join(home, '.agentic-plugins'));
      writeFileSync(join(home, '.agentic-plugins', 'config.toml'), 'interactive_continue = "local"\n');
      const L = await import(pathToFileURL(join(P.root, 'scripts/lib/continuation-level.mjs')).href);
      const RUNTIME = join(dirname(dirname(P.root)), 'plugins', 'runtime');
      const real = (o) => L.resolveContinuationLevel({ ...o, discover: async () => RUNTIME });
      const index = statSync(join(c.repoRoot, '.git', 'index')).mtimeMs;
      const a = await check(c, 'verb', { env: { ...noEnv(), HOME: home }, resolveLevel: real });
      deepStrictEqual([a.decision, a.reason], ['continue', 'admitted'], JSON.stringify(a.evidence?.level ?? a));
      strictEqual(statSync(join(c.repoRoot, '.git', 'index')).mtimeMs, index, 'no index refresh');
      // A caller that hands in the live process.env, which the check changes
      // while it runs, still has its own environment read.
      const savedHome = process.env.HOME;
      process.env.HOME = home;
      try {
        const live = await check(c, 'verb', { env: process.env, resolveLevel: real });
        strictEqual(live.reason, 'admitted', JSON.stringify(live.evidence?.level ?? live));
      } finally {
        process.env.HOME = savedHome;
      }
      // A git configuration the caller set is the caller's override: off.
      const set = await check(c, 'verb', { env: { ...noEnv(), HOME: home, GIT_CONFIG_PARAMETERS: "'core.fsmonitor'='false'" }, resolveLevel: real });
      deepStrictEqual([set.decision, set.reason], ['stop', 'level-off']);
    });

    it('under an autopilot run stops before anything is read: the checkout, the level, the sensor', async (t) => {
      const fail = async () => { throw new Error('read under autopilot'); };
      const a = await S.continueCheck({ workflowPath: '/nonexistent/w.md', repoRoot: '/nonexistent', boundary: 'verb', env: { ...noEnv(), AGENTIC_AUTOPILOT: 'run-1' }, resolveLevel: fail, readContext: fail });
      deepStrictEqual([a.decision, a.reason, a.revision], ['stop', 'autopilot', null]);
    });

    it('stops at a verb that has not made its last write, at a MEDIUM next step, and with no arguments recorded', async (t) => {
      const c = await checkout(t);
      await S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', event: 'updated', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' }, env: noEnv() });
      strictEqual((await check(c, 'verb')).reason, 'step-incomplete');
      // A fresh HIGH next step with its arguments recorded and no last write:
      // the marker alone holds it (C3-F4).
      const unmarked = await checkout(t);
      await S.appendPhase({ workflowPath: unmarked.workflowPath, host: 'claude', event: 'updated', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' }, recordDetail: true, nextStepDetail: detail(), env: noEnv() });
      strictEqual((await check(unmarked, 'verb')).reason, 'step-incomplete');
      const m = await finished(await checkout(t), { kind: 'verb', verb: 'critique', confidence: 'MEDIUM' });
      strictEqual((await check(m, 'verb')).reason, 'confidence-below-high');
      const none = await finished(await checkout(t), { kind: 'verb', verb: 'critique', confidence: 'HIGH' }, null);
      strictEqual((await check(none, 'verb')).reason, 'argument-missing');
    });

    it('stops on Codex (no claim), at a measured context threshold, and on an owner gate', async (t) => {
      const c = await finished(await checkout(t));
      const codex = await check(c, 'verb', { host: 'codex', readContext: undefined });
      deepStrictEqual([codex.reason, codex.detail.sensor.state, codex.next_command], ['host-no-claim', 'host-unsupported', `$${persona}:frame`]);
      const measured = { atOrOverThreshold: true, measuredAt: '2026-12-10T04:59:00Z', source: 'transcript' };
      const full = await check(c, 'verb', { readContext: async () => ({ measured, sensor: { state: 'measured' } }) });
      deepStrictEqual([full.reason, full.session_advice.session], ['context-threshold', 'new']);
      const g = await checkout(t);
      await S.finishVerb({ workflowPath: g.workflowPath, host: 'claude', nextAction: 'Owner: route', nextStep: { kind: 'owner-decision', confidence: 'HIGH' }, ownerGate: { gate: 'scope-routing', anchor: 'routing-recommendation' }, env: noEnv() });
      const gate = await check(g, 'verb');
      deepStrictEqual([gate.reason, gate.detail.gate, gate.session_advice.session], ['owner-gate', 'scope-routing', 'same']);
    });

    it('reads a workflow it cannot parse as unreadable, and one outside the checkout too', async (t) => {
      const c = await finished(await checkout(t));
      const other = await checkout(t);
      strictEqual((await check({ ...c, repoRoot: other.repoRoot }, 'verb')).reason, 'unreadable');
      writeFileSync(c.workflowPath, '---\nnot: [valid\n---\n');
      strictEqual((await check(c, 'verb')).reason, 'unreadable');
    });

    it('at the commit boundary: the Phase 7 facts for the commit surface, the owner\'s publish otherwise', async (t) => {
      const c = await finished(await checkout(t), { kind: 'commit', confidence: 'HIGH' }, null);
      const a = await check(c, 'commit');
      if (engineer) {
        // Nothing to stage: every Phase 7 fact passes, and the review binding
        // (V1) stops the commit.
        strictEqual(a.reason, 'review-binding-inactive');
        // A recorded change in a checkout with no package map: the subject is the owner's.
        const r = await checkout(t);
        writeFileSync(join(r.repoRoot, 'a.txt'), 'changed\n');
        await S.recordComposedFile({ workflowPath: r.workflowPath, path: 'a.txt', op: 'edit', env: noEnv() });
        await finished(r, { kind: 'commit', confidence: 'HIGH' }, null);
        strictEqual((await check(r, 'commit')).reason, 'subject-rule-absent');
        // With a package map: a change the workflow never recorded asks the owner.
        writeFileSync(join(r.repoRoot, 'release-please-config.json'), JSON.stringify({ packages: { pkg: {} } }));
        git(r.repoRoot, 'add', 'release-please-config.json');
        git(r.repoRoot, 'commit', '-q', '-m', 'map');
        writeFileSync(join(r.repoRoot, 'b.txt'), 'new\n');
        strictEqual((await check(r, 'commit')).reason, 'staging-ask-user');
        const v1 = await check(c, 'commit', { seams: { commitFacts: async () => ({}) } });
        deepStrictEqual([v1.reason, v1.transition], ['review-binding-inactive', 'commit']);
      } else {
        strictEqual(a.reason, 'owner-publish');
      }
      strictEqual((await check(c, 'close')).reason, 'boundary-mismatch');
    });

    it('a close-done boundary with no close result stops, naming it lost', async (t) => {
      const c = await finished(await checkout(t));
      const a = await check({ ...c, workflowPath: null }, 'close-done');
      deepStrictEqual([a.reason, a.transition], ['close-result-missing', 'done']);
    });

    it('between lifecycle phases goes on only from the record the phase\'s last write left (W1b)', async (t) => {
      const lifecycle = P.declaration.lifecycle;
      const first = lifecycle.phases[0];
      const c = await checkout(t, { workflowType: 'start' });
      const read = () => S.parseWorkflowFile(readFileSync(c.workflowPath, 'utf8'));
      const append = (o) => S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', event: 'updated', env: noEnv(), now: NOW, ...o });
      const settle = async (id, verdict) => {
        await S.recordPendingEnsemble({ workflowPath: c.workflowPath, phase: first.verb, ensemble_type: 'brainstorm', run_id: id, env: noEnv() });
        await S.commitEnsemble({ workflowPath: c.workflowPath, run_id: id, phase: first.verb, ensemble_type: 'brainstorm', verdict, summary: 'done', completed_at: '2026-12-10T05:00:00Z', env: noEnv() });
      };
      await append({ verb: first.verb, currentPhase: first.id });
      const entry = read().frontmatter.revision;
      // A note or a heading that quotes the marker begins no phase again (C1-F3).
      const marker = `<!-- agentic: phase entry ${readFileSync(c.workflowPath, 'utf8').split('<!-- agentic: phase entry ')[1].split('\n')[0]}`;
      await append({ phaseLabel: `Quoted ${marker}`, phaseNote: `A review quotes ${marker}` });
      strictEqual(readFileSync(c.workflowPath, 'utf8').split('<!-- agentic: phase entry ').length - 1, 1);
      strictEqual((await check(c, 'start-phase')).reason, 'step-incomplete');
      // A completion with no evidence lands, records nothing and says why.
      const early = await append({ phaseDone: first.id });
      deepStrictEqual([early.phaseDone.recorded, read().frontmatter.phase_done], [false, undefined]);
      match(early.phaseDone.why, /no investigate run settled/);
      // A failed run settles a result too, and completes nothing.
      await settle('brainstorm-20261210T050000Z-0001', 'failed');
      match((await append({ phaseDone: first.id })).phaseDone.why, /settled failed/);
      // A settled result alone is no completion: the last write's record is.
      await settle('brainstorm-20261210T050000Z-0002', 'agreed');
      strictEqual((await check(c, 'start-phase')).reason, 'step-incomplete');
      const done = await append({ phaseDone: first.id });
      strictEqual(done.phaseDone.recorded, true, done.phaseDone.why);
      const doc = JSON.parse(read().frontmatter.phase_done);
      deepStrictEqual([doc.phase, doc.verb, doc.entry_revision, doc.revision, doc.result], [first.id, first.verb, entry, read().frontmatter.revision, { run: 'brainstorm-20261210T050000Z-0002', verdict: 'agreed' }]);
      const a = await check(c, 'start-phase');
      deepStrictEqual([a.decision, a.reason, a.transition], ['continue', 'admitted', `phase:${first.next[0]}`], JSON.stringify(a.detail));
      // The claim a continued step takes keeps it current; the next entry does not.
      await S.continueClaim({ op: 'take', workflowPath: c.workflowPath, repoRoot: c.repoRoot, transition: a.transition, expectRevision: a.revision, expectDigest: a.digest, env: noEnv(), now: NOW, resolveLevel: ON, ...seams });
      const held = await check(c, 'start-phase');
      deepStrictEqual([held.decision, held.transition], ['continue', a.transition], JSON.stringify(held.detail));
      // An edge the phase does not lead to is read before completion.
      strictEqual((await check(c, 'start-phase', { to: 'phase-9-elsewhere' })).reason, 'boundary-mismatch');
      await append({});
      strictEqual((await check(c, 'start-phase')).reason, 'step-incomplete', 'a write the claims do not account for');
      await append({ currentPhase: 'phase-9-unknown' });
      strictEqual((await check(c, 'start-phase')).reason, 'phase-unrecognized');
      strictEqual((await check(c, 'verb')).reason, 'boundary-mismatch');
    });

    it('a next step left to the owner stops the boundary, and a commit the owner chose at the critique cap leads to the end only (C1-F8, C1-F9)', async (t) => {
      const c = await checkout(t, { workflowType: 'start' });
      const append = (o) => S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', event: 'updated', env: noEnv(), now: NOW, ...o });
      const first = P.declaration.lifecycle.phases[0];
      await append({ verb: first.verb, currentPhase: first.id });
      await append({ nextStep: { kind: 'owner-decision', confidence: 'HIGH' } });
      strictEqual((await append({ phaseDone: first.id, phaseNoRun: 'local-only' })).phaseDone.recorded, true);
      strictEqual((await check(c, 'start-phase')).reason, 'owner-decision');
      const phases = P.declaration.lifecycle.phases;
      const refine = phases.find((p) => p.verb === 'refine').id;
      const both = phases.find((p) => p.verb === 'critique' && p.next.includes(refine));
      strictEqual(both.next.includes('end'), engineer);
      await append({ verb: both.verb, currentPhase: both.id, clearNextStep: true });
      const why = async (to) => { const a = await check(c, 'start-phase', { to }); return /recorded next step is the (commit|end)/.test(JSON.stringify(a)) ? a.reason : null; };
      strictEqual(await why(refine), null, 'the control: no next step recorded');
      // Where the phase declares no end, one no owner chose is refused (C2-F3).
      if (!engineer) strictEqual((await check(c, 'start-phase', { to: 'end' })).reason, 'boundary-mismatch');
      for (const kind of ['commit', 'done']) {
        await append({ nextStep: { kind, confidence: 'HIGH' } });
        strictEqual(await why(refine), 'boundary-mismatch', kind);
        strictEqual(await why('end'), null, kind);
        // Named or not, the end is the step in every persona (C2-F3).
        for (const to of ['end', undefined]) {
          const a = await check(c, 'start-phase', { to });
          strictEqual(['boundary-mismatch', 'next-step-missing'].includes(a.reason), false, `${kind} ${to}: ${a.reason}`);
        }
        // The start's resume keeps what the owner chose (F23).
        await append({ clearNextStep: true, requireOpen: true });
        strictEqual(await why(refine), 'boundary-mismatch', `${kind}, resumed`);
      }
      // Another critique they chose is kept too, and leads to no refine phase:
      // the critique's stage takes its entry (C2-F1).
      const stage = async () => (await S.readLifecycleCritique({ workflowPath: c.workflowPath, env: noEnv(), host: 'claude' })).stage;
      await append({ phaseLabel: 'Lifecycle critique closed', phaseNote: 'n', clearNextStep: true });
      strictEqual(await stage(), 'closed', 'the control');
      const mismatch = async (to) => /another critique/.test(JSON.stringify(await check(c, 'start-phase', { to })));
      strictEqual(await mismatch(refine), false, 'the control');
      await append({ nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' } });
      await append({ clearNextStep: true, requireOpen: true });
      deepStrictEqual([await stage(), await mismatch(refine), await mismatch(undefined)], ['enter', true, true]);
      // The refine they chose is not the end (P1-N6).
      await append({ nextStep: { kind: 'verb', verb: 'refine', confidence: 'HIGH' } });
      const toEnd = async () => /recorded next step is the refine phase/.test(JSON.stringify(await check(c, 'start-phase', { to: 'end' })));
      strictEqual((await check(c, 'start-phase', { to: 'end' })).reason, 'boundary-mismatch');
      if (engineer) strictEqual(await toEnd(), true);
      // An autopilot run the resume ignores (on Codex) keeps the owner's
      // decision; one it acts on clears it (F31).
      const kind = () => S.parseWorkflowFile(readFileSync(c.workflowPath, 'utf8')).frontmatter.next_step_kind;
      const run = { ...noEnv(), AGENTIC_AUTOPILOT: 'autopilot-20261222T000000Z-abcdef' };
      await append({ nextStep: { kind: 'owner-decision', confidence: 'HIGH' } });
      await append({ clearNextStep: true, requireOpen: true, host: 'codex', env: run });
      strictEqual(kind(), 'owner-decision', 'ignored');
      await append({ clearNextStep: true, requireOpen: true, env: run });
      strictEqual(kind(), P.capabilities.dispatch_target === true ? undefined : 'owner-decision', 'acted on where the persona is a dispatch target');
      // What a verb's own finish left mid-lifecycle is no owner's choice.
      // A commit left so ends the lifecycle where there is no commit surface.
      for (const nextStep of [{ kind: 'verb', verb: 'critique', confidence: 'HIGH' }, ...(engineer ? [{ kind: 'commit', confidence: 'HIGH' }] : [])]) {
        await S.finishVerb({ workflowPath: c.workflowPath, host: 'claude', nextAction: 'x', nextStep, env: noEnv() });
        await append({ currentPhase: both.id, clearNextStep: true, requireOpen: true });
        strictEqual(kind(), undefined, nextStep.kind);
      }
    });

    it('a completed critique goes on to the lifecycle\'s end the owner chose at its gate, named or not (C2-F3, P1-N7)', async (t) => {
      const c = await checkout(t, { workflowType: 'start' });
      const append = (o) => S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', event: 'updated', env: noEnv(), now: NOW, ...o });
      const phases = P.declaration.lifecycle.phases;
      const refine = phases.find((p) => p.verb === 'refine').id;
      const critique = phases.find((p) => p.verb === 'critique' && p.next.includes(refine));
      const D = await import(pathToFileURL(join(P.root, 'scripts/lib/phase-done.mjs')).href);
      const attempts = [];
      const at = async (nextStep, to) => {
        await append({ verb: 'critique', currentPhase: critique.id, clearNextStep: true });
        const id = `review-20261210T0400${String(attempts.length).padStart(2, '0')}Z-0001`;
        attempts.push({ id, phase: 'critique', type: 'review', state: 'closed', outcome: 'concerns', run_id: id, tree: null, tree_reason: 'not-isolated', registered_at: NOW.toISOString(), recorded_at: NOW.toISOString() });
        setKey(c, 'review_attempts', { v: 1, attempts, coverage: { history_incomplete: false, reasons: [] } });
        // The engineer's end reads the current critique's outcome.
        if (engineer) setKey(c, 'critique_outcome', { v: 1, run: attempts.length, attempt: null, round: 1, limit: 3, status: 'recorded', source: 'findings', review_attempt: id, settled_run_id: id, findings_digest: 'f'.repeat(64), open_critical: 0, open_major: 0, deferred: [], tree: { head: 'a'.repeat(40), worktree_tree: 'a'.repeat(40) }, since: { after: null, truncated: 0, orphans: [], gaps: [] }, recorded_at: NOW.toISOString() });
        const text = readFileSync(c.workflowPath, 'utf8');
        writeFileSync(c.workflowPath, `${text.trimEnd()}\n\n### Lifecycle critique closed\n\n${D.critiqueClosedMarker(S.parseWorkflowFile(text).frontmatter)}\n`);
        if (nextStep) await append({ nextStep });
        const { recorded, why } = (await append({ phaseDone: critique.id })).phaseDone;
        strictEqual(recorded, true, why);
        const a = await check(c, 'start-phase', { to });
        return [a.reason, a.transition];
      };
      const refining = await at(null, refine);
      strictEqual(refining[1], `phase:${refine}`, `the control: ${refining}`);
      for (const kind of ['commit', 'done']) {
        for (const to of ['end', undefined]) {
          const got = await at({ kind, confidence: 'HIGH' }, to);
          deepStrictEqual(got, engineer ? ['review-binding-inactive', 'commit'] : ['owner-publish', 'none'], `${kind} ${to}`);
        }
      }
      // The refine they chose there is not the end, completed or not (P2-F1).
      const step = { kind: 'verb', verb: 'refine', confidence: 'HIGH' };
      strictEqual((await at(step, 'end'))[0], 'boundary-mismatch');
      strictEqual((await at(step, refine))[1], `phase:${refine}`);
    });

    if (engineer) {
      it('a commit left at the plan verification is no end of the lifecycle (P1-N3)', async (t) => {
        const c = await checkout(t, { workflowType: 'start' });
        const append = (o) => S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', event: 'updated', env: noEnv(), now: NOW, ...o });
        await append({ verb: 'critique', currentPhase: 'phase-3-verify' });
        const next = P.declaration.lifecycle.phases.find((p) => p.id === 'phase-3-verify').next[0];
        for (const nextStep of [{ kind: 'commit', confidence: 'HIGH' }, { kind: 'verb', verb: 'critique', confidence: 'HIGH' }]) {
          await append({ nextStep });
          for (const to of [undefined, next]) {
            const a = await check(c, 'start-phase', { to });
            deepStrictEqual([a.reason === 'boundary-mismatch', a.transition], [false, `phase:${next}`], `${nextStep.kind} ${to}: ${a.reason}`);
          }
          strictEqual((await check(c, 'start-phase', { to: 'end' })).reason, 'boundary-mismatch');
        }
      });

      it('a critique outcome that cannot be read is no plan verification without an open CRITICAL (C2-F8)', async (t) => {
        const c = await checkout(t, { workflowType: 'start' });
        await S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', event: 'updated', env: noEnv(), now: NOW, verb: 'critique', currentPhase: 'phase-3-verify' });
        await S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', event: 'updated', env: noEnv(), now: NOW, phaseDone: 'phase-3-verify' });
        const outcome = async () => JSON.stringify(await check(c, 'start-phase')).includes('the critique outcome');
        strictEqual(await outcome(), false, 'the control');
        for (const doc of [{ v: 1 }, { v: 99 }]) {
          setKey(c, 'critique_outcome', doc);
          const a = await check(c, 'start-phase');
          deepStrictEqual([a.decision, a.reason, await outcome()], ['stop', 'unreadable', true], JSON.stringify(a));
        }
      });

      it('a decide phase entered again needs an answer of its own, though the note and the answer read the same', async (t) => {
        const c = await checkout(t, { workflowType: 'start' });
        const read = () => S.parseWorkflowFile(readFileSync(c.workflowPath, 'utf8'));
        const append = (o) => S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', event: 'updated', env: noEnv(), now: NOW, ...o });
        const decide = async () => {
          await append({ verb: 'decide', currentPhase: 'phase-1-brainstorm-decide' });
          await append({ phaseLabel: 'Phase 1: Decide (synthesized)', phaseNote: 'Direction: A' });
        };
        const approve = async () => S.directionApprove({ workflowPath: c.workflowPath, host: 'claude', direction: 'A', shown: 'A, then T1', context: await S.directionContext({ workflowPath: c.workflowPath }), env: noEnv(), now: NOW });
        const stop = () => { const w = read(); return S.approvalFact(w.frontmatter, w.body, { completedVerb: 'decide', gate: 'direction-approval' })?.reason ?? null; };
        await decide();
        strictEqual(stop(), 'direction-approval');
        strictEqual((await approve()).written, true);
        strictEqual(stop(), null);
        strictEqual((await approve()).written, false, 'a retry records nothing');
        const asked = await S.directionContext({ workflowPath: c.workflowPath });
        await decide();
        strictEqual(stop(), 'direction-approval', 'the earlier answer');
        // The context the owner answered before this entry is not this question's (C1-F5).
        const bytes = readFileSync(c.workflowPath, 'utf8');
        await rejects(S.directionApprove({ workflowPath: c.workflowPath, host: 'claude', direction: 'A', shown: 'A, then T1', context: asked, env: noEnv(), now: NOW }), /entered since the context was read/);
        strictEqual(readFileSync(c.workflowPath, 'utf8'), bytes, 'nothing was written');
        strictEqual((await approve()).written, true);
        strictEqual(stop(), null);
      });
    }

    it('a phase completion names a declared phase, never beside an entry, and none under an autopilot run', async (t) => {
      const first = P.declaration.lifecycle.phases[0];
      const c = await checkout(t, { workflowType: 'start' });
      const append = (o, env = noEnv()) => S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', event: 'updated', env, now: NOW, ...o });
      const bytes = readFileSync(c.workflowPath, 'utf8');
      await rejects(append({ phaseDone: 'phase-9-unknown' }), /not a phase/);
      await rejects(append({ phaseDone: first.id, verb: first.verb, currentPhase: first.id }), /enters a phase .* or completes one/);
      await rejects(append({ phaseNoRun: 'local-only' }), /goes with the phase it completes/);
      strictEqual(readFileSync(c.workflowPath, 'utf8'), bytes, 'nothing was written');
      await append({ verb: first.verb, currentPhase: first.id });
      if (engineer) {
        const auto = await append({ phaseDone: first.id, phaseNoRun: 'local-only' }, { ...noEnv(), AGENTIC_AUTOPILOT: 'autopilot-20261210T050000Z-abcdef' }).catch((err) => ({ phaseDone: { why: err.message } }));
        match(auto.phaseDone.why, /autopilot/);
      }
      strictEqual((await append({ phaseDone: first.id, phaseNoRun: 'local-only' })).phaseDone.recorded, true);
      const { frontmatter } = S.parseWorkflowFile(readFileSync(c.workflowPath, 'utf8'));
      deepStrictEqual(JSON.parse(frontmatter.phase_done).result, { no_run: 'local-only' });
    });

    it('stops a standalone refine, a critique a persona records no outcome of, and a checkout on another branch (Codex review of C2)', async (t) => {
      const r = await finished(await checkout(t), { kind: 'verb', verb: 'refine', confidence: 'HIGH' });
      strictEqual((await check(r, 'verb')).reason, 'owner-approval');
      const c = await checkout(t);
      await S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', event: 'updated', verb: 'critique', env: noEnv() });
      await finished(c, { kind: 'verb', verb: 'compose', confidence: 'HIGH' });
      const a = await check(c, 'verb');
      strictEqual(a.reason, 'unreadable', 'whether a CRITICAL is open cannot be told');
      const b = await finished(await checkout(t));
      git(b.repoRoot, 'checkout', '-q', '-b', 'other');
      strictEqual((await check(b, 'verb')).reason, 'unreadable');
    });

    it('close-done: a path outside an archive home is no close result; an archived child stops for the orchestrator', async (t) => {
      const c = await finished(await checkout(t));
      const result = join(c.repoRoot, 'close.json');
      writeFileSync(result, JSON.stringify({ archived_to: c.workflowPath, close_reason: 'nothing to commit' }));
      strictEqual((await check({ ...c, workflowPath: null }, 'close-done', { inputFile: result })).reason, 'close-result-missing');
      const archived = join(c.repoRoot, P.archiveDirRel, 'w.md');
      mkdirSync(dirname(archived), { recursive: true });
      writeFileSync(archived, readFileSync(c.workflowPath, 'utf8'));
      writeFileSync(result, JSON.stringify({ archived_to: archived, close_reason: 'nothing to commit' }));
      const a = await check({ ...c, workflowPath: null }, 'close-done', { inputFile: result });
      // Outside a macro the archive ends the chain; inside one the done is the orchestrator's.
      deepStrictEqual([a.decision, a.reason], ['stop', 'end-of-deliverable']);
      // A close result that is no regular file is never opened: a FIFO with no
      // writer would hang the read (C1-F9). A directory first, which a read
      // would refuse with another reason, so a check removed fails here
      // rather than hanging below.
      const dir = join(c.repoRoot, 'close.d');
      mkdirSync(dir);
      match((await check({ ...c, workflowPath: null }, 'close-done', { inputFile: dir })).detail.message, /not a regular file/);
      const fifo = join(c.repoRoot, 'close.fifo');
      execFileSync('mkfifo', [fifo]);
      const f = await check({ ...c, workflowPath: null }, 'close-done', { inputFile: fifo });
      strictEqual(f.reason, 'close-result-missing');
      match(f.detail.message, /not a regular file/);
    });

    // W1a (O2 of 2026-12-20) — a macro child's no-change close continues to
    // the macro's done, read through the orchestrator's own subtask-basis
    // (a seam here), with the macro's basis, never the child's.
    if (engineer) it('close-done: a macro child admits the macro\'s done with its close result and the macro\'s basis, and stops on what the macro says', async (t) => {
      const c = await finished(await checkout(t), { kind: 'done', confidence: 'HIGH' }, detail({}, 'nothing to change'));
      const archived = join(c.repoRoot, P.archiveDirRel, `${S.parseWorkflowFile(readFileSync(c.workflowPath, 'utf8')).frontmatter.workflow_id}.md`);
      mkdirSync(dirname(archived), { recursive: true });
      const text = readFileSync(c.workflowPath, 'utf8').replace(/^current_phase: .*\n/m, '');
      const end = text.indexOf('\n---\n', 4);
      writeFileSync(archived, `${text.slice(0, end)}\ncurrent_phase: "close-complete"\nparent_workflow: "macro-plan-20261220T000000Z-abcdef"\noriginating_subtask: "W1a"${text.slice(end)}`);
      execFileSync('rm', [c.workflowPath]);
      const result = join(tmpDir(t, `${persona}-cd-`), 'close-result.json');
      writeFileSync(result, JSON.stringify({ archived_to: archived, close_reason: 'nothing to change' }));
      const D = 'd'.repeat(64);
      const basis = (over = {}, sub = {}) => async () => ({ ok: true, workflow_path: '/m/macro.md', workflow_id: 'macro-plan-20261220T000000Z-abcdef', revision: 7, digest: D, owner_gate: null, terminal: false, pending_runs: 0, ...over, subtask: { id: 'W1a', status: 'in_progress', engineer_workflow_id: null, ...sub } });
      const at = (parentBasis, over = {}) => check({ ...c, workflowPath: null }, 'close-done', { inputFile: result, ...over, seams: { parentBasis, ...(over.seams ?? {}) } });
      const a = await at(basis());
      deepStrictEqual([a.decision, a.reason, a.transition, a.revision, a.digest], ['continue', 'admitted', 'done', 7, D], JSON.stringify(a.detail));
      strictEqual(a.next_command, `/orchestrator:done W1a --no-commit --workflow=macro-plan-20261220T000000Z-abcdef --close-result=${result} --expect-revision=7 --expect-digest=${D}`);
      deepStrictEqual([a.evidence.parent.close_result, a.evidence.parent.path], [result, '/m/macro.md']);
      const C = await import(pathToFileURL(join(P.root, 'scripts/lib/continue-check.mjs')).href);
      deepStrictEqual([C.continueStepPlan(a, { persona }).kind, C.continueStepPlan(a, { persona }).subtask], ['done-parent', 'W1a']);
      // What the macro says stops it.
      deepStrictEqual([(await at(basis({ owner_gate: 'plan-approval' }))).reason, (await at(basis({ owner_gate: 'plan-approval' }))).detail.gate], ['owner-gate', 'plan-approval']);
      strictEqual((await at(basis({ terminal: true }))).reason, 'end-of-deliverable');
      strictEqual((await at(basis({ pending_runs: 1 }))).reason, 'peer-run-pending');
      strictEqual((await at(basis({}, { status: 'deferred' }))).reason, 'boundary-mismatch');
      match((await at(basis({}, { engineer_workflow_id: 'compose-other' }))).detail.message, /dispatched again/);
      // The owner the macro records, when it is this child, admits it.
      strictEqual((await at(basis({}, { engineer_workflow_id: S.parseWorkflowFile(readFileSync(archived, 'utf8')).frontmatter.workflow_id }))).reason, 'admitted');
      const lost = await at(async () => ({ ok: false, why: 'parent-not-found' }));
      deepStrictEqual([lost.reason, lost.detail.message.includes('parent-not-found')], ['unreadable', true]);
      // Codex takes no continued step.
      strictEqual((await at(basis(), { host: 'codex', readContext: undefined })).reason, 'host-no-claim');
      // An active copy of the child is no close.
      writeFileSync(c.workflowPath, readFileSync(archived, 'utf8'));
      match((await at(basis())).detail.message, /an active copy/);
      execFileSync('rm', [c.workflowPath]);
      // A child not closed without a commit is no close-done.
      writeFileSync(archived, readFileSync(archived, 'utf8').replace('current_phase: "close-complete"', 'current_phase: "commit-complete"'));
      match((await at(basis())).detail.message, /not close-complete/);
    });

    // The default seam: the macro resolved as the writeback resolves it, read
    // by the orchestrator's own subtask-basis (the repository's, named by
    // AGENTIC_ORCHESTRATOR_ROOT), with its revision and publication digest.
    if (engineer) it('close-done reads a real macro through the orchestrator\'s subtask-basis', async (t) => {
      const c = await finished(await checkout(t), { kind: 'done', confidence: 'HIGH' }, detail({}, 'nothing to change'));
      const ORCH = join(dirname(dirname(P.root)), 'plugins', 'orchestrator');
      const O = await import(pathToFileURL(join(ORCH, 'scripts/state.mjs')).href);
      const head = git(c.repoRoot, 'rev-parse', 'HEAD');
      const { filePath: macroPath } = await O.createWorkflow({ repoRoot: c.repoRoot, verb: 'plan', host: 'claude', gitBaseline: { branch: 'main', head, status_digest: '' }, originalRequest: 'macro' });
      await O.setPlan({ workflowPath: macroPath, host: 'claude', subtasks: [{ id: 'W1a', verb: 'compose', branch: 'work', blocked_by: [], status: 'in_progress' }] });
      const macroId = O.parseWorkflowFile(readFileSync(macroPath, 'utf8')).frontmatter.workflow_id;
      const id = S.parseWorkflowFile(readFileSync(c.workflowPath, 'utf8')).frontmatter.workflow_id;
      const archived = join(c.repoRoot, P.archiveDirRel, `${id}.md`);
      mkdirSync(dirname(archived), { recursive: true });
      const text = readFileSync(c.workflowPath, 'utf8').replace(/^current_phase: .*\n/m, '');
      const end = text.indexOf('\n---\n', 4);
      writeFileSync(archived, `${text.slice(0, end)}\ncurrent_phase: "close-complete"\nparent_workflow: "${macroId}"\noriginating_subtask: "W1a"${text.slice(end)}`);
      execFileSync('rm', [c.workflowPath]);
      const result = join(tmpDir(t, `${persona}-cd-real-`), 'close-result.json');
      writeFileSync(result, JSON.stringify({ archived_to: archived, close_reason: 'nothing to change' }));
      const { frontmatter, body } = O.parseWorkflowFile(readFileSync(macroPath, 'utf8'));
      const env = { ...noEnv(), AGENTIC_ORCHESTRATOR_ROOT: ORCH };
      const a = await check({ ...c, workflowPath: null }, 'close-done', { inputFile: result, env });
      // The macro the fixture plans carries its plan-approval gate.
      deepStrictEqual([a.reason, a.detail.gate, a.revision, a.digest], ['owner-gate', 'plan-approval', frontmatter.revision ?? 0, O.publicationDigest(frontmatter, body)], JSON.stringify(a.detail));
      strictEqual(a.evidence.parent.path, realpathSync(macroPath));
      // An orchestrator that cannot be found is unreadable, never a pass.
      const none = await check({ ...c, workflowPath: null }, 'close-done', { inputFile: result, env: { ...noEnv(), AGENTIC_ORCHESTRATOR_ROOT: '/nonexistent' } });
      deepStrictEqual([none.reason, /orchestrator-root-not-found/.test(none.detail.message)], ['unreadable', true]);
    });

    if (engineer) {
      it('archive: a ready gate with no Phase 7 result is refused; the close leaves the index as it was when called directly', async (t) => {
        const c = await finished(await checkout(t), { kind: 'done', confidence: 'HIGH' }, detail({}, 'nothing to change'));
        const ready = { archiveGate: async () => ({ probed: true, archiveGate: 'ready_to_archive', gateFailures: [] }) };
        strictEqual((await check(c, 'archive', { seams: { ...ready, phase7Result: async () => false } })).reason, 'archive-refused');
        notStrictEqual((await check(c, 'archive', { seams: { ...ready, phase7Result: async () => true } })).reason, 'archive-refused');
        // A file whose stat changed: a status with optional locks refreshes the index.
        const index = join(c.repoRoot, '.git', 'index');
        utimesSync(join(c.repoRoot, 'a.txt'), new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
        const before = statSync(index).mtimeMs;
        const prior = process.env.GIT_OPTIONAL_LOCKS;
        t.after(() => {
          if (prior === undefined) delete process.env.GIT_OPTIONAL_LOCKS;
          else process.env.GIT_OPTIONAL_LOCKS = prior;
        });
        delete process.env.GIT_OPTIONAL_LOCKS;
        // A filesystem monitor hook the checkout configures is never run.
        const marker = join(c.repoRoot, '.git', 'fsmonitor-ran');
        const hook = join(c.repoRoot, '.git', 'fsmonitor-hook');
        writeFileSync(hook, `#!/bin/sh\n: > '${marker}'\n`, { mode: 0o755 });
        git(c.repoRoot, 'config', 'core.fsmonitor', hook);
        await check(c, 'close');
        strictEqual(statSync(index).mtimeMs, before, 'no index refresh');
        strictEqual(spawnSync('test', ['-e', marker]).status, 1, 'no filesystem monitor hook ran');
        git(c.repoRoot, 'config', '--unset', 'core.fsmonitor');
        strictEqual(process.env.GIT_OPTIONAL_LOCKS, undefined, 'the process environment is restored');
        // Overlapping checks share the setting: the one that ends first does
        // not restore it while the other still reads (C1-F6).
        const seen = [];
        const slow = { closeClass: async () => { seen.push(process.env.GIT_OPTIONAL_LOCKS); await new Promise((r) => setTimeout(r, 50)); seen.push(process.env.GIT_OPTIONAL_LOCKS); return 'close'; } };
        const quick = { closeClass: async () => { seen.push(process.env.GIT_OPTIONAL_LOCKS); return 'close'; } };
        await Promise.all([check(c, 'close', { seams: slow }), check(c, 'close', { seams: quick })]);
        deepStrictEqual(seen, ['0', '0', '0']);
        strictEqual(process.env.GIT_OPTIONAL_LOCKS, undefined, 'the last check restores the environment');
      });

      it('reads a compose given no profile, or one it does not know, as its declared default, a plan, whose approval is the owner\'s (C1-F1)', async (t) => {
        for (const profile of ['', undefined, 'old-plan']) {
          const repoRoot = tmpDir(t, `${persona}-noprof-`);
          git(repoRoot, 'init', '-q', '-b', 'work');
          writeFileSync(join(repoRoot, 'a.txt'), 'a\n');
          git(repoRoot, 'add', 'a.txt');
          git(repoRoot, 'commit', '-q', '-m', 'base');
          await S.createWorkflow({ repoRoot, verb: 'compose', profile, host: 'claude', persona, gitBaseline: { branch: 'work', head: git(repoRoot, 'rev-parse', 'HEAD'), status_digest: '' }, originalRequest: 'plan', env: noEnv() });
          const [workflowPath] = await S.listWorkflowFiles(repoRoot);
          const c = await finished({ repoRoot, workflowPath }, { kind: 'verb', verb: 'critique', confidence: 'HIGH' });
          const a = await check(c, 'verb');
          deepStrictEqual([a.decision, a.reason], ['stop', 'plan-approval'], `profile ${JSON.stringify(profile)}`);
          strictEqual((await check(c, 'plan-approval')).reason, 'plan-approval', 'the plan-approval boundary takes it as a plan compose');
        }
      });

      it('archive: a done proposal\'s rationale is no Phase 7 result (C1-F5)', async (t) => {
        const c = await finished(await checkout(t), { kind: 'done', confidence: 'MEDIUM' }, detail({}, 'nothing to change'));
        const ready = { archiveGate: async () => ({ probed: true, archiveGate: 'ready_to_archive', gateFailures: [] }) };
        const a = await check(c, 'archive', { seams: ready });
        deepStrictEqual([a.decision, a.reason], ['stop', 'archive-refused']);
        match(a.detail.message, /commit-complete/);
        // A commit marked with the workflow is no Phase 7 result either while
        // Phase 7 has not written commit-complete.
        const { frontmatter } = S.parseWorkflowFile(readFileSync(c.workflowPath, 'utf8'));
        writeFileSync(join(c.repoRoot, 'b.txt'), 'b\n');
        git(c.repoRoot, 'add', 'b.txt');
        git(c.repoRoot, 'commit', '-q', '-m', 'feat: b', '-m', `Workflow-ID: ${frontmatter.workflow_id}`);
        strictEqual((await check(c, 'archive', { seams: ready })).reason, 'archive-refused');
        // Phase 7's commit-complete write with that commit is one.
        await S.setTerminal({ workflowPath: c.workflowPath, host: 'claude', terminalPhase: 'commit-complete', terminalMarker: true, nextAction: 'archive', env: noEnv() });
        const landed = await check(c, 'archive', { seams: ready });
        deepStrictEqual([landed.decision, landed.reason], ['continue', 'admitted']);
        // A conflict of any phase nobody resolved stops the archive.
        const split = await conflicted(await checkout(t));
        await finished(split, { kind: 'done', confidence: 'HIGH' }, detail({}, 'done'));
        strictEqual((await check(split, 'archive', { seams: { ...ready, phase7Result: async () => true } })).reason, 'synthesis-conflict');
        // The workflow-wide holds stop the archive too (C1-F3, C1-F4).
        const held = await checkout(t);
        setKey(held, 'review_attempts', { v: 1, attempts: [{ id: 'review-20261210T040000Z-0001', phase: 'critique', type: 'review', state: 'closed', tree_reason: 'no-tree', registered_at: '2026-12-10T04:00:00Z', outcome: 'failed', recorded_at: '2026-12-10T04:00:00Z' }], coverage: { history_incomplete: false, reasons: [] } });
        await finished(held, { kind: 'done', confidence: 'HIGH' }, detail({}, 'done'));
        strictEqual((await check(held, 'archive', { seams: { ...ready, phase7Result: async () => true } })).reason, 'review-hold');
      });

      it('the plan approval passes only on a current direction approval, a later settled plan-verify and its HIGH mark (ADR-0074 Decision 3, item 2)', async (t) => {
        const repoRoot = tmpDir(t, `${persona}-plan-`);
        await S.createWorkflow({ repoRoot, verb: 'decide', host: 'claude', persona, gitBaseline: { branch: 'test', head: '0'.repeat(40), status_digest: '' }, originalRequest: 'plan', env: noEnv() });
        const [workflowPath] = await S.listWorkflowFiles(repoRoot);
        const note = (phaseLabel, phaseNote, extra = {}) => S.appendPhase({ workflowPath, host: 'claude', phaseLabel, phaseNote, currentPhase: 'phase-2-presented', nextAction: 'next', event: 'updated', env: noEnv(), ...extra });
        const read = () => S.parseWorkflowFile(readFileSync(workflowPath, 'utf8'));
        const stop = () => { const { frontmatter, body } = read(); return S.planApprovalStop(frontmatter, body); };
        const ctxOf = () => S.directionContext({ workflowPath });
        const attempt = (id, at, outcome = 'concerns') => ({ id, phase: 'compose', type: 'plan-verify', state: 'closed', tree_reason: 'no-tree', registered_at: at, outcome, recorded_at: at });
        const setLedger = (...attempts) => {
          const text = readFileSync(workflowPath, 'utf8').replace(/^review_attempts: .*\n/m, '');
          const end = text.indexOf('\n---\n', 4);
          writeFileSync(workflowPath, `${text.slice(0, end)}\nreview_attempts: ${JSON.stringify(JSON.stringify({ v: 1, attempts, coverage: { history_incomplete: false, reasons: [] } }))}${text.slice(end)}`);
        };
        await note('Phase 1: Decide (synthesized)', '### Ensemble skipped: decide (local-only)\n\n### Recommendation\n\nA');
        match(stop().why, /no current direction approval/);
        await S.directionApprove({ workflowPath, host: 'claude', direction: 'Direction A', shown: 'Direction\n\n- A', env: noEnv(), now: new Date('2026-12-08T01:02:03Z'), context: await ctxOf() });
        await note('Phase 1: Compose (synthesized)', 'T1', { verb: 'compose', profile: 'plan', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' } });
        match(stop().why, /no plan-verify attempt/);
        // A plan-verify registered before the approval never stands in for one after it.
        setLedger(attempt('plan-verify-a', '2026-12-08T01:00:00Z'));
        match(stop().why, /was not made after the direction approval/);
        setLedger(attempt('plan-verify-a', '2026-12-08T01:00:00Z'), attempt('plan-verify-b', '2026-12-08T02:00:00Z', 'failed'));
        match(stop().why, /reads failed/);
        setLedger(attempt('plan-verify-a', '2026-12-08T01:00:00Z'), attempt('plan-verify-b', '2026-12-08T02:00:00Z'));
        // A plan-verify result with no attempt, newer than every attempt, holds the approval.
        await S.recordPendingEnsemble({ workflowPath, phase: 'compose', ensemble_type: 'plan-verify', run_id: 'plan-verify-legacy-1', env: noEnv() });
        await S.commitEnsemble({ workflowPath, run_id: 'plan-verify-legacy-1', phase: 'compose', ensemble_type: 'plan-verify', verdict: 'agreed', summary: 'old writer', completed_at: '2026-12-08T03:00:00Z', env: noEnv() });
        // The row stays; the ledger, as an older writer leaves it, names no attempt of it.
        setLedger(attempt('plan-verify-a', '2026-12-08T01:00:00Z'), attempt('plan-verify-b', '2026-12-08T02:00:00Z'));
        match(stop().why, /recorded with no attempt/);
        setLedger(attempt('plan-verify-a', '2026-12-08T01:00:00Z'), attempt('plan-verify-b', '2026-12-08T02:00:00Z'), attempt('plan-verify-legacy-1', '2026-12-08T03:00:00Z'));
        match(stop().why, /within-direction mark is absent/);
        await S.directionMark({ workflowPath, host: 'claude', confidence: 'MEDIUM', context: await ctxOf(), env: noEnv(), now: new Date('2026-12-08T02:05:00Z') });
        match(stop().why, /within-direction mark is MEDIUM/);
        await S.directionMark({ workflowPath, host: 'claude', confidence: 'HIGH', context: await ctxOf(), env: noEnv(), now: new Date('2026-12-08T02:06:00Z') });
        strictEqual(stop(), null);
        // A refine after the approved plan, or after the approved direction,
        // is asked for by hand: its confirmations stay the owner's (critique 2
        // C2-F2); the step the approval admits still continues.
        const { frontmatter, body } = read();
        strictEqual(S.approvalFact(frontmatter, body, { completedVerb: 'compose', profile: 'plan', proposedVerb: 'critique' }), null);
        strictEqual(S.approvalFact(frontmatter, body, { completedVerb: 'decide', proposedVerb: 'compose' }), null);
        for (const completedVerb of ['compose', 'decide']) {
          strictEqual(S.approvalFact(frontmatter, body, { completedVerb, profile: 'plan', proposedVerb: 'refine' })?.reason, 'owner-approval', `refine after ${completedVerb}`);
        }
      });
    }

    // A frontmatter scalar (a JSON document) set by hand, before the verb's
    // last write, as an older or another writer leaves it.
    const setKey = (c, key, doc) => {
      const text = readFileSync(c.workflowPath, 'utf8').replace(new RegExp(`^${key}: .*\\n`, 'm'), '');
      const end = text.indexOf('\n---\n', 4);
      writeFileSync(c.workflowPath, `${text.slice(0, end)}\n${key}: ${JSON.stringify(JSON.stringify(doc))}${text.slice(end)}`);
    };
    const conflicted = async (c) => {
      const run = 'brainstorm-20261210T040000Z-0001';
      await S.recordPendingEnsemble({ workflowPath: c.workflowPath, phase: 'investigate', ensemble_type: 'brainstorm', run_id: run, env: noEnv() });
      await S.commitEnsemble({ workflowPath: c.workflowPath, run_id: run, phase: 'investigate', ensemble_type: 'brainstorm', verdict: 'conflict', summary: 'split', completed_at: '2026-12-10T04:00:00Z', env: noEnv() });
      return c;
    };

    it('shares the optional-locks setting with another persona\'s check overlapping it in the process (C1-F6)', async (t) => {
      const other = personasFor('scripts/lib/continue-check.mjs').find((p) => p !== persona);
      const O = await import(pathToFileURL(join(personaInfo(other).root, 'scripts/state.mjs')).href);
      const oRoot = tmpDir(t, `${other}-cc-`);
      git(oRoot, 'init', '-q', '-b', 'work');
      writeFileSync(join(oRoot, 'a.txt'), 'a\n');
      git(oRoot, 'add', 'a.txt');
      git(oRoot, 'commit', '-q', '-m', 'base');
      await O.createWorkflow({ repoRoot: oRoot, verb: 'investigate', host: 'claude', persona: other, gitBaseline: { branch: 'work', head: git(oRoot, 'rev-parse', 'HEAD'), status_digest: '' }, originalRequest: 'check', env: noEnv() });
      const [oPath] = await O.listWorkflowFiles(oRoot);
      await O.finishVerb({ workflowPath: oPath, host: 'claude', nextAction: 'Go on', nextStep: { kind: 'verb', verb: 'frame', confidence: 'HIGH' }, nextStepDetail: detail(), env: noEnv() });
      const c = await finished(await checkout(t));
      const prior = process.env.GIT_OPTIONAL_LOCKS;
      t.after(() => {
        if (prior === undefined) delete process.env.GIT_OPTIONAL_LOCKS;
        else process.env.GIT_OPTIONAL_LOCKS = prior;
      });
      process.env.GIT_OPTIONAL_LOCKS = '1';
      const seen = [];
      const slow = { executorOf: async () => { seen.push(process.env.GIT_OPTIONAL_LOCKS); await new Promise((r) => setTimeout(r, 50)); seen.push(process.env.GIT_OPTIONAL_LOCKS); return { ok: true, executor: ME }; } };
      const quick = async () => { seen.push(process.env.GIT_OPTIONAL_LOCKS); return { ok: true, executor: ME }; };
      // The other persona's check starts first and ends first, while this
      // one still reads: a count per module would restore '1' under it.
      await Promise.all([
        O.continueCheck({ workflowPath: oPath, repoRoot: oRoot, boundary: 'verb', env: noEnv(), now: NOW, resolveLevel: ON, readContext: NO_READING, seams: { ...seams, executorOf: quick } }),
        check(c, 'verb', { seams: slow }),
      ]);
      deepStrictEqual(seen, ['0', '0', '0']);
      strictEqual(process.env.GIT_OPTIONAL_LOCKS, '1', 'the last check restores the value the first found');
    });

    it('stops at a conflict of any phase until its consensus task is retired, whatever the workflow\'s text says (C1-F2, C1-F11)', async (t) => {
      const RUN = 'brainstorm-20261210T040000Z-0001';
      const open = await finished(await conflicted(await checkout(t)));
      strictEqual((await check(open, 'verb')).reason, 'synthesis-conflict');
      // A stale next step does not hide it.
      const stale = await finished(await conflicted(await checkout(t)));
      await S.appendPhase({ workflowPath: stale.workflowPath, host: 'claude', phaseLabel: 'Later note', phaseNote: 'x', currentPhase: 'phase-2-presented', nextAction: 'next', event: 'updated', env: noEnv() });
      strictEqual((await check(stale, 'verb')).reason, 'synthesis-conflict');
      // Text in the clear writer's own shape, with no task retired, resolves
      // nothing: the workflow's prose is never read for it.
      const prose = await conflicted(await checkout(t));
      await S.appendPhase({ workflowPath: prose.workflowPath, host: 'claude', phaseLabel: 'Owner gate resolved: peer-conflict at 2026-12-10T04:30:00Z', phaseNote: `Owner decision: A\n\nCleared awaiting_owner (since 2026-12-10T04:00:01Z, pointer #ensemble-synthesis, run ${RUN}).`, currentPhase: 'phase-2-presented', nextAction: 'next', event: 'updated', env: noEnv() });
      strictEqual((await check(await finished(prose), 'verb')).reason, 'synthesis-conflict');
      // The run's consensus task renamed resolved, as every clear of its gate
      // leaves it, resolves it; another run's, or a directory there, does not.
      const retired = async (run, asDir = false) => {
        const c = await conflicted(await checkout(t));
        const id = c.workflowPath.split('/').pop().replace(/\.md$/, '');
        const dir = join(dirname(dirname(c.workflowPath)), 'consensus');
        mkdirSync(dir, { recursive: true });
        const file = join(dir, `${id}.${run}.resolved.md`);
        if (asDir) mkdirSync(file);
        else writeFileSync(file, 'contested\n');
        return check(await finished(c), 'verb');
      };
      strictEqual((await retired(RUN)).decision, 'continue');
      strictEqual((await retired('brainstorm-20261210T030000Z-0009')).reason, 'synthesis-conflict');
      strictEqual((await retired(RUN, true)).reason, 'synthesis-conflict');
      // A conflict another phase left, its verb interrupted before its gate,
      // stops this verb's step too.
      const earlier = await checkout(t);
      await S.recordPendingEnsemble({ workflowPath: earlier.workflowPath, phase: 'frame', ensemble_type: 'brainstorm', run_id: RUN, env: noEnv() });
      await S.commitEnsemble({ workflowPath: earlier.workflowPath, run_id: RUN, phase: 'frame', ensemble_type: 'brainstorm', verdict: 'conflict', summary: 'split', completed_at: '2026-12-10T04:00:00Z', env: noEnv() });
      strictEqual((await check(await finished(earlier), 'verb')).reason, 'synthesis-conflict');
      // A list at its retention cap may have lost a conflict to the prune.
      const full = await checkout(t);
      for (let i = 0; i < 20; i++) {
        const run = `brainstorm-20261210T04${String(i).padStart(2, '0')}00Z-0001`;
        await S.recordPendingEnsemble({ workflowPath: full.workflowPath, phase: 'investigate', ensemble_type: 'brainstorm', run_id: run, env: noEnv() });
        await S.commitEnsemble({ workflowPath: full.workflowPath, run_id: run, phase: 'investigate', ensemble_type: 'brainstorm', verdict: 'converged', summary: 'ok', completed_at: `2026-12-10T04:${String(i).padStart(2, '0')}:00Z`, env: noEnv() });
      }
      const capped = await check(await finished(full), 'verb');
      strictEqual(capped.reason, 'unreadable');
      match(capped.detail.message, /the ensemble results cannot be read/);
    });

    it('runs its git reads with no optional lock, no lazy fetch and no filesystem monitor, after any configuration the environment carries (refine-verify of C1-F4)', () => {
      deepStrictEqual(S.readOnlyGitEnv({}), { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_CONFIG_PARAMETERS: "'core.fsmonitor'='false'" });
      strictEqual(S.readOnlyGitEnv({ GIT_CONFIG_PARAMETERS: "'core.fsmonitor'='/x/hook'" }).GIT_CONFIG_PARAMETERS, "'core.fsmonitor'='/x/hook' 'core.fsmonitor'='false'");
    });

    it('stops on a review hold at a verb boundary, a later-version review record included (C1-F4)', async (t) => {
      const attempt = (outcome) => ({ id: 'review-20261210T040000Z-0001', phase: 'investigate', type: 'review', state: 'closed', tree_reason: 'no-tree', registered_at: '2026-12-10T04:00:00Z', outcome, recorded_at: '2026-12-10T04:00:00Z' });
      const failed = await checkout(t);
      setKey(failed, 'review_attempts', { v: 1, attempts: [attempt('failed')], coverage: { history_incomplete: false, reasons: [] } });
      await finished(failed);
      strictEqual((await check(failed, 'verb')).reason, 'review-hold');
      const later = await checkout(t);
      setKey(later, 'review_attempts', { v: 2, attempts: [] });
      await finished(later);
      strictEqual((await check(later, 'verb')).reason, 'review-hold');
      const passed = await checkout(t);
      setKey(passed, 'review_attempts', { v: 1, attempts: [attempt('concerns')], coverage: { history_incomplete: false, reasons: [] } });
      await finished(passed);
      strictEqual((await check(passed, 'verb')).decision, 'continue');
    });

    it('wires each workflow stop the gatherer reads into the answer: an owner decision, a pending peer run, the critique cap, an open CRITICAL, a missing direction approval (C3-F5)', async (t) => {
      const od = await checkout(t);
      await S.finishVerb({ workflowPath: od.workflowPath, host: 'claude', nextAction: 'Owner: weigh', nextStep: { kind: 'owner-decision', confidence: 'HIGH' }, env: noEnv() });
      strictEqual((await check(od, 'verb')).reason, 'owner-decision');
      const pending = await checkout(t);
      await S.recordPendingEnsemble({ workflowPath: pending.workflowPath, phase: 'investigate', ensemble_type: 'brainstorm', run_id: 'brainstorm-20261210T040000Z-0002', env: noEnv() });
      await finished(pending);
      strictEqual((await check(pending, 'verb')).reason, 'peer-run-pending');
      // A claim read that throws admits nothing: it reads unreadable, as one JSON answer.
      const thrown = await check(await finished(await checkout(t)), 'verb', { seams: { executorOf: async () => { throw new Error('probe failed'); } } });
      deepStrictEqual([thrown.decision, thrown.reason], ['stop', 'unreadable']);
      const capped = await checkout(t);
      setKey(capped, 'critique_rounds_interactive', { v: 1, since: '2026-12-10T03:00:00Z', limit: 1, counted: [{ attempt: 'review-20261210T030000Z-0001', at: '2026-12-10T03:00:00Z' }] });
      await finished(capped, { kind: 'verb', verb: 'critique', confidence: 'HIGH' });
      strictEqual((await check(capped, 'verb')).reason, 'critique-cap');
      if (!engineer) return;
      // A current critique outcome with a CRITICAL open holds anything but refine.
      const repoRoot = tmpDir(t, `${persona}-crit-`);
      git(repoRoot, 'init', '-q', '-b', 'work');
      writeFileSync(join(repoRoot, 'a.txt'), 'a\n');
      git(repoRoot, 'add', 'a.txt');
      git(repoRoot, 'commit', '-q', '-m', 'base');
      await S.createWorkflow({ repoRoot, verb: 'critique', host: 'claude', persona, gitBaseline: { branch: 'work', head: git(repoRoot, 'rev-parse', 'HEAD'), status_digest: '' }, originalRequest: 'review', env: noEnv() });
      const crit = { repoRoot, workflowPath: (await S.listWorkflowFiles(repoRoot))[0] };
      const at = '2026-12-10T04:00:00Z';
      setKey(crit, 'review_attempts', { v: 1, attempts: [{ id: 'review-1', phase: 'critique', type: 'review', state: 'closed', outcome: 'concerns', run_id: 'review-1', tree: null, tree_reason: 'not-isolated', recorded_at: at }], coverage: { history_incomplete: false, reasons: [] } });
      const outcome = (open_critical) => ({ v: 1, run: 1, attempt: null, round: 1, limit: 3, status: 'recorded', source: 'findings', review_attempt: 'review-1', settled_run_id: 'review-1', findings_digest: 'f'.repeat(64), open_critical, open_major: 0, deferred: [], tree: { head: 'a'.repeat(40), worktree_tree: 'a'.repeat(40) }, since: { after: null, truncated: 0, orphans: [], gaps: [] }, recorded_at: at });
      setKey(crit, 'critique_outcome', outcome(1));
      await finished(crit);
      strictEqual((await check(crit, 'verb')).reason, 'critical-open');
      // After decide, compose waits for the owner's direction approval.
      const dec = await checkout(t);
      await S.appendPhase({ workflowPath: dec.workflowPath, host: 'claude', phaseLabel: 'Phase 1: Decide (synthesized)', phaseNote: '### Ensemble skipped: decide (local-only)\n\n### Recommendation\n\nA', currentPhase: 'phase-2-presented', nextAction: 'next', event: 'updated', verb: 'decide', env: noEnv() });
      await finished(dec, { kind: 'verb', verb: 'compose', confidence: 'HIGH' }, detail({ profile: 'plan' }));
      strictEqual((await check(dec, 'verb')).reason, 'direction-approval');
    });

    it('holds a refine run that ended incomplete whatever step is proposed, until a completed critique began after it (C1-F3)', async (t) => {
      const R = await import(pathToFileURL(join(P.root, 'scripts/lib/refine-runs.mjs')).href);
      const started = R.startRun(undefined, { now: '2026-12-10T03:00:00Z' });
      const ended = R.endRun(started.raw, { runId: started.run.id, state: 'incomplete', now: '2026-12-10T03:30:00Z' });
      const critique = (outcome, at) => ({ id: `review-${at.replace(/[-:]/g, '')}-0001`, phase: 'critique', type: 'review', state: 'closed', tree_reason: 'no-tree', registered_at: at, outcome, recorded_at: at });
      const ledger = (...attempts) => ({ v: 1, attempts, coverage: { history_incomplete: false, reasons: [] } });
      const at = async (attempts, verb) => {
        const c = await checkout(t);
        writeFileSync(c.workflowPath, readFileSync(c.workflowPath, 'utf8').replace('\n---\n', `\nrefine_runs: ${JSON.stringify(ended.raw)}\n---\n`));
        if (attempts) setKey(c, 'review_attempts', ledger(...attempts));
        await finished(c, { kind: 'verb', verb, confidence: 'HIGH' });
        return check(c, 'verb');
      };
      // A critique proposed to recover is held too.
      strictEqual((await at(null, 'critique')).reason, 'refine-incomplete');
      // A critique that failed brings nothing back; neither does one begun before the end.
      strictEqual((await at([critique('failed', '2026-12-10T04:00:00Z')], 'frame')).reason, 'refine-incomplete');
      strictEqual((await at([critique('concerns', '2026-12-10T03:10:00Z')], 'frame')).reason, 'refine-incomplete');
      notStrictEqual((await at([critique('concerns', '2026-12-10T04:00:00Z')], 'frame')).reason, 'refine-incomplete');
    });

    it('the CLI prints one JSON answer and exits 2 at a stop, 1 on a usage error', async (t) => {
      const c = await finished(await checkout(t));
      const run = (...args) => spawnSync(process.execPath, [P.path('scripts/state.mjs'), 'continue-check', ...args], { cwd: c.repoRoot, encoding: 'utf8', env: { ...noEnv(), AGENTIC_RUNTIME_ROOT: '/nonexistent' } });
      const r = run('--host', 'claude', '--repo-root', c.repoRoot, '--workflow-path', c.workflowPath, '--boundary', 'verb');
      strictEqual(r.status, 2, r.stderr);
      const a = JSON.parse(r.stdout);
      // No runtime is installed in the sandbox's settings: the level is off.
      deepStrictEqual([a.v, a.decision, a.reason], [1, 'stop', 'level-off']);
      const bad = run('--host', 'claude', '--repo-root', c.repoRoot, '--workflow-path', c.workflowPath, '--boundary', 'nope');
      deepStrictEqual([bad.status, bad.stdout], [1, '']);
      match(bad.stderr, /--boundary is one of/);
      // W1a — the orchestrator's advice keys, and its refusals, before any read.
      const dir = tmpDir(t, `${persona}-cc-adv-`);
      writeFileSync(join(dir, 'hints.json'), JSON.stringify({ command: '/x' }));
      const refused = run('--host', 'claude', '--repo-root', c.repoRoot, '--workflow-path', c.workflowPath, '--boundary', 'verb', '--advice-file', join(dir, 'hints.json'));
      deepStrictEqual([refused.status, refused.stdout], [1, '']);
      match(refused.stderr, /may name only backgroundTask, needsConversation, checkout/);
      writeFileSync(join(dir, 'hints.json'), JSON.stringify({ backgroundTask: 'peer run r-1' }));
      const text = run('--host', 'claude', '--repo-root', c.repoRoot, '--workflow-path', c.workflowPath, '--boundary', 'verb', '--advice-file', join(dir, 'hints.json'), '--format', 'text');
      strictEqual(text.status, 2, text.stderr);
      match(text.stdout, /new session: none: peer run r-1 /);
      match(text.stdout, /^stop: level-off/m);
    });

    describe('the step a saved answer leads to (W1a, continue-step)', () => {
      const plan = (dir, over = {}) => S.continueStep({ continueDir: dir, host: 'claude', readContext: NO_READING, defaultCheckout: '/w', ...over });
      const saved = (t, answer, advice = null) => {
        const dir = tmpDir(t, `${persona}-cs-`);
        writeFileSync(join(dir, 'answer.json'), `${JSON.stringify(answer)}\n`);
        if (advice !== null) writeFileSync(join(dir, 'advice.json'), JSON.stringify(advice));
        return dir;
      };

      // W1a — the boundary in one call: the check, the plan, the claim taken
      // and the basis written; the continued step's entry and its release.
      const claimSeam = (c, over = {}) => (a) => S.continueClaim({ ...a, repoRoot: c.repoRoot, env: noEnv(), now: NOW, resolveLevel: ON, ...seams, ...over });
      const begin = (c, dir, over = {}) => S.continueBegin({
        continueDir: dir, workflowPath: c.workflowPath, repoRoot: c.repoRoot, boundary: 'verb', host: 'claude', env: noEnv(),
        check: (a) => check(c, a.boundary, { adviceHints: a.adviceHints }), plan: (a) => plan(a.continueDir), claim: claimSeam(c), ...over,
      });
      it('begin: a step that goes on takes its claim and writes the basis its first write compares; the entry checks it; the release ends it', async (t) => {
        const c = await finished(await checkout(t), { kind: 'verb', verb: 'frame', confidence: 'HIGH' }, detail({ request: 'sample' }));
        const dir = tmpDir(t, `${persona}-cb-`);
        writeFileSync(join(dir, 'advice.json'), JSON.stringify({ command: `/${persona}:frame sample`, resumes: 'w-1' }));
        const out = await begin(c, dir);
        strictEqual(out.go, true, JSON.stringify(out));
        strictEqual(out.lines.at(-1), `continue: verb:frame — /${persona}:frame sample`);
        const basis = JSON.parse(readFileSync(join(dir, 'basis.json'), 'utf8'));
        const { frontmatter, body } = S.parseWorkflowFile(readFileSync(c.workflowPath, 'utf8'));
        deepStrictEqual([basis.revision, basis.digest, basis.transition, basis.host], [frontmatter.revision, S.publicationDigest(frontmatter, body), 'verb:frame', 'claude']);
        strictEqual(JSON.parse(frontmatter.continue_claim).claim.id, basis.claim_id);
        // The entry: the same workflow, host and checkout, the claim held.
        const enter = (over = {}) => S.continueBasis({ continueDir: dir, workflowPath: c.workflowPath, repoRoot: c.repoRoot, host: 'claude', transition: 'verb:frame', claim: claimSeam(c), ...over });
        deepStrictEqual(await enter(), { revision: basis.revision, digest: basis.digest, claim_id: basis.claim_id, transition: 'verb:frame' });
        await rejects(enter({ host: 'codex' }), /taken on claude, not codex/);
        await rejects(enter({ repoRoot: dir }), /was taken in/);
        // Another workflow's step does not enter on this basis (W3).
        const other = join(dir, 'other.md');
        writeFileSync(other, readFileSync(c.workflowPath));
        await rejects(enter({ workflowPath: other }), /the basis is of /);
        // Another step's transition, another session's executor, and a
        // basis.json edited to another revision are no entry.
        await rejects(enter({ transition: 'verb:compose' }), /the basis is for verb:frame, not verb:compose/);
        await rejects(enter({ transition: undefined }), /no transition named/);
        const someoneElse = { ...ME, session: `${ME.session}-other` };
        await rejects(enter({ claim: claimSeam(c, { executorOf: async () => ({ ok: true, executor: someoneElse }) }) }), /is not this session's/);
        const kept = readFileSync(join(dir, 'basis.json'), 'utf8');
        writeFileSync(join(dir, 'basis.json'), JSON.stringify({ ...basis, revision: basis.revision + 1 }));
        await rejects(enter(), /names revision/);
        writeFileSync(join(dir, 'basis.json'), kept);
        // The step it was taken for: step.json or args.json replaced after the
        // begin is no entry (critique of W1a: another target under the claim).
        for (const f of ['step.json', 'args.json']) {
          const held = readFileSync(join(dir, f), 'utf8');
          const doc = JSON.parse(held);
          writeFileSync(join(dir, f), JSON.stringify(f === 'step.json' ? { ...doc, command: `${doc.command} other` } : { ...doc, request: 'other' }));
          await rejects(enter(), f === 'step.json' ? /step\.json is not the step/ : /args\.json is not the arguments/);
          writeFileSync(join(dir, f), held);
        }
        // The first write compares it: the append passes; a moved workflow is refused (exit 11's error).
        const appended = await S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', verb: 'frame', currentPhase: 'phase-0-resume', basis: S.firstWriteBasis(basis.revision, basis.digest), env: noEnv() });
        strictEqual(appended.basisChecked, true);
        await rejects(S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', verb: 'frame', basis: S.firstWriteBasis(basis.revision, basis.digest), env: noEnv() }), (e) => e instanceof S.BasisMovedError);
        // The release ends it; again, it is not held, never an error.
        const release = (outcome) => S.continueRelease({ continueDir: dir, workflowPath: c.workflowPath, repoRoot: c.repoRoot, host: 'claude', outcome, claim: claimSeam(c) });
        // Another workflow's release is refused, never read as not held.
        await rejects(S.continueRelease({ continueDir: dir, workflowPath: other, repoRoot: c.repoRoot, host: 'claude', outcome: 'stopped', claim: claimSeam(c) }), /the basis is of /);
        strictEqual((await release('stopped')).outcome, 'stopped');
        strictEqual((await release('done')).state, 'not-held');
        await rejects(enter(), /is not held/);
        // A missing or malformed basis is no entry.
        writeFileSync(join(dir, 'basis.json'), '{"v":1}');
        await rejects(enter(), /malformed/);
      });

      it('begin: a write between the take and the basis is no basis: a stop, no basis.json, and the claim ends stopped (W1)', async (t) => {
        const c = await finished(await checkout(t), { kind: 'verb', verb: 'frame', confidence: 'HIGH' }, detail({ request: 'sample' }));
        const dir = tmpDir(t, `${persona}-cb-race-`);
        const real = claimSeam(c);
        // Another writer lands right after the take, before begin re-reads.
        const racing = async (a) => {
          const r = await real(a);
          if (a.op === 'take') await S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', verb: 'frame', currentPhase: 'phase-0-resume', env: noEnv() });
          return r;
        };
        const out = await begin(c, dir, { claim: racing });
        strictEqual(out.go, false, JSON.stringify(out));
        // (the body-only edit and the failed basis write are below)
        match(out.lines[0], /^stop: claim-basis-moved — /);
        strictEqual(existsSync(join(dir, 'basis.json')), false);
        const { frontmatter } = S.parseWorkflowFile(readFileSync(c.workflowPath, 'utf8'));
        const doc = JSON.parse(frontmatter.continue_claim);
        deepStrictEqual([doc.claim, doc.last.outcome], [null, 'stopped'], frontmatter.continue_claim);
      });

      it('begin: a release after the take that does not end the claim is reported in the stop, never silent (critique of W1a)', async (t) => {
        const c = await finished(await checkout(t), { kind: 'verb', verb: 'frame', confidence: 'HIGH' }, detail({ request: 'sample' }));
        const dir = tmpDir(t, `${persona}-cb-left-`);
        const real = claimSeam(c);
        const racing = async (a) => {
          if (a.op === 'release') throw new Error('the lock timed out');
          const r = await real(a);
          if (a.op === 'take') await S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', verb: 'frame', currentPhase: 'phase-0-resume', env: noEnv() });
          return r;
        };
        const out = await begin(c, dir, { claim: racing });
        match(out.lines[0], /^stop: claim-basis-moved — .*the claim \S+ was NOT released \(error: the lock timed out\).*continue-claim --op release/, JSON.stringify(out));
      });

      it('begin: a body edited by hand after the take (no revision moved) is no basis; a basis that cannot be written ends the claim stopped', async (t) => {
        for (const how of ['body', 'unwritable']) {
          const c = await finished(await checkout(t), { kind: 'verb', verb: 'frame', confidence: 'HIGH' }, detail({ request: 'sample' }));
          const dir = tmpDir(t, `${persona}-cb-${how}-`);
          const real = claimSeam(c);
          const racing = async (a) => {
            const r = await real(a);
            if (a.op === 'take' && how === 'body') writeFileSync(c.workflowPath, `${readFileSync(c.workflowPath, 'utf8')}\nedited by hand\n`);
            if (a.op === 'take' && how === 'unwritable') mkdirSync(join(dir, 'basis.json'));
            return r;
          };
          if (how === 'body') {
            const out = await begin(c, dir, { claim: racing });
            match(out.lines[0], /^stop: claim-basis-moved — /, JSON.stringify(out));
          } else {
            await rejects(begin(c, dir, { claim: racing }));
          }
          const doc = JSON.parse(S.parseWorkflowFile(readFileSync(c.workflowPath, 'utf8')).frontmatter.continue_claim);
          deepStrictEqual([how, doc.claim, doc.last.outcome], [how, null, 'stopped']);
        }
      });

      it('begin: a stop takes no claim and prints the proposal; a claim refused is a stop naming what the owner types; advice.json keys beyond the hints are not the check\'s', async (t) => {
        const off = await finished(await checkout(t), { kind: 'verb', verb: 'frame', confidence: 'HIGH' }, detail({ request: 'sample' }));
        const dir = tmpDir(t, `${persona}-cb-off-`);
        const advice = { command: `/${persona}:frame sample`, resumes: 'w-1' };
        writeFileSync(join(dir, 'advice.json'), JSON.stringify(advice));
        const stopped = await begin(off, dir, { check: (a) => check(off, a.boundary, { adviceHints: a.adviceHints, resolveLevel: async () => ({ level: 'off', reason: 'not-yet-enabled', detail: null, stepBudget: null }) }) });
        strictEqual(stopped.go, false);
        const A = await import(pathToFileURL(join(P.root, 'scripts/lib/session-advice.mjs')).href);
        strictEqual(stopped.lines.join('\n'), A.sessionAdviceFromInput({ host: 'claude', inputText: JSON.stringify(advice), defaultCheckout: '/w', format: 'text' }));
        ok(!existsSync(join(dir, 'basis.json')), 'no basis at a stop');
        strictEqual(S.parseWorkflowFile(readFileSync(off.workflowPath, 'utf8')).frontmatter.continue_claim, undefined, 'no claim at a stop');
        // A spent budget: the claim refuses, and the stop says what to type.
        const c = await finished(await checkout(t), { kind: 'verb', verb: 'frame', confidence: 'HIGH' }, detail({ request: 'sample' }));
        const d2 = tmpDir(t, `${persona}-cb-spent-`);
        const spent = await begin(c, d2, { claim: claimSeam(c, { resolveLevel: async () => ({ level: 'local', reason: null, detail: null, stepBudget: null }) }) });
        strictEqual(spent.go, false);
        match(spent.lines.at(-1), new RegExp(`^stop: claim-budget-undeclared — .*type the step yourself \\(/${persona}:frame sample\\)$`));
        ok(!existsSync(join(d2, 'basis.json')));
        // The hints are the check's: needsConversation from advice.json reaches it.
        const d3 = tmpDir(t, `${persona}-cb-hint-`);
        writeFileSync(join(d3, 'advice.json'), JSON.stringify({ ...advice, chainContinues: true }));
        await rejects(begin(c, d3), /chainContinues|advice/);
      });

      it('dispatches the verb the answer admits, writing its typed arguments, never its text', async (t) => {
        const c = await finished(await checkout(t), { kind: 'verb', verb: 'frame', confidence: 'HIGH' }, detail({ request: 'sample' }));
        const a = await check(c, 'verb');
        strictEqual(a.decision, 'continue');
        const dir = saved(t, a);
        const out = await plan(dir);
        deepStrictEqual([out.plan.kind, out.plan.verb, out.plan.args, out.plan.claim.expect_revision], ['dispatch', 'frame', { request: 'sample' }, a.revision]);
        deepStrictEqual(JSON.parse(readFileSync(join(dir, 'args.json'), 'utf8')), { request: 'sample' });
        deepStrictEqual(JSON.parse(readFileSync(join(dir, 'step.json'), 'utf8')), out.plan);
        strictEqual(out.lines.at(-1), `continue: verb:frame — /${persona}:frame sample`);
        // Printed for the other host: refused, nothing planned.
        await (async () => {
          let err = null;
          try { await plan(saved(t, a), { host: 'codex' }); } catch (e) { err = e; }
          match(String(err?.message), /printed for another host/);
        })();
      });

      it('at a stop prints, byte for byte, what session-advice prints for each kind of proposal, with the level off', async (t) => {
        const c = await finished(await checkout(t), { kind: 'verb', verb: 'frame', confidence: 'HIGH' }, detail({ request: 'sample' }));
        const off = await check(c, 'verb', { resolveLevel: async () => ({ level: 'off', reason: 'not-yet-enabled', detail: null, stepBudget: null }) });
        strictEqual(off.reason, 'level-off');
        const A = await import(pathToFileURL(join(P.root, 'scripts/lib/session-advice.mjs')).href);
        const kinds = [
          { command: `/${persona}:frame sample`, resumes: 'w-1' },
          { command: engineer ? `/${persona}:commit` : `/${persona}:resume`, resumes: 'w-1' },
          { command: engineer ? `/${persona}:commit` : `/${persona}:resume archive`, cleanSeam: 'ready-to-archive' },
          { command: `/${persona}:resume`, needsConversation: 'the owner gate scope-routing' },
          { command: '/runtime:consensus plan --task-file /t/x.json --peers claude,codex --max-rounds 2', needsConversation: 'the conflict' },
          { command: `/${persona}:start`, cleanSeam: 'new-deliverable' },
          { command: `/${persona}:frame`, backgroundTask: 'peer run r-1', checkout: '/other' },
        ];
        for (const advice of kinds) {
          const out = await plan(saved(t, off, advice));
          const today = A.sessionAdviceFromInput({ host: 'claude', inputText: JSON.stringify(advice), defaultCheckout: '/w', format: 'text' });
          strictEqual(out.lines.join('\n'), today, JSON.stringify(advice));
          strictEqual(out.plan.kind, 'stop');
        }
        // Where the continuation is on, the stop is added after them.
        const on = await check(await finished(await checkout(t), { kind: 'verb', verb: 'frame', confidence: 'MEDIUM' }, detail({ request: 'sample' })), 'verb');
        const out = await plan(saved(t, on, kinds[0]));
        match(out.lines.at(-1), /^stop: confidence-below-high — /);
        // An advice file the advice refuses stops the plan, as it stops session-advice.
        let err = null;
        try { await plan(saved(t, off, { chainContinues: true })); } catch (e) { err = e; }
        match(String(err?.message), /chainContinues is not taken here/);
      });

      it('the CLI exits 2 at a stop, 0 on a dispatch, 1 with no answer', async (t) => {
        const c = await finished(await checkout(t), { kind: 'verb', verb: 'frame', confidence: 'HIGH' }, detail({ request: 'sample' }));
        const run = (...args) => spawnSync(process.execPath, [P.path('scripts/state.mjs'), 'continue-step', ...args], { cwd: c.repoRoot, encoding: 'utf8', env: noEnv() });
        const go = run('--op', 'plan', '--host', 'claude', '--continue-dir', saved(t, await check(c, 'verb')), '--format', 'json');
        strictEqual(go.status, 0, go.stderr);
        strictEqual(JSON.parse(go.stdout).kind, 'dispatch');
        const stopped = run('--op', 'plan', '--host', 'claude', '--continue-dir', saved(t, await check(c, 'verb', { host: 'codex', readContext: NO_READING })));
        strictEqual(stopped.status, 1, 'a Codex answer is not planned on Claude');
        const codex = run('--op', 'plan', '--host', 'codex', '--continue-dir', saved(t, await check(c, 'verb', { host: 'codex', readContext: NO_READING })));
        strictEqual(codex.status, 2, codex.stderr);
        match(codex.stdout, /^stop: host-no-claim/m);
        const empty = run('--op', 'plan', '--host', 'claude', '--continue-dir', tmpDir(t, `${persona}-cs-empty-`));
        deepStrictEqual([empty.status, empty.stdout], [1, '']);
        match(empty.stderr, /no answer to plan from/);
        strictEqual(run('--op', 'nope', '--host', 'claude', '--continue-dir', '/x').status, 1);
      });
    });
  });
}
