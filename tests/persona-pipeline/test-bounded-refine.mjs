// tests/persona-pipeline/test-bounded-refine.mjs
//
// The recorded passes of a standalone refine (ADR-0073 Decisions 1 to 5), as
// the generated reference gives them to both hosts
// (core/skills/_shared/references/bounded-refine.md): its blocks run as written,
// in bash, against temporary repositories with the persona's real scripts.
// Each main path and refusal named below runs in one persona that has it; the
// writers' own branches are their suites' (test-refine-cap.mjs, test-refine-runs*.mjs).
// Here: the reference itself, a whole run to its commit, and what refuses.

import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { strictEqual, ok, deepStrictEqual, match, doesNotMatch } from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { PERSONAS, AUTOPILOT_RUN_ID, MACRO, blocks, section } from './_verb-runbook-fixture.mjs';
import { BLOCKS, REF, bounded, cls, row } from './_bounded-refine-fixture.mjs';

for (const persona of PERSONAS) {
  describe(`${persona}: the bounded refine reference (small)`, () => {
    it('holds each block once, a verdict section of its own, and no lifecycle batch', async () => {
      const R = await bounded(persona);
      const only = { codeLimits: R.F.commitOn, stop: R.F.dispatchOn };
      for (const name of Object.keys(BLOCKS)) {
        if (only[name] ?? true) R.named(name);
        else strictEqual(blocks(R.text).some((b) => b.includes(BLOCKS[name])), false, name);
      }
      const own = section(R.text, '## What changes the verdict');
      for (const m of own.matchAll(/```json\n([\s\S]*?)```/g)) JSON.parse(m[1]);
      ok((own.match(/```json/g) ?? []).length >= 1, 'a classification example');
      // The batch is the lifecycle's only (ADR-0073 Decision 6): its § The
      // batch holds every call of it, and a standalone refine keeps its
      // confirmation of each change.
      const batchSection = section(R.text, '## The batch (a lifecycle)');
      strictEqual((R.text.match(/refine-batch/g) ?? []).length, (batchSection.match(/refine-batch/g) ?? []).length, 'refine-batch outside § The batch');
      ok((batchSection.match(/refine-batch/g) ?? []).length >= 5, 'the five batch actions');
      for (const p of ['core/skills/refine/SKILL.md', 'commands/refine.md']) doesNotMatch(readFileSync(R.F.P.path(p), 'utf8'), /refine-batch/, p);
    });

    it('every example classification is one the writer accepts', async () => {
      const R = await bounded(persona);
      const C = await import(`${R.F.P.path('scripts/lib/refine-cap.mjs')}`);
      const { declaration } = await import('./_personas.mjs');
      for (const m of section(R.text, '## What changes the verdict').matchAll(/```json\n([\s\S]*?)```/g)) ok(C.checkClassification(JSON.parse(m[1]), { persona, commitSurface: declaration(persona).capabilities.commit_surface === true }));
    });
  });
}

describe('engineer: the recorded refine of a code change (medium)', () => {
  it('two passes, the gate, one final pass, its limits and checks, and a commit next; each rerun counts once', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      match(D.good('position').stdout, /^MODE=no-workflow$/m);
      const wf = R.F.createWorkflow(dir, 'critique');
      match(D.good('position').stdout, /^MODE=recorded$/m);
      // Nothing is settled or finalized before a run starts.
      let r = await D.finalize('rr-none');
      strictEqual(r.status, 1, r.stdout);
      const id = D.start();
      strictEqual(D.start(), id, 'a second start resumes the open run');
      deepStrictEqual([(await R.fm(wf)).verb, R.runsOf(wf).runs], ['refine', 1]);

      // Pass 1: opened, settled twice, and no pass 2 before its judgment.
      const p1 = D.open(id);
      const d1 = await D.passDir(cls([row('F1', 'blocker'), row('F2', 'deferrable')]));
      r = D.settle(p1, d1, { NO_RUN_REASON: '' });
      strictEqual(r.status, 1);
      match(r.stderr, /both empty/);
      r = await D.finalize(id);
      match(r.stderr, /still open/);
      for (let n = 0; n < 2; n++) strictEqual((r = D.settle(p1, d1)).status, 0, r.stderr);
      deepStrictEqual([R.runsOf(wf).open_run.pass_count, R.count(wf, `### Refine pass ${p1} settled`)], [1, 1]);
      r = D.run('open', { REFINE_RUN_ID: id, RECRITIQUE_ONLY: 'false' });
      strictEqual(r.status, 1);
      match(r.stderr, /has not been judged/);
      strictEqual((r = D.judge(id, p1, d1)).status, 0, r.stderr);
      strictEqual(existsSync(d1), false, 'the judgment releases the pass directory');
      // A judgment made again, from the classification the note keeps.
      const again = await D.passDir(cls([row('F1', 'blocker'), row('F2', 'deferrable')]));
      strictEqual((r = D.judge(id, p1, again)).status, 0, r.stderr);
      strictEqual(R.count(wf, `### Refine pass ${p1} judged: continue`), 1);

      // Pass 2 leaves the blocker open: the gate, and no third pass.
      const two = await D.pass(id, cls([row('F1', 'blocker'), row('F2', 'deferrable')]));
      strictEqual(two.judged.outcome, 'gate');
      const gate = R.capOf(wf).gate;
      deepStrictEqual([gate.kind, gate.exits.includes('a')], ['refine-cap', true]);
      r = D.run('open', { REFINE_RUN_ID: id, RECRITIQUE_ONLY: 'false' });
      strictEqual(r.status, 1, 'no pass opens past the gate');
      // The stop: a note, no terminal write, the gate kept.
      for (let n = 0; n < 2; n++) strictEqual((r = await D.finalize(id)).status, 0, r.stderr);
      let f = await R.fm(wf);
      deepStrictEqual([f.terminal_marker === true, f.next_step_kind, f.awaiting_owner_gate, R.count(wf, `### Refine run ${id} at gate`)], [false, 'owner-decision', 'refine-cap', 1]);
      match(D.good('position').stdout, /^owner_gate=refine-cap$/m);

      const words = await D.texts({ 'resolution.txt': 'One more pass; it\'s "fine" $(touch pwned)' });
      D.good('clear', { TEXT_DIR: words, REFINE_RUN_ID: id, GATE_ID: gate.id, EXIT: 'a' });
      deepStrictEqual([existsSync(words), existsSync(join(dir, 'pwned'))], [false, false]);

      // The final pass: limits, then the check, then the judgment completes.
      const p3 = D.open(id);
      const last = await D.passDir(cls([row('F2', 'deferrable')], { required_checks: ['unit-tests'] }));
      strictEqual((r = D.settle(p3, last)).status, 0, r.stderr);
      strictEqual(R.runsOf(wf).open_run.last_pass.final, true);
      const lim = await D.texts({ 'code-limits.json': { upsert: [{ key: 'finding:F2', severity: 'MAJOR', statement: 'F2 stays.', why: 'It changes no verdict.', revisit: 'When it does.' }], remove: [] } });
      D.good('codeLimits', { TEXT_DIR: lim, REFINE_RUN_ID: id });
      D.good('check', { REFINE_RUN_ID: id, CHECK_NAME: 'unit-tests', CHECK_RESULT: 'passed' });
      r = D.judge(id, p3, last);
      strictEqual(r.status, 0, r.stderr);
      strictEqual(JSON.parse(r.stdout.split('\n')[0]).outcome, 'complete', r.stdout);
      // Complete and not finalized: the position says so, and no other run is.
      match(D.good('position').stdout, /^finalize_due=yes$/m);
      strictEqual((await D.finalize('rr-20261216T000000Z-aaaaaa')).status, 1);
      // Another verb took the workflow over and closed it in between.
      R.F.state('append', '--workflow-path', wf, '--host', 'codex', '--verb', 'critique', '--event', 'resumed');
      // A limit listed: the commit is next, whatever the agent chose.
      r = await D.finalize(id, {}, { 'next-step.json': { args: {}, rationale: null } });
      strictEqual(r.status, 0, r.stderr);
      f = await R.fm(wf);
      deepStrictEqual([f.next_step_kind, f.terminal_marker === true, R.count(wf, `### Refine run ${id} finalized`)], ['commit', false, 1]);
      match(readFileSync(wf, 'utf8').split(`### Refine run ${id} finalized`)[1], /F2 stays\./, 'the run note lists the limit');
      match(f.next_action, /^Commit the change/);
      // Interrupted before that last write, or run again: the same finalize,
      // never a run with a new budget.
      match(D.good('position').stdout, /^finalize_due=yes$/m);
      strictEqual((r = await D.finalize(id)).status, 0, r.stderr);
      deepStrictEqual([R.count(wf, `### Refine run ${id} finalized`), R.runsOf(wf).runs, (await R.fm(wf)).next_step_kind], [1, 1, 'commit']);
      // Claude's resume clears the next step: still the same finalize, until a
      // critique has run since.
      R.F.state('append', '--workflow-path', wf, '--host', 'claude', '--verb', 'refine', '--current-phase', 'phase-0-resume', '--clear-next-step', 'true', '--event', 'resumed');
      strictEqual((await R.fm(wf)).next_step_kind ?? null, null);
      match(D.good('position', { HOST: 'claude' }).stdout, /^finalize_due=yes$/m);
      strictEqual(R.runsOf(wf).last_ended.critique_since, false);
      // Another verb that took the workflow over changes nothing of it; a
      // critique that completed does, and the next refine starts a run.
      R.F.state('append', '--workflow-path', wf, '--host', 'claude', '--verb', 'critique', '--event', 'updated');
      match(D.good('position').stdout, /^finalize_due=yes$/m);
      const ended = Date.parse(R.runsOf(wf).last_ended.ended_at);
      while (Date.now() < ended + 1100) await new Promise((res) => setTimeout(res, 100));
      execFileSync('node', [R.F.PEER_RUNNER, 'settle', '--repo-root', dir, '--workflow-path', wf, '--host', 'claude', '--phase', 'critique', '--run-id', '', '--verdict', 'agreed', '--summary', 'fine', '--ensemble-type', 'review', '--no-run-reason', 'local-only', '--attempt-key', 'k'], { cwd: dir, stdio: 'pipe' });
      strictEqual(R.runsOf(wf).last_ended.critique_since, true);
      match(D.good('position').stdout, /^finalize_due=no$/m);
      // Also for a run interrupted before its finalize note: what the owner
      // chose after the critique is the newer decision.
      const kept = readFileSync(wf, 'utf8');
      writeFileSync(wf, kept.replaceAll(`### Refine run ${id} finalized`, 'taken out'));
      match(D.good('position').stdout, /^finalize_due=no$/m);
      writeFileSync(wf, kept);
      // A marker an earlier verb left is cleared with the start.
      R.F.state('set-terminal', '--workflow-path', wf, '--host', 'claude', '--terminal-phase', 'summary-complete', '--next-action', 'x');
      strictEqual(D.start() === id, false);
      strictEqual((await R.fm(wf)).terminal_marker === true, false);
    });
  });

  it('a classification the judgment would refuse is not settled, and the pass stays open', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      const wf = R.F.createWorkflow(dir, 'refine');
      const p = D.open(D.start());
      const before = readFileSync(wf, 'utf8');
      for (const bad of [cls([], { required_checks: Array.from({ length: 17 }, (_, i) => `c${i}`) }), { ...cls([]), required_checks: undefined }]) {
        const r = D.settle(p, await D.passDir(bad));
        strictEqual(r.status, 1, r.stdout);
        match(r.stderr, /would refuse classification\.json/);
      }
      strictEqual(readFileSync(wf, 'utf8'), before);
    });
  });

  it('after a commit that stopped, a Codex refine starts; on Claude only Phase 0 moves the workflow on', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      const wf = R.F.createWorkflow(dir, 'refine');
      const stopped = () => R.F.state('append', '--workflow-path', wf, '--host', 'codex', '--current-phase', 'phase-7-commit', '--event', 'updated');
      stopped();
      const r = D.run('start', { HOST: 'claude' });
      strictEqual(r.status === 0, false);
      match(r.stderr, /a commit of this workflow is in progress/);
      strictEqual(R.runsOf(wf).state, 'absent');
      ok(D.start());
      // Claude's order: the position, Phase 0's write, the start, one pass.
      R.F.archive(dir, wf);
      const next = R.F.createWorkflow(dir, 'critique');
      match(D.good('position', { HOST: 'claude' }).stdout, /^MODE=recorded$/m);
      R.F.state('append', '--workflow-path', next, '--host', 'claude', '--verb', 'refine', '--current-phase', 'phase-0-resume', '--clear-next-step', 'true', '--event', 'resumed');
      const id = D.json(D.good('start', { HOST: 'claude' })).run.id;
      strictEqual(D.json(D.good('open', { HOST: 'claude', REFINE_RUN_ID: id, RECRITIQUE_ONLY: 'false' })).pass.id, `${id}.p1`);
    });
  });

  it('a commit that stopped between two passes is shown, and on Codex the start resumes the same run', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      const wf = R.F.createWorkflow(dir, 'refine');
      const id = D.start();
      await D.pass(id, cls([row('F1', 'blocker')]));
      R.F.state('append', '--workflow-path', wf, '--host', 'codex', '--current-phase', 'phase-7-commit', '--event', 'updated');
      match(D.good('position').stdout, /^phase=phase-7-commit$/m);
      strictEqual(D.start(), id);
      strictEqual(D.open(id), `${id}.p2`);
    });
  });

  it('a lifecycle records its run at its refine phase only; an autopilot run keeps its own settlement', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      // A lifecycle not at its refine phase: its phase block comes first.
      const early = R.F.createWorkflow(dir, 'critique', { type: 'start' });
      match(D.good('position').stdout, /^MODE=lifecycle$/m);
      const refused = D.run('start');
      strictEqual(refused.status, 1);
      match(refused.stderr, /not at its refine phase/);
      strictEqual(R.runsOf(early).state, 'absent');
      R.F.archive(dir, early);
      // At it, the run starts, and the start leaves the lifecycle's phase.
      const wf = R.F.createWorkflow(dir, 'refine', { type: 'start' });
      const phase = (await R.fm(wf)).current_phase;
      D.start();
      deepStrictEqual([R.runsOf(wf).state, (await R.fm(wf)).current_phase], ['ok', phase]);
      R.F.archive(dir, wf);
      const child = R.F.createWorkflow(dir, 'refine', { parent: MACRO });
      const env = { AGENTIC_AUTOPILOT: AUTOPILOT_RUN_ID };
      match(D.good('position', { HOST: 'claude' }, env).stdout, /^MODE=autopilot$/m);
      strictEqual(D.run('start', { HOST: 'claude' }, env).status, 1);
      strictEqual(R.runsOf(child).state, 'absent');
      // As the writers read it: no autopilot on Codex, nor by a malformed id.
      match(D.good('position', {}, env).stdout, /^MODE=recorded$/m);
      match(D.good('position', { HOST: 'claude' }, { AGENTIC_AUTOPILOT: 'autopilot-x' }).stdout, /^MODE=recorded$/m);
    });
  });

  it('an unfilled value stops a block before its first write', async () => {
    const R = await bounded('engineer');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      const wf = R.F.createWorkflow(dir, 'refine');
      const before = readFileSync(wf, 'utf8');
      for (const name of ['open', 'settle', 'check', 'codeLimits', 'documentLimits', 'accepted', 'judge', 'recurring', 'clear', 'hold', 'finalize',
        'batchBegin', 'batchRow', 'batchPresent', 'batchDecide', 'batchRollback', 'lifecycleFinalize']) {
        const r = D.run(name);
        strictEqual(r.status, 1, `${name}: ${r.stdout}`);
        match(r.stderr, /not filled in|is not true or false/, name);
      }
      strictEqual(readFileSync(wf, 'utf8'), before);
    });
  });
});

describe('finish-verb on a refine whose run is open (medium)', () => {
  it('refuses the terminal write, and another verb that took the workflow over closes it', async () => {
    const R = await bounded('founder');
    await R.F.withRepo(async (dir) => {
      const D = R.drive(dir);
      const wf = R.F.createWorkflow(dir, 'refine');
      D.start();
      const close = () => R.F.state('finish-verb', '--workflow-path', wf, '--host', 'codex', '--next-action', 'x', '--next-step-kind', 'done', '--next-step-confidence', 'HIGH');
      const before = readFileSync(wf, 'utf8');
      let err = null;
      try { close(); } catch (e) { err = e; }
      match(String(err?.stderr), /refine run rr-\S+ is open/);
      strictEqual(readFileSync(wf, 'utf8'), before);
      R.F.state('append', '--workflow-path', wf, '--host', 'codex', '--verb', 'critique', '--event', 'resumed');
      close();
      strictEqual((await R.fm(wf)).terminal_marker, true);
    });
  });
});
