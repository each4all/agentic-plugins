// COPIED from persona-pipeline — do not edit this copy.
// Source: persona-pipeline/files/scripts/lib/continue-check.mjs, byte for byte below these
// three lines; tests/scripts/test-orchestrator-peer-snapshot-parity.mjs checks it.
// ADR-0074 Decision 5, items 1 and 2, and Decision 2 (C2-continue-check) —
// whether an interactive chain moves on at a boundary: one pure reducer that
// every persona's `state.mjs continue-check` and the orchestrator's call with
// the facts their gatherers read, and the closed sets of its answer. It reads
// nothing and writes nothing: the gatherer reads the workflow once (one parsed
// snapshot) and the evidence beside it, and passes facts; this module decides,
// first match wins, and renders the answer's invocation, its one-line display
// command, its resume command and its session advice (lib/session-advice.mjs).
//
// The boundary matrix (what each boundary binds to, before any rule):
//
// | boundary      | evidence the step it follows completed                         | its own approvals                                      | transition             |
// |---------------|----------------------------------------------------------------|--------------------------------------------------------|------------------------|
// | verb          | a verb-chain workflow whose verb made its last write: the       | after decide: the direction (stays); after an engineer | verb:<v>, commit,      |
// |               | terminal marker set, with a next step recorded                  | plan compose: the plan approval's three records;       | close                  |
// |               |                                                                 | founder/designer compose, and their critique→refine:   |                        |
// |               |                                                                 | the owner's (stay)                                     |                        |
// | start-phase   | a start workflow at a phase its persona.json lifecycle declares | the phase's declared gate: direction-approval (stays), | phase:<id>, commit     |
// |               | (current_phase and verb), no run pending, and the newest         | plan-approval (the three records), owner-approval      |                        |
// |               | ensemble result that phase's verb's                              | (stays); the lifecycle's end: commit or owner-publish  |                        |
// | plan-approval | either spelling above of the plan's edge: a standalone plan     | the three records of Decision 3, item 2                | verb:<v>, phase:<id>   |
// |               | compose's last write, or a start at phase-3-verify              |                                                        |                        |
// | commit        | as verb or start-phase with commit as the next step              | review-hold, subject-rule-absent, staging-ask-user;    | commit                 |
// |               |                                                                 | then review-binding-inactive (until V1)                |                        |
// | close         | a verb's fresh `done` at HIGH with its rationale                 | Phase 7's classifier says close                        | close                  |
// | archive       | an owner-confirmed Phase 7 commit                                | workflowArchiveGate ready_to_archive                   | archive                |
// | close-done    | the close result (archived_to, close_reason) the close printed   | a macro child: the parent's subtask and basis          | done                   |
// | land          | (none in C2)                                                     | review-binding-inactive (until V1)                     | land                   |
// | macro-*       | the orchestrator's plan, approve, next and done                  | its owner gates; never continues in C2 (O3)             | none                   |
//
// Every boundary's facts reach the reducer through the same fields, so both
// spellings of an edge (a verb boundary whose next step is the commit, the
// commit boundary) meet the same rules.

import { isAbsolute } from 'node:path';

import { localizeCommand, sessionAdvice, sessionAdviceLines } from './session-advice.mjs';

export const CONTINUE_CHECK_VERSION = 1;

// The read-only git variables a persona's check sets on process.env while it
// runs (state.mjs continueCheck): checks that overlap in one process share
// this record, the first saving the values it found. Every persona's copy and
// the orchestrator's read one record, keyed on the process.
export const READ_ONLY_HOLDS = Symbol.for('agentic-plugins.continue-check.optional-locks');

/**
 * The environment a check's caller meant: `env` as given, unless it is the
 * live process.env (or omitted): then process.env while no check holds it,
 * and otherwise a copy with the values the first overlapping check found put
 * back. A caller about to change process.env itself copies what it gets. The runtime's level reads it, never the read-only
 * variables (a GIT_CONFIG_PARAMETERS it was not given reads as a checkout
 * override).
 */
