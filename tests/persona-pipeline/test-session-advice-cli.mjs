// ADR-0074 Decision 6, item 1 — the proposal's seventh field, `session`, is
// filled from the one advice function through `state.mjs session-advice`,
// read-only, in each persona and in the orchestrator (a COPIED lib, held by
// tests/scripts/test-orchestrator-peer-snapshot-parity.mjs).
//
// Small: the bridge both CLIs call (sessionAdviceFromInput), for every copy:
// a non-terminal stop (an owner gate, which prints no footer) is `same` in
// each host's syntax; the other rules pass through; the inputs this slice
// refuses (a context reading read from a file, a continuing chain before any
// continuation exists, an unknown key, a checkout that cannot be found).
// Medium: per dispatcher (a persona's state.mjs and the orchestrator's), the
// subcommand's own branch, and the checkout it defaults to from git.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, strictEqual, throws } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { REPO_ROOT, personasFor } from './_personas.mjs';
import { tmpDir } from '../_tmp.mjs';

const COPIES = [
  ...personasFor('scripts/lib/session-advice.mjs').map((p) => ({ plugin: p, root: join(REPO_ROOT, 'plugins', p) })),
  { plugin: 'orchestrator', root: join(REPO_ROOT, 'plugins', 'orchestrator') },
];
const load = (root) => import(pathToFileURL(join(root, 'scripts', 'lib', 'session-advice.mjs')).href);
const CHECKOUT = '/work/repo';

for (const { plugin, root } of COPIES) {
  describe(`${plugin}: session advice from an input file (Decision 6, item 1)`, () => {
    const gate = { command: `/${plugin}:resume`, needsConversation: 'the owner rules on the pending gate' };

    for (const host of ['claude', 'codex']) {
      it(`a non-terminal stop (an owner gate) is same, in ${host} syntax`, async () => {
        const A = await load(root);
        const lines = A.sessionAdviceFromInput({ host, inputText: JSON.stringify(gate), defaultCheckout: CHECKOUT }).split('\n');
        const sigil = host === 'claude' ? '/' : '$';
        strictEqual(lines.length, 2);
        match(lines[0], /^- session: {2}same — the next step stays here: its resolution needs this conversation \(the owner rules on the pending gate\)$/);
        strictEqual(lines[1], `            new session: in ${CHECKOUT}: ${sigil}${plugin}:resume`);
      });
    }

    it('passes the other rules through, and json is the function\'s own result', async () => {
      const A = await load(root);
      const either = { command: `/${plugin}:resume`, resumes: 'wf-1' };
      const text = A.sessionAdviceFromInput({ host: 'claude', inputText: JSON.stringify(either), defaultCheckout: CHECKOUT });
      deepStrictEqual(text.split('\n'), A.sessionAdviceLines(A.sessionAdvice({ host: 'claude', checkout: CHECKOUT, ...either })));
      match(text, /^- session: {2}either — a new session works too/);
      const seam = { command: `/${plugin}:start`, cleanSeam: 'new-deliverable', checkout: '/other/checkout' };
      const json = JSON.parse(A.sessionAdviceFromInput({ host: 'codex', inputText: JSON.stringify(seam), defaultCheckout: null, format: 'json' }));
      deepStrictEqual(json, A.sessionAdvice({ host: 'codex', ...seam }));
      strictEqual(json.session, 'new');
    });

    it('refuses what this slice does not take', async () => {
      const A = await load(root);
      const run = (input, extra = {}) => () =>
        A.sessionAdviceFromInput({ host: 'claude', inputText: typeof input === 'string' ? input : JSON.stringify(input), defaultCheckout: CHECKOUT, ...extra });
      const cmd = { command: `/${plugin}:resume` };
      throws(run({ ...cmd, measuredContext: { atOrOverThreshold: true, measuredAt: '2026-12-07T00:00:00Z', source: 'x' } }), /never read from a file/);
      throws(run({ ...cmd, chainContinues: false }), /no continuation runs yet/);
      throws(run({ ...cmd, host: 'codex' }), /unknown input "host"/);
      throws(run('not json'), /not JSON/);
      throws(run('[]'), /must hold an object/);
      throws(run(cmd, { defaultCheckout: null }), /checkout could not be established/);
      throws(run(cmd, { format: 'yaml' }), /format must be text or json/);
      throws(run({}), /command must be one non-blank line/);
      throws(run({ ...cmd, checkout: null }), /checkout must name a directory when given/);
    });

    it('a checkout the file names wins over the default, which is asked for only when the file names none', async () => {
      const A = await load(root);
      let asked = 0;
      const fallback = () => { asked += 1; return '/default/checkout'; };
      const named = A.sessionAdviceFromInput({ host: 'claude', inputText: JSON.stringify({ command: `/${plugin}:resume`, checkout: '/named/checkout' }), defaultCheckout: fallback });
      strictEqual(named.split('\n')[1], `            new session: in /named/checkout: /${plugin}:resume`);
      strictEqual(asked, 0);
      const unnamed = A.sessionAdviceFromInput({ host: 'claude', inputText: JSON.stringify({ command: `/${plugin}:resume` }), defaultCheckout: fallback });
      strictEqual(unnamed.split('\n')[1], `            new session: in /default/checkout: /${plugin}:resume`);
      strictEqual(asked, 1);
    });
  });
}

