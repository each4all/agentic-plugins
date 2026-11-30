#!/usr/bin/env node
// plugins/runtime/scripts/doctor.mjs
//
// ADR-0024 first implementation: read-only runtime/operator diagnosis.
// This script deliberately observes and reports. It does not install plugins,
// authenticate hosts, mutate config, sweep ledgers, or execute peer agents
// unless a named, explicit executor flag is supplied.

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { access, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { RUNTIME_VERSION } from './version.mjs';
import { sanitizeValue } from './lib/sanitize.mjs';
import { inspectInstalledReceivers } from './lib/receiver-inventory.mjs';
import {
  artifactTimestampMs,
  inspectConsensusRuns,
  inspectRuntimeArtifactInventory,
  inspectWorkflowNamespace,
  pointer,
  readJsonIfExists,
  readBytesIfExists,
  readTextIfExists,
  runIdTimestampMs,
  safeCount,
} from './lib/state-readers.mjs';
import { resolvePeerExecutionContext } from './lib/peer-execution-context.mjs';
import {
  planRetention,
  projectRetentionAttention,
  reconcileRetentionAttention,
} from './lib/retention-planner.mjs';
import { assessEntryBriefReadiness, assessSessionCaptureReadiness, claudePluginListEnablement } from './lib/session-readiness.mjs';
// The single version authority shared with the settings producer (S8a4 §SCOPE-2): the
// currency mirror MUST parse the Codex CLI version and resolve plugin versions through the
// same leaf, or a freshly recorded attestation reads stale on the machine that wrote it.
import { parseCodexCliVersion, resolveCodexInstalledVersionFromMatrix } from './lib/codex-attestation-versions.mjs';
import {
  PLUGIN_NAMES,
  probeMachineHostState,
  resolveCodexHome,
  resolveCodexInstallState,
  summarizeManifestHookField,
  manifestHooksFileSummary,
  hooksFileSummary,
  normalizeCodexHookStatePath,
  normalizeCodexHookStateEvent,
  parseCodexHookStateConfigToml,
} from './lib/machine-probe.mjs';
import { semverCompare } from './lib/semver.mjs';
import { parseCodexCatalogTarget, selectInstalledCacheDir } from './lib/codex-install-identity.mjs';
import { expandArgsFile } from './lib/args-file.mjs';
import { exitAfterFlush } from './lib/exit-after-flush.mjs';
import { isCliEntry } from './lib/cli-entry.mjs';
import { callerHostOf, hostTrees, realOrResolvedPath, rootOwnership, selfPathOf } from './lib/caller-host.mjs';
import { isHostCli, resolveHostLaunch, unresolvedLaunchResult } from './lib/host-cli-launch.mjs';

export { RUNTIME_VERSION };

export { CONTRACT_COMPATIBLE_MAJOR } from './lib/peer-execution-context.mjs';
// PLUGIN_NAMES and the pure Codex hook-config parser now live in the machine probe
// (their single source of truth); re-exported here to preserve doctor's public surface
// (settings.mjs / tests import PLUGIN_NAMES from doctor).
export { PLUGIN_NAMES, parseCodexHookStateConfigToml };
export { TERMINAL_PEER_RUN_STATUSES, VALID_PEER_RUN_STATUSES } from './lib/state-readers.mjs';

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_STALE_GRACE_MS = 60000;
const DEFAULT_DEEP_PEER_SMOKE_TIMEOUT_MS = 120000;
const DEFAULT_PERMISSION_PROOF_TIMEOUT_MS = 120000;
const DEFAULT_WORKFLOW_CONTINUATION_PROOF_TIMEOUT_MS = 120000;
const DEFAULT_ARTIFACT_RETENTION_CAP = 20;
const DEFAULT_ARTIFACT_RETENTION_MAX_BYTES = 50 * 1024 * 1024;
const SETTINGS_RUN_ID_RE = /^settings-\d{8}T\d{6}Z-[0-9a-f]{6}$/;
// Nonterminal write-ahead settings-execution statuses (machine-bootstrap-contract.md
// §1.5). Defined locally, not imported from settings.mjs, because settings.mjs
// imports FROM doctor.mjs — the dependency runs one way only.
const SETTINGS_EXECUTION_NONTERMINAL_STATUSES = new Set(['planned', 'in-progress']);
const DOCTOR_RUN_ID_RE = /^doctor-\d{8}T\d{6}Z-[0-9a-f]{6}$/;
// ADR-0056 §Decision 5 — both doctor families bump because the inner report LOSES
// `host_parity_assurance` and its `experience_parity` denominator changes. A
// removal is not an additive change, so the version has to move.
//
// ⚠ THE DUAL READER SHIPS IN THE SAME RELEASE AS THE PRODUCER — not before, not
// after, and this is the one sequencing rule in the whole removal that cannot be
// deferred. `isDoctorArtifact` gates `inspectDoctorRuns`, which scans EVERY
// retained run; a rejected artifact increments `malformed`, and
// `status: malformed > 0 ? 'blocked' : …` means no fresh proof ever clears it.
// Measured on the retained corpus when this was last considered: bumping the
// inner report alone moved `doctor_runs` from `available malformed=0` to
// `blocked malformed=70`. So the READABLE lists below are the load-bearing half,
// and the producer constants are only their newest members.
const DOCTOR_ARTIFACT_SCHEMA_VERSION = 'runtime-doctor-artifact-1.4';
const DOCTOR_REPORT_SCHEMA_VERSION = 'runtime-doctor-1.4';
// ⚠ MATCHED PAIRS, NOT TWO INDEPENDENT ALLOWLISTS. The outer artifact and the
// inner report bump together, so exactly two tuples were ever written. Checking
// each half against its own list would additionally admit `(artifact-1.1,
// report-1.0)` and `(artifact-1.0, report-1.1)` — shapes no producer can emit,
// which makes them corrupt or hand-edited artifacts, and this reader's whole job
// is refusing those (cross-host review of the removal).
const READABLE_DOCTOR_SCHEMA_PAIRS = Object.freeze([
  Object.freeze({ artifact: 'runtime-doctor-artifact-1.0', report: 'runtime-doctor-1.0' }),
  Object.freeze({ artifact: 'runtime-doctor-artifact-1.1', report: 'runtime-doctor-1.1' }),
  // 1.2 — ADR-0057 §Decision 11 dropped the `permission_diagnosis` section with the
  // advisor. A non-additive field DELETION, so the pair bumps: a 1.1 reader meeting a
  // 1.2 report would find the field absent, and the version is what says why.
  Object.freeze({ artifact: 'runtime-doctor-artifact-1.2', report: 'runtime-doctor-1.2' }),
  // 1.3 — ADR-0060 removed host-version tracking, and the report lost
  // `host_parity_baseline` and `compat_runs` with it; `experience_parity` moved to
  // 1.2 as well. Another non-additive deletion, so the pair bumps again. The
  // sections an older retained artifact still carries are left unread: nothing
  // here projects a recorded baseline verdict as history, because nothing
  // consumes one any more (ADR-0060 §Decision 6).
  //
  // ⚠ THE SAME-RELEASE RULE PROTECTS ONE DIRECTION ONLY. It makes this reader
  // accept every older artifact; it cannot make an OLDER installed reader accept
  // this one. Both hosts read the same `.agentic-plugins/runs/doctor/`, so a 1.3
  // proof recorded on one host while the other still runs the previous runtime
  // makes that host's doctor count it `malformed` and its dashboard report the
  // doctor row blocked (measured 2026-09-28 against the 1.2 dashboard reader)
  // until that host is updated too. Install on both hosts, then record.
  Object.freeze({ artifact: 'runtime-doctor-artifact-1.3', report: 'runtime-doctor-1.3' }),
  // 1.4 — ADR-0064 removed notification and egress, and the report lost
  // `egress_ack_proof` and the Codex notify shuttle and chain receiver kinds
  // (slice R4n2). Its Decision 7 makes this ONE bump for one runtime release:
  // slice R4s removed `sandbox_permission_probe` and the per-direction
  // `sandbox_permission` members (Decision 4) under the same pair, before that
  // release, rather than moving it again. The same-release warning on 1.3 above
  // applies: on a partially upgraded host pair, the host still on an older
  // runtime counts a 1.4 artifact `malformed`, and its dashboard reports the
  // doctor row blocked, until that host installs the release too.
  Object.freeze({ artifact: 'runtime-doctor-artifact-1.4', report: 'runtime-doctor-1.4' }),
]);
function isReadableDoctorSchemaPair(artifactSchema, reportSchema) {
  return READABLE_DOCTOR_SCHEMA_PAIRS.some((pair) => pair.artifact === artifactSchema && pair.report === reportSchema);
}
const DOCTOR_LATEST_SCHEMA_VERSION = 'runtime-doctor-latest-1.0';

export async function runDoctor({
  repoRoot = process.cwd(),
  homeDir = homedir(),
  env = process.env,
  now = new Date(),
  runner = runCommand,
  format = 'text',
  host = 'auto',
  explicitModel = null,
  explicitEffort = null,
  deepPeerSmoke = false,
  executeDeepPeerSmoke = false,
  deepPeerSmokeTimeoutMs = DEFAULT_DEEP_PEER_SMOKE_TIMEOUT_MS,
  permissionProof = false,
  executePermissionProof = false,
  permissionProofTimeoutMs = DEFAULT_PERMISSION_PROOF_TIMEOUT_MS,
  workflowContinuationProof = false,
  executeWorkflowContinuationProof = false,
  workflowContinuationProofTimeoutMs = DEFAULT_WORKFLOW_CONTINUATION_PROOF_TIMEOUT_MS,
  artifactInventory = false,
  artifactRetentionCap = DEFAULT_ARTIFACT_RETENTION_CAP,
  artifactMaxBytes = DEFAULT_ARTIFACT_RETENTION_MAX_BYTES,
  recordArtifact = false,
  strict = false,
  runId = null,
} = {}) {
  if (executeDeepPeerSmoke && !deepPeerSmoke) {
    throw new Error('--execute-deep-peer-smoke requires --deep-peer-smoke');
  }
  if (executePermissionProof && !permissionProof) {
    throw new Error('--execute-permission-proof requires --permission-proof');
  }
  if (executeWorkflowContinuationProof && !workflowContinuationProof) {
    throw new Error('--execute-workflow-continuation-proof requires --workflow-continuation-proof');
  }
  const resolvedRepoRoot = resolve(repoRoot);
  const resolvedHomeDir = resolve(homeDir);
  const startedAt = now.toISOString();

  // The probes run in the environment doctor was given. The egress-credential scrub
  // that stood here went with egress (ADR-0064 Decision 1); Decision 9 states what
  // that leaves on a machine whose shell still injects the credential.
  const resolvedCodexHome = resolveCodexHome(env, resolvedHomeDir);

  // The MACHINE half — host CLI presence/auth/feature-surface, installed rows, plugin
  // cache, observed Codex hook config — comes from the ONE machine probe so a machine
  // answer never depends on the repo (machine-bootstrap-contract.md §1.1). The probe runs
  // host CLIs in a NEUTRAL cwd (never resolvedRepoRoot), honors $CODEX_HOME, keeps raw
  // stdout internal, and bounds each probe by the doctor timeout.
  const machine = await probeMachineHostState({
    homeDir: resolvedHomeDir,
    codexHome: resolvedCodexHome,
    env,
    cwd: tmpdir(),
    runner,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    readSnapshotDate: true,
  });
  const { claude, codex, caches, claudePluginList, claudePluginListEvidence, codexPluginList, marketplaceRegistration, codexInstallIdentity } = machine;

  // The REPO half stays here: source manifests + catalogs enrich the machine facts into
  // the plugin matrix.
  const source = await inspectSourcePluginState(resolvedRepoRoot);
  const catalogs = await inspectCatalogs(resolvedRepoRoot);
  const plugins = buildPluginMatrix({ source, catalogs, caches, claudePluginList, claudePluginListEvidence, codexPluginList, codexInstallIdentity });
  const codexInstallSummary = summarizeCodexInstallIdentity({ codexInstallIdentity, plugins });
  const codexPluginHooks = await buildCodexPluginHookReport({
    codex,
    plugins,
    observedCodexHookConfig: machine.codexHookConfig,
  });
  const hostParity = buildHostParity({ claude, codex, plugins, claudePluginList, codexPluginList, codexPluginHooks, codexInstallSummary });
  // ADR-0060 — no host-version verdict. The observed `claude --version` /
  // `codex --version` text stays in `clis`, reported as a fact; nothing here
  // compares it against a remembered pair any more.
  const settingsRuns = await inspectSettingsRuns({
    repoRoot: resolvedRepoRoot,
    // The currency mirror needs the SAME inputs the producer bound against: the strictly
    // parsed Codex CLI version and the plugin matrix (§SCOPE-2/§SCOPE-3, S8a4).
    codexPluginHooks,
    plugins,
    codexCliVersion: parseCodexCliVersion(codex.version?.text ?? null),
  });
  const pluginCommandSurface = buildPluginCommandSurface({ claude, codex, plugins, hostParity, codexPluginHooks, settingsRuns, marketplaceRegistration });
  // The same two filesystem-only inspectors as before, now behind the seam that
  // consensus.mjs shares. They hold no mutable state and write nothing, so resolving
  // them together is safe; `report.companions` / `report.model_effort` are unchanged.
  const { companions: companion, model_effort: modelEffort } = await resolvePeerExecutionContext({
    repoRoot: resolvedRepoRoot,
    homeDir: resolvedHomeDir,
    codexHome: resolvedCodexHome,
    // The seam reads no env, so the development override is threaded in, as
    // CODEX_HOME is (ADR-0061 §Decision 3).
    companionsOverride: env.AGENTIC_COMPANIONS_ROOT ?? null,
    explicitModel,
    explicitEffort,
  });
  const ledgers = await inspectWorkflowLedgers({
    repoRoot: resolvedRepoRoot,
    now,
    staleGraceMs: parseNonNegativeInt(env.PEER_RUN_STALE_GRACE_MS, DEFAULT_STALE_GRACE_MS),
  });
  const consensusRuns = await inspectConsensusRuns({
    repoRoot: resolvedRepoRoot,
  });
  // ADR-0044 S4 — session-capture readiness via the shared assessment
  // (session-capture-contract.md §13): filesystem+env reads only, plus the
  // Claude plugin-list row the machine probe already collected, mapped
  // through the shared status→enablement adapter (the row carries a status
  // string, not an enabled boolean). The publisher floor is read
  // dynamically from the installed attention build's declaration — never a
  // hardcoded constant.
  const sessionCaptureReadiness = await assessSessionCaptureReadiness({
    repoRoot: resolvedRepoRoot,
    homeDir: resolvedHomeDir,
    env,
    runtimeVersion: RUNTIME_VERSION,
    attentionEnablement: claudePluginListEnablement(claudePluginList?.attention ?? null),
  });
  // ADR-0045 S8 — the entry-side mirror (session-capture-contract.md §18):
  // same shared assessment module, same injected enablement evidence, plus
  // the executor-existence probe against the cached runtime build (floors
  // prove version, not capability presence — ADR-0045 §10).
  const entryBriefReadiness = await assessEntryBriefReadiness({
    repoRoot: resolvedRepoRoot,
    homeDir: resolvedHomeDir,
    env,
    runtimeVersion: RUNTIME_VERSION,
    attentionEnablement: claudePluginListEnablement(claudePluginList?.attention ?? null),
  });
  const inspectedDoctorRuns = await inspectDoctorRuns({
    repoRoot: resolvedRepoRoot,
  });
  const { internal_runs: recordedDoctorRuns, ...doctorRuns } = inspectedDoctorRuns;
  const artifactInventorySection = artifactInventory
    ? await inspectRuntimeArtifactInventory({
        repoRoot: resolvedRepoRoot,
        now,
        retentionCap: artifactRetentionCap,
        maxBytes: artifactMaxBytes,
        // ADR-0046 §4 — the machine-global bootstrap home MUST be inventoried too.
        // Passing doctor's already-injected homeDir keeps this read hermetic in
        // tests; the inventory itself never reaches for os.homedir().
        homeDir: resolvedHomeDir,
      })
    : {
        requested: false,
        executed: false,
        status: 'not_requested',
      };
  // ADR-0047 §7 — the read-only retention projection. Computed alongside the
  // inventory (same flag, same read-only artifact concern) and reconciled with
  // the raw inventory attention so a registry family over cap ONLY because its
  // runs are pinned reads as informational, not a fault. Deletes nothing.
  // ADR-0048 §2 — what is INSTALLED at the receiver paths, read from bytes and
  // never executed. Since the receivers became delegating shims a legacy full
  // copy still runs its own frozen logic and looks healthy from outside, so the
  // only way to see it is to classify the installed file.
  const receiverInventory = inspectInstalledReceivers({
    installDir: join(resolvedHomeDir, '.agentic-plugins', 'bin'),
  });

  const retentionSection = artifactInventory && artifactInventorySection.executed
    ? await buildRetentionSection({ repoRoot: resolvedRepoRoot, now, artifactRetentionCap, artifactMaxBytes, inventory: artifactInventorySection })
    : { requested: Boolean(artifactInventory), executed: false, status: 'not_requested' };
  const recordedDoctorProof = buildRecordedDoctorProof({
    runs: recordedDoctorRuns,
    latest: doctorRuns.latest,
    plugins,
    claude,
    codex,
  });

  const readiness = buildReadiness({
    claude,
    codex,
    companion,
    deepPeerSmoke,
    executeDeepPeerSmoke,
    permissionProof,
    executePermissionProof,
    workflowContinuationProof,
    executeWorkflowContinuationProof,
  });
  const permissionProofSection = await buildPermissionProofSection({
    requested: permissionProof,
    execute: executePermissionProof,
    readiness,
    claude,
    codex,
    companion,
    modelEffort,
    repoRoot: resolvedRepoRoot,
    env,
    runner,
    timeoutMs: permissionProofTimeoutMs,
  });
  const deepPeerSmokeSection = await buildDeepPeerSmokeSection({
    requested: deepPeerSmoke,
    execute: executeDeepPeerSmoke,
    readiness,
    companion,
    modelEffort,
    repoRoot: resolvedRepoRoot,
    env,
    runner,
    timeoutMs: deepPeerSmokeTimeoutMs,
  });
  const workflowContinuationProofSection = await buildWorkflowContinuationProofSection({
    requested: workflowContinuationProof,
    execute: executeWorkflowContinuationProof,
    readiness,
    modelEffort,
    repoRoot: resolvedRepoRoot,
    homeDir: resolvedHomeDir,
    env,
    runner,
    timeoutMs: workflowContinuationProofTimeoutMs,
  });
  const readinessMatrix = buildReadinessMatrix({
    claude,
    codex,
    plugins,
    codexPluginHooks,
    companion,
    modelEffort,
    readiness,
    permissionProof: permissionProofSection,
    deepPeerSmoke: deepPeerSmokeSection,
    workflowContinuationProof: workflowContinuationProofSection,
  });
  const experienceParity = buildExperienceParity({
    readinessMatrix,
    pluginCommandSurface,
    codexPluginHooks,
    companion,
    readiness,
    ledgers,
    settingsRuns,
    consensusRuns,
    permissionProof: permissionProofSection,
    deepPeerSmoke: deepPeerSmokeSection,
    workflowContinuationProof: workflowContinuationProofSection,
    recordedDoctorProof,
  });

  const report = {
    schema_version: DOCTOR_REPORT_SCHEMA_VERSION,
    runtime_version: RUNTIME_VERSION,
    generated_at: startedAt,
    repo_root: resolvedRepoRoot,
    host,
    read_only: true,
    // Precise effect claims (Plan-verify peer): `read_only` keeps its
    // host-state meaning (no host trust/auth/config/permission mutation).
    // `network_request_performed` counts requests doctor itself issues, and
    // since the egress ack executor was removed (ADR-0064 Decision 1) it issues
    // none: the explicit proofs spawn host CLIs whose own traffic is theirs.
    // The member stays so the report's shape changes only where ADR-0064
    // Decision 7 says it does.
    effects: {
      host_config_mutated: false,
      network_request_performed: false,
    },
    permission_proof: permissionProofSection,
    deep_peer_smoke: deepPeerSmokeSection,
    workflow_continuation_proof: workflowContinuationProofSection,
    clis: {
      claude: redactCommandDetails(claude),
      codex: redactCommandDetails(codex),
    },
    // §1.2 host-native marketplace-registration + §1.4.1 registered-catalog currentness,
    // from the machine probe (lib/machine-probe.mjs). Read-only machine fact; settings' C3
    // repair sources its currentness target from here rather than a repo checkout.
    marketplace_registration: marketplaceRegistration,
    // ADR-0061 §Decision 4: the Codex catalog pin phase, and which plugins' installs are
    // behind, ahead, divergent or unverified against their pin. The per-plugin facts
    // themselves are `plugins.<p>.codex_install`.
    codex_install_identity: codexInstallSummary,
    plugins,
    plugin_command_surface: pluginCommandSurface,
    codex_plugin_hooks: codexPluginHooks,
    host_parity: hostParity,
    companions: companion,
    model_effort: modelEffort,
    settings_runs: settingsRuns,
    consensus_runs: consensusRuns,
    session_capture: sessionCaptureReadiness,
    entry_brief: entryBriefReadiness,
    doctor_runs: doctorRuns,
    recorded_doctor_proof: recordedDoctorProof,
    artifact_inventory: artifactInventorySection,
    retention: retentionSection,
    receivers: receiverInventory,
    readiness_matrix: readinessMatrix,
    experience_parity: experienceParity,
    readiness,
    ledgers,
    limits: [
      'Codex bundled plugin hooks require manifest exposure plus an enabled hook gate: [features].plugin_hooks on Codex < ~0.134, or generic [features].hooks once plugin_hooks is removed; doctor reports the stage-appropriate gate separately from packaging.',
      'Codex hook review/trust is an active-session /hooks UI check; /hooks Installed counts are packaging evidence only, and Active=0 output is not enough to attest.',
      'The observed Codex CLI does not expose a non-interactive hook trust query, so doctor requires a current runtime:settings operator attestation to clear that follow-up.',
      'Readiness does not judge companion permission state; --permission-proof records a read-only permission preflight, and --execute-permission-proof adds execution evidence.',
      'Settings mutation belongs to runtime:settings; dynamic consensus, context hygiene, and completion footer mutation are deferred.',
      'Artifact inventory is read-only; runtime:doctor never deletes or compacts generated artifacts.',
      'Installed receivers are classified by reading their bytes; doctor never imports, spawns, or evaluates an installed receiver, and never follows a symlinked install path.',
    ],
  };
  report.overall = summarizeOverall(report);
  report.output_format = format;
  report.doctor_artifact = recordArtifact
    ? await recordDoctorArtifact({
        repoRoot: resolvedRepoRoot,
        now,
        runId,
        report,
      })
    : {
        written: false,
        requested: false,
        status: 'not_requested',
      };
  // Assigned AFTER the artifact write, and the ordering is load-bearing:
  // `writeDoctorArtifact` snapshots `report` at call time, so the recorded
  // report never grows this field. What that buys is narrow and worth stating
  // narrowly — the ladder ADDS NOTHING to the stored artifact — rather than as
  // a whole-artifact byte-identity claim, which this ordering cannot support:
  // the report inventories previous runs, so two sequential runs legitimately
  // differ. The LIVE report carries the field so an out-of-process consumer
  // reads the ladder instead of reimplementing it.
  report.exit_code = doctorExitCode(report, { strict });
  return report;
}

/**
 * A `--record` that cannot write must not take the diagnosis down with it.
 * `writeDoctorArtifact` throwing used to propagate to `main()`'s catch, so the
 * operator got a stack trace and ZERO bytes of stdout — the report was lost
 * because its filing cabinet happened to be read-only. The report is complete
 * either way; the only open question is whether it was persisted, which is what
 * `EXIT.RECORD_FAILED` reports.
 *
 * The catch is placed HERE, around the write alone, rather than in `main()`:
 * a broad catch there would relabel every unrelated exception as a record
 * failure, and `main()` has no report to print by the time it sees one.
 *
 * `failed_phase` exists because the record is two writes. `doctor.json` lands
 * before `latest.json`, so a failure in the second leaves a real artifact that
 * no pointer publishes — reporting a bare `written: false` there would be
 * inaccurate about what is on disk. The pointer rides along for that case so an
 * operator can find the orphan.
 */
async function recordDoctorArtifact({ repoRoot, now, runId, report }) {
  try {
    return await writeDoctorArtifact({ repoRoot, now, runId, report });
  } catch (err) {
    return {
      written: false,
      requested: true,
      status: 'write_failed',
      failed_phase: err?.doctorWritePhase ?? 'prepare',
      artifact_pointer: err?.doctorArtifactPointer ?? null,
      error: sanitizeValue(err?.message ?? String(err)),
    };
  }
}

// On a timeout the child gets SIGTERM and the result resolves at once: a
// read-only probe left running changes nothing. A caller whose command changes
// host state passes `closeGraceMs` (R2): the result then waits that long for
// the child's `close`, and when its pipes are still open says so
// (`child_running`, `child_pid`), so the caller does not report a command
// that may still be changing the machine as merely timed out. Such a result
// also carries a non-enumerable `closed` promise: the output is still read
// until the child closes, and a caller that exited before then would close the
// read end of the child's pipes, failing its next write (EPIPE).
//
// `claude` and `codex` are started through lib/host-cli-launch.mjs (C180): a
// caller that resolved the launch passes it as `launch`, and exactly that argv
// is spawned (settings executes the launch its plan hash covers); otherwise it
// is resolved here, from `env`. A host CLI that cannot be resolved spawns
// nothing: the result says why, naming the variable to set
// (`error_code: 'peer_cli_not_found'`).
export async function runCommand(command, args = [], { cwd = process.cwd(), env = process.env, timeoutMs = DEFAULT_TIMEOUT_MS, closeGraceMs, launch } = {}) {
  if (isHostCli(command)) {
    // The passthrough parameters become the launch, so the spawn below still
    // starts `command` (tests/plugin-shape/runtime-executor-registry.mjs): an
    // allowlisted host CLI, resolved.
    const resolved = launch ?? resolveHostLaunch(command, { env });
    if (resolved.ok === false) return unresolvedLaunchResult(resolved);
    args = [...resolved.args_prefix, ...args];
    command = resolved.command;
  }
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      const timedOut = (childRunning) => ({
        ok: false,
        exit_code: null,
        stdout,
        stderr,
        error_code: 'ETIMEDOUT',
        timed_out: true,
        ...(closeGraceMs === undefined ? {} : { child_running: childRunning, child_pid: child.pid ?? null }),
      });
      if (closeGraceMs === undefined) {
        resolvePromise(timedOut(false));
        return;
      }
      const closed = new Promise((resolveClosed) => child.once('close', () => resolveClosed()));
      const grace = setTimeout(() => resolvePromise(Object.defineProperty(timedOut(true), 'closed', { value: closed })), closeGraceMs);
      closed.then(() => {
        clearTimeout(grace);
        resolvePromise(timedOut(false));
      });
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        ok: false,
        exit_code: null,
        stdout,
        stderr,
        error_code: err.code ?? 'spawn_error',
        error_message: err.message,
        timed_out: false,
      });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        ok: code === 0,
        exit_code: code,
        stdout,
        stderr,
        error_code: null,
        timed_out: false,
      });
    });
  });
}

async function inspectSourcePluginState(repoRoot) {
  const result = {};
  for (const name of PLUGIN_NAMES) {
    const pluginRoot = join(repoRoot, 'plugins', name);
    const claudeManifest = await readJsonIfExists(join(pluginRoot, '.claude-plugin', 'plugin.json'));
    const codexManifest = await readJsonIfExists(join(pluginRoot, '.codex-plugin', 'plugin.json'));
    result[name] = {
      path: pluginRoot,
      present: Boolean(claudeManifest.ok || codexManifest.ok),
      claude_manifest: manifestSummary(claudeManifest),
      codex_manifest: manifestSummary(codexManifest),
      codex_manifest_hooks_file: await manifestHooksFileSummary({
        pluginRoot,
        manifestHooks: summarizeManifestHookField(codexManifest.ok ? codexManifest.json.hooks : undefined),
      }),
      codex_default_hooks_file: await hooksFileSummary(join(pluginRoot, 'hooks', 'hooks.json')),
    };
  }
  return result;
}

async function inspectCatalogs(repoRoot) {
  const claude = await readJsonIfExists(join(repoRoot, '.claude-plugin', 'marketplace.json'));
  const codex = await readJsonIfExists(join(repoRoot, '.agents', 'plugins', 'marketplace.json'));
  return {
    claude: catalogSummary(claude, 'claude'),
    codex: catalogSummary(codex, 'codex'),
  };
}

function catalogSummary(readResult, host) {
  if (!readResult.ok) return { status: 'missing', entries: {}, error: readResult.reason };
  const entries = {};
  const plugins = Array.isArray(readResult.json.plugins) ? readResult.json.plugins : [];
  for (const entry of plugins) {
    if (typeof entry?.name !== 'string') continue;
    entries[entry.name] = host === 'claude'
      ? {
          source: entry.source ?? null,
          version: entry.version ?? null,
          category: entry.category ?? null,
        }
      : {
          source: entry.source?.path ?? null,
          // Both catalog phases (ADR-0061): a `local` entry before activation, a
          // release pin (`git-subdir`, `ref`, `sha`) after it.
          source_kind: typeof entry.source?.source === 'string' ? entry.source.source : null,
          ref: typeof entry.source?.ref === 'string' ? entry.source.ref : null,
          sha: typeof entry.source?.sha === 'string' ? entry.source.sha : null,
          target: parseCodexCatalogTarget(entry),
          installation: entry.policy?.installation ?? null,
          authentication: entry.policy?.authentication ?? null,
          category: entry.category ?? null,
        };
  }
  return { status: 'available', entries };
}

function buildPluginMatrix({ source, catalogs, caches, claudePluginList, claudePluginListEvidence = null, codexPluginList = { status: null, command: null, entries: {} }, codexInstallIdentity = null }) {
  const result = {};
  for (const name of PLUGIN_NAMES) {
    // Resolve the Codex install decision once, here, so every downstream
    // consumer (status, readiness row, version parity) reads the same
    // list-authoritative-then-cache decision rather than re-deriving it. The
    // command outcome travels beside the parse outcome so a fallback records both.
    const codexResolved = resolveCodexInstallState({
      name,
      listStatus: codexPluginList.status,
      listCommand: codexPluginList.command ?? null,
      entry: codexPluginList.entries?.[name] ?? null,
    });
    result[name] = {
      source: source[name],
      marketplace: {
        claude: catalogs.claude.entries?.[name] ?? null,
        codex: catalogs.codex.entries?.[name] ?? null,
      },
      installed: {
        claude_plugin_list: claudePluginList[name] ?? null,
        claude_list: claudeListEvidence(claudePluginListEvidence, claudePluginList[name] ?? null),
        codex_plugin_list: codexPluginList.entries?.[name] ?? null,
        codex_resolved: codexResolved,
      },
      cache: {
        claude: caches.claude[name],
        codex: caches.codex[name],
        codex_tmp_marketplace: caches.codex_tmp_marketplace[name],
      },
      // ADR-0061 §Decision 4: catalog target, installed version, content identity, and the
      // currentness they add up to. Null only when no machine probe produced them.
      codex_install: codexInstallIdentity?.plugins?.[name] ?? null,
      status: summarizePluginStatus({
        claudeListUnknown: claudePluginListEvidence?.status === 'unknown',
        source: source[name],
        claudeEntry: catalogs.claude.entries?.[name],
        codexEntry: catalogs.codex.entries?.[name],
        claudeCache: caches.claude[name],
        codexCache: caches.codex[name],
        claudeInstalled: claudePluginList[name],
        codexResolved,
      }),
    };
  }
  return result;
}

// C15: what the Claude list says about one plugin, kept apart from the plugin's
// aggregate status, which a valid Claude cache or a Codex install can still make
// `available` when the list could not decide. `listed` and `absent` come from a
// list command that succeeded; `unknown` from one that did not (a timeout, a
// nonzero exit, a signal end), whose partial output machine-probe never parses, and
// it carries the command outcome as observed, as a Codex fallback decision does
// (ADR-0034, amendment of 2026-09-15). Null when no machine probe reported it.
function claudeListEvidence(evidence, row) {
  if (!evidence) return null;
  // No Claude CLI at all: no list ran, and nothing about Claude is undecided.
  if (evidence.status === 'host_unavailable') return { status: 'host_unavailable' };
  if (evidence.status !== 'available') {
    return { status: 'unknown', list_command_status: evidence.command ?? null };
  }
  return { status: row ? 'listed' : 'absent' };
}

function summarizePluginStatus({ source, claudeEntry, codexEntry, claudeCache, codexCache, claudeInstalled, codexResolved, claudeListUnknown = false }) {
  if (claudeInstalled?.status === 'failed') return 'blocked';
  // Codex list is authoritative when it succeeded: a present install (enabled or
  // disabled) counts as available; a list-confirmed absence must NOT let a stale
  // codex cache claim availability. Only on list-unavailable (decision=fallback)
  // does the codex cache count toward availability (ADR-0034).
  const codexListInstalled = codexResolved?.decision === 'installed' || codexResolved?.decision === 'disabled';
  const codexCacheCounts = codexResolved?.decision === 'fallback' && codexCache?.status === 'available';
  if (claudeCache?.status === 'available' || codexListInstalled || codexCacheCounts) {
    return 'available';
  }
  if (claudeInstalled?.status === 'enabled') return 'available';
  // C15: with the Claude list undecided, no other evidence makes the plugin absent
  // in both hosts; it is unverified until the list succeeds.
  if (!source?.present) return claudeListUnknown ? 'unverified' : 'not_installed';
  if (!claudeEntry || !codexEntry) return 'source_available';
  return 'source_available';
}