export function callerEnvironment(env) {
  if (env !== undefined && env !== process.env) return env;
  const holds = globalThis[READ_ONLY_HOLDS];
  // No check holds the environment: process.env itself, whose lookup stays
  // the platform's (case-insensitive on Windows).
  if (!holds || !(holds.count > 0)) return process.env;
  const out = { ...process.env };
  for (const [k, v] of Object.entries(holds.prior ?? {})) {
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
}
export const DECISIONS = Object.freeze(['continue', 'stop']);
export const PERSONA_BOUNDARIES = Object.freeze(['verb', 'start-phase', 'plan-approval', 'commit', 'close', 'archive', 'close-done', 'land']);
export const MACRO_BOUNDARIES = Object.freeze(['macro-plan', 'macro-approve', 'macro-next', 'macro-done']);
export const BOUNDARIES = Object.freeze([...PERSONA_BOUNDARIES, ...MACRO_BOUNDARIES]);
// A transition is one of these kinds; `verb` and `phase` take their name
// after a colon (`verb:critique`, `phase:phase-4-implement`).
export const TRANSITION_KINDS = Object.freeze(['verb', 'phase', 'verify', 'commit', 'close', 'archive', 'land', 'merge', 'done', 'none']);
const PARAMETERIZED = new Set(['verb', 'phase']);

// The reasons, in the order the rules below test them (first match wins);
// `admitted` is the one reason of a continue.
export const REASONS = Object.freeze([
  'autopilot',
  'level-off',
  'unreadable',
  'owner-gate',
  'owner-decision',
  'synthesis-conflict',
  'macro-hold',
  'boundary-mismatch',
  'step-incomplete',
  'phase-unrecognized',
  'next-step-missing',
  'next-step-stale',
  'next-step-unrecognized',
  'argument-missing',
  'confidence-below-high',
  'peer-run-pending',
  'critical-open',
  'refine-incomplete',
  'critique-cap',
  'direction-approval',
  'plan-approval',
  'owner-approval',
  'review-hold',
  'subject-rule-absent',
  'staging-ask-user',
  'review-binding-inactive',
  'close-refused',
  'close-result-missing',
  'archive-refused',
  'owner-publish',
  'end-of-deliverable',
  'orchestrator-no-continue',
  'host-no-claim',
  'executor-unknown',
  'claim-held',
  'budget-reached',
  'chain-stopped',
  'budget-undeclared',
  'reconcile-first',
  'context-threshold',
  'admitted',
]);
export const STOP_REASONS = Object.freeze(REASONS.filter((r) => r !== 'admitted'));

// The next-step states a gatherer reports, each with the stop it reads as.
const NEXT_STEP_STOPS = Object.freeze({
  missing: 'next-step-missing',
  stale: 'next-step-stale',
  unrecognized: 'next-step-unrecognized',
  'argument-missing': 'argument-missing',
});
// The approvals a boundary may wait on.
const APPROVAL_STOPS = new Set(['direction-approval', 'plan-approval', 'owner-approval']);
// The edges that end in a stop of their own once every check before passed.
const EDGE_STOPS = new Set(['review-binding-inactive', 'close-refused', 'close-result-missing', 'archive-refused', 'owner-publish', 'end-of-deliverable', 'orchestrator-no-continue']);

/**
 * What the claim reducer (continuation-records.mjs takeClaim, run as a dry
 * take on the snapshot) answers, as a continue-check reason: null where the
 * step may take its claim (the locked take stays the authority).
 */
export const CLAIM_ADMISSION = Object.freeze({
  claimed: null,
  replay: null,
  takeover: null,
  held: 'claim-held',
  'release-first': 'claim-held',
  'budget-reached': 'budget-reached',
  'chain-stopped': 'chain-stopped',
  'budget-undeclared': 'budget-undeclared',
  'reconcile-first': 'reconcile-first',
  'executor-unknown': 'executor-unknown',
  unreadable: 'unreadable',
  'basis-moved': 'unreadable',
});

// The reasons whose resolution needs the conversation that met them (session
// advice rule 1): an owner's judgment.
const NEEDS_CONVERSATION = Object.freeze({
  'owner-gate': (f) => `the owner gate ${f.ownerGate?.gate ?? 'set on the workflow'}`,
  'owner-decision': () => 'the owner decision the next step names',
  'synthesis-conflict': () => 'the conflict the synthesis recorded',
  'direction-approval': () => 'the owner\'s direction approval',
  'plan-approval': () => 'the owner\'s plan approval',
  'owner-approval': () => 'the owner\'s approval',
  'staging-ask-user': () => 'the owner\'s confirmation of the staging set Phase 7 asks for',
  'subject-rule-absent': () => 'the commit subject Phase 7 leaves to the owner',
});
// The owner's judgments a record states outright: read before anything the
// check derives, so an ensemble list at its cap beside them never hides them.
const EXPLICIT_JUDGMENTS = new Set(['owner-gate', 'owner-decision', 'synthesis-conflict']);
// What the gatherer names when the ensemble list is at its retention cap.
export const ENSEMBLE_RESULTS_CAPPED = 'the ensemble results';
// The stops about whether a continuation can run here, not about the
// workflow: the level, the host, the claim's budget and executor, and the
// context reading. The session advice passes over them to the first stop
// about the workflow. A claim another session holds, a chain stopped and a
// reconcile the take asks for are about the workflow: no new session takes
// them over either.
const SITUATIONAL_STOPS = new Set(['level-off', 'host-no-claim', 'budget-reached', 'budget-undeclared', 'executor-unknown', 'context-threshold']);

export class ContinueCheckError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ContinueCheckError';
  }
}

