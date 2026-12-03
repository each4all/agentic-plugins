// plugins/orchestrator/adapters/claude/autopilot/policy.mjs
//
// ADR-0063 D4 — the autopilot gate policy. `decide(view, ctx)` turns the view
// the observer assembled (observe.mjs) into exactly one of: a step to run in a
// fresh worker, a halt with a reason from the closed set, or completion.
// `verifyStep` judges a step after it ran, and `fingerprint` is the semantic
// state hash the no-progress rule compares. All three are pure: no I/O, no
// clock, no environment — what they read is in their arguments, so the tests
// drive every reason code and every step without a repository or a worker.
//
// R5 (deterministic control): a step is one of six kinds, rendered from a
// fixed template. The only values spliced into a worker's prompt are
// identifiers read from state, each checked against a closed alphabet first;
// a plan whose subtask id carries anything else halts instead of reaching a
// prompt. Free text in state (`next_action`, phase notes) is never read here.
//
// Engineer's enums are copied below and in codes.mjs (the owner gates), not
// imported (ADR-0010 §5); tests/plugin-shape/test-autopilot-enum-parity.mjs
// holds the copies equal.

import { createHash } from 'node:crypto';
import { subtaskReadiness } from '../../../scripts/state.mjs';
import { lingeringDetail, lingers } from './step-scope.mjs';
import { digestOf, parseRebindRecord, REBIND_KEY, wordsDigest } from '../../../scripts/lib/rebind.mjs';
import { isReviewAttemptId, latestOutcomeText, reviewRecordRepairText, REVIEW_OUTCOME_GATE } from '../../../scripts/lib/review-attempts.mjs';
import {
  DERIVED_OWNER_GATES, ENGINEER_OWNER_GATES, HALT_REASONS, isSafeMacroId, isSafeSubtaskId, MACRO_OWNER_GATES, OWNER_GATES,
  STORED_OWNER_GATES,
} from './codes.mjs';

// The closed sets and id alphabets the event file shares (codes.mjs).
export {
  DERIVED_OWNER_GATES, ENGINEER_OWNER_GATES, HALT_REASONS, isSafeMacroId, isSafeSubtaskId, MACRO_OWNER_GATES, OWNER_GATES,
  STORED_OWNER_GATES,
};

export const VERBS = Object.freeze(['investigate', 'frame', 'decide', 'compose', 'critique', 'refine']);
export const NEXT_STEP_KINDS = Object.freeze(['verb', 'commit', 'owner-decision', 'done', 'verify']);
export const CONFIDENCES = Object.freeze(['HIGH', 'MEDIUM', 'LOW']);
/**
 * ADR-0072 Decision 1, item 1 — the confidences at which a verification
 * request's checks run without the owner's word: HIGH and MEDIUM. LOW halts
 * before anything runs (policy classify, and verify-run.mjs runVerification,
 * the second enforcement point, whose copy, checksRunAt, a test holds equal:
 * verify-run.mjs imports no policy).
 */
export const checksRun = (confidence) => confidence === 'HIGH' || confidence === 'MEDIUM';
// Engineer's TERMINAL_PHASES. commit-complete and close-complete are written
// only by /engineer:commit, so they are outcomes; summary-complete and
// fix-complete are an interactive verb's end and still carry a live next step.
export const ENGINEER_TERMINAL_PHASES = Object.freeze([
  'commit-complete', 'summary-complete', 'fix-complete', 'close-complete',
]);
const COMMIT_SURFACE_PHASES = new Set(['commit-complete', 'close-complete']);
// ADR-0068 Decision 5, item 10 — `verify` is a step the driver runs itself,
// with no worker and no LLM (verify-run.mjs): its "command" is a label in the
// step ledger, never a prompt.
export const STEP_KINDS = Object.freeze(['dispatch', 'verb', 'commit', 'done', 'done-no-commit', 'finalize', 'verify']);

// The entry-brief leads a step-table position may legitimately show between
// steps. Any other lead (orchestrator:plan, a founder or designer workflow)
// names work this driver does not run.
export const ALLOWED_LEAD_COMMANDS = Object.freeze([
  '/engineer:resume', '/orchestrator:resume', '/orchestrator:next', '/orchestrator:finalize',
  '/runtime:context status --slot',
]);

// Identifiers that may enter a worker prompt or a printed command (the
// subtask's and the macro's alphabets are codes.mjs's).
const ENGINEER_ID_RE = /^(?!macro-)[a-z][a-z0-9-]*-\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const RUN_ID_RE = /^autopilot-\d{8}T\d{6}Z-[0-9a-f]{6}$/;
// A branch the owner is told to push: a git ref name in a closed alphabet.
const SAFE_BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

export function isSafeBranch(branch) {
  return typeof branch === 'string' && SAFE_BRANCH_RE.test(branch) && !branch.includes('..')
    && !branch.includes('//') && !branch.endsWith('/') && !branch.endsWith('.')
    && !branch.split('/').some((c) => c.startsWith('.') || c.endsWith('.lock'));
}

const halt = (reason, detail, extra = {}) => ({ outcome: 'halt', reason, detail, ...extra });
const step = (kind, fields = {}) => ({ outcome: 'step', step: { kind, ...fields } });

// ---------------------------------------------------------------------------
// Step grammar

// ADR-0068 Decision 5, amendment of 2026-11-10 (C178) — what a verb resumed
// by the commit gate is told, after its command. Fixed text: letters, digits,
// spaces and plain punctuation only, so it is one argument line of the command.
export const FINAL_VERIFY_SENTENCE = 'The driver\'s commit gate holds this change: the whole test suite has not passed on this tree as it is. '
  + 'Change only what is needed, then end this step with the verify form, naming the test-suite check, with on_pass commit.';

/**
 * The commit gate (ADR-0068 Decision 5, amendment of 2026-11-10): in a run
 * that offers verification over a declaration with a suite kind
 * (`verify.suite`), a commit needs the suite's evidence for the lane's tree
 * as it is (`fact`, verify-run.mjs suiteFact). Returns null when the commit
 * may go (with no gate, or with the evidence), else what is missing.
 */
function suiteGate(verify, fact) {
  if (verify?.offered !== true || verify.suite !== true) return null;
  if (fact?.ok === true) return null;
  return fact?.why ?? 'the suite\'s evidence for the lane\'s tree was not read';
}
// What a commit step carries of the fact it was decided on: the driver
// records it as the step is admitted (verify-run.mjs noteGateStep).
// `admitted`: a commit begun, taken up without the evidence for the tree as
// it is (on the content of its own admission, or over a tree with no change):
// the admission compares the lane by content, and the earlier admission's
// record stands, so a second interruption is judged as the first was.
const gateRecord = (verify, fact, admitted = false) => (verify?.offered === true && verify.suite === true
  ? { suite: { batch_id: fact?.batch_id ?? null, content: fact?.content ?? null, tree: fact?.tree ?? null, ...(admitted ? { admitted: true } : {}) } }
  : {});
// A commit begun: the phase beginCommit leaves, or a commit whose archive did
// not run. Only then may the content the driver admitted the commit on stand
// in for the suite's evidence (the commit moved HEAD and the tree digest).
const commitBegun = (child) => child?.current_phase === 'phase-7-commit'
  || (child?.terminal_marker === true && COMMIT_SURFACE_PHASES.has(child.current_phase));
// Or the lane holds no change at all: the commit command then only closes
// the workflow (a done over a clean tree whose archive did not run, or a
// commit made whose archive did not), and commits nothing the suite missed.
const recovers = (child, fact) => commitBegun(child) && (fact?.recovery === true || fact?.dirty === false);
/**
 * ADR-0072 Decision 1, item 2 — whether a commit (or a done over a changed
 * tree) recorded at MEDIUM is one durable evidence already settled, so that
 * it runs without the low-confidence halt. Null when it is, else why not.
 * Every part is affirmative, read from state the driver already reads, never
 * from a worker's report: the commit gate holds (the run offers verification
 * over a declaration with the suite kind, and a batch passed the whole suite
 * on the lane's tree as it is, `fact.ok`: suiteGate's null for no
 * verification, or for no declared suite, is not evidence), and the subtask's
 * critique outcome is the current critique's (the persona's reader judges
 * that, observe.mjs critiqueSummary), names the tree it reviewed, which is
 * the lane's working tree now as a review snapshot would hold it (the tree
 * the suite passed on, `fact.worktree_tree`, read after its evidence), and
 * left 0 CRITICAL and 0 MAJOR open (a deferred finding is not open). An absent
 * outcome, one an older persona carries unread, or one that is not current
 * keeps the halt. A done over a tree with no change is not in the decision,
 * and keeps it too.
 */
function settledCommit(ns, child, verify, fact) {
  if (ns.kind === 'done' && fact?.dirty === false) return 'a done over a tree with no change is not one evidence settles';
  if (verify?.offered !== true) return 'the run does not offer verification';
  if (verify.suite !== true) return 'the repository declares no test-suite check';
  if (fact?.ok !== true) return `no batch passed the whole suite on the lane's tree as it is (${fact?.why ?? 'its evidence was not read'})`;
  const c = child?.critique ?? null;
  if (c === null) return 'the subtask records no critique outcome';
  if (c.current !== true) return `its critique outcome is not current (${c.reason ?? 'unknown'})`;
  if (c.tree !== true || typeof c.reviewed_tree !== 'string') return 'its critique outcome names no reviewed tree';
  if (typeof fact.worktree_tree !== 'string') return 'the lane\'s working tree cannot be read as a review snapshot would hold it';
  if (c.reviewed_tree !== fact.worktree_tree) return 'its critique reviewed another tree than the one the suite passed on';
  if (c.open_critical !== 0 || c.open_major !== 0) return `its latest critique left ${c.open_critical ?? '?'} CRITICAL and ${c.open_major ?? '?'} MAJOR open`;
  return null;
}

/**
 * ADR-0072 Decision 1 — whether the critique outcome a commit settled at
 * MEDIUM was decided on (`carried`, the step's `critique`) still settles it in
 * a fresh look (`now`, the child's critique there): current, clean, and the
 * same run, review attempt and reviewed tree. Null when it does, else why not.
 */
export function settledStill(carried, now) {
  if (!carried) return null;
  if (!now || now.current !== true) return `its critique outcome is no longer current (${now?.reason ?? 'none is recorded'})`;
  if (now.open_critical !== 0 || now.open_major !== 0) return 'its critique outcome now leaves a CRITICAL or MAJOR open';
  if (now.run !== carried.run || now.review_attempt !== carried.review_attempt || now.reviewed_tree !== carried.reviewed_tree) {
    return 'its critique outcome changed since the commit was decided';
  }
  return null;
}

const gateRefusalText = (id, missing) => `subtask ${id}: the commit gate holds it (ADR-0068 Decision 5, amendment of 2026-11-10): ${missing}. `
  + 'Force the verb instead (--next /engineer:<verb>), whose step ends with the final verification (the test-suite check, on_pass commit)';

/**
 * The exact text a worker receives for a step. Throws when an identifier
 * fails its alphabet — decide never returns such a step, so a throw here is a
 * caller bug, not a halt.
 */
export function renderStep(s, { macroId, runId }) {
  if (!isSafeMacroId(macroId)) throw new Error(`renderStep: unsafe macro id ${JSON.stringify(macroId)}`);
  const needId = () => {
    if (!isSafeSubtaskId(s.subtaskId)) throw new Error(`renderStep: unsafe subtask id ${JSON.stringify(s.subtaskId)}`);
    return s.subtaskId;
  };
  switch (s.kind) {
    case 'dispatch':
      return `/orchestrator:next ${needId()} --workflow=${macroId}`;
    case 'verb':
      if (!VERBS.includes(s.verb)) throw new Error(`renderStep: unknown verb ${JSON.stringify(s.verb)}`);
      // The commit gate's resume (suiteGate): the verb's command with one
      // fixed sentence of the driver's, never text of the owner's or a worker's.
      return s.resume === 'final-verify' ? `/engineer:${s.verb} ${FINAL_VERIFY_SENTENCE}` : `/engineer:${s.verb}`;
    case 'commit':
      return '/engineer:commit';
    case 'done':
      return `/orchestrator:done ${needId()} --workflow=${macroId}`;
    case 'done-no-commit': {
      const id = needId();
      if (!RUN_ID_RE.test(runId ?? '')) throw new Error(`renderStep: unsafe run id ${JSON.stringify(runId)}`);
      if (!ENGINEER_ID_RE.test(s.engineerWorkflowId ?? '')) {
        throw new Error(`renderStep: unsafe engineer workflow id ${JSON.stringify(s.engineerWorkflowId)}`);
      }
      return `/orchestrator:done ${id} --no-commit --workflow=${macroId} Autopilot run ${runId}: engineer ` +
        `workflow ${s.engineerWorkflowId} closed without a commit (close-complete), so there is nothing to land.`;
    }
    case 'finalize':
      return `/orchestrator:finalize --workflow=${macroId}`;
    case 'verify':
      needId();
      return 'verify';
    default:
      throw new Error(`renderStep: unknown step kind ${JSON.stringify(s.kind)}`);
  }
}

/**
 * `--next "<command>"`: the owner names the first step of a relaunch. Only the
 * step grammar is accepted, so the owner cannot hand a worker free text
 * through the driver either. Returns {kind, verb?, subtaskId?} or throws.
 *
 * It covers the steps whose automatic choice a judgment halt can stop: a verb
 * or the commit (low confidence, an owner decision, no next step) and a
 * dispatch of a particular ready subtask. `/orchestrator:done` and
 * `/orchestrator:finalize` are not in it: the driver runs them exactly when
 * their prerequisites hold (a merged pull request, a close-complete workflow,
 * every subtask completed), so forcing one could only skip a prerequisite.
 */
export function parseForcedStep(text) {
  if (typeof text !== 'string') throw new Error('--next needs a step command');
  const words = text.trim().split(/\s+/);
  const [cmd, ...rest] = words;
  const bad = () => new Error(
    `--next ${JSON.stringify(text)} is not a step command. Accepted: /engineer:<verb>, /engineer:commit, ` +
      '/orchestrator:next [<subtask>], verify.',
  );
  const verb = /^\/engineer:([a-z]+)$/.exec(cmd ?? '');
  if (verb && rest.length === 0) {
    if (verb[1] === 'commit') return { kind: 'commit' };
    if (VERBS.includes(verb[1])) return { kind: 'verb', verb: verb[1] };
    throw bad();
  }
  // ADR-0068 Decision 5, item 7 — the owner's explicit rerun: the pending
  // request's checks run once more, whole, past the repeat rule.
  if (cmd === 'verify' && rest.length === 0) return { kind: 'verify' };
  if (cmd === '/orchestrator:next') {
    if (rest.length === 0) return { kind: 'dispatch', subtaskId: null };
    if (rest.length === 1 && isSafeSubtaskId(rest[0])) return { kind: 'dispatch', subtaskId: rest[0] };
    throw bad();
  }
  throw bad();
}

