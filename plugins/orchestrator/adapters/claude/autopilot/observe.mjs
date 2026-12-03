// plugins/orchestrator/adapters/claude/autopilot/observe.mjs
//
// ADR-0063 D4 — the observer: assembles the view the policy decides from.
// It reads, through the owning plugins' CLIs and git (ADR-0010 §5: no
// cross-plugin import), and writes nothing in the repository's state but the
// git objects a content projection adds:
//
//   - git: branch, HEAD, `status --porcelain --untracked-files=normal` (the
//     clean rule /orchestrator:next applies), and the content projection of
//     the checkout's files (C163: lane-digest.mjs contentProjection, without
//     HEAD and the generated state);
//   - runtime `context.mjs entry-brief --surface cli` (R0, read-only);
//   - orchestrator `state.mjs` state-root / scan-roots / find-active /
//     find-macro / resolve-workflow / read / next-ready / resolve-landing;
//   - engineer `state.mjs` find-active / read, the engineer archive homes
//     for a subtask's archived workflow, and `critique-outcome` for an active
//     child that holds a critique outcome (ADR-0072 Decision 1);
//   - C163 — the phase notes of each in_progress subtask's engineer workflow,
//     read as the artifact they are (phase-evidence.mjs): the one read of a
//     workflow's body, which no engineer CLI prints;
//
// ADR-0067 Decision 1 — records are found where the plugins' readers find
// them: a macro in the orchestrator homes of the checkout's read set (the
// default state root first), an engineer child, archived or claiming the
// macro, in the engineer homes of the repository-wide scan set (the read set,
// then every other worktree), each physical file once. A pointer into a record
// is spelled relative to the state root holding it (Decision 1(c)).
//   - a fetch of origin's integration branch into its remote-tracking ref,
//     named outright, before a landing check (it updates that ref only), as
//     lanes.mjs `fetchBaseline` does. Preview skips it.
//
// "Waiting to land" is derived from these facts (an in_progress subtask whose
// engineer workflow is archived terminal, and resolve-landing's answer), never
// from a note's text (R5).
//
// `gh` is whatever PATH finds: resolve-landing runs it, and that is the seam
// tests use to move a pull request from open to merged.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { contentProjection } from '../../../scripts/lib/lane-digest.mjs';
import { decodeBindingAcceptance, latestCommittedComparison, REVIEW_BINDING_ACCEPTANCE_KEY, reviewGate } from '../../../scripts/lib/review-attempts.mjs';
import { phaseEvidence } from './phase-evidence.mjs';
import { recordDigest } from './verify-journal.mjs';

export const ENGINEER_STATE_HOMES = Object.freeze(['.agentic-plugins/state/engineer', '.claude/agentic-engineer']);
export const ORCHESTRATOR_STATE_HOMES = Object.freeze(['.agentic-plugins/state/orchestrator', '.claude/agentic-orchestrator']);

const CLI_TIMEOUT_MS = 60_000;
const NETWORK_TIMEOUT_MS = 120_000;

function run(cmd, args, { cwd, env, timeout = CLI_TIMEOUT_MS }) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
  return {
    code: r.status,
    signal: r.signal,
    stdout: (r.stdout ?? '').trim(),
    stderr: (r.stderr ?? '').trim() || (r.error ? r.error.message : ''),
  };
}

const node = (script, args, o) => run(process.execPath, [script, ...args], o);
const failure = (r, what) => `${what} exited ${r.code ?? r.signal ?? '?'}${r.stderr ? `: ${r.stderr.split('\n').slice(-3).join(' ')}` : ''}`;

function parseJson(text) {
  try { return JSON.parse(text); } catch { return undefined; }
}

// ADR-0067 Decision 1(c) — a pointer into a record, relative to the state
// root holding it: the deepest of `roots` the file is under (a worktree may
// sit inside another's directory). A file under none keeps its absolute path.
const relTo = (roots, p) => {
  let best = null;
  for (const root of roots) {
    const rel = path.relative(root, p);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    if (best === null || rel.length < best.length) best = rel;
  }
  return best === null ? p : best.split(path.sep).join('/');
};

const physical = (p) => {
  try { return fs.realpathSync(p); } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
};

