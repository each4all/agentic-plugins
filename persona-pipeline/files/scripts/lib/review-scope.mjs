// scripts/lib/review-scope.mjs
//
// C120 — the review ledger of a document deliverable, and the scope of its
// re-critique. A document (an ADR, a runbook, other prose as the main
// artifact) gets one full critique; after a refine, the next critique reviews
// the passages the refine changed and the findings it targeted, and a new
// finding outside them that is not CRITICAL is left open instead of starting
// another round. A code deliverable, or anything this module cannot vouch
// for, keeps the full critique. ADR-0063, amendment of 2026-10-14, has the
// contract; state.mjs holds the ledger under the workflow's lock and runs the
// git side through the functions here. Generated from persona-pipeline/
// (ADR-0066).
//
// The ledger is one JSON file per workflow beside its state home
// (`<state home>/reviews/<workflow id>.json`), with an id of its own
// (`ledger_id`) a close must name, so a close from before a reset never lands
// in the ledger that replaced it:
//
//   generations  one per critique: its id, mode (full | scoped | partial, a
//                profile other than the default) and the
//                reason, the tree it reviewed, HEAD, the baseline, the
//                artifact set, the passages of a scoped one, the targets,
//                the critique runs the workflow had noted when it opened
//                (`critique_entries`), its convergence round (`round`: 1 +
//                the closed generations before it) and its state (open |
//                closed | abandoned)
//   findings     every finding, with a workflow-wide id (G<generation>-F<n>),
//                its severity, location and text, its disposition
//                (open | resolved | left-open | deferred), the refine
//                attempts that targeted it, and the sticky `veto` and
//                `conflict` flags a critique set on it
//
// C176 (ADR-0063, amendment of 2026-11-09) — the convergence rule. From a
// critique's second round, a MAJOR finding on a rare path (a hand-made file, a
// gap of the same class, a special layout) may be deferred: it keeps its
// severity, takes the disposition `deferred` with its known limit
// (`defer_reason`), and no longer blocks convergence. closeGeneration alone
// decides it: a CRITICAL, a recurring finding, one a peer conflict or a
// persona veto gate flagged (in this close or any earlier one), and one whose
// references disagree are never deferred, and the result names each refusal.
//   refines      one attempt per closed generation (R<generation>): the
//                findings it targeted and the tree it left
//   limit_decisions
//                ADR-0073 Decision 5 item 1 (amendment of 2026-12-13): each
//                refine-cap resolution's decision, recorded before the
//                document's Known limits section is written and applied only
//                while the critique it was made on stands; a finding it
//                deferred carries `deferred_by: 'refine-cap'` and
//                `known_limit`, its entry, which is active only while the
//                finding is deferred with the reason the decision wrote
//
// The pure functions take and return plain values; nothing here writes.

import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';

import { analyzeDocument } from './known-limits.mjs';
import { REJECTED_BATCHES_LIMIT, isAttemptId } from './refine-runs.mjs';
import { scrubGitSelectors } from './peer-snapshot.mjs';

export const REVIEW_LEDGER_SCHEMA = 'review-ledger-1';
export const SEVERITIES = Object.freeze(['CRITICAL', 'MAJOR', 'MINOR', 'SUGGESTION']);
export const BLOCKING_SEVERITIES = Object.freeze(['CRITICAL', 'MAJOR']);
export const GENERATION_MODES = Object.freeze(['full', 'scoped', 'partial']);
export const DISPOSITIONS = Object.freeze(['open', 'resolved', 'left-open', 'deferred']);
// C176 — the first round whose rare-path MAJOR findings may be deferred.
export const DEFERRAL_ROUND = 2;
const SEVERITY_RANK = Object.freeze({ SUGGESTION: 0, MINOR: 1, MAJOR: 2, CRITICAL: 3 });
// A deliverable is a document only when every changed path is Markdown (.mdx
// excluded: it carries code) and no changed line is or may be code (`codeLines`:
// the union of a stateless over-reading and the CommonMark reference parser,
// vendored in ./vendor), and no code or HTML block changes what it holds
// (`codeBlockSequence`): Markdown can execute (a runbook's shell blocks are
// code). Other prose
// formats stay full: a `.txt` name is no evidence (CMakeLists.txt,
// requirements.txt), and reStructuredText and AsciiDoc have code block forms
// this module does not read.
export const DOCUMENT_EXTENSIONS = Object.freeze(['.md', '.markdown']);
const REGULAR_FILE_MODES = new Set(['100644', '100755', '000000']);
const FINDING_ID_RE = /^G([1-9][0-9]*)-F([1-9][0-9]*)$/;
const LEDGER_ID_RE = /^[0-9a-f]{16,64}$/;
const STATE_PATH_RE = /^(?:\.agentic-plugins\/state\/|\.claude\/agentic-[^/]*\/)/;
// Every `append --verb critique` notes this line (state.mjs appendPhase): the
// critique command's resume, each critique phase of a /<persona>:start
// lifecycle, any other run that names the verb. The workflow file so counts
// the critiques that ran, recorded in the ledger or not. A release before it
// noted only the critique command's resume heading, which counts when the
// marker does not stand on the line before it.
export const CRITIQUE_RUN_MARKER = '<!-- agentic: critique run -->';
const CRITIQUE_RESUME_RE = /^### Phase 0: Resume into critique[ \t]*$/;

export class ReviewScopeError extends Error {
  constructor(message, reason = undefined) {
    super(message);
    if (reason !== undefined) this.reason = reason;
  }
}

// ---------------------------------------------------------------------------
// git, read-only

function gitEnv() {
  return { ...scrubGitSelectors(process.env), LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
}

function git(top, args) {
  return execFileSync('git', ['--literal-pathspecs', '-c', 'core.hooksPath=/dev/null', '-C', top, ...args], {
    encoding: 'utf8',
    env: gitEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 256 * 1024 * 1024,
  });
}

function gitOrNull(top, args) {
  try {
    return git(top, args);
  } catch {
    return null;
  }
}

/**
 * The branch `top` has checked out, '' on a detached HEAD, or null when git
 * cannot say (no checkout, an unreadable HEAD).
 */
export function currentBranch(top) {
  const out = gitOrNull(top, ['branch', '--show-current']);
  return out === null ? null : out.trim();
}

/** Whether a merge, rebase, cherry-pick or revert is in progress in `top`. */
export function operationInProgress(top) {
  for (const ref of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD']) {
    if (gitOrNull(top, ['rev-parse', '-q', '--verify', ref]) !== null) return ref;
  }
  return null;
}

/**
 * The workflow's baseline as the commit it names, or null: a full commit id
 * that resolves to a commit in `top`. A symbolic name (`HEAD`, a branch, what
 * a repository with no commit records) moves with the checkout, so it is no
 * baseline a scope can be held to.
 */
export function baselineCommit(top, base) {
  if (typeof base !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base)) return null;
  const resolved = (gitOrNull(top, ['rev-parse', '-q', '--verify', `${base}^{commit}`]) ?? '').trim();
  return resolved === base ? base : null;
}

/**
 * The paths that differ between `base` (a commit) and `tree` (a tree id), the
 * state homes left out, as `{ path, status, oldMode, newMode }` sorted by
 * path. Renames read as a deletion and an addition.
 */
export function artifactChanges(top, base, tree) {
  const out = git(top, ['diff', '--raw', '-z', '--no-renames', '--abbrev=40', base, tree]);
  const fields = out.split('\0');
  const changes = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const meta = fields[i];
    const path = fields[i + 1];
    if (!meta.startsWith(':')) break;
    const [oldMode, newMode, , , status] = meta.slice(1).split(' ');
    if (STATE_PATH_RE.test(path)) continue;
    changes.push({ path, status, oldMode, newMode });
  }
  return changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * A file's text at a commit or tree, or null when the path is not there. An
 * object git cannot read throws: an earlier critique's tree is unreferenced,
 * so `git gc` can prune it, and a lost file is not an absent one.
 */
export function blobText(top, treeish, path) {
  return blobContent(top, treeish, path)?.text ?? null;
}

const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * A blob's text and whether it decodes as UTF-8 without loss (`lossless`),
 * or null when the tree holds no such path. The text is git's lossy UTF-8
 * reading either way (blobText); the Known limits writer reads strict UTF-8
 * only, so a lossy text is no document it could have written.
 */
export function blobContent(top, treeish, path) {
  const entry = git(top, ['ls-tree', '-z', '--full-tree', treeish, '--', path]);
  if (entry === '') return null;
  const m = /^[0-7]{6} blob ([0-9a-f]+)\t/.exec(entry);
  if (!m) throw new ReviewScopeError(`${treeish}:${path} is not a file`);
  const bytes = execFileSync('git', ['--literal-pathspecs', '-c', 'core.hooksPath=/dev/null', '-C', top, 'cat-file', 'blob', m[1]], {
    env: gitEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 256 * 1024 * 1024,
  });
  let lossless = true;
  try {
    STRICT_UTF8.decode(bytes);
  } catch {
    lossless = false;
  }
  return { text: bytes.toString('utf8'), lossless };
}

/** The -U0 hunks of one path between two tree-ishes: `{ os, oc, ns, nc }`. */
export function hunks(top, from, to, path) {
  const out = git(top, ['diff', '-U0', '--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', from, to, '--', path]);
  const found = [];
  for (const line of out.split('\n')) {
    const m = /^@@ -([0-9]+)(?:,([0-9]+))? \+([0-9]+)(?:,([0-9]+))? @@/.exec(line);
    if (!m) continue;
    found.push({ os: Number(m[1]), oc: m[2] === undefined ? 1 : Number(m[2]), ns: Number(m[3]), nc: m[4] === undefined ? 1 : Number(m[4]) });
  }
  return found;
}

// ---------------------------------------------------------------------------
// Markdown structure

function lines(text) {
  if (text === null || text === '') return [];
  const split = text.split('\n');
  if (split.at(-1) === '') split.pop();
  return split;
}

// The CommonMark reference parser, loaded on first use: most subcommands
// never read Markdown.
let commonmark = null;
function parseCommonMark(text) {
  commonmark ??= createRequire(import.meta.url)('./vendor/commonmark.min.cjs');
  return new commonmark.Parser().parse(text);
}

// The CommonMark nodes read as code: code blocks, and HTML blocks, every one
// of them, since a `<pre><code>` block carries a command as text and a tag
// list would pass the tag it does not name (the owner's ruling, 2026-10-15).
const CODE_NODE_TYPES = new Set(['code_block', 'html_block']);

/**
 * The code blocks CommonMark reads in a text, fenced or indented, and its HTML
 * blocks, as 1-based line ranges `{ start, end }`, the fence lines included;
 * an unclosed fence runs to the end of the text. CommonMark also ends a line
 * at a bare CR, which git does not, so its line numbers would not be git's: a
 * text holding one is read as one code block, the whole text.
 */
export function codeBlockRanges(text, { exempt = null } = {}) {
  const ranges = [];
  if (text === null || text === '') return ranges;
  if (/\r(?!\n)/.test(text)) return [{ start: 1, end: Math.max(1, lines(text).length) }];
  const walker = parseCommonMark(text).walker();
  for (let event = walker.next(); event !== null; event = walker.next()) {
    if (!event.entering || !CODE_NODE_TYPES.has(event.node.type) || isExempt(event.node, exempt)) continue;
    const [[start], [end]] = event.node.sourcepos;
    ranges.push({ start, end });
  }
  return ranges;
}

/**
 * ADR-0063, amendment of 2026-12-13 (the Known limits counter) — the line of the
 * counter (`<!-- next K-<n> -->`) of a document's closing Known limits
 * section, when lib/known-limits.mjs reads that section in the writer's own
 * form, else null. That one HTML block is the writer's bookkeeping, not code:
 * read as code, it made every critique after a limits write classify the
 * document as code and move its review ledger aside. Only the node at this
 * line, a one-line HTML block, is exempt (`isExempt`); a section in any other
 * form (a refusal of analyzeDocument, whatever its cause), the same comment
 * anywhere else, and every other HTML block stay code. Reader 1 is not
 * consulted here and reads the text as it always does.
 */
export function knownLimitsCounterLine(text) {
  if (typeof text !== 'string' || text === '') return null;
  // No counter, no section in the writer's form: the parse is skipped.
  if (!text.includes('<!-- next K-')) return null;
  let shape;
  try {
    shape = analyzeDocument(text);
  } catch {
    return null;
  }
  if (shape.section === null) return null;
  // The heading's line, then a blank line, then the counter (renderSection).
  return text.slice(0, shape.section.start).split('\n').length + 2;
}

// Whether a CommonMark node is the exempt counter: the one-line HTML block at
// `exempt`, the line knownLimitsCounterLine found in the same text.
function isExempt(node, exempt) {
  if (exempt === null || exempt === undefined || node.type !== 'html_block') return false;
  const [[start], [end]] = node.sourcepos;
  return start === exempt && end === exempt;
}

/**
 * The CommonMark code blocks and HTML blocks of a text in order, each as
 * `[type, info, literal]`: what they hold, not where. A change whose every
 * changed line is prose can still change it, by moving a container marker or
 * a fence that decides which unchanged lines are code (dropping a list marker
 * pulls an unindented command into the fence below it), and such a change is
 * code (the owner's ruling on M1, 2026-10-15).
 */
