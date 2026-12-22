// ADR-0074 Decision 1 — the interactive_continue level, its own precedence,
// and the land grant resolver (plugins/runtime/scripts/lib/runtime-config.mjs,
// lib/land-grant.mjs, interactive-continue.mjs).
//
// Small cases call the functions with a fake git runner; one medium case runs
// real git in a temporary repository, for what only git decides (the push URL
// after pushurl and pushInsteadOf, a subdirectory's checkout root, the
// checkout's own configuration names).

import { describe, it } from 'node:test';
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  INTERACTIVE_CONTINUE_STEP_BUDGET,
  INTERACTIVE_CONTINUE_UNSET_LEVEL,
  loadInteractiveContinueConfig,
  parseLandGrants,
  scanInteractiveContinueConfig,
} from '../../plugins/runtime/scripts/lib/runtime-config.mjs';
import {
  LAND_GRANT_REASONS,
  bindingDigest,
  parsePushUrl,
  resolveLandGrant,
} from '../../plugins/runtime/scripts/lib/land-grant.mjs';
import { run as runCli } from '../../plugins/runtime/scripts/interactive-continue.mjs';
import { runCommand } from '../../plugins/runtime/scripts/doctor.mjs';
import { tmpDir } from '../_tmp.mjs';

const CLEAN_ENV = Object.freeze({ PATH: process.env.PATH, HOME: process.env.HOME });

function layers(t, { user = null, repo = null } = {}) {
  const home = tmpDir(t, 'ic-home-');
  const repoRoot = tmpDir(t, 'ic-repo-');
  if (user !== null) {
    fs.mkdirSync(path.join(home, '.agentic-plugins'));
    fs.writeFileSync(path.join(home, '.agentic-plugins', 'config.toml'), user);
  }
  if (repo !== null) {
    fs.mkdirSync(path.join(repoRoot, '.agentic-plugins'));
    fs.writeFileSync(path.join(repoRoot, '.agentic-plugins', 'config.toml'), repo);
  }
  return { home, repoRoot };
}

const load = ({ home, repoRoot }, env = CLEAN_ENV) => loadInteractiveContinueConfig({ repoRoot, homeDir: home, env });

