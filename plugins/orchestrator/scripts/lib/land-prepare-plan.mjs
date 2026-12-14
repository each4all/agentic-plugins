// plugins/orchestrator/scripts/lib/land-prepare-plan.mjs
//
// ADR-0062, amendment of 2026-11-11 — the decisions of the landing preparation
// helper (`scripts/land-prepare.mjs`), as pure functions of the facts it read
// from git and GitHub. Nothing here runs a process or touches a file, so each
// rule is a small test; the CLI gathers the facts, asks these functions, and
// acts.

// The commit and pull request text rules the release tooling needs: a line
// that release-please would read as a conventional headline, or a footer it
// routes, must not reach a squash message or a commit body unasked (AGENTS.md
// § Release process). The same headline rule as Phase 7's body check
// (persona-pipeline phase7-commit.mjs HEADLINE_LINE_RE).
export const HEADLINE_LINE_RE = /^(?:(?:feat|fix|docs|ci|refactor|chore|test|perf|build|style|revert|deps)(?:\([^)]*\))?!?:|[A-Za-z][\w-]*(?:\([^)]*\))?!:)/i;
export const BREAKING_FOOTER_RE = /^BREAKING[ -]CHANGE:/i;
// release-please reads a `Release-As: x.y.z` line in a commit body as a
// version override for every package the commit routes to.
export const RELEASE_AS_RE = /^Release[ -]As:/i;
export const TITLE_MAX_CHARS = 256;
export const BODY_MAX_CHARS = 60_000;

// The workflows whose runs on the head decide CI, by file name.
export const DEFAULT_CI_WORKFLOWS = Object.freeze(['full-tests.yml', 'validate.yml']);

const TRAILER_LINE = /^Workflow-ID:[ \t]*(\S+)[ \t]*$/;
const OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export const isOid = (v) => typeof v === 'string' && OID_RE.test(v);

/** The text as a message holds it: BOM removed, CRLF and CR read as LF, blanks at both ends trimmed. */
export function normalizeText(text) {
  return String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n').trim();
}

/**
 * Why an owner-supplied pull request title cannot be used, or null. The title
 * becomes a squash subject: one line, not empty, bounded.
 */
export function titleProblem(raw) {
  const text = normalizeText(raw);
  if (text === '') return 'the title is blank';
  if (text.includes('\0')) return 'the title holds a NUL byte';
  if (text.includes('\n')) return 'the title is more than one line';
  if (text.length > TITLE_MAX_CHARS) return `the title is longer than ${TITLE_MAX_CHARS} characters`;
  return null;
}

/**
 * Why an owner-supplied pull request body cannot be used, or null. A squash
 * merge makes it the commit body, so a line release-please reads as a
 * conventional headline, a breaking-change footer or a Release-As override is
 * refused (AGENTS.md:
 * neither belongs in a pull request body unless release-please should route
 * it). Prose that mentions a breaking change is fine.
 */
export function bodyProblem(raw) {
  const text = normalizeText(raw);
  if (text === '') return 'the body is blank';
  if (text.includes('\0')) return 'the body holds a NUL byte';
  if (text.length > BODY_MAX_CHARS) return `the body is longer than ${BODY_MAX_CHARS} characters`;
  for (const [i, line] of text.split('\n').entries()) {
    const bare = line.trimStart();
    if (BREAKING_FOOTER_RE.test(bare)) return `line ${i + 1} is a breaking-change footer, which release-please routes`;
    if (RELEASE_AS_RE.test(bare)) return `line ${i + 1} is a Release-As footer, which release-please reads as a version override`;
    if (HEADLINE_LINE_RE.test(bare)) return `line ${i + 1} reads as a conventional headline, which release-please routes`;
  }
  return null;
}

/**
 * The squash subject and body a single-commit landing takes, read from the
 * open pull request as it is now (AGENTS.md: the squash message comes from the
 * pull request), held to the same rules as an owner's text. `{ problem }` when
 * the pull request's title or body is missing or would be refused; the helper
 * then prints no squash command.
 */
export function squashText(pr) {
  if (typeof pr?.title !== 'string') return { problem: 'title could not be read' };
  if (typeof pr?.body !== 'string') return { problem: 'body could not be read' };
  const tp = titleProblem(pr.title);
  if (tp) return { problem: `title: ${tp}` };
  const bp = bodyProblem(pr.body);
  if (bp) return { problem: `body: ${bp}` };
  return { title: normalizeText(pr.title), body: normalizeText(pr.body) };
}

