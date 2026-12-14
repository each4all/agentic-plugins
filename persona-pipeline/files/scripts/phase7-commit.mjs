#!/usr/bin/env node
// scripts/phase7-commit.mjs
//
// A commit_surface capability module (ADR-0066 Decision 3): generated only
// into a persona that declares commit_surface on. The parent write-back
// (dispatch_target) is imported only when that capability is on, and command
// names come from the persona declaration.
//
// ADR-0028 §Layer-3 — engineer /engineer:start Phase 7 commit automation
// driver. Host-shared: commands/start.md Phase 7 (Claude) and
// core/skills/start/SKILL.md Phase 7 narration (Codex) both invoke this CLI.
//
// Two modes (per the in-loop agent flow — neither host has stdin
// pipelines to prompt the user from inside Node):
//
//   --mode plan
//     Read the workflow, compute the staging set (git_changes vs
//     commit_manifest), classify cross-package routes (P12 enum), and
//     suggest subjects. Emit a structured JSON plan on stdout. It commits
//     and stages nothing; its review comparison may fetch the landing
//     branch (its remote-tracking ref and FETCH_HEAD) and add unreachable
//     objects. The agent presents the plan to the user; the user
//     accepts / edits / cancels via the agent dialog.
//
//   --mode execute
//     Receive the user-approved subject(s), stage with explicit
//     pathspecs, commit, run post-commit gates (P11 / no-children /
//     clean-after-commit / P10 sync writebackParent), and finally
//     write set-terminal (P5 terminal-marker-last invariant). Any
//     failure surfaces a refine-fallback message to stderr with a
//     non-zero exit code; the workflow stays active (terminal_marker
//     unset) for the user to address via /engineer:refine.
//
//   --mode close  (ADR-0063, /engineer:commit)
//     The no-changes close: the last verb recorded next_step_kind done
//     and nothing was committed, so write close-complete + the terminal
//     marker and archive the workflow without a commit.
//
//   --mode autopilot  (ADR-0063, only under an autopilot run)
//     /engineer:commit's whole step, decided in code: plan, then recover,
//     close, stop at the staging-set owner gate, or commit with the
//     subjects the commit worker wrote to files, each checked against the
//     change it heads (ADR-0028 §P6, note of 2026-11-04).
//
// /engineer:commit (ADR-0063) drives these modes for verb-chain
// workflows; /engineer:start keeps its own Phase 7.
//
// Never throws past main(); every error path returns an exit code +
// stderr message. P14 — PR2 itself is hand-landed; the first observed
// invocation of this driver is the next /engineer:start after PR2
// merges.

import { absorbOutputErrors, exitAfterFlush, isCliEntry } from './lib/cli-entry.mjs';
import { runInCommandDirectory } from './lib/state-root.mjs';
import { capabilityOn, commandPrefix, personaOrRefuse } from './lib/persona.mjs';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  CONVENTIONAL_COMMIT_RE,
  parseCommitSubject,
  readPackageMap,
  detectCrossPackageRoutes,
  classifyMixedCase,
  assertSafePath,
} from './validate-commit.mjs';
import {
  parseWorkflowFile,
  noPendingEnsembleCheck,
  noActiveChildrenCheck,
  setTerminal,
  setParentWritebackMarker,
  clearParentWritebackMarker,
  archiveWorkflow,
  autopilotMode as autopilotActivation,
  appendPhase,
  beginCommit,
  BASIS_MOVED_EXIT,
  BasisMovedError,
  assertFirstWriteBasis,
  cliFirstWriteBasis,
  commitProjection,
  endChildOperation,
  manifestPathsOf,
  readTextArgumentFile,
  recordCommittedComparison,
  reviewBindingCheck,
  reviewBindingHoldText,
  reviewGateCheck,
  reviewHoldText,
  readCritiqueOutcome,
  refineCommitAdmission,
  RefineHeldError,
} from './state.mjs';
import { CODE_LIMITS_KEY, REFINE_LIMITS_HEADING, activeCodeLimits, codeLimitLines, decodeCodeLimits } from './lib/code-limits.mjs';
import { parseCommonMark } from './lib/known-limits.mjs';

const execFileAsync = promisify(execFile);

// =============================================================================
// Constants
// =============================================================================

const WORKFLOW_STORAGE_PREFIX = '.agentic-plugins/state/';

// P9 — trailer allowlist (case-insensitive). Lines beginning with these
// are stripped from sources 1 and 3 of body composition so accidental
// `BREAKING CHANGE:` propagation does not route to every package
// release-please tracks (ADR-0016 §28b5eb8 incident).
//
// PR4 review F2 (Phase 5 Angle E): `Workflow-ID` is included so a prior
// commit's Workflow-ID trailer, if it ever rides into
// `original_request` or `ensemble_results.summary` (e.g. user pastes a
// previous commit message into the feature description), does not
// propagate into the new commit body. composeBody re-appends a fresh
// Workflow-ID for THIS workflow AFTER stripTrailers runs — see the
// `parts.push(\`${WORKFLOW_ID_TRAILER_PREFIX} ${workflowId}\`)` block
// below — so the only Workflow-ID that survives is the current one.
// This closes the A2 false-positive recovery vector where a stale
// trailer would cause probeLandedRecovery to match an old workflow.
//
// `Release-As` (and its spaced spelling) is release-please's version
// override footer: a body line of that shape would set the version of every
// package the commit routes to, so it is stripped from composed sources and
// refused in a body the worker wrote, as the breaking-change footer is.
const TRAILER_RE =
  /^(BREAKING CHANGE|BREAKING-CHANGE|Release-As|Release As|Co-Authored-By|Closes|Fixes|Refs|Workflow-ID):/i;
// The footers of TRAILER_RE that release-please routes (a breaking change, a
// version override): stripped from composed sources however indented.
const ROUTED_FOOTER_RE = /^(BREAKING[ -]CHANGE|Release[ -]As):/i;

// P12 — classifyMixedCase enum surface. Any consumer switch that does
// not match every value is a programmer error; default-throws inside
// the exhaustive helper below.
const VALID_CLASSIFICATIONS = new Set([
  'single-package',
  'single-package-with-docs',
  'multi-package',
  'multi-package-with-docs',
  'docs-only',
  'empty',
]);

// =============================================================================
// CLI flag parser — supports repeatable --subject-pkg + boolean flags
// =============================================================================

// ADR-0028 PR4 A4 — `include-extra` is repeatable so the user can opt
// specific entries from the plan-mode extras list back into the
// execute-mode staging set without the all-or-nothing
// `--accept-current-tree` bypass. `subject-pkg-file` is repeatable as
// `subject-pkg` is (ADR-0059 amendment (j)), and `body-pkg-file` as it is.
const REPEATABLE_FLAGS = new Set(['subject-pkg', 'subject-pkg-file', 'body-pkg-file', 'include-extra']);
const BOOLEAN_FLAGS = new Set([
  'accept-current-tree',
  'non-interactive',
  'confirm-non-interactive',
  'strict-cc',
  'lenient-cc',
  // ADR-0063 — take each commit's subject from inferSubject, the function
  // plan mode suggests with, so no subject text passes through a shell.
  'suggested-subjects',
  // W8 stage (b) — every commit made takes a body file: the runbook that
  // writes the bodies passes it, so an older runbook, which passes no body,
  // still commits with the composed one.
  'require-body',
  'help',
]);

const BASIS_FLAGS = ['expect-revision', 'expect-digest', 'expect-projection'];

export function parseFlags(argv) {
  const out = { 'subject-pkg': [], 'subject-pkg-file': [], 'body-pkg-file': [], 'include-extra': [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${a}`);
    }
    const name = a.slice(2);
    if (BOOLEAN_FLAGS.has(name)) {
      const next = argv[i + 1];
      if (next === 'true' || next === 'false') {
        out[name] = next === 'true';
        i += 1;
      } else {
        out[name] = true;
      }
      continue;
    }
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`Missing value for flag --${name}`);
    }
    if (REPEATABLE_FLAGS.has(name)) {
      out[name].push(val);
    } else {
      // Given twice, the first subject or body file would go unread: refused.
      if ((name === 'subject-file' || name === 'body-file') && name in out) throw new Error(`--${name} is given more than once`);
      // ADR-0074 Decision 5, item 2 (C1): the basis a first write compares,
      // each half given once (the last value would otherwise win unseen).
      if (BASIS_FLAGS.includes(name) && name in out) throw new Error(`--${name} is given more than once`);
      out[name] = val;
    }
    i += 1;
  }
  return out;
}

/**
 * ADR-0059 amendment (j) — a subject the agent edited reaches the driver as a
 * file it wrote with its file-writing tool, never as shell source:
 * `--subject-file <path>` for a single commit, a repeated
 * `--subject-pkg-file <package>=<path>` for a split. Each file is read when
 * the driver starts, before any mode runs, so a bad one refuses before
 * anything is written (the recovery path's beginCommit included): one line,
 * one trailing newline removed. The values then stand in for `--subject` and
 * `--subject-pkg` and meet every rule those do; passing a file and the inline
 * form for the same commit is refused. This parser takes each value as the
 * next argument, so a `--subject…=` spelling, which it would keep as an
 * unknown flag, is refused rather than ignored.
 */
export function resolveSubjectFiles(flags) {
  const glued = Object.keys(flags).find((key) => /^subject(-file|-pkg|-pkg-file)?=/.test(key));
  if (glued !== undefined) {
    throw new Error(`--${glued.slice(0, glued.indexOf('='))} takes its value as the next argument, not after '='`);
  }
  const out = { ...flags, 'subject-pkg': [...flags['subject-pkg']] };
  delete out['subject-file'];
  delete out['subject-pkg-file'];
  if ('subject-file' in flags) {
    if (typeof flags.subject === 'string') throw new Error('pass --subject or --subject-file, not both');
    out.subject = readTextArgumentFile(flags['subject-file'], '--subject-file');
    assertSingleLineSubject(out.subject, '--subject-file');
  }
  const seen = new Set(flags['subject-pkg'].map((raw) => raw.slice(0, raw.indexOf('='))));
  for (const raw of flags['subject-pkg-file']) {
    const eq = raw.indexOf('=');
    if (eq <= 0) {
      throw new Error(`--subject-pkg-file expects '<pkg>=<path>' (got ${JSON.stringify(raw)})`);
    }
    const pkg = raw.slice(0, eq);
    if (seen.has(pkg)) {
      throw new Error(`commit '${pkg}' has more than one subject: pass one --subject-pkg or --subject-pkg-file for it`);
    }
    seen.add(pkg);
    const subject = readTextArgumentFile(raw.slice(eq + 1), `--subject-pkg-file ${pkg}`);
    assertSingleLineSubject(subject, `--subject-pkg-file ${pkg}`);
    out['subject-pkg'].push(`${pkg}=${subject}`);
  }
  return out;
}

// =============================================================================
// Commit bodies the worker wrote (W8, ADR-0028 §P1 note of 2026-11-11)
// =============================================================================

// The bodies read from `--body-file` / `--body-pkg-file`, kept under a symbol
// so no `--<flag>` the parser keeps can stand in for them; `{ ...flags }`
// copies it.
export const BODIES = Symbol('phase7-bodies');

// A body line that would be read as a trailer, or as a conventional headline
// release-please parses as its own entry (AGENTS.md § Release process), is
// refused, never stripped: the worker rewrites it. A known type (those
// CONVENTIONAL_COMMIT_RE knows and those release-please also parses) with or
// without a space after the colon; any word with the breaking `!`, which the
// parser takes whatever the type. Prose such as `Note: …` stays allowed.
const HEADLINE_LINE_RE = /^(?:(?:feat|fix|docs|ci|refactor|chore|test|perf|build|style|revert|deps)(?:\([^)]*\))?!?:|[A-Za-z][\w-]*(?:\([^)]*\))?!:)/i;
const BODY_MAX_CHARS = 4000;

/**
 * The body as git will hold it: a leading BOM removed, CRLF and CR read as
 * LF, and the blanks at both ends trimmed as commitStaged trims a body. The
 * rules below are checked on this text, so what they pass is what lands.
 */
export function normalizeBodyText(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/^\s+|\s+$/g, '');
}

const collapse = (text) => text.replace(/\s+/g, ' ').trim();

/**
 * The problems of a commit body the worker wrote, as sentences; none when it
 * may be committed. `subject` (the commit's subject) and `originalRequest`
 * (the workflow's topic, passed under autopilot only) add the rules that need
 * them; without them only the body's own rules apply.
 */
export function checkBodyText({ body, subject = null, originalRequest = null }) {
  const text = normalizeBodyText(body);
  if (text.length === 0) return ['it is blank'];
  const problems = [];
  if (text.includes('\0')) problems.push('it holds a NUL byte');
  if (text.length > BODY_MAX_CHARS) problems.push(`it is ${text.length} characters long, over the cap of ${BODY_MAX_CHARS}`);
  text.split('\n').forEach((line, i) => {
    const bare = line.replace(/^\s+/, '');
    if (TRAILER_RE.test(bare)) {
      problems.push(`line ${i + 1} is trailer-shaped (${JSON.stringify(bare.slice(0, 60))}); the driver writes the commit's trailers itself`);
    } else if (HEADLINE_LINE_RE.test(bare)) {
      problems.push(`line ${i + 1} is a conventional headline (${JSON.stringify(bare.slice(0, 60))}), which release-please would read as a changelog entry of its own`);
    }
  });
  if (typeof subject === 'string' && subject.trim().length > 0 && text.split('\n')[0].trim() === subject.trim()) {
    problems.push('its first line repeats the subject');
  }
  if (typeof originalRequest === 'string') {
    const request = collapse(stripTrailers(originalRequest));
    const mine = collapse(text);
    if (request.length > 0 && (mine === request || request.startsWith(mine))) {
      problems.push('it is the workflow\'s topic copied (or cut short), which says what was asked rather than what the change does');
    }
  }
  return problems;
}

/**
 * `--body-file <path>` for a single commit, a repeated
 * `--body-pkg-file <package>=<path>` for a split (`docs` for a docs-only
 * commit), read when the driver starts, before any mode runs, as the subject
 * files are: a file it cannot read, or a body that fails a rule needing no
 * commit (blank, NUL, the cap, a trailer- or headline-shaped line), refuses
 * before anything is written. The rules that need the commit (its subject,
 * the topic, the commit the package names) are executeMode's. The bodies are
 * returned under BODIES: `{ single, byPackage }`.
 */
export function resolveBodyFiles(flags) {
  const glued = Object.keys(flags).find((key) => /^body(-file|-pkg-file)=/.test(key));
  if (glued !== undefined) {
    throw new Error(`--${glued.slice(0, glued.indexOf('='))} takes its value as the next argument, not after '='`);
  }
  const out = { ...flags };
  delete out['body-file'];
  delete out['body-pkg-file'];
  const read = (path, label) => {
    const body = normalizeBodyText(readTextArgumentFile(path, label));
    const problems = checkBodyText({ body });
    if (problems.length > 0) throw new Error(`${label}: the body is refused: ${problems.join('; ')}`);
    return body;
  };
  const bodies = { single: null, byPackage: new Map() };
  if ('body-file' in flags) bodies.single = read(flags['body-file'], '--body-file');
  for (const raw of flags['body-pkg-file'] ?? []) {
    const eq = raw.indexOf('=');
    if (eq <= 0) throw new Error(`--body-pkg-file expects '<pkg>=<path>' (got ${JSON.stringify(raw)})`);
    const pkg = raw.slice(0, eq);
    if (bodies.byPackage.has(pkg)) throw new Error(`commit '${pkg}' has more than one body: pass one --body-pkg-file for it`);
    bodies.byPackage.set(pkg, read(raw.slice(eq + 1), `--body-pkg-file ${pkg}`));
  }
  out[BODIES] = bodies;
  return out;
}

const commitKey = (commit) => (commit.package === null ? 'docs' : commit.package);

/**
 * The body each commit of `shape` takes from `bodies` (null: the composed
 * body), or the problems that refuse them. A single commit takes
 * `--body-file`, a split one `--body-pkg-file` per commit. A package key with
 * no commit in the shape is refused, unless `landedKeys` (the keys this
 * workflow's commits that already landed route to) names it: after a partial
 * split its body is ignored, with a note, since a landed commit is never
 * rewritten.
 */
export function pickBodiesForShape({ shape, bodies, landedKeys = () => new Set() }) {
  const none = { bodies: shape.commits.map(() => null), problems: [], notes: [] };
  if (!bodies || (bodies.single === null && bodies.byPackage.size === 0)) return none;
  const problems = [];
  const notes = [];
  const keys = shape.commits.map(commitKey);
  const out = shape.commits.map(() => null);
  if (shape.requiresSplit) {
    if (bodies.single !== null) problems.push('--body-file is for a single commit; this staging set splits, so pass --body-pkg-file <pkg>=<file> per commit');
  } else if (bodies.single !== null) {
    out[0] = bodies.single;
  }
  let landed = null;
  for (const [pkg, body] of bodies.byPackage) {
    const at = keys.indexOf(pkg);
    if (at >= 0 && shape.requiresSplit) {
      out[at] = body;
    } else if (at >= 0) {
      problems.push(`--body-pkg-file ${pkg} names the single commit of this staging set: pass its body with --body-file`);
    } else if ((landed ??= landedKeys()).has(pkg)) {
      notes.push(`the body for '${pkg}' is not used: its commit already landed, and a landed commit is never rewritten`);
    } else {
      problems.push(`--body-pkg-file ${pkg} names no commit of this staging set (its commits: ${keys.join(', ')})`);
    }
  }
  return { bodies: out, problems, notes };
}

// =============================================================================
// Git probe helpers
// =============================================================================

function gitSync(repoRoot, args, { allowFailure = false, input = null } = {}) {
  try {
    return execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      ...(input === null ? { stdio: ['ignore', 'pipe', 'pipe'] } : { input, stdio: ['pipe', 'pipe', 'pipe'] }),
    }).replace(/\n$/, '');
  } catch (err) {
    if (allowFailure) return null;
    const stderr = err && err.stderr ? String(err.stderr).trim() : '';
    throw new Error(
      `git ${args.join(' ')} failed: ${err.message}${stderr ? `\n${stderr}` : ''}`,
    );
  }
}

// A NUL-delimited path list (`-z`): a path git would otherwise quote (a space,
// a non-ASCII byte) comes back as written, so it compares equal to the
// manifest's. Never trimmed: a path may begin or end with a blank.
function splitZ(raw) {
  return (raw ?? '').split('\0').filter((p) => p.length > 0);
}

// C84/C90 — every path the index changes against HEAD. `--no-renames`
// whatever diff.renames says: a rename is its two endpoints, a deletion and an
// addition, so the old path is listed, routed and guarded like any other.
// `--ignore-submodules=none` whatever diff.ignoreSubmodules or a
// submodule's `ignore` (in .gitmodules or .git/config) says: under `all` a
// staged gitlink is left out, and would ride into a commit unguarded. The
// index holds no submodule dirt, so `none` shows nothing but gitlinks here.
// Probes of the working tree read submodules differently (SUBMODULE_MOVES).
// Throws when git fails: the staging guard cannot be proven from no output.
function listStaged(repoRoot, { deletionsOnly = false } = {}) {
  return splitZ(gitSync(repoRoot, [
    'diff', '--cached', '--name-only', '--no-renames', '--ignore-submodules=none', '-z',
    ...(deletionsOnly ? ['--diff-filter=D'] : []),
  ]));
}

// A submodule's own dirt (edits and untracked files inside it) is work the
// superproject cannot commit, and a user's ignore setting may hide it; a
// gitlink move is what the superproject commits, and no setting may hide it.
// So a probe that reads the working tree asks git twice, as configured and
// with these flags (every move, no dirt), and takes the union: under `all`
// the second adds the moves, under `dirty` or `untracked` it adds nothing, and
// with no setting the first already shows both. `=none` alone would count the
// dirt a user set `dirty` to hide; `=dirty` alone would hide the dirt of a
// user who set nothing, and a working tree left with it would read as clean.
const SUBMODULE_MOVES = ['--ignore-submodules=dirty'];

function notWorkflowStorage(p) {
  return !p.startsWith(WORKFLOW_STORAGE_PREFIX);
}

// sha256 of empty input: the status digest a verb's Phase 0 records when the
// workflow began on a clean tree (git status printed nothing).
const EMPTY_STATUS_DIGEST = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/**
 * ADR-0063 — every path `git status` reports (index against HEAD, working
 * tree against the index, untracked files), outside workflow storage. Unlike
 * computeGitChanges it sees a staged change the working tree has reverted,
 * and it throws when git fails: a clean tree has to be proven, not inferred
 * from empty output. `--untracked-files=normal` as everywhere else (the
 * drift-digest rule): an untracked directory is one entry, so a state home
 * that is not gitignored reads as not clean, which is the safe side. A moved
 * submodule counts whatever the user's ignore setting (statusRecords).
 */
function listStatusPaths(repoRoot) {
  const paths = statusRecords(repoRoot).flatMap(([entry, source]) => (source === undefined ? [entry.slice(3)] : [entry.slice(3), source]));
  return [...new Set(paths)].filter(notWorkflowStorage);
}

// `git status --porcelain=v1 -z` as records, as configured and with
// SUBMODULE_MOVES, one record per path (the configured one first). A rename
// or copy entry is followed by its source path, which belongs to the record:
// a rename into workflow storage is a deletion outside it. Throws when either
// read fails: half of the union is not a clean tree.
function statusRecords(repoRoot) {
  const byPath = new Map();
  for (const extra of [[], SUBMODULE_MOVES]) {
    const raw = gitSync(repoRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=normal', ...extra]);
    const parts = raw.split('\0');
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      if (entry.length < 4) continue;
      const record = [entry];
      if (entry[0] === 'R' || entry[0] === 'C') {
        i += 1;
        if (typeof parts[i] === 'string' && parts[i].length > 0) record.push(parts[i]);
      }
      if (!byPath.has(entry.slice(3))) byPath.set(entry.slice(3), record);
    }
  }
  return [...byPath.values()];
}

// =============================================================================
// Body composition (P1 + P9 trailer strip)
// =============================================================================

