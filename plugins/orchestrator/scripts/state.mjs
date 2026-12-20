#!/usr/bin/env node
// plugins/orchestrator/scripts/state.mjs
//
// Host-shared canonical state I/O for the orchestrator plugin per
// ADR-0011 + ADR-0017 (mirror surface) + ADR-0018 §sub-decision-1
// (orchestrator-specific schema '1.0' + macro workflow_id +
// plan.subtasks[] + branch-keyed active per ADR-0018 §sub-2).
//
// Used by:
//   - plugins/orchestrator/commands/plan.md (Phase 0 find-active+create
//     + Phase 2 plan-set)
//   - plugins/orchestrator/adapters/{claude,codex}/hooks/* (snapshot writes)
//
// Storage location:
//   canonical: <repo_root>/.agentic-plugins/state/orchestrator/workflows/<workflow_id>.md
//   legacy:    <repo_root>/.claude/agentic-orchestrator/workflows/<workflow_id>.md
//
// Lock files:
//   <state-home>/.creation-lock             (directory-level)
//   <state-home>/workflows/<id>.md.lock     (per-file)
//
// File modes:
//   directories: 0o700
//   files:       0o600 (workflows + locks)
//
// File format: YAML frontmatter (emit schema='1.2', current) + Markdown body.
//
// Schema acceptance per ADR-0028 §Forward-compat (PR5 ported from engineer
// #356): the validateFrontmatter gate is `isSupportedSchema(s)`, a string-
// only `1.x` predicate (orchestrator never had a legacy number form; every
// orchestrator workflow since ADR-0018 has been a '1.y' string). Explicit
// known minors are documented in `SUPPORTED_SCHEMA_VERSIONS` for telemetry.
// Unknown scalar additive top-level keys are silent-skipped on read and
// surfaced via the `FORWARD_COMPAT_UNKNOWNS` Symbol carrier so round-trip
// writes preserve them.
//
// Schema divergence from plugins/engineer (intentional):
//   engineer     accepts legacy number `1` plus any `1.y` string
//   orchestrator accepts any `1.y` string only (no legacy number form)
//   Namespace separation is enforced downstream by orchestrator's required-
//   key set (workflow_type 'macro', plan.subtasks block); an engineer file
//   carrying matching schema would still fail at those gates.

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
} from 'node:fs/promises';
import { join, dirname, basename, isAbsolute, resolve as resolvePath } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { hrtime, pid } from 'node:process';
import { execFileSync, spawn } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { landingEvidence, resolveLanding, dispatchTimeFromWorkflowId } from './landing.mjs';
import {
  CONTINUE_CLAIM_KEY,
  ContinuationRecordError,
  MACRO_CONTINUATION_KEYS,
  REVISION_KEY,
  abandonClaim,
  claimIdFor,
  claimState,
  closeReason,
  currentNextStep,
  openOwnerBudget,
  projectMacroContinuation,
  projectRevision,
  releaseClaim,
  takeClaim,
  validateRevision,
} from './lib/continuation-records.mjs';
import { continuationOn, resolveContinuationLevel } from './lib/continuation-level.mjs';
import { evidenceDigest, executorLiveness, headCommit, reconcileFacts, resolveExecutor } from './lib/continue-claim.mjs';
import { captureWorkingTree } from './lib/peer-snapshot.mjs';
import { REVIEW_ATTEMPTS_KEY, applyReviewAttempt, decodeReviewAttempts, isReviewType, observeReviewGaps, outcomeOf, treeOf } from './lib/review-attempts.mjs';
import {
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
import {
  AdmissionError, LockHeldError, admissionWriterAlive, checkAdmission, joinAdmission, mainWorktreeRoot, processFingerprint,
  recordAdmissionWriter, releaseAdmission,
} from './lib/run-locks.mjs';
import { HOLD_PERSONA_CAPABILITY, HOLDS_CAPABILITY, HOLDS_PROTOCOL, isSafeSubtaskId, OPERATION_ID_RE } from './lib/holds-records.mjs';
import {
  branchLane, childOperationIds, closeRefusals, dispatchHandedOver, endedMacroHolds, handDispatchRefusal, HoldRefusal, markProblem, orphanStale, publishDispatchMark, rebindRefusals,
  retireMacroHolds, retireSubtaskHolds, withdrawDispatchMark,
} from './lib/hold-ops.mjs';
import { activateHolds, engineerHoldProblem } from './lib/hold-activation.mjs';
import { holdGate } from './lib/hold-ops.mjs';
import { branchWorkflows, openOperations } from './lib/holds.mjs';
import { applyInstructions, boundaryState, plainAppend, reconcileReceipts, sweepInstructions } from './lib/instruct-apply.mjs';
import { readInstructions } from './lib/instructions.mjs';
import {
  APPROVAL_ID_KEY, REBIND_KEY, REBINDABLE_FIELDS, deliveryHeading, deliveryNote, deriveRebindView, digestOf, holdsDeliveryNote,
  acknowledgeInRecord, archivedExit, copiesRefusal, isEmptyRecord, newApprovalId, newDeliveryId, parseRebindRecord, rebindingVerdict, serializeRebindRecord,
  stampMatches, vouchVerdict, wordsDigest, wordsOf,
} from './lib/rebind.mjs';
import { moveCutover, moveRollback, planCutover, planRollback, verifyCutover } from './lib/cutover.mjs';
import { laneAdvice, laneAdviceLine } from './lib/lane-advice.mjs';
import { localizeCommand, sessionAdvice, sessionAdviceFromInput } from './lib/session-advice.mjs';
import { MACRO_BOUNDARIES, allStops, callerEnvironment, checkAdviceHints, continueCheckAnswer, continueCheckExit, continueCheckText } from './lib/continue-check.mjs';
import { readContextReading } from './lib/context-reading.mjs';
import { parseCommandArguments, readCommandArguments } from './lib/command-args.mjs';
import { macroInDefaultRoot, nextWorktreeProposal, worktreeProposalText } from './lib/worktree-proposal.mjs';
import { isCliEntry } from './lib/cli-entry.mjs';
import {
  RELEASE_EXIT, TMPDIR_HELP, executeAbandoned, executePrecondition, listDirs, makeDir, makeExit, makeLine, parseAgeDays, releaseDir, releaseLine, tmpdirArgProblem, writeFullySync,
} from './lib/agentic-dir.mjs';

// -----------------------------------------------------------------------------
// Constants — ADR-0018 §sub-decision-1 + §sub-decision-2

// ADR-0019 PR-B — schema bump 1.0 → 1.1. New workflows emit '1.1';
// existing '1.0' files read OK but mutations are refused (legacy
// archive + re-plan required). Engineer schema 1 / '1.1' / 2 still
// rejected — orchestrator and engineer namespaces stay separate.
//
// ADR-0063 D6 bumps the emit to '1.2' for the flat `plan_approval_*` and
// `awaiting_owner_*` scalars. Mutation helpers keep the disk-recorded schema:
// a '1.1' file that gains the new keys stays '1.1' (validation is per key).
//
// This Set documents the minors this build explicitly knows about. It is no
// longer the validateFrontmatter accept gate — that uses `isSupportedSchema`
// below (ADR-0028 §Forward-compat) so a 1.x reader meeting a 1.y file with
// y > x can still parse via the predicate's open-ended 1.x match.
export const SCHEMA_VERSION = '1.2';
export const SUPPORTED_SCHEMA_VERSIONS = new Set(['1.0', '1.1', '1.2']);

// ADR-0028 §Forward-compat (PR5 #356 ported from engineer) read-tolerance
// predicate. Accepts any `1.y` minor as a string (y ≥ 0, no leading
// zeros). Rejects unknown majors (`'2.0'`), the bare `'1'` (no minor
// digit), the number form of any value (orchestrator has emitted only
// the string form since '1.0'), and malformed strings.
//
// Difference from engineer's predicate (plugins/engineer/scripts/state.mjs
// `isSupportedSchema`): engineer accepts the legacy number `1` for
// pre-ADR-0017 files; orchestrator has no such legacy — every workflow
// since orchestrator's introduction at ADR-0018 has been schema `'1.0'`
// or `'1.1'` (string form). The predicate is therefore string-only.
export function isSupportedSchema(s) {
  if (typeof s !== 'string') return false;
  return /^1\.(0|[1-9]\d*)$/.test(s);
}

export const STATE_DIR_REL = '.agentic-plugins/state/orchestrator';
export const LEGACY_STATE_DIR_REL = '.claude/agentic-orchestrator';
export const WORKFLOW_DIR_REL = `${STATE_DIR_REL}/workflows`;
export const LEGACY_WORKFLOW_DIR_REL = `${LEGACY_STATE_DIR_REL}/workflows`;
export const CREATION_LOCK_REL = `${STATE_DIR_REL}/.creation-lock`;
export const LEGACY_CREATION_LOCK_REL = `${LEGACY_STATE_DIR_REL}/.creation-lock`;
// ADR-0019 PR-E §5 — auto-archive destination + macro terminal-phase
// whitelist. The phase set diverges from engineer's
// {commit-complete, summary-complete, fix-complete}: macro plans use
// {commit-complete (happy path via auto-terminal pass), finalized
// (/orchestrator:finalize), aborted (/orchestrator:abort)}.
export const ARCHIVE_DIR_REL = `${STATE_DIR_REL}/archive`;
export const LEGACY_ARCHIVE_DIR_REL = `${LEGACY_STATE_DIR_REL}/archive`;
export const MACRO_TERMINAL_PHASES = new Set([
  'commit-complete',
  'finalized',
  'aborted',
]);

// Retention cap on `ensemble_results` (mirrors engineer ADR-0017 §sub-4).
// Macro Plan-verify ensembles are typically fewer-but-higher-value, but
// we keep the same cap for cross-plugin operational consistency.
export const ENSEMBLE_RESULTS_RETENTION_CAP = 20;

const STALE_THRESHOLD_MS = 60_000;        // ADR-0011 §3 — lock staleness window
const RETRY_BACKOFF_MAX_MS = 5_000;       // ADR-0011 §3 step 2 — acquireLock budget

// orchestrator state supports a single macro verb. /orchestrator:next
// and /orchestrator:done are dispatch commands over plan.subtasks[],
// not additional state verbs.
const VALID_VERBS = new Set(['plan']);
const VALID_HOSTS = new Set(['claude', 'codex']);
// Auto-archive event was deferred from the orchestrator MVP; ADR-0019
// PR-E ships /orchestrator:finalize + /orchestrator:abort + macro
// auto-archive A1-A4, so 'archived' is now a recognized event. The
// orchestrator meta-command parity follow-up adds 'checkpointed' for
// /orchestrator:checkpoint while preserving macro schema boundaries.
const VALID_HOOK_EVENTS = new Set([
  'created',
  'updated',
  'snapshot',
  'resumed',
  'archived',
  'checkpointed',
]);
const VALID_SNAPSHOT_TRIGGERS = new Set(['pre-compact', 'stop']);

// ADR-0018 §sub-1 plan.subtasks[i].status enum, extended by ADR-0019 §2
// with two terminal-partial states (set by /orchestrator:finalize and
// /orchestrator:abort respectively in PR-E).
const VALID_SUBTASK_STATUSES = new Set([
  'pending',
  'blocked',
  'in_progress',
  'completed',
  // ADR-0019 PR-B
  'deferred',
  'abandoned',
]);

// ADR-0018 §sub-1 + ADR-0019 §2 plan.subtasks[i] field set. `verb`,
// `profile`, `topic` are 1.1-only fields; legacy 1.0 plans don't carry
// them (read-only path tolerates absence; the SCHEMA_VERSION-aware
// required check below enforces presence under 1.1).
const SUBTASK_KEYS = [
  'id',
  'label',
  'branch',
  'blocked_by',
  'status',
  'engineer_workflow_id',
  'commit',
  'pr_url',
  'closed_at',
  // ADR-0019 PR-B (1.1)
  'verb',
  'profile',
  'topic',
];
const SUBTASK_KEYS_SET = new Set(SUBTASK_KEYS);

// SUBTASK_REQUIRED_KEYS branch by schema version. Under 1.0 the legacy
// invariants (id / blocked_by / status) hold so existing files read
// without forced retroactive `verb`/`branch`. Under 1.1 the dispatch
// contract per ADR-0019 §1 needs `verb` (canonical 6-verb) and
// `branch` (git ref-format) at every subtask — those are REQUIRED.
const SUBTASK_REQUIRED_KEYS_BY_SCHEMA = Object.freeze({
  '1.0': new Set(['id', 'blocked_by', 'status']),
  '1.1': new Set(['id', 'blocked_by', 'status', 'verb', 'branch']),
  // ADR-0063 D6 — 1.2 adds top-level scalars only; the subtask shape is 1.1's.
  '1.2': new Set(['id', 'blocked_by', 'status', 'verb', 'branch']),
});

// Optional string-or-null subtask keys. Each is permitted to be absent
// or null when the subtask has not yet acquired the corresponding
// downstream artifact (engineer_workflow_id appears after dispatch,
// commit + closed_at after `done`). Under 1.0 `branch` is optional;
// under 1.1 it is required (so it is excluded from this set when
// validating 1.1 files — the validator runs the required-key check
// first which catches the omission).
const SUBTASK_OPTIONAL_KEYS = new Set([
  'label',
  'branch',
  'engineer_workflow_id',
  'commit',
  'pr_url',
  'closed_at',
  // ADR-0019 PR-B (1.1)
  'profile',
  'topic',
]);

// ADR-0019 §1 git ref-format gate for subtask branch names. Mirrors the
// full set of `git check-ref-format --branch` rules so peer-emitted
// plans don't ship branches that pass plan-set but fail at /next's
// `git switch`. Implemented in-process (no shell-out) per the
// validator's self-contained boundary.
//
// Rules (per git-check-ref-format(1)):
//   1. No slash-separated component begins with '.' or ends with '.lock'
//   2. No '..' anywhere
//   3. No ASCII control chars (< \x20 or \x7f), space, '~', '^', ':'
//   4. No '?', '*', '['
//   5. Cannot begin/end with '/' or have consecutive '/'
//   6. Cannot end with '.'
//   7. Cannot contain '@{'
//   8. Cannot be the single character '@'
//   9. Cannot contain '\\'
//   10. Cannot begin with '-' (branch-specific rule)
//   11. Cannot be 'HEAD' (branch-specific rule)
const INVALID_BRANCH_CHARS = /[\x00-\x1f\x7f \s~^:?*\[\\]/;
function isValidGitBranchSegment(name) {
  if (typeof name !== 'string' || name.length === 0) return false;
  // Branch-specific: cannot be 'HEAD' or start with '-'
  if (name === 'HEAD') return false;
  if (name.startsWith('-')) return false;
  // Cannot begin/end with '/', cannot end with '.', cannot have '..'
  if (name.startsWith('/')) return false;
  if (name.endsWith('/')) return false;
  if (name.endsWith('.')) return false;
  if (name.includes('..')) return false;
  // Cannot have '@{' sequence or be lone '@'
  if (name === '@') return false;
  if (name.includes('@{')) return false;
  // Cannot have consecutive '/'
  if (name.includes('//')) return false;
  // Disallowed chars anywhere
  if (INVALID_BRANCH_CHARS.test(name)) return false;
  // Per-component checks: no segment begins with '.' or ends with '.lock'
  const components = name.split('/');
  for (const c of components) {
    if (c.length === 0) return false;            // catches empty segments
    if (c.startsWith('.')) return false;          // segment-level leading dot
    if (c.endsWith('.lock')) return false;        // segment-level .lock suffix
  }
  return true;
}

// ADR-0019 §2 — engineer canonical 6-verb whitelist. Subtask `verb`
// must be one of these under 1.1 so /orchestrator:next can dispatch
// against the matching engineer command (PR-D).
const VALID_SUBTASK_VERBS = new Set([
  'investigate',
  'frame',
  'decide',
  'compose',
  'critique',
  'refine',
]);

// ADR-0063 D6 schema 1.2 — the flat `plan_approval_*` and `awaiting_owner_*`
// scalars. The owner gates here are the macro's subset of ADR-0063 D4; the
// engineer workflow stores the others. Both macro gates are about the plan's
// approval, so either one exists only while the plan is pending approval.
export const VALID_PLAN_APPROVAL_STATUSES = new Set(['pending', 'approved']);
export const VALID_MACRO_OWNER_GATES = new Set(['plan-approval', 'plan-conflict']);
// A pointer is a repo-relative `path#anchor`, never free text: this fixes the
// charset (no whitespace) and the shape. validateAwaitingOwnerPointer also
// refuses a leading `/` and any `..`. Same form as the engineer's pointer.
const AWAITING_OWNER_POINTER_RE = /^[A-Za-z0-9._/-]+#[A-Za-z0-9._/-]+$/;
const AWAITING_OWNER_KEYS = ['awaiting_owner_gate', 'awaiting_owner_since', 'awaiting_owner_pointer'];
// ADR-0067 Decision 8 — plan-conflict records the run id of the Plan-verify
// synthesis that set it, `awaiting_owner_run_id`, which binds the macro's
// consensus task file to its gate. Optional, outside the all-or-none triple:
// plan-approval, and a plan-conflict raised by hand, carry none.
const AWAITING_OWNER_RUN_ID = 'awaiting_owner_run_id';
// C132 — the plan finalize's machine records, so a rerun decides from
// frontmatter and never from note prose. Optional run ids, absent = none, each
// written under the macro's file lock and kept by every later write:
//   - phase_note_run_ids: the runs whose phase note an `append --run-id`
//     wrote, oldest first, separated by one space (a run id holds none). An
//     append keyed by a listed run writes nothing. One string scalar, so an
//     older reader's forward-compat carrier keeps it as written. It keeps the
//     latest PHASE_NOTE_RUN_IDS_MAX runs; a macro sees a handful.
//   - plan_conflict_cleared_run_id: the run of the plan-conflict gate the
//     owner last cleared (awaiting-owner-clear). A clear of a gate that names
//     no run leaves it as it was. consensus-task refuses that run under the
//     lock: the owner decided its conflict.
const PHASE_NOTE_RUN_IDS = 'phase_note_run_ids';
const PHASE_NOTE_RUN_IDS_MAX = 64;
const phaseNoteRunIds = (fm) => (typeof fm[PHASE_NOTE_RUN_IDS] === 'string' && fm[PHASE_NOTE_RUN_IDS] !== '' ? fm[PHASE_NOTE_RUN_IDS].split(' ') : []);
const PLAN_CONFLICT_CLEARED_RUN_ID = 'plan_conflict_cleared_run_id';
// A run id as the gate records it and a task file's name carries it: no `.`,
// so a live name never equals a retired `<id>.<run>.resolved.md` one.
const CONSENSUS_RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export function isSafeConsensusRunId(runId) {
  return typeof runId === 'string' && CONSENSUS_RUN_ID_RE.test(runId);
}
const CONSENSUS_WORKFLOW_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
// sha256, lowercase hex — what computePlanHash returns.
const PLAN_HASH_RE = /^[0-9a-f]{64}$/;
// The subtask fields the plan hash covers: SUBTASK_KEYS minus the ones that
// change while the plan executes (status, engineer_workflow_id, commit,
// pr_url, closed_at). Approving a plan approves these.
const PLAN_HASH_SUBTASK_KEYS = ['id', 'label', 'branch', 'blocked_by', 'verb', 'profile', 'topic'];
// Anchors of the pointers this script writes into its own macro file.
const MACRO_PLAN_ANCHOR = 'macro-plan';
const ENSEMBLE_SYNTHESIS_ANCHOR = 'ensemble-synthesis';
// The Plan-verify verdicts /orchestrator:plan records (commands/plan.md).
const PLAN_VERIFY_VERDICTS = new Set(['pass', 'concerns', 'conflict']);

// ADR-0063 §0.2 env contract — autopilot mode is on only when
// AGENTIC_AUTOPILOT holds a well-formed run id, so an empty or accidental
// global export cannot flip a gate. Each plugin carries its own copy of this
// predicate (no cross-plugin import, ADR-0010 §5);
// tests/plugin-shape/test-autopilot-enum-parity.mjs keeps the copies equal.
export function isAutopilotRun(env = process.env) {
  return /^autopilot-\d{8}T\d{6}Z-[0-9a-f]{6}$/.test(env?.AGENTIC_AUTOPILOT ?? '');
}

// JSON with object keys sorted at every level and no whitespace, so the text
// of a value does not depend on the order its keys were written in.
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * ADR-0063 D6 — the hash an approval binds to: sha256 over the canonical JSON
 * of `plan.subtasks[]` in array order, each subtask projected to the fields
 * the plan decides (PLAN_HASH_SUBTASK_KEYS). A field that is absent or null
 * is left out, because the serializer drops a null optional field, so the
 * hash of a plan is the same before and after it is written. Reordering the
 * subtasks changes the hash; progress (status and the recorded provenance)
 * does not. The orchestrator is the only implementation; other plugins ask
 * this CLI (`plan-hash`, `next-ready`) rather than recompute it.
 */
export function computePlanHash(subtasks) {
  return createHash('sha256').update(canonicalJson(planHashProjection(subtasks)), 'utf8').digest('hex');
}

// What computePlanHash hashes, in the order it hashes it. `plan-hash` prints
// it, so the owner approves the fields the hash covers.
function planHashProjection(subtasks) {
  if (!Array.isArray(subtasks)) {
    throw new Error('computePlanHash: subtasks must be an array');
  }
  return subtasks.map((s, idx) => {
    if (typeof s !== 'object' || s === null || Array.isArray(s)) {
      throw new Error(`computePlanHash: subtasks[${idx}] must be an object`);
    }
    const out = {};
    for (const k of PLAN_HASH_SUBTASK_KEYS) {
      if (s[k] !== undefined && s[k] !== null) out[k] = s[k];
    }
    return out;
  });
}

/**
 * ADR-0063 D6 — the approval facts a dispatcher needs, without recomputing
 * the hash itself: `status` is `approved`, `pending`, or `absent` (a macro no
 * 1.2 writer has planned or approved), and `hash_ok` says whether the approved
 * hash still matches the plan (null unless approved).
 */
export function planApprovalState(frontmatter) {
  const status = frontmatter?.plan_approval_status;
  if (status !== 'approved' && status !== 'pending') return { status: 'absent', hash_ok: null };
  if (status === 'pending') return { status, hash_ok: null };
  const subtasks = Array.isArray(frontmatter?.plan?.subtasks) ? frontmatter.plan.subtasks : [];
  return { status, hash_ok: frontmatter.plan_approval_plan_hash === computePlanHash(subtasks) };
}

/**
 * ADR-0063 D4 rule 3 — the approval gate of /orchestrator:next, decided from
 * planApprovalState so no dispatcher compares hashes itself. Under an
 * autopilot run (isAutopilotRun) only a plan approved at its current hash is
 * dispatched; any other plan, one with no approval recorded included, is
 * refused with the halt reason `plan-unapproved`. An interactive dispatch is
 * never refused (owner decision D3): it warns, in one line, when the plan is
 * pending approval or has changed since it was approved, and says nothing for
 * an approved plan or for a macro no 1.2 writer has planned, which dispatches
 * as it did before approvals existed. `lines` are for the caller's stderr;
 * `pointer` is where the owner acts.
 *
 * `selected` is the subtask the caller is about to dispatch, as it read it
 * before this check. The approval covers the plan read here, so under
 * autopilot the selected subtask must also match this plan's entry for its id
 * in every field the hash covers: a plan rewritten and approved between the
 * selection and this check would otherwise pass, and the caller would
 * dispatch fields the owner never approved.
 */
export function planApprovalGate({ frontmatter, workflowPath, host, selected, env = process.env }) {
  validateHost(host);
  if (typeof selected !== 'object' || selected === null || Array.isArray(selected) || typeof selected.id !== 'string') {
    throw new Error('approval-gate: the selected subtask must be a JSON object with a string id');
  }
  const approval = planApprovalState(frontmatter);
  const autopilot = isAutopilotRun(env);
  const pointer = frontmatter?.awaiting_owner_pointer ?? macroPointer(workflowPath, MACRO_PLAN_ANCHOR);
  const approved = approval.status === 'approved' && approval.hash_ok === true;
  const subtasks = Array.isArray(frontmatter?.plan?.subtasks) ? frontmatter.plan.subtasks : [];
  const current = subtasks.find((s) => s?.id === selected.id);
  const selectedInPlan = current !== undefined
    && canonicalJson(planHashProjection([current])) === canonicalJson(planHashProjection([selected]));
  if ((approved && (selectedInPlan || !autopilot)) || (!autopilot && approval.status === 'absent')) {
    return { verdict: 'proceed', reason: null, autopilot, approval, pointer, lines: [] };
  }
  const sigil = host === 'codex' ? '$' : '/';
  if (approved) {
    // Only an autopilot run gets here: the plan is approved, but not with the
    // subtask as it was selected.
    return {
      verdict: 'refuse', reason: 'plan-unapproved', autopilot, approval, pointer,
      lines: [
        `✗ plan-unapproved — an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}) dispatches only ` +
          `a subtask of the plan the owner approved, and subtask ${selected.id} as selected is not in it: ` +
          'the plan changed after the subtask was selected (ADR-0063 D4).',
        `  Pointer: ${pointer}. Run ${sigil}orchestrator:next again; it selects from the plan as approved.`,
      ],
    };
  }
  const approve = `${sigil}orchestrator:approve --workflow=${basename(workflowPath, '.md')}`;
  let state;
  if (approval.status === 'pending') {
    state = `is pending approval (awaiting_owner_gate=${frontmatter.awaiting_owner_gate})`;
  } else if (approval.status === 'approved') {
    state = `has changed since it was approved at ${frontmatter.plan_approval_approved_at}`;
  } else {
    state = 'has no approval recorded';
  }
  const owner = frontmatter?.awaiting_owner_gate === 'plan-conflict'
    ? `settles the Plan-verify conflict (revises the plan with ${sigil}orchestrator:plan, or clears ` +
      `the conflict with state.mjs awaiting-owner-clear --gate plan-conflict), then approves the plan with ${approve}`
    : `reviews the plan and approves it with ${approve}`;
  if (autopilot) {
    return {
      verdict: 'refuse', reason: 'plan-unapproved', autopilot, approval, pointer,
      lines: [
        `✗ plan-unapproved — an autopilot run (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}) dispatches only ` +
          `a plan the owner approved at its current hash, and this plan ${state} (ADR-0063 D4).`,
        `  Pointer: ${pointer}. The owner ${owner}; the run can then resume.`,
      ],
    };
  }
  return {
    verdict: 'warn', reason: 'plan-unapproved', autopilot, approval, pointer,
    lines: [
      `⚠ This plan ${state}; dispatching anyway, which an autopilot run would refuse (${pointer}). ` +
        `The owner ${owner}.`,
    ],
  };
}

// -----------------------------------------------------------------------------
// Path helpers

const STATE_HOMES = Object.freeze({
  canonical: {
    home: 'canonical',
    stateDirRel: STATE_DIR_REL,
    workflowDirRel: WORKFLOW_DIR_REL,
    archiveDirRel: ARCHIVE_DIR_REL,
    creationLockRel: CREATION_LOCK_REL,
    peerRunsDirRel: `${STATE_DIR_REL}/peer-runs`,
    // ADR-0067 Decision 8 — the consensus task files of a plan-conflict.
    consensusDirRel: `${STATE_DIR_REL}/consensus`,
  },
  legacy: {
    home: 'legacy',
    stateDirRel: LEGACY_STATE_DIR_REL,
    workflowDirRel: LEGACY_WORKFLOW_DIR_REL,
    archiveDirRel: LEGACY_ARCHIVE_DIR_REL,
    creationLockRel: LEGACY_CREATION_LOCK_REL,
    peerRunsDirRel: `${LEGACY_STATE_DIR_REL}/peer-runs`,
    consensusDirRel: `${LEGACY_STATE_DIR_REL}/consensus`,
  },
});

function assertAbsoluteRepoRoot(repoRoot, fnName = 'repoRoot') {
  if (!isAbsolute(repoRoot)) {
    throw new Error(`${fnName} must be absolute: ${repoRoot}`);
  }
}

function statePaths(repoRoot, home = 'canonical') {
  assertAbsoluteRepoRoot(repoRoot);
  const spec = STATE_HOMES[home];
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

export async function resolveWorkflowStorage(repoRoot, { mode = 'read' } = {}) {
  assertAbsoluteRepoRoot(repoRoot);
  const canonicalHasState = await stateHomeHasState(repoRoot, 'canonical');
  const legacyHasState = await stateHomeHasState(repoRoot, 'legacy');
  if (mode === 'write' && canonicalHasState && legacyHasState) {
    throw new Error(
      `Workflow storage migration blocked: both ${STATE_DIR_REL} and ` +
        `${LEGACY_STATE_DIR_REL} contain orchestrator state. Migrate or ` +
        `reconcile the legacy home before ordinary workflow writes.`,
    );
  }
  const home = canonicalHasState ? 'canonical' : (legacyHasState ? 'legacy' : 'canonical');
  return {
    ...statePaths(repoRoot, home),
    canonicalHasState,
    legacyHasState,
  };
}

// The home a macro file sits in and the state root that holds it (ADR-0067
// Decision 1(b)): the root its archive, locks and peer runs derive from. It is
// never a checkout: git facts come from the checkout a command runs in.
function inferStorageFromWorkflowPath(workflowPath) {
  const text = String(workflowPath);
  const canonicalNeedle = '/.agentic-plugins/state/orchestrator/';
  const legacyNeedle = '/.claude/agentic-orchestrator/';
  const canonicalIndex = text.indexOf(canonicalNeedle);
  if (canonicalIndex >= 0) {
    return { home: 'canonical', stateRoot: text.slice(0, canonicalIndex) };
  }
  const legacyIndex = text.indexOf(legacyNeedle);
  if (legacyIndex >= 0) {
    return { home: 'legacy', stateRoot: text.slice(0, legacyIndex) };
  }
  return null;
}

// The home a macro file sits in and the state root holding it,
// `{ home, stateRoot }`, or null when the path is under no state home: the
// home its archive, locks and peer runs derive from (ADR-0067 Decision 4,
// item 2).
export function workflowStorage(workflowPath) {
  const inferred = inferStorageFromWorkflowPath(resolvePath(String(workflowPath)));
  return inferred && inferred.stateRoot.length > 0 ? inferred : null;
}

// The state root holding a macro file (ADR-0067 Decision 1(c)): a pointer
// into the record is spelled relative to it. Null when the path is under no
// state home.
export function workflowStateRoot(workflowPath) {
  return workflowStorage(workflowPath)?.stateRoot ?? null;
}

// ADR-0067 Decision 1(a) — the checkout a command runs in, or null when it
// cannot be told (lib/state-root.mjs).
export { commandCheckout };

// -----------------------------------------------------------------------------
// ADR-0067 — the read set, one writable copy, and the creation locks

// Where existing records are found: the default state root first, then the
// checkout when it is another directory (Decision 1(a)). AGENTIC_STATE_BASE
// and the shared-creation switch never narrow it.
function lookupRoots(repoRoot) {
  assertAbsoluteRepoRoot(repoRoot);
  return readSet(repoRoot);
}

/**
 * ADR-0067 Decision 4, item 2 — one writable copy. Every write to an existing
 * macro goes through `withFileLock`, which, holding the file's lock, refuses a
 * path whose last component is a symbolic link (the atomic replace would turn
 * the alias into a second copy); a macro in a `workflows/` home whose workflow
 * id is also held by a second file, under its name or another, in any home of
 * any root of the repository (the read set and every worktree's own homes);
 * and a macro whose integration branch has a second active macro in the read
 * set of the root holding it or of the checkout the command runs in
 * (Decision 2; Decision 4, item 1). A directory or a file that cannot be read,
 * or worktrees git cannot list, refuse too: the copy may be there.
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
        'the alias into a second copy of the macro. Write the file it names (ADR-0067 Decision 4, item 2).',
    );
  }
  if (basename(dirname(absolute)) !== 'workflows') return;
  const inferred = inferStorageFromWorkflowPath(absolute);
  if (!inferred || inferred.stateRoot.length === 0) return;
  // The frontmatter only, from a regular file opened without blocking: a FIFO
  // in the macro's place is refused, never waited on.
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
    dirs: repositoryRoots(inferred.stateRoot).flatMap((root) =>
      Object.keys(STATE_HOMES).map((home) => workflowDir(root, { home }))),
  });
  if (copies.length === 0) {
    const branch = extractFrontmatterBranch(text);
    // Throws, naming both files, when the integration branch has a second one.
    if (branch) await findActiveWorkflowByBranchInRoots(writerRoots(inferred.stateRoot), branch);
  }
  if (copies.length > 0) {
    throw new Error(
      `Ambiguous orchestrator workflow storage: ${name} is held by ${copies.length + 1} files: ` +
        `${[absolute, ...copies].map((f) => JSON.stringify(f)).join(', ')}. One macro has one writable copy ` +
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
  return withDirectoryLock(defaultRoot, () => withDirectoryLock(storage.stateRoot, fn, { storage }), { storage: repoStorage });
}

/**
 * ADR-0031 amendment — fire the orchestrator activation sidecar for a macro
 * whose must-run completion mutation just landed (the file lock has released).
 * Lazy dynamic import: a static `state.mjs -> session-handoff.mjs` import would
 * cycle (session-handoff imports state), and a top-level await of a
 * back-importing module can deadlock settlement, so the import stays inside this
 * async fn. Fail-closed + non-fatal: never throws; the sidecar writes only
 * stderr + a projection file, never stdout (the completion scripts' stdout
 * contracts are load-bearing). Shared by setMacroTerminal + updateSubtask so the
 * two macro terminal surfaces fire identically.
 */
async function fireMacroHandoffSidecar(workflowPath, host) {
  try {
    const inferred = inferStorageFromWorkflowPath(workflowPath);
    if (!inferred) return;
    // ADR-0067 Decision 1(a) — the slot belongs to the checkout the command
    // runs in, not to the root that holds the macro.
    const { stateRoot, home } = inferred;
    const repoRoot = commandCheckout(stateRoot);
    // A checkout that cannot be told writes no slot: the storage root's
    // would be another checkout's.
    if (repoRoot === null) {
      process.stderr.write(
        'orchestrator: handoff slot not written: the checkout this command runs in cannot be told ' +
          '(git failed); the terminal write has landed (ADR-0067 Decision 1(a)).\n',
      );
      return;
    }
    const projectionFile = join(statePaths(repoRoot, home).root, 'last-session-handoff.json');
    const { emitTerminalHandoffSidecar } = await import('./session-handoff.mjs');
    // Project the EXACT macro just terminalized (by path), not whatever is
    // active on the current checkout branch — these mutations can be invoked
    // cross-branch on an explicit workflowPath.
    // ADR-0039 — thread host so the code-synthesized footer localizes its
    // commands (claude|codex); both macro terminal surfaces carry it.
    await emitTerminalHandoffSidecar({ repoRoot, workflowPath, projectionFile, host });
  } catch {
    // non-fatal: the terminal write already landed; the sidecar must never
    // break a macro completion (ADR-0031 amendment).
  }
}

// -----------------------------------------------------------------------------
// ID generation per ADR-0018 §sub-1
//
// workflow_id format: `macro-<verb>-<isoCompact>-<6hex>`. The `macro-`
// prefix distinguishes orchestrator workflow_ids from engineer ones at
// a glance (engineer uses `<verb>-<isoCompact>-<6hex>`).

export function generateWorkflowId(verb, { now = new Date(), randomSource = randomBytes } = {}) {
  if (!VALID_VERBS.has(verb)) {
    throw new Error(
      `Invalid verb: ${verb}. Must be one of ${[...VALID_VERBS].join(', ')} (orchestrator MVP supports 'plan' only).`,
    );
  }
  const iso = now.toISOString();
  const compact = iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const shortid = randomSource(3).toString('hex');
  return `macro-${verb}-${compact}-${shortid}`;
}

// -----------------------------------------------------------------------------
// Lock ownership protocol per ADR-0011 §3 — verbatim mirror from
// plugins/engineer/scripts/state.mjs (no orchestrator-specific divergence).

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

    const status = await checkLockStaleness(lockPath, { now, sleep });
    if (status === 'gone') continue;
    if (status === 'stale') {
      const reclaimed = await tryReclaimByRename(lockPath, myToken, { randomSource });
      if (reclaimed) return myToken;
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
    if (err.code === 'ENOENT') return true;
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
// Atomic write — temp file + fsync + rename per ADR-0011 §3 step 3-5.

async function atomicWrite(targetPath, contents, ownership = null) {
  const tmpPath = `${targetPath}.${pid}.${randomBytes(4).toString('hex')}.tmp`;
  const handle = await open(tmpPath, 'wx', 0o600);
  try {
    await handle.writeFile(contents, { encoding: 'utf8' });
    await handle.sync();
  } finally {
    await handle.close();
  }
  if (ownership) {
    const { lockPath, token } = ownership;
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
 * `{ lockPath, token }` so it can pass ownership into `atomicWrite()`
 * for pre-commit recheck. Used for appends / snapshot updates /
 * frontmatter edits to an existing workflow file.
 */
export async function withFileLock(workflowPath, fn) {
  const lockPath = fileLockPath(workflowPath);
  const token = await acquireLock(lockPath);
  let releaseOk = false;
  try {
    // ADR-0067 Decision 4, item 2 — checked holding the lock, so a copy that
    // appears while this writer waits for it is seen.
    await assertSingleCopy(workflowPath);
    const result = await fn({ lockPath, token });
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
// Discovery — per-branch single-active invariant per ADR-0018 §sub-2.

/**
 * List workflow files (just `.md`, not `.md.lock` or `.md.tmp`) under
 * the workflows directory. Caller is responsible for holding the
 * directory-level lock if exclusivity matters.
 */
export async function listWorkflowFiles(repoRoot) {
  // ADR-0067 Decision 1(a): both homes of every root of the read set, not the
  // home resolveWorkflowStorage selects: an active macro in the legacy home
  // stays listed while the canonical home holds only archive or peer state.
  return listWorkflowFilesAllHomes(repoRoot);
}

// The files of `dirs` whose names `keep` accepts, in that order, each
// directory's sorted, one entry per physical file, under the name that is not
// a link, else the first: the read set's default state root comes first, so
// of two plain names (a symlinked home) that one is kept (ADR-0067 Decision 4,
// items 1 and 2).
async function workflowFilesIn(dirs, keep = (name) => name.endsWith('.md') && !name.endsWith('.md.tmp')) {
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
      if (!keep(name)) continue;
      const file = join(dir, name);
      // A FIFO, a device or a directory under a workflow name is refused, as
      // runtime's readers refuse it (ADR-0067 Decision 4, item 1): the Stop's
      // sweep would otherwise wait on it.
      const problem = workflowEntryProblem(file);
      if (problem === 'gone') continue;
      if (problem !== null) {
        throw new Error(
          `orchestrator workflow home ${safeFilename(dir)}: ${name} is ${problem}. Remove it, or replace it with the workflow file (ADR-0067 Decision 4, item 1).`,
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
 * List workflow files (`.md` only) across BOTH the canonical and legacy
 * workflow homes. Unlike `listWorkflowFiles` (which resolves a single home via
 * `resolveWorkflowStorage`, preferring canonical in read mode), this is the
 * fail-closed-across-homes lister used by `findMacroBySubtaskBranch`: a macro
 * referenced by a subtask branch can live in either home, and a canonical+legacy
 * split must surface as an ambiguity rather than silently preferring canonical
 * (mirrors `findActiveWorkflowByBranch`'s both-homes scan; the ADR-0031
 * session-handoff projection depends on this lookup being fail-closed across
 * homes). ENOENT on either home is a clean skip.
 */
async function listWorkflowFilesAllHomes(repoRoot) {
  // ADR-0067 Decision 1(a): both homes of every root of the read set.
  return workflowFilesIn(lookupRoots(repoRoot).flatMap((root) => [
    workflowDir(root, { home: 'canonical' }),
    workflowDir(root, { home: 'legacy' }),
  ]));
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
        if (raw.startsWith('"') && raw.endsWith('"')) {
          try {
            return JSON.parse(raw);
          } catch {
            return null;
          }
        }
        return raw;
      }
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
// macro; the name that is not a link is kept, so a writer is handed the file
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

// The active macro on `branch` across `roots`. One physical file reached twice
// counts once, under the name that is not a link, as within a home; two
// distinct files are an error naming both, never a choice (ADR-0067 Decision
// 1(a): one active macro per integration branch per repository).
async function findActiveWorkflowByBranchInRoots(roots, branch) {
  const found = [];
  for (const root of roots) {
    const file = await findActiveWorkflowByBranchInRoot(root, branch);
    if (file) addPhysicalMatch(found, file);
  }
  if (found.length <= 1) return found[0] ?? null;
  throw new Error(
    `Ambiguous orchestrator workflow storage: ${found.length} active workflows on branch ` +
      `${JSON.stringify(branch)}: ${found.map((f) => JSON.stringify(f)).join(', ')}. One active macro per ` +
      'integration branch holds across the state root and every checkout (ADR-0018 §sub-2, ADR-0067 ' +
      'Decision 1(a)): finish, finalize or archive one of them (docs/runbooks/state-root-cutover.md).',
  );
}

export async function findActiveWorkflowByBranch(repoRoot, branch) {
  if (!branch) return null;
  return findActiveWorkflowByBranchInRoots(lookupRoots(repoRoot), branch);
}

async function findActiveWorkflowByBranchInRoot(repoRoot, branch) {
  const canonical = await findActiveWorkflowByBranchInDir(
    workflowDir(repoRoot, { home: 'canonical' }),
    branch,
  );
  const legacy = await findActiveWorkflowByBranchInDir(
    workflowDir(repoRoot, { home: 'legacy' }),
    branch,
  );
  // Both homes holding it is the dual-home ambiguity even when one home links
  // to the other: writes there are refused (resolveWorkflowStorage), and the
  // runtime readers report it the same way (ADR-0067 Decision 4, item 1).
  if (canonical && legacy) {
    throw new Error(
      `Ambiguous orchestrator workflow storage: both ${WORKFLOW_DIR_REL} and ` +
        `${LEGACY_WORKFLOW_DIR_REL} contain an active workflow on branch ` +
        `${JSON.stringify(branch)}. Reconcile or migrate before continuing.`,
    );
  }
  return canonical ?? legacy;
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

/**
 * ADR-0019 §1 lines 187-213 — branch-agnostic macro lookup. Scans
 * every active orchestrator workflow file under BOTH workflow homes
 * (canonical + legacy) for the one whose `plan.subtasks[i].branch`
 * matches the supplied branch. Both homes are scanned so a canonical+legacy
 * split surfaces as an ambiguity (fail-closed) instead of silently
 * preferring one home.
 *
 * Used by `/orchestrator:next` and `/orchestrator:done` AFTER the user
 * has been switched to a subtask branch: `findActiveWorkflowByBranch`
 * keys on the macro's own `git_baseline.branch`, which no longer
 * matches the current branch once the runbook has switched. This
 * function bridges the gap by indexing into the macro plan's
 * subtasks[] table instead.
 *
 * Fail-closed uniqueness rule (ADR-0019 §1):
 *   - 0 match → returns null. Callers should surface "no macro
 *     workflow references this branch — use `--workflow <id>` to
 *     specify".
 *   - 1 match → returns the absolute path.
 *   - 2+ match → throws "ambiguous: branch <name> appears in macro
 *     workflows <id-A>, <id-B>; use `--workflow <id>` to specify".
 *     This prevents writes from landing on the wrong parent when the
 *     same branch name happens to appear in two separate non-archived
 *     macro plans.
 *
 * Archived workflows under `archive/` are NOT scanned — by design,
 * archived macros are frozen and do not participate in active dispatch.
 *
 * Empty / null / non-string branch returns null (defensive: callers
 * that probe with an empty branch get a clean miss rather than a
 * sentinel error).
 *
 * @param {string} repoRoot
 * @param {?string} branch
 * @returns {Promise<?string>}
 */
export async function findMacroBySubtaskBranch(repoRoot, branch) {
  if (typeof branch !== 'string' || branch.length === 0) return null;
  // Scan BOTH workflow homes (canonical + legacy). A single-home scan would
  // silently prefer canonical and miss a legacy macro, or pick a canonical
  // match while a legacy duplicate exists — breaking the fail-closed
  // uniqueness rule the ADR-0031 projection relies on.
  const files = await listWorkflowFilesAllHomes(repoRoot);
  const matching = [];
  for (const file of files) {
    let fm;
    try {
      // Through the frontmatter only, and regular files only: a FIFO is
      // refused, never waited on, and a long body is never read (ADR-0067
      // Decision 4, items 1 and 2).
      const text = readFrontmatterText(file);
      if (text === null) throw new Error('not a regular file');
      fm = parseWorkflowFile(text).frontmatter;
    } catch (err) {
      // Gone since the listing: an archive moved it, so it is not active.
      if (err?.code === 'ENOENT') continue;
      // Fail-closed on parse failure (Codex P2 finding): a corrupt or
      // unreadable workflow file COULD be the matching macro, or one of
      // two ambiguous macros referencing this branch. Silently skipping
      // it would let a different file win the lookup and produce a
      // wrong-parent writeback. Surface the corruption to the user so
      // they can reconcile (repair the file or archive it).
      throw new Error(
        `findMacroBySubtaskBranch: cannot parse workflow file ${safeFilename(file)} ` +
          `(${err?.message ?? err}). Branch-agnostic macro lookup must fail-closed ` +
          `on corruption (ADR-0019 §1 fail-closed uniqueness). Repair or archive ` +
          `the corrupt workflow file before re-running /orchestrator:next or /done.`,
      );
    }
    const subtasks = fm?.plan?.subtasks;
    if (!Array.isArray(subtasks)) continue;
    for (const s of subtasks) {
      if (s && typeof s === 'object' && s.branch === branch) {
        matching.push(file);
        break;
      }
    }
  }
  if (matching.length === 0) return null;
  if (matching.length === 1) return matching[0];
  // 2+ match — ambiguous. List the involved workflow ids in the
  // diagnostic so the user can pick the right `--workflow <id>`.
  const ids = matching.map((f) => f.split('/').pop().replace(/\.md$/, ''));
  throw new Error(
    `findMacroBySubtaskBranch: ambiguous — branch ${JSON.stringify(branch)} ` +
      `appears in macro workflows ${ids.map((i) => JSON.stringify(i)).join(', ')}; ` +
      `use \`--workflow <id>\` to specify which macro the dispatch should target.`,
  );
}

// -----------------------------------------------------------------------------
// Frontmatter parse / serialize — orchestrator schema '1.0'

const FRONTMATTER_KEY_ORDER = [
  'schema',
  'workflow_id',
  'workflow_type',
  'original_request',
  'started_at',
  'updated_at',
  'repo_root',
  'git_baseline',
  'current_phase',
  'next_action',
  'plan',
  'host_history',
  'last_snapshot',
  // Orchestrator meta-command parity — same additive checkpoint shape
  // as engineer ADR-0017 §sub-decision-2, scoped to macro workflows.
  'latest_checkpoint',
  'pending_ensemble',
  'ensemble_results',
  // ADR-0019 PR-B (1.1) — optional top-level boolean. Set by
  // /orchestrator:finalize / /orchestrator:abort (PR-E) or
  // auto-set when all subtasks become terminal (parent-writeback
  // auto-terminal pass per ADR-0019 §4 step 7). Required by §5 A1
  // gate for orchestrator stop-archive.
  'terminal_marker',
  // ADR-0063 D6 (1.2) — optional flat scalars, absent = null. They sit at
  // the tail, after terminal_marker, which is where a 1.1 reader's
  // forward-compat carrier writes keys it does not know, so a 1.1 reader's
  // write leaves them in place.
  'plan_approval_status',
  'plan_approval_approved_at',
  'plan_approval_plan_hash',
  'awaiting_owner_gate',
  'awaiting_owner_since',
  'awaiting_owner_pointer',
  // ADR-0067 Decision 8 — the run id plan-conflict records. Last, for the
  // same carrier reason: a reader that does not know it re-emits it after
  // every key it knows, in place.
  'awaiting_owner_run_id',
  // C132 — the plan finalize's records, after it for the same reason.
  'phase_note_run_ids',
  'plan_conflict_cleared_run_id',
  // ADR-0068 Decision 8 — the approval's id and its record of rebindings
  // (lib/rebind.mjs), two scalars, last for the same reason. Neither fails a
  // read: a record that cannot be read binds nothing, and the next approval
  // replaces it.
  'plan_approval_id',
  'plan_rebindings',
  // C163 A1a (ADR-0023, implementation note of 2026-11-05) — one outcome per
  // review attempt (the plan's plan-verify): the JSON text of one document in
  // a double-quoted scalar (lib/review-attempts.mjs, a byte copy of the
  // persona-pipeline source), last for the same carrier reason. It stays
  // text, so a document this reader cannot use never fails a read.
  'review_attempts',
  // ADR-0074 Decision 7, item 2 (implementation note of 2026-12-06) — the
  // macro's continuation records (lib/continuation-records.mjs, a byte copy
  // of the persona-pipeline source), read before any writer emits them:
  // `revision`, a flat integer, and `continue_claim`, one JSON document in
  // a double-quoted scalar that stays text, so a document this reader cannot
  // use never fails a read. Last, for the same carrier reason.
  REVISION_KEY,
  CONTINUE_CLAIM_KEY,
];

// ADR-0028 §Forward-compat (PR5 #356 ported from engineer) — invisible
// carrier for unknown additive scalar frontmatter keys observed when a
// 1.x reader meets a 1.y file with y > x. The parser stashes
// `[{key, value, raw}]` in file-encounter order; the serializer re-emits
// them at the tail (after all known FRONTMATTER_KEY_ORDER entries, before
// the closing `---`). Symbol-keyed so `Object.keys(fm)` and `key in fm`
// checks remain blind to it — existing closed-schema gates keep rejecting
// truly-malformed non-additive deviations without false-positives.
//
// Carrier entry shape: `{key, value, raw}`. `value` is the parsed scalar
// for consumer-side typed access (e.g. diagnostic CLI `read` JSON output
// surfaces it as `_forward_compat_unknowns`). `raw` is the original post-
// colon line tail (verbatim YAML scalar literal) — the serializer emits
// `${key}: ${raw}` to round-trip byte-identical for inline forms the
// parseScalar/yamlScalar pipeline does not preserve (notably bare `[]`
// and `{}` which permissive-fallback to strings then re-emit as quoted).
//
// Scope: scalar inline values only. Block-style unknown keys (list-of-
// objects, nested object) remain rejected at parse time with a forward-
// compat-aware error.
//
// Position fidelity: tail-emit. All current orchestrator additives
// (ADR-0017 sub-decisions ported per orchestrator parity, plus ADR-0019
// PR-B `terminal_marker`) cluster at the end of FRONTMATTER_KEY_ORDER,
// so tail-emit matches the disk shape for every realistic 1.x → 1.y pair.
export const FORWARD_COMPAT_UNKNOWNS = Symbol('forward_compat_unknowns');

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
});

const OPTIONAL_ENTRY_KEYS_BY_LIST_KEY = Object.freeze({
  pending_ensemble: new Set(),
  ensemble_results: new Set(['codex_session_id']),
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
  return JSON.stringify(s);
}

function serializeFrontmatter(fm) {
  const lines = ['---'];

  for (const key of FRONTMATTER_KEY_ORDER) {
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
      lines.push(`${key}:`);
      lines.push(`  at: ${yamlScalar(value.at)}`);
      lines.push(`  summary: ${yamlScalar(value.summary)}`);
      continue;
    }

    if (key === 'plan') {
      // ADR-0018 §sub-1 nested plan block: { decision?, architecture?, subtasks: [...] }
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error(`plan must be an object`);
      }
      // Unknown plan keys are rejected for closed-schema fidelity.
      for (const k of Object.keys(value)) {
        if (!['decision', 'architecture', 'subtasks'].includes(k)) {
          throw new Error(`Unknown plan key: ${k}. Expected: decision, architecture, subtasks.`);
        }
      }
      if (!Array.isArray(value.subtasks)) {
        throw new Error('plan.subtasks must be an array');
      }
      lines.push(`${key}:`);
      if (value.decision !== undefined && value.decision !== null) {
        lines.push(`  decision: ${yamlScalar(value.decision)}`);
      }
      if (value.architecture !== undefined && value.architecture !== null) {
        lines.push(`  architecture: ${yamlScalar(value.architecture)}`);
      }
      if (value.subtasks.length === 0) {
        lines.push(`  subtasks: []`);
      } else {
        lines.push(`  subtasks:`);
        // ADR-0019 PR-B — required-key set varies by schema version.
        // Under 1.0 only id/blocked_by/status are required (legacy);
        // under 1.1 verb+branch are also required. The serializer
        // mirrors validateSubtasks: any key NOT in the required set
        // for this schema is treated as optional on emit (absent
        // values dropped, present values written).
        const subtaskRequiredForSchema =
          SUBTASK_REQUIRED_KEYS_BY_SCHEMA[fm.schema]
          ?? SUBTASK_REQUIRED_KEYS_BY_SCHEMA['1.1'];
        for (const entry of value.subtasks) {
          let opened = false;
          for (const k of SUBTASK_KEYS) {
            const v = entry[k];
            if (v === null || v === undefined) {
              if (!subtaskRequiredForSchema.has(k)) continue;
              if (k === 'blocked_by') {
                // blocked_by must always be present (caller invariant);
                // empty list is the canonical "no deps" representation.
                throw new Error(
                  `Missing required subtask key plan.subtasks[*].blocked_by (must be array, even if empty)`,
                );
              }
              throw new Error(`Missing required subtask key plan.subtasks[*].${k}`);
            }
            if (k === 'blocked_by') {
              if (!Array.isArray(v)) {
                throw new Error(`plan.subtasks[*].blocked_by must be an array`);
              }
              const inline = v.length === 0 ? '[]' : `[${v.map((it) => yamlScalar(it)).join(', ')}]`;
              if (!opened) {
                lines.push(`    - ${k}: ${inline}`);
                opened = true;
              } else {
                lines.push(`      ${k}: ${inline}`);
              }
            } else {
              if (!opened) {
                lines.push(`    - ${k}: ${yamlScalar(v)}`);
                opened = true;
              } else {
                lines.push(`      ${k}: ${yamlScalar(v)}`);
              }
            }
          }
        }
      }
      continue;
    }

    if (key === 'pending_ensemble' || key === 'ensemble_results') {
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
          let opened = false;
          for (const k of entryKeys) {
            const v = entry[k];
            if (v === null || v === undefined) {
              if (optional.has(k)) continue;
              throw new Error(
                `Missing required entry key ${key}[*].${k} (required by ADR-0017 mirror)`,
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

  // ADR-0028 §Forward-compat (PR5 ported) — re-emit unknown additive
  // scalar keys stashed by parseWorkflowFile. Tail position matches the
  // disk shape for every realistic 1.x → 1.y pair. Emit prefers `raw`
  // (verbatim line tail) over re-serializing `value` — this keeps inline
  // `[]`, `{}`, and any future YAML scalar literal that parseScalar/
  // yamlScalar do not round-trip byte-identical. When carrier entries
  // are constructed programmatically (no parser-side `raw`), fall back
  // to yamlScalar(value).
  const unknowns = fm[FORWARD_COMPAT_UNKNOWNS];
  if (Array.isArray(unknowns)) {
    for (const entry of unknowns) {
      const { key, value, raw } = entry;
      const lineTail = typeof raw === 'string' ? raw : yamlScalar(value);
      lines.push(`${key}: ${lineTail}`);
    }
  }

  for (const key of Object.keys(fm)) {
    if (!FRONTMATTER_KEY_ORDER.includes(key)) {
      throw new Error(
        `Unknown frontmatter key: ${key}. orchestrator schema '1.y' is closed; ADR-0028 §Forward-compat (PR5 ported) routes scalar unknowns to FORWARD_COMPAT_UNKNOWNS Symbol carrier.`,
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
 * round-trip parser, not a general YAML parser.
 */
// C163 A2b (ADR-0069 Decision 2) — the landed comparison, asked of the persona
// that holds the reviews (a plugin calls another through its CLI, ADR-0010 §5).
// It is `not-comparable` with the reason when the persona cannot answer: an older
// engineer, or none found.
async function landedReview({ repoRoot, result, integrationBranch, owner }) {
  const evidence = await landingEvidence({ repoRoot, commit: result.commit, prNumber: result.pr_number, headRefOid: result.head_ref_oid });
  const none = (reason) => ({ kind: 'landed', state: 'not-comparable', reason, failures: [], evidence: evidence.evidence });
  let root;
  try {
    const { discoverEngineerPluginRoot } = await import('./discover-engineer.mjs');
    root = await discoverEngineerPluginRoot();
  } catch {
    root = null;
  }
  if (!root) return none('no-persona-cli');
  const args = [join(root, 'scripts', 'state.mjs'), 'review-compare-landed', '--repo-root', repoRoot, '--commit', result.commit, '--integration-branch', integrationBranch];
  if (evidence.start) args.push('--start', evidence.start);
  if (evidence.head) args.push('--head', evidence.head);
  if (owner) args.push('--child-workflow', owner);
  try {
    const stdout = execFileSync(process.execPath, args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    const parsed = JSON.parse(stdout);
    return { ...parsed, evidence: evidence.evidence, reason: parsed.reason === 'no-landing-evidence' ? `no-landing-evidence:${evidence.evidence}` : parsed.reason };
  } catch {
    return none('persona-cli-failed');
  }
}

export function parseWorkflowFile(text) {
  if (!text.startsWith('---\n')) {
    throw new Error('Missing frontmatter open delimiter (expected "---\\n" at file start).');
  }
  const after = text.slice(4);
  const closeIdx = after.indexOf('\n---\n');
  if (closeIdx === -1) {
    throw new Error('Missing frontmatter close delimiter (expected "\\n---\\n").');
  }
  const fmText = after.slice(0, closeIdx);
  const body = after.slice(closeIdx + 5);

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
        key === 'latest_checkpoint'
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

      if (key === 'plan') {
        // ADR-0018 §sub-1 nested plan block:
        //   plan:
        //     decision: "..."          (optional inline scalar — 2-space indent)
        //     architecture: "..."      (optional inline scalar — 2-space indent)
        //     subtasks: [] | block-of-list-items
        const planObj = { subtasks: [] };
        i += 1;
        while (i < lines.length && lines[i].startsWith('  ') && !lines[i].startsWith('    ')) {
          const subLine = lines[i].slice(2);
          const subColon = subLine.indexOf(':');
          if (subColon === -1) {
            throw new Error(`Malformed plan inner line: ${JSON.stringify(lines[i])}`);
          }
          const subKey = subLine.slice(0, subColon);
          let subVal = subLine.slice(subColon + 1);
          if (subVal.startsWith(' ')) subVal = subVal.slice(1);

          if (subKey === 'subtasks') {
            if (subVal === '[]') {
              planObj.subtasks = [];
              i += 1;
              continue;
            }
            if (subVal !== '') {
              throw new Error(
                `Malformed plan.subtasks header: expected '[]' or block (got ${JSON.stringify(subVal)})`,
              );
            }
            // Block list — entries indented 4 spaces with `- ` opener.
            i += 1;
            const list = [];
            while (i < lines.length && lines[i].startsWith('    - ')) {
              const firstItemLine = lines[i].slice(6);
              const fcolon = firstItemLine.indexOf(':');
              if (fcolon === -1) {
                throw new Error(
                  `Malformed subtask list-item header: ${JSON.stringify(lines[i])}`,
                );
              }
              const fkey = firstItemLine.slice(0, fcolon);
              let fval = firstItemLine.slice(fcolon + 1);
              if (fval.startsWith(' ')) fval = fval.slice(1);
              const item = {};
              item[fkey] = parseListInlineOrScalar(fkey, fval);
              i += 1;
              while (
                i < lines.length &&
                lines[i].startsWith('      ') &&
                !lines[i].startsWith('    - ')
              ) {
                const cont = lines[i].slice(6);
                const ccolon = cont.indexOf(':');
                if (ccolon === -1) {
                  throw new Error(
                    `Malformed subtask continuation: ${JSON.stringify(lines[i])}`,
                  );
                }
                const ck = cont.slice(0, ccolon);
                let cv = cont.slice(ccolon + 1);
                if (cv.startsWith(' ')) cv = cv.slice(1);
                item[ck] = parseListInlineOrScalar(ck, cv);
                i += 1;
              }
              list.push(item);
            }
            planObj.subtasks = list;
            continue;
          }

          // decision / architecture — inline scalar
          if (!['decision', 'architecture'].includes(subKey)) {
            throw new Error(
              `Unknown plan inner key: ${subKey}. Expected: decision, architecture, subtasks.`,
            );
          }
          planObj[subKey] = parseScalar(subVal);
          i += 1;
        }
        fm[key] = planObj;
        continue;
      }

      if (
        key === 'host_history' ||
        key === 'pending_ensemble' ||
        key === 'ensemble_results'
      ) {
        const list = [];
        i += 1;
        while (i < lines.length && lines[i].startsWith('  - ')) {
          const firstItemLine = lines[i].slice(4);
          if (firstItemLine.includes(': ')) {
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
            list.push(parseScalar(firstItemLine));
            i += 1;
          }
        }
        fm[key] = list;
        continue;
      }
      // ADR-0028 §Forward-compat (PR5 ported) — block-style unknown keys
      // remain rejected. The current parser is line-oriented (split on
      // `\n`, no comment handling), so verbatim raw-line preservation
      // for a block value requires structural changes outside this PR's
      // scope.
      throw new Error(
        `Empty value for unrecognized block key: ${key}. ADR-0028 §Forward-compat read-tolerance supports scalar additive keys only; block-style unknown keys remain a closed-schema rejection.`,
      );
    }

    // Inline scalar
    if (
      rest === '[]' &&
      (key === 'host_history' ||
        key === 'pending_ensemble' ||
        key === 'ensemble_results')
    ) {
      fm[key] = [];
      i += 1;
      continue;
    }
    // ADR-0028 §Forward-compat (PR5 ported) — unknown scalar additive
    // keys are stashed under the Symbol carrier so the post-loop closed-
    // schema gate doesn't false-positive. Schema-version acceptance
    // happens later in validateFrontmatter via isSupportedSchema();
    // closed-schema rejection still applies to non-additive deviations
    // and unknown majors per ADR-0028 §Forward-compat rule 3.
    //
    // Empty key gate — `: value` produces `key === ''`; reject explicitly
    // so a malformed line cannot smuggle a nameless entry into the
    // carrier and round-trip out as invalid YAML.
    if (key === '') {
      throw new Error(
        `Empty frontmatter key (line ${i}). orchestrator schema closed-rejection still applies to nameless keys; ADR-0028 §Forward-compat does not relax this.`,
      );
    }
    if (!FRONTMATTER_KEY_ORDER.includes(key)) {
      const carrier = fm[FORWARD_COMPAT_UNKNOWNS] ??= [];
      // Preserve the raw post-colon line tail so round-trip emit matches
      // the original byte-for-byte (parseScalar('[]') would coerce an
      // inline empty-list additive to the string '[]' which yamlScalar
      // then re-emits as '"[]"' — a semantic type change).
      carrier.push({ key, value: parseScalar(rest), raw: rest });
      i += 1;
      continue;
    }
    // ADR-0074 Decision 7, item 2 — a continuation key given twice is a
    // read error: a later value would otherwise hide the first.
    if (MACRO_CONTINUATION_KEY_SET.has(key) && Object.hasOwn(fm, key)) {
      throw new Error(`Frontmatter key ${key} appears twice (ADR-0074 Decision 7, item 2)`);
    }
    fm[key] = parseScalar(rest);
    i += 1;
  }

  for (const key of Object.keys(fm)) {
    if (!FRONTMATTER_KEY_ORDER.includes(key)) {
      throw new Error(
        `Unknown frontmatter key: ${key}. orchestrator schema '1.y' is closed; ADR-0028 §Forward-compat (PR5 ported) routes scalar unknowns to FORWARD_COMPAT_UNKNOWNS Symbol carrier.`,
      );
    }
  }

  validateFrontmatter(fm);

  return { frontmatter: fm, body };
}

// Parse a subtask list-item inline value: blocked_by is a flow-style
// list `[a, b]` or `[]`, every other key is a scalar.
function parseListInlineOrScalar(key, raw) {
  if (key === 'blocked_by') {
    const trimmed = raw.trim();
    if (trimmed === '[]') return [];
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
      throw new Error(
        `subtask blocked_by must be inline flow list (got ${JSON.stringify(raw)})`,
      );
    }
    const inner = trimmed.slice(1, -1).trim();
    if (inner === '') return [];
    // Split on commas, but JSON-string scalars are double-quoted so
    // they won't contain unescaped commas (yamlScalar uses JSON.stringify).
    // For safety, walk char-by-char respecting JSON-string boundaries.
    const items = [];
    let buf = '';
    let inStr = false;
    let escape = false;
    for (const ch of inner) {
      if (escape) {
        buf += ch;
        escape = false;
        continue;
      }
      if (ch === '\\' && inStr) {
        buf += ch;
        escape = true;
        continue;
      }
      if (ch === '"') {
        inStr = !inStr;
        buf += ch;
        continue;
      }
      if (ch === ',' && !inStr) {
        items.push(parseScalar(buf.trim()));
        buf = '';
        continue;
      }
      buf += ch;
    }
    if (buf.trim() !== '') items.push(parseScalar(buf.trim()));
    return items;
  }
  return parseScalar(raw);
}

function parseScalar(text) {
  if (text === '') return '';
  if (text.startsWith('"')) {
    return JSON.parse(text);
  }
  if (/^-?\d+$/.test(text)) return Number.parseInt(text, 10);
  if (text === 'true') return true;
  if (text === 'false') return false;
  return text;
}

// -----------------------------------------------------------------------------
// File assembly

/**
 * ADR-0074 Decision 4, item 3 (implementation note of 2026-12-09, B2) — every
 * write of a macro record moves its `revision` on by one (absent reads 0), as
 * the persona's writers do, so a check that read it and a later write can tell
 * whether the macro changed in between. A snapshot (the Stop hook's) keeps it:
 * it is no change. Called on the record about to be written, never on a
 * read-back assembly.
 */
export function bumpRevision(frontmatter) {
  const current = projectRevision(frontmatter);
  if (current >= Number.MAX_SAFE_INTEGER) {
    throw new Error(`${REVISION_KEY} ${current} cannot move on: it is the largest whole number a reader keeps; nothing was written`);
  }
  frontmatter[REVISION_KEY] = current + 1;
}

/** The bytes of a write of the record: its revision moved on, then assembled. */
function revisedText(frontmatter, body) {
  bumpRevision(frontmatter);
  return assembleWorkflowFile(frontmatter, body);
}

/**
 * ADR-0074 Decision 4, item 3 (B2) — the macro's publication digest, as the
 * persona's publicationDigest computes a workflow's: sha256 over the canonical
 * JSON of the frontmatter without the continuation records
 * (MACRO_CONTINUATION_KEYS), `updated_at`, `last_snapshot` and a snapshot's
 * `host_history` event, and of the body as written. A continued step's check
 * reads it with the revision; its claim compares both under the lock. Any
 * other write moves it. Computed over the record as it reads back from the
 * file, never over one in memory (history/0074, For the writers (B2)).
 */
export function publicationDigest(frontmatter, body) {
  const fm = { ...frontmatter };
  for (const k of [...MACRO_CONTINUATION_KEYS, 'updated_at', 'last_snapshot']) delete fm[k];
  if (Array.isArray(fm.host_history)) fm.host_history = fm.host_history.filter((event) => event?.event !== 'snapshot');
  for (const { key, value, raw } of frontmatter[FORWARD_COMPAT_UNKNOWNS] ?? []) {
    const parsed = parseScalar(typeof raw === 'string' ? raw : yamlScalar(value));
    Object.defineProperty(fm, key, { value: parsed, enumerable: true, writable: true, configurable: true });
  }
  const text = String(body ?? '').replace(/^\n+/, '');
  const written = text.endsWith('\n') ? text : `${text}\n`;
  return createHash('sha256').update(canonicalJson({ frontmatter: fm, body: written })).digest('hex');
}

// -----------------------------------------------------------------------------
// ADR-0074 Decision 5, item 2 (C1) — a continued transition's first write of
// the macro compares the revision and publication digest its check read,
// under the macro's lock, before anything changes: subtask-update (done's
// writeback, next's), set-terminal, and `basis-check`, which next runs right
// after it joins the admission, before its dispatch mark and its switch, so a
// macro that moved is refused before a child exists. Moved is a refusal with
// nothing written: exit 11, `{"refused": "basis-moved", ...}` on standard
// output (the persona's state.mjs gives the same). Given a basis, the write's
// result carries `basis_checked: true`, which an older release, ignoring
// the flags, never prints.
export const BASIS_MOVED_EXIT = 11;

export class BasisMovedError extends Error {
  constructor({ revisionRead, revisionNow, digestMoved, workflowPath }) {
    super(
      `the macro changed since the check read it (${revisionNow !== revisionRead ? `revision ${revisionNow}, not ${revisionRead}` : 'its publication digest moved'}); nothing was written. ` +
        'Release the claim stopped, and run the check again (ADR-0074 Decision 5, item 2)',
    );
    this.name = 'BasisMovedError';
    this.detail = { refused: 'basis-moved', revision_read: revisionRead, revision_now: revisionNow, digest_moved: digestMoved, workflow_path: workflowPath ?? null };
  }
}

/** Both halves or neither (null); throws on one alone or a malformed half. */
export function firstWriteBasis(revision, digest) {
  if (revision === undefined && digest === undefined) return null;
  if (revision === undefined || digest === undefined) {
    throw new Error('the expected revision and publication digest go together (--expect-revision and --expect-digest); nothing was written');
  }
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error(`the expected revision is a whole number of zero or more (got ${JSON.stringify(revision)}); nothing was written`);
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw new Error('the expected publication digest is not a sha256 digest; nothing was written');
  return { revision, digest };
}

function basisOf(basis) {
  if (basis === undefined || basis === null) return null;
  return firstWriteBasis(basis.revision, basis.digest);
}

/** Under the lock, before anything changes: throws BasisMovedError when the macro moved. */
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

function cliFirstWriteBasis(flags) {
  const rev = flags['expect-revision'];
  const digest = flags['expect-digest'];
  if (rev === undefined && digest === undefined) return undefined;
  if (rev !== undefined && !/^(0|[1-9]\d{0,15})$/.test(rev)) throw new Error(`--expect-revision is a whole number of zero or more (got '${rev}'); nothing was written`);
  return firstWriteBasis(rev === undefined ? undefined : Number(rev), digest);
}

/**
 * The read-only check next runs after its admission join (C1): the macro's
 * revision and digest against the basis, under the macro's lock, writing
 * nothing. Returns `{ basis_checked: true, revision }` or throws
 * BasisMovedError.
 */
export async function checkMacroBasis({ workflowPath, basis }) {
  const expected = basisOf(basis);
  if (expected === null) throw new Error('basis-check takes --expect-revision and --expect-digest');
  return withFileLock(workflowPath, async () => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    assertFirstWriteBasis(frontmatter, body, expected, workflowPath);
    return { basis_checked: true, revision: projectRevision(frontmatter) };
  });
}

/**
 * W1a (ADR-0074 Decision 5, item 3) — what a persona's close-done check reads
 * of the macro its archived child belongs to, read-only and in one parse: the
 * revision and publication digest the macro's done compares under its lock
 * (`--expect-revision --expect-digest`), the owner gate, whether the macro is
 * terminal, its pending peer runs, and the subtask as the macro records it
 * (status and owner). Throws when the file is not a macro this version reads
 * or holds no such subtask.
 */
export async function subtaskBasis({ workflowPath, subtaskId }) {
  if (typeof workflowPath !== 'string' || workflowPath === '') throw new Error('subtask-basis: --workflow-path is required');
  if (typeof subtaskId !== 'string' || subtaskId === '') throw new Error('subtask-basis: --subtask-id is required');
  const st = lstatSync(workflowPath);
  if (!st.isFile()) throw new Error(`subtask-basis: ${workflowPath} is not a regular file`);
  const { frontmatter: fm, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  if (fm.workflow_type !== 'macro') throw new Error(`subtask-basis: ${workflowPath} is not a macro`);
  const subtasks = Array.isArray(fm.plan?.subtasks) ? fm.plan.subtasks : [];
  const sub = subtasks.find((x) => x?.id === subtaskId) ?? null;
  if (sub === null) throw new Error(`subtask-basis: the macro has no subtask ${JSON.stringify(subtaskId)}`);
  const gate = typeof fm.awaiting_owner_gate === 'string' && fm.awaiting_owner_gate !== '' ? fm.awaiting_owner_gate : null;
  return {
    workflow_path: workflowPath,
    workflow_id: fm.workflow_id ?? null,
    revision: projectRevision(fm),
    digest: publicationDigest(fm, body),
    owner_gate: gate,
    terminal: fm.terminal_marker === true,
    pending_runs: Array.isArray(fm.pending_ensemble) ? fm.pending_ensemble.length : 0,
    subtask: {
      id: sub.id,
      status: sub.status ?? null,
      engineer_workflow_id: typeof sub.engineer_workflow_id === 'string' && sub.engineer_workflow_id !== '' ? sub.engineer_workflow_id : null,
    },
  };
}

export function assembleWorkflowFile(frontmatter, body) {
  const fmText = serializeFrontmatter(frontmatter);
  const trailingBody = body.endsWith('\n') ? body : `${body}\n`;
  return `${fmText}\n\n${trailingBody}`;
}

// -----------------------------------------------------------------------------
// Frontmatter validation — orchestrator schema '1.0'

/**
 * Strict ADR-0011 §2 / ADR-0018 §sub-1 schema='1.0' validation. Called at
 * parse-before-mutate boundaries. Throws on any deviation from the closed
 * schema set. orchestrator schema '1.0' rejects engineer schema 1 / '1.1' /
 * 2 cleanly to keep namespaces separate.
 */
function validateFrontmatter(fm) {
  // ADR-0028 §Forward-compat (PR5 ported) — accept via predicate, not
  // closed Set. The Set continues to enumerate explicitly-known minors
  // for telemetry / diagnostic purposes (and existing tests assert its
  // contents); the gate that the parser actually runs is the open-ended
  // 1.x predicate.
  if (!isSupportedSchema(fm.schema)) {
    const knownMinors = [...SUPPORTED_SCHEMA_VERSIONS]
      .map((v) => JSON.stringify(v))
      .join(', ');
    throw new Error(
      `Unsupported schema version: ${JSON.stringify(fm.schema)}. ` +
      `ADR-0028 §Forward-compat accepts any "1.y" minor string; unknown majors ` +
      `(e.g., "2.0"), the bare string "1", the number form of any value, and ` +
      `malformed minors are rejected. Engineer schema 1 (legacy number form) ` +
      `is rejected at this gate; engineer 1.x string forms pass the schema ` +
      `predicate but are then rejected downstream by orchestrator's required-` +
      `key set (workflow_type 'macro', plan.subtasks block). Explicitly-known ` +
      `minors as of this build: ${knownMinors}.`,
    );
  }
  const REQUIRED = [
    'schema', 'workflow_id', 'workflow_type', 'original_request',
    'started_at', 'updated_at', 'repo_root', 'git_baseline',
    'current_phase', 'next_action', 'plan', 'host_history',
  ];
  for (const k of REQUIRED) {
    if (!(k in fm)) {
      throw new Error(`Missing required frontmatter field: ${k}`);
    }
  }
  if (typeof fm.workflow_id !== 'string' || fm.workflow_id.length === 0) {
    throw new Error('workflow_id must be a non-empty string');
  }
  if (fm.workflow_type !== 'macro') {
    throw new Error(
      `workflow_type must be 'macro' (got ${JSON.stringify(fm.workflow_type)}). orchestrator MVP only supports macro workflows.`,
    );
  }
  validateNestedShape(fm, 'git_baseline', ['branch', 'head', 'status_digest']);

  // plan
  if (typeof fm.plan !== 'object' || fm.plan === null || Array.isArray(fm.plan)) {
    throw new Error('plan must be an object');
  }
  for (const k of Object.keys(fm.plan)) {
    if (!['decision', 'architecture', 'subtasks'].includes(k)) {
      throw new Error(`Unknown plan key: ${k}`);
    }
  }
  if (!Array.isArray(fm.plan.subtasks)) {
    throw new Error('plan.subtasks must be an array');
  }
  // Read boundary — `persisted: true` switches the cycle diagnostic to
  // on-disk repair/retire guidance (the plan cannot be fixed by re-sending
  // a payload; the file itself has to change).
  validateSubtasks(fm.plan.subtasks, fm.schema, fm.git_baseline?.branch ?? null, { persisted: true });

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

  if ('last_snapshot' in fm) {
    validateNestedShape(fm, 'last_snapshot', ['at', 'trigger', 'status_digest']);
    validateSnapshotTrigger(fm.last_snapshot.trigger);
  }

  if ('latest_checkpoint' in fm) {
    validateNestedShape(fm, 'latest_checkpoint', ['at', 'summary']);
    if (typeof fm.latest_checkpoint.at !== 'string') {
      throw new Error('latest_checkpoint.at must be a string');
    }
    if (typeof fm.latest_checkpoint.summary !== 'string') {
      throw new Error('latest_checkpoint.summary must be a string');
    }
  }

  validateListOfObjectsField(fm, 'pending_ensemble');
  validateListOfObjectsField(fm, 'ensemble_results');

  // ADR-0019 PR-B (1.1) — optional terminal_marker boolean. Mirrors
  // engineer 1.1 pattern (state.mjs:1109). Required by §5 A1 gate
  // for macro-adapted stop-archive (PR-E).
  if ('terminal_marker' in fm) {
    if (typeof fm.terminal_marker !== 'boolean') {
      throw new Error('terminal_marker must be a boolean');
    }
  }

  validateSchema12Fields(fm);
  // ADR-0074 Decision 7, item 2 — `revision` is strict; `continue_claim`
  // is decoded on demand and projects unreadable, never a read error.
  if (REVISION_KEY in fm) validateRevision(fm[REVISION_KEY]);
}

const MACRO_CONTINUATION_KEY_SET = new Set(MACRO_CONTINUATION_KEYS);

/**
 * ADR-0063 D6 schema 1.2 — the flat `plan_approval_*` and `awaiting_owner_*`
 * scalars. Validation is per key, so a file on disk schema 1.1 may carry them
 * (mutation helpers never promote the schema). Beyond each value's enum or
 * format, the keys hold together:
 * - `plan_approval_approved_at` and `plan_approval_plan_hash` are present
 *   exactly when `plan_approval_status` is `approved`;
 * - the three `awaiting_owner_*` keys appear all or none;
 * - a pending plan waits on a macro gate, and a macro gate is set only on a
 *   pending plan (both gates are about its approval).
 * Mutation helpers run this on the frontmatter they are about to write, so an
 * inconsistent combination never reaches disk.
 */
function validateSchema12Fields(fm) {
  if ('plan_approval_status' in fm) {
    validateEnumScalar('plan_approval_status', fm.plan_approval_status, VALID_PLAN_APPROVAL_STATUSES);
  }
  if ('plan_approval_approved_at' in fm) {
    validateIsoUtc('plan_approval_approved_at', fm.plan_approval_approved_at);
  }
  if ('plan_approval_plan_hash' in fm) {
    validatePlanHash('plan_approval_plan_hash', fm.plan_approval_plan_hash);
  }
  const approved = fm.plan_approval_status === 'approved';
  for (const key of ['plan_approval_approved_at', 'plan_approval_plan_hash']) {
    if ((key in fm) !== approved) {
      throw new Error(
        `${key} must be present exactly when plan_approval_status is approved ` +
          `(got plan_approval_status=${JSON.stringify(fm.plan_approval_status ?? null)}, ` +
          `${key}=${JSON.stringify(fm[key] ?? null)}) (ADR-0063 D6)`,
      );
    }
  }

  const present = AWAITING_OWNER_KEYS.filter((k) => k in fm);
  if (present.length > 0 && present.length < AWAITING_OWNER_KEYS.length) {
    throw new Error(
      `awaiting_owner_gate, awaiting_owner_since and awaiting_owner_pointer must be present all or none (got ${present.join(', ')}) (ADR-0063 D6)`,
    );
  }
  if (present.length === AWAITING_OWNER_KEYS.length) {
    validateEnumScalar('awaiting_owner_gate', fm.awaiting_owner_gate, VALID_MACRO_OWNER_GATES);
    validateIsoUtc('awaiting_owner_since', fm.awaiting_owner_since);
    validateAwaitingOwnerPointer(fm.awaiting_owner_pointer);
  }
  // ADR-0067 Decision 8 — only the run id's form is a read error. That it
  // sits with plan-conflict is a writer's rule and decides whether the task
  // file is current: a pre-CP script carries the key through its
  // forward-compat carrier while it re-sets or clears the gate, and such a
  // file must still read.
  if (AWAITING_OWNER_RUN_ID in fm && !isSafeConsensusRunId(fm[AWAITING_OWNER_RUN_ID])) {
    throw new Error(
      'awaiting_owner_run_id must be a run id of [A-Za-z0-9_-] starting with a letter or digit, ' +
        `at most 128 characters (got ${JSON.stringify(fm[AWAITING_OWNER_RUN_ID])}) (ADR-0067 Decision 8)`,
    );
  }
  if (PLAN_CONFLICT_CLEARED_RUN_ID in fm && !isSafeConsensusRunId(fm[PLAN_CONFLICT_CLEARED_RUN_ID])) {
    throw new Error(
      `${PLAN_CONFLICT_CLEARED_RUN_ID} must be a run id of [A-Za-z0-9_-] starting with a letter or digit, ` +
        `at most 128 characters (got ${JSON.stringify(fm[PLAN_CONFLICT_CLEARED_RUN_ID])}) (C132)`,
    );
  }
  if (PHASE_NOTE_RUN_IDS in fm) {
    const value = fm[PHASE_NOTE_RUN_IDS];
    const ids = typeof value === 'string' ? value.split(' ') : [];
    if (ids.length === 0 || ids.length > PHASE_NOTE_RUN_IDS_MAX || !ids.every(isSafeConsensusRunId) || new Set(ids).size !== ids.length) {
      throw new Error(
        `${PHASE_NOTE_RUN_IDS} must list 1 to ${PHASE_NOTE_RUN_IDS_MAX} distinct run ids of [A-Za-z0-9_-], ` +
          `separated by one space (got ${JSON.stringify(value)}) (C132)`,
      );
    }
  }

  const pending = fm.plan_approval_status === 'pending';
  const gated = VALID_MACRO_OWNER_GATES.has(fm.awaiting_owner_gate);
  if (pending !== gated) {
    throw new Error(
      'a pending plan waits on awaiting_owner_gate plan-approval or plan-conflict, and those gates ' +
        'are set only while the plan is pending approval ' +
        `(got plan_approval_status=${JSON.stringify(fm.plan_approval_status ?? null)}, ` +
        `awaiting_owner_gate=${JSON.stringify(fm.awaiting_owner_gate ?? null)}) (ADR-0063 D6)`,
    );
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

function validatePlanHash(key, value) {
  if (typeof value !== 'string' || !PLAN_HASH_RE.test(value)) {
    throw new Error(`${key} must be a sha256 digest in 64 lowercase hex characters (got ${JSON.stringify(value)})`);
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
 * Validate a schema-'1.0' list-of-objects optional field. The field's per-
 * entry key set is `ENTRY_KEYS_BY_LIST_KEY[key]`, which doubles as the
 * known-set check (no unknown subkeys; missing subkeys allowed only for
 * those marked optional below).
 *
 * Optional subkeys per ADR-0017 mirror:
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

/**
 * Per-list-key value-type checks. All schema '1.0' list-of-objects entries
 * carry string-shaped values (ISO timestamps, identifiers, free-form
 * summaries). Mirror of engineer's ADR-0017 §sub-4 validation; the same
 * gate applies to orchestrator's `pending_ensemble` + `ensemble_results`.
 *
 * Each value gate accepts either `string` (the canonical case) or — for
 * subkeys explicitly nullable per the entry-key spec — `null` /
 * `undefined`. The function throws with a precise field path on type
 * violation.
 */
function validateListOfObjectsValueTypes(key, idx, entry) {
  const optional = OPTIONAL_ENTRY_KEYS_BY_LIST_KEY[key] ?? new Set();
  for (const k of ENTRY_KEYS_BY_LIST_KEY[key]) {
    const v = entry[k];
    if (v === undefined || v === null) {
      if (optional.has(k)) continue;
      continue;
    }
    if (typeof v !== 'string') {
      throw new Error(
        `${key}[${idx}].${k} must be a string (got ${typeof v} ${JSON.stringify(v)})`,
      );
    }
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

// Kahn / topological walk over `plan.subtasks[*].blocked_by`, edges
// deduplicated first. Returns `null` when the dependency graph is acyclic;
// otherwise `{ cycle, residue }` where `cycle` is one concrete cycle as an
// id chain with the first id repeated at the end (X followed by Y reads
// "X is blocked_by Y") and `residue` is every subtask the walk could not
// retire — the cycle members plus everything transitively blocked_by them,
// i.e. exactly the subtasks that can never become ready.
//
// Duplicate edges are collapsed before counting: a repeated blocked_by entry
// (`['A', 'A']`) is the same dependency stated twice, not a second one.
// Deduplicating up front keeps the in-degree and the adjacency list derived
// from one edge set, so a duplicate can never inflate one side without the
// other (an in-degree of 2 against a single retire signal would leave `B`
// stuck above zero after `A` retires and false-positive an acyclic plan).
// Unknown dependency ids are ignored here (validateSubtasks rejects them
// before this walk runs), so the helper is total on any id/blocked_by list.
// Exported for tests; validateSubtasks is the only production caller.
export function findBlockedByCycle(subtasks) {
  const deps = new Map(); // id → Set<dep id> (deduplicated, known ids only)
  for (const e of subtasks) {
    deps.set(e.id, new Set(Array.isArray(e.blocked_by) ? e.blocked_by : []));
  }
  const indegree = new Map(); // id → number of distinct known deps
  const dependents = new Map(); // dep id → ids that are blocked_by it
  for (const [id, set] of deps) {
    let n = 0;
    for (const dep of set) {
      if (!deps.has(dep)) continue;
      n += 1;
      if (!dependents.has(dep)) dependents.set(dep, []);
      dependents.get(dep).push(id);
    }
    indegree.set(id, n);
  }
  const queue = [];
  for (const [id, n] of indegree) if (n === 0) queue.push(id);
  let retired = 0;
  for (let qi = 0; qi < queue.length; qi += 1) {
    retired += 1;
    for (const dependent of dependents.get(queue[qi]) ?? []) {
      const n = indegree.get(dependent) - 1;
      indegree.set(dependent, n);
      if (n === 0) queue.push(dependent);
    }
  }
  if (retired === deps.size) return null;
  const residue = [];
  for (const [id, n] of indegree) if (n > 0) residue.push(id);
  // Extract one explicit cycle without recursion. Every residue node keeps
  // at least one dependency inside the residue (that is exactly why Kahn
  // could not retire it), so following the first in-residue dependency from
  // any residue node must revisit some node within |residue| steps, and the
  // path from that node's first visit back to it is a cycle. Iterative,
  // O(|residue|), deterministic (insertion order) — and bounded for a plan
  // of any size: a recursive DFS here overflowed the call stack on a
  // ~5,000-subtask ring (peer finding), which would have replaced the
  // actionable diagnostic with a RangeError. The `undefined` guard keeps the
  // helper total if it is ever handed an inconsistent graph; the formatter
  // then falls back to listing the residue.
  const residueSet = new Set(residue);
  const firstVisit = new Map(); // id → index in `path`
  const path = [];
  let cur = residue[0];
  while (cur !== undefined && !firstVisit.has(cur)) {
    firstVisit.set(cur, path.length);
    path.push(cur);
    let next;
    for (const dep of deps.get(cur)) {
      if (residueSet.has(dep)) { next = dep; break; }
    }
    cur = next;
  }
  const cycle = cur === undefined ? null : [...path.slice(firstVisit.get(cur)), cur];
  return { cycle, residue };
}

// Diagnostic for a cyclic plan. `persisted` selects the remedy: at the
// write boundary (plan-set) the caller can simply fix the payload; on the
// read boundary the cycle is already on disk, and because every reader
// validates on parse (ADR-0018 §sub-1 closed schema), the file has to be
// repaired or retired by hand before any command — including the archive
// CLI, which parses first — will touch it again.
//
// Every id is rendered through JSON.stringify: validateSubtasks only requires
// ids to be non-empty strings, and this text reaches CLI stderr verbatim, so
// a newline or ANSI/OSC byte in an id must arrive escaped, not interpreted
// (peer finding). The stuck-subtask listing is capped so a pathological plan
// cannot turn the diagnostic into a dump; the cap is stated, not silent.
const CYCLE_RESIDUE_LIST_CAP = 24;

function formatBlockedByCycleError({ cycle, residue }, { persisted = false } = {}) {
  const q = (id) => JSON.stringify(id);
  const chainIds = cycle ?? [...residue, residue[0]];
  const chain = chainIds.map(q).join(' -> ');
  const selfReference = chainIds.length === 2 && chainIds[0] === chainIds[1];
  const shown = residue.slice(0, CYCLE_RESIDUE_LIST_CAP).map(q).join(', ');
  const more = residue.length > CYCLE_RESIDUE_LIST_CAP
    ? ` (+${residue.length - CYCLE_RESIDUE_LIST_CAP} more)`
    : '';
  const head =
    `plan.subtasks blocked_by cycle detected: ${chain} ` +
    (selfReference
      ? `(self-reference: ${q(chainIds[0])} is blocked_by itself). `
      : `(X -> Y reads "X is blocked_by Y"). `) +
    `blocked_by must be acyclic — a cycle has no member that can be dispatched first, so ` +
    `dispatch can never reach any of its members (before this check the symptom was ` +
    `next-ready answering in_progress_or_blocked forever). Subtasks on or behind a cycle ` +
    `(none dispatchable until it is broken): ${shown}${more}. `;
  if (!persisted) {
    return (
      head +
      `Break the cycle by removing one blocked_by edge among the cycle members, then re-run plan-set.`
    );
  }
  return (
    head +
    `This plan is already persisted (written before cycle validation existed, or edited by hand), ` +
    `and every reader of this file — next-ready, resume, subtask-update, archive — fails closed on ` +
    `it until it is repaired. Repair: edit the workflow file's blocked_by entries to remove one edge ` +
    `among the cycle members. Or retire it: move the file out of the active workflows/ home into its ` +
    `sibling archive/ directory by hand (the archive CLI parses, and therefore rejects, this file too) ` +
    `and run /orchestrator:plan afresh.`
  );
}

// ADR-0018 §sub-1 + ADR-0019 §2 plan.subtasks[*] validation:
//   - id non-empty unique
//   - blocked_by → existing id, acyclic (no self-, mutual, or longer cycle)
//   - status enum (1.1 adds deferred / abandoned)
//   - optional fields are string-or-null
//   - 1.1: verb (canonical 6-verb whitelist) + branch (git ref-format) REQUIRED
//
// `schemaVersion` selects the required-key set: 1.0 retains the legacy
// invariants (id / blocked_by / status); 1.1 enforces verb + branch
// per ADR-0019 §1 branch precondition. The default `'1.1'` is for
// callers that don't have schema context (e.g., setPlan when emitting
// a fresh plan); validateFrontmatter passes the actual fm.schema.
//
// `persisted` marks the read boundary (validateFrontmatter on parse): the
// same invariants run there, but a violation means the bad plan is already
// on disk, so the cycle diagnostic switches from "fix the payload" to
// repair/retire guidance for the file.
function validateSubtasks(
  subtasks,
  schemaVersion = SCHEMA_VERSION,
  macroBranch = null,
  { persisted = false } = {},
) {
  const requiredKeys =
    SUBTASK_REQUIRED_KEYS_BY_SCHEMA[schemaVersion]
    ?? SUBTASK_REQUIRED_KEYS_BY_SCHEMA['1.1'];
  const ids = new Set();
  // ADR-0019 §1 — branch uniqueness across subtasks (1.1 only). Two
  // subtasks on the same branch would race the per-branch single-active
  // invariant at /orchestrator:next dispatch time: the first creates an
  // engineer workflow keyed by branch, the second's ownership check
  // (different originating_subtask) would abort. Catch at plan-set so
  // the macro plan never lands in an unexecutable shape.
  //
  // The collision map is seeded with the macro workflow's own branch
  // (`git_baseline.branch`) when supplied so subtasks cannot collide
  // with the macro branch via either exact match or path-prefix
  // (e.g., macro on `feat/api` rejects subtask `feat/api/db`). When
  // macroBranch is null (legacy / unknown context), the macro-branch
  // gate is skipped — callers that have the frontmatter context (the
  // validateFrontmatter call) supply it; setPlan's pre-write call
  // does not.
  const branches = new Map(); // branch → idx of first occurrence (or 'macro')
  const enforceBranchUniqueness = schemaVersion !== '1.0';
  if (enforceBranchUniqueness && typeof macroBranch === 'string' && macroBranch.length > 0) {
    branches.set(macroBranch, 'macro (git_baseline.branch)');
  }
  for (let idx = 0; idx < subtasks.length; idx++) {
    const e = subtasks[idx];
    if (typeof e !== 'object' || e === null || Array.isArray(e)) {
      throw new Error(`plan.subtasks[${idx}] must be an object`);
    }
    for (const k of Object.keys(e)) {
      if (!SUBTASK_KEYS_SET.has(k)) {
        throw new Error(
          `Unknown subtask key plan.subtasks[${idx}].${k}. Expected: ${SUBTASK_KEYS.join(', ')}.`,
        );
      }
    }
    for (const k of requiredKeys) {
      if (!(k in e)) {
        throw new Error(`Missing required subtask key plan.subtasks[${idx}].${k}`);
      }
    }
    if (typeof e.id !== 'string' || e.id.length === 0) {
      throw new Error(`plan.subtasks[${idx}].id must be a non-empty string`);
    }
    if (ids.has(e.id)) {
      throw new Error(`Duplicate subtask id: ${JSON.stringify(e.id)} (plan.subtasks[${idx}])`);
    }
    ids.add(e.id);
    if (!VALID_SUBTASK_STATUSES.has(e.status)) {
      throw new Error(
        `plan.subtasks[${idx}].status invalid: ${JSON.stringify(e.status)}. ` +
          `Must be one of ${[...VALID_SUBTASK_STATUSES].join(', ')}.`,
      );
    }
    if (!Array.isArray(e.blocked_by)) {
      throw new Error(`plan.subtasks[${idx}].blocked_by must be an array`);
    }
    for (const dep of e.blocked_by) {
      if (typeof dep !== 'string') {
        throw new Error(
          `plan.subtasks[${idx}].blocked_by entries must be strings (got ${typeof dep})`,
        );
      }
    }
    for (const k of SUBTASK_OPTIONAL_KEYS) {
      const v = e[k];
      if (v === undefined || v === null) continue;
      if (typeof v !== 'string') {
        throw new Error(
          `plan.subtasks[${idx}].${k} must be string|null (got ${typeof v})`,
        );
      }
    }
    // ADR-0019 §2 — verb whitelist (1.1 only; 1.0 plans don't carry verb).
    if ('verb' in e && e.verb !== null && e.verb !== undefined) {
      if (typeof e.verb !== 'string' || !VALID_SUBTASK_VERBS.has(e.verb)) {
        throw new Error(
          `plan.subtasks[${idx}].verb invalid: ${JSON.stringify(e.verb)}. ` +
            `Must be one of ${[...VALID_SUBTASK_VERBS].join(', ')}.`,
        );
      }
    }
    // ADR-0019 §1 — branch git ref-format gate (applies to 1.1; 1.0
    // tolerates any string here for legacy compatibility).
    if (schemaVersion !== '1.0' && 'branch' in e && e.branch !== null && e.branch !== undefined) {
      if (!isValidGitBranchSegment(e.branch)) {
        throw new Error(
          `plan.subtasks[${idx}].branch invalid git ref-format: ${JSON.stringify(e.branch)}. ` +
            `Branch names must not contain spaces, '..', '~ ^ : ? * [ \\\\', or start with '.', or end with '/' or '.lock'.`,
        );
      }
      // Branch uniqueness (1.1) — see §1 dispatch contract.
      if (enforceBranchUniqueness) {
        if (branches.has(e.branch)) {
          throw new Error(
            `Duplicate subtask branch: ${JSON.stringify(e.branch)} ` +
              `(plan.subtasks[${idx}] collides with plan.subtasks[${branches.get(e.branch)}]). ` +
              `Each 1.1 subtask MUST have a unique branch — /orchestrator:next dispatch ` +
              `keys engineer workflows by branch, so duplicate branches cannot both execute.`,
          );
        }
        // Prefix collision check (per Codex review): git stores refs
        // as path components. `feat/api` (a leaf ref) cannot coexist
        // with `feat/api/db` (would require `feat/api` to be a
        // directory). Plan-set rejects so /orchestrator:next never
        // hits "cannot lock ref ... exists" mid-dispatch.
        for (const [existing, existingIdx] of branches) {
          if (
            e.branch.startsWith(`${existing}/`)
            || existing.startsWith(`${e.branch}/`)
          ) {
            throw new Error(
              `Subtask branch prefix collision: plan.subtasks[${idx}].branch=${JSON.stringify(e.branch)} ` +
                `conflicts with plan.subtasks[${existingIdx}].branch=${JSON.stringify(existing)} ` +
                `(git stores refs as path components — one cannot be a leaf and another a parent directory). ` +
                `Choose distinct branch names with no shared path-prefix relationship.`,
            );
          }
        }
        branches.set(e.branch, idx);
      }
    }
  }
  for (let idx = 0; idx < subtasks.length; idx++) {
    const e = subtasks[idx];
    for (const dep of e.blocked_by) {
      if (!ids.has(dep)) {
        throw new Error(
          `plan.subtasks[${idx}].blocked_by references unknown subtask id ${JSON.stringify(dep)}`,
        );
      }
    }
  }
  // blocked_by must be a DAG. Unknown ids are rejected first (graph identity
  // has to be closed before the graph is walked); the walk then rejects every
  // cycle — self-reference (a 1-cycle, reported with that word so the
  // diagnostic stays recognisable), mutual A<->B, and longer. Measured
  // 2026-08-22: before it, only the 1-cycle was caught; a mutual and a
  // 3-cycle both passed plan-set and `next-ready` then answered
  // in_progress_or_blocked on every call — a silent deadlock, because a
  // cycle has no member that can be dispatched first. The walk runs on the
  // read boundary too, so a cyclic plan that is already on disk surfaces on
  // its first read (with repair/retire guidance for every cycle length,
  // 1-cycles included) instead of wedging dispatch forever.
  const cycle = findBlockedByCycle(subtasks);
  if (cycle) {
    throw new Error(formatBlockedByCycleError(cycle, { persisted }));
  }
}

// ADR-0019 PR-B — refuse mutations on legacy 1.0 files. Reads pass
// validateFrontmatter (1.0 supported), but writes back via setPlan /
// appendPhase / snapshot / ensemble helpers must abort with a
// diagnostic so legacy plans don't get half-migrated. Users either
// archive the legacy workflow or run /orchestrator:plan to start
// fresh under 1.1.
// ADR-0062 §Decision 7 — an archived macro is a frozen record. The subtask
// writers (plan-set, subtask-update including --correct, the engineer
// terminal note) refuse a path inside an `archive/` home, so a correction
// cannot be applied to history by naming the archived file directly.
function ensureNotArchived(workflowPath, writer) {
  if (basename(dirname(workflowPath)) === 'archive') {
    throw new Error(
      `${writer}: ${workflowPath} is an archived macro; archived macros are frozen records ` +
        `and are not changed in place (ADR-0062 §Decision 7).`,
    );
  }
}

function ensureMutable(fm) {
  if (fm.schema === '1.0') {
    throw new Error(
        `Cannot mutate schema 1.0 file (legacy ADR-0018 §sub-1 shape). ` +
        `Per ADR-0019 PR-B schema bump, /orchestrator:plan now emits 1.1 workflows. ` +
        `Archive this legacy workflow through /orchestrator:resume archive ` +
        `and run /orchestrator:plan on this branch to start a fresh 1.1 plan.`,
    );
  }
}

function validateHost(host) {
  if (!VALID_HOSTS.has(host)) {
    throw new Error(`Invalid host: ${host}. Must be one of ${[...VALID_HOSTS].join(', ')}`);
  }
}

function validateHookEvent(event) {
  if (!VALID_HOOK_EVENTS.has(event)) {
    throw new Error(
      `Invalid host_history event: ${event}. orchestrator MVP supports ${[...VALID_HOOK_EVENTS].join(', ')}.`,
    );
  }
}

function validateSnapshotTrigger(trigger) {
  if (!VALID_SNAPSHOT_TRIGGERS.has(trigger)) {
    throw new Error(`Invalid snapshot trigger: ${trigger}.`);
  }
}

function validateVerb(verb) {
  if (!VALID_VERBS.has(verb)) {
    throw new Error(
      `Invalid verb: ${verb}. orchestrator MVP supports ${[...VALID_VERBS].join(', ')} only.`,
    );
  }
}

function isoUtc(now = new Date()) {
  return new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// -----------------------------------------------------------------------------
// Secret scrubbing per ADR-0011 §2 — verbatim mirror.

const SECRET_PATTERNS = [
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bASIA[0-9A-Z]{16}\b/g,
  /\bgh[poushr]_[A-Za-z0-9]{36,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[bpar]-[A-Za-z0-9-]{10,}\b/g,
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
 * Throws if any workflow already exists on the same branch (per-branch
 * single-active invariant per ADR-0018 §sub-2).
 *
 * Caller is expected to hold the directory lock. Use createWorkflow()
 * for the lock-wrapped variant. The `ownership` object (when provided)
 * carries the directory-lock token and is forwarded to `atomicWrite()`
 * for pre-commit recheck.
 */
export async function createWorkflowUnderLock({
  repoRoot,
  verb,
  workflowType = 'macro',
  originalRequest,
  gitBaseline,
  host,
  currentPhase = 'phase-0',
  nextAction = '',
  bodyTitle,
  now = new Date(),
}, ownership = null) {
  validateVerb(verb);
  validateHost(host);
  if (workflowType !== 'macro') {
    throw new Error(
      `createWorkflow: workflowType must be 'macro' (got ${JSON.stringify(workflowType)})`,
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

  // ADR-0067 Decision 2: across the repository — the read set, the root the
  // macro goes to, and the own homes of every other worktree.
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
        `Resume on this branch, or archive the existing workflow first.`,
    );
  }

  const workflowId = generateWorkflowId(verb, { now });
  const nowIso = isoUtc(now);
  const scrubbedRequest = singleLine(scrubSecrets(originalRequest ?? ''));

  const frontmatter = {
    schema: SCHEMA_VERSION,
    workflow_id: workflowId,
    workflow_type: workflowType,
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
    plan: { subtasks: [] },
    host_history: [
      { host, at: nowIso, event: 'created' },
    ],
  };

  const title = bodyTitle ?? `orchestrator:${verb}`;
  const body =
    `# ${title}\n\n` +
    `## Original Request\n\n` +
    `${scrubbedRequest || '(no original request recorded)'}\n\n` +
    `## Phase notes\n\n` +
    `### ${currentPhase}\n\n`;

  const filePath = join(storage.workflows, `${workflowId}.md`);
  await ensureDir(storage.workflows, 0o700);
  await atomicWrite(filePath, revisedText(frontmatter, body), ownership);

  return { workflowId, filePath, frontmatter, body };
}

// ADR-0067 Decision 1(a): a macro is created in the checkout while shared
// creation is off; once it is on, under AGENTIC_STATE_BASE, else the default
// state root. Throws on an unreadable switch or a refused AGENTIC_STATE_BASE.
export async function createWorkflow(args) {
  assertAbsoluteRepoRoot(args.repoRoot);
  const placement = creationRoot(args.repoRoot, { env: args.env ?? process.env });
  const storage = await resolveWorkflowStorage(placement.root, { mode: 'write' });
  return withCreationLocks(storage, ({ lockPath, token }) =>
    createWorkflowUnderLock(args, { lockPath, token, storage }),
  );
}

// -----------------------------------------------------------------------------
// Public API: appendPhase

export async function appendPhase({
  workflowPath,
  host,
  verb,
  phaseLabel,
  phaseNote,
  currentPhase,
  nextAction,
  event = 'resumed',
  now = new Date(),
  // ADR-0062 §Decision 4 — refuse, under this write's own lock, when the
  // macro is terminal. /orchestrator:plan passes it on both of its phase
  // appends, so a macro finalized by another session between a check and
  // the append cannot be left with terminal_marker and a non-terminal phase.
  requireOpen = false,
  // C132 — the run this note belongs to. When the macro records it as
  // phase_note_run_ids, the note is already there: nothing is written and the
  // result says `skipped`. Otherwise the append records it, in the same write.
  // A keyed append carries a note: a record with no note would skip the real
  // one on the retry.
  runId,
}) {
  validateHost(host);
  validateHookEvent(event);
  if (verb !== undefined) validateVerb(verb);
  if (runId !== undefined && !isSafeConsensusRunId(runId)) {
    throw new Error(
      `append: --run-id must be a run id of [A-Za-z0-9_-] starting with a letter or digit, ` +
        `at most 128 characters (got ${JSON.stringify(runId)}) (C132)`,
    );
  }
  if (runId !== undefined && (typeof phaseNote !== 'string' || phaseNote.trim() === '')) {
    throw new Error('append: --run-id records a phase note, so it needs --phase-note (or --phase-note-file) with text (C132)');
  }

  return withFileLock(workflowPath, async ({ lockPath, token }) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    ensureMutable(frontmatter);
    if (requireOpen && frontmatter.terminal_marker === true) {
      throw new Error(
        `append: this terminal macro is not revised (current_phase ` +
          `${JSON.stringify(frontmatter.current_phase)}, ADR-0062 §Decision 4). ` +
          `Archive it (/orchestrator:resume archive) and start a new /orchestrator:plan.`,
      );
    }
    if (runId !== undefined && phaseNoteRunIds(frontmatter).includes(runId)) {
      return { frontmatter, workflowPath, skipped: true };
    }
    const nowIso = isoUtc(now);

    if (runId !== undefined) frontmatter[PHASE_NOTE_RUN_IDS] = [...phaseNoteRunIds(frontmatter), runId].slice(-PHASE_NOTE_RUN_IDS_MAX).join(' ');
    if (currentPhase !== undefined) frontmatter.current_phase = currentPhase;
    if (nextAction !== undefined) frontmatter.next_action = nextAction;
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event },
    ];

    const heading = phaseLabel ? `### ${phaseLabel}\n\n` : '';
    const note = phaseNote ? `${phaseNote}\n\n` : '';
    const newBody = `${body}${heading}${note}`;

    await atomicWrite(
      workflowPath,
      revisedText(frontmatter, newBody),
      { lockPath, token },
    );
    return { frontmatter, workflowPath, skipped: false };
  });
}

// -----------------------------------------------------------------------------
// Public API: snapshot — used by hooks per ADR-0011 §4 + ADR-0018 §sub-1
// Stop-as-snapshot policy

export async function snapshot({
  workflowPath,
  host,
  trigger,
  statusDigest,
  now = new Date(),
}) {
  validateHost(host);
  validateSnapshotTrigger(trigger);

  return withFileLock(workflowPath, async ({ lockPath, token }) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    ensureMutable(frontmatter);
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
    await atomicWrite(
      workflowPath,
      assembleWorkflowFile(frontmatter, body),
      { lockPath, token },
    );
    return { frontmatter, workflowPath };
  });
}

// -----------------------------------------------------------------------------
// Public API: setCheckpoint — orchestrator meta-command parity.

/**
 * Set `latest_checkpoint` on a macro workflow and append a `checkpointed`
 * host_history entry under the per-file lock. This mirrors engineer's
 * ADR-0017 §sub-decision-2 surface, but the workflow namespace remains
 * orchestrator-specific (`workflow_type: macro`, plan/subtasks schema).
 */
export async function setCheckpoint({
  workflowPath,
  host,
  summary,
  now = new Date(),
}) {
  validateHost(host);
  if (typeof summary !== 'string' || summary.length === 0) {
    throw new Error('setCheckpoint: summary must be a non-empty string');
  }

  return withFileLock(workflowPath, async ({ lockPath, token }) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    ensureMutable(frontmatter);
    const nowIso = isoUtc(now);

    frontmatter.latest_checkpoint = { at: nowIso, summary };
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event: 'checkpointed' },
    ];

    await atomicWrite(
      workflowPath,
      revisedText(frontmatter, body),
      { lockPath, token },
    );
    return { frontmatter, workflowPath };
  });
}

// -----------------------------------------------------------------------------
// Public API: read

export async function readWorkflow(workflowPath) {
  const text = await readFile(workflowPath, 'utf8');
  return parseWorkflowFile(text);
}

// -----------------------------------------------------------------------------
// Ensemble bookkeeping (ADR-0017 §sub-4 mirror)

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
  if (started_at !== undefined && typeof started_at !== 'string') {
    throw new Error(
      `recordPendingEnsemble: started_at must be a string (got ${typeof started_at})`,
    );
  }
  return withFileLock(workflowPath, async ({ lockPath, token }) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    ensureMutable(frontmatter);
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
    // C163 A1a — a review's attempt is registered (open) in the same write.
    stageReviewAttempt(frontmatter, {
      id: run_id, phase, type: ensemble_type, state: 'open', run_id, registered_at: nowIso,
    });
    frontmatter.updated_at = nowIso;
    await atomicWrite(
      workflowPath,
      revisedText(frontmatter, body),
      { lockPath, token },
    );
    return { frontmatter, workflowPath };
  });
}

// C163 A1a — the ledger of the macro's own run `runId`, in the macro's home
// (`<state>/peer-runs/<run id>/`, beside `workflows/`), when its handle is
// there and names this macro: `{handle, dir}`; null otherwise (a run whose
// ledger is gone, or another home's). The home is the one the path names and
// the one the file physically sits in, so a path through a linked directory
// finds the ledger the runner wrote beside the real file.
function ledgerHandle(workflowPath, runId) {
  if (!/^[A-Za-z0-9._:-]+$/.test(runId) || runId.includes('..')) return null;
  let real;
  try {
    real = realpathSync(workflowPath);
  } catch {
    return null;
  }
  const homes = [...new Set([dirname(dirname(resolvePath(workflowPath))), dirname(dirname(real))])];
  for (const home of homes) {
    const dir = join(home, 'peer-runs', runId);
    try {
      const h = JSON.parse(readFileSync(join(dir, 'handle.json'), 'utf8'));
      if (h?.run_id !== runId || h.kind !== 'ensemble' || typeof h.workflow_path !== 'string') continue;
      if (realpathSync(h.workflow_path) === real) return { handle: h, dir };
    } catch {
      // Not in this home.
    }
  }
  return null;
}

// C163 A1a — whether a completed run's answer can be used, read as the
// persona settle reads it (completedAnswer) from the ledger directory its
// handle was found in: the envelope's stdout for a json run, the stdout log
// otherwise. 'unreadable' when it cannot be read, 'empty' when it is blank,
// null when it holds an answer.
function ledgerAnswer(dir, handle) {
  let answer;
  try {
    if (handle.output_format === 'json') {
      const envelope = JSON.parse(readFileSync(join(dir, 'envelope.json'), 'utf8'));
      answer = typeof envelope?.stdout === 'string' ? envelope.stdout : null;
    } else {
      answer = readFileSync(join(dir, 'stdout.log'), 'utf8');
    }
  } catch {
    answer = null;
  }
  if (answer === null) return 'unreadable';
  return answer.trim() === '' ? 'empty' : null;
}

// C163 A1a — stage one review-attempt write on a frontmatter read under the
// workflow's lock, for the caller's own write (as the persona state.mjs
// does). A type that is no review records nothing; a document this writer
// cannot read is left as it is, with a warning: recording never stops the
// write it rides on. `listed` is the results list the caller's write prunes,
// its own row appended (a commit's), whose gaps are observed before the prune.
function stageReviewAttempt(frontmatter, attempt, { listed = frontmatter.ensemble_results, cap = ENSEMBLE_RESULTS_RETENTION_CAP } = {}) {
  if (!isReviewType(attempt.type)) return { recorded: false, changed: false };
  const record = { ...attempt };
  if (record.verdict !== undefined && !(typeof record.verdict === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(record.verdict))) delete record.verdict;
  let out;
  try {
    out = applyReviewAttempt(frontmatter[REVIEW_ATTEMPTS_KEY], record, {
      results: frontmatter.ensemble_results, listed, cap,
    });
  } catch (err) {
    // An attempt the document refuses is not recorded, and its gap still is:
    // the results the prune cuts are observed against the document as it was.
    const gaps = observeReviewGaps(frontmatter[REVIEW_ATTEMPTS_KEY], frontmatter.ensemble_results, { cap, listed });
    out = { recorded: false, changed: gaps.changed, raw: gaps.raw, diagnostic: err.message };
  }
  if (out.diagnostic) process.stderr.write(`⚠ review attempt ${attempt.id} not recorded: ${out.diagnostic}\n`);
  if (out.changed) frontmatter[REVIEW_ATTEMPTS_KEY] = out.raw;
  return out;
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
  now = new Date(),
}) {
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
  if (completed_at !== undefined && typeof completed_at !== 'string') {
    throw new Error(
      `commitEnsemble: completed_at must be a string (got ${typeof completed_at})`,
    );
  }
  return withFileLock(workflowPath, async ({ lockPath, token }) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    ensureMutable(frontmatter);
    const nowIso = isoUtc(now);

    const pending = Array.isArray(frontmatter.pending_ensemble)
      ? frontmatter.pending_ensemble
      : [];
    frontmatter.pending_ensemble = pending.filter((e) => e.run_id !== run_id);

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

    // C163 A1a — close the review attempt from the run's evidence. The plan's
    // commit carries the local synthesis's verdict even when its run found no
    // peer, so the verdict counts only for a run whose ledger, in the macro's
    // home, shows it completed with a usable answer (as the persona settle
    // maps it: how the run ended, then the answer, then the verdict). With no
    // ledger the verdict is never the outcome: a run the macro registered
    // (its pending row, or its open attempt) lost its ledger, `failed`; one it
    // never registered launched nothing, `unavailable` (the orchestrator's
    // runner finds its peer before it writes a ledger or a pending row, and
    // returns `peer_cli_not_found` with neither).
    //
    // A repeat of a result already recorded makes no outcome of its own (its
    // row was written by another commit, an older writer's when the attempt is
    // still open), and every commit that closes nothing records the gaps the
    // results show before the prune drops their rows, read from the list the
    // prune cuts (`next`, this row appended).
    //
    // The ledger is evidence only for the attempt it ran: a handle of another
    // phase or ensemble type (an `investigate` run's id committed as the
    // plan's `plan-verify`) is no review of this one, and records `failed`
    // (`ledger-mismatch`), never its verdict.
    const prunes = { listed: next, cap };
    if (!alreadyCommitted && isReviewType(ensemble_type)) {
      const ledger = ledgerHandle(workflowPath, run_id);
      const found = ledger?.handle ?? null;
      const mismatch = found !== null && (found.phase !== phase || found.ensemble_type !== ensemble_type);
      const handle = mismatch ? null : found;
      let mapped;
      let tree;
      if (mismatch) {
        mapped = { outcome: 'failed', reason: 'ledger-mismatch' };
        tree = { tree: null, tree_reason: 'evidence-mismatch' };
      } else if (handle) {
        const status = typeof handle.status === 'string' ? handle.status : 'unknown';
        mapped = outcomeOf(status !== 'completed'
          ? { status, error_kind: handle.error_kind ?? null }
          : { status, answer: ledgerAnswer(ledger.dir, handle), verdict });
        tree = treeOf(handle);
      } else {
        const doc = decodeReviewAttempts(frontmatter[REVIEW_ATTEMPTS_KEY]).doc;
        const registered = pending.some((e) => e.run_id === run_id)
          || (doc?.attempts ?? []).some((a) => (a.run_id ?? a.id) === run_id);
        mapped = registered ? { outcome: 'failed', reason: 'ledger_missing' } : { outcome: 'unavailable', reason: 'no-ledger' };
        tree = { tree: null, tree_reason: registered ? 'evidence-missing' : 'no-launch' };
      }
      stageReviewAttempt(frontmatter, {
        id: run_id, phase, type: ensemble_type, state: 'closed', run_id,
        outcome: mapped.outcome, verdict, reason: mapped.reason ?? undefined,
        status: handle?.status ?? undefined, error_kind: handle?.error_kind ?? undefined,
        ...tree, recorded_at: nowIso,
      }, prunes);
    } else {
      const out = observeReviewGaps(frontmatter[REVIEW_ATTEMPTS_KEY], frontmatter.ensemble_results, prunes);
      if (out.changed) frontmatter[REVIEW_ATTEMPTS_KEY] = out.raw;
    }

    frontmatter.ensemble_results = pruneEnsembleResults(next, cap);
    frontmatter.updated_at = nowIso;

    await atomicWrite(
      workflowPath,
      revisedText(frontmatter, body),
      { lockPath, token },
    );
    return { frontmatter, workflowPath, idempotentSkip: alreadyCommitted };
  });
}

// -----------------------------------------------------------------------------
// Public API: setPlan (ADR-0018 §sub-1 macro plan write)
//
// Atomic write of plan.{decision?, architecture?, subtasks[]} under the
// per-file lock + atomicWrite ownership-token recheck. Validates subtask
// id uniqueness, blocked_by → existing id + acyclic (self-, mutual, and
// longer cycles all rejected), and status enum.

// ADR-0062 §Decision 5 — the unblock pass both plan writers run. A `blocked`
// subtask whose `blocked_by` entries are all `completed` becomes `pending`;
// an empty `blocked_by` counts as satisfied (a revision that removed the last
// dependency). Mutates `subtasks` in place and returns the promoted ids.
function applyUnblockPass(subtasks) {
  const completedIds = new Set(
    subtasks.filter((s) => s.status === 'completed').map((s) => s.id),
  );
  const promoted = [];
  for (let i = 0; i < subtasks.length; i++) {
    const s = subtasks[i];
    if (s.status !== 'blocked') continue;
    const deps = Array.isArray(s.blocked_by) ? s.blocked_by : [];
    if (deps.every((depId) => completedIds.has(depId))) {
      subtasks[i] = { ...s, status: 'pending' };
      promoted.push(s.id);
    }
  }
  return promoted;
}

// ADR-0062 §Decision 5 — readiness facts for /orchestrator:next, taken from
// the plan rather than inferred from a status. `waiting_on` lists the
// `blocked_by` entries not yet completed; `stale_blocked` marks a `blocked`
// subtask with nothing left to wait on (a file written before the shared
// unblock pass); `ready` is what next-ready would dispatch.
export function subtaskReadiness(subtasks) {
  const completedIds = new Set(
    subtasks.filter((s) => s?.status === 'completed').map((s) => s.id),
  );
  return subtasks.map((s) => {
    const blockedBy = Array.isArray(s?.blocked_by) ? s.blocked_by : [];
    const waitingOn = blockedBy.filter((d) => !completedIds.has(d));
    return {
      id: s?.id,
      status: s?.status,
      blocked_by: blockedBy,
      waiting_on: waitingOn,
      stale_blocked: s?.status === 'blocked' && waitingOn.length === 0,
      ready: s?.status === 'pending' && waitingOn.length === 0,
    };
  });
}

// ADR-0062 §Decision 3 — a completed subtask survives a plan revision
// unchanged: the work it names (verb, branch, topic, …) and the record of its
// completion alike. A field the revision omits is carried forward; changing
// or dropping one, changing the status, or removing the subtask needs
// `correct`. A field the record never had may be added. Returns the merged
// list (new objects; the caller's array is not mutated) and the changes a
// correction made, for the audit note.
function carryCompletedSubtasks(previous, revised, { correct }) {
  const merged = revised.map((s) => (s && typeof s === 'object' ? { ...s } : s));
  const changes = [];
  const refuse = (message) => {
    throw new Error(
      `setPlan: ${message}. A completed subtask is kept as recorded (ADR-0062 §Decision 3); ` +
        `to change it deliberately, pass --correct with a reason.`,
    );
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const prev of previous) {
    if (!prev || prev.status !== 'completed') continue;
    const next = merged.find((s) => s && s.id === prev.id);
    if (!next) {
      if (!correct) refuse(`completed subtask ${JSON.stringify(prev.id)} is missing from the revision`);
      changes.push(`removed completed subtask ${JSON.stringify(prev.id)}`);
      continue;
    }
    for (const key of Object.keys(prev)) {
      if (!(key in next)) {
        next[key] = prev[key];
        continue;
      }
      if (same(next[key], prev[key])) continue;
      if (!correct) {
        refuse(`completed subtask ${JSON.stringify(prev.id)} would change ${key} from ${JSON.stringify(prev[key])} to ${JSON.stringify(next[key])}`);
      }
      changes.push(`${prev.id}.${key}: ${JSON.stringify(prev[key])} -> ${JSON.stringify(next[key])}`);
    }
  }
  return { merged, changes };
}

export async function setPlan({
  workflowPath,
  decision = null,
  architecture = null,
  subtasks,
  host,
  event = 'updated',
  now = new Date(),
  correct = false,
  reason,
  // ADR-0063 D6 — the Plan-verify verdict of the plan being written. A
  // conflict opens the plan-conflict gate in this same write, so there is no
  // moment at which a disputed plan is approvable. Optional: a plan written
  // without a verdict opens plan-approval.
  verdict,
  // ADR-0067 Decision 8 — with the verdict conflict, the run id of the
  // Plan-verify synthesis, which the plan-conflict gate records.
  runId,
}) {
  validateHost(host);
  validateHookEvent(event);
  if (!Array.isArray(subtasks)) {
    throw new Error('setPlan: subtasks must be an array');
  }
  if (verdict !== undefined && !PLAN_VERIFY_VERDICTS.has(verdict)) {
    throw new Error(
      `setPlan: verdict must be one of ${[...PLAN_VERIFY_VERDICTS].join(', ')} (got ${JSON.stringify(verdict)})`,
    );
  }
  if (runId !== undefined) {
    if (verdict !== 'conflict') {
      throw new Error('setPlan: a run id goes with the verdict conflict, which plan-conflict records it with (ADR-0067 Decision 8)');
    }
    if (!isSafeConsensusRunId(runId)) {
      throw new Error(`setPlan: ${JSON.stringify(runId)} is not a run id of [A-Za-z0-9_-] (ADR-0067 Decision 8)`);
    }
  }
  if (typeof correct !== 'boolean') {
    throw new Error('setPlan: correct must be a boolean');
  }
  if (reason !== undefined && typeof reason !== 'string') {
    throw new Error('setPlan: reason must be a string');
  }
  const reasonText = typeof reason === 'string' ? scrubSecrets(reason).trim() : '';
  if (correct && reasonText.length === 0) {
    throw new Error(
      'setPlan: --correct requires a non-empty reason (ADR-0062 §Decision 3: ' +
        'a correction records why the recorded value was wrong).',
    );
  }
  if (decision !== null && decision !== undefined && typeof decision !== 'string') {
    throw new Error(
      `setPlan: decision must be string|null (got ${typeof decision})`,
    );
  }
  if (architecture !== null && architecture !== undefined && typeof architecture !== 'string') {
    throw new Error(
      `setPlan: architecture must be string|null (got ${typeof architecture})`,
    );
  }

  ensureNotArchived(workflowPath, 'setPlan');
  return withFileLock(workflowPath, async ({ lockPath, token }) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    // Per ADR-0019 PR-B: refuse mutation on 1.0 files BEFORE running
    // validateSubtasks so legacy plans get the archive/re-plan
    // diagnostic instead of a confusing "Missing required verb"
    // (which would mislead users who haven't realized their file
    // is the legacy shape).
    ensureMutable(frontmatter);
    // ADR-0062 §Decision 4 — a terminal macro is not revised. The /plan
    // runbook rewrites current_phase around plan-set, so revising a macro
    // whose terminal_marker is set would leave the marker with a
    // non-terminal phase (archive gate A2 then rejects it forever), and it
    // would reopen a file the Stop hook may be archiving.
    if (frontmatter.terminal_marker === true) {
      throw new Error(
        `setPlan: this terminal macro is not revised (current_phase ` +
          `${JSON.stringify(frontmatter.current_phase)}, ADR-0062 §Decision 4). ` +
          `Archive it (/orchestrator:resume archive) and start a new /orchestrator:plan.`,
      );
    }
    const previous = Array.isArray(frontmatter.plan?.subtasks) ? frontmatter.plan.subtasks : [];
    const { merged, changes } = carryCompletedSubtasks(previous, subtasks, { correct });
    // Pass macro branch for the §1 prefix-collision gate so a subtask
    // branch cannot path-collide with the parent macro branch.
    validateSubtasks(merged, frontmatter.schema, frontmatter.git_baseline?.branch ?? null);
    const promoted = applyUnblockPass(merged);
    // setPlan never auto-terminals (ADR-0062 §Decision 5): the runbook would
    // overwrite the terminal phase right after, and closing a macro is
    // /orchestrator:finalize's decision. The caller reports it instead.
    const allTerminal = merged.length > 0
      && merged.every((s) => TERMINAL_SUBTASK_STATUSES.has(s.status));
    const nowIso = isoUtc(now);

    const plan = { subtasks: merged };
    if (decision !== null && decision !== undefined) {
      plan.decision = decision;
    }
    if (architecture !== null && architecture !== undefined) {
      plan.architecture = architecture;
    }
    frontmatter.plan = plan;
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event },
    ];

    // ADR-0063 D6 — any plan write revokes an approval: the plan goes back to
    // pending and waits on the owner's approval of what was just written. A
    // plan-conflict gate on the previous plan goes with it; the revision was
    // verified again, and its own verdict decides which gate it opens.
    const conflict = verdict === 'conflict';
    const approvalNote = describeApprovalReset(frontmatter, { conflict });
    resetPlanApproval(frontmatter, workflowPath, nowIso, { conflict, runId });
    validateSchema12Fields(frontmatter);
    // ADR-0067 Decision 8 — a re-plan replaces the gate without a clear, so
    // every task file of the macro is retired before the write, once the new
    // plan has passed every check: the previous plan's proposal is never
    // current beside the new one. A write that fails after this leaves the
    // previous gate with no current proposal, never a stale one.
    const retired = [];
    for (const old of await liveConsensusRuns(workflowPath, frontmatter.workflow_id)) {
      retired.push(await retireConsensusTask(workflowPath, frontmatter.workflow_id, old, { lockPath, token }));
    }

    const noteHeading = `### plan-set @ ${nowIso}\n\n`;
    const noteSummary =
      `${merged.length} subtask${merged.length === 1 ? '' : 's'}` +
      `${decision ? ', decision recorded' : ''}` +
      `${architecture ? ', architecture recorded' : ''}` +
      `${promoted.length > 0 ? `; unblocked: ${promoted.join(', ')}` : ''}.\n\n`;
    const correctionNote = changes.length > 0
      ? `Correction (--correct): ${changes.join('; ')}.\n\n`
      : '';
    const reasonNote = reasonText.length > 0 ? `Reason: ${reasonText}\n\n` : '';
    const newBody = `${body}${noteHeading}${noteSummary}${approvalNote}${correctionNote}${reasonNote}`;

    await atomicWrite(
      workflowPath,
      revisedText(frontmatter, newBody),
      { lockPath, token },
    );
    return {
      frontmatter, workflowPath, promoted, allTerminal,
      retiredConsensus: retired.map((r) => r.retired).filter(Boolean),
      warnings: retired.map((r) => r.warning).filter(Boolean),
    };
  });
}

// -----------------------------------------------------------------------------
// Public API: plan approval and the macro owner gates (ADR-0063 D6)
//
// The macro's approval moves through four states, each change one write under
// the macro's lock that leaves the §0.1 invariants holding:
//
//   (any)  ──plan-set──►  pending, gate plan-approval
//   (any)  ──plan-set --verdict conflict──►  pending, gate plan-conflict
//   pending, gate plan-approval  ──awaiting-owner-set plan-conflict──►  pending, gate plan-conflict
//   pending, gate plan-conflict  ──awaiting-owner-clear plan-conflict──►  pending, gate plan-approval
//   pending, gate plan-approval | absent | approved  ──plan-approve──►  approved (no gate)
//
// plan-approve refuses while plan-conflict is set, and plan-approval is never
// cleared except by approving: a pending plan always has a gate to halt on.
// Only the owner leaves a gate — clearing and approving are refused under an
// autopilot run.

// Repo-relative path of a macro file, from the state home it lives in rather
// than from repo_root (which records where the repository was when the macro
// was created).
function macroPointer(workflowPath, anchor) {
  const home = inferStorageFromWorkflowPath(workflowPath)?.home ?? 'canonical';
  return `${STATE_HOMES[home].workflowDirRel}/${basename(workflowPath)}#${anchor}`;
}

// ADR-0067 Decision 8 — every write that sets a gate sets the run id or
// deletes it; it returns the run id it replaced, whose task file the caller
// retires once the write has landed.
function setMacroGate(frontmatter, gate, { since, pointer, runId }) {
  const replaced = frontmatter[AWAITING_OWNER_RUN_ID];
  frontmatter.awaiting_owner_gate = gate;
  frontmatter.awaiting_owner_since = since;
  frontmatter.awaiting_owner_pointer = pointer;
  if (runId === undefined) delete frontmatter[AWAITING_OWNER_RUN_ID];
  else frontmatter[AWAITING_OWNER_RUN_ID] = runId;
  return replaced !== undefined && replaced !== runId ? replaced : null;
}

function clearMacroGate(frontmatter) {
  for (const k of AWAITING_OWNER_KEYS) delete frontmatter[k];
  delete frontmatter[AWAITING_OWNER_RUN_ID];
}

function resetPlanApproval(frontmatter, workflowPath, nowIso, { conflict = false, runId } = {}) {
  frontmatter.plan_approval_status = 'pending';
  delete frontmatter.plan_approval_approved_at;
  delete frontmatter.plan_approval_plan_hash;
  // ADR-0068 Decision 8, item 6 — the record of rebindings stays, as history
  // and for the next approval's deliveries; without its approval's stamp it
  // binds nothing.
  delete frontmatter[APPROVAL_ID_KEY];
  return setMacroGate(frontmatter, conflict ? 'plan-conflict' : 'plan-approval', {
    since: nowIso,
    pointer: macroPointer(workflowPath, conflict ? ENSEMBLE_SYNTHESIS_ANCHOR : MACRO_PLAN_ANCHOR),
    runId: conflict ? runId : undefined,
  });
}

// -----------------------------------------------------------------------------
// ADR-0067 Decision 8 — the macro's consensus task file
//
// A Plan-verify verdict of conflict sets plan-conflict with the run id of that
// synthesis, and the plan runbook writes the contested items to
// `<home>/consensus/<macro-id>.<run-id>.md`, in the macro's own home, where
// `runtime:consensus plan --task-file` reads them. The file is current only
// while plan-conflict names the run, ensemble_results holds the run with the
// verdict conflict, and the file exists. Every way the gate leaves retires the
// file (renamed `<macro-id>.<run-id>.resolved.md`, kept as evidence); plan-set
// retires every task file of the macro before it writes. Nothing here runs the
// consensus round: the owner does.

function consensusTaskPaths(workflowPath, workflowId, runId) {
  if (!isSafeConsensusRunId(runId) || typeof workflowId !== 'string' || !CONSENSUS_WORKFLOW_ID_RE.test(workflowId)) {
    return null;
  }
  const storage = workflowStorage(workflowPath);
  if (!storage) return null;
  const { consensus, consensusDirRel } = statePaths(storage.stateRoot, storage.home);
  const name = `${workflowId}.${runId}`;
  if (dirname(join(consensus, `${name}.md`)) !== consensus) return null;
  return {
    dir: consensus,
    file: join(consensus, `${name}.md`),
    resolved: join(consensus, `${name}.resolved.md`),
    pointer: `${consensusDirRel}/${name}.md`,
  };
}

// Whether the macro's lock still holds this writer's token, read again just
// before a task file is moved, as atomicWrite does before its commit: a writer
// whose lock was reclaimed as stale never retires a file the new owner made
// current.
async function holdsLock({ lockPath, token }) {
  return (await readFile(lockPath, 'utf8').catch(() => null)) === token;
}

// Rename a task file to its `.resolved.md` name, holding the macro's lock
// (`ownership`, as withFileLock gives it). Absent is nothing to retire; a lost
// lock or any other failure is a warning, since a file whose run the gate no
// longer names is not current, whatever its name.
export async function retireConsensusTask(workflowPath, workflowId, runId, ownership) {
  const paths = consensusTaskPaths(workflowPath, workflowId, runId);
  if (!paths) return { retired: null, warning: null };
  if (!(await holdsLock(ownership))) {
    return {
      retired: null,
      warning: `the consensus task file ${paths.file} was not retired: another writer reclaimed the lock on the macro`,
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

// Every live task file of a macro, by run id: `<macro-id>.<run-id>.md`, not
// the retired `.resolved.md` ones. The run-id alphabet has no `.`, so a name
// splits one way only.
async function liveConsensusRuns(workflowPath, workflowId) {
  const storage = workflowStorage(workflowPath);
  if (!storage || typeof workflowId !== 'string' || !CONSENSUS_WORKFLOW_ID_RE.test(workflowId)) return [];
  let names;
  try {
    names = await readdir(statePaths(storage.stateRoot, storage.home).consensus);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const prefix = `${workflowId}.`;
  return names
    .filter((n) => n.startsWith(prefix) && n.endsWith('.md') && !n.endsWith('.resolved.md'))
    .map((n) => n.slice(prefix.length, -'.md'.length))
    .filter(isSafeConsensusRunId)
    .sort();
}

const consensusPathWord = (text) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`);
// The bounded round ADR-0067 Decision 8 proposes, with the task file's
// absolute path (consensus.mjs resolves a relative one against its cwd).
function consensusCommand(taskFile, host) {
  return `${host === 'codex' ? '$' : '/'}runtime:consensus plan --task-file ${consensusPathWord(taskFile)} --peers claude,codex --max-rounds 2`;
}

/**
 * ADR-0067 Decision 8 — write the contested items of a Plan-verify conflict as
 * the macro's consensus task file for that run, and return the round it
 * proposes. Under the macro's lock, the run must be recorded in
 * ensemble_results with the verdict conflict (ensemble-commit came first).
 */
export async function writeConsensusTask(args) {
  ensureNotArchived(args.workflowPath, 'consensus-task');
  return withFileLock(args.workflowPath, (ownership) => writeConsensusTaskUnderLock(args, ownership));
}

// writeConsensusTask's body, for a caller already holding the macro's lock:
// the file is published with atomicWrite and the lock's token, so a writer
// whose lock was reclaimed never overwrites the new owner's task file.
export async function writeConsensusTaskUnderLock({ workflowPath, runId, text, host = 'claude' }, ownership) {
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
    throw new Error(`consensus-task: run ${runId} has no ensemble result on this macro; commit it first (ensemble-commit) (ADR-0067 Decision 8)`);
  }
  if (result.verdict !== 'conflict') {
    throw new Error(
      `consensus-task: run ${runId} is recorded with verdict ${JSON.stringify(result.verdict)}, not conflict; only a conflict is put to a consensus round (ADR-0067 Decision 8)`,
    );
  }
  // C132 — the owner cleared this run's plan-conflict gate, deciding the
  // conflict: no round, also for a runbook that read the gate before the clear.
  if (frontmatter[PLAN_CONFLICT_CLEARED_RUN_ID] === runId) {
    throw new Error(`consensus-task: the owner cleared the plan-conflict gate of run ${runId} (plan_conflict_cleared_run_id); its conflict is decided and gets no consensus round (C132)`);
  }
  const paths = consensusTaskPaths(workflowPath, frontmatter.workflow_id, runId);
  if (!paths) throw new Error(`consensus-task: ${JSON.stringify(workflowPath)} is not a macro file under an orchestrator state home`);
  await ensureDir(paths.dir, 0o700);
  await atomicWrite(paths.file, `${scrubSecrets(text).trim()}\n`, ownership);
  return { path: paths.file, pointer: paths.pointer, runId, command: consensusCommand(paths.file, host) };
}

/**
 * ADR-0067 Decision 8 — the macro's consensus proposal, read-only: current
 * only while plan-conflict names a run, ensemble_results holds that run with
 * the verdict conflict, and its task file exists.
 */
export async function consensusProposal({ workflowPath, host = 'claude' }) {
  validateHost(host);
  const { frontmatter } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  const gate = frontmatter.awaiting_owner_gate ?? null;
  const runId = frontmatter[AWAITING_OWNER_RUN_ID] ?? null;
  const not = (reason) => ({ current: false, reason, gate, run_id: runId });
  if (gate !== 'plan-conflict') return not(gate === null ? 'no owner gate is set' : `the owner gate ${gate} is not plan-conflict`);
  if (runId === null) return not('the plan-conflict gate records no run id (raised by hand, or set before ADR-0067)');
  const result = (frontmatter.ensemble_results ?? []).find((e) => e?.run_id === runId);
  if (!result) return not(`run ${runId} has no ensemble result on this macro`);
  if (result.verdict !== 'conflict') return not(`run ${runId} is recorded with verdict ${result.verdict}`);
  const paths = consensusTaskPaths(workflowPath, frontmatter.workflow_id, runId);
  if (!paths) return not('the macro file is under no state home');
  if (!(await pathStat(paths.file))) return not(`the task file ${paths.pointer} does not exist`);
  return { current: true, gate, run_id: runId, task_file: paths.file, pointer: paths.pointer, command: consensusCommand(paths.file, host) };
}

// The plan-set note's approval line, from the state before the reset.
function describeApprovalReset(frontmatter, { conflict = false } = {}) {
  const gate = conflict
    ? 'plan-conflict: the Plan-verify ensemble reported a conflict'
    : 'plan-approval';
  let was = '';
  if (frontmatter.plan_approval_status === 'approved') {
    was = ` Revoked the approval of ${frontmatter.plan_approval_approved_at} ` +
      `(hash ${frontmatter.plan_approval_plan_hash.slice(0, 12)}).`;
  } else if (frontmatter.awaiting_owner_gate === 'plan-conflict') {
    was = ` Replaced the plan-conflict gate set at ${frontmatter.awaiting_owner_since}.`;
  }
  return `Plan approval: pending (awaiting_owner_gate=${gate}).${was}\n\n`;
}

function refuseUnderAutopilot(env, what) {
  if (isAutopilotRun(env)) {
    throw new Error(
      `${what} refused under autopilot (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}): ` +
        'only the owner resolves an owner gate or approves a plan (ADR-0063 Q2)',
    );
  }
}

/**
 * ADR-0063 D6 — record that the macro waits on an owner judgment, with the
 * same contract as the engineer's awaiting-owner-set, on the macro gates.
 * Both gates concern a plan pending approval, so this is refused unless
 * plan-set has put the plan there. Setting the gate that is already set
 * replaces its pointer and since; a different gate is refused, except the one
 * transition the conflict path needs: plan-approval → plan-conflict.
 */
export async function setAwaitingOwner({
  workflowPath,
  host,
  gate,
  pointer,
  since,
  now = new Date(),
}) {
  validateHost(host);
  const fields = {
    awaiting_owner_gate: gate,
    awaiting_owner_since: since ?? isoUtc(now),
    awaiting_owner_pointer: pointer,
  };
  validateEnumScalar('awaiting_owner_gate', fields.awaiting_owner_gate, VALID_MACRO_OWNER_GATES);
  validateIsoUtc('awaiting_owner_since', fields.awaiting_owner_since);
  validateAwaitingOwnerPointer(fields.awaiting_owner_pointer);
  ensureNotArchived(workflowPath, 'awaiting-owner-set');
  return withFileLock(workflowPath, async ({ lockPath, token }) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    ensureMutable(frontmatter);
    if (frontmatter.plan_approval_status !== 'pending') {
      throw new Error(
        `awaiting-owner-set: ${gate} is set only on a plan pending approval, and this macro's ` +
          `plan_approval_status is ${frontmatter.plan_approval_status ?? 'absent'}. ` +
          'plan-set puts a written plan there (ADR-0063 D6).',
      );
    }
    const current = frontmatter.awaiting_owner_gate;
    if (current !== gate && !(current === 'plan-approval' && gate === 'plan-conflict')) {
      throw new Error(
        `awaiting-owner-set: owner gate ${current} is set on this macro; ${gate} is not set over it. ` +
          'Clearing plan-conflict (awaiting-owner-clear --gate plan-conflict) returns the plan to plan-approval.',
      );
    }
    const nowIso = isoUtc(now);
    // A gate set here records no run id (ADR-0067 Decision 8): the key is
    // deleted, and the task file of the run it named is retired.
    const replacedRunId = setMacroGate(frontmatter, gate, {
      since: fields.awaiting_owner_since,
      pointer: fields.awaiting_owner_pointer,
    });
    validateSchema12Fields(frontmatter);
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event: 'updated' },
    ];
    await atomicWrite(
      workflowPath,
      revisedText(frontmatter, body),
      { lockPath, token },
    );
    const retired = replacedRunId === null
      ? { retired: null, warning: null }
      : await retireConsensusTask(workflowPath, frontmatter.workflow_id, replacedRunId, { lockPath, token });
    return { frontmatter, workflowPath, retired };
  });
}

/**
 * ADR-0063 D6 / Q2 — the owner resolves a macro gate. The gate named must be
 * the one set. Clearing plan-conflict returns the plan to plan-approval (it
 * is still pending approval); plan-approval itself is resolved only by
 * approving the plan. Refused under an autopilot run. The resolution is
 * recorded as a phase note, with the since and pointer it replaced.
 */
export async function clearAwaitingOwner({
  workflowPath,
  host,
  gate,
  env = process.env,
  now = new Date(),
}) {
  validateHost(host);
  refuseUnderAutopilot(env, 'awaiting-owner-clear');
  validateEnumScalar('awaiting_owner_gate', gate, VALID_MACRO_OWNER_GATES);
  ensureNotArchived(workflowPath, 'awaiting-owner-clear');
  return withFileLock(workflowPath, async ({ lockPath, token }) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    ensureMutable(frontmatter);
    const current = frontmatter.awaiting_owner_gate;
    if (current === undefined) {
      throw new Error(`awaiting-owner-clear: no owner gate is set on this macro (asked to clear ${gate})`);
    }
    if (current !== gate) {
      throw new Error(`awaiting-owner-clear: the owner gate set on this macro is ${current}, not ${gate}`);
    }
    if (gate === 'plan-approval') {
      throw new Error(
        'awaiting-owner-clear: plan-approval is resolved by approving the plan ' +
          '(plan-approve, /orchestrator:approve), not cleared (ADR-0063 D6)',
      );
    }
    const nowIso = isoUtc(now);
    const runId = frontmatter[AWAITING_OWNER_RUN_ID];
    const note =
      `### Owner gate resolved: ${gate} at ${nowIso}\n\n` +
      `Cleared awaiting_owner (since ${frontmatter.awaiting_owner_since}, ` +
      `pointer ${frontmatter.awaiting_owner_pointer}${runId !== undefined ? `, run ${runId}` : ''}). ` +
      'The plan is still pending approval (awaiting_owner_gate=plan-approval).\n\n';
    // ADR-0067 Decision 8 — the run id goes with plan-conflict, and its task
    // file is retired once this write has landed.
    setMacroGate(frontmatter, 'plan-approval', {
      since: nowIso,
      pointer: macroPointer(workflowPath, MACRO_PLAN_ANCHOR),
    });
    // C132 — the machine record of the clear: which run's gate it was.
    if (runId !== undefined) frontmatter[PLAN_CONFLICT_CLEARED_RUN_ID] = runId;
    validateSchema12Fields(frontmatter);
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event: 'updated' },
    ];
    await atomicWrite(
      workflowPath,
      revisedText(frontmatter, `${body}${note}`),
      { lockPath, token },
    );
    const retired = runId === undefined
      ? { retired: null, warning: null }
      : await retireConsensusTask(workflowPath, frontmatter.workflow_id, runId, { lockPath, token });
    return { frontmatter, workflowPath, retired };
  });
}

/**
 * ADR-0063 D6 — the owner approves the macro plan as it stands. Records
 * `approved`, the time, and computePlanHash of the plan read under the lock,
 * and removes the plan-approval gate. `expectHash` binds the approval to the
 * plan the owner was shown: a different current hash is refused. Refused
 * under an autopilot run, while plan-conflict is set, on an empty plan, and on
 * a terminal macro. Approving a plan already approved at the same hash writes
 * nothing. A macro no 1.2 writer planned (no approval keys) can be approved.
 *
 * ADR-0068 Decision 8 — every approval first joins the macro's run lock as an
 * admission (item 3), released when it returns: it is refused beside a live
 * run or another admitted command, and nothing starts while it holds it. It
 * then records, with the approval, a rebinding of each in-progress child whose
 * topic or profile the plan changed since its dispatch, and the notes due to
 * the active ones (item 4), which it delivers after its write while it still
 * holds the admission (deliverPendingRebindings; `engineerRoot` is the
 * engineer plugin whose `append` writes them, and none leaves them pending).
 * `expectRebind` binds the approval to the rebinding view the owner was shown
 * (`plan-hash` rebind_digest), and is required whenever that view has rows.
 */
export async function approvePlan({
  workflowPath,
  host,
  expectHash,
  expectRebind,
  engineerRoot,
  repoRoot,
  env = process.env,
  now = new Date(),
}) {
  validateHost(host);
  refuseUnderAutopilot(env, 'plan-approve');
  if (expectHash !== undefined) validatePlanHash('--expect-hash', expectHash);
  if (expectRebind !== undefined) validatePlanHash('--expect-rebind', expectRebind);
  ensureNotArchived(workflowPath, 'plan-approve');
  const scanRoot = repoRoot ?? workflowStateRoot(workflowPath);
  return withApprovalAdmission({ workflowPath, host, env, caller: 'plan-approve' }, async (admission) => {
    const approved = await writeApproval({ workflowPath, host, expectHash, expectRebind, scanRoot, now });
    if (approved.noop || approved.pendingDeliveries === 0) return approved;
    approved.deliveries = await deliverPendingRebindings({
      workflowPath, host, engineerRoot, repoRoot: scanRoot, env, now, admitted: true, admission,
    });
    return approved;
  });
}

// ADR-0068 Decision 8, item 3 — `fn` runs holding an admission entry in the
// macro's run lock (scripts/lib/run-locks.mjs, command `approve`), joined
// before the macro's file lock and released however `fn` ends. The lock lives
// under the main worktree of the macro's state root. A process killed while
// it holds it leaves the entry, which the next join's refusal names with the
// command that releases it. `fn` gets the admission ({ stateRoot, macroId,
// admissionId, keep }); it sets `keep` when a delivery writer it started may
// outlive it (fencedAppend), and the entry then stays for the owner to release.
async function withApprovalAdmission({ workflowPath, host, env, caller, command = 'approve' }, fn) {
  const stateRoot = workflowStateRoot(workflowPath);
  if (stateRoot === null) {
    throw new Error(`${caller}: ${workflowPath} is under no state home, so the macro's run lock cannot be found`);
  }
  const macroId = basename(workflowPath, '.md');
  let joined;
  try {
    joined = await joinAdmission({
      command, checkout: stateRoot, macroId, host, env, resolveCheckout: false,
    });
  } catch (err) {
    if (!(err instanceof LockHeldError)) throw err;
    throw new Error(
      `${caller}: refused, nothing written: ${err.message}. An approval waits until no run of this macro is live ` +
        'and no other command holds its lock (ADR-0068 Decision 8, item 3): stop the run, or wait for it to drain, ' +
        'and approve again.',
    );
  }
  const admission = { stateRoot, macroId, admissionId: joined.admissionId, keep: false };
  try {
    return await fn(admission);
  } finally {
    if (joined.admissionId !== '' && !admission.keep) {
      releaseAdmission({ checkout: stateRoot, macroId, admissionId: joined.admissionId, resolveCheckout: false });
    }
  }
}

async function writeApproval({ workflowPath, host, expectHash, expectRebind, scanRoot, now }) {
  return withFileLock(workflowPath, async ({ lockPath, token }) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    ensureMutable(frontmatter);
    if (frontmatter.terminal_marker === true) {
      throw new Error(
        `plan-approve: this macro is terminal (current_phase ${JSON.stringify(frontmatter.current_phase)}); ` +
          'there is nothing left to approve (ADR-0062 §Decision 4).',
      );
    }
    const subtasks = Array.isArray(frontmatter.plan?.subtasks) ? frontmatter.plan.subtasks : [];
    if (subtasks.length === 0) {
      throw new Error('plan-approve: the macro plan has no subtasks to approve; write a plan first (/orchestrator:plan)');
    }
    if (frontmatter.awaiting_owner_gate === 'plan-conflict') {
      throw new Error(
        `plan-approve: the plan's Plan-verify ensemble reported a conflict (${frontmatter.awaiting_owner_pointer}). ` +
          'Revise the plan (/orchestrator:plan), or, having decided the conflict, clear it with ' +
          'awaiting-owner-clear --gate plan-conflict and approve again (ADR-0063 D6).',
      );
    }
    const planHash = computePlanHash(subtasks);
    if (expectHash !== undefined && expectHash !== planHash) {
      throw new Error(
        `plan-approve: the plan changed since it was shown (shown ${expectHash.slice(0, 12)}, ` +
          `now ${planHash.slice(0, 12)}); review it again before approving`,
      );
    }
    // ADR-0068 Decision 8, items 2 and 4 — what this approval rebinds and
    // tells, derived under the lock from the children as they are now. It
    // approves what it showed: a view that differs from the one shown refuses.
    const { previous, reconciled, acknowledged, view } = rebindView({ frontmatter, scanRoot });
    if (view.rows.length > 0 && expectRebind === undefined) {
      throw new Error(
        `plan-approve: this approval rebinds or tells ${view.rows.length} subtask` +
          `${view.rows.length === 1 ? '' : 's'} (${view.rows.map((r) => r.subtask).join(', ')}); pass --expect-rebind ` +
          'with the rebind_digest plan-hash prints beside them, so the approval is given for what was shown (ADR-0068 Decision 8, item 2).',
      );
    }
    if (expectRebind !== undefined && expectRebind !== view.digest) {
      throw new Error(
        `plan-approve: the in-progress children changed since they were shown (shown ${expectRebind.slice(0, 12)}, ` +
          `now ${view.digest.slice(0, 12)}): a child's state, recorded dispatch or next step, or a delivery, ` +
          'is not what was shown. Review it again before approving (ADR-0068 Decision 8, item 2).',
      );
    }
    for (const d of view.deliveries) {
      if ([d.from.profile, d.from.topic, d.to.profile, d.to.topic].some((t) => t.includes('\0'))) {
        throw new Error(`plan-approve: the words told to ${d.child} (${d.subtask}) hold a NUL byte, which no note carries; fix the plan`);
      }
    }
    // Item 3 — an approval that records or changes a rebinding, or a note,
    // waits while that subtask is held, its release awaits its comparison, or
    // a persona operation is open in its lane. A note carried as it was, for a
    // child no row decides, is not changed; nor is a rebinding the readable
    // record holds already, every field of it the same (its child, the child's
    // state, the words from and to, the fields changed): no note follows it
    // and nothing a release's comparison reads of it changes, so an approval
    // of another subtask's change proceeds beside its hold. The record is
    // taken as it reads, its stamp current or not: an approval re-recording
    // what it holds changes nothing either way.
    const held = previous.status === 'readable' ? previous.record.rebindings : [];
    const kept = (e) => held.some((h) => h.subtask === e.subtask && h.child === e.child && h.child_state === e.child_state
      && h.from_digest === e.from_digest && h.to_digest === e.to_digest && canonicalJson(h.fields) === canonicalJson(e.fields));
    const touched = new Set([
      ...view.rebindings.filter((e) => !kept(e)).map((e) => e.subtask),
      ...view.deliveries.filter((d) => !d.untouched).map((d) => d.subtask),
    ]);
    for (const subtaskId of touched) {
      const branch = subtasks.find((s) => s?.id === subtaskId)?.branch ?? null;
      // The child files this approval found for it, read directly, whatever
      // home they are in (the lane scan lists the state homes only).
      const childPaths = [...new Set(view.rows.filter((r) => r.subtask === subtaskId && typeof r.path === 'string').map((r) => r.path))];
      const blockers = rebindBlockers({ workflowPath, subtaskId, branch, childPaths });
      if (blockers.length > 0) {
        throw new Error(
          `plan-approve: the approval would rebind or tell ${subtaskId}, which is held or has a release awaiting ` +
            `its comparison: ${blockers.join('; ')}. Nothing was written (ADR-0068 Decision 8, item 3).`,
        );
      }
    }
    const content = (r) => canonicalJson({ rebindings: r.rebindings, carried: r.carried, told: r.told, unknown: r.unknown ?? [] });
    const unchanged = frontmatter.plan_approval_status === 'approved'
      && frontmatter.plan_approval_plan_hash === planHash
      && view.deliveries.length === 0
      && acknowledged.length === 0
      && (previous.status === 'absent'
        ? view.rebindings.length === 0 && view.carried.length === 0 && Object.keys(view.told).length === 0
        : previous.status === 'readable' && stampMatches(previous.record, frontmatter)
          && previous.record.pending.length === 0 && content(previous.record) === content(view));
    if (unchanged) {
      return {
        frontmatter,
        workflowPath,
        planHash,
        approvedAt: frontmatter.plan_approval_approved_at,
        noop: true,
        rebindings: view.rebindings.length,
        pendingDeliveries: 0,
      };
    }
    const nowIso = isoUtc(now);
    const approvalId = newApprovalId();
    // When a record was last replaced unread: what a child there by then was
    // told is known only from a note since, which every binding write checks
    // (vouchChild). Kept by every approval after it. Taken here, under the
    // locks the write holds, never from `now`, which the call may have taken
    // long before: a child started after it is taken to have lost nothing.
    const replacedAt = previous.status === 'unreadable'
      ? isoUtc(new Date(Math.max(Date.now(), now.getTime())))
      : reconciled.record?.replaced_at;
    const record = {
      v: 1,
      approval: { id: approvalId, at: nowIso, hash: planHash },
      rebindings: view.rebindings,
      carried: view.carried,
      told: view.told,
      ...(view.unknown.length > 0 ? { unknown: view.unknown } : {}),
      ...(replacedAt !== undefined ? { replaced_at: replacedAt } : {}),
      pending: view.deliveries.map((d) => ({
        delivery_id: d.delivery_id ?? newDeliveryId(), child: d.child, subtask: d.subtask, from: d.from, to: d.to,
        ...(d.restate ? { restate: true } : {}),
      })),
    };
    // Refused past its cap before anything is written.
    const recordText = isEmptyRecord(record) ? null : serializeRebindRecord(record);
    let replaced = '';
    if (frontmatter.plan_approval_status === 'approved' && frontmatter.plan_approval_plan_hash === planHash) {
      replaced = ` Re-records the approval of ${frontmatter.plan_approval_approved_at}, whose record of rebindings ` +
        'was not current.';
    } else if (frontmatter.plan_approval_status === 'approved') {
      replaced = ` Replaces the approval of ${frontmatter.plan_approval_approved_at} ` +
        `(hash ${frontmatter.plan_approval_plan_hash.slice(0, 12)}), which no longer matched the plan.`;
    } else if (frontmatter.awaiting_owner_gate === 'plan-approval') {
      replaced = ` Cleared awaiting_owner plan-approval (since ${frontmatter.awaiting_owner_since}).`;
    }
    const note =
      `### Plan approved at ${nowIso} (hash ${planHash.slice(0, 12)})\n\n` +
      `${subtasks.length} subtask${subtasks.length === 1 ? '' : 's'}: ` +
      `${subtasks.map((s) => s.id).join(', ')}.${replaced}\n\n` +
      rebindAudit({ view, record, previous, reconciled, acknowledged });
    frontmatter.plan_approval_status = 'approved';
    frontmatter.plan_approval_approved_at = nowIso;
    frontmatter.plan_approval_plan_hash = planHash;
    frontmatter[APPROVAL_ID_KEY] = approvalId;
    if (recordText === null) delete frontmatter[REBIND_KEY];
    else frontmatter[REBIND_KEY] = recordText;
    if (frontmatter.awaiting_owner_gate === 'plan-approval') clearMacroGate(frontmatter);
    validateSchema12Fields(frontmatter);
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event: 'updated' },
    ];
    await atomicWrite(
      workflowPath,
      revisedText(frontmatter, `${body}${note}`),
      { lockPath, token },
    );
    return {
      frontmatter, workflowPath, planHash, approvedAt: nowIso, noop: false,
      rebindings: record.rebindings.length, pendingDeliveries: record.pending.length,
    };
  });
}

// -----------------------------------------------------------------------------
// Public API: updateSubtask (ADR-0019 PR-C0)
//
// Atomic single-subtask mutation. Updates one `plan.subtasks[i]` entry
// by `id` without rewriting the entire plan. Required by PR-C
// (engineer-local parent-writeback helper) and PR-D
// (/orchestrator:next + /orchestrator:done) — those callers
// transition exactly one subtask's status / records the dispatched
// engineer_workflow_id / writes back commit + closed_at on completion.
//
// Side effects applied atomically with the primary mutation:
//   - Unblock pass (per ADR-0019 §4 step 6): any subtask with
//     `status: 'blocked'` whose `blocked_by` predecessors are now all
//     `completed` transitions to `'pending'`.
//   - Auto-terminal pass (per ADR-0019 §4 step 7): if this update
//     caused ALL subtasks to reach a terminal status
//     (`completed | deferred | abandoned`) AND the macro's
//     `terminal_marker` is not already set, also write
//     `terminal_marker: true` AND `current_phase: 'commit-complete'`.
//     This is the happy-path auto-promotion that lets the macro
//     stop-archive A1/A2 gates pass without an explicit /finalize call.
//
// Immutable fields (rejected if supplied): `id`, `verb`, `branch`,
// `blocked_by`, `profile`, `topic`, `label`. These are plan-time
// decisions; changing them requires `setPlan` (full re-plan).

const TERMINAL_SUBTASK_STATUSES = new Set(['completed', 'deferred', 'abandoned']);

const UPDATE_SUBTASK_ALLOWED_KEYS = new Set([
  'workflowPath', 'subtaskId', 'status', 'engineerWorkflowId',
  'commit', 'prUrl', 'closedAt', 'host', 'event', 'now',
  // ADR-0031 amendment — behavioral opt-in for the activation sidecar (NOT a
  // subtask field; never enters the update payload). Production CLI passes true.
  'emitHandoff',
  // ADR-0062 §Decision 3 — write controls, not subtask fields. `correct`
  // (with a `reason`) is the only way to replace a recorded commit / pr_url /
  // closed_at; `reason` alone is noted with the write; `expectBranch` refuses
  // the write when the plan changed after the caller resolved the landing.
  'correct', 'reason', 'expectBranch',
  // ADR-0067 Decision 4, item 5 — /orchestrator:next's writeback binds the
  // child it dispatched only to the subtask it dispatched: these, with
  // `expectBranch`, refuse the write when a plan revision changed what the
  // dispatch read.
  'expectVerb', 'expectProfile', 'expectTopic',
  // The dispatch the child records at its creation, which every binding of a
  // child compares (below). `waiveDispatch` (with a `reason`) is the operator's
  // override when that record cannot be read: the write is not compared, and
  // the macro body records why. `waiveTold` (with a `reason`) is done's
  // override of the told check for an archived child, which no note reaches
  // (ADR-0068 Decision 8, item 4): the dispatch is compared, and the macro
  // body records the waiver and why.
  'expectDispatch', 'waiveDispatch', 'waiveTold',
  // ADR-0069 Decision 3 — done's record that the owner accepts a landing
  // that differs from what was reviewed (with a `reason`). It and the two
  // waivers are the owner's overrides: each is refused when `env` (default
  // process.env) names an autopilot run, since only the owner gives them.
  'acceptLandedChange', 'env',
  // ADR-0074 Decision 5, item 2 (C1) — a write control: `{ revision, digest
  // }`, the basis a continued transition's check read, compared under the
  // lock before anything changes.
  'basis',
]);

// The plan-time fields a caller may expect unchanged, by option name. An empty
// expected profile or topic stands for an absent one, and trailing newlines
// are not compared: a runbook reads each field through a command
// substitution, which drops them.
const EXPECTED_SUBTASK_FIELDS = [
  ['expectVerb', 'verb'],
  ['expectProfile', 'profile'],
  ['expectTopic', 'topic'],
];

// ADR-0067 Decision 4, item 5 — the dispatch a child records when
// /orchestrator:next creates it (the engineer's `dispatch-selection`): the
// macro and subtask it was dispatched for and, recorded at its creation, the
// branch, verb, profile and topic Phase 1 selected. A child created before the
// record carries only the branch it was created on. Every path that binds a
// child to a subtask, or moves a subtask on a child's behalf, passes it, and
// the write is refused under the macro's file lock when the subtask no longer
// matches: the child was dispatched for the subtask as it was then.
const DISPATCH_KEYS = ['macro', 'subtask', 'branch', 'verb', 'profile', 'topic'];

export function parseExpectDispatch(value, caller) {
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch (err) {
      throw new Error(`${caller}: expectDispatch is not JSON: ${err.message}`);
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${caller}: expectDispatch must be an object`);
  }
  for (const [key, field] of Object.entries(parsed)) {
    if (!DISPATCH_KEYS.includes(key)) {
      throw new Error(`${caller}: expectDispatch has unknown key ${JSON.stringify(key)} (allowed: ${DISPATCH_KEYS.join(', ')})`);
    }
    if (typeof field !== 'string') {
      throw new Error(`${caller}: expectDispatch.${key} must be a string`);
    }
  }
  for (const key of ['macro', 'subtask', 'branch']) {
    if (!parsed[key]) throw new Error(`${caller}: expectDispatch.${key} must be a non-empty string`);
  }
  if ('verb' in parsed && parsed.verb.length === 0) {
    throw new Error(`${caller}: expectDispatch.verb must be a non-empty string when present`);
  }
  return parsed;
}

// What differs between the subtask as the locked read has it and the dispatch
// the child records: [{ field, message }], empty when nothing does. Another
// macro or subtask is the only difference reported, since nothing else is
// then compared. An empty profile or topic stands for an absent one, and
// trailing newlines are not compared (EXPECTED_SUBTASK_FIELDS).
function dispatchMismatches({ frontmatter, subtaskId, current, expectDispatch }) {
  if (expectDispatch.macro !== frontmatter.workflow_id) {
    return [{ field: 'macro', message: `the child was dispatched by macro ${JSON.stringify(expectDispatch.macro)}, not ${JSON.stringify(frontmatter.workflow_id)}` }];
  }
  if (expectDispatch.subtask !== subtaskId) {
    return [{ field: 'subtask', message: `the child was dispatched for subtask ${JSON.stringify(expectDispatch.subtask)}, not ${JSON.stringify(subtaskId)}` }];
  }
  const out = [];
  if (current.branch !== expectDispatch.branch) {
    out.push({ field: 'branch', message: `branch is ${JSON.stringify(current.branch)}; the child was dispatched for ${JSON.stringify(expectDispatch.branch)}` });
  }
  for (const field of ['verb', 'profile', 'topic']) {
    if (!(field in expectDispatch)) continue;
    const now = String(current[field] || '').replace(/\n+$/, '');
    const dispatched = expectDispatch[field].replace(/\n+$/, '');
    if (now !== dispatched) {
      out.push({ field, message: `${field} is ${JSON.stringify(now)}; the child was dispatched for ${JSON.stringify(dispatched)}` });
    }
  }
  return out;
}

// ADR-0068 Decision 8, item 6 — a write whose dispatch differs from the
// subtask is accepted only under the current approval's rebinding of that
// very child (lib/rebind.mjs rebindingVerdict); a matching dispatch is
// compared as before, whatever the approval. Returns null for a match, the
// verdict of an accepted rebinding, or throws dispatch-changed.
function compareDispatch(caller, { frontmatter, subtaskId, current, expectDispatch, child, waived = false }) {
  const mismatches = dispatchMismatches({ frontmatter, subtaskId, current, expectDispatch });
  if (mismatches.length === 0) return null;
  const verdict = rebindingVerdict({
    fm: frontmatter, approval: planApprovalState(frontmatter), subtaskId, current, expectDispatch, child, mismatches, waived,
  });
  if (!verdict.ok) throw dispatchRefusal(caller, subtaskId, mismatches, verdict.why);
  return verdict;
}

function dispatchRefusal(caller, subtaskId, mismatches, why) {
  const words = mismatches.every((m) => REBINDABLE_FIELDS.includes(m.field));
  return new Error(
    `${caller}: subtask ${JSON.stringify(subtaskId)} changed after its child was dispatched ` +
      `(dispatch-changed): ${mismatches.map((m) => m.message).join('; ')}. No rebinding applies: ${why}. ` +
      `Nothing was written (ADR-0067 Decision 4, item 5; ADR-0068 Decision 8): ` +
      `archive the child and dispatch the subtask again, or revise the plan back` +
      `${words ? ', or have the owner approve the plan as it stands (/orchestrator:approve), which rebinds the child and tells it the change' : ''}.`,
  );
}

// The macro-body sentence of a write accepted under a rebinding.
function reboundNote(verdict, child) {
  return `Rebound (ADR-0068 Decision 8): accepted under the approval of ${verdict.approval.at} ` +
    `(approval ${verdict.approval.id}), which rebound ${child} from its dispatch on ${verdict.entry.fields.join(' and ')}.`;
}

// ADR-0062 §Decision 3 — provenance fields a later write may fill but never
// replace without `correct`. `closed_at` differs on every re-run (a fresh
// timestamp), so a differing value is dropped rather than refused.
const RECORDED_PROVENANCE_KEYS = ['commit', 'pr_url'];

export async function updateSubtask(opts) {
  if (typeof opts !== 'object' || opts === null) {
    throw new Error('updateSubtask: opts must be an object');
  }
  // ADR-0019 PR-C0 — reject unknown keys at the API boundary so an
  // imported caller spreading a subtask object can't silently bypass
  // the immutable-field contract. Immutable plan-time fields
  // (id, verb, branch, blocked_by, profile, topic, label) must go
  // through setPlan, not updateSubtask.
  for (const key of Object.keys(opts)) {
    if (!UPDATE_SUBTASK_ALLOWED_KEYS.has(key)) {
      throw new Error(
        `updateSubtask: unknown option ${JSON.stringify(key)}. ` +
          `Allowed: ${[...UPDATE_SUBTASK_ALLOWED_KEYS].join(', ')}. ` +
          `Immutable plan-time fields (id, verb, branch, blocked_by, profile, topic, label) ` +
          `must be changed via setPlan (full re-plan).`,
      );
    }
  }
  const {
    workflowPath,
    subtaskId,
    status,
    engineerWorkflowId,
    commit,
    prUrl,
    closedAt,
    host,
    event = 'updated',
    now = new Date(),
    // ADR-0031 amendment — opt-in (production CLI subtask-update sets true).
    // Fires the activation sidecar ONLY when this call's auto-terminal pass
    // actually promotes the macro to terminal; default off keeps the helper
    // side-effect-free for tests / internal callers.
    emitHandoff = false,
    correct = false,
    reason,
    expectBranch,
    waiveDispatch = false,
    waiveTold = false,
    acceptLandedChange = false,
    env = process.env,
    basis,
  } = opts;
  const expected = basisOf(basis);
  const expectDispatch = opts.expectDispatch === undefined
    ? undefined
    : parseExpectDispatch(opts.expectDispatch, 'updateSubtask');
  validateHost(host);
  validateHookEvent(event);
  if (typeof subtaskId !== 'string' || subtaskId.length === 0) {
    throw new Error('updateSubtask: subtaskId must be a non-empty string');
  }
  if (typeof correct !== 'boolean') {
    throw new Error('updateSubtask: correct must be a boolean');
  }
  if (typeof waiveDispatch !== 'boolean') {
    throw new Error('updateSubtask: waiveDispatch must be a boolean');
  }
  if (typeof waiveTold !== 'boolean') {
    throw new Error('updateSubtask: waiveTold must be a boolean');
  }
  if (typeof acceptLandedChange !== 'boolean') {
    throw new Error('updateSubtask: acceptLandedChange must be a boolean');
  }
  // ADR-0069 Decision 3, ADR-0063 Q2 — the owner's overrides, refused under an
  // autopilot run before anything is read or written: a worker that reruns
  // done with one of them would record the owner's judgment in the owner's
  // name. The driver halts on what needs it, and the owner reruns done.
  const overrides = [
    [waiveDispatch, '--waive-dispatch'],
    [waiveTold, '--waive-told'],
    [acceptLandedChange, '--accept-landed-change'],
  ].filter(([on]) => on).map(([, flag]) => flag);
  if (overrides.length > 0 && isAutopilotRun(env)) {
    throw new Error(
      `updateSubtask: ${overrides.join(', ')} refused under autopilot (AGENTIC_AUTOPILOT=${env.AGENTIC_AUTOPILOT}): ` +
        'only the owner waives a check or accepts a landing its reviews do not vouch for (ADR-0063 Q2, ADR-0069 Decision 3)',
    );
  }
  if (reason !== undefined && typeof reason !== 'string') {
    throw new Error('updateSubtask: reason must be a string');
  }
  const reasonText = typeof reason === 'string' ? scrubSecrets(reason).trim() : '';
  if (correct && reasonText.length === 0) {
    throw new Error(
      'updateSubtask: --correct requires a non-empty reason (ADR-0062 §Decision 3: ' +
        'a correction records why the recorded value was wrong).',
    );
  }
  // ADR-0067 Decision 4, item 5 — a write in an owner's name compares the
  // dispatch that owner records. When the record cannot be read, the operator
  // may complete without it, saying why; the reason goes into the macro body.
  if (waiveDispatch) {
    if (reasonText.length === 0) {
      throw new Error(
        'updateSubtask: --waive-dispatch requires a non-empty reason (ADR-0067 Decision 4, item 5: ' +
          'a write not compared with its owner\'s dispatch records why).',
      );
    }
    if (expectDispatch !== undefined) {
      throw new Error('updateSubtask: pass --expect-dispatch or --waive-dispatch, not both');
    }
    if (typeof engineerWorkflowId !== 'string' || engineerWorkflowId.length === 0) {
      throw new Error('updateSubtask: --waive-dispatch names no owner; pass --engineer-workflow-id');
    }
  }
  // ADR-0068 Decision 8, item 4 — done's waiver of the told check, for the
  // completion of an archived child the record cannot vouch for (vouchChild).
  if (waiveTold) {
    if (reasonText.length === 0) {
      throw new Error(
        'updateSubtask: --waive-told requires a non-empty reason (ADR-0068 Decision 8, item 4: ' +
          'a completion of a child the record cannot vouch for records why).',
      );
    }
    if (waiveDispatch) throw new Error('updateSubtask: pass --waive-dispatch or --waive-told, not both');
    if (status !== 'completed') throw new Error('updateSubtask: --waive-told applies only to a completion (--status completed)');
    if (typeof engineerWorkflowId !== 'string' || engineerWorkflowId.length === 0) {
      throw new Error('updateSubtask: --waive-told names no owner; pass --engineer-workflow-id');
    }
  }
  // ADR-0069 Decision 3 — the owner's acceptance of a landed change its reviews
  // do not vouch for: a completion with the landed commit, and why.
  if (acceptLandedChange) {
    if (reasonText.length === 0) {
      throw new Error(
        'updateSubtask: --accept-landed-change requires a non-empty reason (ADR-0069 Decision 3: ' +
          'the owner records why a landing its reviews do not vouch for is accepted).',
      );
    }
    if (status !== 'completed' || typeof commit !== 'string' || commit.length === 0) {
      throw new Error('updateSubtask: --accept-landed-change applies only to a completion with its landed commit (--status completed --commit)');
    }
  }
  if (expectBranch !== undefined && (typeof expectBranch !== 'string' || expectBranch.length === 0)) {
    throw new Error('updateSubtask: expectBranch must be a non-empty string');
  }
  for (const [option] of EXPECTED_SUBTASK_FIELDS) {
    const expected = opts[option];
    if (expected === undefined) continue;
    if (typeof expected !== 'string' || (option === 'expectVerb' && expected.length === 0)) {
      throw new Error(`updateSubtask: ${option} must be a ${option === 'expectVerb' ? 'non-empty ' : ''}string`);
    }
  }
  ensureNotArchived(workflowPath, 'updateSubtask');

  // Build the update payload — only the mutation-allowed fields.
  // `undefined` means "leave existing value untouched"; explicit
  // `null` is rejected as ambiguous (callers should omit instead).
  const payload = {};
  const reject = (name, v) => {
    if (v === null) {
      throw new Error(
        `updateSubtask: ${name} must not be null (omit the argument to leave existing value untouched)`,
      );
    }
  };
  reject('status', status);
  reject('engineerWorkflowId', engineerWorkflowId);
  reject('commit', commit);
  reject('prUrl', prUrl);
  reject('closedAt', closedAt);
  if (status !== undefined) {
    if (!VALID_SUBTASK_STATUSES.has(status)) {
      throw new Error(
        `updateSubtask: status invalid: ${JSON.stringify(status)}. ` +
          `Must be one of ${[...VALID_SUBTASK_STATUSES].join(', ')}.`,
      );
    }
    // ADR-0019 §4 — terminal-partial statuses (deferred, abandoned)
    // are the /orchestrator:finalize and /orchestrator:abort decision
    // domains; they MUST come through setPlan (full re-plan), not
    // single-subtask update. Allowing them here would let a caller
    // bypass /finalize-/abort terminal_marker + current_phase labels
    // (the auto-terminal pass below would mislabel the macro as
    // commit-complete instead of finalized/aborted).
    if (status === 'deferred' || status === 'abandoned') {
      throw new Error(
        `updateSubtask: cannot set status to ${JSON.stringify(status)} ` +
          `via single-subtask update — those terminal-partial states ` +
          `are owned by /orchestrator:finalize / /orchestrator:abort ` +
          `(via setPlan), so terminal_marker + current_phase land on ` +
          `the correct finalize/abort labels rather than the happy-path ` +
          `'commit-complete'.`,
      );
    }
    payload.status = status;
  }
  if (engineerWorkflowId !== undefined) {
    if (typeof engineerWorkflowId !== 'string' || engineerWorkflowId.length === 0) {
      throw new Error('updateSubtask: engineerWorkflowId must be a non-empty string');
    }
    payload.engineer_workflow_id = engineerWorkflowId;
  }
  if (commit !== undefined) {
    if (typeof commit !== 'string' || commit.length === 0) {
      throw new Error('updateSubtask: commit must be a non-empty string');
    }
    payload.commit = commit;
  }
  if (prUrl !== undefined) {
    if (typeof prUrl !== 'string' || prUrl.length === 0) {
      throw new Error('updateSubtask: prUrl must be a non-empty string');
    }
    payload.pr_url = prUrl;
  }
  if (closedAt !== undefined) {
    if (typeof closedAt !== 'string' || closedAt.length === 0) {
      throw new Error('updateSubtask: closedAt must be a non-empty string');
    }
    payload.closed_at = closedAt;
  }
  if (Object.keys(payload).length === 0) {
    throw new Error(
      'updateSubtask: at least one mutable field must be supplied (status / engineerWorkflowId / commit / prUrl / closedAt)',
    );
  }

  const result = await withFileLock(workflowPath, async ({ lockPath, token }) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    assertFirstWriteBasis(frontmatter, body, expected, workflowPath);
    ensureMutable(frontmatter);

    const subtasks = frontmatter.plan?.subtasks;
    if (!Array.isArray(subtasks)) {
      throw new Error(
        'updateSubtask: workflow has no plan.subtasks[]; run /orchestrator:plan first',
      );
    }
    const targetIdx = subtasks.findIndex((s) => s.id === subtaskId);
    if (targetIdx === -1) {
      throw new Error(
        `updateSubtask: subtask id ${JSON.stringify(subtaskId)} not found in plan.subtasks[]`,
      );
    }

    const nowIso = isoUtc(now);
    const current = subtasks[targetIdx];

    // ADR-0062 §Decision 3 — the caller resolved the landing against this
    // branch; a plan revision in between must not let that result complete
    // different work.
    if (expectBranch !== undefined && current.branch !== expectBranch) {
      throw new Error(
        `updateSubtask: subtask ${JSON.stringify(subtaskId)} branch is ` +
          `${JSON.stringify(current.branch)}, not the expected ${JSON.stringify(expectBranch)}; ` +
          `the plan changed after the caller read the subtask (a landing resolved, or a dispatch). Read it again.`,
      );
    }
    for (const [option, field] of EXPECTED_SUBTASK_FIELDS) {
      if (opts[option] === undefined) continue;
      const now = String(current[field] || '').replace(/\n+$/, '');
      const expected = opts[option].replace(/\n+$/, '');
      if (now !== expected) {
        throw new Error(
          `updateSubtask: subtask ${JSON.stringify(subtaskId)} ${field} is ` +
            `${JSON.stringify(now)}, not the expected ${JSON.stringify(expected)}; ` +
            `the plan changed after the caller read the subtask (a dispatch). Read it again.`,
        );
      }
    }
    const rebound = expectDispatch === undefined
      ? null
      : compareDispatch('updateSubtask', { frontmatter, subtaskId, current, expectDispatch, child: engineerWorkflowId, waived: waiveTold });

    // ADR-0019 §4 precondition — terminal-partial states (deferred /
    // abandoned) are ABSORBING. Once `/orchestrator:finalize` or
    // `/orchestrator:abort` sets a subtask to deferred/abandoned, no
    // single-subtask update can transition it back — that would
    // resurrect a subtask whose terminal decision the user already
    // recorded, breaking the all-subtasks-terminal lifecycle invariant
    // §5 macro-archive depends on. Any update (completion writeback
    // OR non-completion mutation such as a delayed /next setting
    // status=in_progress + engineerWorkflowId) is skipped with a
    // diagnostic. Only setPlan (full re-plan) can change a
    // terminal-partial subtask's shape.
    if (current.status === 'deferred' || current.status === 'abandoned') {
      return {
        frontmatter,
        workflowPath,
        updatedSubtask: current,
        autoTerminal: false,
        skipped: true,
        skipReason: `subtask ${JSON.stringify(subtaskId)} already terminal as ${current.status}; ` +
          `single-subtask update ignored to preserve /finalize or /abort decision ` +
          `(ADR-0019 §4 precondition — terminal-partial states are absorbing). ` +
          `Use setPlan if a full re-plan is intended.`,
      };
    }

    // ADR-0019 §4 — `completed` is absorbing for status transitions.
    // A delayed /next post-dispatch writeback or any caller cannot
    // resurrect a subtask after engineer Stop or /done marked it
    // completed; that would leave terminal_marker / current_phase set
    // from the prior auto-terminal pass while plan.subtasks[] is no
    // longer all-terminal, breaking the macro stop-archive gates.
    // Idempotent metadata updates from the same owner (e.g., adding
    // pr_url after the initial commit writeback) are still allowed —
    // those don't touch status.
    if (current.status === 'completed' && 'status' in payload && payload.status !== 'completed') {
      return {
        frontmatter,
        workflowPath,
        updatedSubtask: current,
        autoTerminal: false,
        skipped: true,
        skipReason: `subtask ${JSON.stringify(subtaskId)} already completed; ` +
          `status downgrade to ${JSON.stringify(payload.status)} ignored — ` +
          `'completed' is absorbing for status transitions (ADR-0019 §4). ` +
          `Use setPlan if a full re-plan is intended.`,
      };
    }

    // ADR-0019 §4 ownership check — once an engineer_workflow_id is
    // recorded for a subtask, completion-side writebacks (status →
    // completed, commit, closed_at) MUST carry the matching owner id.
    // Stale or misrouted writebacks (missing id, or different id) are
    // rejected so the original child's writeback path stays the
    // single source of truth. Non-completion updates (e.g., reading
    // a status that already reflects the child's progress) don't
    // require the id.
    const hasCompletionFields =
      payload.status === 'completed'
      || 'commit' in payload
      || 'closed_at' in payload
      || 'pr_url' in payload;

    // ADR-0019 §4 — every completion writeback (status=completed,
    // commit, closed_at, pr_url) MUST supply engineer_workflow_id.
    // This covers BOTH the first-write case (current.engineer_workflow_id
    // absent — establishes owner) AND the subsequent-write case
    // (current.engineer_workflow_id present — must match). Without
    // this gate, a caller could write completion artifacts to an
    // unowned subtask, then a later misrouted writeback could
    // overwrite them with no single-writer enforcement available.
    if (hasCompletionFields && typeof payload.engineer_workflow_id !== 'string') {
      throw new Error(
        `updateSubtask: completion writeback (status=completed / commit / closed_at / pr_url) ` +
          `MUST supply --engineer-workflow-id so the subtask binds to its child workflow. ` +
          `Without an owner id, later writebacks cannot be verified against stale dispatches.`,
      );
    }

    if (typeof current.engineer_workflow_id === 'string' && current.engineer_workflow_id.length > 0) {
      if (hasCompletionFields) {
        // engineer_workflow_id must match (presence already guaranteed
        // by the gate above).
        if (payload.engineer_workflow_id !== current.engineer_workflow_id) {
          throw new Error(
            `updateSubtask: engineer_workflow_id mismatch on subtask ${JSON.stringify(subtaskId)}. ` +
              `Existing: ${JSON.stringify(current.engineer_workflow_id)}, ` +
              `incoming: ${JSON.stringify(payload.engineer_workflow_id)}. ` +
              `Ownership is single-writer once set; archive or reconcile the stale child workflow first.`,
          );
        }
      } else if (
        typeof payload.engineer_workflow_id === 'string'
        && payload.engineer_workflow_id !== current.engineer_workflow_id
      ) {
        // Non-completion path also rejects mismatched ids (so a
        // re-attach via /next can't accidentally overwrite the
        // owner record either).
        throw new Error(
          `updateSubtask: engineer_workflow_id mismatch on subtask ${JSON.stringify(subtaskId)}. ` +
            `Existing: ${JSON.stringify(current.engineer_workflow_id)}, ` +
            `incoming: ${JSON.stringify(payload.engineer_workflow_id)}. ` +
            `Ownership is single-writer once set; archive or reconcile the stale child workflow first.`,
        );
      }
    }

    // ADR-0068 Decision 8, item 4 — a re-attach, and a completion, bind the
    // child they name only while the macro's record can vouch for what that
    // child was told, whatever the dispatch comparison above found, as does a
    // write of completion provenance (commit, pr_url, closed_at). The child
    // is the one the write names, else the owner recorded. A write that only
    // names the owner (done's binding line) accepts none of the child's work,
    // which only these writes and the terminal writeback do: vouching it would
    // leave a child no approval can tell (no owner, several claimants) with no
    // way to be named, and so never told.
    const bindsChild = typeof payload.engineer_workflow_id === 'string' ? payload.engineer_workflow_id : current.engineer_workflow_id;
    const binds = current.status !== 'completed'
      && (payload.status === 'in_progress' || payload.status === 'completed' || hasCompletionFields);
    if (waiveTold && !binds) {
      throw new Error(
        `updateSubtask: --waive-told waives nothing: subtask ${JSON.stringify(subtaskId)} is already completed, so this ` +
          'write binds no child; rerun without it. Nothing was written (ADR-0068 Decision 8, item 4).',
      );
    }
    const vouchNote = binds && typeof bindsChild === 'string' && bindsChild.length > 0
      ? vouchChild('updateSubtask', {
        frontmatter, workflowPath, subtaskId, current, child: bindsChild,
        waive: waiveTold ? 'told' : waiveDispatch ? 'dispatch' : null,
      })
      : '';

    // ADR-0062 §Decision 3 — a recorded value is not replaced silently. The
    // engineer Stop hook used to re-send the branch tip after Phase 7 had
    // recorded it, and the merge below replaced the record (docket C14).
    const corrections = [];
    for (const key of RECORDED_PROVENANCE_KEYS) {
      if (!(key in payload)) continue;
      const recorded = current[key];
      if (typeof recorded !== 'string' || recorded.length === 0 || recorded === payload[key]) continue;
      if (!correct) {
        throw new Error(
          `updateSubtask: subtask ${JSON.stringify(subtaskId)} already records ${key} ` +
            `${JSON.stringify(recorded)}; refusing ${JSON.stringify(payload[key])}. ` +
            `Automatic writes never replace a recorded value (ADR-0062 §Decision 3). ` +
            `To correct it deliberately, pass --correct with a reason.`,
        );
      }
      corrections.push({ key, from: recorded, to: payload[key] });
    }
    if (
      'closed_at' in payload
      && typeof current.closed_at === 'string'
      && current.closed_at.length > 0
      && current.closed_at !== payload.closed_at
    ) {
      if (correct) {
        corrections.push({ key: 'closed_at', from: current.closed_at, to: payload.closed_at });
      } else {
        // A re-run carries a fresh timestamp; the recorded completion time stays.
        delete payload.closed_at;
      }
    }

    const changedKeys = Object.keys(payload).filter((k) => current[k] !== payload[k]);
    if (changedKeys.length === 0 && vouchNote === '') {
      return {
        frontmatter,
        workflowPath,
        updatedSubtask: current,
        autoTerminal: false,
        skipped: true,
        noop: true,
        skipReason: `subtask ${JSON.stringify(subtaskId)} already records these values; nothing written.`,
      };
    }

    // Apply primary mutation.
    const updated = { ...current, ...payload };
    subtasks[targetIdx] = updated;

    // Unblock pass — shared with setPlan (ADR-0062 §Decision 5).
    applyUnblockPass(subtasks);

    // Auto-terminal pass — if all subtasks are now terminal AND macro
    // has not already been marked terminal (by /finalize or /abort),
    // auto-promote macro to commit-complete. Track whether this
    // invocation actually performed the promotion so callers can
    // distinguish a fresh happy-path auto-terminal from a state
    // that was already terminal-marked by an earlier /finalize.
    const allTerminal = subtasks.every((s) => TERMINAL_SUBTASK_STATUSES.has(s.status));
    const autoTerminalSetThisCall = allTerminal && frontmatter.terminal_marker !== true;
    if (autoTerminalSetThisCall) {
      frontmatter.terminal_marker = true;
      frontmatter.current_phase = 'commit-complete';
      // Completion-output contract: the pre-terminal next_action (e.g.
      // "Dispatch the first ready subtask") is stale the moment the last
      // subtask lands — the sidecar footer would otherwise recommend it as
      // next work. Rewrite it to the auto-terminal reality in the same pass.
      frontmatter.next_action = 'All subtasks are terminal; the macro will auto-archive on the next Stop. Review the landed subtasks, then plan or dispatch the next work item.';
    } else if (payload.status === 'completed' && current.status !== 'completed') {
      // ADR-0062 — the engineer terminal note pointed next_action at
      // /orchestrator:done for this subtask; once that is recorded, say what
      // comes next instead of leaving the stale instruction for the footer.
      const prefix = host === 'codex' ? '$' : '/';
      const readyIds = subtaskReadiness(subtasks).filter((r) => r.ready).map((r) => r.id);
      const inFlight = subtasks.filter((s) => s.status === 'in_progress').map((s) => s.id);
      frontmatter.next_action = readyIds.length > 0
        ? `${subtaskId} is recorded; dispatch ${readyIds[0]} with ${prefix}orchestrator:next`
        : inFlight.length > 0
          ? `${subtaskId} is recorded; record ${inFlight.join(', ')} with ${prefix}orchestrator:done once each pull request merges`
          : `${subtaskId} is recorded; no subtask is ready — review the plan`;
    }

    // Re-validate the full plan against schema invariants (catches
    // any caller violations that slipped past payload guards).
    validateSubtasks(subtasks, frontmatter.schema, frontmatter.git_baseline?.branch ?? null);

    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event },
    ];

    const noteHeading = `### subtask-update ${JSON.stringify(subtaskId)} @ ${nowIso}\n\n`;
    const noteSummary =
      `Fields updated: ${changedKeys.join(', ') || 'none'}` +
      (autoTerminalSetThisCall ? '. Auto-terminal: all subtasks terminal; terminal_marker + current_phase set.' : '.') +
      '\n\n';
    const correctionNote = corrections.length > 0
      ? `Correction (--correct): ${corrections
        .map((c) => `${c.key}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`)
        .join('; ')}.\n\n`
      : '';
    const waiverNote = waiveDispatch
      ? `Dispatch not compared (--waive-dispatch): the dispatch recorded by ${JSON.stringify(engineerWorkflowId)} ` +
        'could not be read, so this write was not checked against it.\n\n'
      : '';
    const reasonNote = reasonText.length > 0 ? `Reason: ${reasonText}\n\n` : '';
    const rebindNote = rebound ? `${reboundNote(rebound, engineerWorkflowId)}\n\n` : '';
    const retireNote = vouchNote ? `${vouchNote}\n\n` : '';
    const newBody = `${body}${noteHeading}${noteSummary}${correctionNote}${waiverNote}${rebindNote}${retireNote}${reasonNote}`;

    await atomicWrite(
      workflowPath,
      revisedText(frontmatter, newBody),
      { lockPath, token },
    );
    return {
      frontmatter,
      workflowPath,
      updatedSubtask: subtasks[targetIdx],
      autoTerminal: autoTerminalSetThisCall,
    };
  });
  // ADR-0031 amendment — fire the activation sidecar AFTER the file lock
  // released, but ONLY when this call's auto-terminal pass actually promoted the
  // macro to terminal (the happy-path /done landing the last subtask). The skip
  // paths above return autoTerminal=false, so a no-op / mid-flight update never
  // fires. NOT a blind engineer mirror: engineer fires on every set-terminal;
  // the orchestrator's updateSubtask fires only on the auto-terminal transition.
  if (emitHandoff && result.autoTerminal) {
    await fireMacroHandoffSidecar(workflowPath, host);
  }
  // Every path out of the lock, a skip included, passed the basis check.
  if (expected !== null) result.basisChecked = true;
  return result;
}

// -----------------------------------------------------------------------------
// ADR-0068 Decision 2, item 8 — retirement (implementation note I3)
//
// `/orchestrator:done` retires every record of the subtask it completes (the
// hold, a release, a kept park), so a completed lane never parks on a
// release; a macro that ended retires all of its records. A retirement waits
// while a persona operation is open in the lane or a process of a run lives
// there, and the hold applies until then; the next done, `holds-retire`,
// status, Stop or run retries it. It never fails the write that completed the
// subtask: what it did, or why it waits, goes to `write` (stderr).

/** The main checkout and the state roots a macro's holds are judged from, or null. */
function holdsContext(macroPath) {
  const stateRoot = workflowStateRoot(macroPath);
  if (stateRoot === null) return null;
  const mainRoot = mainWorktreeRoot(stateRoot);
  let roots = [mainRoot];
  try { roots = [...new Set([mainRoot, ...repositoryRoots(mainRoot)])]; } catch { /* the main checkout alone */ }
  return { mainRoot, macroId: basename(macroPath, '.md'), stateRoots: roots };
}

// The macro's plan as its file holds it now, or null when it cannot be read:
// a retirement judges the plan under the holds lock, never a copy read before
// it (a plan revised since may reuse the id, and a hold be set on it).
async function planNowOf(macroPath) {
  try {
    const { frontmatter } = await readWorkflow(macroPath);
    return Array.isArray(frontmatter.plan?.subtasks) ? frontmatter.plan.subtasks : [];
  } catch {
    return null;
  }
}

export async function retireCompletedHolds({ macroPath, subtaskId, branch = null, macroEnded = false, write = (s) => process.stderr.write(s) }) {
  const ctx = holdsContext(macroPath);
  if (ctx === null) return { subtask: null, macro: null };
  const exceptRun = process.env.AGENTIC_AUTOPILOT || null;
  const out = { subtask: null, macro: null };
  try {
    if (subtaskId !== null) {
      const stillCompleted = async () => {
        const s = (await planNowOf(macroPath))?.find((x) => x?.id === subtaskId);
        return s?.status === 'completed' && (branch === null || s.branch === branch);
      };
      out.subtask = await retireSubtaskHolds({ ...ctx, subtaskId, branch, exceptRun, stillCompleted });
      // ADR-0068 Decision 7, item 6 — done drops what no boundary applied.
      if (out.subtask.instructionsDropped?.length) {
        write(`dropped ${out.subtask.instructionsDropped.length} instruction(s) of subtask ${subtaskId} none applied (${out.subtask.instructionsDropped.join(', ')}): the subtask is completed\n`);
      }
      if (out.subtask.state === 'retired') {
        write(`retired the hold records of subtask ${subtaskId}${out.subtask.holdId ? ` (hold ${out.subtask.holdId})` : ''}` +
          `${out.subtask.left.length ? `; left what cannot be read: ${out.subtask.left.join(', ')}` : ''}\n`);
      } else if (out.subtask.state === 'waiting' || out.subtask.state === 'unreadable') {
        write(`⚠ the hold records of subtask ${subtaskId} are not retired yet: ${out.subtask.why}. The hold applies until they are; ` +
          `\`state.mjs holds-retire --workflow-path <macro> --subtask-id ${subtaskId}\`, a later done, status, the next Stop or the next run retires them (ADR-0068 Decision 2, item 8).\n`);
      }
    }
    if (macroEnded) {
      out.macro = await retireMacroHolds({ mainRoot: ctx.mainRoot, macroId: ctx.macroId, subtasks: (await planNowOf(macroPath)) ?? [], stateRoots: ctx.stateRoots, exceptRun });
      // ADR-0068 Decision 7, item 6 — the instructions the macro's end dropped.
      for (const d of out.macro.instructionsDropped ?? []) {
        write(`dropped instruction ${d.id ?? '(unreadable record)'}${d.revision ? ` r${d.revision}` : ''} of subtask ${d.subtask_id}, never applied: the macro ended\n`);
      }
      if (out.macro.state === 'retired') write(`retired the holds directory of ${ctx.macroId}: the macro ended\n`);
      else if (out.macro.state !== 'none') {
        write(`⚠ the holds directory of ${ctx.macroId} is not retired yet: ${out.macro.why}. ` +
          `\`state.mjs holds-retire --workflow-path <macro> --macro-end true\`, status, or the next Stop retires it (ADR-0068 Decision 2, item 8).\n`);
      }
    }
  } catch (err) {
    write(`⚠ the holds of ${ctx.macroId} could not be retired (${err.message}); a later done, holds-retire, status or Stop retries it\n`);
  }
  return out;
}

/**
 * The Stop sweep (I3): for each macro of the repository with a holds
 * directory, read where its file is. One archived (in an orchestrator archive
 * home of some root, in no workflow home) has its directory retired; one that
 * lives has its completed subtasks' records retired, a retirement that waited
 * at done included, and, ended (terminal), its directory. A home that cannot
 * be looked at may hold the macro: nothing is retired then.
 */
export async function retireEndedMacroHolds({ checkout, write = () => {} }) {
  const mainRoot = mainWorktreeRoot(checkout);
  // No macro has a holds directory: nothing is looked up.
  if (endedMacroHolds(mainRoot, () => true).length === 0) return [];
  let roots;
  try { roots = [...new Set([mainRoot, ...repositoryRoots(checkout)])]; } catch { return []; }
  // The file of macro `id` under `sub` in each root: 'yes', 'no', or 'unknown'
  // when a home cannot be looked at.
  const where = (id, sub) => {
    let found = null;
    let unknown = false;
    for (const r of roots) {
      const file = join(r, '.agentic-plugins/state/orchestrator', sub, `${id}.md`);
      try {
        if (statSync(file).isFile()) found ??= file;
      } catch (err) {
        if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') unknown = true;
      }
    }
    return found ? { state: 'yes', file: found } : { state: unknown ? 'unknown' : 'no' };
  };
  const done = [];
  for (const id of endedMacroHolds(mainRoot, () => true)) {
    try {
      const live = where(id, 'workflows');
      if (live.state === 'yes') {
        const plan = await planNowOf(live.file);
        if (plan === null) continue;
        for (const s of plan.filter((x) => x?.status === 'completed')) await retireCompletedHolds({ macroPath: live.file, subtaskId: s.id, branch: s.branch ?? null, write });
        if ((await readWorkflow(live.file)).frontmatter.terminal_marker === true) {
          const r = await retireCompletedHolds({ macroPath: live.file, subtaskId: null, macroEnded: true, write });
          if (r.macro?.state === 'retired') done.push(id);
        }
        continue;
      }
      if (live.state !== 'no') continue;
      const archived = where(id, 'archive');
      if (archived.state !== 'yes') continue;
      const r = await retireMacroHolds({ mainRoot, macroId: id, subtasks: (await planNowOf(archived.file)) ?? [], stateRoots: roots });
      if (r.state === 'retired') { done.push(id); write(`retired the holds directory of archived macro ${id}\n`); }
    } catch (err) {
      write(`⚠ the holds of macro ${id} could not be retired (${err.message})\n`);
    }
  }
  return done;
}

// -----------------------------------------------------------------------------
// Public API: recordEngineerTerminal (ADR-0062 §Decision 2)
//
// What an engineer workflow tells its macro when it reaches its terminal
// commit. It does not complete the subtask: that commit is on the subtask
// branch, and this repository squash- or rebase-merges, so what lands is a
// different commit that /orchestrator:done records after the merge.
//
// Under the macro's lock it:
//   - skips a subtask that is already completed / deferred / abandoned, or
//     blocked (nothing was dispatched for it), writing nothing;
//   - binds the engineer workflow as owner when none is recorded (the
//     recovery the old completion writeback gave when /next's post-create
//     update was missed) and refuses a different owner;
//   - moves a pending subtask to in_progress (same recovery);
//   - appends one note per engineer workflow and branch commit, and points
//     next_action at /orchestrator:done. A repeated call — Phase 7's P10 and
//     then the Stop hook — finds its note and writes nothing.
//
// `expectWorkflowId` (ADR-0067 Decision 3) is the macro id the engineer's
// writeback resolved this path for; the file read under the lock must carry
// it, or nothing is written. The engineer checks the same before calling, but
// with its own reader and before the lock: this read is the one the write
// is made from.
//
// `expectDispatch` (ADR-0067 Decision 4, item 5) is the dispatch the engineer
// workflow records (parseExpectDispatch): when the subtask, on that same
// locked read, no longer matches it, nothing is written. A child bound to a
// subtask a plan revision changed after its dispatch would otherwise be bound
// here, at its terminal commit, after /orchestrator:next refused it.
export async function recordEngineerTerminal({
  workflowPath,
  host,
  subtaskId,
  engineerWorkflowId,
  branchCommit,
  expectWorkflowId,
  expectDispatch: expectDispatchOption,
  event = 'updated',
  now = new Date(),
}) {
  validateHost(host);
  validateHookEvent(event);
  for (const [name, value] of [['subtaskId', subtaskId], ['engineerWorkflowId', engineerWorkflowId], ['branchCommit', branchCommit]]) {
    if (typeof value !== 'string' || value.length === 0) {
      throw new Error(`recordEngineerTerminal: ${name} must be a non-empty string`);
    }
  }
  if (expectWorkflowId !== undefined && (typeof expectWorkflowId !== 'string' || expectWorkflowId.length === 0)) {
    throw new Error('recordEngineerTerminal: expectWorkflowId must be a non-empty string when provided');
  }
  const expectDispatch = expectDispatchOption === undefined
    ? undefined
    : parseExpectDispatch(expectDispatchOption, 'recordEngineerTerminal');
  ensureNotArchived(workflowPath, 'recordEngineerTerminal');
  return withFileLock(workflowPath, async ({ lockPath, token }) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    if (expectWorkflowId !== undefined && frontmatter.workflow_id !== expectWorkflowId) {
      throw new Error(
        `recordEngineerTerminal: ${workflowPath} holds macro ${JSON.stringify(frontmatter.workflow_id)}, ` +
          `not ${JSON.stringify(expectWorkflowId)}; nothing was written (ADR-0067 Decision 3).`,
      );
    }
    ensureMutable(frontmatter);
    const subtasks = Array.isArray(frontmatter.plan?.subtasks) ? frontmatter.plan.subtasks : [];
    const idx = subtasks.findIndex((s) => s.id === subtaskId);
    if (idx === -1) {
      throw new Error(
        `recordEngineerTerminal: subtask id ${JSON.stringify(subtaskId)} not found in plan.subtasks[]`,
      );
    }
    const current = subtasks[idx];
    if (TERMINAL_SUBTASK_STATUSES.has(current.status) || current.status === 'blocked') {
      return {
        workflowPath,
        subtask: current,
        skipped: true,
        skipReason: `subtask ${JSON.stringify(subtaskId)} is ${current.status}; the engineer terminal note is not written.`,
      };
    }
    const rebound = expectDispatch === undefined
      ? null
      : compareDispatch('recordEngineerTerminal', { frontmatter, subtaskId, current, expectDispatch, child: engineerWorkflowId });
    const recordedOwner = current.engineer_workflow_id;
    if (typeof recordedOwner === 'string' && recordedOwner.length > 0 && recordedOwner !== engineerWorkflowId) {
      throw new Error(
        `recordEngineerTerminal: engineer_workflow_id mismatch on subtask ${JSON.stringify(subtaskId)}. ` +
          `Existing: ${JSON.stringify(recordedOwner)}, incoming: ${JSON.stringify(engineerWorkflowId)}.`,
      );
    }
    const boundOwner = recordedOwner !== engineerWorkflowId;
    const promotedToInProgress = current.status === 'pending';
    const heading = `### engineer terminal: ${JSON.stringify(subtaskId)} @ ${engineerWorkflowId} ${branchCommit}\n`;
    if (!boundOwner && !promotedToInProgress && body.includes(heading)) {
      return { workflowPath, subtask: current, noop: true };
    }
    // ADR-0068 Decision 8, item 4 — the terminal writeback binds the child
    // only while the macro's record can vouch for what it was told.
    const vouchNote = vouchChild('recordEngineerTerminal', { frontmatter, workflowPath, subtaskId, current, child: engineerWorkflowId });

    const updated = { ...current, engineer_workflow_id: engineerWorkflowId };
    if (promotedToInProgress) updated.status = 'in_progress';
    subtasks[idx] = updated;
    const doneCommand = `${host === 'codex' ? '$' : '/'}orchestrator:done ${subtaskId}`;
    const nowIso = isoUtc(now);
    frontmatter.next_action = `After ${subtaskId}'s pull request merges, run ${doneCommand}`;
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [...(frontmatter.host_history ?? []), { host, at: nowIso, event }];
    const note = body.includes(heading)
      ? ''
      : `${heading}\nEngineer workflow ${engineerWorkflowId} reached its terminal commit ${branchCommit} ` +
        `on ${current.branch}. The subtask stays in_progress until the work lands (ADR-0062): ` +
        `after the pull request merges, run ${doneCommand}.` +
        `${rebound ? ` ${reboundNote(rebound, engineerWorkflowId)}` : ''}\n\n`;
    const retireNote = vouchNote ? `${vouchNote}\n\n` : '';
    await atomicWrite(
      workflowPath,
      revisedText(frontmatter, `${body}${note}${retireNote}`),
      { lockPath, token },
    );
    return { workflowPath, subtask: updated, noted: note.length > 0, boundOwner, promotedToInProgress };
  });
}

// -----------------------------------------------------------------------------
// ADR-0019 PR-E §5 — macro lifecycle primitives, archive infrastructure,
// predicates, and macro-A4 scan helpers. Used by:
//   - plugins/orchestrator/commands/{finalize,abort}.md (slash-command
//     runbooks orchestrating the §5 3-step protocol)
//   - plugins/orchestrator/scripts/stop-archive.mjs (macro auto-archive
//     A1-A4 evaluation)
//   - plugins/orchestrator/adapters/{claude,codex}/hooks/stop.mjs (host
//     Stop event integration)
//
// Mirrors engineer's archive surface (engineer/scripts/state.mjs:1851-2100)
// — same lock-order, same collision-safe rename, same idempotency. The
// orchestrator-specific divergence is the macro terminal-phase whitelist
// (MACRO_TERMINAL_PHASES, NOT TERMINAL_PHASES) and the A4 gate semantics
// (cross-plugin engineer workflows directory scan, NOT engineer's own
// child_completions array check).

export function archiveDir(repoRoot, { home = 'canonical' } = {}) {
  return statePaths(repoRoot, home).archive;
}

/**
 * ADR-0019 §5 / engineer-archiveWorkflow mirror — move a macro workflow
 * file out of `workflows/` into `archive/`. Dir lock → file lock; durable
 * write to destination + unlink source.
 *
 * Collision policy: when `<archiveDir>/<basename>` already exists,
 * append a sub-second-precision suffix and probe again until a free
 * name is found: `<basename-without-ext>-<isoCompact>-<6-hex>.md`.
 *
 * Idempotency: if `workflowPath` is already absent at directory-lock
 * acquire (or vanishes before the inner file lock), the helper resolves
 * cleanly with `{archived: false, reason: 'source-missing'}`.
 *
 * @param {object}  args
 * @param {string}  args.workflowPath
 * @param {string}  args.host
 * @param {string}  [args.repoRoot] — required if `archiveDirectory` is omitted
 * @param {string}  [args.archiveDirectory]
 * @param {Date}    [args.now]
 * @returns {Promise<{archived: boolean, from?: string, to?: string, host?: string, reason?: string, workflowPath?: string}>}
 */
export async function archiveWorkflow({
  workflowPath,
  host,
  repoRoot,
  archiveDirectory,
  now = new Date(),
}) {
  validateHost(host);
  if (!repoRoot && !archiveDirectory) {
    throw new Error('archiveWorkflow: repoRoot or archiveDirectory is required');
  }
  // ADR-0067 Decision 4, item 2 — the record's own home wins over the
  // caller's checkout: a macro under the default state root, archived by a
  // Stop in a linked worktree, goes to its own home's archive. The home is
  // read from the resolved path: a relative path names a file under this
  // process's directory, whatever repoRoot names.
  const inferred = workflowStorage(workflowPath);
  const effectiveRepoRoot = inferred?.stateRoot ?? repoRoot;
  const sourceHome = inferred?.home ?? 'canonical';
  const targetDir = archiveDirectory ?? archiveDir(effectiveRepoRoot, { home: sourceHome });
  const baseName = basename(workflowPath);

  // Derive dir-lock root from canonical four-deep layout when only
  // `archiveDirectory` is supplied — mirrors engineer's M-1 fix.
  const dirLockRoot =
    effectiveRepoRoot ??
    dirname(dirname(dirname(dirname(workflowPath))));
  const sourceStorage = effectiveRepoRoot
    ? statePaths(dirLockRoot, sourceHome)
    : await resolveWorkflowStorage(dirLockRoot, { mode: 'write' });

  return withCreationLocks(sourceStorage, async () => {
    const sourceStat = await pathStat(workflowPath);
    if (!sourceStat) {
      return { archived: false, reason: 'source-missing', workflowPath };
    }
    if (!sourceStat.isFile()) {
      throw new Error(`archiveWorkflow: source is not a regular file: ${workflowPath}`);
    }
    await ensureDir(targetDir, 0o700);

    return withFileLock(workflowPath, async ({ lockPath, token }) => {
      const sourceStatLocked = await pathStat(workflowPath);
      if (!sourceStatLocked) {
        return { archived: false, reason: 'source-missing-after-lock', workflowPath };
      }
      const text = await readFile(workflowPath, 'utf8');
      const { frontmatter, body } = parseWorkflowFile(text);
      const nowIso = isoUtc(now);
      frontmatter.updated_at = nowIso;
      frontmatter.host_history = [
        ...(frontmatter.host_history ?? []),
        { host, at: nowIso, event: 'archived' },
      ];
      // ADR-0074 B2 — an archived macro takes no continued step, and no
      // release reaches it there: a claim still held ends abandoned in the
      // copy (an unreadable record is kept as it is).
      const heldClaim = claimState(frontmatter[CONTINUE_CLAIM_KEY]).claim;
      if (heldClaim) frontmatter[CONTINUE_CLAIM_KEY] = abandonClaim(frontmatter[CONTINUE_CLAIM_KEY], { claimId: heldClaim.id, now: new Date(nowIso) }).raw;
      const archivedBytes = revisedText(frontmatter, body);
      const destination = await archiveCandidateWithRaceRetry({
        targetDir,
        baseName,
        now,
        archivedBytes,
      });
      try {
        await unlink(workflowPath);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      void lockPath; void token;
      return {
        archived: true,
        from: workflowPath,
        to: destination,
        host,
      };
    });
  });
}

async function resolveArchiveDestination({ targetDir, baseName, now }) {
  const stem = baseName.endsWith('.md') ? baseName.slice(0, -3) : baseName;
  const canonical = join(targetDir, baseName);
  if (!(await pathStat(canonical))) return canonical;

  const isoCompact = isoUtc(now).replace(/[-:]/g, '').replace(/Z$/, 'Z');
  for (let attempt = 0; attempt < 8; attempt++) {
    const rand = randomBytes(3).toString('hex');
    const candidate = join(targetDir, `${stem}-${isoCompact}-${rand}.md`);
    if (!(await pathStat(candidate))) return candidate;
  }
  throw new Error(
    `archiveWorkflow: could not find a non-colliding destination under ${targetDir} (8 attempts)`,
  );
}

async function archiveCandidateWithRaceRetry({
  targetDir,
  baseName,
  now,
  archivedBytes,
}) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = await resolveArchiveDestination({ targetDir, baseName, now });
    let won = false;
    await withFileLock(candidate, async ({ lockPath, token }) => {
      const existing = await pathStat(candidate);
      if (existing) return; // Race lost — outer loop picks a fresh candidate.
      await atomicWrite(candidate, archivedBytes, { lockPath, token });
      won = true;
    });
    if (won) return candidate;
  }
  throw new Error(
    `archiveWorkflow: lost candidate race after 8 retries under ${targetDir}`,
  );
}

/**
 * ADR-0019 §5 step 1 — bulk subtask status transition under the parent's
 * per-file lock. Used by /orchestrator:finalize (toStatus=deferred) and
 * /orchestrator:abort (toStatus=abandoned) to atomically transition every
 * non-terminal subtask before step 2 (child-detach pass).
 *
 * Domain constraints (Codex CONCERN #1 in plan-verify):
 *   - fromStatuses elements MUST be subset of {pending, blocked, in_progress}
 *   - toStatus MUST be one of {deferred, abandoned}
 * These restrictions keep the primitive narrow: it can ONLY perform the
 * /finalize / /abort step-1 transition. Other state transitions go through
 * `updateSubtask` (single-row) or `setPlan` (full re-plan).
 *
 * @param {object}   args
 * @param {string}   args.workflowPath
 * @param {string}   args.host
 * @param {string[]} args.fromStatuses — subset of {pending, blocked, in_progress}
 * @param {string}   args.toStatus     — 'deferred' or 'abandoned'
 * @param {string}   [args.event='updated']
 * @param {Date}     [args.now]
 * @returns {Promise<{workflowPath: string, transitionedIds: string[]}>}
 */
export async function bulkSubtaskStatus({
  workflowPath,
  host,
  fromStatuses,
  toStatus,
  event = 'updated',
  now = new Date(),
}) {
  validateHost(host);
  validateHookEvent(event);
  const FROM_ALLOWED = new Set(['pending', 'blocked', 'in_progress']);
  const TO_ALLOWED = new Set(['deferred', 'abandoned']);
  if (!Array.isArray(fromStatuses) || fromStatuses.length === 0) {
    throw new Error('bulkSubtaskStatus: fromStatuses must be a non-empty array');
  }
  for (const s of fromStatuses) {
    if (!FROM_ALLOWED.has(s)) {
      throw new Error(
        `bulkSubtaskStatus: fromStatuses element ${JSON.stringify(s)} not in ` +
          `{pending, blocked, in_progress} — this primitive only handles the ` +
          `/finalize·/abort step-1 transition.`,
      );
    }
  }
  if (!TO_ALLOWED.has(toStatus)) {
    throw new Error(
      `bulkSubtaskStatus: toStatus ${JSON.stringify(toStatus)} not in ` +
        `{deferred, abandoned} — terminal-partial states are owned by ` +
        `/orchestrator:finalize (deferred) and /orchestrator:abort (abandoned).`,
    );
  }
  const fromSet = new Set(fromStatuses);
  return withFileLock(workflowPath, async ({ lockPath, token }) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    if (frontmatter?.schema === '1.0') {
      throw new Error(
        `bulkSubtaskStatus: schema 1.0 plan refused (archive legacy + re-plan ` +
          `under 1.1 first).`,
      );
    }
    const nowIso = isoUtc(now);
    const subtasks = Array.isArray(frontmatter?.plan?.subtasks)
      ? frontmatter.plan.subtasks
      : [];
    const transitionedIds = [];
    for (const s of subtasks) {
      if (!s || typeof s !== 'object') continue;
      if (fromSet.has(s.status)) {
        s.status = toStatus;
        s.closed_at = nowIso;
        transitionedIds.push(s.id);
      }
    }
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event },
    ];
    await atomicWrite(
      workflowPath,
      revisedText(frontmatter, body),
      { lockPath, token },
    );
    return { workflowPath, transitionedIds };
  });
}

/**
 * ADR-0019 §5 step 3 — atomic terminal-marker + current_phase write under
 * the parent's per-file lock. Used by /orchestrator:finalize
 * (terminalPhase='finalized') and /orchestrator:abort (terminalPhase='aborted').
 * Also callable for the explicit 'commit-complete' label, though the
 * §4 step-7 auto-terminal pass inside `updateSubtask` already covers that
 * happy-path case.
 *
 * Mirrors engineer's `setTerminal` shape (engineer/scripts/state.mjs:1806)
 * — same atomicity, same boolean-strict gate, same host_history append.
 * Diverges on `terminalPhase` whitelist (macro vs engineer phase set).
 */
export async function setMacroTerminal({
  workflowPath,
  host,
  terminalPhase,
  terminalMarker = true,
  nextAction,
  event = 'updated',
  now = new Date(),
  // ADR-0031 amendment — opt-in (production CLI set-terminal, the /finalize +
  // /abort surface, sets true). Fires the activation sidecar after the mutation
  // when the macro is marked terminal; default off for tests / internal callers.
  emitHandoff = false,
  // ADR-0074 Decision 5, item 2 (C1) — the basis the check read, compared
  // under the lock before anything changes.
  basis,
}) {
  validateHost(host);
  validateHookEvent(event);
  const expected = basisOf(basis);
  if (!MACRO_TERMINAL_PHASES.has(terminalPhase)) {
    const allowed = [...MACRO_TERMINAL_PHASES].join(', ');
    throw new Error(
      `setMacroTerminal: terminalPhase ${JSON.stringify(terminalPhase)} not in ` +
        `macro whitelist (${allowed})`,
    );
  }
  if (typeof terminalMarker !== 'boolean') {
    throw new Error(
      `setMacroTerminal: terminalMarker must be a boolean (got ${typeof terminalMarker} ${JSON.stringify(terminalMarker)})`,
    );
  }
  const result = await withFileLock(workflowPath, async ({ lockPath, token }) => {
    const text = await readFile(workflowPath, 'utf8');
    const { frontmatter, body } = parseWorkflowFile(text);
    if (frontmatter?.schema === '1.0') {
      throw new Error(
        `setMacroTerminal: schema 1.0 plan refused (archive legacy + re-plan ` +
          `under 1.1 first).`,
      );
    }
    assertFirstWriteBasis(frontmatter, body, expected, workflowPath);
    const nowIso = isoUtc(now);
    frontmatter.current_phase = terminalPhase;
    if (nextAction !== undefined) frontmatter.next_action = nextAction;
    frontmatter.terminal_marker = terminalMarker;
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [
      ...(frontmatter.host_history ?? []),
      { host, at: nowIso, event },
    ];
    await atomicWrite(
      workflowPath,
      revisedText(frontmatter, body),
      { lockPath, token },
    );
    return { workflowPath, frontmatter, basisChecked: expected !== null };
  });
  // ADR-0031 amendment — fire the activation sidecar AFTER the lock released,
  // but ONLY when the macro was actually marked terminal (the /finalize +
  // /abort surface). A `--terminal-marker false` un-mark never fires.
  if (emitHandoff && terminalMarker === true) {
    await fireMacroHandoffSidecar(workflowPath, host);
  }
  return result;
}

/**
 * ADR-0019 §5 A1 gate — `terminal_marker === true`. Strict identity check
 * (Codex M5 precedent: `Boolean("false")` silently flipped the engineer-side
 * gate). Mirror of engineer's `terminalMarkerCheck`.
 */
export function terminalMarkerCheck(frontmatter) {
  return frontmatter?.terminal_marker === true;
}

/**
 * ADR-0019 §5 A2 gate — macro terminal-phase whitelist. Set membership.
 */
export function macroTerminalPhaseCheck(currentPhase) {
  return MACRO_TERMINAL_PHASES.has(currentPhase);
}

/**
 * ADR-0019 §5 A3 gate — every entry in `plan.subtasks[]` must be in a
 * terminal-status set (completed | deferred | abandoned). Empty / absent
 * plan is vacuously true (a macro with zero subtasks is trivially "all
 * subtasks terminal").
 */
export function allSubtasksTerminalCheck(frontmatter) {
  const subtasks = frontmatter?.plan?.subtasks;
  if (!Array.isArray(subtasks) || subtasks.length === 0) return true;
  for (const s of subtasks) {
    if (!s || typeof s !== 'object') return false;
    if (!TERMINAL_SUBTASK_STATUSES.has(s.status)) return false;
  }
  return true;
}

/**
 * List all non-archived macro workflow files under the selected
 * canonical or legacy orchestrator workflow home. Returns absolute paths.
 * Used by branch-agnostic macro auto-archive iteration in PR-E's
 * `runMacroStopArchiveAll`.
 *
 * The macro workflow-id regex is `^macro-[a-z]+-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$`
 * (per ADR-0018 §sub-1 generateWorkflowId). The filter rejects non-
 * matching filenames (README.md, lock files, accidental edits) so the
 * iteration only touches genuine macro files.
 */
export async function listAllMacros(repoRoot) {
  // ADR-0067 Decision 1(a): both homes of every root of the read set, in
  // read-set order (stable, so iteration is deterministic), one entry per
  // physical file, spelled as the default state root has it.
  const MACRO_ID_RE = /^macro-[a-z]+-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}\.md$/;
  return workflowFilesIn(
    lookupRoots(repoRoot).flatMap((root) => Object.keys(STATE_HOMES).map((home) => workflowDir(root, { home }))),
    (name) => MACRO_ID_RE.test(name),
  );
}

// ADR-0067 Decision 4, item 2 — the explicit `--workflow=<id>` resolvers of
// the runbooks: the macro file `<id>.md` in the orchestrator workflows homes
// of the checkout's read set, under the name that is not a link. Null when
// none holds it; two distinct files are an error naming both, never a choice;
// a name that is no regular file (a FIFO) is refused, as runtime's readers
// refuse it (Decision 4, item 1).
export async function resolveMacroById(repoRoot, workflowId) {
  if (typeof workflowId !== 'string' || !/^macro-[a-z]+-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$/.test(workflowId)) {
    throw new Error(`not a macro workflow id: ${JSON.stringify(workflowId)}`);
  }
  const found = [];
  for (const root of lookupRoots(repoRoot)) {
    for (const home of Object.keys(STATE_HOMES)) {
      const candidate = join(workflowDir(root, { home }), `${workflowId}.md`);
      const problem = workflowEntryProblem(candidate);
      if (problem === 'gone') continue;
      if (problem !== null) {
        throw new Error(`orchestrator workflow storage: ${JSON.stringify(candidate)} is ${problem} (ADR-0067 Decision 4, item 1).`);
      }
      addPhysicalMatch(found, candidate);
    }
  }
  if (found.length > 1) {
    throw new Error(
      `Ambiguous orchestrator workflow storage: macro ${workflowId} is held by ${found.length} files: ` +
        `${found.map((f) => JSON.stringify(f)).join(', ')} (ADR-0067 Decision 4, item 2).`,
    );
  }
  return found[0] ?? null;
}

/**
 * ADR-0019 §5 A4 gate — scan the engineer workflows directory and count
 * non-archived engineer workflow files whose `parent_workflow` references
 * this orchestrator macro id.
 *
 * Single-level scan: engineer is L3 leaf (no further nesting in ADR-0019
 * scope), so a directory readdir + parent_workflow filter is sufficient.
 * The transitive walk used by engineer's own A4 (child_completions array
 * check) is orthogonal — that gate evaluates engineer-side parent linkage,
 * not the orchestrator-engineer cross-plugin linkage this scan covers.
 *
 * ENOENT on the engineer workflows directory returns 0 (no children).
 * Files whose name does not match the engineer workflow-id regex are
 * silently skipped (README.md, lock files, etc.). Files that fail to
 * parse as valid YAML frontmatter are skipped with a stderr warning —
 * a corrupt engineer workflow file should not block the orchestrator
 * macro auto-archive evaluation. The fail-open default mirrors the
 * "hook absence is non-fatal" contract per ADR-0011 §4.
 *
 * @param {string} repoRoot
 * @param {string} macroId — orchestrator workflow_id to match against
 *   engineer frontmatter `parent_workflow` field.
 * @returns {Promise<number>} count of engineer workflow files
 *   referencing this macroId.
 */
export async function noActiveEngineerChildrenScan(repoRoot, macroId) {
  if (!isAbsolute(repoRoot)) {
    throw new Error(`noActiveEngineerChildrenScan: repoRoot must be absolute: ${repoRoot}`);
  }
  // ADR-0067 Decision 1(b): the read set and the own homes of every other
  // worktree, so a child an older persona left in a checkout's own home still
  // blocks the archive. One file reached twice counts once.
  const dirs = repositoryRoots(repoRoot).flatMap((root) => [
    join(root, '.agentic-plugins/state/engineer/workflows'),
    join(root, '.claude/agentic-engineer/workflows'),
  ]);
  const counted = new Set();
  // Engineer workflow-id regex per engineer state.mjs generateWorkflowId.
  const ENG_ID_RE = /^[a-z]+-[0-9]{8}T[0-9]{6}Z-[0-9a-f]+\.md$/;
  let count = 0;
  for (const dir of dirs) {
    let entries;
    try {
      entries = await readdir(dir);
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    for (const name of entries) {
      if (!ENG_ID_RE.test(name)) continue;
      const path = join(dir, name);
      let identity = path;
      try {
        identity = realpathSync(path);
      } catch {
        /* unreadable below; its path stands in */
      }
      if (counted.has(identity)) continue;
      counted.add(identity);
      let text;
      try {
        text = await readFile(path, 'utf8');
      } catch (err) {
        if (err.code === 'ENOENT') continue;
        process.stderr.write(
          `noActiveEngineerChildrenScan: failed to read ${name}: ${err.message}\n`,
        );
        continue;
      }
      // Avoid invoking engineer's parseWorkflowFile (cross-plugin import
      // forbidden per ADR-0010 §5). Use a minimal frontmatter regex scan
      // instead — we only need the `parent_workflow` scalar value.
      //
      // CRLF tolerance: while engineer's state.mjs writes LF-only, a
      // workflow file manually edited on a Windows-style tool could carry
      // CRLF line endings. A CRLF-saved child would silently miscount as
      // "not a child," letting A4 pass while the child is actually live.
      // Defend against this with `\r?\n` in the frontmatter-delimiter
      // pattern; the per-line scalar regex already uses /m which is
      // CR-tolerant.
      const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (!fmMatch) continue;
      const fmText = fmMatch[1];
      const parentMatch = fmText.match(/^parent_workflow:\s*(?:"([^"]+)"|'([^']+)'|(\S+))\s*\r?$/m);
      if (!parentMatch) continue;
      const parentValue = parentMatch[1] ?? parentMatch[2] ?? parentMatch[3];
      if (parentValue === macroId) count++;
    }
  }
  return count;
}

// -----------------------------------------------------------------------------
// The engineer workflows that claim a subtask (ADR-0067 Decision 4, item 5)
//
// /orchestrator:done completes a subtask in its owner's name, and binds the
// owner it finds, so its write compares the dispatch that owner records. These
// read every engineer workflow file in the homes of every root of the
// repository and parse the frontmatter values they need, never matching
// serialized text: the engineer writes each scalar as a JSON string (a bare
// value is taken as written), so an id holding a quote, or a topic holding a
// line separator, is read as the engineer wrote it. No engineer code is
// imported (ADR-0010 §5).

const ENGINEER_HOMES = [['.agentic-plugins', 'state', 'engineer'], ['.claude', 'agentic-engineer']];
const CLAIM_KEYS = new Set([
  'workflow_id', 'parent_workflow', 'originating_subtask',
  'dispatched_branch', 'dispatched_verb', 'dispatched_profile', 'dispatched_topic',
  // ADR-0068 Decision 8, item 2 — the next step a child records, which an
  // approval that rebinds it shows.
  'current_phase', 'next_step_kind', 'next_step_verb', 'terminal_marker', 'awaiting_owner_gate',
]);

function claimScalar(raw, key, file) {
  if (!raw.startsWith('"')) return raw.trim();
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    value = undefined;
  }
  if (typeof value !== 'string') {
    throw new Error(`${file}: ${key} is not a readable value (${JSON.stringify(raw)})`);
  }
  return value;
}

// The CLAIM_KEYS values of an engineer frontmatter, and its git_baseline
// branch under `git_baseline.branch`; null when the text opens no frontmatter
// or never closes it (no engineer reader takes such a file as a workflow).
function claimValues(text, file, keys = CLAIM_KEYS) {
  const lines = text.split('\n').map((line) => line.replace(/\r$/, ''));
  if (lines[0] !== '---') return null;
  const values = {};
  let block = null;
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === '---') return values;
    if (line.startsWith(' ')) {
      const branch = block === 'git_baseline' ? line.match(/^ {2}branch:(?: (.*))?$/) : null;
      if (branch) values['git_baseline.branch'] = claimScalar(branch[1] ?? '', 'git_baseline.branch', file);
      continue;
    }
    const colon = line.indexOf(':');
    if (colon === -1) {
      block = null;
      continue;
    }
    const key = line.slice(0, colon);
    const rest = line.slice(colon + 1).replace(/^ /, '');
    block = rest === '' ? key : null;
    if (rest !== '' && keys.has(key)) values[key] = claimScalar(rest, key, file);
  }
  return null;
}

// The physical file `path` names, a link followed: its device and inode, so
// a hard link and a symbolic one are each the file they name. Throws as
// statSync, ENOENT for a link whose target is gone.
function fileIdentity(path) {
  const { dev, ino } = statSync(path);
  return `${dev}:${ino}`;
}

// Every engineer workflow file in the homes of every root of the repository
// (ADR-0067 Decision 1(b)), each physical file once (fileIdentity):
// [{ path, active, values }], active when any name of it (a link included) is
// in a workflow home. A link whose target is gone is no file.
// Only a missing home or file is "nothing there"; anything else that cannot
// be read throws, a non-regular entry included, since it could hide a claimant.
function engineerWorkflowFiles(repoRoot, { activeOnly = false } = {}) {
  const files = [];
  // Each physical file read, with the entry it gave (null for none).
  const seen = new Map();
  for (const root of repositoryRoots(repoRoot)) {
    for (const home of ENGINEER_HOMES) {
      for (const sub of activeOnly ? ['workflows'] : ['workflows', 'archive']) {
        const dir = join(root, ...home, sub);
        let names;
        try {
          names = readdirSync(dir);
        } catch (err) {
          if (err.code === 'ENOENT') continue;
          throw err;
        }
        for (const name of names.filter((n) => n.endsWith('.md'))) {
          const path = join(dir, name);
          let identity;
          let text;
          try {
            identity = fileIdentity(path);
            if (seen.has(identity)) {
              const known = seen.get(identity);
              if (known && sub === 'workflows') known.active = true;
              continue;
            }
            text = readFrontmatterText(path);
          } catch (err) {
            if (err.code === 'ENOENT') continue;
            throw err;
          }
          seen.set(identity, null);
          if (text === null) throw new Error(`${path} is not a regular file`);
          const values = claimValues(text, path);
          if (values) {
            const file = { path, active: sub === 'workflows', values };
            seen.set(identity, file);
            files.push(file);
          }
        }
      }
    }
  }
  return files;
}

// The dispatch a claimant records, in the form --expect-dispatch takes: the
// selection recorded at its creation, or, for a child created before that
// record, the branch it was created on.
function claimDispatch({ values, path }, macroId, subtaskId) {
  const dispatch = { macro: macroId, subtask: subtaskId };
  if ('dispatched_branch' in values) {
    for (const key of ['branch', 'verb', 'profile', 'topic']) {
      if (!(`dispatched_${key}` in values)) {
        throw new Error(`${path} records a partial dispatch (no dispatched_${key})`);
      }
      dispatch[key] = values[`dispatched_${key}`];
    }
    if (!dispatch.branch || !dispatch.verb) {
      throw new Error(`${path} records a dispatch with an empty branch or verb`);
    }
    return dispatch;
  }
  if (!values['git_baseline.branch']) {
    throw new Error(`${path} records neither a dispatch nor the branch it was created on (git_baseline)`);
  }
  dispatch.branch = values['git_baseline.branch'];
  return dispatch;
}

/**
 * The engineer workflows that claim `subtaskId` of `macroId` (both
 * `parent_workflow` and `originating_subtask` equal), by workflow id, with the
 * dispatch each records: Map id → { id, paths, active, dispatch, files }. Two files
 * of one id that record different dispatches throw; so does any entry that
 * cannot be read. `others` maps the ids of the files that claim something else.
 */
export function subtaskClaims({ repoRoot, macroId, subtaskId, activeOnly = false }) {
  const claims = new Map();
  const others = new Map();
  for (const file of engineerWorkflowFiles(repoRoot, { activeOnly })) {
    const { values, path } = file;
    const claimant = values.parent_workflow === macroId && values.originating_subtask === subtaskId;
    if (!claimant) {
      if (values.workflow_id) others.set(values.workflow_id, [...(others.get(values.workflow_id) ?? []), file]);
      continue;
    }
    if (!values.workflow_id) throw new Error(`${path} claims subtask ${JSON.stringify(subtaskId)} but records no workflow_id`);
    const dispatch = claimDispatch(file, macroId, subtaskId);
    const known = claims.get(values.workflow_id);
    if (known) {
      if (JSON.stringify(known.dispatch) !== JSON.stringify(dispatch)) {
        throw new Error(
          `two files of ${values.workflow_id} record different dispatches: ${known.paths[0]} and ${path}`,
        );
      }
      known.paths.push(path);
      known.files.push(file);
      known.active ||= file.active;
      continue;
    }
    claims.set(values.workflow_id, { id: values.workflow_id, paths: [path], active: file.active, dispatch, files: [file] });
  }
  return { claims, others };
}

/**
 * The owner /orchestrator:done completes `subtaskId` in the name of, and the
 * dispatch it records (ADR-0067 Decision 4, item 5). With `owner` (the
 * subtask's recorded engineer_workflow_id): { status: 'found', claim } when a
 * file of that workflow claims the subtask; 'elsewhere' when its files claim
 * something else; 'owner-missing' when no file of it is left anywhere in the
 * repository. Without: 'found' for the one claimant, 'none', or 'ambiguous'
 * with every claimant. Throws when an entry cannot be read.
 */
export function ownerDispatch({ repoRoot, macroId, subtaskId, owner = null }) {
  const { claims, others } = subtaskClaims({ repoRoot, macroId, subtaskId });
  if (owner !== null) {
    if (claims.has(owner)) return { status: 'found', claim: claims.get(owner) };
    if (others.has(owner)) return { status: 'elsewhere', files: others.get(owner) };
    return { status: 'owner-missing' };
  }
  if (claims.size === 0) return { status: 'none' };
  if (claims.size > 1) return { status: 'ambiguous', claims: [...claims.values()] };
  return { status: 'found', claim: [...claims.values()][0] };
}

// ADR-0074 Decision 5, item 3 (W2, owner decision O3 of 2026-12-11) — the
// keys of an archived child that say what its close carried: the next step
// and its detail, and whether the close finished.
const CLOSE_RESULT_KEYS = new Set([
  'workflow_id', 'parent_workflow', 'originating_subtask', 'terminal_marker', 'current_phase',
  'next_step_kind', 'next_step_verb', 'next_step_confidence', 'next_step_detail',
]);

export class CloseResultRefusal extends Error {
  constructor(message) {
    super(message);
    this.name = 'CloseResultRefusal';
  }
}

/**
 * The reason a persona's no-change close carries to `done <subtask>
 * --no-commit` (ADR-0074 Decision 5, item 3), from the close result it
 * printed (`resultFile`: JSON with `archived_to` and `close_reason`), read
 * only. Phase 7 checked the reason's freshness under the workflow's lock when
 * it printed it; this binds the result to the subtask: `archived_to` must be
 * an archived file of the subtask's owner (the recorded `owner`, else its sole
 * claimant) that claims exactly `macroId`/`subtaskId`, with no active copy,
 * its no-change close finished (terminal marker, `close-complete`), and
 * `close_reason` must be the
 * rationale of the done detail that file records. Returns `{ reason, child,
 * archivedTo }`; throws CloseResultRefusal naming why, or the scan's error
 * when an engineer home cannot be read.
 */
export function closeResultCheck({ repoRoot, macroId, subtaskId, owner = null, resultFile }) {
  const refuse = (why) => { throw new CloseResultRefusal(`the close result ${JSON.stringify(resultFile)} does not carry ${subtaskId}'s reason: ${why}`); };
  if (typeof resultFile !== 'string' || !isAbsolute(resultFile)) refuse('its path is not absolute');
  let st;
  try {
    st = lstatSync(resultFile);
  } catch (err) {
    refuse(`it cannot be read (${err.code ?? err.message})`);
  }
  if (!st.isFile()) refuse('it is not a regular file');
  let doc;
  try {
    doc = JSON.parse(readFileSync(resultFile, 'utf8'));
  } catch (err) {
    refuse(`it is not JSON (${err.code ?? err.message})`);
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) refuse('it is not a JSON object');
  if (typeof doc.archived_to !== 'string' || !isAbsolute(doc.archived_to)) refuse('it names no archived workflow (archived_to)');
  if (typeof doc.close_reason !== 'string' || doc.close_reason.trim() === '') {
    refuse('its close_reason is empty: the close found no fresh done detail, so the reason is the owner\'s to type');
  }
  const found = ownerDispatch({ repoRoot, macroId, subtaskId, owner });
  if (found.status === 'none') refuse(`no engineer workflow claims ${macroId}/${subtaskId}`);
  if (found.status === 'ambiguous') refuse(`more than one engineer workflow claims it (${found.claims.map((c) => c.id).join(', ')}) and none is recorded`);
  if (found.status === 'owner-missing') refuse(`the recorded owner ${owner} has no workflow file left`);
  if (found.status === 'elsewhere') refuse(`the recorded owner ${owner} claims another subtask`);
  const { claim } = found;
  if (claim.active) refuse(`${claim.id} is still active (${claim.paths.join(', ')}): its close did not finish`);
  let target;
  try {
    target = fileIdentity(doc.archived_to);
  } catch (err) {
    refuse(`its archived workflow ${doc.archived_to} cannot be read (${err.code ?? err.message})`);
  }
  const file = claim.files.find((f) => {
    try {
      return fileIdentity(f.path) === target;
    } catch {
      return false;
    }
  });
  if (!file) refuse(`${doc.archived_to} is not an archived file of ${claim.id}, the owner of ${subtaskId}`);
  // The archive Phase 7 wrote is a regular file: a link in an archive home
  // could stand for a file outside every home.
  let entry;
  try {
    entry = lstatSync(file.path);
  } catch (err) {
    refuse(`${file.path} cannot be read (${err.code ?? err.message})`);
  }
  if (!entry.isFile()) refuse(`${file.path} is not a regular file (a link or another kind of entry)`);
  const text = readFrontmatterText(file.path);
  if (text === null) refuse(`${file.path} is not a regular file`);
  const values = claimValues(text, file.path, CLOSE_RESULT_KEYS) ?? {};
  // The claim read again, from the bytes the checks below judge.
  if (values.workflow_id !== claim.id || values.parent_workflow !== macroId || values.originating_subtask !== subtaskId) {
    refuse(`${file.path} no longer claims ${macroId}/${subtaskId} as ${claim.id}`);
  }
  // One boolean marker, as Phase 7 writes it and the engineer's reader
  // requires: a quoted "true", a second marker line or trailing text after the
  // value is no finished close.
  const markerLines = text.split('\n').filter((l) => /^terminal_marker:/.test(l));
  if (values.terminal_marker !== 'true' || markerLines.length !== 1 || !/^terminal_marker:[ \t]*true\r?$/.test(markerLines[0])) {
    refuse(`${file.path} records no finished close (its terminal marker is not the boolean true)`);
  }
  // Phase 7's no-change close writes close-complete; a commit's archive (or
  // any other terminal phase) printed no close result.
  if (values.current_phase !== 'close-complete') refuse(`${file.path} was not closed without a commit (its phase is ${JSON.stringify(values.current_phase ?? null)}, not close-complete)`);
  const recorded = closeReason(values);
  if (recorded === null) refuse(`${file.path} records no done detail with a rationale for its next step`);
  if (recorded !== doc.close_reason) refuse(`its close_reason is not the rationale ${file.path} records`);
  return { reason: recorded, child: claim.id, archivedTo: file.path };
}

// -----------------------------------------------------------------------------
// ADR-0068 Decision 8 — rebinding a dispatched subtask after an owner-approved
// change of its instructions. The rules are lib/rebind.mjs's; what follows
// reads the children and the holds, writes the notes and acknowledges them.

// The next step a child's file records, as the approval shows it.
function childNextStep(values) {
  if (values.terminal_marker === 'true') return 'terminal (committed, archive pending)';
  if (values.awaiting_owner_gate) return `owner gate ${values.awaiting_owner_gate}`;
  if (values.next_step_kind) {
    return `${values.next_step_kind}${values.next_step_verb ? ` ${values.next_step_verb}` : ''}` +
      `${values.current_phase ? ` (phase ${values.current_phase})` : ''}`;
  }
  return values.current_phase ? `none recorded (phase ${values.current_phase})` : 'none recorded';
}

/**
 * The child an approval would rebind for an in-progress subtask (item 2): the
 * recorded owner, or the sole claimant when none is recorded; its one active
 * copy, or an archived one, with the next step it records. What cannot be
 * told is said, never guessed: several claimants and no owner, an owner whose
 * files claim something else or are gone, two active copies, an entry that
 * cannot be read.
 */
function rebindChildInfo({ repoRoot, macroId, subtask }) {
  const owner = typeof subtask.engineer_workflow_id === 'string' && subtask.engineer_workflow_id !== ''
    ? subtask.engineer_workflow_id
    : null;
  let found;
  try {
    found = ownerDispatch({ repoRoot, macroId, subtaskId: subtask.id, owner });
  } catch (err) {
    return { status: 'unreadable', child: owner, detail: `the engineer workflow homes cannot be read: ${err.message}` };
  }
  if (found.status === 'owner-missing') {
    return { status: 'owner-missing', child: owner, detail: 'no workflow file of the recorded owner is left in the repository' };
  }
  if (found.status === 'elsewhere') {
    return {
      status: 'elsewhere', child: owner,
      detail: `the recorded owner claims ${found.files.map((f) => `${f.values.parent_workflow ?? '<none>'}/${f.values.originating_subtask ?? '<none>'}`).join(', ')}`,
    };
  }
  if (found.status === 'none') return { status: 'none', detail: 'no engineer workflow claims this subtask' };
  if (found.status === 'ambiguous') {
    return {
      status: 'ambiguous',
      detail: `no owner is recorded and ${found.claims.map((c) => c.id).join(', ')} all claim it: revise the plan back, ` +
        'record the owner (subtask-update --expect-dispatch, which /orchestrator:done prints), then approve the revision',
    };
  }
  const { claim } = found;
  const active = claim.files.filter((f) => f.active);
  if (active.length > 1) {
    return { status: 'ambiguous', child: claim.id, detail: `two active copies: ${active.map((f) => f.path).join(', ')}` };
  }
  // An active copy the claim scan skips, beside an archived copy or a readable
  // active one: the child may still run from it, and what it holds is not
  // known, so the child is unreadable. The approval then keeps its pending
  // note and what it was told, never taking a readable copy as the child.
  if (childFileUnparsed(repoRoot, claim.id, { activeOnly: true })) {
    return { status: 'unreadable', child: claim.id, detail: `an active workflow file of ${claim.id} cannot be parsed` };
  }
  const file = active[0] ?? claim.files[0];
  return {
    status: 'found', child: claim.id, owner: owner ? 'recorded' : 'sole-claimant',
    child_state: active.length === 1 ? 'active' : 'archived', path: file.path,
    next_step: childNextStep(file.values), started_at: childStartedAt(file.path), dispatch: claim.dispatch,
  };
}

// When the engineer workflow file at `path` records it started (started_at),
// or null when that cannot be read: a child whose start is not known is never
// taken as started after anything (lib/rebind.mjs startedAfter). Read apart
// from the claim scan, so a value only this check needs fails no other reader.
function childStartedAt(path) {
  try {
    const text = readFrontmatterText(path);
    const m = text === null ? null : text.match(/^started_at: (.*?)\r?$/m);
    if (!m) return null;
    const raw = m[1].trim();
    const value = raw.startsWith('"') ? JSON.parse(raw) : raw;
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * ADR-0068 Decision 8, item 4 — a write that binds `child` to `subtaskId` (the
 * re-attach, the engineer's terminal writeback and done's completion write)
 * binds it only while the macro's record can vouch for what it was told
 * (lib/rebind.mjs vouchVerdict), whatever its dispatch comparison found.
 * Throws, so nothing is written, when it cannot. `waive` is done's waiver of
 * that refusal, with a reason: 'told' (--waive-told) for an archived child,
 * which no note reaches, and refused for any other or when nothing is refused;
 * 'dispatch' (--waive-dispatch) for an owner with no file left, which waives
 * whatever the record cannot vouch for, and refused while a file of it is
 * left. A child is taken as archived only when a file of it claims the
 * subtask and no file named for it is in any workflow home, whatever that file
 * holds or claims; and as gone only when no file named for it is in any home. When the child started after the
 * record was replaced, the subtask's `unknown` named the child before it, and
 * is retired in `frontmatter`. Returns the sentence the write records (a
 * waiver, a retirement), or '' when there is none.
 */
function vouchChild(caller, { frontmatter, workflowPath, subtaskId, current, child, waive = null }) {
  const { verdict, archived, claim: c, fileLeft } = readVouch({ frontmatter, workflowPath, subtaskId, current, child });
  if (!verdict.ok) {
    const gone = () => !fileLeft();
    const refused = `${child} is not bound to subtask ${JSON.stringify(subtaskId)}: ${verdict.why}.`;
    if ((waive === 'dispatch' && gone()) || (waive === 'told' && archived)) {
      return `Told check waived (--waive-dispatch): ${refused} The operator completed it anyway (ADR-0068 Decision 8, item 4).`;
    }
    if (waive === 'dispatch') {
      throw new Error(
        `${caller}: ${refused} --waive-dispatch waives this check, with the dispatch's comparison, only when no file of ${child} ` +
          'is left. Nothing was written (ADR-0068 Decision 8, item 4).',
      );
    }
    if (waive === 'told') {
      throw new Error(
        `${caller}: ${refused} --waive-dispatch waives this check only for an archived child, and ${c === null
          ? `no file of ${child} claiming the subtask was found` : `a file of ${child} is still in a workflow home (it is active, or may be)`}: ` +
          'deliver the note to it instead. Nothing was written (ADR-0068 Decision 8, item 4).',
      );
    }
    throw new Error(`${caller}: ${refused} Nothing was written (ADR-0068 Decision 8, item 4).`);
  }
  if (waive === 'told') {
    throw new Error(
      `${caller}: the waiver (--waive-told; done's --waive-dispatch) waives nothing: the macro's record vouches for what ` +
        `${child} was told, so the write binds it without one; rerun without it. Nothing was written (ADR-0068 Decision 8, item 4).`,
    );
  }
  if (!verdict.retire) return '';
  const { record } = parseRebindRecord(frontmatter[REBIND_KEY]);
  record.unknown = record.unknown.filter((id) => id !== subtaskId);
  if (record.unknown.length === 0) delete record.unknown;
  frontmatter[REBIND_KEY] = serializeRebindRecord(record);
  return `Subtask ${subtaskId} is no longer named unknown in the record of rebindings: ${child} started after the ` +
    `approval of ${record.replaced_at} replaced an unreadable record, so it lost nothing (ADR-0068 Decision 8, item 4).`;
}

/**
 * ADR-0068 Decision 8, item 4 — the told check for `child` and `subtaskId`
 * (lib/rebind.mjs vouchVerdict), read once for every place that asks it: the
 * binding writes (vouchChild) and a run's step boundary (childVouchVerdict).
 * The child's start is read from its claim of the subtask, `fresh` from the
 * macro's approval state, and a refusal is read again with `archived` (no
 * workflow file of the child left active), which names its way out; one of a
 * subtask no approval can tell the child of names the owner's record first
 * (unnamedExit). A verdict the record vouches for is refused too while a copy
 * of the child does not hold the note its `told` entry names, or cannot be
 * read (toldNoteHeld). While more than one file bears the child, every
 * verdict is refused before any of that (childCopies). Returns
 * { verdict, archived, claim, fileLeft }: the child's claim (read for a
 * refusal only; null when none was read) and whether a file named for it is
 * left, for the waivers.
 */
function readVouch({ frontmatter, workflowPath, subtaskId, current, child }) {
  // The child's claim of the subtask, read once and only when needed; null
  // when no file of it claims the subtask, or the scan cannot be read.
  let claim;
  const readClaim = () => {
    if (claim !== undefined) return claim;
    claim = null;
    const scanRoot = workflowStateRoot(workflowPath);
    if (scanRoot === null) return claim;
    try {
      claim = subtaskClaims({ repoRoot: scanRoot, macroId: frontmatter.workflow_id, subtaskId }).claims.get(child) ?? null;
    } catch {
      claim = null;
    }
    return claim;
  };
  const startedAt = () => {
    const c = readClaim();
    const file = c ? (c.files.find((f) => f.active) ?? c.files[0]) : null;
    return file ? childStartedAt(file.path) : null;
  };
  const approval = planApprovalState(frontmatter);
  const fresh = approval.status === 'approved' && approval.hash_ok === true;
  const scanRoot = workflowStateRoot(workflowPath);
  // Whether a file named for the child is left in a workflow home (or any
  // home), whatever it holds or claims, or no home can be checked: either
  // keeps the child from counting as archived, or as gone.
  const fileLeft = (opts) => {
    try {
      return scanRoot === null || childFileExists(scanRoot, child, opts);
    } catch {
      return true;
    }
  };
  const verdict = vouchVerdict({ fm: frontmatter, subtaskId, current, child, startedAt, fresh });
  // More than one file bears the child, or they cannot all be read: no copy
  // is judged, so every binding write refuses until the owner repairs or
  // removes the extra copies (childCopies). The child counts as archived, for
  // the told waiver, only when it claims the subtask and no file bearing it is
  // in a workflow home; with files of it left it is never gone.
  const copies = childCopies(scanRoot, child);
  if (copies !== null) {
    const c = readClaim();
    const archived = c !== null && c.active === false && !copies.active;
    return { verdict: { ok: false, why: copiesRefusal(child, { ...copies, archived }) }, archived, claim: c, fileLeft: () => true };
  }
  // The record names the child, not a copy: what its `told` entry says the
  // child was told vouches only while every copy the child may run from holds
  // that note (toldNoteHeld). A copy restored, or moved between homes, since
  // the delivery may answer to other words, so it is checked here, at every
  // write that binds, never only when the note was acknowledged.
  // The refusal when a copy does not hold it, named once `archived` is read.
  let notHeld = null;
  if (verdict.ok && scanRoot !== null) {
    const parsed = parseRebindRecord(frontmatter[REBIND_KEY]);
    const told = parsed.status === 'readable' ? parsed.record.told[child] : undefined;
    if (told && told.subtask === subtaskId) {
      const held = toldNoteHeld({ repoRoot: scanRoot, macroId: frontmatter.workflow_id, subtaskId, child, told });
      if (held === 'conflict') {
        notHeld = () => `a workflow file of ${child} claims another subtask or macro, so which words it answers to is not known; ` +
          'repair or remove that file';
      } else if (held === 'unreadable') {
        notHeld = () => `a workflow file of ${child} cannot be read, so whether it holds the note that told it the subtask's words ` +
          `(delivery ${told.delivery_id}) is not known; repair or remove that file`;
      } else if (held !== 'held') {
        notHeld = (archived) => `a copy of ${child} does not hold the note that told it the subtask's words (delivery ${told.delivery_id}), ` +
          `so it may answer to other words; ${archived ? archivedExit(child)
            : 'approve the plan as it stands (/orchestrator:approve), which restates the words to it in full, and the write binds it once that note is delivered'}`;
      }
    }
  }
  if (verdict.ok && notHeld === null) return { verdict, archived: false, claim: null, fileLeft };
  const c = readClaim();
  const archived = c !== null && c.active === false && !fileLeft({ activeOnly: true });
  if (notHeld !== null) return { verdict: { ok: false, why: notHeld(archived) }, archived, claim: c, fileLeft };
  const refused = vouchVerdict({ fm: frontmatter, subtaskId, current, child, startedAt, archived, fresh });
  return { verdict: archived ? refused : unnamedExit(refused, { frontmatter, scanRoot, subtaskId, current, child }), archived, claim: c, fileLeft };
}

// An approval tells only the child it would rebind (rebindChildInfo): the
// recorded owner, or the one claimant. A subtask that records no owner while
// several workflows claim it is told nothing, so a refusal of one of them
// names the owner's record first, the step its way out needs. That record
// compares the child's dispatch as updateSubtask does (compareDispatch): when
// it would be refused, the way out restores the dispatch's words around it.
// Any other refusal is returned as it is, as is one whose claims cannot be read.
function unnamedExit(verdict, { frontmatter, scanRoot, subtaskId, current, child }) {
  const owner = current?.engineer_workflow_id;
  if (verdict.ok || scanRoot === null || (typeof owner === 'string' && owner !== '')) return verdict;
  let found;
  try {
    found = ownerDispatch({ repoRoot: scanRoot, macroId: frontmatter.workflow_id, subtaskId, owner: null });
  } catch {
    return verdict;
  }
  if (found.status !== 'ambiguous') return verdict;
  const dispatch = found.claims.find((x) => x.id === child)?.dispatch;
  let changed = [];
  if (dispatch && typeof dispatch === 'object') {
    try {
      compareDispatch('unnamedExit', { frontmatter, subtaskId, current, expectDispatch: dispatch, child });
    } catch {
      changed = dispatchMismatches({ frontmatter, subtaskId, current, expectDispatch: dispatch }).map((m) => m.field);
    }
  }
  const record = '(subtask-update --expect-dispatch, which /orchestrator:done prints; it accepts no work)';
  // A changed branch or verb is rebound by no approval (REBINDABLE_FIELDS):
  // revising it again after the record would leave the child refused.
  const fixed = changed.filter((f) => !REBINDABLE_FIELDS.includes(f));
  const refusedWhile = `its record is refused while the subtask's ${changed.join(' and ')} ` +
    `${changed.length > 1 ? 'differ' : 'differs'} from ${child}'s dispatch`;
  return {
    ...verdict,
    why: `${verdict.why}; subtask ${subtaskId} records no owner and ${found.claims.map((x) => x.id).join(', ')} all claim it, ` +
      `so an approval tells ${child} nothing until it is recorded the owner: ` + (changed.length === 0
      ? `record it first ${record}, then approve`
      : fixed.length === 0
        ? `${refusedWhile}, so revise the plan back to what ${child} was dispatched for, record it the owner ${record}, ` +
          'revise the plan again, then approve'
        : `${refusedWhile}, and no approval rebinds a changed ${fixed.join(' or ')}: revise the plan back to what ${child} ` +
          `was dispatched for, record it the owner ${record}, then approve with its ${fixed.join(' and ')} as dispatched; ` +
          `or archive ${child} and dispatch the subtask again`),
  };
}

/**
 * ADR-0068 Decision 8, item 4 — whether a run may step `child`, the child of
 * `subtaskId` its step runs (the recorded owner, or with none the one the run
 * selected), from macro `workflowPath` as `frontmatter` holds it: the
 * binding writes' told check (readVouch), one predicate for both; `current`
 * is the subtask's plan entry. Read only:
 * a retirement it would allow is left to the binding write. { ok, retire } or
 * { ok: false, why }, the why naming the way out the binding writes name.
 */
export function childVouchVerdict({ frontmatter, workflowPath, subtaskId, current, child }) {
  return readVouch({ frontmatter, workflowPath, subtaskId, current, child }).verdict;
}

// Whether the child of pending delivery `p`, claiming its subtask, holds that
// delivery's note (lib/rebind.mjs holdsDeliveryNote: its heading and the words
// it tells): a note written, by this or a killed run, but not acknowledged. A
// heading alone, or one over other words, is not the note. A child with an
// active copy holds it only when every active copy does and none is one the
// claim scan skips (an unparsed copy may be repaired and run, and holds
// nothing the scan can see): an archived copy never holds it for an active
// one. A child archived everywhere holds it when every copy does and no
// archived copy is one the scan skips ('all'), and when only some readable
// copies do, or one it skips may hold other words, its copies disagree
// ('contested'): the note counts as
// told, since that copy may be the one its work answers to, but no words bind
// it, so every binding write refuses (fail closed; the told waiver is the way
// out, and a child found active again is restated the words in full). False
// when no copy holds it. Partial evidence across copies is never read as
// "never told", nor as told the words of either copy. A file of the child's
// id that claims another subtask or macro is a copy too, whatever it claims:
// it may be the one that runs, so the note is never acknowledged while it is
// left.
function deliveryWritten({ repoRoot, macroId, p }) {
  const { claims, others } = subtaskClaims({ repoRoot, macroId, subtaskId: p.subtask });
  const claim = claims.get(p.child);
  if (!claim) return false;
  if (others.has(p.child)) return false;
  const holds = (f) => {
    try {
      return holdsDeliveryNote(readFileSync(f.path, 'utf8').replace(/\r\n/g, '\n'), p);
    } catch {
      return false;
    }
  };
  const active = claim.files.filter((f) => f.active);
  const unparsedActive = childFileUnparsed(repoRoot, p.child, { activeOnly: true });
  if (active.length > 0 || unparsedActive) return !unparsedActive && active.length > 0 && active.every(holds) ? 'all' : false;
  const held = claim.files.filter(holds).length;
  return held === 0 ? false : held === claim.files.length && !childFileUnparsed(repoRoot, p.child) ? 'all' : 'contested';
}

// Whether any readable copy of the child of pending delivery `p` holds its
// note, though deliveryWritten does not acknowledge it (an active copy
// without it, or one the scan skips): partial evidence, which an approval
// that drops the note records as told, contested (lib/rebind.mjs
// deriveRebindView), never as "never told".
function deliveryHeldSomewhere({ repoRoot, macroId, p }) {
  const claim = subtaskClaims({ repoRoot, macroId, subtaskId: p.subtask }).claims.get(p.child);
  if (!claim) return false;
  return claim.files.some((f) => {
    try {
      return holdsDeliveryNote(readFileSync(f.path, 'utf8').replace(/\r\n/g, '\n'), p);
    } catch {
      return false;
    }
  });
}

// Whether every copy `child` may run from holds the note that told it
// (`told.delivery_id`): every active copy, none unparsed, or, archived
// everywhere, every copy, none unparsed. The record names the child, not a
// copy, so a copy swapped in since (restored, or moved between homes) is
// checked here at every write that binds it (readVouch). The note is found by
// its delivery heading, not by its body: the `told` entry keeps the words it
// told, not the words it quoted before them. 'held', 'missing',
// 'unreadable', or 'conflict' when a file of the child's id claims another
// subtask or macro: which words that copy answers to is not known.
function toldNoteHeld({ repoRoot, macroId, subtaskId, child, told }) {
  let claim;
  let others;
  try {
    const scan = subtaskClaims({ repoRoot, macroId, subtaskId });
    others = scan.others;
    claim = scan.claims.get(child) ?? null;
  } catch {
    return 'unreadable';
  }
  if (others.has(child)) return 'conflict';
  if (claim === null) return 'missing';
  const heading = `\n### ${deliveryHeading(told.delivery_id)}\n\n`;
  const holds = (f) => {
    try {
      return readFileSync(f.path, 'utf8').replace(/\r\n/g, '\n').includes(heading);
    } catch {
      return false;
    }
  };
  const active = claim.files.filter((f) => f.active);
  if (childFileUnparsed(repoRoot, child, { activeOnly: true })) return 'unreadable';
  if (active.length > 0) return active.every(holds) ? 'held' : 'missing';
  if (childFileUnparsed(repoRoot, child)) return 'unreadable';
  return claim.files.every(holds) ? 'held' : 'missing';
}

// The names of the files of child `childId` in `dir`: `<id>.md`, and the
// archiver's collision-suffixed `<id>-<YYYYMMDDTHHMMSSZ>-<6 hex>.md` (engineer
// archiveWorkflow), suffixed any number of times, since the archiver suffixes
// the name it is given. Every file of the child's name is a copy of it,
// whatever it holds or claims (ADR-0068 Decision 8, item 4). Throws as
// readdirSync.
function childCopyNames(dir, childId) {
  const stem = childId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const copyName = new RegExp(`^${stem}(-\\d{8}T\\d{6}Z-[0-9a-f]{6})*\\.md$`);
  return readdirSync(dir).filter((n) => copyName.test(n));
}

// The files that bear child `childId` in the engineer homes of every root of
// the repository: every file of its name (childCopyNames), and every file
// whose frontmatter records its workflow id, whatever either holds or claims.
// [{ path, active, identity }], each physical file once (fileIdentity: a hard
// link or a symbolic one is the file it names), active when any name of it (a
// link included) is in a workflow home. A name gone by the time it is looked
// at (moved, or a link whose target is gone) bears nothing. Only `.md` files
// count: the engineer reads no other as a workflow. Throws when a home or an
// entry cannot be read, as engineerWorkflowFiles does.
function childBearers(repoRoot, childId) {
  const bearers = new Map();
  const add = (path, active) => {
    let identity;
    try {
      identity = fileIdentity(path);
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    const known = bearers.get(identity);
    if (known) known.active ||= active;
    else bearers.set(identity, { path, active, identity });
  };
  for (const root of repositoryRoots(repoRoot)) {
    for (const home of ENGINEER_HOMES) {
      for (const sub of ['workflows', 'archive']) {
        const dir = join(root, ...home, sub);
        let names;
        try {
          names = childCopyNames(dir, childId);
        } catch (err) {
          if (err.code === 'ENOENT') continue;
          throw err;
        }
        for (const name of names) add(join(dir, name), sub === 'workflows');
      }
    }
  }
  for (const f of engineerWorkflowFiles(repoRoot)) if (f.values.workflow_id === childId) add(f.path, f.active);
  return [...bearers.values()];
}

/**
 * ADR-0068 Decision 8, item 4 — whether more than one file bears `child`
 * (childBearers), or the files that may bear it cannot all be read: then
 * which words its work answers to is not known, so no copy of it is judged.
 * Every binding write and a run's boundary refuse it (readVouch), and no note
 * to it is acknowledged (rebindView, deliverPendingRebindings), until the
 * owner repairs or removes the extra copies, or, for an archived child,
 * waives. null for a child one file bears, or none (the rules for one copy
 * judge it), or with no state root to scan; otherwise { count, active,
 * paths, sameNotes, error }: the number of files (Infinity when they cannot
 * all be read, `error` saying why), whether one of them is in a workflow
 * home, or may be, their paths, sorted, and whether they all hold the same
 * notes (sameNotes), as the engineer's archiver leaves them when it is
 * killed between writing the archive and removing the workflow file, or
 * retried after that.
 *
 * The count is the scan's only when it holds: a file moved while the scan
 * runs (the archiver's write, then its removal of the source, or a move
 * between the scan's two passes, by name and by workflow id) can be met
 * under both names. More than one file found, the scan waits a moment and
 * runs again, up to COPY_SCAN_ATTEMPTS times; the child is refused only when
 * two scans in a row find the same files, or the scans never settle (fail
 * closed). `scan` and `settle` are seams for a test; each defaults to the
 * real one.
 *
 * Limits (ADR-0068 Decision 8, item 4; uncommon cases under the owner's rule
 * of 2026-10-25): a file renamed by hand to another name under another id is
 * not seen; with no record of rebindings, a scan error anywhere in the homes
 * (a hand-made or broken entry) refuses every child of every macro until it
 * is repaired; two archives of the child whose dispatches disagree make the
 * claim scan throw, so the told waiver finds no claimant (fail closed); and a
 * file appearing between a delivery's last check and its acknowledgement is
 * not seen, the check-to-commit window every write has.
 */
const COPY_SCAN_ATTEMPTS = 3;
const COPY_SCAN_SETTLE_MS = 100;
function settleSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
export function childCopies(scanRoot, child, { scan = childBearers, settle = settleSync } = {}) {
  if (scanRoot === null) return null;
  let previous = null;
  for (let attempt = 1; ; attempt += 1) {
    let bearers;
    try {
      bearers = scan(scanRoot, child);
    } catch (err) {
      return { count: Infinity, active: true, paths: [], sameNotes: false, error: err?.message ?? String(err) };
    }
    if (bearers.length <= 1) return null;
    const found = bearers.map((b) => b.identity).sort().join('\n');
    if (found === previous || attempt >= COPY_SCAN_ATTEMPTS) {
      return {
        count: bearers.length, active: bearers.some((b) => b.active),
        paths: bearers.map((b) => b.path).sort(), sameNotes: sameNotes(bearers), error: null,
      };
    }
    previous = found;
    settle(COPY_SCAN_SETTLE_MS);
  }
}

// Whether every file in `bearers` holds the same notes: the text after its
// frontmatter is the same, blank lines around it aside, as in the archive the
// engineer's archiver writes and the workflow file it moves (the archive's
// frontmatter only adds the move, and its serializer opens the body with one
// more blank line). False when one cannot be read.
function sameNotes(bearers) {
  const bodies = new Set();
  for (const b of bearers) {
    let text;
    try {
      text = readFileSync(b.path, 'utf8').replace(/\r\n/g, '\n');
    } catch {
      return false;
    }
    const close = text.startsWith('---\n') ? text.indexOf('\n---\n', 3) : -1;
    if (close === -1) return false;
    bodies.add(text.slice(close + 5).replace(/^\n+/, '').replace(/\s+$/, ''));
  }
  return bodies.size === 1;
}

// Whether a file named for child `childId` (childCopyNames) is in a workflow
// home (or, without `activeOnly`, an archive home) of any root of the
// repository, whatever it holds or claims: a waiver of the told check takes a
// child as archived, or gone, only when none is (vouchChild). A path that
// cannot be checked counts as one.
function childFileExists(repoRoot, childId, { activeOnly = false } = {}) {
  const subs = activeOnly ? ['workflows'] : ['workflows', 'archive'];
  for (const root of repositoryRoots(repoRoot)) {
    for (const home of ENGINEER_HOMES) {
      for (const sub of subs) {
        try {
          if (childCopyNames(join(root, ...home, sub), childId).length > 0) return true;
        } catch (err) {
          if (err.code !== 'ENOENT') return true;
        }
      }
    }
  }
  return false;
}

// Whether a workflow file named for `childId` (childCopyNames) is in an
// engineer home of the repository but is no claim the scan can read (its
// frontmatter never opens or closes, or it cannot be read): the claim scan
// skips such a file, so the child looks gone, though it may be repaired and
// told yet. With `activeOnly`, only an active copy counts: an archived one has
// nothing left to run.
function childFileUnparsed(repoRoot, childId, { activeOnly = false } = {}) {
  const subs = activeOnly ? ['workflows'] : ['workflows', 'archive'];
  for (const root of repositoryRoots(repoRoot)) {
    for (const home of ENGINEER_HOMES) {
      for (const sub of subs) {
        let names;
        try {
          names = childCopyNames(join(root, ...home, sub), childId);
        } catch (err) {
          if (err.code === 'ENOENT') continue;
          return true;
        }
        for (const name of names) {
          const path = join(root, ...home, sub, name);
          let text;
          try {
            text = readFrontmatterText(path);
          } catch (err) {
            if (err.code === 'ENOENT') continue;
            return true;
          }
          try {
            if (text === null || claimValues(text, path) === null) return true;
          } catch {
            return true;
          }
        }
      }
    }
  }
  return false;
}

/**
 * The view an approval of the macro as it stands would record (lib/rebind.mjs
 * deriveRebindView), read-only. Pending deliveries whose note the child
 * already holds count as told first (reconciliation), so a crash between a
 * child's note and its acknowledgement never tells it twice.
 */
function rebindView({ frontmatter, scanRoot, nowIso = isoUtc() }) {
  const macroId = frontmatter.workflow_id;
  const subtasks = Array.isArray(frontmatter.plan?.subtasks) ? frontmatter.plan.subtasks : [];
  const previous = parseRebindRecord(frontmatter[REBIND_KEY]);
  let reconciled = previous;
  const acknowledged = [];
  // The pending deliveries some readable copy of their child holds, though
  // not acknowledged: partial evidence an approval that drops them keeps.
  const partial = new Set();
  if (previous.status === 'readable') {
    const record = structuredClone(previous.record);
    record.pending = record.pending.filter((p) => {
      // A child more than one file bears is never acknowledged, whichever
      // copy holds the note (childCopies): the note is partial evidence.
      if (childCopies(scanRoot, p.child) !== null) {
        partial.add(p.delivery_id);
        return true;
      }
      let written = false;
      try {
        written = scanRoot !== null && deliveryWritten({ repoRoot: scanRoot, macroId, p });
      } catch {
        written = false;
      }
      if (!written) {
        try {
          if (scanRoot !== null && deliveryHeldSomewhere({ repoRoot: scanRoot, macroId, p })) partial.add(p.delivery_id);
        } catch {
          // A scan that cannot be read may hide a copy that holds the note:
          // partial evidence, never "never told" (fail closed).
          if (scanRoot !== null) partial.add(p.delivery_id);
        }
        return true;
      }
      acknowledgeInRecord(record, p, nowIso, { contested: written === 'contested' });
      acknowledged.push(p);
      return false;
    });
    reconciled = { status: 'readable', record };
  }
  // The children read: each in-progress subtask's, and, for a subtask not in
  // progress nor completed, its child's when that child may be owed a note:
  // the record names it told or unknown, or was replaced (a child there by
  // then is restated), or cannot be read at all.
  const owed = new Set();
  if (reconciled.status === 'readable') {
    for (const t of Object.values(reconciled.record.told)) owed.add(t.subtask);
    for (const id of reconciled.record.unknown ?? []) owed.add(id);
    for (const p of reconciled.record.pending) if (p.restate === true) owed.add(p.subtask);
    if (reconciled.record.replaced_at !== undefined) for (const s of subtasks) if (s) owed.add(s.id);
  }
  const children = new Map();
  for (const s of subtasks) {
    if (!s || s.status === 'completed') continue;
    if (s.status !== 'in_progress' && reconciled.status !== 'unreadable' && !owed.has(s.id)) continue;
    const info = scanRoot === null
      ? { status: 'unreadable', detail: 'the macro is under no state home, so its children cannot be found' }
      : rebindChildInfo({ repoRoot: scanRoot, macroId, subtask: s });
    // An active child, an active copy of which does not hold the note its
    // `told` entry names, is restated in full (`told_missing`): every binding
    // write refuses it until a note every copy holds is delivered (readVouch).
    // An archived child whose copies do not hold it, or cannot show it, is
    // marked too: the approval shows its row refused, as its writes are.
    const t = reconciled.status === 'readable' && info.status === 'found'
      ? reconciled.record.told[info.child] : undefined;
    const heldNow = t && t.subtask === s.id ? toldNoteHeld({ repoRoot: scanRoot, macroId, subtaskId: s.id, child: info.child, told: t }) : 'held';
    if (info.child_state === 'active' ? heldNow === 'missing' : heldNow !== 'held') info.told_missing = true;
    // A child more than one file bears is refused at every binding write
    // (readVouch): the approval shows an archived one's row refused with the
    // same words, offering the told waiver only when no file of it is active.
    const copies = info.status === 'found' ? childCopies(scanRoot, info.child) : null;
    if (copies !== null) info.copies = copies;
    children.set(s.id, info);
  }
  // The children owed a note whose own file the claim scan skips: their note
  // is kept, not dropped as if the child were gone.
  const unparsed = new Set();
  if (reconciled.status === 'readable' && scanRoot !== null) {
    for (const p of reconciled.record.pending) {
      if (childFileUnparsed(scanRoot, p.child)) unparsed.add(p.child);
    }
  }
  return { previous, reconciled, acknowledged, view: deriveRebindView({ subtasks, children, previous: reconciled, unparsed, partial, nowIso }) };
}

/**
 * What /orchestrator:approve shows beside the plan (plan-hash rebind_view):
 * { rows, carried, digest }, read from the macro file and the children as
 * they are now. plan-approve's expectRebind is this digest.
 */
export function planRebindView({ workflowPath, repoRoot }) {
  const { frontmatter } = parseWorkflowFile(readFileSync(workflowPath, 'utf8'));
  const { view } = rebindView({ frontmatter, scanRoot: repoRoot ?? workflowStateRoot(workflowPath) });
  return { rows: view.rows, carried: view.carried, untouched: view.untouched, unknown: view.unknown, digest: view.digest };
}

// The refusal a write would meet for a row the approval shows but does not
// rebind, with the exits that refusal names.
const ROW_TEXT = {
  told: (r) => `not in progress (${r.status ?? 'no status'}), and rebound by nothing; its child, still active, may be re-attached`,
  'not-rebindable': (r) => `not rebindable (${r.not_rebindable.join(', ')} changed): its writes stay refused dispatch-changed; ` +
    'archive the child and dispatch the subtask again, or revise the plan back',
  none: () => 'no child claims it; nothing is rebound',
  ambiguous: (r) => `not rebound: ${r.detail}`,
  'owner-missing': (r) => `not rebound: ${r.detail}; /orchestrator:done may waive the comparison with a reason`,
  elsewhere: (r) => `not rebound: ${r.detail}`,
  unreadable: (r) => `not rebound: ${r.detail}`,
};

// Words as the audit quotes them: one line, at most 200 characters.
const auditWords = (text) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
};

// The approval's audit in the macro body (item 2): every rebinding, carried
// entry, row it shows, note due, and note found already written.
function rebindAudit({ view, record, previous, acknowledged }) {
  const lines = [];
  if (previous.status === 'unreadable') {
    lines.push(`- the previous record of rebindings was unreadable (${previous.error}) and is replaced; what each active child was last told is not known, so each is told the words it answers to now, in full`);
  }
  for (const p of acknowledged) lines.push(`- delivery ${p.delivery_id} to ${p.child} (${p.subtask}) found in its notes: acknowledged`);
  for (const row of view.rows) {
    const who = row.child ? `${row.child}${row.owner === 'sole-claimant' ? ' (sole claimant, no owner recorded)' : ''}` : 'no child';
    const state = row.child_state === 'active' ? `active, next step ${row.next_step}`
      : row.child_state === 'archived' ? 'archived (committed, waiting to land)' : null;
    let text;
    if (row.refused !== undefined) {
      // An archived child its binding writes refuse is never audited bound;
      // the words approved are still recorded, for done's waiver.
      const entry = record.rebindings.find((e) => e.subtask === row.subtask && e.child === row.child);
      text = `refused at every write that binds it: ${row.refused}` +
        `${entry ? ` (the words approved are recorded, words ${entry.to_digest.slice(0, 12)}, for the waiver)` : ''}`;
    } else if (row.kind === 'rebind') {
      // The words approved, so each rebinding stays in the body as history
      // after a later approval replaces the record (item 2).
      const entry = record.rebindings.find((e) => e.subtask === row.subtask && e.child === row.child);
      text = `rebound from its dispatch on ${row.changed.join(' and ')} to ` +
        `${row.changed.map((f) => `${f} ${JSON.stringify(auditWords(row.now[f]))}`).join(', ')}` +
        `${entry ? ` (words ${entry.to_digest.slice(0, 12)})` : ''}`;
    }
    else if (row.kind === 'matches') text = 'matches its dispatch';
    else text = ROW_TEXT[row.kind](row);
    if (row.not_compared.length > 0) text += `; not compared on ${row.not_compared.join(', ')} (its dispatch recorded none)`;
    const pending = row.delivery ? record.pending.find((p) => p.child === row.child) : null;
    if (pending?.restate) text += `; told the words it answers to now, in full, by delivery ${pending.delivery_id}`;
    else if (pending) text += `; told the change of ${row.delivery.fields.join(' and ')} by delivery ${pending.delivery_id}`;
    lines.push(`- ${row.subtask}: ${who}${state ? ` (${state})` : ''}: ${text}`);
  }
  for (const e of record.carried) lines.push(`- ${e.subtask} (completed): the rebinding of ${e.child} is kept as recorded`);
  for (const id of view.unknown) {
    if (!record.pending.some((p) => p.subtask === id && p.restate)) {
      lines.push(`- ${id}: what its child was last told is not known; its child is told its words in full once an approval finds it active and rebindable`);
    }
  }
  for (const id of view.untouched.pending) {
    const p = record.pending.find((x) => x.delivery_id === id);
    if (p) lines.push(`- ${p.subtask}: delivery ${id} to ${p.child} stays pending as it was (no row above decides its child)`);
  }
  for (const id of view.untouched.contested ?? []) {
    const t = Object.entries(record.told).find(([, e]) => e.delivery_id === id);
    if (t) lines.push(`- ${t[1].subtask}: delivery ${id} to ${t[0]} is dropped, but a copy of ${t[0]} holds it, so it is recorded told, contested: no words bind it until a note restated to it is delivered`);
  }
  if (lines.length === 0) return '';
  return `Rebindings (ADR-0068 Decision 8), approval ${record.approval.id}:\n${lines.join('\n')}\n\n`;
}

/**
 * ADR-0068 Decision 8, item 3 — what keeps an approval from rebinding or
 * telling `subtaskId`, and a delivery from completing: a hold of that subtask
 * (pending, held, or records that cannot be read), a release of it awaiting
 * its comparison (Decision 2, item 7), or a persona operation open in its lane
 * on `branch` or in its child files `childPaths` (hold-ops.mjs
 * rebindRefusals). Another subtask's records, a retired, consumed, rejected,
 * withdrawn or orphaned hold, and a kept park permit. Read-only, as the
 * approval calls it holding the macro's file lock.
 */
export function rebindBlockers({ workflowPath, subtaskId, branch = null, childPaths = [] }) {
  const ctx = holdsContext(workflowPath);
  if (ctx === null) return [`${workflowPath} is under no state home, so its holds cannot be read`];
  return rebindRefusals({ ...ctx, subtaskId, branch, childPaths });
}

// Whether the engineer plugin at `root` writes a phase note from a file
// (`append --phase-note-file`, ADR-0059), the one way a delivery writes; null
// when it does, the reason otherwise.
export function engineerDeliveryProblem(root) {
  if (typeof root !== 'string' || root === '') return 'no engineer plugin root was found to write the note with';
  const cli = join(root, 'scripts', 'state.mjs');
  let text;
  try {
    text = readFileSync(cli, 'utf8');
  } catch (err) {
    return `${cli} cannot be read (${err.code ?? err.message})`;
  }
  if (!/TEXT_FILE_FLAGS\s*=\s*\[[^\]]*'phase-note'/.test(text)) {
    return `the engineer at ${root} does not take append --phase-note-file; upgrade engineer`;
  }
  return null;
}

// Acknowledge one delivery under the macro's lock, keyed by its id and not by
// the approval's stamp: a note the child holds is recorded as told even when a
// plan-set landed meanwhile. A delivery no longer pending is left as it is.
async function acknowledgeDelivery({ workflowPath, host, deliveryId, now, contested = false }) {
  return withFileLock(workflowPath, async ({ lockPath, token }) => {
    const { frontmatter, body } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    ensureMutable(frontmatter);
    const parsed = parseRebindRecord(frontmatter[REBIND_KEY]);
    if (parsed.status !== 'readable') return false;
    const record = parsed.record;
    const idx = record.pending.findIndex((p) => p.delivery_id === deliveryId);
    if (idx === -1) return false;
    const [p] = record.pending.splice(idx, 1);
    const nowIso = isoUtc(now);
    acknowledgeInRecord(record, p, nowIso, { contested });
    frontmatter[REBIND_KEY] = serializeRebindRecord(record);
    frontmatter.updated_at = nowIso;
    frontmatter.host_history = [...(frontmatter.host_history ?? []), { host, at: nowIso, event: 'updated' }];
    const note = `### Owner instruction delivered (${p.delivery_id}) @ ${nowIso}\n\n` +
      `${p.child} (subtask ${p.subtask}) holds the note of the change (ADR-0068 Decision 8, item 4).\n\n`;
    await atomicWrite(workflowPath, revisedText(frontmatter, `${body}${note}`), { lockPath, token });
    return true;
  });
}

/**
 * ADR-0068 Decision 8, item 4 — complete the deliveries the macro's record
 * holds pending (of `subtaskId` only, when given), never mid-step: the
 * approval right after its write, a run at the child's boundary, or the owner
 * (`state.mjs rebind-deliver`). Each, outside the macro's file lock (the two
 * workflow locks are never held together): checks the approval is still the
 * one that recorded it and the plan still holds its words, the blockers, the
 * child still active, the engineer able to write it; appends the note unless
 * its heading is there already; reads the child back; acknowledges it by id.
 * Each result is { delivery_id, child, subtask, status, detail }, status
 * `delivered`, `acknowledged` (written earlier) or the reason it waits.
 * `admitted` says the caller holds the macro's run lock (an approval, or the
 * run itself); otherwise this joins it as `approve` does.
 */
export async function deliverPendingRebindings({
  workflowPath, host, engineerRoot, repoRoot, subtaskId, env = process.env, now = new Date(), admitted = false, admission = null,
}) {
  validateHost(host);
  if (!admitted) {
    return withApprovalAdmission({ workflowPath, host, env, caller: 'rebind-deliver' }, (joined) => deliverPendingRebindings({
      workflowPath, host, engineerRoot, repoRoot, subtaskId, env, now, admitted: true, admission: joined,
    }));
  }
  const scanRoot = repoRoot ?? workflowStateRoot(workflowPath);
  const { frontmatter } = await readWorkflow(workflowPath);
  const parsed = parseRebindRecord(frontmatter[REBIND_KEY]);
  if (parsed.status === 'absent') return [];
  if (parsed.status === 'unreadable') {
    throw new Error(
      `rebind-deliver: the macro's record of rebindings is unreadable (${parsed.error}); its notes cannot be told. ` +
        'Approve the plan again (/orchestrator:approve), which rewrites it.',
    );
  }
  const macroId = frontmatter.workflow_id;
  const approval = planApprovalState(frontmatter);
  const current = approval.status === 'approved' && approval.hash_ok === true && stampMatches(parsed.record, frontmatter);
  const results = [];
  for (const p of parsed.record.pending) {
    if (subtaskId !== undefined && p.subtask !== subtaskId) continue;
    const result = { delivery_id: p.delivery_id, child: p.child, subtask: p.subtask, status: null, detail: null };
    results.push(result);
    const wait = (status, detail) => Object.assign(result, { status, detail });
    if (admission?.keep) {
      wait('blocked', 'the writer of an earlier note is still running; nothing more is told until it ends');
      continue;
    }
    // A child more than one file bears is told nothing and acknowledged
    // nothing (childCopies): which copy its work answers to is not known.
    const copies = childCopies(scanRoot, p.child);
    if (copies?.count === Infinity) {
      wait('unreadable', `the engineer workflow files that may bear ${p.child} cannot all be read; the note waits until they can`);
      continue;
    }
    if (copies !== null) {
      wait('copies', `${copiesRefusal(p.child, { ...copies, archived: false })}; the note waits until then`);
      continue;
    }
    // A note already written is acknowledged whatever happened since. A
    // child whose claim cannot be read waits, as the approval's view shows it:
    // the approval is written by then, and its note stays pending.
    let found;
    try {
      found = scanRoot !== null && deliveryWritten({ repoRoot: scanRoot, macroId, p });
    } catch (err) {
      wait('unreadable', `the engineer workflow homes cannot be read (${err.message}); the note waits until they can`);
      continue;
    }
    if (found) {
      await acknowledgeDelivery({ workflowPath, host, deliveryId: p.delivery_id, now, contested: found === 'contested' });
      wait('acknowledged', 'the child already holds the note');
      continue;
    }
    if (!current) {
      wait('stale', 'the approval that recorded it is no longer current: approve the plan again');
      continue;
    }
    const s = (frontmatter.plan?.subtasks ?? []).find((x) => x?.id === p.subtask);
    if (!s || wordsDigest(s) !== digestOf(wordsOf(p.to))) {
      wait('stale', 'the plan no longer holds the words it tells: approve the plan again');
      continue;
    }
    // The child is found first, so the blockers read its file directly
    // whatever home it is in; a blocker is still reported before a child
    // that is not the one told.
    const info = scanRoot === null ? { status: 'unreadable', detail: 'no state root' } : rebindChildInfo({ repoRoot: scanRoot, macroId, subtask: s });
    const childPaths = typeof info.path === 'string' ? [info.path] : [];
    const blockers = rebindBlockers({ workflowPath, subtaskId: p.subtask, branch: s.branch ?? null, childPaths });
    if (blockers.length > 0) {
      wait('blocked', blockers.join('; '));
      continue;
    }
    if (info.status !== 'found' || info.child !== p.child) {
      wait('no-child', `the child it tells is not the subtask's child now (${info.detail ?? info.status})`);
      continue;
    }
    if (info.child_state !== 'active') {
      wait('archived', `${p.child} is archived, with nothing left to run: approve the plan again, which shows it archived`);
      continue;
    }
    const problem = engineerDeliveryProblem(engineerRoot);
    if (problem) {
      wait('no-engineer', problem);
      continue;
    }
    const text = deliveryNote({ macroId, subtaskId: p.subtask, approvedAt: parsed.record.approval.at, from: p.from, to: p.to, restate: p.restate === true });
    const dir = mkdtempSync(join(tmpdir(), 'agentic-rebind-'));
    try {
      const file = join(dir, 'note.md');
      writeFileSync(file, `${text}\n`);
      const args = [
        join(engineerRoot, 'scripts', 'state.mjs'), 'append', '--workflow-path', info.path, '--host', host,
        '--phase-label', deliveryHeading(p.delivery_id), '--phase-note-file', file, '--event', 'updated',
      ];
      // Under an admission of its own (an approval, or rebind-deliver run by
      // hand) the append is fenced to it; a run's worker is inside the run's
      // delivery group already (rebind-boundary.mjs runHeld).
      if (admission?.admissionId) {
        const appended = await fencedAppend(args, admission);
        if (!appended.ok) {
          wait('failed', appended.detail);
          continue;
        }
      } else {
        execFileSync(process.execPath, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: APPEND_TIMEOUT_MS });
      }
    } catch (err) {
      wait('failed', `the engineer's append refused: ${String(err.stderr ?? err.message).trim().split('\n')[0]}`);
      continue;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    let written = '';
    try {
      written = readFileSync(info.path, 'utf8').replace(/\r\n/g, '\n');
    } catch (err) {
      wait('failed', `the child could not be read back (${err.code ?? err.message})`);
      continue;
    }
    if (!written.includes(`\n### ${deliveryHeading(p.delivery_id)}\n\n${text}\n`)) {
      wait('failed', 'the child read back does not hold the note as written');
      continue;
    }
    // A second file bearing the child may have appeared while the note was
    // written: then the note written is not known to be the one its work
    // answers to, and it waits, as it would have before.
    const copiesAfter = childCopies(scanRoot, p.child);
    if (copiesAfter !== null) {
      wait('copies', `${copiesRefusal(p.child, { ...copiesAfter, archived: false })}; the note was written to ${info.path}, but waits until then`);
      continue;
    }
    await acknowledgeDelivery({ workflowPath, host, deliveryId: p.delivery_id, now });
    wait('delivered', null);
  }
  return results;
}

const APPEND_TIMEOUT_MS = 60_000;

// The gate a fenced append runs behind: it waits for the line `start` on its
// stdin, then runs the script its arguments name (the engineer's state.mjs,
// with its own arguments) in this same process, whose argv is already the
// script's. The process recorded is so the writer itself, on every platform,
// Windows included, where no process group holds a child. A stdin closed
// first (its starter gone) ends it with nothing run.
const APPEND_GATE = "let got='';process.stdin.setEncoding('utf8');" +
  "process.stdin.on('data',(c)=>{got+=c;const nl=got.indexOf('\\n');if(nl===-1)return;process.stdin.destroy();" +
  "if(got.slice(0,nl)!=='start')process.exit(3);" +
  "import(require('node:url').pathToFileURL(process.argv[1]).href).catch((e)=>{process.stderr.write(String(e&&e.stack||e)+'\\n');process.exit(1)})});" +
  "process.stdin.on('end',()=>process.exit(3));";

// Whether any process is left in process group `pgid` (EPERM counts as left).
function groupLeft(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/**
 * ADR-0068 Decision 8, item 4 — an interactive delivery's engineer append,
 * fenced to the admission it runs under, as rebind-boundary.mjs runHeld fences
 * a run's: it starts idle in a process group of its own, the admission's entry
 * records that group (run-locks.mjs recordAdmissionWriter) before the line
 * `start` lets it write, and the group is emptied before this returns. An
 * approver killed meanwhile leaves its entry naming the group, and `admission
 * release` refuses while anything is left in it, so no later approval passes
 * beside a note still being written. A group left after SIGKILL sets
 * `admission.keep`: the entry stays for the owner. { ok } or { ok: false, detail }.
 */
async function fencedAppend(args, admission) {
  const detached = process.platform !== 'win32';
  const child = spawn(process.execPath, ['-e', APPEND_GATE, ...args], { detached, stdio: ['pipe', 'ignore', 'pipe'] });
  child.stdin.on('error', () => {});
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (c) => { stderr += c; });
  const exited = new Promise((resolve) => {
    child.on('error', (err) => resolve({ err }));
    child.on('close', (code, signal) => resolve({ code, signal }));
  });
  const kill = () => { try { process.kill(detached ? -child.pid : child.pid, 'SIGKILL'); } catch { /* gone */ } };
  try {
    if (!Number.isInteger(child.pid)) throw new Error('its process did not start');
    recordAdmissionWriter({
      checkout: admission.stateRoot, macroId: admission.macroId, admissionId: admission.admissionId,
      writer: { pid: child.pid, pgid: detached ? child.pid : null, fingerprint: await processFingerprint(child.pid) },
    });
  } catch (err) {
    kill();
    child.stdin.destroy();
    await exited;
    return { ok: false, detail: `the writer of the note could not be recorded on the admission (${err?.message ?? err}); nothing was written` };
  }
  child.stdin.end('start\n');
  const timer = setTimeout(kill, APPEND_TIMEOUT_MS);
  const { err, code, signal } = await exited;
  clearTimeout(timer);
  // Nothing the append began outlives its record on the admission.
  if (detached && groupLeft(child.pid)) {
    kill();
    for (let i = 0; i < 20 && groupLeft(child.pid); i += 1) await new Promise((r) => { setTimeout(r, 100); });
    if (groupLeft(child.pid)) {
      admission.keep = true;
      return {
        ok: false,
        detail: `a process of the note's writer (process group ${child.pid}) is still there after SIGKILL; the admission is kept, ` +
          'and admission release refuses, until that group is empty',
      };
    }
  }
  if (err || code !== 0) {
    return { ok: false, detail: `the engineer's append refused: ${String(stderr || err?.message || `exit ${code ?? signal}`).trim().split('\n')[0]}` };
  }
  return { ok: true };
}

/**
 * ADR-0068 Decision 7, item 3 — apply a lane's pending instructions to its
 * child at a boundary (scripts/lib/instruct-apply.mjs): the owner command with
 * no run live, or a run's worker group (`state.mjs instruct-apply
 * --await-start`, adapters/claude/autopilot/instruct-boundary.mjs). Under an
 * admission of `instruct` (a run's worker passes on the run's own lock), so
 * no run starts while the writer is at the child; the append is fenced to the
 * admission as an approval's note is (fencedAppend). It drops first what
 * applies to nothing (the lifecycle sweep), turns the macro's holds protocol
 * on, so the write is a visible operation in every mode (item 9; a persona
 * that cannot make it visible leaves the instructions pending), and applies
 * only at a boundary. `laneBusy` (async, the command's) adds a run's
 * leftovers. Resolves to `{ state, detail?, dropped, ... }`: `none`,
 * `applied`, `not-at-boundary`, `inactive`, `waiting`, `failed`,
 * `unreadable`, `no-child`.
 */
export async function applyLaneInstructions({
  workflowPath, host, engineerRoot, subtaskId, env = process.env, home, by = 'instruct', laneBusyOf = null, admitted = false, admission = null, onlyEntries = null,
}) {
  validateHost(host);
  if (!admitted) {
    return withApprovalAdmission({ workflowPath, host, env, caller: 'instruct-apply', command: 'instruct' }, (joined) => applyLaneInstructions({
      workflowPath, host, engineerRoot, subtaskId, env, home, by, laneBusyOf, admitted: true, admission: joined, onlyEntries,
    }));
  }
  const stateRoot = workflowStateRoot(workflowPath);
  const mainRoot = mainWorktreeRoot(stateRoot);
  const macroId = basename(workflowPath, '.md');
  // Every root a lane's child may be in: worktrees git cannot list now are no
  // proof that no child is there (a child missed would be dropped
  // child-archived, or a crash's receipt rolled back over the heading its copy
  // holds), so the instructions wait (a DEFER_STATES result).
  let stateRoots;
  try {
    stateRoots = [...new Set([mainRoot, ...repositoryRoots(mainRoot)])];
  } catch (err) {
    return { state: 'waiting', detail: `the repository's worktrees cannot be listed (${err.message}), so subtask ${subtaskId}'s child cannot be looked for in them`, dropped: [] };
  }
  const { frontmatter } = await readWorkflow(workflowPath);
  const subtask = (frontmatter.plan?.subtasks ?? []).find((x) => x?.id === subtaskId);
  // A receipt a crash left reserved is reconciled before anything else reads
  // the record (P1): its entries are `applying`, which no other exit below
  // would ever end.
  const reconciled = await reconcileReceipts({ mainRoot, macroId, subtaskId, stateRoots });
  if (reconciled.waiting.length) return { state: 'waiting', detail: `application ${reconciled.waiting.join(', ')} is still being written by a live process, or its child cannot be read now`, dropped: [] };
  const dropped = await sweepInstructions({ mainRoot, macroId, subtaskId, subtask, stateRoots, by });
  const read = readInstructions(mainRoot, macroId, subtaskId);
  if (read.state === 'unreadable') return { state: 'unreadable', detail: `the instructions record of subtask ${subtaskId} cannot be read (${read.code})`, dropped };
  // An entry left applying that no reserved receipt names (a record edited by
  // hand, a receipt lost) is neither applied nor pending: whether its note
  // reached the child cannot be told here, so the lane waits, and the run
  // parks it naming the record, never reading it as nothing to do.
  const orphan = read.state === 'ok' ? read.record.entries.find((e) => e.state === 'applying') : null;
  if (orphan) {
    return { state: 'waiting', detail: `instruction ${orphan.id} of subtask ${subtaskId} is applying, and no reserved receipt names it (${orphan.receipt ?? 'none'}): repair the record ${read.path}`, dropped };
  }
  if (read.state === 'absent' || !read.record.entries.some((e) => e.state === 'pending')) return { state: 'none', dropped, ...(reconciled.finalized.length ? { recovered: reconciled.finalized } : {}) };
  if (!subtask || typeof subtask.branch !== 'string') return { state: 'none', dropped };
  const wf = branchWorkflows({ stateRoots, branch: subtask.branch, macroId, subtaskId });
  // A workflow file or home that cannot be read may be the lane's child: no
  // child found then is no proof there is none.
  if (wf.unreadable.length) {
    return { state: 'waiting', detail: `the workflow homes subtask ${subtaskId}'s child may be in cannot all be read (${wf.unreadable.map((u) => u.file).join(', ')})`, dropped };
  }
  if (wf.linked.length !== 1) return { state: 'no-child', detail: wf.linked.length ? 'more than one active child' : 'no active child yet: a note waits for the dispatch', dropped };
  const childPath = wf.linked[0];
  const act = activateHolds({ mainRoot, macroId, pinnedEngineerRoot: engineerRoot, env, ...(home ? { home } : {}), writtenBy: `state.mjs instruct-apply (${by})` });
  if (!act.ok) {
    return { state: 'inactive', detail: `the lane's operations cannot be made visible, so nothing is applied (ADR-0068 Decision 7, item 9): ${act.problems.join('; ')}`, dropped };
  }
  // `step_first`: the lane's recorded step is what the instruction waits
  // for (an interrupted commit, a pending settlement), so a run decides the
  // lane as before; without it the run keeps the lane's step waiting.
  const refusal = boundaryState({ mainRoot, macroId, subtaskId, childPath, holdGate, openOperations });
  if (refusal) return { state: 'not-at-boundary', detail: refusal.why, step_first: refusal.stepFirst, dropped };
  if (laneBusyOf) {
    const b = await laneBusyOf({ mainRoot, macroId, subtaskId });
    if (b?.busy) return { state: 'not-at-boundary', detail: b.why, dropped };
  }
  const runAppend = admission?.admissionId ? (args) => fencedAppend(args, admission) : (args) => plainAppend(args, { env });
  const r = await applyInstructions({ mainRoot, macroId, subtaskId, childPath, engineerRoot, host, by, stateRoots, runAppend, onlyEntries });
  return { ...r, dropped, childPath };
}

// ADR-0068 Decision 8, item 4 — `rebind-deliver --await-start`: a run starts
// the command idle and sends the line `start` only once its process is on the
// run's locks (adapters/claude/autopilot/rebind-boundary.mjs), as a worker
// gets its prompt only after the driver recorded it. A driver that dies before
// then leaves a process that writes nothing and exits when stdin closes.
function awaitStartLine(stream = process.stdin) {
  return new Promise((resolve, reject) => {
    let got = '';
    let settled = false;
    const settle = (err) => {
      if (settled) return;
      settled = true;
      stream.destroy();
      if (err) reject(err);
      else resolve();
    };
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      got += chunk;
      const nl = got.indexOf('\n');
      if (nl === -1) return;
      settle(got.slice(0, nl) === 'start' ? null : new Error('rebind-deliver: --await-start read another line than "start"; nothing was written'));
    });
    stream.on('end', () => settle(new Error(
      'rebind-deliver: --await-start: stdin closed before the line "start" (the run never put this delivery on its locks); nothing was written',
    )));
    stream.on('error', (err) => settle(err));
  });
}

// A word the POSIX shells (bash, zsh) read back as `value`, quotes and all.
const shellWord = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

// -----------------------------------------------------------------------------
// CLI

// -----------------------------------------------------------------------------
// ADR-0074 Decision 4, item 3 (B2) — the continued-step budget and its claim
// on a macro, as the persona's continueClaim takes it on a workflow (the same
// reducer, continuation-records.mjs, and the same resolvers,
// lib/continue-claim.mjs and lib/continuation-level.mjs, copied byte for
// byte). See the persona's state.mjs for the operations and their rules.

/** What a runtime entry brief reads of a workflow's frontmatter at most, through its closing delimiter (C2-F6). */
export const FRONTMATTER_READ_MAX_BYTES = 256 * 1024;
export const CONTINUE_CLAIM_OPS = Object.freeze(['take', 'release', 'open', 'abandon', 'status']);
const CLAIM_GO = new Set(['claimed', 'replay', 'takeover', 'released', 'opened', 'kept', 'abandoned', 'current', 'absent']);
// A release goes on only when its step ended done: a no-progress stop, a step
// released stopped or abandoned, and a replay of one, stop the chain there.
export const continueClaimGoes = (state, outcome = null) => CLAIM_GO.has(state) && (outcome === null || outcome === undefined || outcome === 'done');
/** The CLI's exit for an answer: 0 when the step goes on, 2 at a stop. */
export const continueClaimExit = (answer) => (continueClaimGoes(answer?.state, answer?.outcome) ? 0 : 2);

// ADR-0074 Decision 5, items 1 and 2, and Decision 2 (C2-continue-check,
// owner decision O3 of 2026-12-10) — the macro's continue check. The
// orchestrator's chain never continues: every answer is a stop, whose reason
// says why (an autopilot run, the level off, an unreadable macro, an owner
// gate, a pending peer run, the end of the macro), and otherwise
// orchestrator-no-continue. It writes nothing.
//
// W2 (owner decisions O1, O2 and O4 of 2026-12-11): the answer is also the
// proposal's one authoritative command and its session advice. The shared
// reducer renders every macro stop with /orchestrator:next, so the check
// replaces its resume_command with the command the macro's state calls for
// (macroProposal) and renders the session advice with the shared function
// for that command, with the facts only the session knows (adviceHints).
export async function continueCheck({
  workflowPath, repoRoot, host = 'claude', boundary, subtaskId = null, adviceHints = null,
  env = process.env, resolveLevel = resolveContinuationLevel, readContext = readContextReading,
}) {
  validateHost(host);
  if (!MACRO_BOUNDARIES.includes(boundary)) throw new Error(`continue-check: --boundary is one of ${MACRO_BOUNDARIES.join(', ')} (got ${JSON.stringify(boundary)})`);
  if (typeof repoRoot !== 'string' || repoRoot === '') throw new Error('continue-check: --repo-root, the macro\'s checkout, is required');
  if (typeof workflowPath !== 'string' || workflowPath === '') throw new Error('continue-check: --workflow-path is required');
  if (subtaskId !== null && (typeof subtaskId !== 'string' || subtaskId === '')) throw new Error('continue-check: --subtask-id names a subtask of the macro');
  const hints = adviceHints === null ? null : checkAdviceHints(adviceHints);
  const checkout = resolvePath(repoRoot);
  const ctx = { persona: 'orchestrator', host, boundary, transition: 'none', args: {}, checkout, workflowId: null, macro: true, revision: null, digest: null, evidence: {} };
  if (typeof env?.AGENTIC_AUTOPILOT === 'string' && env.AGENTIC_AUTOPILOT !== '') return continueCheckAnswer({ autopilot: true }, ctx);
  // The caller's environment, never the read-only one a persona's check
  // running in this process may have set meanwhile (callerEnvironment).
  const facts = { level: await resolveLevel({ repoRoot: checkout, autopilot: false, env: callerEnvironment(env) }) };
  let fm = null;
  try {
    const st = lstatSync(workflowPath);
    if (!st.isFile()) throw new Error(`${workflowPath} is not a regular file`);
    const parsed = parseWorkflowFile(readFileSync(workflowPath, 'utf8'));
    fm = parsed.frontmatter;
    ctx.digest = publicationDigest(fm, parsed.body);
    ctx.workflowId = typeof fm.workflow_id === 'string' ? fm.workflow_id : null;
    ctx.revision = Number.isInteger(fm.revision) ? fm.revision : 0;
    const gate = fm.awaiting_owner_gate;
    if (typeof gate === 'string' && gate !== '') facts.ownerGate = { gate, known: VALID_MACRO_OWNER_GATES.has(gate) };
    const pending = Array.isArray(fm.pending_ensemble) ? fm.pending_ensemble.length : 0;
    if (pending > 0) facts.pendingRuns = pending;
    const subtasks = Array.isArray(fm.plan?.subtasks) ? fm.plan.subtasks : [];
    if (subtaskId !== null && !subtasks.some((s) => s?.id === subtaskId)) throw new Error(`the macro has no subtask ${JSON.stringify(subtaskId)}`);
    const ended = subtasks.length > 0 && subtasks.every((s) => TERMINAL_SUBTASK_STATUSES.has(s?.status));
    ctx.evidence = { workflow_id: ctx.workflowId, subtasks: subtasks.length, terminal: subtasks.filter((s) => TERMINAL_SUBTASK_STATUSES.has(s?.status)).length, ...(subtaskId !== null ? { subtask: subtaskId } : {}) };
    // ADR-0074 Decision 2, item 8 — after a landing's done the next
    // deliverable is a stop; so is the end of the macro.
    facts.edge = boundary === 'macro-done' || ended
      ? { kind: 'end-of-deliverable', why: ended ? 'every subtask of the macro is completed, deferred or abandoned' : 'a subtask landed: the step after a landing is a stop, whichever deliverable it belongs to' }
      : { kind: 'orchestrator-no-continue', why: 'the orchestrator\'s chain does not continue: the owner runs the next macro command' };
  } catch (err) {
    fm = null;
    facts.unreadable = { what: 'the macro', why: String(err?.message ?? err) };
  }
  const reading = await readContext({ host, checkout, env });
  facts.context = reading.measured;
  facts.sensor = reading.sensor;
  const answer = continueCheckAnswer(facts, ctx);
  if (fm === null) {
    // W2 — an unreadable macro proposes no dispatch: the owner's resume says
    // what cannot be read, whichever stop the decision names first.
    if (facts.unreadable && answer.reason !== 'autopilot') {
      answer.detail.unreadable = facts.unreadable.why;
      answer.resume_command = localizeCommand('/orchestrator:resume', host);
      try {
        answer.session_advice = sessionAdvice({ host, checkout: hints?.checkout ?? checkout, command: '/orchestrator:resume', resumes: null, needsConversation: hints?.needsConversation ?? null, backgroundTask: hints?.backgroundTask ?? null, measuredContext: facts.context ?? null, chainContinues: false, cleanSeam: null });
      } catch (err) {
        answer.session_advice = null;
        answer.detail.advice_error = String(err?.message ?? err);
      }
    }
    return answer;
  }
  // W2 — the proposal's command and its advice, from the same snapshot.
  let consensus = null;
  if (facts.ownerGate?.gate === 'plan-conflict') {
    try {
      consensus = await consensusProposal({ workflowPath, host });
    } catch {
      consensus = null;
    }
    // consensusProposal reads the macro again: its round counts only for the
    // conflict this snapshot holds.
    if (consensus?.run_id !== (fm[AWAITING_OWNER_RUN_ID] ?? null)) consensus = null;
  }
  // The Stop hook's archive gates beyond the marker and the statuses, judged
  // only where the proposal would be the archive; a scan that fails blocks it.
  let archiveBlocked = null;
  const planned = Array.isArray(fm.plan?.subtasks) ? fm.plan.subtasks : [];
  if (fm.terminal_marker === true && planned.every((s) => TERMINAL_SUBTASK_STATUSES.has(s?.status))) {
    archiveBlocked = [];
    if (!macroTerminalPhaseCheck(fm.current_phase)) archiveBlocked.push('macro_terminal_phase');
    let children = null;
    try {
      children = await noActiveEngineerChildrenScan(checkout, ctx.workflowId);
    } catch {
      children = null;
    }
    if (children !== 0) archiveBlocked.push('no_active_engineer_children');
  }
  const proposal = macroProposal({ fm, subtaskId, workflowId: ctx.workflowId, consensus, archiveBlocked });
  if (Array.isArray(archiveBlocked) && archiveBlocked.length > 0) answer.detail.archive_blocked = archiveBlocked;
  answer.resume_command = localizeCommand(proposal.command, host);
  // A clean seam stands only where the decision's first stop about the
  // workflow is the macro's edge, as in the shared reducer: a pending peer
  // run, for one, is no seam. level-off is the one situational stop the rule
  // order puts before the edge (lib/continue-check.mjs RULE_ORDER).
  const workflowStop = allStops({ ...facts, host }).find((h) => h.reason !== 'level-off') ?? null;
  const seamStands = workflowStop === null || workflowStop.reason === 'orchestrator-no-continue' || workflowStop.reason === 'end-of-deliverable';
  answer.evidence = { ...answer.evidence, proposal: proposal.basis };
  try {
    answer.session_advice = sessionAdvice({
      host,
      checkout: hints?.checkout ?? checkout,
      command: proposal.command,
      resumes: proposal.resumes ?? ctx.workflowId,
      needsConversation: proposal.needsConversation ?? hints?.needsConversation ?? null,
      backgroundTask: hints?.backgroundTask ?? null,
      measuredContext: facts.context ?? null,
      chainContinues: false,
      cleanSeam: seamStands ? proposal.cleanSeam : null,
    });
    delete answer.detail.advice_error;
  } catch (err) {
    answer.session_advice = null;
    answer.detail.advice_error = String(err?.message ?? err);
  }
  return answer;
}

/**
 * The command a macro proposal names, from the macro's own state (W2, O1 and
 * O4 of 2026-12-11), first match wins: a terminal macro whose subtasks are
 * all terminal (the archive, or resume when the gatherer found the Stop
 * hook's other gates blocking it: `archiveBlocked`); the consensus round's
 * command for a current plan-conflict, an empty plan's too; a plan with no
 * subtasks (finalize once plan-set wrote it, plan before; whatever other
 * gate is set); an owner gate's resolution (approve for plan-approval, else
 * resume); every subtask terminal (finalize); the
 * affected subtask in progress (its done once its pull request has merged);
 * a ready subtask (next: a new deliverable, so a clean seam, ADR-0074
 * Decision 6, item 2, rule 4); another subtask in progress (its done); and
 * otherwise resume, where the owner reads why nothing can move.
 */
export function macroProposal({ fm, subtaskId = null, workflowId = null, consensus = null, archiveBlocked = null }) {
  const wf = typeof workflowId === 'string' && workflowId !== '' ? ` --workflow=${workflowId}` : '';
  const out = (command, basis, extra = {}) => ({ command, basis, cleanSeam: null, needsConversation: null, resumes: null, ...extra });
  const gate = typeof fm?.awaiting_owner_gate === 'string' && fm.awaiting_owner_gate !== '' ? fm.awaiting_owner_gate : null;
  const subtasks = Array.isArray(fm?.plan?.subtasks) ? fm.plan.subtasks : [];
  const allTerminal = subtasks.every((s) => TERMINAL_SUBTASK_STATUSES.has(s?.status));
  // A terminal macro is archived, whatever its plan holds (plan and approve
  // refuse a terminal macro). A current consensus round comes next, an empty
  // plan's too (a re-plan would retire it); then a plan with no subtasks is
  // planned, whatever other gate is set (approve refuses an empty plan).
  if (fm?.terminal_marker === true && allTerminal) {
    // The Stop hook's own gates (the terminal phase, no active engineer
    // child), which the gatherer judges: a blocked archive is the owner's to
    // read, never proposed by hand.
    if (Array.isArray(archiveBlocked) && archiveBlocked.length > 0) return out('/orchestrator:resume', `archive-blocked:${archiveBlocked.join(',')}`);
    return out(`/orchestrator:resume archive${workflowId ? ` ${workflowId}` : ''}`, 'ready-to-archive', { cleanSeam: 'ready-to-archive' });
  }
  if (gate === 'plan-conflict' && consensus?.current === true && typeof consensus.command === 'string') {
    return out(consensus.command, 'plan-conflict-consensus', { needsConversation: `the owner gate ${gate}` });
  }
  if (subtasks.length === 0) {
    const needs = gate === null ? {} : { needsConversation: `the owner gate ${gate}` };
    // A plan written with no subtasks (plan-set records its approval state)
    // is a "no work needed" plan, closed by finalize; a macro whose plan was
    // never written is planned.
    // A conflict the owner has not resolved is never closed by hand, a
    // round not yet published included.
    if (gate !== null && gate !== 'plan-approval') return out('/orchestrator:resume', `owner-gate:${gate}`, needs);
    if (typeof fm?.plan_approval_status === 'string') return out(`/orchestrator:finalize${wf}`, 'empty-plan-written', needs);
    return out(`/orchestrator:plan`, 'empty-plan', needs);
  }
  // A subtask's done must parse back to that subtask and macro: an id the
  // grammar refuses or reads as another (a plan may store one with a space,
  // or with spaces around it) is the owner's to read.
  const landing = (s) => {
    let parsed = null;
    try {
      parsed = parseCommandArguments('done', `${s.id}${wf}`);
    } catch {
      parsed = null;
    }
    // Session advice takes a command of at most 512 characters.
    if (parsed?.subtask_id !== s.id || parsed?.workflow_id !== (workflowId ?? '') || parsed?.reason !== '' || `/orchestrator:done ${s.id}${wf}`.length > 512) {
      return out('/orchestrator:resume', `unparsable-subtask-id:${String(s.id)}`);
    }
    return out(`/orchestrator:done ${s.id}${wf}`, `landing:${s.id}`, { resumes: s.id });
  };
  if (gate !== null) {
    const needsConversation = `the owner gate ${gate}`;
    if (gate === 'plan-approval') return out(`/orchestrator:approve${wf}`, 'plan-approval', { needsConversation });
    return out('/orchestrator:resume', `owner-gate:${gate}`, { needsConversation });
  }
  if (allTerminal) return out(`/orchestrator:finalize${wf}`, 'all-terminal');
  const affected = subtaskId === null ? null : subtasks.find((s) => s?.id === subtaskId) ?? null;
  if (affected?.status === 'in_progress') return landing(affected);
  const ready = subtaskReadiness(subtasks).find((r) => r.ready);
  if (ready) return out(`/orchestrator:next${wf}`, `ready:${ready.id}`, { cleanSeam: 'new-deliverable' });
  const inFlight = subtasks.find((s) => s?.status === 'in_progress');
  if (inFlight) return landing(inFlight);
  return out('/orchestrator:resume', 'nothing-ready');
}

// W2 — the answer as a proposal prints it (--format text), and what only
// the session knows (--advice-file): the shared reducer's, as every
// persona's check uses them (W1a).
export { checkAdviceHints, continueCheckText };

export async function continueClaim({
  op, workflowPath, repoRoot, host = 'claude', transition, claimId, outcome, expectRevision, expectDigest,
  env = process.env, now = new Date(),
  resolveLevel = resolveContinuationLevel, executorOf = resolveExecutor, livenessOf = executorLiveness,
  captureTree = async (cwd) => (await captureWorkingTree({ cwd, env }))?.tree ?? null,
  hex8 = () => randomBytes(4).toString('hex'),
}) {
  validateHost(host);
  const refuse = (why) => new Error(`continue-claim ${op}: ${why} Nothing was written.`);
  if (!CONTINUE_CLAIM_OPS.includes(op)) throw new Error(`continue-claim: the operation is one of ${CONTINUE_CLAIM_OPS.join(', ')} (got ${JSON.stringify(op)}). Nothing was written.`);
  if (typeof env?.AGENTIC_AUTOPILOT === 'string' && env.AGENTIC_AUTOPILOT !== '') throw refuse('refused under an autopilot run, where the driver decides every step (ADR-0074 Decision 1, item 6).');
  if (typeof repoRoot !== 'string' || repoRoot === '') throw refuse('--repo-root, the macro\'s checkout, is required.');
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
    level = await resolveLevel({ repoRoot: checkout, autopilot: false, env });
    if (!continuationOn(level.level)) return { op, state: 'off', level: level.level, reason: level.reason ?? null, workflowPath };
  }
  let executor = null;
  if (op === 'take' || op === 'release') {
    const resolved = await executorOf({ host, env });
    if (!resolved.ok) return { op, state: resolved.reason, diagnostic: resolved.detail, workflowPath };
    executor = resolved.executor;
  }
  // A release reads the tree only for a done, and one it cannot read still
  // ends the claim, as progress it cannot rule out.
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
    // No branch is compared: a macro spans its subtasks' branches (ADR-0019
    // §1), and its commands run on any of them.
    const raw = frontmatter[CONTINUE_CLAIM_KEY];
    const held = claimState(raw).claim;
    const liveness = held ? await livenessOf(held.executor) : null;
    // A macro commits nothing of its own (its children's commits are theirs,
    // reconciled on the child): only its pending peer runs are facts here,
    // read whether or not a claim is held. An interrupted dispatch is
    // reconciled by its own rerun, /orchestrator:next's re-attach.
    const reconcile = reconcileFacts(frontmatter, { marked: [] });
    const factsOf = { reconcileOpen: reconcile.blocking, commitPending: false };
    const revisionNow = projectRevision(frontmatter);
    const base = { op, workflowPath, revision: revisionNow };
    if (op === 'status') return { ...base, ...claimState(raw, { liveness }), reconcile };
    const progress = () => ({ next: currentNextStep(frontmatter), tree, evidence_digest: evidenceDigest(frontmatter, { head: headCommit({ repoRoot: checkout, env }) }) });
    let decided;
    if (op === 'take') {
      const digestNow = publicationDigest(frontmatter, body);
      const basisMoved = revisionNow !== expectRevision ? `the revision is ${revisionNow}, not ${expectRevision} as the check read: the macro changed since`
        : digestNow !== expectDigest ? 'the publication digest is not the one the check read: the macro changed since' : null;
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
    const text = revisedText(frontmatter, body);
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
  return withFileLock(workflowPath, locked);
}

function cliParseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      throw new Error(`unexpected positional argument: ${token}`);
    }
    const eqIdx = token.indexOf('=');
    let name;
    let value;
    if (eqIdx !== -1) {
      name = token.slice(2, eqIdx);
      value = token.slice(eqIdx + 1);
    } else {
      name = token.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        // Flag with no following value — set to empty string. Caller
        // checks required-presence via cliRequire.
        value = '';
      } else {
        value = next;
        i += 1;
      }
    }
    // A text or args file given twice would leave the first one unread (the
    // last value wins): every file named is read, or the command refuses.
    if (name in flags && (name === 'args-file' || name === 'expect-revision' || name === 'expect-digest' || TEXT_FILE_FLAGS.some((text) => name === `${text}-file`))) {
      throw new Error(`--${name} is given more than once`);
    }
    flags[name] = value;
  }
  return flags;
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
  for (const n of names) {
    if (!(n in flags)) {
      throw new Error(`missing required flag --${n}`);
    }
  }
}

// A subcommand that takes only its own flags (the tmpdir ones, session-advice):
// any other, --repo-root included, is refused before it acts.
function cliTmpdirOnly(flags, allowed) {
  const extra = Object.keys(flags).filter((n) => !allowed.includes(n));
  if (extra.length > 0) throw new Error(`unexpected flag --${extra[0]}`);
}

// A boolean flag given without a value (`--correct`) or as `--correct=true`.
// cliParseFlags would hand a following bare token to the flag as its value,
// so anything other than '', 'true' or 'false' is refused instead of read as
// true.
function cliPresenceFlag(flags, name) {
  if (!(name in flags)) return false;
  const value = flags[name];
  if (value === '' || value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`--${name} takes no value (got ${JSON.stringify(value)})`);
}

// ADR-0062 — `--reason-file <path>` (what runbooks use, so prose never passes
// through the shell) or `--reason <text>`. A trailing newline from the file is
// dropped; the text is otherwise kept as written. `--reason-file -` reads
// standard input, so a runbook can pipe a note it assembles from files without
// writing (and later removing) a temporary file of its own.
async function cliReasonFlag(flags) {
  if ('reason-file' in flags && 'reason' in flags) {
    throw new Error('pass --reason or --reason-file, not both');
  }
  if ('reason-file' in flags) {
    if (flags['reason-file'].length === 0) throw new Error('--reason-file needs a path');
    const text = flags['reason-file'] === '-'
      ? await readStandardInput()
      : await readFile(flags['reason-file'], 'utf8');
    return text.replace(/\r?\n$/, '');
  }
  return flags.reason;
}

async function readStandardInput() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

// ADR-0059 amendment (j) — text an agent authors, or copies from a peer or the
// user, reaches this CLI as a file the agent wrote with its file-writing tool,
// never as shell source. The file is read as written: strict UTF-8 (a BOM is
// content), no NUL byte, and exactly one trailing LF or CRLF removed, the
// file's own line end; nothing else is trimmed. A missing or unreadable file,
// standard input ('-') and an empty value are refused. The file is never
// deleted. (The persona plugins carry the same reader in their own state.mjs;
// --reason-file keeps its ADR-0062 reader, standard input included.)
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

// The flags that take a --<name>-file <path> twin: the free-text ones, and
// --workflow-id, a macro id the user typed (C134(a)). Other *-file flags
// (--text-file, --subtasks-json-file, --reason-file, --args-file) keep their
// own readers.
const TEXT_FILE_FLAGS = ['original-request', 'next-action', 'phase-note', 'summary', 'decision', 'architecture', 'workflow-id'];

// Every --<name>-file is read into --<name> before a subcommand runs, so a bad
// file refuses before anything is written, and a required flag is met by
// either form. Passing both forms is refused by presence: an empty inline
// value (`--summary ''`, `--summary=`) counts.
function cliResolveTextFiles(flags) {
  const out = { ...flags };
  for (const name of TEXT_FILE_FLAGS) {
    const fileFlag = `${name}-file`;
    if (!(fileFlag in flags)) continue;
    if (name in flags) throw new Error(`pass --${name} or --${fileFlag}, not both`);
    out[name] = readTextArgumentFile(flags[fileFlag], `--${fileFlag}`);
    delete out[fileFlag];
  }
  return out;
}

function cliPrintHelp() {
  process.stdout.write(
    [
      'plugins/orchestrator/scripts/state.mjs — orchestrator schema 1.2 state CLI (1.0 read-only)',
      '',
      'Usage:',
      '',
      '  find-active --repo-root <path> [--branch <branch>]',
      '    Print absolute path of active workflow on the given branch (or current branch).',
      '    Empty stdout + exit 0 if no active workflow on this branch.',
      '',
      '  find-macro --repo-root <path> --subtask-branch <branch>',
      '    ADR-0019 PR-D — branch-agnostic macro lookup. Scans active',
      '    orchestrator workflows for any whose plan.subtasks[].branch',
      '    matches <branch>. Used by /orchestrator:next + /orchestrator:done',
      '    AFTER the user has been switched to a subtask branch.',
      '    Empty stdout + exit 0 if no match; exit 1 + stderr on 2+ ambiguous.',
      '',
      '  read-subtask --workflow-path <path> --subtask-id <id>',
      '    ADR-0019 PR-D — emit one plan.subtasks[i] entry as JSON. Used',
      '    by /orchestrator:next + /orchestrator:done to extract verb /',
      '    branch / status / engineer_workflow_id / etc. without inline',
      '    YAML scans. Exit 1 + stderr on subtask id not found.',
      '',
      '  next-ready --workflow-path <path>',
      '    ADR-0019 PR-D — emit the first plan.subtasks[i] entry with',
      '    status=pending AND all blocked_by predecessors completed. JSON:',
      '    {ready: <subtask>} on success or',
      '    {ready: null, reason: empty_plan|all_terminal|in_progress_or_blocked,',
      '     summary?: {...}, readiness?: [...]} when no candidate is ready.',
      '    readiness lists each open subtask as {id, status, blocked_by,',
      '    waiting_on, stale_blocked, ready} (ADR-0062 §Decision 5).',
      '    Every shape also carries approval: {status: approved|pending|absent,',
      '    hash_ok: true|false|null} (ADR-0063 D6; hash_ok is null unless approved).',
      '',
      '  plan-hash --workflow-path <path> [--repo-root <path>]',
      '    ADR-0063 D6 — print {plan_hash, subtasks, approval, approved_at,',
      '    awaiting_owner_gate, awaiting_owner_pointer, rebind_view, rebind_digest}.',
      '    plan_hash is sha256 over the canonical JSON of subtasks, the plan',
      '    projected to id, label, branch, blocked_by, verb, profile and topic',
      '    (progress fields are not covered). ADR-0068 Decision 8 — rebind_view.rows',
      '    is one row per in-progress subtask the approval would rebind, tell, or',
      '    show as not rebindable or not compared, each with its child, state, next',
      '    step and recorded dispatch; rebind_digest binds plan-approve to them.',
      '    The children are found from --repo-root, else the macro\'s state root.',
      '',
      '  approval-gate --workflow-path <path> --host claude|codex --subtask-json <json>',
      '    ADR-0063 D4 rule 3 — the approval gate of /orchestrator:next, for the',
      '    subtask it selected (--subtask-json, as read-subtask or next-ready gave it).',
      '    When AGENTIC_AUTOPILOT names an autopilot run, a plan not approved at its',
      '    current hash (pending, changed since approval, or never approved), or a',
      '    selected subtask that differs from that plan\'s entry in a hashed field, is',
      '    refused: "✗ plan-unapproved" and a pointer on stderr, exit 1. Otherwise',
      '    exit 0; an interactive dispatch of a plan pending approval or changed',
      '    since approval gets one warning line on stderr (owner decision D3), and',
      '    a macro with no approval keys none. JSON {verdict: proceed|warn|refuse,',
      '    reason, autopilot, approval, pointer}.',
      '',
      '  plan-approve --workflow-path <path> --host claude|codex [--expect-hash <hex>]',
      '               [--expect-rebind <hex>] [--engineer-root <path>] [--repo-root <path>]',
      '    ADR-0063 D6 — record the owner\'s approval of the plan as it stands:',
      '    plan_approval_status=approved, approved_at, plan_hash; removes the',
      '    plan-approval gate. Exit 1 when --expect-hash differs from the current',
      '    hash, while plan-conflict is set, on an empty plan, on a terminal macro,',
      '    and when AGENTIC_AUTOPILOT names an autopilot run. The same hash approved',
      '    again writes nothing ({noop: true}). JSON {workflowPath, plan_hash, approved_at}.',
      '    ADR-0068 Decision 8 — it joins the macro\'s run lock first (exit 1 beside',
      '    a live run or an admitted command; a killed approval\'s entry is named',
      '    with its release command). It records the rebinding of each in-progress',
      '    child whose topic or profile changed since its dispatch (plan_rebindings,',
      '    plan_approval_id), and the notes due to active children, which it then',
      '    writes with the engineer\'s append (--engineer-root, else the discovered',
      '    engineer). --expect-rebind is plan-hash\'s rebind_digest, required when',
      '    rebind_view has rows; a different view is refused, as is a rebinding of',
      '    a held subtask. JSON adds rebindings and deliveries; a delivery that',
      '    waits is named on stderr.',
      '',
      '  rebind-deliver --workflow-path <path> --host claude|codex [--subtask-id <id>]',
      '                 [--engineer-root <path>] [--repo-root <path>] [--await-start]',
      '    ADR-0068 Decision 8, item 4 — tell the active children the changes the',
      '    current approval recorded and did not finish telling, joining the run',
      '    lock as plan-approve does. JSON {deliveries: [{delivery_id, child,',
      '    subtask, status, detail}]}; status delivered, acknowledged, or why it',
      '    waits (unreadable, stale, blocked, archived, no-child, no-engineer, failed).',
      '    --await-start: do nothing until the line "start" arrives on stdin, and',
      '    exit 1 writing nothing when stdin closes first (a run starts it so, and',
      '    sends the line once the process is on the run\'s locks).',
      '',
      '  awaiting-owner-set --workflow-path <path> --host claude|codex',
      '                     --gate plan-approval|plan-conflict',
      '                     --pointer <repo-relative path#anchor> [--since <YYYY-MM-DDTHH:MM:SSZ>]',
      '    ADR-0063 D6 — set a macro owner gate on a plan pending approval. --since',
      '    defaults to now. The same gate again replaces pointer and since;',
      '    plan-approval may be raised to plan-conflict; anything else is exit 1.',
      '',
      '  awaiting-owner-clear --workflow-path <path> --host claude|codex --gate plan-conflict',
      '    ADR-0063 D6 — the owner resolves plan-conflict; the plan returns to the',
      '    plan-approval gate and a phase note records the resolution. Exit 1 when',
      '    the gate named is not the one set, for plan-approval (approve instead),',
      '    and when AGENTIC_AUTOPILOT names an autopilot run. The run id goes with',
      '    plan-conflict, and its task file is retired (ADR-0067 Decision 8). When',
      '    the gate names a run, plan_conflict_cleared_run_id records it (C132);',
      '    later writes keep it, and only the next clear of a run\'s gate replaces it.',
      '',
      '  consensus-task --workflow-path <path> --run-id <run id> [--host claude|codex]',
      '                 (--text <contested items> | --text-file <path>)',
      '    ADR-0067 Decision 8 — write the contested items of a Plan-verify conflict',
      '    as <home>/consensus/<macro id>.<run id>.md and print the runtime:consensus',
      '    command the proposal selects, with its absolute path. Exit 1 unless',
      '    ensemble_results holds the run with the verdict conflict.',
      '',
      '  consensus-proposal --workflow-path <path> [--host claude|codex]',
      '    Read-only. Whether plan-conflict has a current task file, and the command',
      '    it proposes, as JSON {current, gate, run_id, task_file?, pointer?, command? | reason}.',
      '',
      '  subtask-engineer-terminal --workflow-path <path> --host claude|codex --subtask-id <id>',
      '                            --engineer-workflow-id <id> --branch-commit <sha>',
      '                            [--expect-workflow-id <macro id>] [--expect-dispatch <json>]',
      '    ADR-0062 §Decision 2 — called by the engineer Phase 7 and Stop hook when its',
      '    workflow reaches its terminal commit. Does not complete the subtask: binds an',
      '    unrecorded owner (refuses a different one), moves pending to in_progress, notes',
      '    the branch commit once and points next_action at /orchestrator:done. Skips',
      '    completed / deferred / abandoned / blocked subtasks. JSON envelope on stdout.',
      '    ADR-0067 Decision 3 — with --expect-workflow-id, a file whose workflow_id',
      '    differs on the locked read is refused and nothing is written.',
      '    ADR-0067 Decision 4, item 5 — --expect-dispatch=<json> is the dispatch the',
      '    engineer workflow records (engineer state.mjs dispatch-selection: macro,',
      '    subtask, branch, and verb, profile, topic when recorded); a subtask that no',
      '    longer matches it on the locked read is refused (dispatch-changed), nothing',
      '    written. subtask-update takes it too.',
      '',
      '  resolve-landing --repo-root <path> --workflow-path <path> --subtask-id <id>',
      '                  [--integration-branch <branch>] [--commit <sha>] [--pr <number>]',
      '                  [--engineer-workflow-id <id>]',
      '    ADR-0062 — the merge commit that landed the subtask: the merged pull request',
      '    whose head is the subtask branch, opened after the engineer workflow was',
      '    dispatched, based on the integration branch (default: the macro baseline',
      '    branch), its merge commit reachable from refs/remotes/origin/<branch>.',
      '    --commit must equal that merge commit; without a working gh it is',
      '    verified by ancestry only. JSON {ok, commit, pr_url, pr_number,',
      '    verification, integration_ref} or {ok: false, reason, detail} (exit 1).',
      '',
      '  subtask-readiness --workflow-path <path> --subtask-id <id>',
      '    ADR-0062 §Decision 5 — the same readiness object for one subtask',
      '    (the explicit-id path of /orchestrator:next). Exit 1 on unknown id.',
      '',
      '  lane-advice --workflow-path <macro> --repo-root <checkout> [--format line]',
      '    ADR-0067 Decision 8, item 2 — read-only: whether running the macro\'s',
      '    subtasks two at a time shortens it (a simulation from blocked_by, each',
      '    subtask one step), as JSON; with --format line, the `- lane_advice:` line',
      '    /orchestrator:plan and /orchestrator:approve show, or nothing. Its command',
      '    names the macro, and is given only with shared creation on and the macro',
      '    in a home of the default state root; otherwise the line names the cutover.',
      '',
      '  worktree-proposal --workflow-path <macro> --repo-root <checkout> --subtask-id <id>',
      '                    [--host claude|codex] [--format text]',
      '    ADR-0067 Decision 8, item 3 — read-only: the git worktree add command',
      '    /orchestrator:next proposes first when a dirty tree stops its dispatch,',
      '    from a fixed template (runtime:worktree\'s path rule), as JSON; with',
      '    --format text, the lines the runbook prints. Proposed only when the macro',
      '    lies in a home of the default state root, which a new worktree reads.',
      '',
      '  create --repo-root <path> --verb plan --host claude|codex',
      '         --git-baseline-branch <name> --git-baseline-head <sha>',
      '         [--status-digest <hex>] [--original-request <text>]',
      '         [--current-phase <label>] [--next-action <text>]',
      '         [--body-title <title>]',
      '    Bootstrap a new orchestrator macro workflow for the verb.',
      '',
      '  append --workflow-path <path> --host <host>',
      '         [--phase-label <text>] [--phase-note <text>]',
      '         [--current-phase <label>] [--next-action <text>]',
      '         [--event created|updated|snapshot|resumed|checkpointed] [--require-open]',
      '         [--run-id <run id>]',
      '    Append a phase note to an existing workflow. Default event=resumed.',
      '    --require-open refuses, under the write lock, a macro whose terminal_marker',
      '    is set (ADR-0062 §Decision 4). --run-id keys the append to a run (C132):',
      '    when phase_note_run_ids already lists it, nothing is written and stderr',
      '    says so (exit 0); otherwise the same locked write adds it (the latest 64',
      '    are kept). It needs a non-blank --phase-note.',
      '',
      '  snapshot --workflow-path <path> --host <host> --trigger pre-compact|stop',
      '           [--status-digest <hex>]',
      '    Update last_snapshot + append host_history snapshot entry. Used by hooks.',
      '',
      '  checkpoint-set --workflow-path <path> --host claude|codex --summary <text>',
      '    Set latest_checkpoint and append host_history checkpointed.',
      '    Used by /orchestrator:checkpoint and $orchestrator:checkpoint.',
      '',
      '  read --workflow-path <path>',
      '    Print the parsed frontmatter as JSON on stdout.',
      '',
      '  ensemble-pending --workflow-path <path> --phase <name>',
      '                   --ensemble-type <name> --run-id <id> [--started-at <iso>]',
      '    Record a pending ensemble dispatch. Idempotent on run-id.',
      '',
      '  ensemble-commit --workflow-path <path> --run-id <id> --phase <name>',
      '                  --ensemble-type <name> --verdict <text> --summary <text>',
      '                  [--completed-at <iso>] [--codex-session-id <id>]',
      '                  [--cap <n>]',
      '    Three-step atomic commit: pop pending → append result → prune.',
      '',
      '  plan-set --workflow-path <path> --host claude|codex',
      '           --subtasks-json-file <path>',
      '           [--decision <text>] [--architecture <text>]',
      '           [--event updated|resumed] [--verdict pass|concerns|conflict [--run-id <run id>]]',
      '           [--correct (--reason-file <path> | --reason <text>)]',
      '    ADR-0018 §sub-1 + ADR-0019 §2 — atomic write of plan.{decision?, architecture?, subtasks[]}.',
      '    ADR-0062: refused on a terminal macro; runs the unblock pass; never',
      '    auto-terminals (an all-terminal revision prints a /orchestrator:finalize',
      '    hint on stderr); a completed subtask is carried unchanged (omitted',
      '    provenance carried forward) unless --correct with a reason.',
      '    ADR-0063 D6: every plan-set returns the plan to pending approval,',
      '    revoking an earlier approval. --verdict pass|concerns|conflict is the',
      '    plan\'s Plan-verify verdict: conflict opens awaiting_owner_gate=plan-conflict',
      '    in the same write; otherwise (or without --verdict) plan-approval.',
      '    ADR-0067 Decision 8: --run-id (with --verdict conflict) is the Plan-verify',
      '    run plan-conflict records; every live consensus task file of the macro is',
      '    retired (renamed <id>.<run>.resolved.md) before the write.',
      '    --subtasks-json-file points at a UTF-8 JSON file whose top-level value',
      '    is the subtasks array. Schema 1.1 subtask shape:',
      '      {id, verb, branch, blocked_by[], status,                      (REQUIRED)',
      '       label?, profile?, topic?,                                    (optional 1.1)',
      '       engineer_workflow_id?, commit?, pr_url?, closed_at?}         (optional, post-dispatch)',
      '    verb ∈ {investigate, frame, decide, compose, critique, refine}',
      '    status ∈ {pending, blocked, in_progress, completed, deferred, abandoned}',
      '    branch must pass git ref-format (ADR-0019 §1).',
      '    Note: 1.0 legacy files are READ-only — mutations refused with diagnostic.',
      '',
      '  subtask-update --workflow-path <path> --host claude|codex',
      '                 --subtask-id <id>',
      '                 [--status <status>] [--engineer-workflow-id <id>]',
      '                 [--commit <sha>] [--pr-url <url>] [--closed-at <iso>]',
      '                 [--event updated|resumed] [--expect-branch <branch>]',
      '                 [--expect-revision <n> --expect-digest <sha256>]',
      '                 [--expect-verb <verb>] [--expect-profile <profile>]',
      '                 [--expect-topic <topic>] [--expect-dispatch <json> | --waive-dispatch]',
      '                 [--waive-told] [--accept-landed-change]',
      '                 [--correct] [--reason-file <path>|- | --reason <text>]',
      '    ADR-0019 PR-C0 — atomic single-subtask mutation. Updates one',
      '    plan.subtasks[i] entry by id without rewriting the whole plan.',
      '    At least one mutable field must be supplied. Immutable fields',
      '    (id / verb / branch / blocked_by / profile / topic / label) are rejected;',
      '    use plan-set for full re-planning.',
      '    Side effects (atomic): unblock pass (§4 step 6) + auto-terminal pass',
      '    (§4 step 7 — sets terminal_marker + current_phase when all subtasks',
      '    are terminal). Prints JSON {workflowPath, updatedSubtask, autoTerminal}.',
      '    Status guard: deferred/abandoned are rejected — those terminal-partial',
      '    states are owned by /orchestrator:finalize and /orchestrator:abort',
      '    (via bulk-subtask-status + set-terminal below).',
      '    ADR-0062 §Decision 3: a recorded commit / pr_url is never replaced',
      '    and a recorded closed_at is kept unless --correct (reason required);',
      '    a call that changes nothing writes nothing ({skipped, noop: true});',
      '    --expect-branch refuses the write if the subtask branch changed;',
      '    --expect-verb, --expect-profile and --expect-topic likewise (an empty',
      '    profile or topic expects none; trailing newlines are not compared).',
      '    Pass a topic as --expect-topic=<topic>, so one starting with -- is',
      '    not read as a flag. --expect-dispatch=<json> is the dispatch an engineer',
      '    workflow records (see subtask-engineer-terminal, owner-dispatch); each',
      '    expectation given is compared on its own. --waive-dispatch (reason',
      '    required, with --engineer-workflow-id) writes without that comparison when',
      '    the record cannot be read; the macro body records the waiver and the reason.',
      '    A re-attach (--status in_progress) or a completion binds its child only',
      '    while the macro\'s record of rebindings vouches for what it was told',
      '    (ADR-0068 Decision 8, item 4). --waive-told (reason required, with',
      '    --status completed and --engineer-workflow-id) completes an archived child',
      '    it cannot vouch for; the macro body records the waiver and the reason.',
      '    --accept-landed-change (reason required, with --status completed and',
      '    --commit) is done\'s record that the owner accepts a landing that differs',
      '    from what was reviewed (ADR-0069 Decision 3). It and both waivers are the',
      '    owner\'s: each is refused when AGENTIC_AUTOPILOT names an autopilot run.',
      '',
      '  bulk-subtask-status --workflow-path <path> --host claude|codex',
      '                      --from-statuses <csv> --to-status deferred|abandoned',
      '                      [--event updated|resumed]',
      '    ADR-0019 PR-E §5 step 1 — atomic bulk subtask status transition.',
      '    Domain-constrained: fromStatuses must be subset of',
      '    {pending, blocked, in_progress}; toStatus must be one of',
      '    {deferred, abandoned}. Used by /orchestrator:finalize (deferred)',
      '    and /orchestrator:abort (abandoned) before the child-detach pass.',
      '    Prints JSON {workflowPath, transitionedIds[]}.',
      '',
      '  set-terminal --workflow-path <path> --host claude|codex',
      '               --terminal-phase commit-complete|finalized|aborted',
      '               [--terminal-marker true|false] [--next-action <text>]',
      '               [--event updated|resumed]',
      '               [--expect-revision <n> --expect-digest <sha256>]',
      '  close-result-check --repo-root <checkout> --macro-id <id> --subtask-id <id> [--engineer-workflow-id <id>]',
      '              --result-file <close result> --reason-out <file>',
      "    ADR-0074 Decision 5, item 3 — done --no-commit's carried reason: the close",
      "    result a persona's no-change close printed, bound to the subtask's archived",
      '    owner and the rationale that file records. Writes the reason to --reason-out;',
      '    exit 3 refused (the reason on stderr), 1 an error.',
      '',
      '  subtask-basis --workflow-path <path> --subtask-id <id>',
      '    W1a — read-only: the macro\'s revision and publication digest, owner gate,',
      '    terminal marker, pending runs and the subtask\'s status and owner, as a',
      '    persona\'s close-done check reads them before the macro\'s done.',
      '  basis-check --workflow-path <path> --expect-revision <n> --expect-digest <sha256>',
      "    ADR-0074 Decision 5, item 2 — a continued transition's first write",
      '    (subtask-update, set-terminal; basis-check, read-only, for next after its',
      '    admission join) compares the revision and publication digest its check',
      '    read, under the lock; moved is refused with nothing written (exit 11,',
      '    {"refused": "basis-moved", ...} on standard output); held, the result',
      '    carries "basis_checked": true.',
      '    ADR-0019 PR-E §5 step 3 — atomic terminal-marker + current_phase',
      '    write. Default --terminal-marker=true. Used after the child-detach',
      '    pass to mark the macro plan terminal so the next host Stop hook can',
      '    auto-archive the workflow file.',
      '',
      '  archive --workflow-path <path> --host claude|codex --repo-root <path>',
      '    ADR-0019 PR-E §5 — move macro workflow file from workflows/ to',
      '    archive/. Collision-safe (timestamp-suffix). Idempotent if source is',
      '    already absent. Engineer-pattern mirror.',
      '',
      '  continue-claim --op take|release|open|abandon|status --workflow-path <path> --host claude|codex --repo-root <checkout>',
      '    [--transition <token> --expect-revision <n> --expect-digest <sha256>] [--claim-id <id>] [--outcome done|stopped|abandoned]',
      "    ADR-0074 Decision 4, item 3 — the continued-step budget and its claim on",
      "    a macro, as the persona's continue-claim takes it on a workflow. Prints",
      '    the answer as JSON. Exit 0 when the step goes on, 2 at a stop (held,',
      '    budget reached, chain stopped, basis moved, reconcile first, a release',
      '    that ended no step done, off ...).',
      '',
      '  continue-check --workflow-path <path> --host claude|codex --repo-root <checkout>',
      '              --boundary macro-plan|macro-approve|macro-next|macro-done',
      '              [--subtask-id <id>] [--advice-file <json: backgroundTask, needsConversation, checkout>]',
      '              [--format json|text]',
      "    ADR-0074 Decision 5 — the macro's continue check, writing nothing. The",
      "    orchestrator's chain does not continue in this release: the answer is a",
      '    stop with its reason (autopilot, level-off, unreadable, owner-gate,',
      '    peer-run-pending, end-of-deliverable, orchestrator-no-continue), and its',
      "    resume_command and session_advice are the proposal's: the command the",
      "    macro's state calls for (--subtask-id names the subtask the command just",
      '    acted on). Prints one JSON object;',
      '    exit 2 at a stop, 1 on an error (no JSON).',
      '',
      '  resolve-workflow --repo-root <checkout> (--workflow-id <macro id> | --workflow-id-file <path>)',
      '    Print the macro file <id>.md found in the orchestrator workflows homes',
      "    of the checkout's read set (ADR-0067 Decision 4, item 2). Exit 3 when",
      '    none holds it; exit 1 on an error (two files hold it, a root cannot be',
      '    read, or the id is no macro id). --workflow-id-file reads the id from a',
      '    file, as the text files below are read (C134(a)).',
      '',
      '  command-args --command next|done|abort|finalize|approve|resume --args-file <path>',
      "    Read a command's argument text from an ADR-0059 args file",
      '    ({"agentic_args": 1, "text": "…"}; the reader removes a file the runbook\'s',
      '    mktemp -d step made) and print its fields as one JSON object, every field',
      "    present ('' or false when not given): next subtask_id, workflow_id; done",
      '    subtask_id, pr, commit, correct, no_commit, waive_dispatch, workflow_id,',
      '    integration_branch, reason; abort, finalize and approve workflow_id;',
      '    resume mode (resume|archive), workflow_id. Grammar: scripts/lib/',
      '    command-args.mjs. Exit 1 on a file or text it refuses, naming why.',
      '',
      '  admission join --macro <id> --checkout <path> --command next|done|finalize|abort|resume',
      '                 --host claude|codex [--session-id <id>]',
      '  admission check --macro <id> --checkout <path> --admission <admission id>',
      '  admission release --macro <id> --checkout <path> --admission <admission id>',
      '    ADR-0067 Decision 4, item 5: an interactive command takes part in the',
      "    locks an autopilot run takes. join writes one entry under a new id in",
      "    the macro lock (and, for next, the checkout's worktree lock first),",
      '    prints the id and proceeds only when no other live entry is there; exit 1',
      "    names the holder. A worker of the run holding them passes with no entry",
      "    (it prints an empty id). check: exit 1 when any entry of the id is gone.",
      '    release removes them (an owner may release a gone session the same way).',
      '',
      '  scan-roots --repo-root <checkout>',
      "    Print the repository-wide scan set as a JSON array: the checkout's read",
      "    set, then every other worktree's toplevel (ADR-0067 Decision 1(b)). Exit 1",
      '    when git cannot list the worktrees.',
      '',
      '  owner-dispatch --repo-root <checkout> --macro-id <id> --workflow-path <macro>',
      '                 --subtask-id <id> --host claude|codex [--engineer-workflow-id <owner>]',
      "    ADR-0067 Decision 4, item 5 — /orchestrator:done's owner and the dispatch",
      '    it records, from the engineer workflow files in every root of the repository',
      '    (their frontmatter values parsed, never matched as text). With the recorded',
      '    owner: its file that claims the subtask. Without: the one claimant. Exit 0,',
      '    JSON {engineer_workflow_id, dispatch, path} (dispatch is --expect-dispatch\'s',
      '    JSON); exit 3 when the recorded owner has no file left (done may then',
      '    --waive-dispatch); exit 1 otherwise: no claimant, more than one (each with a',
      '    binding line that carries its dispatch), an owner dispatched for something',
      '    else, or an entry that cannot be read. The path goes only into those lines.',
      '',
      '  active-child --repo-root <checkout> --macro-id <id> --subtask-id <id>',
      '    The path of an active engineer workflow claiming the subtask, or nothing',
      '    (same reading as owner-dispatch). Exit 1 when an entry cannot be read.',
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
      '  cutover --repo-root <main checkout> --plan | --move | --verify',
      '    The operator cutover (ADR-0067 Decision 4, item 4, steps 3, 4 and 6;',
      "    docs/runbooks/state-root-cutover.md). --plan (read-only) prints the set: each",
      "    macro in a linked worktree's own home, every engineer workflow there of a",
      '    macro moved or under the default state root, and their peer-run ledgers,',
      '    with every refusal. --move writes the manifest under',
      '    .agentic-plugins/runs/cutover/ first, then renames each pair under the',
      '    writers\' locks; a rerun continues an interrupted move, and otherwise plans',
      '    again. --verify checks the result after shared-creation --enable. Exit 1',
      '    on a refusal or a failed check.',
      '',
      '  cutover --repo-root <main checkout> --rollback --plan | --move',
      '    The rollback, until lanes first run (ADR-0067 Decision 4, item 4,',
      '    Rollback). --plan (read-only) finds each record under the default state',
      "    root and where it goes back: a moved record to the checkout the cutover's",
      "    manifests name, one created after the switch in a linked worktree to that",
      '    checkout (its repo_root); the rest stay. --move writes its own manifest,',
      '    turns shared creation off and moves; a rerun continues it.',
      '',
      'Text files (ADR-0059 amendment (j)): --original-request, --next-action,',
      '--phase-note, --summary, --decision, --architecture and --workflow-id each',
      'have a --<name>-file <path> twin (also --<name>-file=<path>), read as UTF-8 with one',
      'trailing newline removed (an empty value, a NUL byte and standard input are',
      'refused; the file is kept). Pass one form or the other. A runbook passes text',
      'an agent wrote this way, never on a command line; the inline form is for',
      'programs.',
      '',
      'Verbs: plan (orchestrator MVP).',
      'Hosts: claude, codex.',
      '',
    ].join('\n'),
  );
}

// The engineer plugin a delivery writes with: --engineer-root, else the one
// /orchestrator:next would dispatch to (discover-engineer.mjs), else none
// (the note stays pending, and the result says why).
async function cliEngineerRoot(flags) {
  if (flags['engineer-root']) return flags['engineer-root'];
  try {
    const { discoverEngineerPluginRoot } = await import('./discover-engineer.mjs');
    return await discoverEngineerPluginRoot({ stderr: { write() {} } });
  } catch {
    return null;
  }
}

function cliReportDeliveries(results, host) {
  const prefix = host === 'codex' ? '$' : '/';
  for (const r of results) {
    if (r.status === 'delivered' || r.status === 'acknowledged') {
      process.stderr.write(`✓ told ${r.child} (${r.subtask}) the change: delivery ${r.delivery_id} ${r.status}\n`);
    } else {
      process.stderr.write(
        `⚠ ${r.child} (${r.subtask}) is not told yet, delivery ${r.delivery_id} ${r.status}: ${r.detail}. Its work is ` +
          `not bound to the new words until it is (a run tells it at its next boundary; state.mjs rebind-deliver, or ${prefix}orchestrator:approve again).\n`,
      );
    }
  }
}

async function cliMain(argv) {
  const [subcommand, ...args] = argv;
  if (!subcommand || subcommand === '-h' || subcommand === '--help') {
    cliPrintHelp();
    return 0;
  }
  // `admission <join|check|release>` takes its action as a word.
  const action = subcommand === 'admission' && args.length > 0 && !args[0].startsWith('--') ? args[0] : undefined;
  const rest = action === undefined ? args : args.slice(1);

  let flags;
  try {
    // ADR-0059 Decision 9 — a tmpdir subcommand refuses a flag it does not
    // take, a repeated one (the parser keeps the last) and an empty --name=,
    // on the raw words: before the parser, and before a text file is read.
    const tmpdirProblem = tmpdirArgProblem(subcommand, rest);
    if (tmpdirProblem !== null) throw new Error(tmpdirProblem);
    flags = cliParseFlags(rest);
  } catch (err) {
    process.stderr.write(`state.mjs: ${err.message}\n`);
    return 2;
  }
  if (action !== undefined) flags['admission-action'] = action;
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
        const path =
          'branch' in flags
            ? await findActiveWorkflowByBranch(flags['repo-root'], flags.branch)
            : await findActiveWorkflow(flags['repo-root']);
        if (path) process.stdout.write(`${path}\n`);
        return 0;
      }

      case 'find-macro': {
        // ADR-0019 §1 lines 187-213 — branch-agnostic macro lookup
        // used by /orchestrator:next + /orchestrator:done after the
        // user has switched to a subtask branch.
        cliRequire(flags, ['repo-root', 'subtask-branch']);
        const path = await findMacroBySubtaskBranch(
          flags['repo-root'],
          flags['subtask-branch'],
        );
        if (path) process.stdout.write(`${path}\n`);
        return 0;
      }

      // ADR-0067 Decision 4, item 2 — the runbooks' `--workflow=<id>`
      // resolver: the macro file in the checkout's read set; exit 1 when no
      // root holds it, an error when two files do.
      case 'resolve-workflow': {
        cliRequire(flags, ['repo-root', 'workflow-id']);
        const path = await resolveMacroById(flags['repo-root'], flags['workflow-id']);
        if (!path) {
          process.stderr.write(
            `state.mjs: no macro ${JSON.stringify(flags['workflow-id'])} in the orchestrator workflows homes ` +
              `of the read set of ${flags['repo-root']}\n`,
          );
          // 3, not 1: the autopilot observer then looks in the archive, which
          // it must not do when the lookup failed (exit 1).
          return 3;
        }
        process.stdout.write(`${path}\n`);
        return 0;
      }

      // C134(a) — a command's argument text from an args file, parsed by its
      // grammar (scripts/lib/command-args.mjs) and printed as JSON, which the
      // runbook keeps: the codec removes the args file it read.
      case 'command-args': {
        cliRequire(flags, ['command', 'args-file']);
        const fields = readCommandArguments(flags.command, flags['args-file']);
        process.stdout.write(`${JSON.stringify(fields)}\n`);
        return 0;
      }

      // ADR-0067 Decision 4, item 5 — the interactive commands' admission
      // entries in the locks a run takes (scripts/lib/run-locks.mjs).
      case 'admission': {
        const admissionAction = flags['admission-action'];
        cliRequire(flags, ['macro', 'checkout']);
        if (admissionAction === 'join') {
          cliRequire(flags, ['command', 'host']);
          let joined;
          try {
            joined = await joinAdmission({
              command: flags.command, checkout: flags.checkout, macroId: flags.macro,
              host: flags.host, sessionId: flags['session-id'] || null,
            });
          } catch (err) {
            if (!(err instanceof LockHeldError)) throw err;
            process.stderr.write(`state.mjs admission join: refused: ${err.message}\n`);
            return 1;
          }
          process.stderr.write(joined.admissionId === ''
            ? `admitted as a worker of the holding run ${joined.workerOf}\n`
            : `admitted: ${joined.admissionId} (${joined.locks.join(', ')})\n`);
          process.stdout.write(`${joined.admissionId}\n`);
          return 0;
        }
        if (admissionAction === 'check' || admissionAction === 'release') cliRequire(flags, ['admission']);
        if (admissionAction === 'check') {
          const checked = await checkAdmission({ checkout: flags.checkout, macroId: flags.macro, admissionId: flags.admission });
          if (checked.ok) return 0;
          process.stderr.write(
            `state.mjs admission check: ${checked.why}. Stop before acting: another session or run may hold ` +
              'the checkout or the macro now.\n',
          );
          return 1;
        }
        if (admissionAction === 'release') {
          // ADR-0068 Decision 8, item 4 — a delivery's writer the admission
          // started (fencedAppend) may still append a note: its entry stays.
          const writer = await admissionWriterAlive({ checkout: flags.checkout, macroId: flags.macro, admissionId: flags.admission });
          if (writer) {
            process.stderr.write(
              `state.mjs admission release: refused: the writer of an instruction note this admission started ` +
                `(process group ${writer.pgid ?? writer.pid}) is still running, and may still append it to a child ` +
                '(ADR-0068 Decision 8, item 4). Wait for it to end, or stop it, then release again.\n',
            );
            return 1;
          }
          let removed;
          try {
            removed = releaseAdmission({ checkout: flags.checkout, macroId: flags.macro, admissionId: flags.admission });
          } catch (err) {
            // ADR-0068 Decision 2, item 4 — a hold's fence is the hold's own
            // commands' to remove.
            if (!(err instanceof AdmissionError) || err.code !== 'fence') throw err;
            process.stderr.write(`state.mjs admission release: refused: ${err.message}\n`);
            return 1;
          }
          process.stderr.write(`released ${removed.length} admission entr${removed.length === 1 ? 'y' : 'ies'}\n`);
          return 0;
        }
        throw new Error(`admission takes join, check or release (got ${JSON.stringify(admissionAction ?? '')})`);
      }

      // ADR-0067 Decision 1(b) — the repository-wide scan set the runbooks'
      // engineer scans read: the read set, then every other worktree's
      // toplevel, each directory once, as a JSON array. Fails (exit 1) when
      // the worktrees cannot be listed: a scan that skipped one could miss a
      // child.
      // ADR-0068 Decision 2, item 9 — this orchestrator honours holds: the
      // token a run records in run.json, printed for whoever checks it.
      case 'hold-capability': {
        process.stdout.write(`${JSON.stringify({ capability: HOLDS_CAPABILITY, protocol: HOLDS_PROTOCOL })}\n`);
        return 0;
      }

      // ADR-0068 Decision 2, item 5 — /orchestrator:next never dispatches a
      // held subtask by hand. `hold-gate` (Phase 1, read-only) refuses, exit
      // 1 with the reason and its exit on stderr, a subtask whose hold applies
      // or cannot be read, whose release no run has compared or was rejected,
      // or whose lane has a persona operation open, and, the holds on, an
      // engineer that is not hold-aware; it prints nothing for a macro whose
      // holds are not on. `dispatch-mark-publish` (Phase 3b, under the
      // admission) judges it again under the holds lock and publishes the
      // dispatch's mark (none for `--reattach true`), first writing
      // {"active", "operation_id", "reattach"} to `--mark-file`, which the
      // later two read; `dispatch-mark-check` (Phase 4, before the
      // engineer) judges it once more beside the mark; `dispatch-mark-withdraw`
      // (every exit after the publication) removes a mark no child carries.
      case 'hold-gate':
      case 'dispatch-mark-publish':
      case 'dispatch-mark-check':
      case 'dispatch-mark-withdraw': {
        cliRequire(flags, ['workflow-path', 'subtask-id', 'branch', 'checkout']);
        // ADR-0059 Decision 10, item 2 — the withdrawal's disposition as one
        // JSON line on stdout, opt-in, so a block that reads it can tell each
        // apart; without the flag the output is as before. Judged before
        // anything is read.
        if (subcommand === 'dispatch-mark-withdraw' && flags.format !== undefined && flags.format !== 'json') {
          throw new Error(`--format takes json (got ${JSON.stringify(flags.format)})`);
        }
        // A check takes its earlier pass away before it judges anything, and
        // before any discovery that can fail (the state root, the
        // repository's worktrees), and writes it back only when it passes: a
        // refusal, or an error (a mark file that cannot be read, a worktree
        // list that cannot be read), leaves no pass for Phase 5 to record. A
        // publication takes away a check no mark of its own passed.
        const checkedFile = `${flags['mark-file'] ?? ''}.checked`;
        let earlierText = null;
        if (subcommand === 'dispatch-mark-check' && flags['mark-file']) {
          try { earlierText = readFileSync(checkedFile, 'utf8'); } catch { /* no pass yet */ }
        }
        if ((subcommand === 'dispatch-mark-check' || subcommand === 'dispatch-mark-publish') && flags['mark-file']) {
          rmSync(checkedFile, { force: true });
        }
        const macroPath = flags['workflow-path'];
        const stateRoot = workflowStateRoot(macroPath);
        if (stateRoot === null) throw new Error(`${macroPath} is under no state home, so its holds cannot be read`);
        const mainRoot = mainWorktreeRoot(stateRoot);
        const macroId = basename(macroPath, '.md');
        // A plan id that is no hold key is judged as a macro whose holds are
        // off: no hold is kept for it (hold-ops.mjs handDispatchRefusal).
        const subtaskId = flags['subtask-id'];
        const branch = flags.branch;
        const stateRoots = [...new Set([mainRoot, ...repositoryRoots(flags.checkout)])];
        const refuse = (why) => {
          const after = subcommand === 'dispatch-mark-check' ? 'Nothing was dispatched.' : 'Nothing was switched or written.';
          process.stderr.write(`✗ Subtask ${subtaskId} is not dispatched by hand: ${why} (ADR-0068 Decision 2, item 5). ${after}\n`);
          return 1;
        };
        let mark = null;
        if (subcommand === 'dispatch-mark-check' || subcommand === 'dispatch-mark-withdraw') {
          cliRequire(flags, ['mark-file']);
          try {
            mark = JSON.parse(readFileSync(flags['mark-file'], 'utf8'));
          } catch (err) {
            throw new Error(`the dispatch mark file ${flags['mark-file']} cannot be read (${err.code ?? err.message})`);
          }
          const id = mark?.operation_id;
          if (mark === null || typeof mark !== 'object' || typeof mark.active !== 'boolean' || typeof mark.reattach !== 'boolean'
            || (id !== null && !OPERATION_ID_RE.test(String(id)))) {
            throw new Error(`the dispatch mark file ${flags['mark-file']} is not one dispatch-mark-publish wrote`);
          }
        }
        if (subcommand === 'dispatch-mark-withdraw') {
          // A mark file that names no operation id: nothing was published.
          const w = mark.operation_id === null
            ? { state: 'unpublished' }
            : await withdrawDispatchMark({ mainRoot, macroId, subtaskId, branch, stateRoots, operationId: mark.operation_id });
          const id = mark.operation_id;
          process.stderr.write({
            withdrawn: `withdrew the dispatch mark ${id} of subtask ${subtaskId}\n`,
            carried: `the dispatch mark ${id} of subtask ${subtaskId} is its engineer's operation now\n`,
            gone: '',
            unpublished: '',
            unknown: `the dispatch mark ${id} of subtask ${subtaskId} is kept: ${w.error}, and it may carry the mark\n`,
            unreadable: `the dispatch mark ${id} of subtask ${subtaskId} is kept: ${w.error}\n`,
          }[w.state]);
          if (flags.format === 'json') {
            const out = { disposition: w.state, operation_id: id, subtask_id: subtaskId, ...(w.error !== undefined ? { error: w.error } : {}) };
            process.stdout.write(`${JSON.stringify(out)}\n`);
          }
          return 0;
        }
        if (subcommand === 'dispatch-mark-publish') {
          // The mark file is written before the record is published, so every
          // exit after it has the id to withdraw.
          cliRequire(flags, ['mark-file']);
          const reattach = flags.reattach === 'true';
          // A check this mark did not pass is no check of it: taken away
          // above, before any discovery.
          try {
            await publishDispatchMark({
              mainRoot, macroId, subtaskId, branch, stateRoots, host: flags.host || null, mark: !reattach,
              keep: (m) => writeFileSync(flags['mark-file'], `${JSON.stringify({ active: m.active, operation_id: m.operationId, reattach })}\n`),
            });
          } catch (err) {
            if (err instanceof HoldRefusal) return refuse(err.message);
            throw err;
          }
          return 0;
        }
        // Phase 4's check passed: Phase 5 records the dispatch only then. The
        // first pass keeps the operation ids the subtask's children carried
        // then (`seen`): one begun since is the engineer's.
        let earlier = null;
        if (mark !== null && earlierText !== null) {
          try {
            const c = JSON.parse(earlierText);
            if (c && c.operation_id === mark.operation_id && Array.isArray(c.seen)) earlier = c;
          } catch { /* no pass of this mark */ }
        }
        const passed = () => {
          if (mark !== null) {
            const seen = earlier?.seen ?? (isSafeSubtaskId(subtaskId) ? childOperationIds({ macroId, subtaskId, branch, stateRoots }) : []);
            writeFileSync(checkedFile, `${JSON.stringify({ operation_id: mark.operation_id, seen })}\n`);
          }
          return 0;
        };
        const check = subcommand === 'dispatch-mark-check';
        // The prelude runs again before each engineer block: once a check
        // passed and the engineer holds the lane (its operation on the child:
        // the mark's id, or, with no mark, one begun since that pass), the
        // dispatch's check is done, and a hold set since waits for that
        // operation. That holds for a dispatch whose holds were off at the
        // switch too: its engineer's operation is open before the hold.
        if (check && earlier !== null && dispatchHandedOver({ mainRoot, macroId, subtaskId, branch, stateRoots, operationId: mark.operation_id, seen: earlier.seen })) {
          return passed();
        }
        if (check && mark.operation_id !== null) {
          const problem = markProblem({ mainRoot, macroId, subtaskId, operationId: mark.operation_id });
          if (problem) return refuse(`${problem}, so the engineer's bootstrap has no record to continue; run /orchestrator:next again`);
        }
        const gate = handDispatchRefusal({ mainRoot, macroId, subtaskId, branch, stateRoots, ownOperationId: mark?.operation_id ?? null });
        if (!gate.active) return passed();
        if (mark !== null && mark.active === false && !mark.reattach) {
          return refuse(`the holds of ${macroId} turned on after the dispatch judged them off, so it carries no mark a hold would wait for; run /orchestrator:next again`);
        }
        if (gate.why) return refuse(gate.why);
        if (flags['engineer-root']) {
          const problem = engineerHoldProblem(flags['engineer-root']);
          if (problem) {
            return refuse(`the holds of ${macroId} are on, and ${problem}: an engineer that is not hold-aware writes terminal and leaves no operation ` +
              `a hold would see; install the engineer release with ${HOLD_PERSONA_CAPABILITY}`);
          }
        }
        return passed();
      }

      // ADR-0068 Decision 2, item 8 — `holds-retire` retires what a done or a
      // macro's end left waiting: `--subtask-id` a completed subtask's records
      // (done's no-op path runs it), `--macro-end true` the holds directory of
      // a macro whose terminal write is made (abort and finalize run it after
      // theirs); with neither, it orphans the holds the plan no longer matches
      // and retires every completed subtask's records. What waits is said on
      // stderr; exit 0. `holds-preflight` is abort's and finalize's check
      // before their first bulk status write: exit 1, naming each, while a
      // persona operation is open in a lane or a lane is busy, the holds
      // cannot be read, or (the holds on) the engineer is not hold-aware; it
      // prints nothing for a macro whose holds are off.
      case 'holds-retire':
      case 'holds-preflight': {
        cliRequire(flags, ['workflow-path']);
        const macroPath = flags['workflow-path'];
        const ctx = holdsContext(macroPath);
        if (ctx === null) throw new Error(`${macroPath} is under no state home, so its holds cannot be read`);
        const { frontmatter } = await readWorkflow(macroPath);
        const subtasks = Array.isArray(frontmatter.plan?.subtasks) ? frontmatter.plan.subtasks : [];
        const archived = basename(dirname(macroPath)) === 'archive';
        if (subcommand === 'holds-preflight') {
          // The close's own worker, under an autopilot run, is the caller: its
          // lock entry names no lane, and would make every lane busy (as
          // retirement's exceptRun, retireCompletedHolds).
          const r = await closeRefusals({ mainRoot: ctx.mainRoot, macroId: ctx.macroId, subtasks, stateRoots: ctx.stateRoots, exceptRun: process.env.AGENTIC_AUTOPILOT || null });
          if (!r.active) return 0;
          const why = [...r.why];
          if (why.length === 0) {
            const problem = flags['engineer-root'] ? engineerHoldProblem(flags['engineer-root']) : 'no engineer plugin was found to check';
            if (problem) why.push(`the holds of ${ctx.macroId} are on, and ${problem}: the children's archive must be hold-aware; install the engineer release with ${HOLD_PERSONA_CAPABILITY}`);
          }
          if (why.length === 0) return 0;
          process.stderr.write(`✗ ${ctx.macroId} is not closed while its lanes may still be written (ADR-0068 Decision 2, item 8):\n${why.map((w) => `  - ${w}\n`).join('')}  Nothing was written.\n`);
          return 1;
        }
        const ended = archived || frontmatter.terminal_marker === true;
        if (flags['subtask-id'] !== undefined) {
          const subtaskId = flags['subtask-id'];
          const s = subtasks.find((x) => x?.id === subtaskId);
          if (!s) throw new Error(`subtask ${JSON.stringify(subtaskId)} is not in ${ctx.macroId}'s plan`);
          if (s.status !== 'completed') throw new Error(`subtask ${subtaskId} is ${s.status}: only a completed subtask's hold records retire (ADR-0068 Decision 2, item 8)`);
          await retireCompletedHolds({ macroPath, subtaskId, branch: s.branch ?? null, macroEnded: ended });
          return 0;
        }
        if (flags['macro-end'] === 'true') {
          if (!ended) throw new Error(`${ctx.macroId} has made no terminal write: its holds retire only after it (ADR-0068 Decision 2, item 8)`);
          await retireCompletedHolds({ macroPath, subtaskId: null, macroEnded: true });
          return 0;
        }
        const orphaned = await orphanStale({ ...ctx, planNow: () => planNowOf(macroPath), laneOf: (s) => branchLane(ctx.mainRoot, s.branch) });
        for (const o of orphaned) process.stderr.write(`orphaned the hold ${o.holdId} of subtask ${o.subtaskId}: ${o.why}\n`);
        for (const s of subtasks.filter((x) => x?.status === 'completed')) await retireCompletedHolds({ macroPath, subtaskId: s.id, branch: s.branch ?? null });
        if (ended) await retireCompletedHolds({ macroPath, subtaskId: null, macroEnded: true });
        return 0;
      }

      case 'scan-roots': {
        cliRequire(flags, ['repo-root']);
        process.stdout.write(`${JSON.stringify(repositoryRoots(flags['repo-root']))}\n`);
        return 0;
      }

      // ADR-0074 Decision 5, item 3 (W2) — done --no-commit's carried reason:
      // the close result checked against the subtask's archived owner; the
      // reason is written to --reason-out, never printed. Exit 3: refused.
      case 'close-result-check': {
        cliTmpdirOnly(flags, ['repo-root', 'macro-id', 'subtask-id', 'engineer-workflow-id', 'result-file', 'reason-out']);
        cliRequire(flags, ['repo-root', 'macro-id', 'subtask-id', 'result-file', 'reason-out']);
        let carried;
        try {
          carried = closeResultCheck({
            repoRoot: flags['repo-root'], macroId: flags['macro-id'], subtaskId: flags['subtask-id'],
            owner: flags['engineer-workflow-id'] || null, resultFile: flags['result-file'],
          });
        } catch (err) {
          if (!(err instanceof CloseResultRefusal)) throw err;
          process.stderr.write(`✗ ${err.message}. Type the reason instead (after a lone -- while --close-result stays, or with --close-result dropped), or close the child again.\n`);
          return 3;
        }
        writeFileSync(flags['reason-out'], `Reason carried from the close of ${carried.child} (${carried.archivedTo}): ${carried.reason}`);
        process.stdout.write(`${JSON.stringify({ engineer_workflow_id: carried.child, archived_to: carried.archivedTo })}\n`);
        return 0;
      }

      // ADR-0067 Decision 4, item 5 — /orchestrator:done's owner, and the
      // dispatch it records, which done's write compares (ownerDispatch); the
      // macro path only goes into the binding lines it prints. Exit 0
      // with JSON {engineer_workflow_id, dispatch, path}, dispatch in the form
      // --expect-dispatch takes; exit 3 when the recorded owner has no file left
      // in the repository (only then may done waive the comparison); exit 1,
      // the reason on stderr, otherwise.
      case 'owner-dispatch': {
        cliRequire(flags, ['repo-root', 'macro-id', 'workflow-path', 'subtask-id', 'host']);
        validateHost(flags.host);
        const subtaskId = flags['subtask-id'];
        const macroPath = flags['workflow-path'];
        const macroId = flags['macro-id'];
        const owner = flags['engineer-workflow-id'] || null;
        let found;
        try {
          found = ownerDispatch({ repoRoot: flags['repo-root'], macroId, subtaskId, owner });
        } catch (err) {
          process.stderr.write(
            `✗ Could not scan the engineer workflow homes for ${subtaskId}'s owner: ${err.message}; refusing to guess.\n`,
          );
          return 1;
        }
        if (found.status === 'found') {
          process.stdout.write(`${JSON.stringify({
            engineer_workflow_id: found.claim.id,
            dispatch: JSON.stringify(found.claim.dispatch),
            path: found.claim.paths[0],
          })}\n`);
          return 0;
        }
        if (found.status === 'owner-missing') {
          process.stderr.write(
            `✗ ${subtaskId}'s recorded owner ${owner} has no workflow file left in any engineer home of the repository, ` +
              `so the dispatch it records cannot be read and this completion cannot be compared with it ` +
              `(ADR-0067 Decision 4, item 5). To complete it anyway, rerun with --waive-dispatch and a reason; ` +
              `the macro records both.\n`,
          );
          return 3;
        }
        if (found.status === 'elsewhere') {
          const claims = found.files.map((f) => `parent_workflow=${f.values.parent_workflow ?? '<none>'}, ` +
            `originating_subtask=${f.values.originating_subtask ?? '<none>'} (${f.path})`);
          process.stderr.write(
            `✗ ${subtaskId}'s recorded owner ${owner} was not dispatched for it: its workflow claims ` +
              `${claims.join('; ')}, not parent_workflow=${macroId}, originating_subtask=${subtaskId}.\n`,
          );
          return 1;
        }
        if (found.status === 'none') {
          process.stderr.write(
            `✗ No engineer workflow found with parent_workflow=${macroId} AND originating_subtask=${subtaskId} (active or archived).\n` +
              `  This subtask was likely never dispatched — run ${flags.host === 'codex' ? '$' : '/'}orchestrator:next ${subtaskId} first.\n`,
          );
          return 1;
        }
        // Ambiguous: the operator names the owner with a binding that compares
        // the chosen child's dispatch, as every binding does.
        const script = fileURLToPath(import.meta.url);
        const lines = [`✗ More than one engineer workflow claims ${subtaskId} in ${macroId}:`];
        for (const claim of found.claims) lines.push(`  ${claim.id} (${claim.paths[0]})`);
        lines.push(
          '  Record the owner explicitly first, with the line of the workflow that did the work; it binds',
          `  that workflow only while ${subtaskId} is still the subtask it was dispatched for:`,
        );
        for (const claim of found.claims) {
          lines.push(`    node ${shellWord(script)} subtask-update --workflow-path=${shellWord(macroPath)} ` +
            `--host=${flags.host} --subtask-id=${shellWord(subtaskId)} --engineer-workflow-id=${shellWord(claim.id)} ` +
            `--expect-dispatch=${shellWord(JSON.stringify(claim.dispatch))}`);
        }
        process.stderr.write(`${lines.join('\n')}\n`);
        return 1;
      }

      // ADR-0067 Decision 4, item 5 — an active engineer workflow claiming the
      // subtask (done --no-commit refuses one): its path, or nothing. Exit 1,
      // the reason on stderr, when an entry cannot be read.
      case 'active-child': {
        cliRequire(flags, ['repo-root', 'macro-id', 'subtask-id']);
        const { claims } = subtaskClaims({
          repoRoot: flags['repo-root'], macroId: flags['macro-id'], subtaskId: flags['subtask-id'], activeOnly: true,
        });
        const [active] = claims.values();
        if (active) process.stdout.write(active.paths[0]);
        return 0;
      }

      case 'read-subtask': {
        // ADR-0019 PR-D — emit one plan.subtasks[i] entry as JSON so
        // /orchestrator:next + /orchestrator:done runbook bash blocks can
        // extract fields (verb / branch / status / engineer_workflow_id /
        // commit / closed_at / profile / topic) without inline YAML scan
        // shims. Exit 0 + JSON on stdout; exit 1 + stderr on not-found
        // or on a legacy schema 1.0 file (dispatch requires verb+branch).
        cliRequire(flags, ['workflow-path', 'subtask-id']);
        const text = await readFile(flags['workflow-path'], 'utf8');
        const { frontmatter } = parseWorkflowFile(text);
        if (frontmatter?.schema === '1.0') {
          process.stderr.write(
            `read-subtask: schema 1.0 plan does not carry the required verb/branch fields ` +
              `for /orchestrator:next dispatch — archive this legacy plan and run ` +
              `/orchestrator:plan to generate a fresh schema 1.1 plan (ADR-0019 §2 PR-B).\n`,
          );
          return 1;
        }
        const subtasks = frontmatter?.plan?.subtasks;
        if (!Array.isArray(subtasks)) {
          process.stderr.write(`read-subtask: workflow has no plan.subtasks[]\n`);
          return 1;
        }
        const found = subtasks.find((s) => s && s.id === flags['subtask-id']);
        if (!found) {
          process.stderr.write(
            `read-subtask: subtask id ${JSON.stringify(flags['subtask-id'])} not found in plan.subtasks[]\n`,
          );
          return 1;
        }
        process.stdout.write(`${JSON.stringify(found)}\n`);
        return 0;
      }

      case 'next-ready': {
        // ADR-0019 PR-D + Codex P2 deterministic-selection policy —
        // emit the first subtask that is `pending` AND has all
        // `blocked_by` predecessors `completed`. When no such candidate
        // exists, emit a structured diagnostic JSON `{reason, summary}`
        // distinguishing the three actionable states:
        //   - all_terminal   → all subtasks are completed/deferred/abandoned
        //                      (recommend /orchestrator:finalize)
        //   - in_progress_or_blocked → at least one is in_progress (waiting)
        //                              or blocked (waiting on predecessor)
        //   - empty_plan     → plan.subtasks[] is empty
        // Schema 1.0 legacy plans are rejected here — they lack the
        // verb/branch fields the dispatch path requires.
        cliRequire(flags, ['workflow-path']);
        const text = await readFile(flags['workflow-path'], 'utf8');
        const { frontmatter } = parseWorkflowFile(text);
        if (frontmatter?.schema === '1.0') {
          process.stderr.write(
            `next-ready: schema 1.0 plan does not carry the required verb/branch fields ` +
              `for /orchestrator:next dispatch — archive this legacy plan and run ` +
              `/orchestrator:plan to generate a fresh schema 1.1 plan (ADR-0019 §2 PR-B).\n`,
          );
          return 1;
        }
        const subtasks = Array.isArray(frontmatter?.plan?.subtasks)
          ? frontmatter.plan.subtasks
          : [];
        // ADR-0063 D6 — additive on every shape, so a dispatcher gets
        // readiness and approval from one call and never recomputes the hash.
        const approval = planApprovalState(frontmatter);
        if (subtasks.length === 0) {
          process.stdout.write(`${JSON.stringify({ ready: null, reason: 'empty_plan', approval })}\n`);
          return 0;
        }
        const readiness = subtaskReadiness(subtasks);
        const readyIdx = readiness.findIndex((r) => r.ready);
        if (readyIdx !== -1) {
          process.stdout.write(`${JSON.stringify({ ready: subtasks[readyIdx], approval })}\n`);
          return 0;
        }
        const allTerminal = subtasks.every((s) => TERMINAL_SUBTASK_STATUSES.has(s?.status));
        const summary = {
          total: subtasks.length,
          completed: subtasks.filter((s) => s?.status === 'completed').length,
          in_progress: subtasks.filter((s) => s?.status === 'in_progress').length,
          blocked: subtasks.filter((s) => s?.status === 'blocked').length,
          pending_unready: subtasks.filter((s) => s?.status === 'pending').length,
          deferred: subtasks.filter((s) => s?.status === 'deferred').length,
          abandoned: subtasks.filter((s) => s?.status === 'abandoned').length,
        };
        process.stdout.write(
          `${JSON.stringify({
            ready: null,
            reason: allTerminal ? 'all_terminal' : 'in_progress_or_blocked',
            summary,
            // ADR-0062 §Decision 5 — the facts behind the diagnosis, for the
            // subtasks that are still open.
            readiness: readiness.filter((r) => !TERMINAL_SUBTASK_STATUSES.has(r.status)),
            approval,
          })}\n`,
        );
        return 0;
      }

      case 'plan-hash': {
        // ADR-0063 D6 — what an approval would bind to, for
        // /orchestrator:approve to show before it approves. Read-only.
        cliRequire(flags, ['workflow-path']);
        const { frontmatter } = await readWorkflow(flags['workflow-path']);
        const subtasks = Array.isArray(frontmatter?.plan?.subtasks) ? frontmatter.plan.subtasks : [];
        // ADR-0068 Decision 8, item 2 — what the approval would rebind and
        // tell, and the digest plan-approve --expect-rebind binds it to.
        const view = planRebindView({ workflowPath: flags['workflow-path'], repoRoot: flags['repo-root'] || undefined });
        process.stdout.write(`${JSON.stringify({
          plan_hash: computePlanHash(subtasks),
          subtasks: planHashProjection(subtasks),
          approval: planApprovalState(frontmatter),
          approved_at: frontmatter.plan_approval_approved_at ?? null,
          awaiting_owner_gate: frontmatter.awaiting_owner_gate ?? null,
          awaiting_owner_pointer: frontmatter.awaiting_owner_pointer ?? null,
          rebind_view: { rows: view.rows, carried: view.carried, untouched: view.untouched, unknown: view.unknown },
          rebind_digest: view.digest,
        })}\n`);
        return 0;
      }

      case 'approval-gate': {
        // ADR-0063 D4 rule 3, owner decision D3 — the approval gate of
        // /orchestrator:next. Read-only: the verdict as JSON on stdout, the
        // warning or refusal on stderr, and exit 1 on a refusal.
        cliRequire(flags, ['workflow-path', 'host', 'subtask-json']);
        let selected;
        try {
          selected = JSON.parse(flags['subtask-json']);
        } catch (err) {
          throw new Error(`approval-gate: --subtask-json is not JSON (${err.message})`);
        }
        const { frontmatter } = await readWorkflow(flags['workflow-path']);
        const { lines, ...gate } = planApprovalGate({
          frontmatter, workflowPath: flags['workflow-path'], host: flags.host, selected,
        });
        for (const line of lines) process.stderr.write(`${line}\n`);
        process.stdout.write(`${JSON.stringify(gate)}\n`);
        return gate.verdict === 'refuse' ? 1 : 0;
      }

      case 'plan-approve': {
        cliRequire(flags, ['workflow-path', 'host']);
        for (const flag of ['expect-hash', 'expect-rebind']) {
          if (flag in flags && flags[flag].length === 0) throw new Error(`--${flag} needs a value`);
        }
        const result = await approvePlan({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          expectHash: flags['expect-hash'],
          expectRebind: flags['expect-rebind'],
          engineerRoot: await cliEngineerRoot(flags),
          repoRoot: flags['repo-root'] || undefined,
        });
        const envelope = {
          workflowPath: result.workflowPath,
          plan_hash: result.planHash,
          approved_at: result.approvedAt,
        };
        if (result.noop) envelope.noop = true;
        if (result.rebindings > 0) envelope.rebindings = result.rebindings;
        if (result.deliveries) envelope.deliveries = result.deliveries;
        cliReportDeliveries(result.deliveries ?? [], flags.host);
        process.stdout.write(`${JSON.stringify(envelope)}\n`);
        return 0;
      }

      // ADR-0068 Decision 8, item 4 — complete the notes an approval recorded
      // and did not finish (deliverPendingRebindings). Exit 0 with the results
      // as JSON, each one that waits named on stderr; exit 1 on a refusal.
      case 'rebind-deliver': {
        cliRequire(flags, ['workflow-path', 'host']);
        if ('await-start' in flags) await awaitStartLine();
        const results = await deliverPendingRebindings({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          engineerRoot: await cliEngineerRoot(flags),
          repoRoot: flags['repo-root'] || undefined,
          subtaskId: flags['subtask-id'] || undefined,
        });
        cliReportDeliveries(results, flags.host);
        process.stdout.write(`${JSON.stringify({ deliveries: results })}\n`);
        return 0;
      }

      // ADR-0068 Decision 7, item 3 — apply a lane's instructions at its
      // boundary (applyLaneInstructions). Exit 0 with the result as JSON (no
      // note text); exit 1 on a refusal.
      case 'instruct-apply': {
        cliRequire(flags, ['workflow-path', 'host', 'subtask-id']);
        // Item 5 — beside a run's untaken forced step, only the entries
        // pending at its launch (`<id>:<revision>` keys, comma-separated):
        // the reservation takes no other, so one written since waits.
        let onlyEntries = null;
        if ('only-entries' in flags) {
          onlyEntries = String(flags['only-entries'] ?? '').split(',').filter(Boolean);
          const bad = onlyEntries.find((k) => !/^[0-9a-f]{16}:[1-9][0-9]*$/.test(k));
          if (bad !== undefined) throw new Error(`--only-entries takes <id>:<revision> keys, not ${JSON.stringify(bad)}`);
        }
        if ('await-start' in flags) await awaitStartLine();
        const result = await applyLaneInstructions({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          engineerRoot: await cliEngineerRoot(flags),
          subtaskId: flags['subtask-id'],
          by: flags.by || 'run',
          onlyEntries,
        });
        process.stdout.write(`${JSON.stringify({ instructions: { ...result, dropped: (result.dropped ?? []).map((e) => ({ id: e.id, cause: e.ack?.cause ?? null })) } })}\n`);
        return 0;
      }

      // ADR-0063 D6 — the macro owner gates. Both refuse with exit 1; see
      // setAwaitingOwner / clearAwaitingOwner for the transitions allowed.
      case 'awaiting-owner-set': {
        cliRequire(flags, ['workflow-path', 'host', 'gate', 'pointer']);
        const set = await setAwaitingOwner({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          gate: flags.gate,
          pointer: flags.pointer,
          since: flags.since,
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
        });
        if (cleared.retired.warning) process.stderr.write(`warning: ${cleared.retired.warning}\n`);
        process.stdout.write(`${flags['workflow-path']}\n`);
        return 0;
      }

      // ADR-0067 Decision 8 — the macro's consensus task file, once the
      // Plan-verify conflict is committed; it prints the round it proposes.
      case 'consensus-task': {
        cliRequire(flags, ['workflow-path', 'run-id']);
        if (('text' in flags) === ('text-file' in flags)) {
          throw new Error('consensus-task takes the contested items as --text <items> or --text-file <path>, one of them');
        }
        const written = await writeConsensusTask({
          workflowPath: flags['workflow-path'],
          runId: flags['run-id'],
          text: 'text' in flags ? flags.text : await readFile(flags['text-file'], 'utf8'),
          host: flags.host ?? 'claude',
        });
        process.stdout.write(`${written.command}\n`);
        return 0;
      }

      // Read-only: whether plan-conflict has a current task file (JSON).
      case 'consensus-proposal': {
        cliRequire(flags, ['workflow-path']);
        const proposal = await consensusProposal({ workflowPath: flags['workflow-path'], host: flags.host ?? 'claude' });
        process.stdout.write(`${JSON.stringify(proposal)}\n`);
        return 0;
      }

      case 'resolve-landing': {
        // ADR-0062 §Decisions 1-2 — the commit that landed a subtask, for
        // /orchestrator:done. JSON on stdout either way; exit 1 on a refusal.
        cliRequire(flags, ['repo-root', 'workflow-path', 'subtask-id']);
        const text = await readFile(flags['workflow-path'], 'utf8');
        const { frontmatter } = parseWorkflowFile(text);
        const subtasks = Array.isArray(frontmatter?.plan?.subtasks) ? frontmatter.plan.subtasks : [];
        const subtask = subtasks.find((s) => s.id === flags['subtask-id']);
        if (!subtask) {
          throw new Error(`subtask id ${JSON.stringify(flags['subtask-id'])} not found in plan.subtasks[]`);
        }
        const integrationBranch = flags['integration-branch'] || frontmatter?.git_baseline?.branch;
        if (!integrationBranch) {
          throw new Error('the macro records no git_baseline.branch; pass --integration-branch');
        }
        // The owner comes from the macro, or from the caller when /done
        // recovered it from the engineer archive (the macro never recorded it).
        const owner = flags['engineer-workflow-id'] || subtask.engineer_workflow_id;
        const result = await resolveLanding({
          repoRoot: flags['repo-root'],
          subtaskBranch: subtask.branch,
          integrationBranch,
          dispatchedAt: dispatchTimeFromWorkflowId(owner),
          explicitCommit: flags.commit || null,
          explicitPr: flags.pr || null,
        });
        // C163 A2b (ADR-0069) — what landed against what was reviewed, for the
        // completion path; advisory here, /orchestrator:done and the policy act
        // on it. Never a refusal of the landing itself: the merge is a fact.
        if (result.ok) {
          result.landed_review = await landedReview({ repoRoot: flags['repo-root'], result, integrationBranch, owner });
        }
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return result.ok ? 0 : 1;
      }

      case 'subtask-engineer-terminal': {
        // ADR-0062 §Decision 2 — the engineer's Phase 7 and Stop hook call
        // this instead of completing the subtask. JSON envelope on stdout.
        cliRequire(flags, ['workflow-path', 'host', 'subtask-id', 'engineer-workflow-id', 'branch-commit']);
        const result = await recordEngineerTerminal({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          subtaskId: flags['subtask-id'],
          engineerWorkflowId: flags['engineer-workflow-id'],
          branchCommit: flags['branch-commit'],
          expectWorkflowId: flags['expect-workflow-id'],
          expectDispatch: flags['expect-dispatch'],
          event: flags.event ?? 'updated',
        });
        if (result.skipped) process.stderr.write(`state.mjs subtask-engineer-terminal: ${result.skipReason}\n`);
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return 0;
      }

      case 'subtask-readiness': {
        // ADR-0062 §Decision 5 — readiness of one subtask, for the explicit-id
        // path of /orchestrator:next (next-ready only reports when nothing is
        // dispatchable).
        cliRequire(flags, ['workflow-path', 'subtask-id']);
        const text = await readFile(flags['workflow-path'], 'utf8');
        const { frontmatter } = parseWorkflowFile(text);
        const subtasks = Array.isArray(frontmatter?.plan?.subtasks) ? frontmatter.plan.subtasks : [];
        const entry = subtaskReadiness(subtasks).find((r) => r.id === flags['subtask-id']);
        if (!entry) {
          throw new Error(`subtask id ${JSON.stringify(flags['subtask-id'])} not found in plan.subtasks[]`);
        }
        process.stdout.write(`${JSON.stringify(entry)}\n`);
        return 0;
      }

      // ADR-0067 Decision 8, item 2 — the lane advice plan and approve show
      // beside their proposal. Read-only; computed each time, never stored.
      case 'lane-advice': {
        cliRequire(flags, ['workflow-path', 'repo-root']);
        const { frontmatter } = await readWorkflow(flags['workflow-path']);
        const advice = laneAdvice({
          subtasks: Array.isArray(frontmatter?.plan?.subtasks) ? frontmatter.plan.subtasks : [],
          macroId: basename(flags['workflow-path'], '.md'),
          sharedCreation: readSharedCreation(flags['repo-root']).state,
          macroUnderDefaultRoot: macroInDefaultRoot(flags['repo-root'], flags['workflow-path']),
        });
        if (flags.format === 'line') {
          const line = laneAdviceLine(advice);
          if (line) process.stdout.write(`${line}\n`);
          return 0;
        }
        if (flags.format !== undefined) throw new Error(`--format takes line (got ${JSON.stringify(flags.format)})`);
        process.stdout.write(`${JSON.stringify(advice)}\n`);
        return 0;
      }

      // ADR-0067 Decision 8, item 3 — the worktree /orchestrator:next selects
      // first when a dirty tree stops its dispatch. Read-only.
      case 'worktree-proposal': {
        cliRequire(flags, ['workflow-path', 'repo-root', 'subtask-id']);
        const host = flags.host ?? 'claude';
        validateHost(host);
        const { frontmatter } = await readWorkflow(flags['workflow-path']);
        const subtask = (Array.isArray(frontmatter?.plan?.subtasks) ? frontmatter.plan.subtasks : [])
          .find((s) => s?.id === flags['subtask-id']);
        if (!subtask) throw new Error(`subtask id ${JSON.stringify(flags['subtask-id'])} not found in plan.subtasks[]`);
        const proposal = nextWorktreeProposal({
          repoRoot: flags['repo-root'], macroPath: flags['workflow-path'], macroId: basename(flags['workflow-path'], '.md'),
          subtaskId: subtask.id, branch: subtask.branch, baseline: frontmatter?.git_baseline?.branch, status: subtask.status, host,
        });
        if (flags.format === 'text') {
          process.stdout.write(`${worktreeProposalText(proposal)}\n`);
          return 0;
        }
        if (flags.format !== undefined) throw new Error(`--format takes text (got ${JSON.stringify(flags.format)})`);
        process.stdout.write(`${JSON.stringify(proposal)}\n`);
        return 0;
      }

      case 'create': {
        cliRequire(flags, [
          'repo-root', 'verb', 'host',
          'git-baseline-branch', 'git-baseline-head',
        ]);
        const result = await createWorkflow({
          repoRoot: flags['repo-root'],
          verb: flags.verb,
          host: flags.host,
          originalRequest: flags['original-request'] ?? '',
          gitBaseline: {
            branch: flags['git-baseline-branch'],
            head: flags['git-baseline-head'],
            status_digest: flags['status-digest'] ?? '',
          },
          currentPhase: flags['current-phase'] ?? 'phase-0',
          nextAction: flags['next-action'] ?? '',
          bodyTitle: flags['body-title'],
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
          phaseLabel: flags['phase-label'],
          phaseNote: flags['phase-note'],
          currentPhase: flags['current-phase'],
          nextAction: flags['next-action'],
          event: flags.event ?? 'resumed',
          requireOpen: cliPresenceFlag(flags, 'require-open'),
          runId: flags['run-id'],
        });
        if (appended.skipped) {
          process.stderr.write(`→ append: the phase note of run ${flags['run-id']} is already recorded (phase_note_run_ids); nothing written.\n`);
        }
        process.stdout.write(`${flags['workflow-path']}\n`);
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

      case 'read': {
        cliRequire(flags, ['workflow-path']);
        const { frontmatter } = await readWorkflow(flags['workflow-path']);
        // ADR-0028 §Forward-compat (PR5 ported) — Symbol-keyed unknown
        // additive keys are invisible to JSON.stringify. The CLI `read`
        // output is a diagnostic projection (not a canonical round-trip
        // artifact; round-trip MUST go through parseWorkflowFile +
        // assembleWorkflowFile to preserve the Symbol carrier). Surface
        // the carrier under an underscored sibling key so an operator
        // inspecting the JSON sees future-minor unknowns without having
        // to import the Symbol.
        const unknowns = frontmatter[FORWARD_COMPAT_UNKNOWNS];
        const projection = Array.isArray(unknowns) && unknowns.length > 0
          ? { ...frontmatter, _forward_compat_unknowns: unknowns }
          : { ...frontmatter };
        // ADR-0074 Decision 7, item 2 — the continuation records as a reader
        // sees them, once any of them is present.
        if (MACRO_CONTINUATION_KEYS.some((k) => Object.hasOwn(frontmatter, k))) {
          projection._continuation = projectMacroContinuation(frontmatter);
        }
        process.stdout.write(`${JSON.stringify(projection, null, 2)}\n`);
        return 0;
      }

      case 'ensemble-pending': {
        cliRequire(flags, ['workflow-path', 'phase', 'ensemble-type', 'run-id']);
        await recordPendingEnsemble({
          workflowPath: flags['workflow-path'],
          phase: flags.phase,
          ensemble_type: flags['ensemble-type'],
          run_id: flags['run-id'],
          started_at: flags['started-at'],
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
        });
        process.stdout.write(`${flags['workflow-path']}\n`);
        return 0;
      }

      case 'plan-set': {
        cliRequire(flags, ['workflow-path', 'host', 'subtasks-json-file']);
        const subtasksRaw = await readFile(flags['subtasks-json-file'], 'utf8');
        let subtasks;
        try {
          subtasks = JSON.parse(subtasksRaw);
        } catch (err) {
          throw new Error(
            `--subtasks-json-file is not valid JSON: ${err.message}`,
          );
        }
        if (!Array.isArray(subtasks)) {
          throw new Error(
            `--subtasks-json-file top-level must be an array (got ${typeof subtasks})`,
          );
        }
        const planResult = await setPlan({
          workflowPath: flags['workflow-path'],
          decision: flags.decision ?? null,
          architecture: flags.architecture ?? null,
          subtasks,
          host: flags.host,
          event: flags.event ?? 'updated',
          correct: cliPresenceFlag(flags, 'correct'),
          reason: await cliReasonFlag(flags),
          verdict: flags.verdict,
          // An empty --run-id is none: the runbook passes one on every verdict.
          runId: flags['run-id'] === '' ? undefined : flags['run-id'],
        });
        // stdout stays the workflow path (the runbooks read it); the
        // advisory goes to stderr.
        for (const w of planResult.warnings) process.stderr.write(`warning: ${w}\n`);
        if (planResult.allTerminal) {
          process.stderr.write(
            'plan-set: every subtask in the revised plan is terminal. setPlan does not close ' +
              'the macro; run /orchestrator:finalize to close it (ADR-0062 §Decision 5).\n',
          );
        }
        process.stdout.write(`${flags['workflow-path']}\n`);
        return 0;
      }

      // ADR-0019 PR-E §5 — macro lifecycle primitives. The three CLI
      // subcommands below are invoked by /orchestrator:finalize and
      // /orchestrator:abort runbooks via execFile spawn against this
      // state.mjs file. JSON envelope on stdout is the contract.

      case 'bulk-subtask-status': {
        cliRequire(flags, ['workflow-path', 'host', 'from-statuses', 'to-status']);
        const fromStatuses = flags['from-statuses']
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
        const result = await bulkSubtaskStatus({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          fromStatuses,
          toStatus: flags['to-status'],
          event: flags.event ?? 'updated',
        });
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return 0;
      }

      case 'set-terminal': {
        cliRequire(flags, ['workflow-path', 'host', 'terminal-phase']);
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
        const terminal = await setMacroTerminal({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          terminalPhase: flags['terminal-phase'],
          terminalMarker,
          nextAction: flags['next-action'],
          event: flags.event ?? 'updated',
          // ADR-0031 amendment — this is the /finalize + /abort production
          // completion surface; fire the activation sidecar.
          emitHandoff: true,
          basis: cliFirstWriteBasis(flags),
        });
        if (terminal.basisChecked) {
          process.stdout.write(`${JSON.stringify({ workflow_path: flags['workflow-path'], basis_checked: true })}\n`);
        } else {
          process.stdout.write(`${flags['workflow-path']}\n`);
        }
        return 0;
      }

      // W1a — a persona's close-done check reads the macro's basis and its
      // subtask here, writing nothing.
      case 'subtask-basis': {
        cliTmpdirOnly(flags, ['workflow-path', 'subtask-id']);
        cliRequire(flags, ['workflow-path', 'subtask-id']);
        process.stdout.write(`${JSON.stringify(await subtaskBasis({ workflowPath: flags['workflow-path'], subtaskId: flags['subtask-id'] }))}\n`);
        return 0;
      }

      // ADR-0074 Decision 5, item 2 (C1) — next's check after its admission
      // join: the macro against the basis its continue-check read, writing
      // nothing.
      case 'basis-check': {
        cliRequire(flags, ['workflow-path', 'expect-revision', 'expect-digest']);
        const checked = await checkMacroBasis({ workflowPath: flags['workflow-path'], basis: cliFirstWriteBasis(flags) });
        process.stdout.write(`${JSON.stringify(checked)}\n`);
        return 0;
      }

      case 'archive': {
        cliRequire(flags, ['workflow-path', 'host', 'repo-root']);
        const result = await archiveWorkflow({
          workflowPath: flags['workflow-path'],
          host: flags.host,
          repoRoot: flags['repo-root'],
        });
        if (result.archived) {
          process.stdout.write(`${result.to}\n`);
        } else {
          process.stderr.write(
            `state.mjs archive: ${result.reason ?? 'no-op'} for ${flags['workflow-path']}\n`,
          );
        }
        return 0;
      }

      case 'subtask-update': {
        cliRequire(flags, ['workflow-path', 'host', 'subtask-id']);
        // ADR-0019 PR-C0 — surface forbidden mutations instead of
        // silently dropping them. The API only accepts mutable fields
        // (status / engineer-workflow-id / commit / pr-url / closed-at);
        // any immutable-field flag is a caller bug worth flagging.
        const IMMUTABLE_FLAGS = [
          'id', 'verb', 'branch', 'blocked-by',
          'profile', 'topic', 'label',
        ];
        for (const f of IMMUTABLE_FLAGS) {
          if (f in flags) {
            throw new Error(
              `--${f} cannot be set via subtask-update (immutable plan-time field). ` +
                `Use plan-set for full re-planning if a plan-time field must change.`,
            );
          }
        }
        const result = await updateSubtask({
          workflowPath: flags['workflow-path'],
          subtaskId: flags['subtask-id'],
          host: flags.host,
          status: flags.status,
          engineerWorkflowId: flags['engineer-workflow-id'],
          commit: flags.commit,
          prUrl: flags['pr-url'],
          closedAt: flags['closed-at'],
          event: flags.event ?? 'updated',
          // ADR-0031 amendment — this is the /done + /next production surface;
          // opt in. The sidecar fires only when this call's auto-terminal pass
          // promotes the macro to terminal (guarded inside updateSubtask).
          emitHandoff: true,
          // ADR-0062 §Decision 3. `--correct` is a presence flag. The reason is
          // prose, so runbooks pass it as a file (ADR-0059's direction) rather
          // than splicing it into argv.
          correct: cliPresenceFlag(flags, 'correct'),
          reason: await cliReasonFlag(flags),
          expectBranch: flags['expect-branch'],
          expectVerb: flags['expect-verb'],
          expectProfile: flags['expect-profile'],
          expectTopic: flags['expect-topic'],
          expectDispatch: flags['expect-dispatch'],
          waiveDispatch: cliPresenceFlag(flags, 'waive-dispatch'),
          waiveTold: cliPresenceFlag(flags, 'waive-told'),
          acceptLandedChange: cliPresenceFlag(flags, 'accept-landed-change'),
          basis: cliFirstWriteBasis(flags),
        });
        // Emit JSON envelope so callers (PR-C engineer parent-writeback
        // helper, PR-D /next + /done runbooks) can parse the result
        // including the auto-terminal signal AND the skip signal
        // (deferred/abandoned precondition path returns skipped=true
        // with skipReason).
        // ADR-0068 Decision 2, item 8 — a completed subtask retires its hold
        // records (a no-op completion too: it finishes a retirement that
        // waited), and a macro whose end this write made, or found, retires
        // its holds directory, after the terminal write.
        if (flags.status === 'completed' && result.updatedSubtask?.status === 'completed') {
          await retireCompletedHolds({
            macroPath: flags['workflow-path'], subtaskId: flags['subtask-id'], branch: result.updatedSubtask.branch ?? null,
            macroEnded: result.autoTerminal === true || result.frontmatter?.terminal_marker === true,
          });
        }
        const envelope = {
          workflowPath: result.workflowPath,
          updatedSubtask: result.updatedSubtask,
          autoTerminal: result.autoTerminal,
        };
        if (result.basisChecked) envelope.basis_checked = true;
        if (result.skipped) {
          envelope.skipped = true;
          if (result.noop) envelope.noop = true;
          envelope.skipReason = result.skipReason;
          // Also surface the diagnostic on stderr so shell callers
          // that don't parse JSON still see the suppression.
          process.stderr.write(`state.mjs subtask-update: ${result.skipReason}\n`);
        }
        process.stdout.write(`${JSON.stringify(envelope)}\n`);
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
        const enable = cliPresenceFlag(flags, 'enable');
        const disable = cliPresenceFlag(flags, 'disable');
        if (enable === disable) throw new Error('pass exactly one of --enable and --disable');
        let result;
        if (enable) {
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

      // ADR-0067 Decision 4, item 4 — the operator cutover's plan, move and
      // verify (scripts/lib/cutover.mjs).
      case 'cutover': {
        cliRequire(flags, ['repo-root']);
        const modes = ['plan', 'move', 'verify'].filter((m) => cliPresenceFlag(flags, m));
        if (modes.length !== 1) throw new Error('pass exactly one of --plan, --move and --verify');
        // A --repo-root left without its value would resolve to the working
        // directory and move records from there.
        if (flags['repo-root'] === '') throw new Error('--repo-root needs a value: the main checkout');
        const checkout = resolvePath(flags['repo-root']);
        const rollback = cliPresenceFlag(flags, 'rollback');
        if (rollback && modes[0] === 'verify') throw new Error('--rollback takes --plan or --move');
        let result;
        if (rollback && modes[0] === 'plan') result = await planRollback(checkout, { readWorkflow });
        else if (rollback) result = await moveRollback(checkout, { withFileLock, withDirectoryLock, readWorkflow });
        else if (modes[0] === 'plan') result = planCutover(checkout);
        else if (modes[0] === 'move') result = await moveCutover(checkout, { withFileLock, withDirectoryLock });
        else result = await verifyCutover(checkout, { resolveMacroById, findMacroBySubtaskBranch, readWorkflow, subtaskReadiness });
        process.stdout.write(`${JSON.stringify(result)}\n`);
        if (!result.ok) {
          for (const r of result.refusals ?? []) process.stderr.write(`state.mjs cutover: ${r.code}: ${r.detail}\n`);
          for (const c of (result.checks ?? []).filter((x) => !x.ok)) process.stderr.write(`state.mjs cutover: ${c.id}: ${c.detail}\n`);
          return 1;
        }
        return 0;
      }

      // ADR-0059 Decision 9 — make and mark a text or operation directory
      // (lib/agentic-dir.mjs, the persona pipeline's, copied): the path on
      // stdout, or a line on stderr and the exit status a block branches on.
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
      // ADR-0074 Decision 4, item 3 (B2) — the continued-step budget and its
      // claim on a macro. Prints the answer as JSON; exit 0 when the step goes
      // on, 2 at a stop.
      case 'continue-claim': {
        cliRequire(flags, ['op', 'workflow-path', 'host', 'repo-root']);
        const revisionFlag = flags['expect-revision'];
        const answer = await continueClaim({
          op: flags.op, workflowPath: flags['workflow-path'], host: flags.host, repoRoot: flags['repo-root'],
          transition: flags.transition, claimId: flags['claim-id'], outcome: flags.outcome, expectDigest: flags['expect-digest'],
          expectRevision: typeof revisionFlag === 'string' && /^(0|[1-9]\d{0,15})$/.test(revisionFlag) ? Number(revisionFlag) : undefined,
        });
        process.stdout.write(`${JSON.stringify(answer)}\n`);
        return continueClaimExit(answer);
      }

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

      // ADR-0074 Decision 5 (C2) — the macro's continue check: one JSON
      // object; exit 0 continue (never, in this release), 2 stop, 1 an error.
      case 'continue-check': {
        cliTmpdirOnly(flags, ['workflow-path', 'host', 'repo-root', 'boundary', 'subtask-id', 'advice-file', 'format']);
        cliRequire(flags, ['workflow-path', 'host', 'repo-root', 'boundary']);
        const format = flags.format ?? 'json';
        if (format !== 'json' && format !== 'text') throw new Error(`--format is json or text (got ${JSON.stringify(format)})`);
        // W2 (O2) — the advice file is text the agent wrote (ADR-0059); a bad
        // one is an error, never a silently dropped hint.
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
        const answer = await continueCheck({
          workflowPath: flags['workflow-path'], repoRoot: flags['repo-root'], host: flags.host, boundary: flags.boundary,
          subtaskId: 'subtask-id' in flags ? flags['subtask-id'] : null, adviceHints,
        });
        process.stdout.write(`${format === 'text' ? continueCheckText(answer) : JSON.stringify(answer)}\n`);
        return continueCheckExit(answer);
      }

      // ADR-0059 Decision 10, item 6 — the listing, and the owner's --execute.
      case 'tmpdir-list': {
        cliTmpdirOnly(flags, ['execute', 'age-days']);
        // tmpdirArgProblem admitted only `true` or `false`, as the persona CLI's.
        const execute = flags.execute === 'true';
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
        process.stderr.write(`state.mjs: unknown subcommand: ${subcommand}\n`);
        return 2;
    }
  } catch (err) {
    process.stderr.write(`state.mjs ${subcommand}: ${err.message}\n`);
    // ADR-0074 Decision 5, item 2 (C1) — the machine-readable refusal.
    if (err instanceof BasisMovedError) {
      process.stdout.write(`${JSON.stringify(err.detail)}\n`);
      return BASIS_MOVED_EXIT;
    }
    return 1;
  }
}

// Run as a CLI only when this file is the entry point. Both sides are compared
// canonical and as paths, so an install reached through a symlink (with or
// without --preserve-symlinks-main), or under a directory whose name needs URL
// escaping (a space, '#', non-ASCII), still runs (ADR-0061 S2). It runs once:
// set-terminal imports session-handoff.mjs, which imports this file again by
// its real path, and under --preserve-symlinks-main that second instance also
// compared equal; isCliEntry lets only the first instance claim the entry
// (C48, ADR-0066 D1).
if (isCliEntry(import.meta.url)) {
  // Wrap cliMain in an async IIFE rather than awaiting it at top level.
  // Top-level await blocks circular dynamic imports performed inside cliMain
  // (the ADR-0031 activation sidecar in setMacroTerminal / updateSubtask
  // dynamically imports session-handoff.mjs, which re-imports from this file):
  // with top-level await pending, the inner dynamic import resolves to a Module
  // record whose state never settles, and Node emits "Detected unsettled
  // top-level await" before exiting with code 13. The IIFE keeps the dispatch
  // asynchronous without making it top-level.
  (async () => {
    // Set the exit code and let the process end on its own: process.exit()
    // drops whatever a piped stdout has not flushed, and a reader then got
    // exactly 65,536 bytes of a longer document (C70; Node's process.exit docs).
    process.exitCode = await cliMain(process.argv.slice(2));
  })();
}