/** The workflow a commit message names in its last Workflow-ID trailer, or null. */
export function workflowOfMessage(message) {
  let named = null;
  for (const line of String(message).split(/\r?\n/)) {
    const m = TRAILER_LINE.exec(line);
    if (m) named = m[1];
  }
  return named;
}

/**
 * A commit message split into its subject and its body without the trailer
 * block git appended last (the lines from the last blank line on that are all
 * `Key: value` with a Workflow-ID among them).
 */
export function splitMessage(message) {
  const text = String(message).replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  const [subject, ...rest] = text.split('\n');
  const paragraphs = rest.join('\n').replace(/^\n+/, '').split(/\n\n/);
  const last = paragraphs.at(-1) ?? '';
  const lines = last.split('\n');
  const trailerBlock = lines.length > 0 && lines.every((l) => /^[A-Za-z][\w-]*:[ \t]/.test(l)) && lines.some((l) => TRAILER_LINE.test(l));
  const body = (trailerBlock ? paragraphs.slice(0, -1) : paragraphs).join('\n\n').trim();
  return { subject: subject ?? '', body };
}

/**
 * The release-please package a path belongs to: the longest key of
 * `packages` it lies under, or null (an exempt path).
 */
export function packageOf(filePath, packageKeys) {
  let best = null;
  for (const key of packageKeys) {
    if (key === '.' || key === '') continue;
    if (filePath === key || filePath.startsWith(`${key}/`)) {
      if (best === null || key.length > best.length) best = key;
    }
  }
  return best;
}

/** The package keys of a release-please-config.json text, or null when it cannot be read as one. */
export function packageKeysOf(configText) {
  let doc;
  try {
    doc = JSON.parse(configText);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== 'object' || !doc.packages || typeof doc.packages !== 'object') return null;
  return Object.keys(doc.packages);
}

/**
 * The checks every commit of the interval must pass before anything is
 * rewritten or published (ADR-0062 amendment; plan revisions R5 and R10).
 * `commits` is the interval oldest first: { sha, parents, message, paths }.
 * Returns { ok: true, packages } with the package of each commit (null for
 * one touching only exempt paths), or { ok: false, reason, detail }.
 */
export function checkInterval(commits, { child, packageKeys }) {
  const refuse = (reason, detail) => ({ ok: false, reason, detail });
  if (!Array.isArray(commits) || commits.length === 0) {
    return refuse('empty-interval', 'the branch holds no commit that the integration branch does not; there is nothing to land');
  }
  const packages = [];
  for (const c of commits) {
    const short = String(c.sha).slice(0, 12);
    if (Array.isArray(c.parents) && c.parents.length > 1) {
      return refuse('merge-commit', `${short} is a merge commit; the helper keeps each commit as it is and lands a linear series only. Rebase the branch by hand, keeping each commit's message, then run it again`);
    }
    const named = workflowOfMessage(c.message);
    if (named === null) {
      return refuse('commit-without-workflow', `${short} carries no Workflow-ID trailer; a commit no workflow made makes the landing not comparable (ADR-0069). Commit it through /engineer:commit, or land it by hand`);
    }
    if (named !== child) {
      return refuse('commit-of-other-workflow', `${short} names workflow ${named}, not the subtask's ${child}`);
    }
    const touched = new Set((c.paths ?? []).map((p) => packageOf(p, packageKeys)).filter((p) => p !== null));
    if (touched.size > 1) {
      return refuse('cross-package-commit', `${short} touches the packages ${[...touched].sort().join(', ')}; release-please would route it to each (AGENTS.md § Cross-package commit splitting). Split it, one commit per package`);
    }
    packages.push(touched.size === 1 ? [...touched][0] : null);
  }
  return { ok: true, packages };
}

/**
 * Whether a rebased series is the original one moved: as many commits, each
 * with the same message byte for byte and the same set of paths. A commit the
 * rebase dropped (already upstream, or newly empty) or changed is refused.
 */
export function rebasedSeriesProblem(before, after) {
  if (after.length !== before.length) {
    return `the rebase gave ${after.length} commit(s) for ${before.length}: a commit is already upstream or became empty, and the helper never drops one. Rebase by hand`;
  }
  for (let i = 0; i < before.length; i += 1) {
    const a = before[i];
    const b = after[i];
    if (a.message !== b.message) return `the rebase changed the message of ${String(a.sha).slice(0, 12)}`;
    const pa = [...new Set(a.paths ?? [])].sort().join('\0');
    const pb = [...new Set(b.paths ?? [])].sort().join('\0');
    if (pa !== pb) return `the rebase changed the paths ${String(a.sha).slice(0, 12)} touches`;
  }
  return null;
}