async function buildCodexPluginHookReport({ codex, plugins, observedCodexHookConfig }) {
  const plugin_entries = {};
  const summary = {
    bundled_plugins: [],
    manifest_exposed_plugins: [],
    default_file_only_plugins: [],
    claude_adapter_only_plugins: [],
    missing_hooks_file_plugins: [],
    command_warning_plugins: [],
    claude_root_command_plugins: [],
    claude_adapter_command_plugins: [],
    bare_node_command_plugins: [],
    // A handler Codex cannot run on Windows: its Windows command (`commandWindows`,
    // else `command`) needs a POSIX shell, or is blank and skipped. Listed on every
    // platform; a warning on Windows.
    posix_only_command_plugins: [],
    empty_windows_command_plugins: [],
    install_unreadable_plugins: [],
  };

  for (const [name, plugin] of Object.entries(plugins)) {
    // ADR-0061 §Decision 4: Codex loads a plugin's hooks from its INSTALLED package, so
    // that package is the only place effective hooks come from. An installed package with
    // no hooks is authoritative — the lookup never falls through to the repository source
    // (unreleased bytes a Codex install may not hold) or to the marketplace clone (which
    // tracks main and is not installation evidence). A plugin Codex has not installed
    // contributes no hooks at all.
    const installedDir = installedCodexCacheEntry(plugin);
    const cache = buildCodexHookLocation({
      manifestHooks: installedDir?.manifest_hooks,
      manifestHooksFile: installedDir?.manifest_hooks_file,
      defaultHooksFile: installedDir?.default_hooks_file,
      origin: 'codex_cache',
    });
    // Installed, but no install-cache directory holds the installed version: the hooks
    // Codex loads cannot be read, and another version's hooks are not borrowed in their
    // place. That is UNKNOWN, not "no hooks" — `install_unreadable` keeps the hook
    // surface from reading ready, an attestation from covering it, and lifecycle
    // continuity from scoring satisfied.
    const effective = !codexPackageInstalled(plugin)
      ? buildCodexHookLocation({ origin: 'not_installed' })
      : installedDir
        ? cache
        : { ...buildCodexHookLocation({ origin: 'install_cache_unavailable' }), status: 'install_unreadable' };
    plugin_entries[name] = {
      codex_cache: cache,
      effective,
    };
    const claudeOnly = effective.status === 'claude_adapter_only';
    // claude_adapter_only remains a DIAGNOSIS (all-Claude-adapter command
    // shape) but is no longer an exclusion from the Codex bundled/review/
    // expected sets. The old exclusion assumed Codex ignores such hooks;
    // host truth disproved it: Codex's default-file discovery is
    // command-shape-blind. Observed on codex-cli 0.144.1 — it loaded
    // attention's then-root hooks/hooks.json, surfaced stop/subagent_stop
    // in /hooks, and the operator trusted them ([hooks.state] carries
    // trusted_hash entries). The exclusion made doctor misread those
    // trusted entries as unexpected_agentic_entries and hid a genuine
    // review/trust surface from attestation. ADR-0040 §3's "avoid the
    // Codex /hooks burden" intent is not achievable by mere non-declaration
    // on current Codex — the attention package resolved its posture
    // (2026-07-11, restructure: a manifest-declared adapters/claude path
    // with no root default; history + pending install proof tracked in
    // plugins/runtime/docs/follow-ups.md), and this inclusion logic stays
    // for any plugin that ships a default-location hooks file.
    // Command-portability warnings apply to such plugins like any other
    // bundler — Codex surfaces the hooks, so their command shape is host
    // truth, not noise.
    if (effective.bundled) summary.bundled_plugins.push(name);
    if (effective.status === 'install_unreadable') summary.install_unreadable_plugins.push(name);
    if (effective.manifest_declared) summary.manifest_exposed_plugins.push(name);
    if (effective.status === 'default_file_only') summary.default_file_only_plugins.push(name);
    if (claudeOnly) summary.claude_adapter_only_plugins.push(name);
    if (effective.status === 'manifest_declared_missing_file') summary.missing_hooks_file_plugins.push(name);
    if ((effective.hooks_file?.command_analysis?.warnings ?? []).length > 0) summary.command_warning_plugins.push(name);
    if ((effective.hooks_file?.command_analysis?.claude_plugin_root_references ?? 0) > 0) summary.claude_root_command_plugins.push(name);
    if ((effective.hooks_file?.command_analysis?.claude_adapter_references ?? 0) > 0) summary.claude_adapter_command_plugins.push(name);
    if ((effective.hooks_file?.command_analysis?.bare_node_command_references ?? 0) > 0) summary.bare_node_command_plugins.push(name);
    if ((effective.hooks_file?.command_analysis?.posix_only_handler_count ?? 0) > 0) summary.posix_only_command_plugins.push(name);
    if ((effective.hooks_file?.command_analysis?.empty_windows_handler_count ?? 0) > 0) summary.empty_windows_command_plugins.push(name);
  }

  for (const value of Object.values(summary)) value.sort();
  const reviewTargets = buildCodexHookReviewTargets({ summary, plugin_entries, plugins });
  const hookState = buildCodexHookStateReport({ observedConfig: observedCodexHookConfig, reviewTargets });
  const recommendations = [];
  if (summary.install_unreadable_plugins.length > 0) {
    recommendations.push({
      host: 'codex',
      area: 'hooks',
      action: 'restore-codex-install-cache',
      executable: false,
      detail: `Codex lists ${summary.install_unreadable_plugins.join(', ')} installed, but no install cache directory holds the listed version, so the hooks Codex loads cannot be read or reviewed.`,
      next_step: 'Reinstall the plugin from the marketplace (remove and re-add it) so the listed version is materialized, then re-run runtime:doctor.',
    });
  }
  if (summary.default_file_only_plugins.length > 0) {
    recommendations.push({
      host: 'codex',
      area: 'hooks',
      action: 'expose-bundled-hooks-in-manifest',
      executable: false,
      detail: `Add a host-appropriate "hooks" path to .codex-plugin/plugin.json for: ${summary.default_file_only_plugins.join(', ')}.`,
    });
  }
  if (summary.missing_hooks_file_plugins.length > 0) {
    recommendations.push({
      host: 'codex',
      area: 'hooks',
      action: 'restore-bundled-hooks-file',
      executable: false,
      detail: `Codex manifests declare hooks but the referenced hook file is missing for: ${summary.missing_hooks_file_plugins.join(', ')}.`,
    });
  }
  if (summary.command_warning_plugins.length > 0) {
    recommendations.push({
      host: 'codex',
      area: 'hooks',
      action: 'verify-codex-hook-command-portability',
      executable: false,
      detail: `Codex-exposed hooks have command portability warnings for: ${summary.command_warning_plugins.join(', ')}.`,
      next_step: codexHookPortabilityNextStep(summary),
    });
  }
  if (summary.bundled_plugins.length > 0) {
    if (codex.feature_surface.codex_plugin_hooks_stage === 'removed') {
      // Codex >= ~0.134 removed the plugin_hooks flag; plugin-bundled hooks
      // now load through generic [features].hooks (default on) + /hooks trust.
      if (codex.feature_surface.codex_global_hooks !== true) {
        recommendations.push({
          host: 'codex',
          area: 'hooks',
          action: 'enable-codex-hooks',
          executable: false,
          command: 'codex --enable hooks',
          config_snippet: '[features]\nhooks = true\n',
          detail: 'Codex plugin_hooks is removed; plugin-bundled hooks now load through generic [features].hooks, which is not enabled in the observed feature surface.',
          next_step: 'Enable generic Codex hooks for a test session or in Codex config, then review/trust the bundled hooks with /hooks and rerun runtime:doctor.',
        });
      }
    }
    // Legacy Codex < ~0.134 (plugin_hooks stage not 'removed'): the disabled
    // plugin_hooks gate is reported via host-parity diagnosis only. The former
    // enable-codex-plugin-hooks recommendation fed the runtime:settings
    // --apply-codex-plugin-hooks host-config write, which was removed per
    // ADR-0035 §6; enablement on legacy hosts is a manual config edit.
  }
  // Keyed on the PER-HANDLER count (S8a5), not the group-state count: a handler
  // explicitly disabled beside an enabled sibling leaves `expected_disabled` at 0
  // while the hook is genuinely not firing.
  if (hookState.summary.disabled_handlers > 0) {
    recommendations.push({
      host: 'codex',
      area: 'hooks',
      action: 'enable-codex-hook-state',
      executable: false,
      detail: `Codex user config has ${hookState.summary.disabled_handlers} explicitly disabled hook handler(s) across ${hookState.summary.expected} expected bundled hook entries (${hookState.summary.expected_disabled} fully disabled).`,
      next_step: 'Open /hooks, enable and trust the listed agentic-plugins hooks. If /hooks still shows old cache-version node commands, restart Codex so the latest plugin registry is loaded, then review again.',
    });
  }

  // Stage-aware gate: when Codex removed the plugin_hooks flag (>= ~0.134),
  // readiness keys on generic [features].hooks; otherwise on plugin_hooks.
  const pluginHooksRemoved = codex.feature_surface.codex_plugin_hooks_stage === 'removed';
  const hookGateEnabled = pluginHooksRemoved
    ? codex.feature_surface.codex_global_hooks
    : codex.feature_surface.codex_plugin_hooks;
  const status = summary.install_unreadable_plugins.length > 0
    ? 'install_unreadable'
    : summary.default_file_only_plugins.length > 0 || summary.missing_hooks_file_plugins.length > 0
    ? 'packaging_gap'
    : summary.bundled_plugins.length === 0
      ? 'no_bundled_hooks'
      : hookGateEnabled === true
        ? 'ready'
        : hookGateEnabled === false
          ? 'feature_disabled'
          : 'feature_unknown';

  return {
    // 1.1 (ADR-0061 S3): `plugin_entries.<name>` is `{ codex_cache, effective }`; the
    // `source` and `codex_tmp_marketplace` locations are gone, because effective hooks
    // come from the installed package alone.
    schema_version: 'runtime-codex-plugin-hooks-1.1',
    status,
    feature_flags: {
      hooks: codex.feature_surface.codex_global_hooks,
      hooks_stage: codex.feature_surface.codex_global_hooks_stage,
      plugin_hooks: codex.feature_surface.codex_plugin_hooks,
      plugin_hooks_stage: codex.feature_surface.codex_plugin_hooks_stage,
      automatic_plugin_hooks: Boolean(codex.feature_surface.automatic_plugin_hooks),
    },
    summary,
    hook_state: hookState,
    plugin_entries,
    review_targets: reviewTargets,
    recommendations,
  };
}

// Version resolution for the hook review/attestation surfaces: the version of the
// installed package the hooks were read from — list-authoritative (ADR-0034), else the
// Codex install-cache manifest. Never the source manifest: the review target describes
// hooks Codex loaded from an install, and since ADR-0061 §Decision 4 that install is the
// only place they come from.
function resolveHookPluginVersion(plugin) {
  const resolved = plugin?.installed?.codex_resolved;
  if (resolved && resolved.decision !== 'fallback' && resolved.version) return resolved.version;
  return installedCodexCacheEntry(plugin)?.manifest_version ?? null;
}
// (The version and the hooks come from one resolved install: installedCodexCacheEntry
// returns only the directory holding the listed version, so a review target can never
// name one version and point at another version's hooks file.)

// Whether Codex has this plugin installed, list-authoritative (ADR-0034): the list's
// answer when it gave one, the install cache when it did not.
function codexPackageInstalled(plugin) {
  const decision = plugin?.installed?.codex_resolved?.decision ?? 'fallback';
  if (decision === 'not_installed') return false;
  if (decision === 'installed' || decision === 'disabled') return true;
  return plugin?.cache?.codex?.status === 'available';
}

// The install-cache directory Codex serves this plugin from: the one holding the listed
// version when the list names one, else the newest manifest-verified directory (the list
// was unavailable, or gave no version). Selection is lib/codex-install-identity.mjs's
// rule — the directory named by the version wins a tie, and an unresolved tie is no
// answer. Null when Codex has not installed the plugin or no directory holds it.
function installedCodexCacheEntry(plugin) {
  if (!codexPackageInstalled(plugin)) return null;
  const resolved = plugin?.installed?.codex_resolved;
  const versions = plugin?.cache?.codex?.versions ?? [];
  const version = resolved && resolved.decision !== 'fallback' && resolved.version
    ? resolved.version
    : plugin?.cache?.codex?.latest?.manifest_version ?? null;
  return selectInstalledCacheDir(versions, version).dir;
}

const GENERIC_HOOK_PORTABILITY_STEP = 'Verify Codex /hooks active execution in-session, or route hook commands through a host-appropriate wrapper before accepting automatic lifecycle hook parity.';

// On Windows a handler with no runnable Windows command never fires, so the step
// names the fix (C185) rather than a generic in-session check.
export function codexHookPortabilityNextStep(summary, platform = process.platform) {
  const windowsGap = (summary?.posix_only_command_plugins ?? []).length > 0
    || (summary?.empty_windows_command_plugins ?? []).length > 0;
  if (platform === 'win32' && windowsGap) {
    return 'Add a commandWindows to each hook handler Codex cannot run on Windows (a /bin/sh or other POSIX-shell command, or a blank commandWindows), or upgrade the plugin to a release that carries one; then review the hooks again in /hooks.';
  }
  return GENERIC_HOOK_PORTABILITY_STEP;
}

