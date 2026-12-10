// COPIED from persona-pipeline — do not edit this copy.
// Source: persona-pipeline/files/scripts/lib/session-advice.mjs, byte for byte below these
// three lines; tests/scripts/test-orchestrator-peer-snapshot-parity.mjs checks it.
// ADR-0074 Decision 6, items 2 to 5 — the session advice on a proposed next
// command: one function, which the verb's last write calls for the value it
// persists (state.mjs setTerminal) and every later caller (the seventh
// proposal field, continue-check) calls with what it knows in its own
// session. Pure: it reads nothing and writes nothing; so is the bridge the
// read-only CLI calls (sessionAdviceFromInput, at the end).
//
// Precedence, first match wins (Decision 6, item 2):
//   1. the resolution needs this conversation (`needsConversation`), or the
//      next step waits on a background task this session launched
//      (`backgroundTask`) → `same`; with a measured context use at or above
//      the threshold, the reason adds the capture clause;
//   2. a measured context use at or above the threshold → `new`;
//   3. the chain is about to continue (`chainContinues`) → `same`;
//   4. a clean seam (`cleanSeam`: the workflow is ready to archive, or the
//      next step is a new deliverable) → `new`;
//   5. otherwise → `either`: every input the next step reads is in files.
//
// The inputs of rules 1 to 3 are the caller's assertions about its own
// session, and the function takes them as given:
//   - `backgroundTask` names a task this session launched and the next step
//     waits on. A record that a task was registered (a workflow's
//     `pending_ensemble` entry) is not one: it carries no session, and the
//     launch may have failed or belong to another session.
//   - `measuredContext` is a reading measured in this session, never one
//     read back from a file: `{ atOrOverThreshold, measuredAt, source }`. The
//     threshold, the age a reading may have and the sensor are the runtime's
//     to declare (Decision 6, item 4; a later slice): the caller passes a
//     reading only once it has judged it fresh. Without one the advice never
//     cites the context.
// Only rules 4 and 5 hold for any session (`persistable`): `same` depends on
// the session that computed it, and rule 2's `new` on its reading, so neither
// is ever persisted (Decision 6, item 5).

export const SESSIONS = Object.freeze(['same', 'new', 'either']);
export const PERSISTED_SESSIONS = Object.freeze(['new', 'either']);
export const CLEAN_SEAMS = Object.freeze(['ready-to-archive', 'new-deliverable']);
export const ADVICE_RULES = Object.freeze(['conversation', 'measured-context', 'chain-continues', 'clean-seam', 'files']);
export const CAPTURE_CLAUSE = 'capture the handoff (`runtime:context capture`) before continuing';

const HOSTS = new Set(['claude', 'codex']);
const HOST_PREFIX = { claude: '/', codex: '$' };
// The plugins whose commands a proposal names; the command's leading token,
// such as `/engineer:` or `$engineer:`, is respelled for the host. Its
// arguments are left as written, a path that looks like a command included.
const COMMAND_TOKEN = /^(\s*)[/$](engineer|founder|designer|orchestrator|runtime|image|companions|attention):/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const TEXT_MAX = 512;

export class SessionAdviceError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SessionAdviceError';
  }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isLine = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= TEXT_MAX && !CONTROL_RE.test(v);

function fail(message) {
  throw new SessionAdviceError(`session advice: ${message} (ADR-0074 Decision 6)`);
}

/** A command spelled in the host's syntax: `/plugin:verb` on Claude, `$plugin:verb` on Codex. */
export function localizeCommand(command, host) {
  if (!HOSTS.has(host)) fail(`host must be claude or codex (got ${JSON.stringify(host)})`);
  return String(command).replace(COMMAND_TOKEN, (_m, lead, plugin) => `${lead}${HOST_PREFIX[host]}${plugin}:`);
}

