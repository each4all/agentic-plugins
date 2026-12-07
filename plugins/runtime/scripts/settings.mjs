#!/usr/bin/env node
// plugins/runtime/scripts/settings.mjs
//
// ADR-0024 settings surface. Dry-run is the default. Config apply mode writes
// only agentic-plugins-owned config files. Plugin management execution requires
// a separate explicit executor flag. Runtime does not write Codex host config:
// the former --apply-codex-plugin-hooks [features].plugin_hooks write was
// removed per ADR-0035 §6 (plugin hooks gate via generic [features].hooks on
// current Codex, or a manual plugin_hooks edit on legacy Codex < ~0.134).
// Codex hook review/trust is host-session UI state, so runtime can only record
// an explicit operator attestation artifact after the user reviews /hooks.

import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

import { PLUGIN_NAMES, RUNTIME_VERSION, codexHookStateAttestHint, evaluateCodexHookStateGate, formatCodexHookStateLines, runCommand, runDoctor, codexPerPluginVerbs } from './doctor.mjs';
import { resolvePeerExecutionContext } from './lib/peer-execution-context.mjs';
import { resolveCodexHome } from './lib/state-readers.mjs';
import { semverCompare } from './lib/semver.mjs';
import { assessEntryBriefReadiness, assessSessionCaptureReadiness, claudePluginListEnablement } from './lib/session-readiness.mjs';
import { buildReceiverReinstallStep, inspectInstalledReceivers } from './lib/receiver-inventory.mjs';
import {
  CONFIG_KEYS,
  CONFIG_KEY_FAMILIES,
  ENTRY_BRIEF_ENV_KEYS,
  SESSION_KEY_DEFAULTS,
  USER_SCOPE_ONLY_CONFIG_KEYS,
  loadEntryBriefConfig,
  loadInteractiveContinueConfig,
  normalizeConfigKey,
  parseRuntimeConfigToml,
  scanRuntimeConfigLines,
  validateConfigValue,
} from './lib/runtime-config.mjs';
import { sanitizeValue } from './lib/sanitize.mjs';
import { resolveRepoRoot } from './lib/repo-root.mjs';

import {
  EXECUTABLE_PLUGIN_ACTIONS,
  EXECUTABLE_PLUGIN_CLEANUP_ACTIONS,
  HOST_COMMAND_STILL_RUNNING,
  busyHostsOf,
  holdCommandsOnBusyHosts,
  holdRecommendation,
  waitForStillRunningText,
  buildPluginCleanupManualFollowups,
  buildPluginCleanupPlans,
  buildPluginManagementManualFollowups,
  buildPluginManagementPlan,
  buildPluginPlans,
  collectMutationActions,
  computeMutationPlanHash,
  summarizePluginCleanupPlans,
  summarizePluginCleanupStatus,
  summarizePluginManagementPlans,
  uniqueStrings,
} from './lib/plugin-management-plan.mjs';
// The single version authority for the Codex /hooks attestation (S8a4). The producer
// here and doctor's currency mirror MUST resolve "the installed version" through the
// SAME leaf, or a freshly recorded attestation reads stale on the machine that wrote it.
import { parseCodexCliVersion, resolveCodexInstalledPluginVersion } from './lib/codex-attestation-versions.mjs';
import { expandArgsFile } from './lib/args-file.mjs';
import { exitAfterFlush } from './lib/exit-after-flush.mjs';
import { isCliEntry } from './lib/cli-entry.mjs';
import { resolveHostLaunches } from './lib/host-cli-launch.mjs';

// 1.17 → 1.18 (additive): report.plugin_management / report.plugin_cleanup gain
// `plan_hash` (§1.6 drift guard) so bootstrap can read a dry-run plan's hash and
// present `--expected-plan-hash`. Probe-derived, so still null in local_plan mode.
// 1.18 → 1.19 (additive, S8a4): report.codex_hook_review gains the canonical
// `bound_versions` (Codex CLI + per-plugin, list-authoritative) and `attested_plugins`
// alongside the retained legacy `plugin_versions` (settings-report-contract.md §additive).
// 1.20 → 1.21 (additive, ADR-0044 S4): report.session_readiness — the shared
// lib/session-readiness.mjs assessment of the half-enabled capture states
// (session-capture-contract.md §13), evaluated in BOTH report scopes
// (filesystem+env reads only), with overall.session_readiness_warnings.
// 1.21 → 1.22 (additive, ADR-0045 S7b): the session family gains the
// user-scope-only entry_brief / entry_brief_empty keys — config target plans
// gain refused_user_scope_only, session_settings keys gain user_scope_only /
// env_override plus the family-level user_scope_only_keys /
// user_scope_resolution_order, and the repo target structurally refuses the
// user-scope-only pair (settings-report-contract.md version lockstep).
// 1.22 → 1.23 (additive, ADR-0045 S8): report.entry_readiness — the shared
// lib/session-readiness.mjs entry-side assessment of the entry_brief
// half-enabled hook-chain states (session-capture-contract.md §18),
// evaluated in BOTH report scopes (filesystem+env reads only), with
// overall.entry_readiness_warnings.
// 1.25 — the config plan gained a fourth op. `planned_writes[].op` can now be
// `remove`, `after` can be `null` (the REMOVED state, distinct from an absent
// key's `keep`), and an applied plan carrying removals adds `removed_lines`.
// A typed consumer pinned to 1.24 would misread or reject those, and
// settings-report-contract.md §4 requires the constant and its pinning
// assertions to move together (cross-host review, MAJOR — the shape changed
// under the old identifier).
// 1.27 (non-additive, ADR-0064 Decision 7): the notify family and the two
// plan surfaces left with the notification emitter — `notify_settings`,
// `notification_plan`, `egress_launcher_plan` and `overall.notify_warnings`
// are gone (settings-report-contract.md §3).
// 1.28 (additive, R2): a plugin-management or cleanup `result` gains
// `child_running` / `child_pid` — a mutating command still running after its
// timeout is reported as such (failure_type `timeout_child_running`).
// 1.30 (additive, ADR-0074 Decision 1): report.interactive_continue — the
// read-only view of the interactive_continue level and the land grants
// (lib/runtime-config.mjs loadInteractiveContinueConfig), evaluated in BOTH
// report scopes (filesystem+env reads only), with
// overall.interactive_continue_warnings. Settings never plans a write for
// either key.
export const SETTINGS_SCHEMA_VERSION = 'runtime-settings-1.30';

// 1.1 → 1.2 (machine-bootstrap-contract.md §1.5, ADR-0046 §5): the plugin-
// management and cleanup executors are now write-ahead — the artifact gains the
// nonterminal `planned` / `in-progress` statuses, a per-action `journal[]`, the
// `planned_actions` durable-intent list, and the `plan_hash` (§1.6 drift guard).
// 1.2 → 1.3 (additive, S8a4): artifact.codex_hook_review gains the canonical
// `bound_versions` + `attested_plugins` the completion reducer re-validates (§8.2),
// alongside the retained legacy `plugin_versions` for the compat window.
export const SETTINGS_EXECUTION_ARTIFACT_SCHEMA_VERSION = 'runtime-settings-execution-artifact-1.4';
// The config-key contract — key families, session defaults, per-key
// validators, and the TOML read parser — lives in lib/runtime-config.mjs so a
// consumer reads the OFFICIAL key surface without loading this plan pipeline.
// Re-exported here to keep the public settings API unchanged.
export {
  CONFIG_KEY_FAMILIES,
  CONFIG_KEYS,
  ENTRY_BRIEF_EMPTY_MODES,
  ENTRY_BRIEF_MODES,
  SESSION_CAPTURE_MODES,
  SESSION_KEY_DEFAULTS,
  USER_SCOPE_ONLY_CONFIG_KEYS,
  parseRuntimeConfigToml,
} from './lib/runtime-config.mjs';

const TARGETS = new Set(['repo', 'user', 'both']);
const PLUGIN_MANAGEMENT_HOSTS = new Set(['all', 'claude', 'codex']);
const DEFAULT_PLUGIN_MANAGEMENT_TIMEOUT_MS = 120000;
// How long a timed-out plugin-management or cleanup command gets, after
// SIGTERM, to close before the report says it is still running (R2).
const MUTATING_COMMAND_CLOSE_GRACE_MS = 5000;

// Records a mutating command still running after that grace in the run's
// list, with its host and the `closed` promise runCommand gives it.
function trackStillRunningCommand(stillRunningCommands, host, result) {
  if (result?.child_running === true) {
    stillRunningCommands.push({
      host,
      pid: result.child_pid,
      closed: typeof result.closed?.then === 'function' ? result.closed : Promise.resolve(),
    });
  }
}

// A host whose earlier mutating command of this run is still running gets no
// further command (R2): the next install, uninstall or preflight would race
// it. The plan is blocked, not failed: it never started.
function blockBehindStillRunningCommand(plan, stillRunningCommands) {
  const running = stillRunningCommands.filter((command) => command.host === plan.host);
  if (running.length === 0) return false;
  const pids = running.map(({ pid }) => pid).filter((pid) => Number.isSafeInteger(pid));
  const named = pids.length > 0 ? `pid ${pids.join(', pid ')}` : 'the timed-out command';
  plan.executed = false;
  plan.status = 'blocked';
  plan.block_reason = HOST_COMMAND_STILL_RUNNING;
  plan.blocked_by_pids = pids;
  plan.reason = `not started: an earlier ${plan.host} command of this run (${named}) is still running, and this one would race it`;
  plan.next_step = waitForStillRunningText(pids);
  return true;
}
const SETTINGS_RUN_ID_RE = /^settings-\d{8}T\d{6}Z-[0-9a-f]{6}$/;
// Write-ahead status taxonomy (machine-bootstrap-contract.md §1.5). A nonterminal
// record is an INTERRUPTED run — it has zero failures precisely because it has not
// finished, so readers MUST treat it as not-available, never as a clean success.
const SETTINGS_EXECUTION_TERMINAL_STATUSES = new Set(['completed', 'failed', 'refused']);
const SETTINGS_EXECUTION_NONTERMINAL_STATUSES = new Set(['planned', 'in-progress']);
const DEFAULT_HOST_INSTALL_COMMANDS = {
  claude: 'install Claude Code with the host-native installer, then run `claude --version`',
  codex: 'install Codex CLI with the host-native installer, then run `codex --version`',
};

