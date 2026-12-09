// ADR-0074 Decision 4, item 3 (implementation note of 2026-12-09, B2) — what
// a continued step's claim needs from outside the workflow file: the executor
// that takes it, whether a recorded executor still runs, what an interrupted
// step may have left to reconcile, and the digest of the evidence a step
// moves on. The reducer that decides a claim is continuation-records.mjs's;
// the state CLI (`continue-claim`) resolves these before its lock and writes
// the result under it. Copied, byte for byte, into the orchestrator
// (plugins/orchestrator/scripts/lib/continue-claim.mjs).
//
// The rules:
// - An executor is a session and a process that outlives the step: on Claude
//   Code, the session id the host exports (CLAUDE_CODE_SESSION_ID) and the
//   host's own process (CLAUDE_PID), which must be an ancestor of this one
//   with the start time its fingerprint reads, in the clock it was read in.
//   Anything else is no executor (`executor-unknown`), and no claim is taken.
// - On Codex no process that outlives the step can be verified (its tools
//   run in a sandbox of their own): no executor, so a continued step there
//   stops before its claim (the honest limit, Decision 4 item 3's note).
// - The executor's fingerprint is recorded sealed: the fields of its kind a
//   reader requires (continuation-records.mjs, the R1 readers included),
//   with every command line as `sha256:<hex>`, never the line itself, which
//   may carry a prompt (sealFingerprint). Two are compared in that form only.
// - A recorded executor is `gone` when a Linux machine booted since (its boot
//   id differs), no process has its pid, or another process does (its sealed
//   fingerprint differs); `live` when it matches; `unknown` otherwise: a
//   reader in another pid or time namespace than the one recorded (a pid
//   there names another process, a start time there is offset), a clock that
//   cannot be read, or a fingerprint that cannot be compared. A macOS boot
//   time moves when the wall clock is set, so there the process's own start
//   decides. `unknown` keeps every other executor out. An executor whose
//   fingerprint no reader could compare is none (`executor-unknown`).
// - Reconciliation facts are read on the workflow whether or not a claim is
//   held: a peer run pending on it (settled through the verb's settle from
//   its ledger), and commits whose Workflow-ID trailer names it in
//   baseline..HEAD while it is not yet terminal (Phase 7's recovery records
//   them). A remote write is a `land` step's, reconciled by that slice.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

import { clockDomain, fingerprintForPid, isPinnedReading, isProcessAlive, processLineage } from './process-identity.mjs';
import { decodeReviewAttempts, decodeReviewBindings } from './review-attempts.mjs';

const SESSION_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const HASH_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
export const WORKFLOW_ID_TRAILER = 'Workflow-ID:';

const unknown = (detail) => ({ ok: false, reason: 'executor-unknown', detail, executor: null });

/**
 * The executor of this process: `{ ok, executor, reason, detail }`. `host` is
 * the host the CLI was told it runs on; `selfPid` and `system` are seams.
 */
export async function resolveExecutor({ host, env = process.env, selfPid = process.pid, system } = {}) {
  if (host === 'codex') return unknown('on Codex no process that outlives the step can be verified, so no continued step takes a claim there (ADR-0074 Decision 4, item 3)');
  if (host !== 'claude') return unknown(`no executor is known for host ${JSON.stringify(host)}`);
  const session = env.CLAUDE_CODE_SESSION_ID;
  if (typeof session !== 'string' || !SESSION_RE.test(session)) return unknown('CLAUDE_CODE_SESSION_ID names no session');
  const pid = /^[1-9]\d{0,9}$/.test(env.CLAUDE_PID ?? '') ? Number(env.CLAUDE_PID) : null;
  if (pid === null) return unknown('CLAUDE_PID names no process');
  const sys = system ? { system } : {};
  const lineage = await processLineage(selfPid, sys);
  const ancestor = lineage?.ancestors?.find((a) => a.pid === pid) ?? null;
  if (ancestor === null) return unknown(`process ${pid} (CLAUDE_PID) is not an ancestor of this one, or the ancestry cannot be read`);
  const clock = lineage.clock ?? (await clockDomain(sys));
  const read = await fingerprintForPid(pid, { clock, ...sys });
  if (read.kind === 'linux_proc_starttime' && ancestor.starttime !== null && read.starttime !== ancestor.starttime) {
    return unknown(`process ${pid} changed while it was read`);
  }
  const fingerprint = sealFingerprint(read, clock);
  // A fingerprint no later reader can compare is no executor: its liveness
  // would read unknown for good, and only the owner could end its claim.
  if (!comparableFingerprint(fingerprint)) {
    return unknown(`process ${pid} (CLAUDE_PID) has no start time a later reader can compare, or no clock it was read in`);
  }
  return { ok: true, reason: null, detail: null, executor: { host, session, pid, fingerprint } };
}

