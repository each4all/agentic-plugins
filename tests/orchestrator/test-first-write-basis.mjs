// ADR-0074 Decision 5, item 2 (C1) — a continued transition's first write of
// a macro compares the revision and publication digest its check read, under
// the macro's lock, before anything changes: subtask-update and set-terminal,
// and basis-check, the read-only check next runs after its admission join.
// Moved is a refusal with nothing written (exit 11 and the JSON refusal on
// the CLI); held, the result says it compared. Small: in process, and the CLI
// for its own branches.

import { describe, it } from 'node:test';
import { deepStrictEqual, ok, rejects, strictEqual } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { tmpDir } from '../_tmp.mjs';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
const STATE = resolve(REPO_ROOT, 'plugins/orchestrator/scripts/state.mjs');
const S = await import(STATE);
const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_')));

async function macro(t) {
  const repoRoot = tmpDir(t, 'orchestrator-basis-');
  const g = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', env: { ...noEnv(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
  g('init', '-q', '-b', 'main');
  writeFileSync(join(repoRoot, 'a.txt'), 'a\n');
  g('add', 'a.txt');
  g('commit', '-q', '-m', 'base');
  await S.createWorkflow({ repoRoot, verb: 'plan', host: 'claude', gitBaseline: { branch: 'macro/x', head: g('rev-parse', 'HEAD'), status_digest: '' }, originalRequest: 'basis' });
  const [workflowPath] = await S.listWorkflowFiles(repoRoot);
  await S.setPlan({ workflowPath, host: 'claude', subtasks: [{ id: 'T1', label: 'one', branch: 'feat/one', blocked_by: [], status: 'pending', verb: 'compose', profile: 'code', topic: 't' }] });
  return { repoRoot, workflowPath };
}
const basisOf = (w) => {
  const { frontmatter, body } = S.parseWorkflowFile(readFileSync(w, 'utf8'));
  return { revision: frontmatter.revision ?? 0, digest: S.publicationDigest(frontmatter, body) };
};
const cli = (cwd, ...args) => spawnSync(process.execPath, [STATE, ...args], { cwd, encoding: 'utf8', env: noEnv() });

describe('orchestrator: the first write\'s basis on a macro (ADR-0074 Decision 5, item 2)', () => {
  it('subtask-update writes when the basis holds and refuses, writing nothing, when it moved', async (t) => {
    const { workflowPath } = await macro(t);
    const checked = basisOf(workflowPath);
    const r = await S.updateSubtask({ workflowPath, subtaskId: 'T1', host: 'claude', status: 'in_progress', basis: checked });
    strictEqual(r.basisChecked, true);
    const before = readFileSync(workflowPath);
    await rejects(S.updateSubtask({ workflowPath, subtaskId: 'T1', host: 'claude', engineerWorkflowId: 'compose-1', basis: checked }),
      (err) => err instanceof S.BasisMovedError && err.detail.revision_now === checked.revision + 1);
    deepStrictEqual(readFileSync(workflowPath), before);
    // An older writer's edit that leaves the revision: the digest half.
    const now = basisOf(workflowPath);
    writeFileSync(workflowPath, readFileSync(workflowPath, 'utf8').replace(/\n$/, '\nan edit no revision recorded\n'));
    await rejects(S.updateSubtask({ workflowPath, subtaskId: 'T1', host: 'claude', engineerWorkflowId: 'compose-1', basis: now }),
      (err) => err instanceof S.BasisMovedError && err.detail.digest_moved === true);
    await rejects(S.updateSubtask({ workflowPath, subtaskId: 'T1', host: 'claude', engineerWorkflowId: 'compose-1', basis: { revision: now.revision } }), /go together/);
  });

  it('set-terminal compares it; basis-check reads it under the lock and writes nothing', async (t) => {
    const { workflowPath } = await macro(t);
    const stale = basisOf(workflowPath);
    await S.updateSubtask({ workflowPath, subtaskId: 'T1', host: 'claude', status: 'in_progress' });
    const before = readFileSync(workflowPath);
    await rejects(S.checkMacroBasis({ workflowPath, basis: stale }), S.BasisMovedError);
    await rejects(S.setMacroTerminal({ workflowPath, host: 'claude', terminalPhase: 'finalized', basis: stale }), S.BasisMovedError);
    deepStrictEqual(readFileSync(workflowPath), before);
    const now = basisOf(workflowPath);
    deepStrictEqual(await S.checkMacroBasis({ workflowPath, basis: now }), { basis_checked: true, revision: now.revision });
    deepStrictEqual(readFileSync(workflowPath), before);
    strictEqual((await S.setMacroTerminal({ workflowPath, host: 'claude', terminalPhase: 'finalized', terminalMarker: false, basis: now })).basisChecked, true);
  });

  it('the CLI: basis_checked when it held, the JSON refusal and exit 11 when it moved, a repeated half refused', async (t) => {
    const { repoRoot, workflowPath } = await macro(t);
    const b = basisOf(workflowPath);
    const expect = ['--expect-revision', String(b.revision), '--expect-digest', b.digest];
    const check = cli(repoRoot, 'basis-check', '--workflow-path', workflowPath, ...expect);
    strictEqual(check.status, 0, check.stderr);
    const update = cli(repoRoot, 'subtask-update', '--workflow-path', workflowPath, '--host', 'claude', '--subtask-id', 'T1', '--status', 'in_progress', ...expect);
    strictEqual(update.status, 0, update.stderr);
    strictEqual(JSON.parse(update.stdout).basis_checked, true);
    const moved = cli(repoRoot, 'basis-check', '--workflow-path', workflowPath, ...expect);
    strictEqual(moved.status, 11, moved.stderr);
    deepStrictEqual(JSON.parse(moved.stdout), { refused: 'basis-moved', revision_read: b.revision, revision_now: b.revision + 1, digest_moved: true, workflow_path: workflowPath });
    const twice = cli(repoRoot, 'basis-check', '--workflow-path', workflowPath, ...expect, '--expect-digest', b.digest);
    ok(twice.status !== 0 && /given more than once/.test(twice.stderr), twice.stderr);
  });
});
