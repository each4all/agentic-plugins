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
const C = await import(resolve(REPO_ROOT, 'plugins/orchestrator/scripts/lib/continuation-records.mjs'));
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

  it('never continues: a readable macro with no gate stops orchestrator-no-continue (end-of-deliverable at done), writing nothing', async (t) => {
    const c = await macro(t);
    const bytes = await readFile(c.workflowPath, 'utf8');
    for (const boundary of ['macro-plan', 'macro-approve', 'macro-next', 'macro-done']) {
      const a = await check(c, boundary);
      deepStrictEqual([a.decision, a.reason, a.boundary], ['stop', boundary === 'macro-done' ? 'end-of-deliverable' : 'orchestrator-no-continue', boundary]);
      // W2: a plan with no subtasks proposes planning, not a dispatch.
      strictEqual(a.resume_command, '/orchestrator:plan');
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
    // W2: the gate's resolution is the approval, in the decision and the advice alike.
    match(gate.resume_command, /^\/orchestrator:approve --workflow=macro-plan-/);
    strictEqual(gate.session_advice.command, gate.resume_command);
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

// W2-orch-wiring (ADR-0074 Decisions 2, 5 and 6; owner decisions O1–O4 of
// 2026-12-11): each orchestrator proposal's one command and session advice
// come from the check. macroProposal is pure and runs on frontmatter objects;
// the check is run on a real macro only where its gathering is the subject.
describe('orchestrator: the macro proposal a check renders (W2)', () => {
  const ID = 'macro-plan-20261211T000000Z-abcdef';
  const sub = (id, status, blocked_by = []) => ({ id, status, blocked_by, verb: 'compose', branch: `feat/${id}` });
  const P = (fm, over = {}) => S.macroProposal({ fm, workflowId: ID, ...over });

  it('names the command the macro state calls for, first match wins', () => {
    const rows = [
      [{ awaiting_owner_gate: 'plan-approval', plan: { subtasks: [sub('A', 'pending')] } }, {}, `/orchestrator:approve --workflow=${ID}`, null, 'the owner gate plan-approval'],
      [{ awaiting_owner_gate: 'plan-conflict', plan: { subtasks: [sub('A', 'pending')] } }, { consensus: { current: true, command: '/runtime:consensus plan --task-file /x' } }, '/runtime:consensus plan --task-file /x', null, 'the owner gate plan-conflict'],
      [{ awaiting_owner_gate: 'plan-conflict', plan: { subtasks: [sub('A', 'pending')] } }, { consensus: { current: false } }, '/orchestrator:resume', null, 'the owner gate plan-conflict'],
      [{ plan: { subtasks: [] } }, {}, '/orchestrator:plan', null, null],
      // An empty plan is planned whatever gate is set: approve refuses it.
      [{ awaiting_owner_gate: 'plan-approval', plan: { subtasks: [] } }, {}, '/orchestrator:plan', null, 'the owner gate plan-approval'],
      // A current consensus round comes first, an empty plan's too: a re-plan would retire it.
      [{ awaiting_owner_gate: 'plan-conflict', plan: { subtasks: [] } }, { consensus: { current: true, command: '/runtime:consensus plan --task-file /x' } }, '/runtime:consensus plan --task-file /x', null, 'the owner gate plan-conflict'],
      [{ awaiting_owner_gate: 'plan-conflict', plan: { subtasks: [] } }, { consensus: { current: false } }, '/orchestrator:resume', null, 'the owner gate plan-conflict'],
      // A plan-set wrote with no subtasks is a "no work needed" plan: finalize closes it.
      [{ plan_approval_status: 'pending', awaiting_owner_gate: 'plan-approval', plan: { subtasks: [] } }, {}, `/orchestrator:finalize --workflow=${ID}`, null, 'the owner gate plan-approval'],
      [{ plan_approval_status: 'approved', plan: { subtasks: [] } }, {}, `/orchestrator:finalize --workflow=${ID}`, null, null],
      // Not while a conflict waits on the owner, its round not yet published.
      [{ plan_approval_status: 'pending', awaiting_owner_gate: 'plan-conflict', plan: { subtasks: [] } }, { consensus: null }, '/orchestrator:resume', null, 'the owner gate plan-conflict'],
      // A terminal macro the Stop hook's other gates block is the owner's to read.
      [{ terminal_marker: true, plan: { subtasks: [sub('A', 'completed')] } }, { archiveBlocked: ['no_active_engineer_children'] }, '/orchestrator:resume', null, null],
      // A done past session advice's command limit is not proposed.
      [{ plan: { subtasks: [sub('A'.repeat(500), 'in_progress')] } }, {}, '/orchestrator:resume', null, null],
      // A terminal macro is archived, an empty one too: plan refuses it.
      [{ terminal_marker: true, plan: { subtasks: [] } }, {}, `/orchestrator:resume archive ${ID}`, 'ready-to-archive', null],
      // A subtask id the done grammar refuses is the owner's to read.
      [{ plan: { subtasks: [sub('A B', 'in_progress')] } }, {}, '/orchestrator:resume', null, null],
      // One the grammar reads as another subtask is too: " A " parses as A.
      [{ plan: { subtasks: [sub(' A ', 'in_progress'), sub('A', 'pending')] } }, { subtaskId: ' A ' }, '/orchestrator:resume', null, null],
      [{ terminal_marker: true, plan: { subtasks: [sub('A', 'completed'), sub('B', 'deferred')] } }, {}, `/orchestrator:resume archive ${ID}`, 'ready-to-archive', null],
      [{ plan: { subtasks: [sub('A', 'completed'), sub('B', 'abandoned')] } }, {}, `/orchestrator:finalize --workflow=${ID}`, null, null],
      // The subtask the command acted on, in progress, waits on its landing even with another ready.
      [{ plan: { subtasks: [sub('A', 'in_progress'), sub('B', 'pending')] } }, { subtaskId: 'A' }, `/orchestrator:done A --workflow=${ID}`, null, null],
      [{ plan: { subtasks: [sub('A', 'completed'), sub('B', 'pending', ['A'])] } }, { subtaskId: 'A' }, `/orchestrator:next --workflow=${ID}`, 'new-deliverable', null],
      [{ plan: { subtasks: [sub('A', 'in_progress'), sub('B', 'pending', ['A'])] } }, {}, `/orchestrator:done A --workflow=${ID}`, null, null],
      [{ plan: { subtasks: [sub('A', 'deferred'), sub('B', 'pending', ['A'])] } }, {}, '/orchestrator:resume', null, null],
    ];
    for (const [fm, over, command, seam, needs] of rows) {
      const p = P(fm, over);
      deepStrictEqual([p.command, p.cleanSeam, p.needsConversation], [command, seam, needs], JSON.stringify(fm));
    }
  });

  it('takes from the advice file only what the session knows', () => {
    deepStrictEqual(S.checkAdviceHints({ backgroundTask: 'the plan-verify run r1', checkout: '/w' }), { backgroundTask: 'the plan-verify run r1', checkout: '/w' });
    for (const [hints, why] of [
      [{ command: '/orchestrator:next' }, /may name only/],
      [{ cleanSeam: 'new-deliverable' }, /may name only/],
      [{ measuredContext: {} }, /may name only/],
      [{ needsConversation: 'two\nlines' }, /one non-blank line/],
      [{ checkout: 'relative/dir' }, /absolute path/],
      [[], /JSON object/],
    ]) {
      let err = null;
      try { S.checkAdviceHints(hints); } catch (e) { err = e; }
      match(String(err?.message), why, JSON.stringify(hints));
    }
  });

  it('renders one command for the decision and the advice: approve while pending, next as a new seam after approval, done as the end of a deliverable', async (t) => {
    const c = await macro(t);
    const check = (boundary, over = {}) => S.continueCheck({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, boundary, env: noEnv(), resolveLevel: ON, readContext: NO_READING, ...over });
    await S.setPlan({ workflowPath: c.workflowPath, host: 'claude', subtasks: [sub('A', 'pending'), sub('B', 'pending', ['A'])] });
    // The level off still decides; the gate stays visible beside it, and the advice is the gate's.
    const off = await check('macro-plan', { resolveLevel: async () => ({ level: 'off', reason: 'not-yet-enabled', detail: null, stepBudget: null }) });
    deepStrictEqual([off.reason, off.detail.gate, off.session_advice.session], ['level-off', 'plan-approval', 'same']);
    match(off.session_advice.new_session, /\/orchestrator:approve --workflow=/);
    const full = { measured: { atOrOverThreshold: true, measuredAt: '2026-12-11T00:00:00Z', source: 'claude-transcript' }, sensor: { state: 'measured' } };
    const gatedFull = await check('macro-plan', { readContext: async () => full });
    deepStrictEqual([gatedFull.session_advice.session, /runtime:context capture/.test(gatedFull.session_advice.reason)], ['same', true]);
    const { frontmatter } = S.parseWorkflowFile(await readFile(c.workflowPath, 'utf8'));
    await S.approvePlan({ workflowPath: c.workflowPath, host: 'claude', expectHash: S.computePlanHash(frontmatter.plan.subtasks), repoRoot: c.repoRoot, env: noEnv() });
    const approved = await check('macro-approve');
    // The default level (off) still gives the first next after an approval
    // the advice of a new deliverable: level-off is no stop about the workflow.
    const offApproved = await check('macro-approve', { resolveLevel: async () => ({ level: 'off', reason: 'not-yet-enabled', detail: null, stepBudget: null }) });
    deepStrictEqual([offApproved.reason, offApproved.session_advice.session], ['level-off', 'new']);
    deepStrictEqual([approved.reason, approved.session_advice.session, approved.session_advice.rule_name], ['orchestrator-no-continue', 'new', approved.session_advice.rule_name]);
    match(approved.resume_command, /^\/orchestrator:next --workflow=/);
    strictEqual(approved.session_advice.command, approved.resume_command);
    // A background task the session launched keeps the step here, with no new-session command.
    const waiting = await check('macro-approve', { adviceHints: { backgroundTask: 'the engineer dispatch this session drives' } });
    deepStrictEqual([waiting.session_advice.session, waiting.session_advice.new_session.startsWith('none: ')], ['same', true]);
    // A measured context at the threshold advises a new session (an owner gate beside it kept same, above).
    const over = await check('macro-approve', { readContext: async () => full });
    // The macro's own stop comes first in the rule order; the reading decides the advice.
    deepStrictEqual([over.reason, over.session_advice.session, over.session_advice.rule], ['orchestrator-no-continue', 'new', 2]);
    const done = await check('macro-done', { subtaskId: 'A' });
    strictEqual(done.reason, 'end-of-deliverable');
    deepStrictEqual(done.evidence.subtask, 'A');
    // An unknown subtask reads as an unreadable macro, never as a guess.
    const unread = await check('macro-next', { subtaskId: 'Z' });
    strictEqual(unread.reason, 'unreadable');
    // It proposes the owner's resume, never a dispatch, and says what cannot be read.
    deepStrictEqual([unread.resume_command, unread.session_advice.command], ['/orchestrator:resume', '/orchestrator:resume']);
    match(S.continueCheckText(unread), /\nunreadable: the macro has no subtask "Z"$/);
    const unreadOff = await check('macro-next', { subtaskId: 'Z', resolveLevel: async () => ({ level: 'off', reason: 'not-yet-enabled', detail: null, stepBudget: null }) });
    deepStrictEqual([unreadOff.reason, unreadOff.resume_command], ['level-off', '/orchestrator:resume']);
    match(S.continueCheckText(unreadOff), /\nunreadable: /);
    // A pending peer run is no seam: the advice is the stop's, never a new deliverable's.
    await S.recordPendingEnsemble({ workflowPath: c.workflowPath, host: 'claude', phase: 'plan-verify', ensemble_type: 'plan-verify', run_id: 'r1', started_at: '2026-12-11T00:00:00Z' });
    const pending = await check('macro-approve');
    deepStrictEqual([pending.reason, pending.session_advice.session], ['peer-run-pending', 'either']);
    // Codex spells the same command for its host.
    match((await check('macro-approve', { host: 'codex', readContext: undefined })).resume_command, /^\$orchestrator:next --workflow=/);
    // A terminal macro is proposed its archive only while the Stop hook's
    // gates pass: an active engineer child blocks it.
    await S.setPlan({ workflowPath: c.workflowPath, host: 'claude', subtasks: [sub('A', 'completed'), sub('B', 'completed')] });
    await S.setMacroTerminal({ workflowPath: c.workflowPath, host: 'claude', terminalPhase: 'finalized', nextAction: 'archive' });
    const archive = await check('macro-done', { subtaskId: 'B' });
    deepStrictEqual([archive.resume_command, archive.session_advice.session], [`/orchestrator:resume archive ${S.parseWorkflowFile(await readFile(c.workflowPath, 'utf8')).frontmatter.workflow_id}`, 'either']);
    // (either: the peer run recorded pending above is no seam.)
    // A relative --repo-root reads the same checkout: the child scan takes
    // the resolved path, so the archive is not blocked by a refusal of its own.
    const { relative } = await import('node:path');
    const rel = await check('macro-done', { subtaskId: 'B', repoRoot: relative(process.cwd(), c.repoRoot) || '.' });
    strictEqual(rel.evidence.proposal, 'ready-to-archive');
    const { mkdir } = await import('node:fs/promises');
    const home = join(c.repoRoot, '.agentic-plugins', 'state', 'engineer', 'workflows');
    await mkdir(home, { recursive: true });
    const macroId = S.parseWorkflowFile(await readFile(c.workflowPath, 'utf8')).frontmatter.workflow_id;
    await writeFile(join(home, 'compose-20261211T000000Z-aaaaaa.md'), ['---', 'workflow_id: "compose-20261211T000000Z-aaaaaa"', `parent_workflow: "${macroId}"`, 'originating_subtask: "B"', 'terminal_marker: false', 'current_phase: "phase-1"', '---', ''].join('\n'));
    const blocked = await check('macro-done', { subtaskId: 'B' });
    deepStrictEqual([blocked.resume_command, blocked.evidence.proposal], ['/orchestrator:resume', 'archive-blocked:no_active_engineer_children']);
    match(S.continueCheckText(blocked), /\narchive blocked: no_active_engineer_children /);
  });
});

// W2 (O3 of 2026-12-11): done --no-commit's carried reason, bound to the
// subtask's archived owner and the rationale that file records.
describe('orchestrator: close-result-check (W2)', () => {
  const MACRO_ID = 'macro-plan-20261211T000000Z-abcdef';
  const DIGEST = 'a'.repeat(64);
  const detail = (rationale) => C.encodeDocument('next_step_detail', { v: 1, published_digest: DIGEST, for: { kind: 'done', verb: null, confidence: 'HIGH' }, session: null, recorded_at: '2026-12-11T00:00:00Z', args: {}, rationale });
  const child = ({ id = 'investigate-20261211T000000Z-aaaaaa', subtask = 'T1', terminal = true, phase = 'close-complete', rationale = 'answered with evidence only', confidence = 'HIGH' } = {}) => [
    '---',
    `workflow_id: "${id}"`,
    `parent_workflow: "${MACRO_ID}"`,
    `originating_subtask: "${subtask}"`,
    'git_baseline:',
    '  branch: "feat/t1"',
    `terminal_marker: ${terminal}`,
    `current_phase: "${phase}"`,
    'next_step_kind: "done"',
    `next_step_confidence: "${confidence}"`,
    ...(rationale === null ? [] : [`next_step_detail: ${JSON.stringify(detail(rationale))}`]),
    '---',
    '',
  ].join('\n');
  async function setup(t, { archive = [child()], active = [] } = {}) {
    const repoRoot = tmpDir(t, 'orchestrator-close-');
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot, env: noEnv() });
    const home = join(repoRoot, '.agentic-plugins', 'state', 'engineer');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(home, 'archive'), { recursive: true });
    await mkdir(join(home, 'workflows'), { recursive: true });
    const paths = [];
    for (const [i, text] of archive.entries()) { const p = join(home, 'archive', `c${i}.md`); await writeFile(p, text); paths.push(p); }
    for (const [i, text] of active.entries()) await writeFile(join(home, 'workflows', `a${i}.md`), text);
    const dir = tmpDir(t, 'orchestrator-close-result-');
    const result = async (doc) => { const p = join(dir, `r${Math.random().toString(16).slice(2)}.json`); await writeFile(p, JSON.stringify(doc)); return p; };
    return { repoRoot, paths, result };
  }
  const run = (s, resultFile, over = {}) => S.closeResultCheck({ repoRoot: s.repoRoot, macroId: MACRO_ID, subtaskId: 'T1', resultFile, ...over });
  const refused = (fn, why) => {
    let err = null;
    try { fn(); } catch (e) { err = e; }
    strictEqual(err?.name, 'CloseResultRefusal', String(err?.stack ?? err));
    match(err.message, why);
  };

  it('carries the reason the archived owner records', async (t) => {
    const s = await setup(t);
    const got = run(s, await s.result({ archived_to: s.paths[0], close_reason: 'answered with evidence only' }));
    deepStrictEqual([got.reason, got.child], ['answered with evidence only', 'investigate-20261211T000000Z-aaaaaa']);
    // The recorded owner names it too.
    strictEqual(run(s, await s.result({ archived_to: s.paths[0], close_reason: 'answered with evidence only' }), { owner: 'investigate-20261211T000000Z-aaaaaa' }).reason, 'answered with evidence only');
  });

  it('refuses a result it cannot bind', async (t) => {
    const s = await setup(t);
    const ok = { archived_to: s.paths[0], close_reason: 'answered with evidence only' };
    refused(() => run(s, 'relative.json'), /not absolute/);
    refused(() => run(s, join(s.repoRoot, 'missing.json')), /cannot be read/);
    refused(() => run(s, s.paths[0]), /not JSON/);
    const nullReason = await s.result({ ...ok, close_reason: '  ' });
    refused(() => run(s, nullReason), /close_reason is empty/);
    const other = await s.result({ ...ok, close_reason: 'a reason the agent wrote' });
    refused(() => run(s, other), /not the rationale/);
    const missing = await s.result({ ...ok, archived_to: join(s.repoRoot, 'a.md') });
    refused(() => run(s, missing), /cannot be read/);
    // A real archive of another subtask's owner binds nothing for this one.
    const both = await setup(t, { archive: [child(), child({ id: 'investigate-20261211T000000Z-dddddd', subtask: 'T2' })] });
    const theirs = await both.result({ ...ok, archived_to: both.paths[1] });
    refused(() => run(both, theirs), /is not an archived file of investigate-20261211T000000Z-aaaaaa/);
    refused(() => run(s, other, { subtaskId: 'T2' }), /no engineer workflow claims/);
    refused(() => run(s, other, { owner: 'investigate-20261211T000000Z-bbbbbb' }), /no workflow file left/);
  });

  it('refuses an owner still active, an unfinished close, a stale step and two claimants', async (t) => {
    const ok = (s) => s.result({ archived_to: s.paths[0], close_reason: 'answered with evidence only' });
    const active = await setup(t, { active: [child()] });
    const activeFile = await ok(active);
    refused(() => run(active, activeFile), /still active/);
    const open = await setup(t, { archive: [child({ terminal: false })] });
    const openFile = await ok(open);
    refused(() => run(open, openFile), /terminal marker is not the boolean true/);
    // A quoted "true", text after the value or a second marker line is no
    // finished close either.
    for (const terminal of ['"true"', 'true # closed', 'true\nterminal_marker: "true"']) {
      const odd = await setup(t, { archive: [child({ terminal })] });
      const oddFile = await ok(odd);
      refused(() => run(odd, oddFile), /terminal marker is not the boolean true/);
    }
    // An archive entry that is a link stands for no archive Phase 7 wrote.
    const linked = await setup(t, { archive: [] });
    const outside = join(tmpDir(t, 'orchestrator-close-outside-'), 'c.md');
    await writeFile(outside, child());
    const { symlink } = await import('node:fs/promises');
    const link = join(linked.repoRoot, '.agentic-plugins', 'state', 'engineer', 'archive', 'c0.md');
    await symlink(outside, link);
    const linkFile = await linked.result({ archived_to: link, close_reason: 'answered with evidence only' });
    refused(() => run(linked, linkFile), /not a regular file \(a link/);
    // A commit's archive printed no close result, whatever detail it kept.
    const committed = await setup(t, { archive: [child({ phase: 'commit-complete' })] });
    const committedFile = await ok(committed);
    refused(() => run(committed, committedFile), /not closed without a commit/);
    // The next step changed since the detail was written: no rationale is current.
    const moved = await setup(t, { archive: [child({ confidence: 'MEDIUM' })] });
    const movedFile = await ok(moved);
    refused(() => run(moved, movedFile), /records no done detail/);
    const two = await setup(t, { archive: [child(), child({ id: 'investigate-20261211T000000Z-cccccc' })] });
    const twoFile = await ok(two);
    refused(() => run(two, twoFile), /more than one engineer workflow claims/);
  });

  it('the CLI writes the reason to --reason-out and exits 3 on a refusal', async (t) => {
    const s = await setup(t);
    const dir = tmpDir(t, 'orchestrator-close-cli-');
    const out = join(dir, 'reason.txt');
    const good = await s.result({ archived_to: s.paths[0], close_reason: 'answered with evidence only' });
    const cli = (file) => spawnSync(process.execPath, [STATE_PATH, 'close-result-check', '--repo-root', s.repoRoot, '--macro-id', MACRO_ID, '--subtask-id', 'T1', '--result-file', file, '--reason-out', out], { encoding: 'utf8', env: noEnv() });
    const r = cli(good);
    strictEqual(r.status, 0, r.stderr);
    match(await readFile(out, 'utf8'), /^Reason carried from the close of investigate-20261211T000000Z-aaaaaa \(.*c0\.md\): answered with evidence only$/);
    const bad = cli(await s.result({ archived_to: s.paths[0], close_reason: 'typed elsewhere' }));
    deepStrictEqual([bad.status, bad.stdout], [3, '']);
  });
});