/** Whether a transition token is of a closed kind (`verb:<v>`, `phase:<id>`, or a bare kind). */
export function isTransition(token) {
  if (typeof token !== 'string') return false;
  const i = token.indexOf(':');
  const kind = i < 0 ? token : token.slice(0, i);
  if (!TRANSITION_KINDS.includes(kind)) return false;
  if (PARAMETERIZED.has(kind)) return i > 0 && /^[a-z0-9][a-z0-9-]{0,62}$/.test(token.slice(i + 1));
  return i < 0;
}

const stop = (reason, why, extra = {}) => ({ reason, why, ...extra });
const levelOn = (level) => level === 'local' || level === 'land';

// The rules, in REASONS order. Each takes the facts and returns null or a
// stop; a fact a boundary does not read is null and its rule passes.
const RULES = Object.freeze([
  ['autopilot', (f) => (f.autopilot ? stop('autopilot', 'an autopilot run is named: the driver decides every step (ADR-0074 Decision 1, item 6)') : null)],
  ['level-off', (f) => (levelOn(f.level?.level) ? null : stop('level-off', `interactive continuation is off here (${f.level?.reason ?? 'no level read'})`))],
  ['unreadable', (f) => (f.unreadable ? stop('unreadable', `${f.unreadable.what} cannot be read: ${f.unreadable.why}`) : null)],
  ['owner-gate', (f) => (f.ownerGate ? stop('owner-gate', `the owner gate ${f.ownerGate.gate} is set${f.ownerGate.known ? '' : ' (a gate this version does not know)'}`, { gate: f.ownerGate.gate, consensus: f.consensus ?? null }) : null)],
  ['owner-decision', (f) => (f.ownerDecision ? stop('owner-decision', 'the next step is the owner\'s decision') : null)],
  ['synthesis-conflict', (f) => (f.conflict ? stop('synthesis-conflict', `the synthesis of run ${f.conflict.run_id} recorded a conflict`, { consensus: f.consensus ?? null }) : null)],
  ['macro-hold', (f) => (f.hold ? stop('macro-hold', f.hold.why) : null)],
  ['boundary-mismatch', (f) => (f.mismatch ? stop('boundary-mismatch', f.mismatch.why) : null)],
  ['step-incomplete', (f) => (f.step && f.step.completed !== true ? stop(f.step.unrecognized ? 'phase-unrecognized' : 'step-incomplete', f.step.why ?? 'the step this boundary follows did not complete') : null)],
  ['next-step', (f) => (f.next && f.next.state !== 'fresh' ? stop(NEXT_STEP_STOPS[f.next.state] ?? 'next-step-unrecognized', f.next.why ?? `the next step is ${f.next.state}`) : null)],
  ['confidence-below-high', (f) => (f.confidence !== undefined && f.confidence !== null && f.confidence !== 'HIGH' ? stop('confidence-below-high', `the next step was proposed at ${f.confidence}, and only HIGH continues (ADR-0074 Decision 2, item 2)`) : null)],
  ['peer-run-pending', (f) => (Number.isInteger(f.pendingRuns) && f.pendingRuns > 0 ? stop('peer-run-pending', `${f.pendingRuns} peer run(s) are still pending on the workflow`) : null)],
  ['critical-open', (f) => (f.critique?.criticalOpen === true ? stop('critical-open', f.critique.why ?? 'a CRITICAL finding is open') : null)],
  ['refine-incomplete', (f) => (f.refine?.incomplete ? stop('refine-incomplete', f.refine.why) : null)],
  ['critique-cap', (f) => (f.cap?.governs && f.cap.atCap ? stop('critique-cap', f.cap.why ?? 'the interactive critique cap is reached') : null)],
  ['approval', (f) => (f.approval && APPROVAL_STOPS.has(f.approval.reason) ? stop(f.approval.reason, f.approval.why) : null)],
  ['review-hold', (f) => (f.review?.held === true ? stop('review-hold', f.review.why ?? 'the latest review outcome holds the step back') : null)],
  ['commit-admission', (f) => {
    const c = f.commit;
    if (!c) return null;
    if (c.reviewHold) return stop('review-hold', c.reviewHold);
    if (c.subjectRuleAbsent) return stop('subject-rule-absent', c.subjectRuleAbsent);
    if (c.askUser) return stop('staging-ask-user', c.askUser);
    return null;
  }],
  ['edge', (f) => (f.edge && EDGE_STOPS.has(f.edge.kind) ? stop(f.edge.kind, f.edge.why) : null)],
  ['host-no-claim', (f) => (f.host === 'codex' ? stop('host-no-claim', 'on Codex no process that outlives the step can be verified, so no continued step takes a claim, and the chain stops (ADR-0074 Decision 4, item 3)') : null)],
  ['claim', (f) => {
    if (!f.claim) return null;
    const reason = Object.hasOwn(CLAIM_ADMISSION, f.claim.state) ? CLAIM_ADMISSION[f.claim.state] : 'unreadable';
    return reason === null ? null : stop(reason, f.claim.why ?? `the claim reads ${f.claim.state}`);
  }],
  ['context-threshold', (f) => (f.context?.atOrOverThreshold === true ? stop('context-threshold', `context use measured in this session (${f.context.source}, ${f.context.measuredAt}) is at or above the threshold`) : null)],
]);
export const RULE_ORDER = Object.freeze(RULES.map(([name]) => name));

