// ADR-0074 Decision 6, item 4 and Decision 2, item 7 — the context sensor:
// a measured context reading, with its time, for the session advice of a
// proposed next command (persona-pipeline/files/scripts/lib/session-advice.mjs,
// whose `measuredContext` input is `{ atOrOverThreshold, measuredAt, source }`).
//
// The reading is pulled on demand, in the caller's own session, and never
// written anywhere: `runtime context reading` computes it from the host's own
// record of the session each time it is asked, and a caller passes it to the
// advice in memory. Nothing here persists a reading for another session, and
// the attention hooks play no part: the Stop hook fires at the end of a turn,
// after the boundary a continuation check reads, and a reading it pushed would
// have to be stored for a later reader.
//
// Claude: the session transcript (`<config dir>/projects/*/<session id>.jsonl`)
// records each model response with its token use. The reading is the newest
// main-conversation assistant record of the session: input_tokens +
// cache_read_input_tokens + cache_creation_input_tokens, at its timestamp.
// The transcript does not record the context window, so the operator declares
// it (`claude_context_window_tokens`, user-scope-only, lib/runtime-config.mjs);
// with no window declared the tokens are reported and no threshold is judged.
// A session that switches between windows mid-session is judged against the
// declared one: a documented limit.
//
// Codex: no sensor. A Codex caller gets `host-unsupported` before any file is
// opened, and its advice never cites the context (AGENTS.md principle 5).
//
// The reading counts only in the session that measured it: `measured_context`
// is supplied only when the transcript read is the one of the session the
// caller runs in (CLAUDE_CODE_SESSION_ID), and only while it is fresh.

