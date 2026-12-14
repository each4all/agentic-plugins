// ADR-0073 Decision 5, item 2 (implementation note of 2026-12-13) — the
// engineer's structured record of a code deliverable's known limits, which
// the Phase 7 commit driver and the landing pull request helper read beside
// the critique outcome's `deferred_at_cap`.
//
// One frontmatter key, `code_limits`: the JSON text of one document in a
// double-quoted scalar, as `critique_outcome` and `refine_runs` are. It stays
// text in the parsed frontmatter and is decoded here on demand, so a document
// this reader cannot use never makes the workflow unreadable, and a release
// that does not know the key carries it through its forward-compat carrier
// byte for byte and never updates it. Only the engineer (commit_surface)
// lists the key; the founder and the designer carry it.
//
// The document (v 1):
//
//   v         1
//   next      the next id number: an id is `K-<n>`, never reused, so a
//             removed entry's id is never issued again
//   entries   [{id, key, state, severity, statement, why | effect, revisit,
//             origin, accepted_by?, written_at}]
//             key        `finding:<id>`, the finding the limit was written for.
//                        A finding id repeats across critiques, so an entry
//                        is upserted by its key within its source (sourceOf:
//                        the refine run, or the gate's decision, it was
//                        written in): a rewrite after an interruption updates
//                        the entry and adds no duplicate, and a later run's
//                        finding of the same id is another entry
//             state      deferred  a deferrable finding left open at the
//                                  budget (why: why it does not change the
//                                  verdict)
//                        accepted  a protected finding the owner accepted at
//                                  another gate (effect: its actual effect on
//                                  the verdict; accepted_by: the gate, the exit
//                                  and the time of that decision)
//             origin     {kind: 'refine-run', run} the refine run it was
//                        written in, or {kind: 'gate', gate, exit,
//                        decided_at} a gate's clear with no refine run open
//   removed   [{id, key, state, origin, accepted_by?, at, reopened_as?}]: entries
//             taken out (a
//             reopened limit). A key listed here (within its source) is not
//             added again unless the request reopens that removal by its id
//             (`reopen: "K-<n>"`), once: the new id is recorded on the
//             removal (`reopened_as`), so a replay of the request changes
//             nothing and, after the new entry is removed too, is refused.
//             The entry so reopened is updated only by a request that names
//             its id, so a stale or delayed request never brings back or
//             overwrites a reopened finding. An accepted entry keeps its
//             accepted_by once removed: only a clear of the gate that
//             accepted it removes or reopens it, and a plain write (no
//             acceptance) never replaces one, nor removes an entry another
//             source wrote. The ids of one key in one source form a chain
//             of reopenings, each link recorded.
//
// Every id issued (K-1 to K-<next - 1>) is an entry or a removal, and an
// entry written at a gate's clear (origin gate) is the accepted entry that
// clear recorded: a record that loses an id, or contradicts its own
// acceptance, reads unknown.
//
// A reader takes the record as it decodes at this version: a later version,
// an unknown state or origin, a duplicate member or any hand edit (the
// scalar is the encoder's canonical text) reads unknown, never as "no
// limits", and every reader fails closed on unknown. A later release that
// changes what an entry means bumps `v`.
//
// The pure functions take and return plain values; nothing here writes. The
// state CLI takes the lock (state.mjs writeCodeLimits), and a gate's clear
// that accepts a finding applies the same transform inside its own write
// (applyCodeLimitsWrite with `acceptedBy`).

import { ACCEPTING_GATES, KnownLimitsError, checkEntryInput, isKnownLimitId } from './known-limits.mjs';
import { isIsoUtc } from './refine-runs.mjs';

// The exits of each accepting gate that accept a protected finding as a
// known limit (ADR-0073 Decision 2): `defer` at recurring-finding, and the
// acceptance as a known limit at critique-cap. The gate's clear (S8) records
// the exit it took under this name.
export const ACCEPTING_EXITS = Object.freeze({
  'recurring-finding': Object.freeze(['defer']),
  'critique-cap': Object.freeze(['accept-known-limit']),
});

