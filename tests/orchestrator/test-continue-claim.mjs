// ADR-0074 Decision 4, item 3 (implementation note of 2026-12-09, B2): the
// continued-step claim on a macro, through the function the orchestrator's
// CLI calls (continueClaim), with the level, the executor and its liveness as
// seams. Medium: a temporary git checkout. The reducer's rules are held by
// tests/persona-pipeline/test-continue-claim-records.mjs on the canonical
// library, which the orchestrator copies byte for byte (held here).

import { describe, it } from 'node:test';
import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { tmpDir } from '../_tmp.mjs';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
const STATE_PATH = resolve(REPO_ROOT, 'plugins/orchestrator/scripts/state.mjs');
const S = await import(STATE_PATH);
const KEY = 'continue_claim';
const NOW = new Date('2026-12-09T05:00:00Z');
const fp = (starttime) => ({ kind: 'linux_proc_starttime', starttime, command: 'claude', clock: null });
const ME = { host: 'claude', session: 'sess-me', pid: 4242, fingerprint: fp('100') };
const THEM = { host: 'claude', session: 'sess-them', pid: 5151, fingerprint: fp('200') };
const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_')));
const level = (stepBudget = 3) => async () => ({ level: 'local', reason: null, detail: null, stepBudget });
const as = (executor) => async () => ({ ok: true, executor });

async function macro(t) {
  const repoRoot = tmpDir(t, 'orchestrator-claim-');
  const g = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', env: { ...noEnv(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
  g('init', '-q', '-b', 'main');
  await writeFile(join(repoRoot, 'a.txt'), 'a\n');
  g('add', 'a.txt');
  g('commit', '-q', '-m', 'base');
  await S.createWorkflow({ repoRoot, verb: 'plan', host: 'claude', gitBaseline: { branch: 'macro/x', head: g('rev-parse', 'HEAD'), status_digest: '' }, originalRequest: 'claim' });
  const [workflowPath] = await S.listWorkflowFiles(repoRoot);
  return { repoRoot, workflowPath };
}
const read = async (w) => S.parseWorkflowFile(await readFile(w, 'utf8'));