/** Every rule that stops on `facts`, in rule order: empty when every rule passes. */
export function allStops(facts) {
  const hits = [];
  for (const [, rule] of RULES) {
    const hit = rule(facts ?? {});
    if (hit !== null) hits.push(hit);
  }
  return hits;
}

/** The first rule that stops on `facts`, or null when every rule passes. */
export function firstStop(facts) {
  return allStops(facts)[0] ?? null;
}

// --- the invocation, its display and the resume command --------------------

const DISPLAY_MAX = 512;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/**
 * The typed invocation a transition runs: `{ command, args }` (the command
 * as `<plugin>:<verb>`, the arguments as data), or null where the transition
 * is no command (a lifecycle phase, the archive, none).
 */
export function invocationOf({ persona, transition, args = {}, subtask = null, closeResult = null, basis = null, parentWorkflow = null }) {
  if (!isTransition(transition)) throw new ContinueCheckError(`not a transition: ${JSON.stringify(transition)}`);
  const [kind, name] = transition.split(':');
  if (kind === 'verb') return { command: `${persona}:${name}`, args: { ...args } };
  if (kind === 'commit' || kind === 'close') return { command: `${persona}:commit`, args: {} };
  if (kind === 'done' && typeof subtask === 'string' && subtask !== '') {
    // W1a — the macro's done for a no-change close: the close result it
    // takes the reason from, and the macro's basis its write compares.
    const out = { subtask, no_commit: true };
    // The macro by id: a done run while another macro is active names this one.
    if (typeof parentWorkflow === 'string' && parentWorkflow !== '') out.workflow = parentWorkflow;
    if (typeof closeResult === 'string' && closeResult !== '') out.close_result = closeResult;
    if (out.close_result && basis && Number.isSafeInteger(basis.revision) && typeof basis.digest === 'string') {
      out.expect_revision = basis.revision;
      out.expect_digest = basis.digest;
    }
    return { command: 'orchestrator:done', args: out };
  }
  return null;
}

/** The orchestrator's subtask id grammar (agentic-dir.mjs SUBTASK_ID_RE). */
const DONE_SUBTASK_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * The invocation as one line in the host's syntax, or null when it is no
 * command or does not fit one line (512 characters, no control character),
 * where the resume command stands for it.
 */
export function displayCommand(invocation, host) {
  if (invocation === null || invocation === undefined) return null;
  const a = invocation.args ?? {};
  const parts = [`/${invocation.command}`];
  if (typeof a.subtask === 'string') parts.push(a.subtask);
  if (a.no_commit === true) parts.push('--no-commit');
  if (typeof a.workflow === 'string') parts.push(`--workflow=${a.workflow}`);
  if (typeof a.close_result === 'string') parts.push(`--close-result=${a.close_result}`);
  if (Number.isSafeInteger(a.expect_revision)) parts.push(`--expect-revision=${a.expect_revision}`);
  if (typeof a.expect_digest === 'string') parts.push(`--expect-digest=${a.expect_digest}`);
  if (typeof a.profile === 'string') parts.push(`--profile=${a.profile}`);
  if (typeof a.decision_size === 'string') parts.push(`--size=${a.decision_size}`);
  if (typeof a.target === 'string') parts.push(a.target);
  if (typeof a.request === 'string') parts.push(a.request);
  const line = localizeCommand(parts.join(' '), host);
  return line.length > DISPLAY_MAX || CONTROL_RE.test(line) ? null : line;
}