import { constants as fsConstants, closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { FUTURE_SKEW_TOLERANCE_MS } from './clock.mjs';

// The runtime's declarations (ADR-0074 Decision 6, item 4). The ratio is the
// one `context check` starts advising a fresh or resumed session at (its
// yellowAt imports it), so the two surfaces share one threshold.
export const CONTEXT_THRESHOLD_RATIO = 0.7;
export const MAX_READING_AGE_MS = 15 * 60 * 1000;
export const READING_SOURCE = 'claude-transcript';

// Read bounds: the tail of the transcript first, widened once when no sample
// is in it; a bounded count of project directories.
export const TAIL_BYTES = 4 * 1024 * 1024;
export const TAIL_BYTES_MAX = 16 * 1024 * 1024;
export const MAX_PROJECT_DIRS = 10000;

export const READING_STATUSES = Object.freeze(['measured', 'unavailable']);
// Why `measured_context` is null; a closed set.
export const READING_REASONS = Object.freeze([
  'host-unsupported', // codex: no sensor
  'no-session-id', // no CLAUDE_CODE_SESSION_ID: not run inside a Claude Code session
  'invalid-session-id', // a session id of another shape (path characters, length)
  'no-config-dir', // CLAUDE_CONFIG_DIR is not an absolute path, or no home
  'no-transcript', // no transcript of the session
  'ambiguous-transcript', // more than one
  'scan-limit', // more project directories than the bound
  'not-regular-file', // the transcript is a link, a FIFO or another non-file
  'unreadable', // the transcript or its directory could not be read
  'no-usage', // no assistant record with token use in the bounded tail
  'compacted', // the conversation was compacted after the newest sample
  'invalid-sample', // the newest record that could be the sample is malformed
  'session-mismatch', // --session-id names another session than the caller's
  'future', // the sample's time is ahead of the clock beyond the shared skew
  'stale', // older than MAX_READING_AGE_MS
  'config-unreadable', // the window could not be read with certainty
  'window-undeclared', // claude_context_window_tokens is not declared
]);

export const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{7,127}$/;
const ISO_MS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const USAGE_FIELDS = Object.freeze(['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

// A real UTC instant, spelled as session-advice's checkInputs accepts it.
export function realInstant(value) {
  if (typeof value !== 'string' || !ISO_MS_RE.test(value)) return false;
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return false;
  const iso = new Date(t).toISOString();
  return value.length === 20 ? iso.replace(/\.\d{3}Z$/, 'Z') === value : iso === value;
}

/**
 * The newest sample of the session in a transcript's text (or its tail).
 *
 * Only complete records count: a final segment with no newline is an append
 * in progress, and the first segment of a tail window (`truncatedStart`) is a
 * record cut in half. Walking back from the newest record, the first one that
 * could be the sample decides: an assistant record of this session, not a
 * sidechain (a subagent's own conversation), not a synthetic message. A
 * malformed one, or a line that does not parse at all before it, makes the
 * reading `invalid-sample`, never an older count; a compaction boundary
 * before it makes it `compacted`, since an older sample would overstate the
 * context the conversation now holds. An assistant or compaction record whose
 * session or sidechain mark is missing or of another type cannot be placed
 * in a conversation, so it is `invalid-sample` too, never skipped; so is a
 * token use that contradicts itself (a zero total, or a cache-creation
 * breakdown that does not add up to the cache-creation count). Measured on
 * 2026-12-07 over 17723 assistant and 37 compaction records of this machine's
 * recent transcripts: every one carries both marks, no total is zero and every
 * breakdown adds up, so these refusals reject no well-formed record. A null
 * breakdown is an absent one. Known limit: should the host write a second,
 * zeroed row for a response it already recorded, that row, when newest, makes
 * the reading `invalid-sample` (fail-closed: no citation) rather than being
 * matched to the first.
 *
 * A row a forked session copied from its parent (`forkedFrom` set, or a
 * `requestSessionId` other than its `sessionId`) measured the parent and is
 * skipped, as another session's row is. The binding is the record's
 * `sessionId`, the transcript's own id, which `CLAUDE_CODE_SESSION_ID` names
 * and which a resumed session keeps (measured 2026-12-07 with `claude -p
 * --resume`). Known limit: transcripts of Claude Code 2.1.332 carry rows whose
 * `session_id` differs from their `sessionId` after a resume; should the
 * environment name such an id, the reading is unavailable when no transcript
 * bears it, and that transcript's when one does.
 *
 * @returns {{ ok: true, usedTokens: number, measuredAt: string }
 *   | { ok: false, reason: 'no-usage'|'compacted'|'invalid-sample' }}
 */
export function lastUsage(text, sessionId, { truncatedStart = false } = {}) {
  const segments = String(text ?? '').split('\n');
  segments.pop(); // the text after the last newline: empty, or an append in progress
  if (truncatedStart && segments.length > 0) segments.shift();
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const line = segments[i].trim();
    if (line === '') continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      return { ok: false, reason: 'invalid-sample' };
    }
    if (!isObject(record)) return { ok: false, reason: 'invalid-sample' };
    const boundary = record.type === 'system' && record.subtype === 'compact_boundary';
    if (record.type !== 'assistant' && !boundary) continue;
    if (typeof record.sessionId !== 'string' || typeof record.isSidechain !== 'boolean') {
      return { ok: false, reason: 'invalid-sample' };
    }
    if (record.sessionId !== sessionId || record.isSidechain) continue;
    // A forked session's copy of its parent's rows carries the parent in
    // forkedFrom: those counts measured the parent, never this session.
    if (record.forkedFrom !== undefined && record.forkedFrom !== null) continue;
    // So does a copied row whose request was the parent's session.
    if (typeof record.requestSessionId === 'string' && record.requestSessionId !== record.sessionId) continue;
    if (boundary) return { ok: false, reason: 'compacted' };
    const message = record.message;
    if (isObject(message) && message.model === '<synthetic>') continue;
    if (!isObject(message) || !isObject(message.usage)) return { ok: false, reason: 'invalid-sample' };
    const usage = message.usage;
    if (!USAGE_FIELDS.every((field) => isCount(usage[field]))) return { ok: false, reason: 'invalid-sample' };
    if (!realInstant(record.timestamp)) return { ok: false, reason: 'invalid-sample' };
    const usedTokens = USAGE_FIELDS.reduce((sum, field) => sum + usage[field], 0);
    if (!Number.isSafeInteger(usedTokens) || usedTokens === 0) return { ok: false, reason: 'invalid-sample' };
    if (usage.cache_creation !== undefined && usage.cache_creation !== null) {
      const parts = isObject(usage.cache_creation) ? Object.values(usage.cache_creation) : null;
      if (parts === null || !parts.every(isCount) || parts.reduce((a, b) => a + b, 0) !== usage.cache_creation_input_tokens) {
        return { ok: false, reason: 'invalid-sample' };
      }
    }
    return { ok: true, usedTokens, measuredAt: record.timestamp };
  }
  return { ok: false, reason: 'no-usage' };
}

/**
 * The threshold judgment of a sample: `measured_context` (the advice's input)
 * or null with the reason. `currentSessionId` is the session the caller runs
 * in; the sample counts only when it is that session's.
 */
export function judgeReading({ usedTokens, measuredAt, sessionId, currentSessionId, windowTokens, configOk = true, now }) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const ageMs = nowMs - Date.parse(measuredAt);
  const thresholdTokens = Number.isSafeInteger(windowTokens) && windowTokens > 0
    ? Math.ceil(windowTokens * CONTEXT_THRESHOLD_RATIO)
    : null;
  const atOrOver = thresholdTokens === null ? null : usedTokens >= thresholdTokens;
  const base = {
    age_ms: ageMs,
    threshold_tokens: thresholdTokens,
    at_or_over_threshold: atOrOver,
  };
  let reason = null;
  if (currentSessionId !== sessionId) reason = 'session-mismatch';
  else if (!Number.isFinite(ageMs)) reason = 'stale'; // no clock or no time: freshness cannot be shown
  else if (-ageMs > FUTURE_SKEW_TOLERANCE_MS) reason = 'future';
  else if (ageMs > MAX_READING_AGE_MS) reason = 'stale';
  else if (!configOk) reason = 'config-unreadable';
  else if (thresholdTokens === null) reason = 'window-undeclared';
  if (reason !== null) return { ...base, reason, measured_context: null };
  return {
    ...base,
    reason: null,
    measured_context: { atOrOverThreshold: atOrOver, measuredAt, source: READING_SOURCE },
  };
}