// ---------------------------------------------------------------------------
// Model and effort per step (ADR-0071; amends owner decision D5 of ADR-0063)

const SETTING_STEPS = Object.freeze(['investigate', 'frame', 'decide', 'compose', 'critique', 'refine', 'commit', 'done', 'finalize']);
// `judgment` keeps the owner's default; the rest are the presets' values.
const JUDGMENT = Object.freeze({ model: null, effort: null });
const SONNET_MEDIUM = Object.freeze({ model: 'sonnet', effort: 'medium' });
const SONNET_LOW = Object.freeze({ model: 'sonnet', effort: 'low' });
const preset = (rows) => Object.freeze(Object.fromEntries(SETTING_STEPS.map((step) => [step, rows[step] ?? rows.default])));
/**
 * The suggested plans: `--models <name>` selects one, and the start question
 * offers them. Each fixes every step of the run (a null is the owner's Claude
 * Code default, chosen, not a fall-through). With no preset selected none is
 * consulted: the settings decide (resolveModelTable).
 */
export const MODEL_SUGGESTIONS = Object.freeze({
  'owner-default': preset({ default: JUDGMENT }),
  // The judgment verbs keep the owner's default; composing and refining run
  // on sonnet/medium; the mechanical steps on sonnet/low.
  mixed: preset({
    investigate: JUDGMENT, frame: JUDGMENT, decide: JUDGMENT, critique: JUDGMENT,
    compose: SONNET_MEDIUM, refine: SONNET_MEDIUM, default: SONNET_LOW,
  }),
  sonnet: preset({ default: SONNET_MEDIUM }),
});
// A preset's row for a step with no settings step (a dispatch whose verb is
// unknown, a verification step): what the plans always gave it.
const PRESET_FALLBACK = Object.freeze({ 'owner-default': JUDGMENT, mixed: JUDGMENT, sonnet: SONNET_MEDIUM });
export const MODEL_PLANS = Object.freeze(Object.keys(MODEL_SUGGESTIONS));

/**
 * The settings step a step is resolved by: a dispatch counts as its verb,
 * done-no-commit as done. null for a step with none (a verification step,
 * which runs no model, or a dispatch whose verb is unknown): the run-wide row.
 */
export function modelStep(s) {
  if (s.kind === 'verb' || s.kind === 'dispatch') return SETTING_STEPS.includes(s.verb) ? s.verb : null;
  if (s.kind === 'done-no-commit') return 'done';
  return SETTING_STEPS.includes(s.kind) ? s.kind : null;
}

// One coordinate of one row: the flag, then the selected preset (all of it),
// then the step's key, then the run-wide key, then the host's default.
function resolveCoord(coord, step, { flags, presetName, settings }) {
  if (flags[coord] != null) return { value: flags[coord], source: `--${coord}` };
  if (presetName !== null) {
    const row = step ? MODEL_SUGGESTIONS[presetName][step] : PRESET_FALLBACK[presetName];
    return { value: row[coord], source: `--models ${presetName}` };
  }
  for (const key of [...(step ? [`autopilot_${step}_${coord}`] : []), `autopilot_${coord}`]) {
    const v = settings[key];
    if (v) return { value: v.value, source: `${key} (${v.layer})` };
  }
  return { value: null, source: 'host default' };
}

/**
 * The run's model table (ADR-0071 D3), resolved once when it starts and
 * recorded; every step of the run reads it, so an edit to the settings takes
 * effect at the next run. Per coordinate, the first that sets it wins:
 * --model/--effort, the selected --models preset (all of its row, a null
 * included), autopilot_<step>_<coord>, autopilot_<coord> (each repository over
 * user, readModelSettings), the host's default (null).
 *
 * @param a.preset    the --models name selected, or null
 * @param a.flags     {model, effort} from --model/--effort, each or null
 * @param a.settings  readModelSettings().values: {key: {value, layer}}
 */
export function resolveModelTable({ preset: presetName = null, flags = {}, settings = {} } = {}) {
  if (presetName !== null && !MODEL_PLANS.includes(presetName)) throw new Error(`unknown model plan ${JSON.stringify(presetName)}`);
  const ctx = { flags: { model: flags.model ?? null, effort: flags.effort ?? null }, presetName, settings };
  const row = (step) => {
    const model = resolveCoord('model', step, ctx);
    const effort = resolveCoord('effort', step, ctx);
    return { model: model.value, effort: effort.value, model_source: model.source, effort_source: effort.source };
  };
  return {
    preset: presetName,
    flags: ctx.flags,
    steps: Object.fromEntries(SETTING_STEPS.map((step) => [step, row(step)])),
    default: row(null),
  };
}

/** {model, effort} for a step from the run's table, either null for "the owner's Claude Code setting". */
export function stepModel(s, table) {
  const step = modelStep(s);
  const r = (step ? table?.steps?.[step] : table?.default) ?? null;
  return { model: r?.model ?? null, effort: r?.effort ?? null };
}

/** The table as one line per distinct row, for preview, status and the start question. */
export function modelTableLines(table) {
  const groups = new Map();
  for (const [step, r] of Object.entries(table.steps)) {
    const text = `${r.model ?? 'default model'}/${r.effort ?? 'default effort'}  (${r.model_source === r.effort_source ? r.model_source : `${r.model_source}; ${r.effort_source}`})`;
    groups.set(text, [...(groups.get(text) ?? []), step]);
  }
  return [...groups].map(([text, steps]) => `  ${steps.join(', ')}: ${text}`);
}

/**
 * {model, effort} for a step under a preset and flags alone, no settings:
 * the shape the plans had before ADR-0071, kept for a caller that has no table.
 */
export function modelFor(s, { plan = 'owner-default', override = {} } = {}) {
  return stepModel(s, resolveModelTable({ preset: plan, flags: override }));
}

// ---------------------------------------------------------------------------
// Fingerprint

function progressEvents(history) {
  return Array.isArray(history) ? history.filter((h) => h && h.event && h.event !== 'snapshot').length : 0;
}

// The fields of an engineer child a step is meant to move. `withoutPeers`
// leaves out its peer bookkeeping (pending and settled ensemble counts).
// ADR-0068 Decision 5, item 10 — a batch's recorded results are a change of
// the child: the verify summary is appended only when the child holds a
// request, so a child without one keeps the fingerprint it had before.
function childTuple(id, c, { withoutPeers = false } = {}) {
  const tuple = [id, c.location, c.workflow_id ?? null, c.current_phase ?? null, c.terminal_marker === true,
    c.next_step ? [c.next_step.kind, c.next_step.verb ?? null, c.next_step.confidence] : null,
    c.awaiting_owner?.gate ?? null, withoutPeers ? null : (c.pending_ensemble ?? 0), withoutPeers ? null : (c.ensemble_results ?? 0),
    c.commit_manifest ?? 0, c.progress ?? 0];
  if (c.verify) {
    tuple.push([c.verify.request_id ?? null, c.verify.answered_by ?? null, c.verify.batches ?? 0, c.verify.results ?? 0, c.verify.last_end ?? null]);
  }
  // C163 A1b — the review gate's facts: a lane parked on the gate is picked
  // up again when its latest outcome changes (a new review, a no-run outcome
  // that moves no count above) or the owner accepts an attempt, for any tree.
  // Appended only while the latest outcome blocks or an acceptance is
  // recorded, so a child with neither keeps the lane fingerprint it had. A
  // park an older run kept is never compared with this one: the tuple's input
  // changed, and PARK_FINGERPRINT_VERSION with it (4), so such a park resumes
  // only on the owner's release. Without peers, the outcome (peer
  // bookkeeping) is left out and the acceptance, the owner's, kept.
  // The acceptance's state counts too: an owner who accepts the same attempt
  // for the same tree again, after it settled with another outcome than the
  // one first accepted, turns a stale acceptance into a matching one, which
  // moves neither the id nor the tree. And so does its time: accepted for tree
  // T1, refused at T2 and accepted for T1 again moves nothing else, and an
  // explicit act of the owner's is always reconsidered.
  const rv = c.review ?? null;
  const accepted = rv?.acceptance?.attempt_id ?? null;
  const acceptedTree = rv?.acceptance?.tree ?? null;
  const acceptedState = accepted !== null ? (rv?.acceptance?.state ?? null) : null;
  const acceptedAt = rv?.acceptance?.accepted_at ?? null;
  if (withoutPeers) {
    if (accepted !== null) tuple.push(['review-acceptance', accepted, acceptedTree, acceptedState, acceptedAt]);
  } else if (rv?.blocking === true || accepted !== null) {
    tuple.push(['review', rv.latest?.id ?? null, rv.latest?.outcome ?? null, accepted, acceptedTree, acceptedState, acceptedAt]);
  }
  // C163 A2b (ADR-0069 Decision 3) — the owner's acceptance of a change Phase 7
  // refused: appended only once given, so no other lane's fingerprint moves, and
  // a lane parked on the refusal is picked up when it is.
  const ba = rv?.binding_acceptance ?? null;
  if (ba) tuple.push(['review-binding-acceptance', ba.manifest_sha256 ?? null, ba.state ?? null, ba.accepted_at ?? null, ba.unreadable === true]);
  // ADR-0072 Decision 1 — the critique outcome a commit at MEDIUM is judged
  // on (settledCommit): a lane parked low-confidence on it is picked up again
  // when it changes (a new critique, its counts, whether it is current).
  // Appended only when the child holds one, so a child with none keeps the
  // fingerprint it had. Without peers, whether it is current is left out: a
  // settled peer row alone can move it (a pending critique row supersedes).
  const co = c.critique ?? null;
  if (co) {
    tuple.push(['critique-outcome', co.run ?? null, co.review_attempt ?? null, co.open_critical ?? null, co.open_major ?? null, co.deferred ?? 0, co.tree === true,
      withoutPeers ? null : co.current === true, withoutPeers ? null : (co.reason ?? null)]);
  }
  return tuple;
}

// C163 A1b (ADR-0063, implementation note of 2026-11-07) — the halt a lane
// meets when its next step would commit and its latest review outcome holds
// the commit back (failed, degraded, unavailable, malformed or unknown, or
// skipped with no reason or as owner-skip, with no acceptance of the owner's
// naming that attempt and the outcome it reads): `awaiting-owner:
// review-outcome`, a gate derived from state and never stored. It is a
// judgment halt, so the owner's `--next <verb>` (a new review) replaces it;
// `--next commit` does not (forcedApplies, forcedForLanes). Whether the
// working tree is still the one the owner accepted is Phase 7's to compare
// (it reads the tree; this policy does not): the observer asks the persona in
// the checkout it looks from (observe.mjs), so a moved tree reads `held` here
// too, and a look from elsewhere leaves the step to Phase 7's refusal, which
// verifyStep turns into this halt (reviewHaltAfterCommitStep). Null when the
// lane is not held.
function reviewHalt(id, child, pointer) {
  const r = child?.review;
  if (!r?.held) return null;
  return halt(`awaiting-owner:${REVIEW_OUTCOME_GATE}`, `subtask ${id}: ${reviewHeldText(r, child)}`, {
    subtaskId: id, pointer, review: reviewRecord(r),
  });
}

// The sentence a held lane's halt and a refused --next commit give: the
// attempt, its outcome and error kind, why no acceptance covers it, and the
// owner's ways on, each one the command it names takes: `--next` parses only
// `/engineer:<verb>` (parseForcedStep), a run with lanes also names the lane,
// `review-accept` refuses an attempt still open, and a record this reader
// cannot use takes neither (reviewRecordRepairText). Ids enter the printed
// command only when they pass their alphabets.
function reviewHeldText(r, child) {
  const id = r.latest?.id ?? null;
  const why = r.change?.state === 'moved'
    ? `the owner accepted ${id} for another working tree, so Phase 7 refuses the commit (exit 10)`
    : r.change?.state === 'unreadable'
    ? `the owner accepted ${id}, but the working tree cannot be compared (${r.change.reason ?? 'no reason given'}), so Phase 7 refuses the commit (exit 10)`
    : r.acceptance?.state === 'stale' && r.acceptance.reason === 'outcome-changed'
    ? `the owner accepted ${r.acceptance.attempt_id} when it read ${r.acceptance.outcome ?? 'another outcome'}, and it reads another outcome now`
    : r.acceptance?.state === 'stale' && r.acceptance.reason === 'history-changed'
    ? `the owner accepted ${r.acceptance.attempt_id}, and a gap in the review history was found since`
    : r.acceptance?.state === 'stale' && r.acceptance.attempt_id === id
    ? `the owner accepted ${id} before a later review was registered`
    : r.acceptance?.state === 'stale'
    ? `the owner's acceptance names ${r.acceptance.attempt_id}, which a later review replaced`
    : r.acceptance?.state === 'unreadable' ? "the owner's acceptance cannot be read" : 'the owner has not accepted it';
  const incomplete = r.history_incomplete ? ` (the review history is incomplete: ${(r.reasons ?? []).join(', ')})` : '';
  const held = `its latest review outcome holds the commit back: ${latestOutcomeText(r)}`;
  const repair = reviewRecordRepairText(r.latest);
  if (repair) return `${held}${incomplete}; ${repair}, then relaunch`;
  // The workflow file's own path: with shared creation it lives in the main
  // checkout's state root, which a path relative to the lane would miss.
  // A path with a space or a non-ASCII character is quoted (pathWord), never
  // dropped (critique of 2026-11-07, MAJOR 4): the command is the owner's
  // only way on but a new review. Only a path holding a control character,
  // which no line can print, is left out, and the attempt is still named.
  const file = child?.path ?? null;
  const acceptable = id !== null && isReviewAttemptId(id);
  const printable = typeof file === 'string' && file !== '' && !/[\u0000-\u001f\u007f]/.test(file);
  const accept = acceptable && printable
    ? `the owner accepts it for the working tree as it is, run in the lane's checkout: node <engineer>/scripts/state.mjs review-accept --workflow-path ${pathWord(file)} --attempt-id ${id} --note-file <file>`
    : acceptable
      ? `the owner accepts it for the working tree as it is, run in the lane's checkout: state.mjs review-accept --attempt-id ${id} with --workflow-path naming the subtask's workflow file (its path cannot be printed here)`
      : null;
  const lane = isSafeSubtaskId(child?.originating_subtask) ? child.originating_subtask : '<subtask>';
  const again = `Run the review again (relaunch with \`--next /engineer:critique\` or, in a run with lanes, \`--lane ${lane} --next /engineer:critique\`; a new outcome replaces it)`;
  const ways = r.latest?.open
    ? `${again}; ${id} is still open, so it cannot be accepted until its run is settled`
    : accept ? `${again}, or ${accept}, then relaunch`
    : `${again}; the record names no attempt that can be accepted`;
  return `${held}; ${why}${incomplete}. ${ways}`;
}

