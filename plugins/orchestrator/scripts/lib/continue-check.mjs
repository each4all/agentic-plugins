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

import { localizeCommand, sessionAdvice } from './session-advice.mjs';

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
export function invocationOf({ persona, transition, args = {}, subtask = null }) {
  if (!isTransition(transition)) throw new ContinueCheckError(`not a transition: ${JSON.stringify(transition)}`);
  const [kind, name] = transition.split(':');
  if (kind === 'verb') return { command: `${persona}:${name}`, args: { ...args } };
  if (kind === 'commit' || kind === 'close') return { command: `${persona}:commit`, args: {} };
  if (kind === 'done' && typeof subtask === 'string' && subtask !== '') return { command: 'orchestrator:done', args: { subtask, no_commit: true } };
  return null;
}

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
  const invocation = transition === 'none' ? null : invocationOf({ persona: ctx.persona, transition, args: ctx.args ?? {}, subtask: ctx.subtask ?? null });
  const nextCommand = displayCommand(invocation, ctx.host);
  const resumeCommand = resumeCommandOf({ persona: ctx.persona, workflowId: ctx.workflowId, macro: ctx.macro === true, host: ctx.host });
  const needs = owned === null ? null : NEEDS_CONVERSATION[owned.reason](facts);
  let advice = null;
  let adviceError = null;
  try {
    advice = sessionAdvice({
      host: ctx.host,
      checkout: ctx.checkout,
      command: decision === 'continue' && nextCommand !== null ? nextCommand : resumeCommand,
      resumes: typeof ctx.workflowId === 'string' && ctx.workflowId !== '' ? ctx.workflowId : null,
      needsConversation: needs,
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
