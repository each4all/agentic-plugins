// plugins/orchestrator/adapters/claude/autopilot/worker.mjs
//
// ADR-0063 D5 — the worker host: one fresh `claude -p` process per step,
// hosted over stream-json, and the context sensor of D7.
//
// Why stream-json and not `-p "<prompt>"`: a `-p` prompt run ends at its turn
// end and kills the background tasks the turn started (probe D), and peer
// ensembles run as background tasks. With `--input-format stream-json` and
// stdin held open, a finished background task re-invokes the model (probe D2),
// so the host closes stdin only once a result has arrived, no background task
// is pending, and no task notification still waits for its follow-up turn.
//
// Or once the last result's report says the worker is finished
// (`waiting_on_background: false`, every field valid; C127, ADR-0063 D5
// amendment of 2026-10-13), whatever background tasks are still pending: a
// worker that has finished its runbook has nothing left to wait for, and a
// task it left (a test run, a monitor) would otherwise hold the step open to
// its timeout. That close is armed once per result and is not pushed back by
// other stream events; a new result, a task notification or an abort
// disarms it. After it, a worker that has not exited within the grace gets
// SIGTERM on its group, then SIGKILL, and the group teardown below ends what
// is left. The step's result names the tasks it abandoned.
//
// Posture (D5): argv only, never a shell string; `manual` mode with an exact
// allowlist and denylist and `--permission-prompts none`, so nothing can wait
// on a prompt; nothing the driver passes escalates (`assertNoEscalation`).
// The worker's environment is the driver's minus the launching session's
// identity, the dispatch contract variables and the notification channel,
// plus the run id and the plugin roots, and with the step's own TMPDIR
// (scratch.mjs) in place of the driver's.
//
// On timeout or abort the driver kills only the process group it spawned (the
// ADR-0035 §4 child-only rule, the peer-runner pattern).
//
// ADR-0068 Decision 3 — the stall detector (stall.mjs) watches the step from
// its spawn to the worker's exit: every stream line and every sample of the
// run's sampler (stall-sampler.mjs) is fed to it, and each verdict change goes
// to `onStall`. In `log` mode that is all it does; with `on`, a `stalled`
// verdict aborts the step (`stalled`) as a timeout does. An idle close of
// stdin keeps the watch (a worker that ignores the EOF is judged like any);
// only the close on a finished report, an abort and the worker's exit end it.

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

import { readEnv, resolvePeerCli, showValue } from '../../../scripts/lib/peer-cli.mjs';
import { reportSaysFinished, STEP_REPORT_SCHEMA } from './policy.mjs';
import { createStallDetector, roundedSummary, stalledDetail } from './stall.mjs';
import { endStepScope, launchStep, planStepScope } from './step-scope.mjs';
import { scopedRecord } from '../../../scripts/lib/scope-launch.mjs';

// How the run starts Claude Code (C180): the driver's preflight resolves it
// once and every worker of the run spawns that launch, so the CLI the
// preflight checked is the CLI each step runs. Resolution is the companions'
// (../../../scripts/lib/peer-cli.mjs, a copy of companions/peer-cli.mjs under
// a drift check): AUTOPILOT_CLAUDE_BIN first, then CLAUDE_BIN, each a path or
// a name looked up on PATH; with neither, the bare `claude` off Windows, and
// on Windows claude.exe or the npm claude.cmd shim on PATH, never through a
// shell; the bare name is pinned to its absolute path at the run's start. A launch is `{ ok: true, command, argsPrefix, source, shim, variable }`,
// spawned as spawn(command, [...argsPrefix, ...args]); a failure is
// `{ ok: false, variable, reason }`, whose reason names the variable to set.
export const AUTOPILOT_CLAUDE_ENV = 'AUTOPILOT_CLAUDE_BIN';

export function resolveClaudeLaunch(env = process.env, {
  platform = process.platform, cwd = process.cwd(), execPath = process.execPath, fs: fsSeam,
} = {}) {
  const windows = platform === 'win32';
  const own = readEnv(env, AUTOPILOT_CLAUDE_ENV, windows);
  const viaOwn = own !== undefined && own !== '';
  // AUTOPILOT_CLAUDE_BIN keeps precedence: it stands in for CLAUDE_BIN, every
  // spelling of which (Windows names are case-insensitive) it replaces.
  const shared = readEnv(env, 'CLAUDE_BIN', windows);
  // With no override off Windows the resolver hands back the bare name, which
  // spawn would look up afresh at every start: the run pins it instead, as
  // the absolute path PATH gives now, so its workers run the claude the
  // preflight probed and a claude removed since fails the step rather than
  // falling through to the next one on PATH. Where the resolver's search
  // finds none (it skips an empty PATH entry and needs PATH set, where
  // execvp does not) the bare name stays.
  const pinBare = !viaOwn && !windows && (shared === undefined || shared === '');
  const withoutShared = () => Object.fromEntries(Object.entries(env).filter(([k]) => k.toUpperCase() !== 'CLAUDE_BIN'));
  const lookup = viaOwn ? { ...withoutShared(), CLAUDE_BIN: own }
    : pinBare ? { ...withoutShared(), CLAUDE_BIN: 'claude' }
      : env;
  const variable = viaOwn ? AUTOPILOT_CLAUDE_ENV : 'CLAUDE_BIN';
  const r = resolvePeerCli('claude', { env: lookup, platform, cwd, execPath, ...(fsSeam ? { fs: fsSeam } : {}) });
  if (!r.ok) {
    // A pin that finds nothing leaves the bare name, as before: spawn's own
    // search (an empty PATH entry, an unset PATH) may still find claude, and
    // the preflight's probe says whether it did.
    if (pinBare) return { ok: true, command: 'claude', argsPrefix: [], source: 'bare', shim: null, variable };
    // The resolver names CLAUDE_BIN; the variable the operator set is named in
    // the two places the resolver puts it (its label, opening the message, and
    // its last advice), never inside a path the message quotes.
    return { ok: false, variable, reason: viaOwn ? renamed(r.message) : r.message, detail: r.detail ?? null };
  }
  return { ok: true, command: r.command, argsPrefix: [...r.argsPrefix], source: pinBare ? 'path' : r.source, shim: r.shim ?? null, variable };
}

function renamed(message) {
  const label = 'peer CLI "claude": CLAUDE_BIN=';
  let out = message.startsWith(label) ? `peer CLI "claude": ${AUTOPILOT_CLAUDE_ENV}=${message.slice(label.length)}` : message;
  const advice = out.lastIndexOf('; set CLAUDE_BIN ');
  if (advice >= 0) out = `${out.slice(0, advice)}; set ${AUTOPILOT_CLAUDE_ENV} ${out.slice(advice + '; set CLAUDE_BIN '.length)}`;
  return out;
}

