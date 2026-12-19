// tests/persona-pipeline/test-bounded-refine-lifecycle-e2e.mjs
//
// ADR-0073 Decision 6 — the happy path of a /<persona>:start lifecycle's
// refine phase, end to end through the bounded refine reference's blocks, in
// every shell the runbook may run in (bash, and zsh when installed): the
// position, the run's start, a pass, its batch applied and confirmed once,
// its refine-verify settled, the judgment, and the lifecycle's finalize,
// which records the run and closes nothing. Large tier: one run per shell.
// The branches and refusals run once, in bash, in
// test-bounded-refine-lifecycle.mjs.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, strictEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { bounded, cls } from './_bounded-refine-fixture.mjs';
import { blocks } from './_verb-runbook-fixture.mjs';

const SHELLS = ['bash', 'zsh'].filter((sh) => spawnSync(sh, ['-c', 'true']).status === 0);

describe('engineer: a lifecycle refine phase, end to end (large)', () => {
  for (const shell of SHELLS) {
    it(`${shell}: one pass, one batch confirmation, the run complete, the lifecycle still open`, async () => {
      const R = await bounded('engineer');
      await R.F.withRepo(async (dir) => {
        // The lifecycle at its critique phase; the start command's own Phase 6
        // block makes it a refine at its refine phase.
        const wf = R.F.createWorkflow(dir, 'critique', { type: 'start' });
        const D = R.drive(dir, { shell });
        strictEqual(D.run('start').status, 1, 'no run before the refine phase');
        const startText = readFileSync(R.F.P.path('commands/start.md'), 'utf8');
        const phase6 = blocks(startText.slice(startText.indexOf('## Phase 6 — Resolve (refine)'), startText.indexOf('## Phase 7')))[0];
        const entered = R.F.runBlock(shell, dir, phase6);
        strictEqual(entered.status, 0, entered.stderr);
        const before = await R.fm(wf);
        deepStrictEqual([before.verb, before.current_phase], ['refine', 'phase-6-resolve']);
        match(D.good('position').stdout, /^MODE=lifecycle$/m);
        const id = D.start();
        const p = D.open(id);
        const { decided } = await D.batch(p, [{ id: 'F1' }], {
          edit: () => writeFileSync(join(dir, 'README.md'), '# r, fixed\n'),
        });
        strictEqual(D.json(decided).batch.state, 'accepted');
        const d = await D.passDir(cls([]));
        const s = D.settle(p, d);
        strictEqual(s.status, 0, s.stderr);
        const j = D.judge(id, p, d);
        strictEqual(j.status, 0, j.stderr);
        strictEqual(R.runsOf(wf).last_ended?.state, 'complete');
        const fin = await D.lifecycleFinalize(id);
        strictEqual(fin.status, 0, fin.stderr);
        match(fin.stdout, new RegExp(`^ENDED=complete ${id} finalized$`, 'm'));
        const after = await R.fm(wf);
        // The lifecycle's own terminal write comes later: nothing closed here.
        deepStrictEqual([after.terminal_marker === true, after.verb, after.current_phase], [false, 'refine', before.current_phase]);
        strictEqual(R.count(wf, `### Refine run ${id} finalized`), 1);
        strictEqual(readFileSync(join(dir, 'README.md'), 'utf8'), '# r, fixed\n');
      });
    });
  }
});