describe('orchestrator: continue-claim on a macro (ADR-0074 Decision 4, item 3)', () => {
  it('the orchestrator copies of the claim and level libraries are the canonical files (hand mirror)', async () => {
    for (const lib of ['continue-claim.mjs', 'continuation-level.mjs']) {
      strictEqual(
        await readFile(resolve(REPO_ROOT, 'plugins/orchestrator/scripts/lib', lib), 'utf8'),
        await readFile(resolve(REPO_ROOT, 'persona-pipeline/files/scripts/lib', lib), 'utf8'),
        lib,
      );
    }
  });

  it('takes, holds and releases the claim on any branch of the macro; the claim changes nothing the macro publishes', async (t) => {
    const c = await macro(t);
    const claim = (over) => S.continueClaim({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, env: noEnv(), now: NOW, resolveLevel: level(), executorOf: as(ME), livenessOf: async () => 'live', ...over });
    const before = await read(c.workflowPath);
    const basis = { expectRevision: before.frontmatter.revision, expectDigest: S.publicationDigest(before.frontmatter, before.body) };
    const taken = await claim({ op: 'take', transition: 'next', ...basis });
    strictEqual(taken.state, 'claimed', JSON.stringify(taken));
    const after = await read(c.workflowPath);
    deepStrictEqual([after.frontmatter.revision, taken.revision], [before.frontmatter.revision + 1, before.frontmatter.revision + 1]);
    strictEqual(S.publicationDigest(after.frontmatter, after.body), basis.expectDigest);
    strictEqual((await claim({ op: 'take', transition: 'next', ...basis, executorOf: as(THEM) })).state, 'basis-moved');
    const now = { expectRevision: after.frontmatter.revision, expectDigest: S.publicationDigest(after.frontmatter, after.body) };
    strictEqual((await claim({ op: 'take', transition: 'next', ...now, executorOf: as(THEM) })).state, 'held');
    const released = await claim({ op: 'release', claimId: taken.claim.id, outcome: 'done' });
    deepStrictEqual([released.state, released.outcome], ['no-progress', 'stopped']);
    strictEqual((await claim({ op: 'open' })).state, 'opened');
    strictEqual((await claim({ op: 'status', resolveLevel: async () => { throw new Error('read'); } })).state, 'current');
  });

  it('a macro write that moves a subtask moves the evidence a step is judged by', async (t) => {
    const c = await macro(t);
    const claim = (over) => S.continueClaim({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, env: noEnv(), now: NOW, resolveLevel: level(), executorOf: as(ME), livenessOf: async () => 'live', ...over });
    await S.setPlan({ workflowPath: c.workflowPath, host: 'claude', subtasks: [{ id: 'T1', label: 'one', branch: 'feat/one', blocked_by: [], status: 'pending', verb: 'compose', profile: 'code', topic: 't' }] });
    const b = await read(c.workflowPath);
    const taken = await claim({ op: 'take', transition: 'next', expectRevision: b.frontmatter.revision, expectDigest: S.publicationDigest(b.frontmatter, b.body) });
    strictEqual(taken.state, 'claimed', JSON.stringify(taken));
    await S.updateSubtask({ workflowPath: c.workflowPath, host: 'claude', subtaskId: 'T1', status: 'in_progress' });
    const released = await claim({ op: 'release', claimId: taken.claim.id, outcome: 'done' });
    deepStrictEqual([released.state, released.outcome], ['released', 'done']);
  });

  it('an unreadable record is kept, and the CLI exits 2 at a stop', async (t) => {
    const c = await macro(t);
    const text = await readFile(c.workflowPath, 'utf8');
    const end = text.indexOf('\n---\n', 4);
    await writeFile(c.workflowPath, `${text.slice(0, end)}\n${KEY}: "nope"${text.slice(end)}`);
    const bytes = await readFile(c.workflowPath, 'utf8');
    const r = await S.continueClaim({ op: 'open', workflowPath: c.workflowPath, repoRoot: c.repoRoot, env: noEnv(), resolveLevel: level(), livenessOf: async () => 'live' });
    strictEqual(r.state, 'unreadable');
    const cli = spawnSync(process.execPath, [STATE_PATH, 'continue-claim', '--op', 'status', '--workflow-path', c.workflowPath, '--host', 'claude', '--repo-root', c.repoRoot], { encoding: 'utf8', env: noEnv() });
    strictEqual(cli.status, 2, cli.stderr);
    deepStrictEqual([S.continueClaimExit({ state: 'no-progress', outcome: 'stopped' }), S.continueClaimExit({ state: 'replay', outcome: 'abandoned' }), S.continueClaimExit({ state: 'released', outcome: 'done' })], [2, 2, 0]);
    strictEqual(JSON.parse(cli.stdout).state, 'unreadable');
    strictEqual(await readFile(c.workflowPath, 'utf8'), bytes);
  });

  it('a release is fenced by its executor, and an archive ends a claim still held, in the archived copy', async (t) => {
    const c = await macro(t);
    const claim = (over) => S.continueClaim({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, env: noEnv(), now: NOW, resolveLevel: level(), executorOf: as(ME), livenessOf: async () => 'live', ...over });
    const b = await read(c.workflowPath);
    const taken = await claim({ op: 'take', transition: 'next', expectRevision: b.frontmatter.revision, expectDigest: S.publicationDigest(b.frontmatter, b.body) });
    strictEqual(taken.state, 'claimed', JSON.stringify(taken));
    const bytes = await readFile(c.workflowPath, 'utf8');
    strictEqual((await claim({ op: 'release', claimId: taken.claim.id, outcome: 'done', executorOf: as(THEM) })).state, 'not-executor');
    strictEqual(await readFile(c.workflowPath, 'utf8'), bytes);
    const r = await S.archiveWorkflow({ workflowPath: c.workflowPath, host: 'claude', repoRoot: c.repoRoot, now: NOW });
    strictEqual(r.archived, true, JSON.stringify(r));
    const doc = JSON.parse((await read(r.to)).frontmatter[KEY]);
    deepStrictEqual([doc.claim, doc.last.id, doc.last.outcome], [null, taken.claim.id, 'abandoned']);
  });
});
