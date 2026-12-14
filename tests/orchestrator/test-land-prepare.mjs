// tests/orchestrator/test-land-prepare.mjs
//
// ADR-0062, amendment of 2026-11-11 — the landing preparation helper
// (plugins/orchestrator/scripts/land-prepare.mjs) against a real git
// repository with a bare "origin", a fake `gh` on PATH that keeps its pull
// requests in a JSON file, and a fake engineer CLI that records a committed
// comparison in the child workflow's frontmatter as the real one does.
// The pure decisions are held by test-land-prepare-plan.mjs.

import { describe, it } from 'node:test';
import { strictEqual, ok, match, deepStrictEqual } from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');
const STATE_MJS = path.resolve(REPO_ROOT, 'plugins/orchestrator/scripts/state.mjs');
const CLI = path.resolve(REPO_ROOT, 'plugins/orchestrator/scripts/land-prepare.mjs');
const { createWorkflow, setPlan, updateSubtask } = await import(STATE_MJS);
const { readComparison } = await import(CLI);

const CHILD = 'compose-20200101T000000Z-abcdef';
const BRANCH = 'w8';

// The caller's environment without a variable of an autopilot run or of the
// agentic plugins (this file may run under one), with a fixed git identity.
function baseEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('AGENTIC_') && !k.startsWith('GIT_')) env[k] = v;
  }
  return {
    ...env,
    GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t.local',
    GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t.local',
    GIT_CONFIG_NOSYSTEM: '1',
  };
}

const FAKE_GH = `#!/usr/bin/env node
const fs = require('fs');
const { execFileSync } = require('child_process');
const file = process.env.FAKE_GH_STATE;
const st = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
st.log.push(args);
const save = () => fs.writeFileSync(file, JSON.stringify(st));
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? null : args[i + 1]; };
const originHead = (b) => { try { return execFileSync('git', ['--git-dir', process.env.FAKE_GH_ORIGIN, 'rev-parse', 'refs/heads/' + b], { encoding: 'utf8' }).trim(); } catch { return null; } };
const out = (v) => { save(); process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v)); process.exit(0); };
if (args[0] === 'auth') { save(); process.exit(st.auth === false ? 1 : 0); }
if (args[0] === 'repo' && args[1] === 'view') out({ nameWithOwner: args[2] === 'o/r' ? 'o/r' : 'someone/else' });
if (args[0] === 'pr' && args[1] === 'list') {
  // Only the fields --json names, as gh answers: a field the helper forgets to
  // ask for is missing here too.
  const fields = (opt('--json') || '').split(',');
  const pick = (p) => Object.fromEntries(fields.filter((k) => k in p).map((k) => [k, p[k]]));
  out(st.prs.filter((p) => p.headRefName === opt('--head')).map((p) => pick({ ...p, headRefOid: p.state === 'OPEN' ? originHead(p.headRefName) : p.headRefOid })));
}
if (args[0] === 'pr' && args[1] === 'create') {
  const n = 100 + st.prs.length;
  st.prs.push({ number: n, url: 'https://github.com/o/r/pull/' + n, state: 'OPEN', baseRefName: opt('--base'), headRefName: opt('--head'), createdAt: new Date().toISOString(), isCrossRepository: false, title: opt('--title'), body: fs.readFileSync(opt('--body-file'), 'utf8') });
  out('https://github.com/o/r/pull/' + n + '\\n');
}
if (args[0] === 'pr' && args[1] === 'edit') {
  const p = st.prs.find((x) => String(x.number) === args[2]);
  if (opt('--title')) p.title = opt('--title');
  if (opt('--body-file')) p.body = fs.readFileSync(opt('--body-file'), 'utf8');
  out('');
}
if (args[0] === 'run' && args[1] === 'list') {
  // stripLimits: an owner removes the known limits section from every pull
  // request during the CI wait, once.
  if (st.stripLimits) {
    for (const p of st.prs) p.body = String(p.body).split('\\n\\nKnown limits deferred at the critique cap (ADR-0072):')[0];
    st.stripLimits = false;
  }
  // stripRefine: an owner removes the refine cap's section only (it is the
  // last one), once.
  if (st.stripRefine) {
    for (const p of st.prs) p.body = String(p.body).split('\\n\\nKnown limits deferred at the refine cap (ADR-0073):')[0];
    st.stripRefine = false;
  }
  const sha = opt('--commit');
  const pushed = Object.values(st.prs).some((p) => p.state === 'OPEN' && originHead(p.headRefName) === sha);
  if (st.ci === 'success' && pushed) out([{ databaseId: 1, headSha: sha, status: 'completed', conclusion: 'success', createdAt: '2026-01-01T00:00:00Z', attempt: 1, url: 'u', workflowName: opt('--workflow') }]);
  if (st.ci === 'failure' && pushed) out([{ databaseId: 1, headSha: sha, status: 'completed', conclusion: 'failure', createdAt: '2026-01-01T00:00:00Z', attempt: 1, url: 'https://ci/1', workflowName: opt('--workflow') }]);
  // gh's --commit filter is trusted no further than the head sha it reports.
  if (st.ci === 'old') out([{ databaseId: 1, headSha: '0'.repeat(40), status: 'completed', conclusion: 'success', createdAt: '2026-01-01T00:00:00Z', attempt: 1, url: 'u', workflowName: opt('--workflow') }]);
  out([]);
}
process.stderr.write('fake gh: unhandled ' + JSON.stringify(args) + '\\n');
process.exit(2);
`;

// A fake engineer CLI: records the committed comparison of HEAD at
// --repo-root into the child workflow's review_bindings, as the real
// review-binding-record does, and logs each call.
const FAKE_ENGINEER = `#!/usr/bin/env node
// 'review-binding-record'
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const args = process.argv.slice(2);
const opt = (n) => args[args.indexOf(n) + 1];
// 'critique-outcome': the child's record as the real reader decodes it (a
// FAKE_OUTCOME_REPLY replaces the reply whole).
if (args[0] === 'critique-outcome') {
  fs.appendFileSync(process.env.FAKE_ENGINEER_LOG, JSON.stringify({ args, head: null }) + '\\n');
  if (process.env.FAKE_OUTCOME_REPLY) { process.stdout.write(process.env.FAKE_OUTCOME_REPLY); process.exit(0); }
  const m = /^critique_outcome: (.*)$/m.exec(fs.readFileSync(opt('--workflow-path'), 'utf8'));
  process.stdout.write(JSON.stringify(m ? { state: 'ok', outcome: JSON.parse(JSON.parse(m[1])) } : { state: 'absent', outcome: null }) + '\\n');
  process.exit(0);
}
// 'code-limits': the child's code limits record as the real reader replies
// (a FAKE_CODE_LIMITS_REPLY replaces the reply whole); FAKE_ENGINEER_OLD is an
// engineer too old to know the command, which exits 2 as the real CLI does.
if (args[0] === 'code-limits') {
  fs.appendFileSync(process.env.FAKE_ENGINEER_LOG, JSON.stringify({ args, head: null }) + '\\n');
  if (process.env.FAKE_ENGINEER_OLD) { process.stderr.write('state.mjs: unknown subcommand: code-limits\\n'); process.exit(2); }
  if (process.env.FAKE_CODE_LIMITS_REPLY) { process.stdout.write(process.env.FAKE_CODE_LIMITS_REPLY); process.exit(0); }
  const m = /^code_limits: (.*)$/m.exec(fs.readFileSync(opt('--workflow-path'), 'utf8'));
  const doc = m ? JSON.parse(JSON.parse(m[1])) : null;
  process.stdout.write(JSON.stringify(doc ? { v: 1, state: 'ok', record_v: 1, entries: doc.entries, diagnostic: null } : { v: 1, state: 'absent', record_v: null, entries: [], diagnostic: null }) + '\\n');
  process.exit(0);
}
const head = execFileSync('git', ['-C', opt('--repo-root'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
fs.appendFileSync(process.env.FAKE_ENGINEER_LOG, JSON.stringify({ args, head }) + '\\n');
if (process.env.FAKE_ENGINEER_FAIL) {
  process.stdout.write(JSON.stringify({ ok: false, recorded: false, state: 'not-comparable', reason: 'no-landing-ref' }) + '\\n');
  process.exit(1);
}
const file = opt('--workflow-path');
let text = fs.readFileSync(file, 'utf8');
const m = /^review_bindings: (.*)$/m.exec(text);
const doc = m ? JSON.parse(JSON.parse(m[1])) : { v: 1, attempts: {}, answers: {}, seen: {}, comparisons: {} };
doc.comparisons[head] = { state: 'same', manifest_sha256: 'f'.repeat(64), at: 'now' };
const line = 'review_bindings: ' + JSON.stringify(JSON.stringify(doc));
text = m ? text.replace(m[0], line) : text.replace(/\\n---\\n/, '\\n' + line + '\\n---\\n');
fs.writeFileSync(file, text);
// FAKE_ENGINEER_ANSWER: the record is written, but the answer does not vouch
// for it — each shape fails one clause of the gate alone.
const answer = process.env.FAKE_ENGINEER_ANSWER ?? '';
const named = answer === 'other-commit' ? '0'.repeat(40) : head;
const recorded = answer !== 'not-recorded';
process.stdout.write(JSON.stringify({ ok: recorded, recorded, commit: named, state: 'same', reason: null, failures: [] }) + '\\n');
if (answer === 'exit-1') process.exit(1);
`;