describe('interactive_continue precedence (ADR-0074 Decision 1, item 3)', () => {
  it('unset in both layers is local, the shipped default (Decision 1, item 2; W1b), and either layer turns it off', (t) => {
    strictEqual(INTERACTIVE_CONTINUE_UNSET_LEVEL, 'local');
    const r = load(layers(t));
    deepStrictEqual([r.ok, r.level, r.reason], [true, 'local', 'default']);
    const user = load(layers(t, { user: 'interactive_continue = "off"\n' }));
    deepStrictEqual([user.level, user.reason], ['off', 'set-by-user']);
    const repo = load(layers(t, { repo: 'interactive_continue = "off"\n' }));
    deepStrictEqual([repo.level, repo.reason], ['off', 'lowered-by-repo']);
  });

  it('the report declares the continued-step budget, whatever the level (ADR-0074 Decision 4, item 3)', (t) => {
    strictEqual(INTERACTIVE_CONTINUE_STEP_BUDGET, 20);
    strictEqual(load(layers(t)).step_budget, 20);
    strictEqual(load(layers(t, { user: 'interactive_continue = "local"\n' })).step_budget, 20);
    strictEqual(load(layers(t, { user: 'interactive_continue = nope\n' })).step_budget, 20);
  });

  it('the user-global layer sets the level', (t) => {
    for (const level of ['off', 'local', 'land']) {
      const r = load(layers(t, { user: `interactive_continue = "${level}"\n` }));
      deepStrictEqual([r.ok, r.level, r.reason, r.user_level], [true, level, 'set-by-user', level]);
    }
  });

  it("a repository's file lowers the level", (t) => {
    const r = load(layers(t, { user: 'interactive_continue = "land"\n', repo: 'interactive_continue = "local"\n' }));
    deepStrictEqual([r.level, r.reason, r.repo_raise_ignored], ['local', 'lowered-by-repo', false]);
  });

  it("a repository's file never raises it, and the raise is reported", (t) => {
    const r = load(layers(t, { user: 'interactive_continue = "local"\n', repo: 'interactive_continue = "land"\n' }));
    deepStrictEqual([r.level, r.reason, r.repo_raise_ignored], ['local', 'set-by-user', true]);
    ok(r.ignored_repo_keys.includes('interactive_continue'));
    const unset = load(layers(t, { repo: 'interactive_continue = "land"\n' }));
    deepStrictEqual([unset.level, unset.repo_raise_ignored], ['local', true]);
  });

  it("grants in a repository's file are ignored and reported", (t) => {
    const r = load(layers(t, {
      user: 'interactive_continue = "land"\n',
      repo: 'interactive_continue_land_grants = "github.com/acme/app"\n',
    }));
    deepStrictEqual(r.grants, []);
    deepStrictEqual(r.ignored_repo_keys, ['interactive_continue_land_grants']);
  });

  it('a user-global path resolving to the repository file is refused (symlink and hard link)', (t) => {
    const symlinked = layers(t, { repo: 'interactive_continue = "land"\ninteractive_continue_land_grants = "github.com/acme/app"\n' });
    fs.mkdirSync(path.join(symlinked.home, '.agentic-plugins'));
    fs.symlinkSync(path.join(symlinked.repoRoot, '.agentic-plugins', 'config.toml'), path.join(symlinked.home, '.agentic-plugins', 'config.toml'));
    const a = load(symlinked);
    deepStrictEqual([a.ok, a.level, a.reason, a.grants], [false, 'off', 'aliased-config', []]);

    const linked = layers(t, { repo: 'interactive_continue = "land"\n' });
    fs.mkdirSync(path.join(linked.home, '.agentic-plugins'));
    fs.linkSync(path.join(linked.repoRoot, '.agentic-plugins', 'config.toml'), path.join(linked.home, '.agentic-plugins', 'config.toml'));
    deepStrictEqual([load(linked).level, load(linked).reason], ['off', 'aliased-config']);

    const same = layers(t, { user: 'interactive_continue = "land"\n' });
    const r = loadInteractiveContinueConfig({ repoRoot: same.home, homeDir: same.home, env: CLEAN_ENV });
    deepStrictEqual([r.level, r.reason], ['off', 'aliased-config']);
  });

  it('reports an invalid level value without echoing it', (t) => {
    const r = load(layers(t, { user: 'interactive_continue = "https://me:sentinel@example.com"\n' }));
    deepStrictEqual([r.ok, r.level, r.reason, r.user_level], [false, 'off', 'invalid-config', null]);
    ok(!JSON.stringify(r).includes('sentinel'));
  });
  it('an unreadable or invalid layer fails closed to off', (t) => {
    const dirAsFile = layers(t);
    fs.mkdirSync(path.join(dirAsFile.home, '.agentic-plugins', 'config.toml'), { recursive: true });
    deepStrictEqual([load(dirAsFile).ok, load(dirAsFile).level, load(dirAsFile).reason], [false, 'off', 'unreadable-config']);
    const dangling = layers(t, { user: 'interactive_continue = "land"\n' });
    fs.mkdirSync(path.join(dangling.repoRoot, '.agentic-plugins'));
    fs.symlinkSync(path.join(dangling.repoRoot, 'missing.toml'), path.join(dangling.repoRoot, '.agentic-plugins', 'config.toml'));
    deepStrictEqual([load(dangling).ok, load(dangling).level, load(dangling).reason], [false, 'off', 'unreadable-config']);
    const invalidUser = load(layers(t, { user: 'interactive_continue = "always"\n' }));
    deepStrictEqual([invalidUser.ok, invalidUser.level, invalidUser.reason], [false, 'off', 'invalid-config']);
    const invalidRepo = load(layers(t, { user: 'interactive_continue = "land"\n', repo: 'interactive_continue = ""\n' }));
    deepStrictEqual([invalidRepo.ok, invalidRepo.level], [false, 'off']);
  });

  it('is inert under an autopilot run, whatever the value names', (t) => {
    const l = layers(t, { user: 'interactive_continue = "land"\n' });
    for (const value of ['autopilot-20261207T000000Z-abcdef', 'x']) {
      const r = load(l, { ...CLEAN_ENV, AGENTIC_AUTOPILOT: value });
      deepStrictEqual([r.level, r.reason], ['off', 'autopilot']);
    }
    strictEqual(load(l, { ...CLEAN_ENV, AGENTIC_AUTOPILOT: '' }).level, 'land');
  });
});

