// ADR-0074 Decision 6, item 4 and Decision 2, item 7 — the context sensor
// (plugins/runtime/scripts/lib/context-sensor.mjs) and `runtime context
// reading`: the measured reading, its threshold and freshness, the same-session
// binding, the bounded and refusing transcript read, and the user-only window.
import { describe, it } from 'node:test';
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fsModule from 'node:fs';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CONTEXT_THRESHOLD_RATIO,
  MAX_READING_AGE_MS,
  READING_REASONS,
  READING_SOURCE,
  findClaudeTranscript,
  judgeReading,
  lastUsage,
  readContextReading,
  readTail,
} from '../../plugins/runtime/scripts/lib/context-sensor.mjs';
import { loadContextSensorConfig, loadEntryBriefConfig } from '../../plugins/runtime/scripts/lib/runtime-config.mjs';
import { parseArgs, runContext } from '../../plugins/runtime/scripts/context.mjs';
import { sessionAdvice } from '../../persona-pipeline/files/scripts/lib/session-advice.mjs';
import { fileTmpDirs } from '../_tmp.mjs';

const newTmp = fileTmpDirs();
// The fs functions the sensor uses, for a test to replace one of them.
const pickFs = () => Object.fromEntries(['readdirSync', 'lstatSync', 'openSync', 'fstatSync', 'readSync', 'closeSync'].map((k) => [k, fsModule[k]]));
const SID = '0f3c2a1b-1111-4222-8333-944455556666';
const OTHER = 'aaaaaaaa-1111-4222-8333-944455556666';
const NOW = new Date('2026-12-07T12:00:00.000Z');
const AT = '2026-12-07T11:59:30.000Z';

const assistant = (over = {}, usage = {}) => JSON.stringify({
  type: 'assistant',
  sessionId: SID,
  isSidechain: false,
  timestamp: AT,
  message: {
    model: 'claude-opus-5-5',
    usage: { input_tokens: 2, cache_read_input_tokens: 600000, cache_creation_input_tokens: 1000, output_tokens: 50, ...usage },
  },
  ...over,
});
const lines = (...records) => `${records.join('\n')}\n`;

// A Claude config directory holding the transcript text for the session.
function claudeHome(text, { sessionId = SID, project = '-repo' } = {}) {
  const home = newTmp('context-sensor-home-');
  const dir = join(home, '.claude', 'projects', project);
  mkdirSync(dir, { recursive: true });
  if (text !== null) writeFileSync(join(dir, `${sessionId}.jsonl`), text);
  return home;
}

