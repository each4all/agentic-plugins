// ADR-0068 Decision 2, item 5 (implementation note of 2026-10-25, N3, N4) — a
// bootstrap with no dispatch linkage in a held lane is refused: the driver
// could not resume a workflow it does not know. A linked bootstrap continues
// its own lane's dispatch and is admitted as its operation. Every bootstrap of
// designer and founder is unlinked, so each is refused there. Nothing is
// refused before a hold-aware orchestrator marks the macro (N2, item 9).
//
// /start never writes a macro's child: its bootstrap carries no linkage (so a
// held lane refuses it, as below), and its resume writes a start workflow
// only, refusing any other before it writes.
//
// C109: nor does it resume a start workflow whose lifecycle ended and the Stop
// hook has not archived yet: Phase 7 recorded its commit or closed without one
// or, without a commit surface, the lifecycle's last write left the owner's
// publish (or nothing) as its next step. The append's --require-open refuses
// it under the write's own lock, writing nothing, and the block names the
// archive. A marker a verb's finish-verb left mid-lifecycle (the designer
// pause path, then a standalone verb) is turned off in the resume; an unmarked
// start and a legacy file without the marker resume as before.

import { describe, it } from 'node:test';
import { deepStrictEqual, ok, rejects, strictEqual } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { personaInfo } from './_personas.mjs';

const MACRO = 'macro-plan-20261025T000000Z-abcdef';
const OTHER_MACRO = 'macro-plan-20261025T000001Z-fedcba';
const SUBTASK = 'hold-persona';
const MARKER = { schema: 'agentic-holds-protocol-1', protocol: 1, written_by: 'orchestrator@test', at: '2026-10-25T00:00:00Z' };
const HOLD_ID = '0123456789abcdef';
const PERSONAS = ['engineer', 'designer', 'founder'];

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_')));

const scratch = [];
const tempDir = (prefix = 'op-') => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  scratch.push(d);
  return d;
};

async function withRepo(fn) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'op-unlinked-')));
  try {
    const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: cleanEnv() }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
    // The holds directory is the run's, never the tree's.
    writeFileSync(join(dir, '.git/info/exclude'), '.agentic-plugins/\n');
    writeFileSync(join(dir, 'README.md'), 'x\n');
    git('add', '.');
    git('commit', '-q', '-m', 'feat: base');
    return await fn({ dir, head: git('rev-parse', 'HEAD') });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true });
  }
}

const holdsPath = (dir, macro, rel = '') => join(dir, '.agentic-plugins/runs/autopilot/holds', macro, rel);
function holdsFile(dir, macro, rel, value) {
  const p = holdsPath(dir, macro, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, typeof value === 'string' ? value : `${JSON.stringify(value)}\n`);
}
const activate = (dir, macro = MACRO) => holdsFile(dir, macro, 'protocol.json', MARKER);
const hold = (overrides = {}) => ({
  schema: 'agentic-hold-1', hold_id: HOLD_ID, subtask_id: SUBTASK, branch: 'main', lane: '/lanes/hold-persona',
  child: null, state: 'held', set_by: 'owner', set_at: '2026-10-25T00:00:00Z', ...overrides,
});
const holdOn = (dir, overrides = {}, macro = MACRO, subtask = SUBTASK) => holdsFile(dir, macro, `holds/${subtask}.json`, hold({ subtask_id: subtask, ...overrides }));
const workflows = (dir, persona) => {
  const home = join(dir, personaInfo(persona).workflowDirRel);
  return existsSync(home) ? readdirSync(home).filter((n) => n.endsWith('.md')) : [];
};

const states = {};
for (const persona of PERSONAS) states[persona] = await import(pathToFileURL(personaInfo(persona).path('scripts/state.mjs')).href);
const fm = (state, p) => state.parseWorkflowFile(readFileSync(p, 'utf8')).frontmatter;

const create = (persona, dir, head, extra = {}) => states[persona].createWorkflow({
  repoRoot: dir, verb: 'investigate', host: 'claude', persona, originalRequest: 'x', env: cleanEnv(),
  gitBaseline: { branch: 'main', head, status_digest: '' }, ...extra,
});
const HELD = /branch 'main' is a held lane of macro-plan-20261025T000000Z-abcdef \(subtask hold-persona: hold 0123456789abcdef is held\).*\(ADR-0068 Decision 2, item 5\)/;
const UNREADABLE = /Cannot create workflow on branch 'main' — .* cannot be read .*whether the branch is a held lane cannot be told/;