// A workflow file found by a scan and gone when read moved meanwhile: a step
// that commits archives its child at any time, in another lane too, and a
// file may be renamed. Its absence proves nothing about the claim, so the
// reader asks again from a fresh discovery, up to MOVE_RETRIES more times,
// and a file still moving after that is the error the read reported. A read
// that fails while the file is there (`vanished` false, or a check that
// throws) is an error at once.
//
// Limits (refine-verify of 2026-11-08, second pass): a scan sees each home as
// it is when that home is listed, so a file moved from a home not yet listed
// into one already listed is seen in neither, and nothing tells it moved; and
// engineer's own `find-active` passes over a file gone during its scan, so a
// workflow renamed within its home then is not found by it. A workflow is
// archived (moved out of every home), never renamed within one, and no step
// moves a workflow between homes while a run drives them.
const MOVE_RETRIES = 2;
const vanished = (p) => {
  try { return physical(p) === null; } catch { return false; }
};
// Why a listed entry whose real path is missing holds no workflow: `link`, a
// link whose target is missing (no workflow, skipped), or `moved`, gone or
// replaced since it was listed (list again). A probe failing otherwise throws.
const missingKind = (p) => {
  let st;
  try { st = fs.lstatSync(p); } catch (err) {
    if (err.code === 'ENOENT') return 'moved';
    throw err;
  }
  // A regular file there now was renamed away and back, or replaced: its
  // real path is asked again by the next enumeration.
  if (!st.isSymbolicLink()) return 'moved';
  return physical(p) === null ? 'link' : 'moved';
};

// The read set and the repository-wide scan set of `repoRoot`, from
// orchestrator's CLI (ADR-0010 §5: no import). Either failing fails the look:
// a scan that left a root out could miss the record it is looking for.
function observeRoots(orchCli, repoRoot, o) {
  const sr = node(orchCli, ['state-root', '--repo-root', repoRoot], o);
  const report = parseJson(sr.stdout);
  if (sr.code !== 0 || !Array.isArray(report?.read_set)) return { error: failure(sr, 'orchestrator state-root') };
  const scan = node(orchCli, ['scan-roots', '--repo-root', repoRoot], o);
  const all = parseJson(scan.stdout);
  if (scan.code !== 0 || !Array.isArray(all)) return { error: failure(scan, 'orchestrator scan-roots') };
  return { readSet: report.read_set, scan: all };
}

function progressEvents(history) {
  return Array.isArray(history) ? history.filter((h) => h && h.event && h.event !== 'snapshot').length : 0;
}

// ADR-0067 Decision 8 — what a conflict gate's consensus proposal is judged
// from: the run id the gate records, the runs ensemble_results holds with the
// verdict conflict, and whether the task file for that run exists in the home
// the record was found in (a stat; its content is never read). Only a live
// record (in a home's workflows/) has one; the policy checks every part again.
const CONSENSUS_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
function consensusFacts(fm, file, roots) {
  const runId = typeof fm.awaiting_owner_run_id === 'string' ? fm.awaiting_owner_run_id : null;
  const conflictRuns = Array.isArray(fm.ensemble_results)
    ? fm.ensemble_results.filter((e) => e?.verdict === 'conflict' && typeof e?.run_id === 'string').map((e) => e.run_id)
    : [];
  const dir = path.dirname(file);
  let task = null;
  if (path.basename(dir) === 'workflows' && runId !== null && CONSENSUS_NAME_RE.test(runId)
    && typeof fm.workflow_id === 'string' && CONSENSUS_NAME_RE.test(fm.workflow_id)) {
    const p = path.join(path.dirname(dir), 'consensus', `${fm.workflow_id}.${runId}.md`);
    let exists = false;
    try { exists = fs.statSync(p).isFile(); } catch { exists = false; }
    task = { path: p, relPath: relTo(roots, p), exists };
  }
  return { run_id: runId, conflict_runs: conflictRuns, task };
}

// Each pending ensemble row's run id and phase: what `peer-runner settle`
// needs, beside the workflow's path, to settle a run a step left (C127).
function pendingRows(fm) {
  if (!Array.isArray(fm.pending_ensemble)) return [];
  return fm.pending_ensemble
    .filter((p) => typeof p?.run_id === 'string')
    .map((p) => ({ run_id: p.run_id, phase: typeof p.phase === 'string' ? p.phase : null }));
}

// ADR-0068 Decision 5 — what a child's request and its recorded results come
// to, for the fingerprint (a batch's results are a change of the child) and
// status. Null when the child holds no request, or an engineer older than the
// keys carries them unread. No failing test name or log reaches it.
export function verifySummary(fm) {
  const req = fm.verify_request;
  if (!req || typeof req !== 'object' || typeof req.id !== 'string') return null;
  const res = fm.verify_results && typeof fm.verify_results === 'object' && fm.verify_results.request_id === req.id
    ? fm.verify_results : null;
  const batches = Array.isArray(res?.batches) ? res.batches : [];
  return {
    request_id: req.id,
    answered_by: typeof req.answered_by === 'string' ? req.answered_by : null,
    batches: batches.length,
    results: batches.reduce((n, b) => n + (Array.isArray(b?.results) ? b.results.length : 0), 0),
    last_end: typeof batches.at(-1)?.end === 'string' ? batches.at(-1).end : null,
    // verify-exec: the latest batch, which the driver holds against its own
    // journal (verify-journal.mjs resumeFact). An id, no result.
    last_batch: typeof batches.at(-1)?.batch_id === 'string' ? batches.at(-1).batch_id : null,
    // When the request was recorded: a run with lanes runs batches in that order.
    recorded_at: typeof req.recorded_at === 'string' ? req.recorded_at : null,
    // The record as stored, digested: a `resume` line of the journal holds
    // only for the record it was decided on (verify-journal.mjs resumeFact).
    record_digest: recordDigest(req, fm.verify_results),
  };
}