export const CODE_LIMITS_KEY = 'code_limits';
export const CODE_LIMITS_VERSION = 1;
// The record's bounds (ADR-0073, owner decision of 2026-12-13): every entry
// is rendered whole in the commit and pull request bodies, so the record is
// bounded instead, and a write past a bound is refused, never truncated.
export const CODE_LIMITS_ENTRIES_MAX = 64;
export const CODE_LIMITS_MAX_BYTES = 24576;
export const CODE_LIMIT_STATES = Object.freeze(['deferred', 'accepted']);
export const CODE_LIMIT_ORIGINS = Object.freeze(['refine-run', 'gate']);
// The commit body's section, after the critique cap's (ADR-0072) one.
export const REFINE_LIMITS_HEADING = 'Known limits deferred at the refine cap (ADR-0073):';
// The note's section (ADR-0073 Decision 5, item 2).
export const NOTE_HEADING = '### Known limits (deferred)';

const ID_RE = /^K-([1-9][0-9]{0,5})$/;
const KEY_RE = /^finding:[A-Za-z0-9._:-]{1,96}$/;
const RUN_ID_RE = /^rr-\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
// A UTC time to the second that is a calendar time (refine-runs' check).
const isTime = (v) => typeof v === 'string' && ISO_RE.test(v) && isIsoUtc(v);
const EXIT_RE = /^[a-z][a-z0-9-]{0,39}$/;
const ID_NUMBER_MAX = 999999;
const DOC_KEYS = ['v', 'next', 'entries', 'removed'];
const ENTRY_KEYS = new Set(['id', 'key', 'state', 'severity', 'statement', 'why', 'effect', 'revisit', 'origin', 'accepted_by', 'written_at']);
const INPUT_KEYS = new Set(['id', 'key', 'accepted', 'severity', 'statement', 'why', 'effect', 'revisit', 'reopen']);

export class CodeLimitsError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'CodeLimitsError';
    this.code = code;
  }
}
const fail = (message, code) => { throw new CodeLimitsError(message, code); };

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const idNumber = (id) => Number(id.match(ID_RE)[1]);
export const isCodeLimitId = (v) => typeof v === 'string' && ID_RE.test(v) && isKnownLimitId(v);
export const isCodeLimitKey = (v) => typeof v === 'string' && KEY_RE.test(v);

function acceptanceProblem(a, at) {
  if (!isObject(a) || Object.keys(a).some((k) => !['gate', 'exit', 'decided_at'].includes(k))) return `${at} is not {gate, exit, decided_at}`;
  if (!ACCEPTING_GATES.includes(a.gate)) return `${at}.gate is not one of ${ACCEPTING_GATES.join(', ')}, the gates whose exits accept a protected finding`;
  if (typeof a.exit !== 'string' || !EXIT_RE.test(a.exit)) return `${at}.exit is not an exit name`;
  if (!ACCEPTING_EXITS[a.gate].includes(a.exit)) return `${at}.exit is not an exit of ${a.gate} that accepts a finding (${ACCEPTING_EXITS[a.gate].join(', ')})`;
  if (!isTime(a.decided_at)) return `${at}.decided_at is not an ISO UTC time`;
  return null;
}

function originProblem(o, at) {
  if (!isObject(o) || !CODE_LIMIT_ORIGINS.includes(o.kind)) return `${at} is not a refine-run or gate origin`;
  if (o.kind === 'refine-run') {
    if (Object.keys(o).some((k) => k !== 'kind' && k !== 'run')) return `${at}: unknown field`;
    if (typeof o.run !== 'string' || !RUN_ID_RE.test(o.run)) return `${at}.run is not a refine-run id`;
    return null;
  }
  const { kind: _kind, ...rest } = o;
  return acceptanceProblem(rest, at);
}

const sameAcceptance = (origin, a) => isObject(a) && origin.gate === a.gate && origin.exit === a.exit && origin.decided_at === a.decided_at;

/** The source an entry's finding id is scoped to: its refine run, or its gate's decision. */
export const sourceOf = (origin) => (origin.kind === 'refine-run' ? `run:${origin.run}` : `gate:${origin.gate}:${origin.decided_at}`);
const identityOf = (e) => `${sourceOf(e.origin)} ${e.key}`;