async function fixture(t, { behind = true, conflict = false, trailer = true, realEngineer = false, upstreamCopy = false, withBody = true, outcome = null, codeLimits = null } = {}) {
  const dir = tmpDir(t, 'land-prepare-');
  const env = baseEnv();
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const origin = path.join(dir, 'origin.git');
  const work = path.join(dir, 'work');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env });
  execFileSync('git', ['clone', '-q', origin, work], { env });
  fs.writeFileSync(path.join(work, '.gitignore'), '.agentic-plugins/\n');
  fs.writeFileSync(path.join(work, 'release-please-config.json'), JSON.stringify({ packages: { 'plugins/orchestrator': {}, 'plugins/engineer': {} } }));
  fs.mkdirSync(path.join(work, 'plugins/orchestrator'), { recursive: true });
  fs.writeFileSync(path.join(work, 'plugins/orchestrator/shared.txt'), 'base\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'base');
  git(work, 'push', '-q', 'origin', 'main');

  git(work, 'switch', '-q', '-c', BRANCH);
  fs.writeFileSync(path.join(work, 'plugins/orchestrator/a.txt'), 'subtask\n');
  if (conflict) fs.writeFileSync(path.join(work, 'plugins/orchestrator/shared.txt'), 'branch\n');
  git(work, 'add', '-A');
  const message = `feat(plugin/orchestrator): add a\n${withBody ? '\nThe intended body.\n' : ''}${trailer ? `\nWorkflow-ID: ${CHILD}\n` : ''}`;
  fs.writeFileSync(path.join(dir, 'msg.txt'), message);
  git(work, 'commit', '-q', '--cleanup=verbatim', '-F', path.join(dir, 'msg.txt'));
  git(work, 'switch', '-q', 'main');
  if (behind) {
    if (conflict) fs.writeFileSync(path.join(work, 'plugins/orchestrator/shared.txt'), 'main\n');
    // The branch's change, landed on main by another commit: a rebase drops it.
    else if (upstreamCopy) fs.writeFileSync(path.join(work, 'plugins/orchestrator/a.txt'), 'subtask\n');
    else fs.writeFileSync(path.join(work, 'other.txt'), 'main moved\n');
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', 'main moved');
    git(work, 'push', '-q', 'origin', 'main');
  }

  // origin names a GitHub repository, which gh is bound to; git reaches the
  // bare repository through an insteadOf rewrite.
  git(work, 'remote', 'set-url', 'origin', 'https://github.com/o/r.git');
  git(work, 'config', `url.${origin}.insteadOf`, 'https://github.com/o/r.git');

  const { filePath: macroPath } = await createWorkflow({
    repoRoot: work, verb: 'plan', host: 'claude',
    gitBaseline: { branch: 'main', head: '0'.repeat(40), status_digest: '' },
    originalRequest: 'land-prepare fixture',
  });
  await setPlan({ workflowPath: macroPath, host: 'claude', subtasks: [{ id: 'A', verb: 'compose', branch: BRANCH, blocked_by: [], status: 'in_progress' }] });
  await updateSubtask({ workflowPath: macroPath, subtaskId: 'A', host: 'claude', engineerWorkflowId: CHILD });
  const macroId = path.basename(macroPath, '.md');
  const archive = path.join(work, '.agentic-plugins/state/engineer/archive');
  fs.mkdirSync(archive, { recursive: true });
  const childFile = path.join(archive, `${CHILD}.md`);
  // Every field the engineer's parser requires, so the real CLI reads it.
  fs.writeFileSync(childFile, `---\nschema: "1.4"\nworkflow_id: "${CHILD}"\npersona: "engineer"\nverb: "compose"\nprofile: "code"\n` +
    `original_request: "fixture"\nstarted_at: "2020-01-01T00:00:00Z"\nupdated_at: "2020-01-01T00:00:00Z"\nrepo_root: ${JSON.stringify(work)}\n` +
    `parent_workflow: "${macroId}"\noriginating_subtask: "A"\ngit_baseline:\n  branch: "${BRANCH}"\n  head: "${'0'.repeat(40)}"\n  status_digest: ""\n` +
    `current_phase: "commit-complete"\nnext_action: "done"\ntasks: []\nhost_history:\n  - host: "claude"\n    at: "2020-01-01T00:00:00Z"\n    event: "created"\n` +
    // ADR-0072 — the critique outcome, as the persona stores it: the JSON
    // text of the document in a double-quoted scalar.
    `${outcome ? `critique_outcome: ${JSON.stringify(JSON.stringify(outcome))}\n` : ''}` +
    // ADR-0073 — the code limits record, stored the same way.
    `${codeLimits ? `code_limits: ${JSON.stringify(JSON.stringify(codeLimits))}\n` : ''}---\n\nbody\n`);

  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), FAKE_GH, { mode: 0o755 });
  const eng = path.join(dir, 'engineer');
  fs.mkdirSync(path.join(eng, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(eng, 'scripts', 'state.mjs'), FAKE_ENGINEER);
  const ghState = path.join(dir, 'gh.json');
  fs.writeFileSync(ghState, JSON.stringify({ prs: [], log: [], ci: 'success' }));
  const engLog = path.join(dir, 'engineer.log');
  fs.writeFileSync(engLog, '');

  const runEnv = {
    ...env,
    PATH: `${bin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${env.PATH}`,
    FAKE_GH_STATE: ghState, FAKE_GH_ORIGIN: origin, FAKE_ENGINEER_LOG: engLog,
    AGENTIC_ENGINEER_ROOT: realEngineer ? path.join(REPO_ROOT, 'plugins/engineer') : eng,
  };
  const run = (args = [], extra = {}) => {
    const r = spawnSync(process.execPath, [CLI, '--workflow-path', macroPath, '--subtask', 'A', '--repo', work, '--ci-timeout', '0', '--poll', '0', '--format', 'json', ...args], { encoding: 'utf8', env: { ...runEnv, ...extra } });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { /* none */ }
    return { status: r.status, stderr: r.stderr, json };
  };
  const gh = () => JSON.parse(fs.readFileSync(ghState, 'utf8'));
  const setGh = (patch) => fs.writeFileSync(ghState, JSON.stringify({ ...gh(), ...patch }));
  const engineerCalls = () => fs.readFileSync(engLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const refs = () => git(work, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter((l) => !l.startsWith('refs/remotes/')).sort();
  const worktrees = () => git(work, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;
  const advanceMain = (name) => {
    fs.writeFileSync(path.join(work, name), `${name}\n`);
    git(work, 'add', name);
    git(work, 'commit', '-q', '-m', `main ${name}`);
    git(work, 'push', '-q', 'origin', 'main');
  };
  return { dir, work, origin, git, run, gh, setGh, engineerCalls, refs, worktrees, childFile, macroId, advanceMain };
}

const body = (git, cwd, ref) => git(cwd, 'cat-file', 'commit', ref).split('\n\n').slice(1).join('\n\n');

describe('land-prepare --execute', () => {
  it('rebases a branch behind main, records the comparison, pushes, opens the pull request and reports ready', async (t) => {
    const f = await fixture(t);
    const before = f.git(f.work, 'rev-parse', BRANCH);
    const message = body(f.git, f.work, BRANCH);
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    const head = f.git(f.work, 'rev-parse', BRANCH);
    ok(head !== before, 'the branch was rebased');
    strictEqual(f.git(f.work, 'rev-parse', `${BRANCH}~1`), f.git(f.work, 'rev-parse', 'refs/remotes/origin/main'));
    // The message, Workflow-ID trailer included, is kept byte for byte.
    strictEqual(body(f.git, f.work, BRANCH), message);
    strictEqual(f.git(f.origin, 'rev-parse', `refs/heads/${BRANCH}`), head);
    strictEqual(r.json.stage, 'ready');
    strictEqual(r.json.head, head);
    deepStrictEqual(r.json.packages, ['plugins/orchestrator']);
    strictEqual(r.json.comparison.state, 'same');
    // The comparison was recorded for the rebased head, not the old one.
    deepStrictEqual(f.engineerCalls().map((c) => c.head), [head]);
    const created = f.gh().log.filter((a) => a[0] === 'pr' && a[1] === 'create');
    strictEqual(created.length, 1);
    ok(created[0].includes('--base') && created[0][created[0].indexOf('--base') + 1] === 'main');
    strictEqual(f.gh().prs[0].title, 'feat(plugin/orchestrator): add a');
    strictEqual(f.gh().prs[0].body, 'The intended body.\n');
    match(r.json.merge_commands[0], new RegExp(`^gh pr merge 100 --repo o/r --rebase --match-head-commit ${head}$`));
    // Every pull request and run call is bound to origin's repository.
    ok(f.gh().log.filter((a) => a[0] === 'pr' || a[0] === 'run').every((a) => a.at(-2) === '--repo' && a.at(-1) === 'o/r'));
    match(r.json.merge_commands[1], /--squash --match-head-commit/);
    strictEqual(fs.readFileSync(path.join(f.work, '.agentic-plugins/runs/landing', f.macroId, 'A', 'squash-title.txt'), 'utf8'), 'feat(plugin/orchestrator): add a (#100)\n');
    // No scratch worktree is left.
    strictEqual(f.worktrees(), 1);
  });

  it('rewrites nothing on a branch already current, pushed and with its pull request open', async (t) => {
    const f = await fixture(t, { behind: false });
    strictEqual(f.run(['--execute']).status, 0);
    const head = f.git(f.work, 'rev-parse', BRANCH);
    const calls = f.engineerCalls().length;
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.git(f.work, 'rev-parse', BRANCH), head);
    deepStrictEqual(r.json.actions, []);
    strictEqual(f.gh().log.filter((a) => a[1] === 'create').length, 1, 'the pull request was reused');
    strictEqual(f.engineerCalls().length, calls, 'the comparison already recorded is not recorded again');
  });

  it('resumes after an interruption between the push and the pull request without pushing again', async (t) => {
    const f = await fixture(t, { behind: false });
    f.git(f.work, 'push', '-q', 'origin', `${BRANCH}:refs/heads/${BRANCH}`);
    const head = f.git(f.work, 'rev-parse', BRANCH);
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    ok(!r.json.actions.some((a) => a.startsWith('pushed')), r.json.actions.join('; '));
    ok(r.json.actions.some((a) => a.startsWith('opened a pull request')));
    strictEqual(f.git(f.origin, 'rev-parse', `refs/heads/${BRANCH}`), head);
  });

  it('refuses when someone else moved the remote branch, and pushes nothing', async (t) => {
    const f = await fixture(t, { behind: false });
    // Another commit on origin's branch that the local branch does not have.
    const other = path.join(f.dir, 'other');
    f.git(f.dir, 'clone', '-q', f.origin, other);
    f.git(other, 'switch', '-q', '-c', BRANCH);
    f.git(other, 'commit', '-q', '--allow-empty', '-m', 'someone else');
    f.git(other, 'push', '-q', 'origin', BRANCH);
    const theirs = f.git(other, 'rev-parse', 'HEAD');
    const r = f.run(['--execute']);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'remote-moved');
    strictEqual(f.git(f.origin, 'rev-parse', `refs/heads/${BRANCH}`), theirs);
    strictEqual(f.gh().prs.length, 0);
  });

  it('waits for CI on the current head and never counts a run on an older sha', async (t) => {
    const f = await fixture(t, { behind: false });
    f.setGh({ ci: 'old' });
    const r = f.run(['--execute']);
    strictEqual(r.status, 3, r.stderr);
    strictEqual(r.json.stage, 'wait-ci');
    deepStrictEqual(r.json.ci.workflows.map((w) => w.state), ['missing', 'missing']);
    deepStrictEqual(r.json.merge_commands, []);
  });

  it('reports a failed CI run with its address', async (t) => {
    const f = await fixture(t, { behind: false });
    f.setGh({ ci: 'failure' });
    const r = f.run(['--execute']);
    strictEqual(r.status, 4, r.stderr);
    strictEqual(r.json.stage, 'ci-failed');
    strictEqual(r.json.ci.workflows[0].url, 'https://ci/1');
  });

  it('refuses a rebase that conflicts, leaving the branch ref untouched and no scratch worktree', async (t) => {
    const f = await fixture(t, { conflict: true });
    const before = f.refs();
    const r = f.run(['--execute']);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'rebase-conflict');
    match(r.json.detail, /plugins\/orchestrator\/shared\.txt/);
    deepStrictEqual(f.refs(), before);
    strictEqual(f.worktrees(), 1);
    strictEqual(f.gh().prs.length, 0);
  });

  it('refuses a commit with no Workflow-ID trailer before any write', async (t) => {
    const f = await fixture(t, { trailer: false });
    const before = f.refs();
    const r = f.run(['--execute']);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'commit-without-workflow');
    deepStrictEqual(f.refs(), before);
  });

  it('refuses to move the branch while a worktree has it checked out', async (t) => {
    const f = await fixture(t);
    const holder = path.join(f.dir, 'holder');
    f.git(f.work, 'worktree', 'add', '-q', holder, BRANCH);
    const before = f.refs();
    const r = f.run(['--execute']);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'branch-checked-out');
    deepStrictEqual(f.refs(), before);
  });

  it('refuses under an autopilot run', async (t) => {
    const f = await fixture(t);
    const r = f.run(['--execute'], { AGENTIC_AUTOPILOT: 'autopilot-x' });
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'autopilot');
    strictEqual(f.gh().log.length, 0);
  });

  it('needs a title for several commits when it must open the pull request', async (t) => {
    const f = await fixture(t, { behind: false });
    f.git(f.work, 'switch', '-q', BRANCH);
    fs.writeFileSync(path.join(f.dir, 'm2.txt'), `fix(plugin/engineer): b\n\nSecond.\n\nWorkflow-ID: ${CHILD}\n`);
    fs.mkdirSync(path.join(f.work, 'plugins/engineer'), { recursive: true });
    fs.writeFileSync(path.join(f.work, 'plugins/engineer/b.txt'), 'b\n');
    f.git(f.work, 'add', 'plugins/engineer/b.txt');
    f.git(f.work, 'commit', '-q', '--cleanup=verbatim', '-F', path.join(f.dir, 'm2.txt'));
    f.git(f.work, 'switch', '-q', 'main');
    strictEqual(f.run(['--execute']).json.refused, 'title-required');
    fs.writeFileSync(path.join(f.dir, 'title.txt'), 'W8: two packages\n');
    const r = f.run(['--execute', '--title-file', path.join(f.dir, 'title.txt')]);
    strictEqual(r.status, 0, r.stderr);
    deepStrictEqual(r.json.packages, ['plugins/engineer', 'plugins/orchestrator']);
    strictEqual(r.json.merge_commands.length, 1, 'several commits land by rebase only');
    match(f.gh().prs[0].body, /^- feat\(plugin\/orchestrator\): add a\n\n {2}The intended body\.\n\n- fix\(plugin\/engineer\): b/);
  });
});