function realInstant(v) {
  if (typeof v !== 'string' || !ISO_RE.test(v)) return false;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return false;
  const iso = new Date(t).toISOString();
  return v.length === 20 ? iso.replace(/\.\d{3}Z$/, 'Z') === v : iso === v;
}

function checkInputs(input) {
  if (!isObject(input)) fail('the input must be an object');
  const known = new Set(['host', 'checkout', 'command', 'resumes', 'needsConversation', 'backgroundTask', 'measuredContext', 'chainContinues', 'cleanSeam']);
  for (const k of Object.keys(input)) if (!known.has(k)) fail(`unknown input ${JSON.stringify(k)}`);
  const { host, checkout, command, resumes = null, needsConversation = null, backgroundTask = null, measuredContext = null, chainContinues = false, cleanSeam = null } = input;
  if (!HOSTS.has(host)) fail(`host must be claude or codex (got ${JSON.stringify(host)})`);
  if (!isLine(checkout) || !(checkout.startsWith('/') || /^[A-Za-z]:[\\/]/.test(checkout))) fail('checkout must be an absolute path on one line');
  if (!isLine(command)) fail('command must be one non-blank line');
  if (resumes !== null && !isLine(resumes)) fail('resumes must be null or a workflow or subtask id on one line');
  if (needsConversation !== null && !isLine(needsConversation)) fail('needsConversation must be null or one line saying what the resolution needs');
  if (backgroundTask !== null && !isLine(backgroundTask)) fail('backgroundTask must be null or one line naming the task this session launched');
  if (measuredContext !== null) {
    if (!isObject(measuredContext)) fail('measuredContext must be null or { atOrOverThreshold, measuredAt, source }');
    for (const k of Object.keys(measuredContext)) {
      if (!['atOrOverThreshold', 'measuredAt', 'source'].includes(k)) fail(`measuredContext: unknown field ${JSON.stringify(k)}`);
    }
    if (typeof measuredContext.atOrOverThreshold !== 'boolean') fail('measuredContext.atOrOverThreshold must be a boolean');
    if (!realInstant(measuredContext.measuredAt)) fail('measuredContext.measuredAt must be a real UTC instant');
    if (!isLine(measuredContext.source)) fail('measuredContext.source must name the sensor on one line');
  }
  if (typeof chainContinues !== 'boolean') fail('chainContinues must be a boolean');
  if (cleanSeam !== null && !CLEAN_SEAMS.includes(cleanSeam)) fail(`cleanSeam must be null or one of ${CLEAN_SEAMS.join(', ')}`);
  return { host, checkout, command, resumes, needsConversation, backgroundTask, measuredContext, chainContinues, cleanSeam };
}

/**
 * The session advice for a proposed next command (ADR-0074 Decision 6).
 *
 * @returns {{ session: 'same'|'new'|'either', rule: number, rule_name: string,
 *   reason: string, command: string, new_session: string, persistable: boolean }}
 *   `command` is the command in the host's syntax; `new_session` the line a
 *   new session follows ("in <checkout>: <command>", with the workflow or
 *   subtask it resumes), or "none: <why>" when no new session can take the
 *   step (rule 1's background task).
 */
