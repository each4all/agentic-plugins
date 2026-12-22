// ADR-0073 Decision 3 (implementation note of 2026-12-15) — the refine-cap
// gate: the judgment after a refine pass, the gate it sets, its clear, the
// follow-up hold its exit (c) leaves, and the required checks recorded
// against the working tree.
//
// One frontmatter key, `refine_cap`: the JSON text of one document in a
// double-quoted scalar, as `refine_runs` is. It stays text in the parsed
// frontmatter and is decoded here on demand, so a document this reader
// cannot use never makes the workflow unreadable, and a release that does
// not know the key carries it through its forward-compat carrier byte for
// byte and never updates it. Every persona reads it.
//
// The document (v 1) belongs to one refine run, the workflow's latest:
//
//   v         1
//   run       the refine run it belongs to (a later run starts a new
//             document, once no hold of this one is outstanding)
//   gate      null, or the gate pending on the run, as the judgment set it:
//             {id, kind, set_at, classification_sha256, ...} where kind is
//             refine-cap ({reason, exits, evidence_pass, limits,
//             deliverable}) or recurring-finding ({keys})
//   resolved  the gates of the run resolved, oldest first: {id, kind, exit,
//             resolved_at, resolution_sha256, keys?}; a clear replayed with
//             the same resolution answers `already`, any other is refused
//   hold      null, or the follow-up hold exit (c) left: {gate, run_ended_at,
//             follow_up_sha256, set_at, consumed: null | {to, at}}
//   checks    the required checks recorded on this run: {name, result,
//             tree, recorded_at}, one per name, the latest kept
//
// A reader takes the document as it decodes at this version; any other
// reads unreadable, never as "no gate", and every writer refuses beside it.
//
// The pure functions take and return plain values; nothing here writes. The
// state CLI takes the lock (state.mjs writeRefineCap, writeRefineHold).
import { createHash, randomBytes } from 'node:crypto';
import { REFINE_PASS_BUDGET, isIsoUtc, isRefineRunId } from './refine-runs.mjs';

export const REFINE_CAP_KEY = 'refine_cap';
export const REFINE_CAP_VERSION = 1;
export const CLASSIFICATION_VERSION = 1;

export const SEVERITIES = Object.freeze(['CRITICAL', 'MAJOR', 'MINOR', 'SUGGESTION']);
export const PROTECTIONS = Object.freeze(['none', 'critical', 'recurring', 'contested', 'veto']);
export const FINDING_KINDS = Object.freeze(['blocker', 'deferrable', 'minor']);
export const CAP_DELIVERABLES = Object.freeze(['document', 'code', 'designer-post-code']);
export const CAP_REASONS = Object.freeze(['batches-rejected', 'unfixable', 'budget']);
export const CAP_EXITS = Object.freeze(['a', 'b', 'c']);
export const RECURRING_ANSWERS = Object.freeze(['fix-now', 'defer']);
export const CAP_ROUTES = Object.freeze(['decide', 'investigate', 'follow-up']);
export const HOLD_DESTINATIONS = Object.freeze(['critique', 'commit', 'close']);
export const CHECK_RESULTS = Object.freeze(['passed', 'failed']);
export const ACCESSIBILITY_VERDICTS = Object.freeze(['PASS', 'CONDITIONAL', 'FAIL']);

// The lifecycle phase a start workflow waits in after exit (c) named a
// follow-up (owner decision O1 of 2026-12-15): declared by every persona.
export const HOLD_PHASE = 'phase-8-refine-cap-hold';

export const CLASSIFICATION_ROWS_MAX = 64;
export const CHECKS_MAX = 16;
export const RESOLVED_MAX = 16;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const CHECK_NAME_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
const GATE_ID_RE = /^rc-\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const PASS_ID_RE = /^rr-\d{8}T\d{6}Z-[0-9a-f]{6}\.p[1-9][0-9]?$/;
const OBJECT_ID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const EVIDENCE_MAX = 400;