export async function runSettings({
  repoRoot = process.cwd(),
  homeDir = homedir(),
  env = process.env,
  now = new Date(),
  runner = undefined,
  format = 'text',
  host = 'auto',
  apply = false,
  target = 'both',
  desired = {},
  // §Config removal — the keys to DELETE from the selected layer(s). Separate
  // from `desired` because `normalizeDesiredConfig` drops null/empty by design,
  // so removal has no expressible encoding there.
  unset = [],
  executePluginManagement = false,
  executePluginCleanup = false,
  attestCodexHookReview = false,
  // The two plugin-management modifiers stay ABSENT (undefined) until after
  // the probe-free conflict gate below — a value-comparison gate would let
  // `--skip-host-cli-probes --plugin-management-host all` through even though
  // the contract rejects the flag itself (settings-report-contract.md §1).
  pluginManagementHost = undefined,
  pluginManagementTimeoutMs = undefined,
  skipHostCliProbes = false,
  runId = null,
  // §1.6 plan/executor drift: an operator-supplied hash the executor revalidates
  // against the freshly recomputed plan, refusing on divergence. Null = no guard.
  expectedPlanHash = null,
  // R2: the run's mutating commands still running after their timeout and
  // close grace, each `{ host, pid, closed }`, appended as they happen. The
  // CLI passes its own list so it can wait for them on every path out,
  // including a rejection after one started; an in-process caller that exits
  // its process before each `closed` resolves cuts that command short.
  stillRunningCommands = [],
} = {}) {
  if (!TARGETS.has(target)) throw new Error('--target must be repo, user, or both');
  // Probe-free conflict gate (settings-report-contract.md §1-§2) — MUST run
  // inside the exported API, on the RAW options, BEFORE any probe, run-id
  // normalization, config write, or artifact write. A flag is rejected iff
  // its effect consumes host-CLI probe evidence or it exclusively
  // parameterizes a rejected flag; presence (not value) is what conflicts.
  if (skipHostCliProbes) {
    const conflicts = [];
    if (executePluginManagement) conflicts.push('--execute-plugin-management consumes host-CLI probe evidence');
    if (executePluginCleanup) conflicts.push('--execute-plugin-cleanup consumes host-CLI probe evidence');
    if (attestCodexHookReview) conflicts.push('--attest-codex-hook-review consumes host-CLI probe evidence');
    if (pluginManagementHost !== undefined) conflicts.push('--plugin-management-host exclusively parameterizes the rejected plugin-management executor');
    if (pluginManagementTimeoutMs !== undefined) conflicts.push('--plugin-management-timeout-ms exclusively parameterizes the rejected plugin-management executor');
    if (runId !== null && runId !== undefined) conflicts.push('--run-id exclusively parameterizes the rejected settings execution artifact');
    if (expectedPlanHash !== null && expectedPlanHash !== undefined) conflicts.push('--expected-plan-hash exclusively parameterizes the rejected plugin-management executor');
    if (conflicts.length > 0) {
      throw new Error(`--skip-host-cli-probes conflicts (plugins/runtime/docs/settings-report-contract.md §1): ${conflicts.join('; ')}`);
    }
  }
  // A hook-review attestation snapshots the OBSERVED hook/plugin state at probe time
  // and binds it as the operator's claim (machine-bootstrap-contract.md §8.2, S8a4). A
  // plugin-management/cleanup execution in the SAME run mutates that state AFTER the
  // probe, so the attestation would bind a pre-execution snapshot the run itself then
  // invalidated — recorded `attested` against versions/hook state that no longer hold.
  // Refuse the combination; attest in a separate run once the install/cleanup settled.
  if (attestCodexHookReview && (executePluginManagement || executePluginCleanup)) {
    const combined = [
      executePluginManagement ? '--execute-plugin-management' : null,
      executePluginCleanup ? '--execute-plugin-cleanup' : null,
    ].filter(Boolean);
    throw new Error(`--attest-codex-hook-review cannot be combined with ${combined.join(' or ')}: the attestation snapshots hook/plugin state at probe time, which the execution then mutates — attest in a separate run after the plugin change settles.`);
  }
  const effectivePluginManagementHost = pluginManagementHost ?? 'all';
  const effectivePluginManagementTimeoutMs = pluginManagementTimeoutMs ?? DEFAULT_PLUGIN_MANAGEMENT_TIMEOUT_MS;
  if (!PLUGIN_MANAGEMENT_HOSTS.has(effectivePluginManagementHost)) throw new Error('--plugin-management-host must be all, claude, or codex');
  const resolvedRepoRoot = resolve(repoRoot);
  const resolvedHomeDir = resolve(homeDir);
  const startedAt = now.toISOString();
  const settingsExecutionRequested = executePluginManagement || executePluginCleanup || attestCodexHookReview;
  const settingsRunId = runId ? validateSettingsRunId(runId) : settingsExecutionRequested ? makeSettingsRunId(now) : null;
  const desiredConfig = normalizeDesiredConfig(desired);
  // The same two gates parseArgs applies, re-asked here: `runSettings` is a
  // PUBLIC programmatic surface (bootstrap and the tests call it directly), so a
  // caller that never went through parseArgs must not be able to remove an
  // unknown key or write and remove the same key in one call.
  const unsetKeys = [];
  for (const raw of Array.isArray(unset) ? unset : []) {
    const key = normalizeConfigKey(String(raw).trim());
    if (!key) continue;
    if (!CONFIG_KEYS.includes(key)) throw new Error(unknownUnsetKeyMessage('unset', key));
    if (!unsetKeys.includes(key)) unsetKeys.push(key);
  }
  const contradictoryKeys = unsetKeys.filter((key) => Object.hasOwn(desiredConfig, key));
  if (contradictoryKeys.length > 0) {
    throw new Error(`unset and a desired value both name ${contradictoryKeys.join(', ')}; a key is either written or removed, never both in one invocation`);
  }
  const commandRunner = runner ?? runCommand;

  // Subprocesses (doctor's host-CLI probes, plugin management, cleanup) receive
  // `env` as given. The egress-credential scrub left with egress (ADR-0064
  // Decision 1); Decision 9 states the window that leaves until the owner's
  // cleanup removes the credential from the shell.

  // Evidence-collection axis (settings-report-contract.md §2): probe-free
  // runs resolve model/effort + companion directions from the filesystem-only
  // peer execution context at the SAME pre-apply position runDoctor occupies,
  // so freshly-applied config values can never masquerade as "current".
  let doctor = null;
  let peerModelEffort = null;
  if (skipHostCliProbes) {
    const peerContext = await resolvePeerExecutionContext({
      repoRoot: resolvedRepoRoot,
      homeDir: resolvedHomeDir,
      codexHome: resolveCodexHome(env, resolvedHomeDir),
    });
    peerModelEffort = peerContext.model_effort;
  } else {
    doctor = await runDoctor({
      repoRoot: resolvedRepoRoot,
      homeDir: resolvedHomeDir,
      env,
      now,
      runner: commandRunner,
      format: 'json',
      host,
    });
  }

  const configPlans = await buildConfigPlans({
    repoRoot: resolvedRepoRoot,
    homeDir: resolvedHomeDir,
    target,
    desiredConfig,
    unsetKeys,
  });

  if (apply) {
    await applyConfigPlans(configPlans);
  }

  let pluginPlans = null;
  let pluginManagement = null;
  let cliPlans = null;
  let pluginCleanup = null;
  let hookSettings = null;
  let codexHookReview = null;
  // Write-ahead execution state, threaded from the H2 loop to the terminal
  // finalize below (machine-bootstrap-contract.md §1.5/§1.6).
  let planHashRefused = false;
  let writeAhead = null;
  let settingsExecutionCommand = null;
  let mutationPlanHash = null;
  let mutationActions = [];
  if (!skipHostCliProbes) {
    pluginPlans = buildPluginPlans(doctor.plugins, {
      codexPerPluginVerbList: codexPerPluginVerbs(doctor.clis?.codex?.feature_surface ?? {}),
      marketplaceRegistration: doctor.marketplace_registration ?? null,
    });
    // PURE plan halves (§1.3) — build candidates with NO subprocess. Execution is
    // the separate write-ahead block below so the durable record precedes any
    // machine mutation (§1.5).
    // C180: how each host CLI starts (the resolved executable and argument
    // prefix), resolved once here, a filesystem read, and handed to the pure
    // planners as data. The plan hash covers it, and execution spawns exactly
    // the launch the plan recorded, never a second resolution.
    const hostLaunches = resolveHostLaunches({ env });
    pluginManagement = buildPluginManagementPlan({
      plugins: pluginPlans,
      clis: doctor.clis,
      execute: executePluginManagement,
      hostFilter: effectivePluginManagementHost,
      timeoutMs: effectivePluginManagementTimeoutMs,
      launches: hostLaunches,
    });
    cliPlans = buildCliPlans(doctor.clis);
    pluginCleanup = buildPluginCleanupPlans({
      hostParityIssues: doctor.host_parity?.issues ?? [],
      clis: doctor.clis,
      execute: executePluginCleanup,
      timeoutMs: effectivePluginManagementTimeoutMs,
      launches: hostLaunches,
    });

    // §1.6 plan hash over the mode-invariant executable-action set — exposed on
    // both plan objects (and thus the report) so bootstrap can present it and the
    // executor can revalidate against it.
    mutationActions = collectMutationActions({ pluginManagement, pluginCleanup });
    mutationPlanHash = computeMutationPlanHash(mutationActions);
    pluginManagement.plan_hash = mutationPlanHash;
    pluginCleanup.plan_hash = mutationPlanHash;

    if ((executePluginManagement || executePluginCleanup) && expectedPlanHash && expectedPlanHash !== mutationPlanHash) {
      // §1.6 drift refusal: the operator's hash no longer matches the freshly
      // recomputed plan — REFUSE and re-present rather than run a plan they never
      // saw. No execution, no write-ahead; finalize records status `refused`.
      planHashRefused = true;
      pluginManagement.plan_hash_status = 'mismatch';
      pluginManagement.plan_hash_expected = expectedPlanHash;
      pluginCleanup.plan_hash_status = 'mismatch';
      pluginCleanup.plan_hash_expected = expectedPlanHash;
    } else if (executePluginManagement || executePluginCleanup) {
      // Write-ahead H2 execution (§1.5): persist `planned` + hash BEFORE any
      // action, journal after EACH action, finalize terminal below.
      if (expectedPlanHash) {
        pluginManagement.plan_hash_status = 'validated';
        pluginCleanup.plan_hash_status = 'validated';
      }
      settingsExecutionCommand = buildSettingsExecutionCommand({
        executePluginManagement,
        executePluginCleanup,
        attestCodexHookReview,
        apply,
        pluginManagement,
        configTargets: configPlans.targets,
      });
      writeAhead = await beginWriteAheadSettingsExecution({
        repoRoot: resolvedRepoRoot,
        runId: settingsRunId,
        planHash: mutationPlanHash,
        plannedActions: mutationActions,
        command: settingsExecutionCommand,
        pluginManagement,
        pluginCleanup,
        createdAt: startedAt,
        now,
      });
      if (executePluginManagement) {
        await executePluginManagementPlans({
          plan: pluginManagement,
          runner: commandRunner,
          cwd: resolvedRepoRoot,
          env,
          timeoutMs: effectivePluginManagementTimeoutMs,
          onAction: writeAhead.appendJournal,
          stillRunningCommands,
        });
      }
      if (executePluginCleanup) {
        await executePluginCleanupPlans({
          plan: pluginCleanup,
          runner: commandRunner,
          cwd: resolvedRepoRoot,
          env,
          timeoutMs: effectivePluginManagementTimeoutMs,
          onAction: writeAhead.appendJournal,
          stillRunningCommands,
        });
      }
    }
    applyPluginManagementResults(pluginPlans, pluginManagement);
  }

  const companionSettings = buildCompanionSettingPlans({
    currentDirections: skipHostCliProbes ? peerModelEffort.directions : doctor.model_effort.directions,
    desiredConfig,
    configTargets: configPlans.targets,
    apply,
  });
  const sessionSettings = buildSessionSettingPlans({
    desiredConfig,
    configTargets: configPlans.targets,
    apply,
    // Observed-current entry-brief resolution (codex review MAJOR): the
    // file-layer projection cannot see the env channel, so the same loader
    // the executor gates on supplies the observed effective values —
    // settings and the runtime gate can never disagree (filesystem+env
    // reads only, valid in both report scopes).
    entryBriefObserved: loadEntryBriefConfig({ repoRoot: resolvedRepoRoot, homeDir: resolvedHomeDir, env }),
    env,
  });
  // ADR-0044 S4 — the readiness diagnosis runs in BOTH report scopes: it is
  // filesystem+env reads only (settings-report-contract.md §3), and it is
  // OBSERVED-CURRENT — it rereads the on-disk config, never the projected
  // desired-config plan, so a dry-run planning `stop-hook` renders projected
  // "on" beside a readiness that still says `off` (by design). Host-CLI
  // enablement evidence exists only in full mode (doctor's Claude plugin
  // list, mapped through the shared status→enablement adapter); local_plan
  // passes null and the assessment reports the enablement honestly as
  // `unverified`, never guessed.
  const sessionReadiness = await assessSessionCaptureReadiness({
    repoRoot: resolvedRepoRoot,
    homeDir: resolvedHomeDir,
    env,
    runtimeVersion: RUNTIME_VERSION,
    attentionEnablement: skipHostCliProbes
      ? null
      : claudePluginListEnablement(doctor.plugins?.attention?.installed?.claude_plugin_list ?? null),
  });
  // ADR-0074 Decision 1 — the interactive_continue view, read-only and
  // observed-current: the same loader the grant resolver gates on, so the view
  // and the gate never disagree. Filesystem+env reads only (no git, no host
  // CLI), so it is evaluated in both report scopes.
  const interactiveContinue = buildInteractiveContinueView({ repoRoot: resolvedRepoRoot, homeDir: resolvedHomeDir, env });
  // ADR-0045 S8 — the entry-side mirror (contract §18), same discipline:
  // observed-current, both report scopes, filesystem+env reads only (the
  // entry-executor existence probe is a cache stat, not a host-CLI spawn).
  const entryReadiness = await assessEntryBriefReadiness({
    repoRoot: resolvedRepoRoot,
    homeDir: resolvedHomeDir,
    env,
    runtimeVersion: RUNTIME_VERSION,
    attentionEnablement: skipHostCliProbes
      ? null
      : claudePluginListEnablement(doctor.plugins?.attention?.installed?.claude_plugin_list ?? null),
  });
  if (!skipHostCliProbes) {
    hookSettings = buildHookSettingsPlan({
      codexPluginHooks: doctor.codex_plugin_hooks,
      plugins: pluginPlans,
    });
    codexHookReview = buildCodexHookReviewAttestation({
      codexPluginHooks: doctor.codex_plugin_hooks,
      hookSettings,
      plugins: pluginPlans,
      requested: attestCodexHookReview,
      attestedAt: startedAt,
      // The RAW Codex CLI version text — parsed strictly inside the builder so an
      // unparseable/unavailable version binds nothing (not a guess). Same authority
      // doctor's currency mirror reads (doctor.clis.codex.version.text).
      codexCliText: doctor.clis?.codex?.version?.text ?? null,
    });
    pluginManagement.manual_followups = mergeManualFollowups(
      pluginManagement.manual_followups,
      buildPluginCleanupManualFollowups(pluginCleanup.plans),
      buildCodexHookReviewManualFollowups(doctor.codex_plugin_hooks, hookSettings, codexHookReview),
    );
    // R2: once every plan, recommendation and follow-up exists, hold each
    // command they offer on a host whose command of this run is still running,
    // across both executors and requested or not (holdCommandsOnBusyHosts).
    holdCommandsOnBusyHosts({
      busyHosts: busyHostsOf(stillRunningCommands),
      plans: [...pluginManagement.plans, ...pluginCleanup.plans],
      recommendations: Object.values(pluginPlans).flatMap((plugin) => plugin.recommendations),
      followups: pluginManagement.manual_followups,
    });
  }

  // ADR-0048 §2 — classify what is installed at the receiver paths and, when it
  // is out of date, offer the re-install as a PLAN. Read-only: nothing here
  // writes into the install directory.
  const receiverInventory = inspectInstalledReceivers({
    installDir: join(resolvedHomeDir, '.agentic-plugins', 'bin'),
  });
  const receiverReinstallStep = buildReceiverReinstallStep(receiverInventory, { host });

  const report = {
    schema_version: SETTINGS_SCHEMA_VERSION,
    runtime_version: RUNTIME_VERSION,
    generated_at: startedAt,
    repo_root: resolvedRepoRoot,
    host,
    output_format: format,
    dry_run: !(apply || executePluginManagement || executePluginCleanup || attestCodexHookReview),
    // Evidence-collection discriminator (settings-report-contract.md §3) —
    // present in BOTH modes so a narrowed report is never distinguishable
    // only by what it lacks.
    report_scope: skipHostCliProbes ? 'local_plan' : 'full',
    host_cli_probes: skipHostCliProbes
      ? { status: 'skipped', flag: '--skip-host-cli-probes' }
      : { status: 'run', flag: null },
    section_presence: buildSectionPresence({ skipHostCliProbes }),
    receivers: receiverInventory,
    receiver_reinstall: receiverReinstallStep,
    apply,
    config_apply: apply,
    execute_plugin_management: executePluginManagement,
    execute_plugin_cleanup: executePluginCleanup,
    attest_codex_hook_review: attestCodexHookReview,
    mutation_boundary: {
      writes_allowed: mutationBoundaryWritesAllowed({ apply, executePluginManagement, executePluginCleanup, attestCodexHookReview }),
      // The LOGICAL path plus, when they differ, the path the write actually
      // resolved to. A symlinked config is followed by design (dotfiles), so the
      // boundary has to name where the bytes went, not only where the operator
      // pointed (cross-host review, MAJOR: a user-config symlink wrote into an
      // external file the boundary never mentioned).
      allowed_paths: [
        ...new Set(configPlans.targets
          .filter((plan) => plan.selected)
          .flatMap((plan) => (plan.resolved_path ? [plan.path, plan.resolved_path] : [plan.path]))),
      ],
      allowed_plugin_management_actions: executePluginManagement
        ? Array.from(EXECUTABLE_PLUGIN_ACTIONS).sort()
        : [],
      allowed_plugin_cleanup_actions: executePluginCleanup
        ? Array.from(EXECUTABLE_PLUGIN_CLEANUP_ACTIONS).sort()
        : [],
      plugin_management_host_filter: effectivePluginManagementHost,
      forbidden: [
        'host-native Claude Code config',
        'host-native Codex CLI config',
        'authentication state or secrets',
        'sandbox or permission relaxation',
        ...(attestCodexHookReview ? ['Codex hook trust state mutation'] : []),
        ...(executePluginManagement ? [] : ['plugin install/update execution']),
        ...(executePluginCleanup
          ? ['general plugin uninstall execution outside retired/unknown agentic-plugins cleanup']
          : ['plugin uninstall execution']),
      ],
    },
    clis: cliPlans,
    plugins: pluginPlans,
    plugin_cleanup: pluginCleanup,
    plugin_command_surface: skipHostCliProbes ? null : doctor.plugin_command_surface,
    plugin_management: pluginManagement,
    hook_settings: hookSettings,
    codex_hook_review: codexHookReview,
    config: {
      resolution_order: skipHostCliProbes ? peerModelEffort.resolution_order : doctor.model_effort.resolution_order,
      key_families: CONFIG_KEY_FAMILIES,
      desired: desiredConfig,
      targets: configPlans.targets,
    },
    companion_settings: companionSettings,
    session_settings: sessionSettings,
    session_readiness: sessionReadiness,
    entry_readiness: entryReadiness,
    interactive_continue: interactiveContinue,
    artifacts: buildSettingsArtifactReport({
      repoRoot: resolvedRepoRoot,
      runId: settingsRunId,
      written: false,
      executePluginManagement,
      executePluginCleanup,
      attestCodexHookReview,
    }),
    // In local_plan mode this rebuilds from evaluated inputs only (config
    // hints + companion/session warnings) — the probe-derived inputs are
    // empty, and section_presence marks the section 'local_only'.
    recommendations: buildTopLevelRecommendations({
      clis: cliPlans ?? {},
      plugins: pluginPlans ?? {},
      pluginCleanup,
      desiredConfig,
      companionSettings,
      sessionSettings,
      sessionReadiness,
      entryReadiness,
      hookSettings,
    }),
    limits: [
      'Plugin install/update execution is dry-run unless --execute-plugin-management is supplied.',
      'Plugin management execution runs only allowlisted host-native plugin commands without shell interpolation.',
      'Plugin management output omits raw stdout/stderr and records only status, exit code, byte counts, timing, and sanitized error metadata.',
      'Retired/unknown plugin cleanup execution is dry-run unless --execute-plugin-cleanup is supplied.',
      'Plugin cleanup execution is limited to doctor-detected retired/unknown agentic-plugins Claude plugin uninstall commands.',
      'runtime:settings does not write Codex host config; the former --apply-codex-plugin-hooks [features].plugin_hooks write was removed per ADR-0035 §6. Plugin hooks load via generic [features].hooks (default on) plus /hooks review/trust on current Codex; legacy Codex < ~0.134 requires a manual [features].plugin_hooks edit.',
      'Codex hook review/trust attestation records an operator claim only; runtime cannot mutate or independently prove active-session /hooks trust state.',
      'Claude host-native config, auth, secrets, and sandbox/permission settings are not written.',
      'Companion invocation still uses companions/contract.md --model and --effort.',
      'Dynamic peer consensus, context hygiene mutation, completion footer mutation, deep peer smoke, and host-native config apply modes are deferred.',
    ],
  };
  report.overall = summarizeSettings(report);
  if (settingsExecutionRequested) {
    // Terminal finalize (§1.5): rewrites the write-ahead record — or, for an
    // attestation-only or plan-hash-refused run that never entered the loop,
    // writes the sole terminal record. Attestation-only runs never allocated a
    // command, so build it lazily here from the same inputs.
    const command = settingsExecutionCommand ?? buildSettingsExecutionCommand({
      executePluginManagement,
      executePluginCleanup,
      attestCodexHookReview,
      apply,
      pluginManagement,
      configTargets: configPlans.targets,
    });
    report.artifacts = await finalizeSettingsExecutionArtifact({
      repoRoot: resolvedRepoRoot,
      runId: settingsRunId,
      report,
      now,
      command,
      planHash: mutationPlanHash,
      plannedActions: mutationActions,
      journal: writeAhead?.journal ?? [],
      refused: planHashRefused,
    });
  }
  return report;
}

function normalizeDesiredConfig(desired) {
  const result = {};
  for (const key of CONFIG_KEYS) {
    const value = desired[key];
    if (value === null || value === undefined || value === '') continue;
    result[key] = normalizeConfigValue(value, key);
    validateConfigValue(key, result[key]);
  }
  return result;
}

function normalizeConfigValue(value, key) {
  const text = String(value).trim();
  if (!text) throw new Error(`${key} cannot be empty`);
  if (/[\r\n\u0000]/.test(text)) throw new Error(`${key} must be a single-line value`);
  return text;
}

function mutationBoundaryWritesAllowed({ apply, executePluginManagement, executePluginCleanup, attestCodexHookReview }) {
  const allowed = [];
  if (apply) allowed.push('agentic-plugins-owned config files');
  if (executePluginManagement) allowed.push('allowlisted host-native plugin install/update commands');
  if (executePluginCleanup) allowed.push('allowlisted retired/unknown agentic-plugins plugin cleanup commands');
  if (attestCodexHookReview) allowed.push('runtime settings execution artifact with Codex hook review attestation');
  return allowed.length > 0 ? allowed.join('; ') : 'none; dry-run only';
}

// settings-report-contract.md §3 — one authoritative map over every
// top-level report section (19 entries). Enum: evaluated | not_evaluated |
// local_only (`not_requested` left at 1.27 with the opt-in plan sections that
// carried it). An empty container or zero counter must never stand in for
// "not evaluated"; this map carries the semantics.
function buildSectionPresence({ skipHostCliProbes }) {
  const probeState = skipHostCliProbes ? 'not_evaluated' : 'evaluated';
  return {
    clis: probeState,
    plugins: probeState,
    plugin_command_surface: probeState,
    plugin_management: probeState,
    plugin_cleanup: probeState,
    hook_settings: probeState,
    codex_hook_review: probeState,
    config: 'evaluated',
    companion_settings: 'evaluated',
    session_settings: 'evaluated',
    session_readiness: 'evaluated',
    entry_readiness: 'evaluated',
    interactive_continue: 'evaluated',
    // Installed-receiver classification is a local filesystem read, so it is
    // evaluated even when host CLI probes are skipped.
    receivers: 'evaluated',
    receiver_reinstall: 'evaluated',
    mutation_boundary: 'evaluated',
    artifacts: 'evaluated',
    limits: 'evaluated',
    overall: 'evaluated',
    recommendations: skipHostCliProbes ? 'local_only' : 'evaluated',
  };
}

