#!/usr/bin/env node
// scripts/peer-runner.mjs
//
// ADR-0023 PR-B: caller-side peer-runner supervisor primitive for a persona
// plugin, one copy for every persona that enrolls it (generated from
// persona-pipeline/, ADR-0066; it carries the legacy_homes OFF path, so the
// manifest never enrolls it into a persona with legacy homes). The persona's
// name — the peer-run home and the handle's `plugin` — is read from its
// persona.json when the code runs. This script owns operational lifecycle state around
// companion dispatch (ledger, status, cancel, sweep, retention) while
// leaving companions/contract.md v0.1.1 unchanged.
//
// PR-B intentionally does not replace verb command runbooks yet. Existing
// commands may continue to call dispatch-peer.mjs until PR-C migrates
// selected dispatch paths to this managed runner.

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import {
  access,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { constants as fsConstants, realpathSync } from 'node:fs';
import { constants as osConstants, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import { resolveCompanion, validateEnvelopeShape } from './dispatch-peer.mjs';
import {
  ENSEMBLE_RESULTS_RETENTION_CAP,
  assertWorkflowWritable,
  autopilotNamed,
  commitEnsemble,
  currentGitBranch,
  LANE_WRITER_REFUSED,
  listWorkflowFiles,
  parseWorkflowFile,
  readTextArgumentFile,
  recordPendingEnsemble,
  recordReviewAttempt,
  resolveWorkflowStorage,
  workflowStorage,
} from './state.mjs';
import { NO_RUN_REASONS, isReviewType, outcomeOf, treeOf } from './lib/review-attempts.mjs';
import { COUNTING_OUTCOMES } from './lib/continuation-records.mjs';
import { resolveContinuationLevel } from './lib/continuation-level.mjs';
import { bindingOfRun, captureIdentity, macroBranchOf, parseSubject } from './lib/change-identity.mjs';
import { absorbOutputErrors, exitAfterFlush, isCliEntry } from './lib/cli-entry.mjs';
import { withEvidenceBoundaryBytes } from './lib/evidence-boundary.mjs';
import { capabilityOn, personaName, personaOrRefuse, stateDirRel } from './lib/persona.mjs';
import {
  createRunCancellation,
  fingerprintComparison,
  fingerprintForPid,
  fingerprintsMatch,
  identityState,
  isGroupAlive,
  isProcessAlive,
  stopProcessGroup,
  supervisorUnchanged,
} from './lib/process-identity.mjs';
// How long a peer's group may outlive the companion's own exit before it is
// stopped (C96): the close barrier waits on pipes a child may hold.
const EXIT_LINGER_MS = 1000;
import {
  captureWorkingTree,
  createPeerSnapshot,
  recaptureSnapshotTree,
  supervisorFingerprint,
  groupTiedToTree,
  handlePeerProcess,
  handleSupervisor,
  peerSnapshotRecord,
  judgeRunEnded,
  lookupSnapshotOwner,
  reclaimPeerSnapshots,
  recordSnapshotCompanion,
  recordSnapshotLaunch,
  recordSnapshotScope,
  removeOwnedSnapshot,
  removePeerSnapshot,
  scrubGitSelectors,
  SNAPSHOT_OWNER_FILE,
  SNAPSHOT_TREE_DIR,
  treeOccupancy,
  writeSnapshotPrompt,
} from './lib/peer-snapshot.mjs';
import {
  absentAt,
  claimName,
  claimRunDirectory,
  creationRoot,
  isClaimName,
  ledgerIdentity,
  ledgersHolding,
  readSet,
  recoverClaims,
  releaseClaim,
  runDirectoryAt,
  runDirectoryEntries,
  runInCommandDirectory,
  sameDirectory,
  samePhysicalFile,
  StateRootError,
  sweepSelection,
} from './lib/state-root.mjs';
import { SCOPE_VERSION, handleBinds, scopeRecordState, scopeRecordsAgree, teardownOf } from './lib/scope.mjs';
import { createScopeEnder, readGoneHere } from './lib/scope-reader.mjs';
import { beginLaunch, planLaunch } from './lib/scope-run.mjs';


// ADR-0061 §Decision 4: record where the companion came from — which host
// cache, and whether a Codex-installed caller fell back to the Claude cache —
// in the ledger, so a diagnostic can report it rather than infer it.
function companionRecord(resolved) {
  return {
    path: resolved.path,
    source: resolved.source,
    host: resolved.host,
    caller_host: resolved.callerHost,
    cross_host_fallback: resolved.crossHostFallback,
    ...(resolved.reason ? { reason: resolved.reason } : {}),
  };
}

// Moved to lib/process-identity.mjs (C96: the peer snapshot judges its owner
// processes the same way); still exported here for the callers that import
// them from this script.
export { createRunCancellation, fingerprintForPid, fingerprintsMatch, isProcessAlive };

export const HANDLE_SCHEMA_VERSION = '1.0';
export const VALID_PEERS = new Set(['claude', 'codex']);
export const VALID_KINDS = new Set(['ensemble', 'peer-now', 'manual']);
export const VALID_OUTPUT_FORMATS = new Set(['text', 'json']);
// C119 — the run-id prefixes the persona runbooks dispatch under: each verb's
// ensemble type, the profile-selected ones (adversarial-scan, root-cause,
// cited-brief) and peer-now. `new-run-id` allocates only these.
export const RUN_ID_PREFIXES = new Set([
  'adversarial-scan',
  'brainstorm',
  'cited-brief',
  'frame',
  'investigate',
  'peer-now',
  'plan-verify',
  'reference-scan',
  'refine-verify',
  'research-scan',
  'review',
  'root-cause',
]);
export const VALID_STATUSES = new Set([
  'queued',
  'spawning',
  'running',
  'completed',
  'failed',
  'cancel_requested',
  'cancelled',
  'orphaned',
  'pruned',
]);
export const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled', 'orphaned', 'pruned']);

export const DEFAULT_CANCEL_GRACE_MS = 10000;
export const DEFAULT_STALE_GRACE_MS = 60000;
export const DEFAULT_RETENTION_TTL_DAYS = 14;
export const DEFAULT_RETENTION_CAP = 200;

const RUN_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
// Held in place of a run's handlers once the run is terminal.
function ignoreSignal() {}
const HANDLE_FILE = 'handle.json';
const STDOUT_FILE = 'stdout.log';
const STDERR_FILE = 'stderr.log';
const ENVELOPE_FILE = 'envelope.json';
const PROMPT_FILE = 'prompt.xml';

// The peer-run homes. With legacy_homes off, the canonical home only (no
// legacy dual-home, no ambiguity resolution, no migration surface). With it
// on (ADR-0025), the pre-migration `.claude/agentic-<persona>/peer-runs` home
// is read and written where the workflow storage still lives.
function peerRunsDirRels() {
  const rels = { canonical: `${stateDirRel()}/peer-runs` };
  if (capabilityOn('legacy_homes')) rels.legacy = `.claude/agentic-${personaName()}/peer-runs`;
  return rels;
}

export function peerRunsDir(repoRoot, { home = 'canonical' } = {}) {
  const rels = peerRunsDirRels();
  const rel = Object.hasOwn(rels, home) ? rels[home] : undefined;
  if (!rel) throw new Error(`unknown peer-run state home: ${home}`);
  return join(resolve(repoRoot), rel);
}

export function peerRunDir(repoRoot, runId, opts = {}) {
  assertSafeRunId(runId);
  return join(peerRunsDir(repoRoot, opts), runId);
}

export function peerRunPaths(repoRoot, runId, opts = {}) {
  const dir = peerRunDir(repoRoot, runId, opts);
  return {
    dir,
    handle: join(dir, HANDLE_FILE),
    stdout: join(dir, STDOUT_FILE),
    stderr: join(dir, STDERR_FILE),
    envelope: join(dir, ENVELOPE_FILE),
    prompt: join(dir, PROMPT_FILE),
  };
}

// ADR-0067 Decision 1(a), Decision 4 item 2 — the roots whose peer-run homes
// are read: the root holding the workflow, whose own home keeps its runs,
// first, then the read set of the checkout (`repoRoot`).
function peerRunReadRoots(repoRoot, workflowPath) {
  const roots = [];
  const own = workflowPath ? workflowStorage(workflowPath)?.stateRoot : null;
  for (const root of [...(own ? [own] : []), ...readSet(resolve(repoRoot))]) {
    if (!roots.some((r) => sameDirectory(r, root))) roots.push(root);
  }
  return roots;
}

// With legacy_homes off, each root collapses to its canonical home (no
// dual-home write block, read ambiguity, or sweep preference). A run of a
// workflow is written in that workflow's own home, wherever it lives; any
// other run where a new record is created (ADR-0067 Decision 1(a): the
// checkout until shared creation is on), in the home its workflow storage
// resolves (which refuses a dual-home write). A read finds the run id in any
// home of the read roots and refuses one found in two directories; the sweep
// prefers, per root, the home that holds ledgers and refuses when both do.
async function resolvePeerRunPathsForWrite(repoRoot, runId, workflowPath) {
  const own = workflowPath ? workflowStorage(workflowPath) : null;
  if (own) return peerRunPaths(own.stateRoot, runId, { home: capabilityOn('legacy_homes') ? own.home : 'canonical' });
  const root = creationRoot(resolve(repoRoot)).root;
  if (!capabilityOn('legacy_homes')) return peerRunPaths(root, runId, { home: 'canonical' });
  const storage = await resolveWorkflowStorage(root, { mode: 'write' });
  return peerRunPaths(root, runId, { home: storage.home });
}

// The ledgers of `runId` in every home of the read roots, each directory once:
// its run directories, and a prune's claim on it (`claim: true`), which is
// still that run id's ledger (ADR-0067 Decision 4, item 2).
async function findPeerRunPaths(repoRoot, runId, workflowPath) {
  const found = [];
  for (const root of peerRunReadRoots(repoRoot, workflowPath)) {
    for (const home of Object.keys(peerRunsDirRels())) {
      const paths = peerRunPaths(root, runId, { home });
      if (runDirectoryAt(paths.dir) && !found.some((f) => sameDirectory(f.dir, paths.dir))) {
        found.push(paths);
      }
      const claim = join(dirname(paths.dir), claimName(runId));
      if (runDirectoryAt(claim) && !found.some((f) => sameDirectory(f.dir, claim))) {
        found.push({ dir: claim, claim: true });
      }
    }
  }
  return found;
}

// C163 A1a — whether run `runId` has a ledger in a home settle reads (a run
// directory, or one a prune claimed). The `state.mjs ensemble-commit` CLI
// refuses to close such a run's review by hand: it reads no ledger, and its
// verdict-only close would hide the outcome the ledger shows. A run id the
// runner would refuse names no ledger.
export async function peerRunLedgerFound({ repoRoot = process.cwd(), runId, workflowPath } = {}) {
  if (typeof runId !== 'string' || !/^[A-Za-z0-9._:-]+$/.test(runId) || runId.includes('..')) return false;
  return (await findPeerRunPaths(repoRoot, runId, workflowPath)).length > 0;
}

// Whether the checkout `repoRoot` is the workflow `wf`'s own: its workflow
// homes hold it (state.mjs listWorkflowFiles), and it has the workflow's
// branch checked out, since linked worktrees share the default state root and
// each sees every workflow there (refine-verify of C1-F3). Only that
// checkout's continuation level counts a round for it, as the cap writer
// checks the same two. A read that fails holds nothing.
async function holdsWorkflow(repoRoot, wf) {
  if (typeof repoRoot !== 'string' || repoRoot === '') return false;
  const checkout = resolve(repoRoot);
  try {
    // Compared as real paths: a link's spelling of either names the same
    // file. A listed file is taken where it lies, never through a link of its
    // own, so a link in this checkout's home to another's workflow holds nothing.
    const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
    const target = real(wf);
    if (!(await listWorkflowFiles(checkout)).some((f) => join(real(dirname(resolve(f))), basename(f)) === target)) return false;
    const expected = parseWorkflowFile(await readFile(wf, 'utf8')).frontmatter.git_baseline?.branch;
    return { onBranch: () => typeof expected !== 'string' || expected === '' || currentGitBranch(checkout) === expected };
  } catch {
    return false;
  }
}

// C1-F1 — the ledger paths settle reads for run `runId` of a workflow (its
// handle, envelope and stdout), resolved as settle resolves them: every home
// of the read roots, the workflow's own first. `{ missing: true }` when no run
// directory holds it; throws where settle would refuse (a run id in two homes,
// one a prune claimed, a link or a file standing at its path). The critique's
// checks before settle read the run's outcome through it, so they judge the
// ledger settle will.
export async function settleLedgerPaths({ repoRoot = process.cwd(), runId, workflowPath } = {}) {
  assertSafeRunId(runId);
  return resolvePeerRunPathsForRead(repoRoot, runId, workflowPath);
}

async function resolvePeerRunPathsForRead(repoRoot, runId, workflowPath) {
  const found = await findPeerRunPaths(repoRoot, runId, workflowPath);
  if (found.length > 1) {
    throw new Error(
      `Ambiguous ${personaName()} peer-run storage: run_id=${runId} exists in both ` +
        `${found.map((f) => dirname(f.dir)).join(' and ')} (ADR-0067 Decision 4, item 2).`,
    );
  }
  // A claimed ledger is read by no one but the prune judging it: one an
  // interrupted prune left is put back by the next sweep.
  if (found[0]?.claim) {
    throw new Error(
      `Peer-run storage: run_id=${runId} is claimed by a prune at ${found[0].dir} (a prune judging it, or one ` +
        'interrupted, which the next sweep puts back) (ADR-0067 Decision 4, item 2).',
    );
  }
  if (found[0]) return found[0];
  // No run directory holds it: an explicit missing result, reported as no
  // ledger and never a path to read, since a link made at the fallback path
  // after this look would be followed; a link or a file standing there is
  // refused (ADR-0067 Decision 4, items 1 and 2: a link is no run directory).
  const fallback = peerRunPaths(peerRunReadRoots(repoRoot, workflowPath)[0], runId, { home: 'canonical' });
  if (!absentAt(fallback.dir)) {
    throw new Error(`Peer-run storage: ${fallback.dir} is not a run directory (a link or a file): run_id=${runId} names no ledger (ADR-0067 Decision 4, items 1 and 2).`);
  }
  return { ...fallback, missing: true };
}

// The ledger a status or a cancel reads: none for a run id no run directory
// holds.
function refuseMissingLedger(paths, runId) {
  if (!paths.missing) return;
  const error = new Error(`no peer-run ledger for run_id: ${runId}`);
  error.code = 'ENOENT';
  throw error;
}

// Every peer-run directory a sweep or an attempt scan reads: per read root,
// the one resolvePeerRunsDirForSweep picks, each once.
async function peerRunsDirsToScan(repoRoot, workflowPath) {
  const dirs = [];
  for (const stateRoot of peerRunReadRoots(repoRoot, workflowPath)) {
    const dir = await resolvePeerRunsDirForSweep(stateRoot);
    if (!dirs.some((d) => sameDirectory(d.dir, dir))) dirs.push({ stateRoot, dir, home: homeOfPeerRunsDir(stateRoot, dir) });
  }
  return dirs;
}

// The home a directory resolvePeerRunsDirForSweep returned stands for, so a
// run found there is read from that home, not the canonical default.
function homeOfPeerRunsDir(repoRoot, dir) {
  return capabilityOn('legacy_homes') && dir === peerRunsDir(repoRoot, { home: 'legacy' }) ? 'legacy' : 'canonical';
}

async function resolvePeerRunsDirForSweep(repoRoot) {
  const canonical = peerRunsDir(repoRoot, { home: 'canonical' });
  if (!capabilityOn('legacy_homes')) return canonical;
  const legacy = peerRunsDir(repoRoot, { home: 'legacy' });
  const canonicalHasRuns = await directoryHasEntries(canonical);
  const legacyHasRuns = await directoryHasEntries(legacy);
  if (canonicalHasRuns && legacyHasRuns) {
    const rels = peerRunsDirRels();
    throw new Error(
      `Ambiguous ${personaName()} peer-run storage: both ${rels.canonical} ` +
        `and ${rels.legacy} contain peer-run ledgers.`,
    );
  }
  if (legacyHasRuns) return legacy;
  if (canonicalHasRuns) return canonical;
  const storage = await resolveWorkflowStorage(resolve(repoRoot));
  return peerRunsDir(repoRoot, { home: storage.home });
}

export function isTerminalStatus(status) {
  return TERMINAL_STATUSES.has(status);
}

export function generateRunId(kind = 'manual', now = new Date()) {
  const prefix = VALID_KINDS.has(kind) ? kind : 'manual';
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const suffix = Math.random().toString(16).slice(2, 10);
  return `${prefix}-${stamp}-${suffix}`;
}

// C119/C26 — the id a runbook allocates before its dispatch and passes with
// --run-id: `<prefix>-<UTC yyyymmddThhmmssZ>-<6 lowercase hex>`, the suffix
// from crypto, so no shell arithmetic or hand-written date is involved.
export function allocateRunId(prefix, now = new Date()) {
  if (!RUN_ID_PREFIXES.has(prefix)) {
    throw new Error(`--prefix must be one of ${[...RUN_ID_PREFIXES].join(', ')} (got ${prefix})`);
  }
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `${prefix}-${stamp}-${randomBytes(3).toString('hex')}`;
}

export function validateHandleShape(handle) {
  if (handle === null || typeof handle !== 'object' || Array.isArray(handle)) {
    return { ok: false, reason: 'handle is not an object' };
  }
  const required = [
    'schema_version',
    'run_id',
    'plugin',
    'kind',
    'workflow_path',
    'phase',
    'ensemble_type',
    'host',
    'peer_host',
    'model',
    'effort',
    'cwd',
    'output_format',
    'status',
    'pid',
    'pgid',
    'process_fingerprint',
    'started_at',
    'updated_at',
    'completed_at',
    'last_output_at',
    'stdout_bytes',
    'stderr_bytes',
    'exit_code',
    'error_kind',
    'prompt_retained',
  ];
  for (const key of required) {
    if (!(key in handle)) {
      return { ok: false, reason: `missing required field: ${key}` };
    }
  }
  if (handle.schema_version !== HANDLE_SCHEMA_VERSION) {
    return { ok: false, reason: `unsupported schema_version: ${handle.schema_version}` };
  }
  if (handle.plugin !== personaName()) {
    return { ok: false, reason: `plugin must be ${personaName()}: ${handle.plugin}` };
  }
  if (!VALID_KINDS.has(handle.kind)) {
    return { ok: false, reason: `invalid kind: ${handle.kind}` };
  }
  if (!VALID_PEERS.has(handle.peer_host)) {
    return { ok: false, reason: `invalid peer_host: ${handle.peer_host}` };
  }
  if (!VALID_OUTPUT_FORMATS.has(handle.output_format)) {
    return { ok: false, reason: `invalid output_format: ${handle.output_format}` };
  }
  if (!VALID_STATUSES.has(handle.status)) {
    return { ok: false, reason: `invalid status: ${handle.status}` };
  }
  if (typeof handle.process_fingerprint !== 'object' || handle.process_fingerprint === null) {
    return { ok: false, reason: 'process_fingerprint must be object' };
  }
  if (!['macos_lstart_command', 'linux_proc_starttime', 'none'].includes(handle.process_fingerprint.kind)) {
    return { ok: false, reason: `invalid process_fingerprint.kind: ${handle.process_fingerprint.kind}` };
  }
  for (const key of ['stdout_bytes', 'stderr_bytes']) {
    if (!Number.isInteger(handle[key]) || handle[key] < 0) {
      return { ok: false, reason: `${key} must be a non-negative integer` };
    }
  }
  return { ok: true };
}

export async function readHandle(handlePath) {
  const handle = JSON.parse(await readFile(handlePath, 'utf8'));
  const shape = validateHandleShape(handle);
  if (!shape.ok) {
    throw new Error(`invalid handle ${handlePath}: ${shape.reason}`);
  }
  return handle;
}

// `guard`, when given, is asked synchronously right before the rename (a
// sweep's: is this still the only ledger of its run id?); a refusal removes
// the temporary file, leaves the handle as it is, and returns false.
export async function writeHandle(handlePath, handle, { guard = null } = {}) {
  const shape = validateHandleShape(handle);
  if (!shape.ok) {
    throw new Error(`refusing to write invalid handle: ${shape.reason}`);
  }
  await mkdir(dirname(handlePath), { recursive: true, mode: 0o700 });
  const tmp = join(
    dirname(handlePath),
    `.${basename(handlePath)}.${process.pid}.${Date.now()}.${atomicWriteCounter++}.tmp`,
  );
  await writeFile(tmp, `${JSON.stringify(handle, null, 2)}\n`, { mode: 0o600 });
  let allowed = false;
  try {
    allowed = guard === null || guard();
  } finally {
    if (!allowed) await rm(tmp, { force: true });
  }
  if (!allowed) return false;
  await rename(tmp, handlePath);
  return true;
}

let atomicWriteCounter = 0;

// Updates of one handle in this process run one at a time: a cancel a signal
// asks for (C96) must not be lost to an output note's read-modify-write.
// The hook a run registers for its own handle, if any, sees each update of it
// after the mutation and before the write, with the status the write
// replaces: what it decides is decided inside the serialized write, and what
// it arms is armed whether or not the ledger takes the write. It never awaits
// another update of the handle.
const handleQueues = new Map();
const handleHooks = new Map();

function updateHandle(handlePath, mutator, options = {}) {
  const prev = handleQueues.get(handlePath) ?? Promise.resolve();
  const run = prev.then(() => updateHandleNow(handlePath, mutator, options));
  const tail = run.then(() => {}, () => {});
  handleQueues.set(handlePath, tail);
  void tail.then(() => {
    if (handleQueues.get(handlePath) === tail) handleQueues.delete(handlePath);
  });
  return run;
}

// null when the write was refused: `expect`, asked of the handle re-read
// here, says it is not the ledger the caller read, or the guard refused.
// `touch: false` keeps `updated_at`: a scope's teardown, which a reader
// records, is no move of the run and must not restart its stale grace (C181).
async function updateHandleNow(handlePath, mutator, { guard = null, expect = null, touch = true } = {}) {
  const hook = handleHooks.get(handlePath);
  let handle;
  try {
    handle = await readHandle(handlePath);
  } catch (err) {
    // A ledger that cannot be read: the hook still sees what the update asked
    // for, so a spawned peer stays under its run's control.
    if (hook) {
      const asked = {};
      try {
        await mutator(asked);
        hook(asked, null);
      } catch {
        /* the read error is the one reported */
      }
    }
    throw err;
  }
  if (expect !== null && !expect(handle)) return null;
  const before = handle.status;
  const next = await mutator(handle) ?? handle;
  hook?.(next, before);
  if (touch) next.updated_at = new Date().toISOString();
  return await writeHandle(handlePath, next, { guard }) ? next : null;
}

async function touchPrivateFile(path) {
  const fh = await open(path, 'a', 0o600);
  await fh.close();
}

function assertSafeRunId(runId) {
  if (typeof runId !== 'string' || runId.length === 0) {
    throw new Error('run_id must be a non-empty string');
  }
  if (!/^[A-Za-z0-9._:-]+$/.test(runId) || runId.includes('..') || runId.includes('/')) {
    throw new Error(`unsafe run_id: ${runId}`);
  }
}

function parsePositiveInt(value, fallback) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function parseRetentionTtlDays(value, fallback) {
  const n = Number.parseFloat(String(value ?? ''));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function nowIso() {
  return new Date().toISOString();
}

// An identity's capture time, now, to the second (ADR-0069 Decision 1). It is
// recorded, and orders nothing: reviews are ordered by their ledger position.
function secondsIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function makeHandle({
  runId,
  kind,
  workflowPath,
  phase,
  ensembleType,
  host,
  peer,
  model,
  effort,
  cwd,
  outputFormat,
  promptRetained,
}) {
  const at = nowIso();
  return {
    schema_version: HANDLE_SCHEMA_VERSION,
    run_id: runId,
    plugin: personaName(),
    kind,
    workflow_path: workflowPath ?? null,
    phase: phase ?? null,
    ensemble_type: ensembleType ?? null,
    host: host ?? null,
    peer_host: peer,
    model: model ?? null,
    effort: effort ?? null,
    cwd: resolve(cwd ?? process.cwd()),
    output_format: outputFormat,
    status: 'queued',
    pid: null,
    pgid: null,
    process_fingerprint: { kind: 'none' },
    started_at: at,
    updated_at: at,
    completed_at: null,
    last_output_at: null,
    stdout_bytes: 0,
    stderr_bytes: 0,
    exit_code: null,
    error_kind: null,
    prompt_retained: Boolean(promptRetained),
  };
}

function validateRunArgs(args) {
  if (!VALID_PEERS.has(args.peer)) {
    throw new Error(`--peer must be claude or codex (got ${args.peer})`);
  }
  if (!VALID_KINDS.has(args.kind)) {
    throw new Error(`--kind must be ensemble, peer-now, or manual (got ${args.kind})`);
  }
  if (!VALID_OUTPUT_FORMATS.has(args.outputFormat)) {
    throw new Error(`--output-format must be text or json (got ${args.outputFormat})`);
  }
  if (args.promptFile && args.promptText !== undefined) {
    throw new Error('Provide either --prompt-file or --prompt-text, not both.');
  }
  if (!args.promptFile && args.promptText === undefined) {
    throw new Error('Provide --prompt-file or --prompt-text.');
  }
  if (args.kind === 'ensemble') {
    for (const key of ['runId', 'workflowPath', 'phase', 'ensembleType']) {
      if (typeof args[key] !== 'string' || args[key].length === 0) {
        throw new Error(`--${camelToFlag(key)} is required for --kind ensemble`);
      }
    }
  }
  if (args.runId !== undefined) assertSafeRunId(args.runId);
}

function camelToFlag(key) {
  return key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

// C163 D2a — the prompt a peer reads opens with the evidence boundary
// (lib/evidence-boundary.mjs): every run's prompt passes here, so one that does
// not open with it, a peer-now's caller text among them, gets it prepended; one
// that does keeps its bytes. The peer always reads a private copy of the bytes
// checked here, never the caller's file, which a later write could change, and
// which is never changed itself. A prompt file that cannot be read (missing, a
// directory, no permission) is returned as `unreadable`, for the run to end
// classified before any companion is launched.
async function materializePrompt({ paths, promptText, promptFile, retainPrompt }) {
  let given;
  try {
    given = promptFile ? await readFile(promptFile) : Buffer.from(String(promptText), 'utf8');
  } catch (err) {
    return { unreadable: err };
  }
  const bytes = withEvidenceBoundaryBytes(given);
  if (retainPrompt) {
    await writeFile(paths.prompt, bytes, { mode: 0o600 });
    return { promptFile: paths.prompt, cleanup: null };
  }

  const dir = await mkdtemp(join(tmpdir(), `${personaName()}-peer-runner-prompt-`));
  const file = join(dir, 'prompt.xml');
  await writeFile(file, bytes, { mode: 0o600 });
  return { promptFile: file, cleanup: dir };
}

// `env` is the run's (runPeer's `env`): the step's, whose attempt the pending
// entry is held to (ADR-0068 Decision 5), never this process's own. A held
// lane's refusal (ADR-0068 Decision 2, item 7) is returned, so the run stops
// before its companion is spawned; any other failure is reported and the run
// goes on, as before.
async function recordPendingIfEnsemble(handle, env) {
  if (handle.kind !== 'ensemble') return null;
  try {
    await recordPendingEnsemble({
      workflowPath: handle.workflow_path,
      phase: handle.phase,
      ensemble_type: handle.ensemble_type,
      run_id: handle.run_id,
      started_at: handle.started_at,
      host: handle.host ?? undefined,
      env,
    });
  } catch (err) {
    if (err?.code === LANE_WRITER_REFUSED) return err;
    process.stderr.write(
      `peer-runner: pending registration failed (continuing): ${err.message}\n`,
    );
  }
  return null;
}

async function verifiedProcessForHandle(handle) {
  if (!Number.isInteger(handle.pid) || handle.pid <= 0) {
    return { ok: false, reason: 'no_pid' };
  }
  if (!(await isProcessAlive(handle.pid))) {
    return { ok: false, reason: 'not_running' };
  }
  // Read in the pid namespace the handle's supervisor's clock names (C142,
  // eighteenth review's Y-F1). A documented limit (ADR-0023): a supervisor the
  // runner never writes (handleSupervisor's `malformed`, a hand-made handle)
  // gives no clock, and the process is read in the reader's namespace.
  const current = await fingerprintForPid(handle.pid, { clock: handleSupervisor(handle)?.fingerprint?.clock ?? null });
  if (!fingerprintsMatch(handle.process_fingerprint, current)) {
    return { ok: false, reason: 'unsupported_unverifiable', current_fingerprint: current };
  }
  return { ok: true };
}

async function originalProcessAliveForHandle(handle) {
  if (!Number.isInteger(handle.pid) || handle.pid <= 0) return false;
  if (!(await isProcessAlive(handle.pid))) return false;
  if (handle.process_fingerprint?.kind === 'none') return true;

  const current = await fingerprintForPid(handle.pid);
  if (current.kind === 'none') return false;
  // A macOS record with no reading under PS_START_ENV (an earlier writer's,
  // C141) cannot be told from this process: it is taken for the original,
  // never for another, so the run is not orphaned under it.
  return fingerprintComparison(handle.process_fingerprint, current) !== 'differ';
}

// `groupOnly`: the group alone, never the pid, which may have been reused once
// the process exited (a timer that fires after the run). The group is
// signalled only as the one the pid leads, as the runner records it: another
// id, init's group 1 above all (`kill(-1)` reaches every process the user
// may signal), is no group of the run's.
async function sendSignal(handle, signal, { groupOnly = false } = {}) {
  const targets = [];
  if (Number.isInteger(handle.pgid) && handle.pgid > 1 && handle.pgid === handle.pid) targets.push(-handle.pgid);
  if (!groupOnly && Number.isInteger(handle.pid) && handle.pid > 0) targets.push(handle.pid);

  let delivered = false;
  let lastError = null;
  for (const target of targets) {
    try {
      process.kill(target, signal);
      delivered = true;
    } catch (err) {
      if (err?.code !== 'ESRCH') lastError = err;
    }
  }
  if (delivered || !lastError) return { ok: true, already_exited: !delivered };
  return { ok: false, reason: lastError?.code ?? lastError.message };
}

async function waitUntilExited(pid, graceMs) {
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!(await isProcessAlive(pid))) return true;
    await new Promise((resolveP) => setTimeout(resolveP, 25));
  }
  return !(await isProcessAlive(pid));
}

async function writeEnvelopeIfValid({ paths, stdout, outputFormat }) {
  if (outputFormat !== 'json') return { envelope: null, status: null, errorKind: null };
  let envelope;
  try {
    envelope = JSON.parse(stdout);
  } catch (err) {
    return { envelope: null, status: 'failed', errorKind: 'envelope_parse_error', error: err };
  }

  const shape = validateEnvelopeShape(envelope);
  await writeFile(paths.envelope, `${JSON.stringify(envelope, null, 2)}\n`, { mode: 0o600 });
  if (!shape.ok) {
    return { envelope, status: 'failed', errorKind: 'envelope_shape_invalid', error: new Error(shape.reason) };
  }
  return {
    envelope,
    status: envelope.status === 'success' ? 'completed' : 'failed',
    errorKind: envelope.error?.kind ?? null,
  };
}

// ADR-0067 Decision 1(a) — a run acts in the checkout `repoRoot` names, as
// the CLI's does, whatever this process's working directory: the write guard
// before the run and the registration under the lock judge that checkout.
export async function runPeer(args) {
  return runInCommandDirectory(args?.repoRoot ?? process.cwd(), async () => withSnapshotRecord(await runPeerInCheckout(args)));
}

// The result carries the handle's `snapshot` record as the run left it (C96):
// read after the run's cleanup, so it says whether the snapshot was removed.
async function withSnapshotRecord(result) {
  try {
    result.snapshot = (await readHandle(result.handle_path)).snapshot ?? null;
  } catch {
    result.snapshot = null;
  }
  return result;
}

async function runPeerInCheckout(args) {
  const options = {
    repoRoot: process.cwd(),
    kind: 'manual',
    outputFormat: 'json',
    cwd: process.cwd(),
    env: process.env,
    retainPrompt: false,
    ...args,
  };
  validateRunArgs(options);

  const runId = options.runId ?? generateRunId(options.kind);
  assertSafeRunId(runId);
  // ADR-0067 Decision 4, item 2 — an ensemble run records its attempt on the
  // workflow: when the write guard refuses that workflow (a second copy, a
  // second active workflow on its branch), the run is refused before its
  // ledger is written or the companion called. A registration that fails
  // later, under the lock, keeps the runner's continuation.
  if (options.kind === 'ensemble' && options.workflowPath) await assertWorkflowWritable(options.workflowPath);
  const paths = await resolvePeerRunPathsForWrite(options.repoRoot, runId, options.workflowPath);

  // A run id names one ledger across every root its readers search.
  if (await exists(paths.dir) || (await findPeerRunPaths(options.repoRoot, runId, options.workflowPath)).length > 0) {
    throw new Error(`peer-run ledger already exists for run_id: ${runId}`);
  }
  await mkdir(paths.dir, { recursive: true, mode: 0o700 });
  await touchPrivateFile(paths.stdout);
  await touchPrivateFile(paths.stderr);

  const handle = makeHandle({
    runId,
    kind: options.kind,
    workflowPath: options.workflowPath ? resolve(options.workflowPath) : null,
    phase: options.phase ?? null,
    ensembleType: options.ensembleType ?? null,
    host: options.host ?? null,
    peer: options.peer,
    model: options.model,
    effort: options.effort,
    cwd: options.cwd,
    outputFormat: options.outputFormat,
    promptRetained: options.retainPrompt,
  });
  await writeHandle(paths.handle, handle);

  let promptCleanup = null;
  // C96 — the peer's snapshot of the checkout (a claude peer's too, C163
  // D2b), the peer's process once it runs, and the cancellation a signal to
  // the CLI requests.
  let snapshot = null;
  let peerProcess = null;
  let ownerWrite = null;
  // C181 — the companion's launch (lib/scope-run.mjs), set by the spawn
  // section: its end is awaited before anything is removed.
  let launch = null;
  let killTimer = null;
  let exitWatch = null;
  let retireCancel = null;
  const cancellation = options.cancellation ?? null;
  const graceMs = Number.isInteger(options.cancelGraceMs) ? options.cancelGraceMs : DEFAULT_CANCEL_GRACE_MS;
  try {
    const prompt = await materializePrompt({
      paths,
      promptText: options.promptText,
      promptFile: options.promptFile,
      retainPrompt: options.retainPrompt,
    });
    if (prompt.unreadable) {
      // The prompt file cannot be read: the run fails as a misuse (exit 2,
      // error_kind prompt_unreadable), with no companion launched.
      process.stderr.write(`peer-runner: the prompt file cannot be read: ${prompt.unreadable.message}\n`);
      const failed = await updateHandle(paths.handle, (h) => {
        h.status = 'failed';
        h.completed_at = nowIso();
        h.exit_code = 2;
        h.error_kind = 'prompt_unreadable';
      });
      // C163 A1a — this run fails before its pending row would register its
      // review attempt: the attempt is recorded failed here, so it leaves a
      // trace even if no finalize settles it. Best effort: the run's own
      // failure is the result either way.
      if (failed.kind === 'ensemble' && typeof failed.workflow_path === 'string' && isReviewType(failed.ensemble_type)) {
        try {
          await recordReviewAttempt({
            workflowPath: failed.workflow_path,
            attempt: {
              id: failed.run_id, phase: failed.phase, type: failed.ensemble_type, state: 'closed', run_id: failed.run_id,
              outcome: 'failed', reason: 'prompt_unreadable', status: 'failed', error_kind: 'prompt_unreadable',
              tree: null, tree_reason: 'no-launch',
            },
            host: failed.host,
            env: options.env,
          });
        } catch (err) {
          process.stderr.write(`peer-runner: the review attempt of ${failed.run_id} was not recorded: ${err.message}\n`);
        }
      }
      return runResult(paths, failed, { ok: false, companionPath: null });
    }
    promptCleanup = prompt.cleanup;

    const refused = await recordPendingIfEnsemble(await readHandle(paths.handle), options.env);
    if (refused !== null) {
      process.stderr.write(`peer-runner: ${refused.message}\n`);
      const failed = await updateHandle(paths.handle, (h) => {
        h.status = 'failed';
        h.completed_at = nowIso();
        h.exit_code = 3;
        h.error_kind = 'held_lane';
      });
      return runResult(paths, failed, { ok: false, companionPath: null });
    }

    const companion = await resolveCompanion(options.peer, { env: options.env });
    const companionPath = companion.path;
    if (!companionPath) {
      const failed = await updateHandle(paths.handle, (h) => {
        h.status = 'failed';
        h.completed_at = nowIso();
        h.exit_code = 3;
        h.error_kind = 'peer_cli_not_found';
        h.companion = companionRecord(companion);
      });
      return runResult(paths, failed, { ok: false, companionPath: null });
    }

    const isolation = await isolatePeer({ options, runId, paths, companion, cancellation });
    if (isolation.failed) return runResult(paths, isolation.failed, { ok: false, companionPath });
    snapshot = isolation.snapshot;
    // C163 A2b (ADR-0069 Decision 1) — what the review is of: its subject as
    // its dispatch recorded it, and, with a snapshot, the change the snapshot
    // holds. Recorded on the handle, where settle reads them.
    const reviewing = options.kind === 'ensemble' && isReviewType(options.ensembleType);
    const binding = reviewing ? await launchBinding({ options, snapshot }) : null;
    // No peer inherits a git selector, snapshot or not, a claude peer no more
    // than a codex one (C163 D2b): one naming the live repository would send
    // its git commands there.
    options.env = scrubGitSelectors(options.env);
    let companionPromptFile = prompt.promptFile;
    if (snapshot) {
      // The companion reads a private copy of the prompt, its live-checkout
      // paths rewritten to the snapshot; the caller's file is left as it is.
      const copy = await writeSnapshotPrompt(snapshot, await readFile(prompt.promptFile, 'utf8'), [options.cwd, options.repoRoot]);
      companionPromptFile = copy.path;
      await updateHandle(paths.handle, (h) => {
        h.snapshot = peerSnapshotRecord(snapshot, { prompt_paths_rewritten: copy.count, ...(binding?.snapshot ?? {}) });
        if (binding?.subject) h.subject = binding.subject;
      });
    }
    if (cancellation?.signal) {
      const cancelled = await updateHandle(paths.handle, (h) => {
        h.status = 'cancelled';
        h.completed_at = nowIso();
        h.error_kind = 'cancelled';
        h.companion = companionRecord(companion);
      });
      return runResult(paths, cancelled, { ok: false, companionPath });
    }
    // Shown each update of the handle before it is written (handleHooks).
    // A cancellation this run was asked for, or one the handle recorded before
    // the update — requested, or already carried out by a `cancel` that ended
    // as the peer exited on its own — makes a terminal record cancelled:
    // decided here, in the serialized write, so the status the terminal write
    // computed from its earlier read does not overwrite it. (That read sits in
    // the spawn section the four peer-runner copies keep byte-identical, so the
    // decision is made here instead.) And on the update that records the
    // running peer, the peer's process goes into the snapshot's owner record
    // and a cancellation signals its group, whether or not that write reaches
    // the ledger.
    handleHooks.set(paths.handle, (h, before) => {
      options.hooks?.beforeHandleWrite?.(h, before);
      if (isTerminalStatus(h.status) && h.status !== 'cancelled' && (cancellation?.signal || before === 'cancel_requested' || before === 'cancelled')) {
        h.status = 'cancelled';
        h.error_kind = 'cancelled';
      }
      if (peerProcess !== null || h.status !== 'running' || !Number.isInteger(h.pid)) return;
      peerProcess = { pid: h.pid, pgid: h.pgid, fingerprint: h.process_fingerprint };
      if (snapshot) ownerWrite = recordSnapshotCompanion(snapshot, peerProcess).catch(() => {});
      // A child the companion leaves behind with its stdout or stderr keeps
      // the pipes, and so the close barrier, open: once the companion itself
      // has exited, what is left of its group gets a moment, then is stopped.
      // A scoped run's end stops its group at the exit itself (C181), and no
      // later signal goes to a group id the kernel may have handed on.
      if (Number.isInteger(peerProcess.pgid) && launch?.scoped !== true) {
        let goneSince = null;
        exitWatch = setInterval(() => {
          void isProcessAlive(peerProcess.pid).then((alive) => {
            if (alive || exitWatch === null) return;
            goneSince ??= Date.now();
            if (Date.now() - goneSince < EXIT_LINGER_MS) return;
            clearInterval(exitWatch);
            void stopProcessGroup(peerProcess.pgid, graceMs);
          });
        }, 100);
        exitWatch.unref?.();
      }
      retireCancel = cancellation?.onRequest(() => {
        void cancelOwnPeer(paths, peerProcess);
        killTimer ??= setTimeout(() => {
          void sendSignal({ pid: peerProcess.pid, pgid: peerProcess.pgid }, 'SIGKILL', { groupOnly: true });
        }, graceMs);
        killTimer.unref?.();
      });
    });

    await updateHandle(paths.handle, (h) => {
      h.status = 'spawning';
      h.companion = companionRecord(companion);
    });
    if (snapshot) await recordSnapshotLaunch(snapshot);

    const childArgs = ['task', '--prompt-file', companionPromptFile, '--output-format', options.outputFormat];
    if (options.model) childArgs.push('--model', options.model);
    if (options.effort) childArgs.push('--effort', options.effort);
    const peerCwd = snapshot?.peer_cwd ?? options.cwd;
    if (peerCwd) childArgs.push('--cwd', resolve(peerCwd));

    // C181 (ADR-0023, amendments of 2026-11-22 and 2026-11-24) — whether the
    // run makes a scope of its own, and the writers its launch and end use:
    // the scope to the owner record first, then the handle (a record the
    // handle carries alone binds nothing); the end capture, of a review's
    // snapshot only. The end's teardown goes to the owner record in the
    // finally below, after the companion's record there.
    const reviewingEnd = options.kind === 'ensemble' && isReviewType(options.ensembleType) && snapshot !== null;
    const launchPlan = await planLaunch({
      runId,
      hasSnapshot: snapshot !== null,
      env: options.env,
      ...(options.scopeSystem ? { system: options.scopeSystem } : {}),
      cancellation,
      graceMs,
      writeRecord: async (scope) => {
        if (snapshot) await recordSnapshotScope(snapshot, scope);
        await updateHandle(paths.handle, (h) => {
          h.scope = scope;
        });
      },
      capture: async ({ unproven = false } = {}) => {
        if (!reviewingEnd) return {};
        return unproven ? { end_tree_reason: 'scope-unproven' } : endCapture(snapshot, options.env);
      },
    });
    // A cancellation asked for while the plan was made launches nothing.
    if (cancellation?.signal) {
      const cancelled = await updateHandle(paths.handle, (h) => {
        h.status = 'cancelled';
        h.completed_at = nowIso();
        h.error_kind = 'cancelled';
      });
      return runResult(paths, cancelled, { ok: false, companionPath });
    }

    const detached = process.platform !== 'win32';

    const stdoutChunks = [];
    const stderrChunks = [];
    const stdoutStream = createWriteStream(paths.stdout, { flags: 'a', mode: 0o600 });
    const stderrStream = createWriteStream(paths.stderr, { flags: 'a', mode: 0o600 });
    // Error-aware stream completion: 'close' fires after 'finish' AND after
    // an error-triggered autoDestroy, so a ledger-write failure cannot
    // re-orphan the join below the way a lost end() callback would. The
    // first error is CAPTURED, not discarded — a run whose ledger log was
    // never persisted must finalize as failed, not report completed with
    // nonzero byte counters pointing at a missing file. The listener stays
    // attached so a repeated write-after-destroy error cannot crash the
    // process once the first one is recorded.
    let streamError = null;
    const streamDone = (stream) => {
      stream.on('error', (err) => {
        streamError ??= err;
      });
      return new Promise((resolveP) => {
        stream.once('close', resolveP);
      });
    };
    const stdoutStreamDone = streamDone(stdoutStream);
    const stderrStreamDone = streamDone(stderrStream);

    let stdoutBytes = 0;
    let stderrBytes = 0;
    let handleUpdateChain = Promise.resolve();

    const queueHandleUpdate = (mutator) => {
      handleUpdateChain = handleUpdateChain.then(() => updateHandle(paths.handle, mutator));
      // Keep the rejection for the post-close `await handleUpdateChain`
      // while preventing an unhandled-rejection crash in the gap between
      // this enqueue and that await.
      handleUpdateChain.catch(() => {});
      return handleUpdateChain;
    };

    const queueOutputNote = (streamName, chunk) => {
      const bytes = Buffer.byteLength(chunk);
      if (streamName === 'stdout') stdoutBytes += bytes;
      else stderrBytes += bytes;
      return queueHandleUpdate((h) => {
        h.stdout_bytes = stdoutBytes;
        h.stderr_bytes = stderrBytes;
        h.last_output_at = nowIso();
      });
    };

    // Every lifecycle observer of a child is registered by watch(), called in
    // the SAME synchronous block as the spawn() that made it (beginLaunch, or
    // a relaunch after a gate that never got the word). An await between
    // spawn() and these registrations opens a window in which a fast-exiting
    // companion emits 'spawn', 'exit', 'close' — and its only output chunks —
    // into zero listeners. Those events are not replayed: the close wait would
    // then never settle, the event loop would drain, and node:test's
    // keep-alive would hold the process forever (the 2026-07-11 CI 30-minute-
    // hang root cause).
    let childError = null;
    const watch = (run) => {
      const { child } = run;
      child.stdout.on('data', (chunk) => {
        stdoutChunks.push(Buffer.from(chunk));
        stdoutStream.write(chunk);
        void queueOutputNote('stdout', chunk);
      });
      child.stderr.on('data', (chunk) => {
        stderrChunks.push(Buffer.from(chunk));
        stderrStream.write(chunk);
        void queueOutputNote('stderr', chunk);
      });

      // 'error' is collected, not rejected: a failed spawn emits 'error' and
      // then 'close' (never 'spawn'), so the close barrier still settles and
      // the terminal finalize below runs on that path too. A gate's error
      // before its word is its launch's to judge (counts()), not the run's.
      child.once('error', (err) => {
        if (!run.counts()) return;
        childError = err;
        void queueHandleUpdate((h) => {
          h.status = 'failed';
          h.error_kind = err.code ?? 'spawn_error';
        });
      });

      // The running transition is driven by 'spawn' (success only, emitted
      // before any child output reaches 'data') and, for a gate, by its word
      // (`run.started`): a failed spawn never records `running` and never
      // serializes an undefined pid into the handle, and a gate that never got
      // the word records nothing.
      child.once('spawn', () => {
        void run.started.then((ran) => {
          if (!ran) return;
          void queueHandleUpdate(async (h) => {
            h.status = 'running';
            h.pid = child.pid;
            h.pgid = detached ? child.pid : null;
            // Kept past the run's end, which clears pid and pgid: the process
            // that ran as the peer, the evidence an owner record is checked
            // against before the run's snapshot is removed (C142).
            h.peer_process = { pid: child.pid, pgid: h.pgid };
            h.process_fingerprint = await fingerprintForPid(child.pid);
          });
        });
      });

      // Non-rejecting close barrier — the lifecycle join point for the
      // success, kill, and spawn-failure paths alike — and the exit, where a
      // scoped run's end starts (a held pipe delays the close, not the exit).
      const closed = new Promise((resolveP) => {
        child.once('close', (exitCode, exitSignal) => resolveP({ code: exitCode, signal: exitSignal }));
      });
      const exited = new Promise((resolveP) => {
        child.once('exit', (exitCode, exitSignal) => resolveP({ code: exitCode, signal: exitSignal }));
        void closed.then(resolveP);
      });
      return { child, closed, exited };
    };

    const launchFailed = async (err) => {
      // A synchronous spawn throw (invalid options) must still leave a
      // terminal ledger rather than a workflow stuck at `spawning`.
      stdoutStream.destroy();
      stderrStream.destroy();
      await updateHandle(paths.handle, (h) => {
        h.status = 'failed';
        h.completed_at = nowIso();
        h.exit_code = null;
        h.error_kind = err.code ?? 'spawn_error';
      });
    };
    let watched;
    try {
      launch = beginLaunch(launchPlan, 'node', [companionPath, ...childArgs], {
        env: options.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached,
      });
      watched = watch(launch);
    } catch (err) {
      await launchFailed(err);
      throw err;
    }
    // A gated launch's handshake, up to the word: on a failure before it the
    // gate has run nothing, and once it has closed the companion is launched
    // directly, or not at all where the attempt's record could not be marked
    // abandoned or a cancellation came (the end then says why).
    if (launch.handshake) {
      const answer = await launch.handshake();
      if (answer.relaunch) {
        await watched.closed;
        try {
          launch = answer.relaunch();
          watched = watch(launch);
        } catch (err) {
          await launchFailed(err);
          throw err;
        }
      }
    }

    // The run's one end: for a scoped run, from the companion's exit, its
    // group stopped, its scope killed and waited for, its pipes drained within
    // a bound; for any other, the close barrier.
    const ending = await launch.end(watched);
    const { code, signal } = ending;
    stdoutStream.end();
    stderrStream.end();
    await Promise.all([stdoutStreamDone, stderrStreamDone]);
    await handleUpdateChain;

    const stdout = Buffer.concat(stdoutChunks).toString('utf8');
    const envelopeResult = await writeEnvelopeIfValid({
      paths,
      stdout,
      outputFormat: options.outputFormat,
    });

    const latest = await readHandle(paths.handle);
    const cancelled = latest.status === 'cancel_requested' || latest.status === 'cancelled' || signal === 'SIGTERM' || signal === 'SIGKILL';
    const final = await updateHandle(paths.handle, (h) => {
      h.pid = null;
      h.pgid = null;
      h.process_fingerprint = { kind: 'none' };
      h.completed_at = nowIso();
      h.exit_code = Number.isInteger(code) ? code : null;
      if (cancelled || ending.failure === 'cancelled') {
        h.status = 'cancelled';
        h.error_kind = 'cancelled';
      } else if (ending.failure) {
        // Nothing was launched: the gate never got the word.
        h.status = 'failed';
        h.error_kind = ending.failure;
        h.exit_code = null;
      } else if (childError) {
        h.status = 'failed';
        h.error_kind = childError.code ?? 'spawn_error';
        // The child never ran: 'close' reports a negative errno in the exit
        // code slot on spawn failure, which is not a process exit code.
        h.exit_code = null;
      } else if (streamError) {
        // The companion may have succeeded, but its ledger log was not
        // persisted — reporting completed here would leave byte counters
        // pointing at a missing/truncated file.
        h.status = 'failed';
        h.error_kind = streamError.code ?? 'ledger_write_error';
      } else if (envelopeResult.status) {
        h.status = envelopeResult.status;
        h.error_kind = envelopeResult.errorKind;
        if (envelopeResult.errorKind && code === 0) h.exit_code = 3;
      } else if (code === 0) {
        h.status = 'completed';
        h.error_kind = null;
      } else {
        h.status = 'failed';
        h.error_kind = signal ? `signal_${signal}` : 'peer_run_error';
      }
      // A scoped run's teardown, its pipes held, and its end capture or the
      // reason it has none, in this one terminal write.
      ending.record(h);
    });

    return runResult(paths, final, {
      ok: final.status === 'completed',
      companionPath,
      envelope: envelopeResult.envelope,
    });
  } catch (err) {
    // Whatever threw (the prompt copy, the launch record, a ledger write),
    // the ledger ends terminal: a run left queued or spawning reads as live
    // to every reader, and its pending ensemble never settles.
    // C181 — a scoped run's end, when it ran, is recorded in this terminal
    // write too, its teardown and capture outcome included.
    const ended = launch?.ending ? await launch.ending.catch(() => null) : null;
    await updateHandle(paths.handle, (h) => {
      if (isTerminalStatus(h.status)) return h;
      h.status = 'failed';
      h.completed_at = nowIso();
      h.exit_code = null;
      h.error_kind = err?.code ?? 'runner_error';
      ended?.record?.(h);
    }).catch(() => {});
    throw err;
  } finally {
    // An ended run answers no later cancellation: its peer's pid and group
    // may by then be another process's.
    retireCancel?.();
    handleHooks.delete(paths.handle);
    if (killTimer) clearTimeout(killTimer);
    if (exitWatch) clearInterval(exitWatch);
    exitWatch = null;
    // Nothing of the peer's group outlives the run, whatever its peer: a
    // child left behind would run on unseen (and, in a checkout, in a
    // snapshot about to be removed).
    // C181 — a scoped run's one end is awaited before anything is removed
    // (the spawn section ran it; a run that threw after it holds its result).
    const scopeEnd = launch?.ending ? await launch.ending.catch(() => null) : null;
    const scoped = scopeEnd?.scoped === true;
    // A scoped run's end stopped its group at the exit: no second signal to a
    // group id the kernel may have handed on since.
    if (!scoped) await stopProcessGroup(peerProcess?.pgid, graceMs);
    if (snapshot) {
      // Every end — completed, failed, cancelled, thrown — removes the
      // snapshot. A cleanup failure is recorded and reported; it never
      // changes the run's status.
      await ownerWrite;
      // C181 — what the end read, to the owner record, once the companion's
      // record there is written (a snapshot kept keeps it for a later reader).
      if (scoped) {
        await recordSnapshotScope(snapshot, null, { teardown: scopeEnd.teardown }).catch((e) => {
          process.stderr.write(`peer-runner: the scope's teardown was not written to the owner record: ${e?.message ?? e}\n`);
        });
      }
      // C163 A2b (ADR-0069 Decision 1, item 4) — the launch tree is the tree
      // the peer saw only while the snapshot is unchanged: captured again now,
      // with its process group stopped and before it is removed. A scoped
      // run's end captured it, on gone only, and its terminal write recorded
      // the outcome (C181), so nothing is captured here.
      const ended = !scoped && options.kind === 'ensemble' && isReviewType(options.ensembleType) ? await endCapture(snapshot, options.env) : {};
      // C181 — a scoped run's snapshot is removed only on the reading of gone
      // its end made, of the scope it launched in (the gate takes that
      // reading, never a second one), and only once its terminal write, which
      // carries the teardown, is in the ledger.
      const removed = scoped && !(await scopedEndCommitted(paths, scopeEnd))
        ? { removed: false, error: null, kept: 'terminal-write-missing' }
        : await removePeerSnapshot(snapshot, { env: options.env, ...(scoped ? { readScope: (identity) => endReadingOf(scopeEnd, identity) } : {}) });
      if (removed.error) process.stderr.write(`peer-runner: snapshot cleanup failed: ${removed.error}\n`);
      if (removed.kept) process.stderr.write(`peer-runner: snapshot kept (${removed.kept}${removed.unit ? `; stop ${removed.unit} by hand to free it` : ''})\n`);
      await updateHandle(paths.handle, (h) => {
        // A run that threw before the record was written gets it here.
        h.snapshot = { ...(h.snapshot ?? peerSnapshotRecord(snapshot)), ...ended, removed_at: removed.removed ? nowIso() : null, cleanup_error: removed.error };
      }).catch(() => {});
    }
    if (promptCleanup) {
      await rm(promptCleanup, { recursive: true, force: true });
    }
  }
}

// C163 A2b — the subject a dispatch recorded, from its file. A file that cannot
// be read as one covers no path, and says so; it never stops the review.
async function readSubject(file) {
  if (typeof file !== 'string' || file === '') return null;
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    process.stderr.write(`peer-runner: the review's subject file cannot be read (${err.code ?? err.message}); the review covers no path\n`);
    return null;
  }
  const { subject, problem } = parseSubject(text);
  if (subject === null) process.stderr.write(`peer-runner: the review's subject file is not usable (${problem}); the review covers no path\n`);
  return subject;
}

// C163 A2b (ADR-0069 Decision 1) — a review's subject and, in a snapshot, its
// identity, for the handle. It never fails the run: a review with no identity
// is unbound, with the reason.
async function launchBinding({ options, snapshot }) {
  const subject = await readSubject(options.subjectFile);
  if (!snapshot) return { subject, snapshot: null };
  try {
    const macroBranch = options.workflowPath ? macroBranchOf(parseWorkflowFile(await readFile(options.workflowPath, 'utf8')).frontmatter) : null;
    const { identity, reason } = captureIdentity({
      repoRoot: snapshot.live_toplevel,
      head: snapshot.head,
      resultTree: snapshot.worktree_tree,
      source: 'snapshot',
      capturedAt: secondsIso(),
      argument: options.landingBranch ?? null,
      macroBranch,
      flagged: snapshot.flagged ?? [],
    });
    return { subject, snapshot: identity ? { identity } : { identity_reason: reason } };
  } catch (err) {
    process.stderr.write(`peer-runner: the review's identity was not captured: ${err.message}\n`);
    return { subject, snapshot: { identity_reason: 'identity-error' } };
  }
}

async function endCapturePending(handle) {
  const s = handle.snapshot;
  if (!s?.identity || typeof s.end_tree === 'string' || s.end_tree_reason) return false;
  const supervisor = handleSupervisor(handle);
  if (!supervisor || supervisor.malformed || !(await isProcessAlive(supervisor.pid))) return false;
  // The supervisor is unchanged, as an earlier runner judged it, but for a
  // macOS reading's locale and time zone (C141).
  try {
    return supervisorUnchanged(supervisor.fingerprint, await supervisorFingerprint(supervisor.pid));
  } catch {
    return false;
  }
}

// C181 — the end's reading for the scope the removal gate reads, only where
// it is the scope the run launched in; any other scope reads withheld.
function endReadingOf(end, identity) {
  const as = (id) => ({ scope: { version: SCOPE_VERSION, state: 'scoped', identity: id } });
  return scopeRecordsAgree(as(identity), as(end.identity)) ? end.reading : { state: 'withheld', check: 'owner-scope-changed' };
}

// C181 — whether a scoped run's terminal write, the one that carries its
// teardown, is in the ledger.
async function scopedEndCommitted(paths, end) {
  try {
    const h = await readHandle(paths.handle);
    return isTerminalStatus(h.status) && h.scope?.state === 'scoped' && h.scope.teardown?.at === end.teardown.at
      && h.scope.teardown.state === end.teardown.state;
  } catch {
    return false;
  }
}

// Whether a review's snapshot record carries no end capture outcome yet (no
// end tree and no reason for one).
function endOutcomeMissing(handle) {
  const s = handle?.snapshot;
  return Boolean(s?.identity) && typeof s.end_tree !== 'string' && !s.end_tree_reason;
}

async function endCapture(snapshot, env) {
  try {
    return { end_tree: await recaptureSnapshotTree(snapshot, { env }) };
  } catch {
    return { end_tree_reason: 'snapshot-recapture-failed' };
  }
}

// C96 — where a peer runs. Every peer, claude as well as codex (C163 D2b),
// runs in a snapshot of the checkout (lib/peer-snapshot.mjs), made after
// reclaiming the snapshots of this repository whose owners are gone; a
// directory that is no checkout runs as before, recorded. A snapshot that
// cannot be made fails the run (error_kind snapshot_failed) before any
// companion is spawned: running the peer in the live tree instead is the
// failure this prevents.
async function isolatePeer({ options, runId, paths, companion, cancellation }) {
  const record = async (fields) => updateHandle(paths.handle, (h) => {
    h.snapshot = peerSnapshotRecord(fields);
  });
  // C181 — the next dispatch's reclaim ends its own persona's scopes too.
  await reclaimWithScopes({ repoRoot: options.repoRoot, cwd: options.cwd, env: options.env }).catch(() => {});
  let snapshot;
  // A cancellation stops the capture, not only what follows it.
  const abort = new AbortController();
  const retireAbort = cancellation?.onRequest(() => abort.abort());
  try {
    snapshot = await createPeerSnapshot({ cwd: options.cwd, runId, persona: personaName(), env: options.env, signal: abort.signal });
    retireAbort?.();
  } catch (err) {
    retireAbort?.();
    const reason = err?.reason ?? 'snapshot-error';
    if (reason === 'cancelled' && cancellation?.signal) {
      const cancelled = await updateHandle(paths.handle, (h) => {
        h.status = 'cancelled';
        h.completed_at = nowIso();
        h.error_kind = 'cancelled';
        h.companion = companionRecord(companion);
        h.snapshot = peerSnapshotRecord({ isolation: 'failed', reason });
      });
      return { failed: cancelled };
    }
    process.stderr.write(`peer-runner: no snapshot for the peer (${reason}): ${err?.message ?? err}\n`);
    const failed = await updateHandle(paths.handle, (h) => {
      h.status = 'failed';
      h.completed_at = nowIso();
      h.exit_code = null;
      h.error_kind = 'snapshot_failed';
      h.companion = companionRecord(companion);
      h.snapshot = peerSnapshotRecord({ isolation: 'failed', reason });
    });
    return { failed };
  }
  if (snapshot.isolation !== 'snapshot') {
    await record(snapshot);
    return { snapshot: null };
  }
  // Recorded by the caller, which owns (and so removes) the snapshot first.
  return { snapshot };
}

// A cancellation of this process's own run (a signal to the CLI): recorded,
// then the peer's group is asked to stop; the close barrier and the finally
// do the rest. A run already ended keeps its status.
async function cancelOwnPeer(paths, proc) {
  // A handle the ledger shows ended is not signalled; one whose update failed
  // still is (its peer may be running).
  let ended = false;
  await updateHandle(paths.handle, (h) => {
    if (isTerminalStatus(h.status)) {
      ended = true;
      return h;
    }
    h.status = 'cancel_requested';
    h.error_kind = 'cancelled';
  }).catch(() => {});
  if (!ended) await sendSignal({ pid: proc.pid, pgid: proc.pgid }, 'SIGTERM');
}

async function runResult(paths, handle, extra = {}) {
  return {
    ok: extra.ok ?? handle.status === 'completed',
    run_id: handle.run_id,
    status: handle.status,
    exit_code: handle.exit_code,
    error_kind: handle.error_kind,
    handle_path: paths.handle,
    stdout_path: paths.stdout,
    stderr_path: paths.stderr,
    envelope_path: await exists(paths.envelope) ? paths.envelope : null,
    prompt_path: handle.prompt_retained && await exists(paths.prompt) ? paths.prompt : null,
    companion_path: extra.companionPath ?? null,
  };
}

export async function statusPeerRun({ repoRoot = process.cwd(), runId, json = true } = {}) {
  assertSafeRunId(runId);
  const paths = await resolvePeerRunPathsForRead(repoRoot, runId);
  refuseMissingLedger(paths, runId);
  const handle = await readHandle(paths.handle);
  const derived = await deriveStatusAnnotation(handle, paths);
  const live = Number.isInteger(handle.pid) ? await isProcessAlive(handle.pid) : false;
  const result = {
    run_id: runId,
    status: handle.status,
    derived_status: derived,
    live,
    handle,
    paths: {
      dir: paths.dir,
      handle: paths.handle,
      stdout: paths.stdout,
      stderr: paths.stderr,
      envelope: await exists(paths.envelope) ? paths.envelope : null,
      prompt: await exists(paths.prompt) ? paths.prompt : null,
    },
  };
  if (!json) {
    return `${runId}: ${derived ?? handle.status}${live ? ' (live)' : ''}`;
  }
  return result;
}

async function deriveStatusAnnotation(handle, paths) {
  if (!(await exists(paths.envelope)) || !handle.workflow_path) return null;
  try {
    const text = await readFile(handle.workflow_path, 'utf8');
    if (/pending_ensemble:/.test(text) && text.includes(`run_id: ${handle.run_id}`)) {
      return 'completed_uncommitted';
    }
  } catch {
    // Missing workflow is not a peer-runner failure.
  }
  return null;
}

export async function cancelPeerRun({
  repoRoot = process.cwd(),
  runId,
  graceMs = DEFAULT_CANCEL_GRACE_MS,
  // C181 — the ender of this call's scope step (a test passes its own).
  scopeEnder = createScopeEnder(),
} = {}) {
  assertSafeRunId(runId);
  const paths = await resolvePeerRunPathsForRead(repoRoot, runId);
  refuseMissingLedger(paths, runId);
  const handle = await readHandle(paths.handle);
  // C181 — the run's scope, ended where its runner is proven gone, before and
  // apart from the branches below: their snapshot removal then rests on the
  // reading of gone this step made. A live run's cancel writes no kill of its
  // own (its runner's end takes the sequence). The answer reports the
  // teardown apart; it never changes `ok`.
  const scope = await runScopeStep(paths, handle, { ender: scopeEnder });
  return withScopeTeardown(await cancelReadRun(paths, handle, runId, graceMs, enderReading(scopeEnder)), scope);
}

async function cancelReadRun(paths, handle, runId, graceMs, readScope) {
  if (isTerminalStatus(handle.status)) {
    // C142 — a runner killed inside its own end wrote the run terminal and
    // left its snapshot, and may have left a process of its peer's group: that
    // group is stopped when the runner is gone, and the snapshot removed once
    // the run is proven over. A group that cannot be stopped is no success.
    if (snapshotOwnerPath(handle) === null) return { ok: true, run_id: runId, status: handle.status, reason: 'already_terminal' };
    let run = await judgeHostKilledRun(handle, graceMs);
    if (refusalReason(run.judged) === 'group_alive') return { ok: false, run_id: runId, status: handle.status, reason: 'group_alive', why: run.judged.why };
    // A snapshot a reclaim removed leaves no owner record to name the group,
    // and its removal is no proof the group stopped (finishHostKilledRun's
    // rule): a terminal status an envelope's reconcile wrote keeps the
    // handle's group, which is stopped the same way, its leader proven first
    // (stopHandleGroup). The snapshot gone, its removal is recorded, so a
    // later cancel has nothing of it left to judge or stop. An owner record
    // that still exists but cannot be read is no such case: its supervisor
    // may live, so nothing is signalled, and the reclaim's age rule remains
    // its route.
    if (run.judged.why === 'owner-unreadable' && await snapshotGone(handle, run.ownerPath)) {
      // The supervisor the handle keeps must be gone too: one at work, or
      // one that cannot be told, still owns its end (finishHostKilledRun's
      // rule). Nothing is signalled, and the removal is not recorded.
      const supervisor = await handleSupervisorState(handle);
      if (supervisor !== 'gone' && supervisor !== 'unrecorded') {
        return { ok: true, run_id: runId, status: handle.status, reason: 'already_terminal', snapshot_cleanup: { removed: false, skipped: `supervisor-${supervisor}`, error: null } };
      }
      const left = await stopHandleGroup(handle, graceMs, 'owner-unreadable');
      if (left !== null) return { ok: false, run_id: runId, status: handle.status, ...left };
      // Nor is its removal recorded while a process runs in the removed tree.
      const occupancy = await handleTreeOccupancy(handle);
      if (occupancy !== 'none') {
        return { ok: true, run_id: runId, status: handle.status, reason: 'already_terminal', snapshot_cleanup: { removed: false, skipped: `tree-${occupancy}`, error: null } };
      }
      run = { ...run, judged: { verdict: 'ended', why: 'snapshot-gone', supervisor: null, companion: null }, gone: true };
    }
    return {
      ok: true,
      run_id: runId,
      status: handle.status,
      reason: 'already_terminal',
      ...(await snapshotCleanupField(paths, handle, run, handle, readScope)),
    };
  }
  if (handle.status !== 'running' && handle.status !== 'cancel_requested') {
    return {
      ok: false,
      run_id: runId,
      status: handle.status,
      reason: 'not_cancellable',
    };
  }

  const verified = await verifiedProcessForHandle(handle);
  if (!verified.ok) {
    if (verified.reason === 'not_running' && snapshotOwnerPath(handle) !== null) return finishHostKilledRun(paths, handle, graceMs, readScope);
    return {
      ok: false,
      run_id: runId,
      status: handle.status,
      reason: verified.reason,
      current_fingerprint: verified.current_fingerprint,
    };
  }

  // The process verified above, read as every judgment reads it: a handle
  // whose process fields the runner did not write is signalled nothing
  // (C142).
  const proc = handlePeerProcess(handle);
  if (proc?.malformed) return { ok: false, run_id: runId, status: handle.status, reason: 'unsupported_unverifiable', why: 'handle-malformed' };

  await updateHandle(paths.handle, (h) => {
    h.status = 'cancel_requested';
    h.error_kind = 'cancelled';
  });

  let latest = await readHandle(paths.handle);
  // The group of the process verified above: a later read may find it
  // cleared by the run's end while a child of it still runs.
  const peerGroup = proc?.pgid ?? null;
  const term = await sendSignal(latest, 'SIGTERM');
  if (!term.ok) {
    return { ok: false, run_id: runId, status: latest.status, reason: term.reason };
  }

  const exited = await waitUntilExited(latest.pid, graceMs);
  if (!exited) {
    latest = await readHandle(paths.handle);
    const stillVerified = await verifiedProcessForHandle(latest);
    if (stillVerified.ok) {
      await sendSignal(latest, 'SIGKILL');
      await waitUntilExited(latest.pid, 1000);
    } else if (stillVerified.reason !== 'not_running') {
      return {
        ok: false,
        run_id: runId,
        status: latest.status,
        reason: stillVerified.reason,
        current_fingerprint: stillVerified.current_fingerprint,
      };
    }
  }

  // C142 — stopped means the companion's whole group, not only its leader: a
  // child it left running would run on in the snapshot. The leader was
  // verified above, and its group keeps its id from reuse while any process
  // of it lives, so a group alive here is the run's unless it ended and
  // another process's took its id in the moment since the leader exited.
  await stopProcessGroup(peerGroup, graceMs);
  if (isGroupAlive(peerGroup)) {
    return { ok: false, run_id: runId, status: (await readHandle(paths.handle)).status, reason: 'group_alive' };
  }

  const final = await updateHandle(paths.handle, (h) => {
    h.status = 'cancelled';
    h.completed_at ??= nowIso();
    h.exit_code ??= null;
    h.error_kind = 'cancelled';
    h.pid = null;
    h.pgid = null;
    h.process_fingerprint = { kind: 'none' };
  });


  return {
    ok: true,
    run_id: runId,
    status: final.status,
    ...(await snapshotCleanupField(paths, final, null, handle, readScope)),
  };
}

// C142 — a run whose companion is gone while its handle still reads live: its
// runner may have been killed before its cleanup (measured: Claude Code ends a
// background task by SIGTERM to its process tree and SIGKILL about 1.5 s
// later, which can land while the runner is still stopping its peer). The run
// is finished here only when its snapshot's owner record proves it over
// (judgeRunEnded): a dead supervisor alone is no proof that nothing of its
// companion's group runs, and a supervisor that lives, or cannot be told,
// still owns the run and its cleanup. Over, the run's answer decides when it
// wrote one (the envelope, as reconcileOne reads it), else the cancellation
// this command was asked for; then its own snapshot is removed. Each refusal
// writes nothing and has a reason of its own, never `not_running`, which a
// caller reads as nothing left to cancel.
async function finishHostKilledRun(paths, handle, graceMs, readScope) {
  const refused = (reason, why) => ({ ok: false, run_id: handle.run_id, status: handle.status, reason, why });
  let run = await judgeHostKilledRun(handle, graceMs);
  // A snapshot a reclaim removed leaves no record to judge. A reclaim also
  // removes one on age alone (identity-unknown-expired), so its removal is no
  // proof the companion's group stopped: the handle names that group, whose
  // leader is gone (not_running) and whose id no new process takes while the
  // group lives, so what is left of it is stopped (stopHandleGroup), as the
  // runner's own end would have, and a group that cannot be stopped is
  // refused. With the directory gone and the handle unmoved past the stale
  // grace, the run is then finished cancelled. Its own runner never leaves
  // this state: it writes the handle terminal at its end, before its
  // `finally` removes the snapshot, and a cancelled record that lands before
  // that write is kept by it.
  if (run.judged.why === 'owner-unreadable' && await snapshotGoneAndStale(handle, run.ownerPath)) {
    // Nor is the record's absence proof its supervisor is gone (a reclaim
    // removes a record on age while its supervisor cannot be told): the
    // supervisor the handle keeps must be gone.
    const supervisor = await handleSupervisorState(handle);
    if (supervisor !== 'gone' && supervisor !== 'unrecorded') return refused(supervisor === 'match' ? 'supervisor_alive' : 'supervisor_unknown', `snapshot-gone-supervisor-${supervisor}`);
    const left = await stopHandleGroup(handle, graceMs, 'snapshot-gone');
    if (left !== null) return refused(left.reason, left.why);
    const occupancy = await handleTreeOccupancy(handle);
    if (occupancy !== 'none') return refused('supervisor_unknown', `snapshot-gone-tree-${occupancy}`);
    run = { ...run, judged: { verdict: 'ended', why: 'snapshot-gone', supervisor: null, companion: null }, gone: true };
  }
  if (run.judged.verdict !== 'ended') return refused(refusalReason(run.judged), run.judged.why);

  const sameLedger = (h) => h.run_id === handle.run_id && h.started_at === handle.started_at;
  let final = handle;
  if (await exists(paths.envelope)) final = await reconcileOne(paths, handle, { staleGraceMs: DEFAULT_STALE_GRACE_MS, now: new Date() });
  if (!isTerminalStatus(final.status)) {
    final = await updateHandle(paths.handle, (h) => {
      if (isTerminalStatus(h.status)) return h;
      h.status = 'cancelled';
      h.completed_at ??= nowIso();
      h.exit_code ??= null;
      h.error_kind = 'cancelled';
      h.pid = null;
      h.pgid = null;
      h.process_fingerprint = { kind: 'none' };
    }, { expect: sameLedger });
    // The ledger now holds another run under this id: nothing of it is this
    // cancel's to finish.
    if (final === null) return refused('replaced', 'another run holds the ledger');
  }
  return {
    ok: true,
    run_id: handle.run_id,
    status: final.status,
    reason: 'ended',
    ...(await snapshotCleanupField(paths, final, run, final, readScope)),
  };
}

// C142 — the run of a handle's snapshot, judged from its owner record
// (judgeRunEnded), with what is left of its companion's group stopped first
// when its supervisor is gone (the leader dead, a child running on), as the
// runner's own end would have, then judged again. `companion-alive` names a
// group whose leader is gone or still the companion (snapshotEnded judges one
// that cannot be told `companion-unknown`), so the group stopped is the run's.
async function judgeHostKilledRun(handle, graceMs) {
  const ownerPath = snapshotOwnerPath(handle);
  let run = await judgeRunEnded(ownerPath, { runId: handle.run_id, handle });
  if (run.judged.why === 'companion-alive' && supervisorGone(run.judged)) {
    await stopProcessGroup(run.owner?.companion?.pgid, graceMs);
    run = await judgeRunEnded(ownerPath, { runId: handle.run_id, handle });
  }
  return { ...run, ownerPath };
}

// Only a supervisor no process has is gone: one whose pid a process has under
// another fingerprint cannot be told from the runner itself (snapshotEnded's
// rule: an incomplete fingerprint, or one read under another locale).
const supervisorGone = (judged) => judged.supervisor === 'gone';

// The reason a run not proven over is refused with: its supervisor at work,
// its companion's group left running after its supervisor died, or neither
// told (a group alive under a supervisor that cannot be told included).
function refusalReason(judged) {
  if (judged.why === 'supervisor-alive') return 'supervisor_alive';
  if (judged.why === 'companion-alive') return supervisorGone(judged) ? 'group_alive' : 'supervisor_unknown';
  return 'supervisor_unknown';
}

// C142 — stop what is left of the group a run's handle names, its companion's,
// as the runner's own end would have, and say what remains: null when nothing
// of it runs, else a refusal { reason, why }. The group is the one the
// handle's process led, read once (handlePeerProcess): its `peer_process`,
// which outlives the writes that clear `pid` and `pgid`, else those. A handle
// whose process fields the runner did not write names no group that may be
// signalled, and is never read as one naming none. Once the group has ended
// the id may name another process's: it is signalled only while its leader,
// the handle's process, is still the one the handle recorded, or is gone
// while a process of the group runs in the run's tree (groupTiedToTree), read
// in the pid namespace the handle's supervisor's clock names (C142 U-F1). A
// pid another process now has, or one that cannot be told, may lead a group
// of its own under that id (companionState's rule), and so may a gone leader's
// id that no process of the run's tree holds.
async function stopHandleGroup(handle, graceMs, why) {
  const proc = handlePeerProcess(handle);
  if (proc?.malformed) return { reason: 'supervisor_unknown', why: `${why}-handle-malformed` };
  const pgid = proc?.pgid ?? null;
  if (!isGroupAlive(pgid)) return null;
  const fingerprint = proc.pid === handle.pid ? handle.process_fingerprint : { kind: 'none' };
  const leader = await identityState({ pid: proc.pid, fingerprint }, { clock: handleSupervisor(handle)?.fingerprint?.clock ?? null });
  if (leader !== 'gone' && leader !== 'match') return { reason: 'supervisor_unknown', why: `${why}-group-leader-${leader}` };
  if (leader === 'gone') {
    // The run's tree where createPeerSnapshot made it, beside its owner record.
    const ownerPath = snapshotOwnerPath(handle);
    const tie = await groupTiedToTree(pgid, ownerPath === null ? null : join(dirname(ownerPath), SNAPSHOT_TREE_DIR), { clock: handleSupervisor(handle)?.fingerprint?.clock });
    if (tie !== 'tied') return { reason: 'supervisor_unknown', why: `${why}-group-${tie}` };
  }
  await stopProcessGroup(pgid, graceMs);
  return isGroupAlive(pgid) ? { reason: 'group_alive', why: `${why}-group-alive` } : null;
}

// C142 — what is known now of the supervisor a run's handle keeps (its
// snapshot record's, copied from the owner record when the snapshot was
// made), read as every judgment reads it (handleSupervisor): identityState's
// answer, 'malformed' for one the runner did not write, or 'unrecorded' on a
// handle an earlier runner wrote, which keeps none (that run's route is the
// stale grace alone, as before; on Linux, where a listing for a run whose
// clock was not recorded proves nothing, a cancel of it once its snapshot is
// gone reads the tree `unknown` and refuses, so it ends by reconcile only).
async function handleSupervisorState(handle) {
  const supervisor = handleSupervisor(handle);
  if (supervisor === null) return 'unrecorded';
  if (supervisor.malformed) return 'malformed';
  return identityState(supervisor);
}

// C142 — whether a process still runs in the tree of a run whose snapshot a
// reclaim removed (treeOccupancy): one the companion started in a group of its
// own runs on in the removed directory, so the run is not over. The tree is
// where createPeerSnapshot made it, beside its owner record; the supervisor
// the handle keeps (none on an earlier runner's) bounds which processes may
// be the run's.
async function handleTreeOccupancy(handle) {
  const ownerPath = snapshotOwnerPath(handle);
  const supervisor = handleSupervisor(handle);
  return treeOccupancy(ownerPath === null ? null : join(dirname(ownerPath), SNAPSHOT_TREE_DIR), { supervisor: supervisor?.malformed ? null : supervisor });
}

async function snapshotGoneAndStale(handle, ownerPath) {
  const updated = Date.parse(handle.updated_at ?? handle.started_at);
  if (!Number.isFinite(updated) || Date.now() - updated <= DEFAULT_STALE_GRACE_MS) return false;
  return snapshotGone(handle, ownerPath);
}

// Whether a run's snapshot is gone: its directory and the tree its handle
// recorded both absent.
async function snapshotGone(handle, ownerPath) {
  try {
    // Only ENOENT or ENOTDIR is absence: a directory that cannot be judged is
    // no proof the snapshot is gone.
    const absent = async (path) => {
      try {
        await access(path, fsConstants.F_OK);
        return false;
      } catch (err) {
        if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return true;
        throw err;
      }
    };
    return await absent(dirname(ownerPath)) && await absent(handle.snapshot.root ?? dirname(ownerPath));
  } catch {
    return false;
  }
}

// The owner record of a run's snapshot still to be removed, or null: the run
// made none, or its removal is recorded.
function snapshotOwnerPath(handle) {
  const rec = handle?.snapshot;
  if (rec?.isolation !== 'snapshot' || typeof rec.owner_path !== 'string' || rec.owner_path === '' || rec.removed_at) return null;
  return rec.owner_path;
}

// C142 — a run's own snapshot, removed once the run is proven over and the
// removal recorded on its handle, as the runner's own end records it. The
// field this adds to an answer, `snapshot_cleanup`, is apart from the run's
// lifecycle: a removal skipped (`skipped`, why the run is not proven over) or
// failed (`error`) never changes the run's status or the answer's `ok`; a
// failure keeps the owner record, so the next reclaim retries it. Nothing is
// added for a run with no snapshot left to remove. `run`, when given, is the
// judgment just made (judgeHostKilledRun's). `recorded` is the handle as read
// before this command's own write cleared the companion's process from it (a
// cancel's, or a settle's reconcile), the evidence the judgment checks the
// owner record against (snapshotEnded's rule).
// `readScope`, when given, is the reading the removal gate makes: the scope
// ender of the invocation, so a scope its step read is not read again (C181).
async function snapshotCleanupField(paths, handle, run = null, recorded = handle, readScope = undefined) {
  const ownerPath = snapshotOwnerPath(handle);
  if (ownerPath === null) return {};
  try {
    const { judged, owner, gone = false } = run ?? await judgeRunEnded(ownerPath, { runId: handle.run_id, handle: recorded });
    if (judged.verdict !== 'ended') return { snapshot_cleanup: { removed: false, skipped: judged.why, error: null } };
    const removed = gone ? { removed: true, error: null } : await removeOwnedSnapshot(ownerPath, owner, { root: handle.snapshot.root ?? null, ...(readScope ? { readScope } : {}) });
    // A record that names anything but the run's own snapshot removes
    // nothing and writes nothing: the reclaim, which takes its worktree from
    // git's lock and never from the record, is its route.
    if (removed.refused) return { snapshot_cleanup: { removed: false, skipped: removed.refused, error: null } };
    // C181 — a snapshot the removal gate keeps (its run's scope not read
    // gone, or an owner record that may have carried one) is kept whole.
    if (removed.kept) return { snapshot_cleanup: { removed: false, skipped: removed.kept, error: null, ...(removed.unit ? { unit: removed.unit } : {}) } };
    await updateHandle(paths.handle, (h) => {
      h.snapshot = { ...(h.snapshot ?? handle.snapshot), removed_at: removed.removed ? nowIso() : null, cleanup_error: removed.error };
    }, { expect: (h) => h.run_id === handle.run_id && h.started_at === handle.started_at }).catch(() => {});
    return { snapshot_cleanup: { removed: removed.removed, skipped: null, error: removed.error, ...(gone ? { already_gone: true } : {}) } };
  } catch (err) {
    return { snapshot_cleanup: { removed: false, skipped: null, error: String(err?.message ?? err) } };
  }
}

// C181 — the scope step of a reader of a run whose runner may be gone
// (ADR-0023, amendment of 2026-11-24, who else ends it): `cancel`, `settle`
// and `sweep` each end the scope of a run they read, before and apart from
// their snapshot branches. The plan says what the step owes the run:
//   null                     the run made no scope (an earlier release's
//                            handle, none made, an abandoned launch): nothing,
//                            and no `scope_teardown`;
//   { report }               nothing is read or written, and the report says
//                            why (a scope this reader does not parse or know,
//                            a handle that binds nothing and keeps its records,
//                            a supervisor not proven gone, a run neither
//                            terminal nor stale);
//   { identity, kill }       a reading, after a kill when `kill`: a stored
//                            teardown of gone, or a handle that binds nothing
//                            because its owner record is proven absent (a
//                            reading needs no authority), is read only.
// The kill waits on a handle that binds (scope.mjs handleBinds), a supervisor
// proven gone (scope-reader.mjs supervisorGone) and a run that is terminal or
// has not moved for the stale grace. A run whose supervisor lives, or cannot
// be told, keeps its scope for its runner.
function scopeRecordStateOf(record) {
  try {
    return scopeRecordState(record);
  } catch {
    return { state: 'malformed' };
  }
}

// The owner record a handle's snapshot names, looked up whether or not its
// removal is recorded: a scope's binding asks whether the record exists. The
// scope's own word on a snapshot and the handle's snapshot record must agree,
// and the record must name an owner record where createPeerSnapshot makes one
// (`owner.json` beside the snapshot's `tree`): a lookup of any other path
// proves nothing, so the handle is read as one whose owner record cannot be
// read (`unreadable`, `snapshot-mismatch`), which keeps everything. null for
// a run with no snapshot.
async function scopeOwnerLookup(handle, identity) {
  const rec = handle?.snapshot;
  const hasRecord = rec !== null && typeof rec === 'object' && rec.isolation === 'snapshot';
  if (!identity.has_snapshot) return hasRecord ? { outcome: 'unreadable', code: 'snapshot-mismatch' } : null;
  const ownerPath = hasRecord ? rec.owner_path : null;
  if (typeof ownerPath !== 'string' || !ownerPath.startsWith('/') || basename(ownerPath) !== SNAPSHOT_OWNER_FILE
    || (rec.root !== null && rec.root !== undefined && rec.root !== join(dirname(ownerPath), SNAPSHOT_TREE_DIR))) {
    return { outcome: 'unreadable', code: 'snapshot-mismatch' };
  }
  return lookupSnapshotOwner(ownerPath);
}

// Whether a scoped handle binds (scope.mjs handleBinds), its snapshot record
// checked against the scope's word first: handleBinds binds an identity that
// says no snapshot without asking the owner record, so a mismatch is refused
// here, as an owner record that cannot be read.
async function scopeBinding(handle, identity) {
  const owner = await scopeOwnerLookup(handle, identity);
  if (owner?.code === 'snapshot-mismatch') return { binds: false, reason: 'owner-unreadable', keep: true };
  // An owner record of another persona, or of another run, is no record this
  // run's runner wrote: its scope is that persona's readers' to end.
  if (owner?.outcome === 'read' && (owner.record.persona !== personaName() || owner.record.run_id !== handle.run_id)) {
    return { binds: false, reason: 'owner-mismatch', keep: true };
  }
  return handleBinds(handle, owner);
}

// The reading a snapshot removal gate makes, through the invocation's ender:
// a scope its step already read is not read again.
function enderReading(ender) {
  return async (identity) => ender.read(identity);
}

// `reread`, when given, reads the run's handle again (null when it cannot, or
// when the caller's own guard refuses, a sweep's sole-ledger check): the kill
// rests on the handle as it is after the supervisor check, never on one read
// before it, so a runner that moved meanwhile keeps its scope.
async function planScopeStep(handle, { ender, now = new Date(), staleGraceMs = DEFAULT_STALE_GRACE_MS, reread = null } = {}) {
  const state = scopeRecordStateOf(handle);
  if (state.state === 'legacy-missing' || state.state === 'none' || state.state === 'abandoned') return null;
  if (state.state !== 'scoped') return { report: { state: 'withheld', check: `scope-${state.state}` } };
  const { identity } = state;
  const unit = identity.unit;
  if (state.teardown?.state === 'gone') return { identity, kill: false, unit };
  const bind = await scopeBinding(handle, identity);
  if (!bind.binds) {
    if (bind.reason === 'owner-absent') return { identity, kill: false, unit, read_only: 'owner-absent' };
    return { report: { state: 'withheld', check: bind.reason, unit } };
  }
  let supervisor;
  try {
    supervisor = ender.supervisorGone(identity.supervisor);
  } catch {
    supervisor = { gone: false, check: 'supervisor-check-failed' };
  }
  if (supervisor?.gone !== true) return { report: { state: 'withheld', check: `supervisor-${supervisor?.check ?? 'unknown'}`, unit } };
  let current = handle;
  if (reread !== null) {
    try {
      current = await reread();
    } catch {
      current = null;
    }
    if (current === null || current.run_id !== handle.run_id || current.started_at !== handle.started_at || !scopeRecordsAgree(current, handle)) {
      return { report: { state: 'withheld', check: 'handle-changed', unit } };
    }
    const again = await scopeBinding(current, identity);
    if (!again.binds) return { report: { state: 'withheld', check: again.reason, unit } };
  }
  if (!isTerminalStatus(current.status)) {
    const refMs = Date.parse(current.updated_at ?? current.started_at);
    if (!Number.isFinite(refMs) || now.getTime() - refMs <= staleGraceMs) return { report: { state: 'withheld', check: 'not-stale', unit } };
  }
  return { identity, kill: true, unit };
}

// The kill a plan owes, at most once in the invocation (the ender's).
function killScopeStep(plan, ender) {
  if (plan?.identity && plan.kill) {
    try {
      ender.kill(plan.identity);
    } catch {
      /* the reading below reports what is left */
    }
  }
}

// The reading a plan owes, recorded as the handle's teardown, and the report
// an answer carries (`scope_teardown`). The record keeps `updated_at`, is
// written only to the same run whose identity it read, and never replaces a
// stored gone (gone is final); a write that fails is no change of the answer.
async function readScopeStep(paths, handle, plan, ender, guard = null) {
  if (plan === null) return null;
  if (!plan.identity) return plan.report;
  let reading;
  try {
    reading = ender.read(plan.identity);
  } catch {
    reading = { state: 'withheld', check: 'reading-failed' };
  }
  const report = { state: reading.state, ...(reading.check ? { check: reading.check } : {}), unit: plan.unit, ...(plan.read_only ? { read_only: plan.read_only } : {}) };
  await updateHandle(paths.handle, (h) => {
    if (!scopeRecordsAgree(h, handle) || h.scope.teardown?.state === 'gone') return h;
    h.scope = { ...h.scope, teardown: teardownOf(reading) };
    return h;
  }, { expect: (h) => h.run_id === handle.run_id && h.started_at === handle.started_at, touch: false, guard }).catch(() => {});
  return report;
}

// The whole step, for a reader of one run (a cancel, a settle).
async function runScopeStep(paths, handle, { ender = createScopeEnder(), now, staleGraceMs } = {}) {
  try {
    const plan = await planScopeStep(handle, { ender, now, staleGraceMs, reread: () => readHandle(paths.handle) });
    killScopeStep(plan, ender);
    return await readScopeStep(paths, handle, plan, ender);
  } catch (err) {
    return { state: 'withheld', check: `scope-step-failed: ${String(err?.message ?? err)}` };
  }
}

// C181 — the reclaim's route to a snapshot's scope (ADR-0023, amendment of
// 2026-11-24, who else ends a scope): the reclaim ends, under the readers'
// conditions (planScopeStep: the handle binds, the supervisor is proven gone,
// the run is terminal or stale), the scope only of a snapshot of this persona,
// whose handle it reads by the run id and persona its owner record names, and
// only where that handle's snapshot record names this very owner record.
// Another persona's snapshot, a run id no ledger or two ledgers hold, or a
// handle of another snapshot gets no kill: the gate keeps that snapshot until
// its own readers end the scope. `kill` writes the kills (reclaimPeerSnapshots
// calls it for every scoped snapshot before any reading); `finish`, once the
// reclaim is done, records each reading as its handle's teardown and returns
// the reports, the readings the ender made at the gate included, never a
// second one.
function reclaimScopeSteps(repoRoot, ender, { now = new Date(), staleGraceMs = DEFAULT_STALE_GRACE_MS } = {}) {
  const planned = [];
  return {
    async kill({ ownerPath, owner }) {
      const target = await reclaimScopeTarget(repoRoot, ownerPath, owner);
      if (target === null) return;
      // Read again after the supervisor check, the whole route: the same one
      // ledger, a handle naming this owner record, and the owner record as it
      // was judged (its persona, run id and scope).
      const reread = async () => {
        const again = await reclaimScopeTarget(repoRoot, ownerPath, owner);
        return again !== null && sameDirectory(again.paths.dir, target.paths.dir) ? again.handle : null;
      };
      const plan = await planScopeStep(target.handle, { ender, now, staleGraceMs, reread });
      if (plan === null) return;
      killScopeStep(plan, ender);
      planned.push({ ...target, plan });
    },
    async finish() {
      const reports = [];
      for (const { paths, handle, plan } of planned) {
        const report = await readScopeStep(paths, handle, plan, ender);
        if (report !== null) reports.push({ run_id: handle.run_id, ...report });
      }
      return reports;
    },
  };
}

// The run of a scoped snapshot of this persona, found by its owner record's
// run id: { paths, handle }, or null when the record is another persona's, its
// scope names another run or a supervisor other than the record's own, the
// record at `ownerPath` now reads otherwise than `owner`, no ledger or more
// than one holds the run id (or a prune claimed it), its handle cannot be
// read, or the handle's snapshot is another owner record than `ownerPath`.
async function reclaimScopeTarget(repoRoot, ownerPath, owner) {
  if (owner === null || typeof owner !== 'object' || owner.persona !== personaName() || !validRunId(owner.run_id)) return null;
  const state = scopeRecordStateOf(owner);
  if (state.state !== 'scoped' || state.identity.owner.kind !== 'peer-run' || state.identity.owner.run_id !== owner.run_id) return null;
  if (!ownerSupervisorAgrees(owner.supervisor, state.identity.supervisor)) return null;
  const now = await lookupSnapshotOwner(ownerPath);
  if (now.outcome !== 'read' || JSON.stringify(now.record) !== JSON.stringify(owner)) return null;
  let found;
  try {
    found = await findPeerRunPaths(repoRoot, owner.run_id);
  } catch {
    return null;
  }
  if (found.length !== 1 || found[0].claim) return null;
  let handle;
  try {
    handle = await readHandle(found[0].handle);
  } catch {
    return null;
  }
  const rec = handle.snapshot;
  if (handle.run_id !== owner.run_id || rec === null || typeof rec !== 'object' || rec.isolation !== 'snapshot' || !sameOwnerRecord(rec.owner_path, ownerPath)) return null;
  return { paths: found[0], handle };
}

// Whether the owner record's supervisor is the one its scope names: the same
// pid, and, where the record keeps a Linux start, the same start in the same
// clock. A record whose supervisor's identity was never told (kind `none`)
// agrees by its pid, the scope's start then deciding; one of another kind
// does not agree.
function ownerSupervisorAgrees(recorded, scoped) {
  if (recorded === null || typeof recorded !== 'object' || recorded.pid !== scoped.pid) return false;
  const f = recorded.fingerprint;
  if (f === null || typeof f !== 'object') return false;
  if (f.kind === 'none') return true;
  return f.kind === 'linux_proc_starttime' && f.starttime === scoped.fingerprint.starttime && f.clock === scoped.clock;
}

// Whether two spellings name one owner record: both resolve, through every
// link, to the same file (a lexical match is no proof: a link followed by
// `..` names another file).
function sameOwnerRecord(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a === '' || b === '') return false;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

// The reclaim a runner runs, with its scope steps (reclaimScopeSteps): the
// reclaim's report, with `scope_teardowns` when it read any scope. `now` (a
// Date) is the scope steps' clock; `snapshotNow`, the reclaim's age rule's,
// the wall clock unless a test sets it.
export async function reclaimWithScopes({ repoRoot, cwd, env, ender = createScopeEnder(), now = new Date(), snapshotNow = new Date(), staleGraceMs } = {}) {
  const steps = reclaimScopeSteps(repoRoot, ender, { now, staleGraceMs });
  const report = await reclaimPeerSnapshots({ cwd, env, now: snapshotNow.getTime(), readScope: enderReading(ender), endScope: steps })
    .catch((error) => ({ reclaimed: [], kept: [], errors: [String(error?.message ?? error)] }));
  let teardowns = [];
  try {
    teardowns = await steps.finish();
  } catch (error) {
    report.errors.push(`scope teardown: ${String(error?.message ?? error)}`);
  }
  return teardowns.length > 0 ? { ...report, scope_teardowns: teardowns } : report;
}

function withScopeTeardown(answer, scope) {
  return scope === null || scope === undefined ? answer : { ...answer, scope_teardown: scope };
}

// C181 — whether retention keeps a terminal handle (ADR-0023, amendment of
// 2026-11-24, what is kept while a scope is not read gone): one whose scope
// is not read gone, by a stored teardown or a reading this process made, is
// counted with the non-terminal runs, whatever its status says; one of a
// version this reader does not know is too. One that binds nothing because
// its owner record is proven absent (its lookup found nothing) holds no
// authority and is pruned as before; one whose owner record cannot be read is
// kept. A run with no scope, or one this release does not parse, which grants
// nothing, is pruned as before. Returns the reason it is kept, or null.
async function retentionHold(handle) {
  const state = scopeRecordStateOf(handle);
  if (state.state === 'unknown-version') return 'scope-unknown-version';
  if (state.state === 'malformed') return 'scope-malformed';
  if (state.state !== 'scoped') return null;
  if (state.teardown?.state === 'gone' || readGoneHere(state.identity)) return null;
  const owner = await scopeOwnerLookup(handle, state.identity);
  if (state.identity.has_snapshot && owner?.outcome === 'absent') return null;
  return 'scope-not-gone';
}

// ADR-0067 Decision 1(a) — the sweep reads every root of the checkout's read
// set, each directory under its own retention plan. A run id held by two of
// those directories is left alone in both and listed in `ambiguous`
// (Decision 4, item 2). `root` is the checkout's own directory, `roots`
// every directory read, and the lists are all of theirs.
export async function sweepPeerRuns({ repoRoot = process.cwd(), applyRetention = false, scopeEnder = createScopeEnder(), now = new Date(), ...options } = {}) {
  // The checkout's own directory, found apart from the scans (when it is
  // linked to another root's, the scans hold that root's spelling only), and
  // before any of them changes a home: a prune must not move it.
  const own = await resolvePeerRunsDirForSweep(resolve(repoRoot));
  const scans = await peerRunsDirsToScan(repoRoot);
  // Asked again before each change: every home of every read root, an empty
  // one included, since a second ledger may appear in either.
  const dirs = peerRunReadRoots(repoRoot).flatMap((root) => Object.keys(peerRunsDirRels()).map((home) => peerRunsDir(root, { home })));
  // A claim an interrupted prune left is put back under its run id first, so
  // the selection below sees that ledger by its name (Decision 4, item 2).
  const claims = recoverClaims({
    scanDirs: scans.map((scan) => scan.dir),
    dirs,
    graceMs: options.staleGraceMs ?? DEFAULT_STALE_GRACE_MS,
    now,
    handleFile: HANDLE_FILE,
    validName: validRunId,
  });
  // Each physical ledger is swept once, through one spelling chosen with all
  // of them in view; a run id two ledgers hold is swept through none, and one
  // that a second ledger takes meanwhile is left alone from then on.
  const { ambiguous, chosen } = sweepSelection(scans.map((scan) => scan.dir), validRunId);
  // C181 — one pass over every directory: each scans its runs and writes the
  // kills it owes, then the reclaim writes its own, and only then is any scope
  // read, each once (the readers' budget of ADR-0023, amendment of
  // 2026-11-24), before retention.
  const scanned = [];
  for (const { stateRoot, dir, home } of scans) {
    scanned.push(await scanPeerRunsDir({ stateRoot, root: dir, home, chosen, dirs, ambiguous, scopeEnder, now, ...options }));
  }
  // C96 — the peer snapshots of this repository whose owners are gone; C181,
  // reclaimed before the readings and the retention below, so its kills come
  // first and a teardown it reads counts at retention.
  const snapshots = await reclaimWithScopes({ repoRoot, cwd: repoRoot, ender: scopeEnder, now, staleGraceMs: options.staleGraceMs });
  const reports = [];
  for (const scan of scanned) {
    reports.push(await finishPeerRunsDir(scan, { applyRetention, dirs, ambiguous, scopeEnder, now, ...options }));
  }
  const merged = { ...reports[reports.length - 1], root: own, roots: reports.map((r) => r.root) };
  for (const key of ['reconciled', 'planned_prunes', 'pruned', 'undateable', 'prune_skipped', 'scope_teardowns', 'scope_held']) {
    merged[key] = reports.flatMap((r) => r[key]);
  }
  merged.scanned = reports.reduce((n, r) => n + r.scanned, 0);
  merged.missing = reports.every((r) => r.missing);
  merged.retention_applied = applyRetention;
  merged.ambiguous = [...ambiguous].map(([run_id, dirs]) => ({ run_id, dirs }));
  merged.claims = claims;
  merged.snapshots = snapshots;
  return merged;
}

// One directory's scan: its runs reconciled, each run's scope step planned
// and its kill written (C181). The readings and the retention are
// finishPeerRunsDir's, once every directory is scanned.
async function scanPeerRunsDir({
  stateRoot,
  root,
  home,
  staleGraceMs = DEFAULT_STALE_GRACE_MS,
  now = new Date(),
  chosen = null,
  dirs = [root],
  ambiguous = new Map(),
  scopeEnder,
}) {
  // ADR-0067 Decision 4, item 2 — the selection is checked again before each
  // change: a run id that a second ledger now holds is left alone and listed.
  const stillSole = (runId, runDir) => {
    const held = ledgersHolding(dirs, runId);
    if (held.length === 1 && samePhysicalFile(held[0], runDir)) return true;
    if (held.length > 1 && !ambiguous.has(runId)) ambiguous.set(runId, held.map((h) => dirname(h)));
    return false;
  };
  const report = {
    root,
    scanned: 0,
    reconciled: [],
    // The retention PLAN, computed on every sweep. `pruned` used to be the only
    // retention field and it is written solely under `--apply`, so a preview
    // reported `pruned: []` and read as "nothing would be deleted" while the
    // very next `--apply` deleted runs. A preview that understates a
    // destructive action is worse than no preview.
    planned_prunes: [],
    // What this invocation actually DELETED. Empty on a preview because nothing
    // was deleted, not because nothing was eligible.
    pruned: [],
    // Whether the retention half ran at all. The two lists above are only
    // interpretable against it, and `sweep` is NOT a dry run in any case:
    // reconciliation runs unconditionally and rewrites handles.
    retention_applied: false,
    // Terminal runs whose `updated_at` does not parse. They are ranked by
    // nothing and deleted by nothing — a destructive default must not act on
    // data it cannot evaluate — but they are NAMED, because silently carrying
    // unmanaged runs is how a cap stops meaning anything.
    undateable: [],
    // Runs the plan named but the re-verification refused to delete, because
    // the directory no longer holds the run the plan was made about. Reported
    // rather than dropped: a plan whose deletions silently do not happen is the
    // same dishonesty as a preview whose deletions silently do.
    prune_skipped: [],
    // C181 — each scope this sweep read or held off, with its run id (the
    // teardown, reported apart from the run's status), and the terminal runs
    // retention keeps because their scope is not read gone.
    scope_teardowns: [],
    scope_held: [],
    missing: false,
  };
  // Only absence (ENOENT) is a missing directory; one that cannot be listed
  // is refused, as runDirectoryEntries refuses it (Decision 4, item 2).
  const terminal = [];
  const steps = [];
  const scan = { report, terminal, steps };
  try {
    await readdir(root);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    report.missing = true;
    return scan;
  }

  // ADR-0067 Decision 4, items 1 and 2 — the identity rule every listing of
  // run directories follows: a directory is one, a link is none.
  for (const { runId, runDir } of runDirectoryEntries(root)) {
    if (chosen !== null && !chosen.has(runDir)) continue;
    if (!stillSole(runId, runDir)) continue;
    let paths;
    try {
      paths = peerRunPaths(stateRoot, runId, { home });
    } catch {
      continue;
    }
    if (!(await exists(paths.handle))) continue;
    report.scanned += 1;
    const before = await readHandle(paths.handle);
    // Checked again at the write itself: a second ledger made meanwhile
    // leaves this one as it is.
    const after = await reconcileOne(paths, before, { staleGraceMs, now, guard: () => stillSole(runId, runDir) });
    if (after.status !== before.status) {
      report.reconciled.push({ run_id: runId, from: before.status, to: after.status });
    }
    // C181 — the run's scope step: planned on the handle as reconciled, its
    // kill written now, its reading made once every directory is scanned.
    try {
      const plan = await planScopeStep(after, { ender: scopeEnder, now, staleGraceMs, reread: async () => (stillSole(runId, runDir) ? readHandle(paths.handle) : null) });
      if (plan !== null) {
        killScopeStep(plan, scopeEnder);
        const soleNow = () => stillSole(runId, runDir);
        steps.push({ run_id: runId, paths, handle: after, plan, guard: soleNow });
      }
    } catch (err) {
      report.scope_teardowns.push({ run_id: runId, state: 'withheld', check: `scope-step-failed: ${String(err?.message ?? err)}` });
    }
    if (isTerminalStatus(after.status)) {
      let identity = null;
      try {
        identity = ledgerIdentity(paths.dir, after);
      } catch {
        /* gone since the read: never pruned under this plan */
      }
      terminal.push({ run_id: runId, paths, handle: after, identity });
    }
  }
  return scan;
}

// One directory's end: the readings its scope steps owe, then its retention,
// planned and, under --apply, applied.
async function finishPeerRunsDir({ report, terminal: scannedTerminal, steps }, {
  applyRetention = false,
  retentionTtlDays = DEFAULT_RETENTION_TTL_DAYS,
  retentionCap = DEFAULT_RETENTION_CAP,
  now = new Date(),
  dirs,
  ambiguous = new Map(),
  scopeEnder,
}) {
  if (report.missing) return report;
  for (const { run_id, paths, handle, plan, guard } of steps) {
    const reading = await readScopeStep(paths, handle, plan, scopeEnder, guard);
    if (reading !== null) report.scope_teardowns.push({ run_id, ...reading });
  }
  // C181 — a terminal run whose scope is not read gone (a stored teardown or
  // a reading of this process) is counted with the non-terminal runs: it is
  // neither ranked nor pruned.
  const terminal = [];
  for (const item of scannedTerminal) {
    let hold;
    try {
      hold = await retentionHold(await readHandle(item.paths.handle).catch(() => item.handle));
    } catch {
      hold = 'scope-unreadable';
    }
    if (hold === null) terminal.push(item);
    else report.scope_held.push({ run_id: item.run_id, reason: hold, ...(scopeRecordStateOf(item.handle).identity ? { unit: scopeRecordStateOf(item.handle).identity.unit } : {}) });
  }

  // The plan is computed UNCONDITIONALLY; only the deletion below is gated.
  // Splitting it this way is the whole fix: preview and apply now evaluate the
  // same predicate over the same set, so they cannot disagree about what is
  // eligible.
  const cutoff = now.getTime() - retentionTtlDays * 24 * 60 * 60 * 1000;
  const dateable = [];
  for (const item of terminal) {
    const updatedMs = Date.parse(item.handle.updated_at);
    if (Number.isFinite(updatedMs)) dateable.push({ item, updatedMs });
    else report.undateable.push({ run_id: item.run_id, updated_at: item.handle.updated_at ?? null });
  }
  // Deterministic ordering. Sorting on `updated_at` alone leaves ties to the
  // engine's sort stability over readdir order, so two runs sharing a timestamp
  // could land on opposite sides of the cap between a preview and its apply —
  // exactly the drift this row is about. `run_id` breaks the tie and is unique
  // by construction.
  const byUpdatedDesc = [...dateable].sort((a, b) =>
    (b.updatedMs - a.updatedMs) || (a.item.run_id < b.item.run_id ? -1 : a.item.run_id > b.item.run_id ? 1 : 0)
  );
  const keep = new Set(byUpdatedDesc.slice(0, retentionCap).map((r) => r.item.run_id));
  for (const { item, updatedMs } of dateable) {
    const expired = updatedMs < cutoff;
    const overCap = !keep.has(item.run_id);
    if (expired || overCap) {
      report.planned_prunes.push({ run_id: item.run_id, reason: expired ? 'ttl' : 'cap' });
    }
  }

  report.retention_applied = applyRetention;
  if (applyRetention) {
    const plannedByRunId = new Map(terminal.map((item) => [item.run_id, item]));
    for (const planned of report.planned_prunes) {
      const { paths, identity } = plannedByRunId.get(planned.run_id);
      // RE-VERIFY IMMEDIATELY BEFORE DELETING. Computing the whole plan first
      // is what makes the preview honest, and it also widens the window between
      // deciding to delete a run and deleting it. A run id is reusable once its
      // directory is gone (`runPeer` only checks current existence), so without
      // this re-read a directory recreated as a NEW RUNNING run in that window
      // is deleted under the old run's TTL verdict — reproduced by the
      // Refine-verify peer, and the one failure here that destroys live data.
      //
      // The re-read is the claim: delete only if the handle still says what the
      // plan was made about. Anything else — unreadable, non-terminal, a
      // different run id, a timestamp that moved — means this is no longer the
      // run that was planned, and it is skipped rather than guessed at.
      let current = null;
      try {
        current = await readHandle(paths.handle);
      } catch {
        report.prune_skipped.push({ run_id: planned.run_id, reason: 'handle-unreadable' });
        continue;
      }
      if (current.run_id !== planned.run_id || !isTerminalStatus(current.status)) {
        report.prune_skipped.push({ run_id: planned.run_id, reason: 'no-longer-terminal' });
        continue;
      }
      // The same ledger, not one recreated under its run id since the plan:
      // its directory and its handle's timestamps are the planned ones.
      let now;
      try {
        now = ledgerIdentity(paths.dir, current);
      } catch {
        now = null;
      }
      if (identity === null || now !== identity) {
        report.prune_skipped.push({ run_id: planned.run_id, reason: 'replaced' });
        continue;
      }
      // C181 — checked again before the deletion: a scope not read gone
      // keeps the run (retentionHold), whatever the plan said.
      if (await retentionHold(current) !== null) {
        report.prune_skipped.push({ run_id: planned.run_id, reason: 'scope-not-gone' });
        continue;
      }
      const outcome = await pruneClaimed({ planned, paths, identity, dirs, ambiguous });
      if (outcome === null) report.pruned.push(planned);
      else report.prune_skipped.push(outcome);
    }
  }

  return report;
}

// The deletion, bound to the directory judged (ADR-0067 Decision 4, item 2):
// the run directory is claimed (moved out of every lookup by run id) and
// judged there: the planned ledger, terminal, and no other ledger holding its
// run id now (a second ledger made at any point since the plan leaves both).
// Deleted on a match; otherwise put back under its run id, or, when a ledger
// was made under that name meanwhile, kept under the claim name, reported.
// null when deleted; else the prune_skipped entry. Every failure names where
// the claimed directory is left and in what state.
async function pruneClaimed({ planned, paths, identity, dirs, ambiguous }) {
  const runId = planned.run_id;
  const claimed = claimRunDirectory(paths.dir);
  if (claimed.gone) return { run_id: runId, reason: 'gone' };
  if (claimed.held) {
    if (!ambiguous.has(runId)) ambiguous.set(runId, [dirname(paths.dir), dirname(claimed.held)]);
    return { run_id: runId, reason: 'ambiguous', kept: claimed.held };
  }
  const { claim } = claimed;
  let reason = null;
  try {
    let handle = null;
    try {
      handle = await readHandle(join(claim, basename(paths.handle)));
    } catch {
      reason = 'handle-unreadable';
    }
    if (reason === null && (handle.run_id !== runId || !isTerminalStatus(handle.status))) reason = 'no-longer-terminal';
    if (reason === null && ledgerIdentity(claim, handle) !== identity) reason = 'replaced';
    // C181 — and once more on the claimed handle, as the deletion reads it.
    if (reason === null && await retentionHold(handle) !== null) reason = 'scope-not-gone';
    if (reason === null) {
      const held = ledgersHolding(dirs, runId).filter((h) => !samePhysicalFile(h, claim));
      if (held.length > 0) {
        reason = 'ambiguous';
        if (!ambiguous.has(runId)) ambiguous.set(runId, [dirname(paths.dir), ...held.map((h) => dirname(h))]);
      }
    }
  } catch (error) {
    const back = releaseClaim(claim, paths.dir);
    throw new StateRootError(
      `${error?.message ?? error}; run_id=${runId}: ` +
        (back ? `its run directory was put back at ${paths.dir}` : `its run directory stays claimed at ${claim} (a later sweep puts it back once no other ledger holds the run id)`),
      error?.code ?? 'scan-failed',
    );
  }
  if (reason === null) {
    try {
      await rm(claim, { recursive: true, force: true });
    } catch (error) {
      throw new StateRootError(
        `Peer-run storage: cannot delete the claimed run directory of run_id=${runId} (${error?.code || error?.message}): it stays, partly deleted, at ${claim} (ADR-0067 Decision 4, item 2).`,
        'prune-failed',
      );
    }
    return null;
  }
  if (releaseClaim(claim, paths.dir)) return { run_id: runId, reason };
  return { run_id: runId, reason, kept: claim };
}

// A non-terminal handle whose run is over: the envelope decides when there is
// one; otherwise a run whose process is gone and whose handle has not moved
// for `staleGraceMs` is orphaned. `queued` is judged by staleness alone (PC2b
// RV1): no process is recorded before the spawn, and the PID recorded after it
// is the companion's, never the runner's.
export async function reconcileOne(paths, handle, { staleGraceMs, now, guard = null }) {
  if (isTerminalStatus(handle.status)) return handle;
  // A caller's check (a sweep's: is this still the only ledger of its run
  // id?), made before each write and again right before its rename; a refusal
  // leaves the handle as it is. Its errors propagate: a scan that cannot judge
  // the run directory is no corrupt envelope.
  const allowed = () => guard === null || guard();
  // Bound to the ledger read (ADR-0067 Decision 4, item 2): a handle re-read
  // at the write that is another run's, a directory made anew under the run
  // id since, is left as it is, never given this run's result.
  const sameRun = (h) => h.run_id === handle.run_id && h.started_at === handle.started_at;

  // Each write keeps a terminal status already on disk: the caller's handle
  // may predate one the runner or a cancel wrote (PC2b re-review).
  if (await exists(paths.envelope)) {
    let envelope = null;
    let shape = null;
    try {
      envelope = JSON.parse(await readFile(paths.envelope, 'utf8'));
      shape = validateEnvelopeShape(envelope);
    } catch {
      envelope = null;
    }
    if (!allowed()) return handle;
    const next = await updateHandle(paths.handle, (h) => {
      if (isTerminalStatus(h.status)) return h;
      h.completed_at ??= now.toISOString();
      if (envelope === null) {
        h.status = 'failed';
        h.error_kind = 'envelope_parse_error';
        return h;
      }
      h.status = shape.ok && envelope.status === 'success' ? 'completed' : 'failed';
      h.exit_code = Number.isInteger(envelope.exit_code) ? envelope.exit_code : h.exit_code;
      h.error_kind = envelope.error?.kind ?? (shape.ok ? null : 'envelope_shape_invalid');
    }, { guard, expect: sameRun });
    return next ?? handle;
  }

  if (['queued', 'spawning', 'running', 'cancel_requested'].includes(handle.status)) {
    const live = await originalProcessAliveForHandle(handle);
    const refMs = Date.parse(handle.updated_at ?? handle.started_at);
    const stale = Number.isFinite(refMs) && now.getTime() - refMs > staleGraceMs;
    if (!live && stale) {
      // The runner may have finished between the reads above and this write:
      // an envelope that appeared is reconciled as such, and the handle is
      // re-read so a terminal status the runner wrote is never replaced
      // (PC2b Review of code step 6).
      if (await exists(paths.envelope)) return reconcileOne(paths, await readHandle(paths.handle), { staleGraceMs, now, guard });
      if (!allowed()) return handle;
      const next = await updateHandle(paths.handle, (h) => {
        if (!['queued', 'spawning', 'running', 'cancel_requested'].includes(h.status)) return h;
        h.status = 'orphaned';
        h.completed_at ??= now.toISOString();
        h.pid = null;
        h.pgid = null;
        h.process_fingerprint = { kind: 'none' };
        h.error_kind = 'orphaned';
      }, { guard, expect: sameRun });
      return next ?? handle;
    }
  }

  return handle;
}

// -----------------------------------------------------------------------------
// Ensemble settlement (ADR-0066 PC2b DD6, RV1, RV2): the one call a verb makes
// after its ensemble step, deciding from the run ledger what the workflow
// records. It replaces the D2 guard, which decided from shell variables carried
// between blocks and left a pending row behind when one was lost.
//
//   no run id, nothing attempted       → skipped: nothing is written
//   no run id, an attempt unsettled    → refused: settle names its run id
//   a run id already settled           → no-op, reported (repeat or race)
//   a run id with no ledger            → its pending row is settled failed
//                                        (error_kind=ledger_missing); with no
//                                        pending row either, refused
//   a ledger that is not this attempt  → refused: kind, workflow, phase and
//                                        ensemble type must all match
//   non-terminal                       → reconciled first (reconcileOne);
//                                        still live or too fresh → refused:
//                                        collect it first
//   failed / cancelled / orphaned      → verdict `failed`, the summary naming
//                                        the status and error_kind; the
//                                        agent's --verdict is not used
//   completed, answer empty/unreadable → verdict `degraded`: the synthesis is
//                                        local-only, no peer verdict invented
//   completed, answer usable           → the synthesis --verdict (required,
//                                        never `failed`) and --summary
//
// Every write goes through commitEnsemble, which pops the pending row and
// appends the result idempotently under the workflow file's lock, so a
// repeated or concurrent settle records one result. After it, a run proven
// over that left its snapshot (its runner killed before its cleanup, C142)
// has that snapshot removed, reported as `snapshot_cleanup`; a repeat does
// it too.

export const SETTLE_FAILED_VERDICT = 'failed';
export const SETTLE_DEGRADED_VERDICT = 'degraded';

export class SettleRefusal extends Error {}

const refuse = (message) => { throw new SettleRefusal(message); };

// The answer a completed run returned: the envelope's stdout (json) or the
// stdout log (text). `null` when it cannot be read, '' when it is empty.
async function completedAnswer(paths, handle) {
  try {
    if (handle.output_format === 'json') {
      const envelope = JSON.parse(await readFile(paths.envelope, 'utf8'));
      return typeof envelope?.stdout === 'string' ? envelope.stdout : null;
    }
    return await readFile(paths.stdout, 'utf8');
  } catch {
    return null;
  }
}

// Ledger handles naming this workflow and phase as an ensemble attempt with no
// result recorded. A handle that cannot be read at all counts: it could be
// one, and an empty run id is accepted only when there is none. When the
// results list is full, a run that ended before its oldest entry may have been
// settled and pruned since, so it does not count.
async function unsettledAttempts({ repoRoot, workflowPath, phase, results }) {
  // ADR-0067 — the workflow's own home first, then the checkout's read set: an
  // attempt with no pending row may sit in either.
  const out = [];
  for (const { stateRoot, dir, home } of await peerRunsDirsToScan(repoRoot, workflowPath)) {
    out.push(...await unsettledAttemptsIn({ stateRoot, root: dir, home, workflowPath, phase, results }));
  }
  return out;
}

async function unsettledAttemptsIn({ stateRoot, root, home, workflowPath, phase, results }) {
  const settled = new Set(results.map((r) => r.run_id));
  const oldestKept = results.length >= ENSEMBLE_RESULTS_RETENTION_CAP
    ? results.map((r) => r.completed_at).filter((t) => typeof t === 'string').sort()[0] ?? null
    : null;
  const out = [];
  // The identity rule of every run-directory listing (ADR-0067 Decision 4,
  // items 1 and 2): a directory is a ledger, a link is none.
  for (const { runId, runDir } of runDirectoryEntries(root)) {
    let paths;
    if (isClaimName(runId)) {
      // A prune's claim is still its run id's ledger.
      paths = { handle: join(runDir, HANDLE_FILE) };
    } else {
      try {
        paths = peerRunPaths(stateRoot, runId, { home });
      } catch {
        continue;
      }
    }
    // Only ENOENT is absence: an inaccessible ledger is not "no attempt".
    if (!(await present(paths.handle))) continue;
    let handle;
    try {
      handle = JSON.parse(await readFile(paths.handle, 'utf8'));
    } catch {
      out.push(`${runId} (unreadable handle)`);
      continue;
    }
    if (handle?.kind !== 'ensemble' || handle.phase !== phase) continue;
    if (typeof handle.workflow_path !== 'string' || !samePhysicalFile(handle.workflow_path, workflowPath)) continue;
    if (settled.has(handle.run_id)) continue;
    // Ended before a full results list's oldest entry: settled and pruned. A
    // settlement comes after the run ended and the list drops its oldest entries
    // first, so a run that ended later, or never ended (settle commits only a
    // terminal run), cannot have been pruned and still blocks (PC2b Review of
    // code step 6 and its re-review).
    if (oldestKept !== null && isTerminalStatus(handle.status) && Date.parse(handle.completed_at) < Date.parse(oldestKept)) continue;
    out.push(handle.run_id);
  }
  return out;
}

/**
 * Settle one ensemble attempt of a workflow phase (see the table above).
 * Throws SettleRefusal when the ledger does not let it decide; returns
 * `{ settlement: 'skipped' | 'committed' | 'already-settled', … }` otherwise.
 */
// Settles in the checkout `repoRoot` names, as the CLI does (ADR-0067 Decision
// 1(a)): the write guard of the workflow write judges that checkout.
export async function settleEnsemble(args = {}) {
  return runInCommandDirectory(args.repoRoot ?? process.cwd(), () => settleEnsembleInCheckout(args));
}

async function settleEnsembleInCheckout({
  repoRoot = process.cwd(),
  workflowPath,
  phase,
  runId,
  verdict,
  summary,
  host,
  // C163 A1a — with no run launched (an empty run id): the review the verb
  // would have dispatched, why none launched (NO_RUN_REASONS), and the key
  // its attempt id is derived from (the finalize's text directory, so a rerun
  // records the same attempt). Without an ensemble type nothing is recorded.
  ensembleType,
  noRunReason,
  attemptKey,
  // C163 A2b — with no run launched: the subject the local reviewers read, and
  // the branch to land on when it is named (ADR-0069 Decision 1).
  subjectFile,
  landingBranch,
  // The step's environment, which the workflow write is admitted under (its
  // attempt mark, ADR-0068 Decision 5), as every writer's.
  env = process.env,
  staleGraceMs = DEFAULT_STALE_GRACE_MS,
  now = new Date(),
  // C181 — the ender of this call's scope step (a test passes its own).
  scopeEnder = createScopeEnder(),
  // ADR-0074 Decision 4, item 1 — the interactive_continue level's resolver
  // (lib/continuation-level.mjs; a test passes its own), asked only for a
  // critique review whose synthesis counts a round.
  resolveLevel = resolveContinuationLevel,
} = {}) {
  for (const [flag, value] of [['--workflow-path', workflowPath], ['--phase', phase]]) {
    if (typeof value !== 'string' || value.length === 0) throw new Error(`settle: ${flag} is required`);
  }
  if (typeof runId !== 'string') throw new Error("settle: --run-id is required (pass '' when no run launched)");
  const wf = resolve(workflowPath);
  const { frontmatter } = parseWorkflowFile(await readFile(wf, 'utf8'));
  const pending = (frontmatter.pending_ensemble ?? []).filter((e) => e.phase === phase);
  const results = frontmatter.ensemble_results ?? [];

  if (runId === '') {
    if (pending.length > 0) {
      refuse(`a run launched for phase ${phase}: settle it by its run id (${pending.map((e) => e.run_id).join(', ')})`);
    }
    const open = await unsettledAttempts({ repoRoot, workflowPath: wf, phase, results });
    if (open.length > 0) {
      refuse(`an unsettled ensemble attempt for phase ${phase} is in the ledger: settle it by its run id (${open.join(', ')})`);
    }
    const noRun = await recordNoRunAttempt({ workflowPath: wf, repoRoot, phase, ensembleType, noRunReason, attemptKey, subjectFile, landingBranch, host, env, now, frontmatter });
    return { ok: true, settlement: 'skipped', run_id: null, phase, ...noRun };
  }

  assertSafeRunId(runId);
  const row = pending.find((e) => e.run_id === runId) ?? null;
  const done = results.find((r) => r.run_id === runId) ?? null;
  // A concurrent settle that won is reported with the verdict the workflow
  // holds, never this call's (PC2b Review of code step 6).
  let keptVerdict = null;
  let interactiveRound = null;
  const commit = async (fields, review = null, continuationLevel = 'off') => {
    const { idempotentSkip, kept, interactiveRound: round } = await commitEnsemble({
      review,
      continuationLevel,
      continuationCheckout: continuationLevel === 'off' ? null : resolve(repoRoot),
      workflowPath: wf,
      run_id: runId,
      phase,
      completed_at: isoSeconds(now),
      host,
      env,
      ...fields,
    });
    interactiveRound = round ?? null;
    if (!idempotentSkip) return 'committed';
    // Read under the commit's lock: the workflow may be archived right after.
    keptVerdict = kept?.verdict ?? null;
    return 'already-settled';
  };

  // Settled before (a repeat, or a concurrent settle that won): report it, and
  // drop a pending row left beside the result, if any, through the same
  // idempotent commit.
  if (done) {
    if (done.phase !== phase) refuse(`run ${runId} was settled for phase ${done.phase}, not ${phase}`);
    if (row) await commit({ ensemble_type: done.ensemble_type, verdict: done.verdict, summary: done.summary });
    // C142 — a settle stopped between its commit and its cleanup leaves the
    // run's snapshot to this one.
    return { ok: true, settlement: 'already-settled', run_id: runId, phase, verdict: done.verdict, ...(await settledRunCleanup(repoRoot, runId, wf, phase, scopeEnder, { now, staleGraceMs })) };
  }

  const paths = await resolvePeerRunPathsForRead(repoRoot, runId, wf);
  if (paths.missing || !(await present(paths.handle))) {
    if (!row) refuse(`no ledger and no pending entry for run ${runId} in phase ${phase}`);
    const settlement = await commit({
      ensemble_type: row.ensemble_type,
      verdict: SETTLE_FAILED_VERDICT,
      summary: 'peer run ledger missing: error_kind=ledger_missing',
    }, { outcome: 'failed', reason: 'ledger_missing', error_kind: 'ledger_missing', tree: null, tree_reason: 'evidence-missing' });
    return { ok: true, settlement, run_id: runId, phase, status: null, error_kind: 'ledger_missing', verdict: keptVerdict ?? SETTLE_FAILED_VERDICT };
  }

  let handle = await readHandle(paths.handle);
  if (handle.kind !== 'ensemble') refuse(`run ${runId} is a ${handle.kind} run, not an ensemble attempt`);
  if (typeof handle.workflow_path !== 'string' || !samePhysicalFile(handle.workflow_path, wf)) {
    refuse(`run ${runId} belongs to another workflow (${handle.workflow_path})`);
  }
  if (handle.phase !== phase) refuse(`run ${runId} is phase ${handle.phase}, not ${phase}`);
  if (row && row.ensemble_type !== handle.ensemble_type) {
    refuse(`run ${runId}: the pending entry's ensemble type ${row.ensemble_type} is not the ledger's ${handle.ensemble_type}`);
  }

  // The handle as read before the reconcile, whose orphan write clears the
  // companion's process from it: the cleanup's evidence (snapshotEnded).
  const recorded = handle;
  handle = await reconcileOne(paths, handle, { staleGraceMs, now });
  // C181 — the run's scope, ended where its runner is proven gone, before
  // the refusal of a run still live and apart from the snapshot cleanup: a
  // companion left running by a dead runner is in that scope. The answer
  // reports the teardown apart; it never changes the settlement.
  const scope = await runScopeStep(paths, handle, { ender: scopeEnder, now, staleGraceMs });
  if (!isTerminalStatus(handle.status)) {
    // The teardown this call made is reported on the refusal too.
    try {
      refuse(`run ${runId} is ${handle.status} and not shown abandoned: collect it first`);
    } catch (err) {
      if (scope !== null && err instanceof SettleRefusal) err.scopeTeardown = scope;
      throw err;
    }
  }
  const base = withScopeTeardown({ ok: true, run_id: runId, phase, status: handle.status, error_kind: handle.error_kind }, scope);
  // C142 — once the settlement is committed, the run's own snapshot, which a
  // runner the host killed before its cleanup left: removed when the run is
  // proven over, reported apart, never a change of the settlement.
  const cleanup = () => snapshotCleanupField(paths, handle, null, recorded, enderReading(scopeEnder));
  // C163 A2b — the runner marks a run terminal before its cleanup captures the
  // snapshot again: settled in between, a review that changed nothing would be
  // recorded unbound for good. A runner gone leaves it unbound, rightly.
  if (await endCapturePending(handle)) {
    refuse(`run ${runId} is still finishing (its snapshot has not been captured again yet): collect it first`);
  }
  // C181 (ADR-0023, amendment of 2026-11-24, one end of a run, step 6) — a
  // handle read with no capture outcome while its runner is now proven gone
  // (or cannot be told) is read again: the runner's last write, the terminal
  // one that carries the outcome, may have landed after the read above, and
  // the review binds by the outcome found there.
  if (endOutcomeMissing(handle)) {
    try {
      const again = await readHandle(paths.handle);
      if (again.run_id === handle.run_id && isTerminalStatus(again.status)) handle = again;
    } catch {
      // A handle that cannot be read again: the review binds by the read above.
    }
  }
  // C163 A1a — the review attempt's outcome, from the ledger: how the run
  // ended, whether its answer was usable, then the verdict; and the tree its
  // peer saw, from the handle's snapshot record, never the checkout now.
  const reviewOf = (s) => ({
    ...outcomeOf(s),
    status: handle.status,
    error_kind: handle.error_kind ?? null,
    ...treeOf(handle),
    binding: bindingOfRun(handle),
  });
  if (handle.status !== 'completed') {
    const settlement = await commit({
      ensemble_type: handle.ensemble_type,
      verdict: SETTLE_FAILED_VERDICT,
      summary: `peer run ${handle.status}: error_kind=${handle.error_kind ?? 'none'}`,
    }, reviewOf({ status: handle.status, error_kind: handle.error_kind ?? null }));
    return { ...base, settlement, verdict: keptVerdict ?? SETTLE_FAILED_VERDICT, ...(await cleanup()) };
  }
  const answer = await completedAnswer(paths, handle);
  if (answer === null || answer.trim() === '') {
    const why = answer === null ? 'unreadable' : 'empty';
    const local = typeof summary === 'string' && summary.trim() !== '' ? `: ${singleLineSummary(summary)}` : '';
    const settlement = await commit({
      ensemble_type: handle.ensemble_type,
      verdict: SETTLE_DEGRADED_VERDICT,
      summary: `peer answer ${why}; the synthesis is local-only${local}`,
    }, reviewOf({ status: 'completed', answer: why }));
    return { ...base, settlement, verdict: keptVerdict ?? SETTLE_DEGRADED_VERDICT, answer: why, ...(await cleanup()) };
  }
  if (typeof verdict !== 'string' || verdict.trim() === '') refuse(`run ${runId} completed: settle needs the synthesis --verdict`);
  if (verdict === SETTLE_FAILED_VERDICT) refuse(`run ${runId} completed: '${SETTLE_FAILED_VERDICT}' is reserved for a run that failed`);
  if (typeof summary !== 'string' || summary.trim() === '') refuse(`run ${runId} completed: settle needs the synthesis --summary`);
  const review = reviewOf({ status: 'completed', verdict });
  // ADR-0074 Decision 4, item 1 — a critique review whose synthesis counts a
  // round reads the continuation level of the workflow's own checkout before
  // the commit's lock; the commit counts it once, on the attempt's close, with
  // the level on. A checkout whose workflow homes do not hold this workflow (a
  // settle run from another worktree, or a linked worktree on another
  // branch) decides nothing for it: off (C1-F3).
  const counts = phase === 'critique' && isReviewType(handle.ensemble_type) && COUNTING_OUTCOMES.includes(review.outcome);
  const own = counts ? await holdsWorkflow(repoRoot, wf) : false;
  // The commit checks the branch again under its lock (continuationCheckout),
  // so a checkout that switched branch since counts nothing.
  const level = own && own.onBranch() ? (await resolveLevel({ repoRoot: resolve(repoRoot), autopilot: autopilotNamed(env), env })).level : 'off';
  const settlement = await commit(
    { ensemble_type: handle.ensemble_type, verdict, summary: singleLineSummary(summary) },
    review,
    level,
  );
  return { ...base, settlement, verdict: keptVerdict ?? verdict, ...(interactiveRound === null ? {} : { interactive_round: interactiveRound }), ...(await cleanup()) };
}

// C163 A1a — a review that launched no run: its attempt, closed with the
// outcome its reason records (unavailable, or skipped), under an id derived
// from the workflow, the phase, the type and the finalize's key, so a rerun of
// the same finalize records the same attempt once. A type that is not a review
// records nothing. With no reason the attempt is `skipped`, reason
// `unspecified`: this records, it refuses no step for a word left unset (A1b
// decides what an outcome allows); a word that is no reason is refused.
async function recordNoRunAttempt({ workflowPath, repoRoot, phase, ensembleType, noRunReason, attemptKey, subjectFile, landingBranch, host, env, now, frontmatter }) {
  if (ensembleType === undefined || ensembleType === null || ensembleType === '') return {};
  if (typeof ensembleType !== 'string' || !/^[a-z][a-z-]{0,40}$/.test(ensembleType)) {
    throw new Error(`settle: --ensemble-type ${JSON.stringify(ensembleType)} is not an ensemble type`);
  }
  if (!isReviewType(ensembleType)) return {};
  const given = typeof noRunReason === 'string' && noRunReason !== '';
  if (given && !Object.hasOwn(NO_RUN_REASONS, noRunReason)) {
    refuse(`--no-run-reason ${JSON.stringify(noRunReason)} is not one of ${Object.keys(NO_RUN_REASONS).join(', ')} (NO_RUN_REASON in the finalize block)`);
  }
  if (typeof attemptKey !== 'string' || attemptKey === '') {
    refuse(`no run launched for the ${ensembleType} review of phase ${phase}: pass --attempt-key (the finalize's text directory), so a rerun records the same attempt`);
  }
  // Both paths by their physical identity, so a rerun through a link names
  // the same attempt.
  const physical = (p) => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  const digest = createHash('sha256').update([physical(workflowPath), phase, ensembleType, physical(attemptKey)].join('\0')).digest('hex').slice(0, 16);
  const attemptId = `${ensembleType}-norun-${digest}`;
  const outcome = given ? NO_RUN_REASONS[noRunReason] : 'skipped';
  const reason = given ? noRunReason : 'unspecified';
  const out = await recordReviewAttempt({
    workflowPath,
    attempt: { id: attemptId, phase, type: ensembleType, state: 'closed', outcome, reason, tree: null, tree_reason: 'no-launch' },
    binding: await noRunBinding({ repoRoot, subjectFile, landingBranch, frontmatter }),
    host,
    env,
    now,
  });
  return { attempt_id: attemptId, outcome: out.kept?.outcome ?? (out.recorded ? outcome : null) };
}

// C163 A2b (ADR-0069 Decision 1, item 4) — no peer launched: the checkout,
// captured as a snapshot would hold it, is what the local reviewers read.
async function noRunBinding({ repoRoot, subjectFile, landingBranch, frontmatter }) {
  const coverage = await readSubject(subjectFile);
  try {
    const captured = await captureWorkingTree({ cwd: repoRoot ?? process.cwd() });
    if (captured === null) return { identity: null, reason: 'no-capture', coverage };
    const { identity, reason } = captureIdentity({
      repoRoot: captured.top,
      head: captured.head,
      resultTree: captured.tree,
      source: 'checkout',
      capturedAt: secondsIso(),
      argument: landingBranch ?? null,
      macroBranch: macroBranchOf(frontmatter),
      flagged: captured.flagged,
    });
    return { identity, reason, coverage };
  } catch {
    return { identity: null, reason: 'capture-failed', coverage };
  }
}

// C142 — the snapshot cleanup of a run already settled, read from its ledger
// when the ledger is this workflow's attempt of this phase. A ledger that is
// gone, or cannot be read, leaves the snapshot to a later reclaim.
async function settledRunCleanup(repoRoot, runId, workflowPath, phase, scopeEnder = createScopeEnder(), { now, staleGraceMs } = {}) {
  try {
    const paths = await resolvePeerRunPathsForRead(repoRoot, runId, workflowPath);
    if (paths.missing || !(await present(paths.handle))) return {};
    const handle = await readHandle(paths.handle);
    if (handle.kind !== 'ensemble' || handle.phase !== phase) return {};
    if (typeof handle.workflow_path !== 'string' || !samePhysicalFile(handle.workflow_path, workflowPath)) return {};
    // C181 — a repeat settle ends the run's scope too, before its cleanup.
    const scope = await runScopeStep(paths, handle, { ender: scopeEnder, now, staleGraceMs });
    return withScopeTeardown(await snapshotCleanupField(paths, handle, null, handle, enderReading(scopeEnder)), scope);
  } catch {
    return {};
  }
}

function singleLineSummary(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

function isoSeconds(date) {
  return new Date(date).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

async function exists(path) {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

// Whether `path` exists, where only ENOENT or ENOTDIR is absence: a run id
// read as absent from a directory that cannot be judged could be created, or
// picked, twice (ADR-0067 Decision 4, item 2). Anything else throws.
async function present(path) {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return false;
    throw new Error(`cannot tell whether ${path} exists (${err?.code || err?.message}) (ADR-0067 Decision 4, item 2)`);
  }
}

// Whether `runId` is a name a ledger may have (peerRunPaths accepts it).
function validRunId(runId) {
  try {
    assertSafeRunId(runId);
    return true;
  } catch {
    return false;
  }
}

// Whether `dir` holds a run directory, by the one rule (a directory, never a
// link): a stray file or link does not make a home hold ledgers.
async function directoryHasEntries(dir) {
  return runDirectoryEntries(dir).length > 0;
}

function parseCliArgs(argv) {
  const [subcommand, ...rest] = argv;
  const opts = {
    subcommand,
    outputFormat: 'json',
    kind: 'manual',
    repoRoot: process.cwd(),
    cwd: process.cwd(),
  };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    switch (a) {
      case '--repo-root':
        opts.repoRoot = rest[++i];
        // An option in its place (`sweep --repo-root --apply`) is no path.
        if (typeof opts.repoRoot !== 'string' || opts.repoRoot === '' || opts.repoRoot.startsWith('--')) {
          throw new Error('--repo-root needs a path');
        }
        break;
      case '--run-id':
        opts.runId = rest[++i];
        break;
      case '--prefix':
        if (Object.hasOwn(opts, 'prefix')) throw new Error('--prefix is given more than once');
        opts.prefix = rest[++i];
        break;
      case '--kind':
        opts.kind = rest[++i];
        break;
      case '--workflow-path':
        opts.workflowPath = rest[++i];
        break;
      case '--phase':
        opts.phase = rest[++i];
        break;
      case '--ensemble-type':
        opts.ensembleType = rest[++i];
        break;
      case '--subject-file':
        opts.subjectFile = rest[++i];
        break;
      case '--landing-branch':
        opts.landingBranch = rest[++i];
        break;
      case '--host':
        opts.host = rest[++i];
        break;
      case '--peer':
        opts.peer = rest[++i];
        break;
      case '--prompt-file':
        opts.promptFile = rest[++i];
        break;
      case '--prompt-text':
        opts.promptText = rest[++i];
        break;
      case '--model':
        opts.model = rest[++i];
        break;
      case '--effort':
        opts.effort = rest[++i];
        break;
      case '--cwd':
        opts.cwd = rest[++i];
        break;
      case '--output-format':
        opts.outputFormat = rest[++i];
        break;
      case '--retain-prompt':
        opts.retainPrompt = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '--verdict':
        opts.verdict = rest[++i];
        break;
      case '--summary':
        opts.summary = rest[++i];
        break;
      case '--summary-file':
        // Given twice, the first file would go unread: refused.
        if (Object.hasOwn(opts, 'summaryFile')) throw new Error('--summary-file is given more than once');
        opts.summaryFile = rest[++i];
        break;
      case '--no-run-reason':
        opts.noRunReason = rest[++i];
        break;
      case '--attempt-key':
        opts.attemptKey = rest[++i];
        break;
      case '--apply':
        opts.apply = true;
        break;
      case '--cancel-grace-ms':
        opts.cancelGraceMs = Number.parseInt(rest[++i], 10);
        break;
      case '--stale-grace-ms':
        opts.staleGraceMs = Number.parseInt(rest[++i], 10);
        break;
      case '--retention-ttl-days':
        opts.retentionTtlDays = Number.parseFloat(rest[++i]);
        break;
      case '--retention-cap':
        opts.retentionCap = Number.parseInt(rest[++i], 10);
        break;
      case '-h':
      case '--help':
        opts.help = true;
        break;
      default:
        throw new Error(`Unknown argument: ${a}`);
    }
  }
  // ADR-0059 amendment (j) — the synthesis summary an agent wrote reaches
  // settle as a file, read here, before any subcommand runs: settle can
  // commit a failed result before it looks at the summary, and a bad file
  // must refuse before that write. One form or the other, never both.
  if (Object.hasOwn(opts, 'summaryFile')) {
    if (Object.hasOwn(opts, 'summary')) throw new Error('pass --summary or --summary-file, not both');
    opts.summary = readTextArgumentFile(opts.summaryFile, '--summary-file');
  }
  return opts;
}

function printHelp() {
  process.stdout.write([
    'Usage: peer-runner.mjs <new-run-id|run|status|cancel|sweep|settle> [flags]',
    '',
    'Subcommands:',
    `  new-run-id --prefix <${[...RUN_ID_PREFIXES].join('|')}>`,
    '      Print one run id, <prefix>-<UTC yyyymmddThhmmssZ>-<6 hex>, for a',
    '      runbook to pass with --run-id. Exit 0, 2 for a missing or unknown',
    '      prefix, 1 when the persona declaration is missing or invalid; stop',
    '      on any other status than 0. Writes nothing.',
    '',
    '  run --peer claude|codex (--prompt-file <path>|--prompt-text <text>)',
    '      [--subject-file <path>] [--landing-branch <branch>]  (a review: what it was shown, ADR-0069)',
    '      [--repo-root <path>] [--run-id <id>] [--kind ensemble|peer-now|manual]',
    '      [--workflow-path <path> --phase <p> --ensemble-type <t>]',
    '      [--host claude|codex] [--model <id>] [--effort <level>]',
    '      [--cwd <dir>] [--output-format text|json] [--retain-prompt]',
    '      [--cancel-grace-ms <ms>]',
    '      The peer, claude or codex, runs in a snapshot of the checkout --cwd',
    '      names (HEAD, the index and the working tree, in a temporary worktree',
    '      removed when the run ends): the live tree is never its directory',
    '      (C96, C163 D2b).',
    '',
    '  status --run-id <id> [--repo-root <path>] [--json]',
    '  cancel --run-id <id> [--repo-root <path>] [--cancel-grace-ms <ms>]',
    '      A run whose runner was killed before its cleanup is finished, and its',
    '      snapshot removed, once its owner record proves it over (reason',
    '      ended); while its runner lives or cannot be told, nothing is written',
    '      (reason supervisor_alive, supervisor_unknown or group_alive, exit 1).',
    '  sweep [--repo-root <path>] [--apply] [--stale-grace-ms <ms>]',
    '        [--retention-ttl-days <days>] [--retention-cap <n>]',
    "  settle --workflow-path <path> --phase <p> --run-id <id|''>",
    '         [--verdict <v> (--summary <s> | --summary-file <path>)]',
    '         [--repo-root <path>] [--host claude|codex] [--stale-grace-ms <ms>]',
    '         [--ensemble-type <t> --no-run-reason <r> --attempt-key <dir>]',
    '         [--subject-file <path>] [--landing-branch <branch>]',
    '      Record what an ensemble attempt came to, decided from its ledger:',
    "      --run-id '' when no run launched. Exit 0 settled or skipped, 1 refused.",
    "      With --run-id '' and a review type, records the attempt that never",
    `      launched, with its reason (${Object.keys(NO_RUN_REASONS).join('|')}) (C163 A1a),`,
    '      the checkout it read and, in --subject-file, the paths it read (ADR-0069).',
    '      --summary-file reads the summary an agent wrote with its file-writing',
    '      tool (UTF-8, one trailing newline removed, the file kept), before',
    '      anything is written: a runbook never puts it on the command line',
    '      (ADR-0059 amendment (j)).',
    '',
  ].join('\n'));
}

async function cliMain(argv) {
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    process.stderr.write(`peer-runner: ${err.message}\n`);
    return 2;
  }

  if (!opts.subcommand || opts.help) {
    printHelp();
    return 0;
  }

  // ADR-0067 Decision 1(a) — the writes (a pending row, a settlement) judge
  // the checkout --repo-root names, not this process's working directory.
  return runInCommandDirectory(opts.repoRoot, () => cliRun(opts));
}

async function cliRun(opts) {
  try {
    if (opts.subcommand === 'new-run-id') {
      if (opts.prefix === undefined) throw new Error('--prefix is required');
      process.stdout.write(`${allocateRunId(opts.prefix)}\n`);
      return 0;
    }

    if (opts.subcommand === 'run') {
      // C96 — a signal ends the run the way a cancel does: the peer's group is
      // stopped, the ledger records the cancellation, the snapshot is removed,
      // and the CLI exits 128+n. Installed before the snapshot is made.
      const cancellation = createRunCancellation();
      const handlers = new Map(RUN_SIGNALS.map((sig) => [sig, () => cancellation.request(sig)]));
      for (const [sig, fn] of handlers) process.on(sig, fn);
      let result;
      try {
        result = await runPeer({
          cancellation,
          cancelGraceMs: Number.isInteger(opts.cancelGraceMs)
            ? opts.cancelGraceMs
            : parsePositiveInt(process.env.PEER_RUN_CANCEL_GRACE_MS, DEFAULT_CANCEL_GRACE_MS),
          repoRoot: opts.repoRoot,
          runId: opts.runId,
          kind: opts.kind,
          workflowPath: opts.workflowPath,
          phase: opts.phase,
          ensembleType: opts.ensembleType,
          subjectFile: opts.subjectFile,
          landingBranch: opts.landingBranch,
          host: opts.host,
          peer: opts.peer,
          promptFile: opts.promptFile,
          promptText: opts.promptText,
          model: opts.model,
          effort: opts.effort,
          cwd: opts.cwd,
          outputFormat: opts.outputFormat,
          retainPrompt: opts.retainPrompt,
          env: process.env,
        });
      } finally {
        // The run is terminal: a signal from here on, while the result is
        // written and the output drains before the exit, leaves it and the
        // exit code as they are, rather than killing the process by default.
        for (const [sig, fn] of handlers) {
          process.on(sig, ignoreSignal);
          process.off(sig, fn);
        }
      }
      process.stdout.write(`${JSON.stringify(result)}\n`);
      // The exit code follows the ledger: a signal that came after the run's
      // terminal write leaves the run as it ended.
      if (cancellation.signal && result.status === 'cancelled') return 128 + osConstants.signals[cancellation.signal];
      return result.ok ? 0 : (result.exit_code ?? 1);
    }

    if (opts.subcommand === 'status') {
      if (!opts.runId) throw new Error('--run-id is required');
      const result = await statusPeerRun({
        repoRoot: opts.repoRoot,
        runId: opts.runId,
        json: opts.json ?? true,
      });
      process.stdout.write(typeof result === 'string' ? `${result}\n` : `${JSON.stringify(result)}\n`);
      return 0;
    }

    if (opts.subcommand === 'cancel') {
      if (!opts.runId) throw new Error('--run-id is required');
      const result = await cancelPeerRun({
        repoRoot: opts.repoRoot,
        runId: opts.runId,
        graceMs: Number.isInteger(opts.cancelGraceMs)
          ? opts.cancelGraceMs
          : parsePositiveInt(process.env.PEER_RUN_CANCEL_GRACE_MS, DEFAULT_CANCEL_GRACE_MS),
      });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return result.ok ? 0 : 1;
    }

    if (opts.subcommand === 'settle') {
      if (opts.host !== undefined && !VALID_PEERS.has(opts.host)) throw new Error(`--host must be claude or codex (got ${opts.host})`);
      try {
        const result = await settleEnsemble({
          repoRoot: opts.repoRoot,
          workflowPath: opts.workflowPath,
          phase: opts.phase,
          runId: opts.runId,
          verdict: opts.verdict,
          summary: opts.summary,
          host: opts.host,
          ensembleType: opts.ensembleType,
          noRunReason: opts.noRunReason,
          attemptKey: opts.attemptKey,
          subjectFile: opts.subjectFile,
          landingBranch: opts.landingBranch,
          staleGraceMs: Number.isInteger(opts.staleGraceMs)
            ? opts.staleGraceMs
            : parsePositiveInt(process.env.PEER_RUN_STALE_GRACE_MS, DEFAULT_STALE_GRACE_MS),
        });
        process.stdout.write(`${JSON.stringify(result)}\n`);
        process.stderr.write(`settlement: ${result.settlement}${result.verdict ? ` (${result.verdict})` : ''}\n`);
        return 0;
      } catch (err) {
        if (!(err instanceof SettleRefusal)) throw err;
        process.stdout.write(`${JSON.stringify(withScopeTeardown({ ok: false, settlement: 'refused', reason: err.message }, err.scopeTeardown))}\n`);
        process.stderr.write(`peer-runner settle: refused: ${err.message}\n`);
        return 1;
      }
    }

    if (opts.subcommand === 'sweep') {
      const result = await sweepPeerRuns({
        repoRoot: opts.repoRoot,
        applyRetention: Boolean(opts.apply),
        staleGraceMs: Number.isInteger(opts.staleGraceMs)
          ? opts.staleGraceMs
          : parsePositiveInt(process.env.PEER_RUN_STALE_GRACE_MS, DEFAULT_STALE_GRACE_MS),
        retentionTtlDays: Number.isFinite(opts.retentionTtlDays)
          ? opts.retentionTtlDays
          : parseRetentionTtlDays(process.env.PEER_RUN_RETENTION_TTL_DAYS, DEFAULT_RETENTION_TTL_DAYS),
        retentionCap: Number.isInteger(opts.retentionCap)
          ? opts.retentionCap
          : parsePositiveInt(process.env.PEER_RUN_RETENTION_CAP, DEFAULT_RETENTION_CAP),
      });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      return 0;
    }

    process.stderr.write(`peer-runner: unknown subcommand: ${opts.subcommand}\n`);
    return 2;
  } catch (err) {
    process.stderr.write(`peer-runner ${opts.subcommand}: ${err.message}\n`);
    return 2;
  }
}

// Run as a CLI only when this file is the entry point (ADR-0066 D1), and only
// with a valid persona declaration: a run ledger or a pending-ensemble write
// must never land without knowing whose state it is (ADR-0066 Decision 2).
// The CLI exits once, after the output has drained (the owner's discussion-2
// decision R2): a sweep report grows with the ledger.
if (isCliEntry(import.meta.url)) {
  absorbOutputErrors();
  const code = personaOrRefuse('peer-runner') ? await cliMain(process.argv.slice(2)) : 1;
  exitAfterFlush(code);
}