describe('context sensor: the sample', () => {
  it('sums input, cache-read and cache-creation tokens of the newest main-conversation assistant record', () => {
    const text = lines(
      assistant({}, { input_tokens: 1, cache_read_input_tokens: 10, cache_creation_input_tokens: 100 }),
      JSON.stringify({ type: 'user', sessionId: SID, message: { content: 'x' } }),
      assistant(),
      assistant({ isSidechain: true }, { cache_read_input_tokens: 9 }),
      assistant({ message: { model: '<synthetic>', usage: { input_tokens: 0 } } }),
      assistant({ sessionId: OTHER }, { cache_read_input_tokens: 5 }),
    );
    deepStrictEqual(lastUsage(text, SID), { ok: true, usedTokens: 601002, measuredAt: AT });
  });

  it('counts only complete records: an append in progress and a tail cut in half are skipped', () => {
    const newest = assistant({}, { cache_read_input_tokens: 7 });
    const partial = assistant({}, { cache_read_input_tokens: 999999 }).slice(0, 40);
    strictEqual(lastUsage(`${lines(assistant(), newest)}${partial}`, SID).usedTokens, 1009);
    // The fragment is the only record before the sample, so the scan reaches
    // it: cut (truncatedStart) it is never parsed; whole, it fails the read.
    const fragmentFirst = `garbage-fragment"}\n${assistant({ sessionId: OTHER })}\n`;
    deepStrictEqual(lastUsage(fragmentFirst, SID, { truncatedStart: true }), { ok: false, reason: 'no-usage' });
    deepStrictEqual(lastUsage(fragmentFirst, SID), { ok: false, reason: 'invalid-sample' });
  });

  it('never revives an older count: a malformed newest sample, an unparsable line or a compaction stops the read', () => {
    for (const bad of [
      assistant({}, { cache_read_input_tokens: -1 }),
      assistant({}, { input_tokens: 1.5 }),
      assistant({ timestamp: '2026-12-07 11:59:30' }),
      assistant({ message: { model: 'claude-opus-5-5' } }),
      '{"type":"assistant",',
      // A record that cannot be placed in a conversation.
      assistant({ sessionId: undefined }),
      assistant({ isSidechain: 'true' }),
      JSON.stringify({ type: 'system', subtype: 'compact_boundary', sessionId: null, isSidechain: false }),
      // A token use that contradicts itself.
      assistant({}, { input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }),
      assistant({}, { cache_creation: { ephemeral_1h_input_tokens: 900, ephemeral_5m_input_tokens: 0 } }),
    ]) {
      deepStrictEqual(lastUsage(lines(assistant(), bad), SID), { ok: false, reason: 'invalid-sample' }, bad);
    }
    // A forked session's copies of its parent's rows measured the parent: a
    // fork that has made no call of its own has no reading.
    const inherited = assistant({ forkedFrom: { sessionId: OTHER, messageUuid: 'u-1' } }, { cache_read_input_tokens: 900000 });
    deepStrictEqual(lastUsage(lines(inherited, JSON.stringify({ type: 'user', sessionId: SID })), SID), { ok: false, reason: 'no-usage' });
    strictEqual(lastUsage(lines(inherited, assistant()), SID).usedTokens, 601002);
    const copied = assistant({ requestSessionId: OTHER }, { cache_read_input_tokens: 900000 });
    deepStrictEqual(lastUsage(lines(copied), SID), { ok: false, reason: 'no-usage' });
    strictEqual(lastUsage(lines(assistant({ requestSessionId: SID })), SID).usedTokens, 601002);
    // An inherited compaction boundary is the parent's too: it does not stop
    // the read of the child's own sample before it.
    const inheritedBoundary = JSON.stringify({ type: 'system', subtype: 'compact_boundary', sessionId: SID, isSidechain: false, forkedFrom: { sessionId: OTHER } });
    strictEqual(lastUsage(lines(assistant(), inheritedBoundary), SID).usedTokens, 601002);
    // A null breakdown is an absent one.
    strictEqual(lastUsage(lines(assistant({}, { cache_creation: null })), SID).usedTokens, 601002);
    // A consistent breakdown counts.
    strictEqual(lastUsage(lines(assistant({}, { cache_creation: { ephemeral_1h_input_tokens: 1000, ephemeral_5m_input_tokens: 0 } })), SID).usedTokens, 601002);
    const boundary = JSON.stringify({ type: 'system', subtype: 'compact_boundary', sessionId: SID, isSidechain: false });
    deepStrictEqual(lastUsage(lines(assistant(), boundary), SID), { ok: false, reason: 'compacted' });
    // A sample after the compaction counts; another session's compaction does not stop it.
    strictEqual(lastUsage(lines(assistant(), boundary, assistant({}, { cache_read_input_tokens: 3 })), SID).usedTokens, 1005);
    const otherBoundary = JSON.stringify({ type: 'system', subtype: 'compact_boundary', sessionId: OTHER, isSidechain: false });
    strictEqual(lastUsage(lines(assistant(), otherBoundary), SID).usedTokens, 601002);
    deepStrictEqual(lastUsage(lines(JSON.stringify({ type: 'user', sessionId: SID })), SID), { ok: false, reason: 'no-usage' });
  });
});