// The fields an entry holds, as known-limits.mjs checkEntryInput reads them,
// so the code record keeps the document section's field rules (one line, no
// control character, no discovery label, a CRITICAL only as accepted).
function asSectionEntry(e, acceptedBy) {
  return e.state === 'accepted'
    ? { id: e.id, key: e.key, accepted: true, severity: e.severity, statement: e.statement, effect: e.effect, gate: acceptedBy?.gate, decision: acceptedBy?.decided_at, revisit: e.revisit }
    : { id: e.id, key: e.key, severity: e.severity, statement: e.statement, why: e.why, revisit: e.revisit };
}

function entryProblem(e, at) {
  if (!isObject(e)) return `${at} is not an object`;
  for (const k of Object.keys(e)) if (!ENTRY_KEYS.has(k)) return `${at}: unknown field ${JSON.stringify(k)}`;
  if (!isCodeLimitId(e.id)) return `${at}.id is not K-<n>`;
  if (!isCodeLimitKey(e.key)) return `${at}.key is not finding:<id>`;
  if (!CODE_LIMIT_STATES.includes(e.state)) return `${at}.state is not one of ${CODE_LIMIT_STATES.join(', ')}`;
  const accepted = e.state === 'accepted';
  if (accepted ? e.why !== undefined : e.effect !== undefined) return `${at} holds ${accepted ? 'why' : 'effect'}, which a ${e.state} entry does not`;
  if (accepted ? e.accepted_by === undefined : e.accepted_by !== undefined) return `${at}: accepted_by goes with an accepted entry only`;
  if (accepted) {
    const p = acceptanceProblem(e.accepted_by, `${at}.accepted_by`);
    if (p !== null) return p;
  }
  const o = originProblem(e.origin, `${at}.origin`);
  if (o !== null) return o;
  if (e.origin.kind === 'gate' && !(accepted && sameAcceptance(e.origin, e.accepted_by))) {
    return `${at} is written at a gate's clear (origin gate) but is not the accepted entry that clear recorded`;
  }
  if (!isTime(e.written_at)) return `${at}.written_at is not an ISO UTC time`;
  try {
    checkEntryInput(asSectionEntry(e, e.accepted_by), at);
  } catch (err) {
    if (err instanceof KnownLimitsError) return err.message;
    throw err;
  }
  return null;
}