/**
 * Whether the remote branch head may be replaced by the local one (plan
 * revision R6). The remote head is accepted when absent, equal to the local
 * head, or an ancestor of it; or when it is an ancestor of, or equal to, a
 * head the local head was rebased from, directly or through earlier rebases.
 * `lineage` is every rebase this helper made on this branch, as
 * { before, after } pairs (each rebase appends its pair, and none is ever
 * dropped); the heads the local head descends from by rebase are the chain
 * walked back from it, after to before. So a first rebase pushed and then
 * rebased again, and a rebase whose ref move never happened (the local head is
 * still the earlier one), keep the remote accepted; a head of another chain
 * (a series someone grew and rebased, while the local branch was reset to an
 * older rebase) does not. Anything else is a movement nobody explained:
 * refused.
 *
 * `ancestor(a, b)` answers whether a is an ancestor of, or equal to, b.
 */
export function remoteHeadProblem({ remote, local, lineage = [], ancestor }) {
  if (remote === null) return null;
  if (remote === local) return null;
  if (ancestor(remote, local)) return null;
  const pairs = (Array.isArray(lineage) ? lineage : []).filter((p) => p && isOid(p.before) && isOid(p.after));
  const chain = new Set([local]);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of pairs) {
      if (chain.has(p.after) && !chain.has(p.before)) {
        chain.add(p.before);
        grew = true;
      }
    }
  }
  chain.delete(local);
  if ([...chain].some((h) => ancestor(remote, h))) return null;
  return `origin's branch is at ${remote.slice(0, 12)}, which is neither the local head nor a head this helper rebased it from: someone else pushed to it, or the local branch was rewritten by hand. Look at both, then reconcile them by hand`;
}

/**
 * The pull request of this attempt, chosen as `resolveLanding` chooses one
 * (landing.mjs): head the subtask branch, from this repository, opened after
 * the dispatch. Its base must be the integration branch.
 *
 * { pr: null } when none is open (create one); { pr } for the one open;
 * { refused, detail } when one already merged or closed, several are open, or
 * the open one has another base.
 */