describe('context sensor: the judgment', () => {
  const base = { usedTokens: 700000, measuredAt: AT, sessionId: SID, currentSessionId: SID, windowTokens: 1000000, now: NOW };

  it('supplies measured_context in session-advice\'s shape, at or over 0.7 of the window', () => {
    strictEqual(CONTEXT_THRESHOLD_RATIO, 0.7);
    const at = judgeReading(base);
    deepStrictEqual(at.measured_context, { atOrOverThreshold: true, measuredAt: AT, source: READING_SOURCE });
    strictEqual(at.threshold_tokens, 700000);
    strictEqual(judgeReading({ ...base, usedTokens: 699999 }).measured_context.atOrOverThreshold, false);
  });

  it('withholds it, with the reason, for another session, a stale or future reading, and an unknown window', () => {
    const reason = (over) => {
      const r = judgeReading({ ...base, ...over });
      strictEqual(r.measured_context, null);
      return r.reason;
    };
    strictEqual(reason({ currentSessionId: OTHER }), 'session-mismatch');
    strictEqual(reason({ currentSessionId: null }), 'session-mismatch');
    strictEqual(reason({ now: new Date(Date.parse(AT) + MAX_READING_AGE_MS + 1) }), 'stale');
    strictEqual(reason({ now: new Date(Date.parse(AT) - 61 * 1000) }), 'future');
    strictEqual(reason({ windowTokens: null }), 'window-undeclared');
    strictEqual(reason({ configOk: false }), 'config-unreadable');
    strictEqual(reason({ now: new Date(Number.NaN) }), 'stale');
    // The boundary of freshness is inclusive.
    ok(judgeReading({ ...base, now: new Date(Date.parse(AT) + MAX_READING_AGE_MS) }).measured_context);
  });

  it('is the input session advice cites: new on a fresh over-threshold reading, same with the capture clause when the conversation holds it', () => {
    const measuredContext = judgeReading(base).measured_context;
    const input = { host: 'claude', checkout: '/repo', command: '/engineer:critique', measuredContext };
    const fresh = sessionAdvice(input);
    strictEqual(fresh.session, 'new');
    strictEqual(fresh.rule_name, 'measured-context');
    strictEqual(fresh.persistable, false);
    const held = sessionAdvice({ ...input, needsConversation: 'the owner is answering' });
    strictEqual(held.session, 'same');
    ok(held.reason.includes('runtime:context capture'));
    const under = sessionAdvice({ ...input, measuredContext: judgeReading({ ...base, usedTokens: 10 }).measured_context });
    strictEqual(under.session, 'either');
  });
});