// C163 A1b (ADR-0063, implementation note of 2026-11-07) — what the review
// gate reads of a child: its latest review outcome, whether that outcome holds
// the commit back (an acceptance of the owner's naming the attempt lets it;
// whether the tree moved since is Phase 7's to compare), each outcome, and
// whether the history is complete. From the orchestrator's byte copy of the
// persona library (scripts/lib/review-attempts.mjs), so the policy and the
// persona read one rule.
// An engineer older than the record carries its scalars through its
// forward-compat carrier, which its `read` lists under
// `_forward_compat_unknowns` (each `{key, value, raw}`): they are read from
// there, so its review record still holds the gate.
const REVIEW_KEYS = ['review_attempts', 'review_acceptance', 'review_bindings', 'review_binding_acceptance'];
function withCarriedReview(fm) {
  const carried = Array.isArray(fm?._forward_compat_unknowns) ? fm._forward_compat_unknowns : [];
  let out = fm;
  for (const u of carried) {
    if (REVIEW_KEYS.includes(u?.key) && fm[u.key] === undefined && typeof u.value === 'string') out = { ...out, [u.key]: u.value };
  }
  return out;
}

export function reviewSummary(fm) {
  const carried = withCarriedReview(fm ?? {});
  const g = reviewGate(carried);
  // C163 A2b — the committed comparison recorded last: what a landing report
  // shows as provisional, before the merge (ADR-0069 Decision 3).
  const comparison = latestCommittedComparison(carried);
  // C163 A2b — the owner's acceptance of a change its reviews do not vouch
  // for: Phase 7 refused the commit before it, so a lane parked on that refusal
  // is picked up when the owner gives it (policy.mjs childTuple).
  const bound = decodeBindingAcceptance(carried[REVIEW_BINDING_ACCEPTANCE_KEY]);
  const bindingAcceptance = bound.state === 'ok'
    ? { manifest_sha256: bound.doc.manifest_sha256, state: bound.doc.state, accepted_at: bound.doc.accepted_at }
    : bound.state === 'unreadable' ? { unreadable: true } : null;
  return {
    ...(comparison ? { comparison } : {}),
    ...(bindingAcceptance ? { binding_acceptance: bindingAcceptance } : {}),
    held: g.held,
    blocking: g.blocking,
    latest: g.latest,
    acceptance: {
      state: g.acceptance.state, attempt_id: g.acceptance.doc?.attempt_id ?? null, tree: g.acceptance.doc?.tree ?? null,
      // When the owner gave it: a re-acceptance moves nothing else when the
      // tree is the one accepted before (policy.mjs childTuple).
      accepted_at: g.acceptance.doc?.accepted_at ?? null,
      // Why a stale acceptance no longer covers the latest: another attempt,
      // or another outcome of the attempt accepted (with the one accepted).
      ...(g.acceptance.state === 'stale' ? { reason: g.acceptance.reason ?? null, outcome: g.acceptance.doc?.outcome ?? null } : {}),
    },
    outcomes: g.outcomes,
    history_incomplete: g.coverage.history_incomplete,
    reasons: g.coverage.reasons,
  };
}

// C163 A1b (critique of 2026-11-07, third pass) — whether the working tree is
// still the one the owner's acceptance names, asked of the persona, which
// compares what a review snapshot would hold, in the checkout this look is
// from. Only for a child of this checkout's branch, whose latest outcome blocks
// and whose acceptance otherwise covers it: a run with lanes decides from the
// main checkout, which reads no lane's tree, and judges a lane's step from a
// look in the lane. A tree that moved, or that cannot be compared, holds the
// lane, as Phase 7 would. A persona that cannot answer leaves it to Phase 7.
function compareAcceptedTree(child, { engCli, repoRoot, branch, o }) {
  const r = child?.review;
  if (child?.location !== 'active' || child.branch !== branch || r?.blocking !== true || r.held || r.acceptance?.state !== 'matches') return;
  const asked = node(engCli, ['review-gate', '--workflow-path', child.path, '--repo-root', repoRoot], o);
  const state = asked.code === 0 ? parseJson(asked.stdout)?.change : null;
  if (state?.state !== 'moved' && state?.state !== 'unreadable') return;
  child.review = { ...r, held: true, change: { state: state.state, reason: state.reason ?? null } };
}