describe('land-prepare refusals and isolation (plan-verify of 2026-11-12)', () => {
  it('keeps to the scratch worktree when GIT_DIR and GIT_WORK_TREE point at the checkout', async (t) => {
    const f = await fixture(t);
    const main = f.git(f.work, 'rev-parse', 'main');
    const r = f.run(['--execute'], { GIT_DIR: path.join(f.work, '.git'), GIT_WORK_TREE: f.work });
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.git(f.work, 'rev-parse', 'main'), main);
    strictEqual(f.git(f.work, 'rev-parse', `${BRANCH}~1`), f.git(f.work, 'rev-parse', 'refs/remotes/origin/main'));
  });

  it('fetches only the refs it names, whatever fetch mapping origin configures', async (t) => {
    const f = await fixture(t);
    f.git(f.work, 'config', '--add', 'remote.origin.fetch', '+refs/heads/main:refs/heads/unexpected-local');
    const before = f.refs();
    strictEqual(f.run([]).status, 0);
    deepStrictEqual(f.refs(), before);
  });

  it("binds gh to origin's repository, not GH_REPO", async (t) => {
    const f = await fixture(t, { behind: false });
    const r = f.run(['--execute'], { GH_REPO: 'someone/else' });
    strictEqual(r.status, 0, r.stderr);
    strictEqual(r.json.repository, 'o/r');
    ok(f.gh().log.filter((a) => a[0] === 'pr').every((a) => a.includes('o/r')));
  });

  it('refuses a pull request of another base before rebasing or pushing', async (t) => {
    const f = await fixture(t);
    f.git(f.work, 'push', '-q', 'origin', `${BRANCH}:refs/heads/${BRANCH}`);
    const remote = f.git(f.origin, 'rev-parse', `refs/heads/${BRANCH}`);
    f.setGh({ prs: [{ number: 9, url: 'u', state: 'OPEN', baseRefName: 'dev', headRefName: BRANCH, createdAt: '2026-01-01T00:00:00Z', isCrossRepository: false }] });
    const before = f.refs();
    const r = f.run(['--execute']);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'base-mismatch');
    deepStrictEqual(f.refs(), before);
    strictEqual(f.git(f.origin, 'rev-parse', `refs/heads/${BRANCH}`), remote);
  });

  it('pushes nothing when the committed comparison cannot be recorded', async (t) => {
    const f = await fixture(t, { behind: false });
    const r = f.run(['--execute'], { FAKE_ENGINEER_FAIL: '1' });
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'record-failed');
    strictEqual(spawnSync('git', ['--git-dir', f.origin, 'rev-parse', '--verify', '--quiet', `refs/heads/${BRANCH}`]).status, 1);
    strictEqual(f.gh().prs.length, 0);
  });

  // The read-back alone would pass these: the comparison is in the file, but
  // the engineer's answer does not vouch for it. Each answer fails one clause
  // of the gate alone: a nonzero exit, recorded false, another commit.
  for (const answer of ['exit-1', 'not-recorded', 'other-commit']) {
    it(`pushes nothing when the engineer's answer does not vouch for the record it wrote (${answer})`, async (t) => {
      const f = await fixture(t, { behind: false });
      const head = f.git(f.work, 'rev-parse', BRANCH);
      const r = f.run(['--execute'], { FAKE_ENGINEER_ANSWER: answer });
      strictEqual(f.engineerCalls().length, 1, 'the engineer was asked to record');
      strictEqual(readComparison(f.childFile, head).state, 'recorded', 'the record is in the file, so only the answer refuses');
      strictEqual(r.status, 1);
      strictEqual(r.json.refused, 'record-failed');
      strictEqual(spawnSync('git', ['--git-dir', f.origin, 'rev-parse', '--verify', '--quiet', `refs/heads/${BRANCH}`]).status, 1);
      strictEqual(f.gh().prs.length, 0);
    });
  }

  it('accepts its own unpushed lineage after a second rebase', async (t) => {
    const f = await fixture(t, { behind: false });
    f.git(f.work, 'push', '-q', 'origin', `${BRANCH}:refs/heads/${BRANCH}`);
    f.advanceMain('m1.txt');
    const hook = path.join(f.work, '.git', 'hooks', 'pre-push');
    fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const first = f.run(['--execute']);
    strictEqual(first.json.refused, 'push-refused');
    fs.rmSync(hook);
    f.advanceMain('m2.txt');
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.git(f.origin, 'rev-parse', `refs/heads/${BRANCH}`), f.git(f.work, 'rev-parse', BRANCH));
    strictEqual(f.git(f.work, 'rev-parse', `${BRANCH}~1`), f.git(f.work, 'rev-parse', 'refs/remotes/origin/main'));
  });

  // Critique F1: the common rerun path. The first run rebases, pushes and is
  // ready; main moves while the owner waits; the rerun rebases the pushed head
  // again and must push over its own earlier push.
  it('rebases and pushes again after main moves past a rebase it already pushed', async (t) => {
    const f = await fixture(t);
    strictEqual(f.run(['--execute']).status, 0);
    const pushed = f.git(f.origin, 'rev-parse', `refs/heads/${BRANCH}`);
    f.advanceMain('m1.txt');
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    const head = f.git(f.work, 'rev-parse', BRANCH);
    ok(head !== pushed, 'the branch was rebased again');
    strictEqual(f.git(f.origin, 'rev-parse', `refs/heads/${BRANCH}`), head);
    strictEqual(f.git(f.work, 'rev-parse', `${BRANCH}~1`), f.git(f.work, 'rev-parse', 'refs/remotes/origin/main'));
    strictEqual(r.json.stage, 'ready');
  });

  // Critique F2: a rebase recorded whose ref move never happened (an
  // interruption between the two, or a run that lost the compare-and-swap)
  // leaves the earlier lineage readable.
  it('keeps its lineage when a recorded rebase never moved the ref', async (t) => {
    const f = await fixture(t, { behind: false });
    f.git(f.work, 'push', '-q', 'origin', `${BRANCH}:refs/heads/${BRANCH}`);
    f.advanceMain('m1.txt');
    const hook = path.join(f.work, '.git', 'hooks', 'pre-push');
    fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    strictEqual(f.run(['--execute']).json.refused, 'push-refused');
    fs.rmSync(hook);
    const local = f.git(f.work, 'rev-parse', BRANCH);
    // The pair a second rebase appends before its ref move, left alone: the
    // lineage's last line names a head the ref never reached.
    const lineage = path.join(f.work, '.agentic-plugins/runs/landing', f.macroId, 'A', 'lineage.jsonl');
    ok(fs.existsSync(lineage), 'the first rebase appended its pair');
    const unused = f.git(f.work, 'rev-parse', 'refs/remotes/origin/main');
    fs.appendFileSync(lineage, `\n${JSON.stringify({ branch: BRANCH, before: local, after: unused })}\n{"branch":"w8","bef`);
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.git(f.origin, 'rev-parse', `refs/heads/${BRANCH}`), local);
  });

  // Critique F3: the push must reach the repository gh is bound to.
  it('refuses a push URL that is not the fetch URL, before any write', async (t) => {
    const f = await fixture(t);
    const elsewhere = path.join(f.dir, 'elsewhere.git');
    f.git(f.dir, 'init', '-q', '--bare', elsewhere);
    f.git(f.work, 'config', 'remote.origin.pushurl', elsewhere);
    const before = f.refs();
    const r = f.run(['--execute']);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'push-destination');
    match(r.json.detail, /pushes to .*elsewhere\.git but fetches from/);
    deepStrictEqual(f.refs(), before);
    strictEqual(f.git(elsewhere, 'for-each-ref'), '');
    strictEqual(spawnSync('git', ['--git-dir', f.origin, 'rev-parse', '--verify', '--quiet', `refs/heads/${BRANCH}`]).status, 1);
    strictEqual(f.gh().prs.length, 0);
    // A dry run reports it.
    const dry = f.run([]);
    strictEqual(dry.status, 0, dry.stderr);
    ok(dry.json.notes.some((n) => /pushes to .* but fetches from .*--execute would refuse/.test(n)), dry.json.notes.join('; '));
  });

  it('refuses a fetch rewrite to another GitHub repository', async (t) => {
    const f = await fixture(t);
    f.git(f.work, 'config', '--unset-all', `url.${f.origin}.insteadOf`);
    f.git(f.work, 'config', 'url.https://github.com/someone/else.git.insteadOf', 'https://github.com/o/r.git');
    const r = f.run(['--execute']);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'push-destination');
    match(r.json.detail, /names o\/r, but git reaches someone\/else/);
  });

  for (const key of ['receivepack', 'vcs']) {
    it(`refuses a transport override (remote.origin.${key}) before any write`, async (t) => {
      const f = await fixture(t);
      f.git(f.work, 'config', `remote.origin.${key}`, key === 'vcs' ? 'other' : 'git-receive-pack');
      const before = f.refs();
      const r = f.run(['--execute']);
      strictEqual(r.status, 1);
      strictEqual(r.json.refused, 'push-destination');
      match(r.json.detail, new RegExp(`remote\\.origin\\.${key}`));
      deepStrictEqual(f.refs(), before);
    });
  }

  it('drops configuration injected through the environment, so the push goes to origin', async (t) => {
    const f = await fixture(t);
    const elsewhere = path.join(f.dir, 'elsewhere.git');
    f.git(f.dir, 'init', '-q', '--bare', elsewhere);
    const r = f.run(['--execute'], {
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.pushurl', GIT_CONFIG_VALUE_0: elsewhere,
      GIT_CONFIG_PARAMETERS: `'remote.origin.pushurl'='${elsewhere}'`,
    });
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.git(f.origin, 'rev-parse', `refs/heads/${BRANCH}`), f.git(f.work, 'rev-parse', BRANCH));
    strictEqual(f.git(elsewhere, 'for-each-ref'), '');
  });

  it('reads the configuration the push uses, whatever GIT_CONFIG names', async (t) => {
    const f = await fixture(t);
    f.git(f.work, 'config', 'remote.origin.receivepack', 'git-receive-pack');
    // A file holding only the expected URL: git config alone would read it.
    const decoy = path.join(f.dir, 'decoy.config');
    fs.writeFileSync(decoy, '[remote "origin"]\n\turl = https://github.com/o/r.git\n');
    const before = f.refs();
    const r = f.run(['--execute'], { GIT_CONFIG: decoy });
    strictEqual(r.status, 1, r.stderr);
    strictEqual(r.json.refused, 'push-destination');
    deepStrictEqual(f.refs(), before);
  });

  it('drops configuration injected through the environment (control)', async (t) => {
    const f = await fixture(t);
    const elsewhere = path.join(f.dir, 'elsewhere.git');
    f.git(f.dir, 'init', '-q', '--bare', elsewhere);
    const r = f.run(['--execute'], {
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.pushurl', GIT_CONFIG_VALUE_0: elsewhere,
    });
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.git(f.origin, 'rev-parse', `refs/heads/${BRANCH}`), f.git(f.work, 'rev-parse', BRANCH));
    strictEqual(f.git(elsewhere, 'for-each-ref'), '');
  });

  it('refuses a rebase that drops a commit already upstream, leaving the branch', async (t) => {
    const f = await fixture(t, { upstreamCopy: true });
    const before = f.refs();
    const r = f.run(['--execute']);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'rebase-changed-series');
    deepStrictEqual(f.refs(), before);
    strictEqual(f.worktrees(), 1);
  });

  it('opens the pull request with a plain body when the commit has none', async (t) => {
    const f = await fixture(t, { behind: false, withBody: false });
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.gh().prs[0].body, `Subtask A of ${f.macroId}.\n`);
  });
});