// The launch as one line, for a message.
export const launchText = (launch) => [launch.command, ...launch.argsPrefix].map((a) => showValue(a)).join(' ');

/**
 * Why a launch resolved at the run's start can no longer run, or null: a file
 * it names (its command, or the script a node shim or JavaScript override
 * runs) is gone or is no longer a file. A bare name is spawn's to find. The
 * step that finds it fails with this reason and starts no process.
 */
export function launchGone(launch, { statSync = fs.statSync } = {}) {
  if (launch.source === 'bare') return null;
  for (const file of [launch.command, ...launch.argsPrefix].filter((a) => path.isAbsolute(a) || path.win32.isAbsolute(a))) {
    let st;
    try { st = statSync(file); } catch (err) {
      const why = err?.code === 'ENOENT' ? 'no longer exists' : `cannot be read (${showValue(err?.message ?? err)})`;
      return `the Claude Code CLI the run resolved at its start (${launchText(launch)}) cannot start: ${showValue(file)} ${why}; restore it, or set ${launch.variable} to the claude executable, then run the autopilot again`;
    }
    if (!st.isFile()) {
      return `the Claude Code CLI the run resolved at its start (${launchText(launch)}) cannot start: ${showValue(file)} is no longer a file; restore it, or set ${launch.variable} to the claude executable, then run the autopilot again`;
    }
  }
  return null;
}

// ADR-0063 D5. `Task` is the subagent tool's name in a `-p` worker (2.1.281);
// interactive sessions call it `Agent`. `Monitor` lets a worker wait on its
// own peer run.
export const ALLOWED_TOOLS = Object.freeze([
  'Bash', 'Read', 'Edit', 'Write', 'NotebookEdit', 'Task', 'Skill',
  'WebFetch', 'WebSearch', 'TaskStop', 'Monitor',
]);
// Outward-facing or scope-escaping. Deny rules beat the owner's broad
// user-level allows, which reach every worker because workers must load user
// settings (enabledPlugins lives there, probe R1).
export const DENIED_TOOLS = Object.freeze([
  'Bash(git push:*)', 'Bash(gh pr:*)', 'Bash(gh release:*)', 'Bash(gh repo:*)',
  'Bash(gh api:*)', 'Bash(gh issue:*)', 'Bash(osascript:*)', 'Bash(open:*)',
  'Bash(npm publish:*)', 'Bash(git remote:*)',
  'PushNotification', 'RemoteTrigger', 'CronCreate', 'ScheduleWakeup', 'SendMessage',
  'EnterWorktree', 'Workflow',
]);
// Commit discipline: only /engineer:commit commits.
export const COMMIT_DENY = 'Bash(git commit:*)';

// The launching session's identity (D5) and the session-scoped state Claude
// Code reads from the environment: a background (`--bg`) session's permission
// rules and add-dirs travel in CLAUDE_BG_* / CLAUDE_CODE_SESSION_KIND /
// CLAUDE_RELAUNCH_* (2.1.286 binary), and would otherwise reach a worker
// started from inside one. A plain terminal has none of them (probe A2).
const SCRUB_EXACT = Object.freeze([
  'CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXECPATH',
  // No per-step notification (D15/D9); kept until the owner's shell wrapper goes (R6).
  'AGENTIC_NOTIFY_EGRESS_CHANNEL',
  // A worker is not a companion: an inherited depth makes its peer ensembles refuse.
  'AGENTIC_COMPANION_DEPTH',
  // The ADR-0019 §1 dispatch contract. /orchestrator:next sets these inside
  // the worker; inherited from an outer session they would give the worker's
  // engineer workflow a foreign parent.
  'AGENTIC_PARENT_WORKFLOW', 'AGENTIC_ORIGINATING_SUBTASK', 'AGENTIC_PROFILE', 'AGENTIC_TOPIC',
  'AGENTIC_HOST',
  // ADR-0068 Decision 5, item 11 — a run's offer of verification: the commit
  // it started from and the step's number. Only the driver that runs the
  // checks offers it (workerEnv, verify-exec): an inherited pair must never
  // make a worker's step write `verify`; the step's number is the driver's own.
  'AGENTIC_AUTOPILOT_VERIFY', 'AGENTIC_AUTOPILOT_STEP',
  // The macro file's path, exported beside the ids (ADR-0067 Decision 3);
  // inherited, it would point the worker's child at a foreign macro file.
  'AGENTIC_PARENT_WORKFLOW_PATH',
  // The dispatch selection, exported beside them (ADR-0067 Decision 4, item
  // 5); inherited, it would record a foreign selection on the worker's child.
  'AGENTIC_DISPATCH_SELECTION',
  // ADR-0067 Decision 2: where records are created, and a run's admission
  // secret. Inherited from an outer session they would name another
  // checkout's homes or another run: only the driver may supply them.
  'AGENTIC_STATE_BASE', 'AGENTIC_AUTOPILOT_TOKEN',
  // ADR-0068 Decision 6: the heavy-work lock's proof and handle chain. A
  // worker started inside a holder's ownership would join it with every
  // heavy job of its step.
  'AGENTIC_HEAVY_LOCK_PROOF', 'AGENTIC_HEAVY_LOCK_VIA',
  // Runbooks resolve their root from AGENTIC_<PLUGIN>_ROOT first; a stale
  // inherited value must not stand in for it.
  'CLAUDE_PLUGIN_ROOT',
]);
const SCRUB_PREFIXES = Object.freeze([
  'CLAUDE_CODE_SESSION_', 'CLAUDE_CODE_MESSAGING_', 'CLAUDE_CODE_CHILD_', 'CLAUDE_BG_', 'CLAUDE_RELAUNCH_',
]);

// Network pushes are blocked at the git level too. The denylist matches a
// command's leading words, so `git -C <dir> push` passes `Bash(git push:*)`
// (measured on Claude Code 2.1.286, 2026-10-01). Every git a worker runs
// inherits this environment, so a push to a network URL is rewritten to a
// scheme no remote helper serves and fails at once; local pushes (a test's
// bare repository) and every fetch are untouched. Measured with git 2.x:
//   - `pushInsteadOf` on https://, http://, ssh://, git://, on `git@`
//     (the scp-style form, git@host:path, of every common host) and on each
//     remote's own URL covers a remote without an explicit pushurl, whatever
//     the invocation (`git -C`, `sh -c`, a script);
//   - git ignores pushInsteadOf for a remote with an explicit pushurl, so
//     each such pushurl gets an `insteadOf`. A pushurl that is also a fetch
//     URL cannot get one without breaking the fetch, so the driver refuses to
//     start on such a repository (driver.mjs preflight);
//   - left open: an scp-style URL with another user (`me@host:path`) that
//     is no remote's URL.
export const PUSH_BLOCKED_SCHEME = 'autopilot-push-blocked://';
const NETWORK_URL_PREFIXES = Object.freeze(['https://', 'http://', 'ssh://', 'git://', 'git@']);

