// ADR-0073 Decision 5, items 1, 4 and 5 (implementation note of 2026-12-11) —
// the closing `## Known limits` section of a document deliverable, and the
// record of each write to it.
//
// The section is the document's last top-level block run: the heading
// `## Known limits` (a localized label may follow in parentheses), a counter
// comment `<!-- next K-<n> -->`, and one entry per limit, each with an id
// `K-<n>`, its severity, a one-line statement and either why it does not
// change the verdict (a deferred limit) or its effect on the verdict and the
// owner decision that accepted it at another gate (an accepted entry), and the
// condition to revisit it. Nothing follows the section, and this module reads
// and writes it only in that one form, so two versions of a document can be
// proved byte for byte to differ by one recorded write of the section alone.
//
// The rules this module holds:
// - A document holds one section or none. A heading named Known limits in
//   another form (another level, a Setext underline, extra spaces, a section
//   number, punctuation after it, an invisible character), a second
//   one, a block after the section (a heading, a paragraph, a fence), an
//   entry that is not in the form below, a duplicate id, a bare CR or mixed
//   line endings, and a byte-order mark at the start are refused, and the
//   document is left as it is.
// - An id is never reused: the counter in the section names the next one, and
//   an id is allocated as one more than the highest of the counter, the
//   section's ids and the record's high-water mark for that path. Removing an
//   entry leaves the counter where it is.
// - The text before the section is never changed. The write owns the
//   separator between that text and the section (the blank run it replaces,
//   with no final newline or several trailing blank lines alike) and the
//   section itself; `cut` is where the text before ends.
// - No field, label or existing entry carries a source-of-discovery label
//   (`[Local]`, `[Peer]`, `[Both]`, a host-named one, `LOCAL-ONLY`,
//   `PEER-ONLY`): the saved artifact never says whether a peer ran.
//
// The record (`known_limits`, a frontmatter scalar holding the JSON text of
// one document) keeps, per path, the high-water mark of the ids issued and
// the stable key each entry was written under (a ledger finding with its
// ledger's own id, or a refine finding id), and each write as an operation:
// its id, the refine run it was made in, the offset `cut`, the sha256 of the
// text before it, of the whole file before and after, the two regions (the
// text from `cut` to the end) before and after, the file's mode and the keys
// the path held before it. An operation is recorded `pending` before the file
// is written and `applied` after, so an interrupted write is completed from
// the record: from the before state, in its mode, it is applied, at the after
// state it is acknowledged, and in any other state it is withdrawn: its ids
// stay issued, the keys go back to those it found, but for a binding whose
// whole entry (the list item CommonMark reads, every line of it) the file's
// closing section still holds exactly as the write made it, and once. Out of
// the writer's form, that section is the text from the one top-level heading
// named Known limits to the next top-level heading of its level or above, a
// byte-order mark before the document set aside. The record is pruned of its oldest applied operations past its
// bounds; a pending operation and the per-path marks are never dropped.
//
// This module is pure: the state CLI takes the lock, reads and writes the
// file, and reads git for the evidence (state.mjs writeKnownLimits and
// knownLimitsEvidence).

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

export const KNOWN_LIMITS_KEY = 'known_limits';
export const KNOWN_LIMITS_VERSION = 1;
export const KNOWN_LIMITS_SEVERITIES = Object.freeze(['CRITICAL', 'MAJOR', 'MINOR', 'SUGGESTION']);
// The gates whose own exits accept a protected finding (ADR-0073 Decision 2):
// recurring-finding's defer and critique-cap's acceptance as a known limit.
export const ACCEPTING_GATES = Object.freeze(['critique-cap', 'recurring-finding']);
export const KNOWN_LIMITS_OPS_MAX = 32;
export const KNOWN_LIMITS_REGION_MAX = 16384;
export const KNOWN_LIMITS_RECORD_MAX_BYTES = 98304;
export const KNOWN_LIMITS_ENTRIES_MAX = 200;
const FIELD_MAX = 1000;
const LABEL_MAX = 80;
const ID_NUMBER_MAX = 999999;
const KEYS_PER_PATH_MAX = 400;

