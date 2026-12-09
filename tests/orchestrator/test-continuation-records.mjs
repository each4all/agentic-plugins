// ADR-0074 Decision 7, item 2 (implementation note of 2026-12-06): a macro
// workflow reads its two continuation records, `revision` and
// `continue_claim`, before any writer emits them. The rules are the persona
// library's (byte copy in plugins/orchestrator/scripts/lib/
// continuation-records.mjs); this file holds what the orchestrator's own
// parser adds: the key order, a strict `revision`, a key given twice, a newer
// claim record that still reads, a macro write that keeps both, and one CLI
// `read` for the dispatcher's output.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, strictEqual, throws } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { tmpDir } from '../_tmp.mjs';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
const STATE_PATH = resolve(REPO_ROOT, 'plugins/orchestrator/scripts/state.mjs');
const S = await import(STATE_PATH);
const T0 = '2026-12-06T10:00:00Z';
const BASELINE = { branch: 'main', head: '0000000000000000000000000000000000000000', status_digest: '' };
const claim = (over = {}) => ({ v: 1, budget: { limit: 2, used: 0, opened_at: T0, opened_by: 'owner' }, claim: null, last: null, ...over });
const scalar = (doc) => JSON.stringify(JSON.stringify(doc));

async function macro(t) {
  const repoRoot = tmpDir(t, 'orchestrator-continuation-');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot, stdio: 'ignore' });
  await S.createWorkflow({ repoRoot, verb: 'plan', host: 'claude', gitBaseline: BASELINE, originalRequest: 'continuation' });
  return S.findActiveWorkflow(repoRoot);
}
// In place of the lines of the same keys the file holds: every write records
// a revision (B2).
async function put(workflowPath, lines) {
  const text = await readFile(workflowPath, 'utf8');
  const end = text.indexOf('\n---\n', 4);
  const keyOf = (l) => l.slice(0, l.indexOf(':'));
  const given = new Set(lines.map(keyOf));
  const kept = text.slice(0, end).split('\n').filter((l, i) => i === 0 || !given.has(keyOf(l)));
  await writeFile(workflowPath, `${kept.join('\n')}\n${lines.join('\n')}${text.slice(end)}`);
}
const frontLines = async (workflowPath) => {
  const text = await readFile(workflowPath, 'utf8');
  return text.slice(4, text.indexOf('\n---\n', 4)).split('\n');
};

describe('orchestrator: the macro continuation records (ADR-0074 Decision 7, item 2)', () => {
  it('the orchestrator copy of the library is the same file (hand mirror)', async () => {
    const a = await readFile(resolve(REPO_ROOT, 'persona-pipeline/files/scripts/lib/continuation-records.mjs'), 'utf8');
    const b = await readFile(resolve(REPO_ROOT, 'plugins/orchestrator/scripts/lib/continuation-records.mjs'), 'utf8');
    strictEqual(b, a);
  });

  it('a writer puts both keys last; a newer claim record reads unreadable and a macro write keeps it as written', async (t) => {
    const workflowPath = await macro(t);
    const { frontmatter, body } = S.parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    const newer = JSON.stringify({ ...claim(), v: 2 });
    await writeFile(workflowPath, S.assembleWorkflowFile({ ...frontmatter, continue_claim: newer, revision: 5, review_attempts: JSON.stringify({ v: 1, attempts: [] }) }, body));
    deepStrictEqual((await frontLines(workflowPath)).slice(-3).map((l) => l.slice(0, l.indexOf(':'))), ['review_attempts', 'revision', 'continue_claim']);
    strictEqual((await frontLines(workflowPath)).at(-1), `continue_claim: ${JSON.stringify(newer)}`);
    await S.setCheckpoint({ workflowPath, host: 'claude', summary: 'unrelated' });
    strictEqual(S.parseWorkflowFile(await readFile(workflowPath, 'utf8')).frontmatter.revision, 6, 'the write moved the revision on');
    deepStrictEqual((await frontLines(workflowPath)).slice(-3).map((l) => l.slice(0, l.indexOf(':'))), ['review_attempts', 'revision', 'continue_claim']);
    strictEqual((await frontLines(workflowPath)).at(-1), `continue_claim: ${JSON.stringify(newer)}`);
  });

  it('every macro write moves the revision on by one, from 1 at the creation; a snapshot keeps it (B2)', async (t) => {
    const workflowPath = await macro(t);
    const rev = async () => S.parseWorkflowFile(await readFile(workflowPath, 'utf8')).frontmatter.revision;
    strictEqual(await rev(), 1);
    await S.setCheckpoint({ workflowPath, host: 'claude', summary: 'one' });
    strictEqual(await rev(), 2);
    await S.snapshot({ workflowPath, host: 'claude', trigger: 'stop', statusDigest: '' });
    strictEqual(await rev(), 2, 'a snapshot is no change');
    await put(workflowPath, [`revision: ${Number.MAX_SAFE_INTEGER}`]);
    const full = await readFile(workflowPath, 'utf8');
    await S.setCheckpoint({ workflowPath, host: 'claude', summary: 'two' }).then(
      () => { throw new Error('a revision at the largest safe integer moved on'); },
      (err) => match(err.message, /cannot move on/),
    );
    strictEqual(await readFile(workflowPath, 'utf8'), full, 'nothing was written');
  });

  it('revision out of form and a key given twice are read errors', async (t) => {
    const workflowPath = await macro(t);
    const good = await readFile(workflowPath, 'utf8');
    for (const [lines, why] of [
      [['revision: -2'], /revision must be a whole number/],
      [['revision: "1"'], /revision must be a whole number/],
      [[`continue_claim: ${scalar(claim())}`, `continue_claim: ${scalar(claim())}`], /continue_claim appears twice/],
    ]) {
      await writeFile(workflowPath, good);
      await put(workflowPath, lines);
      throws(() => S.parseWorkflowFile(readFileSync(workflowPath, 'utf8')), why);
    }
  });

  it('read shows the projection beside the raw keys (the CLI)', async (t) => {
    const workflowPath = await macro(t);
    await put(workflowPath, ['revision: 3', `continue_claim: ${scalar({ ...claim(), v: 2 })}`]);
    const r = spawnSync(process.execPath, [STATE_PATH, 'read', '--workflow-path', workflowPath], { encoding: 'utf8' });
    strictEqual(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    strictEqual(out._continuation.revision, 3);
    strictEqual(out._continuation.continue_claim.state, 'unreadable');
    match(out._continuation.continue_claim.diagnostic, /newer/);
  });
});