describe('session-advice through each CLI dispatcher', () => {
  for (const plugin of [personasFor('scripts/lib/session-advice.mjs')[0], 'orchestrator']) {
    it(`${plugin} state.mjs prints the two lines, and refuses an unknown flag`, (t) => {
      const dir = tmpDir(t, 'session-advice-cli-');
      const input = join(dir, 'advice.json');
      writeFileSync(input, `${JSON.stringify({ command: `/${plugin}:resume`, checkout: CHECKOUT })}\n`);
      const cli = join(REPO_ROOT, 'plugins', plugin, 'scripts', 'state.mjs');
      const ok = spawnSync(process.execPath, [cli, 'session-advice', '--host', 'codex', '--input-file', input], { cwd: dir, encoding: 'utf8' });
      strictEqual(ok.status, 0, ok.stderr);
      deepStrictEqual(ok.stdout.split('\n'), [
        `- session:  either — a new session works too; type $${plugin}:resume there and it resumes`,
        `            new session: in ${CHECKOUT}: $${plugin}:resume`,
        '',
      ]);
      const bad = spawnSync(process.execPath, [cli, 'session-advice', '--host', 'codex', '--input-file', input, '--workflow-path', dir], { cwd: dir, encoding: 'utf8' });
      strictEqual(bad.status, 1);
      match(bad.stderr, /state.mjs session-advice: unexpected flag --workflow-path/);
      strictEqual(bad.stdout, '');
    });

    it(`${plugin} state.mjs defaults the checkout to the git toplevel it runs in, a name ending in a space kept`, (t) => {
      const repo = join(tmpDir(t, 'session-advice-git-'), 'work tree ');
      mkdirSync(join(repo, 'sub'), { recursive: true });
      const init = spawnSync('git', ['init', '-q', repo], { encoding: 'utf8' });
      strictEqual(init.status, 0, init.stderr);
      const input = join(repo, 'advice.json');
      writeFileSync(input, `${JSON.stringify({ command: `/${plugin}:resume` })}\n`);
      const cli = join(REPO_ROOT, 'plugins', plugin, 'scripts', 'state.mjs');
      // No runtime sensor resolves (the override names none): no reading.
      const out = spawnSync(process.execPath, [cli, 'session-advice', '--host', 'claude', '--input-file', input], { cwd: join(repo, 'sub'), encoding: 'utf8', env: { ...process.env, AGENTIC_RUNTIME_ROOT: join(repo, 'no-runtime') } });
      strictEqual(out.status, 0, out.stderr);
      const top = realpathSync(repo);
      strictEqual(out.stdout.split('\n')[1], `            new session: in ${top}: /${plugin}:resume`);
    });

    it(`${plugin} state.mjs takes the context reading from the runtime's sensor in this process, on Claude only (C2)`, (t) => {
      const dir = tmpDir(t, 'session-advice-sensor-');
      const runtime = join(dir, 'runtime');
      mkdirSync(join(runtime, '.claude-plugin'), { recursive: true });
      mkdirSync(join(runtime, 'scripts'), { recursive: true });
      writeFileSync(join(runtime, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'runtime', version: '0.107.0' }));
      const reading = { command: 'reading', status: 'measured', reason: null, measured_context: { atOrOverThreshold: true, measuredAt: '2026-12-10T05:00:00Z', source: 'stub sensor' } };
      writeFileSync(join(runtime, 'scripts', 'context.mjs'), `process.stdout.write(${JSON.stringify(JSON.stringify(reading))} + '\\n');\n`);
      const input = join(dir, 'advice.json');
      writeFileSync(input, `${JSON.stringify({ command: `/${plugin}:resume`, checkout: CHECKOUT })}\n`);
      const cli = join(REPO_ROOT, 'plugins', plugin, 'scripts', 'state.mjs');
      const env = { ...process.env, AGENTIC_RUNTIME_ROOT: runtime };
      const claude = spawnSync(process.execPath, [cli, 'session-advice', '--host', 'claude', '--input-file', input, '--format', 'json'], { cwd: dir, encoding: 'utf8', env });
      strictEqual(claude.status, 0, claude.stderr);
      deepStrictEqual([JSON.parse(claude.stdout).session, JSON.parse(claude.stdout).rule_name], ['new', 'measured-context']);
      const codex = spawnSync(process.execPath, [cli, 'session-advice', '--host', 'codex', '--input-file', input, '--format', 'json'], { cwd: dir, encoding: 'utf8', env });
      strictEqual(JSON.parse(codex.stdout).session, 'either', 'Codex never cites the context');
    });
  }
});