for (const persona of PERSONAS) {
  describe(`${persona}: an unlinked bootstrap in a held lane`, () => {
    it('is refused once the macro is marked, writing nothing', () => withRepo(async ({ dir, head }) => {
      activate(dir);
      holdOn(dir);
      await rejects(create(persona, dir, head), HELD);
      deepStrictEqual(workflows(dir, persona), []);
    }));

    it('a /start bootstrap (workflow_type start) is refused alike', () => withRepo(async ({ dir, head }) => {
      activate(dir);
      holdOn(dir);
      await rejects(create(persona, dir, head, { workflowType: 'start' }), HELD);
      deepStrictEqual(workflows(dir, persona), []);
    }));

    it('before a hold-aware orchestrator ran (no marker, the parks of impl-lane-gate only), it writes as today', () => withRepo(async ({ dir, head }) => {
      holdsFile(dir, MACRO, `parks/${SUBTASK}.json`, { state: 'parked' });
      holdOn(dir);
      const { filePath } = await create(persona, dir, head);
      strictEqual(fm(states[persona], filePath).git_baseline.branch, 'main');
    }));

    it('is refused while a holds directory that may hold the branch cannot be read', () => withRepo(async ({ dir, head }) => {
      holdsFile(dir, MACRO, 'protocol.json', '{');
      await rejects(create(persona, dir, head), UNREADABLE);
      deepStrictEqual(workflows(dir, persona), []);
    }));
  });
}

describe('engineer: which holds refuse an unlinked bootstrap', () => {
  for (const [name, overrides] of [
    ['released', { state: 'released' }],
    ['retired', { state: 'retired' }],
    ['orphaned', { orphaned: { at: '2026-10-25T00:00:00Z', why: 'left the plan' } }],
    ['set on another branch', { branch: 'feat/other' }],
  ]) {
    it(`a hold ${name} refuses nothing`, () => withRepo(async ({ dir, head }) => {
      activate(dir);
      holdOn(dir, overrides);
      const { filePath } = await create('engineer', dir, head);
      strictEqual(fm(states.engineer, filePath).git_baseline.branch, 'main');
    }));
  }

  it('a hold set on a child refuses an unlinked bootstrap all the same (it creates no such child)', () => withRepo(async ({ dir, head }) => {
    activate(dir);
    holdOn(dir, { child: 'compose-20261025T000000Z-abcdef' });
    await rejects(create('engineer', dir, head), HELD);
  }));

  it('a held lane of a second macro is found beside an unmarked first', () => withRepo(async ({ dir, head }) => {
    // Listed first, its hold is not read: no hold-aware orchestrator runs for it.
    holdOn(dir, {}, 'macro-plan-20261024T000000Z-000000');
    activate(dir);
    holdOn(dir);
    await rejects(create('engineer', dir, head), HELD);
  }));

  it("an owner's record that cannot be read refuses it", () => withRepo(async ({ dir, head }) => {
    activate(dir);
    holdsFile(dir, MACRO, `holds/${SUBTASK}.json`, '{"schema":');
    await rejects(create('engineer', dir, head), UNREADABLE);
  }));

  it('a holds root that cannot be listed refuses it', () => withRepo(async ({ dir, head }) => {
    mkdirSync(join(dir, '.agentic-plugins/runs/autopilot'), { recursive: true });
    writeFileSync(join(dir, '.agentic-plugins/runs/autopilot/holds'), 'not a directory\n');
    await rejects(create('engineer', dir, head), UNREADABLE);
  }));

  it("a temporary file or a lock beside the records is no record, nor an entry of the holds root that names no macro", () => withRepo(async ({ dir, head }) => {
    activate(dir);
    writeFileSync(join(dir, '.agentic-plugins/runs/autopilot/holds/notes.txt'), 'x\n');
    holdsFile(dir, MACRO, 'holds/.lock', '');
    holdsFile(dir, MACRO, `holds/${SUBTASK}.json.tmp-1`, '{');
    const { filePath } = await create('engineer', dir, head);
    ok(existsSync(filePath));
  }));
});