export function codeBlockSequence(text, { exempt = null } = {}) {
  const blocks = [];
  if (text === null || text === '') return blocks;
  const walker = parseCommonMark(text).walker();
  for (let event = walker.next(); event !== null; event = walker.next()) {
    if (!event.entering || !CODE_NODE_TYPES.has(event.node.type) || isExempt(event.node, exempt)) continue;
    blocks.push([event.node.type, event.node.info ?? '', event.node.literal ?? '']);
  }
  return blocks;
}

/** Reader 2: every line a CommonMark code block or HTML block spans. */
export function commonmarkCodeLines(text, { exempt = null } = {}) {
  const code = new Set();
  for (const { start, end } of codeBlockRanges(text, { exempt })) for (let n = start; n <= end; n++) code.add(n);
  return code;
}

// The column a line's text reaches after `s`, from column `from`: a tab
// advances to the next multiple of four, as CommonMark counts it.
function width(s, from = 0) {
  let w = from;
  for (const ch of s) w += ch === '\t' ? 4 - (w % 4) : 1;
  return w;
}

const FENCE_LIKE_RE = /`{3,}|~{3,}/;
const MARKER_RE = /^(?:>|[-*+](?=[ \t]|$)|[0-9]{1,9}[.)](?=[ \t]|$))/;

// Whether a line's leading white space reaches column 4 at the line start, or
// five columns past a block-quote or list marker in its prefix (the marker's
// one space, then the four of indented code).
function deepIndent(line) {
  if (line.trim() === '') return false;
  let column = 0;
  let marker = null;
  let i = 0;
  while (i < line.length) {
    const space = /^[ \t]+/.exec(line.slice(i));
    if (space) {
      const start = column;
      column = width(space[0], column);
      i += space[0].length;
      if (marker === null ? start === 0 && column >= 4 : column - marker >= 5) return true;
      continue;
    }
    const m = MARKER_RE.exec(line.slice(i));
    if (m === null) return false;
    i += m[0].length;
    column += m[0].length;
    marker = column;
  }
  return false;
}

/**
 * Reader 1: the lines that may be code, read with no fence pairing and no
 * container state, so nothing here can be paired or tracked wrong: every line
 * from the first fence-like line (three or more backticks or tildes anywhere
 * on it) to the last; every line `deepIndent` reads as indented, with no
 * paragraph exception; each blank run between two of those; and each such
 * line's neighbours. It reads what CommonMark reads as text but an agent may
 * run (an indented line CommonMark joins to the paragraph before it).
 */
export function possibleCodeLines(text) {
  const all = lines(text);
  const code = new Set();
  const fences = [];
  const indented = [];
  all.forEach((line, i) => {
    if (FENCE_LIKE_RE.test(line)) fences.push(i + 1);
    if (deepIndent(line)) indented.push(i + 1);
  });
  if (fences.length > 0) for (let n = fences[0]; n <= fences.at(-1); n++) code.add(n);
  const deep = new Set(indented);
  for (let k = 0; k + 1 < indented.length; k++) {
    let blank = true;
    for (let n = indented[k] + 1; n < indented[k + 1]; n++) if (all[n - 1].trim() !== '') blank = false;
    if (blank) for (let n = indented[k] + 1; n < indented[k + 1]; n++) deep.add(n);
  }
  for (const n of deep) {
    for (const m of [n - 1, n, n + 1]) if (m >= 1 && m <= all.length) code.add(m);
  }
  return code;
}

/**
 * The 1-based line numbers that are code or may be: the union of the two
 * readers. CommonMark settles where an unclosed or mis-paired fence ends,
 * which reader 1 cannot without pairing; reader 1 covers what CommonMark
 * reads as text but an agent may run. A line either calls code is code.
 */
export function codeLines(text, { exempt = null } = {}) {
  const code = possibleCodeLines(text);
  for (const n of commonmarkCodeLines(text, { exempt })) code.add(n);
  return code;
}

const ATX_RE = /^ {0,3}#{1,6}(\s|$)/;

/**
 * The blocks of a Markdown text as 1-based line ranges `{ start, end }`: a
 * code or HTML block (as CommonMark reads it) is one block, blank lines separate the
 * others, and an ATX heading is a block of its own. A list or a table with no
 * blank line in it is one block.
 */
export function markdownBlocks(text) {
  const all = lines(text);
  const code = new Map(codeBlockRanges(text).map(({ start, end }) => [start, end]));
  const blocks = [];
  let i = 0;
  while (i < all.length) {
    if (code.has(i + 1)) {
      const end = Math.max(i + 1, Math.min(code.get(i + 1), all.length));
      blocks.push({ start: i + 1, end });
      i = end;
      continue;
    }
    const line = all[i];
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    if (ATX_RE.test(line)) {
      blocks.push({ start: i + 1, end: i + 1 });
      i += 1;
      continue;
    }
    let j = i;
    while (j + 1 < all.length && all[j + 1].trim() !== '' && !code.has(j + 2) && !ATX_RE.test(all[j + 1])) j += 1;
    blocks.push({ start: i + 1, end: j + 1 });
    i = j + 1;
  }
  return blocks;
}

function hasExtension(path, exts) {
  const lower = path.toLowerCase();
  return exts.some((e) => lower.endsWith(e));
}

/**
 * Whether the change from `base` to `tree` is a document deliverable:
 * `{ document, reason }`. It is one only when the artifact set is not empty,
 * every path is a regular Markdown file, no changed line, on either side, is
 * one `codeLines` reads as code, and each path's `codeBlockSequence` is the
 * same on both sides.
 */
export function classifyDeliverable(top, base, tree, changes) {
  if (changes.length === 0) return { document: false, reason: 'empty-artifact-set' };
  for (const c of changes) {
    if (!hasExtension(c.path, DOCUMENT_EXTENSIONS)) return { document: false, reason: `not-prose:${c.path}` };
    if (!REGULAR_FILE_MODES.has(c.oldMode) || !REGULAR_FILE_MODES.has(c.newMode)) return { document: false, reason: `not-a-regular-file:${c.path}` };
    const found = hunks(top, base, tree, c.path);
    if (found.length === 0) return { document: false, reason: `no-text-change:${c.path}` };
    const before = blobContent(top, base, c.path);
    const after = blobContent(top, tree, c.path);
    const code = codeChange(before?.text ?? null, after?.text ?? null, found, {
      oldLossless: before?.lossless ?? true, newLossless: after?.lossless ?? true,
    });
    if (code !== null) return { document: false, reason: `${code}:${c.path}` };
  }
  return { document: true, reason: 'document' };
}

/**
 * Whether a change of one Markdown text, its -U0 `hunks`, changes code:
 * `code-changed` when a changed line on either side is or may be code,
 * `code-blocks-changed` when the sequence of code and HTML blocks differs,
 * else null. Each side's Known limits counter is exempt only when that side's
 * section is in the writer's form (knownLimitsCounterLine) and whose text
 * decoded as UTF-8 without loss (`oldLossless`, `newLossless`: the writer
 * reads strict UTF-8 only). The sequences are equal when they are equal as
 * read before that exemption existed, or with each side's own counter left
 * out: a hand edit that takes a section out of the form, its counter
 * unchanged, is judged as it was before.
 */
export function codeChange(oldText, newText, hunks, { oldLossless = true, newLossless = true } = {}) {
  const oldCounter = oldLossless ? knownLimitsCounterLine(oldText) : null;
  const newCounter = newLossless ? knownLimitsCounterLine(newText) : null;
  const before = codeLines(oldText, { exempt: oldCounter });
  const after = codeLines(newText, { exempt: newCounter });
  for (const h of hunks) {
    for (let n = h.os; n < h.os + h.oc; n++) if (before.has(n)) return 'code-changed';
    for (let n = h.ns; n < h.ns + h.nc; n++) if (after.has(n)) return 'code-changed';
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // With no counter exempt on either side the second reading is the first.
  const sequenceKept = same(codeBlockSequence(oldText), codeBlockSequence(newText))
    || ((oldCounter !== null || newCounter !== null)
      && same(codeBlockSequence(oldText, { exempt: oldCounter }), codeBlockSequence(newText, { exempt: newCounter })));
  if (!sequenceKept) return 'code-blocks-changed';
  return null;
}

/**
 * The passages a change from `fromTree` to `toTree` touched in `paths`, in the
 * new text's coordinates: each a block (or a run of blocks) of the new text
 * with its lines, and the old lines a hunk replaced or deleted as `before`. A
 * deletion anchors to the blocks just before and after it. A deleted file is
 * one passage with `deleted: true`.
 */
export function changedPassages(top, fromTree, toTree, paths) {
  const passages = [];
  for (const path of paths) {
    const oldText = blobText(top, fromTree, path);
    const newText = blobText(top, toTree, path);
    if (oldText === newText) continue;
    if (newText === null) {
      passages.push({ path, start: 0, end: 0, deleted: true, text: '', before: oldText ?? '' });
      continue;
    }
    const newLines = lines(newText);
    const oldLines = lines(oldText ?? '');
    const blocks = markdownBlocks(newText);
    const marked = new Map();
    const mark = (block, before) => {
      if (!block) return;
      const key = block.start;
      if (!marked.has(key)) marked.set(key, { block, before: [] });
      if (before) marked.get(key).before.push(before);
    };
    for (const h of oldText === null ? [{ os: 0, oc: 0, ns: 1, nc: newLines.length }] : hunks(top, fromTree, toTree, path)) {
      const before = h.oc > 0 ? oldLines.slice(h.os - 1, h.os - 1 + h.oc).join('\n') : '';
      const lo = h.ns;
      const hi = h.ns + h.nc - 1;
      const touched = h.nc > 0 ? blocks.filter((b) => b.start <= hi && b.end >= lo) : [];
      if (touched.length > 0) {
        touched.forEach((b, k) => mark(b, k === 0 ? before : ''));
        continue;
      }
      // A deletion (or a change to blank lines only): the deletion point is
      // after new line `ns` (before it when nc > 0), anchored both ways.
      const point = h.nc > 0 ? h.ns - 1 : h.ns;
      const prev = [...blocks].reverse().find((b) => b.start <= point);
      const next = blocks.find((b) => b.start > point);
      mark(prev, before);
      mark(next, prev ? '' : before);
      // Nothing left to anchor to (the file holds no block now): the whole
      // file is the passage.
      if (!prev && !next) passages.push({ path, start: 0, end: 0, deleted: false, whole: true, text: newText, before });
    }
    for (const { block, before } of [...marked.values()].sort((a, b) => a.block.start - b.block.start)) {
      passages.push({
        path,
        start: block.start,
        end: block.end,
        deleted: false,
        text: newLines.slice(block.start - 1, block.end).join('\n'),
        before: before.filter((b) => b !== '').join('\n'),
      });
    }
  }
  return passages;
}

/**
 * A finding location, parsed: `path`, `path:12`, `path:12-20`, `path:12:3`
 * (a column is dropped), `path:L12`, `path#L12` or `path#L12-L20`.
 */