export function stripTrailers(text) {
  if (typeof text !== 'string' || text.length === 0) return '';
  return text
    .split('\n')
    // The footers release-please routes are dropped indented too: the final
    // trim, or a parser that reads an indented footer, would otherwise let one
    // through. Other keys are dropped only unindented, so an indented example
    // (`  refs: []` in a fenced block) stays.
    .filter((line) => !TRAILER_RE.test(line) && !ROUTED_FOOTER_RE.test(line.replace(/^\s+/, '')))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ADR-0028 PR4 A2 — `Workflow-ID:` is the stable trailer that the
// idempotent-recovery fast-path uses to identify commits that already
// landed for THIS workflow. `git log $baseline..HEAD --grep "Workflow-ID:
// $id"` returns the exact set of commits to inspect before reaching the
// post-commit gates. Older commits (PR3 and earlier) do not carry the
// trailer, so A2 fast-path is a going-forward capability — workflows
// bootstrapped pre-PR4 fall back to the existing no-changes error.
const WORKFLOW_ID_TRAILER_PREFIX = 'Workflow-ID:';

// ADR-0072 Decision 2, item 3 — the known limits a critique deferred at its
// cap travel with the change: every commit of the workflow (each commit of a
// split included) lists them, one finding per line, under this heading. The
// heading and the line shape are the landing pull request body's
// (orchestrator lib/land-prepare-plan.mjs DEFERRED_LIMITS_HEADING and
// deferredLimitsLines), so a single-commit pull request that takes the commit
// body as its own keeps the section once. Neither line is trailer- or
// headline-shaped (checkBodyText).
export const DEFERRED_LIMITS_HEADING = 'Known limits deferred at the critique cap (ADR-0072):';
const LIMIT_LINE_RE = /^- [A-Za-z0-9._:-]{1,80} \((?:CRITICAL|MAJOR|MINOR|SUGGESTION)\): \S/;

/**
 * The findings deferred at the critique cap, from the workflow's durable
 * critique outcome (lib/critique-outcome.mjs), never from a note: each
 * deferred finding whose `deferred_at_cap` is true, in the record's order, as
 * `{ id, severity, limit }`. `read` is the outcome reader's reply
 * (state.mjs readCritiqueOutcome). An empty list when the record lists none;
 * null when the record is not the latest critique's current one, so nothing
 * is listed: none, a later version or an unreadable one, a status other than
 * `recorded` (it carries an earlier record's list forward), or a record a
 * retry registered since superseded, the reader's own current-record rule
 * (currentCritiqueOutcome, C1-F2).
 */
export function deferredAtCapLimits(read) {
  if (read === null || typeof read !== 'object' || read.state !== 'ok' || read.current !== true) return null;
  const doc = read.outcome;
  if (doc === null || typeof doc !== 'object' || doc.status !== 'recorded' || !Array.isArray(doc.deferred)) return null;
  return doc.deferred.filter((d) => d.deferred_at_cap === true).map((d) => ({ id: d.id, severity: d.severity, limit: d.limit }));
}

/**
 * `text` with the deferred-at-cap section reconciled to `limits`, once: every
 * section already in it (its heading line and the finding lines after it,
 * the blank lines between them) removed, and the current one appended after a
 * blank line, none for an empty list. A worker's body that already wrote the
 * section, or a rerun, gets one section, never two.
 */
// The body without the section `heading` opens (the heading, then its limit
// lines and blank lines). A heading inside a code block of the worker's body
// is the body's own text, never a generated section, and stays (ADR-0073,
// implementation note of 2026-12-13). The code blocks are what the CommonMark
// reference parser reads (lib/known-limits.mjs parseCommonMark): fenced ones,
// nested in a list item or a quote included, and indented ones. An inline
// span of three backticks is none, and a fence never closed protects
// nothing: CommonMark runs it to the end of its container, which would keep a
// stale section after it beside the new one.
function fencedLines(lines) {
  const fenced = new Set();
  const walker = parseCommonMark(lines.join('\n')).walker();
  for (let ev = walker.next(); ev !== null; ev = walker.next()) {
    const node = ev.node;
    if (!ev.entering || node.type !== 'code_block' || node.sourcepos === null) continue;
    const [[from], [to]] = node.sourcepos;
    // A fence is closed when the parser's content stops a line short of the
    // block's end, which is then its closing fence: the parser alone decides
    // both ends (a line indented four blanks never closes one).
    if (node._isFenced && (node.literal ?? '').split('\n').length - 1 !== to - from - 1) continue;
    for (let k = from - 1; k <= to - 1; k += 1) fenced.add(k);
  }
  return fenced;
}
function withoutGeneratedSection(text, heading) {
  const lines = normalizeBodyText(text).split('\n');
  const fenced = fencedLines(lines);
  const kept = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (fenced.has(i) || lines[i].trim() !== heading) {
      kept.push(lines[i]);
      continue;
    }
    let j = i + 1;
    while (j < lines.length && !fenced.has(j) && (lines[j].trim() === '' || LIMIT_LINE_RE.test(lines[j].trim()))) j += 1;
    i = j - 1;
  }
  return normalizeBodyText(kept.join('\n').replace(/\n{3,}/g, '\n\n'));
}

export function withDeferredLimitsSection(text, limits) {
  const base = withoutGeneratedSection(text, DEFERRED_LIMITS_HEADING);
  if (!Array.isArray(limits) || limits.length === 0) return base;
  const section = [DEFERRED_LIMITS_HEADING, ...limits.map((d) => `- ${d.id} (${d.severity}): ${d.limit}`)].join('\n');
  return base === '' ? section : `${base}\n\n${section}`;
}

// ADR-0073 Decision 5, item 2 (implementation note of 2026-12-13) — the
// limits a refine run left (lib/code-limits.mjs), one line per entry under
// their own heading, after the critique cap's section and before the
// trailer: the two sources are never merged by finding id, which repeats
// across critiques. Whole entries, never shortened: the record is bounded
// instead. Reconciled once, as the critique cap's section is.
export function withRefineLimitsSection(text, entries) {
  const base = withoutGeneratedSection(text, REFINE_LIMITS_HEADING);
  if (!Array.isArray(entries) || entries.length === 0) return base;
  const section = [REFINE_LIMITS_HEADING, ...codeLimitLines(entries)].join('\n');
  return base === '' ? section : `${base}\n\n${section}`;
}

/**
 * The refine limits to list, from the workflow's code limits record: its
 * entries, [] with none, null when it cannot be read (the commit's admission
 * refuses that before any write; refineCommitAdmission).
 */
export function refineLimitsOf(frontmatter) {
  return activeCodeLimits(decodeCodeLimits(frontmatter?.[CODE_LIMITS_KEY]));
}

export function composeBody({ originalRequest, diffStat, ensembleSummary, workflowId, intendedBody = null, deferredLimits = null, refineLimits = null }) {
  const parts = [];
  // W8 (ADR-0028 §P1 note of 2026-11-11) — a body the worker wrote stands in
  // for the topic, the diff stat and the summary; the Workflow-ID trailer is
  // still the driver's, appended last below. It is checked again here, so no
  // caller can carry a trailer- or headline-shaped line past this function.
  // ADR-0072 Decision 2, item 3 — the deferred-at-cap list is the driver's
  // too, from the durable record: it follows the worker's body, once.
  if (typeof intendedBody === 'string' && normalizeBodyText(intendedBody).length > 0) {
    const problems = checkBodyText({ body: intendedBody });
    if (problems.length > 0) throw new Error(`composeBody: the intended body is refused: ${problems.join('; ')}`);
    parts.push(withRefineLimitsSection(withDeferredLimitsSection(intendedBody, deferredLimits), refineLimits));
    if (typeof workflowId === 'string' && workflowId.length > 0) parts.push(`${WORKFLOW_ID_TRAILER_PREFIX} ${workflowId}`);
    return parts.join('\n\n');
  }
  const cleanedRequest = stripTrailers(originalRequest ?? '');
  if (cleanedRequest.length > 0) parts.push(cleanedRequest);
  if (typeof diffStat === 'string' && diffStat.length > 0) {
    // Truncate diff stat to 20 lines per ADR §P1.
    const lines = diffStat.split('\n').filter((l) => l.length > 0);
    const truncated = lines.slice(0, 20).join('\n');
    parts.push('```\n' + truncated + '\n```');
  }
  const cleanedSummary = stripTrailers(ensembleSummary ?? '');
  if (cleanedSummary.length > 0 && cleanedSummary.length < 200) {
    parts.push(cleanedSummary);
  }
  if (Array.isArray(deferredLimits) && deferredLimits.length > 0) {
    parts.push(withDeferredLimitsSection('', deferredLimits));
  }
  if (Array.isArray(refineLimits) && refineLimits.length > 0) {
    parts.push(withRefineLimitsSection('', refineLimits));
  }
  // PR4 A2 — append the Workflow-ID trailer as the LAST block. Trailer
  // shape (`Key: value`) keeps it harmless to readers that ignore
  // unknown trailers and easy to grep for with `git log --grep`.
  if (typeof workflowId === 'string' && workflowId.length > 0) {
    parts.push(`${WORKFLOW_ID_TRAILER_PREFIX} ${workflowId}`);
  }
  return parts.join('\n\n');
}

/**
 * ADR-0028 PR4 A2 — Pure decision: given the workflow's baseline head,
 * the workflow id, the manifest paths, and parsed `git log` output
 * (rev list + per-rev touched-paths map), determine whether the
 * workflow's commit set has ALREADY landed on the current branch.
 *
 * The check is a conjunction:
 *   1. At least one commit in baseline..HEAD carries the
 *      `Workflow-ID: <id>` trailer (the going-forward marker).
 *   2. The union of touched-paths across those marked commits covers
 *      every entry in commit_manifest (so the recovery fast-path
 *      does not fire when only a partial subset landed).
 *
 * Pure / testable: the caller (idempotentRecoveryCheck) shells out to
 * git and feeds this function strings. A nullish or empty baselineHead
 * disables the check (returns {landed: false} — the fast-path is a
 * recovery aid, not a correctness gate, so missing baseline data
 * should fail open).
 *
 * @param {object}   args
 * @param {string}   args.workflowId
 * @param {string[]} args.manifestPaths   — manifest entries' paths (deduped)
 * @param {object[]} args.markedCommits   — [{sha, touched: string[]}]
 * @returns {{ landed: boolean, coveredBy: string[], missingManifest: string[] }}
 */
export function evaluateLandedRecovery({ workflowId, manifestPaths, markedCommits }) {
  if (typeof workflowId !== 'string' || workflowId.length === 0) {
    return { landed: false, coveredBy: [], missingManifest: manifestPaths };
  }
  if (!Array.isArray(markedCommits) || markedCommits.length === 0) {
    return { landed: false, coveredBy: [], missingManifest: manifestPaths };
  }
  const touchedUnion = new Set();
  const coveredBy = [];
  for (const commit of markedCommits) {
    if (!commit || typeof commit.sha !== 'string') continue;
    coveredBy.push(commit.sha);
    for (const p of (commit.touched ?? [])) touchedUnion.add(p);
  }
  const missingManifest = manifestPaths.filter((p) => !touchedUnion.has(p));
  return {
    landed: missingManifest.length === 0,
    coveredBy,
    missingManifest,
  };
}

// =============================================================================
// Subject inference (P6)
// =============================================================================

function suggestType(frontmatter) {
  // verb + profile → conventional-commit type. Engineering rules of
  // thumb that match the existing repo's commit history.
  if (frontmatter.verb === 'refine') return 'fix';
  if (frontmatter.verb === 'compose' && frontmatter.profile === 'code') return 'feat';
  if (frontmatter.verb === 'compose' && frontmatter.profile === 'plan') return 'docs';
  if (frontmatter.verb === 'critique') return 'chore';
  return 'chore';
}

/**
 * Convert a release-please package key to a conventional-commit scope.
 *
 * Default: lastSegment heuristic ('plugins/engineer' → 'engineer',
 * 'companions' → 'companions') — matches the dominant convention in
 * the existing repo (e.g. `feat(engineer): ...` on commit 80b6770).
 *
 * Disambiguation (Phase 5 M1 — `packages/companions` vs root
 * `companions` both produce 'companions'): when a second packageKey
 * in `packageMap` shares the lastSegment, the `plugins/<name>` form
 * uses the slash-disambiguating scope `plugin/<name>` (matches commit
 * 91d1de9 `feat(plugin/engineer): ...`), and the root form keeps the
 * bare lastSegment. With no packageMap supplied the helper degrades
 * to the lastSegment heuristic — safe for callers that have not yet
 * adopted the disambiguation path.
 */
function lastSegment(packageKey) {
  const slash = packageKey.lastIndexOf('/');
  return slash === -1 ? packageKey : packageKey.slice(slash + 1);
}

export function packageScope(packageKey, packageMap = null) {
  if (!packageKey) return null;
  const seg = lastSegment(packageKey);
  if (!Array.isArray(packageMap) || packageMap.length === 0) {
    return seg;
  }
  const collides = packageMap.some(
    (k) => k !== packageKey && lastSegment(k) === seg,
  );
  if (!collides) return seg;
  // Disambiguate: 'plugins/<name>' adopts the slash-form scope
  // 'plugin/<name>' (matches the explicit-prefix convention used on
  // 91d1de9); non-plugins keys keep the bare lastSegment, leaving the
  // explicit form to the plugins/* variant.
  if (packageKey.startsWith('plugins/')) {
    return `plugin/${seg}`;
  }
  return seg;
}

function trimSubjectDescription(text) {
  if (!text) return 'work in progress';
  // Single line only; subject is the first line of the user's
  // original request. Cap to 60 chars so the suggested subject does
  // not overshoot conventional 72-char limits when combined with
  // type / scope.
  const firstLine = text.replace(/\r?\n.*$/s, '').trim();
  if (firstLine.length === 0) return 'work in progress';
  return firstLine.length > 60 ? `${firstLine.slice(0, 57)}...` : firstLine;
}

// The topic cut short, as trimSubjectDescription makes it, when the cut
// happened; null when the request's first line fits whole. Under autopilot a
// subject whose description is this is refused: it says what was asked, cut
// mid-word, not what the change does.
function truncatedTopic(frontmatter) {
  const text = frontmatter && frontmatter.original_request;
  if (typeof text !== 'string') return null;
  const firstLine = text.replace(/\r?\n.*$/s, '').trim();
  return firstLine.length > 60 ? trimSubjectDescription(text) : null;
}

export function inferSubject({ packageKey, frontmatter, packageMap = null, files = null }) {
  const type = suggestType(frontmatter);
  const scope = packageScope(packageKey, packageMap);
  const desc = trimSubjectDescription(frontmatter.original_request);
  const subject = scope ? `${type}(${scope}): ${desc}` : `${type}: ${desc}`;
  // The verb only proposes the type; the change decides which types it may
  // take (subjectRule). With no package map nothing is checked.
  const rule = subjectRule({ packageKey, files, packageMap });
  return rule === null ? subject : checkSubjectRule({ subject, rule }).corrected;
}

// =============================================================================
// Subject type and scope against the change (ADR-0028 §P6, note of 2026-11-04)
// =============================================================================
//
// The verb and profile say nothing about what a commit touches: a critique
// that ends in a code change suggested `chore`, and a compose of an ADR
// suggested `feat` for a change release-please routes to no package. Only in a
// repository whose release-please configuration names packages (a non-empty
// package map) is a subject's type checked against the commit's files:
//
//   - a commit touching a package path takes a type that routes it to a
//     release, `feat` or `fix` (release-please's default changelog sections,
//     within the types CONVENTIONAL_COMMIT_RE accepts), and a scope naming
//     that package; a change under plugins/runtime/data/ is one of these and is
//     named as such, since runtime commands read those assets from the
//     installed plugin (AGENTS.md § Release process). Which of `feat` and
//     `fix` is not decidable from paths and stays the author's.
//   - a commit touching no package path (the routing class `docs-only` of
//     classifyMixedCase, which says nothing of what the files hold) is never
//     `feat` or `fix`: `docs` when its content is documentation only, `test`
//     when it is tests only, otherwise `chore`, `ci` or `refactor`. Its scope
//     is free.
//
// A commit that folds files outside every package into a package commit
// (single-package-with-docs) is decided by its package part. With no package
// map (a consumer repository, or none configured) paths are not "outside a
// package": nothing is checked, and nothing changes.

const RELEASE_ROUTING_TYPES = Object.freeze(['feat', 'fix']);
const NON_ROUTING_TYPES = Object.freeze({
  documentation: Object.freeze(['docs']),
  tests: Object.freeze(['test']),
  other: Object.freeze(['chore', 'ci', 'refactor']),
});
const RUNTIME_DATA_PREFIX = 'plugins/runtime/data/';
const DOCUMENTATION_EXTENSION_RE = /\.(md|mdx|markdown|rst|adoc)$/i;

// A test file: under a tests/, test/ or __tests__/ directory, or named as a
// test (test-*.mjs, *.test.js, *.spec.ts, *.smoke.mjs).
function isTestPath(p) {
  const segments = p.split('/');
  const base = segments[segments.length - 1];
  return segments.slice(0, -1).some((s) => s === 'tests' || s === 'test' || s === '__tests__') ||
    /^test[-_]/.test(base) ||
    /\.(test|spec|smoke)\.[^.]+$/.test(base);
}

// A documentation file: prose by its extension (Markdown, MDX,
// reStructuredText, AsciiDoc), wherever it is. Not by directory: a script
// under docs/ is code, and .txt names build inputs (requirements.txt,
// CMakeLists.txt) as often as prose, so both read as other.
function isDocumentationPath(p) {
  return DOCUMENTATION_EXTENSION_RE.test(p);
}

/**
 * What a commit's files hold, apart from where release-please routes them:
 * `tests` when every file is a test file, `documentation` when every file is
 * documentation and none a test, `other` otherwise (an empty list included).
 */
export function changeContent(files) {
  const list = Array.isArray(files) ? files : [];
  if (list.length === 0) return 'other';
  if (list.every(isTestPath)) return 'tests';
  if (list.every((p) => isDocumentationPath(p) && !isTestPath(p))) return 'documentation';
  return 'other';
}

/**
 * The scopes that name `packageKey`: its packageScope first (the suggested
 * one), then its key itself and, for plugins/<name>, `plugin/<name>`; a
 * spelling that is another package's own scope is left out (root
 * `companions` against plugins/companions).
 */
export function packageScopes(packageKey, packageMap) {
  const primary = packageScope(packageKey, packageMap);
  const candidates = [primary, packageKey];
  if (packageKey.startsWith('plugins/')) candidates.push(`plugin/${lastSegment(packageKey)}`);
  const others = new Set(
    packageMap.filter((k) => k !== packageKey).map((k) => packageScope(k, packageMap)),
  );
  return [...new Set(candidates)].filter((s) => s === primary || !others.has(s));
}

/**
 * The rule one commit's subject meets, or null when nothing is checked (no
 * package map). `packageKey` is the commit's package (null for a commit
 * touching no package path) and `files` its files.
 */
export function subjectRule({ packageKey, files, packageMap }) {
  if (!Array.isArray(packageMap) || packageMap.length === 0) return null;
  const list = Array.isArray(files) ? files : [];
  // A root package ('.', every path its own) is a key no path is a segment
  // prefix of, so its files route as docs-only: a commit of them is the root
  // package's, which the routing cannot show, and is left unchecked.
  if (!packageKey && packageMap.includes('.')) return null;
  if (packageKey) {
    const runtimeData = list.some((p) => p.startsWith(RUNTIME_DATA_PREFIX));
    return {
      package: packageKey,
      content: null,
      allowed_types: [...RELEASE_ROUTING_TYPES],
      scopes: packageScopes(packageKey, packageMap),
      reason: runtimeData
        ? `it changes ${RUNTIME_DATA_PREFIX}, whose assets runtime commands read from the installed plugin, so it must release package ${packageKey}`
        : `it touches release-please package ${packageKey}, which only a feat or fix subject routes to a release`,
    };
  }
  const content = changeContent(list);
  const what = {
    documentation: 'documentation only',
    tests: 'tests only',
    other: 'neither documentation only nor tests only',
  }[content];
  return {
    package: null,
    content,
    allowed_types: [...NON_ROUTING_TYPES[content]],
    scopes: null,
    reason: `it touches no release-please package path (routing class docs-only), so a feat or fix subject would announce a release no package gets; its content is ${what}`,
  };
}

/**
 * A subject against its commit's rule: `{ok, problems, corrected}`, where
 * `corrected` keeps the description (and a breaking `!`) and replaces a type
 * the rule does not allow (with `fix` for a package commit, the rule's first
 * type otherwise) and, for a package commit, a scope that does not name the
 * package. A rule of null passes every subject; a subject that is not a
 * conventional commit fails with no correction (CONVENTIONAL_COMMIT_RE's own
 * check reports it).
 */
export function checkSubjectRule({ subject, rule }) {
  if (rule === null) return { ok: true, problems: [], corrected: subject };
  const parsed = parseCommitSubject(subject);
  if (parsed === null) {
    return { ok: false, problems: ['it is not a conventional-commit subject'], corrected: null };
  }
  const problems = [];
  let { type, scope } = parsed;
  if (!rule.allowed_types.includes(type)) {
    problems.push(`type '${type}' is not ${rule.allowed_types.join(' or ')}: ${rule.reason}`);
    type = rule.package ? 'fix' : rule.allowed_types[0];
  }
  if (rule.package && !rule.scopes.includes(scope)) {
    problems.push(scope === null
      ? `it names no scope; the scope names the package (${rule.scopes.join(' or ')})`
      : `scope '${scope}' does not name package ${rule.package} (${rule.scopes.join(' or ')})`);
    scope = rule.scopes[0];
  }
  if (parsed.description.trim() === '') problems.push('its description is empty; it summarizes the change');
  const corrected = `${type}${scope ? `(${scope})` : ''}${parsed.breaking ? '!' : ''}: ${parsed.description}`;
  return { ok: problems.length === 0, problems, corrected };
}

/**
 * The commits of `shas` (already landed, the recovery path's) whose subjects
 * fail their own files' rule, each `{label, subject, problems, corrected}`.
 * A landed commit touching several packages fails as such: it should have
 * been split (ADR-0016). Nothing with no package map.
 */
export function landedSubjectProblems({ repoRoot, shas, packageMap, topicCut = null }) {
  const out = [];
  for (const sha of shas) {
    const subject = gitSync(repoRoot, ['log', '-1', '--format=%s', sha], { allowFailure: true });
    if (subject === null) throw new Error(`the subject of landed commit ${sha.slice(0, 7)} cannot be read; nothing was committed`);
    const touched = landedTouchedPaths(repoRoot, sha);
    const label = `landed commit ${sha.slice(0, 7)}`;
    const routes = detectCrossPackageRoutes(touched, packageMap);
    if (routes.perPackageCommits.length > 1) {
      out.push({
        label,
        subject,
        problems: [`it touches ${routes.perPackageCommits.length} packages (${routes.perPackageCommits.map((c) => c.package).join(', ')}); a change across packages is one commit per package, each naming its own (ADR-0016)`],
        corrected: null,
        split_needed: true,
      });
      continue;
    }
    const packageKey = routes.perPackageCommits.length === 1 ? routes.perPackageCommits[0].package : null;
    const verdict = checkSubjectRule({ subject, rule: subjectRule({ packageKey, files: touched, packageMap }) });
    const problems = [...verdict.problems, ...topicCutProblem(subject, topicCut)];
    if (problems.length > 0) out.push({ label, subject, problems, ...correctionOf(subject, verdict, topicCut) });
  }
  return out;
}

/**
 * What a failing subject's report offers: `{corrected, rewrite,
 * summary_needed}`. A subject whose type or scope alone is wrong gets the
 * whole corrected subject. One whose description is the topic cut short, or
 * empty, gets no subject to copy (that would keep the description, and be
 * refused again): `summary_needed` is set, `rewrite` is the corrected
 * `<type>(<scope>)` prefix (null when the subject is not a conventional
 * commit), and the worker writes its own summary after it.
 */
function correctionOf(subject, verdict, topicCut) {
  const parsed = parseCommitSubject(subject);
  const replaceDescription = topicCutProblem(subject, topicCut).length > 0 ||
    (parsed !== null && parsed.description.trim() === '');
  if (!replaceDescription) return { corrected: verdict.ok ? null : verdict.corrected, rewrite: null, summary_needed: false };
  // The prefix from the parsed corrected subject, never cut at its first
  // colon: a scope may hold one (`feat(api:client)`), and a subject that is
  // not a conventional commit has no prefix to keep.
  const fixed = parseCommitSubject(verdict.corrected ?? '');
  const rewrite = fixed === null
    ? null
    : `${fixed.type}${fixed.scope ? `(${fixed.scope})` : ''}${fixed.breaking ? '!' : ''}`;
  return { corrected: null, rewrite, summary_needed: true };
}