/** The command that resumes the workflow in any session: the persona's resume route, or the macro's next. */
export function resumeCommandOf({ persona, workflowId = null, macro = false, host }) {
  const line = macro
    ? `/orchestrator:next${typeof workflowId === 'string' && workflowId !== '' ? ` --workflow=${workflowId}` : ''}`
    : `/${persona}:resume`;
  return localizeCommand(line, host);
}

// --- the answer ---------------------------------------------------------------

/**
 * The continue-check answer for `facts` (the gatherer's) and the context it
 * renders with: `{ persona, host, boundary, transition, args, subtask,
 * checkout, workflowId, macro, revision, digest, evidence, cleanSeam }`.
 * The session advice is computed here, never read from a file: `facts.context`
 * is a reading the gatherer measured in this session, or null.
 */
export function continueCheckAnswer(facts, ctx) {
  if (!BOUNDARIES.includes(ctx.boundary)) throw new ContinueCheckError(`not a boundary: ${JSON.stringify(ctx.boundary)}`);
  const transition = isTransition(ctx.transition) ? ctx.transition : 'none';
  // The decision is the first stop's. The session advice reads the first
  // stop about the workflow: the level off, the host, the claim's budget and
  // executor, and the context reading say only whether a continuation can
  // run here, so an
  // owner's judgment, the end of a deliverable or a ready archive behind them
  // still decides the advice (Decision 6, item 1), while any other stop (a
  // step not complete, a proposal below HIGH) is the advice's, as it is the
  // decision's.
  const hits = allStops({ ...facts, host: ctx.host });
  const hit = hits[0] ?? null;
  const past = hits.filter((h) => !SITUATIONAL_STOPS.has(h.reason));
  const advised = past[0] ?? null;
  // An ensemble list at its cap keeps the owner's judgment a record states
  // outright right behind it (the gate was read before the list).
  const capped = advised?.reason === 'unreadable' && facts?.unreadable?.what === ENSEMBLE_RESULTS_CAPPED;
  const owned = advised === null ? null
    : Object.hasOwn(NEEDS_CONVERSATION, advised.reason) ? advised
      : capped && EXPLICIT_JUDGMENTS.has(past[1]?.reason) ? past[1] : null;
  const decision = hit === null ? 'continue' : 'stop';
  const reason = hit === null ? 'admitted' : hit.reason;
  const invocation = transition === 'none' ? null : invocationOf({ persona: ctx.persona, transition, args: ctx.args ?? {}, subtask: ctx.subtask ?? null, closeResult: ctx.closeResult ?? null, basis: { revision: ctx.revision, digest: ctx.digest }, parentWorkflow: ctx.parentWorkflow ?? null });
  const nextCommand = displayCommand(invocation, ctx.host);
  const resumeCommand = resumeCommandOf({ persona: ctx.persona, workflowId: ctx.workflowId, macro: ctx.macro === true, host: ctx.host });
  const hints = ctx.adviceHints ?? null;
  const needs = owned === null ? (hints?.needsConversation ?? null) : NEEDS_CONVERSATION[owned.reason](facts);
  let advice = null;
  let adviceError = null;
  try {
    advice = sessionAdvice({
      host: ctx.host,
      checkout: hints?.checkout ?? ctx.checkout,
      // W1a — the step's own command wherever no stop about the workflow
      // stands: on a continue, and at a stop that says only whether a
      // continuation can run here (the level off, the host, the budget, the
      // executor, the context), where the owner types that same step, as the
      // proposal names it today. A stop about the workflow resumes it.
      command: nextCommand !== null && (decision === 'continue' || advised === null) ? nextCommand : resumeCommand,
      resumes: typeof ctx.workflowId === 'string' && ctx.workflowId !== '' ? ctx.workflowId : null,
      needsConversation: needs,
      backgroundTask: hints?.backgroundTask ?? null,
      measuredContext: facts?.context ?? null,
      chainContinues: decision === 'continue',
      // A seam the boundary reports (the archive ready) stands only where no
      // stop about the workflow does.
      cleanSeam: advised?.reason === 'end-of-deliverable' ? 'new-deliverable' : advised === null ? (ctx.cleanSeam ?? null) : null,
    });
  } catch (err) {
    adviceError = String(err?.message ?? err);
  }
  return {
    v: CONTINUE_CHECK_VERSION,
    decision,
    reason,
    transition,
    boundary: ctx.boundary,
    invocation,
    next_command: nextCommand,
    resume_command: resumeCommand,
    session_advice: advice,
    revision: ctx.revision ?? null,
    digest: ctx.digest ?? null,
    evidence: ctx.evidence ?? {},
    detail: {
      message: hit === null ? 'every check passed: the chain may take its claim and continue' : hit.why,
      ...((hit?.gate ?? owned?.gate) ? { gate: hit?.gate ?? owned.gate } : {}),
      ...(hit && Object.hasOwn(hit, 'consensus') ? { consensus: hit.consensus } : owned && Object.hasOwn(owned, 'consensus') ? { consensus: owned.consensus } : {}),
      ...(facts?.sensor ? { sensor: facts.sensor } : {}),
      ...(adviceError ? { advice_error: adviceError } : {}),
      ...(ctx.extra ?? {}),
    },
  };
}