/**
 * Whether a later reader can compare a sealed fingerprint: one read in a
 * clock, of a kind with a start time (Linux), or with the reading under one
 * environment (macOS `pinned`), which sealedComparison compares.
 */
export function comparableFingerprint(fp) {
  if (fp === null || typeof fp !== 'object' || typeof fp.clock !== 'string' || fp.clock === '') return false;
  return fp.kind === 'linux_proc_starttime' || (fp.kind === 'macos_lstart_command' && fp.pinned !== undefined);
}

const sealed = (text) => `sha256:${createHash('sha256').update(String(text ?? '')).digest('hex')}`;

/**
 * A fingerprint as a claim records it: its kind's fields as a reader requires
 * them, every command line sealed as `sha256:<hex>`, and the clock. On
 * macOS the reading in the caller's locale (`lstart`), which holds the whole
 * line when ps prints a date the reader cannot split off, is sealed too; the
 * reading under one environment (`pinned`, a C-locale start alone and the
 * line) keeps its start and seals its line, and is left out when there was
 * none.
 */
export function sealFingerprint(read, clock) {
  if (read?.kind === 'linux_proc_starttime' && typeof read.starttime === 'string') return { kind: read.kind, starttime: read.starttime, command: sealed(read.command), clock };
  if (read?.kind === 'macos_lstart_command' && typeof read.lstart === 'string' && read.lstart !== '') {
    const p = isPinnedReading(read.pinned) ? read.pinned : null;
    return { kind: read.kind, lstart: sealed(read.lstart), command: sealed(read.command), ...(p === null ? {} : { pinned: { lstart: p.lstart, command: sealed(p.command) } }), clock };
  }
  return { kind: 'none', clock };
}

/** What two sealed fingerprints say: match, differ or unknown. */
export function sealedComparison(recorded, current) {
  if (!recorded || recorded.kind === 'none' || !current || current.kind === 'none') return 'unknown';
  if (recorded.kind !== current.kind) return 'differ';
  if (recorded.kind === 'linux_proc_starttime') return recorded.starttime === current.starttime ? 'match' : 'differ';
  if (recorded.kind === 'macos_lstart_command') {
    const [a, b] = [recorded.pinned, current.pinned];
    if (!a || !b) return 'unknown';
    // Another start is another process. The same start under another command
    // line may be the process rewriting what ps shows: not proof it is gone.
    if (a.lstart !== b.lstart) return 'differ';
    return a.command === b.command ? 'match' : 'unknown';
  }
  return 'unknown';
}

// A clock's parts (clockDomain): a Linux clock is `<boot id>/<time
// namespace>/<pid namespace>`, a macOS one its boot time.
const clockParts = (clock) => {
  if (typeof clock !== 'string' || clock === '') return null;
  if (clock.startsWith('darwin-boot/')) return { darwin: true };
  const [boot, timens, pidns] = clock.split('/');
  return { darwin: false, boot, timens: timens ?? null, pidns: pidns ?? null };
};