describe('the strict scanner of the two keys (fail closed on what it cannot read)', () => {
  const scan = (text) => scanInteractiveContinueConfig(text);
  it('reads the plain forms, with a comment, and stops at the first table', () => {
    deepStrictEqual(scan('interactive_continue = "land" # mine\n').values, { interactive_continue: 'land' });
    deepStrictEqual(scan("interactive_continue = 'local'\n").values, { interactive_continue: 'local' });
    deepStrictEqual(scan('interactive_continue = off\r\n').values, { interactive_continue: 'off' });
    deepStrictEqual(scan('[t]\nother = "land"\n'), { values: {}, errors: [] });
    deepStrictEqual(scan('interactive_continue = "off" # a\u2028b\n'), { values: { interactive_continue: 'off' }, errors: [] });
    deepStrictEqual(scan('x = 1 # """\ninteractive_continue = "land"\n').errors, []);
  });
  it('reads text inside a value as that value, never as a key or a header (C1-F1)', () => {
    // Each line that looks like a setting is string content, TOML-valid.
    for (const text of [
      'note = """\ninteractive_continue = "land"\n"""\n',
      "note = '''\n[t]\ninteractive_continue = \"land\"\n'''\n",
      'notes = ["]", """\ninteractive_continue = "land"\ninteractive_continue_land_grants = "github.com/acme/app"\n"""]\n',
      'arr = [\n  [1, 2], # ]\n  "[x]",\n]\n',
      'quote = "a \\" interactive_continue = \\"land\\""\n',
      'when = 1979-05-27 07:32:00Z\nt = { a = 1, b = "}" }\n',
    ]) {
      deepStrictEqual(scan(text), { values: {}, errors: [] }, JSON.stringify(text));
    }
    // A `[marker]` inside a string hides nothing after it.
    deepStrictEqual(scan('notes = ["]", """\n[marker]\n"""]\ninteractive_continue = "off"\n'),
      { values: { interactive_continue: 'off' }, errors: [] });
  });
  it('refuses a respelled, escaped, dotted or misplaced key, a duplicate and another value form (C1-F1, C1-L1)', () => {
    for (const text of [
      'interactive-continue = "land"\n',
      'interactive.continue = "land"\n',
      '"interactive_continue" = "land"\n',
      '"interactive\\u005fcontinue" = "off"\n',
      'runtime.interactive_continue = "off"\n',
      '[t]\ninteractive_continue = "off"\n',
      '[interactive]\ncontinue = "off"\n',
      '[interactive_continue]\nx = 1\n',
      't = { interactive_continue = "off" }\n',
      'interactive = { continue = "off" }\n',
      't = { a = { interactive_continue = "off" } }\n',
      'x = [{ interactive_continue = "off" }]\n',
      '[t]\ninteractive = { continue = "off" }\n',
      'interactive_continue = "local"\ninteractive_continue = "land"\n',
      'interactive_continue = "la\\"nd"\n',
      'interactive_continue = ["land"]\n',
      'INTERACTIVE_CONTINUE = "land"\n',
      'interactive-continue = "off" # a\u2028b\n',
    ]) {
      ok(scan(text).errors.length > 0, `refused: ${JSON.stringify(text)}`);
    }
  });
  it('reads an unquoted value on its own line as the flat-key reader does', () => {
    deepStrictEqual(scan('model = provider/model\neffort = high # c\nautopilot_model = worker[1]\ninteractive_continue = "land"\n'),
      { values: { interactive_continue: 'land' }, errors: [] });
    deepStrictEqual(scan('\uFEFFmodel = x\ninteractive_continue = "local"\n'), { values: { interactive_continue: 'local' }, errors: [] });
    deepStrictEqual(scan('model =\ninteractive_continue = "local"\n'), { values: { interactive_continue: 'local' }, errors: [] });
    ok(scan('interactive_continue =\n').errors.length > 0, 'an empty level is refused');
  });
  it('fails closed, with a report, on nesting past its bound', () => {
    const r = scan(`x = ${'['.repeat(10000)}${']'.repeat(10000)}\ninteractive_continue = "land"\n`);
    ok(r.errors.some((e) => e.includes('nesting deeper than 64 levels')) && !Object.hasOwn(r.values, 'interactive_continue'), r.errors.join('; '));
    ok(scan(`x = ${'['.repeat(64)}${']'.repeat(64)}\n`).errors.length === 0);
  });
  it('fails closed on text it cannot read as TOML structure', () => {
    for (const text of [
      'arr = [\n  "a",\n',
      'note = """\nnever closed\n',
      's = "unterminated\ninteractive_continue = "off"\n',
      '[[invalid]\ninteractive_continue = "off"\n',
      'x = a"b\n',
      'just words\n',
      'bad = "\\q"\n',
    ]) {
      ok(scan(text).errors.length > 0, `refused: ${JSON.stringify(text)}`);
    }
  });
});

describe('the grant list', () => {
  it('parses host/owner/name entries, normalizes github hosts, collapses duplicates', () => {
    deepStrictEqual(parseLandGrants('github.com/Acme/App, www.github.com/acme/app\nghe.example.com/team/svc').grants, [
      { host: 'github.com', owner: 'Acme', name: 'App' },
      { host: 'ghe.example.com', owner: 'team', name: 'svc' },
    ]);
  });
  it('one invalid entry invalidates the whole list', () => {
    for (const bad of ['acme/app', 'github.com/acme/app.git', 'github.com/acme/app/x', 'http://github.com/a/b']) {
      const r = parseLandGrants(`github.com/ok/ok ${bad}`);
      deepStrictEqual(r.grants, []);
      ok(r.errors.length > 0, bad);
    }
  });
  it('an invalid list leaves the level as set', (t) => {
    const r = load(layers(t, { user: 'interactive_continue = "land"\ninteractive_continue_land_grants = "nope"\n' }));
    deepStrictEqual([r.ok, r.level, r.grants.length, r.grant_errors.length], [true, 'land', 0, 1]);
  });
});

describe('push URL transports', () => {
  it('qualifies https and ssh only', () => {
    for (const url of [
      'https://github.com/acme/app.git', 'https://user:tok@github.com:443/acme/app',
      'ssh://git@github.com/acme/app.git', 'ssh://git@github.com:22/acme/app', 'ssh://git@ssh.github.com:443/acme/app',
      'git@github.com:acme/app.git', 'github.com:acme/app',
    ]) {
      const r = parsePushUrl(url);
      deepStrictEqual([r.ok, r.host, r.owner, r.name], [true, 'github.com', 'acme', 'app'], url);
    }
    for (const [url, reason] of [
      ['http://github.com/acme/app', 'unqualified-transport'],
      ['https://github.com:8443/acme/app', 'unqualified-transport'],
      ['git://github.com/acme/app', 'unqualified-transport'],
      ['file:///srv/acme/app.git', 'unqualified-transport'],
      ['ext::ssh -o x github.com %S acme/app', 'unqualified-transport'],
      ['/srv/acme/app.git', 'unqualified-transport'],
      ['C:/repos/app', 'unqualified-transport'],
      ['https://github.com/acme', 'unresolvable-destination'],
      ['ssh://outside.example%2Fdemo@github.com/acme/app.git', 'unqualified-transport'],
      ['https://github.com/acme/app?x=1', 'unqualified-transport'],
      ['ssh://git@github.com/acme/app#frag', 'unqualified-transport'],
      ['SSH://git@github.com/acme/app', 'unqualified-transport'],
      ['https://github.com/acme/../evil/app', 'unresolvable-destination'],
      ['git@github.com:acme/app.git\n', 'unqualified-transport'],
    ]) {
      strictEqual(parsePushUrl(url).reason, reason, url);
    }
  });
});