async function buildConfigPlans({ repoRoot, homeDir, target, desiredConfig, unsetKeys = [] }) {
  const selectedTargets = target === 'both' ? new Set(['repo', 'user']) : new Set([target]);
  // ADR-0045 §7 repo-write prevention: the user-scope-only keys are stripped
  // from the REPO target's desired set before planning, so neither the
  // default --target both nor an explicit --target repo can ever stage them
  // repo-side — the refusal is structural (the key never enters the repo
  // plan/upsert path), not a post-hoc warning. It lands in the same change
  // that registers the keys, because registration alone would auto-generate
  // the CLI flags into a both-scope writer.
  const repoDesired = Object.fromEntries(
    Object.entries(desiredConfig).filter(([key]) => !USER_SCOPE_ONLY_CONFIG_KEYS.includes(key)),
  );
  const refusedUserScopeOnly = Object.keys(desiredConfig)
    .filter((key) => USER_SCOPE_ONLY_CONFIG_KEYS.includes(key))
    .sort();
  const repoConfigPath = join(repoRoot, '.agentic-plugins', 'config.toml');
  const userConfigPath = join(homeDir, '.agentic-plugins', 'config.toml');
  // Path-alias defense (codex review MAJOR, reproduced with
  // repoRoot === homeDir): when the two targets resolve to ONE file, the
  // "user" plan would write the very repo file the repo plan just refused —
  // so the alias strips the user target too. realpath collapses symlink
  // aliases; a not-yet-existing file falls back to resolved-path identity.
  const aliased = await sameCanonicalPath(repoConfigPath, userConfigPath);
  const repoPlan = await buildOneConfigPlan({
    kind: 'repo',
    path: repoConfigPath,
    selected: selectedTargets.has('repo'),
    desiredConfig: repoDesired,
    // REMOVAL is deliberately NOT filtered by USER_SCOPE_ONLY_CONFIG_KEYS, and
    // the asymmetry is the point rather than an oversight. ADR-0045 §7's rule is
    // that a tracked repo value must never ACTIVATE a session-shaping key;
    // deleting one can only ever deactivate. Refusing to remove a repo-side
    // `entry_brief` would leave the exact byte the ADR exists to prevent sitting
    // in the file with no tool able to take it out.
    unsetKeys,
  });
  repoPlan.refused_user_scope_only = refusedUserScopeOnly;
  if (refusedUserScopeOnly.length > 0) {
    repoPlan.message = `${repoPlan.message} User-scope-only key(s) ${refusedUserScopeOnly.join(', ')} are excluded from the repo target (ADR-0045 §7: a tracked repo value cannot activate a session-shaping key).`;
  }
  const userPlan = await buildOneConfigPlan({
    kind: 'user',
    path: userConfigPath,
    selected: selectedTargets.has('user'),
    desiredConfig: aliased ? repoDesired : desiredConfig,
    unsetKeys,
  });
  userPlan.refused_user_scope_only = aliased ? refusedUserScopeOnly : [];
  if (aliased && refusedUserScopeOnly.length > 0) {
    userPlan.message = `${userPlan.message} User-scope-only key(s) ${refusedUserScopeOnly.join(', ')} are excluded: the user config path aliases the repo config file, so writing them here would write the repo file (ADR-0045 §7).`;
  }
  return { targets: [repoPlan, userPlan] };
}

async function sameCanonicalPath(aPath, bPath) {
  const canonical = async (candidate) => {
    try {
      return await realpath(candidate);
    } catch {
      return resolve(candidate);
    }
  };
  return (await canonical(aPath)) === (await canonical(bPath));
}

// Only a genuinely absent config layer is plannable-from-empty; any other read
// failure (EACCES, EISDIR, EIO) is present-but-unreadable and must fail closed
// — the shared lib/runtime-config.mjs loader rule, applied to the plan/apply
// path too (S2 plan-verify finding: unreadable-as-missing let --apply rebuild
// an unreadable config file from an empty base, destroying its contents).
function isAbsentReadFailure(readResult) {
  return !readResult.ok && ['ENOENT', 'ENOTDIR'].includes(readResult.reason);
}

async function buildOneConfigPlan({ kind, path, selected, desiredConfig, unsetKeys = [] }) {
  const currentText = await readTextIfExists(path);
  const unreadable = !currentText.ok && !isAbsentReadFailure(currentText);
  const current = currentText.ok ? parseRuntimeConfigToml(currentText.text) : {};
  const actions = [];
  for (const [key, after] of Object.entries(desiredConfig)) {
    const before = Object.hasOwn(current, key) ? current[key] : null;
    actions.push({
      op: before === after ? 'keep' : before === null ? 'add' : 'update',
      key,
      before,
      after,
    });
  }
  // §Config removal — the fourth op. An `after` of `null` is the REMOVED state
  // and is distinguishable from an absent key (`op: 'keep'`, `before: null`),
  // which is what lets a plan say "already absent" instead of staging a write
  // that would change nothing.
  for (const key of unsetKeys) {
    const before = Object.hasOwn(current, key) ? current[key] : null;
    actions.push({ op: before === null ? 'keep' : 'remove', key, before, after: null });
  }
  const projectedAfterUnset = { ...current, ...desiredConfig };
  for (const key of unsetKeys) delete projectedAfterUnset[key];
  return {
    kind,
    path,
    status: currentText.ok ? 'available' : unreadable ? 'unreadable' : 'missing',
    read_error: unreadable ? `${path}: ${currentText.reason}` : null,
    selected,
    current_config: sortConfig(current),
    projected_config: sortConfig(selected && !unreadable ? projectedAfterUnset : current),
    current_keys: Object.keys(current).sort(),
    planned_writes: unreadable ? [] : actions.filter((action) => action.op !== 'keep'),
    unchanged: unreadable ? [] : actions.filter((action) => action.op === 'keep'),
    applied: false,
    message: unreadable
      ? `Config layer unreadable (${currentText.reason}) — planning and apply are refused for this target (fail-closed; the file is preserved byte-for-byte).`
      : Object.keys(desiredConfig).length === 0 && unsetKeys.length === 0
        ? 'No config values requested; pass --model/--effort, direction-specific flags, --session-capture, or --unset <key> to plan config writes.'
        : selected
          ? (actions.length > 0 && actions.every((action) => action.op === 'keep')
            // Distinguishes "nothing to do because it already matches" from
            // "staged a write". For `--unset` that is the difference between an
            // already-absent key and one about to be removed.
            ? 'Nothing to write: every requested key already holds the requested state (an --unset key is already absent).'
            : 'Selected for apply when --apply is present.')
          : 'Not selected by --target.',
  };
}

async function applyConfigPlans(configPlans) {
  for (const plan of configPlans.targets) {
    if (!plan.selected || plan.planned_writes.length === 0) continue;
    const currentText = await readTextIfExists(plan.path);
    if (!currentText.ok && !isAbsentReadFailure(currentText)) {
      // The layer became unreadable between plan and apply — never rebuild an
      // unreadable file from an empty base.
      plan.status = 'unreadable';
      plan.read_error = `${plan.path}: ${currentText.reason}`;
      plan.message = `Apply refused: config layer unreadable (${currentText.reason}) — fail-closed; the file is preserved byte-for-byte.`;
      continue;
    }
    const desired = Object.fromEntries(plan.planned_writes.filter((action) => action.op !== 'remove').map((action) => [action.key, action.after]));
    const removals = plan.planned_writes.filter((action) => action.op === 'remove').map((action) => action.key);
    // REMOVE BEFORE UPSERT. The two never touch the same key (parseArgs refuses
    // a contradiction), so the order cannot change the result — it is fixed
    // anyway so that a reader does not have to prove that for themselves.
    const removed = removeRuntimeConfigKeys(currentText.ok ? currentText.text : '', removals);
    const nextText = upsertRuntimeConfigToml(removed.text, desired);
    await mkdir(dirname(plan.path), { recursive: true });
    // ATOMIC, and THROUGH the symlink deliberately.
    //
    // Two separate repairs, both reported by the cross-host review:
    //
    //   * DURABILITY. The previous in-place `writeFile` was a read-modify-write
    //     with a truncating open in the middle, so a crash or a full disk left
    //     the operator's config truncated — and this path now DELETES lines, so
    //     the half-written state is strictly worse than it was. Write a sibling
    //     temp file and `rename` it over the target: rename is atomic within a
    //     filesystem, so a reader sees either the old file or the new one.
    //   * DISCLOSURE. A symlinked config is a legitimate dotfiles layout and is
    //     deliberately still followed — but the write then lands somewhere the
    //     report never named, while `mutation_boundary.allowed_paths` claimed
    //     only the logical path. The resolved target is now recorded on the plan
    //     and folded into the boundary, so "what this command wrote" is a fact
    //     the report states rather than one the operator has to infer.
    //
    // The temp file is created beside the RESOLVED target, because a rename
    // across filesystems fails — and a symlink is exactly how the two end up on
    // different ones.
    const resolvedPath = await realpath(plan.path).catch(() => resolve(plan.path));
    if (resolvedPath !== resolve(plan.path)) plan.resolved_path = resolvedPath;
    const tempPath = `${resolvedPath}.agentic-tmp-${process.pid}`;
    try {
      await writeFile(tempPath, nextText, { encoding: 'utf8', mode: 0o600 });
      await rename(tempPath, resolvedPath);
    } catch (err) {
      await rm(tempPath, { force: true }).catch(() => {});
      plan.status = 'unreadable';
      plan.read_error = `${resolvedPath}: ${err?.code ?? err?.message ?? 'write failed'}`;
      plan.message = `Apply refused: the config layer could not be written atomically (${err?.code ?? 'write failed'}) — fail-closed; the file is preserved byte-for-byte.`;
      continue;
    }
    plan.applied = true;
    plan.status = 'available';
    if (removals.length > 0) plan.removed_lines = removed.removed;
  }
}