describe('engineer: a linked bootstrap continues its lane', () => {
  it("the dispatch of the held lane's own subtask is not refused as unlinked", () => withRepo(async ({ dir, head }) => {
    activate(dir);
    holdOn(dir);
    // As its operation's first write (N4): one with none is refused (item 7,
    // test-hold-writer-inventory.mjs).
    const { filePath } = await create('engineer', dir, head, { parentWorkflow: MACRO, originatingSubtask: SUBTASK, operationDir: tempDir() });
    strictEqual(fm(states.engineer, filePath).originating_subtask, SUBTASK);
  }));

  it('a bootstrap linked to another subtask of the macro is refused in the held lane', () => withRepo(async ({ dir, head }) => {
    activate(dir);
    holdOn(dir);
    await rejects(create('engineer', dir, head, { parentWorkflow: MACRO, originatingSubtask: 'other-subtask' }), HELD);
  }));

  it("its own macro's marker that cannot be read is its operation's to judge, not this check's", () => withRepo(async ({ dir, head }) => {
    holdsFile(dir, MACRO, 'protocol.json', '{');
    // Refused by its operation's first write (N2), and with none by the writer
    // rule (item 7), never as unlinked.
    for (const extra of [{ operationDir: tempDir() }, {}]) {
      await rejects(create('engineer', dir, head, { parentWorkflow: MACRO, originatingSubtask: SUBTASK, ...extra }),
        (err) => /holds directory of macro-plan-20261025T000000Z-abcdef cannot be read/.test(err.message) && !UNREADABLE.test(err.message));
      deepStrictEqual(workflows(dir, 'engineer'), []);
    }
    // Linked to another macro, the same marker refuses it.
    rmSync(join(dir, personaInfo('engineer').workflowDirRel), { recursive: true, force: true });
    await rejects(create('engineer', dir, head, { parentWorkflow: OTHER_MACRO, originatingSubtask: SUBTASK }), UNREADABLE);
  }));

  it("its own macro's owner records that cannot be listed are its operation's to judge, not this check's", () => withRepo(async ({ dir, head }) => {
    activate(dir);
    holdsFile(dir, MACRO, 'holds', 'not a directory\n');
    const { filePath } = await create('engineer', dir, head, { parentWorkflow: MACRO, originatingSubtask: SUBTASK, operationDir: tempDir() });
    strictEqual(fm(states.engineer, filePath).originating_subtask, SUBTASK);
    rmSync(join(dir, personaInfo('engineer').workflowDirRel), { recursive: true, force: true });
    await rejects(create('engineer', dir, head), UNREADABLE);
  }));

  it("a bootstrap linked to another macro's subtask of the same id is refused in the held lane", () => withRepo(async ({ dir, head }) => {
    activate(dir);
    holdOn(dir);
    await rejects(create('engineer', dir, head, { parentWorkflow: OTHER_MACRO, originatingSubtask: SUBTASK }), HELD);
  }));
});

describe('engineer: a hold set while the bootstrap is written', () => {
  it('a hold set after the first read and before the workflow is published withdraws it', () => withRepo(async ({ dir, head }) => {
    activate(dir);
    let pending;
    // The create reads, finds no hold, and waits for the creation lock; the
    // hold is set before it can write.
    await states.engineer.withDirectoryLock(dir, async () => {
      pending = create('engineer', dir, head);
      await new Promise((r) => { setTimeout(r, 300); });
      holdOn(dir);
    });
    await rejects(pending, HELD);
    deepStrictEqual(workflows(dir, 'engineer'), [], 'withdrawn, not left on the lane');
  }));
});

