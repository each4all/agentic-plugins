// C163 A2b — the change a review is bound to, read from git (ADR-0069).
//
// Decision 1: a review records its change as a base, a result tree and the
// per-path transition list between them, from one plumbing command run with no
// inherited GIT_* variable, whatever the user's diff settings. Decision 2: a
// committed or landed change is the same change when the reviews that answer
// for its paths hold the same transitions.
//
// The rule itself is pure and lives in lib/review-attempts.mjs
// (`compareWithBindings`); this module computes what it compares: the landing
// branch, the merge base, the manifests, the commits of an interval, and the
// state-root lookup of a landing's workflow. Nothing here writes a workflow.

import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { attemptsOfOtherChange, CHANGE_IDENTITY_VERSION, compareWithBindings, decodeReviewBindings, entryPath, manifestDigest, REVIEW_BINDINGS_KEY } from './review-attempts.mjs';
import { readSet, SHARED_HOMES } from './state-root.mjs';

// Fetching the ref is best effort, and short: a review or a commit never waits
// on the network for long, and a stale ref is a limit the landed comparison
// covers (Decision 1, item 3).
const FETCH_TIMEOUT_MS = 20_000;

// Decision 1, item 5 — the one projection every manifest goes through, with no
// inherited GIT_* variable: a selector in the environment would read another
// repository. Replacement objects are off for every read: a local
// `refs/replace/` entry would put other bytes behind a recorded id, so a tree,
// a manifest or a blob would read as content no review saw.
function gitEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', ...extra };
}

// The records of a `git log` whose format ends each of `fields` fields with a
// NUL (`%H` first), each an array of `fields` strings, or null when the output
// is not that list: a record that does not open with a commit id (an output
// encoding other than UTF-8, a format git did not honour) is never read as a
// commit naming no workflow.
function logRecords(buf, fields) {
  const parts = buf.toString('utf8').split('\0');
  if (parts.length % fields !== 1 || parts[parts.length - 1].trim() !== '') return null;
  const out = [];
  for (let i = 0; i + fields < parts.length; i += fields) {
    const rec = parts.slice(i, i + fields);
    rec[0] = rec[0].trim();
    if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(rec[0])) return null;
    out.push(rec);
  }
  return out;
}