/** Whether a recorded executor still runs: `live`, `gone` or `unknown`. */
export async function executorLiveness(executor, { system, alive = isProcessAlive } = {}) {
  if (executor === null || typeof executor !== 'object' || !Number.isInteger(executor.pid) || executor.pid <= 0) return 'gone';
  const sys = system ? { system } : {};
  const recorded = clockParts(executor.fingerprint?.clock);
  if (recorded === null) return 'unknown';
  const here = clockParts(await clockDomain(sys));
  if (here === null) return 'unknown';
  if (here.darwin !== recorded.darwin) return 'unknown';
  if (!here.darwin) {
    // A Linux boot id changes only at a boot. A pid read in another pid
    // namespace names another process, and a start time read in another time
    // namespace is offset: neither tells.
    if (here.boot !== recorded.boot) return 'gone';
    if (here.pidns !== recorded.pidns || here.timens !== recorded.timens) return 'unknown';
  }
  // A macOS boot time moves when the wall clock is set; the process's own
  // start, read at its fork, decides instead.
  if (!(await alive(executor.pid))) return 'gone';
  const current = sealFingerprint(await fingerprintForPid(executor.pid, { clock: executor.fingerprint.clock, ...sys }), executor.fingerprint.clock);
  if (current.kind === 'none') return (await alive(executor.pid)) ? 'unknown' : 'gone';
  const state = sealedComparison(executor.fingerprint, current);
  return state === 'match' ? 'live' : state === 'differ' ? 'gone' : 'unknown';
}

/**
 * The commits in baseline..HEAD whose Workflow-ID trailer is exactly
 * `workflowId` (a mention in a body, or another id it prefixes, is none), or
 * null when git cannot say (a baseline that is no commit, a tree included).
 * An all-zero baseline (a workflow begun on an unborn branch) reads all of
 * HEAD; an unborn HEAD has none, and a HEAD git cannot read is null.
 */
export function markedCommits({ repoRoot, baseline, workflowId, env = process.env }) {
  if (typeof baseline !== 'string' || !HASH_RE.test(baseline) || typeof workflowId !== 'string' || workflowId === '') return null;
  const zero = /^0+$/.test(baseline);
  if (!zero && gitLine(repoRoot, ['rev-parse', '--verify', '-q', `${baseline}^{commit}`], env) !== baseline) return null;
  if (headCommit({ repoRoot, env }) === null) return zero && headUnborn({ repoRoot, env }) ? [] : null;
  const range = zero ? 'HEAD' : `${baseline}..HEAD`;
  const r = spawnSync('git', ['-C', repoRoot, 'log', '-z', '--format=%H%x00%(trailers:key=Workflow-ID,valueonly,separator=%x01)', range], { encoding: 'utf8', env });
  if (r.status !== 0) return null;
  const fields = r.stdout.split('\0');
  const marked = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const hash = fields[i].trim();
    if (!HASH_RE.test(hash)) return null;
    if (fields[i + 1].split('\x01').map((v) => v.trim()).includes(workflowId)) marked.push(hash);
  }
  return marked;
}

const gitLine = (repoRoot, args, env) => {
  const r = spawnSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', env });
  return r.status === 0 && typeof r.stdout === 'string' ? r.stdout.trim() : null;
};

/** Whether HEAD names a branch that has no commit yet (git could read it). */
export function headUnborn({ repoRoot, env = process.env }) {
  const ref = gitLine(repoRoot, ['symbolic-ref', '-q', 'HEAD'], env);
  return ref !== null && ref.startsWith('refs/heads/') && gitLine(repoRoot, ['for-each-ref', '--format=%(refname)', ref], env) === '';
}

/** HEAD's commit, or null (unborn, or git cannot say). */
export function headCommit({ repoRoot, env = process.env }) {
  const r = spawnSync('git', ['-C', repoRoot, 'rev-parse', '--verify', '-q', 'HEAD^{commit}'], { encoding: 'utf8', env });
  return r.status === 0 && HASH_RE.test(r.stdout.trim()) ? r.stdout.trim() : null;
}

/**
 * What an interrupted step left to reconcile: `{ open, facts }`, each fact
 * `{ kind: peer|commit|unknown, detail }`. `marked` is markedCommits's
 * answer (null when git could not say, which leaves the facts open).
 */