// A fake git: the push URLs and the checkout's config names it answers.
// `names` are local-scope names; `scoped` are [scope, name] pairs. `checkout`
// answers rev-parse per cwd ({top, gitDir}), defaulting to the cwd itself.
function fakeGit({ top = null, checkout = null, pushUrls = ['git@github.com:acme/app.git'], names = [], scoped = [], onCall = null } = {}) {
  const calls = [];
  const runner = async (cmd, args, opts) => {
    calls.push([cmd, ...args]);
    onCall?.(args, calls);
    if (args[0] === 'rev-parse') {
      const at = checkout ? checkout(opts.cwd) : { top: top ?? opts.cwd, gitDir: `${top ?? opts.cwd}/.git` };
      return { ok: true, stdout: `${at.gitDir}\n${at.top}\n`, stderr: '' };
    }
    if (args[0] === 'remote') {
      const urls = typeof pushUrls === 'function' ? pushUrls() : pushUrls;
      return urls === null ? { ok: false, stdout: '', stderr: "error: No such remote 'origin'" } : { ok: true, stdout: urls.map((u) => `${u}\n`).join(''), stderr: '' };
    }
    if (args[0] === 'config') {
      const records = [...names.map((n) => ['local', n]), ...scoped].map(([scope, n]) => `${scope}\0${n}\0`);
      return { ok: true, stdout: records.join(''), stderr: '' };
    }
    return { ok: false, stdout: '', stderr: 'unexpected' };
  };
  return { runner, calls };
}

const GRANTED_USER = 'interactive_continue = "land"\ninteractive_continue_land_grants = "github.com/acme/app"\n';

async function grant(l, git, extra = {}) {
  return resolveLandGrant({ repoRoot: l.repoRoot, homeDir: l.home, env: CLEAN_ENV, runner: git.runner, ghRepo: 'github.com/acme/app', ...extra });
}

