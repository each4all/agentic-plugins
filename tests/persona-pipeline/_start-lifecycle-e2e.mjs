// tests/persona-pipeline/_start-lifecycle-e2e.mjs
//
// ADR-0074 Decision 5, item 2 (W1b): one persona's start lifecycle run end to
// end with interactive continuation on, through the blocks its runbooks hold,
// in every shell they may run in. Each phase is entered, settled, completed
// and followed by its boundary; where the check goes on, the next phase is
// entered with the claim it took. The stops asserted are the owner's:
// founder's and designer's direction, approval of the deliverable and choice
// of findings (engineer's direction passes on its recorded approval); and the
// end, engineer's commit and the others' publish. No peer runs here: each
// attempt settles with its no-run reason. The file per persona
// (test-start-lifecycle-<persona>-e2e.mjs, the large tier: a claim reads
// this process's ancestry) calls this.

for (const name of Object.keys(process.env)) if (name.startsWith('AGENTIC_') || name.startsWith('CLAUDE_')) delete process.env[name];

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, strictEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { tmpDir } from '../_tmp.mjs';
import { cls } from './_bounded-refine-fixture.mjs';
import { lifecycleCritique } from './_lifecycle-critique-fixture.mjs';
import { phaseBoundary } from './_phase-boundary-fixture.mjs';
import { REPO_ROOT, SHELLS, TEXT_DIR_LINE, blocks } from './_verb-runbook-fixture.mjs';