// ADR-0072 Decision 1 — the child's critique outcome (the persona's
// `critique_outcome`, ADR-0072 groundwork), as the persona judges it: whether
// it is the current critique's, and what it left open. Asked of the persona's
// own reader (`state.mjs critique-outcome`), which binds it to the critique
// run, its latest attempt and its ledger generation; this side never decodes
// the record. Only for an active child that holds the key: a child with none
// (or an engineer older than the record, which carries it unread under
// `_forward_compat_unknowns` and has no reader) is null or unknown, and the
// policy keeps its halt on either. A reader that fails, or prints anything
// this projection does not know, is unknown too.
const OUTCOME_REASON_RE = /^[a-z][a-z-]{0,39}$/;
// The record version this projection knows (lib/critique-outcome.mjs
// CRITIQUE_OUTCOME_VERSION), and a git tree id (sha1 or sha256).
const OUTCOME_VERSION = 1;
const TREE_ID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const outcomeCount = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
export function critiqueSummary(read) {
  if (!read || typeof read !== 'object') return { current: false, reason: 'unreadable' };
  const doc = read.outcome && typeof read.outcome === 'object' ? read.outcome : null;
  const reason = typeof read.reason === 'string' && OUTCOME_REASON_RE.test(read.reason) ? read.reason : 'unknown';
  // Current only on the reader's own success state ('current'), over a record
  // of the version known here whose findings were recorded: a reader that says
  // current of anything else is not one this projection trusts.
  const out = {
    current: read.current === true && reason === 'current' && doc !== null
      && doc.v === OUTCOME_VERSION && doc.status === 'recorded',
    reason,
    run: Number.isInteger(doc?.run) ? doc.run : null,
    review_attempt: typeof doc?.review_attempt === 'string' ? doc.review_attempt : null,
    open_critical: outcomeCount(doc?.open_critical),
    open_major: outcomeCount(doc?.open_major),
    deferred: Array.isArray(doc?.deferred) ? doc.deferred.length : 0,
    // The tree it reviewed (the review snapshot's working tree, a git tree
    // id), and whether it names one: a current record that names none is not
    // settled evidence (lib/critique-outcome.mjs, `tree: null`). The policy
    // compares the id with the lane's working tree as a snapshot would hold
    // it now (verify-run.mjs suiteFact, `worktree_tree`).
    reviewed_tree: typeof doc?.tree?.worktree_tree === 'string' && TREE_ID_RE.test(doc.tree.worktree_tree) ? doc.tree.worktree_tree : null,
  };
  out.tree = out.reviewed_tree !== null;
  if (read.current === true && !out.current) return { ...out, reason: reason === 'current' ? 'unrecognized' : reason };
  if (out.current && (out.open_critical === null || out.open_major === null)) return { ...out, current: false, reason: 'unreadable' };
  return out;
}

export function observeCritique(fm, location, file, { engCli, o }) {
  if (location !== 'active' || !engCli) return null;
  const carried = Array.isArray(fm?._forward_compat_unknowns) && fm._forward_compat_unknowns.some((u) => u?.key === 'critique_outcome');
  if (carried) return { current: false, reason: 'older-persona' };
  if (fm?.critique_outcome === undefined) return null;
  const r = node(engCli, ['critique-outcome', '--workflow-path', file], o);
  if (r.code !== 0) return { current: false, reason: 'unreadable' };
  return critiqueSummary(parseJson(r.stdout));
}