export function pushBlockConfig(base, { fetchUrls = [], pushUrls = [] } = {}) {
  const existing = Number.parseInt(base.GIT_CONFIG_COUNT ?? '0', 10);
  let n = Number.isInteger(existing) && existing > 0 ? existing : 0;
  const out = {};
  const add = (key, value) => {
    out[`GIT_CONFIG_KEY_${n}`] = key;
    out[`GIT_CONFIG_VALUE_${n}`] = value;
    n += 1;
  };
  const urls = (xs) => [...new Set(xs.filter((u) => typeof u === 'string' && u.length > 0))];
  for (const prefix of urls([...NETWORK_URL_PREFIXES, ...fetchUrls])) add(`url.${PUSH_BLOCKED_SCHEME}.pushInsteadOf`, prefix);
  const fetchSet = new Set(fetchUrls);
  for (const url of urls(pushUrls)) if (!fetchSet.has(url)) add(`url.${PUSH_BLOCKED_SCHEME}.insteadOf`, url);
  out.GIT_CONFIG_COUNT = String(n);
  return out;
}

export function workerEnv(base, { runId, seq = null, roots, remotes = {}, stateBase = null, autopilotToken = null, verifyBaseline = null, tmpDir = null }) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (SCRUB_EXACT.includes(k) || SCRUB_PREFIXES.some((p) => k.startsWith(p))) continue;
    env[k] = v;
  }
  Object.assign(env, pushBlockConfig(base, remotes));
  env.AGENTIC_AUTOPILOT = runId;
  // ADR-0068 Decision 5, item 7 — the step's number, the run's sequence
  // number for the step, which orders a step's writes against the steps
  // before and after it on the workflow (the persona's attempt mark). It
  // offers no verification: that takes AGENTIC_AUTOPILOT_VERIFY too.
  if (Number.isSafeInteger(seq) && seq > 0) env.AGENTIC_AUTOPILOT_STEP = String(seq);
  // verify-exec — the offer, only when the run makes it (driver.mjs
  // verifyOfferFor): the commit the run started from, whose declaration the
  // driver read. The step may then end with next step verify.
  if (typeof verifyBaseline === 'string' && /^[0-9a-f]{40}$/.test(verifyBaseline)) env.AGENTIC_AUTOPILOT_VERIFY = verifyBaseline;
  env.AGENTIC_ORCHESTRATOR_ROOT = roots.orchestrator;
  env.AGENTIC_ENGINEER_ROOT = roots.engineer;
  env.AGENTIC_RUNTIME_ROOT = roots.runtime;
  // ADR-0067 Decision 2 — the run's effective state root, which the driver
  // resolved once at start; never the inherited value scrubbed above.
  if (typeof stateBase === 'string' && stateBase !== '') env.AGENTIC_STATE_BASE = stateBase;
  // ADR-0067 Decision 4, item 5 — the run's secret, which admits its workers
  // to the locks it holds; never an inherited one.
  if (typeof autopilotToken === 'string' && autopilotToken !== '') env.AGENTIC_AUTOPILOT_TOKEN = autopilotToken;
  // ADR-0068, amendment of 2026-11-10 — the step's own temporary directory
  // (scratch.mjs), which the driver made and removes when the step ends: a
  // runbook's `mktemp -d` directories and a test's repositories go there.
  if (typeof tmpDir === 'string' && tmpDir !== '') env.TMPDIR = tmpDir;
  return env;
}

// The rules each worker gets on top of its runbook. No plugin roots: the
// runbooks resolve AGENTIC_<PLUGIN>_ROOT themselves since S0, and the
// capability floor (roots.mjs) requires releases that carry it.
export function systemAppend({ runId, seq, stepKind, verifyOffered = false }) {
  const commit = stepKind === 'commit'
    ? 'This is the /engineer:commit step: commit through it as its runbook says.'
    : 'Do not commit: only the /engineer:commit step commits (git commit is denied on this step).';
  return [
    `[agentic-autopilot run=${runId} step=${seq}]`,
    'You are one headless step of an owner-launched autopilot run (ADR-0063). No human is present during this step.',
    '1. Run exactly the requested command for this one step, then stop. Do not start the next verb or command yourself.',
    '2. Never ask the user or wait for an answer. When the runbook needs an owner judgment, record it the way the runbook says (an owner gate, or next step owner-decision) and report it.',
    // C173 — a commit's subject is the commit step's own file, never the
    // suggestion, which the driver refuses under autopilot.
    '3. Ceremony prompts resolve by default: take the recommendation, present in batch. A commit subject is not one: on the /engineer:commit step write each commit\'s subject to its subject file (subject.txt, or subject-<n>.txt per commit of a split) as its runbook says, never the suggested subject.',
    // verify-runbooks — under the offer, long checks are rule 7's, never a
    // background task the step waits on.
    verifyOffered
      ? '4. Run peer ensembles as host background tasks, wait for their notifications, and collect them before you finish. Never sleep-poll. Long checks are not background work here: rule 7 hands them to the driver.'
      : '4. Run peer ensembles and other long work as host background tasks, wait for their notifications, and collect them before you finish. Never sleep-poll.',
    `5. ${commit} Never push, open, update or merge pull requests, and take no other outward action.`,
    '6. End with the structured step report. A report the host takes when you end a turn to wait for a background task is provisional: set waiting_on_background = true in it, and when its notification re-invokes you, carry on with the runbook to its end and file a new report. Only the last report counts. In your last report set waiting_on_background = false: the host then ends the step and stops every background task still running, so set it only once nothing you started is still needed. workflow = the id of the engineer workflow this step worked in (null when it ran no engineer verb). next_step = that workflow\'s next_step_kind / next_step_verb / next_step_confidence exactly as the verb wrote them with finish-verb (null when it ran no verb) — not the macro-level proposal /orchestrator:next prints at its end. awaiting_owner = the owner gate this step recorded, or null. summary = one line.',
    ...(verifyOffered
      ? ['7. This run offers verification (ADR-0068 Decision 5): run only quick checks (a few test files the change touches) in this step, and hand long checks (the whole test suite, a broad npm test, a mutation run) to next step verify with the finalize\'s verify form, as the runbook says, instead of running them or waiting for the heavy-work lock in this step; the driver runs them and the next step reads their results. When this step resumes a verb after a verification batch, read the results its Phase 0 prints before acting: the failing tests named there are the evidence.']
      : []),
  ].join('\n');
}