export class RefineCapError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'RefineCapError';
    this.code = code;
  }
}
const fail = (message, code) => {
  throw new RefineCapError(message, code);
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (o, keys) => Object.keys(o).every((k) => keys.includes(k));
const isRepoPath = (p) => typeof p === 'string' && p !== '' && p.length <= 512 && !p.startsWith('/') && !p.includes('\\')
  && !p.includes('\0') && p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');
export const isRefineCapGateId = (v) => typeof v === 'string' && GATE_ID_RE.test(v);
export const isCheckName = (v) => typeof v === 'string' && CHECK_NAME_RE.test(v);

/** A new gate id, from the time and random bytes. */
export function newRefineCapGateId(nowIso, random = randomBytes) {
  const compact = nowIso.replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
  return `rc-${compact}-${random(3).toString('hex')}`;
}

/** The kind a row's facts give it (Decision 2): the agent states it, and a contradiction is refused. */
export function derivedKind(row) {
  if (row.severity === 'CRITICAL' || row.protected !== 'none' || row.changes_verdict === true) return 'blocker';
  return row.severity === 'MAJOR' ? 'deferrable' : 'minor';
}

const ROW_KEYS = ['key', 'severity', 'kind', 'protected', 'changes_verdict', 'fixable_by_pass', 'path', 'evidence'];

/**
 * Validate the classification the judgment and the clears read: `{v: 1,
 * deliverable, rows: [{key, severity, kind, protected, changes_verdict,
 * fixable_by_pass, path?, evidence?}], required_checks: [name],
 * accessibility_gate?}`. One row per finding open in the latest synthesis.
 * Returns the normalized classification with its digest and the keys of each
 * kind; refuses a row whose stated kind its facts contradict.
 */
export function checkClassification(doc, { persona = null, commitSurface = null } = {}) {
  if (!isObject(doc)) fail('the classification is not an object', 'bad-classification');
  if (!onlyKeys(doc, ['v', 'deliverable', 'rows', 'required_checks', 'accessibility_gate'])) fail('the classification has an unknown field', 'bad-classification');
  if (doc.v !== CLASSIFICATION_VERSION) fail(`the classification's v is not ${CLASSIFICATION_VERSION}`, 'bad-classification');
  if (!CAP_DELIVERABLES.includes(doc.deliverable)) fail(`the classification's deliverable is not one of ${CAP_DELIVERABLES.join(', ')}`, 'bad-classification');
  // The deliverable's form names the record its limits are proved in, so a
  // persona never picks a form whose record it does not keep.
  if (doc.deliverable === 'code' && commitSurface === false) fail(`${persona} keeps no code limits record (commit_surface off): its deliverable is a document`, 'bad-deliverable');
  if (doc.deliverable === 'designer-post-code' && persona !== null && persona !== 'designer') fail(`designer-post-code is the designer's deliverable, not ${persona}'s`, 'bad-deliverable');
  if (doc.accessibility_gate !== undefined && persona !== null && persona !== 'designer') fail(`accessibility_gate is the designer's verdict, not ${persona}'s`, 'bad-classification');
  if (!Array.isArray(doc.rows) || doc.rows.length > CLASSIFICATION_ROWS_MAX) fail(`the classification's rows are not a list of at most ${CLASSIFICATION_ROWS_MAX}`, 'bad-classification');
  const checks = doc.required_checks === undefined ? [] : doc.required_checks;
  if (!Array.isArray(checks) || checks.length > CHECKS_MAX || !checks.every(isCheckName) || new Set(checks).size !== checks.length) {
    fail(`required_checks is not a list of at most ${CHECKS_MAX} distinct check names`, 'bad-classification');
  }
  if (doc.accessibility_gate !== undefined && !ACCESSIBILITY_VERDICTS.includes(doc.accessibility_gate)) fail(`accessibility_gate is not one of ${ACCESSIBILITY_VERDICTS.join(', ')}`, 'bad-classification');
  const keys = new Set();
  const rows = doc.rows.map((row, i) => {
    const at = `rows[${i}]`;
    if (!isObject(row) || !onlyKeys(row, ROW_KEYS)) fail(`${at} is not a row of known fields`, 'bad-classification');
    if (typeof row.key !== 'string' || !KEY_RE.test(row.key)) fail(`${at}.key is not a finding key`, 'bad-classification');
    if (keys.has(row.key)) fail(`${at}.key ${row.key} is listed twice`, 'bad-classification');
    keys.add(row.key);
    if (!SEVERITIES.includes(row.severity)) fail(`${at}.severity is not one of ${SEVERITIES.join(', ')}`, 'bad-classification');
    if (!PROTECTIONS.includes(row.protected)) fail(`${at}.protected is not one of ${PROTECTIONS.join(', ')}`, 'bad-classification');
    if (typeof row.changes_verdict !== 'boolean' || typeof row.fixable_by_pass !== 'boolean') fail(`${at}: changes_verdict and fixable_by_pass are true or false`, 'bad-classification');
    if (row.severity === 'CRITICAL' && row.protected === 'none') fail(`${at} is CRITICAL but not protected (protected: critical)`, 'contradiction');
    // Decision 4: a CRITICAL always changes the verdict.
    if (row.severity === 'CRITICAL' && row.changes_verdict !== true) fail(`${at} is CRITICAL, which always changes the verdict (changes_verdict: true)`, 'contradiction');
    if (!FINDING_KINDS.includes(row.kind)) fail(`${at}.kind is not one of ${FINDING_KINDS.join(', ')}`, 'bad-classification');
    const kind = derivedKind(row);
    if (row.kind !== kind) fail(`${at} (${row.key}) is stated ${row.kind}, but its facts make it ${kind}`, 'contradiction');
    if (doc.deliverable === 'document' ? !isRepoPath(row.path) : row.path !== undefined) {
      fail(`${at}.path ${doc.deliverable === 'document' ? 'is not the repository-relative path of the document it is in' : 'is given for a deliverable that is no document'}`, 'bad-classification');
    }
    if (row.evidence !== undefined && !(typeof row.evidence === 'string' && row.evidence.length <= EVIDENCE_MAX)) fail(`${at}.evidence is not text of at most ${EVIDENCE_MAX} characters`, 'bad-classification');
    const out = { key: row.key, severity: row.severity, kind, protected: row.protected, changes_verdict: row.changes_verdict, fixable_by_pass: row.fixable_by_pass };
    if (row.path !== undefined) out.path = row.path;
    if (row.evidence !== undefined) out.evidence = row.evidence;
    return out;
  });
  const normalized = {
    v: CLASSIFICATION_VERSION,
    deliverable: doc.deliverable,
    rows,
    required_checks: [...checks],
    ...(doc.accessibility_gate === undefined ? {} : { accessibility_gate: doc.accessibility_gate }),
  };
  return {
    ...normalized,
    stored: normalized,
    sha256: sha256(JSON.stringify(normalized)),
    blockers: rows.filter((r) => r.kind === 'blocker'),
    deferrable: rows.filter((r) => r.kind === 'deferrable'),
    recurring: rows.filter((r) => r.protected === 'recurring'),
  };
}

// ---------------------------------------------------------------------------
// The record

const isKeyList = (v) => Array.isArray(v) && v.length <= CLASSIFICATION_ROWS_MAX && v.every((k) => typeof k === 'string' && KEY_RE.test(k)) && new Set(v).size === v.length;
const ROW_FIELDS = ['key', 'path', 'severity', 'changes_verdict', 'fixable_by_pass'];
const isDeferredRows = (v) => Array.isArray(v) && v.length >= 1 && v.length <= CLASSIFICATION_ROWS_MAX
  && v.every((r) => isObject(r) && onlyKeys(r, ROW_FIELDS) && typeof r.key === 'string' && KEY_RE.test(r.key)
    && (r.path === null || isRepoPath(r.path)) && SEVERITIES.includes(r.severity) && typeof r.changes_verdict === 'boolean' && typeof r.fixable_by_pass === 'boolean')
  && new Set(v.map((r) => r.key)).size === v.length;

// Why the stored classification is not one this version wrote, or null: it
// normalizes to itself and its digest is the one recorded.
function storedClassificationProblem(c, digest) {
  try {
    const again = checkClassification(c);
    if (JSON.stringify(again.stored) !== JSON.stringify(c)) return 'its classification is not in normal form';
    if (again.sha256 !== digest) return 'its classification does not match its digest';
  } catch (err) {
    return `its classification is invalid (${err.message})`;
  }
  return null;
}

function gateProblem(g) {
  if (!isObject(g)) return 'gate is not an object';
  if (!isRefineCapGateId(g.id)) return 'gate.id is not a refine-cap gate id';
  if (!isIsoUtc(g.set_at) || !SHA256_RE.test(g.classification_sha256 ?? '')) return 'gate has no set_at or classification digest';
  if (!(g.evidence_pass === null || PASS_ID_RE.test(g.evidence_pass ?? ''))) return 'gate.evidence_pass is not a pass id';
  const p = storedClassificationProblem(g.classification, g.classification_sha256);
  if (p !== null) return `gate: ${p}`;
  if (g.kind === 'refine-cap') {
    if (!onlyKeys(g, ['id', 'kind', 'set_at', 'evidence_pass', 'classification', 'classification_sha256', 'failed_checks', 'reason', 'exits', 'limits'])) return 'gate has an unknown field';
    if (!Array.isArray(g.failed_checks) || !g.failed_checks.every((n) => g.classification.required_checks.includes(n)) || new Set(g.failed_checks).size !== g.failed_checks.length) return 'gate.failed_checks is not a list of its required checks';
    if (!CAP_REASONS.includes(g.reason)) return 'gate.reason is not a reason';
    if (!Array.isArray(g.exits) || g.exits.length === 0 || !g.exits.every((e) => CAP_EXITS.includes(e)) || g.exits.join() !== CAP_EXITS.filter((e) => g.exits.includes(e)).join()) return 'gate.exits is not an ordered list of exits';
    if (!g.exits.includes('c')) return 'gate.exits does not offer exit (c)';
    if (!isKeyList(g.limits)) return 'gate.limits is not a list of finding keys';
    return null;
  }
  if (g.kind === 'recurring-finding') {
    if (!onlyKeys(g, ['id', 'kind', 'set_at', 'evidence_pass', 'classification', 'classification_sha256', 'keys'])) return 'gate has an unknown field';
    if (!isKeyList(g.keys) || g.keys.length === 0) return 'gate.keys is not a list of finding keys';
    if (g.keys.some((k) => !g.classification.rows.some((r) => r.key === k && r.protected === 'recurring'))) return 'gate.keys names a finding its classification does not hold as recurring';
    return null;
  }
  return 'gate.kind is not refine-cap or recurring-finding';
}

/** Why `doc` is not a valid document of this version, or null. */
export function refineCapProblem(doc) {
  if (!isObject(doc)) return 'not an object';
  if (!onlyKeys(doc, ['v', 'run', 'gate', 'resolved', 'hold', 'checks'])) return 'unknown field';
  if (doc.v !== REFINE_CAP_VERSION) return `v is not ${REFINE_CAP_VERSION}`;
  if (!isRefineRunId(doc.run)) return 'run is not a refine-run id';
  if (doc.gate !== null) {
    const p = gateProblem(doc.gate);
    if (p !== null) return p;
  }
  if (!Array.isArray(doc.resolved) || doc.resolved.length > RESOLVED_MAX) return `resolved is not a list of at most ${RESOLVED_MAX}`;
  const ids = new Set();
  for (const [i, r] of doc.resolved.entries()) {
    if (!isObject(r) || !onlyKeys(r, ['id', 'kind', 'exit', 'resolved_at', 'resolution_sha256', 'keys', 'deferred', 'pass'])) return `resolved[${i}] is not a resolution`;
    if (!isRefineCapGateId(r.id) || ids.has(r.id)) return `resolved[${i}].id is not a distinct gate id`;
    ids.add(r.id);
    if (r.kind === 'refine-cap') {
      if (!CAP_EXITS.includes(r.exit) || r.keys !== undefined || r.deferred !== undefined || r.pass !== undefined) return `resolved[${i}] is not a resolution of its gate`;
    } else if (r.kind !== 'recurring-finding' || !RECURRING_ANSWERS.includes(r.exit) || !isKeyList(r.keys)
      || (r.exit === 'defer' ? !isDeferredRows(r.deferred) || r.deferred.map((x) => x.key).join() !== r.keys.join() : r.deferred !== undefined)
      || !(r.pass === null || PASS_ID_RE.test(r.pass ?? ''))) {
      return `resolved[${i}] is not a resolution of its gate`;
    }
    if (!isIsoUtc(r.resolved_at) || !SHA256_RE.test(r.resolution_sha256 ?? '')) return `resolved[${i}] has no time or digest`;
  }
  if (doc.gate !== null && ids.has(doc.gate.id)) return 'the pending gate is also resolved';
  if (doc.hold !== null) {
    const h = doc.hold;
    if (!isObject(h) || !onlyKeys(h, ['gate', 'run_ended_at', 'follow_up_sha256', 'set_at', 'consumed'])) return 'hold is not a hold';
    if (!ids.has(h.gate) || !isIsoUtc(h.run_ended_at) || !SHA256_RE.test(h.follow_up_sha256 ?? '') || !isIsoUtc(h.set_at)) return 'hold does not name a resolved gate, its run\'s end and its follow-up';
    if (!(h.consumed === null || (isObject(h.consumed) && onlyKeys(h.consumed, ['to', 'at', 'decision_sha256']) && HOLD_DESTINATIONS.includes(h.consumed.to)
      && isIsoUtc(h.consumed.at) && SHA256_RE.test(h.consumed.decision_sha256 ?? '')))) return 'hold.consumed is not {to, at, decision_sha256}';
  }
  if (!Array.isArray(doc.checks) || doc.checks.length > CHECKS_MAX) return `checks is not a list of at most ${CHECKS_MAX}`;
  const names = new Set();
  for (const [i, c] of doc.checks.entries()) {
    if (!isObject(c) || !onlyKeys(c, ['name', 'result', 'tree', 'recorded_at']) || !isCheckName(c.name) || names.has(c.name)) return `checks[${i}] is not a distinct check`;
    names.add(c.name);
    if (!CHECK_RESULTS.includes(c.result) || !OBJECT_ID_RE.test(c.tree ?? '') || !isIsoUtc(c.recorded_at)) return `checks[${i}] has no result, tree or time`;
  }
  return null;
}

/** Decode the scalar: absent, ok, or unreadable with why. Only the encoder's own text is ok. */
export function decodeRefineCap(raw) {
  if (raw === undefined || raw === null) return { state: 'absent', doc: null, diagnostic: null };
  if (typeof raw !== 'string') return { state: 'unreadable', doc: null, diagnostic: `${REFINE_CAP_KEY} is not a JSON document in a string scalar` };
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    return { state: 'unreadable', doc: null, diagnostic: `${REFINE_CAP_KEY} is not JSON (${err.message})` };
  }
  const problem = refineCapProblem(doc);
  if (problem !== null) return { state: 'unreadable', doc: null, diagnostic: `${REFINE_CAP_KEY}: ${problem}` };
  if (JSON.stringify(doc) !== raw) return { state: 'unreadable', doc: null, diagnostic: `${REFINE_CAP_KEY} is not the encoder's canonical text (a duplicate member, or edited by hand)` };
  return { state: 'ok', doc, diagnostic: null };
}

