# ADR-0073 history: A bounded interactive refine loop

This file is the record: amendments, implementation notes and superseded text
of [ADR-0073](../0073-bounded-interactive-refine.md), each as it was written.
The ADR states the current decision (ADR-0070).

## Amendment 2026-12-06 — the refine-run record and the re-critique-only pass (S2, K-2)

**Why.** Slice S2 of the implementing macro builds the refine-run record of
Decision 1 item 2. The ADR left two things to the implementation, and this
slice settles both:

- **Where the record is kept.** "Where the refine-run and pass identities and
  the count are recorded (a workflow field or the review attempts), and their
  exact shape" was an item of § Left to the implementation.
- **K-2.** The acceptance pull request (#1123) listed this known limit: a
  re-critique-only pass (Decision 1 item 1) has no batch to confirm, and
  Decision 6's confirmation timing needed a rule that skips straight to
  verification.

**Decision 1 item 1, the re-critique-only bullet.** It read:

> when no revision is left to apply and only a re-critique is needed (a
> designer finding the owner accepted, which counts as closed only after a
> re-critique with it deferred converges, Decision 2), the pass is that
> re-critique alone, settled like any pass.

It adds that such a pass has no batch. It is opened as re-critique-only,
skips Decision 6's confirmation and goes straight to its verification. Its
settle records whether the re-critique converged, and that record is the
designer's convergence evidence, which the completion predicate still
requires: a run whose last settled pass is a re-critique that did not
converge does not complete on it. The record refuses to settle a
re-critique-only pass without that evidence, and refuses the evidence on a
pass that has a batch, which the Decision text states too.

**Decision 1 item 2.** It ended at "so they survive a resume." It adds where
the record is kept and three rules:

- The record is the workflow's `refine_runs` field, a JSON document in a
  frontmatter scalar beside `review_attempts`. It is written last among the
  keys, so a reader that does not know it carries it byte for byte.
- A run's id is `rr-<UTC time>-<hex>`, and a pass's is the run's id with
  `.p<n>`. Neither is derived from an attempt or from a text directory.
- A pass is opened before its batch's first edit. Opening again returns the
  open pass, and no pass opens while an owner gate is pending. Every write
  that acts on the open run names it.
- A pass settles once, keyed on its id. Its evidence is a closed
  refine-verify attempt of the refine phase that is a completed synthesis,
  begun after the pass opened and listed after the last attempt the review
  record held then. An attempt is the evidence of one pass only. No pass
  opens while the review attempts cannot be read.
- The pass is settled before the step that settles its review releases what
  it kept (its text and operation directories) or makes any terminal write.
- Only refine's dedicated `refine-cap` writer opens the final-pass grant or
  ends a run `incomplete`.

The ADR offered "a workflow field or the review attempts". The workflow
field was chosen for three reasons:

- The review attempts are keyed on run ids. A no-run attempt's id is derived
  from its text directory, which is the very key a retry from a fresh
  directory changes.
- The attempts document drops its oldest closed attempts past its size cap.
- A pass that is rolled back (S3) has no attempt at all.

**Which outcomes count.** Decision 1 item 1 says a refine-verify that failed
leaves the batch pending, and that "a completed local-only synthesis counts".
The record reads that onto the review attempt's outcomes, and on whether a run
launched:

- A launched run counts with `passed`, `concerns` or `conflict`: a usable
  peer answer. It also counts with `unavailable` when its error kind proves
  the peer was never reached, its CLI not found (`peer_cli_not_found`) or
  not logged in (`peer_unauthenticated`): the runbook then makes the
  synthesis locally. The companion contract's third exit-3 kind,
  `peer_invocation_error`, is also reported for a peer killed by a signal
  after some output, so it proves no such thing, and the pass stays open.
- An attempt for which no run launched counts only when its reason says a
  local-only synthesis was made: `local-only` or `privacy-gate` (`skipped`),
  or `peer-unavailable` (`unavailable`, the peer not found before any run).
  A skip with no reason given (`unspecified`, a finalize that left the
  reason empty) or the owner's (`owner-skip`) vouches for no synthesis: they
  are the review gate's blocking skip reasons too.
- A launched run that ended `failed`, `degraded` or `malformed` leaves the
  pass open: its synthesis did not complete. The plan-verify of this slice
  had read a launched `unavailable` as a peer lost after the launch and so
  not counting; the second critique's local review found that the runner
  records it only for a peer never reached, which left every pass open on
  a host without the peer, and it counts again.
- `superseded` is not an outcome of a synthesis.

**When an attempt began, and ordering within a second.** A launched run is
registered at its dispatch, and that registration is when it began; one with
no registration recorded orders after nothing. A no-run attempt is created
closed when it is recorded. The workflow's times have whole seconds, so an
attempt begun in the same second as a pass opened would pass a time check.
The pass therefore records the last attempt the review record listed when it
opened, and its evidence must be listed after that attempt. When that
attempt is no longer listed (the record drops its oldest closed attempts),
the second cannot order them, and only an attempt begun in a later second
counts.

**Decision 1 item 3.** It adds two reset rules:

- A start while a run is open resumes that run.
- A start after a run ended incomplete opens a new run only once a critique
  begun after that end, in a later second, has closed with a completed
  synthesis, read with the same rule. A critique begun before the end, or
  one whose run failed, has not brought refine back.

It also states that a refine-verify attempt registered before a pre-record
run's first pass opened is not that pass's evidence, so the pass that run
settles first under the record is its pass 1.

**Decision 1 item 6.** It adds that every writer of the record is inert under
an autopilot run, as the persona's other interactive-only surfaces are. The
test is the same activation rule: a named run, the persona's
`dispatch_target`, and Claude.

**Decision 6.** It adds that a re-critique-only pass has no batch and no
table: it skips the confirmation and goes straight to its verification.

**§ Left to the implementation.** The item "Where the refine-run and pass
identities and the count are recorded (a workflow field or the review
attempts), and their exact shape" is removed: Decision 1 item 2 now states
it.

**Review.** The plan-verify peer of this slice (Codex) reported seven MAJOR
and three MINOR findings, each reproduced, and all were fixed before the
commit. They included the launched `unavailable` that spent a pass, a final
pass rolled back that blocked its replacement, a replayed end that closed a
newer run, and a stale attempt in the same second. The critique that
followed (Codex review) found four MAJOR more, also fixed: a skip with no
reason that spent a pass, a stale attempt once the record dropped the
pass's mark, a critique begun before an incomplete end that reopened the
budget, and an unreadable review record read as empty. Its refine-verify
found a start time no calendar holds, which compared as nothing; a second
critique found the same in a pass's recorded opening and a plan-verify
recorded under the critique phase reopening a budget, and the refine-verify
after it the same in an attempt's start (February 30 parses as March 2) and
the Codex settle block's no-run branch, which took no note. A third
critique found that `peer_invocation_error` may follow partial output, and
that a launched settle took a blank note. All were fixed. The
rules above are the result.

**Known limits.** The refine-verify of the critique's fixes (Codex) found two
paths the record cannot close by itself. The second critique found them again
through the runbooks, and the runbooks now close that part: every block that
settles a review requires its synthesis note (`summary.txt`, not blank),
whether or not a run launched. Each
finalize already did; refine's pass-settle block and the Codex verb skills'
settle block now do too. What is
left is reached only by hand, and is recorded here rather than fixed (the
owner rule of 2026-10-25):

- A no-run attempt's id derives from its text directory. When the review
  record's size cap has dropped that attempt, a settle run again from the
  same directory records it afresh, with a new time, so it reads as begun
  after a pass opened or after an incomplete end. The runbooks release each
  text directory once its settle succeeded, and a released directory holds
  no note, so this takes a directory kept by hand and replayed, or an
  interruption between a settle's write and its release followed, before
  the rerun, by enough reviews for the cap to drop the attempt (the third
  critique, deferred as rare).
- A no-run attempt holds no evidence of the local synthesis itself, only the
  reason no peer ran and, through the runbooks, a note that existed when it
  settled. `peer-runner.mjs settle` called by hand with a counting reason
  and no synthesis behind it counts, and so does a launched run closed
  `unavailable` that is settled by hand with no summary: the runbooks settle
  it only beside the note of the synthesis they made locally.

**Implementation.** These are notes on the code, not rules:

- `persona-pipeline/files/scripts/lib/refine-runs.mjs` is the pure record,
  generated into each persona.
- The state CLI writes it with `refine-run` (`start`, `pass-open`,
  `pass-settle`, `end --state complete`) under the workflow's lock, as a
  `plain` lane writer, and reads it with `refine-run-status`. `pass-open`
  and `end` take `--run-id`, the id `start` printed. The status names the
  last settled pass with its evidence and, for a re-critique-only pass, its
  convergence, so a resume can judge it again (Decision 7 item 3). The
  record's validator refuses a `complete` run whose last settled pass is a
  re-critique that did not converge, as the end does.
- The record's version 1 already holds the count of batches rejected
  entirely and a `rolled-back` pass state, so slice S3 writes them with no
  format change.
- No runbook calls the CLI yet. Slice S10 wires standalone refine, and S11
  wires the lifecycle.

## Amendment 2026-12-11 — the pending batch and its rollback (S3)

**Why.** Slice S3 of the implementing macro builds the pending batch of
Decision 1 item 1 and Decision 6, and the rollback of rejected rows. The ADR
left one item to the implementation that this slice settles: "Where a pending
batch, its table and the owner's row decisions are recorded so that a resume
can show them again." Decision 6 also said what a rollback keeps and reverts
but not how an edit's owner is told, nor what happens when it cannot be.

**Decision 1 item 2.** It said each pending batch has a stable identity. It
adds where the batch is kept: on its pass, in the same `refine_runs` record,
with the id of the pass and `.b`.

**Decision 6.** It said a rejected row reverts to the pass's baseline, rows
depending on it go with it, an edit of no rejected row is kept, and the
manifest and scope targets are reconciled. It adds how, and the cases where
no rollback is made:

- The batch is begun before its first edit, with its baseline: for a
  deliverable in a git checkout, the commit and the working tree as a tree
  object (the workflow state directories left out); otherwise the agent's
  copy (C195). Each row is recorded once its edits are made, with the rows
  it depends on (applied before it) and, for git, the working tree after it.
  The table the owner is shown is recorded with the working tree then; an
  edit made after it belongs to no row.
- The owner's decision names the rows rejected (none accepts the batch) or
  abandons it. A row depending on a rejected row is rejected with it. The
  decision and the count of batches rejected entirely are one write, before
  any rollback, and a decision is recorded once: another is refused, the
  same one changes nothing.
- A rejected row's edits are what changed between the tree before it and the
  tree after it, so git, not the agent, says which edit is whose. The
  rollback takes each rejected row out, latest first, by a three-way merge of
  each path it changed, every row rejected or not. An edit made since, in
  another part of a file, in another file, or after the last row was
  recorded, is kept.
- Where an edit's owner cannot be proved, no file is written, the batch stays
  pending with its decision recorded, and each such path is shown: an edit
  since that overlaps the row's own change (a shared hunk); a file the row
  created or deleted that changed since; a binary file changed on both sides;
  an entry that is not a regular file; a path whose staged content differs
  from HEAD on any path a rejected row changed, a write left there or not; a
  path the record cannot hold; HEAD moved since the baseline (drift, as on a
  resume). The rollback runs again once each is resolved. When the
  repository no longer holds a tree or commit the batch recorded, the agent
  restores the rejected rows by hand and reports it, as for the agent's copy.
- An abandon of a batch whose table was not shown takes every edit since the
  baseline, the unrecorded rest of the row being applied included.
- The rollback records its plan before its first write, as two trees: the
  working tree it read and the one it makes. Interrupted after some of its
  writes, it completes from them on a rerun, without asking again: a path as
  the plan left it is done, a path as the plan read it is written, any other
  is a conflict. Each write checks first that its file is as the plan read
  it, and replaces it whole (a temporary file renamed over it).
- The commit manifest drops a path only when the rollback left it as HEAD has
  it: a change kept elsewhere in the file, or made before the batch, keeps it.
  The review ledger's refine attempt withdraws each rejected row's target
  that the attempt did not list when the batch began, and that finding's
  `targeted_by` loses the attempt, so a rejected fix never makes a finding
  read as recurring; a refine attempt of a later critique generation than
  the batch began under loses every rejected row's target. The ledger is
  read before any file is written.
- A batch rejected entirely records the paths that differ from its baseline
  after the rollback: edits no synthesis reviewed. While such a batch has no
  settled pass after it, exit (b) of `refine-cap` is unavailable (Decision 3).
  A batch partly kept records none: its pass's refine-verify reviews the tree
  as it stands. That pass settles only on a refine-verify begun after the
  batch was accepted or its partial rollback done, and listed after the last
  attempt the record held then.
- After the second batch rejected entirely, no further pass opens in the run
  (Decision 6 says it ends the loop on `refine-cap`); slice S8 sets the gate
  from the recorded count.
- For the agent's copy, the agent restores the rejected rows, keeping every
  other edit, and reports it, naming the edits a batch rejected entirely kept.

**Decision 3, exit (b).** It said exit (b) is unavailable when a rollback
kept an edit the evidence never reviewed. It adds how that is known: the
record lists the edits a batch rejected entirely kept, until a later pass
settles.

**§ Left to the implementation.** The item "Where a pending batch, its table
and the owner's row decisions are recorded so that a resume can show them
again" is removed: Decision 1 item 2 and Decision 6 state it now.

**A correction to the note of 2026-12-06.** That note says the record's
version 1 already held what S3 writes, "with no format change". The count of
batches rejected entirely and the `rolled-back` pass state needed none, but
the batch itself is a new field of a pass. The record keeps version 1: a
reader of the S2 release, which refuses a field it does not know, reads a
record holding a batch as unreadable and writes nothing to it, so it fails
closed, and does so for as long as the record keeps that pass, after the
batch is done and the run ended too. No runbook writes a batch before slice S11, by which time both hosts
carry this reader (Decision 7 item 4).

**Known limits.** Recorded here rather than fixed (the owner rule of
2026-10-25):

- An ignored file is not in a tree, so an edit to one is no row's and is
  never reverted.
- The row trees are loose objects nothing references. `git gc` prunes
  unreferenced objects only after two weeks by default; a batch left pending
  longer, after a prune, cannot roll back (the rollback refuses, naming the
  lost object, and the rows are restored by hand).
- A rerun after an interruption between the ledger's write and the record's
  records no target withdrawn, though the first run withdrew them: the ledger
  is right, the record's list is short.
- An edit made while a row is being applied, between two rows' records, is
  that row's: the record cannot tell it from the agent's. So is an edit made
  before a rerun of the last row's record, which takes the tree again.
- The checkout is checked for its branch and commit, not its path: another
  checkout of the same branch at the same commit passes.
- A rollback leaves the review ledger's `tree_after` naming the tree before
  it, so the next critique's scope reader falls back to a full review
  (more review, never less).
- A save from the owner's editor between a write's last check and its rename
  is overwritten: the workflow lock does not hold the owner's editor.
- A batch near its path cap, with long paths, can make the record larger
  than the 256 KiB of frontmatter the resume and entry readers take.
- A ledger that advanced through two or more critique generations while a
  batch was pending keeps a rejected row's target from a generation between
  them: only the batch's own and the latest are withdrawn.
- A process killed between a write and its rename leaves its temporary file
  (`.agentic-rb-<hex>`) in the checkout; for a batch rejected entirely it is
  counted as a kept edit (more review, never less).
- The plan runs several git commands per row and path under the workflow
  lock, so a batch of many rows on the same files rolls back slowly.
- A file whose checkout form is not what git would check out now reads as
  changed, and a rollback that must merge it refuses: a row that changed the
  attributes of another file the batch touched, a working tree with CRLF
  under `core.autocrlf=input`, a lossy clean filter. The refusal comes before
  any write.
- A directory swapped for a symlink by another process between the last
  containment check and the rename, or the unlink, is followed: the checks
  resolve the path again right before each, which narrows the window but
  does not close it.
- A batch rejected entirely that keeps more paths than the record's cap
  records the first ones only.
- The owner staging a rejected edit while the rollback runs, after its
  staged check and before its writes, leaves it staged: the workflow lock
  does not hold the owner's git commands.
- A critique that replaced the review ledger while a batch was pending
  keeps a target a rejected row added under the new ledger.
- No test runs a rollback interrupted after its last write and before its
  record through the recorded plan; the resume of a plan half written is
  tested.
- A rollback refused on neighbouring lines (git's own merge refuses them, as
  `git revert` does) is resolved by hand and reported, not by the rollback.
- A file saved in the same second the batch began, before it (the record
  keeps whole seconds), or an ignored draft resaved, or its permissions
  changed, after the batch began and before a row's tree captured it, is not
  shown older than the batch: with a change to what git ignores outside the
  tree, the rollback may delete it. On a filesystem with no inode change time
  (FAT, exFAT), a file a row copied or moved may read as older, and its
  deletion is refused.
- A move is recognized by its stored bytes: an uncovered draft whose bytes
  equal a file a rejected row deleted reads as that file moved, and the
  rollback may delete it; a directory moved across path-specific
  attributes stores other bytes, and its files are refused as older.
- A by-hand report after the repository lost a tree the batch recorded is not
  checked against the index: a rejected edit left staged stays staged.
- A file whose working-tree bytes changed only in a form git normalizes away
  (line endings under `text eol=lf`) is no change to git, and is not a kept
  edit.
- HEAD moved while a batch is pending (a commit of other work) refuses the
  rollback, a by-hand report included, until HEAD is back at the baseline
  (`git reset --soft` to it).
- A directory a rejected row emptied that the owner replaced with a file
  fails the rollback with git's own error, nothing written.
- A by-hand report that recorded a plan for the writes left, interrupted, is
  finished by running the rollback again without `--restored`.
- `--kept-unreviewed-file` trims the spaces around each path it reads.
- A file name holding U+FFFD itself reads as one that is not UTF-8: the
  owner renames it.

**The Plan-verify review of 2026-12-11.** The Codex review of this slice's
first draft found that a batch rejected entirely restored the tree as it was
shown, erasing an edit made after the last row; that a rollback interrupted
between dependent rows' writes on one line conflicted with its own work on a
rerun; that evidence begun before a partial rollback could settle the pass;
that a staged rejected edit survived a rollback with no write left on its
path; that a retargeted symlink or a file replaced by a directory compared
as equal; that a second `--reject-file` turned a rejection into an
acceptance; and that a pass could open after the second batch rejected
entirely. Each is fixed above, with a test and a mutation case. The rows'
attribution of concurrent edits, the checkout's path and the stale
`tree_after` are the limits listed.

**The first critique of 2026-12-11.** Its review (Codex and a local
reviewer) found that a directory above a path that became a symlink let the
rollback read and write outside the checkout; that a file stored with other
line endings (`core.autocrlf`, an `eol` attribute) read as a shared hunk,
since the working tree's bytes were compared with git's stored form; that a
rewritten file took fixed permissions; that a batch rejected entirely wrote
the files and then could not record a kept path holding a control character,
on every rerun; that a misspelt decision flag recorded an acceptance; that
the plan recorded the captured tree, not the bytes it read, so a save between
them made the resume refuse; that the temporary file's name outgrew a long
file name; and that a rollback run again after its pass settled threw. Each
is fixed above, with a test and a mutation case. The editor's save window,
the record's size, the ledger's generations, a killed process's temporary
file and the plan's cost are the limits listed.

The refine-verify of those fixes (Codex) found the first line-ending fix
wrong at its root: comparing in git's stored form misread a CRLF blob stored
before `core.autocrlf` was set, could lose what a lossy clean filter drops,
and let a row's restored `.gitattributes` change how a later file was read
mid-rollback. The comparison moved to the working tree's form, which fails
closed before any write in each of those cases. It also found execute bits
derived from every read bit (0744 became 0755) and from group bits (git
records 0654 as 100644), and a file git declares binary but holding no NUL
byte merged line by line. Each is fixed, with a test and a mutation case. It
rated the containment race critical by inference; the checks now repeat
right before the rename, and the remaining window, which needs another
process swapping a directory inside the owner's checkout during the
rollback, is a listed limit.

The second critique of 2026-12-11 (Codex and a local reviewer) found that a
rejected row that changed `.gitignore` made an owner's untracked draft read
as the row's own file, which the rollback would delete, and that a row that
changed `.gitattributes` was read under the attributes now; both refuse now.
It found a file restored exactly under an `eol` attribute recorded as a kept
edit, since the kept paths compared git's stored form with the plan's bytes;
they compare as the working tree holds them now. It found a refusal with no
exit: the decision is recorded once, and an edit on the line next to a
rejected row (which git's merge refuses), a merge driver or a shared hunk the
owner had resolved by hand refused on every rerun. A git rollback that
refused now takes the agent's report that the rows were restored by hand.
It found `merge=text` refused and other drivers labelled binary, and a file
name that is not UTF-8 read as absent on every side, which recorded the
rollback done; the first merges, the second is a path the record cannot
hold. Each is fixed, with a test and a mutation case where it is a frequent
path. The owner's staging during the rollback, a ledger replaced while a
batch is pending and the test of a crash after the last write are the limits
listed.

Its refine-verify (Codex) found the by-hand report closing a batch with the
writes the rollback could still prove never made, and waiving a staged
rejected edit; the report now makes those writes and never waives a staged
edit. It found a `.gitignore` that ignores itself, absent from every tree,
still letting a draft read as the row's new file: a file the rollback would
delete is now refused when it is older than the batch, whatever uncovered it
(`.git/info/exclude` included). It found a `.gitattributes` change read
before its refusal, so a smudge filter the row required failed first; the
refusal now comes before any plan. It found a kept path that is not UTF-8,
or a symlink retargeted, dropped from the kept paths and the manifest; both
are kept now.

The third and last critique of 2026-12-11 (Codex and a local reviewer) found
a conflict naming only the row whose undo failed, so a by-hand report could
close the batch with another rejected row's change left in the same file;
each conflict names every rejected row that changed its path now. It found
the old-file guard refusing an ordinary rename, which keeps the file's
modification time; it reads the inode change time now, which a rename and a
copy set. Each is fixed, with a test and a mutation case. Its other findings
(a same-second save, a lost tree with a staged edit, a normalized-only edit,
HEAD moved, a directory replaced by a file, a replayed report, trimmed
spaces) are rare paths, listed as limits.

Its refine-verify (Codex) found a directory a row renamed still refused,
since its files keep their own change times, and a resumed plan's conflict
naming no rows: a file holding the bytes of one a rejected row deleted is a
move now, never an uncovered file, and every conflict names its rows,
resumed or not. A permissions change, and a filesystem with no change time,
are listed with the guard's limits.

The final refine-verify, of the tree as committed, confirmed both and found
the move rule's two edges: a draft holding the bytes of a deleted file, and
a move whose stored bytes differ. Both are rare, listed as limits.

**Implementation.** These are notes on the code, not rules:

- `persona-pipeline/files/scripts/lib/refine-runs.mjs` holds the batch's
  rules: `beginBatch`, `recordRow`, `presentBatch`, `decideBatch`,
  `rollbackSteps` and `finishRollback`, and the record's validator. A pass
  with a batch settles only once it is `accepted` or its partial rollback is
  done. `refine-run-status` shows the open pass's batch (its table, rows,
  decision and next step) and the edits kept unreviewed.
- `lib/refine-rollback.mjs` is the git mechanics: the plan
  (`git merge-file` per path, in memory), the plan's trees (`treeWith`,
  `planTrees`), its resumption (`resumePlan`), the staged check and the
  writes. A captured tree's file is read through `git cat-file --filters`
  (as git checks it out), the plan's trees hold working-tree bytes,
  `keptPaths` compares a kept path in the same form, and
  `git check-attr merge` says whether a path is text-merged; a path whose
  directories are not all real ones inside the checkout is never read or
  written. The record
  holds the plan with `recordRollbackPlan`, and a batch's mark for its
  pass's evidence as `verify_after`.
- `lib/review-scope.mjs` gains `refineTargets` and `withdrawRefineTargets`.
- The state CLI writes the batch with `refine-batch` (`begin`, `row`,
  `present`, `decide`, `rollback`), each naming the open pass, as a `plain`
  lane writer, inert under an autopilot run. The text an agent writes (a
  row, the table, the rows rejected, the edits kept) comes in files, and the
  subcommand refuses a flag it does not take.
- No runbook calls it yet. Slice S11 wires the lifecycle's batch
  confirmation.
