// ADR-0067 Decision 4, item 5 (SR, U7c, U7d, C146): /orchestrator:finalize
// and :abort (Phases 0-3, one shell), their Codex mirrors (Phases 0-3, one
// block in one shell call) and /orchestrator:resume's archive block (run after
// the agent confirmed) join the macro lock before their first write and
// release it on every exit.
//
// The branches and refusals, each once, in bash (the standard test shape).
// The happy paths, end to end in every shell the runbooks may run in, are in
// test-admission-runbooks-e2e.mjs (the large tier).

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, strictEqual } from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileTmpDirs } from '../_tmp.mjs';
import { SH, closeBlock, closeFixture, phases, resumeArchiveBlock, withTyped } from './_admission-runbooks-fixture.mjs';

const makeDir = fileTmpDirs();
const shell = SH;

describe('/orchestrator:finalize, :abort and :resume archive join the macro lock before their first write (ADR-0067 Decision 4, item 5)', () => {
  const f = closeFixture(makeDir);

  for (const [name, status, phase] of [['finalize', 'deferred', 'finalized'], ['abort', 'abandoned', 'aborted']]) {
    it(`${name}.md (${shell}): a session holding the macro lock refuses before the first write; free, it closes the macro and releases`, async () => {
      const script = phases(name, '## Phase 4');
      const other = f.holdAsSession();
      const refused = f.runIn(shell, withTyped(script, `--workflow=${f.macroId}`));
      strictEqual(refused.status, 1, refused.stdout);
      match(refused.stderr, new RegExp(`an interactive session holds .*/orchestrator:done, .*host codex, .*admission ${other}`));
      strictEqual((await f.macro()).frontmatter.plan.subtasks[0].status, 'pending', 'nothing written');
      deepStrictEqual(f.sessionEntries(), [`s-${other}.json`]);
      f.release(other, f.main);
      const closed = f.runIn(shell, withTyped(script, `--workflow=${f.macroId}`));
      strictEqual(closed.status, 0, closed.stderr);
      const after = (await f.macro()).frontmatter;
      deepStrictEqual([after.plan.subtasks[0].status, after.current_phase, after.terminal_marker], [status, phase, true]);
      deepStrictEqual(f.sessionEntries(), [], 'released after the last write');
    });

    it(`${name}.md: a step that fails after the first write releases the admission`, { skip: f.asRoot && 'root reads any file' }, async () => {
      const home = join(f.lane, '.agentic-plugins/state/engineer/workflows');
      mkdirSync(home, { recursive: true });
      const unreadable = join(home, 'compose-20261008T000000Z-0bad00.md');
      writeFileSync(unreadable, '---\nworkflow_id: "x"\n---\n');
      execFileSync('chmod', ['000', unreadable]);
      const r = f.runIn(shell, withTyped(phases(name, '## Phase 4'), `--workflow=${f.macroId}`));
      strictEqual(r.status, 1, r.stdout);
      match(r.stderr, /Step 2 did not archive every engineer child/);
      strictEqual((await f.macro()).frontmatter.plan.subtasks[0].status, status, 'Phase 1 wrote');
      deepStrictEqual(f.sessionEntries(), [], 'released on that exit');
    });

    // C146 — the Codex mirror runs Phases 0-3 as one block in one shell call:
    // nothing is carried by hand (no ADMISSION, MACRO_ID or MACRO_PATH), and
    // the trap of the call that joined releases the admission on every exit.
    it(`${name} (Codex mirror): one block joins, refuses beside a session holding the macro lock, and free, closes the macro and releases`, async () => {
      const block = closeBlock(name);
      // Held from the join to the last write: the one release is the trap's,
      // set right after the join, and nothing between it and set-terminal
      // releases the admission or replaces the trap (a release after the bulk
      // write would pass every check made after the block exits).
      const trapAt = block.indexOf("\ntrap 'release_admission' EXIT\n");
      const joinAt = block.indexOf('admission join');
      const terminalAt = block.indexOf('set-terminal');
      ok(joinAt > 0 && trapAt > joinAt && terminalAt > trapAt, 'join, then the trap, then set-terminal');
      strictEqual(block.split('admission release').length - 1, 1, 'one admission release, the trap function\'s');
      ok(block.indexOf('admission release') < trapAt, 'the release is inside the function the trap names');
      const held = block.slice(trapAt + 1, terminalAt);
      ok(!/admission release|release_admission\b(?! EXIT)|\btrap\b/.test(held.replace("trap 'release_admission' EXIT", '')), 'nothing releases or re-traps before set-terminal');
      const other = f.holdAsSession();
      const refused = f.runIn(shell, withTyped(block, `--workflow=${f.macroId}`));
      strictEqual(refused.status, 1, refused.stdout);
      match(refused.stderr, new RegExp(`an interactive session holds .*/orchestrator:done, .*admission ${other}`));
      strictEqual((await f.macro()).frontmatter.plan.subtasks[0].status, 'pending', 'nothing written');
      deepStrictEqual(f.sessionEntries(), [`s-${other}.json`]);
      f.release(other, f.main);
      const closed = f.runIn(shell, withTyped(block, `--workflow=${f.macroId}`));
      strictEqual(closed.status, 0, closed.stderr);
      const fm = (await f.macro()).frontmatter;
      deepStrictEqual([fm.plan.subtasks[0].status, fm.current_phase, fm.terminal_marker], [status, phase, true]);
      deepStrictEqual(f.sessionEntries(), [], 'released after the last write');
    });

    it(`${name} (Codex mirror): an active child is detached before the macro is marked terminal`, async () => {
      const child = f.child();
      ok(existsSync(child), child);
      const r = f.runIn(shell, withTyped(closeBlock(name), `--workflow=${f.macroId}`));
      strictEqual(r.status, 0, r.stderr);
      match(r.stdout, /mid-flight child detached: compose-/);
      ok(!existsSync(child), 'the child left the active home');
      const fm = (await f.macro()).frontmatter;
      deepStrictEqual([fm.plan.subtasks[0].status, fm.terminal_marker], [status, true]);
      deepStrictEqual(f.sessionEntries(), [], 'released after the last write');
    });

    it(`${name} (Codex mirror): a failure after the bulk write releases the admission; a retry rejoins and rescans before the marker`, { skip: f.asRoot && 'root reads any file' }, async () => {
      const home = join(f.lane, '.agentic-plugins/state/engineer/workflows');
      mkdirSync(home, { recursive: true });
      const unreadable = join(home, 'compose-20261008T000000Z-0bad00.md');
      writeFileSync(unreadable, '---\nworkflow_id: "x"\n---\n');
      execFileSync('chmod', ['000', unreadable]);
      const failed = f.runIn(shell, withTyped(closeBlock(name), `--workflow=${f.macroId}`));
      strictEqual(failed.status, 1, failed.stdout);
      match(failed.stderr, /Step 2 did not archive every engineer child/);
      const mid = (await f.macro()).frontmatter;
      deepStrictEqual([mid.plan.subtasks[0].status, mid.terminal_marker ?? null], [status, null], 'Phase 1 wrote; the marker did not');
      deepStrictEqual(f.sessionEntries(), [], 'released on that exit');
      // The retry: the cause fixed, and a child that appeared since, which the
      // rescan must detach before the marker is set.
      rmSync(unreadable);
      const child = f.child();
      const retried = f.runIn(shell, withTyped(closeBlock(name), `--workflow=${f.macroId}`));
      strictEqual(retried.status, 0, retried.stderr);
      match(retried.stdout, /mid-flight child detached: compose-/);
      ok(!existsSync(child), 'the rescan detached the new child');
      deepStrictEqual([(await f.macro()).frontmatter.terminal_marker, f.sessionEntries()], [true, []], 'terminal, and released');
    });
  }

  it(`resume.md (${shell}): the archive refuses while a session holds the macro lock; free, it archives and releases`, async () => {
    const block = resumeArchiveBlock();
    const other = f.holdAsSession();
    const refused = f.runIn(shell, block, { WORKFLOW: f.macroPath, REPO_ROOT: f.lane });
    strictEqual(refused.status, 1, refused.stdout);
    match(refused.stderr, /an interactive session holds/);
    ok(existsSync(f.macroPath), 'nothing archived');
    f.release(other, f.main);
    const archived = f.runIn(shell, block, { WORKFLOW: f.macroPath, REPO_ROOT: f.lane });
    strictEqual(archived.status, 0, archived.stderr);
    ok(!existsSync(f.macroPath), 'archived');
    deepStrictEqual(f.sessionEntries(), [], 'released after the archive');
  });
});