// ADR-0035 §3 invariant 8 by reference (the runtime executor guard's shape):
// the driver never escalates the posture it declared.
const ESCALATION = [/^--dangerously/, /^--allow-dangerously/, /^--resume$/, /^-r$/, /^--continue$/, /^-c$/, /^--fork-session$/];
export function assertNoEscalation(args) {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (ESCALATION.some((re) => re.test(a))) throw new Error(`autopilot worker argv carries an escalation flag: ${a}`);
    if (a === '--permission-mode' && args[i + 1] !== 'manual') throw new Error(`autopilot worker permission mode must be manual, got ${args[i + 1]}`);
    if (a === '--permission-prompts' && args[i + 1] !== 'none') throw new Error(`autopilot worker permission prompts must be none, got ${args[i + 1]}`);
    if (/bypassPermissions/.test(a)) throw new Error('autopilot worker argv names bypassPermissions');
  }
}

export function workerArgs({ sessionId, stepKind, runId, seq, stepBudgetUsd, model, effort, verifyOffered = false }) {
  // One space-joined string per list: Claude Code splits a tool list on
  // commas and spaces outside parentheses (2.1.286), so `Bash(gh pr:*)` stays
  // one rule.
  const denied = stepKind === 'commit' ? DENIED_TOOLS : [...DENIED_TOOLS, COMMIT_DENY];
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--include-hook-events', '--session-id', sessionId,
    '--permission-mode', 'manual', '--permission-prompts', 'none',
    '--allowedTools', ALLOWED_TOOLS.join(' '),
    '--disallowedTools', denied.join(' '),
    '--append-system-prompt', systemAppend({ runId, seq, stepKind, verifyOffered }),
    '--json-schema', JSON.stringify(STEP_REPORT_SCHEMA),
    '--max-budget-usd', String(stepBudgetUsd),
  ];
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  assertNoEscalation(args);
  return args;
}

export const RAW_STREAM_MAX_BYTES = 64 * 1024 * 1024;
// A model's context window in a result's `modelUsage`. Its keys may carry a
// suffix the stream's model names lack (`claude-opus-4-7[1m]` for the
// 1M-token window): the key as written decides first, then every key that is
// the model once a bracketed suffix is dropped from both, the largest window
// among them, so the answer does not depend on the keys' order. null when no
// key gives a positive window.
const baseModel = (m) => String(m).replace(/\[[^\]]*\]$/, '');
const isWindow = (w) => typeof w === 'number' && Number.isFinite(w) && w > 0;
export function contextWindowFor(usage, model) {
  if (!usage || typeof usage !== 'object' || typeof model !== 'string') return null;
  const exact = Object.hasOwn(usage, model) ? usage[model]?.contextWindow : undefined;
  if (isWindow(exact)) return exact;
  const base = baseModel(model);
  if (base === '') return null;
  let best = null;
  for (const [key, entry] of Object.entries(usage)) {
    const w = entry?.contextWindow;
    if (baseModel(key) === base && isWindow(w) && (best === null || w > best)) best = w;
  }
  return best;
}

// The longest step timeout the host's timer holds: setTimeout keeps a delay in
// 32 bits of milliseconds, and a longer one fires at once.
export const MAX_STEP_TIMEOUT_SEC = Math.floor((2 ** 31 - 1) / 1000);
const CLOSE_DEBOUNCE_MS = 2000;
const KILL_GRACE_MS = 5000;
// After a close on a finished report, how long the worker may take to exit
// before its group gets SIGTERM (C127).
const REPORT_EXIT_GRACE_MS = 10_000;
// After the worker itself has exited, how long its output may stay open. A
// descendant that inherited the pipes (and left the process group) would
// otherwise hold the step open forever.
const DRAIN_AFTER_EXIT_MS = 3000;
// C181 — how long after its SIGKILL a step's teardown waits for the worker's
// own exit or close before it runs anyway: a worker that emits neither (a
// process the kernel cannot stop yet) must not leave the step's end, and its
// scope's kill, unreached.
const BOUND_AFTER_KILL_MS = 5000;

const parseJson = (line) => {
  try { return JSON.parse(line); } catch { return null; }
};

const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