export function reconcileFacts(frontmatter, { marked = [] } = {}) {
  const fm = frontmatter ?? {};
  const facts = [];
  for (const p of Array.isArray(fm.pending_ensemble) ? fm.pending_ensemble : []) {
    facts.push({ kind: 'peer', detail: `peer run ${p.run_id} (${p.ensemble_type}, ${p.phase}) is pending: settle it from its ledger first` });
  }
  if (marked === null) facts.push({ kind: 'unknown', detail: 'the commits of this workflow cannot be read from git' });
  else if (marked.length > 0 && fm.terminal_marker !== true) {
    facts.push({ kind: 'commit', commits: marked, detail: `${marked.length} commit(s) marked ${WORKFLOW_ID_TRAILER} ${fm.workflow_id} (${marked.map((h) => h.slice(0, 12)).join(', ')}) stand on the branch of a workflow not yet terminal: rerun its commit step, which records them` });
  }
  // `blocking`: what keeps every step out, the interrupted step's own rerun
  // included (a peer run to settle, or facts git cannot read); a commit fact
  // alone is reconciled by that rerun, the commit step's recovery.
  return { open: facts.length > 0, blocking: facts.some((f) => f.kind !== 'commit'), facts };
}

// A review that read the work (review-attempts.mjs): a usable outcome. An
// attempt that failed, degraded, found no peer, was malformed, superseded,
// skipped (a skip records no review of its own, whatever its reason), or is
// still open, is no evidence.
const USABLE_OUTCOMES = new Set(['passed', 'concerns', 'conflict']);
const usable = (a) => USABLE_OUTCOMES.has(a?.outcome);
const UNREADABLE = Symbol('unreadable');
// The latest usable attempt, or null: a new one is always listed last, and
// the ledger's compaction drops older attempts first, so a step that only
// added attempts of no evidence, or whose write compacted the ledger, leaves
// it as it was.
const latestAttemptOf = (raw) => {
  if (raw === undefined || raw === null) return null;
  const decoded = decodeReviewAttempts(raw);
  if (decoded.doc === null) return UNREADABLE;
  const a = decoded.doc.attempts.filter((x) => x.state === 'closed' && usable(x)).at(-1);
  return a === undefined ? null : [a.id, a.type, a.outcome, a.tree?.worktree_tree ?? null];
};
// The committed comparison recorded for HEAD (review bindings, keyed by
// commit, read by their own decoder), or null: its state, tree, manifest and
// the owner's acceptance, not its time.
const comparisonOf = (raw, head) => {
  const decoded = decodeReviewBindings(raw);
  if (decoded.state === 'absent') return null;
  if (decoded.doc === null) return UNREADABLE;
  if (typeof head !== 'string') return null;
  const c = decoded.doc.comparisons?.[head];
  return c ? [c.state ?? null, c.result_tree ?? null, c.manifest_sha256 ?? null, c.accepted === true] : null;
};

/**
 * The digest of the evidence a step moves on (sha256 hex): the phase, the
 * terminal marker, HEAD, the pending peer runs, the latest usable review
 * attempt (its id, outcome and tree; none recorded reads as none usable), the
 * committed comparison recorded for HEAD and, for a macro, each subtask's status and
 * commit. With the next step and the tree it tells a step that made no
 * progress (progressEqual). Null when the review ledger or the bindings
 * cannot be read by their own decoders: evidence that cannot be told is no
 * progress.
 */
export function evidenceDigest(frontmatter, { head = null } = {}) {
  const fm = frontmatter ?? {};
  const subtasks = Array.isArray(fm.plan?.subtasks) ? fm.plan.subtasks.map((s) => [s.id, s.status, s.commit ?? null]) : null;
  const facts = {
    phase: fm.current_phase ?? null,
    terminal: fm.terminal_marker === true,
    head,
    pending: Array.isArray(fm.pending_ensemble) ? fm.pending_ensemble.map((p) => p.run_id) : [],
    attempt: latestAttemptOf(fm.review_attempts),
    comparison: comparisonOf(fm.review_bindings, head),
    subtasks,
  };
  if (facts.attempt === UNREADABLE || facts.comparison === UNREADABLE) return null;
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex');
}
