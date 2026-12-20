#!/usr/bin/env node
// scripts/state.mjs
//
// Host-shared canonical state I/O for a persona plugin per ADR-0011, one copy
// for every persona that enrolls it (generated from persona-pipeline/,
// ADR-0066; cross-plugin imports forbidden per ADR-0010 §5). The persona is
// read from its own persona.json when the code runs, never at import
// (scripts/lib/persona.mjs).
//
// Three capabilities change what it does (ADR-0066 Decision 3), each read
// from the declaration when it runs:
//   - legacy_homes: on, the ADR-0025 pre-migration `.claude/agentic-<persona>`
//     home is read and written beside the canonical one (dual-home reads, the
//     write block while both hold state). Off: canonical home only.
//   - dispatch_target: on, the ADR-0019 parent linkage (the create flags, the
//     parent_workflow / originating_subtask / parent_detached /
//     parent_writeback_at keys, ADR-0067's parent_workflow_path, the
//     detach-archive and set/clear-parent-writeback-marker subcommands) and
//     the ADR-0063
//     autopilot mode on Claude. Off: the keys stay opaque data the
//     forward-compat carrier keeps, the flags and subcommands are refused,
//     and an inherited AGENTIC_AUTOPILOT is ignored.
//   - commit_surface: on, the Phase 7 commit surface's state (close-complete,
//     beginCommit, the staging-set gate, autopilot-preflight --surface
//     commit). Off: the owner publishes.
//
// Used by:
//   - plugins/<persona>/commands/<verb>.md (thin-shim Phase 0 + state finalize)
//   - plugins/<persona>/adapters/{claude,codex}/hooks/* (snapshot writes)
//
// Storage location:
//   canonical: <repo_root>/.agentic-plugins/state/<persona>/workflows/<workflow_id>.md
//   legacy (legacy_homes on): <repo_root>/.claude/agentic-<persona>/workflows/<workflow_id>.md
//
// Lock files:
//   <state-home>/.creation-lock             (directory-level)
//   <state-home>/workflows/<id>.md.lock     (per-file)
//
// File modes:
//   directories: 0o700
//   files:       0o600 (workflows + locks)
//
// File format: YAML frontmatter (schema=1) + Markdown body per ADR-0011 §2.
//
// Lock ownership protocol per ADR-0011 §3 — each acquire writes a token
// `<PID>:<monotonic-nanoseconds>:<8-byte-random-hex>` and release verifies
// the token before unlinking. Stale detection re-reads the lock file
// twice across a 60-second window to confirm no progress.

import {
  readFile,
  writeFile,
  rename,
  unlink,
  readdir,
  stat,
  mkdir,
  open,
  lstat,
  link,
} from 'node:fs/promises';
import { closeSync, constants as fsConstants, copyFileSync, existsSync, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename, isAbsolute, resolve as resolvePath, sep as pathSep, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import { hrtime, pid } from 'node:process';
// ADR-0018 §sub-2 — `currentGitBranch` shells out to `git branch
// --show-current` for branch-keyed active workflow lookup. This is
// the only `child_process` use in state.mjs; all other modules
// continue to inject the branch via `gitBaseline.branch`.
import { execFileSync, spawnSync } from 'node:child_process';
// ADR-0028 N1 — shared pathspec injection defense for Layer 2 write-side
// (recordManifestEntry) and Layer 3 read-side (phase7-commit.mjs
// pre-stage re-validation). Single source of truth in validate-commit.mjs
// per PR1 deferral.
import { assertSafePath } from './validate-commit.mjs';
import { isCliEntry } from './lib/cli-entry.mjs';
import { capabilityOn, commandPrefix, loadPersona, personaName, personaOrRefuse, stateDirRel } from './lib/persona.mjs';
import { reviewLimitsList } from './lib/review-limits.mjs';
import { captureWorkingTree, rehashWorkingTree } from './lib/peer-snapshot.mjs';
import {
  CRITIQUE_OUTCOME_KEY,
  CRITIQUE_FINDINGS_MAX_BYTES,
  CRITIQUE_OUTCOME_MAX_BYTES,
  CritiqueOutcomeError,
  critiqueAttemptVouches,
  critiqueOutcomeProblem,
  currentCritiqueOutcome,
  latestCritiqueAttempt,
  decodeCritiqueOutcome,
  encodeCritiqueOutcome,
  parseCritiqueFindings,
  projectFindings,
  projectLedger,
  capFindings,
  carriedProtected,
  carryPriorMarks,
  guardedIds,
} from './lib/critique-outcome.mjs';
import {
  REVIEW_ACCEPTANCE_KEY,
  REVIEW_ATTEMPTS_KEY,
  REVIEW_BINDINGS_KEY,
  REVIEW_BINDING_ACCEPTANCE_KEY,
  applyCommittedComparison,
  applyReviewAttempt,
  applyReviewBinding,
  bindingAccepted,
  comparisonText,
  decodeReviewAttempts,
  isReviewAttemptId,
  isReviewType,
  latestOutcomeText,
  manifestDigest,
  newBindingAcceptance,
  newReviewAcceptance,
  observeReviewGaps,
  outcomeOf,
  projectReviewOutcomes,
  reviewGate,
  reviewRecordRepairText,
} from './lib/review-attempts.mjs';
import { carryBudget, compareCommitted, compareLanded, isExcludedFromManifest, manifestBetween, otherChangeAttempts, projectedTree } from './lib/change-identity.mjs';
import {
  BATCH_PATHS_MAX,
  REFINE_RUNS_KEY,
  RefineRunError,
  attemptBegan,
  beginBatch,
  completedSynthesis,
  decideBatch,
  decodeRefineRuns,
  decodeRefineRunsStrict,
  endRun as endRefineRun,
  finishRollback,
  isBatchRowId,
  isNoRunAttempt,
  REJECTED_BATCHES_LIMIT,
  isRepoPath,
  openPass as openRefinePass,
  presentBatch,
  projectRefineRuns,
  recordRollbackPlan,
  recordRow,
  rollbackSteps,
  settlePass as settleRefinePass,
  startRun as startRefineRun,
  grantFinalPass,
  REFINE_PASS_BUDGET,
  REFINE_COMMIT_OVERRIDE_KEY,
  applyRefineCommitOverride,
  isRefineRunId,
  refineCommitHold,
} from './lib/refine-runs.mjs';
import {
  CODE_LIMITS_KEY,
  CodeLimitsError,
  activeCodeLimits,
  applyCodeLimitsWrite,
  checkCodeLimitsRequest,
  parseCodeLimitsRequest,
  codeLimitLines,
  decodeCodeLimits,
  REFINE_LIMITS_HEADING,
  NOTE_HEADING,
  renderCodeLimitsNote,
} from './lib/code-limits.mjs';
import {
  CAP_EXITS as REFINE_CAP_EXITS,
  CAP_ROUTES,
  HOLD_DESTINATIONS,
  RECURRING_ANSWERS,
  REFINE_CAP_KEY,
  RefineCapError,
  HOLD_PHASE as REFINE_CAP_HOLD_PHASE,
  checkClassification,
  checkStates,
  decodeRefineCap,
  editableRefineCap,
  encodeRefineCap,
  genericCompleteProblem,
  isRefineCapGateId,
  judge as judgeRefineCap,
  newRefineCapGateId,
  outstandingHold,
  recordCheck,
  recurringAnswers,
  resolveGate as resolveRefineCapGate,
  routePosition,
  setGate as setRefineCapGate,
} from './lib/refine-cap.mjs';
import {
  KNOWN_LIMITS_KEY,
  KnownLimitsError,
  analyzeDocument as analyzeKnownLimitsDocument,
  checkRequest as checkKnownLimitsRequest,
  decodeKnownLimits,
  documentEntries as documentKnownLimitEntries,
  encodeKnownLimits,
  entryDigest as knownLimitEntryDigest,
  isKnownLimitId,
  newOpId as newKnownLimitsOpId,
  pendingState as pendingStateOf,
  pendingTarget as pendingTargetOf,
  planWrite as planKnownLimitsWrite,
  projectKnownLimits,
  proveOperation as proveKnownLimitsOperation,
  recordApplied as recordKnownLimitsApplied,
  recordPending as recordKnownLimitsPending,
  recordWithdrawn as recordKnownLimitsWithdrawn,
  sha256 as knownLimitsSha,
} from './lib/known-limits.mjs';
import {
  applyWrites, hasObject, keptPaths, changedBefore, movedPaths, planRollback, rowsByPath, resumePlan, sameAsCommit, stagedAmong, planTrees, stepPaths,
} from './lib/refine-rollback.mjs';
import {
  CONTINUATION_DOCUMENT_KEYS,
  CONTINUATION_VERSION,
  CONTINUE_CLAIM_KEY,
  COUNTING_OUTCOMES,
  CRITIQUE_ROUNDS_INTERACTIVE_KEY,
  ContinuationRecordError,
  DIRECTION_APPROVAL_KEY,
  DOCUMENT_MAX_BYTES,
  NEXT_STEP_COMPANION_KEYS,
  NEXT_STEP_DETAIL_KEY,
  NEXT_STEP_SESSION_KEY,
  PERSONA_CONTINUATION_KEYS,
  REVISION_KEY,
  WITHIN_CONFIDENCES,
  WITHIN_DIRECTION_KEY,
  abandonClaim,
  claimIdFor,
  claimState,
  countInteractiveRound,
  currentNextStep,
  decodeDocument,
  documentProblem,
  encodeDocument,
  grantInteractiveRounds,
  interactiveCapState,
  openOwnerBudget,
  projectContinuation,
  projectNextStep,
  projectRevision,
  releaseClaim,
  sameExecutor,
  sha256Hex,
  takeClaim,
  validateNextStepSession,
  validateRevision,
} from './lib/continuation-records.mjs';
import {
  DECIDE_NOTE_LABEL,
  PLAN_NOTE_LABELS,
  decideBinding,
  directionBinding,
  newApprovalId,
  planBinding,
  planVerifyState,
} from './lib/direction-records.mjs';
import { continuationOn, resolveContinuationLevel } from './lib/continuation-level.mjs';
import { evidenceDigest, executorLiveness, headCommit, markedCommits, reconcileFacts, resolveExecutor } from './lib/continue-claim.mjs';
import { sessionAdvice, sessionAdviceFromInput } from './lib/session-advice.mjs';
import { ADVICE_HINT_KEYS, ENSEMBLE_RESULTS_CAPPED, PERSONA_BOUNDARIES, READ_ONLY_HOLDS, callerEnvironment, checkAdviceHints, continueCheckAnswer, continueCheckExit, continueCheckText, continueStepLines, continueStepPlan } from './lib/continue-check.mjs';
import { readContextReading } from './lib/context-reading.mjs';
import {
  HOLD_PERSONA_CAPABILITY,
  HOLDS_PROTOCOL,
  OPERATION_ID_RE,
  heldLaneOfBranch,
  holdApplies,
  isSafeMacroId,
  isSafeSubtaskId,
  laneHoldFacts,
  mainWorktreeRoot as holdsMainRoot,
  newOperationId,
  operationCleared,
  opRecordState,
  publishOpRecord,
  readActivation,
  readOperationTransport,
  readOps,
  readOwnerHold,
  removeOpRecord,
  writeOperationTransport,
} from './lib/holds.mjs';
import {
  RELEASE_EXIT, TMPDIR_HELP, executeAbandoned, executePrecondition, listDirs, makeDir, makeExit, makeLine, operationDirMarkerId, parseAgeDays, releaseDir,
  releaseLine, tmpdirArgProblem, writeFullySync,
} from './lib/agentic-dir.mjs';
import {
  MAX_BATCH_MUTATE_CASES,
  MAX_REQUEST_BYTES,
  caseCount as verifyCaseCount,
  MAX_RESULTS_BYTES,
  RECORD_VERSION as VERIFY_RECORD_VERSION,
  SLOT_TYPES,
  VERIFY_DECLARATION_PATH,
  VERIFY_RECORD_CAPABILITY,
  canonicalJson,
  carryOver,
  compareAttempts,
  endProblem,
  handoffDigest,
  handoffState,
  isNewerRecord,
  parseBatchStart,
  parseDeclaration,
  parseEnd,
  parseRequestInput,
  parseResult,
  previousOf,
  readResults,
  requestId as verifyRequestId,
  resolveCheck,
  resultProblem,
  resultsDigest,
  retainBatches,
  scalarBytes,
  stampHandoff,
  validateStoredAttempt,
  validateStoredHandoff,
  validateStoredRequest,
  validateStoredResults,
  workerChecksProblem,
  worstCaseBytes,
} from './lib/verify.mjs';
import {
  CRITIQUE_RUN_MARKER,
  ReviewScopeError,
  lifecycleCritiqueStage,
  artifactChanges,
  baselineCommit,
  changedPassages,
  classifyDeliverable,
  activeLimit,
  applyLimitDecision,
  closeGeneration,
  critiqueEntries,
  currentBranch,
  decideScope,
  emptyLedger,
  feedingCritique,
  limitDecisionProblem,
  limitRemovalStands,
  limitRemovals,
  lapseLimits,
  withdrawLimitDecision,
  proposeLimitDecision,
  recordRemovalDecision,
  settleLimitDecisions,
  openGeneration,
  operationInProgress,
  recordRefine,
  refineTargets,
  reviewStatus,
  unclosedCritique,
  unrecordedCritique,
  validateLedger,
  withdrawRefineTargets,
} from './lib/review-scope.mjs';
import {
  aliasedComponent,
  commandCheckout,
  creationRoot,
  defaultStateRoot,
  describeStateRoot,
  disableSharedCreation,
  enableSharedCreation,
  otherCopiesOf,
  otherWorktreeRoots,
  readFrontmatterText,
  readSet,
  readSharedCreation,
  repositoryRoots,
  runInCommandDirectory,
  sameDirectory,
  samePhysicalFile,
  workflowEntryProblem,
  workflowIdOfText,
  writerRoots,
} from './lib/state-root.mjs';
import { fileURLToPath } from 'node:url';

// -----------------------------------------------------------------------------
// Constants — ADR-0011 §1, §2, §3 + ADR-0017 schema 1.1

// SCHEMA_VERSION names the version that `createWorkflow` emits today.
// The checkpoint meta surface (first sub-decision-2 frontmatter write)
// flipped emit to the string '1.1' per ADR-0017 §"Schema versioning policy";
// ADR-0028 §Layer-2 bumps the emit to '1.2' for the additive `commit_manifest`
// field. String form is required because the YAML parser (`parseScalar`) does
// not emit a JS Number for `1.1` / `1.2` — bare `1.2` round-trips through
// Number, which loses precision and changes type. ADR-0063 D6 / ADR-0066
// Decision 7 bump it to '1.4' for the flat `next_step_*` and
// `awaiting_owner_*` scalars (`finish-verb`, the owner gates); an older file
// keeps its schema through every writer.
export const SCHEMA_VERSION = '1.4';

// Versions accepted on read. ADR-0017 §"Schema versioning policy" mandates
// schema-1.0 readers tolerantly accept 1.1 frontmatter; 1.1 readers must
// continue to read legacy schema-1 files; ADR-0028 §Layer-2 extends the same
// rule across the 1.1 → 1.2 boundary so legacy 1.1 readers and writers keep
// working. Mutation helpers (`setCheckpoint`, `setTerminal`, `appendPhaseNote`,
// …) preserve the disk-recorded schema — no silent promotion of legacy `1` or
// `'1.1'` files, no silent downgrade of `'1.2'` files.
//
// This Set documents the minors this build explicitly knows about. It is no
// longer the validateFrontmatter accept gate — that uses `isSupportedSchema`
// below (ADR-0028 §Forward-compat) so a 1.x reader meeting a 1.y file with
// y > x can still parse via the predicate's open-ended 1.x match.
export const SUPPORTED_SCHEMA_VERSIONS = new Set([1, '1.1', '1.2', '1.3', '1.4']);

// ADR-0028 §Forward-compat read-tolerance predicate. Accepts legacy schema=1
// (number form per ADR-0017 backward-compat) and any future-minor `1.y`
// string (y ≥ 0, no leading zeros). Rejects unknown majors (`2`, `'2.0'`),
// the bare `'1'` (no minor digit — canonical legacy is the number `1`), the
// number form of any minor (`1.5` — the YAML parser emits strings for `1.x`
// per state.mjs:60-62), and malformed strings (leading-zero minor, missing
// minor, junk).
export function isSupportedSchema(s) {
  if (s === 1) return true;
  if (typeof s !== 'string') return false;
  return /^1\.(0|[1-9]\d*)$/.test(s);
}

// The persona's state home, derived from its declared name (ADR-0066 V1) and
// read when called, never at import: `.agentic-plugins/state/<persona>`.
export { stateDirRel };
export function workflowDirRel() {
  return `${stateDirRel()}/workflows`;
}
export function creationLockRel() {
  return `${stateDirRel()}/.creation-lock`;
}
// ADR-0017 §sub-decision 5 — auto-archive destination.
export function archiveDirRel() {
  return `${stateDirRel()}/archive`;
}
// legacy_homes (ADR-0025): the pre-migration `.claude/agentic-<persona>` home,
// read and written beside the canonical one only by a persona that declares
// the capability on.
export function legacyStateDirRel() {
  return `.claude/agentic-${personaName()}`;
}

// ADR-0017 §sub-decision 5 — terminal phase whitelist that gates Stop
// auto-archive. The whitelist is intentionally small + explicit so an
// intermediate phase write cannot trip auto-archive.
export const TERMINAL_PHASES = new Set([
  'commit-complete',
  'summary-complete',
  'fix-complete',
]);

/**
 * C109 — whether a start workflow's lifecycle has ended: the state its own
 * last write leaves, which /<persona>:start refuses to take up again. Phase 7
 * recorded its commit (`commit-complete`) or closed without one
 * (`close-complete`); a persona without its own commit surface ends with
 * the owner's publish, `summary-complete` with the next step `commit` or
 * `done`. Any other marked state is one a verb's finish-verb left on the
 * workflow mid-lifecycle — its next step a verb or an owner decision or, with
 * a commit surface, a commit Phase 7 has not made — or a legacy file with no
 * next step recorded, and the start resumes it. A file without the marker,
 * or with it off, has not ended.
 *
 * A known limit (C109, a rare path): without a commit surface the record does
 * not tell the lifecycle's own last write from a standalone verb's finish-verb
 * on the start workflow that selected `commit` or `done` (both write
 * summary-complete with that next step), so a start re-entered after such a
 * verb is refused, and the owner archives it once the deliverable is
 * published; and a legacy lifecycle that ended with no next step recorded is
 * resumed, as before C109. Telling them apart needs the lifecycle's terminal
 * write to record its end in a field of its own.
 */
export function lifecycleEnded(frontmatter) {
  if (frontmatter?.terminal_marker !== true) return false;
  const phase = frontmatter.current_phase;
  if (phase === 'commit-complete' || phase === 'close-complete') return true;
  // ADR-0073, K-1 — the designer's manual handoff after an incomplete refine
  // run (writeRefineHold --to close) ends the lifecycle.
  if (phase === HANDOFF_COMPLETE_PHASE && !capabilityOn('commit_surface')) return true;
  if (capabilityOn('commit_surface')) return false;
  return phase === 'summary-complete' && ['commit', 'done'].includes(frontmatter.next_step_kind);
}

// commit_surface (ADR-0063): `close-complete` records a workflow that the
// persona's /commit closed without a commit (the no-changes close), so the
// archived record stays distinct from `commit-complete`. That close archives
// the file itself: HEAD never moved, so the Stop hook's HEAD-moved gate would
// not. TERMINAL_PHASES is the set every persona shares; terminalPhases() is
// the persona's, read when it runs.
export function terminalPhases() {
  return capabilityOn('commit_surface') ? new Set([...TERMINAL_PHASES, 'close-complete']) : new Set([...TERMINAL_PHASES, HANDOFF_COMPLETE_PHASE]);
}

// ADR-0073, K-1 (implementation note of 2026-12-15) — where a persona with no
// commit surface ends when the owner closes the follow-up hold of an
// incomplete refine run: a manual handoff, never the convergence-gated
// publish (session-handoff.mjs reads it apart from publish-needed).
export const HANDOFF_COMPLETE_PHASE = 'handoff-complete';

// A capability's programmatic entry points refuse when it is off, as its CLI
// subcommands do (ADR-0066 Decision 3).
function requireCapability(capability, what) {
  if (!capabilityOn(capability)) {
    throw new Error(`${what} belongs to ${capability}, which ${personaName()} has off (ADR-0066 Decision 3)`);
  }
}

// ADR-0017 §sub-decision 4 — global retention cap on `ensemble_results`.
// Oldest entries (by `completed_at`) are evicted on append.
export const ENSEMBLE_RESULTS_RETENTION_CAP = 20;

const STALE_THRESHOLD_MS = 60_000;        // ADR-0011 §3
const RETRY_BACKOFF_MAX_MS = 5_000;       // ADR-0011 §3 step 2

const VALID_VERBS = new Set([
  'investigate',
  'frame',
  'decide',
  'compose',
  'critique',
  'refine',
]);
// ADR-0020 §Sub-decision 5 — workflow-shape discriminator. Schema 1.1-additive
// (no SCHEMA_VERSION bump per ADR-0017/0019 precedent; Alternative E rejected).
// `verb-chain` is the historical single-verb workflow shape (default on absence
// for legacy 1.1 files); `start` is the lifecycle macro shape introduced by
// the lifecycle macro shape (the persona's `start` macro).
const VALID_WORKFLOW_TYPES = new Set(['verb-chain', 'start']);
const VALID_HOSTS = new Set(['claude', 'codex']);
// `archived` and `checkpointed` are added for ADR-0017 sub-decisions 1/5
// (resume archive flow) and 2 (checkpoint meta surface) respectively.
const VALID_HOOK_EVENTS = new Set([
  'created',
  'updated',
  'snapshot',
  'resumed',
  'archived',
  'checkpointed',
]);
const VALID_SNAPSHOT_TRIGGERS = new Set(['pre-compact', 'stop']);

// ADR-0063 D6 schema 1.4 — closed enums for the flat `next_step_*` and
// `awaiting_owner_*` scalars. `next_step_*` is the closed-enum durable
// projection of the end-of-verb Active Next-Action Proposal (`next_action`
// stays the free-text form for humans). The owner gates read here are the
// workflow-file subset of ADR-0063 D4, the same ones engineer stores
// (`plan-approval` and `plan-conflict` live on the orchestrator macro, and
// `duplicate-workflow` has no single workflow file to live in). Which of them
// a persona can set depends on its capabilities (ADR-0066 Decision 3), and a
// gate with a dedicated writer is set by no generic setter (below); a reader
// accepts all of them, so a file is read the same by every persona.
//
// ADR-0068 Decision 5 adds `verify`: the step asks the autopilot driver to run
// the checks its request names (verify_request) before the step that follows
// them. Every reader accepts it; the only writer is finish-verb
// --verify-request-file under a run that offers verification (verifyOffer).
export const VALID_NEXT_STEP_KINDS = new Set(['verb', 'commit', 'owner-decision', 'done', 'verify']);
// The kinds an agent maps an Active Next-Action Proposal's selected_next to
// (the reference contract's closed-enum table): every kind but `verify`, which
// is written only from a request file under the driver's offer.
export const PROPOSAL_NEXT_STEP_KINDS = new Set([...VALID_NEXT_STEP_KINDS].filter((k) => k !== 'verify'));
export const VALID_CONFIDENCE = new Set(['HIGH', 'MEDIUM', 'LOW']);
export const VALID_WORKFLOW_OWNER_GATES = new Set([
  'scope-routing',
  'decide-conflict',
  'peer-conflict',
  'recurring-finding',
  'staging-set',
  'pr-handling',
  // C176 (ADR-0063, amendment of 2026-11-09) — an autopilot critique that
  // ends at its subtask's critique cap with findings still open.
  'critique-cap',
  // ADR-0073 Decision 3 (ADR-0063, amendment of 2026-12-05) — an interactive
  // refine run at its pass budget with its completion predicate unmet. Read
  // here before any writer ships (ADR-0073 Decision 7, item 4).
  'refine-cap',
]);
// ADR-0073 Decisions 3 and 7 — the gates only a dedicated writer sets and
// clears: `refine-cap`, which refine's own writer records with the refine
// run it caps and clears with one of its three exits (a later slice of
// ADR-0073 adds it). Every generic writer refuses them: awaiting-owner-set,
// finish-verb --owner-gate (through appendPhase's ownerGate, which refuses
// them too) and awaiting-owner-clear. A reader accepts them like any gate.
export const DEDICATED_WRITER_OWNER_GATES = new Set(['refine-cap']);
// ADR-0067 Decision 8 — the conflict gates: a synthesis verdict of conflict
// in decide (decide-conflict) or in critique and investigate (peer-conflict).
// Only these record the run id of that synthesis, `awaiting_owner_run_id`,
// which binds the consensus task file the verb wrote to its gate.
export const CONFLICT_OWNER_GATES = new Set(['decide-conflict', 'peer-conflict']);
// A run id as a gate records it and a task file's name carries it: the
// peer-runner's alphabet without `:` and without `.`, so that the live name
// `<workflow-id>.<run-id>.md` and the retired `<workflow-id>.<run-id>.resolved.md`
// can never name the same file (a run id `r.resolved` would).
const AWAITING_OWNER_RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export function isSafeConsensusRunId(runId) {
  return typeof runId === 'string' && AWAITING_OWNER_RUN_ID_RE.test(runId);
}
// A pointer is a repo-relative `path#anchor`, never free text: this fixes the
// charset (no whitespace) and the shape. validateAwaitingOwnerPointer also
// refuses a leading `/` and any `..`.
const AWAITING_OWNER_POINTER_RE = /^[A-Za-z0-9._/-]+#[A-Za-z0-9._/-]+$/;

// ADR-0063 §0.2 env contract — AGENTIC_AUTOPILOT names an autopilot run only
// when it holds a well-formed run id, so an empty or accidental global export
// cannot flip a gate. Each plugin carries its own copy of this predicate (no
// cross-plugin import, ADR-0010 §5), held equal by
// tests/plugin-shape/test-autopilot-enum-parity.mjs. Here it only tells a
// command that the variable is ignored (autopilotMode).
/**
 * Whether the environment names an autopilot run in any form (any non-empty
 * AGENTIC_AUTOPILOT): what the interactive continuation level is read with
 * (resolveContinuationLevel's `autopilot`), so a malformed value reads off too.
 */
export function autopilotNamed(env = process.env) {
  return typeof env?.AGENTIC_AUTOPILOT === 'string' && env.AGENTIC_AUTOPILOT !== '';
}

export function isAutopilotRun(env = process.env) {
  return /^autopilot-\d{8}T\d{6}Z-[0-9a-f]{6}$/.test(env?.AGENTIC_AUTOPILOT ?? '');
}

/**
 * ADR-0066 Decision 3's activation rule: autopilot behavior only when
 * AGENTIC_AUTOPILOT names a run AND the persona has dispatch_target on AND the
 * host is Claude (autopilot is Claude-only, ADR-0063 D9). Otherwise a named
 * run is reported as ignored and every surface runs interactively: with
 * dispatch_target off the persona is no autopilot subject, and on Codex the
 * autopilot rules do not apply. The variable is still inherited by the
 * processes this one starts (the peer runner's companion, the handoff
 * sidecar); none of them acts on it.
 */
export function autopilotMode({ env = process.env, host = 'claude' } = {}) {
  const named = isAutopilotRun(env);
  if (named && capabilityOn('dispatch_target') && host === 'claude') {
    return { active: true, host, ignored: false, reason: null };
  }
  let why = null;
  if (named) {
    why = capabilityOn('dispatch_target')
      ? `autopilot mode is Claude-only (ADR-0063 D9), and this command runs on ${host}`
      : `${personaName()} is not an autopilot dispatch target (dispatch_target off, ADR-0066 Decision 3)`;
  }
  return {
    active: false,
    host,
    ignored: named,
    reason: named ? `AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT} is ignored: ${why}; this command runs interactively.` : null,
  };
}

// The owner gates a persona can set (ADR-0066 Decision 3, PC2b DD2): the four
// whose resolving surface every persona has, and the three that belong to a
// capability — staging-set to commit_surface (the commit confirms the staging
// set), pr-handling to dispatch_target (an autopilot step stops before an
// outward action), critique-cap to dispatch_target (C176: only an autopilot
// subject has a critique cap). A reader accepts every gate; a generic setter
// accepts only these and the gates of no capability, never one of
// DEDICATED_WRITER_OWNER_GATES.
const CAPABILITY_OWNER_GATES = Object.freeze({
  'staging-set': 'commit_surface',
  'pr-handling': 'dispatch_target',
  'critique-cap': 'dispatch_target',
});

// -----------------------------------------------------------------------------
// C176 (ADR-0063, amendment of 2026-11-09) — the critique cap of a subtask.
// `critique_rounds` counts the critique syntheses a finish-verb recorded, once
// per critique run: `critique_rounds_entry` is the run identity last counted
// (the critique-run markers of the body, lib/review-scope.mjs critiqueEntries,
// plus one for a workflow created by the critique verb). A finalize run again
// counts nothing more; a critique stopped before its finish-verb counts
// nothing; a critique whose peer attempt failed counts nothing
// (critiqueAttemptFailed). Only a finish-verb under an autopilot run counts:
// an interactive critique is never a round, so a workflow the owner drives
// alone never reaches the cap, its peer-conflict clears included.
// `critique_round_limit` is absolute, the default when absent; an owner's
// grant raises it relative to the count, never below the limit it holds. The
// keys are dispatch_target's: only an autopilot subject has a cap, and only an
// autopilot run enforces it.
export const CRITIQUE_CAP_DEFAULT = 3;
const CRITIQUE_ROUND_KEYS = Object.freeze(['critique_rounds', 'critique_rounds_entry', 'critique_round_limit']);

function critiqueRunIdentity(frontmatter, body) {
  const created = String(frontmatter.workflow_id ?? '').startsWith('critique-') ? 1 : 0;
  return critiqueEntries(body) + created;
}

// The outcomes of a launched review that are a synthesis of the peer's
// answer; any other outcome of a launched run (failed, malformed, degraded,
// unavailable, superseded) is a failed peer attempt.
const SYNTHESIZED_REVIEW_OUTCOMES = new Set(['passed', 'concerns', 'conflict']);

/**
 * C176 — whether the critique run in progress is a failed peer attempt, which
 * counts no round. A critique's finalize settles its review attempt (the
 * block's first write) before finish-verb counts (its last), so the critique
 * attempt closed last is this run's: the latest `recorded_at`, a tie going to
 * the later entry. Never the last entry alone: an attempt keeps the place it
 * was registered at when it closes, so a run registered before another and
 * finalized after it would read the other's outcome. A launched run (it has a
 * run id) closed with an outcome that is no synthesis is a failure. A
 * critique that launched no peer, by design or for want of one (skipped,
 * unavailable with no run), is a local synthesis and counts; so is a workflow
 * with no closed attempt recorded, or a record this reader cannot use.
 */
function critiqueAttemptFailed(frontmatter, identity) {
  // ADR-0072 groundwork — when this critique run recorded where its attempts
  // begin (beginCritiqueOutcome), its attempt is the one its outcome binds:
  // the last closed critique attempt listed after that point, by place, so
  // the count and the outcome judge the same attempt.
  const outcome = decodeCritiqueOutcome(frontmatter[CRITIQUE_OUTCOME_KEY]);
  if (outcome.state === 'ok' && outcome.doc.run === identity && outcome.doc.since !== null) {
    const run = critiqueRunAttempts(frontmatter, outcome.doc.since);
    if (run !== null) {
      const last = run.filter((a) => a.state === 'closed').at(-1);
      return last !== undefined && typeof last.run_id === 'string' && !SYNTHESIZED_REVIEW_OUTCOMES.has(last.outcome);
    }
  }
  const { doc } = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]);
  let latest;
  for (const a of doc?.attempts ?? []) {
    if (a?.phase !== 'critique' || a.state !== 'closed') continue;
    if (latest === undefined || String(a.recorded_at ?? '') >= String(latest.recorded_at ?? '')) latest = a;
  }
  return latest !== undefined && typeof latest.run_id === 'string'
    && !SYNTHESIZED_REVIEW_OUTCOMES.has(latest.outcome);
}

/**
 * Where the workflow stands against its critique cap: the rounds counted, the
 * run identity last counted, the limit, whether the critique run now in
 * progress is still to be counted (`pending`), the rounds once it is
 * (`rounds_after`), and whether that reaches the limit (`at_cap`). Only a
 * workflow whose verb is critique has a run to count. A run whose peer
 * attempt failed is not pending, unless `assumeCounted`: a check made before
 * the finalize settles the run (critique-cap-check, verify-request-check,
 * critique-scope) cannot see its outcome yet, and takes the run as counted,
 * so it never lets through a next step the last write would refuse.
 */
export function critiqueRounds(frontmatter, body, { assumeCounted = false } = {}) {
  const rounds = frontmatter.critique_rounds ?? 0;
  const entry = frontmatter.critique_rounds_entry ?? 0;
  const limit = frontmatter.critique_round_limit ?? CRITIQUE_CAP_DEFAULT;
  const critique = frontmatter.verb === 'critique';
  const identity = critique ? critiqueRunIdentity(frontmatter, body) : 0;
  const pending = critique && identity > entry && (assumeCounted || !critiqueAttemptFailed(frontmatter, identity));
  const after = rounds + (pending ? 1 : 0);
  return { critique, rounds, entry, limit, identity, pending, rounds_after: after, at_cap: critique && after >= limit };
}

// Count the critique run in progress, once, in the caller's locked write,
// under an autopilot run only. There the cap is judged again, on the state
// the write holds (`cap`: `{ env, host, nextStep, verifyRequest }`), so a
// writer between finish-verb's early check and this write cannot carry a
// round past the cap.
function countCritiqueRound(frontmatter, body, cap) {
  if (cap === undefined || !autopilotMode({ env: cap.env, host: cap.host }).active) return false;
  const refusal = critiqueCapRefusal(frontmatter, body, { ...cap, autopilot: true });
  if (refusal !== null) throw new Error(refusal);
  if (!capabilityOn('dispatch_target')) return false;
  const r = critiqueRounds(frontmatter, body);
  if (!r.pending) return false;
  frontmatter.critique_rounds = r.rounds + 1;
  frontmatter.critique_rounds_entry = r.identity;
  return true;
}

// Whether a next step (or a verify request's on_pass) goes on past the
// critique: any verb does (refine, compose, a critique again), so at the cap
// only commit, done and an owner gate end the loop.
function continuesCritiqueLoop(nextStep, verifyRequest) {
  const step = nextStep?.kind === 'verify' ? verifyRequest?.on_pass : nextStep;
  return step?.kind === 'verb';
}

/**
 * ADR-0072 Decision 2 — what the findings at the cap decide, the one rule the
 * autopilot refusal (critiqueCapRefusal) and the interactive disposition
 * (critique-cap-dispose, ADR-0074 Decision 4, item 1) share: `unjudged` (no
 * findings were read), `vouches-nothing` (the attempt reviewed nothing a
 * record vouches for), `run-pending` (the run's outcome is not known yet),
 * `unknown` (no findings it can read), `gate` (a CRITICAL or a protected
 * finding is open, which only the owner's critique-cap gate ends), `defer`
 * (a MAJOR is still open, deferred at the cap first) or `proceed`.
 */
export function capFindingsDecision(findings) {
  if (findings === undefined) return { kind: 'unjudged' };
  if (!findings.known && (findings.reason === 'outcome-unreviewed' || findings.reason === 'outcome-peer-failed')) return { kind: 'vouches-nothing', reason: findings.reason };
  if (!findings.known && (findings.reason === 'run-not-ended' || findings.reason === 'run-unreadable')) return { kind: 'run-pending', reason: findings.reason };
  if (!findings.known) return { kind: 'unknown', reason: findings.reason };
  if (findings.open_critical > 0 || findings.protected.length > 0) return { kind: 'gate', open_critical: findings.open_critical, protected: findings.protected };
  if (findings.open_major > 0) return { kind: 'defer', open_major: findings.open_major };
  return { kind: 'proceed' };
}

const CAP_EXITS = 'End it with the owner gate critique-cap (OWNER_GATE=critique-cap, the next step owner-decision), ' +
  'or, when no CRITICAL, recurring, peer-contested, veto or reopened-limit finding is open, defer every open MAJOR as a known limit at the cap ' +
  'and end with commit (ADR-0072 Decision 2, C176)';

/**
 * C176, ADR-0072 Decision 2 — the refusal a critique at its cap meets under an
 * autopilot run, or null. Interactively the cap is never enforced, and an
 * owner gate always ends the loop (the gate takes precedence).
 *
 * - A next step that would start another round (a verb, or a verify request
 *   whose `on_pass` is one) is refused.
 * - A next step that ends the loop (commit, done, or a verify request whose
 *   `on_pass` is one of them) is judged on `findings` (lib/critique-outcome.mjs
 *   capFindings): refused when they are not known, when a CRITICAL or a
 *   protected finding (recurring, peer-contested, veto) is open, which only
 *   the owner's critique-cap gate ends, or when a MAJOR is still open, which
 *   the critique defers at the cap first. `findings` undefined skips this
 *   part: a check that runs before the findings can be read (finish-verb's
 *   early check) leaves it to the locked write, which judges it.
 *
 * `assumeCounted`: a check made before the run is settled (critiqueRounds).
 */
export function critiqueCapRefusal(frontmatter, body, { nextStep, verifyRequest, autopilot, assumeCounted = false, findings }) {
  if (!autopilot || !capabilityOn('dispatch_target')) return null;
  const r = critiqueRounds(frontmatter, body, { assumeCounted });
  if (!r.at_cap || nextStep === undefined || nextStep.kind === 'owner-decision') return null;
  const where = `this critique is round ${r.rounds_after} of the subtask's critique cap ${r.limit}`;
  if (continuesCritiqueLoop(nextStep, verifyRequest)) {
    const step = nextStep.kind === 'verify' ? `verify, then ${verifyRequest.on_pass.verb}` : nextStep.verb;
    return `refused under autopilot: ${where}, and its next step (${step}) would start another round. ${CAP_EXITS}`;
  }
  const decision = capFindingsDecision(findings);
  if (decision.kind === 'unjudged') return null;
  const step = nextStep.kind === 'verify' ? `verify, then ${verifyRequest?.on_pass?.kind}` : nextStep.kind;
  if (decision.kind === 'vouches-nothing') {
    // C2-F2 — no deferral makes such an attempt end the loop: it reviewed
    // nothing a record vouches for, whatever the findings file says.
    const failed = findings.reason === 'outcome-peer-failed';
    const what = failed
      ? 'its peer run failed (or its answer was empty)'
      : 'it launched no peer run for a reason other than local-only (an unavailable peer, a privacy gate, a skip)';
    return `refused under autopilot: ${where}, and its next step (${step}) ends the loop on a review that vouches for nothing (${findings.reason}): ${what}. ` +
      'Deferring findings does not change that. End it with the owner gate critique-cap (OWNER_GATE=critique-cap, the next step ' +
      'owner-decision, the findings under ### Critique cap reached in the note), or, when the peer can review now, dispatch the review ' +
      `again${failed ? ' once this run is settled (peer-runner.mjs settle --run-id)' : ''} and finalize the new run from a fresh TEXT_DIR ` +
      '(for a document, run critique-scope again before the dispatch and critique-close on the new generation after it) ' +
      '(ADR-0072 Decision 2, C176)';
  }
  if (decision.kind === 'run-pending') {
    return `refused under autopilot: ${where}, and the peer run this block settles ${findings.reason === 'run-not-ended' ? 'has not ended' : 'has a handle that cannot be read as its own'} ` +
      `(${findings.reason}), so its outcome is not known yet: collect the run first (its notification, or peer-runner.mjs status), then run this block again (ADR-0072 Decision 2, C176)`;
  }
  if (decision.kind === 'unknown') {
    return `refused under autopilot: ${where}, and its next step (${step}) ends the loop with no findings it can read ` +
      `(${findings.reason}: the critique-findings.json a code deliverable's finalize writes, or the review ledger this critique closed). ` +
      `At the cap a critique ends the loop only on recorded findings. ${CAP_EXITS}`;
  }
  if (decision.kind === 'gate') {
    const what = [
      ...(findings.open_critical > 0 ? [`${findings.open_critical} CRITICAL`] : []),
      ...(findings.protected.length > 0 ? [`protected ${findings.protected.join(', ')} (recurring, peer-contested, veto or a reopened known limit)`] : []),
    ].join(' and ');
    return `refused under autopilot: ${where}, and it leaves open ${what}, which is never deferred: ` +
      'end it with the owner gate critique-cap (OWNER_GATE=critique-cap, the next step owner-decision), whose exits are the owner\'s ' +
      '(--grant-critique-rounds, or acceptance as known limits) (ADR-0072 Decision 2, item 2)';
  }
  if (decision.kind === 'defer') {
    return `refused under autopilot: ${where}, and ${findings.open_major} MAJOR finding(s) are still open: at the cap every open MAJOR ` +
      'is deferred as a known limit, whatever its path, with its severity kept (state deferred with its one-line limit in ' +
      'critique-findings.json and under ### Known limits (deferred) in the note; for a document, critique-close at the cap defers them ' +
      'in the review ledger), then the critique ends with commit (ADR-0072 Decision 2, item 1)';
  }
  return null;
}

/**
 * ADR-0072 Decision 2 — the findings the cap decision reads in a locked
 * write, after the outcome was recorded: the stored outcome, when it is this
 * critique run's and recorded, for the counts; the staged findings file (a
 * code deliverable) or the review ledger (a document) for the protected
 * findings. Anything else is not known, which the decision fails closed on.
 */
function capFindingsOf(frontmatter, body, { input, ledger, outcome }) {
  const unknown = (reason) => ({ known: false, reason, open_critical: null, open_major: null, protected: [] });
  // `outcome`: the document the preflight projects (critiqueCapCheck), which
  // stands for the one the last write will record; else the stored one.
  let doc = outcome;
  if (doc === undefined) {
    const decoded = decodeCritiqueOutcome(frontmatter[CRITIQUE_OUTCOME_KEY]);
    if (decoded.state !== 'ok') return unknown(`outcome-${decoded.state}`);
    doc = decoded.doc;
  }
  if (doc === null) return unknown('outcome-none');
  if (doc.run !== critiqueRunIdentity(frontmatter, body)) return unknown('outcome-stale');
  if (doc.status !== 'recorded') return unknown(`outcome-${doc.status}`);
  // The ids the record protects (C2-F1): those the findings file flagged, and
  // those an earlier critique did, still protected while open.
  const from = doc.source === 'findings'
    ? (input?.findings ? capFindings({ findings: input.findings, protectedIds: guardedIds(doc.protected) }) : unknown('findings-not-given'))
    : capFindings({ ledger: ledger?.state === 'ok' ? ledger.ledger : null, entries: critiqueEntries(body) });
  if (!from.known) return from;
  // The counts are the record's, the one the driver and the landing read, and
  // never fewer than the source shows now: a replay that kept an older record
  // cannot hide a finding the source holds open.
  return {
    ...from,
    open_critical: Math.max(doc.open_critical, from.open_critical),
    open_major: Math.max(doc.open_major, from.open_major),
  };
}

// In the caller's locked write, after recordCritiqueOutcome: the cap decided
// on the outcome just recorded (ADR-0072 Decision 2). A refusal throws, so
// the write is never made. A next step that ends the loop is judged with the
// run taken as counted, as in the checks before settle (critiqueRounds
// `assumeCounted`): a critique at its cap whose peer failed counts no round,
// but its outcome is not recorded, so it cannot end the loop on a commit, and
// its close may already have deferred findings at the cap that no record
// holds (C1-F3). Once counted in this write, a run is not pending, so the flag
// changes nothing else.
async function assertCapFindings(workflowPath, frontmatter, body, { env, host, nextStep, verifyRequest, input, repoRoot }) {
  if (!autopilotMode({ env, host }).active || !capabilityOn('dispatch_target')) return;
  if (!critiqueRounds(frontmatter, body).critique) return;
  const ledger = await critiqueOutcomeLedger(workflowPath, frontmatter);
  const findings = capFindingsOf(frontmatter, body, { input, ledger });
  // A next step that goes on past the critique is judged on the count as it
  // stands (countCritiqueRound did): a round whose peer failed is no round
  // (C176), so another critique of it may follow.
  const loopEnds = !continuesCritiqueLoop(nextStep, verifyRequest);
  const refusal = critiqueCapRefusal(frontmatter, body, { nextStep, verifyRequest, autopilot: true, assumeCounted: loopEnds, findings });
  if (refusal !== null) throw new Error(refusal);
  // ADR-0073 Decision 5 item 1 — critique-cap-check's known-limits stop,
  // judged again in the locked write (verify #1): a step that ends the loop
  // is refused while the reconcile would stop for the owner, whatever ran
  // between that check and this write. Given the checkout (finish-verb's).
  if (repoRoot !== undefined && loopEnds && nextStep?.kind !== 'owner-decision') {
    const gate = await knownLimitsGateRefusal({ workflowPath, repoRoot, env });
    if (gate !== null) throw new Error(gate);
  }
}

/**
 * Read-only: the cap check a critique's finalize runs before its first write,
 * settle. The run is not settled yet, so it is taken as counted
 * (critiqueRounds `assumeCounted`), as the locked write takes it.
 *
 * With `settle` (the run id the finalize settles, '' for none, with the no-run
 * attempt's key, type and reason), the findings are judged as the last write
 * will judge them, from one projection: the outcome projectCritiqueOutcome
 * records for that attempt, its status and its binding to the review ledger
 * included, with the findings file (`findingsBytes`, a code deliverable) or
 * the ledger this critique closed (a document) for the protected findings
 * (capFindingsOf, C1-F1). Without it (an older runbook) the file or the
 * ledger alone. `findingsBytes` undefined (no `--findings-file`) judges only
 * whether the next step starts another round.
 */
export async function critiqueCapCheck({ workflowPath, host = 'claude', nextStep, verifyRequest, findingsBytes, settle, env = process.env, repoRoot = undefined }) {
  validateHost(host);
  const { frontmatter, body } = await readWorkflow(workflowPath);
  const autopilot = autopilotMode({ env, host }).active;
  const r = critiqueRounds(frontmatter, body, { assumeCounted: true });
  let findings;
  // The findings are read only where the decision reads them: under an
  // enforced autopilot run, at the cap, for a next step that ends the loop.
  // Elsewhere a findings file is critique-outcome-check's to judge, after that
  // check registered the attempt (C2-F2), so this check never refuses it.
  const judged = autopilot && capabilityOn('dispatch_target') && r.at_cap && nextStep !== undefined
    && nextStep.kind !== 'owner-decision' && !continuesCritiqueLoop(nextStep, verifyRequest);
  if (findingsBytes !== undefined && judged) {
    const ledger = await critiqueOutcomeLedger(workflowPath, frontmatter);
    if (settle !== undefined && r.critique) {
      let settledAttemptId;
      if (settle.runId === '' && typeof settle.attemptKey === 'string' && settle.attemptKey !== '') {
        if (!isReviewType(settle.attemptType)) throw new Error(`--settled-attempt-type ${JSON.stringify(settle.attemptType)} is not a review type`);
        settledAttemptId = noRunAttemptId(workflowPath, 'critique', settle.attemptType, settle.attemptKey);
      }
      const input = await critiqueOutcomeInput(workflowPath, {
        findingsBytes, settledRunId: settle.runId, settledAttemptId,
        noRunReason: settle.runId === '' ? settle.noRunReason : undefined,
      }) ?? {};
      // A launched run's outcome as settle will record it, from its ledger
      // (C1-F1): a run that failed is refused here, before settle, and so is
      // one settle cannot record as it is (not ended, or unreadable), which
      // ends the loop on nothing known.
      const runOutcome = typeof settle.runId === 'string' && settle.runId !== ''
        ? await settledRunOutcome(workflowPath, settle.runId, settle.verdict) : null;
      if (runOutcome?.pending !== undefined) {
        findings = { known: false, reason: runOutcome.pending, open_critical: null, open_major: null, protected: [] };
      } else {
        if (runOutcome !== null) input.runOutcome = runOutcome;
        const out = projectCritiqueOutcome(frontmatter, body, { input, ledger, env, assumeSettled: true });
        // A rerun the projection leaves as it is (unchanged, kept) is judged on
        // the stored record, as the last write judges it.
        findings = capFindingsOf(frontmatter, body, { input, ledger, outcome: out.doc ?? undefined });
      }
    } else if (findingsBytes !== null) {
      const stored = decodeCritiqueOutcome(frontmatter[CRITIQUE_OUTCOME_KEY]);
      // An `open` mark of an earlier critique run's record reads `was-open`
      // (C4-F2): that finding listed open again recurred.
      const storedSameRun = stored.state === 'ok' && r.critique && stored.doc.run === critiqueRunIdentity(frontmatter, body);
      findings = capFindings({ findings: parseCritiqueFindings(findingsBytes), protectedIds: stored.state === 'ok' ? guardedIds(carryPriorMarks(stored.doc.protected, storedSameRun)) : [] });
    } else {
      findings = capFindings({ ledger: ledger.state === 'ok' ? ledger.ledger : null, entries: critiqueEntries(body) });
    }
  }
  let refusal = nextStep === undefined ? null : critiqueCapRefusal(frontmatter, body, { nextStep, verifyRequest, autopilot, assumeCounted: true, findings });
  // ADR-0073 Decision 5 item 1 (#2) — under an autopilot run, a step that
  // ends the loop is refused while the reconcile after the close would stop
  // for the owner, judged by the same read (outstandingLimits): a finalize
  // run again after a crash never ends the critique past it. Given the
  // checkout (`repoRoot`), the runbook's.
  if (refusal === null && autopilot && capabilityOn('dispatch_target') && repoRoot !== undefined && nextStep !== undefined
    && nextStep.kind !== 'owner-decision' && !continuesCritiqueLoop(nextStep, verifyRequest)) {
    refusal = await knownLimitsGateRefusal({ workflowPath, repoRoot, env });
  }
  // ADR-0074 Decision 4, item 1 — the interactive count as it stands, which
  // a continuation check reads (an unreadable count reads at_cap, a stop).
  const interactive = interactiveCapState(frontmatter);
  return {
    rounds: r.rounds, rounds_after: r.rounds_after, limit: r.limit, at_cap: r.at_cap,
    enforced: autopilot && capabilityOn('dispatch_target'), refusal,
    ...(findings === undefined ? {} : { findings }),
    interactive: { state: interactive.state, rounds: interactive.rounds, limit: interactive.limit, at_cap: interactive.at_cap },
  };
}

// The body with its fenced code blocks left out (CRLF read as LF): a line
// quoted in an example is no note.
function unfencedBody(body) {
  const out = [];
  let fence = null;
  let held = [];
  for (const line of String(body).replace(/\r\n/g, '\n').split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence === null && m) { fence = m[1]; held = [line]; }
    else if (fence !== null && m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) fence = null;
    else if (fence === null) out.push(line);
    else held.push(line);
  }
  // A fence never closed (a note cut short) hides nothing after it: the
  // notes appended later are read as written.
  if (fence !== null) out.push(...held);
  return out.join('\n');
}

/**
 * ADR-0074 Decision 4, item 1 (B1) — ADR-0072 Decision 2's rule at the
 * interactive critique cap, the one writer that applies it with continuation
 * on. After a critique's settle it judges the critique attempt that settle
 * closed, named by the caller (`settledRunId`, or `attemptId` for a no-run
 * attempt) and still the critique attempt listed last, on its findings: the
 * findings file a code deliverable's runbook wrote (`findingsBytes`), or
 * else the review ledger generation this attempt closed. At the cap of the
 * workflow's interactive count (critique_rounds_interactive):
 *
 * - a CRITICAL, or a recurring, peer-contested or veto finding open: sets the
 *   critique-cap owner gate, with a note naming them (`gate`);
 * - a MAJOR still open: refused, nothing written; each open MAJOR is
 *   deferred at the cap first (the findings file, or the ledger's close);
 * - nothing open that blocks: records the critique's outcome, its findings
 *   deferred at the cap included, where Phase 7 and the landing read the
 *   known limits (critique_outcome, dispatch_target's; with it off the
 *   persona has no commit, and the note lists them) (`deferred`);
 * - a synthesis `conflict`: writes nothing, its consensus route stands
 *   (`conflict`), with its peer-conflict gate pending or no gate.
 *
 * Below the cap, a persona with dispatch_target on records the round's
 * outcome (no note), so a finding a findings file flagged, or a CRITICAL it
 * listed, stays protected in the rounds after (C2-F1, C3-F1); one with it off
 * writes nothing (`below-cap`). An attempt that reviewed nothing a record
 * may stand on (critiqueAttemptVouches: a failed or empty peer run, a no-run
 * attempt for any reason but local-only) records nothing below the cap and is
 * refused at it. The same attempt's outcome recorded again writes nothing
 * (`already`; with dispatch_target off, the note naming the attempt at the
 * head of its section already written); another findings file for it is
 * refused, by the digest its record or its note holds. With
 * continuation off (the level of `repoRoot`, which must be a checkout of the
 * workflow's branch holding it, read before the lock) it writes nothing
 * (`off`). An unreadable count, a findings file it cannot read, or findings it
 * cannot judge at the cap stop it with nothing written. Refused under a named
 * autopilot run, whose own cap decides there. The verbs' runbooks call it from
 * ADR-0074's W1a and W1b on.
 */
export async function disposeInteractiveCap({
  workflowPath,
  repoRoot,
  host = 'claude',
  findingsBytes,
  settledRunId,
  attemptId,
  env = process.env,
  now = new Date(),
  resolveLevel = resolveContinuationLevel,
}) {
  validateHost(host);
  const refuse = (why) => new Error(`critique-cap-dispose: ${why} Nothing was written.`);
  // Only an autopilot run this persona and host act on refuses: an inherited
  // variable a persona or host ignores (ADR-0066 Decision 3, ADR-0063 D9)
  // leaves the command interactive, and its interactive cap decides.
  const underRun = autopilotMode({ env, host }).active;
  if (underRun) {
    throw refuse('refused under an autopilot run, where the autopilot critique cap decides (ADR-0072 Decision 2).');
  }
  if (typeof repoRoot !== 'string' || repoRoot === '') throw refuse('--repo-root, the workflow\'s checkout, is required.');
  const launched = typeof settledRunId === 'string' && settledRunId !== '';
  const noRun = typeof attemptId === 'string' && attemptId !== '';
  if (launched === noRun) throw refuse('name the critique attempt its settle closed: --settled-run-id <run id> for a launched review, or --attempt-id <id> for a no-run one, not both.');
  if (!isReviewAttemptId(launched ? settledRunId : attemptId)) throw refuse(`${JSON.stringify(launched ? settledRunId : attemptId)} is not an attempt id.`);
  const checkout = resolvePath(repoRoot);
  // The level is the workflow's own checkout's: one that does not hold this
  // workflow decides nothing for it.
  // Compared as real paths, so a link's spelling of either (macOS /tmp and
  // /private/tmp) names the same file.
  const real = (p) => { try { return realpathSync(p); } catch { return resolvePath(p); } };
  // A listed file is taken where it lies (its directory's real path), never
  // through a link of its own: a link in a checkout's workflow home to
  // another checkout's workflow makes the first checkout hold nothing.
  const inPlace = (p) => join(real(dirname(resolvePath(p))), basename(p));
  if (!(await listWorkflowFiles(checkout)).map(inPlace).includes(real(workflowPath))) {
    throw refuse(`${checkout} is not a checkout whose workflow homes hold ${workflowPath}.`);
  }
  // The lock, the write and the ledger beside it all take the real path.
  workflowPath = real(workflowPath);
  const level = await resolveLevel({ repoRoot: checkout, autopilot: autopilotNamed(env), env });
  if (!continuationOn(level.level)) return { workflowPath, disposition: 'off', level: level.level, reason: level.reason ?? null };
  let parsed = null;
  if (findingsBytes !== undefined && findingsBytes !== null) {
    try {
      parsed = parseCritiqueFindings(findingsBytes);
    } catch (err) {
      if (err instanceof CritiqueOutcomeError) throw refuse(`${err.message}.`);
      throw err;
    }
  }
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    const expected = frontmatter.git_baseline?.branch;
    // A branch git cannot tell (null) is not the workflow's: it fails closed.
    if (typeof expected === 'string' && expected !== '') {
      // As settle's commit compares it (currentGitBranch, '' when detached or
      // when git cannot tell).
      const branch = currentGitBranch(checkout);
      if (branch !== expected) throw refuse(`the checkout ${checkout} is on ${branch || 'a detached HEAD or no branch git can tell'}, not the workflow's branch ${expected}.`);
    }
    const cap = interactiveCapState(frontmatter);
    if (cap.state === 'unreadable') {
      throw refuse(`the interactive critique count cannot be read (${cap.diagnostic}); it reads as a stop, and the owner decides.`);
    }
    const counts = { rounds: cap.rounds, limit: cap.limit };
    const recordable = capabilityOn('dispatch_target');
    const done = (disposition, extra = {}) => ({ workflowPath, disposition, level: level.level, ...counts, ...extra });
    if (!cap.at_cap && !recordable) return done('below-cap', { recorded: false });
    if (frontmatter.verb !== 'critique') throw refuse(`only a critique judges its cap; this workflow's verb is ${frontmatter.verb}.`);
    const attempts = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]);
    const latest = latestCritiqueAttempt(frontmatter);
    if (latest === undefined || (attempts.state !== 'ok' && attempts.state !== 'absent')) throw refuse('the review attempts cannot be read.');
    const target = launched ? settledRunId : attemptId;
    const isTarget = latest !== null && (launched ? latest.run_id === settledRunId : latest.id === attemptId && typeof latest.run_id !== 'string');
    if (!isTarget) {
      throw refuse(`the critique attempt named (${target}) is not the critique attempt listed last (${latest?.id ?? 'none'}): settle it first, or a later attempt was registered since and this call is stale.`);
    }
    if (latest.state !== 'closed') throw refuse(`the critique attempt ${latest.id} is not closed; settle its run first (peer-runner.mjs settle), then run this again.`);
    const pending = Array.isArray(frontmatter.pending_ensemble) ? frontmatter.pending_ensemble : [];
    if (pending.some((e) => e?.phase === 'critique' && e.run_id !== latest.run_id)) throw refuse('another critique run is pending; settle it first.');
    // The gate this attempt set stands: nothing more is written.
    if (cap.at_cap && frontmatter.awaiting_owner_gate === 'critique-cap') return done('gate', { attempt: latest.id, already: true });
    // A synthesis conflict keeps its consensus route (ADR-0067 Decision 8),
    // its peer-conflict gate pending or not (C1-F9); another owner gate is
    // resolved first.
    const gatePending = frontmatter.awaiting_owner_gate;
    if (latest.outcome === 'conflict' && (gatePending === undefined || gatePending === 'peer-conflict')) return done(cap.at_cap ? 'conflict' : 'below-cap', { attempt: latest.id, recorded: false });
    if (frontmatter.awaiting_owner_gate !== undefined) throw refuse(`the owner gate ${frontmatter.awaiting_owner_gate} is pending; resolve it first.`);
    // An attempt that reviewed nothing a record may stand on (a peer run that
    // failed or answered nothing, a no-run attempt for any reason but
    // local-only) is no review the reader would take (critiqueAttemptVouches,
    // C1-F1): below the cap nothing is recorded; at the cap it is refused, as
    // the autopilot cap refuses it (vouches-nothing).
    if (!critiqueAttemptVouches(latest)) {
      const why = typeof latest.run_id === 'string' ? `its peer run ended ${latest.outcome}` : `it launched no peer run (${latest.reason ?? latest.outcome})`;
      if (!cap.at_cap) return done('below-cap', { attempt: latest.id, recorded: false, reason: 'unreviewed' });
      throw refuse(`the critique is at its interactive cap (${cap.rounds} of ${cap.limit} counted rounds), and the critique attempt ${latest.id} reviewed nothing a record vouches for: ${why}. ` +
        'Deferring findings does not change that: dispatch the review again and settle it, or set the owner gate critique-cap with the findings under ### Critique cap reached (ADR-0072 Decision 2).');
    }
    const identity = critiqueRunIdentity(frontmatter, body);
    const stored = decodeCritiqueOutcome(frontmatter[CRITIQUE_OUTCOME_KEY]);
    if (stored.state === 'later-version' || stored.state === 'unreadable') {
      throw refuse(`the critique outcome this workflow holds cannot be read by this version (${stored.diagnostic ?? stored.state}); it is not replaced.`);
    }
    const prior = stored.state === 'ok' ? stored.doc : null;
    // This attempt's outcome already recorded (a retry of this call): the
    // same source writes nothing, another findings file is refused.
    if (prior !== null && prior.status === 'recorded' && prior.review_attempt === latest.id) {
      if (prior.source === 'findings' && parsed !== null && parsed.digest !== prior.findings_digest) {
        throw refuse(`the critique attempt ${latest.id}'s outcome is already recorded from another findings file (sha256 ${prior.findings_digest}).`);
      }
      // The gate's write records the outcome too: its note names the attempt.
      const gated = `\n${unfencedBody(body)}`.includes(`\n### Critique cap reached\n\nCritique attempt ${latest.id} judged at the interactive cap.\n`);
      return done(gated ? 'gate' : cap.at_cap ? 'deferred' : 'below-cap', { attempt: latest.id, already: true, recorded: true, ...(gated ? { resolved: frontmatter.awaiting_owner_gate === undefined } : {}) });
    }
    // A persona with no record (dispatch_target off) keeps its disposition in
    // the note alone, which names the findings file's digest as the record
    // does: the note for this attempt, at the head of its own section, is the
    // same call again; another findings file is refused (C1-F6).
    const disposedLine = `Critique attempt ${latest.id} disposed at the interactive cap${parsed !== null ? ` (findings sha256 ${parsed.digest})` : ''}.`;
    if (!recordable) {
      const head = `### Critique cap: known limits recorded\n\nCritique attempt ${latest.id} disposed at the interactive cap`;
      const lf = `\n${unfencedBody(body)}`;
      const at = lf.indexOf(`\n${head}`);
      if (at !== -1) {
        const rest = lf.slice(at + 1 + head.length).split('\n')[0];
        const digest = /^ \(findings sha256 ([0-9a-f]{64})\)\.$/.exec(rest)?.[1] ?? null;
        if (rest !== '.' && digest === null) throw refuse(`the note for the critique attempt ${latest.id} cannot be read; it is not written again.`);
        if (digest !== null && parsed !== null && parsed.digest !== digest) {
          throw refuse(`the critique attempt ${latest.id} is already disposed from another findings file (sha256 ${digest}).`);
        }
        return done('deferred', { attempt: latest.id, already: true, recorded: false });
      }
    }
    const sameRun = prior !== null && prior.run === identity;
    const entries = critiqueEntries(body);
    const ledger = await critiqueOutcomeLedger(workflowPath, frontmatter);
    const gen = ledger.state === 'ok' ? ledger.ledger.generations.at(-1) : null;
    const ledgerThisCritique = gen !== null && gen?.critique_entries === entries;
    if (parsed !== null && ledgerThisCritique) {
      throw refuse(`a findings file was given, but this critique recorded its findings in the review ledger (ledger ${ledger.ledger.ledger_id}, generation ${gen.id}): a document's outcome is read from the ledger.`);
    }
    // An unreadable ledger may be this critique's, whatever file is given:
    // its findings cannot be told apart from a findings file's (fail closed).
    if (ledger.state === 'unreadable') throw refuse('the review ledger cannot be read; whether this critique recorded its findings there, and what they are, cannot be judged.');
    // The ledger generation must be this attempt's own: opened after the
    // critique attempt listed before it, and opened and closed around this
    // one's registration (ledgerGenerationOf).
    const all = attempts.doc?.attempts ?? [];
    const at = all.findIndex((a) => a.id === latest.id);
    const before = all.slice(0, Math.max(at, 0)).filter((a) => a?.phase === 'critique').at(-1);
    const boundLedger = parsed === null && ledgerThisCritique && ledgerGenerationOf(gen, latest, before === undefined ? [latest] : [before, latest]);
    const findings = parsed !== null
      ? capFindings({ findings: parsed, protectedIds: prior !== null ? guardedIds(carryPriorMarks(prior.protected, sameRun)) : [] })
      : capFindings({ ledger: boundLedger ? ledger.ledger : null, entries });
    const decision = capFindingsDecision(findings);
    const where = `the critique is at its interactive cap (${cap.rounds} of ${cap.limit} counted rounds)`;
    const unjudged = decision.kind === 'unknown' || decision.kind === 'vouches-nothing' || decision.kind === 'run-pending';
    if (!cap.at_cap && unjudged) return done('below-cap', { attempt: latest.id, recorded: false, reason: decision.reason });
    if (unjudged) {
      throw refuse(`${where}, and its findings cannot be judged (${decision.reason}): give the findings file a code deliverable's critique wrote (--findings-file), or close the review ledger's critique for a document in this attempt.`);
    }
    // The projection checks what an earlier round protected is accounted for
    // (a flagged finding left out, or restated plain), so it runs before the
    // gate too: a gate never stands on findings that dropped one.
    let projected;
    try {
      projected = parsed !== null
        ? projectFindings(parsed, { prior, round: cap.rounds, atCap: cap.at_cap, sameRun })
        : projectLedger(ledger.ledger, { entries, prior, round: cap.rounds, atCap: cap.at_cap });
    } catch (err) {
      if (err instanceof CritiqueOutcomeError) throw refuse(`${err.message}.`);
      throw err;
    }
    const nowIso = isoUtc(now);
    if (projected === null && !(cap.at_cap && decision.kind === 'gate')) throw refuse('the review ledger is not this critique\'s closed one, or holds a deferral whose known limit cannot be recorded.');
    const since = projected === null ? null : critiqueRunSince(frontmatter);
    if (projected !== null && since === null) throw refuse('where this critique\'s attempts begin cannot be told (an attempts document this version cannot read, or too many results with no attempt).');
    if (since !== null) since.after = at > 0 ? all[at - 1].id : null;
    const hash = (v) => typeof v === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v);
    const attemptTree = latest.tree && hash(latest.tree.worktree_tree)
      ? { head: hash(latest.tree.head) ? latest.tree.head : null, worktree_tree: latest.tree.worktree_tree } : null;
    const { protected: guarded, ledger: ledgerRef, tree: ledgerTree, ...counted } = projected ?? {};
    const doc = projected === null ? null : {
      v: 1,
      run: identity,
      attempt: null,
      round: cap.rounds,
      limit: cap.limit,
      status: 'recorded',
      source: parsed !== null ? 'findings' : 'ledger',
      review_attempt: latest.id,
      settled_run_id: typeof latest.run_id === 'string' ? latest.run_id : null,
      findings_digest: parsed !== null ? parsed.digest : null,
      open_critical: counted.open_critical,
      open_major: counted.open_major,
      deferred: counted.deferred,
      // A ledger records no marks of its own: the ones an earlier round's
      // findings file left are carried, as the autopilot record carries them.
      ...(guarded !== undefined ? { protected: guarded } : prior?.protected !== undefined ? { protected: carryPriorMarks(prior.protected, sameRun) } : {}),
      ...(ledgerRef === undefined ? {} : { ledger: ledgerRef }),
      tree: parsed !== null ? attemptTree : (ledgerTree ?? null),
      since,
      recorded_at: nowIso,
    };
    // A record over its size cap is refused, but never at the gate: the
    // owner's gate is set without it (its marks then carried by no record).
    const oversize = doc !== null && Buffer.byteLength(JSON.stringify(doc), 'utf8') > CRITIQUE_OUTCOME_MAX_BYTES;
    if (oversize && !(cap.at_cap && decision.kind === 'gate')) throw refuse('the critique outcome is over its size cap.');
    // The record Phase 7 and the landing read is dispatch_target's
    // (critique_outcome); a persona with it off has no commit or landing, and
    // its known limits are the note below.
    // At the gate too, so the marks this round left (a CRITICAL it found, a
    // flag) stay protected in the rounds a grant opens (critique round 3).
    if (recordable && doc !== null && !oversize) frontmatter[CRITIQUE_OUTCOME_KEY] = encodeCritiqueOutcome(doc);
    // The gate note names the attempt it judged: found, this attempt's gate
    // was set already, standing or since cleared by the owner, whose decision
    // a rerun never undoes (critique round 2).
    const judgedLine = `Critique attempt ${latest.id} judged at the interactive cap.`;
    // Below the cap too: a grant since leaves this attempt judged.
    if (`\n${unfencedBody(body)}`.includes(`\n### Critique cap reached\n\n${judgedLine}\n`)) {
      return done('gate', { attempt: latest.id, already: true, resolved: frontmatter.awaiting_owner_gate === undefined });
    }
    if (cap.at_cap && decision.kind === 'gate') {
      const what = [
        ...(decision.open_critical > 0 ? [`${decision.open_critical} CRITICAL${findings.critical?.length > 0 ? ` (${findings.critical.join(', ')})` : ''}`] : []),
        ...(decision.protected.length > 0 ? [`protected ${decision.protected.join(', ')} (recurring, peer-contested, veto or a reopened known limit)`] : []),
      ].join(' and ');
      const fields = resolveOwnerGateFields({ workflowPath, ownerGate: { gate: 'critique-cap', anchor: 'critique-cap' }, now });
      const replaced = applyOwnerGate(frontmatter, fields);
      const note = `### Critique cap reached\n\n${judgedLine}\n\n${where}, and it leaves open ${what}, which is never deferred (ADR-0072 Decision 2, item 2). ` +
        `The owner grants further rounds (--grant-critique-rounds with the next step refine) or accepts the open findings as known limits (--resolution naming them, the next step commit), then clears the gate.\n\n`;
      historyUpdated(frontmatter, host, nowIso);
      await writeWorkflow(workflowPath, frontmatter, appendToBody(body, note), ownership);
      if (replaced !== null) await retireConsensusTask(workflowPath, frontmatter.workflow_id, replaced, ownership);
      return done('gate', { attempt: latest.id, open_critical: decision.open_critical, protected: decision.protected });
    }
    if (cap.at_cap && decision.kind === 'defer') {
      throw refuse(`${where}, and ${decision.open_major} MAJOR finding(s) are still open: at the cap every open MAJOR of no protected kind is deferred as a known limit, its severity kept ` +
        '(state deferred with its one-line limit in the findings file; for a document, the review ledger\'s close defers them), then run this again (ADR-0072 Decision 2, item 1).');
    }
    if (!cap.at_cap) {
      historyUpdated(frontmatter, host, nowIso);
      await writeWorkflow(workflowPath, frontmatter, body, ownership);
      return done('below-cap', { attempt: latest.id, recorded: true });
    }
    const limits = doc.deferred.filter((d) => d.deferred_at_cap === true).map((d) => ({ id: d.id, severity: d.severity, limit: d.limit }));
    const listed = recordable ? 'known limits the commit and the pull request list' : 'known limits, listed here (this persona makes no commit)';
    const note = `### Critique cap: known limits recorded\n\n${disposedLine}\n\n${where}; no CRITICAL, recurring, peer-contested or veto finding is open, so the open MAJOR findings are ${listed} (ADR-0072 Decision 2, item 1)` +
      (limits.length === 0 ? ': none.\n\n' : `:\n\n${limits.map((d) => `- ${d.id} (${d.severity}): ${d.limit}`).join('\n')}\n\n`);
    historyUpdated(frontmatter, host, nowIso);
    await writeWorkflow(workflowPath, frontmatter, appendToBody(body, note), ownership);
    return done('deferred', { attempt: latest.id, limits, recorded: recordable });
  }, { env, host, writer: LANE_WRITERS.plain });
}

// -----------------------------------------------------------------------------
// ADR-0072 groundwork — the critique's structured outcome (lib/critique-outcome.mjs).
// A critique's finish-verb under an autopilot run records it in the same locked
// write as the round count and the next step, from the findings file the
// runbook wrote (a code deliverable) or the review ledger (a document), never
// from the note's prose. Only under an autopilot run, only for a workflow
// whose verb is critique, only with dispatch_target on: interactively, on
// Codex and in a persona with dispatch_target off nothing is written.

// Where the critique run beginning in this write starts among the review
// attempts (the record's `since`): after the attempt listed last now, or
// after none. Null when the document cannot be read: no attempt is bound.
// `truncated` is the count of attempts compaction had dropped then: one
// dropped since (an open attempt of the earlier run among them, which a late
// settle would add back after this point) leaves this run's attempts unknown.
// `orphans` are the run ids of the critique review results with no attempt
// then, which a reader passes over (a set, never a place in the list:
// retention sorts the rows by completion); `gaps`, the coverage reasons a
// reader of the attempts document saw then, the ones a writer would note at
// its next write included, so a historical gap noted during the run is not
// news.
function critiqueRunSince(frontmatter) {
  const decoded = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]);
  if (decoded.state !== 'ok' && decoded.state !== 'absent') return null;
  const rows = Array.isArray(frontmatter.ensemble_results) ? frontmatter.ensemble_results : [];
  const ids = new Set((decoded.doc?.attempts ?? []).flatMap((a) => [a.id, a.run_id]));
  const orphans = [...new Set(rows.filter((r) => r?.phase === 'critique' && isReviewType(r.ensemble_type) && !ids.has(r.run_id)).map((r) => r.run_id))].sort();
  if (orphans.length > 64 || orphans.some((id) => !isReviewAttemptId(id))) return null;
  return {
    after: decoded.doc?.attempts.at(-1)?.id ?? null,
    truncated: decoded.doc?.coverage.truncated ?? 0,
    orphans,
    gaps: [...new Set([
      ...projectReviewOutcomes(frontmatter, { cap: ENSEMBLE_RESULTS_RETENTION_CAP }).coverage.reasons,
      // A review result with no attempt, which the first writer of this
      // release notes as missing-outcome, the attempts document absent too.
      ...(rows.some((r) => r !== null && typeof r === 'object' && isReviewType(r.ensemble_type) && !ids.has(r.run_id)) ? ['missing-outcome'] : []),
    ])].sort(),
  };
}

/**
 * In the write that begins a critique run (a create or append that names the
 * critique verb), under an autopilot run only: record that run's outcome as
 * not yet recorded, with where its review attempts begin (`since`), the
 * deferred findings of the record it replaces carried in. The attempts a
 * finish of this run binds are the critique attempts listed after `since`,
 * by their place in the list, never by a time. A later-version record is
 * preserved.
 */
function beginCritiqueOutcome(frontmatter, body, { env, host, now }) {
  if (!autopilotMode({ env, host }).active || !capabilityOn('dispatch_target')) return;
  if (frontmatter.verb !== 'critique') return;
  const existing = decodeCritiqueOutcome(frontmatter[CRITIQUE_OUTCOME_KEY]);
  if (existing.state === 'later-version') return;
  const r = critiqueRounds(frontmatter, body);
  const step = env?.AGENTIC_AUTOPILOT_STEP;
  frontmatter[CRITIQUE_OUTCOME_KEY] = encodeCritiqueOutcome({
    v: 1,
    run: r.identity,
    attempt: isAutopilotRun(env) ? { run_id: env.AGENTIC_AUTOPILOT, ...(/^[1-9][0-9]{0,8}$/.test(step ?? '') ? { step: Number(step) } : {}) } : null,
    round: r.rounds,
    limit: r.limit,
    status: 'unrecorded',
    source: null,
    review_attempt: null,
    settled_run_id: null,
    findings_digest: null,
    open_critical: null,
    open_major: null,
    deferred: existing.state === 'ok' ? existing.doc.deferred : [],
    // C4-F2 — a new critique run carries the last run's `open` marks as
    // `was-open`: one its findings file lists open again recurred.
    ...(existing.state === 'ok' && existing.doc.protected !== undefined
      ? { protected: carryPriorMarks(existing.doc.protected, existing.doc.run === r.identity) } : {}),
    tree: null,
    since: critiqueRunSince(frontmatter),
    recorded_at: isoUtc(now),
  });
}

// The critique attempts of the run in progress: those listed after the
// record's `since`, in their order; null when they cannot be told (no
// `since`, an attempt document this reader cannot read, an attempt dropped
// by compaction since the run began, or the attempt `since` names no longer
// listed).
function critiqueRunAttempts(frontmatter, since) {
  if (since === null || since === undefined) return null;
  const decoded = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]);
  if (decoded.state !== 'ok' && decoded.state !== 'absent') return null;
  if ((decoded.doc?.coverage.truncated ?? 0) !== since.truncated) return null;
  const all = decoded.doc?.attempts ?? [];
  let from = 0;
  if (since.after !== null) {
    const i = all.findIndex((a) => a.id === since.after);
    if (i === -1) return null;
    from = i + 1;
  }
  return all.slice(from).filter((a) => a?.phase === 'critique');
}

/**
 * The attempt a critique's finalize settled, or null: always the critique
 * attempt of this run listed last, closed, and the one the finalize names
 * (`settledRunId`: its run id; '' with `attemptId`, the no-run attempt its
 * settle derived from the finalize's key; anything else binds none). An earlier attempt (a finish replayed after a retry was
 * registered) binds nothing. `preflight`, the check before settle: the
 * attempt the run id names may still be open, and stands for its settlement;
 * a no-run attempt is not registered yet, and a placeholder stands for it:
 * one that settle will record skipped for `noRunReason` when the finalize
 * names it (NO_RUN_REASON), so the preflight judges the attempt as the last
 * write will (critiqueAttemptVouches: only local-only vouches, C1-F1).
 */
function settledCritiqueAttempt(runAttempts, settledRunId, { preflight = false, attemptId, noRunReason, runOutcome = null } = {}) {
  if (runAttempts === null) return null;
  const latest = runAttempts.at(-1) ?? null;
  const launched = typeof settledRunId === 'string' && settledRunId !== '';
  if (preflight) {
    if (!launched) {
      // A no-run attempt whose id the finalize derived (its attempt key):
      // already settled, a rerun, it is taken as it is.
      if (attemptId !== undefined && latest?.id === attemptId && latest.state === 'closed') return latest;
      // Named but empty, settle records the reason unspecified, which vouches
      // for nothing either.
      if (typeof noRunReason === 'string') {
        return { id: attemptId ?? 'pending-settle', state: 'closed', outcome: 'skipped', reason: noRunReason || 'unspecified', tree: null, placeholder: true, noRun: true };
      }
      return { id: attemptId ?? 'pending-settle', outcome: 'passed', tree: null, placeholder: true };
    }
    if (latest === null || latest.run_id !== settledRunId) return null;
    if (latest.state === 'closed') return latest;
    // An open launched attempt stands for the outcome settle will record from
    // the run's ledger (`runOutcome`, settledRunOutcome), judged as the last
    // write judges it: a run that failed, or whose answer is empty, vouches
    // for nothing (C1-F1). With no ledger outcome read (an older runbook, a
    // run settle would refuse) it stands as a review.
    if (runOutcome !== null) return { ...latest, state: 'closed', outcome: runOutcome.outcome, reason: runOutcome.reason, tree: null, placeholder: true, judged: true };
    return { ...latest, state: 'closed', outcome: 'passed', tree: null, placeholder: true };
  }
  if (latest === null || latest.state !== 'closed') return null;
  // A launched attempt is registered at dispatch, before `since` for an
  // earlier run's: one with no registration recorded (its pending write
  // failed, or an earlier run's settled late) cannot be placed in this run.
  if (launched) return latest.run_id === settledRunId && typeof latest.registered_at === 'string' ? latest : null;
  // A run that never launched binds only the attempt the finalize named by
  // its key (attemptId); a finish that names no settled attempt binds none.
  if (settledRunId === '' && attemptId !== undefined) return latest.id === attemptId && typeof latest.run_id !== 'string' ? latest : null;
  return null;
}

// The id peer-runner.mjs settle gives the attempt of a review that launched
// no run (its no-run attempt), derived from the same parts: the workflow, the
// phase, the type and the attempt key (the finalize's TEXT_DIR), each path by
// its physical identity.
function noRunAttemptId(workflowPath, phase, ensembleType, attemptKey) {
  const physical = (p) => {
    try {
      return realpathSync(p);
    } catch {
      return resolvePath(p);
    }
  };
  const digest = createHash('sha256').update([physical(workflowPath), phase, ensembleType, physical(attemptKey)].join('\0')).digest('hex').slice(0, 16);
  return `${ensembleType}-norun-${digest}`;
}

// The run states peer-runner.mjs settle commits (its TERMINAL_STATUSES).
const SETTLED_RUN_STATUSES = new Set(['completed', 'failed', 'cancelled', 'orphaned', 'pruned']);

/**
 * C1-F1 — the outcome peer-runner.mjs settle will record for the launched run
 * `runId` of this workflow (`{ outcome, reason }`, lib/review-attempts.mjs
 * outcomeOf), read from the run's ledger where settle (settleEnsemble) finds
 * it (peer-runner.mjs settleLedgerPaths, its own resolver), as settle reads
 * it: a run that ended other than completed records its status; a completed
 * run whose answer is empty or unreadable records `degraded`; any other
 * completed run, the synthesis `verdict` the finalize settles with (a review,
 * when none is given). No ledger in any home settle reads: `failed` (settle records `ledger_missing`
 * for a run with a pending row, and refuses one without, writing nothing).
 * `{ pending: reason }` when settle cannot record the run yet, or as it is
 * read here: a run not ended (settle reconciles it first: still live, it is
 * refused; abandoned, it is recorded `orphaned`), or a handle that cannot be
 * read as this run's, or a ledger settle would refuse to read. Null only for
 * a workflow under no state home or a run id no attempt can carry.
 */
async function settledRunOutcome(workflowPath, runId, verdict) {
  const storage = workflowStorage(workflowPath);
  if (storage === null || !isReviewAttemptId(runId)) return null;
  // The ledger settle reads, resolved by settle's own resolver (C1-F1): every
  // home of the read roots, the workflow's own first, a legacy home included.
  // One settle would refuse (a run id in two homes, one a prune claimed) is
  // not recordable as it is read here.
  let dir;
  try {
    const { settleLedgerPaths } = await import('./peer-runner.mjs');
    // Settle's read roots are the checkout's (its --repo-root, the top level
    // of the checkout the finalize runs in), never a subdirectory of it.
    const repoRoot = gitOut(process.cwd(), ['rev-parse', '--show-toplevel'])?.trim() || process.cwd();
    const paths = await settleLedgerPaths({ repoRoot, runId, workflowPath });
    if (paths.missing) return outcomeOf({ status: 'failed', error_kind: 'ledger_missing' });
    dir = paths.dir;
  } catch {
    return { pending: 'run-unreadable' };
  }
  let handle;
  try {
    handle = JSON.parse(await readFile(join(dir, 'handle.json'), 'utf8'));
  } catch (err) {
    if (err?.code === 'ENOENT') return outcomeOf({ status: 'failed', error_kind: 'ledger_missing' });
    return { pending: 'run-unreadable' };
  }
  if (handle === null || typeof handle !== 'object' || handle.run_id !== runId || typeof handle.status !== 'string') return { pending: 'run-unreadable' };
  if (!SETTLED_RUN_STATUSES.has(handle.status)) return { pending: 'run-not-ended' };
  if (handle.status !== 'completed') return outcomeOf({ status: handle.status, error_kind: handle.error_kind ?? null });
  let answer = null;
  try {
    if (handle.output_format === 'json') {
      const envelope = JSON.parse(await readFile(join(dir, 'envelope.json'), 'utf8'));
      answer = typeof envelope?.stdout === 'string' ? envelope.stdout : null;
    } else {
      answer = await readFile(join(dir, 'stdout.log'), 'utf8');
    }
  } catch {
    answer = null;
  }
  if (answer === null || answer.trim() === '') return outcomeOf({ status: 'completed', answer: answer === null ? 'unreadable' : 'empty' });
  return outcomeOf({ status: 'completed', verdict: typeof verdict === 'string' && verdict !== '' ? verdict : 'pass' });
}

// Whether the review ledger's generation `gen` holds the findings of
// `attempt`: opened after every earlier attempt of this run was registered
// and closed, strictly (times are to the second, so a tie binds nothing), and
// so for this attempt alone; opened before the attempt was registered,
// strictly too (critique-scope runs before the dispatch, and a generation
// opened in the dispatch's second may be another critique-scope's, opened
// after it); closed after it was registered,
// strictly, and no later than it was settled. A retry that reuses the
// generation of an earlier attempt (no critique-scope of its own) is not bound
// to it, whoever closed it.
function ledgerGenerationOf(gen, attempt, runAttempts) {
  if (gen?.state !== 'closed' || typeof gen.closed_at !== 'string' || typeof gen.opened_at !== 'string') return false;
  // A launched attempt is registered at dispatch: one with no registration
  // recorded (its pending write failed) cannot be placed against the
  // generation, and binds none.
  if (typeof attempt.run_id === 'string' && typeof attempt.registered_at !== 'string') return false;
  if (typeof attempt.registered_at === 'string') {
    if (!(gen.opened_at < attempt.registered_at) || !(gen.closed_at > attempt.registered_at)) return false;
  }
  if (!attempt.placeholder && typeof attempt.recorded_at === 'string' && !(gen.closed_at <= attempt.recorded_at)) return false;
  for (const a of runAttempts) {
    if (a.id === attempt.id) continue;
    for (const t of [a.registered_at, a.recorded_at]) if (typeof t === 'string' && !(gen.opened_at > t)) return false;
  }
  return true;
}

// The review ledger as a critique's outcome reads it, holding the lock:
// `{ state: 'none' | 'ok' | 'unreadable', ledger }`.
async function critiqueOutcomeLedger(workflowPath, frontmatter) {
  const paths = reviewLedgerPaths(workflowPath, frontmatter.workflow_id);
  if (paths === null) return { state: 'none', ledger: null };
  try {
    const ledger = await readReviewLedger(paths, frontmatter.workflow_id);
    return ledger === null ? { state: 'none', ledger: null } : { state: 'ok', ledger };
  } catch (err) {
    if (err instanceof ReviewScopeError || err?.code === 'EISDIR') return { state: 'unreadable', ledger: null };
    throw err;
  }
}

// The review ledger as a critique's preflight checked it, which its stage
// keeps and the finish compares under its lock (C2-F3): the ledger id, its
// last generation and the sha256 of its findings, or null with no ledger read.
function critiqueLedgerPin(ledger) {
  if (ledger?.state !== 'ok') return null;
  const gen = ledger.ledger.generations.at(-1);
  if (!gen) return null;
  return {
    id: ledger.ledger.ledger_id,
    generation: gen.id,
    // A generation still open at the check is not the one it checked, even
    // when it closes later with the same findings.
    state: gen.state,
    closed_at: typeof gen.closed_at === 'string' ? gen.closed_at : null,
    // The tree the record would publish, as the check read it.
    tree: typeof gen.tree === 'string' ? gen.tree : null,
    head: typeof gen.head === 'string' ? gen.head : null,
    digest: createHash('sha256').update(canonicalJson(ledger.ledger.findings ?? [])).digest('hex'),
  };
}
const samePin = (a, b) => a !== null && b !== null && a.id === b.id && a.generation === b.generation
  && a.state === b.state && a.closed_at === b.closed_at && a.tree === b.tree && a.head === b.head && a.digest === b.digest;

/**
 * The outcome a critique's finish-verb would record, from the workflow as
 * this read holds it (pure): `{ write, raw, doc, reason }`, `write` false
 * when nothing is to be written (no autopilot critique, a later-version
 * record preserved, the same record already stored). `input`:
 * `{ findings: {findings, digest} | null, settledRunId?: string }`; `ledger`,
 * critiqueOutcomeLedger's read; `assumeSettled`, the preflight's view before
 * settle, which binds a placeholder attempt and takes the run as counted.
 * Throws CritiqueOutcomeError for what the finalize must not write: a
 * findings file beside this critique's ledger, another findings file for a
 * critique run already recorded, a record over the size cap.
 */
// Whether review attempt `id` is listed after attempt `after` (any attempt,
// null: before the first) in the frontmatter's attempts; false when either
// cannot be found or the document cannot be read.
function listedAfter(frontmatter, id, after) {
  const decoded = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]);
  if (decoded.state !== 'ok') return false;
  const all = decoded.doc.attempts;
  const at = all.findIndex((a) => a?.id === id);
  const from = after === null ? -1 : all.findIndex((a) => a?.id === after);
  return at !== -1 && (after === null || from !== -1) && at > from;
}

// Room the preflight keeps for the attempt id and tree it cannot know yet.
const PREFLIGHT_MARGIN = 512;

export function projectCritiqueOutcome(frontmatter, body, { input = {}, ledger = { state: 'none', ledger: null }, env = process.env, now = new Date(), assumeSettled = false }) {
  const none = (reason) => ({ write: false, raw: undefined, doc: null, reason });
  if (frontmatter.verb !== 'critique') return none('not-critique');
  const existing = decodeCritiqueOutcome(frontmatter[CRITIQUE_OUTCOME_KEY]);
  // A record of a later version is another release's: preserved, never
  // overwritten, and unknown to this one.
  if (existing.state === 'later-version') return none('later-version');
  const r = critiqueRounds(frontmatter, body, { assumeCounted: assumeSettled });
  const identity = r.identity;
  const round = assumeSettled ? r.rounds_after : r.rounds;
  const atCap = round >= r.limit;
  const old = existing.state === 'ok' ? existing.doc : null;
  const sameRun = old !== null && old.run === identity;
  // The record deferred findings carry forward from: the stored one, whether
  // an earlier run's, this run's beginning, or an earlier attempt's of this
  // run (a retry keeps every deferral its file does not settle).
  const prior = old;
  // Where this run's attempts begin, known only from a record of this run
  // (beginCritiqueOutcome); without one no attempt is bound.
  const since = sameRun ? old.since : null;
  const runAttempts = critiqueRunAttempts(frontmatter, since);
  // Input staged for another critique run (an operation directory reused
  // across runs) is never taken for this one.
  if (input.stagedRun !== undefined && input.stagedRun !== identity) {
    throw new CritiqueOutcomeError(
      `the critique outcome input staged in the operation directory is critique run ${input.stagedRun}'s, not this run's (${identity}); ` +
        'run the finalize block again from a fresh operation directory',
    );
  }
  const findings = input.findings ?? null;
  const entries = critiqueEntries(body);
  const ledgerThisRun = ledger.state === 'ok' && ledger.ledger.generations.at(-1)?.critique_entries === entries;
  if (ledgerThisRun && findings !== null) {
    throw new CritiqueOutcomeError(
      `a findings file was given, but this critique recorded its findings in the review ledger (ledger ${ledger.ledger.ledger_id}, ` +
        `generation ${ledger.ledger.generations.at(-1).id}): a document's outcome is read from the ledger; remove ${'critique-findings.json'}`,
    );
  }
  // The attempt this finalize settled, before anything kept: a later attempt
  // of the same run (a retry settled without a new Phase 0) is a new review,
  // whose outcome replaces the recorded one, a failed retry included. The
  // preflight takes an attempt already settled as it is (a rerun of the
  // finalize), so another findings file for it is refused before settle.
  // A finish that names its target (a run id, or a no-run attempt) when a
  // later critique attempt is listed after it is a stale finish: refused,
  // writing nothing, so it never publishes its next step over that attempt.
  // With this run's attempts unknown (compaction since it began), the
  // critique attempt listed last anywhere decides. The preflight of a
  // finalize whose target is already listed with a later attempt after it (a
  // replay of an earlier finalize) is stale too, so it stops before settle,
  // its note and its next action.
  const named = typeof input.settledRunId === 'string' && (input.settledRunId !== '' || input.settledAttemptId !== undefined);
  const last = runAttempts === null ? latestCritiqueAttempt(frontmatter) ?? undefined : runAttempts.at(-1);
  const isTarget = (a) => (input.settledRunId !== '' ? a?.run_id === input.settledRunId : a?.id === input.settledAttemptId);
  const listed = () => (runAttempts ?? (decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]).doc?.attempts ?? []).filter((a) => a?.phase === 'critique')).some(isTarget);
  if (named && last !== undefined && last !== null && !isTarget(last) && (!assumeSettled || listed())) {
    throw new CritiqueOutcomeError(
      `the critique attempt this finalize settled (${input.settledRunId || input.settledAttemptId}) is not the critique's latest (${last.id}): ` +
        'a later attempt was registered since, and this finish is stale; nothing was written',
    );
  }
  let attempt = settledCritiqueAttempt(runAttempts, input.settledRunId, { preflight: assumeSettled, attemptId: input.settledAttemptId, noRunReason: input.noRunReason, runOutcome: assumeSettled ? input.runOutcome ?? null : null });
  // A no-run attempt binds only once its finalize's preflight registered it
  // (critique-outcome-check: the record's `pending`), or as the attempt the
  // record already names (a rerun of its finish): one settled with no
  // registration (an abandoned finalize of an earlier run, settled late) is
  // never this run's to vouch for (C2-F2).
  // While a no-run attempt is registered, a launched one binds only when it
  // was registered after that registration (listed after its `after`): a
  // delayed finish of an attempt settled before it never vouches over it.
  // The preflight applies the same rule (C1-F1): its critique-outcome-check
  // registered the no-run attempt it names before any cap check, so a replay
  // of an older finalize binds nothing there either, as under the lock.
  const pend = sameRun ? old.pending : undefined;
  if (attempt !== null) {
    if (typeof attempt.run_id !== 'string') {
      if (!(pend?.id === attempt.id || (sameRun && old.review_attempt === attempt.id))) attempt = null;
    } else if (pend !== undefined && !listedAfter(frontmatter, attempt.id, pend.after)) {
      attempt = null;
    }
  }
  const sameAttempt = attempt !== null && sameRun && attempt.id === old.review_attempt;
  if (sameAttempt && old.status === 'recorded' && (attempt.placeholder || critiqueAttemptVouches(attempt))) {
    // A rerun of the finalize that recorded it: the same source leaves the
    // stored record as it is, recorded_at included; another findings file is
    // refused; anything else keeps it (a recorded outcome is never replaced
    // by a lesser one within its run).
    if (old.source === 'findings' && findings !== null && findings.digest !== old.findings_digest) {
      throw new CritiqueOutcomeError(
        `this critique run's outcome is already recorded from another findings file (sha256 ${old.findings_digest}); ` +
          'a recorded outcome is not replaced within its run: finalize with the file it was recorded from',
      );
    }
    const sameLedger = ledgerThisRun && old.source === 'ledger' && old.ledger.id === ledger.ledger.ledger_id
      && old.ledger.generation === ledger.ledger.generations.at(-1).id;
    return none(sameLedger || (old.source === 'findings' && findings !== null) ? 'unchanged' : 'kept-recorded');
  }
  const step = env?.AGENTIC_AUTOPILOT_STEP;
  const base = {
    v: 1,
    run: identity,
    attempt: isAutopilotRun(env) ? { run_id: env.AGENTIC_AUTOPILOT, ...(/^[1-9][0-9]{0,8}$/.test(step ?? '') ? { step: Number(step) } : {}) } : null,
    round,
    limit: r.limit,
    review_attempt: attempt?.id ?? null,
    settled_run_id: typeof attempt?.run_id === 'string' ? attempt.run_id : null,
    findings_digest: null,
    open_critical: null,
    open_major: null,
    deferred: prior?.deferred ?? [],
    // C2-F1 — the protected findings carried as the deferrals are; a findings
    // file records its own below.
    // An earlier run's `open` marks are carried as `was-open` (C4-F2).
    ...(prior?.protected === undefined ? {} : { protected: carryPriorMarks(prior.protected, sameRun) }),
    tree: attempt?.tree && typeof attempt.tree.worktree_tree === 'string'
      ? { head: attempt.tree.head ?? null, worktree_tree: attempt.tree.worktree_tree } : null,
    since,
    recorded_at: isoUtc(now),
  };
  let doc;
  if (attempt === null) {
    doc = { ...base, status: 'unrecorded', source: null };
  } else if (attempt.placeholder ? (attempt.noRun === true || attempt.judged === true) && !critiqueAttemptVouches(attempt) : !critiqueAttemptVouches(attempt)) {
    // The rule the reader applies too (critiqueAttemptVouches): a launched
    // attempt with no synthesis failed; a no-run one other than local-only
    // (an unavailable peer, a privacy gate, a skip) reviewed nothing (C2-F1).
    // A preflight placeholder is judged so when its outcome is known: a no-run
    // attempt's reason, or the launched run's ledger (C1-F1).
    doc = { ...base, status: typeof attempt.run_id === 'string' ? 'peer-failed' : 'unreviewed', source: null };
  } else if (ledger.state === 'unreadable') {
    // A review ledger that is there but cannot be read may be this
    // critique's: its outcome is unknown, and no findings file stands in.
    doc = { ...base, status: 'unrecorded', source: null };
  } else if (ledgerThisRun) {
    const gen = ledger.ledger.generations.at(-1);
    // The generation must be this attempt's own (ledgerGenerationOf); the
    // preflight's placeholder for a no-run attempt has no registration time,
    // so there only the earlier attempts' times are checked. A finish must
    // find the ledger as its finalize's preflight checked and staged it (the
    // same id, generation, state, close and findings, C2-F3): a generation
    // another critique-scope opened and closed between the two, or one still
    // open at the check, is never published, and a finish with no staged
    // input (the direct flags) publishes no ledger.
    const pinned = assumeSettled || samePin(input.stagedLedger ?? null, critiqueLedgerPin(ledger));
    const projected = pinned && ledgerGenerationOf(gen, attempt, runAttempts)
      ? projectLedger(ledger.ledger, { entries, prior, round, atCap }) : null;
    if (projected === null) {
      doc = { ...base, status: 'unrecorded', source: null };
    } else {
      const { ledger: ref, tree, ...counts } = projected;
      doc = { ...base, ...counts, status: 'recorded', source: 'ledger', ledger: ref, tree };
      if (Buffer.byteLength(JSON.stringify(doc), 'utf8') > CRITIQUE_OUTCOME_MAX_BYTES - (assumeSettled ? PREFLIGHT_MARGIN : 0)) {
        doc = { ...base, status: 'oversize', source: null };
      }
    }
  } else if (findings !== null) {
    const { protected: guarded, ...projected } = projectFindings(findings, { prior, round, atCap, sameRun });
    const { protected: _carried, ...rest } = base;
    doc = { ...rest, ...projected, ...(guarded === undefined ? {} : { protected: guarded }), status: 'recorded', source: 'findings', findings_digest: findings.digest };
    // The preflight binds a placeholder attempt and no tree; the margin keeps
    // room for the real attempt id and tree the last write adds, so a file
    // the check passes is never refused after settle.
    const cap = CRITIQUE_OUTCOME_MAX_BYTES - (assumeSettled ? PREFLIGHT_MARGIN : 0);
    if (Buffer.byteLength(JSON.stringify(doc), 'utf8') > cap) {
      throw new CritiqueOutcomeError(`the outcome these findings record is over ${CRITIQUE_OUTCOME_MAX_BYTES} bytes, and is never truncated: record fewer findings (MINOR and SUGGESTION ones are not needed)`);
    }
  } else {
    doc = { ...base, status: 'unrecorded', source: null };
  }
  // C2-F1 — a findings file not recorded as the outcome (a run that reviewed
  // nothing, a peer that failed, an attempt not bound) still adds the marks it
  // submits (veto, contested, recurring, an open CRITICAL) to the protected
  // findings, never dropping one: a later critique must account for them.
  if (doc.status !== 'recorded' && findings !== null) {
    const { protected: _kept, ...rest } = doc;
    const guarded = carriedProtected(findings, prior, sameRun);
    doc = guarded === undefined ? rest : { ...rest, protected: guarded };
  }
  // A registered no-run attempt this finish does not bind stays registered
  // while nothing is recorded, so its own finish still binds it.
  if (doc.status !== 'recorded' && sameRun && old.pending !== undefined && attempt?.id !== old.pending.id) doc.pending = old.pending;
  // A rerun that would record the same outcome (not recorded from a source)
  // leaves the stored one as it is, recorded_at included.
  if (sameRun) {
    const { recorded_at: _a, ...a } = old;
    const { recorded_at: _b, ...b } = doc;
    if (canonicalJson(a) === canonicalJson(b)) return none('unchanged');
  }
  const problem = critiqueOutcomeProblem(doc);
  if (problem !== null) throw new CritiqueOutcomeError(`${CRITIQUE_OUTCOME_KEY}: refusing to write an invalid outcome (${problem})`);
  return { write: true, raw: assumeSettled ? undefined : encodeCritiqueOutcome(doc), doc, reason: doc.status };
}

// In the caller's locked write, after countCritiqueRound: record the outcome
// of the critique run in progress, under an autopilot run only.
async function recordCritiqueOutcome(workflowPath, frontmatter, body, { env, host, input, now }) {
  if (!autopilotMode({ env, host }).active || !capabilityOn('dispatch_target')) return null;
  if (frontmatter.verb !== 'critique') return null;
  const ledger = await critiqueOutcomeLedger(workflowPath, frontmatter);
  const out = projectCritiqueOutcome(frontmatter, body, { input: input ?? {}, ledger, env, now });
  if (out.write) frontmatter[CRITIQUE_OUTCOME_KEY] = out.raw;
  return out;
}

// finish-verb's input, read before any write: the findings file's bytes
// parsed (null when none is named, or the path is empty), the settled run id
// as given. A finding file or run id for a workflow whose verb is not
// critique is refused.
async function critiqueOutcomeInput(workflowPath, { findingsBytes, settledRunId, stagedRun, settledAttemptId, stagedLedger, noRunReason }) {
  if (findingsBytes === undefined && settledRunId === undefined) return undefined;
  const { frontmatter } = await readWorkflow(workflowPath);
  if (frontmatter.verb !== 'critique') {
    throw new Error(`a critique's findings file and settled run id go with the critique verb (this workflow's verb is ${JSON.stringify(frontmatter.verb)})`);
  }
  if (settledRunId !== undefined && settledRunId !== '' && !isReviewAttemptId(settledRunId)) {
    throw new Error(`--settled-run-id ${JSON.stringify(settledRunId)} is not a run id`);
  }
  return {
    findings: findingsBytes == null ? null : parseCritiqueFindings(findingsBytes),
    settledRunId,
    ...(stagedRun === undefined ? {} : { stagedRun }),
    ...(settledAttemptId === undefined ? {} : { settledAttemptId }),
    ...(stagedLedger === undefined ? {} : { stagedLedger }),
    ...(noRunReason === undefined ? {} : { noRunReason }),
  };
}

// The file a critique's finalize stages its outcome input in, in the
// command's operation directory: the check below writes it once the input
// passed, and finish-verb, given that directory, reads it.
export const CRITIQUE_OUTCOME_STAGE = 'critique-outcome-input';
// The stage file of one settle target: its run id, or the no-run attempt.
const stageFileName = (settledRunId, settledAttemptId) => {
  const key = typeof settledRunId === 'string' && settledRunId !== '' ? `run:${settledRunId}`
    : settledAttemptId !== undefined ? `attempt:${settledAttemptId}` : 'none';
  return `${CRITIQUE_OUTCOME_STAGE}-${createHash('sha256').update(key).digest('hex').slice(0, 16)}.json`;
};

async function stageCritiqueOutcome(stageDir, workflowPath, { findingsBytes, settledRunId, run, settledAttemptId, ledgerPin }) {
  if (typeof stageDir !== 'string' || !isAbsolute(stageDir)) {
    throw new Error(`--stage-dir ${JSON.stringify(stageDir)} is not an absolute path (the operation directory Phase 0 printed)`);
  }
  if (!statSync(stageDir).isDirectory()) throw new Error(`--stage-dir ${JSON.stringify(stageDir)} is not a directory`);
  const doc = {
    v: 1,
    workflow_path: realpathSync(workflowPath),
    run,
    settled_run_id: settledRunId ?? null,
    ...(settledAttemptId === undefined ? {} : { settled_attempt_id: settledAttemptId }),
    findings: findingsBytes == null ? null : findingsBytes.toString('base64'),
    // The review ledger as the check read it (C2-F3), null with none read.
    ledger: ledgerPin ?? null,
  };
  // One input per settle target, created once and never replaced (a link
  // either makes the name or finds it taken, atomically): a rerun stages the
  // same input again; another input for the same target (a second finalize)
  // is refused, so a finish never reads bytes other than the ones its own
  // finalize checked. A finalize settling another target (a recovery with the
  // run's real id) stages a file of its own beside it.
  const file = join(stageDir, stageFileName(settledRunId, settledAttemptId));
  const text = `${JSON.stringify(doc)}\n`;
  const tmp = `${file}.${pid}.${randomBytes(4).toString('hex')}`;
  await writeFile(tmp, text, { mode: 0o600, flag: 'wx' });
  try {
    await link(tmp, file);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    if (await readFile(file, 'utf8') !== text) {
      throw new Error(
        `another critique outcome input for this settle is already staged in ${stageDir} (another finalize of this operation); nothing was staged. ` +
          'Finalize with the same critique-findings.json, or resume the verb for a fresh operation directory',
      );
    }
  } finally {
    await unlink(tmp).catch(() => {});
  }
  return file;
}

// The input a critique's finalize staged in its operation directory for the
// settle target that finalize names (its run id, or the key and type its
// no-run attempt id derives from: `target`, from finish-verb's
// --staged-run-id, --staged-attempt-key and --staged-attempt-type), or
// undefined when none is staged there at all. A finish naming no target where
// input is staged, or a target with none staged, is refused, so a finish
// never takes the input another finalize of the operation staged (a replay
// whose stale finish the locked write then refuses). One staged for another
// workflow is refused.
async function stagedCritiqueOutcome(operationDir, workflowPath, target) {
  if (typeof operationDir !== 'string' || operationDir === '') return undefined;
  let names;
  try {
    names = (await readdir(operationDir)).filter((n) => /^critique-outcome-input-[0-9a-f]{16}\.json$/.test(n));
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return undefined;
    throw err;
  }
  if (names.length === 0) return undefined;
  const again = 'nothing was written. Run the finalize block again, which names it, or resume the verb for a fresh operation directory';
  if (target === undefined || typeof target.runId !== 'string') {
    throw new Error(`critique outcome input is staged in ${operationDir}, but this finish names no settle target (--staged-run-id); ${again}`);
  }
  let attemptId;
  if (target.runId === '') {
    if (typeof target.attemptKey !== 'string' || target.attemptKey === '' || !isReviewType(target.attemptType)) {
      throw new Error(`this finish names no run and no no-run attempt (--staged-attempt-key and a review type as --staged-attempt-type); ${again}`);
    }
    attemptId = noRunAttemptId(workflowPath, 'critique', target.attemptType, target.attemptKey);
  } else if (!isReviewAttemptId(target.runId)) {
    throw new Error(`--staged-run-id ${JSON.stringify(target.runId)} is not a run id`);
  }
  const name = stageFileName(target.runId, attemptId);
  if (!names.includes(name)) {
    throw new Error(`no critique outcome input is staged in ${operationDir} for the attempt this finalize settled (${target.runId || attemptId}); ${again}`);
  }
  const staged = parseStagedOutcome(await readFile(join(operationDir, name), 'utf8'), operationDir, workflowPath);
  if ((staged.settledRunId ?? '') !== target.runId || staged.settledAttemptId !== attemptId) {
    throw new Error(`the critique outcome input staged in ${operationDir} for ${target.runId || attemptId} names another attempt (${staged.settledRunId || staged.settledAttemptId || 'none'}); ${again}`);
  }
  return staged;
}

function parseStagedOutcome(text, operationDir, workflowPath) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error(`the staged critique outcome input in ${operationDir} is not JSON; run the finalize block again`);
  }
  if (doc === null || typeof doc !== 'object' || doc.v !== 1
    || !(doc.settled_run_id === null || typeof doc.settled_run_id === 'string')
    || !(doc.findings === null || typeof doc.findings === 'string')
    || !(doc.settled_attempt_id === undefined || isReviewAttemptId(doc.settled_attempt_id))
    || !(doc.ledger === null || (doc.ledger !== undefined && typeof doc.ledger === 'object' && typeof doc.ledger.id === 'string'
      && Number.isInteger(doc.ledger.generation) && typeof doc.ledger.state === 'string' && (doc.ledger.closed_at === null || typeof doc.ledger.closed_at === 'string')
      && (doc.ledger.tree === null || typeof doc.ledger.tree === 'string') && (doc.ledger.head === null || typeof doc.ledger.head === 'string')
      && typeof doc.ledger.digest === 'string' && /^[0-9a-f]{64}$/.test(doc.ledger.digest)))
    || !Number.isInteger(doc.run)) {
    throw new Error(`the staged critique outcome input in ${operationDir} is malformed; run the finalize block again`);
  }
  if (typeof doc.workflow_path !== 'string' || doc.workflow_path !== realpathSync(workflowPath)) {
    throw new Error(`the staged critique outcome input in ${operationDir} is another workflow's (${JSON.stringify(doc.workflow_path)}); nothing was written`);
  }
  return {
    findingsBytes: doc.findings === null ? null : Buffer.from(doc.findings, 'base64'),
    settledRunId: doc.settled_run_id ?? undefined,
    stagedRun: doc.run,
    stagedLedger: doc.ledger === null ? null : { id: doc.ledger.id, generation: doc.ledger.generation, state: doc.ledger.state, closed_at: doc.ledger.closed_at, tree: doc.ledger.tree, head: doc.ledger.head, digest: doc.ledger.digest },
    ...(doc.settled_attempt_id === undefined ? {} : { settledAttemptId: doc.settled_attempt_id }),
  };
}

// C2-F2 — the preflight's registration of a no-run critique attempt, in a
// locked write of its own: the record of this critique run, unless it already
// names that attempt or registered it, stops vouching (status unrecorded, its
// source and counts cleared, its deferrals kept) and names the attempt as
// `pending`, the only no-run attempt a finish of this run then binds. A record
// of another run, unreadable, absent or of a later version is left as it is:
// none of them vouches now, and a finish binds nothing from it.
// C2-F1 — join the marks a findings file submits into the protected list of
// the critique run's record (carriedProtected), under the lock, when the
// record is this run's and not recorded yet; nothing else of it changes.
async function keepSubmittedMarks(workflowPath, findings, { host, env }) {
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    if (frontmatter.verb !== 'critique') return false;
    const existing = decodeCritiqueOutcome(frontmatter[CRITIQUE_OUTCOME_KEY]);
    if (existing.state !== 'ok' || existing.doc.run !== critiqueRunIdentity(frontmatter, body) || existing.doc.status === 'recorded') return false;
    const guarded = carriedProtected(findings, existing.doc);
    if (guarded === undefined || canonicalJson(guarded) === canonicalJson(existing.doc.protected ?? null)) return false;
    frontmatter[CRITIQUE_OUTCOME_KEY] = encodeCritiqueOutcome({ ...existing.doc, protected: guarded });
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    return true;
  }, { env, host, writer: LANE_WRITERS.plain });
}

async function registerNoRunCritiqueAttempt(workflowPath, { attemptId, host, env, now = new Date() }) {
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    if (frontmatter.verb !== 'critique') return false;
    const existing = decodeCritiqueOutcome(frontmatter[CRITIQUE_OUTCOME_KEY]);
    if (existing.state !== 'ok' || existing.doc.run !== critiqueRunIdentity(frontmatter, body)) return false;
    const old = existing.doc;
    if (attemptId !== undefined && (old.review_attempt === attemptId || old.pending?.id === attemptId)) return false;
    // With no attempt named, only a record that vouches, or names a pending
    // attempt, has anything to give up.
    if (attemptId === undefined && old.status !== 'recorded' && old.pending === undefined) return false;
    const decodedAttempts = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]);
    const all = decodedAttempts.state === 'ok' ? decodedAttempts.doc.attempts : [];
    // An attempt already settled when another was registered (a rerun of an
    // earlier finalize from its kept text directory) takes that registration
    // over no more: the attempt in flight keeps it, and the earlier one never
    // vouches again in this run.
    if (old.pending !== undefined && attemptId !== undefined && all.some((a) => a?.id === attemptId)
      && !listedAfter(frontmatter, attemptId, old.pending.after)) return false;
    // An attempt with a later critique attempt listed after it is a replay,
    // which the check refuses as stale: it gives up no later attempt's record.
    const at = all.findIndex((a) => a?.id === attemptId);
    if (attemptId !== undefined && at !== -1 && all.slice(at + 1).some((a) => a?.phase === 'critique')) return false;
    const { pending: _p, ledger: _l, ...rest } = old;
    const nowIso = isoUtc(now);
    // The attempt it named is let go too, so a replayed finish of that attempt
    // binds it no more (it binds only as the pending one, or once registered
    // again by a preflight of its own).
    frontmatter[CRITIQUE_OUTCOME_KEY] = encodeCritiqueOutcome({
      ...rest,
      status: 'unrecorded',
      source: null,
      review_attempt: null,
      settled_run_id: null,
      tree: null,
      findings_digest: null,
      open_critical: null,
      open_major: null,
      ...(attemptId === undefined ? {} : { pending: { id: attemptId, after: all.at(-1)?.id ?? null } }),
      recorded_at: nowIso,
    });
    frontmatter.updated_at = nowIso;
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    return true;
  }, { env, host, writer: LANE_WRITERS.plain });
}

/**
 * critique-outcome-check, the finalize's preflight before its first write
 * (settle): whether finish-verb would take this findings file and what it
 * would record, with the run taken as settled and counted. Throws the message
 * finish-verb would give. With `stageDir` (the command's operation
 * directory), the input that passed is staged there for finish-verb, with the
 * review ledger as it read it. Its workflow writes, under an autopilot run,
 * are a no-run attempt's registration (registerNoRunCritiqueAttempt) and the
 * marks a findings file submits, kept in the run's record before any check can
 * refuse (keepSubmittedMarks, C2-F1).
 */
export async function critiqueOutcomeCheck({ workflowPath, host = 'claude', findingsBytes, findingsError, settledRunId, stageDir = '', findingsSha256, attemptKey, attemptType, noRunReason, settledVerdict, env = process.env }) {
  validateHost(host);
  const enforced = autopilotMode({ env, host }).active && capabilityOn('dispatch_target');
  // A finalize settling a run that never launched registers its attempt
  // before anything else, every refusal below included (a findings file the
  // CLI could not read, a digest that changed, a type it does not know), as a
  // launched retry's pending row stops an earlier outcome at dispatch (C2-F2):
  // the record of an earlier attempt of this run stops vouching from here on.
  if (enforced && settledRunId === '') {
    const id = typeof attemptKey === 'string' && attemptKey !== '' && isReviewType(attemptType)
      ? noRunAttemptId(workflowPath, 'critique', attemptType, attemptKey) : undefined;
    await registerNoRunCritiqueAttempt(workflowPath, { attemptId: id, host, env });
  }
  if (findingsError !== undefined) throw findingsError;
  // The digest the finalize pinned (empty for no file): the bytes checked
  // and staged are the ones pinned, never a second read of a file changed
  // between the two.
  if (findingsSha256 !== undefined) {
    const got = findingsBytes == null ? '' : createHash('sha256').update(findingsBytes).digest('hex');
    if (got !== findingsSha256) {
      throw new Error(`the findings file read (${got || 'none'}) is not the one the finalize pinned (${findingsSha256 || 'none'}); it changed since: nothing was staged`);
    }
  }
  // A no-run attempt is named exactly by the key its settle derives its id
  // from (the finalize's TEXT_DIR) and its type.
  let settledAttemptId;
  if (settledRunId === '' && typeof attemptKey === 'string' && attemptKey !== '') {
    if (!isReviewType(attemptType)) throw new Error(`--settled-attempt-type ${JSON.stringify(attemptType)} is not a review type`);
    settledAttemptId = noRunAttemptId(workflowPath, 'critique', attemptType, attemptKey);
  }
  const input = await critiqueOutcomeInput(workflowPath, { findingsBytes, settledRunId, settledAttemptId, noRunReason: settledRunId === '' ? noRunReason : undefined }) ?? {};
  // C2-F1 — the marks the submitted file carries (a veto, a contested, a
  // recurring finding, an open CRITICAL) are kept in the record now, before
  // any check below can refuse: a finalize the cap check stops, then the
  // review dispatched again with a fresh findings file, still has to account
  // for them.
  if (enforced && input.findings) await keepSubmittedMarks(workflowPath, input.findings, { host, env });
  // A launched run judged as settle will record it, as the cap check judges
  // it (C1-F1): a findings file is never refused for a run whose outcome
  // records no findings (a failed peer, which ends on the owner gate).
  if (enforced && settledVerdict !== undefined && typeof settledRunId === 'string' && settledRunId !== '') {
    const runOutcome = await settledRunOutcome(workflowPath, settledRunId, settledVerdict);
    if (runOutcome !== null && runOutcome.pending === undefined) input.runOutcome = runOutcome;
  }
  const { frontmatter, body } = await readWorkflow(workflowPath);
  if (!enforced) return { enforced: false, status: null, findings: input.findings?.findings.length ?? null };
  const ledger = await critiqueOutcomeLedger(workflowPath, frontmatter);
  const out = projectCritiqueOutcome(frontmatter, body, { input, ledger, env, assumeSettled: true });
  const run = critiqueRunIdentity(frontmatter, body);
  const staged = stageDir === '' ? null : await stageCritiqueOutcome(stageDir, workflowPath, { findingsBytes, settledRunId, run, settledAttemptId, ledgerPin: critiqueLedgerPin(ledger) });
  return {
    staged,
    enforced: true,
    status: out.doc?.status ?? null,
    source: out.doc?.source ?? null,
    open_critical: out.doc?.open_critical ?? null,
    open_major: out.doc?.open_major ?? null,
    deferred: (out.doc?.deferred ?? []).map((d) => d.id),
    reason: out.reason,
  };
}

/**
 * Read-only: the outcome a workflow holds and whether it is current
 * (lib/critique-outcome.mjs currentCritiqueOutcome), with the deferred ids a
 * next critique carries forward (any v1 record's, current or not).
 */
export async function readCritiqueOutcome({ workflowPath }) {
  const { frontmatter, body } = await readWorkflow(workflowPath);
  const identity = frontmatter.verb === 'critique' ? critiqueRunIdentity(frontmatter, body) : null;
  const ledger = await critiqueOutcomeLedger(workflowPath, frontmatter);
  const read = currentCritiqueOutcome(frontmatter, identity, { ledger });
  return {
    state: read.state,
    current: read.current,
    reason: read.reason,
    diagnostic: read.diagnostic,
    identity,
    outcome: read.doc,
    prior_deferred: (read.doc?.deferred ?? []).map((d) => d.id),
    // C2-F1 — the ids a next critique's findings file must list (never
    // deferred), whatever their severity.
    prior_protected: (read.doc?.protected ?? []).map((p) => p.id),
  };
}

// The gates a generic setter records: a gate with a dedicated writer never,
// a capability's gate only with the capability on.
export function settableOwnerGates() {
  return new Set([...VALID_WORKFLOW_OWNER_GATES].filter(
    (gate) => !DEDICATED_WRITER_OWNER_GATES.has(gate)
      && (!Object.hasOwn(CAPABILITY_OWNER_GATES, gate) || capabilityOn(CAPABILITY_OWNER_GATES[gate])),
  ));
}

// The refusal of a generic writer, setter or clear, for a gate only its
// dedicated writer sets and clears (ADR-0073 Decisions 3 and 7).
function dedicatedWriterRefusal(gate, act) {
  return new Error(
    `${gate} is ${act} only by refine's own refine-cap writer, with the refine run it caps ` +
      '(ADR-0073 Decision 3); awaiting-owner-set, --owner-gate and awaiting-owner-clear refuse it',
  );
}

// Every setter calls this, the programmatic path included (PC2b RV6).
function assertSettableOwnerGate(gate) {
  validateEnumScalar('awaiting_owner_gate', gate, VALID_WORKFLOW_OWNER_GATES);
  if (DEDICATED_WRITER_OWNER_GATES.has(gate)) throw dedicatedWriterRefusal(gate, 'set');
  // ADR-0074 Decision 4, item 1 — critique-cap is also settable where the
  // workflow's interactive critique count has reached its cap, which is
  // decided under the lock, on the stored count (applyOwnerGate).
  if (gate === 'critique-cap') return;
  if (!settableOwnerGates().has(gate)) {
    throw new Error(
      `${personaName()} cannot set the owner gate ${gate}: it belongs to ${CAPABILITY_OWNER_GATES[gate]}, ` +
        `which ${personaName()} has off (ADR-0066 Decision 3)`,
    );
  }
}

// -----------------------------------------------------------------------------
// Path helpers

// The state homes: the canonical one, and with legacy_homes on the ADR-0025
// pre-migration home beside it.
function stateHomes() {
  const homes = {
    canonical: {
      home: 'canonical',
      stateDirRel: stateDirRel(),
      workflowDirRel: workflowDirRel(),
      archiveDirRel: archiveDirRel(),
      creationLockRel: creationLockRel(),
      peerRunsDirRel: `${stateDirRel()}/peer-runs`,
      // ADR-0067 Decision 8 — the consensus task files of a conflict gate.
      consensusDirRel: `${stateDirRel()}/consensus`,
    },
  };
  if (capabilityOn('legacy_homes')) {
    const legacy = legacyStateDirRel();
    homes.legacy = {
      home: 'legacy',
      stateDirRel: legacy,
      workflowDirRel: `${legacy}/workflows`,
      archiveDirRel: `${legacy}/archive`,
      creationLockRel: `${legacy}/.creation-lock`,
      peerRunsDirRel: `${legacy}/peer-runs`,
      consensusDirRel: `${legacy}/consensus`,
    };
  }
  return homes;
}

function assertAbsoluteRepoRoot(repoRoot, fnName = 'repoRoot') {
  if (!isAbsolute(repoRoot)) {
    throw new Error(`${fnName} must be absolute: ${repoRoot}`);
  }
}

function statePaths(repoRoot, home = 'canonical') {
  assertAbsoluteRepoRoot(repoRoot);
  const homes = stateHomes();
  const spec = Object.hasOwn(homes, home) ? homes[home] : undefined;
  if (!spec) throw new Error(`unknown workflow state home: ${home}`);
  return {
    ...spec,
    // The root this home sits under: a checkout's toplevel or the default
    // state root (ADR-0067 Decision 1(a)), never read as a checkout for git.
    stateRoot: repoRoot,
    root: join(repoRoot, spec.stateDirRel),
    workflows: join(repoRoot, spec.workflowDirRel),
    archive: join(repoRoot, spec.archiveDirRel),
    creationLock: join(repoRoot, spec.creationLockRel),
    peerRuns: join(repoRoot, spec.peerRunsDirRel),
    consensus: join(repoRoot, spec.consensusDirRel),
  };
}

export function workflowDir(repoRoot, { home = 'canonical' } = {}) {
  return statePaths(repoRoot, home).workflows;
}

export function creationLockPath(repoRoot, { home = 'canonical' } = {}) {
  return statePaths(repoRoot, home).creationLock;
}

export function workflowFilePath(repoRoot, workflowId, { home = 'canonical' } = {}) {
  return join(workflowDir(repoRoot, { home }), `${workflowId}.md`);
}

function fileLockPath(workflowFilePath_) {
  return `${workflowFilePath_}.lock`;
}

async function directoryHasEntries(dir) {
  try {
    const entries = await readdir(dir);
    return entries.length > 0;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

async function stateHomeHasState(repoRoot, home) {
  const paths = statePaths(repoRoot, home);
  if (await pathStat(paths.creationLock)) return true;
  return (
    await directoryHasEntries(paths.workflows) ||
    await directoryHasEntries(paths.archive) ||
    await directoryHasEntries(paths.peerRuns)
  );
}

// With legacy_homes off, `mode` has no effect: with a single canonical home
// there is no dual-home write conflict to block. With it on (ADR-0025), the
// home that holds state is used (canonical first), and a write is refused
// while both hold state.
export async function resolveWorkflowStorage(repoRoot, { mode = 'read' } = {}) {
  assertAbsoluteRepoRoot(repoRoot);
  const canonicalHasState = await stateHomeHasState(repoRoot, 'canonical');
  if (!capabilityOn('legacy_homes')) {
    return {
      ...statePaths(repoRoot, 'canonical'),
      canonicalHasState,
    };
  }
  const legacyHasState = await stateHomeHasState(repoRoot, 'legacy');
  if (mode === 'write' && canonicalHasState && legacyHasState) {
    throw new Error(
      `Workflow storage migration blocked: both ${stateDirRel()} and ` +
        `${legacyStateDirRel()} contain ${personaName()} state. Migrate or reconcile ` +
        `the legacy home before ordinary workflow writes.`,
    );
  }
  const home = canonicalHasState ? 'canonical' : (legacyHasState ? 'legacy' : 'canonical');
  return {
    ...statePaths(repoRoot, home),
    canonicalHasState,
    legacyHasState,
  };
}

// The home a workflow file sits in and the state root that holds it (ADR-0067
// Decision 1(b)): the root its archive, locks and peer runs derive from. It is
// never a checkout: git facts come from the checkout a command runs in.
function inferStorageFromWorkflowPath(workflowPath) {
  const text = String(workflowPath);
  const canonicalNeedle = `/${stateDirRel()}/`;
  const canonicalIndex = text.indexOf(canonicalNeedle);
  if (canonicalIndex >= 0) {
    return { home: 'canonical', stateRoot: text.slice(0, canonicalIndex) };
  }
  if (capabilityOn('legacy_homes')) {
    const legacyIndex = text.indexOf(`/${legacyStateDirRel()}/`);
    if (legacyIndex >= 0) {
      return { home: 'legacy', stateRoot: text.slice(0, legacyIndex) };
    }
  }
  return null;
}

// The state root holding a workflow file (ADR-0067 Decision 1(c)): a pointer
// into the record is spelled relative to it. Null when the path is under no
// state home.
export function workflowStateRoot(workflowPath) {
  return workflowStorage(workflowPath)?.stateRoot ?? null;
}

// The home a workflow file sits in and the state root holding it,
// `{ home, stateRoot }`, or null when the path is under no state home: the
// home its archive, locks and peer runs derive from (ADR-0067 Decision 4,
// item 2).
export function workflowStorage(workflowPath) {
  const inferred = inferStorageFromWorkflowPath(resolvePath(String(workflowPath)));
  return inferred && inferred.stateRoot.length > 0 ? inferred : null;
}

// ADR-0067 Decision 1(a) — the checkout a command runs in, or null when it
// cannot be told (lib/state-root.mjs).
export { commandCheckout };

// -----------------------------------------------------------------------------
// ADR-0067 — the read set and the creation locks

function homeNames() {
  return capabilityOn('legacy_homes') ? ['canonical', 'legacy'] : ['canonical'];
}

// Where existing records are found: the default state root first, then the
// checkout when it is another directory (Decision 1(a)). AGENTIC_STATE_BASE
// and the shared-creation switch never narrow it.
function lookupRoots(repoRoot) {
  assertAbsoluteRepoRoot(repoRoot);
  return readSet(repoRoot);
}

/**
 * ADR-0067 Decision 4, item 2 — one writable copy. Every write to an existing
 * record goes through `withFileLock`, which, holding the file's lock, refuses:
 * - a path whose last component is a symbolic link: the atomic replace would
 *   turn the alias into a second copy;
 * - a record in a `workflows/` home whose workflow id is also held by a second
 *   file, under its name or another, in any home of any root of the
 *   repository (the read set and every worktree's own homes): two files at
 *   one relative path under two roots are the ambiguity the readers report,
 *   and a writer never picks one;
 * - a record whose branch key has a second active workflow in the read set of
 *   the root holding it or of the checkout the command runs in (Decision 2;
 *   Decision 4, item 1): the readers there report the ambiguity.
 * A directory or a file that cannot be read, or worktrees git cannot list,
 * refuse too: the copy may be there.
 */
async function assertSingleCopy(workflowPath) {
  const absolute = resolvePath(String(workflowPath));
  let st;
  try {
    st = await lstat(absolute);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new Error(
      `Refusing to write ${JSON.stringify(absolute)}: it is a symbolic link, and the atomic replace would turn ` +
        'the alias into a second copy of the workflow. Write the file it names (ADR-0067 Decision 4, item 2).',
    );
  }
  if (basename(dirname(absolute)) !== 'workflows') return;
  const inferred = inferStorageFromWorkflowPath(absolute);
  if (!inferred || inferred.stateRoot.length === 0) return;
  // The frontmatter only, from a regular file opened without blocking: a FIFO
  // in the record's place is refused, never waited on.
  let text;
  try {
    text = readFrontmatterText(absolute);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  if (text === null) {
    throw new Error(
      `Refusing to write ${JSON.stringify(absolute)}: it is not a regular file (ADR-0067 Decision 4, item 1).`,
    );
  }
  const name = basename(absolute);
  const copies = otherCopiesOf({
    file: absolute,
    workflowId: workflowIdOfText(text),
    dirs: repositoryRoots(inferred.stateRoot).flatMap((root) => homeNames().map((home) => workflowDir(root, { home }))),
  });
  if (copies.length === 0) {
    const branch = extractFrontmatterBranch(text);
    // Throws, naming both files, when the branch key has a second one.
    if (branch) await findActiveWorkflowByBranchInRoots(writerRoots(inferred.stateRoot), branch);
  }
  if (copies.length > 0) {
    throw new Error(
      `Ambiguous ${personaName()} workflow storage: ${name} is held by ${copies.length + 1} files: ` +
        `${[absolute, ...copies].map((f) => JSON.stringify(f)).join(', ')}. One workflow has one writable copy ` +
        '(ADR-0067 Decision 4, item 2): no write goes to either until one is removed ' +
        '(docs/runbooks/state-root-cutover.md).',
    );
  }
}

// The write guard of withFileLock, run without the lock: a caller about to
// start work that ends in a write to `workflowPath` (an ensemble run) asks it
// first, so a refusal comes before that work (ADR-0067 Decision 4, item 2).
// The write itself checks again, holding the lock.
export async function assertWorkflowWritable(workflowPath) {
  await assertSingleCopy(workflowPath);
}

/**
 * ADR-0067 Decision 2 — the creation locks a create or an archive takes on
 * the home it writes (`storage`): with shared creation on, the repository's
 * (the default state root's home) first, then the written home's when that is
 * another, always in that order, so an older script, which takes only the
 * lock of the home it writes, still meets this one; with it off, the written
 * home's alone, as before. An unreadable switch takes both.
 */
async function withCreationLocks(storage, fn) {
  const switchState = readSharedCreation(storage.stateRoot).state;
  if (switchState === 'off') return withDirectoryLock(storage.stateRoot, fn, { storage });
  const defaultRoot = defaultStateRoot(storage.stateRoot);
  const repoStorage = await resolveWorkflowStorage(defaultRoot, { mode: 'write' });
  if (samePhysicalFile(repoStorage.creationLock, storage.creationLock) ||
      (sameDirectory(defaultRoot, storage.stateRoot) && repoStorage.home === storage.home)) {
    return withDirectoryLock(storage.stateRoot, fn, { storage });
  }
  // `fn` holds both locks, so the write it commits checks both at its commit
  // (atomicWrite's `outer`): a writer whose repository lock was reclaimed
  // commits nothing, though it still holds the home's (ADR-0068 Decision 5,
  // item 7).
  return withDirectoryLock(defaultRoot, (outer) => withDirectoryLock(storage.stateRoot,
    (inner) => fn({ ...inner, outer: [{ lockPath: outer.lockPath, token: outer.token }] }), { storage }), { storage: repoStorage });
}

// -----------------------------------------------------------------------------
// ID generation per ADR-0011 §1

export function generateWorkflowId(verb, { now = new Date(), randomSource = randomBytes } = {}) {
  if (!VALID_VERBS.has(verb)) {
    throw new Error(`Invalid verb: ${verb}. Must be one of ${[...VALID_VERBS].join(', ')}`);
  }
  // ISO-8601 compact: YYYYMMDDTHHMMSSZ (ADR-0011 §1 examples)
  const iso = now.toISOString();                          // 2026-05-05T21:41:52.123Z
  const compact = iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const shortid = randomSource(3).toString('hex');
  return `${verb}-${compact}-${shortid}`;
}

// -----------------------------------------------------------------------------
// Lock ownership protocol per ADR-0011 §3

function generateOwnerToken({ randomSource = randomBytes } = {}) {
  const ns = hrtime.bigint().toString();
  const rand = randomSource(8).toString('hex');
  return `${pid}:${ns}:${rand}`;
}

async function pathStat(path) {
  try {
    return await stat(path);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Acquire a lock with O_EXCL fresh path, falling through to atomic
 * rename-based stale reclaim per ADR-0011 §3 (revised). Returns the
 * owner token written to the lock file on success.
 *
 * Stale reclaim: when the existing lock is confirmed stale (token
 * unchanged across a full STALE_THRESHOLD_MS window), the reclaimer
 * writes its own token to a uniquely-named tmp file in the same
 * directory and POSIX-renames it onto the lock path. POSIX rename(2)
 * atomically replaces the destination, so two concurrent reclaimers
 * are sequenced by the kernel — the last rename's token is what's on
 * disk. Each reclaimer reads back the lock contents: the winner sees
 * its own token and returns; the loser sees a different token and
 * loops to retry-wait. This avoids the unlink-then-acquire race where
 * a paused reclaimer would unlink the new owner's lock.
 *
 * @returns {Promise<string>} owner token written into the lock file
 */
async function acquireLock(lockPath, opts = {}) {
  const { now = Date.now, sleep = sleepMs, randomSource = randomBytes } = opts;
  const myToken = generateOwnerToken({ randomSource });

  const startedAt = now();
  let backoffMs = 50;

  while (true) {
    // 1. Fresh acquire path — O_EXCL on a non-existent lock.
    let handle;
    try {
      handle = await open(lockPath, 'wx', 0o600);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      handle = null;
    }
    if (handle) {
      try {
        await handle.writeFile(myToken, { encoding: 'utf8' });
        await handle.sync();
      } finally {
        await handle.close();
      }
      return myToken;
    }

    // 2. Lock exists — classify it.
    const status = await checkLockStaleness(lockPath, { now, sleep });
    if (status === 'gone') continue;                              // disappeared, retry fresh path
    if (status === 'stale') {
      // 3. Stale confirmed — atomic reclaim via tmpfile + rename.
      const reclaimed = await tryReclaimByRename(lockPath, myToken, { randomSource });
      if (reclaimed) return myToken;
      // Lost the rename race; treat as contention and back off.
    }

    if (now() - startedAt > RETRY_BACKOFF_MAX_MS) {
      throw new Error(
        `acquireLock: timeout after ${RETRY_BACKOFF_MAX_MS}ms holding lock ${lockPath}`,
      );
    }
    await sleep(backoffMs);
    backoffMs = Math.min(backoffMs * 2, 800);
  }
}

/**
 * Classify an existing lock as 'fresh' (recent mtime), 'stale' (token
 * unchanged across a full STALE_THRESHOLD_MS window — holder genuinely
 * crashed), 'progress' (token mutated mid-window — someone is alive),
 * or 'gone' (lock vanished while inspecting).
 */
async function checkLockStaleness(lockPath, { now, sleep }) {
  const st = await pathStat(lockPath);
  if (!st) return 'gone';
  const ageMs = now() - st.mtimeMs;
  if (ageMs < STALE_THRESHOLD_MS) return 'fresh';
  const t1 = await readFile(lockPath, 'utf8').catch(() => null);
  if (t1 === null) return 'gone';
  await sleep(STALE_THRESHOLD_MS);
  const t2 = await readFile(lockPath, 'utf8').catch(() => null);
  if (t2 === null) return 'gone';
  if (t1 !== t2) return 'progress';
  return 'stale';
}

/**
 * Try to atomically reclaim a stale lock by tmpfile + rename. Returns
 * true if the rename's resulting on-disk token matches our token (we
 * are now the lock holder); false if another reclaimer beat us in the
 * kernel's rename sequencing.
 *
 * Concurrent reclaimers are safe: rename(2) atomically replaces the
 * destination so neither unlinks the other's lock; the rename ordering
 * picks one winner deterministically.
 */
async function tryReclaimByRename(lockPath, myToken, { randomSource }) {
  const dir = dirname(lockPath);
  const reclaimTmp = join(
    dir,
    `.${basename(lockPath)}.${pid}.${randomSource(4).toString('hex')}.reclaim`,
  );
  try {
    await writeFile(reclaimTmp, myToken, { encoding: 'utf8', mode: 0o600 });
  } catch (err) {
    process.stderr.write(`tryReclaimByRename: write tmp failed: ${err.message}\n`);
    return false;
  }
  try {
    await rename(reclaimTmp, lockPath);
  } catch (err) {
    try { await unlink(reclaimTmp); } catch {}
    process.stderr.write(`tryReclaimByRename: rename failed: ${err.message}\n`);
    return false;
  }
  let onDisk;
  try {
    onDisk = await readFile(lockPath, 'utf8');
  } catch {
    return false;
  }
  return onDisk === myToken;
}

/**
 * Release a lock. If the on-disk token does not match the acquirer's
 * token (another writer reclaimed the lock as stale), DO NOT unlink —
 * abort the in-flight operation per ADR-0011 §3. Returns true on clean
 * release, false on ownership mismatch.
 */
async function releaseLock(lockPath, ownerToken) {
  let onDisk;
  try {
    onDisk = await readFile(lockPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return true;                      // already gone — nothing to release
    throw err;
  }
  if (onDisk !== ownerToken) {
    process.stderr.write(
      `state.mjs: releaseLock detected ownership mismatch on ${lockPath} ` +
        `(expected ${ownerToken.slice(0, 16)}..., found ${onDisk.slice(0, 16)}...) — ` +
        `another writer reclaimed the lock as stale. In-flight write must NOT be committed.\n`,
    );
    return false;
  }
  try {
    await unlink(lockPath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  return true;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// -----------------------------------------------------------------------------
// Atomic write — temp file + fsync + rename per ADR-0011 §3 step 3-5
//
// Uses a uniquely-named tmp file (per-PID + random) opened with O_EXCL
// to defeat both stale-tmp reuse and a crafted-symlink redirect through
// a fixed `<target>.tmp` slot.
//
// When `ownership` ({ lockPath, token }) is provided, re-verifies the
// on-disk lock token immediately before commit. A mismatch means the
// lock we acquired was reclaimed mid-write by another writer; we discard
// our tmp file and abort rather than overwrite the new owner's state.
// This closes the race where a paused writer's atomicWrite would otherwise
// rename in stale contents (CRITICAL #2 from Codex review of Stage 2 D).
// `ownership.outer`, when given, lists the locks the writer took around that
// one ({ lockPath, token } each, the repository's creation lock under shared
// creation): each is re-verified the same way, so a write commits only while
// the writer still holds every lock it took.
//
// `precommit`, when given, is the caller's own condition, checked at the
// same commit boundary, after the token: a write that must commit only while
// another file still holds what the caller read (the archive's source lock
// and bytes) passes it here, never as a check made before the write. A
// condition that fails or throws discards the tmp file, and the error
// carries `code: 'EPRECOMMIT'`.

async function atomicWrite(targetPath, contents, ownership = null, { precommit = null } = {}) {
  const tmpPath = `${targetPath}.${pid}.${randomBytes(4).toString('hex')}.tmp`;
  const handle = await open(tmpPath, 'wx', 0o600);
  try {
    await handle.writeFile(contents, { encoding: 'utf8' });
    await handle.sync();
  } finally {
    await handle.close();
  }
  // Every lock the writer holds: the one it names, then the locks it took
  // around that one (`outer`, the repository's creation lock under shared
  // creation), each with the same check.
  for (const { lockPath, token } of ownership ? [ownership, ...(ownership.outer ?? [])] : []) {
    const onDisk = await readFile(lockPath, 'utf8').catch(() => null);
    if (onDisk !== token) {
      try { await unlink(tmpPath); } catch {}
      throw new Error(
        `atomicWrite: ownership mismatch on ${lockPath} immediately before commit ` +
        `(expected token "${token.slice(0, 16)}...", found "${(onDisk ?? 'NONE').slice(0, 16)}..."). ` +
        `In-flight write to ${targetPath} discarded — another writer reclaimed the lock as stale.`,
      );
    }
  }
  if (precommit) {
    let holds = false;
    try { holds = (await precommit()) === true; } catch {}
    if (!holds) {
      try { await unlink(tmpPath); } catch {}
      const err = new Error(
        `atomicWrite: the condition of the write to ${targetPath} no longer holds immediately before commit; ` +
          'the in-flight write is discarded',
      );
      err.code = 'EPRECOMMIT';
      throw err;
    }
  }
  await rename(tmpPath, targetPath);
}

// -----------------------------------------------------------------------------
// Directory + per-file lock wrappers

async function ensureDir(path, mode) {
  await mkdir(path, { recursive: true, mode });
}

/**
 * Run `fn` while holding the directory-level creation lock per ADR-0011 §3.
 * `fn` receives `{ lockPath, token }` so callers can pass ownership
 * info into `atomicWrite()` for the pre-commit recheck. The release
 * path is in finally — runs on every exit, including throws.
 */
export async function withDirectoryLock(repoRoot, fn, opts = {}) {
  const storage = opts.storage ?? await resolveWorkflowStorage(repoRoot, { mode: 'write' });
  await ensureDir(storage.workflows, 0o700);
  await ensureDir(dirname(storage.creationLock), 0o700);
  const lockPath = storage.creationLock;
  const token = await acquireLock(lockPath);
  let releaseOk = false;
  try {
    const result = await fn({ lockPath, token, storage });
    releaseOk = true;
    return result;
  } finally {
    const ownershipOk = await releaseLock(lockPath, token);
    if (releaseOk && !ownershipOk) {
      throw new Error(
        `withDirectoryLock: in-flight directory operation suspect — ` +
        `creation-lock was reclaimed as stale by another writer.`,
      );
    }
  }
}

/**
 * Run `fn` while holding the per-file lock for a workflow. `fn` receives
 * `{ lockPath, token, held }` so it can pass ownership into `atomicWrite()`
 * for pre-commit recheck, and into writeWorkflow. Used for appends / snapshot
 * updates / frontmatter edits to an existing workflow file, and for the files
 * kept beside it.
 *
 * ADR-0068 Decision 5, item 7 — every writer of a workflow takes this lock,
 * so the write is admitted here, holding it, to the attempt mark
 * (admitAttempt) when it is made under an autopilot run (the step's `env`,
 * on `host`): a stale attempt is refused before `fn` runs. `held` is null
 * outside any run, and for a file that does not exist yet. `hold: false` is
 * for a lock on a path that holds no workflow of this one (an archive
 * destination).
 *
 * `writer` names the write's class in the inventory of ADR-0068 Decision 2,
 * item 7 (LANE_WRITERS): holding the lock, a write of a macro's child outside
 * any persona operation is refused while its subtask is held (admitLaneWriter);
 * `runId` is the run a settlement settles.
 */
export async function withFileLock(workflowPath, fn, {
  env = process.env, host = env.AGENTIC_HOST || 'claude', hold = true, writer = LANE_WRITERS.plain, runId = null,
} = {}) {
  if (!LANE_WRITER_CLASSES.has(writer)) throw new Error(`withFileLock: ${JSON.stringify(writer)} is no writer class (LANE_WRITERS)`);
  const lockPath = fileLockPath(workflowPath);
  const token = await acquireLock(lockPath);
  let releaseOk = false;
  try {
    // ADR-0067 Decision 4, item 2 — checked holding the lock, so a copy that
    // appears while this writer waits for it is seen.
    await assertSingleCopy(workflowPath);
    // ADR-0068 Decision 2, item 7 — checked holding the lock, so a hold set
    // while this writer waits for it is seen.
    await admitLaneWriter(workflowPath, { writer, runId });
    const held = hold ? await admitWrite(workflowPath, { env, host }) : null;
    const result = await fn({ lockPath, token, held });
    releaseOk = true;
    return result;
  } finally {
    const ownershipOk = await releaseLock(lockPath, token);
    if (releaseOk && !ownershipOk) {
      throw new Error(
        `withFileLock: in-flight write to ${workflowPath} is suspect — ` +
          `lock was reclaimed as stale by another writer.`,
      );
    }
  }
}

// -----------------------------------------------------------------------------
// Discovery — per-branch single-active invariant per ADR-0018 §sub-2
// (cascade of ADR-0011 §1; the directory-wide Stage 2 baseline is
// generalized to "exactly one workflow per branch").

/**
 * List workflow files (just `.md`, not `.md.lock` or `.md.tmp`) under
 * the workflows directory. Caller is responsible for holding the
 * directory-level lock if exclusivity matters.
 */
export async function listWorkflowFiles(repoRoot) {
  // ADR-0067 Decision 1(a): every home of every root of the read set, not the
  // home resolveWorkflowStorage selects: an active workflow in the legacy home
  // stays listed while the canonical home holds only archive or peer state.
  return listWorkflowFilesAllHomes(repoRoot);
}

// The `.md` workflow files of `dirs`, in that order, each directory's sorted,
// one entry per physical file, under the name that is not a link, else the
// first: the read set's default state root comes first, so of two plain names
// that one is kept (ADR-0067 Decision 4, items 1 and 2).
async function workflowFilesIn(dirs) {
  const files = [];
  const seen = new Map();
  for (const dir of dirs) {
    let entries;
    try {
      entries = await readdir(dir);
    } catch (err) {
      // Only absence is none: a file in the home's place (ENOTDIR) is a layout
      // runtime's readers refuse too (ADR-0067 Decision 4, item 1).
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    for (const name of entries.sort()) {
      if (!name.endsWith('.md') || name.endsWith('.md.tmp')) continue;
      const file = join(dir, name);
      // A FIFO, a device or a directory under a workflow name is refused, as
      // runtime's readers refuse it (ADR-0067 Decision 4, item 1): the Stop's
      // sweep would otherwise wait on it.
      const problem = workflowEntryProblem(file);
      if (problem === 'gone') continue;
      if (problem !== null) {
        throw new Error(
          `${personaName()} workflow home ${safeFilename(dir)}: ${name} is ${problem}. Remove it, or replace it with the workflow file (ADR-0067 Decision 4, item 1).`,
        );
      }
      let identity = file;
      try {
        identity = realpathSync(file);
      } catch {
        /* vanished or unreadable: its spelling stands in */
      }
      if (seen.has(identity)) {
        // The name that is not a link wins over a link kept first, as
        // addPhysicalMatch keeps it: a writer is handed the file itself.
        const index = seen.get(identity);
        try {
          if (lstatSync(files[index]).isSymbolicLink() && !lstatSync(file).isSymbolicLink()) files[index] = file;
        } catch {
          /* gone since the listing: keep the name already held */
        }
        continue;
      }
      seen.set(identity, files.length);
      files.push(file);
    }
  }
  return files;
}

/**
 * List workflow files (`.md` only) branch-agnostically for the ADR-0031
 * Stop-archive orphan sweep: a terminal workflow orphaned by branch
 * deletion must be visible regardless of the current branch. With
 * legacy_homes off only the canonical home exists, so this walks a
 * single directory; the AllHomes name is kept for sibling API parity.
 * ENOENT is a clean skip.
 */
export async function listWorkflowFilesAllHomes(repoRoot) {
  // ADR-0067 Decision 1(a): every home of every root of the read set.
  return workflowFilesIn(lookupRoots(repoRoot).flatMap((root) => homeNames().map((home) => workflowDir(root, { home }))));
}

/**
 * Classify a local branch ref: `'present'` | `'absent'` | `'unknown'`.
 *
 * `git show-ref --verify --quiet refs/heads/<branch>` exits 0 when the ref
 * exists and 1 when it is confirmed absent (clean miss). Any other failure
 * (git not on PATH → ENOENT, not a repo → 128, etc.) is `'unknown'`.
 *
 * The orphan sweep archives a terminal workflow on an `'absent'` branch (the
 * branch was deleted, so there is no tip to judge), and judges one on a
 * `'present'` branch that is not checked out against that branch's tip
 * (`branchTip`). A probe failure (`'unknown'`) is treated conservatively —
 * leave the workflow — so a transient git error can never falsely archive a
 * workflow whose branch may still exist.
 */
export function branchRefState(repoRoot, branch) {
  if (typeof branch !== 'string' || branch.length === 0) return 'unknown';
  // Guard against malformed ref names FIRST: `git show-ref --verify --quiet`
  // exits 1 for BOTH a valid-but-missing ref AND an INVALID refname (spaces,
  // `..`, trailing `/`, `.lock`, etc.). Without this guard a corrupt stored
  // `git_baseline.branch` would misclassify as 'absent' and be swept.
  // `check-ref-format --branch` exits non-zero (128) for an invalid name and 0
  // for a valid one, isolating "invalid name" (→ unknown) from "valid + missing"
  // (the real 'absent' case). (Codex review P2.)
  try {
    execFileSync('git', ['check-ref-format', '--branch', branch], {
      cwd: repoRoot,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
  } catch {
    return 'unknown'; // invalid refname OR git probe failure → conservative
  }
  try {
    execFileSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], {
      cwd: repoRoot,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    return 'present';
  } catch (err) {
    // The name is valid (guard above), so exit 1 here == ref confirmed absent.
    // Everything else (ENOENT no-git, 128 not-a-repo) stays unknown → conservative.
    return err && err.status === 1 ? 'absent' : 'unknown';
  }
}

/**
 * Resolve a local branch's tip commit and its subject, or `null` when the ref
 * does not name a readable commit.
 *
 * The orphan sweep judges a terminal workflow on a branch that is not checked
 * out against this tip, never against HEAD (which belongs to another branch).
 * Call it only after `branchRefState` returned `'present'`; `null` here is the
 * conservative "leave it" answer, not "deleted".
 */
export function branchTip(repoRoot, branch) {
  if (typeof branch !== 'string' || branch.length === 0) return null;
  try {
    const sha = String(execFileSync(
      'git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`],
      { cwd: repoRoot, stdio: ['ignore', 'pipe', 'ignore'] },
    )).trim();
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha)) return null;
    const subject = String(execFileSync(
      'git', ['log', '-1', '--format=%s', sha],
      { cwd: repoRoot, stdio: ['ignore', 'pipe', 'ignore'] },
    )).replace(/\n$/, '');
    return { sha, subject };
  } catch {
    return null;
  }
}

/**
 * The checkout as the orphan sweep needs it: `{ state: 'branch', branch }`,
 * `{ state: 'detached' }` (confirmed: HEAD names no branch), or
 * `{ state: 'unknown' }` when git cannot say. `currentGitBranch` folds the last
 * two into `''`; the sweep must not, because without the checkout it cannot
 * tell which workflow the per-branch Stop path owns.
 *
 * `git symbolic-ref --quiet HEAD` exits 0 with `refs/heads/<branch>` (also on
 * an unborn branch), 1 when HEAD is detached, and 128 on failure.
 */
export function checkedOutBranch(repoRoot) {
  try {
    const ref = String(execFileSync('git', ['symbolic-ref', '--quiet', 'HEAD'], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'ignore'],
    })).replace(/\n$/, '');
    return ref.startsWith('refs/heads/')
      ? { state: 'branch', branch: ref.slice('refs/heads/'.length) }
      : { state: 'unknown' };
  } catch (err) {
    return err && err.status === 1 ? { state: 'detached' } : { state: 'unknown' };
  }
}

/**
 * `true` only when `tip` is a strict descendant of `baseline` — the branch
 * moved forward from where the workflow started. A branch reset below its
 * baseline, or rebased onto unrelated history, also differs from the baseline
 * but carries no evidence of the workflow's work, so it is `false`; so is any
 * probe failure.
 */
export function descendsFrom(repoRoot, baseline, tip) {
  if (typeof baseline !== 'string' || typeof tip !== 'string') return false;
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(baseline) || baseline === tip) return false;
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', baseline, tip], {
      cwd: repoRoot,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Probe the current git branch via `git branch --show-current`.
 *
 * Returns the branch name with only the transport `\n` trimmed —
 * ADR-0018 §sub-2 mandates byte-exact comparison, so any leading
 * or trailing whitespace inside the value is preserved verbatim.
 * Returns the empty string `''` when the repo is in detached-HEAD
 * state (git's documented behavior for `--show-current`) OR when
 * the probe fails for any reason (no git, not a repo, permission
 * error). Callers treat empty as "no branch context" and resolve to
 * null active workflow.
 */
export function currentGitBranch(repoRoot) {
  try {
    const buf = execFileSync('git', ['branch', '--show-current'], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return String(buf).replace(/\n$/, '');
  } catch {
    return '';
  }
}

/**
 * Lightweight `git_baseline.branch` extractor — scans the YAML
 * frontmatter without invoking the full `parseWorkflowFile` so that
 * `findActiveWorkflowByBranch` can still classify a file as
 * cross-branch even when the frontmatter has unrelated structural
 * problems. Returns the unquoted branch string, or `null` if the
 * extractor cannot locate a `git_baseline:` block followed by a
 * `  branch:` line. The caller MUST treat `null` as "branch unknown"
 * — never as "different branch".
 */
function extractFrontmatterBranch(text) {
  const lines = String(text).split('\n');
  let inFm = false;
  let inGitBaseline = false;
  for (const line of lines) {
    if (line === '---') {
      if (!inFm) {
        inFm = true;
        continue;
      }
      // Frontmatter close — stop scanning even if branch not yet found.
      return null;
    }
    if (!inFm) continue;
    if (line === 'git_baseline:') {
      inGitBaseline = true;
      continue;
    }
    if (inGitBaseline) {
      const m = line.match(/^ {2}branch:\s*(.+)$/);
      if (m) {
        const raw = m[1].trim();
        // Frontmatter writers JSON-stringify all scalars (yamlScalar);
        // bare values are tolerated for hand-written test fixtures.
        if (raw.startsWith('"') && raw.endsWith('"')) {
          try {
            return JSON.parse(raw);
          } catch {
            return null;
          }
        }
        return raw;
      }
      // Encountered a top-level (non-indented) key — out of the
      // git_baseline nested block.
      if (line && !line.startsWith('  ')) inGitBaseline = false;
    }
  }
  return null;
}

/**
 * Sanitize a path for inclusion in user-visible error messages.
 * Returns the basename in JSON-stringified form, which escapes
 * control characters / terminal escape sequences so an attacker-
 * controlled workflow filename cannot inject ANSI codes into hook
 * stderr or `cat "$FIND_ERR" >&2` output.
 */
function safeFilename(file) {
  return JSON.stringify(basename(file));
}

/**
 * Resolve the active workflow on a specific branch. Pure / no-lock —
 * MUST NOT acquire any lock so it is safe to call from inside
 * `createWorkflowUnderLock`, which already holds the directory lock.
 *
 * Behavior:
 *  - `branch` empty / null / undefined → return null (detached-HEAD
 *    equivalent; no branch context to anchor to).
 *  - 0 same-branch workflow files → return null.
 *  - 1 same-branch workflow file → return its absolute path.
 *  - ≥ 2 same-branch workflow files → throw.
 *
 * Malformed-file policy (sub-2 brainstorm decision: skip-malformed
 * with same-branch fail-closed):
 *  - Files whose lightweight branch extractor returns a value that
 *    does NOT match the queried branch are *cross-branch* (or have a
 *    different branch name) and are skipped silently — they cannot
 *    affect this branch's invariant.
 *  - Files whose lightweight extractor returns `null` are
 *    *branch-unknown*. The full `parseWorkflowFile` is then tried as
 *    a fallback. If that also throws, the function THROWS (fail
 *    closed) rather than skipping — a same-branch malformed file
 *    would otherwise let `createWorkflow` write a duplicate,
 *    bypassing the per-branch single-active invariant (Codex review
 *    P2).
 *  - `readFile` failure (permissions, FIFO, etc.) is also fail-closed
 *    for the same reason — branch identity is undeterminable.
 */
// One file reached through two names in a directory (a symlink to it) is one
// workflow; the name that is not a link is kept, so a writer is handed the file
// itself (ADR-0067 Decision 4, item 2).
function addPhysicalMatch(matching, file) {
  const index = matching.findIndex((m) => samePhysicalFile(m, file));
  if (index < 0) {
    matching.push(file);
    return;
  }
  try {
    if (lstatSync(matching[index]).isSymbolicLink() && !lstatSync(file).isSymbolicLink()) matching[index] = file;
  } catch {
    /* gone since the listing: keep the name already held */
  }
}

async function findActiveWorkflowByBranchInDir(dir, branch) {
  if (!branch) return null;
  const st = await pathStat(dir);
  if (!st) return null;
  let entries;
  try {
    entries = await readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  const files = entries
    .filter((name) => name.endsWith('.md') && !name.endsWith('.md.tmp'))
    .map((name) => join(dir, name))
    .sort();
  const matching = [];
  for (const file of files) {
    let text;
    try {
      // Through the frontmatter only, and regular files only: the scan runs
      // under a writer's lock across every worktree, so a FIFO or a long body
      // must not stall it (ADR-0067 Decision 4, item 2).
      text = readFrontmatterText(file);
    } catch (err) {
      // Gone since the listing: an archive moved it, so it is not active
      // (ADR-0067: another worktree's archive may run between the two).
      if (err.code === 'ENOENT') continue;
      throw new Error(
        `findActiveWorkflowByBranch: failed to read workflow file ${safeFilename(file)} ` +
          `(${err.code || err.message}). Cannot determine its branch — per-branch ` +
          `single-active invariant at risk (ADR-0018 §sub-2). Reconcile manually.`,
      );
    }
    // Not a regular file (a FIFO, a device, a directory): its branch cannot
    // be read, and runtime's readers report it as not a regular file, so the
    // writers refuse too, without waiting on it (ADR-0067 Decision 4, item 1).
    if (text === null) {
      throw new Error(
        `findActiveWorkflowByBranch: workflow file ${safeFilename(file)} is not a regular file. ` +
          'Cannot determine its branch — per-branch single-active invariant at risk (ADR-0018 §sub-2). ' +
          'Remove it or replace it with the workflow file.',
      );
    }
    const fmBranch = extractFrontmatterBranch(text);
    if (fmBranch !== null) {
      if (fmBranch === branch) addPhysicalMatch(matching, file);
      continue;
    }
    let fm;
    try {
      fm = parseWorkflowFile(text).frontmatter;
    } catch (err) {
      throw new Error(
        `findActiveWorkflowByBranch: cannot parse workflow file ${safeFilename(file)} ` +
          `(${err.message}). Branch identity is undeterminable — per-branch ` +
          `single-active invariant at risk (ADR-0018 §sub-2). Reconcile manually ` +
          `(repair or archive the file).`,
      );
    }
    if (
      fm &&
      fm.git_baseline &&
      typeof fm.git_baseline.branch === 'string' &&
      fm.git_baseline.branch === branch
    ) {
      addPhysicalMatch(matching, file);
    }
  }
  if (matching.length === 0) return null;
  if (matching.length === 1) return matching[0];
  throw new Error(
    `Per-branch single-active invariant violated: ${matching.length} workflow files on branch '${branch}'. ` +
      `ADR-0018 §sub-2 requires exactly one workflow per branch. ` +
      `Reconcile manually — keep one file, archive the rest.`,
  );
}

// The active workflow on `branch` under one state root, both homes.
async function findActiveWorkflowByBranchInRoot(root, branch) {
  // With legacy_homes off, the canonical home only; no legacy probe, no
  // dual-home ambiguity error.
  const canonical = await findActiveWorkflowByBranchInDir(
    workflowDir(root, { home: 'canonical' }),
    branch,
  );
  if (!capabilityOn('legacy_homes')) return canonical;
  const legacy = await findActiveWorkflowByBranchInDir(
    workflowDir(root, { home: 'legacy' }),
    branch,
  );
  // Both homes holding it is the dual-home ambiguity even when one home links
  // to the other: writes there are refused (resolveWorkflowStorage), and the
  // runtime readers report it the same way (ADR-0067 Decision 4, item 1).
  if (canonical && legacy) {
    throw new Error(
      `Ambiguous ${personaName()} workflow storage: both ${workflowDirRel()} and ` +
        `${legacyStateDirRel()}/workflows contain an active workflow on branch ` +
        `${JSON.stringify(branch)}. Reconcile or migrate before continuing.`,
    );
  }
  return canonical ?? legacy;
}

// The active workflow on `branch` across `roots`. One physical file reached
// twice counts once, under the name that is not a link, as within a home; two
// distinct files are an error naming both, never a choice (ADR-0067 Decision
// 4, item 2).
async function findActiveWorkflowByBranchInRoots(roots, branch) {
  const found = [];
  for (const root of roots) {
    const file = await findActiveWorkflowByBranchInRoot(root, branch);
    if (file) addPhysicalMatch(found, file);
  }
  if (found.length <= 1) return found[0] ?? null;
  throw new Error(
    `Ambiguous ${personaName()} workflow storage: ${found.length} active workflows on branch ` +
      `${JSON.stringify(branch)}: ${found.map((f) => JSON.stringify(f)).join(', ')}. One active workflow per ` +
      'branch holds across the state root and every checkout (ADR-0018 §sub-2, ADR-0067 Decision 1(a)): ' +
      'finish, finalize or archive one of them (docs/runbooks/state-root-cutover.md).',
  );
}

export async function findActiveWorkflowByBranch(repoRoot, branch) {
  if (!branch) return null;
  return findActiveWorkflowByBranchInRoots(lookupRoots(repoRoot), branch);
}

/**
 * Find the active workflow file on the current git branch, or null.
 *
 * Auto-probes the branch via `currentGitBranch(repoRoot)` and
 * delegates to `findActiveWorkflowByBranch`. Detached HEAD or
 * unreadable git state both produce a null return (no active
 * workflow).
 *
 * ADR-0018 §sub-2 — branch identity is the source of truth for
 * "active". `git checkout <branch>` swaps the active workflow
 * automatically; `git stash` is tree-only and leaves the active
 * workflow unchanged because branch is unchanged.
 */
export async function findActiveWorkflow(repoRoot) {
  const branch = currentGitBranch(repoRoot);
  return findActiveWorkflowByBranch(repoRoot, branch);
}

// ADR-0067 Decision 4, item 2 — the workflow file `<id>.md` in the workflows
// homes of the checkout's read set, the default state root's first, or null
// when none holds it. Two files holding the id are an error naming both, never
// a choice; an entry in the id's place that is not a regular file refuses too.
export async function resolveWorkflowById(repoRoot, workflowId) {
  const shape = new RegExp(`^(${[...VALID_VERBS].join('|')})-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$`);
  if (typeof workflowId !== 'string' || !shape.test(workflowId)) {
    throw new Error(`not a ${personaName()} workflow id: ${JSON.stringify(workflowId)}`);
  }
  const found = [];
  for (const root of lookupRoots(repoRoot)) {
    for (const home of homeNames()) {
      const candidate = workflowFilePath(root, workflowId, { home });
      const problem = workflowEntryProblem(candidate);
      if (problem === 'gone') continue;
      if (problem !== null) {
        throw new Error(`${personaName()} workflow storage: ${JSON.stringify(candidate)} is ${problem} (ADR-0067 Decision 4, item 1).`);
      }
      addPhysicalMatch(found, candidate);
    }
  }
  if (found.length > 1) {
    throw new Error(
      `Ambiguous ${personaName()} workflow storage: workflow ${workflowId} is held by ${found.length} files: ` +
        `${found.map((f) => JSON.stringify(f)).join(', ')} (ADR-0067 Decision 4, item 2).`,
    );
  }
  return found[0] ?? null;
}

// -----------------------------------------------------------------------------
// Frontmatter parse / serialize (schema=1)
//
// ADR-0011 §2 keys (in canonical order):
//   schema, workflow_id, persona, verb, profile, original_request,
//   started_at, updated_at, repo_root, git_baseline (branch/head/status_digest),
//   current_phase, next_action, tasks, host_history (list of {host, at, event}),
//   last_snapshot (at/trigger/status_digest, optional)

const FRONTMATTER_KEY_ORDER = [
  'schema',
  'workflow_id',
  'persona',
  'verb',
  'profile',
  'original_request',
  'started_at',
  'updated_at',
  'repo_root',
  'git_baseline',
  'current_phase',
  'next_action',
  'tasks',
  'host_history',
  'last_snapshot',
  // ADR-0017 schema 1.1 additions — all optional, additive.
  'latest_checkpoint',     // sub-decision 2
  'pending_ensemble',      // sub-decision 4 (paired with ensemble_results)
  'ensemble_results',      // sub-decision 4
  'terminal_marker',       // sub-decision 5
  'child_completions',     // sub-decision 5 (A4 transitive)
  // The ADR-0019 cross-plugin parent-linkage keys (parent_workflow /
  // originating_subtask / parent_detached) belong to dispatch_target and sit
  // here only when it is on (frontmatterKeyOrder below). With it off, a file
  // carrying them is an unknown-additive-key case for the forward-compat
  // carrier (ADR-0066 Decision 3).
  // ADR-0020 schema 1.1 workflow-shape discriminator (PR 2, additive).
  // Always-written at create-time with 'verb-chain' default; lifecycle
  // macro workflows (the persona's `start` macro) write 'start'.
  'workflow_type',
  // ADR-0028 §Layer-2 schema 1.2 commit_manifest (additive optional).
  // Written by recordComposedFile / recordRefineFile; consumed by
  // Phase 7 staging (Layer 3) to intersect against `git_changes`.
  'commit_manifest',
  // ADR-0028 §P10 parent_writeback_at (dispatch_target) sits here only when
  // the capability is on (frontmatterKeyOrder below).
  // ADR-0063 D6 schema 1.4 (additive optional, ADR-0066 Decision 7). Flat
  // top-level scalars, not a nested block, so that a 1.3 reader carries them
  // through its forward-compat carrier instead of rejecting the file. An
  // absent key means null. They stay at the tail so that carrier re-emits
  // them in place, byte for byte.
  'next_step_kind',
  'next_step_verb',
  'next_step_confidence',
  'awaiting_owner_gate',
  'awaiting_owner_since',
  'awaiting_owner_pointer',
];

// dispatch_target's frontmatter keys (ADR-0019 PR-A, ADR-0028 §P10, ADR-0067
// Decision 3): known, ordered and validated only for a persona that declares
// the capability on. parent_workflow + originating_subtask, and
// parent_workflow_path when recorded, are immutable once set at create-time
// (ADR-0019 §3); parent_detached is set by the orchestrator's /finalize·/abort
// detach pass (§5); parent_writeback_at is the P10 write-ahead marker.
const PARENT_LINKAGE_KEYS = Object.freeze(['parent_workflow', 'originating_subtask', 'parent_detached']);
const DISPATCHED_KEYS = Object.freeze(['dispatched_branch', 'dispatched_verb', 'dispatched_profile', 'dispatched_topic']);
// `verify_attempt` binds the step that last wrote the workflow under an
// autopilot run to the handoff it left (admitAttempt), and outlives the
// request itself: a request and its results go when a verb ends with
// another next step, the mark does not.
const VERIFY_RECORD_KEYS = Object.freeze(['verify_request', 'verify_results']);
const VERIFY_KEYS = Object.freeze(['verify_attempt', 'verify_handoff', ...VERIFY_RECORD_KEYS]);
const PERSONA_OPERATIONS_KEY = 'persona_operations';
// The JSON-document scalars: decoded at parse, encoded at serialize.
const JSON_DOCUMENT_KEYS = Object.freeze([...VERIFY_KEYS, PERSONA_OPERATIONS_KEY]);
let keyOrderCache = null;
function frontmatterKeyOrder() {
  if (keyOrderCache !== null) return keyOrderCache;
  const order = [...FRONTMATTER_KEY_ORDER];
  if (capabilityOn('dispatch_target')) {
    order.splice(order.indexOf('workflow_type'), 0, ...PARENT_LINKAGE_KEYS);
    order.splice(order.indexOf('next_step_kind'), 0, 'parent_writeback_at');
    // ADR-0067 Decision 3 — the macro file's path, an optional flat scalar
    // that needs no schema version. It is last, where a reader that does not
    // know it writes it back through its forward-compat carrier (after every
    // key it knows), so that reader's write leaves it byte for byte (the
    // ADR-0063 S1 note).
    order.push('parent_workflow_path');
    // ADR-0067 Decision 4, item 5 — the selection /orchestrator:next's Phase 1
    // made, recorded at create beside the parent linkage and immutable: every
    // path that binds this workflow to its subtask compares it. Flat scalars
    // at the tail, as parent_workflow_path, for the same carrier reason.
    order.push(...DISPATCHED_KEYS);
  }
  // ADR-0067 Decision 8 — the run id a conflict gate records. Last of all,
  // for the same carrier reason: a reader that does not know it re-emits it
  // after every key it knows, so its write leaves it in place.
  order.push('awaiting_owner_run_id');
  // ADR-0068 Decision 5 — a step's request for checks and the driver's results
  // against it: one JSON document each, in a double-quoted scalar, after every
  // other key, so a reader that does not know them carries them through its
  // forward-compat carrier byte for byte once the next step is no longer
  // `verify` (lib/verify.mjs).
  order.push(...VERIFY_KEYS);
  // ADR-0068 Decision 2, item 9 (implementation note of 2026-10-25, N4) —
  // the persona operations open on a macro's child: one JSON document in a
  // double-quoted scalar, last of all, so a reader that does not know it
  // (an earlier release, or a persona with dispatch_target off) carries it
  // through its forward-compat carrier byte for byte.
  if (capabilityOn('dispatch_target')) order.push(PERSONA_OPERATIONS_KEY);
  // C163 A1a (ADR-0023, implementation note of 2026-11-05) — one outcome per
  // review attempt: the JSON text of one document in a double-quoted scalar,
  // last of all, so a reader that does not know it carries it through its
  // forward-compat carrier byte for byte. It stays text here (decoded by
  // lib/review-attempts.mjs on demand), so a document this reader cannot use
  // never makes the workflow unreadable: it reads `unknown`.
  order.push(REVIEW_ATTEMPTS_KEY);
  // C163 A1b (ADR-0063 and ADR-0028, implementation notes of 2026-11-07) —
  // the owner's acceptance of one review outcome that holds a commit back:
  // the JSON text of one document in a double-quoted scalar, after the
  // attempts, for the same carrier reason. Text here too, decoded by
  // lib/review-attempts.mjs on demand: one this reader cannot use accepts
  // nothing, and the workflow stays readable.
  order.push(REVIEW_ACCEPTANCE_KEY);
  // C163 A2b (ADR-0069) — what ties each review to its change, and the owner's
  // acceptance of a comparison: JSON text in double-quoted scalars, last of
  // all, for the same carrier reason. A reader older than them carries them,
  // and goes on reading its outcomes as A1b does (Decision 4).
  order.push(REVIEW_BINDINGS_KEY);
  order.push(REVIEW_BINDING_ACCEPTANCE_KEY);
  // C176 (ADR-0063, amendment of 2026-11-09) — the critique cap's count and
  // limit: flat integers, last of all, for the same carrier reason.
  if (capabilityOn('dispatch_target')) order.push(...CRITIQUE_ROUND_KEYS);
  // ADR-0072 groundwork — the latest critique's structured outcome under an
  // autopilot run: the JSON text of one document in a double-quoted scalar,
  // last of all, for the same carrier reason (lib/critique-outcome.mjs). Text
  // here, decoded on demand: one this reader cannot use reads unknown, and the
  // workflow stays readable.
  if (capabilityOn('dispatch_target')) order.push(CRITIQUE_OUTCOME_KEY);
  // ADR-0073 Decision 1 (implementation note of 2026-12-06) — the refine-run
  // record: the JSON text of one document in a double-quoted scalar, last of
  // all, for the same carrier reason (lib/refine-runs.mjs). Text here,
  // decoded on demand: one this reader cannot use reads unreadable, is never
  // overwritten, and the workflow stays readable.
  order.push(REFINE_RUNS_KEY);
  // ADR-0074 Decision 7, item 2 (implementation note of 2026-12-06) — the
  // continuation records (lib/continuation-records.mjs), read before any
  // writer emits them: flat scalars and JSON documents in double-quoted
  // scalars, last of all, for the same carrier reason. Every persona reads
  // them; the documents stay text here, decoded on demand.
  order.push(...PERSONA_CONTINUATION_KEYS);
  // ADR-0073 Decision 5 (implementation note of 2026-12-11) — the record of
  // each write to a document's closing Known limits section: the JSON text of
  // one document in a double-quoted scalar, last of all, for the same carrier
  // reason (lib/known-limits.mjs). Text here, decoded on demand: one this
  // reader cannot use is never overwritten, and the workflow stays readable.
  order.push(KNOWN_LIMITS_KEY);
  // ADR-0073 Decision 3 (implementation note of 2026-12-15) — the refine-cap
  // gate's record (lib/refine-cap.mjs): the JSON text of one document in a
  // double-quoted scalar, last of all, for the same carrier reason. Every
  // persona reads it.
  order.push(REFINE_CAP_KEY);
  // ADR-0073 Decision 5, item 2 and Decision 3, exit (c) (implementation note
  // of 2026-12-13) — the engineer's code limits record and the owner's
  // decision to commit after an incomplete refine run: JSON documents in
  // double-quoted scalars, last of all, for the same carrier reason
  // (lib/code-limits.mjs, lib/refine-runs.mjs). commit_surface's alone: the
  // founder and the designer carry them unread.
  if (capabilityOn('commit_surface')) order.push(CODE_LIMITS_KEY, REFINE_COMMIT_OVERRIDE_KEY);
  keyOrderCache = Object.freeze(order);
  return keyOrderCache;
}

// ADR-0028 §Forward-compat (PR5) — invisible carrier for unknown additive
// frontmatter keys observed when a 1.x reader meets a 1.y file with y > x.
// The parser stashes `[{key, value, raw}]` in file-encounter order; the
// serializer re-emits them at the tail (after all known FRONTMATTER_KEY_ORDER
// entries, before the closing `---`). Symbol-keyed so `Object.keys(fm)`
// and `key in fm` checks remain blind to it — existing closed-schema gates
// (parseWorkflowFile post-loop and serializeFrontmatter trailing check) keep
// rejecting truly-malformed non-additive deviations without false-positives.
//
// Carrier entry shape: `{key, value, raw}`. `value` is the parsed scalar
// for consumer-side typed access (e.g., diagnostic `state.mjs read` JSON
// surfaces it as `_forward_compat_unknowns`). `raw` is the original
// post-colon line tail (verbatim YAML scalar literal) — the serializer
// emits `${key}: ${raw}` to round-trip byte-identical for inline forms
// the parseScalar/yamlScalar pipeline does not preserve (notably bare `[]`
// and `{}` which permissive-fallback to strings then re-emit as quoted).
//
// Scope: scalar inline values only. Block-style unknown keys (list-of-
// objects, nested object) remain rejected at parse time with a forward-
// compat-aware error message — the present additive precedents
// (`workflow_type`, `commit_manifest`, `parent_writeback_at`, …) are all
// scalars, and raw block-line preservation requires comment/indent fidelity
// outside the current parser's design (line-split-on-`\n`, no comment
// support).
//
// Position fidelity: tail-emit. The ADR §Forward-compat text describes
// "ideally in their original key-order position" as soft — all current
// known additive keys cluster at the end of FRONTMATTER_KEY_ORDER, so
// tail-emit matches the disk shape for every realistic 1.x → 1.y pair.
// A future midstream additive that breaks this assumption can revisit.
export const FORWARD_COMPAT_UNKNOWNS = Symbol('forward_compat_unknowns');

// The optional-key set across schemas 1.1 (ADR-0017 + ADR-0019 + ADR-0020)
// and 1.2 (ADR-0028 §Layer-2 `commit_manifest`) is enforced implicitly by
// `FRONTMATTER_KEY_ORDER` (closed-schema gate) + the per-field validators in
// `validateSchema11Fields`. A separately maintained "optional keys" set
// previously lived here as `SCHEMA_1_1_OPTIONAL_KEYS` but was unreferenced
// dead code (Codex peer review G4); deleting it removes a stale parallel
// source of truth.

// Per-entry field order for list-of-objects schema 1.1 frontmatter keys.
// The first field name doubles as the discriminator that opens a `- ` list
// item in the YAML emit; remaining fields are continuation lines.
// `host_history` is structurally similar but lives in schema 1; its key
// order stays inline in `serializeFrontmatter` for readability.
const ENTRY_KEYS_BY_LIST_KEY = Object.freeze({
  pending_ensemble: ['phase', 'ensemble_type', 'run_id', 'started_at'],
  ensemble_results: [
    'phase',
    'ensemble_type',
    'run_id',
    'verdict',
    'summary',
    'completed_at',
    'codex_session_id',
  ],
  child_completions: ['child_id', 'spawned_at', 'commit', 'closed_at'],
  // ADR-0028 §Layer-2 schema 1.2 — commit_manifest entries record which
  // verb sub-step touched each file so Phase 7 staging can intersect the
  // manifest against `git_changes`. All four keys are required at write
  // time (no optional subkeys); see OPTIONAL_ENTRY_KEYS_BY_LIST_KEY below.
  commit_manifest: ['path', 'phase', 'op', 'recorded_at'],
});

// Subkeys that may legitimately be missing per ADR-0017 + ADR-0028:
// - `child_completions[*].commit` and `.closed_at` — present only after
//   the child workflow terminates.
// - `ensemble_results[*].codex_session_id` — best-effort surface; nullable.
// - `commit_manifest[*]` — all keys required (no optional subkeys); the
//   record helpers fill all four at write time.
// Co-located with ENTRY_KEYS_BY_LIST_KEY so the two pieces of the spec
// stay together (Codex review M2 — schema-correctness perspective).
const OPTIONAL_ENTRY_KEYS_BY_LIST_KEY = Object.freeze({
  pending_ensemble: new Set(),
  ensemble_results: new Set(['codex_session_id']),
  child_completions: new Set(['commit', 'closed_at']),
  commit_manifest: new Set(),
});

function yamlScalar(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Cannot serialize non-finite number: ${value}`);
    }
    return String(value);
  }
  const s = String(value);
  // Force double-quoted scalar for safety — handles colons, hash, leading/trailing
  // whitespace, escape chars, multiline, anchors, tags, etc.
  // JSON string output is a valid YAML 1.2 double-quoted scalar.
  return JSON.stringify(s);
}

function serializeFrontmatter(fm) {
  const lines = ['---'];

  for (const key of frontmatterKeyOrder()) {
    if (!(key in fm)) continue;
    const value = fm[key];

    if (key === 'git_baseline') {
      lines.push(`${key}:`);
      lines.push(`  branch: ${yamlScalar(value.branch)}`);
      lines.push(`  head: ${yamlScalar(value.head)}`);
      lines.push(`  status_digest: ${yamlScalar(value.status_digest)}`);
      continue;
    }

    if (key === 'last_snapshot') {
      lines.push(`${key}:`);
      lines.push(`  at: ${yamlScalar(value.at)}`);
      lines.push(`  trigger: ${yamlScalar(value.trigger)}`);
      lines.push(`  status_digest: ${yamlScalar(value.status_digest)}`);
      continue;
    }

    if (key === 'latest_checkpoint') {
      // ADR-0017 sub-decision 2 — block-style {at, summary} (last_snapshot pattern).
      lines.push(`${key}:`);
      lines.push(`  at: ${yamlScalar(value.at)}`);
      lines.push(`  summary: ${yamlScalar(value.summary)}`);
      continue;
    }

    if (key === 'terminal_marker') {
      // ADR-0017 sub-decision 5 — scalar boolean. Default off; gates auto-archive.
      // Refuse silent type coercion at the write boundary (Codex/Schema
      // review M5/M6) — a stringy "false" must NOT round-trip as `true`.
      if (typeof value !== 'boolean') {
        throw new Error(
          `terminal_marker must be a boolean (got ${typeof value} ${JSON.stringify(value)})`,
        );
      }
      lines.push(`${key}: ${yamlScalar(value)}`);
      continue;
    }

    if (
      key === 'pending_ensemble' ||
      key === 'ensemble_results' ||
      key === 'child_completions' ||
      key === 'commit_manifest'                                       // ADR-0028 §Layer-2
    ) {
      // ADR-0017 sub-decisions 4/5 + ADR-0028 §Layer-2 — list-of-objects
      // (host_history pattern).
      // Field order per entry is fixed below. Optional subkeys (per
      // OPTIONAL_ENTRY_KEYS_BY_LIST_KEY) whose value is `null` /
      // `undefined` are omitted from emit so the parsed shape preserves
      // the "absent vs explicitly null" distinction (Codex review MINOR
      // on yamlScalar(null) → empty string).
      if (!Array.isArray(value)) {
        throw new Error(`${key} must be an array, got ${typeof value}`);
      }
      if (value.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        const entryKeys = ENTRY_KEYS_BY_LIST_KEY[key];
        const optional = OPTIONAL_ENTRY_KEYS_BY_LIST_KEY[key] ?? new Set();
        for (const entry of value) {
          // Determine the first field that has a non-null value — that
          // is the line that opens the list item with `- key: val`.
          // (Required keys must be present per validateFrontmatter, so
          // `entryKeys[0]` is always emittable in practice; the
          // null-skip rule only ever drops optional keys mid-entry.)
          let opened = false;
          for (const k of entryKeys) {
            const v = entry[k];
            if (v === null || v === undefined) {
              if (optional.has(k)) continue;
              // Required key missing — surface immediately rather than
              // emitting an empty placeholder that would silently pass
              // round-trip (Codex MAJOR M3/M4 — required field gate at
              // write boundary).
              throw new Error(
                `Missing required entry key ${key}[*].${k} ` +
                `(required by ADR-0017 / ADR-0028 §Layer-2)`,
              );
            }
            if (!opened) {
              lines.push(`  - ${k}: ${yamlScalar(v)}`);
              opened = true;
            } else {
              lines.push(`    ${k}: ${yamlScalar(v)}`);
            }
          }
        }
      }
      continue;
    }

    if (JSON_DOCUMENT_KEYS.includes(key)) {
      // ADR-0068 Decisions 2 and 5 — a JSON document in one double-quoted scalar.
      lines.push(`${key}: ${yamlScalar(JSON.stringify(value))}`);
      continue;
    }

    if (key === 'tasks') {
      // ADR-0011 §2 example shows `tasks: []` empty list at bootstrap.
      // Tasks-as-objects layout deferred — Stage 2 minimal stores task IDs only
      // as a flat string array. If non-empty, render as a YAML flow sequence.
      if (!Array.isArray(value)) {
        throw new Error(`tasks must be an array, got ${typeof value}`);
      }
      if (value.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const t of value) {
          lines.push(`  - ${yamlScalar(t)}`);
        }
      }
      continue;
    }

    if (key === 'host_history') {
      if (!Array.isArray(value)) {
        throw new Error(`host_history must be an array, got ${typeof value}`);
      }
      if (value.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const entry of value) {
          lines.push(`  - host: ${yamlScalar(entry.host)}`);
          lines.push(`    at: ${yamlScalar(entry.at)}`);
          lines.push(`    event: ${yamlScalar(entry.event)}`);
        }
      }
      continue;
    }

    lines.push(`${key}: ${yamlScalar(value)}`);
  }

  // ADR-0028 §Forward-compat (PR5) — re-emit unknown additive scalar keys
  // stashed by parseWorkflowFile. Tail position matches the disk shape for
  // every realistic 1.x → 1.y pair (all current known additives cluster at
  // the end of FRONTMATTER_KEY_ORDER); see the FORWARD_COMPAT_UNKNOWNS
  // declaration above for the position-fidelity rationale.
  //
  // Emit prefers `raw` (verbatim line tail from the parser) over re-
  // serializing `value` — this keeps inline `[]`, `{}`, and any future
  // YAML scalar literal that parseScalar/yamlScalar do not round-trip
  // byte-identical (Codex local review M2). When carrier entries are
  // constructed programmatically (no parser-side `raw`), fall back to
  // yamlScalar(value) — the value-type assumption is the same as for
  // known scalar keys (string/number/boolean).
  const unknowns = fm[FORWARD_COMPAT_UNKNOWNS];
  if (Array.isArray(unknowns)) {
    for (const entry of unknowns) {
      const { key, value, raw } = entry;
      const lineTail = typeof raw === 'string' ? raw : yamlScalar(value);
      lines.push(`${key}: ${lineTail}`);
    }
  }

  // Drop frontmatter keys not in canonical order — schemas 1, 1.1, 1.2, and
  // 1.3 are all closed (ADR-0011 §2 + ADR-0017 + ADR-0028). Unknown keys
  // that arrived through the structured carrier above are already emitted;
  // any remaining string-keyed unknowns indicate a hand-rolled caller error.
  for (const key of Object.keys(fm)) {
    if (!frontmatterKeyOrder().includes(key)) {
      throw new Error(
        `Unknown frontmatter key: ${key}. ADR-0011 §2 schema=1 / ADR-0017 schema=1.1 / ADR-0028 schema=1.2 / ADR-0028 PR3 schema=1.3 are closed; ADR-0028 §Forward-compat (PR5) routes scalar unknowns to FORWARD_COMPAT_UNKNOWNS Symbol carrier.`,
      );
    }
  }

  lines.push('---');
  return lines.join('\n');
}

/**
 * Parse the frontmatter block at the start of a workflow file. Returns
 * { frontmatter, body, frontmatterRaw }. Throws on malformed structure.
 *
 * The parser accepts only the shape produced by serializeFrontmatter
 * above — unknown keys throw, mis-indented blocks throw. This is a
 * round-trip parser, not a general YAML parser. `validate: false` skips the
 * schema's checks (the continue check's classifying parse alone passes it,
 * ADR-0074 Decision 5, item 1): its record is never written back.
 */
export function parseWorkflowFile(text, { validate = true } = {}) {
  if (!text.startsWith('---\n')) {
    throw new Error('Missing frontmatter open delimiter (expected "---\\n" at file start).');
  }
  const after = text.slice(4);
  const closeIdx = after.indexOf('\n---\n');
  if (closeIdx === -1) {
    throw new Error('Missing frontmatter close delimiter (expected "\\n---\\n").');
  }
  const fmText = after.slice(0, closeIdx);
  const body = after.slice(closeIdx + 5);                          // skip "\n---\n"

  const fm = {};
  const lines = fmText.split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line === '') {
      i += 1;
      continue;
    }
    if (line.startsWith('  ')) {
      throw new Error(`Unexpected indented line at top level: ${JSON.stringify(line)}`);
    }
    const colon = line.indexOf(':');
    if (colon === -1) {
      throw new Error(`Malformed frontmatter line: ${JSON.stringify(line)}`);
    }
    const key = line.slice(0, colon);
    let rest = line.slice(colon + 1);
    if (rest.startsWith(' ')) rest = rest.slice(1);

    if (rest === '') {
      // Block-style nested value
      if (
        key === 'git_baseline' ||
        key === 'last_snapshot' ||
        key === 'latest_checkpoint'                                  // ADR-0017 sub-2
      ) {
        const sub = {};
        i += 1;
        while (i < lines.length && lines[i].startsWith('  ') && !lines[i].startsWith('    ')) {
          const subLine = lines[i].slice(2);
          const subColon = subLine.indexOf(':');
          if (subColon === -1) {
            throw new Error(`Malformed nested frontmatter line: ${JSON.stringify(lines[i])}`);
          }
          const subKey = subLine.slice(0, subColon);
          let subVal = subLine.slice(subColon + 1);
          if (subVal.startsWith(' ')) subVal = subVal.slice(1);
          sub[subKey] = parseScalar(subVal);
          i += 1;
        }
        fm[key] = sub;
        continue;
      }
      if (
        key === 'host_history' ||
        key === 'tasks' ||
        key === 'pending_ensemble' ||                                // ADR-0017 sub-4
        key === 'ensemble_results' ||                                // ADR-0017 sub-4
        key === 'child_completions' ||                               // ADR-0017 sub-5
        key === 'commit_manifest'                                    // ADR-0028 §Layer-2
      ) {
        // Block-style list
        const list = [];
        i += 1;
        while (i < lines.length && lines[i].startsWith('  - ')) {
          const firstItemLine = lines[i].slice(4);
          if (firstItemLine.includes(': ')) {
            // Object item — collect contiguous indented lines
            const item = {};
            const fcolon = firstItemLine.indexOf(':');
            const fkey = firstItemLine.slice(0, fcolon);
            let fval = firstItemLine.slice(fcolon + 1);
            if (fval.startsWith(' ')) fval = fval.slice(1);
            item[fkey] = parseScalar(fval);
            i += 1;
            while (
              i < lines.length &&
              lines[i].startsWith('    ') &&
              !lines[i].startsWith('  - ')
            ) {
              const cont = lines[i].slice(4);
              const ccolon = cont.indexOf(':');
              if (ccolon === -1) {
                throw new Error(`Malformed list-item continuation: ${JSON.stringify(lines[i])}`);
              }
              const ck = cont.slice(0, ccolon);
              let cv = cont.slice(ccolon + 1);
              if (cv.startsWith(' ')) cv = cv.slice(1);
              item[ck] = parseScalar(cv);
              i += 1;
            }
            list.push(item);
          } else {
            // Scalar item
            list.push(parseScalar(firstItemLine));
            i += 1;
          }
        }
        fm[key] = list;
        continue;
      }
      // ADR-0028 §Forward-compat (PR5) — block-style unknown keys remain
      // rejected. The current parser is line-oriented (split on `\n`, no
      // comment handling), so verbatim raw-line preservation for a block
      // value requires structural changes outside this PR's scope.
      throw new Error(
        `Empty value for unrecognized block key: ${key}. ADR-0028 §Forward-compat read-tolerance supports scalar additive keys only; block-style unknown keys remain a closed-schema rejection.`,
      );
    }

    // Inline scalar
    if (
      rest === '[]' &&
      (key === 'tasks' ||
        key === 'host_history' ||
        key === 'pending_ensemble' ||                                // ADR-0017 sub-4
        key === 'ensemble_results' ||                                // ADR-0017 sub-4
        key === 'child_completions' ||                               // ADR-0017 sub-5
        key === 'commit_manifest')                                   // ADR-0028 §Layer-2
    ) {
      fm[key] = [];
      i += 1;
      continue;
    }
    // ADR-0028 §Forward-compat (PR5) — unknown scalar additive keys are
    // stashed under the Symbol carrier so the post-loop closed-schema gate
    // doesn't false-positive. Schema-version acceptance happens later in
    // validateFrontmatter via isSupportedSchema(); stashing here is
    // unconditional because we don't yet know fm.schema (the field may
    // appear after another key in file order). validateFrontmatter rejects
    // the entire file if the schema is non-1.x, which is the correct
    // boundary — closed-schema rejection still applies to non-additive
    // deviations and unknown majors per ADR-0028 §Forward-compat rule 3.
    //
    // Empty key gate (Codex local review m1) — `: value` produces
    // `key === ''`; reject explicitly so a malformed line cannot smuggle
    // a nameless entry into the carrier and round-trip out as invalid YAML.
    if (key === '') {
      throw new Error(
        `Empty frontmatter key (line ${i}). ADR-0011 §2 forbids nameless keys; ADR-0028 §Forward-compat (PR5) does not relax this.`,
      );
    }
    if (!frontmatterKeyOrder().includes(key)) {
      const carrier = fm[FORWARD_COMPAT_UNKNOWNS] ??= [];
      // Preserve the raw post-colon line tail so round-trip emit matches
      // the original byte-for-byte. parseScalar's permissive fallback
      // returns the string `'[]'` for an inline empty list, which would
      // re-emit as `"[]"` (quoted) and silently change a future minor's
      // list-typed additive into a string. The `raw` field bypasses that
      // round-trip; `value` retains the parsed form for consumer ergonomics.
      carrier.push({ key, value: parseScalar(rest), raw: rest });
      i += 1;
      continue;
    }
    // ADR-0074 Decision 7, item 2 — a continuation key given twice is a
    // read error: a later value would otherwise hide the first one, which
    // another reader may have taken.
    if (CONTINUATION_KEY_SET.has(key) && Object.hasOwn(fm, key)) {
      throw new Error(`Frontmatter key ${key} appears twice (ADR-0074 Decision 7, item 2)`);
    }
    // ADR-0073 Decision 3 (implementation note of 2026-12-13) — so is a
    // record the commit hold reads: a second refine-run record, code limits
    // record or commit override would hide the first (an incomplete run).
    if (HOLD_RECORD_KEYS.has(key) && Object.hasOwn(fm, key)) {
      throw new Error(`Frontmatter key ${key} appears twice (ADR-0073 Decision 3)`);
    }
    fm[key] = parseScalar(rest);
    i += 1;
  }

  // Surface unknown keys per closed-schema rule. Schema 1.1 (ADR-0017) and
  // 1.2 (ADR-0028 §Layer-2 `commit_manifest`) expand the known set additively;
  // ADR-0028 §Forward-compat (PR5) routes scalar unknowns to the Symbol
  // carrier above so this gate only catches non-Symbol shape violations
  // (e.g., a directly-set fm['foo'] from a hand-rolled caller).
  for (const key of Object.keys(fm)) {
    if (!frontmatterKeyOrder().includes(key)) {
      throw new Error(
        `Unknown frontmatter key: ${key}. ADR-0011 §2 schema=1 / ADR-0017 schema=1.1 / ADR-0028 schema=1.2 / ADR-0028 PR3 schema=1.3 are closed; ADR-0028 §Forward-compat (PR5) routes scalar unknowns to FORWARD_COMPAT_UNKNOWNS Symbol carrier.`,
      );
    }
  }

  // ADR-0068 Decisions 2 and 5 — the verify scalars and the persona
  // operations hold JSON documents; the validator below reads the decoded
  // objects. Only a key this persona knows is decoded: with dispatch_target
  // off, persona_operations stays in the carrier, opaque.
  for (const key of JSON_DOCUMENT_KEYS) {
    if (!(key in fm)) continue;
    if (typeof fm[key] !== 'string') throw new Error(`${key} must be a JSON document in a double-quoted scalar`);
    try {
      fm[key] = JSON.parse(fm[key]);
    } catch (err) {
      throw new Error(`${key} is not JSON (${err.message})`);
    }
  }

  // Schema + required-field + nested-key validation per ADR-0011 §2.
  // Without this, future-schema or hand-edited workflow files could be
  // mutated and rewritten as if they were valid schema=1 (Codex Round 1
  // MAJOR #9 + #10).
  if (validate) validateFrontmatter(fm);

  return { frontmatter: fm, body };
}

/**
 * Strict ADR-0011 §2 schema=1 / ADR-0017 schema=1.1 / ADR-0028 schema=1.2/1.3
 * validation. Called at parse-before-mutate boundaries. Throws on any
 * deviation from the closed schema set. Schemas 1.1 and 1.2 are additive;
 * the schema-1 required key set is unchanged, and 1.1/1.2 keys are all
 * optional.
 */
function validateFrontmatter(fm) {
  // ADR-0028 §Forward-compat (PR5) — accept via predicate, not closed Set.
  // The Set continues to enumerate explicitly-known minors for telemetry /
  // diagnostic purposes (and existing tests assert its contents); the
  // gate that the parser actually runs is the open-ended 1.x predicate.
  if (!isSupportedSchema(fm.schema)) {
    const knownMinors = [...SUPPORTED_SCHEMA_VERSIONS]
      .map((v) => JSON.stringify(v))
      .join(', ');
    throw new Error(
      `Unsupported schema version: ${JSON.stringify(fm.schema)}. ` +
      `ADR-0028 §Forward-compat accepts the number 1 (legacy) and any "1.y" minor; ` +
      `unknown majors (e.g., "2.0"), the bare string "1", and malformed minors are rejected. ` +
      `Explicitly-known minors as of this build: ${knownMinors}.`,
    );
  }
  const REQUIRED = [
    'schema', 'workflow_id', 'persona', 'verb', 'profile',
    'original_request', 'started_at', 'updated_at', 'repo_root',
    'git_baseline', 'current_phase', 'next_action', 'tasks', 'host_history',
  ];
  for (const k of REQUIRED) {
    if (!(k in fm)) {
      throw new Error(`Missing required frontmatter field: ${k}`);
    }
  }
  if (typeof fm.workflow_id !== 'string' || fm.workflow_id.length === 0) {
    throw new Error('workflow_id must be a non-empty string');
  }
  validateVerb(fm.verb);
  if (typeof fm.persona !== 'string') {
    throw new Error('persona must be a string');
  }

  // git_baseline nested keys
  validateNestedShape(fm, 'git_baseline', ['branch', 'head', 'status_digest']);

  // tasks
  if (!Array.isArray(fm.tasks)) {
    throw new Error('tasks must be an array');
  }

  // host_history list-of-objects
  if (!Array.isArray(fm.host_history)) {
    throw new Error('host_history must be an array');
  }
  const HH_KEYS = ['host', 'at', 'event'];
  for (let i = 0; i < fm.host_history.length; i++) {
    const entry = fm.host_history[i];
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`host_history[${i}] must be an object`);
    }
    for (const k of Object.keys(entry)) {
      if (!HH_KEYS.includes(k)) {
        throw new Error(
          `Unknown nested key host_history[${i}].${k}. Expected: ${HH_KEYS.join(', ')}.`,
        );
      }
    }
    for (const k of HH_KEYS) {
      if (!(k in entry)) {
        throw new Error(`Missing nested key host_history[${i}].${k}`);
      }
    }
    validateHost(entry.host);
    validateHookEvent(entry.event);
  }

  // last_snapshot (optional)
  if ('last_snapshot' in fm) {
    validateNestedShape(fm, 'last_snapshot', ['at', 'trigger', 'status_digest']);
    validateSnapshotTrigger(fm.last_snapshot.trigger);
  }

  // ADR-0017 schema 1.1 optional fields. All gates are independent — a
  // schema-1 file with no ADR-0017 keys passes validation unchanged.
  validateSchema11Fields(fm);
}

/**
 * Validate the ADR-0017 schema-1.1 optional fields. Each field's nested
 * shape and value-types are checked when present. The function is silent
 * when a field is absent; ADR-0017 makes 1.1 keys optional.
 */
function validateSchema11Fields(fm) {
  if ('latest_checkpoint' in fm) {
    validateNestedShape(fm, 'latest_checkpoint', ['at', 'summary']);
    if (typeof fm.latest_checkpoint.at !== 'string') {
      throw new Error('latest_checkpoint.at must be a string');
    }
    if (typeof fm.latest_checkpoint.summary !== 'string') {
      throw new Error('latest_checkpoint.summary must be a string');
    }
  }

  if ('terminal_marker' in fm) {
    if (typeof fm.terminal_marker !== 'boolean') {
      throw new Error('terminal_marker must be a boolean');
    }
  }

  validateListOfObjectsField(fm, 'pending_ensemble');
  validateListOfObjectsField(fm, 'ensemble_results');
  validateListOfObjectsField(fm, 'child_completions');
  // ADR-0028 §Layer-2 schema 1.2
  validateListOfObjectsField(fm, 'commit_manifest');
  // dispatch_target's keys are schema keys only with the capability on
  // (frontmatterKeyOrder); with it off they fall through to the
  // forward-compat unknown-key carrier and are not validated here
  // (ADR-0066 Decision 3).
  if (capabilityOn('dispatch_target')) {
    // C176 — the critique cap: non-negative integers, the limit at least 1.
    for (const key of CRITIQUE_ROUND_KEYS) {
      if (!(key in fm)) continue;
      const min = key === 'critique_round_limit' ? 1 : 0;
      if (!Number.isInteger(fm[key]) || fm[key] < min) throw new Error(`${key} must be an integer of ${min} or more`);
    }
    // ADR-0028 §P10 schema 1.3 — parent_writeback_at write-ahead marker.
    // Optional scalar; non-empty string when present.
    if ('parent_writeback_at' in fm) {
      if (typeof fm.parent_writeback_at !== 'string' || fm.parent_writeback_at.length === 0) {
        throw new Error('parent_writeback_at must be a non-empty string when present');
      }
    }
    // ADR-0019 PR-A — the three cross-plugin parent-linkage scalars.
    if ('parent_workflow' in fm) {
      if (typeof fm.parent_workflow !== 'string' || fm.parent_workflow.length === 0) {
        throw new Error('parent_workflow must be a non-empty string');
      }
    }
    if ('originating_subtask' in fm) {
      if (typeof fm.originating_subtask !== 'string' || fm.originating_subtask.length === 0) {
        throw new Error('originating_subtask must be a non-empty string');
      }
    }
    if ('parent_detached' in fm) {
      if (typeof fm.parent_detached !== 'boolean') {
        throw new Error('parent_detached must be a boolean');
      }
    }
    // ADR-0067 Decision 3 — a hint checked where it is used (create and the
    // writeback); the file it names may have moved since, so a read checks
    // only its type.
    if ('parent_workflow_path' in fm) {
      if (typeof fm.parent_workflow_path !== 'string' || fm.parent_workflow_path.length === 0) {
        throw new Error('parent_workflow_path must be a non-empty string when present');
      }
    }
    // ADR-0067 Decision 4, item 5 — the four are recorded together, as
    // strings; the branch and verb are never empty (an empty profile or topic
    // is a subtask without one).
    const dispatched = DISPATCHED_KEYS.filter((key) => key in fm);
    if (dispatched.length > 0) {
      if (dispatched.length !== DISPATCHED_KEYS.length) {
        throw new Error(`${DISPATCHED_KEYS.join(', ')} are recorded together or not at all`);
      }
      for (const key of DISPATCHED_KEYS) {
        if (typeof fm[key] !== 'string') throw new Error(`${key} must be a string`);
      }
      if (fm.dispatched_branch.length === 0 || fm.dispatched_verb.length === 0) {
        throw new Error('dispatched_branch and dispatched_verb must be non-empty strings');
      }
    }
  }

  // ADR-0020 PR 2 — workflow_type enum discriminator. Absence is
  // tolerant (read-time default 'verb-chain' applied by callers, e.g.,
  // resume.md drift report). When present, the value must match
  // VALID_WORKFLOW_TYPES.
  if ('workflow_type' in fm) {
    if (typeof fm.workflow_type !== 'string') {
      throw new Error('workflow_type must be a string');
    }
    if (!VALID_WORKFLOW_TYPES.has(fm.workflow_type)) {
      throw new Error(
        `workflow_type must be one of ${[...VALID_WORKFLOW_TYPES].join(', ')} (got ${JSON.stringify(fm.workflow_type)})`,
      );
    }
  }

  validateSchema14Fields(fm);
}

/**
 * ADR-0063 D6 schema 1.4 — the flat `next_step_*` and `awaiting_owner_*`
 * scalars. Validation is per key (ADR-0066 Decision 7), so a file on an older
 * disk schema may carry them (mutation helpers never promote the schema).
 * Beyond each value's enum or format, the keys hold together:
 * - `next_step_kind` and `next_step_confidence` appear together or not at all;
 * - `next_step_verb` appears iff `next_step_kind` is `verb`;
 * - the three `awaiting_owner_*` keys appear all or none.
 */
function validateSchema14Fields(fm) {
  validateNextStepFields(fm);
  validateAwaitingOwnerFields(fm);
  validateVerifyFields(fm);
  if (PERSONA_OPERATIONS_KEY in fm) validatePersonaOperations(fm[PERSONA_OPERATIONS_KEY]);
  validateContinuationFields(fm);
}

// ADR-0074 Decision 7, item 2 (implementation note of 2026-12-06) — the
// continuation records' read rules. The two flat keys are strict: a value
// out of form is a read error. Whether `next_step_session` sits beside a
// next step is a writer's rule and a projection (stale), never a read
// error: a script older than these keys carries it through its
// forward-compat carrier while it clears the next step, and that file must
// still read. A document is text here; a malformed or newer one projects
// unreadable (lib/continuation-records.mjs) and the workflow still reads.
const CONTINUATION_KEY_SET = new Set(PERSONA_CONTINUATION_KEYS);
const HOLD_RECORD_KEYS = new Set([REFINE_RUNS_KEY, CODE_LIMITS_KEY, REFINE_COMMIT_OVERRIDE_KEY, REFINE_CAP_KEY]);
function validateContinuationFields(fm) {
  if (NEXT_STEP_SESSION_KEY in fm) validateNextStepSession(fm[NEXT_STEP_SESSION_KEY]);
  if (REVISION_KEY in fm) validateRevision(fm[REVISION_KEY]);
}

// ADR-0068 Decision 2 (implementation note of 2026-10-25, N4) — the open
// persona operations of a macro's child: `{v: 1, ops: [{id, kind, opened_at,
// ext}]}`. A document of a later version (`v` above 1) is carried as read,
// never interpreted: the operation commands refuse beside it.
export const PERSONA_OPERATIONS_VERSION = 1;
const PERSONA_OPERATION_KINDS = new Set(['verb', 'commit', 'checkpoint', 'gate', 'peer', 'resume', 'archive']);
function validatePersonaOperations(doc) {
  const where = PERSONA_OPERATIONS_KEY;
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc) || !Number.isInteger(doc.v) || doc.v < 1) {
    throw new Error(`${where} must be a document {v, ops} with a positive integer v`);
  }
  if (doc.v > PERSONA_OPERATIONS_VERSION) return;
  for (const k of Object.keys(doc)) {
    if (k !== 'v' && k !== 'ops') throw new Error(`${where}: unknown field ${JSON.stringify(k)} (expected v, ops)`);
  }
  if (!Array.isArray(doc.ops)) throw new Error(`${where}.ops must be a list`);
  const ids = new Set();
  for (const [i, op] of doc.ops.entries()) {
    const at = `${where}.ops[${i}]`;
    if (op === null || typeof op !== 'object' || Array.isArray(op)) throw new Error(`${at} must be an object`);
    for (const k of Object.keys(op)) {
      if (!['id', 'kind', 'opened_at', 'ext'].includes(k)) throw new Error(`${at}: unknown field ${JSON.stringify(k)}`);
    }
    if (typeof op.id !== 'string' || !OPERATION_ID_RE.test(op.id)) throw new Error(`${at}.id is not an operation id (op-<yyyymmddThhmmssZ>-<8 hex>)`);
    if (ids.has(op.id)) throw new Error(`${at}.id ${op.id} is listed twice`);
    ids.add(op.id);
    if (!PERSONA_OPERATION_KINDS.has(op.kind)) throw new Error(`${at}.kind must be one of ${[...PERSONA_OPERATION_KINDS].join(', ')}`);
    validateIsoUtc(`${at}.opened_at`, op.opened_at);
    if (typeof op.ext !== 'boolean') throw new Error(`${at}.ext must be true or false`);
  }
}

// The next step's own keys: each enum, and how they pair. A proposal is
// checked with this alone before a lock is taken; the whole record, the
// request a `verify` step needs included, is checked once it is assembled.
function validateNextStepFields(fm) {
  if ('next_step_kind' in fm) {
    validateEnumScalar('next_step_kind', fm.next_step_kind, VALID_NEXT_STEP_KINDS);
  }
  if ('next_step_confidence' in fm) {
    validateEnumScalar('next_step_confidence', fm.next_step_confidence, VALID_CONFIDENCE);
  }
  if ('next_step_verb' in fm) {
    validateEnumScalar('next_step_verb', fm.next_step_verb, VALID_VERBS);
  }
  if (('next_step_kind' in fm) !== ('next_step_confidence' in fm)) {
    throw new Error(
      'next_step_kind and next_step_confidence must be present together or both absent (ADR-0063 D6)',
    );
  }
  if (('next_step_verb' in fm) !== (fm.next_step_kind === 'verb')) {
    throw new Error(
      'next_step_verb must be present exactly when next_step_kind is verb ' +
        `(got next_step_kind=${JSON.stringify(fm.next_step_kind ?? null)}, ` +
        `next_step_verb=${JSON.stringify(fm.next_step_verb ?? null)}) (ADR-0063 D6)`,
    );
  }
}

function validateAwaitingOwnerFields(fm) {
  const awaiting = ['awaiting_owner_gate', 'awaiting_owner_since', 'awaiting_owner_pointer'];
  const present = awaiting.filter((k) => k in fm);
  if (present.length > 0 && present.length < awaiting.length) {
    throw new Error(
      `awaiting_owner_gate, awaiting_owner_since and awaiting_owner_pointer must be present all or none (got ${present.join(', ')}) (ADR-0063 D6)`,
    );
  }
  if (present.length === awaiting.length) {
    validateEnumScalar('awaiting_owner_gate', fm.awaiting_owner_gate, VALID_WORKFLOW_OWNER_GATES);
    validateIsoUtc('awaiting_owner_since', fm.awaiting_owner_since);
    validateAwaitingOwnerPointer(fm.awaiting_owner_pointer);
  }
  // ADR-0067 Decision 8 — the run id a conflict gate records. Only its form
  // is a read error. That it sits with a conflict gate is a writer's rule
  // and decides whether a consensus task file is current, never whether the
  // file reads: a pre-CP script carries the key through its forward-compat
  // carrier while it clears or re-sets the gate (ADR-0067 Decision 4,
  // item 3), and such a file must still read.
  if ('awaiting_owner_run_id' in fm && !isSafeConsensusRunId(fm.awaiting_owner_run_id)) {
    throw new Error(
      'awaiting_owner_run_id must be a run id of [A-Za-z0-9_-] starting with a letter or digit, ' +
        `at most 128 characters (got ${JSON.stringify(fm.awaiting_owner_run_id)}) (ADR-0067 Decision 8)`,
    );
  }
}

/**
 * ADR-0068 Decision 5 — the request and its results. Each holds its own
 * shape (lib/verify.mjs), and together with the next step:
 * - `next_step_kind: verify` needs `verify_request`, not yet answered, whose
 *   confidence is the next step's;
 * - `verify_request` is this workflow's: its `workflow_id` is the one holding
 *   it, so no record moved from another workflow reads as evidence here;
 * - `verify_results` are the results of `verify_request`, never of another;
 * - `verify_attempt` is never older than `verify_request`'s run and step (the
 *   mark moves on with each write of a later attempt, and stays after the
 *   request goes); while the request is pending and the mark names its step,
 *   it records that step as the one that recorded a request. A later step's
 *   write moves the mark on past a pending request (Phase 7 entered again, a
 *   gate set), so a late retry of the request is older than the mark.
 * A request left beside another next step stays readable: the verb the
 * driver resumes reads its results. A record a later release wrote (a higher
 * `v`, lib/verify.mjs header) is carried unchecked, and so is every rule that
 * reads it.
 */
function validateVerifyFields(fm) {
  const current = (key) => key in fm && !isNewerRecord(fm[key]);
  if (current('verify_attempt')) validateStoredAttempt(fm.verify_attempt);
  if (current('verify_handoff')) validateStoredHandoff(fm.verify_handoff);
  if (current('verify_request')) validateStoredRequest(fm.verify_request, { verbs: VALID_VERBS });
  if (current('verify_results')) validateStoredResults(fm.verify_results);
  if (current('verify_request') && fm.verify_request.workflow_id !== fm.workflow_id) {
    throw new Error(
      `verify_request is workflow ${fm.verify_request.workflow_id}'s, not ${fm.workflow_id}'s, the workflow holding it: ` +
        'a request and its results are read only in their own workflow (ADR-0068 Decision 5)',
    );
  }
  if (current('verify_request') && !isNewerRecord(fm.verify_attempt)) {
    const mark = fm.verify_attempt;
    const req = fm.verify_request;
    const order = mark ? compareAttempts(req, mark) : Number.NaN;
    const pending = fm.next_step_kind === 'verify';
    if (!(order <= 0) || (pending && order === 0 && mark.requested !== true)) {
      throw new Error(
        `verify_attempt (${mark ? `${mark.run_id} ${mark.step === undefined ? 'with no step' : `step ${mark.step}`}` : 'none'}) ${order === 0 ? 'names the step of' : 'is older than'} verify_request ` +
          `(${req.run_id} step ${req.step}) (ADR-0068 Decision 5)`,
      );
    }
  }
  if (fm.next_step_kind === 'verify') {
    if (!('verify_request' in fm)) {
      throw new Error('next_step_kind verify needs verify_request, the checks it asks for (ADR-0068 Decision 5)');
    }
    if (current('verify_request') && fm.verify_request.answered_by !== undefined) {
      throw new Error(`next_step_kind verify names request ${fm.verify_request.id}, which batch ${fm.verify_request.answered_by} already answered`);
    }
    if (current('verify_request') && fm.verify_request.confidence !== fm.next_step_confidence) {
      throw new Error(
        `next_step_confidence ${fm.next_step_confidence} is not the confidence of request ${fm.verify_request.id} ` +
          `(${fm.verify_request.confidence}): the next step verify is the request's (ADR-0068 Decision 5)`,
      );
    }
  }
  if (current('verify_results') && !isNewerRecord(fm.verify_request)) {
    if (!('verify_request' in fm) || fm.verify_results.request_id !== fm.verify_request.id) {
      throw new Error(
        `verify_results are for request ${fm.verify_results.request_id}, which is not this workflow's verify_request ` +
          `(${fm.verify_request?.id ?? 'none'}): results are never read as another request's (ADR-0068 Decision 5, item 5)`,
      );
    }
  }
}

function validateEnumScalar(key, value, allowed) {
  if (typeof value !== 'string' || !allowed.has(value)) {
    throw new Error(
      `${key} must be one of ${[...allowed].join(', ')} (got ${JSON.stringify(value)})`,
    );
  }
}

// The canonical form `isoUtc` writes: whole seconds, `Z`. The round trip
// rejects a well-shaped but impossible date, which Date.parse would otherwise
// roll forward (2026-02-30 → 2026-03-02).
function validateIsoUtc(key, value) {
  const ok =
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    isoUtc(Date.parse(value)) === value;
  if (!ok) {
    throw new Error(
      `${key} must be an ISO-8601 UTC timestamp of the form YYYY-MM-DDTHH:MM:SSZ (got ${JSON.stringify(value)})`,
    );
  }
}

function validateAwaitingOwnerPointer(value) {
  const ok =
    typeof value === 'string' &&
    AWAITING_OWNER_POINTER_RE.test(value) &&
    !value.startsWith('/') &&
    !value.includes('..');
  if (!ok) {
    throw new Error(
      'awaiting_owner_pointer must be a repo-relative path#anchor using only ' +
        `[A-Za-z0-9._/#-], not absolute and without '..' (got ${JSON.stringify(value)})`,
    );
  }
}

/**
 * Per-list-key value-type checks. All schema 1.1 list-of-objects entries
 * carry string-shaped values (ISO timestamps, identifiers, free-form
 * summaries). Codex / schema review (Codex MINOR + Schema MAJOR) flagged
 * the absence of value-type validation: hand-edited or programmatic
 * callers could write numeric `run_id` or boolean `completed_at` and
 * still pass the shape gate.
 *
 * Each value gate accepts either `string` (the canonical case) or — for
 * subkeys explicitly nullable per ADR-0017 — `null` / `undefined`. The
 * function throws with a precise field path on type violation.
 */
function validateListOfObjectsValueTypes(key, idx, entry) {
  const optional = OPTIONAL_ENTRY_KEYS_BY_LIST_KEY[key] ?? new Set();
  for (const k of ENTRY_KEYS_BY_LIST_KEY[key]) {
    const v = entry[k];
    if (v === undefined || v === null) {
      // Optional subkeys may legitimately be absent or null.
      if (optional.has(k)) continue;
      // Required-key absence is caught by the presence loop in
      // `validateListOfObjectsField`; nothing to do here.
      continue;
    }
    if (typeof v !== 'string') {
      throw new Error(
        `${key}[${idx}].${k} must be a string (got ${typeof v} ${JSON.stringify(v)})`,
      );
    }
  }
}

/**
 * Validate a schema-1.1 list-of-objects optional field. The field's per-
 * entry key set is `ENTRY_KEYS_BY_LIST_KEY[key]`, which doubles as the
 * known-set check (no unknown subkeys; missing subkeys allowed only for
 * those marked optional below).
 *
 * Optional subkeys per ADR-0017:
 * - `child_completions[*].commit` and `.closed_at` — present only after
 *   the child workflow terminates.
 * - `ensemble_results[*].codex_session_id` — best-effort surface; nullable.
 */
function validateListOfObjectsField(fm, key) {
  if (!(key in fm)) return;
  const value = fm[key];
  if (!Array.isArray(value)) {
    throw new Error(`${key} must be an array, got ${typeof value}`);
  }
  const expected = ENTRY_KEYS_BY_LIST_KEY[key];
  if (!expected) {
    throw new Error(`No entry-key spec for list-of-objects field ${key}`);
  }
  const expectedSet = new Set(expected);
  const optional = OPTIONAL_ENTRY_KEYS_BY_LIST_KEY[key] ?? new Set();
  for (let idx = 0; idx < value.length; idx++) {
    const entry = value[idx];
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`${key}[${idx}] must be an object`);
    }
    for (const k of Object.keys(entry)) {
      if (!expectedSet.has(k)) {
        throw new Error(
          `Unknown nested key ${key}[${idx}].${k}. Expected: ${expected.join(', ')}.`,
        );
      }
    }
    for (const k of expected) {
      if (optional.has(k)) continue;
      if (!(k in entry)) {
        throw new Error(`Missing nested key ${key}[${idx}].${k}`);
      }
    }
    validateListOfObjectsValueTypes(key, idx, entry);
  }
}

function validateNestedShape(fm, key, expectedKeys) {
  const value = fm[key];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${key} must be an object`);
  }
  for (const k of Object.keys(value)) {
    if (!expectedKeys.includes(k)) {
      throw new Error(
        `Unknown nested key ${key}.${k}. Expected: ${expectedKeys.join(', ')}.`,
      );
    }
  }
  for (const k of expectedKeys) {
    if (!(k in value)) {
      throw new Error(`Missing nested key ${key}.${k}`);
    }
  }
}

function parseScalar(text) {
  if (text === '') return '';
  if (text.startsWith('"')) {
    // JSON-string-shaped double-quoted scalar (matches what yamlScalar produces).
    return JSON.parse(text);
  }
  // Bare integer (used for `schema: 1`)
  if (/^-?\d+$/.test(text)) return Number.parseInt(text, 10);
  if (text === 'true') return true;
  if (text === 'false') return false;
  // Permissive plain scalar — return as-is (used for `[]`, etc., handled by caller).
  return text;
}

// -----------------------------------------------------------------------------
// File assembly

export function assembleWorkflowFile(frontmatter, body) {
  // ADR-0068 Decision 5 — every workflow write turns its record into text
  // here, so the handoff generation moves on here, for every writer
  // (stampHandoff, lib/verify.mjs header).
  stampHandoff(frontmatter);
  const fmText = serializeFrontmatter(frontmatter);
  const trailingBody = body.endsWith('\n') ? body : `${body}\n`;
  return `${fmText}\n\n${trailingBody}`;
}

// -----------------------------------------------------------------------------
// Validation helpers

function validateHost(host) {
  if (!VALID_HOSTS.has(host)) {
    throw new Error(`Invalid host: ${host}. Must be one of ${[...VALID_HOSTS].join(', ')}`);
  }
}

// The host, checked (validateHost), for a writer that takes it optionally.
const validHost = (host) => {
  validateHost(host);
  return host;
};

function validateHookEvent(event) {
  if (!VALID_HOOK_EVENTS.has(event)) {
    throw new Error(`Invalid host_history event: ${event}.`);
  }
}

function validateSnapshotTrigger(trigger) {
  if (!VALID_SNAPSHOT_TRIGGERS.has(trigger)) {
    throw new Error(`Invalid snapshot trigger: ${trigger}.`);
  }
}

function validateVerb(verb) {
  if (!VALID_VERBS.has(verb)) {
    throw new Error(`Invalid verb: ${verb}.`);
  }
}

function isoUtc(now = new Date()) {
  return new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// -----------------------------------------------------------------------------
// Secret scrubbing per ADR-0011 §2 field rules

const SECRET_PATTERNS = [
  // AWS access keys (AKIA / ASIA + 16 alphanum)
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bASIA[0-9A-Z]{16}\b/g,
  // GitHub classic tokens (ghp_ / gho_ / ghu_ / ghs_ / ghr_ + 36+ alphanum)
  /\bgh[poushr]_[A-Za-z0-9]{36,}\b/g,
  // GitHub fine-grained PAT (github_pat_ + 22 + _ + 59 chars)
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  // OpenAI / Anthropic / generic prefixed API keys (sk-, sk-ant-, sk-proj-)
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g,
  // Slack tokens (xoxb-, xoxp-, xoxa-, xoxr-)
  /\bxox[bpar]-[A-Za-z0-9-]{10,}\b/g,
  // Generic 32+ hex bearer tokens (heuristic — long pure-hex strings)
  /\b[a-fA-F0-9]{32,}\b/g,
];

export function scrubSecrets(text) {
  let out = String(text);
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '<redacted>');
  }
  return out;
}

export function singleLine(text) {
  return String(text).replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

// -----------------------------------------------------------------------------
// Public API: createWorkflow

/**
 * Create a new workflow under the directory-level lock per ADR-0011 §3.
 * Throws if any workflow already exists (single-active invariant).
 *
 * Caller is expected to hold the directory lock. Use createWorkflow()
 * for the lock-wrapped variant. The `ownership` object (when provided)
 * carries the directory-lock token and is forwarded to `atomicWrite()`
 * for pre-commit recheck.
 */
export async function createWorkflowUnderLock({
  repoRoot,
  verb,
  persona = personaName(),
  profile = '',
  originalRequest,
  gitBaseline,
  host,
  currentPhase = 'phase-0',
  nextAction = '',
  bodyTitle,
  // ADR-0019 PR-A — optional parent-linkage at create-time, dispatch_target
  // only (ADR-0066 Decision 3; refused when it is off). Both fields are
  // immutable thereafter (§3). /orchestrator:next sets them through the verb
  // command's Phase 0 (AGENTIC_PARENT_WORKFLOW / AGENTIC_ORIGINATING_SUBTASK,
  // forwarded as CLI flags).
  parentWorkflow,
  originatingSubtask,
  // ADR-0067 Decision 3 — the macro file's absolute path, recorded beside
  // the two ids (AGENTIC_PARENT_WORKFLOW_PATH, forwarded as a CLI flag).
  // Optional: an older orchestrator exports none. Valid only with both ids.
  parentWorkflowPath,
  // ADR-0067 Decision 4, item 5 — the selection /orchestrator:next's Phase 1
  // made ({subtask, branch, verb, profile, topic}; AGENTIC_DISPATCH_SELECTION,
  // forwarded as a CLI flag), recorded beside the two ids. Optional: an older
  // orchestrator exports none. Valid only with both ids.
  dispatchSelection,
  // ADR-0020 PR 2 — workflow-shape discriminator. Always-written at
  // create-time (default 'verb-chain') so every new workflow is
  // self-describing. workflow_type is a primary discriminator, not a
  // presence flag; the persona's `start` macro passes 'start'.
  workflowType = 'verb-chain',
  // ADR-0068 Decision 5, item 7 — the step's environment: a workflow created
  // under an autopilot run records the creating step's attempt mark with it.
  env = process.env,
  now = new Date(),
  // ADR-0068 Decision 2 (N4) — the operation the bootstrap opens, from
  // createWorkflow (prepareOperation): it joins the child in this write.
  operation = NO_OPERATION,
}, ownership = null) {
  validateVerb(verb);
  validateHost(host);
  if (currentPhase !== undefined && String(currentPhase) === HANDOFF_COMPLETE_PHASE) throw new Error('create: handoff-complete is written only by refine-hold --to close, after an incomplete refine run (ADR-0073, K-1)');
  // ADR-0020 PR 2 — eager workflow_type enum check so CLI callers get a
  // clear error before the file lands. validateSchema11Fields re-checks
  // on the parse round-trip; this is the create-time guard.
  if (typeof workflowType !== 'string' || !VALID_WORKFLOW_TYPES.has(workflowType)) {
    throw new Error(
      `workflow_type must be one of ${[...VALID_WORKFLOW_TYPES].join(', ')} (got ${JSON.stringify(workflowType)})`,
    );
  }
  if (!gitBaseline || !gitBaseline.branch || !gitBaseline.head) {
    throw new Error('gitBaseline must have { branch, head, status_digest }');
  }
  if (typeof gitBaseline.branch !== 'string') {
    throw new Error(
      `gitBaseline.branch must be a string (got ${typeof gitBaseline.branch} ${JSON.stringify(gitBaseline.branch)})`,
    );
  }
  // ADR-0018 §sub-2 — same-branch single-active invariant. Caller is
  // expected to be inside `withDirectoryLock`, so use the no-lock
  // resolver variant to avoid deadlock against ourselves. ADR-0067
  // Decision 2: across the repository — the read set, the root the record
  // goes to, and the own homes of every other worktree.
  assertAbsoluteRepoRoot(repoRoot);
  const storage = ownership?.storage ?? await resolveWorkflowStorage(repoRoot, { mode: 'write' });
  const searched = [...lookupRoots(repoRoot)];
  for (const root of [storage.stateRoot, ...otherWorktreeRoots(repoRoot)]) {
    if (!searched.some((r) => sameDirectory(r, root))) searched.push(root);
  }
  const existing = await findActiveWorkflowByBranchInRoots(searched, gitBaseline.branch);
  if (existing) {
    throw new Error(
      `Cannot create workflow — a workflow already exists on branch '${gitBaseline.branch}' (${existing}). ` +
        `Per-branch single-active invariant (ADR-0018 §sub-2, across the repository: ADR-0067 Decision 2). ` +
        `Resume with ${commandPrefix()}resume on this branch, or archive the existing workflow first.`,
    );
  }

  const workflowId = generateWorkflowId(verb, { now });
  const nowIso = isoUtc(now);
  const scrubbedRequest = singleLine(scrubSecrets(originalRequest ?? ''));

  const frontmatter = {
    schema: SCHEMA_VERSION,
    workflow_id: workflowId,
    persona,
    verb,
    profile,
    original_request: scrubbedRequest,
    started_at: nowIso,
    updated_at: nowIso,
    repo_root: repoRoot,
    git_baseline: {
      branch: gitBaseline.branch,
      head: gitBaseline.head,
      status_digest: gitBaseline.status_digest ?? '',
    },
    current_phase: currentPhase,
    next_action: nextAction,
    tasks: [],
    host_history: [
      { host, at: nowIso, event: 'created' },
    ],
    // ADR-0020 PR 2 — always-write the workflow_type discriminator so
    // every new workflow is self-describing. Default 'verb-chain' for
    // verb commands; the persona's `start` macro overrides with 'start'.
    workflow_type: workflowType,
  };

  // ADR-0019 PR-A — write parent-linkage fields when supplied. Validate
  // shape eagerly so callers get a clear error before the file lands.
  // Only `undefined` / `null` mean omitted; an empty string is
  // explicitly-provided-but-invalid (a CLI shim that expands an unset env var
  // to `--flag ''` would otherwise silently drop the parent association).
  // With dispatch_target off the options are dropped here, as the trimmed
  // copy dropped them; its CLI refuses the flags loudly (ADR-0066 Decision 3).
  if (!capabilityOn('dispatch_target')) {
    parentWorkflow = undefined;
    originatingSubtask = undefined;
    parentWorkflowPath = undefined;
    dispatchSelection = undefined;
  }
  if (parentWorkflow !== undefined && parentWorkflow !== null) {
    if (typeof parentWorkflow !== 'string' || parentWorkflow.length === 0) {
      throw new Error('parentWorkflow must be a non-empty string when provided');
    }
    frontmatter.parent_workflow = parentWorkflow;
  }
  if (originatingSubtask !== undefined && originatingSubtask !== null) {
    if (typeof originatingSubtask !== 'string' || originatingSubtask.length === 0) {
      throw new Error('originatingSubtask must be a non-empty string when provided');
    }
    frontmatter.originating_subtask = originatingSubtask;
  }
  // Both set together or both omitted: a parent without a subtask cannot
  // anchor the writeback (ADR-0019 §4).
  if (('parent_workflow' in frontmatter) !== ('originating_subtask' in frontmatter)) {
    throw new Error(
      'parent_workflow and originating_subtask must be set together or both omitted (ADR-0019 §3 parent-child linkage)',
    );
  }
  // ADR-0067 Decision 3 — the path names the macro the ids name: an existing
  // orchestrator macro file, in a workflows/ home, whose workflow_id is
  // parent_workflow. The path alone is refused; the ids alone stay valid
  // (an older orchestrator).
  if (parentWorkflowPath !== undefined && parentWorkflowPath !== null) {
    if (typeof parentWorkflowPath !== 'string' || parentWorkflowPath.length === 0) {
      throw new Error('parentWorkflowPath must be a non-empty string when provided');
    }
    if (!('parent_workflow' in frontmatter)) {
      throw new Error(
        'parent_workflow_path is valid only with parent_workflow and originating_subtask (ADR-0067 Decision 3)',
      );
    }
    const { checkParentWorkflowPath } = await import('./parent-writeback.mjs');
    const problem = await checkParentWorkflowPath(parentWorkflowPath, frontmatter.parent_workflow);
    if (problem) {
      throw new Error(
        `parent_workflow_path ${JSON.stringify(parentWorkflowPath)} is not macro ` +
          `${frontmatter.parent_workflow}'s file: ${problem} (ADR-0067 Decision 3)`,
      );
    }
    frontmatter.parent_workflow_path = parentWorkflowPath;
  }
  // ADR-0067 Decision 4, item 5 — the selection names the subtask the ids
  // name, the branch this workflow is created on and the verb it is created
  // by: a dispatcher that says otherwise is refused before the file lands.
  if (dispatchSelection !== undefined && dispatchSelection !== null) {
    if (!('parent_workflow' in frontmatter)) {
      throw new Error(
        'the dispatch selection is valid only with parent_workflow and originating_subtask (ADR-0067 Decision 4, item 5)',
      );
    }
    const problem = dispatchSelectionProblem(dispatchSelection, {
      subtask: frontmatter.originating_subtask, branch: gitBaseline.branch, verb,
    });
    if (problem) {
      throw new Error(`the dispatch selection ${problem} (ADR-0067 Decision 4, item 5)`);
    }
    frontmatter.dispatched_branch = dispatchSelection.branch;
    frontmatter.dispatched_verb = dispatchSelection.verb;
    frontmatter.dispatched_profile = dispatchSelection.profile ?? '';
    frontmatter.dispatched_topic = dispatchSelection.topic ?? '';
  }
  // ADR-0020 Sub-decision 6 — a /start lifecycle is engineer-internal and
  // never a dispatched child; in a macro a hold-aware orchestrator runs for
  // (N2), one made a child by hand would write it outside any persona
  // operation (ADR-0068 Decision 2, item 7), so it is refused there.
  if (workflowType === 'start' && 'parent_workflow' in frontmatter && isSafeMacroId(frontmatter.parent_workflow)) {
    const activation = readActivation(holdsMainRoot(repoRoot), frontmatter.parent_workflow);
    if (activation.state !== 'inactive') {
      throw new Error(
        `Cannot create workflow — a /start lifecycle is never a macro's child (ADR-0020 Sub-decision 6), and in ` +
          `${frontmatter.parent_workflow}, which a hold-aware orchestrator runs for (${activation.state}: ${activation.path}), ` +
          `it would write the child outside any persona operation (ADR-0068 Decision 2, item 7). Create it with no ` +
          `parent linkage, or as the verb the dispatch names. Nothing was written.`,
      );
    }
  }

  const title = bodyTitle ?? `${persona}:${verb}`;
  const body =
    `# ${title}\n\n` +
    `## Original Request\n\n` +
    `${scrubbedRequest || '(no original request recorded)'}\n\n` +
    `## Phase notes\n\n` +
    `### ${currentPhase}\n\n`;

  const filePath = join(storage.workflows, `${workflowId}.md`);
  await ensureDir(storage.workflows, 0o700);
  // A step's first write binds it (admitAttempt): the creation, a verb's
  // bootstrap Phase 0, records the mark in the same write, so a delayed write
  // of the creating step is held to the handoff it left like any other. It is
  // admitted first against the workflows archived on the branch (admitCreation).
  const attempt = verifyAttemptOf({ env, host });
  if (attempt !== null) await admitCreation(searched, gitBaseline.branch, attempt);
  if (attempt !== null) markAttempt(frontmatter, { attempt, before: handoffState(frontmatter), bound: false, mark: undefined });
  // ADR-0072 groundwork — a workflow created as a critique begins its first
  // critique run here.
  if (verb === 'critique') beginCritiqueOutcome(frontmatter, body, { env, host, now });
  operation.inLock(frontmatter);
  // ADR-0068 Decision 2, item 5 — read again once the workflow is published,
  // holding its lock: a hold set after createWorkflow's first read and before
  // this one withdraws it, so a hold that misses the workflow is one set after
  // it was there to be seen.
  // ADR-0074 Decision 4, item 3 — the creation is the workflow's first write.
  bumpRevision(frontmatter);
  await withFileLock(filePath, async () => {
    await atomicWrite(filePath, assembleWorkflowFile(frontmatter, body), ownership);
    try {
      assertNotUnlinkedInHeldLane(repoRoot, gitBaseline.branch, frontmatter);
      // Item 7 — a linked bootstrap is its operation's first write: one with
      // none (an earlier runbook, a create by hand) is refused in a held lane.
      const refusal = laneWriterRefusal(filePath, frontmatter, { writer: writerOf(operation) });
      if (refusal !== null) throw laneWriterError(refusal);
    } catch (err) {
      await unlink(filePath);
      throw err;
    }
  }, { env, host, hold: false, writer: LANE_WRITERS.create });

  return { workflowId, filePath, frontmatter, body };
}

/**
 * Decision 2, item 5 — refuses a bootstrap of `branch` that carries no
 * dispatch linkage to the lane holding it (heldLaneOfBranch): every bootstrap
 * of designer and founder, and an engineer's with none or another lane's.
 * Inert where no hold-aware orchestrator runs (N2, item 9); refused while a
 * holds directory or record that may hold the branch cannot be read (item 8).
 */
function assertNotUnlinkedInHeldLane(repoRoot, branch, { parent_workflow: macroId, originating_subtask: subtaskId }) {
  const linked = capabilityOn('dispatch_target') && isSafeMacroId(macroId) && isSafeSubtaskId(subtaskId)
    ? { macroId, subtaskId }
    : null;
  const lane = heldLaneOfBranch(holdsMainRoot(repoRoot), branch, { linked });
  if (lane.state === 'held') {
    throw new Error(
      `Cannot create workflow — branch '${branch}' is a held lane of ${lane.macroId} (subtask ${lane.subtaskId}: ` +
        `${lane.why}), and a workflow begun there with no dispatch linkage is one the driver could not resume ` +
        `(ADR-0068 Decision 2, item 5). Work the lane's active child, when it has one; otherwise work the lane by ` +
        `hand (a commit, a push), or have the owner release it for the driver ` +
        `(release ${lane.subtaskId} --hold ${lane.holdId}). Nothing was written.`,
    );
  }
  if (lane.state === 'unreadable') {
    throw new Error(
      `Cannot create workflow on branch '${branch}' — ${lane.path} cannot be read (${lane.error}), so whether the ` +
        `branch is a held lane cannot be told (ADR-0068 Decision 2, items 5 and 8). Run it again once it reads; ` +
        `an owner's record that cannot be read is the owner's to discard ` +
        `(release <subtask-id> --discard-unreadable). Nothing was written.`,
    );
  }
}

// What is wrong with a dispatch selection for a workflow created for
// `expected` ({subtask, branch, verb}), or null.
function dispatchSelectionProblem(selection, expected) {
  if (typeof selection !== 'object' || selection === null || Array.isArray(selection)) {
    return 'must be an object';
  }
  const allowed = ['subtask', 'branch', 'verb', 'profile', 'topic'];
  for (const [key, value] of Object.entries(selection)) {
    if (!allowed.includes(key)) return `has unknown key ${JSON.stringify(key)} (allowed: ${allowed.join(', ')})`;
    if (typeof value !== 'string') return `has a ${key} that is not a string`;
  }
  for (const key of ['subtask', 'branch', 'verb']) {
    if (selection[key] !== expected[key]) {
      return `names ${key} ${JSON.stringify(selection[key] ?? null)}, but this workflow is created for ${JSON.stringify(expected[key])}`;
    }
  }
  return null;
}

// ADR-0067 Decision 3 — the state root holding the macro a dispatched child
// names: the recorded path's, or the first root of the read set whose
// orchestrator workflows home holds `<id>.md`; null when neither does.
function macroStateRoot(repoRoot, parentWorkflow, parentWorkflowPath) {
  const homes = ['.agentic-plugins/state/orchestrator/workflows', '.claude/agentic-orchestrator/workflows'];
  if (typeof parentWorkflowPath === 'string' && parentWorkflowPath.length > 0) {
    for (const rel of homes) {
      const suffix = `/${rel}/${basename(parentWorkflowPath)}`;
      if (parentWorkflowPath.endsWith(suffix)) return parentWorkflowPath.slice(0, -suffix.length);
    }
  }
  if (typeof parentWorkflow !== 'string' || parentWorkflow.length === 0) return null;
  for (const root of lookupRoots(repoRoot)) {
    for (const rel of homes) {
      try {
        if (statSync(join(root, rel, `${parentWorkflow}.md`)).isFile()) return root;
      } catch {
        /* absent here */
      }
    }
  }
  return null;
}

/**
 * Where `createWorkflow` puts a new record (ADR-0067 Decisions 1(a), 3): the
 * checkout while shared creation is off; once it is on, AGENTIC_STATE_BASE,
 * else the default state root — except a dispatched child, which goes beside
 * its macro. Throws on an unreadable switch or a refused AGENTIC_STATE_BASE.
 */
export function creationPlacement({ repoRoot, parentWorkflow, parentWorkflowPath, env = process.env }) {
  assertAbsoluteRepoRoot(repoRoot);
  const placement = creationRoot(repoRoot, { env });
  if (placement.sharedCreation === 'on' && capabilityOn('dispatch_target') && parentWorkflow) {
    const beside = macroStateRoot(repoRoot, parentWorkflow, parentWorkflowPath);
    if (beside) return { ...placement, root: beside };
  }
  return placement;
}

export async function createWorkflow({ operationDir, operationKind = 'verb', ...args }) {
  // ADR-0068 Decision 2, item 5 — a bootstrap with no dispatch linkage in a
  // held lane is refused before anything is published: the driver could not
  // resume a workflow it does not know. A linked bootstrap continues its own
  // lane's dispatch, admitted as its operation (N4). Read again once the
  // workflow is written (createWorkflowUnderLock).
  assertNotUnlinkedInHeldLane(args.repoRoot, args.gitBaseline?.branch, {
    parent_workflow: args.parentWorkflow, originating_subtask: args.originatingSubtask,
  });
  const placement = creationPlacement(args);
  const storage = await resolveWorkflowStorage(placement.root, { mode: 'write' });
  // ADR-0068 Decision 2 (N4, N5) — a bootstrap of a macro's child opens its
  // operation: its record is published before the creation locks are taken,
  // and withdrawn after they are released when the create is refused.
  const operation = await prepareOperation({
    point: 'open', kind: operationKind, operationDir, host: args.host, env: args.env ?? process.env, now: args.now ?? new Date(),
    create: {
      repoRoot: args.repoRoot, parentWorkflow: args.parentWorkflow, originatingSubtask: args.originatingSubtask, branch: args.gitBaseline?.branch,
    },
  });
  return withOperation(operation, () => withCreationLocks(storage, ({ lockPath, token, outer }) =>
    createWorkflowUnderLock({ ...args, operation }, { lockPath, token, outer, storage }),
  ));
}

// -----------------------------------------------------------------------------
// ADR-0063 D6 — next_step write support
//
// A write replaces all three `next_step_*` keys at once, so a stale
// `next_step_verb` never outlives a change of kind. The input is checked with
// the same validator the parser runs, before the file lock is taken.

const NEXT_STEP_KEYS = ['next_step_kind', 'next_step_verb', 'next_step_confidence'];
// ADR-0074 Decision 7, item 2 — the next step's companions go with it: every
// write that replaces or clears the next step deletes them, readable or not
// (they describe the step being replaced), so none outlives the step it was
// written beside, whichever writer recorded the new one.
const NEXT_STEP_CLEAR_KEYS = Object.freeze([...NEXT_STEP_KEYS, ...NEXT_STEP_COMPANION_KEYS]);

function normalizeNextStep(nextStep, { allowVerify = false } = {}) {
  if (typeof nextStep !== 'object' || nextStep === null || Array.isArray(nextStep)) {
    throw new Error('nextStep must be an object { kind, verb?, confidence }');
  }
  // null is the logical shape's "no value" (a non-verb kind has verb null),
  // and on disk that is an absent key.
  const fields = {};
  if (nextStep.kind != null) fields.next_step_kind = nextStep.kind;
  if (nextStep.verb != null) fields.next_step_verb = nextStep.verb;
  if (nextStep.confidence != null) fields.next_step_confidence = nextStep.confidence;
  if (!('next_step_kind' in fields)) {
    throw new Error('next step kind is required when writing a next step (ADR-0063 D6)');
  }
  validateNextStepFields(fields);
  // ADR-0068 Decision 5, item 11 — `verify` is written only with its request,
  // by finish-verb under a run that offers verification; no other writer
  // (append, set-terminal, awaiting-owner-clear) records it.
  if (fields.next_step_kind === 'verify' && !allowVerify) {
    throw new Error(
      'next step verify is written only by finish-verb --verify-request-file, in a step of an autopilot run that ' +
        'offers verification (ADR-0068 Decision 5, item 11)',
    );
  }
  return fields;
}

// Resolve the `nextStep` / `clearNextStep` pair a mutation helper received
// into the key set to write: `null` leaves next_step untouched, `{}` clears
// it, otherwise the replacement keys.
function resolveNextStepWrite(nextStep, clearNextStep) {
  if (typeof clearNextStep !== 'boolean') {
    throw new Error(
      `clearNextStep must be a boolean (got ${typeof clearNextStep} ${JSON.stringify(clearNextStep)})`,
    );
  }
  if (clearNextStep && nextStep !== undefined) {
    throw new Error('clearing the next step and writing one are mutually exclusive');
  }
  if (clearNextStep) return {};
  if (nextStep === undefined) return null;
  return normalizeNextStep(nextStep);
}

// `dropVerify` (finish-verb with a kind other than verify): the verb ends
// with no request, so the last request and its results go with the write
// (ADR-0068 Decision 5, item 7: a verb's own next step replaces them). The
// attempt mark stays: it is what refuses a late retry of the dropped request.
// The write is held to the mark at its lock and moves it on once the whole
// handoff it leaves is known (withFileLock, writeWorkflow).
function applyNextStepWrite(frontmatter, write, { dropVerify = false } = {}) {
  if (write === null) return;
  for (const k of NEXT_STEP_CLEAR_KEYS) delete frontmatter[k];
  Object.assign(frontmatter, write);
  if (dropVerify) for (const k of VERIFY_RECORD_KEYS) delete frontmatter[k];
  validateSchema14Fields(frontmatter);
}

// A phase note must start on its own line. A body parsed from a hand-edited
// file can end without a newline; every body this script writes ends with one,
// so for those this adds nothing.
function appendToBody(body, text) {
  const sep = body.length === 0 || body.endsWith('\n') ? '' : '\n';
  return `${body}${sep}${text}`;
}

// -----------------------------------------------------------------------------
// Public API: appendPhase
//
// Append a new phase note to an existing workflow's body. Updates
// frontmatter `verb`, `current_phase`, `next_action`, `updated_at`,
// optionally `profile` and the ADR-0063 `next_step_*` keys, and appends a
// `host_history` entry.

export async function appendPhase({
  workflowPath,
  host,
  verb,
  profile,
  phaseLabel,
  phaseNote,
  currentPhase,
  nextAction,
  // ADR-0063 D6 — `{ kind, verb?, confidence }` replaces all three
  // next_step_* keys; `clearNextStep: true` deletes them (Phase 0
  // append-on-resume, so a verb that dies after Phase 0 leaves no stale
  // next step behind). Omitting both leaves next_step as it is.
  nextStep,
  clearNextStep = false,
  // ADR-0063 — `{ gate, pointer? | anchor? }` records an owner gate in the
  // same write, so a step that stops for the owner never leaves its note,
  // next step and gate half-written. The different-gate refusal of
  // setAwaitingOwner and the capability filter (settableOwnerGates) apply.
  ownerGate,
  // `true` turns an inherited terminal marker off: the workflow is not
  // complete (it waits on its owner, or a lifecycle continues it).
  clearTerminalMarker = false,
  // finish-verb's: a verb that ends with another next step than verify drops
  // the last request and its results in the same write (ADR-0068 Decision 5).
  dropVerifyRequest = false,
  // finish-verb's (C176): count the critique run in progress in this write.
  countCritique = false,
  // finish-verb's (ADR-0072 groundwork): the critique outcome's input
  // (critiqueOutcomeInput), recorded in this write after the count.
  critiqueOutcome,
  // C109 — /<persona>:start passes it when it resumes a start workflow:
  // under this write's own lock, a lifecycle that ended (lifecycleEnded, and
  // waits for the Stop hook's archive) is refused, writing nothing, and a
  // terminal marker a verb's finish-verb left mid-lifecycle is turned off in
  // the write, as clearTerminalMarker does. A file without the marker is open.
  requireOpen = false,
  event = 'resumed',
  // ADR-0068 Decision 2 (N4) — the command's operation directory, and whether
  // this write opens its operation (`openOperation`, the kind) or closes it
  // (`closeOperation`). Without a directory the write is as before.
  operationDir,
  openOperation,
  closeOperation = false,
  // N4 — or a point of a child operation (`{ point, kind }`,
  // prepareChildOperation): the staging-set gate an autopilot commit records
  // is its operation's one write.
  childOperation,
  // ADR-0074 Decision 5, item 2 (C1) — a write that publishes a next step
  // (finish-verb's owner-gate and autopilot forms, the CLI's --next-step-*)
  // records its detail (nextStepDetailPlan), a verb's or done's arguments
  // from `nextStepDetail` (`{ args, rationale }`).
  recordDetail = false,
  nextStepDetail,
  // ADR-0074 Decision 5, item 2 (C1) — `{ revision, digest }` the check
  // before this first write read (firstWriteBasis): compared under the lock,
  // before anything changes; moved is a refusal (BasisMovedError).
  basis,
  // finish-verb's: the checkout the critique's known limits are judged in
  // (assertCapFindings, ADR-0073 Decision 5 item 1).
  knownLimitsRepoRoot,
  // ADR-0073 Decision 3, exit (c) (implementation note of 2026-12-13) — the
  // autopilot commit's staging-set gate, its first write: a new commit's
  // admission (refineCommitAdmission) judged again under this write's lock,
  // so a hold recorded after the early check refuses it (RefineHeldError),
  // writing nothing.
  admitRefine = false,
  // The step's environment: under an autopilot run, every write of a
  // workflow is held to the attempt mark (withFileLock, ADR-0068 Decision 5).
  env = process.env,
  now = new Date(),
}) {
  validateHost(host);
  validateHookEvent(event);
  if (verb !== undefined) validateVerb(verb);
  // ADR-0073, K-1 — the manual handoff's phase is refine-hold's alone.
  if (currentPhase !== undefined && String(currentPhase) === HANDOFF_COMPLETE_PHASE) throw new Error('append: handoff-complete is written only by refine-hold --to close, after an incomplete refine run (ADR-0073, K-1)');
  if (nextStepDetail !== undefined && !recordDetail) throw new Error('append takes a next step detail only where it records one');
  if (openOperation !== undefined && closeOperation) {
    throw new Error('a write opens its operation or closes it, not both');
  }
  if (childOperation !== undefined && (openOperation !== undefined || closeOperation || operationDir !== undefined)) {
    throw new Error('a write takes an operation directory or a child operation, not both');
  }
  if (typeof clearTerminalMarker !== 'boolean') {
    throw new Error(`clearTerminalMarker must be a boolean (got ${typeof clearTerminalMarker})`);
  }
  if (typeof requireOpen !== 'boolean') {
    throw new Error(`requireOpen must be a boolean (got ${typeof requireOpen})`);
  }
  // The refusal writes nothing: an operation's transport is prepared before
  // the lock, so a write that may be refused there opens or closes none.
  if (requireOpen && (openOperation !== undefined || closeOperation || childOperation !== undefined)) {
    throw new Error('a write that requires an open workflow opens, closes or joins no operation');
  }
  const nextStepWrite = resolveNextStepWrite(nextStep, clearNextStep);
  const detailPlan = recordDetail ? nextStepDetailPlan(nextStepWrite, nextStepDetail) : null;
  const expected = basisOf(basis);
  const gateFields = ownerGate === undefined ? null : resolveOwnerGateFields({ workflowPath, ownerGate, now });
  // ADR-0074 Decision 6, item 5 — resolved before the lock (setTerminal's).
  const adviceCheckout = detailPlan !== null ? sessionCheckout(workflowPath) : null;
  const operation = childOperation !== undefined
    ? await prepareChildOperation({ ...childOperation, workflowPath, host, env, now })
    : openOperation !== undefined || closeOperation
      ? await prepareOperation({
        point: closeOperation ? 'close' : 'open', kind: openOperation, operationDir, workflowPath, host, env, now,
      })
      : NO_OPERATION;

  return withOperation(operation, () => withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    assertFirstWriteBasis(frontmatter, body, expected, workflowPath);
    if (admitRefine) {
      const refusal = refineCommitAdmission(frontmatter, { workflowPath });
      if (refusal !== null) throw new RefineHeldError(refusal);
    }
    if (requireOpen && frontmatter.terminal_marker === true && lifecycleEnded(frontmatter)) {
      throw new Error(
        `append: this workflow's lifecycle has ended (terminal_marker is set, current_phase ` +
          `${JSON.stringify(frontmatter.current_phase)}, next step ${JSON.stringify(frontmatter.next_step_kind ?? null)}) ` +
          `and is not resumed (C109); nothing was written. ` +
          `Archive it (${host === 'codex' ? `$${personaName()}:` : commandPrefix()}resume archive), then start again.`,
      );
    }
    const nowIso = isoUtc(now);
    operation.inLock(frontmatter);

    if (verb !== undefined) frontmatter.verb = verb;
    if (profile !== undefined) frontmatter.profile = profile;
    if (currentPhase !== undefined) frontmatter.current_phase = currentPhase;
    if (nextAction !== undefined) frontmatter.next_action = nextAction;
    applyNextStepWrite(frontmatter, nextStepWrite, { dropVerify: dropVerifyRequest });
    if (gateFields?.awaiting_owner_gate === 'recurring-finding') refuseInsideRefineRun(frontmatter, 'set', 'refine-cap --action judge, which sets it');
    const replacedRunId = gateFields ? applyOwnerGate(frontmatter, gateFields) : null;
    // C109 — a requireOpen write that got here found the lifecycle open: a
    // marker a verb left mid-lifecycle is turned off with it.
    if ((clearTerminalMarker || requireOpen) && frontmatter.terminal_marker === true) frontmatter.terminal_marker = false;
    if (countCritique) {
      countCritiqueRound(frontmatter, body, { env, host, nextStep });
      await recordCritiqueOutcome(workflowPath, frontmatter, body, { env, host, input: critiqueOutcome, now });
      // ADR-0072 Decision 2 — the cap decided on the findings just recorded.
      await assertCapFindings(workflowPath, frontmatter, body, { env, host, nextStep, input: critiqueOutcome, repoRoot: knownLimitsRepoRoot });
    }
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event },
    ];

    const heading = phaseLabel ? `### ${phaseLabel}\n\n` : '';
    const note = phaseNote ? `${phaseNote}\n\n` : '';
    // C120 — a write that names the critique verb starts a critique run, and
    // the review ledger counts the runs from this line (lib/review-scope.mjs
    // critiqueEntries), whether or not the run reached critique-scope.
    const run = verb === 'critique' ? `${CRITIQUE_RUN_MARKER}\n${heading === '' && note === '' ? '\n' : ''}` : '';
    const newBody = appendToBody(body, `${run}${heading}${note}`);
    // ADR-0072 groundwork — the critique run this write begins: its outcome
    // starts unrecorded, with where its review attempts begin.
    if (verb === 'critique') beginCritiqueOutcome(frontmatter, newBody, { env, host, now });

    const detail = await nextStepDetailFlags(frontmatter, detailPlan, { host, checkout: adviceCheckout, now });
    await writeWorkflow(workflowPath, frontmatter, newBody, ownership, { nextStep: nextStepWrite !== null, detail });
    // ADR-0067 Decision 8 — a gate set again over itself that names another
    // run, or none, retires the task file of the run it replaced.
    const retired = replacedRunId === null
      ? { retired: null, warning: null }
      : await retireConsensusTask(workflowPath, frontmatter.workflow_id, replacedRunId, ownership);
    return { frontmatter, workflowPath, retired, basisChecked: expected !== null };
  }, { env, host, writer: writerOf(operation) }));
}

// -----------------------------------------------------------------------------
// Public API: snapshot — used by hooks per ADR-0011 §4

export async function snapshot({
  workflowPath,
  host,
  trigger,
  statusDigest,
  // As every writer's: the attempt mark (withFileLock, ADR-0068 Decision 5).
  env = process.env,
  now = new Date(),
}) {
  validateHost(host);
  validateSnapshotTrigger(trigger);

  return withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    const nowIso = isoUtc(now);

    frontmatter.updated_at = nowIso;
    frontmatter.last_snapshot = {
      at: nowIso,
      trigger,
      status_digest: statusDigest ?? '',
    };
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event: 'snapshot' },
    ];

    // A snapshot keeps the revision (bumpRevision): it is no change.
    await writeWorkflow(workflowPath, frontmatter, body, ownership, { keepRevision: true });
    return { frontmatter, workflowPath };
  }, { env, host, writer: LANE_WRITERS.snapshot });
}

// -----------------------------------------------------------------------------
// Public API: read

export async function readWorkflow(workflowPath) {
  const text = await readFile(workflowPath, 'utf8');
  return parseWorkflowFile(text);
}

// -----------------------------------------------------------------------------
// ADR-0017 schema 1.1 helpers — checkpoint, ensemble bookkeeping, archive
//
// All mutation helpers acquire `withFileLock` for the workflow file and
// route every disk write through `atomicWrite` so the ownership-token
// recheck (Phase 6 fix #2) still applies.

/**
 * Apply the ADR-0017 §sub-decision-4 retention cap to an `ensemble_results`
 * list. Sorts oldest→newest by `completed_at` and trims to `cap`. The
 * input array is **not** mutated; a new array is returned.
 *
 * @param {Array<object>} entries
 * @param {number} cap
 * @returns {Array<object>}
 */
export function pruneEnsembleResults(entries, cap = ENSEMBLE_RESULTS_RETENTION_CAP) {
  if (!Array.isArray(entries)) {
    throw new Error('pruneEnsembleResults: entries must be an array');
  }
  if (!Number.isInteger(cap) || cap < 0) {
    throw new Error(`pruneEnsembleResults: cap must be a non-negative integer (got ${cap})`);
  }
  if (entries.length <= cap) return [...entries];
  const sorted = [...entries].sort((a, b) => {
    const ka = a?.completed_at ?? '';
    const kb = b?.completed_at ?? '';
    if (ka < kb) return -1;
    if (ka > kb) return 1;
    return 0;
  });
  return sorted.slice(sorted.length - cap);
}

/**
 * ADR-0017 §sub-decision 4 — record a pending ensemble dispatch.
 *
 * Idempotency: if an entry with the same `run_id` already exists in
 * `pending_ensemble`, it is replaced (not duplicated). This keeps
 * dispatch-side retries safe and prevents the pending list from growing
 * unboundedly under restart loops.
 *
 * Required fields are validated at the call boundary (Codex review M3 —
 * partial entries with empty phase / ensemble_type would otherwise pass
 * silently and corrupt drift / retrospection queries).
 */
export async function recordPendingEnsemble({
  workflowPath,
  phase,
  ensemble_type,
  run_id,
  started_at,
  // A pending run is part of the handoff: under an autopilot run the write is
  // held to the attempt mark (withFileLock, ADR-0068 Decision 5).
  host = 'claude',
  env = process.env,
  now = new Date(),
}) {
  for (const [name, val] of [
    ['phase', phase],
    ['ensemble_type', ensemble_type],
    ['run_id', run_id],
  ]) {
    if (typeof val !== 'string' || val.length === 0) {
      throw new Error(
        `recordPendingEnsemble: ${name} must be a non-empty string (got ${JSON.stringify(val)})`,
      );
    }
  }
  // Codex re-review M-3: reject non-string `started_at` so the writer
  // does not produce a file the next reader will reject (yamlScalar
  // would happily emit a number, but validateListOfObjectsValueTypes
  // requires string on read).
  if (started_at !== undefined && typeof started_at !== 'string') {
    throw new Error(
      `recordPendingEnsemble: started_at must be a string (got ${typeof started_at})`,
    );
  }
  return withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    const nowIso = isoUtc(now);
    const entry = {
      phase,
      ensemble_type,
      run_id,
      started_at: started_at ?? nowIso,
    };
    const existing = Array.isArray(frontmatter.pending_ensemble)
      ? frontmatter.pending_ensemble.filter((e) => e.run_id !== run_id)
      : [];
    frontmatter.pending_ensemble = [...existing, entry];
    // C163 A1a — a review's attempt is registered (open) in the same write,
    // before the runner can fail to find or launch its peer: an attempt that
    // never closes reads `unknown`, never absent.
    stageReviewAttempt(frontmatter, {
      id: run_id, phase, type: ensemble_type, state: 'open', run_id, registered_at: nowIso,
    });
    frontmatter.updated_at = nowIso;
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    return { frontmatter, workflowPath };
  }, { env, host, writer: LANE_WRITERS.plain });
}

/**
 * C163 A1a — stage one review-attempt write (registration or outcome) on a
 * frontmatter read under the workflow's lock, for the caller's own write.
 * A type that is not a review records no attempt. A document this writer
 * cannot read (a later version, or unreadable) is left as it is, with a
 * warning: recording never stops the write it rides on. `listed` is the
 * results list the caller's write prunes, its own row appended (a commit's);
 * its gaps are observed before the prune, so a row appended and pruned in the
 * same write leaves its gap too. With none, the list as found.
 */
function stageReviewAttempt(frontmatter, attempt, { listed = frontmatter.ensemble_results, cap = ENSEMBLE_RESULTS_RETENTION_CAP } = {}) {
  // Only the gaps the results show, no attempt: a commit that makes no
  // outcome of its own (a repeat, or a type that is no review), before it
  // prunes the rows that show them.
  if (attempt.state === 'gaps') {
    const out = observeReviewGaps(frontmatter[REVIEW_ATTEMPTS_KEY], frontmatter.ensemble_results, { cap, listed });
    if (out.changed) frontmatter[REVIEW_ATTEMPTS_KEY] = out.raw;
    return { recorded: false, changed: out.changed, kept: null };
  }
  if (!isReviewType(attempt.type)) return { recorded: false, changed: false, kept: null };
  // A raw verdict word that is no token (a caller's free text) is not kept;
  // the outcome mapped from it is.
  const record = { ...attempt };
  if (record.verdict !== undefined && !(typeof record.verdict === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(record.verdict))) delete record.verdict;
  let out;
  try {
    out = applyReviewAttempt(frontmatter[REVIEW_ATTEMPTS_KEY], record, {
      results: frontmatter.ensemble_results, listed, cap,
    });
  } catch (err) {
    // An attempt the document refuses (a value it cannot hold) is not
    // recorded, and its gap still is: the results the prune cuts are observed
    // against the document as it was, so the row it leaves with no attempt
    // reads `missing-outcome` once pruned.
    const gaps = observeReviewGaps(frontmatter[REVIEW_ATTEMPTS_KEY], frontmatter.ensemble_results, { cap, listed });
    out = { recorded: false, changed: gaps.changed, raw: gaps.raw, kept: null, diagnostic: err.message };
  }
  if (out.diagnostic) process.stderr.write(`⚠ review attempt ${attempt.id} not recorded: ${out.diagnostic}\n`);
  if (out.changed) frontmatter[REVIEW_ATTEMPTS_KEY] = out.raw;
  return out;
}

/**
 * C163 A2b (ADR-0069 Decision 1) — stage what ties one attempt to its change
 * on a frontmatter read under the lock. As with the attempt, recording never
 * stops the write it rides on; a document this writer cannot read is left as it
 * is, with a warning, and the change then reads not comparable.
 */
function stageReviewBinding(frontmatter, attemptId, binding) {
  if (!binding) return false;
  // The ledger as it stands with this attempt closed in it: its position there
  // orders the review against the others (ADR-0069 Decision 3).
  const { attempts } = projectReviewOutcomes(frontmatter, { cap: ENSEMBLE_RESULTS_RETENTION_CAP });
  const out = applyReviewBinding(frontmatter[REVIEW_BINDINGS_KEY], attemptId, binding, { attempts });
  if (out.diagnostic) process.stderr.write(`⚠ what review attempt ${attemptId} is of was not recorded: ${out.diagnostic}\n`);
  if (out.changed) frontmatter[REVIEW_BINDINGS_KEY] = out.raw;
  return out.changed;
}

/**
 * C163 A1a — record the outcome of a review attempt that has no
 * `ensemble_results` row: a review that never launched (skipped or
 * unavailable, with its reason) or an unsettled attempt explicitly replaced
 * (superseded, with its replacement). Idempotent by attempt id: the first
 * outcome is kept. It writes nothing else, so the legacy results, their counts
 * and the pending rows are unchanged.
 */
export async function recordReviewAttempt({
  workflowPath,
  attempt,
  binding = null,
  host = 'claude',
  env = process.env,
  now = new Date(),
}) {
  if (!attempt || attempt.state !== 'closed') throw new Error('recordReviewAttempt: attempt must be a closed attempt');
  if (!isReviewType(attempt.type)) throw new Error(`recordReviewAttempt: ${JSON.stringify(attempt.type)} is not a review type`);
  return withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    const nowIso = isoUtc(now);
    const out = stageReviewAttempt(frontmatter, { recorded_at: nowIso, ...attempt });
    const bound = out.recorded && stageReviewBinding(frontmatter, attempt.id, binding);
    if (out.changed || bound) {
      frontmatter.updated_at = nowIso;
      await writeWorkflow(workflowPath, frontmatter, body, ownership);
    }
    return { workflowPath, recorded: out.recorded, changed: out.changed, kept: out.kept, diagnostic: out.diagnostic ?? null };
  }, { env, host, writer: LANE_WRITERS.plain });
}

/**
 * C163 A1a — mark an unsettled review attempt superseded by another. Only an
 * attempt still open (registered, never closed) can be superseded; the
 * replacement is named. Its pending row, if any, is left for its settle.
 */
export async function supersedeReviewAttempt({ workflowPath, attemptId, supersededBy, host = 'claude', env = process.env, now = new Date() }) {
  for (const [name, v] of [['attemptId', attemptId], ['supersededBy', supersededBy]]) {
    if (typeof v !== 'string' || v === '') throw new Error(`supersedeReviewAttempt: ${name} must be a non-empty string`);
  }
  if (attemptId === supersededBy) throw new Error('supersedeReviewAttempt: an attempt cannot supersede itself');
  if (!isReviewAttemptId(supersededBy)) throw new Error(`supersedeReviewAttempt: ${JSON.stringify(supersededBy)} is not an attempt id`);
  return withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    const view = projectReviewOutcomes(frontmatter, { cap: ENSEMBLE_RESULTS_RETENTION_CAP });
    const target = view.attempts.find((a) => a.id === attemptId);
    if (!target) throw new Error(`supersedeReviewAttempt: no review attempt ${attemptId} on ${frontmatter.workflow_id}`);
    if (target.state !== 'open') {
      return { workflowPath, recorded: true, changed: false, kept: target };
    }
    // A replacement registers after the attempt it replaces: one listed at or
    // before it is refused, since the review gate reads the last listed
    // attempt and never follows a link back (critique of 2026-11-07, MAJOR 2):
    // a link back would revive an earlier outcome, a pass or an attempt the
    // owner accepted.
    const at = view.attempts.findIndex((a) => a.id === attemptId);
    const back = view.attempts.findIndex((a) => a.id === supersededBy);
    if (back !== -1 && back < at) {
      throw new Error(`supersedeReviewAttempt: ${supersededBy} is listed before ${attemptId}; a replacement is an attempt registered after the one it replaces`);
    }
    const nowIso = isoUtc(now);
    const out = stageReviewAttempt(frontmatter, {
      id: attemptId, phase: target.phase, type: target.type, state: 'closed', outcome: 'superseded',
      superseded_by: supersededBy, tree: null, tree_reason: 'superseded', recorded_at: nowIso,
    });
    if (!out.recorded) throw new Error(`supersedeReviewAttempt: ${attemptId} was not recorded superseded (${out.diagnostic ?? 'the document cannot be written'})`);
    if (out.changed) {
      frontmatter.updated_at = nowIso;
      await writeWorkflow(workflowPath, frontmatter, body, ownership);
    }
    return { workflowPath, recorded: out.recorded, changed: out.changed, kept: out.kept };
  }, { env, host, writer: LANE_WRITERS.plain });
}

/**
 * C163 A1b (ADR-0063 and ADR-0028, implementation notes of 2026-11-07) — the
 * review gate of a workflow, with the change compared: `reviewGate` (its
 * latest review outcome, whether it holds a commit back, the owner's
 * acceptance), and, when an acceptance names the latest attempt, whether the
 * working tree of `repoRoot` is still the one it was given for (`change`:
 * `same`, `moved` or `unreadable`). The tree alone is compared, as a review
 * snapshot would hold it: a commit of the accepted content (the recovery
 * path's) keeps it, an edit moves it. `held` is true while the latest outcome
 * blocks and no acceptance covers both the attempt and the tree. Read-only.
 *
 * C163 A2b (ADR-0069 Decision 3) — `binding`, a comparison of the change
 * (reviewBindingCheck) that read reviews which count and compared them, narrows
 * the read to reviews of that change: an attempt recorded for another change
 * (`binding.other_change_attempts`) holds nothing here, and the comparison
 * answers for it instead. A comparison that read none (`no-reviews`), or proved
 * nothing (`not-comparable`), names none, and the gate stays conservative.
 */
export async function reviewGateCheck({ workflowPath, repoRoot, frontmatter = null, binding = null }) {
  const fm = frontmatter ?? parseWorkflowFile(await readFile(workflowPath, 'utf8')).frontmatter;
  const otherChange = Array.isArray(binding?.other_change_attempts) ? new Set(binding.other_change_attempts) : null;
  const gate = reviewGate(fm, { cap: ENSEMBLE_RESULTS_RETENTION_CAP, otherChange });
  let change = null;
  if (gate.blocking && gate.acceptance.state === 'matches') {
    const checkout = await workflowCheckout(repoRoot, fm);
    if (!checkout.ok) change = { state: 'unreadable', reason: checkout.reason, message: checkout.message };
    else if (checkout.tree !== gate.acceptance.doc.tree) change = { state: 'moved', tree: checkout.tree, accepted_tree: gate.acceptance.doc.tree };
    else change = { state: 'same', tree: checkout.tree };
  }
  const accepted = gate.blocking && gate.acceptance.state === 'matches' && change?.state === 'same';
  return { ...gate, change, held: gate.blocking && !accepted };
}

/**
 * C163 A1b — why a review gate holds the commit back, in one sentence that
 * names the attempt, its outcome and error kind, and the owner's two ways on:
 * a new review, or an acceptance of this attempt. Null when it does not hold.
 */
export function reviewHoldText(check, { workflowPath = '<workflow>' } = {}) {
  if (!check?.held) return null;
  const id = check.latest?.id ?? null;
  const why = check.acceptance.state === 'matches' && check.change?.state === 'moved'
    ? `the owner accepted it for another change (the working tree is ${check.change.tree}, the acceptance names ${check.change.accepted_tree})`
    : check.acceptance.state === 'matches' && check.change?.state === 'unreadable'
      ? `the owner accepted it, but the working tree cannot be compared (${check.change.reason})`
      : check.acceptance.state === 'stale' && check.acceptance.reason === 'outcome-changed'
        ? `the owner accepted it when it read ${check.acceptance.doc.outcome}, and it reads another outcome now`
        : check.acceptance.state === 'stale' && check.acceptance.reason === 'history-changed'
        ? 'the owner accepted it, and a gap in the review history was found since'
        : check.acceptance.state === 'stale' && check.acceptance.doc.attempt_id === id
        ? 'the owner accepted it before a later review was registered'
        : check.acceptance.state === 'stale'
        ? `the owner's acceptance names another attempt (${check.acceptance.doc.attempt_id}), which a later review replaced`
        : check.acceptance.state === 'unreadable'
          ? `the owner's acceptance cannot be read (${check.acceptance.diagnostic})`
          : 'the owner has not accepted it';
  // The path as one shell word (critique of 2026-11-07, refine-verify MINOR):
  // quoted when it holds anything but a plain path's characters; a path with
  // a control character, which no line can print, is left out.
  const printable = typeof workflowPath === 'string' && workflowPath !== '' && !/[\u0000-\u001f\u007f]/.test(workflowPath);
  const word = printable && /^[A-Za-z0-9_@%+=:,./-]+$/.test(workflowPath) ? workflowPath : `'${String(workflowPath).replace(/'/g, `'\\''`)}'`;
  // A record this reader cannot use takes neither way on: only a repair, or an
  // upgrade, gets out (critique of 2026-11-07, third pass, MAJOR 3).
  const repair = reviewRecordRepairText(check.latest);
  if (repair) return `the latest review outcome holds the commit back: ${latestOutcomeText(check)}; ${repair}`;
  // An attempt still open has no outcome to accept (acceptReviewAttempt), and
  // a legacy row with no run id names nothing to accept.
  if (check.latest?.open || !id) {
    return `the latest review outcome holds the commit back: ${latestOutcomeText(check)}; ${why}. ` +
      `Run the review again (a new outcome replaces it); ${id ? `${id} is still open, so it cannot be accepted until its run is settled` : 'the record names no attempt that can be accepted'}`;
  }
  const accept = printable
    ? `accept this attempt with \`state.mjs review-accept --workflow-path ${word} --attempt-id ${id} --note-file <file>\` in the workflow's checkout`
    : `accept this attempt with \`state.mjs review-accept --attempt-id ${id}\`, with --workflow-path naming this workflow's file (its path cannot be printed here), in the workflow's checkout`;
  return `the latest review outcome holds the commit back: ${latestOutcomeText(check)}; ${why}. ` +
    `Run the review again (a new outcome replaces it), or, as the owner, ${accept}`;
}

/** The paths a workflow's commit manifest names. */
export function manifestPathsOf(frontmatter) {
  return (Array.isArray(frontmatter?.commit_manifest) ? frontmatter.commit_manifest : []).map((e) => e?.path).filter((p) => typeof p === 'string');
}

/**
 * C163 A2b (critique of 2026-11-08, MAJOR 3) — the paths a commit of this
 * workflow would stage now, with `extras` opted in beside the manifest: the
 * staging set Phase 7's plan and execute derive (phase7-commit.mjs
 * `commitStagingSet`, the manifest's paths git reports changed, an ignored file
 * left out), so the owner's acceptance judges the tree Phase 7 commits, and
 * takes there. A persona with no Phase
 * 7 commits nothing through it: there, the manifest's paths and the extras.
 */
export async function commitPathsOf({ repoRoot, frontmatter, extras = [] }) {
  const phase7 = new URL('./phase7-commit.mjs', import.meta.url);
  if (!existsSync(phase7)) return [...new Set([...manifestPathsOf(frontmatter), ...extras])];
  const { commitStagingSet } = await import(phase7.href);
  return commitStagingSet({ repoRoot, frontmatter, includeExtras: extras });
}

/**
 * C163 A2b (ADR-0069 Decisions 2 and 3) — the comparison of a change with its
 * reviews: `paths` are the paths the commit stages (the tree it will hold,
 * projected through a temporary index, so a series is judged whole before its
 * first commit); none, HEAD's tree. `held` is true when it is `different` or
 * `not-comparable` and no acceptance of the owner's covers this change.
 * Read-only.
 */
export async function reviewBindingCheck({ workflowPath, repoRoot, frontmatter = null, paths = [], argument = null, refresh = true }) {
  const fm = frontmatter ?? parseWorkflowFile(await readFile(workflowPath, 'utf8')).frontmatter;
  const { tree, reason: projectionWhy } = projectedTree(repoRoot, paths);
  // One carry budget for the whole check (ADR-0069 Decision 2 § A base move
  // merged in): the comparison and the outcome gate's narrowing share it.
  const budget = carryBudget();
  const { change, ...comparison } = tree === null
    ? { kind: 'committed', state: 'not-comparable', reason: projectionWhy, failures: [], manifest_sha256: null }
    : compareCommitted({ repoRoot, frontmatter: fm, tree, argument, cap: ENSEMBLE_RESULTS_RETENTION_CAP, refresh, budget });
  const acceptanceKey = comparison.manifest_sha256 ?? (tree === null ? null : manifestDigest([`tree\t${tree}`]));
  const withKey = { ...comparison, acceptance_key: acceptanceKey };
  const judged = comparison.state === 'different' || comparison.state === 'not-comparable';
  const accepted = judged && bindingAccepted(fm, withKey);
  // Decision 3 — the attempts of another change, for the outcome gate's
  // narrowing, only when the comparison read reviews that count and compared
  // them. `no-reviews` read none: a failure of an earlier edit is then all
  // there is, and it keeps holding (critique of 2026-11-07, CRITICAL 1).
  // A review whose every differing entry carries across a move of the branch
  // to land on is of this change (ADR-0069 Decision 2 § A base move merged
  // in), and stays read.
  const otherChange = (comparison.state === 'same' || comparison.state === 'different') && Array.isArray(change)
    ? [...otherChangeAttempts({ repoRoot, frontmatter: fm, change, comparison, budget })]
    : null;
  return { ...withKey, other_change_attempts: otherChange, accepted, held: judged && !accepted };
}

/**
 * C163 A2b — why a comparison holds the commit back, in one sentence that names
 * what differs and the two ways on: a new review of the change, or the owner's
 * acceptance of it. Null when it does not hold.
 */
export function reviewBindingHoldText(check, { workflowPath = '<workflow>', extras = [] } = {}) {
  if (!check?.held) return null;
  const printable = typeof workflowPath === 'string' && workflowPath !== '' && !/[\u0000-\u001f\u007f]/.test(workflowPath);
  const word = printable && /^[A-Za-z0-9_@%+=:,./-]+$/.test(workflowPath) ? workflowPath : `'${String(workflowPath).replace(/'/g, `'\\''`)}'`;
  // Paths the commit stages beyond the manifest are named, so the acceptance is
  // of the same change.
  const quoted = (p) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(p) ? p : `'${String(p).replace(/'/g, `'\\''`)}'`);
  const also = extras.map((p) => ` --include-extra ${quoted(p)}`).join('');
  // No branch to land on (no argument, no macro's integration branch, no
  // refs/remotes/origin/HEAD, which a clone of an empty repository or a git
  // older than 2.48 never writes): nothing was compared, so an acceptance
  // would vouch for a comparison never made. The way on is the missing ref.
  if (check.reason === 'no-landing-branch') {
    return `${comparisonText(check)}. No branch to land on is known: set the repository's default branch with \`git remote set-head origin --auto\` (or name it, \`git remote set-head origin <branch>\`), then run the commit again`;
  }
  const accept = printable
    ? `accept this change with \`state.mjs review-binding-accept --workflow-path ${word}${also} --note-file <file>\` in the workflow's checkout`
    : "accept this change with `state.mjs review-binding-accept`, with --workflow-path naming this workflow's file (its path cannot be printed here), in the workflow's checkout";
  // A comparison with no key (the tree could not be projected: flagged index
  // entries, another repository selected) has nothing an acceptance could name,
  // so the way on is to clear its cause (refine-verify of 2026-11-08, F7).
  if (typeof check.acceptance_key !== 'string') {
    const cause = check.reason === 'index-flags'
      ? 'clear the assume-unchanged or skip-worktree flag on the paths it commits (git update-index --no-assume-unchanged / --no-skip-worktree -- <path>)'
      : check.reason === 'repository-mismatch'
        ? 'unset the GIT_DIR or GIT_WORK_TREE that selects another repository than the checkout'
        : 'resolve why the tree it commits cannot be worked out';
    return `${comparisonText(check)}. It cannot be accepted as it is: ${cause}, then run the commit again`;
  }
  return `${comparisonText(check)}. Review the change as it is now (${commandPrefix()}critique), or, as the owner, ${accept}`;
}

/**
 * C163 A2b (ADR-0069 Decision 3) — the owner's acceptance of a change its
 * reviews do not vouch for, given for this change: an edit makes it stale. Only
 * the owner accepts: under an autopilot run it is refused.
 */
export async function acceptReviewBinding({ workflowPath, repoRoot, note = undefined, argument = null, extras = [], host = 'claude', env = process.env, now = new Date() }) {
  if (isAutopilotRun(env)) {
    throw new Error(`review-binding-accept: refused under an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}); only the owner accepts a change its reviews do not vouch for (ADR-0069 Decision 3)`);
  }
  // The ref is brought up to date before the lock: no writer of this workflow
  // waits on the network.
  await reviewBindingCheck({ workflowPath, repoRoot, argument });
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    // What the commit will stage: the staging set, and what it opted in beside it.
    const paths = await commitPathsOf({ repoRoot, frontmatter, extras });
    const check = await reviewBindingCheck({ workflowPath, repoRoot, frontmatter, paths, argument, refresh: false });
    if (check.state !== 'different' && check.state !== 'not-comparable') {
      throw new Error(`review-binding-accept: the change compares ${check.state}; there is nothing to accept`);
    }
    const nowIso = isoUtc(now);
    frontmatter[REVIEW_BINDING_ACCEPTANCE_KEY] = newBindingAcceptance({ comparison: check, acceptedAt: nowIso, note });
    frontmatter.updated_at = nowIso;
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    return { workflowPath, state: check.state, reason: check.reason ?? null, accepted_for: check.acceptance_key };
  }, { env, host, writer: LANE_WRITERS.plain });
}

/**
 * C163 A2b (ADR-0069 Decision 2) — record the committed comparison of HEAD,
 * keyed by that commit: the landing compares what landed with its manifest. Phase 7 calls
 * it after a workflow's last commit; `state.mjs review-binding-record` records
 * it again for a commit an amend or a local rebase made, on an active or an
 * archived workflow. Nothing is recorded for a partial series.
 */
export async function recordCommittedComparison({ workflowPath, repoRoot, argument = null, host = 'claude', env = process.env, now = new Date(), writer = LANE_WRITERS.plain }) {
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    const check = compareCommitted({ repoRoot, frontmatter, argument, cap: ENSEMBLE_RESULTS_RETENTION_CAP, refresh: false });
    if (typeof check.head !== 'string') return { recorded: false, state: check.state, reason: check.reason };
    const record = {
      state: check.state,
      reason: check.reason ?? undefined,
      branch: check.branch,
      base: check.base,
      result_tree: check.result_tree,
      manifest_sha256: check.manifest_sha256,
      paths: check.failures.slice(0, 20).map((f) => f.path),
      // The owner accepted this change before its commit (review-binding-accept):
      // its landing then reads not comparable, never different again.
      accepted: check.state === 'different' || check.state === 'not-comparable' ? bindingAccepted(frontmatter, check) : undefined,
      at: isoUtc(now),
    };
    const out = applyCommittedComparison(frontmatter[REVIEW_BINDINGS_KEY], check.head, JSON.parse(JSON.stringify(record)));
    if (out.diagnostic) throw new Error(out.diagnostic);
    frontmatter[REVIEW_BINDINGS_KEY] = out.raw;
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    return { recorded: true, commit: check.head, state: check.state, reason: check.reason ?? null, failures: check.failures };
  }, { env, host, writer });
}

/**
 * C163 A1b — the owner's acceptance of the latest review attempt, when its
 * outcome holds a commit back (failed, degraded, unavailable, malformed,
 * unknown, or skipped with no reason or as owner-skip). It records the
 * attempt, the outcome it reads and the working tree it is given for
 * (`review_acceptance`); a later review attempt, another outcome of that
 * attempt, or another tree makes it stale. Only the owner accepts: under an
 * autopilot run it is refused, and it refuses an attempt that is not the
 * latest, not blocking, still open, or whose run is still pending.
 */
export async function acceptReviewAttempt({ workflowPath, repoRoot, attemptId, note = undefined, host = 'claude', env = process.env, now = new Date() }) {
  if (isAutopilotRun(env)) {
    throw new Error(`review-accept: refused under an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}); only the owner accepts a review outcome (ADR-0063 Q2)`);
  }
  if (!isReviewAttemptId(attemptId)) throw new Error(`review-accept: ${JSON.stringify(attemptId)} is not an attempt id`);
  return withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    const gate = reviewGate(frontmatter, { cap: ENSEMBLE_RESULTS_RETENTION_CAP });
    if (gate.latest === null) throw new Error(`review-accept: ${frontmatter.workflow_id} has no review outcome to accept`);
    if (gate.latest.id === null || gate.latest.id === undefined) throw new Error(`review-accept: the review record of ${frontmatter.workflow_id} cannot be read (${gate.latest.reason}); no attempt can be accepted`);
    if (gate.latest.id !== attemptId) throw new Error(`review-accept: ${attemptId} is not the latest review attempt of ${frontmatter.workflow_id} (the latest is ${latestOutcomeText(gate)})`);
    if (!gate.blocking) throw new Error(`review-accept: ${attemptId} is ${gate.latest.outcome}, which holds nothing back; there is nothing to accept`);
    // An attempt still open, or one whose run is still pending, has no outcome
    // yet: an acceptance of it would cover the outcome its settle records
    // later, which the owner never saw.
    const view = projectReviewOutcomes(frontmatter, { cap: ENSEMBLE_RESULTS_RETENTION_CAP });
    const listed = view.attempts.find((a) => a.id === attemptId) ?? null;
    const runId = listed?.run_id ?? attemptId;
    const pending = (Array.isArray(frontmatter.pending_ensemble) ? frontmatter.pending_ensemble : []).some((e) => e?.run_id === runId);
    if (listed?.state === 'open' || pending) {
      throw new Error(`review-accept: ${attemptId} is still open${pending ? ` (run ${runId} is pending)` : ''}, so it has no outcome to accept; collect and settle its run first (peer-runner.mjs settle --run-id ${runId}), then accept the outcome it records. When an older writer already settled the run without closing the attempt (settle answers already-settled), run the review again instead: a new attempt replaces it`);
    }
    const checkout = await workflowCheckout(repoRoot, frontmatter);
    if (!checkout.ok) throw new Error(`review-accept: the working tree cannot be recorded (${checkout.message}); run it in the workflow's checkout`);
    const nowIso = isoUtc(now);
    // The record as the owner saw it: a later registration or a gap found
    // since makes the acceptance stale for good.
    frontmatter[REVIEW_ACCEPTANCE_KEY] = newReviewAcceptance({
      attempt: gate.latest, listed: gate.listed, gaps: gate.coverage.reasons,
      head: checkout.head ?? null, tree: checkout.tree, acceptedAt: nowIso, note,
    });
    frontmatter.updated_at = nowIso;
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    return { workflowPath, attempt_id: attemptId, outcome: gate.latest.outcome, tree: checkout.tree, head: checkout.head ?? null };
  }, { env, host, writer: LANE_WRITERS.plain });
}

/**
 * ADR-0074 Decision 4, item 1 (B1) — count one critique round in the
 * caller's locked write, on a frontmatter read under that lock: only a
 * critique-phase attempt closed with a counting outcome (passed, concerns,
 * conflict), only with continuation on (`level`, resolved before the lock)
 * and never under a named autopilot run, whose own cap counts its rounds.
 * Returns the count's result (lib/continuation-records.mjs
 * countInteractiveRound), or null when nothing is counted. A record this
 * writer cannot read is kept as it is, with a warning: counting never stops
 * the settle it rides on, and the record reads as a stop to every reader.
 */
function stageInteractiveRound(frontmatter, { phase, attempt, outcome, level, env, at }) {
  if (phase !== 'critique' || !COUNTING_OUTCOMES.includes(outcome) || !continuationOn(level)) return null;
  if (typeof env?.AGENTIC_AUTOPILOT === 'string' && env.AGENTIC_AUTOPILOT !== '') return null;
  let out;
  try {
    out = countInteractiveRound(frontmatter[CRITIQUE_ROUNDS_INTERACTIVE_KEY], { attempt, at });
  } catch (err) {
    // A count the record cannot hold (an encode past its size cap) never
    // stops the settle it rides on: nothing is counted, with a warning.
    if (!(err instanceof ContinuationRecordError)) throw err;
    process.stderr.write(`⚠ critique round ${attempt} not counted: ${err.message}\n`);
    return { state: 'unrecordable', rounds: null, limit: null };
  }
  if (out.state === 'unreadable') process.stderr.write(`⚠ critique round ${attempt} not counted: ${out.diagnostic}\n`);
  if (out.state === 'counted') frontmatter[CRITIQUE_ROUNDS_INTERACTIVE_KEY] = out.raw;
  return { state: out.state, rounds: out.rounds, limit: out.limit };
}

/**
 * ADR-0017 §sub-decision 4 — commit an ensemble result via the prescribed
 * three-step atomic mutation in a single `withFileLock` window:
 *
 *   1. Pop the matching `pending_ensemble` entry (by `run_id`).
 *   2. Append `result` to `ensemble_results`.
 *   3. Prune `ensemble_results` to `ENSEMBLE_RESULTS_RETENTION_CAP`.
 *
 * Idempotency: if an `ensemble_results` entry with the same `run_id`
 * already exists, the second commit is a no-op for the results list (the
 * matching pending entry is still removed if present).
 */
// C163 A1a — the outcome the `ensemble-commit` CLI records for a review whose
// run has no ledger (a run with one is refused, and settled from it with
// `peer-runner.mjs settle`): a hand commit reads no evidence, so the attempt
// closes `failed`, reason `verdict-only`, with no tree. Closed, it never
// reads `passed`, and it is not mistaken for an older writer's open attempt
// (`legacy-writer`).
export const VERDICT_ONLY_REVIEW = Object.freeze({
  outcome: 'failed', reason: 'verdict-only', tree: null, tree_reason: 'evidence-missing',
});

export async function commitEnsemble({
  workflowPath,
  run_id,
  phase,
  ensemble_type,
  verdict,
  summary,
  completed_at,
  codex_session_id = null,
  cap = ENSEMBLE_RESULTS_RETENTION_CAP,
  // C163 A1a — the review attempt's outcome as settle read it from the run
  // ledger: `{outcome, reason, status, error_kind, tree, tree_reason}`,
  // recorded in this same write, for a review type only. With none (a caller
  // that has only the verdict) no outcome is recorded: a verdict is no
  // evidence of how the run went. The `ensemble-commit` CLI passes
  // VERDICT_ONLY_REVIEW, which closes the attempt `failed`.
  review = null,
  // ADR-0074 Decision 4, item 1 — the effective interactive_continue level
  // the caller resolved before this lock (lib/continuation-level.mjs): with
  // `local` or `land`, a critique-phase review attempt this write closes
  // with a counting outcome is counted once in critique_rounds_interactive.
  continuationLevel = 'off',
  // The checkout that level is read from: given, the level counts only while
  // it has the workflow's branch checked out, checked under this lock, so a
  // checkout that switched branch since the level was read counts nothing.
  continuationCheckout = null,
  // As recordPendingEnsemble's: the attempt mark (withFileLock, ADR-0068
  // Decision 5).
  host = 'claude',
  env = process.env,
  now = new Date(),
}) {
  // Required field validation at the call boundary (Codex review M4 —
  // partial commits with empty verdict / summary would otherwise corrupt
  // retrospective ensemble-quality queries).
  for (const [name, val] of [
    ['run_id', run_id],
    ['phase', phase],
    ['ensemble_type', ensemble_type],
    ['verdict', verdict],
    ['summary', summary],
  ]) {
    if (typeof val !== 'string' || val.length === 0) {
      throw new Error(
        `commitEnsemble: ${name} must be a non-empty string (got ${JSON.stringify(val)})`,
      );
    }
  }
  if (
    codex_session_id !== null &&
    codex_session_id !== undefined &&
    typeof codex_session_id !== 'string'
  ) {
    throw new Error(
      `commitEnsemble: codex_session_id must be string|null (got ${typeof codex_session_id})`,
    );
  }
  // Codex re-review M-3: reject non-string `completed_at` for the same
  // reason as recordPendingEnsemble's started_at gate.
  if (completed_at !== undefined && typeof completed_at !== 'string') {
    throw new Error(
      `commitEnsemble: completed_at must be a string (got ${typeof completed_at})`,
    );
  }
  return withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    const nowIso = isoUtc(now);

    // Step 1: pop matching pending (no-op if missing).
    const pending = Array.isArray(frontmatter.pending_ensemble)
      ? frontmatter.pending_ensemble
      : [];
    frontmatter.pending_ensemble = pending.filter((e) => e.run_id !== run_id);

    // Step 2: append result idempotently.
    const existing = Array.isArray(frontmatter.ensemble_results)
      ? frontmatter.ensemble_results
      : [];
    const alreadyCommitted = existing.some((e) => e.run_id === run_id);
    let next;
    if (alreadyCommitted) {
      next = existing;
    } else {
      const entry = {
        phase,
        ensemble_type,
        run_id,
        verdict,
        summary,
        completed_at: completed_at ?? nowIso,
        codex_session_id,
      };
      next = [...existing, entry];
    }

    // C163 A1a — close the review attempt (before the prune, which a new
    // document reads to tell whether earlier reviews preceded it). A repeat of
    // a result already recorded makes no outcome of its own: the row it finds
    // was written by another commit, an older writer's when the attempt is
    // still open, and its verdict is no evidence of how the run went, so the
    // attempt stays open (`unknown`, the gap `legacy-writer`) and a row with
    // no attempt stays a legacy row. Every commit that closes nothing (a
    // repeat, or a type that is no review) still records the gaps the results
    // show before the prune drops their rows. So does a commit with only a
    // verdict (`review` null, an in-process caller with no run evidence):
    // its row reads `unknown`, as an older writer's does, and never `passed`
    // (the `ensemble-commit` CLI passes VERDICT_ONLY_REVIEW instead, and
    // closes the attempt `failed`). The gaps are read from the list the
    // prune cuts (`next`, this row appended), so a row appended and pruned in
    // this same write (an older `completed_at`) leaves its gap too.
    const prunes = { listed: next, cap };
    let interactiveRound = null;
    if (!alreadyCommitted && isReviewType(ensemble_type) && review) {
      const staged = stageReviewAttempt(frontmatter, {
        id: run_id,
        phase,
        type: ensemble_type,
        state: 'closed',
        run_id,
        outcome: review.outcome,
        verdict,
        status: review.status ?? undefined,
        error_kind: review.error_kind ?? undefined,
        reason: review.reason ?? undefined,
        tree: review.tree ?? null,
        tree_reason: review.tree ? undefined : (review.tree_reason ?? 'not-reported'),
        recorded_at: nowIso,
      }, prunes);
      // C163 A2b — what the review was of, from the run's ledger.
      stageReviewBinding(frontmatter, run_id, review.binding ?? null);
      // ADR-0074 Decision 4, item 1 — counted on the attempt's transition to
      // closed in this write, never on the result row: a replay finds the
      // attempt closed (kept), so a pruned row, or a settle repeated after a
      // grant, counts nothing again.
      const newlyClosed = staged.recorded && staged.changed && staged.kept === null;
      if (newlyClosed) {
        const expected = frontmatter.git_baseline?.branch;
        const onBranch = continuationCheckout === null || typeof expected !== 'string' || expected === '' || currentGitBranch(continuationCheckout) === expected;
        interactiveRound = stageInteractiveRound(frontmatter, { phase, attempt: run_id, outcome: review.outcome, level: onBranch ? continuationLevel : 'off', env, at: nowIso });
      }
    } else {
      stageReviewAttempt(frontmatter, { id: run_id, phase, type: ensemble_type, state: 'gaps' }, prunes);
    }

    // Step 3: prune.
    frontmatter.ensemble_results = pruneEnsembleResults(next, cap);
    frontmatter.updated_at = nowIso;

    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    // `kept`: the entry already recorded for this run id, read under the lock.
    const kept = alreadyCommitted ? existing.find((e) => e.run_id === run_id) : null;
    return { frontmatter, workflowPath, idempotentSkip: alreadyCommitted, kept, interactiveRound };
  }, { env, host, writer: LANE_WRITERS.settlement, runId: run_id });
}

// -----------------------------------------------------------------------------
// ADR-0028 §Layer-2 — commit_manifest record helpers (T3b)
//
// SCOPE — wiring-pending notice (Codex critique M1):
// These helpers ship the WRITE primitive for `commit_manifest`. The
// compose/refine command flows (`commands/compose.md` + `commands/refine.md`)
// do NOT yet invoke them — that wiring is the responsibility of a follow-up
// PR co-landing with the ADR-0028 §Layer-3 Phase 7 driver
// (a Phase 7 commit driver; commit_surface is off here). Until one lands,
// `frontmatter.commit_manifest` will be empty on every workflow, and
// Phase 7 Layer 3's `manifest_paths = []` branch will trigger the
// "ASK the user to approve all of git_changes" fallback path. This split
// is intentional per ADR-0028 §Layer-3 PR sequencing: Layer 2 helpers
// land first so the schema migration is non-breaking; Layer 3 ships the
// staging logic and the command-side Write/Edit hooks atomically together.
//
// Command-mode boundary (per `core/skills/compose/SKILL.md` line 148 +
// `core/skills/refine/SKILL.md` line 156): the workflow file is mutated only
// when the verb skill is invoked as a sub-step of a persona workflow
// command. The helpers respect that boundary by no-op'ing when
// `workflowPath` is falsy — the CLI shim passes `--workflow-path "$ACTIVE"`
// verbatim, and `$ACTIVE` is empty when no workflow of this persona is on the
// current branch. Standalone invocations therefore do not mutate.
//
// Append-only and non-deduplicating: a path may legitimately be touched
// in compose, edited in refine, and then re-edited in another refine
// sub-step. The Phase 7 staging gate (Layer 3) reads the union of
// `commit_manifest` paths via `frontmatter.commit_manifest.map(e => e.path)`
// and intersects with `git_changes`, so duplicate entries are harmless
// and accurately reflect provenance.
//
// Pathspec injection defense (Codex critique M2 + Refine-verify N1):
// `path` is stored verbatim for Phase 7 Layer 3 to consume via
// `git add <path>`. The four checks (leading `-` / `:` / `/`, `..`
// traversal) live in the shared `assertSafePath` helper at
// `scripts/validate-commit.mjs` so the WRITE boundary
// here and the Layer 3 READ-side gate in `phase7-commit.mjs` share a
// single source of truth (PR1 N1 deferral closure, ADR-0028 §Layer-3).
//
// READ-side defense — Layer 3 re-validation contract: the parser
// (`parseWorkflowFile` + `validateListOfObjectsField`) does NOT re-run
// the four pathspec checks on entries READ BACK from disk. A workflow
// file that is hand-edited or originated outside the helper code path
// can therefore carry a malicious `path` value. Layer 3's Phase 7
// staging code (a Phase 7 commit driver, when one exists) MUST
// re-validate each `commit_manifest[*].path` (via the same
// `assertSafePath`) before passing to `git add`. The read-side parser
// stays permissive so legitimate user edits (e.g., fixing a typo in
// `path`) keep working; write-side hardening + Layer 3 re-validation
// is the two-layer defense.
//
// Legacy-schema policy (Codex compose-time review G2): a workflow file on
// the disk-recorded schema `"1.1"` is permitted to receive a
// `commit_manifest` entry without bumping the schema marker. ADR-0017
// §"Schema versioning policy" mandates that mutation helpers preserve the
// disk-recorded schema (no silent promotion); the parser tolerantly accepts
// the 1.2-only key on a 1.1 file because `FRONTMATTER_KEY_ORDER` is the
// single closed-schema gate (not the schema-version field). This preserves
// in-flight workflow UX — a 1.1 workflow bootstrapped before the emit bump
// (a5cbace) can still call into Phase 7 helpers without an explicit upgrade
// step. Tools that key on the literal `schema === "1.2"` marker to detect
// feature availability should instead probe `'commit_manifest' in frontmatter`.
// -----------------------------------------------------------------------------

const VALID_MANIFEST_OPS = new Set(['create', 'edit']);

async function recordManifestEntry({
  workflowPath,
  path: filePath,
  op,
  phase,
  recorded_at,
  now,
  // The staging set Phase 7 reads: under an autopilot run, held to the
  // attempt mark as every write is (withFileLock, ADR-0068 Decision 5), on
  // the caller's host.
  env = process.env,
  host,
}) {
  // Command-mode boundary — see helper-section header above.
  if (workflowPath === undefined || workflowPath === null || workflowPath === '') {
    return { skipped: true, reason: 'no-active-workflow' };
  }
  // Pathspec injection defense — shared helper covers the four checks
  // (leading `-`, leading `:`, absolute, `..` traversal). The same helper
  // is re-used by phase7-commit.mjs's read-side pre-stage gate so the
  // hardening lives in one place (ADR-0028 N1 — PR1 deferral promoted to
  // shared via validate-commit.mjs#assertSafePath).
  try {
    assertSafePath(filePath);
  } catch (err) {
    // Preserve the original recordManifestEntry-prefixed error surface
    // (test assertions and external callers key on this).
    throw new Error(
      `recordManifestEntry: ${err.message.replace(/^assertSafePath:\s*/, '')}`,
    );
  }
  if (!VALID_MANIFEST_OPS.has(op)) {
    throw new Error(
      `recordManifestEntry: op must be one of ${[...VALID_MANIFEST_OPS].join(', ')} (got ${JSON.stringify(op)})`,
    );
  }
  if (recorded_at !== undefined && typeof recorded_at !== 'string') {
    throw new Error(
      `recordManifestEntry: recorded_at must be a string (got ${typeof recorded_at})`,
    );
  }
  return withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    const nowIso = isoUtc(now ?? new Date());
    const entry = {
      path: filePath,
      phase,
      op,
      recorded_at: recorded_at ?? nowIso,
    };
    const existing = Array.isArray(frontmatter.commit_manifest)
      ? frontmatter.commit_manifest
      : [];
    frontmatter.commit_manifest = [...existing, entry];
    frontmatter.updated_at = nowIso;
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    return { frontmatter, workflowPath, entry };
  }, { env, ...(host === undefined ? {} : { host: validHost(host) }), writer: LANE_WRITERS.plain });
}

/**
 * ADR-0028 §Layer-2 — append a `{path, phase: 'compose', op, recorded_at}`
 * entry to `commit_manifest`. Called by `commands/compose.md` after a
 * Write/Edit during a workflow-command sub-step; no-ops when
 * `workflowPath` is empty (standalone-invocation boundary).
 */
export async function recordComposedFile({ workflowPath, path, op, recorded_at, now, env, host } = {}) {
  return recordManifestEntry({
    workflowPath,
    path,
    op,
    phase: 'compose',
    recorded_at,
    now,
    env,
    host,
  });
}

/**
 * ADR-0028 §Layer-2 — append a `{path, phase: 'refine', op, recorded_at}`
 * entry to `commit_manifest`. Called by `commands/refine.md` after a
 * Write/Edit during a workflow-command sub-step; no-ops when
 * `workflowPath` is empty (standalone-invocation boundary).
 */
export async function recordRefineFile({ workflowPath, path, op, recorded_at, now, env, host } = {}) {
  return recordManifestEntry({
    workflowPath,
    path,
    op,
    phase: 'refine',
    recorded_at,
    now,
    env,
    host,
  });
}

// The ADR-0028 §P10 setParentWritebackMarker / clearParentWritebackMarker
// pair belongs to dispatch_target; it sits with the other capability-only
// writers before archiveWorkflow.

/**
 * ADR-0017 §sub-decision 2 — set `latest_checkpoint` and append a
 * `checkpointed` `host_history` entry under the per-file lock.
 */
export async function setCheckpoint({
  workflowPath,
  host,
  summary,
  // As every writer's: the attempt mark (withFileLock, ADR-0068 Decision 5).
  env = process.env,
  now = new Date(),
}) {
  validateHost(host);
  if (typeof summary !== 'string' || summary.length === 0) {
    throw new Error('setCheckpoint: summary must be a non-empty string');
  }
  // ADR-0068 Decision 2, item 7 — a checkpoint is an operation of one write:
  // admitted as any first write is (one operation at a time in a lane, and
  // none while the holds cannot be read), it leaves no entry.
  const operation = await prepareChildOperation({ point: 'once', kind: 'checkpoint', workflowPath, host, env, now });
  return withOperation(operation, () => withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    const nowIso = isoUtc(now);
    operation.inLock(frontmatter);
    frontmatter.latest_checkpoint = { at: nowIso, summary };
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event: 'checkpointed' },
    ];
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    return { frontmatter, workflowPath };
  }, { env, host, writer: writerOf(operation) }));
}

// ADR-0074 Decision 3, item 2 (implementation note of 2026-12-08,
// D1-direction-approval) — the two direction records' writers. Each writes
// its record and `updated_at` only: no phase note and no `host_history`
// event, so a fresh next-step detail stays fresh (its publication digest
// leaves out every continuation record and the fields every write stamps),
// and either may follow the verb's terminal write. Neither rewrites the other
// record, and neither replaces a record this version cannot read (malformed
// or newer): that write refuses. A record that a later decide or plan has
// passed is told apart by lib/direction-records.mjs's directionBinding, never
// by a write. Engineer's alone (commit_surface): the founder's and designer's
// approvals are unchanged (ADR-0074 Decision 3). Both are `plain` lane
// writers, as awaiting-owner-set is.
//
// Each takes the context the agent read before it asked the owner or judged
// the plan (`direction-context`, kept by the runbook as a file a program
// wrote), and compares it, under the workflow's lock, with what the workflow
// holds now: the workflow, the decide binding (note and run), the approval
// seen, and for a mark the plan and its plan-verify attempt. Anything that
// moved since refuses the write, so an answer or a judgment lands only on
// what it was given for.

/** What `direction-context` prints: the decide binding and the records against the body. */
export async function directionContext({ workflowPath }) {
  const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  return contextOf(frontmatter, body);
}

// The record a writer compares as it was read: the digest of the stored
// scalar, or null when there is none, so any rewrite of it reads as another.
const recordDigest = (raw) => (raw === undefined ? null : sha256Hex(typeof raw === 'string' ? raw : JSON.stringify(raw)));

function contextOf(frontmatter, body) {
  const binding = directionBinding(frontmatter, body);
  const review = planVerifyState(frontmatter);
  return {
    workflow_id: frontmatter.workflow_id,
    decide: binding.decide,
    plan: binding.plan,
    plan_verify_attempt: review.attempt,
    plan_verify: { readable: review.readable, attempt: review.attempt, digest: review.digest, why: review.why },
    approval: { state: binding.approval.state, id: binding.approval.doc?.id ?? null, direction: binding.approval.doc?.direction ?? null, why: binding.approval.why },
    mark: { state: binding.mark.state, confidence: binding.mark.doc?.confidence ?? null, approval_id: binding.mark.doc?.approval_id ?? null, record: recordDigest(frontmatter[WITHIN_DIRECTION_KEY]), why: binding.mark.why },
  };
}

/** The context file a runbook kept, read and checked for the fields the writers compare. */
export function readDirectionContextFile(path, flag) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`${flag}: cannot read the context ${path} (${err.code ?? err.message}); run the context read first. Nothing was written.`);
  }
  if (!parsed || typeof parsed !== 'object' || typeof parsed.workflow_id !== 'string' || !parsed.approval || typeof parsed.approval !== 'object') {
    throw new Error(`${flag}: ${path} is not a context direction-context printed; run the context read again. Nothing was written.`);
  }
  return parsed;
}

const sameDecide = (a, b) => Boolean(a) && Boolean(b)
  && a.workflow_id === b.workflow_id && a.run_id === b.run_id && a.note_digest === b.note_digest;

// The persona, the workflow and the lock's view of the workflow: the checks
// both writers make before they compare their own fields.
function checkDirectionTarget(what, frontmatter, context) {
  if (frontmatter.persona !== undefined && frontmatter.persona !== personaName()) {
    throw new Error(`${what}: the workflow is ${frontmatter.persona}'s, not ${personaName()}'s; nothing was written.`);
  }
  if (context.workflow_id !== frontmatter.workflow_id) {
    throw new Error(`${what}: the context was read from workflow ${context.workflow_id}, not ${frontmatter.workflow_id}; read the context again on this workflow. Nothing was written.`);
  }
}

/**
 * The owner's one answer to the direction and the plan outline shown with
 * it: `direction_approval`, bound to the decide result the context read
 * before the owner was asked. The same binding, shown digest and direction
 * again write nothing and return the recorded id.
 */
export async function directionApprove({
  workflowPath,
  host,
  direction,
  shown,
  context,
  env = process.env,
  now = new Date(),
  random = randomBytes,
}) {
  validateHost(host);
  requireCapability('commit_surface', 'direction-approve');
  const autopilot = autopilotMode({ env, host });
  if (autopilot.active) {
    throw new Error('direction-approve: refused under an autopilot run; only the owner approves a direction (ADR-0074 Decision 3, item 2). Nothing was written.');
  }
  if (typeof shown !== 'string' || shown.trim() === '') throw new Error('direction-approve: what the owner was shown is empty; nothing was written');
  if (!context?.decide) {
    throw new Error(`direction-approve: the context holds no decide note (### ${DECIDE_NOTE_LABEL}); record it, read the context again, then ask. Nothing was written.`);
  }
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    checkDirectionTarget('direction-approve', frontmatter, context);
    if (frontmatter.awaiting_owner_gate) {
      throw new Error(`direction-approve: the owner gate ${frontmatter.awaiting_owner_gate} is pending; resolve it first (its own block), then record the approval. Nothing was written.`);
    }
    const decide = decideBinding({ workflowId: frontmatter.workflow_id, body, ensembleResults: frontmatter.ensemble_results });
    if (!sameDecide(decide, context.decide)) {
      throw new Error('direction-approve: the decide result is not the one the context showed (a decide note or run was recorded since); read the context again and ask the owner about that result. Nothing was written.');
    }
    const existing = decodeDocument(DIRECTION_APPROVAL_KEY, frontmatter[DIRECTION_APPROVAL_KEY]);
    if (existing.state === 'unreadable') {
      throw new Error(`direction-approve: the recorded approval cannot be read by this version (${existing.diagnostic}); it is not replaced. Nothing was written.`);
    }
    const shownDigest = sha256Hex(shown);
    if (existing.state === 'ok' && existing.doc.direction === direction && existing.doc.shown_digest === shownDigest && sameDecide(existing.doc.decide, decide)) {
      return { workflowPath, written: false, approval: existing.doc };
    }
    // An answer given against no approval, or another one, never replaces an
    // approval recorded since it was asked.
    const seen = context.approval.id ?? null;
    const now_ = existing.state === 'ok' ? existing.doc.id : null;
    if (seen !== now_) {
      throw new Error(`direction-approve: an approval was recorded since the context was read (${now_ ?? 'none'}, the context saw ${seen ?? 'none'}); read the context again. Nothing was written.`);
    }
    const approval = {
      v: CONTINUATION_VERSION,
      id: newApprovalId(now, random(4)),
      approved_at: isoUtc(now),
      decide,
      shown_digest: shownDigest,
      direction,
    };
    frontmatter[DIRECTION_APPROVAL_KEY] = encodeDocument(DIRECTION_APPROVAL_KEY, approval);
    frontmatter.updated_at = isoUtc(now);
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    return { workflowPath, written: true, approval };
  }, { env, host, writer: LANE_WRITERS.plain });
}

// The phases of a start lifecycle's plan (Phase 3), where the plan note is
// recorded after the plan-verify settle.
const START_PLAN_PHASES = new Set(['phase-3-plan', 'phase-3-verify']);
export const MARK_JUDGMENTS = Object.freeze([...WITHIN_CONFIDENCES, 'NONE']);

/**
 * The compose verb's judgment of the plan the context showed, against the
 * approval it showed: `compose_within_direction` at HIGH or MEDIUM, or, for
 * NONE (the owner decides), the removal of a mark recorded for that same
 * plan and approval, so an earlier judgment does not outlive a later one.
 * With no approval recorded it writes nothing (a compose with none keeps its
 * plan approval). HIGH only when no owner judgment is pending and, outside a
 * start lifecycle, the recorded next step is HIGH.
 */
export async function directionMark({
  workflowPath,
  host,
  confidence,
  context,
  env = process.env,
  now = new Date(),
}) {
  validateHost(host);
  requireCapability('commit_surface', 'direction-mark');
  if (!MARK_JUDGMENTS.includes(confidence)) {
    throw new Error(`direction-mark: --confidence must be ${MARK_JUDGMENTS.join(', ')}; nothing was written`);
  }
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    checkDirectionTarget('direction-mark', frontmatter, context);
    const approval = decodeDocument(DIRECTION_APPROVAL_KEY, frontmatter[DIRECTION_APPROVAL_KEY]);
    if (approval.state === 'absent' && context.approval.id == null) return { workflowPath, written: false, reason: 'no-approval' };
    if (approval.state === 'unreadable') {
      throw new Error(`direction-mark: the recorded approval cannot be read by this version (${approval.diagnostic}); no mark was written`);
    }
    if ((approval.doc?.id ?? null) !== (context.approval.id ?? null)) {
      throw new Error(`direction-mark: the recorded approval is ${approval.doc?.id ?? 'none'}, not ${context.approval.id ?? 'none'}, the one this plan was judged against; read the context and judge the plan again. Nothing was written.`);
    }
    const existing = decodeDocument(WITHIN_DIRECTION_KEY, frontmatter[WITHIN_DIRECTION_KEY]);
    if (existing.state === 'unreadable') {
      throw new Error(`direction-mark: the recorded mark cannot be read by this version (${existing.diagnostic}); it is not replaced. Nothing was written.`);
    }
    const review = planVerifyState(frontmatter);
    if (!review.readable || context.plan_verify?.readable === false) {
      const which = review.readable ? 'the context was read against' : 'the workflow holds';
      throw new Error(`direction-mark: the review attempts ${which} cannot be read by this version (${review.why ?? context.plan_verify?.why}); the plan-verify the plan was judged after is unknown, so no mark was written`);
    }
    // A plan is judged after its plan-verify settled: an open attempt's
    // outcome, and what it finds, are still to come.
    if (review.open) {
      throw new Error(`direction-mark: the plan-verify attempt ${review.attempt} is still open; settle it and take in its findings, then read the context and judge the plan (when its settle reports already-settled and leaves it open, run the review again for a new attempt). Nothing was written.`);
    }
    const plan = planBinding(body);
    const attempt = review.attempt;
    if (plan === null || plan.plan_digest !== context.plan?.plan_digest || review.digest !== (context.plan_verify?.digest ?? null)) {
      throw new Error('direction-mark: the plan or its plan-verify review is not the one the context showed (one was recorded or settled since); read the context and judge the plan again. Nothing was written.');
    }
    const sameMark = existing.state === 'ok' && existing.doc.confidence === confidence && existing.doc.approval_id === approval.doc.id
      && existing.doc.plan_digest === plan.plan_digest && (existing.doc.plan_verify_attempt ?? null) === attempt;
    // A judgment made against no mark, or another one, never replaces or
    // withdraws a mark recorded since the context was read. The same
    // judgment again (a retry of a write that landed) is exempt, once every
    // check a new write makes has passed.
    const markMoved = recordDigest(frontmatter[WITHIN_DIRECTION_KEY]) !== (context.mark?.record ?? null);
    if (confidence === 'NONE') {
      if (existing.state === 'absent') return { workflowPath, written: false, reason: 'none' };
      if (markMoved) {
        throw new Error('direction-mark: a mark was recorded or withdrawn since the context was read; read the context and judge the plan again. Nothing was written.');
      }
      if (existing.doc.approval_id === approval.doc.id && existing.doc.plan_digest === plan.plan_digest) {
        delete frontmatter[WITHIN_DIRECTION_KEY];
        frontmatter.updated_at = isoUtc(now);
        await writeWorkflow(workflowPath, frontmatter, body, ownership);
        return { workflowPath, written: true, mark: null, reason: 'withdrawn' };
      }
      return { workflowPath, written: false, reason: 'none' };
    }
    const start = frontmatter.workflow_type === 'start';
    if (start ? !START_PLAN_PHASES.has(frontmatter.current_phase) : !(frontmatter.verb === 'compose' && frontmatter.profile === 'plan')) {
      throw new Error('direction-mark: a mark is the plan compose verb\'s (compose with profile plan, or a start lifecycle\'s Phase 3); this workflow is not at one. Nothing was written.');
    }
    const binding = directionBinding(frontmatter, body);
    if (binding.approval.state !== 'current') {
      throw new Error(`direction-mark: the approval is not current (${binding.approval.why}); the owner approves the direction again before a plan is judged against it. Nothing was written.`);
    }
    if (confidence === 'HIGH') {
      if (frontmatter.awaiting_owner_gate || frontmatter.next_step_kind === 'owner-decision') {
        throw new Error('direction-mark: HIGH is withheld while an owner judgment is pending (an owner gate, or the next step owner-decision); record MEDIUM, or no mark. Nothing was written.');
      }
      if (!start && frontmatter.next_step_confidence !== 'HIGH') {
        throw new Error(`direction-mark: HIGH needs the recorded next step at HIGH (it is ${JSON.stringify(frontmatter.next_step_confidence ?? null)}); record MEDIUM. Nothing was written.`);
      }
    }
    if (sameMark) return { workflowPath, written: false, mark: existing.doc, reason: 'same' };
    if (markMoved) {
      throw new Error('direction-mark: a mark was recorded or withdrawn since the context was read; read the context and judge the plan again. Nothing was written.');
    }
    const mark = {
      v: CONTINUATION_VERSION,
      recorded_at: isoUtc(now),
      confidence,
      approval_id: approval.doc.id,
      plan_digest: plan.plan_digest,
      plan_verify_attempt: attempt,
    };
    frontmatter[WITHIN_DIRECTION_KEY] = encodeDocument(WITHIN_DIRECTION_KEY, mark);
    frontmatter.updated_at = isoUtc(now);
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    return { workflowPath, written: true, mark };
  }, { env, host, writer: LANE_WRITERS.plain });
}

// ADR-0074 Decision 5, item 2 and Decision 6, item 5 — the companions a write
// that publishes a next step records beside it: `next_step_detail` (the typed
// arguments of the proposed invocation, a done step's rationale, the
// publication digest that tells it fresh) and `next_step_session` (the advice
// that holds for any session). The writes that record them (C1):
// - finish-verb, in each of its forms (the interactive terminal write, an
//   owner gate or an autopilot step, a verify request);
// - append and awaiting-owner-clear when they write a next step.
// verify-pass, the autopilot driver's, records none: continuation stops under
// an autopilot run.
// A detail is recorded whenever the next step's arguments are complete: a
// next step that is not a verb or done takes none, so its `{}` is its whole
// record; a verb or done takes them from the agent's file
// (`next-step.json`, readNextStepDetailInput) and records none without it
// (C2 then stops for the missing argument rather than claim a verb needs
// none). The input is checked before the operation's first write
// (`next-step-detail-check`, then the same bytes, `--next-step-detail-sha256`),
// and the record is built in the write's final serialization (workflowText),
// over the record as it reads back from the text written, every other change
// of the write made first.
//
// The session is the one advice function's (lib/session-advice.mjs), from the
// workflow's own facts, never from this session's conversation, tasks or
// context reading; `either` is persisted, anything else is none (`session:
// null` in the detail, no `next_step_session`):
// - an owner judgment pending (an owner gate, or the next step
//   owner-decision) needs this conversation: `same`, never persisted;
// - a peer run pending (`pending_ensemble`): the record carries no session
//   and cannot tell a task this session launched, so it withholds the value;
// - the workflow ready to archive: the advice would be `new` (a clean seam),
//   and the workflow is archived at the turn's end, so no route resumes it;
// - the workflow's branch not the one checked out in the checkout this
//   command runs in (the resume route resumes the active workflow of the
//   current branch), or its HEAD and subject unread, each git call bounded,
//   since it runs under the workflow's lock. The checkout itself is resolved
//   before the lock (sessionCheckout), whose git calls are not bounded so
//   tightly, as the terminal sidecar resolves its slot's.
// A probe that fails drops the session only; the detail stays. The route a
// new session follows is the persona's resume route, which re-enters the
// workflow and presents its recorded next action with its arguments
// (ADR-0031 Decision item 2).
// Each git call of the probe above: it runs under the workflow's lock, where
// a concurrent writer waits a few seconds at most; a local call takes
// milliseconds.
const NEXT_STEP_SESSION_GIT_TIMEOUT_MS = 1000;

/** The most bytes `next-step.json` may hold (read with the cap, before parsing). */
export const NEXT_STEP_INPUT_MAX_BYTES = 16384;
const NEXT_STEP_INPUT_MEMBERS = ['args', 'rationale'];

/**
 * The agent's `next-step.json` from its bytes: exactly `{"args": {...},
 * "rationale": string | null}`, strict UTF-8 with no byte-order mark or NUL,
 * at most NEXT_STEP_INPUT_MAX_BYTES. Throws with what is wrong; the arguments
 * are held to the next step they describe by nextStepDetailInputProblem.
 */
export function parseNextStepDetailInput(bytes, label = 'next-step.json') {
  if (!Buffer.isBuffer(bytes)) throw new Error(`${label} must be read as bytes`);
  if (bytes.length > NEXT_STEP_INPUT_MAX_BYTES) throw new Error(`${label} is larger than ${NEXT_STEP_INPUT_MAX_BYTES} bytes`);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${label} is not UTF-8 text`);
  }
  if (text.startsWith('﻿')) throw new Error(`${label} starts with a byte-order mark`);
  if (text.includes('\0')) throw new Error(`${label} holds a NUL byte`);
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new Error(`${label} is not JSON (${err.message})`);
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`${label} is not a JSON object`);
  for (const k of Object.keys(doc)) {
    if (!NEXT_STEP_INPUT_MEMBERS.includes(k)) throw new Error(`${label}: unknown member ${JSON.stringify(k)} (it holds args and rationale only)`);
  }
  for (const k of NEXT_STEP_INPUT_MEMBERS) {
    if (!Object.hasOwn(doc, k)) throw new Error(`${label}: missing member ${JSON.stringify(k)}`);
  }
  if (doc.args === null || typeof doc.args !== 'object' || Array.isArray(doc.args)) throw new Error(`${label}: args is not a JSON object`);
  if (doc.rationale !== null && typeof doc.rationale !== 'string') throw new Error(`${label}: rationale is not text or null`);
  return { args: doc.args, rationale: doc.rationale };
}

/**
 * Read `next-step.json` with the byte cap (one byte past it is read, so a
 * larger file is told without reading it whole). Returns the parsed input and
 * the sha256 of the bytes read.
 */
export function readNextStepDetailInput(path, label = '--next-step-detail-file') {
  if (typeof path !== 'string' || path === '' || path === '-') throw new Error(`${label} names a file (standard input is refused)`);
  let fd;
  try {
    fd = openSync(path, 'r');
  } catch (err) {
    throw new Error(`${label} ${path} cannot be read (${err.code ?? err.message})`);
  }
  let bytes;
  try {
    const buf = Buffer.alloc(NEXT_STEP_INPUT_MAX_BYTES + 1);
    let n = 0;
    for (;;) {
      const got = readSync(fd, buf, n, buf.length - n, null);
      if (got === 0) break;
      n += got;
      if (n === buf.length) break;
    }
    bytes = buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
  const input = parseNextStepDetailInput(bytes, `${label} ${path}`);
  return { input, sha256: createHash('sha256').update(bytes).digest('hex') };
}

// The next step a write records, as the detail's `for` spells it.
function nextStepFor(nextStep) {
  return {
    kind: nextStep?.kind,
    verb: nextStep?.kind === 'verb' ? (nextStep.verb ?? null) : null,
    confidence: nextStep?.confidence,
  };
}

/**
 * Why the input cannot be the detail of the next step `nextStep` (`{ kind,
 * verb?, confidence }`), or null: the rules a reader holds the detail to
 * (lib/continuation-records.mjs: the arguments by verb, from the persona's
 * declared profiles; the rationale for done only), checked on the document
 * the write would record.
 */
export function nextStepDetailInputProblem(input, nextStep) {
  const doc = {
    v: CONTINUATION_VERSION,
    published_digest: '0'.repeat(64),
    for: nextStepFor(nextStep),
    session: null,
    recorded_at: '2000-01-01T00:00:00Z',
    args: input?.args,
    rationale: input?.rationale,
  };
  let problem;
  try {
    problem = documentProblem(NEXT_STEP_DETAIL_KEY, doc, { verbProfiles: personaVerbProfiles() });
  } catch (err) {
    problem = err.message;
  }
  return problem === null ? null : `the next step's arguments do not fit ${nextStep?.kind}${nextStep?.kind === 'verb' ? ` ${nextStep.verb}` : ''}: ${problem}`;
}

/**
 * The input a write takes from the CLI: the file, held to the sha256 of the
 * bytes the check before the operation's first write read
 * (`next-step-detail-check`), so a file changed since is refused before the
 * lock. Undefined when no file is named.
 */
export function cliNextStepDetail(flags) {
  const file = flags['next-step-detail-file'];
  const sha = flags['next-step-detail-sha256'];
  if (file === undefined && sha === undefined) return undefined;
  if (file === undefined || sha === undefined) {
    throw new Error('--next-step-detail-file and --next-step-detail-sha256 go together: run next-step-detail-check first, and pass the digest it printed');
  }
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error('--next-step-detail-sha256 is not a sha256 digest');
  const { input, sha256 } = readNextStepDetailInput(file);
  if (sha256 !== sha) {
    throw new Error(`--next-step-detail-file ${file} changed since next-step-detail-check read it; nothing was written. Check it again`);
  }
  return input;
}

// What a write that records the next step `write` (resolveNextStepWrite's
// keys) records as its detail: `{ args, rationale }`, or null for none.
// Throws, before the lock, when the input does not fit the next step.
function nextStepDetailPlan(write, input) {
  if (write === null || !('next_step_kind' in write)) {
    if (input !== undefined) throw new Error('a next step detail goes with a next step the write records (--next-step-kind)');
    return null;
  }
  const next = { kind: write.next_step_kind, verb: write.next_step_verb, confidence: write.next_step_confidence };
  const takesInput = next.kind === 'verb' || next.kind === 'done';
  if (input === undefined) return takesInput ? null : { args: {}, rationale: null };
  const problem = nextStepDetailInputProblem(input, next);
  if (problem !== null) throw new Error(`${problem}; nothing was written`);
  return { args: input.args, rationale: input.rationale };
}

// The checkout the session probe runs in, resolved before the workflow's
// lock: the one the command runs in, as commandCheckout tells it from the
// state root that holds the workflow, the checkout whose slot the sidecar
// writes; null when it cannot be told.
function sessionCheckout(workflowPath) {
  try {
    const absolute = isAbsolute(workflowPath) ? workflowPath : resolvePath(workflowPath);
    const storage = inferStorageFromWorkflowPath(absolute);
    if (!storage) return null;
    const at = commandCheckout(storage.stateRoot);
    return typeof at === 'string' && at !== '' ? at : null;
  } catch {
    return null;
  }
}

// The session the detail records, under the lock, on the record as the write
// leaves it: `either`, or null (the rules above). Never throws.
async function nextStepSessionAdvice(frontmatter, { host, checkout: repoRoot }) {
  try {
    if (Array.isArray(frontmatter.pending_ensemble) && frontmatter.pending_ensemble.length > 0) return null;
    if (typeof repoRoot !== 'string' || repoRoot === '') return null;
    // Lazy, as setTerminal's sidecar import: session-handoff.mjs imports this
    // module.
    const { workflowArchiveGate } = await import('./session-handoff.mjs');
    const gate = workflowArchiveGate(repoRoot, frontmatter, { timeoutMs: NEXT_STEP_SESSION_GIT_TIMEOUT_MS });
    if (!gate.probed) return null;
    const needsConversation = frontmatter.awaiting_owner_gate ? `the owner gate ${frontmatter.awaiting_owner_gate}`
      : frontmatter.next_step_kind === 'owner-decision' ? 'the owner decision the next step names' : null;
    const advice = sessionAdvice({
      host,
      checkout: repoRoot,
      command: `${commandPrefix()}resume`,
      resumes: frontmatter.workflow_id,
      needsConversation,
      cleanSeam: gate.archiveGate === 'ready_to_archive' ? 'ready-to-archive' : null,
    });
    return advice.persistable && advice.session === 'either' ? 'either' : null;
  } catch {
    return null;
  }
}

// The flags a write passes workflowText to record the detail `plan`
// (nextStepDetailPlan), with the session probed now; null when none.
async function nextStepDetailFlags(frontmatter, plan, { host, checkout, now }) {
  if (plan === null) return null;
  const session = await nextStepSessionAdvice(frontmatter, { host, checkout });
  return { ...plan, session, now };
}

// workflowText's last change before the text is assembled: the companions of
// the next step the record holds, over the record as it reads back from the
// text this write gives (publicationDigest), so a reader of the written file
// computes the same digest. An encoding failure fails the write.
function recordNextStepDetail(frontmatter, body, { args, rationale, session, now }) {
  delete frontmatter[NEXT_STEP_SESSION_KEY];
  delete frontmatter[NEXT_STEP_DETAIL_KEY];
  const read = parseWorkflowFile(assembleWorkflowFile(frontmatter, body));
  const next = currentNextStep(read.frontmatter);
  if (next === null) throw new Error('a next step detail is recorded with the next step it describes; nothing was written');
  frontmatter[NEXT_STEP_DETAIL_KEY] = encodeDocument(NEXT_STEP_DETAIL_KEY, {
    v: CONTINUATION_VERSION,
    published_digest: publicationDigest(read.frontmatter, read.body),
    for: next,
    session,
    recorded_at: isoUtc(now),
    args,
    rationale,
  }, { verbProfiles: personaVerbProfiles() });
  if (session !== null) frontmatter[NEXT_STEP_SESSION_KEY] = session;
}

// A write that records a detail keeps the frontmatter within what an entry
// brief reads, less a claim's room (a claim document at its largest), so the
// claim the next step takes still lands (B2, C2-F6).
function assertDetailFrontmatterBound(text) {
  const end = text.indexOf('\n---\n', 4);
  const fmBytes = end < 0 ? Infinity : Buffer.byteLength(text.slice(0, end + 5), 'utf8');
  const bound = FRONTMATTER_READ_MAX_BYTES - DOCUMENT_MAX_BYTES;
  if (fmBytes > bound) {
    throw new Error(`the next step's detail would carry the frontmatter past ${bound} bytes (an entry brief reads ${FRONTMATTER_READ_MAX_BYTES}, less a claim's room); nothing was written`);
  }
}

// -----------------------------------------------------------------------------
// ADR-0074 Decision 5, item 2 (C1) — the first write's compare-and-swap. A
// continued step's first write is given the revision and the publication
// digest the check before it read (C2's continue-check; the claim's take
// returns the revision its own write gave, and leaves the digest, which no
// continuation record moves, as the check read it), and compares both with
// the record under the workflow's lock, before anything changes: either moved
// is a refusal, `basis-moved`, with nothing written (the workflow's bytes as
// they were; an operation the write prepared is withdrawn by its failure
// handler). Both or neither: one alone is refused before the lock. The
// writers that take it: append (a continued verb's Phase 0),
// awaiting-owner-clear, archive, Phase 7's execute (inside beginCommit, the
// commit's first write) and close. A caller tells this release's writer from
// an older one, which ignores flags it does not know, by `basis_checked` in
// the result; on a refusal (exit 11) it releases its claim stopped and runs
// the check again (W1, W2).
export const BASIS_MOVED_EXIT = 11;

export class BasisMovedError extends Error {
  constructor({ revisionRead, revisionNow, digestMoved, workflowPath, reason = null }) {
    const what = reason === 'projection-moved' ? 'the commit the plan projected is not the one the tree gives now (its staging set or the content of a path in it changed)'
      : reason === 'projection-unavailable' ? 'the tree gives no projection to compare with the one the plan printed (a git failure, or a path flagged assume-unchanged or skip-worktree)'
      : reason !== null ? `the workflow is gone from ${workflowPath} (${reason})`
      : `the workflow changed since the check read it (${revisionNow !== revisionRead ? `revision ${revisionNow}, not ${revisionRead}` : 'its publication digest moved'})`;
    super(`${what}; nothing was written. Release the claim stopped, and run the check again (ADR-0074 Decision 5, item 2)`);
    this.name = 'BasisMovedError';
    this.detail = { refused: 'basis-moved', revision_read: revisionRead, revision_now: revisionNow, digest_moved: digestMoved, workflow_path: workflowPath ?? null, ...(reason !== null ? { reason } : {}) };
  }
}

/**
 * The basis a first write compares, from its two halves: null when neither is
 * given; throws when one is missing or malformed. `revision` is a whole number
 * (a record that never had one reads 0), `digest` a sha256.
 */
export function firstWriteBasis(revision, digest) {
  if (revision === undefined && digest === undefined) return null;
  if (revision === undefined || digest === undefined) {
    throw new Error('the expected revision and publication digest go together (--expect-revision and --expect-digest); nothing was written');
  }
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error(`the expected revision is a whole number of zero or more (got ${JSON.stringify(revision)}); nothing was written`);
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw new Error('the expected publication digest is not a sha256 digest; nothing was written');
  return { revision, digest };
}

// The JS API's `basis` (`{ revision, digest }`, or undefined), held to
// firstWriteBasis.
function basisOf(basis) {
  if (basis === undefined || basis === null) return null;
  return firstWriteBasis(basis.revision, basis.digest);
}

/** Under the lock, before anything changes: throws BasisMovedError when the record moved. */
export function assertFirstWriteBasis(frontmatter, body, expected, workflowPath) {
  if (expected === null || expected === undefined) return;
  const revisionNow = projectRevision(frontmatter);
  let digestNow = null;
  try { digestNow = publicationDigest(frontmatter, body); } catch { digestNow = null; }
  const digestMoved = digestNow !== expected.digest;
  if (revisionNow !== expected.revision || digestMoved) {
    throw new BasisMovedError({ revisionRead: expected.revision, revisionNow, digestMoved, workflowPath });
  }
}

// The CLI's --expect-revision and --expect-digest, or undefined for neither.
export function cliFirstWriteBasis(flags) {
  const rev = flags['expect-revision'];
  const digest = flags['expect-digest'];
  if (rev === undefined && digest === undefined) return undefined;
  if (rev !== undefined && !/^(0|[1-9]\d{0,15})$/.test(rev)) throw new Error(`--expect-revision is a whole number of zero or more (got '${rev}'); nothing was written`);
  return firstWriteBasis(rev === undefined ? undefined : Number(rev), digest);
}

/**
 * ADR-0074 Decision 5, item 2 (C1, owner decision O1) — the commit's own
 * basis: the staging set and the tree a commit of it would leave
 * (lib/change-identity.mjs projectedTree, which stages as Phase 7 stages),
 * as one digest. Phase 7's plan prints it (`projected`), and its execute,
 * given it (`--expect-projection`), compares it inside beginCommit's lock,
 * the commit's first write: an edit to a path already in the plan, or a
 * staging set that changed, is refused before anything is written. `{
 * projected, reason }`: projected null, with why, where no tree can be
 * projected (another repository selected, a path flagged assume-unchanged or
 * skip-worktree, a git failure).
 */
export function commitProjection(repoRoot, paths) {
  const set = [...new Set(paths)].sort();
  const { tree, reason } = projectedTree(repoRoot, set);
  if (tree === null) return { projected: null, reason };
  return { projected: sha256Hex(canonicalJson({ v: 1, staging_set: set, tree })), reason: null };
}

/**
 * ADR-0074 Decision 5, item 3 (C1) — the reason a no-change close carries to
 * `done --no-commit`: the rationale of a fresh detail of the current `done`
 * next step, read under the close's lock before its write, or null. A detail
 * a later write left stale is no reason: the close is then the owner's to
 * explain.
 */
export function freshCloseReason(frontmatter, body) {
  let digest = null;
  try { digest = publicationDigest(frontmatter, body); } catch { return null; }
  const { detail } = projectNextStep(frontmatter, { digest, verbProfiles: personaVerbProfiles() });
  return detail.state === 'fresh' && detail.doc.for.kind === 'done' ? detail.doc.rationale : null;
}

/**
 * ADR-0017 §sub-decision 5 — atomic terminal-phase write.
 *
 * Sets `current_phase`, optionally `next_action`, optionally
 * `terminal_marker`, and appends a `host_history` entry — all under one
 * file-lock window. This avoids the Stop-vs-finalization race where Stop
 * could fire between a `current_phase = "commit-complete"` write and a
 * separate `terminal_marker = true` write.
 */
export async function setTerminal({
  workflowPath,
  host,
  terminalPhase,
  terminalMarker = true,
  nextAction,
  // ADR-0063 D6 — `{ kind, verb?, confidence }` replaces all three
  // next_step_* keys with the terminal write; omitted leaves them as they are.
  nextStep,
  // finish-verb's, as appendPhase's (ADR-0068 Decision 5).
  dropVerifyRequest = false,
  // finish-verb's, as appendPhase's (C176).
  countCritique = false,
  // finish-verb's, as appendPhase's (ADR-0072 groundwork).
  critiqueOutcome,
  event = 'updated',
  // As appendPhase's: the attempt mark (withFileLock, ADR-0068 Decision 5).
  env = process.env,
  now = new Date(),
  // ADR-0031 amendment (decision 1) / ADR-0043 — fire the session-handoff
  // sidecar from this must-run completion mutation. Opt-in by the production
  // completion entry point (the CLI `set-terminal` case), so direct helper
  // calls (tests, internal state setup) never emit. Default off keeps the
  // low-level helper side-effect-free for non-completion callers.
  emitHandoff = false,
  // ADR-0067 Decision 1(a) — the checkout the command runs in, where the
  // sidecar writes the handoff slot and runs git; derived from the working
  // directory when omitted (commandCheckout).
  checkout,
  // ADR-0068 Decision 2, item 6 — finish-verb's: decide, holding the
  // workflow's lock, whether a hold keeps the workflow open (holdKeepsOpen);
  // when it does, the write records the next step and leaves the workflow
  // open, and no terminal handoff is emitted.
  holdAware = false,
  // ADR-0073 Decision 5, item 2 (implementation note of 2026-12-13) —
  // finish-verb's too: decide, holding the lock, whether a standalone refine
  // that completes with known limits keeps its workflow open for the commit
  // (limitsKeepOpenOf), as a hold does.
  limitsAware = false,
  // ADR-0068 Decision 2 (N4) — the command's operation directory: this
  // write, the command's last, closes the operation it names.
  operationDir,
  // N4 — or a point of the commit's operation (`{ point, kind }`,
  // prepareChildOperation): Phase 7's close opens it here, its first write.
  childOperation,
  // ADR-0074 Decision 5, item 2 and Decision 6, item 5 (C1) — finish-verb's
  // interactive verb form: the write records, beside the next step it
  // writes, its detail and the session advice that holds for any session
  // (nextStepDetailPlan), the arguments of a verb or done from
  // `nextStepDetail` (`{ args, rationale }`, next-step.json).
  recordDetail = false,
  nextStepDetail,
  // ADR-0074 Decision 5, item 2 (C1) — `{ revision, digest }` the check
  // before this first write read (firstWriteBasis): compared under the lock,
  // before anything changes; moved is a refusal (BasisMovedError).
  basis,
  // ADR-0074 Decision 5, item 3 (C1) — Phase 7's close: the close reason read
  // under this write's lock, before it changes the record (freshCloseReason),
  // returned as `closeReason`.
  readCloseReason = false,
}) {
  validateHost(host);
  validateHookEvent(event);
  if (operationDir !== undefined && childOperation !== undefined) {
    throw new Error('setTerminal takes an operation directory or a child operation, not both');
  }
  if (nextStepDetail !== undefined && !recordDetail) throw new Error('setTerminal takes a next step detail only where it records one');
  if (!terminalPhases().has(terminalPhase)) {
    const allowed = [...terminalPhases()].join(', ');
    throw new Error(
      `setTerminal: terminalPhase ${JSON.stringify(terminalPhase)} not in whitelist (${allowed})`,
    );
  }
  // ADR-0073, K-1 — the manual handoff after an incomplete refine run is
  // written only where the owner leaves its hold, which proves the run.
  if (terminalPhase === HANDOFF_COMPLETE_PHASE) {
    throw new Error('setTerminal: handoff-complete is written only by refine-hold --to close, after an incomplete refine run (ADR-0073, K-1)');
  }
  // Boolean-strict at the JS API boundary too — Codex review M5 flagged
  // that `Boolean("false")` silently flipped the auto-archive gate.
  if (typeof terminalMarker !== 'boolean') {
    throw new Error(
      `setTerminal: terminalMarker must be a boolean (got ${typeof terminalMarker} ${JSON.stringify(terminalMarker)})`,
    );
  }
  const nextStepWrite = resolveNextStepWrite(nextStep, false);
  const detailPlan = recordDetail ? nextStepDetailPlan(nextStepWrite, nextStepDetail) : null;
  const expected = basisOf(basis);
  const operation = childOperation !== undefined
    ? await prepareChildOperation({ ...childOperation, workflowPath, host, env, now })
    : await prepareOperation({ point: 'close', operationDir, workflowPath, host, env, now });
  // ADR-0074 Decision 6, item 5 — the checkout the advice probes, resolved
  // here, before the lock: its git calls may take longer than a writer
  // waiting for the lock allows.
  const adviceCheckout = detailPlan !== null ? (checkout ?? sessionCheckout(workflowPath)) : null;
  const result = await withOperation(operation, () => withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    assertFirstWriteBasis(frontmatter, body, expected, workflowPath);
    const closeReasonRead = readCloseReason ? freshCloseReason(frontmatter, body) : undefined;
    const nowIso = isoUtc(now);
    operation.inLock(frontmatter);
    // ADR-0073 Decision 3, exit (c) — a follow-up hold not yet taken is the
    // owner's to leave (refine-hold); no other terminal write ends the
    // workflow past it.
    const capRead = decodeRefineCap(frontmatter[REFINE_CAP_KEY]);
    if (terminalMarker && capRead.state === 'unreadable') {
      throw new Error(`setTerminal: the refine-cap record cannot be read (${capRead.diagnostic}), so no hold or gate of it can be ruled out; nothing was written`);
    }
    if (terminalMarker && capRead.state === 'ok' && outstandingHold(capRead.doc) !== null) {
      throw new Error(`setTerminal: refine run ${capRead.doc.run} left a follow-up hold not yet taken (refine-hold --to ${holdDestinations(frontmatter)}); nothing was written`);
    }
    if (terminalMarker && capRead.state === 'ok' && capRead.doc.gate !== null) {
      throw new Error(`setTerminal: the ${capRead.doc.gate.kind} gate ${capRead.doc.gate.id} of refine run ${capRead.doc.run} is pending (refine-cap --action ${capRead.doc.gate.kind === 'refine-cap' ? 'clear' : 'recurring'}); nothing was written`);
    }
    if (terminalMarker && limitsAware) {
      const open = refineRunKeepsOpen(frontmatter);
      if (open !== null) throw new Error(`finish-verb: ${open}; nothing was written`);
    }
    const limitsHeld = limitsAware ? limitsKeepOpenOf(frontmatter, nextStep) : null;
    const held = holdAware ? holdKeepsOpenOf(workflowPath, frontmatter) : null;
    const keptOpen = held ?? limitsHeld;
    if (keptOpen === null) {
      frontmatter.current_phase = terminalPhase;
      frontmatter.terminal_marker = terminalMarker;
    } else if (frontmatter.terminal_marker === true) {
      frontmatter.terminal_marker = false;
    }
    if (nextAction !== undefined) frontmatter.next_action = nextAction;
    applyNextStepWrite(frontmatter, nextStepWrite, { dropVerify: dropVerifyRequest });
    if (countCritique) {
      countCritiqueRound(frontmatter, body, { env, host, nextStep });
      await recordCritiqueOutcome(workflowPath, frontmatter, body, { env, host, input: critiqueOutcome, now });
      // ADR-0072 Decision 2 — the cap decided on the findings just recorded.
      await assertCapFindings(workflowPath, frontmatter, body, { env, host, nextStep, input: critiqueOutcome });
    }
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event },
    ];
    // The session probed on the record as this write leaves it; the detail
    // itself is built in the final serialization (workflowText).
    const detail = await nextStepDetailFlags(frontmatter, detailPlan, { host, checkout: adviceCheckout, now });
    await writeWorkflow(workflowPath, frontmatter, body, ownership, { nextStep: nextStepWrite !== null, detail });
    return { frontmatter, workflowPath, held: keptOpen, basisChecked: expected !== null, closeReason: closeReasonRead };
  }, { env, host, writer: writerOf(operation) }));
  // ADR-0031 amendment (decisions 1, 2, 3, 6) / ADR-0043 §2 — fire the
  // activation sidecar AFTER the terminal mutation succeeded AND the file lock
  // was released (the `withFileLock` above has resolved). Fail-closed +
  // non-fatal: any error is swallowed here so a completion can never fail
  // because of the handoff, and the sidecar itself writes only stderr + a
  // projection file, never stdout. Gated on `terminalMarker === true`
  // (orchestrator parity, Codex Plan-verify): un-marking a workflow
  // (`--terminal-marker false`) is not a terminal transition and must not
  // emit a terminal handoff.
  if (emitHandoff && terminalMarker === true && result.held === null) await emitPrimaryHandoff({ workflowPath, host, checkout });
  return result;
}

// ADR-0031 amendment (decisions 1, 2, 3, 6) / ADR-0043 §2 — the primary
// terminal handoff, fired once a terminal write landed and its lock was
// released (set-terminal's, and refine-hold's manual handoff). Non-fatal.
async function emitPrimaryHandoff({ workflowPath, host, checkout = undefined }) {
  try {
    // Resolve a relative --workflow-path before home inference — the
    // canonical-needle match requires an absolute spelling, and a relative
    // path would otherwise mutate successfully but silently skip the
    // sidecar (Codex Plan-verify edge case).
    const absWorkflowPath = isAbsolute(workflowPath) ? workflowPath : resolvePath(workflowPath);
    const inferred = inferStorageFromWorkflowPath(absWorkflowPath);
    if (inferred) {
      // ADR-0067 Decision 1(a), 4 item 2 — the slot belongs to the checkout
      // the command runs in, not to the root that holds the record: two
      // lanes sharing one state root would overwrite each other's. Git
      // facts come from that checkout too (Decision 1(b)).
      const { stateRoot, home } = inferred;
      const repoRoot = checkout ?? commandCheckout(stateRoot);
      // A checkout that cannot be told writes no slot: the storage root's
      // would be another checkout's (ADR-0067 Decision 1(a)).
      if (repoRoot === null) {
        process.stderr.write(
          `${personaName()}: handoff slot not written: the checkout this command runs in cannot be told ` +
            '(git failed); the terminal write has landed (ADR-0067 Decision 1(a)).\n',
        );
        return;
      }
      const projectionFile = join(statePaths(repoRoot, home).root, 'last-session-handoff.json');
      // Lazy dynamic import inside this async fn — a static
      // `state.mjs -> session-handoff.mjs` import would cycle
      // (session-handoff -> state + stop-archive -> state). Top-level await
      // of a back-importing module can deadlock settlement, so the import
      // stays here, never at module top level (mirrors the stop-archive
      // dynamic-import precedent).
      const { emitTerminalHandoffSidecar } = await import('./session-handoff.mjs');
      // Project the EXACT workflow just terminalized (by path), not whatever
      // is active on the current checkout branch — set-terminal can be
      // invoked cross-branch on an explicit workflowPath (ADR-0043 §2
      // path-targeted baseline).
      await emitTerminalHandoffSidecar({
        repoRoot,
        workflowPath: absWorkflowPath,
        projectionFile,
        // ADR-0039 — thread host so the code-synthesized footer localizes its
        // commands (claude|codex); this call site already carries it.
        host,
        // This is the must-run completion mutation — a NEW terminal
        // transition. `primary` lets a re-terminalized workflow re-render
        // over its own prior 'rendered' tombstone (see claimFooterRender).
        origin: 'primary',
      });
    }
  } catch {
    // non-fatal: the terminal write already landed; the sidecar must never
    // break a completion (ADR-0031 amendment decision 6).
  }
}

// The keys a gate's clear removes: the three ADR-0063 D6 keys and the run id
// a conflict gate records (ADR-0067 Decision 8).
const AWAITING_OWNER_KEYS = ['awaiting_owner_gate', 'awaiting_owner_since', 'awaiting_owner_pointer', 'awaiting_owner_run_id'];

// -----------------------------------------------------------------------------
// ADR-0067 Decision 8 — the consensus task file of a conflict gate
//
// A synthesis verdict of conflict in decide, critique or investigate ends the
// verb on its conflict gate with a bounded consensus round proposed before the
// owner decides. The verb writes the contested items to
// `<home>/consensus/<workflow-id>.<run-id>.md`, in the workflow's own home
// (never a lane's), where `runtime:consensus plan --task-file` reads them. The
// gate records the run id; the file is current only while the gate names that
// run, the workflow's ensemble_results holds the run with verdict conflict,
// and the file exists. Every way the gate leaves retires the file: it is
// renamed `<workflow-id>.<run-id>.resolved.md` and kept as evidence. Nothing
// here runs the consensus round: the owner does.

// A workflow id as a task file's name carries it: a plain name, no `/` and
// no `.` (generated ids hold neither), so the name stays in consensus/ and
// splits one way only.
const CONSENSUS_WORKFLOW_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

// Where a workflow's task file for a run lives, from the home the workflow
// file sits in. Null when the path is under no state home or an id is not a
// plain name.
function consensusTaskPaths(workflowPath, workflowId, runId) {
  if (!isSafeConsensusRunId(runId) || typeof workflowId !== 'string' || !CONSENSUS_WORKFLOW_ID_RE.test(workflowId)) {
    return null;
  }
  const storage = inferStorageFromWorkflowPath(resolvePath(String(workflowPath)));
  if (!storage || storage.stateRoot.length === 0) return null;
  const { consensus, consensusDirRel } = statePaths(storage.stateRoot, storage.home);
  const name = `${workflowId}.${runId}`;
  // Containment, besides the alphabets: the file sits directly in consensus/.
  if (dirname(join(consensus, `${name}.md`)) !== consensus) return null;
  return {
    dir: consensus,
    file: join(consensus, `${name}.md`),
    resolved: join(consensus, `${name}.resolved.md`),
    // ADR-0067 Decision 1(c): a pointer is relative to the state root.
    pointer: `${consensusDirRel}/${name}.md`,
  };
}

// Whether the workflow's lock still holds this writer's token, read again just
// before a task file is moved, as atomicWrite does before its commit: a writer
// whose lock was reclaimed as stale never retires a file the new owner made
// current.
async function holdsLock({ lockPath, token }) {
  return (await readFile(lockPath, 'utf8').catch(() => null)) === token;
}

// A move of a file kept beside the workflow (its review ledger), made only
// while the workflow's lock is still this writer's: a writer whose lock was
// reclaimed as stale never moves away the file the new owner made current.
async function renameHeld(from, to, ownership) {
  if (!(await holdsLock(ownership))) {
    throw new Error(`the lock on the workflow was reclaimed as stale by another writer: ${from} is not moved`);
  }
  await rename(from, to);
}

// Rename a task file to its `.resolved.md` name, once the write that took its
// gate away has landed, holding the workflow's lock (`ownership`, as
// withFileLock gives it). Best effort: an absent file is nothing to retire,
// and a lost lock or a failed rename is a warning, never an error — the gate
// no longer names the run, so the file is no longer current whatever its name.
export async function retireConsensusTask(workflowPath, workflowId, runId, ownership) {
  const paths = consensusTaskPaths(workflowPath, workflowId, runId);
  if (!paths) return { retired: null, warning: null };
  if (!(await holdsLock(ownership))) {
    return {
      retired: null,
      warning: `the consensus task file ${paths.file} was not retired: another writer reclaimed the lock on the workflow`,
    };
  }
  try {
    await rename(paths.file, paths.resolved);
    return { retired: paths.resolved, warning: null };
  } catch (err) {
    if (err.code === 'ENOENT') return { retired: null, warning: null };
    return {
      retired: null,
      warning: `the consensus task file ${paths.file} could not be retired (${err.code ?? err.message}); its gate no longer names run ${runId}, so it is not current`,
    };
  }
}

/**
 * ADR-0067 Decision 8 — write the contested items of a conflict as the
 * workflow's consensus task file for that run, and return its absolute path.
 * Under the workflow's lock, the run must be recorded in `ensemble_results`
 * with the verdict `conflict` (the settle came first): a run that failed,
 * degraded or never launched has no conflict to put to a consensus round.
 * The text is scrubbed and written as given, atomically. `command` is the
 * consensus round the proposal selects, with the file's absolute path.
 */
export async function writeConsensusTask(args) {
  // A file kept beside the workflow, held to its attempt mark as every write
  // under its lock is (withFileLock, ADR-0068 Decision 5): the mark moves on
  // once the task is checked and before it is published (markBeside).
  return withFileLock(args.workflowPath, (ownership) => writeConsensusTaskUnderLock(args, ownership, {
    beforePublish: () => markBeside(args.workflowPath, ownership),
  }), {
    env: args.env ?? process.env, host: args.host ?? 'claude', writer: LANE_WRITERS.plain,
  });
}

// writeConsensusTask's body, for a caller already holding the workflow's lock:
// the file is published with atomicWrite and the lock's token, so a writer
// whose lock was reclaimed never overwrites the new owner's task file.
// `beforePublish` runs once the task is checked, just before it is published.
export async function writeConsensusTaskUnderLock({ workflowPath, runId, text, host = 'claude' }, ownership, { beforePublish } = {}) {
  validateHost(host);
  if (!isSafeConsensusRunId(runId)) {
    throw new Error(`consensus-task: ${JSON.stringify(runId)} is not a run id (ADR-0067 Decision 8)`);
  }
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new Error('consensus-task: the contested items are empty');
  }
  const { frontmatter } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  const result = (frontmatter.ensemble_results ?? []).find((e) => e?.run_id === runId);
  if (!result) {
    throw new Error(
      `consensus-task: run ${runId} has no ensemble result on this workflow; settle it first (peer-runner.mjs settle) (ADR-0067 Decision 8)`,
    );
  }
  if (result.verdict !== 'conflict') {
    throw new Error(
      `consensus-task: run ${runId} is recorded with verdict ${JSON.stringify(result.verdict)}, not conflict; only a conflict is put to a consensus round (ADR-0067 Decision 8)`,
    );
  }
  const paths = consensusTaskPaths(workflowPath, frontmatter.workflow_id, runId);
  if (!paths) {
    throw new Error(`consensus-task: ${JSON.stringify(workflowPath)} is not a workflow file under the ${personaName()} state home`);
  }
  if (beforePublish) await beforePublish();
  await ensureDir(paths.dir, 0o700);
  await atomicWrite(paths.file, `${scrubSecrets(text).trim()}\n`, ownership);
  return {
    path: paths.file,
    pointer: paths.pointer,
    workflowId: frontmatter.workflow_id,
    runId,
    command: consensusCommand(paths.file, host),
  };
}

// A path as one shell word: as written when it holds only safe characters,
// single-quoted otherwise.
function shellWord(text) {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;
}

// The bounded round ADR-0067 Decision 8 proposes: both peers, at most two
// rounds, the task file by its absolute path (consensus.mjs resolves a
// relative one against its working directory).
function consensusCommand(taskFile, host) {
  return `${host === 'codex' ? '$' : '/'}runtime:consensus plan --task-file ${shellWord(taskFile)} --peers claude,codex --max-rounds 2`;
}

/**
 * ADR-0067 Decision 8 — the consensus proposal of a workflow's conflict gate,
 * read-only. Current only while a conflict gate is set with a run id, the
 * workflow's ensemble_results holds that run with the verdict conflict, and
 * the task file for that run exists; judged from the frontmatter and the
 * file's existence, never its content. `command` is the next step the
 * proposal selects, with the file's absolute path; nothing runs it.
 */
export async function consensusProposal({ workflowPath, host = 'claude' }) {
  validateHost(host);
  const { frontmatter } = await readWorkflow(workflowPath);
  const gate = frontmatter.awaiting_owner_gate ?? null;
  const runId = frontmatter.awaiting_owner_run_id ?? null;
  const not = (reason) => ({ current: false, reason, gate, run_id: runId });
  if (gate === null) return not('no owner gate is set');
  if (!CONFLICT_OWNER_GATES.has(gate)) return not(`the owner gate ${gate} is not a conflict gate`);
  if (runId === null) return not(`the ${gate} gate records no run id (an owner selection, a veto, or a gate set before ADR-0067)`);
  const result = (frontmatter.ensemble_results ?? []).find((e) => e?.run_id === runId);
  if (!result) return not(`run ${runId} has no ensemble result on this workflow`);
  if (result.verdict !== 'conflict') return not(`run ${runId} is recorded with verdict ${result.verdict}`);
  const paths = consensusTaskPaths(workflowPath, frontmatter.workflow_id, runId);
  if (!paths) return not('the workflow file is under no state home');
  if (!(await pathStat(paths.file))) return not(`the task file ${paths.pointer} does not exist`);
  return {
    current: true,
    gate,
    run_id: runId,
    task_file: paths.file,
    pointer: paths.pointer,
    command: consensusCommand(paths.file, host),
  };
}

// -----------------------------------------------------------------------------
// C120 — the review ledger of a document deliverable (lib/review-scope.mjs;
// ADR-0063, amendment of 2026-10-14). One JSON file per workflow in the home
// the workflow file sits in, `<home>/reviews/<workflow id>.json`, written
// holding the workflow's lock. No frontmatter key points at it: its name
// derives from the workflow's, so an older release, which never reads it,
// carries nothing it could drop. It is never archived with the workflow, so a
// later workflow starts with a full critique.

function reviewLedgerPaths(workflowPath, workflowId) {
  if (typeof workflowId !== 'string' || !CONSENSUS_WORKFLOW_ID_RE.test(workflowId)) return null;
  const storage = inferStorageFromWorkflowPath(resolvePath(String(workflowPath)));
  if (!storage || storage.stateRoot.length === 0) return null;
  const dir = join(statePaths(storage.stateRoot, storage.home).root, 'reviews');
  return { dir, file: join(dir, `${workflowId}.json`) };
}

async function readReviewLedger(paths, workflowId) {
  let text;
  try {
    text = await readFile(paths.file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ReviewScopeError(`the review ledger ${paths.file} is not JSON`);
  }
  return validateLedger(parsed, workflowId);
}

async function writeReviewLedger(paths, ledger, ownership) {
  await ensureDir(dirname(paths.file), 0o700);
  await atomicWrite(paths.file, `${JSON.stringify(ledger, null, 2)}\n`, ownership);
}

// The workflow under its lock, the ledger's paths, and the critique runs its
// notes count; refuses a workflow file outside a state home.
async function reviewContext(workflowPath, what) {
  const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  const paths = reviewLedgerPaths(workflowPath, frontmatter.workflow_id);
  if (!paths) throw new Error(`${what}: ${JSON.stringify(workflowPath)} is not a workflow file under the ${personaName()} state home`);
  return { frontmatter, paths, entries: critiqueEntries(body), cap: critiqueRounds(frontmatter, body, { assumeCounted: true }) };
}

// The checkout a review is held to: its working tree as a tree object and
// HEAD, on the workflow's branch, or `{ ok: false, reason, message }` when it
// cannot be read (no checkout, a conflicted index, HEAD moving, an index entry
// marked assume-unchanged or skip-worktree, whose edits the tree leaves out) or is on
// another branch (`otherBranch`): a worktree sharing the state root never
// reads or writes another branch's ledger. It never throws for the checkout's
// state, so a critique or refine it cannot vouch for falls back to today's,
// never aborts.
async function workflowCheckout(repoRoot, frontmatter) {
  const expected = frontmatter.git_baseline?.branch;
  const onAnotherBranch = (top, branch) => ({
    ok: false,
    otherBranch: true,
    reason: `other-branch:${branch || 'detached-head'}`,
    message: `the checkout ${top} is on ${branch || 'a detached HEAD'}, not the workflow's branch ${expected}`,
  });
  // The branch first: a checkout of another branch is not this workflow's,
  // whatever state its working tree is in, so it never touches the ledger. A
  // branch git cannot name is no evidence either way; the capture decides.
  const bound = typeof expected === 'string' && expected !== '';
  const early = bound ? currentBranch(repoRoot) : null;
  if (early !== null && early !== expected) return onAnotherBranch(repoRoot, early);
  let captured;
  try {
    captured = await captureWorkingTree({ cwd: repoRoot });
  } catch (err) {
    return { ok: false, reason: `checkout-unreadable:${err?.reason ?? err?.code ?? 'error'}`, message: String(err?.message ?? err) };
  }
  if (captured === null) return { ok: false, reason: 'not-a-git-checkout', message: `${repoRoot} is not a git checkout` };
  if (captured.flagged.length > 0) {
    return {
      ok: false,
      reason: 'checkout-unreadable:index-flags',
      message: `${captured.flagged.length} index entr${captured.flagged.length === 1 ? 'y is' : 'ies are'} marked assume-unchanged or skip-worktree in ${captured.top} (${captured.flagged.slice(0, 3).join(', ')}${captured.flagged.length > 3 ? ', …' : ''}): an edit to such a file is not in the captured tree`,
    };
  }
  const branch = bound ? currentBranch(captured.top) : expected;
  if (branch === null) return { ok: false, reason: 'checkout-unreadable:branch', message: `git cannot name the branch ${captured.top} has checked out` };
  if (branch !== expected) return onAnotherBranch(captured.top, branch);
  return { ok: true, ...captured };
}

// The rest of what a review is held to: the workflow's baseline as a commit,
// the artifact set and whether it is a document. A baseline that names no
// commit, or a change git cannot read, is no document: the critique keeps
// today's full review.
function reviewFacts(checkout, frontmatter) {
  const facts = { top: checkout.top, tree: checkout.tree, head: checkout.head, base: null, artifact: [], document: false, operation: null };
  const base = baselineCommit(checkout.top, frontmatter.git_baseline?.head);
  if (base === null) return { ...facts, documentReason: 'no-baseline-commit' };
  try {
    const changes = artifactChanges(checkout.top, base, checkout.tree);
    const kind = classifyDeliverable(checkout.top, base, checkout.tree, changes);
    return {
      ...facts,
      base,
      artifact: changes.map((c) => c.path),
      document: kind.document,
      documentReason: kind.reason,
      operation: operationInProgress(checkout.top),
    };
  } catch (err) {
    return { ...facts, base, documentReason: `change-unreadable:${String(err?.message ?? err).split('\n')[0]}` };
  }
}

/**
 * Open the next critique of a document deliverable and return its scope:
 * `{ recorded, generation, mode, reason, document, tree, artifact, passages,
 * targets, findings }`. A deliverable that is not a document, or a checkout
 * this cannot read, records nothing (`recorded: false`, mode full): it keeps
 * today's critique, and a ledger an earlier critique left is moved aside. A
 * checkout on another branch records nothing and leaves the ledger alone. A
 * ledger that cannot be read is moved aside and a new one starts, with a full
 * critique.
 */
export async function openCritiqueScope({ workflowPath, repoRoot, profile = '', now = isoUtc(), env = process.env, host }) {
  // The review ledger, held to the workflow's attempt mark as every write
  // under its lock is (withFileLock, ADR-0068 Decision 5).
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, paths, entries, cap } = await reviewContext(workflowPath, 'critique-scope');
    const checkout = await workflowCheckout(repoRoot, frontmatter);
    const facts = checkout.ok
      ? reviewFacts(checkout, frontmatter)
      : { tree: null, head: null, artifact: [], document: false, documentReason: checkout.reason };
    const declared = loadPersona().verbs?.critique?.default_profile;
    const defaultProfile = profile === '' || profile === declared;
    const summary = {
      document: facts.document,
      document_reason: facts.documentReason,
      tree: facts.tree,
      head: facts.head,
      artifact: facts.artifact,
      ...(checkout.ok ? {} : { detail: checkout.message }),
    };
    // C176 — the convergence round: a recorded critique's is its generation's
    // (the ledger's closed critiques plus one); with no ledger it is the
    // critique cap's count with this run in it. `rounds` is that count.
    const rounds = { rounds: cap.rounds_after, limit: cap.limit };
    const unrecorded = { recorded: false, generation: null, mode: 'full', reason: facts.documentReason, round: Math.max(1, cap.rounds_after), ...rounds, ...summary, passages: [], targets: [], findings: [] };
    if (!checkout.ok && checkout.otherBranch) return unrecorded;
    // Every path below moves or writes the ledger: the mark moves on first, so
    // a step stopped between the two has already bound the attempt.
    await markBeside(workflowPath, ownership);
    if (!facts.document) {
      // A ledger a document critique left would hand refine findings this
      // critique, which records nothing, never judged: it is moved aside, and
      // the workflow is one with no ledger again.
      let superseded = null;
      try {
        superseded = `${paths.file}.superseded-${Date.now()}`;
        await renameHeld(paths.file, superseded, ownership);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
        superseded = null;
      }
      return { ...unrecorded, ...(superseded === null ? {} : { ledger_moved_aside: superseded }) };
    }
    let ledger;
    let reset = null;
    let resetReason = null;
    try {
      ledger = (await readReviewLedger(paths, frontmatter.workflow_id)) ?? emptyLedger(frontmatter.workflow_id);
    } catch (err) {
      if (!(err instanceof ReviewScopeError)) throw err;
      reset = `${paths.file}.unreadable-${Date.now()}`;
      await renameHeld(paths.file, reset, ownership);
      ledger = emptyLedger(frontmatter.workflow_id);
    }
    // A critique ran that the ledger never recorded (its critique-scope
    // failed, an older state.mjs ran it, its checkout could not be vouched
    // for): its findings are only in the notes, so the ledger is moved aside
    // and this critique starts a new one, full.
    if (unrecordedCritique(ledger, entries, 1)) {
      reset = `${paths.file}.superseded-${Date.now()}`;
      await renameHeld(paths.file, reset, ownership);
      ledger = emptyLedger(frontmatter.workflow_id);
      resetReason = 'unrecorded-critique';
    }
    let decision = decideScope(ledger, { ...facts, defaultProfile });
    if (resetReason !== null && decision.mode === 'full') decision = { ...decision, reason: resetReason };
    let passages = [];
    if (decision.mode === 'scoped') {
      try {
        passages = changedPassages(facts.top, decision.from, facts.tree, facts.artifact);
      } catch (err) {
        // The tree the last critique reviewed is gone (`git gc` pruned it) or
        // unreadable: no passage can be shown, so the critique is full.
        decision = { mode: 'full', reason: `passages-unreadable:${String(err?.message ?? err).split('\n')[0]}`, from: null, targets: [] };
      }
    }
    const opened = openGeneration(ledger, { ...decision, ...facts, passages, critiqueEntries: entries }, now);
    await writeReviewLedger(paths, opened.ledger, ownership);
    const status = reviewStatus(opened.ledger);
    return {
      recorded: true,
      ledger: opened.ledger.ledger_id,
      generation: opened.generation,
      mode: decision.mode,
      reason: decision.reason,
      round: opened.ledger.generations.at(-1).round,
      ...rounds,
      ...summary,
      passages,
      targets: decision.targets,
      // A resolved finding the refine targeted again is the critique's to
      // judge, so its entry goes with the rest.
      findings: status.findings.filter((f) => f.disposition !== 'resolved' || decision.targets.includes(f.id)),
      ...(reset === null ? {} : { ledger_moved_aside: reset }),
    };
  }, { env, ...(host === undefined ? {} : { host: validHost(host) }), writer: LANE_WRITERS.plain });
}

/**
 * Close the open critique `generation` of ledger `ledgerId` with the findings
 * the synthesis wrote (`input`, `{ findings: [...] }`) and return the
 * disposition. Refuses when the ledger is another than the critique opened in,
 * or the checkout no longer holds the tree the critique reviewed: the findings
 * would be held to text nobody reviewed.
 */
export async function closeCritiqueScope({ workflowPath, repoRoot, ledgerId, generation, input, now = isoUtc(), env = process.env, host, resolveLevel = resolveContinuationLevel }) {
  // ADR-0074 Decision 4, item 1 (W1a) — the interactive_continue level of the
  // checkout, read before the lock as critique-cap-dispose reads it: with it
  // on, the close judges the interactive cap below.
  const level = typeof repoRoot === 'string' && repoRoot !== ''
    ? await resolveLevel({ repoRoot: resolvePath(repoRoot), autopilot: autopilotNamed(env), env })
    : { level: 'off' };
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, paths, cap } = await reviewContext(workflowPath, 'critique-close');
    const ledger = await readReviewLedger(paths, frontmatter.workflow_id);
    if (ledger === null) throw new ReviewScopeError('critique-close: this workflow has no review ledger; critique-scope opens one');
    // Generation and finding ids restart in a ledger that replaced another, so
    // a close names the ledger its critique opened in.
    if (ledger.ledger_id !== ledgerId) {
      throw new ReviewScopeError(
        `critique-close: ledger ${JSON.stringify(ledgerId)} is not this workflow's review ledger now (${ledger.ledger_id}); ` +
          'it was replaced since the critique opened: run critique-scope again',
      );
    }
    const gen = ledger.generations.find((g) => g.id === generation);
    if (!gen || gen.state !== 'open') {
      throw new ReviewScopeError(`critique-close: generation ${generation} is not the open critique of this workflow; run critique-scope again`);
    }
    const checkout = await workflowCheckout(repoRoot, frontmatter);
    if (!checkout.ok) throw new ReviewScopeError(`critique-close: ${checkout.message}`);
    if (checkout.tree !== gen.tree || checkout.head !== gen.head) {
      throw new ReviewScopeError(
        `critique-close: the checkout changed since generation ${generation} was opened (it reviewed tree ${gen.tree}); ` +
          'run critique-scope again and review what is there now',
      );
    }
    // ADR-0072 Decision 2, item 1 — under an autopilot run, a critique at the
    // subtask's effective cap (the workflow's round count with the owner's
    // grants, never the ledger's generation count) defers every open MAJOR it
    // may. The run is taken as counted, as finish-verb counts it: a crash
    // between this close and finish-verb leaves the deferrals in the ledger,
    // and a rerun of the finalize reads them from there (the generation is
    // closed, so no close runs twice); a finish-verb that counts no round (a
    // failed peer) records no recorded outcome, and the next critique of the
    // same round is at the cap again.
    const autopilotAtCap = cap.at_cap && autopilotMode({ env, host: host === undefined ? 'claude' : validHost(host) }).active
      && capabilityOn('dispatch_target');
    // ADR-0074 Decision 4, item 1 (W1a) — interactively, with continuation
    // on, the same deferral and protection at the interactive cap
    // (critique_rounds_interactive), in every persona: critique-cap-dispose,
    // after the settle, judges the round on this ledger. The close runs
    // before the settle that counts the round, so it takes the round as
    // counted (one more than the record holds); a record past its cap is at
    // it too. An unreadable count defers nothing: the dispose stops on it.
    const interactive = interactiveCapState(frontmatter);
    const interactiveAtCap = !autopilotAtCap && continuationOn(level.level) && interactive.state !== 'unreadable'
      && interactive.rounds + 1 >= interactive.limit;
    const atCap = autopilotAtCap || interactiveAtCap;
    const closed = closeGeneration(ledger, generation, input, now, { atCap });
    await markBeside(workflowPath, ownership);
    await writeReviewLedger(paths, closed.ledger, ownership);
    return closed.result;
  }, { env, ...(host === undefined ? {} : { host: validHost(host) }), writer: LANE_WRITERS.plain });
}

/**
 * Record what a refine targeted and the tree it left, after the fix and
 * before Refine-verify, and say how Refine-verify runs (`verify`: scoped only
 * when the next critique would be, on the tree just recorded). Nothing is
 * recorded when the workflow has no readable review ledger (its deliverable
 * was never critiqued as a document) or the checkout cannot be read or is on
 * another branch: the next critique is full.
 */
export async function recordRefineScope({ workflowPath, repoRoot, targets, now = isoUtc(), env = process.env, host }) {
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, paths, entries } = await reviewContext(workflowPath, 'refine-record');
    const unrecorded = (reason, extra = {}) => ({ recorded: false, reason, ...extra, verify: { mode: 'full', reason } });
    let ledger;
    try {
      ledger = await readReviewLedger(paths, frontmatter.workflow_id);
    } catch (err) {
      if (!(err instanceof ReviewScopeError)) throw err;
      return unrecorded('unreadable-ledger');
    }
    if (ledger === null) return unrecorded('no-review-ledger');
    if (unclosedCritique(ledger)) return unrecorded('unclosed-critique');
    if (unrecordedCritique(ledger, entries, 0)) return unrecorded('unrecorded-critique');
    const checkout = await workflowCheckout(repoRoot, frontmatter);
    if (!checkout.ok) return unrecorded(checkout.reason, { detail: checkout.message });
    const done = recordRefine(ledger, { targets, treeAfter: checkout.tree }, now);
    await markBeside(workflowPath, ownership);
    await writeReviewLedger(paths, done.ledger, ownership);
    const facts = reviewFacts(checkout, frontmatter);
    let verify = decideScope(done.ledger, { ...facts, defaultProfile: true });
    // The same passage check the next critique makes: a tree it cannot read
    // makes that critique full, so Refine-verify is full too.
    if (verify.mode === 'scoped') {
      try {
        changedPassages(facts.top, verify.from, facts.tree, facts.artifact);
      } catch (err) {
        verify = { mode: 'full', reason: `passages-unreadable:${String(err?.message ?? err).split('\n')[0]}` };
      }
    }
    return { recorded: true, ...done.attempt, verify: { mode: verify.mode, reason: verify.reason } };
  }, { env, ...(host === undefined ? {} : { host: validHost(host) }), writer: LANE_WRITERS.plain });
}

/**
 * ADR-0073 Decision 1 (implementation note of 2026-12-06) — one write of the
 * refine-run record: `start` (or resume) a run, open its next pass
 * (`pass-open`), settle a pass once with its review attempt as evidence
 * (`pass-settle`), or end the run `complete` (`end`). Under an autopilot run
 * every action is inert and writes nothing (Decision 1, item 6). The
 * final-pass grant and an `incomplete` end are refine's dedicated
 * `refine-cap` writer's (lib/refine-runs.mjs grantFinalPass and endRun), so
 * this generic writer refuses `incomplete` and an end while that gate is
 * pending. A record this reader cannot use is never overwritten.
 */
export const REFINE_RUN_ACTIONS = Object.freeze(['start', 'pass-open', 'pass-settle', 'end']);
// The review types a critique dispatches (ensemble-protocol.md: Review for the
// default profile, Adversarial-scan for full-codebase).
const CRITIQUE_REVIEW_TYPES = new Set(['review', 'adversarial-scan']);
export async function writeRefineRun({
  workflowPath, action, passId = undefined, attemptId = undefined, recritiqueOnly = false,
  converged = undefined, state = undefined, runId = undefined, host = undefined, env = process.env, now = new Date(),
}) {
  if (!REFINE_RUN_ACTIONS.includes(action)) throw new Error(`refine-run: --action must be one of ${REFINE_RUN_ACTIONS.join(', ')} (got ${JSON.stringify(action)})`);
  if (action === 'pass-settle' && (passId === undefined || attemptId === undefined)) throw new Error('refine-run --action pass-settle needs --pass-id and --attempt-id');
  if ((action === 'pass-open' || action === 'end') && runId === undefined) throw new Error(`refine-run --action ${action} needs --run-id, the id start printed`);
  if (action === 'end' && state !== 'complete') {
    throw new Error(`refine-run --action end takes --state complete only (got ${JSON.stringify(state)}): a run ends incomplete only at refine's dedicated refine-cap clear, exit (c) (ADR-0073 Decision 3)`);
  }
  // One host for the autopilot test and the lock: the one named, else the
  // lock's own default (AGENTIC_HOST, else claude).
  const writerHost = validHost(host === undefined ? (env.AGENTIC_HOST || 'claude') : host);
  if (autopilotMode({ env, host: writerHost }).active) {
    return { inert: true, action, reason: `an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}): the refine budget is interactive only, and its bound here is ADR-0063 § Critique convergence (ADR-0073 Decision 1, item 6); nothing was written` };
  }
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    const nowIso = isoUtc(now);
    const ownerGate = frontmatter.awaiting_owner_gate ?? null;
    // The review attempts, the record's evidence. A document this reader
    // cannot use (malformed, or a later version) is no empty list: no pass
    // opens before edits that no attempt could be recorded to settle.
    const review = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]);
    const reviewUnusable = review.state === 'later-version' || review.state === 'unreadable';
    const listed = review.doc?.attempts ?? [];
    const unusable = (what) => new RefineRunError(`the review attempts cannot be read (${review.diagnostic}): ${what}; nothing was written`, 'review-unreadable');
    const raw = frontmatter[REFINE_RUNS_KEY];
    // ADR-0073 Decision 3, exit (c) (implementation note of 2026-12-13) — a
    // commit admitted under its lock (beginCommit set phase-7-commit) is not
    // raced by a new refine run or pass, whose edits would land unreviewed,
    // nor by a run's end, which would complete limits the commit's body no
    // longer reads. A refine after a commit that failed begins with its
    // Phase 0 write, which moves the phase on.
    if ((action === 'start' || action === 'pass-open') && frontmatter.current_phase === 'phase-7-commit') {
      throw new RefineRunError(`a commit of this workflow is in progress (current_phase phase-7-commit): a refine run or pass opens after it ends, or after a refine's Phase 0; nothing was written`, 'commit-in-progress');
    }
    if (action === 'end' && frontmatter.current_phase === 'phase-7-commit') {
      throw new RefineRunError(`a commit of this workflow is in progress (current_phase phase-7-commit): the refine run ends after it ends, or after a refine's Phase 0; nothing was written`, 'commit-in-progress');
    }
    let out;
    try {
      if (action === 'start') {
        // ADR-0073 Decision 3, exit (c) (implementation note of 2026-12-15) —
        // a follow-up hold not yet left keeps a new run from starting: the
        // owner leaves it first (refine-hold, holdDestinations).
        const capDoc = decodeRefineCap(frontmatter[REFINE_CAP_KEY]);
        if (capDoc.state === 'unreadable') throw new RefineRunError(`the refine-cap record cannot be read (${capDoc.diagnostic}); nothing was written`, 'cap-unreadable');
        const hold = outstandingHold(capDoc.doc);
        if (hold !== null) throw new RefineRunError(`refine run ${capDoc.doc.run} left a follow-up hold (gate ${hold.gate}) not yet taken: leave it first (refine-hold --to ${holdDestinations(frontmatter)}); nothing was written`, 'hold-outstanding');
        // A recurring-finding gate set outside a run is answered before one
        // starts: inside the run only refine's own writer answers it.
        if (ownerGate === 'recurring-finding') {
          const inRun = capDoc.doc?.gate?.kind === 'recurring-finding' ? capDoc.doc : null;
          throw new RefineRunError(inRun !== null
            ? `the recurring-finding gate ${inRun.gate.id} of refine run ${inRun.run} is pending: answer it in that run (refine-cap --action recurring --gate-id ${inRun.gate.id}); nothing was written`
            : 'the owner gate recurring-finding is pending: answer it before a refine run starts (awaiting-owner-clear); nothing was written', 'gate-pending');
        }
        // A critique since `iso`: an attempt of the critique phase that began
        // after it (in a later second: a tie orders nothing) and closed with
        // a completed synthesis. One begun before the end, or whose run
        // failed, has not brought refine back, nor has another review type
        // recorded under the critique phase.
        const critiqueSince = (iso) => {
          if (reviewUnusable) throw unusable('no critique since the last run ended can be read');
          return critiqueBegunAfter(listed, iso);
        };
        out = startRefineRun(raw, { now: nowIso, ownerGate, critiqueSince });
      } else if (action === 'pass-open') {
        if (reviewUnusable) throw unusable('no pass opens, since no attempt could be recorded to settle it');
        // A gate of the run pending in the refine-cap record, whatever the
        // generic gate key says (an older release's clear may have removed
        // it): no pass opens before refine's own writer resolves it.
        const capDoc = decodeRefineCap(frontmatter[REFINE_CAP_KEY]);
        if (capDoc.state === 'unreadable') throw new RefineRunError(`the refine-cap record cannot be read (${capDoc.diagnostic}); nothing was written`, 'cap-unreadable');
        if (capDoc.doc?.run === runId && capDoc.doc.gate !== null) throw new RefineRunError(`the ${capDoc.doc.gate.kind} gate ${capDoc.doc.gate.id} of refine run ${runId} is pending: resolve it with refine-cap --action ${capDoc.doc.gate.kind === 'refine-cap' ? 'clear' : 'recurring'} before a pass opens; nothing was written`, 'gate-pending');
        const afterAttempt = typeof listed.at(-1)?.id === 'string' ? listed.at(-1).id : null;
        out = openRefinePass(raw, { runId, now: nowIso, recritiqueOnly, ownerGate, afterAttempt });
      } else if (action === 'pass-settle') {
        // Decision 6: in a lifecycle a pass with revisions is confirmed once,
        // as its batch; one still open with none settles on nothing.
        if (frontmatter.workflow_type === 'start') {
          const named = decodeRefineRunsStrict(raw).doc?.runs.at(-1)?.passes.find((p) => p.id === passId);
          if (named?.state === 'open' && !named.recritique_only && named.batch === undefined) throw new RefineRunError(`pass ${passId} has revisions and no batch: in a lifecycle the owner confirms a pass's revisions once, as its batch, before it settles (ADR-0073 Decision 6); nothing was written`, 'no-batch');
        }
        const attempt = listed.find((a) => a?.id === attemptId) ?? null;
        try {
          out = settleRefinePass(raw, { passId, attemptId, attempt, attemptOrder: listed.map((a) => a?.id), converged, now: nowIso });
        } catch (err) {
          // A pass already settled answers from its own record; any other
          // settle needs the evidence the unreadable document holds.
          if (reviewUnusable && err instanceof RefineRunError && err.code === 'no-attempt') throw unusable(`attempt ${attemptId} cannot be found`);
          throw err;
        }
      } else {
        if (ownerGate === 'refine-cap') {
          throw new RefineRunError('the owner gate refine-cap is pending: only its dedicated clear ends this run (ADR-0073 Decision 3)', 'gate-pending');
        }
        // ADR-0073 Decision 3 (implementation note of 2026-12-15) — past the
        // budget, after two batches rejected entirely, or with a refine-cap
        // gate of the run recorded, the judgment completes the run.
        const capDoc = decodeRefineCap(frontmatter[REFINE_CAP_KEY]);
        const runsNow = decodeRefineRunsStrict(raw);
        const named = runsNow.state === 'ok' ? runsNow.doc.runs.find((r) => r.id === runId) : undefined;
        if (named !== undefined && named.state === 'open') {
          if (capDoc.state === 'unreadable') throw new RefineRunError(`the refine-cap record cannot be read (${capDoc.diagnostic}); nothing was written`, 'cap-unreadable');
          const problem = genericCompleteProblem(named, capDoc.doc);
          if (problem !== null) throw new RefineRunError(`${problem}; nothing was written`, 'judged');
        }
        out = endRefineRun(raw, { runId, state, now: nowIso, ownerGate });
      }
    } catch (err) {
      if (err instanceof RefineRunError) throw new Error(`refine-run ${action}: ${err.message}`);
      throw err;
    }
    const { raw: written, changed, ...result } = out;
    if (changed) {
      frontmatter[REFINE_RUNS_KEY] = written;
      frontmatter.updated_at = nowIso;
      await writeWorkflow(workflowPath, frontmatter, body, ownership);
    }
    return { action, changed, ...result };
  }, { env, host: writerHost, writer: LANE_WRITERS.plain });
}

/** Read-only: the refine-run record as a reader sees it (lib/refine-runs.mjs). */
export async function readRefineRuns({ workflowPath }) {
  const { frontmatter } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  const projected = projectRefineRuns(frontmatter[REFINE_RUNS_KEY]);
  // ADR-0073 Decision 5 item 1 (implementation note of 2026-12-20) — an open
  // run that settled no pass (two batches rejected entirely) is judged on the
  // critique that fed it: its attempt, for the limits proposal to name as its
  // evidence (feedingCritique, as the evidence checks select it); null when
  // no critique had completed by the run's start, and then, when the review
  // attempts cannot be read, `fed_by_reason` says so.
  const open = projected.open_run;
  let runs = projected;
  if (open && open.last_pass === null) {
    const critiques = critiqueEvidence(frontmatter);
    const fed = fedBy(critiques, open.started_at);
    runs = { ...projected, open_run: { ...open, fed_by: fed, ...(critiques === null ? { fed_by_reason: 'critiques-unreadable' } : {}), evidence_problem: evidenceProblem(frontmatter, fed?.attempt) } };
  } else if (open && open.last_pass) {
    runs = { ...projected, open_run: { ...open, evidence_problem: evidenceProblem(frontmatter, open.last_pass.attempt?.id) } };
  }
  if (!runs.last_ended) return runs;
  // Whether a critique brought refine back since that run ended, as the start
  // reads it; null when the review attempts cannot be read.
  const review = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]);
  const unusable = review.state === 'later-version' || review.state === 'unreadable';
  return { ...runs, last_ended: { ...runs.last_ended, critique_since: unusable ? null : critiqueBegunAfter(review.doc?.attempts ?? [], runs.last_ended.ended_at) } };
}

function fedBy(critiques, startedAt) {
  const fed = Array.isArray(critiques) ? feedingCritique(critiques, startedAt) : undefined;
  return fed === undefined ? null : { attempt: fed.id, completed: fed.completed };
}

// Why the attempt an open run's limits would rest on (its last settled
// pass's, or the critique that fed it) is no evidence the clear accepts,
// read from the review record as knownLimitsEvidence reads it: pruned,
// local-only, or with no reviewed tree; null when none of these holds, or
// when there is no attempt (the builder says so on its own). The tree
// comparison stays the clear's.
function evidenceProblem(frontmatter, attemptId) {
  if (typeof attemptId !== 'string') return null;
  const review = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]);
  if (review.state === 'later-version' || review.state === 'unreadable') return 'review-attempts-unreadable';
  const attempt = (review.doc?.attempts ?? []).find((a) => a?.id === attemptId);
  if (attempt === undefined) return 'evidence-attempt-pruned';
  if (isNoRunAttempt(attempt)) return 'evidence-local-only';
  if ((attempt.tree?.worktree_tree ?? null) === null) return `evidence-no-tree:${attempt.tree_reason ?? 'none'}`;
  return null;
}

// A critique since `iso`: an attempt of the critique phase, of a critique
// review type, begun after it and closed with a completed synthesis.
function critiqueBegunAfter(attempts, iso) {
  return attempts.some((a) => a?.phase === 'critique' && CRITIQUE_REVIEW_TYPES.has(a?.type) && completedSynthesis(a)
    && attemptBegan(a) !== null && Date.parse(attemptBegan(a)) > Date.parse(iso));
}

/**
 * ADR-0073 Decision 6 and Decision 7, items 2 and 3 (implementation note of
 * 2026-12-11) — one write of the open pass's pending batch, each naming that
 * pass (`passId`):
 * - `begin`, before the batch's first edit: its baseline (`git`, the commit
 *   and the working tree as a tree object; `agent-copy`, a document outside
 *   git whose copy the agent keeps until C195) and the review ledger's refine
 *   targets as they stood;
 * - `row`, once a row's edits are made: its finding id, the rows it builds
 *   on, and for git the working tree after it;
 * - `present`, the table the owner is shown, and for git the working tree
 *   then: an edit made after it belongs to no row;
 * - `decide`, the owner's rows rejected (none accepts the batch) or an
 *   abandon, with the run's count of batches rejected entirely, in one write
 *   before any rollback;
 * - `rollback`, the decided rollback: for git, every rejected row's change
 *   taken out by a three-way merge (lib/refine-rollback.mjs), refused with
 *   nothing written where an edit's owner cannot be proved (a shared hunk, a
 *   staged edit, HEAD moved since the baseline, a tree the repository lost);
 *   for agent-copy, the agent's report that it restored the rows. Then the
 *   review ledger's targets the rejected rows added are withdrawn, the commit
 *   manifest drops each path left as HEAD has it, and the record says what
 *   was kept that no synthesis reviewed. A rerun after an interruption
 *   completes it from the record, without asking again.
 * Under an autopilot run every action is inert (Decision 1, item 6, and
 * Decision 6: the ceremony passes automatically there).
 */
export const REFINE_BATCH_ACTIONS = Object.freeze(['begin', 'row', 'present', 'decide', 'rollback']);
export async function writeRefineBatch({
  workflowPath, repoRoot = undefined, action, passId, baseline = 'git', rowId = undefined, dependsOn = [], table = undefined,
  reject = [], abandon = false, restored = false, keptUnreviewed = undefined, host = undefined, env = process.env, now = new Date(),
}) {
  if (!REFINE_BATCH_ACTIONS.includes(action)) throw new Error(`refine-batch: --action must be one of ${REFINE_BATCH_ACTIONS.join(', ')} (got ${JSON.stringify(action)})`);
  if (typeof passId !== 'string' || passId === '') throw new Error(`refine-batch --action ${action} needs --pass-id, the open pass's id`);
  if (action === 'begin' && baseline !== 'git' && baseline !== 'agent-copy') throw new Error(`refine-batch --action begin: --baseline must be git or agent-copy (got ${JSON.stringify(baseline)})`);
  if (action === 'row' && rowId === undefined) throw new Error('refine-batch --action row needs --row-file, the row\'s id and the rows it depends on');
  if (action === 'present' && table === undefined) throw new Error('refine-batch --action present needs --table-file, the table the owner is shown');
  const writerHost = validHost(host === undefined ? (env.AGENTIC_HOST || 'claude') : host);
  if (autopilotMode({ env, host: writerHost }).active) {
    return { inert: true, action, reason: `an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}): the batch confirmation passes automatically there and the refine budget is interactive only (ADR-0073 Decisions 1 and 6); nothing was written` };
  }
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    const nowIso = isoUtc(now);
    const ownerGate = frontmatter.awaiting_owner_gate ?? null;
    const raw = frontmatter[REFINE_RUNS_KEY];
    const fail = (message, code) => new RefineRunError(message, code);
    // The open pass's batch as recorded (its baseline decides what is
    // captured). A record this reader cannot use, or one that is not its
    // encoder's text, is refused here, before any file is touched (a resumed
    // rollback writes the checkout before its record's edit).
    const decoded = decodeRefineRunsStrict(raw);
    if (decoded.state === 'unreadable') throw fail(`the refine-run record cannot be read (${decoded.diagnostic}); nothing was written`, 'unreadable');
    // Decision 6: a batch confirms a lifecycle's pass; a standalone refine
    // confirms each change, so no batch begins on one.
    if (action === 'begin' && frontmatter.workflow_type !== 'start') throw fail(`a batch confirms the pass of a start lifecycle (ADR-0073 Decision 6); this workflow is workflow_type=${frontmatter.workflow_type ?? 'verb-chain'}, whose refine confirms each change and has no batch; nothing was written`, 'not-lifecycle');
    const lastRun = decoded.doc?.runs.at(-1);
    const namedPass = lastRun?.state === 'open' ? lastRun.passes.find((p) => p.id === passId) : undefined;
    const batch = namedPass?.batch;
    const needCheckout = () => {
      if (typeof repoRoot !== 'string' || repoRoot === '') throw fail(`refine-batch --action ${action} needs --repo-root, the checkout of the workflow's branch`, 'no-repo-root');
    };
    // The checkout as a tree, on the workflow's branch, and at the baseline's
    // commit: a batch whose commit moved under it is drift, its baseline no
    // longer what the edits were made on.
    const capture = async (bound) => {
      needCheckout();
      const c = await workflowCheckout(repoRoot, frontmatter);
      if (!c.ok) throw fail(`the checkout cannot be captured (${c.message}); nothing was written`, 'checkout');
      if (bound && c.head !== bound.head) throw fail(`HEAD is ${c.head ?? 'unborn'}, not the batch's baseline ${bound.head}: the baseline drifted, so whose edit is whose cannot be proved; the batch stays pending (restore HEAD, or abandon it once HEAD is back)`, 'baseline-drift');
      return c;
    };
    let out;
    let ledgerWrite = null;
    let manifest = null;
    try {
      if (action === 'begin') {
        let base = { kind: 'agent-copy' };
        let targetsBefore = null;
        if (batch === undefined && namedPass?.state === 'open') {
          if (baseline === 'git') {
            const c = await capture(null);
            if (c.head === null || c.unborn) throw fail('the checkout has no commit yet: a git baseline needs one (use --baseline agent-copy)', 'checkout');
            base = { kind: 'git', head: c.head, tree: c.tree };
          }
          const paths = reviewLedgerPaths(workflowPath, frontmatter.workflow_id);
          let ledger = null;
          try {
            ledger = paths ? await readReviewLedger(paths, frontmatter.workflow_id) : null;
          } catch (err) {
            if (err instanceof ReviewScopeError) throw fail(`the review ledger cannot be read (${err.message}): a rollback could not withdraw the targets a rejected row added; nothing was written`, 'ledger-unreadable');
            throw err;
          }
          if (ledger !== null) targetsBefore = { ledger_id: ledger.ledger_id, ...refineTargets(ledger) };
        }
        out = beginBatch(raw, { passId, now: nowIso, baseline: base, targetsBefore, ownerGate });
      } else if (action === 'row') {
        const tree = batch?.baseline.kind === 'git' && batch.state === 'applying' && ownerGate === null ? (await capture(batch.baseline)).tree : undefined;
        out = recordRow(raw, { passId, now: nowIso, rowId, dependsOn, tree, ownerGate });
      } else if (action === 'present') {
        const afterTree = batch?.baseline.kind === 'git' && batch.state === 'applying' && ownerGate === null ? (await capture(batch.baseline)).tree : undefined;
        out = presentBatch(raw, { passId, now: nowIso, table, afterTree, ownerGate });
      } else if (action === 'decide') {
        const afterTree = abandon && batch?.baseline.kind === 'git' && batch.state === 'applying' && batch.decision === undefined ? (await capture(batch.baseline)).tree : undefined;
        const review = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]);
        const afterAttempt = typeof review.doc?.attempts?.at(-1)?.id === 'string' ? review.doc.attempts.at(-1).id : null;
        out = decideBatch(raw, { passId, now: nowIso, reject, abandon, afterTree, afterAttempt });
      } else {
        const rolled = batch?.state === 'rolled-back';
        // The last review attempt listed now: the refine-verify of a pass
        // whose batch this leaves reviewable is listed after it.
        const review = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]);
        const afterAttempt = typeof review.doc?.attempts?.at(-1)?.id === 'string' ? review.doc.attempts.at(-1).id : null;
        if (batch === undefined || rolled || batch.state !== 'decided') {
          // Nothing to undo: the record answers (done already, or not decided).
          out = finishRollback(raw, { passId, now: nowIso });
        } else {
          let reverted = [];
          let kept = [];
          const removed = [];
          // The targets the rejected rows added since the batch began, read
          // before any file is written: a ledger that cannot be read leaves
          // the batch pending with the tree untouched. They are taken back
          // before the record says done, so a rerun withdraws nothing twice.
          // A refine attempt of a later critique generation than the one the
          // batch began under lists only targets added since: the rejected
          // rows' all go.
          let withdrawn = [];
          const before = batch.targets_before;
          if (before !== undefined) {
            const paths = reviewLedgerPaths(workflowPath, frontmatter.workflow_id);
            let ledger;
            try {
              ledger = paths ? await readReviewLedger(paths, frontmatter.workflow_id) : null;
            } catch (err) {
              if (err instanceof ReviewScopeError) throw fail(`the review ledger cannot be read (${err.message}): the targets the rejected rows added cannot be withdrawn; nothing was written and the batch stays pending`, 'ledger-unreadable');
              throw err;
            }
            // A ledger that replaced the one the batch began on holds none of its targets.
            if (ledger !== null && ledger.ledger_id === before.ledger_id) {
              let w = withdrawRefineTargets(ledger, { attemptId: before.attempt, ids: batch.decision.rejected, before: before.targets });
              const nowAttempt = refineTargets(w.ledger).attempt;
              if (nowAttempt !== before.attempt) {
                const later = withdrawRefineTargets(w.ledger, { attemptId: nowAttempt, ids: batch.decision.rejected, before: [] });
                w = { ledger: later.ledger, withdrawn: [...new Set([...w.withdrawn, ...later.withdrawn])] };
              }
              withdrawn = w.withdrawn;
              if (withdrawn.length > 0) ledgerWrite = { paths, ledger: w.ledger };
            }
          }
          if (batch.baseline.kind === 'git') {
            const c = await capture(batch.baseline);
            const steps = rollbackSteps(batch);
            const objects = [batch.baseline.head, batch.baseline.tree, ...steps.flatMap((st) => [st.from, st.to]),
              ...(batch.planned ? [batch.planned.from_tree, batch.planned.to_tree] : [])];
            const lost = objects.find((id) => !hasObject(c.top, id));
            if (lost !== undefined) {
              // Whose edit is whose can no longer be proved: the owner's agent
              // restores the rejected rows by hand and reports it.
              if (restored !== true) throw fail(`the repository no longer holds ${lost}, a tree or commit the batch recorded: the rollback cannot prove whose edit is whose; nothing was written and the batch stays pending. Restore the rejected rows (${batch.decision.rejected.join(', ')}) by hand, keeping every other edit, then report it with --restored true${batch.decision.all ? ' and --kept-unreviewed-file' : ''}`, 'baseline-lost');
              if (batch.decision.all && keptUnreviewed === undefined) throw fail('a batch rejected entirely names the edits it kept, with --kept-unreviewed-file (an empty file when none)', 'needs-kept');
              kept = batch.decision.all ? keptUnreviewed.slice(0, BATCH_PATHS_MAX) : [];
            } else {
              const touched = stepPaths(c.top, steps);
              // A path the record cannot name, a staged edit or more paths
              // than the record holds (`hold`) is never waived by a by-hand
              // report: the owner renames, unstages or splits first. A plan
              // that cannot be trusted at all (`untrusted`) is never applied:
              // a rejected row that changed what git ignores or how it reads
              // a file (planned at all, it would read under the row's
              // attributes), or a file the plan would delete as a row's new
              // one that is older than the batch (an ignored file the row
              // uncovered, as through .git/info/exclude).
              const unnamed = (path) => !isRepoPath(path) || path.includes('�');
              const ruled = touched.filter((path) => /(^|\/)\.git(ignore|attributes)$/.test(path))
                .map((path) => ({ path, why: 'a rejected row changed which files git sees or how it reads them, so no other path\'s owner is proved', untrusted: true }));
              let writes = [];
              let conflicts = [...ruled];
              if (ruled.length === 0 && batch.planned !== undefined) {
                // Interrupted after its plan was recorded: completed from it.
                ({ writes, conflicts } = resumePlan(c.top, batch.planned.from_tree, batch.planned.to_tree));
              } else if (ruled.length === 0) {
                ({ writes, conflicts } = planRollback(c.top, steps, { pathsMax: BATCH_PATHS_MAX }));
              }
              const begun = Date.parse(batch.begun_at);
              const moved = writes.some((w) => w.content === null) ? movedPaths(c.top, steps) : new Set();
              // A resumed plan's conflict names the rows too.
              const rowsOf = rowsByPath(c.top, steps);
              for (const x of conflicts) if (x.rows === undefined && rowsOf.has(x.path)) x.rows = rowsOf.get(x.path);
              // Every path a rejected row changed, written or not: a staged
              // edit there is not shown to be the row's, nor to be gone.
              const staged = stagedAmong(c.top, c.head, touched);
              conflicts = [
                ...conflicts,
                ...(touched.length > BATCH_PATHS_MAX ? [{ path: touched[BATCH_PATHS_MAX], why: `the rows rejected changed more than ${BATCH_PATHS_MAX} paths`, hold: true }] : []),
                ...touched.filter(unnamed).map((path) => ({ path: JSON.stringify(path), why: 'a path the record cannot hold (a control character, or a name that is not UTF-8)', hold: true })),
                ...writes.filter((w) => w.content === null && !moved.has(w.path) && changedBefore(c.top, w.path, begun)).map((w) => ({ path: w.path, why: 'the rollback would delete it as a rejected row\'s new file, but it is older than the batch: a file the row uncovered, not one it made', untrusted: true })),
                ...staged.map((path) => ({ path, why: 'its staged content differs from HEAD: the staged edit is not shown to be the row\'s; unstage it first', hold: true })),
              ];
              const reconcile = () => {
                reverted = touched;
                // A path left as HEAD has it carries no change: its manifest
                // entries go (a change kept elsewhere in it, or made before the
                // batch, keeps them).
                const leftAsHead = new Set(reverted.filter((pp) => sameAsCommit(c.top, c.head, pp)));
                const entries = Array.isArray(frontmatter.commit_manifest) ? frontmatter.commit_manifest : [];
                const keptEntries = entries.filter((e) => !(e && typeof e === 'object' && leftAsHead.has(e.path)));
                for (const e of entries) if (e && typeof e === 'object' && leftAsHead.has(e.path) && !removed.includes(e.path)) removed.push(e.path);
                if (keptEntries.length !== entries.length) manifest = keptEntries;
              };
              // For a batch rejected entirely, every path the tree `tree`
              // changes from the baseline is kept unreviewed, so each must be
              // one the record can hold.
              const keepFrom = (tree, rawPaths) => {
                const keeps = keptPaths(c.top, batch.baseline.tree, tree, rawPaths);
                kept = keeps.slice(0, BATCH_PATHS_MAX);
                return keeps.filter(unnamed).map((path) => ({ path: JSON.stringify(path), why: 'an edit the rollback keeps unreviewed is at a path the record cannot hold (a control character, or a name that is not UTF-8); rename it', hold: true }));
              };
              const refuse = (list) => {
                const all = list.some((x) => x.untrusted);
                const scope = all
                  ? `restore every path the rejected rows ${batch.decision.rejected.join(', ')} changed by hand (${touched.slice(0, 20).join(', ')}${touched.length > 20 ? ', …' : ''}), keeping every other edit`
                  : `restore the rejected rows ${batch.decision.rejected.join(', ')} by hand where it refused, keeping every other edit`;
                return fail(`the rollback of batch ${batch.id} would touch an edit whose owner cannot be proved; nothing was written and the batch stays pending, its decision recorded (resolve each and run the rollback again, or ${scope}, and report it with --restored true):\n${list.map((x) => `  - ${x.path}: ${x.why}${x.rows ? ` (row ${x.rows.join(', ')})` : ''}`).join('\n')}`, 'rollback-conflict');
              };
              if (restored === true) {
                // The owner's agent restored by hand what the rollback could
                // not prove: accepted only where it refused, never for a held
                // path. The writes the rollback can still prove are made; none
                // from a plan that cannot be trusted.
                if (conflicts.length === 0) throw fail(`batch ${batch.id} rolls back without help: run the rollback without --restored`, 'not-refused');
                const held = conflicts.filter((x) => x.hold);
                if (held.length > 0) throw refuse(held);
                if (conflicts.some((x) => x.untrusted)) writes = [];
                conflicts = [];
              }
              // The working tree the writes leave, read before any of them.
              const trees = conflicts.length === 0 && writes.length > 0 ? planTrees(c.top, c.tree, writes) : null;
              if (conflicts.length === 0 && batch.decision.all) {
                conflicts.push(...keepFrom(trees?.toTree ?? c.tree, trees ? new Set(writes.map((w) => w.path)) : new Set()));
              }
              if (conflicts.length > 0) throw refuse(conflicts);
              // The plan, recorded before the first write, so a rerun after an
              // interruption completes from it.
              if (batch.planned === undefined && writes.length > 0) {
                const planned = recordRollbackPlan(raw, { passId, now: nowIso, fromTree: trees.fromTree, toTree: trees.toTree });
                frontmatter[REFINE_RUNS_KEY] = planned.raw;
                frontmatter.updated_at = nowIso;
                await writeWorkflow(workflowPath, frontmatter, body, ownership);
              }
              applyWrites(c.top, writes);
              reconcile();
            }
          } else {
            if (restored !== true) throw fail(`batch ${batch.id} has an agent-copy baseline: restore the rejected rows (${batch.decision.rejected.join(', ')}) from your copy, keeping every other edit, then report it with --restored true`, 'not-restored');
            if (batch.decision.all && keptUnreviewed === undefined) throw fail('a batch rejected entirely names the edits it kept, with --kept-unreviewed-file (an empty file when none)', 'needs-kept');
            kept = batch.decision.all ? keptUnreviewed.slice(0, BATCH_PATHS_MAX) : [];
          }
          out = finishRollback(frontmatter[REFINE_RUNS_KEY], { passId, now: nowIso, reverted, keptUnreviewed: kept, manifestRemoved: removed, withdrawnTargets: withdrawn, afterAttempt });
        }
      }
    } catch (err) {
      if (err instanceof RefineRunError) throw new Error(`refine-batch ${action}: ${err.message}`);
      throw err;
    }
    const { raw: written, changed, ...result } = out;
    if (ledgerWrite !== null) {
      await markBeside(workflowPath, ownership);
      await writeReviewLedger(ledgerWrite.paths, ledgerWrite.ledger, ownership);
    }
    if (changed) {
      frontmatter[REFINE_RUNS_KEY] = written;
      if (manifest !== null) frontmatter.commit_manifest = manifest;
      frontmatter.updated_at = nowIso;
      await writeWorkflow(workflowPath, frontmatter, body, ownership);
    }
    return { action, changed, ...result };
  }, { env, host: writerHost, writer: LANE_WRITERS.plain });
}

/** A row file: `{id, depends_on?}` as JSON, the row's finding id and the earlier rows it builds on. */
export function readRowFile(path) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`--row-file: cannot read ${path} as JSON (${err.code ?? err.message}); nothing was written`);
  }
  const deps = parsed?.depends_on ?? [];
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).some((k) => k !== 'id' && k !== 'depends_on')
    || !isBatchRowId(parsed.id) || !Array.isArray(deps) || !deps.every(isBatchRowId)) {
    throw new Error(`--row-file: ${path} is not {"id": "<finding id>", "depends_on": ["<earlier row id>", ...]}; nothing was written`);
  }
  return { id: parsed.id, dependsOn: deps };
}

/** A list file: one entry a line, blank lines skipped; each checked by `valid`. */
export function readListFile(path, flag, valid, what) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`${flag}: cannot read ${path} (${err.code ?? err.message}); nothing was written`);
  }
  const items = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  const bad = items.find((x) => !valid(x));
  if (bad !== undefined) throw new Error(`${flag}: ${JSON.stringify(bad)} in ${path} is not ${what}; nothing was written`);
  return [...new Set(items)];
}

// ---------------------------------------------------------------------------
// ADR-0073 Decision 5, items 1, 4 and 5 (implementation note of 2026-12-11) —
// the closing Known limits section of a document deliverable: its writer, its
// reader and the read-only evidence slice S8's refine-cap clear reads
// (lib/known-limits.mjs holds the section's form and the record's rules).

// The checkout a document is written in: the workflow's own recorded
// repo_root, the top of a git checkout of the workflow's repository (one git
// common dir) on the workflow's branch, or, with no git, that root alone.
function knownLimitsRoot(repoRoot, workflowPath, frontmatter) {
  if (typeof repoRoot !== 'string' || repoRoot === '') throw new Error('--repo-root is needed: the checkout the document is in');
  let real;
  try {
    real = realpathSync(repoRoot);
  } catch (err) {
    throw new Error(`--repo-root ${repoRoot} cannot be resolved (${err.code ?? err.message})`);
  }
  const top = gitOut(real, ['rev-parse', '--show-toplevel'])?.trim();
  if (top) {
    let realTop;
    try { realTop = realpathSync(top); } catch { realTop = top; }
    if (realTop !== real) throw new Error(`--repo-root ${repoRoot} is not the top of its checkout (${realTop})`);
    // Only the line end is cut from git's answer: a directory's name may end
    // in a space.
    const common = (dir) => {
      const out = gitOut(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])?.replace(/\r?\n$/, '');
      if (!out) return null;
      try { return realpathSync(out); } catch { return out; }
    };
    const mine = common(real);
    const theirs = common(dirname(workflowPath));
    if (mine === null || theirs === null || mine !== theirs) {
      throw new Error(`the checkout ${real} is not a checkout of the repository that holds ${workflowPath}: a document is written from the workflow's own checkout`);
    }
    const branch = currentBranch(real);
    if (branch !== frontmatter.git_baseline?.branch) {
      throw new Error(`the checkout ${real} is on ${JSON.stringify(branch ?? '')}, not the workflow's branch ${JSON.stringify(frontmatter.git_baseline?.branch ?? '')}`);
    }
    // The checkout the workflow recorded itself in, not merely one on its
    // branch: a worktree forced onto the branch (`git worktree add --force`)
    // shares the repository and the branch, and tells nothing of this one.
    let recorded = null;
    try { recorded = realpathSync(frontmatter.repo_root); } catch { /* compared below */ }
    if (recorded !== real) {
      throw new Error(`the checkout ${real} is not the workflow's own checkout (${frontmatter.repo_root}): a document is written from the checkout the workflow records; a checkout moved since is written from again once it is back at that path (a write left pending there is completed then)`);
    }
    // git's own directories, wherever they lie (`--separate-git-dir` can put
    // one inside the checkout under any name): no document is written there.
    const gitDirs = [mine];
    const own = gitOut(real, ['rev-parse', '--absolute-git-dir'])?.replace(/\r?\n$/, '');
    if (own) {
      try { gitDirs.push(realpathSync(own)); } catch { gitDirs.push(own); }
    }
    return { top: real, git: true, gitDirs };
  }
  let recorded = null;
  try { recorded = realpathSync(frontmatter.repo_root); } catch { /* compared below */ }
  if (recorded !== real) throw new Error(`${real} is no git checkout and not the workflow's recorded repo_root (${frontmatter.repo_root}): a document outside git is written in the workflow's own root`);
  return { top: real, git: false };
}

// The document file: a regular file inside the root, reached through no
// symbolic link, outside the state homes and git's own directory.
function knownLimitsTarget(root, path) {
  if (!isRepoPath(path)) throw new Error(`${JSON.stringify(path)} is not a repository-relative path`);
  // Compared case-folded: on a case-insensitive file system `.GIT` is `.git`.
  const segs = path.toLowerCase().split('/');
  if (segs[0] === '.git' || segs[0] === '.agentic-plugins' || (segs[0] === '.claude' && /^agentic-/.test(segs[1] ?? ''))) {
    throw new Error(`${path} is in git's directory or a state home, not a deliverable`);
  }
  const abs = join(root.top, path);
  // An error carries its code (`readCode`): a replay withdraws a write only
  // where the document is gone (ENOENT, ENOTDIR) or positively no file it
  // made, never where it cannot be read for now (EACCES on a directory, EIO).
  let st;
  try {
    st = lstatSync(abs);
  } catch (err) {
    throw Object.assign(new Error(`${path} cannot be read (${err.code ?? err.message}): the document must exist before its limits are written`), { readCode: err.code ?? null });
  }
  if (!st.isFile()) throw new Error(`${path} is not a regular file (a symbolic link, a directory or a special file)`);
  let real;
  try { real = realpathSync(abs); } catch (err) { throw Object.assign(new Error(`${path} cannot be resolved (${err.code ?? err.message})`), { readCode: err.code ?? null }); }
  if (real !== abs) throw new Error(`${path} is reached through a symbolic link (it resolves to ${real})`);
  if (knownLimitsInGitDir(real, root.gitDirs ?? [])) {
    throw new Error(`${path} is in git's directory or a state home, not a deliverable`);
  }
  return { abs, path, mode: st.mode & 0o7777, ino: st.ino, dev: st.dev };
}

/**
 * Whether the file at `real` (a resolved path) lies in one of git's
 * directories `gitDirs`: as spelled, or where a directory on its path is one
 * of them by identity (the same device and inode). The identity, not the
 * spelling, decides: on a case- or normalization-insensitive file system a
 * separate git dir `meta` is reached as `META` (or in another Unicode
 * normalization) too, while on one that keeps them it is another directory.
 * A git dir that does not exist holds nothing, and one whose file system
 * reports no inode (0) can be compared by spelling only. A directory on the
 * path, or a git dir, that cannot be compared for now (EACCES, EIO) throws
 * with its code (`readCode`), as the document's own read does: a write is
 * refused, and an interrupted one stays pending, never withdrawn. Inodes are
 * compared whole (`bigint`): a number above 2^53 would round. `stat` is a
 * seam for a test.
 */
export function knownLimitsInGitDir(real, gitDirs, stat = statSync) {
  if (gitDirs.some((d) => real === d || real.startsWith(d + pathSep))) return true;
  const uncomparable = (p, err) => Object.assign(
    new Error(`${p} cannot be compared with git's directories (${err?.code ?? err?.message})`),
    { readCode: typeof err?.code === 'string' ? err.code : 'EUNKNOWN' },
  );
  const own = [];
  for (const d of gitDirs) {
    let s;
    try {
      s = stat(d, { bigint: true });
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') continue;
      throw uncomparable(d, err);
    }
    if (BigInt(s.ino) !== 0n) own.push(`${s.dev}:${s.ino}`);
  }
  if (own.length === 0) return false;
  for (let dir = dirname(real); ; dir = dirname(dir)) {
    let s;
    try {
      s = stat(dir, { bigint: true });
    } catch (err) {
      throw uncomparable(dir, err);
    }
    if (own.includes(`${s.dev}:${s.ino}`)) return true;
    if (dirname(dir) === dir) return false;
  }
}

// `ignoreBOM`: a leading U+FEFF stays in the text, so the text is the file's
// bytes exactly (lib/known-limits.mjs refuses a document that opens with one).
const KNOWN_LIMITS_UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function decodeDocumentText(bytes, path) {
  try {
    return KNOWN_LIMITS_UTF8.decode(bytes);
  } catch (err) {
    throw new Error(`${path} is not UTF-8 text (${err.code ?? err.message})`);
  }
}

function readDocumentText(abs, path) {
  let bytes;
  try {
    bytes = readFileSync(abs);
  } catch (err) {
    throw Object.assign(new Error(`${path} cannot be read (${err.code ?? err.message})`), { readCode: err.code ?? null });
  }
  return decodeDocumentText(bytes, path);
}

// The temporary file a write of `opId` replaces `target` from.
const knownLimitsTmp = (abs, opId) => join(dirname(abs), `.${basename(abs)}.${opId}.tmp`);

class KnownLimitsConcurrentEdit extends Error {}

// Replace the document with `after` in one rename, its mode kept, once the
// file is still `before` (the same file, the same bytes, the same mode): an
// edit made before that check is never overwritten. One made in the instant
// between the check and the rename is (no lock the writer takes binds an
// editor), and the rename gives the path a new inode, so a hard link to the
// old one keeps the old text.
async function replaceDocument(target, before, after, opId, hooks = {}) {
  const tmp = knownLimitsTmp(target.abs, opId);
  await unlink(tmp).catch((err) => { if (err?.code !== 'ENOENT') throw err; });
  const fh = await open(tmp, 'wx', target.mode);
  // From here on the temporary file is this write's: any failure removes it,
  // one while it is written (a full disk, a size limit) included.
  try {
    try {
      if (hooks.afterTmpOpen) await hooks.afterTmpOpen();
      await fh.writeFile(after, 'utf8');
      await fh.chmod(target.mode);
      await fh.sync();
    } finally {
      await fh.close();
    }
    if (hooks.beforeRename) await hooks.beforeRename();
    let st;
    try { st = lstatSync(target.abs); } catch { st = null; }
    if (st === null || !st.isFile() || st.ino !== target.ino || st.dev !== target.dev || (st.mode & 0o7777) !== target.mode
      || !readFileSync(target.abs).equals(Buffer.from(before, 'utf8'))) {
      throw new KnownLimitsConcurrentEdit(`${target.path} changed after it was read (an edit beside this write)`);
    }
    await rename(tmp, target.abs);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

// The frontmatter a known-limits write leaves stays within what an entry
// brief reads, less a claim's room (assertDetailFrontmatterBound's bound).
class KnownLimitsBoundError extends Error {}

// The room a preflight keeps below the bound for what the workflow write
// itself adds beside the record (the revision's digits, a stamp of the
// handoff), which it does not model byte for byte.
const KNOWN_LIMITS_PREFLIGHT_ROOM = 1024;
// Measured as the file will hold it (assertDetailFrontmatterBound's measure):
// the handoff generation stamped as assembleWorkflowFile stamps it, and the
// line end after the closing `---`.
function assertKnownLimitsBound(frontmatter, room = 0) {
  const fm = structuredClone(frontmatter);
  // structuredClone drops Symbol keys: the keys a later release added, which
  // the write carries back, are measured too (ADR-0073, implementation note
  // of 2026-12-13).
  if (frontmatter[FORWARD_COMPAT_UNKNOWNS] !== undefined) fm[FORWARD_COMPAT_UNKNOWNS] = structuredClone(frontmatter[FORWARD_COMPAT_UNKNOWNS]);
  stampHandoff(fm);
  const bytes = Buffer.byteLength(serializeFrontmatter(fm), 'utf8') + 1;
  const bound = FRONTMATTER_READ_MAX_BYTES - DOCUMENT_MAX_BYTES - room;
  if (bytes > bound) throw new KnownLimitsBoundError(`the known-limits record would carry the frontmatter past ${bound} bytes (an entry brief reads ${FRONTMATTER_READ_MAX_BYTES}, less a claim's room)`);
}

// The accepted entries of `entries` whose owner resolution this workflow does
// not record (a `### Owner gate resolved: <gate> at <time>` note in `body`).
function unresolvedAccepted(entries, body) {
  const lines = new Set(body.split('\n').map((l) => l.replace(/\r$/, '')));
  return entries.filter((e) => e.accepted === true && !lines.has(`### Owner gate resolved: ${e.gate} at ${e.decision}`));
}

// Remove the temporary file a write of `opId` left beside `path`, when the
// directory it would be in is reached through no symbolic link.
async function dropKnownLimitsTmp(root, path, opId) {
  const abs = join(root.top, path);
  try {
    if (realpathSync(dirname(abs)) !== dirname(abs)) return;
  } catch {
    return;
  }
  await unlink(knownLimitsTmp(abs, opId)).catch(() => {});
}

/**
 * ADR-0073 Decision 5, items 1 and 4 — one write of a document's closing
 * Known limits section (`request`, lib/known-limits.mjs checkRequest: entries
 * upserted by id or by key, ids removed, a label). The operation is recorded
 * pending, the file replaced, then the operation acknowledged; the record of
 * the acknowledgement is sized before the file is touched. A pending
 * operation an interruption left is completed first, from its record: from
 * the text it was made from, in the mode it was made in, it is applied; at the
 * text it writes it is acknowledged; otherwise (a third text, another mode, a
 * document it cannot reach, an acknowledgement past the record's bound) it is
 * withdrawn, the file left as it stands. A withdrawn write's ids stay issued
 * and the keys it bound are let go. The same request again, with the file as
 * that write left it, changes nothing; an entry added again under its key
 * updates its id, so no rerun adds a duplicate. Every accepted entry the
 * section would hold names a resolution of its gate this workflow recorded
 * (`### Owner gate resolved: <gate> at <time>`). Under an autopilot run it is
 * inert: known limits are written at refine's interactive budget (ADR-0073
 * Decision 1, item 6).
 */
export async function writeKnownLimits({ workflowPath, repoRoot, path, request, host = undefined, env = process.env, now = new Date(), hooks = {} }) {
  if (!isRepoPath(path)) throw new Error(`known-limits-write: --path ${JSON.stringify(path)} is not a repository-relative path; nothing was written`);
  let req;
  try {
    req = checkKnownLimitsRequest(request);
  } catch (err) {
    if (err instanceof KnownLimitsError) throw new Error(`known-limits-write: ${err.message}; nothing was written`);
    throw err;
  }
  const writerHost = validHost(host === undefined ? (env.AGENTIC_HOST || 'claude') : host);
  if (autopilotMode({ env, host: writerHost }).active) {
    return { inert: true, reason: `an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}): known limits are written at refine's interactive budget (ADR-0073 Decisions 1 and 5); nothing was written` };
  }
  const requestSha = createHash('sha256').update(JSON.stringify({ path, request: req })).digest('hex');
  return withFileLock(workflowPath, (ownership) => writeKnownLimitsHeld(ownership, { workflowPath, repoRoot, path, req, requestSha, now, hooks }),
    { env, host: writerHost, writer: LANE_WRITERS.plain });
}

// A replay that withdrew the interrupted operation: the record says so, and
// the request that met it was not written.
class KnownLimitsReplayWithdrawn extends Error {}

// A write its caller's guard refused on the text it was about to plan
// against: nothing was recorded or written.
class KnownLimitsGuardRefused extends Error {}

// Why a Known limits write made for refine-cap decision `decisionId` must
// not be made on document `path`, from text `before` to `target` with the
// ids `assigned` (`[{ id, key }]`): null when it may (ADR-0073 Decision 5
// item 1, amendment of 2026-12-13). The decision is a pending deferral of
// that document that still stands (lib/review-scope.mjs
// limitDecisionProblem); every entry it decided is written as decided
// (unaccepted, its severity and statement the decision's), whether the
// write adds it or updates one there; and every accepted entry the section
// holds stays as it is: an owner's entry is never replaced or removed. Judged
// at the write and again before its replay.
async function decisionWriteProblem(workflowPath, frontmatter, body, { decisionId, path, assigned }, before, target) {
  const ledger = await reviewLedgerOrNull(workflowPath, frontmatter);
  if (ledger === null) return 'no-ledger';
  const decision = (ledger.limit_decisions ?? []).find((d) => d.id === decisionId && d.kind === 'defer');
  if (decision === undefined || decision.state !== 'pending' || decision.path !== path) return 'no-pending-decision';
  let was;
  let now;
  try {
    was = documentKnownLimitEntries(before);
    now = documentKnownLimitEntries(target);
  } catch {
    return 'section-unreadable';
  }
  for (const e of was.filter((x) => x.accepted === true)) {
    const kept = now.find((x) => x.id === e.id);
    if (kept === undefined || JSON.stringify(kept) !== JSON.stringify(e)) return 'accepted-entry';
  }
  for (const it of decision.items) {
    const a = assigned.find((x) => x.key === it.key);
    const e = a === undefined ? undefined : now.find((x) => x.id === a.id);
    if (e === undefined || e.accepted === true || e.severity !== it.severity || e.statement !== it.statement) return 'not-as-decided';
  }
  return limitDecisionProblem(ledger, decision, { entries: critiqueEntries(body), runs: decodeRefineRuns(frontmatter[REFINE_RUNS_KEY]), critiques: critiqueEvidence(frontmatter) });
}

// The workflow's critique attempts that closed with a completed synthesis,
// `{ id, began, completed }` in their record's order, `completed` the time
// the closed attempt was recorded: the evidence a refine-cap decision with no
// settled pass names (lib/review-scope.mjs limitEvidenceProblem). `began` is
// null for a record that names no registration time: the feeding critique is
// chosen by its completion alone (verify #4). Null when the record cannot be
// read.
function critiqueEvidence(frontmatter) {
  const review = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]);
  if (review.state !== 'ok' && review.state !== 'absent') return null;
  return (review.doc?.attempts ?? [])
    .filter((a) => a?.phase === 'critique' && CRITIQUE_REVIEW_TYPES.has(a?.type) && completedSynthesis(a) && typeof a.recorded_at === 'string')
    .map((a) => ({ id: a.id, began: attemptBegan(a), completed: a.recorded_at }));
}

// The workflow's review ledger as it stands, or null when there is none or it
// cannot be read: a removal it decided is then no longer held by anything.
async function reviewLedgerOrNull(workflowPath, frontmatter) {
  const paths = reviewLedgerPaths(workflowPath, frontmatter.workflow_id);
  if (!paths) return null;
  try {
    return await readReviewLedger(paths, frontmatter.workflow_id);
  } catch (err) {
    if (err instanceof ReviewScopeError) return null;
    throw err;
  }
}

/**
 * The core of writeKnownLimits, under the workflow's lock its caller holds
 * (`ownership`): a call nested in another writer's lock (the reconcile)
 * cannot take it again. `req` null is a replay only: an interrupted operation
 * is completed or withdrawn, nothing else is written, and a withdrawal is
 * reported rather than thrown. `opId` names the new operation (a ledger
 * decision recorded it first). `guard`, given the text the write is about to
 * plan against, returns null to go on, or why not: the write is then refused
 * (KnownLimitsGuardRefused) with nothing recorded or written. `limitRemoval`,
 * the reconcile's own, names the review ledger's removal decision the write
 * makes: recorded on the operation, it binds its replay to that decision.
 */
async function writeKnownLimitsHeld(ownership, { workflowPath, repoRoot, path = null, req = null, requestSha = null, now = new Date(), hooks = {}, opId: givenOpId = null, guard = null, limitRemoval = null }) {
  {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    // The run a write is bound to is read before any document is touched: a
    // record that is not its encoder's text is no "no run", so the write
    // would be bound to none (only an absent record is).
    const runRecord = decodeRefineRunsStrict(frontmatter[REFINE_RUNS_KEY]);
    if (runRecord.state !== 'ok' && runRecord.state !== 'absent') {
      throw new Error(`known-limits-write: the refine-run record cannot be read (${runRecord.diagnostic}), so the run this write is bound to is unknown; nothing was written`);
    }
    const decoded = decodeKnownLimits(frontmatter[KNOWN_LIMITS_KEY]);
    if (decoded.state !== 'ok' && decoded.state !== 'absent') {
      throw new Error(`known-limits-write: the known-limits record cannot be read (${decoded.diagnostic}), and is never overwritten; nothing was written`);
    }
    let doc = decoded.doc;
    const nowIso = isoUtc(now);
    const replayed = [];
    const stop = (message) => new Error(`known-limits-write: ${message}${replayed.length > 0 ? ` (the interrupted operation ${replayed[0].id} on ${replayed[0].path} was completed first)` : '; nothing was written'}`);
    // The frontmatter with `next` as its record, checked against its bound as
    // it will be written `writes` workflow writes from now: each moves the
    // revision on by one, which can add a digit. A preflight (made before the
    // file is replaced) keeps room below the bound for the rest of what a
    // workflow write adds. Past the bound, the oldest applied operations are
    // dropped from the record, as past its own bounds (never a pending one,
    // nor `keep`, the one a write is about to acknowledge), until it fits.
    const fitted = (next, writes = 1, preflight = false, keep = null) => {
      const revision = projectRevision(frontmatter) + writes;
      if (!Number.isSafeInteger(revision)) throw new KnownLimitsBoundError(`the workflow's revision cannot move on ${writes} more time(s)`);
      let rec = next;
      for (;;) {
        const fm = { ...frontmatter, [KNOWN_LIMITS_KEY]: encodeKnownLimits(rec, { keep }), updated_at: nowIso };
        try {
          assertKnownLimitsBound({ ...fm, [REVISION_KEY]: revision }, preflight ? KNOWN_LIMITS_PREFLIGHT_ROOM : 0);
          return fm;
        } catch (err) {
          if (!(err instanceof KnownLimitsBoundError)) throw err;
          const i = rec.ops.findIndex((o) => o.state === 'applied' && o.id !== keep);
          if (i < 0) throw err;
          rec = structuredClone(rec);
          rec.ops.splice(i, 1);
          rec.dropped = (rec.dropped ?? 0) + 1;
        }
      }
    };
    // The accepted entries of a document text whose owner resolution this
    // workflow does not record (none for a text the module cannot read: its
    // writer refuses it on its own).
    const unresolvedIn = (text) => {
      let entries;
      try {
        entries = documentKnownLimitEntries(text);
      } catch {
        return [];
      }
      return unresolvedAccepted(entries, body);
    };
    const persist = async (next, keep = null) => {
      const fm = fitted(next, 1, false, keep);
      await writeWorkflow(workflowPath, fm, body, ownership);
      Object.assign(frontmatter, fm);
      doc = decodeKnownLimits(frontmatter[KNOWN_LIMITS_KEY]).doc;
    };
    // An operation an interruption left pending is completed before anything
    // else: from its record, never from the request. A replay with none
    // reads no checkout.
    const pending = doc.ops.find((o) => o.state === 'pending');
    if (req === null && pending === undefined) return { replayed };
    let root;
    try {
      root = knownLimitsRoot(repoRoot, workflowPath, frontmatter);
    } catch (err) {
      throw stop(err.message);
    }
    if (pending !== undefined) {
      // Withdrawn, the record keeps the path's issued count (its ids stay
      // issued, so none is reused), lets go of the keys it bound (but for one
      // whose whole entry the file's closing section holds as the write made
      // it) and forgets the operation: the file is as it stands.
      // `current`, the text the file holds now: only the withdrawal of a file
      // in the third state passes it; every other one lets go of every binding
      // (lib/known-limits.mjs recordWithdrawn).
      const withdraw = async (why, current = null) => {
        await dropKnownLimitsTmp(root, pending.path, pending.id);
        try {
          await persist(recordKnownLimitsWithdrawn(doc, { opId: pending.id, current }));
        } catch (err) {
          return stop(`the interrupted operation ${pending.id} on ${pending.path} could not be withdrawn (${err.message})`);
        }
        return new KnownLimitsReplayWithdrawn(`known-limits-write: the operation ${pending.id} on ${pending.path} was interrupted, and ${why}: it is withdrawn (its ids stay issued) and the file left as it stands; this request was not written, write again`);
      };
      let t;
      let cur;
      try {
        t = knownLimitsTarget(root, pending.path);
        cur = readDocumentText(t.abs, pending.path);
      } catch (err) {
        // A file there that cannot be read for now (its permissions) may hold
        // the write: withdrawn, its keys would be let go while the section
        // holds its entries. Gone, not a regular file, reached through a link
        // or not text it is no file the write made.
        if (typeof err.readCode === 'string' && !['ENOENT', 'ENOTDIR'].includes(err.readCode)) {
          throw stop(`the interrupted operation ${pending.id} on ${pending.path} cannot be completed while its document cannot be read (${err.message}); make it readable, then write again: the record is left pending`);
        }
        throw await withdraw(`its document cannot be reached now (${err.message})`);
      }
      // `written`: the file closes on the section the write made, with an edit
      // above it since; the write is in the file, so it is acknowledged, not
      // withdrawn (its keys stay bound to the entries the section holds).
      const where = pendingStateOf(pending, cur);
      if (where === 'third') {
        throw await withdraw('the file is now neither the text it was made from nor the text it writes, nor closes on the section it writes (an edit since?)', cur);
      }
      if (where === 'before' && t.mode !== pending.mode) {
        throw await withdraw(`the file's mode changed since it was recorded (${pending.mode.toString(8)} to ${t.mode.toString(8)})`);
      }
      // A removal the review ledger decided (the reconcile's, which names its
      // decision in `limit_removal`; never one inferred from the operation's
      // shape), not yet made, is made only while that decision stands: a
      // ledger replaced, or a critique closed since, has judged again, and the
      // entry stays (ADR-0073 Decision 5 item 1, amendment of 2026-12-13). One
      // the file holds is acknowledged; any other removal replays as recorded.
      if (where === 'before' && pending.limit_removal !== undefined
        && !limitRemovalStands(await reviewLedgerOrNull(workflowPath, frontmatter), pending.id, critiqueEntries(body))) {
        throw await withdraw('its removal was a review ledger decision that no longer stands (the ledger was replaced, or a critique opened, ran or closed, since)');
      }
      let target_ = cur;
      if (where !== 'written') {
        try {
          target_ = where === 'before' ? pendingTargetOf(pending, cur) : cur;
          const prev = where === 'before' ? cur : cur.slice(0, pending.cut) + pending.from_region;
          const why = proveKnownLimitsOperation(prev, target_, pending);
          if (why !== null) throw new Error(why);
        } catch (err) {
          throw stop(`the interrupted operation ${pending.id} on ${pending.path} does not prove against its record (${err.message}); the record is left as it is`);
        }
      }
      // Not yet made, it is made only while every accepted entry it writes
      // still cites a resolution the workflow records, and, written for a
      // refine-cap decision, while that decision stands and every assignment
      // it makes is still as decided (decisionWriteProblem).
      if (where === 'before') {
        if (pending.limit_decision !== undefined) {
          const problem = await decisionWriteProblem(workflowPath, frontmatter, body, { decisionId: pending.limit_decision, path: pending.path, assigned: pending.assigned }, cur, target_);
          if (problem !== null) {
            throw await withdraw(`it writes the limits of refine-cap decision ${pending.limit_decision}, which no longer stands (${problem})`);
          }
        }
        const unresolved = unresolvedIn(target_);
        if (unresolved.length > 0) {
          throw await withdraw(`${unresolved[0].id} is accepted at the owner's resolution of ${unresolved[0].gate} at ${unresolved[0].decision}, which this workflow no longer records`);
        }
      }
      // The room a preflight keeps is for a file not yet replaced: one the
      // write already reached is acknowledged by this one workflow write.
      let acknowledged;
      try {
        acknowledged = recordKnownLimitsApplied(doc, { opId: pending.id, now: nowIso });
        fitted(acknowledged, 1, where === 'before', pending.id);
      } catch (err) {
        if (!(err instanceof KnownLimitsBoundError || err instanceof KnownLimitsError)) throw err;
        // Made already, the write is in the file: withdrawn, its keys would
        // be let go while the section holds its entries. It stays pending
        // until the record has room.
        if (where !== 'before') {
          throw stop(`the interrupted operation ${pending.id} on ${pending.path} is in the file, but its acknowledgement cannot be recorded (${err.message}); make room in the workflow's frontmatter, then write again: the record is left pending`);
        }
        throw await withdraw(`its acknowledgement cannot be recorded (${err.message})`);
      }
      if (where === 'before') {
        try {
          await replaceDocument(t, cur, target_, pending.id, hooks);
        } catch (err) {
          // The file is as it was (the rename is the last step, and a failed
          // one moves nothing): a write that cannot be made now is withdrawn,
          // so it holds back no other write.
          throw await withdraw(err instanceof KnownLimitsConcurrentEdit ? err.message : `it could not be completed (${err.message})`);
        }
      }
      await persist(acknowledged, pending.id);
      replayed.push({ id: pending.id, path: pending.path, from: where });
    }
    if (req === null) return { replayed };
    const view = (extra) => ({ path, replayed, ...extra });
    let target;
    let before;
    try {
      target = knownLimitsTarget(root, path);
      before = readDocumentText(target.abs, path);
    } catch (err) {
      throw stop(err.message);
    }
    if (guard !== null) {
      const why = guard(before);
      if (why !== null) throw new KnownLimitsGuardRefused(`known-limits-write: ${why}; nothing was written`);
    }
    // The same request again, the file as its write left it: done already,
    // while every accepted entry there still cites a recorded resolution.
    const last = [...doc.ops].reverse().find((o) => o.path === path);
    if (last !== undefined && last.request_sha256 === requestSha && last.state === 'applied' && knownLimitsSha(before) === last.to_sha256
      && unresolvedIn(before).length === 0) {
      return view({ changed: false, already: true, op: last.id, assigned: last.assigned, removed: last.removed });
    }
    const mark = doc.paths[path];
    let plan;
    try {
      plan = planKnownLimitsWrite(before, req, mark ?? { issued: 0, keys: {} });
    } catch (err) {
      if (err instanceof KnownLimitsError) throw stop(err.message);
      throw err;
    }
    // Every accepted entry the section would hold, the ones it holds already
    // included, cites the owner's recorded resolution of its gate.
    const unresolved = unresolvedAccepted(plan.entries, body);
    if (unresolved.length > 0) {
      const e = unresolved[0];
      throw stop(`${e.id} is accepted at the owner's resolution of ${e.gate} at ${e.decision}, which this workflow does not record (a "### Owner gate resolved: ${e.gate} at ${e.decision}" note): record it, or remove the entry`);
    }
    // Made for a refine-cap decision: the decision's own write, as decided.
    const limitDecision = req.limit_decision ?? null;
    if (limitDecision !== null) {
      const problem = await decisionWriteProblem(workflowPath, frontmatter, body, { decisionId: limitDecision, path, assigned: plan.assigned }, before, plan.target);
      if (problem === 'no-pending-decision' || problem === 'no-ledger') throw stop(`${path} has no pending refine-cap decision ${limitDecision} in this workflow's review ledger (${problem})`);
      if (problem === 'accepted-entry') throw stop(`the write for decision ${limitDecision} would replace or remove an entry accepted at an owner gate`);
      if (problem === 'not-as-decided') throw stop(`the write holds the entries not as decision ${limitDecision} decided it (each unaccepted, its severity and statement the decision's)`);
      if (problem !== null) throw stop(`decision ${limitDecision} no longer stands (${problem})`);
    }
    // The refine run the write is made in: the open one, when there is one.
    // Read as the commit's admission reads it (only the encoder's text);
    // one that cannot be read was refused above.
    const runs = runRecord;
    const lastRun = runs.state === 'ok' ? runs.doc.runs.at(-1) : undefined;
    const run = lastRun?.state === 'open' ? lastRun.id : null;
    const opId = givenOpId ?? newKnownLimitsOpId(nowIso, randomBytes(3).toString('hex'));
    if (plan.unchanged) {
      // The bytes stay, but a key bound to an id (a ledger finding to its
      // K-<n>) is kept: a later upsert by that key alone finds the entry. The
      // binding is an operation of its own, recorded applied at once (the
      // file is not replaced): its id is the evidence review-limits-defer
      // takes, and the same request again returns it.
      // A write for a refine-cap decision is recorded whatever it binds: its
      // operation, carrying the decision's id, is what applies it.
      const nextMark = { issued: plan.issued, keys: plan.keys };
      if (JSON.stringify(nextMark) === JSON.stringify(mark ?? { issued: 0, keys: {} }) && limitDecision === null) {
        return view({ changed: false, already: false, assigned: plan.assigned, removed: plan.removed });
      }
      try {
        const bound = recordKnownLimitsApplied(recordKnownLimitsPending(doc, { opId, path, run, requestSha, plan, before, mode: target.mode, now: nowIso, limitDecision, limitRemoval }), { opId, now: nowIso });
        await persist(bound, opId);
      } catch (err) {
        if (err instanceof KnownLimitsError || err instanceof KnownLimitsBoundError) throw stop(err.message);
        throw err;
      }
      return view({ changed: false, already: false, op: opId, run, assigned: plan.assigned, removed: plan.removed });
    }
    try {
      const recorded = recordKnownLimitsPending(doc, { opId, path, run, requestSha, plan, before, mode: target.mode, now: nowIso, limitDecision, limitRemoval });
      // The acknowledgement must fit as the pending record does, or the file
      // would be replaced with no way to record it.
      fitted(recordKnownLimitsApplied(recorded, { opId, now: nowIso }), 2, true, opId);
      await persist(recorded);
    } catch (err) {
      if (err instanceof KnownLimitsError || err instanceof KnownLimitsBoundError) throw stop(err.message);
      throw err;
    }
    if (hooks.afterRecord) await hooks.afterRecord();
    try {
      await replaceDocument(target, before, plan.target, opId, hooks);
    } catch (err) {
      // The file is as it was (the rename is the last step, and a failed one
      // moves nothing): the write is withdrawn, so it holds back no other.
      try {
        await persist(recordKnownLimitsWithdrawn(doc, { opId }));
      } catch (inner) {
        throw stop(`${target.path} was left as it was (${err.message}), but the write ${opId} could not be withdrawn (${inner.message}): it stays pending, and the next write completes it from the file as it was`);
      }
      throw stop(err instanceof KnownLimitsConcurrentEdit
        ? `${err.message}: the write is withdrawn (its ids stay issued) and the file left as the edit made it`
        : `${target.path} could not be replaced (${err.message}): the write is withdrawn (its ids stay issued) and the file left as it was`);
    }
    if (hooks.afterFileWrite) await hooks.afterFileWrite();
    try {
      await persist(recordKnownLimitsApplied(doc, { opId, now: nowIso }), opId);
    } catch (err) {
      throw new Error(`known-limits-write: ${path} was written, but the write's acknowledgement could not be recorded (${err.message}); the operation ${opId} stays pending, and the next write completes it`);
    }
    return view({
      changed: true, op: opId, run, assigned: plan.assigned, removed: plan.removed, counter: plan.counter,
      entries: plan.entries.map((e) => e.id),
    });
  }
}

// ---------------------------------------------------------------------------
// ADR-0073 Decision 5 item 1 and ADR-0063 *Deferral in the ledger*
// (amendments of 2026-12-13) — the refine-cap resolution as the review
// ledger's third deferral writer: a decision recorded before the document's
// Known limits section is written (review-limits-propose), applied after it
// (review-limits-defer), and the section reconciled with what later critiques
// judged (known-limits-reconcile). Each is inert under an autopilot run, as
// the Known limits writer is.

function limitsInert(env, host, what) {
  const writerHost = validHost(host === undefined ? (env.AGENTIC_HOST || 'claude') : host);
  if (!autopilotMode({ env, host: writerHost }).active) return { inert: false, host: writerHost };
  return { inert: true, host: writerHost, out: { inert: true, reason: `an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}): ${what} runs at refine's interactive budget (ADR-0073 Decisions 1 and 5); nothing was written` } };
}

/**
 * Record a pending limit decision in the workflow's review ledger
 * (proposeLimitDecision): `proposal`, `{ ledger, generation, run, exit,
 * evidence_attempt, pass, items }`, names the ledger it was made on; its
 * evidence is checked against the workflow's refine-run record. Returns
 * the decision and each item's classification; refuses the whole proposal,
 * writing nothing, as the library does.
 */
export async function proposeLimits({ workflowPath, proposal, host = undefined, env = process.env, now = new Date() }) {
  const gate = limitsInert(env, host, 'review-limits-propose');
  if (gate.inert) return gate.out;
  if (proposal === null || typeof proposal !== 'object' || Array.isArray(proposal)) throw new Error('review-limits-propose: the proposal is not an object; nothing was written');
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, paths, entries } = await reviewContext(workflowPath, 'review-limits-propose');
    const ledger = await readReviewLedger(paths, frontmatter.workflow_id);
    if (ledger === null) throw new Error('review-limits-propose: this workflow has no review ledger; nothing was written');
    if (proposal.ledger !== ledger.ledger_id) {
      throw new Error(`review-limits-propose: ledger ${JSON.stringify(proposal.ledger)} is not this workflow's review ledger now (${ledger.ledger_id}); nothing was written`);
    }
    let out;
    try {
      out = proposeLimitDecision(ledger, {
        generation: proposal.generation, run: proposal.run, exit: proposal.exit, evidenceAttempt: proposal.evidence_attempt,
        pass: proposal.pass ?? null, items: proposal.items, entries, runs: decodeRefineRuns(frontmatter[REFINE_RUNS_KEY]), critiques: critiqueEvidence(frontmatter),
      }, isoUtc(now));
    } catch (err) {
      if (err instanceof ReviewScopeError) throw new Error(`review-limits-propose: ${err.message} (${err.reason ?? 'refused'}); nothing was written`);
      throw err;
    }
    if (out.decision !== null && out.already !== true) {
      await markBeside(workflowPath, ownership);
      await writeReviewLedger(paths, out.ledger, ownership);
    }
    return { ledger: ledger.ledger_id, decision: out.decision, classification: out.classification, ...(out.already ? { already: true } : {}) };
  }, { env, host: gate.host, writer: LANE_WRITERS.plain });
}

// The applied operation of `record` that last wrote or removed entry `id` of
// document `path`: the write whose text the entry is (null when the record
// holds none, its operation dropped past the record's bound). An assignment
// that left the entry's text as it was (a binding, or an entry listed
// unchanged beside others) is passed over: the entry's text is an earlier
// write's (M2). An assignment recorded before writes noted it counts as a
// change: the entry is that write's, never a decision's. The one rule every
// reader of an entry's owner takes (#3).
function lastTextOp(record, path, id) {
  return [...record.ops].reverse().find((o) => o.path === path && o.state === 'applied'
    && (o.assigned.some((a) => a.id === id && a.changed !== false) || o.removed.includes(id))) ?? null;
}

// The write recovery judges decision `decision` by: the latest applied write
// of its document that carries its id (C1-F1), or null.
function decisionWriteOp(record, decision) {
  return [...record.ops].reverse().find((o) => o.path === decision.path && o.state === 'applied' && o.limit_decision === decision.id) ?? null;
}

// The entries a refused or withdrawn deferral leaves for its caller to take
// out (C1-F7, m2): those the reconcile would remove once the decision is
// withdrawn, by the same predicate (decisionWritten, then lib/review-scope.mjs
// limitRemovals): each the section (`held`) holds unaccepted whose text a
// write of the decision last changed (a key-only binding, or an entry listed
// unchanged, is an earlier write's) and still reads as written (M3), for a
// key the decision decided under this ledger's id, that nothing in the
// ledger holds (no active limit carries it, no pending decision may still
// write it). Never another write's entry, nor an owner's. `withdrawn`:
// whether the reconcile would withdraw the decision (not on a record it
// cannot read, where it fails and the decision stays pending, holding its
// entries).
function deferralTakeOut(record, held, decision, ledger, heldText, withdrawn = true) {
  if (held === null || decision === null || ledger === null) return [];
  const view = withdrawn ? withdrawLimitDecision(ledger, decision.id, isoUtc(new Date())).ledger : ledger;
  const accepted = held.filter((e) => e.accepted === true).map((e) => e.id);
  const mine = decisionWritten(record, decision.path, held, heldText).filter((c) => c.decision === decision.id && c.intact);
  return limitRemovals(view, decision.path, mine, accepted).map((it) => it.k_id);
}

const sha256Of = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');

// The active refine-cap limits of `ledger` on document `path` (those of
// `findings` only, when given) whose entry the section's entries `held` no
// longer show as decided (C1-F6): gone, or holding another severity or
// statement. `[{ finding, reason }]`, for lapseLimits.
function unheldLimits(ledger, path, held, findings = null) {
  const out = [];
  for (const f of ledger.findings) {
    if (!activeLimit(f) || f.known_limit.path !== path || (findings !== null && !findings.includes(f.id))) continue;
    const e = held.find((x) => x.id === f.known_limit.id);
    if (e === undefined) out.push({ finding: f.id, reason: `${f.known_limit.id} is gone from the Known limits section of ${path}` });
    else if (e.severity !== 'MAJOR' || sha256Of(e.statement) !== f.known_limit.statement_sha256) {
      out.push({ finding: f.id, reason: `${f.known_limit.id} in ${path} no longer holds the severity and statement its decision wrote` });
    }
  }
  return out;
}

/**
 * The deferral of decision `decisionId` by the applied Known limits write
 * `op` (record `record`, the section's entries `held`, null with `heldError`
 * when they cannot be read), judged in memory: `{ refused, code, take_out }`,
 * or `{ outcome, ledger, reason?, deferred, take_out?, lapsed? }`
 * (applyLimitDecision). A pending decision is applied only by its own write:
 * the one that carries its id (C1-F1), made in its refine run, that assigned
 * each decided key the id the record binds it to, and that still carries
 * each entry as the decision wrote it (held, unaccepted, its severity and
 * statement the decision's). An applied one is `already` while its entries
 * show as decided; one whose entry is gone or rewritten lapses (`lapsed`,
 * C1-F6).
 */
function judgeDeferral(args) {
  const { ledger, decisionId, op, record, held, heldText = null, heldError = null, entries, runs, critiques, nowIso, recovery = true } = args;
  const decision = ledger === null ? undefined : (ledger.limit_decisions ?? []).find((d) => d.id === decisionId && d.kind === 'defer');
  // What the caller is told to take out follows what recovery does (#5): a
  // pending decision recovery would apply from its latest write names
  // nothing; otherwise the entries the reconcile would remove.
  const takeOut = (withdrawn, from = ledger) => {
    if (decision === undefined || decision === null) return [];
    const latest = recovery && decision.state === 'pending' ? decisionWriteOp(record, decision) : null;
    if (latest !== null && latest.id !== op.id) {
      const r = judgeDeferral({ ...args, op: latest, recovery: false });
      if (r.refused === undefined && r.outcome !== 'withdrawn') return [];
    }
    return deferralTakeOut(record, held, decision, from, heldText, withdrawn);
  };
  const refuse = (why, code = 'refused') => ({
    refused: why, code, take_out: takeOut(code !== 'runs-unreadable' && code !== 'critiques-unreadable'),
  });
  if (ledger === null) return refuse('this workflow has no review ledger');
  if (decision === undefined) return refuse(`decision ${decisionId} is not in this review ledger (it was replaced since the proposal?)`);
  if (op.path !== decision.path) return refuse(`the operation ${op.id} wrote ${op.path}, the decision ${decision.path}`);
  if (held === null) return refuse(`the section of ${op.path} cannot be read (${heldError})`);
  const pending = decision.state === 'pending';
  if (pending && op.limit_decision !== decision.id) {
    return refuse(op.limit_decision === undefined
      ? `the operation ${op.id} carries no refine-cap decision: it is not the write of decision ${decision.id}`
      : `the operation ${op.id} is the write of decision ${op.limit_decision}, not of decision ${decision.id}`);
  }
  if (pending && op.run !== null && op.run !== decision.run) return refuse(`the operation ${op.id} was made in refine run ${op.run}, the decision in ${decision.run}`);
  const bound = record.paths[op.path]?.keys ?? {};
  for (const it of decision.items) {
    const a = op.assigned.find((x) => x.key === it.key);
    if (a === undefined) return refuse(`the operation ${op.id} is not this decision's: it assigned no id to ${it.key}`);
    if (bound[it.key] !== a.id) return refuse(`${it.key} is bound to ${bound[it.key] ?? 'no id'}, not ${a.id}`);
    if (!pending) continue;
    const e = held.find((x) => x.id === a.id);
    if (e === undefined) return refuse(`the section of ${op.path} does not hold ${a.id}`);
    // No write since `op` changed its text (#3): a later one that listed it
    // unchanged, or `op` binding an entry an earlier write made, is no
    // rewrite.
    const last = lastTextOp(record, op.path, a.id);
    if (last !== null && record.ops.indexOf(last) > record.ops.indexOf(op)) return refuse(`${a.id} was written since by ${last.id}, which carries it now`);
    if (e.accepted === true) return refuse(`${a.id} is accepted at an owner gate in the section: the owner's entry, no refine-cap limit`);
    if (e.severity !== it.severity) return refuse(`${a.id} is ${e.severity} in the section, the decision's limit ${it.severity}`);
    if (e.statement !== it.statement) return refuse(`${a.id}'s statement in the section is not the decision's`);
  }
  let out;
  try {
    out = applyLimitDecision(ledger, decisionId, { assigned: op.assigned, klOp: op.id, entries, runs, critiques }, nowIso);
  } catch (err) {
    if (err instanceof ReviewScopeError) return refuse(`${err.message} (${err.reason ?? 'refused'})`, err.reason ?? 'refused');
    throw err;
  }
  if (out.outcome === 'withdrawn') return { outcome: 'withdrawn', reason: out.reason, ledger: out.ledger, deferred: [], take_out: takeOut(true, out.ledger) };
  if (out.outcome === 'already') {
    const unheld = unheldLimits(ledger, op.path, held, decision.items.map((it) => it.finding));
    if (unheld.length > 0) {
      const lapsed = lapseLimits(ledger, unheld);
      return { outcome: 'lapsed', ledger: lapsed.ledger, deferred: [], lapsed: lapsed.lapsed };
    }
  }
  return { outcome: out.outcome, ledger: out.ledger, deferred: out.deferred };
}

// The section of `path` as it stands: `{ text, entries }`, `{ gone: true }`
// for a document that is not there (nothing of it shows), or `{ error }`.
function readKnownLimitsSection(root, path) {
  let text;
  try {
    text = readDocumentText(knownLimitsTarget(root, path).abs, path);
  } catch (err) {
    if (err.readCode === 'ENOENT' || err.readCode === 'ENOTDIR') return { gone: true, text: null, entries: [] };
    return { error: err.message };
  }
  try {
    return { text, entries: documentKnownLimitEntries(text) };
  } catch (err) {
    return { error: `its Known limits section cannot be read (${err.message})` };
  }
}

// The entries of `path` that a refine-cap decision wrote: each the section
// (`held`, `sectionText` the text holding it) holds whose text was last
// changed by an operation that carried a decision (its `limit_decision`;
// an assignment that left an entry's text as it was is passed over, M2),
// `{ key, k_id, decision, op, intact }` for lib/review-scope.mjs
// limitRemovals (C1-F4, C1-F7). `intact`: the entry still reads as that
// write wrote it (its digest the one recorded, M3); a rewritten one is
// never removed. An entry whose operation the record no longer holds
// (dropped past its bound) is no candidate: it stays (ADR-0073 history,
// known limit).
function decisionWritten(record, path, held, sectionText = null) {
  const out = [];
  for (const e of held) {
    const op = lastTextOp(record, path, e.id);
    if (op === null || op.limit_decision === undefined || op.removed.includes(e.id)) continue;
    const a = op.assigned.find((x) => x.id === e.id);
    if (a === undefined || typeof a.key !== 'string') continue;
    const intact = typeof a.entry_sha256 === 'string' && sectionText !== null && knownLimitEntryDigest(sectionText, e.id) === a.entry_sha256;
    out.push({ key: a.key, k_id: e.id, decision: op.limit_decision, op: op.id, intact });
  }
  return out;
}

/**
 * Apply decision `decisionId` once the Known limits write `opId` that wrote
 * its entries is applied (judgeDeferral). A stale decision is withdrawn
 * (`outcome: 'withdrawn'`, `take_out`: the ids the section holds for it that
 * nothing else carries, which the caller removes or rewrites as accepted); a
 * refusal names them too. Applied already, a limit whose entry the section
 * no longer holds as decided lapses (`outcome: 'lapsed'`).
 */
export async function deferLimits({ workflowPath, repoRoot, decisionId, opId, host = undefined, env = process.env, now = new Date() }) {
  const gate = limitsInert(env, host, 'review-limits-defer');
  if (gate.inert) return gate.out;
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, paths, entries } = await reviewContext(workflowPath, 'review-limits-defer');
    const decoded = decodeKnownLimits(frontmatter[KNOWN_LIMITS_KEY]);
    if (decoded.state !== 'ok') throw new Error(`review-limits-defer: the known-limits record is ${decoded.state}${decoded.diagnostic ? ` (${decoded.diagnostic})` : ''}; nothing was written`);
    const op = decoded.doc.ops.find((o) => o.id === opId);
    if (op === undefined) throw new Error(`review-limits-defer: the known-limits record holds no operation ${opId}; nothing was written`);
    if (op.state !== 'applied') throw new Error(`review-limits-defer: the operation ${opId} is ${op.state}: run known-limits-write again to complete it, then defer; nothing was written`);
    let section;
    try {
      section = readKnownLimitsSection(knownLimitsRoot(repoRoot, workflowPath, frontmatter), op.path);
    } catch (err) {
      section = { error: err.message };
    }
    const ledger = await readReviewLedger(paths, frontmatter.workflow_id);
    const r = judgeDeferral({
      ledger, decisionId, op, record: decoded.doc, held: section.error === undefined ? section.entries : null, heldText: section.text ?? null, heldError: section.error ?? null,
      entries, runs: decodeRefineRuns(frontmatter[REFINE_RUNS_KEY]), critiques: critiqueEvidence(frontmatter), nowIso: isoUtc(now),
    });
    if (r.refused !== undefined) {
      const ids = r.take_out;
      throw new Error(`review-limits-defer: ${r.refused}; nothing was written. ${ids.length === 0
        ? `The section of ${op.path} holds no entry of this write that nothing else carries`
        : `The section of ${op.path} holds ${ids.join(', ')} for this write, carried by nothing else: remove ${ids.length === 1 ? 'it' : 'them'}, or rewrite ${ids.length === 1 ? 'it' : 'them'} as accepted at an owner gate`}`);
    }
    if (r.outcome !== 'already') {
      await markBeside(workflowPath, ownership);
      await writeReviewLedger(paths, r.ledger, ownership);
    }
    if (r.outcome === 'withdrawn') return { outcome: 'withdrawn', reason: r.reason, decision: decisionId, take_out: r.take_out };
    if (r.outcome === 'lapsed') return { outcome: 'lapsed', decision: decisionId, lapsed: r.lapsed };
    return { outcome: r.outcome, decision: decisionId, deferred: r.deferred };
  }, { env, host: gate.host, writer: LANE_WRITERS.plain });
}

// The review ledger a reconcile reads, with the workflow it is read from:
// unreadable, or not the ledger and last closed critique `expect` names (the
// close that runs it), it fails (M1: under an autopilot run too).
async function reconcileLedger(workflowPath, expect) {
  const { frontmatter, paths, entries } = await reviewContext(workflowPath, 'known-limits-reconcile');
  let ledger;
  try {
    ledger = await readReviewLedger(paths, frontmatter.workflow_id);
  } catch (err) {
    if (err instanceof ReviewScopeError) throw new Error(`known-limits-reconcile: the review ledger cannot be read (${err.message}); nothing was reconciled`);
    throw err;
  }
  if (expect !== null) {
    if (ledger === null) throw new Error(`known-limits-reconcile: this workflow has no review ledger now, and the close named ledger ${expect.ledger} (replaced since?); nothing was reconciled`);
    if (ledger.ledger_id !== expect.ledger) throw new Error(`known-limits-reconcile: the review ledger ${ledger.ledger_id} is not the ledger the close named (${expect.ledger}); nothing was reconciled`);
    const last = ledger.generations.filter((g) => g.state === 'closed').at(-1)?.id ?? null;
    if (last !== expect.generation) throw new Error(`known-limits-reconcile: the last closed critique is generation ${last}, not the generation the close named (${expect.generation}); nothing was reconciled`);
  }
  return { frontmatter, paths, entries, ledger };
}

// The removals the section of `path` (read: `{ text, entries }`) calls for:
// the entries a refine-cap decision wrote that `ledger` no longer holds
// (limitRemovals), split into those still as their write wrote them
// (`items`, removed) and those rewritten since (`rewritten`, kept and
// reported, M3).
function removalsOf(ledger, record, path, section) {
  const candidates = decisionWritten(record, path, section.entries, section.text);
  const accepted = section.entries.filter((e) => e.accepted === true).map((e) => e.id);
  const selected = limitRemovals(ledger, path, candidates, accepted);
  const intact = (it) => candidates.some((c) => c.k_id === it.k_id && c.intact);
  return { items: selected.filter(intact), rewritten: selected.filter((it) => !intact(it)) };
}

const rewrittenReason = (path, rewritten) => `${rewritten.map((it) => it.k_id).join(', ')} of ${path} no longer ${rewritten.length === 1 ? 'reads' : 'read'} as the refine-cap decision's write wrote ${rewritten.length === 1 ? 'it' : 'them'} (rewritten since): kept, never removed; take ${rewritten.length === 1 ? 'it' : 'them'} out or keep ${rewritten.length === 1 ? 'it' : 'them'} by hand`;

// The refusal a step that ends a critique's loop under an autopilot run
// meets while the reconcile would stop for the owner (#2): null when
// nothing of the review ledger's known limits is outstanding, lapsed or
// unreadable.
async function knownLimitsGateRefusal({ workflowPath, repoRoot, env }) {
  let found;
  try {
    found = await outstandingLimits({ workflowPath, repoRoot, now: new Date(), expect: null });
  } catch (err) {
    return `known-limits-outstanding: the known limits cannot be judged (${err.message}); run known-limits-reconcile, and the owner reconciles the section interactively`;
  }
  const { outstanding, lapsed, failed } = found;
  if (outstanding.length === 0 && lapsed.length === 0 && failed.length === 0) return null;
  const shown = [
    ...outstanding.map((o) => `${o.k_id} of ${o.path} still shows a refine-cap limit a critique reopened or resolved`),
    ...lapsed.map((l) => `${l.k_id} of ${l.path} no longer shows as its decision wrote it`),
    ...failed.map((f) => `${f.path}: ${f.reason}`),
  ];
  return `known-limits-outstanding: under an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}) the critique does not end while ${shown.join('; ')}; run known-limits-reconcile first: the owner reconciles the section interactively (ADR-0073 Decision 5 item 1)`;
}

// Under an autopilot run, where the reconcile writes nothing, judged as the
// interactive one would, read only (C1-F9, M1): `{ outstanding, lapsed,
// failed }`, the entries of refine-cap limits a critique reopened or
// resolved (or whose pending decision no longer stands) that a section still
// shows, the active limits whose entry no longer shows as decided, and the
// documents that cannot be judged (a section that cannot be read, a decision
// whose evidence cannot be checked, an entry rewritten since). A ledger or
// record that cannot be read, a checkout that cannot be found, or a ledger
// not the one `expect` names fails.
async function outstandingLimits({ workflowPath, repoRoot, now, expect }) {
  const { frontmatter, entries, ledger } = await reconcileLedger(workflowPath, expect);
  const decoded = decodeKnownLimits(frontmatter[KNOWN_LIMITS_KEY]);
  if (decoded.state !== 'ok' && decoded.state !== 'absent') throw new Error(`known-limits-reconcile: the known-limits record is ${decoded.state} (${decoded.diagnostic}); nothing was reconciled`);
  const out = { outstanding: [], lapsed: [], failed: [] };
  if (ledger === null) return out;
  let record = decoded.state === 'ok' ? decoded.doc : { ops: [], paths: {} };
  const root = () => knownLimitsRoot(repoRoot, workflowPath, frontmatter);
  // An interrupted write whose text reached the file is the record's as the
  // interactive replay would acknowledge it, read so and never written (#1).
  const pending = record.ops.find((o) => o.state === 'pending');
  if (pending !== undefined) {
    let cur = null;
    try {
      cur = readDocumentText(knownLimitsTarget(root(), pending.path).abs, pending.path);
    } catch (err) {
      if (!(typeof err.readCode === 'string' && ['ENOENT', 'ENOTDIR'].includes(err.readCode))) out.failed.push({ path: pending.path, reason: `the interrupted write ${pending.id} cannot be judged: ${err.message}` });
    }
    const where = cur === null ? null : pendingStateOf(pending, cur);
    const made = where === 'written'
      || (where === 'after' && proveKnownLimitsOperation(cur.slice(0, pending.cut) + pending.from_region, cur, pending) === null);
    if (made) record = recordKnownLimitsApplied(record, { opId: pending.id, now: isoUtc(now) });
  }
  // Each pending refine-cap deferral judged as the interactive reconcile's
  // step 3 judges it, from the write that carries its id (judgeDeferral),
  // in memory (verify #6): applied while it stands, withdrawn when it no
  // longer does.
  const runs = decodeRefineRuns(frontmatter[REFINE_RUNS_KEY]);
  const critiques = critiqueEvidence(frontmatter);
  const nowIso = isoUtc(now);
  const failedPaths = new Set();
  const fail = (path, reason) => {
    out.failed.push({ path, reason });
    failedPaths.add(path);
  };
  const unreadable = (problem) => problem === 'runs-unreadable' || problem === 'critiques-unreadable';
  const sections = new Map();
  const sectionOf = (path) => {
    if (!sections.has(path)) sections.set(path, readKnownLimitsSection(root(), path));
    return sections.get(path);
  };
  let view = ledger;
  for (const d of (ledger.limit_decisions ?? []).filter((x) => x.kind === 'defer' && x.state === 'pending')) {
    const op = decisionWriteOp(record, d);
    if (op === null) {
      const problem = limitDecisionProblem(view, d, { entries, runs, critiques });
      if (unreadable(problem)) fail(d.path, `decision ${d.id}'s evidence cannot be checked (${problem})`);
      else if (problem !== null) view = withdrawLimitDecision(view, d.id, nowIso).ledger;
      continue;
    }
    const section = sectionOf(d.path);
    if (section.error !== undefined) {
      fail(d.path, section.error);
      continue;
    }
    const r = judgeDeferral({ ledger: view, decisionId: d.id, op, record, held: section.entries, heldText: section.text, entries, runs, critiques, nowIso });
    if (r.refused !== undefined) {
      if (unreadable(r.code)) fail(d.path, r.refused);
      else view = withdrawLimitDecision(view, d.id, nowIso).ledger;
      continue;
    }
    view = r.ledger;
  }
  const prefix = `ledger:${ledger.ledger_id}:`;
  const marked = Object.entries(record.paths).filter(([, mark]) => Object.keys(mark.keys).some((k) => k.startsWith(prefix))).map(([path]) => path);
  const limitPaths = [...new Set(view.findings.filter(activeLimit).map((f) => f.known_limit.path))];
  if (marked.length === 0 && limitPaths.length === 0) return out;
  for (const path of marked) {
    if (failedPaths.has(path)) continue;
    const section = sectionOf(path);
    if (section.error !== undefined) {
      fail(path, section.error);
      continue;
    }
    if (section.gone) continue;
    const { items, rewritten } = removalsOf(view, record, path, section);
    for (const it of items) out.outstanding.push({ path, k_id: it.k_id, finding: it.finding });
    // Reported, the path's other limits still judged (#7).
    if (rewritten.length > 0) out.failed.push({ path, reason: rewrittenReason(path, rewritten) });
  }
  for (const path of limitPaths) {
    if (failedPaths.has(path)) continue;
    const section = sectionOf(path);
    if (section.error !== undefined) {
      fail(path, section.error);
      continue;
    }
    out.lapsed.push(...lapseLimits(view, unheldLimits(view, path, section.entries)).lapsed);
  }
  return out;
}

/**
 * Bring each document's Known limits section in line with the review ledger,
 * in one lock (ADR-0073 Decision 5 item 1, amendments of 2026-12-13):
 *
 * 1. an interrupted Known limits write is completed or withdrawn (one written
 *    for a refine-cap decision that no longer stands as written is
 *    withdrawn);
 * 2. the decisions of writes that are no longer pending are settled as their
 *    write was;
 * 3. each pending refine-cap deferral is recovered from the write that
 *    carries its id: applied when that write is applied and it stands,
 *    withdrawn when it no longer stands (judgeDeferral);
 * 4. the entries whose text a refine-cap decision's write last changed that
 *    the ledger no longer holds (lib/review-scope.mjs limitRemovals) are
 *    removed while they still read as that write wrote them (one rewritten
 *    since is kept, and listed in `failed`), each removal recorded as a
 *    ledger decision first, bound to the last closed critique (none is
 *    decided while a critique is open or unrecorded: `removals_held`, which
 *    fails a bound reconcile), written only on the very text it was decided
 *    on, its operation naming the decision (`limit_removal`);
 * 5. an active limit whose entry its section no longer shows as decided
 *    lapses (`lapsed`): its finding opens, refine's work again.
 *
 * `expect`, `{ ledger, generation }`, binds the reconcile to the critique
 * close that runs it: a ledger replaced since, or another critique closed,
 * fails. A ledger that cannot be read fails. A document whose section cannot
 * be read, or that changed under the removal, is listed in `failed`; the CLI
 * exits non-zero on it and on a lapse. Any entry no refine-cap decision wrote
 * is kept, an accepted or other-ledger one too. Nothing to do writes nothing
 * and reads no checkout. Under an autopilot run it is bound and judges the
 * same way, reads failing as they do, and writes nothing: an outstanding
 * interactive limit, or one that would lapse, names the owner gate (C1-F9,
 * M1). Only entries the known-limits record still traces are judged.
 */
export async function reconcileKnownLimits({ workflowPath, repoRoot, host = undefined, env = process.env, now = new Date(), hooks = {}, expect = null }) {
  const gate = limitsInert(env, host, 'known-limits-reconcile');
  if (gate.inert) {
    // Bound and judged as the interactive reconcile is; only the writing is
    // inert (M1).
    const { outstanding, lapsed, failed } = await outstandingLimits({ workflowPath, repoRoot, now, expect });
    if (outstanding.length === 0 && lapsed.length === 0) return { ...gate.out, failed };
    const shown = [...outstanding.map((o) => `${o.k_id} of ${o.path} still shows a refine-cap limit a critique reopened or resolved`), ...lapsed.map((l) => `${l.k_id} of ${l.path} no longer shows as its decision wrote it`)];
    return {
      ...gate.out, owner_gate: 'known-limits-outstanding', outstanding, lapsed, failed,
      reason: `an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}) writes no known limits, and ${shown.join('; ')}: the owner reconciles it interactively (ADR-0073 Decision 5 item 1)`,
    };
  }
  const readLedger = () => reconcileLedger(workflowPath, expect);
  return withFileLock(workflowPath, async (ownership) => {
    await readLedger();
    let replayed = [];
    let withdrawn = null;
    try {
      ({ replayed } = await writeKnownLimitsHeld(ownership, { workflowPath, repoRoot, now, hooks }));
    } catch (err) {
      if (!(err instanceof KnownLimitsReplayWithdrawn)) throw err;
      withdrawn = err.message;
    }
    const read = await readLedger();
    const { frontmatter, paths, entries } = read;
    let { ledger } = read;
    const base = { replayed, ...(withdrawn === null ? {} : { withdrawn }) };
    if (ledger === null) return { ...base, ledger: false, deferrals: [], removed: [], lapsed: [], failed: [] };
    const nowIso = isoUtc(now);
    const save = async (next) => {
      await markBeside(workflowPath, ownership);
      await writeReviewLedger(paths, next, ownership);
      ledger = next;
    };
    const readRecord = async () => {
      const raw = parseWorkflowFile(await readFile(workflowPath, 'utf8')).frontmatter[KNOWN_LIMITS_KEY];
      const d = decodeKnownLimits(raw);
      if (d.state !== 'ok' && d.state !== 'absent') throw new Error(`known-limits-reconcile: the known-limits record is ${d.state} (${d.diagnostic}); nothing was written`);
      return d.doc;
    };
    let record = await readRecord();
    // 2. The decisions of writes that are no longer pending.
    let settled = ledger;
    for (const d of ledger.limit_decisions ?? []) {
      if (d.state !== 'pending' || d.kl_op === null) continue;
      const op = record.ops.find((o) => o.id === d.kl_op);
      if (op?.state === 'pending') continue;
      settled = settleLimitDecisions(settled, d.kl_op, op?.state === 'applied' ? 'applied' : 'withdrawn', nowIso).ledger;
    }
    if (settled !== ledger) await save(settled);
    // The checkout, read only when a section is (C1-F13).
    let root;
    const rootOf = () => {
      root ??= knownLimitsRoot(repoRoot, workflowPath, frontmatter);
      return root;
    };
    const runs = decodeRefineRuns(frontmatter[REFINE_RUNS_KEY]);
    const critiques = critiqueEvidence(frontmatter);
    const failed = [];
    const failedPaths = new Set();
    const fail = (path, reason) => {
      failed.push({ path, reason });
      failedPaths.add(path);
    };
    const unreadable = (problem) => problem === 'runs-unreadable' || problem === 'critiques-unreadable';
    // 3. The pending refine-cap deferrals, each from the write that carries
    // its id (C1-F1).
    const deferrals = [];
    for (const d of (ledger.limit_decisions ?? []).filter((x) => x.kind === 'defer' && x.state === 'pending')) {
      const op = decisionWriteOp(record, d);
      if (op === null) {
        const problem = limitDecisionProblem(ledger, d, { entries, runs, critiques });
        if (unreadable(problem)) fail(d.path, `decision ${d.id}'s evidence cannot be checked: the ${problem === 'runs-unreadable' ? 'refine-run' : 'review attempt'} record cannot be read`);
        if (problem === null || unreadable(problem)) continue;
        await save(withdrawLimitDecision(ledger, d.id, nowIso).ledger);
        deferrals.push({ decision: d.id, op: null, outcome: 'withdrawn', reason: problem });
        continue;
      }
      const section = readKnownLimitsSection(rootOf(), d.path);
      if (section.error !== undefined) {
        fail(d.path, section.error);
        continue;
      }
      const r = judgeDeferral({ ledger, decisionId: d.id, op, record, held: section.entries, heldText: section.text, entries, runs, critiques, nowIso });
      if (r.refused !== undefined) {
        if (unreadable(r.code)) {
          fail(d.path, r.refused);
          continue;
        }
        await save(withdrawLimitDecision(ledger, d.id, nowIso).ledger);
        deferrals.push({ decision: d.id, op: op.id, outcome: 'withdrawn', reason: r.refused });
        continue;
      }
      if (r.outcome !== 'already') await save(r.ledger);
      deferrals.push({ decision: d.id, op: op.id, outcome: r.outcome, ...(r.reason !== undefined ? { reason: r.reason } : {}) });
    }
    // 4. The entries a refine-cap decision wrote that the ledger no longer
    // holds (C1-F4).
    const removed = [];
    let held = null;
    const prefix = `ledger:${ledger.ledger_id}:`;
    for (const [path, mark] of Object.entries(record.paths)) {
      if (failedPaths.has(path) || !Object.keys(mark.keys).some((k) => k.startsWith(prefix))) continue;
      const section = readKnownLimitsSection(rootOf(), path);
      if (section.error !== undefined) {
        fail(path, section.error);
        continue;
      }
      if (section.gone) continue;
      // An entry rewritten since its decision's write is kept and reported
      // (M3); the others are removed.
      const { items, rewritten } = removalsOf(ledger, record, path, section);
      // Reported, the path's other limits still judged (#7).
      if (rewritten.length > 0) failed.push({ path, reason: rewrittenReason(path, rewritten) });
      if (items.length === 0) continue;
      const opId = newKnownLimitsOpId(nowIso, randomBytes(3).toString('hex'));
      let recorded;
      try {
        recorded = recordRemovalDecision(ledger, { path, items, klOp: opId, entries }, nowIso);
      } catch (err) {
        if (!(err instanceof ReviewScopeError)) throw err;
        if (err.reason === 'bad-removal') {
          fail(path, err.message);
          continue;
        }
        held = err.reason ?? 'refused';
        break;
      }
      await save(recorded.ledger);
      const req = { upsert: [], remove: items.map((it) => it.k_id) };
      const requestSha = createHash('sha256').update(JSON.stringify({ path, request: req })).digest('hex');
      // Made only on the text the removal was decided on: an edit since (an
      // entry rewritten as accepted, say) is judged again by the next run.
      const readSha = knownLimitsSha(section.text);
      const guard = (text) => (knownLimitsSha(text) === readSha ? null : `${path} changed after the reconcile read it`);
      if (hooks.beforeRemovalWrite) await hooks.beforeRemovalWrite(path);
      try {
        await writeKnownLimitsHeld(ownership, { workflowPath, repoRoot, path, req, requestSha, now, hooks, opId, guard, limitRemoval: recorded.decision.id });
      } catch (err) {
        // A write interrupted with its operation recorded is completed by the
        // next write's replay: its decision stays pending.
        if ((await readRecord()).ops.some((o) => o.id === opId && o.state === 'pending')) throw err;
        await save(settleLimitDecisions(ledger, opId, 'withdrawn', nowIso).ledger);
        fail(path, err.message);
        continue;
      }
      await save(settleLimitDecisions(ledger, opId, 'applied', nowIso).ledger);
      removed.push({ path, ids: req.remove, decision: recorded.decision.id });
      record = await readRecord();
    }
    // 5. The active limits whose entry the section no longer shows as
    // decided lapse (C1-F6).
    const lapsed = [];
    const limitPaths = [...new Set(ledger.findings.filter(activeLimit).map((f) => f.known_limit.path))];
    for (const path of limitPaths) {
      if (failedPaths.has(path)) continue;
      const section = readKnownLimitsSection(rootOf(), path);
      if (section.error !== undefined) {
        fail(path, section.error);
        continue;
      }
      const unheld = unheldLimits(ledger, path, section.entries);
      if (unheld.length === 0) continue;
      const out = lapseLimits(ledger, unheld);
      await save(out.ledger);
      lapsed.push(...out.lapsed);
    }
    return { ...base, ledger: true, deferrals, removed, lapsed, failed, ...(held !== null ? { removals_held: held } : {}) };
  }, { env, host: gate.host, writer: LANE_WRITERS.plain });
}

/**
 * Read-only: the known-limits record as a reader sees it, and with `repoRoot`
 * and `path`, the section the document holds now.
 */
export async function readKnownLimits({ workflowPath, repoRoot = undefined, path = undefined }) {
  const { frontmatter } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  const out = projectKnownLimits(frontmatter[KNOWN_LIMITS_KEY]);
  if (path === undefined) return out;
  try {
    const root = knownLimitsRoot(repoRoot, workflowPath, frontmatter);
    const t = knownLimitsTarget(root, path);
    const shape = analyzeKnownLimitsDocument(readDocumentText(t.abs, path));
    return { ...out, document: { path, section: shape.section === null ? null : { label: shape.section.label, counter: shape.section.counter, entries: shape.section.entries } } };
  } catch (err) {
    return { ...out, document: { path, error: err.message } };
  }
}

/**
 * ADR-0073 Decision 5, item 6 (implementation note of 2026-12-15) — read-only:
 * the Known limits list a critique or refine-verify prompt carries
 * (lib/review-limits.mjs): each document's section entries under a qualified
 * id (`<path>#K-<n>`), the ledger finding that holds each active refine-cap
 * limit (the only ones a critique close reopens, K-4), and, for the persona
 * with a commit surface, the code limits record (`K-<n>`). The documents read
 * are those the known-limits record wrote, those a ledger limit names and the
 * Markdown documents the deliverable changed. It
 * reads the ledger as it stands, an open critique included (critique-scope
 * opened one before the prompt is built), and anything it cannot read is a
 * problem that makes the list incomplete, never an empty list.
 */
export async function readReviewLimits({ workflowPath, repoRoot }) {
  // One consistent view (C1-F3): the workflow file and the review ledger are
  // fingerprinted before and after the read; a write between them (a
  // reconcile, a close) is read again once, and a second change makes the
  // list incomplete.
  for (let attempt = 0; ; attempt += 1) {
    const before = await reviewLimitsFingerprint(workflowPath);
    const list = await readReviewLimitsOnce({ workflowPath, repoRoot });
    const after = await reviewLimitsFingerprint(workflowPath);
    if (before !== null && before === after) return list;
    if (attempt >= 1) {
      const reason = before === null || after === null
        ? 'the workflow or its review ledger cannot be read as one snapshot'
        : 'the workflow or its review ledger changed while the list was read; read it again';
      const problems = [...list.problems, { source: 'workflow', reason }];
      return { ...list, complete: false, problems };
    }
  }
}

// The bytes the list reads from: the workflow file and its review ledger
// (absent counts as such), as one digest; null when they cannot be read.
async function reviewLimitsFingerprint(workflowPath) {
  try {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter } = parseWorkflowFile(text);
    const paths = reviewLedgerPaths(workflowPath, frontmatter.workflow_id);
    let ledger = '';
    try {
      ledger = await readFile(paths.file, 'utf8');
    } catch (err) {
      if (err?.code !== 'ENOENT') return null;
    }
    return sha256Of(`${text}\u0000${ledger}`);
  } catch {
    return null;
  }
}

async function readReviewLimitsOnce({ workflowPath, repoRoot }) {
  const { frontmatter, paths } = await reviewContext(workflowPath, 'known-limits-list');
  const problems = [];
  let ledger;
  try {
    const read = await readReviewLedger(paths, frontmatter.workflow_id);
    ledger = read === null
      ? { state: 'absent', limits: [] }
      : {
        state: 'ok',
        ledger_id: read.ledger_id,
        limits: read.findings.filter(activeLimit).map((f) => ({ finding: f.id, k_id: f.known_limit.id, path: f.known_limit.path })),
        // A finding that holds a limit's provenance but is no longer an
        // active refine-cap limit (reopened, resolved, or deferred again by a
        // critique): its entry, while the section still shows it, suppresses
        // nothing (round-2 F1).
        former: read.findings.filter((f) => !activeLimit(f) && f?.known_limit !== null && typeof f?.known_limit === 'object'
          && typeof f.known_limit.path === 'string' && typeof f.known_limit.id === 'string')
          .map((f) => ({ finding: f.id, k_id: f.known_limit.id, path: f.known_limit.path })),
      };
  } catch (err) {
    // Any failure to read it (C1-F8), the other sources kept.
    ledger = { state: 'unreadable', limits: [], diagnostic: err?.message ?? String(err) };
  }
  const record = projectKnownLimits(frontmatter[KNOWN_LIMITS_KEY]);
  if (record.state !== 'ok') problems.push({ source: 'record', reason: `the known-limits record cannot be read (${record.state}${record.diagnostic ? `: ${record.diagnostic}` : ''}), so the documents it wrote are not known` });
  // The entries the reconcile has yet to settle, judged as it would judge
  // them and read only (outstandingLimits): a reopened or resolved limit whose
  // removal is outstanding, and one rewritten since its decision, which it
  // lapses. Neither may suppress a finding; nor may an entry on a path it
  // cannot judge (C1-F2), and when it cannot judge at all, no ledger-backed
  // entry does.
  const failedPaths = new Set();
  if (ledger.state === 'ok') {
    try {
      const pending = await outstandingLimits({ workflowPath, repoRoot, now: new Date(), expect: null });
      ledger.settling = [
        ...pending.outstanding.map((o) => ({ ...o, reason: 'a critique reopened or resolved it; its removal is outstanding' })),
        ...pending.lapsed,
      ];
      for (const x of pending.failed) {
        failedPaths.add(x.path);
        problems.push({ source: 'document', path: x.path, reason: `the reconcile cannot judge it (${x.reason})` });
      }
    } catch (err) {
      // Nothing it would settle is known, a reopened limit whose entry still
      // shows included: every document the record or the ledger names is
      // read as unreadable, so none of their entries suppresses a finding.
      for (const path of [...Object.keys(record.paths), ...ledger.limits.map((l) => l.path), ...ledger.former.map((l) => l.path)]) failedPaths.add(path);
      problems.push({ source: 'ledger', reason: `the ledger's limits cannot be judged (${err.message})` });
    }
  } else if (ledger.state === 'unreadable') {
    // Which entries a critique reopened is not known (round-2 F3): no entry of
    // a document the record wrote suppresses a finding.
    for (const path of Object.keys(record.paths)) failedPaths.add(path);
  }
  // The documents: those the known-limits record wrote, those a ledger limit
  // names, and the Markdown documents the deliverable changed since the
  // workflow's baseline, as critique-scope reads them (C1-F4), so a section an
  // earlier workflow wrote is read too.
  // A checkout that is no git checkout has no such documents; one git cannot
  // read, a branch other than the workflow's or a baseline that names no
  // commit leaves them unknown, a problem (C1-F4). Only a changed document
  // that holds a Known limits heading is read: one without, a symlink or a
  // file the writer may not target among them, holds no section to list.
  const artifact = [];
  const unlisted = (why) => problems.push({ source: 'deliverable', reason: `the deliverable's documents cannot be listed (${why})` });
  try {
    const checkout = await workflowCheckout(repoRoot, frontmatter);
    if (!checkout.ok) {
      if (checkout.reason !== 'not-a-git-checkout') unlisted(checkout.reason);
    } else {
      const base = baselineCommit(checkout.top, frontmatter.git_baseline?.head);
      if (base === null) unlisted('no baseline commit');
      else {
        for (const c of artifactChanges(checkout.top, base, checkout.tree)) {
          if (c.status === 'D' || !/\.(md|markdown)$/i.test(c.path)) continue;
          // A regular file only, as the section writer targets (round-2 F6):
          // a symlink or other entry holds no section of its own.
          let text;
          try {
            const st = await lstat(join(checkout.top, c.path));
            if (!st.isFile()) continue;
            text = await readFile(join(checkout.top, c.path), 'utf8');
          } catch (err) {
            if (err?.code !== 'ENOENT') problems.push({ source: 'document', path: c.path, reason: `the changed document cannot be read (${err?.code ?? err?.message ?? err})` });
            continue;
          }
          if (/^ {0,3}#{1,6}[ \t]+Known limits\b/im.test(text)) artifact.push(c.path);
        }
      }
    }
  } catch (err) {
    unlisted(err?.message ?? String(err));
  }
  const docPaths = [...new Set([...Object.keys(record.paths), ...ledger.limits.map((l) => l.path), ...artifact])].sort();
  const documents = [];
  for (const path of docPaths) {
    if (failedPaths.has(path)) {
      documents.push({ path, state: 'unreadable', diagnostic: 'the reconcile cannot judge it' });
      continue;
    }
    const read = await readKnownLimits({ workflowPath, repoRoot, path });
    documents.push(read.document.error !== undefined
      ? { path, state: 'unreadable', diagnostic: read.document.error }
      : { path, state: 'ok', section: read.document.section });
  }
  let code = null;
  if (capabilityOn('commit_surface')) {
    const decoded = decodeCodeLimits(frontmatter[CODE_LIMITS_KEY]);
    code = { state: decoded.state, entries: activeCodeLimits(decoded) ?? [], diagnostic: decoded.diagnostic ?? null };
  }
  const list = reviewLimitsList({ documents, ledger, code });
  // A path both the reconcile and the read call unreadable is one problem.
  const all = [...problems, ...list.problems.filter((p) => !(p.source === 'document' && failedPaths.has(p.path) && p.qid === undefined))];
  return { ...list, complete: all.length === 0, problems: all };
}

// ---------------------------------------------------------------------------
// ADR-0073 Decision 5, item 2 and Decision 3, exit (c) (implementation note
// of 2026-12-13) — the engineer's code limits record (lib/code-limits.mjs)
// and the commit hold (lib/refine-runs.mjs refineCommitHold). Engineer's
// alone (commit_surface): the founder writes its limits to the document's
// section, the designer to its note and handoff text.

// The run a code limits write is made in: the workflow's latest refine run,
// open, the one `runId` names (D5.4: limits are written before the clear that
// makes the run's completion runnable).
function codeLimitsRun(frontmatter, runId) {
  const runs = decodeRefineRunsStrict(frontmatter[REFINE_RUNS_KEY]);
  if (runs.state !== 'ok') throw new Error(`the refine-run record ${runs.state === 'absent' ? 'is absent: start a refine run first' : `cannot be read (${runs.diagnostic})`}; nothing was written`);
  const last = runs.doc.runs.at(-1);
  if (last?.id !== runId) throw new Error(`refine run ${runId} is not the workflow's latest refine run${last ? ` (${last.id} is)` : ''}; nothing was written`);
  if (last.state !== 'open') throw new Error(`refine run ${runId} ended ${last.state}: its limits are written while it is open, before the clear that completes it (ADR-0073 Decision 5, item 4); nothing was written`);
}

// The frontmatter with `raw` as the code limits record, held to the bound an
// entry brief reads (assertKnownLimitsBound's), or a refusal.
function withCodeLimits(frontmatter, raw, nowIso) {
  const fm = { ...frontmatter, [CODE_LIMITS_KEY]: raw, updated_at: nowIso };
  try {
    assertKnownLimitsBound({ ...fm, [REVISION_KEY]: projectRevision(frontmatter) + 1 }, KNOWN_LIMITS_PREFLIGHT_ROOM);
  } catch (err) {
    if (err instanceof KnownLimitsBoundError) throw new Error(`code-limits-write: ${err.message.replace('known-limits', 'code limits')}; nothing was written`);
    throw err;
  }
  return fm;
}

/**
 * ADR-0073 Decision 5, item 2 — one write of the code limits record: deferred
 * entries upserted by their finding key, ids removed, in the refine run
 * `runId`, the workflow's latest and open. An accepted entry is never written
 * here: only the clear of the gate that accepted it writes one, in its own
 * write (lib/code-limits.mjs applyCodeLimitsWrite with `acceptedBy`). The
 * same request again changes nothing. A record this reader cannot use is
 * never overwritten. Under an autopilot run it is inert, on either host.
 */
export async function writeCodeLimits({ workflowPath, runId, request, env = process.env, now = new Date() }) {
  requireCapability('commit_surface', 'code-limits-write');
  if (isAutopilotRun(env)) {
    return { inert: true, reason: `an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}): known limits are written at refine's interactive budget (ADR-0073 Decisions 1 and 5); nothing was written` };
  }
  if (!isRefineRunId(runId)) throw new Error(`code-limits-write: ${JSON.stringify(runId)} is not a refine-run id; nothing was written`);
  try {
    checkCodeLimitsRequest(request);
  } catch (err) {
    if (err instanceof CodeLimitsError) throw new Error(`code-limits-write: ${err.message}; nothing was written`);
    throw err;
  }
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    // A commit admitted under its lock lists the limits it read then: one
    // written while it runs would be in the record but not in its body.
    if (frontmatter.current_phase === 'phase-7-commit') {
      throw new Error('code-limits-write: a commit of this workflow is in progress (current_phase phase-7-commit): its body lists the limits it was admitted with, so a limit is written after it ends, or after a refine\'s Phase 0; nothing was written');
    }
    try {
      codeLimitsRun(frontmatter, runId);
    } catch (err) {
      throw new Error(`code-limits-write: ${err.message}`);
    }
    const nowIso = isoUtc(now);
    let out;
    try {
      out = applyCodeLimitsWrite(frontmatter[CODE_LIMITS_KEY], request, { origin: { kind: 'refine-run', run: runId }, now: nowIso });
    } catch (err) {
      if (err instanceof CodeLimitsError) throw new Error(`code-limits-write: ${err.message}${/nothing was written/.test(err.message) ? '' : '; nothing was written'}`);
      throw err;
    }
    if (out.changed) await writeWorkflow(workflowPath, withCodeLimits(frontmatter, out.raw, nowIso), body, ownership);
    return { changed: out.changed, issued: out.issued, removed: out.removed, entries: out.entries.map((e) => e.id) };
  }, { env, writer: LANE_WRITERS.plain });
}

// The reply's own version: a reader that does not know it reads the reply as
// unknown (the landing pull request helper, orchestrator S7).
export const CODE_LIMITS_REPLY_VERSION = 1;

/**
 * Read-only: the code limits record as a reader sees it, on an active or an
 * archived workflow. `{v, state, record_v, entries, diagnostic}`; `entries`
 * is null when the record cannot be read (later-version, unreadable), never
 * an empty list.
 */
export async function readCodeLimits({ workflowPath }) {
  requireCapability('commit_surface', 'code-limits');
  const { frontmatter } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  const decoded = decodeCodeLimits(frontmatter[CODE_LIMITS_KEY]);
  return {
    v: CODE_LIMITS_REPLY_VERSION,
    state: decoded.state,
    record_v: decoded.state === 'ok' ? decoded.doc.v : null,
    entries: activeCodeLimits(decoded),
    diagnostic: decoded.diagnostic,
  };
}

/**
 * Whether the commit surface admits a new commit of this workflow (ADR-0073
 * Decision 3, exit (c), and Decision 5, item 2): null, or the refusal
 * `{reason: 'refine-held', hold, limits, message}`. A commit is held while
 * the last ended refine run ended incomplete without the owner's decision
 * for it (or with one while a later run has a pass open), and while either
 * record cannot be read: the code limits record (its limits would be dropped
 * from the commit body) or the refine-run record or the override (a hidden
 * incomplete run). Read in the commit's checks and again under its first
 * write's lock (beginCommit).
 */
export function refineCommitAdmission(frontmatter, { workflowPath = '<workflow>' } = {}) {
  if (!capabilityOn('commit_surface')) return null;
  const hold = refineCommitHold(frontmatter[REFINE_RUNS_KEY], frontmatter[REFINE_COMMIT_OVERRIDE_KEY]);
  const limits = decodeCodeLimits(frontmatter[CODE_LIMITS_KEY]);
  const limitsUnknown = limits.state !== 'ok' && limits.state !== 'absent';
  if (hold === null && !limitsUnknown) return null;
  const word = /^[A-Za-z0-9._/~+-]+$/.test(workflowPath) ? workflowPath : `'${workflowPath.replaceAll("'", "'\\''")}'`;
  let message;
  if (hold?.state === 'held' && hold.reason === 'pass-open') {
    message = `refine run ${hold.run} has pass ${hold.open_pass} open (its edits not yet reviewed, or its batch pending): settle that pass with its re-critique, or roll its batch back, before committing; no decision of the owner's lifts this hold (ADR-0073 Decision 3)`;
    if (hold.incomplete) {
      message += `; refine run ${hold.incomplete.run} ended incomplete at ${hold.incomplete.ended_at} before it, which still holds the commit once the pass is settled, until a later refine run completes or the owner decides to commit anyway: ` +
        `\`state.mjs refine-commit-allow --workflow-path ${word} --run-id ${hold.incomplete.run} --note-file <the owner's reason>\``;
    }
  } else if (hold?.state === 'held') {
    // A follow-up hold the run's exit (c) left is left by its own writer,
    // which takes the owner's decision to commit in the same write.
    const capDoc = decodeRefineCap(frontmatter[REFINE_CAP_KEY]);
    const followUp = capDoc.state === 'ok' && capDoc.doc.run === hold.run ? outstandingHold(capDoc.doc) : null;
    message = `refine run ${hold.run} ended incomplete at ${hold.ended_at}: the commit is held until a later refine run completes (${commandPrefix()}critique, then ${commandPrefix()}refine), or the owner decides to commit anyway: ` +
      (followUp !== null
        ? `\`state.mjs refine-hold --workflow-path ${word} --run-id ${hold.run} --gate-id ${followUp.gate} --to commit --note-file <the owner's reason>\` (ADR-0073 Decision 3, exit (c))`
        : `\`state.mjs refine-commit-allow --workflow-path ${word} --run-id ${hold.run} --note-file <the owner's reason>\` (ADR-0073 Decision 3, exit (c))`);
  } else if (hold?.state === 'unknown') {
    message = `a record the hold reads cannot be read (${hold.diagnostic}), so whether a refine run holds the commit is unknown, and it is held (ADR-0073 Decision 3); repair the record or upgrade the engineer plugin to the release that wrote it; no decision of the owner's lifts this hold`;
  } else {
    message = `the code limits record cannot be read (${limits.diagnostic}): the commit would drop its known limits from the body, so it is held (ADR-0073 Decision 5, item 2); repair the record or upgrade the engineer plugin to the release that wrote it; no decision of the owner's lifts this hold`;
  }
  // Both at once: the way on from the run's hold leaves this one standing.
  if (hold !== null && limitsUnknown) {
    message += `; the code limits record cannot be read too (${limits.diagnostic}): the owner's decision does not lift that; repair the record or upgrade the engineer plugin to the release that wrote it (ADR-0073 Decision 5, item 2)`;
  }
  return {
    reason: 'refine-held',
    hold,
    limits: { state: limits.state, diagnostic: limits.diagnostic },
    message,
  };
}

/** Thrown by beginCommit when the commit is held under its lock: nothing was written. */
export class RefineHeldError extends Error {
  constructor(refusal) {
    super(refusal.message);
    this.name = 'RefineHeldError';
    this.refusal = refusal;
  }
}

/**
 * ADR-0073 Decision 3, exit (c) — the owner's decision to commit after the
 * incomplete refine run `runId`, which must be the workflow's last ended run
 * and have ended incomplete: `refine_commit_override`, bound to the run and
 * the time it ended, and a note in the body with the owner's reason, in one
 * write. A later run that ends makes it stale. Only the owner decides: under
 * an autopilot run it is refused, on either host.
 */
export async function allowRefineCommit({ workflowPath, runId, note, host = 'claude', env = process.env, now = new Date() }) {
  requireCapability('commit_surface', 'refine-commit-allow');
  if (isAutopilotRun(env)) {
    throw new Error(`refine-commit-allow: refused under an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}); only the owner decides to commit after an incomplete refine run (ADR-0073 Decision 3)`);
  }
  if (typeof note !== 'string' || note.trim() === '') throw new Error('refine-commit-allow: the owner\'s reason is required (--note-file); nothing was written');
  validateHost(host);
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    const nowIso = isoUtc(now);
    const text = note.trim();
    // ADR-0073 Decision 3, exit (c) (implementation note of 2026-12-15) — a
    // follow-up hold is left through refine-hold, which takes this decision in
    // the same write.
    const capDoc = decodeRefineCap(frontmatter[REFINE_CAP_KEY]);
    if (capDoc.state === 'unreadable') throw new Error(`refine-commit-allow: the refine-cap record cannot be read (${capDoc.diagnostic}); nothing was written`);
    const hold = outstandingHold(capDoc.doc);
    if (hold !== null) throw new Error(`refine-commit-allow: refine run ${capDoc.doc.run} left a follow-up hold (gate ${hold.gate}): leave it with refine-hold --to commit; nothing was written`);
    let out;
    try {
      out = applyRefineCommitOverride(frontmatter[REFINE_RUNS_KEY], frontmatter[REFINE_COMMIT_OVERRIDE_KEY], { runId, now: nowIso, noteSha256: createHash('sha256').update(text).digest('hex') });
    } catch (err) {
      if (err instanceof RefineRunError) throw new Error(`refine-commit-allow: ${err.message}`);
      throw err;
    }
    if (!out.changed) return { changed: false, override: out.override };
    frontmatter[REFINE_COMMIT_OVERRIDE_KEY] = out.raw;
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [...(frontmatter.host_history ?? []), { host, event: 'updated', at: nowIso }];
    const noteText = `### Owner decision: commit after incomplete refine run ${runId} at ${nowIso}\n\n${text}\n\n`;
    await writeWorkflow(workflowPath, frontmatter, appendToBody(body, noteText), ownership);
    return { changed: true, override: out.override };
  }, { env, host, writer: LANE_WRITERS.plain });
}

// -----------------------------------------------------------------------------
// ADR-0073 Decision 3 (implementation note of 2026-12-15) — the refine-cap
// gate's dedicated writes. The judgment after a pass, the gate it sets, its clear
// with the exit the owner picks, the recurring-finding answer inside a refine
// run, the required checks, and the follow-up hold exit (c) leaves
// (lib/refine-cap.mjs). Interactive only: under an autopilot run
// (autopilotMode), every action is inert or refused, as the refine budget is.

export const REFINE_CAP_ACTIONS = Object.freeze(['check', 'judge', 'clear', 'recurring']);

// The refine run `runId` names, the workflow's latest, with its record.
function refineCapRun(frontmatter, runId, what) {
  if (!isRefineRunId(runId)) throw new Error(`${what}: ${JSON.stringify(runId)} is not a refine-run id (--run-id); nothing was written`);
  const runs = decodeRefineRunsStrict(frontmatter[REFINE_RUNS_KEY]);
  if (runs.state !== 'ok') throw new Error(`${what}: the refine-run record ${runs.state === 'absent' ? 'is absent: start a refine run first' : `cannot be read (${runs.diagnostic})`}; nothing was written`);
  const run = runs.doc.runs.at(-1);
  if (run?.id !== runId) throw new Error(`${what}: refine run ${runId} is not the workflow's latest refine run${run ? ` (${run.id} is)` : ''}; nothing was written`);
  return run;
}

// The working tree of the workflow's own checkout as a tree object, every
// file hashed again (rehashWorkingTree): the tree a required check is
// recorded on, and compared with at the close.
async function refineCapTree(repoRoot, workflowPath, frontmatter) {
  const root = knownLimitsRoot(repoRoot, workflowPath, frontmatter);
  if (!root.git) throw new Error('the checkout is not a git checkout: a check cannot be bound to its working tree');
  const checkout = await workflowCheckout(root.top, frontmatter);
  if (!checkout.ok) throw new Error(`the checkout cannot be read (${checkout.message})`);
  return rehashWorkingTree({ top: checkout.top, tree: checkout.tree });
}

function readClassification(classification, what) {
  try {
    return checkClassification(classification, { persona: personaName(), commitSurface: capabilityOn('commit_surface') });
  } catch (err) {
    if (err instanceof RefineCapError) throw new Error(`${what}: ${err.message}; nothing was written`);
    throw err;
  }
}

// The classification a gate stored, with its derived fields.
const storedClassification = (gate) => checkClassification(gate.classification);

// A finding key named as a word of `text`, not inside another key (F1 is not
// named by F10).
// A key named as a word: a trailing `.` or `:` before a space or the end is
// punctuation ("- F1: ..."), not part of a longer key.
const namesKey = (text, key) => new RegExp(`(?<![A-Za-z0-9_.:-])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:(?![A-Za-z0-9_.:-])|(?=[.:](?:\\s|$)))`).test(text);

// Why the limits of `limits` are not all written for run `run`, by the
// deliverable's form (Decision 5), as a list of problems (empty when they
// are). Code: an entry of the run per key, deferred with the classification's
// severity, or accepted at the owner's deferral. A document: the applied
// refine-cap ledger decision of the run carrying the finding, its entry in the
// document's section holding the severity and statement the decision wrote;
// an accepted entry at the owner's deferral for a deferred recurring finding;
// then one evidence reading over every document, which shows that only this
// run's Known limits writes changed them since the evidence reviewed them.
async function refineCapCoverage({ workflowPath, repoRoot, frontmatter, run, classification, limits, deferred }) {
  const problems = [];
  if (limits.length === 0) return problems;
  const byKey = new Map(classification.rows.map((r) => [r.key, r]));
  const pathOf = (key) => deferred.get(key)?.row.path ?? byKey.get(key)?.path ?? null;
  if (classification.deliverable === 'code') {
    const entries = activeCodeLimits(decodeCodeLimits(frontmatter[CODE_LIMITS_KEY]));
    if (entries === null) return ['the code limits record cannot be read'];
    for (const key of limits) {
      const d = deferred.get(key);
      const e = entries.find((x) => x.key === `finding:${key}` && x.origin.kind === 'refine-run' && x.origin.run === run.id);
      if (e === undefined) problems.push(`${key}: no code limits entry of refine run ${run.id} (code-limits-write)`);
      else if (d !== undefined && !(e.state === 'accepted' && e.accepted_by?.gate === 'recurring-finding' && e.accepted_by?.decided_at === d.at && e.severity === d.row.severity)) problems.push(`${key}: its entry is not the ${d.row.severity} one the owner accepted at recurring-finding (${d.at})`);
      else if (d === undefined && !(e.state === 'deferred' && e.severity === byKey.get(key)?.severity)) problems.push(`${key}: its entry is not a deferred ${byKey.get(key)?.severity} entry`);
    }
    return problems;
  }
  if (classification.deliverable === 'designer-post-code') return problems;
  const ledger = await reviewLedgerOrNull(workflowPath, frontmatter);
  const paths = new Map();
  const bound = [];
  for (const key of limits) {
    const path = pathOf(key);
    if (path === null) {
      problems.push(`${key}: no document path is known for it`);
      continue;
    }
    if (!paths.has(path)) paths.set(path, []);
    const d = deferred.get(key);
    if (d !== undefined) {
      paths.get(path).push({ key, accepted: d.at, severity: d.row.severity });
      continue;
    }
    const f = ledger?.findings.find((x) => x.id === key);
    const decision = f && activeLimit(f) ? (ledger.limit_decisions ?? []).find((x) => x.id === f.known_limit.decision) : undefined;
    if (decision === undefined || decision.state !== 'applied' || decision.run !== run.id || f.known_limit.path !== path) {
      problems.push(`${key}: no applied refine-cap decision of refine run ${run.id} defers it in ${path} (review-limits-propose, then known-limits-write)`);
      continue;
    }
    paths.get(path).push({ key, finding: f });
    if (decision.pass === null) bound.push(decision.evidence_attempt);
  }
  const expected = {};
  for (const [path, wanted] of paths) {
    if (wanted.length === 0) continue;
    let entries;
    try {
      const root = knownLimitsRoot(repoRoot, workflowPath, frontmatter);
      entries = documentKnownLimitEntries(await readFile(join(root.top, path), 'utf8'));
    } catch (err) {
      problems.push(`${path}: its Known limits section cannot be read (${err.code ?? err.message})`);
      continue;
    }
    // A ledger deferral holds its own entry; the owner's accepted entries are
    // matched to the recurring deferrals one to one (an augmenting matching,
    // so an entry naming two findings never blocks the one only it fits).
    const taken = new Map();
    const accepted = [];
    for (const w of wanted) {
      if (w.finding !== undefined) {
        for (const u of unheldLimits(ledger, path, entries, [w.key])) problems.push(`${w.key}: ${u.reason}`);
        taken.set(w.finding.known_limit.id, w.key);
        continue;
      }
      accepted.push(w);
    }
    const ledgerIds = new Set(taken.keys());
    const fits = (x, w) => !ledgerIds.has(x.id) && x.accepted === true && x.gate === 'recurring-finding' && x.decision === w.accepted && x.severity === w.severity && namesKey(x.statement ?? '', w.key);
    const assign = (w, seen) => entries.some((x) => {
      if (!fits(x, w) || seen.has(x.id)) return false;
      seen.add(x.id);
      const holder = taken.get(x.id);
      if (holder === undefined || assign(accepted.find((a) => a.key === holder), seen)) { taken.set(x.id, w.key); return true; }
      return false;
    });
    for (const w of accepted) {
      if (!assign(w, new Set())) problems.push(`${w.key}: no entry in ${path}'s Known limits section is the one the owner accepted at recurring-finding (${w.accepted}) (known-limits-write)`);
    }
    expected[path] = entries.map((e) => e.id);
  }
  if (Object.keys(expected).length > 0) {
    const evidence = await knownLimitsEvidence({ workflowPath, repoRoot, runId: run.id, expected: { limits: expected }, boundAttempts: bound });
    if (evidence.outcome !== 'carried') problems.push(`the evidence reads ${evidence.outcome} (${[...evidence.reasons, ...evidence.paths.map((p) => `${p.path}:${p.reason}`)].join(', ') || 'no reason'})`);
  }
  return problems;
}

// The required checks of `classification` on the tree as it stands: those
// recorded failed (blockers) and those not proved passed there.
async function refineCapCheckStates({ workflowPath, repoRoot, frontmatter, doc, classification }) {
  if (classification.required_checks.length === 0) return { failed: [], missing: [], error: null };
  let tree;
  try {
    tree = await refineCapTree(repoRoot, workflowPath, frontmatter);
  } catch (err) {
    return { failed: [], missing: [], error: `the required checks cannot be compared: ${err.message}` };
  }
  return { ...checkStates(doc, classification.required_checks, tree), error: null };
}

// Every problem with closing the run complete: the limits of `limits`, the
// required checks on the tree as it stands, and the handoff's note when the
// designer's post-code deliverable defers a finding.
async function refineCapCloseProblems({ workflowPath, repoRoot, frontmatter, run, doc, classification, limits, handoff }) {
  const deferred = new Map([...recurringAnswers(doc)].filter(([, a]) => a.exit === 'defer'));
  const problems = await refineCapCoverage({ workflowPath, repoRoot, frontmatter, run, classification, limits, deferred });
  const checks = await refineCapCheckStates({ workflowPath, repoRoot, frontmatter, doc, classification });
  if (checks.error !== null) problems.push(checks.error);
  for (const m of [...checks.missing, ...checks.failed]) problems.push(`check ${m.name}: ${m.why} (refine-cap --action check)`);
  if (classification.deliverable === 'designer-post-code' && limits.length > 0) {
    // The section under the heading, to the next heading: each deferred
    // finding is named on a line of its own there.
    const text = typeof handoff === 'string' ? handoff.replace(/\r\n/g, '\n') : '';
    const at = text.split('\n').findIndex((l) => l.trim() === NOTE_HEADING.trim());
    const after = at < 0 ? [] : text.split('\n').slice(at + 1);
    const end = after.findIndex((l) => /^#{1,6}\s/.test(l));
    const lines = (end < 0 ? after : after.slice(0, end)).filter((l) => /^\s*[-*]\s+\S/.test(l));
    // Each deferred finding on a list item of its own, naming no other.
    // The item describes the limit: words beyond its key and a severity.
    const describes = (l, k) => (l.replace(/^\s*[-*]\s+/, '').replace(new RegExp(`(?<![A-Za-z0-9_.:-])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`, 'g'), ' ').replace(/\b(?:CRITICAL|MAJOR|MINOR|SUGGESTION)\b/gi, ' ').match(/[\p{L}\p{N}]/gu) ?? []).length >= 3;
    if (at < 0 || limits.some((k) => { const own = lines.filter((l) => namesKey(l, k)); return own.length !== 1 || !describes(own[0], k); }) || lines.some((l) => limits.filter((k) => namesKey(l, k)).length > 1)) {
      problems.push(`the owner's handoff text (--handoff-file) carries a ${NOTE_HEADING} note naming each deferred finding (${limits.join(', ')}) (ADR-0073 Decision 5, item 3)`);
    }
  }
  return problems;
}

// The judgment of `run` on `classification`, as the gate and the clears read
// it: the recurring answers of the run, the projection's unreviewed paths,
// the designer's predicates, the required checks recorded failed.
function refineCapJudgment({ frontmatter, run, doc, classification, failedChecks }) {
  const projected = projectRefineRuns(frontmatter[REFINE_RUNS_KEY]).open_run;
  const keptUnreviewed = (projected?.kept_unreviewed ?? []).flatMap((k) => k.paths);
  return judgeRefineCap({ run, classification, answers: recurringAnswers(doc), keptUnreviewed, designer: personaName() === 'designer', failedChecks });
}

// The owner gate's keys, set by this dedicated writer (assertSettableOwnerGate
// refuses refine-cap to every other). The refine-cap gate is anchored
// `refine-cap` under the heading `### Refine cap reached` (Decision 3).
function refineCapGateFields(workflowPath, gate, nowIso) {
  const fields = {
    awaiting_owner_gate: gate,
    awaiting_owner_since: nowIso,
    awaiting_owner_pointer: resolveAwaitingOwnerPointer({ workflowPath, anchor: gate }),
  };
  validateSchema14Fields(fields);
  return fields;
}

const NEXT_AFTER_COMPLETE = () => (capabilityOn('commit_surface') ? { kind: 'commit', confidence: 'HIGH' } : { kind: 'done', confidence: 'HIGH' });

// An owner's resolution is refused under any autopilot run, on either host
// (ADR-0073, S6 owner-override rule; ADR-0063 Q2): only the owner resolves it.
function refuseAutopilotResolution(env, what) {
  if (isAutopilotRun(env)) throw new Error(`${what}: refused under an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}): only the owner resolves an owner gate (ADR-0063 Q2); nothing was written`);
}

const isText = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * One refine-cap action under the workflow's lock:
 * - `check` records a required check's result (`check: {name, result}`) on
 *   the working tree as it stands;
 * - `judge` takes the classification of the latest settled pass
 *   (`evidencePass`, its id, null before any pass settled): completes the run
 *   (the limits and checks proved), says continue, or sets the gate,
 *   recurring-finding first;
 * - `clear` resolves the pending refine-cap gate `gateId` with `exit`;
 * - `recurring` answers the pending recurring-finding gate `gateId` inside
 *   the run (`answer` fix-now or defer; `codeLimits`, the accepted entries a
 *   code deferral writes in the same write, required for it).
 * The clears read the classification the gate stored; a judgment that no
 * longer gives the gate it set (the record edited, the run moved on) is
 * refused.
 */
export async function writeRefineCap({
  workflowPath, repoRoot = undefined, action, runId, gateId = undefined, exit = undefined, answer = undefined,
  classification = undefined, evidencePass = undefined, check = undefined, route = undefined, followUp = undefined, handoff = undefined,
  resolution = undefined, codeLimits = undefined, host = undefined, env = process.env, now = new Date(), random = randomBytes,
}) {
  const what = `refine-cap ${action}`;
  if (!REFINE_CAP_ACTIONS.includes(action)) throw new Error(`refine-cap: --action must be one of ${REFINE_CAP_ACTIONS.join(', ')} (got ${JSON.stringify(action)})`);
  const writerHost = validHost(host === undefined ? (env.AGENTIC_HOST || 'claude') : host);
  if (action === 'check' || action === 'judge') {
    if (autopilotMode({ env, host: writerHost }).active) return { inert: true, action, reason: `an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}): the refine budget and its gate are interactive only (ADR-0073 Decision 1, item 6); nothing was written` };
  } else {
    refuseAutopilotResolution(env, what);
  }
  if (action !== 'judge' && (classification !== undefined || evidencePass !== undefined)) throw new Error(`${what}: only judge takes a classification and its pass (a clear reads the one its gate stored); nothing was written`);
  const cls = action === 'judge' ? readClassification(classification, what) : null;
  if (action === 'judge' && !(evidencePass === null || (typeof evidencePass === 'string' && /^rr-\d{8}T\d{6}Z-[0-9a-f]{6}\.p[1-9][0-9]?$/.test(evidencePass)))) {
    throw new Error(`${what}: --evidence-pass is the id of the settled pass the classification reads (none before any pass settled); nothing was written`);
  }
  if (action === 'clear') {
    if (!isRefineCapGateId(gateId)) throw new Error(`${what}: --gate-id is the id of the pending gate, as judge printed it; nothing was written`);
    if (!REFINE_CAP_EXITS.includes(exit)) throw new Error(`${what}: --exit must be one of ${REFINE_CAP_EXITS.join(', ')}; nothing was written`);
    if (exit === 'c' && !CAP_ROUTES.includes(route)) throw new Error(`${what}: exit (c) names its route, --route ${CAP_ROUTES.join('|')}; nothing was written`);
    if (exit !== 'c' && route !== undefined) throw new Error(`${what}: only exit (c) names a route; nothing was written`);
    if (exit === 'c' && route === 'follow-up' && !isText(followUp)) throw new Error(`${what}: a follow-up route takes the follow-up the owner names (--follow-up-file); nothing was written`);
    if (!(exit === 'c' && route === 'follow-up') && followUp !== undefined) throw new Error(`${what}: only a follow-up route takes a follow-up; nothing was written`);
  }
  if (action === 'recurring') {
    if (!isRefineCapGateId(gateId)) throw new Error(`${what}: --gate-id is the id of the pending recurring-finding gate, as judge printed it; nothing was written`);
    if (!RECURRING_ANSWERS.includes(answer)) throw new Error(`${what}: --answer must be one of ${RECURRING_ANSWERS.join(', ')}; nothing was written`);
    if (answer === 'fix-now' && codeLimits !== undefined) throw new Error(`${what}: a fix-now answer writes no limit; nothing was written`);
  }
  if (resolution !== undefined && !isText(resolution)) throw new Error(`${what}: the resolution is non-empty text when given; nothing was written`);
  if (handoff !== undefined && !isText(handoff)) throw new Error(`${what}: the handoff is non-empty text when given; nothing was written`);
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    if (frontmatter.persona !== undefined && frontmatter.persona !== personaName()) throw new Error(`${what}: the workflow is ${frontmatter.persona}'s, not ${personaName()}'s; nothing was written`);
    if (frontmatter.current_phase === 'phase-7-commit') throw new Error(`${what}: a commit of this workflow is in progress (current_phase phase-7-commit); nothing was written`);
    const nowIso = isoUtc(now);
    const run = refineCapRun(frontmatter, runId, what);
    let doc;
    try {
      doc = editableRefineCap(frontmatter[REFINE_CAP_KEY], run.id);
    } catch (err) {
      if (err instanceof RefineCapError) throw new Error(`${what}: ${err.message}`);
      throw err;
    }
    const write = async (next, { runsRaw, note, nextStep, nextAction, extra = {} } = {}) => {
      frontmatter[REFINE_CAP_KEY] = encodeRefineCap(next);
      if (runsRaw !== undefined) frontmatter[REFINE_RUNS_KEY] = runsRaw;
      Object.assign(frontmatter, extra);
      if (nextStep !== undefined) applyNextStepWrite(frontmatter, resolveNextStepWrite(nextStep, false));
      if (nextAction !== undefined) frontmatter.next_action = nextAction;
      frontmatter.updated_at = nowIso;
      frontmatter.host_history = [...(frontmatter.host_history ?? []), { host: writerHost, at: nowIso, event: 'updated' }];
      // The record stays within what a reader reads (withCodeLimits' bound).
      try {
        assertKnownLimitsBound(frontmatter, KNOWN_LIMITS_PREFLIGHT_ROOM);
      } catch (err) {
        if (err instanceof KnownLimitsBoundError) throw new Error(`${what}: ${err.message.replace('the known-limits record', 'the write')}; nothing was written`);
        throw err;
      }
      await writeWorkflow(workflowPath, frontmatter, note === undefined ? body : appendToBody(body, note), ownership);
    };
    const runOpen = () => {
      if (run.state !== 'open') throw new Error(`${what}: refine run ${run.id} ended ${run.state}; nothing was written`);
    };
    const lastSettled = () => run.passes.filter((p) => p.state === 'settled').at(-1)?.id ?? null;

    if (action === 'check') {
      runOpen();
      let tree;
      try {
        tree = await refineCapTree(repoRoot, workflowPath, frontmatter);
      } catch (err) {
        throw new Error(`${what}: ${err.message}; nothing was written`);
      }
      let next;
      try {
        next = recordCheck(doc, { name: check?.name, result: check?.result, tree, now: nowIso });
      } catch (err) {
        if (err instanceof RefineCapError) throw new Error(`${what}: ${err.message}; nothing was written`);
        throw err;
      }
      await write(next);
      return { action, run: run.id, check: next.checks.find((c) => c.name === check.name) };
    }

    if (action === 'judge') {
      runOpen();
      if (doc.gate !== null) throw new Error(`${what}: the gate ${doc.gate.id} (${doc.gate.kind}) is pending: clear it first; nothing was written`);
      const pending = frontmatter.awaiting_owner_gate;
      if (pending !== undefined) throw new Error(`${what}: the owner gate ${pending} is pending: it is resolved before the refine run is judged (ADR-0073 Decision 3, One gate at a time); nothing was written`);
      if (evidencePass !== lastSettled()) throw new Error(`${what}: the classification reads pass ${evidencePass ?? 'none'}, but the latest settled pass of refine run ${run.id} is ${lastSettled() ?? 'none'}: classify the latest synthesis; nothing was written`);
      const checks = await refineCapCheckStates({ workflowPath, repoRoot, frontmatter, doc, classification: cls });
      if (checks.error !== null) throw new Error(`${what}: ${checks.error}; nothing was written`);
      let judgment;
      try {
        judgment = refineCapJudgment({ frontmatter, run, doc, classification: cls, failedChecks: checks.failed.map((c) => c.name) });
      } catch (err) {
        if (err instanceof RefineCapError) throw new Error(`${what}: ${err.message}; nothing was written`);
        throw err;
      }
      if (judgment.outcome === 'continue') return { action, run: run.id, ...judgment };
      if (judgment.outcome === 'complete') {
        const problems = await refineCapCloseProblems({ workflowPath, repoRoot, frontmatter, run, doc, classification: cls, limits: judgment.limits, handoff });
        if (problems.length > 0 && judgment.passes_left !== false) return { action, run: run.id, outcome: 'complete-blocked', problems, limits: judgment.limits };
        if (problems.length > 0) {
          // No pass is left to make the limits provable: the run stops at the
          // gate, exit (c), rather than with no way on.
          const { outcome: _o, passes_left: _p, ...rest } = judgment;
          judgment = { ...rest, outcome: 'gate', reason: 'budget', exits: ['c'] };
        }
      }
      if (judgment.outcome === 'complete') {
        let ended;
        try {
          ended = endRefineRun(frontmatter[REFINE_RUNS_KEY], { runId: run.id, state: 'complete', now: nowIso });
        } catch (err) {
          if (err instanceof RefineRunError) throw new Error(`${what}: ${err.message}`);
          throw err;
        }
        const note = `### Refine run ${run.id} complete at ${nowIso}\n\n` +
          (judgment.limits.length > 0 ? `Known limits written for: ${judgment.limits.join(', ')}.\n\n` : 'No blocker or MAJOR finding is left open.\n\n') +
          (cls.deliverable === 'designer-post-code' && judgment.limits.length > 0 ? `${handoff.trim()}\n\n` : '');
        await write(doc, { runsRaw: ended.raw, note, nextStep: NEXT_AFTER_COMPLETE(), nextAction: capabilityOn('commit_surface') ? `Commit the change (${commandPrefix()}commit): refine run ${run.id} completed` : `Publish the ${loadPersona({ require: ['deliverable_noun'] }).deliverable_noun}: refine run ${run.id} completed` });
        return { action, run: run.id, outcome: 'complete', limits: judgment.limits };
      }
      const id = newRefineCapGateId(nowIso, random);
      const gate = judgment.outcome === 'recurring' ? 'recurring-finding' : 'refine-cap';
      const next = setRefineCapGate(doc, { judgment: { ...judgment, evidence_pass: evidencePass }, classification: cls, now: nowIso, gateId: id });
      applyOwnerGate(frontmatter, refineCapGateFields(workflowPath, gate, nowIso));
      const note = gate === 'recurring-finding'
        ? `### Owner gate: recurring-finding (${id}) at ${nowIso}\n\nRefine run ${run.id}: ${judgment.keys.join(', ')} recur. Fix now, or defer as a known limit the owner accepts (refine-cap --action recurring --gate-id ${id}).\n\n<a id="recurring-finding"></a>\n\n`
        : `### Refine cap reached\n\n<a id="refine-cap"></a>\n\nGate ${id} at ${nowIso}: refine run ${run.id} stops (${judgment.reason}). Exits offered: ${next.gate.exits.map((e) => `(${e})`).join(', ')}. Open blockers: ${judgment.blockers.join(', ') || 'none'}; deferrable: ${judgment.limits.join(', ') || 'none'}.\n\n`;
      await write(next, { note, nextStep: { kind: 'owner-decision', confidence: 'HIGH' }, nextAction: `Owner: resolve ${gate} ${id} in ${commandPrefix()}refine's Owner decision step` });
      return { action, run: run.id, outcome: 'gate', gate, gate_id: id, ...(gate === 'refine-cap' ? { reason: judgment.reason, exits: next.gate.exits } : { keys: judgment.keys }), limits: judgment.limits, blockers: judgment.blockers };
    }

    // clear and recurring: the pending gate, by its id; a replay of the same
    // resolution (every input carrying the owner's decision) answers already.
    const kind = action === 'clear' ? 'refine-cap' : 'recurring-finding';
    const pick = action === 'clear' ? exit : answer;
    const digestOf = (v) => (v === undefined ? null : sha256Cap(typeof v === 'string' ? v.trim() : JSON.stringify(v)));
    const resolutionDoc = action === 'clear'
      ? { exit, route: route ?? null, follow_up: digestOf(followUp), handoff: digestOf(handoff), resolution: digestOf(resolution) }
      : { answer, code_limits: digestOf(codeLimits), resolution: digestOf(resolution) };
    let resolved;
    try {
      resolved = resolveRefineCapGate(doc, { gateId, kind, exit: pick, resolution: resolutionDoc, now: nowIso });
    } catch (err) {
      if (err instanceof RefineCapError) throw new Error(`${what}: ${err.message}`);
      throw err;
    }
    if (resolved.already) return { action, run: run.id, gate_id: gateId, already: true };
    // The generic gate key is this gate's, or absent when an older release's
    // generic clear removed it (a mixed-release recovery); any other gate set
    // is resolved first.
    if (frontmatter.awaiting_owner_gate !== undefined && frontmatter.awaiting_owner_gate !== kind) throw new Error(`${what}: the owner gate set on this workflow is ${frontmatter.awaiting_owner_gate}, not ${kind}; nothing was written`);
    runOpen();
    const gateRec = doc.gate;
    const stored = storedClassification(gateRec);
    if (gateRec.evidence_pass !== lastSettled()) throw new Error(`${what}: the gate ${gateId} was set on pass ${gateRec.evidence_pass ?? 'none'}, but the latest settled pass is ${lastSettled() ?? 'none'}; nothing was written`);
    // The gate as the judgment gives it again on its own classification and
    // the failed checks it stored (a check recorded, or the tree edited,
    // since moves no exit: exit (b) proves the checks on the tree itself): a
    // record edited by hand, or a run that moved on, is refused.
    let again = refineCapJudgment({ frontmatter, run, doc: { ...doc, gate: null }, classification: stored, failedChecks: gateRec.kind === 'refine-cap' ? gateRec.failed_checks : [] });
    // A completion with no pass left is set as the budget gate when its limits
    // could not be proved (the judge above): judged again, it is that gate.
    if (again.outcome === 'complete' && again.passes_left === false) {
      const { outcome: _o, passes_left: _p, ...rest } = again;
      again = { ...rest, outcome: 'gate', reason: 'budget', exits: ['c'] };
    }
    const same = kind === 'recurring-finding'
      ? again.outcome === 'recurring' && again.keys.join() === gateRec.keys.join()
      : again.outcome === 'gate' && again.reason === gateRec.reason && again.exits.join() === gateRec.exits.join() && again.limits.join() === gateRec.limits.join();
    if (!same) throw new Error(`${what}: the gate ${gateId} is not the one its classification gives now (${again.outcome}${again.reason ? `, ${again.reason}` : ''}); nothing was written`);
    const clearGate = () => { for (const k of AWAITING_OWNER_KEYS) delete frontmatter[k]; };
    const heading = `### Owner gate resolved: ${kind} at ${nowIso}\n\n`;
    const said = resolution === undefined ? '' : `${resolution.trim()}\n\n`;

    if (action === 'recurring') {
      const keys = gateRec.keys;
      const rows = keys.map((k) => stored.rows.find((r) => r.key === k));
      let extra = {};
      // A fix no pass can make is no fix-now (Decision 3): the owner defers
      // it, and the judgment routes the run while it still blocks (exit (c)).
      if (answer === 'fix-now' && rows.some((r) => r.fixable_by_pass === false)) {
        throw new Error(`${what}: no refine pass can fix ${rows.filter((r) => r.fixable_by_pass === false).map((r) => r.key).join(', ')} (fixable_by_pass false): answer defer, and the next judgment routes the run while it blocks (exit (c)); nothing was written`);
      }
      if (answer === 'defer' && stored.deliverable === 'code') {
        if (codeLimits === undefined) throw new Error(`${what}: a deferral of a code change writes the accepted entries in the same write (--code-limits-file, an accepted entry per finding: ${keys.join(', ')}); nothing was written`);
        const upserts = Array.isArray(codeLimits?.upsert) ? codeLimits.upsert : [];
        const named = upserts.map((e) => (typeof e?.key === 'string' && e.key.startsWith('finding:') ? e.key.slice('finding:'.length) : null));
        const outside = named.filter((k) => k === null || !keys.includes(k));
        if (outside.length > 0 || upserts.some((e) => e?.accepted !== true) || (codeLimits.remove ?? []).length > 0) throw new Error(`${what}: the deferral writes only accepted entries of the gate's findings (${keys.join(', ')}); nothing was written`);
        const severityOf = (k) => rows.find((r) => r.key === k)?.severity;
        if (upserts.some((e, i) => e?.severity !== severityOf(named[i]))) throw new Error(`${what}: each accepted entry keeps its finding's severity (${keys.map((k) => `${k} ${severityOf(k)}`).join(', ')}); nothing was written`);
        const missing = keys.filter((k) => !named.includes(k));
        if (missing.length > 0) throw new Error(`${what}: the accepted entries do not name ${missing.join(', ')}; nothing was written`);
        try {
          const acceptedBy = { gate: 'recurring-finding', exit: 'defer', decided_at: nowIso };
          const out = applyCodeLimitsWrite(frontmatter[CODE_LIMITS_KEY], codeLimits, { origin: { kind: 'refine-run', run: run.id }, acceptedBy, now: nowIso });
          extra = { [CODE_LIMITS_KEY]: out.raw };
        } catch (err) {
          throw new Error(`${what}: ${err.message.replace(/; nothing was written$/, '')}; nothing was written`);
        }
      } else if (codeLimits !== undefined) {
        throw new Error(`${what}: only a deferral of a code change writes code limits entries; nothing was written`);
      }
      clearGate();
      // Fix now (Decision 3, Recurring findings): with a pass of the budget
      // left, it spends that pass; after the budget with the grant unused, it
      // is exit (a), the final pass, granted here; with no pass left, or a fix
      // no pass can make, it is exit (c), which the refine-cap gate the next
      // judgment sets offers alone.
      const settled = run.passes.filter((p) => p.state === 'settled').length;
      const unfixable = rows.some((r) => r.fixable_by_pass === false);
      let runsRaw;
      let nextStep = { kind: 'verb', verb: 'refine', confidence: 'HIGH' };
      let nextAction = `Run the next refine pass (refine run ${run.id})`;
      if (answer === 'fix-now' && !unfixable && settled >= REFINE_PASS_BUDGET && run.final_grant === 'none' && run.rejected_batches < 2) {
        try {
          runsRaw = grantFinalPass(frontmatter[REFINE_RUNS_KEY], { runId: run.id }).raw;
        } catch (err) {
          if (err instanceof RefineRunError) throw new Error(`${what}: ${err.message}`);
          throw err;
        }
        nextAction = `Run the final refine pass (refine run ${run.id}, exit (a) granted with the fix)`;
      } else if (answer === 'fix-now' && (unfixable || settled >= REFINE_PASS_BUDGET || run.rejected_batches >= 2)) {
        nextAction = `Judge refine run ${run.id} again (refine-cap --action judge): ${unfixable ? 'no pass can make this fix' : 'no pass is left for the fix'}, so the refine-cap gate routes it (exit (c))`;
      } else if (answer === 'defer') {
        nextAction = `Judge refine run ${run.id} again (refine-cap --action judge)${stored.deliverable === 'document' ? ', once the accepted entry is written in the document\'s Known limits section (known-limits-write)' : ''}`;
      }
      const note = `${heading}${said}${answer === 'fix-now' ? 'Fix now' : 'Defer as a known limit the owner accepts'}: ${keys.join(', ')} (gate ${gateId}, refine run ${run.id}).\n\n`;
      await write(resolved.doc, { runsRaw, note, nextStep, nextAction, extra });
      return { action, run: run.id, gate_id: gateId, answer, keys, final_grant: runsRaw !== undefined, decided_at: nowIso };
    }

    // refine-cap clear.
    if (exit === 'a') {
      let runsRaw;
      try {
        runsRaw = grantFinalPass(frontmatter[REFINE_RUNS_KEY], { runId: run.id }).raw;
      } catch (err) {
        if (err instanceof RefineRunError) throw new Error(`${what}: ${err.message}`);
        throw err;
      }
      clearGate();
      await write(resolved.doc, { runsRaw, note: `${heading}${said}Exit (a): one final refine pass (gate ${gateId}, refine run ${run.id}).\n\n`, nextStep: { kind: 'verb', verb: 'refine', confidence: 'HIGH' }, nextAction: `Run the final refine pass (refine run ${run.id})` });
      return { action, run: run.id, gate_id: gateId, exit };
    }
    if (exit === 'b') {
      const problems = await refineCapCloseProblems({ workflowPath, repoRoot, frontmatter, run, doc, classification: stored, limits: gateRec.limits, handoff });
      // Not yet provable: the structured outcome, nothing written, the gate
      // still pending (as judge's complete-blocked).
      if (problems.length > 0) return { action, run: run.id, gate_id: gateId, exit, outcome: 'blocked', problems, limits: gateRec.limits };
      let ended;
      try {
        ended = endRefineRun(frontmatter[REFINE_RUNS_KEY], { runId: run.id, state: 'complete', now: nowIso, ownerGate: 'refine-cap' });
      } catch (err) {
        if (err instanceof RefineRunError) throw new Error(`${what}: ${err.message}`);
        throw err;
      }
      clearGate();
      const note = `${heading}${said}Exit (b): closed with known limits for ${gateRec.limits.join(', ') || 'no finding'} (gate ${gateId}, refine run ${run.id}).\n\n` +
        (stored.deliverable === 'designer-post-code' && gateRec.limits.length > 0 ? `${handoff.trim()}\n\n` : '');
      await write(resolved.doc, { runsRaw: ended.raw, note, nextStep: NEXT_AFTER_COMPLETE(), nextAction: capabilityOn('commit_surface') ? `Commit the change with its known limits (${commandPrefix()}commit)` : `Publish the ${loadPersona({ require: ['deliverable_noun'] }).deliverable_noun} with its known limits` });
      return { action, run: run.id, gate_id: gateId, exit, outcome: 'closed', limits: gateRec.limits };
    }
    // Exit (c): the run ends incomplete and the workflow moves, in one write.
    let ended;
    try {
      ended = endRefineRun(frontmatter[REFINE_RUNS_KEY], { runId: run.id, state: 'incomplete', now: nowIso, ownerGate: 'refine-cap' });
    } catch (err) {
      if (err instanceof RefineRunError) throw new Error(`${what}: ${err.message}`);
      throw err;
    }
    clearGate();
    const start = frontmatter.workflow_type === 'start';
    const position = routePosition({ route, persona: personaName(), start });
    const next = resolved.doc;
    const extra = {};
    if (start) {
      extra.verb = position.verb;
      extra.current_phase = position.phase;
    }
    let nextStep;
    let nextAction;
    // Every route leaves the workflow open: a hold until the owner leaves it,
    // a decide or investigate until that verb ends.
    frontmatter.terminal_marker = false;
    if (route === 'follow-up') {
      next.hold = { gate: gateId, run_ended_at: nowIso, follow_up_sha256: sha256Cap(followUp.trim()), set_at: nowIso, consumed: null };
      nextStep = { kind: 'owner-decision', confidence: 'HIGH' };
      nextAction = `Owner: take up the follow-up of refine run ${run.id}, then leave the hold (refine-hold --to ${holdDestinations(frontmatter)})`;
    } else {
      nextStep = { kind: 'verb', verb: route, confidence: 'HIGH' };
      nextAction = `Run ${commandPrefix()}${route}: refine run ${run.id} was routed there at the refine cap`;
    }
    const note = `${heading}${said}Exit (c): refine run ${run.id} ended incomplete, routed to ${route === 'follow-up' ? 'a follow-up' : `${commandPrefix()}${route}`} (gate ${gateId}).\n\n` +
      (route === 'follow-up' ? `${followUp.trim()}\n\n` : '');
    await write(next, { runsRaw: ended.raw, note, nextStep, nextAction, extra });
    return { action, run: run.id, gate_id: gateId, exit, route, ...(start ? { current_phase: position.phase, verb: position.verb } : {}) };
  }, { env, host: writerHost, writer: LANE_WRITERS.plain });
}

const sha256Cap = (text) => createHash('sha256').update(text).digest('hex');

// The phase a start workflow continues at once it leaves the hold: the last
// declared phase of `verb` (the engineer's implementation review for
// critique, its resolve phase before a commit), else the persona's first
// phase, where its start drives the verbs.
function holdLeavePhase(verb) {
  const phases = (loadPersona().lifecycle?.phases ?? []).filter((p) => p.id !== REFINE_CAP_HOLD_PHASE);
  return phases.filter((p) => p.verb === verb).at(-1)?.id ?? phases[0]?.id ?? null;
}

// ADR-0073 Decision 3, exit (c) — the destinations a follow-up hold may be
// left to here, as every message that names them spells them: commit only
// with a commit surface, close except in a start lifecycle that has one
// (its commit step closes none with no change; the handoff close of a
// persona without one stays).
function holdDestinations(frontmatter) {
  const commit = capabilityOn('commit_surface');
  return ['critique', ...(commit ? ['commit'] : []), ...(commit && frontmatter?.workflow_type === 'start' ? [] : ['close'])].join('|');
}

/**
 * ADR-0073 Decision 3, exit (c) (implementation note of 2026-12-15) — leave
 * the follow-up hold exit (c) left: `to` critique (the next step), commit
 * (the engineer's: the owner's commit after an incomplete run, in the same
 * write) or close (the deliverable closes as it stands; a persona with no
 * commit surface ends at handoff-complete, its manual handoff, with no
 * convergence-gated publish, K-1). The hold named by its gate and run is
 * taken once; a replay with the same destination and note answers already.
 */
export async function writeRefineHold({ workflowPath, runId, gateId, to, note = undefined, host = undefined, env = process.env, now = new Date() }) {
  const what = `refine-hold --to ${to}`;
  if (!HOLD_DESTINATIONS.includes(to)) throw new Error(`refine-hold: --to must be one of ${HOLD_DESTINATIONS.join(', ')}; nothing was written`);
  if (to === 'commit' && !capabilityOn('commit_surface')) throw new Error(`${what}: ${personaName()} has no commit surface; leave the hold with critique or close (ADR-0073, K-1); nothing was written`);
  if ((to === 'commit' || to === 'close') && !isText(note)) throw new Error(`${what}: the owner's reason is required (--note-file); nothing was written`);
  if (note !== undefined && !isText(note)) throw new Error(`${what}: the note is non-empty text when given; nothing was written`);
  if (!isRefineCapGateId(gateId)) throw new Error(`${what}: --gate-id is the gate whose exit (c) left the hold; nothing was written`);
  const writerHost = validHost(host === undefined ? (env.AGENTIC_HOST || 'claude') : host);
  refuseAutopilotResolution(env, what);
  const decision = sha256Cap(JSON.stringify({ to, note: note === undefined ? null : note.trim() }));
  const handoffClose = to === 'close' && !capabilityOn('commit_surface');
  const result = await withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    if (frontmatter.persona !== undefined && frontmatter.persona !== personaName()) throw new Error(`${what}: the workflow is ${frontmatter.persona}'s, not ${personaName()}'s; nothing was written`);
    // A lifecycle closes only through its commit step, which closes none with
    // no change yet (ADR-0073, a known limit): the hold is not spent on it.
    if (to === 'close' && !handoffClose && frontmatter.workflow_type === 'start') throw new Error(`${what}: a start lifecycle closes only through its commit step, which does not yet close one with no change: leave the hold to critique, or archive the lifecycle with ${commandPrefix()}resume; nothing was written`);
    const nowIso = isoUtc(now);
    const d = decodeRefineCap(frontmatter[REFINE_CAP_KEY]);
    if (d.state !== 'ok') throw new Error(`${what}: the refine-cap record ${d.state === 'absent' ? 'is absent: no hold was left' : `cannot be read (${d.diagnostic})`}; nothing was written`);
    const doc = d.doc;
    if (doc.run !== runId || doc.hold === null || doc.hold.gate !== gateId) throw new Error(`${what}: no follow-up hold of gate ${gateId} and refine run ${runId} is recorded; nothing was written`);
    if (doc.hold.consumed !== null) {
      if (doc.hold.consumed.to === to && doc.hold.consumed.decision_sha256 === decision) return { to, run: runId, gate_id: gateId, already: true };
      throw new Error(`${what}: the hold was left already, to ${doc.hold.consumed.to}${doc.hold.consumed.to === to ? ', with another note' : ''}; nothing was written`);
    }
    if (frontmatter.awaiting_owner_gate !== undefined) throw new Error(`${what}: the owner gate ${frontmatter.awaiting_owner_gate} is pending: it is resolved first; nothing was written`);
    const runs = decodeRefineRunsStrict(frontmatter[REFINE_RUNS_KEY]);
    const last = runs.state === 'ok' ? runs.doc.runs.at(-1) : null;
    if (last?.id !== runId || last.state !== 'incomplete' || last.ended_at !== doc.hold.run_ended_at) throw new Error(`${what}: refine run ${runId} is no longer the latest run, ended incomplete when the hold was left; nothing was written`);
    const next = structuredClone(doc);
    next.hold.consumed = { to, at: nowIso, decision_sha256: decision };
    frontmatter[REFINE_CAP_KEY] = encodeRefineCap(next);
    const start = frontmatter.workflow_type === 'start';
    const said = note === undefined ? '' : `${note.trim()}\n\n`;
    let text = `### Owner decision: leave the refine-cap hold (${gateId}) to ${to} at ${nowIso}\n\n${said}`;
    // Every destination but the manual handoff leaves the workflow open.
    if (!handoffClose) frontmatter.terminal_marker = false;
    if (to === 'critique') {
      applyNextStepWrite(frontmatter, resolveNextStepWrite({ kind: 'verb', verb: 'critique', confidence: 'HIGH' }, false));
      frontmatter.next_action = `Run ${commandPrefix()}critique on the deliverable as it stands after the follow-up`;
      if (start) {
        frontmatter.verb = 'critique';
        frontmatter.current_phase = holdLeavePhase('critique') ?? frontmatter.current_phase;
      }
    } else if (to === 'commit') {
      let out;
      try {
        out = applyRefineCommitOverride(frontmatter[REFINE_RUNS_KEY], frontmatter[REFINE_COMMIT_OVERRIDE_KEY], { runId, now: nowIso, noteSha256: sha256Cap(note.trim()) });
      } catch (err) {
        if (err instanceof RefineRunError) throw new Error(`${what}: ${err.message}`);
        throw err;
      }
      if (out.changed) frontmatter[REFINE_COMMIT_OVERRIDE_KEY] = out.raw;
      applyNextStepWrite(frontmatter, resolveNextStepWrite({ kind: 'commit', confidence: 'HIGH' }, false));
      frontmatter.next_action = `Commit the change as it stands (${commandPrefix()}commit): the owner decided to commit after incomplete refine run ${runId}`;
      if (start) {
        frontmatter.verb = 'refine';
        frontmatter.current_phase = holdLeavePhase('refine') ?? frontmatter.current_phase;
      }
      text = `### Owner decision: commit after incomplete refine run ${runId} at ${nowIso}\n\n${said}`;
    } else if (!handoffClose) {
      // The engineer's close: the workflow closes as it stands through its
      // commit surface's close, from the phase before the commit.
      applyNextStepWrite(frontmatter, resolveNextStepWrite({ kind: 'done', confidence: 'HIGH' }, false));
      frontmatter.next_action = `Close the workflow as it stands (${commandPrefix()}commit closes it without a commit when there is no change): the owner closed it after incomplete refine run ${runId}`;
      if (start) {
        frontmatter.verb = 'refine';
        frontmatter.current_phase = holdLeavePhase('refine') ?? frontmatter.current_phase;
      }
    } else {
      // K-1: with no commit surface, the close is the owner's manual handoff.
      // The run is incomplete, so no convergence-gated publish follows: the
      // lifecycle ends at handoff-complete, never at publish-needed.
      applyNextStepWrite(frontmatter, resolveNextStepWrite({ kind: 'done', confidence: 'HIGH' }, false));
      frontmatter.current_phase = HANDOFF_COMPLETE_PHASE;
      frontmatter.terminal_marker = true;
      frontmatter.next_action = `Hand the ${loadPersona({ require: ['deliverable_noun'] }).deliverable_noun} over as it stands: no publish follows incomplete refine run ${runId}`;
      text += `Manual handoff: refine run ${runId} ended incomplete, so no convergence-gated publish follows (ADR-0073, K-1). The deliverable is handed over as it stands, with the open findings the owner's handoff names.\n\n`;
    }
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [...(frontmatter.host_history ?? []), { host: writerHost, at: nowIso, event: 'updated' }];
    await writeWorkflow(workflowPath, frontmatter, appendToBody(body, text), ownership);
    return { to, run: runId, gate_id: gateId, already: false };
  }, { env, host: writerHost, writer: LANE_WRITERS.plain });
  // The manual handoff is a terminal transition: its handoff is emitted as
  // set-terminal's is, once the write landed and the lock was released.
  if (handoffClose && result.already === false) await emitPrimaryHandoff({ workflowPath, host: writerHost });
  return result;
}

/** Read-only: the refine-cap record as a reader sees it. */
export async function readRefineCap({ workflowPath }) {
  const { frontmatter } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  const d = decodeRefineCap(frontmatter[REFINE_CAP_KEY]);
  if (d.state !== 'ok') return { state: d.state, diagnostic: d.diagnostic, run: null, gate: null, hold: null, resolved: [], checks: [] };
  return { state: 'ok', diagnostic: null, run: d.doc.run, gate: d.doc.gate, hold: outstandingHold(d.doc), resolved: d.doc.resolved, checks: d.doc.checks };
}

// git's object id for `bytes` as the blob `path` would hold (its clean
// filter and line-ending conversion applied, as a capture adds it), or null.
function hashAsBlob(top, path, bytes) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  try {
    return execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', '-C', top, 'hash-object', '--path', path, '--stdin'], { input: bytes, env, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1024 * 1024 }).toString('utf8').trim();
  } catch {
    return null;
  }
}

// git's output as bytes, or null: an object's content, or a listing whose
// paths are read as bytes, never decoded where an invalid one would become
// U+FFFD.
function gitBytes(cwd, args, maxBuffer = 4 * 1024 * 1024, input = undefined) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  try {
    return execFileSync('git', ['--no-replace-objects', '--literal-pathspecs', '-C', cwd, ...args], { env, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'], maxBuffer });
  } catch {
    return null;
  }
}

// The attributes under which the bytes git stores for a path are not the
// bytes in the file, beyond the line endings ADR-0069's binding already
// ignores: a clean filter, `ident` (which collapses `$Id: ... $`) and a
// working-tree encoding. An edit such an attribute hides leaves the stored
// blob as it was, so it never shows as a changed path: every path of `tree`
// is checked, not only the changed ones. Any value but `unspecified` counts
// (`unset` too: `filter=unset` names a filter called "unset", and git
// prints it as it prints `-filter`). Null when none applies,
// `{ attr, path }` for the first path one applies to, `{ attr: 'unreadable' }`
// when git cannot say.
const KNOWN_LIMITS_MASKING_ATTRS = ['filter', 'ident', 'working-tree-encoding'];
function maskedPath(top, tree) {
  // A filter driver named "unspecified" is printed as no filter at all.
  const driver = gitStatus(top, ['config', '--name-only', '--get-regexp', '^filter\\.unspecified\\.']);
  if (driver === null) return { attr: 'unreadable', path: null };
  if (driver === 0) return { attr: 'filter', path: '(a filter driver named "unspecified")' };
  const list = gitBytes(top, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', tree], 256 * 1024 * 1024);
  if (list === null) return { attr: 'unreadable', path: null };
  let paths = 0;
  for (const b of list) if (b === 0) paths++;
  if (paths === 0) return null;
  const out = gitBytes(top, ['check-attr', '--stdin', '-z', ...KNOWN_LIMITS_MASKING_ATTRS], 1024 * 1024 * 1024, list);
  if (out === null) return { attr: 'unreadable', path: null };
  const fields = out.toString('latin1').split('\0');
  let seen = 0;
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (!KNOWN_LIMITS_MASKING_ATTRS.includes(fields[i + 1])) return { attr: 'unreadable', path: null };
    seen++;
    if (fields[i + 2] !== 'unspecified') return { attr: fields[i + 1], path: Buffer.from(fields[i], 'latin1').toString('utf8') };
  }
  // Each line names an attribute asked for, so a short answer is the only
  // way past the loop with less: counted, so a truncated listing never reads
  // as no rule.
  return seen === paths * KNOWN_LIMITS_MASKING_ATTRS.length ? null : { attr: 'unreadable', path: null };
}

// git's exit status for `args` (0, or 1 for "none found"), or null when it
// could not say (any other status, or no git).
function gitStatus(cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  try {
    execFileSync('git', ['--no-replace-objects', '-C', cwd, ...args], { env, stdio: 'ignore' });
    return 0;
  } catch (err) {
    return err.status === 1 ? 1 : null;
  }
}

// Whether `tree` holds a symbolic link anywhere, or null when it cannot be read.
function treeHasSymlink(top, tree) {
  const out = gitBytes(top, ['ls-tree', '-r', '-z', '--full-tree', tree], 256 * 1024 * 1024);
  if (out === null) return null;
  for (let at = 0; at < out.length;) {
    const endAt = out.indexOf(0, at);
    if (endAt === -1) return null;
    if (out.subarray(at, at + 7).toString('latin1') === '120000 ') return true;
    at = endAt + 1;
  }
  return false;
}

// Environment variables under which git reads a configuration or attributes
// this process's own git calls (which drop every GIT_* variable) would not,
// while the capture of the working tree keeps them: `core.filemode` or a
// filter set there would hold for one reading and not the other. Matched
// without regard to case, as git on Windows reads its environment.
const knownLimitsGitOverride = (env) => Object.keys(env).find((k) => /^GIT_(?:CONFIG|ATTR)/i.test(k)) ?? null;

// The blob `path` holds in `tree`: `{ blob, mode }`, `{ missing: true }` when
// the tree holds no regular file there, or null when git cannot say.
function treeBlob(top, tree, path) {
  const out = gitBytes(top, ['ls-tree', '-z', '--full-tree', tree, '--', path]);
  if (out === null) return null;
  const want = Buffer.from(path, 'utf8');
  for (let at = 0; at < out.length;) {
    const endAt = out.indexOf(0, at);
    if (endAt === -1) return null;
    const line = out.subarray(at, endAt);
    at = endAt + 1;
    const tab = line.indexOf(0x09);
    if (tab === -1) return null;
    if (!line.subarray(tab + 1).equals(want)) continue;
    const m = /^(\d{6}) (\w+) ([0-9a-f]+)$/.exec(line.subarray(0, tab).toString('latin1'));
    if (m === null) return null;
    if (m[2] !== 'blob' || (m[1] !== '100644' && m[1] !== '100755')) return { missing: true };
    return { blob: m[3], mode: m[1] };
  }
  return { missing: true };
}

// Whole seconds since the epoch of an ISO UTC time, or NaN.
const knownLimitsSecond = (iso) => Math.floor(Date.parse(iso) / 1000);

export const KNOWN_LIMITS_EVIDENCE_OUTCOMES = Object.freeze(['carried', 'left', 'not-comparable', 'unavailable']);

/**
 * ADR-0073 Decision 5, item 5 (K-3; implementation note of
 * 2026-12-11) — read-only: whether the only difference between the tree the
 * refine run's last settled pass was reviewed on and the working tree now is
 * the recorded Known limits writes, proved byte for byte. `expected` is
 * `{ limits: { "<path>": ["K-<n>", ...] } }`: the whole artifact scope, each
 * path with the full limit set it must hold. Every path the trees differ in
 * is checked, not only the scope's (ADR-0069's manifest: submodules shown,
 * state homes left out, a path that is not UTF-8 refused): one outside the
 * scope, added, deleted, of another type or mode, or changed by anything but
 * a chain of this run's applied operations recorded in a second after the
 * review's registration, back to the reviewed blob, is `left` (an unreviewed
 * change). Each scope path's limit set, and the owner resolution of each
 * accepted entry in it, is read from the captured tree, never from the live
 * file. Outcomes, worst first: `unavailable` (no settled pass, its evidence
 * attempt pruned from the review record or local-only with no tree, no git),
 * `not-comparable` (a record, tree, object or path that cannot be read, a
 * pending operation, `core.filemode` false, `core.symlinks` false with a
 * symbolic link in either tree, the working tree hashed with and without
 * `core.ignoreCase` giving two trees, a git configuration or attributes
 * override in the environment, an attribute on any path of the tree under
 * which git stores other bytes than the file's: a clean filter, `ident`, a
 * working-tree encoding), `left`, `carried`. ADR-0069's review binding is unchanged: this
 * is the evidence the refine-cap clear (S8) reads before exit (b), and a
 * commit surface for documents, when one exists, must apply the same carry.
 */
// `precheck`: the same judgment before the limits are written, so a limit
// is never written on evidence the clear will refuse. The limit set each
// path holds is not compared (the limits are not written yet), and a write
// still pending is the writer's to finish; everything else is judged as the
// clear judges it.
export async function knownLimitsEvidence({ workflowPath, repoRoot, runId, expected, boundAttempts = [], precheck = false, hooks = {} }) {
  if (expected === null || typeof expected !== 'object' || Array.isArray(expected) || Object.keys(expected).some((k) => k !== 'limits')
    || expected.limits === null || typeof expected.limits !== 'object' || Array.isArray(expected.limits) || Object.keys(expected.limits).length === 0) {
    throw new Error('known-limits-evidence: the expected file is not {"limits": {"<path>": ["K-<n>", ...]}} naming at least one path');
  }
  for (const [p, ids] of Object.entries(expected.limits)) {
    if (!isRepoPath(p) || !Array.isArray(ids) || !ids.every(isKnownLimitId) || new Set(ids).size !== ids.length) {
      throw new Error(`known-limits-evidence: the expected limits of ${JSON.stringify(p)} are not a repository-relative path with a list of distinct K-<n> ids`);
    }
    // A path the manifest leaves out (a state home) would hide every change
    // to it: it is no deliverable.
    if (isExcludedFromManifest(p) || /^\.git(?:\/|$)/i.test(p)) {
      throw new Error(`known-limits-evidence: ${JSON.stringify(p)} is in git's directory or a state home, not a deliverable`);
    }
  }
  if (typeof runId !== 'string' || runId === '') throw new Error('known-limits-evidence needs --run-id, the refine run whose last settled pass is the evidence');
  const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  const out = { outcome: null, run: runId, pass: null, attempt: null, reviewed_tree: null, current_tree: null, reasons: [], paths: [], limits: {} };
  const RANK = { carried: 0, left: 1, 'not-comparable': 2, unavailable: 3 };
  const end = (outcome, reason) => {
    if (reason !== undefined) out.reasons.push(reason);
    out.outcome = outcome;
    return out;
  };
  const record = decodeKnownLimits(frontmatter[KNOWN_LIMITS_KEY]);
  if (record.state !== 'ok' && record.state !== 'absent') return end('not-comparable', `record-unreadable:${record.diagnostic}`);
  const runs = decodeRefineRunsStrict(frontmatter[REFINE_RUNS_KEY]);
  if (runs.state === 'absent') return end('unavailable', 'no-refine-run');
  if (runs.state !== 'ok') return end('not-comparable', `refine-runs-unreadable:${runs.diagnostic}`);
  const run = runs.doc.runs.at(-1);
  if (run?.id !== runId) return end('unavailable', runs.doc.runs.some((r) => r.id === runId) ? 'run-not-latest' : 'no-such-run');
  const settled = run.passes.filter((p) => p.state === 'settled').sort((a, b) => a.number - b.number);
  const pass = settled.at(-1);
  if (pass !== undefined) {
    out.pass = pass.id;
    out.attempt = pass.attempt?.id ?? null;
  } else {
    // ADR-0073 Decision 3, exit (b) (implementation note of 2026-12-15) — a
    // run that stopped before any pass settled (two batches rejected
    // entirely) is judged on the critique that fed it: the one completed
    // last before the run started, as limitEvidenceProblem selects it.
    if ((run.rejected_batches ?? 0) < REJECTED_BATCHES_LIMIT) return end('unavailable', 'no-settled-pass');
    const critiques = critiqueEvidence(frontmatter);
    if (critiques === null) return end('not-comparable', 'critiques-unreadable');
    const fed = feedingCritique(critiques, run.started_at);
    if (fed === undefined) return end('unavailable', 'no-settled-pass');
    out.attempt = fed.id;
    // The decisions the clear reads name the attempt they were proposed on:
    // a critique selected again in its place (the bound one pruned since)
    // is no evidence of theirs.
    const bound = [...new Set(boundAttempts)];
    if (bound.length > 0 && (bound.length > 1 || bound[0] !== fed.id)) {
      out.attempt = bound.length === 1 ? bound[0] : null;
      return end('unavailable', `evidence-not-the-decision's:${bound.join('|')}`);
    }
  }
  const attempts = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]);
  if (attempts.state === 'later-version' || attempts.state === 'unreadable') return end('not-comparable', `review-attempts-unreadable:${attempts.diagnostic}`);
  const attempt = (attempts.doc?.attempts ?? []).find((a) => a?.id === out.attempt);
  if (attempt === undefined) return end('unavailable', 'evidence-attempt-pruned');
  if (isNoRunAttempt(attempt)) return end('unavailable', 'evidence-local-only');
  const reviewed = attempt.tree?.worktree_tree ?? null;
  if (reviewed === null) return end('unavailable', `evidence-no-tree:${attempt.tree_reason ?? 'none'}`);
  out.reviewed_tree = reviewed;
  // Writes recorded in a second after the review began are the only ones that
  // can explain a difference from the tree it reviewed: both times are read
  // to the second, so a write in the review's own second may have come before
  // it, and is not counted.
  const cutoff = typeof attempt.registered_at === 'string' ? knownLimitsSecond(attempt.registered_at) : NaN;
  if (!Number.isFinite(cutoff)) return end('not-comparable', 'evidence-attempt-undated');
  // The workflow's own checkout, as the writer requires it: another clone on
  // the same branch can hold the reviewed tree and tell nothing of this one.
  let root;
  try {
    root = knownLimitsRoot(repoRoot, workflowPath, frontmatter);
  } catch (err) {
    return end('not-comparable', `checkout-not-the-workflow's:${err.message}`);
  }
  if (!root.git) return end('unavailable', 'no-git');
  const override = knownLimitsGitOverride(process.env);
  if (override !== null) return end('not-comparable', `git-environment:${override}`);
  // The reads below fail on a missing tree too; this names the cause first.
  if (gitOut(root.top, ['cat-file', '-t', reviewed])?.trim() !== 'tree') return end('not-comparable', 'reviewed-tree-missing');
  const maskedEnd = (m) => end('not-comparable', m.attr === 'unreadable' ? 'attributes-unreadable' : `${m.attr}-attribute:${m.path}`);
  // The attributes are read before the capture, over the reviewed tree's
  // paths, and after it, over the captured tree's: a rule that masked a path
  // at the capture must have been added and removed between the two reads.
  const maskedBefore = maskedPath(root.top, reviewed);
  if (maskedBefore !== null) return maskedEnd(maskedBefore);
  const checkout = await workflowCheckout(root.top, frontmatter);
  if (!checkout.ok) return end(checkout.reason === 'not-a-git-checkout' ? 'unavailable' : 'not-comparable', checkout.reason === 'not-a-git-checkout' ? 'no-git' : checkout.reason);
  const top = checkout.top;
  // Every file hashed again, from an index with no stat data
  // (lib/peer-snapshot.mjs rehashWorkingTree): the capture copies the live
  // index, whose stat data git trusts, so an edit of the same size with its
  // times put back could be missing from its tree.
  // The tree is hashed twice, with the checkout's core.ignoreCase and with
  // case kept: under that setting a new file named as a tracked one but for
  // case is folded into it by the first, and an ignore rule matched but for
  // case excludes a path only from the first. Two trees that differ cannot
  // tell which is meant. Both are read whatever the setting, so no failed
  // read of it skips the second.
  let current;
  let strict;
  try {
    current = await rehashWorkingTree({ top, tree: checkout.tree });
    strict = await rehashWorkingTree({ top, tree: checkout.tree, keepCase: true });
  } catch (err) {
    return end('not-comparable', `checkout-unreadable:${err?.reason ?? err?.code ?? 'error'}`);
  }
  out.current_tree = current;
  // A known limit: a file on disk named as its index entry but for case keeps
  // the evidence not comparable until the two names agree again (rename the
  // file, or `git mv` the entry); a case-insensitive checkout reaches it only
  // through a rename outside git.
  if (strict !== current) return end('not-comparable', 'core-ignorecase-differs');
  if (hooks.afterCapture) await hooks.afterCapture();
  // With core.filemode false, a capture takes each mode from the index, not
  // the file: a mode change since the review would not show. With
  // core.symlinks false, a symbolic link in either tree is captured from the
  // index too: a link replaced by a file holding its target would not show.
  if (gitOut(top, ['config', '--type=bool', 'core.filemode'])?.trim() === 'false') return end('not-comparable', 'core-filemode-false');
  if (gitOut(top, ['config', '--type=bool', 'core.symlinks'])?.trim() === 'false') {
    const links = [reviewed, current].map((tree) => treeHasSymlink(top, tree));
    // Both trees were read already (the reviewed one above, the current one
    // written by the rehash): a failure here is unexpected, and named.
    if (links.includes(null)) return end('not-comparable', 'tree-unreadable');
    if (links.includes(true)) return end('not-comparable', 'core-symlinks-false');
  }
  const masked = maskedPath(top, current);
  if (masked !== null) return maskedEnd(masked);
  const manifest = manifestBetween(top, reviewed, current);
  if (manifest.entries === null) return end('not-comparable', manifest.reason === 'path-not-utf8' ? 'path-not-utf8' : 'diff-unreadable');
  const changes = [];
  for (const line of manifest.entries) {
    const tab = line.indexOf('\t');
    const m = /^(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])\d*$/.exec(tab === -1 ? '' : line.slice(0, tab));
    if (m === null) return end('not-comparable', 'diff-unreadable');
    changes.push({ oldMode: m[1], newMode: m[2], oldBlob: m[3], newBlob: m[4], status: m[5], path: line.slice(tab + 1) });
  }
  const scope = new Set(Object.keys(expected.limits));
  // Before a write, the documents this run already wrote limits in are judged
  // with the one about to be written, as the clear judges them all together.
  const runOps = (record.doc?.ops ?? []).filter((o) => o.run === runId);
  if (precheck) for (const o of runOps) scope.add(o.path);
  // A write a crash stopped before its rename may leave its temporary file:
  // the writer removes it when the block runs again, so it is no change.
  const pendingTmp = new Set(precheck ? runOps.filter((o) => o.state === 'pending' && typeof o.id === 'string')
    .map((o) => posix.join(posix.dirname(o.path), `.${posix.basename(o.path)}.${o.id}.tmp`)) : []);
  let worst = 'carried';
  const note = (entry) => {
    out.paths.push(entry);
    if (RANK[entry.outcome] > RANK[worst]) worst = entry.outcome;
  };
  // The full limit set each scope path holds in the captured tree, and the
  // owner resolution of each accepted entry there.
  for (const p of scope) {
    const want = [...(expected.limits[p] ?? [])].sort();
    const fail = (outcome, reason) => {
      out.limits[p] = { expected: want, found: null, match: false };
      note({ path: p, outcome, reason });
    };
    const at = treeBlob(top, current, p);
    if (at === null) {
      fail('not-comparable', 'tree-unreadable');
      continue;
    }
    if (at.missing) {
      fail('left', 'scope-path-missing');
      continue;
    }
    const bytes = gitBytes(top, ['cat-file', 'blob', at.blob], 64 * 1024 * 1024);
    if (bytes === null) {
      fail('not-comparable', 'blob-unreadable');
      continue;
    }
    let entries;
    try {
      entries = documentKnownLimitEntries(decodeDocumentText(bytes, p));
    } catch (err) {
      fail('not-comparable', `section-unreadable:${err.message}`);
      continue;
    }
    const found = entries.map((e) => e.id).sort();
    const match = precheck || (found.length === want.length && found.every((id, i) => id === want[i]));
    out.limits[p] = { expected: want, found, match };
    if (!match) note({ path: p, outcome: 'left', reason: 'limit-set-mismatch' });
    const unresolved = unresolvedAccepted(entries, body);
    if (unresolved.length > 0) note({ path: p, outcome: 'left', reason: `accepted-without-resolution:${unresolved.map((e) => e.id).join(',')}` });
  }
  const ops = record.doc.ops;
  // A write still pending on an artifact may or may not have reached it,
  // whether or not the file differs from the tree reviewed.
  for (const p of precheck ? [] : scope) {
    if (ops.some((o) => o.path === p && o.state === 'pending')) note({ path: p, outcome: 'not-comparable', reason: 'operation-pending' });
  }
  for (const c of changes) {
    if (c.status === 'A' && pendingTmp.has(c.path)) continue;
    const entry = { path: c.path, outcome: 'left', reason: null, operations: [] };
    if (!scope.has(c.path)) entry.reason = 'outside-scope';
    else if (c.status !== 'M') entry.reason = { A: 'added', D: 'deleted', T: 'type-changed' }[c.status] ?? `status-${c.status}`;
    else if (c.oldMode !== c.newMode) entry.reason = 'mode-changed';
    else if (c.oldMode !== '100644' && c.oldMode !== '100755') entry.reason = 'not-a-regular-file';
    if (entry.reason !== null) {
      note(entry);
      continue;
    }
    if (ops.some((o) => o.path === c.path && o.state === 'pending')) continue;
    let bytes;
    let current;
    try {
      bytes = readFileSync(join(top, c.path));
      current = decodeDocumentText(bytes, c.path);
    } catch {
      note({ ...entry, outcome: 'not-comparable', reason: 'not-text' });
      continue;
    }
    if (hashAsBlob(top, c.path, bytes) !== c.newBlob) {
      note({ ...entry, outcome: 'not-comparable', reason: 'changed-during-read' });
      continue;
    }
    // Back from the text now to the reviewed blob, one recorded operation of
    // this run at a time, each proved byte for byte.
    // Only applied operations: a pending one on this path stopped the walk
    // above, and a withdrawn one leaves the record.
    const afterReview = (o) => knownLimitsSecond(o.recorded_at) > cutoff;
    const mine = ops.map((o, index) => ({ o, index }))
      .filter(({ o }) => o.path === c.path && o.state === 'applied' && o.run === runId && afterReview(o))
      .reverse();
    let text = current;
    let below = Infinity;
    let proved = false;
    for (let step = 0; step <= mine.length; step++) {
      const blob = hashAsBlob(top, c.path, Buffer.from(text, 'utf8'));
      if (blob === null) {
        entry.outcome = 'not-comparable';
        entry.reason = 'blob-unhashable';
        break;
      }
      if (step > 0 && blob === c.oldBlob) {
        proved = true;
        break;
      }
      const sha = knownLimitsSha(text);
      const found = mine.find(({ o, index }) => index < below && o.to_sha256 === sha);
      if (found === undefined) {
        const other = ops.some((o) => o.path === c.path && o.to_sha256 === sha && o.run !== runId);
        const early = ops.some((o) => o.path === c.path && o.to_sha256 === sha && o.run === runId && !afterReview(o));
        entry.reason = other ? 'operation-of-another-run' : early ? 'operation-before-the-review'
          : (record.doc.dropped ? 'unrecorded-change-or-dropped-operation' : 'unrecorded-change');
        break;
      }
      const op = found.o;
      below = found.index;
      const prev = text.slice(0, op.cut) + op.from_region;
      const why = proveKnownLimitsOperation(prev, text, op);
      if (why !== null) {
        entry.reason = `operation-unproved:${why}`;
        break;
      }
      entry.operations.unshift(op.id);
      text = prev;
    }
    if (proved) {
      entry.outcome = 'carried';
      entry.reason = null;
    } else if (entry.reason === null) {
      entry.reason = 'unrecorded-change';
    }
    note(entry);
  }
  return end(worst);
}

/** A JSON file a subcommand reads whole, at most 256 KiB. */
export function readJsonFile(path, flag) {
  let text;
  try {
    if (statSync(path).size > 262144) throw Object.assign(new Error('larger than 262144 bytes'), { code: 'too large' });
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(`${flag}: cannot read ${path} (${err.code ?? err.message}); nothing was written`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${flag}: ${path} is not JSON (${err.message}); nothing was written`);
  }
}

/**
 * Read-only (ADR-0073 Decision 6, amendment of 2026-12-20, S12): where the
 * critique phase of a /<persona>:start lifecycle stands, the stage the
 * lifecycle critique reference's next block is for (lib/review-scope.mjs
 * lifecycleCritiqueStage). A ledger that cannot be read reads `unreadable`,
 * never as none.
 */
export async function readLifecycleCritique({ workflowPath, env = process.env, host = undefined }) {
  const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  const paths = reviewLedgerPaths(workflowPath, frontmatter.workflow_id);
  if (!paths) throw new Error(`lifecycle-critique-status: ${JSON.stringify(workflowPath)} is not a workflow file under the ${personaName()} state home`);
  const writerHost = validHost(host === undefined ? (env.AGENTIC_HOST || 'claude') : host);
  const autopilot = autopilotMode({ env, host: writerHost }).active;
  // Under an autopilot run, and for a workflow that is no lifecycle, nothing
  // here applies: the ledger is not read, so no fault of it stops the entry.
  let ledger = null;
  if (!autopilot && frontmatter.workflow_type === 'start') {
    try {
      ledger = await readReviewLedger(paths, frontmatter.workflow_id);
    } catch (err) {
      if (!(err instanceof ReviewScopeError)) throw err;
      ledger = { unreadable: true };
    }
  }
  const runs = projectRefineRuns(frontmatter[REFINE_RUNS_KEY]);
  // A follow-up hold a refine run left, not yet taken: the owner routes it
  // before another critique (an unreadable record is read as one).
  const capDoc = decodeRefineCap(frontmatter[REFINE_CAP_KEY]);
  const refineHold = capDoc.state === 'unreadable' ? true : capDoc.state === 'ok' && outstandingHold(capDoc.doc) !== null;
  return {
    workflow_type: frontmatter.workflow_type ?? null,
    persona: personaName(),
    verb: frontmatter.verb ?? null,
    phase: frontmatter.current_phase ?? null,
    ...lifecycleCritiqueStage({
      frontmatter,
      body,
      persona: personaName(),
      autopilot,
      refineHold,
      // An unreadable record is no run it can show closed: never entered over.
      refineOpen: runs.state !== 'ok' && runs.state !== 'absent' ? true : runs.open_run !== null,
      reentryPhase: holdLeavePhase('critique'),
      ledger,
    }),
  };
}

/** Read-only: what the review ledger says, or `{ ledger: false }`. */
export async function readReviewStatus({ workflowPath }) {
  const { frontmatter, paths, entries } = await reviewContext(workflowPath, 'review-status');
  let ledger;
  try {
    ledger = await readReviewLedger(paths, frontmatter.workflow_id);
  } catch (err) {
    if (!(err instanceof ReviewScopeError)) throw err;
    return { ledger: false, reason: 'unreadable-ledger' };
  }
  if (ledger === null) return { ledger: false };
  // A critique since the last close that never closed: its findings are only
  // in the notes, so refine works from those, as it always has.
  if (unclosedCritique(ledger)) return { ledger: false, reason: 'unclosed-critique' };
  // A critique ran that the ledger holds no generation for: the same.
  if (unrecordedCritique(ledger, entries, 0)) return { ledger: false, reason: 'unrecorded-critique' };
  return { ledger: true, ...reviewStatus(ledger) };
}

// A file of finding ids: a JSON array, or one id per line.
function readIdList(text) {
  const trimmed = text.trim();
  if (trimmed === '') return [];
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) throw new Error('the targets file is not a list');
    return parsed;
  }
  return trimmed.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
}

// ADR-0063 — the pointer of an owner gate a runbook sets names a section of
// the workflow file itself, so the script derives it from the file's path
// rather than having the runbook spell a repo-relative path. The result is
// checked by the same validator as a pointer given outright.
function resolveAwaitingOwnerPointer({ workflowPath, pointer, anchor }) {
  if (anchor === undefined) return pointer;
  if (pointer !== undefined) {
    throw new Error('pass either a pointer or an anchor, not both');
  }
  const absolute = resolvePath(String(workflowPath));
  const inferred = inferStorageFromWorkflowPath(absolute);
  if (!inferred || inferred.stateRoot.length === 0) {
    throw new Error(
      `cannot derive a pointer: ${JSON.stringify(workflowPath)} is not under the ${personaName()} state home; pass --pointer instead`,
    );
  }
  // ADR-0067 Decision 1(c): relative to the state root that holds the file.
  return `${absolute.slice(inferred.stateRoot.length + 1)}#${anchor}`;
}

// The awaiting_owner_* keys for a gate, checked before any lock is taken: a
// gate this persona cannot set is refused here (PC2b DD2), and so is a run id
// on a gate that is not a conflict gate (ADR-0067 Decision 8).
function resolveOwnerGateFields({ workflowPath, ownerGate, now }) {
  if (typeof ownerGate !== 'object' || ownerGate === null || Array.isArray(ownerGate)) {
    throw new Error('ownerGate must be an object { gate, pointer | anchor, since?, runId? }');
  }
  assertSettableOwnerGate(ownerGate.gate);
  const fields = {
    awaiting_owner_gate: ownerGate.gate,
    awaiting_owner_since: ownerGate.since ?? isoUtc(now),
    awaiting_owner_pointer: resolveAwaitingOwnerPointer({
      workflowPath, pointer: ownerGate.pointer, anchor: ownerGate.anchor,
    }),
  };
  if (ownerGate.runId !== undefined) {
    if (!CONFLICT_OWNER_GATES.has(ownerGate.gate)) {
      throw new Error(
        `only a conflict gate (${[...CONFLICT_OWNER_GATES].join(', ')}) records the run id of its synthesis; ` +
          `${ownerGate.gate} does not (ADR-0067 Decision 8)`,
      );
    }
    fields.awaiting_owner_run_id = ownerGate.runId;
  }
  validateSchema14Fields(fields);
  return fields;
}

// Under the file lock: one gate at a time. Setting the gate that is already
// set replaces its pointer and since; a different gate is refused. A
// workflow waiting on its owner is not complete, so an inherited terminal
// marker is turned off in the same write: otherwise the Stop hook could
// archive it once HEAD moved, burying the gate (gate 5 refuses that too).
// ADR-0067 Decision 8: every gate write sets the run id or deletes it, and
// returns the run id it replaced, whose task file the caller retires once the
// write has landed.
function applyOwnerGate(frontmatter, fields) {
  const current = frontmatter.awaiting_owner_gate;
  if (current !== undefined && current !== fields.awaiting_owner_gate) {
    throw new Error(
      `owner gate ${current} is already set on this workflow; it must be cleared before ${fields.awaiting_owner_gate} can be set`,
    );
  }
  // ADR-0074 Decision 4, item 1 — with dispatch_target off, critique-cap
  // stands only on an interactive critique count at its cap (an unreadable
  // count reads at its cap: a stop).
  if (fields.awaiting_owner_gate === 'critique-cap' && !capabilityOn('dispatch_target') && !interactiveCapState(frontmatter).at_cap) {
    throw new Error(
      `${personaName()} cannot set the owner gate critique-cap here: it belongs to dispatch_target, which ${personaName()} has off, ` +
        'and this workflow\'s interactive critique count has not reached its cap (ADR-0066 Decision 3, ADR-0074 Decision 4, item 1)',
    );
  }
  const replaced = frontmatter.awaiting_owner_run_id;
  Object.assign(frontmatter, fields);
  if (!('awaiting_owner_run_id' in fields)) delete frontmatter.awaiting_owner_run_id;
  if (frontmatter.terminal_marker === true) frontmatter.terminal_marker = false;
  validateSchema14Fields(frontmatter);
  return replaced !== undefined && replaced !== fields.awaiting_owner_run_id ? replaced : null;
}

// ADR-0073 Decision 3 (implementation note of 2026-12-15) — recurring-finding
// met inside an open refine run is set by the run's judgment and answered by
// refine's own writer, which map the answer onto the budget: the generic
// writers refuse it there (an unreadable record reads as a run open).
function refuseInsideRefineRun(frontmatter, verb, instead) {
  const runs = projectRefineRuns(frontmatter[REFINE_RUNS_KEY]);
  if (runs.state === 'absent' || (runs.state === 'ok' && runs.open_run === null)) return;
  throw new Error(
    `recurring-finding is not ${verb} here while ${runs.state === 'ok' ? `refine run ${runs.open_run.id} is open` : `the refine-run record cannot be read (${runs.diagnostic})`}: ` +
      `use ${instead} (ADR-0073 Decision 3)`,
  );
}

/**
 * ADR-0063 D6 — record that this workflow waits on an owner judgment. The
 * surface that pauses sets the gate. Only one gate is modelled at a time:
 * setting a gate while a different one is set is refused; setting the gate
 * that is already set replaces its pointer and since. Only the gates this
 * persona can set are accepted (settableOwnerGates). A conflict gate may name
 * the run whose synthesis set it (`runId`, ADR-0067 Decision 8: inside a
 * start lifecycle, which sets its gates this way); a gate set without one
 * deletes the key, and a re-set that names another run, or none, retires the
 * task file of the run it replaces.
 */
export async function setAwaitingOwner({
  workflowPath,
  host,
  gate,
  pointer,
  // `anchor` (exclusive with `pointer`) derives the pointer from the
  // workflow's own path: `<path relative to its repo root>#<anchor>`.
  anchor,
  since,
  runId,
  // The gate turns an inherited terminal marker off, a write of the handoff
  // held to the attempt mark (withFileLock, ADR-0068 Decision 5).
  env = process.env,
  now = new Date(),
}) {
  validateHost(host);
  const fields = resolveOwnerGateFields({ workflowPath, ownerGate: { gate, pointer, anchor, since, runId }, now });
  return withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    const nowIso = isoUtc(now);
    if (gate === 'recurring-finding') refuseInsideRefineRun(frontmatter, 'set', 'refine-cap --action judge, which sets it');
    const replacedRunId = applyOwnerGate(frontmatter, fields);
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event: 'updated' },
    ];
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    const retired = replacedRunId === null
      ? { retired: null, warning: null }
      : await retireConsensusTask(workflowPath, frontmatter.workflow_id, replacedRunId, ownership);
    return { frontmatter, workflowPath, retired };
  }, { env, host, writer: LANE_WRITERS.plain });
}

/**
 * ADR-0063 D6 / Q2 — the resolving surface clears the owner gate once the
 * owner has decided. The gate named must be the one that is set. The keys are
 * deleted, so the phase note appended here is where the resolution, and the
 * pointer and since that were cleared, remain on record. Under autopilot
 * (autopilotMode active) it refuses: only the owner resolves an owner gate.
 */
export async function clearAwaitingOwner({
  workflowPath,
  host,
  gate,
  // The next step the owner chose, written with the clear, so the
  // `owner-decision` next step the gate left behind does not linger.
  nextStep,
  // Or no next step at all: inside a /start lifecycle the lifecycle owns its
  // phase order, and its resume clears a recorded next step anyway.
  clearNextStep = false,
  // The next action that replaces the gate's "Owner: …" one, in the same
  // write, so a block that stops after the clear leaves no stale instruction.
  nextAction,
  // The owner's decision in words (the direction chosen, a deferral and its
  // reason). It lands in the resolved note of the same write.
  resolution,
  // C176 — further critique rounds the owner grants (an integer of 1 or
  // more), with a verb as the next step (refine): the limit becomes the
  // rounds counted plus the grant, in the same write. Taken only on the
  // critique-cap and peer-conflict gates; a clear that starts another round
  // at or over the limit without it is refused.
  grantCritiqueRounds,
  // ADR-0068 Decision 2, item 7 (N4) — a gate resolution is one operation
  // across its clear and the finish-verb after it: this clear opens it in an
  // operation directory (`openOperation`, the kind), or, given only the
  // directory, is a later write of the operation open there (the verb whose
  // Phase 0 opened it resolves the gate); the finish-verb, given the same
  // directory, closes it. With neither the clear is an operation of its own
  // one write. Inside a /start lifecycle, where no finish-verb follows, a clear
  // given Phase 0's directory is that operation's last write
  // (`closeOperation`).
  operationDir,
  openOperation,
  closeOperation = false,
  // ADR-0074 Decision 5, item 2 (C1) — the next step the clear writes
  // carries its detail (nextStepDetailPlan), a verb's or done's arguments
  // from `nextStepDetail` (`{ args, rationale }`); and `{ revision, digest
  // }`, the basis the check before this first write read, compared under the
  // lock before anything changes (BasisMovedError).
  recordDetail = false,
  nextStepDetail,
  basis,
  env = process.env,
  now = new Date(),
}) {
  validateHost(host);
  if (nextStepDetail !== undefined && !recordDetail) throw new Error('awaiting-owner-clear takes a next step detail only where it records one');
  if ((openOperation !== undefined || closeOperation) && (operationDir === undefined || operationDir === '')) {
    throw new Error('a clear opens or closes its operation in an operation directory: --open-operation and --close-operation take --operation-dir');
  }
  if (openOperation !== undefined && closeOperation) {
    throw new Error('a clear opens its operation or closes it, not both');
  }
  const nextStepWrite = resolveNextStepWrite(nextStep, clearNextStep);
  const detailPlan = recordDetail ? nextStepDetailPlan(nextStepWrite, nextStepDetail) : null;
  const expected = basisOf(basis);
  if (resolution !== undefined && (typeof resolution !== 'string' || resolution.trim().length === 0)) {
    throw new Error('resolution must be non-empty text when given');
  }
  if (autopilotMode({ env, host }).active) {
    throw new Error(
      `refused under autopilot (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}): only the owner resolves an owner gate (ADR-0063 Q2)`,
    );
  }
  validateEnumScalar('awaiting_owner_gate', gate, VALID_WORKFLOW_OWNER_GATES);
  // ADR-0073 Decision 3 — refine-cap's exits (a final pass, close with
  // limits, a route) are recorded with the refine run they resolve, by its
  // own writer only.
  if (DEDICATED_WRITER_OWNER_GATES.has(gate)) throw dedicatedWriterRefusal(gate, 'cleared');
  const loopStep = continuesCritiqueLoop(nextStep);
  if (grantCritiqueRounds !== undefined) {
    if (!Number.isInteger(grantCritiqueRounds) || grantCritiqueRounds < 1) {
      throw new Error(`the critique rounds a grant adds are an integer of 1 or more (got ${JSON.stringify(grantCritiqueRounds)})`);
    }
    if (gate !== 'critique-cap' && gate !== 'peer-conflict') {
      throw new Error(`a critique-round grant clears the critique-cap or peer-conflict gate, not ${gate} (C176)`);
    }
    if (!loopStep) {
      throw new Error('a critique-round grant goes with a verb as the next step (refine), the round it grants (C176)');
    }
  }
  // critique-cap has two exits: another round with a grant, or the owner's
  // acceptance of the open findings, the next step commit or done with a
  // resolution naming them. No next step at all is neither.
  if (gate === 'critique-cap' && !loopStep && !(['commit', 'done'].includes(nextStep?.kind) && resolution !== undefined)) {
    throw new Error(
      'critique-cap is cleared with another round (--grant-critique-rounds and the next step refine) or by accepting ' +
        'the open findings (the next step commit or done, with --resolution naming the findings accepted as known limits) (C176)',
    );
  }
  const operation = operationDir !== undefined && operationDir !== ''
    ? await prepareOperation({
      point: openOperation !== undefined ? 'open' : closeOperation ? 'close' : 'carry', kind: openOperation, operationDir, workflowPath, host, env, now,
    })
    : await prepareChildOperation({ point: 'once', kind: 'gate', workflowPath, host, env, now });
  // ADR-0074 Decision 6, item 5 — resolved before the lock (setTerminal's).
  const adviceCheckout = detailPlan !== null ? sessionCheckout(workflowPath) : null;
  return withOperation(operation, () => withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    assertFirstWriteBasis(frontmatter, body, expected, workflowPath);
    const current = frontmatter.awaiting_owner_gate;
    if (current === undefined) {
      throw new Error(`no owner gate is set on this workflow (asked to clear ${gate})`);
    }
    if (current !== gate) {
      throw new Error(`the owner gate set on this workflow is ${current}, not ${gate}`);
    }
    // ADR-0073 Decision 3 (implementation note of 2026-12-15) — inside an
    // open refine run, recurring-finding is answered on the run's budget, by
    // refine's own writer.
    if (gate === 'recurring-finding') refuseInsideRefineRun(frontmatter, 'cleared', 'refine-cap --action recurring --answer fix-now|defer');
    operation.inLock(frontmatter);
    const nowIso = isoUtc(now);
    // C176 — another round at or over the critique cap takes the owner's
    // grant, which sets the limit relative to the rounds counted.
    let granted = '';
    // A peer-conflict counts only on a critique: investigate's conflict starts
    // no critique round.
    const roundGate = loopStep && (gate === 'critique-cap' || (gate === 'peer-conflict' && frontmatter.verb === 'critique'));
    // ADR-0074 Decision 4, item 1 — the interactive count, told apart from
    // the autopilot one by the record, never by the caller's mode: a count at
    // its cap takes the grant (an unreadable one stops the clear), and a
    // grant raises every count at its cap.
    const interactive = interactiveCapState(frontmatter);
    if (roundGate && interactive.state === 'unreadable') {
      throw new Error(`the interactive critique count cannot be read (${interactive.diagnostic}): another round is not started on it (ADR-0074 Decision 4, item 1)`);
    }
    const interactiveAtCap = roundGate && interactive.state === 'current' && interactive.at_cap;
    const autopilotCap = roundGate && capabilityOn('dispatch_target');
    if (grantCritiqueRounds !== undefined && !autopilotCap && !interactiveAtCap) {
      throw new Error(`${personaName()} has no critique cap to grant rounds on here (dispatch_target off, and no interactive critique count at its cap; C176, ADR-0074 Decision 4, item 1): a grant is refused`);
    }
    // A grant given for the interactive count leaves an autopilot count that
    // has not reached its cap as it is: its limit is never lowered.
    const autopilotRounds = autopilotCap ? critiqueRounds(frontmatter, body) : null;
    if (autopilotCap && !(interactiveAtCap && autopilotRounds.rounds < autopilotRounds.limit)) {
      const r = autopilotRounds;
      if (grantCritiqueRounds !== undefined) {
        frontmatter.critique_round_limit = r.rounds + grantCritiqueRounds;
        granted = `Granted ${grantCritiqueRounds} further critique round${grantCritiqueRounds === 1 ? '' : 's'}: the critique cap is now ${frontmatter.critique_round_limit} (${r.rounds} counted).\n\n`;
      } else if (r.rounds >= r.limit) {
        throw new Error(
          `the critique cap is reached (${r.rounds} of ${r.limit} rounds): another round takes the owner's grant, ` +
            '--grant-critique-rounds <n> (C176)',
        );
      }
    }
    if (interactiveAtCap) {
      if (grantCritiqueRounds === undefined) {
        throw new Error(
          `the interactive critique cap is reached (${interactive.rounds} of ${interactive.limit} rounds): another round takes the owner's grant, ` +
            '--grant-critique-rounds <n> (ADR-0074 Decision 4, item 1)',
        );
      }
      frontmatter[CRITIQUE_ROUNDS_INTERACTIVE_KEY] = grantInteractiveRounds(frontmatter[CRITIQUE_ROUNDS_INTERACTIVE_KEY], grantCritiqueRounds);
      const now_ = interactiveCapState(frontmatter);
      granted += `Granted ${grantCritiqueRounds} further interactive critique round${grantCritiqueRounds === 1 ? '' : 's'}: the interactive critique cap is now ${now_.limit} (${now_.rounds} counted).\n\n`;
    }
    // ADR-0067 Decision 8 — the run id goes with the gate's other keys, and
    // the task file of that run is retired once this write has landed.
    const runId = frontmatter.awaiting_owner_run_id;
    const note =
      `### Owner gate resolved: ${gate} at ${nowIso}\n\n` +
      (resolution !== undefined ? `${resolution.trim()}\n\n` : '') +
      granted +
      `Cleared awaiting_owner (since ${frontmatter.awaiting_owner_since}, ` +
      `pointer ${frontmatter.awaiting_owner_pointer}${runId !== undefined ? `, run ${runId}` : ''}).\n\n`;
    for (const k of AWAITING_OWNER_KEYS) delete frontmatter[k];
    applyNextStepWrite(frontmatter, nextStepWrite);
    if (nextAction !== undefined) frontmatter.next_action = nextAction;
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event: 'updated' },
    ];
    const detail = await nextStepDetailFlags(frontmatter, detailPlan, { host, checkout: adviceCheckout, now });
    await writeWorkflow(workflowPath, frontmatter, appendToBody(body, note), ownership, { nextStep: nextStepWrite !== null, detail });
    const retired = runId === undefined
      ? { retired: null, warning: null }
      : await retireConsensusTask(workflowPath, frontmatter.workflow_id, runId, ownership);
    return { frontmatter, workflowPath, retired, basisChecked: expected !== null };
  }, { env, host, writer: writerOf(operation) }));
}

// How each gate this persona can set is resolved, named with the host's
// command sigil. The resolving surface clears the gate.
const OWNER_GATE_RESOLUTION = Object.freeze({
  'decide-conflict': (p) => `the owner selects a direction in ${p}decide, whose Owner selection step clears the gate`,
  // ADR-0067 Decision 8: critique and investigate stop on it in either mode.
  'peer-conflict': () => 'the owner rules on the contested items in the phase note (after the bounded consensus round proposed there, when it is run), then clears the gate with the ruling and the next step',
  'recurring-finding': (p) => `the owner decides to fix the finding now or defer it in ${p}refine, whose Owner decision step clears the gate (inside an open refine run, through state.mjs refine-cap --action recurring --answer fix-now|defer only)`,
  // commit_surface and dispatch_target gates, settable only with those on.
  'staging-set': (p) => `the owner confirms the staging set in ${p}commit, which clears the gate and then commits`,
  'pr-handling': () => 'the owner takes or declines the outward action (push, pull request), then clears the gate',
  // C176 — dispatch_target's, as pr-handling.
  'critique-cap': () => 'the owner grants further critique rounds (--grant-critique-rounds with the next step refine), or accepts the open findings as known limits (--resolution naming them, the next step commit), then clears the gate',
  // ADR-0073 Decision 3 — any persona's, set and cleared by refine's own
  // writer only (DEDICATED_WRITER_OWNER_GATES).
  'refine-cap': (p) => `the owner picks one exit in ${p}refine's Owner decision step, of those it offers for the run (ADR-0073 Decision 3 says which apply): a final pass (at most one per refine run), close with the open MAJOR findings as known limits (only when no blocker is open and the run's evidence allows it), or route the workflow (${p}decide, ${p}investigate or a follow-up the owner names), the one exit always open. Refine's own writer clears the gate with it (state.mjs refine-cap --action clear --gate-id <the gate's id> --exit a|b|c); only that writer clears it, and awaiting-owner-clear refuses it; clear it so before any downgrade, since an older release cannot (ADR-0073 Decisions 3 and 7)`,
  'scope-routing': () => 'the owner chooses the route the phase note recommends, then clears the gate',
});

// The rules an autopilot step follows (dispatch_target on, ADR-0063 D4),
// printed by autopilotPreflight's banner: one set for the verbs, one for the
// commit surface (commit_surface), the one step that commits or closes.
// C173 — the commit rules name the subject files the commit worker writes
// (the Autopilot block's subject.txt, or subject-<n>.txt per commit of a
// split), never the suggested subjects, which --mode autopilot refuses.
const AUTOPILOT_COMMIT_RULES =
  'this command is the one step that commits or closes the workflow. Run its ' +
  'Autopilot block — phase7-commit.mjs --mode autopilot — and nothing else: it ' +
  'commits with the subjects you write to its subject files (subject.txt, or ' +
  'subject-<n>.txt per commit of a split, each your own summary of the change, ' +
  'never the suggested subject), closes a done workflow without a commit, ' +
  'or stops at the staging-set owner gate. Never pass a confirm or bypass flag, ' +
  'push, or open a pull request: landing is the owner\'s. ' +
  'Rules: core/skills/_shared/references/autopilot-mode.md.';
const AUTOPILOT_RULES =
  'ceremony gates auto-pass. Do not offer a presentation mode (present in batch); ' +
  'proceed with the recommended option instead of asking; carry only CRITICAL and ' +
  'MAJOR findings into refine, and from a subtask\'s second critique only CRITICAL ' +
  'and frequent-path MAJOR ones (a rare-path MAJOR is deferred as a known limit); ' +
  'a critique at the critique cap defers every MAJOR left open as a known limit and ' +
  'proceeds, and ends at the critique-cap owner gate only with a CRITICAL, recurring, ' +
  'peer-contested or veto finding open; end the verb with finish-verb, which records ' +
  'next_step and leaves the terminal marker unset; never run git commit, push, or ' +
  'open a pull request; when a genuine owner judgment is needed, record the owner ' +
  'gate and stop. Rules: core/skills/_shared/references/autopilot-mode.md.';
// ADR-0068 Decision 5 — the verb banner's last sentence, the one signal a
// step's runbook names for which branch of its long-check guidance applies.
const AUTOPILOT_VERIFY_OFFERED =
  'This run offers verification: run only quick checks in this step, never wait ' +
  'for the heavy-work lock, and hand the long ones (the whole test suite, a broad ' +
  'npm test, mutation runs) to the driver with the finalize\'s verify form ' +
  '(verify-request.json).';
const AUTOPILOT_VERIFY_NOT_OFFERED =
  'This run does not offer verification: run the checks this step needs in it, ' +
  'and end with the verb form.';

/**
 * A verb's (or the commit surface's) Phase 0 check, before any write: the run
 * mode and any owner gate set on the workflow. Pure apart from reading the
 * workflow file.
 *
 * - autopilot (autopilotMode active), no gate: the rules banner;
 * - autopilot, a gate: refuse — an autopilot step never resolves an owner gate;
 * - AGENTIC_AUTOPILOT naming a run that autopilotMode ignores: one line on
 *   stderr saying so; the command runs interactively;
 * - interactive, a gate: a notice naming the gate, its pointer and how it is
 *   resolved, for the command to put to the owner before it continues;
 * - interactive, no gate: nothing (interactive output is unchanged).
 */
export async function autopilotPreflight({
  workflowPath,
  host = 'claude',
  // `verb` for the verbs, `commit` for the commit surface (commit_surface),
  // whose rules differ: it is the one surface that commits and closes.
  surface = 'verb',
  env = process.env,
  // The checkout the offer's declaration is read from (verifyOffer).
  cwd = process.cwd(),
  scriptPath = fileURLToPath(import.meta.url),
}) {
  validateHost(host);
  if (surface !== 'verb' && surface !== 'commit') {
    throw new Error(`surface must be verb or commit (got ${JSON.stringify(surface)})`);
  }
  if (surface === 'commit') requireCapability('commit_surface', 'autopilot-preflight --surface commit');
  const mode = autopilotMode({ env, host });
  let gate = null;
  if (typeof workflowPath === 'string' && workflowPath.length > 0) {
    const { frontmatter } = await readWorkflow(workflowPath);
    if (frontmatter.awaiting_owner_gate !== undefined) {
      gate = {
        gate: frontmatter.awaiting_owner_gate,
        since: frontmatter.awaiting_owner_since,
        pointer: frontmatter.awaiting_owner_pointer,
        lifecycle: frontmatter.workflow_type === 'start',
      };
    }
  }
  if (mode.active && gate) {
    return {
      mode: 'autopilot',
      gate,
      refuse: true,
      stdout: '',
      stderr:
        `✗ owner gate ${gate.gate} is set on this workflow since ${gate.since} ` +
        `(${gate.pointer}); an autopilot step never resolves an owner gate ` +
        '(ADR-0063 Q2). Stop here: the owner resolves it.\n',
    };
  }
  if (mode.active) {
    // ADR-0068 Decision 5 — a verb's banner says whether this run offers
    // verification, the signal its runbooks' long-check guidance and verify
    // form name; the commit surface hands no checks over.
    const offer = surface === 'verb' ? verifyOffer({ env, host, cwd }) : null;
    const verification = offer === null ? ''
      : offer.on ? ` ${AUTOPILOT_VERIFY_OFFERED}`
        : ` ${AUTOPILOT_VERIFY_NOT_OFFERED}`;
    return {
      mode: 'autopilot',
      gate: null,
      refuse: false,
      verify_offered: offer === null ? undefined : offer.on,
      stdout: `Autopilot run ${env.AGENTIC_AUTOPILOT} (ADR-0063 D4): ${surface === 'commit' ? AUTOPILOT_COMMIT_RULES : AUTOPILOT_RULES}${verification}\n`,
      stderr: '',
    };
  }
  const stderr = mode.ignored ? `${mode.reason}\n` : '';
  if (!gate) return { mode: 'interactive', ignored: mode.ignored, gate: null, refuse: false, stdout: '', stderr };
  const prefix = host === 'codex' ? `$${personaName()}:` : commandPrefix();
  // A gate met inside a start lifecycle is resolved there, never through a
  // verb's own resolver, whose finish-verb would close the lifecycle early
  // (PC2b Review of code step 6).
  // A gate with a dedicated writer is resolved through it, inside a lifecycle
  // too (ADR-0073 Decision 3: its route moves the lifecycle's position), and
  // never by the hand clear below, which refuses it.
  // recurring-finding met inside a refine run is answered by refine's own
  // writer too (ADR-0073 Decision 3): the refine-cap record holds its gate.
  const capGate = gate.gate === 'recurring-finding' ? (await readRefineCap({ workflowPath }).catch(() => null))?.gate : null;
  const dedicated = DEDICATED_WRITER_OWNER_GATES.has(gate.gate) || capGate?.kind === 'recurring-finding';
  const how = gate.lifecycle && !dedicated
    ? `the owner resolves it, then ${prefix}start resumes the lifecycle, clearing the gate with the phase it continues at`
    : OWNER_GATE_RESOLUTION[gate.gate]?.(prefix) ?? 'the owner resolves it, then clears the gate';
  // ADR-0067 Decision 8 — a conflict gate whose task file is current proposes
  // a bounded consensus round before the owner decides. The owner runs it.
  const proposal = CONFLICT_OWNER_GATES.has(gate.gate) ? await consensusProposal({ workflowPath, host }) : null;
  return {
    mode: 'interactive',
    ignored: mode.ignored,
    gate,
    refuse: false,
    stdout:
      `Owner gate ${gate.gate} is pending since ${gate.since}: ${gate.pointer}.\n` +
      `Put it to the user before this command continues: ${how}.\n` +
      (proposal?.current
        ? `Proposed first, for the owner to run: a bounded consensus round on the contested items, ${proposal.command}\n`
        : '') +
      (dedicated ? '' : `Clearing it by hand once it is resolved, with the next step the owner chose ` +
      `and its action, which replaces the gate's (PC3b); write the owner's decision ` +
      `and the next step's action each to a file with your file-writing tool, never ` +
      `on the command line (ADR-0059 amendment (j)), in a private directory made ` +
      `with node "${scriptPath}" tmpdir-make --kind text (ADR-0059 Decision 9): ` +
      `node "${scriptPath}" awaiting-owner-clear --workflow-path "${workflowPath}" ` +
      `--host ${host} --gate ${gate.gate} --next-step-kind <verb|commit|done> ` +
      `--next-step-confidence HIGH [--next-step-verb <verb>] --resolution-file <decision file> ` +
      `--next-action-file <action file>\n` +
      `Once the clear succeeded, nothing reads the two files again: release their ` +
      `directory with the release block of ${join(dirname(dirname(scriptPath)), 'core', 'skills', '_shared', 'references', 'entry-routing-contract.md')} ` +
      `§ Owner gates, never by hand (ADR-0059 Decision 10); a clear that refused keeps it for the retry.\n`),
    stderr,
  };
}

// -----------------------------------------------------------------------------
// ADR-0068 Decision 2 — the persona's half of hold and release (the
// implementation note of 2026-10-25). Every rule here is inert until a
// hold-aware orchestrator marks the macro's holds directory (N2): until then
// the persona writes as today and refuses nothing (item 9).

/**
 * The macro, subtask and holds directory a workflow is a child of, or null:
 * only with dispatch_target on, for a workflow that records the dispatch
 * linkage (parent_workflow, originating_subtask) in their forms.
 */
function macroChildOf(workflowPath, frontmatter) {
  if (!capabilityOn('dispatch_target')) return null;
  const macroId = frontmatter.parent_workflow;
  const subtaskId = frontmatter.originating_subtask;
  if (!isSafeMacroId(macroId) || !isSafeSubtaskId(subtaskId)) return null;
  const stateRoot = workflowStateRoot(workflowPath) ?? dirname(workflowPath);
  return { macroId, subtaskId, mainRoot: holdsMainRoot(stateRoot) };
}

/**
 * Decision 2, item 6 — why a verb's last write keeps a macro's child open, or
 * null when it closes it as today. Open while the subtask's hold applies, it
 * has a kept park, or a run of its macro is live (N3), and while the holds
 * directory cannot be read (whether it holds a hold cannot be told). Nothing
 * keeps it open before a hold-aware orchestrator ran for the macro (N2).
 */
export async function holdKeepsOpen(workflowPath, { probe } = {}) {
  const { frontmatter } = await readWorkflow(workflowPath);
  return holdKeepsOpenOf(workflowPath, frontmatter, { probe });
}

/**
 * ADR-0073 Decision 5, item 2 (implementation note of 2026-12-13) — whether
 * a standalone refine that completes with known limits keeps its workflow
 * open: an engineer verb-chain refine whose next step is commit, while the
 * code limits record lists a limit or cannot be read. Its workflow stays
 * active, with the next step commit and no terminal marker, so the Stop hook
 * does not archive it before /engineer:commit, which needs an active
 * workflow, reads the record. `{why, kind: 'limits'}`, or null.
 */
export function limitsKeepOpenOf(frontmatter, nextStep) {
  if (!capabilityOn('commit_surface')) return null;
  if ((frontmatter.workflow_type ?? 'verb-chain') !== 'verb-chain' || frontmatter.verb !== 'refine') return null;
  if (nextStep?.kind !== 'commit') return null;
  const limits = activeCodeLimits(decodeCodeLimits(frontmatter[CODE_LIMITS_KEY]));
  if (Array.isArray(limits) && limits.length === 0) return null;
  return {
    kind: 'limits',
    why: limits === null
      ? `the code limits record cannot be read, so the workflow stays open for ${commandPrefix()}commit, which refuses it until it can (ADR-0073 Decision 5, item 2)`
      : `the refine run left ${limits.length} known limit${limits.length === 1 ? '' : 's'} (${limits.map((e) => e.id).join(', ')}), which ${commandPrefix()}commit lists in the commit body: run it next (ADR-0073 Decision 5, item 2)`,
  };
}

/**
 * ADR-0073 Decisions 1 and 3 — why a refine's last write may not close the
 * workflow, or null: its refine run is still open (a pass unsettled, or
 * settled and not judged), or the record of runs cannot be read. Only the
 * judgment, or the owner's clear, ends a run. A workflow another verb took
 * over since is not held: its run was left behind, and that verb's close is
 * its own. A refine that records no run (a lifecycle's, an autopilot's) reads
 * absent.
 */
export function refineRunKeepsOpen(frontmatter) {
  if (frontmatter.verb !== 'refine') return null;
  const runs = projectRefineRuns(frontmatter[REFINE_RUNS_KEY]);
  if (runs.state === 'absent') return null;
  if (runs.state !== 'ok') return `the refine-run record cannot be read (${runs.diagnostic}), so an open refine run cannot be ruled out`;
  if (runs.open_run === null) return null;
  const { id, open_pass: pass } = runs.open_run;
  return `refine run ${id} is open (${pass !== null ? `its pass ${pass.id} is not settled` : 'its last pass is not judged'}): settle and judge it first (core/skills/_shared/references/bounded-refine.md)`;
}

function holdKeepsOpenOf(workflowPath, frontmatter, { probe } = {}) {
  const child = macroChildOf(workflowPath, frontmatter);
  if (child === null) return null;
  const facts = laneHoldFacts({
    ...child, branch: frontmatter.git_baseline?.branch ?? '', workflowId: frontmatter.workflow_id, probe,
  });
  if (facts.activation.state === 'inactive') return null;
  if (facts.activation.state === 'unreadable') return { why: `the holds directory cannot be read (${facts.activation.error})` };
  if (facts.applies.applies) return { why: `subtask ${child.subtaskId} is held: ${facts.applies.why}` };
  if (facts.park.kept) return { why: `subtask ${child.subtaskId} has ${facts.park.why}` };
  if (facts.run.live) return { why: `a run of ${child.macroId} is live: ${facts.run.why}` };
  return null;
}

// The frontmatter fields a snapshot writes (snapshot(): updated_at,
// last_snapshot, a host_history entry of event snapshot; writeWorkflow:
// verify_handoff, verify_attempt), which the content digest leaves out.
export const CONTENT_DIGEST_SCHEMA = 'agentic-workflow-content-digest-1';

/**
 * ADR-0074 Decision 7, item 2 (implementation note of 2026-12-06) — the
 * publication digest a next step's detail records (lib/continuation-records.mjs):
 * sha256 of the whole workflow (the frontmatter, the carried unknown keys and
 * the body as assembleWorkflowFile writes it) but three things:
 * - every continuation record (PERSONA_CONTINUATION_KEYS): the next step's
 *   two companions, and the workflow-scoped records (`revision`, the claim,
 *   the counters, the allowances, the approvals), which are bookkeeping about
 *   carrying the next step out, not a change to it. The claim that reserves
 *   a step and moves the revision leaves its detail fresh, so a resume after
 *   a crash can still replay it (critique of 2026-12-06, C1-F1).
 * - what a write changes without changing the workflow, as contentDigest
 *   leaves it out: the two fields every write stamps as it assembles the file
 *   (`verify_handoff`, `verify_attempt`), `updated_at`, and a snapshot's
 *   `last_snapshot` and `host_history` event, so the Stop hook's snapshot at
 *   a turn's end keeps the companions fresh for the next session.
 * Each carried unknown key is hashed as the key it is (its parsed scalar,
 * beside the known keys), so a reader that knows the key and one that carries
 * it compute the same digest (C1-F3).
 * A writer computes it over the record as it reads back from the text it is
 * about to write (parseWorkflowFile of what assembleWorkflowFile gives), never
 * over the record in memory: a value the serializer spells another way (a
 * null `next_action` written as `""`) would give a digest no reader of the
 * written file computes (C2-F2). A reader computes it over the file it read. Any other later write, by any writer (its phase note, its
 * `host_history` event, its next step), moves it, so the companions read
 * stale.
 */
export function publicationDigest(frontmatter, body) {
  const fm = { ...frontmatter };
  for (const k of [...PERSONA_CONTINUATION_KEYS, 'verify_handoff', 'verify_attempt', 'updated_at', 'last_snapshot']) delete fm[k];
  if (Array.isArray(fm.host_history)) fm.host_history = fm.host_history.filter((event) => event?.event !== 'snapshot');
  // A carried key as the key it is: its scalar parsed as a reader that knows
  // it parses it (parseScalar), defined as an own member whatever its name.
  // An entry with no raw text (one a caller built) is taken as the line the
  // serializer writes for it (yamlScalar), so the digest before the write and
  // after the read agree.
  for (const { key, value, raw } of frontmatter[FORWARD_COMPAT_UNKNOWNS] ?? []) {
    const parsed = parseScalar(typeof raw === 'string' ? raw : yamlScalar(value));
    Object.defineProperty(fm, key, { value: parsed, enumerable: true, writable: true, configurable: true });
  }
  // The body as written: leading blank lines dropped (every write adds one),
  // and a final newline added where it lacks one (assembleWorkflowFile).
  const text = String(body ?? '').replace(/^\n+/, '');
  const written = text.endsWith('\n') ? text : `${text}\n`;
  return createHash('sha256').update(canonicalJson({ frontmatter: fm, body: written })).digest('hex');
}

// The profiles the persona declares, by verb.
function personaVerbProfiles() {
  const verbs = loadPersona().verbs ?? {};
  return Object.fromEntries(Object.entries(verbs).map(([v, d]) => [v, Array.isArray(d?.profiles) ? d.profiles : []]));
}

/** ADR-0074 Decision 7, item 2 — every continuation record as a reader sees it. */
export function continuationProjection(frontmatter, body) {
  const verbProfiles = personaVerbProfiles();
  // A record nested deeper than the digest can walk (a hand-made one) has no
  // digest: its companions read stale, and the workflow still reads.
  let digest = null;
  try { digest = publicationDigest(frontmatter, body); } catch { digest = null; }
  return projectContinuation(frontmatter, { digest, verbProfiles });
}

/**
 * N6 — the workflow part of a release's content digest: the sha256 of the
 * parsed frontmatter without the fields a snapshot writes, the forward-compat
 * carrier included (each unknown key with its raw scalar), and of the body as
 * stored, its leading blank lines left out. A snapshot leaves it unchanged, whoever re-serializes the file; any
 * other change moves it.
 */
export async function contentDigest(workflowPath) {
  const text = await readFile(workflowPath, 'utf8');
  const { frontmatter, body } = parseWorkflowFile(text);
  const fm = { ...frontmatter };
  delete fm.updated_at;
  delete fm.last_snapshot;
  // A snapshot is a write of the workflow (writeWorkflow), so it stamps the
  // handoff generation and, under an autopilot run, moves the attempt mark on
  // (markAttempt, stampHandoff): both are left out, as fields a snapshot writes.
  delete fm.verify_handoff;
  delete fm.verify_attempt;
  if (Array.isArray(fm.host_history)) fm.host_history = fm.host_history.filter((h) => h?.event !== 'snapshot');
  const unknowns = (frontmatter[FORWARD_COMPAT_UNKNOWNS] ?? []).map((u) => ({ key: u.key, raw: u.raw }));
  // Every write puts one more blank line between the frontmatter and the body
  // (assembleWorkflowFile), so the body's leading blank lines are left out.
  const digest = createHash('sha256').update(canonicalJson({ frontmatter: fm, unknowns, body: body.replace(/^\n+/, '') })).digest('hex');
  return { schema: CONTENT_DIGEST_SCHEMA, digest };
}

/** N8 — what the persona's half of the holds answers to the driver's floor. */
export function holdCapability() {
  return { capability: HOLD_PERSONA_CAPABILITY, protocol: HOLDS_PROTOCOL };
}

/**
 * Decision 2, item 7 — why the Stop hook's sweep, which archives a terminal
 * workflow of a branch no worktree has checked out, leaves a macro's child
 * alone, or null. Its open operation is another session's: once a hold-aware
 * orchestrator runs (N2), the sweep never archives beside it, nor while the
 * holds directory cannot be read; the operation's own session ends it, or
 * the owner clears it (`writer-clear`) and the next sweep archives the child.
 * Inactive, it archives as before.
 */
export function sweepLeavesChild(workflowPath, frontmatter) {
  const child = macroChildOf(workflowPath, frontmatter);
  if (child === null) return null;
  const activation = readActivation(child.mainRoot, child.macroId);
  if (activation.state === 'inactive') return null;
  if (activation.state === 'unreadable') return `the holds directory of ${child.macroId} cannot be read (${activation.error})`;
  // A document of a later version cannot be read for its operations: they
  // are taken as open.
  const doc = frontmatter[PERSONA_OPERATIONS_KEY];
  if (doc !== undefined && doc.v > PERSONA_OPERATIONS_VERSION) return `its ${PERSONA_OPERATIONS_KEY} is a later version (v ${doc.v})`;
  // An entry of the child, or a record of the lane with no .cleared beside it
  // (one published before its first write, or left by a crash), as the
  // orchestrator counts it.
  const open = otherOpenOperation(child, null, doc?.ops ?? []);
  if (open !== null) return `${open} is open in its lane`;
  // Nor, with none open, a child its owner holds: the sweep is no operation.
  return laneWriterRefusal(workflowPath, frontmatter);
}

/**
 * Decision 2, item 7 — the inventory of the writers of a workflow: every lock
 * of one names its class (withFileLock's `writer`), so a writer with no class
 * of its own is `plain`.
 *
 * - `plain`: refused in a held lane outside any persona operation
 *   (laneWriterRefusal).
 * - `operation`: a step of a persona operation, which admits it (N4).
 * - `snapshot`: the Stop and PreCompact snapshot, which writes only the fields
 *   the content digest leaves out (N6): not a writer the release excludes.
 * - `settlement`: the settlement of a run the child records pending or
 *   settled: a step running when the hold was set still settles (item 4), and
 *   the handoff waits for it. Of any other run it is `plain`.
 * - `machine`: a result, end or pass of the driver's verification batch, which
 *   started before the hold (item 4).
 * - `job`: a batch's start or restart, refused while the subtask's hold
 *   applies whatever operation is open: no machine job starts in a held lane
 *   (item 3).
 * - `create`: a bootstrap, judged once its workflow is written
 *   (createWorkflowUnderLock).
 * - `destination`: an archive's destination, which holds no live workflow.
 */
export const LANE_WRITERS = Object.freeze({
  plain: 'plain',
  operation: 'operation',
  snapshot: 'snapshot',
  settlement: 'settlement',
  machine: 'machine',
  job: 'job',
  create: 'create',
  destination: 'destination',
});
const LANE_WRITER_CLASSES = new Set(Object.values(LANE_WRITERS));
// The classes a held lane judges; the others are judged elsewhere or exempt.
const LANE_WRITERS_CHECKED = new Set([LANE_WRITERS.plain, LANE_WRITERS.settlement, LANE_WRITERS.job]);

// The class of a write an operation may step: `operation` when the command
// has one, else `plain`.
const writerOf = (operation) => (operation.id === null ? LANE_WRITERS.plain : LANE_WRITERS.operation);

/**
 * Decision 2, item 7 — why a write of class `writer` (LANE_WRITERS) of the
 * macro's child `frontmatter` is refused, or null. Every command that writes a
 * macro's child is a persona operation or refuses in a held lane: a `plain`
 * write is refused while the subtask's hold applies (N3) and no operation is
 * open on the child (an entry the owner has not cleared), and while the holds
 * directory cannot be read with none open (whether the subtask is held cannot
 * be told). Inert before a hold-aware orchestrator ran for the macro (N2).
 */
export function laneWriterRefusal(workflowPath, frontmatter, { writer = LANE_WRITERS.plain, runId = null } = {}) {
  if (!LANE_WRITERS_CHECKED.has(writer)) return null;
  const child = macroChildOf(workflowPath, frontmatter);
  if (child === null) return null;
  if (writer === LANE_WRITERS.settlement && typeof runId === 'string'
    && [frontmatter.pending_ensemble, frontmatter.ensemble_results].some((rows) => Array.isArray(rows) && rows.some((e) => e?.run_id === runId))) {
    return null;
  }
  const { mainRoot, macroId, subtaskId } = child;
  const activation = readActivation(mainRoot, macroId);
  if (activation.state === 'inactive') return null;
  // A write of an operation open on the child: the command that opened it,
  // or one it runs (a review ledger, a manifest entry, a peer's launch).
  const doc = frontmatter[PERSONA_OPERATIONS_KEY];
  const later = doc !== undefined && doc.v > PERSONA_OPERATIONS_VERSION;
  // No machine job starts in a held lane, whatever operation is open (item 3).
  const job = writer === LANE_WRITERS.job;
  if (!job && !later && (doc?.ops ?? []).some((o) => !operationCleared(mainRoot, macroId, subtaskId, o.id))) return null;
  if (activation.state === 'unreadable') {
    return `the holds directory of ${macroId} cannot be read (${activation.error}), so whether subtask ${subtaskId} is held cannot be told` +
      (job ? '' : `, and no persona operation is open on ${frontmatter.workflow_id}`);
  }
  const applies = holdApplies(readOwnerHold(mainRoot, macroId, subtaskId), {
    branch: frontmatter.git_baseline?.branch ?? '', workflowId: frontmatter.workflow_id ?? null,
  });
  if (!applies.applies) return null;
  if (job) return `subtask ${subtaskId} of ${macroId} is held (${applies.why}), and no machine job starts in a held lane (item 3)`;
  return later
    ? `subtask ${subtaskId} of ${macroId} is held (${applies.why}), and the operations of ${frontmatter.workflow_id} are a later ` +
      `version (v ${doc.v}) than this ${personaName()} reads`
    : `subtask ${subtaskId} of ${macroId} is held (${applies.why}), and no persona operation is open on ${frontmatter.workflow_id}`;
}

// withFileLock's check, holding the workflow's lock: a path with no workflow
// yet (a create's, an archive's destination) is no write of a child.
async function admitLaneWriter(workflowPath, { writer, runId }) {
  if (!LANE_WRITERS_CHECKED.has(writer)) return;
  if (!capabilityOn('dispatch_target')) return;
  let text;
  try {
    text = await readFile(workflowPath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    throw err;
  }
  const refusal = laneWriterRefusal(workflowPath, parseWorkflowFile(text).frontmatter, { writer, runId });
  if (refusal !== null) throw laneWriterError(refusal);
}

// The code a launch helper reads to stop before it spawns anything.
export const LANE_WRITER_REFUSED = 'AGENTIC_LANE_WRITER_REFUSED';
const laneWriterError = (refusal) => Object.assign(operationRefusal(
  `${refusal}: a write of a held lane's child outside a persona operation is refused. Work the lane through its ` +
    `active child's verbs, /engineer:commit or a gate resolution, or have the owner release it; nothing was written`,
), { code: LANE_WRITER_REFUSED });

// --- persona operations (N4) --------------------------------------------------
//
// An operation runs from a command's first write of a macro's child to its
// last. Its id travels between the command's shell blocks in a transport file
// the first write leaves in the command's operation directory
// (`--operation-dir`), and stays on the child (persona_operations) while open.
// A command passes no directory, or works on no macro's child: no operation,
// and every write is as before.

const operationRefusal = (message) => new Error(`${message} (ADR-0068 Decision 2, item 7)`);

// The child's open operations, or a refusal for a document of a later
// version, which this persona carries but never rewrites.
function childOperations(frontmatter) {
  const doc = frontmatter[PERSONA_OPERATIONS_KEY];
  if (doc === undefined) return [];
  if (doc.v > PERSONA_OPERATIONS_VERSION) {
    throw operationRefusal(
      `${PERSONA_OPERATIONS_KEY} of ${frontmatter.workflow_id} is a later version (v ${doc.v}) than this ` +
        `${personaName()} writes: install the ${personaName()} release that wrote it; nothing was written`,
    );
  }
  return doc.ops;
}

// No operation left: the key goes, so a child no operation touched again
// reads as one that never had any.
function setChildOperations(frontmatter, ops) {
  if (ops.length === 0) delete frontmatter[PERSONA_OPERATIONS_KEY];
  else frontmatter[PERSONA_OPERATIONS_KEY] = { v: PERSONA_OPERATIONS_VERSION, ops };
}

// Another operation open in the lane than `ownId`: an entry of the child, or
// a record under ops/<subtask>/ with no `.cleared` beside it, whoever opened
// it (N4). A description of it, or null.
function otherOpenOperation({ mainRoot, macroId, subtaskId }, ownId, entries, { records = true } = {}) {
  if (records) {
    const read = readOps(mainRoot, macroId, subtaskId);
    if (read.state === 'unreadable') return `the operation records of subtask ${subtaskId} cannot be read (${read.error})`;
    for (const e of read.ops) {
      if (e.id === ownId || e.cleared) continue;
      return `operation ${e.id}${typeof e.record?.kind === 'string' ? ` (${e.record.kind})` : ''}`;
    }
  }
  for (const e of entries) {
    if (e.id === ownId || operationCleared(mainRoot, macroId, subtaskId, e.id)) continue;
    return `operation ${e.id} (${e.kind})`;
  }
  return null;
}

const NO_OPERATION = Object.freeze({ id: null, inLock() {}, async after() {} });

// What runs after the write: never fails the command, whose write has landed
// (or was refused); what it could not do is said.
function afterWrite(what, fn) {
  try {
    fn();
  } catch (err) {
    process.stderr.write(`${personaName()}: ${what}: ${err.message}\n`);
  }
}

// The operation directory as a lookup finds it: `{ missing }` (nothing there,
// or a link to nothing), `{ code }` (the lookup failed, so whether it is there
// cannot be told), or `{ directory }`.
function lookupOperationDir(operationDir) {
  try {
    return { directory: statSync(operationDir).isDirectory() };
  } catch (err) {
    return err?.code === 'ENOENT' ? { missing: true } : { code: err?.code ?? String(err?.message ?? err) };
  }
}

/**
 * ADR-0059 Decision 10, item 5 — the refusal of a last write whose operation
 * directory is missing: it may have been released after this write already
 * ran, or lost. It names the workflow's open operations and, for a macro's
 * child, the owner's writer-clear with its condition. A workflow that keeps no
 * operations (no macro's child, or dispatch_target off) has none to lose, so the way forward there is the
 * write itself, run with no operation directory once the workflow shows it did
 * not land: the refusal never strands it (an owner gate's clear that landed
 * before a last write that refuses included).
 */
function closingDirMissing(operationDir, frontmatter, child) {
  const wf = frontmatter?.workflow_id ?? 'the workflow';
  const doc = frontmatter?.[PERSONA_OPERATIONS_KEY];
  let open;
  if (doc === undefined) open = `No operation is open on ${wf}`;
  else if (doc?.v !== PERSONA_OPERATIONS_VERSION || !Array.isArray(doc.ops)) open = `The open operations of ${wf} cannot be listed (persona_operations v ${doc?.v})`;
  else if (doc.ops.length === 0) open = `No operation is open on ${wf}`;
  else open = `Open on ${wf}: ${doc.ops.map((o) => `${o.id} (${o.kind})`).join(', ')}`;
  const lost = child === null
    ? ` ${wf} keeps no persona operation (it is no macro's child, or this persona's dispatch target is off), so none is open to lose: once its record (\`state.mjs read\`: current_phase, terminal_marker and next_step; the workflow file's last phase note) ` +
      'shows that this write did not land, run this write again with no operation directory (an empty OP_DIR), on its own when the ' +
      "block's earlier writes already landed (an owner gate's clear, the phase note); when it shows the write landed, nothing is to be repeated."
    : ` When it was lost, its operation stays open until the owner clears it with \`agentic-autopilot writer-clear ${child.subtaskId} --macro ${child.macroId} --operation <id>\`, ` +
      "only once the owner has established that the operation's session is gone: a clear while that session still runs lifts its lane " +
      "exclusion and, while the macro's holds are on, makes its closing write refuse.";
  return new Error(
    `the operation directory ${operationDir} is missing; nothing was written. It may have been released after this write already ran, ` +
      `and then nothing is to be repeated; or it was lost. ${open}.${lost} (ADR-0059 Decision 10, item 5)`,
  );
}

/**
 * N4 — the operation a command's first write opens (`point: 'open'`) or its
 * last write closes (`'close'`), as a step of that write: `inLock(frontmatter)`
 * runs holding the workflow's lock, before the write, and throws to refuse
 * it; `after(ok)` runs once the lock is released. With no operation directory,
 * or for a workflow that is no macro's child (or a persona with
 * dispatch_target off), there is none and the write is as before, with one
 * exception for any workflow: a last write given a directory that is missing
 * refuses (ADR-0059 Decision 10, item 5; closingDirMissing).
 *
 * `create` ({ repoRoot, parentWorkflow, originatingSubtask }) for a bootstrap,
 * whose child does not exist yet; else `workflowPath`.
 */
export async function prepareOperation({
  point, kind = 'verb', operationDir, workflowPath, create = null, host = 'claude', env = process.env, now = new Date(),
}) {
  if (operationDir === undefined || operationDir === null || operationDir === '') return NO_OPERATION;
  if (typeof operationDir !== 'string' || !isAbsolute(operationDir)) {
    throw new Error(`the operation directory must be an absolute path (got ${JSON.stringify(operationDir)})`);
  }
  if (point !== 'open' && point !== 'close' && point !== 'carry') {
    throw new Error(`an operation point is open, carry or close (got ${JSON.stringify(point)})`);
  }
  // Only a macro's child has operations: for any other workflow, and with
  // dispatch_target off, the directory is only looked up, for the refusal of
  // a last write given a missing one below, and the write is otherwise as
  // before.
  let child = null;
  let frontmatter = null;
  if (create !== null) {
    if (capabilityOn('dispatch_target') && isSafeMacroId(create.parentWorkflow) && isSafeSubtaskId(create.originatingSubtask)) {
      child = { macroId: create.parentWorkflow, subtaskId: create.originatingSubtask, mainRoot: holdsMainRoot(create.repoRoot) };
    }
  } else {
    ({ frontmatter } = await readWorkflow(workflowPath));
    child = macroChildOf(workflowPath, frontmatter);
  }
  const look = lookupOperationDir(operationDir);
  // ADR-0059 Decision 10, item 5 — a last write given a directory that is
  // missing cannot tell whether it already ran (the directory released after
  // it) or the directory was lost: it writes nothing, for any workflow.
  if (look.missing && point === 'close') throw closingDirMissing(operationDir, frontmatter, child);
  if (child === null) return NO_OPERATION;
  if (look.code) {
    throw new Error(`the operation directory ${operationDir} cannot be looked up (${look.code}); nothing was written`);
  }
  if (!look.directory) throw new Error(`the operation directory ${operationDir} is not a directory; nothing was written`);
  if (point === 'open' && !PERSONA_OPERATION_KINDS.has(kind)) {
    throw new Error(`an operation kind is one of ${[...PERSONA_OPERATION_KINDS].join(', ')} (got ${JSON.stringify(kind)})`);
  }
  const transport = readOperationTransport(operationDir);
  if (transport.error) throw operationRefusal(`the operation file cannot be used: ${transport.error}; nothing was written`);
  const store = dirStore(operationDir);
  if (point === 'carry') return carryOperation({ child, operationDir, transport, frontmatter });
  return point === 'open'
    ? openOperation({ child, kind, operationDir, store, transport, frontmatter, create, host, env, now })
    : closeOperation({ child, operationDir, store, transport, frontmatter, now });
}

// A later write of the operation the directory names (`point: 'carry'`): it
// must be open on this child, so a write that means to continue an operation
// never lands once that operation ended, or for another child.
function carryOperation({ child, operationDir, transport, frontmatter }) {
  const t = transport.value;
  if (t === undefined || t.state !== 'open') {
    throw operationRefusal(
      `no open operation in ${operationDir}${t === undefined ? '' : ` (operation ${t.operation_id} is ${t.state})`}: ` +
        'a write that continues an operation takes the directory of one still open; nothing was written',
    );
  }
  if (t.macro_id !== child.macroId || t.subtask_id !== child.subtaskId || t.branch !== frontmatter.git_baseline?.branch
    || t.workflow_id !== frontmatter.workflow_id) {
    throw operationRefusal(
      `the operation file in ${operationDir} is operation ${t.operation_id} of ${t.workflow_id ?? 'a bootstrap'} in ${t.macro_id}/${t.subtask_id}, ` +
        `not of ${frontmatter.workflow_id}; nothing was written`,
    );
  }
  return {
    id: t.operation_id,
    inLock(fm) {
      if (!childOperations(fm).some((o) => o.id === t.operation_id)) {
        throw operationRefusal(`operation ${t.operation_id} is no longer open on ${fm.workflow_id}: it ended, or the owner cleared it; nothing was written`);
      }
    },
    async after() {},
  };
}

// Where an operation's id is kept between the writes of its command: the
// transport file of an operation directory, or, for a commit (`childStore`),
// the child's own entry.
function dirStore(operationDir) {
  return { write: (value) => writeOperationTransport(operationDir, value), announce: true, directory: true };
}

/**
 * N4 — the commit's operation (`kind` commit), whose id is its entry on the
 * child: Phase 7 runs as one program, and the Stop hook that archives the
 * commit and sends its parent note after it finds the entry there, with no
 * directory of the command's. `point` is `open` (the first write: always a
 * new operation, so a second commit beside a running one is refused, and one
 * a crash left open is the owner's to clear, item 7), `close` (the last: the
 * operation `id` names, or, for the Stop hook, which knows no id, the newest
 * entry of the kind the owner has not cleared), or `once`, a command whose
 * one write is both (the staging-set gate an autopilot commit records, a
 * checkpoint): admitted as a first write is and refused as a last write is,
 * it leaves no entry.
 */
export async function prepareChildOperation({ point, kind, id = null, workflowPath, host = 'claude', env = process.env, now = new Date() }) {
  if (point !== 'open' && point !== 'close' && point !== 'once') {
    throw new Error(`a child operation point is open, close or once (got ${JSON.stringify(point)})`);
  }
  if (!PERSONA_OPERATION_KINDS.has(kind)) {
    throw new Error(`an operation kind is one of ${[...PERSONA_OPERATION_KINDS].join(', ')} (got ${JSON.stringify(kind)})`);
  }
  const { frontmatter } = await readWorkflow(workflowPath);
  const child = macroChildOf(workflowPath, frontmatter);
  if (child === null) return NO_OPERATION;
  const label = `${frontmatter.workflow_id}'s ${kind} operation`;
  const store = { write() {}, announce: false, label };
  let entry;
  if (point === 'close') {
    const ofKind = childOperations(frontmatter).filter((o) => o.kind === kind && (id === null || o.id === id));
    entry = ofKind.filter((o) => !operationCleared(child.mainRoot, child.macroId, child.subtaskId, o.id)).at(-1) ?? ofKind.at(-1);
  }
  const transport = entry === undefined
    ? { absent: true }
    : {
      value: {
        operation_id: entry.id, kind, macro_id: child.macroId, subtask_id: child.subtaskId,
        branch: frontmatter.git_baseline?.branch, workflow_id: frontmatter.workflow_id, opened_at: entry.opened_at, state: 'open',
      },
    };
  if (point === 'close') {
    if (transport.absent) return NO_OPERATION;
    return closeOperation({ child, operationDir: label, store, transport, frontmatter, now });
  }
  const opened = openOperation({ child, kind, operationDir: label, store, transport, frontmatter, create: null, host, env, now });
  if (point === 'open') return opened;
  return {
    id: opened.id,
    inLock(fm) {
      opened.inLock(fm);
      // Its one write is its last as well: refused, as any last write is, once
      // the owner cleared it, or when its record is gone (N4).
      if (opened.ext && operationCleared(child.mainRoot, child.macroId, child.subtaskId, opened.id)) {
        throw operationRefusal(`operation ${opened.id} was cleared by the owner (writer-clear) while it waited for the workflow's lock; nothing was written`);
      }
      if (opened.ext && opRecordState(child.mainRoot, child.macroId, child.subtaskId, opened.id) === 'absent') {
        throw operationRefusal(`the record of operation ${opened.id} is gone from the holds of ${child.macroId}; nothing was written`);
      }
      setChildOperations(fm, childOperations(fm).filter((o) => o.id !== opened.id));
    },
    async after() {
      if (opened.ext) afterWrite('removing the operation record', () => removeOpRecord(child.mainRoot, child.macroId, child.subtaskId, opened.id));
    },
  };
}

function openOperation({ child, kind, operationDir, store, transport, frontmatter, create, host, env, now }) {
  const { mainRoot, macroId, subtaskId } = child;
  const workflowId = frontmatter?.workflow_id ?? null;
  const branch = create !== null ? create.branch : frontmatter.git_baseline?.branch;
  let id;
  let openedAt;
  const replay = transport.value !== undefined;
  const replayOpen = transport.value?.state === 'open';
  if (replay) {
    // The same command's first write again (a block run twice, or after a
    // crash): it continues its operation. Any other is refused: another
    // child's or kind's, and a bootstrap's once its create landed (the file
    // then names the child, and a create never runs again from it).
    const t = transport.value;
    if (t.state === 'closed') {
      throw operationRefusal(
        `operation ${t.operation_id} in ${operationDir} has ended: a command's first write takes a fresh operation directory; nothing was written`,
      );
    }
    if (t.macro_id !== macroId || t.subtask_id !== subtaskId || t.kind !== kind || t.branch !== branch
      || t.workflow_id !== workflowId) {
      throw operationRefusal(
        `the operation file in ${operationDir} is operation ${t.operation_id} (${t.kind}) of ${t.workflow_id ?? 'a bootstrap'} in ` +
          `${t.macro_id}/${t.subtask_id}, not this one; use a fresh operation directory; nothing was written`,
      );
    }
    id = t.operation_id;
    openedAt = t.opened_at;
  } else {
    // A dispatched bootstrap continues the operation /orchestrator:next's
    // dispatch began, under the id it exported.
    const dispatched = create !== null ? env.AGENTIC_OPERATION_ID : undefined;
    if (dispatched !== undefined && dispatched !== '') {
      if (!OPERATION_ID_RE.test(dispatched)) {
        throw operationRefusal(`AGENTIC_OPERATION_ID ${JSON.stringify(dispatched)} is not an operation id; nothing was written`);
      }
      id = dispatched;
    } else {
      id = newOperationId(now);
    }
    openedAt = isoUtc(now);
  }
  // ADR-0059 Decision 9, item 3 — the operation directory's marker id, which
  // the release requires of a closed operation: read on a fresh open of a
  // directory (none for a commit's child-only operation), kept as the file has
  // it on a replay (a field-less one stays field-less), and absent when the
  // directory has no marker that passes the release's checks.
  const dirMarkerId = replay ? transport.value.dir_marker_id : (store.directory ? operationDirMarkerId(operationDir) ?? undefined : undefined);
  const binding = {
    operation_id: id, kind, macro_id: macroId, subtask_id: subtaskId, branch, workflow_id: workflowId, opened_at: openedAt,
    ...(dirMarkerId === undefined ? {} : { dir_marker_id: dirMarkerId }),
  };
  // The lane's record carries no directory: the marker id stays in the
  // transport file the release reads.
  const { dir_marker_id: _dirMarkerId, ...recordBinding } = binding;
  const activation = readActivation(mainRoot, macroId);
  if (activation.state === 'unreadable') {
    throw operationRefusal(
      `the holds directory of ${macroId} cannot be read, so whether subtask ${subtaskId} is held cannot be told: ` +
        `${activation.error}; nothing was written (ADR-0068 Decision 2, item 8)`,
    );
  }
  // The id is kept before anything names it: a crash from here on leaves a
  // first write the same command continues.
  store.write({ ...binding, state: transport.value?.state === 'open' ? 'open' : 'opening' });
  const ext = activation.state === 'active';
  let published = false;
  if (ext) {
    // Published before the write takes its locks, then the lane is looked at
    // again: two first writes at once may both refuse, never both proceed.
    const pub = publishOpRecord(mainRoot, macroId, subtaskId, { ...recordBinding, host, pid: process.pid });
    // A record of the id already there is this operation's (its first write
    // run again, or the dispatch's own record a dispatched bootstrap
    // continues) only when it names this kind, lane and child, or no child yet.
    const ex = pub.existing;
    if (!pub.published && (ex === null || ex.kind !== kind || (ex.macro_id ?? macroId) !== macroId
      || (ex.subtask_id ?? subtaskId) !== subtaskId || (ex.workflow_id != null && ex.workflow_id !== workflowId))) {
      throw operationRefusal(`${pub.path} is not a record of this operation ${id} (${kind}); nothing was written`);
    }
    published = pub.published;
    const other = otherOpenOperation(child, id, frontmatter === null ? [] : childOperations(frontmatter));
    if (other !== null) {
      if (published) afterWrite('withdrawing the operation record', () => removeOpRecord(mainRoot, macroId, subtaskId, id));
      throw operationRefusal(
        `${other} is open in subtask ${subtaskId} of ${macroId}: one persona operation at a time in a lane; ` +
          'wait for it to end, or, when its session is gone, have the owner clear it (agentic-autopilot writer-clear); nothing was written',
      );
    }
  }
  let boundWorkflow = workflowId;
  return {
    id,
    ext,
    inLock(fm) {
      let ops = childOperations(fm);
      // Whether the macro's holds are active is read again holding the lock:
      // a first write that read them inactive, and meets them active (or
      // unreadable) here, would join a lane it never looked at.
      const atLock = readActivation(mainRoot, macroId);
      if (atLock.state !== activation.state) {
        throw operationRefusal(
          `the holds of ${macroId} turned ${atLock.state} while this write waited for the workflow's lock; run it again; nothing was written`,
        );
      }
      const own = ops.find((o) => o.id === id);
      // A first write run again after its operation ended (its last write ran,
      // or the owner cleared it) does not open it again.
      if (replayOpen && own === undefined) {
        throw operationRefusal(
          `operation ${id} in ${operationDir} is no longer open on ${fm.workflow_id}: it ended, or the owner cleared it; a command's first write takes a fresh operation directory; nothing was written`,
        );
      }
      if (ext) {
        const other = otherOpenOperation(child, id, ops, { records: false });
        if (other !== null) {
          throw operationRefusal(
            `${other} is open on ${fm.workflow_id}: one persona operation at a time in a lane; nothing was written`,
          );
        }
        // An entry the owner cleared is no longer open: it goes with this
        // write, its own last write being refused whatever it finds.
        ops = ops.filter((o) => o.id === id || !operationCleared(mainRoot, macroId, subtaskId, o.id));
      }
      // Run again across activation, the entry records the record this run
      // published, so its last write removes it.
      if (own === undefined) ops = [...ops, { id, kind, opened_at: openedAt, ext }];
      else if (ext && !own.ext) ops = ops.map((o) => (o === own ? { ...o, ext: true } : o));
      setChildOperations(fm, ops);
      boundWorkflow = fm.workflow_id;
    },
    async after(ok) {
      if (ok) {
        afterWrite('recording the operation', () => store.write({ ...binding, workflow_id: boundWorkflow, state: 'open' }));
        if (store.announce) process.stderr.write(`operation ${id} (${kind}) is open; its directory is ${operationDir}\n`);
      } else if (published) {
        afterWrite('withdrawing the operation record', () => removeOpRecord(mainRoot, macroId, subtaskId, id));
      }
    },
  };
}

function closeOperation({ child, operationDir, store, transport, frontmatter, now }) {
  const { mainRoot, macroId, subtaskId } = child;
  if (transport.absent) {
    // This command opened no operation here (an earlier runbook, or no
    // first write of its own): the write is as before, and an operation the
    // child keeps open stays open.
    const doc = frontmatter[PERSONA_OPERATIONS_KEY];
    const open = doc?.v === PERSONA_OPERATIONS_VERSION ? doc.ops : [];
    if (open.length > 0) {
      process.stderr.write(
        `${personaName()}: no operation file in ${operationDir}; ${open.map((o) => o.id).join(', ')} stays open on ${frontmatter.workflow_id}\n`,
      );
    }
    return NO_OPERATION;
  }
  const t = transport.value;
  const id = t.operation_id;
  if (t.macro_id !== macroId || t.subtask_id !== subtaskId || t.branch !== frontmatter.git_baseline?.branch
    || (t.workflow_id !== null && t.workflow_id !== frontmatter.workflow_id)) {
    throw operationRefusal(
      `the operation file in ${operationDir} is operation ${id} of ${t.workflow_id ?? 'a bootstrap'} in ${t.macro_id}/${t.subtask_id}, ` +
        `not of ${frontmatter.workflow_id}; nothing was written`,
    );
  }
  if (t.state === 'closed') {
    throw operationRefusal(`operation ${id} has ended: its last write already ran; nothing was written`);
  }
  let ext = false;
  return {
    id,
    inLock(fm) {
      const ops = childOperations(fm);
      // Read at the write, holding its lock: the owner's clear, and the
      // record's presence, as they are now.
      const activation = readActivation(mainRoot, macroId);
      if (activation.state === 'active' && operationCleared(mainRoot, macroId, subtaskId, id)) {
        throw operationRefusal(
          `operation ${id} was cleared by the owner (writer-clear), so its last write is refused: another command may ` +
            `be writing in the lane now; nothing was written`,
        );
      }
      const entry = ops.find((o) => o.id === id);
      if (entry === undefined) {
        throw operationRefusal(`operation ${id} is not open on ${fm.workflow_id}: its last write already ran; nothing was written`);
      }
      if (entry.kind !== t.kind) {
        throw operationRefusal(`operation ${id} is a ${entry.kind} operation on ${fm.workflow_id}, not the ${t.kind} its file names; nothing was written`);
      }
      if (activation.state === 'active') {
        if (entry.ext && opRecordState(mainRoot, macroId, subtaskId, id) === 'absent') {
          throw operationRefusal(`the record of operation ${id} is gone from the holds of ${macroId}, so its last write is refused; nothing was written`);
        }
      } else if (activation.state === 'inactive' && entry.ext) {
        throw operationRefusal(
          `operation ${id} registered with the holds of ${macroId}, whose marker is gone, so its last write is refused; nothing was written`,
        );
      }
      // Unreadable: a running operation finishes (N2).
      setChildOperations(fm, ops.filter((o) => o !== entry));
      ext = entry.ext;
    },
    async after(ok) {
      if (!ok) return;
      if (ext) afterWrite('removing the operation record', () => removeOpRecord(mainRoot, macroId, subtaskId, id));
      const { schema: _schema, ...kept } = t;
      afterWrite('recording the operation ended', () => store.write({
        ...kept, workflow_id: kept.workflow_id ?? frontmatter.workflow_id, state: 'closed', closed_at: isoUtc(now),
      }));
    },
  };
}

// The write `fn` with the operation's steps: after(true) once it landed,
// after(false) when it threw.
async function withOperation(operation, fn) {
  let result;
  try {
    result = await fn();
  } catch (err) {
    await operation.after(false);
    throw err;
  }
  await operation.after(true);
  return result;
}

/**
 * ADR-0063 D3 — a verb's final state write. With commit_surface off (PC2b
 * DD3) the kinds read: `verb` a next verb; `commit` the owner publishes (saves
 * and commits the deliverable by hand — nothing here runs it); `done` nothing
 * remains; `owner-decision` the owner decides what comes next. Without an
 * owner gate every kind closes the workflow as set-terminal does:
 * `summary-complete` with the terminal marker, archived by the Stop hook once
 * HEAD moves.
 *
 * With an owner gate (ADR-0063 D4, D6) the verb stopped on a judgment only the
 * owner makes: the gate is recorded with the next step `owner-decision` in one
 * write, an inherited terminal marker is turned off, and the workflow stays
 * open until the owner resolves the gate. Under autopilot (autopilotMode
 * active) the verb records its next step without closing (below).
 */
export async function finishVerb({
  workflowPath,
  host,
  nextAction,
  nextStep,
  // `{ gate, anchor | pointer, runId? }`: the owner judgment this verb stops
  // on; a conflict gate names the run whose synthesis set it (ADR-0067
  // Decision 8).
  ownerGate,
  // ADR-0068 Decision 5 — with the next step `verify`, the request the step's
  // file holds ({checks, on_pass, confidence}, parsed JSON). Only that kind
  // takes one.
  verifyRequest,
  env = process.env,
  // The checkout the step runs in: the tested tree a request's paths name.
  cwd = process.cwd(),
  now = new Date(),
  emitHandoff = false,
  // ADR-0068 Decision 2 (N4) — the verb's operation directory: finish-verb is
  // its last write, and closes the operation its first write opened.
  operationDir,
  // ADR-0072 groundwork — a critique's outcome input: the findings file's
  // bytes (null or omitted when none), and the run id its finalize settled
  // ('' when no run launched; omitted by an older runbook).
  critiqueFindingsBytes,
  settledRunId,
  // The no-run attempt a finalize that launched no run settled (the JS API;
  // the runbook passes it staged).
  settledAttemptId,
  // The settle target of the input staged in operationDir that this finish
  // takes: `{ runId, attemptKey?, attemptType? }` (the finalize's RUN_ID, or
  // '' with its TEXT_DIR and ATTEMPT_TYPE).
  stagedTarget,
  // ADR-0074 Decision 5, item 2 (C1) — the next step's arguments
  // (`{ args, rationale }`, next-step.json), recorded in its detail by
  // whichever form this last write takes.
  nextStepDetail,
  // ADR-0073 Decision 5 item 1 (verify #1) — the checkout a critique's known
  // limits are judged in: the top of `cwd`'s by default.
  repoRoot,
}) {
  if (nextStep === undefined || nextStep === null) {
    throw new Error('finish-verb records the next step: the kind and the confidence are required (ADR-0063 D6)');
  }
  if (ownerGate !== undefined && nextStep.kind !== 'owner-decision') {
    throw new Error(
      `an owner gate goes with the next step owner-decision (got ${JSON.stringify(nextStep.kind)}) (ADR-0063 D4)`,
    );
  }
  if (nextStep.kind === 'verify') {
    if (verifyRequest === undefined) {
      throw new Error('finish-verb --next-step-kind verify takes the request as --verify-request-file (ADR-0068 Decision 5, item 2)');
    }
    const critiqueOutcome = await critiqueOutcomeInput(workflowPath, await outcomeArguments(workflowPath, operationDir, { critiqueFindingsBytes, settledRunId, settledAttemptId, stagedTarget }));
    await assertCritiqueCap({ workflowPath, host, nextStep, verifyRequest, env });
    const result = await recordVerifyRequest({ workflowPath, host, nextAction, nextStep, input: verifyRequest, env, cwd, now, operationDir, countCritique: true, critiqueOutcome, recordDetail: true, nextStepDetail, knownLimitsRepoRoot: finishRepoRoot(repoRoot, cwd) });
    return { ...result, mode: 'autopilot', terminal: false };
  }
  if (verifyRequest !== undefined) {
    throw new Error(`a request file goes with the next step verify (got ${JSON.stringify(nextStep.kind)}) (ADR-0068 Decision 5)`);
  }
  // Read and checked before any write: a findings file finish-verb would
  // refuse stops it with the workflow as it was.
  const critiqueOutcome = await critiqueOutcomeInput(workflowPath, await outcomeArguments(workflowPath, operationDir, { critiqueFindingsBytes, settledRunId, settledAttemptId, stagedTarget }));
  // Under autopilot (dispatch_target on, ADR-0063 D3) a verb records its next
  // step and leaves the terminal marker for the commit surface; a pending peer
  // is refused, so a next step is published only once the step is settled (D5).
  const autopilot = autopilotMode({ env, host }).active;
  if (autopilot) {
    await assertCritiqueCap({ workflowPath, host, nextStep, env });
    const { frontmatter } = await readWorkflow(workflowPath);
    if (!noPendingEnsembleCheck(frontmatter)) {
      throw new Error(
        'refused under autopilot: a peer ensemble is still pending ' +
          `(${frontmatter.pending_ensemble.map((e) => e.run_id).join(', ')}); collect it and ` +
          'settle it from its run ledger (peer-runner.mjs settle) first — the next step is published only once the step is settled (ADR-0063 D5)',
      );
    }
  }
  if (autopilot || ownerGate !== undefined) {
    const result = await appendPhase({
      workflowPath, host, nextAction, nextStep, ownerGate,
      clearTerminalMarker: true, dropVerifyRequest: true, countCritique: true, critiqueOutcome, event: 'updated', env, now,
      operationDir, closeOperation: Boolean(operationDir), recordDetail: true, nextStepDetail,
      knownLimitsRepoRoot: autopilot ? finishRepoRoot(repoRoot, cwd) : undefined,
    });
    return { ...result, mode: autopilot ? 'autopilot' : 'interactive', terminal: false };
  }
  // ADR-0068 Decision 2, item 6 — an interactive verb of a macro's child
  // leaves the terminal marker unset, as under autopilot, while its subtask is
  // held or has a kept park, or a run of its macro is live; only once a
  // hold-aware orchestrator runs for the macro. Decided holding the lock, in
  // the write itself (setTerminal holdAware).
  const result = await setTerminal({
    workflowPath,
    host,
    terminalPhase: 'summary-complete',
    terminalMarker: true,
    nextAction,
    nextStep,
    dropVerifyRequest: true,
    countCritique: true,
    critiqueOutcome,
    event: 'updated',
    env,
    now,
    emitHandoff,
    holdAware: true,
    limitsAware: true,
    operationDir,
    recordDetail: true,
    nextStepDetail,
  });
  if (result.held !== null) return { ...result, mode: 'interactive', terminal: false };
  const { held: _none, ...closed } = result;
  return { ...closed, mode: 'interactive', terminal: true };
}

// The checkout finish-verb judges known limits in: the one given, else the
// top of `cwd`'s ('' when git names none, which fails the judgment only when
// there is something to judge).
function finishRepoRoot(repoRoot, cwd) {
  if (repoRoot !== undefined) return repoRoot;
  const top = gitOut(cwd, ['rev-parse', '--show-toplevel']);
  return top === null ? '' : top.replace(/\r?\n$/, '');
}

// ADR-0072 groundwork — finish-verb's outcome input: the one given (the JS
// API, the CLI flags), else the one the finalize staged in the operation
// directory (critique-outcome-check --stage-dir).
async function outcomeArguments(workflowPath, operationDir, { critiqueFindingsBytes, settledRunId, settledAttemptId, stagedTarget }) {
  if (critiqueFindingsBytes !== undefined || settledRunId !== undefined) return { findingsBytes: critiqueFindingsBytes, settledRunId, settledAttemptId };
  return (await stagedCritiqueOutcome(operationDir, workflowPath, stagedTarget)) ?? {};
}

// C176 — finish-verb's cap check, before any write.
async function assertCritiqueCap({ workflowPath, host, nextStep, verifyRequest, env }) {
  if (!autopilotMode({ env, host }).active || !capabilityOn('dispatch_target')) return;
  const { frontmatter, body } = await readWorkflow(workflowPath);
  const refusal = critiqueCapRefusal(frontmatter, body, { nextStep, verifyRequest, autopilot: true });
  if (refusal !== null) throw new Error(refusal);
}

// -----------------------------------------------------------------------------
// ADR-0068 Decision 5 — the checks a step requests and the driver's results
// (`verify-record-cli`). The forms are lib/verify.mjs's; this section binds
// them to a workflow under its lock. Every write records host_history
// `updated`: the event enum is closed (VALID_HOOK_EVENTS), and an older reader
// must read the file again once the next step is no longer `verify`.

const STEP_RE = /^[1-9][0-9]{0,8}$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;

// git as the verify section reads it: no replace ref stands in for an object
// (`--no-replace-objects`), and no inherited GIT_* variable (GIT_DIR,
// GIT_ALTERNATE_OBJECT_DIRECTORIES, GIT_CONFIG_*, ...) points it at another
// repository, object store or configuration than the checkout's own. What it
// reads is still the step's own claim (lib/verify.mjs header): the driver
// reads the declaration itself.
function gitOut(cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  try {
    return execFileSync('git', ['--no-replace-objects', '-C', cwd, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 4 * 1024 * 1024 });
  } catch {
    return null;
  }
}

// The declaration at a commit of the repository `dir` is a checkout of, or
// `{ problem }`.
function declarationAt(dir, commit) {
  const text = gitOut(dir, ['show', `${commit}:${VERIFY_DECLARATION_PATH}`]);
  if (text === null) return { problem: `the repository's declaration (${VERIFY_DECLARATION_PATH}) at ${commit}` };
  try {
    return { declaration: parseDeclaration(text) };
  } catch (err) {
    return { problem: `a readable declaration at ${commit} (${err.message})` };
  }
}

/**
 * ADR-0068 Decision 5, item 11 — whether this step may write `verify`: an
 * autopilot run (autopilotMode active: Claude, dispatch_target on, a run
 * named) whose driver offers verification, telling the step the commit the
 * run started from (AGENTIC_AUTOPILOT_VERIFY) and its step number
 * (AGENTIC_AUTOPILOT_STEP), with the repository's declaration at that
 * commit. `{ on: true, commit, step, declaration }`, or `{ on: false,
 * missing }` naming the first part missing. The driver numbers each step and,
 * when it offers verification, sets AGENTIC_AUTOPILOT_VERIFY to the commit the
 * run started from (worker.mjs); its workers' environment scrubs an inherited
 * one, so only the driver's offer reaches a step.
 */
export function verifyOffer({ env = process.env, host = 'claude', cwd = process.cwd() } = {}) {
  const mode = autopilotMode({ env, host });
  if (!mode.active) {
    return { on: false, missing: mode.ignored ? mode.reason : 'an autopilot run (AGENTIC_AUTOPILOT names none): an interactive step has no driver to run its checks' };
  }
  const commit = env.AGENTIC_AUTOPILOT_VERIFY ?? '';
  if (!COMMIT_SHA_RE.test(commit)) {
    return { on: false, missing: 'the run\'s offer (AGENTIC_AUTOPILOT_VERIFY, the 40-hex commit the run started from): this run does not offer verification' };
  }
  const stepText = env.AGENTIC_AUTOPILOT_STEP ?? '';
  if (!STEP_RE.test(stepText)) {
    return { on: false, missing: 'the step number (AGENTIC_AUTOPILOT_STEP, a positive integer)' };
  }
  const read = declarationAt(cwd, commit);
  if (read.problem) return { on: false, missing: read.problem };
  return { on: true, commit, step: Number(stepText), runId: env.AGENTIC_AUTOPILOT, declaration: read.declaration };
}

/**
 * The attempt a write is made in, under an autopilot run (autopilotMode
 * active): `{run_id, step}` when the driver numbers its steps (the step's
 * number, AGENTIC_AUTOPILOT_STEP, well formed), whether or not the run offers
 * verification: the driver of this release numbers every step it starts. A
 * driver of an earlier release numbers none, and its steps write `{run_id}`.
 * Null outside any run (an owner's write, an interactive session's). The
 * offer and the declaration are not read: a verb ending with another next
 * step needs neither.
 */
export function verifyAttemptOf({ env = process.env, host = 'claude' } = {}) {
  if (!autopilotMode({ env, host }).active) return null;
  const run = { run_id: env.AGENTIC_AUTOPILOT };
  const stepText = env.AGENTIC_AUTOPILOT_STEP ?? '';
  if (!STEP_RE.test(stepText)) return run;
  return { ...run, step: Number(stepText) };
}

const attemptLabel = (a, other) => {
  const step = a.step === undefined ? 'a step' : `step ${a.step}`;
  return a.run_id === other.run_id ? step : `${step} of ${a.run_id}`;
};

/**
 * ADR-0068 Decision 5, item 7 — a stale attempt never moves the record back.
 * The attempt mark binds the step that last wrote the workflow under an
 * autopilot run to the handoff that write left and its generation
 * (handoffDigest, stampHandoff, lib/verify.mjs header). Every write of a
 * workflow is held to it at the one point every writer passes, its file lock
 * (withFileLock): the lock admits the write or refuses it before the writer
 * reads the record (this function), and the record's write moves the mark on
 * (markAttempt, writeWorkflow; markBeside for a file kept beside it). No
 * writer is listed: a checkpoint, a snapshot, a manifest entry, an archive,
 * the review ledger and a consensus task are held as a next step is, the
 * files beside the workflow moved on before they are written (markBeside). A
 * workflow created under a run is admitted against the marks of the workflows
 * archived on its branch (admitCreation) and records the creating step's mark
 * in the same write (createWorkflowUnderLock).
 *
 * Refused, for a write under an autopilot run (`attempt`), whatever it
 * changes: when the mark names a later attempt (a later step of the same
 * run, or a later run: run ids carry their start), or a run started in the
 * same second, whose order cannot be told; from the step the mark names, when
 * the record no longer holds the handoff that step last left at the
 * generation it left it, so any change of the handoff since, whoever made it,
 * makes the step's attempt stale, even one undone since; and beside a mark or
 * a generation a later release wrote, which this release does not read.
 *
 * A step starts at its first write: every verb's Phase 0 writes the workflow
 * before anything else, and the driver numbers each step it starts
 * (AGENTIC_AUTOPILOT_STEP), whether or not the run offers verification. So a
 * step started after a change is not held to it: an owner who clears a gate
 * while the run is live leaves the run's next step free to write, and only
 * the step before it stale. A note alone changes no handoff (handoffDigest),
 * so it stales no step.
 *
 * Not held: a write outside any run (`attempt` null), which leaves the mark
 * as it is, so a change it makes stales the step the mark names.
 *
 * Earlier releases (lib/verify.mjs header): a writer that keeps no
 * generation moves none, so an A to B and back to A in which it takes part is
 * not seen; and a driver that numbers no step starts steps that carry only
 * their run, which order runs only: such a step is taken in the mark's own
 * run while the mark names no step either, and refused beside a step of its
 * run, which it cannot be ordered against. The limit ends once both hosts run
 * this release.
 */
function admitAttempt(frontmatter, before, attempt) {
  const mark = frontmatter.verify_attempt;
  if ((mark !== undefined && isNewerRecord(mark)) || before.generation === null) {
    const newer = mark !== undefined && isNewerRecord(mark) ? `verify_attempt (v ${mark.v})` : `verify_handoff (v ${frontmatter.verify_handoff.v})`;
    throw new Error(
      `${newer} was written by a later release; this release writes no workflow under an autopilot run beside it ` +
        '(lib/verify.mjs header)',
    );
  }
  if (mark === undefined) return { bound: false };
  const order = orderAgainstMark(attempt, mark, 'which last wrote the handoff');
  if (order === null) return { bound: false };
  const bound = order === 0;
  if (bound && (before.digest !== mark.handoff || before.generation !== mark.generation)) {
    throw new Error(
      `the handoff changed since step ${attempt.step} last wrote it (the next step, the phase, the verb, the terminal ` +
        'marker, the owner gate, the pending peer runs, or the request and its results), even if it was changed back: ' +
        'a late write of that step records nothing, and a later step writes the handoff',
    );
  }
  return { bound };
}

// The order of `attempt` against `mark` (`what` names the write the mark
// records): 0 for the step the mark names, positive for a later attempt, null
// for a step with no number beside a mark of its own run that names none
// either (it binds nothing). Refused when the attempt is older, or cannot be
// ordered against the mark.
function orderAgainstMark(attempt, mark, what) {
  if (attempt.step === undefined && attempt.run_id === mark.run_id) {
    if (mark.step === undefined) return null;
    throw new Error(
      `a step of ${attempt.run_id} that carries no number cannot be ordered against step ${mark.step} of its own run, ` +
        `${what}, so nothing is written`,
    );
  }
  // A mark a step with no number moved on orders runs only: every numbered
  // step of that run comes after it.
  const order = mark.step === undefined && attempt.run_id === mark.run_id ? 1 : compareAttempts(attempt, mark);
  if (Number.isNaN(order)) {
    throw new Error(`${attempt.run_id} and ${mark.run_id}, ${what}, started in the same second: their order cannot be told, so nothing is written`);
  }
  if (order < 0) {
    throw new Error(`${attemptLabel(attempt, mark)} is older than ${attemptLabel(mark, attempt)}, ${what}: a stale attempt records nothing`);
  }
  return order;
}

// The whole text of `file`, or null when it is not a regular file: opened
// without blocking, so a FIFO is seen, never waited on.
function readRegularText(file) {
  const fd = openSync(file, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  try {
    if (!fstatSync(fd).isFile()) return null;
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

/**
 * A creation under an autopilot run (`attempt`), admitted against the marks
 * of the workflows archived on its branch (`roots`, the roots the creation
 * searches for an active one): a workflow archived by a later step stands, so
 * a delayed creation of an earlier step, or of an earlier run, is refused
 * before the file lands (orderAgainstMark), and the branch never holds a
 * fresh workflow carrying the stale step's request. The step the mark names is
 * held to the handoff it left (admitAttempt's equal-attempt check), so its late
 * creation is refused once the handoff changed. A record without a mark is
 * passed over; one with a mark that cannot be read, or that a later release
 * wrote, refuses the creation.
 */
async function admitCreation(roots, branch, attempt) {
  for (const root of roots) {
    for (const home of homeNames()) {
      const dir = statePaths(root, home).archive;
      let names;
      try {
        names = await readdir(dir);
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        throw err;
      }
      for (const name of names.sort()) {
        if (!name.endsWith('.md')) continue;
        const file = join(dir, name);
        // The frontmatter only, from a regular file opened without blocking,
        // as the workflows home's reader reads it: a FIFO in the archive is
        // refused, never waited on, and the long body of a record that opens
        // an LF frontmatter is never read whole.
        let text;
        try {
          text = readFrontmatterText(file);
          // A record that opens no LF frontmatter (a CRLF one, a note) gives
          // the head reader no end to stop at, so it is read whole, from a
          // descriptor of its own, and judged on that text alone, as every
          // record was before the head reader: whether a read was complete is
          // never rebuilt from decoded text or a second lookup.
          if (text !== null && !text.startsWith('---\n')) text = readRegularText(file);
        } catch (err) {
          if (err.code === 'ENOENT' || err.code === 'EISDIR') continue;
          throw err;
        }
        // A directory holds no mark, and is passed over, as before.
        if (text === null && statSync(file, { throwIfNoEntry: false })?.isDirectory()) continue;
        if (text === null) {
          throw new Error(
            `the archived workflow ${safeFilename(file)} is not a regular file, so its attempt mark cannot be read; ` +
              'a creation under an autopilot run is not admitted beside it. Remove it or replace it with the workflow file.',
          );
        }
        // The mark is sought in the frontmatter the parser reads, up to its
        // close delimiter ("\n---\n", parseWorkflowFile's), never at a line
        // that merely opens with "---". A record that opens no LF frontmatter
        // has none the parser reads, so a mark anywhere in it counts. A line
        // starts after "\n" only, as the parser splits lines: never after a
        // U+2028 or U+2029 a request holds, which the `m` flag would take.
        const end = text.startsWith('---\n') ? text.indexOf('\n---\n', 4) : -1;
        if (!/(?:^|\n)verify_attempt:/.test(end < 0 ? text : text.slice(0, end))) continue;
        // The branch exempts a record only from a frontmatter the parser
        // reads: in one that opens none (a BOM, a preamble), the extractor
        // would take a branch named in the body, so it is unknown, and the
        // parse below refuses.
        const fmBranch = text.startsWith('---\n') ? extractFrontmatterBranch(text) : null;
        if (fmBranch !== null && fmBranch !== branch) continue;
        let fm;
        try {
          fm = parseWorkflowFile(text).frontmatter;
        } catch (err) {
          throw new Error(
            `the archived workflow ${safeFilename(file)} records an attempt mark that cannot be read (${err.message}); ` +
              'a creation under an autopilot run is not admitted beside it',
          );
        }
        if (fm.git_baseline?.branch !== branch) continue;
        const mark = fm.verify_attempt;
        // The parser is the judge of what the record holds: a record it reads
        // with no mark is passed over.
        if (mark === undefined) continue;
        if (isNewerRecord(mark)) {
          throw new Error(
            `the archived workflow ${fm.workflow_id} records verify_attempt (v ${mark.v}), written by a later release; ` +
              'this release creates no workflow under an autopilot run beside it (lib/verify.mjs header)',
          );
        }
        // The step the mark names is held to the handoff it left, as
        // admitAttempt holds it: once the owner changed it before archiving,
        // that step's late creation records nothing.
        const order = orderAgainstMark(attempt, mark, `which last wrote ${fm.workflow_id}, archived on branch ${branch}`);
        const left = handoffState(fm);
        if (order === 0 && (left.digest !== mark.handoff || left.generation !== mark.generation)) {
          throw new Error(
            `the handoff of ${fm.workflow_id}, archived on branch ${branch}, changed since step ${attempt.step} last wrote it: ` +
              'a late creation of that step records nothing',
          );
        }
      }
    }
  }
}

/**
 * The write half of the hold (admitAttempt): once the record a write admitted
 * under an autopilot run is whole, move the mark on to its attempt and the
 * handoff it leaves, when it writes a next step (`nextStep`) or a request,
 * changes the handoff, or is a later attempt than the mark's, or the first
 * (whether or not it changes the handoff, so a step of an earlier run is
 * stale against it). A step with no number moves a mark of its own run that
 * names none on to the same run, which binds no step. A request is refused from the step that already
 * recorded one once that request is no longer pending (`since` says what took
 * it). `held` is what the lock admitted: the attempt, the handoff as found,
 * whether the mark names this step, and the mark.
 */
function markAttempt(frontmatter, held, { nextStep = false, request = false, since = null } = {}) {
  const { attempt, before, bound, mark } = held;
  if (bound && request && mark.requested === true && since !== null) {
    throw new Error(`step ${attempt.step}'s request was ${since} since; a later step records a request of its own`);
  }
  if (mark !== undefined) {
    const changed = nextStep || request || handoffDigest(frontmatter) !== before.digest;
    if (bound && !changed) return;
  }
  stampHandoff(frontmatter, before);
  frontmatter.verify_attempt = {
    v: VERIFY_RECORD_VERSION, run_id: attempt.run_id, ...(attempt.step !== undefined ? { step: attempt.step } : {}),
    requested: request || (bound && mark.requested === true),
    handoff: frontmatter.verify_handoff.handoff, generation: frontmatter.verify_handoff.generation,
  };
  validateSchema14Fields(frontmatter);
}

/**
 * Admit a write of `workflowPath` under an autopilot run (admitAttempt),
 * holding its lock: null outside any run, or for a file that does not exist
 * yet, else what markAttempt moves the mark on from.
 */
async function admitWrite(workflowPath, { env, host }) {
  const attempt = verifyAttemptOf({ env, host });
  if (attempt === null) return null;
  let text;
  try {
    text = await readFile(workflowPath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
  const { frontmatter } = parseWorkflowFile(text);
  const before = handoffState(frontmatter);
  const { bound } = admitAttempt(frontmatter, before, attempt);
  return { attempt, before, bound, mark: frontmatter.verify_attempt };
}

/**
 * The text a write of a workflow record leaves: when its lock admitted it
 * under an autopilot run (`ownership.held`), held to the attempt mark
 * (markAttempt) first; the handoff stamped in every case
 * (assembleWorkflowFile).
 */
function workflowText(frontmatter, body, ownership, flags) {
  if (ownership?.held) markAttempt(frontmatter, ownership.held, flags);
  if (flags?.keepRevision !== true) bumpRevision(frontmatter);
  // ADR-0074 Decision 5, item 2 (C1) — the next step's detail, last: over the
  // body and every field as this write leaves them (recordNextStepDetail).
  if (flags?.detail) recordNextStepDetail(frontmatter, body, flags.detail);
  const text = assembleWorkflowFile(frontmatter, body);
  if (flags?.detail) assertDetailFrontmatterBound(text);
  return text;
}

/**
 * ADR-0074 Decision 4, item 3 (implementation note of 2026-12-09, B2) — every
 * write of a workflow record moves its `revision` on by one (absent reads 0),
 * so a check that read it and a later write can tell whether the workflow
 * changed in between. Two writes keep it: a snapshot (the Stop and pre-compact
 * hooks' `snapshot`, which the content and publication digests leave out as
 * no change, so a chain resumed after a turn end is not refused for it) and
 * the archive's mark-only write under an autopilot run, which moves only the
 * attempt mark before the destination is published. Called on the record
 * about to be written, never on a read-back assembly.
 */
export function bumpRevision(frontmatter) {
  const current = projectRevision(frontmatter);
  if (current >= Number.MAX_SAFE_INTEGER) {
    throw new Error(`${REVISION_KEY} ${current} cannot move on: it is the largest whole number a reader keeps; nothing was written`);
  }
  frontmatter[REVISION_KEY] = current + 1;
}

// Write a workflow record under its lock (`ownership`, as withFileLock gives
// it): the attempt mark moved on (workflowText), then the atomic write.
async function writeWorkflow(workflowPath, frontmatter, body, ownership, flags) {
  await atomicWrite(workflowPath, workflowText(frontmatter, body, ownership, flags), ownership);
}

// Before a write beside the workflow (its review ledger, a consensus task
// file, a move of either) that its lock admitted under an autopilot run: the
// mark moves on as a write of the workflow that changes nothing would, so a
// step whose first write is one beside the workflow is bound like any other.
// It comes first, an admitted write of the workflow itself: a failure or a
// kill before the side write leaves the mark on this step, and the step it
// replaced stays refused. A step the mark already names (`bound`) leaves it as
// it is.
async function markBeside(workflowPath, ownership) {
  if (!ownership?.held || ownership.held.bound) return;
  const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  await writeWorkflow(workflowPath, frontmatter, body, ownership);
}

// The verify commands read and write only records of this release's form; a
// record a later release wrote (a higher `v`) is carried, never interpreted
// (lib/verify.mjs header).
function refuseNewerRecords(frontmatter, what) {
  const newer = VERIFY_KEYS.filter((k) => isNewerRecord(frontmatter[k]));
  if (newer.length > 0) {
    throw new Error(
      `${newer.map((k) => `${k} (v ${frontmatter[k].v})`).join(', ')} was written by a later release than this one, ` +
        `which writes v ${VERIFY_RECORD_VERSION}; ${what} is left to that release (lib/verify.mjs header)`,
    );
  }
}

// The tested tree (item 5): the checkout this process runs in, which must be
// a checkout of the workflow's repository (one git common dir) on the
// workflow's branch. The stored repo_root is never taken for it.
function testedTree(cwd, workflowPath, frontmatter) {
  const top = gitOut(cwd, ['rev-parse', '--show-toplevel'])?.trim();
  if (!top) throw new Error(`the tested tree cannot be told: ${cwd} is not in a git checkout`);
  const common = (dir) => {
    const out = gitOut(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])?.trim();
    if (!out) return null;
    try { return realpathSync(out); } catch { return out; }
  };
  const mine = common(top);
  const theirs = common(dirname(workflowPath));
  if (mine === null || theirs === null || mine !== theirs) {
    throw new Error(`the checkout ${top} is not a checkout of the repository that holds ${workflowPath}; a request is recorded from the workflow's own checkout`);
  }
  const branch = gitOut(top, ['branch', '--show-current'])?.trim() ?? '';
  if (branch !== frontmatter.git_baseline?.branch) {
    throw new Error(`the checkout ${top} is on ${JSON.stringify(branch)}, not the workflow's branch ${JSON.stringify(frontmatter.git_baseline?.branch)}`);
  }
  return top;
}

// The workflow's own state a request needs: active, waiting on nobody. The
// phase says whether it is terminal: a marker an interactive verb left on is
// not the state of a workflow a later verb resumed (its Phase 0 moves the
// phase on and keeps the marker), and the request turns that marker off.
// `settling` (verify-request-check only) names the peer run the finalize
// settles before its last write: that one pending entry is not counted.
function assertRequestable(frontmatter, { settling = null } = {}) {
  if (terminalPhases().has(frontmatter.current_phase)) {
    throw new Error(`the workflow is terminal (${frontmatter.current_phase}); a request is recorded only by an active workflow`);
  }
  const pending = (Array.isArray(frontmatter.pending_ensemble) ? frontmatter.pending_ensemble : [])
    .filter((e) => settling === null || settling === '' || e?.run_id !== settling);
  if (pending.length > 0) {
    throw new Error(
      `a peer ensemble is still pending (${pending.map((e) => e.run_id).join(', ')}); ` +
        'collect it and settle it first — the next step is published only once the step is settled (ADR-0063 D5)',
    );
  }
  if (frontmatter.awaiting_owner_gate !== undefined) {
    throw new Error(`owner gate ${frontmatter.awaiting_owner_gate} is set; a workflow waiting on its owner records no request`);
  }
}

function historyUpdated(frontmatter, host, nowIso) {
  frontmatter.updated_at = nowIso;
  frontmatter.host_history = [...(frontmatter.host_history ?? []), { host, at: nowIso, event: 'updated' }];
}

// The request's own rules, before any workflow is read: the next step is
// `verify` with no verb, the file parses as a request, and its confidence is
// the next step's. Shared by finish-verb and verify-request-check.
function verifyRequestInput(nextStep, input) {
  const fields = normalizeNextStep(nextStep, { allowVerify: true });
  if ('next_step_verb' in fields) throw new Error('next step verify names no verb: the step that follows a batch is the request\'s on_pass');
  const parsed = parseRequestInput(input, { verbs: VALID_VERBS });
  if (parsed.confidence !== fields.next_step_confidence) {
    throw new Error(`--next-step-confidence ${fields.next_step_confidence} is not the request's confidence ${parsed.confidence}`);
  }
  return { fields, parsed };
}

// The request bound to this step and this workflow, as finish-verb records
// it: the offer, the workflow's state, the tested tree, each check against the
// declaration at the offer's commit and each path argument against the tree.
// One function for the write and for verify-request-check, so the check a
// finalize runs before its first write refuses exactly what the last write
// would (`settling` aside: the peer run the finalize settles first). The
// record a new request becomes (`request`, null for a retry of the stored
// one) is built here too, so its size is held to the cap in both.
function bindVerifyRequest(frontmatter, { workflowPath, parsed, env, host, cwd, settling = null, now = new Date() }) {
  const offer = verifyOffer({ env, host, cwd });
  if (!offer.on) {
    throw new Error(`next step verify is refused: missing ${offer.missing} (ADR-0068 Decision 5, item 11)`);
  }
  refuseNewerRecords(frontmatter, 'recording a request');
  assertRequestable(frontmatter, { settling });
  const tree = testedTree(cwd, workflowPath, frontmatter);
  for (const check of parsed.checks) resolveCheck(offer.declaration, check, { tree });
  // ADR-0068 Decision 5, amendment of 2026-11-10 (C178) — the batch's cap on
  // mutation cases, held here for the request's own checks: the driver holds
  // the whole batch to it, and refuses one over it before anything runs.
  const cases = verifyCaseCount(offer.declaration, parsed.checks);
  if (cases > MAX_BATCH_MUTATE_CASES) {
    throw new Error(`the request names ${cases} mutation case ids, more than the ${MAX_BATCH_MUTATE_CASES} one verification batch runs (ADR-0068 Decision 5, amendment of 2026-11-10); name the cases of the gate or fail-closed code the change touches, and leave the rest to a later request`);
  }
  const bound = {
    workflow_id: frontmatter.workflow_id,
    run_id: offer.runId,
    step: offer.step,
    baseline: offer.commit,
    declaration_digest: offer.declaration.digest,
    checks: parsed.checks,
    on_pass: parsed.on_pass,
    confidence: parsed.confidence,
  };
  const id = verifyRequestId(bound);
  const stored = frontmatter.verify_request;
  if (stored?.id === id) return { bound, id, request: null };
  const request = {
    v: VERIFY_RECORD_VERSION, id, ...bound, recorded_at: isoUtc(now),
    previous: stored ? previousOf(stored, frontmatter.verify_results) : null,
  };
  if (scalarBytes('verify_request', request) > MAX_REQUEST_BYTES) {
    throw new Error(`the request takes more than ${MAX_REQUEST_BYTES} bytes; ask for fewer checks`);
  }
  // The record is held to its reader's rules here, the ones every later read
  // of the workflow applies, so no request passes the check that the stored
  // record would refuse.
  validateStoredRequest(request, { verbs: VALID_VERBS });
  return { bound, id, request };
}

/**
 * verify-request-check: whether finish-verb --next-step-kind verify would
 * take this request now, written nowhere. A finalize runs it before its first
 * write (the peer run's settle), so a request the last write would refuse
 * stops the block with the workflow as it was, never with half a handoff
 * written (ADR-0068 Decision 5, `verify-runbooks`). `settling` is the peer
 * run that settle pops first, the one pending entry not counted. The critique
 * cap is judged too (C176), with the run taken as counted, since it is not
 * settled yet (critiqueRounds `assumeCounted`). Returns
 * `{ ok: true, request_id }`; throws finish-verb's message otherwise.
 */
export async function checkVerifyRequest({
  workflowPath, host, nextStep, input, env = process.env, cwd = process.cwd(), settling = null,
}) {
  validateHost(host);
  const { parsed } = verifyRequestInput(nextStep, input);
  const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  const capRefusal = critiqueCapRefusal(frontmatter, body, {
    nextStep, verifyRequest: parsed, autopilot: autopilotMode({ env, host }).active, assumeCounted: true,
  });
  if (capRefusal !== null) throw new Error(capRefusal);
  const { id } = bindVerifyRequest(frontmatter, { workflowPath, parsed, env, host, cwd, settling });
  return { ok: true, request_id: id };
}

/**
 * finish-verb --next-step-kind verify: record the step's request and the next
 * step `verify` in one locked write. Every check runs inside the lock: the
 * offer, the workflow's state, the tested tree, each check against the
 * declaration at the offer's commit and each path argument against the tree.
 * A retry of the same request (same id) leaves the stored one untouched,
 * recorded_at included; a new one replaces it, deletes the old results, and
 * keeps the old request's last ended batch as `previous`.
 */
export async function recordVerifyRequest({
  workflowPath, host, nextAction, nextStep, input, env = process.env, cwd = process.cwd(), now = new Date(),
  // ADR-0068 Decision 2 (N4) — as setTerminal's: the last write closes it.
  operationDir,
  // finish-verb's (C176): count the critique run in progress in this write.
  countCritique = false,
  // finish-verb's (ADR-0072 groundwork), as appendPhase's.
  critiqueOutcome,
  // finish-verb's (ADR-0074 Decision 5, item 2, C1): the verify next step's
  // detail, its arguments `{}` (nextStepDetailPlan).
  recordDetail = false,
  nextStepDetail,
  // finish-verb's, as appendPhase's.
  knownLimitsRepoRoot,
}) {
  validateHost(host);
  const { fields, parsed } = verifyRequestInput(nextStep, input);
  const detailPlan = recordDetail ? nextStepDetailPlan(fields, nextStepDetail) : null;
  const adviceCheckout = detailPlan !== null ? sessionCheckout(workflowPath) : null;
  const operation = await prepareOperation({ point: 'close', operationDir, workflowPath, host, env, now });
  return withOperation(operation, () => withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    const { request } = bindVerifyRequest(frontmatter, { workflowPath, parsed, env, host, cwd, now });
    operation.inLock(frontmatter);
    const stored = frontmatter.verify_request;
    // A stale attempt never rolls the record back (admitAttempt, markAttempt):
    // the mark (`verify_attempt`) outlives the request and binds the step that
    // last wrote the handoff to what it left, so a late retry neither reopens
    // the driver's writes nor replaces a newer handoff.
    const pending = frontmatter.next_step_kind === 'verify' && stored !== undefined && stored.answered_by === undefined;
    const since = pending ? null
      : stored === undefined ? 'dropped by a verb that ended with another next step'
        : stored.answered_by !== undefined ? `answered by batch ${stored.answered_by}` : 'taken up by a verb';
    let unchanged = false;
    if (request === null) {
      unchanged = true;
    } else {
      frontmatter.verify_request = request;
      delete frontmatter.verify_results;
    }
    for (const k of NEXT_STEP_CLEAR_KEYS) delete frontmatter[k];
    Object.assign(frontmatter, fields);
    if (nextAction !== undefined) frontmatter.next_action = nextAction;
    if (frontmatter.terminal_marker === true) frontmatter.terminal_marker = false;
    if (countCritique) {
      countCritiqueRound(frontmatter, body, { env, host, nextStep, verifyRequest: parsed });
      await recordCritiqueOutcome(workflowPath, frontmatter, body, { env, host, input: critiqueOutcome, now });
      // ADR-0072 Decision 2 — the cap decided on the findings just recorded.
      await assertCapFindings(workflowPath, frontmatter, body, { env, host, nextStep, verifyRequest: parsed, input: critiqueOutcome, repoRoot: knownLimitsRepoRoot });
    }
    historyUpdated(frontmatter, host, isoUtc(now));
    const detail = await nextStepDetailFlags(frontmatter, detailPlan, { host, checkout: adviceCheckout, now });
    // The record is checked whole, the mark it moves on included.
    const text = workflowText(frontmatter, body, ownership, { request: true, since, detail });
    validateSchema14Fields(frontmatter);
    await atomicWrite(workflowPath, text, ownership);
    return { frontmatter, workflowPath, request: frontmatter.verify_request, retried: unchanged };
  }, { env, host, writer: writerOf(operation) }));
}

// The request a driver write is for: still pending (the next step `verify`,
// the request named), so a write delayed past the requesting verb's Phase 0,
// or past a newer request, is refused.
function pendingRequest(frontmatter, requestId) {
  if (frontmatter.next_step_kind !== 'verify' || frontmatter.verify_request === undefined) {
    throw new Error('no request is pending on this workflow (its next step is not verify): a verb has taken it up since');
  }
  if (frontmatter.verify_request.id !== requestId) {
    throw new Error(`the pending request is ${frontmatter.verify_request.id}, not ${requestId}: a newer request replaced it`);
  }
  return frontmatter.verify_request;
}

// The request's own results (they are deleted with a replaced request).
function ownResults(frontmatter, requestId) {
  const res = frontmatter.verify_results;
  return res?.request_id === requestId ? res : null;
}

const same = (a, b) => canonicalJson(a) === canonicalJson(b);
const startOf = (b) => ({
  batch_id: b.batch_id, run_id: b.run_id, continues: b.continues, tree_start: b.tree_start,
  declaration_commit: b.declaration_commit, declaration_digest: b.declaration_digest,
  checks: b.checks, checks_digest: b.checks_digest, started_at: b.started_at,
});

// One locked write for the driver's commands. `apply(frontmatter)` checks and
// changes the record in place and returns 'changed', or 'unchanged' for a
// replay identical to what is stored, which writes nothing: a record identical
// to the stored one is a no-op whatever the state since, and a different one
// for the same batch or index is refused, so a result is never overwritten.
// `writer` (LANE_WRITERS): a batch's start or restart is `job`, so none starts
// in a held lane (ADR-0068 Decision 2, item 3); its results, end and pass are
// `machine`, a job that was running when the hold was set (item 4).
async function verifyWrite({ workflowPath, host, now = new Date(), env = process.env, writer = LANE_WRITERS.job }, apply) {
  validateHost(host);
  // The driver runs outside any run, so its writes are an owner's to the mark
  // (withFileLock): one made from a step is held to it.
  return withFileLock(workflowPath, async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    refuseNewerRecords(frontmatter, 'a driver\'s write');
    if (apply(frontmatter) === 'unchanged') return { unchanged: true };
    historyUpdated(frontmatter, host, isoUtc(now));
    // The record is checked whole, the mark it moves on included.
    const text = workflowText(frontmatter, body, ownership);
    validateSchema14Fields(frontmatter);
    await atomicWrite(workflowPath, text, ownership);
    return { recorded: true };
  }, { env, host, writer });
}

// What a start and a restart both hold a batch to, none of it about earlier
// batches: the declaration at `declaration_commit`, read by the persona and
// held to `declaration_digest`; the request's worker checks, as it resolves
// them; and the batch's worst-case results beside `kept`, the batches the
// write keeps, within the budget, so no later write fails on size.
function admitStart(workflowPath, request, start, kept) {
  const read = declarationAt(dirname(workflowPath), start.declaration_commit);
  if (read.problem) throw new Error(`batch ${start.batch_id}: the persona cannot read ${read.problem}`);
  if (read.declaration.digest !== start.declaration_digest) {
    throw new Error(`batch ${start.batch_id}: the declaration at ${start.declaration_commit} has digest ${read.declaration.digest}, not the batch's ${start.declaration_digest}`);
  }
  const mismatch = workerChecksProblem(read.declaration, request, start);
  if (mismatch) throw new Error(mismatch);
  const worst = worstCaseBytes(kept, start);
  if (worst > MAX_RESULTS_BYTES) {
    throw new Error(`batch ${start.batch_id}'s results could take ${worst} bytes, more than the ${MAX_RESULTS_BYTES} a workflow keeps; split the checks`);
  }
}

/**
 * verify-batch-start: the driver starts a batch for the pending request. Its
 * digest is recomputed from its argv list; its worker checks are the
 * request's, in order, each with the argv the declaration it names
 * (read at `declaration_commit`, its digest held to `declaration_digest`)
 * resolves the request's check to; one batch is open at a time; and the
 * batch's worst-case results must fit the budget after retention, so no
 * later write fails on size.
 *
 * Item 7: a request's first batch continues nothing, and a later one only
 * the request's latest batch, ended cut short: a batch that passed, failed or
 * ended with no evidence is followed by on_pass or the verb, never by another
 * batch. Taken up on the same tree with the same commands, the continuation
 * starts with the latest batch's passed results carried into it, and goes on
 * from its first check that did not pass (`carryOver`). A record the driver
 * cannot trust is set aside whole with `verify-batch-restart` instead.
 */
export async function recordBatchStart({ workflowPath, host, requestId, input, now }) {
  const start = parseBatchStart(input);
  return verifyWrite({ workflowPath, host, now }, (fm) => {
    const known = ownResults(fm, requestId)?.batches.find((b) => b.batch_id === start.batch_id);
    if (known) {
      if (same(startOf(known), start)) return 'unchanged';
      throw new Error(`batch ${start.batch_id} is already recorded with another start; a record is never overwritten`);
    }
    const request = pendingRequest(fm, requestId);
    const batches = ownResults(fm, requestId)?.batches ?? [];
    const open = batches.find((b) => b.end === undefined);
    if (open) throw new Error(`batch ${open.batch_id} is still open; it ends before another starts`);
    const latest = batches.at(-1) ?? null;
    if (latest && start.started_at < latest.started_at) {
      throw new Error(`batch ${start.batch_id} starts before batch ${latest.batch_id}, the latest: a stale start`);
    }
    if (latest === null && start.continues !== null) {
      throw new Error(`batch ${start.batch_id} continues ${start.continues}, but request ${requestId} has no batch yet`);
    }
    if (latest !== null) {
      if (latest.end !== 'cut-short') {
        throw new Error(`batch ${latest.batch_id}, the request's latest, ended ${latest.end}: only a batch cut short is taken up again, and nothing else follows a batch that ended`);
      }
      if (start.continues !== latest.batch_id) {
        throw new Error(`batch ${start.batch_id} continues ${start.continues ?? 'nothing'}, not ${latest.batch_id}, the request's latest batch, cut short`);
      }
    }
    const carried = latest ? carryOver(latest, start) : [];
    const kept = { v: 1, request_id: requestId, batches: retainBatches(batches) };
    admitStart(workflowPath, request, start, kept);
    fm.verify_results = { ...kept, batches: [...kept.batches, { ...start, results: carried }] };
    return 'changed';
  });
}

/**
 * verify-batch-restart: the driver sets aside the pending request's whole
 * record (every batch, open or ended, with its results, ends and carried
 * results) and starts the request again whole, in one write (lib/verify.mjs
 * header: no untrusted record decides whether a check runs). The batch is a
 * start that continues nothing and carries nothing, held to every rule of an
 * ordinary start that is not about earlier batches (the declaration at
 * `declaration_commit`, the request's worker checks, the digest), its
 * worst-case results sized against an empty history. `replaces` names the
 * record the driver read: the sha256 of the stored `verify_results` text
 * (`results_digest` in verify-results), or null when there is none; any
 * other record is refused as stale, so a delayed replay never erases later
 * results. A replay identical to a recorded batch writes nothing.
 */
export async function recordBatchRestart({ workflowPath, host, requestId, replaces, input, now }) {
  const start = parseBatchStart(input);
  if (start.continues !== null) {
    throw new Error(`a restart continues nothing (batch ${start.batch_id} continues ${start.continues}): it sets every earlier batch aside`);
  }
  if (replaces !== null && !(typeof replaces === 'string' && /^[0-9a-f]{64}$/.test(replaces))) {
    throw new Error('replaces is not the 64-hex digest of the stored verify_results (results_digest), or null when there are none');
  }
  return verifyWrite({ workflowPath, host, now }, (fm) => {
    const known = ownResults(fm, requestId)?.batches.find((b) => b.batch_id === start.batch_id);
    if (known) {
      if (same(startOf(known), start)) return 'unchanged';
      throw new Error(`batch ${start.batch_id} is already recorded with another start; a record is never overwritten`);
    }
    const request = pendingRequest(fm, requestId);
    const stored = resultsDigest(fm.verify_results);
    if (replaces !== stored) {
      throw new Error(`the stored results are ${stored ?? 'none'}, not ${replaces ?? 'none'}, the record this restart sets aside: a stale restart records nothing`);
    }
    const empty = { v: 1, request_id: requestId, batches: [] };
    admitStart(workflowPath, request, start, empty);
    fm.verify_results = { ...empty, batches: [{ ...start, results: [] }] };
    return 'changed';
  });
}

/** verify-result: one check's result, in index order, never after a check that did not pass. */
export async function recordResult({ workflowPath, host, requestId, batchId, input, now }) {
  const result = parseResult(input);
  return verifyWrite({ workflowPath, host, now, writer: LANE_WRITERS.machine }, (fm) => {
    const known = ownResults(fm, requestId)?.batches.find((b) => b.batch_id === batchId);
    const stored = known?.results.find((r) => r.index === result.index);
    if (stored) {
      if (same(stored, result)) return 'unchanged';
      throw new Error(`check ${result.index} of batch ${batchId} already has a result; a result is never overwritten`);
    }
    pendingRequest(fm, requestId);
    if (!known) throw new Error(`no batch ${batchId} of request ${requestId} is recorded`);
    const problem = resultProblem(known, result);
    if (problem) throw new Error(problem);
    known.results.push(result);
    return 'changed';
  });
}

/** verify-batch-end: how the batch ended, consistent with its results and trees. */
export async function recordBatchEnd({ workflowPath, host, requestId, batchId, input, now }) {
  const end = parseEnd(input);
  return verifyWrite({ workflowPath, host, now, writer: LANE_WRITERS.machine }, (fm) => {
    const known = ownResults(fm, requestId)?.batches.find((b) => b.batch_id === batchId);
    if (known?.end !== undefined) {
      const stored = { tree_end: known.tree_end, end: known.end, cause: known.cause, ended_at: known.ended_at };
      if (same(stored, end)) return 'unchanged';
      throw new Error(`batch ${batchId} has already ended (${known.end}); an end is never overwritten`);
    }
    pendingRequest(fm, requestId);
    if (!known) throw new Error(`no batch ${batchId} of request ${requestId} is recorded`);
    const problem = endProblem(known, end);
    if (problem) throw new Error(`batch ${batchId}: ${problem}`);
    Object.assign(known, end);
    return 'changed';
  });
}

/**
 * verify-pass: the request's latest batch ended `passed`, so its `on_pass`
 * becomes the next step, and the request records the batch that answered it.
 * The request and its results stay readable for the step that follows.
 */
export async function recordPass({ workflowPath, host, requestId, batchId, now }) {
  return verifyWrite({ workflowPath, host, now, writer: LANE_WRITERS.machine }, (fm) => {
    if (fm.verify_request?.id === requestId && fm.verify_request.answered_by !== undefined) {
      if (fm.verify_request.answered_by === batchId) return 'unchanged';
      throw new Error(`request ${requestId} was answered by batch ${fm.verify_request.answered_by}, not ${batchId}`);
    }
    const request = pendingRequest(fm, requestId);
    const latest = ownResults(fm, requestId)?.batches.at(-1);
    if (!latest || latest.batch_id !== batchId) throw new Error(`batch ${batchId} is not request ${requestId}'s latest batch`);
    if (latest.end !== 'passed') throw new Error(`batch ${batchId} ended ${latest.end ?? 'not yet'}, not passed: only a passing batch takes on_pass`);
    for (const k of NEXT_STEP_CLEAR_KEYS) delete fm[k];
    fm.next_step_kind = request.on_pass.kind;
    if (request.on_pass.kind === 'verb') fm.next_step_verb = request.on_pass.verb;
    fm.next_step_confidence = request.on_pass.confidence;
    fm.verify_request = { ...request, answered_by: batchId };
    return 'changed';
  });
}

/**
 * verify-results: the request, its previous answer and its batches, each
 * check's evidence and whether it applies, and `results_digest`, the record a
 * restart names as the one it sets aside.
 */
export async function readVerifyResults({ workflowPath, treeDigest = null, currentTree = false, cwd = process.cwd() }) {
  if (treeDigest !== null && currentTree) throw new Error('--tree-digest and --current-tree are two answers to one question: give one');
  if (treeDigest !== null && !(typeof treeDigest === 'string' && /^[0-9a-f]{64}$/.test(treeDigest))) throw new Error('--tree-digest is not a 64-hex digest');
  const { frontmatter } = await readWorkflow(workflowPath);
  refuseNewerRecords(frontmatter, 'reading its results');
  // The tree is digested only when there is a result to judge: with no
  // request a resume prints nothing, and reads no tree for it.
  const digest = currentTree && frontmatter.verify_request !== undefined ? currentTreeDigest(testedTree(cwd, workflowPath, frontmatter)) : treeDigest;
  return {
    pending: frontmatter.next_step_kind === 'verify',
    results_digest: resultsDigest(frontmatter.verify_results),
    ...(currentTree ? { tree_digest: digest } : {}),
    ...readResults(frontmatter.verify_request ?? null, frontmatter.verify_results ?? null, { treeDigest: digest }),
  };
}

// The orchestrator's lock fence in a lane: its bookkeeping, not the lane's
// content (lane-digest.mjs).
const LANE_WORKTREE_LOCK_REL = '.agentic-plugins/runs/autopilot/worktree.lock';

/**
 * The tested tree's digest as the driver takes it at a batch's start and end
 * (Decision 2, item 7; the orchestrator's scripts/lib/lane-digest.mjs
 * treeDigest, version 1): sha256 over `git write-tree` of every non-ignored
 * file, through a temporary index seeded from a copy of the checkout's own
 * (its assume-unchanged and skip-worktree bits cleared, every entry racily
 * clean), the orchestrator's lock fence left out, HEAD, and each checked-out
 * submodule's own digest (an uninitialized one by its gitlink). The two are
 * held equal by tests/persona-pipeline/test-verify-runbooks.mjs: a result
 * `applies` now only when its batch's tree is this one. No inherited GIT_*
 * variable reaches git; the checkout's real index is never touched.
 */
export function currentTreeDigest(top) {
  const unscoped = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (cwd, args, extra = {}) => execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...unscoped, ...extra }, maxBuffer: 256 * 1024 * 1024, timeout: 120_000,
  });
  const root = git(top, ['rev-parse', '--show-toplevel']).trim();
  const realIndex = resolvePath(root, git(root, ['rev-parse', '--git-path', 'index']).trim());
  const dir = mkdtempSync(join(tmpdir(), 'agentic-tree-digest-'));
  const index = join(dir, 'index');
  try {
    if (existsSync(realIndex)) {
      copyFileSync(realIndex, index);
      utimesSync(index, 1, 1);
    }
    const withIndex = { GIT_INDEX_FILE: index };
    const hidden = git(root, ['ls-files', '-v', '-z'], withIndex).split('\0').filter(Boolean)
      .filter((l) => /^[a-zS] /.test(l)).map((l) => l.slice(2));
    for (const flag of ['--no-assume-unchanged', '--no-skip-worktree']) {
      for (let i = 0; i < hidden.length; i += 500) git(root, ['update-index', flag, '--', ...hidden.slice(i, i + 500)], withIndex);
    }
    git(root, ['add', '-A', '--', '.'], withIndex);
    git(root, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', LANE_WORKTREE_LOCK_REL], withIndex);
    const tree = git(root, ['write-tree'], withIndex).trim();
    let head = null;
    try { head = git(root, ['rev-parse', '--verify', '-q', 'HEAD']).trim(); } catch { head = null; }
    const h = createHash('sha256').update(`tree ${tree}\nhead ${head ?? 'none'}\n`);
    const links = git(root, ['ls-files', '-s', '-z'], withIndex).split('\0').filter((l) => l.startsWith('160000 '));
    for (const l of links.sort()) {
      const rel = l.slice(l.indexOf('\t') + 1);
      const sub = join(root, rel);
      h.update(`submodule ${rel} ${existsSync(join(sub, '.git')) ? currentTreeDigest(sub) : `gitlink ${l.split(' ')[1]}`}\n`);
    }
    return h.digest('hex');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SUMMARY_FAILING_SHOWN = 5;

/**
 * The resume's summary of verify-results (`--format text`): a few lines a verb
 * reads before it acts, bounded (the latest batch only, at most five failing
 * tests a check, each as the driver cut it). Empty when the workflow holds no
 * request. It names, for each check, its kind and command, its outcome, whether
 * it is evidence (it ran to its end on an unchanged tree) and whether it
 * applies to the tree now, its failing tests, and its log under the run
 * directory of the run that recorded it.
 */
export function formatVerifySummary(read) {
  if (!read.request) return '';
  const q = read.request;
  const state = read.pending ? 'pending: the driver has not answered it yet'
    : read.answered_by ? `answered by batch ${read.answered_by}, which passed`
      : 'taken up: the driver resumed this verb with its results';
  const last = read.batches.at(-1);
  // The rows below list the last batch's checks: the request's, and those the
  // driver added (origin driver), counted apart.
  const added = last ? last.checks.filter((c) => c.origin === 'driver').length : 0;
  const counted = `${q.checks.length} check(s) requested${added > 0 ? `, ${added} added by the driver` : ''}`;
  const lines = [`Verification request ${q.id} (step ${q.step} of run ${q.run_id}; ${counted}; on_pass ${q.on_pass.kind}${q.on_pass.verb ? ` ${q.on_pass.verb}` : ''}): ${state}.`];
  if (!last) {
    lines.push('- No batch has run yet.');
  } else {
    const tree = last.tree_end !== null && last.tree_end !== last.tree_start ? '; the tree changed during the batch, so none of it is evidence' : '';
    lines.push(`- Batch ${last.batch_id}: ${last.end === null ? 'still open (no end recorded)' : `ended ${last.end}${last.cause ? ` (${last.cause})` : ''}`}${tree}.`);
    for (const c of last.checks) {
      const r = c.result;
      const command = Array.isArray(c.argv) ? c.argv.join(' ') : c.kind;
      const outcome = r === null ? 'not run' : `${r.outcome}${r.exit !== null && r.exit !== undefined ? ` (exit ${r.exit})` : r.signal ? ` (${r.signal})` : ''}`;
      const applies = c.applies === null ? 'unknown' : c.applies ? 'yes' : 'no';
      lines.push(`  ${c.index + 1}. ${c.kind} [${c.origin}] ${command}: ${outcome}; evidence ${c.evidence ? 'yes' : 'no'}; applies to the tree now: ${applies}.`);
      if (r && r.failing_tests.length > 0) {
        const shown = r.failing_tests.slice(0, SUMMARY_FAILING_SHOWN);
        const more = r.failing_tests.length - shown.length + (r.failing_tests_more ?? 0);
        lines.push(`     failing: ${shown.join(' | ')}${more > 0 ? ` (and ${more} more)` : ''}`);
      }
      if (r && c.recorded_by) {
        lines.push(typeof r.log === 'string' && r.log !== ''
          ? `     log: .agentic-plugins/runs/autopilot/${c.recorded_by.run_id}/${r.log} (in the checkout the run was launched from)`
          : '     log: none was kept for this check');
      }
    }
  }
  if (read.previous) lines.push(`- The request before it ended ${read.previous.end}.`);
  return `${lines.join('\n')}\n`;
}

export { VERIFY_RECORD_CAPABILITY };

// ---- capability-only writers (ADR-0066 Decision 3) ---------------------------
// dispatch_target: the P10 write-ahead marker and the mid-flight detach.
// commit_surface: entering the commit. Each refuses when its capability is
// off; the CLI cases refuse first.

/**
 * ADR-0028 §P10 — set the parent_writeback_at write-ahead marker.
 *
 * Phase 7 invokes this immediately BEFORE calling writebackParent so
 * that a crash between writeback and set-terminal leaves a durable
 * "writeback attempted" record. It does not gate later calls: the
 * orchestrator writes its engineer-terminal note once per engineer
 * workflow and commit and does nothing on a repeat, so the Stop hook
 * calls again whether or not the marker is present (ADR-0062 §Decision 2).
 */
export async function setParentWritebackMarker({
  workflowPath, host, at, now = new Date(),
  // As every writer's: the attempt mark (withFileLock, ADR-0068 Decision 5).
  env = process.env,
}) {
  requireCapability('dispatch_target', 'setParentWritebackMarker');
  validateHost(host);
  if (typeof at !== 'string' || at.length === 0) {
    throw new Error('setParentWritebackMarker: at must be a non-empty string');
  }
  return withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    const nowIso = isoUtc(now);
    frontmatter.parent_writeback_at = at;
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event: 'updated' },
    ];
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    return { frontmatter, workflowPath };
  }, { env, host, writer: LANE_WRITERS.plain });
}

/**
 * ADR-0028 §P10 — clear the parent_writeback_at write-ahead marker on
 * writeback failure. Idempotent: a missing marker leaves the file
 * unchanged. Phase 7 calls this when writebackParent returns a
 * failure, so the record says the writeback did not happen; the Stop
 * hook's call is the retry.
 */
export async function clearParentWritebackMarker({
  workflowPath, host, now = new Date(), env = process.env,
}) {
  requireCapability('dispatch_target', 'clearParentWritebackMarker');
  validateHost(host);
  return withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    if (!('parent_writeback_at' in frontmatter)) {
      // Idempotent — nothing to clear, no host_history churn.
      return { frontmatter, workflowPath, skipped: true };
    }
    const nowIso = isoUtc(now);
    delete frontmatter.parent_writeback_at;
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event: 'updated' },
    ];
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    return { frontmatter, workflowPath };
  }, { env, host, writer: LANE_WRITERS.plain });
}

/**
 * ADR-0063 G1 — enter the commit: the workflow is not terminal while
 * `/engineer:commit` (or /engineer:start Phase 7) is committing it. A verb
 * chain run interactively ends each verb terminal (`summary-complete` + the
 * marker), and a split whose second commit fails would otherwise leave that
 * inherited marker in front of the Stop hook with HEAD moved, which archives
 * the half-committed workflow and notes its commit on the parent. Phase 7's
 * own terminal write, after every post-commit gate, turns it back on.
 */
export async function beginCommit({
  workflowPath, host, env = process.env, now = new Date(),
  // ADR-0074 Decision 5, item 2 (C1) — `{ revision, digest }` the check
  // before the commit read, and `{ repoRoot, paths, expected }`, the
  // projection Phase 7's plan printed for the staging set this execute
  // commits (commitProjection, taken just before the lock): both compared
  // under this write's lock, before anything changes, so a write landing
  // while the commit waits for the lock, or an edit since the plan, is
  // refused, with the workflow, the index and HEAD as they were
  // (BasisMovedError). An edit to the tree after the projection is taken,
  // while the commit waits for the lock or its loop stages, is not caught:
  // no lock holds the tree (a known limit, ADR-0074 history of 2026-12-10).
  basis,
  projection,
  // ADR-0073 Decision 3, exit (c) (implementation note of 2026-12-13) — a
  // new commit is admitted again here, under the lock, from the workflow as
  // it is then (refineCommitAdmission): a hold recorded after Phase 7's own
  // check refuses it before anything is written (RefineHeldError). A
  // recovery, which lands nothing new, passes `admit: false`.
  admit = true,
}) {
  requireCapability('commit_surface', 'beginCommit');
  validateHost(host);
  const expected = basisOf(basis);
  if (projection !== undefined && (typeof projection?.expected !== 'string' || !/^[0-9a-f]{64}$/.test(projection.expected))) {
    throw new Error('the expected commit projection is not a sha256 digest (--expect-projection); nothing was written');
  }
  // The projection the tree gives now, taken before the lock (it stages the
  // set into a temporary index, which can take long, and the lock guards the
  // workflow, not the tree) and before the operation is prepared; compared
  // under the lock, after the basis.
  const projected = projection === undefined ? undefined : commitProjection(projection.repoRoot, projection.paths);
  // ADR-0068 Decision 2, item 7 (N4) — the commit's first write opens its
  // operation, which runs through the archive and the parent note after it
  // (closeArchivedCommit), or ends where the commit stops (endChildOperation).
  const operation = await prepareChildOperation({ point: 'open', kind: 'commit', workflowPath, host, env, now });
  // A write of the handoff (the phase, the marker), held to the attempt mark
  // (withFileLock, ADR-0068 Decision 5).
  return withOperation(operation, () => withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    assertFirstWriteBasis(frontmatter, body, expected, workflowPath);
    if (projected !== undefined && projected.projected !== projection.expected) {
      throw new BasisMovedError({
        revisionRead: expected?.revision ?? null, revisionNow: projectRevision(frontmatter), digestMoved: false, workflowPath,
        reason: projected.projected === null ? 'projection-unavailable' : 'projection-moved',
      });
    }
    if (admit) {
      const refusal = refineCommitAdmission(frontmatter, { workflowPath });
      if (refusal !== null) throw new RefineHeldError(refusal);
    }
    const nowIso = isoUtc(now);
    operation.inLock(frontmatter);
    frontmatter.current_phase = 'phase-7-commit';
    if (frontmatter.terminal_marker === true) frontmatter.terminal_marker = false;
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event: 'updated' },
    ];
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
    return { frontmatter, workflowPath, operation: operation.id, basisChecked: expected !== null, projectionChecked: projection !== undefined };
  }, { env, host, writer: writerOf(operation) }));
}

/**
 * N4 — end the child's open operation of `kind` with a write of its own, the
 * operation's last: only the entry goes (no `host_history` event, no
 * `updated_at`), so it is no progress (`policy.mjs` `childTuple`). Phase 7
 * calls it where a commit stops before its terminal write, and the Stop hook
 * after an archived commit's parent note (closeArchivedCommit); an archived
 * workflow (`archived`) holds no workflow of a run, so its lock admits no
 * attempt. `{ closed: true, id }`, or `{ closed: false }` when the child keeps
 * no such operation; a refused close (cleared by the owner, or its record
 * gone) throws, leaving the entry.
 */
export async function endChildOperation({ workflowPath, kind, id = null, host, env = process.env, now = new Date(), archived = false }) {
  validateHost(host);
  const operation = await prepareChildOperation({ point: 'close', kind, id, workflowPath, host, env, now });
  if (operation.id === null) return { closed: false };
  await withOperation(operation, () => withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    operation.inLock(frontmatter);
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
  }, archived ? { hold: false, writer: writerOf(operation) } : { env, host, writer: writerOf(operation) }));
  return { closed: true, id: operation.id };
}

/**
 * N4 — open (`openOperation`, the kind) or close (`closeOperation`) the
 * command's operation in its operation directory with a write of its own that
 * moves only the child's entry (no `host_history` event, no `updated_at`), so
 * it is no progress (`policy.mjs` `childTuple`): /peer-now registers its
 * consultation before the launch, since nothing it does before writes the
 * workflow, and ends it so when no note follows. A workflow that is no
 * macro's child is not written. `{ written, id }`.
 */
export async function bookkeepOperation({
  workflowPath, host, operationDir, openOperation, closeOperation = false, env = process.env, now = new Date(),
}) {
  validateHost(host);
  if ((openOperation !== undefined) === closeOperation) {
    throw new Error('an operation write opens its operation (--open-operation <kind>) or closes it (--close-operation true)');
  }
  if (operationDir === undefined || operationDir === null || operationDir === '') {
    throw new Error('an operation write takes the command\'s operation directory (--operation-dir)');
  }
  const operation = await prepareOperation({
    point: closeOperation ? 'close' : 'open', kind: openOperation, operationDir, workflowPath, host, env, now,
  });
  if (operation.id === null) return { written: false, id: null };
  await withOperation(operation, () => withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    operation.inLock(frontmatter);
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
  }, { env, host, writer: writerOf(operation) }));
  return { written: true, id: operation.id };
}

/**
 * ADR-0068 Decision 2, item 7 — the commit's operation runs through its
 * archive and the parent note after it: the Stop hook calls this once both
 * ran, on the archived file. A refusal (the owner cleared the operation, or
 * its record is gone) is reported and leaves the entry; it never fails the
 * hook.
 */
export async function closeArchivedCommit({ archivedPath, host, stderr = process.stderr, now = new Date() }) {
  try {
    return await endChildOperation({ workflowPath: archivedPath, kind: 'commit', host, now, archived: true });
  } catch (err) {
    stderr.write(`${personaName()}: the commit's operation on ${archivedPath} stays open: ${err.message}\n`);
    return { closed: false, error: err.message };
  }
}

/**
 * ADR-0019 §5 PR-E — mid-flight detach path invoked by orchestrator
 * /finalize / /abort step 2 when a child engineer workflow has NOT
 * reached a terminal commit. Two operations in one logical action:
 *
 *   1. Set `parent_detached: true` + `terminal_marker: false` on the
 *      child frontmatter (atomic under the per-file lock). The
 *      `parent_detached` field is closed-set per ADR-0019 PR-A — the
 *      schema already accepts it.
 *   2. Archive the workflow file (dir lock → file lock under
 *      `archiveWorkflow`).
 *
 * No parent writeback fires: the orchestrator already marked the
 * subtask `deferred` / `abandoned` in step 1, so there is no
 * `completed` semantic to propagate. ADR-0019 §6 lock-order is
 * naturally satisfied — this helper acquires only engineer-side
 * locks (per-file for the frontmatter mutation, dir+per-file inside
 * `archiveWorkflow`), all released before the orchestrator
 * re-acquires its own parent lock in step 3.
 *
 * @param {object} args
 * @param {string} args.workflowPath
 * @param {string} args.host
 * @param {string} args.repoRoot
 * @param {Date}   [args.now]
 * @returns {Promise<{detached: true, to: string, host: string} | {detached: false, reason: string}>}
 */
export async function detachArchive({
  workflowPath,
  host,
  repoRoot,
  now = new Date(),
  // Both writes, the mark and the archive, held to the attempt mark
  // (withFileLock, ADR-0068 Decision 5).
  env = process.env,
}) {
  requireCapability('dispatch_target', 'detachArchive');
  validateHost(host);
  if (typeof repoRoot !== 'string' || repoRoot.length === 0) {
    throw new Error('detachArchive: repoRoot is required (non-empty string)');
  }

  // ADR-0068 Decision 2, items 7 and 8 — the orchestrator's lifecycle archive
  // (abort, finalize) is a persona operation (kind `archive`) from the mark to
  // the archive, which ends it: admitted as a first write is (one at a time in
  // the lane, none while the holds cannot be read), so abort and finalize
  // archive a held lane's child, and a crash between the two leaves it open
  // for the owner (item 7).
  const operation = await prepareChildOperation({ point: 'open', kind: 'archive', workflowPath, host, env, now });

  // Step 1 — mark `parent_detached: true` + `terminal_marker: false`
  // under the per-file lock. The `parent_detached` field is already
  // in FRONTMATTER_KEY_ORDER + validateSchema11Fields (PR-A); we just
  // set the boolean and let the serializer preserve key order.
  await withOperation(operation, () => withFileLock(workflowPath, async (ownership) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    const nowIso = isoUtc(now);
    operation.inLock(frontmatter);
    frontmatter.parent_detached = true;
    // Explicitly set `false` (not absent) so a stop-archive evaluation
    // post-detach reads the gate as "did not pass" rather than "missing
    // — defaults to false". Same boolean-strict treatment as PR-C0's
    // §4 auto-terminal pass.
    frontmatter.terminal_marker = false;
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event: 'updated' },
    ];
    await writeWorkflow(workflowPath, frontmatter, body, ownership);
  }, { env, host, writer: writerOf(operation) }));

  // Step 2 — archive. archiveWorkflow's withDirectoryLock + withFileLock
  // are acquired+released within its own scope; the step-1 file lock
  // above has already been released by the time we reach here. Both
  // engineer-side lock windows are independent, satisfying ADR-0019
  // §6 child-locks-released-before-parent rule for any subsequent
  // orchestrator parent acquire.
  const result = await archiveWorkflow({
    workflowPath,
    host,
    repoRoot,
    now,
    env,
    // Its last write: the entry leaves with the archived bytes.
    ...(operation.id === null ? {} : { closeOperationKind: 'archive', closeOperationId: operation.id }),
  });
  if (!result.archived) {
    return { detached: false, reason: result.reason ?? 'archive-no-op' };
  }
  return { detached: true, to: result.to, host };
}

/**
 * ADR-0017 §sub-decision 5 — move a workflow file out of the live
 * `workflows/` directory into `archive/`. Acquires the directory lock
 * first, then the per-file lock (creation precedent: dir → file).
 *
 * Collision policy: when the canonical destination
 * `<archiveDir>/<basename>` already exists, append a sub-second-precision
 * suffix and probe again until a free name is found:
 * `<basename-without-ext>-<isoCompact>-<6-hex>.md`. The hex randomizer
 * defeats two concurrent archives that land on the same iso-second.
 *
 * Idempotency: if `workflowPath` is already absent at directory-lock
 * acquire (or vanishes before the inner file lock), the helper resolves
 * cleanly with `{archived: false, reason: 'source-missing'|...}`.
 *
 * Durability: the move uses `atomicWrite` to the **destination** path
 * (with a fresh ownership lock on the destination), then `unlink`s the
 * source. This avoids the failure mode where a `rename` after the source
 * was already history-mutated leaves a stale `archived` event in the
 * source (Codex review M3, Concurrency review M3). It also closes the
 * Codex CRITICAL race window where a stalled rename could cross-rename a
 * reclaimed peer's active workflow into archive — the destination write
 * goes through its own lock, and the source is removed only after the
 * destination is durably committed.
 *
 * Gates (PC2b review): a caller that decided to archive from an
 * earlier read passes `recheck`, which is evaluated on the bytes read under
 * the file lock, the ones about to move. It returns the gates that fail; any
 * failure leaves the workflow where it is, unwritten, with `reason:
 * 'gate-not-met-under-lock'`. So a gate written between the caller's read and
 * the lock — an owner gate above all — keeps the workflow live.
 *
 * @param {object}  args
 * @param {string}  args.workflowPath
 * @param {string}  args.host
 * @param {string}  [args.repoRoot] — required if `archiveDirectory` is omitted
 * @param {string}  [args.archiveDirectory]
 * @param {(frontmatter: object) => string[]} [args.recheck]
 * @param {Date}    [args.now]
 * @returns {Promise<{archived: boolean, from?: string, to?: string, host?: string, reason?: string, gateFailures?: string[], workflowPath?: string}>}
 */
export async function archiveWorkflow({
  workflowPath,
  host,
  repoRoot,
  archiveDirectory,
  recheck,
  now = new Date(),
  // As every writer's: the attempt mark (withFileLock, ADR-0068 Decision 5).
  env = process.env,
  // ADR-0068 Decision 2 (N4) — the kind of the child's operation this archive
  // ends, as its last write (Phase 7's close: `commit`): its entry leaves
  // with the archived bytes, and its record goes once the archive's locks are
  // released.
  closeOperationKind,
  // N4 — or the kind of the operation this archive is the one write of
  // (/resume archive: `archive`): admitted as a first write, refused as a last.
  onceOperationKind,
  // That operation's step holding the source's lock (the call above passes it).
  inLock = () => {},
  // The id of the operation `closeOperationKind` ends, when the caller knows it
  // (detachArchive); else the newest of the kind the owner has not cleared.
  closeOperationId = null,
  // ADR-0068 Decision 2, item 7 — the source lock's writer class
  // (LANE_WRITERS): `operation` when the call above steps one, else `plain`,
  // so an archive of a held lane's child outside any operation is refused.
  writer = LANE_WRITERS.plain,
  // ADR-0074 Decision 5, item 2 (C1) — `{ revision, digest }` the check
  // before this first write read (a continued no-change close): compared on
  // the locked source before the gate recheck, the operation's step, the
  // mark-only write or the destination; moved is a refusal (BasisMovedError).
  // A source gone is a refusal too, never a quiet no-op: the step the check
  // chose has nothing left to act on. An empty archive directory made before
  // the lock may remain.
  basis,
}) {
  validateHost(host);
  if (!repoRoot && !archiveDirectory) {
    throw new Error('archiveWorkflow: repoRoot or archiveDirectory is required');
  }
  const expected = basisOf(basis);
  const goneWithBasis = (reason) => new BasisMovedError({ revisionRead: expected.revision, revisionNow: null, digestMoved: true, workflowPath, reason });
  if (closeOperationKind !== undefined && onceOperationKind !== undefined) {
    throw new Error('archiveWorkflow: an archive closes an operation or is one, not both');
  }
  if (closeOperationKind !== undefined || onceOperationKind !== undefined) {
    // A source already gone is no write: no operation is opened for it.
    if (onceOperationKind !== undefined && !(await pathStat(workflowPath))) {
      if (expected !== null) throw goneWithBasis('source-missing');
      return { archived: false, reason: 'source-missing', workflowPath };
    }
    let operation;
    try {
      operation = await prepareChildOperation(closeOperationKind !== undefined
        ? { point: 'close', kind: closeOperationKind, id: closeOperationId, workflowPath, host, env, now }
        : { point: 'once', kind: onceOperationKind, workflowPath, host, env, now });
    } catch (err) {
      // ADR-0074 Decision 5, item 2 (C1) — a source gone before the
      // operation's read is the basis's refusal too, never a bare ENOENT.
      if (expected !== null && err?.code === 'ENOENT') throw goneWithBasis('source-missing');
      throw err;
    }
    // The operation the caller names ends here or the archive does not run:
    // gone (cleared, and a later first write took its entry away), it is no
    // longer the caller's to end, and an archive outside it could ride
    // another operation's entry.
    if (closeOperationId !== null && operation.id === null) {
      throw operationRefusal(
        `operation ${closeOperationId} (${closeOperationKind}) is no longer open on ${workflowPath}: the owner cleared it, or it ended; nothing was archived`,
      );
    }
    let result;
    try {
      result = await archiveWorkflow({
        workflowPath, host, repoRoot, archiveDirectory, recheck, now, env, inLock: operation.inLock, writer: writerOf(operation), basis: expected ?? undefined,
      });
    } catch (err) {
      await operation.after(false);
      throw err;
    }
    await operation.after(result.archived === true);
    return result;
  }
  // ADR-0067 Decision 4, item 2 — the record's own home wins over the
  // caller's checkout: a workflow under the default state root, archived by
  // a Stop in a linked worktree, goes to its own home's archive, not that
  // checkout's. The home is read from the resolved path: a relative path
  // names a file under this process's directory, whatever repoRoot names.
  const inferred = workflowStorage(workflowPath);
  const effectiveRepoRoot = inferred?.stateRoot ?? repoRoot;
  const sourceHome = inferred?.home ?? 'canonical';
  const targetDir = archiveDirectory ?? archiveDir(effectiveRepoRoot, { home: sourceHome });
  const baseName = basename(workflowPath);

  // The directory lock must hash to the same `.creation-lock` path
  // `withDirectoryLock`/`createWorkflow` use for the source state home.
  // When the caller provided only `archiveDirectory`, derive the root
  // from the four-deep workflow layout
  // (`<root>/<state-home>/workflows/<id>.md`). Codex re-review M-1
  // caught the previous two-deep derivation that double-appended the
  // state home, producing a different lock path and breaking
  // serialization with createWorkflow / archive.
  const dirLockRoot =
    effectiveRepoRoot ??
    dirname(dirname(dirname(dirname(workflowPath))));
  const sourceStorage = effectiveRepoRoot
    ? statePaths(dirLockRoot, sourceHome)
    : await resolveWorkflowStorage(dirLockRoot, { mode: 'write' });

  return withCreationLocks(sourceStorage, async () => {
    const sourceStat = await pathStat(workflowPath);
    if (!sourceStat) {
      if (expected !== null) throw goneWithBasis('source-missing');
      return { archived: false, reason: 'source-missing', workflowPath };
    }
    if (!sourceStat.isFile()) {
      throw new Error(`archiveWorkflow: source is not a regular file: ${workflowPath}`);
    }

    await ensureDir(targetDir, 0o700);

    return withFileLock(workflowPath, async (ownership) => {
      // Re-stat under the inner lock — defends against the source being
      // unlinked between the directory-lock pathStat and the file-lock
      // acquire (e.g., a non-cooperating actor or a parallel resume
      // archive).
      const sourceStatLocked = await pathStat(workflowPath);
      if (!sourceStatLocked) {
        if (expected !== null) throw goneWithBasis('source-missing-after-lock');
        return { archived: false, reason: 'source-missing-after-lock', workflowPath };
      }

      // Read under the file lock so the parsed frontmatter matches the
      // exact bytes we are about to relocate.
      const text = await readFile(workflowPath, 'utf8');
      const { frontmatter, body } = parseWorkflowFile(text);
      assertFirstWriteBasis(frontmatter, body, expected, workflowPath);
      if (recheck) {
        const gateFailures = recheck(frontmatter);
        if (gateFailures.length > 0) {
          return { archived: false, reason: 'gate-not-met-under-lock', gateFailures, workflowPath };
        }
      }
      inLock(frontmatter);
      const nowIso = isoUtc(now);
      frontmatter.updated_at = nowIso;
      frontmatter.host_history = [
        ...(frontmatter.host_history ?? []),
        { host, at: nowIso, event: 'archived' },
      ];
      // ADR-0074 B2 — an archived workflow takes no continued step, and no
      // release reaches it there: a claim still held ends abandoned in the
      // copy (an unreadable record is kept as it is).
      const heldClaim = claimState(frontmatter[CONTINUE_CLAIM_KEY]).claim;
      if (heldClaim) frontmatter[CONTINUE_CLAIM_KEY] = abandonClaim(frontmatter[CONTINUE_CLAIM_KEY], { claimId: heldClaim.id, now: new Date(nowIso) }).raw;
      const archivedBytes = workflowText(frontmatter, body, ownership);
      let current = text;
      // The source lock is still this archive's and the active file still
      // holds the bytes it read: checked first, at the commit of each write
      // the archive makes (the mark below and the destination, as their
      // `precommit`), and again before the source is removed. A writer that
      // reclaimed the aged lock, or changed the file under the same token,
      // may have written newer state, so a stale archive refuses and leaves
      // the active file as it is, never overwriting or archiving away the
      // newer bytes. A reclaim between that check and the rename is the
      // window atomicWrite's own token check has at every write.
      const stillHeld = async () =>
        (await holdsLock(ownership)) && (await readFile(workflowPath, 'utf8').catch(() => null)) === current;
      const reclaimed = () =>
        new Error(
          `archiveWorkflow: the lock on ${workflowPath} was reclaimed as stale by another writer, or the file changed ` +
            'since this archive read it: nothing is archived, and the active workflow is left as it is',
        );
      // A write whose `precommit` no longer held is this archive's refusal,
      // reported as the reclaim it is.
      const precommitted = async (write) => {
        try {
          return await write();
        } catch (err) {
          if (err?.code === 'EPRECOMMIT') throw reclaimed();
          throw err;
        }
      };
      if (!(await stillHeld())) throw reclaimed();
      // Under an autopilot run the archive moves the mark on in the active
      // file before the destination is published, as markBeside does for a
      // write beside the workflow: a failure or a kill before the source is
      // removed leaves this step's mark there, and the step before it
      // refused. Only the mark moves, so an archive that fails leaves no
      // `archived` event in a workflow still active.
      if (ownership?.held && !ownership.held.bound) {
        const marked = parseWorkflowFile(text);
        // The mark-only write keeps the revision (bumpRevision); the
        // destination, assembled above, moves it on.
        const marking = workflowText(marked.frontmatter, marked.body, ownership, { keepRevision: true });
        // The mark commits only over the bytes this archive read.
        await precommitted(() => atomicWrite(workflowPath, marking, ownership, { precommit: stillHeld }));
        current = marking;
      }

      // Resolve + write the destination under a retry loop. Codex
      // re-review M-2 flagged that pre-lock pathStat + post-lock
      // atomicWrite leaves a lost-candidate race: two archive runs from
      // different repoRoots writing to the same custom archive dir can
      // both choose the same absent candidate before either takes its
      // destination lock. The retry loop closes that window: under the
      // destination lock we re-stat the path and bail to a fresh
      // candidate if someone won the race.
      // The destination is published only while the source's lock and bytes
      // are still this archive's, at the commit itself.
      const destination = await precommitted(() => archiveCandidateWithRaceRetry({
        targetDir,
        baseName,
        now,
        archivedBytes,
        precommit: stillHeld,
      }));
      // Source-remove is best-effort durable: if it fails after a
      // successful destination write, the workflow is duplicated rather
      // than lost. Caller can re-archive (idempotent — second run sees
      // source-missing-after-lock). A lock lost while the destination was
      // written takes the destination back.
      if (!(await stillHeld())) {
        await unlink(destination).catch(() => {});
        throw reclaimed();
      }
      try {
        await unlink(workflowPath);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      // Release the original source lock cleanly.
      // (`atomicWrite` with the source lockPath would have rechecked the
      // token — but we deliberately wrote to a different file. The outer
      // `withFileLock` finally-block releases this lock; we just ensure
      // its lockPath/token were never used to commit a stale source
      // write.)
      // Note: we intentionally do NOT atomicWrite the archived bytes to
      // `workflowPath`; the source is being deleted. The ownership this
      // withFileLock callback gets admitted the archive (its attempt mark),
      // and its only write of the source is that mark, before the
      // destination.

      return {
        archived: true,
        from: workflowPath,
        to: destination,
        host,
      };
    }, { env, host, writer });
  });
}

/**
 * Resolve a non-colliding archive destination by probing successive
 * suffixed candidates. The first candidate is the canonical
 * `<targetDir>/<baseName>`; on collision, we append
 * `-<isoCompact>-<6-hex>` and re-check. Sub-second random hex prevents
 * two concurrent archivers from generating the same suffix at the same
 * iso-second.
 *
 * NOTE: The pre-lock check here is best-effort — the call site MUST
 * also re-check under the destination lock and retry on race (see
 * `archiveCandidateWithRaceRetry`).
 */
async function resolveArchiveDestination({ targetDir, baseName, now }) {
  const stem = baseName.endsWith('.md') ? baseName.slice(0, -3) : baseName;
  const canonical = join(targetDir, baseName);
  if (!(await pathStat(canonical))) return canonical;

  const isoCompact = isoUtc(now).replace(/[-:]/g, '').replace(/Z$/, 'Z');
  // Probe up to a few suffixed candidates; collision past 8 attempts is
  // implausible under realistic load.
  for (let attempt = 0; attempt < 8; attempt++) {
    const rand = randomBytes(3).toString('hex');
    const candidate = join(targetDir, `${stem}-${isoCompact}-${rand}.md`);
    if (!(await pathStat(candidate))) return candidate;
  }
  throw new Error(
    `archiveWorkflow: could not resolve a non-colliding destination under ${targetDir}`,
  );
}

/**
 * Pick a non-colliding destination AND commit `archivedBytes` to it
 * under a per-file lock. Codex re-review M-2 surfaced a lost-candidate
 * race: between `resolveArchiveDestination`'s pathStat and
 * `atomicWrite`'s rename, another archiver in a different lock domain
 * (e.g., custom `archiveDirectory` shared across repoRoots) could win
 * the destination first. This wrapper re-checks existence inside the
 * destination lock and retries with a fresh candidate on race; the
 * loop bound is small because each fresh attempt re-randomizes the
 * suffix.
 *
 * Returns the chosen `destination` path on success.
 */
async function archiveCandidateWithRaceRetry({
  targetDir,
  baseName,
  now,
  archivedBytes,
  precommit = null,
}) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = await resolveArchiveDestination({ targetDir, baseName, now });
    let won = false;
    try {
      // The destination holds no workflow of this one: the archive was
      // admitted under the source's lock.
      await withFileLock(candidate, async ({ lockPath, token }) => {
        const existing = await pathStat(candidate);
        if (existing) {
          // Race lost — release the lock and let the outer loop pick a
          // fresh candidate. We do NOT throw here so the lock release
          // path runs cleanly.
          return;
        }
        await atomicWrite(candidate, archivedBytes, { lockPath, token }, { precommit });
        won = true;
      }, { hold: false, writer: LANE_WRITERS.destination });
    } catch (err) {
      throw err;
    }
    if (won) return candidate;
  }
  throw new Error(
    `archiveWorkflow: lost candidate race after 8 retries under ${targetDir}`,
  );
}

export function archiveDir(repoRoot, { home = 'canonical' } = {}) {
  return statePaths(repoRoot, home).archive;
}

/**
 * ADR-0017 §sub-decision 5 false-positive defense — the gate is `true`
 * only if `terminal_marker === true`. Default off; absent → false.
 */
export function terminalMarkerCheck(frontmatter) {
  return frontmatter?.terminal_marker === true;
}

/**
 * ADR-0017 §sub-decision 5 terminal-phase whitelist gate.
 */
export function terminalPhaseCheck(currentPhase) {
  return terminalPhases().has(currentPhase);
}

/**
 * ADR-0017 §sub-decision 5 transitive A4 gate — every entry in
 * `child_completions` must carry both `commit` (non-empty string) and
 * `closed_at` (non-empty string). An empty / absent list is treated as
 * "no children", which passes the gate.
 */
export function noActiveChildrenCheck(frontmatter) {
  const list = frontmatter?.child_completions;
  if (!Array.isArray(list) || list.length === 0) return true;
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') return false;
    if (typeof entry.commit !== 'string' || entry.commit.length === 0) return false;
    if (typeof entry.closed_at !== 'string' || entry.closed_at.length === 0) return false;
  }
  return true;
}

/**
 * ADR-0028 §P11 — pending_ensemble gate (phase7-commit.mjs uses this
 * before set-terminal). A workflow may simultaneously hold
 * `pending_ensemble: [...]` AND `terminal_marker: true` while a peer is
 * still running; the four Stop hook gates do NOT detect that race. This
 * check closes the gap. Returns true when `pending_ensemble` is absent
 * or empty, false otherwise.
 */
export function noPendingEnsembleCheck(frontmatter) {
  const list = frontmatter?.pending_ensemble;
  return !Array.isArray(list) || list.length === 0;
}

// The ADR-0019 §5 detachArchive mid-flight detach (dispatch_target) sits with
// the other capability-only writers before archiveWorkflow.

// -----------------------------------------------------------------------------
// Public API: continueClaim (ADR-0074 Decision 4, item 3; B2)

/** What a runtime entry brief reads of a workflow's frontmatter at most, through its closing delimiter (C2-F6). */
export const FRONTMATTER_READ_MAX_BYTES = 256 * 1024;
export const CONTINUE_CLAIM_OPS = Object.freeze(['take', 'release', 'open', 'abandon', 'status']);
// The answers a continued step goes on from; every other one is a stop.
const CLAIM_GO = new Set(['claimed', 'replay', 'takeover', 'released', 'opened', 'kept', 'abandoned', 'current', 'absent']);
// A release goes on only when its step ended done: a no-progress stop, a step
// released stopped or abandoned, and a replay of one, stop the chain there.
export const continueClaimGoes = (state, outcome = null) => CLAIM_GO.has(state) && (outcome === null || outcome === undefined || outcome === 'done');
/** The CLI's exit for an answer: 0 when the step goes on, 2 at a stop. */
export const continueClaimExit = (answer) => (continueClaimGoes(answer?.state, answer?.outcome) ? 0 : 2);

/**
 * The continued-step budget and its claim, under the workflow's lock
 * (continuation-records.mjs decides; lib/continue-claim.mjs resolves the
 * executor, its liveness and the reconciliation facts):
 * - `take` claims the step `transition` before it edits a file, launches a
 *   peer or writes beside the workflow. `expectRevision` and `expectDigest`
 *   are the revision and publication digest the check before it read; either
 *   moved is a stop. It returns the claim id and the revision the claim's
 *   write gave, which the release and the step's own first write compare.
 * - `release` ends the claim `claimId` for its executor, `outcome` done,
 *   stopped or abandoned; a done with no progress is recorded stopped.
 * - `open` is the owner's typed command after a stop: a new budget of the
 *   runtime's declared default, nothing else touched.
 * - `abandon` is the owner's exit for a claim whose executor cannot be judged.
 * - `status` reads (C2's check): the record, the held executor's liveness and
 *   the reconciliation facts; it writes nothing.
 * `repoRoot` must be a checkout whose workflow homes hold the workflow, on
 * its branch. `take` and `open` need the level on (`local` or `land`):
 * off, nothing is written (`off`); `release`, `abandon` and `status` read
 * no level, so a step taken before a rollback still ends. Refused under a
 * named autopilot run, where the driver decides every step (Decision 1, item
 * 6). A write changes the claim record and the revision only. Returns
 * `{ op, state, ... }`; continueClaimGoes(state, outcome) tells a stop.
 */
export async function continueClaim({
  op, workflowPath, repoRoot, host = 'claude', transition, claimId, outcome, expectRevision, expectDigest, checkExecutor = false,
  env = process.env, now = new Date(),
  resolveLevel = resolveContinuationLevel, executorOf = resolveExecutor, livenessOf = executorLiveness,
  captureTree = async (cwd) => (await captureWorkingTree({ cwd, env }))?.tree ?? null,
  hex8 = () => randomBytes(4).toString('hex'),
}) {
  validateHost(host);
  const refuse = (why) => new Error(`continue-claim ${op}: ${why} Nothing was written.`);
  if (!CONTINUE_CLAIM_OPS.includes(op)) throw new Error(`continue-claim: the operation is one of ${CONTINUE_CLAIM_OPS.join(', ')} (got ${JSON.stringify(op)}). Nothing was written.`);
  if (typeof env?.AGENTIC_AUTOPILOT === 'string' && env.AGENTIC_AUTOPILOT !== '') throw refuse('refused under an autopilot run, where the driver decides every step (ADR-0074 Decision 1, item 6).');
  if (typeof repoRoot !== 'string' || repoRoot === '') throw refuse('--repo-root, the workflow\'s checkout, is required.');
  const checkout = resolvePath(repoRoot);
  const real = (p) => { try { return realpathSync(p); } catch { return resolvePath(p); } };
  const inPlace = (p) => join(real(dirname(resolvePath(p))), basename(p));
  if (!(await listWorkflowFiles(checkout)).map(inPlace).includes(real(workflowPath))) {
    throw refuse(`${checkout} is not a checkout whose workflow homes hold ${workflowPath}.`);
  }
  workflowPath = real(workflowPath);
  if (op === 'take') {
    if (typeof transition !== 'string' || transition === '') throw refuse('--transition, the step\'s transition token, is required.');
    if (!Number.isSafeInteger(expectRevision) || expectRevision < 0) throw refuse('--expect-revision, the revision the check read, is required.');
    if (typeof expectDigest !== 'string' || !/^[0-9a-f]{64}$/.test(expectDigest)) throw refuse('--expect-digest, the publication digest the check read, is required.');
  }
  if ((op === 'release' || op === 'abandon') && (typeof claimId !== 'string' || claimId === '')) throw refuse('--claim-id is required.');
  if (op === 'release' && typeof outcome !== 'string') throw refuse('--outcome (done, stopped or abandoned) is required.');

  let level = null;
  if (op === 'take' || op === 'open') {
    level = await resolveLevel({ repoRoot: checkout, autopilot: autopilotNamed(env), env });
    if (!continuationOn(level.level)) return { op, state: 'off', level: level.level, reason: level.reason ?? null, workflowPath };
  }
  let executor = null;
  if (op === 'take' || op === 'release' || (op === 'status' && checkExecutor === true)) {
    const resolved = await executorOf({ host, env });
    if (!resolved.ok) return { op, state: resolved.reason, diagnostic: resolved.detail, workflowPath };
    executor = resolved.executor;
  }
  // The tree is read before the lock: a capture is the slow part. A release
  // reads it only for a done, and one it cannot read (an unmerged index)
  // still ends the claim, as progress it cannot rule out.
  let tree = null;
  if (op === 'take') {
    // The tree the step's progress is judged by: a take that cannot read it
    // stops, rather than claim a step whose progress no release could tell.
    tree = await captureTree(checkout).catch(() => null);
    if (tree === null) return { op, state: 'tree-unreadable', diagnostic: 'the working tree cannot be captured (an unmerged index, or git cannot read it)', workflowPath };
  }
  if (op === 'release' && outcome === 'done') tree = await captureTree(checkout).catch(() => null);

  const locked = async (ownership) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    const expected = frontmatter.git_baseline?.branch;
    if (typeof expected === 'string' && expected !== '') {
      const branch = currentGitBranch(checkout);
      if (branch !== expected) throw refuse(`the checkout ${checkout} is on ${branch || 'a detached HEAD or no branch git can tell'}, not the workflow's branch ${expected}.`);
    }
    const raw = frontmatter[CONTINUE_CLAIM_KEY];
    const decoded = claimState(raw);
    const held = decoded.claim;
    const liveness = held ? await livenessOf(held.executor) : null;
    // Read whether or not a claim is held: an abandoned claim, or a step run
    // outside the chain, leaves them on the workflow too.
    // A release or an abandon reads none: it ends a claim whatever was left,
    // and the next take reads them.
    const reconcile = op === 'release' || op === 'abandon' ? null
      : reconcileFacts(frontmatter, { marked: markedCommits({ repoRoot: checkout, baseline: frontmatter.git_baseline?.head, workflowId: frontmatter.workflow_id, env }) });
    const factsOf = { reconcileOpen: reconcile?.blocking ?? false, commitPending: reconcile?.facts.some((x) => x.kind === 'commit') ?? false };
    const revisionNow = projectRevision(frontmatter);
    const base = { op, workflowPath, revision: revisionNow };
    if (op === 'status') {
      const answer = { ...base, ...claimState(raw, { liveness }), reconcile };
      // On request, whether the claim held is this process's executor's.
      if (checkExecutor === true) answer.mine = held !== null && executor !== null && sameExecutor(held.executor, executor);
      return answer;
    }
    const progress = () => ({ next: currentNextStep(frontmatter), tree, evidence_digest: evidenceDigest(frontmatter, { head: headCommit({ repoRoot: checkout, env }) }) });

    let decided;
    if (op === 'take') {
      const digestNow = publicationDigest(frontmatter, body);
      const basisMoved = revisionNow !== expectRevision ? `the revision is ${revisionNow}, not ${expectRevision} as the check read: the workflow changed since`
        : digestNow !== expectDigest ? 'the publication digest is not the one the check read: the workflow changed since' : null;
      const args = {
        basisMoved, revision: revisionNow + 1, transition, next: currentNextStep(frontmatter), executor, before: progress(), now,
        claimId: claimIdFor(now, hex8()), budgetLimit: level.stepBudget ?? null, liveness, ...factsOf,
      };
      try {
        decided = takeClaim(raw, args);
      } catch (err) {
        if (!(err instanceof ContinuationRecordError)) throw err;
        throw refuse(`${err.message}.`);
      }
    } else if (op === 'release') {
      decided = releaseClaim(raw, { claimId, executor, outcome, after: outcome === 'done' ? progress() : null, now });
    } else if (op === 'open') {
      decided = openOwnerBudget(raw, { limit: level.stepBudget ?? null, now, liveness, ...factsOf });
    } else {
      decided = abandonClaim(raw, { claimId, now, liveness });
    }
    const answer = { ...base, ...decided, raw: undefined, reconcile: reconcile?.open ? reconcile : undefined };
    if (decided.raw === null || decided.raw === undefined) return answer;
    frontmatter[CONTINUE_CLAIM_KEY] = decided.raw;
    const text = workflowText(frontmatter, body, ownership);
    const end = text.indexOf('\n---\n', 4);
    // A write that grows the record, or leaves a claim held, is held to the
    // bound, measured on the frontmatter as written: an entry brief that
    // cannot read the file cannot see the claim. A release or an abandon that
    // ends the claim always lands, whatever the rewrite of other fields adds.
    const fmBytes = Buffer.byteLength(text.slice(0, end + 5), 'utf8');
    const grows = Buffer.byteLength(decided.raw, 'utf8') > Buffer.byteLength(typeof raw === 'string' ? raw : '', 'utf8');
    const holds = JSON.parse(decided.raw).claim != null;
    if (end < 0 || ((grows || holds) && fmBytes > FRONTMATTER_READ_MAX_BYTES)) {
      throw refuse(`the claim would carry the frontmatter past the ${FRONTMATTER_READ_MAX_BYTES} bytes an entry brief reads (C2-F6).`);
    }
    await atomicWrite(workflowPath, text, ownership);
    return { ...answer, revision: frontmatter[REVISION_KEY] };
  };
  // A status reads, unlocked, as every reader does.
  const reads = op === 'status';
  if (reads) return locked(null);
  return withFileLock(workflowPath, locked, { env, host, writer: LANE_WRITERS.plain });
}

// -----------------------------------------------------------------------------
// Public API: continueCheck (ADR-0074 Decision 5, items 1 and 2, and Decision
// 2; C2-continue-check)
//
// The gatherer of the check lib/continue-check.mjs decides: it reads the
// workflow once (one parsed snapshot, D-1) and the evidence beside it, the
// level, the claim's dry take, the Phase 7 facts at the commit boundary and,
// on Claude, the session's context reading, and passes them as facts. It
// writes nothing: no lock, no workflow write, no temporary index; its git
// reads run read-only (readOnlyGitEnv: no optional lock, no lazy fetch, no
// filesystem monitor), so no index refresh or object is written either.
// Under an autopilot run it reads nothing at all.

// The parse the check reads with (D-6): strict, as every reader, and where
// that refuses, a parse without the schema's checks that classifies what it
// found: a gate this version does not know, a next step kind it does not
// know; anything else is unreadable.
function classifyingParse(text) {
  try {
    return { ...parseWorkflowFile(text), classified: null };
  } catch (strictErr) {
    let loose;
    try {
      loose = parseWorkflowFile(text, { validate: false });
    } catch {
      return { unreadable: String(strictErr?.message ?? strictErr) };
    }
    const fm = loose.frontmatter;
    if (typeof fm.awaiting_owner_gate === 'string' && fm.awaiting_owner_gate !== '' && !VALID_WORKFLOW_OWNER_GATES.has(fm.awaiting_owner_gate)) {
      return { ...loose, classified: 'owner-gate' };
    }
    if (Object.hasOwn(fm, 'next_step_kind') && !VALID_NEXT_STEP_KINDS.has(fm.next_step_kind)) {
      return { ...loose, classified: 'next-step-unrecognized' };
    }
    return { unreadable: String(strictErr?.message ?? strictErr) };
  }
}

// The owner gate set on a workflow (any value, one this version does not
// know included), or null.
function ownerGateFact(fm) {
  const gate = fm.awaiting_owner_gate;
  if (typeof gate !== 'string' || gate === '') return null;
  return { gate, known: VALID_WORKFLOW_OWNER_GATES.has(gate), run_id: fm.awaiting_owner_run_id ?? null };
}

// ADR-0067 Decision 8 — the bounded consensus proposal a conflict carries, as
// consensusProposal judges it, from the snapshot: current only for a conflict
// gate with its run recorded as a conflict and its task file present.
async function consensusFact(workflowPath, fm, runId, host) {
  if (typeof runId !== 'string' || runId === '') return null;
  const result = (fm.ensemble_results ?? []).find((e) => e?.run_id === runId);
  if (!result || result.verdict !== 'conflict') return null;
  const paths = consensusTaskPaths(workflowPath, fm.workflow_id, runId);
  if (!paths || !(await pathStat(paths.file))) return null;
  return { run_id: runId, task_file: paths.file, command: consensusCommand(paths.file, host) };
}

// The synthesis conflicts of the workflow: every result recorded `conflict`,
// of any phase (a verb interrupted before its gate leaves one behind for the
// next), stands until its run's consensus task is renamed resolved, the rule
// the runbooks' own hold reads (the decide and investigate conflict holds):
// every way a conflict gate leaves retires the task (retireConsensusTask).
// The workflow's prose is never read for it: text an owner or a peer wrote
// can quote any clear. A next step recorded since resolves nothing. Sets
// `facts.conflict` to the first conflict standing. A list at its retention
// cap may have lost a conflict to the prune, which keeps no record of what
// it cut: that history is unreadable.
function conflictFacts(fm, workflowPath, facts) {
  const rows = Array.isArray(fm.ensemble_results) ? fm.ensemble_results : [];
  if (rows.length >= ENSEMBLE_RESULTS_RETENTION_CAP) {
    facts.unreadable ??= { what: ENSEMBLE_RESULTS_CAPPED, why: `the list holds ${rows.length}, its retention cap, so a conflict may have been pruned from it` };
    return;
  }
  facts.conflict = conflictFact(rows, fm.workflow_id, workflowPath);
}
function conflictFact(rows, workflowId, workflowPath) {
  for (const row of rows) {
    if (row?.verdict !== 'conflict') continue;
    const id = typeof row.run_id === 'string' && row.run_id !== '' ? row.run_id : null;
    if (id === null) return { run_id: null };
    const paths = consensusTaskPaths(workflowPath, workflowId, id);
    if (paths !== null && regularFileProblem(paths.resolved) === null) continue;
    return { run_id: id };
  }
  return null;
}

// The next step a verb's last write recorded, as the check reads it.
function nextStepFact(fm, body) {
  if (!Object.hasOwn(fm, 'next_step_kind')) return { state: 'missing', why: 'the verb recorded no next step' };
  const kind = fm.next_step_kind;
  if (kind === 'verify') return { state: 'unrecognized', why: 'a verify next step is the autopilot driver\'s, never an interactive chain\'s' };
  const { detail } = projectNextStep(fm, { digest: publicationDigest(fm, body), verbProfiles: personaVerbProfiles() });
  if (detail.state === 'absent') {
    return kind === 'verb' || kind === 'done'
      ? { state: 'argument-missing', why: `the ${kind} next step records no arguments (next_step_detail): the proposal's invocation cannot be told` }
      : { state: 'stale', why: 'the next step records no detail, so its freshness cannot be shown' };
  }
  if (detail.state === 'unreadable') return { state: 'unrecognized', why: `the next step's detail cannot be read: ${detail.diagnostic}` };
  if (detail.state === 'stale') return { state: 'stale', why: `the next step's detail is stale: ${detail.diagnostic}` };
  return { state: 'fresh', detail };
}

// ADR-0074 Decision 3, item 2 — the engineer plan approval passes on the
// three records, or stops with why: a current direction approval; the latest
// plan-verify attempt in ledger order, closed and reading passed or concerns,
// registered strictly after the approval (a newer attempt of any outcome is
// the one read: an older pass never stands in for it); and a current HIGH
// within-direction mark that names that approval and that attempt.
export function planApprovalStop(fm, body) {
  const stopWith = (why) => ({ reason: 'plan-approval', why: `${why}: the owner approves the plan` });
  const db = directionBinding(fm, body);
  if (db.approval.state !== 'current') return stopWith(`no current direction approval (${db.approval.state}${db.approval.why ? `, ${db.approval.why}` : ''})`);
  const decoded = decodeReviewAttempts(fm[REVIEW_ATTEMPTS_KEY]);
  if (decoded.state !== 'ok' && decoded.state !== 'absent') return stopWith(`the review attempts read ${decoded.state}`);
  const latest = (decoded.state === 'absent' ? [] : decoded.doc.attempts ?? []).filter((a) => a && typeof a === 'object' && a.type === 'plan-verify').at(-1);
  if (!latest) return stopWith('no plan-verify attempt is recorded');
  // A plan-verify result an older writer recorded with no attempt (a legacy
  // row) may be newer than every attempt, and the review reader reads it as
  // unknown: it never lets an older attempt stand.
  const known = new Set((decoded.doc.attempts ?? []).map((a) => a?.run_id ?? a?.id));
  const legacy = (Array.isArray(fm.ensemble_results) ? fm.ensemble_results : []).find((r) => r?.ensemble_type === 'plan-verify' && typeof r.run_id === 'string' && r.run_id !== '' && !known.has(r.run_id));
  if (legacy) return stopWith(`plan-verify run ${legacy.run_id} is recorded with no attempt, so the latest review cannot be told`);
  if (latest.state !== 'closed' || !['passed', 'concerns'].includes(latest.outcome)) {
    return stopWith(`the latest plan-verify attempt ${latest.id} reads ${latest.state === 'closed' ? latest.outcome : latest.state}`);
  }
  const registered = Date.parse(latest.registered_at ?? '');
  const approved = Date.parse(db.approval.doc.approved_at);
  if (!(Number.isFinite(registered) && registered > approved)) {
    return stopWith(`the latest plan-verify attempt ${latest.id} was not made after the direction approval ${db.approval.doc.id} (run plan-verify again)`);
  }
  if (db.mark.state !== 'current') return stopWith(`the within-direction mark is ${db.mark.state}${db.mark.why ? ` (${db.mark.why})` : ''}`);
  if (db.mark.doc.confidence !== 'HIGH') return stopWith(`the within-direction mark is ${db.mark.doc.confidence}`);
  if (db.mark.doc.plan_verify_attempt !== latest.id) return stopWith('the within-direction mark names another plan-verify attempt');
  return null;
}

// What the refine record says of the step proposed (ADR-0073): an open pass
// (interrupted), a run still open where the step leaves refine for good, or
// an incomplete end with no critique since, whatever step is proposed (a
// critique proposed to recover is the owner's to start); null where nothing
// holds. A critique since is the one the refine writer's start takes
// (refineRun's critiqueSince): an attempt of the critique phase, of a
// critique review type, begun after the end, closed with a completed
// synthesis; a failed one, or another review type, brings nothing back.
function refineFact(fm, leaving) {
  const r = projectRefineRuns(fm[REFINE_RUNS_KEY]);
  if (r.state === 'unreadable') return { unreadable: r.diagnostic };
  if (r.state !== 'ok') return null;
  if (r.open_run?.open_pass) return { incomplete: true, why: `refine run ${r.open_run.id} has an open pass (${r.open_run.open_pass.id}): it was interrupted` };
  if (r.open_run && leaving) return { incomplete: true, why: `refine run ${r.open_run.id} is still open` };
  if (r.open_run === null && r.last_ended?.state === 'incomplete') {
    const review = decodeReviewAttempts(fm[REVIEW_ATTEMPTS_KEY]);
    if (review.state === 'later-version' || review.state === 'unreadable') return { unreadable: `the review attempts read ${review.state}, so no critique since refine run ${r.last_ended.id} ended can be told` };
    const endedAt = Date.parse(r.last_ended.ended_at ?? '');
    const since = Number.isFinite(endedAt) && critiqueBegunAfter(review.doc?.attempts ?? [], r.last_ended.ended_at);
    if (!since) return { incomplete: true, why: `refine run ${r.last_ended.id} ended incomplete and no completed critique has run since` };
  }
  return null;
}

// The workflow-wide holds every step and the archive read (ADR-0074
// Decision 2, item 3): the refine record, and the review hold as Phase 7
// reads it (reviewGate: the latest review outcome failed, degraded,
// unavailable, malformed or unknown, a later-version record included, or a
// skip that holds). An owner acceptance of that attempt lifts the hold only
// for the working tree it was given for, which Phase 7 compares by capturing
// the tree, a write; the check writes nothing, so it stops unreadable there.
async function holdFacts({ fm, leaving, facts }) {
  const refine = refineFact(fm, leaving);
  if (refine?.unreadable) facts.unreadable ??= { what: 'the refine runs', why: refine.unreadable };
  else if (refine) facts.refine = refine;
  const gate = reviewGate(fm, { cap: ENSEMBLE_RESULTS_RETENTION_CAP });
  if (!gate.blocking) return;
  if (gate.acceptance?.state === 'matches') {
    facts.unreadable ??= { what: 'the owner\'s review acceptance', why: `it names attempt ${gate.latest?.id ?? 'unknown'} for a working tree the check cannot compare without writing: Phase 7 compares it` };
    return;
  }
  facts.review = { held: true, why: `the latest review outcome holds the step back (${gate.latest?.outcome ?? 'unknown'}${gate.latest?.id ? `, attempt ${gate.latest.id}` : ''}${gate.latest?.reason ? `, ${gate.latest.reason}` : ''})` };
}

// The step proposed past a boundary, read for the rules that govern it: the
// transition, the critique cap (it governs a critique), an open CRITICAL (it
// holds anything but refine leaving a critique), the refine record, and at
// the commit the Phase 7 facts. `completedVerb` is the verb of the step the
// boundary follows; `target` is {kind: verb|phase|commit|close, verb, phase}.
async function targetFacts({ workflowPath, fm, checkout, completedVerb, target, facts, ctx, seams }) {
  const proposedVerb = target.kind === 'verb' ? target.verb : target.kind === 'phase' ? target.phase.verb : null;
  ctx.transition = target.kind === 'verb' ? `verb:${target.verb}` : target.kind === 'phase' ? `phase:${target.phase.id}` : target.kind;
  if (proposedVerb === 'critique') {
    const cap = interactiveCapState(fm);
    facts.cap = { governs: true, atCap: cap.at_cap, why: cap.state === 'unreadable' ? `the interactive critique count cannot be read (${cap.diagnostic})` : `the interactive critique cap is reached (${cap.rounds} of ${cap.limit} rounds)` };
  }
  await holdFacts({ fm, leaving: target.kind === 'commit' || target.kind === 'close', facts });
  if (completedVerb === 'critique' && proposedVerb !== 'refine' && !capabilityOn('dispatch_target')) {
    facts.unreadable ??= { what: 'the critique outcome', why: `${personaName()} records no critique outcome, so whether a CRITICAL is open cannot be told` };
  } else if (completedVerb === 'critique' && proposedVerb !== 'refine') {
    const identity = critiqueRunIdentity(fm, ctx.body);
    const ledger = await critiqueOutcomeLedger(workflowPath, fm);
    const read = currentCritiqueOutcome(fm, identity, { ledger });
    if (!read.current) facts.unreadable ??= { what: 'the critique outcome', why: `it is not the current critique's (${read.reason}), so whether a CRITICAL is open cannot be told` };
    else facts.critique = { criticalOpen: (read.doc.open_critical ?? 0) > 0, why: `${read.doc.open_critical} CRITICAL finding(s) are open in the current critique outcome` };
  }
  if (target.kind === 'commit') {
    if (!capabilityOn('commit_surface')) {
      facts.edge = { kind: 'owner-publish', why: `${personaName()} runs no commit: the owner saves and publishes the deliverable` };
      return;
    }
    try {
      facts.commit = await seams.commitFacts({ fm, checkout });
    } catch (err) {
      facts.unreadable ??= { what: 'the Phase 7 staging facts', why: String(err?.message ?? err) };
    }
    facts.edge = { kind: 'review-binding-inactive', why: 'the commit reads the review binding, which takes effect only once ADR-0069 Decision 3 is accepted (V1); until then Phase 7 keeps the owner\'s confirmation (ADR-0074 Decision 7, item 3)' };
  } else if (target.kind === 'close') {
    if (!capabilityOn('commit_surface')) {
      facts.edge = { kind: 'end-of-deliverable', why: 'the verb recorded done: the deliverable is complete' };
      return;
    }
    try {
      if (!noActiveChildrenCheck(fm)) {
        facts.edge = { kind: 'close-refused', why: 'the workflow has active children: Phase 7 refuses its close' };
        return;
      }
      const cls = await seams.closeClass({ fm, checkout });
      if (cls !== 'close') facts.edge = { kind: 'close-refused', why: `Phase 7's classifier reads ${cls}, not close: /engineer:commit is the owner's` };
    } catch (err) {
      facts.unreadable ??= { what: 'the no-change classifier', why: String(err?.message ?? err) };
    }
  }
}

// The profile the workflow's verb runs: the one recorded when the verb
// declares it, and otherwise (an empty, absent or unknown profile) the verb's
// declared default, as its command resolves it (a compose given no profile,
// or one it does not know, is a plan compose).
function effectiveProfile(fm) {
  const declared = loadPersona().verbs?.[fm.verb];
  const p = fm.profile;
  if (typeof p === 'string' && p !== '' && (declared?.profiles ?? []).includes(p)) return p;
  return declared?.default_profile ?? null;
}

// The approvals that stand on leaving the step a boundary follows. `gate` is
// a lifecycle phase's declared gate (`none` included); null for a verb
// chain, whose approvals follow from the verb and its profile.
export function approvalFact(fm, body, { completedVerb, profile = null, gate = null, proposedVerb = null }) {
  const engineer = capabilityOn('commit_surface');
  if (gate === 'owner-approval') return { reason: 'owner-approval', why: 'the lifecycle\'s approval here is the owner\'s' };
  // A refine's confirmations are the owner's whatever came before it: read
  // ahead of the direction and plan approvals, whose current approval says
  // nothing about the refine that follows.
  if (!engineer && proposedVerb === 'refine') return { reason: 'owner-approval', why: `${personaName()}'s refine changes claims the owner owns: its choice of findings stays the owner's (ADR-0074 Decision 3)` };
  if (gate === null && proposedVerb === 'refine') return { reason: 'owner-approval', why: 'a standalone refine is asked for by hand: its confirmation of each change stays the owner\'s (ADR-0074 Decision 3)' };
  const direction = gate === 'direction-approval' || (gate === null && completedVerb === 'decide');
  if (direction) {
    if (engineer && directionBinding(fm, body).approval.state === 'current') return null;
    return { reason: 'direction-approval', why: 'the direction approval stays the owner\'s (ADR-0074 Decision 3, item 2)' };
  }
  if (engineer && (gate === 'plan-approval' || (gate === null && completedVerb === 'compose' && profile === 'plan'))) return planApprovalStop(fm, body);
  if (!engineer && gate === null && completedVerb === 'compose') return { reason: 'owner-approval', why: `${personaName()}'s plan or spec is the deliverable: its approval stays the owner's (ADR-0074 Decision 3)` };
  return null;
}

// The claim's dry take on the snapshot (continuation-records takeClaim, which
// writes nothing): what the step's locked take would answer now.
async function claimFact({ fm, checkout, host, env, transition, level, now, seams }) {
  if (host !== 'claude') return null;
  // On Claude every continued step takes a claim: a boundary that named no
  // transition has none to take, and admits nothing.
  if (transition === 'none') return { state: 'unreadable', why: 'the check named no transition for the step\'s claim' };
  // The locked take refuses a checkout on another branch than the workflow's.
  const expected = fm.git_baseline?.branch;
  if (typeof expected === 'string' && expected !== '') {
    const branch = currentGitBranch(checkout);
    if (branch !== expected) return { state: 'unreadable', why: `the checkout is on ${branch || 'no branch'}, not the workflow's branch ${expected}` };
  }
  const resolved = await seams.executorOf({ host, env });
  if (!resolved.ok) return { state: 'executor-unknown', why: resolved.detail };
  const raw = fm[CONTINUE_CLAIM_KEY];
  const held = claimState(raw).claim;
  const liveness = held ? await seams.livenessOf(held.executor) : null;
  // The locked take refuses an unmerged index (its working-tree capture).
  // The repository's own index, as the take's capture reads it, never one
  // another selected (GIT_INDEX_FILE).
  const { GIT_INDEX_FILE: _otherIndex, ...indexEnv } = env;
  const unmerged = spawnSync('git', ['-C', checkout, 'ls-files', '-u', '-z'], { encoding: 'utf8', env: indexEnv });
  if (unmerged.status !== 0) return { state: 'unreadable', why: 'the index cannot be read for unmerged paths' };
  if (unmerged.stdout !== '') return { state: 'unreadable', why: 'the index holds unmerged paths: the step\'s take would refuse it' };
  const reconcile = reconcileFacts(fm, { marked: markedCommits({ repoRoot: checkout, baseline: fm.git_baseline?.head, workflowId: fm.workflow_id, env }) });
  const next = currentNextStep(fm);
  try {
    const decided = takeClaim(raw, {
      basisMoved: null, revision: projectRevision(fm) + 1, transition, next, executor: resolved.executor,
      // The tree and evidence digest the take captures, at their longest
      // (sha256), so the bound below is measured on as many bytes.
      before: { next, tree: '0'.repeat(64), evidence_digest: '0'.repeat(64) }, now, claimId: claimIdFor(now, '00000000'),
      budgetLimit: level?.stepBudget ?? null, liveness,
      reconcileOpen: reconcile.blocking, commitPending: reconcile.facts.some((x) => x.kind === 'commit'),
    });
    // The locked take refuses a claim that would carry the frontmatter past
    // what an entry brief reads; measured here on the frontmatter as the take
    // would write it (the attempt mark the lock adds aside).
    if (typeof decided.raw === 'string') {
      const text = assembleWorkflowFile({ ...fm, [CONTINUE_CLAIM_KEY]: decided.raw, [REVISION_KEY]: projectRevision(fm) + 1 }, '');
      const end = text.indexOf('\n---\n', 4);
      if (end < 0 || Buffer.byteLength(text.slice(0, end + 5), 'utf8') > FRONTMATTER_READ_MAX_BYTES) {
        return { state: 'unreadable', why: `the claim would carry the frontmatter past the ${FRONTMATTER_READ_MAX_BYTES} bytes an entry brief reads: the step's take would refuse it` };
      }
    }
    return { state: decided.state, why: decided.diagnostic };
  } catch (err) {
    return { state: 'unreadable', why: String(err?.message ?? err) };
  }
}

// A close result as the close printed it (`archived_to`, `close_reason`),
// from a file the caller kept; `{ ok: false, why }` when it cannot be read.
function readCloseResult(inputFile) {
  if (typeof inputFile !== 'string' || inputFile === '') return { ok: false, why: 'no close result was given (--input-file): the close result is lost' };
  const notFile = regularFileProblem(inputFile);
  if (notFile !== null) return { ok: false, why: `the close result cannot be read (${notFile})` };
  let doc;
  try {
    doc = JSON.parse(readFileSync(inputFile, 'utf8'));
  } catch (err) {
    return { ok: false, why: `the close result ${inputFile} cannot be read (${err?.code ?? err?.message ?? err})` };
  }
  if (doc === null || typeof doc !== 'object' || typeof doc.archived_to !== 'string' || !isAbsolute(doc.archived_to)) {
    return { ok: false, why: 'the close result names no archived workflow (archived_to)' };
  }
  const reason = typeof doc.close_reason === 'string' && doc.close_reason.trim() !== '' ? doc.close_reason : null;
  return { ok: true, archived_to: doc.archived_to, close_reason: reason };
}

const defaultContinueSeams = {
  commitFacts: async ({ fm, checkout }) => {
    const gate = reviewGate(fm);
    const { commitAdmissionFacts } = await import('./phase7-commit.mjs');
    const a = await commitAdmissionFacts({ repoRoot: checkout, frontmatter: fm });
    const absent = a.rules.filter((r) => r.rule === null);
    return {
      reviewHold: gate.held ? `the latest review outcome holds the commit back (${gate.latest?.outcome ?? 'unknown'}${gate.latest?.id ? `, attempt ${gate.latest.id}` : ''})` : null,
      subjectRuleAbsent: absent.length > 0 ? `${absent.length} commit(s) have no subject_rule (no package map): the subject is the owner's` : null,
      askUser: a.askUser ? `the staging set asks the owner (${a.branch})` : null,
    };
  },
  closeClass: async ({ fm, checkout }) => {
    const { classifyNoChanges } = await import('./phase7-commit.mjs');
    const manifest = Array.isArray(fm.commit_manifest) ? fm.commit_manifest : [];
    return classifyNoChanges({ repoRoot: checkout, frontmatter: fm, manifestPaths: manifest.map((e) => e.path) }).path;
  },
  archiveGate: async ({ fm, checkout }) => {
    const { workflowArchiveGate } = await import('./session-handoff.mjs');
    return workflowArchiveGate(checkout, fm, { timeoutMs: 5000 });
  },
  // A Phase 7 result the archive follows: Phase 7's own terminal write
  // (commit-complete, marker set) and a commit marked with the workflow since
  // its baseline. A close archives the workflow itself, and a done proposal's
  // rationale is a proposal, never a result.
  phase7Result: async ({ fm, checkout, env }) => {
    if (fm.current_phase !== 'commit-complete' || fm.terminal_marker !== true) return false;
    const marked = markedCommits({ repoRoot: checkout, baseline: fm.git_baseline?.head, workflowId: fm.workflow_id, env });
    return Array.isArray(marked) && marked.length > 0;
  },
  executorOf: resolveExecutor,
  livenessOf: executorLiveness,
  // W1a — the macro an archived child belongs to: resolved as the writeback
  // resolves it, then read by the installed orchestrator's own subtask-basis
  // (its revision, its publication digest, its gate and the subtask), never
  // by a pattern over its text. `{ ok: true, ...basis }` or `{ ok: false, why }`.
  parentBasis: async ({ checkout, fm, subtask, env = process.env }) => {
    const { resolveParentMacro, resolveOrchestratorCli } = await import('./parent-writeback.mjs');
    let said = '';
    const sink = { write: (t) => { said += String(t); } };
    const parent = await resolveParentMacro({ repoRoot: checkout, parentWorkflowId: fm.parent_workflow, parentWorkflowPath: fm.parent_workflow_path ?? null, stderr: sink });
    if (!parent.ok) return { ok: false, why: `${parent.reason}${said.trim() ? `: ${said.trim()}` : ''}` };
    const cli = await resolveOrchestratorCli({ discoverOpts: { env }, stderr: sink });
    if (!cli.ok) return { ok: false, why: `${cli.reason}${said.trim() ? `: ${said.trim()}` : ''}` };
    let source;
    try {
      source = readFileSync(cli.cliPath, 'utf8');
    } catch (err) {
      return { ok: false, why: `the orchestrator's ${cli.cliPath} cannot be read (${err?.code ?? err?.message ?? err})` };
    }
    if (!source.includes("'subtask-basis'")) return { ok: false, why: 'the installed orchestrator has no subtask-basis (a release before W1a)' };
    const r = spawnSync(process.execPath, [cli.cliPath, 'subtask-basis', `--workflow-path=${parent.path}`, `--subtask-id=${subtask}`], { encoding: 'utf8', env, timeout: 30000 });
    if (r.status !== 0) return { ok: false, why: `the orchestrator's subtask-basis refused (${(r.stderr || '').trim() || `exit ${r.status}`})` };
    let doc;
    try {
      doc = JSON.parse(r.stdout);
    } catch {
      return { ok: false, why: 'the orchestrator\'s subtask-basis printed no JSON' };
    }
    if (!Number.isSafeInteger(doc?.revision) || typeof doc.digest !== 'string' || !/^[0-9a-f]{64}$/.test(doc.digest) || typeof doc.subtask !== 'object' || doc.subtask === null) {
      return { ok: false, why: 'the orchestrator\'s subtask-basis printed no basis this version reads' };
    }
    return { ok: true, ...doc };
  },
};

/**
 * The continue check at `boundary` (lib/continue-check.mjs PERSONA_BOUNDARIES)
 * for the workflow `workflowPath` of the checkout `repoRoot`. `to` names the
 * next phase where a lifecycle phase leads to more than one (or `end`);
 * `inputFile` is the close result a close-done boundary reads. Returns the
 * answer (continueCheckAnswer); throws only on a usage error.
 */
export async function continueCheck(args) {
  // Every git read of the check, the ones Phase 7's helpers run with the
  // process environment included, runs read-only (readOnlyGitEnv). Checks
  // that overlap in one process share the setting: the first sets it, the
  // last restores the values the first found, so no check's restore lands
  // while another still reads. The count lives on the process, not the
  // module: every persona's copy of this function shares one environment.
  const holds = (globalThis[OPTIONAL_LOCKS_HOLDS] ??= { count: 0, prior: undefined });
  // The caller's environment, as it was before any check set the read-only
  // variables: the level reads it (gatherContinueCheck), since the runtime
  // reads an injected GIT_CONFIG_PARAMETERS as a checkout override.
  const given = callerEnvironment(args?.env);
  const callerEnv = given === process.env ? { ...process.env } : given;
  if (holds.count++ === 0) {
    const set = readOnlyGitEnv(process.env);
    holds.prior = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
    Object.assign(process.env, set);
  }
  try {
    return await gatherContinueCheck({ ...args, env: callerEnv });
  } finally {
    if (--holds.count === 0) {
      for (const [k, v] of Object.entries(holds.prior)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }
}
const OPTIONAL_LOCKS_HOLDS = READ_ONLY_HOLDS;

// W1a (ADR-0074 Decision 5, items 2 and 3) — the step an answer leads to.
// The continuation directory is a private one the runbook made: it holds the
// answer the check printed (answer.json) and, at a stop, the proposal's
// session input as § Session advice writes it (advice.json). The plan is the
// shared reducer's (lib/continue-check.mjs continueStepPlan): a step that
// goes on runs from the answer's typed invocation, never from its text, and
// a stop prints the very lines `session-advice` prints for that input, so a
// proposal reads the same with the continuation off. It writes step.json,
// and args.json for a verb's dispatch, there; it reads no workflow.
const CONTINUE_FILE_MAX_BYTES = 256 * 1024;
export async function continueStep({ continueDir, host, readContext = readContextReading, defaultCheckout = cliCommandToplevel }) {
  validateHost(host);
  if (typeof continueDir !== 'string' || continueDir === '') throw new Error('continue-step: --continue-dir is required');
  let st;
  try {
    st = lstatSync(continueDir);
  } catch (err) {
    throw new Error(`continue-step: ${continueDir}: ${err?.code ?? err?.message ?? err}`);
  }
  if (!st.isDirectory()) throw new Error(`continue-step: ${continueDir} is not a directory (a link is not followed)`);
  const readJsonFile = (name) => {
    const p = join(continueDir, name);
    const problem = regularFileProblem(p);
    if (problem !== null) return { absent: true, problem };
    if (lstatSync(p).size > CONTINUE_FILE_MAX_BYTES) throw new Error(`continue-step: ${p} is over ${CONTINUE_FILE_MAX_BYTES} bytes`);
    return { text: readFileSync(p, 'utf8') };
  };
  const a = readJsonFile('answer.json');
  if (a.absent) throw new Error(`continue-step: no answer to plan from (${a.problem})`);
  let answer;
  try {
    answer = JSON.parse(a.text);
  } catch {
    throw new Error('continue-step: answer.json is not JSON');
  }
  const plan = continueStepPlan(answer, { persona: personaName() });
  // An answer the check printed for the other host names that host's
  // commands: it is never planned here.
  const prefix = host === 'codex' ? '$' : '/';
  if (typeof answer.resume_command !== 'string' || !answer.resume_command.startsWith(prefix)) {
    throw new Error(`continue-step: the answer was printed for another host than ${host} (its resume command is ${JSON.stringify(answer.resume_command)})`);
  }
  let adviceLines = null;
  if (plan.kind === 'stop') {
    const adv = readJsonFile('advice.json');
    if (!adv.absent) {
      // As `state.mjs session-advice` renders it: the input checked first,
      // then, on Claude, the reading measured in this session.
      const args = { host, inputText: adv.text, defaultCheckout, format: 'text' };
      let out = sessionAdviceFromInput({ ...args, measuredContext: null });
      if (host === 'claude') {
        const reading = await readContext({ host, checkout: (typeof defaultCheckout === 'function' ? defaultCheckout() : defaultCheckout) ?? process.cwd() });
        if (reading.measured !== null) out = sessionAdviceFromInput({ ...args, measuredContext: reading.measured });
      }
      adviceLines = out.split('\n');
    }
  }
  const write = async (name, doc) => {
    const p = join(continueDir, name);
    await atomicWrite(p, `${JSON.stringify(doc)}\n`);
  };
  await write('step.json', plan);
  if (plan.kind === 'dispatch') await write('args.json', plan.args);
  return { plan, lines: continueStepLines(plan, { answer, adviceLines }) };
}

// W1a — what the owner types after a claim's stop, by its state: the step
// itself once the chain is reopened (a spent budget or a stopped chain take
// `continue-claim --op open` first), or what keeps it out resolved first.
const CLAIM_STOP_ACTIONS = Object.freeze({
  'budget-reached': 'the continued-step budget is used up: type the step yourself, and run continue-claim --op open to open a new budget',
  'chain-stopped': 'the chain stopped: type the step yourself, and run continue-claim --op open to open a new budget',
  'budget-undeclared': 'the runtime declares no continued-step budget: type the step yourself',
  held: 'another executor holds the claim: type the step yourself once it ends, or abandon its claim (continue-claim --op abandon) when its session is gone',
  'release-first': 'this session still holds an earlier step\'s claim: release it (continue-claim --op release), then type the step yourself',
  'reconcile-first': 'work an earlier step left is not reconciled: settle its peer run, or rerun its commit step, then type the step yourself',
  'basis-moved': 'the workflow changed since the check read it: run the step again from its own command',
});

/** The continuation basis file of a directory: `{ doc }`, or `{ problem }`. */
function readBasisFile(continueDir) {
  const p = join(continueDir, 'basis.json');
  const problem = regularFileProblem(p);
  if (problem !== null) return { problem: `no basis file (${problem})` };
  if (lstatSync(p).size > CONTINUE_FILE_MAX_BYTES) return { problem: `${p} is over ${CONTINUE_FILE_MAX_BYTES} bytes` };
  let doc;
  try {
    doc = JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return { problem: `${p} is not JSON` };
  }
  const ok = doc !== null && typeof doc === 'object' && doc.v === 1
    && typeof doc.workflow_path === 'string' && typeof doc.transition === 'string' && doc.transition !== ''
    && typeof doc.host === 'string' && typeof doc.checkout === 'string'
    && (doc.claim_id === null || (typeof doc.claim_id === 'string' && doc.claim_id !== ''))
    && Number.isSafeInteger(doc.revision) && doc.revision >= 0
    && typeof doc.digest === 'string' && /^[0-9a-f]{64}$/.test(doc.digest)
    && typeof doc.invocation_digest === 'string' && /^[0-9a-f]{64}$/.test(doc.invocation_digest);
  return ok ? { doc } : { problem: `${p} is malformed` };
}

function continueDirOf(continueDir, what) {
  if (typeof continueDir !== 'string' || continueDir === '' || !isAbsolute(continueDir)) throw new Error(`${what}: --continue-dir is an absolute path`);
  let st;
  try {
    st = lstatSync(continueDir);
  } catch (err) {
    throw new Error(`${what}: ${continueDir}: ${err?.code ?? err?.message ?? err}`);
  }
  if (!st.isDirectory()) throw new Error(`${what}: ${continueDir} is not a directory (a link is not followed)`);
  return continueDir;
}

/**
 * W1a (ADR-0074 Decisions 4 and 5) — a verb's continuation boundary, after its
 * last write, in one call: the check (`continueCheck`, with the hint keys of
 * the proposal's `advice.json` in `continueDir`), saved as `answer.json`; the
 * plan of the step it leads to (`continueStep`: step.json, args.json, and at a
 * stop the proposal's session lines, as `session-advice` prints them); and,
 * when the step goes on, the claim of that step taken with the revision and
 * digest the check read, and the basis its first write compares written as
 * `basis.json`: the workflow as the claim's write left it. A step that
 * continues into the macro's done (`done-parent`) takes no persona claim: the
 * archived child holds none, and the macro's basis rides in the invocation.
 * A claim refused is a stop, with what the owner types. Returns `{ go, plan,
 * lines }`. Codex never continues: its check stops (host-no-claim).
 */
export async function continueBegin({
  continueDir, workflowPath, repoRoot, boundary, to = null, inputFile = null, host, env = process.env,
  check = continueCheck, plan: planStep = continueStep, claim = continueClaim,
}) {
  validateHost(host);
  continueDirOf(continueDir, 'continue-step begin');
  // A close-done boundary reads the archived workflow its close result names.
  if (boundary !== 'close-done' && (typeof workflowPath !== 'string' || workflowPath === '')) throw new Error('continue-step begin: --workflow-path is required');
  if (boundary === 'close-done' && (typeof inputFile !== 'string' || inputFile === '')) throw new Error('continue-step begin: a close-done boundary takes the close result (--input-file)');
  if (typeof repoRoot !== 'string' || repoRoot === '') throw new Error('continue-step begin: --repo-root is required');
  // The proposal's session input, the agent's (ADR-0059): its hint keys are
  // the check's; a bad file is an error, never a hint silently dropped.
  let adviceHints = null;
  let adviceText = null;
  const adviceProblem = regularFileProblem(join(continueDir, 'advice.json'));
  if (adviceProblem === null) {
    let advice;
    try {
      adviceText = readTextArgumentFile(join(continueDir, 'advice.json'), 'advice.json');
      advice = JSON.parse(adviceText);
    } catch (err) {
      throw new Error(`continue-step begin: advice.json is not JSON (${err?.message ?? err})`);
    }
    if (advice === null || typeof advice !== 'object' || Array.isArray(advice)) throw new Error('continue-step begin: advice.json holds a JSON object');
    // The whole file is held to session-advice's own rules before the check
    // (a context reading and chainContinues refused): a step that goes on
    // never prints it, so a stop is not the only place it is read.
    try {
      sessionAdviceFromInput({ host, inputText: JSON.stringify(advice), defaultCheckout: resolvePath(repoRoot), format: 'text', measuredContext: null });
    } catch (err) {
      throw new Error(`continue-step begin: advice.json: ${err?.message ?? err}`);
    }
    adviceHints = Object.fromEntries(ADVICE_HINT_KEYS.filter((k) => Object.hasOwn(advice, k)).map((k) => [k, advice[k]]));
    checkAdviceHints(adviceHints);
  }
  const answer = await check({ workflowPath, repoRoot, host, boundary, to, inputFile, adviceHints, env });
  await atomicWrite(join(continueDir, 'answer.json'), `${JSON.stringify(answer)}\n`);
  const out = await planStep({ continueDir, host });
  if (out.plan.kind === 'stop') return { go: false, plan: out.plan, lines: out.lines };
  const stepBytes = readFileSync(join(continueDir, 'step.json'));
  const base = {
    v: 1, transition: out.plan.claim.transition, host, checkout: resolvePath(repoRoot),
    invocation_digest: createHash('sha256').update(stepBytes).digest('hex'),
  };
  // A claim refused is a stop the check did not see: its line, then the
  // proposal's session lines, as session-advice prints them (no context
  // reading: the stop is the claim's, not the window's).
  const stopWith = (reason, message) => {
    const stop = { kind: 'stop', reason, message, gate: null };
    const lines = [`stop: ${reason} — ${message}`];
    if (adviceText !== null) lines.push(...sessionAdviceFromInput({ host, inputText: adviceText, defaultCheckout: resolvePath(repoRoot), format: 'text', measuredContext: null }).split('\n'));
    return { go: false, plan: stop, lines };
  };
  if (out.plan.kind === 'done-parent') {
    // The macro's basis rides in the command (--expect-revision,
    // --expect-digest); no file of this directory is read by the step.
    return { go: true, claimed: false, plan: out.plan, lines: out.lines };
  }
  const taken = await claim({
    op: 'take', workflowPath, repoRoot, host, transition: out.plan.claim.transition,
    expectRevision: out.plan.claim.expect_revision, expectDigest: out.plan.claim.expect_digest, env,
  });
  if (!continueClaimGoes(taken.state, taken.outcome)) {
    const action = CLAIM_STOP_ACTIONS[taken.state] ?? 'type the step yourself';
    return stopWith(`claim-${taken.state}`, `${taken.diagnostic ? `${taken.diagnostic}; ` : ''}${action} (${out.plan.command})`);
  }
  // The basis the step's first write compares: the workflow as the claim's
  // write left it. A write in between (another writer, after the claim) is
  // no basis: the claim ends stopped, and the step is the owner's.
  // The digest too: the claim's write leaves the publication digest as the
  // check read it (the claim is no part of it), so an edit that moved no
  // revision (a body written by hand) is caught here.
  const real = taken.workflowPath ?? workflowPath;
  const claimId = taken.claim?.id ?? null;
  // The release after a failure: a release that threw or did not end the
  // claim is never silent, since the claim stays held with no basis naming
  // it. Returns '' when it ended, else the line the owner acts on.
  const endStopped = async () => {
    if (claimId === null) return '';
    let r;
    try {
      r = await claim({ op: 'release', workflowPath: real, repoRoot, host, claimId, outcome: 'stopped', env });
    } catch (err) {
      r = { state: 'error', diagnostic: err?.message ?? String(err) };
    }
    if (CONTINUE_RELEASE_ENDED.has(r?.state)) return '';
    return `; the claim ${claimId} was NOT released (${r?.state ?? 'no answer'}${r?.diagnostic ? `: ${r.diagnostic}` : ''}): end it with continue-claim --op release --claim-id ${claimId} --outcome stopped`;
  };
  try {
    const { frontmatter, body } = parseWorkflowFile(await readFile(real, 'utf8'));
    const digest = publicationDigest(frontmatter, body);
    if (projectRevision(frontmatter) !== taken.revision || digest !== out.plan.claim.expect_digest || claimId === null) {
      const left = await endStopped();
      return stopWith('claim-basis-moved', `the workflow was written right after the claim was taken; ${CLAIM_STOP_ACTIONS['basis-moved']} (${out.plan.command})${left}`);
    }
    await atomicWrite(join(continueDir, 'basis.json'), `${JSON.stringify({ ...base, workflow_path: real, claim_id: claimId, revision: taken.revision, digest })}\n`);
  } catch (err) {
    // A claim taken with no basis written is no step anyone can enter: it
    // ends stopped, and the error stands.
    const left = await endStopped();
    if (left === '') throw err;
    throw new Error(`${err?.message ?? err}${left}`, { cause: err });
  }
  return { go: true, claimed: true, plan: out.plan, lines: out.lines };
}

/**
 * W1a — the continued step's entry: the basis `basis.json` in `continueDir`
 * holds, checked against this step before its first write: the workflow
 * (`workflowPath`, the same file), the host, the checkout (`repoRoot`) and,
 * for a claimed step, the claim still held under the id it names. Returns
 * `{ revision, digest, claim_id, transition }`, which the first write passes
 * as --expect-revision and --expect-digest; throws on anything else, before
 * any write.
 */
export async function continueBasis({ continueDir, workflowPath, repoRoot, host, transition, claim = continueClaim, env = process.env }) {
  validateHost(host);
  continueDirOf(continueDir, 'continue-step basis');
  const refuse = (why) => new Error(`continue-step basis: ${why}; this step was not entered as the continued one, and nothing was written. Type its command yourself.`);
  const read = readBasisFile(continueDir);
  if (read.problem) throw refuse(read.problem);
  const b = read.doc;
  const real = (p) => { try { return realpathSync(p); } catch { return resolvePath(p); } };
  if (b.claim_id === null) throw refuse('the basis is a macro\'s (done-parent), not this workflow\'s');
  // The step the basis was taken for: step.json beside it, as the begin
  // hashed it (an edited or replaced plan is not the claimed step).
  let stepBytes;
  try {
    stepBytes = readFileSync(join(continueDir, 'step.json'));
  } catch (err) {
    throw refuse(`step.json cannot be read (${err?.code ?? err?.message ?? err})`);
  }
  if (createHash('sha256').update(stepBytes).digest('hex') !== b.invocation_digest) throw refuse('step.json is not the step the claim was taken for');
  // The arguments the step reads (args.json, a dispatch's) are step.json's:
  // a file replaced after the begin would run another target under the claim.
  let step;
  try {
    step = JSON.parse(stepBytes.toString('utf8'));
  } catch {
    throw refuse('step.json is not JSON');
  }
  if (step?.kind === 'dispatch') {
    let given;
    try {
      given = JSON.parse(readFileSync(join(continueDir, 'args.json'), 'utf8'));
    } catch (err) {
      throw refuse(`args.json cannot be read (${err?.code ?? err?.message ?? err})`);
    }
    if (!isDeepStrictEqual(given, step.args)) throw refuse('args.json is not the arguments of the step the claim was taken for');
  }
  if (typeof workflowPath !== 'string' || workflowPath === '' || real(workflowPath) !== real(b.workflow_path)) throw refuse(`the basis is of ${b.workflow_path}, not ${workflowPath}`);
  if (b.host !== host) throw refuse(`the basis was taken on ${b.host}, not ${host}`);
  if (typeof repoRoot !== 'string' || real(repoRoot) !== real(b.checkout)) throw refuse(`the basis was taken in ${b.checkout}, not ${repoRoot}`);
  // The step entering names its own transition (verb:<verb>, close): a
  // basis taken for another step is not this one's.
  if (typeof transition !== 'string' || transition === '' || transition !== b.transition) throw refuse(`the basis is for ${b.transition}, not ${transition || '(no transition named)'}`);
  const status = await claim({ op: 'status', workflowPath, repoRoot, host, env, checkExecutor: true });
  if (status !== null && typeof status === 'object' && !('claim' in status)) throw refuse(`this session's executor cannot be told (${status.state}${status.diagnostic ? `: ${status.diagnostic}` : ''})`);
  if (status?.claim?.id !== b.claim_id) throw refuse(`the claim ${b.claim_id} is not held (${status?.claim ? `claim ${status.claim.id} is` : 'no claim is'})`);
  if (status.claim.transition !== b.transition) throw refuse(`the claim held is for ${status.claim.transition}, not ${b.transition}`);
  // The claim's own record binds the basis: the revision its write gave (a
  // basis.json edited to a later revision is not the claim's), and the
  // executor that took it (another session holding the directory is not).
  if (status.claim.revision !== b.revision) throw refuse(`the basis names revision ${b.revision}, not ${status.claim.revision}, the one the claim's write gave`);
  if (status.mine !== true) throw refuse(`the claim ${b.claim_id} is not this session's (${status.executor_state ?? 'another executor holds it'})`);
  return { revision: b.revision, digest: b.digest, claim_id: b.claim_id, transition: b.transition };
}

/** The release states after which no claim of the directory is held. */
const CONTINUE_RELEASE_ENDED = new Set(['released', 'no-progress', 'not-held', 'no-claim', 'no-directory', 'replay']);

/**
 * W1a — the end of a continued step's claim: `outcome` done after its last
 * write, stopped on a failure after the take. The claim id is the basis
 * file's. A claim an archive already ended (abandoned), or that is not held
 * under that id any more, is reported, never an error: the step's own record
 * decides what happened. Returns the claim's answer, or `{ state: 'not-held' }`.
 */
export async function continueRelease({ continueDir, workflowPath, repoRoot, host, outcome, claim = continueClaim, env = process.env }) {
  validateHost(host);
  if (outcome !== 'done' && outcome !== 'stopped') throw new Error(`continue-step release: --outcome is done or stopped (got ${JSON.stringify(outcome)})`);
  // A rerun of the block that released the directory finds it gone: the
  // claim was ended then.
  if (typeof continueDir === 'string' && isAbsolute(continueDir) && !existsSync(continueDir)) return { op: 'release', state: 'no-directory' };
  continueDirOf(continueDir, 'continue-step release');
  const read = readBasisFile(continueDir);
  if (read.problem) throw new Error(`continue-step release: ${read.problem}`);
  if (read.doc.claim_id === null) return { op: 'release', state: 'no-claim' };
  // The basis binds the release as it binds the entry: the workflow, host
  // and checkout it was taken for, never another one's claim read as gone.
  const real = (p) => { try { return realpathSync(p); } catch { return resolvePath(p); } };
  if (typeof workflowPath === 'string' && workflowPath !== '' && real(workflowPath) !== real(read.doc.workflow_path)) throw new Error(`continue-step release: the basis is of ${read.doc.workflow_path}, not ${workflowPath}`);
  if (read.doc.host !== host) throw new Error(`continue-step release: the basis was taken on ${read.doc.host}, not ${host}`);
  if (typeof repoRoot !== 'string' || real(repoRoot) !== real(read.doc.checkout)) throw new Error(`continue-step release: the basis was taken in ${read.doc.checkout}, not ${repoRoot}`);
  const path = read.doc.workflow_path;
  // A status that cannot be read (another branch checked out, the workflow
  // gone) is no proof the claim ended: the error stands.
  const status = await claim({ op: 'status', workflowPath: path, repoRoot, host, env });
  // An unreadable claim record is no proof the claim ended.
  if (status?.state === 'unreadable') return { op: 'release', state: 'unreadable', claim_id: read.doc.claim_id, diagnostic: status.diagnostic ?? null };
  if (status?.claim?.id !== read.doc.claim_id) return { op: 'release', state: 'not-held', claim_id: read.doc.claim_id };
  return claim({ op: 'release', workflowPath: path, repoRoot, host, claimId: read.doc.claim_id, outcome, env });
}

// The variables that keep a git read from writing, over `env`: no optional
// lock (no index refresh), no lazy fetch of a partial clone's missing objects,
// and no filesystem monitor hook (core.fsmonitor off, appended to
// GIT_CONFIG_PARAMETERS, the environment's configuration of highest
// precedence, after any entry it already carries).
export function readOnlyGitEnv(env) {
  const prior = typeof env.GIT_CONFIG_PARAMETERS === 'string' && env.GIT_CONFIG_PARAMETERS.trim() !== '' ? `${env.GIT_CONFIG_PARAMETERS} ` : '';
  return {
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_CONFIG_PARAMETERS: `${prior}'core.fsmonitor'='false'`,
  };
}

// A regular file at `p`, or why not (a FIFO or a directory is never opened).
function regularFileProblem(p) {
  try {
    const st = lstatSync(p);
    return st.isFile() ? null : `${p} is not a regular file`;
  } catch (err) {
    return `${p}: ${err?.code ?? err?.message ?? err}`;
  }
}

async function gatherContinueCheck({
  workflowPath, repoRoot, host = 'claude', boundary, to = null, inputFile = null, adviceHints = null,
  env = process.env, now = new Date(),
  resolveLevel = resolveContinuationLevel, readContext = readContextReading, seams = {},
}) {
  validateHost(host);
  if (!PERSONA_BOUNDARIES.includes(boundary)) throw new Error(`continue-check: --boundary is one of ${PERSONA_BOUNDARIES.join(', ')} (got ${JSON.stringify(boundary)})`);
  if (typeof repoRoot !== 'string' || repoRoot === '') throw new Error('continue-check: --repo-root, the workflow\'s checkout, is required');
  if (boundary !== 'close-done' && (typeof workflowPath !== 'string' || workflowPath === '')) throw new Error('continue-check: --workflow-path is required');
  const s = { ...defaultContinueSeams, ...seams };
  const persona = personaName();
  const checkout = resolvePath(repoRoot);
  // W1a — what only the session knows (lib/continue-check.mjs
  // checkAdviceHints), checked before anything is read.
  const hints = adviceHints === null || adviceHints === undefined ? null : checkAdviceHints(adviceHints);
  const ctx = { persona, host, boundary, transition: 'none', args: {}, checkout, workflowId: null, revision: null, digest: null, evidence: {}, adviceHints: hints };
  // Decision 5, item 1 — under an autopilot run the answer is stop, before
  // anything is read: the checkout, an input file, the sensor.
  if (autopilotNamed(env)) return continueCheckAnswer({ autopilot: true }, ctx);
  // The level reads the caller's environment with no optional lock and no
  // lazy fetch, and without the fsmonitor setting: the runtime's level reads
  // a GIT_CONFIG_PARAMETERS it did not find there as a checkout override, and
  // so off. Every git read of the check itself runs fully read-only.
  const { GIT_CONFIG_PARAMETERS: _fsmonitorOff, ...noLocks } = readOnlyGitEnv(env);
  const levelEnv = { ...env, ...noLocks };
  env = { ...env, ...readOnlyGitEnv(env) };
  const facts = {};
  const unreadable = (what, why) => { facts.unreadable ??= { what, why }; };
  const finish = async () => {
    // A check that ended before it read the claim admits nothing on Claude,
    // whatever else it read: one missing fact is never a pass.
    if (host === 'claude' && facts.claim === undefined) facts.claim = { state: 'unreadable', why: 'the check ended before it read the step\'s claim' };
    const reading = await readContext({ host, checkout, env });
    facts.context = reading.measured;
    facts.sensor = reading.sensor;
    return continueCheckAnswer(facts, ctx);
  };
  facts.level = await resolveLevel({ repoRoot: checkout, autopilot: false, env: levelEnv });

  // The workflow: the one named, or for close-done the archived one the close
  // result names.
  let path = workflowPath;
  let closeResult = null;
  if (boundary === 'close-done') {
    closeResult = readCloseResult(inputFile);
    ctx.transition = 'done';
    if (!closeResult.ok) {
      facts.edge = { kind: 'close-result-missing', why: `${closeResult.why}; recover it from the archive, or the owner runs the macro's done` };
      return finish();
    }
    path = closeResult.archived_to;
    // The close moved the workflow into an archive home: a path anywhere
    // else (an active workflow among them) is no close result.
    if (basename(dirname(path)) !== 'archive') {
      facts.edge = { kind: 'close-result-missing', why: `the close result names ${path}, which is not in an archive home` };
      return finish();
    }
  } else {
    try {
      const real = (p) => { try { return realpathSync(p); } catch { return resolvePath(p); } };
      const inPlace = (p) => join(real(dirname(resolvePath(p))), basename(p));
      if (!(await listWorkflowFiles(checkout)).map(inPlace).includes(real(workflowPath))) unreadable('the checkout', `${checkout} is not a checkout whose workflow homes hold ${workflowPath}`);
      path = real(workflowPath);
    } catch (err) {
      unreadable('the checkout', String(err?.message ?? err));
    }
  }
  // A workflow the checkout does not hold, or no regular file, is never opened.
  if (facts.unreadable) return finish();
  const fileProblem = regularFileProblem(path);
  if (fileProblem !== null) {
    unreadable('the workflow', fileProblem);
    return finish();
  }
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    unreadable('the workflow', `${path}: ${err?.code ?? err?.message ?? err}`);
  }
  const parsed = text === undefined ? null : classifyingParse(text);
  if (parsed?.unreadable) unreadable('the workflow', parsed.unreadable);
  if (facts.unreadable || parsed === null || parsed.unreadable) return finish();
  const { frontmatter: fm, body } = parsed;
  ctx.body = body;
  ctx.workflowId = typeof fm.workflow_id === 'string' ? fm.workflow_id : null;
  try {
    ctx.revision = projectRevision(fm);
  } catch {
    ctx.revision = null;
  }
  facts.ownerGate = ownerGateFact(fm);
  if (parsed.classified !== null) {
    if (parsed.classified === 'next-step-unrecognized') facts.next = { state: 'unrecognized', why: `the next step kind ${JSON.stringify(fm.next_step_kind)} is not one this version knows` };
    return finish();
  }
  ctx.digest = publicationDigest(fm, body);
  ctx.evidence = { workflow_id: ctx.workflowId, current_phase: fm.current_phase ?? null, verb: fm.verb ?? null };
  if (facts.ownerGate && CONFLICT_OWNER_GATES.has(facts.ownerGate.gate)) {
    try {
      facts.consensus = await consensusFact(path, fm, facts.ownerGate.run_id, host);
    } catch {
      facts.consensus = null;
    }
  }
  facts.ownerDecision = fm.next_step_kind === 'owner-decision';
  facts.pendingRuns = Array.isArray(fm.pending_ensemble) ? fm.pending_ensemble.length : 0;
  try {
    facts.hold = holdKeepsOpenOf(path, fm);
  } catch (err) {
    unreadable('the macro\'s holds', String(err?.message ?? err));
  }

  const startWorkflow = fm.workflow_type === 'start';
  const kind = boundary === 'plan-approval' || boundary === 'commit' ? (startWorkflow ? 'start-phase' : 'verb') : boundary;

  if (kind === 'verb' || boundary === 'close') {
    if (startWorkflow) {
      facts.mismatch = { why: `a ${boundary} boundary follows a verb's last write, and ${ctx.workflowId} is a start lifecycle` };
      return finish();
    }
    facts.step = { completed: fm.terminal_marker === true, why: 'the verb has not made its last write (the terminal marker is unset)' };
    // A conflict is read before the next step: a stale or missing next step
    // never hides it.
    conflictFacts(fm, path, facts);
    const next = nextStepFact(fm, body);
    if (next.state !== 'fresh') {
      facts.next = next;
      return finish();
    }
    facts.next = { state: 'fresh' };
    facts.confidence = fm.next_step_confidence;
    const nk = fm.next_step_kind;
    const want = { commit: 'commit', close: 'done', 'plan-approval': null };
    if (Object.hasOwn(want, boundary) && want[boundary] !== null && nk !== want[boundary]) {
      facts.mismatch = { why: `a ${boundary} boundary needs a ${want[boundary]} next step, and the verb recorded ${nk}` };
      return finish();
    }
    if (boundary === 'plan-approval' && !(fm.verb === 'compose' && effectiveProfile(fm) === 'plan')) {
      facts.mismatch = { why: `a plan-approval boundary follows a plan compose, and the workflow's verb is ${fm.verb}${fm.profile ? ` (profile ${fm.profile})` : ''}` };
      return finish();
    }
    if (nk === 'owner-decision') return finish();
    ctx.args = next.detail.doc.args ?? {};
    const target = nk === 'verb' ? { kind: 'verb', verb: fm.next_step_verb } : nk === 'commit' ? { kind: 'commit' } : { kind: 'close' };
    facts.approval = approvalFact(fm, body, { completedVerb: fm.verb, profile: effectiveProfile(fm), proposedVerb: target.verb ?? null });
    try {
      await targetFacts({ workflowPath: path, fm, checkout, completedVerb: fm.verb, target, facts, ctx, seams: s });
    } catch (err) {
      unreadable('the step\'s admission facts', String(err?.message ?? err));
    }
  } else if (kind === 'start-phase') {
    if (!startWorkflow) {
      facts.mismatch = { why: `a ${boundary} boundary between lifecycle phases needs a start workflow, and ${ctx.workflowId} is a verb chain` };
      return finish();
    }
    const lifecycle = loadPersona().lifecycle ?? null;
    const phase = lifecycle?.phases.find((p) => p.id === fm.current_phase) ?? null;
    if (phase === null) {
      facts.step = { completed: false, unrecognized: true, why: `the phase ${JSON.stringify(fm.current_phase)} is not one ${persona}'s lifecycle declares` };
      return finish();
    }
    // The start lifecycle records no completion of a phase this version can
    // verify: a phase's entry moves the verb and the phase and keeps earlier
    // results, and a failed run settles a result too, so neither shows the
    // phase's last write succeeded (Decision 5, item 2). Until the
    // lifecycle's wiring records it (W1a), every phase reads incomplete.
    facts.step = { completed: false, why: fm.verb !== phase.verb ? `the workflow's verb is ${fm.verb}, not ${phase.id}'s ${phase.verb}` : `the start lifecycle records no completion of ${phase.id} this version can verify` };
    ctx.evidence.phase = phase.id;
    let toId = to;
    if (boundary === 'commit') toId = 'end';
    if (toId === null || toId === undefined) {
      if (phase.next.length === 1) toId = phase.next[0];
      else {
        facts.next = { state: 'missing', why: phase.next.length === 0 ? `${phase.id} leads to no phase: the lifecycle waits on the owner here` : `${phase.id} leads to ${phase.next.join(' or ')}: name the one taken (--to)` };
      }
    }
    if (toId !== null && toId !== undefined && !phase.next.includes(toId)) {
      facts.mismatch = { why: `${phase.id} does not lead to ${toId} (it leads to ${phase.next.join(', ') || 'nothing'})` };
      return finish();
    }
    if (boundary === 'plan-approval' && phase.gate !== 'plan-approval') {
      facts.mismatch = { why: `a plan-approval boundary follows the plan's verification, and ${phase.id} is not that phase` };
      return finish();
    }
    conflictFacts(fm, path, facts);
    const toPhase = toId && toId !== 'end' ? lifecycle.phases.find((p) => p.id === toId) : null;
    facts.approval = approvalFact(fm, body, { completedVerb: phase.verb, gate: phase.gate, proposedVerb: toPhase?.verb ?? null });
    if (toId !== null && toId !== undefined) {
      const target = toId === 'end' ? { kind: lifecycle.end === 'commit' ? 'commit' : 'owner-publish' } : { kind: 'phase', phase: toPhase };
      if (target.kind === 'owner-publish') {
        ctx.transition = 'none';
        facts.edge = { kind: 'owner-publish', why: `${persona}'s lifecycle ends at the owner's publish` };
      } else {
        try {
          await targetFacts({ workflowPath: path, fm, checkout, completedVerb: phase.verb, target, facts, ctx, seams: s });
        } catch (err) {
          unreadable('the step\'s admission facts', String(err?.message ?? err));
        }
      }
    }
  } else if (boundary === 'archive') {
    ctx.transition = 'archive';
    if (!capabilityOn('commit_surface')) {
      facts.edge = { kind: 'owner-publish', why: `${persona} has no commit surface: what follows its deliverable is the owner's publish` };
    } else {
      try {
        await holdFacts({ fm, leaving: true, facts });
        conflictFacts(fm, path, facts);
        const gate = await s.archiveGate({ fm, checkout });
        if (!gate.probed || gate.archiveGate !== 'ready_to_archive') {
          facts.edge = { kind: 'archive-refused', why: `the checked archive's gates do not pass (${gate.probed ? gate.archiveGate : 'the checkout could not be probed'}${gate.gateFailures?.length ? `: ${gate.gateFailures.join(', ')}` : ''}); run the persona's resume to archive by hand` };
        } else if (!(await s.phase7Result({ fm, body, checkout, env }))) {
          facts.edge = { kind: 'archive-refused', why: 'no Phase 7 result is recorded (Phase 7\'s commit-complete write and a commit marked with the workflow): the archive follows Phase 7' };
        } else {
          ctx.cleanSeam = 'ready-to-archive';
        }
      } catch (err) {
        unreadable('the archive gates', String(err?.message ?? err));
      }
    }
  } else if (boundary === 'close-done') {
    // W1a (owner decision O2 of 2026-12-20) — the macro's done for a
    // no-change close of its child: the parent read as the writeback reads it
    // (resolveParentMacro), and the macro's basis, gate and subtask from the
    // orchestrator's own read (subtask-basis), never by a pattern. The basis
    // is the macro's: its done compares it under the macro's lock. No claim
    // is taken on an archived child: the macro's admission, which its done
    // joins, is its exclusion.
    const macro = fm.parent_workflow;
    const subtask = fm.originating_subtask;
    facts.claim = null;
    if (typeof macro !== 'string' || typeof subtask !== 'string') {
      facts.edge = { kind: 'end-of-deliverable', why: 'the close archived a workflow outside a macro: the archive ends the chain' };
    } else if (closeResult.close_reason === null) {
      facts.edge = { kind: 'close-result-missing', why: 'no close reason survived the close: the owner supplies it to the macro\'s done' };
    } else if (fm.terminal_marker !== true || fm.current_phase !== 'close-complete') {
      unreadable('the archived workflow', fm.terminal_marker !== true ? 'its terminal marker is unset: the close did not finish' : `its phase is ${fm.current_phase}, not close-complete: it was not closed without a commit`);
    } else if (!isAbsolute(inputFile) || /[\s"'\\]/.test(inputFile)) {
      facts.edge = { kind: 'close-result-missing', why: `the close result's path ${JSON.stringify(inputFile)} is not one word the macro's done takes (absolute, with no space, quote or backslash): the owner runs the macro's done` };
    } else {
      ctx.subtask = subtask;
      ctx.closeResult = inputFile;
      // The macro the done records, by id: another macro active then is not it.
      ctx.parentWorkflow = macro;
      // The archived child has no active copy: an active file of its id is
      // a resume or a stray the macro's done refuses.
      let activeCopy = null;
      try {
        for (const p of await listWorkflowFiles(checkout)) {
          if (basename(p) === `${fm.workflow_id}.md`) activeCopy = p;
        }
      } catch (err) {
        unreadable('the workflow homes', String(err?.message ?? err));
      }
      let parent = null;
      if (!facts.unreadable && activeCopy !== null) unreadable('the archived workflow', `an active copy of ${fm.workflow_id} is at ${activeCopy}`);
      else if (!facts.unreadable) {
        try {
          parent = await s.parentBasis({ checkout, fm, subtask, env });
        } catch (err) {
          parent = { ok: false, why: String(err?.message ?? err) };
        }
        if (!parent.ok) unreadable('the parent macro', parent.why);
      }
      if (parent?.ok) {
        ctx.revision = parent.revision;
        ctx.digest = parent.digest;
        ctx.evidence.parent = { workflow: macro, path: parent.workflow_path, subtask, revision: parent.revision, digest: parent.digest, close_reason: closeResult.close_reason, close_result: inputFile };
        if (parent.owner_gate !== null) facts.ownerGate ??= { gate: parent.owner_gate, known: true };
        if (parent.pending_runs > 0) facts.pendingRuns = (facts.pendingRuns ?? 0) + parent.pending_runs;
        const recorded = parent.subtask.engineer_workflow_id;
        if (parent.terminal) facts.edge = { kind: 'end-of-deliverable', why: `the macro ${macro} is terminal: its done has nothing to record` };
        else if (!['in_progress', 'completed'].includes(parent.subtask.status)) facts.mismatch = { why: `the macro records subtask ${subtask} as ${parent.subtask.status}: its done refuses it` };
        else if (recorded !== null && recorded !== fm.workflow_id) facts.mismatch = { why: `the macro records ${recorded} as subtask ${subtask}'s owner, not ${fm.workflow_id}: the subtask was dispatched again` };
      }
    }
  } else if (boundary === 'land') {
    ctx.transition = 'land';
    facts.edge = { kind: 'review-binding-inactive', why: 'the landing reads the review binding, which takes effect only once ADR-0069 Decision 3 is accepted (V1)' };
  }
  // The step's claim: a close-done takes none (above).
  if (boundary !== 'close-done') {
    try {
      facts.claim = await claimFact({ fm, checkout, host, env, transition: ctx.transition, level: facts.level, now, seams: s });
    } catch (err) {
      facts.claim = { state: 'unreadable', why: `the claim cannot be read: ${err?.message ?? err}` };
    }
  }
  return finish();
}

// -----------------------------------------------------------------------------
// Public API: diagnoseRedundancy (ADR-0020 §Sub-decision 7)

/**
 * Probe the current branch for evidence of work overlapping the user's
 * request. Used by the persona's `start` Phase 0 BEFORE bootstrap to flag
 * possible redundancy with recently-merged or in-flight changes.
 *
 * Probes reuse `commands/resume.md:168-198` git introspection plus
 * optional `gh pr list`. Per ADR-0020 §Sub-decision 7 the caller
 * surfaces the result and asks the user proceed/abort — this helper
 * NEVER auto-archives.
 *
 * status rule: `redundancy` iff (commits ahead of merge-base with
 * `baseBranch`) OR (open PR exists on current branch). `no-redundancy`
 * otherwise.
 */
export async function diagnoseRedundancy({
  repoRoot,
  baseBranch = 'origin/main',
} = {}) {
  if (!repoRoot || typeof repoRoot !== 'string') {
    throw new Error('repoRoot must be a non-empty string');
  }

  // Track git executable availability across probes. If `git` itself
  // is absent from PATH the first ENOENT cascades — we surface this
  // explicitly in `scanned.git_present` so callers can distinguish
  // "no overlap" from "git missing → all probes blind" (Codex Phase 5
  // MAJOR + Correctness review MAJOR #2).
  let gitPresent = true;
  const runGit = (args) => {
    try {
      const stdout = execFileSync('git', args, {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { ok: true, stdout: stdout.trimEnd() };
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        gitPresent = false;
      }
      return { ok: false, stdout: err.stdout ? String(err.stdout).trimEnd() : '' };
    }
  };

  // Resolve baseline. `merge-base baseBranch HEAD` yields the most
  // useful divergence point; fall back to baseBranch itself when
  // merge-base fails (e.g., disjoint histories or missing remote).
  // `base_resolution_failed` distinguishes "baseBranch unreachable
  // (origin/main not fetched, typo)" from "git itself absent" so
  // the start macro can route the user differently in each case.
  let baseHead = null;
  let baseResolutionFailed = false;
  const mergeBaseResult = runGit(['merge-base', baseBranch, 'HEAD']);
  if (mergeBaseResult.ok && mergeBaseResult.stdout) {
    baseHead = mergeBaseResult.stdout;
  } else {
    const revParseResult = runGit(['rev-parse', baseBranch]);
    if (revParseResult.ok && revParseResult.stdout) {
      baseHead = revParseResult.stdout;
    } else if (gitPresent) {
      baseResolutionFailed = true;
    }
  }

  const currentHeadResult = runGit(['rev-parse', 'HEAD']);
  const currentHead = currentHeadResult.ok ? currentHeadResult.stdout : null;
  const currentBranchResult = runGit(['branch', '--show-current']);
  const currentBranch = currentBranchResult.ok ? currentBranchResult.stdout : '';

  // Range probes require a valid baseHead. When absent, emit ok=false
  // per probe so the caller can distinguish "probe skipped" from
  // "probe succeeded with empty output." `diff --stat HEAD` is the
  // exception — it operates on the working tree, not the range.
  const commitsAhead = baseHead
    ? runGit(['log', `${baseHead}..HEAD`, '--oneline'])
    : { ok: false, stdout: '' };
  const workingTreeDiffStat = runGit(['diff', '--stat', 'HEAD']);
  const renames = baseHead
    ? runGit(['log', '--diff-filter=R', '--name-status', `${baseHead}..HEAD`])
    : { ok: false, stdout: '' };
  const deletes = baseHead
    ? runGit(['log', '--diff-filter=D', '--name-status', `${baseHead}..HEAD`])
    : { ok: false, stdout: '' };

  // Optional `gh pr list --state open --head <current-branch>`. Absent
  // gh / non-zero exit → open_prs = null (graceful fallback per ADR).
  let openPrs = null;
  if (currentBranch) {
    try {
      const ghStdout = execFileSync(
        'gh',
        [
          'pr',
          'list',
          '--state', 'open',
          '--head', currentBranch,
          '--json', 'number,title,headRefName',
        ],
        { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
      const parsed = JSON.parse(ghStdout);
      if (Array.isArray(parsed)) {
        openPrs = parsed.map((entry) => ({
          number: entry.number,
          title: entry.title,
          head_ref: entry.headRefName,
        }));
      }
    } catch {
      // ENOENT (gh absent), non-zero exit (auth missing, network),
      // JSON parse error — all map to null. The helper never throws.
      openPrs = null;
    }
  }

  const hasCommitsAhead = commitsAhead.ok && commitsAhead.stdout.trim().length > 0;
  const hasOpenPr = Array.isArray(openPrs) && openPrs.length > 0;

  const scanned = {
    base_branch: baseBranch,
    base_head: baseHead,
    current_head: currentHead,
    current_branch: currentBranch,
    git_present: gitPresent,
    base_resolution_failed: baseResolutionFailed,
    commits_ahead: commitsAhead,
    working_tree_diff_stat: workingTreeDiffStat,
    renames,
    deletes,
    open_prs: openPrs,
  };

  if (hasCommitsAhead || hasOpenPr) {
    // Prefer open_pr as evidence (more concrete than a raw SHA).
    const evidence = hasOpenPr
      ? { kind: 'open_pr', ref: `#${openPrs[0].number}` }
      : {
          kind: 'commit',
          // First line of `log --oneline` is the most recent commit.
          ref: commitsAhead.stdout.split('\n', 1)[0].split(' ', 1)[0],
        };
    return {
      status: 'redundancy',
      scanned,
      evidence,
      recommended_action: 'archive',
    };
  }

  return {
    status: 'no-redundancy',
    scanned,
    evidence: null,
    recommended_action: null,
  };
}

// -----------------------------------------------------------------------------
// Public API: evaluateCleanBaseline + runCleanBaselineCheck (ADR-0028 §Layer-1)
//
// Phase 0 clean-baseline gate. Inspects the working tree at workflow
// START — before `state.mjs create` — and refuses to bootstrap when the
// tree carries tracked modifications, staged changes, or untracked files
// (excluding the `.agentic-plugins/state/**` workflow storage, which the
// persona plugin itself writes during normal operation).
//
// The pure decision function is `evaluateCleanBaseline({statusPorcelain,
// acceptCurrentTree})`; the CLI wrapper `runCleanBaselineCheck` shells
// out to `git status --porcelain=v1` and forwards the parsed result. The
// `ACCEPT_CURRENT_TREE=1` env-var (or `--accept-current-tree` CLI flag)
// flips the status to `'accepted'` — the workflow's commit will sweep
// whatever was in the tree; the user acknowledges that.

const WORKFLOW_STORAGE_PREFIX = '.agentic-plugins/state/';

/**
 * Pure decision: classify a `git status --porcelain=v1 -z` blob
 * (ADR-0028 PR4 N4-quoted — NUL-separated wire format).
 *
 * The `-z` mode delivers paths as raw bytes (no C-quoting around
 * special characters like spaces or quotes), and uses NUL terminators
 * between entries. Rename and copy rows occupy TWO NUL chunks: the
 * `R  <new>` row carries the new path, and the immediately following
 * chunk is the old path (newpath first under -z, opposite of the
 * plain-v1 `R  <old> -> <new>` form). This makes the workflow-storage
 * exclusion prefix check robust against paths with spaces / quotes /
 * tabs that would otherwise come back quoted under plain v1.
 *
 * @param {object}  args
 * @param {string}  args.statusPorcelain — verbatim porcelain v1 -z output
 * @param {boolean} [args.acceptCurrentTree=false] — accept-current-tree bypass
 * @returns {{
 *   status: 'clean' | 'dirty' | 'accepted',
 *   categories: { modified: string[], staged: string[], untracked: string[] },
 * }}
 */
export function evaluateCleanBaseline({
  statusPorcelain = '',
  acceptCurrentTree = false,
} = {}) {
  const categories = { modified: [], staged: [], untracked: [] };

  if (typeof statusPorcelain === 'string' && statusPorcelain.length > 0) {
    // -z splits on NUL. A trailing NUL produces an empty tail chunk we
    // drop. Empty middle chunks are skipped defensively.
    const chunks = statusPorcelain.split('\0');
    if (chunks.length > 0 && chunks[chunks.length - 1] === '') chunks.pop();

    for (let i = 0; i < chunks.length; i++) {
      const cur = chunks[i];
      // Each entry is "XY <path>" — needs at least the two status
      // columns plus a separator and one byte of path.
      if (typeof cur !== 'string' || cur.length < 3) continue;

      const indexCh = cur[0];
      const workCh = cur[1];
      const rawPath = cur.slice(3);

      // ADR-0028 PR3 N4 + PR4 N4-quoted — rename/copy rows carry both
      // OLD and NEW paths across two consecutive NUL chunks. Under -z
      // the NEW path is on the `R` / `C` row and the OLD path is the
      // NEXT chunk (opposite of plain-v1's `R  <old> -> <new>`). The
      // workflow-storage exclusion must check BOTH endpoints; only a
      // rename that stays entirely inside the workflow-storage tree
      // counts as the persona's own bookkeeping movement.
      let pathForReport;
      let bothInsideWorkflowStorage;
      if (indexCh === 'R' || indexCh === 'C') {
        const newPath = rawPath;
        const oldPath = chunks[i + 1] ?? '';
        i += 1; // consume the old-path chunk so it is not re-parsed as an entry
        const oldInside = oldPath.startsWith(WORKFLOW_STORAGE_PREFIX);
        const newInside = newPath.startsWith(WORKFLOW_STORAGE_PREFIX);
        bothInsideWorkflowStorage = oldInside && newInside;
        // PR3 N4: surface the OUTSIDE endpoint when exactly one side
        // crosses the workflow-storage boundary; otherwise default to
        // the NEW path (PR2-compatible normal-rename behavior).
        if (oldInside && !newInside) pathForReport = newPath;
        else if (!oldInside && newInside) pathForReport = oldPath;
        else pathForReport = newPath;
      } else {
        bothInsideWorkflowStorage = rawPath.startsWith(WORKFLOW_STORAGE_PREFIX);
        pathForReport = rawPath;
      }
      // Exclude entries entirely — these are the persona's own bookkeeping
      // and never belong on the dirty list. Non-rename rows fall back
      // to the simple startsWith check via bothInsideWorkflowStorage.
      if (bothInsideWorkflowStorage) continue;
      if (indexCh === '?' && workCh === '?') {
        categories.untracked.push(pathForReport);
        continue;
      }
      if (indexCh !== ' ' && indexCh !== '?') {
        categories.staged.push(pathForReport);
      }
      if (workCh !== ' ' && workCh !== '?') {
        categories.modified.push(pathForReport);
      }
    }
  }

  const isDirty =
    categories.modified.length > 0 ||
    categories.staged.length > 0 ||
    categories.untracked.length > 0;

  let status;
  if (!isDirty) status = 'clean';
  else if (acceptCurrentTree) status = 'accepted';
  else status = 'dirty';

  return { status, categories };
}

/**
 * CLI wrapper: run `git status --porcelain=v1 --untracked-files=normal` under `repoRoot`, then
 * delegate to `evaluateCleanBaseline`. Returns the same shape as the
 * pure function plus a `git_present` flag so the bash caller can
 * distinguish "no overlap" from "git missing → probe blind".
 */
export function runCleanBaselineCheck({ repoRoot, acceptCurrentTree = false } = {}) {
  if (!repoRoot || typeof repoRoot !== 'string') {
    throw new Error('runCleanBaselineCheck: repoRoot must be a non-empty string');
  }
  let statusPorcelain = '';
  let gitPresent = true;
  try {
    // ADR-0028 PR4 N4-quoted — `-z` returns paths verbatim (no quoting
    // around spaces / quotes / tabs) and separates entries with NUL.
    // The parser in evaluateCleanBaseline consumes that wire format.
    // drift-digest: --untracked-files=normal so untracked files are seen even under a
    // user's status.showUntrackedFiles=no (without it such a tree hashes/classifies as
    // CLEAN). `normal` — not `all` — is deliberate and measured: it overrides the config
    // exactly the same way, but keeps git's directory collapsing, so the output bytes are
    // IDENTICAL to the historical default-config behaviour (`?? sub/`). `all` would expand
    // each untracked dir into its files, changing every digest and dirty_count (measured:
    // an untracked dir of 3 files counts 1 under normal, 3 under all) and paying a full
    // recursive walk on huge untracked trees.
    // Pinning the mode also makes the digest MACHINE-INDEPENDENT: a user configured
    // `all` previously produced per-file entries, so the same tree digested
    // differently per machine. Dirty/clean is unaffected either way (both
    // non-empty); only listing granularity narrows for those users.
    statusPorcelain = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=normal'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      gitPresent = false;
    } else {
      // Any other `git status` failure is reported back to the caller
      // so the gate prose can surface it rather than masquerading as
      // a clean tree.
      throw new Error(
        `runCleanBaselineCheck: git status failed (${err && err.message ? err.message : 'unknown error'})`,
      );
    }
  }
  const decision = evaluateCleanBaseline({ statusPorcelain, acceptCurrentTree });
  return { ...decision, git_present: gitPresent };
}

// -----------------------------------------------------------------------------
// CLI mode

// ADR-0059 amendment (j) — text an agent authors, or copies from a peer or the
// user, reaches a CLI as a file the agent wrote with its file-writing tool,
// never as shell source. The file is read as written: strict UTF-8 (a BOM is
// content), no NUL byte, and exactly one trailing LF or CRLF removed, the
// file's own line end; nothing else is trimmed. A missing or unreadable file,
// standard input ('-') and an empty value are refused. The file is never
// deleted: one next-action file can feed both append and finish-verb.
// peer-runner.mjs and phase7-commit.mjs read their text files with it too.
export function readTextArgumentFile(path, flag) {
  if (typeof path !== 'string' || path.length === 0) throw new Error(`${flag} needs a path`);
  if (path === '-') throw new Error(`${flag} takes a file path; standard input (-) is not read`);
  let bytes;
  try {
    bytes = readFileSync(path);
  } catch (err) {
    throw new Error(`${flag}: cannot read ${JSON.stringify(path)} (${err.code ?? err.message})`);
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${flag}: ${JSON.stringify(path)} is not valid UTF-8`);
  }
  if (text.includes('\0')) throw new Error(`${flag}: ${JSON.stringify(path)} holds a NUL byte`);
  const value = text.replace(/\r?\n$/, '');
  if (value.length === 0) throw new Error(`${flag}: ${JSON.stringify(path)} is empty`);
  return value;
}

// A JSON file a command reads its machine data from (ADR-0068 Decision 5):
// the same reader as a text file, then JSON.
// A critique's findings file as bytes (ADR-0072 groundwork): null for an
// empty path (no file named), the file's bytes, read with a ceiling, otherwise.
function readCritiqueFindingsFile(path, flag) {
  if (path === '') return null;
  let bytes;
  try {
    // A regular file within the size cap, judged before it is read.
    const st = statSync(path);
    if (!st.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'not a regular file' });
    if (st.size > CRITIQUE_FINDINGS_MAX_BYTES) {
      throw Object.assign(new Error('too large'), { code: `over ${CRITIQUE_FINDINGS_MAX_BYTES} bytes` });
    }
    bytes = readFileSync(path);
  } catch (err) {
    throw new Error(`${flag}: cannot read ${JSON.stringify(path)} (${err.code ?? err.message})`);
  }
  return bytes;
}

function readJsonArgumentFile(path, flag) {
  const text = readTextArgumentFile(path, flag);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${flag}: ${JSON.stringify(path)} is not JSON (${err.message})`);
  }
}

// The flags that take a --<name>-file <path> twin: the free-text ones, and
// --workflow-id, a workflow id the user typed (C134(a)). Other *-file flags
// (--text-file, --args-file) keep their own readers.
const TEXT_FILE_FLAGS = ['original-request', 'next-action', 'phase-note', 'summary', 'resolution', 'workflow-id'];
// File flags read by their subcommand's own reader that are refused when
// given twice too, so no file named is left unread (ADR-0059).
// ADR-0074 Decision 5, item 2 (C1): the next step's arguments file, its
// digest and the first write's basis, each given once (the last value would
// otherwise win unseen).
const ONCE_FILE_FLAGS = ['direction-file', 'shown-file', 'context-file', 'next-step-detail-file', 'next-step-detail-sha256', 'expect-revision', 'expect-digest', 'expect-projection',
  // ADR-0073 Decision 6 (implementation note of 2026-12-11): a batch's row,
  // table, decision and rollback report, each given once (a second
  // --reject-file would otherwise turn a rejection into an acceptance unseen).
  'row-file', 'table-file', 'reject-file', 'abandon', 'restored', 'kept-unreviewed-file',
  // ADR-0073 Decision 5 (implementation note of 2026-12-11): a known-limits
  // write's request and an evidence check's expected limits, each given once.
  // The rule is per flag name, so --request-file is given once wherever it is
  // read (critique-cap-check and verify-request-check take it too).
  'request-file', 'expected-file',
  // ADR-0073 Decision 3, exit (c) (implementation note of 2026-12-13): the
  // owner's note on a decision, given once wherever it is read.
  'note-file'];

// Every --<name>-file is read into --<name> before a subcommand runs, so a bad
// file refuses before anything is written, and a required flag is met by
// either form. Passing both forms is refused, even with an empty inline value.
// This parser takes each value as the next argument: a `--<name>=…` spelling
// of these flags is refused rather than ignored.
function cliResolveTextFiles(flags) {
  const out = { ...flags };
  for (const name of TEXT_FILE_FLAGS) {
    const fileFlag = `${name}-file`;
    const glued = Object.keys(flags).find((key) => key.startsWith(`${name}=`) || key.startsWith(`${fileFlag}=`));
    if (glued !== undefined) {
      throw new Error(`--${glued.slice(0, glued.indexOf('='))} takes its value as the next argument, not after '='`);
    }
    if (!(fileFlag in flags)) continue;
    if (name in flags) throw new Error(`pass --${name} or --${fileFlag}, not both`);
    out[name] = readTextArgumentFile(flags[fileFlag], `--${fileFlag}`);
    delete out[fileFlag];
  }
  return out;
}

function cliParseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${a}`);
    }
    const name = a.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`Missing value for flag --${name}`);
    }
    // A text file given twice would leave the first one unread (the last
    // value wins): every file named is read, or the command refuses.
    if (name in flags && (TEXT_FILE_FLAGS.some((text) => name === `${text}-file`) || ONCE_FILE_FLAGS.includes(name))) {
      throw new Error(`--${name} is given more than once`);
    }
    // The one repeated flag: a path each.
    if (name === 'include-extra') (flags[name] ??= []).push(val);
    else flags[name] = val;
    i += 1;
  }
  return flags;
}

function cliNextStep(flags) {
  const present = ['next-step-kind', 'next-step-verb', 'next-step-confidence']
    .some((n) => n in flags);
  if (!present) return undefined;
  return {
    kind: flags['next-step-kind'],
    verb: flags['next-step-verb'],
    confidence: flags['next-step-confidence'],
  };
}

// C176 — --grant-critique-rounds: a decimal integer of 1 or more.
function cliGrant(value) {
  if (!/^[1-9][0-9]{0,3}$/.test(String(value))) throw new Error(`--grant-critique-rounds must be an integer of 1 or more (got '${value}')`);
  return Number(value);
}

// Every flag takes a value in this CLI, so a boolean flag is spelled
// `--name true|false`, parsed strictly (a typo must not read as false).
function cliBoolean(flags, name, fallback) {
  const v = flags[name];
  if (v === undefined) return fallback;
  if (v === 'true') return true;
  if (v === 'false') return false;
  throw new Error(`--${name} must be 'true' or 'false' (got '${v}')`);
}

// ADR-0067 Decision 4, item 5 — --dispatch-selection carries JSON; the
// object's shape is checked by create.
function cliDispatchSelection(value) {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(value);
  } catch (err) {
    throw new Error(`--dispatch-selection is not JSON: ${err.message}`);
  }
}

// ADR-0074 Decision 6, item 1 — the checkout the command runs in (the linked
// worktree included), for session-advice's default; null when git cannot say.
function cliCommandToplevel() {
  try {
    const out = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).replace(/\n$/, '');
    // Only git's newline goes: a checkout whose name ends in a space or a
    // carriage return keeps it.
    return out === '' ? null : out;
  } catch {
    return null;
  }
}

function cliRequire(flags, names) {
  const missing = names.filter((n) => !(n in flags));
  if (missing.length > 0) {
    throw new Error(`Missing required flags: ${missing.map((n) => `--${n}`).join(', ')}`);
  }
}

// A subcommand that takes only its own flags (the tmpdir ones, session-advice,
// refine-batch): any other is refused before it acts (--repo-root included,
// where `allowed` leaves it out).
function cliTmpdirOnly(flags, allowed) {
  const extra = Object.keys(flags).filter((n) => !allowed.includes(n));
  if (extra.length > 0) throw new Error(`unexpected flag --${extra[0]}`);
}

// An unknown subcommand, or one whose capability is off (ADR-0066 Decision 3).
function unknownSubcommand(subcommand) {
  process.stderr.write(`state.mjs: unknown subcommand: ${subcommand}\n`);
  return 2;
}

function cliPrintHelp() {
  process.stdout.write(
    [
      'Usage: state.mjs <subcommand> [flags]',
      '',
      'Subcommands:',
      '  find-active --repo-root <path> [--branch <name>]',
      '    Print the active workflow path on the current git branch (empty if',
      '    none). Branch is probed via `git branch --show-current`; supply',
      '    --branch <name> to override (or to test detached-HEAD via empty).',
      '    Exit 0 on success (including null active); exit 1 if two or more',
      '    workflow files are on the same branch (per-branch single-active',
      '    invariant per ADR-0018 §sub-2).',
      '',
      '  resolve-workflow --repo-root <checkout> (--workflow-id <id> | --workflow-id-file <path>)',
      '    Print the workflow file <id>.md found in the workflows homes of the',
      "    checkout's read set (ADR-0067 Decision 4, item 2). Exit 3 when none",
      '    holds it; exit 1 on an error (two files hold it, a root cannot be',
      '    read, or the id is no workflow id). --workflow-id-file reads the id',
      '    from a file, as the text files below are read (C134(a)).',
      '',
      '  list-workflows --repo-root <checkout>',
      '    Print every workflow file in the workflows homes of the checkout\'s',
      '    read set, one per line, the default state root\'s first (ADR-0067',
      '    Decision 1(a)).',
      '',
      '  create --repo-root <path> --verb <verb> --host <host>',
      '         --git-baseline-branch <name> --git-baseline-head <sha>',
      `         [--persona ${personaName()}] [--profile <name>] [--status-digest <hex>]`,
      '         [--current-phase <label>] [--next-action <text>]',
      '         [--original-request <text>] [--body-title <text>]',
      '         [--workflow-type verb-chain|start]',
      '    Create a new workflow under the directory-level lock. Print the new',
      '    workflow path on stdout.',
      ...(capabilityOn('dispatch_target')
        ? [
          '    [--parent-workflow <id> --originating-subtask <id>] (dispatch_target):',
          '    ADR-0019 §3 — when invoked by orchestrator dispatch, they record the',
          '    cross-plugin parent linkage. Both flags together or both omitted.',
          '    [--parent-workflow-path <abs path>] (dispatch_target): ADR-0067',
          '    Decision 3 — the macro file, recorded beside the two ids and only',
          '    with them; it must name an existing orchestrator macro whose',
          '    workflow_id is --parent-workflow.',
          '    [--dispatch-selection <json>] (dispatch_target): ADR-0067 Decision 4,',
          '    item 5 — {subtask, branch, verb, profile, topic} as the dispatch',
          '    selected them, recorded as dispatched_* beside the ids and only with',
          '    them; subtask, branch and verb must be this workflow\'s.',
        ]
        : [
          '    dispatch_target off — no --parent-workflow / --originating-subtask /',
          '    --parent-workflow-path / --dispatch-selection flags (ADR-0066 Decision 3).',
        ]),
      '    ADR-0020 §Sub-decision 5 — --workflow-type discriminates the',
      '    workflow shape. Omit (or pass verb-chain) for single-verb workflows',
      `    produced by the six ${personaName()} verb commands. The`,
      `    \`${commandPrefix()}start\` macro passes start. Default: verb-chain.`,
      '',
      '  append --workflow-path <path> --host <host>',
      '         [--verb <verb>] [--profile <name>]',
      '         [--phase-label <text>] [--phase-note <text>]',
      '         [--current-phase <label>] [--next-action <text>]',
      '         [--next-step-kind verb|commit|owner-decision|done',
      '          --next-step-confidence HIGH|MEDIUM|LOW [--next-step-verb <verb>]]',
      '         [--clear-next-step true|false] [--clear-terminal-marker true|false]',
      '         [--require-open true|false]',
      '         [--event created|updated|snapshot|resumed]',
      '    Append a phase note to an existing workflow. Default event=resumed.',
      '    ADR-0063 D6 — the --next-step-* flags replace all three next_step_*',
      '    keys at once (--next-step-verb exactly when the kind is verb);',
      '    --clear-next-step true deletes them and cannot be combined with them.',
      ...NEXT_STEP_DETAIL_HELP,
      ...FIRST_WRITE_BASIS_HELP,
      '    --clear-next-step false is the default and changes nothing.',
      '    --clear-terminal-marker true turns off a terminal marker an earlier',
      '    verb left, in the same write: a refine or start that did not converge',
      '    is not complete, so the Stop hook must not archive it (PC2b).',
      '    --require-open true (C109: the start resume), under the write lock,',
      '    refuses a workflow whose lifecycle ended (commit-complete or',
      '    close-complete; without a commit surface, summary-complete with the next',
      '    step commit or done), writing nothing, and turns off a terminal marker',
      '    a verb left mid-lifecycle in the write; a file without the marker is open.',
      '',
      '  snapshot --workflow-path <path> --host <host> --trigger pre-compact|stop',
      '           [--status-digest <hex>]',
      '    Update last_snapshot + append host_history snapshot entry. Used by hooks.',
      '',
      '  read --workflow-path <path>',
      '    Print the parsed frontmatter as JSON on stdout (informational).',
      '',
      ...(capabilityOn('dispatch_target')
        ? [
          '  dispatch-selection --workflow-path <path> (dispatch_target)',
          '    ADR-0067 Decision 4, item 5 — the dispatch the workflow records, as the',
          '    orchestrator\'s --expect-dispatch takes it: {macro, subtask, branch, verb,',
          '    profile, topic}, or {macro, subtask, branch} (its git_baseline branch)',
          '    for a workflow created before the record. Exit 1 when no macro',
          '    dispatched it.',
          '',
        ]
        : []),
      '  ensemble-pending --workflow-path <path> --phase <name>',
      '                   --ensemble-type <name> --run-id <id> [--started-at <iso>]',
      '                   [--host claude|codex]',
      '    ADR-0017 sub-4 — record a pending ensemble dispatch. Idempotent on run-id.',
      '    Under an autopilot run (Claude) held to the attempt mark (ADR-0068 Decision 5).',
      '',
      '  ensemble-commit --workflow-path <path> --run-id <id> --phase <name>',
      '                  --ensemble-type <name> --verdict <text> --summary <text>',
      '                  [--completed-at <iso>] [--codex-session-id <id>]',
      '                  [--cap <n>] [--host claude|codex] [--repo-root <path>]',
      '    ADR-0017 sub-4 — three-step atomic commit: pop pending → append result → prune.',
      '    Idempotent on run-id (second commit is a no-op for the results list).',
      '    A review type also closes its review attempt in the same write (C163 A1a):',
      '    failed (verdict-only), whatever the verdict, as it reads no run ledger.',
      '    A review whose run has a ledger (looked up from --repo-root, default the',
      '    working directory, and the workflow\'s own home) is refused: settle it',
      '    with peer-runner.mjs settle, which records how the run went.',
      '',
      '  review-attempts --workflow-path <path>',
      '    C163 A1a — print, as JSON, one outcome per review attempt (unknown while',
      '    open), the review results with no attempt (legacy, read unknown) and the',
      '    coverage (history_incomplete with its reasons). Read-only.',
      '',
      '  review-binding-accept --workflow-path <path> [--repo-root <checkout>] [--note-file <file>] [--include-extra <path>]...',
      '    C163 A2b — the owner accepts a change its reviews do not vouch for, for the',
      '    change as it is now; an edit makes it stale. Refused under an autopilot run.',
      '  review-binding-record --workflow-path <path> [--repo-root <checkout>]',
      '    C163 A2b — record the committed comparison of HEAD, keyed by it (Phase 7 does',
      '    after a last commit; this is for a commit an amend or a local rebase made).',
      '  review-compare-landed --repo-root <checkout> --commit <sha>',
      '      [--start <sha>] [--head <sha>] [--child-workflow <id>]',
      '    C163 A2b — print, as JSON, how what landed compares with what the child',
      '    workflow committed.',
      '  review-gate --workflow-path <path> [--repo-root <checkout>]',
      '    C163 A1b — print, as JSON, the review gate: the latest review outcome,',
      '    whether it holds a commit back (failed, degraded, unavailable, malformed,',
      '    unknown), the owner\'s acceptance and, when it names the latest attempt,',
      '    whether the checkout\'s working tree is still the accepted one. Read-only.',
      '',
      '  review-accept --workflow-path <path> --attempt-id <id> [--repo-root <checkout>]',
      '                [--note-file <file>] [--host claude|codex]',
      '    C163 A1b — the owner accepts the latest review attempt whose outcome holds',
      '    a commit back, for the working tree as it is now. A later review, or',
      '    another tree, makes the acceptance stale. Refused under an autopilot run.',
      '',
      '  review-attempt-supersede --workflow-path <path> --attempt-id <id>',
      '                           --superseded-by <id> [--host claude|codex]',
      '    C163 A1a — record an open review attempt superseded by another. Records',
      '    only: the pending row, if any, is left for its settle.',
      '',
      '  checkpoint-set --workflow-path <path> --host <host> --summary <text>',
      '    ADR-0017 sub-2 — set latest_checkpoint and append host_history checkpointed.',
      '',
      ...(capabilityOn('commit_surface')
        ? [
          '  direction-context --workflow-path <path>',
          "    ADR-0074 Decision 3, item 2 — print the latest decide note's binding",
          '    (workflow id, run id, note digest), the latest plan note, the latest',
          '    plan-verify attempt, and the direction approval and the within-direction',
          '    mark against them (absent, unreadable, not-current or current). Reads only.',
          '  direction-approve --workflow-path <path> --host <host> --direction-file <file>',
          '                    --shown-file <file> --context-file <context.json>',
          "    Record the owner's one answer to the direction and the plan outline shown",
          '    with it, bound to the decide result the context file (direction-context',
          '    output, read before asking) holds. Records only. Refused under an autopilot',
          '    run, with an owner gate pending, when the decide result or the approval',
          '    moved since the context was read, and over an unreadable record.',
          '  direction-mark --workflow-path <path> --host <host>',
          '                 --confidence HIGH|MEDIUM|NONE --context-file <context.json>',
          '    Record that the plan the context file holds stays within its approval, or',
          '    (NONE) withdraw a mark recorded for that plan and approval. Records only;',
          '    nothing with no approval recorded; the same judgment again writes nothing.',
          '    Refused when the plan, its plan-verify review, the approval or the mark',
          '    moved since the context was read. HIGH needs no',
          '    owner judgment pending and, outside a start lifecycle, the next step at HIGH.',
          '',
        ]
        : []),
      '  record-composed-file --workflow-path <path> --path <p> --op create|edit',
      '                       [--recorded-at <iso>]',
      '    ADR-0028 §Layer-2 — append a {path, phase: "compose", op, recorded_at}',
      '    entry to commit_manifest. Command-mode boundary: --workflow-path ""',
      '    no-ops and exits 0 (standalone invocation does not mutate).',
      '',
      '  record-refine-file --workflow-path <path> --path <p> --op create|edit',
      '                     [--recorded-at <iso>]',
      '    ADR-0028 §Layer-2 — append a {path, phase: "refine", op, recorded_at}',
      '    entry to commit_manifest. Command-mode boundary: --workflow-path ""',
      '    no-ops and exits 0 (standalone invocation does not mutate).',
      '',
      '  set-terminal --workflow-path <path> --host <host>',
      `               --terminal-phase ${[...terminalPhases()].join('|')}`,
      '               [--terminal-marker true|false] [--next-action <text>]',
      '               [--next-step-kind <kind> --next-step-confidence <c>',
      '                [--next-step-verb <verb>]]',
      '               [--event updated|resumed]',
      '    ADR-0017 sub-5 — atomic terminal-phase write (current_phase + terminal_marker).',
      '    Default --terminal-marker=true. The --next-step-* flags are as for append.',
      ...(capabilityOn('dispatch_target')
        ? ['    ADR-0063 D3 — --terminal-marker true exits 1 under an autopilot run:', '    a verb ends with finish-verb instead.']
        : []),
      '',
      '  finish-verb --workflow-path <path> --host <host> --next-action <text>',
      '              --next-step-kind verb|commit|owner-decision|done|verify',
      '              --next-step-confidence HIGH|MEDIUM|LOW [--next-step-verb <verb>]',
      '              [--owner-gate <gate> --owner-gate-anchor <label>',
      '               [--owner-gate-run-id <run id>]]',
      '              [--verify-request-file <path>]',
      '              [--next-step-detail-file <path> --next-step-detail-sha256 <hex>]',
      "    ADR-0063 D3 — a verb's final write: set-terminal summary-complete with",
      '    the terminal marker, plus the next step (commit_surface off: kind commit',
      '    means the owner publishes). --owner-gate needs --next-step-kind',
      '    owner-decision; it is recorded with the next step in one write and the',
      '    workflow stays open until the owner resolves it. A conflict gate',
      `    (${[...CONFLICT_OWNER_GATES].join(', ')}) records the run whose synthesis set it`,
      '    with --owner-gate-run-id (ADR-0067 Decision 8).',
      ...(capabilityOn('dispatch_target')
        ? ['    Under an autopilot run: the next step only, terminal marker unset, and', '    a pending peer ensemble is refused.']
        : []),
      '    --next-step-kind verify (ADR-0068 Decision 5) takes --verify-request-file,',
      '    JSON {checks: [{kind, args}], on_pass: {kind, verb?, confidence}, confidence},',
      '    and is refused unless the step runs in an autopilot run that offers',
      '    verification (AGENTIC_AUTOPILOT_VERIFY, AGENTIC_AUTOPILOT_STEP, and the',
      `    declaration ${VERIFY_DECLARATION_PATH} at that commit). Any other kind`,
      '    drops the last request and its results.',
      '',
      ...(capabilityOn('dispatch_target')
        ? [
          '  critique-cap-check --workflow-path <p> --host <h>',
          '                     [--next-step-kind <k> [--next-step-verb <v>] --next-step-confidence <c>',
          '                      | --request-file <path>] [--findings-file <path or empty>]',
          '                     [--settled-run-id <id> [--settled-verdict <v>] | --settled-run-id \'\'',
          '                      --settled-attempt-key <k> --settled-attempt-type <t> --no-run-reason <r>]',
          '    C176 — print {rounds, rounds_after, limit, at_cap, enforced, refusal}',
          '    for the critique run in progress; exit 1 under an autopilot run when',
          '    the next step (or the request\'s on_pass) would start another round at',
          '    the critique cap, with the message finish-verb would give. With',
          '    --findings-file (empty: the review ledger), ADR-0072 Decision 2 — a',
          '    commit or done at the cap is refused too while a CRITICAL, a',
          '    protected (recurring, peer-contested, veto) or an undeferred MAJOR',
          '    finding is open, or the findings cannot be read. Its report also',
          '    gives interactive: {state, rounds, limit, at_cap}, the interactive',
          '    critique count (ADR-0074 Decision 4, item 1; unreadable reads at_cap).',
          '',
          '  finish-verb ... [--critique-findings-file <path or empty>] [--settled-run-id <id or empty>]',
          '                [--staged-run-id <id or empty> [--staged-attempt-key <dir> --staged-attempt-type <type>]]',
          "    ADR-0072 groundwork — a critique's outcome input: the findings file the",
          '    runbook wrote ({"findings": [{id, severity, state, limit?, conflict?,',
          "    veto?, recurring?}]}, empty for none) and the run its finalize settled",
          '    (empty when none launched). Under an autopilot run finish-verb records',
          `    ${CRITIQUE_OUTCOME_KEY} in its write; refused for a verb other than critique.`,
          '  critique-outcome-check --workflow-path <p> --host <h> --findings-file <path or empty>',
          '                         [--findings-sha256 <the pinned digest, empty for no file>]',
          '                         --settled-run-id <id or empty>',
          '                         [--stage-dir <operation dir or empty>]',
          '                         [--settled-attempt-key <dir> --settled-attempt-type <type>]',
          '    (a no-run attempt: the key and type its settle derives its id from)',
          '    The same checks before settle, writing no workflow; prints what it would',
          '    record, and stages the input in the operation directory, where finish-verb',
          `    given --operation-dir reads it (${'critique-outcome-input.json'}).`,
          '  critique-outcome --workflow-path <p>',
          '    The outcome the workflow holds, whether it is current, and the ids an',
          '    earlier critique deferred (prior_deferred).',
          '',
        ]
        : []),
      // ADR-0074 Decision 4, item 1 — every persona.
      '  critique-cap-dispose --workflow-path <p> --host <h> --repo-root <checkout>',
      '                       (--settled-run-id <run id> | --attempt-id <id> | --attempt-key <dir> --attempt-type <type>)',
      '                       [--findings-file <path or empty>]',
      '    ADR-0074 Decision 4, item 1 — with continuation on, ADR-0072 Decision 2',
      '    on the critique attempt named, which must be the one listed last and',
      '    closed (the findings file, or with none the review ledger generation',
      '    it closed). Prints {disposition: off|below-cap|conflict|gate|deferred,',
      '    ...}: at the interactive cap gate sets critique-cap and deferred records',
      '    the known limits in critique_outcome (dispatch_target; with it off, in',
      '    the note alone); below it the round\'s outcome is recorded',
      '    (dispatch_target). Exit 1, nothing written: at the cap while a MAJOR',
      '    is still open, or on an attempt that reviewed nothing; on a stale,',
      '    open or unnamed attempt, another critique run or owner gate pending,',
      '    a verb other than critique, a checkout on another branch or not',
      '    holding the workflow, a findings file where the review ledger holds',
      '    the findings, or findings, a ledger or a count it cannot read;',
      '    refused under an autopilot run.',
      // ADR-0074 Decision 4, item 3 (B2).
      '  continue-claim --op take|release|open|abandon|status --workflow-path <p> --host <h> --repo-root <checkout>',
      '    [--transition <token> --expect-revision <n> --expect-digest <sha256>] [--claim-id <id>] [--outcome done|stopped|abandoned]',
      '    ADR-0074 Decision 4, item 3 — the continued-step budget and its claim.',
      '    take claims a continued step (the revision and publication digest the',
      '    check read); release ends it for its executor; open is the owner\'s new',
      '    budget after a stop; abandon ends a claim whose executor cannot be',
      '    judged; status reads. Prints the answer as JSON. Exit 0 when the step',
      '    goes on, 2 at a stop (held, budget reached, chain stopped, basis moved,',
      '    reconcile first, a release that ended no step done, off ...).',
      '  continue-check --host <h> --repo-root <checkout> --boundary <b> [--workflow-path <p>]',
      '              [--to <phase-id|end>] [--input-file <close result>]',
      '              [--advice-file <json: backgroundTask, needsConversation, checkout>] [--format json|text]',
      '    ADR-0074 Decision 5, items 1 and 2 — whether the chain continues past',
      '    the boundary (verb, start-phase, plan-approval, commit, close, archive,',
      '    close-done, land), writing nothing. Prints one JSON object (decision,',
      '    reason, transition, next command, session advice, revision, digest).',
      '    Exit 0 continue, 2 stop, 1 an error (no JSON).',
      '  continue-step --op plan --continue-dir <d> --host <h> [--format text|json]',
      '    W1a — the step the answer saved in <d>/answer.json leads to (stop,',
      '    dispatch, close, archive, done-parent), from its typed invocation,',
      '    never its text. Writes <d>/step.json (and <d>/args.json for a verb).',
      '    At a stop it prints the proposal\'s session lines from <d>/advice.json',
      '    when there is one, as session-advice does. Exit 0 go on, 2 stop.',
      '  continue-step --op begin --continue-dir <d> [--workflow-path <p>] --repo-root <checkout>',
      '                --boundary <b> [--to <t>] [--input-file <close result>] --host <h>',
      '    W1a — the boundary after a verb\'s last write: the check (the hint keys',
      '    of <d>/advice.json), saved as <d>/answer.json, its plan, and on a step',
      '    that goes on its claim taken and <d>/basis.json written, the basis the',
      '    step\'s first write compares. Prints the proposal\'s lines. Exit 0 go',
      '    on (enter with <d>), 4 go on with the basis in the command (close-done:',
      '    the macro\'s done; --input-file the close result, no --workflow-path),',
      '    2 stop (a claim refused included), 1 error.',
      '  continue-step --op basis --continue-dir <d> --workflow-path <p> --repo-root <checkout> --host <h> --transition <verb:<verb>|close>',
      '    W1a — the continued step\'s entry: <d>/basis.json checked against this',
      '    workflow, host, checkout and the claim held; prints "<revision> <digest>".',
      '  continue-step --op release --continue-dir <d> --repo-root <checkout> --host <h>',
      '                --outcome done|stopped [--workflow-path <p>]',
      '    W1a — the end of the continued step\'s claim (the basis file\'s id);',
      '    a claim no longer held is reported, never an error.',
      '  next-step-detail-check --next-step-kind <kind> --next-step-confidence <c>',
      '              [--next-step-verb <verb>] --next-step-detail-file <path>',
      "    ADR-0074 Decision 5, item 2 — read next-step.json (at most 16384 bytes,",
      '    exactly {"args": {...}, "rationale": text|null}) and hold it to the next',
      "    step the last write records, writing nothing; prints the sha256 of the",
      '    bytes read, which the write takes as --next-step-detail-sha256. A',
      '    finalize runs it before its first write.',
      '  verify-request-check --workflow-path <p> --host <h> --request-file <path>',
      '              --next-step-confidence HIGH|MEDIUM|LOW [--settling-run-id <id>]',
      '    Whether finish-verb --next-step-kind verify would take the request now,',
      '    writing nothing: the same checks, with the same messages. A finalize runs',
      '    it before its first write; --settling-run-id names the peer run it',
      '    settles first, whose pending entry is not counted.',
      '',
      '  verify-batch-start   --workflow-path <p> --host <h> --request-id <id> --input-file <json>',
      '  verify-batch-restart --workflow-path <p> --host <h> --request-id <id> --replaces <hex|none> --input-file <json>',
      '  verify-result        --workflow-path <p> --host <h> --request-id <id> --batch-id <id> --input-file <json>',
      '  verify-batch-end     --workflow-path <p> --host <h> --request-id <id> --batch-id <id> --input-file <json>',
      '  verify-pass          --workflow-path <p> --host <h> --request-id <id> --batch-id <id>',
      "    ADR-0068 Decision 5 — the driver's records of the pending request's",
      '    batches, under the workflow lock; an identical replay is a no-op',
      '    ({"unchanged":true}), a different record for the same batch or check is',
      '    refused. verify-batch-restart sets the request\'s whole record aside and',
      '    starts it again whole, only over the record --replaces names (the',
      '    results_digest verify-results prints). verify-pass sets the next step to',
      '    the request\'s on_pass.',
      '  verify-results --workflow-path <p> [--tree-digest <hex> | --current-tree true] [--format json|text]',
      '    The request, its previous answer and its batches (JSON), each check',
      '    marked evidence (historical) and, with --tree-digest, whether it applies,',
      '    and results_digest, the record a restart sets aside. --current-tree takes',
      '    the digest of the checkout it runs in, as the driver takes a batch\'s;',
      '    --format text prints a few lines instead, nothing when there is no request.',
      '  verify-capability',
      `    Print the capability marker (${VERIFY_RECORD_CAPABILITY}) a driver probes.`,
      '',
      ...(capabilityOn('dispatch_target')
        ? [
          `  autopilot-preflight [--workflow-path <path>] [--host <host>]${capabilityOn('commit_surface') ? ' [--surface verb|commit]' : ''}`,
          '    ADR-0063 D4 — print the autopilot rules when AGENTIC_AUTOPILOT names an',
          '    autopilot run on Claude, and nothing otherwise. With an owner gate set',
          '    on the workflow: exit 1 under autopilot; otherwise print the gate and',
          '    how the owner resolves it.',
        ]
        : [
          '  autopilot-preflight [--workflow-path <path>] [--host <host>]',
          "    A verb's Phase 0 check: one line when AGENTIC_AUTOPILOT names a run,",
          '    which is ignored here (dispatch_target off, ADR-0066 Decision 3); with',
          '    an owner gate set, the gate and how the owner resolves it. Exit 0.',
        ]),
      '',
      `  awaiting-owner-set --workflow-path <path> --host <host>`,
      `                     --gate ${[...VALID_WORKFLOW_OWNER_GATES].filter((g) => !DEDICATED_WRITER_OWNER_GATES.has(g)).join('|')}`,
      '                     (--pointer <repo-relative path#anchor> | --anchor <label>)',
      '                     [--since <YYYY-MM-DDTHH:MM:SSZ>] [--run-id <run id>]',
      '    ADR-0063 D6 — record the owner gate this workflow waits on. Default',
      "    --since is now. --anchor derives the pointer from the workflow's own",
      '    path. Exit 1 when a different gate is already set, for a gate whose',
      `    capability is off (settable here: ${[...settableOwnerGates()].join(', ')}), or`,
      `    for ${[...DEDICATED_WRITER_OWNER_GATES].join(', ')}, which only refine's own writer sets (ADR-0073).`,
      '    --run-id: a conflict gate names the run whose synthesis set it; a gate',
      '    set without one deletes it, and a re-set that names another run, or',
      '    none, retires the task file of the run it replaces (ADR-0067 Decision 8).',
      '',
      '  awaiting-owner-clear --workflow-path <path> --host <host> --gate <gate>',
      '                       [--next-step-kind <kind> --next-step-confidence <c>',
      '                        [--next-step-verb <verb>] | --clear-next-step true]',
      '                       [--next-action <text>] [--resolution <text>]',
      '                       [--next-step-detail-file <path> --next-step-detail-sha256 <hex>]',
      '                       [--expect-revision <n> --expect-digest <sha256>]',
      '    ADR-0063 D6 — clear the owner gate once the owner has decided, and',
      '    append an "Owner gate resolved" phase note, with the next step the',
      '    owner chose (or none, --clear-next-step true), the next action that',
      '    replaces the gate\'s, and the decision in words in the same write. Exit 1 when',
      `    the gate is not the one set, for ${[...DEDICATED_WRITER_OWNER_GATES].join(', ')} (only refine's own writer`,
      `    clears it, ADR-0073)${capabilityOn('dispatch_target') ? ', or under an autopilot run' : ''}. The run id goes with the`,
      '    gate, and the task file of that run is retired (ADR-0067 Decision 8).',
      '    [--grant-critique-rounds <n>] (C176, ADR-0074 Decision 4, item 1): on',
      '    critique-cap or peer-conflict, with a verb as the next step (refine),',
      ...(capabilityOn('dispatch_target')
        ? ['    raise the critique cap reached to the rounds counted plus n (the', '    autopilot cap, the interactive one, or both).']
        : ['    raise the interactive critique cap to the rounds counted plus n.']),
      '    Another round at or over the cap without it, and critique-cap cleared',
      '    with neither a round nor commit or done with a --resolution naming the',
      '    accepted findings, exit 1; a grant past 64 interactive rounds, exit 1.',
      '',
      '  consensus-task --workflow-path <path> --run-id <run id> [--host <host>]',
      '                 (--text <contested items> | --text-file <path>)',
      '    ADR-0067 Decision 8 — write the contested items of a conflict as the',
      "    workflow's consensus task file, <home>/consensus/<workflow id>.<run id>.md,",
      '    and print the runtime:consensus command the proposal selects, with the',
      "    file's absolute path. Exit 1 unless ensemble_results holds the run with",
      '    the verdict conflict.',
      '',
      '  critique-scope --workflow-path <path> --repo-root <path> [--profile <name>]',
      '    C120 — for a document deliverable, open the next critique in the',
      '    review ledger (<home>/reviews/<workflow id>.json) and print its scope',
      '    as JSON {recorded, ledger, generation, mode, reason, document, tree,',
      '    artifact, passages, targets, findings, round, rounds, limit}. mode is',
      '    scoped only after a full critique',
      '    and a recorded refine whose tree the checkout still holds; any doubt is',
      '    full, and a profile other than the default is partial. A deliverable',
      '    that is not a document, or a checkout it cannot read, records nothing.',
      '',
      '  critique-close --workflow-path <path> --repo-root <path> --ledger <id>',
      '                 --generation <n> --findings-file <path>',
      '    C120 — close the open critique with the synthesis\'s findings',
      '    ({"findings": [{id, severity, location, text, verdict, scope, defer,',
      '    veto, conflict}]}) and print the disposition {converged, carry,',
      '    left_open, recurring, round, deferred, deferral_refused, ...}. From',
      '    round 2 a MAJOR whose every reference carries defer (its known limit)',
      '    is deferred, unless recurring or flagged veto or conflict (C176).',
      '    Exit 1 when the ledger is not the one critique-scope named, or the',
      '    checkout no longer holds the tree it reviewed.',
      '',
      '  refine-record --workflow-path <path> --repo-root <path> --targets-file <path>',
      '    C120 — record the ledger findings a refine targeted and the tree it',
      '    left, before Refine-verify, and print verify {mode, reason}: scoped',
      '    only when the next critique would be. Records nothing without a',
      '    readable review ledger or a readable checkout on the workflow\'s branch.',
      '',
      '  refine-run --workflow-path <path> --action start|pass-open|pass-settle|end',
      '             [--run-id <id>] [--pass-id <id> --attempt-id <id>] [--recritique-only true|false]',
      '             [--converged true|false] [--state complete] [--host <host>]',
      '    ADR-0073 Decision 1 — the refine-run record. start opens a run or',
      '    resumes the open one and prints its id; pass-open and end name it',
      '    (--run-id). pass-open opens its next pass before the batch\'s',
      '    first edit (or returns the open one), refused while an owner gate is',
      '    pending or past the budget of 2 without the final-pass grant;',
      '    pass-settle settles a pass once, keyed on its id, with a closed',
      '    refine-verify attempt as evidence (--converged for a re-critique-only',
      '    pass); end --state complete ends the open run. Prints JSON; inert under',
      '    an autopilot run. An incomplete end and the grant are refine-cap\'s.',
      '',
      '  refine-batch --workflow-path <path> --action begin|row|present|decide|rollback',
      '               --pass-id <id> [--repo-root <path>] [--baseline git|agent-copy]',
      '               [--row-file <path>] [--table-file <path>] [--reject-file <path>]',
      '               [--abandon true|false] [--restored true|false]',
      '               [--kept-unreviewed-file <path>] [--host <host>]',
      '    ADR-0073 Decision 6 — the open pass\'s pending batch. begin takes its',
      '    baseline before the first edit; row records each row once applied',
      '    ({"id", "depends_on"} in --row-file; for git, the tree after it);',
      '    present records the table shown; decide records the rows rejected',
      '    (--reject-file, one id a line; none accepts) or an abandon, with the',
      '    count of batches rejected entirely, in one write; rollback undoes the',
      '    rejected rows (and those depending on them) by a three-way merge,',
      '    refusing with nothing written where an edit\'s owner cannot be proved,',
      '    or takes --restored true for an agent-copy baseline, and for a git',
      '    rollback that refused once the rows are restored by hand. A rerun completes',
      '    from the record. Prints JSON; inert under an autopilot run.',
      '',
      '  known-limits-write --workflow-path <path> --repo-root <checkout> --path <document>',
      '                     --request-file <path> [--host <host>]',
      '    ADR-0073 Decision 5 — one write of the document\'s closing Known limits',
      '    section: {"upsert": [entry], "remove": ["K-<n>"], "label": "<label>",',
      '    "limit_decision": "<ld-id>"} in --request-file. An entry adds a limit',
      '    under its key (finding:<id>, or a ledger finding {"id", "finding"}) or',
      '    updates one by id; ids K-<n> are never reused. limit_decision names the',
      '    pending refine-cap decision the write is made for, whose entries it',
      '    holds as decided. Recorded pending, written, then acknowledged; an',
      '    interrupted write is completed first from its record. Prints JSON;',
      '    inert under an autopilot run.',
      '  review-limits-propose --workflow-path <path> --proposal-file <path> [--host <host>]',
      '    ADR-0073 Decision 5 item 1 — record a refine-cap limit decision in the',
      '    review ledger before the section is written: {"ledger", "generation",',
      '    "run", "exit", "evidence_attempt", "pass", "items": [{"finding",',
      '    "path", "severity", "statement", "accepted"?}]}. Prints the decision',
      '    and each item\'s classification; refused whole otherwise. Inert under',
      '    an autopilot run.',
      '  review-limits-defer --workflow-path <path> --repo-root <checkout> --decision <ld-id>',
      '                      --op <kl-id> [--host <host>]',
      '    Apply the decision once known-limits-write <kl-id> wrote its entries.',
      '    A stale decision is withdrawn (exit 2) and names the ids to take out;',
      '    applied, a limit whose entry is gone or rewritten lapses (exit 2).',
      '  known-limits-reconcile --workflow-path <path> --repo-root <checkout> [--host <host>]',
      '                         [--ledger <id> --generation <n>]',
      '    Take out of each section the entries a refine-cap decision wrote whose',
      '    ledger finding a critique reopened or resolved, after completing an',
      '    interrupted write; a limit whose entry is gone or rewritten lapses.',
      '    Bound to the close that named --ledger and --generation. Prints JSON;',
      '    exits 1 on a failure or a lapse. Writes nothing under an autopilot',
      '    run, and exits 1 on the owner gate when an interactive limit is',
      '    outstanding.',
      '',
      '  known-limits-read --workflow-path <path> [--repo-root <checkout> --path <document>]',
      '    Read-only. The known-limits record, and the section the document holds.',
      '',
      '  known-limits-list --workflow-path <path> --repo-root <checkout>',
      '    Read-only (ADR-0073 Decision 5, item 6). The Known limits list a review',
      '    prompt carries: {v, complete, entries, problems}, each entry under a',
      '    qualified id (<path>#K-<n>, a code limit K-<n>); complete is false when',
      '    a source cannot be read or a limit awaits the reconcile.',
      '',
      '  known-limits-evidence --workflow-path <path> --repo-root <checkout> --run-id <id>',
      '                        --expected-file <path> [--precheck true|false]',
      '    Read-only (K-3). Whether the only change since the refine run\'s last',
      '    settled pass was reviewed is its recorded Known limits writes, proved',
      '    byte for byte, with {"limits": {"<path>": ["K-<n>", ...]}} the whole',
      '    artifact scope and its expected limits. Prints JSON {outcome: carried |',
      '    left | not-comparable | unavailable, ...}; exit 0 when carried, else 2.',
      '',
      ...(capabilityOn('commit_surface')
        ? [
          '  code-limits-write --workflow-path <path> --run-id <refine run id> --request-file <json>',
          '    ADR-0073 Decision 5, item 2 — the code limits record: {"upsert": [{key:',
          '    "finding:<id>", severity, statement, why, revisit, reopen?: "K-<n>"}],',
          '    "remove": ["K-<n>"]} in the refine run named, the latest and open; ids',
          '    K-<n> are never reused. Accepted entries come only from the clear of',
          '    the gate that accepted them. Inert under an autopilot run.',
          '  code-limits --workflow-path <path> [--format json|note|body]',
          '    Read-only: {v, state, record_v, entries, diagnostic} (entries null when',
          '    the record cannot be read); note and body print the rendered section,',
          '    and exit 1 on a record that cannot be read.',
          '  refine-commit-allow --workflow-path <path> --run-id <refine run id> --note-file <file>',
          '    ADR-0073 Decision 3, exit (c) — the owner\'s decision to commit after the',
          '    last ended refine run, ended incomplete; refused under an autopilot run.',
        ]
        : []),
      '  refine-run-status --workflow-path <path>',
      '    Read-only (ADR-0073 Decision 1). The refine-run record as JSON {state,',
      '    open_run, last_ended, runs}.',
      '  refine-cap --workflow-path <path> --run-id <refine run id> --action check|judge|clear|recurring',
      '      [--repo-root <checkout>] [--classification-file <json> --evidence-pass <pass id|none>] [--gate-id <rc-…>]',
      '      [--exit a|b|c] [--route decide|investigate|follow-up] [--follow-up-file <file>]',
      '      [--answer fix-now|defer] [--code-limits-file <json>] [--check-name <name>',
      '      --check-result passed|failed] [--handoff-file <file>] [--resolution-file <file>]',
      '    ADR-0073 Decision 3 — the refine-cap gate\'s own writer. check records a',
      '    required check on the working tree as it stands; judge, after a settled',
      '    pass (the classification of that pass\'s synthesis), completes the run,',
      '    says continue, or sets the gate (recurring-finding first); clear resolves',
      '    the pending refine-cap gate with the exit the owner picked, and recurring',
      '    answers recurring-finding inside the run, each on the classification the',
      '    gate stored. Inert (check, judge) under an autopilot run on Claude;',
      '    clear and recurring are refused under any autopilot run.',
      '  refine-hold --workflow-path <path> --run-id <id> --gate-id <rc-…> --to critique|commit|close [--note-file <file>]',
      '    ADR-0073 Decision 3, exit (c) — leave the follow-up hold once; commit is the',
      '    commit surface\'s; with no commit surface, close is a manual handoff (K-1).',
      '  refine-cap-status --workflow-path <path>',
      '    Read-only: the refine-cap record {state, run, gate, hold, resolved, checks}.',
      '  refine-classification-check --classification-file <path>',
      '    Read-only: check a pass\'s classification as judge reads it, and print its sha256.',
      '',
      '  lifecycle-critique-status --workflow-path <path> [--host <host>]',
      '    Read-only (ADR-0073 Decision 6, S12). Where the critique phase of a',
      '    start lifecycle stands, as JSON {stage, critique_phase, entries, ledger,',
      '    generation, ...}: stage enter, scope, review, reconcile or closed, or',
      '    not-lifecycle, autopilot, ended, owner-gate, refine-hold, refine-open,',
      '    other-critique.',
      '',
      '  review-status --workflow-path <path>',
      '    Read-only (C120). The review ledger as JSON {ledger, carry, recurring,',
      '    left_open, findings, ...}, or {ledger: false}.',
      '',
      '  ensemble-verdict --workflow-path <path> --run-id <run id>',
      '    Read-only (ADR-0067 Decision 8). Print the verdict ensemble_results',
      '    records for the run, an empty line when it records none.',
      '',
      '  consensus-proposal --workflow-path <path> [--host <host>]',
      "    Read-only (ADR-0067 Decision 8). Whether the workflow's conflict gate has",
      '    a current task file, and the runtime:consensus command it proposes, as',
      '    JSON {current, gate, run_id, task_file?, pointer?, command? | reason}.',
      '',
      '  archive --workflow-path <path> --host <host> --repo-root <path>',
      '          [--expect-revision <n> --expect-digest <sha256>]',
      '    ADR-0017 sub-5 — move workflow file from workflows/ to archive/.',
      '    Collision-safe (timestamp-suffix). Idempotent if source is already absent,',
      '    except with a basis given (ADR-0074 Decision 5, item 2), where a source',
      '    gone is refused (exit 11) and the archive prints {"archived_to", "basis_checked"}.',
      '',
      ...(capabilityOn('dispatch_target')
        ? [
          '  detach-archive --workflow-path <path> --host <host> --repo-root <path>',
          '    ADR-0019 PR-E — atomic mid-flight detach: write parent_detached:true +',
          '    terminal_marker:false, then archive. Invoked by orchestrator',
          '    /finalize·/abort step 2 when the child has NOT reached a terminal',
          '    commit. Does NOT fire parent writeback. Emits JSON:',
          '      {detached: true, to: <archive-path>, host} on success',
          '      {detached: false, reason: <string>} on archive no-op',
        ]
        : [
          '  (dispatch_target off — no detach-archive subcommand: the ADR-0019 PR-E',
          '   mid-flight detach exists only for orchestrator dispatch, which is',
          '   off here; ADR-0066 Decision 3.)',
        ]),
      '',
      '  diagnose-redundancy --repo-root <path> [--base-branch <ref>]',
      '    ADR-0020 §Sub-decision 7 — probe the current branch for evidence of work',
      '    overlapping the user request (commits ahead of merge-base, open PRs). Invoked',
      `    by ${commandPrefix()}start Phase 0 BEFORE bootstrap. Default --base-branch=origin/main.`,
      '    Emits JSON: { status: "no-redundancy" | "redundancy", scanned: {...},',
      '    evidence: {kind, ref} | null, recommended_action: "archive" | null }. Caller',
      '    surfaces evidence; user decides proceed/abort. Never auto-archives.',
      '',
      '  check-clean-baseline --repo-root <path> [--accept-current-tree true|false]',
      '    ADR-0028 §Layer-1 — Phase 0 clean-baseline gate. Runs `git status',
      '    --porcelain=v1` and classifies the tree as clean / dirty / accepted',
      '    (excluding .agentic-plugins/state/** workflow storage). Bash callers also',
      '    honor ACCEPT_CURRENT_TREE=1 in the environment for the same bypass. Emits',
      '    JSON: { status, categories: {modified, staged, untracked}, git_present }.',
      '',
      ...(capabilityOn('dispatch_target')
        ? [
          '  set-parent-writeback-marker --workflow-path <path> --host <host> --at <iso>',
          '    ADR-0028 §P10 (PR3 M3) — the write-ahead marker the Phase 7 driver sets',
          '    BEFORE writebackParent fires: a record that P10 tried.',
          '',
          '  clear-parent-writeback-marker --workflow-path <path> --host <host>',
          '    ADR-0028 §P10 (PR3 M3) — clear the marker on writeback failure.',
          '    Idempotent: missing marker is a no-op.',
        ]
        : [
          '  (dispatch_target off — no set/clear-parent-writeback-marker subcommands:',
          '   the ADR-0028 §P10 write-ahead marker exists only for parent',
          '   writeback, which is off here; ADR-0066 Decision 3.)',
        ]),
      '',
      '  stop-archive --workflow-path <path> --host <host> --repo-root <path>',
      '               [--head-sha <sha>] [--head-subject <text>] [--status-digest <hex>]',
      '    Wraps runStopArchive with explicit head info so the A3 head_moved gate',
      '    is evaluated against an explicitly-supplied SHA rather than the',
      '    current-process git HEAD. With dispatch_target on, orchestrator',
      '    /finalize·/abort step 2 invokes it when the child HAS reached a terminal',
      '    commit (probing the child branch HEAD and passing it as --head-sha).',
      '    Emits the runStopArchive return as JSON:',
      '      {archived: true, to: <archive-path>} on archive success',
      '      {archived: false, reason: <reason>, gateFailures?: [...]} otherwise',
      '',
      '  hold-capability',
      '    Read-only (ADR-0068 Decision 2, item 9). Print the hold-aware persona\'s',
      '    capability token and the holds protocol it reads, as JSON.',
      '',
      '  content-digest --workflow-path <p>',
      '    Read-only (ADR-0068 Decision 2, item 7). Print the digest of the',
      '    workflow without the fields a snapshot writes, as JSON.',
      '',
      '  Persona operations (ADR-0068 Decision 2, item 7; N4): create, append,',
      '  set-terminal and finish-verb take [--operation-dir <absolute dir>], the',
      '  command\'s operation directory. create [--operation-kind <kind>, default',
      '  verb] and append --open-operation <kind> open the operation there;',
      '  append --close-operation true, set-terminal and finish-verb close it.',
      '  operation --workflow-path <p> --host <host> --operation-dir <dir>',
      '  (--open-operation <kind> | --close-operation true) opens or closes it with',
      '  a write of the entry alone (peer-now). append --once-operation <kind> is',
      '  a command whose one write it is (the resume marker), as an archive is.',
      '  Only a macro\'s child has operations: on any other workflow, and with no',
      '  directory, the write is as before.',
      '',
      '  state-root --repo-root <checkout>',
      '    Read-only (ADR-0067 Decision 6). Print the default state root, the read',
      '    set, the shared-creation switch, where a record would be created (or why',
      '    not), and in the main checkout the attestation checks, as JSON.',
      '',
      '  shared-creation --repo-root <main checkout> --enable --versions <json>',
      '  shared-creation --repo-root <checkout> --disable',
      '    The operator cutover switch (ADR-0067 Decision 4, items 4 and 5;',
      '    docs/runbooks/state-root-cutover.md). --enable runs the main-checkout',
      '    checks, appends the inventory to the cutover manifest and turns shared',
      '    creation on; --disable (rollback) is refused once lanes have run.',
      '',
      ...TMPDIR_HELP,
      'Text files (ADR-0059 amendment (j)): --original-request, --next-action,',
      '--phase-note, --summary, --resolution and --workflow-id each have a',
      '--<name>-file <path> twin, read as UTF-8 with one trailing newline removed (an empty value, a NUL',
      'byte and standard input are refused; the file is kept). Pass one form or the',
      'other. A runbook passes text an agent wrote this way, never on a command',
      'line; the inline form is for programs.',
      '',
      'Verbs: investigate, frame, decide, compose, critique, refine.',
      'Hosts: claude, codex.',
      'Workflow types: verb-chain, start.',
      '',
    ].join('\n'),
  );
}

// ADR-0074 Decision 5, item 2 (C1) — the help the writes that publish a next
// step, and the writes that compare a first write's basis, share.
const NEXT_STEP_DETAIL_HELP = Object.freeze([
  '    [--next-step-detail-file <path> --next-step-detail-sha256 <hex>]',
  "    (ADR-0074 Decision 5, item 2): the next step's arguments, next-step.json,",
  '    checked first by next-step-detail-check, whose digest the write is given',
  '    with the file. A next step written here records its detail: a verb or',
  '    done from the file only, any other kind with no arguments.',
]);
const FIRST_WRITE_BASIS_HELP = Object.freeze([
  '    [--expect-revision <n> --expect-digest <sha256>] (ADR-0074 Decision 5,',
  "    item 2): a continued step's first write compares the revision and",
  '    publication digest its check read, under the lock, before anything',
  '    changes; moved is refused with nothing written (exit 11, JSON',
  '    {"refused": "basis-moved", ...} on standard output). Given them, the',
  '    write prints one JSON line with "basis_checked": true.',
]);

async function cliMain(argv) {
  const [subcommand, ...rest] = argv;
  if (!subcommand || subcommand === '-h' || subcommand === '--help') {
    cliPrintHelp();
    return 0;
  }

  let flags;
  try {
    // ADR-0059 Decision 9 — a tmpdir subcommand refuses a flag it does not
    // take, a repeated one (the parser keeps the last) and an empty --name=,
    // on the raw words: before the parser, and before a text file is read.
    const tmpdirProblem = tmpdirArgProblem(subcommand, rest);
    if (tmpdirProblem !== null) throw new Error(tmpdirProblem);
    const { rest: valued, presence } = cliPresenceFlags(subcommand, rest);
    flags = { ...cliParseFlags(valued), ...presence };
  } catch (err) {
    process.stderr.write(`state.mjs: ${err.message}\n`);
    return 2;
  }
  // ADR-0059 amendment (j) — the text files, read before any subcommand runs
  // (and before --repo-root changes where the command acts, so a relative path
  // names a file where the caller is).
  try {
    flags = cliResolveTextFiles(flags);
  } catch (err) {
    process.stderr.write(`state.mjs ${subcommand}: ${err.message}\n`);
    return 1;
  }

  // ADR-0067 Decision 1(a) — a subcommand given --repo-root acts in that
  // checkout: its writes judge it (the write guard's read set, the handoff
  // slot), not this process's working directory.
  if (typeof flags['repo-root'] === 'string' && flags['repo-root'] !== '') {
    return runInCommandDirectory(flags['repo-root'], () => cliRun(subcommand, flags));
  }
  return cliRun(subcommand, flags);
}

async function cliRun(subcommand, flags) {
  try {
    switch (subcommand) {
      case 'find-active': {
        cliRequire(flags, ['repo-root']);
        // ADR-0018 §sub-2 — `--branch` overrides the auto-probe so
        // callers (tests, scripts that already know the branch) skip
        // the `git branch --show-current` shell-out.
        const path =
          'branch' in flags
            ? await findActiveWorkflowByBranch(flags['repo-root'], flags.branch)
            : await findActiveWorkflow(flags['repo-root']);
        if (path) process.stdout.write(`${path}\n`);
        return 0;
      }

      // ADR-0067 Decision 4, item 2 — resume's `archive <id>` resolver: the
      // workflow file in the checkout's read set; exit 3 when no root holds
      // it, an error (exit 1) when two files do.
      case 'resolve-workflow': {
        cliRequire(flags, ['repo-root', 'workflow-id']);
        const path = await resolveWorkflowById(flags['repo-root'], flags['workflow-id']);
        if (!path) {
          process.stderr.write(
            `state.mjs: no workflow ${JSON.stringify(flags['workflow-id'])} in the ${personaName()} workflows homes ` +
              `of the read set of ${flags['repo-root']}\n`,
          );
          return 3;
        }
        process.stdout.write(`${path}\n`);
        return 0;
      }

      // ADR-0067 Decision 1(a) — every workflow file in the workflows homes of
      // the checkout's read set, one per line, the default state root's first.
      case 'list-workflows': {
        cliRequire(flags, ['repo-root']);
        assertAbsoluteRepoRoot(flags['repo-root'], '--repo-root');
        for (const file of await listWorkflowFiles(flags['repo-root'])) process.stdout.write(`${file}\n`);
        return 0;
      }

      case 'create': {
        cliRequire(flags, ['repo-root', 'verb', 'host', 'git-baseline-branch', 'git-baseline-head']);
        // With dispatch_target off, fail loud on parent-linkage flags instead
        // of silently ignoring them: a dispatcher exporting the
        // AGENTIC_PARENT_WORKFLOW contract at this persona is misconfigured
        // (it is no orchestrator dispatch target, ADR-0066 Decision 3), and a
        // silently-unlinked workflow would mask that bug.
        if (!capabilityOn('dispatch_target') && (flags['parent-workflow'] !== undefined || flags['originating-subtask'] !== undefined)) {
          throw new Error(
            `${personaName()} state.mjs create does not accept --parent-workflow/--originating-subtask: ` +
              `${personaName()} is no orchestrator dispatch target (dispatch_target off, ADR-0066 Decision 3)`,
          );
        }
        // ADR-0067 Decision 3's macro path, refused the same way.
        if (!capabilityOn('dispatch_target') && flags['dispatch-selection'] !== undefined) {
          throw new Error(
            `${personaName()} state.mjs create does not accept --dispatch-selection: ` +
              `${personaName()} is no orchestrator dispatch target (dispatch_target off, ADR-0066 Decision 3)`,
          );
        }
        if (!capabilityOn('dispatch_target') && flags['parent-workflow-path'] !== undefined) {
          throw new Error(
            `${personaName()} state.mjs create does not accept --parent-workflow-path: ` +
              `${personaName()} is no orchestrator dispatch target (dispatch_target off, ADR-0066 Decision 3)`,
          );
        }
        // The persona is canonical: another persona's --persona landing in
        // this persona's state home would cross persona boundaries silently
        // (read-side stays tolerant for fixtures).
        if (flags.persona !== undefined && flags.persona !== personaName()) {
          throw new Error(
            `${personaName()} state.mjs create only writes persona '${personaName()}' (got '${flags.persona}')`,
          );
        }
        const result = await createWorkflow({
          repoRoot: flags['repo-root'],
          verb: flags.verb,
          host: flags.host,
          persona: flags.persona ?? personaName(),
          profile: flags.profile ?? '',
          originalRequest: flags['original-request'] ?? '',
          gitBaseline: {
            branch: flags['git-baseline-branch'],
            head: flags['git-baseline-head'],
            status_digest: flags['status-digest'] ?? '',
          },
          currentPhase: flags['current-phase'] ?? 'phase-0',
          nextAction: flags['next-action'] ?? '',
          bodyTitle: flags['body-title'],
          // ADR-0019 §3 — dispatch_target's parent linkage (refused above
          // when it is off).
          parentWorkflow: flags['parent-workflow'],
          originatingSubtask: flags['originating-subtask'],
          parentWorkflowPath: flags['parent-workflow-path'],
          // ADR-0067 Decision 4, item 5 — JSON, as the dispatcher exports it.
          dispatchSelection: cliDispatchSelection(flags['dispatch-selection']),
          // ADR-0020 PR 2 — workflow-shape discriminator. Omitting the
          // flag defaults to 'verb-chain' inside createWorkflowUnderLock;
          // the persona's `start` macro passes 'start'. cliParseFlags
          // can only collect string values, so the enum gate fires inside
          // createWorkflowUnderLock for invalid values.
          workflowType: flags['workflow-type'],
          // ADR-0068 Decision 2 (N4) — the bootstrap opens the command's
          // operation when it creates a macro's child.
          operationDir: flags['operation-dir'],
          operationKind: flags['operation-kind'],
        });
        process.stdout.write(`${result.filePath}\n`);
        return 0;
      }

      case 'append': {
        cliRequire(flags, ['workflow-path', 'host']);
        const appended = await appendPhase({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          verb: flags.verb,
          profile: flags.profile,
          phaseLabel: flags['phase-label'],
          phaseNote: flags['phase-note'],
          currentPhase: flags['current-phase'],
          nextAction: flags['next-action'],
          nextStep: cliNextStep(flags),
          clearNextStep: cliBoolean(flags, 'clear-next-step', false),
          clearTerminalMarker: cliBoolean(flags, 'clear-terminal-marker', false),
          // C109 — the start resume's: a lifecycle that ended is refused.
          requireOpen: cliBoolean(flags, 'require-open', false),
          event: flags.event ?? 'resumed',
          // ADR-0068 Decision 2 (N4).
          operationDir: flags['operation-dir'],
          openOperation: flags['open-operation'],
          closeOperation: cliBoolean(flags, 'close-operation', false),
          // N4 — a command whose one write this is (the resume marker).
          childOperation: flags['once-operation'] === undefined ? undefined : { point: 'once', kind: flags['once-operation'] },
          // ADR-0074 Decision 5, item 2 (C1) — a next step written here
          // carries its detail; a continued verb's Phase 0 compares the basis.
          recordDetail: cliNextStep(flags) !== undefined,
          nextStepDetail: cliNextStepDetail(flags),
          basis: cliFirstWriteBasis(flags),
        });
        cliWrittenPath(flags, appended);
        return 0;
      }

      case 'operation': {
        cliRequire(flags, ['workflow-path', 'host', 'operation-dir']);
        const result = await bookkeepOperation({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          operationDir: flags['operation-dir'],
          openOperation: flags['open-operation'],
          closeOperation: cliBoolean(flags, 'close-operation', false),
        });
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return 0;
      }

      case 'snapshot': {
        cliRequire(flags, ['workflow-path', 'host', 'trigger']);
        await snapshot({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          trigger: flags.trigger,
          statusDigest: flags['status-digest'],
        });
        process.stdout.write(`${flags['workflow-path']}\n`);
        return 0;
      }

      case 'dispatch-selection': {
        // ADR-0067 Decision 4, item 5 — the dispatch this workflow records, as
        // the orchestrator's --expect-dispatch takes it. Exit 1 when the
        // workflow was not dispatched by a macro.
        if (!capabilityOn('dispatch_target')) return unknownSubcommand(subcommand);
        cliRequire(flags, ['workflow-path']);
        const { frontmatter } = await readWorkflow(flags['workflow-path']);
        const { dispatchExpectation } = await import('./parent-writeback.mjs');
        const expectation = dispatchExpectation(frontmatter);
        if (expectation === null) {
          process.stderr.write(`${flags['workflow-path']} was not dispatched by an orchestrator macro (no parent linkage).\n`);
          return 1;
        }
        process.stdout.write(`${JSON.stringify(expectation)}\n`);
        return 0;
      }

      case 'read': {
        cliRequire(flags, ['workflow-path']);
        const { frontmatter, body } = await readWorkflow(flags['workflow-path']);
        // ADR-0028 §Forward-compat (PR5) — Symbol-keyed unknown additive
        // keys are invisible to JSON.stringify. The CLI `read` output is a
        // diagnostic projection (not a canonical round-trip artifact;
        // round-trip MUST go through parseWorkflowFile + assembleWorkflowFile
        // to preserve the Symbol carrier). Surface the carrier under an
        // underscored sibling key so an operator inspecting the JSON sees
        // future-minor unknowns without having to import the Symbol.
        const unknowns = frontmatter[FORWARD_COMPAT_UNKNOWNS];
        const projection = Array.isArray(unknowns) && unknowns.length > 0
          ? { ...frontmatter, _forward_compat_unknowns: unknowns }
          : { ...frontmatter };
        // ADR-0074 Decision 7, item 2 — the continuation records as a reader
        // sees them, beside the raw keys, once any of them is present.
        if (PERSONA_CONTINUATION_KEYS.some((k) => Object.hasOwn(frontmatter, k))) {
          projection._continuation = continuationProjection(frontmatter, body);
        }
        process.stdout.write(`${JSON.stringify(projection, null, 2)}\n`);
        return 0;
      }

      // ADR-0017 schema 1.1 subcommands ------------------------------

      case 'ensemble-pending': {
        cliRequire(flags, ['workflow-path', 'phase', 'ensemble-type', 'run-id']);
        if (flags.host !== undefined) validateHost(flags.host);
        await recordPendingEnsemble({
          workflowPath: flags['workflow-path'],
          phase: flags.phase,
          ensemble_type: flags['ensemble-type'],
          run_id: flags['run-id'],
          started_at: flags['started-at'],
          host: flags.host,
        });
        process.stdout.write(`${flags['workflow-path']}\n`);
        return 0;
      }

      case 'ensemble-commit': {
        cliRequire(flags, [
          'workflow-path', 'run-id', 'phase', 'ensemble-type', 'verdict', 'summary',
        ]);
        const cap = flags.cap !== undefined
          ? Number.parseInt(flags.cap, 10)
          : ENSEMBLE_RESULTS_RETENTION_CAP;
        if (!Number.isInteger(cap) || cap < 0) {
          throw new Error(`--cap must be a non-negative integer (got ${flags.cap})`);
        }
        if (flags.host !== undefined) validateHost(flags.host);
        // C163 A1a — a review whose run has a ledger is settled from it, never
        // by hand: the verdict-only close below would hide the outcome the
        // ledger shows (a completed review's concerns, a peer not found), and
        // the first outcome is kept. Refused before any write; a lookup that
        // fails refuses too.
        if (isReviewType(flags['ensemble-type'])) {
          const { peerRunLedgerFound } = await import('./peer-runner.mjs');
          let found;
          try {
            found = await peerRunLedgerFound({ repoRoot: flags['repo-root'] ?? process.cwd(), runId: flags['run-id'], workflowPath: flags['workflow-path'] });
          } catch (err) {
            throw new Error(`ensemble-commit: could not tell whether run ${flags['run-id']} has a run ledger (${err.message}); nothing was written. Settle it with peer-runner.mjs settle.`);
          }
          if (found) {
            throw new Error(
              `ensemble-commit: run ${flags['run-id']} has a run ledger, so its review is settled from it: ` +
                `peer-runner.mjs settle --repo-root <the repository root> --workflow-path ${flags['workflow-path']} ` +
                `--host <claude|codex> --phase ${flags.phase} --run-id ${flags['run-id']} --verdict <the synthesis verdict> ` +
                '--summary-file <a file holding the summary> records how the run went (it refuses a live run until it ends ' +
                'or is shown abandoned). A hand commit reads no ledger, and its verdict-only close would hide that outcome; ' +
                'nothing was written.',
            );
          }
        }
        await commitEnsemble({
          workflowPath: flags['workflow-path'],
          run_id: flags['run-id'],
          phase: flags.phase,
          ensemble_type: flags['ensemble-type'],
          verdict: flags.verdict,
          summary: flags.summary,
          completed_at: flags['completed-at'],
          codex_session_id: flags['codex-session-id'] ?? null,
          cap,
          host: flags.host,
          // C163 A1a — a run with no ledger (refused above otherwise): its
          // verdict is no evidence of how the run went, so a review's attempt
          // closes `failed` (`verdict-only`) whatever the verdict says, never
          // `passed`, and is never left open for good (a later settle finds
          // the result row and records nothing more).
          review: VERDICT_ONLY_REVIEW,
        });
        process.stdout.write(`${flags['workflow-path']}\n`);
        return 0;
      }

      case 'review-attempts': {
        cliRequire(flags, ['workflow-path']);
        const { frontmatter } = parseWorkflowFile(await readFile(flags['workflow-path'], 'utf8'));
        process.stdout.write(`${JSON.stringify(projectReviewOutcomes(frontmatter, { cap: ENSEMBLE_RESULTS_RETENTION_CAP }))}\n`);
        return 0;
      }

      case 'review-gate': {
        cliRequire(flags, ['workflow-path']);
        const repoRoot = flags['repo-root'] ?? process.cwd();
        const out = await reviewGateCheck({ workflowPath: flags['workflow-path'], repoRoot });
        process.stdout.write(`${JSON.stringify(out)}\n`);
        return 0;
      }

      case 'review-binding-accept': {
        cliRequire(flags, ['workflow-path']);
        if (flags.host !== undefined) validateHost(flags.host);
        let note;
        if (flags['note-file'] !== undefined) note = (await readFile(flags['note-file'], 'utf8')).trim();
        const out = await acceptReviewBinding({
          workflowPath: flags['workflow-path'],
          repoRoot: flags['repo-root'] ?? process.cwd(),
          note,
          argument: flags['landing-branch'] ?? null,
          extras: flags['include-extra'] ?? [],
          host: flags.host,
        });
        process.stdout.write(`${JSON.stringify({ ok: true, ...out })}\n`);
        return 0;
      }

      case 'review-binding-record': {
        cliRequire(flags, ['workflow-path']);
        if (flags.host !== undefined) validateHost(flags.host);
        const out = await recordCommittedComparison({
          workflowPath: flags['workflow-path'],
          repoRoot: flags['repo-root'] ?? process.cwd(),
          argument: flags['landing-branch'] ?? null,
          host: flags.host,
        });
        process.stdout.write(`${JSON.stringify({ ok: out.recorded, ...out })}\n`);
        return out.recorded ? 0 : 1;
      }

      case 'review-compare-landed': {
        // The landed comparison, for the orchestrator's completion path
        // (ADR-0069 Decision 2): JSON on stdout, read-only.
        // --integration-branch reads no ref: it is the branch a recorded
        // ancestor's record must name, when the head has no record of its own
        // (ADR-0069 Decision 2 § A landing carried forward).
        cliRequire(flags, ['repo-root', 'commit']);
        const out = compareLanded({
          repoRoot: flags['repo-root'],
          start: flags.start ?? null,
          commit: flags.commit,
          head: flags.head ?? null,
          childWorkflowId: flags['child-workflow'] ?? null,
          branch: flags['integration-branch'] ?? null,
          parse: parseWorkflowFile,
        });
        process.stdout.write(`${JSON.stringify(out)}\n`);
        return 0;
      }

      case 'review-accept': {
        cliRequire(flags, ['workflow-path', 'attempt-id']);
        if (flags.host !== undefined) validateHost(flags.host);
        let note;
        if (flags['note-file'] !== undefined) note = (await readFile(flags['note-file'], 'utf8')).trim();
        const out = await acceptReviewAttempt({
          workflowPath: flags['workflow-path'],
          repoRoot: flags['repo-root'] ?? process.cwd(),
          attemptId: flags['attempt-id'],
          note,
          host: flags.host,
        });
        process.stdout.write(`${JSON.stringify({ ok: true, ...out })}\n`);
        return 0;
      }

      case 'review-attempt-supersede': {
        cliRequire(flags, ['workflow-path', 'attempt-id', 'superseded-by']);
        if (flags.host !== undefined) validateHost(flags.host);
        const out = await supersedeReviewAttempt({
          workflowPath: flags['workflow-path'],
          attemptId: flags['attempt-id'],
          supersededBy: flags['superseded-by'],
          host: flags.host,
        });
        process.stdout.write(`${JSON.stringify({ ok: true, changed: out.changed, outcome: out.kept?.outcome ?? 'superseded' })}\n`);
        return 0;
      }

      case 'checkpoint-set': {
        cliRequire(flags, ['workflow-path', 'host', 'summary']);
        await setCheckpoint({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          summary: flags.summary,
        });
        process.stdout.write(`${flags['workflow-path']}\n`);
        return 0;
      }

      // ADR-0074 Decision 3, item 2 — the direction records (engineer's,
      // commit_surface): the context a runbook reads before it asks the owner
      // or judges a plan, the owner's approval and the plan's mark.
      case 'direction-context': {
        cliRequire(flags, ['workflow-path']);
        process.stdout.write(`${JSON.stringify(await directionContext({ workflowPath: flags['workflow-path'] }))}\n`);
        return 0;
      }

      case 'direction-approve': {
        cliRequire(flags, ['workflow-path', 'host', 'direction-file', 'shown-file', 'context-file']);
        const result = await directionApprove({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          direction: readTextArgumentFile(flags['direction-file'], '--direction-file'),
          shown: readTextArgumentFile(flags['shown-file'], '--shown-file'),
          context: readDirectionContextFile(flags['context-file'], '--context-file'),
        });
        process.stdout.write(`${JSON.stringify({ written: result.written, approval_id: result.approval.id, direction: result.approval.direction })}\n`);
        return 0;
      }

      case 'direction-mark': {
        cliRequire(flags, ['workflow-path', 'host', 'confidence', 'context-file']);
        const result = await directionMark({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          confidence: flags.confidence,
          context: readDirectionContextFile(flags['context-file'], '--context-file'),
        });
        process.stdout.write(`${JSON.stringify(result.mark ? { written: result.written, confidence: result.mark.confidence, approval_id: result.mark.approval_id, ...(result.reason ? { reason: result.reason } : {}) } : { written: result.written, reason: result.reason })}\n`);
        return 0;
      }

      // ADR-0028 §Layer-2 — commit_manifest record subcommands (T3b).
      // Command-mode boundary: --workflow-path "" → no-op exit 0 (the
      // helper short-circuits). The flag MUST be present (cliRequire
      // checks key presence in flags, not non-empty value) so a caller
      // that forgets the flag entirely fails loudly — silent no-op on
      // missing flag would hide broken callers (Codex peer review G1).
      case 'record-composed-file': {
        cliRequire(flags, ['workflow-path', 'path', 'op']);
        const result = await recordComposedFile({
          workflowPath: flags['workflow-path'],
          path: flags.path,
          op: flags.op,
          recorded_at: flags['recorded-at'],
          host: flags.host,
        });
        if (!result.skipped) {
          process.stdout.write(`${flags['workflow-path']}\n`);
        }
        return 0;
      }

      case 'record-refine-file': {
        cliRequire(flags, ['workflow-path', 'path', 'op']);
        const result = await recordRefineFile({
          workflowPath: flags['workflow-path'],
          path: flags.path,
          op: flags.op,
          recorded_at: flags['recorded-at'],
          host: flags.host,
        });
        if (!result.skipped) {
          process.stdout.write(`${flags['workflow-path']}\n`);
        }
        return 0;
      }

      // dispatch_target — the ADR-0028 §P10 write-ahead marker; an unknown
      // subcommand when the capability is off.
      case 'set-parent-writeback-marker': {
        if (!capabilityOn('dispatch_target')) return unknownSubcommand(subcommand);
        cliRequire(flags, ['workflow-path', 'host', 'at']);
        await setParentWritebackMarker({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          at: flags.at,
        });
        process.stdout.write(`${flags['workflow-path']}\n`);
        return 0;
      }

      case 'clear-parent-writeback-marker': {
        if (!capabilityOn('dispatch_target')) return unknownSubcommand(subcommand);
        cliRequire(flags, ['workflow-path', 'host']);
        await clearParentWritebackMarker({
          workflowPath: flags['workflow-path'],
          host: flags.host,
        });
        process.stdout.write(`${flags['workflow-path']}\n`);
        return 0;
      }

      case 'set-terminal': {
        cliRequire(flags, ['workflow-path', 'host', 'terminal-phase']);
        // Strict --terminal-marker parsing (Codex review MINOR — typos
        // like `--terminal-marker tru` previously fell through to false
        // silently, masking a misconfigured auto-archive gate).
        const tm = flags['terminal-marker'];
        let terminalMarker;
        if (tm === undefined) {
          terminalMarker = true;
        } else if (tm === 'true') {
          terminalMarker = true;
        } else if (tm === 'false') {
          terminalMarker = false;
        } else {
          throw new Error(
            `--terminal-marker must be 'true' or 'false' (got '${tm}')`,
          );
        }
        // ADR-0063 D3 — under autopilot a verb ends with finish-verb, and only
        // the commit surface sets the terminal marker.
        if (terminalMarker && autopilotMode({ env: process.env, host: flags.host }).active) {
          throw new Error(
            `refused under autopilot (AGENTIC_AUTOPILOT=${process.env.AGENTIC_AUTOPILOT}): ` +
              `a verb ends with finish-verb, and only ${commandPrefix()}commit sets the terminal marker (ADR-0063 D3)`,
          );
        }
        await setTerminal({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          terminalPhase: flags['terminal-phase'],
          terminalMarker,
          nextAction: flags['next-action'],
          nextStep: cliNextStep(flags),
          // ADR-0074 Decision 5, item 2 (C1) — a next step written here gets
          // its detail, as at every writer of one.
          recordDetail: cliNextStep(flags) !== undefined,
          nextStepDetail: cliNextStepDetail(flags),
          event: flags.event ?? 'updated',
          // ADR-0031 amendment / ADR-0043 — this CLI case is the persona's
          // production completion entry point (verb Phase 2 finalize + the
          // start macro's terminal step); fire the sidecar.
          emitHandoff: true,
          // ADR-0068 Decision 2 (N4) — a terminal write is its command's last.
          operationDir: flags['operation-dir'],
        });
        process.stdout.write(`${flags['workflow-path']}\n`);
        return 0;
      }

      // ADR-0063 D6 — owner gates. Both refuse with exit 1: set when a
      // different gate is already set or the gate's capability is off; clear
      // when the gate named is not the one set.
      case 'awaiting-owner-set': {
        cliRequire(flags, ['workflow-path', 'host', 'gate']);
        if (!('pointer' in flags) && !('anchor' in flags)) {
          throw new Error('Missing required flags: --pointer or --anchor');
        }
        const set = await setAwaitingOwner({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          gate: flags.gate,
          pointer: flags.pointer,
          anchor: flags.anchor,
          since: flags.since,
          runId: flags['run-id'],
        });
        if (set.retired.warning) process.stderr.write(`warning: ${set.retired.warning}\n`);
        process.stdout.write(`${flags['workflow-path']}\n`);
        return 0;
      }

      case 'awaiting-owner-clear': {
        cliRequire(flags, ['workflow-path', 'host', 'gate']);
        const cleared = await clearAwaitingOwner({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          gate: flags.gate,
          nextStep: cliNextStep(flags),
          clearNextStep: cliBoolean(flags, 'clear-next-step', false),
          nextAction: flags['next-action'],
          resolution: flags.resolution,
          grantCritiqueRounds: 'grant-critique-rounds' in flags ? cliGrant(flags['grant-critique-rounds']) : undefined,
          operationDir: flags['operation-dir'],
          openOperation: flags['open-operation'],
          closeOperation: cliBoolean(flags, 'close-operation', false),
          recordDetail: cliNextStep(flags) !== undefined,
          nextStepDetail: cliNextStepDetail(flags),
          basis: cliFirstWriteBasis(flags),
        });
        if (cleared.retired.warning) process.stderr.write(`warning: ${cleared.retired.warning}\n`);
        cliWrittenPath(flags, cleared);
        return 0;
      }

      // ADR-0067 Decision 8 — the consensus task file of a conflict: written
      // once the run's conflict is settled, before the gate names it.
      case 'consensus-task': {
        cliRequire(flags, ['workflow-path', 'run-id']);
        if (('text' in flags) === ('text-file' in flags)) {
          throw new Error('consensus-task takes the contested items as --text <items> or --text-file <path>, one of them');
        }
        const text = 'text' in flags ? flags.text : await readFile(flags['text-file'], 'utf8');
        const written = await writeConsensusTask({
          workflowPath: flags['workflow-path'],
          runId: flags['run-id'],
          text,
          host: flags.host ?? 'claude',
        });
        process.stdout.write(`${written.command}\n`);
        return 0;
      }

      // C120 — the review ledger of a document deliverable: open a critique
      // and print its scope, close it with the synthesis's findings, record
      // what a refine targeted, and read the ledger.
      case 'critique-scope': {
        cliRequire(flags, ['workflow-path', 'repo-root']);
        const scope = await openCritiqueScope({
          workflowPath: flags['workflow-path'],
          repoRoot: flags['repo-root'],
          profile: flags.profile ?? '',
          host: flags.host,
        });
        process.stdout.write(`${JSON.stringify(scope, null, 2)}\n`);
        return 0;
      }

      case 'critique-close': {
        cliRequire(flags, ['workflow-path', 'repo-root', 'ledger', 'generation', 'findings-file']);
        const generation = Number(flags.generation);
        if (!Number.isInteger(generation) || generation < 1) throw new Error(`--generation must be a generation id (got '${flags.generation}')`);
        let input;
        try {
          input = JSON.parse(await readFile(flags['findings-file'], 'utf8'));
        } catch (err) {
          throw new Error(`--findings-file ${flags['findings-file']} is not a readable JSON file (${err.code ?? err.message})`);
        }
        const result = await closeCritiqueScope({
          workflowPath: flags['workflow-path'],
          repoRoot: flags['repo-root'],
          ledgerId: flags.ledger,
          generation,
          input,
          host: flags.host,
        });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
      }

      case 'refine-record': {
        cliRequire(flags, ['workflow-path', 'repo-root', 'targets-file']);
        const targets = readIdList(await readFile(flags['targets-file'], 'utf8'));
        const attempt = await recordRefineScope({
          workflowPath: flags['workflow-path'],
          repoRoot: flags['repo-root'],
          targets,
          host: flags.host,
        });
        process.stdout.write(`${JSON.stringify(attempt, null, 2)}\n`);
        return 0;
      }

      case 'refine-run': {
        cliRequire(flags, ['workflow-path', 'action']);
        if (flags.host !== undefined) validateHost(flags.host);
        const out = await writeRefineRun({
          workflowPath: flags['workflow-path'],
          action: flags.action,
          passId: flags['pass-id'],
          attemptId: flags['attempt-id'],
          recritiqueOnly: cliBoolean(flags, 'recritique-only', false),
          converged: cliBoolean(flags, 'converged', undefined),
          state: flags.state,
          runId: flags['run-id'],
          host: flags.host,
        });
        process.stdout.write(`${JSON.stringify(out)}\n`);
        return 0;
      }

      case 'refine-batch': {
        // Only its own flags: a misspelt one (--reject-files) would otherwise
        // leave its decision out, and record the batch accepted.
        cliTmpdirOnly(flags, ['workflow-path', 'repo-root', 'action', 'pass-id', 'host', 'baseline', 'row-file', 'table-file', 'reject-file', 'abandon', 'restored', 'kept-unreviewed-file']);
        cliRequire(flags, ['workflow-path', 'action', 'pass-id']);
        if (flags.host !== undefined) validateHost(flags.host);
        const row = flags['row-file'] === undefined ? undefined : readRowFile(flags['row-file']);
        let table;
        if (flags['table-file'] !== undefined) {
          try {
            table = readFileSync(flags['table-file'], 'utf8');
          } catch (err) {
            throw new Error(`--table-file: cannot read ${flags['table-file']} (${err.code ?? err.message}); nothing was written`);
          }
        }
        // A reject file names at least one row: one that reads as none (blank,
        // or a byte-order mark alone) would record the batch accepted.
        const reject = flags['reject-file'] === undefined ? [] : readListFile(flags['reject-file'], '--reject-file', isBatchRowId, 'a row id');
        if (flags['reject-file'] !== undefined && reject.length === 0) {
          throw new Error(`--reject-file: ${flags['reject-file']} names no row; to accept the batch, decide without it; nothing was written`);
        }
        const out = await writeRefineBatch({
          workflowPath: flags['workflow-path'],
          repoRoot: flags['repo-root'],
          action: flags.action,
          passId: flags['pass-id'],
          baseline: flags.baseline ?? 'git',
          rowId: row?.id,
          dependsOn: row?.dependsOn ?? [],
          table,
          reject,
          abandon: cliBoolean(flags, 'abandon', false),
          restored: cliBoolean(flags, 'restored', false),
          keptUnreviewed: flags['kept-unreviewed-file'] === undefined ? undefined : readListFile(flags['kept-unreviewed-file'], '--kept-unreviewed-file', isRepoPath, 'a repository-relative path'),
          host: flags.host,
        });
        process.stdout.write(`${JSON.stringify(out)}\n`);
        return 0;
      }

      case 'refine-run-status': {
        cliRequire(flags, ['workflow-path']);
        process.stdout.write(`${JSON.stringify(await readRefineRuns({ workflowPath: flags['workflow-path'] }))}\n`);
        return 0;
      }

      // ADR-0073 Decision 5, items 1, 4 and 5 — a document's closing Known
      // limits section: one write, its record and section read, and the
      // read-only evidence that the limits writes are the only change since
      // the refine run's last settled pass was reviewed.
      case 'known-limits-write': {
        cliTmpdirOnly(flags, ['workflow-path', 'repo-root', 'path', 'request-file', 'host']);
        cliRequire(flags, ['workflow-path', 'repo-root', 'path', 'request-file']);
        if (flags.host !== undefined) validateHost(flags.host);
        const out = await writeKnownLimits({
          workflowPath: flags['workflow-path'],
          repoRoot: flags['repo-root'],
          path: flags.path,
          request: readJsonFile(flags['request-file'], '--request-file'),
          host: flags.host,
        });
        process.stdout.write(`${JSON.stringify(out)}\n`);
        return 0;
      }

      // ADR-0073 Decision 5 item 1 (amendment of 2026-12-13) — the refine-cap
      // resolution's decision in the review ledger, its application, and the
      // reconcile of each section with what later critiques judged.
      case 'review-limits-propose': {
        cliTmpdirOnly(flags, ['workflow-path', 'proposal-file', 'host']);
        cliRequire(flags, ['workflow-path', 'proposal-file']);
        if (flags.host !== undefined) validateHost(flags.host);
        const out = await proposeLimits({ workflowPath: flags['workflow-path'], proposal: readJsonFile(flags['proposal-file'], '--proposal-file'), host: flags.host });
        process.stdout.write(`${JSON.stringify(out)}\n`);
        return 0;
      }

      case 'review-limits-defer': {
        cliTmpdirOnly(flags, ['workflow-path', 'repo-root', 'decision', 'op', 'host']);
        cliRequire(flags, ['workflow-path', 'repo-root', 'decision', 'op']);
        if (flags.host !== undefined) validateHost(flags.host);
        const out = await deferLimits({ workflowPath: flags['workflow-path'], repoRoot: flags['repo-root'], decisionId: flags.decision, opId: flags.op, host: flags.host });
        process.stdout.write(`${JSON.stringify(out)}\n`);
        return out.outcome === 'withdrawn' || out.outcome === 'lapsed' ? 2 : 0;
      }

      case 'known-limits-reconcile': {
        cliTmpdirOnly(flags, ['workflow-path', 'repo-root', 'host', 'ledger', 'generation']);
        cliRequire(flags, ['workflow-path', 'repo-root']);
        if (flags.host !== undefined) validateHost(flags.host);
        if ((flags.ledger === undefined) !== (flags.generation === undefined)) throw new Error('known-limits-reconcile: --ledger and --generation go together');
        let expect = null;
        if (flags.ledger !== undefined) {
          if (!/^[1-9][0-9]{0,8}$/.test(flags.generation)) throw new Error(`known-limits-reconcile: --generation ${JSON.stringify(flags.generation)} is not a generation number`);
          expect = { ledger: flags.ledger, generation: Number(flags.generation) };
        }
        const out = await reconcileKnownLimits({ workflowPath: flags['workflow-path'], repoRoot: flags['repo-root'], host: flags.host, expect });
        process.stdout.write(`${JSON.stringify(out)}\n`);
        // A document it could not bring in line, a limit that lapsed, an
        // interactive limit outstanding under autopilot, or, bound to a
        // close, a removal it could not decide (M7) stops the caller's block.
        return (out.failed ?? []).length > 0 || (out.lapsed ?? []).length > 0 || out.owner_gate !== undefined
          || (expect !== null && out.removals_held !== undefined) ? 1 : 0;
      }

      case 'known-limits-read': {
        cliTmpdirOnly(flags, ['workflow-path', 'repo-root', 'path']);
        cliRequire(flags, ['workflow-path']);
        if ((flags.path === undefined) !== (flags['repo-root'] === undefined)) throw new Error('known-limits-read: --path and --repo-root go together');
        process.stdout.write(`${JSON.stringify(await readKnownLimits({ workflowPath: flags['workflow-path'], repoRoot: flags['repo-root'], path: flags.path }))}\n`);
        return 0;
      }

      // ADR-0073 Decision 5, item 6 — the Known limits list a review prompt
      // carries; read-only.
      case 'known-limits-list': {
        cliTmpdirOnly(flags, ['workflow-path', 'repo-root']);
        cliRequire(flags, ['workflow-path', 'repo-root']);
        process.stdout.write(`${JSON.stringify(await readReviewLimits({ workflowPath: flags['workflow-path'], repoRoot: flags['repo-root'] }))}\n`);
        return 0;
      }

      // ADR-0073 Decision 5, item 2 (implementation note of 2026-12-13) — the
      // engineer's code limits record, and the owner's decision to commit
      // after an incomplete refine run (Decision 3, exit (c)).
      case 'code-limits-write': {
        if (!capabilityOn('commit_surface')) return unknownSubcommand(subcommand);
        cliTmpdirOnly(flags, ['workflow-path', 'run-id', 'request-file']);
        cliRequire(flags, ['workflow-path', 'run-id', 'request-file']);
        const out = await writeCodeLimits({
          workflowPath: flags['workflow-path'],
          runId: flags['run-id'],
          // A member given twice is refused, never read as its last value.
          request: parseCodeLimitsRequest(readTextArgumentFile(flags['request-file'], '--request-file')),
        });
        process.stdout.write(`${JSON.stringify(out)}\n`);
        return 0;
      }

      case 'code-limits': {
        if (!capabilityOn('commit_surface')) return unknownSubcommand(subcommand);
        cliTmpdirOnly(flags, ['workflow-path', 'format']);
        cliRequire(flags, ['workflow-path']);
        const format = flags.format ?? 'json';
        if (!['json', 'note', 'body'].includes(format)) throw new Error(`code-limits: --format must be json, note or body (got ${JSON.stringify(format)})`);
        const out = await readCodeLimits({ workflowPath: flags['workflow-path'] });
        if (format === 'json') {
          process.stdout.write(`${JSON.stringify(out)}\n`);
          return 0;
        }
        // The rendered forms only for a record this reader can use: an
        // unknown one is never printed as "no limits".
        if (out.entries === null) {
          process.stderr.write(`code-limits: ${out.diagnostic}\n`);
          return 1;
        }
        if (format === 'note') process.stdout.write(renderCodeLimitsNote(out.entries));
        else if (out.entries.length > 0) process.stdout.write(`${[REFINE_LIMITS_HEADING, ...codeLimitLines(out.entries)].join('\n')}\n`);
        return 0;
      }

      case 'refine-commit-allow': {
        if (!capabilityOn('commit_surface')) return unknownSubcommand(subcommand);
        cliTmpdirOnly(flags, ['workflow-path', 'run-id', 'note-file', 'host']);
        cliRequire(flags, ['workflow-path', 'run-id', 'note-file']);
        if (flags.host !== undefined) validateHost(flags.host);
        const out = await allowRefineCommit({
          workflowPath: flags['workflow-path'],
          runId: flags['run-id'],
          note: readTextArgumentFile(flags['note-file'], '--note-file'),
          host: flags.host ?? (process.env.AGENTIC_HOST || 'claude'),
        });
        process.stdout.write(`${JSON.stringify(out)}\n`);
        return 0;
      }

      // ADR-0073 Decision 3 (implementation note of 2026-12-15) — the
      // refine-cap gate's own writer, the follow-up hold, and their read.
      case 'refine-cap': {
        cliTmpdirOnly(flags, ['workflow-path', 'repo-root', 'action', 'run-id', 'gate-id', 'exit', 'answer', 'route', 'classification-file', 'evidence-pass', 'check-name', 'check-result', 'follow-up-file', 'handoff-file', 'resolution', 'code-limits-file', 'host']);
        cliRequire(flags, ['workflow-path', 'action', 'run-id']);
        if (flags.host !== undefined) validateHost(flags.host);
        let classification;
        if (flags['classification-file'] !== undefined) {
          try {
            classification = JSON.parse(readTextArgumentFile(flags['classification-file'], '--classification-file'));
          } catch (err) {
            throw new Error(`--classification-file: ${err.message}; nothing was written`);
          }
        }
        const out = await writeRefineCap({
          workflowPath: flags['workflow-path'],
          repoRoot: flags['repo-root'],
          action: flags.action,
          runId: flags['run-id'],
          gateId: flags['gate-id'],
          exit: flags.exit,
          answer: flags.answer,
          route: flags.route,
          classification,
          // `none` before any pass settled.
          evidencePass: flags['evidence-pass'] === undefined ? undefined : (flags['evidence-pass'] === 'none' ? null : flags['evidence-pass']),
          check: flags['check-name'] === undefined ? undefined : { name: flags['check-name'], result: flags['check-result'] },
          followUp: flags['follow-up-file'] === undefined ? undefined : readTextArgumentFile(flags['follow-up-file'], '--follow-up-file'),
          handoff: flags['handoff-file'] === undefined ? undefined : readTextArgumentFile(flags['handoff-file'], '--handoff-file'),
          // --resolution-file, read into this flag before the subcommand runs.
          resolution: flags.resolution,
          codeLimits: flags['code-limits-file'] === undefined ? undefined : parseCodeLimitsRequest(readTextArgumentFile(flags['code-limits-file'], '--code-limits-file')),
          host: flags.host,
        });
        process.stdout.write(`${JSON.stringify(out)}\n`);
        return 0;
      }

      // Read-only (ADR-0073 Decision 4): a pass's classification, checked as
      // the judgment reads it, before the pass that stores it is settled.
      case 'refine-classification-check': {
        cliTmpdirOnly(flags, ['classification-file']);
        cliRequire(flags, ['classification-file']);
        let classification;
        try {
          classification = JSON.parse(readTextArgumentFile(flags['classification-file'], '--classification-file'));
        } catch (err) {
          throw new Error(`--classification-file: ${err.message}; nothing was written`);
        }
        if (!Array.isArray(classification?.required_checks)) throw new Error('refine-classification-check: required_checks is not stated ([] when the deliverable has none); nothing was written');
        const { sha256 } = readClassification(classification, 'refine-classification-check');
        process.stdout.write(`${sha256}\n`);
        return 0;
      }

      case 'refine-hold': {
        cliTmpdirOnly(flags, ['workflow-path', 'run-id', 'gate-id', 'to', 'note-file', 'host']);
        cliRequire(flags, ['workflow-path', 'run-id', 'gate-id', 'to']);
        if (flags.host !== undefined) validateHost(flags.host);
        const out = await writeRefineHold({
          workflowPath: flags['workflow-path'],
          runId: flags['run-id'],
          gateId: flags['gate-id'],
          to: flags.to,
          note: flags['note-file'] === undefined ? undefined : readTextArgumentFile(flags['note-file'], '--note-file'),
          host: flags.host,
        });
        process.stdout.write(`${JSON.stringify(out)}\n`);
        return 0;
      }

      case 'refine-cap-status': {
        cliTmpdirOnly(flags, ['workflow-path']);
        cliRequire(flags, ['workflow-path']);
        process.stdout.write(`${JSON.stringify(await readRefineCap({ workflowPath: flags['workflow-path'] }))}\n`);
        return 0;
      }

      case 'known-limits-evidence': {
        cliTmpdirOnly(flags, ['workflow-path', 'repo-root', 'run-id', 'expected-file', 'precheck']);
        cliRequire(flags, ['workflow-path', 'repo-root', 'run-id', 'expected-file']);
        if (flags.precheck !== undefined && flags.precheck !== 'true' && flags.precheck !== 'false') throw new Error('known-limits-evidence: --precheck is true or false');
        const out = await knownLimitsEvidence({
          workflowPath: flags['workflow-path'],
          repoRoot: flags['repo-root'],
          runId: flags['run-id'],
          expected: readJsonFile(flags['expected-file'], '--expected-file'),
          precheck: flags.precheck === 'true',
        });
        process.stdout.write(`${JSON.stringify(out)}\n`);
        return out.outcome === 'carried' ? 0 : 2;
      }

      case 'lifecycle-critique-status': {
        cliRequire(flags, ['workflow-path']);
        const status = await readLifecycleCritique({ workflowPath: flags['workflow-path'], ...(flags.host === undefined ? {} : { host: flags.host }) });
        process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
        return 0;
      }

      case 'review-status': {
        cliRequire(flags, ['workflow-path']);
        const status = await readReviewStatus({ workflowPath: flags['workflow-path'] });
        process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
        return 0;
      }

      // Read-only (ADR-0067 Decision 8): the verdict ensemble_results records
      // for a run, empty when it records none (or no run launched). A verb's
      // finalize branches on it, the settled verdict, not on the agent's own.
      case 'ensemble-verdict': {
        cliRequire(flags, ['workflow-path']);
        const runId = flags['run-id'] ?? '';
        const { frontmatter } = await readWorkflow(flags['workflow-path']);
        const result = runId === ''
          ? null
          : (frontmatter.ensemble_results ?? []).find((e) => e?.run_id === runId) ?? null;
        process.stdout.write(`${result?.verdict ?? ''}\n`);
        return 0;
      }

      // Read-only: whether the workflow's conflict gate has a current task
      // file, and the consensus command it proposes (JSON, exit 0 either way).
      case 'consensus-proposal': {
        cliRequire(flags, ['workflow-path']);
        const proposal = await consensusProposal({
          workflowPath: flags['workflow-path'],
          host: flags.host ?? 'claude',
        });
        process.stdout.write(`${JSON.stringify(proposal)}\n`);
        return 0;
      }

      // A verb's Phase 0 check (ADR-0063 D4; ADR-0066 Decision 3's activation rule).
      case 'autopilot-preflight': {
        const result = await autopilotPreflight({
          workflowPath: flags['workflow-path'],
          host: flags.host ?? 'claude',
          surface: flags.surface ?? 'verb',
        });
        process.stdout.write(result.stdout);
        process.stderr.write(result.stderr);
        return result.refuse ? 1 : 0;
      }

      // ADR-0063 D3 — a verb's final write.
      case 'finish-verb': {
        cliRequire(flags, [
          'workflow-path', 'host', 'next-action', 'next-step-kind', 'next-step-confidence',
        ]);
        if (('owner-gate' in flags) !== ('owner-gate-anchor' in flags)) {
          throw new Error('--owner-gate and --owner-gate-anchor go together');
        }
        if ('owner-gate-run-id' in flags && !('owner-gate' in flags)) {
          throw new Error('--owner-gate-run-id goes with --owner-gate (ADR-0067 Decision 8)');
        }
        // ADR-0068 Decision 5 — the request of a verify step, read from the
        // file the step wrote (arguments as data, never on a command line).
        const verifyRequest = 'verify-request-file' in flags
          ? readJsonArgumentFile(flags['verify-request-file'], '--verify-request-file')
          : undefined;
        // ADR-0072 groundwork — a critique's findings file (an empty path: none)
        // and the run id its finalize settled ('' when no run launched).
        const critiqueFindingsBytes = 'critique-findings-file' in flags
          ? readCritiqueFindingsFile(flags['critique-findings-file'], '--critique-findings-file')
          : undefined;
        const result = await finishVerb({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          nextAction: flags['next-action'],
          nextStep: cliNextStep(flags),
          ownerGate: 'owner-gate' in flags
            ? { gate: flags['owner-gate'], anchor: flags['owner-gate-anchor'], runId: flags['owner-gate-run-id'] }
            : undefined,
          verifyRequest,
          // As for set-terminal: a verb completion fires the ADR-0031
          // session-handoff sidecar.
          emitHandoff: true,
          // ADR-0068 Decision 2 (N4) — the verb's last write closes its operation.
          operationDir: flags['operation-dir'],
          critiqueFindingsBytes,
          settledRunId: flags['settled-run-id'],
          stagedTarget: 'staged-run-id' in flags
            ? { runId: flags['staged-run-id'], attemptKey: flags['staged-attempt-key'], attemptType: flags['staged-attempt-type'] }
            : undefined,
          // ADR-0074 Decision 5, item 2 (C1) — the next step's arguments.
          nextStepDetail: cliNextStepDetail(flags),
        });
        if (result.mode === 'autopilot') {
          process.stderr.write(
            `autopilot: next step recorded; the terminal marker is left for ${commandPrefix()}commit (ADR-0063 D3)\n`,
          );
        } else if (result.held?.kind === 'limits') {
          process.stderr.write(`next step recorded; the workflow stays open: ${result.held.why}\n`);
        } else if (result.held) {
          process.stderr.write(
            `next step recorded; the workflow stays open (ADR-0068 Decision 2, item 6): ${result.held.why}\n`,
          );
        } else if (result.terminal === false) {
          process.stderr.write(
            `owner gate ${flags['owner-gate']} recorded; the workflow stays open until the owner resolves it (ADR-0063 D6)\n`,
          );
        }
        process.stdout.write(`${flags['workflow-path']}\n`);
        return 0;
      }

      // ADR-0068 Decision 5 — the driver's records of a request's batches. Each
      // reads its JSON from the file the driver wrote, writes under the
      // workflow lock, and prints {"recorded":true} or, for a replay identical
      // to what is stored, {"unchanged":true}.
      case 'verify-batch-start':
      case 'verify-batch-restart':
      case 'verify-result':
      case 'verify-batch-end':
      case 'verify-pass': {
        const starts = subcommand === 'verify-batch-start' || subcommand === 'verify-batch-restart';
        const needs = ['workflow-path', 'host', 'request-id'];
        if (!starts) needs.push('batch-id');
        if (subcommand !== 'verify-pass') needs.push('input-file');
        // A restart names the record it sets aside, `none` when there is none.
        if (subcommand === 'verify-batch-restart') needs.push('replaces');
        cliRequire(flags, needs);
        const input = subcommand === 'verify-pass' ? undefined : readJsonArgumentFile(flags['input-file'], '--input-file');
        const common = { workflowPath: flags['workflow-path'], host: flags.host, requestId: flags['request-id'] };
        const written = subcommand === 'verify-batch-start' ? await recordBatchStart({ ...common, input })
          : subcommand === 'verify-batch-restart' ? await recordBatchRestart({ ...common, replaces: flags.replaces === 'none' ? null : flags.replaces, input })
            : subcommand === 'verify-result' ? await recordResult({ ...common, batchId: flags['batch-id'], input })
              : subcommand === 'verify-batch-end' ? await recordBatchEnd({ ...common, batchId: flags['batch-id'], input })
                : await recordPass({ ...common, batchId: flags['batch-id'] });
        process.stdout.write(`${JSON.stringify(written)}\n`);
        return 0;
      }

      // ADR-0068 Decision 5 (`verify-runbooks`) — the finalize's check, before
      // its first write, that finish-verb would take the request: writes
      // nothing, and refuses with finish-verb's own message.
      // C176 — the critique cap a critique's finalize checks before its first
      // write: prints where the workflow stands, and refuses (exit 1, the
      // message finish-verb would give) a next step that would start another
      // round at the cap under an autopilot run.
      case 'critique-cap-check': {
        cliRequire(flags, ['workflow-path', 'host']);
        const verifyRequest = 'request-file' in flags ? readJsonArgumentFile(flags['request-file'], '--request-file') : undefined;
        const nextStep = verifyRequest !== undefined
          ? { kind: 'verify', confidence: flags['next-step-confidence'] ?? 'HIGH' }
          : 'next-step-kind' in flags ? cliNextStep(flags) : undefined;
        // ADR-0072 Decision 2 — the findings the decision reads: the file a
        // code deliverable's finalize wrote, or, given empty, the review
        // ledger; with no flag only another round is judged.
        const findingsBytes = 'findings-file' in flags ? readCritiqueFindingsFile(flags['findings-file'], '--findings-file') : undefined;
        // C1-F1 — the settle target, so the findings are judged on the outcome
        // the last write will record for it (critiqueCapCheck).
        const settle = 'settled-run-id' in flags ? {
          runId: flags['settled-run-id'],
          attemptKey: flags['settled-attempt-key'],
          attemptType: flags['settled-attempt-type'],
          noRunReason: flags['no-run-reason'],
          // The synthesis verdict settle records for a completed run.
          verdict: flags['settled-verdict'],
        } : undefined;
        const checked = await critiqueCapCheck({ workflowPath: flags['workflow-path'], host: flags.host, nextStep, verifyRequest, findingsBytes, settle, repoRoot: flags['repo-root'] });
        process.stdout.write(`${JSON.stringify(checked)}\n`);
        if (checked.refusal !== null) throw new Error(checked.refusal);
        return 0;
      }

      // ADR-0074 Decision 4, item 1 — ADR-0072 Decision 2 at the interactive
      // critique cap, with continuation on (disposeInteractiveCap).
      // ADR-0074 Decision 4, item 3 (B2) — the continued-step budget and its
      // claim. Prints the answer as JSON; exit 0 when the step goes on, 2 at
      // a stop (held, budget reached, basis moved, reconcile first, off …).
      case 'continue-claim': {
        cliRequire(flags, ['op', 'workflow-path', 'host', 'repo-root']);
        const op = flags.op;
        const revisionFlag = flags['expect-revision'];
        const answer = await continueClaim({
          op, workflowPath: flags['workflow-path'], host: flags.host, repoRoot: flags['repo-root'],
          transition: flags.transition, claimId: flags['claim-id'], outcome: flags.outcome, expectDigest: flags['expect-digest'],
          expectRevision: typeof revisionFlag === 'string' && /^(0|[1-9]\d{0,15})$/.test(revisionFlag) ? Number(revisionFlag) : undefined,
        });
        process.stdout.write(`${JSON.stringify(answer)}\n`);
        return continueClaimExit(answer);
      }

      case 'critique-cap-dispose': {
        cliRequire(flags, ['workflow-path', 'host', 'repo-root']);
        const findingsBytes = 'findings-file' in flags ? readCritiqueFindingsFile(flags['findings-file'], '--findings-file') : undefined;
        // W1a — a no-run attempt is named as its settle derives its id: by
        // the key and type the finalize passed it (--attempt-key with
        // --attempt-type), or by the id itself (--attempt-id).
        let attemptId = flags['attempt-id'];
        if ('attempt-key' in flags || 'attempt-type' in flags) {
          if (attemptId !== undefined) throw new Error('critique-cap-dispose: --attempt-id and --attempt-key name the same attempt; give one');
          if (typeof flags['attempt-key'] !== 'string' || flags['attempt-key'] === '' || !isReviewType(flags['attempt-type'])) {
            throw new Error('critique-cap-dispose: --attempt-key <dir> and --attempt-type <review type> go together');
          }
          attemptId = noRunAttemptId(flags['workflow-path'], 'critique', flags['attempt-type'], flags['attempt-key']);
        }
        // An empty --settled-run-id is a no-run attempt's (the finalize's
        // RUN_ID when none launched).
        const settledRunId = flags['settled-run-id'] === '' ? undefined : flags['settled-run-id'];
        const disposed = await disposeInteractiveCap({
          workflowPath: flags['workflow-path'], host: flags.host, repoRoot: flags['repo-root'], findingsBytes,
          settledRunId, attemptId,
        });
        process.stdout.write(`${JSON.stringify(disposed)}\n`);
        return 0;
      }

      // ADR-0072 groundwork — the finalize's preflight of a critique's outcome,
      // before its first write: writes nothing, refuses with finish-verb's own
      // message (a findings file it would refuse), and prints what it would
      // record.
      case 'critique-outcome-check': {
        cliRequire(flags, ['workflow-path', 'host', 'findings-file', 'settled-run-id']);
        // A file it cannot read is refused after the check registered a run
        // that never launched (C2-F2), not before.
        let findingsBytes;
        let findingsError;
        try {
          findingsBytes = readCritiqueFindingsFile(flags['findings-file'], '--findings-file');
        } catch (err) {
          findingsError = err;
        }
        const checked = await critiqueOutcomeCheck({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          findingsBytes,
          findingsError,
          settledRunId: flags['settled-run-id'],
          stageDir: flags['stage-dir'] ?? '',
          findingsSha256: flags['findings-sha256'],
          attemptKey: flags['settled-attempt-key'],
          attemptType: flags['settled-attempt-type'],
          noRunReason: flags['no-run-reason'],
          // The synthesis verdict settle records for a completed run (C1-F1).
          settledVerdict: flags['settled-verdict'],
        });
        process.stdout.write(`${JSON.stringify(checked)}\n`);
        return 0;
      }

      // Read-only: the critique outcome a workflow holds and whether it is
      // current (JSON).
      case 'critique-outcome': {
        cliRequire(flags, ['workflow-path']);
        process.stdout.write(`${JSON.stringify(await readCritiqueOutcome({ workflowPath: flags['workflow-path'] }), null, 2)}\n`);
        return 0;
      }

      // ADR-0074 Decision 5, item 2 (C1) — the check a finalize runs before
      // its first write: the arguments file read with the cap and held to the
      // next step the last write records. It writes nothing and prints the
      // digest of the bytes it read, which the write is given with the file.
      case 'next-step-detail-check': {
        cliRequire(flags, ['next-step-kind', 'next-step-confidence', 'next-step-detail-file']);
        const next = normalizeNextStep(cliNextStep(flags));
        const nextStep = { kind: next.next_step_kind, verb: next.next_step_verb, confidence: next.next_step_confidence };
        const { input, sha256 } = readNextStepDetailInput(flags['next-step-detail-file']);
        const problem = nextStepDetailInputProblem(input, nextStep);
        if (problem !== null) throw new Error(`${problem}; fix next-step.json, or remove it where the next step needs no arguments`);
        process.stdout.write(`${sha256}\n`);
        return 0;
      }

      case 'verify-request-check': {
        cliRequire(flags, ['workflow-path', 'host', 'request-file', 'next-step-confidence']);
        const checked = await checkVerifyRequest({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          nextStep: { kind: 'verify', confidence: flags['next-step-confidence'] },
          input: readJsonArgumentFile(flags['request-file'], '--request-file'),
          settling: flags['settling-run-id'] ?? null,
        });
        process.stdout.write(`${JSON.stringify(checked)}\n`);
        return 0;
      }

      case 'verify-results': {
        cliRequire(flags, ['workflow-path']);
        if ('format' in flags && flags.format !== 'json' && flags.format !== 'text') throw new Error('--format is json or text');
        // `--current-tree` is true or false: any other word (yes, 1, TRUE) is
        // refused, never read as false.
        if ('current-tree' in flags && flags['current-tree'] !== 'true' && flags['current-tree'] !== 'false') throw new Error('--current-tree is true or false');
        const read = await readVerifyResults({ workflowPath: flags['workflow-path'], treeDigest: flags['tree-digest'] ?? null, currentTree: flags['current-tree'] === 'true' });
        // `--format text`: the few lines a verb's resume prints (verify-runbooks).
        process.stdout.write(flags.format === 'text' ? formatVerifySummary(read) : `${JSON.stringify(read, null, 2)}\n`);
        return 0;
      }

      // The capability marker a driver probes before it offers verification
      // (ADR-0068 Decision 5, item 11).
      case 'verify-capability': {
        process.stdout.write(`${JSON.stringify({ capability: VERIFY_RECORD_CAPABILITY, slot_types: SLOT_TYPES, declaration: VERIFY_DECLARATION_PATH })}\n`);
        return 0;
      }

      // ADR-0068 Decision 2 (implementation note of 2026-10-25, N6 and N8).
      case 'hold-capability': {
        process.stdout.write(`${JSON.stringify(holdCapability())}\n`);
        return 0;
      }

      case 'content-digest': {
        cliRequire(flags, ['workflow-path']);
        process.stdout.write(`${JSON.stringify(await contentDigest(flags['workflow-path']))}\n`);
        return 0;
      }

      case 'archive': {
        cliRequire(flags, ['workflow-path', 'host', 'repo-root']);
        // N4 — /resume archive's one write: a macro's child is archived as an
        // operation of one write (kind archive), so never beside another
        // operation open in its lane.
        const basis = cliFirstWriteBasis(flags);
        const result = await archiveWorkflow({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          repoRoot: flags['repo-root'],
          onceOperationKind: 'archive',
          basis,
        });
        if (result.archived && basis !== undefined) {
          // ADR-0074 Decision 5, item 2 (C1) — given a basis, one JSON line
          // with `basis_checked`, which an older release never prints.
          process.stdout.write(`${JSON.stringify({ archived_to: result.to, basis_checked: true })}\n`);
        } else if (result.archived) {
          process.stdout.write(`${result.to}\n`);
        } else {
          process.stderr.write(
            `state.mjs archive: ${result.reason ?? 'no-op'} for ${flags['workflow-path']}\n`,
          );
        }
        return 0;
      }

      // dispatch_target — ADR-0019 PR-E mid-flight detach; an unknown
      // subcommand when the capability is off.
      case 'detach-archive': {
        if (!capabilityOn('dispatch_target')) return unknownSubcommand(subcommand);
        cliRequire(flags, ['workflow-path', 'host', 'repo-root']);
        // The writes judge the checkout --repo-root names, the caller's
        // (finalize, abort): cliMain runs this case in it.
        const result = await detachArchive({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          repoRoot: flags['repo-root'],
        });
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return 0;
      }

      case 'diagnose-redundancy': {
        cliRequire(flags, ['repo-root']);
        const result = await diagnoseRedundancy({
          repoRoot: flags['repo-root'],
          baseBranch: flags['base-branch'] ?? 'origin/main',
        });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
      }

      // ADR-0028 §Layer-1 — Phase 0 clean-baseline gate. Shells out to
      // `git status --porcelain=v1` and classifies dirty/clean/accepted
      // with workflow-storage entries excluded. JSON-only stdout so the
      // bash caller in commands/start.md can parse via jq.
      case 'check-clean-baseline': {
        cliRequire(flags, ['repo-root']);
        const acceptCurrentTree =
          flags['accept-current-tree'] === true ||
          flags['accept-current-tree'] === 'true' ||
          process.env.ACCEPT_CURRENT_TREE === '1';
        const result = runCleanBaselineCheck({
          repoRoot: flags['repo-root'],
          acceptCurrentTree,
        });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
      }

      case 'stop-archive': {
        cliRequire(flags, ['workflow-path', 'host', 'repo-root']);
        // Dynamic import: stop-archive.mjs imports back from this
        // module, so a top-level static import would be a circular
        // edge resolved by Node's module loader. Dynamic import keeps
        // the dependency edge contained to this single invocation.
        const { runStopArchive } = await import('./stop-archive.mjs');
        const result = await runStopArchive({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          repoRoot: flags['repo-root'],
          statusDigest: flags['status-digest'] ?? '',
          headSha: flags['head-sha'] ?? null,
          headSubject: flags['head-subject'] ?? null,
          stderr: process.stderr,
          // ADR-0074 Decision 5, item 2 (C1) — the continued chain's archive:
          // the basis its check read, compared before the gates and on the
          // locked source (exit 11 when moved); the result then carries
          // basis_checked. The Stop hook passes none.
          basis: cliFirstWriteBasis(flags),
        });
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return 0;
      }

      // ADR-0067 Decision 6 — read-only: the state root, the read set, the
      // shared-creation switch and, in the main checkout, the attestation
      // checks. Runbooks resolve storage in shell from it.
      case 'state-root': {
        cliRequire(flags, ['repo-root']);
        process.stdout.write(`${JSON.stringify(describeStateRoot(flags['repo-root']))}\n`);
        return 0;
      }

      // ADR-0067 Decision 4, items 4 and 5 — the operator's switch.
      case 'shared-creation': {
        cliRequire(flags, ['repo-root']);
        if (flags.enable === flags.disable) throw new Error('Pass exactly one of --enable and --disable.');
        let result;
        if (flags.enable) {
          cliRequire(flags, ['versions']);
          let versions;
          try {
            versions = JSON.parse(flags.versions);
          } catch (err) {
            throw new Error(`--versions is not JSON (${err.message})`);
          }
          result = enableSharedCreation({ checkout: flags['repo-root'], versions });
        } else {
          result = disableSharedCreation({ checkout: flags['repo-root'] });
        }
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return 0;
      }

      // ADR-0059 Decision 9 — make and mark a text or operation directory
      // (lib/agentic-dir.mjs): the path on stdout, or a line on stderr and the
      // exit status a block branches on.
      case 'tmpdir-make': {
        cliTmpdirOnly(flags, ['kind', 'parent']);
        cliRequire(flags, ['kind']);
        const made = makeDir({ kind: flags.kind, parent: flags.parent ?? null });
        if (made.ok) {
          process.stdout.write(`${made.path}\n`);
          return 0;
        }
        process.stderr.write(`${makeLine(made)}\n`);
        return makeExit(made);
      }

      // ADR-0059 Decision 9, items 3 to 5, and Decision 10, item 4 — release a
      // directory a make printed: one JSON report on stdout always, its line on
      // stderr.
      case 'tmpdir-release': {
        cliTmpdirOnly(flags, ['path']);
        cliRequire(flags, ['path']);
        const report = releaseDir(flags.path);
        process.stdout.write(`${JSON.stringify(report)}\n`);
        const line = releaseLine(report);
        if (line !== null) process.stderr.write(`${line}\n`);
        return RELEASE_EXIT[report.outcome] ?? RELEASE_EXIT.error;
      }

      // ADR-0074 Decision 6, item 1 — the proposal's seventh field, from the
      // one advice function: read-only, it reads the input file the agent
      // wrote and the checkout the command runs in, and prints the field's two
      // lines (or the advice as JSON). It never reads or writes a workflow.
      case 'session-advice': {
        cliTmpdirOnly(flags, ['host', 'input-file', 'format']);
        cliRequire(flags, ['host', 'input-file']);
        validateHost(flags.host);
        const inputText = readTextArgumentFile(flags['input-file'], '--input-file');
        // ADR-0074 Decision 6, item 4 (C2) — on Claude, the context reading of
        // this session, measured here by the runtime's sensor and passed in
        // memory; never from the file. On Codex nothing is spawned. The input
        // is checked first (the advice without a reading), so an input the
        // advice refuses spawns no sensor.
        const adviceArgs = { host: flags.host, inputText, defaultCheckout: cliCommandToplevel, format: flags.format ?? 'text' };
        let out = sessionAdviceFromInput({ ...adviceArgs, measuredContext: null });
        if (flags.host === 'claude') {
          const reading = await readContextReading({ host: flags.host, checkout: cliCommandToplevel() ?? process.cwd() });
          if (reading.measured !== null) out = sessionAdviceFromInput({ ...adviceArgs, measuredContext: reading.measured });
        }
        process.stdout.write(`${out}\n`);
        return 0;
      }

      // ADR-0074 Decision 5, items 1 and 2, and Decision 2 (C2) — the
      // continue check: one JSON object on standard output; exit 0 continue,
      // 2 stop, 1 a usage error or a read that failed. It writes nothing; its
      // git reads take no optional lock.
      case 'continue-check': {
        cliTmpdirOnly(flags, ['workflow-path', 'host', 'repo-root', 'boundary', 'to', 'input-file', 'advice-file', 'format']);
        cliRequire(flags, ['host', 'repo-root', 'boundary']);
        const format = flags.format ?? 'json';
        if (format !== 'json' && format !== 'text') throw new Error(`--format is json or text (got ${JSON.stringify(format)})`);
        // W1a — the advice file is text the agent wrote (ADR-0059), with the
        // orchestrator's keys and refusals; a bad one is an error, never a
        // silently dropped hint.
        let adviceHints = null;
        if ('advice-file' in flags) {
          const raw = readTextArgumentFile(flags['advice-file'], '--advice-file');
          try {
            adviceHints = JSON.parse(raw);
          } catch {
            throw new Error('--advice-file: the file is not JSON');
          }
          checkAdviceHints(adviceHints);
        }
        process.env.GIT_OPTIONAL_LOCKS = '0';
        const answer = await continueCheck({
          workflowPath: flags['workflow-path'] ?? null,
          repoRoot: flags['repo-root'],
          host: flags.host,
          boundary: flags.boundary,
          to: flags.to ?? null,
          inputFile: flags['input-file'] ?? null,
          adviceHints,
        });
        process.stdout.write(`${format === 'text' ? continueCheckText(answer) : JSON.stringify(answer)}\n`);
        return continueCheckExit(answer);
      }

      // W1a (ADR-0074 Decision 5, items 2 and 3) — the step a saved answer
      // leads to, as data: it reads the continuation directory's answer.json
      // (and advice.json, the proposal's session input, at a stop), writes
      // step.json there (and args.json for a verb's dispatch), and prints the
      // proposal's lines. It reads no workflow. Exit 0 when the step goes on,
      // 2 at a stop, 1 an error.
      case 'continue-step': {
        cliTmpdirOnly(flags, ['op', 'continue-dir', 'host', 'format', 'workflow-path', 'repo-root', 'boundary', 'to', 'input-file', 'outcome', 'transition']);
        cliRequire(flags, ['op', 'continue-dir', 'host']);
        validateHost(flags.host);
        // W1a — the boundary in one call (begin), the continued step's entry
        // (basis) and the end of its claim (release).
        if (flags.op === 'begin') {
          cliRequire(flags, ['repo-root', 'boundary']);
          process.env.GIT_OPTIONAL_LOCKS = '0';
          const out = await continueBegin({
            continueDir: flags['continue-dir'], workflowPath: flags['workflow-path'] ?? null, repoRoot: flags['repo-root'],
            boundary: flags.boundary, to: flags.to ?? null, inputFile: flags['input-file'] ?? null, host: flags.host,
          });
          process.stdout.write(`${out.lines.join('\n')}\n`);
          // 0: the step goes on, entered with the basis in the directory; 4:
          // it goes on with its basis in its command (the macro's done), and
          // no file of the directory is read again; 2: a stop.
          return out.go ? (out.claimed ? 0 : 4) : 2;
        }
        if (flags.op === 'basis') {
          cliRequire(flags, ['workflow-path', 'repo-root', 'transition']);
          const b = await continueBasis({ continueDir: flags['continue-dir'], workflowPath: flags['workflow-path'], repoRoot: flags['repo-root'], host: flags.host, transition: flags.transition });
          // One line, two words: the revision and the digest, which the
          // block splits with parameter expansion (any POSIX shell).
          process.stdout.write(`${b.revision} ${b.digest}\n`);
          return 0;
        }
        if (flags.op === 'release') {
          cliRequire(flags, ['repo-root', 'outcome']);
          const r = await continueRelease({ continueDir: flags['continue-dir'], workflowPath: flags['workflow-path'], repoRoot: flags['repo-root'], host: flags.host, outcome: flags.outcome });
          process.stdout.write(`${JSON.stringify(r)}\n`);
          // The claim ended, or no claim of this directory is held: 0. A
          // release the claim refused (another executor, a record it cannot
          // read) left it held: 1, and the block keeps the directory.
          return CONTINUE_RELEASE_ENDED.has(r.state) ? 0 : 1;
        }
        if (flags.op !== 'plan') throw new Error(`continue-step: --op is plan, begin, basis or release (got ${JSON.stringify(flags.op)})`);
        const format = flags.format ?? 'text';
        if (format !== 'json' && format !== 'text') throw new Error(`--format is json or text (got ${JSON.stringify(format)})`);
        const out = await continueStep({ continueDir: flags['continue-dir'], host: flags.host });
        process.stdout.write(`${format === 'text' ? out.lines.join('\n') : JSON.stringify(out.plan)}\n`);
        return out.plan.kind === 'stop' ? 2 : 0;
      }

      // ADR-0059 Decision 10, item 6 — the listing, and the owner's --execute.
      case 'tmpdir-list': {
        cliTmpdirOnly(flags, ['execute', 'age-days']);
        const execute = cliBoolean(flags, 'execute', false);
        if (!execute) {
          if ('age-days' in flags) throw new Error('--age-days takes --execute true');
          const listing = listDirs();
          process.stdout.write(`${JSON.stringify(listing)}\n`);
          return listing.ok ? 0 : 1;
        }
        const ageDays = parseAgeDays(flags['age-days']);
        if (ageDays === null) throw new Error(`--age-days must be a whole number of days from 0 to 36500 (got '${flags['age-days']}')`);
        const run = executeAbandoned({ ageDays, onStart: (root) => writeFullySync(2, `${executePrecondition(root, ageDays)}\n`) });
        for (const r of run.results ?? []) {
          const line = r.action === 'released' ? releaseLine(r.report) : null;
          if (line !== null) process.stderr.write(`${line}\n`);
        }
        process.stdout.write(`${JSON.stringify(run)}\n`);
        return run.ok ? 0 : 1;
      }

      default:
        return unknownSubcommand(subcommand);
    }
  } catch (err) {
    process.stderr.write(`state.mjs ${subcommand}: ${err.message}\n`);
    // ADR-0074 Decision 5, item 2 (C1) — a first write whose basis moved:
    // the machine-readable refusal, on standard output, and its own exit.
    if (err instanceof BasisMovedError) {
      process.stdout.write(`${JSON.stringify(err.detail)}\n`);
      return BASIS_MOVED_EXIT;
    }
    return 1;
  }
}

// What append and awaiting-owner-clear print once written: the workflow's
// path, or, given a basis (ADR-0074 Decision 5, item 2, C1), one JSON line
// with `basis_checked`, which an older release, ignoring the flags, never
// prints.
function cliWrittenPath(flags, result) {
  if (result?.basisChecked) {
    process.stdout.write(`${JSON.stringify({ workflow_path: flags['workflow-path'], basis_checked: true })}\n`);
  } else {
    process.stdout.write(`${flags['workflow-path']}\n`);
  }
}

// `shared-creation --enable` and `--disable` take no value; every other flag
// of this CLI does. They become `true` before the generic parse.
function cliPresenceFlags(subcommand, rest) {
  if (subcommand !== 'shared-creation') return { rest, presence: {} };
  const presence = {};
  const kept = [];
  for (const a of rest) {
    if (a === '--enable' || a === '--disable') presence[a.slice(2)] = true;
    else kept.push(a);
  }
  return { rest: kept, presence };
}

// Run as a CLI only when this file is the entry point (ADR-0066 D1): both
// sides are compared canonical and as paths, so an install reached through a
// symlink, or under a directory whose name needs URL escaping, still runs.
if (isCliEntry(import.meta.url)) {
  // Wrap cliMain in an async IIFE rather than awaiting it at top level.
  // Top-level await blocks circular dynamic imports performed inside
  // cliMain (the `stop-archive` subcommand dynamically imports
  // stop-archive.mjs, which re-imports from this file): with top-level
  // await pending, the inner dynamic import resolves to a Module record
  // whose state never settles, and Node emits "Detected unsettled
  // top-level await" before exiting with code 13. The IIFE keeps the
  // dispatch asynchronous without making it top-level.
  (async () => {
    // Set the exit code and let the process end on its own: process.exit()
    // drops whatever a piped stdout has not flushed, and a reader then got
    // exactly 65,536 bytes of a longer document (C70; Node's process.exit docs).
    // The persona declaration is validated first, before any subcommand runs:
    // a broken or foreign declaration refuses every write before a lock is
    // taken or a byte changes (ADR-0066 Decision 2).
    if (!personaOrRefuse('state.mjs')) {
      process.exitCode = 1;
      return;
    }
    process.exitCode = await cliMain(process.argv.slice(2));
  })();
}