function targetAlive(target) {
  try {
    process.kill(target, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/**
 * Empty a process group the run started: SIGTERM (unless `signalled` says it
 * already went), wait up to the grace for the group to empty, then SIGKILL and
 * wait briefly again. Resolves to 'empty' (nothing was left), 'terminated',
 * 'killed', or 'lingering' (something survived SIGKILL — a process the kernel
 * cannot stop yet). Awaited before a step is reported finished, so neither the
 * driver's exit nor its lock release can outrun the escalation.
 */
export async function terminateGroup(pgid, { graceMs = KILL_GRACE_MS, signalled = false, signalledAt = Date.now() } = {}) {
  if (!Number.isInteger(pgid) || pgid <= 0) return 'empty';
  // Windows has no process groups: there, the worker itself.
  const target = process.platform === 'win32' ? pgid : -pgid;
  if (!targetAlive(target)) return 'empty';
  if (!signalled) {
    try { process.kill(target, 'SIGTERM'); } catch { /* emptied meanwhile */ }
    signalledAt = Date.now();
  }
  while (Date.now() - signalledAt < graceMs) {
    await pause(100);
    if (!targetAlive(target)) return 'terminated';
  }
  try { process.kill(target, 'SIGKILL'); } catch { /* emptied meanwhile */ }
  for (let i = 0; i < 20; i += 1) {
    await pause(100);
    if (!targetAlive(target)) return 'killed';
  }
  return 'lingering';
}

const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/**
 * terminateGroup for the driver's exit, where nothing can be awaited: every
 * group gets SIGTERM, then up to the grace to empty, then what is left gets
 * SIGKILL, which is not waited on (the process is exiting). The backstop
 * for an exit that did not unwind its steps and tasks (a crash, a SIGHUP whose
 * output failed); on every other end no group is left in flight to kill.
 */
export function terminateGroupsSync(pgids, { graceMs = KILL_GRACE_MS } = {}) {
  const targets = [...new Set(pgids.filter((p) => Number.isInteger(p) && p > 0))]
    .map((p) => (process.platform === 'win32' ? p : -p))
    .filter(targetAlive);
  for (const t of targets) { try { process.kill(t, 'SIGTERM'); } catch { /* emptied meanwhile */ } }
  const deadline = Date.now() + graceMs;
  let left = targets;
  while (left.length > 0 && Date.now() < deadline) {
    sleepSync(50);
    left = left.filter(targetAlive);
  }
  for (const t of left) { try { process.kill(t, 'SIGKILL'); } catch { /* emptied meanwhile */ } }
}

// A worker that never started: its result is a spawn error's (no process,
// no cost reported, so the driver charges the whole reservation), and the
// policy halts the step with the reason ("the worker could not start: …").
function unstartedWorker(sessionId, reason) {
  return {
    sessionId, pid: null, begin: () => {}, abort: () => {}, ready: Promise.resolve(null),
    // No session ever existed: none for a halt to offer to resume.
    done: Promise.resolve({
      sessionId: null, exitCode: null, signal: null, spawnError: reason, aborted: null, abortReason: null, abortDetail: null,
      timeoutSec: null, lastResult: null, report: null, costUsd: null, turns: 0, model: null, plugins: null,
      peakCtx: 0, contextWindow: null, peakPct: null, denials: [], stderrTail: '', rawTruncated: false, rateLimit: null,
      reportEof: false, closedOnReport: false, abandonedBackground: [], reportTeardown: null,
      groupTeardown: 'empty', pgid: null, stall: null, scope: null, scopeTeardown: null, pipeHeld: false,
    }),
  };
}

// C181 — lingers and lingeringDetail live with the step's scope.
export { lingerReason, lingers, lingeringDetail } from './step-scope.mjs';

// The child a started worker will give the prompt to, once its launch is
// done: { pid, pgid, scoped, scope } or null when it launched nothing. A
// handle with no `ready` (an earlier shape, a test's) is ready at once.
export async function readyOf(handle) {
  if (handle?.ready) return handle.ready;
  return Number.isInteger(handle?.pid) ? { pid: handle.pid, pgid: process.platform === 'win32' ? null : handle.pid, scoped: false, scope: null } : null;
}

/**
 * Start one worker. Returns { sessionId, pid, begin(), abort(reason), done }.
 * The worker gets its prompt only from `begin()`: the driver records the
 * worker in its locks first, so a driver that dies in between leaves a worker
 * with nothing to do, which exits when the driver's end of stdin closes.
 *
 * @param o.cwd            the repository root the step runs in
 * @param o.prompt         the step command (policy.renderStep)
 * @param o.stepKind       policy step kind
 * @param o.runId, o.seq   ledger identity
 * @param o.roots          {orchestrator, engineer, runtime}
 * @param o.stepBudgetUsd  --max-budget-usd
 * @param o.stepTimeoutSec wall clock for the step
 * @param o.model, o.effort  null = the owner's Claude Code setting
 * @param o.rawPath        where the raw stream goes (ledger worker-<seq>.jsonl)
 * @param o.env            the driver's environment (defaults to process.env)
 * @param o.remotes        {fetchUrls, pushUrls} of the repository's remotes (pushBlockConfig)
 * @param o.tmpDir         the step's TMPDIR (scratch.mjs), which the caller made; null = the driver's
 * @param o.checkInit      (plugins) => null | {reason, detail}: refuse the loaded plugins
 * @param o.onRateLimit    (rate_limit_info) => void: each rate_limit_event, as it comes (throttle.mjs)
 * @param o.timing         { closeDebounceMs, reportExitGraceMs, killGraceMs } (a test seam)
 * @param o.stall          { mode: 'log' | 'on', sampler, detector } or null: the stall
 *                         detector's mode, the run's sampler (stall-sampler.mjs) and
 *                         the detector's options (stall.mjs, a test seam)
 * @param o.onStall        (record) => void: each verdict change, as it comes
 * @param o.claudeLaunch   the run's resolved launch (resolveClaudeLaunch), from the
 *                         driver's preflight; null = resolve it here
 */
export function startWorker(o) {
  const env = o.env ?? process.env;
  const timing = {
    closeDebounceMs: CLOSE_DEBOUNCE_MS, reportExitGraceMs: REPORT_EXIT_GRACE_MS, killGraceMs: KILL_GRACE_MS, boundAfterKillMs: BOUND_AFTER_KILL_MS, ...(o.timing ?? {}),
  };
  const sessionId = o.sessionId ?? randomUUID();
  const args = workerArgs({
    sessionId, stepKind: o.stepKind, runId: o.runId, seq: o.seq,
    stepBudgetUsd: o.stepBudgetUsd, model: o.model, effort: o.effort, verifyOffered: typeof o.verifyBaseline === 'string',
  });
  // Everything that can fail before the worker runs is done before it starts.
  const raw = fs.openSync(o.rawPath, 'a');
  // C180 — the launch the driver's preflight resolved and checked, the same
  // for every step of the run; resolved here only for a caller that passes
  // none. One that cannot run any more fails the step, with its reason, as a
  // spawn error does, and starts nothing.
  const launch = o.claudeLaunch ?? resolveClaudeLaunch(env);
  const unrunnable = launch.ok ? launchGone(launch) : launch.reason;
  if (unrunnable) {
    try { fs.closeSync(raw); } catch { /* closed */ }
    return unstartedWorker(sessionId, unrunnable);
  }
  const workerEnvironment = workerEnv(env, { runId: o.runId, seq: o.seq, roots: o.roots, remotes: o.remotes ?? {}, stateBase: o.stateBase ?? null, autopilotToken: o.autopilotToken ?? null, verifyBaseline: o.verifyBaseline ?? null, tmpDir: o.tmpDir ?? null });
  // C181 (ADR-0023, the autopilot worker) — the step's scope. Planned here,
  // synchronously; a direct plan spawns at once (a spawn that throws throws,
  // as before), a gated one through the handshake, whose identity reaches the
  // step's records (`o.recordScope`) before the word. `o.scope` is a test
  // seam: false launches as before with no record, or { plan, launch, end }.
  const spawnOptions = { cwd: o.cwd, env: workerEnvironment, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' };
  const command = launch.command;
  const commandArgs = [...launch.argsPrefix, ...args];
  const recordScope = async (record) => { if (o.recordScope) await o.recordScope(record); };
  const scopeSeam = o.scope === false ? null : (o.scope ?? {});
  let plan = { kind: 'direct', record: null };
  if (scopeSeam !== null) {
    try {
      plan = (scopeSeam.plan ?? planStepScope)({ runId: o.runId, seq: o.seq, env });
    } catch {
      plan = { kind: 'direct', record: null };
    }
  }
  let child = null;
  // The step's scope record as the worker's result reports it, its identity
  // when the word went, and its teardown once read.
  let scopeRecord = null;
  let identity = null;
  let launchFailure = null;
  const cancellation = new AbortController();
  let directRecorded = null;
  if (plan.kind !== 'gated') {
    try {
      child = spawn(command, commandArgs, spawnOptions);
    } catch (err) {
      try { fs.closeSync(raw); } catch { /* closed */ }
      throw err;
    }
    scopeRecord = plan.record ?? null;
    // The `none` record grants nothing: written best effort, before ready.
    directRecorded = scopeRecord === null ? Promise.resolve() : recordScope(scopeRecord).catch(() => {});
  }

  const rawMax = o.rawMaxBytes ?? RAW_STREAM_MAX_BYTES;
  let rawBytes = 0;
  let rawCapped = false;
  const writeRaw = (line) => {
    if (rawCapped) return;
    const bytes = Buffer.byteLength(line) + 1;
    try {
      if (rawBytes + bytes > rawMax) {
        rawCapped = true;
        fs.writeSync(raw, `${JSON.stringify({ type: 'autopilot', subtype: 'raw_stream_truncated', max_bytes: rawMax })}\n`);
        return;
      }
      rawBytes += bytes;
      fs.writeSync(raw, `${line}\n`);
    } catch {
      rawCapped = true; // the ledger cannot take more; the step goes on
    }
  };

  const st = {
    pending: 0, tasks: [], awaitingFollowUp: false, results: [], model: null, plugins: null,
    peakByModel: new Map(), denialEvents: [], aborted: null, abortReason: null, abortDetail: null,
    closeTimer: null, closeArm: null, stdinClosed: false, stderrTail: '', exit: null, abortedAt: null, rateLimit: null,
    // C127: the result whose finished report closed stdin, the tasks pending
    // then, and the shutdown that followed (null | 'signalled' | 'killed').
    closeResult: null, abandoned: [], reportTimers: [], reportTeardown: null, reportSignalledAt: null,
  };

  // ADR-0068 Decision 3 — the step's detector, while the watch lasts. A
  // detector or sample that throws is an unknown sample, never the step's
  // error; a callback that throws is the driver's.
  const stallMode = o.stall?.mode === 'on' ? 'on' : 'log';
  let stall = null;

  // A verdict change: recorded through onStall, and, with the detector on, a
  // `stalled` one aborts the step. None is acted on once the watch ended.
  const onVerdict = (record, act = true) => {
    if (!record || !stall) return;
    stall.last = record;
    if (o.onStall) {
      try { o.onStall(record); } catch { /* the driver's, not the step's */ }
    }
    if (act && stallMode === 'on' && record.verdict === 'stalled' && stall.watching) abort('stalled', { detail: stalledDetail(record) });
  };
  const feed = (fn) => {
    if (!stall?.watching) return;
    let record = null;
    try {
      record = fn();
    } catch {
      try { record = stall.detector.observeSample({ ok: false, why: 'probe-error' }, stall.clock.mono(), stall.clock.wall()); } catch { record = null; }
    }
    onVerdict(record);
  };
  // The watch's end: the detector's final verdict and summary, once.
  function endWatch() {
    if (!stall?.watching) return;
    stall.watching = false;
    try { stall.registration?.unregister(); } catch { /* the sampler's */ }
    let closed = null;
    try { closed = stall.detector.close(stall.clock.mono(), stall.clock.wall()); } catch { closed = null; }
    stall.summary = closed?.summary ?? null;
    onVerdict(closed?.record ?? null, false);
  }
  const startWatch = () => {
    if (!o.stall?.sampler || !Number.isInteger(child?.pid)) return;
    const clock = o.stall.sampler.clock ?? { mono: () => performance.now(), wall: () => Date.now() };
    stall = {
      clock, watching: true, last: null, summary: null, registration: null,
      detector: createStallDetector({ ...(o.stall.detector ?? {}), workerPid: child.pid, startMono: clock.mono(), startWall: clock.wall() }),
    };
    try {
      stall.registration = o.stall.sampler.register((snapshot, mono, wall) => feed(() => stall.detector.observeSample(snapshot, mono, wall)));
    } catch {
      stall.registration = null;
    }
  };

  // C181 — once the step's teardown has begun, its group is the teardown's
  // (terminateGroup signals it, then the scope's end runs): nothing else
  // signals the worker's id, which may be another group's once emptied.
  let teardownBegun = false;
  const killGroup = (signal) => {
    if (!child || teardownBegun) return;
    try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch { /* gone */ } }
  };
  // C181 — the step's end is reached by its bound whatever the worker does:
  // after the SIGKILL, a worker that emits neither exit nor close is not
  // waited on past BOUND_AFTER_KILL_MS (finish is idempotent).
  let boundTimer = null;
  const armBound = (afterMs) => {
    if (boundTimer !== null) return;
    boundTimer = setTimeout(() => { finishRef?.(st.exit?.code ?? null, st.exit?.signal ?? null); }, afterMs + timing.boundAfterKillMs);
    boundTimer.unref?.();
  };
  let finishRef = null;
  let groupReleased = false;
  // An abort's signals: SIGTERM on the group; a worker that does not exit on
  // it is killed; what the group still holds after the worker exits is
  // emptied before the step finishes (terminateGroup, awaited below). Nothing
  // before the child exists (a launch the abort cancels runs nothing).
  const escalate = () => {
    if (!child) return;
    killGroup('SIGTERM');
    setTimeout(() => { if (st.exit === null) killGroup('SIGKILL'); }, timing.killGraceMs).unref?.();
    armBound(timing.killGraceMs);
  };
  const clearReportTimers = () => {
    for (const t of st.reportTimers) clearTimeout(t);
    st.reportTimers = [];
  };
  const abort = (reason, detail = null) => {
    if (st.aborted) return;
    // An abort under way ends the stall watch (Decision 3, item 10).
    endWatch();
    st.aborted = reason;
    st.abortedAt = Date.now();
    if (detail) { st.abortReason = detail.reason ?? null; st.abortDetail = detail.detail ?? null; }
    // An abort outranks a close on a report: its own escalation runs.
    clearTimeout(st.closeTimer);
    st.closeArm = null;
    clearReportTimers();
    // A cancellation before the word launches nothing (step-scope.mjs).
    cancellation.abort();
    escalate();
  };
  const closeStdin = () => {
    if (st.stdinClosed || !child) return;
    st.stdinClosed = true;
    try { child.stdin.end(); } catch { /* already closed */ }
  };
  // The close on a finished report: EOF, then, if the worker has not exited
  // within the grace, SIGTERM on its group and SIGKILL after the kill grace.
  // Once, and never re-armed by what the stream says after it. A worker that
  // has exited is not closed on its report: its exit is judged as it is.
  const closeOnReport = (result) => {
    if (st.stdinClosed || st.aborted || st.exit !== null) return;
    st.closeResult = result;
    st.abandoned = st.tasks.map((t) => ({
      task_id: t?.task_id ?? null, task_type: t?.task_type ?? null, description: t?.description ?? null, run_id: t?.run_id ?? null,
    }));
    // The close on a finished report has its own bounded teardown: it ends
    // the stall watch, where an idle close of stdin does not.
    endWatch();
    closeStdin();
    st.reportTimers.push(setTimeout(() => {
      if (st.exit !== null || st.aborted) return;
      st.reportTeardown = 'signalled';
      st.reportSignalledAt = Date.now();
      killGroup('SIGTERM');
      st.reportTimers.push(setTimeout(() => {
        if (st.exit !== null || st.aborted) return;
        st.reportTeardown = 'killed';
        killGroup('SIGKILL');
        armBound(0);
      }, timing.killGraceMs));
    }, timing.reportExitGraceMs));
  };
  // Which close the stream allows now: 'idle' (a result, no task pending, no
  // follow-up turn owed), 'report' (the last result's report says the worker
  // is finished, with tasks still pending), or null.
  const closeMode = () => {
    if (st.stdinClosed || st.aborted || st.exit !== null || st.results.length === 0 || st.awaitingFollowUp) return null;
    if (st.pending === 0) return 'idle';
    const last = st.results.at(-1);
    return last.is_error !== true && reportSaysFinished(last.structured_output) ? 'report' : null;
  };
  const maybeClose = () => {
    const mode = closeMode();
    const last = st.results.at(-1) ?? null;
    // A close armed on this result's finished report stays armed until a new
    // result, a task notification, an abort or the worker's exit disarms it:
    // neither other events nor the task list moving (to empty and back) push
    // it back.
    if (mode !== null && st.closeArm?.mode === 'report' && st.closeArm.result === last) return;
    clearTimeout(st.closeTimer);
    st.closeArm = null;
    if (!mode) return;
    st.closeArm = { mode, result: last };
    st.closeTimer = setTimeout(mode === 'report' ? () => closeOnReport(last) : closeStdin, timing.closeDebounceMs);
  };

  const timer = setTimeout(() => abort('timeout'), o.stepTimeoutSec * 1000);

  // The observers of the child that will get the prompt, armed once it exists
  // (at once for a direct launch, after the handshake for a gated one).
  let closed = false;
  const attach = () => {
  startWatch();
  child.stdin.on('error', () => {});

  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    writeRaw(line);
    const ev = parseJson(line);
    if (!ev || typeof ev !== 'object') return;
    if (stall?.watching) feed(() => stall.detector.observeEvent(ev, stall.clock.mono(), stall.clock.wall()));
    if (ev.type === 'assistant') {
      // A subagent's messages carry its own context, not the step's.
      if (!ev.parent_tool_use_id) {
        const u = ev.message?.usage ?? {};
        const ctx = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        const model = typeof ev.message?.model === 'string' ? ev.message.model : (st.model ?? '');
        if (ctx > (st.peakByModel.get(model) ?? 0)) st.peakByModel.set(model, ctx);
      }
    } else if (ev.type === 'system') {
      if (ev.subtype === 'init') {
        if (typeof ev.model === 'string') st.model = ev.model;
        st.plugins = Array.isArray(ev.plugins) ? ev.plugins : [];
        // Which plugin code this worker actually loaded (its commands, skills
        // and hooks); the driver refuses a step that would run code other than
        // what the run pinned. Init precedes the model's first turn.
        const problem = o.checkInit ? o.checkInit(st.plugins) : null;
        if (problem) abort('provenance', problem);
      }
      if (ev.subtype === 'background_tasks_changed') {
        st.tasks = Array.isArray(ev.tasks) ? ev.tasks : [];
        st.pending = st.tasks.length;
      }
      if (ev.subtype === 'task_notification') st.awaitingFollowUp = true;
      if (ev.subtype === 'permission_denied') st.denialEvents.push({ tool: ev.tool_name ?? null, reason: ev.decision_reason ?? null });
      const hookEvent = ev.hook_event ?? ev.hook_event_name ?? null;
      if ((ev.subtype === 'hook_started' || ev.subtype === 'hook_response') && hookEvent === 'PreCompact') {
        abort('compaction-imminent');
      }
    } else if (ev.type === 'rate_limit_event') {
      // ADR-0067 Decision 6, Throttle: the driver keeps every event, from
      // every worker stream. Its bookkeeping never stops the stream.
      st.rateLimit = ev.rate_limit_info ?? null;
      if (o.onRateLimit) {
        try { o.onRateLimit(ev.rate_limit_info ?? null); } catch { /* the driver's, not the step's */ }
      }
    } else if (ev.type === 'result') {
      st.results.push(ev);
      st.awaitingFollowUp = false;
    }
    maybeClose();
  });
  child.stderr.on('data', (d) => { st.stderrTail = (st.stderrTail + d.toString()).slice(-2000); });
    child.on('error', (err) => finishRef(null, null, err.message));
    child.on('exit', (code, signal) => {
      st.exit = { code, signal };
      endWatch();
      setTimeout(() => finishRef(code, signal), DRAIN_AFTER_EXIT_MS).unref?.();
    });
    child.on('close', (code, signal) => { closed = true; finishRef(st.exit?.code ?? code, st.exit?.signal ?? signal); });
  };

  const done = new Promise((resolve) => {
    let settled = false;
    const finish = async (code, signal, spawnError) => {
      if (settled) return;
      settled = true;
      teardownBegun = true;
      endWatch();
      clearTimeout(timer);
      clearTimeout(boundTimer);
      clearTimeout(st.closeTimer);
      clearReportTimers();
      try { fs.closeSync(raw); } catch { /* already closed */ }
      // C181 — a pipe not closed by now is held by a process outside the
      // worker, or one its kill could not end: reported, not waited on.
      const pipeHeld = child !== null && !closed && !spawnError;
      // Output a descendant still holds is abandoned, not waited on.
      try { child?.stdout?.destroy(); } catch { /* closed */ }
      try { child?.stderr?.destroy(); } catch { /* closed */ }
      // A step ended by its bound with the worker still there (a process the
      // kernel cannot stop yet) keeps no hold on the driver's own exit.
      if (child !== null && st.exit === null) {
        try { child.stdin?.destroy(); } catch { /* closed */ }
        try { child.unref?.(); } catch { /* gone */ }
      }
      const last = st.results.at(-1) ?? null;
      const usage = last?.modelUsage && typeof last.modelUsage === 'object' ? last.modelUsage : {};
      // Each main-thread sample against its own model's window.
      let peakCtx = 0;
      let peakPct = null;
      let contextWindow = null;
      for (const [model, ctx] of st.peakByModel) {
        if (ctx > peakCtx) peakCtx = ctx;
        const win = contextWindowFor(usage, model) ?? (model === '' && st.model ? contextWindowFor(usage, st.model) : null);
        if (typeof win === 'number' && win > 0 && (peakPct === null || ctx / win > peakPct)) {
          peakPct = ctx / win;
          contextWindow = win;
        }
      }
      const resultDenials = Array.isArray(last?.permission_denials)
        ? last.permission_denials.map((d) => ({ tool: d?.tool_name ?? null, reason: null }))
        : null;
      // The close on a report holds only while its result is still the last:
      // a result after it (the stream may go on past EOF) is judged as any.
      const reportEof = st.closeResult !== null;
      const closedOnReport = reportEof && st.closeResult === last;
      // Nothing the step started outlives it in its process group: on a close
      // on a report, the background tasks it abandoned included.
      const signalled = st.aborted !== null || st.reportTeardown !== null;
      const groupTeardown = spawnError || child === null
        ? 'empty'
        : await (o.terminateGroup ?? terminateGroup)(child.pid, { signalled, signalledAt: st.abortedAt ?? st.reportSignalledAt ?? Date.now() });
      // C181 — once its group is emptied the step names no group to signal
      // (the driver's exit list): its id may be another's while the scope's
      // end runs.
      if (groupTeardown !== 'lingering') groupReleased = true;
      // C181 (ADR-0023, the autopilot worker) — once the group's signals and
      // their grace are done, the step's scope is ended, whatever the claude's
      // own exit or close: the kill under every check, then the wait for gone.
      // A teardown not read gone keeps the step as a lingering group is kept.
      let scopeTeardown = null;
      if (identity !== null) {
        try {
          scopeTeardown = (await (scopeSeam?.end ?? endStepScope)(identity)).teardown;
        } catch (err) {
          scopeTeardown = { state: 'withheld', at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), check: `end-failed: ${String(err?.message ?? err)}` };
        }
      }
      resolve({
        // No session when the launch ran nothing.
        sessionId: child === null ? null : sessionId,
        exitCode: code,
        signal,
        spawnError: spawnError ?? null,
        aborted: st.aborted,
        abortReason: st.abortReason,
        abortDetail: st.abortDetail,
        timeoutSec: o.stepTimeoutSec,
        lastResult: last
          ? { is_error: last.is_error === true, subtype: last.subtype ?? null, num_turns: last.num_turns ?? null }
          : null,
        report: last?.structured_output ?? null,
        // null when no result reported a cost (a killed worker): the driver
        // then charges the step's whole budget rather than nothing.
        costUsd: typeof last?.total_cost_usd === 'number' ? last.total_cost_usd : null,
        turns: st.results.length,
        model: st.model,
        plugins: st.plugins,
        peakCtx,
        contextWindow,
        peakPct,
        denials: resultDenials ?? st.denialEvents,
        stderrTail: st.stderrTail,
        rawTruncated: rawCapped,
        // The stream's last rate_limit_info, or null when it carried none.
        rateLimit: st.rateLimit,
        // C127: whether the host closed stdin on a finished report (history,
        // whatever came after), whether that close still holds (its result is
        // the last, which exempts the exit from judgment), the background
        // tasks pending at that EOF ({task_id, task_type, description, run_id}
        // each), and whether the worker had to be signalled after it.
        reportEof,
        closedOnReport,
        abandonedBackground: reportEof ? st.abandoned : [],
        reportTeardown: st.reportTeardown,
        groupTeardown,
        pgid: spawnError || child === null || process.platform === 'win32' ? null : child.pid,
        // C181 — the step's scope record (scoped, abandoned or none; null when
        // the launch wrote none), its teardown (null when it made no scope),
        // and whether a pipe was still held at the step's end.
        scope: scopeRecord,
        scopeTeardown,
        pipeHeld,
        // ADR-0068 Decision 3, item 7 — the detector's mode, its summary (whole
        // ms) and its last verdict's record; null when no sampler watched.
        stall: stall ? { mode: stallMode, summary: roundedSummary(stall.summary), last: stall.last } : null,
      });
    };
    finishRef = finish;
  });

  // The prompt goes only from begin(), and only to the child that will get
  // it: begin() before ready sends it once the child is armed.
  let begun = false;
  let sent = false;
  let armed = false;
  const send = () => {
    // An abort is final for the prompt: a queued one is never sent after it.
    if (!begun || sent || !armed || !child || st.aborted) return;
    sent = true;
    child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: o.prompt }] } })}\n`);
  };
  const begin = () => {
    if (begun) return;
    begun = true;
    send();
  };
  const readyInfo = () => (child === null ? null : {
    pid: child.pid, pgid: process.platform === 'win32' ? null : child.pid, scoped: identity !== null, scope: scopeRecord,
  });
  let ready;
  if (child !== null) {
    attach();
    armed = true;
    send();
    ready = directRecorded.then(readyInfo);
  } else {
    ready = (async () => {
      let res;
      try {
        res = await (scopeSeam.launch ?? launchStep)({
          plan, command, args: commandArgs, options: spawnOptions, recordScope, signal: cancellation.signal,
        });
      } catch (err) {
        res = { child: null, failure: `spawn-failed: ${String(err?.message ?? err)}` };
      }
      if (!res.child) {
        launchFailure = res.failure ?? 'scope_launch_failed';
        // A recorded identity whose abandoned mark was not written: the
        // step's records name that scope, so its end reads it (C181).
        if (res.identity) {
          identity = res.identity;
          scopeRecord = scopedRecord(res.identity);
        }
        // Nothing runs: the step ends as an unstarted one does, aborted when
        // an abort cancelled the launch.
        finishRef(null, null, st.aborted ? null : `the step's scoped launch launched nothing (${launchFailure})`);
        return null;
      }
      child = res.child;
      identity = res.scoped ? res.identity : null;
      scopeRecord = res.scoped ? scopedRecord(res.identity) : (res.record ?? null);
      attach();
      armed = true;
      // An abort that came while the launch was under way reaches the child,
      // which then never gets the prompt.
      if (st.aborted) escalate();
      else send();
      return readyInfo();
    })();
  }
  return {
    sessionId,
    get pid() { return groupReleased ? null : (child?.pid ?? null); },
    ready,
    begin,
    abort,
    done,
  };
}