/** Why `doc` is not a valid record of this version, or null. */
export function codeLimitsProblem(doc) {
  if (!isObject(doc)) return 'not an object';
  for (const k of Object.keys(doc)) if (!DOC_KEYS.includes(k)) return `unknown field ${JSON.stringify(k)}`;
  if (doc.v !== CODE_LIMITS_VERSION) return `v is not ${CODE_LIMITS_VERSION}`;
  if (!Number.isInteger(doc.next) || doc.next < 1 || doc.next > ID_NUMBER_MAX + 1) return 'next is not an id number';
  if (!Array.isArray(doc.entries)) return 'entries is not a list';
  if (doc.entries.length > CODE_LIMITS_ENTRIES_MAX) return `entries lists more than ${CODE_LIMITS_ENTRIES_MAX}`;
  if (!Array.isArray(doc.removed)) return 'removed is not a list';
  const ids = new Set();
  const keys = new Set();
  for (const [i, e] of doc.entries.entries()) {
    const p = entryProblem(e, `entries[${i}]`);
    if (p !== null) return p;
    if (idNumber(e.id) >= doc.next) return `entries[${i}].id ${e.id} is at or above next`;
    if (ids.has(e.id)) return `entries[${i}].id ${e.id} is listed twice`;
    if (keys.has(identityOf(e))) return `entries[${i}].key ${e.key} is listed twice for ${sourceOf(e.origin)}`;
    ids.add(e.id);
    keys.add(identityOf(e));
  }
  const byId = new Map(doc.entries.map((e) => [e.id, e]));
  for (const [i, r] of doc.removed.entries()) {
    const at = `removed[${i}]`;
    if (!isObject(r) || Object.keys(r).some((k) => !['id', 'key', 'state', 'origin', 'accepted_by', 'at', 'reopened_as'].includes(k))) return `${at} is not {id, key, state, origin, accepted_by?, at, reopened_as?}`;
    if (!isCodeLimitId(r.id) || idNumber(r.id) >= doc.next) return `${at}.id is not an issued K-<n>`;
    if (!isCodeLimitKey(r.key)) return `${at}.key is not finding:<id>`;
    const o = originProblem(r.origin, `${at}.origin`);
    if (o !== null) return o;
    // A removal keeps the state the entry had: an accepted one keeps its
    // acceptance, so one stripped of it never reads as a plain removal.
    if (!CODE_LIMIT_STATES.includes(r.state)) return `${at}.state is not one of ${CODE_LIMIT_STATES.join(', ')}`;
    if (r.state === 'accepted') {
      const p = acceptanceProblem(r.accepted_by, `${at}.accepted_by`);
      if (p !== null) return p;
    } else if (r.accepted_by !== undefined) return `${at}: accepted_by goes with an accepted removal only`;
    if (r.origin.kind === 'gate' && !sameAcceptance(r.origin, r.accepted_by)) {
      return `${at} was written at a gate's clear (origin gate) but does not keep the acceptance that clear recorded`;
    }
    if (r.reopened_as !== undefined && (!isCodeLimitId(r.reopened_as) || idNumber(r.reopened_as) <= idNumber(r.id) || idNumber(r.reopened_as) >= doc.next)) {
      return `${at}.reopened_as is not an id issued after it`;
    }
    if (!isTime(r.at)) return `${at}.at is not an ISO UTC time`;
    if (ids.has(r.id)) return `${at}.id ${r.id} is listed as an entry too, or twice`;
    ids.add(r.id);
    byId.set(r.id, r);
  }
  // The ids of one key in one source form a chain: each but the last is a
  // removal whose reopened_as is the next, so a reopening link that is lost
  // or forged reads unknown, never as a removal that may be reopened again.
  const chains = new Map();
  for (const item of [...doc.entries, ...doc.removed]) {
    const k = identityOf(item);
    if (!chains.has(k)) chains.set(k, []);
    chains.get(k).push(item);
  }
  for (const chain of chains.values()) {
    chain.sort((a, b) => idNumber(a.id) - idNumber(b.id));
    for (const [j, item] of chain.entries()) {
      const next = chain[j + 1];
      if (next === undefined ? item.reopened_as !== undefined : item.reopened_as !== next.id) {
        return `${item.id} (${item.key} in ${sourceOf(item.origin)}) does not link to the id its key was reopened as next`;
      }
      // An accepted limit is reopened only as accepted, at the same gate.
      if (next !== undefined && item.state === 'accepted' && (next.state !== 'accepted' || next.accepted_by.gate !== item.accepted_by.gate)) {
        return `${next.id} reopens ${item.id}, accepted at ${item.accepted_by.gate}, but not as accepted at that gate`;
      }
    }
  }
  // Every id issued is accounted for: one lost from both lists is a limit
  // that disappeared.
  if (ids.size !== doc.next - 1) return `ids issued (K-1 to K-${doc.next - 1}) are missing from the entries and the removals`;
  return null;
}

/**
 * Decode the scalar as the frontmatter holds it. Never throws.
 *
 * @returns {{state: 'absent'|'ok'|'later-version'|'unreadable', doc: object|null, diagnostic: string|null}}
 */
export function decodeCodeLimits(raw) {
  if (raw === undefined || raw === null) return { state: 'absent', doc: null, diagnostic: null };
  if (typeof raw !== 'string') return { state: 'unreadable', doc: null, diagnostic: `${CODE_LIMITS_KEY} is not a JSON document in a string scalar` };
  if (Buffer.byteLength(raw, 'utf8') > CODE_LIMITS_MAX_BYTES) return { state: 'unreadable', doc: null, diagnostic: `${CODE_LIMITS_KEY} is over ${CODE_LIMITS_MAX_BYTES} bytes` };
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    return { state: 'unreadable', doc: null, diagnostic: `${CODE_LIMITS_KEY} is not JSON (${err.message})` };
  }
  if (isObject(doc) && Number.isInteger(doc.v) && doc.v > CODE_LIMITS_VERSION) {
    return { state: 'later-version', doc: null, diagnostic: `${CODE_LIMITS_KEY} is a later version (v ${doc.v}) than this reader's (v ${CODE_LIMITS_VERSION})` };
  }
  let problem;
  try {
    problem = codeLimitsProblem(doc);
  } catch (err) {
    problem = `not checkable (${err?.message ?? err})`;
  }
  if (problem !== null) return { state: 'unreadable', doc: null, diagnostic: `${CODE_LIMITS_KEY}: ${problem}` };
  // Only the encoder's own text: a duplicate member (which JSON.parse reads
  // as its last value) or any hand edit reads unreadable, never another value.
  if (JSON.stringify(doc) !== raw) return { state: 'unreadable', doc: null, diagnostic: `${CODE_LIMITS_KEY} is not the encoder's canonical text (a duplicate member, or edited by hand)` };
  return { state: 'ok', doc, diagnostic: null };
}