export function selectPullRequest(prs, { branch, integration, since }) {
  const list = (Array.isArray(prs) ? prs : []).filter((p) => p && p.headRefName === branch && p.isCrossRepository !== true);
  const attempt = since instanceof Date && !Number.isNaN(since.getTime())
    ? list.filter((p) => Date.parse(p.createdAt) >= since.getTime())
    : list;
  const done = attempt.filter((p) => p.state === 'MERGED' || p.state === 'CLOSED');
  if (done.length > 0) {
    const p = done[0];
    return {
      refused: p.state === 'MERGED' ? 'already-merged' : 'closed',
      detail: p.state === 'MERGED'
        ? `pull request #${p.number} of this attempt already merged; record the subtask with /orchestrator:done`
        : `pull request #${p.number} of this attempt was closed without a merge; reopen it, or decide by hand`,
    };
  }
  const open = attempt.filter((p) => p.state === 'OPEN');
  if (open.length > 1) {
    return { refused: 'ambiguous-pr', detail: `pull requests ${open.map((p) => `#${p.number}`).join(', ')} are all open for ${branch}; close all but one` };
  }
  if (open.length === 0) return { pr: null };
  const [pr] = open;
  if (pr.baseRefName !== integration) {
    return { refused: 'base-mismatch', detail: `pull request #${pr.number} targets ${pr.baseRefName}, not the integration branch ${integration}; retarget it` };
  }
  return { pr };
}

const GREEN = new Set(['success']);

/**
 * CI on one head (plan revision R9): for each required workflow, the latest
 * attempt of its runs on that exact head decides. A run on another sha never
 * counts. Missing, queued or running is pending; any conclusion but success
 * (cancelled, skipped and neutral included) is not green.
 *
 * `runsByWorkflow` maps a workflow file to the runs `gh run list` gave for it.
 * Returns { state: 'green'|'pending'|'failed', workflows: [{ workflow, state,
 * conclusion, url, run_id }] }.
 */
export function ciVerdict(runsByWorkflow, { head, workflows = DEFAULT_CI_WORKFLOWS }) {
  const out = [];
  for (const workflow of workflows) {
    const runs = (runsByWorkflow?.[workflow] ?? []).filter((r) => r && r.headSha === head);
    if (runs.length === 0) {
      out.push({ workflow, state: 'missing', conclusion: null, url: null, run_id: null });
      continue;
    }
    // The latest attempt: a rerun of an older run starts after a newer run
    // did, so attempts are ordered by when they started (gh's startedAt, which
    // a rerun moves), then by creation, run id and attempt number.
    const when = (r) => Date.parse(r.startedAt) || Date.parse(r.createdAt) || 0;
    const latest = runs.reduce((a, b) => {
      if (when(b) !== when(a)) return when(b) > when(a) ? b : a;
      const ca = Date.parse(a.createdAt) || 0;
      const cb = Date.parse(b.createdAt) || 0;
      if (cb !== ca) return cb > ca ? b : a;
      if ((b.databaseId ?? 0) !== (a.databaseId ?? 0)) return (b.databaseId ?? 0) > (a.databaseId ?? 0) ? b : a;
      return (b.attempt ?? 0) > (a.attempt ?? 0) ? b : a;
    });
    const base = { workflow, url: latest.url ?? null, run_id: latest.databaseId ?? null };
    if (latest.status !== 'completed') out.push({ ...base, state: 'pending', conclusion: null });
    else if (GREEN.has(latest.conclusion)) out.push({ ...base, state: 'green', conclusion: latest.conclusion });
    else out.push({ ...base, state: 'failed', conclusion: latest.conclusion ?? 'unknown' });
  }
  const state = out.some((w) => w.state === 'failed') ? 'failed'
    : out.every((w) => w.state === 'green') ? 'green' : 'pending';
  return { state, workflows: out };
}

/**
 * The next stage, from the facts of one look. Each stage is derived again on
 * every run, so a run interrupted anywhere resumes where the facts say.
 *
 * facts: { contains_tip, local, remote, comparison_recorded, pr, ci }
 *   - contains_tip: the branch contains the integration tip
 *   - comparison_recorded: a committed comparison is recorded for `local`
 *   - pr: the open pull request of this attempt, or null
 *   - ci: the verdict for `local`, or null when not read yet
 */
export function nextStage(facts) {
  if (!facts.contains_tip) return 'rebase';
  if (!facts.comparison_recorded) return 'record-comparison';
  if (facts.remote !== facts.local) return 'push';
  if (facts.pr === null || facts.pr === undefined) return 'open-pr';
  if (facts.pr.headRefOid && facts.pr.headRefOid !== facts.local) return 'wait-pr-head';
  if (!facts.ci || facts.ci.state === 'pending') return 'wait-ci';
  if (facts.ci.state === 'failed') return 'ci-failed';
  return 'ready';
}

/** A pull request body for a series: the one commit's body, or each commit's subject and body in order. */
export function defaultPullRequestBody(commits) {
  const parts = commits.map((c) => splitMessage(c.message));
  if (parts.length === 1) return parts[0].body || parts[0].subject;
  return parts.map((p) => (p.body ? `- ${p.subject}\n\n${p.body.split('\n').map((l) => (l ? `  ${l}` : l)).join('\n')}` : `- ${p.subject}`)).join('\n\n');
}

// ADR-0072 Decision 2, item 3 — the known limits a critique deferred at its
// cap travel with the change: the landing pull request's body carries them, as
// one section under this heading line, one finding per line. The heading
// identifies the section, so a body that already holds one (the commit body's,
// an earlier run's, or one left by an owner's edit) gets it replaced, never a
// second. Neither line reads as a conventional headline or a footer
// release-please routes (bodyProblem). A writer of the same list elsewhere (a
// commit body that a single-commit pull request takes as its own) uses this
// heading line and deferredLimitsLines' finding lines, so the section is
// recognized and kept once; under another heading it would be appended beside.
export const DEFERRED_LIMITS_HEADING = 'Known limits deferred at the critique cap (ADR-0072):';
// A known limit as the persona records it (lib/critique-outcome.mjs): one
// line of at most 2000 characters, with no control character.
const LIMIT_MAX_CHARS = 2000;
const LIMIT_ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;
const LIMIT_SEVERITIES = new Set(['CRITICAL', 'MAJOR', 'MINOR', 'SUGGESTION']);
// The record version this helper knows (lib/critique-outcome.mjs
// CRITIQUE_OUTCOME_VERSION).
const LIMITS_RECORD_VERSION = 1;

/**
 * The known limits deferred at the critique cap, from the persona's own reader
 * of the child's critique outcome (engineer `state.mjs critique-outcome`, its
 * JSON reply parsed): `{ state, limits, reason }`. `listed` for a record it
 * decoded at the version this helper knows with status `recorded`, with each
 * deferred finding whose `deferred_at_cap` is true, in the record's order, an
 * empty list included; `unknown` for anything else (a reader that found no
 * record, a later version, a record of another status, a record it cannot
 * read, a reply this helper does not know, an entry not shaped as a known
 * limit), which a caller fails closed on. It is asked
 * only of a child whose frontmatter names the record, so a reader that answers
 * absent contradicts the frontmatter and is unknown too.
 */
export function deferredLimitsOf(reply) {
  const unknown = (reason) => ({ state: 'unknown', limits: [], reason });
  if (reply === null || typeof reply !== 'object' || Array.isArray(reply)) return unknown('no reply the helper can read');
  if (reply.state !== 'ok') return unknown(typeof reply.state === 'string' && /^[a-z][a-z-]{0,39}$/.test(reply.state) ? `the reader answers ${reply.state}` : 'an unknown state');
  const doc = reply.outcome;
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return unknown('a reply with no record');
  if (doc.v !== LIMITS_RECORD_VERSION) return unknown(`a record of version ${JSON.stringify(doc.v ?? null)}, not ${LIMITS_RECORD_VERSION}`);
  // Only a record whose findings were recorded holds the latest critique's
  // deferrals: any other status (oversize, unrecorded, peer-failed,
  // unreviewed) carries the earlier record's list forward, which may miss a
  // finding the latest critique deferred at its cap.
  if (doc.status !== 'recorded') return unknown(`a record whose status is ${typeof doc.status === 'string' && /^[a-z][a-z-]{0,39}$/.test(doc.status) ? doc.status : 'unknown'}, not recorded, so the latest critique's deferrals are not in it`);
  if (!Array.isArray(doc.deferred)) return unknown('a record with no deferred list');
  const limits = [];
  const ids = new Set();
  for (const d of doc.deferred) {
    if (d === null || typeof d !== 'object' || typeof d.deferred_at_cap !== 'boolean') return unknown('a deferred finding not shaped as one');
    if (!d.deferred_at_cap) continue;
    if (typeof d.id !== 'string' || !LIMIT_ID_RE.test(d.id) || ids.has(d.id)) return unknown('a deferred finding with no usable id');
    if (!LIMIT_SEVERITIES.has(d.severity)) return unknown(`deferred finding ${d.id} has no severity`);
    if (typeof d.limit !== 'string' || d.limit.trim() === '' || d.limit.length > LIMIT_MAX_CHARS || /[\x00-\x1f\x7f]/.test(d.limit)) {
      return unknown(`deferred finding ${d.id} has no one-line known limit`);
    }
    ids.add(d.id);
    limits.push({ id: d.id, severity: d.severity, limit: d.limit.trim() });
  }
  return { state: 'listed', limits, reason: null };
}

/** The section's lines: the heading, then `- <id> (<severity>): <limit>` per finding. */
export function deferredLimitsLines(limits) {
  return [DEFERRED_LIMITS_HEADING, ...limits.map((d) => `- ${d.id} (${d.severity}): ${d.limit}`)];
}

// A line of the section after its heading: one finding, as deferredLimitsLines
// writes it.
const LIMIT_LINE_RE = /^- [A-Za-z0-9._:-]{1,80} \((?:CRITICAL|MAJOR|MINOR|SUGGESTION)\): \S/;
// A fenced code block as CommonMark reads it: an opening fence of three or
// more backticks or tildes, indented at most three spaces (a backtick fence's
// info string holds no backtick), closed only by a fence of the same character
// at least as long with nothing after it, or by the end of the text.
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

// ADR-0073 Decision 5, item 2 — the limits a refine run left in the engineer's
// code limits record (lib/code-limits.mjs), which the landing pull request's
// body carries under their own heading, after the critique cap's section, as
// the Phase 7 commit body does (phase7-commit.mjs withRefineLimitsSection).
// The two sources are never merged by finding id, which repeats across
// critiques. The heading and line form are the engineer's
// (REFINE_LIMITS_HEADING, codeLimitLines): a single-commit pull request that
// takes the commit body as its own keeps each section once.
export const REFINE_LIMITS_HEADING = 'Known limits deferred at the refine cap (ADR-0073):';
// The reply version of the engineer's `state.mjs code-limits` this helper
// knows (CODE_LIMITS_REPLY_VERSION), and the record version inside it.
const REFINE_REPLY_VERSION = 1;
const REFINE_RECORD_VERSION = 1;
// The record's bounds and its entries' field rules (lib/code-limits.mjs,
// lib/known-limits.mjs fieldProblem): every entry is rendered whole.
const REFINE_ENTRIES_MAX = 64;
const REFINE_FIELD_MAX = 1000;
const REFINE_ID_RE = /^K-[1-9][0-9]{0,5}$/;
// The v1 entry as the engineer's decoder holds it (code-limits.mjs
// entryProblem): its fields, its finding key, its origin (a refine run, or the
// gate clear that accepted it, with that clear's own acceptance) and the time
// it was written. A reply that breaks any of them is not one that reader gives.
const REFINE_ENTRY_KEYS = new Set(['id', 'key', 'state', 'severity', 'statement', 'why', 'effect', 'revisit', 'origin', 'accepted_by', 'written_at']);
const REFINE_KEY_RE = /^finding:[A-Za-z0-9._:-]{1,96}$/;
const REFINE_RUN_RE = /^rr-\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const REFINE_EXITS = { 'critique-cap': ['accept-known-limit'], 'recurring-finding': ['defer'] };
const ISO_SECOND_RE = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)Z$/;