/** Encode a document, refusing one this version cannot read back. */
export function encodeRefineCap(doc) {
  const problem = refineCapProblem(doc);
  if (problem !== null) fail(`${REFINE_CAP_KEY}: refusing to write an invalid record (${problem})`, 'invalid');
  return JSON.stringify(doc);
}

/**
 * The document of `runId` to edit: a copy of the decoded one, or a new one.
 * A document of an earlier run is replaced only once no hold of it is
 * outstanding and no gate of it is pending; an unreadable one is never
 * overwritten.
 */
export function editableRefineCap(raw, runId) {
  const d = decodeRefineCap(raw);
  if (d.state === 'unreadable') fail(`the refine-cap record cannot be read (${d.diagnostic}); nothing was written`, 'unreadable');
  if (d.doc !== null && d.doc.run === runId) return structuredClone(d.doc);
  if (d.doc !== null && outstandingHold(d.doc) !== null) fail(`refine run ${d.doc.run} left a follow-up hold not yet taken (refine-hold --to critique|commit|close); nothing was written`, 'hold-outstanding');
  if (d.doc !== null && d.doc.gate !== null) fail(`refine run ${d.doc.run} has a refine-cap gate pending (${d.doc.gate.id}); nothing was written`, 'gate-pending');
  return { v: REFINE_CAP_VERSION, run: runId, gate: null, resolved: [], hold: null, checks: [] };
}