// Under autopilot (a non-null topicCut), a subject whose description is the
// workflow's topic cut short, with or without its ellipsis.
function topicCutProblem(subject, topicCut) {
  if (topicCut === null) return [];
  const parsed = parseCommitSubject(subject);
  const description = (parsed === null ? subject : parsed.description).trim();
  return description === topicCut || description === topicCut.slice(0, -3).trim()
    ? ['its description is the workflow\'s topic cut short; it summarizes the change instead']
    : [];
}

// The history reads below share one contract: a read that fails (git exits
// non-zero, cannot be run, or its output passes `maxBuffer`) is null, which
// no caller takes for "none"; each refuses on it.
const HISTORY_READ_MAX_BUFFER = 256 * 1024 * 1024;
function gitRead(repoRoot, args, maxBuffer = HISTORY_READ_MAX_BUFFER) {
  try {
    return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return null;
  }
}

/**
 * Object names, one per line, each exactly `hexLength` hex digits (40 for
 * sha1, 64 for sha256), the last line ended by its newline; null for any
 * other framing (a truncated or malformed read), never a shorter list.
 */
export function parseObjectNames(text, hexLength) {
  if (typeof text !== 'string' || (hexLength !== 40 && hexLength !== 64)) return null;
  if (text === '') return [];
  if (!text.endsWith('\n')) return null;
  const names = text.slice(0, -1).split('\n');
  const re = new RegExp(`^[0-9a-f]{${hexLength}}$`);
  return names.every((n) => re.test(n)) ? names : null;
}

const ERE_SPECIAL_RE = /[\\^$.|?*+()[\]{}]/g;

/**
 * The commits in baseline..HEAD that name `workflowId` in a `Workflow-ID`
 * line anywhere in their message, newest first: the candidates. The match is
 * at least what the driver always matched (`--grep` on the message, the key
 * in any case, any blanks around the colon), whatever git's trailer
 * configuration, so it errs toward more: the landed-subject check, a refusal
 * gate, takes every candidate, and the recovery, which grants, judges each
 * one again (recoveryTrailerMatch). A baseline taken on an unborn branch
 * reads all of HEAD, and [] while HEAD is still unborn, as
 * lib/continue-claim.mjs markedCommits reads them; null when the history
 * cannot be read, its framing is not whole object names, or the baseline is
 * no commit.
 */
export function workflowCandidateShas({ repoRoot, baselineHead, workflowId, maxBuffer = HISTORY_READ_MAX_BUFFER }) {
  // A workflow begun on an unborn branch records an all-zero baseline, or
  // `HEAD`, which is what `git rev-parse HEAD` prints there: every commit
  // since is the workflow's to read, and while HEAD is still unborn there is
  // none. Any other baseline over an unborn HEAD is unreadable.
  const unbornBaseline = /^0+$/.test(baselineHead) || baselineHead === 'HEAD';
  if (gitRead(repoRoot, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']) === null) {
    const symbolic = gitRead(repoRoot, ['symbolic-ref', '-q', 'HEAD']);
    const headRef = symbolic === null ? '' : symbolic.trim();
    const unborn = headRef.startsWith('refs/heads/') && gitRead(repoRoot, ['for-each-ref', '--format=%(refname)', headRef]) === '';
    return unborn && unbornBaseline ? [] : null;
  }
  const format = gitRead(repoRoot, ['rev-parse', '--show-object-format']);
  const hexLength = format === null ? null : { sha1: 40, sha256: 64 }[format.trim()];
  if (hexLength === undefined || hexLength === null) return null;
  let range;
  if (unbornBaseline) {
    range = 'HEAD';
  } else {
    const base = gitRead(repoRoot, ['rev-parse', '--verify', '-q', `${baselineHead}^{commit}`]);
    if (base === null || parseObjectNames(base, hexLength) === null) return null;
    range = `${baselineHead}..HEAD`;
  }
  const pattern = `workflow-id[[:space:]]*:[[:space:]]*${workflowId.replace(ERE_SPECIAL_RE, '\\$&')}`;
  return parseObjectNames(gitRead(repoRoot, ['log', '--format=%H', '-i', '-E', `--grep=${pattern}`, range], maxBuffer), hexLength);
}

// A trailer line (`Token: value`), as git writes one.
const TRAILER_LINE_RE = /^[A-Za-z0-9][A-Za-z0-9-]*[ \t]*:/;

/**
 * Whether a message's trailer block names `workflowId` beyond doubt, for the
 * recovery, which grants: its last paragraph (a line of blanks ends one; the
 * title is none) is wholly trailer lines and their continuations (an indented
 * line after a trailer or another continuation), with no line of prose or
 * fence among them, and one of its trailers is exactly `Workflow-ID: <id>`
 * (the key in any case, a colon, blanks, then the whole value), not
 * continued on the next line.
 * Anything else is no match, and a candidate with no match blocks the
 * recovery: a layout this rule does not read is the owner's to judge.
 */
export function recoveryTrailerMatch(message, workflowId) {
  const lines = String(message ?? '').replace(/\r\n?/g, '\n').split('\n');
  let end = lines.length;
  while (end > 0 && lines[end - 1].trim() === '') end -= 1;
  let from = end;
  while (from > 0 && lines[from - 1].trim() !== '') from -= 1;
  if (from === 0) return false;
  // One forward pass: every line is a trailer or continues the trailer
  // before it; the match is a Workflow-ID trailer no continuation follows.
  let found = false;
  let candidate = false;
  for (let i = from; i < end; i += 1) {
    const line = lines[i];
    if (/^[ \t]/.test(line)) {
      if (i === from) return false;
      candidate = false;
      continue;
    }
    if (!TRAILER_LINE_RE.test(line)) return false;
    if (candidate) found = true;
    const m = /^workflow-id[ \t]*:[ \t]*(\S+)[ \t]*$/i.exec(line);
    candidate = m !== null && m[1] === workflowId;
  }
  return found || candidate;
}

// The commits in baseline..HEAD this workflow may have landed (the
// candidates), for the landed-subject check: none when there is no baseline
// or id. A history that cannot be read refuses (throws): a retry's landed
// commits are never taken for none.
export function markedCommitShas({ repoRoot, frontmatter, maxBuffer = undefined }) {
  const baselineHead = frontmatter.git_baseline && frontmatter.git_baseline.head;
  const workflowId = frontmatter.workflow_id;
  if (typeof baselineHead !== 'string' || baselineHead.length === 0) return [];
  if (typeof workflowId !== 'string' || workflowId.length === 0) return [];
  const shas = workflowCandidateShas({ repoRoot, baselineHead, workflowId, maxBuffer });
  if (shas === null) {
    throw new Error(`the history since the workflow's baseline (${baselineHead}..HEAD) cannot be read, so the commits this workflow already landed are unknown; nothing was committed`);
  }
  return shas;
}

// Prints the subjects that fail their rule: a refusal under autopilot (the
// caller then writes nothing), a warning with the corrected subject otherwise.
// A landed commit's refusal under autopilot is the owner's: the step rewrites
// no history, it reports the commit (the commit runbook's Autopilot step).
// `tail: false` prints the failures alone, when a landed report follows.
function reportSubjectProblems({ failures, enforce, stderr, landed = false, tail = true }) {
  for (const f of failures) {
    stderr.write(
      `${enforce ? '✗' : '⚠'} subject ${JSON.stringify(f.subject)} (${f.label}) does not fit the change it commits: ` +
      `${f.problems.join('; ')}.\n` +
      (f.corrected ? `  Corrected subject: ${f.corrected}\n` : '') +
      (f.split_needed
        ? '  No corrected subject: no one subject fits it; it is split into one commit per package, each with its own subject.\n'
        : '') +
      (f.summary_needed
        ? `  No corrected subject: its description is to be replaced, not kept. Write ${f.rewrite ? `'${f.rewrite}: '` : 'a type and scope the change allows'} ` +
          'followed by your own one-line summary of what the change does, never the topic or request cut short.\n'
        : ''),
    );
  }
  if (!tail) return;
  if (enforce) {
    stderr.write(
      '✗ refused under autopilot: nothing was committed and nothing was written (ADR-0028 §P6, note of 2026-11-04). ' +
      (landed
        ? 'A landed commit is the owner\'s to reword, or to split where it touches several packages: this step rewrites no history (no amend, rebase or reset). ' +
          'Report each landed commit named above, with its reason, in the step\'s report, and stop.\n'
        : 'Write each subject anew to its subject file — the corrected subject, or, where none is given, your own summary after the type and scope named — and run the step again.\n'),
    );
  } else {
    // C173 — the advice names only what the failures give, one clause per
    // kind, each for the commits named above that it fits: a corrected
    // subject, a summary after the type and scope named, a split (a commit
    // across packages has no corrected subject), or none of them.
    const has = (k) => failures.some((f) => f[k]);
    const neither = failures.some((f) => !f.corrected && !f.summary_needed && !f.split_needed);
    const clauses = [
      has('corrected') && 'take the corrected subject where one is given',
      has('summary_needed') && 'write your own summary after the type and scope named where that is asked',
      has('split_needed') && 'split one that touches several packages into one commit per package, each with its own subject',
      neither && 'reword one given no correction to fit its rule',
    ].filter(Boolean);
    stderr.write(landed
      ? `  Proceeding (interactive); before the pull request lands, fix each landed commit named above (keeping its Workflow-ID trailer): ${clauses.join('; ')}.\n`
      : `  Proceeding with the subject as given (interactive); amend the commit, or the pull request title it lands under: ${clauses.join('; ')}.\n`);
  }
}

// =============================================================================
// P13 — .agentic-plugins/config.toml inline parser (flat, no nested tables)
// =============================================================================

export function parseSimpleToml(text) {
  if (typeof text !== 'string' || text.length === 0) return {};
  const out = {};
  let section = null;
  for (const raw of text.split('\n')) {
    const stripped = raw.replace(/#.*$/, '').trim();
    if (stripped.length === 0) continue;
    const sectionMatch = /^\[([^\]]+)\]$/.exec(stripped);
    if (sectionMatch) {
      section = sectionMatch[1].trim();
      if (!out[section]) out[section] = {};
      continue;
    }
    const kvMatch = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(stripped);
    if (!kvMatch) continue;
    const key = kvMatch[1];
    let val = kvMatch[2].trim();
    if (val === 'true') val = true;
    else if (val === 'false') val = false;
    else if (/^-?\d+$/.test(val)) val = Number.parseInt(val, 10);
    else if (/^"([^"]*)"$/.test(val)) val = val.slice(1, -1);
    else if (/^'([^']*)'$/.test(val)) val = val.slice(1, -1);
    if (section) out[section][key] = val;
    else out[key] = val;
  }
  return out;
}

export async function readPhase7Config(repoRoot) {
  const path = join(repoRoot, '.agentic-plugins', 'config.toml');
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    // Absent or unreadable → lenient default per ADR §P13.
    return { strictCC: false };
  }
  const parsed = parseSimpleToml(text);
  const strictCC = parsed.phase7 && parsed.phase7.strictCC === true;
  return { strictCC: Boolean(strictCC) };
}

// =============================================================================
// A5 — agentic-plugins self-detection (ADR-0028 §P3 strict mode)
// =============================================================================
//
// The `readPackageMap(configPath, {strict})` helper degrades gracefully in
// consumer repos but MUST throw on malformed config inside agentic-plugins
// itself — that is exactly the bug class ADR-0016 was written to prevent.
// PR2 always passed `{strict: false}` regardless of repo; PR3 closes the
// gap by detecting the in-repo case from `package.json` `name` and
// flipping strict on automatically. Consumer repos keep the lenient
// default; fork repos that rename `package.json` opt out (intentional —
// they choose their own enforcement).
//
// Lenient on every failure mode (absent file, malformed JSON, missing
// name field) — false-positive strict would block legitimate consumer
// repos. The trade-off favors consumer safety; the in-repo strict path
// fires only when the marker is unambiguous.