describe('land-prepare squash text (critique round 2, G1)', () => {
  const squashFiles = (f) => {
    const dir = path.join(f.work, '.agentic-plugins/runs/landing', f.macroId, 'A');
    return { title: fs.readFileSync(path.join(dir, 'squash-title.txt'), 'utf8'), body: fs.readFileSync(path.join(dir, 'squash-body.txt'), 'utf8') };
  };

  it("keeps the pull request's text on a rerun without the first run's title and body files", async (t) => {
    const f = await fixture(t, { behind: false });
    fs.writeFileSync(path.join(f.dir, 'title.txt'), 'W8: the landing helper\n');
    fs.writeFileSync(path.join(f.dir, 'body.txt'), 'The reviewed body.\n');
    const first = f.run(['--execute', '--title-file', path.join(f.dir, 'title.txt'), '--body-file', path.join(f.dir, 'body.txt')]);
    strictEqual(first.status, 0, first.stderr);
    deepStrictEqual(squashFiles(f), { title: 'W8: the landing helper (#100)\n', body: 'The reviewed body.\n' });
    // The rerun names neither file: the squash text still comes from the PR,
    // never from the commit's own subject and body.
    const again = f.run(['--execute']);
    strictEqual(again.status, 0, again.stderr);
    deepStrictEqual(squashFiles(f), { title: 'W8: the landing helper (#100)\n', body: 'The reviewed body.\n' });
    match(again.json.merge_commands[1], /--squash --match-head-commit/);
  });

  it('takes the text this run edited onto an open pull request, a title alone or a body alone', async (t) => {
    const f = await fixture(t, { behind: false });
    strictEqual(f.run(['--execute']).status, 0);
    fs.writeFileSync(path.join(f.dir, 'title.txt'), 'W8: retitled\n');
    const titled = f.run(['--execute', '--title-file', path.join(f.dir, 'title.txt')]);
    strictEqual(titled.status, 0, titled.stderr);
    deepStrictEqual(squashFiles(f), { title: 'W8: retitled (#100)\n', body: 'The intended body.\n' });
    fs.writeFileSync(path.join(f.dir, 'body.txt'), 'A body set on the open pull request.\n');
    const bodied = f.run(['--execute', '--body-file', path.join(f.dir, 'body.txt')]);
    strictEqual(bodied.status, 0, bodied.stderr);
    deepStrictEqual(squashFiles(f), { title: 'W8: retitled (#100)\n', body: 'A body set on the open pull request.\n' });
  });

  it('takes an edit the owner made on GitHub', async (t) => {
    const f = await fixture(t, { behind: false });
    strictEqual(f.run(['--execute']).status, 0);
    const prs = f.gh().prs;
    prs[0] = { ...prs[0], title: 'Edited on GitHub', body: 'Edited body.\r\n' };
    f.setGh({ prs });
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    deepStrictEqual(squashFiles(f), { title: 'Edited on GitHub (#100)\n', body: 'Edited body.\n' });
  });

  it('prints no squash command when the pull request text would be refused, and says why', async (t) => {
    const f = await fixture(t, { behind: false });
    strictEqual(f.run(['--execute']).status, 0);
    const dir = path.join(f.work, '.agentic-plugins/runs/landing', f.macroId, 'A');
    fs.rmSync(path.join(dir, 'squash-title.txt'));
    fs.rmSync(path.join(dir, 'squash-body.txt'));
    const prs = f.gh().prs;
    prs[0] = { ...prs[0], body: 'Intro\n\nBREAKING CHANGE: routed' };
    f.setGh({ prs });
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(r.json.merge_commands.length, 1, 'the rebase merge only');
    ok(r.json.notes.some((n) => /no squash command: pull request #100's body: line 3 is a breaking-change footer/.test(n)), JSON.stringify(r.json.notes));
    ok(!fs.existsSync(path.join(dir, 'squash-title.txt')));
  });
});

describe('land-prepare with the engineer CLI', () => {
  it('records the committed comparison through the real review-binding-record, keyed by the rebased head', async (t) => {
    const f = await fixture(t, { realEngineer: true });
    const before = f.git(f.work, 'rev-parse', BRANCH);
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    const head = f.git(f.work, 'rev-parse', BRANCH);
    ok(head !== before);
    // The child has no review: the engineer records no-reviews for the head,
    // and the helper reads that record back from the child's frontmatter.
    strictEqual(r.json.comparison.state, 'no-reviews');
    const m = /^review_bindings: (.*)$/m.exec(fs.readFileSync(f.childFile, 'utf8'));
    ok(m, 'the engineer wrote review_bindings');
    deepStrictEqual(Object.keys(JSON.parse(JSON.parse(m[1])).comparisons), [head]);
  });
});

describe('land-prepare dry run', () => {
  it('reports the next stage and changes no ref but the remote-tracking ones, no worktree and no pull request', async (t) => {
    const f = await fixture(t);
    const before = f.refs();
    const r = f.run([]);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(r.json.mode, 'dry-run');
    strictEqual(r.json.stage, 'rebase');
    strictEqual(r.json.fresh, false);
    deepStrictEqual(f.refs(), before);
    strictEqual(f.worktrees(), 1);
    deepStrictEqual(f.engineerCalls(), []);
    ok(!f.gh().log.some((a) => ['create', 'edit'].includes(a[1])));
  });
});

// ADR-0072 Decision 2, item 3 — the known limits deferred at the critique cap
// travel in the landing pull request's body, once.
describe('land-prepare known limits deferred at the critique cap', () => {
  // A record as the persona writes it (lib/critique-outcome.mjs, v 1): one
  // finding deferred at the cap, one deferred earlier by the rare-path rule.
  const OUTCOME = {
    v: 1, run: 4, attempt: null, round: 3, limit: 3, status: 'recorded', source: 'findings',
    review_attempt: 'review-attempt-3', settled_run_id: 'review-20261201T000000Z-abc123', findings_digest: 'a'.repeat(64), open_critical: 0, open_major: 0,
    deferred: [
      { id: 'F2', severity: 'MAJOR', limit: 'A retry after a crash may list the run twice.', deferred_at_cap: true, deferred_round: 3 },
      { id: 'F1', severity: 'MAJOR', limit: 'Rare path, deferred before the cap.', deferred_at_cap: false, deferred_round: 2 },
    ],
    tree: null, since: { after: null, truncated: 0, orphans: [], gaps: [] }, recorded_at: '2026-12-01T00:00:00Z',
  };
  const SECTION = 'Known limits deferred at the critique cap (ADR-0072):\n- F2 (MAJOR): A retry after a crash may list the run twice.';
  const edits = (f) => f.gh().log.filter((a) => a[0] === 'pr' && a[1] === 'edit').length;

  it('opens the pull request with the section, and a rerun leaves it as it is', async (t) => {
    const f = await fixture(t, { behind: false, outcome: OUTCOME });
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.gh().prs[0].body, `The intended body.\n\n${SECTION}\n`);
    deepStrictEqual(r.json.deferred_limits.limits.map((l) => l.id), ['F2']);
    const again = f.run(['--execute']);
    strictEqual(again.status, 0, again.stderr);
    deepStrictEqual(again.json.actions, []);
    strictEqual(edits(f), 0);
    // The squash body is the pull request's, the section in it.
    strictEqual(fs.readFileSync(path.join(f.work, '.agentic-plugins/runs/landing', f.macroId, 'A', 'squash-body.txt'), 'utf8'), `The intended body.\n\n${SECTION}\n`);
  });

  it('adds the section to a pull request without it, and replaces a stale one, keeping the rest of its body', async (t) => {
    const f = await fixture(t, { behind: false, outcome: OUTCOME });
    strictEqual(f.run(['--execute']).status, 0);
    let prs = f.gh().prs;
    prs[0] = { ...prs[0], body: 'Opened by hand, no section.' };
    f.setGh({ prs });
    const added = f.run(['--execute']);
    strictEqual(added.status, 0, added.stderr);
    strictEqual(f.gh().prs[0].body, `Opened by hand, no section.\n\n${SECTION}\n`);
    prs = f.gh().prs;
    prs[0] = { ...prs[0], body: 'Opened by hand.\n\nKnown limits deferred at the critique cap (ADR-0072):\n- F9 (MAJOR): stale\n\nTrailing note.' };
    f.setGh({ prs });
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.gh().prs[0].body, `Opened by hand.\n\nTrailing note.\n\n${SECTION}\n`);
    ok(r.json.actions.some((a) => /known limits/.test(a)), r.json.actions.join('; '));
  });

  it('puts the section right on an open pull request whose CI failed, before any ready stage', async (t) => {
    // The edit of an open pull request's body does not wait for the ready
    // stage: an owner reading a failed (or still running) pull request sees
    // the known limits too.
    const f = await fixture(t, { behind: false, outcome: OUTCOME });
    f.setGh({ ci: 'failure' });
    strictEqual(f.run(['--execute']).status, 4);
    const prs = f.gh().prs;
    prs[0] = { ...prs[0], body: 'Opened by hand, no section.' };
    f.setGh({ prs });
    const r = f.run(['--execute']);
    strictEqual(r.status, 4, r.stderr);
    strictEqual(r.json.stage, 'ci-failed');
    strictEqual(f.gh().prs[0].body, `Opened by hand, no section.\n\n${SECTION}\n`);
    ok(r.json.actions.some((a) => /known limits/.test(a)), r.json.actions.join('; '));
  });

  it("keeps the section once in the owner's --body-file, which may hold it already", async (t) => {
    const f = await fixture(t, { behind: false, outcome: OUTCOME });
    fs.writeFileSync(path.join(f.dir, 'body.txt'), `The owner's body.\n\n${SECTION}\n`);
    const r = f.run(['--execute', '--body-file', path.join(f.dir, 'body.txt')]);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.gh().prs[0].body, `The owner's body.\n\n${SECTION}\n`);
  });

  it('puts the section back when the owner removes it during the CI wait, before the merge commands', async (t) => {
    const f = await fixture(t, { behind: false, outcome: OUTCOME });
    strictEqual(f.run(['--execute']).status, 0);
    f.setGh({ stripLimits: true });
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.gh().stripLimits, false, 'the owner edit happened');
    strictEqual(f.gh().prs[0].body, `The intended body.\n\n${SECTION}\n`);
    ok(r.json.actions.some((a) => /known limits/.test(a)), r.json.actions.join('; '));
    strictEqual(r.json.merge_commands.length, 2);
  });

  it("puts the section back after the owner's --body-file too, when it is removed during the CI wait (critique round 1, C1-F1)", async (t) => {
    const f = await fixture(t, { behind: false, outcome: OUTCOME });
    fs.writeFileSync(path.join(f.dir, 'body.txt'), "The owner's body.\n");
    const bodyArgs = ['--execute', '--body-file', path.join(f.dir, 'body.txt')];
    strictEqual(f.run(bodyArgs).status, 0);
    f.setGh({ stripLimits: true });
    const r = f.run(bodyArgs);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.gh().stripLimits, false, 'the owner edit happened');
    strictEqual(f.gh().prs[0].body, `The owner's body.\n\n${SECTION}\n`);
    strictEqual(r.json.deferred_limits.carried, true);
    strictEqual(r.json.merge_commands.length, 2);
  });

  it('prints no merge command of either kind for a ready pull request whose body lacks the section (critique round 1, C1-F1)', async (t) => {
    const f = await fixture(t, { behind: false, outcome: OUTCOME });
    strictEqual(f.run(['--execute']).status, 0);
    const prs = f.gh().prs;
    prs[0] = { ...prs[0], body: 'Edited on GitHub, no section.' };
    f.setGh({ prs });
    // A dry run reads it and edits nothing: the report withholds both commands.
    const dry = f.run([]);
    strictEqual(dry.status, 0, dry.stderr);
    strictEqual(dry.json.stage, 'ready');
    strictEqual(dry.json.deferred_limits.carried, false);
    deepStrictEqual(dry.json.merge_commands, []);
    ok(dry.json.notes.some((n) => /no merge command: .*known limits/.test(n)), JSON.stringify(dry.json.notes));
    strictEqual(f.gh().prs[0].body, 'Edited on GitHub, no section.');
  });

  it('prints no merge command in a dry run whose known limits cannot be read (refine-verify)', async (t) => {
    const f = await fixture(t, { behind: false, outcome: OUTCOME });
    strictEqual(f.run(['--execute']).status, 0);
    const dry = f.run([], { FAKE_OUTCOME_REPLY: JSON.stringify({ state: 'ok', outcome: { ...OUTCOME, status: 'unrecorded' } }) });
    strictEqual(dry.status, 0, dry.stderr);
    strictEqual(dry.json.stage, 'ready');
    strictEqual(dry.json.deferred_limits.state, 'unknown');
    deepStrictEqual(dry.json.merge_commands, []);
    ok(dry.json.notes.some((n) => /no merge command: the known limits .*cannot be read/.test(n)), JSON.stringify(dry.json.notes));
  });

  it('opens with the default line when the commit body held only a resolved section (refine-verify)', async (t) => {
    const f = await fixture(t, { behind: false, withBody: false, outcome: { ...OUTCOME, deferred: [OUTCOME.deferred[1]] } });
    // The commit body is only the section: amend the branch commit's message.
    f.git(f.work, 'switch', '-q', BRANCH);
    fs.writeFileSync(path.join(f.dir, 'msg2.txt'), `feat(plugin/orchestrator): add a\n\n${SECTION}\n\nWorkflow-ID: ${CHILD}\n`);
    f.git(f.work, 'commit', '-q', '--amend', '--cleanup=verbatim', '-F', path.join(f.dir, 'msg2.txt'));
    f.git(f.work, 'switch', '-q', 'main');
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.gh().prs[0].body, `Subtask A of ${f.macroId}.\n`);
  });

  it('leaves the default line, never a blank body, when only a resolved section was there (critique round 1, C1-F8)', async (t) => {
    const f = await fixture(t, { behind: false, outcome: { ...OUTCOME, deferred: [OUTCOME.deferred[1]] } });
    strictEqual(f.run(['--execute']).status, 0);
    const prs = f.gh().prs;
    prs[0] = { ...prs[0], body: SECTION };
    f.setGh({ prs });
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.gh().prs[0].body, `Subtask A of ${f.macroId}.\n`);
  });

  it('removes a stale section once the record lists none deferred at the cap', async (t) => {
    const f = await fixture(t, { behind: false, outcome: { ...OUTCOME, deferred: [OUTCOME.deferred[1]] } });
    strictEqual(f.run(['--execute']).status, 0);
    const prs = f.gh().prs;
    prs[0] = { ...prs[0], body: `Body.\n\n${SECTION}` };
    f.setGh({ prs });
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.gh().prs[0].body, 'Body.\n');
  });

  it("refuses an open pull request whose body the edit would refuse, before the branch moves", async (t) => {
    const f = await fixture(t, { behind: true, outcome: OUTCOME });
    const before = f.refs();
    f.setGh({ prs: [{ number: 7, url: 'u', state: 'OPEN', baseRefName: 'main', headRefName: BRANCH, createdAt: new Date().toISOString(), isCrossRepository: false, title: 'T', body: 'Intro\n\nRelease-As: 9.9.9' }] });
    const r = f.run(['--execute']);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'bad-body');
    deepStrictEqual(f.refs(), before);
    strictEqual(f.git(f.origin, 'branch', '--list', BRANCH), '');
  });

  it('refuses before any write when the record cannot be read, and a dry run says so', async (t) => {
    const f = await fixture(t, { behind: false, outcome: OUTCOME });
    const before = f.refs();
    const reply = { FAKE_OUTCOME_REPLY: JSON.stringify({ state: 'later-version', outcome: null }) };
    const r = f.run(['--execute'], reply);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'limits-unknown');
    deepStrictEqual(f.refs(), before);
    strictEqual(f.gh().prs.length, 0);
    strictEqual(f.git(f.origin, 'branch', '--list', BRANCH), '');
    const dry = f.run([], reply);
    strictEqual(dry.status, 0, dry.stderr);
    strictEqual(dry.json.deferred_limits.state, 'unknown');
    ok(dry.json.notes.some((n) => /known limits .*--execute would refuse/.test(n)), JSON.stringify(dry.json.notes));
  });

  it('reads the record through the real engineer critique-outcome', async (t) => {
    const f = await fixture(t, { behind: false, outcome: OUTCOME, realEngineer: true });
    const r = f.run([]);
    strictEqual(r.status, 0, r.stderr);
    deepStrictEqual(r.json.deferred_limits, { state: 'listed', reason: null, limits: [{ id: 'F2', severity: 'MAJOR', limit: 'A retry after a crash may list the run twice.' }], carried: null });
  });
});