/** The hold not yet taken, or null. */
export function outstandingHold(doc) {
  return doc?.hold && doc.hold.consumed === null ? doc.hold : null;
}

/** Record a required check's result on `tree`, the latest per name. */
export function recordCheck(doc, { name, result, tree, now }) {
  if (!isCheckName(name)) fail(`${JSON.stringify(name)} is not a check name`, 'bad-check');
  if (!CHECK_RESULTS.includes(result)) fail(`the check result is not one of ${CHECK_RESULTS.join(', ')}`, 'bad-check');
  if (!OBJECT_ID_RE.test(tree ?? '')) fail('the check names no working tree', 'bad-check');
  const next = structuredClone(doc);
  next.checks = next.checks.filter((c) => c.name !== name);
  if (next.checks.length >= CHECKS_MAX) fail(`the run records ${CHECKS_MAX} checks already`, 'bad-check');
  next.checks.push({ name, result, tree, recorded_at: now });
  return next;
}

/**
 * The required checks on `tree`: those recorded `failed` on it (a failing
 * check is a blocker, Decision 2) and those not proved passed on it (not
 * recorded, or recorded on another tree), each with why.
 */
export function checkStates(doc, required, tree) {
  const failed = [];
  const missing = [];
  for (const name of required) {
    const c = doc.checks.find((x) => x.name === name);
    if (c === undefined) missing.push({ name, why: 'not recorded' });
    else if (c.tree !== tree) missing.push({ name, why: 'recorded on another working tree' });
    else if (c.result !== 'passed') failed.push({ name, why: `recorded ${c.result}` });
  }
  return { failed, missing };
}