export async function isAgenticPluginsRepo(repoRoot) {
  if (typeof repoRoot !== 'string' || repoRoot.length === 0) return false;
  let text;
  try {
    text = await readFile(join(repoRoot, 'package.json'), 'utf8');
  } catch {
    return false;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  return parsed && typeof parsed === 'object' && parsed.name === 'agentic-plugins';
}

// =============================================================================
// Staging set computation (Layer 3 core)
// =============================================================================

function computeGitChanges(repoRoot) {
  // git_changes = (git diff --name-only HEAD) ∪ (git ls-files -o
  // --exclude-standard) \ workflow storage. `--no-renames` (C84/C90): a
  // rename's old path is a change too, so it is staged and routed to its own
  // package, and a rename into workflow storage is a deletion outside it.
  // A moved submodule is a change whatever the user's ignore setting, and its
  // dirt is one as the user configured it (SUBMODULE_MOVES).
  const diffNames = [[], SUBMODULE_MOVES].flatMap((extra) =>
    splitZ(gitSync(repoRoot, ['diff', '--name-only', '--no-renames', ...extra, '-z', 'HEAD'], { allowFailure: true })));
  const untracked = gitSync(repoRoot, ['ls-files', '-o', '--exclude-standard', '-z'], { allowFailure: true });
  const all = new Set([...diffNames, ...splitZ(untracked)]);
  return [...all].filter(notWorkflowStorage).sort();
}

/**
 * Decide the staging set + branch verdict.
 *
 * Returns one of:
 *   {branch: 'manifest-intersects-git', stagingSet, askUser: false, ...}
 *   {branch: 'manifest-subset-of-git',  stagingSet, askUser: true, extras}
 *   {branch: 'empty-manifest',          stagingSet: gitChanges, askUser: true}
 *   {branch: 'accept-current-tree',     stagingSet: gitChanges, askUser: false}
 *   {branch: 'no-changes',              stagingSet: [],         askUser: false}
 *
 * ADR-0028 PR4 A4 — `includeExtras` is a per-path opt-in list (subset
 * of the extras list reported by an earlier plan-mode call). When
 * the branch resolves to `manifest-subset-of-git`, listed extras are
 * unioned back into the staging set (`intersection ∪ includeExtras`).
 * On any other branch the parameter is a no-op (accept-current-tree
 * already stages everything, etc.). An entry in `includeExtras` that
 * is NOT a member of the computed extras set is a programmer error
 * (the caller MUST validate against the plan-mode extras list) and
 * throws — silent-drop would re-introduce the very bug A4 fixes.
 */
export function decideStagingBranch({
  gitChanges,
  manifestPaths,
  acceptCurrentTree = false,
  includeExtras = [],
}) {
  // A clean tree has nothing to stage, whatever the override says: it is a
  // recovery or a close (classifyNoChanges), never a new commit (ADR-0073,
  // implementation note of 2026-12-13).
  if (gitChanges.length === 0) {
    return { branch: 'no-changes', stagingSet: [], askUser: false };
  }
  if (acceptCurrentTree) {
    return {
      branch: 'accept-current-tree',
      stagingSet: gitChanges,
      askUser: false,
    };
  }
  if (manifestPaths.length === 0) {
    return { branch: 'empty-manifest', stagingSet: gitChanges, askUser: true };
  }
  const manifestSet = new Set(manifestPaths);
  const intersection = gitChanges.filter((p) => manifestSet.has(p));
  const extras = gitChanges.filter((p) => !manifestSet.has(p));
  const manifestSupersetOfGit = gitChanges.every((p) => manifestSet.has(p));
  if (manifestSupersetOfGit) {
    return {
      branch: 'manifest-intersects-git',
      stagingSet: intersection,
      askUser: false,
    };
  }
  // PR4 A4 — manifest-subset-of-git: optionally union opted-in extras
  // back into the staging set. The extras-membership check fails fast
  // so a typo / stale plan-mode output cannot smuggle a path that the
  // user never saw in the dialog.
  const includeExtrasList = Array.isArray(includeExtras) ? includeExtras : [];
  const extrasSet = new Set(extras);
  const invalid = includeExtrasList.filter((p) => !extrasSet.has(p));
  if (invalid.length > 0) {
    throw new Error(
      `--include-extra entries not in the manifest-subset-of-git extras set: ${invalid.join(', ')}. ` +
      'includeExtras must be a subset of the plan-mode extras list (ADR-0028 PR4 A4).',
    );
  }
  const stagingSet = includeExtrasList.length === 0
    ? intersection
    : [...intersection, ...includeExtrasList];
  return {
    branch: 'manifest-subset-of-git',
    stagingSet,
    askUser: true,
    extras,
  };
}

/**
 * C163 A2b (critique of 2026-11-08, MAJOR 3) — the paths a commit of this
 * workflow stages now, derived as plan and execute derive them: the manifest
 * (each path checked, as they check it) against what git reports changed, with
 * `includeExtras` opted in. state.mjs `commitPathsOf` reads it, so the
 * owner's acceptance judges the tree a commit would hold, never the manifest's
 * own list (an ignored file in it is not staged).
 */
export function commitStagingSet({ repoRoot, frontmatter, includeExtras = [], acceptCurrentTree = false }) {
  const manifest = Array.isArray(frontmatter?.commit_manifest) ? frontmatter.commit_manifest : [];
  for (const entry of manifest) {
    if (!entry || typeof entry !== 'object') throw new Error(`commit_manifest entry is not an object: ${JSON.stringify(entry)}`);
    assertSafePath(entry.path);
  }
  for (const p of includeExtras) assertSafePath(p);
  return decideStagingBranch({
    gitChanges: computeGitChanges(repoRoot),
    manifestPaths: manifest.map((e) => e.path),
    acceptCurrentTree,
    includeExtras,
  }).stagingSet;
}

/**
 * ADR-0074 Decision 2, item 3 (C2-continue-check, owner decision O2 of
 * 2026-12-10) — what the continue check reads at the commit boundary, read
 * only: the staging branch as plan decides it (and whether it asks the owner,
 * `ask_user`), and each commit's subject rule (null with no package map,
 * where the subject is the owner's). Its git reads are the plan's own (diff
 * names, untracked files); the caller runs them with GIT_OPTIONAL_LOCKS=0 so
 * no index refresh is written. The subject a commit would take is Phase 7's
 * to write, so whether it fits its rule is read where it is written (V1).
 */
export async function commitAdmissionFacts({ repoRoot, frontmatter }) {
  const manifest = Array.isArray(frontmatter?.commit_manifest) ? frontmatter.commit_manifest : [];
  for (const entry of manifest) {
    if (!entry || typeof entry !== 'object') throw new Error(`commit_manifest entry is not an object: ${JSON.stringify(entry)}`);
    assertSafePath(entry.path);
  }
  const branchDecision = decideStagingBranch({ gitChanges: computeGitChanges(repoRoot), manifestPaths: manifest.map((e) => e.path) });
  const packageMap = await readPackageMap(join(repoRoot, 'release-please-config.json'), { strict: await isAgenticPluginsRepo(repoRoot) });
  const routes = detectCrossPackageRoutes(branchDecision.stagingSet, packageMap);
  const shape = commitShapeFor({ classification: routes.classification, perPackageCommits: routes.perPackageCommits, docsCommit: routes.docsCommit });
  const rules = shape.commits.map((c) => ({ package: c.package, rule: subjectRule({ packageKey: c.package, files: c.files, packageMap }) }));
  return { branch: branchDecision.branch, askUser: branchDecision.askUser, stagingSet: branchDecision.stagingSet, rules };
}

// =============================================================================
// Mixed-hunk detection (ADR-0028 §Layer-3; exact since the C84 review)
// =============================================================================

export function detectMixedHunk({ repoRoot, path }) {
  // ADR-0028 §Layer-3 — mixed-hunk detection is meaningful ONLY before
  // Phase 7's own `git add` runs, because `git add <path>` (without
  // `--patch`) stages everything in the working tree's delta and
  // collapses cached == HEAD trivially (Codex peer review A3).
  //
  // The detection catches: the user staged content for file X (`git add
  // --patch X`, `git add X` then more edits) before Phase 7 ran. Phase 7's
  // bulk `git add X` would then replace what the user staged with the
  // working tree — contrary to the user's pre-stage intent. We refuse the
  // path so the user resolves via `git add --patch` interactively or
  // unstages first.
  //
  // Predicate: X is staged (the index differs from HEAD) AND the working
  // tree differs from the index. Compared exactly (`git diff --quiet`), not
  // by line counts: an edit of the same line count, or a binary, would
  // otherwise pass and be overwritten (C84 review). A path the user did not
  // stage (the normal Phase 7 flow) is never flagged. `--literal-pathspecs`
  // keeps a path named like a glob from answering for the files it matches.
  // `--no-ext-diff --no-textconv` keep the user's diff drivers out of it: a
  // trusted external driver or a textconv can call two different blobs the
  // same, and `git add` would then overwrite the staged one. (On git 2.54
  // `--no-ext-diff` alone keeps a textconv out of `--quiet` too; `--no-textconv`
  // is the documented switch for it, so it stays.) Submodules whatever the
  // user's ignore setting, `all` included, which would hide a submodule staged
  // at one commit and moved on to another: the index side with `=none`, as
  // for the name lists (listStaged), and the working-tree side with `=dirty`,
  // because for a submodule `git add` stages the commit it has checked out
  // and nothing of its dirt, which therefore cannot be overwritten.
  if (!gitDiffers(repoRoot, ['--literal-pathspecs', 'diff', '--cached', '--quiet', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', '--', path])) return false;
  return gitDiffers(repoRoot, ['--literal-pathspecs', 'diff', '--quiet', '--no-ext-diff', '--no-textconv', ...SUBMODULE_MOVES, '--', path]);
}

// `git diff --quiet` answers by its exit status: 1 when there is a difference,
// 0 when there is none. Anything else (a git that cannot read the index)
// throws: an index check is never passed on no answer.
function gitDiffers(repoRoot, args) {
  try {
    execFileSync('git', args, { cwd: repoRoot, stdio: ['ignore', 'ignore', 'pipe'] });
    return false;
  } catch (err) {
    if (err.status === 1) return true;
    throw new Error(`git ${args.join(' ')} failed: ${String(err.stderr ?? err.message).trim()}`);
  }
}

// =============================================================================
// P12 — exhaustive switch over classifyMixedCase enum
// =============================================================================

export function commitShapeFor({ classification, perPackageCommits, docsCommit }) {
  if (!VALID_CLASSIFICATIONS.has(classification)) {
    throw new Error(
      `phase7-commit: unknown classification '${classification}'; ` +
      `expected one of ${[...VALID_CLASSIFICATIONS].join(', ')}`,
    );
  }
  switch (classification) {
    case 'single-package':
      // Exactly one perPackageCommits entry, no docs.
      return { commits: perPackageCommits, requiresSplit: false };
    case 'single-package-with-docs':
      // Exactly one perPackageCommits entry that already folded
      // exempt files in (detectCrossPackageRoutes does that). Author
      // discretion: 1 combined commit (default) or 2 (folded vs split
      // docs — out of scope here; we use the default).
      return { commits: perPackageCommits, requiresSplit: false };
    case 'multi-package':
      // N package commits, no docs.
      return { commits: perPackageCommits, requiresSplit: true };
    case 'multi-package-with-docs':
      // N package commits + 1 docs commit (last).
      return {
        commits: [
          ...perPackageCommits,
          { package: null, files: docsCommit.files },
        ],
        requiresSplit: true,
      };
    case 'docs-only':
      // 0 package commits, 1 docs commit only.
      return {
        commits: [{ package: null, files: docsCommit.files }],
        requiresSplit: false,
      };
    case 'empty':
      // Nothing to commit.
      return { commits: [], requiresSplit: false };
    default:
      // Unreachable per VALID_CLASSIFICATIONS guard above; kept so
      // future enum additions trigger a compile-style fault.
      throw new Error(
        `phase7-commit: classifyMixedCase emitted unknown case '${classification}'`,
      );
  }
}

// =============================================================================
// Plan-mode JSON output
// =============================================================================

// `autopilot` (an autopilot run, C173) changes only the notes: there the
// subjects come from files the commit worker writes, and --suggested-subjects
// is refused.
async function planMode({ workflowPath, repoRoot, frontmatter, acceptCurrentTree, landingBranch = null, autopilot = false }) {
  const gitChanges = computeGitChanges(repoRoot);
  const manifest = Array.isArray(frontmatter.commit_manifest)
    ? frontmatter.commit_manifest
    : [];
  // N1 read-side defense — re-validate every manifest path with
  // assertSafePath BEFORE the value is used for any git invocation. A
  // workflow file edited by hand could carry an injected path; the
  // shared helper rejects the four pathspec vectors.
  for (const entry of manifest) {
    if (!entry || typeof entry !== 'object') {
      throw new Error(
        `commit_manifest entry is not an object: ${JSON.stringify(entry)}`,
      );
    }
    assertSafePath(entry.path);
  }
  const manifestPaths = manifest.map((e) => e.path);
  // ADR-0028 PR4 A4 — plan mode previews the intersection-only staging
  // set and lists extras separately so the user can decide which extras
  // to opt in via `--include-extra` on the execute call. Plan does NOT
  // accept includeExtras itself; the preview is always intersection-
  // only (otherwise the agent loop has no clean baseline to show the
  // user).
  const branchDecision = decideStagingBranch({
    gitChanges,
    manifestPaths,
    acceptCurrentTree,
  });
  const stagingSet = branchDecision.stagingSet;
  // A5 — ADR-0028 §P3 strict mode flips on automatically inside the
  // agentic-plugins repo (self-detection via package.json name); consumer
  // repos keep the lenient default so a missing or malformed
  // release-please-config.json does not block their workflow.
  const strictPackageMap = await isAgenticPluginsRepo(repoRoot);
  const packageMap = await readPackageMap(
    join(repoRoot, 'release-please-config.json'),
    { strict: strictPackageMap },
  );
  const routes = detectCrossPackageRoutes(stagingSet, packageMap);
  const shape = commitShapeFor({
    classification: routes.classification,
    perPackageCommits: routes.perPackageCommits,
    docsCommit: routes.docsCommit,
  });
  // ADR-0028 §P6, note of 2026-11-04 — each commit's rule: the types and, for
  // a package commit, the scopes its subject may take; null with no package
  // map. The suggested subject already meets it.
  const suggestedSubjects = shape.commits.map((c) => {
    const rule = subjectRule({ packageKey: c.package, files: c.files, packageMap });
    return {
      package: c.package,
      files: c.files,
      suggested_subject: inferSubject({
        packageKey: c.package,
        frontmatter,
        packageMap,
        files: c.files,
      }),
      subject_rule: rule === null
        ? null
        : { allowed_types: rule.allowed_types, scopes: rule.scopes, content: rule.content, reason: rule.reason },
    };
  });
  const phase7Config = await readPhase7Config(repoRoot);
  // ADR-0063 — on a clean tree, say which of recovery / close / blocked
  // execute and close will find, from the same classifier they run.
  const noChanges = branchDecision.branch === 'no-changes'
    ? classifyNoChanges({ repoRoot, frontmatter, manifestPaths })
    : null;
  // C163 A1b (ADR-0028, implementation note of 2026-11-07) — a review outcome
  // that holds the commit back, named here so the user reads it before
  // deciding: execute warns only as it commits. Null when none holds, and on a
  // clean tree that lands nothing (only a recovery lands commits).
  // C163 A2b (ADR-0069) — and how the change compares with its reviews, which
  // narrows the outcome read above to reviews of this change.
  const landsNothing = noChanges !== null && noChanges.path !== 'recovery';
  // The branch to land on as execute takes it (`--landing-branch`), so the plan
  // compares what execute will (critique of 2026-11-07, MINOR).
  const reviewBinding = landsNothing ? null : await reviewBindingCheck({ workflowPath, repoRoot, frontmatter, paths: stagingSet, argument: landingBranch });
  const reviewHold = landsNothing
    ? null
    : reviewHoldText(await reviewGateCheck({ workflowPath, repoRoot, frontmatter, binding: reviewBinding }), { workflowPath });
  // ADR-0074 Decision 5, item 2 (C1, owner decision O1) — the commit's basis:
  // the staging set and the tree a commit of it would leave, as one digest,
  // which execute compares inside its first write's lock when given it
  // (--expect-projection). Null, with why, where no tree can be projected.
  const projection = commitProjection(repoRoot, stagingSet);
  // ADR-0073 Decision 3, exit (c) — a new commit execute would refuse after
  // an incomplete refine run (or over a record this reader cannot use); null
  // when none, and on a clean tree (a recovery and a close land nothing new).
  const refusal = branchDecision.branch === 'no-changes' ? null : refineCommitAdmission(frontmatter, { workflowPath });
  return {
    mode: 'plan',
    refine_hold: refusal === null ? null : refineHoldView(refusal),
    projected: projection.projected,
    projected_reason: projection.reason,
    workflow_path: workflowPath,
    branch: branchDecision.branch,
    ask_user: branchDecision.askUser,
    no_changes: noChanges,
    review_hold: reviewHold,
    review_binding: reviewBinding === null ? null : {
      state: reviewBinding.state,
      reason: reviewBinding.reason ?? null,
      paths: reviewBinding.failures.map((f) => f.path),
      held: reviewBinding.held,
      hold: reviewBindingHoldText(reviewBinding, { workflowPath }),
    },
    extras: branchDecision.extras ?? [],
    git_changes: gitChanges,
    manifest_paths: manifestPaths,
    staging_set: stagingSet,
    classification: routes.classification,
    requires_split: shape.requiresSplit,
    package_map: packageMap,
    commits: suggestedSubjects,
    strict_cc: phase7Config.strictCC,
    notes: [
      // ADR-0059 amendment (j) — the subject never goes on a command line:
      // the suggestion as it stands, or an edit in a file. Under autopilot
      // only the file (C173): --mode autopilot refuses --suggested-subjects.
      // A clean tree (the recovery and the close) has no commit to name, and
      // the note follows its path: a blocked one neither recovers nor closes.
      // A staging set the owner must confirm names no subject file either.
      autopilot && noChanges
        ? 'no commit to make — under autopilot, write no subject file and pass none: ' +
          (noChanges.path === 'recovery'
            ? '--mode autopilot finishes the recovery (ADR-0028 §P6).'
            : noChanges.path === 'close'
            ? '--mode autopilot closes the workflow (ADR-0028 §P6).'
            : '--mode autopilot refuses, since the workflow can neither recover nor close (see no_changes below).')
        : autopilot && branchDecision.askUser
        ? 'ask_user=true — under autopilot, write no subject file: the staging set needs the owner first (see below).'
        : autopilot
        ? (shape.requiresSplit
          ? 'shouldSplit=true — under autopilot, write each commit\'s subject to its file, subject-<n>.txt for the ' +
            'n-th commit, and pass a repeated --subject-pkg-file <pkg>=<file> to --mode autopilot, one per commit (docs ' +
            'for a docs-only commit); --suggested-subjects is refused there (ADR-0028 §P6, §P8).'
          : 'single-commit path — under autopilot, write the commit\'s subject to its file, subject.txt, and pass ' +
            '--subject-file <file> to --mode autopilot; --suggested-subjects is refused there (ADR-0028 §P6).')
        : shape.requiresSplit
        ? 'shouldSplit=true — in execute mode, pass --suggested-subjects to take every suggested subject as it is, ' +
          'or for edited subjects a repeated --subject-pkg-file <pkg>=<file>, one per commit (docs for a ' +
          'docs-only commit), each file holding the subject your file-writing tool wrote (ADR-0028 §P8).'
        : 'single-commit path — in execute mode, pass --suggested-subjects to take the suggested subject as it is, ' +
          'or for an edited subject --subject-file <file>, the file holding the subject your file-writing tool wrote.',
      branchDecision.askUser
        ? (autopilot
          ? 'ask_user=true — under autopilot, --mode autopilot stops at the staging-set owner gate and commits nothing.'
          : 'ask_user=true — confirm the staging set with the user before --mode execute.')
        : 'ask_user=false — staging set fully implied by manifest or accept-current-tree.',
      ...(packageMap.length > 0 && suggestedSubjects.length > 0
        ? ['subject_rule — each commit\'s subject takes one of its allowed_types and, for a package commit, one of its ' +
            'scopes: execute warns on a subject that does not, and under autopilot refuses it (ADR-0028 §P6).']
        : []),
      ...(noChanges
        ? [`no_changes.path=${noChanges.path}${noChanges.reason ? ` (${noChanges.reason})` : ''} — ` +
            (noChanges.path === 'recovery'
              ? `commits for this workflow already landed; --mode ${autopilot ? 'autopilot' : 'execute'} finishes its post-commit gates.`
              : describeNoChanges(noChanges, { autopilot }))]
        : []),
    ],
  };
}

// =============================================================================
// Execute-mode pipeline
// =============================================================================

// ADR-0028 PR4 N2 — multiline subject is a body-injection vector. A
// subject with a CR or LF would make git treat anything past the first
// line as body, and a forged trailer-shaped line (e.g.
// `Co-Authored-By: attacker`) could land in the commit message past
// stripTrailers. Guard at the earliest point a subject is selected
// AND again right before the CC format check; both layers reject the
// same vector so a future caller that bypasses one still hits the
// other (defense in depth — Codex plan-verify F1).
function assertSingleLineSubject(subject, label) {
  if (typeof subject === 'string' && /[\r\n]/.test(subject)) {
    throw new Error(
      `${label}: multiline subject is not allowed (newline / line break in subject is a ` +
      `body-injection vector — ADR-0028 PR4 N2); got ${JSON.stringify(subject)}`,
    );
  }
}

// `autopilot` (C173): under an autopilot run the messages name only the
// subject files, since --mode autopilot refuses --suggested-subjects.
export function pickSubjectForCommit({ commit, flags, requiresSplit, autopilot = false }) {
  // flags['subject'] is a string or undefined; flags['subject-pkg'] is
  // an array of "pkg=subject" strings.
  const pkg = commit.package; // null for docs-only commit
  if (requiresSplit) {
    if (typeof flags.subject === 'string') {
      throw new Error(
        '--subject is not allowed when the staging set requires a split. ' +
        (autopilot
          ? 'Write each commit\'s subject to its file, subject-<n>.txt for the n-th commit, and pass a repeated ' +
            '--subject-pkg-file <pkg>=<file>, one per commit, instead (ADR-0028 §P8).'
          : 'Use --suggested-subjects, or a repeated --subject-pkg-file <pkg>=<file> ' +
            'per commit, instead (ADR-0028 §P8).'),
      );
    }
    const map = new Map();
    for (const raw of flags['subject-pkg']) {
      const eq = raw.indexOf('=');
      if (eq <= 0) {
        throw new Error(
          `--subject-pkg expects '<pkg>=<subject>' (got ${JSON.stringify(raw)})`,
        );
      }
      const subjectValue = raw.slice(eq + 1);
      assertSingleLineSubject(subjectValue, `--subject-pkg ${raw.slice(0, eq)}`);
      map.set(raw.slice(0, eq), subjectValue);
    }
    // ADR-0028 Codex peer review A6 — docs-only commit (package=null)
    // uses the literal CLI key 'docs'. CLI values are strings; a
    // bare `null` token has no useful encoding here. Plan-mode JSON
    // emits package=null for docs commits and the agent loop is
    // expected to translate that to `--subject-pkg docs=<text>`.
    const key = pkg === null ? 'docs' : pkg;
    if (!map.has(key)) {
      throw new Error(
        `--subject-pkg missing for commit '${key}' ` +
        `(saw keys: ${[...map.keys()].join(', ') || 'none'}). ` +
        (autopilot
          ? `Write that commit's subject to its file, subject-<n>.txt for the n-th commit, and pass --subject-pkg-file ${key}=<file>; ` +
            'a docs-only commit is keyed docs.'
          : `Pass --subject-pkg-file ${key}=<file> with the subject in the file, or ` +
            '--suggested-subjects; a docs-only commit is keyed docs.'),
      );
    }
    return map.get(key);
  }
  // Single commit
  if (typeof flags.subject !== 'string' || flags.subject.length === 0) {
    throw new Error(
      '--subject is required when the staging set is a single commit: pass --subject-file <file> ' +
      (autopilot
        ? 'with the subject in the file, subject.txt, which your file-writing tool wrote.'
        : 'with the subject in the file, or --suggested-subjects.'),
    );
  }
  assertSingleLineSubject(flags.subject, '--subject');
  return flags.subject;
}

export function checkSubjectAgainstCC({ subject, strictCC, stderr }) {
  // PR4 N2 — multiline guard is a security gate (not a style preference)
  // so it fires in BOTH strict and lenient modes; bypassing it would let
  // a forged trailer line slip past stripTrailers.
  assertSingleLineSubject(subject, 'subject');
  if (CONVENTIONAL_COMMIT_RE.test(subject)) return true;
  if (strictCC) {
    throw new Error(
      `subject does not match Conventional Commit format and strictCC is on: ${JSON.stringify(subject)}`,
    );
  }
  stderr.write(
    `⚠ subject does not match Conventional Commit format (lenient mode); proceeding: ${subject}\n`,
  );
  return false;
}

// ADR-0028 PR4 N1 — split the original `commitOnce` into two phases so
// per-commit diff stats can be computed BETWEEN stage and commit:
//
//   1. preflightAndStage — assertSafePath + detectMixedHunk + `git add`.
//      Mixed-hunk detection MUST run BEFORE `git add` (Codex peer
//      review A3 — after a bulk `git add <path>` the cached column
//      equals HEAD trivially and the refusal is defeated). Returns
//      {ok, reason?, message?, mixed?}.
//   2. commitStaged — `git commit -F message-file` with the
//      caller-composed body. The body is built per-commit in
//      executeMode so the diff-stat reflects ONLY the paths that
//      belong to this commit (N1 — was previously a worktree-wide
//      shared body across split commits, mis-attributing changes).
//
// The split also lets executeMode compute `git diff --cached --stat
// HEAD -- <paths>` AFTER stage but BEFORE commit, which is the only
// point where the cache reflects exactly this commit's contribution.

// The index checks, without a write: every staged path is in `paths`, no staged
// deletion's path was recreated, no path is partly pre-staged. executeMode runs
// them on the whole staging set before its first git write, and again on each
// commit's own files before staging it. Returns the staged deletions among
// `paths`, which `git add` must not be given.
function checkIndex({ repoRoot, paths, stderr }) {
  for (const p of paths) assertSafePath(p);
  // An unresolved conflict cannot be committed, and its stages (1, 2, 3) are
  // not one entry that can be set aside and put back as it was.
  const unmerged = [...new Set(splitZ(gitSync(repoRoot, ['ls-files', '--unmerged', '-z']))
    .map((record) => record.slice(record.indexOf('\t') + 1)))];
  if (unmerged.length > 0) {
    stderr.write(
      `⚠ unmerged path(s) in the index — resolve the conflict first:\n` +
      unmerged.map((p) => `    ${p}`).join('\n') + '\n',
    );
    return { ok: false, reason: 'unmerged-entries', unmerged };
  }
  // PR4 review C1 (Codex Phase 5): `commitStaged`'s `git commit -F` runs
  // without a pathspec, so anything already in the index — even files
  // outside this commit's planned set — would be swept into the commit.
  // That defeats A4's "intersection only unless --include-extra" guarantee
  // and could land an unapproved file in the wrong release-please package
  // commit. Refuse here when the index already holds entries we did not
  // plan for, with an actionable resolution path (git reset HEAD -- <p>
  // to drop the pre-stage, or --include-extra <p> if the user actually
  // wants it in this commit).
  //
  // Uses `-z` to handle paths with spaces / tabs / quotes (PR4 N4-quoted
  // pattern), and `--no-renames` so both ends of a staged rename must be
  // approved (C90): a rename recorded by its new path alone would otherwise
  // carry its old path's deletion into the commit unseen. In a split, the
  // check per commit also catches a path a hook staged after an earlier
  // commit; the later commits' own pre-staged entries are out of the index
  // by then (saveLaterEntries, setAsideEntries).
  const preStaged = listStaged(repoRoot);
  if (preStaged.length > 0) {
    const allowed = new Set(paths);
    const unapproved = preStaged.filter((p) => !allowed.has(p));
    if (unapproved.length > 0) {
      stderr.write(
        `⚠ unapproved pre-staged path(s) detected — refusing to commit them into this ` +
        `package (PR4 review C1; ADR-0028 A4 intersection-only invariant):\n` +
        unapproved.map((p) => `    ${p}`).join('\n') +
        `\n   Resolve with one of:\n` +
        `     git reset HEAD -- ${unapproved.map((p) => JSON.stringify(p)).join(' ')}\n` +
        `       (drop the pre-stage; Phase 7 will then stage only its planned files)\n` +
        `     re-run with --include-extra <path> for each path you DO want in this commit\n` +
        `       (subject to subset-of-extras validation)\n`,
      );
      return { ok: false, reason: 'unapproved-pre-staged', unapproved };
    }
  }
  // C84 — a path the user deleted with `git rm` (or moved away with `git mv`)
  // is committed as staged; `git add` would refuse it ("did not match any
  // files"). When a file was written at the path since, the index and the
  // working tree disagree on whether it exists, which only the user can
  // settle, and the mixed-hunk check cannot see it (to `git diff` the file is
  // untracked, not a difference). `git rm --cached` (stop tracking, keep the
  // file) reads the same way. Presence is by exact name (pathPresent): a
  // case-only `git mv` on a case-insensitive filesystem is a rename, not a
  // recreated path.
  const wanted = new Set(paths);
  const stagedDeletions = listStaged(repoRoot, { deletionsOnly: true }).filter((p) => wanted.has(p));
  // git applies core.precomposeUnicode only on macOS.
  const precompose = process.platform === 'darwin' &&
    gitSync(repoRoot, ['config', '--type=bool', 'core.precomposeunicode'], { allowFailure: true }) === 'true';
  const recreated = stagedDeletions.filter((p) => pathPresent(repoRoot, p, { precompose }));
  if (recreated.length > 0) {
    stderr.write(
      `⚠ staged deletion(s) whose path was recreated in the working tree — refusing to choose ` +
      `between the deletion and the new file (C84):\n` +
      recreated.map((p) => `    ${p}`).join('\n') +
      `\n   Resolve with one of:\n` +
      `     git add -- <path>   (commit the new file instead of the deletion)\n` +
      `     move the new file away   (commit the deletion)\n` +
      `   A \`git rm --cached\` (stop tracking a file you keep) is refused the same way:\n` +
      `   move the file out of the repository for the commit, then put it back.\n`,
    );
    return { ok: false, reason: 'staged-deletion-recreated', recreated };
  }
  const mixed = paths.filter((p) => detectMixedHunk({ repoRoot, path: p }));
  if (mixed.length > 0) {
    stderr.write(
      `⚠ mixed-hunk paths detected (staged content the working tree differs from, which Phase 7's \`git add\` would overwrite): ${mixed.join(', ')}\n` +
      `   Run \`git add --patch <path>\` to finish staging the intended hunks, ` +
      `\`git add -- <path>\` to stage the working tree as it is, ` +
      `or \`git reset HEAD -- <path>\` to clear the pre-stage and let Phase 7 ` +
      `commit the full file delta.\n`,
    );
    return { ok: false, reason: 'mixed-hunk', mixed };
  }
  return { ok: true, stagedDeletions };
}

async function preflightAndStage({ repoRoot, paths, stderr }) {
  const checked = checkIndex({ repoRoot, paths, stderr });
  if (!checked.ok) return checked;
  // A staged deletion is already in the index as approved (C84); everything
  // else is staged from the working tree.
  const deleted = new Set(checked.stagedDeletions);
  const toAdd = paths.filter((p) => !deleted.has(p));
  if (toAdd.length === 0) return { ok: true };
  // Use `--` separator so any path that begins with `-` despite the
  // earlier assertion is still safe at the argv boundary. The catch
  // converts git-add failure into a structured refine-fallback row
  // rather than letting the throw escape (Phase 5 M2 — surface
  // stage-failed reason alongside the existing mixed-hunk /
  // commit-failed reasons). `--` does not stop glob matching:
  // `--literal-pathspecs` does, so an approved path named `*.mjs` never
  // stages an unapproved file it would match.
  //
  // A submodule set to `ignore=all` (in .gitmodules or .git/config) is skipped
  // by `git add`, which still exits 0, so an approved move would stay out of
  // the commit. Submodules are added with `--force`, which for one overrides
  // that setting (git never adds files beneath a submodule, so no ignored file
  // comes with it), and then checked: each must now hold the commit its
  // submodule has checked out, which is what `git add` stages for one.
  try {
    const submodules = submodulePaths(repoRoot, toAdd);
    const plain = toAdd.filter((p) => !submodules.includes(p));
    if (plain.length > 0) gitSync(repoRoot, ['--literal-pathspecs', 'add', '--', ...plain]);
    if (submodules.length > 0) gitSync(repoRoot, ['--literal-pathspecs', 'add', '--force', '--', ...submodules]);
    const unstaged = submodules.filter((p) =>
      gitDiffers(repoRoot, ['--literal-pathspecs', 'diff', '--quiet', '--no-ext-diff', ...SUBMODULE_MOVES, '--', p]));
    if (unstaged.length > 0) {
      throw new Error(`git add left submodule(s) unstaged, the commit each has checked out not in the index: ${unstaged.join(', ')}`);
    }
  } catch (err) {
    return {
      ok: false,
      reason: 'stage-failed',
      message: err.message,
    };
  }
  return { ok: true };
}

// The paths among `paths` that are submodules: the index holds a gitlink for
// the path, and a repository is checked out at it. A gitlink whose path now
// holds a file or a plain directory is not one: `git add` stages that as it is.
function submodulePaths(repoRoot, paths) {
  const wanted = new Set(paths);
  return splitZ(gitSync(repoRoot, ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', ...paths]))
    .filter((record) => record.startsWith('160000 '))
    .map((record) => record.slice(record.indexOf('\t') + 1))
    .filter((p) => wanted.has(p) && checkedOutRepository(join(repoRoot, p)));
}

function checkedOutRepository(dir) {
  try {
    if (!lstatSync(dir).isDirectory()) return false;
    lstatSync(join(dir, '.git'));
    return true;
  } catch {
    return false;
  }
}

// Whether a file (or symlink) now sits at `p` under exactly that name. Each
// component is looked up by its exact name in its parent's listing, not by
// lstat alone: on a case-insensitive filesystem lstat("b.mjs") finds "B.mjs",
// which made a case-only `git mv` read as a recreated path. A directory at
// `p` is not a recreated file (git tracks no directory, and `git add` is not
// given the path), and a component that is not a directory (a file, a
// symlink, which git never tracks beneath) means `p` is absent. lstat, not
// stat: a dangling symlink is still there. A missing component is absent;
// any other error (a parent the user cannot read) throws rather than read as
// absent. With `precompose` (core.precomposeUnicode on macOS, where git reads
// every name it lists in NFC) a name matches in either Unicode normal form, as
// git sees it: an NFD "café.mjs" on disk is the NFC path git deleted.
function pathPresent(repoRoot, p, { precompose = false } = {}) {
  const sameName = precompose
    ? (name, part) => name.normalize('NFC') === part.normalize('NFC')
    : (name, part) => name === part;
  const parts = p.split('/');
  let at = repoRoot;
  for (let k = 0; k < parts.length; k++) {
    const names = listDir(at);
    const found = names === null ? undefined : names.find((name) => sameName(name, parts[k]));
    if (found === undefined) return false;
    at = join(at, found);
    const isDir = lstatSync(at).isDirectory();
    if (k < parts.length - 1 ? !isDir : isDir) return false;
  }
  return true;
}

function listDir(dir) {
  try {
    return readdirSync(dir);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

/**
 * C84 — `git commit` takes the whole index, so in a split commit a path the
 * user staged before Phase 7 ran (a `git rm`, either end of a `git mv`) for a
 * later package would ride into the first commit. Set every later commit's
 * pre-staged entries aside before the first commit, exactly as staged, and put
 * each commit's back (restoreEntries) when its turn comes.
 *
 * Saved as index entries (`ls-files --stage`: mode, blob, stage), and the
 * staged deletions by path, not re-added from the working tree: re-adding
 * loses what the index held, an executable bit under core.filemode=false, a
 * path an ignore rule matches (which `git add` then refuses). Unmerged entries
 * never get here (checkIndex refuses them), so one record per path is exact.
 * `--literal-pathspecs` keeps a path with `*` or `?` from matching others.
 *
 * Saving writes nothing; setAsideEntries makes the one write. When it fails,
 * the caller re-reads the saved paths (savedInIndex) before saying anything
 * about the index, and puts back what it finds set aside; any failure after
 * it puts the entries back too.
 *
 * Returns one { entries, deletions, paths } per commit (empty for the first).
 */
function saveLaterEntries({ repoRoot, commits }) {
  const staged = new Set(listStaged(repoRoot));
  const deferred = commits.map((commit, i) => (i === 0 ? [] : commit.files.filter((p) => staged.has(p))));
  const all = deferred.flat();
  const records = new Map();
  if (all.length > 0) {
    const raw = gitSync(repoRoot, ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', ...all]);
    for (const record of splitZ(raw)) records.set(record.slice(record.indexOf('\t') + 1), record);
  }
  return deferred.map((paths) => ({
    paths,
    entries: paths.filter((p) => records.has(p)).map((p) => `${records.get(p)}\0`).join(''),
    deletions: paths.filter((p) => !records.has(p)),
  }));
}

// The saved paths back to HEAD in the index. Never with an empty list:
// `git reset -q --` alone resets the whole index.
function setAsideEntries({ repoRoot, saved }) {
  const all = saved.flatMap((s) => s.paths);
  if (all.length > 0) gitSync(repoRoot, ['--literal-pathspecs', 'reset', '-q', '--', ...all]);
}

// Whether the index holds every saved path as it was saved: each entry the
// same record (mode, blob, stage), each staged deletion still absent. A git
// that failed may have written the index first (killed after its write), so
// its failure alone says nothing about what the index holds.
function savedInIndex({ repoRoot, saved }) {
  const all = saved.flatMap((s) => s.paths);
  if (all.length === 0) return true;
  const now = new Map();
  const raw = gitSync(repoRoot, ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', ...all]);
  for (const record of splitZ(raw)) now.set(record.slice(record.indexOf('\t') + 1), record);
  return saved.every((s) =>
    splitZ(s.entries).every((record) => now.get(record.slice(record.indexOf('\t') + 1)) === record) &&
    s.deletions.every((p) => !now.has(p)));
}

// What of one commit's set-aside entries is still out of the index.
function pendingOf(saved) {
  return { entries: saved.entries.length > 0, deletions: saved.deletions.length > 0 };
}

// Puts back what is still pending, in two writes, marking each done once it
// returns: a failure between them leaves `pending` naming exactly what is
// still out. Each write is idempotent, so a retry is safe.
function restoreEntries({ repoRoot, saved, pending }) {
  if (pending.entries) {
    gitSync(repoRoot, ['update-index', '-z', '--index-info'], { input: saved.entries });
    pending.entries = false;
  }
  if (pending.deletions) {
    gitSync(repoRoot, ['update-index', '--force-remove', '--', ...saved.deletions]);
    pending.deletions = false;
  }
}

// What is still pending, as text a user can restore by hand. `--literal-pathspecs`:
// a deleted path named like a glob must not unstage the files it matches. A
// path with a newline in it does not survive this line-based form (known
// limit; such a path is refused nowhere else either).
function describeSaved(saved, pending) {
  const lines = [];
  if (pending.entries) {
    lines.push('   staged entries, one per line, for `git update-index --index-info`:');
    for (const e of splitZ(saved.entries)) lines.push(`    ${e}`);
  }
  if (pending.deletions) {
    lines.push('   staged deletions, each for `git --literal-pathspecs rm --cached -q -- <path>`:');
    for (const p of saved.deletions) lines.push(`    ${p}`);
  }
  return lines.join('\n');
}

/**
 * ADR-0028 PR4 A2 — CLI-side wrapper for the idempotent-recovery
 * fast-path. Shells out to `git log` to find marked commits in
 * baseline..HEAD, then to `git show --name-only` for each marked
 * commit's touched-paths list, and finally delegates the pure
 * yes/no to `evaluateLandedRecovery`.
 *
 * Returns the same shape as `evaluateLandedRecovery`. Git failures
 * (e.g. baseline ref not found) fail open with `landed: false` so
 * the caller falls back to the legacy no-changes error rather than
 * incorrectly skipping the commit loop.
 */
function probeLandedRecovery({ repoRoot, baselineHead, workflowId, manifestPaths, maxBuffer = undefined }) {
  // Step 1 — the candidates (workflowCandidateShas), each judged again by
  // the recovery's own rule (recoveryTrailerMatch): one it does not read
  // beyond doubt makes the recovery `ambiguous`, never a match, and a
  // history that cannot be read is `failed`, never "no commits".
  const shas = workflowCandidateShas({ repoRoot, baselineHead, workflowId, maxBuffer });
  if (shas === null) return { landed: false, failed: true, coveredBy: [], missingManifest: manifestPaths };
  if (shas.length === 0) {
    return { landed: false, coveredBy: [], missingManifest: manifestPaths };
  }
  const markedCommits = [];
  for (const sha of shas) {
    const message = gitRead(repoRoot, ['log', '-1', '--format=%B', sha]);
    if (message === null) return { landed: false, failed: true, coveredBy: [], missingManifest: manifestPaths };
    if (!recoveryTrailerMatch(message, workflowId)) return { landed: false, ambiguous: true, coveredBy: [], missingManifest: manifestPaths };
    // Step 2 — per-sha touched-paths list (`commitTouchedPaths`). Both
    // endpoints of a rename count (C90): with rename detection on, only the
    // new path is listed and a manifest that records the old one reads as
    // partial-commit.
    //
    // Supported topology: Phase 7 makes only single-parent commits, and a
    // root commit is never in baseline..HEAD. A marked merge commit (made by
    // hand) shows a combined diff, which can omit paths it touched, so it
    // reads as partial-commit, the safe side.
    const touched = commitTouchedPaths(repoRoot, sha);
    if (touched === null) return { landed: false, failed: true, coveredBy: [], missingManifest: manifestPaths };
    markedCommits.push({ sha, touched });
  }

  return evaluateLandedRecovery({ workflowId, manifestPaths, markedCommits });
}

/**
 * The paths one landed commit touched, for the recovery probe and the landed
 * subject check alike. `git show --name-only --pretty=format:` emits the
 * paths, NUL-delimited under `-z` so a quoted path matches the manifest;
 * `--no-renames` lists both endpoints of a rename (C90), and
 * `--ignore-submodules=none` a moved submodule a configured
 * `diff.ignoreSubmodules` would hide. A read that fails or passes
 * `maxBuffer` is null, which every caller refuses on: never no paths.
 */
export function commitTouchedPaths(repoRoot, sha, { maxBuffer = HISTORY_READ_MAX_BUFFER } = {}) {
  const raw = gitRead(repoRoot, ['show', '--root', '--name-only', '--no-renames', '--ignore-submodules=none', '-z', '--pretty=format:', sha], maxBuffer);
  return raw === null ? null : splitZ(raw);
}

// The paths a landed commit touched, for a check that refuses: a read that
// fails throws.
function landedTouchedPaths(repoRoot, sha) {
  const touched = commitTouchedPaths(repoRoot, sha);
  if (touched === null) throw new Error(`the paths landed commit ${sha.slice(0, 7)} touched cannot be read; nothing was committed`);
  return touched;
}

/**
 * ADR-0063 — what a clean working tree means for this workflow. Evaluated
 * only when the staging branch is `no-changes`; plan, execute and close all
 * call it, so plan's report is what execute and close then do.
 *
 *   recovery  — the ADR-0028 A2 case, on exactly its old condition: commits
 *               carrying this workflow's `Workflow-ID:` trailer landed in
 *               baseline..HEAD and cover the manifest, but the run that made
 *               them stopped before its terminal write. Execute finishes it.
 *   close     — nothing was committed since the workflow began (HEAD is the
 *               baseline head) and the last verb recorded `next_step_kind:
 *               done`: the no-changes close.
 *   blocked   — anything else, with a reason:
 *               git-probe-failed     `git status`, or the history read, failed:
 *                                    clean, or what landed, is unproven;
 *               ambiguous-trailer    a commit names the workflow's id, but
 *                                    not in a trailer the recovery reads
 *                                    beyond doubt (recoveryTrailerMatch);
 *               status-not-clean     `git status` reports a change the change
 *                                    list does not (a staged change the
 *                                    working tree reverted);
 *               no-baseline          no baseline head or HEAD to compare;
 *               partial-commit       marked commits that do not cover the
 *                                    manifest (or an empty manifest);
 *               unmarked-commits     HEAD moved with no marked commit;
 *               start-workflow       an /engineer:start workflow, which its
 *                                    own Phase 7 commits;
 *               next-step-not-done   nothing moved, but the last verb did not
 *                                    say the work needs no commit.
 *
 * A close therefore never follows a commit of this workflow's, and a recovery
 * never follows an empty history: the two stay distinguishable.
 */
export function classifyNoChanges({ repoRoot, frontmatter, manifestPaths, maxBuffer = undefined }) {
  const baselineHead = frontmatter.git_baseline && frontmatter.git_baseline.head;
  const workflowId = frontmatter.workflow_id;
  const base = {
    head_moved: null,
    marked_commits: [],
    missing_manifest: manifestPaths,
  };
  let statusPaths;
  try {
    statusPaths = listStatusPaths(repoRoot);
  } catch {
    return { path: 'blocked', reason: 'git-probe-failed', ...base };
  }
  if (statusPaths.length > 0) {
    return { path: 'blocked', reason: 'status-not-clean', ...base, status_paths: statusPaths };
  }
  const headSha = gitSync(repoRoot, ['rev-parse', 'HEAD'], { allowFailure: true });
  const hasBaseline = typeof baselineHead === 'string' && baselineHead.length > 0;
  if (!hasBaseline || typeof headSha !== 'string' || headSha.length === 0) {
    return { path: 'blocked', reason: 'no-baseline', ...base };
  }
  const headMoved = headSha !== baselineHead;
  const probe = typeof workflowId === 'string' && workflowId.length > 0
    ? probeLandedRecovery({ repoRoot, baselineHead, workflowId, manifestPaths, maxBuffer })
    : { landed: false, coveredBy: [], missingManifest: manifestPaths };
  if (probe.failed) return { path: 'blocked', reason: 'git-probe-failed', ...base, head_moved: headMoved };
  if (probe.ambiguous) return { path: 'blocked', reason: 'ambiguous-trailer', ...base, head_moved: headMoved };
  const facts = {
    head_moved: headMoved,
    marked_commits: probe.coveredBy,
    missing_manifest: probe.missingManifest,
  };
  if (manifestPaths.length > 0 && probe.landed) {
    return { path: 'recovery', reason: null, ...facts };
  }
  if (probe.coveredBy.length > 0) {
    return { path: 'blocked', reason: 'partial-commit', ...facts };
  }
  if (headMoved) {
    return { path: 'blocked', reason: 'unmarked-commits', ...facts };
  }
  // /engineer:start keeps its own Phase 7; a verb run inside it can write a
  // next step, so the close is refused by type, not by a missing field.
  if (frontmatter.workflow_type === 'start') {
    return { path: 'blocked', reason: 'start-workflow', ...facts };
  }
  if (frontmatter.next_step_kind === 'done') {
    return { path: 'close', reason: null, ...facts };
  }
  return { path: 'blocked', reason: 'next-step-not-done', ...facts };
}

const NO_CHANGES_REASONS = {
  'partial-commit':
    'commits carrying this workflow\'s Workflow-ID landed, but they do not cover every commit_manifest path; ' +
    'the rest of the change is gone from the working tree',
  'unmarked-commits':
    'HEAD moved since the workflow began, but no commit carries this workflow\'s Workflow-ID; ' +
    'those commits still need to land',
  'next-step-not-done':
    'nothing was committed, and the last verb did not record next_step_kind done ' +
    '(it asked for a commit, or recorded no next step)',
  'no-baseline': 'the workflow has no baseline head, or HEAD could not be read',
  'git-probe-failed': 'git status or the history since the baseline could not be read, so a clean tree or what this workflow already landed cannot be proven',
  'ambiguous-trailer':
    'a commit since the baseline names this workflow\'s id, but not in a trailer block the recovery reads beyond doubt ' +
    '(exactly `Workflow-ID: <id>` in the message\'s last paragraph); check that commit, and recover or close by hand',
  'status-not-clean':
    'git status still reports changes (for example a staged change the working tree reverted) ' +
    'that the change list does not show',
  'start-workflow': () => `an ${commandPrefix()}start workflow is committed by its own Phase 7, never closed here`,
};

function refuseOwnerGate(frontmatter) {
  if (frontmatter.awaiting_owner_gate === undefined) return;
  throw new Error(
    `owner-gate: ${frontmatter.awaiting_owner_gate} is set (${frontmatter.awaiting_owner_pointer}); ` +
    'resolve it first (ADR-0063 Q2). For staging-set the owner confirms the staging set in an ' +
    `interactive ${commandPrefix()}commit, which clears the gate before it commits.`,
  );
}

function describeNoChanges(noChanges, { autopilot = false } = {}) {
  if (noChanges.path === 'close') {
    // Under autopilot --mode close is refused; --mode autopilot closes (C173).
    return 'the last verb recorded next_step_kind done and nothing was committed: ' +
      (autopilot
        ? 'under autopilot, --mode autopilot closes the workflow without a commit.'
        : `close the workflow without a commit with --mode close (${commandPrefix()}commit does).`);
  }
  const reason = NO_CHANGES_REASONS[noChanges.reason] ?? noChanges.reason;
  return typeof reason === 'function' ? reason() : reason;
}

/**
 * ADR-0028 PR4 A2 — post-commit gate block extracted from executeMode
 * so the idempotent-recovery fast-path can invoke it after deciding
 * that this run's "commit" work is provably done (commits already
 * landed on a prior run, but the workflow never reached set-terminal
 * because a gate failed back then).
 *
 * Mirror of the gate block in executeMode's normal path: P11
 * pending_ensemble, no-active-children, clean-after-commit, P10
 * synchronous writebackParent, P5 setTerminal LAST. `landed` is
 * forwarded back into the result so the caller can render the same
 * landed-commits summary.
 */
async function runPostCommitGates({ workflowPath, repoRoot, flags, stderr, landed }) {
  const freshText = await readFile(workflowPath, 'utf8');
  const { frontmatter: fresh } = parseWorkflowFile(freshText);
  if (!noPendingEnsembleCheck(fresh)) {
    stderr.write(
      `✗ pending_ensemble is non-empty; refusing set-terminal (ADR-0028 §P11).\n` +
      `  Pending entries: ${fresh.pending_ensemble.map((e) => e.run_id).join(', ')}\n` +
      `  Wait for the peer ensemble to settle or run ${commandPrefix()}refine to address.\n`,
    );
    return { ok: false, reason: 'pending_ensemble:non_empty', landed };
  }
  if (!noActiveChildrenCheck(fresh)) {
    stderr.write(
      `✗ child_completions contains an entry without commit/closed_at; refusing set-terminal.\n` +
      `  Address via /orchestrator:done <subtask> or ${commandPrefix()}refine.\n`,
    );
    return { ok: false, reason: 'active-children', landed };
  }
  // C163 A2b (ADR-0069 Decision 2) — the committed comparison of the tree after
  // the workflow's last commit, keyed by that commit, with the members found. A
  // series stopped part way reaches no gate here, so it records nothing and
  // claims nothing (Decision 3). A failure to record never undoes a commit; the
  // landing then reads no record for this commit, which is not comparable.
  try {
    const recorded = await recordCommittedComparison({
      workflowPath, repoRoot, argument: flags['landing-branch'] ?? null, host: flags.host, writer: 'operation',
    });
    if (recorded.recorded && recorded.state === 'different') {
      stderr.write(`⚠ review binding: commit ${recorded.commit} is not the change reviewed (${recorded.failures.map((f) => f.path).join(', ')}): something changed it after admission (a pre-commit hook, for one). The landed comparison will say so.\n`);
    }
  } catch (err) {
    stderr.write(`⚠ review binding: the committed comparison was not recorded (${err.message.split('\n')[0]}).\n`);
  }
  // PR4 review F1 (Phase 5 Angle A+B): use `-z` for parity with the
  // Layer-1 clean-baseline parser (state.mjs runCleanBaselineCheck).
  // Plain `--porcelain=v1` C-quotes paths containing spaces / tabs /
  // quotes, which would surface as e.g. `"a b.md"` and confuse the
  // surfaced-paths block below. `-z` emits raw bytes with a NUL
  // terminator per entry; we split on NUL and drop the trailing empty
  // chunk.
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
  // differently per machine. Dirty/clean is unaffected either way (both non-empty);
  // only listing granularity narrows for those users.
  // A moved submodule is not clean whatever the user's ignore setting
  // (SUBMODULE_MOVES): under `all` git status would hide one this commit left
  // out, and the run would report success without it. A status git could not
  // read is not a clean one: a clean tree has to be proven (listStatusPaths).
  let surfacedEntries;
  try {
    surfacedEntries = statusRecords(repoRoot).flat();
  } catch (err) {
    stderr.write(
      `✗ could not read the working tree's status after commit; refusing set-terminal.\n` +
      `  ${err.message.split('\n').join('\n  ')}\n` +
      `  Re-run once git can read it; the landed commits are kept.\n`,
    );
    return { ok: false, reason: 'unclean-after-commit', landed };
  }
  if (surfacedEntries.length > 0) {
    stderr.write(
      `✗ working tree is not clean after commit; refusing set-terminal.\n` +
      `  Surfaced:\n` +
      surfacedEntries.map((l) => `    ${l}`).join('\n') +
      `\n  Resolve via ${commandPrefix()}refine or commit the remainder manually.\n`,
    );
    return { ok: false, reason: 'unclean-after-commit', landed };
  }
  // P10 — synchronous parent writeback. Skipped when this workflow has
  // no orchestrator parent linkage (direct /engineer:start invocation).
  //
  // ADR-0062 §Decision 2: this notes the terminal commit on the macro and
  // binds ownership; it does not complete the subtask. The commit made here
  // is on the subtask branch, and a squash or rebase merge lands a different
  // one, which /orchestrator:done records after the merge. The orchestrator
  // writes nothing when the note for this commit already exists, so a rerun
  // after a later gate failure (the A2 fast path) calls it again safely, and
  // the Stop hook repeats it as a backstop. The `parent_writeback_at`
  // write-ahead marker (ADR-0028 §P10) records that P10 tried; it no longer
  // gates the call.
  const parentLinked =
    typeof fresh.parent_workflow === 'string' &&
    fresh.parent_workflow.length > 0 &&
    typeof fresh.originating_subtask === 'string' &&
    fresh.originating_subtask.length > 0;
  // Parent linkage is dispatch_target's (ADR-0066 Decision 3): with it off,
  // the keys are opaque data and nothing is written back.
  if (parentLinked && capabilityOn('dispatch_target')) {
    const { writebackParent, dispatchExpectation } = await import('./parent-writeback.mjs');
    const commitSha = gitSync(repoRoot, ['rev-parse', 'HEAD']);
    await setParentWritebackMarker({
      workflowPath, host: flags.host, at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    });
    const wbResult = await writebackParent({
      repoRoot,
      parentWorkflowId: fresh.parent_workflow,
      // ADR-0067 Decision 3 — tried first; absent on an older child.
      parentWorkflowPath: fresh.parent_workflow_path,
      originatingSubtaskId: fresh.originating_subtask,
      engineerWorkflowId: fresh.workflow_id,
      commit: commitSha,
      host: flags.host,
      // ADR-0067 Decision 4, item 5 — the subtask is bound to this workflow
      // only while it is the one it was dispatched for.
      expectDispatch: dispatchExpectation(fresh),
      stderr,
    });
    if (wbResult && wbResult.ok === false) {
      await clearParentWritebackMarker({ workflowPath, host: flags.host });
      stderr.write(
        `⚠ parent-writeback failed but Phase 7 will continue: ${wbResult.reason}\n` +
        `  The Stop hook sends the same note again; either way the subtask is ` +
        `completed by /orchestrator:done after its pull request merges.\n`,
      );
    }
  }
  // For a macro subtask the next step is the merge, then /orchestrator:done
  // (ADR-0062); the engineer workflow itself archives at the next Stop.
  const doneCommand = `${flags.host === 'codex' ? '$' : '/'}orchestrator:done ${fresh.originating_subtask}`;
  await setTerminal({
    workflowPath,
    host: flags.host,
    terminalPhase: 'commit-complete',
    terminalMarker: true,
    nextAction: parentLinked
      ? `Open and merge the pull request, then run ${doneCommand}`
      : 'archive',
    event: 'updated',
    // ADR-0031 amendment — Phase 7 commit is a production completion entry
    // point; fire the session-handoff sidecar (after the terminal write).
    emitHandoff: true,
    // ADR-0067 Decision 1(a) — the slot and the git facts are this checkout's.
    checkout: repoRoot,
  });
  return { ok: true, landed };
}

/**
 * ADR-0028 PR4 A2 — thin wrapper used by the fast-path branch so the
 * caller-side does not have to reconstruct the post-commit-gate
 * envelope or remember to honor the landedSummary alias.
 */
async function runPostCommitGatesOnly({
  workflowPath, repoRoot, frontmatter: _frontmatter, flags, stderr, landedSummary,
}) {
  return runPostCommitGates({
    workflowPath,
    repoRoot,
    flags,
    stderr,
    landed: landedSummary,
  });
}

/**
 * ADR-0068 Decision 2, item 7 (N4) — the commit's operation, opened by
 * beginCommit, runs on through the terminal write to the archive and the parent
 * note after it, which the Stop hook ends. A commit that refuses before its
 * terminal write (a gate, a hook, a subject: a result that is not ok) has made
 * its last write, so it ends its operation `id` here, and running the commit
 * again opens another; an earlier attempt's landed commits stay. One stopped
 * by an error (a throw, a kill) is left open for the owner to clear
 * (`writer-clear`, Decision 2, item 7): nothing here can tell what it left.
 */
async function underCommitOperation({ workflowPath, flags, stderr, id = null }, fn) {
  const result = await fn();
  if (result?.ok !== true) await endCommitOperation({ workflowPath, flags, stderr, id });
  return result;
}

async function endCommitOperation({ workflowPath, flags, stderr, id = null }) {
  try {
    await endChildOperation({ workflowPath, kind: 'commit', id, host: flags.host });
  } catch (err) {
    stderr.write(`⚠ the commit's operation stays open on ${workflowPath}: ${err.message}\n`);
  }
}

async function commitStaged({ repoRoot, subject, body, stderr }) {
  // git commit -F message-file. We pass subject + body as a single
  // file because git rejects `-m` and `-F` together (Phase 5 e2e
  // smoke caught the prior `-m subject -F body` combination). The
  // file contains the subject line, a blank separator, and the body
  // — matching git's standard "summary, blank, details" commit
  // message layout. The temp file isolates multi-line / special-char
  // bodies from shell escape rules.
  const tmpDir = await mkdtemp(join(tmpdir(), 'phase7-body-'));
  const msgPath = join(tmpDir, 'COMMIT_EDITMSG');
  try {
    const trimmedBody = (body ?? '').replace(/^\s+|\s+$/g, '');
    const message = trimmedBody.length > 0 ? `${subject}\n\n${trimmedBody}\n` : `${subject}\n`;
    await writeFile(msgPath, message);
    try {
      // `--cleanup=verbatim` whatever commit.cleanup says: the message lands
      // as composed (a body line opening with '#' is kept, nothing else is
      // folded), so what the body rules passed is what the commit holds.
      gitSync(repoRoot, ['commit', '--cleanup=verbatim', '-F', msgPath]);
      // A commit-msg hook may still change it: the commit stands, and the
      // change is reported.
      // The stored message exactly: the commit object after its header's
      // blank line (`log --format=%B` adds framing newlines of its own).
      let landed = null;
      try {
        const raw = execFileSync('git', ['cat-file', 'commit', 'HEAD'], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        const at = raw.indexOf('\n\n');
        landed = at >= 0 ? raw.slice(at + 2) : null;
      } catch {
        landed = null;
      }
      if (landed !== null && landed !== message) {
        stderr.write('⚠ the commit message that landed differs from the one composed (a commit-msg hook changed it); check it with git log -1.\n');
      }
      return { ok: true };
    } catch (err) {
      // Pre-commit / commit-msg hook failures land here. ADR §P4: both
      // produce the same refine-fallback outcome.
      return {
        ok: false,
        reason: 'commit-failed',
        message: err.message,
      };
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

// ADR-0073 Decision 3, exit (c) — beginCommit admits a new commit again under
// the workflow's lock, and refuses it there (RefineHeldError) when a hold was
// recorded after the early check: nothing was written, and the refusal is the
// early check's.
async function executeMode(args) {
  try {
    return await executeModeAdmitted(args);
  } catch (err) {
    if (err instanceof RefineHeldError) return refineHeldResult(err.refusal, args.stderr);
    throw err;
  }
}

async function executeModeAdmitted({
  workflowPath,
  repoRoot,
  frontmatter,
  flags,
  stderr,
}) {
  // ADR-0074 Decision 5, item 2 (C1) — a basis that moved is refused here,
  // read only, before the review admission (which may fetch) and any write;
  // the first write (beginCommit) compares it again under the workflow's lock.
  await precheckBasis(workflowPath, flags);
  // ADR-0063 Q2 — a commit never crosses an owner gate. For staging-set the
  // owner confirms the set and /engineer:commit clears the gate first.
  refuseOwnerGate(frontmatter);
  // C163 A1b (ADR-0028, implementation note of 2026-11-07) — interactively a
  // review outcome that holds the commit back (failed, degraded, unavailable,
  // malformed or unknown, with no acceptance of the owner's for this tree) is
  // a warning, and the commit goes on: the user decided at plan time, where
  // the plan named it (`review_hold`), and this line records it was still so.
  // Under autopilot it is refused at admission below (heldReviewRefusal), on
  // the commit and recovery paths.
  if (flags['autopilot-subjects'] !== true) {
    // The staging set this execute derives below, so the warning narrows by
    // the comparison of the tree it commits (critique of 2026-11-08, MAJOR 3).
    const staging = commitStagingSet({
      repoRoot,
      frontmatter,
      includeExtras: Array.isArray(flags['include-extra']) ? flags['include-extra'] : [],
      acceptCurrentTree: flags['accept-current-tree'] === true || process.env.ACCEPT_CURRENT_TREE === '1',
    });
    const binding = await reviewBindingCheck({ workflowPath, repoRoot, frontmatter, paths: staging, argument: flags['landing-branch'] ?? null, refresh: false });
    const held = reviewHoldText(await reviewGateCheck({ workflowPath, repoRoot, frontmatter, binding }), { workflowPath });
    if (held) stderr.write(`⚠ review: ${held}. Interactively this is a warning; under autopilot the commit is refused.\n`);
  }
  // Re-derive everything (do NOT trust caller-supplied plan; planMode
  // is informational, executeMode is authoritative).
  const acceptCurrentTree =
    flags['accept-current-tree'] === true ||
    process.env.ACCEPT_CURRENT_TREE === '1';
  const gitChanges = computeGitChanges(repoRoot);
  const manifest = Array.isArray(frontmatter.commit_manifest)
    ? frontmatter.commit_manifest
    : [];
  for (const entry of manifest) {
    if (!entry || typeof entry !== 'object') {
      throw new Error(`commit_manifest entry is not an object: ${JSON.stringify(entry)}`);
    }
    assertSafePath(entry.path);
  }
  const manifestPaths = manifest.map((e) => e.path);
  // ADR-0028 PR4 A4 — forward the user-confirmed extras opt-in list
  // (subset of the plan-mode extras report). Empty list preserves the
  // pre-PR4 intersection-only behavior; populated list unions only the
  // listed paths back into the staging set. assertSafePath defends
  // against pathspec injection — every entry the user types must clear
  // the same `git add`-safety gate as a manifest entry.
  const includeExtras = Array.isArray(flags['include-extra'])
    ? flags['include-extra']
    : [];
  for (const p of includeExtras) assertSafePath(p);
  const branchDecision = decideStagingBranch({
    gitChanges,
    manifestPaths,
    acceptCurrentTree,
    includeExtras,
  });
  // A5 — same self-detection as plan-mode (the in-repo strict path
  // throws on malformed/missing release-please-config.json so the
  // ADR-0016 routing convention cannot silently degrade). Read before the
  // recovery path too, whose landed subjects are checked against it.
  const strictPackageMap = await isAgenticPluginsRepo(repoRoot);
  const packageMap = await readPackageMap(
    join(repoRoot, 'release-please-config.json'),
    { strict: strictPackageMap },
  );
  // ADR-0028 §P6, note of 2026-11-04 — under autopilot a subject that does
  // not fit its change is refused before anything is written; interactively
  // it is a warning with the corrected subject. Set only by autopilotMode: a
  // CLI flag value is a string, never `true`.
  const enforceSubjects = flags['autopilot-subjects'] === true;
  const topicCut = enforceSubjects ? truncatedTopic(frontmatter) : null;
  if (branchDecision.branch === 'no-changes') {
    // ADR-0028 PR4 A2 — idempotent-recovery fast-path.
    //
    // Scenario: first run committed everything but a post-commit gate
    // (P11 pending_ensemble, no-active-children, clean-after-commit, P10
    // writeback) failed BEFORE setTerminal could write. The commit
    // landed; the workflow is still active. The user clears the gate
    // (e.g. settles pending_ensemble) and reruns /engineer:start. The
    // working tree is now clean because the commit already swept it —
    // throwing `no-changes` here would leave the workflow permanently
    // un-terminated.
    //
    // Recovery decision: if a marked commit (carrying
    // `Workflow-ID: <id>`) exists in baseline..HEAD AND the union of
    // its touched paths covers every commit_manifest entry, the commit
    // work is provably already done. Skip the commit loop, fall
    // through to the post-commit gate block (lines below), and let
    // setTerminal close the workflow.
    //
    // Pre-PR4 workflows lack the Workflow-ID trailer, so the fast-path
    // does not fire for them — they keep the original throw and
    // require /engineer:resume archive (the documented manual path).
    //
    // ADR-0063 — classifyNoChanges holds that condition unchanged (its
    // `recovery` path); every other clean tree still throws here, and
    // the no-changes close is a separate mode (`--mode close`).
    const noChanges = classifyNoChanges({ repoRoot, frontmatter, manifestPaths });
    if (noChanges.path === 'recovery') {
      const workflowId = frontmatter.workflow_id;
      // The landed commits are what this recovery finishes, so their subjects
      // are checked as a commit made here would be, before any write. A
      // refusal comes before the fast-path's banner (C173), which would
      // announce gates this run never reaches.
      const landedFailures = landedSubjectProblems({ repoRoot, shas: noChanges.marked_commits, packageMap, topicCut });
      if (landedFailures.length > 0) {
        reportSubjectProblems({ failures: landedFailures, enforce: enforceSubjects, stderr, landed: true });
        if (enforceSubjects) return { ok: false, reason: 'subject-refused', landed: [] };
      }
      stderr.write(
        `ℹ A2 fast-path: commits for workflow_id=${workflowId} already landed ` +
        `(${noChanges.marked_commits.length} commit${noChanges.marked_commits.length === 1 ? '' : 's'}: ` +
        `${noChanges.marked_commits.map((s) => s.slice(0, 7)).join(', ')}). ` +
        `Skipping commit loop; running post-commit gates + set-terminal.\n`,
      );
      noteUnusedBodies(flags, stderr, 'this workflow\'s commits already landed');
      // Fall through to the post-commit gate block below WITHOUT
      // entering the commit loop. `landed` is intentionally empty
      // here — the gates only check workflow state, not what landed
      // this invocation, so an empty list is safe and accurate
      // (nothing landed THIS run).
      //
      // C163 A1b — under autopilot the recovery is admitted only past a usable
      // review, read again here, just before its first write.
      const recovering = await reviewAdmission({ workflowPath, repoRoot, stderr, flags, paths: [], enforce: enforceSubjects });
      if (recovering) return recovering;
      // ADR-0063 — non-terminal until the gates pass, as in the loop below.
      const begun = await beginCommit({ workflowPath, host: flags.host, admit: false, ...commitBasis({ flags, repoRoot, paths: [] }) });
      const recovered = await underCommitOperation({ workflowPath, flags, stderr, id: begun.operation }, () => runPostCommitGatesOnly({
        workflowPath,
        repoRoot,
        frontmatter,
        flags,
        stderr,
        landedSummary: noChanges.marked_commits.map((s) => `${s} (prior run)`),
      }));
      return { ...recovered, checks: checksOf(begun, { projection: true }) };
    }
    throw new Error(
      'no-changes: working tree is clean and there is nothing to commit. ' +
      `Phase 7 cannot fire on an empty diff. ${commandPrefix()}resume archive may be the right action. ` +
      `(${noChanges.path}${noChanges.reason ? `/${noChanges.reason}` : ''}: ${describeNoChanges(noChanges)})`,
    );
  }
  // ADR-0073 Decision 3, exit (c) — a new commit after an incomplete refine
  // run is the owner's: refused here, read only and before anything is
  // written or the staging set is put to the user, and again under the first
  // write's lock (beginCommit).
  const refineHeld = await refineAdmission({ workflowPath, stderr });
  if (refineHeld) return refineHeld;
  if (branchDecision.askUser && !(flags['confirm-non-interactive'] === true || flags['non-interactive'] === true)) {
    throw new Error(
      `ask-user-required: staging branch '${branchDecision.branch}' requires user ` +
      'confirmation. The agent must confirm with the user and then re-run with ' +
      '--confirm-non-interactive (or pass ACCEPT_CURRENT_TREE=1 to bypass).',
    );
  }
  const stagingSet = branchDecision.stagingSet;
  const routes = detectCrossPackageRoutes(stagingSet, packageMap);
  const shape = commitShapeFor({
    classification: routes.classification,
    perPackageCommits: routes.perPackageCommits,
    docsCommit: routes.docsCommit,
  });
  if (shape.commits.length === 0) {
    throw new Error('empty-shape: nothing to commit after classification.');
  }
  // CC enforcement (P13): in-repo strictCC default = true via
  // .agentic-plugins/config.toml; otherwise lenient. The CLI flags
  // --strict-cc / --lenient-cc override.
  const phase7Config = await readPhase7Config(repoRoot);
  let strictCC = phase7Config.strictCC;
  if (flags['strict-cc'] === true) strictCC = true;
  if (flags['lenient-cc'] === true) strictCC = false;
  // Under autopilot strict whatever the flags: a subject that is not a
  // conventional commit is refused, never committed with a warning.
  if (enforceSubjects) strictCC = true;

  // Compose body context once (shared across split commits per P1 —
  // original_request + ensemble summary are workflow-level, not
  // per-commit). The diffStat is per-commit evidence per ADR-0028 PR4
  // N1 and is computed inside the loop right after stage, so split
  // commits each carry the diff for the files THEY actually contain
  // (the previous worktree-wide `git diff --stat HEAD` mis-attributed
  // every split commit's body to the entire worktree change set).
  const ensembleSummary = pickLatestEnsembleSummary(frontmatter);

  // Per-commit pass with P2 partial-split recovery. Each iteration:
  //   1. pick + validate the subject (PR4 N2 single-line + CC gate)
  //   2. preflight + stage (PR4 N1 split — mixed-hunk MUST run before
  //      `git add` per Codex A3, so it lives in step 2 not after)
  //   3. compute per-commit diffStat from the just-staged cache and
  //      compose this commit's body
  //   4. commit
  const suggested = flags['suggested-subjects'] === true;
  if (suggested && (typeof flags.subject === 'string' || flags['subject-pkg'].length > 0)) {
    throw new Error('--suggested-subjects excludes --subject and --subject-pkg, and their -file forms.');
  }
  // Every subject is chosen and checked before anything is written, so a bad
  // subject flag leaves the workflow as it was.
  const subjects = shape.commits.map((commit) => {
    // ADR-0063 — --suggested-subjects takes plan mode's own suggestion for
    // each commit, single or split, so the subject never passes a shell.
    const subject = suggested
      ? inferSubject({ packageKey: commit.package, frontmatter, packageMap, files: commit.files })
      : pickSubjectForCommit({
        commit,
        flags,
        requiresSplit: shape.requiresSplit,
        autopilot: enforceSubjects,
      });
    assertSingleLineSubject(subject, '--suggested-subjects');
    checkSubjectAgainstCC({ subject, strictCC, stderr });
    return subject;
  });
  // ADR-0028 §P6, note of 2026-11-04 — each subject against the files of the
  // commit it heads (a non-conventional one is CONVENTIONAL_COMMIT_RE's to
  // report, above), and under autopilot against the topic cut short, which
  // says what was asked rather than what the change does.
  const failures = [];
  shape.commits.forEach((commit, i) => {
    const label = `commit ${i + 1}/${shape.commits.length}, package=${commit.package ?? 'docs'}`;
    const parsed = parseCommitSubject(subjects[i]);
    if (parsed === null) return;
    const verdict = checkSubjectRule({
      subject: subjects[i],
      rule: subjectRule({ packageKey: commit.package, files: commit.files, packageMap }),
    });
    const problems = [...verdict.problems, ...topicCutProblem(subjects[i], topicCut)];
    if (problems.length > 0) failures.push({ label, subject: subjects[i], problems, ...correctionOf(subjects[i], verdict, topicCut) });
  });
  // A retry after a partial commit: this workflow's commits that already
  // landed are part of what it lands, so they are checked as the recovery
  // path checks them.
  const landedFailures = landedSubjectProblems({
    repoRoot, shas: markedCommitShas({ repoRoot, frontmatter }), packageMap, topicCut,
  });
  // The landed commits' report comes last: under autopilot a landed failure
  // is the owner's, so its report/stop instruction ends the refusal, and the
  // subjects still to commit get no "run the step again" tail of their own.
  if (failures.length > 0) {
    reportSubjectProblems({
      failures, enforce: enforceSubjects, stderr,
      tail: !(enforceSubjects && landedFailures.length > 0),
    });
  }
  if (landedFailures.length > 0) {
    reportSubjectProblems({ failures: landedFailures, enforce: enforceSubjects, stderr, landed: true });
  }
  if (enforceSubjects && (failures.length > 0 || landedFailures.length > 0)) {
    return { ok: false, reason: 'subject-refused', landed: [] };
  }
  // W8 (ADR-0028 §P1 note of 2026-11-11) — the bodies the worker wrote, each
  // matched to its commit and checked against its subject (and under
  // autopilot against the topic) before anything is written. A body that was
  // given is the author's: a refusal stands interactively too.
  const picked = pickBodiesForShape({
    shape,
    bodies: flags[BODIES],
    landedKeys: () => landedCommitKeys({ repoRoot, frontmatter, packageMap }),
  });
  const bodyProblems = [...picked.problems];
  picked.bodies.forEach((body, i) => {
    if (body === null) {
      // W8 stage (b) — the runbook that writes the bodies asks for one per
      // commit; a commit it left without one is refused, not composed.
      if (flags['require-body'] === true) {
        bodyProblems.push(
          `commit ${i + 1}/${shape.commits.length} (package=${commitKey(shape.commits[i])}) has no body: ` +
          (shape.requiresSplit
            ? `pass --body-pkg-file ${commitKey(shape.commits[i])}=<file>`
            : 'pass --body-file <file>'),
        );
      }
      return;
    }
    const problems = checkBodyText({ body, subject: subjects[i], originalRequest: enforceSubjects ? (frontmatter.original_request ?? '') : null });
    for (const p of problems) bodyProblems.push(`the body of commit ${i + 1}/${shape.commits.length} (package=${commitKey(shape.commits[i])}): ${p}`);
  });
  for (const note of picked.notes) stderr.write(`ℹ ${note}.\n`);
  if (bodyProblems.length > 0) {
    stderr.write(
      `✗ the commit body is refused: nothing was committed and nothing was written.\n` +
      bodyProblems.map((p) => `  - ${p}\n`).join('') +
      '  Write the body file anew — what the commit changes and why, with no trailer or conventional-headline line — and run the commit again.\n',
    );
    return { ok: false, reason: 'body-refused', landed: [] };
  }
  // C163 A1b (critique of 2026-11-07, MAJOR 1) — under autopilot the commit
  // is admitted only past a usable review, read again from the workflow file
  // here, just before the first write and the staging: an outcome recorded
  // while the plan was made is seen. What a writer records after this read,
  // while the commit runs, is not (ADR-0028 note, Limits).
  // C163 A2b (ADR-0069 Decision 3) — and past a comparison of the whole series
  // with its reviews, from the tree its last commit will hold.
  const admitted = await reviewAdmission({
    workflowPath, repoRoot, stderr, flags, paths: shape.commits.flatMap((c) => c.files), enforce: enforceSubjects,
  });
  if (admitted) return admitted;
  // ADR-0063 — the workflow is not terminal while it is being committed: an
  // inherited terminal marker (an interactive verb's) with HEAD moved by a
  // first split commit would let the Stop hook archive a half-committed
  // workflow. Phase 7's terminal write after the gates turns it back on.
  const begun = await beginCommit({ workflowPath, host: flags.host, ...commitBasis({ flags, repoRoot, paths: stagingSet }) });
  const committed = await underCommitOperation({ workflowPath, flags, stderr, id: begun.operation }, () => commitAll({
    // The workflow as beginCommit admitted it under its lock: the commits
    // are composed from it, never from the read before the lock.
    workflowPath, repoRoot, frontmatter: begun.frontmatter, flags, stderr, shape, subjects, bodies: picked.bodies, ensembleSummary,
  }));
  return { ...committed, checks: checksOf(begun, { projection: true }) };
}

// ADR-0074 Decision 5, item 2 (C1) — what beginCommit compares for a
// continued commit: the workflow's basis (--expect-revision, --expect-digest)
// and the projection the plan printed (--expect-projection) for the staging
// set this execute commits (`paths`; none on the recovery path, which lands
// nothing new and so compares HEAD's tree). Read before the first write: a
// malformed or half-given basis is refused with nothing written.
function commitBasis({ flags, repoRoot, paths }) {
  const out = {};
  const basis = cliFirstWriteBasis(flags);
  if (basis !== undefined) out.basis = basis;
  const expected = cliProjection(flags);
  if (expected !== undefined) out.projection = { repoRoot, paths, expected };
  return out;
}

// The --expect-projection a mode was given, or undefined: a sha256, and never
// beside --include-extra. Plan projects the staging set it previews, which
// takes no extra (an extra is the owner's choice, and a check that finds the
// staging set needs the owner stops before any commit), so a projection with
// extras could never match; it is refused before anything is written.
function cliProjection(flags) {
  const expected = flags['expect-projection'];
  if (expected === undefined) return undefined;
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error('--expect-projection is not a sha256 digest; nothing was written');
  if (Array.isArray(flags['include-extra']) && flags['include-extra'].length > 0) {
    throw new Error('--expect-projection projects the staging set plan previews, which takes no --include-extra: a staging set the owner widened is not a continued commit; nothing was written');
  }
  return expected;
}

// What a mode's first write compared, for the result: the workflow's basis
// and the commit's projection, each true only where that write compared it.
function checksOf(written, { projection = false } = {}) {
  return { basis: written?.basisChecked === true, projection: projection && written?.projectionChecked === true };
}

// Read only, before any scan or write: a moved basis is refused here, and the
// first write compares it again under the workflow's lock (a write landing in
// between is caught there).
async function precheckBasis(workflowPath, flags) {
  const basis = cliFirstWriteBasis(flags);
  cliProjection(flags);
  if (basis !== undefined) {
    const read = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    assertFirstWriteBasis(read.frontmatter, read.body, basis, workflowPath);
  }
  return basis;
}

// The keys (a package, or `docs`) this workflow's commits that already landed
// in baseline..HEAD route to, as a split commit of them would be keyed.
function landedCommitKeys({ repoRoot, frontmatter, packageMap }) {
  const keys = new Set();
  for (const sha of markedCommitShas({ repoRoot, frontmatter })) {
    const routes = detectCrossPackageRoutes(landedTouchedPaths(repoRoot, sha), packageMap);
    for (const c of routes.perPackageCommits) keys.add(c.package);
    if (routes.docsCommit || routes.perPackageCommits.length === 0) keys.add('docs');
  }
  return keys;
}

// A body passed to a path that commits nothing new (the A2 recovery, the
// no-changes close) is not used: what landed is never rewritten.
function noteUnusedBodies(flags, stderr, why) {
  const bodies = flags[BODIES];
  if (bodies && (bodies.single !== null || bodies.byPackage.size > 0)) {
    stderr.write(`ℹ the body files given are not used: ${why}, and a landed commit is never rewritten.\n`);
  }
}

// The commits of an executeMode after its beginCommit, then the post-commit
// gates and the terminal write.
async function commitAll({ workflowPath, repoRoot, frontmatter, flags, stderr, shape, subjects, bodies = [], ensembleSummary }) {
  // ADR-0072 Decision 2, item 3 — workflow-level, as the summary is: every
  // commit of a split lists the findings deferred at the critique cap.
  // A record that cannot be read (an unexpected read error) lists nothing,
  // and says so: the landing pull request reads the record again.
  let deferredLimits = null;
  try {
    deferredLimits = deferredAtCapLimits(await readCritiqueOutcome({ workflowPath }));
  } catch (err) {
    stderr.write(`⚠ the critique outcome could not be read (${err?.message ?? err}); no finding deferred at the critique cap is listed in the commit body.\n`);
  }
  // ADR-0073 Decision 5, item 2 — and the limits a refine run left, from the
  // workflow as beginCommit admitted it under its lock (a record it cannot
  // read was refused there, before any write), never read again: a record
  // changed since is not this commit's, and one that cannot be read is never
  // listed as none.
  const refineLimits = refineLimitsOf(frontmatter);
  if (refineLimits === null) throw new Error('commitAll: the admitted code limits record cannot be read; nothing is committed (ADR-0073 Decision 5, item 2)');
  const landed = [];
  // C84 — the whole staging set is checked before the first git write, so a
  // refusal in a later package's files (an unapproved, recreated or partly
  // staged path) commits nothing, and the index is left as it was.
  const preflight = checkIndex({ repoRoot, paths: shape.commits.flatMap((c) => c.files), stderr });
  if (!preflight.ok) {
    stderr.write(
      `\n✗ phase7-commit refused before any commit: ${preflight.reason}. Nothing was committed or staged.\n` +
      `\nRecommended action: ${commandPrefix()}refine "${preflight.reason}" — resolve it as above and re-run.\n`,
    );
    return { ok: false, reason: preflight.reason, landed };
  }
  const saved = saveLaterEntries({ repoRoot, commits: shape.commits });
  const pending = saved.map(pendingOf);
  const isPending = (k) => pending[k].entries || pending[k].deletions;
  // On any failure after the set-aside, a later commit's entries go back to
  // the index (landed commits stay), so a rerun sees the same pending set.
  // What cannot be put back is printed, and only that.
  const restorePending = () => {
    for (let k = 0; k < saved.length; k++) {
      if (!isPending(k)) continue;
      try {
        restoreEntries({ repoRoot, saved: saved[k], pending: pending[k] });
      } catch (err) {
        stderr.write(
          `✗ could not put back the staged entries set aside for commit ${k + 1} (${err.message.split('\n')[0]}); ` +
          `restore them by hand:\n${describeSaved(saved[k], pending[k])}\n`,
        );
      }
    }
  };
  // The set-aside is one `git reset`. Its failure does not show what the index
  // holds (a git killed after its write fails too), so the saved paths are
  // read again: the user is told the index is as it was only when it is, and
  // otherwise the entries are put back first, and anything still out printed.
  try {
    setAsideEntries({ repoRoot, saved });
  } catch (err) {
    const intact = () => {
      try {
        return savedInIndex({ repoRoot, saved });
      } catch {
        return false;
      }
    };
    let state = 'the index is as it was';
    if (!intact()) {
      restorePending();
      if (saved.some((_, k) => isPending(k))) {
        state = 'git changed the index before it failed, and the set-aside entries are not all back (see above)';
      } else if (intact()) {
        state = 'git changed the index before it failed; the set-aside entries were put back, and the index is as it was';
      } else {
        state = 'git changed the index before it failed; the set-aside entries were put back, but the saved paths do not read as they were saved';
      }
    }
    stderr.write(
      `\n✗ phase7-commit could not set the later commits' staged entries aside ` +
      `(${err.message.split('\n')[0]}). Nothing was committed, and ${state}.\n` +
      `\nRecommended action: resolve the git error (a stale .git/index.lock, for one) and re-run the commit.\n`,
    );
    return { ok: false, reason: 'index-set-aside-failed', landed };
  }
  // One commit of the split; null once it landed, else the failure.
  const commitOne = async (i) => {
    const commit = shape.commits[i];
    const subject = subjects[i];

    const failHere = (result) => {
      restorePending();
      // P2 + P4 refine fallback. Surface what landed and what failed.
      stderr.write(
        `\n✗ phase7-commit aborted at commit ${i + 1}/${shape.commits.length} ` +
        `(package=${commit.package ?? 'docs'}): ${result.reason}\n` +
        (result.message ? `   ${result.message.split('\n').join('\n   ')}\n` : '') +
        `\nLanded commits (preserved):\n` +
        landed.map((c) => `  - ${c}`).join('\n') +
        `\n\nRemaining commits to land manually or via ${commandPrefix()}refine:\n` +
        shape.commits.slice(i).map((c, k) => `  ${k + 1}. package=${c.package ?? 'docs'} files=${c.files.length}`).join('\n') +
        `\n\nRecommended action: ${commandPrefix()}refine "${result.reason}" — address the ` +
        `failure (subject edit, hook compliance, hunk split) and re-run ${commandPrefix()}start ` +
        `which will resume at Phase 7.\n`,
      );
      return { ok: false, reason: result.reason, landed };
    };

    // This commit's set-aside entries go back first; the checks below then
    // see the index as the user staged it for this package.
    if (isPending(i)) {
      try {
        restoreEntries({ repoRoot, saved: saved[i], pending: pending[i] });
      } catch (err) {
        return failHere({ reason: 'index-restore-failed', message: err.message });
      }
    }

    const stageResult = await preflightAndStage({
      repoRoot,
      paths: commit.files,
      stderr,
    });
    if (!stageResult.ok) return failHere(stageResult);

    // PR4 N1 — `git diff --cached --stat` (no HEAD arg → defaults to
    // HEAD vs index) reports exactly the paths just staged. Restrict
    // to commit.files via `-- <paths>` so even if the user had unrelated
    // staged hunks pre-loop, this commit's body only documents its own.
    const diffStat =
      gitSync(repoRoot, ['--literal-pathspecs', 'diff', '--cached', '--stat', '--', ...commit.files], { allowFailure: true }) ?? '';
    const body = composeBody({
      originalRequest: frontmatter.original_request,
      diffStat,
      ensembleSummary,
      // PR4 A2 — embed Workflow-ID so the idempotent-recovery fast-path
      // can identify this commit as belonging to the workflow on a
      // future rerun.
      workflowId: frontmatter.workflow_id,
      // W8 — the body the worker wrote for this commit, when it wrote one.
      intendedBody: bodies[i] ?? null,
      deferredLimits,
      refineLimits,
    });

    const commitResult = await commitStaged({
      repoRoot,
      subject,
      body,
      stderr,
    });
    if (!commitResult.ok) return failHere(commitResult);

    const sha = gitSync(repoRoot, ['rev-parse', 'HEAD']);
    landed.push(`${sha} ${subject}`);
    return null;
  };
  try {
    for (let i = 0; i < shape.commits.length; i++) {
      const result = await commitOne(i);
      if (result !== null) return result;
    }
  } catch (err) {
    restorePending();
    throw err;
  }

  // Post-commit gates extracted into runPostCommitGates so the
  // ADR-0028 PR4 A2 fast-path can reuse the same code (see the
  // no-changes branch above). The helper handles: re-read frontmatter
  // → P11 pending_ensemble → no-active-children → clean-after-commit
  // → P10 synchronous writebackParent (with M3 write-ahead marker) →
  // P5 set-terminal LAST.
  return runPostCommitGates({ workflowPath, repoRoot, flags, stderr, landed });
}

/**
 * ADR-0063 — the no-changes close. The last verb recorded
 * `next_step_kind: done`, nothing was committed since the workflow began, and
 * the working tree has nothing to commit, so the workflow closes without a
 * commit: `close-complete` with the terminal marker, then the archive. The
 * archive is done here because the Stop hook's HEAD-moved gate never passes
 * for a workflow whose HEAD did not move. For a macro subtask, completion is
 * then `/orchestrator:done <subtask> --no-commit` with a reason (ADR-0062
 * §Decision 2); that command refuses while this workflow is still active.
 *
 * Everything is re-derived here (plan is informational). The P11 and
 * no-active-children gates apply as they do after a commit; no parent note is
 * sent, because there is no commit to note.
 */
async function closeMode({ workflowPath, repoRoot, frontmatter, flags, stderr }) {
  // ADR-0074 Decision 5, item 2 (C1) — a moved basis is refused first, read
  // only, so a gate or a change landing after the check reads as the stale
  // request it is (exit 11); the terminal write compares it again under the
  // lock. A projection is accepted and left unchecked (a close commits
  // nothing): the result says so.
  const basis = await precheckBasis(workflowPath, flags);
  refuseOwnerGate(frontmatter);
  noteUnusedBodies(flags, stderr, 'the workflow closes with no commit');
  const gitChanges = computeGitChanges(repoRoot);
  const manifest = Array.isArray(frontmatter.commit_manifest)
    ? frontmatter.commit_manifest
    : [];
  for (const entry of manifest) {
    if (!entry || typeof entry !== 'object') {
      throw new Error(`commit_manifest entry is not an object: ${JSON.stringify(entry)}`);
    }
    assertSafePath(entry.path);
  }
  const manifestPaths = manifest.map((e) => e.path);
  if (gitChanges.length > 0) {
    throw new Error(
      `close-refused: the working tree has ${gitChanges.length} path(s) to commit ` +
      `(${gitChanges.slice(0, 5).join(', ')}${gitChanges.length > 5 ? ', …' : ''}); ` +
      'commit them with --mode execute instead.',
    );
  }
  const noChanges = classifyNoChanges({ repoRoot, frontmatter, manifestPaths });
  if (noChanges.path !== 'close') {
    throw new Error(
      `close-refused: ${noChanges.path}${noChanges.reason ? `/${noChanges.reason}` : ''} — ` +
      (noChanges.path === 'recovery'
        ? 'commits for this workflow already landed; --mode execute finishes them.'
        : describeNoChanges(noChanges)),
    );
  }
  const freshText = await readFile(workflowPath, 'utf8');
  const { frontmatter: fresh } = parseWorkflowFile(freshText);
  if (!noPendingEnsembleCheck(fresh)) {
    stderr.write(
      `✗ pending_ensemble is non-empty; refusing to close (ADR-0028 §P11).\n` +
      `  Pending entries: ${fresh.pending_ensemble.map((e) => e.run_id).join(', ')}\n` +
      `  Collect or settle the peer ensemble first.\n`,
    );
    return { ok: false, reason: 'pending_ensemble:non_empty' };
  }
  if (!noActiveChildrenCheck(fresh)) {
    stderr.write(
      `✗ child_completions contains an entry without commit/closed_at; refusing to close.\n`,
    );
    return { ok: false, reason: 'active-children' };
  }
  const parentLinked =
    typeof fresh.parent_workflow === 'string' &&
    fresh.parent_workflow.length > 0 &&
    typeof fresh.originating_subtask === 'string' &&
    fresh.originating_subtask.length > 0;
  const doneCommand =
    `${flags.host === 'codex' ? '$' : '/'}orchestrator:done ${fresh.originating_subtask} --no-commit`;
  // ADR-0074 Decision 5, item 2 (C1) — a continued close compares the basis
  // its check read (above) in this, its first write.
  // ADR-0068 Decision 2, item 7 (N4) — the close is a commit's operation: this
  // terminal write opens it (or continues one a close stopped short left), and
  // the archive below ends it.
  // ADR-0074 Decision 5, item 3 (C1) — the close reason, read under the same
  // lock before the write (freshCloseReason): a fresh done detail's rationale.
  const terminal = await setTerminal({
    workflowPath,
    host: flags.host,
    basis,
    readCloseReason: true,
    childOperation: { point: 'open', kind: 'commit' },
    terminalPhase: 'close-complete',
    terminalMarker: true,
    nextAction: parentLinked
      ? `Closed without a commit; record completion with ${doneCommand} and a reason`
      : 'archive',
    event: 'updated',
    // No session-handoff sidecar: the close archives the workflow itself
    // right below, so a footer would report a blocked archive (HEAD never
    // moved) for a workflow about to leave. The command's completion names
    // the next step instead.
    emitHandoff: false,
  });
  // A run stopped between the terminal write and this archive is retried by
  // running close again (it re-derives everything); the Stop hook never notes
  // a close-complete workflow on its parent, because it made no commit.
  // An archive that throws stopped by an error: its operation is left for the
  // owner (Decision 2, item 7); one that refuses ends it.
  const archived = await archiveWorkflow({ workflowPath, host: flags.host, repoRoot, closeOperationKind: 'commit' });
  if (!archived.archived) {
    await endCommitOperation({ workflowPath, flags, stderr });
    stderr.write(
      `✗ the workflow was written close-complete but not archived (${archived.reason ?? 'no-op'}); ` +
      'run the close again.\n',
    );
    return { ok: false, reason: 'archive-failed' };
  }
  return {
    ok: true,
    closed: true,
    archived_to: archived.to,
    parent_linked: parentLinked,
    next: parentLinked ? doneCommand : null,
    // ADR-0074 Decision 5, item 3 (C1) — the reason `done --no-commit` takes,
    // or null when no fresh done detail gave one (the owner's then).
    close_reason: terminal.closeReason ?? null,
    checks: checksOf(terminal),
  };
}

/**
 * ADR-0063 — `/engineer:commit` under an autopilot run, decided here rather
 * than in runbook shell, so the step does the same thing every time:
 *
 *   clean tree   → recovery: execute (the A2 fast path); close: close mode;
 *                  blocked: refuse with the reason, writing nothing.
 *   the owner's  → ask_user, a workflow that did not begin on a clean tree,
 *                  or a pre-staged index: a `Phase 7 plan` note, the next
 *                  step `owner-decision` and the `staging-set` gate, in one
 *                  write. Nothing is committed.
 *   otherwise    → execute with the worker's subject files and strict
 *                  conventional-commit checks, each subject's type and scope
 *                  checked against its commit's files and its description
 *                  against the topic cut short; never a confirm or bypass
 *                  flag. No subject refuses, writing nothing.
 *
 * It refuses outright over an owner gate, on an /engineer:start workflow,
 * and outside an autopilot run (main checks the last).
 *
 * A pending peer ensemble refuses before anything is committed, so a commit
 * never lands only to fail the post-commit P11 gate. Routine waiting to land
 * sets no gate: the driver reads it from state (ADR-0063 D3a).
 */
// C163 A1b (ADR-0028, note of 2026-11-07) — under autopilot, the refusal of
// a commit or a recovery over a review outcome that holds it back (failed,
// degraded, unavailable, malformed, unknown, or a skip with no reason or as
// owner-skip, with no acceptance of the owner's for this working tree), or
// null. The review record is read from the workflow file each time, never
// from the frontmatter the step began with: that was read before planning, and
// an outcome a concurrent writer recorded since would go unseen.
//
// C163 A2b (ADR-0069 Decision 3) — the same refusal for a change its reviews do
// not vouch for: `paths` are what the commit stages, so the comparison reads the
// tree its last commit will hold. The outcome gate reads only reviews of that
// change (`binding`). A comparison the owner accepted for this change lets it.
async function heldReviewRefusal({ workflowPath, repoRoot, stderr, flags = {}, paths = [] }) {
  // One read of the record for both judgments: an attempt closed between two
  // would make them judge different histories.
  const { frontmatter } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  const binding = await reviewBindingCheck({ workflowPath, repoRoot, frontmatter, paths, argument: flags['landing-branch'] ?? null });
  const extras = paths.filter((p) => !manifestPathsOf(frontmatter).includes(p));
  // A comparison that holds with no acceptance key names a cause to clear
  // first: until it is, neither acceptance can be given (refine-verify of
  // 2026-11-08, third pass).
  const noKey = binding.held && typeof binding.acceptance_key !== 'string' ? reviewBindingHoldText(binding, { workflowPath, extras }) : null;
  const held = noKey ?? reviewHoldText(await reviewGateCheck({ workflowPath, repoRoot, frontmatter, binding }), { workflowPath })
    ?? reviewBindingHoldText(binding, { workflowPath, extras });
  if (!held) return null;
  stderr.write(`✗ refused under autopilot: ${held}. Nothing was committed and nothing was written (ADR-0028, note of 2026-11-07; ADR-0069).\n`);
  return { ok: false, reason: 'review-held', landed: [] };
}

// ADR-0073 Decision 3, exit (c), and Decision 5, item 2 (implementation note
// of 2026-12-13) — the exit a refused new commit takes, whatever the mode.
export const REFINE_HELD_EXIT = 12;

// The refusal of a new commit after an incomplete refine run, or over a
// record this reader cannot use (state.mjs refineCommitAdmission), read from
// the workflow file as it is now: null when the commit is admitted.
async function refineAdmission({ workflowPath, stderr }) {
  const { frontmatter } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  return refineHeldResult(refineCommitAdmission(frontmatter, { workflowPath }), stderr);
}

function refineHeldResult(refusal, stderr) {
  if (refusal === null) return null;
  // Nothing committed, staged or written to the workflow: HEAD, the index
  // and the workflow are as they were. The review comparison before the
  // check may leave git objects in the object store, which nothing reaches,
  // and, given --landing-branch, fetch that branch (its remote-tracking ref
  // and FETCH_HEAD).
  stderr.write(`✗ phase7-commit refused: ${refusal.message}. Nothing was committed or staged, and the workflow was not written.\n`);
  return { ok: false, reason: 'refine-held', landed: [], refine_hold: refineHoldView(refusal) };
}

// What a plan or a refusal reports of the hold.
function refineHoldView(refusal) {
  return {
    state: refusal.hold?.state ?? 'limits-unknown',
    reason: refusal.hold?.reason ?? 'limits-unreadable',
    run: refusal.hold?.run ?? null,
    ended_at: refusal.hold?.ended_at ?? null,
    // With a pass open: an incomplete run before it, which still holds once
    // the pass is settled ({run, ended_at}), or null.
    incomplete: refusal.hold?.incomplete ?? null,
    limits: refusal.limits.state,
    message: refusal.message,
  };
}

// C163 A2b (ADR-0069 Decision 3) — the admission of a commit or a recovery,
// just before its first write. Under autopilot, heldReviewRefusal. Interactively
// a change that differs from what was reviewed goes back to critique: it is
// refused, with both ways on, unless the owner accepted it for this change; one
// that cannot be compared proves nothing either way, and is a warning. The user
// saw both in the plan (`review_binding`).
async function reviewAdmission({ workflowPath, repoRoot, stderr, flags, paths, enforce }) {
  if (enforce) return heldReviewRefusal({ workflowPath, repoRoot, stderr, flags, paths });
  const { frontmatter } = parseWorkflowFile(await readFile(workflowPath, 'utf8'));
  const binding = await reviewBindingCheck({ workflowPath, repoRoot, frontmatter, paths, argument: flags['landing-branch'] ?? null });
  const extras = paths.filter((p) => !manifestPathsOf(frontmatter).includes(p));
  const hold = reviewBindingHoldText(binding, { workflowPath, extras });
  if (!hold) return null;
  // A repository the environment selects that is not the checkout is no review
  // question: Phase 7 would commit in the other one, so it refuses whatever the
  // mode (refine-verify of 2026-11-08, second pass).
  if (binding.reason === 'repository-mismatch') {
    stderr.write(`✗ phase7-commit refused: ${hold}. Nothing was committed and nothing was written (ADR-0069).\n`);
    return { ok: false, reason: 'review-binding-mismatch', landed: [] };
  }
  if (binding.state === 'different') {
    stderr.write(
      `✗ phase7-commit refused: ${hold}. Nothing was committed and nothing was written (ADR-0069 Decision 3).\n` +
      `\nRecommended action: ${commandPrefix()}critique — review the change as it is now.\n`,
    );
    return { ok: false, reason: 'review-binding-mismatch', landed: [] };
  }
  stderr.write(`⚠ review binding: ${hold}. Interactively this is a warning; under autopilot the commit is refused.\n`);
  return null;
}

/**
 * The autopilot commit's staging-set gate: the note, the next step and the
 * gate in one write, so the gate's pointer never names a section that is not
 * there. It is the commit's first write, so it admits the commit again under
 * its lock (ADR-0073 Decision 3, exit (c)): a hold recorded after the early
 * check returns `{ refine_held }`, nothing written.
 */
export async function recordStagingSetGate({ workflowPath, host, note, basis, env = process.env }) {
  try {
    return await appendPhase({
      workflowPath,
      host,
      phaseLabel: 'Phase 7 plan',
      phaseNote: note,
      nextAction: `Owner: confirm the staging set with ${commandPrefix()}commit`,
      nextStep: { kind: 'owner-decision', confidence: 'HIGH' },
      ownerGate: { gate: 'staging-set', anchor: 'phase7-plan' },
      event: 'updated',
      // ADR-0074 Decision 5, item 2 (C1) — the next step's detail, and the
      // basis compared as at any first write.
      recordDetail: true,
      basis,
      // ADR-0068 Decision 2, item 7 — the commit's one write: an operation
      // admitted as any first write is, that leaves no entry.
      childOperation: { point: 'once', kind: 'commit' },
      admitRefine: true,
      env,
    });
  } catch (err) {
    if (err instanceof RefineHeldError) return { refine_held: err.refusal };
    throw err;
  }
}

async function autopilotMode({ workflowPath, repoRoot, frontmatter, flags, stderr }) {
  // ADR-0074 Decision 5, item 2 (C1) — as executeMode: a basis that moved is
  // refused before anything, and the staging-set gate's append, this mode's
  // own first write, compares it again under the lock.
  const basis = await precheckBasis(workflowPath, flags);
  // Only the owner resolves an owner gate (ADR-0063 Q2); the command's
  // preflight refuses first, and this holds when the mode is run directly.
  if (frontmatter.awaiting_owner_gate !== undefined) {
    stderr.write(
      `✗ owner gate ${frontmatter.awaiting_owner_gate} is set (${frontmatter.awaiting_owner_pointer}); ` +
      'an autopilot step never resolves an owner gate (ADR-0063 Q2).\n',
    );
    return { ok: false, reason: 'owner-gate-set' };
  }
  if (frontmatter.workflow_type === 'start') {
    stderr.write(
      `✗ an ${commandPrefix()}start workflow is committed by its own Phase 7; autopilot runs verb-chain workflows (ADR-0063 D3).\n`,
    );
    return { ok: false, reason: 'start-workflow' };
  }
  if (!noPendingEnsembleCheck(frontmatter)) {
    stderr.write(
      `✗ pending_ensemble is non-empty; nothing is committed (ADR-0028 §P11).\n` +
      `  Pending entries: ${frontmatter.pending_ensemble.map((e) => e.run_id).join(', ')}\n` +
      `  The verb that launched it has to collect it first.\n`,
    );
    return { ok: false, reason: 'pending_ensemble:non_empty' };
  }
  const plan = await planMode({ workflowPath, repoRoot, frontmatter, acceptCurrentTree: false, landingBranch: flags['landing-branch'] ?? null, autopilot: true });
  // ADR-0028 §P6, note of 2026-11-04 — the subjects are the commit worker's,
  // from files it wrote after reading the plan (`--subject-file`, or
  // `--subject-pkg-file` per commit of a split), each checked against its
  // commit's files; never the suggestion, whose description is the topic cut
  // short. `autopilot-subjects` makes executeMode refuse a subject that fails.
  const autoFlags = { ...flags, 'strict-cc': true, 'autopilot-subjects': true };
  // C163 A1b (ADR-0028 and ADR-0063, implementation notes of 2026-11-07) — a
  // change lands only past a usable review: a latest review outcome that holds
  // the commit back (heldReviewRefusal) refuses the commit and the recovery of
  // a commit begun alike, before anything is written, unless the owner
  // accepted that attempt for this working tree (`state.mjs review-accept`). A
  // close lands nothing and is not held. The commit is judged here first, so
  // a held review is refused before the staging-set gate's write; executeMode
  // judges the commit and the recovery again at admission, from the workflow
  // file as it is then.
  if (plan.branch !== 'no-changes') {
    const refused = await heldReviewRefusal({ workflowPath, repoRoot, stderr, flags, paths: plan.staging_set });
    if (refused) return refused;
    // ADR-0073 Decision 3, exit (c) — a commit after an incomplete refine run
    // is the owner's: refused before the staging-set gate's write, as a held
    // review is; the worker never decides it (refine-commit-allow refuses
    // under autopilot).
    const held = await refineAdmission({ workflowPath, stderr });
    if (held) return held;
  }
  if (plan.branch === 'no-changes') {
    const { path, reason } = plan.no_changes;
    if (path === 'close') {
      return { action: 'closed', ...(await closeMode({ workflowPath, repoRoot, frontmatter, flags, stderr })) };
    }
    if (path === 'recovery') {
      return {
        action: 'recovered',
        ...(await executeMode({ workflowPath, repoRoot, frontmatter, flags: autoFlags, stderr })),
      };
    }
    stderr.write(
      `✗ nothing to commit, and the workflow cannot close (blocked/${reason}): ` +
      `${describeNoChanges(plan.no_changes)}\n`,
    );
    return { ok: false, reason: 'no-changes-blocked' };
  }
  // Staging whole manifest paths is safe only when the workflow began on a
  // clean tree and nothing is pre-staged: otherwise a manifest path can hold
  // hunks that are not this workflow's, which only the owner can tell apart
  // (the clean baseline /engineer:start Phase 7 relies on).
  const cleanBaseline = frontmatter.git_baseline?.status_digest === EMPTY_STATUS_DIGEST;
  const preStaged = listStaged(repoRoot);
  const whyOwner = [];
  if (plan.ask_user) whyOwner.push(`the staging branch is ${plan.branch}`);
  if (!cleanBaseline) whyOwner.push('the workflow did not begin on a clean working tree, so pre-existing changes in manifest paths cannot be told apart from its own');
  if (preStaged.length > 0) whyOwner.push(`the index already holds staged changes (${preStaged.join(', ')})`);
  if (whyOwner.length > 0) {
    const list = (paths) => (paths.length > 0 ? paths.map((p) => `- ${p}`).join('\n') : '- (none)');
    const note =
      `The staging set needs the owner: ${whyOwner.join('; ')}. Nothing was committed.\n\n` +
      `Staging set (manifest ∩ changes):\n${list(plan.staging_set)}\n\n` +
      `Changes outside the manifest:\n${list(plan.extras)}\n\n` +
      `All changes:\n${list(plan.git_changes)}\n\n` +
      `Resolve it in an interactive ${commandPrefix()}commit, which clears the staging-set gate once the owner confirms the set.`;
    const gated = await recordStagingSetGate({ workflowPath, host: flags.host, note, basis });
    if (gated.refine_held) return refineHeldResult(gated.refine_held, stderr);
    stderr.write('⏸ the staging set needs the owner: recorded the staging-set gate; nothing was committed.\n');
    // The gate commits nothing, so a projection given is left unchecked.
    return { ok: true, action: 'staging-set', gate: 'staging-set', staging_set: plan.staging_set, extras: plan.extras, checks: checksOf(gated) };
  }
  if (typeof flags.subject !== 'string' && flags['subject-pkg'].length === 0) {
    stderr.write(
      '✗ refused under autopilot: no subject was given, and the suggested one is not used here (its description is the ' +
      'topic cut short). Read the plan (--mode plan), write each commit\'s subject — one of its subject_rule.allowed_types, ' +
      'a scope naming its package, and a one-line summary of the change — to a file, and pass --subject-file <file>, or ' +
      `--subject-pkg-file <pkg>=<file> per commit of a split (docs for a docs-only commit). Nothing was written (ADR-0028 §P6).\n`,
    );
    return { ok: false, reason: 'subject-refused' };
  }
  return {
    action: 'committed',
    ...(await executeMode({ workflowPath, repoRoot, frontmatter, flags: autoFlags, stderr })),
  };
}

function pickLatestEnsembleSummary(frontmatter) {
  const list = Array.isArray(frontmatter.ensemble_results)
    ? frontmatter.ensemble_results
    : [];
  if (list.length === 0) return null;
  const last = list[list.length - 1];
  return last && typeof last.summary === 'string' ? last.summary : null;
}

// =============================================================================
// CLI main + help
// =============================================================================

const help = () => `Usage: phase7-commit.mjs --mode <plan|execute|close|autopilot> --workflow-path <p> --repo-root <p> --host <h> [flags]

ADR-0028 §Layer-3 — the ${commandPrefix()}start Phase 7 commit driver.

Required:
  --mode plan | execute | close | autopilot
  --workflow-path <path>
  --repo-root <path>
  --host claude | codex

Plan mode:
  Emits a JSON plan on stdout (staging set, classification, suggested
  subjects). It commits and stages nothing; its review comparison may
  fetch the landing branch (its remote-tracking ref and FETCH_HEAD) and
  add unreachable objects. Use the plan to confirm the staging
  intent with the user before --mode execute.

Execute mode requires the user-confirmed subject:
  --suggested-subjects              Use plan mode's suggested subject for every commit,
                                    single or split (interactive execute only: --mode autopilot
                                    refuses it). Excludes the forms below.
  --subject-file <path>             Single-commit subject, read from a file (rejected when
                                    shouldSplit).
  --subject-pkg-file <pkg>=<path>   Per-package subject, read from a file (repeatable; one per
                                    commit when shouldSplit, docs for a docs-only commit).
  --subject <text>                  The inline forms of the two above, for programs; a runbook
  --subject-pkg <pkg>=<subj>        passes an edited subject as a file (ADR-0059 amendment (j)).
  A subject file holds one line, read as UTF-8 with one trailing newline removed; it is
  read before anything is written, and kept.
  --body-file <path>                Single-commit body, read from a file (optional; rejected
                                    when shouldSplit). Without one the body is composed.
  --body-pkg-file <pkg>=<path>      Per-package body, read from a file (repeatable; one per
                                    commit of a split, docs for a docs-only commit).
  A body file is what the commit changes and why: it stands in for the composed body, and
  the driver still appends the Workflow-ID trailer. It is refused (exit 2 when the file
  alone shows it, exit 9 otherwise, nothing written) when blank, over 4000 characters, or
  holding a trailer-shaped or conventional-headline line, when its first line repeats the
  subject, or (under autopilot) when it is the topic copied or cut short. The message is
  committed with --cleanup=verbatim.
  --require-body                    Refuse (exit 9, nothing written) a commit made with no
                                    body file; the recovery and the close take none. The
                                    autopilot commit runbook passes it with the bodies.
  --confirm-non-interactive         Skip the staging-intent confirm gate.
  --non-interactive                 Alias for --confirm-non-interactive.

Plan mode reports no_changes {path: recovery|close|blocked, reason} on a clean tree.
Autopilot mode (ADR-0063, only under an autopilot run) is ${commandPrefix()}commit's whole
step: plan, then recover / close / stop at the staging-set gate / commit with the
subjects the worker wrote to files (--subject-file, or --subject-pkg-file per commit of
a split) and --strict-cc. It refuses outside an autopilot run (exit 2), and refuses
--suggested-subjects (exit 2).

Subject type and scope (ADR-0028 §P6, note of 2026-11-04), only when
release-please-config.json names packages: a commit touching a package takes feat or
fix and a scope naming the package; one touching no package path takes docs
(documentation only), test (tests only), or chore, ci or refactor. Plan mode reports
each commit's subject_rule. A subject that does not fit, or (under autopilot) whose
description is the topic cut short, is a warning interactively and refused under
autopilot (exit 9), before anything is written; the recovery path checks the landed
commits' subjects the same way.

Review outcome (ADR-0028, note of 2026-11-07, C163 A1b): when the workflow's latest
review outcome is failed, degraded, unavailable, malformed or unknown, and the owner
has not accepted that attempt for this working tree (state.mjs review-accept), autopilot
mode refuses the commit and the recovery path (exit 10) before anything is written;
interactively execute warns and commits. A close is not held.

Review binding (ADR-0069, C163 A2b): the change is compared with its reviews, from
the tree the commit will hold. Plan mode reports review_binding; execute refuses a
change that differs (exit 10, review-binding-mismatch) unless the owner accepted it
for this change (state.mjs review-binding-accept), and warns on one that cannot be
compared; autopilot mode refuses both (exit 10).
  --landing-branch <branch>         The branch the change lands on, in plan, execute and
                                    autopilot mode alike; else the parent macro's branch,
                                    else origin's default branch.

Close mode (ADR-0063) closes a workflow whose last verb recorded next_step_kind done
and that committed nothing: close-complete + terminal marker, then archive. For a
macro subtask the next step is /orchestrator:done <subtask> --no-commit <reason>.
It reports close_reason: the rationale of the done detail the last verb recorded, when
that detail is still fresh, else null; it is the reason done's --no-commit takes.

First-write basis (ADR-0074 Decision 5, item 2), for a continued step:
  --expect-revision <n> --expect-digest <sha256>
                                    The revision and publication digest the continue
                                    check read, together. Execute (on the commit and the
                                    recovery path), close and autopilot (its staging-set
                                    gate too) read them before anything and compare them
                                    again under the workflow's lock at their first write.
  --expect-projection <sha256>      The projected value plan mode reported for this
                                    staging set, compared in the commit's admission lock;
                                    refused beside --include-extra (plan projects none).
  A basis that moved is refused with nothing written (the workflow, the index and HEAD
  as they were): exit 11, and {"refused": "basis-moved", ...} on standard output.
  The result carries basis_checked: true when the first write compared the basis, and,
  given a projection, projection_checked (false where nothing was committed: a close,
  the staging-set gate). Plan mode reports projected (null with projected_reason when
  the tree cannot be projected).

Under an autopilot run (AGENTIC_AUTOPILOT) the staging-set confirmation cannot be
bypassed: --confirm-non-interactive, --non-interactive, --accept-current-tree,
--include-extra and ACCEPT_CURRENT_TREE=1 are refused (exit 2), and so are
--mode execute and --mode close: the step is --mode autopilot.

CC enforcement (P13, default from .agentic-plugins/config.toml [phase7] strictCC):
  --strict-cc                       Block on non-conventional subject.
  --lenient-cc                      Warn-only.

Layer 1 forwarding (ADR-0028 §Layer-1 accept-current-tree):
  --accept-current-tree             Stage all git_changes (skip manifest intersection).
                                    Honors ACCEPT_CURRENT_TREE=1 in environment.

Per-path opt-in extras (ADR-0028 PR4 A4 — manifest-subset-of-git):
  --include-extra <path>            Add a single plan-mode "extra" path back into the
                                    staging set (repeatable). Use when the agent
                                    dialog confirms specific extras but the user does
                                    NOT want the all-or-nothing --accept-current-tree
                                    sweep. Path MUST appear in the plan-mode extras
                                    list, MUST be repo-relative, and MUST clear the
                                    same pathspec-safety checks as a manifest entry.

Exit codes:
  0   — plan emitted (plan mode) OR commit landed + set-terminal fired (execute mode)
        OR closed + archived (close mode).
  11  — the first-write basis or the projection moved; nothing was written.
  ≠ 0 — refine fallback emitted to stderr; workflow remains active.
`;

// ADR-0067 Decision 1(a) — the driver's writes act in the checkout --repo-root
// names, whatever the process's working directory.
export async function main(argv) {
  let repoRoot = null;
  try {
    repoRoot = parseFlags(argv)['repo-root'] || null;
  } catch {
    repoRoot = null;
  }
  // runMain may set GIT_OPTIONAL_LOCKS for a continued step; an in-process
  // caller gets its own value back.
  const optionalLocks = process.env.GIT_OPTIONAL_LOCKS;
  try {
    return await (repoRoot ? runInCommandDirectory(repoRoot, () => runMain(argv)) : runMain(argv));
  } finally {
    if (optionalLocks === undefined) delete process.env.GIT_OPTIONAL_LOCKS;
    else process.env.GIT_OPTIONAL_LOCKS = optionalLocks;
  }
}

async function runMain(argv) {
  let flags;
  try {
    flags = parseFlags(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n\n${help()}\n`);
    return 2;
  }
  if (flags.help === true) {
    process.stdout.write(help());
    return 0;
  }
  // ADR-0059 amendment (j) — subject files are read before any mode runs, so
  // a bad one refuses before anything is written.
  try {
    flags = resolveBodyFiles(resolveSubjectFiles(flags));
  } catch (err) {
    process.stderr.write(`✗ ${err.message}\n`);
    return 2;
  }
  for (const required of ['mode', 'workflow-path', 'repo-root', 'host']) {
    if (!flags[required]) {
      process.stderr.write(`✗ Missing required flag --${required}\n\n${help()}\n`);
      return 2;
    }
  }
  if (!['plan', 'execute', 'close', 'autopilot'].includes(flags.mode)) {
    process.stderr.write(`✗ --mode must be 'plan', 'execute', 'close' or 'autopilot' (got '${flags.mode}')\n`);
    return 2;
  }
  // ADR-0074 Decision 5, item 2 (C1) — a continued step's refusal leaves the
  // index as it was, byte for byte: the scans before the locked compare
  // (git status, git diff) take no optional lock, so they never write back a
  // refreshed stat cache.
  if (BASIS_FLAGS.some((k) => flags[k] !== undefined)) process.env.GIT_OPTIONAL_LOCKS = '0';
  // ADR-0066 Decision 3 — the activation rule state.mjs applies: a named run
  // is an autopilot run only with dispatch_target on and on Claude. Otherwise
  // the driver runs interactively, as the persona's other surfaces do.
  const autopilot = autopilotActivation({ env: process.env, host: flags.host });
  if (flags.mode === 'autopilot' && !autopilot.active) {
    process.stderr.write(
      '✗ --mode autopilot runs only under an autopilot run (AGENTIC_AUTOPILOT); ' +
      `interactively, use --mode plan, then execute or close with the user (${commandPrefix()}commit).\n` +
      (autopilot.reason ? `  ${autopilot.reason}\n` : ''),
    );
    return 2;
  }
  // ADR-0028 §P6, note of 2026-11-04 — under autopilot the commit worker
  // writes the subjects; the suggestion's description is the topic cut short.
  if (flags.mode === 'autopilot' && flags['suggested-subjects'] === true) {
    process.stderr.write(
      '✗ --suggested-subjects is refused by --mode autopilot: write each commit\'s subject to a file from the plan ' +
      '(a summary of the change, never the topic cut short) and pass --subject-file or --subject-pkg-file.\n',
    );
    return 2;
  }
  // ADR-0063 — under an autopilot run nothing bypasses the staging-set
  // confirmation: a set that needs the owner stops at the staging-set gate.
  if (autopilot.active) {
    const bypass = [
      flags['confirm-non-interactive'] === true && '--confirm-non-interactive',
      flags['non-interactive'] === true && '--non-interactive',
      flags['accept-current-tree'] === true && '--accept-current-tree',
      flags['include-extra'].length > 0 && '--include-extra',
      process.env.ACCEPT_CURRENT_TREE === '1' && 'ACCEPT_CURRENT_TREE=1',
    ].filter(Boolean);
    if (bypass.length > 0) {
      process.stderr.write(
        `✗ refused under autopilot (AGENTIC_AUTOPILOT=${process.env.AGENTIC_AUTOPILOT}): ` +
        `${bypass.join(', ')} would bypass the staging-set confirmation; ` +
        'a staging set that needs the owner stops at the staging-set gate (ADR-0063 D4).\n',
      );
      return 2;
    }
  }
  // ADR-0063 — under an autopilot run the step is --mode autopilot, which
  // holds the clean-baseline, pre-staged and staging-set rules; execute and
  // close run only from inside it, so no direct call can step around them.
  if ((flags.mode === 'execute' || flags.mode === 'close') && autopilot.active) {
    process.stderr.write(
      `✗ --mode ${flags.mode} is refused under an autopilot run (AGENTIC_AUTOPILOT=${process.env.AGENTIC_AUTOPILOT}): ` +
      'run --mode autopilot, which decides between commit, close and the staging-set gate (ADR-0063).\n',
    );
    return 2;
  }
  // Read + parse workflow file
  let workflowText;
  try {
    workflowText = await readFile(flags['workflow-path'], 'utf8');
  } catch (err) {
    // A continued step whose workflow is gone (archived since the check read
    // it) is refused as moved, so its caller runs the check again.
    let basis;
    try { basis = err?.code === 'ENOENT' ? cliFirstWriteBasis(flags) : undefined; } catch { basis = undefined; }
    if (basis !== undefined && basis !== null) {
      return basisRefusal(new BasisMovedError({ revisionRead: basis.revision, revisionNow: null, digestMoved: true, workflowPath: flags['workflow-path'], reason: 'source-missing' }));
    }
    process.stderr.write(`✗ cannot read --workflow-path '${flags['workflow-path']}': ${err.message}\n`);
    return 1;
  }
  let frontmatter;
  try {
    ({ frontmatter } = parseWorkflowFile(workflowText));
  } catch (err) {
    process.stderr.write(`✗ workflow file did not parse: ${err.message}\n`);
    return 1;
  }
  // Branch on mode
  const acceptCurrentTree =
    flags['accept-current-tree'] === true ||
    process.env.ACCEPT_CURRENT_TREE === '1';
  if (flags.mode === 'plan') {
    try {
      const plan = await planMode({
        workflowPath: flags['workflow-path'],
        repoRoot: flags['repo-root'],
        frontmatter,
        acceptCurrentTree,
        landingBranch: flags['landing-branch'] ?? null,
        autopilot: autopilot.active,
      });
      process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
      // ADR-0073 Decision 3, exit (c) — the plan is printed whole, and its
      // exit says execute would refuse the commit.
      if (plan.refine_hold !== null) {
        process.stderr.write(`✗ the commit is held: ${plan.refine_hold.message}.\n`);
        return REFINE_HELD_EXIT;
      }
      return 0;
    } catch (err) {
      process.stderr.write(`✗ plan-mode failed: ${err.message}\n`);
      return 1;
    }
  }
  if (flags.mode === 'autopilot') {
    try {
      const result = await autopilotMode({
        workflowPath: flags['workflow-path'],
        repoRoot: flags['repo-root'],
        frontmatter,
        flags,
        stderr: process.stderr,
      });
      if (!result.ok) {
        const codeMap = {
          'stage-failed': 8,
          'mixed-hunk': 3,
          'commit-failed': 4,
          'pending_ensemble:non_empty': 5,
          'active-children': 6,
          'unclean-after-commit': 7,
          'subject-refused': 9,
          'body-refused': 9,
          'review-held': 10,
          'refine-held': REFINE_HELD_EXIT,
        };
        return codeMap[result.reason] ?? 1;
      }
      // ADR-0074 Decision 5, item 2 (C1) — as execute mode's.
      process.stdout.write(`${JSON.stringify(withChecks(result, flags), null, 2)}\n`);
      return 0;
    } catch (err) {
      process.stderr.write(`✗ autopilot-mode failed: ${err.message}\n`);
      return basisRefusal(err) ?? 1;
    }
  }
  if (flags.mode === 'close') {
    try {
      const result = await closeMode({
        workflowPath: flags['workflow-path'],
        repoRoot: flags['repo-root'],
        frontmatter,
        flags,
        stderr: process.stderr,
      });
      if (!result.ok) {
        const codeMap = { 'pending_ensemble:non_empty': 5, 'active-children': 6 };
        return codeMap[result.reason] ?? 1;
      }
      process.stdout.write(`${JSON.stringify(withChecks(result, flags), null, 2)}\n`);
      return 0;
    } catch (err) {
      process.stderr.write(`✗ close-mode failed: ${err.message}\n`);
      return basisRefusal(err) ?? 1;
    }
  }
  // execute mode
  try {
    const result = await executeMode({
      workflowPath: flags['workflow-path'],
      repoRoot: flags['repo-root'],
      frontmatter,
      flags,
      stderr: process.stderr,
    });
    if (!result.ok) {
      // Stderr already received the refine-fallback message in
      // executeMode; emit a stable exit code mapped to reason.
      const codeMap = {
        'stage-failed': 8,
        'mixed-hunk': 3,
        'commit-failed': 4,
        'pending_ensemble:non_empty': 5,
        'active-children': 6,
        'unclean-after-commit': 7,
        'subject-refused': 9,
        'body-refused': 9,
        'review-binding-mismatch': 10,
        'refine-held': REFINE_HELD_EXIT,
      };
      return codeMap[result.reason] ?? 1;
    }
    process.stdout.write(`${JSON.stringify(withChecks({ ok: true, landed: result.landed, checks: result.checks }, flags), null, 2)}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`✗ execute-mode failed: ${err.message}\n`);
    return basisRefusal(err) ?? 1;
  }
}

// ADR-0074 Decision 5, item 2 (C1) — a first write whose basis moved: the
// machine-readable refusal on standard output and its own exit, as state.mjs
// gives it; null for any other error.
// ADR-0074 Decision 5, item 2 (C1) — the result as printed: `basis_checked:
// true` when the mode's first write compared the revision and digest given
// (an older release ignores the flags and never prints it), and, given a
// projection, `projection_checked`, true only where a commit's admission
// compared it (a close and the staging-set gate commit nothing). Taken from
// the write itself, never from the flags.
function withChecks(result, flags) {
  const { checks, ...rest } = result;
  return {
    ...rest,
    ...(checks?.basis === true ? { basis_checked: true } : {}),
    ...(flags['expect-projection'] !== undefined ? { projection_checked: checks?.projection === true } : {}),
  };
}

function basisRefusal(err) {
  if (!(err instanceof BasisMovedError)) return null;
  process.stdout.write(`${JSON.stringify(err.detail)}\n`);
  return BASIS_MOVED_EXIT;
}

// Run as a CLI only when this file is the entry point. scripts/lib/cli-entry.mjs
// compares both sides canonical and as paths, so an install reached through a
// symlink (with or without --preserve-symlinks-main), or under a directory
// whose name needs URL escaping (a space, '#', non-ASCII), still runs (ADR-0066
// D1; the old template-string guard exited 0 there without running). It exits
// once, after the output has drained: the plan JSON grows with the changed
// paths (the owner's discussion-2 decision R2).
if (isCliEntry(import.meta.url)) {
  absorbOutputErrors();
  // ES-module CLI entry — async IIFE wrapper avoids top-level-await
  // deadlocks under dynamic-import circular edges (engineer plugin
  // convention captured in `project_cli_entry_iife_pattern`).
  (async () => {
    let code = 1;
    if (personaOrRefuse('phase7-commit.mjs')) {
      try {
        code = await main(process.argv.slice(2));
      } catch (err) {
        process.stderr.write(`phase7-commit: ${err.message}\n`);
        code = 1;
      }
    }
    exitAfterFlush(code);
  })();
}
