// ADR-0074 Decision 1 (implementation note of 2026-12-08, B1-critique-cap) —
// the effective interactive_continue level of a checkout, as a persona's
// writer reads it before it takes a workflow's lock. The level is the
// runtime's to resolve (plugins/runtime/scripts/interactive-continue.mjs
// `level`); a persona finds that capability through its discover-runtime
// resolver and runs it as a child process (copy-not-import, ADR-0010 §5).
//
// The rules a writer keeps:
// - Any named autopilot run reads `off`: the setting is inert under autopilot
//   (Decision 1, item 6), where the driver decides every step and the
//   autopilot cap counts its own rounds. The caller says whether one is
//   named (`autopilot`, read by state.mjs, the one script that reads the
//   environment's autopilot variable); anything but `false` reads `off`.
// - A runtime that does not resolve, or is older than the first release that
//   ships the capability (CONTINUATION_RUNTIME_FLOOR), reads `off`, as the
//   capability's consumer contract says.
// - A run that fails, times out or prints anything but the level's report
//   reads `off`, with why. A report the runtime gives with level `off`
//   (`ok` false included) keeps its own reason.
// - It never throws: a writer that counts nothing because the level could not
//   be read is the state before this release.
//
// Only `local` and `land` turn the interactive critique cap on (Decision 4,
// item 1); `land` is `local` for every step that writes nothing remote.
//
// The report also carries the continued-step budget's default (Decision 4,
// item 3; B2): `stepBudget` is the runtime's `step_budget` when it is a
// whole number from 1 to 64, else null (a runtime that declares none, or a
// level that is off). The floor stays: a runtime without the declaration
// still gives its level, and only a step that opens a budget needs it.

import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

export const CONTINUATION_CAPABILITY = 'interactive-continue.mjs';
/** The first runtime release whose interactive-continue.mjs prints the level. */
export const CONTINUATION_RUNTIME_FLOOR = '0.106.0';
export const CONTINUATION_LEVELS = Object.freeze(['off', 'local', 'land']);
const LEVEL_TIMEOUT_MS = 30_000;

/** Whether a level turns the interactive critique cap on. */
export const continuationOn = (level) => level === 'local' || level === 'land';

const off = (reason, detail = null) => ({ level: 'off', reason, detail, stepBudget: null });
const STEP_BUDGET_MAX = 64;
const stepBudgetOf = (report) => (Number.isSafeInteger(report.step_budget) && report.step_budget >= 1 && report.step_budget <= STEP_BUDGET_MAX ? report.step_budget : null);

// The runtime's root with the capability at or over the floor, or null; the
// default resolver, loaded only when it is used.
async function defaultDiscover({ env }) {
  const { discoverRuntimePluginRoot } = await import('../discover-runtime.mjs');
  return discoverRuntimePluginRoot({
    env,
    capability: CONTINUATION_CAPABILITY,
    minVersion: CONTINUATION_RUNTIME_FLOOR,
    // A note about a cross-host fallback is not this read's to print.
    stderr: { write() {} },
  });
}

function defaultRun({ root, repoRoot, env }) {
  const r = spawnSync(process.execPath, [join(root, 'scripts', CONTINUATION_CAPABILITY), 'level', '--repo-root', repoRoot], {
    cwd: repoRoot, env, encoding: 'utf8', timeout: LEVEL_TIMEOUT_MS,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ?? null };
}

/**
 * The effective level of the checkout `repoRoot` (the workflow's checkout):
 * `{ level, reason, detail, stepBudget }`, `level` one of CONTINUATION_LEVELS.
 * `autopilot` is whether an autopilot run is named (autopilotNamed in
 * state.mjs): only `false` reads further. Seams:
 * `discover({env})` resolves the runtime's root or null; `run({root,
 * repoRoot, env})` runs its `level` command and returns `{status, stdout,
 * stderr, error}`.
 */
export async function resolveContinuationLevel({ repoRoot, autopilot, env = process.env, discover = defaultDiscover, run = defaultRun } = {}) {
  try {
    if (autopilot !== false) return off(autopilot === true ? 'autopilot-run' : 'autopilot-unknown');
    if (typeof repoRoot !== 'string' || repoRoot === '') return off('no-checkout');
    // A relative checkout is the caller's, resolved once: the runtime runs in it.
    repoRoot = resolve(repoRoot);
    const root = await discover({ env });
    if (typeof root !== 'string' || root === '') return off('runtime-unresolved', `no runtime ${CONTINUATION_RUNTIME_FLOOR} or newer with scripts/${CONTINUATION_CAPABILITY} resolved`);
    const r = await run({ root, repoRoot, env });
    if (r?.error) return off('level-failed', String(r.error.message ?? r.error));
    if (r?.status !== 0) return off('level-failed', `exit ${r?.status ?? 'none'}: ${String(r?.stderr ?? '').trim().split('\n')[0]}`);
    let report;
    try {
      report = JSON.parse(String(r.stdout ?? ''));
    } catch {
      return off('level-unreadable', 'the level report is not JSON');
    }
    if (report === null || typeof report !== 'object' || !CONTINUATION_LEVELS.includes(report.level)) {
      return off('level-unreadable', 'the level report names no level');
    }
    if (report.level === 'off') return off(typeof report.reason === 'string' && report.reason !== '' ? report.reason : 'off');
    // A level other than off only from a report that says it succeeded (the
    // runtime's `ok` is a boolean): a missing or other value is no level.
    if (report.ok !== true) return off('level-unreadable', 'the level report does not say it succeeded');
    return { level: report.level, reason: typeof report.reason === 'string' ? report.reason : null, detail: null, stepBudget: stepBudgetOf(report) };
  } catch (err) {
    return off('level-failed', String(err?.message ?? err));
  }
}