/** The CLI's exit for an answer: 0 to continue, 2 at a stop. */
export const continueCheckExit = (answer) => (answer?.decision === 'continue' ? 0 : 2);

// --- what only the session knows (W2, O2 of 2026-12-11; W1a) ----------------

// From --advice-file: a background task the session launched and the step
// waits on, what the resolution needs from this conversation, and the
// checkout the step runs in when it is another. The command, what it
// resumes, a seam, a context reading and chainContinues are the check's,
// and refused here. Every check's CLI (each persona's, the orchestrator's)
// takes the same keys and the same refusals.
export const ADVICE_HINT_KEYS = Object.freeze(['backgroundTask', 'needsConversation', 'checkout']);
export function checkAdviceHints(hints) {
  if (hints === null || typeof hints !== 'object' || Array.isArray(hints)) throw new Error('continue-check: the advice file holds a JSON object');
  for (const k of Object.keys(hints)) {
    if (!ADVICE_HINT_KEYS.includes(k)) {
      throw new Error(`continue-check: the advice file may name only ${ADVICE_HINT_KEYS.join(', ')} (got ${JSON.stringify(k)}); the command, what it resumes, a seam and the context are the check's`);
    }
  }
  const out = {};
  for (const k of ADVICE_HINT_KEYS) {
    if (!Object.hasOwn(hints, k) || hints[k] === null) continue;
    const v = hints[k];
    // eslint-disable-next-line no-control-regex
    if (typeof v !== 'string' || v.trim() === '' || v.length > 512 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(v)) {
      throw new Error(`continue-check: ${k} in the advice file is one non-blank line of at most 512 characters`);
    }
    if (k === 'checkout' && !isAbsolute(v)) throw new Error('continue-check: checkout in the advice file is an absolute path');
    out[k] = v;
  }
  return out;
}

// W2 — the answer as a proposal prints it (--format text): its next_command
// and session fields, aligned as the seven-field template, and the stop with
// its reason, the owner gate beside it, and why.
export function continueCheckText(answer) {
  const pad = (label) => `- ${label}:`.padEnd(25);
  const lines = [`${pad('next_command')}${answer.resume_command ?? 'none'}`];
  const a = answer.session_advice;
  if (a) {
    lines.push(`${pad('session')}${a.session} — ${a.reason}`, `${' '.repeat(25)}new session: ${a.new_session}`);
  } else {
    lines.push(`${pad('session')}none — no advice: ${answer.detail?.advice_error ?? 'the check computed none'}`);
  }
  const gate = answer.detail?.gate ? `, owner gate ${answer.detail.gate}` : '';
  lines.push(`${answer.decision}: ${answer.reason}${gate}${answer.detail?.message ? ` — ${answer.detail.message}` : ''}`);
  if (answer.detail?.unreadable) lines.push(`unreadable: ${answer.detail.unreadable}`);
  if (Array.isArray(answer.detail?.archive_blocked)) lines.push(`archive blocked: ${answer.detail.archive_blocked.join(', ')} (the Stop hook's gates)`);
  return lines.join('\n');
}

// --- the step an answer leads to (W1a, ADR-0074 Decision 5, items 2 and 3) ---
//
// What a runbook does with a persona's answer, as data, so that no runbook
// dispatches from text: `stop` (show the proposal and end), `dispatch` (run
// the verb its typed invocation names, with these arguments), `phase` (enter
// the lifecycle phase the transition names, in place), `close` (the
// persona's commit close), `archive` (the persona's checked archive) or
// `done-parent` (the macro's done for the archived child's subtask). A
// continue whose invocation cannot be told (no command, or one the display
// grammar refuses: over 512 characters, a control character) stops before
// any dispatch: the resume command never stands in for an admitted step.