function buildCodexHookReviewTargets({ summary, plugin_entries, plugins }) {
  const targets = [];
  for (const pluginName of summary?.bundled_plugins ?? []) {
    const effective = plugin_entries?.[pluginName]?.effective ?? {};
    const hooksFile = effective.hooks_file ?? {};
    const commandAnalysis = hooksFile.command_analysis ?? {};
    const plugin = plugins?.[pluginName];
    targets.push({
      plugin: pluginName,
      version: resolveHookPluginVersion(plugin),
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

// Codex hook-state event vocabulary observed on codex-cli 0.144.1 (recorded at
// the time in plugins/runtime/docs/codex-capability-baseline.md § Hooks, which
// ADR-0060 §Decision 2 deleted with its probed knowledge): the events
// Codex actually materializes as `[hooks.state]` entries. A hooks-file event
// outside this set that has never been observed on this machine (e.g.
// Claude's `Notification`, which current Codex does not recognize) must not
// produce an expected entry — the host can never satisfy it, so it would
// read as a permanently-`missing` false alarm. Observed entries are always
// expected regardless of this set, so a future Codex that starts
// materializing a new event self-heals without a code change.
const CODEX_HOOK_STATE_EVENTS = new Set(['pre_compact', 'session_start', 'stop', 'subagent_stop']);

// The OBSERVED Codex hook config (read + parse) is produced by the machine probe; this
// function keeps the repo-derived correlation — expected review targets → observed
// entries — in doctor (machine-bootstrap-contract.md §1.1, peer #11). It receives the
// observed config rather than reading the file itself.
function buildCodexHookStateReport({ observedConfig, reviewTargets }) {
  const { config_path: configPath, config_status: configStatus, read_error: readError, entries } = observedConfig;
  const expected = [];
  const unmappedEvents = [];
  const disabledHandlers = [];
  for (const target of reviewTargets ?? []) {
    const hooksPath = normalizeCodexHookStatePath(target.hooks_path, target.plugin);
    for (const event of target.events ?? []) {
      const normalizedEvent = normalizeCodexHookStateEvent(event);
      if (!target.plugin || !hooksPath || !normalizedEvent) continue;
      const matches = entries.filter((entry) => (
        entry.plugin === target.plugin
        && entry.marketplace === 'agentic-plugins'
        && entry.hooks_path === hooksPath
        && entry.event === normalizedEvent
      ));
      // Vocabulary gate: an event Codex does not materialize (not in the
      // observed vocabulary AND absent from hooks.state) is surfaced as
      // unmapped, never counted as an expected-but-missing entry.
      if (matches.length === 0 && !CODEX_HOOK_STATE_EVENTS.has(normalizedEvent)) {
        unmappedEvents.push({
          plugin: target.plugin,
          hooks_path: hooksPath,
          event: sanitizeValue(event),
          normalized_event: normalizedEvent,
        });
        continue;
      }
      // Codex omits `enabled` from a `[hooks.state."…"]` entry it considers
      // enabled — the key is written only to record an explicit `false`. An
      // absent key therefore means ENABLED, not unknown and not disabled.
      //
      // Reading absence as `disabled` is fail-closed in the wrong direction:
      // it made every hook trusted by a current Codex (which writes only
      // `trusted_hash`) look disabled, and `runtime:settings
      // --attest-codex-hook-review` blocks while any expected entry is
      // disabled — so no newly-trusted hook-bearing plugin could ever be
      // attested. The `enabled = true` lines on the older plugin entries are
      // residue from an earlier Codex; `/hooks` exposes no enable toggle to
      // reproduce them. Verified empirically on codex-cli 0.142.5: designer's
      // Stop hook, whose entry carries `trusted_hash` and no `enabled` key,
      // executed and archived a terminal designer workflow during a
      // `codex exec` turn.
      const disabledMatches = matches.filter((entry) => entry.enabled === false);
      const enabledMatches = matches.filter((entry) => entry.enabled !== false);
      const trustedMatches = matches.filter((entry) => entry.trusted === true);
      const state = matches.length === 0
        ? 'missing'
        : enabledMatches.length > 0
          ? trustedMatches.length > 0 ? 'enabled_trusted' : 'enabled_untrusted'
          : 'disabled';
      expected.push({
        plugin: target.plugin,
        hooks_path: hooksPath,
        event: normalizedEvent,
        state,
        configured: matches.length,
        enabled: enabledMatches.length,
        disabled: disabledMatches.length,
        trusted: trustedMatches.length,
        ids: matches.map((entry) => entry.id).sort(),
      });
      // PER-HANDLER disabled evidence (S8a5). The group `state` above is derived
      // enabled-wins: ANY sibling with enabled!==false makes the group enabled_*, so
      // an entry explicitly disabled beside an enabled sibling never reaches
      // `disabled_expected` — the exact false-pass that let doctor call an
      // attestation current while a handler was off. Disabled evidence is therefore
      // ALSO derived at the individual-handler grain, without changing the group
      // taxonomy: an expected (plugin,path,event) with ANY handler enabled===false
      // surfaces that handler here, absent-key=enabled preserved (only an explicit
      // `false` lands in disabledMatches).
      for (const entry of disabledMatches) {
        disabledHandlers.push({
          plugin: target.plugin,
          hooks_path: hooksPath,
          event: normalizedEvent,
          group_index: entry.group_index ?? null,
          hook_index: entry.hook_index ?? null,
          id: entry.id,
          group_state: state,
        });
      }
    }
  }
  const expectedKey = new Set(expected.map((entry) => `${entry.plugin}:${entry.hooks_path}:${entry.event}`));
  const unexpectedAgenticEntries = entries.filter((entry) => (
    entry.marketplace === 'agentic-plugins'
    && !expectedKey.has(`${entry.plugin}:${entry.hooks_path}:${entry.event}`)
  ));
  const disabledExpected = expected.filter((entry) => entry.state === 'disabled');
  const enabledExpected = expected.filter((entry) => entry.state === 'enabled_trusted' || entry.state === 'enabled_untrusted');
  const untrustedExpected = expected.filter((entry) => entry.state === 'enabled_untrusted');
  const missingExpected = expected.filter((entry) => entry.state === 'missing');
  // Code-unit compare, NOT localeCompare: these are machine ids, and ICU collation is
  // locale-dependent — the same hook state must serialize in the same order on every
  // machine (the order flows into the persisted probe via the projection).
  disabledHandlers.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    // 1.2: adds the per-handler `disabled_handlers` rows + summary count (S8a5).
    schema_version: 'runtime-codex-hook-state-1.2',
    config_path: configPath,
    config_status: configStatus,
    read_error: readError,
    summary: {
      total_entries: entries.length,
      agentic_entries: entries.filter((entry) => entry.marketplace === 'agentic-plugins').length,
      expected: expected.length,
      expected_configured: expected.filter((entry) => entry.configured > 0).length,
      expected_enabled: enabledExpected.length,
      expected_disabled: disabledExpected.length,
      expected_untrusted: untrustedExpected.length,
      expected_missing: missingExpected.length,
      // Individual handlers explicitly `enabled = false` across ALL expected groups —
      // a strict superset of the handlers behind `expected_disabled` (a fully disabled
      // group's handlers all count here). This, not `expected_disabled`, is the
      // disabled-gate signal: the group count misses a disabled handler whose sibling
      // is enabled.
      disabled_handlers: disabledHandlers.length,
      unexpected_agentic_entries: unexpectedAgenticEntries.length,
      unmapped_events: unmappedEvents.length,
    },
    unmapped_events: unmappedEvents,
    expected,
    // TWO grains, ONE authority: `disabled_handlers` (every explicitly disabled
    // handler, sibling-masked included) is what every gate keys on —
    // evaluateCodexHookStateGate, the attest hint, the enable recommendation, and the
    // persisted-probe projection all read it. `disabled_expected` (groups whose EVERY
    // handler is disabled) is retained as display taxonomy for external report
    // consumers; keying a gate on it is the S8a5 false-pass — do not.
    disabled_expected: disabledExpected,
    disabled_handlers: disabledHandlers,
    untrusted_expected: untrustedExpected,
    unexpected_agentic_entries: unexpectedAgenticEntries,
  };
}

// Project the observed hook-state report onto the bootstrap-run probe shape
// (`probe.hosts.codex.hook_state`, runtime-bootstrap-run-1.1, S8a5): the OBSERVATION
// verdict plus the per-handler disabled coordinates, nothing else. The correlation
// itself stays in buildCodexHookStateReport (machine-bootstrap-contract.md §1.1);
// this is the S8b writer's seam, exported so the persisted evidence and the live
// report can never be assembled from two different derivations.
//
// `observation` IS the report's `config_status` — the three-way read verdict is
// classified once, at the read site (machine-probe.mjs readObservedCodexHookConfig),
// so the live report text and the persisted evidence cannot disagree about the same
// read (refine-verify: an earlier draft re-split the errno here and called an EACCES
// machine `unreadable` while the live report said `missing`). An unknown legacy
// status maps to `unreadable` — the conservative "state unknown" verdict.
//
// A NULL report returns NULL: there is no observation to persist, and fabricating an
// `unreadable` row would tell the operator a read failed when nothing was ever read.
// A writer receiving null omits the optional field, which the completion reducer
// reads as "no observation — re-probe" (its own distinct stale reason).
export function projectCodexHookStateForProbe(hookState) {
  if (!hookState) return null;
  const observation = ['available', 'missing', 'unreadable'].includes(hookState.config_status)
    ? hookState.config_status
    : 'unreadable';
  return {
    observation,
    disabled_expected: (hookState.disabled_handlers ?? []).map((row) => ({
      plugin: row.plugin,
      hooks_path: row.hooks_path,
      event: row.event,
      group_index: row.group_index,
      hook_index: row.hook_index,
    })),
  };
}

// The ONE attestation-blocking predicate over live hook-state evidence (S8a5
// refine-verify). It existed as three hand-edited copies — doctor's currency mirror,
// settings' attest gate, and the reducer's persisted twin — and the settings copy
// missed the observation dimension IN THE SAME DIFF that added it to the other two:
// a machine with no config.toml attested cleanly and the very next doctor called the
// fresh artifact stale. Producer and mirror now consult this single predicate; the
// completion reducer stays the persisted-evidence twin (it reads the probe shape and
// speaks in reasons[], but its verdicts must match this one — pinned by tests).
//
//   - absent report / config_status !== 'available'  → hook_state_unavailable
//     (trust is RECORDED in config.toml; a claim with no observable trust store
//     behind it is not evidence, whatever the handler counts say — entries are
//     necessarily empty exactly when the store is unobservable)
//   - any explicitly disabled handler (per-handler grain) → disabled_hook_state
export function evaluateCodexHookStateGate(hookState) {
  const summary = hookState?.summary ?? {};
  if (!hookState || hookState.config_status !== 'available') {
    return {
      blocked: true,
      reason: 'hook_state_unavailable',
      observation: hookState?.config_status ?? 'unobserved',
      disabled_handlers: 0,
      expected: summary.expected ?? 0,
    };
  }
  const disabledHandlers = summary.disabled_handlers ?? 0;
  if (disabledHandlers > 0) {
    return { blocked: true, reason: 'disabled_hook_state', observation: 'available', disabled_handlers: disabledHandlers, expected: summary.expected ?? 0 };
  }
  return { blocked: false, reason: null, observation: 'available', disabled_handlers: 0, expected: summary.expected ?? 0 };
}

// The pre-attest operator hint derived from the SAME gate — one sentence, one home,
// after this diff had to edit the identical string in doctor and settings in lockstep.
export function codexHookStateAttestHint(hookState) {
  const gate = evaluateCodexHookStateGate(hookState);
  if (gate.reason === 'disabled_hook_state') {
    return ` Current Codex config reports ${gate.disabled_handlers} explicitly disabled hook handler(s) across ${gate.expected} expected bundled hook entries; enable them in /hooks before attesting.`;
  }
  if (gate.reason === 'hook_state_unavailable') {
    return ` The Codex hook-state config (where /hooks records trust) is ${gate.observation}; review/trust the bundled hooks in /hooks so trust is recorded before attesting.`;
  }
  return '';
}

// The hook-state text block, shared by doctor's and settings' formatText renderers —
// previously a char-identical copy in each (both edited in lockstep by this diff).
export function formatCodexHookStateLines(state) {
  if (!state) return [];
  const lines = [];
  lines.push(`- hook-state: config=${state.config_status}; expected=${state.summary.expected}; enabled=${state.summary.expected_enabled}; disabled=${state.summary.expected_disabled}; disabled-handlers=${state.summary.disabled_handlers ?? 0}; missing=${state.summary.expected_missing}; untrusted=${state.summary.expected_untrusted}; unexpected-agentic=${state.summary.unexpected_agentic_entries}; unmapped=${state.summary.unmapped_events ?? 0}`);
  // Per-handler rows (S8a5): each explicitly disabled handler renders individually —
  // including one whose group reads enabled because a sibling is on.
  for (const handler of state.disabled_handlers ?? []) {
    lines.push(`  disabled-hook-handler: ${handler.plugin}; event=${handler.event}; path=${handler.hooks_path}; group=${handler.group_index ?? '?'}; hook=${handler.hook_index ?? '?'}; group-state=${handler.group_state}`);
  }
  return lines;
}

function buildCodexHookLocation({ manifestHooks, manifestHooksFile, defaultHooksFile, origin }) {
  const declared = Boolean(manifestHooks?.declared);
  const declaredFile = manifestHooksFile ?? { status: 'missing' };
  const bundled = declared
    ? declaredFile.status === 'available'
    : defaultHooksFile?.status === 'available';
  // A plugin that bundles hooks ONLY as Claude-adapter commands
  // (every command targets adapters/claude/hooks/…) and declares no Codex
  // hooks is a DELIBERATELY Claude-hook-only plugin (historically ADR-0040
  // §3 attention, pre-relocation). The classification is kept as a
  // diagnosis of that command shape — and to keep such a plugin out of
  // default_file_only (its missing manifest declaration is a deliberate
  // posture, not a forgotten exposure) — but it is NOT an exclusion from
  // the bundled/review/expected sets: Codex's default-file discovery is
  // command-shape-blind (observed on codex-cli 0.144.1, which loaded
  // attention's then-root hooks/hooks.json and let the operator trust
  // stop/subagent_stop), so the host review/trust surface exists regardless
  // of the design intent. That observation drove the posture resolution
  // (2026-07-11): attention relocated its Claude registration to a
  // manifest-declared adapters/claude path with no root default, so its
  // shipped source no longer reaches this classification — an installed
  // pre-relocation cache legitimately still does until upgraded.
  const defaultAnalysis = defaultHooksFile?.command_analysis;
  const claudeAdapterOnly = !declared && bundled
    && Boolean(defaultAnalysis)
    && defaultAnalysis.command_count > 0
    && defaultAnalysis.claude_adapter_references === defaultAnalysis.command_count;
  const status = declared && bundled
    ? 'exposed'
    : declared
      ? 'manifest_declared_missing_file'
      : bundled
        ? (claudeAdapterOnly ? 'claude_adapter_only' : 'default_file_only')
        : 'not_packaged';
  return {
    origin,
    status,
    manifest_declared: declared,
    manifest_type: manifestHooks?.type ?? null,
    manifest_paths: manifestHooks?.paths ?? [],
    bundled,
    hooks_file: declared ? declaredFile : defaultHooksFile ?? { status: 'missing' },
    default_hooks_file: defaultHooksFile ?? { status: 'missing' },
  };
}

function buildHostParity({ claude, codex, plugins, claudePluginList, codexPluginList = { status: null, command: null, entries: {} }, codexPluginHooks, codexInstallSummary = null }) {
  const issues = [];
  const differences = [];

  if (codexPluginHooks.summary.default_file_only_plugins.length > 0 || codexPluginHooks.summary.missing_hooks_file_plugins.length > 0) {
    differences.push(parityEntry({
      id: 'codex_plugin_hooks_packaging_gap',
      severity: 'warning',
      host: 'codex',
      area: 'hooks',
      summary: 'Codex bundled hooks exist but are not cleanly exposed as plugin metadata for all hook-bearing agentic-plugins.',
      evidence: `default-file-only=${codexPluginHooks.summary.default_file_only_plugins.join(',') || 'none'}, missing-file=${codexPluginHooks.summary.missing_hooks_file_plugins.join(',') || 'none'}`,
      next_step: 'Expose hooks through each hook-bearing .codex-plugin/plugin.json and keep hooks/hooks.json in the installed package.',
    }));
  }

  if (codexPluginHooks.summary.bundled_plugins.length > 0) {
    const pluginHooksRemoved = codex.feature_surface.codex_plugin_hooks_stage === 'removed';
    if (pluginHooksRemoved && codex.feature_surface.codex_global_hooks !== true) {
      differences.push(parityEntry({
        id: 'codex_generic_hooks_disabled',
        severity: 'warning',
        host: 'codex',
        area: 'hooks',
        summary: 'Codex plugin_hooks is removed and generic [features].hooks is not enabled, so bundled plugin hooks cannot run automatically until generic hooks is on and the hooks are trusted with /hooks.',
        evidence: `bundled=${codexPluginHooks.summary.bundled_plugins.join(',')}, codex global_hooks=${featureFlagEvidence(codex.feature_surface.codex_global_hooks, codex.feature_surface.codex_global_hooks_stage)}, codex plugin_hooks=${featureFlagEvidence(codex.feature_surface.codex_plugin_hooks, codex.feature_surface.codex_plugin_hooks_stage)}`,
        next_step: 'Enable generic Codex hooks, then review/trust the bundled hooks in Codex with /hooks.',
      }));
    } else if (!pluginHooksRemoved && codex.feature_surface.codex_plugin_hooks !== true) {
      differences.push(parityEntry({
        id: 'codex_plugin_hooks_feature_disabled',
        severity: 'warning',
        host: 'codex',
        area: 'hooks',
        summary: codex.feature_surface.codex_global_hooks === true
          ? 'Codex global hooks are enabled, but bundled plugin hooks require [features].plugin_hooks=true before hook-bearing agentic-plugins can run lifecycle hooks automatically.'
          : 'Codex bundled plugin hooks are packaged, but generic hooks and/or plugin_hooks are not enabled in the observed feature surface.',
        evidence: `bundled=${codexPluginHooks.summary.bundled_plugins.join(',')}, codex global_hooks=${featureFlagEvidence(codex.feature_surface.codex_global_hooks, codex.feature_surface.codex_global_hooks_stage)}, codex plugin_hooks=${featureFlagEvidence(codex.feature_surface.codex_plugin_hooks, codex.feature_surface.codex_plugin_hooks_stage)}, codex automatic_plugin_hooks=false`,
        next_step: 'Enable [features].plugin_hooks manually in Codex config (legacy Codex < ~0.134; runtime does not write Codex host config per ADR-0035 §6), then review/trust the bundled hooks in Codex with /hooks.',
      }));
    }
  }

  if (codexPluginHooks.summary.command_warning_plugins?.length > 0) {
    differences.push(parityEntry({
      id: 'codex_plugin_hooks_command_portability_unverified',
      severity: 'warning',
      host: 'codex',
      area: 'hooks',
      summary: 'Codex-exposed hook commands have portability warnings.',
      evidence: `plugins=${codexPluginHooks.summary.command_warning_plugins.join(',')}; claude-root=${codexPluginHooks.summary.claude_root_command_plugins.join(',') || 'none'}; claude-adapter=${codexPluginHooks.summary.claude_adapter_command_plugins.join(',') || 'none'}; bare-node=${codexPluginHooks.summary.bare_node_command_plugins.join(',') || 'none'}; posix-only=${(codexPluginHooks.summary.posix_only_command_plugins ?? []).join(',') || 'none'}; empty-windows=${(codexPluginHooks.summary.empty_windows_command_plugins ?? []).join(',') || 'none'}`,
      next_step: codexHookPortabilityNextStep(codexPluginHooks.summary),
    }));
  }

  if (codex.feature_surface.plugin_install_command === true) {
    // Codex >= ~0.137: per-plugin install (add) exists but is not full Claude parity.
    // Enumerate only the per-plugin verbs actually observed so we never overclaim.
    const codexPerPluginVerbList = codexPerPluginVerbs(codex.feature_surface);
    differences.push(parityEntry({
      id: 'codex_plugin_command_partial_parity',
      severity: 'info',
      host: 'codex',
      area: 'plugin-install',
      summary: `Codex exposes per-plugin ${codexPerPluginVerbList.join('/')} plus marketplace add/list/upgrade/remove, but not full Claude plugin parity (no per-plugin update/enable/disable/details/validate/prune).`,
      evidence: `codex plugin add=${Boolean(codex.feature_surface.plugin_install_command)}, list=${Boolean(codex.feature_surface.plugin_list_command)}, remove=${Boolean(codex.feature_surface.plugin_remove_command)}; marketplace add=${Boolean(codex.feature_surface.plugin_marketplace_add)}, list=${Boolean(codex.feature_surface.plugin_marketplace_list)}, upgrade=${Boolean(codex.feature_surface.plugin_marketplace_upgrade)}, remove=${Boolean(codex.feature_surface.plugin_marketplace_remove)}`,
      next_step: `Use per-plugin ${codexPerPluginVerbList.join('/')} where applicable; do not assume update/enable/disable/details/validate/prune exist on Codex.`,
    }));
  } else if (codex.feature_surface.plugin_marketplace === true) {
    // Codex 0.130-0.136: marketplace-only, no per-plugin install/list surface.
    differences.push(parityEntry({
      id: 'codex_marketplace_command_shape',
      severity: 'warning',
      host: 'codex',
      area: 'plugin-install',
      summary: 'Codex exposes marketplace add/upgrade/remove semantics rather than the Claude-style plugin install/list surface.',
      evidence: `codex marketplace add=${Boolean(codex.feature_surface.plugin_marketplace_add)}, upgrade=${Boolean(codex.feature_surface.plugin_marketplace_upgrade)}, remove=${Boolean(codex.feature_surface.plugin_marketplace_remove)}, install=${Boolean(codex.feature_surface.plugin_install_command)}`,
      next_step: 'Render host-specific install/update recommendations instead of a shared install command.',
    }));
  }

  const runtimePlugin = plugins.runtime;
  if (runtimePlugin?.cache?.codex?.status !== 'available' && runtimePlugin?.cache?.codex_tmp_marketplace?.status === 'available') {
    differences.push(parityEntry({
      id: 'codex_plugin_cache_materialization_manual',
      severity: 'warning',
      host: 'codex',
      area: 'plugin-install',
      plugin: 'runtime',
      summary: 'Codex has a marketplace cache for runtime but no per-plugin install cache; this materialization is a host lifecycle step, not a runtime:settings executable action.',
      evidence: `codex-cache=${runtimePlugin.cache.codex.status}, codex-marketplace-cache=${runtimePlugin.cache.codex_tmp_marketplace.status}/${runtimePlugin.cache.codex_tmp_marketplace.manifest_version ?? 'unknown'}, source-present=${Boolean(runtimePlugin.source?.present)}`,
      next_step: 'Do not repeat marketplace add when the marketplace cache is current; start a fresh Codex session or invoke the plugin surface, then re-run runtime:doctor.',
    }));
  }

  if (claude.feature_surface.permission_mode === true || codex.feature_surface.sandbox_flag === true || codex.feature_surface.approval_flag === true) {
    differences.push(parityEntry({
      id: 'host_permission_model_differs',
      severity: 'info',
      host: 'both',
      area: 'permissions',
      summary: 'Claude and Codex expose different permission controls; runtime can preflight them but must not normalize them into one hidden setting.',
      evidence: `claude permission_mode=${Boolean(claude.feature_surface.permission_mode)}, codex sandbox=${Boolean(codex.feature_surface.sandbox_flag)}, codex approval=${Boolean(codex.feature_surface.approval_flag)}`,
      next_step: 'Keep permission proof explicit and direction-aware.',
    }));
  }

  for (const [name, plugin] of Object.entries(plugins)) {
    issues.push(...inspectPluginVersionParity(name, plugin));
  }
  issues.push(...inspectCodexInstallIdentityParity(codexInstallSummary));

  for (const installed of Object.values(claudePluginList)) {
    if (!PLUGIN_NAMES.includes(installed.name)) {
      issues.push(parityEntry({
        id: 'claude_retired_or_unknown_plugin',
        severity: installed.status === 'failed' ? 'warning' : 'info',
        host: 'claude',
        area: 'plugin-install',
        plugin: installed.name,
        summary: `Claude has an agentic-plugins entry that is not in the current runtime plugin set: ${installed.name}.`,
        evidence: `status=${installed.status ?? 'unknown'}, version=${installed.version ?? 'unknown'}, error=${installed.error ?? 'none'}`,
        next_step: 'If this is the retired research plugin, uninstall it from the Claude host cache.',
      }));
    }
  }

  // Mirror the Claude retired/unknown-plugin parity for Codex, but only when the
  // `codex plugin list --json` probe was authoritative (status==='available') —
  // an unavailable list must not manufacture parity claims (ADR-0034).
  if (codexPluginList.status === 'available') {
    for (const installed of Object.values(codexPluginList.entries)) {
      // Only flag entries the host actually has installed — a defensive
      // installed:false entry is not a retired install.
      if (installed.status === 'not_installed') continue;
      if (!PLUGIN_NAMES.includes(installed.name)) {
        issues.push(parityEntry({
          id: 'codex_retired_or_unknown_plugin',
          severity: 'info',
          host: 'codex',
          area: 'plugin-install',
          plugin: installed.name,
          summary: `Codex has an agentic-plugins entry that is not in the current runtime plugin set: ${installed.name}.`,
          evidence: `status=${installed.status ?? 'unknown'}, version=${installed.version ?? 'unknown'}, enabled=${installed.enabled ?? 'unknown'}`,
          next_step: 'If this is a retired plugin, remove it with `codex plugin remove` from the Codex host.',
        }));
      }
    }
  }

  const all = [...issues, ...differences];
  return {
    status: summarizeParityStatus(all),
    issue_count: issues.length,
    difference_count: differences.length,
    issues,
    differences,
  };
}

function inspectPluginVersionParity(name, plugin) {
  const issues = [];
  const claudeSourceVersion = plugin.source?.claude_manifest?.version ?? null;
  const codexSourceVersion = plugin.source?.codex_manifest?.version ?? null;
  const sourceVersion = claudeSourceVersion ?? codexSourceVersion;

  if (claudeSourceVersion && codexSourceVersion && claudeSourceVersion !== codexSourceVersion) {
    issues.push(parityEntry({
      id: 'source_manifest_version_mismatch',
      severity: 'blocked',
      host: 'both',
      area: 'version',
      plugin: name,
      summary: `${name} source manifests disagree between Claude and Codex.`,
      evidence: `claude=${claudeSourceVersion}, codex=${codexSourceVersion}`,
      next_step: 'Align .claude-plugin/plugin.json and .codex-plugin/plugin.json before publishing.',
    }));
  }

  if (plugin.marketplace.claude?.version && sourceVersion && plugin.marketplace.claude.version !== sourceVersion) {
    issues.push(parityEntry({
      id: 'claude_marketplace_version_drift',
      severity: 'warning',
      host: 'claude',
      area: 'version',
      plugin: name,
      summary: `${name} Claude marketplace version differs from source manifest.`,
      evidence: `marketplace=${plugin.marketplace.claude.version}, source=${sourceVersion}`,
      next_step: 'Run sync/validate version tooling before release.',
    }));
  }

  if (plugin.installed.claude_plugin_list?.status === 'failed') {
    issues.push(parityEntry({
      id: 'claude_plugin_failed_to_load',
      severity: 'blocked',
      host: 'claude',
      area: 'plugin-install',
      plugin: name,
      summary: `${name} is present in Claude plugin list but failed to load.`,
      evidence: plugin.installed.claude_plugin_list.error ?? 'Claude plugin list reported failed status',
      next_step: 'Fix or uninstall the failed Claude plugin entry before relying on Claude-side parity.',
    }));
  }

  const claudeInstalledVersion = plugin.installed.claude_plugin_list?.version ?? plugin.cache.claude?.latest?.manifest_version ?? null;
  issues.push(...compareInstalledVersion({
    plugin: name,
    host: 'claude',
    actual: claudeInstalledVersion,
    expected: sourceVersion,
    source: 'Claude installed/cache version',
  }));
  // No Codex comparison against the source manifest (ADR-0061 §Decision 4): a Codex
  // install is judged against its catalog pin — `codex_install_*` below — and an
  // unpinned catalog leaves its currentness unknown, never stale against a checkout
  // that may be ahead of every release.

  return issues;
}

// The sibling lookups a Codex-installed plugin makes, by caller: each row names the
// locator file that makes it. Every one of these locators follows ADR-0061 §Decision 3 —
// its own host's install cache first, the other host's cache only when its own host has
// no such sibling installed. (runtime's peer-execution-context is absent on purpose: each
// companion direction reads only its own host's cache and never crosses; image resolves
// companions only to reach Codex from Claude.)
const CODEX_SIBLING_EDGES = [
  { caller: 'attention', sibling: 'runtime', locator: 'scripts/discover-runtime.mjs' },
  { caller: 'designer', sibling: 'runtime', locator: 'scripts/discover-runtime.mjs' },
  { caller: 'engineer', sibling: 'runtime', locator: 'scripts/discover-runtime.mjs' },
  { caller: 'founder', sibling: 'runtime', locator: 'scripts/discover-runtime.mjs' },
  { caller: 'orchestrator', sibling: 'runtime', locator: 'scripts/discover-runtime.mjs' },
  { caller: 'orchestrator', sibling: 'engineer', locator: 'scripts/discover-engineer.mjs' },
  { caller: 'engineer', sibling: 'orchestrator', locator: 'scripts/parent-writeback.mjs' },
  { caller: 'designer', sibling: 'companions', locator: 'scripts/dispatch-peer.mjs' },
  { caller: 'engineer', sibling: 'companions', locator: 'scripts/dispatch-peer.mjs' },
  { caller: 'founder', sibling: 'companions', locator: 'scripts/dispatch-peer.mjs' },
  { caller: 'orchestrator', sibling: 'companions', locator: 'scripts/dispatch-peer.mjs' },
  { caller: 'runtime', sibling: 'engineer', locator: 'scripts/doctor.mjs' },
];

// ADR-0061 §Decision 4: "Where a Codex-hosted caller resolved a sibling from the Claude
// cache, diagnostics say so." Doctor runs no plugin's locator (it executes no installed
// plugin code), so this is a PREDICTION from the install caches, labeled as one: each
// Codex-installed caller's sibling resolves from the Codex cache when Codex has it,
// else from the Claude cache (the cross-host fallback), else not at all. What it cannot
// see is stated in `basis` — an AGENTIC_*_ROOT override in the Codex session wins, and
// a locator's capability filter can fail closed where this predicts a root. The locators
// report their actual resolution themselves, on stderr, when they cross.
function predictCodexSiblingResolution(plugins) {
  const edges = [];
  for (const edge of CODEX_SIBLING_EDGES) {
    if (!codexPackageInstalled(plugins?.[edge.caller])) continue;
    const sibling = plugins?.[edge.sibling];
    const predicted = sibling?.cache?.codex?.status === 'available'
      ? 'codex-cache'
      : sibling?.cache?.claude?.status === 'available' ? 'claude-cache' : 'none';
    edges.push({ ...edge, predicted_source: predicted, cross_host_fallback: predicted === 'claude-cache' });
  }
  return {
    basis: 'predicted from the Claude and Codex install caches; an AGENTIC_*_ROOT override in the Codex session, or a locator capability filter, can change the actual resolution',
    edges,
    cross_host: edges.filter((edge) => edge.cross_host_fallback),
  };
}

/**
 * The report-level view of ADR-0061 §Decision 4: the Codex catalog's pin phase, the
 * per-plugin currentness from `plugins.<p>.codex_install`, and the predicted sibling
 * resolution. Built from the machine probe's facts; null only when there were none.
 */
function summarizeCodexInstallIdentity({ codexInstallIdentity, plugins }) {
  if (!codexInstallIdentity) return null;
  const perPlugin = {};
  const invalid = [];
  const unpinned = [];
  for (const [name, fact] of Object.entries(codexInstallIdentity.plugins ?? {})) {
    const target = fact.catalog_target ?? {};
    if (target.status === 'invalid') invalid.push({ plugin: name, reason: target.reason });
    if (target.status === 'unpinned') unpinned.push(name);
    const identity = fact.content_identity ?? {};
    perPlugin[name] = {
      currentness: fact.currentness,
      target_status: target.status ?? null,
      target_ref: target.ref ?? null,
      target_sha: target.sha ?? null,
      target_version: target.version ?? null,
      installed_status: fact.installed?.status ?? null,
      installed_version: fact.installed?.version ?? null,
      installed_source: fact.installed?.source ?? null,
      identity_status: identity.status ?? null,
      identity_reason: identity.reason ?? null,
      identity_detail: identity.status === 'mismatch'
        ? `missing=${identity.missing_count}, extra=${identity.extra_count}, differing=${identity.differing_count}, mode-differing=${identity.mode_differing_count}`
        : null,
    };
  }
  return {
    catalog_read_status: codexInstallIdentity.catalog_read_status,
    pin_phase: codexInstallIdentity.pin_phase,
    snapshot_root_registered: codexInstallIdentity.snapshot_root_registered,
    // C52: the ADR-0061 phase read from the registered snapshot, and the diagnosis. Absent
    // from an older runtime's probe, which then has no phase evidence at all.
    ...(codexInstallIdentity.pin_diagnosis ? {
      pin_diagnosis: codexInstallIdentity.pin_diagnosis,
      phase_evidence: codexInstallIdentity.phase_evidence ?? null,
    } : {}),
    invalid,
    unpinned: unpinned.sort(),
    plugins: perPlugin,
    sibling_resolution: predictCodexSiblingResolution(plugins),
  };
}

// C52 — the words the text report puts after the catalog's pin phase. A summary without
// `pin_diagnosis` comes from a runtime that read no phase evidence: never a regression.
const CODEX_PIN_DIAGNOSIS_NOTES = {
  'regression': ' (after activation: the canonical catalog lost its pins)',
  'before-activation': ' (before activation: currentness unknown, not stale)',
  'local-override': ' (local override: registered from a local source, not the canonical remote; currentness unknown, not stale)',
  'provenance-unknown': ' (provenance unknown: no canonical registration resolved; currentness unknown, not stale)',
  'not-registered': ' (no agentic-plugins marketplace registered)',
  'no-root': ' (canonical registration without a snapshot root: currentness unknown, not stale)',
  'unreadable': ' (the registered catalog could not be read: currentness unknown, not stale)',
  'partial': ' (not every entry is a named local one: currentness unknown, not stale)',
};

// The registered marketplace name the upgrade command names: the canonical row's own,
// when it is a plain name, else agentic-plugins.
function codexMarketplaceNameForCommand(name) {
  return typeof name === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(name) ? name : 'agentic-plugins';
}

function codexPinPhaseNote(summary) {
  const diagnosis = summary.pin_diagnosis?.diagnosis ?? null;
  if (diagnosis === null) {
    return summary.pin_phase && summary.pin_phase !== 'pinned' ? ' (no phase evidence: currentness unknown, not stale)' : '';
  }
  if (diagnosis === 'phase-unknown') {
    return ` (activation phase unknown (${summary.pin_diagnosis.reason_code ?? 'unknown'}): currentness unknown, not stale)`;
  }
  return CODEX_PIN_DIAGNOSIS_NOTES[diagnosis] ?? '';
}

// C54 — the revision the registered snapshot's install record names, with that commit's
// date and the record's ref, at info level only: no parity entry, never a warning. A
// refresh Codex starts at `codex exec` can fail silently (a slow link); doctor reads
// offline, so it can show how old the recorded commit is but never whether a newer
// revision exists. Nothing is printed for a snapshot that moved during the read, or one
// with no valid install record.
export function codexSnapshotRevisionLine(evidence) {
  if (!evidence || !['read', 'absent', 'invalid'].includes(evidence.status)) return null;
  if (typeof evidence.revision !== 'string' || evidence.revision.length === 0) return null;
  const committed = typeof evidence.revision_committed_at === 'string' ? `committed ${evidence.revision_committed_at}` : 'commit date unknown';
  return `- snapshot: recorded revision=${evidence.revision.slice(0, 12)} (${committed}); recorded ref=${evidence.ref_name ?? 'default'}`
    + ` (info: doctor reads offline and cannot tell whether a newer revision exists; a refresh at codex exec start can fail silently;`
    + ` to refresh, run \`codex plugin marketplace upgrade ${codexMarketplaceNameForCommand(evidence.marketplace_name)}\`, which reports a failure)`;
}

// ADR-0061 §Decision 4 as host-parity entries. An unpinned catalog (before
// activation) produces none: its currentness is unknown, which is not a failure.
export function inspectCodexInstallIdentityParity(summary) {
  const issues = [];
  if (!summary) return issues;
  // C52: only a canonical catalog whose every entry is local, read from a snapshot whose
  // phase marker says activation happened, is a regression. A local override, an
  // unreadable catalog, a snapshot that moved during the read, and a report with no phase
  // evidence raise nothing: their currentness is unknown, not stale.
  if (summary.pin_diagnosis?.diagnosis === 'regression') {
    const evidence = summary.phase_evidence ?? {};
    issues.push(parityEntry({
      id: 'codex_catalog_unpinned_after_activation',
      severity: 'warning',
      host: 'codex',
      area: 'version',
      summary: 'The registered canonical Codex catalog has no release pins, but its snapshot says ADR-0061 activation happened: the catalog lost its pins after activation.',
      evidence: `revision=${evidence.revision ? String(evidence.revision).slice(0, 12) : 'unknown'}, ref=${evidence.ref_name ?? 'default'}`,
      next_step: `Publisher: follow the marker-without-pins recovery in docs/runbooks/codex-pin-activation.md. Consumer: once a corrected revision exists for the configured ref, run \`codex plugin marketplace upgrade ${codexMarketplaceNameForCommand(evidence.marketplace_name)}\`, then re-run runtime:doctor.`,
    }));
  }
  if (summary.pin_phase === 'mixed') {
    issues.push(parityEntry({
      id: 'codex_catalog_pin_mixed',
      severity: 'warning',
      host: 'codex',
      area: 'version',
      summary: 'The registered Codex catalog mixes local entries with release pins, which no valid catalog does.',
      evidence: `pin_phase=mixed; unpinned=${summary.unpinned.join(',') || 'none'}`,
      next_step: 'Refresh the Codex marketplace; if the catalog on main is mixed, the release catalog sync needs repair (ADR-0061 §Decision 2).',
    }));
  }
  for (const entry of summary.invalid) {
    issues.push(parityEntry({
      id: 'codex_catalog_pin_invalid',
      severity: 'warning',
      host: 'codex',
      area: 'version',
      plugin: entry.plugin,
      summary: `${entry.plugin}'s Codex catalog pin is malformed, so its install cannot be checked against a release.`,
      evidence: entry.reason,
      next_step: 'Repair the catalog entry with the release catalog sync; runtime does not fall back to a repository or clone manifest.',
    }));
  }
  const byCurrentness = (value) => Object.entries(summary.plugins).filter(([, fact]) => fact.currentness === value);
  for (const [plugin, fact] of byCurrentness('behind')) {
    issues.push(parityEntry({
      id: 'codex_install_behind_catalog_target',
      severity: 'warning',
      host: 'codex',
      area: 'version',
      plugin,
      summary: `${plugin} Codex install is older than the release its catalog pins: a materialization across a version change did not complete.`,
      evidence: `installed=${fact.installed_version} (${fact.installed_source}), catalog=${fact.target_ref}@${fact.target_sha}`,
      next_step: 'Codex installs the pin when it reinstalls from the marketplace (a marketplace revision change, or removing and re-adding the plugin); then re-run runtime:doctor.',
    }));
  }
  for (const [plugin, fact] of byCurrentness('ahead')) {
    issues.push(parityEntry({
      id: 'codex_install_ahead_of_catalog_target',
      severity: 'info',
      host: 'codex',
      area: 'version',
      plugin,
      summary: `${plugin} Codex install is newer than the release its catalog pins.`,
      evidence: `installed=${fact.installed_version} (${fact.installed_source}), catalog=${fact.target_ref}@${fact.target_sha}`,
      next_step: 'Confirm the install came from a deliberate local override; a catalog pin never moves to an older version.',
    }));
  }
  for (const [plugin, fact] of byCurrentness('content-mismatch')) {
    issues.push(parityEntry({
      id: 'codex_install_content_mismatch',
      severity: 'warning',
      host: 'codex',
      area: 'version',
      plugin,
      summary: `${plugin} Codex install carries the pinned version but not the pinned bytes: a same-version repair did not complete.`,
      evidence: `version=${fact.installed_version}, catalog=${fact.target_ref}@${fact.target_sha}, ${fact.identity_detail}`,
      next_step: 'Codex re-materializes the pin when it reinstalls from the marketplace (a marketplace revision change, or removing and re-adding the plugin); then re-run runtime:doctor.',
    }));
  }
  for (const [plugin, fact] of byCurrentness('content-unverified')) {
    issues.push(parityEntry({
      id: 'codex_install_content_unverified',
      severity: 'info',
      host: 'codex',
      area: 'version',
      plugin,
      summary: `${plugin} Codex install carries the pinned version, but its bytes could not be checked against the pinned commit; a matching version alone is not content identity.`,
      evidence: `version=${fact.installed_version}, catalog=${fact.target_ref}@${fact.target_sha}, reason=${fact.identity_reason}`,
      next_step: 'Resolve the reason above (the marketplace clone must hold the pinned commit, and git must be runnable), then re-run runtime:doctor.',
    }));
  }
  if (summary.sibling_resolution.cross_host.length > 0) {
    issues.push(parityEntry({
      id: 'codex_sibling_cross_host_fallback',
      severity: 'warning',
      host: 'codex',
      area: 'plugin-install',
      summary: 'A Codex-installed plugin would resolve a sibling from the Claude cache, whose copy is not pinned to a release.',
      evidence: summary.sibling_resolution.cross_host.map((edge) => `${edge.caller}->${edge.sibling}`).join(', '),
      next_step: 'Install the named sibling on Codex so each resolves from the Codex install cache (ADR-0061 §Decision 3).',
    }));
  }
  return issues;
}

// The per-plugin verbs Codex actually exposes, in declared order. Used so output
// enumerates only detected subcommands and never overclaims (e.g. summarizing
// "add/list/remove" when only `add` was observed). Exported so settings reuses the
// same single source of truth instead of re-enumerating the verbs inline.
export function codexPerPluginVerbs(featureSurface) {
  return [
    featureSurface.plugin_install_command && 'add',
    featureSurface.plugin_list_command && 'list',
    featureSurface.plugin_remove_command && 'remove',
  ].filter(Boolean);
}

function buildPluginCommandSurface({ claude, codex, plugins, hostParity, codexPluginHooks, settingsRuns, marketplaceRegistration = null }) {
  const claudeSurfaceStatus = buildClaudePluginCliSurfaceStatus(claude);
  const claudeSurfaceAvailable = claudeSurfaceStatus === 'available';
  // Codex >= ~0.137 exposes per-plugin `codex plugin add` (install); older hosts are
  // marketplace-only. Recognition is keyed on the observed command surface, not version.
  const codexHasPerPlugin = Boolean(codex.feature_surface.plugin_install_command);
  const codexPerPluginVerbList = codexPerPluginVerbs(codex.feature_surface);
  const codexPerPluginVerbText = codexPerPluginVerbList.join('/') || 'install';
  return {
    schema_version: 'runtime-plugin-command-surface-1.4',
    claude: {
      status: claudeSurfaceStatus,
      mode: claudeSurfaceStatus === 'unavailable'
        ? 'unavailable'
        : claude.feature_surface.plugin_install_command || claude.feature_surface.plugin_list_command
        ? 'per-plugin-command'
        : 'unknown',
      supports: {
        install_plugin: claudeSurfaceAvailable && Boolean(claude.feature_surface.plugin_install_command),
        update_plugin: claudeSurfaceAvailable && Boolean(claude.feature_surface.plugin_update_command),
        uninstall_plugin: claudeSurfaceAvailable && Boolean(claude.feature_surface.plugin_uninstall_command),
        list_plugin: claudeSurfaceAvailable && Boolean(claude.feature_surface.plugin_list_command),
        marketplace_add: false,
        marketplace_upgrade: false,
        marketplace_remove: false,
      },
      observed_surfaces: {
        cli_plugin: claude.plugin.status,
        slash_plugin: claude.plugin_surface?.status ?? 'unknown',
      },
      materialization: claudeSurfaceAvailable
        ? {
            status: 'host-native-plugin-command',
            executable_by_settings: true,
            reason: 'Claude exposes plugin install/update/list CLI commands that can materialize the host plugin cache.',
          }
        : {
            status: 'blocked',
            executable_by_settings: false,
            reason: claude.plugin?.reason ?? claude.plugin_surface?.reason ?? 'Claude plugin CLI command surface could not be verified.',
            next_step: 'Retry plugin management from a Claude Code environment that supports claude plugin commands.',
          },
    },
    codex: {
      status: codex.plugin.status,
      mode: codexHasPerPlugin
        ? 'per-plugin-and-marketplace'
        : codex.feature_surface.plugin_marketplace
        ? 'marketplace-only'
        : 'unknown',
      supports: {
        install_plugin: Boolean(codex.feature_surface.plugin_install_command),
        list_plugin: Boolean(codex.feature_surface.plugin_list_command),
        remove_plugin: Boolean(codex.feature_surface.plugin_remove_command),
        // Codex has no per-plugin update verb (marketplace upgrade only); kept explicit
        // so the non-parity with Claude is visible in the data, not just in `limits`.
        update_plugin: false,
        marketplace_add: Boolean(codex.feature_surface.plugin_marketplace_add),
        marketplace_list: Boolean(codex.feature_surface.plugin_marketplace_list),
        marketplace_upgrade: Boolean(codex.feature_surface.plugin_marketplace_upgrade),
        marketplace_remove: Boolean(codex.feature_surface.plugin_marketplace_remove),
      },
      materialization: buildCodexCacheMaterialization(plugins.runtime, { perPluginSurface: codexHasPerPlugin }),
      limits: codexHasPerPlugin
        ? [
            `Codex exposes per-plugin ${codexPerPluginVerbText} plus marketplace add/list/upgrade/remove; it does not expose per-plugin update/enable/disable/details/validate/prune, so this is not full Claude plugin parity.`,
            'runtime:settings recognizes the per-plugin surface but does not auto-execute codex plugin add; Codex cache materialization stays a manual or fresh-session step (execution wiring is a deferred follow-up).',
          ]
        : [
            'Codex marketplace add/upgrade updates marketplace cache evidence, not a per-plugin install cache by itself.',
            'runtime:settings intentionally keeps Codex cache materialization manual unless the host exposes an explicit per-plugin install/update command.',
          ],
    },
    manual_followups: buildPluginCommandSurfaceManualFollowups({
      claudeSurfaceAvailable,
      plugins,
      marketplaceRegistration,
      hostParity,
      codexPluginHooks,
      settingsRuns,
    }),
  };
}

function buildClaudePluginCliSurfaceStatus(claude) {
  if (claude.status !== 'available') return claude.status;
  if (claude.plugin.status !== 'available') return claude.plugin.status;
  if (claude.feature_surface.plugin_install_command || claude.feature_surface.plugin_list_command) return 'available';
  if (claude.plugin_surface?.status === 'available') return 'available';
  return 'unknown';
}

function buildPluginCommandSurfaceManualFollowups({ claudeSurfaceAvailable, plugins, marketplaceRegistration = null, hostParity, codexPluginHooks, settingsRuns }) {
  const followups = [];
  const pluginCommands = claudeSurfaceAvailable ? [] : buildClaudePluginSurfaceCommands(plugins, marketplaceRegistration);
  if (pluginCommands.length > 0) {
    followups.push({
      id: 'claude-plugin-surface-unavailable',
      host: 'claude',
      status: 'manual_required',
      reason: 'Claude plugin CLI command surface is unavailable to runtime:doctor in this environment.',
      environment: 'Open a Claude Code environment that supports claude plugin commands.',
      commands: pluginCommands,
      verify: 'Re-run runtime:doctor or runtime:settings after completing the commands.',
    });
  }
  const cleanupCommands = buildClaudeRetiredPluginCleanupCommands(hostParity?.issues ?? []);
  if (cleanupCommands.length > 0) {
    followups.push({
      id: 'claude-retired-plugin-cleanup',
      host: 'claude',
      status: 'manual_required',
      reason: 'Claude has retired or unknown agentic-plugins entries that runtime:doctor will not uninstall automatically.',
      environment: 'Open a Claude Code environment that supports claude plugin commands.',
      commands: cleanupCommands,
      verify: 'Re-run runtime:doctor or runtime:settings after completing the commands.',
    });
  }
  const hookFollowup = buildCodexHookReviewManualFollowup(codexPluginHooks, 'runtime:doctor', settingsRuns, plugins);
  if (hookFollowup) followups.push(hookFollowup);
  return followups;
}

// The update target is the registered Claude catalog's version, as runtime:settings'
// (machine-bootstrap-contract.md §1.4.1): with no catalog version there is no update to
// advise, and the checkout's source manifest is never one.
function buildClaudePluginSurfaceCommands(plugins, marketplaceRegistration = null) {
  const commands = [];
  for (const name of PLUGIN_NAMES) {
    const plugin = plugins[name];
    const catalogVersion = marketplaceRegistration?.claude?.catalog?.versions?.[name] ?? null;
    const claudeInstalled = plugin?.installed?.claude_plugin_list ?? null;
    const claudeCacheLatest = plugin?.cache?.claude?.latest ?? null;
    const claudeVersion = claudeInstalled?.version ?? claudeCacheLatest?.manifest_version ?? null;
    // C15: with the Claude list unknown, a missing row is no absence to install over.
    if (!claudeInstalled && !claudeCacheLatest && plugin?.installed?.claude_list?.status !== 'unknown') {
      commands.push(`claude plugin install ${name}@agentic-plugins`);
    } else if (catalogVersion && claudeVersion && semverCompare(String(claudeVersion), String(catalogVersion)) < 0) {
      commands.push(`claude plugin update ${name}@agentic-plugins`);
    }
  }
  return uniqueStrings(commands);
}

function buildClaudeRetiredPluginCleanupCommands(issues) {
  const commands = [];
  for (const issue of issues) {
    if (issue.id !== 'claude_retired_or_unknown_plugin') continue;
    if (issue.host !== 'claude') continue;
    if (!issue.plugin) continue;
    commands.push(`claude plugin uninstall ${issue.plugin}@agentic-plugins`);
  }
  return uniqueStrings(commands);
}

function buildCodexHookReviewManualFollowup(codexPluginHooks, surface, settingsRuns = null, plugins = null) {
  const bundled = codexPluginHooks?.summary?.bundled_plugins ?? [];
  if (bundled.length === 0 || codexPluginHooks?.status !== 'ready') return null;
  // Read the SINGLE currency verdict computed in inspectSettingsRuns rather than recomputing
  // it here: the two must never disagree (a doctor that says `attested` in one surface and
  // "re-review required" in another is exactly the inconsistency S8a4 §SCOPE-3 closes).
  if (settingsRuns?.codex_hook_review?.current === true) return null;
  const reviewTargets = codexPluginHooks?.review_targets ?? [];
  // One shared hint derived from the ONE gate predicate (S8a5) — the per-handler
  // grain, plus the unavailable-trust-store case, phrased once for both surfaces.
  const hookStateHint = codexHookStateAttestHint(codexPluginHooks?.hook_state ?? null);
  return {
    id: 'codex-hook-review',
    host: 'codex',
    status: 'manual_check',
    reason: `Codex plugin hooks are packaged and the stage-appropriate hook gate is enabled, but ${surface} cannot verify active-session hook review/trust state.`,
    environment: 'Open the active Codex session for this repository.',
    commands: ['/hooks'],
    verify: `Review/trust bundled hooks for ${bundled.join(', ')} (${reviewTargets.length} review target(s)); if /hooks shows "New hook - review required", review each new hook first. Do not attest from /hooks Installed counts alone, including Active=0 output.${hookStateHint} Then run runtime:settings --attest-codex-hook-review and rerun runtime:doctor.`,
    review_targets: reviewTargets,
  };
}

// The Codex /hooks attestation currency mirror (machine-bootstrap-contract.md §8.2, S8a4).
// It must reach the SAME verdict the completion reducer's recomputeHookAttestation reaches,
// on the SAME evidence: an attestation is an operator claim bound to specific versions, and
// hook trust is version-bound (ADR-0030). `codexCliVersion` is the STRICTLY parsed current
// Codex CLI version — the same value the producer bound — so the mirror and producer agree.
function getCurrentCodexHookReviewAttestation(settingsRuns, codexPluginHooks, plugins, codexCliVersion = null) {
  const attestation = settingsRuns?.codex_hook_review?.latest ?? null;
  if (!attestation || attestation.attested !== true || attestation.status !== 'attested') {
    return { current: false, reason: 'missing', attestation: null };
  }
  // Hook-state evidence gate (S8a5) — the ONE shared predicate (see
  // evaluateCodexHookStateGate) settings' producer gate also consults, so a machine
  // that can be attested is exactly a machine whose attestation reads current. It
  // blocks on an unobservable trust store (absent report or config_status !==
  // 'available' — an ABSENT report must not skip the gate: zero evidence reading as
  // current is the opposite of the reducer's verdict on the same machine) and on any
  // explicitly disabled handler at the per-handler grain (`disabled_handlers` is a
  // strict superset of the group-state `expected_disabled` count, which missed a
  // handler disabled beside an enabled sibling).
  const hookStateGate = evaluateCodexHookStateGate(codexPluginHooks?.hook_state ?? null);
  if (hookStateGate.blocked) {
    return { current: false, reason: hookStateGate.reason, attestation };
  }
  // An installed plugin whose hooks cannot be read (ADR-0061 S3): the covered set is
  // unknown, so no attestation of it is current, however well the rest matches.
  if ((codexPluginHooks?.summary?.install_unreadable_plugins ?? []).length > 0) {
    return { current: false, reason: 'installed_hooks_unreadable', attestation };
  }
  const expectedPlugins = codexPluginHooks?.summary?.bundled_plugins ?? [];
  // Prefer the canonical attested_plugins set; fall back to legacy bundled_plugins so a
  // pre-S8a4 attestation still resolves its covered set during the compat window.
  const attestedPlugins = attestation.attested_plugins ?? attestation.bundled_plugins ?? [];
  if (!sameStringSet(expectedPlugins, attestedPlugins)) {
    return { current: false, reason: 'plugin_set_changed', attestation };
  }
  // Codex CLI version binding — the dead-pipe repair's core. A legacy attestation with no
  // bound codex version, or a machine whose Codex version cannot be resolved, is NEVER
  // current: an attestation that cannot name the Codex it was made against is not proof,
  // and a null-vs-null match is two unknowns agreeing, not evidence nothing changed.
  const boundCodex = attestation.bound_versions?.codex ?? null;
  if (boundCodex === null || codexCliVersion === null || boundCodex !== codexCliVersion) {
    return { current: false, reason: 'codex_cli_version_changed', attestation };
  }
  // Per-plugin versions resolved through the SAME list authority the producer bound with
  // (§SCOPE-2), preferring the canonical bound map and falling back to the legacy flat map.
  const boundPlugins = attestation.bound_versions?.plugins?.codex ?? null;
  for (const pluginName of expectedPlugins) {
    const attested = (boundPlugins?.[pluginName] ?? attestation.plugin_versions?.[pluginName]) ?? null;
    const resolvedActual = resolveCodexInstalledVersionFromMatrix(plugins?.[pluginName]);
    // The authority's attestable verdict is CONSUMED, not just its version (S8a5
    // refine-verify, peer finding): a plugin the Codex list reports disabled resolves
    // to its version with attestable:false — reading only `.version` let a disabled
    // plugin with a matching version stay `current` here while the completion reducer
    // staled the same machine on plugin state ("a disabled plugin loads no hooks").
    if (!resolvedActual.attestable) {
      return { current: false, reason: 'plugin_not_attestable', attestation };
    }
    const actual = resolvedActual.version;
    if (attested === null || actual === null || attested !== actual) {
      return { current: false, reason: 'plugin_version_changed', attestation };
    }
  }
  return { current: true, reason: null, attestation };
}

// The ONE place doctor decides an attestation's currency, so every doctor surface reads the
// same verdict (§SCOPE-3). Consumers get an operator-facing `status` (attested only when the
// claim still holds, else stale), the boolean `current`, and the machine `currency_reason`.
function buildCodexHookReviewCurrency({ latestCodexHookReview, codexPluginHooks, plugins, codexCliVersion }) {
  if (!latestCodexHookReview) {
    return { status: 'missing', current: false, currency_reason: 'missing', latest: null };
  }
  const verdict = getCurrentCodexHookReviewAttestation(
    { codex_hook_review: { latest: latestCodexHookReview } },
    codexPluginHooks,
    plugins,
    codexCliVersion,
  );
  return {
    status: verdict.current ? 'attested' : 'stale',
    current: verdict.current,
    currency_reason: verdict.reason,
    latest: latestCodexHookReview,
  };
}

function compareInstalledVersion({ plugin, host, actual, expected, source }) {
  if (!actual || !expected || actual === expected) return [];
  const cmp = semverCompare(actual, expected);
  // Equal precedence (build metadata aside) is neither older nor newer.
  if (cmp === 0) return [];
  const stale = cmp < 0;
  return [parityEntry({
    id: stale ? 'installed_plugin_stale' : 'installed_plugin_version_ahead',
    severity: stale ? 'warning' : 'info',
    host,
    area: 'version',
    plugin,
    summary: `Development diagnostic: ${plugin} ${host} ${stale ? 'installed/cache version is older than' : 'installed/cache version is newer than'} this checkout's source manifest.`,
    evidence: `${source}=${actual}, source=${expected}`,
    next_step: stale
      ? "Only if you mean to run this checkout's code: update or reinstall the plugin in that host from this checkout. Release currentness is runtime:settings' registered-catalog check, not this comparison."
      : "Checkout-specific: confirm the host install was meant to be ahead of this checkout only if you mean to run this checkout's code; a checkout older than the installed release shows this normally.",
  })];
}

function parityEntry({ id, severity, host, area, plugin = null, summary, evidence, next_step }) {
  return {
    id,
    severity,
    host,
    area,
    plugin,
    summary,
    evidence: sanitizeValue(evidence),
    next_step,
  };
}

function summarizeParityStatus(entries) {
  if (entries.some((entry) => entry.severity === 'blocked')) return 'blocked';
  if (entries.some((entry) => entry.severity === 'warning')) return 'warning';
  return 'pass';
}

async function inspectWorkflowLedgers({ repoRoot, now, staleGraceMs }) {
  return {
    engineer: await inspectWorkflowNamespace({
      repoRoot,
      plugin: 'engineer',
      legacyNamespace: 'agentic-engineer',
      expectedPlugin: 'engineer',
      now,
      staleGraceMs,
    }),
    orchestrator: await inspectWorkflowNamespace({
      repoRoot,
      plugin: 'orchestrator',
      legacyNamespace: 'agentic-orchestrator',
      expectedPlugin: 'orchestrator',
      now,
      staleGraceMs,
    }),
  };
}

async function inspectSettingsRuns({ repoRoot, codexPluginHooks = null, plugins = null, codexCliVersion = null }) {
  const root = join(repoRoot, '.agentic-plugins', 'runs', 'settings');
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (err) {
    return {
      status: 'missing',
      root,
      count: 0,
      malformed: 0,
      latest: null,
      codex_hook_review: { status: 'missing', current: false, currency_reason: 'missing', latest: null },
      error: err.code ?? err.message,
    };
  }

  const runs = [];
  let malformed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !SETTINGS_RUN_ID_RE.test(entry.name)) continue;
    const artifactPath = join(root, entry.name, 'settings.json');
    const artifact = await readJsonIfExists(artifactPath);
    if (!artifact.ok) {
      malformed++;
      runs.push({
        run_id: entry.name,
        status: 'blocked',
        artifact_pointer: pointer(repoRoot, artifactPath),
        selected_at: null,
        selected_at_ms: runIdTimestampMs(entry.name) ?? 0,
        plugin_management: emptySettingsPluginManagement(),
        plugin_cleanup: emptySettingsPluginCleanup(),
        codex_hook_review: emptySettingsCodexHookReview(),
        reason: artifact.reason,
      });
      continue;
    }
    const summary = await summarizeSettingsArtifact({
      repoRoot,
      runId: entry.name,
      artifactPath,
      artifact: artifact.json,
    });
    if (summary.status === 'blocked') malformed++;
    runs.push(summary);
  }

  if (runs.length === 0) {
    return {
      status: malformed > 0 ? 'blocked' : 'empty',
      root,
      count: 0,
      malformed,
      latest: null,
      codex_hook_review: { status: 'missing', current: false, currency_reason: 'missing', latest: null },
    };
  }

  runs.sort((a, b) => b.selected_at_ms - a.selected_at_ms || b.run_id.localeCompare(a.run_id));
  const latest = runs[0];
  const latestCodexHookReview = runs.find((run) => run.codex_hook_review?.attested === true && run.codex_hook_review?.status === 'attested')?.codex_hook_review ?? null;
  // machine-bootstrap-contract.md §1.5 part 3 — the load-bearing reader migration.
  // An interrupted write-ahead run (planned / in-progress) has zero failures and
  // MUST NOT read as available; a plan-hash `refused` run and a plugin-management
  // `blocked` action likewise need operator attention.
  const latestInterrupted = latest.terminal === false || SETTINGS_EXECUTION_NONTERMINAL_STATUSES.has(latest.status);
  const latestRefused = latest.status === 'refused';
  const status = malformed > 0
    ? 'blocked'
    : latestInterrupted
      || latestRefused
      || latest.plugin_management.failed > 0
      || latest.plugin_management.blocked > 0
      || latest.plugin_cleanup.failed > 0
      || latest.plugin_cleanup.blocked > 0
      || (latest.codex_hook_review.requested && latest.codex_hook_review.status !== 'attested')
      ? 'needs_attention'
      : 'available';
  return {
    status,
    root,
    count: runs.length,
    malformed,
    latest,
    interrupted: latestInterrupted,
    recovery: latestInterrupted
      ? 'Latest settings execution is a nonterminal write-ahead record (interrupted run). Its journal names what landed; re-run runtime:settings to re-probe and re-plan the remaining actions — nothing is auto-rolled-back (machine-bootstrap-contract.md §1.5).'
      : null,
    codex_hook_review: buildCodexHookReviewCurrency({
      latestCodexHookReview,
      codexPluginHooks,
      plugins,
      codexCliVersion,
    }),
  };
}

async function inspectDoctorRuns({ repoRoot }) {
  const root = join(repoRoot, '.agentic-plugins', 'runs', 'doctor');
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (err) {
    return {
      status: 'missing',
      root,
      count: 0,
      malformed: 0,
      latest: null,
      latest_report: null,
      error: err.code ?? err.message,
    };
  }

  const runs = [];
  let malformed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !DOCTOR_RUN_ID_RE.test(entry.name)) continue;
    const artifactPath = join(root, entry.name, 'doctor.json');
    const artifact = await readJsonIfExists(artifactPath);
    if (!artifact.ok || !isDoctorArtifact(artifact.json)) {
      malformed++;
      runs.push({
        run_id: entry.name,
        status: 'blocked',
        artifact_pointer: pointer(repoRoot, artifactPath),
        selected_at: null,
        selected_at_ms: runIdTimestampMs(entry.name) ?? 0,
        reason: artifact.ok ? 'invalid doctor artifact schema' : artifact.reason,
      });
      continue;
    }
    const selectedAt = artifactTimestampMs(artifact.json, entry.name);
    runs.push({
      run_id: sanitizeValue(artifact.json.run_id) ?? entry.name,
      status: sanitizeValue(artifact.json.status) ?? 'recorded',
      artifact_pointer: pointer(repoRoot, artifactPath),
      selected_at: selectedAt === null ? null : new Date(selectedAt).toISOString(),
      selected_at_ms: selectedAt ?? 0,
      runtime_version: sanitizeValue(artifact.json.runtime_version),
      report: artifact.json.report,
    });
  }

  if (runs.length === 0) {
    return {
      status: malformed > 0 ? 'blocked' : 'empty',
      root,
      count: 0,
      malformed,
      latest: null,
      latest_report: null,
    };
  }

  runs.sort((a, b) => b.selected_at_ms - a.selected_at_ms || b.run_id.localeCompare(a.run_id));
  const latest = runs[0];
  return {
    status: malformed > 0 ? 'blocked' : 'available',
    root,
    count: runs.length,
    malformed,
      latest: summarizeDoctorRun(latest),
      internal_runs: runs.filter((run) => run.report),
    };
}