// C163 A1b (critique of 2026-11-07, third pass, MAJOR 1) — a commit step that
// leaves a child the review gate holds active, with no new commit and no owner
// gate, as the look after it reads it: Phase 7 refused (exit 10, nothing
// written) over an outcome recorded while the step ran, or over a working tree
// the owner's acceptance does not cover (observe.mjs compares it in the step's
// own checkout). A step that stopped for another reason reads `held: false`, so
// it is judged as any other: no new commit alone says nothing of the review.
// What the worker reported goes beside the record. Null otherwise.
function reviewHaltAfterCommitStep(s, before, after, summary) {
  if (s.kind !== 'commit' || !s.subtaskId) return null;
  const child = after?.children?.[s.subtaskId];
  if (child?.location !== 'active' || child.awaiting_owner?.gate || child.review?.held !== true) return null;
  if (!after?.git?.head || after.git.head !== before?.git?.head) return null;
  const h = reviewHalt(s.subtaskId, child, child.relPath ? `${child.relPath}#review_attempts` : null);
  return { ...h, detail: `${h.detail}.${summary ? ` The worker reported: ${summary}` : ''}` };
}

/**
 * C163 A1b — what a report keeps of a child's review record: each outcome
 * (id, phase, type, outcome, error kind or reason), the latest, whether it
 * holds the commit back, the acceptance, and whether the history is complete.
 * Null when the child carries no review record (an older observer).
 */
export function reviewRecord(r) {
  if (!r || typeof r !== 'object') return null;
  return {
    latest: r.latest ?? null,
    held: r.held === true,
    // C163 A2b — the committed comparison recorded last, which stays
    // provisional until the landing (ADR-0069).
    ...(r.comparison ? { comparison: r.comparison } : {}),
    // Not while the gate holds: an acceptance the tree has moved past covers nothing.
    accepted: r.acceptance?.state === 'matches' && r.held !== true ? r.acceptance.attempt_id : null,
    outcomes: Array.isArray(r.outcomes) ? r.outcomes : [],
    history_incomplete: r.history_incomplete === true,
    reasons: Array.isArray(r.reasons) ? r.reasons : [],
  };
}

/**
 * C163 A1b — what picks a lane parked on the review gate up again (its park's
 * `resolution.change`), from its record: each way on the halt names, and only
 * those (reviewHeldText): the gate is never stored, so there is none to clear.
 */
export function reviewResolutionText(rec, subtaskId) {
  const repair = reviewRecordRepairText(rec?.latest);
  if (repair) return `${repair}; the record read again picks the lane up`;
  const review = `relaunch with --lane ${subtaskId} --next /engineer:critique to run the review`;
  if (rec?.latest?.open) return `a new review outcome picks it up again; ${review} (${rec.latest.id} is still open, so it cannot be accepted until its run is settled)`;
  return `the owner's review-accept (its command is in the halt) or a new review outcome picks it up again; ${review}`;
}

/** One line naming each review outcome of a report's record, and whether the history is incomplete. */
export function reviewOutcomesText(rec) {
  if (!rec) return 'review outcomes: not observed';
  const list = rec.outcomes.length === 0 ? 'none recorded'
    : rec.outcomes.map((o) => `${o.id ?? '?'} ${[o.phase, o.type].filter(Boolean).join(' ')}: ${o.outcome}${o.error_kind ?? o.reason ? ` (${o.error_kind ?? o.reason})` : ''}${o.legacy ? ' [legacy]' : ''}`).join('; ');
  const tail = [
    rec.held ? 'the latest holds the commit back' : null,
    rec.accepted ? `accepted by the owner: ${rec.accepted}` : null,
    rec.history_incomplete ? `history incomplete (${rec.reasons.join(', ') || 'no reason given'})` : null,
    // Before the merge this is a warning at most: the landed comparison decides
    // (ADR-0069 Decision 3).
    rec.comparison && rec.comparison.state !== 'same' && rec.comparison.state !== 'no-reviews'
      ? `before the merge the commit compared ${rec.comparison.state}${rec.comparison.reason ? ` (${rec.comparison.reason})` : ''} with its reviews, provisionally`
      : null,
  ].filter(Boolean);
  return `review outcomes: ${list}${tail.length ? `; ${tail.join('; ')}` : ''}`;
}

// ADR-0068 Decision 8 — what the macro's record of rebindings says of one
// subtask (its rebinding, the words its child was told, its pending notes,
// whether what its child was last told is not known); with `words`, the
// subtask's words as the plan holds them now, which the told check compares
// with them (state.mjs childVouchVerdict): a lane parked on that check is
// reconsidered when the plan is revised back to the words its child was told,
// though the record changes nothing. Only a park's fingerprint takes them: a
// revision of the plan is no progress of a step. Null when the record names the subtask nowhere, so a
// lane the record does not concern keeps the fingerprint it had. The
// approval's stamp is left out: an approval that changes nothing of this
// subtask leaves its lane parked.
function rebindFacts(fm, subtaskId, { words = false } = {}) {
  const parsed = parseRebindRecord(fm?.[REBIND_KEY]);
  if (parsed.status !== 'readable') return null;
  const r = parsed.record;
  const mine = (e) => e.subtask === subtaskId;
  const entries = [...r.rebindings.filter(mine), ...r.carried.filter(mine)];
  const pending = r.pending.filter(mine).map((p) => p.delivery_id);
  const told = Object.entries(r.told).filter(([, t]) => t.subtask === subtaskId);
  const unknown = (r.unknown ?? []).includes(subtaskId);
  if (entries.length === 0 && pending.length === 0 && told.length === 0 && !unknown) return null;
  const now = words ? { words: wordsDigest((fm?.plan?.subtasks ?? []).find((x) => x?.id === subtaskId)) } : {};
  return digestOf({ entries, pending, told, ...now, ...(unknown ? { unknown } : {}) });
}

/**
 * ADR-0067 Decision 6 — the per-lane fingerprint: the lane's git (branch,
 * HEAD, porcelain; `view.git` is the lane's), its engineer child, and only its
 * own subtask's fields (status, engineer_workflow_id, commit, pr_url,
 * closed_at). Another lane's progress, and the macro's own bookkeeping, never
 * satisfy this lane's no-progress check. Steps outside a lane keep
 * `fingerprint`. ADR-0068 Decision 8 — and, when the macro's record of
 * rebindings names the subtask, what it records of it: an approval that
 * rebinds or tells a parked lane's child changes the lane's fingerprint, so
 * the lane is reconsidered (a park the record does not concern compares as
 * before, whatever version kept it). `opts.words` (a park's) adds the
 * subtask's words to those facts.
 */
export function laneFingerprint(view, subtaskId, opts = {}) {
  const s = (view?.macro?.fm?.plan?.subtasks ?? []).find((x) => x?.id === subtaskId) ?? null;
  const c = view?.children?.[subtaskId] ?? null;
  const rebind = rebindFacts(view?.macro?.fm, subtaskId, { words: opts.words === true });
  return createHash('sha256').update(JSON.stringify({
    git: [view?.git?.branch ?? null, view?.git?.head ?? null, view?.git?.porcelain ?? null],
    subtask: s ? [s.id, s.status ?? null, s.engineer_workflow_id ?? null, s.commit ?? null, s.pr_url ?? null, s.closed_at ?? null] : null,
    child: c ? childTuple(subtaskId, c, opts) : null,
    ...(rebind ? { rebind } : {}),
  })).digest('hex');
}

/**
 * The semantic state the no-progress rule compares. Stop hooks snapshot every
 * turn end, so raw bytes and `updated_at` change without progress; only the
 * fields a step is meant to move are hashed. Landing results are left out:
 * they come from the network, not from state.
 */
export function fingerprint(view, opts = {}) {
  const m = view?.macro;
  const macro = m
    ? {
      id: m.id,
      archived: m.archived === true,
      phase: m.fm?.current_phase ?? null,
      marker: m.fm?.terminal_marker === true,
      approval: [m.fm?.plan_approval_status ?? null, m.fm?.plan_approval_plan_hash ?? null],
      gate: m.fm?.awaiting_owner_gate ?? null,
      subtasks: (m.fm?.plan?.subtasks ?? []).map((s) => [
        s?.id, s?.status, s?.engineer_workflow_id ?? null, s?.commit ?? null, s?.pr_url ?? null, s?.closed_at ?? null,
      ]),
      events: progressEvents(m.fm?.host_history),
    }
    : null;
  const children = Object.keys(view?.children ?? {}).sort().map((id) => childTuple(id, view.children[id], opts));
  return createHash('sha256').update(JSON.stringify({
    git: [view?.git?.branch ?? null, view?.git?.head ?? null, view?.git?.porcelain ?? null],
    macro,
    children,
    foreign: view?.foreign?.id ?? null,
  })).digest('hex');
}

// ---------------------------------------------------------------------------
// decide

const subtasksOf = (view) => (Array.isArray(view?.macro?.fm?.plan?.subtasks) ? view.macro.fm.plan.subtasks : []);
const gateReason = (gate) => (OWNER_GATES.includes(gate) ? `awaiting-owner:${gate}` : null);

// The entry-brief guard (ADR-0063 D4 owner-choice row). Entry-brief 1.0
// carries no next_step rows (S7 has not shipped), so the driver composes the
// step itself (D8 = a) and uses the brief only to refuse a branch whose
// sources are uncertain or competing.
// The sources an entry-brief skipped, as runtime names them
// (runtime-entry-brief-1.0 `skipped_sources`: {source, kind, reason}, each a
// closed code, `kind` null for a generic source and `reason` null for a code
// outside the reader's registry, which runtime prints `unclassified`): one
// `source[/kind]: reason` each, at most the schema's eleven. An entry of any
// other shape is dropped; a brief from a runtime that names none yields ''.
const BRIEF_CODE_RE = /^[a-z][a-z0-9-]{0,63}$/;
const SKIPPED_MAX = 11;
export function skippedSourcesText(brief) {
  const list = Array.isArray(brief?.skipped_sources) ? brief.skipped_sources : [];
  const code = (x) => typeof x === 'string' && BRIEF_CODE_RE.test(x);
  const named = list.slice(0, SKIPPED_MAX)
    .filter((x) => x && typeof x === 'object' && code(x.source) && (x.kind === null || code(x.kind)) && (x.reason === null || code(x.reason)))
    .map((x) => `${x.source}${x.kind ? `/${x.kind}` : ''}: ${x.reason ?? 'unclassified'}`);
  return named.join(', ');
}

function briefGuard(view) {
  if (view.briefError) return `entry-brief failed (${view.briefError}); refusing to run without it`;
  const brief = view.brief;
  if (!brief) return 'entry-brief returned no brief';
  if (brief.disposition === 'indeterminate') {
    const skipped = skippedSourcesText(brief);
    return `entry-brief is indeterminate (the branch moved while it read, or a source it could not read could outrank the rest)${skipped ? `; skipped: ${skipped}` : ''}`;
  }
  if (brief.disposition === 'no-branch-context') return 'entry-brief reports no branch context (detached HEAD)';
  if (brief.disposition === 'owner-choice-required') {
    const live = (brief.rows ?? []).filter((r) =>
      (r?.source === 'persona-workflow' || r?.source === 'macro-active') && r?.state === 'active');
    if (live.length >= 2) {
      return `entry-brief: ${live.length} live workflows compete on this branch (${live.map((r) => r.id ?? '<invalid id>').join(', ')})`;
    }
    if (live.some((r) => r.id === null)) return 'entry-brief: a live workflow on this branch has an invalid id';
    return null;
  }
  if (brief.disposition === 'lead') {
    const cmd = brief.leading?.command;
    if (!ALLOWED_LEAD_COMMANDS.includes(cmd)) {
      return `entry-brief leads ${JSON.stringify(cmd ?? null)}, which is not a step this run takes`;
    }
    return null;
  }
  return `entry-brief disposition ${JSON.stringify(brief.disposition)} is not one this driver knows`;
}

/**
 * Classify one in_progress subtask from its engineer child. Returns
 * { kind: 'active' | 'done' | 'done-no-commit' | 'waiting' | 'halt', ... }.
 * `active` carries either a step or a judgment halt (`judgment: true`), which
 * an owner's --next may replace; any other halt stands.
 */
