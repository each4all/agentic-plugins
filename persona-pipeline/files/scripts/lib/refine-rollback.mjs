// ADR-0073 Decision 6 (implementation note of 2026-12-11) — the rollback of
// a batch's rejected rows, for a batch whose baseline is git. The record
// (lib/refine-runs.mjs) holds the working tree as a tree object at the
// batch's baseline, after each row, and when the table was shown; a row's
// edits are what changed between the tree before it and the tree after it,
// so git, not the agent, says which edit is whose.
//
// A rejected row is undone by a three-way merge of each path it changed: the
// file as it is now, with the row's change taken out (`git merge-file`, the
// tree after the row as the base and the tree before it as the other side).
// Rows are undone latest first, in memory, and nothing is written unless every
// path resolves:
// - an edit made after the row, in another part of the same file, or in a
//   file the row did not touch, is kept (it belongs to no rejected row);
// - an edit that overlaps the row's own change (a shared hunk), a file the row
//   created or deleted and that changed since, a binary file changed on both
//   sides, or an entry that is not a regular file is a conflict: whose edit it
//   is cannot be proved, so the batch stays pending and the conflict is shown;
// - a path a rejected row changed whose staged content differs from HEAD is a
//   conflict too: the staged edit is not shown to be the row's.
// Before any file is written, the plan is recorded as two trees, the working
// tree it read and the working tree it makes (treeWith). A rerun after an
// interruption completes from those trees (resumePlan): a path as the plan
// left it is done, a path as the plan read it is written, and any other is a
// conflict. Each write checks first that the file is still as the plan read
// it, and replaces it whole (a temporary file renamed over it), keeping the
// file's own permissions.
//
// Files are compared and merged in the form the working tree holds them. A
// side read from a tree the batch captured (git's stored form) is taken as git
// checks it out (smudged, per the path's attributes now); the plan's own trees
// hold working-tree bytes as they are. So a file is written only in a form the
// owner's checkout had, and a conversion git would make differently (an
// attribute a row changed, a lossy clean filter) reads as a change: a
// conflict, before any write. A path git does not text-merge (the `binary` or
// `-merge` attribute) is not merged. A path below a directory that is a
// symlink, or that resolves outside the checkout, is never read or written as
// the path: it is an entry of another kind, a conflict.
//
// Every git call runs with no inherited GIT_* variable, in the checkout's top.

import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve, sep } from 'node:path';

const REGULAR_MODES = new Set(['100644', '100755']);
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const GIT_TIMEOUT_MS = 120_000;

const scrubbed = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

function git(top, args, { encoding = 'utf8' } = {}) {
  return execFileSync('git', ['-C', top, '--literal-pathspecs', ...args], {
    encoding, stdio: ['ignore', 'pipe', 'pipe'], env: scrubbed(), maxBuffer: 256 * 1024 * 1024, timeout: GIT_TIMEOUT_MS,
  });
}

const nul = (out) => out.split('\0').filter((x) => x !== '');

// The blob `id` at `path` as git checks it out (its smudge filter and
// line-ending conversion, per the path's attributes).
function checkedOut(top, path, id) {
  return git(top, ['cat-file', '--filters', `--path=${path}`, id], { encoding: 'buffer' });
}

// How git merges `path`: null when it text-merges it (its `merge` attribute
// set, unspecified or `text`), else why not (`binary` unsets it; a named
// driver such as `union` would keep the rejected lines).
function notTextMerged(top, path) {
  const [, , value] = nul(git(top, ['check-attr', '-z', 'merge', '--', path]));
  if (value === 'unspecified' || value === 'set' || value === 'text') return null;
  return value === 'unset' ? 'a binary file changed by the row and since' : `a file git merges with the ${value} driver, changed by the row and since`;
}

