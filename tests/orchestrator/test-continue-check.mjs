// ADR-0074 Decision 5 (C2-continue-check, owner decision O3 of 2026-12-10):
// the macro's continue check, through the function the orchestrator's CLI
// calls (continueCheck), with the level and the context reading as seams.
// The orchestrator's chain never continues in this release: every answer is a
// stop, its reason from the closed set. Medium: a temporary git checkout. The
// decision is the canonical library's, copied byte for byte below its header
// (tests/scripts/test-orchestrator-peer-snapshot-parity.mjs) and held by
// tests/persona-pipeline/test-continue-check-core.mjs.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, strictEqual } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { tmpDir } from '../_tmp.mjs';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
const STATE_PATH = resolve(REPO_ROOT, 'plugins/orchestrator/scripts/state.mjs');
const S = await import(STATE_PATH);
const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_')));
const ON = async () => ({ level: 'local', reason: null, detail: null, stepBudget: 3 });
const NO_READING = async () => ({ measured: null, sensor: { state: 'unavailable', reason: 'window-undeclared' } });

async function macro(t) {
  const repoRoot = tmpDir(t, 'orchestrator-cc-');
  const g = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', env: { ...noEnv(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
  g('init', '-q', '-b', 'main');
  await writeFile(join(repoRoot, 'a.txt'), 'a\n');
  g('add', 'a.txt');
  g('commit', '-q', '-m', 'base');
  await S.createWorkflow({ repoRoot, verb: 'plan', host: 'claude', gitBaseline: { branch: 'macro/x', head: g('rev-parse', 'HEAD'), status_digest: '' }, originalRequest: 'check' });
  const [workflowPath] = await S.listWorkflowFiles(repoRoot);
  return { repoRoot, workflowPath };
}

describe('orchestrator: continue-check on a macro (ADR-0074 Decision 5)', () => {
  const check = (c, boundary, over = {}) => S.continueCheck({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, boundary, env: noEnv(), resolveLevel: ON, readContext: NO_READING, ...over });

  it('never continues: a readable macro with no gate stops orchestrator-no-continue, writing nothing', async (t) => {
    const c = await macro(t);
    const bytes = await readFile(c.workflowPath, 'utf8');
    for (const boundary of ['macro-plan', 'macro-approve', 'macro-next', 'macro-done']) {
      const a = await check(c, boundary);
      deepStrictEqual([a.decision, a.reason, a.boundary], ['stop', 'orchestrator-no-continue', boundary]);
      match(a.resume_command, /^\/orchestrator:next --workflow=macro-plan-/);
    }
    strictEqual(await readFile(c.workflowPath, 'utf8'), bytes);
  });

  it('stops for an autopilot run before any read, the level off, an unreadable macro and an owner gate', async (t) => {
    const fail = async () => { throw new Error('read under autopilot'); };
    const auto = await S.continueCheck({ workflowPath: '/nonexistent', repoRoot: '/nonexistent', boundary: 'macro-next', env: { ...noEnv(), AGENTIC_AUTOPILOT: 'x' }, resolveLevel: fail, readContext: fail });
    strictEqual(auto.reason, 'autopilot');
    const c = await macro(t);
    strictEqual((await check(c, 'macro-next', { resolveLevel: async () => ({ level: 'off', reason: 'not-yet-enabled', detail: null, stepBudget: null }) })).reason, 'level-off');
    strictEqual((await check({ ...c, workflowPath: join(c.repoRoot, 'missing.md') }, 'macro-next')).reason, 'unreadable');
    // A written plan waits on the owner's approval (setPlan sets the gate).
    await S.setPlan({ workflowPath: c.workflowPath, host: 'claude', subtasks: [{ id: 'A', verb: 'compose', branch: 'feat/a', blocked_by: [], status: 'pending' }] });
    const gate = await check(c, 'macro-approve');
    deepStrictEqual([gate.reason, gate.detail.gate, gate.session_advice.session], ['owner-gate', 'plan-approval', 'same']);
    // Codex never cites the context, and the sensor is never spawned there.
    strictEqual((await check(c, 'macro-next', { host: 'codex', readContext: undefined })).detail.sensor.state, 'host-unsupported');
  });

  it('reads the level from the caller\'s environment while a persona\'s check in the process holds the read-only one (refine-verify of C3-F1)', async (t) => {
    const m = await macro(t);
    const key = Symbol.for('agentic-plugins.continue-check.optional-locks');
    const saved = { holds: globalThis[key], value: process.env.GIT_CONFIG_PARAMETERS };
    globalThis[key] = { count: 1, prior: { GIT_CONFIG_PARAMETERS: undefined } };
    process.env.GIT_CONFIG_PARAMETERS = "'core.fsmonitor'='false'";
    try {
      let seen = null;
      await S.continueCheck({ workflowPath: m.workflowPath, repoRoot: m.repoRoot, boundary: 'macro-next', resolveLevel: async ({ env }) => { seen = env; return ON(); }, readContext: NO_READING });
      strictEqual(Object.hasOwn(seen, 'GIT_CONFIG_PARAMETERS'), false);
    } finally {
      globalThis[key] = saved.holds;
      if (saved.value === undefined) delete process.env.GIT_CONFIG_PARAMETERS;
      else process.env.GIT_CONFIG_PARAMETERS = saved.value;
    }
  });

  it('the CLI prints one answer and exits 2; a persona boundary is refused with exit 1', async (t) => {
    const c = await macro(t);
    const run = (boundary) => spawnSync(process.execPath, [STATE_PATH, 'continue-check', '--host', 'claude', '--repo-root', c.repoRoot, '--workflow-path', c.workflowPath, '--boundary', boundary], { cwd: c.repoRoot, encoding: 'utf8', env: { ...noEnv(), AGENTIC_RUNTIME_ROOT: join(c.repoRoot, 'none') } });
    const r = run('macro-next');
    strictEqual(r.status, 2, r.stderr);
    strictEqual(JSON.parse(r.stdout).decision, 'stop');
    const bad = run('verb');
    deepStrictEqual([bad.status, bad.stdout], [1, '']);
  });
});