// A UTC time to the second that names a calendar time.
function isCalendarUtc(v) {
  const m = typeof v === 'string' ? ISO_SECOND_RE.exec(v) : null;
  if (!m) return false;
  const d = new Date(v);
  return !Number.isNaN(d.getTime()) && d.toISOString() === `${v.slice(0, 19)}.000Z`;
}
// One line of entry text as the record holds it.
const isRefineField = (v) => typeof v === 'string' && v.length > 0 && v.length <= REFINE_FIELD_MAX
  && !/[\x00-\x1f\x7f-\x9f\u2028\u2029\ufeff]/.test(v) && v.isWellFormed() && v === v.trim();

/**
 * The limits a refine run left, from the engineer's own reader of the child's
 * code limits record (`state.mjs code-limits --format json`, its JSON reply
 * parsed): `{ state, limits, reason }`. `listed` only for a reply of the
 * version this helper knows that decoded a record of the version it knows
 * (`state` ok), with every entry shaped as the record holds it, an empty list
 * included; `unknown` for anything else: a reply of another version, a record
 * the reader could not read (later-version, unreadable), an entry not shaped
 * as one. It is asked only of a child whose frontmatter names the record, so a
 * reader that answers `absent` contradicts the frontmatter and is unknown too.
 */
export function refineLimitsOf(reply) {
  const unknown = (reason) => ({ state: 'unknown', limits: [], reason });
  if (reply === null || typeof reply !== 'object' || Array.isArray(reply)) return unknown('no reply the helper can read');
  if (reply.v !== REFINE_REPLY_VERSION) return unknown(`a reply of version ${JSON.stringify(reply.v ?? null)}, not ${REFINE_REPLY_VERSION}`);
  if (reply.state !== 'ok') {
    const word = typeof reply.state === 'string' && /^[a-z][a-z-]{0,39}$/.test(reply.state) ? reply.state : 'an unknown state';
    return unknown(`the reader answers ${word}${typeof reply.diagnostic === 'string' && reply.diagnostic && !/[\x00-\x1f\x7f]/.test(reply.diagnostic) ? ` (${reply.diagnostic.slice(0, 200)})` : ''}`);
  }
  // A successful reply carries no diagnostic: one that does contradicts itself.
  if (reply.diagnostic !== null) return unknown('an ok reply with a diagnostic');
  if (reply.record_v !== REFINE_RECORD_VERSION) return unknown(`a record of version ${JSON.stringify(reply.record_v ?? null)}, not ${REFINE_RECORD_VERSION}`);
  if (!Array.isArray(reply.entries)) return unknown('a reply with no entries');
  if (reply.entries.length > REFINE_ENTRIES_MAX) return unknown(`a record of more than ${REFINE_ENTRIES_MAX} entries`);
  const limits = [];
  const ids = new Set();
  for (const e of reply.entries) {
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return unknown('an entry not shaped as one');
    if (typeof e.id !== 'string' || !REFINE_ID_RE.test(e.id) || ids.has(e.id)) return unknown('an entry with no usable id');
    const at = `entry ${e.id}`;
    if (Object.keys(e).some((k) => !REFINE_ENTRY_KEYS.has(k))) return unknown(`${at} has a field the v1 record does not`);
    if (typeof e.key !== 'string' || !REFINE_KEY_RE.test(e.key)) return unknown(`${at} has no finding key`);
    if (!isCalendarUtc(e.written_at)) return unknown(`${at} has no time it was written`);
    const o = e.origin;
    const fromRun = o !== null && typeof o === 'object' && !Array.isArray(o) && o.kind === 'refine-run'
      && Object.keys(o).every((k) => k === 'kind' || k === 'run') && typeof o.run === 'string' && REFINE_RUN_RE.test(o.run);
    const fromGate = o !== null && typeof o === 'object' && !Array.isArray(o) && o.kind === 'gate' && e.state === 'accepted'
      && Object.keys(o).every((k) => ['kind', 'gate', 'exit', 'decided_at'].includes(k))
      && e.accepted_by !== null && typeof e.accepted_by === 'object'
      && o.gate === e.accepted_by.gate && o.exit === e.accepted_by.exit && o.decided_at === e.accepted_by.decided_at;
    if (!fromRun && !fromGate) return unknown(`${at} has no origin the v1 record allows (a refine run, or the gate clear that accepted it)`);
    if (!LIMIT_SEVERITIES.has(e.severity)) return unknown(`${at} has no severity`);
    if (e.state !== 'deferred' && e.state !== 'accepted') return unknown(`${at} is neither deferred nor accepted`);
    if (!isRefineField(e.statement) || !isRefineField(e.revisit)) return unknown(`${at} has no one-line statement and revisit condition`);
    if (e.state === 'deferred') {
      // A protected finding is a limit only as an accepted entry.
      if (e.severity === 'CRITICAL') return unknown(`${at} is a deferred CRITICAL`);
      if (!isRefineField(e.why) || e.effect !== undefined || e.accepted_by !== undefined) return unknown(`${at} is not a deferred entry (why, and no acceptance)`);
      limits.push({ id: e.id, severity: e.severity, state: 'deferred', statement: e.statement, why: e.why, revisit: e.revisit });
    } else {
      const a = e.accepted_by;
      if (!isRefineField(e.effect) || e.why !== undefined || a === null || typeof a !== 'object' || Array.isArray(a)
        || Object.keys(a).some((k) => !['gate', 'exit', 'decided_at'].includes(k))
        || typeof a.gate !== 'string' || !Object.hasOwn(REFINE_EXITS, a.gate) || !REFINE_EXITS[a.gate].includes(a.exit) || !isCalendarUtc(a.decided_at)) {
        return unknown(`${at} is not an accepted entry (effect, and the gate, exit and time that accepted it)`);
      }
      limits.push({ id: e.id, severity: e.severity, state: 'accepted', statement: e.statement, effect: e.effect, revisit: e.revisit, accepted_by: { gate: a.gate, exit: a.exit, decided_at: a.decided_at } });
    }
    ids.add(e.id);
  }
  return { state: 'listed', limits, reason: null };
}