function summarizeDoctorRun(run) {
  if (!run) return null;
  return {
    run_id: run.run_id,
    status: run.status,
    artifact_pointer: run.artifact_pointer,
    selected_at: run.selected_at,
    selected_at_ms: run.selected_at_ms,
    runtime_version: run.runtime_version,
  };
}

function isDoctorArtifact(value) {
  return value
    && typeof value === 'object'
    && DOCTOR_RUN_ID_RE.test(value.run_id ?? '')
    && value.report
    // READABLE PAIRS, not the producer constants. See the constants' note: this
    // predicate decides `malformed`, and `malformed > 0` blocks the whole
    // collection with no path back.
    && isReadableDoctorSchemaPair(value.schema_version, value.report.schema_version);
}

function buildRecordedDoctorProof({ runs = [], latest = null, plugins, claude, codex }) {
  if (!Array.isArray(runs) || runs.length === 0) {
    return {
      status: 'missing',
      reusable: false,
      run_id: null,
      artifact_pointer: null,
      reasons: ['no recorded runtime:doctor artifact'],
    };
  }
  const evaluated = runs.map((run) => evaluateRecordedDoctorProofRun({ run, plugins, claude, codex }));
  const reusable = evaluated.find((entry) => entry.reusable);
  if (reusable) return reusable;
  const latestRunId = latest?.run_id ?? runs[0]?.run_id;
  return evaluated.find((entry) => entry.run_id === latestRunId) ?? evaluated[0];
}

function evaluateRecordedDoctorProofRun({ run, plugins, claude, codex }) {
  const latestReport = run.report;
  const reasons = [];
  if (latestReport.runtime_version !== RUNTIME_VERSION) {
    reasons.push(`runtime version mismatch: recorded=${latestReport.runtime_version ?? '<unknown>'}, current=${RUNTIME_VERSION}`);
  }

  for (const name of PLUGIN_NAMES) {
    const current = summarizePluginVersions(plugins?.[name]);
    const recorded = summarizePluginVersions(latestReport.plugins?.[name]);
    for (const key of ['source', 'claude_cache', 'codex_installed', 'codex_content']) {
      if (current[key] !== recorded[key]) {
        reasons.push(`${name} ${key} mismatch: recorded=${recorded[key] ?? '<unknown>'}, current=${current[key] ?? '<unknown>'}`);
      }
    }
    // Bytes known to differ from the pinned tree are not an install any recorded proof
    // vouches for, even when the recorded proof saw the same divergence.
    if (current.codex_content?.startsWith('mismatch@')) {
      reasons.push(`${name} codex install does not match the tree its catalog pins`);
    }
    // …and for a pinned install, bytes that could not be checked are no better: two
    // unverified reads agree on nothing, so a changed tree under the same version would
    // otherwise keep a proof reusable. Unpinned catalogs (before activation) are exempt —
    // there is no pin to verify against, and the version comparison above is all there is.
    // (A missing installed version is no exemption: a list row without one is still an
    // install whose bytes nobody checked.)
    const codexInstall = plugins?.[name]?.codex_install;
    if (codexInstall?.catalog_target?.status === 'pinned'
      && ['installed', 'disabled'].includes(codexInstall.installed?.status)
      && codexInstall.content_identity?.status !== 'verified'
      && !current.codex_content?.startsWith('mismatch@')) {
      reasons.push(`${name} codex install is not verified against its catalog pin (${codexInstall.content_identity?.reason ?? 'unverified'})`);
    }
  }

  const currentCliVersions = {
    claude: observedVersionText(claude.version),
    codex: observedVersionText(codex.version),
  };
  const recordedCliVersions = {
    claude: observedVersionText(latestReport.clis?.claude?.version),
    codex: observedVersionText(latestReport.clis?.codex?.version),
  };
  for (const name of ['claude', 'codex']) {
    if (currentCliVersions[name] !== recordedCliVersions[name]) {
      reasons.push(`${name} version mismatch: recorded=${recordedCliVersions[name] ?? '<unknown>'}, current=${currentCliVersions[name] ?? '<unknown>'}`);
    }
  }

  const permission = reusableProofSection(latestReport.permission_proof, run);
  const smoke = reusableProofSection(latestReport.deep_peer_smoke, run);
  const workflow = reusableProofSection(latestReport.workflow_continuation_proof, run);
  if (!permission) reasons.push('recorded permission proof is not passed');
  if (!smoke) reasons.push('recorded deep peer smoke is not passed');
  if (!workflow) reasons.push('recorded workflow continuation proof is not passed');

  const reusable = reasons.length === 0;
  return {
    status: reusable ? 'reusable' : 'not_reusable',
    reusable,
    run_id: run.run_id,
    artifact_pointer: run.artifact_pointer,
    selected_at: run.selected_at,
    reasons,
    permission_proof: reusable ? permission : null,
    deep_peer_smoke: reusable ? smoke : null,
    workflow_continuation_proof: reusable ? workflow : null,
  };
}

function summarizePluginVersions(plugin) {
  // ADR-0034 cross-script consumer (proof-reuse): derive the Codex installed
  // version from the list-authoritative resolver decision (single-sourced in
  // buildPluginMatrix) so a recorded proof's reusability tracks the authoritative
  // installed version, not a stale filesystem cache. Fall back to the cache only
  // when the list was unavailable (decision 'fallback') or the report predates
  // codex_resolved (legacy report). The derivation is symmetric — applied to both
  // the current and the recorded report at the call sites below — so a still-valid
  // recorded proof is not spuriously invalidated, while a real installed-version
  // change still invalidates it.
  const codexResolved = plugin?.installed?.codex_resolved;
  const codexInstalled = (!codexResolved || codexResolved.decision === 'fallback')
    ? (plugin?.cache?.codex?.latest?.manifest_version ?? null)
    : (codexResolved.version ?? null);
  return {
    source: plugin?.source?.claude_manifest?.version ?? null,
    claude_cache: plugin?.cache?.claude?.latest?.manifest_version ?? null,
    codex_installed: codexInstalled,
    // ADR-0061 §Decision 4: a version is not content identity, so a proof recorded against
    // one set of bytes is not reused against another set under the same version. Null on
    // both sides until the catalog is pinned and the bytes are checked.
    codex_content: summarizeCodexContent(plugin?.codex_install),
  };
}

function summarizeCodexContent(codexInstall) {
  const status = codexInstall?.content_identity?.status;
  const sha = codexInstall?.catalog_target?.sha ?? null;
  if (!sha || (status !== 'verified' && status !== 'mismatch')) return null;
  return `${status}@${sha}`;
}

function observedVersionText(version) {
  if (typeof version === 'string') return version;
  if (typeof version?.text === 'string' && version.text.length > 0) return version.text;
  return null;
}

function reusableProofSection(section, latest) {
  if (!section?.executed || section.status !== 'passed') return null;
  return {
    ...section,
    recorded: true,
    recorded_run_id: latest.run_id,
    recorded_artifact_pointer: latest.artifact_pointer,
  };
}

function emptySettingsPluginManagement() {
  return {
    mode: null,
    requested: false,
    executed: false,
    host_filter: null,
    summary: {
      executed: 0,
      failed: 0,
      failed_retryable: 0,
      failed_non_retryable: 0,
    },
    failed: 0,
    failures: [],
  };
}

function emptySettingsPluginCleanup() {
  return {
    mode: null,
    requested: false,
    executed: false,
    summary: {
      executed: 0,
      failed: 0,
      blocked: 0,
      failed_retryable: 0,
      failed_non_retryable: 0,
    },
    failed: 0,
    blocked: 0,
    failures: [],
  };
}

function emptySettingsCodexHookReview() {
  return {
    mode: null,
    requested: false,
    attested: false,
    status: 'not_recorded',
    host: 'codex',
    command: '/hooks',
    attested_at: null,
    bundled_plugins: [],
    plugin_versions: {},
    attested_plugins: [],
    bound_versions: { codex: null, plugins: { codex: {} } },
    artifact_hash: null,
  };
}

async function summarizeSettingsArtifact({ repoRoot, runId, artifactPath, artifact }) {
  // artifact_hash binds the attestation to the EXACT settings.json bytes on disk (owner
  // decision 2026-07-18): read the file, never re-serialize `artifact` — a reconstructed
  // summary can differ from the written bytes (key order, whitespace, escaping) and would
  // certify a file that never existed. The producer cannot self-hash (the attestation lives
  // inside these bytes), so the hash is computed here, read-time (§8.2).
  // Read the BYTES, not a decoded string: `readTextIfExists` maps every
  // invalid byte sequence to U+FFFD, so "the EXACT bytes on disk" was a
  // re-encoding, and two artifacts differing only by `0xff` versus `0xfe`
  // certified identical (cross-host review, reproduced).
  const rawArtifact = await readBytesIfExists(artifactPath);
  const artifactHash = rawArtifact.ok ? sha256(rawArtifact.bytes) : null;
  const pluginManagement = artifact.plugin_management ?? {};
  const pluginManagementSummary = pluginManagement.summary ?? {};
  const pluginCleanup = artifact.plugin_cleanup ?? {};
  const pluginCleanupSummary = pluginCleanup.summary ?? {};
  const codexHookReview = artifact.codex_hook_review ?? {};
  const failures = Array.isArray(artifact.failures)
    ? artifact.failures.map((failure) => ({
        id: sanitizeValue(failure.id),
        area: sanitizeValue(failure.area),
        plugin: sanitizeValue(failure.plugin),
        host: sanitizeValue(failure.host),
        action: sanitizeValue(failure.action),
        failure_type: sanitizeValue(failure.failure_type),
        retryable: failure.retryable === true,
        retry_after: sanitizeValue(failure.retry_after),
        doctor_hint: sanitizeValue(failure.doctor_hint),
      }))
    : [];
  const pluginManagementFailures = failures.filter((failure) => failure.area !== 'plugin-cleanup');
  const pluginCleanupFailures = failures.filter((failure) => failure.area === 'plugin-cleanup');
  const selectedAt = artifactTimestampMs(artifact, runId);
  const runStatus = typeof artifact.status === 'string' ? artifact.status : 'blocked';
  return {
    run_id: sanitizeValue(artifact.run_id) ?? runId,
    status: runStatus,
    // A write-ahead record is nonterminal (planned / in-progress) precisely because
    // it has zero failures and HAS NOT FINISHED — the reader must never read it as a
    // clean run (machine-bootstrap-contract.md §1.5 part 3). `terminal` carries the
    // artifact's own flag when present, else derives it from the status.
    terminal: typeof artifact.terminal === 'boolean'
      ? artifact.terminal
      : !SETTINGS_EXECUTION_NONTERMINAL_STATUSES.has(runStatus),
    artifact_pointer: pointer(repoRoot, artifactPath),
    selected_at: selectedAt === null ? null : new Date(selectedAt).toISOString(),
    selected_at_ms: selectedAt ?? 0,
    plugin_management: {
      mode: sanitizeValue(pluginManagement.mode),
      requested: pluginManagement.requested === true,
      executed: pluginManagement.executed === true,
      host_filter: sanitizeValue(pluginManagement.host_filter),
      summary: {
        executed: safeCount(pluginManagementSummary.executed),
        failed: safeCount(pluginManagementSummary.failed),
        blocked: safeCount(pluginManagementSummary.blocked),
        failed_retryable: safeCount(pluginManagementSummary.failed_retryable),
        failed_non_retryable: safeCount(pluginManagementSummary.failed_non_retryable),
      },
      failed: safeCount(pluginManagementSummary.failed),
      blocked: safeCount(pluginManagementSummary.blocked),
      failures: pluginManagementFailures,
    },
    plugin_cleanup: {
      mode: sanitizeValue(pluginCleanup.mode),
      requested: pluginCleanup.requested === true,
      executed: pluginCleanup.executed === true,
      summary: {
        executed: safeCount(pluginCleanupSummary.executed),
        failed: safeCount(pluginCleanupSummary.failed),
        blocked: safeCount(pluginCleanupSummary.blocked),
        failed_retryable: safeCount(pluginCleanupSummary.failed_retryable),
        failed_non_retryable: safeCount(pluginCleanupSummary.failed_non_retryable),
      },
      failed: safeCount(pluginCleanupSummary.failed),
      blocked: safeCount(pluginCleanupSummary.blocked),
      failures: pluginCleanupFailures,
    },
    codex_hook_review: {
      run_id: sanitizeValue(artifact.run_id) ?? runId,
      mode: sanitizeValue(codexHookReview.mode),
      requested: codexHookReview.requested === true,
      attested: codexHookReview.attested === true,
      status: sanitizeValue(codexHookReview.status) ?? 'not_recorded',
      host: sanitizeValue(codexHookReview.host) ?? 'codex',
      command: sanitizeValue(codexHookReview.command) ?? '/hooks',
      attested_at: sanitizeValue(codexHookReview.attested_at),
      bundled_plugins: Array.isArray(codexHookReview.bundled_plugins) ? uniqueStrings(codexHookReview.bundled_plugins.map((value) => sanitizeValue(value)).filter(Boolean)).sort() : [],
      manifest_exposed_plugins: Array.isArray(codexHookReview.manifest_exposed_plugins) ? uniqueStrings(codexHookReview.manifest_exposed_plugins.map((value) => sanitizeValue(value)).filter(Boolean)).sort() : [],
      plugin_versions: sanitizeStringMap(codexHookReview.plugin_versions),
      // Canonical fields (§8.2, S8a4) — carried so the currency mirror can read the same
      // shape the completion reducer re-validates. A pre-S8a4 artifact has neither, which the
      // mirror correctly reads as a legacy attestation that can only be stale until re-recorded.
      // The set this attestation covers. A pre-S8a4 artifact has no attested_plugins, so
      // fall back to bundled_plugins — the set legacy recorded — rather than an empty set,
      // which would make the mirror read a version drift as a plugin-SET change instead.
      attested_plugins: Array.isArray(codexHookReview.attested_plugins)
        ? uniqueStrings(codexHookReview.attested_plugins.map((value) => sanitizeValue(value)).filter(Boolean)).sort()
        : (Array.isArray(codexHookReview.bundled_plugins)
            ? uniqueStrings(codexHookReview.bundled_plugins.map((value) => sanitizeValue(value)).filter(Boolean)).sort()
            : []),
      bound_versions: {
        codex: typeof codexHookReview.bound_versions?.codex === 'string' ? sanitizeValue(codexHookReview.bound_versions.codex) : null,
        plugins: { codex: sanitizeStringMap(codexHookReview.bound_versions?.plugins?.codex) },
      },
      plugin_hooks_enabled: codexHookReview.plugin_hooks_enabled === true,
      plugin_hooks_stage: sanitizeValue(codexHookReview.plugin_hooks_stage),
      artifact_pointer: pointer(repoRoot, artifactPath),
      artifact_hash: artifactHash,
    },
  };
}

function buildReadiness({
  claude,
  codex,
  companion,
  deepPeerSmoke,
  executeDeepPeerSmoke,
  permissionProof,
  executePermissionProof,
  workflowContinuationProof,
  executeWorkflowContinuationProof,
}) {
  return {
    claude_to_codex: buildDirectionReadiness({
      direction: 'Claude -> Codex',
      caller: claude,
      peer: codex,
      companion: companion.directions.claude_to_codex,
      requiredPeerFeatures: ['exec_command', 'model_flag', 'config_flag', 'cd_flag'],
      deepPeerSmoke,
      executeDeepPeerSmoke,
      permissionProof,
      executePermissionProof,
      workflowContinuationProof,
      executeWorkflowContinuationProof,
    }),
    codex_to_claude: buildDirectionReadiness({
      direction: 'Codex -> Claude',
      caller: codex,
      peer: claude,
      companion: companion.directions.codex_to_claude,
      requiredPeerFeatures: ['print_mode', 'no_session_persistence', 'model_flag', 'effort_flag'],
      deepPeerSmoke,
      executeDeepPeerSmoke,
      permissionProof,
      executePermissionProof,
      workflowContinuationProof,
      executeWorkflowContinuationProof,
    }),
  };
}

function buildReadinessMatrix({
  claude,
  codex,
  plugins,
  codexPluginHooks,
  companion,
  modelEffort,
  readiness,
  permissionProof,
  deepPeerSmoke,
  workflowContinuationProof,
}) {
  const runtimePlugin = plugins.runtime;
  return {
    schema_version: 'runtime-readiness-matrix-1.0',
    hosts: {
      claude: buildHostReadinessRow({
        host: 'claude',
        cli: claude,
        plugin: runtimePlugin,
        modelEffort: modelEffort.directions.codex_to_claude,
        hooks: {
          automatic_plugin_hooks: Boolean(claude.feature_surface.automatic_plugin_hooks),
          plugin_local_hooks: Boolean(claude.feature_surface.automatic_plugin_hooks),
          evidence: 'Claude plugin hooks are a host-native plugin surface',
        },
      }),
      codex: buildHostReadinessRow({
        host: 'codex',
        cli: codex,
        plugin: runtimePlugin,
        modelEffort: modelEffort.directions.claude_to_codex,
        hooks: {
          global_hooks: codex.feature_surface.codex_global_hooks,
          global_hooks_stage: codex.feature_surface.codex_global_hooks_stage,
          plugin_local_hooks: codex.feature_surface.codex_plugin_hooks,
          plugin_local_hooks_stage: codex.feature_surface.codex_plugin_hooks_stage,
          automatic_plugin_hooks: Boolean(codex.feature_surface.automatic_plugin_hooks),
          packaging_status: codexPluginHooks.status,
          bundled_plugins: codexPluginHooks.summary.bundled_plugins,
          manifest_exposed_plugins: codexPluginHooks.summary.manifest_exposed_plugins,
          default_file_only_plugins: codexPluginHooks.summary.default_file_only_plugins,
          evidence: 'Codex generic hooks, plugin_hooks feature flag, and plugin hook packaging are reported separately',
        },
      }),
    },
    directions: {
      claude_to_codex: buildDirectionReadinessRow({
        key: 'claude_to_codex',
        caller: 'claude',
        peer: 'codex',
        readiness: readiness.claude_to_codex,
        companion: companion.directions.claude_to_codex,
        modelEffort: modelEffort.directions.claude_to_codex,
        permissionProof,
        deepPeerSmoke,
        workflowContinuationProof,
      }),
      codex_to_claude: buildDirectionReadinessRow({
        key: 'codex_to_claude',
        caller: 'codex',
        peer: 'claude',
        readiness: readiness.codex_to_claude,
        companion: companion.directions.codex_to_claude,
        modelEffort: modelEffort.directions.codex_to_claude,
        permissionProof,
        deepPeerSmoke,
        workflowContinuationProof,
      }),
    },
    limits: [
      'installed distinguishes host plugin/cache evidence from repo source availability',
      'model and effort are direction-specific peer invocation inputs, not proof of host-native defaults',
      'Codex generic hooks, plugin_hooks enablement, hook trust, and manifest hook packaging are separate readiness questions',
      'execution_readiness is explicit companion executor evidence and is separate from host auth status',
    ],
  };
}

function buildExperienceParity({
  readinessMatrix,
  pluginCommandSurface,
  codexPluginHooks,
  companion,
  readiness,
  ledgers,
  settingsRuns,
  consensusRuns,
  permissionProof,
  deepPeerSmoke,
  workflowContinuationProof,
  recordedDoctorProof,
}) {
  const criteria = [
    buildHostPluginExperienceCriterion(readinessMatrix),
    buildPluginCommandExperienceCriterion(pluginCommandSurface),
    buildCompanionExperienceCriterion(companion),
    buildPeerExecutionExperienceCriterion({ readiness, permissionProof, deepPeerSmoke, recordedDoctorProof }),
    buildEngineerWorkflowExecutionExperienceCriterion({ readiness, workflowContinuationProof, recordedDoctorProof }),
    buildWorkflowContinuityExperienceCriterion(ledgers),
    buildLifecycleHookExperienceCriterion({ codexPluginHooks, pluginCommandSurface }),
    buildRuntimeArtifactExperienceCriterion({ settingsRuns, consensusRuns }),
    // ⚠ THE NINTH CRITERION IS GONE, AND THAT MOVES THE DENOMINATOR
    // (ADR-0056 §Decision 8). `host_compatibility_assurance` carried weight 15
    // and sat in `totalWeight`, so removing it changes the criterion count, the
    // total weight, the score and possibly the headline. That is intended — a
    // criterion that can never be satisfied should not sit in a denominator —
    // but it is a SCORING change, not a field deletion, which is why
    // `runtime-experience-parity` bumped to 1.1.
    //
    // 1.1 → 1.2 (ADR-0060 §Decision 3): `runtime_handoff_artifacts` keeps its
    // weight and its id but no longer reads a compat collection, so the same
    // criterion now measures something else. The count and the total weight are
    // unchanged; the bump is what tells a reader of a recorded score that the
    // criterion it sums is not the one a 1.1 score summed.
  ];
  const totalWeight = criteria.reduce((sum, item) => sum + item.weight, 0);
  const earnedWeight = criteria.reduce((sum, item) => sum + item.earned_weight, 0);
  const counts = {
    satisfied: criteria.filter((item) => item.status === 'satisfied').length,
    partial: criteria.filter((item) => item.status === 'partial').length,
    not_verified: criteria.filter((item) => item.status === 'not_verified').length,
    blocked: criteria.filter((item) => item.status === 'blocked').length,
  };
  const nextActions = buildExperienceParityNextActions(criteria, pluginCommandSurface.manual_followups);
  return {
    schema_version: 'runtime-experience-parity-1.2',
    status: counts.blocked > 0
      ? 'blocked'
      : counts.partial > 0 || counts.not_verified > 0
        ? 'partial'
        : 'ready',
    score_percent: totalWeight === 0 ? 0 : Math.round((earnedWeight / totalWeight) * 100),
    weight: {
      earned: earnedWeight,
      total: totalWeight,
    },
    counts,
    criteria,
    manual_followup_count: pluginCommandSurface.manual_followups?.length ?? 0,
    next_actions: nextActions,
    limits: [
      'This score is an observed runtime experience-readiness summary, not a declaration that the overall project goal is complete.',
      'Manual follow-ups and not-requested peer executors deliberately reduce the score until verified in the active host session.',
      'Codex hook review/trust state is not host-verifiable here; /hooks remains an explicit operator check unless a current runtime:settings operator attestation artifact is present.',
    ],
  };
}

function buildHostPluginExperienceCriterion(readinessMatrix) {
  const claude = readinessMatrix.hosts.claude.installed;
  const codex = readinessMatrix.hosts.codex.installed;
  const statuses = [claude.status, codex.status];
  if (statuses.every((status) => status === 'installed')) {
    return parityCriterion({
      id: 'host_plugin_availability',
      label: 'Runtime plugin available in both hosts',
      status: 'satisfied',
      weight: 15,
      evidence: `claude=${claude.status}/${claude.version ?? 'unknown'}, codex=${codex.status}/${codex.version ?? 'unknown'}`,
      next_step: null,
    });
  }
  const blocked = statuses.some((status) => ['blocked', 'not_installed'].includes(status));
  // C15: an unverified Claude row is no absence to install over; the list must decide first.
  const installStep = 'Install/update runtime in the host that lacks installed cache evidence, then rerun runtime:doctor.';
  const unverifiedStep = 'Rerun runtime:doctor once `claude plugin list` succeeds; whether runtime is installed in Claude is unknown until then.';
  let nextStep = installStep;
  if (claude.status === 'unverified') {
    nextStep = codex.status === 'installed' ? unverifiedStep : `Codex: ${installStep} Claude: ${unverifiedStep}`;
  }
  return parityCriterion({
    id: 'host_plugin_availability',
    label: 'Runtime plugin available in both hosts',
    status: blocked ? 'blocked' : 'partial',
    weight: 15,
    evidence: `claude=${claude.status}/${claude.version ?? 'unknown'}, codex=${codex.status}/${codex.version ?? 'unknown'}`,
    next_step: nextStep,
  });
}

function buildPluginCommandExperienceCriterion(pluginCommandSurface) {
  const followups = pluginCommandSurface.manual_followups ?? [];
  const commandModes = `claude=${pluginCommandSurface.claude.mode}, codex=${pluginCommandSurface.codex.mode}`;
  if (followups.length === 0) {
    return parityCriterion({
      id: 'plugin_management_followups',
      label: 'Host plugin management gaps are either resolved or not required',
      status: 'satisfied',
      weight: 10,
      evidence: `${commandModes}; manual-followups=0`,
      next_step: null,
    });
  }
  const hookReviewFollowup = followups.find((item) => item.id === 'codex-hook-review');
  return parityCriterion({
    id: 'plugin_management_followups',
    label: 'Host plugin management gaps are visible as operator follow-ups',
    status: 'partial',
    weight: 10,
    evidence: `${commandModes}; manual-followups=${followups.map((item) => `${item.host}:${item.id}`).join(',')}`,
    next_step: hookReviewFollowup
      ? hookReviewFollowup.verify
      : 'Complete the listed Manual Follow-ups in the relevant host session and rerun runtime:doctor.',
  });
}