/** The required checks not recorded `passed` on `tree`, each with why. */
export function checksMissing(doc, required, tree) {
  const { failed, missing } = checkStates(doc, required, tree);
  return [...missing, ...failed];
}

// ---------------------------------------------------------------------------
// The judgment (Decision 3)

/**
 * The recurring answers of the document's run: a Map of finding key to
 * `{exit, at, row}` (row, for a deferral, `{key, path, severity, changes_verdict, fixable_by_pass}`),
 * the latest per key. A Map: a key such as `constructor` is no answer.
 */
export function recurringAnswers(doc) {
  const out = new Map();
  for (const r of doc?.resolved ?? []) {
    if (r.kind !== 'recurring-finding') continue;
    for (const k of r.keys) {
      const row = r.deferred?.find((x) => x.key === k) ?? null;
      // A finding once deferred as verdict-changing stays so, whatever a
      // later answer says of it.
      const verdict = out.get(k)?.verdict === true || row?.changes_verdict === true;
      out.set(k, { exit: r.exit, at: r.resolved_at, pass: r.pass, row, verdict });
    }
  }
  return out;
}

/**
 * The judgment after a settled pass, or at the run's stop: `complete` (the
 * completion predicate holds; the caller proves the limits and the checks),
 * `continue` (a pass is left and nothing stops the loop), `recurring` (a
 * recurring finding the owner has not answered in this run: its gate comes
 * first, Decision 3's order), or `gate` with the reason and the exits offered.
 *
 * `run` is the refine-run record's run (raw); `answers` the recurring answers
 * of this run (recurringAnswers); `keptUnreviewed` the projection's list;
 * `designer` the designer's predicates (Decisions 1 item 4 and 2);
 * `failedChecks` the required checks recorded failed on the tree as it
 * stands, each a blocker a pass can fix.
 */