/** The scalar to store; refuses a record this version cannot read back, or one past its bounds. */
export function encodeCodeLimits(doc) {
  const problem = codeLimitsProblem(doc);
  if (problem !== null) fail(`${CODE_LIMITS_KEY}: refusing to write an invalid record (${problem})`, 'invalid');
  const raw = JSON.stringify(doc);
  if (Buffer.byteLength(raw, 'utf8') > CODE_LIMITS_MAX_BYTES) {
    fail(`${CODE_LIMITS_KEY}: the record would be over ${CODE_LIMITS_MAX_BYTES} bytes; limits are never truncated, so the write is refused`, 'too-large');
  }
  return raw;
}

/** The entries a reader lists: [] for no record, the list for one it reads, null for one it cannot (unknown). */
export function activeCodeLimits(decoded) {
  if (decoded?.state === 'absent') return [];
  if (decoded?.state !== 'ok') return null;
  return decoded.doc.entries;
}

function checkInput(e, at, acceptedBy) {
  if (!isObject(e)) fail(`${at} is not an object`, 'bad-entry');
  for (const k of Object.keys(e)) if (!INPUT_KEYS.has(k)) fail(`${at}: unknown field ${JSON.stringify(k)}`, 'bad-entry');
  if (!isCodeLimitKey(e.key)) fail(`${at}.key is not finding:<id> (a code limit has no review ledger)`, 'bad-entry');
  if (e.id !== undefined && !isCodeLimitId(e.id)) fail(`${at}.id is not K-<n>`, 'bad-entry');
  if (e.reopen !== undefined && !isCodeLimitId(e.reopen)) fail(`${at}.reopen is not the K-<n> of the removal it reopens`, 'bad-entry');
  if (e.reopen !== undefined && e.id !== undefined) fail(`${at} reopens a removal and names an id: a reopening is issued a new one`, 'bad-entry');
  if (e.accepted !== undefined && e.accepted !== true) fail(`${at}.accepted is true or absent`, 'bad-entry');
  const accepted = e.accepted === true;
  if (accepted && acceptedBy === undefined) {
    fail(`${at} is an accepted entry: it is written only by the clear of the gate that accepted it, in that clear's own write (ADR-0073 Decision 5, item 2)`, 'accepted-outside-clear');
  }
  const { reopen: _r, accepted: _a, ...fields } = e;
  try {
    checkEntryInput(accepted
      ? { ...fields, accepted: true, gate: acceptedBy.gate, decision: acceptedBy.decided_at }
      : fields, at);
  } catch (err) {
    if (err instanceof KnownLimitsError) fail(err.message, err.code);
    throw err;
  }
  return accepted;
}

/**
 * The request a file holds: JSON, with no member given twice in any object
 * (JSON.parse keeps the last, so a finding in the first would be dropped
 * unseen). Refuses with `bad-request`.
 */
export function parseCodeLimitsRequest(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    fail(`the request is not JSON (${err.message})`, 'bad-request');
  }
  const frames = [];
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const top = frames.at(-1);
      if (top?.object && top.expectKey) {
        const key = JSON.parse(text.slice(i, j + 1));
        if (top.keys.has(key)) fail(`the request gives the member ${JSON.stringify(key)} twice in one object`, 'bad-request');
        top.keys.add(key);
        top.expectKey = false;
      }
      i = j;
    } else if (c === '{') frames.push({ object: true, keys: new Set(), expectKey: true });
    else if (c === '[') frames.push({ object: false });
    else if (c === '}' || c === ']') frames.pop();
    else if (c === ',' && frames.at(-1)?.object) frames.at(-1).expectKey = true;
  }
  return value;
}