function buildCompanionExperienceCriterion(companion) {
  const directions = [companion.directions.claude_to_codex, companion.directions.codex_to_claude];
  const unavailable = directions.filter((direction) => direction.status !== 'available');
  return parityCriterion({
    id: 'bidirectional_companion_contract',
    label: 'Opposite-host companion contract is available both directions',
    status: unavailable.length === 0 ? 'satisfied' : 'blocked',
    weight: 15,
    evidence: directions.map((direction) => `${direction.label}=${direction.status}/contract=${direction.selected?.contract_version ?? 'unknown'}`).join(', '),
    next_step: unavailable.length === 0 ? null : 'Repair companion script discovery or contract compatibility before relying on cross-host handoff.',
  });
}

function buildPeerExecutionExperienceCriterion({ readiness, permissionProof, deepPeerSmoke, recordedDoctorProof }) {
  const blocked = Object.values(readiness).some((direction) => !['available', 'available_with_warnings'].includes(direction.status));
  if (blocked) {
    return parityCriterion({
      id: 'bidirectional_peer_execution',
      label: 'Bidirectional peer execution has no readiness blockers',
      status: 'blocked',
      weight: 15,
      evidence: Object.values(readiness).map((direction) => `${direction.direction}=${direction.status}`).join(', '),
      next_step: 'Resolve readiness blockers, then rerun runtime:doctor with explicit peer execution proof.',
    });
  }
  const effectivePermissionProof = permissionProof?.executed ? permissionProof : recordedDoctorProof?.permission_proof;
  const effectiveDeepPeerSmoke = deepPeerSmoke?.executed ? deepPeerSmoke : recordedDoctorProof?.deep_peer_smoke;
  const proofPassed = effectivePermissionProof?.executed && effectivePermissionProof.status === 'passed';
  const smokePassed = effectiveDeepPeerSmoke?.executed && effectiveDeepPeerSmoke.status === 'passed';
  if (proofPassed && smokePassed) {
    const source = effectivePermissionProof?.recorded || effectiveDeepPeerSmoke?.recorded
      ? `recorded-doctor=${recordedDoctorProof.run_id}`
      : 'current-run';
    return parityCriterion({
      id: 'bidirectional_peer_execution',
      label: 'Bidirectional peer execution is explicitly verified',
      status: 'satisfied',
      weight: 15,
      evidence: `permission-proof=${effectivePermissionProof.status}, deep-peer-smoke=${effectiveDeepPeerSmoke.status}; source=${source}`,
      next_step: null,
    });
  }
  const operatorAction = [permissionProof, deepPeerSmoke].some((section) => section?.executed && section.status === 'operator_action_required');
  return parityCriterion({
    id: 'bidirectional_peer_execution',
    label: 'Bidirectional peer execution is ready but not fully verified',
    status: operatorAction ? 'partial' : 'not_verified',
    weight: 15,
    evidence: `permission-proof=${permissionProof?.status ?? 'not_requested'}/${permissionProof?.executed ?? false}, deep-peer-smoke=${deepPeerSmoke?.status ?? 'not_requested'}/${deepPeerSmoke?.executed ?? false}; recorded-doctor=${recordedDoctorProof?.status ?? 'missing'}`,
    next_step: 'Run runtime:doctor with --permission-proof --execute-permission-proof --deep-peer-smoke --execute-deep-peer-smoke --record to refresh reusable execution evidence.',
  });
}

function buildEngineerWorkflowExecutionExperienceCriterion({ readiness, workflowContinuationProof, recordedDoctorProof }) {
  const blocked = Object.values(readiness).some((direction) => !['available', 'available_with_warnings'].includes(direction.status));
  if (blocked) {
    return parityCriterion({
      id: 'engineer_workflow_continuation_execution',
      label: 'Engineer workflow continuation is verified through dispatch and state',
      status: 'blocked',
      weight: 15,
      evidence: Object.values(readiness).map((direction) => `${direction.direction}=${direction.status}`).join(', '),
      next_step: 'Resolve readiness blockers, then rerun runtime:doctor with explicit workflow continuation proof.',
    });
  }
  const effectiveWorkflowProof = workflowContinuationProof?.executed
    ? workflowContinuationProof
    : recordedDoctorProof?.workflow_continuation_proof;
  const passed = effectiveWorkflowProof?.executed && effectiveWorkflowProof.status === 'passed';
  if (passed) {
    const source = effectiveWorkflowProof?.recorded ? `recorded-doctor=${recordedDoctorProof.run_id}` : 'current-run';
    return parityCriterion({
      id: 'engineer_workflow_continuation_execution',
      label: 'Engineer workflow continuation is verified through dispatch and state',
      status: 'satisfied',
      weight: 15,
      evidence: `workflow-continuation-proof=${effectiveWorkflowProof.status}; source=${source}`,
      next_step: null,
    });
  }
  const operatorAction = workflowContinuationProof?.executed && workflowContinuationProof.status === 'operator_action_required';
  return parityCriterion({
    id: 'engineer_workflow_continuation_execution',
    label: 'Engineer workflow continuation is ready but not verified',
    status: operatorAction ? 'partial' : 'not_verified',
    weight: 15,
    evidence: `workflow-continuation-proof=${workflowContinuationProof?.status ?? 'not_requested'}/${workflowContinuationProof?.executed ?? false}; recorded-doctor=${recordedDoctorProof?.status ?? 'missing'}`,
    next_step: 'Run runtime:doctor with --workflow-continuation-proof --execute-workflow-continuation-proof --record to prove engineer state and dispatch continuation from current hosts.',
  });
}

function buildWorkflowContinuityExperienceCriterion(ledgers) {
  const entries = Object.entries(ledgers);
  const blocked = entries.filter(([, ledger]) => (
    ['blocked', 'ambiguous', 'migration_blocked'].includes(ledger.storage.status) ||
    ledger.workflows.status === 'blocked' ||
    ledger.peer_runs.status === 'blocked'
  ));
  if (blocked.length > 0) {
    return parityCriterion({
      id: 'workflow_continuity_storage',
      label: 'Shared workflow continuity storage is safe to read',
      status: 'blocked',
      weight: 15,
      evidence: entries.map(([name, ledger]) => `${name}=storage:${ledger.storage.status}/workflows:${ledger.workflows.status}/peer-runs:${ledger.peer_runs.status}`).join(', '),
      next_step: 'Resolve malformed or ambiguous workflow/peer-run state before relying on cross-host continuation.',
    });
  }
  const legacy = entries.filter(([, ledger]) => ledger.storage.status === 'legacy');
  return parityCriterion({
    id: 'workflow_continuity_storage',
    label: 'Shared workflow continuity storage is safe to read',
    status: legacy.length > 0 ? 'partial' : 'satisfied',
    weight: 15,
    evidence: entries.map(([name, ledger]) => `${name}=storage:${ledger.storage.status}/workflows:${ledger.workflows.status}/peer-runs:${ledger.peer_runs.status}`).join(', '),
    next_step: legacy.length > 0 ? 'Migrate legacy workflow state into .agentic-plugins/state when ready.' : null,
  });
}

function buildLifecycleHookExperienceCriterion({ codexPluginHooks, pluginCommandSurface }) {
  const hookFollowup = (pluginCommandSurface.manual_followups ?? []).find((item) => item.id === 'codex-hook-review');
  if (codexPluginHooks.status === 'packaging_gap') {
    return parityCriterion({
      id: 'lifecycle_hook_continuity',
      label: 'Lifecycle hooks are packaged for cross-host continuity',
      status: 'blocked',
      weight: 15,
      evidence: `codex-plugin-hooks=${codexPluginHooks.status}; default-file-only=${codexPluginHooks.summary.default_file_only_plugins.join(',') || 'none'}; missing-file=${codexPluginHooks.summary.missing_hooks_file_plugins.join(',') || 'none'}`,
      next_step: 'Expose bundled hooks in each hook-bearing Codex plugin manifest and package hooks/hooks.json.',
    });
  }
  // Command-portability warnings gate this criterion (refine-verify
  // finding): a bundled hook whose commands are Claude-adapter-shaped or
  // rely on a bare `node` is surfaced by Codex but may not RUN there, so
  // "continuity" cannot be scored satisfied on packaging + trust alone —
  // otherwise a fresh attestation would silently launder the warning into
  // a 100% parity score.
  const commandWarningPlugins = codexPluginHooks.summary.command_warning_plugins ?? [];
  if (codexPluginHooks.status === 'ready' && !hookFollowup && commandWarningPlugins.length === 0) {
    return parityCriterion({
      id: 'lifecycle_hook_continuity',
      label: 'Lifecycle hooks are packaged and enabled',
      status: 'satisfied',
      weight: 15,
      evidence: `codex-plugin-hooks=${codexPluginHooks.status}; bundled=${codexPluginHooks.summary.bundled_plugins.join(',') || 'none'}`,
      next_step: null,
    });
  }
  return parityCriterion({
    id: 'lifecycle_hook_continuity',
    label: 'Lifecycle hooks are packaged but still require host-specific confirmation',
    status: 'partial',
    weight: 15,
    evidence: `codex-plugin-hooks=${codexPluginHooks.status}; bundled=${codexPluginHooks.summary.bundled_plugins.join(',') || 'none'}; manual-hook-review=${Boolean(hookFollowup)}; command-warnings=${commandWarningPlugins.join(',') || 'none'}`,
    next_step: hookFollowup
      ? hookFollowup.verify
      : commandWarningPlugins.length > 0
        ? `Hook commands for ${commandWarningPlugins.join(', ')} carry portability warnings (Claude-adapter paths / bare node) — ship portable command wrappers (or resolve the package posture per plugins/runtime/docs/follow-ups.md) before scoring lifecycle continuity satisfied.`
        : 'Enable the stage-appropriate Codex hook gate manually (generic [features].hooks on current Codex; [features].plugin_hooks on legacy Codex < ~0.134 — runtime does not write Codex host config per ADR-0035 §6) or restore hook packaging, then rerun runtime:doctor.',
  });
}

// ⚠ RECOMPOSED BY ADR-0060 §Decision 3, AT UNCHANGED WEIGHT. This criterion was
// `settings + consensus + compat`; the compat collection went with its command,
// and with it the criterion's `release_notes_required` branch and its compat-only
// `empty` / `needs_attention` carve-outs, which had no counterpart for the other
// two collections. What remains is the rule the other two always had:
//
//   blocked    either collection is blocked (its reader counted a malformed
//              artifact; see the consensus caveat below)
//   partial    either collection is missing (no runs directory at all)
//   satisfied  otherwise — `empty`, `needs_attention` and `available` alike
//
// It is still a READABILITY criterion: a readable collection whose latest run
// failed is readable, and the failure is reported by the collection itself.
// Because it measures something different from before at the same weight,
// `runtime-experience-parity` bumps (the ADR-0056 §Decision 8 precedent).
//
// ⚠ `available` IS NOT PROOF OF A RECOGNISED, SUCCESSFUL RUN. Both readers map
// a latest-run status they do not recognise onto a readable collection:
// consensus accepts any status string, and the settings reader falls through to
// `available` for any status that is not interrupted or refused (measured during
// the ADR-0060 Plan-verify; recorded in docs/follow-ups.md rather than widened
// here, since it predates this recomposition).
//
// ⚠ A CORRUPT CONSENSUS ARTIFACT DOES NOT BLOCK. The consensus reader skips an
// `execution.json` that fails to parse instead of counting it malformed, so one
// corrupt run leaves the collection `empty` or `available` and this criterion
// `satisfied` (measured in the ADR-0060 review). Only a parseable artifact with
// no status string counts. The settings reader does count an unparseable
// artifact. Same origin and same record as the caveat above.
function buildRuntimeArtifactExperienceCriterion({ settingsRuns, consensusRuns }) {
  const status = `settings=${settingsRuns.status}, consensus=${consensusRuns.status}`;
  if (settingsRuns.status === 'blocked' || consensusRuns.status === 'blocked') {
    return parityCriterion({
      id: 'runtime_handoff_artifacts',
      label: 'Runtime execution artifacts are readable for handoff',
      status: 'blocked',
      weight: 15,
      evidence: status,
      next_step: 'Repair malformed runtime artifacts before relying on handoff and consensus history.',
    });
  }
  const missing = [settingsRuns.status, consensusRuns.status].some((value) => value === 'missing');
  return parityCriterion({
    id: 'runtime_handoff_artifacts',
    label: 'Runtime execution artifacts are readable for handoff',
    status: missing ? 'partial' : 'satisfied',
    weight: 15,
    evidence: `${status}; latest-settings=${settingsRuns.latest?.run_id ?? 'none'}; latest-consensus=${consensusRuns.latest?.run_id ?? 'none'}`,
    next_step: missing
      ? 'Run settings/consensus flows when needed so future host handoffs have artifact evidence.'
      : null,
  });
}

function parityCriterion({ id, label, status, weight, evidence, next_step }) {
  return {
    id,
    label,
    status,
    weight,
    earned_weight: earnedParityWeight(status, weight),
    evidence,
    next_step,
  };
}

function earnedParityWeight(status, weight) {
  if (status === 'satisfied') return weight;
  if (status === 'partial') return Math.ceil(weight * 0.6);
  if (status === 'not_verified') return Math.ceil(weight * 0.4);
  return 0;
}

function buildExperienceParityNextActions(criteria, manualFollowups = []) {
  const actions = [];
  for (const followup of manualFollowups) {
    actions.push({
      source: 'manual_followup',
      id: followup.id,
      host: followup.host,
      commands: followup.commands ?? [],
      reason: followup.verify ?? followup.reason,
    });
  }
  for (const item of criteria) {
    if (item.status === 'satisfied' || !item.next_step) continue;
    actions.push({
      source: 'criterion',
      id: item.id,
      host: 'both',
      commands: [],
      reason: item.next_step,
    });
  }
  return actions;
}

function buildHostReadinessRow({ host, cli, plugin, modelEffort, hooks }) {
  return {
    host,
    available: {
      status: cli.status,
      version: cli.version.text || null,
      command_status: cli.version.status,
    },
    installed: summarizeRuntimeInstallForHost(host, plugin, {
      perPluginSurface: host === 'codex' && Boolean(cli.feature_surface?.plugin_install_command),
    }),
    authenticated: {
      status: cli.auth.status,
      method: cli.auth.method ?? null,
      provider: cli.auth.provider ?? null,
      subscription: cli.auth.subscription ?? null,
    },
    model_when_peer: {
      value: modelEffort.model.value,
      source: modelEffort.model.source,
    },
    effort_when_peer: {
      value: modelEffort.effort.value,
      source: modelEffort.effort.source,
    },
    hooks,
  };
}

function summarizeRuntimeInstallForHost(host, plugin, { perPluginSurface = false } = {}) {
  const sourceVersion = plugin.source?.claude_manifest?.version ?? plugin.source?.codex_manifest?.version ?? null;
  if (host === 'claude') {
    const installed = plugin.installed.claude_plugin_list;
    if (installed?.status === 'enabled') {
      return {
        status: 'installed',
        evidence: 'claude plugin list reports enabled',
        version: installed.version ?? plugin.cache.claude.latest?.manifest_version ?? sourceVersion,
      };
    }
    if (installed?.status === 'failed') {
      return {
        status: 'blocked',
        evidence: 'claude plugin list reports failed',
        version: installed.version ?? plugin.cache.claude.latest?.manifest_version ?? sourceVersion,
        error: installed.error ?? null,
      };
    }
    if (plugin.cache.claude.status === 'available') {
      return {
        status: 'installed',
        evidence: 'claude plugin cache contains runtime',
        version: plugin.cache.claude.latest?.manifest_version ?? sourceVersion,
      };
    }
    if (plugin.source?.present) {
      return {
        status: 'source_available',
        evidence: 'repo source tree contains runtime; host install not proven',
        version: sourceVersion,
      };
    }
    // C15: a `claude plugin list` that did not succeed decided nothing, so with no
    // cache or source either, whether runtime is installed is unknown, not absent.
    const claudeList = plugin.installed.claude_list ?? null;
    if (claudeList?.status === 'unknown') {
      return {
        status: 'unverified',
        evidence: 'claude plugin list did not succeed and no cache or source evidence exists; whether runtime is installed is unknown',
        version: null,
        list_command_status: claudeList.list_command_status ?? null,
      };
    }
    return { status: 'not_installed', evidence: 'no claude plugin list, cache, or source evidence', version: null };
  }

  // Codex: list-authoritative (ADR-0034). When `codex plugin list --json`
  // succeeded, trust it over the filesystem cache; only fall through to
  // cache evidence when the list was unavailable (older Codex / nonzero exit /
  // parse error). Materialization stays cache-derived — "installed per list but
  // cache not yet materialized" is a coherent, non-contradictory sub-state.
  const codexResolved = plugin.installed.codex_resolved;
  if (codexResolved?.decision === 'installed') {
    return {
      status: 'installed',
      evidence: codexResolved.evidence,
      version: codexResolved.version ?? plugin.cache.codex.latest?.manifest_version ?? sourceVersion,
      materialization: buildCodexCacheMaterialization(plugin, { perPluginSurface }),
    };
  }
  if (codexResolved?.decision === 'disabled') {
    return {
      status: 'blocked',
      evidence: codexResolved.evidence,
      version: codexResolved.version ?? plugin.cache.codex.latest?.manifest_version ?? sourceVersion,
      materialization: buildCodexCacheMaterialization(plugin, { perPluginSurface }),
    };
  }
  if (codexResolved?.decision === 'not_installed') {
    return {
      status: 'not_installed',
      evidence: codexResolved.evidence,
      version: null,
      materialization: buildCodexCacheMaterialization(plugin, { perPluginSurface }),
    };
  }

  if (plugin.cache.codex.status === 'available') {
    return {
      status: 'installed',
      evidence: 'codex plugin cache contains runtime',
      version: plugin.cache.codex.latest?.manifest_version ?? sourceVersion,
      materialization: buildCodexCacheMaterialization(plugin, { perPluginSurface }),
    };
  }
  if (plugin.source?.present) {
    return {
      status: 'source_available',
      evidence: 'repo source tree contains runtime; host install not proven',
      version: sourceVersion,
      materialization: buildCodexCacheMaterialization(plugin, { perPluginSurface }),
    };
  }
  if (plugin.cache.codex_tmp_marketplace.status === 'available') {
    return {
      status: 'marketplace_cache_only',
      evidence: 'codex temporary marketplace cache is not installation evidence',
      version: plugin.cache.codex_tmp_marketplace.manifest_version ?? null,
      materialization: buildCodexCacheMaterialization(plugin, { perPluginSurface }),
    };
  }
  return {
    status: 'not_installed',
    evidence: 'no codex install cache or source evidence',
    version: null,
    materialization: buildCodexCacheMaterialization(plugin),
  };
}

function buildCodexCacheMaterialization(plugin, { perPluginSurface = false } = {}) {
  const installCache = plugin?.cache?.codex ?? {};
  const marketplaceCache = plugin?.cache?.codex_tmp_marketplace ?? {};
  const installVersion = installCache.latest?.manifest_version ?? null;
  const marketplaceVersion = marketplaceCache.manifest_version ?? null;
  if (installCache.status === 'available') {
    return {
      status: 'materialized',
      executable_by_settings: false,
      install_cache_status: installCache.status,
      install_cache_version: installVersion,
      marketplace_cache_status: marketplaceCache.status ?? 'unknown',
      marketplace_cache_version: marketplaceVersion,
      source_available: Boolean(plugin?.source?.present),
      reason: 'Codex per-plugin install cache exists for runtime.',
      next_step: null,
    };
  }
  if (marketplaceCache.status === 'available') {
    return {
      status: 'manual_session_refresh',
      executable_by_settings: false,
      install_cache_status: installCache.status ?? 'unknown',
      install_cache_version: installVersion,
      marketplace_cache_status: marketplaceCache.status,
      marketplace_cache_version: marketplaceVersion,
      source_available: Boolean(plugin?.source?.present),
      reason: 'Codex marketplace cache is present, but no per-plugin install cache exists yet.',
      next_step: perPluginSurface
        ? 'Run `codex plugin add runtime@agentic-plugins` (runtime recognizes but does not auto-execute it) or start a fresh Codex session, then re-run runtime:doctor to verify cache materialization.'
        : 'Start a fresh Codex session or invoke the plugin surface after marketplace refresh, then re-run runtime:doctor to verify cache materialization.',
    };
  }
  return {
    status: 'not_available',
    executable_by_settings: false,
    install_cache_status: installCache.status ?? 'unknown',
    install_cache_version: installVersion,
    marketplace_cache_status: marketplaceCache.status ?? 'unknown',
    marketplace_cache_version: marketplaceVersion,
    source_available: Boolean(plugin?.source?.present),
    reason: 'Codex has neither per-plugin install cache nor temporary marketplace cache evidence for runtime.',
    next_step: 'Use runtime:settings to add or upgrade the Codex marketplace before expecting plugin cache materialization.',
  };
}

function buildDirectionReadinessRow({ key, caller, peer, readiness, companion, modelEffort, permissionProof, deepPeerSmoke, workflowContinuationProof }) {
  return {
    key,
    direction: readiness.direction,
    caller,
    peer,
    status: readiness.status,
    companion: {
      status: companion.status,
      contract_version: companion.selected?.contract_version ?? null,
    },
    model: {
      value: modelEffort.model.value,
      source: modelEffort.model.source,
    },
    effort: {
      value: modelEffort.effort.value,
      source: modelEffort.effort.source,
    },
    execution_readiness: buildDirectionExecutionReadiness({ key, permissionProof, deepPeerSmoke, workflowContinuationProof }),
    blocker_count: readiness.blockers.length,
    warning_count: readiness.warnings.length,
  };
}

function buildDirectionExecutionReadiness({ key, permissionProof, deepPeerSmoke, workflowContinuationProof }) {
  const permission = summarizeExecutorEvidence(permissionProof, key);
  const smoke = summarizeExecutorEvidence(deepPeerSmoke, key);
  const workflow = summarizeExecutorEvidence(workflowContinuationProof, key);
  const executed = [permission, smoke, workflow].filter((entry) => entry.executed);
  const requested = [permission, smoke, workflow].filter((entry) => entry.requested);
  let status = 'not_requested';
  if (executed.length > 0) {
    status = summarizeExecutorEvidenceStatus(executed);
  } else if (requested.length > 0) {
    status = 'plan_only';
  }
  return {
    status,
    permission_proof: permission,
    deep_peer_smoke: smoke,
    workflow_continuation_proof: workflow,
    evidence: executed.length > 0
      ? 'explicit peer/workflow executor evidence recorded in runtime:doctor output'
      : requested.length > 0
        ? 'plan-only preflight evidence; no companion executor ran'
        : 'no explicit companion executor evidence requested',
  };
}

function summarizeExecutorEvidence(section, key) {
  const direction = section?.directions?.[key] ?? null;
  const result = direction?.result ?? null;
  return {
    requested: section?.requested === true,
    executed: direction?.execution === 'executed',
    status: result?.status ?? direction?.status ?? section?.status ?? 'not_requested',
    operator_action_required: result?.operator_action_required === true,
    operator_action_kind: result?.operator_action_kind ?? null,
    peer_execution: section?.peer_execution === true,
  };
}

function summarizeExecutorEvidenceStatus(entries) {
  const statuses = entries.map((entry) => entry.status);
  if (statuses.every((status) => status === 'passed')) return 'passed';
  if (entries.some((entry) => entry.operator_action_required || entry.status === 'operator_action_required')) {
    return 'operator_action_required';
  }
  if (statuses.some((status) => status === 'timed_out')) return 'timed_out';
  if (statuses.some((status) => ['skipped', 'blocked', 'unavailable', 'unauthenticated', 'not_installed'].includes(status))) return 'blocked';
  return 'failed';
}

async function buildPermissionProofSection({
  requested,
  execute,
  readiness,
  claude,
  codex,
  companion,
  modelEffort,
  repoRoot,
  env,
  runner,
  timeoutMs,
}) {
  const directionSpecs = {
    claude_to_codex: {
      caller: claude,
      peer: codex,
      requiredPermissionFeatures: ['sandbox_flag', 'approval_flag'],
    },
    codex_to_claude: {
      caller: codex,
      peer: claude,
      requiredPermissionFeatures: ['permission_mode'],
    },
  };
  const directions = {};
  for (const key of ['claude_to_codex', 'codex_to_claude']) {
    const directionReadiness = readiness[key];
    const companionDirection = companion.directions[key];
    const directionSettings = modelEffort.directions[key];
    const spec = directionSpecs[key];
    const preflight = buildDirectionPermissionPreflight({
      requested,
      direction: directionReadiness.direction,
      caller: spec.caller,
      peer: spec.peer,
      companion: companionDirection,
      requiredPermissionFeatures: spec.requiredPermissionFeatures,
      peerExecutionEvidence: execute
        ? 'preflight did not execute a peer; explicit permission proof executor is handled separately'
        : 'no companion command or peer agent was executed',
    });
    const preflightBlockers = preflight.status === 'blocked'
      ? preflight.blockers.map((blocker) => `permission preflight ${blocker}`)
      : [];
    const blockers = uniqueStrings([...directionReadiness.blockers, ...preflightBlockers]);
    const warnings = uniqueStrings([
      ...directionReadiness.warnings,
      execute
        ? 'permission proof executor requested; companion runs under host-native permission defaults'
        : 'permission proof is plan-only until --execute-permission-proof is supplied',
      'runtime:doctor does not add sandbox, approval, permission-mode, or host-native policy relaxation flags',
    ]);
    const blocked = blockers.length > 0;
    const direction = {
      direction: directionReadiness.direction,
      requested,
      execution: execute && requested && !blocked ? 'pending' : 'not_executed',
      status: !requested ? 'not_requested' : blocked ? 'blocked' : 'ready_with_warnings',
      plan: requested
        ? execute
          ? 'explicit permission proof executor requested; peer agent is invoked through the companion contract when readiness is not blocked'
          : 'plan-only permission preflight; no peer agent is executed by runtime:doctor'
        : 'not requested',
      model: directionSettings.model,
      effort: directionSettings.effort,
      permission_policy: {
        host_native_default: true,
        relaxed_by_doctor: false,
        injected_flags: [],
      },
      preflight,
      blockers,
      warnings,
      result: null,
      next_step: requested
        ? blocked
          ? 'resolve blockers before executing the permission proof'
          : execute
            ? 'inspect the sanitized permission proof metadata; raw peer output is intentionally omitted'
            : 'rerun with --permission-proof --execute-permission-proof to prove companion execution under current host permission defaults'
        : 'rerun with --permission-proof to include this permission preflight',
    };
    if (requested && execute && blocked) {
      direction.execution = 'skipped';
      direction.result = {
        status: 'skipped',
        reason: 'readiness or permission preflight blockers prevent live permission proof execution',
      };
    } else if (requested && execute) {
      direction.result = await executePermissionProofDirection({
        key,
        repoRoot,
        companionDirection,
        directionSettings,
        runner,
        env,
        timeoutMs,
      });
      direction.execution = 'executed';
      direction.status = direction.result.status;
      if (direction.result.operator_action_required) {
        direction.next_step = 'operator must satisfy host permission or auth preconditions outside runtime:doctor, then rerun the explicit proof';
      }
    }
    directions[key] = direction;
  }
  return {
    requested,
    executed: Boolean(requested && execute),
    peer_execution: Boolean(requested && execute),
    mode: !requested ? 'not_requested' : execute ? 'explicit_permission_executor' : 'plan_only_preflight',
    status: execute
      ? summarizePermissionProofExecutionStatus({ requested, directions })
      : summarizePermissionProofPlanStatus({ requested, directions }),
    reason: requested
      ? execute
        ? 'runtime:doctor executed a permission proof through the companion contract behind an explicit executor flag'
        : 'runtime:doctor plans the permission proof preflight but does not execute peer agents'
      : 'not requested',
    directions,
    limits: [
      execute
        ? 'Explicit executor; peer agents are invoked only when --permission-proof and --execute-permission-proof are both supplied.'
        : 'Plan-only preflight; runtime:doctor does not execute peer agents.',
      'The executor proves companion invocation under current host permission defaults; it does not authorize future writes or broader tool use.',
      'runtime:doctor does not pass sandbox, approval, permission-mode, or host-native policy relaxation flags to the companion command.',
      'Raw peer stdout is not included in doctor output; only status, exit code, byte count, SHA-256, timing metadata, and sanitized error class are reported.',
      'No host-native config, auth, secrets, sandbox, or permission state is mutated.',
    ],
  };
}

function summarizePermissionProofPlanStatus({ requested, directions }) {
  if (!requested) return 'not_requested';
  const statuses = Object.values(directions).map((direction) => direction.status);
  if (statuses.every((status) => !['ready_with_warnings', 'available'].includes(status))) return 'blocked';
  if (statuses.some((status) => !['ready_with_warnings', 'available'].includes(status))) return 'partially_blocked';
  return 'ready_with_warnings';
}

function summarizePermissionProofExecutionStatus({ requested, directions }) {
  if (!requested) return 'not_requested';
  const statuses = Object.values(directions).map((direction) => direction.status);
  if (statuses.every((status) => status === 'passed')) return 'passed';
  if (statuses.some((status) => status === 'operator_action_required')) return 'operator_action_required';
  if (statuses.some((status) => status === 'timed_out')) return 'timed_out';
  if (statuses.some((status) => ['skipped', 'blocked', 'unavailable', 'unauthenticated', 'not_installed'].includes(status))) return 'blocked';
  return 'failed';
}

async function executePermissionProofDirection({
  key,
  repoRoot,
  companionDirection,
  directionSettings,
  runner,
  env,
  timeoutMs,
}) {
  const companionPath = companionDirection.selected?.path;
  if (!companionPath) {
    return {
      status: 'blocked',
      reason: `companion ${companionDirection.filename} is not available`,
    };
  }
  const expectedToken = `RUNTIME_DOCTOR_PERMISSION_OK ${companionDirection.peer}`;
  const prompt = buildPermissionProofPrompt({ key, peer: companionDirection.peer, expectedToken });
  const args = [
    companionPath,
    'task',
    '--cwd',
    repoRoot,
    '--output-format',
    'json',
  ];
  if (directionSettings.model.value) args.push('--model', directionSettings.model.value);
  if (directionSettings.effort.value) args.push('--effort', directionSettings.effort.value);
  args.push(prompt);

  const result = await runner(process.execPath, args, {
    cwd: repoRoot,
    env,
    timeoutMs,
  });
  return summarizeCompanionPermissionProofResult({ result, companionPath, expectedToken });
}

function buildPermissionProofPrompt({ key, peer, expectedToken }) {
  return [
    '<task>',
    `Runtime doctor permission proof for ${key} targeting ${peer}. Reply with exactly one short line: ${expectedToken}.`,
    '</task>',
    '',
    '<permission_boundary>',
    '<rule>Use the current host permission policy; do not request elevation or change settings.</rule>',
    '<rule>Do not inspect, create, delete, or modify repository files.</rule>',
    '<rule>Do not include secrets, account details, environment values, or prompt text.</rule>',
    '<rule>If the host blocks execution or asks for approval, let the companion return the failure rather than bypassing it.</rule>',
    '</permission_boundary>',
    '',
    '<expected_output>',
    expectedToken,
    '</expected_output>',
  ].join('\n');
}

function summarizeCompanionPermissionProofResult({ result, companionPath, expectedToken }) {
  const summary = summarizeCompanionSmokeResult({ result, companionPath, expectedToken });
  const operatorActionKind = summary.status === 'passed' ? null : classifyOperatorActionKind(summary);
  return {
    ...summary,
    status: operatorActionKind ? 'operator_action_required' : summary.status,
    operator_action_required: Boolean(operatorActionKind),
    operator_action_kind: operatorActionKind,
    permission_failure: Boolean(operatorActionKind),
    permission_failure_kind: operatorActionKind,
    permission_policy: {
      host_native_default: true,
      relaxed_by_doctor: false,
      injected_flags: [],
    },
  };
}

function classifyOperatorActionKind(summary) {
  const text = [
    summary.companion_error_code,
    summary.envelope_status,
    summary.stderr_summary,
    summary.error?.kind,
    summary.error?.message,
  ].filter(Boolean).join(' ');
  const textKind = classifyOperatorActionText(text);
  if (textKind) return textKind;
  if (summary.peer_stdout_operator_action_kind) return summary.peer_stdout_operator_action_kind;
  if (summary.error?.detail_kind) return summary.error.detail_kind;
  return null;
}

function classifyOperatorActionText(text) {
  if (!text) return null;
  if (/\b(peer_unauthenticated|not logged in|login required|auth required|authentication required|unauthorized|forbidden|401|403)\b/i.test(text)) {
    return 'auth_required';
  }
  if (/\b(approval|consent|permission prompt|requires permission|requires approval|approval required)\b/i.test(text)) {
    return 'permission_required';
  }
  if (/\b(sandbox|read-only|read only|not allowed|operation not permitted|permission denied|EACCES|EPERM|denied)\b/i.test(text)) {
    return 'sandbox_blocked';
  }
  return null;
}