function classify(subtask, child, landing, verify = null) {
  const id = subtask.id;
  const stop = (reason, detail, extra = {}) => ({ kind: 'halt', halt: halt(reason, detail, { subtaskId: id, ...extra }) });
  if (!child) return stop('owner-choice', `subtask ${id} is in_progress but was not observed`);
  const rel = child.relPath ?? child.path ?? null;
  const where = rel ? ` (${rel})` : '';
  switch (child.location) {
    case 'error':
      return stop('owner-choice', `subtask ${id}: its engineer workflow could not be read: ${child.detail}`);
    case 'unrecorded':
      return stop('owner-choice', `subtask ${id} is in_progress with no engineer workflow recorded or active on ${subtask.branch}`);
    case 'missing':
      return stop('owner-choice', `subtask ${id} records engineer workflow ${child.workflow_id}, which is neither active nor archived`);
    case 'ambiguous':
      return stop('owner-choice', `subtask ${id}: more than one archived file holds engineer workflow ${child.workflow_id}`);
    case 'linkage-mismatch':
      return stop('owner-choice', `subtask ${id}: the engineer workflow${where} does not belong to this attempt: ${child.detail}`, { pointer: rel });
    case 'active':
    case 'archived':
      break;
    default:
      return stop('owner-choice', `subtask ${id}: unknown engineer workflow location ${child.location}`);
  }

  const pointerOf = (anchor) => (rel ? `${rel}#${anchor}` : null);
  if (child.location === 'active') {
    if (child.awaiting_owner?.gate) {
      const reason = gateReason(child.awaiting_owner.gate);
      if (!reason) return stop('owner-choice', `subtask ${id}: unknown owner gate ${child.awaiting_owner.gate}`);
      return stop(reason, `subtask ${id} waits for the owner (${child.awaiting_owner.gate})`, { pointer: child.awaiting_owner.pointer ?? pointerOf('next_step') });
    }
    if (child.workflow_type === 'start') {
      return stop('owner-choice', `subtask ${id}: ${child.workflow_id} is an /engineer:start workflow, which stays interactive (ADR-0063 D3)`, { pointer: rel });
    }
    if (child.parent_detached === true) {
      return stop('owner-choice', `subtask ${id}: ${child.workflow_id} was detached from its macro (finalize or abort stopped before archiving it)`, { pointer: rel });
    }
    if ((child.pending_ensemble ?? 0) > 0) {
      return stop('owner-choice', `subtask ${id}: a peer ensemble is still pending (${(child.pending_runs ?? []).join(', ') || 'unknown run'}); let it finish, or settle it from its run ledger with the persona's peer-runner.mjs settle --run-id <id>, which records how the run went (failed, ledger_missing, when its ledger is gone)`, { pointer: pointerOf('pending_ensemble') });
    }
    const ns = child.next_step;
    // ADR-0068 Decision 5, item 11 — after the gates and the pending peer,
    // which a child in either state needs whatever its next step, and before
    // the commit recovery below and the owner-decision and confidence rules:
    // a verify child is never routed to a commit, the recovery of a commit
    // begun included, whatever wrote the file (an older persona, a hand edit).
    // A commit begun beside a pending request is a state no current writer
    // leaves, so the owner judges it. The halt is the run's (`runWide`, scope
    // 'run'): a run with lanes starts nothing beside it.
    // ADR-0068 Decision 5, items 2, 6 and 10 — with the run offering
    // verification, a request at HIGH (or at MEDIUM, ADR-0072 Decision 1)
    // yields the driver's verification step, or, once the journal holds its
    // batch ended failed or with no evidence, the requesting verb, which reads
    // the results; at LOW it halts low-confidence before anything runs. A run
    // that offers none halts.
    // C168 (implementation note 2026-11-03) — unless the owner's forced step
    // ran a batch of this very request (`vf.forced`, from the driver's
    // journal, never the persona's record): the owner's word authorizes its
    // checks and the resume of its requesting verb, so the rest of this
    // branch applies as at HIGH. The on_pass a pass makes the next step is
    // judged on its own confidence below.
    const vf = verify?.facts?.[id] ?? null;
    if (ns?.kind === 'verify') {
      const label = `verify @ ${ns.confidence}`;
      if (verify?.offered !== true) {
        return { kind: 'halt', runWide: true, halt: halt('owner-choice', verifyRefusalText(id, label, verify?.why ?? null), { subtaskId: id, pointer: pointerOf('next_step'), scope: 'run' }) };
      }
      if (!CONFIDENCES.includes(ns.confidence)) return stop('owner-choice', `subtask ${id}: next step ${JSON.stringify(ns)} is outside the closed enums`);
      // ADR-0072 Decision 1, item 1 — a request at MEDIUM runs its checks as
      // one at HIGH does: they are the driver's own, run with no LLM and
      // writing nothing to the tree, so running them decides nothing the owner
      // would. Only LOW halts before anything runs, unless the owner forced it.
      const ownerForced = typeof vf?.forced?.batch_id === 'string' && vf.forced.request_id === child.verify?.request_id;
      if (!checksRun(ns.confidence) && !ownerForced) {
        return { kind: 'active', judgment: true, halt: halt('low-confidence', `subtask ${id}: ${label}: the requested checks are not run at LOW`, { subtaskId: id, pointer: pointerOf('next_step') }) };
      }
      if (vf?.resume && vf.resume.request_id === child.verify?.request_id && VERBS.includes(vf.resume.verb)) {
        return { kind: 'active', step: { kind: 'verb', verb: vf.resume.verb, subtaskId: id, branch: child.branch, resume: 'verify' } };
      }
      return { kind: 'active', step: { kind: 'verify', subtaskId: id, branch: child.branch } };
    }
    // The outcome table (ADR-0063 S3+S4 note): a live file in a commit phase
    // is an interrupted commit (beginCommit leaves phase-7-commit and keeps the
    // old next step) or a commit whose archive did not run. /engineer:commit
    // recovers both, so neither follows the stale next step, nor the P7 guard
    // below: the commit an answered request's on_pass began keeps the
    // request's answer, and its own commit changed the tree the guard reads.
    // C163 A1b — the review gate holds every way to the commit: this
    // recovery, and the commit and done steps below.
    const held = reviewHalt(id, child, pointerOf('review_attempts'));
    if (child.current_phase === 'phase-7-commit'
      || (child.terminal_marker === true && COMMIT_SURFACE_PHASES.has(child.current_phase))) {
      if (held) return { kind: 'active', judgment: true, halt: held };
      // The commit gate: an interrupted commit is taken up only when the
      // driver admitted it on the lane's content as it is now (its own commit
      // moved HEAD, so the tree digest no longer says), or the suite's
      // evidence holds for the tree now, or the lane holds no change (the
      // command then only closes the workflow). A judgment halt: the owner's
      // forced verb replaces it.
      const missing = suiteGate(verify, vf?.suite);
      if (missing !== null && !recovers(child, vf?.suite)) {
        return { kind: 'active', judgment: true, halt: halt('owner-choice', `subtask ${id}: its commit was interrupted, and the lane is not as the driver admitted that commit (${missing}); look at the lane, then force the verb that ends with the final verification (--next /engineer:<verb>)`, { subtaskId: id, pointer: pointerOf('next_step') }) };
      }
      // The step carries the fact it was decided on, as every gated commit
      // does: the admission compares the lane with it. `admitted`: taken up
      // on the content of the commit's own admission, whose record stands.
      return { kind: 'active', step: { kind: 'commit', subtaskId: id, branch: child.branch, recovery: true, ...gateRecord(verify, vf?.suite, missing !== null) } };
    }
    // P7 — a request a batch of this driver answered: its on_pass is taken
    // only while the lane's tree is the one the batch passed on; otherwise
    // (or when the answer is not one the journal holds) the requesting verb
    // resumes. It holds until the next worker's first write clears the step.
    if (vf?.guard && ns && child.verify?.answered_by === vf.guard.batch_id && VERBS.includes(vf.guard.verb)) {
      return { kind: 'active', step: { kind: 'verb', verb: vf.guard.verb, subtaskId: id, branch: child.branch, resume: 'verify' } };
    }
    if (!ns) {
      return { kind: 'active', judgment: true, halt: halt('owner-choice', `subtask ${id}: no next step is recorded — the last verb did not finish (its Phase 0 clears next_step)`, { subtaskId: id, pointer: pointerOf('next_step') }) };
    }
    if (!NEXT_STEP_KINDS.includes(ns.kind) || !CONFIDENCES.includes(ns.confidence)
      || (ns.kind === 'verb' && !VERBS.includes(ns.verb))) {
      return stop('owner-choice', `subtask ${id}: next step ${JSON.stringify(ns)} is outside the closed enums`);
    }
    const label = `${ns.kind}${ns.verb ? `:${ns.verb}` : ''} @ ${ns.confidence}`;
    if (ns.kind === 'owner-decision') {
      return { kind: 'active', judgment: true, halt: halt('owner-decision', `subtask ${id}: the last verb asks the owner to decide (${label})`, { subtaskId: id, pointer: pointerOf('next_step') }) };
    }
    // ADR-0072 Decision 1 — LOW always halts, and MEDIUM halts for a verb; a
    // commit or a done at MEDIUM runs only on the evidence settledCommit
    // reads, and then goes through the review gate and the commit gate below
    // as one at HIGH does.
    if (ns.confidence !== 'HIGH') {
      const unsettled = ns.confidence === 'MEDIUM' && (ns.kind === 'commit' || ns.kind === 'done')
        ? settledCommit(ns, child, verify, vf?.suite) : '';
      if (unsettled !== null) {
        return { kind: 'active', judgment: true, halt: halt('low-confidence', `subtask ${id}: ${label}${unsettled ? `: ${unsettled} (ADR-0072 Decision 1)` : ''}`, { subtaskId: id, pointer: pointerOf('next_step') }) };
      }
    }
    if (ns.kind === 'verb') return { kind: 'active', step: { kind: 'verb', verb: ns.verb, subtaskId: id, branch: child.branch } };
    // commit and done both run /engineer:commit, which commits whatever the
    // tree holds: the gate holds both (a done over a clean tree only closes,
    // and the owner's acceptance lets it).
    if (held) return { kind: 'active', judgment: true, halt: held };
    // The commit gate, at the route every verb takes to the commit: without
    // the suite's evidence for the tree as it is, the lane's last verb is
    // resumed once to end with the final verification; a second time on the
    // same tree is no progress. A done over a tree with no change only
    // closes, and needs none.
    const missing = suiteGate(verify, vf?.suite);
    if (missing !== null && !(ns.kind === 'done' && vf?.suite?.dirty === false)) {
      if (vf?.suite?.resumed === true) {
        return { kind: 'active', judgment: true, halt: halt('no-progress', `subtask ${id}: ${label}: the commit gate resumed a verb on this tree already to end with the final verification, and ${missing}`, { subtaskId: id, pointer: pointerOf('next_step') }) };
      }
      if (!VERBS.includes(child.verb)) {
        return { kind: 'active', judgment: true, halt: halt('owner-choice', `subtask ${id}: ${label}: the commit gate holds it (${missing}), and the workflow names no verb to resume`, { subtaskId: id, pointer: pointerOf('next_step') }) };
      }
      return { kind: 'active', step: { kind: 'verb', verb: child.verb, subtaskId: id, branch: child.branch, resume: 'final-verify', gate: { tree: vf?.suite?.tree ?? null, why: missing } } };
    }
    // A commit settled at MEDIUM carries the critique outcome it was decided
    // on: a run with lanes admits it only while the lane's fresh look shows
    // that outcome still current and clean (scheduler.mjs, the admission).
    const settled = ns.confidence === 'MEDIUM'
      ? { critique: { run: child.critique.run ?? null, review_attempt: child.critique.review_attempt ?? null, reviewed_tree: child.critique.reviewed_tree } }
      : {};
    return { kind: 'active', step: { kind: 'commit', subtaskId: id, branch: child.branch, ...gateRecord(verify, vf?.suite), ...settled } };
  }

  // Archived.
  if (child.terminal_marker !== true || !ENGINEER_TERMINAL_PHASES.includes(child.current_phase)) {
    return stop('owner-choice', `subtask ${id}: engineer workflow ${child.workflow_id} was archived without finishing (phase ${child.current_phase ?? 'unknown'}) — detached or archived by hand`, { pointer: rel });
  }
  if (child.current_phase === 'close-complete') {
    return { kind: 'done-no-commit', step: { kind: 'done-no-commit', subtaskId: id, engineerWorkflowId: child.workflow_id } };
  }
  // commit-complete is /engineer:commit's outcome. summary- and fix-complete
  // are an interactive verb's end that a Stop archived after HEAD moved: work
  // committed outside /engineer:commit. Either way the merged pull request is
  // what completes the subtask, so both go through the landing check.
  const viaStop = child.current_phase !== 'commit-complete';
  if (!landing) return stop('owner-choice', `subtask ${id}: its landing was not checked`);
  if (landing.error) return stop('owner-choice', `subtask ${id}: resolve-landing failed: ${landing.error}`);
  // C163 A2b (ADR-0069 Decision 3) — what landed is not what was reviewed: it
  // has landed, and only the owner says what follows. Nothing else stops here: a
  // landing that cannot be compared proves nothing, and done records that.
  if (landing.ok === true && landing.landed_review?.state === 'different') {
    const paths = (landing.landed_review.failures ?? []).map((f) => f.path);
    return stop('owner-choice', `subtask ${id}: what landed at ${landing.commit} is not the change reviewed (${paths.slice(0, 8).join(', ')}${paths.length > 8 ? `, and ${paths.length - 8} more` : ''}); review what landed and fix it forward, then record it with /orchestrator:done ${id} --accept-landed-change <reason>`, { pointer: rel });
  }
  if (landing.ok === true) return { kind: 'done', step: { kind: 'done', subtaskId: id } };
  if (landing.reason === 'no_pr' || landing.reason === 'not_merged') {
    return {
      kind: 'waiting',
      waiting: {
        subtaskId: id, branch: subtask.branch, reason: landing.reason, detail: landing.detail ?? '',
        engineerWorkflowId: child.workflow_id ?? null,
        // C163 A1b — each review outcome of the subtask's workflow, for the
        // landing-ready report and the awaiting-landing halt.
        ...(child.review ? { review: reviewRecord(child.review) } : {}),
        ...(viaStop ? { note: `${child.workflow_id} was archived by a Stop hook after an interactive ${child.current_phase}; check that ${subtask.branch} carries the work` } : {}),
      },
    };
  }
  return stop('owner-choice', `subtask ${id}: landing refused (${landing.reason}): ${landing.detail ?? ''}`);
}

// ADR-0068 Decision 5, items 10 and 11 — a run that does not offer
// verification (the installed persona lacks the capability, or the
// repository's baseline has no declaration) halts on a child whose next step
// is `verify` (classify): the cause is the run's footing, not the lane's, so
// the halt is run-wide, and a relaunch that offers it goes on with no release.
// Never routed to a commit, whatever its confidence.
function verifyRefusalText(id, label, why) {
  return `subtask ${id}: its next step is ${label}: the step asks the driver to run the checks it requested, ` +
    `and this run does not offer verification${why ? ` (${why})` : ''} (ADR-0068 Decision 5, items 10 and 11). ` +
    'Relaunch once the run offers it, or run the requested checks and the subtask\'s next verb interactively';
}

function landingList(waiting, integrationBranch) {
  return waiting.map((w) => {
    const safe = isSafeBranch(w.branch) && isSafeBranch(integrationBranch);
    const commands = !safe
      ? []
      : w.reason === 'no_pr'
        ? [`git push -u origin ${w.branch}`, `gh pr create --base ${integrationBranch} --head ${w.branch} --fill`]
        : [];
    const notes = [w.note, safe ? null : 'the branch name holds characters outside [A-Za-z0-9._/-]; push it by hand'].filter(Boolean);
    return { ...w, commands, note: notes.length ? notes.join('; ') : null };
  });
}

/**
 * ADR-0067 Decision 7 — the subtasks committed and not landed, as the
 * `awaiting-landing` halt lists them: each in_progress subtask whose engineer
 * workflow is archived terminal, not close-complete, and whose landing check
 * answered `no_pr` or `not_merged`. The driver's landing-ready event
 * (landing-ready.mjs) reads this list, so the event and the halt never
 * disagree about what waits.
 */
export function waitingToLand(view) {
  const waiting = subtasksOf(view).filter((s) => s?.status === 'in_progress')
    .map((s) => classify(s, view.children?.[s.id], view.landing?.[s.id]))
    .filter((c) => c.kind === 'waiting')
    .map((c) => c.waiting);
  return landingList(waiting, view?.macro?.fm?.git_baseline?.branch ?? null);
}

// Every live engineer workflow that claims the macro must be the active child
// of an in_progress subtask. A dispatch interrupted between creating the
// child and recording in_progress leaves a claim behind a pending subtask;
// dispatching anything then would run beside it. Every problem, each with the
// plan subtask it names, or null for one that names none (the claims could
// not be listed, a workflow claims an id the plan does not hold).
function claimProblems(view, subtasks) {
  if (view.claimsError) return [{ subtaskId: null, detail: `the engineer workflows claiming this macro could not be listed: ${view.claimsError}` }];
  const problems = [];
  for (const c of view.claims ?? []) {
    const s = subtasks.find((x) => x?.id === c.originating_subtask);
    const child = s ? view.children?.[s.id] : null;
    if (!s) {
      problems.push({ subtaskId: null, detail: `engineer workflow ${c.id} (${c.relPath}) claims subtask ${c.originating_subtask ?? '?'}, which is not in the plan` });
    } else if (s.status !== 'in_progress') {
      problems.push({
        subtaskId: s.id,
        detail: `engineer workflow ${c.id} (${c.relPath}) claims subtask ${s.id}, which is ${s.status}: a dispatch stopped before it recorded the subtask in progress, or the workflow outlived its subtask; ` +
          `re-attach it with /orchestrator:next ${s.id}, or archive it with /engineer:resume on ${c.branch}`,
      });
    } else if (child?.path !== c.path) {
      problems.push({ subtaskId: s.id, detail: `engineer workflow ${c.id} (${c.relPath}) claims subtask ${s.id}, whose active child is ${child?.workflow_id ?? 'none'}` });
    }
  }
  return problems;
}