function summarizeChild(fm, location, file, roots, critique = null) {
  return {
    location,
    path: file,
    relPath: relTo(roots, file),
    workflow_id: fm.workflow_id ?? null,
    // ADR-0068 Decision 5, item 6 — the active verb: the one that recorded a
    // pending request, which the driver resumes after a batch that did not pass.
    verb: typeof fm.verb === 'string' ? fm.verb : null,
    // C163 — the verb its dispatch named, recorded at its creation: what a
    // dispatch's first verb is judged by when the plan names none.
    dispatched_verb: typeof fm.dispatched_verb === 'string' ? fm.dispatched_verb : null,
    branch: fm.git_baseline?.branch ?? null,
    current_phase: fm.current_phase ?? null,
    terminal_marker: fm.terminal_marker === true,
    next_step: fm.next_step_kind
      ? { kind: fm.next_step_kind, verb: fm.next_step_verb ?? null, confidence: fm.next_step_confidence ?? null }
      : null,
    awaiting_owner: fm.awaiting_owner_gate
      ? { gate: fm.awaiting_owner_gate, pointer: fm.awaiting_owner_pointer ?? null, since: fm.awaiting_owner_since ?? null }
      : null,
    consensus: consensusFacts(fm, file, roots),
    workflow_type: fm.workflow_type ?? 'verb-chain',
    parent_detached: fm.parent_detached === true,
    pending_ensemble: Array.isArray(fm.pending_ensemble) ? fm.pending_ensemble.length : 0,
    pending_runs: Array.isArray(fm.pending_ensemble)
      ? fm.pending_ensemble.map((p) => p?.run_id).filter((id) => typeof id === 'string')
      : [],
    pending_rows: pendingRows(fm),
    ensemble_results: Array.isArray(fm.ensemble_results) ? fm.ensemble_results.length : 0,
    commit_manifest: Array.isArray(fm.commit_manifest) ? fm.commit_manifest.length : 0,
    progress: progressEvents(fm.host_history),
    verify: verifySummary(fm),
    review: reviewSummary(fm),
    // ADR-0072 Decision 1 — null when the child holds no critique outcome.
    critique,
    parent_workflow: fm.parent_workflow ?? null,
    originating_subtask: fm.originating_subtask ?? null,
    // C163 — the verbs that finished in it, from its phase notes
    // (phase-evidence.mjs): `{ sections, error }`.
    evidence: phaseEvidence(file),
  };
}

// Archived files are named `<id>.md`, or `<id>-<isoCompact>-<hex>.md` when the
// name was taken (both plugins' archiveWorkflow). Every root's homes, each
// physical file once (a home linked to another root's is read once).
function archivedCandidates(roots, homes, id) {
  const found = [];
  const seen = new Set();
  for (const root of roots) {
    for (const home of homes) {
      const dir = path.join(root, home, 'archive');
      let names;
      // Only absence (ENOENT) is no archive; a file in a directory's place
      // (ENOTDIR) is refused, as the state library's scans refuse it.
      try { names = fs.readdirSync(dir); } catch (err) {
        if (err.code === 'ENOENT') continue;
        throw err;
      }
      for (const n of names.sort()) {
        if (!(n === `${id}.md` || (n.startsWith(`${id}-`) && n.endsWith('.md')))) continue;
        const file = path.join(dir, n);
        const real = physical(file);
        if (real === null || seen.has(real)) continue;
        seen.add(real);
        found.push(file);
      }
    }
  }
  return found;
}

function readFrontmatter(stateCli, file, o) {
  const r = node(stateCli, ['read', '--workflow-path', file], o);
  if (r.code !== 0) return { error: failure(r, `state.mjs read ${file}`) };
  const fm = parseJson(r.stdout);
  return fm && typeof fm === 'object' ? { fm } : { error: `state.mjs read ${file} printed no JSON` };
}

function findArchived(stateCli, roots, homes, id, o) {
  let files;
  try { files = archivedCandidates(roots, homes, id); } catch (err) { return { error: err.message }; }
  const matches = [];
  for (const f of files) {
    const r = readFrontmatter(stateCli, f, o);
    if (r.error) return { error: r.error };
    if (r.fm.workflow_id === id) matches.push({ file: f, fm: r.fm });
  }
  if (matches.length > 1) return { ambiguous: matches.map((m) => m.file) };
  return matches[0] ?? null;
}

function observeGit(repoRoot, o) {
  const branch = run('git', ['-C', repoRoot, 'branch', '--show-current'], o);
  const head = run('git', ['-C', repoRoot, 'rev-parse', '--verify', '--quiet', 'HEAD'], o);
  // No optional lock: a look never refreshes the index, so the index a run with
  // lanes watches for a parked lane changes only when someone else writes it
  // (ADR-0068 Decision 1, item 6).
  const status = run('git', ['-C', repoRoot, 'status', '--porcelain', '--untracked-files=normal'], { ...o, env: { ...o.env, GIT_OPTIONAL_LOCKS: '0' } });
  const git = {
    branch: branch.code === 0 ? branch.stdout : '',
    head: head.code === 0 ? head.stdout : null,
    porcelain: status.code === 0 ? status.stdout : null,
  };
  git.detached = git.branch === '';
  git.clean = git.porcelain === '';
  if (branch.code !== 0 || status.code !== 0) git.error = failure(branch.code !== 0 ? branch : status, 'git');
  // C163 — the content of the checkout's files, where the porcelain status
  // stays the same across an edit of a file it already lists: the no-progress
  // rule's content fact (policy.mjs contentMoved). Null when git cannot
  // project it, and the rule then compares as before; never a fingerprint's.
  git.content = null;
  try {
    git.content = contentProjection(repoRoot);
  } catch (err) {
    git.contentError = String(err?.message ?? err).split('\n')[0];
  }
  return git;
}