export function judge({ run, classification, answers = new Map(), keptUnreviewed = [], designer = false, failedChecks = [] }) {
  if (run.state !== 'open') fail(`refine run ${run.id} ended ${run.state}: nothing is left to judge`, 'run-ended');
  if (run.passes.some((p) => p.state === 'open')) fail('a refine pass is open, or its batch is pending or rolling back: settle the pass or finish its rollback first', 'pass-open');
  const settled = run.passes.filter((p) => p.state === 'settled');
  // A *Fix it now* answers the finding on the pass its gate was judged on:
  // one that recurs on a later settled pass is the owner's again. The pass's
  // identity decides, never a time a tie could hide.
  const lastId = settled.at(-1)?.id ?? null;
  // A deferral answers the finding at the severity the owner accepted: one the
  // latest classification lists at another severity is the owner's again.
  const rowOf = new Map(classification.rows.map((r) => [r.key, r]));
  const regraded = (key, a) => a.exit === 'defer' && rowOf.has(key) && rowOf.get(key).severity !== a.row?.severity;
  const answered = (key) => {
    const a = answers.get(key);
    return a !== undefined && !(a.exit === 'fix-now' && a.pass !== lastId) && !regraded(key, a);
  };
  const unanswered = classification.recurring.filter((r) => !answered(r.key)).map((r) => r.key);
  if (unanswered.length > 0) return { outcome: 'recurring', keys: unanswered, evidence_pass: lastId };
  const last = settled.at(-1) ?? null;
  const finalSettled = settled.some((p) => p.final);
  // Every deferral the owner made in this run stays an obligation, whether
  // or not the latest classification lists it again: a known limit to prove.
  // An accepted finding that changes the verdict never counts as closed.
  // A deferral changes the verdict when its row did, or when the latest
  // classification now says so (a finding escalated since): either way it
  // stays a blocker, with the latest row's fixability when it is listed, else
  // the deferred row's.
  const latest = new Map(classification.rows.map((r) => [r.key, r]));
  // A blocker of another kind than the recurrence the owner answered (a peer
  // now contests it, a veto, a CRITICAL) outweighs the deferral.
  const isNewBlocker = (r) => r !== undefined && r.kind === 'blocker' && r.protected !== 'recurring';
  const deferred = [...answers.entries()].filter(([, a]) => a.exit === 'defer')
    .map(([key, a]) => ({ key, ...a, blocks: a.row.changes_verdict || a.verdict === true || latest.get(key)?.changes_verdict === true || isNewBlocker(latest.get(key)) || regraded(key, a) }));
  const deferredKeys = new Set(deferred.map((d) => d.key));
  // A finding once deferred as verdict-changing, listed again, is a blocker
  // whatever its later answer (a fix-now included) or its new row says.
  const onceVerdict = classification.rows.filter((r) => !deferredKeys.has(r.key) && answers.get(r.key)?.verdict === true && !classification.blockers.some((b) => b.key === r.key));
  const blockers = [
    ...classification.blockers.filter((r) => !deferredKeys.has(r.key)),
    ...onceVerdict,
    ...deferred.filter((d) => d.blocks).map((d) => ({ key: d.key, fixable_by_pass: latest.get(d.key)?.fixable_by_pass ?? d.row.fixable_by_pass })),
    ...failedChecks.map((name) => ({ key: `check:${name}`, fixable_by_pass: true })),
  ];
  const limits = [
    ...classification.deferrable.filter((r) => !deferredKeys.has(r.key) && !onceVerdict.includes(r)).map((r) => r.key),
    ...deferred.filter((d) => !d.blocks).map((d) => d.key),
  ];
  // The designer's predicates: no accessibility FAIL; positive convergence
  // evidence (a converged re-critique, or the gate's PASS or CONDITIONAL);
  // an accepted entry counts as closed only once a re-critique with it
  // deferred has converged; an accepted veto finding never does.
  const convergedAfter = (iso) => last?.recritique_only === true && last.converged === true && Date.parse(last.settled_at) > Date.parse(iso);
  // A latest re-critique that did not converge holds every persona's run
  // open (the run's end refuses to complete on it, K-2).
  const unconverged = last?.recritique_only === true && last.converged === false;
  const designerHolds = !designer || (
    classification.accessibility_gate !== 'FAIL'
    && ((last?.recritique_only === true && last.converged === true) || classification.accessibility_gate === 'PASS' || classification.accessibility_gate === 'CONDITIONAL')
    && deferred.every((d) => convergedAfter(d.at))
    && !classification.rows.some((r) => r.protected === 'veto'));
  const predicate = blockers.length === 0 && designerHolds && !unconverged;
  const bAllowed = predicate && keptUnreviewed.length === 0;
  const base = { blockers: blockers.map((r) => r.key), limits, evidence_pass: last?.id ?? null, predicate, failed_checks: [...failedChecks] };
  const gate = (reason, exits) => ({ outcome: 'gate', reason, exits, ...base });
  if (run.rejected_batches >= 2) return gate('batches-rejected', bAllowed ? ['b', 'c'] : ['c']);
  if (blockers.length > 0 && blockers.every((r) => r.fixable_by_pass === false)) return gate('unfixable', ['c']);
  const passesLeft = settled.length < REFINE_PASS_BUDGET || run.final_grant === 'open';
  // `passes_left`: whether a pass is left should the limits not be provable;
  // with none, the writer sets the gate (exit (c)) rather than leave the run
  // with no way on.
  if (predicate && settled.length >= 1 && (classification.deferrable.length === 0 || finalSettled) && keptUnreviewed.length === 0) return { outcome: 'complete', passes_left: passesLeft, ...base };
  if (passesLeft) return { outcome: 'continue', ...base };
  if (run.final_grant === 'none') return gate('budget', bAllowed ? ['a', 'b', 'c'] : ['a', 'c']);
  return gate('budget', ['c']);
}