// The serial run halts on the first claim problem, whatever it names.
const claimProblem = (view, subtasks) => claimProblems(view, subtasks)[0]?.detail ?? null;

/**
 * ADR-0063 D4 — decide the next step.
 *
 * @param view  the observer's view (observe.mjs)
 * @param ctx   { runId, macroId (pinned), forced ({kind,…} from parseForcedStep, the first step only),
 *               finalizeAttempted }
 * @returns {{outcome:'step', step} | {outcome:'halt', reason, detail, pointer?, subtaskId?, waiting?}
 *          | {outcome:'completed', detail}}
 */
function decideStep(view, ctx = {}) {
  if (view.macroLookupError) return halt('owner-choice', `macro lookup failed: ${view.macroLookupError}`);
  const macro = view.macro;
  if (!macro) {
    const where = view.git?.branch ? `on, or referenced by a subtask of, branch ${view.git.branch}` : 'here';
    return halt('owner-choice', `no active macro is ${where}: name one with --macro <id>, or plan one with /orchestrator:plan, review it, approve it with /orchestrator:approve, then relaunch`);
  }
  if (!isSafeMacroId(macro.id)) return halt('owner-choice', `macro id ${JSON.stringify(macro.id)} is not a macro workflow id`);
  const subtasks = subtasksOf(view);
  const macroPlan = `${macro.relPath ?? macro.path}#macro-plan`;
  const approval = view.ready?.approval;
  const unapproved = () => {
    const state = !approval ? 'no approval facts were read'
      : approval.status === 'pending' ? `the plan is pending approval (${macro.fm?.awaiting_owner_gate ?? 'no gate'})`
        : approval.status === 'approved' ? 'the plan changed since it was approved'
          : 'the plan has no approval recorded';
    return halt('plan-unapproved', `${state}; review it and approve it with /orchestrator:approve --workflow=${macro.id}`,
      { pointer: macro.fm?.awaiting_owner_pointer ?? macroPlan });
  };
  const approved = approval?.status === 'approved' && approval?.hash_ok === true;

  if (macro.archived) {
    // Success is the archived macro (the last /orchestrator:done
    // auto-terminalizes it, and that worker's Stop archives it) — but only for
    // the plan the owner approved: a plan edited during the last step is
    // archived all the same.
    const open = subtasks.filter((s) => s?.status !== 'completed');
    if (macro.fm?.terminal_marker !== true || subtasks.length === 0 || open.length > 0) {
      return halt('owner-choice', `macro ${macro.id} was archived (phase ${macro.fm?.current_phase ?? 'unknown'}) with ` +
        `${open.length ? open.map((s) => `${s?.id}=${s?.status}`).join(', ') : 'no subtasks'} not completed`, { pointer: macro.relPath ?? macro.path });
    }
    if (view.readyError) return halt('owner-choice', `next-ready failed on the archived macro: ${view.readyError}`);
    if (!approved) {
      const h = unapproved();
      return { ...h, detail: `macro ${macro.id} completed and was archived, but ${h.detail}` };
    }
    if (macro.fm?.awaiting_owner_gate) {
      return halt(gateReason(macro.fm.awaiting_owner_gate) ?? 'owner-choice', `macro ${macro.id} completed and was archived with an owner gate set (${macro.fm.awaiting_owner_gate})`, { pointer: macro.fm.awaiting_owner_pointer ?? macroPlan });
    }
    return { outcome: 'completed', detail: `macro ${macro.id} is archived with every subtask completed` };
  }

  const guard = briefGuard(view);
  if (guard) return halt('owner-choice', guard);
  if (view.git?.detached || !view.git?.branch) return halt('owner-choice', 'HEAD is detached; switch to a branch');
  if (view.readyError) return halt('owner-choice', `next-ready failed: ${view.readyError}`);
  if (!approved) return unapproved();
  if (macro.fm?.awaiting_owner_gate) {
    const reason = gateReason(macro.fm.awaiting_owner_gate) ?? 'owner-choice';
    return halt(reason, `the macro waits for the owner (${macro.fm.awaiting_owner_gate})`, { pointer: macro.fm.awaiting_owner_pointer ?? macroPlan });
  }
  if (macro.fm?.terminal_marker === true) {
    return halt('owner-choice', `macro ${macro.id} is terminal but still active: a Stop archive gate kept it (for example an active engineer child); the driver never archives`, { pointer: macro.relPath ?? macro.path });
  }
  const claim = claimProblem(view, subtasks);
  if (claim) return halt('owner-choice', claim);
  if (view.foreign) {
    return halt('owner-choice', `the engineer workflow active on ${view.git.branch} (${view.foreign.id}) does not belong to this macro's run (${view.foreign.detail})`, { pointer: view.foreign.relPath ?? view.foreign.path });
  }

  // Classify every in_progress subtask.
  const classified = subtasks.filter((s) => s?.status === 'in_progress').map((s) => ({
    subtask: s, ...classify(s, view.children?.[s.id], view.landing?.[s.id], ctx.verify ?? null),
  }));
  const active = classified.filter((c) => c.kind === 'active');
  if (active.length > 1) {
    return halt('owner-choice', `more than one subtask has an active engineer workflow (${active.map((c) => c.subtask.id).join(', ')})`);
  }

  // Gates, errors and landing refusals stand whatever the owner's --next says.
  for (const c of classified) {
    if (c.kind === 'halt') return c.halt;
  }

  // The owner's --next (consumed by the first step of a run) replaces the
  // policy's choice of step and the judgment halts of the subtask it names —
  // nothing else: every guard above, every gate or error, and the step's own
  // prerequisites still apply.
  const forced = ctx.forced ?? null;
  let forcedTarget = null;
  if (forced) {
    const applies = forcedApplies(forced, { view, subtasks, classified, active, verify: ctx.verify ?? null });
    if (applies.halt) return applies.halt;
    forcedTarget = applies;
  }
  const bypassed = (c) => forcedTarget !== null && c.subtask.id === forcedTarget.subtaskId && c.judgment === true;

  for (const c of active) {
    if (c.halt && !bypassed(c)) return c.halt;
  }

  if (forcedTarget) return finishForced(forcedTarget, view);

  for (const c of classified) {
    if (c.kind === 'done' || c.kind === 'done-no-commit') return step(c.step.kind, { ...c.step });
  }
  if (active.length === 1) {
    const s = active[0].step;
    if (s.branch !== view.git.branch) {
      return halt('owner-choice', `subtask ${s.subtaskId}'s engineer workflow is on ${s.branch}, but ${view.git.branch} is checked out; switch to ${s.branch} and relaunch (the driver never switches branches itself)`, { subtaskId: s.subtaskId });
    }
    return step(s.kind, { ...s });
  }

  const ready = view.ready?.ready;
  if (ready) {
    if (!isSafeSubtaskId(ready.id)) {
      return halt('owner-choice', `the next ready subtask id ${JSON.stringify(ready.id)} holds characters outside [A-Za-z0-9._-]`);
    }
    if (!view.git.clean) return dirtyTree(view, ready.id);
    return step('dispatch', { subtaskId: ready.id, verb: ready.verb ?? null });
  }

  if (view.ready?.reason === 'all_terminal') {
    const open = subtasks.filter((s) => s?.status !== 'completed');
    if (open.length > 0) {
      return halt('owner-choice', `every subtask is terminal, but not all completed: ${open.map((s) => `${s.id}=${s.status}`).join(', ')}`);
    }
    if (ctx.finalizeAttempted) return halt('owner-choice', `/orchestrator:finalize ran, but macro ${macro.id} is still active`, { pointer: macro.relPath ?? macro.path });
    return step('finalize', {});
  }

  const waiting = waitingToLand(view);
  if (waiting.length > 0) {
    const integration = macro.fm?.git_baseline?.branch ?? null;
    return halt('awaiting-landing',
      `${waiting.length} subtask(s) wait for their pull request to merge into ${integration}: ` +
        `${waiting.map((w) => `${w.subtaskId} (${w.branch}, ${w.reason})`).join(', ')}`,
      { waiting });
  }

  if (view.ready?.reason === 'empty_plan') return halt('owner-choice', `macro ${macro.id} has no subtasks`);
  const facts = (view.ready?.readiness ?? []).map((r) => `${r.id}=${r.status}${r.waiting_on?.length ? ` waiting on ${r.waiting_on.join(',')}` : ''}`);
  return halt('owner-choice', `nothing is dispatchable (${view.ready?.reason ?? 'unknown'}): ${facts.join('; ') || 'no facts'}`);
}

function dirtyTree(view, id) {
  const lines = String(view.git.porcelain ?? '').split('\n').filter(Boolean);
  return halt('dirty-tree', `the working tree is not clean before dispatching ${id}: ${lines.slice(0, 5).join('; ')}${lines.length > 5 ? ` (+${lines.length - 5})` : ''}`, { subtaskId: id });
}

// A forced step goes through the prerequisites its automatic twin has.
function forcedApplies(forced, { view, subtasks, classified, active, verify = null }) {
  const nope = (why) => ({ halt: halt('owner-choice', `--next does not apply: ${why}`) });
  switch (forced.kind) {
    case 'verb':
    case 'commit': {
      if (active.length !== 1) return nope(`/engineer:${forced.kind === 'commit' ? 'commit' : forced.verb} needs exactly one active engineer workflow; there are ${active.length}`);
      const child = view.children?.[active[0].subtask.id];
      // C163 A1b — the owner's --next replaces the review gate's halt with a
      // verb (a new review), never with the commit it holds back.
      if (forced.kind === 'commit' && child?.review?.held) return nope(`subtask ${active[0].subtask.id}: ${reviewHeldText(child.review, child)}`);
      // The commit gate holds the owner's forced commit too: the owner's way
      // past it is the verb that ends with the final verification.
      const fact = verify?.facts?.[active[0].subtask.id]?.suite ?? null;
      if (forced.kind === 'commit') {
        const missing = suiteGate(verify, fact);
        if (missing !== null && !recovers(child, fact)) return nope(gateRefusalText(active[0].subtask.id, missing));
      }
      return { kind: forced.kind, verb: forced.verb, subtaskId: active[0].subtask.id, branch: child?.branch ?? active[0].subtask.branch, ...(forced.kind === 'commit' ? gateRecord(verify, fact, suiteGate(verify, fact) !== null) : {}) };
    }
    case 'verify': {
      if (active.length !== 1) return nope(`verify needs exactly one active engineer workflow; there are ${active.length}`);
      const child = view.children?.[active[0].subtask.id];
      if (child?.next_step?.kind !== 'verify') return nope(`subtask ${active[0].subtask.id}'s next step is ${nsLabel(child?.next_step ?? null)}, not verify`);
      if (active[0].halt && !active[0].judgment) return { halt: active[0].halt };
      return { kind: 'verify', subtaskId: active[0].subtask.id, branch: child.branch ?? active[0].subtask.branch, rerun: true };
    }
    case 'dispatch': {
      if (active.length > 0) return nope(`subtask ${active[0].subtask.id} still has an active engineer workflow`);
      const id = forced.subtaskId ?? view.ready?.ready?.id ?? null;
      if (!id) return nope('no subtask is ready and none was named');
      const s = subtasks.find((x) => x?.id === id);
      if (!s) return nope(`subtask ${id} is not in the plan`);
      if (s.status !== 'pending') return nope(`subtask ${id} is ${s.status}, not pending`);
      const done = new Set(subtasks.filter((x) => x?.status === 'completed').map((x) => x.id));
      const waitingOn = (Array.isArray(s.blocked_by) ? s.blocked_by : []).filter((d) => !done.has(d));
      if (waitingOn.length) return nope(`subtask ${id} waits on ${waitingOn.join(', ')}, which have not landed`);
      return { kind: 'dispatch', subtaskId: id, verb: s.verb ?? null };
    }
    default:
      return nope(`unknown step kind ${forced.kind}`);
  }
}

function finishForced(t, view) {
  if (t.kind === 'dispatch' && !view.git.clean) return dirtyTree(view, t.subtaskId);
  if ((t.kind === 'verb' || t.kind === 'commit' || t.kind === 'verify') && t.branch !== view.git.branch) {
    return halt('owner-choice', `subtask ${t.subtaskId}'s engineer workflow is on ${t.branch}, but ${view.git.branch} is checked out`, { subtaskId: t.subtaskId });
  }
  const { kind, ...rest } = t;
  return step(kind, { ...rest, forced: true });
}

// ---------------------------------------------------------------------------
// Lanes (ADR-0067 Decision 6)

/**
 * The checks that read a checkout, run on the checkout a step runs in: the
 * entry-brief guard, the detached-HEAD halt and the foreign-workflow check.
 * With lanes, a lane's view before each of its steps, and the driver's
 * checkout's before each done or finalize, which run there. A halt, or null.
 */
export function checkoutProblem(view) {
  const guard = briefGuard(view);
  if (guard) return halt('owner-choice', `${view.repoRoot ? `${view.repoRoot}: ` : ''}${guard}`);
  if (view.git?.detached || !view.git?.branch) return halt('owner-choice', `HEAD is detached${view.repoRoot ? ` in ${view.repoRoot}` : ''}; switch to a branch`);
  if (view.foreign) {
    return halt('owner-choice', `the engineer workflow active on ${view.git.branch} (${view.foreign.id}) does not belong to this macro's run (${view.foreign.detail})`, { pointer: view.foreign.relPath ?? view.foreign.path });
  }
  return null;
}

const activeChildren = (view, subtasks) => subtasks
  .filter((s) => s?.status === 'in_progress' && view.children?.[s.id]?.location === 'active')
  .map((s) => s.id);

/**
 * `--next` with lanes (Forced resume): each pair `{lane, step}` — `lane` the
 * subtask id `--lane` named, or null — is judged on its lane alone. A verb or
 * the commit needs that lane's child active; a dispatch needs no active child
 * on that subtask, which is pending with every predecessor completed. With
 * more than one active child, a pair without `--lane` is refused. Returns
 * { forced: Map<subtaskId, step> } or { halt }.
 */
