// Mutation spec — do the pending batch's tests catch the defects they exist
// for? (ADR-0073 Decision 6 and Decision 7, items 2 and 3, implementation
// note of 2026-12-11: lib/refine-runs.mjs's batch, lib/refine-rollback.mjs,
// lib/review-scope.mjs withdrawRefineTargets and state.mjs writeRefineBatch)
//
// Run: npm run mutate -- scripts/mutation-specs/refine-batch.mjs
//
// WHY THIS NEEDS A SPEC AT ALL. A rollback writes to the owner's files. One
// that reverts an edit nobody rejected, or writes over a staged edit or an
// edit made on another commit, destroys work; one that records a batch
// rejected entirely twice, or not at all, moves the refine-cap gate; a pass
// settled on a batch still pending spends the budget on edits the owner has
// not accepted. Each guard below fails closed, and its case removes it.
//
// Groups: B the batch record's rules (lib/refine-runs.mjs), G the rollback's
// ownership proof (lib/refine-rollback.mjs), W the writer's checks before and
// after the writes (state.mjs), P and R the guards the plan-verify and the
// first critique added (containment, git's stored form, permissions, the
// writer's checks before its first write). The edits go to engineer's generated copies,
// so only its engineer cases see them.

const T = 'tests/persona-pipeline/test-refine-batch.mjs';

const LIB = 'plugins/engineer/scripts/lib/refine-runs.mjs';
const ROLLBACK = 'plugins/engineer/scripts/lib/refine-rollback.mjs';
const SCOPE = 'plugins/engineer/scripts/lib/review-scope.mjs';
const STATE = 'plugins/engineer/scripts/state.mjs';

export const TESTS = [T];