export function upsertRuntimeConfigToml(text, desired) {
  const normalizedDesired = normalizeDesiredConfig(desired);
  const desiredMap = new Map(Object.entries(normalizedDesired));
  const replaced = new Set();
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 0 && lines.at(-1) === '') lines.pop();
  const output = [];
  // The flat-key contract (scanRuntimeConfigLines): the reader stops at the
  // first `[table]` header, so the writer rewrites only top-level assignments
  // and adds a new key before that header, never inside a table, where the
  // reader would not see it and the table's owner would find a stray key.
  let firstTable = -1;

  for (const line of lines) {
    if (firstTable < 0 && line.replace(/#.*/, '').trim().startsWith('[')) firstTable = output.length;
    if (firstTable >= 0) {
      output.push(line);
      continue;
    }
    const match = line.match(/^(\s*)([A-Za-z0-9_.-]+)(\s*=\s*)("?)(.*?)(\4)(\s*(?:#.*)?)$/);
    if (!match) {
      output.push(line);
      continue;
    }
    const normalizedKey = normalizeConfigKey(match[2]);
    if (!desiredMap.has(normalizedKey)) {
      output.push(line);
      continue;
    }
    // Rewrite EVERY line of a desired key, not just the first: the read
    // parser (parseRuntimeConfigToml) is last-value-wins, so leaving a later
    // duplicate stale would make apply report an update the consuming executor
    // never sees (Codex review).
    output.push(`${match[1]}${match[2]}${match[3]}${tomlString(desiredMap.get(normalizedKey))}${match[7]}`);
    replaced.add(normalizedKey);
  }

  const remaining = [...desiredMap].filter(([key]) => !replaced.has(key));
  if (remaining.length > 0) {
    const head = firstTable >= 0 ? output.slice(0, firstTable) : output;
    const tail = firstTable >= 0 ? output.slice(firstTable) : [];
    if (head.length > 0 && head.at(-1) !== '') head.push('');
    head.push('# agentic-plugins runtime defaults');
    for (const [key, value] of remaining) {
      head.push(`${key} = ${tomlString(value)}`);
    }
    if (tail.length > 0) head.push('');
    return `${[...head, ...tail].join('\n')}\n`;
  }
  return `${output.join('\n')}\n`;
}

/**
 * Delete every line the READER would take as one of `keys`, and report how many
 * lines went.
 *
 * It rides `scanRuntimeConfigLines` — the same scan `parseRuntimeConfigToml`
 * reduces — rather than a line regex of its own. That is the whole correctness
 * argument, and it is asymmetric: a reader that misses a line mis-reports, while
 * a writer that matches a line the reader ignores DESTROYS data the runtime
 * never owned. Three shapes were reproduced against the private regex this
 * replaces, all of them data loss (the reproductions used the since-retired
 * `notify_kinds`; any known key behaves the same):
 *
 *   * a known key's line inside an unrelated `[foo]` table — the reader stops
 *     at the first table header by contract (§FLAT-KEY), so that line belongs to
 *     whoever wrote it and is not a runtime key at all;
 *   * CRLF endings and a missing final newline, both rewritten on every apply
 *     because the old implementation re-synthesized every terminator;
 *   * lines the reader skips for any other reason (an unparseable assignment,
 *     a quoted key like `"session_capture" = "x"` that the key regex does not
 *     accept) were matched by the looser writer pattern.
 *
 * EVERY matching line, not the first: `parseRuntimeConfigToml` is last-value-wins,
 * so a surviving duplicate would resurrect the key the operator just removed —
 * the same reasoning `upsertRuntimeConfigToml` gives, in the direction that
 * actually loses data if it is wrong.
 *
 * Note `session.capture` and `session-capture` ARE removed: `normalizeConfigKey`
 * maps `.` and `-` to `_`, so the reader genuinely takes them as `session_capture`. That
 * is not conflation by this writer — it is the writer agreeing with the reader,
 * which is the invariant.
 *
 * The `removed` count is returned rather than inferred by the caller because
 * "removed 0 lines" and "removed 3 duplicates" are different facts about the
 * file the operator just changed, and only this function can tell them apart.
 * Comments and unrelated lines are preserved byte-for-byte, including a header
 * comment that may now sit above nothing: this writer removes assignments the
 * operator named, never prose it did not author.
 */
export function removeRuntimeConfigKeys(text, keys) {
  const wanted = new Set((keys ?? []).map((key) => normalizeConfigKey(key)));
  if (wanted.size === 0) return { text: String(text ?? ''), removed: 0 };
  let removed = 0;
  const kept = [];
  for (const row of scanRuntimeConfigLines(text)) {
    if (row.key !== null && wanted.has(row.key)) {
      removed += 1;
      continue;
    }
    kept.push(`${row.body}${row.eol}`);
  }
  return { text: kept.join(''), removed };
}

function tomlString(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function sortConfig(config) {
  return Object.fromEntries(Object.entries(config).sort(([a], [b]) => a.localeCompare(b)));
}

function buildCliPlans(clis) {
  const result = {};
  for (const name of ['claude', 'codex']) {
    const cli = clis[name];
    const installPlan = buildCliInstallPlan(name, cli);
    const authPlan = buildCliAuthPlan(name, cli);
    result[name] = {
      status: cli.status,
      version: cli.version,
      auth: cli.auth,
      recommendation: installPlan.recommendation,
      install_plan: installPlan,
      auth_plan: authPlan,
    };
  }
  return result;
}

function buildCliInstallPlan(name, cli) {
  const available = cli.status === 'available';
  // C180: a CLI that could not be resolved needs its override or shim fixed,
  // not an install: the reason names the variable to set.
  const launchFailure = available ? null : cli.launch_failure?.reason ?? null;
  const advice = launchFailure ?? DEFAULT_HOST_INSTALL_COMMANDS[name];
  return {
    status: available ? 'not_needed' : 'manual_required',
    host: name,
    executable: false,
    command: null,
    recommendation: available ? null : advice,
    next_step: available
      ? 'No host CLI installation action is required.'
      : advice,
    evidence: {
      cli_status: cli.status,
      version_status: cli.version?.status ?? 'unknown',
      version_error_code: cli.version?.error_code ?? null,
    },
    limits: launchFailure
      ? [
        'runtime:settings does not change CLAUDE_BIN or CODEX_BIN.',
        'Fix the variable the next step names, then rerun runtime:doctor or runtime:settings.',
      ]
      : [
        'runtime:settings does not install Claude Code or Codex CLI.',
        'Install host CLIs with their host-native installer, then rerun runtime:doctor or runtime:settings.',
      ],
  };
}

function buildCliAuthPlan(name, cli) {
  if (cli.status !== 'available') {
    return {
      status: 'not_applicable',
      host: name,
      executable: false,
      command: null,
      next_step: 'Install the host CLI before checking authentication.',
      evidence: {
        cli_status: cli.status,
        auth_status: cli.auth?.status ?? 'unknown',
      },
      limits: ['runtime:settings does not authenticate host CLIs or mutate credentials.'],
    };
  }
  const authStatus = cli.auth?.status ?? 'unknown';
  if (authStatus === 'available') {
    return {
      status: 'not_needed',
      host: name,
      executable: false,
      command: null,
      next_step: 'No host authentication action is required.',
      evidence: {
        cli_status: cli.status,
        auth_status: authStatus,
      },
      limits: ['runtime:settings does not authenticate host CLIs or mutate credentials.'],
    };
  }
  const loginCommand = name === 'claude' ? 'claude auth login' : 'codex login';
  const statusCommand = name === 'claude' ? 'claude auth status' : 'codex login status';
  const status = authStatus === 'unauthenticated' ? 'manual_required' : 'manual_check';
  const command = status === 'manual_required' ? loginCommand : statusCommand;
  return {
    status,
    host: name,
    executable: false,
    command,
    next_step: authStatus === 'unauthenticated'
      ? `Run ${command} outside runtime:settings, then rerun runtime:doctor.`
      : authStatus === 'sandbox_limited'
        ? `Run or approve ${statusCommand} outside the current sandbox. Only run ${loginCommand} if that direct probe is also unauthenticated.`
        : `Verify host auth with ${statusCommand}, then rerun runtime:doctor.`,
    evidence: {
      cli_status: cli.status,
      auth_status: authStatus,
      logged_in: cli.auth?.logged_in ?? null,
    },
    limits: ['runtime:settings does not authenticate host CLIs or mutate credentials.'],
  };
}


// EXECUTE half — mutates pluginCleanup.plans in place, journaling each action
// through the same write-ahead sink as plugin-management (§1.5 part 4).
async function executePluginCleanupPlans({ plan: pluginCleanup, runner, cwd, env, timeoutMs, onAction, stillRunningCommands = [] }) {
  const plans = pluginCleanup.plans;
  for (const plan of plans) {
    if (plan.status !== 'planned') continue;
    if (blockBehindStillRunningCommand(plan, stillRunningCommands)) {
      if (onAction) await onAction(makeExecutionJournalEntry({ area: 'plugin-cleanup', plan }));
      continue;
    }
    const startedAt = new Date();
    const result = await runner(plan.argv.command, plan.argv.args, { cwd, env, timeoutMs, closeGraceMs: MUTATING_COMMAND_CLOSE_GRACE_MS, ...launchOption(plan) });
    trackStillRunningCommand(stillRunningCommands, plan.host, result);
    const completedAt = new Date();
    const semanticFailure = classifyPluginManagementSemanticFailure({ plan, result });
    const effectiveResult = semanticFailure
      ? {
          ...result,
          ok: false,
          error_code: semanticFailure.error_code,
          error_message: semanticFailure.error_message,
        }
      : result;
    plan.executed = true;
    plan.status = effectiveResult.ok ? 'executed' : 'failed';
    plan.result = sanitizeCommandResult({ result: effectiveResult, startedAt, completedAt });
    if (onAction) await onAction(makeExecutionJournalEntry({ area: 'plugin-cleanup', plan }));
  }
  const summary = summarizePluginCleanupPlans(plans);
  pluginCleanup.summary = summary;
  pluginCleanup.status = summarizePluginCleanupStatus(plans, summary);
}


// The write-ahead journal entry appended after each executed action
// (machine-bootstrap-contract.md §1.5 part 1): { action, host, status,
// started_at, finished_at, exit_code } plus area/id/plugin for traceability.
// Timing is read from the already-sanitized plan.result (null for a plan that
// was blocked before any subprocess ran).
function makeExecutionJournalEntry({ area, plan }) {
  return {
    area,
    id: plan.id ?? `${plan.plugin ?? ''}:${plan.host}:${plan.action}`,
    action: plan.action,
    host: plan.host,
    plugin: plan.plugin ?? null,
    status: plan.status,
    started_at: plan.result?.started_at ?? null,
    finished_at: plan.result?.completed_at ?? null,
    exit_code: plan.result?.exit_code ?? null,
  };
}










// C180: the launch a plan recorded, which its commands then start with: the
// argv the plan hash covers. A plan built without launches passes none, and
// the runner resolves the host CLI itself.
function launchOption(plan) {
  return plan?.launch ? { launch: plan.launch } : {};
}

// ADR-0035 §6 (C) — codex install policy pre-flight + post-verify helpers.
// The plugin name is the argv install target's local part (`<name>@agentic-plugins`).
function codexInstallTargetName(plan) {
  const args = plan?.argv?.args ?? [];
  const target = args[args.length - 1] ?? '';
  return String(target).split('@')[0];
}

// Parse `codex plugin list [--available] --json` stdout and return the
// agentic-plugins entry for `name` from `installed` or `available`, or null.
function parseCodexPluginListEntry(stdout, name) {
  let parsed;
  try {
    parsed = JSON.parse(stdout ?? '');
  } catch {
    return { parseError: true, entry: null };
  }
  const rows = [];
  if (Array.isArray(parsed?.installed)) rows.push(...parsed.installed);
  if (Array.isArray(parsed?.available)) rows.push(...parsed.available);
  const entry = rows.find((e) => e && e.name === name && e.marketplaceName === 'agentic-plugins') ?? null;
  return { parseError: false, entry };
}

// Pre-flight: install only when the plugin is marketplace-available with
// installPolicy=AVAILABLE and an authPolicy that neither requires auth at install
// (ON_INSTALL) nor is unknown (null). Read-only `codex plugin list --available --json`.
async function codexInstallPreflight({ plan, runner, cwd, env, timeoutMs }) {
  const name = codexInstallTargetName(plan);
  const probe = await runner('codex', ['plugin', 'list', '--available', '--json'], { cwd, env, timeoutMs, ...launchOption(plan) });
  const base = { probed: true, found: false, install_policy: null, auth_policy: null };
  if (!probe.ok) return { ok: false, reason: 'preflight-list-unavailable', evidence: base };
  const { parseError, entry } = parseCodexPluginListEntry(probe.stdout, name);
  if (parseError) return { ok: false, reason: 'preflight-list-unparseable', evidence: base };
  if (!entry) return { ok: false, reason: 'plugin-not-available-in-marketplace', evidence: base };
  const installPolicy = typeof entry.installPolicy === 'string' ? entry.installPolicy : null;
  const authPolicy = typeof entry.authPolicy === 'string' ? entry.authPolicy : null;
  const evidence = { probed: true, found: true, install_policy: installPolicy, auth_policy: authPolicy };
  if (installPolicy !== 'AVAILABLE') return { ok: false, reason: 'install-policy-not-available', evidence };
  if (authPolicy === null) return { ok: false, reason: 'auth-policy-unknown', evidence };
  if (authPolicy === 'ON_INSTALL') return { ok: false, reason: 'auth-required-on-install', evidence };
  return { ok: true, reason: null, evidence };
}

// Post-verify: confirm the plugin now appears installed via the read-only list.
async function codexInstallPostverify({ plan, runner, cwd, env, timeoutMs }) {
  const name = codexInstallTargetName(plan);
  const probe = await runner('codex', ['plugin', 'list', '--json'], { cwd, env, timeoutMs, ...launchOption(plan) });
  if (!probe.ok) return { installed: false, evidence: { probed: true, installed: null, version: null, enabled: null } };
  const { entry } = parseCodexPluginListEntry(probe.stdout, name);
  const installed = entry?.installed === true;
  return { installed, evidence: { probed: true, installed, version: entry?.version ?? null, enabled: entry?.enabled ?? null } };
}


// EXECUTE half — mutates pluginManagement.plans in place. `onAction` is the
// write-ahead journal sink (machine-bootstrap-contract.md §1.5): it is awaited
// after EACH action so the durable record advances with the machine mutation,
// never lagging it. Recomputes the post-execution summary + manual_followups.
async function executePluginManagementPlans({ plan: pluginManagement, runner, cwd, env, timeoutMs, onAction, stillRunningCommands = [] }) {
  const plans = pluginManagement.plans;
  for (const plan of plans) {
    if (plan.status !== 'planned') continue;
    if (blockBehindStillRunningCommand(plan, stillRunningCommands)) {
      if (onAction) await onAction(makeExecutionJournalEntry({ area: 'plugin-management', plan }));
      continue;
    }
    const isCodexInstall = plan.host === 'codex' && plan.action === 'install-plugin';
    // ADR-0035 §6 pre-flight: gate the codex install on installPolicy/authPolicy
    // read from `codex plugin list --available --json` (the plain list omits
    // not-installed plugins). If not safe, BLOCK — never run `codex plugin add`.
    if (isCodexInstall) {
      const preflight = await codexInstallPreflight({ plan, runner, cwd, env, timeoutMs });
      plan.preflight = preflight.evidence;
      if (!preflight.ok) {
        plan.executed = false;
        plan.status = 'blocked';
        plan.block_reason = preflight.reason;
        if (onAction) await onAction(makeExecutionJournalEntry({ area: 'plugin-management', plan }));
        continue;
      }
    }
    const startedAt = new Date();
    const result = await runner(plan.argv.command, plan.argv.args, { cwd, env, timeoutMs, closeGraceMs: MUTATING_COMMAND_CLOSE_GRACE_MS, ...launchOption(plan) });
    trackStillRunningCommand(stillRunningCommands, plan.host, result);
    const completedAt = new Date();
    // ADR-0035 §6 post-verify: confirm the install landed via a read-only list.
    let postVerify = null;
    if (isCodexInstall && result.ok) {
      postVerify = await codexInstallPostverify({ plan, runner, cwd, env, timeoutMs });
      plan.post_verify = postVerify.evidence;
    }
    const semanticFailure = classifyPluginManagementSemanticFailure({ plan, result, postVerify });
    const effectiveResult = semanticFailure
      ? {
          ...result,
          ok: false,
          error_code: semanticFailure.error_code,
          error_message: semanticFailure.error_message,
        }
      : result;
    plan.executed = true;
    plan.status = effectiveResult.ok ? 'executed' : 'failed';
    plan.result = sanitizeCommandResult({ result: effectiveResult, startedAt, completedAt });
    if (onAction) await onAction(makeExecutionJournalEntry({ area: 'plugin-management', plan }));
  }
  pluginManagement.summary = summarizePluginManagementPlans(plans);
  pluginManagement.manual_followups = buildPluginManagementManualFollowups(plans);
}




function buildCodexHookReviewManualFollowups(codexPluginHooks, hookSettings, codexHookReview = null) {
  if (codexHookReview?.attested === true && codexHookReview.status === 'attested') return [];
  const bundled = hookSettings?.packaged_plugins?.bundled ?? codexPluginHooks?.summary?.bundled_plugins ?? [];
  const status = hookSettings?.status ?? codexPluginHooks?.status;
  const targets = hookSettings?.review_targets ?? [];
  if (bundled.length === 0 || status !== 'ready') return [];
  // One shared hint derived from the ONE gate predicate in doctor.mjs (S8a5) — this
  // sentence was previously a char-identical copy edited in lockstep with doctor's.
  const hookStateHint = codexHookStateAttestHint(hookSettings?.hook_state ?? codexPluginHooks?.hook_state ?? null);
  return [{
    id: 'codex-hook-review',
    host: 'codex',
    status: 'manual_check',
    reason: codexPluginHooks?.feature_flags?.plugin_hooks_stage === 'removed'
      ? 'Codex plugin hooks are packaged and generic [features].hooks is enabled (plugin_hooks removed), but runtime:settings cannot verify active-session hook review/trust state.'
      : 'Codex plugin hooks are packaged and plugin_hooks is enabled, but runtime:settings cannot verify active-session hook review/trust state.',
    environment: 'Open the active Codex session for this repository.',
    commands: ['/hooks'],
    verify: `Review/trust bundled hooks for ${bundled.join(', ')} (${targets.length} review target(s)); if /hooks shows "New hook - review required", review each new hook first. Do not attest from /hooks Installed counts alone, including Active=0 output.${hookStateHint} Then run runtime:settings --attest-codex-hook-review and rerun runtime:doctor.`,
    review_targets: targets,
  }];
}

function buildCodexHookReviewAttestation({ codexPluginHooks, hookSettings, plugins, requested, attestedAt, codexCliText = null }) {
  const bundled = hookSettings?.packaged_plugins?.bundled ?? codexPluginHooks?.summary?.bundled_plugins ?? [];
  const manifestExposed = hookSettings?.packaged_plugins?.manifest_exposed ?? codexPluginHooks?.summary?.manifest_exposed_plugins ?? [];
  const status = hookSettings?.status ?? codexPluginHooks?.status ?? 'unknown';
  const pluginVersions = {};
  const boundPluginsCodex = {};
  for (const pluginName of bundled) {
    const plugin = plugins?.[pluginName];
    // Legacy flat map, kept for the compat window (doctor's mirror still reads it as a
    // fallback): the ACTUAL installed/cache version (peer #8 (c)) with a source-version
    // fallback so a source-tree run reports the built version.
    pluginVersions[pluginName] = plugin?.installed_version ?? plugin?.source_version ?? null;
    // Canonical binding (§8.2, S8a4): the Codex LIST-authoritative installed version,
    // never the generic installed_version (which falls through Codex → Claude → source).
    // An operator attests the hooks Codex actually loaded, so a version Codex never
    // installed contributes no key — exactly matching the reducer's currentBoundVersions,
    // which omits a non-installed plugin so a stale claim cannot read as current.
    const resolved = resolveCodexInstalledPluginVersion(plugin);
    if (typeof resolved.version === 'string') boundPluginsCodex[pluginName] = resolved.version;
  }
  // Strictly parse the Codex CLI version; an unparseable/unavailable version binds null
  // (NOT a guess), which the reducer treats as never-current — an attestation that cannot
  // name the Codex it was made against is not attestable, and must read stale until
  // re-recorded on a machine that can (machine-bootstrap-contract.md §8.2).
  const codexCliVersion = parseCodexCliVersion(codexCliText);
  const boundVersions = { codex: codexCliVersion, plugins: { codex: boundPluginsCodex } };
  const base = {
    mode: requested ? 'operator-attestation' : 'not_recorded',
    requested: Boolean(requested),
    attested: false,
    status: requested ? 'blocked' : 'not_recorded',
    host: 'codex',
    command: '/hooks',
    attested_at: requested ? attestedAt : null,
    bundled_plugins: bundled,
    manifest_exposed_plugins: manifestExposed,
    plugin_versions: pluginVersions,
    // The EXACT Codex-hook-bearing plugin set this attestation covers, empty until the
    // final `attested: true` return — the reducer requires it to equal the bootstrap
    // selection's hook-bearing set, and the importer projects it to that subset (§8.2).
    attested_plugins: [],
    bound_versions: boundVersions,
    review_targets: hookSettings?.review_targets ?? [],
    plugin_hooks_enabled: codexPluginHooks?.feature_flags?.plugin_hooks === true,
    plugin_hooks_stage: codexPluginHooks?.feature_flags?.plugin_hooks_stage ?? null,
    assertion: requested
      ? 'operator confirms /hooks was opened in the active Codex session and all listed bundled agentic-plugins hook review targets were reviewed/trusted'
      : null,
    reason: requested
      ? null
      : 'run runtime:settings --attest-codex-hook-review after reviewing/trusting bundled hooks with /hooks in the active Codex session',
    limits: [
      'This is an operator attestation artifact, not host-native proof of Codex trust state.',
      '/hooks Installed counts are packaging evidence only; Active=0 output or no trusted-active indication is not enough to attest.',
      'The attestation is considered current only while the Codex CLI version, the hook-bearing plugin set, and the Codex-installed plugin versions match those it bound.',
      'Re-run /hooks and refresh this attestation after hook-bearing plugin upgrades or hook packaging changes.',
    ],
  };
  if (!requested) return base;
  if (status !== 'ready') {
    return {
      ...base,
      status: 'blocked',
      reason: `Codex plugin hooks are not ready for attestation (status=${status}).`,
    };
  }
  if (bundled.length === 0) {
    return {
      ...base,
      status: 'blocked',
      reason: 'No bundled Codex plugin hooks were observed for attestation.',
    };
  }
  // Hook-state evidence gate — the ONE shared predicate doctor's currency mirror also
  // consults, in the SAME order the mirror applies it (S8a5): a machine that can be
  // attested is exactly a machine whose fresh attestation reads current, with the
  // same first reason. Blocks on an unobservable trust store (missing or unreadable
  // config.toml — trust is RECORDED there, so disabled_handlers=0 from an empty entry
  // list is no evidence; attesting through it minted a born-stale artifact that
  // doctor immediately reported hook_state_unavailable) and on any explicitly
  // disabled handler at the per-handler grain (the group-state count reads 0 when a
  // disabled handler sits beside an enabled sibling).
  const hookStateGate = evaluateCodexHookStateGate(hookSettings?.hook_state ?? codexPluginHooks?.hook_state ?? null);
  if (hookStateGate.blocked) {
    return {
      ...base,
      status: 'blocked',
      reason: hookStateGate.reason === 'hook_state_unavailable'
        ? `Codex hook review cannot be attested: the Codex hook-state config (where /hooks records trust) is ${hookStateGate.observation}. Review/trust the bundled hooks in /hooks so trust is recorded, then rerun attestation.`
        : `Codex hook review cannot be attested while ${hookStateGate.disabled_handlers} expected bundled hook handler(s) across ${hookStateGate.expected} expected entries are explicitly disabled in Codex hook state. Open /hooks, enable/trust them, then rerun attestation.`,
    };
  }
  // Plugin-grain attestability (S8a5 refine-verify, peer finding): the S8a4 version
  // authority returns attestable:false for a plugin the Codex list reports disabled —
  // "a disabled plugin loads no hooks" — but the binding loop above consumed only its
  // `.version`, so a disabled plugin with a resolvable version attested straight
  // through (and doctor's mirror, reading the same authority the same way, called it
  // current while the completion reducer staled it on plugin state).
  const nonAttestable = bundled
    .map((pluginName) => ({ pluginName, resolved: resolveCodexInstalledPluginVersion(plugins?.[pluginName]) }))
    .filter((entry) => entry.resolved.attestable !== true);
  if (nonAttestable.length > 0) {
    return {
      ...base,
      status: 'blocked',
      reason: `Codex hook review cannot be attested: ${nonAttestable.map((entry) => `${entry.pluginName} (${entry.resolved.reason})`).join('; ')}.`,
    };
  }
  return {
    ...base,
    attested: true,
    status: 'attested',
    reason: null,
    // The set is only populated on a SUCCESSFUL attestation: a blocked/not-recorded
    // record covers nothing, so its attested_plugins stays [] from base above.
    attested_plugins: uniqueStrings(bundled).sort(),
  };
}

function mergeManualFollowups(...groups) {
  const byId = new Map();
  for (const group of groups) {
    for (const followup of group ?? []) {
      const existing = byId.get(followup.id);
      if (!existing) {
        byId.set(followup.id, {
          ...followup,
          commands: uniqueStrings(followup.commands ?? []),
        });
      } else {
        existing.commands = uniqueStrings([...(existing.commands ?? []), ...(followup.commands ?? [])]);
      }
    }
  }
  return Array.from(byId.values());
}





function classifyPluginManagementSemanticFailure({ plan, result, postVerify = null }) {
  if (!result.ok) return null;
  const text = `${result.error_code ?? ''}\n${result.error_message ?? ''}\n${result.stderr ?? ''}\n${result.stdout ?? ''}`.toLowerCase();
  if (plan.host === 'claude' && /(?:\/plugin|plugin) (?:isn't|is not) available in this environment/.test(text)) {
    return {
      error_code: 'HOST_PLUGIN_SURFACE_UNAVAILABLE',
      error_message: 'Claude plugin command is not available in this environment',
    };
  }
  // ADR-0035 §6 (C): a codex install that exited 0 but the read-only post-verify
  // list does not report it installed is a semantic failure, not a success.
  if (plan.host === 'codex' && plan.action === 'install-plugin' && postVerify && postVerify.installed !== true) {
    return {
      error_code: 'CODEX_INSTALL_NOT_VERIFIED',
      error_message: 'codex plugin add returned success but the plugin is not reported installed by codex plugin list',
    };
  }
  return null;
}

function sanitizeCommandResult({ result, startedAt, completedAt }) {
  const failure = result.ok ? null : classifyPluginManagementFailure(result);
  return {
    ok: Boolean(result.ok),
    exit_code: result.exit_code ?? null,
    error_code: result.error_code ?? null,
    timed_out: Boolean(result.timed_out),
    child_running: result.child_running === true,
    child_pid: result.child_running === true && Number.isSafeInteger(result.child_pid) ? result.child_pid : null,
    stdout_bytes: Buffer.byteLength(result.stdout ?? '', 'utf8'),
    stderr_bytes: Buffer.byteLength(result.stderr ?? '', 'utf8'),
    started_at: startedAt.toISOString(),
    completed_at: completedAt.toISOString(),
    duration_ms: Math.max(0, completedAt.getTime() - startedAt.getTime()),
    failure_type: failure?.type ?? null,
    retryable: failure?.retryable ?? false,
    retry_after: failure?.retry_after ?? null,
    doctor_hint: failure?.doctor_hint ?? null,
  };
}


function classifyPluginManagementFailure(result) {
  const errorCode = String(result.error_code ?? '').toUpperCase();
  const text = `${errorCode}\n${result.error_message ?? ''}\n${result.stderr ?? ''}\n${result.stdout ?? ''}`.toLowerCase();
  // Checked before the plain timeout: a command still running after SIGTERM
  // may yet change host state, so a retry now could race it (R2). The CLI
  // writes its report, then waits for the child before exiting.
  if (result.child_running === true) {
    const pid = Number.isSafeInteger(result.child_pid) ? `pid ${result.child_pid}` : 'the timed-out command';
    return failureClass({
      type: 'timeout_child_running',
      retryable: false,
      retry_after: `wait for ${pid} (or a process it started) to exit, then re-run runtime:doctor before retrying`,
      doctor_hint: 'runtime:doctor shows the host plugin state the command left once it has exited',
    });
  }
  if (result.timed_out || errorCode === 'ETIMEDOUT') {
    return failureClass({
      type: 'timeout',
      retryable: true,
      retry_after: 'retry with a larger --plugin-management-timeout-ms or after host command load drops',
      doctor_hint: 'runtime:doctor can verify CLI availability before retrying plugin management',
    });
  }
  if (['ENOENT', 'ENOTDIR'].includes(errorCode)) {
    return failureClass({
      type: 'cli_unavailable',
      retryable: false,
      retry_after: 'install the missing host CLI before retrying',
      doctor_hint: 'runtime:doctor reports host CLI availability',
    });
  }
  if (errorCode === 'HOST_PLUGIN_SURFACE_UNAVAILABLE' || /(?:\/plugin|plugin) (?:isn't|is not) available in this environment/.test(text)) {
    return failureClass({
      type: 'host_plugin_surface_unavailable',
      retryable: false,
      retry_after: 'retry only from a Claude Code environment that supports claude plugin commands',
      doctor_hint: 'runtime:doctor reports host plugin cache state after settings execution',
    });
  }
  if (['EACCES', 'EPERM'].includes(errorCode) || /\b(permission denied|not permitted|operation not permitted|approval required|sandbox)\b/.test(text)) {
    return failureClass({
      type: 'permission_denied',
      retryable: false,
      retry_after: 'retry only after resolving host permission or sandbox policy outside runtime:settings',
      // No doctor surface diagnoses a host permission denial: the hint here pointed
      // at `--sandbox-permission-probe`, removed by ADR-0064 Decision 4.
      doctor_hint: null,
    });
  }
  if (/\b(not logged in|login required|auth required|authentication required|unauthorized|forbidden|401|403)\b/.test(text)) {
    return failureClass({
      type: 'authentication_required',
      retryable: false,
      retry_after: 'authenticate the host CLI before retrying',
      doctor_hint: 'runtime:doctor reports host authentication state',
    });
  }
  if (/\b(enotfound|econnreset|econnrefused|ehostunreach|network|networkerror|dns|tls|socket|temporary failure)\b/.test(text)) {
    return failureClass({
      type: 'network',
      retryable: true,
      retry_after: 'retry after network or registry connectivity recovers',
      doctor_hint: 'runtime:doctor can re-check host CLI and plugin surface availability',
    });
  }
  if (/\b(rate limit|too many requests|429|temporarily unavailable|try again|busy)\b/.test(text)) {
    return failureClass({
      type: 'transient_host_failure',
      retryable: true,
      retry_after: 'retry after the host-imposed backoff or transient failure clears',
      doctor_hint: 'runtime:doctor can confirm the host CLI still responds before retrying',
    });
  }
  return failureClass({
    type: 'host_command_failed',
    retryable: false,
    retry_after: 'inspect the host-native plugin command outside runtime:settings before retrying',
    doctor_hint: 'runtime:doctor reads the latest settings artifact and reports this failure class',
  });
}

function failureClass({ type, retryable, retry_after, doctor_hint }) {
  return { type, retryable, retry_after, doctor_hint };
}

function applyPluginManagementResults(plugins, pluginManagement) {
  const byId = new Map(pluginManagement.plans.map((plan) => [plan.id, plan]));
  for (const plugin of Object.values(plugins)) {
    for (const recommendation of plugin.recommendations) {
      const plan = byId.get(recommendation.id);
      if (!plan) continue;
      recommendation.executable = plan.executable;
      recommendation.execution_status = plan.status;
      recommendation.executed = plan.executed;
      recommendation.result = plan.result;
    }
  }
}

function buildSettingsArtifactReport({ repoRoot, runId, written, executePluginManagement, executePluginCleanup, attestCodexHookReview }) {
  const settingsRoot = settingsArtifactRoot(repoRoot);
  const reportPath = runId ? settingsArtifactFile(repoRoot, runId) : null;
  const latestPath = resolve(settingsRoot, 'latest.json');
  const writesArtifact = executePluginManagement || executePluginCleanup || attestCodexHookReview;
  return {
    settings_execution: {
      schema_version: SETTINGS_EXECUTION_ARTIFACT_SCHEMA_VERSION,
      written,
      run_id: runId,
      run_pointer: reportPath ? pointer(repoRoot, dirname(reportPath)) : null,
      report_pointer: reportPath ? pointer(repoRoot, reportPath) : null,
      latest_pointer: writesArtifact ? pointer(repoRoot, latestPath) : null,
      reason: writesArtifact
        ? 'settings execution artifact is written for explicit settings execution or operator attestation'
        : 'no settings execution artifact is written unless an explicit settings executor flag is supplied',
    },
  };
}



// The `command` block recorded in every write-ahead phase — built once (before the
// `planned` write) so the interrupted record and the terminal record agree on what
// was invoked.
function buildSettingsExecutionCommand({ executePluginManagement, executePluginCleanup, attestCodexHookReview, apply, pluginManagement, configTargets }) {
  return {
    execute_plugin_management: executePluginManagement,
    execute_plugin_cleanup: executePluginCleanup,
    plugin_management_host: pluginManagement?.host_filter ?? null,
    plugin_management_timeout_ms: pluginManagement?.timeout_ms ?? null,
    attest_codex_hook_review: attestCodexHookReview,
    apply,
    target: (configTargets ?? []).filter((target) => target.selected).map((target) => target.kind),
  };
}

// blocked-counts-as-failure (Plan-verify): a `blocked` action — a CLI that went
// unavailable, or an ADR-0035 §6 codex-install preflight refusal — is not a clean
// run. Cleanup already counted its blocked; plugin-management now does too, so the
// terminal status is honest about a run that could not complete its intent.
function settingsExecutionTerminalStatus({ pluginManagement, pluginCleanup, codexHookReview }) {
  const failedCount = (pluginManagement?.summary?.failed ?? 0)
    + (pluginManagement?.summary?.blocked ?? 0)
    + (pluginCleanup?.summary?.failed ?? 0)
    + (pluginCleanup?.summary?.blocked ?? 0)
    + (codexHookReview?.requested && codexHookReview?.status !== 'attested' ? 1 : 0);
  return failedCount > 0 ? 'failed' : 'completed';
}

// The single serializer used for EVERY write-ahead phase — `planned` (pre-action),
// `in-progress` (after each action), and terminal `completed`/`failed`/`refused`
// (finalize). It reads the current (in-place-mutating) plan objects, so an
// interrupted run's last durable record always reflects what actually landed
// (machine-bootstrap-contract.md §1.5). New fields vs 1.1: `terminal`, `plan_hash`,
// `planned_actions`, `journal`.
function buildSettingsExecutionArtifactObject({
  status, runId, planHash, plannedActions, journal, command,
  pluginManagement, pluginCleanup, codexHookReview, createdAt, updatedAt, overallStatus,
}) {
  return {
    schema_version: SETTINGS_EXECUTION_ARTIFACT_SCHEMA_VERSION,
    runtime_version: RUNTIME_VERSION,
    run_id: runId,
    status,
    terminal: SETTINGS_EXECUTION_TERMINAL_STATUSES.has(status),
    plan_hash: planHash ?? null,
    planned_actions: plannedActions ?? [],
    journal: journal ?? [],
    created_at: createdAt,
    updated_at: updatedAt,
    repo_root_pointer: '.',
    command,
    plugin_management: pluginManagement,
    plugin_cleanup: pluginCleanup,
    codex_hook_review: codexHookReview,
    summary: {
      overall_status: overallStatus ?? status,
      executed: pluginManagement?.summary?.executed ?? 0,
      failed: pluginManagement?.summary?.failed ?? 0,
      blocked: pluginManagement?.summary?.blocked ?? 0,
      failed_retryable: pluginManagement?.summary?.failed_retryable ?? 0,
      failed_non_retryable: pluginManagement?.summary?.failed_non_retryable ?? 0,
      plugin_cleanup_executed: pluginCleanup?.summary?.executed ?? 0,
      plugin_cleanup_failed: pluginCleanup?.summary?.failed ?? 0,
      plugin_cleanup_blocked: pluginCleanup?.summary?.blocked ?? 0,
      codex_hook_review_attested: Boolean(codexHookReview?.attested),
    },
    failures: [
      ...extractPluginManagementFailures(pluginManagement?.plans ?? []),
      ...extractPluginCleanupFailures(pluginCleanup?.plans ?? []),
    ],
    doctor_integration: {
      status: 'readable_by_runtime_doctor',
      command: 'runtime:doctor --format json',
      detail: 'runtime:doctor reads the latest settings execution artifact and surfaces failed plugin-management retry classification.',
    },
    limits: [
      'Raw stdout and stderr are not stored in settings execution artifacts.',
      'Artifacts record command status, exit code, byte counts, timing, failure type, retryability, and doctor hints only.',
      'Artifacts do not authorize automatic retry, install, update, general uninstall, auth, sandbox, or permission mutation.',
    ],
  };
}

// Low-level write: the detailed record FIRST, then the latest.json pointer, so the
// pointer never names a record that is not on disk. Each write is atomic (writeJson
// temp+rename), so a crash never leaves a torn record that reads as nonterminal.
async function writeSettingsExecutionRecord({ repoRoot, runId, artifact }) {
  const runDir = settingsRunDir(repoRoot, runId);
  await assertInside(settingsArtifactRoot(repoRoot), runDir);
  await mkdir(runDir, { recursive: true });
  const reportPath = settingsArtifactFile(repoRoot, runId);
  const latestPath = resolve(settingsArtifactRoot(repoRoot), 'latest.json');
  await writeJson(reportPath, artifact);
  await writeJson(latestPath, {
    schema_version: `${SETTINGS_EXECUTION_ARTIFACT_SCHEMA_VERSION}-latest`,
    runtime_version: RUNTIME_VERSION,
    run_id: runId,
    status: artifact.status,
    terminal: artifact.terminal,
    updated_at: artifact.updated_at,
    report_pointer: pointer(repoRoot, reportPath),
    summary: artifact.summary,
  });
  return { reportPath, latestPath };
}

// Write-ahead lifecycle (machine-bootstrap-contract.md §1.5, ADR-0046 §5): persist
// the `planned` intent + plan hash BEFORE any action, then hand back an
// `appendJournal` sink the executors call after EACH action, which advances the
// same record to `in-progress`. finalizeSettingsExecutionArtifact rewrites it
// terminal. If the process dies at any point, the last durable record already
// names the landed actions — the fix the split alone does not deliver.
async function beginWriteAheadSettingsExecution({
  repoRoot, runId, planHash, plannedActions, command, pluginManagement, pluginCleanup, createdAt, now,
}) {
  const validRunId = validateSettingsRunId(runId);
  const journal = [];
  const persist = async (status) => {
    const artifact = buildSettingsExecutionArtifactObject({
      status,
      runId: validRunId,
      planHash,
      plannedActions,
      journal,
      command,
      pluginManagement,
      pluginCleanup,
      codexHookReview: null,
      createdAt,
      updatedAt: toIso(now),
      overallStatus: status,
    });
    await writeSettingsExecutionRecord({ repoRoot, runId: validRunId, artifact });
  };
  await persist('planned');
  return {
    journal,
    async appendJournal(entry) {
      journal.push(entry);
      await persist('in-progress');
    },
  };
}

// Terminal finalize (also the sole writer for attestation-only and plan-hash-
// refused runs, which never enter the write-ahead loop). Rewrites the record with
// the terminal status, the full codex_hook_review, and the completed journal.
async function finalizeSettingsExecutionArtifact({
  repoRoot, runId, report, now, command, planHash = null, plannedActions = [], journal = [], refused = false,
}) {
  const validRunId = validateSettingsRunId(runId);
  const status = refused
    ? 'refused'
    : settingsExecutionTerminalStatus({
        pluginManagement: report.plugin_management,
        pluginCleanup: report.plugin_cleanup,
        codexHookReview: report.codex_hook_review,
      });
  const artifact = buildSettingsExecutionArtifactObject({
    status,
    runId: validRunId,
    planHash,
    plannedActions,
    journal,
    command,
    pluginManagement: report.plugin_management,
    pluginCleanup: report.plugin_cleanup,
    codexHookReview: report.codex_hook_review,
    createdAt: report.generated_at,
    updatedAt: toIso(now),
    overallStatus: report.overall.status,
  });
  await writeSettingsExecutionRecord({ repoRoot, runId: validRunId, artifact });
  return buildSettingsArtifactReport({
    repoRoot,
    runId: validRunId,
    written: true,
    executePluginManagement: report.execute_plugin_management,
    executePluginCleanup: report.execute_plugin_cleanup,
    attestCodexHookReview: report.attest_codex_hook_review,
  });
}

function extractPluginManagementFailures(plans) {
  return plans
    .filter((plan) => plan.status === 'failed')
    .map((plan) => ({
      id: plan.id,
      area: 'plugin-management',
      plugin: plan.plugin,
      host: plan.host,
      action: plan.action,
      command: plan.command,
      failure_type: plan.result?.failure_type ?? 'host_command_failed',
      retryable: plan.result?.retryable === true,
      retry_after: plan.result?.retry_after ?? null,
      doctor_hint: plan.result?.doctor_hint ?? null,
    }));
}

function extractPluginCleanupFailures(plans) {
  return plans
    .filter((plan) => ['failed', 'blocked'].includes(plan.status))
    .map((plan) => ({
      id: `${plan.plugin}:${plan.host}:${plan.action}`,
      area: 'plugin-cleanup',
      plugin: plan.plugin,
      host: plan.host,
      action: plan.action,
      command: plan.command,
      failure_type: plan.status === 'blocked' ? 'blocked' : plan.result?.failure_type ?? 'host_command_failed',
      retryable: plan.result?.retryable === true,
      retry_after: plan.result?.retry_after ?? plan.next_step ?? null,
      doctor_hint: plan.result?.doctor_hint ?? 'runtime:doctor reports retired or unknown plugin cleanup follow-ups',
    }));
}

function buildCompanionSettingPlans({ currentDirections, desiredConfig, configTargets, apply }) {
  const projection = buildConfigProjection(configTargets);
  return {
    contract_path: 'companions/contract.md --model / --effort',
    effective_mode: apply ? 'applied' : 'projected',
    resolution_order: [
      'repo-local .agentic-plugins/config.toml',
      'user-global ~/.agentic-plugins/config.toml',
      'host-native default',
    ],
    directions: {
      claude_to_codex: buildDirectionSettingPlan({
        label: 'Claude -> Codex',
        peer: 'codex',
        current: currentDirections.claude_to_codex,
        desiredConfig,
        projection,
        apply,
      }),
      codex_to_claude: buildDirectionSettingPlan({
        label: 'Codex -> Claude',
        peer: 'claude',
        current: currentDirections.codex_to_claude,
        desiredConfig,
        projection,
        apply,
      }),
    },
  };
}

function buildConfigProjection(configTargets) {
  const projection = {};
  for (const target of configTargets) {
    projection[target.kind] = {
      kind: target.kind,
      path: target.path,
      selected: target.selected,
      current_config: target.current_config,
      projected_config: target.projected_config,
    };
  }
  return projection;
}

function buildDirectionSettingPlan({ label, peer, current, desiredConfig, projection, apply }) {
  const modelKey = `${peer}_model`;
  const effortKey = `${peer}_effort`;
  const proposedModel = desiredConfig[modelKey] ?? desiredConfig.model ?? null;
  const proposedEffort = desiredConfig[effortKey] ?? desiredConfig.effort ?? null;
  const effectiveModel = buildEffectiveSetting({
    peer,
    kind: 'model',
    requestedKey: desiredConfig[modelKey] !== undefined ? modelKey : desiredConfig.model !== undefined ? 'model' : null,
    proposedValue: proposedModel,
    currentValue: current.model,
    projection,
  });
  const effectiveEffort = buildEffectiveSetting({
    peer,
    kind: 'effort',
    requestedKey: desiredConfig[effortKey] !== undefined ? effortKey : desiredConfig.effort !== undefined ? 'effort' : null,
    proposedValue: proposedEffort,
    currentValue: current.effort,
    projection,
  });
  const warnings = [effectiveModel.warning, effectiveEffort.warning].filter(Boolean);
  return {
    label,
    peer,
    config_keys: {
      model: modelKey,
      effort: effortKey,
      shared_model_fallback: 'model',
      shared_effort_fallback: 'effort',
    },
    current,
    proposed: {
      model: proposedModel,
      effort: proposedEffort,
    },
    effective: {
      mode: apply ? 'applied' : 'projected',
      model: effectiveModel,
      effort: effectiveEffort,
      warnings,
    },
    recommendation: proposedModel || proposedEffort
      ? `Write ${[proposedModel ? modelKey : null, proposedEffort ? effortKey : null].filter(Boolean).join(' and ')} or shared model/effort defaults to agentic-plugins config.`
      : `No value requested; pass --${peer}-model/--${peer}-effort or shared --model/--effort to propose ${modelKey}/${effortKey}.`,
  };
}

function buildEffectiveSetting({ peer, kind, requestedKey, proposedValue, currentValue, projection }) {
  const projected = resolveProjectedSetting({
    keys: [`${peer}_${kind}`, kind],
    projection,
  });
  const status = proposedValue === null
    ? 'unchanged'
    : projected.value === proposedValue
      ? 'effective'
      : 'shadowed';
  const warning = status === 'shadowed'
    ? [
      `${peer}_${kind} request ${requestedKey}=${proposedValue} is shadowed by ${projected.source}`,
      'choose a higher-precedence target/key or remove the shadowing config entry',
    ].join('; ')
    : null;
  return {
    value: projected.value,
    source: projected.source,
    key: projected.key,
    target: projected.target,
    path: projected.path,
    status,
    requested_key: requestedKey,
    requested_value: proposedValue,
    current_value: currentValue?.value ?? null,
    current_source: currentValue?.source ?? null,
    warning,
  };
}

function resolveProjectedSetting({ keys, projection, field = 'projected_config', defaultSource = 'host-native default' }) {
  for (const targetKind of ['repo', 'user']) {
    const target = projection[targetKind];
    if (!target) continue;
    for (const key of keys) {
      const value = target[field][key];
      // Presence-based, not truthy: an explicit empty value in a
      // higher-precedence layer must be diagnosed (it reaches the per-key
      // validator and warns/fail-closes), never silently skipped in favor of
      // a lower layer (S2 plan-verify finding).
      if (value !== undefined && value !== null) {
        return {
          value,
          source: `${targetKind} config ${key}`,
          key,
          target: targetKind,
          path: target.path,
        };
      }
    }
  }
  return {
    value: null,
    source: defaultSource,
    key: null,
    target: null,
    path: null,
  };
}

// Generic key-family plan core (ADR-0040 §2 shape, generalized for ADR-0044):
// per-key effective projection over the same repo -> user precedence chain as
// model/effort, falling back to the shipped default instead of a host-native
// default (the consuming executor, not a host, owns unset behavior). Warns on
// shadowed requests and on existing config values that fail the per-key
// validators — the consuming executors fail-close on those, so surfacing them
// here is the operator's only signal. One core for every gated family so a
// precedence/validation fix lands once, never per-family.
function buildConfigFamilyPlans({ familyKeys, defaults, emitterLabel, desiredConfig, configTargets, apply, entryBriefObserved = null, env = process.env }) {
  const projection = buildConfigProjection(configTargets);
  const keys = {};
  const warnings = [];
  const userScopeOnlyKeys = familyKeys.filter((key) => USER_SCOPE_ONLY_CONFIG_KEYS.includes(key));
  for (const key of familyKeys) {
    const userScopeOnly = USER_SCOPE_ONLY_CONFIG_KEYS.includes(key);
    // ADR-0045 §7: a user-scope-only key resolves env > user-global config >
    // shipped default — the repo layer is never effective, so its projection
    // excludes the repo target entirely. The plan surface reports the
    // file-layer resolution; the env channel is named per key (env_override)
    // and applied by the loader at execution time.
    const keyProjection = userScopeOnly ? { user: projection.user } : projection;
    const requested = desiredConfig[key] ?? null;
    const projected = resolveProjectedSetting({ keys: [key], projection: keyProjection, defaultSource: 'shipped default' });
    const current = resolveProjectedSetting({ keys: [key], projection: keyProjection, field: 'current_config', defaultSource: 'shipped default' });
    const status = requested === null
      ? 'unchanged'
      : projected.value === requested
        ? 'effective'
        : 'shadowed';
    const keyWarnings = [];
    if (status === 'shadowed') {
      keyWarnings.push([
        `${key} request ${key}=${requested} is shadowed by ${projected.source}`,
        'choose a higher-precedence target or remove the shadowing config entry',
      ].join('; '));
    }
    if (projected.value !== null) {
      try {
        validateConfigValue(key, projected.value);
      } catch (err) {
        keyWarnings.push(`${key} effective value "${projected.value}" (${projected.source}) is invalid and ${emitterLabel} will fail closed: ${err.message}`);
      }
    }
    // Validate every target's stored value, not just the winning projection:
    // an invalid lower-precedence entry (e.g. user config shadowed by a valid
    // repo value) would otherwise sit silently until the shadowing entry is
    // removed and the consuming executor starts fail-closing on it.
    for (const targetKind of ['repo', 'user']) {
      const stored = projection[targetKind]?.current_config?.[key];
      if (stored === undefined || stored === null) continue;
      if (userScopeOnly && targetKind === 'repo') {
        // Ignored-repo-value reporting (ADR-0045 §7): the value can never
        // become effective, so the honest diagnosis is "ignored", not a
        // shadowing or fail-closed warning.
        keyWarnings.push(`${key} repo config value is ignored — ${key} is user-scope-only (ADR-0045 §7); a tracked repo value cannot activate it. Remove it from the repo config or set it in the user-global config.`);
        continue;
      }
      if (projected.target === targetKind && projected.value === stored) continue;
      try {
        validateConfigValue(key, stored);
      } catch (err) {
        keyWarnings.push(`${key} ${targetKind} config value "${stored}" is invalid and ${emitterLabel} will fail closed on it if it becomes effective: ${err.message}`);
      }
    }
    const warning = keyWarnings.length > 0 ? keyWarnings.join('; ') : null;
    if (warning) warnings.push(warning);
    keys[key] = {
      value: projected.value,
      effective_value: projected.value ?? defaults[key],
      source: projected.source,
      target: projected.target,
      path: projected.path,
      default: defaults[key],
      status,
      requested_value: requested,
      current_value: current.value,
      current_source: current.value !== null ? current.source : null,
      user_scope_only: userScopeOnly,
      env_override: userScopeOnly ? ENTRY_BRIEF_ENV_KEYS[key] ?? null : null,
      ...(userScopeOnly ? observedUserScopeFields({ key, entryBriefObserved, env }) : {}),
      warning,
    };
  }
  return {
    config_keys: [...familyKeys],
    effective_mode: apply ? 'applied' : 'projected',
    resolution_order: [
      'repo-local .agentic-plugins/config.toml',
      'user-global ~/.agentic-plugins/config.toml',
      'shipped default',
    ],
    user_scope_only_keys: userScopeOnlyKeys,
    user_scope_resolution_order: userScopeOnlyKeys.length > 0
      ? ['env override (see per-key env_override)', 'user-global ~/.agentic-plugins/config.toml', 'shipped default']
      : null,
    defaults: { ...defaults },
    keys,
    warnings,
  };
}

// The observed-current effective value for a user-scope-only key — from the
// SAME loader the entry-brief executor gates on, so the plan surface names
// the env channel's actual winner instead of silently reporting the
// file-layer projection as effective (codex review MAJOR: user off + env
// startup previously read as effective off with no trace of the override).
function observedUserScopeFields({ key, entryBriefObserved, env }) {
  if (!entryBriefObserved) return {};
  const envName = ENTRY_BRIEF_ENV_KEYS[key] ?? null;
  const envPresent = envName !== null && typeof env?.[envName] === 'string';
  if (!entryBriefObserved.ok) {
    return { observed_effective_value: null, observed_source: 'fail-closed' };
  }
  const value = key === 'entry_brief'
    ? entryBriefObserved.config.entryBrief
    : key === 'entry_brief_empty' ? entryBriefObserved.config.entryBriefEmpty : null;
  if (value === null) return {};
  return {
    observed_effective_value: value,
    observed_source: envPresent ? `env ${envName}` : 'user-global config or shipped default',
  };
}

// ADR-0044 §3 session family plan — same core; the consuming executor is the
// future publish-session config gate, and the settings surface must agree with
// it byte-for-byte on key, default, and validity (both read lib/runtime-config.mjs).
function buildSessionSettingPlans({ desiredConfig, configTargets, apply, entryBriefObserved = null, env = process.env }) {
  return buildConfigFamilyPlans({
    familyKeys: CONFIG_KEY_FAMILIES.session,
    defaults: SESSION_KEY_DEFAULTS,
    emitterLabel: 'the session-capture publisher',
    desiredConfig,
    configTargets,
    apply,
    entryBriefObserved,
    env,
  });
}

function buildHookSettingsPlan({ codexPluginHooks, plugins = {} }) {
  const hookReport = codexPluginHooks ?? {
    status: 'unknown',
    feature_flags: {},
    summary: { bundled_plugins: [], manifest_exposed_plugins: [], default_file_only_plugins: [] },
    recommendations: [],
  };
  // Read/diagnosis surface only: runtime:settings does not write Codex host
  // config (the former --apply-codex-plugin-hooks executor was removed per
  // ADR-0035 §6). Doctor recommendations pass through as non-executable advice.
  const recommendations = (hookReport.recommendations ?? []).map((recommendation) => ({
    area: 'hooks',
    host: recommendation.host ?? 'codex',
    action: recommendation.action,
    severity: 'warning',
    executable: false,
    executed: false,
    detail: recommendation.detail,
    next_step: recommendation.next_step ?? null,
  }));
  return {
    status: hookReport.status,
    feature_flags: hookReport.feature_flags,
    packaged_plugins: {
      bundled: hookReport.summary?.bundled_plugins ?? [],
      manifest_exposed: hookReport.summary?.manifest_exposed_plugins ?? [],
      default_file_only: hookReport.summary?.default_file_only_plugins ?? [],
      command_warnings: hookReport.summary?.command_warning_plugins ?? [],
    },
    hook_state: hookReport.hook_state ?? null,
    review_targets: buildCodexHookReviewTargets({ codexPluginHooks: hookReport, plugins }),
    recommendations,
  };
}

function buildCodexHookReviewTargets({ codexPluginHooks, plugins }) {
  const targets = [];
  for (const pluginName of codexPluginHooks?.summary?.bundled_plugins ?? []) {
    const effective = codexPluginHooks?.plugin_entries?.[pluginName]?.effective ?? {};
    const hooksFile = effective.hooks_file ?? {};
    const commandAnalysis = hooksFile.command_analysis ?? {};
    targets.push({
      plugin: pluginName,
      // The Codex-installed version (peer #8 (c)) — the version an operator reviews in /hooks
      // is what Codex installed, not a catalog-latest, a Claude install, or the source tree.
      // Since ADR-0061 §Decision 4 a review target exists only for an installed package, so
      // this is the version of the package its hooks were read from.
      version: resolveCodexInstalledPluginVersion(plugins?.[pluginName]).version ?? null,
      origin: effective.origin ?? null,
      manifest_exposed: effective.manifest_declared === true,
      hooks_path: sanitizeValue(hooksFile.path),
      events: Array.isArray(hooksFile.events) ? hooksFile.events.map((event) => sanitizeValue(event)).filter(Boolean).sort() : [],
      handler_count: Number.isFinite(hooksFile.handler_count) ? hooksFile.handler_count : 0,
      command_count: Number.isFinite(commandAnalysis.command_count) ? commandAnalysis.command_count : 0,
      commands: Array.isArray(commandAnalysis.commands) ? commandAnalysis.commands.map((command) => sanitizeValue(command)).filter(Boolean).sort() : [],
      // Which set `commands` is: what Codex runs and /hooks shows on this platform
      // (`commandWindows` on Windows when a handler has one, else `command`).
      command_platform: commandAnalysis.command_platform ?? null,
      command_warnings: Array.isArray(commandAnalysis.warnings) ? commandAnalysis.warnings.map((warning) => sanitizeValue(warning)).filter(Boolean).sort() : [],
      expected_review: 'Open /hooks, review this plugin hook set, trust it if the listed commands match expectations, then record runtime:settings --attest-codex-hook-review.',
    });
  }
  return targets.sort((a, b) => a.plugin.localeCompare(b.plugin));
}

function buildTopLevelRecommendations({ clis, plugins, pluginCleanup, desiredConfig, companionSettings, sessionSettings, sessionReadiness, entryReadiness, hookSettings }) {
  const recommendations = [];
  for (const [name, cli] of Object.entries(clis)) {
    if (cli.status !== 'available') {
      recommendations.push({
        area: 'cli',
        host: name,
        action: 'install-host-cli',
        executable: false,
        executed: false,
        detail: cli.install_plan?.next_step ?? DEFAULT_HOST_INSTALL_COMMANDS[name],
      });
    }
    if (['manual_required', 'manual_check'].includes(cli.auth_plan?.status)) {
      recommendations.push({
        area: 'auth',
        host: name,
        action: cli.auth_plan.status === 'manual_required' ? 'authenticate-host-cli' : 'verify-host-auth',
        severity: 'warning',
        executable: false,
        executed: false,
        command: cli.auth_plan.command,
        detail: cli.auth_plan.next_step,
      });
    }
  }
  for (const plugin of Object.values(plugins)) {
    for (const recommendation of plugin.recommendations) {
      recommendations.push({ area: 'plugin', ...recommendation });
    }
  }
  for (const plan of pluginCleanup?.plans ?? []) {
    const recommendation = {
      area: 'plugin-cleanup',
      host: plan.host,
      plugin: plan.plugin,
      action: plan.action,
      severity: plan.severity,
      executable: plan.executable,
      executed: plan.executed,
      command: plan.command,
      detail: plan.detail,
      next_step: plan.next_step,
    };
    // R2: a cleanup plan held on a busy host offers its command only once the
    // wait ends (holdCommandsOnBusyHosts).
    recommendations.push(plan.held_by_pids ? holdRecommendation(recommendation, plan.held_by_pids) : recommendation);
  }
  if (Object.keys(desiredConfig).length === 0) {
    recommendations.push({
      area: 'config',
      executed: false,
      detail: 'No config writes planned. Use --model/--effort, --claude-model/--codex-model, or --session-capture with optional --apply.',
    });
  }
  for (const warning of [...collectCompanionSettingWarnings(companionSettings), ...(sessionSettings?.warnings ?? [])]) {
    recommendations.push({
      area: 'config',
      executed: false,
      detail: warning,
    });
  }
  // ADR-0044 S4 — half-enabled capture states (contract §13). `off` and
  // `ready` produce no recommendations by construction.
  for (const recommendation of sessionReadiness?.recommendations ?? []) {
    recommendations.push({
      area: 'session-capture',
      severity: 'warning',
      executable: false,
      executed: false,
      state: recommendation.state,
      detail: recommendation.detail,
      next_step: recommendation.next_step,
    });
  }
  // ADR-0045 S8 — entry-side half-enabled hook-chain states (contract §18).
  for (const recommendation of entryReadiness?.recommendations ?? []) {
    recommendations.push({
      area: 'entry-brief',
      severity: 'warning',
      executable: false,
      executed: false,
      state: recommendation.state,
      detail: recommendation.detail,
      next_step: recommendation.next_step,
    });
  }
  for (const recommendation of hookSettings?.recommendations ?? []) {
    recommendations.push(recommendation);
  }
  return recommendations;
}

function summarizeSettings(report) {
  const writeCount = report.config.targets.reduce((sum, target) => sum + target.planned_writes.length, 0);
  const appliedCount = report.config.targets.filter((target) => target.applied).length;
  const settingWarnings = collectCompanionSettingWarnings(report.companion_settings).length;
  const sessionWarnings = report.session_settings?.warnings?.length ?? 0;
  // ADR-0044 S4 — evaluated in both scopes. Derived from the readiness
  // STATUS, never from recommendations.length (peer finding: presentation
  // changes must not alter health): the count of blocking states, with
  // config-fail-closed counting one. `off`/`ready` are zero by definition.
  const sessionReadinessWarnings = report.session_readiness
    ? report.session_readiness.status === 'blocked'
      ? report.session_readiness.states.length
      : report.session_readiness.status === 'config-fail-closed' ? 1 : 0
    : 0;
  // ADR-0045 S8 — the entry-side mirror, same derivation (status-derived,
  // never recommendations.length).
  const entryReadinessWarnings = report.entry_readiness
    ? report.entry_readiness.status === 'blocked'
      ? report.entry_readiness.states.length
      : report.entry_readiness.status === 'config-fail-closed' ? 1 : 0
    : 0;
  // ADR-0074 Decision 1 — one for a level that failed closed, one for an
  // invalid grant list; a raise the repository's file asked for is
  // informational (it is ignored by design).
  const interactiveContinueWarnings = report.interactive_continue
    ? (report.interactive_continue.status === 'config-fail-closed' ? 1 : 0)
      + (report.interactive_continue.grant_errors.length > 0 ? 1 : 0)
    : 0;
  if (report.report_scope === 'local_plan') {
    // settings-report-contract.md §3 — status is computed over evaluated
    // sections only. Probe-derived counters are null (never 0): a zero would
    // read as "evaluated and clean".
    return {
      scope: 'local_plan',
      status: settingWarnings > 0 || sessionWarnings > 0 || sessionReadinessWarnings > 0 || entryReadinessWarnings > 0 || interactiveContinueWarnings > 0 ? 'warning' : 'pass',
      planned_config_writes: writeCount,
      applied_config_targets: appliedCount,
      plugin_recommendations: null,
      setting_warnings: settingWarnings,
      session_warnings: sessionWarnings,
      session_readiness_warnings: sessionReadinessWarnings,
      entry_readiness_warnings: entryReadinessWarnings,
      interactive_continue_warnings: interactiveContinueWarnings,
      hook_warnings: null,
      hook_review_warnings: null,
      auth_warnings: null,
      plugin_cleanup_warnings: null,
      plugin_management_executed: null,
      plugin_management_failed: null,
    };
  }
  const missingCli = Object.values(report.clis).filter((cli) => cli.status !== 'available').length;
  const hookWarnings = (report.hook_settings?.recommendations ?? []).filter((rec) => rec.severity === 'warning').length;
  const authWarnings = Object.values(report.clis).filter((cli) => ['manual_required', 'manual_check'].includes(cli.auth_plan?.status)).length;
  const pluginManagementFailed = report.plugin_management.summary.failed;
  const pluginCleanupWarnings = (report.plugin_cleanup?.summary?.manual_required ?? 0)
    + (report.plugin_cleanup?.summary?.blocked ?? 0)
    + (report.plugin_cleanup?.summary?.failed ?? 0);
  const hookReviewWarnings = report.codex_hook_review?.requested && report.codex_hook_review.status !== 'attested' ? 1 : 0;
  return {
    scope: 'full',
    status: missingCli > 0 || settingWarnings > 0 || sessionWarnings > 0 || sessionReadinessWarnings > 0 || entryReadinessWarnings > 0 || interactiveContinueWarnings > 0 || hookWarnings > 0 || hookReviewWarnings > 0 || authWarnings > 0 || pluginManagementFailed > 0 || pluginCleanupWarnings > 0 ? 'warning' : 'pass',
    planned_config_writes: writeCount,
    applied_config_targets: appliedCount,
    plugin_recommendations: Object.values(report.plugins).reduce((sum, plugin) => sum + plugin.recommendations.length, 0),
    setting_warnings: settingWarnings,
    session_warnings: sessionWarnings,
    session_readiness_warnings: sessionReadinessWarnings,
    entry_readiness_warnings: entryReadinessWarnings,
    interactive_continue_warnings: interactiveContinueWarnings,
    hook_warnings: hookWarnings,
    hook_review_warnings: hookReviewWarnings,
    auth_warnings: authWarnings,
    plugin_cleanup_warnings: pluginCleanupWarnings,
    plugin_management_executed: report.plugin_management.summary.executed,
    plugin_management_failed: pluginManagementFailed,
  };
}

function collectCompanionSettingWarnings(companionSettings) {
  const warnings = [];
  for (const direction of Object.values(companionSettings.directions)) {
    warnings.push(...direction.effective.warnings);
  }
  return warnings;
}

export function formatText(report) {
  // settings-report-contract.md §4 — full-mode text stays byte-identical;
  // a narrowed report renders the scope
  // in the header, explicit probe/scope lines, a qualified overall line, and
  // one explicit "not evaluated" line per skipped section instead of its
  // normal body. An unqualified `pass` is never printed from a narrowed
  // report (full mode prints no overall line today, so nothing is removed).
  const narrowed = report.report_scope === 'local_plan';
  const NOT_EVALUATED_LINE = `- not evaluated (${report.host_cli_probes?.flag ?? '--skip-host-cli-probes'})`;
  const lines = [];
  lines.push(`runtime:settings ${report.runtime_version} (${formatSettingsMode(report)})`);
  lines.push(`repo: ${report.repo_root}`);
  lines.push(`dry-run: ${report.dry_run}`);
  if (narrowed) {
    lines.push('report scope: local_plan');
    lines.push(`host CLI probes: skipped by ${report.host_cli_probes?.flag ?? '--skip-host-cli-probes'}`);
    lines.push(`local plan: ${report.overall.status}`);
  }
  lines.push('');
  lines.push('Mutation Boundary');
  lines.push(`- writes: ${report.mutation_boundary.writes_allowed}`);
  for (const forbidden of report.mutation_boundary.forbidden) lines.push(`- forbidden: ${forbidden}`);
  lines.push('');
  lines.push('Host CLIs');
  if (narrowed) {
    lines.push(NOT_EVALUATED_LINE);
  } else {
    for (const name of ['claude', 'codex']) {
      const cli = report.clis[name];
      lines.push(`- ${name}: ${cli.status}; version=${cli.version.text || cli.version.status}; auth=${cli.auth?.status ?? 'unknown'}`);
      if (cli.recommendation) lines.push(`  recommendation: ${cli.recommendation}`);
      if (cli.install_plan?.status === 'manual_required') {
        lines.push(`  install-plan: ${cli.install_plan.status}; executable=${cli.install_plan.executable}; next-step=${cli.install_plan.next_step}`);
      }
      if (['manual_required', 'manual_check'].includes(cli.auth_plan?.status)) {
        lines.push(`  auth-plan: ${cli.auth_plan.status}; executable=${cli.auth_plan.executable}; command=${cli.auth_plan.command ?? 'n/a'}; next-step=${cli.auth_plan.next_step}`);
      }
    }
  }
  lines.push('');
  lines.push('Plugins');
  if (narrowed) lines.push(NOT_EVALUATED_LINE);
  else for (const name of PLUGIN_NAMES) {
    const plugin = report.plugins[name];
    const codexTmp = plugin.marketplace_cache?.codex_tmp_marketplace;
    lines.push(`- ${name}: ${plugin.status}; source=${plugin.source_version ?? 'n/a'}; codex-marketplace-cache=${codexTmp?.version ?? 'n/a'}; recommendations=${plugin.recommendations.length}`);
    for (const recommendation of plugin.recommendations) {
      const command = recommendation.command ? ` command=${recommendation.command}` : recommendation.held_command ? ` held-command=${recommendation.held_command}` : '';
      const executionStatus = recommendation.execution_status ? ` status=${recommendation.execution_status};` : '';
      lines.push(`  ${recommendation.host}: ${recommendation.action};${executionStatus} executed=${recommendation.executed};${command}`);
    }
  }
  lines.push('');
  lines.push('Plugin Management');
  if (narrowed) {
    lines.push(NOT_EVALUATED_LINE);
  } else {
  lines.push(`- mode: ${report.plugin_management.mode}; requested=${report.plugin_management.requested}; host-filter=${report.plugin_management.host_filter}; timeout-ms=${report.plugin_management.timeout_ms}`);
  if (report.plugin_command_surface?.claude) {
    const surface = report.plugin_command_surface.claude;
    lines.push(`- claude command surface: mode=${surface.mode}; install=${Boolean(surface.supports.install_plugin)}; update=${Boolean(surface.supports.update_plugin)}; uninstall=${Boolean(surface.supports.uninstall_plugin)}; list=${Boolean(surface.supports.list_plugin)}; materialization=${surface.materialization.status}`);
    if (surface.observed_surfaces) {
      lines.push(`  observed: cli-plugin=${surface.observed_surfaces.cli_plugin}; slash-plugin=${surface.observed_surfaces.slash_plugin}`);
    }
  }
  if (report.plugin_command_surface?.codex) {
    const surface = report.plugin_command_surface.codex;
    lines.push(`- codex command surface: mode=${surface.mode}; plugin-add=${Boolean(surface.supports.install_plugin)}; plugin-list=${Boolean(surface.supports.list_plugin)}; plugin-remove=${Boolean(surface.supports.remove_plugin)}; marketplace-add=${Boolean(surface.supports.marketplace_add)}; marketplace-list=${Boolean(surface.supports.marketplace_list)}; marketplace-upgrade=${Boolean(surface.supports.marketplace_upgrade)}; marketplace-remove=${Boolean(surface.supports.marketplace_remove)}; materialization=${surface.materialization.status}`);
  }
  lines.push(`- summary: planned=${report.plugin_management.summary.planned}; executed=${report.plugin_management.summary.executed}; failed=${report.plugin_management.summary.failed}; retryable-failed=${report.plugin_management.summary.failed_retryable}; non-retryable-failed=${report.plugin_management.summary.failed_non_retryable}; blocked=${report.plugin_management.summary.blocked}; manual=${report.plugin_management.summary.manual}; deduplicated=${report.plugin_management.summary.deduplicated}; skipped=${report.plugin_management.summary.skipped}`);
  for (const plan of report.plugin_management.plans) {
    // R2: a plan held on a busy host shows its command as held, not as one to run.
    const command = plan.command ? ` ${plan.held_by_pids ? 'held-command' : 'command'}=${plan.command}` : '';
    lines.push(`- ${plan.plugin}/${plan.host}: ${plan.action}; status=${plan.status}; executable=${plan.executable}; executed=${plan.executed};${command}`);
    if (plan.reason) lines.push(`  reason: ${plan.reason}`);
    if (plan.next_step) lines.push(`  next: ${plan.next_step}`);
    if (plan.result) {
      lines.push(`  result: ok=${plan.result.ok}; exit=${plan.result.exit_code ?? '<none>'}; stdout-bytes=${plan.result.stdout_bytes}; stderr-bytes=${plan.result.stderr_bytes}; timed-out=${plan.result.timed_out}; failure-type=${plan.result.failure_type ?? '<none>'}; retryable=${plan.result.retryable}`);
      if (plan.result.child_running) lines.push(`  still-running: pid=${plan.result.child_pid ?? '<unknown>'}`);
      if (plan.result.retry_after) lines.push(`  retry-after: ${plan.result.retry_after}`);
      if (plan.result.doctor_hint) lines.push(`  doctor: ${plan.result.doctor_hint}`);
    }
  }
  if (report.plugin_management.manual_followups?.length > 0) {
    lines.push('');
    lines.push('Manual Follow-ups');
    for (const followup of report.plugin_management.manual_followups) {
      lines.push(`- ${followup.id}: host=${followup.host}; status=${followup.status}`);
      lines.push(`  reason: ${followup.reason}`);
      lines.push(`  environment: ${followup.environment}`);
      for (const command of followup.commands ?? []) {
        lines.push(`  command: ${command}`);
      }
      for (const command of followup.held_commands ?? []) {
        lines.push(`  held-command: ${command}`);
      }
      lines.push(`  verify: ${followup.verify}`);
    }
  }
  }
  if (narrowed) {
    lines.push('');
    lines.push('Plugin Cleanup');
    lines.push(NOT_EVALUATED_LINE);
  } else if (report.plugin_cleanup?.plans?.length > 0) {
    lines.push('');
    lines.push('Plugin Cleanup');
    lines.push(`- mode: ${report.plugin_cleanup.mode}; requested=${report.plugin_cleanup.requested}; timeout-ms=${report.plugin_cleanup.timeout_ms}`);
    lines.push(`- summary: planned=${report.plugin_cleanup.summary.planned}; executable=${report.plugin_cleanup.summary.executable}; executed=${report.plugin_cleanup.summary.executed}; failed=${report.plugin_cleanup.summary.failed}; blocked=${report.plugin_cleanup.summary.blocked}; manual-required=${report.plugin_cleanup.summary.manual_required}`);
    for (const plan of report.plugin_cleanup.plans) {
      lines.push(`- ${plan.plugin}/${plan.host}: ${plan.action}; status=${plan.status}; executable=${plan.executable}; executed=${plan.executed}; ${plan.held_by_pids ? 'held-command' : 'command'}=${plan.command}`);
      if (plan.reason) lines.push(`  reason: ${plan.reason}`);
      lines.push(`  next: ${plan.next_step}`);
      if (plan.result) {
        lines.push(`  result: ok=${plan.result.ok}; exit=${plan.result.exit_code ?? '<none>'}; stdout-bytes=${plan.result.stdout_bytes}; stderr-bytes=${plan.result.stderr_bytes}; timed-out=${plan.result.timed_out}; failure-type=${plan.result.failure_type ?? '<none>'}; retryable=${plan.result.retryable}`);
        if (plan.result.child_running) lines.push(`  still-running: pid=${plan.result.child_pid ?? '<unknown>'}`);
        if (plan.result.retry_after) lines.push(`  retry-after: ${plan.result.retry_after}`);
        if (plan.result.doctor_hint) lines.push(`  doctor: ${plan.result.doctor_hint}`);
      }
    }
  }
  lines.push('');
  lines.push('Codex Plugin Hooks');
  if (narrowed) {
    lines.push(NOT_EVALUATED_LINE);
  } else {
  lines.push(`- status=${report.hook_settings.status}; bundled=${report.hook_settings.packaged_plugins.bundled.join(',') || 'none'}; manifest-exposed=${report.hook_settings.packaged_plugins.manifest_exposed.join(',') || 'none'}; default-file-only=${report.hook_settings.packaged_plugins.default_file_only.join(',') || 'none'}; command-warnings=${report.hook_settings.packaged_plugins.command_warnings.join(',') || 'none'}`);
  // Shared with doctor's renderer (S8a5) — one template, so the two surfaces cannot
  // describe the same machine differently.
  lines.push(...formatCodexHookStateLines(report.hook_settings.hook_state));
  const hookFlags = report.hook_settings.feature_flags ?? {};
  if (hookFlags.plugin_hooks_stage === 'removed') {
    lines.push('- plugin-hooks: removed on this Codex; plugin hooks load via generic [features].hooks (default on) + /hooks trust');
  } else {
    lines.push(`- plugin-hooks: legacy gate [features].plugin_hooks=${hookFlags.plugin_hooks ?? '<unknown>'}; runtime:settings does not write Codex host config (ADR-0035 §6) — enable it manually in ~/.codex/config.toml if needed, then review/trust with /hooks`);
  }
  for (const recommendation of report.hook_settings.recommendations) {
    const command = recommendation.command ? ` command=${recommendation.command}` : '';
    lines.push(`- ${recommendation.host}: ${recommendation.action}; executable=${recommendation.executable}; executed=${recommendation.executed};${command}`);
    lines.push(`  detail: ${recommendation.detail}`);
    if (recommendation.next_step) lines.push(`  next: ${recommendation.next_step}`);
  }
  }
  if (narrowed) {
    lines.push('');
    lines.push('Codex Hook Review');
    lines.push(NOT_EVALUATED_LINE);
  } else if (report.codex_hook_review) {
    const review = report.codex_hook_review;
    lines.push('');
    lines.push('Codex Hook Review');
    lines.push(`- mode=${review.mode}; requested=${review.requested}; status=${review.status}; attested=${review.attested}; command=${review.command}`);
    lines.push(`- bundled=${review.bundled_plugins.join(',') || 'none'}; plugin-hooks-enabled=${review.plugin_hooks_enabled}${review.plugin_hooks_stage === 'removed' ? ' (removed; generic [features].hooks gates plugin hooks)' : ''}; attested-at=${review.attested_at ?? '<none>'}`);
    if (Object.keys(review.plugin_versions ?? {}).length > 0) {
      lines.push(`- plugin-versions: ${Object.entries(review.plugin_versions).map(([name, version]) => `${name}@${version ?? 'unknown'}`).join(', ')}`);
    }
    for (const target of review.review_targets ?? []) {
      lines.push(`- review-target: ${target.plugin}@${target.version ?? 'unknown'}; origin=${target.origin ?? '<unknown>'}; manifest-exposed=${target.manifest_exposed}; path=${target.hooks_path ?? '<unknown>'}; events=${target.events.join(',') || 'none'}; handlers=${target.handler_count}; commands=${target.command_count}; command-platform=${target.command_platform ?? 'unknown'}; warnings=${target.command_warnings.join(',') || 'none'}`);
      for (const command of target.commands ?? []) {
        lines.push(`  hook-command: ${command}`);
      }
      lines.push(`  expected: ${target.expected_review}`);
    }
    if (review.requested && review.assertion) lines.push(`- assertion: ${review.assertion}`);
    if (review.requested && Array.isArray(review.limits)) {
      for (const limit of review.limits) lines.push(`- limit: ${limit}`);
    }
    if (review.reason) lines.push(`- next: ${review.reason}`);
  }
  if (report.artifacts?.settings_execution) {
    const artifact = report.artifacts.settings_execution;
    lines.push('');
    lines.push('Execution Artifact');
    lines.push(`- written: ${artifact.written}; run-id=${artifact.run_id ?? '<none>'}`);
    if (artifact.report_pointer) lines.push(`- report: ${artifact.report_pointer}`);
    if (artifact.latest_pointer) lines.push(`- latest: ${artifact.latest_pointer}`);
  }
  lines.push('');
  lines.push('Config Proposals');
  for (const target of report.config.targets) {
    lines.push(`- ${target.kind}: ${target.path}${target.resolved_path ? ` (resolves to ${target.resolved_path})` : ''}; ${target.status}; selected=${target.selected}; writes=${target.planned_writes.length}; applied=${target.applied}${typeof target.removed_lines === 'number' ? `; removed_lines=${target.removed_lines}` : ''}`);
    for (const write of target.planned_writes) {
      // A removal renders as `-> <removed>`, not `-> null`: "the key is gone" and
      // "the key holds null" are different states, and the text surface was the
      // one that could not tell them apart (cross-host review, MINOR).
      lines.push(`  ${write.op}: ${write.key} ${write.before ?? '<unset>'} -> ${write.op === 'remove' ? '<removed>' : write.after}`);
    }
    if (target.planned_writes.length === 0) lines.push(`  note: ${target.message}`);
  }
  lines.push('');
  lines.push('Companion Model / Effort');
  for (const key of ['claude_to_codex', 'codex_to_claude']) {
    const direction = report.companion_settings.directions[key];
    lines.push(`- ${direction.label}: ${direction.config_keys.model}/${direction.config_keys.effort}; proposed model=${direction.proposed.model ?? '<none>'}; effort=${direction.proposed.effort ?? '<none>'}`);
    lines.push(`  effective-${direction.effective.mode}: model=${direction.effective.model.value ?? '<host-default>'} (${direction.effective.model.source}); effort=${direction.effective.effort.value ?? '<host-default>'} (${direction.effective.effort.source})`);
    for (const warning of direction.effective.warnings) lines.push(`  warning: ${warning}`);
  }
  if (report.session_settings) {
    lines.push('');
    lines.push(`Session capture (ADR-0044 §3, effective-${report.session_settings.effective_mode})`);
    for (const key of report.session_settings.config_keys) {
      const entry = report.session_settings.keys[key];
      const rendered = entry.value !== null
        ? `${entry.value} (${entry.source})`
        : entry.default !== null
          ? `<shipped default: ${entry.default}>`
          : '<unset>';
      lines.push(`- ${key}: ${rendered}${entry.user_scope_only ? ` [user-scope-only; env ${entry.env_override} > user-global > default]` : ''}`);
      if (entry.observed_effective_value !== undefined) {
        lines.push(`  observed effective (loader): ${entry.observed_effective_value ?? '<fail-closed>'} (${entry.observed_source})`);
      }
      if (entry.warning) lines.push(`  warning: ${entry.warning}`);
    }
  }
  if (report.session_readiness) {
    const readiness = report.session_readiness;
    lines.push('');
    // observed-current: this section rereads the on-disk config; the
    // projected desired-config plan renders above as `session_settings`.
    lines.push(`Session capture readiness (session-capture-contract.md §13, observed-current, ${readiness.status})`);
    lines.push(`- gate: session_capture=${readiness.gate.value ?? '<fail-closed>'}; safe-mode=${readiness.safe_mode.active}`);
    if (readiness.status !== 'off' && readiness.status !== 'config-fail-closed') {
      lines.push(`- attention: installed=${readiness.attention.installed}; version=${readiness.attention.version ?? '<none>'}; enablement=${readiness.attention.enablement}`);
      lines.push(`- publisher-floor: declared=${readiness.publisher_floor.declared}; floor=${readiness.publisher_floor.floor ?? '<none>'}; runtime=${readiness.publisher_floor.runtime_version ?? '<unknown>'}; satisfied=${readiness.publisher_floor.satisfied ?? '<n/a>'}`);
    }
    for (const recommendation of readiness.recommendations) {
      lines.push(`- ${recommendation.state}: ${recommendation.detail}`);
      lines.push(`  next: ${recommendation.next_step}`);
    }
  }
  if (report.entry_readiness) {
    const readiness = report.entry_readiness;
    lines.push('');
    // ADR-0045 S8 — the entry-side hook-chain mirror. `off` diagnoses the
    // HOOK emission chain only; cli/dashboard surfaces always compute.
    lines.push(`Entry brief readiness (session-capture-contract.md §18, observed-current, ${readiness.status})`);
    lines.push(`- gate: entry_brief=${readiness.gate.value ?? '<fail-closed>'}; entry_brief_empty=${readiness.gate.empty_value ?? '<fail-closed>'}; safe-mode=${readiness.safe_mode.active}${readiness.gate.ignored_repo_keys.length > 0 ? `; ignored-repo-keys=${readiness.gate.ignored_repo_keys.join(',')}` : ''}`);
    if (readiness.status !== 'off' && readiness.status !== 'config-fail-closed') {
      lines.push(`- attention: installed=${readiness.attention.installed}; version=${readiness.attention.version ?? '<none>'}; enablement=${readiness.attention.enablement}`);
      lines.push(`- entry-floor: declared=${readiness.entry_floor.declared}; floor=${readiness.entry_floor.floor ?? '<none>'}; runtime=${readiness.entry_floor.runtime_version ?? '<unknown>'}; satisfied=${readiness.entry_floor.satisfied ?? '<n/a>'}`);
      lines.push(`- entry-executor: probed=${readiness.entry_executor.probed}; present=${readiness.entry_executor.present ?? '<unverified>'}; cached-runtime=${readiness.entry_executor.runtime_version ?? '<none>'}`);
    }
    for (const recommendation of readiness.recommendations) {
      lines.push(`- ${recommendation.state}: ${recommendation.detail}`);
      lines.push(`  next: ${recommendation.next_step}`);
    }
  }
  if (report.interactive_continue) {
    const view = report.interactive_continue;
    lines.push('');
    lines.push(`Interactive continuation (ADR-0074, observed-current, read-only, ${view.status})`);
    lines.push(`- level: ${view.level} (${view.reason}); user=${view.user_level ?? '<unset>'}; repo=${view.repo_level ?? '<unset>'}; unset=${view.unset_level}${view.repo_raise_ignored ? '; the repository file asks for a higher level, which is ignored' : ''}`);
    lines.push(`- land grants (user-global only): ${view.grants.length > 0 ? view.grants.join(', ') : '<none>'}${view.ignored_repo_keys.length > 0 ? `; ignored-repo-keys=${view.ignored_repo_keys.join(',')}` : ''}`);
    for (const error of [...view.errors, ...view.grant_errors]) lines.push(`- fail-closed: ${error}`);
    lines.push(`- a checkout's grant is decided at each remote write: ${view.grant_check}`);
  }
  lines.push('');
  lines.push('Limits');
  for (const limit of report.limits) lines.push(`- ${limit}`);
  return `${lines.join('\n')}\n`;
}

/**
 * ADR-0074 Decision 1 — the read-only interactive_continue view: the loader's
 * result, the grants as host/owner/name, and the command that decides a
 * checkout's grant (which also needs the gh repository the write binds, so the
 * view itself names no checkout verdict).
 */
function buildInteractiveContinueView({ repoRoot, homeDir, env }) {
  // The checkout's root found without git (settings spawns nothing here): the
  // nearest .git marker above repoRoot, so a run from a subdirectory reads the
  // repository's own file as the grant resolver does. Where git would resolve
  // another root (core.worktree, GIT_DIR), `interactive-continue.mjs level`
  // is the authority.
  const checkout = resolveRepoRoot({ cwd: repoRoot }) ?? repoRoot;
  const config = loadInteractiveContinueConfig({ repoRoot: checkout, homeDir, env });
  return {
    checkout,
    status: config.ok ? config.level : 'config-fail-closed',
    observed: 'observed-current',
    writes: 'none',
    level: config.level,
    reason: config.reason,
    user_level: config.user_level,
    repo_level: config.repo_level,
    unset_level: config.unset_level,
    repo_raise_ignored: config.repo_raise_ignored,
    grants: config.grants.map((g) => `${g.host}/${g.owner}/${g.name}`),
    grant_errors: config.grant_errors,
    ignored_repo_keys: config.ignored_repo_keys,
    errors: config.errors,
    grant_check: 'node <runtime>/scripts/interactive-continue.mjs grant --repo-root <checkout> --gh-repo <host/owner/name>',
  };
}

function formatSettingsMode(report) {
  const modes = [];
  if (report.report_scope === 'local_plan') modes.push('local-plan');
  if (report.config_apply) modes.push('config-apply');
  if (report.execute_plugin_management) modes.push('plugin-management');
  if (report.execute_plugin_cleanup) modes.push('plugin-cleanup');
  if (report.attest_codex_hook_review) modes.push('codex-hook-review');
  return modes.length > 0 ? modes.join('+') : 'dry-run';
}

async function readTextIfExists(path) {
  try {
    const text = await readFile(path, 'utf8');
    return { ok: true, path, text };
  } catch (err) {
    return { ok: false, path, reason: err.code ?? err.message };
  }
}

// Atomic write (sibling temp + same-directory rename). The write-ahead
// settings-execution record (machine-bootstrap-contract.md §1.5) is re-written
// after every H2 action; a torn half-write must never be readable as a
// nonterminal record, so each write lands atomically. rename(2) within one
// directory is atomic on POSIX.
async function writeJson(path, value) {
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(tmp, path);
}

function validateSettingsRunId(runId) {
  if (!SETTINGS_RUN_ID_RE.test(runId)) {
    throw new Error('Invalid --run-id; expected settings-YYYYMMDDTHHMMSSZ-abcdef');
  }
  return runId;
}

function validatePlanHash(value) {
  if (!/^[0-9a-f]{64}$/.test(value)) {
    throw new Error('Invalid --expected-plan-hash; expected a 64-char sha256 hex digest');
  }
  return value;
}

function makeSettingsRunId(now) {
  const stamp = toIso(now).replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `settings-${stamp}-${randomBytes(3).toString('hex')}`;
}

function toIso(value) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function settingsArtifactRoot(repoRoot) {
  return resolve(repoRoot, '.agentic-plugins', 'runs', 'settings');
}

function settingsRunDir(repoRoot, runId) {
  return resolve(settingsArtifactRoot(repoRoot), validateSettingsRunId(runId));
}

function settingsArtifactFile(repoRoot, runId) {
  return resolve(settingsRunDir(repoRoot, runId), 'settings.json');
}

async function assertInside(root, candidate) {
  const rootPath = resolve(root);
  const candidatePath = resolve(candidate);
  const rel = relative(rootPath, candidatePath);
  if (rel.startsWith('..') || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new Error(`Artifact path escapes settings root: ${candidate}`);
  }
}

function pointer(repoRoot, path) {
  const rel = relative(repoRoot, path).split(sep).join('/');
  return rel || basename(path);
}

function usage() {
  return [
    'Usage: settings.mjs [--repo-root <path>] [--format text|json] [--host auto|claude|codex]',
    '  [--target repo|user|both] [--model <id>] [--effort <level>]',
    '  [--claude-model <id>] [--claude-effort <level>] [--codex-model <id>] [--codex-effort <level>]',
    '  [--session-capture off|stop-hook] [--entry-brief off|startup] [--entry-brief-empty silent|report] [--model-effort-fallback host-native]',
    '  [--claude-context-window-tokens <n>]',
    '    (entry-brief keys are user-scope-only per ADR-0045 §7: the repo target refuses them; effective value resolves env > user-global > default)',
    '  [--autopilot-model <id>] [--autopilot-effort <level>]',
    '  [--autopilot-investigate-model <id>] [--autopilot-investigate-effort <level>] [--autopilot-frame-model <id>] [--autopilot-frame-effort <level>] [--autopilot-decide-model <id>] [--autopilot-decide-effort <level>]',
    '  [--autopilot-compose-model <id>] [--autopilot-compose-effort <level>] [--autopilot-critique-model <id>] [--autopilot-critique-effort <level>] [--autopilot-refine-model <id>] [--autopilot-refine-effort <level>]',
    '  [--autopilot-commit-model <id>] [--autopilot-commit-effort <level>] [--autopilot-done-model <id>] [--autopilot-done-effort <level>] [--autopilot-finalize-model <id>] [--autopilot-finalize-effort <level>]',
    '    (ADR-0071: the model/effort of an autopilot run\'s workers, every step or one step; validated, read once when a run starts)',
    '  [--unset <key>[,<key>...]]  (REMOVE a runtime config key from the selected layer(s) — the only way back to an unset posture,',
    '    e.g. a declared model_effort_fallback. Removal is not user-scope-filtered: deleting a key can never activate one.)',
    '  [--apply] [--attest-codex-hook-review] [--execute-plugin-management] [--execute-plugin-cleanup] [--plugin-management-host all|claude|codex] [--plugin-management-timeout-ms <n>]',
    '  [--run-id <settings-run-id>]',
    '  [--expected-plan-hash <sha256>]  (§1.6 drift guard: refuse plugin-management/cleanup execution unless the freshly recomputed plan hash matches)',
    '  [--skip-host-cli-probes]  (probe-free local plan: no runDoctor / host-CLI subprocess probes; rejects --execute-*, --attest-codex-hook-review, --plugin-management-*, --run-id, --expected-plan-hash; --apply stays allowed)',
    '',
  ].join('\n');
}

// Every config key maps to a CLI flag by the same kebab-case rule
// (claude_model -> --claude-model, session_capture -> --session-capture), so the
// flag surface derives from CONFIG_KEYS instead of re-enumerating one
// else-if branch per key.
const CONFIG_FLAG_TO_KEY = Object.fromEntries(
  CONFIG_KEYS.map((key) => [`--${key.replace(/_/g, '-')}`, key]),
);

// The refusal both `--unset` gates share. ADR-0064 retired the `notify_*`
// keys, so `--unset notify_kinds` is refused like any unknown key, and a
// leftover line cannot be removed this way: the remover deletes only lines the
// reader takes as a known key, the same scan that makes the line inert
// (Decision 9). The refusal says that instead of reading as a typo, and points
// at the manual edit the owner's cleanup runbook already owns.
function unknownUnsetKeyMessage(surface, key) {
  const refusal = `${surface} names '${key}', which is not a runtime config key (known: ${CONFIG_KEYS.join(', ')})`;
  if (!key.startsWith('notify_')) return refusal;
  return `${refusal}. ADR-0064 retired the notify_* keys: a leftover line is inert, and --unset removes only keys the runtime reads, so delete the line from the config file by hand if you want it gone.`;
}

export function parseArgs(argv) {
  const opts = {
    repoRoot: process.cwd(),
    format: 'text',
    host: 'auto',
    target: 'both',
    apply: false,
    executePluginManagement: false,
    executePluginCleanup: false,
    attestCodexHookReview: false,
    // Absent (undefined) until the flag is actually passed — runSettings'
    // probe-free conflict gate keys on presence, and value-comparison would
    // erase `--plugin-management-host all` (settings-report-contract.md §1).
    pluginManagementHost: undefined,
    pluginManagementTimeoutMs: undefined,
    skipHostCliProbes: false,
    runId: null,
    expectedPlanHash: null,
    desired: {},
    // §Config removal — the keys to DELETE. A separate list rather than a
    // sentinel value inside `desired`: `normalizeDesiredConfig` drops null and
    // empty by design (an empty value is not a value), so "remove this key"
    // has no expressible encoding there and never had one.
    unset: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--repo-root') {
      opts.repoRoot = requireValue(argv, ++i, arg);
    } else if (arg === '--format') {
      opts.format = requireValue(argv, ++i, arg);
      if (!['text', 'json'].includes(opts.format)) throw new Error('--format must be text or json');
    } else if (arg === '--host') {
      opts.host = requireValue(argv, ++i, arg);
      if (!['auto', 'claude', 'codex'].includes(opts.host)) throw new Error('--host must be auto, claude, or codex');
    } else if (arg === '--target') {
      opts.target = requireValue(argv, ++i, arg);
      if (!TARGETS.has(opts.target)) throw new Error('--target must be repo, user, or both');
    } else if (arg === '--apply') {
      opts.apply = true;
    } else if (arg === '--attest-codex-hook-review') {
      opts.attestCodexHookReview = true;
    } else if (arg === '--execute-plugin-management') {
      opts.executePluginManagement = true;
    } else if (arg === '--execute-plugin-cleanup') {
      opts.executePluginCleanup = true;
    } else if (arg === '--plugin-management-host') {
      opts.pluginManagementHost = requireValue(argv, ++i, arg);
      if (!PLUGIN_MANAGEMENT_HOSTS.has(opts.pluginManagementHost)) throw new Error('--plugin-management-host must be all, claude, or codex');
    } else if (arg === '--plugin-management-timeout-ms') {
      opts.pluginManagementTimeoutMs = parsePositiveInt(requireValue(argv, ++i, arg), arg);
    } else if (arg === '--skip-host-cli-probes') {
      opts.skipHostCliProbes = true;
    } else if (arg === '--run-id') {
      opts.runId = validateSettingsRunId(requireValue(argv, ++i, arg));
    } else if (arg === '--expected-plan-hash') {
      opts.expectedPlanHash = validatePlanHash(requireValue(argv, ++i, arg));
    } else if (arg === '--unset') {
      for (const raw of requireValue(argv, ++i, arg).split(',')) {
        const key = normalizeConfigKey(raw.trim());
        if (!key) continue;
        if (!CONFIG_KEYS.includes(key)) throw new Error(unknownUnsetKeyMessage('--unset', key));
        if (!opts.unset.includes(key)) opts.unset.push(key);
      }
      if (opts.unset.length === 0) throw new Error('--unset requires at least one config key');
    } else if (CONFIG_FLAG_TO_KEY[arg]) {
      opts.desired[CONFIG_FLAG_TO_KEY[arg]] = requireValue(argv, ++i, arg);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  opts.desired = normalizeDesiredConfig(opts.desired);
  // A key cannot be both written and removed in one invocation. Silently letting
  // one win would make the outcome depend on which stage ran last, which is the
  // one thing a config writer must never be.
  const contradictory = opts.unset.filter((key) => Object.hasOwn(opts.desired, key));
  if (contradictory.length > 0) {
    throw new Error(`--unset and a value flag both name ${contradictory.join(', ')}; a key is either written or removed, never both in one invocation`);
  }
  return opts;
}

function parsePositiveInt(value, flag) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${flag} must be a positive integer`);
  return parsed;
}

function requireValue(argv, index, flag) {
  const value = argv[index];
  if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
  return value;
}

// Returns the exit code; nothing runs after help or a refusal.
async function main() {
  let opts;
  try {
    opts = parseArgs(expandArgsFile(process.argv.slice(2)));
  } catch (err) {
    process.stderr.write(`${err.message}\n${usage()}`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(usage());
    return 0;
  }
  try {
    await access(opts.repoRoot, fsConstants.R_OK);
  } catch (err) {
    process.stderr.write(`repo root is not readable: ${err.message}\n`);
    return 2;
  }
  // The run's mutating commands still running after their timeout and grace
  // (runSettings fills the list). On every path out, the report or a failure
  // after one started, the CLI reads their output until they exit before
  // exiting itself: exiting first closes the read end of their pipes, and the
  // command's next write fails (EPIPE), cutting a plugin install or uninstall
  // short at an arbitrary point.
  const stillRunningCommands = [];
  let code = 0;
  try {
    const report = await runSettings({ ...opts, stillRunningCommands });
    ignoreOutputErrorsWhileWaiting(stillRunningCommands);
    if (opts.format === 'json') {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(formatText(report));
    }
  } catch (err) {
    ignoreOutputErrorsWhileWaiting(stillRunningCommands);
    process.stderr.write(`runtime:settings failed: ${err.stack ?? err.message}\n`);
    code = 1;
  }
  if (stillRunningCommands.length > 0) {
    const pids = stillRunningCommands.map(({ pid }) => (Number.isSafeInteger(pid) ? `pid ${pid}` : 'a command')).join(', ');
    process.stderr.write(`runtime:settings: waiting for ${pids} to exit: a timed-out plugin command still running is not cut short\n`);
    await Promise.all(stillRunningCommands.map(({ closed }) => closed));
  }
  return code;
}

// A reader that closes stdout or stderr must not end the CLI while a mutating
// command it waits for is still running: an unhandled EPIPE would exit and cut
// the command short. Output errors are dropped from here on; exitAfterFlush
// adds its own listener after the wait.
function ignoreOutputErrorsWhileWaiting(stillRunningCommands) {
  if (stillRunningCommands.length === 0) return;
  for (const stream of [process.stdout, process.stderr]) {
    if (!stream.listeners('error').includes(ignoreOutputError)) stream.on('error', ignoreOutputError);
  }
}

function ignoreOutputError() {}

// Ends through exitAfterFlush (R2): `process.exit` right after a write cut it
// short on a pipe (a usage error echoing a long argument arrived as its first
// 64 KiB). Every config, journal and attestation write is awaited before
// runSettings resolves. A plugin-management or cleanup child that outlived its
// timeout and grace is reported as still running (classifyPluginManagementFailure,
// `timeout_child_running`), its host gets no further command, and main waits
// for it after the report or a failure (stillRunningCommands); read-only
// probes are not waited for.
if (isCliEntry(import.meta.url)) {
  main().then(
    (code) => exitAfterFlush(code),
    (err) => {
      process.stderr.write(`runtime:settings failed: ${err.stack ?? err.message}\n`);
      exitAfterFlush(1);
    },
  );
}