describe('engineer: a /start lifecycle is never a macro child where holds are honoured', () => {
  const startChild = (dir, head) => create('engineer', dir, head, { workflowType: 'start', parentWorkflow: MACRO, originatingSubtask: SUBTASK });

  it('refused in a macro a hold-aware orchestrator runs for, writing nothing', () => withRepo(async ({ dir, head }) => {
    activate(dir);
    await rejects(startChild(dir, head), /a \/start lifecycle is never a macro's child \(ADR-0020 Sub-decision 6\)/);
    deepStrictEqual(workflows(dir, 'engineer'), []);
  }));

  it("refused while the macro's marker cannot be read", () => withRepo(async ({ dir, head }) => {
    holdsFile(dir, MACRO, 'protocol.json', '{');
    await rejects(startChild(dir, head), /a \/start lifecycle is never a macro's child/);
  }));

  it('before a hold-aware orchestrator ran, created as today', () => withRepo(async ({ dir, head }) => {
    const { filePath } = await startChild(dir, head);
    deepStrictEqual([fm(states.engineer, filePath).workflow_type, fm(states.engineer, filePath).originating_subtask], ['start', SUBTASK]);
  }));

  it('a verb-chain child of the same macro is created as before', () => withRepo(async ({ dir, head }) => {
    activate(dir);
    const { filePath } = await create('engineer', dir, head, { parentWorkflow: MACRO, originatingSubtask: SUBTASK });
    strictEqual(fm(states.engineer, filePath).workflow_type, 'verb-chain');
  }));
});

describe("engineer: the CLI's create", () => {
  it('refuses an unlinked bootstrap in a held lane, exiting 1 and writing nothing', () => withRepo(async ({ dir, head }) => {
    activate(dir);
    holdOn(dir);
    const textDir = tempDir('op-text-');
    writeFileSync(join(textDir, 'request.txt'), 'x\n');
    const r = spawnSync('node', [personaInfo('engineer').path('scripts/state.mjs'), 'create', '--repo-root', dir,
      '--verb', 'investigate', '--host', 'claude', '--persona', 'engineer', '--git-baseline-branch', 'main',
      '--git-baseline-head', head, '--status-digest', '', '--profile', 'default', '--original-request-file', join(textDir, 'request.txt'),
      '--current-phase', 'phase-0-bootstrap', '--next-action', 'Run investigate skill'], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
    strictEqual(r.status, 1, r.stderr);
    ok(HELD.test(r.stderr), r.stderr);
    deepStrictEqual(workflows(dir, 'engineer'), []);
  }));
});

// --- /start's blocks -----------------------------------------------------------

function regionBlocks(persona, dest, id) {
  const text = readFileSync(personaInfo(persona).path(dest), 'utf8');
  const begin = text.indexOf(`<!-- pipeline:begin ${id} -->`);
  const end = text.indexOf(`<!-- pipeline:end ${id} -->`);
  // Contract: the region this file runs — gone, the case would run nothing.
  ok(begin >= 0 && end > begin, `${persona}/${dest} holds region ${id}`);
  return [...text.slice(begin, end).matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).filter((b) => !/^\s*(?:mktemp -d |# Step 1: a private text directory)/.test(b));
}
const runBlock = (dir, block, persona) => spawnSync('bash', ['-c', block], {
  cwd: dir, encoding: 'utf8', env: { ...cleanEnv(), [`AGENTIC_${persona.toUpperCase()}_ROOT`]: personaInfo(persona).root },
});

for (const persona of PERSONAS) {
  describe(`${persona}: /start never writes a macro's child`, () => {
    it('its bootstrap block passes no dispatch linkage, and a held lane refuses it before any write', () => withRepo(async ({ dir }) => {
      const blocks = regionBlocks(persona, 'commands/start.md', 'start-bootstrap');
      const bootstrap = blocks.find((b) => b.includes(' create \\'));
      ok(bootstrap, 'the bootstrap block');
      for (const linkage of ['--parent-workflow', '--originating-subtask', 'AGENTIC_PARENT_WORKFLOW', 'AGENTIC_ORIGINATING_SUBTASK']) {
        ok(!bootstrap.includes(linkage), `the bootstrap passes no ${linkage}`);
      }
      activate(dir);
      holdOn(dir);
      // engineer's takes its arguments through an args file, designer's and
      // founder's the request through a text file.
      const textDir = tempDir('op-args-');
      writeFileSync(join(textDir, 'args.json'), JSON.stringify({ agentic_args: 1, text: 'a feature' }));
      writeFileSync(join(textDir, 'request.txt'), 'a feature\n');
      const filled = bootstrap.split("ARGS_DIR='<directory from step 1>'").join(`ARGS_DIR='${textDir}'`)
        .split("TEXT_DIR='<directory from step 1>'").join(`TEXT_DIR='${textDir}'`);
      ok(!filled.includes('<directory from step 1>'), 'every directory placeholder filled');
      const r = runBlock(dir, filled, persona);
      strictEqual(r.status, 1, r.stderr);
      ok(HELD.test(r.stderr), r.stderr);
      deepStrictEqual(workflows(dir, persona), []);
    }));
  });
}

describe("engineer: /start's resume leaves a macro's child as it is", () => {
  it('a verb-chain child in an active lane is refused before any write', () => withRepo(async ({ dir, head }) => {
    activate(dir);
    const { filePath } = await create('engineer', dir, head, { parentWorkflow: MACRO, originatingSubtask: SUBTASK });
    const resume = regionBlocks('engineer', 'commands/start.md', 'start-resume').find((b) => b.includes('WF_TYPE'));
    ok(resume, 'the resume block');
    const before = readFileSync(filePath, 'utf8');
    const r = runBlock(dir, resume, 'engineer');
    strictEqual(r.status, 1, r.stderr);
    ok(r.stderr.includes('is workflow_type=verb-chain, not start'), r.stderr);
    strictEqual(readFileSync(filePath, 'utf8'), before);
  }));
});

// C109 — a start whose lifecycle ended is not resumed; the rule in process,
// then the block that passes it (once per persona, since each start.md is
// generated).
describe('the start resume refuses a start workflow whose lifecycle ended, and resumes one a verb marked (C109)', () => {
  const setMarker = (p, line) => writeFileSync(p, readFileSync(p, 'utf8').replace(/^terminal_marker: .*\n/m, '').replace(/^(current_phase: .*\n)/m, `$1${line}`));
  const verbStep = { kind: 'verb', verb: 'critique', confidence: 'HIGH' };
  const resumeOf = (state, filePath, host = 'claude') => () => state.appendPhase({ workflowPath: filePath, host, clearNextStep: true, event: 'resumed', requireOpen: true, env: cleanEnv() });
  const refused = (persona) => new RegExp(`lifecycle has ended \\(terminal_marker is set, current_phase .*\\) and is not resumed \\(C109\\).*/${persona}:resume archive`);

  it('the lifecycle that ended is told from what the record holds, by commit surface', () => {
    const ended = (persona, f) => states[persona].lifecycleEnded({ terminal_marker: true, ...f });
    for (const persona of PERSONAS) {
      strictEqual(ended(persona, { current_phase: 'commit-complete' }), true, `${persona}: Phase 7 recorded its commit`);
      strictEqual(ended(persona, { current_phase: 'close-complete' }), true, `${persona}: closed without one`);
      strictEqual(ended(persona, { current_phase: 'summary-complete', next_step_kind: 'verb' }), false, `${persona}: a verb left it, its next step a verb`);
      strictEqual(ended(persona, { current_phase: 'summary-complete', next_step_kind: 'owner-decision' }), false, `${persona}: an owner decision`);
      strictEqual(ended(persona, { current_phase: 'summary-complete' }), false, `${persona}: a legacy file with no next step`);
      strictEqual(states[persona].lifecycleEnded({ terminal_marker: false, current_phase: 'commit-complete' }), false, `${persona}: the marker off`);
      strictEqual(states[persona].lifecycleEnded({ current_phase: 'commit-complete' }), false, `${persona}: no marker`);
    }
    // With a commit surface Phase 7 ends the lifecycle; a commit a verb asked
    // for is still to be made. Without one, the owner's publish is its end.
    strictEqual(ended('engineer', { current_phase: 'summary-complete', next_step_kind: 'commit' }), false);
    strictEqual(ended('engineer', { current_phase: 'summary-complete', next_step_kind: 'done' }), false);
    for (const persona of ['designer', 'founder']) {
      strictEqual(ended(persona, { current_phase: 'summary-complete', next_step_kind: 'commit' }), true, `${persona}: the owner publishes`);
      strictEqual(ended(persona, { current_phase: 'summary-complete', next_step_kind: 'done' }), true, `${persona}: nothing remains`);
    }
  });

  it("appendPhase's requireOpen refuses an ended lifecycle under its lock, writing nothing; it resumes one marked off, one without the marker, and one a verb marked, turning the marker off", () => withRepo(async ({ dir, head }) => {
    const state = states.engineer;
    const { filePath } = await create('engineer', dir, head, { workflowType: 'start' });
    const resume = resumeOf(state, filePath);
    setMarker(filePath, 'terminal_marker: false\n');
    strictEqual(fm(state, filePath).terminal_marker, false, 'a marker explicitly off');
    await resume();
    strictEqual(fm(state, filePath).host_history.at(-1).event, 'resumed');
    setMarker(filePath, '');
    ok(!('terminal_marker' in fm(state, filePath)), 'a legacy file without the marker');
    await resume();
    // A verb's own finish-verb on the start workflow, its next step a verb
    // and then a commit Phase 7 has not made: resumed, the marker turned off.
    for (const nextStep of [verbStep, { kind: 'commit', confidence: 'HIGH' }]) {
      await state.finishVerb({ workflowPath: filePath, host: 'claude', nextStep, env: cleanEnv() });
      deepStrictEqual([fm(state, filePath).terminal_marker, fm(state, filePath).current_phase], [true, 'summary-complete']);
      await resume();
      strictEqual(fm(state, filePath).terminal_marker, false, `${nextStep.kind}: the marker is off`);
      strictEqual(fm(state, filePath).host_history.at(-1).event, 'resumed');
    }
    for (const terminalPhase of ['commit-complete', 'close-complete']) {
      await state.setTerminal({ workflowPath: filePath, host: 'claude', terminalPhase, env: cleanEnv() });
      const before = readFileSync(filePath, 'utf8');
      await rejects(resume(), refused('engineer'));
      strictEqual(readFileSync(filePath, 'utf8'), before, `${terminalPhase}: nothing written`);
    }
    const before = readFileSync(filePath, 'utf8');
    // On Codex the refusal names the skill mention; no write that may be
    // refused opens an operation, whose transport precedes the lock.
    await rejects(resumeOf(state, filePath, 'codex')(), /Archive it \(\$engineer:resume archive\)/);
    await rejects(state.appendPhase({ workflowPath: filePath, host: 'claude', requireOpen: true, operationDir: tempDir(), openOperation: 'verb', env: cleanEnv() }), /opens, closes or joins no operation/);
    strictEqual(readFileSync(filePath, 'utf8'), before);
    // Without the flag the write is as before.
    await state.appendPhase({ workflowPath: filePath, host: 'claude', event: 'resumed', env: cleanEnv() });
  }));

  for (const persona of PERSONAS) {
    it(`${persona}: the resume block resumes a start a verb marked after a pause, turning the marker off, and refuses one whose lifecycle ended before any write, naming the archive`, () => withRepo(async ({ dir, head }) => {
      const state = states[persona];
      const block = regionBlocks(persona, 'commands/start.md', 'start-resume').find((b) => b.includes('WF_TYPE'));
      ok(block, 'the resume block');
      const { filePath } = await create(persona, dir, head, { workflowType: 'start' });
      const open = runBlock(dir, block, persona);
      strictEqual(open.status, 0, open.stderr);
      strictEqual(fm(state, filePath).host_history.at(-1).event, 'resumed');
      // The pause path (an unconverged Phase 4 turns the marker off with the
      // next step that resolves it), then that step run as a standalone verb,
      // whose interactive finish-verb marks the workflow terminal.
      await state.appendPhase({ workflowPath: filePath, host: 'claude', nextStep: { kind: 'verb', verb: 'refine', confidence: 'HIGH' }, clearTerminalMarker: true, event: 'updated', env: cleanEnv() });
      await state.finishVerb({ workflowPath: filePath, host: 'claude', nextStep: verbStep, env: cleanEnv() });
      strictEqual(fm(state, filePath).terminal_marker, true);
      const back = runBlock(dir, block, persona);
      strictEqual(back.status, 0, back.stderr);
      strictEqual(fm(state, filePath).terminal_marker, false, 'the lifecycle resumes, the marker off');
      strictEqual(fm(state, filePath).host_history.at(-1).event, 'resumed');
      // The lifecycle's own end: Phase 7's set-terminal, or the finish-verb
      // whose next step is the owner's publish.
      if (persona === 'engineer') await state.setTerminal({ workflowPath: filePath, host: 'claude', terminalPhase: 'commit-complete', env: cleanEnv() });
      else await state.finishVerb({ workflowPath: filePath, host: 'claude', nextStep: { kind: 'commit', confidence: 'HIGH' }, env: cleanEnv() });
      const before = readFileSync(filePath, 'utf8');
      const r = runBlock(dir, block, persona);
      strictEqual(r.status, 1, r.stderr);
      ok(r.stderr.includes('is not resumed (C109)'), r.stderr);
      ok(r.stderr.includes(`Archive it (/${persona}:resume archive), then start again.`), r.stderr);
      strictEqual(readFileSync(filePath, 'utf8'), before);
    }));
  }
});