export const STEP_KINDS = Object.freeze(['stop', 'dispatch', 'phase', 'close', 'archive', 'done-parent']);
// The planner's own stops, beside the check's reasons.
export const STEP_STOPS = Object.freeze(['invocation-unrepresentable', 'transition-unsupported']);
// The boundaries that stand between two phases of a start lifecycle.
export const PHASE_BOUNDARIES = Object.freeze(['start-phase', 'plan-approval']);
const ARG_KEYS = Object.freeze(['profile', 'request', 'target', 'decision_size']);
const HEX64 = /^[0-9a-f]{64}$/;
const VERB_NAME = /^[a-z][a-z0-9-]{0,62}$/;

const shapeError = (why) => new ContinueCheckError(`continue-step: the answer is not a continue-check answer (${why})`);

/** The answer's shape, checked before anything is planned from it. */
function checkAnswerShape(answer) {
  if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) throw shapeError('not an object');
  if (answer.v !== CONTINUE_CHECK_VERSION) throw shapeError(`version ${JSON.stringify(answer.v)}, not ${CONTINUE_CHECK_VERSION}`);
  if (!DECISIONS.includes(answer.decision)) throw shapeError(`decision ${JSON.stringify(answer.decision)}`);
  if (!REASONS.includes(answer.reason)) throw shapeError(`reason ${JSON.stringify(answer.reason)}`);
  if ((answer.decision === 'continue') !== (answer.reason === 'admitted')) throw shapeError(`decision ${answer.decision} with reason ${answer.reason}`);
  if (!isTransition(answer.transition)) throw shapeError(`transition ${JSON.stringify(answer.transition)}`);
  if (!BOUNDARIES.includes(answer.boundary)) throw shapeError(`boundary ${JSON.stringify(answer.boundary)}`);
}

/**
 * The step `answer` (a continue-check answer, as printed) leads to, for the
 * persona `persona`: `{ kind, transition, boundary, reason, ... }`. A stop
 * carries the check's reason and message; a step that goes on carries the
 * claim's basis (`claim`: the transition, the revision and digest the check
 * read) and what it runs. Throws ContinueCheckError on an answer of another
 * shape, persona or version: a malformed answer is never a stop to show.
 */