function observeBrief(roots, repoRoot, o) {
  const r = node(path.join(roots.runtime, 'scripts', 'context.mjs'),
    ['entry-brief', '--host', 'claude', '--surface', 'cli', '--format', 'json', '--repo-root', repoRoot], o);
  const report = parseJson(r.stdout);
  if (r.code !== 0 || !report) return { briefError: failure(r, 'runtime:context entry-brief') };
  if (report.status !== 'computed') return { briefError: `entry-brief ${report.status} (${report.reason ?? 'no reason'})` };
  return { brief: report.brief };
}

// resolve-workflow's exit status when no root of the read set holds the id
// (1 is an error: two files hold it, or a root cannot be read).
const RESOLVE_NOT_FOUND = 3;

function locateMacro({ orchCli, repoRoot, roots, macroId, branch, o }) {
  if (macroId) {
    const resolved = node(orchCli, ['resolve-workflow', '--repo-root', repoRoot, '--workflow-id', macroId], o);
    if (resolved.code === 0 && resolved.stdout) return { file: resolved.stdout, archived: false };
    if (resolved.code !== RESOLVE_NOT_FOUND) return { error: failure(resolved, 'orchestrator resolve-workflow') };
    const archived = findArchived(orchCli, roots.readSet, ORCHESTRATOR_STATE_HOMES, macroId, o);
    if (archived?.error) return { error: archived.error };
    if (archived?.ambiguous) return { error: `more than one archived file holds macro ${macroId}: ${archived.ambiguous.join(', ')}` };
    if (archived) return { file: archived.file, archived: true, fm: archived.fm };
    return { error: `macro ${macroId} is neither active nor archived in the read set of ${repoRoot}` };
  }
  const active = node(orchCli, ['find-active', '--repo-root', repoRoot], o);
  if (active.code !== 0) return { error: failure(active, 'orchestrator find-active') };
  if (active.stdout) return { file: active.stdout, archived: false };
  if (!branch) return { none: true };
  const bySubtask = node(orchCli, ['find-macro', '--repo-root', repoRoot, '--subtask-branch', branch], o);
  if (bySubtask.code !== 0) return { error: failure(bySubtask, 'orchestrator find-macro') };
  if (bySubtask.stdout) return { file: bySubtask.stdout, archived: false };
  return { none: true };
}

// Whether a workflow file belongs to this attempt of the subtask: its parent,
// its subtask, its branch and (once recorded) its id. An archived file is
// held to the same test — a plan revision may move an in_progress subtask to
// another branch while it keeps the old engineer id.
function linkageProblems(child, { macroId, subtask }) {
  const wrong = [];
  if (child.parent_workflow !== macroId) wrong.push(`parent_workflow=${child.parent_workflow ?? 'none'}`);
  if (child.originating_subtask !== subtask.id) wrong.push(`originating_subtask=${child.originating_subtask ?? 'none'}`);
  if (child.branch !== subtask.branch) wrong.push(`branch=${child.branch ?? 'none'}, the plan says ${subtask.branch}`);
  if (subtask.engineer_workflow_id && child.workflow_id !== subtask.engineer_workflow_id) {
    wrong.push(`workflow_id=${child.workflow_id}, recorded ${subtask.engineer_workflow_id}`);
  }
  return wrong;
}

// The subtask's child, found again from a fresh discovery while the active
// file it found moved before its read: the child's own commit, in its lane,
// archives it at any time, and the archive is where the next discovery finds
// it.
function observeChild(args) {
  for (let attempt = 0; ; attempt += 1) {
    const child = observeChildOnce(args);
    if (!child.moved) return child;
    if (attempt >= MOVE_RETRIES) return { location: 'error', detail: child.detail };
  }
}

function observeChildOnce({ engCli, repoRoot, roots, macroId, subtask, o }) {
  if (typeof subtask.branch !== 'string' || subtask.branch.length === 0) {
    return { location: 'error', detail: 'the subtask records no branch' };
  }
  const active = node(engCli, ['find-active', '--repo-root', repoRoot, '--branch', subtask.branch], o);
  if (active.code !== 0) return { location: 'error', detail: failure(active, 'engineer find-active') };
  if (active.stdout) {
    const r = readFrontmatter(engCli, active.stdout, o);
    if (r.error) return vanished(active.stdout) ? { moved: true, detail: r.error } : { location: 'error', detail: r.error };
    const child = summarizeChild(r.fm, 'active', active.stdout, roots.scan, observeCritique(r.fm, 'active', active.stdout, { engCli, o }));
    const wrong = linkageProblems(child, { macroId, subtask });
    if (wrong.length > 0) return { ...child, location: 'linkage-mismatch', detail: wrong.join(', ') };
    return child;
  }
  const id = subtask.engineer_workflow_id;
  if (!id) return { location: 'unrecorded' };
  const archived = findArchived(engCli, roots.scan, ENGINEER_STATE_HOMES, id, o);
  if (archived?.error) return { location: 'error', workflow_id: id, detail: archived.error };
  if (archived?.ambiguous) return { location: 'ambiguous', workflow_id: id, detail: archived.ambiguous.join(', ') };
  if (!archived) return { location: 'missing', workflow_id: id };
  const child = summarizeChild(archived.fm, 'archived', archived.file, roots.scan);
  const wrong = linkageProblems(child, { macroId, subtask });
  if (wrong.length > 0) return { ...child, location: 'linkage-mismatch', detail: wrong.join(', ') };
  return child;
}

