// tests/persona-pipeline/test-bounded-refine-gates.mjs
//
// The recorded passes of a standalone refine (ADR-0073 Decisions 1 to 5), as
// the generated reference gives them to both hosts
// (core/skills/_shared/references/bounded-refine.md): its blocks run as written,
// in bash, against temporary repositories with the persona's real scripts.
// Each main path and refusal named below runs in one persona that has it; the
// writers' own branches are their suites' (test-refine-cap.mjs, test-refine-runs*.mjs).
// Here: a pass with a peer run, the owner's gates and the hold.

import { describe, it } from 'node:test';
import { strictEqual, ok, deepStrictEqual, match } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import { bounded, cls, row } from './_bounded-refine-fixture.mjs';

describe('engineer: a peer run, the owner gates and the hold of a recorded refine (medium)', () => {
  it('a pass that launched a run settles it from the result, releases the dispatch, and refuses a run of another workflow', async () => {
    const R = await bounded('engineer');
    const companions = await R.F.stubCompanions();
    try {
      await R.F.withRepo(async (dir) => {
        const D = R.drive(dir);
        const wf = R.F.createWorkflow(dir, 'refine');
        const id = D.start();
        const p = D.open(id);
        const runDir = await R.F.dispatched(R.F.launch(dir, wf, 'refine', 'refine-verify', 'refine-verify-aaaa', companions));
        const d = await D.passDir(cls([]));
        // A dispatch recorded for another workflow is refused, the pass left open.
        const foreign = await D.texts({ 'prompt.xml.run.json': '', 'prompt.xml.dispatch.json': { run_id: 'refine-verify-aaaa', workflow_path: '/elsewhere.md' } });
        writeFileSync(join(foreign, 'prompt.xml.run.json'), '');
        const other = D.settle(p, d, { DISPATCH_DIR: foreign, VERDICT: 'resolved', NO_RUN_REASON: '' });
        strictEqual(other.status, 1);
        match(other.stderr, /another workflow/);
        ok(R.runsOf(wf).open_run.open_pass);
        const given = { DISPATCH_DIR: runDir, DISPATCH_TEXT_DIR: runDir, VERDICT: 'resolved', NO_RUN_REASON: '' };
        let r = D.settle(p, d, given);
        strictEqual(r.status, 0, r.stderr);
        deepStrictEqual([R.runsOf(wf).open_run.last_pass.attempt.id, existsSync(runDir), existsSync(d), ((await R.fm(wf)).pending_ensemble ?? []).length], ['refine-verify-aaaa', false, true, 0]);
        // A rerun after the settle, its dispatch directory gone, writes nothing new.
        r = D.settle(p, d, given);
        strictEqual(r.status, 0, r.stderr);
        strictEqual(R.runsOf(wf).open_run.pass_count, 1);
        strictEqual((r = D.judge(id, p, d)).status, 0, r.stderr);
        strictEqual(JSON.parse(r.stdout.split('\n')[0]).outcome, 'complete');
        // No limit: the verb form closes the workflow.
        // The next step's arguments are checked first, then recorded.
        strictEqual((r = await D.finalize(id, {}, { 'next-step.json': { args: { nonsense: 1 } } })).status, 1);
        match(r.stderr, /would refuse next-step\.json/);
        strictEqual(R.count(wf, `### Refine run ${id} finalized`), 0);
        strictEqual((r = await D.finalize(id, {}, { 'next-step.json': { args: { request: 'the fixed files' }, rationale: null } })).status, 0, r.stderr);
        match(readFileSync(wf, 'utf8'), /the fixed files/);
        const f = await R.fm(wf);
        deepStrictEqual([f.terminal_marker, f.current_phase, f.next_step_kind, f.next_step_verb], [true, 'summary-complete', 'verb', 'critique']);
      });
    } finally { await rm(companions, { recursive: true, force: true }); }
  });

  it('a finding that recurs: fix now spends a pass; after pass 2 it grants the final one; a deferral writes its accepted entry', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      const wf = R.F.createWorkflow(dir, 'refine');
      const id = D.start();
      const recurs = cls([row('F1', 'blocker', { protected: 'recurring', changes_verdict: false })]);
      const answer = async (a, files = {}) => {
        const t = await D.texts({ 'resolution.txt': 'The owner answers.', ...files });
        return D.run('recurring', { TEXT_DIR: t, REFINE_RUN_ID: id, GATE_ID: R.capOf(wf).gate.id, ANSWER: a });
      };
      let r = D.judge(id, 'none', await D.texts({ 'classification.json': recurs }));
      strictEqual(r.status, 0, r.stderr);
      strictEqual(R.capOf(wf).gate.kind, 'recurring-finding');
      match(readFileSync(wf, 'utf8').split(`### Refine run ${id} entry`)[1], /"key": ?"F1"/, 'the entry classification is kept');
      strictEqual((r = await answer('fix-now')).status, 0, r.stderr);
      strictEqual((await D.pass(id, recurs)).judged.outcome, 'gate');
      strictEqual((r = await answer('fix-now')).status, 0, r.stderr);
      // Answered on that very pass: pass 2 opens without a second judgment.
      strictEqual((await D.pass(id, recurs)).judged.outcome, 'gate');
      strictEqual((r = await answer('fix-now')).status, 0, r.stderr);
      strictEqual(R.runsOf(wf).open_run.final_grant, 'open', 'the answer grants the final pass');
      const two = await D.pass(id, recurs);
      strictEqual(two.judged.outcome, 'gate');
      strictEqual(R.runsOf(wf).open_run.last_pass.final, true);
      const accepted = { upsert: [{ key: 'finding:F1', accepted: true, severity: 'MAJOR', statement: 'F1 stays.', effect: 'The retry is lost.', revisit: 'At the next release.' }], remove: [] };
      strictEqual((await answer('defer')).status === 0, false, 'a code deferral names its accepted entry');
      strictEqual((r = await answer('defer', { 'code-limits.json': accepted })).status, 0, r.stderr);
      // The same pass judged again, on the same classification, completes.
      r = D.judge(id, two.id, await D.texts({ 'classification.json': recurs }));
      strictEqual(r.status, 0, r.stderr);
      strictEqual(JSON.parse(r.stdout.split('\n')[0]).outcome, 'complete', r.stdout);
    });
  });

  it('a CRITICAL that recurs at the entry meets its gate first; deferred, it is judged again before a pass opens, and stays a blocker', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      const wf = R.F.createWorkflow(dir, 'refine');
      const id = D.start();
      const recurs = cls([row('F1', 'blocker', { severity: 'CRITICAL', protected: 'recurring' })]);
      const judge = async () => {
        const r = D.judge(id, 'none', await D.texts({ 'classification.json': recurs }));
        strictEqual(r.status, 0, r.stderr);
        return JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('{')));
      };
      // A classification the judgment refuses is never kept as the entry's.
      const refused = D.judge(id, 'none', await D.texts({ 'classification.json': cls([row('F1', 'blocker', { severity: 'HUGE' })]) }));
      deepStrictEqual([refused.status, R.count(wf, `### Refine run ${id} entry`)], [1, 0], refused.stderr);
      await judge();
      const gate = R.capOf(wf).gate;
      strictEqual(gate.kind, 'recurring-finding');
      const accepted = { upsert: [{ key: 'finding:F1', accepted: true, severity: 'CRITICAL', statement: 'F1 stays.', effect: 'The retry is lost.', revisit: 'At the next release.' }], remove: [] };
      D.good('recurring', { TEXT_DIR: await D.texts({ 'resolution.txt': 'Defer it.', 'code-limits.json': accepted }), REFINE_RUN_ID: id, GATE_ID: gate.id, ANSWER: 'defer' });
      const r = D.run('open', { REFINE_RUN_ID: id, RECRITIQUE_ONLY: 'false' });
      strictEqual(r.status, 1, r.stdout);
      match(r.stderr, /the entry after a deferral, has not been judged/);
      for (let n = 0; n < 2; n++) deepStrictEqual([(await judge()).outcome, R.count(wf, `### Refine run ${id} entry judged: continue`)], ['continue', 1]);
      // It closes by no pass: two that list nothing still end at the gate.
      await D.pass(id, cls([]));
      const last = await D.pass(id, cls([]));
      deepStrictEqual([last.judged.outcome, R.capOf(wf).gate.exits.includes('b')], ['gate', false]);
    });
  });

  it('exit (c) to decide routes the workflow there, and the finalize keeps the route', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      const wf = R.F.createWorkflow(dir, 'refine');
      const id = D.start();
      await D.pass(id, cls([row('F1', 'blocker', { fixable_by_pass: false })]));
      D.good('clear', { TEXT_DIR: await D.texts({ 'resolution.txt': 'Two directions.' }), REFINE_RUN_ID: id, GATE_ID: R.capOf(wf).gate.id, EXIT: 'c', ROUTE: 'decide' });
      strictEqual((await D.finalize(id)).status, 0);
      const f = await R.fm(wf);
      deepStrictEqual([R.runsOf(wf).last_ended.state, f.next_step_kind, f.next_step_verb, f.terminal_marker === true], ['incomplete', 'verb', 'decide', false]);
    });
  });

  it('exit (c) with a follow-up holds the workflow until the owner leaves it; another refine does not start', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      const wf = R.F.createWorkflow(dir, 'refine');
      const id = D.start();
      const open = cls([row('F1', 'blocker')]);
      await D.pass(id, open);
      await D.pass(id, open);
      const gate = R.capOf(wf).gate.id;
      const clear = async (values, files = {}) => D.run('clear', { TEXT_DIR: await D.texts({ 'resolution.txt': 'Stop here.', ...files }), REFINE_RUN_ID: id, GATE_ID: gate, ...values });
      let r = await clear({ EXIT: 'c', ROUTE: 'elsewhere' });
      match(r.stderr, /ROUTE is not/);
      r = await clear({ EXIT: 'c', ROUTE: 'follow-up' }, { 'follow-up.txt': 'Ask the platform team.' });
      strictEqual(r.status, 0, r.stderr);
      strictEqual(R.capOf(wf).hold !== null, true);
      strictEqual((r = await D.finalize(id)).status, 0, r.stderr);
      strictEqual((await R.fm(wf)).terminal_marker === true, false);
      strictEqual(D.run('start').status === 0, false, 'a held workflow starts no run');
      // Closed only on a clean tree: the commit command would refuse it, the
      // hold spent.
      r = D.run('hold', { TEXT_DIR: await D.texts({ 'note.txt': 'Commit it.' }), REFINE_RUN_ID: id, GATE_ID: gate, HOLD_TO: 'commit' });
      strictEqual(r.status, 1);
      match(r.stderr, /nothing to commit/);
      writeFileSync(join(dir, 'edited.txt'), 'x\n');
      r = D.run('hold', { TEXT_DIR: await D.texts({ 'note.txt': 'Drop it.' }), REFINE_RUN_ID: id, GATE_ID: gate, HOLD_TO: 'close' });
      strictEqual(r.status, 1);
      match(r.stderr, /working tree holds changes/);
      strictEqual(R.capOf(wf).hold !== null, true);
      execFileSync('git', ['add', 'edited.txt'], { cwd: dir });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'elsewhere'], { cwd: dir });
      r = D.run('hold', { TEXT_DIR: await D.texts({ 'note.txt': 'Drop it.' }), REFINE_RUN_ID: id, GATE_ID: gate, HOLD_TO: 'close' });
      strictEqual(r.status, 1);
      match(r.stderr, /HEAD is not the commit this workflow began on/);
      strictEqual(R.capOf(wf).hold !== null, true);
      r = D.run('hold', { TEXT_DIR: await D.texts({ 'note.txt': 'They agreed.' }), REFINE_RUN_ID: id, GATE_ID: gate, HOLD_TO: 'critique' });
      strictEqual(r.status, 0, r.stderr);
      deepStrictEqual([R.capOf(wf).hold, (await R.fm(wf)).next_step_verb], [null, 'critique']);
      strictEqual(D.run('start').status === 0, false, 'a new budget starts only through a new critique');
    });
  });

  it('a macro child: the stop at the gate closes the command operation and releases its directory', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      const wf = R.F.createWorkflow(dir, 'refine', { parent: true });
      const op = R.F.state('tmpdir-make', '--kind', 'op').trim();
      R.F.state('append', '--workflow-path', wf, '--host', 'codex', '--verb', 'refine', '--operation-dir', op, '--open-operation', 'verb', '--event', 'resumed');
      const id = D.start();
      // Stopped by the owner with the run open: the operation closes, so the
      // next command of the lane opens its own.
      D.good('stop', { OP_DIR: op });
      strictEqual(R.runsOf(wf).open_run.id, id);
      strictEqual(existsSync(op), false, 'the stop releases its directory');
      const next = R.F.state('tmpdir-make', '--kind', 'op').trim();
      R.F.state('append', '--workflow-path', wf, '--host', 'codex', '--verb', 'refine', '--operation-dir', next, '--open-operation', 'verb', '--event', 'resumed');
      await D.pass(id, cls([row('F1', 'blocker', { fixable_by_pass: false })]));
      deepStrictEqual(R.capOf(wf).gate.exits, ['c']);
      const r = await D.finalize(id, { OP_DIR: next });
      strictEqual(r.status, 0, r.stderr);
      const f = await R.fm(wf);
      // The release keeps the directory of an operation still open.
      deepStrictEqual([f.terminal_marker === true, f.awaiting_owner_gate, existsSync(next)], [false, 'refine-cap', false], r.stderr);
    });
  });
});