/**
 * Validate a write request: `{ upsert?: [entry], remove?: ["K-<n>"] }`. An
 * entry is `{ key: "finding:<id>", id?, severity, statement, why, revisit,
 * reopen? }`, or with `accepted: true` and `effect` in place of `why`
 * when the caller is the accepting gate's clear (`acceptedBy`).
 */
export function checkCodeLimitsRequest(request, { acceptedBy } = {}) {
  if (!isObject(request)) fail('the request is not an object', 'bad-request');
  for (const k of Object.keys(request)) if (k !== 'upsert' && k !== 'remove') fail(`the request: unknown field ${JSON.stringify(k)}`, 'bad-request');
  // A member given is a list: `null` is a malformed request, never "none".
  const upsert = request.upsert === undefined ? [] : request.upsert;
  const remove = request.remove === undefined ? [] : request.remove;
  if (!Array.isArray(upsert) || !Array.isArray(remove)) fail('upsert and remove are lists', 'bad-request');
  if (upsert.length + remove.length === 0) fail('the request upserts and removes nothing', 'bad-request');
  if (upsert.length > CODE_LIMITS_ENTRIES_MAX) fail(`the request upserts more than ${CODE_LIMITS_ENTRIES_MAX} entries`, 'bad-request');
  if (acceptedBy !== undefined) {
    const p = acceptanceProblem(acceptedBy, 'the acceptance');
    if (p !== null) fail(p, 'bad-acceptance');
  }
  upsert.forEach((e, i) => checkInput(e, `upsert[${i}]`, acceptedBy));
  const keys = new Set();
  for (const e of upsert) {
    if (keys.has(e.key)) fail(`${e.key} is upserted twice`, 'bad-request');
    keys.add(e.key);
  }
  for (const id of remove) if (!isCodeLimitId(id)) fail(`remove lists ${JSON.stringify(id)}, which is not K-<n>`, 'bad-request');
  if (new Set(remove).size !== remove.length) fail('remove lists an id twice', 'bad-request');
  return { upsert, remove };
}

// An origin or an acceptance compared by its members, whatever their order.
const canonical = (v) => (isObject(v) ? JSON.stringify(Object.keys(v).sort().map((k) => [k, v[k]])) : JSON.stringify(v));
const sameFields = (a, b) => ['state', 'severity', 'statement', 'why', 'effect', 'revisit'].every((k) => a[k] === b[k])
  && canonical(a.origin) === canonical(b.origin) && canonical(a.accepted_by) === canonical(b.accepted_by);
// Stored in one member order, so the same write gives the same text.
const originOf = (o) => (o.kind === 'refine-run' ? { kind: o.kind, run: o.run } : { kind: o.kind, gate: o.gate, exit: o.exit, decided_at: o.decided_at });
const acceptanceOf = (a) => ({ gate: a.gate, exit: a.exit, decided_at: a.decided_at });

/**
 * Apply one write to the decoded record (`raw`, the scalar or undefined):
 * entries upserted by key (an existing one keeps its id; a new one takes the
 * next), ids removed. `origin` is where the write is made: `{kind:
 * 'refine-run', run}`, or `{kind: 'gate', gate, exit, decided_at}` from a
 * gate's clear with no refine run open; `acceptedBy`, the acceptance an
 * accepted entry records (the gate's clear only). The same request again
 * changes nothing. A record this version cannot read is never overwritten.
 *
 * @returns {{raw: string, changed: boolean, issued: string[], removed: string[], entries: object[]}}
 */