/** The Claude config directory: CLAUDE_CONFIG_DIR when absolute, else ~/.claude. */
export function claudeConfigDir({ env, homeDir }) {
  const fromEnv = env?.CLAUDE_CONFIG_DIR;
  if (typeof fromEnv === 'string' && fromEnv !== '') return isAbsolute(fromEnv) ? fromEnv : null;
  if (typeof homeDir !== 'string' || !isAbsolute(homeDir)) return null;
  return join(homeDir, '.claude');
}

/**
 * The one transcript of the session: `<configDir>/projects/<dir>/<id>.jsonl`,
 * searched in the project directories themselves (a project entry that is a
 * link is not searched), the file itself a regular file (never a link). The
 * config directory and its `projects` directory are the operator's own and
 * are trusted as found: a link there (a dotfiles layout) is followed, and a
 * swap of a directory between the search and the open is not guarded against
 * (a documented limit; it needs write access to the operator's home).
 *
 * @returns {{ ok: true, path: string } | { ok: false, reason: string }}
 */
export function findClaudeTranscript({ configDir, sessionId, fs = defaultFs }) {
  if (!SESSION_ID_RE.test(String(sessionId ?? ''))) return { ok: false, reason: 'invalid-session-id' };
  const projects = join(configDir, 'projects');
  let entries;
  try {
    entries = fs.readdirSync(projects, { withFileTypes: true });
  } catch (error) {
    return { ok: false, reason: error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? 'no-transcript' : 'unreadable' };
  }
  const dirs = entries.filter((entry) => entry.isDirectory());
  if (dirs.length > MAX_PROJECT_DIRS) return { ok: false, reason: 'scan-limit' };
  const found = [];
  for (const dir of dirs) {
    const candidate = join(projects, dir.name, `${sessionId}.jsonl`);
    let stat;
    try {
      stat = fs.lstatSync(candidate);
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') continue;
      return { ok: false, reason: 'unreadable' };
    }
    if (!stat.isFile()) return { ok: false, reason: 'not-regular-file' };
    found.push(candidate);
  }
  if (found.length === 0) return { ok: false, reason: 'no-transcript' };
  if (found.length > 1) return { ok: false, reason: 'ambiguous-transcript' };
  return { ok: true, path: found[0] };
}

/**
 * The last `maxBytes` of a transcript, read through a no-follow, nonblocking
 * handle of a regular file (a FIFO never blocks the read; a link is refused).
 *
 * @returns {{ ok: true, text: string, truncatedStart: boolean, size: number }
 *   | { ok: false, reason: 'not-regular-file'|'unreadable' }}
 */