async function buildDeepPeerSmokeSection({
  requested,
  execute,
  readiness,
  companion,
  modelEffort,
  repoRoot,
  env,
  runner,
  timeoutMs,
}) {
  const directions = {};
  for (const key of ['claude_to_codex', 'codex_to_claude']) {
    const directionReadiness = readiness[key];
    const companionDirection = companion.directions[key];
    const directionSettings = modelEffort.directions[key];
    const blocked = directionReadiness.blockers.length > 0;
    const direction = {
      direction: directionReadiness.direction,
      requested,
      execution: execute && requested && !blocked ? 'pending' : 'not_executed',
      status: !requested ? 'not_requested' : blocked ? directionReadiness.status : 'ready_with_warnings',
      plan: requested
        ? execute
          ? 'explicit executor requested; peer agent is invoked through the companion contract when readiness is not blocked'
          : 'plan-only preflight; no peer agent is executed by runtime:doctor'
        : 'not requested',
      model: directionSettings.model,
      effort: directionSettings.effort,
      blockers: directionReadiness.blockers,
      warnings: directionReadiness.warnings,
      result: null,
      next_step: requested
        ? blocked
          ? 'resolve blockers before a future explicit peer smoke executor is attempted'
          : execute
            ? 'inspect the sanitized smoke result metadata; raw peer output is intentionally omitted'
            : 'future executor work may use this preflight to run a manual or explicitly approved peer smoke'
        : 'rerun with --deep-peer-smoke to include this plan-only preflight',
    };
    if (requested && execute && blocked) {
      direction.execution = 'skipped';
      direction.result = {
        status: 'skipped',
        reason: 'readiness blockers prevent live peer execution',
      };
    } else if (requested && execute) {
      direction.result = await executeDeepPeerSmokeDirection({
        key,
        repoRoot,
        companionDirection,
        directionSettings,
        runner,
        env,
        timeoutMs,
      });
      direction.execution = 'executed';
      direction.status = direction.result.status;
      if (direction.result.operator_action_required) {
        direction.next_step = 'operator must satisfy host permission or auth preconditions outside runtime:doctor, then rerun the explicit smoke';
      }
    }
    directions[key] = direction;
  }
  return {
    requested,
    executed: Boolean(requested && execute),
    peer_execution: Boolean(requested && execute),
    mode: execute ? 'explicit_executor' : 'plan_only_preflight',
    status: execute
      ? summarizeDeepPeerSmokeExecutionStatus({ requested, directions })
      : summarizeDeepPeerSmokePlanStatus({ requested, directions }),
    reason: requested
      ? execute
        ? 'runtime:doctor executed the deep peer smoke through the companion contract behind an explicit executor flag'
        : 'runtime:doctor plans the explicit deep peer smoke preflight but does not execute peer agents'
      : 'not requested',
    directions,
    limits: [
      execute
        ? 'Explicit executor; peer agents are invoked only when --deep-peer-smoke and --execute-deep-peer-smoke are both supplied.'
        : 'Plan-only preflight; runtime:doctor does not execute peer agents.',
      'Raw peer stdout is not included in doctor output; only status, exit code, byte count, SHA-256, and timing metadata are reported.',
      'No host-native config, auth, secrets, sandbox, or permission state is mutated.',
      'Codex plugin-hook feature/trust state and permission limits remain visible; no host parity claim is made.',
    ],
  };
}

function summarizeDeepPeerSmokePlanStatus({ requested, directions }) {
  if (!requested) return 'not_requested';
  const statuses = Object.values(directions).map((direction) => direction.status);
  if (statuses.every((status) => !['ready_with_warnings', 'available'].includes(status))) return 'blocked';
  if (statuses.some((status) => !['ready_with_warnings', 'available'].includes(status))) return 'partially_blocked';
  return 'ready_with_warnings';
}

function summarizeDeepPeerSmokeExecutionStatus({ requested, directions }) {
  if (!requested) return 'not_requested';
  const statuses = Object.values(directions).map((direction) => direction.status);
  if (statuses.every((status) => status === 'passed')) return 'passed';
  if (statuses.some((status) => status === 'operator_action_required')) return 'operator_action_required';
  if (statuses.some((status) => ['skipped', 'blocked', 'unavailable', 'unauthenticated', 'not_installed'].includes(status))) return 'blocked';
  return 'failed';
}

async function executeDeepPeerSmokeDirection({
  key,
  repoRoot,
  companionDirection,
  directionSettings,
  runner,
  env,
  timeoutMs,
}) {
  const companionPath = companionDirection.selected?.path;
  if (!companionPath) {
    return {
      status: 'blocked',
      reason: `companion ${companionDirection.filename} is not available`,
    };
  }
  const expectedToken = `RUNTIME_DOCTOR_SMOKE_OK ${companionDirection.peer}`;
  const prompt = buildDeepPeerSmokePrompt({ key, peer: companionDirection.peer, expectedToken });
  const args = [
    companionPath,
    'task',
    '--cwd',
    repoRoot,
    '--output-format',
    'json',
  ];
  if (directionSettings.model.value) args.push('--model', directionSettings.model.value);
  if (directionSettings.effort.value) args.push('--effort', directionSettings.effort.value);
  args.push(prompt);

  const result = await runner(process.execPath, args, {
    cwd: repoRoot,
    env,
    timeoutMs,
  });
  return summarizeCompanionSmokeResult({ result, companionPath, expectedToken });
}

function buildDeepPeerSmokePrompt({ key, peer, expectedToken }) {
  return [
    '<task>',
    `Runtime doctor deep peer smoke for ${key}. Reply with exactly one short line: ${expectedToken}.`,
    '</task>',
    '',
    '<grounding_rules>',
    '<rule>Do not inspect or modify repository files.</rule>',
    '<rule>Do not include secrets, account details, or environment values.</rule>',
    '<rule>This is a liveness smoke only; do not perform broader analysis.</rule>',
    '</grounding_rules>',
    '',
    '<expected_output>',
    expectedToken,
    '</expected_output>',
  ].join('\n');
}

async function buildWorkflowContinuationProofSection({
  requested,
  execute,
  readiness,
  modelEffort,
  repoRoot,
  homeDir,
  env,
  runner,
  timeoutMs,
  selfUrl = import.meta.url,
}) {
  const directionSpecs = {
    claude_to_codex: {
      host: 'claude',
      peer: 'codex',
      branch: 'runtime-workflow-proof-claude-to-codex',
      expectedToken: 'RUNTIME_WORKFLOW_CONTINUATION_OK codex',
    },
    codex_to_claude: {
      host: 'codex',
      peer: 'claude',
      branch: 'runtime-workflow-proof-codex-to-claude',
      expectedToken: 'RUNTIME_WORKFLOW_CONTINUATION_OK claude',
    },
  };
  const directions = {};
  for (const key of ['claude_to_codex', 'codex_to_claude']) {
    const directionReadiness = readiness[key];
    const directionSettings = modelEffort.directions[key];
    const spec = directionSpecs[key];
    const blocked = directionReadiness.blockers.length > 0;
    const direction = {
      direction: directionReadiness.direction,
      requested,
      execution: execute && requested && !blocked ? 'pending' : 'not_executed',
      status: !requested ? 'not_requested' : blocked ? directionReadiness.status : 'ready_with_warnings',
      plan: requested
        ? execute
          ? 'explicit workflow continuation executor requested; runtime creates temporary engineer state, dispatches a peer through engineer dispatch-peer, then commits the ensemble result'
          : 'plan-only workflow continuation preflight; no peer agent or workflow state mutation is executed by runtime:doctor'
        : 'not requested',
      model: directionSettings.model,
      effort: directionSettings.effort,
      workflow: {
        host: spec.host,
        peer: spec.peer,
        branch: spec.branch,
        temp_repo: execute && requested && !blocked ? 'ephemeral_tmpdir' : null,
      },
      blockers: directionReadiness.blockers,
      warnings: [
        ...directionReadiness.warnings,
        execute
          ? 'workflow continuation executor requested; engineer state writes are confined to an ephemeral temp repo'
          : 'workflow continuation proof is plan-only until --execute-workflow-continuation-proof is supplied',
      ],
      result: null,
      next_step: requested
        ? blocked
          ? 'resolve blockers before executing workflow continuation proof'
          : execute
            ? 'inspect sanitized workflow continuation metadata; raw peer output and prompt text are intentionally omitted'
            : 'rerun with --workflow-continuation-proof --execute-workflow-continuation-proof to prove engineer workflow state and dispatch'
        : 'rerun with --workflow-continuation-proof to include this workflow continuation preflight',
    };
    if (requested && execute && blocked) {
      direction.execution = 'skipped';
      direction.result = {
        status: 'skipped',
        reason: 'readiness blockers prevent workflow continuation proof execution',
      };
    } else if (requested && execute) {
      direction.result = await executeWorkflowContinuationProofDirection({
        key,
        spec,
        repoRoot,
        homeDir,
        selfUrl,
        directionSettings,
        runner,
        env,
        timeoutMs,
      });
      direction.execution = 'executed';
      direction.status = direction.result.status;
      if (direction.result.operator_action_required) {
        direction.next_step = 'operator must satisfy host permission or auth preconditions outside runtime:doctor, then rerun workflow continuation proof';
      }
    }
    directions[key] = direction;
  }
  return {
    requested,
    executed: Boolean(requested && execute),
    peer_execution: Boolean(requested && execute),
    workflow_state: requested && execute ? 'ephemeral_temp_repo' : 'none',
    mode: !requested ? 'not_requested' : execute ? 'explicit_engineer_workflow_executor' : 'plan_only_preflight',
    status: execute
      ? summarizeWorkflowContinuationProofExecutionStatus({ requested, directions })
      : summarizeWorkflowContinuationProofPlanStatus({ requested, directions }),
    reason: requested
      ? execute
        ? 'runtime:doctor executed an engineer workflow continuation proof behind an explicit executor flag'
        : 'runtime:doctor plans the workflow continuation preflight but does not execute peer agents or mutate workflow state'
      : 'not requested',
    directions,
    limits: [
      execute
        ? 'Explicit executor; peer agents are invoked only when --workflow-continuation-proof and --execute-workflow-continuation-proof are both supplied.'
        : 'Plan-only preflight; runtime:doctor does not execute peer agents or mutate workflow state.',
      'The executor creates workflow files only inside an ephemeral temp repo, then removes that temp repo best-effort.',
      'The executor uses engineer state.mjs create/read/ensemble-commit and engineer dispatch-peer.mjs; direct companion smoke alone is insufficient for this proof.',
      'Raw peer stdout and prompt text are not included in doctor output; only status, exit codes, byte count, SHA-256, timing metadata, and state-check booleans are reported.',
      'No host-native config, auth, secrets, sandbox, permission, or repository source state is mutated.',
    ],
  };
}

function summarizeWorkflowContinuationProofPlanStatus({ requested, directions }) {
  if (!requested) return 'not_requested';
  const statuses = Object.values(directions).map((direction) => direction.status);
  if (statuses.every((status) => !['ready_with_warnings', 'available'].includes(status))) return 'blocked';
  if (statuses.some((status) => !['ready_with_warnings', 'available'].includes(status))) return 'partially_blocked';
  return 'ready_with_warnings';
}

function summarizeWorkflowContinuationProofExecutionStatus({ requested, directions }) {
  if (!requested) return 'not_requested';
  const statuses = Object.values(directions).map((direction) => direction.status);
  if (statuses.every((status) => status === 'passed')) return 'passed';
  if (statuses.some((status) => status === 'operator_action_required')) return 'operator_action_required';
  if (statuses.some((status) => status === 'timed_out')) return 'timed_out';
  if (statuses.some((status) => ['skipped', 'blocked', 'unavailable', 'unauthenticated', 'not_installed'].includes(status))) return 'blocked';
  return 'failed';
}

const ENGINEER_ROOT_ENV_OVERRIDE = 'AGENTIC_ENGINEER_ROOT';

// Each host keeps its installed plugins in a versioned cache (ADR-0061
// §Decision 3). The Codex marketplace clone tracks the repository's main
// branch and is never a candidate. The trees that make code a host's, never a
// checkout, come from lib/caller-host.mjs, which consensus shares (C49).
function engineerHostLayout(env, home) {
  const codexHome = resolveCodexHome(env, home);
  const trees = hostTrees({ env, home });
  return {
    claude: {
      roots: trees.claude.roots,
      base: join(home, '.claude', 'plugins', 'cache', 'agentic-plugins', 'engineer'),
      manifest: join('.claude-plugin', 'plugin.json'),
    },
    codex: {
      roots: trees.codex.roots,
      base: join(codexHome, 'plugins', 'cache', 'agentic-plugins', 'engineer'),
      manifest: join('.codex-plugin', 'plugin.json'),
    },
  };
}

async function isReadableFile(path) {
  try {
    await access(path, fsConstants.R_OK);
    const st = await stat(path);
    return st.isFile();
  } catch {
    return false;
  }
}

// The engineer install in one host cache: absent, installed without a readable
// scripts/state.mjs ('unusable'), or the SemVer-max install that has one.
async function newestEngineerInstall({ base, manifest }) {
  let entries;
  try {
    entries = await readdir(base, { withFileTypes: true });
  } catch {
    return { state: 'absent' };
  }
  const installed = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const versionRoot = join(base, entry.name);
    let parsed;
    try {
      parsed = JSON.parse(await readFile(join(versionRoot, manifest), 'utf8'));
    } catch {
      continue;
    }
    if (parsed?.name !== 'engineer') continue;
    installed.push({
      version: typeof parsed.version === 'string' ? parsed.version : '0.0.0',
      root: versionRoot,
      capable: await isReadableFile(join(versionRoot, 'scripts', 'state.mjs')),
    });
  }
  if (installed.length === 0) return { state: 'absent' };
  installed.sort((a, b) => semverCompare(String(b.version), String(a.version)));
  const capable = installed.find((c) => c.capable);
  if (!capable) return { state: 'unusable', version: installed[0].version };
  return { state: 'ok', root: capable.root, version: capable.version };
}

// Runtime-OWNED resolver for the INSTALLED engineer plugin root
// (machine-bootstrap-contract.md §8.2). The workflow-continuation proof needs the
// engineer tool where it actually lives — the host plugin cache — NOT
// `repoRoot/plugins/engineer`, which is absent on a consumer machine or in the
// ephemeral scratch repo a machine bootstrap points doctor at. Mirrors the
// orchestrator discover-engineer.mjs ladder but is a PRIVATE runtime copy:
// ADR-0010 §5 forbids importing across plugins. Deliberately does NOT consult
// repoRoot — that is the proof workspace's concern, and conflating the two is the
// §8.2 defect.
//
// Ladder (ADR-0061 §Decision 3): env override `AGENTIC_ENGINEER_ROOT` (never
// falls through) → the versioned install cache of the host doctor runs from →
// the other host's cache, only when the first has no engineer installed (that
// fallback is reported in `crossHostFallback`) → the sibling checkout, only
// when doctor itself runs from a checkout. Claude goes first for a checkout
// caller. An engineer installed on the caller's host without a readable
// scripts/state.mjs is a failure, not a reason to cross hosts.
//
// Returns `{ root, source, host, callerHost, crossHostFallback, version?,
// reason? }` — `root` is null when nothing resolved; `source` is
// 'env-override', 'claude-cache', 'codex-cache', 'sibling-monorepo' or null.
export async function locateInstalledEngineerRoot({ env = process.env, home = homedir(), selfUrl = import.meta.url } = {}) {
  const hosts = engineerHostLayout(env, home);
  const selfPath = selfPathOf(selfUrl);
  const caller = callerHostOf(selfPath, hosts);
  const callerHost = caller ?? 'checkout';

  const override = env[ENGINEER_ROOT_ENV_OVERRIDE];
  if (typeof override === 'string' && override.length > 0) {
    if (isAbsolute(override) && await isReadableFile(join(override, 'scripts', 'state.mjs'))) {
      return { root: realOrResolvedPath(override), source: 'env-override', host: null, callerHost, crossHostFallback: false };
    }
    return {
      root: null,
      source: 'env-override',
      host: null,
      callerHost,
      crossHostFallback: false,
      reason: `${ENGINEER_ROOT_ENV_OVERRIDE} is set but is not an absolute engineer root with a readable scripts/state.mjs`,
    };
  }

  const order = caller === 'codex' ? ['codex', 'claude'] : ['claude', 'codex'];
  for (const host of order) {
    const install = await newestEngineerInstall(hosts[host]);
    if (install.state === 'absent') continue;
    const provenance = {
      source: `${host}-cache`,
      host,
      callerHost,
      crossHostFallback: caller !== null && host !== caller,
    };
    if (install.state === 'unusable') {
      return {
        root: null,
        ...provenance,
        reason: `engineer ${install.version} in the ${host} plugin cache has no readable scripts/state.mjs`,
      };
    }
    return { root: realOrResolvedPath(install.root), ...provenance, version: install.version };
  }

  // Sibling monorepo — doctor.mjs lives at <runtime-root>/scripts/doctor.mjs.
  // A sibling that resolves into an install cache or a marketplace clone is not
  // a checkout.
  if (caller === null && selfPath) {
    const sibling = resolve(dirname(selfPath), '..', '..', 'engineer');
    if (rootOwnership(sibling, [...hosts.codex.roots, ...hosts.claude.roots]) === 0
        && await isReadableFile(join(sibling, 'scripts', 'state.mjs'))) {
      return { root: realOrResolvedPath(sibling), source: 'sibling-monorepo', host: null, callerHost, crossHostFallback: false };
    }
  }
  return {
    root: null,
    source: null,
    host: null,
    callerHost,
    crossHostFallback: false,
    reason: 'engineer plugin not found in the Claude or Codex plugin cache',
  };
}

// `locateInstalledEngineerRoot`, or `null` when nothing resolved.
export async function resolveInstalledEngineerRoot(options = {}) {
  const located = await locateInstalledEngineerRoot(options);
  return located.root ? located : null;
}