/**
 * JSON with every object's members in sorted order, arrays kept in theirs: two
 * records that differ only in member order (a record imported or rewritten
 * by hand, which the engineer's reader decodes alike) compare equal.
 */
export function canonicalJson(v) {
  const sort = (x) => (Array.isArray(x) ? x.map(sort)
    : x !== null && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort(x[k])])) : x);
  return JSON.stringify(sort(v));
}

/** The section's lines: the heading, then one line per entry in the engineer's form (codeLimitLines). */
export function refineLimitsLines(limits) {
  return [REFINE_LIMITS_HEADING, ...limits.map((e) => (e.state === 'accepted'
    ? `- ${e.id} (${e.severity}): accepted at ${e.accepted_by.gate} (exit ${e.accepted_by.exit}, decided ${e.accepted_by.decided_at}): ${e.statement} — effect: ${e.effect}; revisit: ${e.revisit}`
    : `- ${e.id} (${e.severity}): ${e.statement} — why it does not change the verdict: ${e.why}; revisit: ${e.revisit}`))];
}

// The sources in the order their sections follow each other, as the Phase 7
// commit body writes them: the critique cap's, then the refine cap's.
// A refine cap's line names a code limit (K-<n>), never a critique finding:
// an owner's line in the critique's form after that section is the owner's,
// and stays (critique C2-F3).
const REFINE_LINE_RE = /^- K-[1-9][0-9]{0,5} \((?:CRITICAL|MAJOR|MINOR|SUGGESTION)\): \S/;
const SECTION_SOURCES = [
  { key: 'critique', heading: DEFERRED_LIMITS_HEADING, lines: (l) => deferredLimitsLines(l) },
  { key: 'refine', heading: REFINE_LIMITS_HEADING, lines: (l) => refineLimitsLines(l) },
];