export function startLifecycleRun(persona) {
  describe(`${persona}: a start lifecycle with continuation on, end to end (large)`, () => {
    for (const sh of SHELLS) {
      it(`${sh}: every phase enters, completes and goes on; the owner's stops hold`, async (t) => {
        const home = tmpDir(t, `${persona}-start-e2e-home-`);
        mkdirSync(join(home, '.agentic-plugins'));
        writeFileSync(join(home, '.agentic-plugins', 'config.toml'), 'interactive_continue = "local"\n');
        const env = { HOME: home, AGENTIC_RUNTIME_ROOT: join(REPO_ROOT, 'plugins', 'runtime'), CLAUDE_CODE_SESSION_ID: `sess-${persona}`, CLAUDE_PID: String(process.pid) };
        const saved = { ...process.env };
        // Every block the fixtures run copies this process's environment.
        Object.assign(process.env, env);
        try {
          const L = await lifecycleCritique(persona);
          const B = phaseBoundary(L.F);
          const engineer = L.F.commitOn;
          await L.F.withRepo(async (dir) => {
            const wf = L.F.createWorkflow(dir, 'investigate', { type: 'start' });
            const state = (...args) => L.F.state(...args);
            const at = ['--workflow-path', wf, '--host', 'claude'];
            const claim = async () => JSON.parse((await L.R.fm(wf)).continue_claim ?? 'null');
            const good = (r, what) => { strictEqual(r.status, 0, `${what}: ${r.stderr}${r.stdout}`); return r; };
            const enter = (phase, entered) => match(good(B.enter(sh, dir, phase, { entered }), `enter ${phase}`).stdout, new RegExp(`^ENTERED ${phase}$`, 'm'));
            const completed = async (phase, noRun = '') => {
              const r = good(B.complete(sh, dir, phase, { noRun }), `complete ${phase}`);
              ok(!/not recorded/.test(r.stderr), `${phase}: ${r.stderr}`);
              strictEqual(JSON.parse((await L.R.fm(wf)).phase_done).phase, phase);
            };
            const settle = (verb, type) => {
              const d = tmpDir(t, `${persona}-start-e2e-settle-`);
              writeFileSync(join(d, 'summary.txt'), 'the local review\n');
              const r = spawnSync('node', [L.F.P.path('scripts/peer-runner.mjs'), 'settle', '--repo-root', dir, '--workflow-path', wf, '--host', 'claude', '--phase', verb,
                '--run-id', '', '--ensemble-type', type, '--no-run-reason', 'local-only', '--attempt-key', d, '--summary-file', join(d, 'summary.txt')], { cwd: dir, encoding: 'utf8' });
              strictEqual(r.status, 0, r.stderr);
            };
            // The boundary goes on to `next`, its claim taken; or it stops
            // for `reason`, no claim held.
            const goesOn = async (next, entered, to = '') => {
              const r = good(await B.boundary(sh, dir, { entered, to }), `boundary to ${next}`);
              strictEqual(r.goes, `phase:${next}`, r.stdout + r.stderr);
              strictEqual((await claim()).claim.transition, `phase:${next}`);
              if (entered) ok(!existsSync(entered), 'the entered directory is released');
              return r.dir;
            };
            const stops = async (reason, entered, to = '') => {
              const r = good(await B.boundary(sh, dir, { entered, to }), `boundary (${reason})`);
              deepStrictEqual([r.goes, r.dir], [null, ''], r.stdout);
              match(r.stdout, new RegExp(reason), r.stdout + r.stderr);
              strictEqual((await claim())?.claim ?? null, null);
            };
            const ids = L.F.P.declaration.lifecycle.phases.map((p) => p.id);
            const [investigate, frame, decide] = ids;

            enter(investigate, '');
            await completed(investigate, 'local-only');
            let cdir = await goesOn(frame, '');
            // A write between the check and the entry: the entry refuses with
            // nothing written, its claim ends, and the phase is judged again.
            state('append', ...at, '--next-action', 'an edit from elsewhere', '--event', 'updated');
            const moved = readFileSync(wf, 'utf8');
            const refused = B.enter(sh, dir, frame, { entered: cdir });
            ok(refused.status !== 0, refused.stdout);
            deepStrictEqual([(await claim()).claim, (await claim()).last.outcome, (await L.R.fm(wf)).current_phase], [null, 'stopped', investigate], refused.stderr);
            strictEqual(readFileSync(wf, 'utf8').split('<!-- agentic: phase entry ').length, moved.split('<!-- agentic: phase entry ').length, 'no entry written');
            await stops('stop: step-incomplete', '');
            // The owner's own command takes the lifecycle up again: a new
            // budget, the phase still open since its record is stale.
            const resume = blocks(readFileSync(L.F.P.path('commands/start.md'), 'utf8')).find((b) => b.includes('state.mjs" continue-resume'));
            match(good(L.F.runBlock(sh, dir, resume), 'resume').stdout, new RegExp(`^RESUME_POSITION=open ${investigate}$`, 'm'));
            strictEqual((await claim()).budget.opened_by, 'owner');
            await completed(investigate, 'local-only');
            cdir = await goesOn(frame, '');
            enter(frame, cdir);
            await completed(frame, 'local-only');
            cdir = await goesOn(decide, cdir);
            enter(decide, cdir);
            if (engineer) {
              const d = tmpDir(t, `${persona}-start-e2e-decide-`);
              writeFileSync(join(d, 'note.md'), 'Direction: ship it.\n');
              state('append', ...at, '--phase-label', 'Phase 1: Decide (synthesized)', '--phase-note-file', join(d, 'note.md'), '--event', 'updated');
              writeFileSync(join(d, 'context.json'), state('direction-context', '--workflow-path', wf));
              writeFileSync(join(d, 'direction.txt'), 'Ship it\n');
              writeFileSync(join(d, 'shown.txt'), 'Direction: ship it\n\n- T1\n');
              state('direction-approve', ...at, '--direction-file', join(d, 'direction.txt'), '--shown-file', join(d, 'shown.txt'), '--context-file', join(d, 'context.json'));
            }
            else await completed(decide, 'local-only');
            // Engineer's typed approval is what the check reads; the others'
            // direction keeps the question.
            if (engineer) {
              await completed(decide, 'local-only');
              cdir = await goesOn('phase-2-explore', cdir);
            } else await stops('stop: direction-approval', cdir);

            let i = 3;
            if (engineer) {
              enter('phase-2-explore', cdir);
              // The owner cuts the phase short: its claim ends stopped, and
              // the chain waits for the owner's own command.
              const cut = good(await B.boundary(sh, dir, { at: 'interrupted', entered: cdir }), 'interrupted');
              deepStrictEqual([cut.goes, (await claim()).claim, (await claim()).last.outcome, existsSync(cdir)], [null, null, 'stopped', false], cut.stderr);
              match(good(L.F.runBlock(sh, dir, resume), 'resume').stdout, /^RESUME_POSITION=open phase-2-explore$/m);
              await completed('phase-2-explore', 'local-only');
              cdir = await goesOn('phase-3-plan', '');
              enter('phase-3-plan', cdir);
              // The plan-verify the plan approval reads: a review that ran.
              const companions = await L.F.stubCompanions();
              const run = good(L.F.launch(dir, wf, 'compose', 'plan-verify', 'plan-verify-e2e-1', companions), 'plan-verify');
              const rd = await L.F.dispatched(run);
              writeFileSync(join(rd, 'summary.txt'), 'the plan holds\n');
              good(spawnSync('node', [L.F.P.path('scripts/peer-runner.mjs'), 'settle', '--repo-root', dir, '--workflow-path', wf, '--host', 'claude', '--phase', 'compose',
                '--run-id', 'plan-verify-e2e-1', '--verdict', 'agreed', '--summary-file', join(rd, 'summary.txt')], { cwd: dir, encoding: 'utf8' }), 'settle plan-verify');
              await completed('phase-3-plan');
              cdir = await goesOn('phase-3-verify', cdir);
              enter('phase-3-verify', cdir);
              const d = tmpDir(t, `${persona}-start-e2e-plan-`);
              writeFileSync(join(d, 'note.md'), '- T1: write it.\n');
              state('append', ...at, '--phase-label', 'Phase 3: Plan (synthesized)', '--phase-note-file', join(d, 'note.md'), '--event', 'updated');
              writeFileSync(join(d, 'context.json'), state('direction-context', '--workflow-path', wf));
              state('direction-mark', ...at, '--confidence', 'HIGH', '--context-file', join(d, 'context.json'));
              await completed('phase-3-verify');
              // The plan approval passes on its three records.
              cdir = await goesOn('phase-4-implement', cdir);
              enter('phase-4-implement', cdir);
              L.draft(dir);
              settle('compose', 'review');
              await completed('phase-4-implement');
              cdir = await goesOn('phase-5-review', cdir);
              i = ids.indexOf('phase-5-review');
            } else {
              enter('phase-2-compose', '');
              L.draft(dir);
              settle('compose', 'plan-verify');
              await completed('phase-2-compose');
              // The approval of the deliverable is the owner's.
              await stops('stop: owner-approval', '');
              cdir = '';
              i = ids.indexOf('phase-3-critique');
            }

            const critique = ids[i];
            const refine = ids[i + 1];
            enter(critique, cdir);
            const C = L.driveCritique(dir, { shell: sh });
            const scoped = C.scope();
            good(await C.close(scoped, [{ id: 'NEW', severity: 'MAJOR', location: 'plan.md:3', text: 'the context is thin' }]), 'close');
            good(await C.finish(scoped), 'finish');
            await completed(critique);
            if (engineer) {
              // The review may lead to the commit, which stays the owner's.
              await stops('stop: subject-rule-absent', cdir, 'end');
              cdir = await goesOn(refine, '', refine);
            } else {
              await stops('stop: owner-approval', cdir);
              cdir = '';
            }
            enter(refine, cdir);
            strictEqual(L.markers(wf), engineer ? 2 : 1, 'one marker per critique phase entered');

            // One pass that fixes the finding; engineer's batch passes on the
            // claim, the others' is the owner's.
            const D = C.D;
            const [finding] = JSON.parse(state('review-status', '--workflow-path', wf)).findings.map((x) => x.id);
            const id = D.start();
            const pass = D.open(id);
            D.good('batchBegin', { PASS_ID: pass, BASELINE: 'git' });
            const td = await D.texts({ 'row.json': { id: finding } });
            writeFileSync(join(dir, 'plan.md'), '# Plan\n\nContext paragraph, with its reasons.\n\nDecision paragraph.\n');
            D.good('batchRow', { TEXT_DIR: td, PASS_ID: pass });
            writeFileSync(join(td, 'table.txt'), `| ${finding} | MAJOR | fix |\n`);
            D.good('batchPresent', { TEXT_DIR: td, PASS_ID: pass });
            const auto = D.run('batchDecide', { TEXT_DIR: td, PASS_ID: pass, DECISION: 'accept', CONTINUED: 'yes', HOST: 'claude' });
            if (engineer) strictEqual(auto.status, 0, auto.stderr);
            else {
              deepStrictEqual([auto.status, /CONTINUED is not a value/.test(auto.stderr)], [1, true], auto.stderr);
              D.good('batchDecide', { TEXT_DIR: td, PASS_ID: pass, DECISION: 'accept', CONTINUED: '' });
            }
            D.good('targets', { TEXT_DIR: await D.texts({ 'targets.txt': finding }) });
            const verdict = await D.passDir(cls([], { deliverable: 'document', ...(persona === 'designer' ? { accessibility_gate: 'PASS' } : {}) }));
            good(D.settle(pass, verdict), 'settle the pass');
            good(D.judge(id, pass, verdict), 'judge the pass');
            good(await D.lifecycleFinalize(id), 'finalize the refine phase');
            strictEqual(L.R.runsOf(wf).last_ended.state, 'complete');
            await completed(refine);
            // The commit keeps its confirmation, the publish is the owner's.
            await stops(engineer ? 'stop: subject-rule-absent' : 'stop: owner-publish', cdir, '');
            const last = await L.R.fm(wf);
            deepStrictEqual([last.terminal_marker === true, last.current_phase], [false, refine]);
            // Founder's and designer's Terminal step follows in the same turn.
            if (!engineer) {
              const terminal = blocks(readFileSync(L.F.P.path('commands/start.md'), 'utf8')).find((b) => b.includes(TEXT_DIR_LINE) && b.includes('state.mjs" finish-verb'));
              const filled = terminal.replaceAll('<HIGH|MEDIUM|LOW>', 'HIGH').replace(/CONVERGED="<[^\n]*"/, 'CONVERGED="yes"');
              good(L.F.runBlock(sh, dir, await L.F.withTexts(filled, { 'next-action.txt': 'Save the deliverable' })), 'terminal');
              const ended = await L.R.fm(wf);
              deepStrictEqual([ended.terminal_marker, ended.next_step_kind], [true, 'commit']);
            }
            strictEqual(readFileSync(wf, 'utf8').split('<!-- agentic: phase entry ').length - 1, ids.length - 1, 'one entry per phase');
          });
        } finally {
          for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
          Object.assign(process.env, saved);
        }
      });
    }
  });
}