export function forcedForLanes(pairs, view, verify = null) {
  const subtasks = subtasksOf(view);
  const active = activeChildren(view, subtasks);
  const forced = new Map();
  const nope = (why) => ({ halt: halt('owner-choice', `--next does not apply: ${why}`) });
  for (const p of pairs ?? []) {
    const f = p?.step;
    let id = p?.lane ?? null;
    if (id === null) {
      if (active.length > 1) return nope(`${active.length} engineer workflows are active (${active.join(', ')}); name the lane with --lane <subtask-id>`);
      if (f?.kind === 'dispatch') {
        id = f.subtaskId ?? subtaskReadiness(subtasks).find((r) => r.ready)?.id ?? null;
        if (!id) return nope('no subtask is ready and none was named');
      } else {
        if (active.length === 0) return nope(`/engineer:${f?.kind === 'commit' ? 'commit' : f?.verb} needs an active engineer workflow; there is none`);
        id = active[0];
      }
    }
    if (f?.kind === 'dispatch' && f.subtaskId && f.subtaskId !== id) return nope(`--lane ${id} and /orchestrator:next ${f.subtaskId} name different subtasks`);
    if (forced.has(id)) return nope(`more than one --next names the lane ${id}`);
    const s = subtasks.find((x) => x?.id === id);
    if (!s) return nope(`subtask ${id} is not in the plan`);
    switch (f?.kind) {
      case 'verb':
      case 'commit':
        if (!active.includes(id)) return nope(`subtask ${id} has no active engineer workflow`);
        if (f.kind === 'commit' && view.children[id].review?.held) return nope(`subtask ${id}: ${reviewHeldText(view.children[id].review, view.children[id])}`);
        if (f.kind === 'commit') {
          const fact = verify?.facts?.[id]?.suite ?? null;
          const missing = suiteGate(verify, fact);
          if (missing !== null && !recovers(view.children[id], fact)) return nope(gateRefusalText(id, missing));
        }
        forced.set(id, { kind: f.kind, ...(f.kind === 'verb' ? { verb: f.verb } : {}), subtaskId: id, branch: view.children[id].branch ?? s.branch });
        break;
      case 'verify':
        if (!active.includes(id)) return nope(`subtask ${id} has no active engineer workflow`);
        if (view.children[id].next_step?.kind !== 'verify') return nope(`subtask ${id}'s next step is not verify`);
        forced.set(id, { kind: 'verify', subtaskId: id, branch: view.children[id].branch ?? s.branch, rerun: true });
        break;
      case 'dispatch': {
        if (active.includes(id)) return nope(`subtask ${id} still has an active engineer workflow`);
        if (s.status !== 'pending') return nope(`subtask ${id} is ${s.status}, not pending`);
        const waitingOn = subtaskReadiness(subtasks).find((r) => r.id === id)?.waiting_on ?? [];
        if (waitingOn.length) return nope(`subtask ${id} waits on ${waitingOn.join(', ')}, which have not landed`);
        forced.set(id, { kind: 'dispatch', subtaskId: id, verb: s.verb ?? null });
        break;
      }
      default:
        return nope(`unknown step kind ${f?.kind}`);
    }
  }
  return { forced };
}

/**
 * ADR-0067 Decision 6 — what a run with lanes may start now, judged from the
 * run-wide view (the macro, its children, claims and landing). The checks
 * that read a checkout are the caller's (`checkoutProblem`, on the checkout
 * each step runs in).
 *
 * ctx: { inFlight: Set<subtaskId> with a step in flight, a done's own
 *        included (left alone until it ends: excluded from classification,
 *        readiness and the claim check), parked: Set<subtaskId> whose lane is
 *        parked (ADR-0068 Decision 1, item 2: left out as a lane in flight is,
 *        and holding no capacity), driverBusy (a done or finalize in
 *        flight: the macro's terminal marker waits for it), lanes: Map<subtaskId, lane>
 *        the run holds, started: Set<subtaskId> whose lane's worker stepped
 *        in this run (a verification batch is no worker), forced: Map<subtaskId, step> (forcedForLanes), finalizeAttempted }
 *
 * Returns { outcome: 'completed' } | a run-wide halt (approval, a macro gate,
 * the terminal marker, a claim that names no subtask of the plan; each
 * `scope: 'run'`) | { outcome: 'lanes', driverStep, laneSteps, laneHalts,
 * waiting, idle }:
 *   driverStep — a done, done-no-commit or finalize, in the driver's checkout, or null;
 *   laneSteps  — dispatch, verb and commit steps, forced first, then in plan
 *                order, each with `lane: true`, `newLane` (the lane's first
 *                step in this run: the throttle gates it) and `needsLane` (no
 *                lane is held for it: one is created once the step is admitted);
 *   laneHalts  — one subtask's halt each (a gate, an error, a judgment halt,
 *                a claim problem that names it), which parks its lane, and the
 *                aggregate halts that name no lane (`scope: 'run'`), which
 *                drain the run (`haltScope`). A subtask halted here has no
 *                step in this decision and is not ready in it;
 *   waiting    — the subtasks committed and waiting to land, which hold no capacity;
 *   idle       — the halt to record when nothing can start and nothing is in flight.
 */