/**
 * The body's lines read for the sections under `headings`: `kept`, the lines
 * outside every such section; `sections`, each one found, `{ heading, lines }`
 * (its finding lines, trimmed); `fence`, the fence the text leaves open, or
 * null. A section is its heading line outside a fenced block as CommonMark
 * delimits it at the top level, blank lines before its first finding line, its
 * finding lines, and one blank line after them; never a line of another
 * shape, so the owner's text after it stays.
 */
function scanSections(text, headings) {
  const lines = text === '' ? [] : text.split('\n');
  const kept = [];
  const sections = [];
  // The open fence, { ch, len }, or null outside one.
  let fence = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (fence !== null) {
      const close = FENCE_CLOSE_RE.exec(lines[i]);
      if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null;
      kept.push(lines[i]);
      continue;
    }
    const open = FENCE_OPEN_RE.exec(lines[i]);
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      fence = { ch: open[1][0], len: open[1].length };
      kept.push(lines[i]);
      continue;
    }
    if (!headings.includes(line)) {
      kept.push(lines[i]);
      continue;
    }
    const found = [];
    const lineRe = line === REFINE_LIMITS_HEADING ? REFINE_LINE_RE : LIMIT_LINE_RE;
    let j = i + 1;
    while (j < lines.length && lines[j].trim() === '') j += 1;
    if (j < lines.length && lineRe.test(lines[j].trim())) {
      while (j < lines.length && lineRe.test(lines[j].trim())) {
        found.push(lines[j].trim());
        j += 1;
      }
    } else {
      j = i + 1;
    }
    if (j < lines.length && lines[j].trim() === '') j += 1;
    sections.push({ heading: line, lines: found });
    i = j - 1;
  }
  return { kept, sections, fence };
}