export function applyCodeLimitsWrite(raw, request, { origin, acceptedBy = undefined, now }) {
  const req = checkCodeLimitsRequest(request, { acceptedBy });
  const op = originProblem(origin, 'the origin');
  if (op !== null) fail(op, 'bad-origin');
  if (origin.kind === 'gate' && !sameAcceptance(origin, acceptedBy)) {
    fail('a write at a gate\'s clear (origin gate) records that clear\'s acceptance, the same gate, exit and time', 'bad-origin');
  }
  if (origin.kind === 'gate' && request?.upsert?.some?.((e) => e?.accepted !== true)) {
    fail('a write at a gate\'s clear (origin gate) writes accepted entries only', 'bad-origin');
  }
  if (!isTime(now)) fail('now is not an ISO UTC time', 'bad-time');
  const decoded = decodeCodeLimits(raw);
  if (decoded.state !== 'ok' && decoded.state !== 'absent') {
    fail(`the code limits record cannot be read (${decoded.diagnostic}), and is never overwritten; nothing was written`, 'unreadable');
  }
  const doc = decoded.doc === null ? { v: CODE_LIMITS_VERSION, next: 1, entries: [], removed: [] } : structuredClone(decoded.doc);
  let changed = false;
  const issued = [];
  const removedNow = [];
  for (const id of req.remove) {
    const i = doc.entries.findIndex((e) => e.id === id);
    if (i < 0) {
      if (doc.removed.some((r) => r.id === id)) continue;
      fail(`${id} is not an entry of this record; nothing was written`, 'unknown-id');
    }
    const was = doc.entries[i];
    if (was.state === 'accepted' && acceptedBy?.gate !== was.accepted_by.gate) {
      fail(`${was.id} is a limit the owner accepted at ${was.accepted_by.gate}: only that gate's clear removes it; nothing was written`, 'accepted-entry');
    }
    if (acceptedBy === undefined && sourceOf(was.origin) !== sourceOf(origin)) {
      fail(`${was.id} was written in ${sourceOf(was.origin)}, not in this write's ${sourceOf(origin)}: a write removes only its own source's limits; nothing was written`, 'other-source');
    }
    const [gone] = doc.entries.splice(i, 1);
    // An accepted entry keeps its acceptance once removed, so only its gate
    // reopens it (ADR-0073 Decision 5, item 2).
    doc.removed.push({ id: gone.id, key: gone.key, state: gone.state, origin: gone.origin, ...(gone.accepted_by === undefined ? {} : { accepted_by: gone.accepted_by }), at: now });
    removedNow.push(gone.id);
    changed = true;
  }
  for (const input of req.upsert) {
    const accepted = input.accepted === true;
    const fields = {
      state: accepted ? 'accepted' : 'deferred',
      severity: input.severity,
      statement: input.statement,
      ...(accepted ? { effect: input.effect } : { why: input.why }),
      revisit: input.revisit,
      origin: originOf(origin),
      ...(accepted ? { accepted_by: acceptanceOf(acceptedBy) } : {}),
    };
    const source = sourceOf(origin);
    const wasRemoved = doc.removed.some((r) => r.key === input.key && sourceOf(r.origin) === source);
    if (input.reopen !== undefined) {
      // A reopening names the removal it reopens, once (Decision 7, item 2):
      // the id it was issued is recorded on that removal.
      const r = doc.removed.find((x) => x.id === input.reopen && x.key === input.key && sourceOf(x.origin) === source);
      if (r === undefined) fail(`${input.reopen} is not a removal of ${input.key} in ${source}; nothing was written`, 'unknown-id');
      if (r.state === 'accepted' && (!accepted || acceptedBy?.gate !== r.accepted_by.gate)) {
        fail(`${r.id} is a limit the owner accepted at ${r.accepted_by.gate}: only that gate's clear reopens it; nothing was written`, 'accepted-entry');
      }
      if (r.reopened_as !== undefined) {
        const cur = doc.entries.find((e) => e.id === r.reopened_as);
        if (cur !== undefined && sameFields(cur, fields)) continue;
        fail(`${input.reopen} was reopened already, as ${r.reopened_as}${cur === undefined ? ', which was removed since' : ''}: a write to it names that id; nothing was written`, 'stale-write');
      }
      if (doc.entries.some((e) => e.key === input.key && sourceOf(e.origin) === source)) {
        fail(`${input.key} has an entry in ${source} already: a reopening adds the one removed; nothing was written`, 'stale-write');
      }
      if (doc.next > ID_NUMBER_MAX) fail('the record has issued every id it can', 'ids-exhausted');
      const id = `K-${doc.next}`;
      doc.next += 1;
      r.reopened_as = id;
      doc.entries.push({ id, key: input.key, ...fields, written_at: now });
      issued.push(id);
      changed = true;
      continue;
    }
    const at = doc.entries.findIndex((e) => e.key === input.key && sourceOf(e.origin) === source);
    if (at >= 0) {
      const was = doc.entries[at];
      if (input.id !== undefined && input.id !== was.id) fail(`${input.key} is ${was.id}, not ${input.id}; nothing was written`, 'id-mismatch');
      // A reopened limit is updated only by a request naming its current id:
      // a delayed retry of the write before the removal would overwrite it.
      if (wasRemoved && input.id === undefined) {
        fail(`${input.key} was reopened as ${was.id}: a write to it names that id (a request without one is older than the reopening); nothing was written`, 'stale-write');
      }
      // As for a removal: only a clear of the gate that accepted it writes it
      // again, so neither a deferral nor another gate takes it over.
      if (was.state === 'accepted' && (!accepted || acceptedBy?.gate !== was.accepted_by.gate)) {
        fail(`${was.id} is a limit the owner accepted at ${was.accepted_by.gate}: only that gate's clear writes it again, as accepted, never as a deferral nor from another gate's clear (that gate's clear removes it); nothing was written`, 'accepted-entry');
      }
      // An entry written again from the same refine finding: unchanged, it is
      // left as it is (its time included), so a rerun changes nothing.
      const next = { id: was.id, key: was.key, ...fields, written_at: was.written_at };
      if (sameFields(was, next)) continue;
      doc.entries[at] = { ...next, written_at: now };
      changed = true;
      continue;
    }
    if (input.id !== undefined) fail(`${input.id} is not an entry of this record (an id is issued by the record, never given); nothing was written`, 'unknown-id');
    if (wasRemoved) {
      fail(`${input.key} was removed (a reopened limit): it is written again only as a reopening of that removal (reopen: its K-<n>), which issues a new id; nothing was written`, 'removed-key');
    }
    if (doc.next > ID_NUMBER_MAX) fail('the record has issued every id it can', 'ids-exhausted');
    const id = `K-${doc.next}`;
    doc.next += 1;
    doc.entries.push({ id, key: input.key, ...fields, written_at: now });
    issued.push(id);
    changed = true;
  }
  if (doc.entries.length > CODE_LIMITS_ENTRIES_MAX) fail(`the record would hold more than ${CODE_LIMITS_ENTRIES_MAX} entries; limits are never truncated, so the write is refused`, 'too-many');
  const out = changed ? encodeCodeLimits(doc) : (decoded.doc === null ? undefined : raw);
  return { raw: out, changed, issued, removed: removedNow, entries: doc.entries };
}