export function parseLocation(location) {
  if (typeof location !== 'string') return null;
  const text = location.trim().replace(/^`+|`+$/g, '');
  const m = /^(.*?)(?:#L([0-9]+)(?:-L?([0-9]+))?|:L?([0-9]+)(?:-L?([0-9]+))?(?::[0-9]+)?)$/.exec(text);
  if (!m) return { path: text, start: null, end: null };
  const start = Number(m[2] ?? m[4]);
  const end = m[3] ?? m[5];
  return { path: m[1], start, end: end === undefined ? start : Number(end) };
}

// The artifact path a location's path spells, or null: `./` and doubled
// slashes are dropped, and an absolute spelling names the longest known path
// it ends in. A relative path that only ends in a known one
// (`other/docs/a.md` for `docs/a.md`) is another file.
function knownPath(path, known) {
  let p = path.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/\.\//g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  if (known.has(p)) return p;
  if (!/^(?:\/|[A-Za-z]:\/)/.test(p)) return null;
  const hits = [...known].filter((k) => p.endsWith(`/${k}`));
  return hits.length === 0 ? null : hits.reduce((a, b) => (b.length > a.length ? b : a));
}

/**
 * Whether a finding's location falls in a passage: `true` (it overlaps one,
 * or it cannot be placed: no path, or a path that is not in `artifact` nor a
 * passage's, counts in scope), `false` (an artifact path, but no passage
 * there overlaps it), or `null` when it names no line range on a passage's
 * path.
 */
export function inPassages(location, passages, artifact = []) {
  const loc = parseLocation(location);
  if (loc === null) return true;
  const path = knownPath(loc.path, new Set([...artifact, ...passages.map((p) => p.path)]));
  if (path === null) return true;
  const onPath = passages.filter((p) => p.path === path);
  if (onPath.length === 0) return false;
  if (onPath.some((p) => p.deleted || p.whole)) return true;
  if (loc.start === null) return null;
  return onPath.some((p) => p.start <= loc.end && p.end >= loc.start);
}

/**
 * Whether a location is shown to fall in a passage: a line range on a passage
 * path that overlaps one, or a deleted or whole-file passage's path. A
 * location that cannot be placed is not: what decides a resolution needs the
 * evidence that the reviewer read that text.
 */
export function overlapsPassage(location, passages, artifact = []) {
  const loc = parseLocation(location);
  if (loc === null) return false;
  const path = knownPath(loc.path, new Set([...artifact, ...passages.map((p) => p.path)]));
  if (path === null) return false;
  const onPath = passages.filter((p) => p.path === path);
  if (onPath.some((p) => p.deleted || p.whole)) return true;
  if (loc.start === null) return false;
  return onPath.some((p) => p.start <= loc.end && p.end >= loc.start);
}

// ---------------------------------------------------------------------------
// The ledger (pure)

export function emptyLedger(workflowId, ledgerId = randomBytes(8).toString('hex')) {
  return { schema: REVIEW_LEDGER_SCHEMA, workflow_id: workflowId, ledger_id: ledgerId, generations: [], findings: [], refines: [] };
}

/**
 * How many critique runs the workflow file's body notes: each marker line,
 * and each resume heading an older release wrote with no marker before it. A
 * note that quotes either only adds a run, which makes the next critique full.
 */
export function critiqueEntries(body) {
  const all = String(body ?? '').split('\n').map((l) => l.replace(/\r$/, ''));
  let n = 0;
  all.forEach((line, i) => {
    if (line === CRITIQUE_RUN_MARKER) n += 1;
    else if (CRITIQUE_RESUME_RE.test(line) && all[i - 1] !== CRITIQUE_RUN_MARKER) n += 1;
  });
  return n;
}

/**
 * Whether a critique ran that the ledger holds no generation for: more
 * critique runs are noted than the last generation counted when it opened,
 * plus `pending`, the runs the caller is part of (1 for critique-scope, whose
 * own run is noted; 0 after it). A critique-scope that failed, an older
 * state.mjs, a checkout it could not vouch for: each leaves a run the ledger
 * never saw, whose findings it cannot hand on.
 */
export function unrecordedCritique(ledger, entries, pending) {
  const last = ledger.generations.at(-1);
  return last !== undefined && entries > last.critique_entries + pending;
}

// ---------------------------------------------------------------------------
// The critique phase of a /<persona>:start lifecycle (ADR-0073 Decision 6,
// amendment of 2026-12-20, S12)

// The heading the lifecycle critique's last write notes (its phase note): the
// critique run the marker before it began is over.
export const LIFECYCLE_CRITIQUE_CLOSED = '### Lifecycle critique closed';
// The critique phase a lifecycle enters, by persona. A follow-up hold left to
// critique puts the lifecycle back at its last declared critique phase (state.mjs
// holdLeavePhase). A designer or founder release that declared none put it at
// the lifecycle's first phase, with the verb critique: that position, which a
// workflow may still hold, is the critique phase too, re-entered.
export const LIFECYCLE_CRITIQUE_PHASES = Object.freeze({ engineer: 'phase-5-review', designer: 'phase-3-critique', founder: 'phase-3-critique' });
// What the entry write records beside the phase: the engineer's Phase 5 keeps
// parallel-review in its metadata (the review scope is the default profile's).
// The lifecycle's commit phase (state.mjs beginCommit).
const LIFECYCLE_COMMIT_PHASE = 'phase-7-commit';
export const LIFECYCLE_CRITIQUE_PROFILES = Object.freeze({ engineer: 'parallel-review' });
// A note after which an earlier critique's marker no longer marks a critique
// in progress: its own close, a refine run's or pass's note, the owner's leave
// of a follow-up hold to critique (state.mjs writeRefineHold).
const PAST_CRITIQUE_RE = /^### (?:Lifecycle critique closed$|Refine run |Refine pass |Owner decision: leave the refine-cap hold \(rc-[^)]*\) to critique at )/;
export const LIFECYCLE_CRITIQUE_STAGES = Object.freeze([
  'not-lifecycle', 'autopilot', 'ended', 'owner-gate', 'refine-hold', 'refine-open', 'other-critique', 'enter', 'scope', 'review', 'reconcile', 'closed',
]);

/**
 * Where the critique phase of a /<persona>:start lifecycle stands, from the
 * workflow file and its review ledger alone (pure): the stage the reference's
 * next block is for, and what it reads.
 *
 * - `enter`: no critique run of the phase is in progress, and the lifecycle
 *   is arriving at the phase (from an earlier one, the commit phase included,
 *   when a commit that stopped sends the change back) or is back at it: the next
 *   step is `critique` (an owner's decision), or a refine note or a follow-up
 *   hold left to critique follows the last critique's close (a note no
 *   resume clears). The entry write comes next, the one
 *   critique-run marker.
 * - `scope`: the entry is noted, and the ledger holds no generation of this
 *   critique run (none yet, one abandoned, or no ledger: a critique the ledger
 *   does not record runs to its note from here).
 * - `review`: the generation of this run is open: the review, then its close.
 * - `reconcile`: the generation of this run is closed: the reconcile bound to
 *   it, then the phase note.
 * - `closed`: the phase note follows the run's marker, and nothing since
 *   moved the lifecycle on: the critique is over, and the lifecycle goes on
 *   from it. An entry made here is a new critique, never this one again.
 * - Never a write here: `not-lifecycle`, `autopilot`, `ended`, `owner-gate`
 *   (the pending gate is answered first), `refine-hold` (a refine run's
 *   follow-up hold the owner has not taken: the owner routes it first),
 *   `refine-open` (a refine run is open, and only its cap gate routes it) and
 *   `other-critique` (a critique at a phase that does not feed the refine
 *   phase, the engineer's Phase 3 plan-verify: never entered over).
 *
 * `decided_since`: an owner's gate was resolved after the critique's note. A
 * start's resume keeps the next step that decision recorded; one an older
 * release cleared is told by the decision's own note.
 *
 * `ledger` is the ledger read from disk, `null` for none, or `{ unreadable:
 * true }`.
 */
export function lifecycleCritiqueStage({ frontmatter, body, persona, autopilot = false, refineOpen = false, refineHold = false, reentryPhase = null, ledger = null }) {
  const f = frontmatter ?? {};
  const phase = LIFECYCLE_CRITIQUE_PHASES[persona] ?? null;
  const positions = [...new Set([phase, reentryPhase].filter((p) => typeof p === 'string' && p !== ''))];
  const atCritique = f.verb === 'critique' && positions.includes(f.current_phase);
  const lines = String(body ?? '').split('\n').map((l) => l.replace(/\r$/, ''));
  let marker = -1;
  let past = -1;
  let closed = -1;
  let resolved = -1;
  lines.forEach((line, i) => {
    if (line === CRITIQUE_RUN_MARKER || (CRITIQUE_RESUME_RE.test(line) && lines[i - 1] !== CRITIQUE_RUN_MARKER)) marker = i;
    if (PAST_CRITIQUE_RE.test(line)) past = i;
    if (line === LIFECYCLE_CRITIQUE_CLOSED) closed = i;
    if (line.startsWith('### Owner gate resolved: ')) resolved = i;
  });
  const entries = critiqueEntries(body);
  const open = atCritique && marker > past;
  const nextCritique = f.next_step_kind === 'verb' && f.next_step_verb === 'critique';
  const last = ledger !== null && !ledger.unreadable ? ledger.generations.at(-1) ?? null : null;
  const thisRun = open && last !== null && last.critique_entries === entries ? last : null;
  let stage;
  if (f.workflow_type !== 'start') stage = 'not-lifecycle';
  else if (autopilot) stage = 'autopilot';
  else if (f.terminal_marker === true) stage = 'ended';
  else if (typeof f.awaiting_owner_gate === 'string' && f.awaiting_owner_gate !== '') stage = 'owner-gate';
  else if (refineHold) stage = 'refine-hold';
  else if (refineOpen) stage = 'refine-open';
  // The commit phase keeps the verb the lifecycle last ran (state.mjs
  // beginCommit moves only the phase): a commit that stopped after a critique
  // is no other critique, and sends the change back to this one.
  else if (!atCritique) stage = f.verb === 'critique' && f.current_phase !== LIFECYCLE_COMMIT_PHASE ? 'other-critique' : 'enter';
  else if (!open) stage = !nextCritique && closed > marker && closed === past ? 'closed' : 'enter';
  else if (thisRun === null || thisRun.state === 'abandoned') stage = 'scope';
  else stage = thisRun.state === 'open' ? 'review' : 'reconcile';
  return {
    stage,
    critique_phase: phase,
    profile: LIFECYCLE_CRITIQUE_PROFILES[persona] ?? null,
    positions,
    at_critique: atCritique,
    in_progress: open,
    closed_note: closed > marker && marker >= 0,
    decided_since: closed >= 0 && resolved > closed,
    entries,
    next_step: [f.next_step_kind, f.next_step_verb].filter(Boolean).join(' '),
    owner_gate: f.awaiting_owner_gate ?? null,
    ledger: ledger === null ? null : ledger.unreadable ? { unreadable: true } : {
      id: ledger.ledger_id,
      generations: ledger.generations.length,
      last: last === null ? null : { id: last.id, state: last.state, mode: last.mode, critique_entries: last.critique_entries },
    },
    // The generation of this critique run, the one its close and reconcile
    // name: null when the ledger holds none.
    generation: thisRun === null || thisRun.state === 'abandoned' ? null : thisRun.id,
  };
}

/** A ledger read from disk, checked for the shape this module writes. */
export function validateLedger(ledger, workflowId) {
  const bad = (why) => new ReviewScopeError(`the review ledger of ${workflowId} is not usable (${why})`);
  if (ledger === null || typeof ledger !== 'object' || Array.isArray(ledger)) throw bad('not an object');
  if (ledger.schema !== REVIEW_LEDGER_SCHEMA) throw bad(`schema ${JSON.stringify(ledger.schema)}`);
  if (ledger.workflow_id !== workflowId) throw bad(`it names workflow ${JSON.stringify(ledger.workflow_id)}`);
  if (typeof ledger.ledger_id !== 'string' || !LEDGER_ID_RE.test(ledger.ledger_id)) throw bad('it has no ledger id');
  for (const key of ['generations', 'findings', 'refines']) if (!Array.isArray(ledger[key])) throw bad(`${key} is not a list`);
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const isList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  // A passage bounds the left-open route, so one with no path or a range that
  // is not one is no passage the ledger can hold.
  const isPassage = (p) => isObject(p) && typeof p.path === 'string' && p.path !== ''
    && Number.isInteger(p.start) && Number.isInteger(p.end)
    && (p.deleted === true || p.whole === true ? p.start === 0 && p.end === 0 : p.start >= 1 && p.end >= p.start);
  // Generation ids are the ledger's chronology (each critique opens the
  // next), so they run 1, 2, 3 in order.
  ledger.generations.forEach((g, i) => {
    if (!isObject(g) || g.id !== i + 1 || !GENERATION_MODES.includes(g.mode) || !['open', 'closed', 'abandoned'].includes(g.state)
      || !Number.isInteger(g.critique_entries) || g.critique_entries < 0 || (g.round !== undefined && !(Number.isInteger(g.round) && g.round >= 1))
      || typeof g.tree !== 'string' || !isList(g.artifact) || !isList(g.targets) || !Array.isArray(g.passages)
      || !g.passages.every((p) => isPassage(p) && g.artifact.includes(p.path))) throw bad(`generations[${i}] is malformed`);
  });
  ledger.findings.forEach((x, i) => {
    if (!isObject(x) || typeof x.id !== 'string' || !FINDING_ID_RE.test(x.id) || !SEVERITIES.includes(x.severity)
      || !DISPOSITIONS.includes(x.disposition) || !isList(x.targeted_by) || !Array.isArray(x.history)
      || (x.defer_reason !== undefined && typeof x.defer_reason !== 'string')
      || (x.veto !== undefined && typeof x.veto !== 'boolean') || (x.conflict !== undefined && typeof x.conflict !== 'boolean')
      || (x.deferred_at_cap !== undefined && x.deferred_at_cap !== true)
      || (x.deferred_by !== undefined && x.deferred_by !== 'refine-cap')
      || (x.known_limit !== undefined && !isKnownLimit(x.known_limit))
      || !x.history.every((h) => isObject(h) && Number.isInteger(h.generation) && typeof h.verdict === 'string')) throw bad(`findings[${i}] is malformed`);
  });
  ledger.refines.forEach((r, i) => {
    if (!isObject(r) || typeof r.attempt !== 'string' || !isList(r.targets) || typeof r.tree_after !== 'string') throw bad(`refines[${i}] is malformed`);
  });
  if (ledger.limit_decisions !== undefined) {
    if (!Array.isArray(ledger.limit_decisions) || ledger.limit_decisions.length > LIMIT_DECISIONS_MAX) throw bad('limit_decisions is not a list within its bound');
    const seen = new Set();
    ledger.limit_decisions.forEach((d, i) => {
      if (!isLimitDecision(d) || seen.has(d.id)) throw bad(`limit_decisions[${i}] is malformed`);
      seen.add(d.id);
    });
  }
  return ledger;
}

// ---------------------------------------------------------------------------
// ADR-0073 Decision 5 item 1 (amendment of 2026-12-13) — the refine-cap
// resolution, the ledger's third deferral writer, and its decisions.

// The most decisions a ledger keeps: the oldest settled ones go first, a
// pending one never.
export const LIMIT_DECISIONS_MAX = 32;
const LIMIT_DECISION_ID_RE = /^ld-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$/;
const K_ID_RE = /^K-[1-9][0-9]{0,5}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const RUN_ID_RE = /^rr-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$/;
const KL_OP_ID_RE = /^kl-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$/;
const EXIT_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const LIMIT_STATEMENT_MAX = 1000;
// A known limit holds one line of at most 2000 characters (the critique
// outcome's rule, lib/critique-outcome.mjs).
const LIMIT_REASON_MAX = 2000;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOnly = (v, keys) => Object.keys(v).every((k) => keys.includes(k));
const sha256 = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');
const ledgerKey = (ledgerId, finding) => `ledger:${ledgerId}:${finding}`;

function isKnownLimit(k) {
  return isPlainObject(k) && hasOnly(k, ['decision', 'generation', 'id', 'path', 'key', 'reason_sha256', 'statement_sha256'])
    && LIMIT_DECISION_ID_RE.test(k.decision ?? '') && Number.isInteger(k.generation) && k.generation >= 1 && K_ID_RE.test(k.id ?? '')
    && typeof k.path === 'string' && k.path !== '' && typeof k.key === 'string' && k.key.startsWith('ledger:')
    && SHA256_RE.test(k.reason_sha256 ?? '') && SHA256_RE.test(k.statement_sha256 ?? '');
}

function isLimitDecision(d) {
  if (!isPlainObject(d) || !hasOnly(d, ['id', 'kind', 'state', 'ledger_generation', 'run', 'exit', 'evidence_attempt', 'pass', 'path', 'items', 'kl_op', 'recorded_at', 'settled_at'])) return false;
  if (!LIMIT_DECISION_ID_RE.test(d.id ?? '') || !['defer', 'remove'].includes(d.kind) || !['pending', 'applied', 'withdrawn'].includes(d.state)) return false;
  if (!Number.isInteger(d.ledger_generation) || d.ledger_generation < 1 || typeof d.path !== 'string' || d.path === '') return false;
  if (!(d.kl_op === null || KL_OP_ID_RE.test(d.kl_op ?? ''))) return false;
  if (!ISO_RE.test(d.recorded_at ?? '') || (d.settled_at !== undefined && !ISO_RE.test(d.settled_at))) return false;
  if (!Array.isArray(d.items) || d.items.length === 0) return false;
  if (d.kind === 'defer') {
    if (!RUN_ID_RE.test(d.run ?? '') || !EXIT_RE.test(d.exit ?? '') || !isAttemptId(d.evidence_attempt)) return false;
    if (!(d.pass === null || (Number.isInteger(d.pass) && d.pass >= 1))) return false;
    return d.items.every((it) => isPlainObject(it) && hasOnly(it, ['finding', 'key', 'severity', 'statement'])
      && FINDING_ID_RE.test(it.finding ?? '') && typeof it.key === 'string' && it.key.startsWith('ledger:')
      && it.severity === 'MAJOR' && typeof it.statement === 'string' && it.statement.length <= LIMIT_STATEMENT_MAX);
  }
  if (d.run !== undefined || d.exit !== undefined || d.evidence_attempt !== undefined || d.pass !== undefined) return false;
  return d.items.every((it) => isPlainObject(it) && hasOnly(it, ['finding', 'key', 'k_id'])
    && FINDING_ID_RE.test(it.finding ?? '') && typeof it.key === 'string' && it.key.startsWith('ledger:') && K_ID_RE.test(it.k_id ?? ''));
}

/**
 * Whether a finding is an active refine-cap limit: deferred, by the refine
 * cap, in the generation its decision was bound to (`known_limit.generation`,
 * the deferral writer's identity) and with the reason its decision wrote. An
 * older close deletes only `defer_reason`, `deferred_in` and
 * `deferred_at_cap` when it reopens, resolves or defers a finding again, so
 * the provenance it leaves behind is never read as active: the disposition,
 * the generation or the reason's digest no longer agrees. A critique's own
 * deferral names its own generation, so one that copies the limit's reason
 * word for word is still the critique's.
 */
export function activeLimit(f) {
  return f !== null && typeof f === 'object' && f.disposition === 'deferred' && f.deferred_by === 'refine-cap'
    && isKnownLimit(f.known_limit) && f.deferred_in === f.known_limit.generation
    && typeof f.defer_reason === 'string' && f.known_limit.reason_sha256 === sha256(f.defer_reason);
}

// The refine-cap exits that write known limits: (a) after the final pass and
// (b) close with limits (ADR-0073 Decision 3); exit (c) writes none.
export const LIMIT_EXITS = Object.freeze(['a', 'b']);

/**
 * The critique that fed a refine run started at `startedAt`: of `critiques`
 * (critiqueEvidence's `{ id, began, completed }` rows, the workflow's critique
 * attempts closed with a completed synthesis), the one whose synthesis
 * completed last by then, whatever order the record lists them in (verify
 * #4); undefined when none had. The one rule every reader of a run with no
 * settled pass uses: the limit evidence below, the Known limits evidence and
 * the run status the limits proposal is built from (ADR-0073 Decision 5 item
 * 1, implementation note of 2026-12-20).
 */
export function feedingCritique(critiques, startedAt) {
  const start = Date.parse(startedAt);
  return critiques.filter((c) => typeof c?.completed === 'string' && Date.parse(c.completed) <= start)
    .reduce((best, c) => (best === undefined || Date.parse(c.completed) >= Date.parse(best.completed) ? c : best), undefined);
}

/**
 * Whether a decision's evidence holds against the workflow's refine-run
 * record as it stands (`runs`, lib/refine-runs.mjs decodeRefineRuns's
 * result): null when it does, else why not. The run is the record's last
 * one, not ended `incomplete`; the exit writes limits; the pass is the run's
 * latest settled pass and the evidence attempt that pass's (exit (a) only
 * after a settled final pass). With no pass, the run has settled none, two of
 * its batches rejected entirely (`no-settled-pass` before that), and
 * the evidence is the critique that fed it: the last of `critiques` (the
 * workflow's critique attempts that closed with a completed synthesis, `{ id,
 * began, completed }` in their record's order, null when that record cannot
 * be read) whose synthesis completed last by the time the run started,
 * whether or not its record names when it began (verify #4). A pass
 * still open, a batch's rollback in progress included, leaves the text
 * between reviews (`pass-open`). A rollback since the latest settled pass
 * that kept an edit no synthesis reviewed on one of `paths` (the decision's
 * documents) leaves the evidence about another text (`unreviewed-edits`). An
 * unreadable record holds nothing (`runs-unreadable`, `critiques-unreadable`).
 * ADR-0073 Decision 5 item 1 (amendment of 2026-12-13).
 */
export function limitEvidenceProblem(runs, { run, exit, pass = null, evidenceAttempt, critiques, paths = [] }) {
  if (runs === undefined || runs === null || (runs.state !== 'ok' && runs.state !== 'absent')) return 'runs-unreadable';
  const list = runs.state === 'ok' ? runs.doc.runs : [];
  const found = list.find((r) => r.id === run);
  if (found === undefined) return 'no-such-run';
  if (list.at(-1) !== found) return 'superseded-run';
  if (found.state === 'incomplete') return 'run-incomplete';
  if (!LIMIT_EXITS.includes(exit)) return 'bad-exit';
  if (found.passes.some((p) => p.state === 'open')) return 'pass-open';
  const latest = found.passes.filter((p) => p.state === 'settled').at(-1);
  const since = latest === undefined ? found.passes : found.passes.slice(found.passes.indexOf(latest) + 1);
  if (since.some((p) => p.state === 'rolled-back' && (p.batch?.rollback?.kept_unreviewed ?? []).some((x) => paths.includes(x)))) return 'unreviewed-edits';
  if (pass === null) {
    if (latest !== undefined) return 'superseded-pass';
    if (exit === 'a') return 'bad-exit';
    // Only the owner's rejection of every batch leaves a run with no pass
    // to judge (Decision 3, exit (b)): a run that merely settled none yet
    // has no evidence of its own (implementation note of 2026-12-20).
    if ((found.rejected_batches ?? 0) < REJECTED_BATCHES_LIMIT) return 'no-settled-pass';
    if (!Array.isArray(critiques)) return 'critiques-unreadable';
    const fed = feedingCritique(critiques, found.started_at);
    return fed !== undefined && fed.id === evidenceAttempt ? null : 'evidence-mismatch';
  }
  const named = found.passes.find((p) => p.state === 'settled' && p.number === pass);
  if (named === undefined) return 'no-such-pass';
  if (named !== latest) return 'superseded-pass';
  if (named.attempt.id !== evidenceAttempt) return 'evidence-mismatch';
  if (exit === 'a' && named.final !== true) return 'bad-exit';
  return null;
}

const refusal = (message, reason) => new ReviewScopeError(message, reason);

// Whether a finding of `findingIds` was raised by a critique that closed
// after the run `run` started (M5): the run's evidence never judged it, so
// it authorizes no deferral of it. Null when none was, else the reason.
function findingAfterRunProblem(ledger, runs, run, findingIds) {
  const found = runs?.state === 'ok' ? runs.doc.runs.find((r) => r.id === run) : undefined;
  if (found === undefined) return null;
  const started = Date.parse(found.started_at);
  const byId = new Map(ledger.findings.map((f) => [f.id, f]));
  const late = findingIds.some((fid) => {
    const gen = ledger.generations.find((g) => g.id === byId.get(fid)?.generation);
    return gen !== undefined && !(typeof gen.closed_at === 'string' && Date.parse(gen.closed_at) <= started);
  });
  return late ? 'finding-after-run' : null;
}

// The decision's binding to the review it was made on: the last closed
// critique of this ledger, with none opened or run since. Null when it
// stands, else the reason.
function bindingProblem(ledger, generation, entries) {
  const last = closedGenerations(ledger).at(-1);
  if (last === undefined || last.id !== generation) return 'stale-generation';
  if (unclosedCritique(ledger)) return 'unclosed-critique';
  if (unrecordedCritique(ledger, entries, 0)) return 'unrecorded-critique';
  return null;
}

function compactTime(nowIso) {
  return nowIso.replace(/[-:]/g, '').replace(/\.\d+/, '');
}

// Keep the list within its bound: the oldest settled decisions go first.
function pruneDecisions(list) {
  while (list.length > LIMIT_DECISIONS_MAX) {
    const i = list.findIndex((d) => d.state !== 'pending');
    if (i < 0) throw new ReviewScopeError(`the review ledger holds ${LIMIT_DECISIONS_MAX} pending limit decisions`, 'decisions-full');
    list.splice(i, 1);
  }
}

/**
 * Record a pending refine-cap decision before the document's Known limits
 * section is written. `proposal`: `{ generation, run, exit, evidenceAttempt,
 * pass, items: [{ finding, path, severity, accepted?, statement }], entries }`,
 * `generation` the critique the resolution judged (the last closed one),
 * `pass` the refine run's settled pass its evidence is (null with none, the
 * evidence then the critique's attempt), `entries` the critique runs the
 * workflow's notes count, `runs` the workflow's refine-run record
 * (decodeRefineRuns's result), against which the evidence is checked
 * (limitEvidenceProblem). Refused whole, the ledger unchanged, when the
 * binding or the evidence does not hold or any item is refused; each item is classified in
 * this order: an accepted entry is the gate's (`unchanged: accepted`), an
 * entry below MAJOR (`minor`) or a finding below MAJOR (`not-major`) is no
 * deferral, a finding already deferred stays as it is (`already-deferred`);
 * then a CRITICAL, recurred, veto or conflict finding refuses (`protected`),
 * a resolved or unknown one refuses, one named twice or for two paths
 * refuses (`one-limit-per-finding`), and an open or left-open MAJOR is
 * deferred. The same proposal again returns its pending decision; another
 * withdraws the pending one it replaces.
 */
export function proposeLimitDecision(ledger, proposal, now, hex = randomBytes(3).toString('hex')) {
  const { generation, run, exit, evidenceAttempt, pass = null, items, entries = 0, runs, critiques } = proposal ?? {};
  const problem = bindingProblem(ledger, generation, entries);
  if (problem !== null) throw refusal(`the decision is bound to critique generation ${generation}, which is not this ledger's last closed critique with nothing opened or run since (${problem})`, problem);
  if (!RUN_ID_RE.test(run ?? '')) throw refusal(`run ${JSON.stringify(run)} is not a refine-run id`, 'bad-proposal');
  if (!EXIT_RE.test(exit ?? '')) throw refusal(`exit ${JSON.stringify(exit)} is not an exit name`, 'bad-proposal');
  if (!isAttemptId(evidenceAttempt)) throw refusal(`evidence attempt ${JSON.stringify(evidenceAttempt)} is not an attempt id`, 'bad-proposal');
  if (!(pass === null || (Number.isInteger(pass) && pass >= 1))) throw refusal(`pass ${JSON.stringify(pass)} is neither null nor a pass number`, 'bad-proposal');
  const evidence = limitEvidenceProblem(runs, {
    run, exit, pass, evidenceAttempt, critiques, paths: Array.isArray(items) ? items.map((it) => it?.path).filter((x) => typeof x === 'string') : [],
  });
  if (evidence !== null) {
    throw refusal(`the evidence (run ${run}, exit ${exit}, pass ${pass}, attempt ${evidenceAttempt}) does not hold against the workflow's refine-run record: ${evidence}`, evidence);
  }
  if (!Array.isArray(items) || items.length === 0) throw refusal('the proposal lists no items', 'bad-proposal');
  const byId = new Map(ledger.findings.map((f) => [f.id, f]));
  const recurred = new Set(recurredFindings(ledger));
  const seen = new Map();
  const classification = [];
  const deferItems = [];
  let path = null;
  items.forEach((it, i) => {
    if (!isPlainObject(it) || !FINDING_ID_RE.test(it.finding ?? '') || typeof it.path !== 'string' || it.path === ''
      || !SEVERITIES.includes(it.severity) || (it.accepted !== undefined && typeof it.accepted !== 'boolean')
      || typeof it.statement !== 'string' || it.statement.trim() === '' || it.statement.length > LIMIT_STATEMENT_MAX || /[\r\n]/.test(it.statement)) {
      throw refusal(`items[${i}] is not {"finding", "path", "severity", "statement"} (one line, at most ${LIMIT_STATEMENT_MAX} characters)`, 'bad-proposal');
    }
    const prior = seen.get(it.finding);
    if (prior !== undefined) throw refusal(`${it.finding} is named twice${prior !== it.path ? `, for ${prior} and ${it.path}` : ''}: one limit per finding`, 'one-limit-per-finding');
    seen.set(it.finding, it.path);
    const f = byId.get(it.finding);
    const out = (outcome, reason) => classification.push({ finding: it.finding, path: it.path, outcome, reason });
    if (it.accepted === true) return out('unchanged', 'accepted');
    if (it.severity !== 'MAJOR' && it.severity !== 'CRITICAL') return out('unchanged', 'minor');
    if (f !== undefined && f.severity !== 'MAJOR' && f.severity !== 'CRITICAL') return out('unchanged', 'not-major');
    if (f !== undefined && f.disposition === 'deferred') return out('unchanged', 'already-deferred');
    if (f === undefined) throw refusal(`${it.finding} is not in the review ledger`, 'unknown');
    if (f.severity === 'CRITICAL' || recurred.has(f.id) || f.veto === true || f.conflict === true) {
      throw refusal(`${it.finding} is protected (a CRITICAL, recurred, veto or conflict finding): only an owner gate's accepted entry makes it a limit`, 'protected');
    }
    if (f.disposition === 'resolved') throw refusal(`${it.finding} is resolved: there is no limit to defer`, 'resolved');
    if (reopenedIn(f, generation)) {
      throw refusal(`${it.finding} is a refine-cap limit the critique of generation ${generation} reopened: a later critique judges it before it is deferred again`, 'reopened');
    }
    if (it.severity !== 'MAJOR') throw refusal(`${it.finding} is MAJOR in the ledger, its entry ${it.severity}: a deferral keeps the finding's severity`, 'bad-proposal');
    // A limit is written in the document its finding was found in: one named
    // for another would be deferred there and leave its own text as it was.
    const at = parseLocation(f.location);
    if (at !== null && at.path.trim() !== '' && knownPath(at.path, new Set([it.path])) === null) {
      throw refusal(`${it.finding} lies in ${at.path}, not ${it.path}: its limit is written in the document it was found in`, 'wrong-path');
    }
    if (path !== null && path !== it.path) throw refusal(`a decision defers limits of one document: ${path} and ${it.path}`, 'one-path-per-decision');
    path = it.path;
    out('defer', null);
    deferItems.push({ finding: it.finding, key: ledgerKey(ledger.ledger_id, it.finding), severity: 'MAJOR', statement: it.statement.trim() });
  });
  if (deferItems.length === 0) return { ledger: structuredClone(ledger), decision: null, classification };
  const late = findingAfterRunProblem(ledger, runs, run, deferItems.map((it) => it.finding));
  if (late !== null) throw refusal(`a finding to defer was raised by a critique that closed after run ${run} started: its evidence never judged it`, late);
  const next = structuredClone(ledger);
  const list = next.limit_decisions ?? [];
  const binding = { kind: 'defer', ledger_generation: generation, run, exit, evidence_attempt: evidenceAttempt, pass, path, items: deferItems };
  const same = list.find((d) => d.state === 'pending' && d.kind === 'defer'
    && JSON.stringify({ kind: d.kind, ledger_generation: d.ledger_generation, run: d.run, exit: d.exit, evidence_attempt: d.evidence_attempt, pass: d.pass, path: d.path, items: d.items }) === JSON.stringify(binding));
  if (same !== undefined) return { ledger: next, decision: structuredClone(same), classification, already: true };
  for (const d of list) {
    if (d.state === 'pending' && d.kind === 'defer') {
      d.state = 'withdrawn';
      d.settled_at = now;
    }
  }
  const decision = { id: `ld-${compactTime(now)}-${hex}`, ...binding, state: 'pending', kl_op: null, recorded_at: now };
  if (list.some((d) => d.id === decision.id)) throw refusal(`decision id ${decision.id} is taken`, 'bad-proposal');
  list.push(decision);
  pruneDecisions(list);
  next.limit_decisions = list;
  return { ledger: next, decision: structuredClone(decision), classification };
}

// Whether the critique of `generation` reopened `f`'s refine-cap limit
// (C1-F10): protected from a deferral bound to that critique.
function reopenedIn(f, generation) {
  return f.history.some((h) => h.generation === generation && h.limit === 'reopened');
}

// One line of the reason, the ids first, cut at its tail.
function limitReason(decision, item, kId) {
  const line = `Known limit ${kId} (${decision.path}), refine-cap exit ${decision.exit}, decision ${decision.id}, run ${decision.run}: ${item.statement}`
    .replace(/[\x00-\x1f\x7f]+/g, ' ');
  return line.length <= LIMIT_REASON_MAX ? line : `${line.slice(0, LIMIT_REASON_MAX - 1)}…`;
}

/**
 * Whether the pending defer decision `decision` still stands in `ledger`:
 * null when it does, else why not. It stands while the review it was made on
 * does (the same last closed critique, none opened or run since: `entries`,
 * the critique runs the notes count), each item is still an open or
 * left-open MAJOR no gate protects, and its evidence holds against the
 * refine-run record (`runs`, limitEvidenceProblem).
 */
export function limitDecisionProblem(ledger, decision, { entries = 0, runs, critiques } = {}) {
  const binding = bindingProblem(ledger, decision.ledger_generation, entries);
  if (binding !== null) return binding;
  const byId = new Map(ledger.findings.map((f) => [f.id, f]));
  if (decision.items.some((it) => byId.get(it.finding) !== undefined && reopenedIn(byId.get(it.finding), decision.ledger_generation))) return 'reopened';
  const recurred = new Set(recurredFindings(ledger));
  const eligible = (f) => f !== undefined && (f.disposition === 'open' || f.disposition === 'left-open') && f.severity === 'MAJOR'
    && !recurred.has(f.id) && f.veto !== true && f.conflict !== true;
  if (!decision.items.every((it) => eligible(byId.get(it.finding)))) return 'finding-changed';
  return limitEvidenceProblem(runs, { run: decision.run, exit: decision.exit, pass: decision.pass, evidenceAttempt: decision.evidence_attempt, critiques, paths: [decision.path] })
    ?? findingAfterRunProblem(ledger, runs, decision.run, decision.items.map((it) => it.finding));
}

/**
 * Apply the pending decision `decisionId` once its section is written:
 * `assigned`, the `{ key, id }` pairs the applied Known limits write bound,
 * `klOp` that write's operation id, `entries` the critique runs the notes
 * count, `runs` the refine-run record (decodeRefineRuns's result). While the
 * decision stands (limitDecisionProblem), each item is deferred with its
 * severity kept, its reason naming the K-id, path, exit, decision and run,
 * and its provenance (`known_limit`, with the generation its deferral is
 * written in); otherwise the decision is withdrawn and nothing else changes.
 * An applied decision is `already` only for its own write while every item
 * is still the active limit it wrote; otherwise it is refused (`superseded`).
 * A decision this ledger does not hold (it was replaced), a withdrawn one, a
 * key the write did not assign, or a refine-run record that cannot be read
 * is refused, the ledger unchanged.
 */
export function applyLimitDecision(ledger, decisionId, { assigned, klOp, entries = 0, runs, critiques }, now) {
  const next = structuredClone(ledger);
  const decision = (next.limit_decisions ?? []).find((d) => d.id === decisionId && d.kind === 'defer');
  if (decision === undefined) throw refusal(`decision ${decisionId} is not in this review ledger (replaced since it was proposed?)`, 'unknown-decision');
  const ids = new Map((Array.isArray(assigned) ? assigned : []).map((a) => [a?.key, a?.id]));
  const byId = new Map(next.findings.map((f) => [f.id, f]));
  if (decision.state === 'applied') {
    const carries = decision.kl_op === klOp && decision.items.every((it) => {
      const f = byId.get(it.finding);
      return activeLimit(f) && f.known_limit.decision === decision.id && f.known_limit.id === ids.get(it.key) && f.known_limit.key === it.key;
    });
    if (!carries) {
      throw refusal(`decision ${decisionId} was applied with the write ${decision.kl_op}, and ${klOp === decision.kl_op ? 'its limits were reopened or resolved since' : `${klOp} is not that write`}: it applies nothing more`, 'superseded');
    }
    return { ledger: structuredClone(ledger), outcome: 'already', decision: structuredClone(decision), deferred: [] };
  }
  if (decision.state === 'withdrawn') throw refusal(`decision ${decisionId} was withdrawn: the review it was made on no longer stands`, 'withdrawn');
  if (!KL_OP_ID_RE.test(klOp ?? '')) throw refusal(`${JSON.stringify(klOp)} is not a Known limits operation id`, 'bad-op');
  for (const it of decision.items) {
    if (!K_ID_RE.test(ids.get(it.key) ?? '')) throw refusal(`the write ${klOp} assigned no id to ${it.key}`, 'unassigned');
  }
  const problem = limitDecisionProblem(next, decision, { entries, runs, critiques });
  if (problem === 'runs-unreadable' || problem === 'critiques-unreadable') {
    throw refusal(`the workflow's ${problem === 'runs-unreadable' ? 'refine-run' : 'review attempt'} record cannot be read: the decision's evidence cannot be checked`, problem);
  }
  if (problem !== null) {
    decision.state = 'withdrawn';
    decision.settled_at = now;
    return { ledger: next, outcome: 'withdrawn', reason: problem, decision: structuredClone(decision), deferred: [] };
  }
  const deferred = [];
  for (const it of decision.items) {
    const f = byId.get(it.finding);
    const kId = ids.get(it.key);
    f.disposition = 'deferred';
    f.defer_reason = limitReason(decision, it, kId);
    f.deferred_in = decision.ledger_generation;
    delete f.deferred_at_cap;
    f.deferred_by = 'refine-cap';
    f.known_limit = {
      decision: decision.id, generation: decision.ledger_generation, id: kId, path: decision.path, key: it.key,
      reason_sha256: sha256(f.defer_reason), statement_sha256: sha256(it.statement),
    };
    f.history.push({ generation: decision.ledger_generation, verdict: 'not-judged', limit: 'deferred', decision: decision.id });
    deferred.push({ finding: f.id, k_id: kId });
  }
  decision.state = 'applied';
  decision.kl_op = klOp;
  decision.settled_at = now;
  return { ledger: next, outcome: 'applied', decision: structuredClone(decision), deferred };
}

// Whether the entry `kId` of document `path`, written under this ledger's
// key `key` for finding `fid`, has nothing in the ledger that holds it: no
// active limit carries it, and no pending defer decision may still write it.
function limitEntryUnheld(ledger, path, key, kId, fid) {
  const f = ledger.findings.find((x) => x.id === fid);
  if (activeLimit(f) && f.known_limit.id === kId && f.known_limit.path === path && f.known_limit.key === key) return false;
  return !(ledger.limit_decisions ?? []).some((d) => d.kind === 'defer' && d.state === 'pending' && d.path === path
    && d.items.some((it) => it.key === key));
}

/**
 * The entries of document `path` the ledger no longer holds, of those a
 * refine-cap decision wrote (ADR-0073 Decision 5 item 1, amendment of
 * 2026-12-13). `candidates`, `[{ key, k_id, decision }]`: each entry the
 * section holds whose last Known limits write carried a refine-cap decision
 * (its operation's `limit_decision`). One is removed when its key is this
 * ledger's for a finding the ledger holds, the decision wrote that key (an
 * item of it, or the deferral its finding's history records), and nothing
 * holds it now: no active limit carries it (its finding reopened or
 * resolved, by any reader version; its decision withdrawn) and no pending
 * defer decision may still write it. `accepted` lists the section's
 * accepted ids, never removed: an owner gate's entry is the owner's. Any
 * other entry (a MINOR or already-deferred one the write listed beside the
 * decided ones, a plain write's, another ledger's) is kept.
 */
export function limitRemovals(ledger, path, candidates, accepted = []) {
  const prefix = `ledger:${ledger.ledger_id}:`;
  const decisions = new Map((ledger.limit_decisions ?? []).map((d) => [d.id, d]));
  const out = [];
  for (const c of Array.isArray(candidates) ? candidates : []) {
    const { key, k_id: kId, decision } = c ?? {};
    if (typeof key !== 'string' || !key.startsWith(prefix) || !K_ID_RE.test(kId ?? '') || accepted.includes(kId)) continue;
    const fid = key.slice(prefix.length);
    if (!FINDING_ID_RE.test(fid)) continue;
    const f = ledger.findings.find((x) => x.id === fid);
    if (f === undefined) continue;
    const d = decisions.get(decision);
    const wrote = d !== undefined
      ? d.kind === 'defer' && d.path === path && d.items.some((it) => it.key === key)
      : f.history.some((h) => h.limit === 'deferred' && h.decision === decision);
    if (!wrote || !limitEntryUnheld(ledger, path, key, kId, fid)) continue;
    out.push({ finding: fid, key, k_id: kId });
  }
  return out;
}

/**
 * Record a pending removal decision for `items` (limitRemovals) of `path`,
 * bound to the last closed critique, for the Known limits write `klOp` about
 * to be made: a replay of that write completes it only while the decision
 * stands (limitRemovalStands). Refused, the ledger unchanged, while a
 * critique is open or one ran that the ledger never closed (`entries`, the
 * critique runs the notes count): that critique judges first.
 */
export function recordRemovalDecision(ledger, { path, items, klOp, entries = 0 }, now, hex = randomBytes(3).toString('hex')) {
  // Each item names a finding this ledger holds, under its own key: one the
  // ledger's validator would refuse is never written (C1-F5).
  const ids = new Set(ledger.findings.map((f) => f.id));
  if (!Array.isArray(items) || items.length === 0 || !items.every((it) => isPlainObject(it) && FINDING_ID_RE.test(it.finding ?? '')
    && ids.has(it.finding) && it.key === ledgerKey(ledger.ledger_id, it.finding) && K_ID_RE.test(it.k_id ?? ''))) {
    throw refusal('a removal names a finding of this ledger, under its key, and the K-<n> it removes', 'bad-removal');
  }
  const next = structuredClone(ledger);
  const last = closedGenerations(next).at(-1);
  if (last === undefined) throw refusal('no critique has closed in this ledger', 'stale-generation');
  const problem = bindingProblem(next, last.id, entries);
  if (problem !== null) throw refusal(`no removal is decided while ${problem === 'unclosed-critique' ? 'a critique is open' : 'a critique ran that the ledger never closed'} (${problem})`, problem);
  const list = next.limit_decisions ?? [];
  const decision = { id: `ld-${compactTime(now)}-${hex}`, kind: 'remove', state: 'pending', ledger_generation: last.id, path, items: items.map(({ finding, key, k_id }) => ({ finding, key, k_id })), kl_op: klOp, recorded_at: now };
  list.push(decision);
  pruneDecisions(list);
  next.limit_decisions = list;
  try {
    validateLedger(structuredClone(next), next.workflow_id);
  } catch (err) {
    throw refusal(`the removal would leave the ledger unreadable (${err.message})`, 'bad-removal');
  }
  return { ledger: next, decision: structuredClone(decision) };
}

/**
 * Lapse each active refine-cap limit `items` names (`[{ finding, reason }]`):
 * its entry is gone from the document's section or no longer holds what was
 * decided (ADR-0073 Decision 5 item 1, amendment of 2026-12-13). Fail
 * closed, the finding opens, refine's work again, its history recording the
 * lapse in the last generation. A finding that is no active limit is left
 * as it is. Returns the ledger and the limits lapsed.
 */
export function lapseLimits(ledger, items) {
  const next = structuredClone(ledger);
  const generation = next.generations.at(-1)?.id ?? 0;
  const lapsed = [];
  for (const { finding, reason } of items) {
    const f = next.findings.find((x) => x.id === finding);
    if (!activeLimit(f)) continue;
    f.disposition = 'open';
    delete f.defer_reason;
    delete f.deferred_in;
    delete f.deferred_at_cap;
    f.history.push({ generation, verdict: 'not-judged', limit: 'lapsed', reason });
    lapsed.push({ finding, k_id: f.known_limit.id, path: f.known_limit.path, reason });
  }
  return { ledger: next, lapsed };
}

/**
 * Whether the removal decision recorded for Known limits write `klOp` still
 * holds in `ledger`: pending, made on the last closed critique with none
 * opened or run since (`entries`, the critique runs the notes count), and
 * each entry it removes still held by nothing in the ledger. A ledger that
 * does not hold it (replaced since) holds nothing.
 */
export function limitRemovalStands(ledger, klOp, entries = 0) {
  if (ledger === null) return false;
  const decision = (ledger.limit_decisions ?? []).find((d) => d.kind === 'remove' && d.kl_op === klOp);
  if (decision === undefined || decision.state !== 'pending') return false;
  if (bindingProblem(ledger, decision.ledger_generation, entries) !== null) return false;
  return decision.items.every((it) => limitEntryUnheld(ledger, decision.path, it.key, it.k_id, it.finding));
}

/** Withdraw the pending decision `id` (a no-op for one not pending). */
export function withdrawLimitDecision(ledger, id, now) {
  const next = structuredClone(ledger);
  const d = (next.limit_decisions ?? []).find((x) => x.id === id);
  if (d === undefined || d.state !== 'pending') return { ledger: next, changed: false };
  d.state = 'withdrawn';
  d.settled_at = now;
  return { ledger: next, changed: true };
}

/** Settle each pending decision of Known limits write `klOp` as `state`. */
export function settleLimitDecisions(ledger, klOp, state, now) {
  const next = structuredClone(ledger);
  let changed = false;
  for (const d of next.limit_decisions ?? []) {
    if (d.kl_op === klOp && d.state === 'pending') {
      d.state = state;
      d.settled_at = now;
      changed = true;
    }
  }
  return { ledger: next, changed };
}

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

function isBlocking(f) {
  return f.disposition === 'open' && BLOCKING_SEVERITIES.includes(f.severity);
}

function closedGenerations(ledger) {
  return ledger.generations.filter((g) => g.state === 'closed');
}

/**
 * C176 — the convergence round of generation `id`: the one it stored, or 1 +
 * the closed generations before it (a ledger an earlier release wrote). It
 * counts the critiques of the current ledger only, so a ledger that replaced
 * another starts again at round 1, and a finding recurring in the old one
 * cannot come back deferrable.
 */
export function generationRound(ledger, id) {
  const gen = ledger.generations.find((g) => g.id === id);
  if (gen !== undefined && Number.isInteger(gen.round)) return gen.round;
  return ledger.generations.filter((g) => g.state === 'closed' && g.id < id).length + 1;
}

/** The round the next critique of `ledger` opens in. */
export function nextRound(ledger) {
  // One past the last closed critique's round: a critique that closed two
  // generations (a review dispatched again, C2-F2) is one round. A ledger an
  // earlier release wrote, with no stored rounds, counts its closed ones.
  return closedGenerations(ledger).reduce((m, g) => Math.max(m, generationRound(ledger, g.id)), 0) + 1;
}

/**
 * Whether a critique opened after the last closed one never closed (its close
 * refused, or its run stopped): the findings it saw are not in the ledger, so
 * the ledger vouches for nothing until a critique closes again.
 */
export function unclosedCritique(ledger) {
  const lastClosed = closedGenerations(ledger).reduce((m, g) => Math.max(m, g.id), 0);
  return ledger.generations.some((g) => g.state !== 'closed' && g.id > lastClosed);
}

function higher(a, b) {
  return SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a;
}

/**
 * The blocking findings that are recurring: a refine attempt targeted the
 * finding, and a critique closed after that attempt judged it unresolved. A
 * target no critique has judged since its refine (a partial critique that
 * did not report it, or none yet) is not recurring.
 */
export function recurringFindings(ledger) {
  const recurred = new Set(recurredFindings(ledger));
  return ledger.findings.filter((f) => isBlocking(f) && recurred.has(f.id)).map((f) => f.id);
}

/**
 * ADR-0072 Decision 2, item 2 — every finding that recurred, whatever its
 * severity and disposition now: a refine attempt targeted it, and a critique
 * closed after that attempt judged it unresolved. The cap never defers such a
 * finding, nor lets the loop end past it, though a later critique reported it
 * at a lower severity or outside its passages (left open): only the owner's
 * critique-cap gate ends it. recurringFindings is the blocking subset, the
 * refine's gate.
 */
export function recurredFindings(ledger) {
  const after = new Map(ledger.refines.map((r) => [r.attempt, r.after_generation ?? 0]));
  const judgedAfter = (f, attempt) => f.history.some((h) => h.verdict === 'unresolved' && h.generation > (after.get(attempt) ?? Infinity));
  return ledger.findings.filter((f) => f.targeted_by.some((a) => judgedAfter(f, a))).map((f) => f.id);
}

// The verdicts that judge a target: a critique's resolution or rejection, or
// a full critique's not reporting it. A partial critique's omission
// (`not-judged`) leaves it a target.
const TARGET_JUDGMENTS = new Set(['resolved', 'unresolved', 'not-reported']);

/**
 * The refine targets no critique closed since their attempt has judged, in
 * the order they were recorded. A full critique closed after the attempt
 * judged every target, the ones it did not report (and so resolved, or left
 * resolved) included.
 */
export function outstandingTargets(ledger) {
  const byId = new Map(ledger.findings.map((f) => [f.id, f]));
  const out = [];
  for (const r of ledger.refines) {
    const after = r.after_generation ?? 0;
    if (ledger.generations.some((g) => g.state === 'closed' && g.mode === 'full' && g.id > after)) continue;
    for (const t of r.targets) {
      const f = byId.get(t);
      if (f === undefined || out.includes(t) || activeLimit(f)) continue;
      if (!(f.history ?? []).some((h) => h.generation > after && TARGET_JUDGMENTS.has(h.verdict))) out.push(t);
    }
  }
  return out;
}

/**
 * The mode the next critique runs in: `{ mode, reason, from, targets }`.
 * Scoped only when every condition holds; any other case is full, with the
 * first condition that failed as the reason. A profile other than the
 * default is `partial`: it judges what its lens reports, resolves nothing
 * else, and is never the full critique a scoped one starts from. `current` is
 * what the command found: `{ defaultProfile, tree, head, base, artifact,
 * document, documentReason, operation }`. Refine-record asks the same
 * question of the tree it just recorded, for its Refine-verify.
 */
export function decideScope(ledger, current) {
  const full = (reason) => ({ mode: 'full', reason, from: null, targets: [] });
  // A partial critique judges what its lens reports, but a refine's targets
  // stay targets until a critique judges them: one it does not judge is open,
  // not resolved, and a later partial critique still holds it.
  if (!current.defaultProfile) return { mode: 'partial', reason: 'not-the-default-profile', from: null, targets: outstandingTargets(ledger) };
  if (current.operation) return full(`operation-in-progress:${current.operation}`);
  if (current.artifact.length === 0) return full('empty-artifact-set');
  if (!current.document) return full(current.documentReason);
  const closed = closedGenerations(ledger);
  if (!closed.some((g) => g.mode === 'full')) return full('no-full-critique-recorded');
  const last = closed.at(-1);
  if (last.mode === 'partial') return full('last-critique-had-another-profile');
  if (unclosedCritique(ledger)) return full('unclosed-critique-since-the-last-close');
  const attempt = ledger.refines.find((r) => r.after_generation === last.id);
  if (!attempt) return full('no-refine-recorded-since-the-last-critique');
  if (attempt.tree_after !== current.tree) return full('tree-changed-since-the-refine-record');
  if (last.head !== current.head) return full('head-moved');
  if (last.base !== current.base) return full('baseline-changed');
  if (!sameSet(last.artifact, current.artifact)) return full('artifact-set-changed');
  const ids = new Set(ledger.findings.map((f) => f.id));
  const unknown = attempt.targets.find((t) => !ids.has(t));
  if (unknown) return full(`unknown-target:${unknown}`);
  // An active refine-cap limit is no target: the critique judges it only
  // when it reports it (K-4).
  const byId = new Map(ledger.findings.map((f) => [f.id, f]));
  return { mode: 'scoped', reason: 'scoped', from: last.tree, targets: attempt.targets.filter((t) => !activeLimit(byId.get(t))) };
}

/**
 * Open generation `id` (the next) with what `critique-scope` found; an open
 * generation left by a run that never closed it is abandoned.
 */
export function openGeneration(ledger, fields, now) {
  const next = structuredClone(ledger);
  for (const g of next.generations) if (g.state === 'open') g.state = 'abandoned';
  const id = next.generations.reduce((m, g) => Math.max(m, g.id), 0) + 1;
  // C2-F2 — a generation opened again in the same critique run (a review
  // dispatched again after its peer failed: the same critique entries as the
  // last closed generation) is that critique's, in its round, never the next.
  const lastClosed = closedGenerations(next).at(-1);
  const sameRun = lastClosed !== undefined && lastClosed.critique_entries === (fields.critiqueEntries ?? 0) && (fields.critiqueEntries ?? 0) > 0;
  const round = sameRun ? generationRound(next, lastClosed.id) : nextRound(next);
  next.generations.push({
    id,
    mode: fields.mode,
    reason: fields.reason,
    tree: fields.tree,
    head: fields.head,
    base: fields.base,
    artifact: [...fields.artifact],
    document: fields.document,
    from_tree: fields.from ?? null,
    passages: (fields.passages ?? []).map(({ path, start, end, deleted, whole }) => ({ path, start, end, deleted, ...(whole ? { whole: true } : {}) })),
    targets: [...(fields.targets ?? [])],
    critique_entries: fields.critiqueEntries ?? 0,
    round,
    state: 'open',
    opened_at: now,
    closed_at: null,
  });
  return { ledger: next, generation: id };
}

function checkFindingsInput(input, ledger) {
  if (input === null || typeof input !== 'object' || !Array.isArray(input.findings)) {
    throw new ReviewScopeError('the findings file holds no {"findings": [...]} object');
  }
  const known = new Set(ledger.findings.map((f) => f.id));
  input.findings.forEach((f, i) => {
    const where = `findings[${i}]`;
    if (f === null || typeof f !== 'object') throw new ReviewScopeError(`${where} is not an object`);
    if (f.id !== 'NEW' && !(typeof f.id === 'string' && FINDING_ID_RE.test(f.id))) {
      throw new ReviewScopeError(`${where}.id is ${JSON.stringify(f.id)}: give a ledger id (G<n>-F<n>) or NEW`);
    }
    if (f.id !== 'NEW' && !known.has(f.id)) throw new ReviewScopeError(`${where}.id ${f.id} is not in the review ledger`);
    if (f.id === 'NEW' && !SEVERITIES.includes(f.severity)) throw new ReviewScopeError(`${where}.severity must be one of ${SEVERITIES.join(', ')}`);
    if (f.severity !== undefined && !SEVERITIES.includes(f.severity)) throw new ReviewScopeError(`${where}.severity must be one of ${SEVERITIES.join(', ')}`);
    if (f.id === 'NEW' && (typeof f.text !== 'string' || f.text.trim() === '')) throw new ReviewScopeError(`${where}.text is empty`);
    if (f.verdict !== undefined && f.verdict !== 'resolved' && f.verdict !== 'unresolved') throw new ReviewScopeError(`${where}.verdict must be resolved or unresolved`);
    if (f.scope !== undefined && f.scope !== 'in' && f.scope !== 'outside') throw new ReviewScopeError(`${where}.scope must be in or outside`);
    if (f.location !== undefined && typeof f.location !== 'string') throw new ReviewScopeError(`${where}.location is not a string`);
    if (f.defer !== undefined && (typeof f.defer !== 'string' || f.defer.trim() === '' || /[\r\n]/.test(f.defer.trim()))) {
      throw new ReviewScopeError(`${where}.defer must be the known limit, one line of text`);
    }
    if (f.veto !== undefined && typeof f.veto !== 'boolean') throw new ReviewScopeError(`${where}.veto must be true or false`);
    if (f.conflict !== undefined && typeof f.conflict !== 'boolean') throw new ReviewScopeError(`${where}.conflict must be true or false`);
    // K-4 — a reopen names the active refine-cap limit it shows wrong, by its
    // K-id, with why in one line.
    if (f.reopen !== undefined) {
      const finding = f.id === 'NEW' ? undefined : ledger.findings.find((x) => x.id === f.id);
      if (!isPlainObject(f.reopen) || !hasOnly(f.reopen, ['limit', 'why']) || typeof f.reopen.why !== 'string'
        || f.reopen.why.trim() === '' || /[\r\n]/.test(f.reopen.why.trim())) {
        throw new ReviewScopeError(`${where}.reopen must be {"limit": "K-<n>", "why": "<one line>"}`);
      }
      if (finding === undefined || !activeLimit(finding) || finding.known_limit.id !== f.reopen.limit) {
        throw new ReviewScopeError(`${where}.reopen names ${JSON.stringify(f.reopen.limit)}, which is not the active known limit of ${f.id}`);
      }
    }
    const loc = parseLocation(f.location);
    if (loc !== null && loc.start !== null && (loc.start < 1 || loc.end < loc.start)) {
      throw new ReviewScopeError(`${where}.location ${JSON.stringify(f.location)} names no line range (start 1 or more, end not before start)`);
    }
  });
}

/**
 * Close the open generation `id` with the critique's findings and return the
 * new ledger and the disposition:
 *
 *   carry      open CRITICAL / MAJOR findings, in the ledger: refine's work
 *   left_open  findings left for the owner (a scoped critique's new
 *              non-CRITICAL finding outside the passages)
 *   recurring  carried findings an earlier refine attempt already targeted
 *   resolved   findings this critique resolved
 *   new        the ids this critique gave its new findings
 *   deferred   MAJOR findings deferred as known limits (C176), `deferred_now`
 *              the ones this close deferred, and `deferral_refused` each
 *              deferral asked for and refused, `{ id, reason }` (round |
 *              critical | not-major | recurring | veto | conflict |
 *              ambiguous)
 *   round      this critique's convergence round
 *   converged  no CRITICAL or MAJOR finding is open
 *
 * A deferral (C176) is asked for by a reference's `defer`, its known limit. It
 * is taken only from round 2, for a finding that is MAJOR after this
 * judgment, not recurring (judged before any deferral, so a candidate counts
 * as open), never flagged `veto` or `conflict` (the flags are sticky across
 * generations), and when every reference to it in this close carries `defer`
 * with no `resolved` verdict and one severity. A deferred finding keeps its
 * severity; a later critique that does not report it (a full one included)
 * leaves it deferred, one that reports it with no `defer` opens it again, and
 * a `resolved` verdict resolves it; a refine-cap limit (activeLimit) is the
 * exception, judged by K-4 below.
 *
 * A scoped critique resolves a target only on one `resolved` verdict for it;
 * a missing, duplicated or contradictory one leaves it open, and a prior open
 * finding it neither targeted nor judged stays open, and so does one it judged
 * resolved that lies in no passage (it did not read that text). A full critique reviews
 * the whole deliverable: a prior finding it does not report again is resolved,
 * except at the cap a CRITICAL, a vetoed or contested finding and one that
 * recurred, which stay as they were, and there a CRITICAL is never lowered
 * (C4-F1). A partial one (another profile) judges what it reports and resolves nothing
 * else. A finding's severity follows the latest judgment, except that a
 * critique narrower than full never lowers a CRITICAL or MAJOR, and an
 * ambiguous judgment (references that disagree) takes the highest.
 */
export function closeGeneration(ledger, id, input, now, { atCap = false } = {}) {
  const next = structuredClone(ledger);
  const gen = next.generations.find((g) => g.id === id);
  if (!gen || gen.state !== 'open') {
    throw new ReviewScopeError(`generation ${id} is not the open critique of this workflow; run critique-scope again`);
  }
  checkFindingsInput(input, next);
  const byId = new Map(next.findings.map((f) => [f.id, f]));
  const refs = new Map();
  for (const f of input.findings) if (f.id !== 'NEW') refs.set(f.id, [...(refs.get(f.id) ?? []), f]);
  const resolved = [];
  const round = generationRound(next, id);
  // C176 — the sticky flags: a peer conflict or a persona veto gate a
  // reference names stays on the finding for every later close.
  const flag = (finding, references) => {
    if (references.some((r) => r.veto === true)) finding.veto = true;
    if (references.some((r) => r.conflict === true)) finding.conflict = true;
  };
  // Whether a finding sits outside the passages a scoped critique reviewed: a
  // location that overlaps one is in, whatever the review claimed, and so is
  // one that cannot be placed (a path the artifact set does not hold); one on
  // an artifact path but no passage is outside unless the review marked it
  // in; a location that names no line on a passage path is outside only when
  // marked so, and a finding with no location cannot be shown outside.
  const outsidePassages = (location, scope) => {
    if (typeof location !== 'string' || location.trim() === '') return false;
    const overlap = inPassages(location, gen.passages, gen.artifact);
    if (overlap === true) return false;
    if (overlap === false) return scope !== 'in';
    return scope === 'outside';
  };
  const judge = (finding, references, { mustBeSingle }) => {
    const verdicts = new Set(references.map((r) => r.verdict ?? 'unresolved'));
    const single = references.length === 1 || !mustBeSingle;
    const ok = single && verdicts.size === 1 && verdicts.has('resolved');
    const last = references.at(-1);
    // A scoped critique reads the passages and the targets, not the rest: a
    // finding the refine did not target is resolved there only when every
    // report of it places it in a passage. The ledger's location is no
    // evidence: it is in the coordinates of the text it was found in, which
    // the refine may have shifted. Elsewhere the resolution is noted and not
    // taken: the severity it reports still counts, and the finding keeps its
    // disposition under the rules below (a left-open one stays so only when
    // every report places it outside).
    const unread = ok && gen.mode === 'scoped' && !mustBeSingle
      && !references.every((r) => overlapsPassage(r.location, gen.passages, gen.artifact));
    const accepted = ok && !unread;
    const reported = references.map((r) => r.severity).filter((s) => s !== undefined);
    if (reported.length > 0) {
      const ambiguous = references.length > 1 && (verdicts.size > 1 || new Set(reported).size > 1);
      // At the cap (C4-F1) a CRITICAL is never lowered: reported as a MAJOR it
      // would be swept into the known limits below, past the owner gate.
      const keep = ambiguous || (gen.mode !== 'full' && BLOCKING_SEVERITIES.includes(finding.severity))
        || (atCap && finding.severity === 'CRITICAL');
      finding.severity = keep ? reported.reduce(higher, finding.severity) : reported.at(-1);
    }
    if (typeof last.location === 'string') finding.location = last.location;
    if (accepted) {
      finding.disposition = 'resolved';
      resolved.push(finding.id);
    } else if (finding.disposition === 'left-open' && gen.mode === 'scoped' && !mustBeSingle && finding.severity !== 'CRITICAL'
      && references.every((r) => outsidePassages(r.location, r.scope))) {
      // Reported again, and every report places it outside what the refine
      // changed, in this critique's coordinates: it stays the owner's, or
      // every scoped critique would pull it back into refine. A report with no
      // location is not placed outside: the ledger's location is in the
      // coordinates of the text it was found in, which the refine may have
      // shifted. A target is not the owner's any more: the refine aimed at
      // it, so the critique judged it wherever it lies.
    } else if (unread && finding.disposition !== 'left-open') {
      // A resolution not taken leaves an open finding open and a resolved
      // one resolved.
    } else {
      finding.disposition = 'open';
    }
    finding.history.push({ generation: id, verdict: accepted ? 'resolved' : unread ? 'resolved-outside-passages' : 'unresolved' });
  };

  const targets = new Set(gen.targets);
  // K-4 (ADR-0073 Decision 5 item 1, amendment of 2026-12-13) — the active
  // refine-cap limits, judged before this close changes anything. Reported
  // with a `reopen` naming its id, as a CRITICAL, or flagged veto or
  // conflict, a limit opens (MAJOR at least, and no deferral of this close
  // takes it again; a reference that also says resolved does not resolve
  // it); a resolution the critique accepts resolves it; reported otherwise
  // (restated, at any severity or with a `defer`, or resolved outside a
  // scoped critique's passages) or not at all, it stays deferred at the
  // severity it was deferred with.
  const limits = new Map(next.findings.filter(activeLimit).map((f) => [f.id, structuredClone(f)]));
  const limitsReopened = [];
  const limitsResolved = [];
  const reopenedNow = new Set();
  // C4-F1 — at the cap a full critique resolves nothing the gate protects by
  // leaving it out: a CRITICAL, a finding flagged veto or conflict, or one
  // that recurred stays as it was (open, or left open) until a critique judges
  // it resolved, so the owner gate still sees it. Judged before this close
  // adds any verdict.
  const recurredPrior = atCap ? new Set(recurredFindings(next)) : new Set();
  const gated = (f) => (f.disposition === 'open' || f.disposition === 'left-open')
    && (f.severity === 'CRITICAL' || f.veto === true || f.conflict === true || recurredPrior.has(f.id));
  // `mustBeSingle` marks a target: one the refine aimed at, so the scoped
  // critique reads it whatever its place.
  for (const finding of next.findings) {
    const references = refs.get(finding.id);
    const limit = limits.get(finding.id);
    if (limit !== undefined) {
      const ref = { finding: finding.id, k_id: limit.known_limit.id, path: limit.known_limit.path, decision: limit.known_limit.decision };
      if (references === undefined) {
        finding.history.push({ generation: id, verdict: 'not-judged', limit: 'kept' });
        continue;
      }
      flag(finding, references);
      judge(finding, references, { mustBeSingle: false });
      const shown = references.some((r) => r.reopen !== undefined || r.severity === 'CRITICAL' || r.veto === true || r.conflict === true);
      const entry = finding.history.at(-1);
      if (shown) {
        // A resolution in the same close is not taken: the limit is open,
        // one disposition.
        if (resolved.includes(finding.id)) resolved.splice(resolved.indexOf(finding.id), 1);
        finding.disposition = 'open';
        if (SEVERITY_RANK[finding.severity] < SEVERITY_RANK.MAJOR) finding.severity = 'MAJOR';
        finding.history[finding.history.length - 1] = { generation: id, verdict: 'unresolved', limit: 'reopened' };
        // Open, it shows no deferral reason (#10).
        delete finding.defer_reason;
        delete finding.deferred_in;
        reopenedNow.add(finding.id);
        limitsReopened.push(ref);
      } else if (finding.disposition === 'resolved') {
        entry.limit = 'resolved';
        delete finding.defer_reason;
        delete finding.deferred_in;
        limitsResolved.push(ref);
      } else {
        // Restated, or a resolution not taken: the limit stands as written,
        // its severity the one the document's entry holds.
        finding.disposition = 'deferred';
        finding.severity = limit.severity;
        finding.defer_reason = limit.defer_reason;
        finding.deferred_in = limit.deferred_in;
        entry.limit = entry.verdict === 'resolved-outside-passages' ? 'kept' : 'restated';
      }
      continue;
    }
    if (references) {
      flag(finding, references);
      judge(finding, references, { mustBeSingle: targets.has(finding.id) });
    } else if (gen.mode === 'full' && atCap && gated(finding)) {
      finding.history.push({ generation: id, verdict: 'not-reported-protected' });
    } else if (gen.mode === 'full' && finding.disposition !== 'resolved' && finding.disposition !== 'deferred') {
      // A deferred finding a critique does not report stays the known limit
      // it was deferred as (C176): not reporting it is no evidence it is gone.
      finding.disposition = 'resolved';
      finding.history.push({ generation: id, verdict: 'not-reported' });
      resolved.push(finding.id);
    }
    // scoped or partial and unreferenced: a target is open (no verdict counts
    // unresolved), whatever it was before the refine aimed at it (left open,
    // or resolved by an earlier critique and edited again), and any other
    // finding stays as it was.
    // A partial critique's lens may not cover it, so there the omission is
    // noted as not judged: no judgment the recurring rule counts, and the
    // finding stays a target for the next partial critique.
    else if (references === undefined && targets.has(finding.id)) {
      finding.disposition = 'open';
      finding.history.push({ generation: id, verdict: gen.mode === 'partial' ? 'not-judged' : 'unresolved' });
    }
  }

  const added = [];
  const leftOpen = [];
  let n = 0;
  for (const f of input.findings) {
    if (f.id !== 'NEW') continue;
    n += 1;
    const fid = `G${id}-F${n}`;
    let disposition = 'open';
    if (gen.mode === 'scoped') {
      if (f.severity !== 'CRITICAL' && outsidePassages(f.location, f.scope)) disposition = 'left-open';
    }
    const finding = {
      id: fid,
      generation: id,
      severity: f.severity,
      location: typeof f.location === 'string' ? f.location : '',
      text: f.text.trim(),
      disposition,
      targeted_by: [],
      history: [],
    };
    flag(finding, [f]);
    next.findings.push(finding);
    byId.set(fid, finding);
    added.push(fid);
    if (disposition === 'left-open') leftOpen.push(fid);
    if (f.defer !== undefined) refs.set(fid, [f]);
  }

  // C176 — the deferrals this close asks for, judged after every other
  // disposition: recurring is computed first, with each candidate still open.
  // A deferred finding this close reports is judged again: a judgment that
  // kept it deferred (a resolution not taken) is no deferral, so it is open
  // until the pass below defers it again, which only an eligible report does.
  for (const [fid] of refs) {
    const finding = byId.get(fid);
    if (finding !== undefined && finding.disposition === 'deferred' && !limits.has(fid)) finding.disposition = 'open';
  }
  const recurringBefore = new Set(recurringFindings(next));
  // At the cap a recurred finding is never swept, left open or reported at a
  // lower severity included (recurredFindings).
  const recurredBefore = new Set(recurredFindings(next));
  const deferredNow = [];
  const refused = [];
  for (const [fid, references] of refs) {
    const asked = references.filter((r) => r.defer !== undefined);
    const finding = byId.get(fid);
    // A limit this close kept is the refine cap's, not this close's to defer;
    // one it reopened is not deferred again by it.
    if (limits.has(fid) && !reopenedNow.has(fid)) continue;
    if (reopenedNow.has(fid)) {
      if (asked.length > 0) refused.push({ id: fid, reason: 'reopened' });
      continue;
    }
    if (asked.length === 0) {
      if (finding !== undefined && finding.disposition !== 'deferred') {
        delete finding.defer_reason;
        delete finding.deferred_in;
        delete finding.deferred_at_cap;
      }
      continue;
    }
    if (finding === undefined || finding.disposition !== 'open') continue;
    const severities = new Set(references.map((r) => r.severity ?? finding.severity));
    let reason = null;
    // At the cap (ADR-0072 Decision 2, item 1) neither the round nor an
    // ambiguous judgment holds a MAJOR back: the sweep below defers it.
    if (round < DEFERRAL_ROUND && !atCap) reason = 'round';
    else if (finding.severity === 'CRITICAL') reason = 'critical';
    else if (finding.severity !== 'MAJOR') reason = 'not-major';
    else if (recurringBefore.has(fid)) reason = 'recurring';
    else if (finding.veto === true) reason = 'veto';
    else if (finding.conflict === true) reason = 'conflict';
    else if (!atCap && (asked.length !== references.length || references.some((r) => r.verdict === 'resolved') || severities.size > 1)) reason = 'ambiguous';
    if (reason !== null) {
      refused.push({ id: fid, reason });
      delete finding.defer_reason;
      delete finding.deferred_in;
      delete finding.deferred_at_cap;
      continue;
    }
    finding.disposition = 'deferred';
    finding.defer_reason = asked.at(-1).defer.trim();
    finding.deferred_in = id;
    deferredNow.push(fid);
  }

  // ADR-0072 Decision 2, item 1 — a critique at its cap (under an autopilot
  // run, the workflow's round count with the owner's grants: the caller
  // judges it) defers every MAJOR still open, whatever its path: one carried
  // from an earlier close that this one did not report, one judged
  // ambiguously, one left open outside a scoped critique's passages. Its
  // severity is kept, and its known limit is the deferral a reference asked
  // for, else one drawn from the finding. A CRITICAL, a recurring finding and
  // one flagged veto or conflict are never deferred: they stay open, and the
  // critique ends on the owner gate critique-cap.
  const deferredAtCap = [];
  if (atCap) {
    for (const finding of next.findings) {
      if (finding.disposition !== 'open' && finding.disposition !== 'left-open') continue;
      if (finding.severity !== 'MAJOR' || recurredBefore.has(finding.id) || finding.veto === true || finding.conflict === true || reopenedNow.has(finding.id)) continue;
      const asked = (refs.get(finding.id) ?? []).filter((r) => r.defer !== undefined).at(-1);
      finding.disposition = 'deferred';
      finding.defer_reason = asked !== undefined ? asked.defer.trim() : capLimit(finding);
      finding.deferred_in = id;
      if (!deferredNow.includes(finding.id)) deferredNow.push(finding.id);
    }
    // Every deferral this close made is one made at the cap. The ledger keeps
    // that fact on the finding (`deferred_at_cap`), so a critique run whose
    // outcome was never recorded (its peer failed after this close) still
    // reads it as deferred at the cap when a later close carries it.
    deferredAtCap.push(...deferredNow);
    for (const fid of deferredNow) byId.get(fid).deferred_at_cap = true;
  }
  const refusedNow = refused.filter((r) => !deferredAtCap.includes(r.id));

  gen.state = 'closed';
  gen.closed_at = now;
  const carry = next.findings.filter(isBlocking).map((f) => f.id);
  return {
    ledger: next,
    result: {
      generation: id,
      mode: gen.mode,
      reason: gen.reason,
      converged: carry.length === 0,
      carry,
      left_open: next.findings.filter((f) => f.disposition === 'left-open').map((f) => f.id),
      left_open_now: leftOpen.filter((fid) => byId.get(fid)?.disposition === 'left-open'),
      recurring: recurringFindings(next),
      resolved,
      new: added,
      round,
      deferred: next.findings.filter((f) => f.disposition === 'deferred').map((f) => f.id),
      deferred_now: deferredNow,
      deferral_refused: refusedNow,
      at_cap: atCap,
      deferred_at_cap: deferredAtCap,
      limits_reopened: limitsReopened,
      limits_resolved: limitsResolved,
    },
  };
}

// A known limit holds one line of at most 2000 characters (the critique
// outcome's rule, lib/critique-outcome.mjs).
const CAP_LIMIT_MAX = 2000;

/**
 * The known limit of a MAJOR the cap defers with no deferral asked for: the
 * finding's location and text on one line, control characters and runs of
 * blanks collapsed, cut to the outcome's 2000 characters.
 */
export function capLimit(finding) {
  const oneLine = (t) => String(t ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const where = oneLine(finding.location);
  const text = oneLine(finding.text) || `finding ${finding.id}`;
  const line = `Deferred at the critique cap: ${where === '' ? '' : `${where}: `}${text}`;
  return line.length <= CAP_LIMIT_MAX ? line : `${line.slice(0, CAP_LIMIT_MAX - 1)}…`;
}

/**
 * Record a refine attempt after the last closed critique: the findings it
 * targeted and the tree it left. One attempt per critique (`R<generation>`,
 * `R0` before any): a second record after the same critique adds its targets
 * and moves the tree. A target must name a ledger finding.
 */
export function recordRefine(ledger, { targets, treeAfter }, now) {
  const next = structuredClone(ledger);
  const ids = new Set(next.findings.map((f) => f.id));
  for (const t of targets) {
    if (typeof t !== 'string' || !ids.has(t)) throw new ReviewScopeError(`refine target ${JSON.stringify(t)} is not a finding in the review ledger`);
  }
  const last = closedGenerations(next).at(-1) ?? null;
  const after = last === null ? null : last.id;
  const attemptId = `R${after ?? 0}`;
  let attempt = next.refines.find((r) => r.attempt === attemptId);
  if (!attempt) {
    attempt = { attempt: attemptId, after_generation: after, targets: [], tree_after: null, recorded_at: null };
    next.refines.push(attempt);
  }
  for (const t of targets) if (!attempt.targets.includes(t)) attempt.targets.push(t);
  attempt.tree_after = treeAfter;
  attempt.recorded_at = now;
  for (const f of next.findings) {
    if (attempt.targets.includes(f.id) && !f.targeted_by.includes(attemptId)) f.targeted_by.push(attemptId);
  }
  return { ledger: next, attempt: { ...attempt, targets: [...attempt.targets] } };
}

/**
 * The refine attempt a record made now would extend (`R<generation>` of the
 * last closed critique, `R0` before any), and the targets it lists, as
 * recordRefine names them.
 */
export function refineTargets(ledger) {
  const last = closedGenerations(ledger).at(-1) ?? null;
  const attemptId = `R${last === null ? 0 : last.id}`;
  return { attempt: attemptId, targets: [...(ledger.refines.find((r) => r.attempt === attemptId)?.targets ?? [])] };
}

/**
 * ADR-0073 Decision 6 (implementation note of 2026-12-11) — withdraw the
 * targets a rolled-back batch added to refine attempt `attemptId`: each of
 * `ids` the attempt lists that it did not list before the batch began
 * (`before`), with the attempt taken off that finding's `targeted_by`, so a
 * rejected fix never makes its finding read as recurring. A target listed
 * before the batch stays: another change targeted it. Changes nothing a
 * second time.
 */
export function withdrawRefineTargets(ledger, { attemptId, ids, before }) {
  const next = structuredClone(ledger);
  const attempt = next.refines.find((r) => r.attempt === attemptId);
  if (!attempt) return { ledger: next, withdrawn: [] };
  const kept = new Set(before);
  const withdrawn = ids.filter((id) => attempt.targets.includes(id) && !kept.has(id));
  if (withdrawn.length === 0) return { ledger: next, withdrawn };
  attempt.targets = attempt.targets.filter((t) => !withdrawn.includes(t));
  for (const f of next.findings) {
    if (withdrawn.includes(f.id)) f.targeted_by = f.targeted_by.filter((a) => a !== attemptId);
  }
  return { ledger: next, withdrawn };
}

/** What the ledger says now, for refine's recurring check and the notes. */
export function reviewStatus(ledger) {
  const last = ledger.generations.at(-1) ?? null;
  const open = ledger.findings.filter(isBlocking);
  return {
    ledger_id: ledger.ledger_id,
    generations: ledger.generations.length,
    last: last === null ? null : { id: last.id, mode: last.mode, reason: last.reason, state: last.state, document: last.document },
    carry: open.map((f) => f.id),
    recurring: recurringFindings(ledger),
    left_open: ledger.findings.filter((f) => f.disposition === 'left-open').map((f) => f.id),
    deferred: ledger.findings.filter((f) => f.disposition === 'deferred').map((f) => f.id),
    round: nextRound(ledger),
    // An active refine-cap limit names its id, the one a `reopen` names
    // (C1-F11): never a former limit's, whose reason a critique copied.
    findings: ledger.findings.map((f) => ({
      id: f.id, severity: f.severity, location: f.location, text: f.text, disposition: f.disposition, targeted_by: f.targeted_by,
      ...(f.defer_reason === undefined ? {} : { defer_reason: f.defer_reason }),
      ...(activeLimit(f) ? { limit: f.known_limit.id } : {}),
      ...(f.veto === true ? { veto: true } : {}),
      ...(f.conflict === true ? { conflict: true } : {}),
    })),
  };
}