export function sessionAdvice(input) {
  const i = checkInputs(input);
  const command = localizeCommand(i.command, i.host);
  const there = `in ${i.checkout}: ${command}${i.resumes ? ` (resumes ${i.resumes})` : ''}`;
  const over = i.measuredContext?.atOrOverThreshold === true;
  const result = (rule, session, reason, newSession = there) => ({
    session,
    rule,
    rule_name: ADVICE_RULES[rule - 1],
    reason,
    command,
    new_session: newSession,
    persistable: rule === 4 || rule === 5,
  });
  if (i.needsConversation !== null || i.backgroundTask !== null) {
    const why = [];
    if (i.needsConversation !== null) why.push(`its resolution needs this conversation (${i.needsConversation})`);
    if (i.backgroundTask !== null) why.push(`it waits on ${i.backgroundTask}, which this session launched`);
    const reason = `the next step stays here: ${why.join('; ')}${over ? `; context use is at or above the threshold, so ${CAPTURE_CLAUSE}` : ''}`;
    const newSession = i.backgroundTask !== null
      ? `none: ${i.backgroundTask} reports to the session that launched it, and only that session can take its result`
      : there;
    return result(1, 'same', reason, newSession);
  }
  if (over) {
    return result(2, 'new', `context use measured in this session (${i.measuredContext.source}, ${i.measuredContext.measuredAt}) is at or above the threshold: continuing into a full context loses more than a resume costs`);
  }
  if (i.chainContinues) return result(3, 'same', 'continuing automatically');
  if (i.cleanSeam !== null) {
    return result(4, 'new', i.cleanSeam === 'ready-to-archive'
      ? 'a clean seam: the workflow is ready to archive'
      : 'a clean seam: the next step is a new deliverable');
  }
  return result(5, 'either', `a new session works too; type ${command} there and it resumes`);
}

/** The proposal's seventh field, as Decision 6 spells it: two lines. */
export function sessionAdviceLines(advice) {
  return [
    `- session:  ${advice.session} — ${advice.reason}`,
    `            new session: ${advice.new_session}`,
  ];
}

// ADR-0074 Decision 6, item 1 — the bridge `state.mjs session-advice` calls,
// in each persona and in the orchestrator, so that every proposal's seventh
// field is filled from the function above rather than by hand. Pure as well:
// the CLI reads the input file the agent wrote (ADR-0059: its command and
// reasons are text, never shell source) and the checkout it runs in, and
// passes both here. The host comes from the CLI's flag, never from the file.
//
// This slice takes the inputs a proposal has in any session today. It
// refuses two from the file: a context reading, which is never read back from
// a file (Decision 6, item 4), and `chainContinues`, since no continuation
// runs yet (the continuation's own wiring passes it, W1a). The reading comes
// from the caller instead (`measuredContext`): on Claude the CLI runs the
// runtime's sensor in process, in the session that advises
// (lib/context-reading.mjs, C2), and on Codex there is none. The checkout defaults to the one the command runs
// in, asked for only when the file names none (`defaultCheckout` may be a
// function, called then); a proposal naming another checkout (a macro's child
// in a worktree) says so in the file.
export const CLI_INPUT_KEYS = Object.freeze(['command', 'resumes', 'needsConversation', 'backgroundTask', 'cleanSeam', 'checkout']);

/**
 * The seventh field's text (or the advice as JSON) from the input file's
 * text. Throws SessionAdviceError on any input it does not take.
 */
export function sessionAdviceFromInput({ host, inputText, defaultCheckout, format = 'text', measuredContext = null }) {
  if (format !== 'text' && format !== 'json') fail(`format must be text or json (got ${JSON.stringify(format)})`);
  let input;
  try {
    input = JSON.parse(inputText);
  } catch {
    fail('the input file is not JSON');
  }
  if (!isObject(input)) fail('the input file must hold an object');
  for (const k of Object.keys(input)) {
    if (k === 'measuredContext') fail('a context reading is never read from a file: only a sensor in this session supplies one');
    if (k === 'chainContinues') fail('chainContinues is not taken here: no continuation runs yet');
    if (!CLI_INPUT_KEYS.includes(k)) fail(`unknown input ${JSON.stringify(k)}`);
  }
  if (input.checkout === null) fail('checkout must name a directory when given: leave it out for the checkout the command runs in');
  const checkout = input.checkout ?? (typeof defaultCheckout === 'function' ? defaultCheckout() : defaultCheckout);
  if (checkout === null || checkout === undefined) fail('the checkout could not be established: name it in the input file');
  const advice = sessionAdvice({ ...input, host, checkout, measuredContext: host === 'codex' ? null : measuredContext });
  return format === 'json' ? JSON.stringify(advice) : sessionAdviceLines(advice).join('\n');
}