/**
 * One line per entry, in the commit body's form (phase7-commit.mjs
 * LIMIT_LINE_RE), with every field the entry holds: the record is bounded so
 * that no entry is ever shortened (ADR-0073, owner decision of 2026-12-13).
 */
export function codeLimitLines(entries) {
  return entries.map((e) => (e.state === 'accepted'
    ? `- ${e.id} (${e.severity}): accepted at ${e.accepted_by.gate} (exit ${e.accepted_by.exit}, decided ${e.accepted_by.decided_at}): ${e.statement} — effect: ${e.effect}; revisit: ${e.revisit}`
    : `- ${e.id} (${e.severity}): ${e.statement} — why it does not change the verdict: ${e.why}; revisit: ${e.revisit}`));
}

/** The note's section for the entries: the heading, then one line per entry with every field. */
export function renderCodeLimitsNote(entries) {
  if (entries.length === 0) return `${NOTE_HEADING}\n\nNone.\n`;
  const lines = entries.map((e) => (e.state === 'accepted'
    ? `- **${e.id}** (${e.severity}, accepted at ${e.accepted_by.gate}, ${e.accepted_by.exit}, ${e.accepted_by.decided_at}) ${e.statement} — effect: ${e.effect}; revisit: ${e.revisit}`
    : `- **${e.id}** (${e.severity}) ${e.statement} — why it does not change the verdict: ${e.why}; revisit: ${e.revisit}`));
  return `${NOTE_HEADING}\n\n${lines.join('\n')}\n`;
}