function git(repoRoot, args, { env = {}, input = undefined, timeout = undefined, buffer = false } = {}) {
  try {
    const stdout = execFileSync('git', ['-C', repoRoot, ...args], {
      env: gitEnv(env),
      input,
      timeout,
      maxBuffer: 256 * 1024 * 1024,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    return { ok: true, status: 0, stdout: buffer ? stdout : stdout.toString('utf8').trim() };
  } catch (err) {
    // `status` is git's exit code, null when it was killed (a timeout) or never ran.
    return { ok: false, status: typeof err?.status === 'number' ? err.status : null, stdout: buffer ? Buffer.alloc(0) : '', stderr: String(err?.stderr ?? err?.message ?? err).trim() };
  }
}

/**
 * The paths the snapshot removes (SNAPSHOT_EXCLUDED_PATHSPECS of
 * lib/peer-snapshot.mjs, the state homes), dropped from every manifest:
 * unfiltered, a tracked file under a state home reads as deleted in a reviewed
 * manifest and is absent from a committed one (measured, ADR-0069 P3).
 */
export function isExcludedFromManifest(path) {
  if (path === '.agentic-plugins/state' || path.startsWith('.agentic-plugins/state/')) return true;
  return /^\.claude\/agentic-[^/]*\/.+$/.test(path);
}

// `ignoreBOM`: a leading U+FEFF is part of a file name, never a byte-order mark
// to strip, or `other` and `\u{FEFF}other` would be one path (critique of
// 2026-11-07, MAJOR 2). Buffer's own decoding, used elsewhere here, keeps it.
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * The manifest from one tree to another (Decision 1, item 5), each entry one
 * line `<old mode> <new mode> <old id> <new id> <status>\t<path>`, in git's
 * order. `reason` says why there is none: git failed, or a path is not UTF-8
 * text, which no record could hold as itself.
 */
export function manifestBetween(repoRoot, baseTree, resultTree, { timeout = undefined } = {}) {
  const r = git(repoRoot, ['diff-tree', '-r', '-z', '--raw', '--no-renames', '--full-index', '--ignore-submodules=none', baseTree, resultTree], { buffer: true, timeout });
  if (!r.ok) return { entries: null, reason: 'manifest-unreadable', detail: r.stderr };
  const entries = [];
  let at = 0;
  const out = r.stdout;
  while (at < out.length) {
    const metaEnd = out.indexOf(0, at);
    if (metaEnd === -1) break;
    const pathEnd = out.indexOf(0, metaEnd + 1);
    if (pathEnd === -1) break;
    const meta = out.subarray(at, metaEnd).toString('latin1').replace(/^:/, '');
    let path;
    try {
      path = UTF8.decode(out.subarray(metaEnd + 1, pathEnd));
    } catch {
      return { entries: null, reason: 'path-not-utf8' };
    }
    at = pathEnd + 1;
    if (!isExcludedFromManifest(path)) entries.push(`${meta}\t${path}`);
  }
  return { entries, reason: null };
}

/**
 * The branch to land on (Decision 1, item 3): an explicit argument, else the
 * parent macro's integration branch, else the repository's default branch, the
 * one `refs/remotes/origin/HEAD` points to. With none of them, no branch.
 */
export function resolveLandingBranch({ repoRoot, argument = null, macroBranch = null }) {
  if (typeof argument === 'string' && argument !== '') return { branch: argument, source: 'argument' };
  if (typeof macroBranch === 'string' && macroBranch !== '') return { branch: macroBranch, source: 'macro' };
  const r = git(repoRoot, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  const m = r.ok ? /^refs\/remotes\/origin\/(.+)$/.exec(r.stdout) : null;
  if (m) return { branch: m[1], source: 'default' };
  return { branch: null, source: null, reason: 'no-landing-branch' };
}

/**
 * The `git_baseline.branch` of a macro's frontmatter, read from its text: a
 * persona's parser refuses a macro's schema. Looked up at its recorded path,
 * then where an archive moves it.
 */
export function macroBranchOf(frontmatter) {
  const recorded = frontmatter?.parent_workflow_path;
  if (typeof recorded !== 'string' || recorded === '') return null;
  const archived = recorded.replace(/\/workflows\/([^/]+)$/, '/archive/$1');
  for (const file of [recorded, archived]) {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const m = /^git_baseline:[ \t]*\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+branch:[ \t]*"?([^"\r\n]+)"?[ \t]*\r?$/m.exec(text);
    if (m) return m[1];
  }
  return null;
}

function hasOrigin(repoRoot) {
  return git(repoRoot, ['remote', 'get-url', 'origin']).ok;
}

// The ref the branch to land on is read from: the remote-tracking one, the ref
// the landing resolver checks; the local branch only with no `origin` remote.
function landingRef(repoRoot, branch) {
  const ref = hasOrigin(repoRoot) ? `refs/remotes/origin/${branch}` : `refs/heads/${branch}`;
  return git(repoRoot, ['show-ref', '--verify', '--quiet', ref]).ok ? ref : null;
}

/** Bring the remote-tracking ref up to date where it can; never a refusal. */
export function refreshLandingRef(repoRoot, branch) {
  if (!hasOrigin(repoRoot)) return false;
  return git(repoRoot, ['fetch', '--quiet', '--no-tags', '--refmap=', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { timeout: FETCH_TIMEOUT_MS }).ok;
}

// The one merge base of a commit and the branch to land on, or why not: with
// several best bases none is chosen (measured, ADR-0069 P2).
function singleBase(repoRoot, head, ref) {
  const r = git(repoRoot, ['merge-base', '--all', head, ref]);
  const bases = r.ok ? r.stdout.split('\n').filter(Boolean) : [];
  if (bases.length === 0) return { base: null, reason: 'no-merge-base' };
  if (bases.length > 1) return { base: null, reason: 'several-merge-bases' };
  return { base: bases[0], reason: null };
}

const treeOf = (repoRoot, rev) => {
  const r = git(repoRoot, ['rev-parse', '--verify', '--quiet', `${rev}^{tree}`]);
  return r.ok && r.stdout ? r.stdout : null;
};

const objectFormatOf = (repoRoot) => {
  const r = git(repoRoot, ['rev-parse', '--show-object-format']);
  return r.ok ? r.stdout : null;
};

/**
 * The identity of a reviewed change (Decision 1): `{identity}`, with its
 * `manifest` list, or `{identity: null, reason}`, why the review records none.
 */
export function captureIdentity({ repoRoot, head, resultTree, source, capturedAt, argument = null, macroBranch = null, flagged = [], refresh = true }) {
  const none = (reason) => ({ identity: null, reason });
  if (flagged.length > 0) return none('index-flags');
  if (typeof resultTree !== 'string' || resultTree === '') return none('no-capture');
  if (typeof head !== 'string' || head === '') return none('unborn-branch');
  const landing = resolveLandingBranch({ repoRoot, argument, macroBranch });
  if (landing.branch === null) return none(landing.reason);
  if (refresh) refreshLandingRef(repoRoot, landing.branch);
  const ref = landingRef(repoRoot, landing.branch);
  if (ref === null) return none('no-landing-ref');
  const { base, reason } = singleBase(repoRoot, head, ref);
  if (base === null) return none(reason);
  const baseTree = treeOf(repoRoot, base);
  const objectFormat = objectFormatOf(repoRoot);
  if (baseTree === null || objectFormat === null) return none('identity-unreadable');
  const { entries, reason: why } = manifestBetween(repoRoot, baseTree, resultTree);
  if (entries === null) return none(why);
  return {
    identity: {
      v: CHANGE_IDENTITY_VERSION,
      object_format: objectFormat,
      base: { commit: base, tree: baseTree, branch: landing.branch, source: landing.source },
      result_tree: resultTree,
      source,
      captured_at: capturedAt,
      manifest: entries,
    },
    reason: null,
  };
}

/**
 * What a run's handle says of its identity (pure on the handle): the identity
 * the runner captured at launch, when the snapshot was the same tree at its
 * end. A run with no second capture (a runner killed before its cleanup) records
 * none: nothing says the peer left the snapshot as it was.
 */
export function bindingOfRun(handle) {
  const s = handle?.snapshot;
  const coverage = handle?.subject ?? null;
  const none = (reason) => ({ identity: null, reason, coverage });
  if (!s || typeof s !== 'object') return none('no-snapshot');
  if (s.isolation === 'failed') return none('capture-failed');
  if (s.isolation !== 'snapshot') return none('not-isolated');
  if (s.identity_reason) return none(s.identity_reason);
  if (!s.identity) return none('identity-not-captured');
  if (typeof s.end_tree !== 'string') return none(s.end_tree_reason ?? 'snapshot-not-recaptured');
  if (s.end_tree !== s.worktree_tree) return none('snapshot-changed');
  return { identity: s.identity, reason: null, coverage };
}

/**
 * The subject a dispatch recorded (Decision 1, item 6), from the text of its
 * file: `{subject}`, or `{subject: null, problem}`. Every path is repository
 * relative; `covered` is a subset of `shown`, whose missing paths it adds, since
 * a covered path was shown. Paths are spelled as git spells them.
 */
export function parseSubject(text) {
  const bad = (problem) => ({ subject: null, problem });
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    return bad(`not JSON (${err.message})`);
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return bad('not an object with shown and covered');
  for (const k of Object.keys(doc)) if (k !== 'shown' && k !== 'covered') return bad(`unknown field ${JSON.stringify(k)}`);
  if (!Array.isArray(doc.shown) || !Array.isArray(doc.covered)) return bad('shown and covered must both be lists of paths');
  const norm = [];
  for (const list of [doc.shown, doc.covered]) {
    const out = [];
    for (const p of list) {
      if (typeof p !== 'string' || p === '' || p.includes('\0')) return bad('a path is not a non-empty string');
      const q = p.replace(/^(\.\/)+/, '');
      if (q.startsWith('/') || q === '..' || q.startsWith('../') || q.includes('/../')) return bad(`${JSON.stringify(p)} is not relative to the repository`);
      out.push(q);
    }
    norm.push(out);
  }
  const [shown, covered] = norm;
  return { subject: { shown: [...new Set([...shown, ...covered])].sort(), covered: [...new Set(covered)].sort() }, problem: null };
}

// The git Phase 7 stages with (phase7-commit.mjs `gitSync`): the process's
// whole environment, in the checkout (named with `-C`, as `git` above names it). The projection stages through it, so
// whatever reaches Phase 7's `git add` reaches the projection too, a clean
// filter injected through GIT_CONFIG_COUNT/KEY/VALUE among them (critique of
// 2026-11-08, MAJOR 1). Only the index is the projection's own. The manifest
// read from the tree it writes is still `git` above, with no inherited GIT_*
// variable (Decision 1, item 5).
function stagingGit(repoRoot, args, { indexFile = null, input = undefined } = {}) {
  try {
    const stdout = execFileSync('git', ['-C', repoRoot, ...args], {
      env: indexFile === null ? process.env : { ...process.env, GIT_INDEX_FILE: indexFile },
      input,
      maxBuffer: 256 * 1024 * 1024,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    return { ok: true, stdout };
  } catch {
    return { ok: false, stdout: Buffer.alloc(0) };
  }
}

// Whether two lists of paths name the same files, one by one (device and inode).
function sameFiles(a, b) {
  if (a.length !== b.length || a.length === 0) return false;
  return a.every((p, i) => {
    if (typeof p !== 'string' || typeof b[i] !== 'string') return false;
    try {
      const x = statSync(p);
      const y = statSync(b[i]);
      return x.dev === y.dev && x.ino === y.ino;
    } catch {
      return false;
    }
  });
}

const nulList = (buf) => buf.toString('utf8').split('\0').filter((p) => p.length > 0);

// A directory with a repository checked out in it (phase7-commit.mjs
// `checkedOutRepository`): what `git add` stages for a gitlink is the commit
// such a repository has checked out.
function checkedOut(dir) {
  try {
    return lstatSync(dir).isDirectory() && (lstatSync(join(dir, '.git')), true);
  } catch {
    return false;
  }
}

/**
 * The tree a commit of these paths would leave: HEAD with each path as staging
 * it would hold it, through a temporary index, so a comparison at admission sees
 * the whole series before its first commit: `{tree}`, or `{tree: null,
 * reason}`. Entries outside `paths` stay as HEAD holds them: Phase 7 refuses to
 * commit one staged (`unapproved-pre-staged`).
 *
 * It stages as Phase 7 stages (phase7-commit.mjs `preflightAndStage`), with
 * the same commands in the same environment (critique of 2026-11-08, MAJORs 1
 * and 2). Each path starts from its entry in the real index, as `git add`
 * does, so where a setting (core.filemode=false) leaves git unable to read a
 * mode from the file, the staged one is what commits; a staged deletion among
 * `paths` stays deleted, as Phase 7 commits it; every other path goes through
 * `git --literal-pathspecs add`, a submodule with `--force`. So an attribute,
 * a filter and the Unicode form git gives a path read here as in the commit.
 * The entries carry no stat data, so `git add` reads every file again: a copy
 * of the index file itself would carry a newer mtime than the entries, and
 * git would take an edit of the same size in the same second as unchanged.
 *
 * A path flagged assume-unchanged or skip-worktree is not projected
 * (`index-flags`): `git add` keeps its index content, and Phase 7's split puts
 * a set-aside entry back without its flag, so what commits is not certain.
 */
export function projectedTree(repoRoot, paths) {
  const none = (reason) => ({ tree: null, reason });
  const dir = mkdtempSync(join(tmpdir(), 'agentic-change-'));
  try {
    const indexFile = join(dir, 'index');
    // The temporary index is never split: a split index would write its shared
    // part into the repository (critique round 4 of the C184 code, MINOR 1).
    const on = (args, input) => stagingGit(repoRoot, ['-c', 'core.splitIndex=false', ...args], { indexFile, input });
    // The repository Phase 7 stages in, with what the environment selects
    // (GIT_DIR, GIT_WORK_TREE), must be the one the manifest reads with none:
    // otherwise the commit lands in another repository than the one compared
    // (refine-verify of 2026-11-08, F3).
    // Compared as files, not as spellings: a case-insensitive filesystem or
    // another spelling of the same directory names one repository (refine-verify
    // of 2026-11-08, second pass).
    // One path per call, only its line end removed: a directory name may end
    // in a blank or hold a line break (refine-verify of 2026-11-08, third pass).
    const where = ['--absolute-git-dir', '--show-toplevel'];
    const pathOf = (r) => (r.ok ? r.stdout.toString('utf8').replace(/\n$/, '') : null);
    const selected = where.map((w) => pathOf(stagingGit(repoRoot, ['rev-parse', w])));
    const own = where.map((w) => pathOf(git(repoRoot, ['rev-parse', w], { buffer: true })));
    if (!sameFiles(selected, own)) return none('repository-mismatch');
    const head = stagingGit(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    const headCommit = head.ok ? head.stdout.toString('utf8').trim() : '';
    if (headCommit && !on(['read-tree', headCommit]).ok) return none('projection-failed');
    if (paths.length > 0) {
      const flags = stagingGit(repoRoot, ['--literal-pathspecs', 'ls-files', '-v', '-z', '--', ...paths]);
      if (!flags.ok) return none('projection-failed');
      if (nulList(flags.stdout).some((f) => f[0] === 'S' || f[0] === 's' || (f[0] >= 'a' && f[0] <= 'z'))) return none('index-flags');
      const staged = stagingGit(repoRoot, ['ls-files', '-s', '-z']);
      if (!staged.ok) return none('projection-failed');
      const wanted = new Set(paths);
      const entries = staged.stdout.toString('utf8').split('\0').filter((line) => wanted.has(line.slice(line.indexOf('\t') + 1)));
      if (entries.length > 0 && !on(['update-index', '-z', '--index-info'], `${entries.join('\0')}\0`).ok) return none('projection-failed');
      // Phase 7's own list of the staged deletions (listStaged), from the real
      // index: `git add` is never given one.
      const deletions = stagingGit(repoRoot, ['diff', '--cached', '--name-only', '--no-renames', '--ignore-submodules=none', '-z', '--diff-filter=D']);
      if (!deletions.ok) return none('projection-failed');
      const deleted = new Set(nulList(deletions.stdout).filter((p) => wanted.has(p)));
      if (deleted.size > 0 && !on(['update-index', '--force-remove', '-z', '--stdin'], `${[...deleted].join('\0')}\0`).ok) return none('projection-failed');
      const toAdd = paths.filter((p) => !deleted.has(p));
      if (toAdd.length > 0) {
        const stage = on(['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', ...toAdd]);
        if (!stage.ok) return none('projection-failed');
        const add = new Set(toAdd);
        const submodules = nulList(stage.stdout)
          .filter((record) => record.startsWith('160000 '))
          .map((record) => record.slice(record.indexOf('\t') + 1))
          .filter((p) => add.has(p) && checkedOut(join(repoRoot, p)));
        const plain = toAdd.filter((p) => !submodules.includes(p));
        if (plain.length > 0 && !on(['--literal-pathspecs', 'add', '--', ...plain]).ok) return none('projection-failed');
        if (submodules.length > 0 && !on(['--literal-pathspecs', 'add', '--force', '--', ...submodules]).ok) return none('projection-failed');
      }
    }
    const tree = on(['write-tree']);
    const out = tree.ok ? tree.stdout.toString('utf8').trim() : '';
    return out ? { tree: out, reason: null } : none('projection-failed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const TRAILER_LINE = /^Workflow-ID:[ \t]*(\S+)[ \t]*$/;

// The workflow a commit message names: the last `Workflow-ID` trailer line of
// it, as Phase 7 writes it (phase7-commit.mjs `composeBody`), or null.
function namedWorkflow(message) {
  let named = null;
  for (const line of message.split(/\r?\n/)) {
    const m = TRAILER_LINE.exec(line);
    if (m) named = m[1];
  }
  return named;
}

// The commits of an interval, each with the workflow its message names.
//
// A merge commit naming no workflow whose other parents all lie in `from` (the
// branch to land on merged into the branch: GitHub's "Update branch", or the
// merge AGENTS.md allows) is left out: it brings in only history the interval
// starts from, and belongs to no workflow. What its resolution changed is still
// in the manifest, and a review must answer for it (critique of 2026-11-07,
// MAJOR 5). A merge of anything else stays, and names no workflow.
function commitsWithTrailers(repoRoot, from, to) {
  const r = git(repoRoot, ['log', '--no-show-signature', '--encoding=UTF-8', '--format=%H%x00%P%x00%B%x00', `${from}..${to}`], { buffer: true });
  const records = r.ok ? logRecords(r.stdout, 3) : null;
  if (records === null) return null;
  const out = [];
  for (const [sha, parentList, message] of records) {
    const parents = parentList.trim().split(' ').filter(Boolean);
    const named = namedWorkflow(message);
    if (named === null && parents.length > 1 && parents.slice(1).every((p) => git(repoRoot, ['merge-base', '--is-ancestor', p, from]).ok)) continue;
    out.push({ sha, workflow: named });
  }
  return out;
}

// The persona homes a workflow can be found in, active and archived: the
// caller's read set. With shared creation off, a linked worktree's own state
// root is not in it, so a workflow that lives only there is not found and its
// landing reads not comparable, never the same (a limit, ADR-0069 Consequences).
function workflowHomes(repoRoot) {
  const roots = readSet(repoRoot);
  const dirs = [];
  for (const root of Array.isArray(roots) ? roots : []) {
    const base = typeof root === 'string' ? root : root?.root ?? root?.dir;
    if (typeof base !== 'string') continue;
    for (const home of SHARED_HOMES) {
      if (home.plugin === 'orchestrator') continue;
      dirs.push(join(base, home.rel, 'workflows'), join(base, home.rel, 'archive'));
    }
  }
  return [...new Set(dirs)];
}

// Whether a suffixed archive file is a copy of this workflow: false only when
// its frontmatter establishes another id. A quoted scalar is read as JSON, as
// the state parser reads it; a file whose id cannot be read stays a candidate,
// so the lookup fails closed (refine-verify of 2026-11-08, third pass).
function namesWorkflow(file, workflowId) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return true;
  }
  const m = /^workflow_id:[ \t]*(.*?)[ \t]*\r?$/m.exec(text);
  if (m === null || m[1] === '') return true;
  let id = m[1];
  if (id.startsWith('"')) {
    try {
      id = JSON.parse(id);
    } catch {
      return true;
    }
  }
  return typeof id !== 'string' || id === workflowId;
}
const ARCHIVE_SUFFIX = /^-\d{8}T\d{6}Z-[0-9a-f]{6}\.md$/;
// Whether a home holds the file: true, false, or 'unreadable'. Only absence
// (ENOENT, or a home that is not a directory) is no copy; any other error (a
// home that cannot be searched) may hide one, which `existsSync` would read as
// absent (critique of 2026-11-08, third pass, MAJOR 2).
function present(file) {
  try {
    statSync(file);
    return true;
  } catch (err) {
    return err?.code === 'ENOENT' || err?.code === 'ENOTDIR' ? false : 'unreadable';
  }
}

/**
 * The file of a workflow id in the state root, active or archived: `{file}`,
 * or `{file: null, reason}` (`not-found`, `ambiguous` or `unreadable`). Every
 * home is searched: copies that hold the same bytes are one workflow, and
 * copies that differ (an active file and an archived one) are no one workflow,
 * since reading either would drop what the other records (critique of
 * 2026-11-08, MAJOR 4). An archive that found the canonical name taken writes
 * `<id>-<yyyymmddThhmmssZ>-<6 hex>.md` (state.mjs `resolveArchiveDestination`):
 * such a file is a copy too (refine-verify of 2026-11-08, F4).
 */
export function locateWorkflow(repoRoot, workflowId) {
  if (typeof workflowId !== 'string' || !/^[A-Za-z0-9._:-]+$/.test(workflowId) || workflowId.includes('..')) return { file: null, reason: 'not-found' };
  const copies = [];
  for (const dir of workflowHomes(repoRoot)) {
    const canonical = join(dir, `${workflowId}.md`);
    const found = present(canonical);
    if (found === 'unreadable') return { file: null, reason: 'unreadable' };
    if (found) copies.push(canonical);
    if (!dir.endsWith('/archive') && !dir.endsWith('\\archive')) continue;
    let names = [];
    try {
      names = readdirSync(dir);
    } catch (err) {
      // A home that is not there holds no copy; one that cannot be read may
      // hold one, so nothing is claimed (refine-verify of 2026-11-08, third pass).
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') continue;
      return { file: null, reason: 'unreadable' };
    }
    for (const name of names) {
      // Its own frontmatter names the id: `compose-<time>-<hex>.md` is another
      // workflow's canonical file, not a copy of a workflow `compose`.
      if (name.startsWith(`${workflowId}-`) && ARCHIVE_SUFFIX.test(name.slice(workflowId.length)) && namesWorkflow(join(dir, name), workflowId)) copies.push(join(dir, name));
    }
  }
  // One file reached through two names (a home that aliases another) is one
  // copy, read once: read twice, a write between the reads would make it differ
  // from itself (refine-verify of 2026-11-08, second pass).
  const seen = new Set();
  const distinct = copies.filter((file) => {
    let key = file;
    try {
      const s = statSync(file);
      key = `${s.dev}:${s.ino}`;
    } catch {
      // unreadable: kept, and read below
    }
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (distinct.length === 0) return { file: null, reason: 'not-found' };
  const bytes = (file) => {
    try {
      return readFileSync(file);
    } catch {
      return null;
    }
  };
  const first = bytes(distinct[0]);
  for (const other of distinct.slice(1)) {
    const b = bytes(other);
    if (first === null || b === null || !first.equals(b)) return { file: null, reason: 'ambiguous' };
  }
  return { file: distinct[0], reason: null };
}

// Whether a commit no remote holds names another workflow. With no remote at
// all that is the branch's whole history: it fails closed.
function othersUnlanded(repoRoot, workflowId) {
  const r = git(repoRoot, ['log', '--no-show-signature', '-n', '1000', '--format=%B%x00', 'HEAD', '--not', '--remotes'], { buffer: true });
  if (!r.ok) return true;
  for (const message of r.stdout.toString('utf8').split('\0')) {
    const named = namedWorkflow(message);
    if (named !== null && named !== workflowId) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// C184 — the integration carry (ADR-0069 Decision 2 § A base move merged in and
// § A landing carried forward, amendment of 2026-11-30, Proposed). A review answers for a path's transition a→r from its base B;
// after the branch to land on moved to M and was merged in, the change holds
// m→h there. It is the change reviewed, carried across the base move, when M
// descends from B, the path is an edit of one regular file on both sides with
// no mode change, and a clean three-way merge of r and m over a gives exactly
// h: so h holds the reviewed edit and upstream's, and nothing else. A
// conflict, an edit hidden in the merge, a dropped edit or a reverted upstream
// one gives another h. Per path, never per commit: a review can capture a
// dirty tree, and several scoped reviews answer for different paths.
//
// The merge is git's own, `merge-tree` (ort), run in a temporary object
// directory: nothing is written to the repository. Every git call takes its time from one budget, well under the
// orchestrator's 120 s deadline for the landed comparison; a call that fails,
// times out or finds the budget spent proves nothing, and the comparison keeps
// the result it had without the carry.

const CARRY_BUDGET_MS = 60_000;

/** A time budget shared by every carry of one comparison. */
export function carryBudget(ms = CARRY_BUDGET_MS) {
  return { deadline: Date.now() + ms, cache: new Map() };
}

// One git call within the budget: `{ok: false, spent: true}` once it is gone.
// Replacement objects are off, here as in every call (`gitEnv`): a local
// `refs/replace/` entry would put other bytes behind a recorded id and make
// the proof judge them.
function gitWithin(repoRoot, args, budget, opts = {}) {
  const left = budget.deadline - Date.now();
  if (left <= 0) return { ok: false, status: null, spent: true, stdout: opts.buffer ? Buffer.alloc(0) : '' };
  const r = git(repoRoot, ['--no-replace-objects', ...args], { ...opts, timeout: left });
  return { ...r, spent: !r.ok && r.status === null };
}

const REGULAR_MODES = new Set(['100644', '100755']);
// A commit id as a record or the landing's evidence names it: never an option.
const COMMIT_RE = /^[0-9a-f]{7,64}$/;
const isCommitId = (v) => typeof v === 'string' && COMMIT_RE.test(v);

// One manifest entry, split: `<old mode> <new mode> <old id> <new id> <status>`.
function splitEntry(entry) {
  const tab = entry.indexOf('\t');
  const [oldMode, newMode, oldId, newId, status] = entry.slice(0, tab).split(' ');
  return { oldMode, newMode, oldId, newId, status, path: entry.slice(tab + 1) };
}

// The blob a tree holds at a path, read literally: `{mode, id}`, `{absent}`,
// or `{missing}` (git could not answer).
function blobAt(repoRoot, rev, path, budget, { env = {} } = {}) {
  const r = gitWithin(repoRoot, ['--literal-pathspecs', 'ls-tree', '-z', rev, '--', path], budget, { buffer: true, env });
  if (!r.ok) return { missing: true };
  const rec = r.stdout.toString('utf8').split('\0').find((line) => line.slice(line.indexOf('\t') + 1) === path);
  if (!rec) return { absent: true };
  const [mode, type, id] = rec.slice(0, rec.indexOf('\t')).split(' ');
  return type === 'blob' ? { mode, id } : { absent: true };
}

// Whether the repository is shallow: true, false, or null (unknown).
function shallowWithin(repoRoot, budget) {
  if (!budget.cache.has('shallow')) {
    const sh = gitWithin(repoRoot, ['rev-parse', '--is-shallow-repository'], budget);
    budget.cache.set('shallow', sh.ok ? sh.stdout === 'true' : null);
  }
  return budget.cache.get('shallow');
}

// Whether `older` is an ancestor of `newer`: true, false, or null (unknown).
// In a shallow repository a "no" may be history cut off, so it is unknown.
function ancestorWithin(repoRoot, older, newer, budget) {
  const key = `anc\0${older}\0${newer}`;
  if (budget.cache.has(key)) return budget.cache.get(key);
  const shallow = shallowWithin(repoRoot, budget);
  const r = gitWithin(repoRoot, ['merge-base', '--is-ancestor', older, newer], budget);
  const v = r.ok ? true : r.status === 1 && shallow === false ? false : null;
  if (v !== null) budget.cache.set(key, v);
  return v;
}

/**
 * Whether the reviewed transition of one path carries to the compared one
 * across the base move from `reviewedBase` to `comparedBase` (pure on git's
 * objects; writes nothing). `reviewed` is the reviewed manifest entry;
 * `compared` the compared one, or null when the compared change leaves the path
 * as `comparedBase` holds it. Returns `{carried: true}` or `{carried: false,
 * why, missing}`: `missing` is true when evidence could not be read (an object
 * gone, git failing, the budget spent), false when the content proves another
 * change.
 */
export function integrationCarry({ repoRoot, reviewed, compared, reviewedBase, comparedBase, budget }) {
  const no = (why, missing = false) => ({ carried: false, why, missing });
  if (typeof reviewed !== 'string' || !reviewed.includes('\t')) return no('reviewed-untouched');
  if (!isCommitId(reviewedBase) || !isCommitId(comparedBase)) return no('no-base', true);
  const rv = splitEntry(reviewed);
  if (rv.status !== 'M' || rv.oldMode !== rv.newMode || !REGULAR_MODES.has(rv.oldMode)) return no('not-a-file-edit');
  // The base move is upstream history only: M descends from B.
  const descends = ancestorWithin(repoRoot, reviewedBase, comparedBase, budget);
  if (descends === null) return no('ancestry-unreadable', true);
  if (descends === false) return no('base-not-integrated');
  // The reviewed entry is of its base: its old blob is what B holds there.
  const a = blobAt(repoRoot, reviewedBase, rv.path, budget);
  if (a.missing) return no('reviewed-base-unreadable', true);
  if (a.absent || a.id !== rv.oldId || a.mode !== rv.oldMode) return no('reviewed-entry-not-of-base');
  let m;
  let h;
  if (compared === null) {
    const at = blobAt(repoRoot, comparedBase, rv.path, budget);
    if (at.missing) return no('compared-base-unreadable', true);
    if (at.absent || at.mode !== rv.oldMode) return no('not-a-file-edit');
    m = at.id;
    h = at.id;
  } else {
    const cv = splitEntry(compared);
    if (cv.status !== 'M' || cv.oldMode !== rv.oldMode || cv.newMode !== rv.oldMode) return no('not-a-file-edit');
    m = cv.oldId;
    h = cv.newId;
  }
  if (![rv.oldId, rv.newId, m, h].every(isCommitId)) return no('not-a-file-edit');
  // The merge is git's own (`merge-tree`, the ort strategy `git merge` runs,
  // with no attributes from the tree), so a sync `git
  // merge` made cleanly is the merge judged: `merge-file`'s algorithm differs,
  // and can conflict or merge otherwise where `git merge` did not (critique
  // round 3 of the C184 code, MAJOR 2). Its three sides are commits holding
  // the path alone, made in a temporary object directory that reads the
  // repository's objects as alternates: nothing is written to the repository.
  let dir;
  try {
    const objects = gitWithin(repoRoot, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'], budget);
    if (!objects.ok || !objects.stdout) return no('objects-unreadable', true);
    dir = mkdtempSync(join(tmpdir(), 'agentic-carry-'));
    mkdirSync(join(dir, 'objects'));
    // The variable separates directories with `:`; a path holding one, a
    // quote or a control character is given C-quoted, as git reads it.
    const alternate = /[:"\\\x00-\x1f]/.test(objects.stdout)
      ? `"${objects.stdout.replace(/[\\"]/g, (c) => `\\${c}`).replace(/[\x00-\x1f]/g, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`)}"`
      : objects.stdout;
    const env = {
      GIT_OBJECT_DIRECTORY: join(dir, 'objects'),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: alternate,
      GIT_AUTHOR_NAME: 'carry', GIT_AUTHOR_EMAIL: 'carry@invalid', GIT_AUTHOR_DATE: '@0 +0000',
      GIT_COMMITTER_NAME: 'carry', GIT_COMMITTER_EMAIL: 'carry@invalid', GIT_COMMITTER_DATE: '@0 +0000',
    };
    const side = (name, id) => {
      const idx = { ...env, GIT_INDEX_FILE: join(dir, `index-${name}`) };
      // Never a split index, whose shared part git writes into the repository.
      const unsplit = ['-c', 'core.splitIndex=false'];
      if (!gitWithin(repoRoot, [...unsplit, 'update-index', '--add', '--cacheinfo', rv.oldMode, id, rv.path], budget, { env: idx }).ok) return null;
      // write-tree refuses a blob the repository lacks: missing evidence.
      const tree = gitWithin(repoRoot, [...unsplit, 'write-tree'], budget, { env: idx });
      if (!tree.ok || !isCommitId(tree.stdout)) return null;
      const commit = gitWithin(repoRoot, ['commit-tree', tree.stdout, '-m', 'carry'], budget, { env });
      return commit.ok && isCommitId(commit.stdout) ? commit.stdout : null;
    };
    const sides = [['a', rv.oldId], ['r', rv.newId], ['m', m]].map(([name, id]) => side(name, id));
    if (sides.includes(null)) return no('blob-unreadable', true);
    const [ca, cr, cm] = sides;
    // The attributes are those of the base side, which holds the path alone:
    // none. The checkout's `.gitattributes`, committed or not, never decides
    // the merge, so a `merge=union` line written after the sync cannot turn a
    // conflict resolved by hand into a clean merge (refine-verify of critique
    // round 4 of the C184 code, MAJOR 1); a path with a merge driver of its own
    // reads a both-sided edit as a conflict, the safe side. A git without
    // `--attr-source` (before 2.40) fails the call: missing evidence.
    const merged = gitWithin(repoRoot, [`--attr-source=${ca}`, 'merge-tree', '--write-tree', '--no-messages', `--merge-base=${ca}`, cr, cm], budget, { env });
    // merge-tree exits 1 on a conflict, and with another code when it cannot
    // merge at all.
    if (!merged.ok) return merged.status === 1 ? no('conflict') : no('merge-failed', true);
    const tree = merged.stdout.split('\n')[0];
    if (!isCommitId(tree)) return no('merge-failed', true);
    const at = blobAt(repoRoot, tree, rv.path, budget, { env });
    if (at.missing) return no('merge-failed', true);
    // The merged blob, by id: a trailing line end or blank is content.
    return !at.absent && at.mode === rv.oldMode && at.id === h ? { carried: true } : no('extra-edit');
  } catch {
    // A temporary file that cannot be made or written proves nothing.
    return no('scratch-unwritable', true);
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

// Whether a commit message names the workflow on any `Workflow-ID` line: a
// message with several such lines may hide this workflow's behind another's.
function namesWorkflowAnywhere(message, workflowId) {
  return message.split(/\r?\n/).some((line) => {
    const m = TRAILER_LINE.exec(line);
    return m !== null && m[1] === workflowId;
  });
}

/**
 * Whether the move from `reviewedBase` to `comparedBase` brings in upstream
 * history only, not the reviewed change itself: no commit in between names
 * `workflowId`. A landing interval started inside the landed series (a start
 * the evidence put too late) would otherwise read the change's own commits as
 * upstream's. Every commit a comparison is recorded for names its workflow (a
 * commit naming none, or another, leaves the record not comparable), so the
 * trailer is what tells them apart, a rebase's rewritten commits included.
 * Returns `{ok: true}` or `{ok: false, why, missing}`.
 */
export function upstreamOnly({ repoRoot, reviewedBase, comparedBase, workflowId = null, budget }) {
  const no = (why, missing = false) => ({ ok: false, why, missing });
  if (!isCommitId(reviewedBase) || !isCommitId(comparedBase)) return no('no-base', true);
  if (typeof workflowId !== 'string' || workflowId === '') return { ok: true };
  // A shallow repository's interval may stop at its boundary, past which a
  // merged side branch can hold a commit of the change: the scan proves
  // nothing there, even where the ancestry check says yes.
  const shallow = shallowWithin(repoRoot, budget);
  if (shallow !== false) return no(shallow === true ? 'shallow-repository' : 'upstream-unreadable', true);
  const r = gitWithin(repoRoot, ['log', '--no-show-signature', '--encoding=UTF-8', '--format=%H%x00%B%x00', `${reviewedBase}..${comparedBase}`], budget, { buffer: true });
  const parts = r.ok ? logRecords(r.stdout, 2)?.flat() : null;
  if (!parts) return no('upstream-unreadable', true);
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (namesWorkflowAnywhere(parts[i + 1], workflowId)) return no(`own-commit-upstream:${parts[i].trim().slice(0, 12)}`);
  }
  return { ok: true };
}

// The `differs` failures of a committed comparison that carry across the base
// move (Decision 2 § A base move merged in): the answer's entry from the base its review
// recorded, onto the change's from the comparison's base. `uncovered` never
// carries. Returns the failures left, and the paths carried.
function carryFailures({ repoRoot, doc, failures, change, comparedBase, workflowId, budget }) {
  const changeOf = new Map(change.map((e) => [entryPath(e), e]));
  const left = [];
  const carried = [];
  const upstream = new Map();
  for (const f of failures) {
    const answer = f.why === 'differs' && Object.hasOwn(doc.answers, f.path) ? doc.answers[f.path] : null;
    const by = answer?.[1];
    const rec = typeof by === 'string' && Object.hasOwn(doc.attempts, by) ? doc.attempts[by] : null;
    const reviewedBase = rec?.identity?.base?.commit;
    if (!answer || typeof reviewedBase !== 'string') {
      left.push(f);
      continue;
    }
    if (!upstream.has(reviewedBase)) upstream.set(reviewedBase, upstreamOnly({ repoRoot, reviewedBase, comparedBase, workflowId, budget }).ok);
    const ok = upstream.get(reviewedBase)
      && integrationCarry({ repoRoot, reviewed: answer[0], compared: changeOf.get(f.path) ?? null, reviewedBase, comparedBase, budget }).carried;
    if (ok) carried.push(f.path);
    else left.push(f);
  }
  return { left, carried };
}

/**
 * The attempts the outcome gate passes over as of another change
 * (`attemptsOfOtherChange`), less those whose differing `seen` entries are not
 * all proved to be of another change (Decision 2 § A base move merged in): a
 * failed review of the change before a sync of the branch to land on is a
 * review of this change, and keeps holding it. Only a proof passes an attempt
 * over: an entry that carries, or whose carry cannot be judged (an object
 * gone, the budget spent), keeps it read.
 */
export function otherChangeAttempts({ repoRoot, frontmatter, change, comparison, budget = carryBudget() }) {
  const out = attemptsOfOtherChange(frontmatter, change, { branch: comparison.branch, objectFormat: comparison.object_format });
  if (out.size === 0 || typeof comparison.base !== 'string') return out;
  const doc = decodeReviewBindings(frontmatter?.[REVIEW_BINDINGS_KEY]).doc;
  if (!doc) return out;
  const changeOf = new Map(change.map((e) => [entryPath(e), e]));
  for (const by of [...out]) {
    const reviewedBase = Object.hasOwn(doc.attempts, by) ? doc.attempts[by]?.identity?.base?.commit : null;
    if (typeof reviewedBase !== 'string') continue;
    const up = upstreamOnly({ repoRoot, reviewedBase, comparedBase: comparison.base, workflowId: frontmatter?.workflow_id, budget });
    if (!up.ok && !up.missing) continue;
    if (up.missing) {
      out.delete(by);
      continue;
    }
    const differing = Object.entries(doc.seen).filter(([path, [entry, who]]) => who === by && changeOf.has(path) && entry !== changeOf.get(path));
    // Another change only when some entry is proved not to carry.
    const provedOther = differing.some(([path, [entry]]) => {
      const c = integrationCarry({ repoRoot, reviewed: entry, compared: changeOf.get(path), reviewedBase, comparedBase: comparison.base, budget });
      return !c.carried && !c.missing;
    });
    if (!provedOther) out.delete(by);
  }
  return out;
}

/**
 * The committed comparison (Decision 2, as the owner's instruction of
 * 2026-11-09 narrows it): from the merge base of HEAD and the branch to land
 * on, to `tree` (the projection of what the commit will hold, or HEAD's tree
 * once committed), with the reviews of the committing workflow alone. An
 * interval holding a commit that names another workflow, or none, is
 * `not-comparable`, whatever the reviews say: that workflow's reviews are not
 * read. `budget`, the carry's time budget, is shared with the outcome gate's
 * narrowing of the same check (`otherChangeAttempts`).
 */
export function compareCommitted({ repoRoot, frontmatter, tree = null, argument = null, cap = 20, refresh = true, budget = carryBudget() }) {
  const out = (fields) => ({ kind: 'committed', failures: [], reason: null, manifest_sha256: null, ...fields });
  const workflowId = frontmatter?.workflow_id;
  const landing = resolveLandingBranch({ repoRoot, argument, macroBranch: macroBranchOf(frontmatter) });
  const notComparable = (reason, extra = {}) => {
    // A workflow with no review at all has nothing to compare, and no base it
    // could not find changes that, unless the branch holds a commit of another
    // workflow: with no interval, it can be neither read nor ruled out.
    const alone = compareWithBindings({ change: [], frontmatter, branch: null, objectFormat: null, cap }).state === 'no-reviews';
    if (alone && !othersUnlanded(repoRoot, workflowId)) return out({ state: 'no-reviews', ...extra });
    return out({ state: 'not-comparable', reason, ...extra });
  };
  if (landing.branch === null) return notComparable(landing.reason);
  if (refresh) refreshLandingRef(repoRoot, landing.branch);
  const ref = landingRef(repoRoot, landing.branch);
  if (ref === null) return notComparable('no-landing-ref', { branch: landing.branch });
  const headRead = git(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (!headRead.ok || !headRead.stdout) return notComparable('unborn-branch', { branch: landing.branch });
  const head = headRead.stdout;
  const { base, reason: baseWhy } = singleBase(repoRoot, head, ref);
  if (base === null) return notComparable(baseWhy, { branch: landing.branch });
  const resultTree = tree ?? treeOf(repoRoot, head);
  const baseTree = treeOf(repoRoot, base);
  const objectFormat = objectFormatOf(repoRoot);
  if (!resultTree || !baseTree || !objectFormat) return notComparable('identity-unreadable', { branch: landing.branch });
  const { entries, reason: manifestWhy } = manifestBetween(repoRoot, baseTree, resultTree);
  if (entries === null) return notComparable(manifestWhy, { branch: landing.branch });
  const identity = { branch: landing.branch, source: landing.source, base, base_tree: baseTree, result_tree: resultTree, head, object_format: objectFormat, manifest_sha256: manifestDigest(entries) };
  const commits = commitsWithTrailers(repoRoot, base, head);
  if (commits === null) return out({ state: 'not-comparable', reason: 'interval-unreadable', ...identity });
  const foreign = commits.find((c) => c.workflow !== workflowId);
  if (foreign) {
    const reason = foreign.workflow === null
      ? `commit-without-workflow:${foreign.sha.slice(0, 12)}`
      : `commit-of-other-workflow:${foreign.sha.slice(0, 12)}:${foreign.workflow}`;
    return out({ state: 'not-comparable', reason, ...identity });
  }
  const compared = compareWithBindings({ change: entries, frontmatter, branch: landing.branch, objectFormat, cap });
  // Decision 2 § A base move merged in: a path that differs only because the branch to land on
  // moved and was merged in carries the review across the move.
  if (compared.state === 'different') {
    const doc = decodeReviewBindings(frontmatter?.[REVIEW_BINDINGS_KEY]).doc;
    const { left, carried } = carryFailures({ repoRoot, doc, failures: compared.failures, change: entries, comparedBase: base, workflowId, budget });
    if (carried.length > 0) {
      const state = left.length === 0 ? 'same' : 'different';
      return out({ ...compared, state, failures: left, carried, ...identity, change: entries });
    }
  }
  // `change`, the entries compared, for the outcome gate's narrowing; never
  // recorded.
  return out({ ...compared, ...identity, change: entries });
}

// The paths whose entries differ between two manifests, either way.
function differingPaths(a, b) {
  const of = (list) => new Map(list.map((e) => [entryPath(e), e]));
  const x = of(a);
  const y = of(b);
  return [...new Set([...x.keys(), ...y.keys()])].filter((p) => x.get(p) !== y.get(p)).sort();
}

/**
 * The landed comparison (Decision 2, as the owner's instruction of 2026-11-09
 * narrows it): the manifest from the tree the landing started from to the tree
 * after it, against the manifest of the committed comparison the child workflow
 * recorded for the head of what landed. It uses no ref and reads no review:
 * equal, the landing is the change committed, and reads what the commit read
 * (`same` or `no-reviews`; `different` unless the owner accepted it before the
 * commit; any other committed state is `not-comparable`, named);
 * unequal, it is `different`, unless what landed is that record carried across
 * a move of the branch to land on (Decision 2 § A landing carried forward). Missing evidence of the
 * start or the head, no child, or no comparison recorded for the head reads
 * `not-comparable`, unless the head reaches a recorded ancestor through
 * integration merges alone: then the ancestor's record, carried, speaks, and a
 * content mismatch proved there is `different`. `branch`, the branch to land
 * on, is what an ancestor's record must name.
 */
export function compareLanded({ repoRoot, start, commit, head, childWorkflowId = null, branch = null, parse }) {
  const out = (fields) => ({ kind: 'landed', failures: [], reason: null, ...fields });
  if (typeof start !== 'string' || start === '') return out({ state: 'not-comparable', reason: 'no-landing-evidence' });
  const startTree = treeOf(repoRoot, start);
  const landedTree = treeOf(repoRoot, commit);
  if (!startTree || !landedTree || !objectFormatOf(repoRoot)) return out({ state: 'not-comparable', reason: 'landing-unreadable' });
  // A start past the landing, or beside it, measures something else.
  if (!git(repoRoot, ['merge-base', '--is-ancestor', start, commit]).ok || git(repoRoot, ['rev-parse', start]).stdout === git(repoRoot, ['rev-parse', commit]).stdout) {
    return out({ state: 'not-comparable', reason: 'start-not-before-landing' });
  }
  const { entries, reason } = manifestBetween(repoRoot, startTree, landedTree);
  if (entries === null) return out({ state: 'not-comparable', reason });
  const fields = { manifest_sha256: manifestDigest(entries), start, commit, head: head ?? null };
  if (typeof head !== 'string' || head === '') return out({ state: 'not-comparable', reason: 'no-head-commit', ...fields });
  if (typeof childWorkflowId !== 'string' || childWorkflowId === '') return out({ state: 'not-comparable', reason: 'no-child-workflow', ...fields });
  const { file, reason: lookup } = locateWorkflow(repoRoot, childWorkflowId);
  if (file === null) return out({ state: 'not-comparable', reason: `workflow-${lookup}:${childWorkflowId}`, ...fields });
  let decoded;
  try {
    decoded = decodeReviewBindings(parse(readFileSync(file, 'utf8')).frontmatter?.[REVIEW_BINDINGS_KEY]);
  } catch {
    return out({ state: 'not-comparable', reason: `workflow-unreadable:${childWorkflowId}`, ...fields });
  }
  if (decoded.state === 'later-version' || decoded.state === 'unreadable') return out({ state: 'not-comparable', reason: `bindings-${decoded.state}`, ...fields });
  // An own key only: `constructor` names no commit.
  const comparisons = decoded.doc?.comparisons ?? {};
  const record = Object.hasOwn(comparisons, head) ? comparisons[head] : null;
  const budget = carryBudget();
  // What the commit read, once what landed is shown to be that commit.
  const asRecorded = (rec, commitOf, extra = {}) => {
    if (rec.state === 'same' || rec.state === 'no-reviews') return out({ state: rec.state, ...fields, ...extra });
    // A commit Phase 7 found different after it (a pre-commit hook rewrote it)
    // lands different, unless the owner accepted that change before its commit.
    if (rec.state === 'different' && rec.accepted !== true) {
      const failures = (Array.isArray(rec.paths) ? rec.paths : []).map((path) => ({ path, why: 'differs', by: [] }));
      return out({ state: 'different', reason: `committed-different:${commitOf.slice(0, 12)}`, failures, ...fields, ...extra });
    }
    return out({ state: 'not-comparable', reason: `committed-${rec.state}${rec.reason ? `:${rec.reason}` : ''}`, ...fields, ...extra });
  };
  if (record !== null && typeof record.manifest_sha256 !== 'string') return out({ state: 'not-comparable', reason: `no-committed-comparison:${head.slice(0, 12)}`, ...fields });
  if (record === null) {
    // Decision 2 § A landing carried forward: no record of the head, and a recorded ancestor of it
    // the head reaches through integration merges alone.
    const carried = carryFromAncestor({ repoRoot, comparisons, head, start, entries, branch, childWorkflowId, budget });
    if (carried.state === 'carried') return asRecorded(carried.record, carried.commit, { carried_from: carried.commit });
    if (carried.state === 'mismatch') return out({ state: 'different', reason: `landed-not-integration:${carried.commit.slice(0, 12)}:${carried.why}`, failures: carried.failures, ...fields });
    return out({ state: 'not-comparable', reason: `no-committed-comparison:${head.slice(0, 12)}`, ...fields });
  }
  // The exact path: equal digests read no object of the head or its base, so
  // a head pruned since still compares.
  if (record.manifest_sha256 === fields.manifest_sha256) return asRecorded(record, head);
  // Decision 2 § A landing carried forward: the branch to land on moved after the record, and what
  // landed is the record carried across that move.
  // Only a record that vouched (`same`, `no-reviews`) is carried: an unequal
  // landing never softens to what a negative or accepted record read.
  const vouched = record.state === 'same' || record.state === 'no-reviews';
  const proof = vouched ? carryRecord({ repoRoot, recordCommit: head, record, start, entries, childWorkflowId, budget }) : { ok: false, committed: recordedManifest(repoRoot, record).entries };
  if (proof.ok) return asRecorded(record, head, { carried_from: head });
  // The paths that differ, when the committed trees can still be read.
  const failures = proof.committed ? differingPaths(proof.committed, entries).map((path) => ({ path, why: 'landed', by: [head.slice(0, 12)] })) : [];
  return out({ state: 'different', reason: `landed-not-committed:${head.slice(0, 12)}`, failures, ...fields });
}

// The manifest a committed comparison recorded, recomputed from its base and
// result tree and held to its digest: `{entries}`, or `{entries: null}`.
function recordedManifest(repoRoot, record, budget = null) {
  // Ids only, never an option: a recorded value reaches git's command line.
  if (!isCommitId(record.base) || !isCommitId(record.result_tree)) return { entries: null, verified: false };
  const baseTree = treeOf(repoRoot, record.base);
  const timeout = budget ? budget.deadline - Date.now() : undefined;
  if (timeout !== undefined && timeout <= 0) return { entries: null, verified: false };
  const entries = baseTree ? manifestBetween(repoRoot, baseTree, record.result_tree, { timeout }).entries : null;
  return { entries, verified: entries !== null && manifestDigest(entries) === record.manifest_sha256 };
}

/**
 * Whether what landed (`start` → `entries`) is the change a committed
 * comparison recorded, carried across the move of the branch to land on from
 * the record's base to `start` (Decision 2 § A landing carried forward): the record's manifest,
 * recomputed and held to its digest; a move of upstream history only; and
 * every path on which the two differ carried. `{ok}`, `missing` when evidence
 * could not be read, `failures` the paths that do not carry, `committed` the
 * record's manifest when it could be read.
 */
function carryRecord({ repoRoot, recordCommit, record, start, entries, childWorkflowId, budget }) {
  const { entries: committed, verified } = recordedManifest(repoRoot, record, budget);
  if (!verified) return { ok: false, missing: true, why: 'record-unverified', committed, failures: [] };
  const landedFailures = (why) => differingPaths(committed, entries).map((path) => ({ path, why: 'landed', by: [recordCommit.slice(0, 12)], carry: why }));
  // The move is upstream history, even where no path differs: equal manifests
  // from an unrelated root carry nothing.
  const descends = ancestorWithin(repoRoot, record.base, start, budget);
  if (descends !== true) return { ok: false, missing: descends === null, why: descends === null ? 'ancestry-unreadable' : 'base-not-integrated', committed, failures: landedFailures('base-not-integrated') };
  const up = upstreamOnly({ repoRoot, reviewedBase: record.base, comparedBase: start, workflowId: childWorkflowId, budget });
  if (!up.ok) return { ok: false, missing: up.missing, why: up.why, committed, failures: landedFailures(up.why) };
  const recOf = new Map(committed.map((e) => [entryPath(e), e]));
  const landedOf = new Map(entries.map((e) => [entryPath(e), e]));
  const failures = [];
  let proved = false;
  for (const path of differingPaths(committed, entries)) {
    const c = integrationCarry({ repoRoot, reviewed: recOf.get(path) ?? null, compared: landedOf.get(path) ?? null, reviewedBase: record.base, comparedBase: start, budget });
    if (c.carried) continue;
    // A proved mismatch on one path outranks evidence missing on another.
    proved ||= !c.missing;
    failures.push({ path, why: 'landed', by: [recordCommit.slice(0, 12)], carry: c.why });
  }
  return { ok: failures.length === 0, missing: failures.length > 0 && !proved, why: failures.length ? 'not-carried' : null, committed, failures };
}

/**
 * Decision 2 § A landing carried forward — the record of a recorded ancestor of a head that has
 * none, carried to what landed. The ancestor is the nearest recorded one (a
 * newer record speaks over an older one, a negative one included); the head
 * reaches it through merges alone that name no workflow and bring in only
 * history of the branch to land on at the landing's start (no fixup, no commit
 * of anyone, no merge of anything else); its record names the branch to land
 * on; and what landed is that record carried from its base to the start.
 * Returns `{state: 'carried', record, commit}`, `{state: 'mismatch', commit,
 * why, failures}` (the content proves another change), or `{state: 'none'}`
 * (no such ancestor, or the evidence is missing).
 */
function carryFromAncestor({ repoRoot, comparisons, head, start, entries, branch, childWorkflowId, budget }) {
  const none = { state: 'none' };
  // The head the landing's evidence names reaches git's command line: an id only.
  if (!isCommitId(head)) return none;
  // Any ancestry left unknown (an object gone, the budget spent) could hide a
  // nearer record, a negative one included: then no record is carried.
  let unknown = false;
  const ancestor = (older, newer) => {
    const v = ancestorWithin(repoRoot, older, newer, budget);
    if (v === null) unknown = true;
    return v === true;
  };
  // Every record takes part in choosing the nearest, an incomplete one too: it
  // is then the record that speaks, and it carries nothing.
  const recorded = Object.keys(comparisons).filter((c) => c !== head && isCommitId(c));
  const candidates = recorded.filter((c) => ancestor(c, head));
  const nearest = candidates.filter((c) => !candidates.some((d) => d !== c && ancestor(c, d)));
  if (unknown || nearest.length !== 1 || !isCommitId(start)) return none;
  const commit = nearest[0];
  const record = comparisons[commit];
  if (typeof record?.manifest_sha256 !== 'string') return none;
  // The record must name the branch this landing went to, which must be known.
  if (typeof branch !== 'string' || branch === '' || record.branch !== branch) return none;
  // The interval from the record to the head, past what the start holds.
  const r = gitWithin(repoRoot, ['log', '--no-show-signature', '--encoding=UTF-8', '--format=%H%x00%P%x00%B%x00', head, `^${commit}`, `^${start}`], budget, { buffer: true });
  const records = r.ok ? logRecords(r.stdout, 3) : null;
  if (records === null) return none;
  const walked = records.map(([sha, parents, message]) => ({ sha, parents: parents.trim().split(' ').filter(Boolean), named: namedWorkflow(message) }));
  if (walked.length === 0) return none;
  // A merge parent proved outside the landing start's history (a definite
  // "no", never a shallow one) brings in history neither the review nor the
  // branch to land on holds: a proved mismatch, which outranks a fixup or a
  // named commit elsewhere in the interval (missing evidence), as a proved
  // mismatch on one path outranks evidence missing on another. A parent whose
  // ancestry cannot be read is missing evidence. The branch's own history is
  // never foreign: the record, an ancestor of it, the interval's first-parent
  // chain from the head, a commit naming the workflow, and every integration
  // merge of the interval, wherever its parents stand (a merge with its
  // parents reversed, a remote "Update branch" merge pulled in with `git pull
  // --no-rebase`: critique round 3 of the C184 code, MAJOR 1). A side branch's
  // own commit is in the walk too, and is none of these.
  // The integration merges, to a fixed point: a merge naming no workflow whose
  // parents are each the record, an ancestor of it, another integration merge,
  // or history of the start, and one of which is the record, an ancestor of it
  // or an integration merge. An ancestor of the record counts: a remote
  // "Update branch" merge of an older commit, pulled after a newer recorded
  // one (critique round 4 of the C184 code, MAJOR 1). Membership proves no
  // content: the head's carry at its merge base and the landing's at the
  // start judge it below.
  const integration = new Set();
  for (let grew = true; grew;) {
    grew = false;
    for (const w of walked) {
      if (integration.has(w.sha) || w.named !== null || w.parents.length < 2) continue;
      const ownLine = (p) => p === commit || integration.has(p) || ancestorWithin(repoRoot, p, commit, budget) === true;
      if (w.parents.some(ownLine) && w.parents.every((p) => ownLine(p) || ancestorWithin(repoRoot, p, start, budget) === true)) {
        integration.add(w.sha);
        grew = true;
      }
    }
  }
  const byId = new Map(walked.map((w) => [w.sha, w]));
  const chain = new Set();
  for (let c = head; byId.has(c) && !chain.has(c); c = byId.get(c).parents[0]) chain.add(c);
  const own = (p) => p === commit || chain.has(p) || integration.has(p) || (byId.get(p)?.named ?? null) === (childWorkflowId || undefined)
    || ancestorWithin(repoRoot, p, commit, budget) !== false;
  for (const w of walked) {
    const foreign = w.parents.slice(1).find((p) => !own(p) && ancestorWithin(repoRoot, p, start, budget) === false);
    if (foreign === undefined) continue;
    const { entries: committed } = recordedManifest(repoRoot, record, budget);
    const failures = committed ? differingPaths(committed, entries).map((path) => ({ path, why: 'landed', by: [commit.slice(0, 12)], carry: 'parent-not-integrated' })) : [];
    return { state: 'mismatch', commit, why: `parent-not-integrated:${foreign.slice(0, 12)}`, failures };
  }
  // Every commit of the interval is an integration merge; a fixup, a commit
  // of anyone, or a merge of anything else is missing evidence.
  if (!walked.every((w) => integration.has(w.sha))) return none;
  // The head itself is the record carried onto its own merge base with the
  // start: an edit hidden in a sync merge is caught there, even when the
  // landing then drops it.
  const hb = gitWithin(repoRoot, ['merge-base', '--all', head, start], budget);
  const bases = hb.ok ? hb.stdout.split('\n').filter(Boolean) : [];
  const hbTree = bases.length === 1 ? treeOf(repoRoot, bases[0]) : null;
  const headTree = treeOf(repoRoot, head);
  const headEntries = hbTree && headTree ? manifestBetween(repoRoot, hbTree, headTree, { timeout: Math.max(1, budget.deadline - Date.now()) }).entries : null;
  if (headEntries === null) return none;
  const atHead = carryRecord({ repoRoot, recordCommit: commit, record, start: bases[0], entries: headEntries, childWorkflowId, budget });
  if (!atHead.ok) return atHead.missing ? none : { state: 'mismatch', commit, why: `head-${atHead.why}`, failures: atHead.failures };
  const proof = carryRecord({ repoRoot, recordCommit: commit, record, start, entries, childWorkflowId, budget });
  if (proof.ok) return { state: 'carried', record, commit };
  if (!proof.missing) return { state: 'mismatch', commit, why: proof.why, failures: proof.failures };
  return none;
}