function decideLanesStep(view, ctx = {}) {
  const runHalt = (reason, detail, extra = {}) => halt(reason, detail, { ...extra, scope: 'run' });
  if (view.macroLookupError) return runHalt('owner-choice', `macro lookup failed: ${view.macroLookupError}`);
  const macro = view.macro;
  if (!macro) return runHalt('owner-choice', 'no macro was found: a run with lanes needs --macro <id>');
  if (!isSafeMacroId(macro.id)) return runHalt('owner-choice', `macro id ${JSON.stringify(macro.id)} is not a macro workflow id`);
  // An archived macro is judged as a serial run judges it; decide() reads no
  // checkout before that. Every halt it gives names no lane.
  if (macro.archived) {
    const d = decide(view, { finalizeAttempted: ctx.finalizeAttempted });
    return d.outcome === 'halt' ? { ...d, scope: 'run' } : d;
  }
  const inFlight = ctx.inFlight ?? new Set();
  const parked = ctx.parked ?? new Set();
  const lanes = ctx.lanes ?? new Map();
  const started = ctx.started ?? new Set();
  const forced = ctx.forced ?? new Map();
  const subtasks = subtasksOf(view);
  const macroPlan = `${macro.relPath ?? macro.path}#macro-plan`;
  // Left alone in this decision: a step in flight, or a parked lane.
  const away = (id) => inFlight.has(id) || parked.has(id);

  // Run-wide, before any lane's step.
  if (view.readyError) return runHalt('owner-choice', `next-ready failed: ${view.readyError}`);
  const approval = view.ready?.approval;
  if (!(approval?.status === 'approved' && approval?.hash_ok === true)) {
    const state = !approval ? 'no approval facts were read'
      : approval.status === 'pending' ? `the plan is pending approval (${macro.fm?.awaiting_owner_gate ?? 'no gate'})`
        : approval.status === 'approved' ? 'the plan changed since it was approved'
          : 'the plan has no approval recorded';
    return runHalt('plan-unapproved', `${state}; review it and approve it with /orchestrator:approve --workflow=${macro.id}`, { pointer: macro.fm?.awaiting_owner_pointer ?? macroPlan });
  }
  if (macro.fm?.awaiting_owner_gate) {
    return runHalt(gateReason(macro.fm.awaiting_owner_gate) ?? 'owner-choice', `the macro waits for the owner (${macro.fm.awaiting_owner_gate})`, { pointer: macro.fm.awaiting_owner_pointer ?? macroPlan });
  }
  // The last done marks the macro terminal before its worker's Stop hook
  // archives it: while a done or finalize is in flight the marker is that
  // step's transient state, judged once the step has ended.
  if (macro.fm?.terminal_marker === true && !ctx.driverBusy) {
    return runHalt('owner-choice', `macro ${macro.id} is terminal but still active: a Stop archive gate kept it (for example an active engineer child); the driver never archives`, { pointer: macro.relPath ?? macro.path });
  }
  // ADR-0068 Decision 1, item 1: a claim problem that names a subtask of the
  // plan is that lane's; one that names none is run-wide.
  const problems = claimProblems({ ...view, claims: (view.claims ?? []).filter((c) => !away(c?.originating_subtask)) }, subtasks);
  const unnamed = problems.find((p) => p.subtaskId === null);
  if (unnamed) return runHalt('owner-choice', unnamed.detail);

  const order = new Map(subtasks.map((s, i) => [s?.id, i]));
  const out = { outcome: 'lanes', driverStep: null, laneSteps: [], laneHalts: [], waiting: [], idle: null };
  // Halted in this decision: no step, and not ready (R3).
  const halted = new Set();
  for (const p of problems) {
    if (halted.has(p.subtaskId)) continue;
    halted.add(p.subtaskId);
    // The claiming workflow lies outside the lane's fingerprint: only the
    // owner's release picks the lane up (Decision 1, item 3).
    out.laneHalts.push(halt('owner-choice', p.detail, { subtaskId: p.subtaskId, releaseOnly: true, claim: true }));
  }
  const laneStep = (st, id) => ({ ...st, lane: true, newLane: !started.has(id), needsLane: !lanes.has(id) });
  const done = [];
  const waiting = [];
  // A classified halt of the run's (a verify child, ADR-0068 Decision 5,
  // item 10) is never a lane's: the run halts on it, and no step of another
  // lane, forced or not, starts beside it.
  let runWide = null;
  for (const s of subtasks) {
    if (s?.status !== 'in_progress' || away(s.id) || halted.has(s.id)) continue;
    const c = classify(s, view.children?.[s.id], view.landing?.[s.id], ctx.verify ?? null);
    if (c.kind === 'halt' && c.runWide) { runWide ??= c.halt; continue; }
    if (c.kind === 'halt') { out.laneHalts.push(c.halt); continue; }
    if (c.kind === 'done' || c.kind === 'done-no-commit') { done.push(c.step); continue; }
    if (c.kind === 'waiting') { waiting.push(c.waiting); continue; }
    const f = forced.get(s.id);
    // C163 A1b — a forced commit judged when the run began meets the review
    // gate again at each decision: an outcome recorded since holds it too.
    if (f?.kind === 'commit' && view.children?.[s.id]?.review?.held) {
      out.laneHalts.push(reviewHalt(s.id, view.children[s.id], view.children[s.id].relPath ? `${view.children[s.id].relPath}#review_attempts` : null));
      continue;
    }
    // The commit gate, judged again at each decision as the review gate is:
    // a tree edited since the run began holds the forced commit too.
    if (f?.kind === 'commit') {
      const fact = ctx.verify?.facts?.[s.id]?.suite ?? null;
      const missing = suiteGate(ctx.verify ?? null, fact);
      if (missing !== null && !recovers(view.children?.[s.id], fact)) {
        out.laneHalts.push(halt('owner-choice', `--next does not apply: ${gateRefusalText(s.id, missing)}`, { subtaskId: s.id }));
        continue;
      }
      out.laneSteps.push(laneStep({ ...f, forced: true, ...gateRecord(ctx.verify ?? null, fact, missing !== null) }, s.id));
      continue;
    }
    if (f && f.kind !== 'dispatch') { out.laneSteps.push(laneStep({ ...f, forced: true }, s.id)); continue; }
    if (c.halt) { out.laneHalts.push(c.halt); continue; }
    const lane = lanes.get(s.id);
    if (lane && c.step.branch !== lane.branch) {
      out.laneHalts.push(halt('owner-choice', `subtask ${s.id}'s engineer workflow is on ${c.step.branch}, but its lane ${lane.path} holds ${lane.branch}`, { subtaskId: s.id }));
      continue;
    }
    out.laneSteps.push(laneStep(c.step, s.id));
  }
  if (runWide) return runWide;
  for (const r of subtaskReadiness(subtasks)) {
    if (!r.ready || away(r.id) || halted.has(r.id)) continue;
    if (!isSafeSubtaskId(r.id)) {
      out.laneHalts.push(runHalt('owner-choice', `the ready subtask id ${JSON.stringify(r.id)} holds characters outside [A-Za-z0-9._-]`));
      continue;
    }
    const s = subtasks.find((x) => x?.id === r.id);
    out.laneSteps.push(laneStep({ kind: 'dispatch', subtaskId: r.id, verb: s?.verb ?? null, ...(forced.get(r.id)?.kind === 'dispatch' ? { forced: true } : {}) }, r.id));
  }
  out.laneSteps.sort((a, b) => (a.forced === true ? 0 : 1) - (b.forced === true ? 0 : 1) || (order.get(a.subtaskId) ?? 0) - (order.get(b.subtaskId) ?? 0));
  out.waiting = landingList(waiting, macro.fm?.git_baseline?.branch ?? null);

  const quiet = inFlight.size === 0 && !ctx.driverBusy;
  if (!ctx.driverBusy && done.length > 0) {
    out.driverStep = done[0];
  } else if (quiet && view.ready?.reason === 'all_terminal') {
    const open = subtasks.filter((s) => s?.status !== 'completed');
    if (open.length > 0) {
      out.laneHalts.push(runHalt('owner-choice', `every subtask is terminal, but not all completed: ${open.map((s) => `${s.id}=${s.status}`).join(', ')}`));
    } else if (ctx.finalizeAttempted) {
      out.laneHalts.push(runHalt('owner-choice', `/orchestrator:finalize ran, but macro ${macro.id} is still active`, { pointer: macro.relPath ?? macro.path }));
    } else {
      out.driverStep = { kind: 'finalize' };
    }
  }

  if (out.waiting.length > 0) {
    const integration = macro.fm?.git_baseline?.branch ?? null;
    out.idle = halt('awaiting-landing',
      `${out.waiting.length} subtask(s) wait for their pull request to merge into ${integration}: ` +
        `${out.waiting.map((w) => `${w.subtaskId} (${w.branch}, ${w.reason})`).join(', ')}`,
      { waiting: out.waiting });
  } else if (view.ready?.reason === 'empty_plan' || subtasks.length === 0) {
    out.idle = halt('owner-choice', `macro ${macro.id} has no subtasks`);
  } else {
    const facts = subtaskReadiness(subtasks).map((r) => `${r.id}=${r.status}${r.waiting_on?.length ? ` waiting on ${r.waiting_on.join(',')}` : ''}`);
    out.idle = halt('owner-choice', `nothing is dispatchable: ${facts.join('; ') || 'no facts'}`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Halt scopes and kept parks (ADR-0068 Decision 1)

// The causes that drain a run with lanes whatever code or subtask a halt
// carries (Decision 1, item 1). The others are marked `scope: 'run'` where
// they arise: a gate on the macro, a halt that names no lane, the run's
// footing, a step outside every lane, the driver's own checkout, a worker
// group that outlived SIGKILL.
export const RUN_WIDE_REASONS = Object.freeze(['version-drift', 'budget', 'plan-unapproved']);

/**
 * A halt's scope in a run with lanes: 'interrupted' (it aborts), 'run' (it
 * drains the run) or 'lane' (it parks its subtask's lane). The closed list
 * wins over the code; then a halt marked run-wide at its source; then one
 * that names no subtask of the plan in `view`, which has no lane to park.
 */
export function haltScope(h, view) {
  if (h?.reason === 'interrupted') return 'interrupted';
  if (RUN_WIDE_REASONS.includes(h?.reason) || h?.scope === 'run') return 'run';
  const id = h?.subtaskId ?? null;
  if (id === null || !subtasksOf(view).some((s) => s?.id === id)) return 'run';
  return 'lane';
}

// The version of what a kept park's fingerprint hashes: a park taken by
// another version is never compared, and never resumes by itself (Decision 1,
// item 3). Raise it whenever parkFingerprint's input changes. 3: the
// rebinding facts (ADR-0068 Decision 8) — a park an older run kept beside a
// record it did not read is not compared with one that reads it. 4: the
// review gate's facts (C163 A1b, childTuple) — a park kept before them, whose
// child's latest review outcome blocks, would otherwise compare `changed` and
// resume without the owner. 5: the critique outcome (ADR-0072 Decision 1,
// childTuple) — a park kept before it, whose child holds one, would
// otherwise compare `changed` and resume without the owner.
export const PARK_FINGERPRINT_VERSION = 5;

/**
 * A park's fingerprint: the lane's fingerprint, its peer bookkeeping included:
 * a lane parked on a pending peer ensemble is resolved by settling it, which
 * changes only that bookkeeping.
 * `form` 'lane' reads the lane's own look; 'no-worktree' (no worktree at the
 * lane's path) reads a look of the driver's checkout, with the subtask's
 * branch tip in the main repository and the absence of a worktree in place of
 * the lane's git.
 */
export function parkFingerprint(view, subtaskId, { form, branch = null, branchTip = null }) {
  if (form === 'lane') return laneFingerprint(view, subtaskId, { words: true });
  return laneFingerprint({ ...view, git: { branch, head: branchTip, porcelain: 'no worktree' } }, subtaskId, { words: true });
}

/**
 * A kept park against the fingerprint taken now: 'unchanged', 'changed', or
 * 'incomparable' — a record kept by another fingerprint version, a park whose
 * cause lies outside the fingerprint (`release_only`), or no fingerprint on
 * either side. Only 'changed' resumes the lane by itself. A worktree that
 * appeared or went at the lane's path (another form) is a change.
 */
export function compareKept(record, { fingerprint: fp, form }) {
  if (record?.release_only === true) return 'incomparable';
  if (record?.fingerprint_version !== PARK_FINGERPRINT_VERSION) return 'incomparable';
  if (typeof record.fingerprint !== 'string' || typeof fp !== 'string') return 'incomparable';
  if (record.form !== form) return 'changed';
  return record.fingerprint === fp ? 'unchanged' : 'changed';
}

// ---------------------------------------------------------------------------
// Proposals (ADR-0067 Decision 8, items 1 and 5)
//
// A halt on a conflict gate carries the bounded consensus round proposed
// before the owner decides: `{kind: 'consensus', command, pointer}` in its
// `proposals`, with the checked subtask id (null for the macro's) and the gate
// it is for, so a run with lanes names the lane of each. Display only — the
// driver never runs it. The command is
// rendered from closed parts: the gate, the record's home (an engineer or
// orchestrator one, as the observer found the file), the checked workflow or
// macro id, and the run id the gate records, checked against its alphabet. It
// is given only while the task file is current: the gate records the run,
// ensemble_results holds that run with the verdict conflict, and the file
// exists. No stored text becomes a command (R5).

const CONSENSUS_RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const CONSENSUS_HOMES = Object.freeze({
  engineer: ['/.agentic-plugins/state/engineer/consensus/', '/.claude/agentic-engineer/consensus/'],
  orchestrator: ['/.agentic-plugins/state/orchestrator/consensus/', '/.claude/agentic-orchestrator/consensus/'],
});
const pathWord = (p) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`);

function consensusEntry({ id, idOk, facts, plugin, subtaskId, gate }) {
  if (!idOk || !facts) return null;
  const { run_id: runId, conflict_runs: runs, task } = facts;
  if (typeof runId !== 'string' || !CONSENSUS_RUN_ID_RE.test(runId)) return null;
  if (!Array.isArray(runs) || !runs.includes(runId)) return null;
  if (!task || task.exists !== true || typeof task.path !== 'string' || !task.path.startsWith('/')) return null;
  const name = `${id}.${runId}.md`;
  if (!CONSENSUS_HOMES[plugin].some((home) => task.path.endsWith(`${home}${name}`))) return null;
  return {
    kind: 'consensus',
    command: `/runtime:consensus plan --task-file ${pathWord(task.path)} --peers claude,codex --max-rounds 2`,
    pointer: typeof task.relPath === 'string' ? task.relPath : task.path,
    subtask_id: subtaskId,
    gate,
  };
}

/**
 * The proposals a halt carries, from the view it was decided on: an engineer
 * child's `decide-conflict` or `peer-conflict`, or the macro's
 * `plan-conflict` (halted `plan-unapproved`). Empty otherwise.
 */
export function consensusProposals(view, d) {
  if (d?.outcome !== 'halt') return [];
  if (d.reason === 'awaiting-owner:decide-conflict' || d.reason === 'awaiting-owner:peer-conflict') {
    const c = isSafeSubtaskId(d.subtaskId) ? view?.children?.[d.subtaskId] : null;
    if (!c || c.location !== 'active' || `awaiting-owner:${c.awaiting_owner?.gate}` !== d.reason) return [];
    const e = consensusEntry({
      id: c.workflow_id, idOk: ENGINEER_ID_RE.test(c.workflow_id ?? ''), facts: c.consensus, plugin: 'engineer',
      subtaskId: d.subtaskId, gate: c.awaiting_owner.gate,
    });
    return e ? [e] : [];
  }
  const m = view?.macro;
  if ((d.reason === 'plan-unapproved' || d.reason === 'awaiting-owner:plan-conflict')
    && m && !m.archived && m.fm?.awaiting_owner_gate === 'plan-conflict') {
    const e = consensusEntry({ id: m.id, idOk: isSafeMacroId(m.id), facts: m.consensus, plugin: 'orchestrator', subtaskId: null, gate: 'plan-conflict' });
    return e ? [e] : [];
  }
  return [];
}

export function withProposals(d, view) {
  const proposals = consensusProposals(view, d);
  return proposals.length > 0 ? { ...d, proposals } : d;
}

/**
 * The proposals of `held` that are current in `view`: each judged again, as a
 * halt on its gate would be. A run with lanes reports what it met only after
 * this, from a look taken as it ends, so a gate cleared or a task file
 * retired while the run drained proposes nothing.
 */
export function currentProposals(view, held) {
  return (held ?? []).flatMap((p) => (p?.kind === 'consensus' && typeof p.gate === 'string'
    ? consensusProposals(view, { outcome: 'halt', reason: `awaiting-owner:${p.gate}`, subtaskId: p.subtask_id })
    : []));
}

/** Each proposal once, by its command: a run's halt and its lane carry the same one. */
export function proposalsOnce(list) {
  const seen = new Set();
  return list.filter((p) => !seen.has(p.command) && seen.add(p.command));
}

/**
 * What a run with lanes reports, as it ends, of the proposals it met: each
 * lane's (`lanes`, the report's entries, rewritten in place) and, when the run
 * halts (`d`), its halt's and every lane's, once each. Whether the run halts or
 * completes, each is judged again from one look taken as it ends
 * (`lookNow`, called only when a proposal is held): a gate cleared or a task
 * file retired while the run went on proposes nothing, and a look that fails
 * confirms nothing. Returns the halt with its proposals, or `d` unchanged.
 */
export async function proposalsAtEnd(lookNow, d, lanes) {
  const held = [...(d?.proposals ?? []), ...lanes.flatMap((l) => l.proposals ?? [])];
  if (held.length === 0) return d;
  const fresh = await lookNow();
  const current = (ps) => (fresh?.lookError ? [] : currentProposals(fresh, ps));
  for (const l of lanes) if (l.proposals) l.proposals = current(l.proposals);
  return d ? { ...d, proposals: proposalsOnce(current(held)) } : d;
}

// ADR-0067 Decision 8 — what the owner is proposed to run before deciding,
// and for which subtask's gate or the macro's; the run never runs it.
export function proposalLines(proposals) {
  const lines = [];
  for (const p of proposals ?? []) {
    const what = p?.gate ? ` for ${p.subtask_id ? `subtask ${p.subtask_id}` : 'the macro'} (${p.gate})` : '';
    if (p?.kind === 'consensus') lines.push(`  proposed${what}, for the owner to run before deciding: a bounded consensus round, ${p.command}`);
    else lines.push(`  proposed${what} (${p?.kind}): ${p?.command}`);
    if (p?.pointer) lines.push(`    pointer: ${p.pointer}`);
  }
  return lines;
}

/** ADR-0063 D4 — decide the next step (decideStep); a halt carries its proposals. */
export function decide(view, ctx = {}) {
  const d = decideStep(view, ctx);
  return d.outcome === 'halt' ? withProposals(d, view) : d;
}

/** ADR-0067 Decision 6 — decide what lanes may start (decideLanesStep); each halt carries its proposals. */
export function decideLanes(view, ctx = {}) {
  const d = decideLanesStep(view, ctx);
  if (d.outcome === 'halt') return withProposals(d, view);
  if (d.outcome !== 'lanes') return d;
  return {
    ...d,
    laneHalts: d.laneHalts.map((h) => withProposals(h, view)),
    idle: d.idle ? withProposals(d.idle, view) : d.idle,
  };
}

// ---------------------------------------------------------------------------
// verifyStep

const STEP_REPORT_OUTCOMES = Object.freeze(['completed', 'needs_owner', 'failed']);

/**
 * The --json-schema each worker answers with (owner decision D11: a
 * cross-check). `workflow` names the engineer workflow whose state the report
 * echoes, so a verb step's report is compared with that workflow's
 * `next_step_*` — never with the macro-level proposal /orchestrator:next
 * prints when it ends.
 */
export const STEP_REPORT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    outcome: { type: 'string', enum: [...STEP_REPORT_OUTCOMES] },
    workflow: { type: ['string', 'null'] },
    next_step: {
      anyOf: [
        { type: 'null' },
        {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: [...NEXT_STEP_KINDS] },
            verb: { enum: [...VERBS, null] },
            confidence: { type: 'string', enum: [...CONFIDENCES] },
          },
          required: ['kind', 'verb', 'confidence'],
          additionalProperties: false,
        },
      ],
    },
    awaiting_owner: { enum: [...STORED_OWNER_GATES, 'duplicate-workflow', null] },
    summary: { type: 'string', maxLength: 400 },
    // C127 (ADR-0063 D5, amendment of 2026-10-13): true while the worker
    // still waits on a background task's notification, false once this
    // report is its last. A finished report ends the step even with
    // background tasks pending (worker.mjs).
    waiting_on_background: { type: 'boolean' },
  },
  required: ['outcome', 'workflow', 'next_step', 'awaiting_owner', 'summary', 'waiting_on_background'],
  additionalProperties: false,
});

const NEXT_STEP_KEYS = new Set(['kind', 'verb', 'confidence']);
const REPORT_KEYS = new Set(STEP_REPORT_SCHEMA.required);
const isPlainObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

/**
 * What makes a step report fall short of STEP_REPORT_SCHEMA, or null: the
 * schema's checks, field by field, at run time. The host closes a step on a
 * report only when every required field is valid, so a partial or malformed
 * report never ends a step early.
 */
export function stepReportProblem(r) {
  if (!isPlainObject(r)) return 'not an object';
  for (const k of Object.keys(r)) if (!REPORT_KEYS.has(k)) return `an unknown field ${k}`;
  for (const k of REPORT_KEYS) if (!Object.hasOwn(r, k)) return `no ${k}`;
  if (!STEP_REPORT_OUTCOMES.includes(r.outcome)) return 'outcome';
  if (r.workflow !== null && typeof r.workflow !== 'string') return 'workflow';
  if (r.next_step !== null) {
    const ns = r.next_step;
    if (!isPlainObject(ns) || Object.keys(ns).some((k) => !NEXT_STEP_KEYS.has(k)) || ![...NEXT_STEP_KEYS].every((k) => Object.hasOwn(ns, k))) return 'next_step';
    if (!NEXT_STEP_KINDS.includes(ns.kind) || !(ns.verb === null || VERBS.includes(ns.verb)) || !CONFIDENCES.includes(ns.confidence)) return 'next_step';
  }
  if (!(r.awaiting_owner === null || r.awaiting_owner === 'duplicate-workflow' || STORED_OWNER_GATES.includes(r.awaiting_owner))) return 'awaiting_owner';
  if (typeof r.summary !== 'string' || r.summary.length > 400) return 'summary';
  if (typeof r.waiting_on_background !== 'boolean') return 'waiting_on_background';
  return null;
}

/** Whether a step report is the worker's last: valid in every field, and not waiting on background work. */
export function reportSaysFinished(r) {
  return stepReportProblem(r) === null && r.waiting_on_background === false;
}

const RUNS_A_VERB = new Set(['dispatch', 'verb']);

function stateGates(view) {
  const gates = new Set();
  if (view?.macro?.fm?.awaiting_owner_gate) gates.add(view.macro.fm.awaiting_owner_gate);
  for (const c of Object.values(view?.children ?? {})) if (c?.awaiting_owner?.gate) gates.add(c.awaiting_owner.gate);
  return gates;
}

function laneGates(view, subtaskId) {
  const gates = new Set();
  if (view?.macro?.fm?.awaiting_owner_gate) gates.add(view.macro.fm.awaiting_owner_gate);
  const gate = view?.children?.[subtaskId]?.awaiting_owner?.gate;
  if (gate) gates.add(gate);
  return gates;
}

const nsLabel = (ns) => (ns ? `${ns.kind}${ns.verb ? `:${ns.verb}` : ''} @ ${ns.confidence}` : 'none');
const subtaskIn = (view, id) => subtasksOf(view).find((s) => s?.id === id) ?? null;

// What each step must leave behind (beyond "something changed"). A step that
// changes bookkeeping but not its outcome would otherwise pass the
// fingerprint and repeat — an archive the Stop hook keeps refusing, say.
function postcondition(s, before, after) {
  const id = s.subtaskId ?? null;
  const child = id ? after?.children?.[id] : null;
  switch (s.kind) {
    case 'dispatch': {
      const st = subtaskIn(after, id);
      if (st?.status === 'in_progress' && child?.location === 'active') return null;
      return `the dispatch left subtask ${id} ${st?.status ?? 'missing'} with ${child ? `a ${child.location}` : 'no'} engineer workflow`;
    }
    case 'commit': {
      if (!child || child.location !== 'active') return null;
      if (child.awaiting_owner?.gate) return null;
      if (after?.git?.head && after.git.head !== before?.git?.head) return null;
      return `the commit step left subtask ${id}'s workflow active (${child.current_phase}) with no new commit and no owner gate${s.recovery ? ' — the archive the Stop hook should run did not run; its archive_gate line in the worker stream names why' : ''}`;
    }
    case 'done':
    case 'done-no-commit': {
      const st = subtaskIn(after, id);
      // A done step is dispatched for a landing: completed with no commit, the
      // worker took --no-commit, which records no landing and so no comparison
      // of it (ADR-0069 Decision 3). Only the driver's own done-no-commit step,
      // or the owner, completes a subtask that way. Checked before the archived
      // macro passes: done of the last subtask archives the macro, whose view
      // still carries the plan's subtasks (critique of 2026-11-08, fifth pass,
      // MAJOR 3).
      if (s.kind === 'done' && st?.status === 'completed' && !st.commit) return `the done step completed subtask ${id} with no landed commit (a --no-commit completion, which is the driver's done-no-commit step or the owner's)`;
      if (after?.macro?.archived) return null;
      if (st?.status !== 'completed') return `/orchestrator:done left subtask ${id} ${st?.status ?? 'missing'}`;
      return null;
    }
    case 'finalize':
      return after?.macro?.archived ? null : `/orchestrator:finalize left macro ${after?.macro?.id ?? '?'} active`;
    default:
      return null;
  }
}