// Every live engineer workflow claiming the macro, from a fresh enumeration
// of every home each time a listed file moved during the listing (archived,
// renamed, or a link to it removed): a file gone now may live on under
// another name, so its absence alone is never no claim.
function listClaims(args) {
  for (let attempt = 0; ; attempt += 1) {
    const r = listClaimsOnce(args);
    if (!r.moved) return r;
    if (attempt >= MOVE_RETRIES) return { error: `the workflows kept moving while they were listed: ${r.moved}` };
  }
}

function listClaimsOnce({ engCli, roots, macroId, o }) {
  const list = [];
  const seen = new Set();
  for (const dir of roots.scan.flatMap((root) => ENGINEER_STATE_HOMES.map((home) => path.join(root, home, 'workflows')))) {
    let names;
    // Only absence (ENOENT) is an empty home; a file in a directory's place
    // (ENOTDIR) is refused, as the state library's scans refuse it.
    try { names = fs.readdirSync(dir); } catch (err) {
      if (err.code === 'ENOENT') continue;
      return { error: `cannot list ${dir}: ${err.message}` };
    }
    for (const n of names.filter((x) => x.endsWith('.md')).sort()) {
      const file = path.join(dir, n);
      let real;
      try { real = physical(file); } catch (err) { return { error: `cannot read ${file}: ${err.message}` }; }
      // Gone or replaced since the listing: list again. A link whose target is
      // missing is no workflow, and is skipped.
      if (real === null) {
        let kind;
        try { kind = missingKind(file); } catch (err) { return { error: `cannot read ${file}: ${err.message}` }; }
        if (kind === 'moved') return { moved: `${file} moved before it was read` };
        continue;
      }
      if (seen.has(real)) continue;
      seen.add(real);
      // Moved during its read (a link to it removed included): list again,
      // with nothing counted as seen.
      const r = readFrontmatter(engCli, file, o);
      if (r.error) return vanished(file) ? { moved: r.error } : { error: r.error };
      if (r.fm.parent_workflow !== macroId) continue;
      list.push({
        id: r.fm.workflow_id ?? null,
        path: file,
        relPath: relTo(roots.scan, file),
        originating_subtask: r.fm.originating_subtask ?? null,
        branch: r.fm.git_baseline?.branch ?? null,
        pending_runs: Array.isArray(r.fm.pending_ensemble)
          ? r.fm.pending_ensemble.map((p) => p?.run_id).filter((id) => typeof id === 'string')
          : [],
        pending_rows: pendingRows(r.fm),
      });
    }
  }
  return { list };
}

const needsLanding = (child) => child.location === 'archived' && child.terminal_marker === true
  && child.current_phase !== 'close-complete';

/**
 * Assemble the view.
 *
 * @param o.repoRoot  the repository (worktree toplevel) the run drives
 * @param o.roots     {orchestrator, engineer, runtime}
 * @param o.macroId   the macro this run is pinned to (null on the first look)
 * @param o.fetch     fetch origin's integration branch before a landing check
 * @param o.env       the environment for every CLI (PATH finds gh)
 */