describe('the land grant resolver (ADR-0074 Decision 1, items 4 and 5)', () => {
  it('grants a listed repository whose push URL and gh target agree, with a digest', async (t) => {
    const l = layers(t, { user: GRANTED_USER });
    const r = await grant(l, fakeGit());
    deepStrictEqual([r.granted, r.reason, r.level], [true, 'granted', 'land']);
    strictEqual(r.binding.gh_repo, 'github.com/acme/app');
    strictEqual(r.binding_digest, bindingDigest({ ...r.binding, push_url: 'git@github.com:acme/app.git' }));
    ok(LAND_GRANT_REASONS.includes(r.reason));
  });

  it('denies each case with its own reason', async (t) => {
    const cases = [
      ['not listed', { user: 'interactive_continue = "land"\ninteractive_continue_land_grants = "github.com/acme/other"\n' }, {}, {}, 'not-listed'],
      ['no list', { user: 'interactive_continue = "land"\n' }, {}, {}, 'not-listed'],
      ['level local', { user: 'interactive_continue = "local"\ninteractive_continue_land_grants = "github.com/acme/app"\n' }, {}, {}, 'level-local'],
      ['unset level', { user: 'interactive_continue_land_grants = "github.com/acme/app"\n' }, {}, {}, 'level-local'],
      ['raised by the repo file', { user: 'interactive_continue = "local"\ninteractive_continue_land_grants = "github.com/acme/app"\n', repo: 'interactive_continue = "land"\n' }, {}, {}, 'level-local'],
      ['lowered by the repo file', { user: GRANTED_USER, repo: 'interactive_continue = "local"\n' }, {}, {}, 'level-local'],
      ['invalid list', { user: 'interactive_continue = "land"\ninteractive_continue_land_grants = "acme/app"\n' }, {}, {}, 'grants-invalid'],
      ['no push URL', { user: GRANTED_USER }, { pushUrls: null }, {}, 'unresolvable-destination'],
      ['two push URLs', { user: GRANTED_USER }, { pushUrls: ['git@github.com:acme/app.git', 'https://github.com/acme/app'] }, {}, 'ambiguous-destination'],
      ['local path', { user: GRANTED_USER }, { pushUrls: ['/srv/app.git'] }, {}, 'unqualified-transport'],
      ['ssh command in the checkout', { user: GRANTED_USER }, { names: ['core.sshcommand'] }, {}, 'transport-override'],
      ['remote transport override', { user: GRANTED_USER }, { names: ['remote.origin.receivepack'] }, {}, 'transport-override'],
      ['TLS off for a url', { user: GRANTED_USER }, { names: ['http.https://github.com/.sslverify'] }, {}, 'transport-override'],
      ['push URL elsewhere than gh', { user: 'interactive_continue = "land"\ninteractive_continue_land_grants = "github.com/acme/app github.com/evil/app"\n' }, { pushUrls: ['git@github.com:evil/app.git'] }, {}, 'gh-repo-mismatch'],
      ['no gh target', { user: GRANTED_USER }, {}, { ghRepo: null }, 'gh-repo-required'],
      ['a bad gh target', { user: GRANTED_USER }, {}, { ghRepo: 'acme/app' }, 'gh-repo-invalid'],
      ['a bad remote', { user: GRANTED_USER }, {}, { remote: '-x' }, 'remote-invalid'],
      ['a bad digest', { user: GRANTED_USER }, {}, { expectBindingDigest: 'abc' }, 'expect-invalid'],
      ['another digest', { user: GRANTED_USER }, {}, { expectBindingDigest: '0'.repeat(64) }, 'binding-changed'],
      ['autopilot', { user: GRANTED_USER }, {}, { env: { ...CLEAN_ENV, AGENTIC_AUTOPILOT: 'autopilot-x' } }, 'autopilot'],
      ['GH_REPO', { user: GRANTED_USER }, {}, { env: { ...CLEAN_ENV, GH_REPO: 'acme/app' } }, 'environment-override'],
      ['GIT_CONFIG_COUNT', { user: GRANTED_USER }, {}, { env: { ...CLEAN_ENV, GIT_CONFIG_COUNT: '1' } }, 'environment-override'],
      ['GIT_CONFIG_KEY_0', { user: GRANTED_USER }, {}, { env: { ...CLEAN_ENV, GIT_CONFIG_KEY_0: 'remote.origin.pushurl' } }, 'environment-override'],
      ['GIT_SSL_NO_VERIFY empty (git reads presence)', { user: GRANTED_USER }, {}, { env: { ...CLEAN_ENV, GIT_SSL_NO_VERIFY: '' } }, 'environment-override'],
      ['GIT_CONFIG_GLOBAL', { user: GRANTED_USER }, {}, { env: { ...CLEAN_ENV, GIT_CONFIG_GLOBAL: '/x' } }, 'environment-override'],
      ['autopilot set to blanks', { user: GRANTED_USER }, {}, { env: { ...CLEAN_ENV, AGENTIC_AUTOPILOT: '  ' } }, 'autopilot'],
      ['extra http header', { user: GRANTED_USER }, { names: ['http.extraheader'] }, {}, 'transport-override'],
      ['followed redirects', { user: GRANTED_USER }, { names: ['http.https://github.com/.followredirects'] }, {}, 'transport-override'],
      ['an override git reports in worktree scope', { user: GRANTED_USER }, { scoped: [['worktree', 'core.sshcommand']] }, {}, 'transport-override'],
      ['percent-encoded ssh authority', { user: GRANTED_USER }, { pushUrls: ['ssh://outside.example%2Fdemo@github.com/acme/app.git'] }, {}, 'unqualified-transport'],
      ['a push URL ending in a space', { user: GRANTED_USER }, { pushUrls: ['git@github.com:acme/app.git '] }, {}, 'unqualified-transport'],
      ['a blank push URL line', { user: GRANTED_USER }, { pushUrls: ['git@github.com:acme/app.git', ''] }, {}, 'ambiguous-destination'],
      ['core.worktree naming another checkout', { user: GRANTED_USER }, { checkout: (cwd) => (cwd.endsWith('-other') ? { top: cwd, gitDir: `${cwd}/.git` } : { top: `${cwd}-other`, gitDir: `${cwd}/.git` }) }, {}, 'checkout-unresolved'],
      ['GIT_SSH_COMMAND', { user: GRANTED_USER }, {}, { env: { ...CLEAN_ENV, GIT_SSH_COMMAND: 'ssh -o ProxyCommand=x' } }, 'environment-override'],
    ];
    for (const [label, cfg, gitOpts, extra, reason] of cases) {
      const r = await grant(layers(t, cfg), fakeGit(gitOpts), extra);
      deepStrictEqual([r.granted, r.reason], [false, reason], label);
      strictEqual(r.binding_digest, null, label);
    }
  });

  it('a grant revoked or lowered between two reads answers not granted on the second', async (t) => {
    const l = layers(t, { user: GRANTED_USER });
    const userFile = path.join(l.home, '.agentic-plugins', 'config.toml');
    strictEqual((await grant(l, fakeGit())).granted, true);
    fs.writeFileSync(userFile, 'interactive_continue = "land"\ninteractive_continue_land_grants = ""\n');
    strictEqual((await grant(l, fakeGit())).reason, 'not-listed');
    fs.writeFileSync(userFile, GRANTED_USER);
    const before = await grant(l, fakeGit());
    fs.mkdirSync(path.join(l.repoRoot, '.agentic-plugins'));
    fs.writeFileSync(path.join(l.repoRoot, '.agentic-plugins', 'config.toml'), 'interactive_continue = "local"\n');
    strictEqual((await grant(l, fakeGit(), { expectBindingDigest: before.binding_digest })).reason, 'level-local');
  });

  it('a change while the grant is read is binding-changed (re-read after its own reads)', async (t) => {
    const l = layers(t, { user: GRANTED_USER });
    let reads = 0;
    const moved = fakeGit({ pushUrls: () => (++reads === 1 ? ['git@github.com:acme/app.git'] : ['https://github.com/acme/app.git']) });
    strictEqual((await grant(l, moved)).reason, 'binding-changed');
    const userFile = path.join(l.home, '.agentic-plugins', 'config.toml');
    // Revoked during the second (final) configuration read: the policy is
    // read again after it.
    const secondConfigRead = (calls) => calls.filter((c) => c[1] === 'config').length === 2;
    const revoking = fakeGit({
      onCall: (args, calls) => {
        if (args[0] === 'config' && secondConfigRead(calls)) fs.writeFileSync(userFile, 'interactive_continue = "off"\n');
      },
    });
    strictEqual((await grant(l, revoking)).reason, 'binding-changed');
    fs.writeFileSync(userFile, GRANTED_USER);
    const regranting = fakeGit({
      onCall: (args, calls) => {
        if (args[0] === 'config' && secondConfigRead(calls)) {
          fs.writeFileSync(userFile, 'interactive_continue = "land"\ninteractive_continue_land_grants = "github.com/acme/app github.com/acme/lib"\n');
        }
      },
    });
    strictEqual((await grant(l, regranting)).reason, 'binding-changed', 'any change of the grant list between reads');
  });

  it('a push URL changed to another URL of the same repository changes the digest', async (t) => {
    const l = layers(t, { user: GRANTED_USER });
    const ssh = await grant(l, fakeGit());
    const https = await grant(l, fakeGit({ pushUrls: ['https://github.com/acme/app.git'] }), { expectBindingDigest: ssh.binding_digest });
    deepStrictEqual([https.granted, https.reason], [false, 'binding-changed']);
  });

  it('never prints the push URL or a credential in it', async (t) => {
    const l = layers(t, { user: GRANTED_USER });
    const r = await grant(l, fakeGit({ pushUrls: ['https://me:s3cret@github.com/acme/app.git'] }));
    strictEqual(r.granted, true);
    ok(!JSON.stringify(r).includes('s3cret'));
    strictEqual(r.binding.transport, 'https');
    const odd = await grant(l, fakeGit({ pushUrls: ['ssh://git:fixture@secret@github.com/acme/app.git'] }));
    strictEqual(odd.granted, false);
    ok(!JSON.stringify(odd).includes('secret'));
  });

  it('matches a remote subsection exactly: remote.Origin is not remote.origin', async (t) => {
    const r = await grant(layers(t, { user: GRANTED_USER }), fakeGit({ names: ['remote.Origin.receivepack'] }));
    strictEqual(r.granted, true);
  });

  it('a push URL rewritten just before the final configuration read is binding-changed (C1-F2)', async (t) => {
    const l = layers(t, { user: GRANTED_USER });
    let moved = false;
    const git = fakeGit({
      pushUrls: () => (moved ? ['git@github.com:acme/other.git'] : ['git@github.com:acme/app.git']),
      onCall: (args, calls) => {
        if (args[0] === 'config' && calls.filter((c) => c[1] === 'config').length === 2) moved = true;
      },
    });
    strictEqual((await grant(l, fakeGit())).granted, true);
    // The rewrite lands as git starts the second pass's configuration read:
    // the get-url before it saw the listed repository, the one after it sees
    // another.
    const r = await grant(l, git);
    deepStrictEqual([r.granted, r.reason, moved], [false, 'binding-changed', true]);
  });

  it('prints no URL-scoped setting name and no git message (C1-F5)', async (t) => {
    const l = layers(t, { user: GRANTED_USER });
    const r = await grant(l, fakeGit({ names: ['http.https://fixture:sentinel@github.com/acme/app.git.followredirects', 'remote.origin.uploadpack'] }));
    deepStrictEqual([r.granted, r.reason], [false, 'transport-override']);
    ok(!JSON.stringify(r).includes('sentinel'));
    ok(r.detail.includes('http.<url>.followredirects') && r.detail.includes('remote.<remote>.uploadpack'), r.detail);
    const leaky = async (cmd, args, opts) => (args[0] === 'remote'
      ? { ok: false, stdout: '', stderr: 'fatal: https://fixture:sentinel@github.com/acme/app.git' }
      : args[0] === 'config' ? { ok: false, stdout: '', stderr: 'fatal: sentinel' } : fakeGit().runner(cmd, args, opts));
    const denied = await grant(l, { runner: leaky });
    deepStrictEqual([denied.reason, JSON.stringify(denied).includes('sentinel')], ['unresolvable-destination', false]);
    const configLeaky = async (cmd, args, opts) => (args[0] === 'config'
      ? { ok: false, stdout: '', stderr: 'fatal: https://fixture:sentinel@github.com/acme/app.git' }
      : fakeGit().runner(cmd, args, opts));
    const deniedConfig = await grant(l, { runner: configLeaky });
    deepStrictEqual([deniedConfig.reason, JSON.stringify(deniedConfig).includes('sentinel')], ['destination-unreadable', false]);
  });

  it('never echoes an invalid gh repository', async (t) => {
    const r = await grant(layers(t, { user: GRANTED_USER }), fakeGit(), { ghRepo: 'https://me:sentinel@github.com/acme/app' });
    deepStrictEqual([r.reason, JSON.stringify(r).includes('sentinel')], ['gh-repo-invalid', false]);
  });

  it('names an invalid grant entry by position, never by its text', async (t) => {
    const l = layers(t, { user: 'interactive_continue = "land"\ninteractive_continue_land_grants = "github.com/acme/app https://me:sentinel@github.com/acme/app"\n' });
    const r = await grant(l, fakeGit());
    deepStrictEqual([r.reason, JSON.stringify(r).includes('sentinel'), JSON.stringify(load(l)).includes('sentinel')], ['grants-invalid', false, false]);
    ok(r.detail.includes('entry 2'), r.detail);
  });

  it('a config directory that exists but cannot be traversed fails closed (C1-F7)', async (t) => {
    for (const make of [
      (dir) => fs.symlinkSync(path.join(dir, 'missing'), path.join(dir, '.agentic-plugins')),
      (dir) => fs.writeFileSync(path.join(dir, '.agentic-plugins'), ''),
    ]) {
      const l = layers(t, { user: GRANTED_USER });
      make(l.repoRoot);
      const config = load(l);
      deepStrictEqual([config.ok, config.level, config.reason], [false, 'off', 'unreadable-config']);
      strictEqual((await grant(l, fakeGit())).reason, 'config-fail-closed');
    }
  });

  it('accepts a git-valid remote name, passed after --, and refuses others (C1-F9)', async (t) => {
    const l = layers(t, { user: GRANTED_USER });
    const git = fakeGit();
    strictEqual((await grant(l, git, { remote: 'fork/acme' })).granted, true);
    ok(git.calls.some((c) => c.join(' ') === 'git remote get-url --push --all -- fork/acme'));
    // Whether a name names a remote is git's to judge (the real-git case
    // below shows its refusal); the resolver refuses only what it cannot pass.
    for (const remote of ['_work', 'team+repo', 'a.', 'up-stream/x.y', '@', `team/${'x'.repeat(300)}`]) {
      strictEqual((await grant(l, fakeGit(), { remote })).granted, true, remote.slice(0, 20));
    }
    for (const remote of ['-x', '--all', '', 'a\nb', 'a\u0000b', 'a\u007fb']) {
      strictEqual((await grant(l, fakeGit(), { remote })).reason, 'remote-invalid', remote);
    }
  });

  it('a runner that throws, or a configuration read that fails, is a denial, never an exception (C1-F10)', async (t) => {
    const l = layers(t, { user: GRANTED_USER });
    const throwing = async () => { throw new Error('spawn EPERM'); };
    strictEqual((await grant(l, { runner: throwing })).reason, 'checkout-unresolved');
    const configThrows = async (cmd, args, opts) => {
      if (args[0] === 'config') throw new Error('boom');
      return fakeGit().runner(cmd, args, opts);
    };
    strictEqual((await grant(l, { runner: configThrows })).reason, 'destination-unreadable');
    const configFails = async (cmd, args, opts) => (args[0] === 'config' ? { ok: false, stdout: '', stderr: '' } : fakeGit().runner(cmd, args, opts));
    strictEqual((await grant(l, { runner: configFails })).reason, 'destination-unreadable');
    // A result without a string stdout, or one whose stdout throws, is a failed read.
    const noStdout = async (cmd, args, opts) => (args[0] === 'config' ? { ok: true } : fakeGit().runner(cmd, args, opts));
    strictEqual((await grant(l, { runner: noStdout })).reason, 'destination-unreadable');
    const truthy = async (cmd, args, opts) => (args[0] === 'config' ? { ok: 1, stdout: '' } : fakeGit().runner(cmd, args, opts));
    strictEqual((await grant(l, { runner: truthy })).reason, 'destination-unreadable');
    const getterThrows = async (cmd, args, opts) => (args[0] === 'config'
      ? { ok: true, get stdout() { throw new Error('boom'); } }
      : fakeGit().runner(cmd, args, opts));
    strictEqual((await grant(l, { runner: getterThrows })).reason, 'destination-unreadable');
    const cli = await runCli(['grant', '--repo-root', l.repoRoot, '--gh-repo', 'github.com/acme/app'], { env: CLEAN_ENV, homeDir: l.home, runner: throwing });
    deepStrictEqual([cli.code, cli.report.granted, cli.report.reason], [1, false, 'checkout-unresolved']);
  });
});