/**
 * What the look after a step could not read, of what verifyStep compares: the
 * macro, its readiness, or the step's own subtask's engineer workflow (a child
 * read as `{location: 'error', detail}`). A phrase, or null. Such a look cannot
 * list the step's peer runs either, so a run that halts on it keeps its
 * open-run record for the next run's cleanup (scheduler.mjs, driver.mjs).
 */
export function afterUnread(after, subtaskId) {
  if (after?.macroLookupError) return `could not read the macro (${after.macroLookupError})`;
  if (after?.readyError) return `could not read the macro's readiness (${after.readyError})`;
  const child = subtaskId ? after?.children?.[subtaskId] : null;
  if (child?.location === 'error') return `could not read subtask ${subtaskId}'s engineer workflow (${child.detail ?? 'no detail'})`;
  return null;
}

/**
 * Judge a step that ran. Returns null to continue, or a halt.
 *
 * @param args.step     the step that ran
 * @param args.worker   the worker's result (worker.mjs)
 * @param args.before   the view the step was decided from
 * @param args.after    the view observed after it
 *
 * A step's peak context is recorded, never judged: a step's size is an
 * observation (ADR-0063 D7, amendment of 2026-10-13).
 */
export function verifyStep({ step: s, worker: w, before, after }) {
  // Before anything else: the run cannot go on beside what is left.
  // With lanes it drains the run, in any lane (ADR-0068 Decision 1, item 1).
  // C181 — or beside a step scope its teardown did not read gone.
  if (lingers(w)) return halt('worker-failed', lingeringDetail(w), { scope: 'run' });
  if (w.aborted === 'interrupted') return halt('interrupted', 'the owner interrupted the run');
  if (w.aborted === 'compaction-imminent') return halt('compaction-imminent', 'a PreCompact hook event appeared in the worker stream; the step was aborted');
  if (w.aborted === 'timeout') return halt('worker-failed', `the step exceeded its wall clock (${w.timeoutSec ?? '?'} s) and its process group was killed`);
  // ADR-0068 Decision 3, item 8 — with the stall detector on, a stalled step
  // ends as a timed-out one does; its detail names the stall and the wait.
  if (w.aborted === 'stalled') return halt('worker-failed', w.abortDetail ?? 'the step stalled and its process group was killed');
  if (w.aborted === 'provenance') return halt(w.abortReason ?? 'version-drift', w.abortDetail ?? 'the worker loaded plugins other than the ones this run pinned');
  if (w.aborted) return halt('worker-failed', `the step was aborted (${w.aborted})`);
  if (w.spawnError) return halt('worker-failed', `the worker could not start: ${w.spawnError}`);
  if (!w.lastResult) return halt('worker-failed', `the worker exited ${w.exitCode ?? w.signal ?? '?'} without a result${w.stderrTail ? `: ${w.stderrTail.slice(-200)}` : ''}`);
  // C127: a step the host closed on its finished report (still the last
  // result) ended there, its leftovers torn down: how the worker then exited
  // (a signal of that teardown, say) is not the step's failure. Only that
  // close: the close after every task ended never sets closedOnReport.
  const closedByReport = w.closedOnReport === true && w.lastResult.is_error !== true;
  if ((w.exitCode !== 0 && !closedByReport) || w.lastResult.is_error === true) {
    return halt('worker-failed', `exit=${w.exitCode ?? w.signal} result=${w.lastResult.subtype ?? 'error'}${w.stderrTail ? ` ${w.stderrTail.slice(-200)}` : ''}`);
  }

  // Owner decision D11: the worker's own report can only stop the run.
  const r = w.report;
  const summary = String(r?.summary ?? '').slice(0, 300);
  if (!r || typeof r !== 'object') return halt('owner-choice', 'the worker returned no step report, so its result cannot be cross-checked');
  if (r.outcome === 'failed') {
    // Still a failed step, whose peers the run cancels (its reason decides
    // that), with the review record when the gate is why (C163 A1b).
    const held = reviewHaltAfterCommitStep(s, before, after, null);
    return halt('worker-failed', `the worker reports failure: ${summary}${held ? `; ${held.detail}` : ''}`, held ? { subtaskId: held.subtaskId, pointer: held.pointer, review: held.review } : {});
  }
  // A last report that still waits, from a worker that exited: the wait it
  // names never ended in a report, so what the step did is not known (C127).
  if (r.waiting_on_background === true) {
    return halt('owner-choice', `the worker's last report says it still waits on background work, but the worker exited: ${summary}`, { subtaskId: s.subtaskId ?? null });
  }
  // A look that could not read what the checks below compare is reported as
  // what it is, before a cross-check or a postcondition reports what it could
  // not see as the step's failure (C92).
  // The macro or its readiness unread is the run's; the step's own child
  // unread, its lane's (ADR-0068 Decision 1, item 1).
  const unread = afterUnread(after, s.subtaskId ?? null);
  if (unread) {
    const runWide = Boolean(after?.macroLookupError || after?.readyError);
    return halt('owner-choice', `the look after the step ${unread}, so the step's result could not be verified: ${summary}`, { subtaskId: s.subtaskId ?? null, ...(runWide ? { scope: 'run' } : {}) });
  }
  // A step in a lane answers for its lane: the macro's gate and its own
  // child's, never another lane's (ADR-0067 Decision 6).
  const gates = s.lane ? laneGates(after, s.subtaskId) : stateGates(after);
  if (r.awaiting_owner && !gates.has(r.awaiting_owner)) {
    return halt('owner-choice', `the worker reports ${r.awaiting_owner}, but the state records ${gates.size ? [...gates].join(', ') : 'no owner gate'}: ${summary}`, { subtaskId: s.subtaskId ?? null });
  }
  const child = s.subtaskId ? after?.children?.[s.subtaskId] : null;
  // Before a report of the owner's being needed is checked against stored
  // gates: Phase 7's refusal over a held review stores none (C163 A1b).
  const reviewHeldAfter = reviewHaltAfterCommitStep(s, before, after, summary);
  if (reviewHeldAfter) return reviewHeldAfter;
  if (r.outcome === 'needs_owner' && !r.awaiting_owner && child?.next_step?.kind !== 'owner-decision') {
    return halt('owner-choice', `the worker reports that it needs the owner, but the state records no owner decision: ${summary}`, { subtaskId: s.subtaskId ?? null });
  }
  if (RUNS_A_VERB.has(s.kind) && child?.location === 'active') {
    const a = child.next_step;
    const b = r.next_step;
    const same = (a === null && b === null)
      || (a && b && a.kind === b.kind && (a.verb ?? null) === (b.verb ?? null) && a.confidence === b.confidence);
    if (r.workflow !== child.workflow_id || !same) {
      return halt('owner-choice', `the worker reports ${r.workflow ?? 'no workflow'} at next step ${nsLabel(b)}, but ${child.workflow_id} records ${nsLabel(a)}: ${summary}`, { subtaskId: s.subtaskId });
    }
  }

  const post = postcondition(s, before, after);
  if (post) return halt('owner-choice', post, { subtaskId: s.subtaskId ?? null });

  // A step in a lane is judged by its lane's fingerprint, the views' `git`
  // being the lane's (ADR-0067 Decision 6); any other by the run-wide one.
  // C163 — and by the content of the checkout's files, which an edit of a
  // file the porcelain status already lists moves where the fingerprint
  // does not.
  const unchanged = (s.lane
    ? laneFingerprint(before, s.subtaskId) === laneFingerprint(after, s.subtaskId)
    : fingerprint(before) === fingerprint(after)) && !contentMoved(before, after);
  if (unchanged) {
    return w.denials?.length
      ? halt('permission-denied', `no state changed, and the worker was denied: ${[...new Set(w.denials.map((d) => d.tool))].join(', ')}`, { subtaskId: s.subtaskId ?? null })
      : halt('no-progress', 'the step exited 0 and changed no state', { subtaskId: s.subtaskId ?? null });
  }
  return null;
}

/**
 * C127 — after the driver settled the peer runs a step closed on its report
 * left: whether the step changed nothing but that peer bookkeeping (a row
 * pending, then settled). Such a step passed verifyStep on the row alone,
 * and the next decision would repeat it. A halt, or null.
 */
export function peersOnlyProgress({ step: s, before, after }) {
  const opts = { withoutPeers: true };
  const unchanged = (s.lane
    ? laneFingerprint(before, s.subtaskId, opts) === laneFingerprint(after, s.subtaskId, opts)
    : fingerprint(before, opts) === fingerprint(after, opts)) && !contentMoved(before, after);
  return unchanged
    ? halt('no-progress', 'the step changed nothing but a peer run it left pending, which the run settled', { subtaskId: s.subtaskId ?? null })
    : null;
}

/**
 * C163 (ADR-0063, implementation note of 2026-11-04) — whether the content of
 * the checkout's files moved between two looks: both projected
 * (observe.mjs, lane-digest.mjs contentProjection) and different. A look that
 * could not project it leaves the no-progress rule as it was. It is a fact of
 * progress only, never a fingerprint's and never evidence of a verb's work.
 */
export function contentMoved(before, after) {
  const a = before?.git?.content;
  const b = after?.git?.content;
  return typeof a === 'string' && typeof b === 'string' && a !== b;
}

const verbLabel = (v) => (v ? `${v[0].toUpperCase()}${v.slice(1)}` : 'any verb');

/**
 * C163 (ADR-0063, implementation note of 2026-11-04) — the evidence a step
 * that runs an engineer verb must leave: a dispatch's first verb, and every
 * later verb step, a verification resumption included. Judged from the
 * child's phase notes as the observer read them (phase-evidence.mjs), never
 * from the worker's report: the body the look before the step read must be
 * the start of the body after it (the body is append-only), and what the step
 * appended must hold at least one `### Phase 1: <Verb> (synthesized)` section
 * of the step's verb with its synthesis or artifact. A verb that concludes
 * nothing changes records that in such a section and passes; a step that only
 * rewrote the next step halts, as a postcondition does (`owner-choice`, its
 * subtask, no pointer). A later verb step must leave its child active: under
 * autopilot only /engineer:commit closes a workflow, so a verb step after which
 * its subtask's child is gone, archived or no longer observed (its subtask
 * moved on, or the macro archived) halts too.
 *
 * Not judged: an owner-forced step (the owner named it), a verify step (it
 * runs no verb), and a step whose child now records an owner gate (the gate
 * halts the next decision for the owner). The drivers call it after the
 * peers a step left are settled (driver.mjs, scheduler.mjs), so that
 * accounting runs first. A halt, or null.
 */
export function stepEvidence({ step: s, before, after }) {
  if (!RUNS_A_VERB.has(s.kind) || s.forced === true) return null;
  const id = s.subtaskId ?? null;
  const child = id ? after?.children?.[id] : null;
  if (!child || child.location !== 'active') {
    // A dispatch's own postcondition already holds its child active.
    if (s.kind === 'dispatch') return null;
    return halt('owner-choice', `the /engineer:${s.verb} step left subtask ${id}'s engineer workflow ${child ? child.location : 'unobserved (the subtask is no longer in progress, or the macro was archived)'}; a verb step leaves its workflow active (only /engineer:commit closes it)`, { subtaskId: id });
  }
  if (child.awaiting_owner?.gate) return null;
  const wf = child.workflow_id ?? '?';
  const ev = child.evidence;
  if (!ev || !Array.isArray(ev.sections) || typeof ev.body !== 'string') {
    return halt('owner-choice', `the look after the step could not read the phase notes of ${wf} (${ev?.error ?? 'no evidence was read'}), so the step's work could not be verified`, { subtaskId: id });
  }
  const prior = before?.children?.[id];
  const same = !!prior && typeof prior.workflow_id === 'string' && prior.workflow_id === child.workflow_id
    && (prior.location === 'active' || prior.location === 'archived');
  // Only a dispatch starts from no notes: its child is new. A later verb step
  // continues the workflow the look before it read, so a child it cannot be
  // bound to (another workflow id, none observed, or one the look could not
  // read) leaves its old sections nothing to be told from. That a dispatch's
  // child is new is taken, not proved: a worker that brings back an archived
  // workflow as it passes on its old sections (a limit of the ADR note).
  if (!same && s.kind !== 'dispatch') {
    const was = prior ? `${prior.workflow_id ?? 'a workflow with no id'} (${prior.location})` : 'none';
    return halt('owner-choice', `the /engineer:${s.verb}${s.resume === 'verify' ? ' resumption after verification' : ' step'} ran on subtask ${id}'s engineer workflow ${was} as the look before it read it, and the look after it found ${wf}; a verb step continues its workflow, so its work could not be told from the notes that were there before it`, { subtaskId: id });
  }
  let base = '';
  if (same) {
    if (!prior.evidence || typeof prior.evidence.body !== 'string') {
      return halt('owner-choice', `the look before the step could not read the phase notes of ${wf} (${prior.evidence?.error ?? 'no evidence was read'}), so the step's work could not be verified`, { subtaskId: id });
    }
    base = prior.evidence.body;
  }
  if (!ev.body.startsWith(base)) {
    return halt('owner-choice', `the step changed phase notes of ${wf} that were there before it (the body is append-only), so its work could not be told from them`, { subtaskId: id });
  }
  const verb = s.verb ?? child.dispatched_verb ?? null;
  const fresh = ev.sections.filter((x) => x.start >= base.length && x.substantive === true && (verb === null || x.verb === verb));
  if (fresh.length > 0) return null;
  const what = s.kind === 'dispatch' ? `the dispatch of subtask ${id}` : `the /engineer:${s.verb}${s.resume === 'verify' ? ' resumption after verification' : ' step'}`;
  return halt('owner-choice', `${what} left no new "### Phase 1: ${verbLabel(verb)} (synthesized)" section with its synthesis or artifact in ${wf}; it changed the workflow's record (next step ${nsLabel(child.next_step)}) without the verb's work`, { subtaskId: id });
}