export function observe({ repoRoot, roots, macroId = null, fetch = true, env = process.env }) {
  const o = { cwd: repoRoot, env };
  const orchCli = path.join(roots.orchestrator, 'scripts', 'state.mjs');
  const engCli = path.join(roots.engineer, 'scripts', 'state.mjs');
  const view = {
    repoRoot,
    git: observeGit(repoRoot, o),
    brief: null, briefError: null,
    macro: null, macroLookupError: null,
    ready: null, readyError: null,
    children: {}, foreign: null, claims: [], claimsError: null,
    landing: {}, fetch: { attempted: false, ok: null, detail: null },
  };
  Object.assign(view, observeBrief(roots, repoRoot, o));

  const stateRoots = observeRoots(orchCli, repoRoot, o);
  if (stateRoots.error) { view.macroLookupError = stateRoots.error; return view; }
  const located = locateMacro({ orchCli, repoRoot, roots: stateRoots, macroId, branch: view.git.branch, o });
  if (located.error) { view.macroLookupError = located.error; return view; }
  if (located.none) return view;
  let fm = located.fm;
  if (!fm) {
    const r = readFrontmatter(orchCli, located.file, o);
    if (r.error) { view.macroLookupError = r.error; return view; }
    fm = r.fm;
  }
  const id = fm.workflow_id ?? path.basename(located.file, '.md');
  view.macro = {
    id, path: located.file, relPath: relTo(stateRoots.scan, located.file), archived: located.archived, fm,
    consensus: consensusFacts(fm, located.file, stateRoots.scan),
  };

  // next-ready reads an archived file too: the approval facts decide whether
  // an archived macro counts as completed (a plan edited during the last step).
  const ready = node(orchCli, ['next-ready', '--workflow-path', located.file], o);
  const readyJson = parseJson(ready.stdout);
  if (ready.code !== 0 || !readyJson) view.readyError = failure(ready, 'orchestrator next-ready');
  else view.ready = readyJson;
  if (located.archived) return view;

  const subtasks = Array.isArray(fm.plan?.subtasks) ? fm.plan.subtasks : [];
  const childPaths = new Set();
  for (const s of subtasks) {
    if (s?.status !== 'in_progress') continue;
    const child = observeChild({ engCli, repoRoot, roots: stateRoots, macroId: id, subtask: s, o });
    compareAcceptedTree(child, { engCli, repoRoot, branch: view.git.branch, o });
    view.children[s.id] = child;
    if (child.path) childPaths.add(child.path);
  }

  // Every live engineer workflow that claims this macro, whatever its
  // branch: a dispatch interrupted before it recorded in_progress leaves one
  // behind a subtask that still reads pending.
  const claims = listClaims({ engCli, roots: stateRoots, macroId: id, o });
  if (claims.error) view.claimsError = claims.error;
  else view.claims = claims.list;

  // A live engineer workflow on the checked-out branch that is none of the
  // in_progress subtasks' children.
  // One that moved before its read is looked for again (MOVE_RETRIES).
  for (let attempt = 0; view.git.branch; attempt += 1) {
    const here = node(engCli, ['find-active', '--repo-root', repoRoot], o);
    if (here.code !== 0) {
      view.foreign = { id: null, path: null, relPath: null, detail: failure(here, 'engineer find-active') };
    } else if (here.stdout && !childPaths.has(here.stdout)) {
      const r = readFrontmatter(engCli, here.stdout, o);
      if (r.error && attempt < MOVE_RETRIES && vanished(here.stdout)) continue;
      if (r.error) {
        view.foreign = { id: null, path: here.stdout, relPath: relTo(stateRoots.scan, here.stdout), detail: r.error };
      } else {
        const parent = r.fm.parent_workflow ?? null;
        const sub = subtasks.find((s) => s?.id === r.fm.originating_subtask);
        view.foreign = {
          id: r.fm.workflow_id ?? null,
          path: here.stdout,
          relPath: relTo(stateRoots.scan, here.stdout),
          detail: parent !== id ? `its parent is ${parent ?? 'none'}`
            : `its subtask ${r.fm.originating_subtask ?? '?'} is ${sub?.status ?? 'not in the plan'}`,
        };
      }
    }
    break;
  }

  const toLand = subtasks.filter((s) => s?.status === 'in_progress' && view.children[s.id] && needsLanding(view.children[s.id]));
  if (toLand.length > 0) {
    const integration = fm.git_baseline?.branch ?? null;
    if (fetch && integration) {
      // The ref the landing checks read, named outright (lanes.mjs
      // fetchBaseline): under a configured mapping that does not cover the
      // branch, `git fetch origin <branch>` succeeds and leaves it stale.
      const f = run('git', ['-C', repoRoot, 'fetch', '--quiet', '--no-tags', '--refmap=', 'origin',
        `+refs/heads/${integration}:refs/remotes/origin/${integration}`], { ...o, timeout: NETWORK_TIMEOUT_MS });
      view.fetch = { attempted: true, ok: f.code === 0, detail: f.code === 0 ? null : failure(f, `git fetch origin ${integration}`) };
    }
    for (const s of toLand) {
      const r = node(orchCli, ['resolve-landing', '--repo-root', repoRoot, '--workflow-path', located.file, '--subtask-id', s.id],
        { ...o, timeout: NETWORK_TIMEOUT_MS });
      const json = parseJson(r.stdout);
      if (json && typeof json === 'object' && typeof json.ok === 'boolean') view.landing[s.id] = json;
      else view.landing[s.id] = { error: failure(r, `resolve-landing ${s.id}`) };
    }
  }
  return view;
}