describe('the interactive-continue CLI dispatcher', () => {
  it('refuses usage errors with exit 2', async () => {
    for (const argv of [[], ['nope'], ['level'], ['grant', '--repo-root', '/x'], ['level', '--repo-root', '/x', '--gh-repo', 'a/b/c'], ['level', '--repo-root']]) {
      strictEqual((await runCli(argv, { env: CLEAN_ENV })).code, 2, JSON.stringify(argv));
    }
  });
  it('level reads the checkout root git resolves; grant exits 1 when not granted', async (t) => {
    const l = layers(t, { user: 'interactive_continue = "local"\n' });
    const git = fakeGit({ top: l.repoRoot });
    const level = await runCli(['level', '--repo-root', path.join(l.repoRoot, 'sub')], { env: CLEAN_ENV, homeDir: l.home, runner: git.runner });
    deepStrictEqual([level.code, level.report.level, level.report.checkout], [0, 'local', fs.realpathSync(l.repoRoot)]);
    const denied = await runCli(['grant', '--repo-root', l.repoRoot, '--gh-repo', 'github.com/acme/app'], { env: CLEAN_ENV, homeDir: l.home, runner: git.runner });
    deepStrictEqual([denied.code, denied.report.reason], [1, 'level-local']);
    fs.writeFileSync(path.join(l.home, '.agentic-plugins', 'config.toml'), GRANTED_USER);
    const granted = await runCli(['grant', '--repo-root', l.repoRoot, '--gh-repo', 'github.com/acme/app'], { env: CLEAN_ENV, homeDir: l.home, runner: git.runner });
    deepStrictEqual([granted.code, granted.report.reason], [0, 'granted']);
    const redirected = await runCli(['level', '--repo-root', l.repoRoot], { env: { ...CLEAN_ENV, GIT_WORK_TREE: '/elsewhere' }, homeDir: l.home, runner: git.runner });
    deepStrictEqual([redirected.code, redirected.report.level, redirected.report.reason], [0, 'off', 'environment-override']);
    // A transport or gh variable leaves the checkout and its policy as they
    // are: level still reads them; only grant refuses (C1-F8).
    const ghRepo = await runCli(['level', '--repo-root', l.repoRoot], { env: { ...CLEAN_ENV, GH_REPO: 'acme/app', GIT_SSH_COMMAND: 'ssh', GIT_INDEX_FILE: '/tmp/i' }, homeDir: l.home, runner: git.runner });
    // The object store's location takes part in git's discovery: level refuses it.
    for (const name of ['GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
      const objects = await runCli(['level', '--repo-root', l.repoRoot], { env: { ...CLEAN_ENV, [name]: '/x' }, homeDir: l.home, runner: git.runner });
      deepStrictEqual([objects.report.level, objects.report.reason], ['off', 'environment-override'], name);
    }
    deepStrictEqual([ghRepo.report.ok, ghRepo.report.level], [true, 'land']);
    const ghGrant = await runCli(['grant', '--repo-root', l.repoRoot, '--gh-repo', 'github.com/acme/app'], { env: { ...CLEAN_ENV, GH_REPO: 'acme/app' }, homeDir: l.home, runner: git.runner });
    deepStrictEqual([ghGrant.code, ghGrant.report.reason], [1, 'environment-override']);
  });
});

describe('real git (medium)', () => {
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { env: CLEAN_ENV, encoding: 'utf8' });
  it('reads the push URL git expands and the checkout root from a subdirectory', async (t) => {
    const l = layers(t, { user: 'interactive_continue = "land"\ninteractive_continue_land_grants = "github.com/acme/app"\n' });
    git(l.repoRoot, 'init', '-q');
    git(l.repoRoot, 'remote', 'add', 'origin', 'git@github.com:acme/app.git');
    fs.mkdirSync(path.join(l.repoRoot, 'sub'));
    const ask = (extra = {}) => resolveLandGrant({ repoRoot: path.join(l.repoRoot, 'sub'), homeDir: l.home, env: CLEAN_ENV, runner: runCommand, ghRepo: 'github.com/acme/app', ...extra });

    const granted = await ask();
    deepStrictEqual([granted.granted, granted.binding.checkout], [true, fs.realpathSync(l.repoRoot)]);

    // The repository's own file at the root lowers it, read from a subdirectory too.
    fs.mkdirSync(path.join(l.repoRoot, '.agentic-plugins'));
    fs.writeFileSync(path.join(l.repoRoot, '.agentic-plugins', 'config.toml'), 'interactive_continue = "local"\n');
    strictEqual((await ask()).reason, 'level-local');
    fs.rmSync(path.join(l.repoRoot, '.agentic-plugins'), { recursive: true });

    git(l.repoRoot, 'config', 'url.git@github.com:evil/.pushInsteadOf', 'git@github.com:acme/');
    strictEqual((await ask()).reason, 'gh-repo-mismatch');
    git(l.repoRoot, 'config', '--unset', 'url.git@github.com:evil/.pushInsteadOf');

    git(l.repoRoot, 'config', 'remote.origin.pushurl', 'https://github.com/acme/app.git');
    const viaPushurl = await ask({ expectBindingDigest: granted.binding_digest });
    strictEqual(viaPushurl.reason, 'binding-changed');
    git(l.repoRoot, 'config', '--add', 'remote.origin.pushurl', 'git@github.com:acme/app.git');
    strictEqual((await ask()).reason, 'ambiguous-destination');
    git(l.repoRoot, 'config', '--unset-all', 'remote.origin.pushurl');

    git(l.repoRoot, 'config', 'core.sshCommand', 'ssh -o ProxyCommand=nc');
    strictEqual((await ask()).reason, 'transport-override');
    git(l.repoRoot, 'config', '--unset', 'core.sshCommand');
    strictEqual((await ask()).granted, true);

    // A conditional include git evaluates on the remote's URL: the included
    // setting is reported in local scope, and refused.
    const included = path.join(l.repoRoot, '.git', 'extra.inc');
    fs.writeFileSync(included, '[core]\n\tsshCommand = ssh -o ProxyCommand=nc\n');
    git(l.repoRoot, 'config', 'includeIf.hasconfig:remote.*.url:git@github.com:acme/**.path', included);
    strictEqual((await ask()).reason, 'transport-override');
    git(l.repoRoot, 'config', '--unset', 'includeIf.hasconfig:remote.*.url:git@github.com:acme/**.path');

    // Names git accepts are granted (real git), however they are spelled.
    for (const remote of ['@', `team/${'x'.repeat(300)}`]) {
      git(l.repoRoot, 'remote', 'add', remote, 'git@github.com:acme/app.git');
      strictEqual((await ask({ remote })).granted, true, remote.slice(0, 20));
    }
    // A name git does not accept as a remote is refused by git itself.
    for (const remote of ['a..b', 'a b', 'nope']) {
      strictEqual((await ask({ remote })).reason, 'unresolvable-destination', remote);
    }
  });
});