describe('context sensor: the transcript read', () => {
  it('finds exactly one regular transcript of a well-formed session id', () => {
    const home = claudeHome(lines(assistant()));
    const configDir = join(home, '.claude');
    ok(findClaudeTranscript({ configDir, sessionId: SID }).ok);
    strictEqual(findClaudeTranscript({ configDir, sessionId: OTHER }).reason, 'no-transcript');
    strictEqual(findClaudeTranscript({ configDir, sessionId: '../../etc/passwd' }).reason, 'invalid-session-id');
    mkdirSync(join(configDir, 'projects', '-other'));
    writeFileSync(join(configDir, 'projects', '-other', `${SID}.jsonl`), lines(assistant()));
    strictEqual(findClaudeTranscript({ configDir, sessionId: SID }).reason, 'ambiguous-transcript');
    strictEqual(findClaudeTranscript({ configDir: join(home, 'none'), sessionId: SID }).reason, 'no-transcript');
  });

  it('refuses a link or a FIFO in place of the transcript, and reports a read error without the path', () => {
    const target = claudeHome(lines(assistant()));
    const linkHome = claudeHome(null);
    symlinkSync(join(target, '.claude', 'projects', '-repo', `${SID}.jsonl`), join(linkHome, '.claude', 'projects', '-repo', `${SID}.jsonl`));
    strictEqual(findClaudeTranscript({ configDir: join(linkHome, '.claude'), sessionId: SID }).reason, 'not-regular-file');
    if (process.platform !== 'win32') {
      const fifoHome = claudeHome(null);
      const fifo = join(fifoHome, '.claude', 'projects', '-repo', `${SID}.jsonl`);
      execFileSync('mkfifo', [fifo]);
      strictEqual(findClaudeTranscript({ configDir: join(fifoHome, '.claude'), sessionId: SID }).reason, 'not-regular-file');
      // Opened directly, the nonblocking handle returns at once and refuses it.
      strictEqual(readTail(fifo).reason, 'not-regular-file');
    }
    // Opened directly, the no-follow handle refuses a link itself (the guard
    // of the open, apart from the search's lstat).
    if (fsModule.constants.O_NOFOLLOW !== undefined) {
      strictEqual(readTail(join(linkHome, '.claude', 'projects', '-repo', `${SID}.jsonl`)).reason, 'not-regular-file');
    }
    // A file that shrinks after fstat is no snapshot: a short read is refused.
    const shrinking = { ...pickFs(), readSync: () => 0 };
    strictEqual(readTail(join(target, '.claude', 'projects', '-repo', `${SID}.jsonl`), 4096, { fs: shrinking }).reason, 'unreadable');
    const failing = { ...pickFs(), readSync: () => { throw Object.assign(new Error('EIO /secret/path'), { code: 'EIO' }); } };
    const r = readContextReading({ host: 'claude', env: { CLAUDE_CODE_SESSION_ID: SID }, homeDir: target, window: { ok: true, windowTokens: 1000000 }, now: NOW, fs: failing });
    deepStrictEqual([r.status, r.reason], ['unavailable', 'unreadable']);
    ok(!JSON.stringify(r).includes('/secret/path') && !JSON.stringify(r).includes(target), 'no path in the reading');
  });

  it('reads the tail, and widens once when the newest sample is older than the first window', () => {
    const home = claudeHome(null);
    const filler = JSON.stringify({ type: 'user', sessionId: SID, message: { content: 'y'.repeat(1024 * 1024) } });
    writeFileSync(join(home, '.claude', 'projects', '-repo', `${SID}.jsonl`), lines(assistant(), filler, filler, filler, filler, filler));
    const sizes = [];
    const counting = { ...pickFs(), readSync: (fd, buf, off, len, pos) => { if (off === 0) sizes.push(buf.length); return fsModule.readSync(fd, buf, off, len, pos); } };
    const r = readContextReading({ host: 'claude', env: { CLAUDE_CODE_SESSION_ID: SID }, homeDir: home, window: { ok: true, windowTokens: 1000000 }, now: NOW, fs: counting });
    deepStrictEqual([r.status, r.used_tokens, r.reason], ['measured', 601002, null]);
    deepStrictEqual(sizes, [4 * 1024 * 1024, fsModule.statSync(join(home, '.claude', 'projects', '-repo', `${SID}.jsonl`)).size]);
  });

  it('reads at most 16 MiB: a sample older than that is no reading', () => {
    const home = claudeHome(null);
    const filler = JSON.stringify({ type: 'user', sessionId: SID, message: { content: 'y'.repeat(1024 * 1024) } });
    writeFileSync(join(home, '.claude', 'projects', '-repo', `${SID}.jsonl`), lines(assistant(), ...Array(17).fill(filler)));
    const sizes = [];
    const counting = { ...pickFs(), readSync: (fd, buf, off, len, pos) => { if (off === 0) sizes.push(buf.length); return fsModule.readSync(fd, buf, off, len, pos); } };
    const r = readContextReading({ host: 'claude', env: { CLAUDE_CODE_SESSION_ID: SID }, homeDir: home, window: { ok: true, windowTokens: 1000000 }, now: NOW, fs: counting });
    deepStrictEqual([r.status, r.reason, r.measured_context], ['unavailable', 'no-usage', null]);
    deepStrictEqual(sizes, [4 * 1024 * 1024, 16 * 1024 * 1024]);
  });
});