// Whether every directory above `path` inside the checkout is a real one: a
// symlink there would resolve the path outside what git tracks. A missing
// directory, or a file in its place, leaves the path absent.
function parentsReal(top, path) {
  let cur = resolve(top);
  for (const part of path.split('/').slice(0, -1)) {
    cur = join(cur, part);
    let st;
    try {
      st = lstatSync(cur);
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return true;
      throw err;
    }
    if (st.isSymbolicLink()) return false;
    if (!st.isDirectory()) return true;
  }
  return true;
}

// Throws unless the directory holding `abs` is, resolved, the one the path
// names inside the checkout: checked again right before a write or a delete.
function assertContained(top, path, abs) {
  const want = join(realpathSync(top), ...posix.dirname(path).split('/').filter((x) => x !== '.'));
  if (realpathSync(dirname(abs)) !== want) throw new Error(`refusing to write ${path}: its directory resolves outside ${top}`);
}

/** Whether the repository holds object `id`. */
export function hasObject(top, id) {
  return spawnSync('git', ['-C', top, 'cat-file', '-e', id], { stdio: 'ignore', env: scrubbed(), timeout: GIT_TIMEOUT_MS }).status === 0;
}

/** The paths that differ between two trees, renames read as a delete and an add. */
export function changedPaths(top, from, to) {
  return nul(git(top, ['diff-tree', '-r', '-z', '--no-renames', '--name-only', from, to]));
}

// The entry `path` has in `tree`: {mode, id}, or null when it has none.
function entryOf(top, tree, path) {
  const out = git(top, ['ls-tree', '-z', tree, '--', path]);
  for (const rec of nul(out)) {
    const tab = rec.indexOf('\t');
    if (rec.slice(tab + 1) !== path) continue;
    const [mode, , id] = rec.slice(0, tab).split(' ');
    return { mode, id };
  }
  return null;
}

// A side of a path: absent, a regular file (its bytes and mode), or another
// kind of entry (a symlink, a submodule, a directory), which this rollback
// never resolves. A captured tree's file is taken as git checks it out; the
// plan's trees (`raw`) hold working-tree bytes already.
function sideOf(top, tree, path, { raw = false } = {}) {
  const e = entryOf(top, tree, path);
  if (e === null) return { kind: 'absent' };
  if (!REGULAR_MODES.has(e.mode)) return { kind: 'other', mode: e.mode };
  return { kind: 'file', mode: e.mode, content: raw ? git(top, ['cat-file', 'blob', e.id], { encoding: 'buffer' }) : checkedOut(top, path, e.id) };
}

/** The file at `path` in the working tree, as a side. */
export function currentSide(top, path) {
  const abs = resolve(top, path);
  if (!abs.startsWith(`${resolve(top)}${sep}`) || !parentsReal(top, path)) return { kind: 'other', mode: 'outside' };
  let st;
  try {
    st = lstatSync(abs);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return { kind: 'absent' };
    throw err;
  }
  if (!st.isFile()) return { kind: 'other', mode: st.isSymbolicLink() ? '120000' : 'dir' };
  // Executable as git reads it: the owner's execute bit.
  return { kind: 'file', mode: (st.mode & 0o100) !== 0 ? '100755' : '100644', content: readFileSync(abs) };
}

const same = (a, b) => a.kind === b.kind && (a.kind !== 'file' || (a.mode === b.mode && a.content.equals(b.content)));
const sameBytes = (a, b) => a.kind === 'file' && b.kind === 'file' && a.content.equals(b.content);
const binary = (side) => side.kind === 'file' && side.content.includes(0);