/**
 * Whether the generic `refine-run --action end --state complete` may end the
 * run: only within the budget, with no final pass granted, no batch rejected
 * twice and no gate of the run recorded. Past that, the
 * judgment completes the run (Decision 3).
 */
export function genericCompleteProblem(run, doc) {
  if (run.rejected_batches >= 2) return `two batches of refine run ${run.id} were rejected entirely: the refine-cap gate decides how it ends (refine-cap --action judge)`;
  // Pass 2 settled with nothing open still ends as today's runbooks end it;
  // a final pass granted (exit (a)) or settled is the judgment's.
  if (run.passes.filter((p) => p.state === 'settled').length > REFINE_PASS_BUDGET || run.final_grant !== 'none') {
    return `refine run ${run.id} is past its budget (its final pass was granted): its completion is judged (refine-cap --action judge)`;
  }
  if (doc?.run === run.id && (doc.gate !== null || doc.resolved.length > 0)) return `refine run ${run.id} met a gate of its own (refine-cap): its completion is judged (refine-cap --action judge)`;
  return null;
}

/** The pending gate the judgment sets, with the classification it read. */
export function setGate(doc, { judgment, classification, now, gateId }) {
  if (doc.gate !== null) fail(`the gate ${doc.gate.id} is pending already`, 'gate-pending');
  const next = structuredClone(doc);
  const common = { id: gateId, set_at: now, evidence_pass: judgment.evidence_pass ?? null, classification: classification.stored, classification_sha256: classification.sha256 };
  next.gate = judgment.outcome === 'recurring'
    ? { id: gateId, kind: 'recurring-finding', ...common, keys: [...judgment.keys] }
    : { id: gateId, kind: 'refine-cap', ...common, failed_checks: [...(judgment.failed_checks ?? [])], reason: judgment.reason, exits: [...judgment.exits], limits: [...judgment.limits] };
  return next;
}