export function continueStepPlan(answer, { persona }) {
  checkAnswerShape(answer);
  const base = { kind: 'stop', transition: answer.transition, boundary: answer.boundary, reason: answer.reason };
  const stopWith = (reason, message, extra = {}) => ({ ...base, reason, message, ...extra });
  if (answer.decision === 'stop') {
    return stopWith(answer.reason, answer.detail?.message ?? null, typeof answer.detail?.gate === 'string' ? { gate: answer.detail.gate } : {});
  }
  if (!Number.isSafeInteger(answer.revision) || answer.revision < 0) throw shapeError('a continue with no revision');
  if (typeof answer.digest !== 'string' || !HEX64.test(answer.digest)) throw shapeError('a continue with no publication digest');
  const claim = { transition: answer.transition, expect_revision: answer.revision, expect_digest: answer.digest };
  const go = (kind, extra) => ({ ...base, kind, reason: 'admitted', claim, ...extra });
  const [tkind, tname] = answer.transition.split(':');
  const inv = answer.invocation ?? null;
  const unrepresentable = (why) => stopWith('invocation-unrepresentable', `${why}: the step cannot be run from the answer, and the owner types it`);
  // The command a step runs is the one its validated invocation renders, on
  // either host: an answer whose command says something else is not run.
  const rendersAs = (command) => typeof command === 'string' && ['claude', 'codex'].some((h) => displayCommand(inv, h) === command);
  if (tkind === 'verb') {
    if (inv === null || typeof inv !== 'object' || inv.command !== `${persona}:${tname}`) return unrepresentable(`the invocation is not ${persona}:${tname}`);
    if (!VERB_NAME.test(tname)) return unrepresentable(`the verb ${JSON.stringify(tname)} is not one`);
    if (typeof answer.next_command !== 'string') return unrepresentable('the invocation does not fit one command line (512 characters, no control character)');
    const raw = inv.args ?? {};
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return unrepresentable('the invocation\'s arguments are not an object');
    const args = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!ARG_KEYS.includes(k)) return unrepresentable(`the invocation's argument ${JSON.stringify(k)} is not one a verb takes`);
      // eslint-disable-next-line no-control-regex
      if (typeof v !== 'string' || v.trim() === '' || v.length > 512 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(v)) return unrepresentable(`the invocation's ${k} is not one line`);
      // Free text joins the command line after the flags: a word of it that
      // opens with '-' would be read as a flag (--size=minor overriding the
      // decision size), so such a step is the owner's to type.
      if (/(^|\s)-/.test(v)) return unrepresentable(`the invocation's ${k} holds a word opening with '-', which the command line would read as a flag`);
      args[k] = v;
    }
    if (!rendersAs(answer.next_command)) return unrepresentable('the answer\'s command is not the one its invocation renders');
    return go('dispatch', { persona, verb: tname, args, command: answer.next_command });
  }
  // W1b — a lifecycle phase has no command: the start runbook that ran the
  // boundary enters it in place, its first write comparing the claim's basis
  // under this very transition. Only a boundary between phases leads to one.
  if (tkind === 'phase' && PHASE_BOUNDARIES.includes(answer.boundary)) {
    if (inv !== null) return unrepresentable('a lifecycle phase has no command, and the answer names one');
    return go('phase', { persona, phase: answer.transition.slice('phase:'.length) });
  }
  if (tkind === 'close') {
    if (inv === null || inv?.command !== `${persona}:commit` || typeof answer.next_command !== 'string') return unrepresentable(`the close's invocation is not ${persona}:commit`);
    if (!rendersAs(answer.next_command)) return unrepresentable('the answer\'s command is not the one its invocation renders');
    return go('close', { persona, command: answer.next_command });
  }
  if (tkind === 'archive') return go('archive', { persona });
  if (tkind === 'done') {
    const subtask = inv?.args?.subtask;
    if (inv?.command !== 'orchestrator:done' || typeof subtask !== 'string' || subtask === '' || typeof answer.next_command !== 'string') return unrepresentable('the macro\'s done names no subtask');
    // The command is one line the owner's host parses into words: a subtask
    // id outside the orchestrator's grammar, or a close-result path with a
    // blank or a quote, would parse as other arguments (another subtask, or
    // the basis flags taken into a reason).
    if (!DONE_SUBTASK_RE.test(subtask)) return unrepresentable(`the macro's subtask id ${JSON.stringify(subtask)} is not one word of the orchestrator's id grammar`);
    const closeResult = inv.args.close_result;
    if (typeof closeResult !== 'string' || !/^\/[^\s'"\\`$;&|<>()]*$/.test(closeResult)) return unrepresentable('the close result\'s path is missing, or not one word the command line carries');
    // The macro's basis rides in the command, and nothing else checks it: a
    // done without it would write the macro unchecked.
    if (!Number.isSafeInteger(inv.args.expect_revision) || inv.args.expect_revision < 0 || typeof inv.args.expect_digest !== 'string' || !HEX64.test(inv.args.expect_digest)) return unrepresentable('the macro\'s done carries no basis (its revision and digest)');
    if (inv.args.no_commit !== true) return unrepresentable('the macro\'s done is not a --no-commit one');
    if (inv.args.workflow !== undefined && (typeof inv.args.workflow !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(inv.args.workflow))) return unrepresentable('the macro\'s workflow id is not one word');
    if (!rendersAs(answer.next_command)) return unrepresentable('the answer\'s command is not the one its invocation renders');
    return go('done-parent', { subtask, command: answer.next_command, parent: answer.evidence?.parent ?? null });
  }
  return stopWith('transition-unsupported', `a ${tkind} transition is not continued from a verb's boundary: its own runbook takes it`);
}

/**
 * The lines a step's plan prints: for a stop, the proposal's session field
 * (`adviceLines`, the two lines the session advice prints, the very ones
 * `state.mjs session-advice` prints for the proposal) and, where the
 * continuation is on, the stop with its reason; for a step that goes on, the
 * answer's own session field and what runs.
 */
export function continueStepLines(plan, { answer, adviceLines = null }) {
  if (plan.kind === 'stop') {
    const lines = adviceLines ?? (answer.session_advice ? sessionAdviceLines(answer.session_advice) : []);
    // The level off (and an autopilot run, which reads as off) is no stop to
    // report: the proposal reads as it does without the continuation.
    if (plan.reason === 'level-off' || plan.reason === 'autopilot') return [...lines];
    const gate = plan.gate ? `, owner gate ${plan.gate}` : '';
    return [...lines, `stop: ${plan.reason}${gate}${plan.message ? ` — ${plan.message}` : ''}`];
  }
  const lines = answer.session_advice ? sessionAdviceLines(answer.session_advice) : [];
  const what = plan.kind === 'dispatch' || plan.kind === 'close' || plan.kind === 'done-parent' ? plan.command
    : plan.kind === 'phase' ? `the lifecycle's ${plan.phase}, entered in this turn` : `the ${plan.persona}'s checked archive`;
  return [...lines, `continue: ${plan.transition} — ${what}`];
}