describe('context sensor: the reading', () => {
  const window = { ok: true, windowTokens: 1000000 };

  it('binds the reading to the caller\'s session: another session id is measured but never supplied', () => {
    const home = claudeHome(lines(assistant()));
    const own = readContextReading({ host: 'claude', env: { CLAUDE_CODE_SESSION_ID: SID }, homeDir: home, window, now: NOW });
    deepStrictEqual(own.measured_context, { atOrOverThreshold: false, measuredAt: AT, source: READING_SOURCE });
    const otherHome = claudeHome(lines(assistant({ sessionId: OTHER })), { sessionId: OTHER });
    const other = readContextReading({ host: 'claude', sessionId: OTHER, env: { CLAUDE_CODE_SESSION_ID: SID }, homeDir: otherHome, window, now: NOW });
    deepStrictEqual([other.status, other.reason, other.measured_context], ['measured', 'session-mismatch', null]);
    strictEqual(readContextReading({ host: 'claude', env: {}, homeDir: home, window, now: NOW }).reason, 'no-session-id');
  });

  it('opens nothing for codex, inherited Claude variables included', () => {
    const touched = [];
    const spy = new Proxy({}, { get: (_t, k) => () => { touched.push(k); throw new Error('touched'); } });
    const r = readContextReading({ host: 'codex', env: { CLAUDE_CODE_SESSION_ID: SID, CLAUDE_CONFIG_DIR: '/x' }, homeDir: '/x', window, now: NOW, fs: spy });
    deepStrictEqual([r.status, r.reason, r.measured_context, touched], ['unavailable', 'host-unsupported', null, []]);
  });

  it('reads nothing through the command for codex, and the command writes nothing for claude', async () => {
    const home = claudeHome(lines(assistant()));
    // A user config that cannot be read: a claude reading reports it, a codex
    // reading never reaches it.
    mkdirSync(join(home, '.agentic-plugins', 'config.toml'), { recursive: true });
    const env = { CLAUDE_CODE_SESSION_ID: SID, HOME: home };
    const codex = await runContext({ command: 'reading', host: 'codex', env, homeDir: home, repoRoot: home, now: NOW });
    deepStrictEqual([codex.reason, codex.config_errors], ['host-unsupported', []]);
    const before = fsModule.readdirSync(home, { recursive: true }).sort();
    const claude = await runContext({ command: 'reading', host: 'claude', env, homeDir: home, repoRoot: home, now: NOW });
    deepStrictEqual([claude.status, claude.reason], ['measured', 'config-unreadable']);
    deepStrictEqual(claude.config_errors, ['the user config layer could not be read (fail-closed)']);
    ok(!JSON.stringify(claude).includes(home), 'no local path in the reading');
    deepStrictEqual(fsModule.readdirSync(home, { recursive: true }).sort(), before, 'the reading wrote nothing');
  });

  it('keeps every reason in the closed set', () => {
    for (const reason of ['host-unsupported', 'no-session-id', 'session-mismatch', 'stale', 'window-undeclared', 'compacted', 'invalid-sample', 'unreadable']) {
      ok(READING_REASONS.includes(reason), reason);
    }
  });
});