/**
 * The resolution of the pending gate `gateId`, as a clear records it. A
 * replay of a resolved gate with the same resolution (every input that
 * carries the owner's decision) answers `already`; any other clear of a gate
 * that is not the pending one is refused.
 */
export function resolveGate(doc, { gateId, kind, exit, resolution, now }) {
  const digest = sha256(JSON.stringify(resolution));
  const done = doc.resolved.find((r) => r.id === gateId);
  if (done !== undefined) {
    if (done.kind === kind && done.exit === exit && done.resolution_sha256 === digest) return { already: true, doc };
    fail(`the gate ${gateId} was resolved already, with another resolution (exit ${done.exit}); nothing was written`, 'resolved-otherwise');
  }
  if (doc.gate === null) fail(`no ${kind} gate of refine run ${doc.run} is pending (the gate ${gateId} is not one of its); nothing was written`, 'no-gate');
  if (doc.gate.id !== gateId) fail(`the gate ${gateId} is not the pending gate (${doc.gate.id} is); nothing was written`, 'stale-gate');
  if (doc.gate.kind !== kind) fail(`the pending gate ${gateId} is ${doc.gate.kind}, not ${kind}; nothing was written`, 'wrong-gate');
  if (kind === 'refine-cap' && !doc.gate.exits.includes(exit)) fail(`exit (${exit}) is not offered at the gate ${gateId} (it offers ${doc.gate.exits.map((e) => `(${e})`).join(', ')}); nothing was written`, 'exit-not-offered');
  const next = structuredClone(doc);
  const gate = doc.gate;
  next.gate = null;
  const entry = { id: gateId, kind, exit, resolved_at: now, resolution_sha256: digest };
  if (kind === 'recurring-finding') {
    entry.keys = [...gate.keys];
    entry.pass = gate.evidence_pass ?? null;
    if (exit === 'defer') {
      entry.deferred = gate.keys.map((k) => {
        const row = gate.classification.rows.find((r) => r.key === k);
        return { key: k, path: row.path ?? null, severity: row.severity, changes_verdict: row.changes_verdict, fixable_by_pass: row.fixable_by_pass };
      });
    }
  }
  next.resolved.push(entry);
  if (next.resolved.length > RESOLVED_MAX) fail(`refine run ${doc.run} resolved ${RESOLVED_MAX} gates already: route it (exit (c)) or start a new run; nothing was written`, 'too-many-gates');
  return { already: false, doc: next };
}

/**
 * The position exit (c) moves a start workflow to, by persona (owner
 * decision O1 of 2026-12-15): the declared phase of the verb routed to, or
 * the hold phase for a follow-up. A verb chain keeps its phase.
 */
export function routePosition({ route, persona, start }) {
  if (!CAP_ROUTES.includes(route)) fail(`the route is not one of ${CAP_ROUTES.join(', ')}`, 'bad-route');
  const verb = route === 'follow-up' ? 'refine' : route;
  if (!start) return { verb, phase: null };
  if (route === 'follow-up') return { verb, phase: HOLD_PHASE };
  if (persona === 'engineer') return { verb, phase: route === 'decide' ? 'phase-1-brainstorm-decide' : 'phase-1-brainstorm-investigate' };
  return { verb, phase: route === 'decide' ? 'phase-1-decide' : 'phase-1-discover' };
}