// `current` with the change base → other applied, by git merge-file; null on
// a conflict.
function merge3(current, base, other) {
  const dir = mkdtempSync(join(tmpdir(), 'agentic-rollback-'));
  try {
    const [c, b, o] = ['current', 'base', 'other'].map((n) => join(dir, n));
    writeFileSync(c, current);
    writeFileSync(b, base);
    writeFileSync(o, other);
    const r = spawnSync('git', ['merge-file', '-p', '-q', c, b, o], { env: scrubbed(), maxBuffer: 256 * 1024 * 1024, timeout: GIT_TIMEOUT_MS });
    if (r.status === 0) return r.stdout;
    if (r.status !== null && r.status > 0 && r.status < 128) return null;
    throw new Error(`git merge-file failed (${r.status ?? r.signal}): ${String(r.stderr).trim()}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// One path through one step: the row's change (before → after) taken out of
// `cur`. Returns {side} or {conflict}.
function undo(cur, before, after, unmergeable = () => null) {
  // First: two entries of another kind (a directory and a symlink, two
  // symlink targets) are never compared as equal.
  if (before.kind === 'other' || after.kind === 'other' || cur.kind === 'other') return { conflict: 'not a regular file on every side' };
  if (same(cur, after)) return { side: before };
  if (same(cur, before)) return { side: cur };
  if (before.kind === 'absent') return { conflict: 'the row created the file, and it changed since' };
  if (after.kind === 'absent') return { conflict: 'the row deleted the file, and it is back' };
  if (cur.kind === 'absent') return { conflict: 'the file was deleted after the row changed it' };
  // The bytes are the row's, or back already: only the mode is left to judge.
  const mode = cur.mode === after.mode ? before.mode : cur.mode;
  if (sameBytes(cur, after)) return { side: { kind: 'file', mode, content: before.content } };
  if (sameBytes(cur, before)) return { side: { kind: 'file', mode, content: cur.content } };
  if (binary(cur) || binary(before) || binary(after)) return { conflict: 'a binary file changed by the row and since' };
  const why = unmergeable();
  if (why !== null) return { conflict: why };
  const merged = merge3(cur.content, after.content, before.content);
  if (merged === null) return { conflict: 'an edit since the row overlaps the row\'s own change (a shared hunk)' };
  return { side: { kind: 'file', mode, content: merged } };
}

/**
 * The rollback's plan, with nothing written: `steps` as
 * lib/refine-runs.mjs rollbackSteps gives them ({rows, from, to}). Returns
 * {touched, writes, conflicts}: every path a rejected row changed, the paths
 * whose file changes (content null deletes it), and each path whose owner
 * cannot be proved, with why.
 */
export function planRollback(top, steps, { pathsMax = Infinity } = {}) {
  const state = new Map();
  const initial = new Map();
  const conflicts = [];
  const touched = [];
  for (const step of steps) {
    for (const path of changedPaths(top, step.from, step.to)) {
      if (!state.has(path)) {
        const now = currentSide(top, path);
        state.set(path, now);
        initial.set(path, now);
        touched.push(path);
        if (touched.length > pathsMax) return { touched, writes: [], conflicts: [{ path, rows: step.rows, why: `the rows rejected changed more than ${pathsMax} paths` }] };
      }
      if (conflicts.some((c) => c.path === path)) continue;
      const r = undo(state.get(path), sideOf(top, step.to, path), sideOf(top, step.from, path), () => notTextMerged(top, path));
      if (r.conflict) conflicts.push({ path, rows: step.rows, why: r.conflict });
      else state.set(path, r.side);
    }
  }
  // Every rejected row that changed a conflicting path is named, since the
  // path is left as it is, every row's change in it.
  const rowsOf = rowsByPath(top, steps);
  for (const c of conflicts) c.rows = rowsOf.get(c.path);
  // The writes of every path without a conflict: made only when there is
  // none, or when the owner's agent reported the conflicting paths restored.
  const writes = touched
    .filter((p) => !conflicts.some((c) => c.path === p) && !same(state.get(p), initial.get(p)))
    .map((p) => {
      const s = state.get(p);
      const expect = initial.get(p);
      return s.kind === 'absent' ? { path: p, content: null, expect } : { path: p, content: s.content, mode: s.mode, expect };
    });
  return { touched, writes, conflicts };
}

/** Every path the steps' rows changed, in step order, once each. */
/**
 * The paths `tree` changes from the captured tree `base`, each compared as
 * the working tree holds it: in `tree` the paths `rawPaths` names hold
 * working-tree bytes (the plan's writes), and every other side is taken as
 * git checks it out. A path whose bytes differ only in git's stored form
 * (line endings, a clean filter) is no change.
 */
export function keptPaths(top, base, tree, rawPaths = new Set()) {
  return changedPaths(top, base, tree).filter((p) => {
    // A name that is not UTF-8 reads absent on both sides, and two entries
    // of another kind compare equal: each is kept, never dropped unseen.
    if (p.includes('\uFFFD')) return true;
    const a = sideOf(top, base, p);
    const b = sideOf(top, tree, p, { raw: rawPaths.has(p) });
    return a.kind === 'other' || b.kind === 'other' || !same(a, b);
  });
}

/**
 * Whether the entry at `path` last changed before `ms` (epoch ms), by its
 * inode change time, which a write, a rename and a copy all set (a copy that
 * keeps the old modification time included); false for one absent or
 * outside.
 */
export function changedBefore(top, path, ms) {
  const abs = resolve(top, path);
  if (!abs.startsWith(`${resolve(top)}${sep}`) || !parentsReal(top, path)) return false;
  try {
    return lstatSync(abs).ctimeMs < ms;
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false;
    throw err;
  }
}

/** Every rejected row that changed each path, over `steps` ({rows, from, to}): path → sorted row ids. */
export function rowsByPath(top, steps) {
  const out = new Map();
  for (const step of steps) for (const p of changedPaths(top, step.from, step.to)) out.set(p, [...(out.get(p) ?? []), ...step.rows]);
  for (const [p, rows] of out) out.set(p, [...new Set(rows)].sort());
  return out;
}

/**
 * The paths a rejected row created with the very bytes of a file a rejected
 * row deleted (a rename or move, a directory's included): such a file is the
 * row's, whatever its own times say.
 */
export function movedPaths(top, steps) {
  const deleted = new Set();
  const added = [];
  for (const step of steps) {
    // A step runs the undo's way, from the tree after the row to the one
    // before it: a path the row created is deleted here, and one it deleted
    // is added.
    const recs = nul(git(top, ['diff-tree', '-r', '-z', '--no-renames', '--raw', step.from, step.to]));
    for (let i = 0; i + 1 < recs.length; i += 2) {
      const [, , oldId, newId, status] = recs[i].split(' ');
      if (status === 'A') deleted.add(newId);
      else if (status === 'D') added.push([recs[i + 1], oldId]);
    }
  }
  return new Set(added.filter(([, id]) => deleted.has(id)).map(([p]) => p));
}

export function stepPaths(top, steps) {
  const out = [];
  const seen = new Set();
  for (const step of steps) for (const p of changedPaths(top, step.from, step.to)) if (!seen.has(p)) { seen.add(p); out.push(p); }
  return out;
}

/**
 * The tree `base` with `writes` applied (a null content removes the path),
 * its blobs written to the repository: the working tree the plan makes.
 */
export function treeWith(top, base, writes) {
  const dir = mkdtempSync(join(tmpdir(), 'agentic-rollback-index-'));
  try {
    const env = { ...scrubbed(), GIT_INDEX_FILE: join(dir, 'index') };
    const run = (args, input) => execFileSync('git', ['-C', top, ...args], {
      encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], env, maxBuffer: 256 * 1024 * 1024, timeout: GIT_TIMEOUT_MS,
    });
    run(['read-tree', base]);
    for (const w of writes) {
      if (w.content === null) run(['update-index', '--force-remove', '--', w.path]);
      else run(['update-index', '--add', '--cacheinfo', `${w.mode},${run(['hash-object', '-w', '--stdin'], w.content).trim()},${w.path}`]);
    }
    return run(['write-tree']).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The plan's two trees, both from `base` (the working tree captured): the one
 * it read, each written path as the plan found it (its `expect`), and the one
 * it makes. A file saved between the capture and the plan's read is in both
 * as the plan read it, so a resume never mistakes it for a change since.
 */
export function planTrees(top, base, writes) {
  const fromTree = treeWith(top, base, writes.map((w) => (w.expect.kind === 'absent'
    ? { path: w.path, content: null }
    : { path: w.path, content: w.expect.content, mode: w.expect.mode })));
  return { fromTree, toTree: treeWith(top, fromTree, writes) };
}

/**
 * A recorded plan resumed: for each path that differs between `from` (the
 * working tree the plan read) and `to` (the one it makes), nothing when the
 * file is as `to` has it, a write when it is as `from` has it, and otherwise
 * a conflict (it changed since the rollback began).
 */
export function resumePlan(top, from, to) {
  const writes = [];
  const conflicts = [];
  for (const path of changedPaths(top, from, to)) {
    const cur = currentSide(top, path);
    const was = sideOf(top, from, path, { raw: true });
    const want = sideOf(top, to, path, { raw: true });
    if (cur.kind === 'other' || was.kind === 'other' || want.kind === 'other') conflicts.push({ path, why: 'not a regular file on every side' });
    else if (same(cur, want)) continue;
    else if (same(cur, was)) writes.push(want.kind === 'absent' ? { path, content: null, expect: was } : { path, content: want.content, mode: want.mode, expect: was });
    else conflicts.push({ path, why: 'it changed after the rollback began' });
  }
  return { writes, conflicts };
}

/** The paths among `paths` whose staged entry differs from `head`'s. */
export function stagedAmong(top, head, paths) {
  const out = new Set();
  for (let i = 0; i < paths.length; i += 500) {
    for (const p of nul(git(top, ['diff-index', '--cached', '--name-only', '-z', head ?? EMPTY_TREE, '--', ...paths.slice(i, i + 500)]))) out.add(p);
  }
  return paths.filter((p) => out.has(p));
}

/**
 * Write the plan's files: a content written with its mode, a null deleted.
 * Each file is checked first to be as the plan read it (`expect`): one changed
 * since stops the writes there, and the recorded plan finds it on a rerun.
 */
export function applyWrites(top, writes) {
  for (const w of writes) {
    const abs = resolve(top, w.path);
    if (!abs.startsWith(`${resolve(top)}${sep}`)) throw new Error(`refusing to write ${w.path}, outside ${top}`);
    const now = currentSide(top, w.path);
    if (now.kind === 'other' && now.mode === 'outside') throw new Error(`refusing to write ${w.path}: a directory above it is a symlink`);
    if (w.expect !== undefined && !same(now, w.expect)) {
      throw new Error(`${w.path} changed while the rollback ran; the writes stopped there. Run the rollback again: it completes from its recorded plan, or shows the conflict`);
    }
    if (w.content === null) {
      if (now.kind === 'absent') continue;
      assertContained(top, w.path, abs);
      try {
        unlinkSync(abs);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      continue;
    }
    // The file's own permissions; its execute bits change only when its mode
    // does (set where it is readable, or cleared). A new file takes the umask.
    const exec = w.mode === '100755';
    let perm = null;
    if (now.kind === 'file') {
      const own = lstatSync(abs).mode & 0o7777;
      perm = ((own & 0o100) !== 0) === exec ? own : (exec ? own | ((own & 0o444) >> 2) : own & ~0o111);
    }
    mkdirSync(dirname(abs), { recursive: true });
    assertContained(top, w.path, abs);
    const tmp = join(dirname(abs), `.agentic-rb-${randomBytes(6).toString('hex')}`);
    try {
      writeFileSync(tmp, w.content, { flag: 'wx', mode: perm === null ? (exec ? 0o777 : 0o666) : 0o600 });
      if (perm !== null) chmodSync(tmp, perm);
      // Checked again right before the rename, which follows the path.
      assertContained(top, w.path, abs);
      renameSync(tmp, abs);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  }
}

/** Whether `path` in the working tree is as it is at commit `head` (absent in both counts). */
export function sameAsCommit(top, head, path) {
  const cur = currentSide(top, path);
  const was = head ? sideOf(top, head, path) : { kind: 'absent' };
  // Two entries of another kind (two symlink targets) are never shown equal.
  return cur.kind !== 'other' && was.kind !== 'other' && same(cur, was);
}