// ADR-0073 Decision 5, item 2 — the limits a refine run left in the engineer's
// code limits record travel in the landing pull request's body beside the
// critique cap's, under their own heading, once.
describe('land-prepare known limits deferred at the refine cap', () => {
  const OUTCOME = {
    v: 1, run: 4, attempt: null, round: 3, limit: 3, status: 'recorded', source: 'findings',
    review_attempt: 'review-attempt-3', settled_run_id: 'review-20261201T000000Z-abc123', findings_digest: 'a'.repeat(64), open_critical: 0, open_major: 0,
    deferred: [{ id: 'F2', severity: 'MAJOR', limit: 'A retry after a crash may list the run twice.', deferred_at_cap: true, deferred_round: 3 }],
    tree: null, since: { after: null, truncated: 0, orphans: [], gaps: [] }, recorded_at: '2026-12-01T00:00:00Z',
  };
  const CRITIQUE = 'Known limits deferred at the critique cap (ADR-0072):\n- F2 (MAJOR): A retry after a crash may list the run twice.';
  // A record as the engineer writes it (lib/code-limits.mjs, v 1): one
  // deferred entry, one the owner accepted at the critique cap, the same
  // finding id as the critique cap's (never merged).
  const DEF = { id: 'K-1', key: 'finding:F2', state: 'deferred', severity: 'MAJOR', statement: 'A retry may list twice.', why: 'Only after a crash.', revisit: 'When the ledger is rewritten.', origin: { kind: 'refine-run', run: 'rr-20261213T000000Z-abcdef' }, written_at: '2026-12-13T00:00:00Z' };
  const ACC = { id: 'K-2', key: 'finding:F4', state: 'accepted', severity: 'CRITICAL', statement: 'No lock on X.', effect: 'A race may lose a write.', revisit: 'Next release.', origin: { kind: 'gate', gate: 'critique-cap', exit: 'accept-known-limit', decided_at: '2026-12-13T01:00:00Z' }, accepted_by: { gate: 'critique-cap', exit: 'accept-known-limit', decided_at: '2026-12-13T01:00:00Z' }, written_at: '2026-12-13T01:00:00Z' };
  const CODE_LIMITS = { v: 1, next: 3, entries: [DEF, ACC], removed: [] };
  const REFINE = 'Known limits deferred at the refine cap (ADR-0073):\n'
    + '- K-1 (MAJOR): A retry may list twice. — why it does not change the verdict: Only after a crash.; revisit: When the ledger is rewritten.\n'
    + '- K-2 (CRITICAL): accepted at critique-cap (exit accept-known-limit, decided 2026-12-13T01:00:00Z): No lock on X. — effect: A race may lose a write.; revisit: Next release.';
  const STALE = 'Known limits deferred at the refine cap (ADR-0073):\n- K-9 (MINOR): old — why it does not change the verdict: w; revisit: r';
  const edits = (f) => f.gh().log.filter((a) => a[0] === 'pr' && a[1] === 'edit').length;
  const setBody = (f, text) => {
    const prs = f.gh().prs;
    prs[0] = { ...prs[0], body: text };
    f.setGh({ prs });
  };

  it('opens the pull request with both sections, the critique cap first, and a rerun leaves it as it is', async (t) => {
    const f = await fixture(t, { behind: false, outcome: OUTCOME, codeLimits: CODE_LIMITS });
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.gh().prs[0].body, `The intended body.\n\n${CRITIQUE}\n\n${REFINE}\n`);
    deepStrictEqual(r.json.refine_limits.limits.map((l) => l.id), ['K-1', 'K-2']);
    strictEqual(r.json.refine_limits.carried, true);
    strictEqual(r.json.deferred_limits.carried, true);
    strictEqual(r.json.merge_commands.length, 2);
    const again = f.run(['--execute']);
    strictEqual(again.status, 0, again.stderr);
    deepStrictEqual(again.json.actions, []);
    strictEqual(edits(f), 0);
  });

  it('replaces a stale refine section in an open pull request, keeping the rest of its body', async (t) => {
    const f = await fixture(t, { behind: false, codeLimits: CODE_LIMITS });
    strictEqual(f.run(['--execute']).status, 0);
    setBody(f, `Opened by hand.\n\n${STALE}\n\nTrailing note.`);
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.gh().prs[0].body, `Opened by hand.\n\nTrailing note.\n\n${REFINE}\n`);
    ok(r.json.actions.some((a) => /known limits/.test(a)), r.json.actions.join('; '));
    // The record lists none any more: the stale section goes, the rest stays.
    const empty = await fixture(t, { behind: false, codeLimits: { v: 1, next: 1, entries: [], removed: [] } });
    strictEqual(empty.run(['--execute']).status, 0);
    setBody(empty, `Body.\n\n${STALE}`);
    strictEqual(empty.run(['--execute']).status, 0);
    strictEqual(empty.gh().prs[0].body, 'Body.\n');
  });

  it('keeps each section once from a commit body that Phase 7 wrote with both', async (t) => {
    const f = await fixture(t, { behind: false, outcome: OUTCOME, codeLimits: CODE_LIMITS });
    f.git(f.work, 'switch', '-q', BRANCH);
    fs.writeFileSync(path.join(f.dir, 'msg2.txt'), `feat(plugin/orchestrator): add a\n\nThe intended body.\n\n${CRITIQUE}\n\n${REFINE}\n\nWorkflow-ID: ${CHILD}\n`);
    f.git(f.work, 'commit', '-q', '--amend', '--cleanup=verbatim', '-F', path.join(f.dir, 'msg2.txt'));
    f.git(f.work, 'switch', '-q', 'main');
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.gh().prs[0].body, `The intended body.\n\n${CRITIQUE}\n\n${REFINE}\n`);
    strictEqual(edits(f), 0);
  });

  it('refuses before any write when the installed engineer is too old to read the record, never reading it as none', async (t) => {
    const f = await fixture(t, { behind: false, codeLimits: CODE_LIMITS });
    const before = f.refs();
    const old = { FAKE_ENGINEER_OLD: '1' };
    const r = f.run(['--execute'], old);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'limits-unknown');
    match(r.json.detail, /refine run left in its code limits record cannot be read .*exited 2/);
    deepStrictEqual(f.refs(), before);
    strictEqual(f.gh().prs.length, 0);
    strictEqual(f.git(f.origin, 'branch', '--list', BRANCH), '');
    // Once ready, a dry run by the older engineer withholds both merge commands.
    strictEqual(f.run(['--execute']).status, 0);
    const dry = f.run([], old);
    strictEqual(dry.status, 0, dry.stderr);
    strictEqual(dry.json.stage, 'ready');
    strictEqual(dry.json.refine_limits.state, 'unknown');
    strictEqual(dry.json.merge_withheld, true);
    deepStrictEqual(dry.json.merge_commands, []);
    ok(dry.json.notes.some((n) => /no merge command: the known limits deferred at the refine cap cannot be read/.test(n)), JSON.stringify(dry.json.notes));
    // A child with no record is read without asking the engineer at all.
    const none = await fixture(t, { behind: false });
    strictEqual(none.run(['--execute'], old).status, 0);
    strictEqual(none.engineerCalls().filter((c) => c.args[0] === 'code-limits').length, 0);
  });

  it('is unknown for a later-version record or a reply it does not know', async (t) => {
    const f = await fixture(t, { behind: false, codeLimits: CODE_LIMITS });
    for (const reply of [{ v: 1, state: 'later-version', record_v: null, entries: null, diagnostic: 'code_limits is a later version (v 2)' }, { v: 2, state: 'ok', record_v: 1, entries: [] }, 'not json']) {
      const r = f.run(['--execute'], { FAKE_CODE_LIMITS_REPLY: typeof reply === 'string' ? reply : JSON.stringify(reply) });
      strictEqual(r.status, 1, JSON.stringify(reply));
      strictEqual(r.json.refused, 'limits-unknown');
    }
  });

  it('withholds the merge for a body that lost only the refine section, and puts it back during the CI wait', async (t) => {
    const f = await fixture(t, { behind: false, outcome: OUTCOME, codeLimits: CODE_LIMITS });
    strictEqual(f.run(['--execute']).status, 0);
    setBody(f, `The intended body.\n\n${CRITIQUE}`);
    const dry = f.run([]);
    strictEqual(dry.status, 0, dry.stderr);
    strictEqual(dry.json.deferred_limits.carried, true);
    strictEqual(dry.json.refine_limits.carried, false);
    deepStrictEqual(dry.json.merge_commands, []);
    ok(dry.json.notes.some((n) => /no merge command: .*refine cap as recorded/.test(n)), JSON.stringify(dry.json.notes));
    // Restored, then removed again by an owner edit during the CI wait.
    strictEqual(f.run(['--execute']).status, 0);
    f.setGh({ stripRefine: true });
    const r = f.run(['--execute']);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(f.gh().stripRefine, false, 'the owner edit happened');
    strictEqual(f.gh().prs[0].body, `The intended body.\n\n${CRITIQUE}\n\n${REFINE}\n`);
    strictEqual(r.json.refine_limits.carried, true);
    strictEqual(r.json.merge_commands.length, 2);
    strictEqual(fs.readFileSync(path.join(f.work, '.agentic-plugins/runs/landing', f.macroId, 'A', 'squash-body.txt'), 'utf8'), `The intended body.\n\n${CRITIQUE}\n\n${REFINE}\n`);
  });

  it('refuses to rewrite an open pull request whose body cannot be read', async (t) => {
    const f = await fixture(t, { behind: false, codeLimits: CODE_LIMITS });
    strictEqual(f.run(['--execute']).status, 0);
    setBody(f, null);
    const r = f.run(['--execute']);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'pr-body-unreadable');
    strictEqual(edits(f), 0);
  });

  it('reads every archived copy of the child: identical ones land, differing ones refuse (owner O2)', async (t) => {
    const f = await fixture(t, { behind: false, codeLimits: CODE_LIMITS });
    const copy = path.join(path.dirname(f.childFile), `${CHILD}.copy.md`);
    fs.copyFileSync(f.childFile, copy);
    const same = f.run([]);
    strictEqual(same.status, 0, same.stderr);
    strictEqual(same.json.refine_limits.limits.length, 2);
    // The second copy holds a record the first does not.
    fs.writeFileSync(copy, fs.readFileSync(f.childFile, 'utf8').replace(/^code_limits: .*\n/m, ''));
    const r = f.run([]);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'child-ambiguous');
    // Copies whose entries render alike but differ in a field the body does
    // not show (the finding key) refuse too (review run 4c0cec).
    const other = { ...CODE_LIMITS, entries: [{ ...DEF, key: 'finding:F9' }, ACC] };
    fs.writeFileSync(copy, fs.readFileSync(f.childFile, 'utf8').replace(/^code_limits: .*$/m, `code_limits: ${JSON.stringify(JSON.stringify(other))}`));
    const hidden = f.run([]);
    strictEqual(hidden.status, 1);
    strictEqual(hidden.json.refused, 'child-ambiguous');
  });

  it("reads the archived child's record through the real engineer code-limits", async (t) => {
    const f = await fixture(t, { behind: false, codeLimits: CODE_LIMITS, realEngineer: true });
    ok(f.childFile.includes(`${path.sep}archive${path.sep}`), 'the child is archived');
    const r = f.run([]);
    strictEqual(r.status, 0, r.stderr);
    strictEqual(r.json.refine_limits.state, 'listed');
    const LAND = await import(pathToFileURL(path.join(REPO_ROOT, 'plugins/orchestrator/scripts/lib/land-prepare-plan.mjs')).href);
    deepStrictEqual(LAND.refineLimitsLines(r.json.refine_limits.limits).join('\n'), REFINE);
  });

  it('tells two later versions of the record apart through the real engineer, so the copies refuse (critique C2-F2)', async (t) => {
    const f = await fixture(t, { behind: false, codeLimits: { ...CODE_LIMITS, v: 2 }, realEngineer: true });
    const copy = path.join(path.dirname(f.childFile), `${CHILD}.copy.md`);
    fs.copyFileSync(f.childFile, copy);
    const same = f.run([]);
    strictEqual(same.json.refine_limits.state, 'unknown', same.stderr);
    strictEqual(same.json.refused ?? null, null, 'two copies of one later version are one record');
    fs.writeFileSync(copy, fs.readFileSync(f.childFile, 'utf8').replace(/^code_limits: .*$/m, `code_limits: ${JSON.stringify(JSON.stringify({ ...CODE_LIMITS, v: 3 }))}`));
    const r = f.run([]);
    strictEqual(r.status, 1);
    strictEqual(r.json.refused, 'child-ambiguous');
  });
});