export function readTail(filePath, maxBytes = TAIL_BYTES, { fs = defaultFs } = {}) {
  let fd;
  try {
    // Windows has no O_NOFOLLOW: there the search's lstat is the only guard
    // against a link, and a swap between the search and this open is a
    // documented limit (it needs write access to the operator's home).
    // Called directly, never through the injected `fs`: the ADR-0035 §4 guard
    // pins every open site to a read-only shape.
    fd = openSync(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0));
  } catch (error) {
    return { ok: false, reason: error?.code === 'ELOOP' ? 'not-regular-file' : 'unreadable' };
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { ok: false, reason: 'not-regular-file' };
    const size = stat.size;
    const length = Math.min(size, maxBytes);
    const start = size - length;
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const n = fs.readSync(fd, buffer, read, length - read, start + read);
      // The file shrank after fstat: the bytes are not the snapshot measured.
      if (n === 0) return { ok: false, reason: 'unreadable' };
      read += n;
    }
    return { ok: true, text: buffer.toString('utf8'), truncatedStart: start > 0, size };
  } catch {
    return { ok: false, reason: 'unreadable' };
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // nothing to do: the read already decided
    }
  }
}

const defaultFs = { readdirSync, lstatSync, fstatSync, readSync, closeSync };

/**
 * The reading `runtime context reading` reports.
 *
 * `sessionId` is the session to read (default: the caller's own); the reading
 * counts (`measured_context`) only when that is the caller's session,
 * `env.CLAUDE_CODE_SESSION_ID`. `window` is the loaded
 * `claude_context_window_tokens` ({ ok, windowTokens }). No transcript path or
 * text is in the result.
 */
export function readContextReading({ host, sessionId = null, env = process.env, homeDir, window, now = new Date(), fs = defaultFs }) {
  const result = {
    host,
    status: 'unavailable',
    reason: null,
    session_id: null,
    used_tokens: null,
    measured_at: null,
    window_tokens: window?.ok ? (window.windowTokens ?? null) : null,
    threshold_ratio: CONTEXT_THRESHOLD_RATIO,
    threshold_tokens: null,
    at_or_over_threshold: null,
    age_ms: null,
    max_age_ms: MAX_READING_AGE_MS,
    measured_context: null,
  };
  const unavailable = (reason) => ({ ...result, reason });
  if (host !== 'claude') return unavailable('host-unsupported');
  const current = typeof env?.CLAUDE_CODE_SESSION_ID === 'string' && env.CLAUDE_CODE_SESSION_ID !== ''
    ? env.CLAUDE_CODE_SESSION_ID
    : null;
  const target = sessionId ?? current;
  if (target === null) return unavailable('no-session-id');
  if (!SESSION_ID_RE.test(target)) return unavailable('invalid-session-id');
  result.session_id = target;
  const configDir = claudeConfigDir({ env, homeDir });
  if (configDir === null) return unavailable('no-config-dir');
  const found = findClaudeTranscript({ configDir, sessionId: target, fs });
  if (!found.ok) return unavailable(found.reason);
  let tail = readTail(found.path, TAIL_BYTES, { fs });
  if (!tail.ok) return unavailable(tail.reason);
  let sample = lastUsage(tail.text, target, { truncatedStart: tail.truncatedStart });
  if (!sample.ok && sample.reason === 'no-usage' && tail.truncatedStart) {
    tail = readTail(found.path, TAIL_BYTES_MAX, { fs });
    if (!tail.ok) return unavailable(tail.reason);
    sample = lastUsage(tail.text, target, { truncatedStart: tail.truncatedStart });
  }
  if (!sample.ok) return unavailable(sample.reason);
  const judged = judgeReading({
    usedTokens: sample.usedTokens,
    measuredAt: sample.measuredAt,
    sessionId: target,
    currentSessionId: current,
    windowTokens: window?.ok ? window.windowTokens : null,
    configOk: window?.ok === true,
    now,
  });
  return {
    ...result,
    status: 'measured',
    reason: judged.reason,
    used_tokens: sample.usedTokens,
    measured_at: sample.measuredAt,
    threshold_tokens: judged.threshold_tokens,
    at_or_over_threshold: judged.at_or_over_threshold,
    age_ms: judged.age_ms,
    measured_context: judged.measured_context,
  };
}