async function executeWorkflowContinuationProofDirection({
  key,
  spec,
  repoRoot,
  homeDir,
  selfUrl,
  directionSettings,
  runner,
  env,
  timeoutMs,
}) {
  // §8.2 — the installed-tool root (host plugin cache), resolved SEPARATELY from the
  // ephemeral proof workspace (tempRepo below). repoRoot is the caller's repo, which
  // on a consumer machine or a bootstrap scratch dir has no plugins/engineer.
  const engineer = await locateInstalledEngineerRoot({ env, home: homeDir, selfUrl });
  // Where the tool root came from, kept beside it: a Codex-run doctor that fell
  // back to the Claude cache resolved an unpinned copy (ADR-0061 §Decision 4).
  const toolRootProvenance = {
    tool_root_caller_host: engineer.callerHost,
    tool_root_cross_host_fallback: engineer.crossHostFallback,
  };
  if (!engineer.root) {
    return {
      status: 'blocked',
      reason: `${engineer.reason} — install engineer, or set AGENTIC_ENGINEER_ROOT to a plugin checkout (resolver ladder: env override → this host's install cache → the other host's cache → sibling checkout)`,
      installed_tool_root: null,
      tool_root_source: engineer.source ?? 'none',
      ...toolRootProvenance,
    };
  }
  const statePath = join(engineer.root, 'scripts', 'state.mjs');
  const dispatchPath = join(engineer.root, 'scripts', 'dispatch-peer.mjs');
  const missingScript = await firstMissingReadablePath([
    { label: 'engineer state script', path: statePath },
    { label: 'engineer dispatch script', path: dispatchPath },
  ]);
  if (missingScript) {
    return {
      status: 'blocked',
      reason: `${missingScript.label} is not readable`,
      missing_path: missingScript.path,
      installed_tool_root: engineer.root,
      tool_root_source: engineer.source,
      ...toolRootProvenance,
    };
  }

  const tempRepo = await mkdtemp(join(tmpdir(), 'runtime-workflow-proof-'));
  const runId = `workflow-proof-${key}`;
  const stateChecks = {
    workflow_created: false,
    pending_recorded: false,
    commit_recorded: false,
    pending_cleared: false,
  };
  let workflowId = null;
  try {
    const gitInit = await runner('git', ['init', '-q', '-b', spec.branch], {
      cwd: tempRepo,
      env,
      timeoutMs,
    });
    if (!gitInit.ok) {
      return summarizeWorkflowContinuationCommandFailure({
        command: 'git init',
        result: gitInit,
        status: gitInit.timed_out ? 'timed_out' : 'blocked',
        reason: 'temporary proof repo could not be initialized',
        stateChecks,
      });
    }

    const createResult = await runner(process.execPath, [
      statePath,
      'create',
      '--repo-root',
      tempRepo,
      '--verb',
      'compose',
      '--host',
      spec.host,
      '--git-baseline-branch',
      spec.branch,
      '--git-baseline-head',
      'workflow-continuation-proof',
      '--original-request',
      'runtime doctor workflow continuation proof',
      '--current-phase',
      'compose',
      '--next-action',
      'dispatch workflow continuation proof',
    ], {
      cwd: tempRepo,
      env,
      timeoutMs,
    });
    if (!createResult.ok) {
      return summarizeWorkflowContinuationCommandFailure({
        command: 'state create',
        result: createResult,
        status: createResult.timed_out ? 'timed_out' : 'failed',
        reason: 'engineer state create failed',
        stateChecks,
      });
    }
    const workflowPath = extractWorkflowPath(createResult.stdout);
    workflowId = workflowPath ? basename(workflowPath).replace(/\.md$/, '') : null;
    stateChecks.workflow_created = Boolean(workflowPath);
    if (!workflowPath) {
      return summarizeWorkflowContinuationCommandFailure({
        command: 'state create',
        result: createResult,
        status: 'failed',
        reason: 'engineer state create did not return a workflow path',
        stateChecks,
      });
    }

    const expectedToken = spec.expectedToken;
    const dispatchArgs = [
      dispatchPath,
      '--peer',
      spec.peer,
      '--prompt-text',
      buildWorkflowContinuationProofPrompt({ key, peer: spec.peer, expectedToken }),
      '--output-format',
      'json',
      '--cwd',
      tempRepo,
      '--workflow-path',
      workflowPath,
      '--phase',
      'compose',
      '--ensemble-type',
      'workflow-continuation-proof',
      '--run-id',
      runId,
    ];
    if (directionSettings.model.value) dispatchArgs.push('--model', directionSettings.model.value);
    if (directionSettings.effort.value) dispatchArgs.push('--effort', directionSettings.effort.value);
    const dispatchResult = await runner(process.execPath, dispatchArgs, {
      cwd: tempRepo,
      env,
      timeoutMs,
    });
    const dispatchSummary = summarizeCompanionSmokeResult({
      result: dispatchResult,
      companionPath: relative(repoRoot, dispatchPath),
      expectedToken,
    });

    const pendingRead = await readWorkflowFrontmatterWithRunner({
      runner,
      statePath,
      workflowPath,
      cwd: tempRepo,
      env,
      timeoutMs,
      stateChecks,
      command: 'state read after dispatch',
    });
    if (!pendingRead.ok) {
      return {
        ...dispatchSummary,
        ...pendingRead.failure,
        status: pendingRead.failure.status,
        workflow: workflowProofWorkflowSummary({ spec, runId, workflowId }),
      };
    }
    stateChecks.pending_recorded = hasWorkflowPendingRun(pendingRead.frontmatter, runId);

    if (dispatchSummary.status !== 'passed') {
      return {
        ...dispatchSummary,
        status: dispatchSummary.status,
        workflow: workflowProofWorkflowSummary({ spec, runId, workflowId }),
        state_checks: stateChecks,
      };
    }

    const commitResult = await runner(process.execPath, [
      statePath,
      'ensemble-commit',
      '--workflow-path',
      workflowPath,
      '--run-id',
      runId,
      '--phase',
      'compose',
      '--ensemble-type',
      'workflow-continuation-proof',
      '--verdict',
      'passed',
      '--summary',
      'runtime doctor workflow continuation proof passed',
    ], {
      cwd: tempRepo,
      env,
      timeoutMs,
    });
    if (!commitResult.ok) {
      return summarizeWorkflowContinuationCommandFailure({
        command: 'state ensemble-commit',
        result: commitResult,
        status: commitResult.timed_out ? 'timed_out' : 'failed',
        reason: 'engineer ensemble commit failed',
        workflow: workflowProofWorkflowSummary({ spec, runId, workflowId }),
        stateChecks,
      });
    }

    const committedRead = await readWorkflowFrontmatterWithRunner({
      runner,
      statePath,
      workflowPath,
      cwd: tempRepo,
      env,
      timeoutMs,
      stateChecks,
      command: 'state read after commit',
    });
    if (!committedRead.ok) {
      return {
        ...dispatchSummary,
        ...committedRead.failure,
        status: committedRead.failure.status,
        workflow: workflowProofWorkflowSummary({ spec, runId, workflowId }),
      };
    }
    stateChecks.pending_cleared = !hasWorkflowPendingRun(committedRead.frontmatter, runId);
    stateChecks.commit_recorded = hasWorkflowEnsembleResult(committedRead.frontmatter, runId);
    const passed = stateChecks.workflow_created &&
      stateChecks.pending_recorded &&
      stateChecks.pending_cleared &&
      stateChecks.commit_recorded;
    return {
      ...dispatchSummary,
      status: passed ? 'passed' : 'failed',
      // §8.2 — the two roots are distinct: the installed tool (host cache / env / sibling)
      // and the ephemeral proof workspace the run happened IN.
      installed_tool_root: engineer.root,
      tool_root_source: engineer.source,
      ...toolRootProvenance,
      workflow: workflowProofWorkflowSummary({ spec, runId, workflowId }),
      state_checks: stateChecks,
      state_failure: passed ? null : 'engineer state did not record pending and committed ensemble continuation as expected',
    };
  } finally {
    try {
      await rm(tempRepo, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup; temp proof state is explicitly non-authoritative.
    }
  }
}

function buildWorkflowContinuationProofPrompt({ key, peer, expectedToken }) {
  return [
    '<task>',
    `Runtime doctor workflow continuation proof for ${key}. Reply with exactly one short line: ${expectedToken}.`,
    '</task>',
    '',
    '<grounding_rules>',
    '<rule>Do not inspect or modify repository source files.</rule>',
    '<rule>Do not include secrets, account details, environment values, or prompt text.</rule>',
    '<rule>This proves the engineer workflow dispatch path only; do not perform broader analysis.</rule>',
    '</grounding_rules>',
    '',
    '<expected_output>',
    expectedToken,
    '</expected_output>',
  ].join('\n');
}

async function firstMissingReadablePath(entries) {
  for (const entry of entries) {
    try {
      await access(entry.path, fsConstants.R_OK);
    } catch {
      return entry;
    }
  }
  return null;
}

function extractWorkflowPath(stdout) {
  const line = String(stdout ?? '').trim().split(/\r?\n/).filter(Boolean).at(-1);
  return line || null;
}

async function readWorkflowFrontmatterWithRunner({
  runner,
  statePath,
  workflowPath,
  cwd,
  env,
  timeoutMs,
  stateChecks,
  command,
}) {
  const result = await runner(process.execPath, [
    statePath,
    'read',
    '--workflow-path',
    workflowPath,
  ], {
    cwd,
    env,
    timeoutMs,
  });
  if (!result.ok) {
    return {
      ok: false,
      failure: summarizeWorkflowContinuationCommandFailure({
        command,
        result,
        status: result.timed_out ? 'timed_out' : 'failed',
        reason: 'engineer state read failed',
        stateChecks,
      }),
    };
  }
  const frontmatter = parseJsonObject(result.stdout);
  if (!frontmatter) {
    return {
      ok: false,
      failure: summarizeWorkflowContinuationCommandFailure({
        command,
        result,
        status: 'failed',
        reason: 'engineer state read did not return frontmatter JSON',
        stateChecks,
      }),
    };
  }
  return { ok: true, frontmatter };
}

function summarizeWorkflowContinuationCommandFailure({
  command,
  result,
  status,
  reason,
  workflow = null,
  stateChecks,
}) {
  const summary = {
    status,
    command,
    reason,
    companion_exit_code: result.exit_code,
    companion_error_code: result.error_code,
    timed_out: Boolean(result.timed_out),
    stderr_summary: result.stderr ? truncate(sanitizeValue(result.stderr), 200) : null,
    error: {
      kind: sanitizeValue(result.error_code ?? `${command.replace(/\s+/g, '_')}_failed`),
      message: sanitizeValue(result.error_message ?? result.stderr ?? reason),
    },
    workflow,
    state_checks: stateChecks,
  };
  const operatorActionKind = classifyOperatorActionKind(summary);
  return {
    ...summary,
    status: operatorActionKind ? 'operator_action_required' : summary.status,
    operator_action_required: Boolean(operatorActionKind),
    operator_action_kind: operatorActionKind,
  };
}

function workflowProofWorkflowSummary({ spec, runId, workflowId }) {
  return {
    host: spec.host,
    peer: spec.peer,
    branch: spec.branch,
    run_id: runId,
    workflow_id: workflowId,
    temp_repo: 'ephemeral_tmpdir',
  };
}

function hasWorkflowPendingRun(frontmatter, runId) {
  return Array.isArray(frontmatter?.pending_ensemble) &&
    frontmatter.pending_ensemble.some((entry) => entry?.run_id === runId);
}

function hasWorkflowEnsembleResult(frontmatter, runId) {
  return Array.isArray(frontmatter?.ensemble_results) &&
    frontmatter.ensemble_results.some((entry) => entry?.run_id === runId);
}

function summarizeCompanionSmokeResult({ result, companionPath, expectedToken }) {
  const parsed = parseJsonObject(result.stdout);
  const peerStdout = typeof parsed?.stdout === 'string' ? parsed.stdout : '';
  const expectedTokenPresent = peerStdout.includes(expectedToken);
  const passed = result.ok && parsed?.status === 'success' && parsed?.exit_code === 0 && expectedTokenPresent;
  const summary = {
    status: passed ? 'passed' : result.timed_out ? 'timed_out' : 'failed',
    companion_path: companionPath,
    companion_exit_code: result.exit_code,
    companion_error_code: result.error_code,
    timed_out: Boolean(result.timed_out),
    envelope_status: parsed?.status ?? null,
    peer_host: parsed?.peer_host ?? null,
    peer_model: parsed?.peer_model ?? null,
    peer_exit_code: parsed?.exit_code ?? null,
    expected_token_present: expectedTokenPresent,
    stdout_bytes: Buffer.byteLength(peerStdout, 'utf8'),
    stdout_sha256: peerStdout ? sha256(peerStdout) : null,
    peer_stdout_operator_action_kind: passed ? null : classifyOperatorActionText(peerStdout),
    metadata: normalizeSmokeMetadata(parsed?.metadata),
    stderr_summary: result.stderr ? truncate(sanitizeValue(result.stderr), 200) : null,
    error: normalizeSmokeError({ parsed, result }),
  };
  const operatorActionKind = summary.status === 'passed' ? null : classifyOperatorActionKind(summary);
  return {
    ...summary,
    status: operatorActionKind ? 'operator_action_required' : summary.status,
    operator_action_required: Boolean(operatorActionKind),
    operator_action_kind: operatorActionKind,
  };
}

function parseJsonObject(value) {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeSmokeMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object') return null;
  return {
    duration_ms: Number.isFinite(metadata.duration_ms) ? metadata.duration_ms : null,
    started_at: sanitizeValue(metadata.started_at),
    completed_at: sanitizeValue(metadata.completed_at),
  };
}

function normalizeSmokeError({ parsed, result }) {
  if (parsed?.error && typeof parsed.error === 'object') {
    const detailKind = classifyOperatorActionText(parsed.error.detail);
    const error = {
      kind: sanitizeValue(parsed.error.kind),
      message: sanitizeValue(parsed.error.message),
    };
    if (detailKind) error.detail_kind = detailKind;
    return error;
  }
  if (result.ok && parsed) return null;
  return {
    kind: sanitizeValue(result.error_code ?? 'companion_execution_error'),
    message: sanitizeValue(result.error_message ?? result.stderr ?? 'companion did not return a successful JSON envelope'),
  };
}

function buildDirectionReadiness({
  direction,
  caller,
  peer,
  companion,
  requiredPeerFeatures,
  deepPeerSmoke,
  executeDeepPeerSmoke,
  permissionProof,
  executePermissionProof,
  workflowContinuationProof,
  executeWorkflowContinuationProof,
}) {
  const blockers = [];
  const warnings = [];
  if (caller.status !== 'available') blockers.push(cliUnavailableText(caller));
  if (peer.status !== 'available') blockers.push(cliUnavailableText(peer));
  if (peer.auth.status === 'unauthenticated') blockers.push(`${peer.name} unauthenticated`);
  if (peer.auth.status === 'sandbox_limited') blockers.push(`${peer.name} auth probe sandbox-limited`);
  if (peer.auth.status === 'blocked') blockers.push(`${peer.name} auth probe blocked`);
  if (companion.status !== 'available') blockers.push(`companion ${companion.filename} ${companion.status}`);
  for (const feature of requiredPeerFeatures) {
    if (peer.feature_surface[feature] !== true) warnings.push(`${peer.name} feature not observed: ${feature}`);
  }
  if (caller.name === 'codex') {
    // Stage-aware gate (ADR-0030): Codex removed the plugin_hooks flag
    // (>= ~0.134), so on current Codex the bundled-hook gate is generic
    // [features].hooks; only legacy Codex 0.130-0.133 keys readiness on
    // plugin_hooks. Mirror the canonical pluginHooksRemoved/hookGateEnabled
    // gate (see buildCodexPluginHooks) so this readiness warning never tells
    // a current-Codex operator to set the removed [features].plugin_hooks flag.
    const pluginHooksRemoved = caller.feature_surface.codex_plugin_hooks_stage === 'removed';
    const hookGateEnabled = pluginHooksRemoved
      ? caller.feature_surface.codex_global_hooks
      : caller.feature_surface.codex_plugin_hooks;
    warnings.push(hookGateEnabled === true
      ? 'Codex plugin hooks are enabled; bundled lifecycle hooks still require hook review/trust in the active host session'
      : caller.feature_surface.codex_global_hooks === true
        // Reachable only on legacy (non-removed) Codex, where plugin_hooks IS
        // the correct gate; on the removed stage a true global gate takes the
        // branch above, so the legacy flag advice never shows on current Codex.
        ? 'Codex global hooks are available, but bundled plugin hooks require [features].plugin_hooks=true before automatic plugin lifecycle hooks run'
        : 'Codex hooks are not fully enabled in the observed feature surface; bundled plugin lifecycle hooks will not run automatically');
  }
  if (permissionProof) {
    warnings.push(executePermissionProof
      ? 'permission proof executor requested; sanitized execution evidence appears under permission_proof'
      : 'permission proof requested but not executed by runtime:doctor');
  } else {
    warnings.push('companion permission readiness is not checked until --permission-proof is requested');
  }
  if (!deepPeerSmoke) {
    warnings.push('read-only inference only; no peer-agent smoke executed');
  } else if (executeDeepPeerSmoke) {
    warnings.push('deep peer smoke executor requested; sanitized execution evidence appears under deep_peer_smoke');
  } else {
    warnings.push('deep peer smoke requested but not executed by runtime:doctor v0.1');
  }
  if (!workflowContinuationProof) {
    warnings.push('engineer workflow continuation proof not requested');
  } else if (executeWorkflowContinuationProof) {
    warnings.push('workflow continuation proof executor requested; sanitized execution evidence appears under workflow_continuation_proof');
  } else {
    warnings.push('workflow continuation proof requested but not executed by runtime:doctor');
  }
  return {
    direction,
    status: blockers.length > 0 ? classifyPrimaryBlocker(blockers) : warnings.length > 0 ? 'available_with_warnings' : 'available',
    blockers,
    warnings,
  };
}

// The read-only per-direction preflight `buildPermissionProofSection` runs
// before every permission proof: CLI spawn, peer auth, companion script, and
// the peer's permission flags, without executing a peer. It was shared with
// `--sandbox-permission-probe` until ADR-0064 Decision 4 removed that option.
// Its status strings, `read_only_probe_passed` among them, stay as they were:
// recorded artifacts store them under `permission_proof.directions.*.preflight`.
function buildDirectionPermissionPreflight({
  requested,
  direction,
  caller,
  peer,
  companion,
  requiredPermissionFeatures,
  peerExecutionEvidence = 'no companion command or peer agent was executed',
}) {
  if (!requested) {
    return {
      direction,
      requested: false,
      executed: false,
      peer_execution: false,
      status: 'unknown',
      reason: 'read-only doctor runs the permission preflight only when --permission-proof is requested',
      probes: [],
    };
  }

  const probes = [
    probeResult({
      name: 'caller_cli_spawn',
      status: caller.status === 'available' ? 'passed' : 'unavailable',
      evidence: `${caller.name} version probe ${caller.version.status}`,
    }),
    probeResult({
      name: 'peer_cli_spawn',
      status: peer.status === 'available' ? 'passed' : 'unavailable',
      evidence: `${peer.name} version probe ${peer.version.status}`,
    }),
    probeResult({
      name: 'peer_auth_status',
      status: peer.auth.status === 'available' ? 'passed' : peer.auth.status,
      evidence: `${peer.name} auth ${peer.auth.status}`,
    }),
    probeResult({
      name: 'companion_script_preflight',
      status: companion.status === 'available' ? 'passed' : companion.status,
      evidence: companion.selected
        ? `${companion.filename} contract ${companion.selected.contract_version ?? 'unknown'}`
        : `${companion.filename} ${companion.status}`,
    }),
    buildPermissionSurfaceProbe(peer, requiredPermissionFeatures),
    probeResult({
      name: 'peer_execution_boundary',
      status: 'passed',
      evidence: peerExecutionEvidence,
    }),
  ];

  const blockers = probes.filter((probe) => probe.status !== 'passed');
  return {
    direction,
    requested: true,
    executed: true,
    peer_execution: false,
    status: blockers.length > 0 ? 'blocked' : 'read_only_probe_passed',
    reason: blockers.length > 0
      ? 'one or more read-only sandbox/permission preflight probes failed'
      : 'read-only sandbox/permission preflight probes passed without executing peers',
    probes,
    blockers: blockers.map((probe) => `${probe.name}: ${probe.status}`),
  };
}

function buildPermissionSurfaceProbe(peer, requiredPermissionFeatures) {
  const missing = requiredPermissionFeatures.filter((feature) => peer.feature_surface[feature] !== true);
  return probeResult({
    name: 'peer_permission_surface',
    status: missing.length === 0 ? 'passed' : 'blocked',
    evidence: missing.length === 0
      ? `${peer.name} exposes ${requiredPermissionFeatures.join(', ')}`
      : `${peer.name} missing ${missing.join(', ')}`,
  });
}

function probeResult({ name, status, evidence }) {
  return {
    name,
    status,
    evidence: sanitizeValue(evidence),
  };
}

// A CLI that is not available, and, when it could not be resolved (C180), the
// reason, which names the variable to set: the operator then sees what to
// change rather than a bare "unavailable" and proofs skipped behind it. The
// text keeps "unavailable", which classifyPrimaryBlocker keys on.
function cliUnavailableText(cli) {
  const reason = cli.launch_failure?.reason;
  return reason ? `${cli.name} CLI unavailable: ${reason}` : `${cli.name} CLI unavailable`;
}

function classifyPrimaryBlocker(blockers) {
  if (blockers.some((b) => /unavailable/.test(b))) return 'unavailable';
  if (blockers.some((b) => /unauthenticated/.test(b))) return 'unauthenticated';
  if (blockers.some((b) => /blocked|sandbox-limited/.test(b))) return 'blocked';
  return 'not_installed';
}

function summarizeOverall(report) {
  const hardFailures = [];
  for (const [name, cli] of Object.entries(report.clis)) {
    if (cli.status !== 'available') {
      hardFailures.push(cli.launch_failure?.reason ? `${name} cli ${cli.status}: ${cli.launch_failure.reason}` : `${name} cli ${cli.status}`);
    }
    if (cli.auth.status === 'unauthenticated') hardFailures.push(`${name} auth unauthenticated`);
    if (cli.auth.status === 'sandbox_limited') hardFailures.push(`${name} auth sandbox_limited`);
  }
  for (const [direction, readiness] of Object.entries(report.readiness)) {
    if (!['available', 'available_with_warnings'].includes(readiness.status)) hardFailures.push(`${direction} ${readiness.status}`);
  }
  if (report.deep_peer_smoke.executed && !['passed', 'operator_action_required'].includes(report.deep_peer_smoke.status)) {
    hardFailures.push(`deep peer smoke ${report.deep_peer_smoke.status}`);
  }
  if (report.permission_proof.executed && !['passed', 'operator_action_required'].includes(report.permission_proof.status)) {
    hardFailures.push(`permission proof ${report.permission_proof.status}`);
  }
  if (report.workflow_continuation_proof.executed && !['passed', 'operator_action_required'].includes(report.workflow_continuation_proof.status)) {
    hardFailures.push(`workflow continuation proof ${report.workflow_continuation_proof.status}`);
  }
  const warnings = [];
  for (const [name, plugin] of Object.entries(report.plugins)) {
    if (!['available', 'source_available'].includes(plugin.status)) warnings.push(`${name} plugin ${plugin.status}`);
  }
  for (const [name, ledger] of Object.entries(report.ledgers)) {
    if (ledger.workflows.status === 'blocked') warnings.push(`${name} workflow files malformed`);
    if (ledger.peer_runs.status === 'blocked') warnings.push(`${name} peer-run ledger needs attention`);
  }
  if (report.settings_runs.status === 'blocked') {
    warnings.push('settings execution artifact health blocked');
  } else {
    // An interrupted write-ahead run (planned / in-progress) is the load-bearing
    // signal (machine-bootstrap-contract.md §1.5) — surface it even though it has
    // zero failures, else the reader migration would be invisible to the operator.
    if (report.settings_runs.interrupted || report.settings_runs.latest?.status === 'refused') {
      warnings.push('latest settings execution is a nonterminal/refused write-ahead record (interrupted run)');
    }
    if (report.settings_runs.latest?.plugin_management?.failed > 0) {
      warnings.push('latest settings plugin-management execution has failures');
    }
    if ((report.settings_runs.latest?.plugin_management?.blocked ?? 0) > 0) {
      warnings.push('latest settings plugin-management execution has blocked actions');
    }
    if ((report.settings_runs.latest?.plugin_cleanup?.failed ?? 0) > 0 || (report.settings_runs.latest?.plugin_cleanup?.blocked ?? 0) > 0) {
      warnings.push('latest settings plugin-cleanup execution has failures');
    }
    if (report.settings_runs.latest?.codex_hook_review?.requested && report.settings_runs.latest.codex_hook_review.status !== 'attested') {
      warnings.push('latest settings Codex hook review attestation was not accepted');
    }
  }
  if (report.consensus_runs.status === 'blocked') {
    warnings.push('consensus execution artifact health blocked');
  } else if (report.consensus_runs.latest?.summary?.failed > 0) {
    const timeoutCount = report.consensus_runs.latest.failure_summary?.timeout ?? 0;
    if (timeoutCount > 0) {
      warnings.push(`latest consensus execution timed out for ${timeoutCount} peer(s); retryable-failed=${report.consensus_runs.latest.summary.failed_retryable}`);
    } else {
      warnings.push('latest consensus execution has failures');
    }
  }
  // ADR-0044 S4 — a half-enabled capture chain is exactly the state the
  // readiness diagnosis exists to surface; `off` and `ready` stay silent.
  // Advisory infrastructure: warnings, never hard failures.
  if (report.session_capture.status === 'blocked') {
    warnings.push(`session capture blocked (${report.session_capture.states.join(', ')})`);
  } else if (report.session_capture.status === 'config-fail-closed') {
    warnings.push('session capture config fail-closed (session config unreadable or invalid)');
  }
  // ADR-0045 S8 — the entry-side hook-chain mirror; same advisory posture.
  if (report.entry_brief.status === 'blocked') {
    warnings.push(`entry brief hook chain blocked (${report.entry_brief.states.join(', ')})`);
  } else if (report.entry_brief.status === 'config-fail-closed') {
    warnings.push('entry brief config fail-closed (entry-brief config unreadable or invalid)');
  }
  if (report.artifact_inventory?.executed && report.artifact_inventory.status === 'blocked') {
    warnings.push('runtime artifact inventory blocked');
  } else if (report.artifact_inventory?.executed && report.artifact_inventory.status === 'needs_attention') {
    // ADR-0047 §7 — a registry family (doctor/settings) over cap ONLY
    // because its runs are pinned (cited / live / latest) is informational, not
    // a fault. Consult the retention reconciliation: warn only when genuine
    // (non-demoted) attention remains, and always warn if the pin scan itself
    // could not complete. Non-registry families keep their raw over-cap fault.
    const reconciled = report.retention?.executed ? report.retention.reconciled : null;
    const stillFaulted = reconciled ? reconciled.attention.length > 0 : true;
    if (stillFaulted) warnings.push('runtime artifact inventory exceeds retention guidance');
  } else if (report.retention?.executed && report.retention.scan_complete === false) {
    // Inventory itself was within caps, but a pin source could not be fully
    // evaluated — surface the fail-closed state so the operator knows deletion
    // is withheld (an unscannable source is treated as citing everything).
    warnings.push('runtime retention pin scan incomplete (deletion withheld)');
  }
  // A retention section that FAILED to compute (planner exception) must not
  // headline as pass on an otherwise-clean inventory (Codex review MINOR).
  if (report.retention?.requested && report.retention.executed === false && report.retention.status === 'blocked') {
    warnings.push('runtime retention plan blocked (planner failed)');
  }
  // The machine scope has its OWN status; the top-level status is repo-only by
  // design (backward compatibility). Without this, an unreadable machine home or a
  // bootstrap family over its cap would headline `pass` — doctor reporting healthy on
  // an inventory ADR-0046 §4 makes mandatory.
  if (report.artifact_inventory?.executed && report.artifact_inventory.machine?.status === 'blocked') {
    warnings.push('machine-global artifact inventory blocked');
  } else if (report.artifact_inventory?.executed && report.artifact_inventory.machine?.status === 'needs_attention') {
    warnings.push('machine-global artifact inventory exceeds retention guidance');
  }
  if (report.host_parity.status !== 'pass') {
    warnings.push(`host parity ${report.host_parity.status}`);
  }
  if (report.deep_peer_smoke.executed && report.deep_peer_smoke.status === 'operator_action_required') {
    warnings.push('deep peer smoke requires operator action outside runtime:doctor');
  }
  if (report.permission_proof.executed && report.permission_proof.status === 'operator_action_required') {
    warnings.push('permission proof requires operator action outside runtime:doctor');
  }
  if (report.workflow_continuation_proof.executed && report.workflow_continuation_proof.status === 'operator_action_required') {
    warnings.push('workflow continuation proof requires operator action outside runtime:doctor');
  }
  return {
    status: hardFailures.length > 0 ? 'fail' : warnings.length > 0 ? 'warning' : 'pass',
    hard_failures: hardFailures,
    warnings,
  };
}

export function formatText(report) {
  const lines = [];
  lines.push(`runtime:doctor ${report.runtime_version} (${report.overall.status})`);
  lines.push(`repo: ${report.repo_root}`);
  lines.push('read-only: true');
  if (typeof report.exit_code === 'number') {
    lines.push(`exit-code: ${report.exit_code} (${exitCodeName(report.exit_code)})`);
  }
  // A failed record is only visible in text mode if it is printed: the artifact
  // line below is gated on `written`, so without this the default format would
  // report the exit code and then say nothing about why.
  if (report.doctor_artifact?.status === 'write_failed') {
    lines.push(`doctor-artifact: write_failed at ${report.doctor_artifact.failed_phase ?? 'unknown'} phase (${report.doctor_artifact.error ?? 'no detail'})`);
    if (report.doctor_artifact.artifact_pointer) {
      lines.push(`doctor-artifact: the artifact itself was written to ${report.doctor_artifact.artifact_pointer} but no pointer publishes it`);
    }
  }
  if (report.doctor_artifact?.written) {
    lines.push(`doctor-artifact: ${report.doctor_artifact.artifact_pointer}; latest=${report.doctor_artifact.latest_pointer}`);
  }
  lines.push('');
  lines.push('Readiness Matrix');
  for (const name of ['claude', 'codex']) {
    const host = report.readiness_matrix.hosts[name];
    const hookText = name === 'codex'
      ? `hooks=global:${featureFlagEvidence(host.hooks.global_hooks, host.hooks.global_hooks_stage)}, plugin-local:${featureFlagEvidence(host.hooks.plugin_local_hooks, host.hooks.plugin_local_hooks_stage)}, automatic-plugin-hooks=${host.hooks.automatic_plugin_hooks}, packaging=${host.hooks.packaging_status}`
      : `hooks=automatic-plugin-hooks:${host.hooks.automatic_plugin_hooks}`;
    lines.push(`- ${name}: available=${host.available.status}; installed=${host.installed.status}; authenticated=${host.authenticated.status}; peer-model=${host.model_when_peer.value ?? '<host-default>'} (${host.model_when_peer.source}); peer-effort=${host.effort_when_peer.value ?? '<host-default>'} (${host.effort_when_peer.source}); ${hookText}`);
    lines.push(`  install-evidence: ${host.installed.evidence}`);
  }
  for (const key of ['claude_to_codex', 'codex_to_claude']) {
    const direction = report.readiness_matrix.directions[key];
    lines.push(`- ${direction.direction}: readiness=${direction.status}; companion=${direction.companion.status}; execution-readiness=${direction.execution_readiness.status}; model=${direction.model.value ?? '<host-default>'}; effort=${direction.effort.value ?? '<host-default>'}; blockers=${direction.blocker_count}; warnings=${direction.warning_count}`);
  }
  lines.push('');
  lines.push('Experience Parity');
  const experience = report.experience_parity;
  lines.push(`- status: ${experience.status}; score=${experience.score_percent}%; satisfied=${experience.counts.satisfied}; partial=${experience.counts.partial}; not-verified=${experience.counts.not_verified}; blocked=${experience.counts.blocked}; manual-followups=${experience.manual_followup_count}`);
  for (const criterion of experience.criteria) {
    lines.push(`- ${criterion.status}: ${criterion.id}; weight=${criterion.earned_weight}/${criterion.weight}; ${criterion.label}`);
    lines.push(`  evidence: ${criterion.evidence}`);
    if (criterion.next_step) lines.push(`  next: ${criterion.next_step}`);
  }
  if (experience.next_actions.length > 0) {
    lines.push('- next-actions:');
    for (const action of experience.next_actions.slice(0, 8)) {
      const commandText = action.commands?.length > 0 ? `; commands=${action.commands.join(' | ')}` : '';
      lines.push(`  - ${action.source}:${action.id}; host=${action.host}${commandText}; reason=${action.reason}`);
    }
  }
  for (const limit of experience.limits) lines.push(`- limit: ${limit}`);
  if (report.recorded_doctor_proof?.status && report.recorded_doctor_proof.status !== 'missing') {
    lines.push(`- recorded-doctor-proof: ${report.recorded_doctor_proof.status}; run=${report.recorded_doctor_proof.run_id}; artifact=${report.recorded_doctor_proof.artifact_pointer}`);
    for (const reason of report.recorded_doctor_proof.reasons ?? []) {
      lines.push(`  reason: ${reason}`);
    }
  }
  lines.push('');
  lines.push('Host CLIs');
  for (const name of ['claude', 'codex']) {
    const cli = report.clis[name];
    lines.push(`- ${name}: ${cli.status}; version=${cli.version.text || cli.version.status}; auth=${cli.auth.status}`);
    if (cli.launch_failure) lines.push(`  cannot start: ${cli.launch_failure.reason}`);
    if (name === 'codex') {
      lines.push(`  hooks: global=${featureFlagEvidence(cli.feature_surface.codex_global_hooks, cli.feature_surface.codex_global_hooks_stage)}; plugin-local=${featureFlagEvidence(cli.feature_surface.codex_plugin_hooks, cli.feature_surface.codex_plugin_hooks_stage)}; automatic-plugin-hooks=${Boolean(cli.feature_surface.automatic_plugin_hooks)}`);
    }
  }
  lines.push('');
  lines.push('Codex Plugin Hooks');
  const codexHooks = report.codex_plugin_hooks;
  lines.push(`- status=${codexHooks.status}; bundled=${codexHooks.summary.bundled_plugins.join(',') || 'none'}; manifest-exposed=${codexHooks.summary.manifest_exposed_plugins.join(',') || 'none'}; default-file-only=${codexHooks.summary.default_file_only_plugins.join(',') || 'none'}; command-warnings=${(codexHooks.summary.command_warning_plugins ?? []).join(',') || 'none'}`);
  // Shared with settings' renderer (S8a5) — one template, so the two surfaces cannot
  // describe the same machine differently.
  lines.push(...formatCodexHookStateLines(codexHooks.hook_state));
  for (const target of codexHooks.review_targets ?? []) {
    lines.push(`  review-target: ${target.plugin}@${target.version ?? 'unknown'}; origin=${target.origin ?? '<unknown>'}; manifest-exposed=${target.manifest_exposed}; path=${target.hooks_path ?? '<unknown>'}; events=${target.events.join(',') || 'none'}; handlers=${target.handler_count}; commands=${target.command_count}; command-platform=${target.command_platform ?? 'unknown'}; warnings=${target.command_warnings.join(',') || 'none'}`);
    for (const command of target.commands ?? []) {
      lines.push(`    hook-command: ${command}`);
    }
    lines.push(`    expected: ${target.expected_review}`);
  }
  for (const recommendation of codexHooks.recommendations) {
    lines.push(`  ${recommendation.action}: ${recommendation.detail}`);
    if (recommendation.next_step) lines.push(`  next: ${recommendation.next_step}`);
  }
  lines.push('');
  lines.push('Plugin Command Surface');
  const claudeSurface = report.plugin_command_surface.claude;
  lines.push(`- claude: mode=${claudeSurface.mode}; install=${Boolean(claudeSurface.supports.install_plugin)}; update=${Boolean(claudeSurface.supports.update_plugin)}; uninstall=${Boolean(claudeSurface.supports.uninstall_plugin)}; list=${Boolean(claudeSurface.supports.list_plugin)}; materialization=${claudeSurface.materialization.status}`);
  if (claudeSurface.observed_surfaces) {
    lines.push(`  observed: cli-plugin=${claudeSurface.observed_surfaces.cli_plugin}; slash-plugin=${claudeSurface.observed_surfaces.slash_plugin}`);
  }
  if (claudeSurface.materialization.next_step) lines.push(`  next: ${claudeSurface.materialization.next_step}`);
  const codexSurface = report.plugin_command_surface.codex;
  lines.push(`- codex: mode=${codexSurface.mode}; plugin-add=${Boolean(codexSurface.supports.install_plugin)}; plugin-list=${Boolean(codexSurface.supports.list_plugin)}; plugin-remove=${Boolean(codexSurface.supports.remove_plugin)}; marketplace-add=${Boolean(codexSurface.supports.marketplace_add)}; marketplace-list=${Boolean(codexSurface.supports.marketplace_list)}; marketplace-upgrade=${Boolean(codexSurface.supports.marketplace_upgrade)}; marketplace-remove=${Boolean(codexSurface.supports.marketplace_remove)}; materialization=${codexSurface.materialization.status}`);
  if (codexSurface.materialization.next_step) lines.push(`  next: ${codexSurface.materialization.next_step}`);
  if (report.plugin_command_surface.manual_followups?.length > 0) {
    lines.push('');
    lines.push('Manual Follow-ups');
    for (const followup of report.plugin_command_surface.manual_followups) {
      lines.push(`- ${followup.id}: host=${followup.host}; status=${followup.status}`);
      lines.push(`  reason: ${followup.reason}`);
      lines.push(`  environment: ${followup.environment}`);
      for (const command of followup.commands ?? []) lines.push(`  command: ${command}`);
      lines.push(`  verify: ${followup.verify}`);
      for (const target of followup.review_targets ?? []) {
        lines.push(`  review-target: ${target.plugin}@${target.version ?? 'unknown'}; events=${target.events.join(',') || 'none'}; commands=${target.command_count}; warnings=${target.command_warnings.join(',') || 'none'}`);
      }
    }
  }
  lines.push('');
  lines.push('Plugins');
  for (const name of PLUGIN_NAMES) {
    const plugin = report.plugins[name];
    const sourceVersion = plugin.source?.claude_manifest?.version ?? plugin.source?.codex_manifest?.version ?? 'n/a';
    lines.push(`- ${name}: ${plugin.status}; source=${sourceVersion}; claude-cache=${plugin.cache.claude.status}; codex-cache=${plugin.cache.codex.status}`);
  }
  lines.push('');
  const codexIdentity = report.codex_install_identity;
  if (codexIdentity) {
    // ADR-0061 §Decision 4: three facts per Codex plugin, never collapsed into one.
    lines.push('Codex Install Identity');
    lines.push(`- catalog: ${codexIdentity.catalog_read_status}; pin-phase=${codexIdentity.pin_phase ?? 'unknown'}${codexPinPhaseNote(codexIdentity)}`);
    const snapshotLine = codexSnapshotRevisionLine(codexIdentity.phase_evidence);
    if (snapshotLine) lines.push(snapshotLine);
    for (const name of PLUGIN_NAMES) {
      const fact = codexIdentity.plugins?.[name];
      if (!fact || (fact.target_status !== 'pinned' && fact.target_status !== 'invalid')) continue;
      const target = fact.target_status === 'pinned' ? `${fact.target_ref}@${String(fact.target_sha).slice(0, 12)}` : `invalid pin`;
      lines.push(`- ${name}: ${fact.currentness}; target=${target}; installed=${fact.installed_version ?? 'none'} (${fact.installed_source ?? 'n/a'}); identity=${fact.identity_status ?? 'n/a'}${fact.identity_reason ? ` (${fact.identity_reason})` : ''}`);
    }
    for (const edge of codexIdentity.sibling_resolution?.cross_host ?? []) {
      lines.push(`- sibling: ${edge.caller} -> ${edge.sibling} predicted from the Claude cache (Codex has no ${edge.sibling} installed)`);
    }
    lines.push('');
  }
  lines.push('Companions');
  for (const key of ['claude_to_codex', 'codex_to_claude']) {
    const direction = report.companions.directions[key];
    lines.push(`- ${direction.label}: ${direction.status}; contract=${direction.selected?.contract_version ?? 'n/a'}`);
  }
  lines.push('');
  lines.push('Host Parity');
  lines.push(`- status: ${report.host_parity.status}; issues=${report.host_parity.issue_count}; differences=${report.host_parity.difference_count}`);
  for (const entry of [...report.host_parity.issues, ...report.host_parity.differences]) {
    lines.push(`- ${entry.severity}: ${entry.id}${entry.plugin ? ` (${entry.plugin})` : ''}; host=${entry.host}; ${entry.summary}`);
    lines.push(`  evidence: ${entry.evidence}`);
    lines.push(`  next: ${entry.next_step}`);
  }
  lines.push('');
  lines.push('Model / Effort');
  for (const key of ['claude_to_codex', 'codex_to_claude']) {
    const direction = report.model_effort.directions[key];
    lines.push(`- ${key}: model=${direction.model.value ?? '<host-default>'} (${direction.model.source}); effort=${direction.effort.value ?? '<host-default>'} (${direction.effort.source})`);
  }
  lines.push('');
  lines.push('Readiness');
  for (const key of ['claude_to_codex', 'codex_to_claude']) {
    const readiness = report.readiness[key];
    lines.push(`- ${readiness.direction}: ${readiness.status}`);
    for (const blocker of readiness.blockers) lines.push(`  blocker: ${blocker}`);
    for (const warning of readiness.warnings) lines.push(`  warning: ${warning}`);
  }
  lines.push('');
  if (report.permission_proof.requested) {
    lines.push('Permission Proof');
    lines.push(`- mode: ${report.permission_proof.mode}; requested=${report.permission_proof.requested}; executed=${report.permission_proof.executed}; peer-execution=${report.permission_proof.peer_execution}; status=${report.permission_proof.status}`);
    for (const key of ['claude_to_codex', 'codex_to_claude']) {
      const direction = report.permission_proof.directions[key];
      lines.push(`- ${direction.direction}: ${direction.status}; execution=${direction.execution}; model=${direction.model.value ?? '<host-default>'}; effort=${direction.effort.value ?? '<host-default>'}`);
      lines.push(`  plan: ${direction.plan}`);
      lines.push(`  permission-policy: host-default=${direction.permission_policy.host_native_default}; relaxed-by-doctor=${direction.permission_policy.relaxed_by_doctor}; injected-flags=${direction.permission_policy.injected_flags.length}`);
      if (direction.preflight?.probes) {
        for (const probe of direction.preflight.probes) lines.push(`  probe ${probe.name}: ${probe.status}; ${probe.evidence}`);
      }
      if (direction.result && direction.execution === 'executed') {
        lines.push(`  result: peer=${direction.result.peer_host ?? '<unknown>'}; envelope=${direction.result.envelope_status ?? '<none>'}; exit=${direction.result.peer_exit_code ?? direction.result.companion_exit_code ?? '<none>'}; expected-token=${direction.result.expected_token_present}; stdout-bytes=${direction.result.stdout_bytes}; stdout-sha256=${direction.result.stdout_sha256 ?? '<empty>'}; operator-action-required=${Boolean(direction.result.operator_action_required)}`);
        if (direction.result.operator_action_kind) lines.push(`  operator-action-kind: ${direction.result.operator_action_kind}`);
        if (direction.result.metadata?.duration_ms !== null && direction.result.metadata?.duration_ms !== undefined) {
          lines.push(`  duration-ms: ${direction.result.metadata.duration_ms}`);
        }
        if (direction.result.error?.message) lines.push(`  error: ${direction.result.error.message}`);
      } else if (direction.result?.reason) {
        lines.push(`  result: ${direction.result.reason}`);
      }
      if (direction.blockers.length > 0) {
        for (const blocker of direction.blockers) lines.push(`  blocker: ${blocker}`);
      }
      lines.push(`  next: ${direction.next_step}`);
    }
    for (const limit of report.permission_proof.limits) lines.push(`- limit: ${limit}`);
    lines.push('');
  }
  if (report.deep_peer_smoke.requested) {
    lines.push('Deep Peer Smoke');
    lines.push(`- mode: ${report.deep_peer_smoke.mode}; requested=${report.deep_peer_smoke.requested}; executed=${report.deep_peer_smoke.executed}; peer-execution=${report.deep_peer_smoke.peer_execution}; status=${report.deep_peer_smoke.status}`);
    for (const key of ['claude_to_codex', 'codex_to_claude']) {
      const direction = report.deep_peer_smoke.directions[key];
      lines.push(`- ${direction.direction}: ${direction.status}; execution=${direction.execution}; model=${direction.model.value ?? '<host-default>'}; effort=${direction.effort.value ?? '<host-default>'}`);
      lines.push(`  plan: ${direction.plan}`);
      if (direction.result && direction.execution === 'executed') {
        lines.push(`  result: peer=${direction.result.peer_host ?? '<unknown>'}; envelope=${direction.result.envelope_status ?? '<none>'}; exit=${direction.result.peer_exit_code ?? direction.result.companion_exit_code ?? '<none>'}; expected-token=${direction.result.expected_token_present}; stdout-bytes=${direction.result.stdout_bytes}; stdout-sha256=${direction.result.stdout_sha256 ?? '<empty>'}`);
        lines.push(`  operator-action-required=${Boolean(direction.result.operator_action_required)}`);
        if (direction.result.operator_action_kind) lines.push(`  operator-action-kind: ${direction.result.operator_action_kind}`);
        if (direction.result.metadata?.duration_ms !== null && direction.result.metadata?.duration_ms !== undefined) {
          lines.push(`  duration-ms: ${direction.result.metadata.duration_ms}`);
        }
        if (direction.result.error?.message) lines.push(`  error: ${direction.result.error.message}`);
      } else if (direction.result?.reason) {
        lines.push(`  result: ${direction.result.reason}`);
      }
      if (direction.blockers.length > 0) {
        for (const blocker of direction.blockers) lines.push(`  blocker: ${blocker}`);
      }
      lines.push(`  next: ${direction.next_step}`);
    }
    for (const limit of report.deep_peer_smoke.limits) lines.push(`- limit: ${limit}`);
    lines.push('');
  }
  if (report.workflow_continuation_proof.requested) {
    lines.push('Workflow Continuation Proof');
    lines.push(`- mode: ${report.workflow_continuation_proof.mode}; requested=${report.workflow_continuation_proof.requested}; executed=${report.workflow_continuation_proof.executed}; peer-execution=${report.workflow_continuation_proof.peer_execution}; workflow-state=${report.workflow_continuation_proof.workflow_state}; status=${report.workflow_continuation_proof.status}`);
    for (const key of ['claude_to_codex', 'codex_to_claude']) {
      const direction = report.workflow_continuation_proof.directions[key];
      lines.push(`- ${direction.direction}: ${direction.status}; execution=${direction.execution}; model=${direction.model.value ?? '<host-default>'}; effort=${direction.effort.value ?? '<host-default>'}`);
      lines.push(`  plan: ${direction.plan}`);
      lines.push(`  workflow: host=${direction.workflow.host}; peer=${direction.workflow.peer}; branch=${direction.workflow.branch}; temp-repo=${direction.workflow.temp_repo ?? 'none'}`);
      if (direction.result && direction.execution === 'executed') {
        lines.push(`  result: peer=${direction.result.peer_host ?? '<unknown>'}; envelope=${direction.result.envelope_status ?? '<none>'}; exit=${direction.result.peer_exit_code ?? direction.result.companion_exit_code ?? '<none>'}; expected-token=${direction.result.expected_token_present}; stdout-bytes=${direction.result.stdout_bytes ?? '<none>'}; stdout-sha256=${direction.result.stdout_sha256 ?? '<empty>'}; operator-action-required=${Boolean(direction.result.operator_action_required)}`);
        if (direction.result.installed_tool_root) {
          lines.push(`  installed-tool-root: ${direction.result.installed_tool_root} (source=${direction.result.tool_root_source}${direction.result.tool_root_cross_host_fallback ? `; cross-host fallback from the ${direction.result.tool_root_caller_host} host` : ''}); proof-workspace=ephemeral (§8.2 — the two roots are distinct)`);
        }
        if (direction.result.workflow) {
          lines.push(`  state-workflow: id=${direction.result.workflow.workflow_id ?? '<unknown>'}; run-id=${direction.result.workflow.run_id}; temp-repo=${direction.result.workflow.temp_repo}`);
        }
        if (direction.result.state_checks) {
          lines.push(`  state-checks: workflow-created=${Boolean(direction.result.state_checks.workflow_created)}; pending-recorded=${Boolean(direction.result.state_checks.pending_recorded)}; pending-cleared=${Boolean(direction.result.state_checks.pending_cleared)}; commit-recorded=${Boolean(direction.result.state_checks.commit_recorded)}`);
        }
        if (direction.result.operator_action_kind) lines.push(`  operator-action-kind: ${direction.result.operator_action_kind}`);
        if (direction.result.metadata?.duration_ms !== null && direction.result.metadata?.duration_ms !== undefined) {
          lines.push(`  duration-ms: ${direction.result.metadata.duration_ms}`);
        }
        if (direction.result.error?.message) lines.push(`  error: ${direction.result.error.message}`);
        if (direction.result.state_failure) lines.push(`  state-failure: ${direction.result.state_failure}`);
      } else if (direction.result?.reason) {
        lines.push(`  result: ${direction.result.reason}`);
      }
      if (direction.blockers.length > 0) {
        for (const blocker of direction.blockers) lines.push(`  blocker: ${blocker}`);
      }
      lines.push(`  next: ${direction.next_step}`);
    }
    for (const limit of report.workflow_continuation_proof.limits) lines.push(`- limit: ${limit}`);
    lines.push('');
  }
  lines.push('Settings Execution Artifacts');
  lines.push(`- status: ${report.settings_runs.status}; count=${report.settings_runs.count}; malformed=${report.settings_runs.malformed}`);
  if (report.settings_runs.latest) {
    const latest = report.settings_runs.latest;
    lines.push(`- latest: ${latest.run_id}; status=${latest.status}; terminal=${latest.terminal !== false}; artifact=${latest.artifact_pointer}`);
    if (report.settings_runs.interrupted) {
      lines.push(`  ⚠ interrupted: ${report.settings_runs.recovery}`);
    }
    lines.push(`  plugin-management: mode=${latest.plugin_management.mode ?? '<unknown>'}; executed=${latest.plugin_management.summary.executed}; failed=${latest.plugin_management.summary.failed}; blocked=${latest.plugin_management.summary.blocked ?? 0}; retryable-failed=${latest.plugin_management.summary.failed_retryable}; non-retryable-failed=${latest.plugin_management.summary.failed_non_retryable}`);
    lines.push(`  plugin-cleanup: mode=${latest.plugin_cleanup.mode ?? '<unknown>'}; executed=${latest.plugin_cleanup.summary.executed}; failed=${latest.plugin_cleanup.summary.failed}; blocked=${latest.plugin_cleanup.summary.blocked}; retryable-failed=${latest.plugin_cleanup.summary.failed_retryable}; non-retryable-failed=${latest.plugin_cleanup.summary.failed_non_retryable}`);
    lines.push(`  codex-hook-review: status=${latest.codex_hook_review.status}; attested=${latest.codex_hook_review.attested}; bundled=${latest.codex_hook_review.bundled_plugins.join(',') || 'none'}`);
    for (const failure of latest.plugin_management.failures) {
      lines.push(`  failure: ${failure.plugin}/${failure.host} ${failure.action}; type=${failure.failure_type}; retryable=${failure.retryable}`);
      if (failure.retry_after) lines.push(`    retry-after: ${failure.retry_after}`);
      if (failure.doctor_hint) lines.push(`    doctor: ${failure.doctor_hint}`);
    }
    for (const failure of latest.plugin_cleanup.failures) {
      lines.push(`  cleanup-failure: ${failure.plugin}/${failure.host} ${failure.action}; type=${failure.failure_type}; retryable=${failure.retryable}`);
      if (failure.retry_after) lines.push(`    retry-after: ${failure.retry_after}`);
      if (failure.doctor_hint) lines.push(`    doctor: ${failure.doctor_hint}`);
    }
  }
  if (report.settings_runs.codex_hook_review?.latest) {
    // Render the CURRENCY status, not the recorded one — a stale attestation must never read
    // as `attested` here while doctor's own mirror asks the operator to re-review (§SCOPE-3).
    const currency = report.settings_runs.codex_hook_review;
    const review = currency.latest;
    const reasonSuffix = currency.current ? '' : `; currency-reason=${currency.currency_reason ?? 'unknown'}`;
    lines.push(`  latest-codex-hook-review: status=${currency.status}${reasonSuffix}; attested-at=${review.attested_at ?? '<unknown>'}; codex-cli=${review.bound_versions?.codex ?? '<unbound>'}; plugins=${Object.entries(review.plugin_versions ?? {}).map(([name, version]) => `${name}@${version ?? 'unknown'}`).join(',') || 'none'}`);
  }
  lines.push('');
  lines.push('Consensus Execution Artifacts');
  lines.push(`- status: ${report.consensus_runs.status}; count=${report.consensus_runs.count}; malformed=${report.consensus_runs.malformed}`);
  if (report.consensus_runs.latest) {
    const latest = report.consensus_runs.latest;
    lines.push(`- latest: ${latest.run_id}; status=${latest.status}; artifact=${latest.artifact_pointer}; progress=${latest.progress_pointer ?? '<none>'}; round=${latest.round}`);
    lines.push(`  execution: peer-execution=${latest.peer_execution}; executed=${latest.summary.executed}; passed=${latest.summary.passed}; failed=${latest.summary.failed}; skipped=${latest.summary.skipped}; retryable-failed=${latest.summary.failed_retryable}; non-retryable-failed=${latest.summary.failed_non_retryable}`);
    lines.push(`  failure-summary: timeout=${latest.failure_summary.timeout}; operator-action-required=${latest.failure_summary.operator_action_required}; retryable=${latest.failure_summary.retryable}; non-retryable=${latest.failure_summary.non_retryable}`);
    if (latest.failure_summary.timeout > 0) {
      lines.push(`  warning: latest consensus execution timed out for ${latest.failure_summary.timeout} peer(s); retryable-failed=${latest.summary.failed_retryable}`);
    }
    for (const failure of latest.failures) {
      lines.push(`  failure: ${failure.peer}; status=${failure.status}; type=${failure.failure_type}; operator-action-required=${failure.operator_action_required}; retryable=${failure.retryable}; raw=${failure.raw_output.pointer}; bytes=${failure.raw_output.bytes}; sha256=${failure.raw_output.sha256}`);
      if (failure.retry_after) lines.push(`    retry-after: ${failure.retry_after}`);
      if (failure.retry_command) lines.push(`    retry-command: ${failure.retry_command}`);
    }
  }
  lines.push('');
  // Text is doctor's DEFAULT output, so a section that exists only in JSON is a
  // section most operators never see.
  if (report.receivers) {
    lines.push(`Installed Receivers (${report.receivers.state}) — ${report.receivers.install_dir_pointer}`);
    for (const entry of report.receivers.receivers) {
      const shipped = entry.shipped_in ? `; shipped in ${entry.shipped_in}` : '';
      lines.push(`- ${entry.kind}: ${entry.state}${shipped}`);
      // Only say something further when it is not the uninteresting case.
      if (entry.state !== 'current') lines.push(`  ${entry.detail}`);
    }
    if (report.receivers.reinstall_recommended) {
      lines.push('- next: runtime:bootstrap plan renders the current statusline shim in its Stage 5 fragment; back up the installed file first (the backup is the rollback).');
    }
    lines.push('');
  }
  lines.push(`Session Capture Readiness (${report.session_capture.status})`);
  lines.push(`- gate: session_capture=${report.session_capture.gate.value ?? '<fail-closed>'}; safe-mode=${report.session_capture.safe_mode.active}`);
  if (!['off', 'config-fail-closed'].includes(report.session_capture.status)) {
    lines.push(`- attention: installed=${report.session_capture.attention.installed}; version=${report.session_capture.attention.version ?? '<none>'}; enablement=${report.session_capture.attention.enablement}`);
    lines.push(`- publisher-floor: declared=${report.session_capture.publisher_floor.declared}; floor=${report.session_capture.publisher_floor.floor ?? '<none>'}; runtime=${report.session_capture.publisher_floor.runtime_version ?? '<unknown>'}; satisfied=${report.session_capture.publisher_floor.satisfied ?? '<n/a>'}`);
  }
  for (const recommendation of report.session_capture.recommendations) {
    lines.push(`- ${recommendation.state}: ${recommendation.detail}`);
    lines.push(`  next: ${recommendation.next_step}`);
  }
  lines.push('');
  // ADR-0045 S8 — entry-side hook-chain readiness (contract §18). The gate
  // diagnoses the SessionStart hook emission chain only; the cli/dashboard
  // entry-brief surfaces always compute regardless.
  lines.push(`Entry Brief Readiness (${report.entry_brief.status})`);
  lines.push(`- gate: entry_brief=${report.entry_brief.gate.value ?? '<fail-closed>'}; entry_brief_empty=${report.entry_brief.gate.empty_value ?? '<fail-closed>'}; safe-mode=${report.entry_brief.safe_mode.active}${report.entry_brief.gate.ignored_repo_keys.length > 0 ? `; ignored-repo-keys=${report.entry_brief.gate.ignored_repo_keys.join(',')}` : ''}`);
  if (!['off', 'config-fail-closed'].includes(report.entry_brief.status)) {
    lines.push(`- attention: installed=${report.entry_brief.attention.installed}; version=${report.entry_brief.attention.version ?? '<none>'}; enablement=${report.entry_brief.attention.enablement}`);
    lines.push(`- entry-floor: declared=${report.entry_brief.entry_floor.declared}; floor=${report.entry_brief.entry_floor.floor ?? '<none>'}; runtime=${report.entry_brief.entry_floor.runtime_version ?? '<unknown>'}; satisfied=${report.entry_brief.entry_floor.satisfied ?? '<n/a>'}`);
    lines.push(`- entry-executor: probed=${report.entry_brief.entry_executor.probed}; present=${report.entry_brief.entry_executor.present ?? '<unverified>'}; cached-runtime=${report.entry_brief.entry_executor.runtime_version ?? '<none>'}`);
  }
  for (const recommendation of report.entry_brief.recommendations) {
    lines.push(`- ${recommendation.state}: ${recommendation.detail}`);
    lines.push(`  next: ${recommendation.next_step}`);
  }
  lines.push('');
  if (report.artifact_inventory?.requested) {
    lines.push('Runtime Artifact Inventory');
    lines.push(`- status: ${report.artifact_inventory.status}; total-runs=${report.artifact_inventory.total.run_count}; total-files=${report.artifact_inventory.total.file_count}; total-bytes=${report.artifact_inventory.total.bytes}; unreadable=${report.artifact_inventory.total.unreadable}`);
    lines.push(`- policy: run-count-cap=${report.artifact_inventory.policy.run_count_cap}; byte-cap=${report.artifact_inventory.policy.byte_cap}`);
    for (const family of Object.values(report.artifact_inventory.families ?? {})) {
      lines.push(`- ${family.family}: status=${family.status}; runs=${family.run_count}; files=${family.file_count}; bytes=${family.bytes}; oldest-age-minutes=${family.oldest_age_minutes ?? '<unknown>'}`);
    }
    // ADR-0047 §7 (Codex review MAJOR) — do NOT render an over-cap item as a
    // fault-with-removal-recommendation when the retention reconciliation
    // demoted it to informational pinned overage; that would tell the operator
    // to "remove obsolete artifacts" for runs that are pinned evidence, directly
    // contradicting the softened status. The retention block below renders those
    // as informational.
    const demotedKeys = new Set(
      (report.retention?.executed ? report.retention.reconciled?.demoted ?? [] : []).map((d) => `${d.family}/${d.observed}/${d.limit}`),
    );
    const overageKinds = new Set(['run_count_exceeds_cap', 'bytes_exceed_cap']);
    for (const attention of report.artifact_inventory.attention ?? []) {
      if (overageKinds.has(attention.kind) && demotedKeys.has(`${attention.family}/${attention.observed}/${attention.limit}`)) continue;
      lines.push(`  retention-attention: ${attention.family}/${attention.kind}; observed=${attention.observed}; limit=${attention.limit}`);
      lines.push(`    next: ${attention.recommendation}`);
    }
    for (const limit of report.artifact_inventory.limits ?? []) lines.push(`- limit: ${limit}`);
    lines.push('');
    // The machine-global scope renders SEPARATELY (ADR-0046 §4, artifact-policy.md
    // §Inventory). Folding its families into the block above would put two roots and
    // two retention caps behind one set of numbers, so `bootstrap: runs=12` would
    // read against the repo cap of 20 and look fine while it is over its own cap
    // of 10.
    const machine = report.artifact_inventory.machine;
    if (machine) {
      lines.push('Machine-Global Artifact Inventory (~/.agentic-plugins)');
      lines.push(`- status: ${machine.status}; total-runs=${machine.total.run_count}; total-files=${machine.total.file_count}; total-bytes=${machine.total.bytes}; unreadable=${machine.total.unreadable}`);
      lines.push(`- policy: run-count-cap=${machine.policy.run_count_cap}; byte-cap=${machine.policy.byte_cap}; retention-exempt=${(machine.policy.retention_exempt ?? []).join(',') || '<none>'}`);
      for (const family of Object.values(machine.families ?? {})) {
        lines.push(`- ${family.family}: status=${family.status}; runs=${family.run_count}; files=${family.file_count}; bytes=${family.bytes}; pointer=${family.pointer}`);
      }
      for (const attention of machine.attention ?? []) {
        lines.push(`  retention-attention: ${attention.family}/${attention.kind}; observed=${attention.observed}; limit=${attention.limit}`);
        lines.push(`    next: ${attention.recommendation}`);
      }
      for (const limit of machine.limits ?? []) lines.push(`- limit: ${limit}`);
      lines.push('');
    }
  }
  if (report.retention?.executed) {
    const r = report.retention;
    lines.push('Runtime Retention Plan (ADR-0047 §7 — read-only; deletes nothing)');
    lines.push(`- status: ${r.status}; scan-complete=${r.scan_complete}; plan-hash=${r.plan_hash}`);
    for (const [family, f] of Object.entries(r.projection ?? {})) {
      lines.push(`- ${family}: runs=${f.run_count}; pinned=${f.pinned_count}; over-cap=${f.over_cap}; actionable=${f.actionable}; pinned-overage=${f.pinned_overage}`);
    }
    for (const item of r.reconciled?.demoted ?? []) {
      lines.push(`  retention-informational: ${item.family}/${item.kind}; observed=${item.observed}; limit=${item.limit} — ${item.note}`);
    }
    for (const item of r.reconciled?.attention ?? []) {
      lines.push(`  retention-attention: ${item.family}/${item.kind}; observed=${item.observed}; limit=${item.limit}`);
    }
    for (const reason of r.scan_incomplete_reasons ?? []) {
      lines.push(`  scan-incomplete: ${reason.source}${reason.family ? `/${reason.family}` : ''} — ${reason.reason}`);
    }
    lines.push('- limit: The retention plan is read-only; the separate retention-apply executor deletes only unpinned, over-cap, age-cleared runs under a reviewed plan hash.');
    lines.push('');
  } else if (report.retention?.requested && report.retention.status === 'blocked') {
    // Never silently hide a failed planner (Codex review MINOR).
    lines.push('Runtime Retention Plan (ADR-0047 §7 — read-only; deletes nothing)');
    lines.push(`- status: blocked — the retention planner failed: ${report.retention.error ?? 'unknown'}`);
    lines.push('');
  }
  lines.push('Ledgers');
  for (const key of ['engineer', 'orchestrator']) {
    const ledger = report.ledgers[key];
    lines.push(`- ${key}: storage=${ledger.storage.status}; selected=${ledger.storage.selected_home}; workflows=${ledger.workflows.count}/${ledger.workflows.status}; peer-runs=${ledger.peer_runs.count}/${ledger.peer_runs.status}; stale=${ledger.peer_runs.stale_non_terminal}`);
    if (ledger.storage.status !== 'empty') {
      lines.push(`  storage-next: ${ledger.storage.recommendation}`);
    }
  }
  lines.push('');
  lines.push('Limits');
  for (const limit of report.limits) lines.push(`- ${limit}`);
  return `${lines.join('\n')}\n`;
}

function redactCommandDetails(cli) {
  return {
    name: cli.name,
    status: cli.status,
    // C180: why the CLI could not be started, naming the variable to set.
    launch_failure: cli.launch_failure ?? null,
    version: cli.version,
    auth: cli.auth,
    feature_surface: cli.feature_surface,
    feature_command_status: cli.features,
    plugin_command_status: {
      status: cli.plugin.status,
      exit_code: cli.plugin.exit_code,
      error_code: cli.plugin.error_code,
    },
    // Status only — never persist the raw `codex plugin list --json` stdout
    // (it carries source filesystem paths); writeDoctorArtifact copies the
    // report wholesale, so the redaction boundary lives here (ADR-0034).
    ...(cli.plugin_list
      ? {
        plugin_list_command_status: {
          status: cli.plugin_list.status,
          exit_code: cli.plugin_list.exit_code,
          error_code: cli.plugin_list.error_code,
        },
      }
      : {}),
    plugin_surface: cli.plugin_surface,
  };
}

function featureFlagEvidence(enabled, stage) {
  if (enabled === true) return stage ? `true/${stage}` : 'true';
  if (enabled === false) return stage ? `false/${stage}` : 'false';
  return 'unknown';
}

// ADR-0047 §7 — the read-only retention section: run the pure planner, project
// the per-registry-family actionable/pinned split, and reconcile the raw
// artifact-inventory attention so pinned-only overage stops reading as a fault.
// Fail-closed and never throwing: any planner failure degrades to a blocked
// section rather than aborting doctor (advisory infrastructure).
async function buildRetentionSection({ repoRoot, now, artifactRetentionCap, artifactMaxBytes, inventory }) {
  try {
    const plan = await planRetention({
      repoRoot,
      now,
      caps: { runCap: artifactRetentionCap, maxBytes: artifactMaxBytes },
    });
    const projection = projectRetentionAttention(plan);
    const reconciled = reconcileRetentionAttention(inventory?.attention ?? [], projection);
    return {
      requested: true,
      executed: true,
      status: plan.scan_complete ? (reconciled.attention.length > 0 ? 'needs_attention' : 'available') : 'scan-incomplete',
      scan_complete: plan.scan_complete,
      scan_incomplete_reasons: plan.scan_incomplete_reasons,
      scan_stats: plan.scan_stats,
      plan_hash: plan.plan_hash,
      caps: plan.caps,
      projection: projection.families,
      reconciled,
    };
  } catch (err) {
    return {
      requested: true,
      executed: false,
      status: 'blocked',
      error: err?.message ?? String(err),
    };
  }
}

function manifestSummary(readResult) {
  if (!readResult.ok) return { status: 'missing', error: readResult.reason };
  return {
    status: 'available',
    name: readResult.json.name ?? null,
    version: readResult.json.version ?? null,
    hooks: summarizeManifestHookField(readResult.json.hooks),
  };
}

async function writeDoctorArtifact({ repoRoot, now, runId, report }) {
  const id = runId ? validateDoctorRunId(runId) : makeDoctorRunId(now);
  const root = join(repoRoot, '.agentic-plugins', 'runs', 'doctor');
  const runDir = resolve(root, id);
  await assertInside(root, runDir);
  await mkdir(runDir, { recursive: true });
  const reportForArtifact = JSON.parse(JSON.stringify(report));
  if (reportForArtifact.doctor_runs) delete reportForArtifact.doctor_runs.latest_report;
  reportForArtifact.doctor_artifact = {
    written: false,
    requested: false,
    status: 'not_written_inside_artifact_snapshot',
  };
  const artifact = {
    schema_version: DOCTOR_ARTIFACT_SCHEMA_VERSION,
    runtime_version: RUNTIME_VERSION,
    run_id: id,
    status: 'recorded',
    created_at: now.toISOString(),
    repo_root_pointer: '.',
    report: reportForArtifact,
    limits: [
      'This artifact is sanitized runtime:doctor output; raw peer stdout/stderr and prompt text are not stored here.',
      'The artifact records observed proof evidence only; it does not mutate host trust, auth, sandbox, permission, or config state.',
      'Consumers must reject this artifact when runtime, host, or plugin versions no longer match the current report.',
    ],
  };
  const artifactPath = join(runDir, 'doctor.json');
  // The record is TWO writes, and which one failed changes what is on disk.
  const phase = (err, name, artifactPointer = null) => {
    err.doctorWritePhase = name;
    err.doctorArtifactPointer = artifactPointer;
    return err;
  };
  const latestPath = join(root, 'latest.json');
  // ADR-0048 §3 — the artifact bytes are EVIDENCE another artifact links by
  // hash (bootstrap proof records import artifact_sha256 as artifact_hash), so
  // the write must be atomic (temp+rename; a torn doctor.json would break the
  // hash link) and the sha256 must be over the EXACT bytes on disk — computed
  // from the serialized buffer that is written, never a re-serialization.
  const artifactBytes = `${JSON.stringify(artifact, null, 2)}\n`;
  const artifactSha256 = createHash('sha256').update(artifactBytes).digest('hex');
  try {
    await writeFileAtomic(artifactPath, artifactBytes);
  } catch (err) {
    throw phase(err, 'artifact');
  }
  try {
    await writeFileAtomic(latestPath, `${JSON.stringify({
    schema_version: DOCTOR_LATEST_SCHEMA_VERSION,
    runtime_version: RUNTIME_VERSION,
    run_id: id,
    artifact_pointer: pointer(repoRoot, artifactPath),
    updated_at: now.toISOString(),
    }, null, 2)}\n`);
  } catch (err) {
    // The artifact itself LANDED; only its pointer did not. Carrying the pointer
    // out lets the operator find the orphan instead of hunting a run id.
    throw phase(err, 'latest', pointer(repoRoot, artifactPath));
  }
  return {
    written: true,
    requested: true,
    status: 'recorded',
    run_id: id,
    run_pointer: pointer(repoRoot, runDir),
    artifact_pointer: pointer(repoRoot, artifactPath),
    artifact_sha256: artifactSha256,
    latest_pointer: pointer(repoRoot, latestPath),
  };
}

// Atomic same-directory temp+rename write. The temp name is random-suffixed so
// concurrent doctor runs cannot collide on it; rename within one directory is
// atomic on POSIX, so readers observe either the old bytes or the new — never
// a torn file whose sha256 matches nothing.
async function writeFileAtomic(path, data) {
  await mkdir(dirname(path), { recursive: true });
  const tempPath = join(dirname(path), `.${basename(path)}.${randomBytes(4).toString('hex')}.tmp`);
  // The cleanup covers the WRITE as well as the rename. It used to start after
  // `writeFile`, so a write that failed part-way (ENOSPC, EIO) left the temp
  // behind — harmless while a failed record crashed the process, and no longer
  // harmless now that a failed record is survivable and the run continues.
  try {
    await writeFile(tempPath, data);
    await rename(tempPath, path);
  } catch (err) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw err;
  }
}