/**
 * The body `text` with the known limits sections reconciled to `sources`,
 * `{ critique, refine }`, each once. A source null (its record says nothing:
 * none, or unknown) leaves its sections as they read. A source given as an
 * array has every section already under its heading removed, and its current
 * one appended after a blank line, or none for an empty list (a limit since
 * resolved); the critique cap's goes before the refine cap's. The result of a
 * result is itself: a rerun, a retry or an edit of a body that holds the
 * sections writes the same body.
 */
export function withLimitSections(text, sources = {}) {
  const base = normalizeText(text ?? '');
  const given = SECTION_SOURCES.filter((s) => Array.isArray(sources[s.key]));
  if (given.length === 0) return base;
  const { kept, fence } = scanSections(base, given.map((s) => s.heading));
  let rest = kept.join('\n').trim();
  const appended = given.filter((s) => sources[s.key].length > 0).map((s) => s.lines(sources[s.key]).join('\n'));
  if (appended.length === 0) return rest;
  // A fence the text leaves open runs to its end: it is closed first, so the
  // sections are appended outside it (where the next reconciliation finds
  // them) and the owner's block renders as it did.
  if (fence !== null) rest = `${rest}\n${fence.ch.repeat(fence.len)}`;
  const sections = appended.join('\n\n');
  return rest === '' ? sections : `${rest}\n\n${sections}`;
}

/** The critique cap's section alone (ADR-0072 Decision 2, item 3), as before the refine cap's was added. */
export function withDeferredLimits(text, limits) {
  return withLimitSections(text, { critique: limits });
}

/**
 * Whether `text` carries each source's list as recorded: `{ critique, refine }`,
 * each null when its source is null (the record says nothing), else true only
 * when the body holds exactly one section under its heading with exactly its
 * lines, or none for an empty list. Judged per section, so a section another
 * source's edit moved stays carried, and one source's stale section never
 * reads as the other's.
 */
export function limitSectionsCarried(text, sources = {}) {
  const base = normalizeText(text ?? '');
  const out = {};
  for (const s of SECTION_SOURCES) {
    const list = sources[s.key];
    if (!Array.isArray(list)) {
      out[s.key] = null;
      continue;
    }
    const found = scanSections(base, [s.heading]).sections;
    if (list.length === 0) {
      out[s.key] = found.length === 0;
      continue;
    }
    const want = s.lines(list).slice(1);
    out[s.key] = found.length === 1 && found[0].lines.length === want.length && found[0].lines.every((l, k) => l === want[k]);
  }
  return out;
}

/**
 * The commands the owner runs to merge (ADR-0062: the merge is the owner's).
 * Both bind the head with --match-head-commit, so a push after the readiness
 * report makes GitHub refuse the merge. A series of several commits lands by
 * rebase, keeping each commit and its package routing; a single commit may
 * also be squashed with the title and body files the helper kept, read through
 * a variable a program filled, never interpolated text.
 */
export function mergeCommands({ repo = null, prNumber, head, commitCount, titleFile = null, bodyFile = null }) {
  const n = Number(prNumber);
  // Bound to the repository origin names, as every gh call of the helper is.
  const r = typeof repo === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ? ` --repo ${repo}` : '';
  const lines = [`gh pr merge ${n}${r} --rebase --match-head-commit ${head}`];
  if (commitCount === 1 && titleFile && bodyFile) {
    lines.push(`TITLE="$(cat '${titleFile.replaceAll("'", "'\\''")}')" && gh pr merge ${n}${r} --squash --match-head-commit ${head} --subject "$TITLE" --body-file '${bodyFile.replaceAll("'", "'\\''")}'`);
  }
  return lines;
}