describe('context sensor: the window', () => {
  const writeConfig = (dir, text) => {
    mkdirSync(join(dir, '.agentic-plugins'), { recursive: true });
    writeFileSync(join(dir, '.agentic-plugins', 'config.toml'), text);
  };

  it('reads the user layer only: a repo value is ignored and reported, an aliased user file counts as repo-side', () => {
    const home = newTmp('context-sensor-user-');
    const repo = newTmp('context-sensor-repo-');
    writeConfig(home, 'claude_context_window_tokens = "1000000"\n');
    writeConfig(repo, 'claude_context_window_tokens = "200000"\n');
    deepStrictEqual(loadContextSensorConfig({ repoRoot: repo, homeDir: home }), { ok: true, windowTokens: 1000000, errors: [], ignoredRepoKeys: ['claude_context_window_tokens'] });
    const both = newTmp('context-sensor-alias-');
    writeConfig(both, 'claude_context_window_tokens = "200000"\n');
    deepStrictEqual(loadContextSensorConfig({ repoRoot: both, homeDir: both }).windowTokens, null);
    // A hard link is the same file under two names: still repo-side.
    const linkedHome = newTmp('context-sensor-hardlink-home-');
    const linkedRepo = newTmp('context-sensor-hardlink-repo-');
    writeConfig(linkedRepo, 'claude_context_window_tokens = "200000"\n');
    mkdirSync(join(linkedHome, '.agentic-plugins'));
    fsModule.linkSync(join(linkedRepo, '.agentic-plugins', 'config.toml'), join(linkedHome, '.agentic-plugins', 'config.toml'));
    deepStrictEqual(loadContextSensorConfig({ repoRoot: linkedRepo, homeDir: linkedHome }).windowTokens, null);
  });

  it('names no user layer from an empty or relative home, so a checkout cannot supply the window', async () => {
    for (const homeDir of ['', 'relative/home']) {
      deepStrictEqual(loadContextSensorConfig({ homeDir }), { ok: false, windowTokens: null, errors: ['no absolute home directory for the user config layer (fail-closed)'], ignoredRepoKeys: [] });
    }
    // Through the command: HOME empty, the transcript found through an
    // absolute CLAUDE_CONFIG_DIR, and a config in the working directory's
    // .agentic-plugins that an empty home would have resolved to.
    const claude = claudeHome(lines(assistant()));
    const cwd = process.cwd();
    const work = newTmp('context-sensor-cwd-');
    writeConfig(work, 'claude_context_window_tokens = "200000"\n');
    process.chdir(work);
    try {
      const r = await runContext({ command: 'reading', host: 'claude', env: { CLAUDE_CODE_SESSION_ID: SID, HOME: '', CLAUDE_CONFIG_DIR: join(claude, '.claude') }, repoRoot: work, now: NOW });
      deepStrictEqual([r.status, r.reason, r.window_tokens, r.measured_context], ['measured', 'config-unreadable', null, null]);
    } finally {
      process.chdir(cwd);
    }
  });

  it('leaves the entry brief failing closed on an invalid user-scope-only key other than the window', () => {
    const home = newTmp('context-sensor-eb-mef-');
    writeConfig(home, 'entry_brief = "startup"\nmodel_effort_fallback = "bogus"\n');
    strictEqual(loadEntryBriefConfig({ homeDir: home, env: {} }).ok, false);
    const windowOnly = newTmp('context-sensor-eb-win-');
    writeConfig(windowOnly, 'entry_brief = "startup"\nclaude_context_window_tokens = "1e6"\n');
    strictEqual(loadEntryBriefConfig({ homeDir: windowOnly, env: {} }).config.entryBrief, 'startup');
  });

  it('is reported as ignored by its own reader, never by the entry brief', () => {
    const home = newTmp('context-sensor-eb-home-');
    const repo = newTmp('context-sensor-eb-repo-');
    writeConfig(repo, 'claude_context_window_tokens = "200000"\nentry_brief = "startup"\n');
    deepStrictEqual(loadEntryBriefConfig({ repoRoot: repo, homeDir: home, env: {} }).ignoredRepoKeys, ['entry_brief']);
    deepStrictEqual(loadContextSensorConfig({ repoRoot: repo, homeDir: home }).ignoredRepoKeys, ['claude_context_window_tokens']);
  });

  it('refuses an invalid window without touching the entry brief', () => {
    const home = newTmp('context-sensor-bad-');
    writeConfig(home, 'entry_brief = "startup"\nclaude_context_window_tokens = "1e6"\n');
    const sensor = loadContextSensorConfig({ homeDir: home });
    deepStrictEqual([sensor.ok, sensor.windowTokens], [false, null]);
    const brief = loadEntryBriefConfig({ homeDir: home, env: {} });
    deepStrictEqual([brief.ok, brief.config?.entryBrief], [true, 'startup']);
    for (const bad of ['999', '10000001', '0', '-5', '1000000.0']) {
      writeConfig(home, `claude_context_window_tokens = "${bad}"\n`);
      strictEqual(loadContextSensorConfig({ homeDir: home }).ok, false, bad);
    }
  });
});

describe('runtime context reading: the command', () => {
  it('takes its host, a session id and a format, and refuses every other family\'s flag', () => {
    deepStrictEqual(parseArgs(['reading', '--host', 'claude', '--session-id', SID, '--format', 'json']).command, 'reading');
    for (const flag of [['--risk', 'red'], ['--latest'], ['--slot'], ['--workflow-evidence', 'fresh']]) {
      let refused = false;
      try { parseArgs(['reading', '--host', 'claude', ...flag]); } catch { refused = true; }
      ok(refused, flag[0]);
    }
  });

  it('reports a reading as an answer: exit 0 with the reason, never a stored file', async () => {
    const home = claudeHome(lines(assistant()));
    const report = await runContext({ command: 'reading', host: 'claude', env: { CLAUDE_CODE_SESSION_ID: SID, HOME: home }, homeDir: home, repoRoot: home, now: NOW });
    deepStrictEqual([report.command, report.read_only, report.status, report.reason], ['reading', true, 'measured', 'window-undeclared']);
    const script = fileURLToPath(new URL('../../plugins/runtime/scripts/context.mjs', import.meta.url));
    const out = execFileSync(process.execPath, [script, 'reading', '--host', 'codex', '--format', 'json'], {
      env: { ...process.env, CLAUDE_CODE_SESSION_ID: SID },
      encoding: 'utf8',
    });
    deepStrictEqual(JSON.parse(out).reason, 'host-unsupported');
  });
});