export const MUTATIONS = [
  // ---- B: the batch record's rules ------------------------------------------
  {
    id: 'B1', file: LIB, tests: [T],
    from: "  if (pass.batch !== undefined && pass.batch.state !== 'accepted' && pass.batch.state !== 'rolled-back') {\n",
    to: "  if (false) {\n",
    why: 'a pass settles on a batch the owner has not decided, or whose rejected rows were never rolled back',
  },
  {
    id: 'B2', file: LIB, tests: [T],
    from: '  for (const row of rows) if (row.depends_on.some((d) => rejected.has(d))) rejected.add(row.id);\n',
    to: '',
    why: 'a row built on a rejected row is kept, so the rollback leaves it standing on edits that are gone',
  },
  {
    id: 'B3', file: LIB, tests: [T],
    from: "    if (same) return { raw: encodeRefineRuns(doc), changed: false, resumed: true, batch: batchView(batch), run: summary(run) };\n",
    to: "    return { raw: encodeRefineRuns(doc), changed: false, resumed: true, batch: batchView(batch), run: summary(run) };\n",
    why: 'a second, different decision on a decided batch is answered as if it were the one recorded',
  },
  {
    id: 'B4', file: LIB, tests: [T],
    from: "  if (!abandon && batch.state !== 'presented') throw",
    to: "  if (false) throw",
    why: 'the owner\'s rows are decided before the table was shown, so the decision is about edits the owner never saw',
  },
  {
    id: 'B5', file: LIB, tests: [T],
    from: "  if (ownerGate !== null) throw gateRefusal(ownerGate, 'begins');\n",
    to: '',
    why: 'a batch begins, and its edits follow, while an owner gate that must be resolved before any further edit is pending',
  },
  {
    id: 'B6', file: LIB, tests: [T],
    from: "    if (p.state === 'settled') out.length = 0;\n",
    to: '',
    why: 'edits a later pass reviewed still read as unreviewed, so refine-cap\'s exit (b) stays unavailable for good',
  },
  // ---- G: the rollback's ownership proof ------------------------------------
  {
    id: 'G1', file: ROLLBACK, tests: [T],
    from: '    if (r.status === 0) return r.stdout;\n',
    to: '    if (r.status !== null && r.status < 128) return r.stdout;\n',
    why: 'an edit that overlaps the rejected row\'s change is written over with conflict markers instead of refused',
  },
  {
    id: 'G2', file: ROLLBACK, tests: [T],
    from: "  if (before.kind === 'absent') return { conflict: 'the row created the file, and it changed since' };\n",
    to: "  if (before.kind === 'absent') return { side: before };\n",
    why: 'a file the rejected row created is deleted with the edits made to it since',
  },
  // ---- W: the writer's checks -----------------------------------------------
  {
    id: 'W1', file: STATE, tests: [T],
    from: '              if (conflicts.length > 0) throw refuse(conflicts);\n',
    to: '              if (false) throw refuse(conflicts);\n',
    why: 'a rollback with an unprovable edit records the batch rolled back although it wrote nothing',
  },
  {
    id: 'W2', file: STATE, tests: [T],
    from: '              const staged = stagedAmong(c.top, c.head, touched);\n',
    to: '              const staged = stagedAmong(c.top, c.head, writes.map((w) => w.path));\n',
    why: 'a staged rejected edit survives a rollback that had nothing left to write on its path',
  },
  {
    id: 'W3', file: STATE, tests: [T],
    from: '      if (bound && c.head !== bound.head) throw',
    to: '      if (false) throw',
    why: 'the rollback runs on a commit other than the one the batch was applied on',
  },
  {
    id: 'W4', file: STATE, tests: [T],
    from: '              const leftAsHead = new Set(reverted.filter((pp) => sameAsCommit(c.top, c.head, pp)));\n',
    to: '              const leftAsHead = new Set(reverted);\n',
    why: 'a path a kept change still touches leaves the commit manifest, so the change is not committed',
  },
  {
    id: 'W5', file: STATE, tests: [T],
    from: '                kept = keeps.slice(0, BATCH_PATHS_MAX);\n',
    to: '                kept = [];\n',
    why: 'an edit no row owns, kept by a batch rejected entirely, is not marked unreviewed, so exit (b) closes on it',
  },
  {
    id: 'W6', file: SCOPE, tests: [T],
    from: '  const withdrawn = ids.filter((id) => attempt.targets.includes(id) && !kept.has(id));\n',
    to: '  const withdrawn = ids.filter((id) => attempt.targets.includes(id));\n',
    why: 'a target another change made before the batch is withdrawn with the rejected rows',
  },
  {
    id: 'W7', file: STATE, tests: [T],
    from: '              if (ruled.length === 0 && batch.planned !== undefined) {\n',
    to: '              if (false) {\n',
    why: 'a rollback interrupted between its writes plans again from the files it already wrote, and conflicts with its own work',
  },
  {
    id: 'W8', file: STATE, tests: [T],
    from: "  'row-file', 'table-file', 'reject-file', 'abandon', 'restored', 'kept-unreviewed-file',\n  // ADR-0073 Decision 5",
    to: "  'row-file', 'table-file', 'abandon', 'restored', 'kept-unreviewed-file',\n  // ADR-0073 Decision 5",
    why: 'a second --reject-file silently turns the owner\'s rejection into an acceptance',
  },
  // ---- P: the review findings of 2026-12-11 (Plan-verify) --------------------
  {
    id: 'P1', file: LIB, tests: [T],
    from: '  if (batch.presented_at === undefined) return [{ rows:',
    to: '  if (batch.decision.all) return [{ rows:',
    why: 'every row rejected restores the tree as it was shown, erasing an edit made after the last row was recorded',
  },
  {
    id: 'P2', file: LIB, tests: [T],
    from: '    if (ms(began) < ms(va.at)) throw before();\n',
    to: '',
    why: 'a refine-verify begun before the rollback was done, reviewing rows the owner rejected, settles the pass',
  },
  {
    id: 'P3', file: LIB, tests: [T],
    from: '  if ((run.rejected_batches ?? 0) >= REJECTED_BATCHES_LIMIT) {\n',
    to: '  if (false) {\n',
    why: 'a pass opens after the second batch rejected entirely, which ends the loop on refine-cap',
  },
  {
    id: 'P4', file: ROLLBACK, tests: [T],
    from: "  if (before.kind === 'other' || after.kind === 'other' || cur.kind === 'other') return { conflict: 'not a regular file on every side' };\n  if (same(cur, after)) return { side: before };\n",
    to: "  if (same(cur, after)) return { side: before };\n",
    why: 'two entries of another kind compare as equal, so a symlink retargeted since is removed',
  },
  // ---- R: the first critique's fixes ----------------------------------------
  {
    id: 'R1', file: ROLLBACK, tests: [T],
    from: "  if (!abs.startsWith(`${resolve(top)}${sep}`) || !parentsReal(top, path)) return { kind: 'other', mode: 'outside' };\n",
    to: "  if (!abs.startsWith(`${resolve(top)}${sep}`)) return { kind: 'other', mode: 'outside' };\n",
    why: 'a path below a directory that became a symlink is read through it, and the rollback reaches outside the checkout',
  },
  {
    id: 'R2', file: ROLLBACK, tests: [T],
    from: "content: raw ? git(top, ['cat-file', 'blob', e.id], { encoding: 'buffer' }) : checkedOut(top, path, e.id) };\n",
    to: "content: git(top, ['cat-file', 'blob', e.id], { encoding: 'buffer' }) };\n",
    why: 'a captured tree\'s file is compared in git\'s stored form with the working tree\'s bytes: every line differs under eol or autocrlf, and the rollback refuses with a false shared hunk',
  },
  {
    id: 'R3', file: ROLLBACK, tests: [T],
    from: "  const why = unmergeable();\n",
    to: "  const why = null;\n",
    why: 'a file git does not text-merge (the binary attribute, no NUL byte in it) is merged line by line',
  },
  {
    id: 'R4', file: ROLLBACK, tests: [T],
    from: "    if (now.kind === 'file') {\n      const own",
    to: "    if (false) {\n      const own",
    why: 'a rewritten file takes the umask\'s permissions, not its own: a private file becomes readable',
  },
  {
    id: 'R5', file: ROLLBACK, tests: [T],
    from: "`.agentic-rb-${randomBytes(6).toString('hex')}`",
    to: "`.${abs.split(sep).at(-1)}.agentic-rollback-${randomBytes(4).toString('hex')}`",
    why: 'the temporary file\'s name grows with the file\'s, and a long name cannot be rolled back',
  },
  {
    id: 'R6', file: STATE, tests: [T],
    from: "                return keeps.filter(unnamed).map(",
    to: "                return keeps.filter(() => false).map(",
    why: 'a batch rejected entirely writes the owner\'s files, then cannot record what it kept, on every rerun',
  },
  {
    id: 'R7', file: STATE, tests: [T],
    from: "        cliTmpdirOnly(flags, ['workflow-path', 'repo-root', 'action', 'pass-id', 'host', 'baseline', 'row-file', 'table-file', 'reject-file', 'abandon', 'restored', 'kept-unreviewed-file', 'continued']);\n",
    to: "",
    why: 'a misspelt decision flag is ignored, and the batch is recorded accepted',
  },
  {
    id: 'R8', file: ROLLBACK, tests: [T],
    from: "  return { fromTree, toTree: treeWith(top, fromTree, writes) };\n",
    to: "  return { fromTree: base, toTree: treeWith(top, base, writes) };\n",
    why: 'the plan records the capture, not what it read: a file saved between them makes the resume refuse',
  },
  {
    id: 'R9', file: LIB, tests: [T],
    from: "  if (pass !== undefined && pass.state !== 'open' && pass.batch?.state === 'rolled-back') {\n",
    to: "  if (pass?.state === 'rolled-back' && pass.batch?.state === 'rolled-back') {\n",
    why: 'a rollback run again after its pass settled throws instead of answering from the record',
  },
  {
    id: 'R10', file: ROLLBACK, tests: [T],
    from: "      perm = ((own & 0o100) !== 0) === exec ? own : (",
    to: "      perm = false ? own : (",
    why: 'a content rollback sets execute bits wherever the file is readable: 0744 becomes 0755',
  },
  {
    id: 'R11', file: ROLLBACK, tests: [T],
    from: "mode: (st.mode & 0o100) !== 0 ? '100755' : '100644', content: readFileSync(abs) };",
    to: "mode: (st.mode & 0o111) !== 0 ? '100755' : '100644', content: readFileSync(abs) };",
    why: 'a group or other execute bit reads as executable, though git records the file 100644: the rollback makes it executable',
  },
  {
    id: 'R12', file: ROLLBACK, tests: [T],
    from: "    return a.kind === 'other' || b.kind === 'other' || !same(a, b);",
    to: "    return true;",
    why: 'a file restored exactly under an eol attribute is compared in git\'s stored form with the plan\'s raw bytes and recorded as an unreviewed edit, so exit (b) closes',
  },
  {
    id: 'R13', file: STATE, tests: [T],
    from: "const ruled = touched.filter((path) => /(^|\\/)\\.git(ignore|attributes)$/.test(path))",
    to: "const ruled = touched.filter((path) => false)",
    why: 'a rejected row that changed .gitignore rolls back, and deletes the owner\'s draft the row uncovered as if the row had made it',
  },
  {
    id: 'R14', file: STATE, tests: [T],
    from: "              if (restored === true) {\n                // The owner's agent restored by hand",
    to: "              if (false) {\n                // The owner's agent restored by hand",
    why: 'a refused rollback cannot be reported restored by hand, and the batch stays pending for good',
  },
  {
    id: 'R15', file: STATE, tests: [T],
    from: "                if (conflicts.length === 0) throw fail(`batch ${batch.id} rolls back without help",
    to: "                if (false) throw fail(`batch ${batch.id} rolls back without help",
    why: '--restored on a rollback that would have run records the rows undone, though nothing was written',
  },
  {
    id: 'R16', file: ROLLBACK, tests: [T],
    from: "  if (value === 'unspecified' || value === 'set' || value === 'text') return null;",
    to: "  if (value === 'unspecified' || value === 'set') return null;",
    why: 'a file whose merge attribute names git\'s own text driver is refused as unmergeable',
  },
  {
    id: 'R17', file: STATE, tests: [T],
    from: "...writes.filter((w) => w.content === null && !moved.has(w.path) && changedBefore(c.top, w.path, begun)).map(",
    to: "...writes.filter((w) => w.content === null && false).map(",
    why: 'a file older than the batch, uncovered by a change to what git ignores outside the tree, is deleted as the rejected row\'s new file',
  },
  {
    id: 'R18', file: STATE, tests: [T],
    from: "the staged edit is not shown to be the row\\'s; unstage it first', hold: true })),",
    to: "the staged edit is not shown to be the row\\'s; unstage it first', hold: false })),",
    why: 'a by-hand report waives a staged rejected edit, and the batch closes with it still staged',
  },
  {
    id: 'R19', file: ROLLBACK, tests: [T],
    from: "  const writes = touched\n",
    to: "  const writes = conflicts.length > 0 ? [] : touched\n",
    why: 'a by-hand report on one conflicting path closes the batch with the writes the rollback could prove never made',
  },
  {
    id: 'R20', file: STATE, tests: [T],
    from: "                if (conflicts.some((x) => x.untrusted)) writes = [];\n",
    to: "\n",
    why: 'a by-hand report on a plan that cannot be trusted applies it, deleting the uncovered file the refusal protected',
  },
  {
    id: 'R21', file: ROLLBACK, tests: [T],
    from: "    return lstatSync(abs).ctimeMs < ms;",
    to: "    return lstatSync(abs).mtimeMs < ms;",
    why: 'a file a rejected row copied keeping its old modification time (cp -p) reads as one the row uncovered: the rollback refuses an ordinary copy',
  },
  {
    id: 'R22', file: ROLLBACK, tests: [T],
    from: "  for (const c of conflicts) c.rows = rowsOf.get(c.path);\n",
    to: "\n",
    why: 'a conflict names only the row whose undo failed, and a by-hand report leaves another rejected row\'s change in the path recorded undone',
  },
  {
    id: 'R23', file: STATE, tests: [T],
    from: "w.content === null && !moved.has(w.path) && changedBefore(",
    to: "w.content === null && changedBefore(",
    why: 'a directory a rejected row renamed keeps its files\' old change times, and the rollback refuses an ordinary move as an uncovered file',
  },
];