export const OP_STATES = Object.freeze(['pending', 'applied']);
const OP_ID_RE = /^kl-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$/;
const ID_RE = /^K-([1-9][0-9]{0,5})$/;
const ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const RUN_ID_RE = /^rr-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$/;
const KEY_RE = /^(?:ledger:[0-9a-f]{8,64}:[A-Za-z0-9._-]{1,64}|finding:[A-Za-z0-9._:-]{1,96})$/;
// The section's own heading, or a hand-written one in another form, which is
// refused.
// A heading named Known limits in any spacing or case, with an optional label
// in parentheses: "Known limits of pricing" is another heading. The label is
// matched on the decoded text whatever it holds, so one whose entity or escape
// decodes to a parenthesis, or one left open, is still this heading, and
// refused by its form; a label that does not close at the end of the name
// (`Known limits (memory) and performance`) makes another heading. A section
// number before the name, a run of punctuation or symbols after it, the two
// words joined or hyphenated, and a character a reader does not see inside it
// still name this heading in another form: refused, never written beside, and
// so does a run of symbols, pictographs or keycaps before it, a dash or a
// colon after the run included (`⚠️ Known limits`, `⚠️ — Known limits`,
// `1️⃣ Known limits`), or after it (`Known limits ℹ️`). A
// section number (digits, a Roman numeral up to XXXIX, a letter) is marked as
// one: punctuation after it (`7.`, `1)`, `7:`, `7 -`, `7 .`, `II.`), a dotted
// form (`A.2`, `1.a`, `A.2a —`), parentheses (`(1)`, `( 7 )`) or a section sign (`§7`,
// `§7 —`); digits with a letter (`7a`) are one in all of these but before a
// colon or a dash alone (`3D:`, `7a -`). A bare number or letter is a word of another heading (`3 known
// limits`, `A known limits`), and so is a word that is no such numeral: a
// longer one or an acronym (`Mild: known limits`, `CLI: Known limits`, `3D:
// Known limits`, `MIX.`). Punctuation only ends the name: `Known limits:
// memory and speed` is another heading. The text is trimmed before the match.
// Each alternative reads a character one way only (a numeral letter i, v or x
// is never a letter of the letter branch, and the tail after the label's
// closing parenthesis holds no other `)`), so a long heading is matched in
// linear time. (The lookbehind that keeps a Roman numeral from matching
// empty changes no outcome: an empty one stands only before i, v or x, where
// nothing that follows can match. It keeps the branches plainly disjoint.)
// The normalization before the match (NFKC, below) is the platform's, and is
// not linear on a long run of combining marks; it runs once on each part of
// the text.
const NUMERAL = '(?:[0-9]{1,6}|(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3})(?<=[ivx])|[a-hj-uwyz])';
const SECTION_NUMBER = `(?:[0-9]{1,6}[a-z]|${NUMERAL})`;
const KNOWN_LIMITS_NAME_RE = new RegExp(
  '^'
  + `(?:(?:\\u00a7\\s*${SECTION_NUMBER}(?:[.-]${SECTION_NUMBER})*(?:\\s*[.):]|\\s*[-\\u2010-\\u2015])?`
  + `|\\(\\s*${SECTION_NUMBER}(?:\\.${SECTION_NUMBER})*\\s*\\)`
  + `|${SECTION_NUMBER}(?:\\.${SECTION_NUMBER})*\\s*[.)]`
  + `|${NUMERAL}(?:\\.${NUMERAL})*(?:\\s*:|\\s*[-\\u2010-\\u2015])`
  + `|${SECTION_NUMBER}(?:\\.${SECTION_NUMBER})+(?:\\s*:|\\s*[-\\u2010-\\u2015])?)\\s*)?`
  + 'known[\\s_\\u2010-\\u2015-]*limits(?:\\s*\\((?:[^)]*|.*\\)(?:\\s*(?:[^\\P{P})]|\\p{S})+)?)|\\s*[\\p{P}\\p{S}]+)?$',
  'isu',
);
// What a reader does not see (Unicode Cf: zero-width space and joiners, soft
// hyphen, direction marks, word joiner; and the other default-ignorable code
// points: the combining grapheme joiner, variation selectors) is removed, and
// the text compatibility-normalized (NFKC: a full-width digit, an ellipsis),
// before the name is matched.
const INVISIBLE_RE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
// A run of symbols, pictographs or keycaps (`1️⃣`: a digit, `#` or `*` with
// the enclosing keycap mark, once the variation selector is removed), each
// with the marks after it, before the name, and a dash or a colon after the
// run, set aside after what a reader does not see is removed and before the
// normalization, which turns some into letters (`ℹ️` into `i`, `™` into
// `TM`). Each step of the run starts on a character no other step and no
// space can start on, so it is read in linear time.
const PICTOGRAPHIC_PREFIX_RE = /^(?:(?:[0-9#*]\u20e3|[\p{S}\p{Extended_Pictographic}])\p{M}*\s*)+(?:[-\u2010-\u2015:]\s*)?/u;
const MARK_CHAR_RE = /^\p{M}$/u;
const SPACE_CHAR_RE = /^\s$/u;
// After the name, punctuation joins the run (`Known limits ℹ️:`), but for a
// parenthesis, which closes or opens a label.
const TRAILING_CHAR_RE = /^(?![()])[\p{S}\p{Extended_Pictographic}\p{P}]$/u;
// The same run after the name (`Known limits ℹ️`, `Known limits ℹ️:`), set
// aside by walking back from the end of the text, one character at a time: a
// pattern anchored at the end would retry a long run from each of its
// characters. The name's own pattern takes any run of punctuation and symbols
// after it, so setting one aside changes no other outcome.
function withoutTrailingSymbols(text) {
  const cs = Array.from(text);
  let cut = cs.length;
  for (;;) {
    let i = cut;
    while (i > 0 && SPACE_CHAR_RE.test(cs[i - 1])) i--;
    let keycap = false;
    while (i > 0 && MARK_CHAR_RE.test(cs[i - 1])) {
      if (cs[i - 1] === '\u20e3') keycap = true;
      i--;
    }
    if (i > 0 && (TRAILING_CHAR_RE.test(cs[i - 1]) || (keycap && /^[0-9#*]$/.test(cs[i - 1])))) cut = i - 1;
    else break;
  }
  return cs.slice(0, cut).join('');
}
// The name is this heading's when it matches with both runs set aside, or
// with the run before it normalized in place: a symbol the normalization
// turns into a section number (`Ⓐ.`) still marks one. Each part is
// normalized once.
const isKnownLimitsName = (text) => {
  const seen = text.replace(INVISIBLE_RE, '').trim();
  const prefix = PICTOGRAPHIC_PREFIX_RE.exec(seen)?.[0] ?? '';
  const name = withoutTrailingSymbols(seen.slice(prefix.length)).normalize('NFKC');
  return KNOWN_LIMITS_NAME_RE.test(name.trim())
    || (prefix !== '' && KNOWN_LIMITS_NAME_RE.test(`${prefix.normalize('NFKC')}${name}`.trim()));
};
const HEADING_RE = /^## Known limits(?: \(([^()\r\n]+)\))?$/;
const COUNTER_RE = /^<!-- next K-([1-9][0-9]{0,5}) -->$/;
const ENTRY_RE = /^- \*\*(K-[1-9][0-9]{0,5})\*\* \((CRITICAL|MAJOR|MINOR|SUGGESTION)(, accepted)?\) (.+)$/;
const WHY_PREFIX = '  - Why it does not change the verdict: ';
const EFFECT_PREFIX = '  - Effect on the verdict: ';
const ACCEPTED_PREFIX = '  - Accepted at: ';
const REVISIT_PREFIX = '  - Revisit when: ';
const ACCEPTED_RE = /^(critique-cap|recurring-finding), owner decision of (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)$/;
// The source-of-discovery labels the saved artifact never carries
// (persona-pipeline/regions/brief-spec-label-policy.md): the bracketed ones in
// any case, host-named ones included, and the synthesis tags as they are
// written in a phase note.
const DISCOVERY_BRACKET_RE = /\[\s*(?:local|peer|both|claude(?:[\s-]+code)?|codex(?:[\s-]+cli)?)\s*\]/i;
const DISCOVERY_TAG_RE = /\b(?:LOCAL-ONLY|PEER-ONLY)\b/;

export class KnownLimitsError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'KnownLimitsError';
    this.code = code;
  }
}
const fail = (message, code) => { throw new KnownLimitsError(message, code); };

export const sha256 = (text) => createHash('sha256').update(typeof text === 'string' ? Buffer.from(text, 'utf8') : text).digest('hex');
export const isKnownLimitId = (v) => typeof v === 'string' && ID_RE.test(v);
export const isKnownLimitsOpId = (v) => typeof v === 'string' && OP_ID_RE.test(v);
export const isKnownLimitsKey = (v) => typeof v === 'string' && KEY_RE.test(v);
const idNumber = (id) => Number(id.match(ID_RE)[1]);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isRepoPath = (v) => typeof v === 'string' && v.length > 0 && v.length <= 4096 && !v.startsWith('/')
  && !v.includes('\\') && !/[\x00-\x1f\x7f]/.test(v) && v.split('/').every((s) => s !== '' && s !== '.' && s !== '..');

// The CommonMark reference parser, loaded on first use (the Phase 7 driver
// reads a worker's body with it too).
let commonmark = null;
export function parseCommonMark(text) {
  commonmark ??= createRequire(import.meta.url)('./vendor/commonmark.min.cjs');
  return new commonmark.Parser().parse(text);
}

// ---------------------------------------------------------------------------
// Fields

/** Whether a text carries a source-of-discovery label. */
export function hasDiscoveryLabel(text) {
  return typeof text === 'string' && (DISCOVERY_BRACKET_RE.test(text) || DISCOVERY_TAG_RE.test(text));
}

// One line of entry text: no control character or line break, no leading or
// trailing space, no comment delimiter (the counter is the section's only
// comment), no discovery label.
function fieldProblem(value, max = FIELD_MAX) {
  if (typeof value !== 'string' || value.length === 0) return 'is empty';
  if (value.length > max) return `is longer than ${max} characters`;
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029\ufeff]/.test(value)) return 'holds a control character or a line break';
  if (!value.isWellFormed()) return 'holds a lone surrogate, which is no UTF-8 text';
  if (value !== value.trim()) return 'starts or ends with white space';
  if (value.includes('<!--') || value.includes('-->')) return 'holds a comment delimiter';
  if (hasDiscoveryLabel(value)) return 'carries a source-of-discovery label (the saved artifact never says whether a peer ran)';
  return null;
}
const checkField = (value, what, max) => {
  const p = fieldProblem(value, max);
  if (p !== null) fail(`${what} ${p}`, 'bad-field');
};
function checkLabel(label) {
  checkField(label, 'the section label', LABEL_MAX);
  if (/[()]/.test(label)) fail('the section label holds a parenthesis', 'bad-field');
  // An entity or a backslash escape can decode to a parenthesis, which would
  // make the heading read as another one.
  if (/[&\\]/.test(label)) fail('the section label holds an ampersand or a backslash (an entity or escape a reader decodes)', 'bad-field');
}

/**
 * Validate one entry as given to a write: `{ id?, key?, severity, statement,
 * why, revisit }` for a deferred limit, or `{ id?, key?, accepted: true,
 * severity, statement, effect, gate, decision, revisit }` for an accepted one
 * (`decision`, the time of the owner's recorded resolution of `gate`). A
 * CRITICAL is protected and becomes a limit only as an accepted entry.
 */
export function checkEntryInput(e, at = 'entry') {
  if (!isObject(e)) fail(`${at} is not an object`, 'bad-entry');
  const accepted = e.accepted === true;
  const allowed = accepted
    ? ['id', 'key', 'ledger', 'accepted', 'severity', 'statement', 'effect', 'gate', 'decision', 'revisit']
    : ['id', 'key', 'ledger', 'accepted', 'severity', 'statement', 'why', 'revisit'];
  for (const k of Object.keys(e)) if (!allowed.includes(k)) fail(`${at}: unknown field ${JSON.stringify(k)}`, 'bad-entry');
  if (e.accepted !== undefined && typeof e.accepted !== 'boolean') fail(`${at}.accepted is not true or false`, 'bad-entry');
  if (e.id !== undefined && !isKnownLimitId(e.id)) fail(`${at}.id is not K-<n>`, 'bad-entry');
  if (e.key !== undefined && !isKnownLimitsKey(e.key)) fail(`${at}.key is not finding:<id> or ledger:<ledger id>:<finding id>`, 'bad-entry');
  if (e.ledger !== undefined) {
    if (!isObject(e.ledger) || Object.keys(e.ledger).some((k) => k !== 'id' && k !== 'finding')
      || typeof e.ledger.id !== 'string' || typeof e.ledger.finding !== 'string'
      || !/^[0-9a-f]{8,64}$/.test(e.ledger.id) || !/^[A-Za-z0-9._-]{1,64}$/.test(e.ledger.finding)) {
      fail(`${at}.ledger is not {"id": "<ledger id>", "finding": "<finding id>"}`, 'bad-entry');
    }
    if (e.key !== undefined && e.key !== `ledger:${e.ledger.id}:${e.ledger.finding}`) fail(`${at}.key does not name its ledger finding`, 'bad-entry');
  }
  if (e.id === undefined && e.key === undefined && e.ledger === undefined) fail(`${at} has no id (an entry to update) and no key or ledger finding (a limit to add)`, 'bad-entry');
  if (!KNOWN_LIMITS_SEVERITIES.includes(e.severity)) fail(`${at}.severity is not one of ${KNOWN_LIMITS_SEVERITIES.join(', ')}`, 'bad-entry');
  if (!accepted && e.severity === 'CRITICAL') fail(`${at} is CRITICAL: a protected finding is a limit only as an accepted entry, with the gate and the owner decision that accepted it (ADR-0073 Decision 2)`, 'bad-entry');
  checkField(e.statement, `${at}.statement`);
  checkField(e.revisit, `${at}.revisit`);
  if (accepted) {
    checkField(e.effect, `${at}.effect`);
    if (!ACCEPTING_GATES.includes(e.gate)) fail(`${at}.gate is not one of ${ACCEPTING_GATES.join(', ')}, the gates whose exits accept a protected finding`, 'bad-entry');
    if (typeof e.decision !== 'string' || !ISO_RE.test(e.decision)) fail(`${at}.decision is not the ISO UTC time of the owner's recorded resolution`, 'bad-entry');
  } else {
    checkField(e.why, `${at}.why`);
  }
  return accepted;
}

/** The record key an entry is written under, or null for an update by id alone. */
export const entryKey = (e) => (e.ledger !== undefined ? `ledger:${e.ledger.id}:${e.ledger.finding}` : (e.key ?? null));

// A refine-cap decision of the review ledger (lib/review-scope.mjs): the one
// a write is made for, which its operation carries (ADR-0073 Decision 5 item
// 1, amendment of 2026-12-13).
const LIMIT_DECISION_RE = /^ld-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$/;

/**
 * Validate a write request: `{ upsert?: [entry], remove?: ["K-<n>"],
 * label?: "<localized label>", limit_decision?: "ld-<…>" }`, the last the
 * refine-cap decision the write is made for. Returns it normalized (lists
 * present).
 */
export function checkRequest(request) {
  if (!isObject(request)) fail('the request is not an object', 'bad-request');
  for (const k of Object.keys(request)) if (!['upsert', 'remove', 'label', 'limit_decision'].includes(k)) fail(`the request: unknown field ${JSON.stringify(k)}`, 'bad-request');
  if (request.limit_decision !== undefined && !(typeof request.limit_decision === 'string' && LIMIT_DECISION_RE.test(request.limit_decision))) {
    fail('the request\'s limit_decision is not a refine-cap decision id (ld-<time>-<hex>)', 'bad-request');
  }
  const upsert = request.upsert ?? [];
  const remove = request.remove ?? [];
  if (!Array.isArray(upsert) || !Array.isArray(remove)) fail('upsert and remove are lists', 'bad-request');
  if (upsert.length + remove.length === 0 && request.label === undefined) fail('the request upserts, removes and relabels nothing', 'bad-request');
  if (upsert.length > KNOWN_LIMITS_ENTRIES_MAX) fail(`the request upserts more than ${KNOWN_LIMITS_ENTRIES_MAX} entries`, 'bad-request');
  upsert.forEach((e, i) => checkEntryInput(e, `upsert[${i}]`));
  const ids = new Set();
  const keys = new Set();
  for (const e of upsert) {
    if (e.id !== undefined) {
      if (ids.has(e.id)) fail(`${e.id} is upserted twice`, 'bad-request');
      ids.add(e.id);
    }
    const key = entryKey(e);
    if (key !== null) {
      if (keys.has(key)) fail(`${key} is upserted twice`, 'bad-request');
      keys.add(key);
    }
  }
  for (const id of remove) {
    if (!isKnownLimitId(id)) fail(`remove lists ${JSON.stringify(id)}, which is not K-<n>`, 'bad-request');
    if (ids.has(id)) fail(`${id} is both upserted and removed`, 'bad-request');
  }
  if (new Set(remove).size !== remove.length) fail('remove lists an id twice', 'bad-request');
  if (request.label !== undefined) checkLabel(request.label);
  return {
    upsert, remove, ...(request.label !== undefined ? { label: request.label } : {}),
    ...(request.limit_decision !== undefined ? { limit_decision: request.limit_decision } : {}),
  };
}

// ---------------------------------------------------------------------------
// The document

// The document's line ending: CRLF when every line ends so, LF when none
// does. A bare CR, or both kinds, cannot be written back byte for byte.
function lineEnding(text) {
  if (/\r(?!\n)/.test(text)) fail('the document holds a bare CR, which this writer cannot keep byte for byte', 'line-endings');
  const lf = (text.match(/\n/g) ?? []).length;
  const crlf = (text.match(/\r\n/g) ?? []).length;
  if (crlf === 0) return '\n';
  if (crlf === lf) return '\r\n';
  return fail('the document mixes CRLF and LF line endings', 'line-endings');
}

// Where the text before the section ends: past its last line that holds
// anything but white space, the trailing blank run left out; 0 when nothing
// is there. The write owns what follows.
function coreEnd(prefix) {
  // Back over the trailing run of line breaks and blanks, then forward to the
  // first line break of that run (a scan, not a regular expression, which
  // would rescan each long blank run inside the text).
  let i = prefix.length;
  while (i > 0 && ' \t\r\n'.includes(prefix[i - 1])) i--;
  if (i === 0) return 0;
  let end = i;
  while (end < prefix.length && (prefix[end] === ' ' || prefix[end] === '\t')) end++;
  if (end === prefix.length) return prefix.length;
  if (prefix[end] === '\r' && prefix[end + 1] === '\n') return end;
  return prefix[end] === '\n' ? end : prefix.length;
}

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

function headingText(node) {
  let out = '';
  const walker = node.walker();
  for (let ev = walker.next(); ev !== null; ev = walker.next()) {
    if (ev.entering && (ev.node.type === 'text' || ev.node.type === 'code')) out += ev.node.literal ?? '';
    // A Setext heading may run over lines: its line breaks read as spaces.
    else if (ev.entering && (ev.node.type === 'softbreak' || ev.node.type === 'linebreak')) out += ' ';
  }
  return out;
}

/** The text an entry renders to, with the document's line ending. */
export function renderEntry(e, eol = '\n') {
  return `- **${e.id}** (${e.severity}${e.accepted ? ', accepted' : ''}) ${e.statement}${eol}`
    + (e.accepted
      ? `${EFFECT_PREFIX}${e.effect}${eol}${ACCEPTED_PREFIX}${e.gate}, owner decision of ${e.decision}${eol}`
      : `${WHY_PREFIX}${e.why}${eol}`)
    + `${REVISIT_PREFIX}${e.revisit}${eol}`;
}

/** The section's text, from its heading to the end of the document. */
export function renderSection({ label = null, counter, entries }, eol = '\n') {
  const sorted = [...entries].sort((a, b) => idNumber(a.id) - idNumber(b.id));
  return `## Known limits${label !== null ? ` (${label})` : ''}${eol}${eol}<!-- next K-${counter} -->${eol}`
    + (sorted.length > 0 ? eol + sorted.map((e) => renderEntry(e, eol)).join('') : '');
}

// Parse the section's lines (its heading first) in the one form this module
// writes; null when they are not in it.
function parseSectionLines(sectionText, eol) {
  if (!sectionText.endsWith(eol)) return null;
  const ls = sectionText.slice(0, -eol.length).split(eol);
  const h = HEADING_RE.exec(ls[0]);
  if (h === null || ls[1] !== '' || ls.length < 3) return null;
  const c = COUNTER_RE.exec(ls[2]);
  if (c === null) return null;
  const entries = [];
  let i = 3;
  if (i < ls.length) {
    if (ls[i] !== '') return null;
    i++;
    if (i >= ls.length) return null;
  }
  while (i < ls.length) {
    const m = ENTRY_RE.exec(ls[i]);
    if (m === null) return null;
    const e = { id: m[1], severity: m[2], accepted: m[3] !== undefined, statement: m[4] };
    i++;
    const take = (prefix) => {
      if (i >= ls.length || !ls[i].startsWith(prefix)) return null;
      return ls[i++].slice(prefix.length);
    };
    if (e.accepted) {
      e.effect = take(EFFECT_PREFIX);
      const acc = take(ACCEPTED_PREFIX);
      const am = acc === null ? null : ACCEPTED_RE.exec(acc);
      if (e.effect === null || am === null) return null;
      e.gate = am[1];
      e.decision = am[2];
    } else {
      e.why = take(WHY_PREFIX);
      if (e.why === null) return null;
    }
    e.revisit = take(REVISIT_PREFIX);
    if (e.revisit === null) return null;
    entries.push(e);
  }
  return { label: h[1] ?? null, counter: Number(c[1]), entries };
}

/**
 * Read a document's shape: `{ eol, cut, section }`, `section` null or
 * `{ start, label, counter, entries }` (`start`, the index of its heading).
 * Throws KnownLimitsError (refused, the document left as it is) for a form
 * this module does not write: see the header.
 */
export function analyzeDocument(text) {
  if (typeof text !== 'string') fail('the document is not text', 'not-text');
  // A byte-order mark would hide a heading at the start from the parser and
  // is no part of the text before the section this module keeps.
  if (text.startsWith('\ufeff')) fail('the document opens with a byte-order mark: remove it, then write again', 'bom');
  const eol = lineEnding(text);
  const starts = lineStarts(text);
  const doc = parseCommonMark(text);
  const top = [];
  for (let n = doc.firstChild; n !== null; n = n.next) top.push(n);
  const named = top.filter((n) => n.type === 'heading' && isKnownLimitsName(headingText(n)));
  if (named.length > 1) fail('the document holds more than one Known limits heading', 'duplicate-section');
  // A Known limits heading nested in a list item or a quote is a heading, but
  // not the closing section: a write would add a second one. Text in a code
  // block is no heading at all.
  const walker = doc.walker();
  for (let ev = walker.next(); ev !== null; ev = walker.next()) {
    if (ev.entering && ev.node.type === 'heading' && ev.node.parent?.type !== 'document' && isKnownLimitsName(headingText(ev.node))) {
      fail('the document holds a Known limits heading that is not a top-level heading (in a list item or a quote)', 'heading-form');
    }
  }
  if (named.length === 0) return { eol, cut: coreEnd(text), section: null };
  const heading = named[0];
  const [[line]] = heading.sourcepos;
  const start = starts[line - 1];
  const rawLine = text.slice(start, (starts[line] ?? text.length + eol.length) - eol.length);
  if (heading.level !== 2 || !HEADING_RE.test(rawLine)) {
    fail(`the Known limits heading is not \`## Known limits\` (with an optional label in parentheses) on a line of its own: ${JSON.stringify(rawLine.slice(0, 80))}`, 'heading-form');
  }
  // Defence in depth: the render check below refuses every tail this one
  // does, and this one names the cause (something follows the section).
  const after = top.slice(top.indexOf(heading) + 1);
  const shapeOk = (after.length === 1 && after[0].type === 'html_block')
    || (after.length === 2 && after[0].type === 'html_block' && after[1].type === 'list' && after[1].listType === 'bullet');
  if (!shapeOk) {
    fail('the Known limits section is not the document\'s closing section: something other than its counter and its entries follows its heading', 'not-closing');
  }
  const parsed = parseSectionLines(text.slice(start), eol);
  if (parsed === null || renderSection(parsed, eol) !== text.slice(start)) {
    fail('the Known limits section is not in the form this writer keeps (a hand edit?): fix it by hand to that form, or remove it, then write again', 'section-form');
  }
  const seen = new Set();
  for (const e of parsed.entries) {
    if (seen.has(e.id)) fail(`the Known limits section lists ${e.id} twice`, 'duplicate-id');
    seen.add(e.id);
    for (const f of ['statement', 'why', 'effect', 'revisit']) {
      if (e[f] !== undefined && fieldProblem(e[f]) !== null) fail(`${e.id}.${f} in the section ${fieldProblem(e[f])}`, 'bad-field');
    }
    if (e.severity === 'CRITICAL' && !e.accepted) fail(`${e.id} in the section is a CRITICAL that is not accepted, which is no known limit (ADR-0073 Decision 5, item 1)`, 'bad-entry');
    if (idNumber(e.id) >= parsed.counter) fail(`${e.id} is not below the section's counter (next K-${parsed.counter})`, 'counter');
  }
  if (parsed.label !== null) checkLabel(parsed.label);
  return { eol, cut: coreEnd(text.slice(0, start)), section: { start, label: parsed.label, counter: parsed.counter, entries: parsed.entries } };
}

/** The entries a document's section holds (an empty list without one). */
export function documentEntries(text) {
  return analyzeDocument(text).section?.entries ?? [];
}

// ---------------------------------------------------------------------------
// A write, planned

/**
 * Plan one write of the section: the request's upserts and removals applied
 * to `text`. `paths` is the record's mark for this path, `{ issued, keys }`.
 * Returns `{ unchanged, target, cut, from_region, to_region, counter, issued,
 * keys, assigned, removed, entries, digests }`: `assigned` lists each entry
 * upserted, `{ id, key, new }`, and `digests` each one's entry text before and
 * after the write, `{ [id]: { from, to } }` (entryDigest; `from` null for a
 * new one): whether the write changed that entry. Throws KnownLimitsError for
 * a refused document or request.
 */
export function planWrite(text, request, mark = { issued: 0, keys: {} }) {
  const req = checkRequest(request);
  const shape = analyzeDocument(text);
  const eol = shape.eol;
  const section = shape.section;
  const byId = new Map((section?.entries ?? []).map((e) => [e.id, e]));
  const keys = { ...(mark.keys ?? {}) };
  let high = Math.max(mark.issued ?? 0, section ? section.counter - 1 : 0, ...[...byId.keys()].map(idNumber));
  const assigned = [];
  // The key bound to each live id, so an upsert by id cannot bind a second
  // key to it, and two selectors (a key and an id) cannot name one entry.
  const keyOf = new Map(Object.entries(keys).filter(([, id]) => byId.has(id)).map(([k, id]) => [id, k]));
  const touched = new Set();
  for (const [i, e] of req.upsert.entries()) {
    const key = entryKey(e);
    let id = e.id;
    if (id !== undefined) {
      if (!byId.has(id)) fail(`upsert[${i}] updates ${id}, which the section does not hold (an id is never reused: add the limit again under a key)`, 'unknown-id');
      if (key !== null && keys[key] !== undefined && keys[key] !== id) fail(`upsert[${i}]: ${key} was written as ${keys[key]}, not ${id}`, 'key-mismatch');
    } else if (keys[key] !== undefined && byId.has(keys[key])) {
      id = keys[key];
    } else {
      if (high >= ID_NUMBER_MAX) fail(`no id is left below K-${ID_NUMBER_MAX + 1}`, 'ids-exhausted');
      high += 1;
      id = `K-${high}`;
    }
    if (touched.has(id)) fail(`upsert[${i}] names ${id}, which another upsert of this request already names`, 'bad-request');
    touched.add(id);
    // A finding first written under its own id may be bound later to the
    // ledger that holds it; a ledger finding is never rebound to another.
    // A key already bound to this id (a finding key kept beside the ledger key
    // it was bound to later) still names it.
    if (key !== null && keyOf.has(id) && keyOf.get(id) !== key && keys[key] !== id && !(keyOf.get(id).startsWith('finding:') && key.startsWith('ledger:'))) {
      fail(`upsert[${i}]: ${id} was written under ${keyOf.get(id)}, not ${key}`, 'key-mismatch');
    }
    if (req.remove.includes(id)) fail(`upsert[${i}] names ${id}, which the request also removes`, 'bad-request');
    if (key !== null) {
      keys[key] = id;
      keyOf.set(id, key);
    }
    const isNew = !byId.has(id);
    const entry = e.accepted === true
      ? { id, severity: e.severity, accepted: true, statement: e.statement, effect: e.effect, gate: e.gate, decision: e.decision, revisit: e.revisit }
      : { id, severity: e.severity, accepted: false, statement: e.statement, why: e.why, revisit: e.revisit };
    byId.set(id, entry);
    assigned.push({ id, key, new: isNew });
  }
  const removed = [];
  for (const id of req.remove) {
    if (byId.has(id)) {
      byId.delete(id);
      removed.push(id);
    } else if (idNumber(id) > high) {
      fail(`remove names ${id}, which was never issued for this document`, 'unknown-id');
    }
  }
  if (Object.keys(keys).length > KEYS_PER_PATH_MAX) fail(`the record would hold more than ${KEYS_PER_PATH_MAX} keys for this document`, 'record-full');
  if (byId.size > KNOWN_LIMITS_ENTRIES_MAX) fail(`the section would hold more than ${KNOWN_LIMITS_ENTRIES_MAX} entries`, 'section-full');
  const counter = Math.max(high + 1, section?.counter ?? 1);
  const label = req.label ?? section?.label ?? null;
  const entries = [...byId.values()].sort((a, b) => idNumber(a.id) - idNumber(b.id));
  const sectionText = renderSection({ label, counter, entries }, eol);
  const cut = shape.cut;
  const toRegion = (cut === 0 ? '' : eol + eol) + sectionText;
  const target = text.slice(0, cut) + toRegion;
  const fromRegion = text.slice(cut);
  if (fromRegion.length > KNOWN_LIMITS_REGION_MAX || toRegion.length > KNOWN_LIMITS_REGION_MAX) {
    fail(`the section and its separator are longer than ${KNOWN_LIMITS_REGION_MAX} characters, more than the record keeps`, 'section-full');
  }
  // The text written must read back as the section planned: a document whose
  // end does not take a closing section (an unclosed fence or container that
  // would swallow it) is refused here, with nothing written.
  let back;
  try {
    back = analyzeDocument(target);
  } catch (err) {
    fail(`the document's end does not take a closing section (${err.message}): close what is open at its end first`, 'end-unfit');
  }
  if (back.cut !== cut || back.section === null || renderSection(back.section, eol) !== sectionText) {
    fail('the document\'s end does not take a closing section: the section written would not read back as written', 'end-unfit');
  }
  const fromBlocks = entryBlocksIn(fromRegion);
  const toBlocks = entryBlocksIn(toRegion);
  const digests = Object.fromEntries(assigned.map(({ id }) => [id, { from: blockDigest(fromBlocks, id), to: blockDigest(toBlocks, id) }]));
  return {
    unchanged: target === text, target, cut, from_region: fromRegion, to_region: toRegion, counter,
    issued: Math.max(mark.issued ?? 0, high), keys, assigned, removed, entries, digests,
  };
}

/**
 * Prove that `after` is `before` with one recorded operation applied: the
 * text before `op.cut` the same in both (its sha256 the recorded one), the
 * regions the recorded ones, each version a document this module reads, the
 * section at the same cut. Returns null when it holds, else why not.
 */
export function proveOperation(before, after, op) {
  if (typeof before !== 'string' || typeof after !== 'string') return 'a version is not text';
  if (sha256(before) !== op.from_sha256) return 'the version before is not the one the operation was made from';
  if (sha256(after) !== op.to_sha256) return 'the version after is not the one the operation wrote';
  const prefix = after.slice(0, op.cut);
  if (before.slice(0, op.cut) !== prefix || sha256(prefix) !== op.prefix_sha256) return 'the text before the section differs';
  if (before.slice(op.cut) !== op.from_region || after.slice(op.cut) !== op.to_region) return 'a region is not the recorded one';
  try {
    const a = analyzeDocument(before);
    const b = analyzeDocument(after);
    if (a.cut !== op.cut || b.cut !== op.cut || b.section === null) return 'the section is not where the operation put it';
  } catch (err) {
    return `a version is not a document this writer reads (${err.message})`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The record

function recordProblem(doc) {
  if (!isObject(doc)) return 'not an object';
  for (const k of Object.keys(doc)) if (!['v', 'paths', 'ops', 'dropped'].includes(k)) return `unknown field ${JSON.stringify(k)}`;
  if (doc.v !== KNOWN_LIMITS_VERSION) return `v is not ${KNOWN_LIMITS_VERSION}`;
  if (!isObject(doc.paths)) return 'paths is not an object';
  for (const [path, mark] of Object.entries(doc.paths)) {
    if (!isRepoPath(path)) return `paths: ${JSON.stringify(path)} is not a repository-relative path`;
    if (!isObject(mark) || Object.keys(mark).some((k) => k !== 'issued' && k !== 'keys')) return `paths[${path}] is malformed`;
    if (!Number.isInteger(mark.issued) || mark.issued < 0 || mark.issued > ID_NUMBER_MAX) return `paths[${path}].issued is not a count`;
    if (!isObject(mark.keys) || Object.entries(mark.keys).some(([k, v]) => !isKnownLimitsKey(k) || !isKnownLimitId(v) || idNumber(v) > mark.issued)) return `paths[${path}].keys is malformed`;
  }
  if (!Array.isArray(doc.ops) || doc.ops.length > KNOWN_LIMITS_OPS_MAX + 1) return 'ops is not a list within its bound';
  if (doc.dropped !== undefined && !(Number.isInteger(doc.dropped) && doc.dropped >= 1)) return 'dropped is not a positive integer';
  const ids = new Set();
  let pending = 0;
  for (const [i, op] of doc.ops.entries()) {
    const at = `ops[${i}]`;
    if (!isObject(op)) return `${at} is not an object`;
    const allowed = ['id', 'path', 'run', 'state', 'request_sha256', 'cut', 'prefix_sha256', 'from_sha256', 'to_sha256', 'from_region', 'to_region', 'mode', 'prior_keys', 'assigned', 'removed', 'limit_decision', 'limit_removal', 'recorded_at', 'applied_at'];
    for (const k of Object.keys(op)) if (!allowed.includes(k)) return `${at}: unknown field ${JSON.stringify(k)}`;
    if (op.limit_decision !== undefined && !(typeof op.limit_decision === 'string' && LIMIT_DECISION_RE.test(op.limit_decision))) return `${at}.limit_decision is not a refine-cap decision id`;
    if (op.limit_removal !== undefined && !(typeof op.limit_removal === 'string' && LIMIT_DECISION_RE.test(op.limit_removal))) return `${at}.limit_removal is not a review ledger decision id`;
    if (op.limit_decision !== undefined && op.limit_removal !== undefined) return `${at} carries both a refine-cap decision and a removal decision`;
    if (!isKnownLimitsOpId(op.id) || ids.has(op.id)) return `${at}.id is not a fresh operation id`;
    ids.add(op.id);
    if (!isRepoPath(op.path) || doc.paths[op.path] === undefined) return `${at}.path names no recorded path`;
    if (!(op.run === null || (typeof op.run === 'string' && RUN_ID_RE.test(op.run)))) return `${at}.run is not a refine-run id`;
    if (!OP_STATES.includes(op.state)) return `${at}.state is not one of ${OP_STATES.join(', ')}`;
    if (op.state === 'pending') pending++;
    for (const k of ['request_sha256', 'prefix_sha256', 'from_sha256', 'to_sha256']) if (typeof op[k] !== 'string' || !SHA_RE.test(op[k])) return `${at}.${k} is not a sha256`;
    if (!Number.isInteger(op.cut) || op.cut < 0) return `${at}.cut is not an offset`;
    if (!Number.isInteger(op.mode) || op.mode < 0 || op.mode > 0o7777) return `${at}.mode is not a file mode`;
    if (!isObject(op.prior_keys) || Object.entries(op.prior_keys).some(([k, v]) => !isKnownLimitsKey(k) || !isKnownLimitId(v))) return `${at}.prior_keys is malformed`;
    for (const k of ['from_region', 'to_region']) if (typeof op[k] !== 'string' || op[k].length > KNOWN_LIMITS_REGION_MAX) return `${at}.${k} is not a region within its bound`;
    if (!Array.isArray(op.assigned) || !op.assigned.every((a) => isObject(a) && isKnownLimitId(a.id) && (a.key === null || isKnownLimitsKey(a.key)) && typeof a.new === 'boolean'
      && (a.changed === undefined || typeof a.changed === 'boolean') && (a.entry_sha256 === undefined || (typeof a.entry_sha256 === 'string' && SHA_RE.test(a.entry_sha256))))) return `${at}.assigned is malformed`;
    if (!Array.isArray(op.removed) || !op.removed.every(isKnownLimitId)) return `${at}.removed is malformed`;
    if (typeof op.recorded_at !== 'string' || !ISO_RE.test(op.recorded_at)) return `${at}.recorded_at is not an ISO UTC time`;
    if (op.state === 'applied' ? !(typeof op.applied_at === 'string' && ISO_RE.test(op.applied_at)) : op.applied_at !== undefined) return `${at}.applied_at does not match its state`;
  }
  if (pending > 1) return 'more than one operation is pending';
  return null;
}

/**
 * Decode the record: `{ state: 'absent' | 'ok' | 'later-version' |
 * 'unreadable', doc, diagnostic }`. A record this reader cannot use is never
 * overwritten.
 */
export function decodeKnownLimits(raw) {
  if (raw === undefined || raw === null || raw === '') return { state: 'absent', doc: { v: KNOWN_LIMITS_VERSION, paths: {}, ops: [] }, diagnostic: null };
  let doc;
  try {
    doc = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (err) {
    return { state: 'unreadable', doc: null, diagnostic: `not JSON (${err.message})` };
  }
  if (isObject(doc) && Number.isInteger(doc.v) && doc.v > KNOWN_LIMITS_VERSION) return { state: 'later-version', doc: null, diagnostic: `v ${doc.v}, later than ${KNOWN_LIMITS_VERSION}` };
  const problem = recordProblem(doc);
  if (problem !== null) return { state: 'unreadable', doc: null, diagnostic: problem };
  return { state: 'ok', doc, diagnostic: null };
}

/** Encode the record, pruned of its oldest applied operations past its bounds. */
export function encodeKnownLimits(doc, { keep = null } = {}) {
  const out = structuredClone(doc);
  const size = () => Buffer.byteLength(JSON.stringify(out), 'utf8');
  // `keep`: an applied operation this encoding acknowledges, dropped no more
  // than a pending one is.
  while (out.ops.length > KNOWN_LIMITS_OPS_MAX || size() > KNOWN_LIMITS_RECORD_MAX_BYTES) {
    const i = out.ops.findIndex((op) => op.state === 'applied' && op.id !== keep);
    if (i < 0) break;
    out.ops.splice(i, 1);
    out.dropped = (out.dropped ?? 0) + 1;
  }
  if (size() > KNOWN_LIMITS_RECORD_MAX_BYTES) fail(`the known-limits record would be larger than ${KNOWN_LIMITS_RECORD_MAX_BYTES} bytes with only what it never drops`, 'record-full');
  const problem = recordProblem(out);
  if (problem !== null) fail(`the known-limits record would be malformed (${problem})`, 'record-malformed');
  return JSON.stringify(out);
}

/** The operation id for a write at `nowIso`. */
export function newOpId(nowIso, hex) {
  return `kl-${nowIso.replace(/[-:]/g, '').replace(/\.\d+/, '')}-${hex}`;
}

/**
 * The record with one operation recorded `pending`: the planned write, with
 * the path's mark moved on. `requestSha` binds the request it was made for,
 * `limitDecision` the refine-cap decision it is made for (none by default),
 * `limitRemoval` the review ledger's removal decision it makes (a reconcile's
 * removal: its replay completes it only while that decision stands).
 */
export function recordPending(doc, { opId, path, run, requestSha, plan, before, mode, now, limitDecision = null, limitRemoval = null }) {
  const out = structuredClone(doc);
  if (out.ops.some((op) => op.state === 'pending')) fail('an operation is already pending', 'pending');
  const priorKeys = structuredClone(out.paths[path]?.keys ?? {});
  out.paths[path] = { issued: plan.issued, keys: plan.keys };
  out.ops.push({
    id: opId, path, run, state: 'pending', request_sha256: requestSha, cut: plan.cut,
    prefix_sha256: sha256(before.slice(0, plan.cut)), from_sha256: sha256(before), to_sha256: sha256(plan.target),
    from_region: plan.from_region, to_region: plan.to_region, mode, prior_keys: priorKeys,
    // Each assignment records whether the write changed that entry's text and
    // the text it leaves (entryDigest): the write owns only the entries it
    // changed, and only while they read as it wrote them.
    assigned: plan.assigned.map(({ id, key, new: n }) => {
      const d = plan.digests?.[id];
      return d === undefined ? { id, key, new: n } : { id, key, new: n, changed: d.from !== d.to, ...(d.to === null ? {} : { entry_sha256: d.to }) };
    }),
    removed: plan.removed,
    ...(limitDecision === null ? {} : { limit_decision: limitDecision }),
    ...(limitRemoval === null ? {} : { limit_removal: limitRemoval }), recorded_at: now,
  });
  return out;
}

/** The record with the pending operation `opId` acknowledged as applied. */
export function recordApplied(doc, { opId, now }) {
  const out = structuredClone(doc);
  const op = out.ops.find((o) => o.id === opId);
  if (!op || op.state !== 'pending') fail(`operation ${opId} is not pending`, 'not-pending');
  op.state = 'applied';
  op.applied_at = now;
  return out;
}

/**
 * The closing Known limits section of a text, from its heading on: the one
 * this module reads, or, where the text is no longer in its form (a hand edit
 * in the section, mixed line endings, a byte-order mark put before it), the
 * text from the one top-level heading named Known limits to the next
 * top-level heading of its level or above (a section added after it is not
 * this one), line endings made LF. Null with no such heading, or more than
 * one.
 */
export function closingSectionOf(text) {
  if (typeof text !== 'string') return null;
  try {
    const shape = analyzeDocument(text);
    return shape.section === null ? null : text.slice(shape.section.start);
  } catch {
    try {
      const lf = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
      const top = [];
      for (let n = parseCommonMark(lf).firstChild; n !== null; n = n.next) top.push(n);
      const named = top.filter((n) => n.type === 'heading' && isKnownLimitsName(headingText(n)));
      if (named.length !== 1) return null;
      const [heading] = named;
      const next = top.slice(top.indexOf(heading) + 1).find((n) => n.type === 'heading' && n.level <= heading.level);
      const starts = lineStarts(lf);
      return lf.slice(starts[heading.sourcepos[0][0] - 1], next === undefined ? lf.length : starts[next.sourcepos[0][0] - 1]);
    } catch {
      return null;
    }
  }
}

/**
 * The entries a section's text holds, in or out of the form this module
 * writes, line endings made LF: id to the list of its entry blocks. An entry
 * is a top-level list item (any bullet or number, a few spaces before it
 * allowed) whose paragraph opens on a bold id (below), and its block every
 * line CommonMark gives that item (an indented, lazy or nested line a hand
 * added included), as the text holds them. A copy in a code block, a quote or
 * a nested list is no entry.
 */
// The id a list item renders as an entry's: its paragraph opens on a bold
// whose rendered text is `K-<n>` alone, however the marker is spaced or
// numbered, the id escaped (`K\-1`, `K&#45;1`: text the parser splits),
// formatted inside the bold (`**_K-1_**`, a link, code) or the bold alone
// inside an emphasis or a link (`***K-1***`, `[**K-1**](#k-1)`). A line break
// inside the bold renders as a space, so the id is no longer `K-<n>`.
function entryIdOf(item) {
  const para = item.firstChild;
  let strong = para?.type === 'paragraph' ? para.firstChild : null;
  while ((strong?.type === 'emph' || strong?.type === 'link') && strong.firstChild === strong.lastChild) strong = strong.firstChild;
  if (strong?.type !== 'strong') return null;
  let id = '';
  const walker = strong.walker();
  for (let ev = walker.next(); ev !== null; ev = walker.next()) {
    if (ev.entering && (ev.node.type === 'text' || ev.node.type === 'code')) id += ev.node.literal;
    else if (ev.node.type === 'softbreak' || ev.node.type === 'linebreak') return null;
    if (id.length > 16) return null;
  }
  return /^K-[1-9][0-9]{0,5}$/.test(id) ? id : null;
}

/**
 * The digest of entry `id`'s text in `text`'s closing Known limits section
 * (its list item's lines, line endings as LF), or null when the section does
 * not hold it exactly once or cannot be found.
 */
export function entryDigest(text, id) {
  return blockDigest(entryBlocksIn(closingSectionOf(text)), id);
}

function blockDigest(blocks, id) {
  const b = blocks.get(id);
  return b?.length === 1 ? sha256(b[0]) : null;
}

export function entryBlocksIn(sectionText) {
  const blocks = new Map();
  if (typeof sectionText !== 'string') return blocks;
  const lf = sectionText.replace(/\r\n?/g, '\n');
  const ls = lf.split('\n');
  for (let n = parseCommonMark(lf).firstChild; n !== null; n = n.next) {
    if (n.type !== 'list') continue;
    for (let item = n.firstChild; item !== null; item = item.next) {
      const [[from], [to]] = item.sourcepos;
      const id = entryIdOf(item);
      if (id === null) continue;
      if (!blocks.has(id)) blocks.set(id, []);
      blocks.get(id).push(ls.slice(from - 1, to).join('\n'));
    }
  }
  return blocks;
}

/**
 * The record with the pending operation `opId` taken back: forgotten, the
 * path's issued count kept (its ids stay issued, so none is reused) and its
 * keys put back as the operation found them (a binding it made never reached
 * the file, or reached it with no record of it). With `current`, the text
 * the file holds now: a binding the operation made (a fresh id's, or a new
 * key bound to an id already there) is kept where that text's closing
 * section holds the id's whole entry (every line of it) exactly as the
 * operation wrote it, and no other entry for the id (an edit elsewhere in the
 * section since, or the whole file's line endings changed). Let go, the next
 * write of that key would add a second entry for one finding; kept on less
 * than the whole entry, it would bind the key to an entry another write or
 * hand made under the same id, whose decision a retry would overwrite. A copy
 * of the entry outside the section (a fenced example above it) is no
 * evidence either way.
 */
export function recordWithdrawn(doc, { opId, current = null }) {
  const out = structuredClone(doc);
  const i = out.ops.findIndex((o) => o.id === opId && o.state === 'pending');
  if (i < 0) fail(`operation ${opId} is not pending`, 'not-pending');
  const [op] = out.ops.splice(i, 1);
  const keys = { ...op.prior_keys };
  const written = entryBlocksIn(op.to_region);
  const held = entryBlocksIn(closingSectionOf(current));
  for (const a of op.assigned) {
    if (a.key === null || keys[a.key] === a.id) continue;
    const mine = written.get(a.id);
    const now = held.get(a.id);
    if (mine?.length === 1 && now?.length === 1 && now[0] === mine[0]) keys[a.key] = a.id;
  }
  out.paths[op.path] = { issued: out.paths[op.path]?.issued ?? 0, keys };
  return out;
}

/**
 * Where a pending operation stands against the file's current text: `before`
 * (apply it), `after` (acknowledge it), `written` (acknowledge it: the file
 * closes on the region the operation writes, where a document this module
 * reads places its section, while the text before it changed since, an edit
 * made after the write) or `third` (withdraw it: neither version, and not the
 * section it writes).
 */
export function pendingState(op, current) {
  const s = sha256(current);
  if (s === op.to_sha256) return 'after';
  if (s === op.from_sha256) return 'before';
  // The section compared without the blank run before it, which the write
  // owns and a later edit may change.
  const section = (region) => region.replace(/^(?:[ \t]*\r?\n)*/, '');
  const wrote = section(op.to_region);
  if (op.to_region !== op.from_region && wrote !== '' && current.endsWith(wrote)) {
    try {
      const shape = analyzeDocument(current);
      if (shape.section !== null && section(current.slice(shape.cut)) === wrote) return 'written';
    } catch {
      // A text this module no longer reads (line endings mixed by an edit in
      // the blank run, a bare CR, a byte-order mark put before it) still holds
      // the section the write made when it ends in it at the start of a line
      // and CommonMark reads a top-level heading there: a copy inside a fence
      // left open above, or in a quote or a list, is text, not the section.
      // The start of a line is read from the last character alone, in time
      // linear in the text.
      const rest = current.slice(0, current.length - wrote.length).replace(/^\ufeff/, '');
      if (rest === '' || rest.endsWith('\n') || rest.endsWith('\r')) {
        const line = (rest.match(/\r\n|\r|\n/g) ?? []).length + 1;
        try {
          for (let n = parseCommonMark(current.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')).firstChild; n !== null; n = n.next) {
            if (n.type === 'heading' && n.sourcepos[0][0] === line) return 'written';
          }
        } catch {
          // Unparsed, the text proves nothing.
        }
      }
    }
  }
  return 'third';
}

/** The text a pending operation writes, from the text it was made from. */
export function pendingTarget(op, before) {
  const target = before.slice(0, op.cut) + op.to_region;
  if (sha256(target) !== op.to_sha256) fail(`operation ${op.id} does not rebuild the text it recorded`, 'record-mismatch');
  return target;
}

/** A reader's view of the record: per path, its mark and operations. */
export function projectKnownLimits(raw) {
  const d = decodeKnownLimits(raw);
  if (d.state !== 'ok' && d.state !== 'absent') return { state: d.state, diagnostic: d.diagnostic, paths: {} };
  const paths = {};
  for (const [path, mark] of Object.entries(d.doc.paths)) {
    paths[path] = {
      issued: mark.issued,
      keys: mark.keys,
      ops: d.doc.ops.filter((op) => op.path === path).map((op) => ({ id: op.id, run: op.run, state: op.state, assigned: op.assigned.map((a) => a.id), removed: op.removed, recorded_at: op.recorded_at })),
    };
  }
  return { state: d.state === 'absent' ? 'ok' : d.state, diagnostic: null, paths, pending: d.doc.ops.find((op) => op.state === 'pending')?.id ?? null, ...(d.doc.dropped ? { dropped: d.doc.dropped } : {}) };
}
