// COPIED from persona-pipeline — do not edit this copy.
// Source: persona-pipeline/files/scripts/lib/context-reading.mjs, byte for byte below these
// three lines; tests/scripts/test-orchestrator-peer-snapshot-parity.mjs checks it.
// ADR-0074 Decision 6, item 4 (C2-continue-check; owner ruling of 2026-12-07)
// — the measured context reading the session advice takes, computed in the
// process that advises, in the session that runs it, never read from a file
// or a value printed earlier: a printed reading lands in the session
// transcript, which a forked session copies (A3's implementation note).
//
// On Claude it runs the runtime's sensor, `context.mjs reading --host claude
// --format json` (runtime 0.107.0 or newer, resolved by discover-runtime with
// the capability `context.mjs`, as the level is resolved), and passes its
// `measured_context` on in memory. On Codex there is no sensor: nothing is
// spawned and no context is ever cited (AGENTS.md principle 5).
//
// Every outcome is an answer, never a throw: `{ measured, sensor }`, where
// `measured` is `{ atOrOverThreshold, measuredAt, source }` or null, and
// `sensor` says what happened (`measured`, `unavailable` with the sensor's
// reason, `host-unsupported`, `runtime-unresolved`, `failed`, `malformed`).
// Only `measured` cites the context; no outcome stops a chain by itself.

import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

export const CONTEXT_CAPABILITY = 'context.mjs';
/** The first runtime release whose context.mjs prints the reading. */
export const CONTEXT_SENSOR_FLOOR = '0.107.0';
export const SENSOR_STATES = Object.freeze(['measured', 'unavailable', 'host-unsupported', 'runtime-unresolved', 'failed', 'malformed']);
const READING_TIMEOUT_MS = 10_000;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

// The runtime's root with the sensor at or over the floor, or null; the
// default resolver, loaded only when it is used.
async function defaultDiscover({ env }) {
  const { discoverRuntimePluginRoot } = await import('../discover-runtime.mjs');
  return discoverRuntimePluginRoot({
    env,
    capability: CONTEXT_CAPABILITY,
    minVersion: CONTEXT_SENSOR_FLOOR,
    // A note about a cross-host fallback is not this read's to print.
    stderr: { write() {} },
  });
}

function defaultRun({ root, checkout, env }) {
  const r = spawnSync(process.execPath, [join(root, 'scripts', CONTEXT_CAPABILITY), 'reading', '--host', 'claude', '--format', 'json'], {
    cwd: checkout, env, encoding: 'utf8', timeout: READING_TIMEOUT_MS,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ?? null };
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sensorOf = (state, extra = {}) => ({ state, ...extra });

// A UTC instant a calendar holds: the shape, and the same instant printed
// back (Date.parse rolls February 30 over to March 2).
function realInstant(s) {
  if (typeof s !== 'string' || !ISO_RE.test(s)) return false;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return false;
  const back = new Date(t).toISOString();
  return back === s || back === s.replace(/Z$/, '.000Z');
}

/** The reading's `measured_context` held to the advice's input form, or null. */
export function measuredContextOf(value) {
  if (!isObject(value)) return null;
  const keys = Object.keys(value).sort().join(',');
  if (keys !== 'atOrOverThreshold,measuredAt,source') return null;
  if (typeof value.atOrOverThreshold !== 'boolean') return null;
  if (!realInstant(value.measuredAt)) return null;
  if (typeof value.source !== 'string' || value.source.trim() === '' || value.source.length > 512 || CONTROL_RE.test(value.source)) return null;
  return { atOrOverThreshold: value.atOrOverThreshold, measuredAt: value.measuredAt, source: value.source };
}

/**
 * The context reading of the session this process runs in. `host` is the
 * CLI's; `checkout` is the directory the sensor runs in (its config layer).
 * Seams: `discover({env})` resolves the runtime's root or null; `run({root,
 * checkout, env})` runs the sensor and returns `{status, stdout, stderr,
 * error}`.
 */
export async function readContextReading({ host, checkout, env = process.env, discover = defaultDiscover, run = defaultRun } = {}) {
  if (host !== 'claude') return { measured: null, sensor: sensorOf('host-unsupported') };
  try {
    const root = await discover({ env });
    if (typeof root !== 'string' || root === '') {
      return { measured: null, sensor: sensorOf('runtime-unresolved', { detail: `no runtime ${CONTEXT_SENSOR_FLOOR} or newer with scripts/${CONTEXT_CAPABILITY} resolved` }) };
    }
    const r = await run({ root, checkout: typeof checkout === 'string' && checkout !== '' ? resolve(checkout) : process.cwd(), env });
    if (r?.error) return { measured: null, sensor: sensorOf('failed', { detail: String(r.error.message ?? r.error) }) };
    if (r?.status !== 0) return { measured: null, sensor: sensorOf('failed', { detail: `exit ${r?.status ?? 'none'}: ${String(r?.stderr ?? '').trim().split('\n')[0]}` }) };
    let report;
    try {
      report = JSON.parse(String(r.stdout ?? ''));
    } catch {
      return { measured: null, sensor: sensorOf('malformed', { detail: 'the reading is not JSON' }) };
    }
    if (!isObject(report) || report.command !== 'reading') return { measured: null, sensor: sensorOf('malformed', { detail: 'the report is not a reading' }) };
    if (report.measured_context === null || report.measured_context === undefined) {
      return { measured: null, sensor: sensorOf('unavailable', { reason: typeof report.reason === 'string' ? report.reason : null }) };
    }
    // A measured reading carries no reason and a measured status: one that
    // says otherwise beside a measured_context is no reading.
    if ((report.reason !== null && report.reason !== undefined) || (report.status !== undefined && report.status !== 'measured')) {
      return { measured: null, sensor: sensorOf('malformed', { detail: 'the reading carries a reason or a status other than measured beside measured_context' }) };
    }
    const measured = measuredContextOf(report.measured_context);
    if (measured === null) return { measured: null, sensor: sensorOf('malformed', { detail: 'measured_context is not { atOrOverThreshold, measuredAt, source }' }) };
    return { measured, sensor: sensorOf('measured', { at_or_over_threshold: measured.atOrOverThreshold, measured_at: measured.measuredAt }) };
  } catch (err) {
    return { measured: null, sensor: sensorOf('failed', { detail: String(err?.message ?? err) }) };
  }
}