function makeDoctorRunId(now) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `doctor-${stamp}-${randomBytes(3).toString('hex')}`;
}

function validateDoctorRunId(value) {
  if (!DOCTOR_RUN_ID_RE.test(String(value ?? ''))) throw new Error(`Invalid doctor run id: ${value}`);
  return value;
}

async function assertInside(root, target) {
  const rel = relative(resolve(root), resolve(target));
  if (rel === '..' || rel.startsWith(`..${sep}`) || rel === '') {
    if (rel !== '') throw new Error(`Refusing to write outside doctor artifact root: ${target}`);
  }
}

function parseNonNegativeInt(value, fallback) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function sanitizeStringMap(value) {
  const result = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [key, mapValue] of Object.entries(value)) {
    const safeKey = sanitizeValue(key);
    if (!safeKey) continue;
    result[safeKey] = sanitizeValue(mapValue);
  }
  return result;
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function truncate(value, maxLength) {
  const text = String(value ?? '');
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - 3)}...`;
}

function uniqueStrings(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value.length > 0))];
}

function sameStringSet(left, right) {
  const a = uniqueStrings(left ?? []).sort();
  const b = uniqueStrings(right ?? []).sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

// --- CLI exit-code ladder -------------------------------------------------
//
// A diagnostic command reports its findings through its exit code (`git fsck`,
// `brew doctor`). Doctor did not: it fell off the end of `main()` at 0, so a
// run whose `overall.status` was `fail` with three blocked proofs was
// indistinguishable from a clean one to any script — measured, 2026-08-27.
//
// The numbers are doctor's OWN table. An earlier draft justified them as
// mirroring `bootstrap.mjs`, and the cross-host review disproved that: bootstrap
// reads 10/20/30/40 as configured-not-verified / incomplete / no-active-run /
// invalid-input, none of which is what doctor means by them. Reusing the SLOTS
// with unrelated meanings is not a shared ladder, so the only thing borrowed is
// the decade spacing, which leaves room to insert a class without renumbering.
// `0`, `1` and `2` keep the meanings doctor already shipped.
export const EXIT = Object.freeze({
  OK: 0,
  UNEXPECTED: 1,
  INVALID: 2,
  FINDINGS: 10,
  PROOF_INCOMPLETE: 20,
  PROOF_OPERATOR_ACTION: 30,
  RECORD_FAILED: 40,
});

const EXIT_NAMES = Object.freeze(Object.fromEntries(
  Object.entries(EXIT).map(([name, code]) => [code, name.toLowerCase().replace(/_/g, '-')]),
));

function exitCodeName(code) {
  return EXIT_NAMES[code] ?? 'unknown';
}

// Every report section that can carry an explicit proof executor. Pinned by
// tests/runtime/test-doctor-exit.mjs against a LIVE report: the set of top-level
// sections carrying a `mode` field is exactly these three. Two have left it:
// `egress_ack_proof` with the egress executor (ADR-0064 Decision 1), and
// `sandbox_permission_probe`, which carried a mode but proved nothing and was
// excluded here, with its option (Decision 4).
export const EXIT_PROOF_SECTIONS = Object.freeze([
  'permission_proof',
  'deep_peer_smoke',
  'workflow_continuation_proof',
]);

/**
 * The per-lane outcomes of a proof section.
 *
 * Read from `directions` rather than from the section's own aggregate status,
 * and that is not defensiveness — it is a measured requirement. Every
 * aggregator (`summarizePermissionProofExecutionStatus` and its two siblings)
 * checks `operator_action_required` BEFORE `failed` / `blocked` / `timed_out`,
 * so one direction needing an operator action MASKS a second direction that
 * outright failed. Trusting the aggregate would report the softer verdict.
 * Fixing the aggregators instead was considered and rejected here: their status
 * strings are stored in recorded artifacts, and changing them would rewrite what
 * every stored proof means.
 *
 * A section with no lanes is its own lane: its status when it executed, and
 * `not_executed` when an executor was requested but refused before running,
 * which then reads as incomplete rather than escaping as exit 0. Every section
 * in EXIT_PROOF_SECTIONS has `directions` today. The fallback was written for
 * `egress_ack_proof` (one attempt, one verdict), removed by ADR-0064
 * Decision 1, and stays as the fail-closed answer for an empty `directions`.
 */
function proofLaneStatuses(section) {
  const directions = section?.directions;
  if (directions && typeof directions === 'object') {
    const lanes = Object.values(directions);
    if (lanes.length > 0) return lanes.map((lane) => lane?.status ?? 'unknown');
  }
  if (section?.executed === true) return [section.status ?? 'unknown'];
  return ['not_executed'];
}

/** 'not-requested' | 'passed' | 'operator-action' | 'incomplete'. */
function proofVerdict(section) {
  // `mode` is the one field that separates "an executor was requested" from a
  // plan-only preflight, across all three sections. It is deliberately not
  // `requested` (true for plan-only too) nor `executed` (false for an executor
  // refused before it ran, and true for a permission run whose every lane was
  // skipped). The mode strings differ per section — `explicit_permission_executor`,
  // `explicit_executor`, `explicit_engineer_workflow_executor` — so the prefix
  // is the contract, and the only other vocabulary is `not_requested` /
  // `plan_only_preflight`.
  if (typeof section?.mode !== 'string' || !section.mode.startsWith('explicit_')) return 'not-requested';
  const statuses = proofLaneStatuses(section);
  if (statuses.every((status) => status === 'passed')) return 'passed';
  if (statuses.every((status) => status === 'passed' || status === 'operator_action_required')) return 'operator-action';
  return 'incomplete';
}

/**
 * The single mapping from a finished report to a process exit code. `main()`
 * calls it, `report.exit_code` carries its answer, and the full partition is
 * pinned in tests/runtime/test-doctor-exit.mjs.
 *
 * The rules are ordered, and the order is root-cause-first: each rule names a
 * condition that would explain the ones below it.
 *
 *   1. `--record` did not persist  -> RECORD_FAILED
 *   2. hard failures               -> FINDINGS
 *   3. a requested proof lane has no usable verdict -> PROOF_INCOMPLETE
 *   4. a requested proof lane needs an operator action -> PROOF_OPERATOR_ACTION
 *   5. `--strict` and warnings present -> FINDINGS
 *   6. otherwise                   -> OK
 *
 * RECORD_FAILED is first because a caller that inspects only the exit code has
 * to fail closed on "no evidence was persisted"; a proof record links its doctor
 * artifact by `artifact_sha256`, and importing one whose artifact was never
 * written stores a hash against nothing. The cost is that RECORD_FAILED HIDES
 * any findings underneath it — stated here rather than left for a caller to
 * discover, and the remedy is to read `overall`, which is on stdout either way.
 *
 * Rules 3 and 4 sit ABOVE the strict promotion on purpose: a specific proof
 * verdict is more actionable than "some warning exists", and both are non-zero,
 * so `--strict`'s contract holds either way.
 *
 * `warning` is not non-zero by default. Measured over the 78 recorded artifacts
 * in this repository: pass 50 / warning 26 / fail 2. A warning is the ordinary
 * state of a healthy, fully-cutover machine. The review's fair objection — that
 * the warning bucket also holds a requested-but-blocked proof — is answered by
 * rules 3 and 4 rather than by promoting the whole bucket: proof outcomes are
 * now classified from the proof sections themselves and never depend on
 * `--strict`, which existing automation would not pass.
 */
export function doctorExitCode(report, { strict = false } = {}) {
  if (report?.doctor_artifact?.requested === true && report.doctor_artifact.written !== true) {
    return EXIT.RECORD_FAILED;
  }
  if (report?.overall?.status === 'fail') return EXIT.FINDINGS;
  const verdicts = EXIT_PROOF_SECTIONS.map((name) => proofVerdict(report?.[name]));
  if (verdicts.includes('incomplete')) return EXIT.PROOF_INCOMPLETE;
  if (verdicts.includes('operator-action')) return EXIT.PROOF_OPERATOR_ACTION;
  if (strict && report?.overall?.status === 'warning') return EXIT.FINDINGS;
  return EXIT.OK;
}

function usage() {
  return `Usage: doctor.mjs [--repo-root <path>] [--format text|json] [--host auto|claude|codex] [--model <id>] [--effort <level>] [--permission-proof] [--execute-permission-proof] [--permission-proof-timeout-ms <n>] [--deep-peer-smoke] [--execute-deep-peer-smoke] [--deep-peer-smoke-timeout-ms <n>] [--workflow-continuation-proof] [--execute-workflow-continuation-proof] [--workflow-continuation-proof-timeout-ms <n>] [--artifact-inventory] [--artifact-retention-cap <n>] [--artifact-max-bytes <n>] [--record] [--run-id <doctor-run-id>] [--strict]
Exit codes: 0 ok; 1 unexpected (no report); 2 invalid usage (no report); 10 findings (overall=fail, or overall=warning under --strict); 20 a requested proof produced no usable verdict; 30 a requested proof needs operator action outside doctor; 40 --record could not persist the artifact. Codes 10 and above still write the complete report to stdout.
`;
}

export function parseArgs(argv) {
  const opts = {
    repoRoot: process.cwd(),
    format: 'text',
    host: 'auto',
    explicitModel: null,
    explicitEffort: null,
    deepPeerSmoke: false,
    executeDeepPeerSmoke: false,
    deepPeerSmokeTimeoutMs: DEFAULT_DEEP_PEER_SMOKE_TIMEOUT_MS,
    permissionProof: false,
    executePermissionProof: false,
    permissionProofTimeoutMs: DEFAULT_PERMISSION_PROOF_TIMEOUT_MS,
    workflowContinuationProof: false,
    executeWorkflowContinuationProof: false,
    workflowContinuationProofTimeoutMs: DEFAULT_WORKFLOW_CONTINUATION_PROOF_TIMEOUT_MS,
    artifactInventory: false,
    artifactRetentionCap: DEFAULT_ARTIFACT_RETENTION_CAP,
    artifactMaxBytes: DEFAULT_ARTIFACT_RETENTION_MAX_BYTES,
    recordArtifact: false,
    strict: false,
    runId: null,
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
    } else if (arg === '--model') {
      opts.explicitModel = requireValue(argv, ++i, arg);
    } else if (arg === '--effort') {
      opts.explicitEffort = requireValue(argv, ++i, arg);
    } else if (arg === '--deep-peer-smoke') {
      opts.deepPeerSmoke = true;
    } else if (arg === '--execute-deep-peer-smoke') {
      opts.executeDeepPeerSmoke = true;
    } else if (arg === '--deep-peer-smoke-timeout-ms') {
      opts.deepPeerSmokeTimeoutMs = parsePositiveIntArg(requireValue(argv, ++i, arg), arg);
    } else if (arg === '--permission-proof') {
      opts.permissionProof = true;
    } else if (arg === '--execute-permission-proof') {
      opts.executePermissionProof = true;
    } else if (arg === '--permission-proof-timeout-ms') {
      opts.permissionProofTimeoutMs = parsePositiveIntArg(requireValue(argv, ++i, arg), arg);
    } else if (arg === '--workflow-continuation-proof') {
      opts.workflowContinuationProof = true;
    } else if (arg === '--execute-workflow-continuation-proof') {
      opts.executeWorkflowContinuationProof = true;
    } else if (arg === '--workflow-continuation-proof-timeout-ms') {
      opts.workflowContinuationProofTimeoutMs = parsePositiveIntArg(requireValue(argv, ++i, arg), arg);
    } else if (arg === '--artifact-inventory') {
      opts.artifactInventory = true;
    } else if (arg === '--artifact-retention-cap') {
      opts.artifactRetentionCap = parsePositiveIntArg(requireValue(argv, ++i, arg), arg);
    } else if (arg === '--artifact-max-bytes') {
      opts.artifactMaxBytes = parsePositiveIntArg(requireValue(argv, ++i, arg), arg);
    } else if (arg === '--record') {
      opts.recordArtifact = true;
    } else if (arg === '--strict') {
      opts.strict = true;
    } else if (arg === '--run-id') {
      opts.runId = validateDoctorRunId(requireValue(argv, ++i, arg));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (opts.runId && !opts.recordArtifact) {
    throw new Error('--run-id requires --record');
  }
  if (opts.executeDeepPeerSmoke && !opts.deepPeerSmoke) {
    throw new Error('--execute-deep-peer-smoke requires --deep-peer-smoke');
  }
  if (opts.executePermissionProof && !opts.permissionProof) {
    throw new Error('--execute-permission-proof requires --permission-proof');
  }
  if (opts.executeWorkflowContinuationProof && !opts.workflowContinuationProof) {
    throw new Error('--execute-workflow-continuation-proof requires --workflow-continuation-proof');
  }
  return opts;
}

function requireValue(argv, index, flag) {
  const value = argv[index];
  if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
  return value;
}

function parsePositiveIntArg(value, flag) {
  if (!/^[1-9][0-9]*$/.test(String(value ?? ''))) {
    throw new Error(`${flag} must be a positive integer`);
  }
  return Number.parseInt(value, 10);
}

// Returns the exit code; nothing runs after help or a refusal.
async function main() {
  let opts;
  try {
    opts = parseArgs(expandArgsFile(process.argv.slice(2)));
  } catch (err) {
    process.stderr.write(`${err.message}\n${usage()}`);
    return EXIT.INVALID;
  }
  if (opts.help) {
    process.stdout.write(usage());
    return EXIT.OK;
  }
  try {
    await access(opts.repoRoot, fsConstants.R_OK);
  } catch (err) {
    process.stderr.write(`repo root is not readable: ${err.message}\n`);
    return EXIT.INVALID;
  }
  const report = await runDoctor(opts);
  if (opts.format === 'json') {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(formatText(report));
  }
  return report.exit_code ?? EXIT.OK;
}

// Ends through exitAfterFlush (R2), never a bare `process.exit(code)`: the
// report IS the product, and process.exit() truncates a stdout write that has
// not drained to a pipe, which would break the invariant that `--format json`
// stays parseable on every non-zero exit (a usage error echoing a long
// argument was cut at 64 KiB the same way). Nor `process.exitCode` alone: it
// keeps the report whole but waits on every live handle, and runCommand
// resolves after SIGTERM without waiting for `close`, so a probe child that
// ignores SIGTERM would hold the CLI open until it ended. The probes are
// read-only, so a child left running changes nothing on the machine; every
// `--record` write is awaited before runDoctor resolves.
if (isCliEntry(import.meta.url)) {
  main().then(
    (code) => exitAfterFlush(code),
    (err) => {
      process.stderr.write(`runtime:doctor failed: ${err.stack ?? err.message}\n`);
      exitAfterFlush(EXIT.UNEXPECTED);
    },
  );
}
