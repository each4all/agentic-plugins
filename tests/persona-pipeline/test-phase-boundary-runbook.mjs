// ADR-0074 Decision 5, item 2 (W1b): the branches of a start lifecycle's phase
// boundary, through the blocks its runbooks hold (phase-boundary.md, the
// boundary block of § Session advice and the start's resume), each once, in
// bash (medium). None holds a claim: with no executor to read, the paths
// that take one run in the start lifecycles' end-to-end files, and what a
// resume does with a claim is held here in process, through its seam.

for (const name of Object.keys(process.env)) if (name.startsWith('AGENTIC_') || name.startsWith('CLAUDE_')) delete process.env[name];

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, strictEqual } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { personaInfo } from './_personas.mjs';
import { phaseBoundary } from './_phase-boundary-fixture.mjs';
import { AUTOPILOT_RUN_ID, PERSONAS, REPO_ROOT, blocks, verbRunbookFixture } from './_verb-runbook-fixture.mjs';

for (const persona of PERSONAS) {
  const F = await verbRunbookFixture(persona);
  const B = phaseBoundary(F);
  const S = await import(pathToFileURL(F.STATE).href);
  const R = await import(pathToFileURL(join(F.STATE, '..', 'lib', 'continuation-records.mjs')).href);
  const entered = F.P.declaration.lifecycle.phases.filter((p) => p.id !== 'phase-8-refine-cap-hold');
  const fm = async (wf) => (await F.readWorkflow(wf)).frontmatter;
  const done = async (wf) => JSON.parse((await fm(wf)).phase_done ?? 'null');

  describe(`${persona}: the phase boundary's blocks (W1b)`, () => {
    it('enters each declared phase with its verb and one entry note, on either host', async () => {
      await F.withRepo(async (dir) => {
        const wf = F.createWorkflow(dir, 'investigate', { type: 'start' });
        for (const [i, p] of entered.entries()) {
          // An entry clears the next step the last phase left, the owner's too.
          F.state('append', '--workflow-path', wf, '--host', 'claude', '--next-step-kind', 'commit', '--next-step-confidence', 'HIGH', '--event', 'updated');
          const r = B.enter('bash', dir, p.id, { host: i % 2 ? 'codex' : 'claude' });
          strictEqual(r.status, 0, `${p.id}: ${r.stderr}`);
          const f = await fm(wf);
          deepStrictEqual([f.current_phase, f.verb, f.next_step_kind], [p.id, p.verb, undefined]);
          ok(typeof f.next_action === 'string' && f.next_action !== '', p.id);
        }
        strictEqual(readFileSync(wf, 'utf8').split('<!-- agentic: phase entry ').length - 1, entered.length);
      });
    });

    it('writes nothing with no workflow, for a verb\'s own workflow, an ended lifecycle, an undeclared phase or the hold', async () => {
      await F.withRepo(async (dir) => {
        const none = B.enter('bash', dir, entered[0].id);
        deepStrictEqual([none.status, /No active workflow/.test(none.stderr)], [1, true], none.stderr);
        const single = F.createWorkflow(dir, 'investigate');
        const refused = (wf, phase, why) => {
          const before = readFileSync(wf, 'utf8');
          const r = B.enter('bash', dir, phase);
          strictEqual(r.status, 1, r.stdout);
          match(r.stderr, why);
          strictEqual(readFileSync(wf, 'utf8'), before);
        };
        refused(single, entered[0].id, /no open start lifecycle/);
        F.archive(dir, single);
        const wf = F.createWorkflow(dir, 'investigate', { type: 'start' });
        refused(wf, 'phase-9-other', /not a phase this lifecycle enters/);
        refused(wf, 'phase-8-refine-cap-hold', /not a phase this lifecycle enters/);
        refused(wf, 'phase-7-commit', /not a phase id of the table/);
        F.state('append', '--workflow-path', wf, '--host', 'claude', '--event', 'updated');
        await S.finishVerb({ workflowPath: wf, host: 'claude', nextAction: 'done', nextStep: { kind: 'done', confidence: 'HIGH' } });
        refused(wf, entered[0].id, /no open start lifecycle/);
      });
    });

    it('completes a phase on its evidence, says why it does not, and never records a stale entry', async () => {
      await F.withRepo(async (dir) => {
        const wf = F.createWorkflow(dir, 'investigate', { type: 'start' });
        const [first, second] = entered;
        // Never entered: there is no phase to complete.
        let r = B.complete('bash', dir, first.id, { noRun: 'local-only' });
        strictEqual(r.status, 0, r.stderr);
        match(r.stderr, /is not recorded as completed/);
        strictEqual(await done(wf), null);
        B.enter('bash', dir, first.id);
        r = B.complete('bash', dir, first.id);
        match(r.stderr, /no reason names why/);
        strictEqual(await done(wf), null);
        r = B.complete('bash', dir, first.id, { noRun: 'local-only' });
        strictEqual(r.status, 0, r.stderr);
        const at = await done(wf);
        deepStrictEqual([at.phase, at.verb, at.result], [first.id, first.verb, { no_run: 'local-only' }]);
        // The next phase is entered: the completion named for the old one records nothing.
        B.enter('bash', dir, second.id);
        r = B.complete('bash', dir, first.id, { noRun: 'local-only' });
        match(r.stderr, /is not recorded as completed/);
        strictEqual((await done(wf)).revision, at.revision);
      });
    });

    it('off and on Codex the boundary stops with nothing claimed, and TO_PHASE goes with a start boundary only', async (t) => {
      await F.withRepo(async (dir) => {
        const wf = F.createWorkflow(dir, 'investigate', { type: 'start' });
        B.enter('bash', dir, entered[0].id);
        B.complete('bash', dir, entered[0].id, { noRun: 'local-only' });
        const home = tmpDir(t, `${persona}-boundary-home-`);
        mkdirSync(join(home, '.agentic-plugins'));
        const env = { HOME: home, AGENTIC_RUNTIME_ROOT: join(REPO_ROOT, 'plugins', 'runtime') };
        // Off prints the advice lines and no stop line; on Codex the stop is named.
        for (const [level, host, stop] of [['off', 'claude', null], ['local', 'codex', 'host-no-claim']]) {
          writeFileSync(join(home, '.agentic-plugins', 'config.toml'), `interactive_continue = "${level}"\n`);
          const r = await B.boundary('bash', dir, { host, env });
          strictEqual(r.status, 0, r.stderr);
          deepStrictEqual([r.goes, r.dir, /stop: ([a-z-]+)/.exec(r.stdout)?.[1] ?? null], [null, '', stop], r.stdout);
        }
        strictEqual((await fm(wf)).continue_claim, undefined);
        const odd = await B.boundary('bash', dir, { at: 'verb', to: 'end' });
        strictEqual(odd.status, 1);
        match(odd.stderr, /TO_PHASE goes with BOUNDARY start-phase only/);
      });
    });

    it('the resume tells a phase that made its last write from one still open, before its own write', async () => {
      const runbook = readFileSync(F.P.path('commands/start.md'), 'utf8');
      const resume = blocks(runbook).find((b) => b.includes('state.mjs" continue-resume'));
      ok(resume, 'the resume block');
      await F.withRepo(async (dir) => {
        const wf = F.createWorkflow(dir, 'investigate', { type: 'start' });
        const position = (env = {}) => {
          const r = F.runBlock('bash', dir, resume, env);
          strictEqual(r.status, 0, r.stderr);
          return /^RESUME_POSITION=(.*)$/m.exec(r.stdout)?.[1] ?? null;
        };
        const phase = entered[0].id;
        B.enter('bash', dir, phase);
        strictEqual(position(), `open ${phase}`);
        B.complete('bash', dir, phase, { noRun: 'local-only' });
        strictEqual(position(), `completed ${phase}`);
        // A judgment left to the owner is asked before the phase is done with (C1-F8).
        strictEqual(position(), `open ${phase}`);
        F.state('append', '--workflow-path', wf, '--host', 'claude', '--next-step-kind', 'owner-decision', '--next-step-confidence', 'HIGH', '--event', 'updated');
        B.complete('bash', dir, phase, { noRun: 'local-only' });
        strictEqual((await done(wf)).revision, (await fm(wf)).revision, 'the record is current');
        strictEqual(position(), `open ${phase}`);
        B.complete('bash', dir, phase, { noRun: 'local-only' });
        strictEqual(position(), `open ${phase}`, 'unanswered, it is kept');
        strictEqual((await fm(wf)).next_step_kind, 'owner-decision');
        // A verb's own next step is not the owner's: the resume clears it.
        F.state('append', '--workflow-path', wf, '--host', 'claude', '--next-step-kind', 'verb', '--next-step-verb', 'frame', '--next-step-confidence', 'HIGH', '--event', 'updated');
        position();
        strictEqual((await fm(wf)).next_step_kind, undefined);
        B.complete('bash', dir, phase, { noRun: 'local-only' });
        strictEqual(position(), `completed ${phase}`);
        // The resume's own write made the record stale: the block is run again.
        strictEqual(position(), `open ${phase}`);
        strictEqual(B.complete('bash', dir, phase, { noRun: 'local-only' }).status, 0);
        // A named run stops the resume only where this command acts on it (C2-F4).
        const acts = F.P.capabilities.dispatch_target === true;
        strictEqual(position({ AGENTIC_AUTOPILOT: AUTOPILOT_RUN_ID }), acts ? null : `completed ${phase}`);
      });
    });

    it('a resume ends this session\'s claim and a gone session\'s, opens the owner\'s budget, and stops at another\'s', async (t) => {
      await F.withRepo(async (dir) => {
        const wf = F.createWorkflow(dir, 'investigate', { type: 'start' });
        const run = async (status, { ends = {} } = {}) => {
          const ops = [];
          const claim = async ({ op, claimId, outcome }) => {
            ops.push([op, claimId ?? null, outcome ?? null]);
            if (op === 'status') return { op, state: 'current', ...status };
            return { op, state: { release: 'released', abandon: 'abandoned', open: 'opened', ...ends }[op] };
          };
          const r = await S.continueResume({ workflowPath: wf, repoRoot: dir, host: 'claude', env: {}, claim });
          return [r, ops.filter(([op]) => op !== 'status')];
        };
        const held = { id: 'cs-1', transition: 'phase:x', executor: { host: 'claude', session: 's' } };
        let [r, ops] = await run({ claim: held, mine: true, liveness: 'live' });
        deepStrictEqual([r.state, r.ended, r.budget, ops], ['resumed', 'cs-1', 'opened', [['release', 'cs-1', 'stopped'], ['open', null, null]]]);
        [r, ops] = await run({ claim: held, mine: false, liveness: 'gone' });
        deepStrictEqual([r.ended, ops[0]], ['cs-1', ['abandon', 'cs-1', null]]);
        for (const liveness of ['live', 'unknown']) {
          [r, ops] = await run({ claim: held, mine: false, liveness });
          deepStrictEqual([r.state, ops], ['held', []], liveness);
        }
        [r, ops] = await run({ claim: held, mine: true, liveness: 'live' }, { ends: { release: 'not-executor' } });
        deepStrictEqual([r.state, ops.length], ['held', 1], 'a claim that did not end stops the resume');
        [r, ops] = await run({ state: 'unreadable', claim: null, mine: false, diagnostic: 'x' });
        deepStrictEqual([r.state, ops], ['unreadable', []]);
        [r, ops] = await run({ claim: null, mine: false });
        deepStrictEqual([r.state, r.ended, ops], ['resumed', null, [['open', null, null]]]);
        // A named run this command does not act on: no claim operation runs
        // (each refuses under the name), and a claim on record stops the resume
        // whoever holds it (C2-F4).
        const AGENTIC_AUTOPILOT = AUTOPILOT_RUN_ID;
        const named = async (host) => {
          const ops = [];
          const got = await S.continueResume({ workflowPath: wf, repoRoot: dir, host, env: { AGENTIC_AUTOPILOT }, claim: async ({ op }) => { ops.push(op); return { op, state: 'absent', claim: null }; } });
          return [got.state, typeof got.digest, ops];
        };
        const text = readFileSync(wf, 'utf8');
        const acts = personaInfo(persona).capabilities.dispatch_target === true;
        deepStrictEqual(await named('codex'), ['resumed', 'string', []]);
        deepStrictEqual(await named('claude'), [acts ? 'autopilot' : 'resumed', acts ? 'undefined' : 'string', []]);
        const taken = R.takeClaim(undefined, { revision: 1, transition: 'phase:x', executor: { host: 'claude', session: 's', pid: 1, fingerprint: { kind: 'linux_proc_starttime', starttime: '1', command: 'c', clock: null } }, before: { next: null, tree: 'a'.repeat(40), evidence_digest: 'b'.repeat(64) }, now: new Date(), claimId: 'cs-20261222T000000Z-abcdef01', budgetLimit: 3 });
        strictEqual(taken.state, 'claimed', taken.diagnostic);
        writeFileSync(wf, text.replace('\n---\n', `\ncontinue_claim: ${JSON.stringify(taken.raw)}\n---\n`));
        deepStrictEqual(await named('codex'), ['held', 'object', []]);
        if (!acts) deepStrictEqual(await named('claude'), ['held', 'object', []]);
        // The resume block asks the command, whatever the variable names, and
        // makes no write of its own past the claim (P1-N1).
        const resume = blocks(readFileSync(F.P.path('commands/start.md'), 'utf8')).find((b) => b.includes('state.mjs" continue-resume'));
        const heldText = readFileSync(wf, 'utf8');
        const stopped = F.runBlock('bash', dir, resume, { AGENTIC_HOST: 'codex', AGENTIC_AUTOPILOT });
        strictEqual(stopped.status, 1, stopped.stdout);
        match(stopped.stderr, /was not resumed/);
        strictEqual(readFileSync(wf, 'utf8'), heldText);
        // So is a search for the command that fails: it is no older install (P2-F3).
        const bin = tmpDir(t, `${persona}-grep-`);
        writeFileSync(join(bin, 'grep'), `#!/bin/sh\ncase "$*" in *continue-resume*) exit 2 ;; esac\nPATH='${process.env.PATH}' exec grep "$@"\n`, { mode: 0o755 });
        const unread = F.runBlock('bash', dir, resume, { PATH: `${bin}:${process.env.PATH}` });
        strictEqual(unread.status, 1, unread.stdout);
        match(unread.stderr, /could not be read\. Nothing was written/);
        strictEqual(readFileSync(wf, 'utf8'), heldText);
        // A record that turns unreadable while the lifecycle is taken up stops
        // it as well (P1-N4).
        writeFileSync(wf, text);
        const turns = await S.continueResume({ workflowPath: wf, repoRoot: dir, host: 'claude', env: {}, claim: async ({ op }) => {
          if (op === 'open') writeFileSync(wf, text.replace('\n---\n', `\ncontinue_claim: ${JSON.stringify('{"v":99}')}\n---\n`));
          return { op, state: op === 'open' ? 'opened' : 'current', claim: null, mine: false };
        } });
        deepStrictEqual([turns.state, turns.digest], ['unreadable', null]);
        writeFileSync(wf, text);
        // The basis the resumed append compares is the workflow as this left it.
        const { frontmatter, body } = S.parseWorkflowFile(readFileSync(wf, 'utf8'));
        deepStrictEqual([r.revision, r.digest], [frontmatter.revision, S.publicationDigest(frontmatter, body)]);
        // Another session's write in between is not taken for its own.
        const racing = async ({ op }) => {
          if (op === 'open') { F.state('append', '--workflow-path', wf, '--host', 'claude', '--event', 'updated'); return { op, state: 'opened', revision: frontmatter.revision }; }
          return { op, state: 'current', claim: null, mine: false };
        };
        r = await S.continueResume({ workflowPath: wf, repoRoot: dir, host: 'claude', env: {}, claim: racing });
        deepStrictEqual([r.state, r.digest], ['held', null], r.diagnostic);
        // So is one between the release and the owner's budget: the budget's
        // own revision is then two past the release's, not one (C1-F4).
        const now = () => S.parseWorkflowFile(readFileSync(wf, 'utf8')).frontmatter.revision;
        const between = (other) => async ({ op }) => {
          if (op === 'status') return { op, state: 'current', claim: held, mine: true, liveness: 'live' };
          if (op === 'open' && other) F.state('append', '--workflow-path', wf, '--host', 'claude', '--event', 'updated');
          F.state('append', '--workflow-path', wf, '--host', 'claude', '--event', 'updated');
          return { op, state: op === 'open' ? 'opened' : 'released', revision: now(), written: true };
        };
        r = await S.continueResume({ workflowPath: wf, repoRoot: dir, host: 'claude', env: {}, claim: between(true) });
        deepStrictEqual([r.state, r.digest], ['held', null], r.diagnostic);
        r = await S.continueResume({ workflowPath: wf, repoRoot: dir, host: 'claude', env: {}, claim: between(false) });
        deepStrictEqual([r.state, r.revision], ['resumed', now()], 'the control: its own two writes');
      });
    });
  });
}
