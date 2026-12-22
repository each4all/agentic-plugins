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

## Amendment 2026-12-11 — the Known limits section and its evidence (S4, K-3)

**Why.** Slice S4 of the implementing macro builds the writer of a document's
closing `## Known limits` section (Decision 5 items 1 and 4) and settles the
acceptance pull request's known limit K-3: a limits write after the last
synthesis changes a file the review saw, and ADR-0069's review binding reads
any changed byte as a different change. The ADR left it to the
implementation: "How ADR-0069's review binding treats the limits write after
the last synthesis, so that the record of limits is not read as an
unreviewed change."

**The owner's decisions of 2026-12-11.** The plan put three choices to the
owner, who took the recommendation on each:

- O1, K-3: a read-only evidence check for slice S8's exit (b), with
  ADR-0069 unchanged. Rejected: wiring the carry into ADR-0069's committed
  comparison (ADR-0069 Decisions 3 and 4 are still Proposed, and no document
  persona has a commit surface the comparison runs on: founder and designer
  declare `commit_surface` off), and a fresh binding made at the write (a
  binding no reviewer made vouches for nothing).
- O2, never reusing `K-<n>`: a counter inside the section, which travels
  with the document. Rejected: deriving it from the section, the workflow's
  record and the history (another workflow can issue and remove an id with
  no trace in any of them), and from the section and the record alone (the
  same gap).
- O3, ledger ids: every entry is `K-<n>`; the ledger finding id, with the
  ledger's own id, lives in the record of the write. Rejected: keeping
  ledger ids and refusing a collision, and qualifying each with its
  ledger's id in the section. Ledger finding ids restart with a ledger reset
  and in a later workflow, so the same `G1-F1` could name two limits.

**Decision 5 item 1.** It read:

> The id is the ledger id where the document ledger holds the finding,
> otherwise `K-<n>`, numbered in the section and never reused. The saved
> artifact carries no discovery labels (the existing rule).

It now says every entry's id is `K-<n>`, numbered by a counter the section
carries, so no workflow reuses one in that document; the ledger finding id
with its ledger's id is in the record of the write, and the ledger's
deferral reason (slice S5) cites the `K-<n>` id. It adds that the section
closes the document, that an accepted entry's decision is a resolution of its
gate the workflow records, and that the no-labels rule covers the section's
fields, its label and the entries already there.

**Decision 5 item 4.** It adds the write protocol: recorded before the file
is replaced, acknowledged after, completed from the record after an
interruption once the record proves against the file, and withdrawn in a
third state and beside a concurrent edit of the file's bytes or mode, the
ids it issued kept issued.

**Decision 5 item 5, new.** The K-3 rule: the limits write leaves the review
binding as it is, and exit (b) reads evidence that the run's recorded writes
are the only difference since its last settled pass was reviewed. Items 5
and 6 became 6 and 7; Decision 3 exit (b)'s citation of the later reviews
item follows, and names item 5 for how the limits write is told apart.

**§ Left to the implementation.** The K-3 item is settled and removed.

**ADR-0069 is not amended.** The bytes that count toward its binding do not
change. A commit surface for documents, when one exists, applies the same
carry (Decision 5 item 5).

**The form.** A section reads, with the document's line ending (CRLF kept as
CRLF):

```markdown
## Known limits (an optional label)

<!-- next K-3 -->

- **K-1** (MAJOR) The statement.
  - Why it does not change the verdict: The reason.
  - Revisit when: The condition.
- **K-2** (CRITICAL, accepted) The statement.
  - Effect on the verdict: The effect.
  - Accepted at: critique-cap, owner decision of 2026-12-11T10:00:00Z
  - Revisit when: The condition.
```

Each field is one line, with no control character, comment delimiter or
discovery label. A CRITICAL is a limit only as an accepted entry. The writer
reads and writes the section only in this form: a section in any other form
(a hand edit, entries out of id order included), a CRITICAL entry not
accepted, a heading named Known limits at another level or in other
spacing, as a Setext heading, nested in a list item or a quote, or a second one, anything after
the section, a duplicate id, an id at or above the counter, a bare CR and
mixed line endings are each refused, the document left as it is. A heading
inside a code block is text. A document whose end does not take a closing
section (an unclosed fence that would swallow it) is refused before any
write. The write owns the blank run between the text before the section and
the section, so a document with no final newline or several trailing blank
lines takes the section the same way; the text before is never changed.

**The record.** The workflow's `known_limits` field, a JSON document in a
frontmatter scalar written last among the keys, keeps per path the
high-water mark of the ids issued and the key each entry was written under
(`finding:<id>`, or `ledger:<ledger id>:<finding id>`), and each write as an
operation: its id, the refine run open then, the offset where the text before
the section ends, the sha256 of that text and of the whole file before and
after, and the region (the text from that offset to the end) before and
after. An entry added again under its key updates its id; a key whose entry
was removed gets a new one. An entry written under its own finding id may
be bound later to its ledger finding (an upsert by its `K-<n>` id with the
`ledger:` key), and that binding is kept even when the section's bytes do
not change; a ledger finding is never rebound to another, and two selectors
of one request (a key and an id) never name one entry. Past 32 operations or 96 KiB, the oldest applied
operations are dropped and counted; a pending one and the per-path marks are
never dropped. A record this reader cannot use is never overwritten.

**The evidence.** The refine run named must be the workflow's latest; its
last settled pass's review attempt names the tree it reviewed and when that
review began. The checkout must be the workflow's own, as the writer
requires (the repository that holds the workflow, on its branch). Every path the
reviewed tree and the working tree now differ in is checked: one outside the
artifact scope, added, deleted, of another type or mode, or under a clean
filter is not carried. A changed artifact is carried only when a chain of
the run's applied operations, recorded since the review began and taken
newest first in the record's order, leads from its text now back to the
reviewed blob, each proved byte for byte (the text before the section the same, the
regions the recorded ones, each version a document the writer reads). Each
artifact must also hold exactly the limit set the caller expects. The
outcomes are `carried`, `left` (an unreviewed change), `not-comparable` (a
record, tree or object that cannot be read, a pending operation, a filter)
and `unavailable` (no settled pass, its attempt pruned from the review record
or local-only with no tree, no git), never assumed. A pending operation on
any artifact in scope is `not-comparable` whether or not the file differs.

**The Plan-verify review of 2026-12-11.** The Codex review of this slice's
first plan (eight MAJOR) found the write protocol, the evidence contract and
the id identity missing: a record-then-write guard that refuses the very
state an interruption leaves; an evidence check over paths the caller picks,
which lets an edit in an omitted path through; a proof that strips from the
heading to the end, which ignores a later heading or prose; blob ids alone,
which miss a mode or type change; no file safety beyond the workflow lock;
ledger ids that collide after a ledger reset; and no answer for documents
without git. All were taken in.

**The code review of 2026-12-11.** The Codex review of the implementation
(ten MAJOR, two MINOR) found: a write recorded before the review that could
explain a hand edit restoring its text after it (now only writes since the
review began, in order); another clone on the branch read as the workflow's
checkout (now the writer's checkout rule); a pending write invisible when its
file was still the reviewed one (now checked over the whole scope); a
CRITICAL already in the section, not accepted, kept on a later write (now
refused); a key and an id naming one entry, and an upsert of an id the same
request removes (now refused); a ledger binding lost on a text-identical
write (now kept); an interrupted write completed or acknowledged without its
proof, and one stuck pending after a concurrent edit or a third state (now
proved, and withdrawn); a concurrent mode change overwritten (now an edit);
`## Known   limits` and host-named labels such as `[Claude Code]` missed (now
caught); and two mutation cases whose guards no test exercised (now
covered). Two were not fixed and are listed below: line endings git
normalizes, and the gate resolution's exit.

**Known limits.** Recorded here rather than fixed (the owner rule of
2026-10-25):

- Where git normalizes line endings (`text`, `eol`, `core.autocrlf`), the
  reviewed tree holds the normalized form, so a change of line endings alone
  is invisible to the evidence, as it is to ADR-0069's binding: an edit that
  only converts line endings before a limits write can be carried.
- An accepted entry's decision is checked for a resolution of its gate, not
  for the exit the owner took there: a `critique-cap` resolution that granted
  another round, or a `recurring-finding` one that chose to fix now, records
  the same heading, and a note that copies the heading is read the same way.
  Slice S8 builds the accepting exit and binds the entry to it.
- A write recorded in the same second as the review began counts as made
  after it (both times are whole seconds); such a write is already in the
  reviewed tree, so the chain never needs it.
- A founder deliverable held in a workflow note, not a file, has no writer:
  this slice writes files only.
- A section written by hand in another form is refused, never adopted; the
  owner rewrites it in the form, or removes it.
- The counter is an HTML comment, which the review scope's code reader counts
  as code: a critique scoped after a limits write reads the section's change
  as code and reviews in full. That costs a review, never a missed change.
- The preimage check and the rename are two calls: an edit landing between
  them is overwritten. The window is one system call.
- An interruption between the temporary file's write and the rename leaves
  `.<name>.<operation id>.tmp` beside the document until the operation's
  rerun removes it; meanwhile the evidence reads it as an added file.
- A write made with no refine run open records none and is never carried.
- Operations dropped past the record's bound break the chain: the evidence
  then reads `left`, never a false carry.
- S4 binds the evidence to the run, its last settled pass and that pass's
  attempt; the binding to the `refine-cap` resolution is slice S8's.

**Implementation.** These are notes on the code, not rules:

- `persona-pipeline/files/scripts/lib/known-limits.mjs` is pure: the form
  (`analyzeDocument`, which reads top-level headings through the vendored
  CommonMark parser, and `renderSection`), the request check, the planned
  write (`planWrite`), the proof (`proveOperation`) and the record
  (`decodeKnownLimits`, `encodeKnownLimits`, `recordPending`,
  `recordApplied`, `recordWithdrawn`).
- The state CLI writes with `known-limits-write` (a `plain` lane writer,
  inert under an autopilot run, its request in `--request-file`), reads with
  `known-limits-read`, and checks with `known-limits-evidence`
  (`--expected-file`, exit 0 when carried, 2 otherwise). The document is
  replaced through a temporary file in its directory, its mode kept, after
  the file is found the same as it was read; it must be a regular file inside
  the checkout of the workflow's repository on its branch, reached through no
  symbolic link, outside the state homes, or, with no git, inside the
  workflow's recorded root.
- No runbook calls them yet: slice S8's `refine-cap` clear does, and slice
  S5 cites the ids in the ledger's deferral.

## Amendment 2026-12-12 — the critique of the Known limits write and its evidence (S4)

**Why.** The critique of slice S4's implementation (a Codex review and three
local reviewers, verdict concerns) found five CRITICAL and six MAJOR defects
in the evidence and the writer recorded on 2026-12-11. Each could close a
refine run over an unreviewed change, or leave the writer stuck or the owner's
file and its record out of step. The refine that followed fixed all eleven
and amended Decision 5 items 1, 4 and 5 to state the rules they now follow.

**Decision 5 item 1.** It adds that the resolution an accepted entry cites is
checked for every accepted entry the section holds after a write, not only
the ones the request writes: a hand-written accepted entry with no recorded
resolution blocked no later write before. It adds that a document opening
with a byte-order mark is refused.

**Decision 5 item 4.** The record of 2026-12-11 withdrew a write in a third
state and beside a concurrent edit. It now also withdraws one whose document
can no longer be reached (renamed, removed, unreadable, now behind a symbolic
link): such a write blocked every later write of the workflow, whatever its
document. It withdraws one whose file mode changed since the write was
recorded (the record keeps the mode): the completion would have reset it. It
withdraws one whose acknowledgement the record cannot hold, and the
acknowledgement of a new write is sized before the file is replaced: near the
record's bound the file was replaced with no room to acknowledge it. A
withdrawn write's ids stay issued, as both of the earlier paths now agree
(one of them had lowered the high-water mark), and the key bindings it made
go back to those the record held before it (the record keeps them).

**Decision 5 item 5.** It read "writes of the section recorded since that
review began". It now says:

- *A second after.* Both times are whole seconds, so a write recorded in the
  review's own second may have come before it, and could explain a hand edit
  restoring its text after the review. Such a write is not counted. The
  known limit of 2026-12-11 that read this as harmless is replaced.
- *ADR-0069's manifest.* The comparison read `diff-tree` without
  `--ignore-submodules=none`, so a gitlink under `submodule.<name>.ignore =
  all` moved unseen, and decoded paths as UTF-8 with replacement, so two
  paths that are not UTF-8 could read as one. It now reads the manifest
  ADR-0069 defines: submodules shown, the state homes left out (an expected
  path inside one is refused), a path that is not UTF-8 not comparable.
- *The tree compared.* Each artifact's limit set, and the resolution of each
  accepted entry, was read from the live file after the tree was captured,
  so an edit in between could put a set the tree compared never held. They
  are now read from the captured tree's blob. A file whose bytes are read for
  the chain must hash to that blob, or it is not comparable.
- *Bytes git does not store as they are.* A byte-order mark was dropped when
  a file was decoded for the chain, so one added after a write was carried.
  The decoder now keeps it, and the writer refuses it. `core.filemode` false
  takes each mode from the index, so a mode change since the review would
  not show, and `ident` and a working-tree encoding store other bytes than
  the file holds: each is not comparable, as a clean filter was.
- *Accepted entries.* One in a scope path that the workflow records no
  resolution of leaves the evidence.

**Smaller fixes.** The section heading's name is matched whole (`## Known
limits of pricing` is another heading). A field holding a line or paragraph
separator, a C1 control, a byte-order mark or a lone surrogate is refused,
and a ledger binding whose ids are not strings. The blank run the write owns
is found in linear time. The state-home and `.git` segments are compared
case-folded, as a case-insensitive file system resolves them. A withdrawal
removes the temporary file its interrupted write left, when the directory is
reached through no symbolic link.

**The refine-verify of 2026-12-12.** The Codex verification of this refine
found C1-F1 to C1-F7 resolved, and three CRITICAL and four MAJOR gaps in the
rest, each reproduced; the refine's second pass fixed them:

- A configuration in the environment (`GIT_CONFIG_COUNT` setting
  `core.filemode` false) held for the capture, which keeps it, and not for
  the evidence's own read, which drops every `GIT_*` variable: a mode change
  was carried. An environment that sets a git configuration or attributes
  (`GIT_CONFIG*`, `GIT_ATTR*`) now makes the evidence not comparable.
- `check-attr` prints `filter=unset`, a filter named "unset", as it prints
  `-filter`, and the check read `unset` as no filter. Every value but
  `unspecified` now counts.
- An attribute on a path outside the scope (`ident` on `notes.md`) hid an
  edit that left its stored blob as it was, so the path never showed as
  changed and was never checked. The attributes are now checked on every
  path of the captured tree.
- The acknowledgement was sized at the revision the frontmatter held, and
  the two writes before it can add a digit: it is now sized at the revision
  it is written at.
- A write already in the file was withdrawn when its acknowledgement did not
  fit, letting go of the keys of entries the section held, so a retry gave
  the same finding a second id. It now stays pending until the record has
  room, and is never withdrawn.
- An interrupted write was made after its accepted entry's resolution note
  was removed, and the same request again was answered as done. Both now
  check the resolution.
- A mode changed after a write was already in the file is not withdrawn:
  the withdrawal exists so that a completion overwrites nothing, and none is
  left to make. Decision 5 item 4 now says so.
- A label whose entity or backslash escape decodes to a parenthesis made a
  section read as another heading; such a label is refused, and the heading
  name is matched whatever its label holds.

The record format gained two fields an operation must carry (`mode`,
`prior_keys`) at the same version 1: no release has written the record, so
no workflow holds one without them.

**The third verification of 2026-12-12.** A second Codex verification ended
early on a provider content flag, with no findings; a third, worded as a
plain code review, found three CRITICAL and three MAJOR gaps of the same
classes, each fixed in the refine's third pass:

- A filter driver named "unspecified" is printed as no filter: a configured
  one makes the evidence not comparable.
- With `core.symlinks` false a link is captured from the index, so a link
  replaced by a file holding its target kept the tree: not comparable when
  either tree holds a link.
- An attribute rule removed between the capture and the attribute check was
  never seen: the attributes are now read before the capture too, over the
  reviewed tree's paths.
- The acknowledgement's preflight did not model a handoff stamp a workflow
  write can add, nor a revision that cannot move on: it now keeps 1 KiB of
  room below the bound and refuses a revision with no room to move.
- A write already in a file that could not be read for now was withdrawn, so
  a retry gave its entry a second id: it now stays pending.
- A heading whose label is left open read as another heading, so a write
  added a second section: it is now this heading, refused by its form.

**Known limits.** Recorded here rather than fixed (the owner rule of
2026-10-25), in addition to those of 2026-12-11 that still hold (line
endings git normalizes, the gate resolution's exit, a deliverable in a note,
a hand-written section, the counter read as code, a write with no run, the
dropped operations, the S8 binding):

- The preimage check and the rename are still two calls: an edit landing in
  that instant is overwritten. The rename also replaces the file's inode, so
  a hard link to the document keeps the old text.
- The masking attributes are read from the attribute files as they stand,
  once before and once after the capture; a rule added and removed again
  between the two reads goes unseen. A change to a tracked `.gitattributes`
  is itself a changed path, and leaves the evidence.
- The preflight keeps 1 KiB of room for what a workflow write adds beside
  the record rather than modelling it byte for byte.
- `core.ignorecase` and other settings under which git reads the working
  tree differently are not checked: on a case-insensitive file system a
  rename that changes only case is read as git reads it.
- A gitlink is compared by the commit it names, as ADR-0069 compares it; a
  submodule's own working tree is not read.
- An explicit `-ident`, `-filter` or `-working-tree-encoding` also makes the
  evidence not comparable: git prints `-filter` as it prints `filter=unset`.
- The attributes are checked once over every path of the tree, which costs
  one `check-attr` over the whole listing on a large repository.
- A mode change git does not record (0644 to 0600) is no change to git, nor
  to the evidence.

**Implementation.** These are notes on the code, not rules:

- `lib/known-limits.mjs`: each operation records `mode` and `prior_keys`;
  `recordWithdrawn` restores the keys and keeps the high-water mark.
- `state.mjs`: the evidence reads `manifestBetween` from
  `lib/change-identity.mjs`, the captured blob through `ls-tree` and
  `cat-file`, and `check-attr` for `filter`, `ident` and
  `working-tree-encoding`; the writer's replay withdraws on any target or
  read error, a mode change and an acknowledgement that does not fit.
- The mutation spec `scripts/mutation-specs/known-limits.mjs` gains a case
  for each new guard.

**The second critique of 2026-12-12.** A second critique of the slice (three
local reviewers; two Codex runs ended on a provider content flag) found two
CRITICAL and five MAJOR gaps, each reproduced, and the refine that followed
fixed them:

- The tree now was the capture, which copies the live index and trusts its
  stat data: with `core.trustctime` false or `core.checkStat` minimal, an
  edit of the same size whose mtime was put back kept the old blob, and was
  carried. The evidence now hashes every file again, from an index read from
  the captured tree, which carries no stat data (`rehashWorkingTree` in
  `lib/peer-snapshot.mjs`; the capture the review binding and peer
  snapshots share is left as it is).
- Under `core.ignoreCase`, `add -A` folded a new file named as a tracked one
  but for case into it, and the evidence never saw the file. Forcing
  `core.ignoreCase` false for the rehash (the first pass) also changed which
  paths an ignore rule excludes, so an ignored `Scratch/` under `/scratch/`
  read as an unreviewed addition. The tree is now hashed with the setting
  and, under `core.ignoreCase`, again without it; two trees that differ are
  not comparable. The known limit above that read `core.ignorecase` as
  unchecked is replaced: such a checkout is either carried on equal trees
  or not comparable, never carried over a folded file.
- The checkout rule took any checkout of the repository on the workflow's
  branch, so a worktree forced onto it (`git worktree add --force`) was read
  and written as the workflow's own. It must now be the root the workflow
  records.
- No test read a file back other than the captured tree holds, the guard
  that keeps a capture's unreviewed edit from being proved through the
  file's later text: one does now.
- An interrupted write whose section closed the file under an edit made
  above it since was in a third state and withdrawn, letting go of the keys
  of the entries the section held. It is now acknowledged (`written`).
- A replay withdrew a write whose document's directory could not be read for
  now (its permissions), as if the file were gone: the error now carries its
  code, and the write stays pending. A replacement the file did not take (a
  directory that refuses the temporary file) left the write pending, holding
  back every later write; the file is as it was, so it is now withdrawn.
- Rules in force stood only in this history: the form's refusals, the
  record's bounds, the target's boundary and the latest-run rule. Decision 5
  items 1, 4 and 5 now state them, and the History list names this
  amendment.

Smaller fixes: the acknowledgement of a write already in the file keeps no
preflight room; past the frontmatter's bound the oldest applied operations
are dropped before a write is refused; a git environment variable named in
another case counts, as git on Windows reads it; the walk back names a
write recorded before the review only when it was. A record edited by hand,
its region and that region's hash in agreement, is now tested, and the
mutation case W6 kills.

**Known limits.** In addition to those above:

- A guard is left untested where no test can reach it without a seam the
  code lacks: the attributes read after the capture (a rule added in the
  instant between the first read and the capture), and the operation-state
  filter of the walk back (only applied operations remain once a pending one
  stops it). Reasons the evidence gives on rare paths (`index-flags`,
  `type-changed`, `not-text`, `operation-unproved`, `scope-path-missing`,
  `evidence-attempt-undated`, `no-settled-pass`, `run-not-latest`) and the
  writer's bound refusals (`record-full`, `section-full`, `ids-exhausted`)
  are not each asserted by name.
- Two workflows writing one document can both take the counter's next id
  in the instant between the check and the rename.

**The refine-verify of the second critique, 2026-12-12.** The Codex
verification of the first pass found the rest resolved and four gaps, each
reproduced, which the second pass fixed:

- The written state compared the region with the blank run before the
  section, so an interrupted write whose separator alone was edited since was
  withdrawn: the section is now compared without it.
- The record's own bounds (32 operations, 96 KiB) could drop the very write
  an acknowledgement recorded, leaving its section with no record of it: the
  write acknowledged is now kept as a pending one is, and an acknowledgement
  that does not fit leaves it pending.
- The case-strict rehash, as above.
- A failure while the temporary file was written (a full disk, a size limit)
  left it beside the document: it is now removed on any failure after it is
  made.
- A git directory inside the checkout under another name
  (`--separate-git-dir`) passed the target's `.git` segment check: git's own
  directories are now refused wherever they lie.
- The lone-surrogate and string-only ledger-id refusals stood only in this
  history: Decision 5 item 1 now states them.

The second pass added a test and a mutation case for each.

**The second pass's verification, 2026-12-12.** The Codex verification of
the second pass found V2, V3 and V6 resolved and four residual gaps. Three
were fixed after it, unverified by a peer until the next critique:

- A blank line before the section made CRLF in an LF document mixes the
  line endings, so the writer no longer reads the text and the replay
  withdrew the write: a text that ends in the section the write made, at the
  start of a line after blank lines only, is now acknowledged as written
  (the new request is then refused on its line endings).
- The case-strict hash ran only when `core.ignoreCase` read as true, so a
  failed read of the setting skipped it: both hashes are now made whatever
  the setting.
- git's directory names were trimmed, so one ending in a space was compared
  under another name: only the line end is cut now. A checkout whose git
  directory's name ends in a space is refused before the writer runs (the
  state root's worktree listing cannot read its identity), so no test
  reaches this guard.

**Known limits** (in addition to those above):

- A temporary file a failed write made stays when its removal fails too (its
  directory made read-only in between); the withdrawn write no longer names
  it.
- An edit between the two hashes of the working tree reads as
  `core-ignorecase-differs`: not comparable, never carried.

## Amendment 2026-12-12 — the third critique of the Known limits write (S4)

**Why.** The third critique of slice S4 found two MAJOR defects and ten
MINOR ones. The Codex review failed (the provider's content filter) and was
settled `failed`; the critique was local only. One MAJOR recurred from the
second critique's class (C2-F5: a withdrawal letting go of the keys a write
in the file still uses). The owner ruled to fix it in this refine, with
every MINOR and the suggestions, and amended Decision 5 items 1 and 4.

**Decision 5 item 1.** A heading named Known limits in a near form was read
as another heading, so a write appended a second section beside it. That
covered a Setext heading over two lines (its line break was dropped from
the name), a section number before the name (`7. Known limits`), a colon or
full stop after it, and a zero-width space, joiner or soft hyphen inside it.
Each is now this heading in another form, and refused. Words before the name
(`Our known limits`) still make another heading. Two rules stood only in
this history: the blank run the write owns (from the first line break of the
run that ended the document) and the size bounds (1000 characters a field,
80 a label, 200 entries and 16384 characters a section, 400 keys per path).
The item now states both.

**Decision 5 item 4.** Suppose a write is interrupted after the file was
replaced, and the section is then edited by hand or the whole file's line
endings are converted. The write is then in a third state and withdrawn. The
withdrawal put the keys back as the write found them, so a retry of the same
finding issued a new id beside the entry already in the file: two entries
for one finding. The withdrawal now reads the text the file holds, and keeps
each binding the write made whose entry line (id, severity, statement) the
file holds exactly as the write made it, and only once. A write withdrawn
without the file's text (its document unreachable, a write not yet in the
file) lets go of every binding, as before.

**Other fixes.**

- The size check made before the file is replaced measured the frontmatter
  without the line end after its closing `---`. It also missed the handoff
  generation that the assembly stamps, which can gain a digit. Both are now
  counted, as the frontmatter bound counts them.
- The key-mismatch refusal of an update by id was untested, and so was the
  proof's check that the section stands at the recorded cut: each now has a
  test and a mutation case.
- A finding key whose entry a ledger key was later bound to was refused on a
  rerun of the first request: a key the record binds to the entry now still
  names it.
- git's own directories were matched case-sensitively, while the target's
  segments are case-folded: a separate git dir reached under another case
  passed. Both sides are now case-folded.
- A checkout moved since the workflow was made refused every write, and the
  message gave no way out: it now says to write from the recorded path again,
  where a pending write is completed.
- The refusal of something after the section is asserted by its reason,
  `not-closing`; the shape check that names it is kept, with a comment, as
  defence in depth under the render check.
- The section's own size bound has a test.
- The evidence's list of not-comparable causes now names `core.symlinks` and
  `core-ignorecase-differs`.

**Known limits** (in addition to those above):

- A checkout moved after a write was recorded and left pending refuses
  every later write until it is back at the recorded path.
- On a case-insensitive file system, a file on disk named as its index
  entry but for case (a rename outside git) keeps the evidence not
  comparable until the names agree again (rename it, or `git mv` the entry).
- The evidence hashes every file of the working tree twice (with the
  checkout's `core.ignoreCase` and with case kept): its cost grows with the
  repository, and nothing bounds it.
- The attribute-name and count guards of the masking check, the symbolic
  link scan's unreadable-tree branch and `blob-unhashable` have no test or
  mutation case: no test reaches them without a seam the code lacks.

**The refine-verify of the third critique, 2026-12-12.** The Codex
verification found issues 1 to 12 addressed, killed each new mutation case
at its intended assertion, and reproduced four gaps, which were fixed:

- The first fix kept a fresh id's binding on the id alone. A document whose
  K-1 had become another finding's entry (a replaced file), or one holding a
  copy of the line in a fenced example, kept the binding, and a retry
  overwrote the other finding. The binding is now kept only where the file
  holds the entry line exactly as the write made it, once.
- A new key bound by an update of an id already there (`new: false`) was
  let go, so a retry under that key added a second entry. Such a binding is
  now kept on the same evidence.
- `Known limits: (memory) and performance` was refused as the section in
  another form, blocking every write: a colon or full stop now counts only
  where it ends the name. `1) Known limits` and a direction mark inside the
  name were read as other headings: the number may close with `)`, and every
  Unicode format character is removed before the name is matched.
- The case-folded git-directory match refused a deliverable in `META` beside
  a separate git dir `meta` on a file system that keeps case: a match but
  for case now counts only where the directory so reached is git's own
  (same device and inode), and one that cannot be compared is refused.

Each has a test and a mutation case. The acknowledgement bound test now
starts from a handoff left stale at generation 9, so the digit its stamp
adds is measured.

**Known limits** (in addition to those above):

- A hand edit of the entry's own line (its severity or statement) after an
  interrupted write lets go of the binding, and a retry of that finding adds
  a second entry: the file no longer shows that the write made the entry.
- On a case-insensitive file system, no test reaches the identity check of a
  git directory matched but for case (the suite runs on a case-sensitive
  one).

## Amendment 2026-12-12 — the fourth critique of the Known limits write (S4)

**Why.** The fourth critique of slice S4 (a Codex review and two local
reviewers) found four MAJOR defects and seven MINOR ones. Two MAJOR recurred
from the class the second and third critiques fixed (the evidence a
withdrawal keeps a key binding on): the owner ruled at the
`recurring-finding` gate to fix them now, with whole-entry evidence read
from the closing section only, and amended Decision 5 items 1 and 4.

**Decision 5 item 4.** The withdrawal looked for the entry's first line in
the whole document, so it was wrong in both directions:

- A fenced example of the entry line above the real section counted as a
  second line for the id: the binding was let go, and a retry added K-2
  beside K-1.
- An accepted entry under the same id, with the same severity and
  statement but another effect or owner decision, matched on its first
  line: the binding was kept, and a retry overwrote that decision.

The withdrawal now reads the file's closing section (the section this module
reads, or, where a hand edit took it out of that form, the text from its one
top-level heading on), and compares each entry whole, every line of it, with
the entry as the write rendered it. A hand edit of any line of the entry now
lets the binding go, where before only its first line did: the known limit
the third critique recorded, widened to the entry's other lines.

The item said every withdrawal keeps such a binding. Only the withdrawal of
a file that is neither version and does not close on the section reads the
file; the others (a document that cannot be reached, a mode changed, an
accepted entry whose resolution is gone, a replacement the file did not
take, an acknowledgement that cannot be held) let go of every binding. The
item now says so.

git's own directory was matched by spelling, case-folded with JavaScript's
`toLowerCase`, and only a match so found was checked by identity. On a file
system that ignores Unicode normalization, a path to the git directory
spelled in another normalization passed; a fold that changes a string's
length (`İ`) cut the prefix mid-name, so a legitimate file was refused. The
check now compares each directory on the target's path with git's
directories by device and inode, with no folding. A directory on the path
that cannot be compared is taken for git's, and so is a git directory that
cannot be read for now; one that does not exist holds nothing.

**Decision 5 item 1.** The heading's name was misread both ways:

- These were read as other headings, so a second section was appended
  beside them:
  - section numbers: Roman ones (`II.`, `IV.`), `(1)`, `§7`, `7 -`, `7:`, a
    full-width digit, four digits (`1000.`) and `1.a`;
  - a run of punctuation after the name (`...`, `…`, `!`);
  - the words hyphenated or joined (`Known-limits`, or a zero-width space
    with no space beside it);
  - a combining grapheme joiner or a variation selector inside the name.
- These were refused as the section in another form, blocking every write:
  `3 known limits`, `10 Known limits`, `A known limits`,
  `Known limits (memory) and performance` and
  `7. Known limits (prototype) and next steps`.

A section number is now one only when it is marked as one: punctuation after
it, a dotted form, parentheses or a section sign. A bare number or letter is
a word of another heading. A label in parentheses names this heading only
when it closes at the end of the name, or is left open. The name is matched
after compatibility normalization (NFKC), with every format and other
default-ignorable character removed.

The item now states that the 16384-character bound holds for both regions a
write records (from where the document's text ends to its end, before and
after the write), the blank run before the section included. A document that
ends in a longer blank run is refused `section-full`.

**Other fixes.**

- Mutation F11 was killed only by its message: its test's request was also
  refused by the later key check. A test now takes the natural path where
  F11 is the only guard. A ledger key is bound to K-1; then an update of
  K-2, written under a finding key, is made under that ledger key.
- An update by id with no key, interrupted and then withdrawn, has a test:
  the record gains no key named `null`.
- The identity check of git's directory is tested through a stat seam
  (`knownLimitsInGitDir`) in both branches. The third critique's history
  said no test reaches it on a case-sensitive file system; that is no longer
  so.
- A test asserts that the trailing blanks of the document's last line of
  text are kept, as item 1 states.

Each fix has a test, and each guard a mutation case (F23 to F29, W32, W33;
F9, F13, F20 to F22, W23 and W31 re-anchored).

**Known limits** (in addition to those above):

- A concurrent edit that writes exactly the planned entry while a
  rename-conflict or replay withdrawal runs lets go of the binding, and a
  retry adds a second entry: those withdrawals read no file.
- A hand edit of any line of the entry after an interrupted write lets go of
  the binding, and a retry of that finding adds a second entry.

**The refine-verify of the fourth critique, 2026-12-12.** The Codex
verification failed on the provider's content filter, the fourth such stop in
this workflow, and was settled `failed`. An independent local verifier,
reproducing in a scratch copy, found the four MAJOR and the heading fixes
resolved, and these gaps, each fixed after it:

- The new name pattern backtracked quadratically: a blank run before the
  end was matched by two patterns in turn. The text is trimmed before the
  match, so the pattern now ends on no blank run of its own; measured at 1 ms
  for a 256 000-character heading.
- Punctuation and symbols other than `:`, `.`, `!` and `?` after the name
  (`;`, a dash, `*`, `。`) and section numbers with a letter or five digits
  (`7a.`, `12345.`) read as other headings: any punctuation or symbol now
  ends the name, and a number may have up to six digits and a letter.
- Words made of Roman-numeral letters (`Mild:`, `mix.`) were read as section
  numbers, and refused: a Roman numeral must now be a well-formed one.
- A line of spaces after the last entry was read as a line of it, so a
  withdrawal let go of a binding whose entry was unchanged: a line of the
  entry is one that starts with two spaces and then text.
- The fallback that reads a section out of the writer's form was not shown
  to scope the entries to the section: a test now puts a fenced copy above
  such a section.

Each has a test, and a mutation case (F30 to F32; F21, F22, F24 to F26 and
F28 re-anchored).

**Known limits** (in addition to those above):

- The vendored CommonMark parser itself takes quadratic time on a line with
  a long run of spaces (about 0.4 s at 16 000 characters), for any document
  the writer reads; the name match no longer adds to it.
- `Known limits (a) and (b)` is read as this heading with a label that
  closes at the end, and refused; `MIX. Known limits` is a Roman numeral.
- A worktree made inside a bare repository's directory has every path under
  git's directory, and every write there is refused.


## Amendment 2026-12-12 — the fifth critique of the Known limits write (S4)

**Why.** The fifth critique of slice S4 (a Codex review and two local
reviewers) found two MAJOR defects, both introduced by the fourth refine,
eight MINOR ones and a suggestion. The refine fixed them all; the third
finding is of the withdrawal-evidence class, fixed under the owner's ruling
of the fourth round (whole-entry evidence read from the closing section
only).

**Decision 5 item 1.** The name pattern read one character two ways: a
numeral letter (`i`, `v`, `x`) also as a letter, a Roman numeral that could
be empty, and a `)` after the label's closing parenthesis both as the tail
and as the closing. A dotted chain of numeral letters took exponential time
(3.6 s at 29 segments), and a run of `)` quadratic time, while the writer
held the workflow lock. Each alternative now reads a character one way only:
a Roman numeral is never empty, the letter branch excludes the numeral
letters, and the tail after the closing parenthesis holds no `)`. A
2000-segment chain now takes 1 ms, a 64 000-character run of `)` 4 ms.

The heading's other forms were misread:

- These were read as other headings, so a second section was appended:
  a run of symbols before the name (`⚠️`, `🚧`), spaces inside the
  parentheses (`( 7 )`) or before a colon (`7 :`), and a dash after a
  section sign (`§7 —`).
- These were refused as the section in another form, blocking every write:
  acronyms that are Roman numerals (`CLI:`, `CD.`, `DC:`, `MIX.`), numerals
  past XXXIX (`XL.`), and digits with a letter before a colon or a dash
  (`3D:`).

A Roman numeral is now one up to XXXIX (the letters `i`, `v`, `x`), digits
with a letter are a section number only before `.` or `)` or in a dotted
form, and a run of symbols may precede the name.

**Decision 5 item 4.**

- A pending write whose replay hit a stat error other than a missing file
  (a directory on its path that cannot be read for now) was withdrawn: the
  check of git's directory took such a directory for git's, and the replay
  read that as a refusal. A retry then added K-2 beside K-1. The check now
  throws the error, with its code, and the replay keeps the write pending, as
  the item says for a file that cannot be read for now. A new write is
  refused.
- Device and inode were compared as JavaScript numbers, so two inodes above
  2^53 could compare equal, and a file system that reports inode 0 matched
  every directory and refused every write. They are now read as exact
  integers (`bigint`), and an inode of 0 is no identity: such a git
  directory is compared by spelling only.
- Out of the writer's form, the closing section ran to the end of the file,
  so a fenced copy of an entry in a later section counted as evidence. It now
  ends at the next top-level heading of its level or above.
- An entry's lines were those indented two spaces after its first line, so a
  four-space or lazy continuation, a nested item after a blank line and a
  second entry for the id with a leading space were not part of it. An entry
  is now the list item a CommonMark reader takes for it, every line of it.
- A byte-order mark put before a document that opens on the section hid the
  heading, and an unchanged entry's binding was let go. The fallback sets the
  mark aside.
- When the document's heading took the section out of form, `pendingState`
  acknowledged a write whose section sat only inside a fence left open. The
  written state now needs the section's first line to start a top-level
  heading in the parse.
- The item said every other withdrawal reads no file. A replay reads the
  document to judge it (its mode, the accepted entries' resolutions); only
  the withdrawal of a file that is neither version reads the entries. The
  item now says so.

**Other fixes.**

- The fourth round's history said each guard had a mutation case: the
  update-by-id case without a key and the trailing-blanks case have none,
  as tests of behavior no guard of their own holds.
- F23's `why` named an ellipsis, which `\p{P}` matches without
  normalization; it names a full-width section number now.
- F11's kill is attributed to its own test: the ledger-key case is a test
  of its own, and F11 names it in `killed_by`.
- Tests reach the ancestor walk past the direct parent, the one-heading rule
  of the fallback (`named.length !== 1`), the section's end, the mark, the
  open fence, exact inodes and inode 0.

The linear time of the name match is tested in a large-tier file of its own
(`tests/persona-pipeline/test-known-limits-name-time.mjs`): each case runs in
a child process with a 60-second bound, since a match that backtracks holds
its thread and no timer in it fires.

Each fix has a test, and each guard a mutation case (F33 to F42, W34 to W36;
F21 to F25, F28, F30 to F32, W26, W32 and W33 re-anchored; F11 attributed).

**Known limits** (in addition to those above):

- A section number before `;` or `,`, or in brackets (`7;`, `7,`, `[7]`),
  digits with a letter before a colon or a dash (`3D:`, `7a -`), a section
  number before a symbol (`1. ⚠️ Known limits`) and a bullet or a bare
  section sign (`• Known limits`, `§ Known limits`) make other headings, so
  a section is written after a heading so named; an abbreviation that reads
  as a dotted section number (`N.B.`, `e.g.`) names this heading in another
  form, and the write is refused.
- A file system that reports inode 0 compares git's directory by spelling
  only, so a path into it spelled another way is let through there.

**The refine-verify of the fifth critique, 2026-12-12.** The Codex
verification (verdict concerns) and an independent local verifier found
C5-F1, F2, F3, F7, F9 and F10 resolved, and F4, F5 and F6 partly so, with
these gaps, each fixed after it:

- An entry's id was read from its first line with one space after a `-`,
  `*` or `+` marker, so a second entry for the id written `-  **K-1**` or
  `1. **K-1**` was no entry: the withdrawal kept a binding, and a retry
  overwrote one of the two. The id is now the bold `K-<n>` the parsed list
  item opens on, however its marker is spaced or numbered.
- A write already in the file whose text above the section was edited into
  a form the writer no longer reads by a bare CR before the section, or by a
  byte-order mark put before a document that opens on it, was withdrawn.
  The item says such a write is acknowledged: the check now sets the mark
  aside and takes a CR as a line's end.
- That check found the start of a line with a pattern that retried a blank
  run from each of its line breaks: quadratic time, about 4 s at 32 768
  blank lines, under the lock. It predates this slice. The pattern held
  exactly when the text is empty or ends in a line break (checked over every
  string of up to seven characters from the relevant alphabet), so that is
  now the check, in linear time.
- `A.2a — Known limits`, a dotted section number ending in a dash, read as
  another heading after the fifth refine (a regression of it): a dotted form
  may now end in a colon or a dash. `ℹ️ Known limits` and `™ Known limits`
  read as other headings, the normalization turning the pictograph into
  letters: a run of symbols and pictographs is set aside before it.

Each has a test, and a mutation case (F43 to F47; F13, F23, F28, F31 and W26
re-anchored). The timing of the replay check is a case of the large-tier
file.

A second Codex verification (verdict concerns) confirmed those fixes and
found more, each fixed or recorded:

- An escaped id (`**K\-1**`, `**K&#45;1**`) renders as `K-1`, but the
  parser splits it into several text nodes, so a second entry so written was
  no entry: the id is now the text of every node in the bold, joined.
- A zero-width character before a pictograph kept the pictograph from being
  set aside, and the normalization turned it into a letter: what a reader
  does not see is now removed before the prefix is set aside. The pattern's
  own run of symbols before the name, which that step made redundant (its
  mutation survived), is removed.
- The item said the replay check of an edit above the section is judged in
  linear time. Finding the start of the section's line is; the CommonMark
  parse that confirms its heading takes the parser's own time, quadratic on a
  long run of spaces, as every read of the document does (the fourth
  critique's known limit). The item now says so.

Each fix has a test and a mutation case (F48; F13, F23, F37 and F47 re-aimed
at the strips as they now are).

**Known limits** (in addition to those above):

- A top-level list item in the section that opens on a bold id
  (`- **K-1** is mentioned in this note.`) is read as an entry, so a
  withdrawal lets go of the binding, and a retry adds a second entry.
- A symbol that the normalization turns into letters, set aside before it,
  no longer counts as those letters: `Ⓐ Known limits` and `㎏ Known limits`
  name this heading in another form and are refused, where `A Known limits`
  is another heading.

A third Codex verification (verdict concerns) confirmed those fixes and
found two rare, hand-made cases, each fixed:

- An id formatted inside the bold (`**_K-1_**`, `**[K-1](#k-1)**`) renders
  as `K-1` but held an emphasis or a link node, so a second entry so written
  was no entry. The id is now the rendered text of the bold: the text and
  code nodes inside it, joined.
- Setting a symbol run aside before the normalization turned `Ⓐ. Known
  limits`, which the normalization reads as a section number, into another
  heading. The name is now this heading's when it matches with the run set
  aside or with it in place.

Each has a test and a mutation case (F49, F50; F13, F23, F47 and F48
re-anchored).


## Amendment 2026-12-12 — the sixth critique of the Known limits write (S4)

**Why.** The sixth critique of slice S4 (a Codex review and two local
reviewers) confirmed every fifth-round finding resolved at its root: the name
match is linear on every adversarial shape tried (to 256 000 characters), and
a withdrawal keeps an untouched entry's binding across tight and loose
lists, trailing blank lines, a later section, CRLF and no final newline. It
found one MAJOR defect (the Codex reviewer's reading; a local reviewer rated
it MINOR, on a rare path), three MINOR ones and wording. The refine fixed the
MAJOR, the cheap MINORs and the wording, and records the rest as known
limits under the owner's frequent-vs-rare rule of 2026-10-25.

**Decision 5 item 1.**

- A decorated heading was read as another heading, so a second section was
  appended: `⚠️ — Known limits` (a dash after the pictograph), `1️⃣ Known
  limits` (a keycap: a digit and the enclosing mark U+20E3, which is no
  symbol) and `Known limits ℹ️` (the normalization turned the trailing `ℹ`
  into a letter before the suffix was matched). The run before the name now
  takes keycaps and the marks after each symbol, and a dash or a colon after
  the run; a run of symbols after the name is set aside before the
  normalization too, by walking back from the end of the text (a pattern
  anchored at the end would retry a long run from each of its characters).
- The normalization ran twice on the same text when the first match failed,
  and it is the platform's, quadratic on a long run of combining marks (874
  ms at 16 000 pairs). It now runs once on each part of the name (437 ms
  there); the item's linear-time statement now sets it aside, as item 4 does
  the CommonMark parse.
- The item said digits with a letter are a section number "only before `.`
  or `)`"; they are one after a section sign and in parentheses too, and only
  a colon or a dash alone after them makes another heading. The item now says
  so.

**Decision 5 item 4.**

- The id of an entry was read only from a bold that opens the item's
  paragraph, so a second entry whose bold sits alone in an emphasis or a link
  (`***K-1***`, `[**K-1**](#k-1)`) was no entry, and a withdrawal kept a
  binding while two entries held the id. Such a wrapper is now looked
  through. A bold broken over two lines (`**K-\n1**`) renders `K- 1` and was
  read as `K-1`; a line break inside the bold now makes no id.
- An id in code inside the bold (`**`K-1`**`) was read, as the item says, but
  no test held it; it now has a test and a mutation case.
- A directory gone from the path of the document during a replay (a race)
  is a document that can no longer be reached, and withdraws; the item now
  says so beside the directories that cannot be compared for now.

Tests and mutation cases: the decorated headings, the wrappers, the code id
and the broken bold in `test-known-limits.mjs`; two symbol runs in the
large-tier timing file; F51–F57 new, F23, F37, F47 and F49 re-anchored, W33
re-aimed at the mutation its reason describes (`continue`). The lookbehind
that keeps a Roman numeral from matching empty has no case: removing it is an
equivalent mutation (an empty numeral stands only before `i`, `v` or `x`,
where nothing that follows can match), as the code comment now says. The
checks of git's directories by identity moved to a test of their own name.

**Known limits** (in addition to those above):

- A second entry whose id is otherwise wrapped or extended is no entry, so a
  withdrawal keeps the binding while two entries hold the id: an inline HTML
  bold (`<strong>K-1</strong>`), text inside the bold after the id (`**K-1:**`,
  `**K-1 (MAJOR)**`), text before the bold (`*Note* **K-1**`), and a
  reference link whose definition lies outside the section (the section is
  parsed alone). Each needs a hand-made second entry after an interrupted
  write.
- `XLII. Known limits` and other numerals past XXXIX read as another heading
  (the bound item 1 states).
- No test drives a replay to the git-directory identity check with an error
  other than a missing file; the check's own tests show it throws with its
  code, and the replay's branch for such a code is the one the unreadable
  document's test drives.
- Two halves fail only in the safe direction and have no test: the fallback
  section ends at a heading of its level "or above", and the paragraph must
  open on the bold.

A Codex verification of the refine (verdict concerns) confirmed the fixes,
the walk's linear time and its handling of supplementary characters, marks
and keycaps, and that the natural headings keep their reading. It found:

- `Known limits ℹ️:` (punctuation after the symbol) still read as another
  heading: the walk stopped at the colon and the normalization turned the
  symbol into a letter. The run after the name now takes punctuation too,
  but for a parenthesis, which closes or opens a label; the name's own
  pattern takes any run of punctuation and symbols after it, so setting one
  aside changes no other outcome. A test and a mutation case (F59).
- The broken-bold case tested a soft break only; a hard break (a backslash
  at the end of the line) now has its own test and mutation case (F58).
- Recorded as known limits, both rare: a prose item that opens on a linked
  bold id (`- [**K-1**](#k-1) is discussed above.`) is read as an entry,
  like the prose item already recorded, so a withdrawal lets go of the
  binding and a retry adds K-2; and a heading whose last letter is a symbol
  the normalization turns into one (`Known limitⓢ`) is now read as another
  heading, where it was refused.

## Observation 2026-12-13 — the Known limits counter and the review ledger (S4b)

**Why.** The amendment of 2026-12-11 listed this known limit: "The counter
is an HTML comment, which the review scope's code reader counts as code: a
critique scoped after a limits write reads the section's change as code and
reviews in full. That costs a review, never a missed change." It understated
the effect. The classifier compares the whole change since the workflow's
baseline, so every critique after the first limits write found
`code-changed`, recorded nothing and moved the review ledger aside: the
ledger-bound finding behind each limit was lost, and the ledger deferral of
slice S5 could never be read. The Plan-verify review of S5 reproduced it in
all three personas, and the macro added slice S4b to fix it before S5.

**What changed.** ADR-0063 *What is a document* (amendment of 2026-12-13)
now exempts the counter line of a closing section this writer reads in its
own form, in a text that is UTF-8 without loss, on each side for itself; the
same comment elsewhere, any other HTML block and a section in any other form
stay code. A critique after a limits write whose other lines are prose keeps
the document's ledger, its id and its findings. The
decisions of this ADR are unchanged: no Decision text said the counter was
code.

**Known limits.**

- A ledger already moved aside by a critique after a limits write is not
  recovered automatically: it stays beside the reviews as
  `<workflow id>.json.superseded-<time>`, and the next critique starts a new
  ledger, whose finding ids restart. The limits already in the section keep
  their ids; their record keys name the old ledger and bind to nothing in
  the new one.
- Only the counter is exempt. A limits write whose lines the review scope's
  reader 1 reads as code still moves the ledger aside. For example, after a
  document that ends in an indented code block, the blank line the write
  puts before the section is that block's neighbour, which reader 1 counts
  as code; and three backticks or tildes in the label or an entry's field
  put the lines between them in reader 1's fence range. This errs toward a
  full review, as intended.
- A counter deleted by hand, or replaced by prose, is now a prose change,
  where it was code, unless reader 1 reads a changed line as code on its own
  (ADR-0063, amendment of 2026-12-13).

## Amendment 2026-12-13 — the refine-cap limit in the review ledger (S5)

**Why.** Decision 5 item 1 said the ledger records each limit as deferred,
citing the `refine-cap` resolution, but not when that record is made against
which review, nor how a later critique reads such a limit. The Plan-verify
review of slice S5 found that a record made after the section
write, from whatever pass was settled at the time, could bind a limit to a
review it was not made on (G2), and that an interrupted removal could be
replayed after the ledger that decided it was replaced (G3).

**What changed.** Decision 5 item 1 now states the decision record, written
in the ledger before the section, applied only while its critique stands and
withdrawn otherwise; the replay rule for an interrupted removal the ledger
decided; the reader (a restatement keeps the limit, a `reopen` naming its
`K-<n>`, a CRITICAL report or a `veto` or `conflict` flag opens it, a
resolution resolves it); and the reconcile after each close. Decision 8's
ADR-0063 bullet gains "and its reader (K-4)". ADR-0063 *Deferral in the
ledger* holds the rule in full (its amendment of the same date, with the
owner's O1 to O4).

The code review of the implementation (plan-verify-20261213T054512Z-2ec8fe)
added to the item: the evidence is checked against the refine-run record
at the proposal and at the application; the decision is applied only by its
own write, while the section holds its entries as decided; what a withdrawn
decision names for removal is only what its write made and nothing else
carries; a replay of an interrupted addition is made only while its
decision stands; a restatement keeps the limit's severity; and the
reconcile settles what an interruption left and fails on a section it
cannot read.

The critique of the refined implementation (its first refine pass, C1-F1 to
C1-F16) added: the section's write carries the decision's id, and only that
write applies it (no decision is inferred from keys and times); a write for
a decision, and its replay, holds every decided entry as decided, updates
included, and never replaces or removes an accepted entry; the evidence of
exit (b) with no pass settled is the critique attempt that fed the run, a
run ended `incomplete` holds none, and a rollback since the evidence that
kept an unreviewed edit to the document leaves none; a finding the bound
critique reopened is not deferred again on it; the reconcile is bound to the
ledger and generation the close recorded, removes only entries a refine-cap
decision wrote, checks each removal against the ledger's shape, lapses a
limit whose entry is gone or rewritten, and under an autopilot run, where it
writes nothing, stops for the owner when an interactive limit is
outstanding; the critique's scope shows each active limit's id.

Its verification (refine-verify-20261213T075517Z-a77537, the second refine
pass) added: the reconcile under an autopilot run is bound and judged as
the interactive one, failing on what it cannot read and stopping for the
owner on a limit that would lapse, only its writing inert; a write owns an
entry only when it changed that entry's text, so a write that binds or
lists an entry unchanged takes over nothing; an entry is removed only while
it still reads as its decision's write wrote it, a rewritten one kept and
reported; no decision is written or applied while the run has a pass open,
a rollback in progress included; the critique that feeds a run with no pass
settled is the last whose synthesis completed before the run started, and
a decision defers only findings raised by a critique that closed before the
run started; a bound reconcile that cannot decide a removal fails; and a
replay binds a removal to a ledger decision only when the operation names
it. The reconcile and the owner gate cover the entries the record still
traces (Known limits below).

Its second verification (refine-verify-20261213T090741Z-d48e30, the third
refine pass) added: the autopilot reconcile reads an interrupted write whose
text reached the file as the interactive replay would acknowledge it; under
an autopilot run the critique's finalize does not end the loop while the
reconcile would stop for the owner, and recovery after a crash runs the
reconcile first; every reader of an entry's owner takes one rule (the last
write that changed its text), so a write that lists an entry unchanged
neither invalidates a pending deferral nor takes it over; the critique that
fed a run is the one whose synthesis completed last before it started,
whatever order the record lists attempts in; what a refused deferral names
to take out follows the write recovery judges; one rewritten entry no
longer hides another limit's lapse on its path; a reopened or resolved
limit's finding shows no deferral reason.

Its third verification (the S5 refine-verify after the third pass) found
the cap reached; the owner decided a last narrow pass, with no further
peer verification. It added: finish-verb's locked write judges the same
known-limits stop as the finalize's check, so a finalize whose limits
changed after that check is refused at its last write; the autopilot
reconcile judges each pending refine-cap deferral as the interactive one
does, from the write that carries its id, in memory; and the critique that
fed a run with no pass settled is chosen by its completion alone, whether
or not its record names when it was registered. The record's eviction
went back to oldest first (the third pass had dropped a decision's latest
write last, which let an evicted later write restore the decision's
ownership of an entry the author had rewritten); the limit that follows
is stated below. The rest of that verification is stated as known limits.

**Implementation notes.**

- The call sequence for slice S8: `review-limits-propose` (the proposal file
  names the ledger, the critique generation, the run, the exit, the evidence
  attempt, the pass and the items), `known-limits-write` with the `ledger`
  bindings and `limit_decision` set to the decision's id (the operation
  records it as its `limit_decision`), then `review-limits-defer --decision
  <ld-id> --op <kl-id>`. A withdrawn decision (exit 2) or a refusal after
  the write names the ids S8 removes or rewrites as accepted; a lapsed one
  (exit 2) names the limits whose entry is gone or rewritten.
- The critique close's reconcile block passes `--ledger` and
  `--generation`, the values the close itself was given.
- With no pass settled, the evidence attempt is the last critique attempt of
  type `review` or `adversarial-scan` that closed with a completed
  synthesis recorded (its `recorded_at`) no later than the run's start, to
  the second; the review attempt record
  that cannot be read refuses (`critiques-unreadable`). The attempt id
  follows the refine-run record's rule (`isAttemptId`, up to 160
  characters, no `..`).
- The exits a decision names are `a` (its evidence the settled final pass)
  and `b`; with no pass settled, `pass` is null and exit `a` is refused. A
  `known-limits-write` that only binds an unchanged entry to its ledger key
  is recorded as an operation of its own and returns its id.
- `known-limits-reconcile` exits 1 when `failed` names a document (an
  entry rewritten since its decision's write included), when a limit
  lapsed, under an autopilot run when `owner_gate` is set, and with
  `--ledger` when `removals_held` names why no removal was decided; the
  critique close block stops there, and refine's recovery read reports it
  and goes on. With no known-limits record and nothing to settle it reads
  no checkout.
- A removal the ledger decided is recognized by its operation's
  `limit_removal`, which only the reconcile records: such a removal is
  completed on replay only while that `remove` decision of the current
  ledger holds it. Any other removal, of a ledger-keyed entry or not,
  replays as recorded.
- Each assignment of an operation records `changed` (whether the write
  changed that entry's text) and `entry_sha256` (the text it left). An
  assignment recorded before these fields counts as a change, never a
  decision's.

**Known limits.**

- A limit is one finding's in one document: a finding named for two paths
  is refused.
- A restatement filed as `NEW` opens a new finding (slice S9 maps limits to
  ids in the prompts).
- A plain write (no `limit_decision`) whose request differs from the last
  one but leaves the section's text and keys as they are records nothing
  and returns no operation id. A write for a decision is always recorded.
- An entry whose text a decision's write left unchanged (bound, or listed
  beside the decided ones) is the earlier writer's: withdrawn, the decision
  takes nothing out, and the reconcile never removes it.
- MAJOR, kept as a known limit (rare path): the reconcile and the owner
  gate cover only the entries the known-limits record still traces. The
  record drops its oldest applied operations past either of its bounds, 32
  operations or 96 KiB, a refine-cap decision's write as any other, and a
  few long entries reach the byte bound after a single later write. Once a
  decision's write is dropped, or when a hand edit broke the history (a
  neighbouring entry edited by hand after an interrupted write, so the
  replay withdrew it), the entry is no longer recognized as a decision's:
  it stays in the section, and neither the reconcile nor, under an
  autopilot run, the owner gate detects that its trace was lost.
- MAJOR, kept as a known limit (rare path, the review cap reached; its
  third verification's #3): a direct `review-limits-defer` and the
  reconcile can disagree after an interrupted plain write that reached the
  file. The deferral reads the record, where that write is still pending,
  and applies the decision; the reconcile first acknowledges the write,
  which then carries the entry, and withdraws the decision. Recovery runs
  the reconcile first (the finalize reference says so).
- MAJOR, kept as a known limit (rare path; #5): what a refused deferral
  names to take out can name an entry of another document when a later
  plain write of another document carries identical text: the judgment of
  the decision's latest write reads the section of the operation it was
  given. The reconcile removes only the decision's own document's entries.
- MAJOR, kept as a known limit (rare path; #7): the ledger keeps at most 32
  limit decisions, dropping settled ones first. After 32 proposals that
  supersede a pending decision with no write between them, the withdrawn
  decision is pruned while its write is still recorded; once its finding
  resolves, neither reconcile removes that entry, since no decision of the
  ledger holds it.
- MINOR, kept as known limits (records altered by hand): a finding whose
  originating generation was removed from the ledger by hand passes the
  check that the critique raising it closed before the run started; and a
  removal operation whose `limit_removal` was replaced by hand with another
  well-formed id is still judged by its operation id, so its replay can
  complete it.
## Amendment 2026-12-13 — the code limits record and the commit hold (S6)

**Why.** Slice S6 of the implementing macro builds Decision 5 item 2 (the
code limits record, read by the commit driver) and the commit surface's
refusal of Decision 3, exit (c). The ADR left both to the implementation:
"The structured record of code limits: an extension of the critique
outcome's `deferred_at_cap` or a sibling record, and the commit body heading
it uses", and "How the commit surface (the Phase 7 driver and
`/engineer:commit`) reads that the last refine run ended incomplete, and the
form of the owner's decision that lets it commit anyway." Both bullets leave
the list; their answers are in the Decision text.

**The owner's decisions of 2026-12-13.** The plan's peer review found that
judging the latest run lets an open successor run hide an incomplete one,
and that a check made after the commit's first write is too late. The owner
took the recommendation on each choice:

- A record of runs, an owner's decision or a code limits record this reader
  cannot read (unreadable, or written by a later version) refuses the
  commit, never reads as absent.
- Only a new commit is refused: a recovery of commits already made and a
  close with nothing to commit are not.
- The surface judges the last run that ended, and also refuses while a
  later run has a pass open.
- An entry the owner accepts at the gate is recorded inside the gate
  clear's own write, through a pure transform of the record, with origin
  `gate` when no run is open.
- The commit body's section has its own heading, `Known limits deferred at
  the refine cap (ADR-0073):`, and is not merged with the critique cap's by
  finding id, since ids repeat across critiques.
- The body's input cap is kept; the limits are rendered in full; the record
  is bounded instead, at 64 entries and 24 KiB.

**Implementation notes.**

- The record is the workflow frontmatter key `code_limits`
  (`lib/code-limits.mjs`): a version, the next id, the entries (id, finding
  key, state `deferred` or `accepted`, severity, statement, reason or effect,
  revisit condition, origin, the accepting gate, time) and the removed keys.
  `state.mjs code-limits-write` writes it in one locked write, only during
  the latest open refine run, inert under an autopilot run; `code-limits`
  reads it (`--format json|note|body`). Commit surface only: founder and
  designer carry the key unread.
- The owner's decision is the key `refine_commit_override`, bound to the run
  id and its `ended_at`, written by `state.mjs refine-commit-allow
  --run-id <run> --note-file <path>` with an `### Owner decision` note in the
  body, refused under an autopilot run on either host.
- `beginCommit` admits a new commit under the workflow's lock before its
  first write; the Phase 7 driver checks the same before its lock to refuse
  early. A refusal exits 12 (`refine-held`) in plan, execute and autopilot
  mode, with nothing committed or staged and the workflow unwritten (the
  review comparison before it may fetch a `--landing-branch` named and add
  unreachable objects); the autopilot mode checks it before the
  staging-set gate's write. Plan mode reports it as `refine_hold`.
- A standalone refine whose next step is commit, with a limit in the record
  or a record that cannot be read, finishes with its workflow active and no
  terminal marker (`finish-verb`, as a hold keeps a workflow open).
- A frontmatter key of these records given twice is refused, where the
  parser kept the last one before.
- The record's identity, after the review of the S6 change: a finding id is
  scoped to the source that wrote it (the refine run, or the gate's
  decision), so a later run's finding of the same id is another entry; a
  deferral never replaces an accepted entry; a reopened entry is updated only
  by a request that names its current id; an acceptance names an accepting
  exit of its gate (`defer` at `recurring-finding`, `accept-known-limit` at
  `critique-cap`).
- The hold, after the same review: a pass open in the open run (its pending
  batch included) holds a new commit whatever run ended before it, even with
  none ended or a complete one; every write of the refine-run record refuses
  a record that is not its encoder's text, not the commit's admission only.
  The autopilot staging-set gate admits the commit again under its own lock;
  the commit body lists the limits from the workflow beginCommit admitted,
  never read again; a clean tree is a recovery or a close whatever
  `--accept-current-tree` says, and a held commit is refused before the
  staging set is put to the user. Each entry is rendered in full in the
  commit body (its reason or effect, its revisit condition, and for an
  accepted one its gate, exit and decision time). A section heading inside a
  fenced example in a worker's body is left as the body's text.
- Interfaces left to later slices. S10: the refine runbook calls
  `code-limits-write` and renders the note with `code-limits --format note`,
  and its interactive finish routes through `finish-verb` with the next step
  `commit` so `limitsKeepOpenOf` keeps the workflow open (today a refine
  ends on `verb critique` and closes). S8: a gate's clear that accepts a
  finding calls `applyCodeLimitsWrite` with `acceptedBy` (its gate, its
  accepting exit, its time) inside the clear's own locked write, and a
  refusal of that write (bounds, an unreadable record) keeps the gate set.
  Both wire a writer, so both follow Decision 7 item 4: S6's release is
  installed on both hosts first, and each names it as its minimum engineer
  version. Until then the commit hold and the limits section are inert in
  practice: nothing a runbook runs writes either record.
- After the critique of the S6 change (2026-12-13):
  - A reopening names the removal it reopens (`reopen: "K-<n>"`, which
    replaces `reopen_as_new`), and the new id is recorded on that removal
    (`reopened_as`): a replay changes nothing, and after the new entry is
    removed too it is refused (Decision 7, item 2). A write with no
    acceptance never removes or reopens an accepted entry, nor removes an
    entry another source wrote. The reader takes a record only when every
    id issued is an entry or a removal, and an entry written at a gate's
    clear is the accepted entry that clear recorded; a write at a gate's
    clear records that clear's own acceptance and accepted entries only. A
    request file that gives a member twice is refused.
  - The bound a limits write is held to counts the keys a later release
    added, which the write carries back. A rollback, a resumed one included,
    refuses a refine-run record that is not its encoder's text before it
    writes any file, and the code limits writer reads the runs the same way.
    A refine run or pass does not open while a commit is in progress
    (`phase-7-commit`); a refine after a failed commit moves the phase on in
    its Phase 0 write first.
  - The commits are composed from the workflow `beginCommit` admitted. No
    test tells that from the read before the lock: they differ only under a
    concurrent write between the two, which a test cannot place without a
    seam this change does not add.
  - Fences in a worker's body are read as CommonMark reads them: an inline
    span of three backticks opens none, and a fence never closed protects
    nothing.
  - Stated limits: the owner's note is recorded with its digest in the
    override, and admission checks the override, not that the note is
    still in the body. A complete run with no pass settled (ended at once)
    lifts an earlier incomplete run's hold, as any complete run does. The
    `removed` list grows with each removal and counts against the record's
    24 KiB bound, past which a write is refused. The archived workflow's
    read of the record (`code-limits` on an archived path) has no test of
    its own.
- After the refine-verify of the S6 change (2026-12-13):
  - A recovery counts a commit as the workflow's only when the trailer block
    git parses (the message's last paragraph) names it: a body whose prose
    quotes `Workflow-ID: <id>` under another workflow's trailer is not
    recovered, and the landed-subject check reads the same commits.
  - An accepted entry keeps its `accepted_by` on its removal: only a clear
    of the gate that accepted it removes or reopens it, so a plain deferral
    or another gate's clear is refused. The ids of one key in one source
    form a chain of reopenings, each link recorded, so a record that lost a
    link reads unknown; a replayed reopening is a replay only with the same
    acceptance. A request whose `upsert` or `remove` is given but is not a
    list is refused, and every time in the record (an acceptance, a write, a
    removal) is a calendar time.
  - The status and continuation view of the refine runs reads them as
    admission does (only the encoder's text). A hold message names every
    way on it needs: an unreadable limits record beside an incomplete run
    is not lifted by the owner's decision, and the commit runbooks list
    `limits-unreadable`.
  - Code blocks in a worker's body are read with the CommonMark reference
    parser: a fence nested in a list item and an indented block are code;
    a fence never closed still protects nothing.
  - The admitted-frontmatter handoff has a test after all: git's fsmonitor
    hook writes a limit between the driver's read and the admission.
  - Stated limit: the exclusion of a refine run during a commit reads the
    workflow's phase, which a refine's Phase 0 resume moves on, so two
    sessions that interleave a refine resume inside a running Phase 7 of the
    same workflow can commit a pass's unreviewed edits. A durable marker
    would outlive a commit killed mid-way, and outside a macro child's
    operation nothing lets the owner clear it, while the hold it leaves
    would also refuse a held commit's way on; that design is left to a
    later decision.
- After the second refine-verify of the S6 change (2026-12-13):
  - The Workflow-ID trailer is read the same whatever the repository's git
    configuration (`trailer.separators` set to `:` for the read) and with no
    `--grep` prefilter, so a trailer with two blanks after its colon counts
    and a configured `=` separator no longer hides the driver's own trailer
    from the landed-subject check.
  - A removal keeps the entry's `state`, so an accepted removal stripped of
    its acceptance reads unknown; an accepted entry is written again only by
    a clear of the gate that accepted it, an upsert included. An acceptance
    and an origin are stored in one member order and compared by members.
  - An open pass's hold names an incomplete run before it, which holds once
    the pass is settled (`incomplete` in the plan's `refine_hold`).
  - Whether a fence is closed is the CommonMark parser's alone (a line
    indented four blanks never closes one).
  - A limits write and a refine run's end are refused while an admitted
    commit is in progress, with the phase signal the exclusion of a run or
    pass uses: the same stated limit applies to them across a refine resume.
  - The document limits writer and the K-3 evidence read the refine runs as
    admission does. The plan mode's help says a plan may fetch the landing
    branch.
- After the third refine-verify of the S6 change (2026-12-13):
  - The Workflow-ID trailer is no longer read through git's trailer
    machinery, which a configured key alias or separator changes: the
    driver reads each message of the range (`git log -z --format=%H%x00%B`,
    under an explicit output bound) and takes the trailer block in code,
    the last paragraph when every line of it is a trailer or a
    continuation, the key in any case, a colon, then any blanks. A history
    read that fails or passes the bound refuses (`git-probe-failed` for a
    recovery; an error for a retry's landed-subject check), never reads as
    no commits.
  - An accepted entry is never written again as a deferral, by its own
    gate's clear included, nor reopened as one; that gate's clear removes
    it. A reopening chain whose accepted predecessor and successor differ
    in gate, or whose successor is not accepted, reads unknown.
  - The document limits writer refuses a refine-run record it cannot read
    before it touches the document; only an absent record is no run.
  - The commit runbooks say what the plan help says: a plan may fetch the
    landing branch and add unreachable objects.
  - Stated limits: the phase-based exclusion during an admitted commit
    holds only while nothing else rewrites the phase, so a verb's finish in
    another process on the same workflow lifts it as a refine's resume does
    (D3(c)). A worker's body that begins with an indented code block loses
    that indentation, as the driver trims the body it commits, so a section
    heading shown in it is removed as a generated section (a rare layout).
- After the fourth refine-verify of the S6 change (2026-12-13), each check
  of the landed commits errs toward its own safe side, so the third
  refine-verify's single trailer reader is replaced by two:
  - The landed-subject check, which refuses, takes every commit since the
    baseline whose message holds a `Workflow-ID` line naming the id
    (`git log --grep`, the key in any case, any blanks around the colon),
    at least what the driver matched before the S6 change, whatever git's
    trailer configuration, a `cherry-pick -x` provenance line or a line of
    blanks after the trailer. A read that fails, passes its output bound or
    is not whole object names of the repository's format refuses.
  - The clean-tree recovery, which grants, counts a commit only when its
    last paragraph holds exactly `Workflow-ID: <id>` (the key in any case,
    a colon, blanks, the whole value) on a line no continuation follows,
    and no line of the paragraph continues one that is not a trailer. A
    commit the first read finds and this rule does not read blocks the
    recovery (`ambiguous-trailer`, an owner action), by design: it may miss
    an unusual trailer layout, and the owner then recovers or closes by
    hand. A line under a configured trailer key alias (`wf: <id>` with
    `trailer.wf.key`) counts for neither check, as for none before the S6
    change; continuation (`lib/continue-claim.mjs`) still reads the trailer
    through git's trailer machinery and may count it. (Corrected after the
    fifth refine-verify: the readers diverge both ways, see below.)
  - A baseline taken on an unborn branch (all zeros, or the `HEAD` that
    `git rev-parse HEAD` prints there) reads all of HEAD, and no commits
    while HEAD is still unborn: the workflow's first commit is made as
    before the S6 change. (Corrected after the fifth refine-verify:
    continuation reads the all-zero baseline so, but not `HEAD`.)
  - The paths a landed commit touched are read under the same bound, and a
    read that fails refuses the landed-subject check and blocks a recovery
    (`git-probe-failed`), never reads as no paths.
  - A reopening chain forged with a deferred successor to an accepted
    limit, each entry well formed, reads unknown (a test now holds it).
- After the fifth refine-verify of the S6 change (2026-12-14), the owner's
  decision at the cap: the listed items are fixed, everything else is a
  stated limit, and the change goes to commit with no further peer verify.
  - The recovery's trailer rule reads the whole last paragraph: every line
    of it is a trailer or an indented continuation of the trailer before
    it, so a line of prose or a fence around an exact `Workflow-ID: <id>`
    line makes the commit `ambiguous-trailer`, not a recovery. It is read
    in one forward pass, in time linear in the paragraph.
  - The paths a landed commit touched are read with `git show --root`, so
    `log.showRoot=false` no longer hides a root commit's paths from the
    landed-subject check.
  - Stated limit (m2): continuation and Phase 7 read the workflow's landed
    commits differently in both directions. Continuation reads the
    trailer through git's trailer machinery: it may count a line under a
    configured key alias that Phase 7 counts for neither check, and it may
    miss an ordinary `Workflow-ID: <id>` trailer that Phase 7 recovers when
    `trailer.separators` is configured (`=`, say), which bears on the
    terminal-result check of `state.mjs`. Continuation also reads a
    literal `HEAD` baseline as unreadable (null), where Phase 7 reads all
    of HEAD. Neither configuration, nor an unborn-branch workflow continued
    in another process, is the usual path.
  - Stated limit (M3, MAJOR, on main before the S6 change, a rare path): the
    driver decodes the path names git prints as UTF-8 with replacement, so
    two different file names that are not valid UTF-8 can compare equal
    after decoding, and a commit that touched one can be read as covering a
    manifest that recorded the other. Comparing the exact bytes, or
    refusing a name that is not valid UTF-8, is left to a later change.

## Implementation note 2026-12-14 — the landing pull request reads the code limits record (S7)

**What was built.** Decision 5 item 2's landing half: the orchestrator's
landing pull request helper (`plugins/orchestrator/scripts/land-prepare.mjs`,
`lib/land-prepare-plan.mjs`) reads the archived child's `code_limits` record
beside the critique outcome's `deferred_at_cap`, through the engineer's own
reader (`state.mjs code-limits --format json`, reply version 1), and the pull
request body carries both lists, each under its own heading, one line per
entry in the commit body's form, the critique cap's section first. Each
section is reconciled once in the body the helper opens, is given or reuses,
and judged carried on its own; a body missing either list gets no merge
command. ADR-0063 D3a states the rule (amendment of 2026-12-14).

**Unknown, never none.** A child whose frontmatter names no `code_limits`
record has none, and the engineer is not asked. One that names it is read
whatever the installed engineer's source says: an engineer too old to know
the command (it exits 2), a reader that fails or replies in a form or version
the helper does not know, and a record the reader cannot decode
(later-version, unreadable, or `absent`, which contradicts the frontmatter)
are unknown, refuse `--execute` before any write and withhold the merge
commands.

**The owner's decisions on plan v2 (2026-12-14).**

- O1 = A: the helper keeps its own fence scanner for the body. It differs from
  the Phase 7 driver's CommonMark reading only for a heading line held inside
  an indented or nested code block of the body (read as a section and
  replaced) or an unclosed fence; a test pins that behaviour. Stated limit.
- O2 = A: every archived copy of the child is read, and copies whose limits
  read differently refuse (`child-ambiguous`) rather than land with the first
  copy's.

**Also from the plan's review.** A split's default body is reconciled before
it is judged against the body size rule; an open pull request whose body gh
does not give as text is never rewritten from nothing
(`pr-body-unreadable`, unless the owner passes `--body-file`); the text
report's headline says when the limits withhold the merge of a ready pull
request.

**Release order.** An orchestrator release without this slice, beside an
engineer with S6, neither reads the code limits record nor checks the refine
cap's section: a single-commit default body that passes the body rules keeps
the section Phase 7 wrote, but one those rules refuse (it falls back to a
line of its own), a body the owner gives or edits, or one built from several
commits, can lose or misstate it, and the merge commands are printed all the same. Install
this orchestrator release on both hosts before a release that writes refine
limits (S8, S10). A child with no `code_limits` record lands as before, with
any engineer.

**Known limits.**

- A pull request opened by hand carries the lists only when its author copies
  the commit body (Decision 5, item 2).
- GitHub has no compare-and-swap on a body: an owner edit landing between the
  helper's read and its edit is overwritten (ADR-0072, unchanged).
- O1's difference from the Phase 7 driver's Markdown reading, above.
- From the code review (run review-20261214T131256Z-4c0cec), rare cases
  left as they are, most of them shared with the critique cap's section:
  an archived file of the same workflow id that claims another parent or
  subtask is not read as a copy; the records are read once, before the CI
  wait, though an archived child's record does not change after its close;
  a blank line, or a line of the owner's own (one in a critique finding's
  form included, refine-verify run 7ed13c), that an owner puts between two
  entries ends the section there, so the entries after it stay as prose and
  are appended again; an existing
  refine section whose record is gone stays where it is, so a critique
  section added later follows it; a dry run does not read the pull request
  again after its CI look; and a critique limit holding a lone surrogate
  keeps an edit from settling (`unsettled`).
- From the critique (run review-20261214T132235Z-640fc6): a section inside an
  HTML comment of the body, or after an unclosed one, reads as carried,
  though a Markdown renderer hides it. The scanner reads fences only (O1).
- From the refine's verification (run refine-verify-20261214T133430Z-335c55):
  the helper checks each entry's shape, origin and one-line fields, and
  trusts the engineer's reader, which decoded the record, for the rest of
  its rules: the text the known limits fields refuse (a discovery label, a
  comment delimiter), a finding key listed twice for one source, and the
  record's size bound. Only a reader that answers `ok` for a record it
  should refuse reaches the body with such an entry.
- From critique round 2 (run review-20261214T134432Z-0feeb9, C2-F1, a MAJOR
  deferred as a known limit): an archived copy of the child whose
  frontmatter has no closing delimiter is not one of the copies the owner
  lookup (`ownerDispatch`) returns, so the comparison never reads it, and
  the pull request opens on the other copy's limits. Only a hand-damaged
  archive reaches it (the engineer writes its archive whole), and the lookup
  skips such a file for every caller, the critique cap's source included.
- Outside this slice (refine-verify run 7ed13c): Phase 7's own section scan
  in the engineer's commit body still takes an owner's finding-shaped line
  after the refine cap's section as one of its lines; the landing helper's
  matcher per source does not reach that earlier path.

## Amendment 2026-12-15 — the refine-cap gate's writer (S8)

Subtask S8-gate-resolution of macro `macro-plan-20261205T122449Z-9428ee`.
Plan v2 (after the plan's peer review, run
plan-verify-20261214T150303Z-d3c673: 9 CRITICAL, 18 MAJOR, 1 MINOR, all
adopted) and the owner's decisions of 2026-12-15: O1 = A (the routes reuse
each persona's declared phases, and one new phase, `phase-8-refine-cap-hold`,
is declared in every lifecycle for the follow-up hold), O2 = A (a required
check is recorded with its result and the working tree it ran on), O3 = A
(one subtask, several commits). The rules are folded into Decision 3, *The
gate's writer*; this records how they are built.

**The record.** One frontmatter key, `refine_cap`, the canonical JSON text
of one document per refine run (`lib/refine-cap.mjs`): the pending gate
(`id` `rc-<utc>-<hex>`, its kind, the pass it was judged on, the
classification it read in normal form with its digest, the reason, the exits
offered, the finding keys a close must cover), the gates resolved (with the
digest of each resolution, so a replay answers `already`; a deferral keeps
each deferred finding's path and whether it changes the verdict), the
follow-up hold (and, once left, the digest of the owner's decision) and the
required checks. A record this reader
cannot use is never overwritten, a duplicate key is a read error as for the
other records the commit hold reads, and a document of an earlier run is
replaced only once its hold is left and no gate of it is pending.

**The writer.** `state.mjs refine-cap --action check|judge|clear|recurring`
and `refine-hold --to critique|commit|close`, each one write under the
workflow's lock, with `refine-cap-status` to read it. The judgment takes the
classification with the id of the pass it reads (`--evidence-pass`, `none`
before any pass settled) and refuses one that is not the latest settled pass,
while a pass is open (a batch pending or rolling back included) and while
any other owner gate is pending; the gate's keys are set by this writer
alone, through the same `applyOwnerGate`, under the heading and anchor
Decision 3 names. The clears read the classification the gate stored (a lost
classification file blocks no clear) and judge it again on the run as it
stands, refusing a gate the judgment no longer gives. A completion or exit
(b) that is not yet proved reads `complete-blocked` (exit (b): `blocked`)
with each problem and writes nothing. Each write is measured against the
frontmatter bound the Known limits writes keep.
`knownLimitsEvidence` now takes, for a run with no settled pass, the critique
that fed it (the one completed last before the run started), as
`limitEvidenceProblem` already chose it. Refused, each naming the command
to use: the generic `refine-run --action end --state complete` once the final
pass is granted, after two rejected batches or with a gate of the run
recorded; `awaiting-owner-set`, `finish-verb --owner-gate` and
`awaiting-owner-clear` of `recurring-finding` inside an open run;
`refine-run --action start` while a hold stands or a `recurring-finding`
gate set outside a run is pending; `refine-run --action pass-open` while a
gate of the run is pending in the record, whatever the generic gate key says
(an older release's clear may have removed it, and the dedicated clear then
proceeds without it); `refine-commit-allow` while a hold stands; and
`set-terminal --terminal-phase handoff-complete`, which only `refine-hold --to
close` writes, its primary handoff emitted as set-terminal's is. The commit
hold's message names `refine-hold --to commit` when the run left a hold, and
the preflight names refine's writer for a `recurring-finding` its record
holds.

**Release order.** Readers before writers (Decision 7): S1–S7 shipped the
readers. A release before this one carries `refine_cap` unread through its
forward-compat carrier, cannot clear a `refine-cap` this release set, and
does not refuse the generic recurring-finding clear inside a run: clear a
pending gate, and leave a hold, before a downgrade. No runbook calls the
writer yet: the refine and start runbooks are wired in S10 and S11, and none
of today's runbooks uses the paths it restricts.

**After the code's peer review** (run plan-verify-20261214T153616Z-bb5911,
7 CRITICAL, 15 MAJOR, 3 MINOR, all adopted): the persona-bound deliverable,
the deferral kept as an obligation and a verdict-changing deferral kept a
blocker, the designer's predicates taken together, the stored classification
and the re-judgment at the clear, the evidence pass, the failed check as a
blocker, the entry's severity and statement compared, one evidence reading
over every document, the replay digest over every decision-bearing input, the
hold's destinations per persona and the founder's close as a manual handoff,
the in-run refusals above, and the owner's resolutions refused under any
autopilot run, on either host, as `refine-commit-allow` refuses.

**Mutation cases.** `scripts/mutation-specs/refine-cap.mjs`, S1–S6: a
judgment beside another pending gate, a clear with a stale gate id, exit (b)
with a deferrable finding uncovered, a check passed on another working tree,
the generic end after two rejected batches, and the designer's hold left to
a commit.

**Known limits.**

- The classification is the agent's account of the findings, checked for
  consistency, not for truth: a finding left out, or a fact misstated
  consistently, is judged as written. The owner sees the rows at the gate.
- A required check is a result the agent records (O2 = A), bound to the
  working tree; the writer does not run it.
- A document's deferral at recurring-finding is two writes: the answer, then
  the accepted entry in the section (`known-limits-write`); the run does not
  complete until the judgment finds the entry of that deferral.
- A close with no limit to prove compares no reviewed artifact with the tree
  as it stands: for a code change the commit's review binding (ADR-0069)
  does; for a document, nothing beyond today's refine.
- Until S10 and S11 wire the runbooks, today's runbooks still end a run with
  the generic complete within the budget, and the designer's convergence
  there is the runbook's, as before this change.
- A persona's `handoff-complete` still meets the Stop hook's head-moved
  archive gate, since the handoff makes no commit: the owner archives it
  through the resume, which the handoff's next action names.
- The judgment's autopilot test is `autopilotMode`'s, as for the refine-run
  record: the engineer on Claude; elsewhere the judgment runs interactively.

**After the change's critique** (run review-20261214T161332Z-0ddba5, 5
CRITICAL, 13 MAJOR, 4 MINOR, and one local reviewer): the writers refuse a
workflow of another persona; a CRITICAL row that says it leaves the verdict
unchanged is refused; a deferral whose finding a later classification says
changes the verdict is a blocker again; *Fix it now* is refused on a finding
no pass can fix; a code deferral's entry keeps its finding's severity, and a
document's limit is matched one entry per finding at its severity; the
designer's handoff is read in its deferred note's section only; the gate
stores its failed checks, so its clear re-judges with them, and a judgment
whose checks cannot be compared writes nothing; a latest re-critique that
did not converge holds every persona's run open, as the run's end refuses to
complete on it; a deferral keeps its row's fixability;
`handoff-complete` is refused at `append` and `create` too, and a generic
terminal write while a follow-up hold stands; the hold's destinations other
than the manual handoff clear the terminal marker.

**Known limits** (in addition to those above):

- The deferred row, the answers and the hold are checked for consistency
  with each other, not for truth: a frontmatter edited by hand consistently
  is judged as written.
- A deliverable form that changes inside a run (a document's paths, the
  designer's post-code form) is judged as the latest classification states
  it; the earlier rows' limits are not carried across forms.
- A check result is the agent's record: one replayed later, on a tree that
  matches again, counts.
- A completion blocked after the last pass of the budget (a check not yet
  recorded) is answered by recording it and judging again; no exit is
  offered for it.
- The record grows with each gate and resolution of a run, bounded by the
  frontmatter bound the Known limits writes keep, not by a count of its own.

**After the second critique** (run review-20261214T164820Z-026175, 9 MAJOR,
3 MINOR): a deferred finding a later classification holds as a blocker of
another kind (contested, veto) is a blocker again; *Fix it now* answers the
pass its gate was judged on (the resolution records that pass's id, so no
tie of times hides a later pass), and a finding recurring on a later settled
pass sets the recurring gate again; a key followed by `:` or `.` and then a
space or the end is named; every
exit (c) clears the terminal marker. Recorded as known limits, each on a
rarer path than those fixed (the owner rule of 2026-10-25):

- One recurring gate holding a finding no pass can fix beside one a pass
  can fix is answered for all its findings at once: the owner defers both,
  or routes the run.
- An engineer `/engineer:start` workflow whose follow-up hold is left to the
  close reaches a phase the commit surface does not yet close from; the
  start runbook's wiring (S11) completes that path.
- Exit (b) after two batches rejected entirely, with no pass settled and no
  critique recorded before the run, rests on no review; the run's start
  does not yet require the feeding critique of a first run.
- A document MAJOR first found by a refine pass has no ledger decision to
  carry it, so exit (b) cannot prove its limit: the run is routed (exit (c))
  or continued, and the next critique records it.
- The designer's handoff section is read line by line, not as CommonMark: a
  fenced example of a list item, or an indented heading, is read as text.
- A workflow whose recurring-finding gate was set inside an open run by an
  earlier release has no refine-cap gate id to answer: clear the gate before
  the upgrade, or end the run with the earlier release.
- A classification file with a duplicate member is read as `JSON.parse`
  reads it, the last member winning.
- A document's accepted entry is matched by the finding id in its
  statement, not by the key its write recorded; the session handoff reads a
  manual handoff reopened by hand as closed.
- A gate holds at most the record's bound of limits: a run that accumulates
  more deferrals and deferrable findings than that cannot set its gate, and
  is routed or ended by the owner outside it. A run past its bound of
  resolved gates can set one more gate it cannot clear; start a new run.
- Two keys that differ only by a trailing `:` (both legal keys) are named
  alike in prose followed by a space.

**After the third critique** (run review-20261214T171300Z-a3f218, the cap;
7 MAJOR, 3 MINOR): a final pass whose limits cannot be proved (a finding it
found that no ledger decision carries, a check not recorded) stops at the
gate with exit (c) instead of leaving the run with no way on; a deferral
answers the severity the owner accepted, so a finding the latest
classification lists at another severity is the owner's again (recurring) or
a blocker; the designer's handoff item describes its limit beyond the key
and a severity. Recorded as known limits, each on a rarer path:

- A required check is bound to the tree as git hashes it: with
  `core.filemode=false` a mode change alone leaves a recorded check current.
- A recurring gate whose minimal deferral would pass the record's bound can
  be answered by neither exit; start a new run.
- A designer re-critique settled within the second its deferral was
  recorded is not counted after it; settle it again.
- An unfixable blocker judged before the run's first pass is offered
  exit (c) at once.
- A repeated gate adds an anchor of the same name to the note, so the
  owner pointer leads to the first; an accepted-entry request replayed with
  its properties in another order is a different resolution; the lifecycle
  resume text does not name the clear of an in-run recurring gate.

After that refine's verification (run refine-verify-20261214T172837Z-5240d0):
the budget gate a final pass sets when its limits cannot be proved is the
gate its clear judges again, so exit (c) clears it; a finding once deferred
as verdict-changing stays a blocker whatever a later deferral says of it;
the designer's handoff item counts letters and digits beyond the key and a
severity (in any case), so a short description in any script describes it.
Recorded as a known limit: once that gate is set, writing the missing limit
does not turn the run back to complete; the owner routes it (exit (c)).

Its second verification (run refine-verify-20261214T173701Z-f2a16c) found
two rarer gaps, both fixed: a finding once deferred as verdict-changing and
listed again is a blocker after a later *Fix it now* too, and the handoff
removes the key as a bounded token before the severity word, so neither a
one-letter key (`M`) nor a key holding a severity word (`MAJOR-001`) leaves
part of either as a description (its third verification,
refine-verify-20261214T174245Z-86e10d).

## Amendment 2026-12-15 — the Known limits in review prompts (S9)

Subtask S9-review-prompts of macro `macro-plan-20261205T122449Z-9428ee`.
Plan v2 (after the plan's peer review, run
plan-verify-20261214T221931Z-3d4ac1: 6 gaps, 3 ordering issues, 3 risk areas
and 6 edge cases, the MAJOR ones adopted) and the owner's decisions of
2026-12-15: O1 = A (a qualified id), O2 = A (a code limit's reopening in the
note), O3 = A (a refine-verify's reopening carried to the next critique),
O4 = A (a limit kept only in a refine note joins the list by its finding
key). Decision 5 item 6 states the rules; this records how they are built,
and the bullet on reviewer prompt text leaves *Left to the implementation*.

**The list.** `state.mjs known-limits-list --workflow-path --repo-root`,
read-only, built by `lib/review-limits.mjs` from three sources: the closing
Known limits section of each document the known-limits record wrote or a
ledger limit names (the content: statement, why or accepted effect and gate,
revisit), the review ledger's active refine-cap limits (which ledger finding
holds which entry, the only entries a critique close reopens, K-4) and, for
the persona with a commit surface, the code limits record. It reads the
ledger as it stands, the generation `critique-scope` just opened included,
and opens nothing. A `K-<n>` is unique within one document only, so every
entry is named `<path>#K-<n>` (a code limit `K-<n>`), and nothing is matched
by the K-id alone: the peer's probe showed a ledger reader accepting either
of two documents' `K-1`. A source it cannot read, and a ledger limit whose
section no longer shows it, is listed in `problems` and makes the list
incomplete; it suppresses nothing.

**The prompts.** One region, `ensemble-known-limits`, in each persona's
ensemble protocol (§ Known limits in review prompts) holds the read, the
`<known_limits>` block (inside `<task>`, so it is data under the evidence
boundary), the reply line `- REOPEN <qualified id> | <evidence>` and the
synthesis rules. Review, Adversarial-scan and Refine-verify of each persona
that has them, and the shared Scoped review and Scoped refine-verify, carry
the block and allow the line; Plan-verify and compose's reuse of Review do
not. Local reviewers get the same list. A founder's and a designer's list
passes the artifact's privacy gate (`ensemble-known-limits-privacy`): every
field genericized, a path that names what the gate hides sent as a label the
synthesis maps back, a limit that cannot be genericized sent as its id and
severity, and the scoped prompts carry `<privacy_contract>`.

**Recording a reopening.** An upheld `REOPEN` of an entry the ledger holds,
in a critique, is the close's `reopen` on that ledger finding (`limit` its
K-id without the path). Any other (an entry the ledger does not hold, a code
limit, a limit kept in a note, and every reopening a refine-verify reports,
since refine has no ledger close) goes to the note under `### Known limits
reopened`, the finding open again; in a critique with a ledger it is also
recorded `NEW`, scope `in`, so a scoped critique never leaves it open by
scope. A refine-verify's reopening is carried into the next critique's
prompt, which judges and records it.

After the change's review (run review-20261214T234039Z-d19e31): an entry the reconcile has
yet to settle (a reopened or resolved limit whose removal is outstanding, one
rewritten since its decision, which the reconcile lapses) is read as the
reconcile judges it, read only, and listed as a problem, never as a limit; a
critique whose `critique-scope` moved an unreadable ledger aside sends the list
as incomplete; the notes a list carries (a note-only limit, a refine-verify's
reopening) are read from the workflow file's body; an accepted limit is
reopened only by an upheld `REOPEN` or a severity above the accepted one; a
reopening is matched by its exact qualified id first, a code limit's bare
`K-<n>` included; and a skill invoked standalone presents a refine-verify's
reopening in its result, having no note to write.

Known limits of this implementation:

- A code limit reopened by a review stays in the code limits record, and so
  in the commit and pull request bodies, until a refine run of the source
  that wrote it removes it: `code-limits-write` removes only its own run's
  entries, and a cross-run removal would be a writer and an authority
  decision of its own (the peer's R1). The note is where the reopening is
  read.
- A document whose section was written by hand, never by the known-limits
  writer and named by no ledger limit, is not read: its entries do not reach
  the list.
- A limit kept only in a refine note (a designer's post-code revision) has no
  record: the list takes it as the note states it, and its reopening is
  recorded in the note only.
- The reply names a qualified id; a reviewer that names a bare `K-<n>` held
  by two documents has its reopening dropped, with a line in the note.

After the critique of the change (round 1, 7 MAJOR): an entry the reconcile
has yet to settle is a problem even when its section no longer shows it; an
entry on a path the reconcile cannot judge, and every ledger-backed entry
when it cannot judge at all, is a problem, never a limit; the documents the
deliverable changed (its Markdown paths since the workflow's baseline, as
`critique-scope` reads them) are read too, so a section an earlier workflow
wrote reaches the list; a ledger read that fails in any way keeps the other
sources; a reopening any review note records marks its entry reopened until
a refine removes it or a critique judges it again; and the list is read
before any reviewer is launched. Its further known limits:

- The list is read from the workflow file and its ledger fingerprinted before
  and after, read again once on a change and then sent incomplete; a write to
  a document alone between the two reads is not seen.
- An `accepted` entry is taken as the section shows it: a section edited by
  hand to mark an entry accepted, without the owner's decision, is listed as
  accepted until the writer next judges it.
- A skill invoked without its command (standalone, or a direct skill call on
  an active workflow, as Codex allows) closes no ledger and writes no note: it
  presents each reopening in its result, and nothing carries it to the next
  critique.
- Each document is read on its own, repeating the checkout's checks: about 80
  git subprocesses for 15 documents. A list is read once a review.

After critique round 2 and its refine-verify: a ledger finding that holds a
limit's provenance but is no longer an active limit (reopened, or resolved)
makes its entry a problem while the section still shows it as deferred (one
removed since, or accepted by the owner since, is listed as the section
shows it); an unreadable ledger makes every
document the record wrote unreadable to the list; a confirmed carried
reopening is recorded on its ledger finding as a reopening, never as a plain
unresolved finding; discovery reads regular files only, and a changed
document it cannot read is a problem. Its further known limits:

- Discovery reads the documents the deliverable changed since the workflow's
  baseline: a fresh workflow critiquing a document it has not changed, whose
  section an earlier workflow wrote, sends no entry of it (no reviewer is
  told; it may report a limit again).
- Once a critique moves an unreadable ledger aside, the entries it held are
  listed as limits again, since what reopened them is not known.

After critique round 3 (the last): the ledger reopening carries the
synthesis's severity when it differs, and a refine pass marks reopened the
entries an earlier pass of its run upheld. Its further known limit:

- A refine-cap resolution interrupted between its section write and its
  ledger deferral leaves a decision the list applies in memory: the entry is
  listed as a limit reopened by note, while the ledger still holds the
  finding open, until the next reconcile settles it.

## Amendment 2026-12-16 — the standalone refine on both hosts (S10)

**Why.** S2 to S9 built the refine-run record, the limits, the gate and their
readers, and no runbook called a writer. This slice wires the standalone
`/<persona>:refine` and `$<persona>:refine`; the `start` lifecycle is S11's.

**One reference, both hosts.** `core/skills/_shared/references/bounded-refine.md`
is generated into the three personas from
`persona-pipeline/regions/bounded-refine.md`, under an authored section per
persona with its verdict row and a classification example per deliverable form.
It holds the position, start, open, settle, check, limits, judge, owner
decision, hold and finalize blocks, and the refine command and skill point to
it. Every block is keyed on the run's and the pass's ids, so one run again
after an interruption counts nothing twice. A phase note per settled pass keeps
its classification, and a `judged: continue` heading is what lets the next pass
open: the writer alone would open pass 2 over an unjudged pass 1.

**The mode.** A verb-chain workflow run interactively is recorded. A lifecycle
workflow and an autopilot run keep their own settlement, whole: the start block
refuses there, and the text turns no batch confirmation on.

**The finalize.** The plan gave refine a finalize template of its own with the
guard in its shell. The guard went into `finish-verb` instead: under the
workflow's lock it refuses a refine's terminal write while its run is open or
its record cannot be read, whichever runbook calls it. The shared finalize
templates, and so every other verb's text, stay as they were. A workflow that
another verb took over since is not held.

**After the peer review of the change** (Plan-verify, verdict concerns, 12
MAJOR and 6 edge cases, most of them reproduced with the writers). Taken in:

- the finalize names its run and takes the refine verb back, so a workflow
  another verb took over in between is not closed past the limits its commit
  lists; the position says whether a completed run still has to be finalized,
  from the workflow's state and not from the note alone;
- what a judgment needs proved (accepted entries, limits, checks) is written
  before it, since with no pass left a judgment made first leaves exit (c)
  only;
- a completion blocked on a review with no peer run opens a re-critique pass,
  where the text led back to the same judgment;
- a pass with no peer run has an attempt key of its own, so a settle run again
  from another directory finds the same attempt;
- the entry's classification is kept in a note before its gate is set;
- a pending gate, a hold and a routed run skip the resume write on Claude;
- the targets record is a block of the reference, so Codex keeps recurrence
  too; the Codex skill reads the mode before its first edit;
- an autopilot run is read as the writers read it;
- the next step's arguments reach the last write again.

**A defect found by the wiring.** `refine-cap --resolution-file` was refused
("unexpected flag --resolution"): the CLI reads that file into `--resolution`
before the subcommand runs, and the subcommand's flag list named the file form.
No owner answer could be recorded through the CLI until this release. The unit
tests called the writer, not the CLI; the runbook CLI check found it.

**Owner answers (2026-12-15).** Q1 = A: a document's MAJOR that exit (b) cannot
carry (raised first by a refine pass, reopened by a critique, or whose evidence
is a pass with no peer run) is named at the gate and leads back to critique;
the ledger writer is not extended. Q2 = A: a Codex refine with no active
workflow keeps the bound by prose and records nothing.

**ADR-0042 SD4 item 5.** The item is marked and the status names this ADR for
the loop bound only, as § Supersession and amendment says; the designer's
"default 2, hard cap 3" gives way in refine and start alike. In start the new
bound is prose until S11.

**Release order.** This release writes what S1 to S9 read: engineer 0.47.0 and
orchestrator 0.51.0 (designer 0.26.0, founder 0.27.0) are installed on both
hosts first. Before a downgrade, clear a pending `refine-cap` and leave a hold
with the release that set it.

**After the critique of the change** (round 1: a Codex review and two local
ones, no CRITICAL, 12 MAJOR, no way found to a third pass the owner did not
grant). Taken in:

- a completed run whose workflow is not closed is finalized again until a
  critique has run since (`refine-run-status` says so, `critique_since`): an interruption between the note and the last write, and a refine
  invoked again before the commit, started a run with a new budget;
- on Codex the start block moves the workflow on from a commit that stopped, as
  Phase 0 does on Claude; the run was refused every time;
- an owner's answer counts at the entry only for the run it was given in, and
  after a deferral there no pass opens before the entry is judged again;
- a finding that recurs is classed `recurring` before `critical`, `contested`
  or `veto`, its `changes_verdict` `true`, so the owner's gate comes first and a
  deferral still leaves it a blocker;
- a classification is checked whole before its pass is settled, by the
  read-only `refine-classification-check`, which each persona's `state.mjs`
  gains with the reference that calls it: the two are read from one installed
  root, so no release has to come between them;
- the gate text says what a deferral of a verdict-changing finding costs (the
  run ends only through exit (c)) and recommends no final pass for it; with no
  peer to run, it names the two ways on;
- a hold is left to `close` only on a clean tree at the workflow's baseline, where the persona commits;
- changes are confirmed before the pass opens, and a pass whose changes are all
  declined is settled on a local synthesis of the unchanged files, since the
  owner's skip counts as none (Decision 1, item 1);
- a fork between approaches stays in the open run: the owner settles it before
  the next pass, or the cap gate routes it to decide;
- a hold is not left to `commit` on a clean tree at the workflow's baseline;
- a stop the owner chooses with the run open closes the command's operation,
  which would refuse the next command of a macro's lane;
- with no workflow, known limits close a refine only when no blocker is open;
- a document the limits blocks write is listed for the commit, and the workflow
  and ledger reach `node` on standard input, where one argument is capped.

**Known limits.**

- On Codex the start block cannot tell a commit that stopped from one running in
  another session, as Phase 0 on Claude cannot: the reference says not to run it
  then.
- A finalize delayed past the start of a newer run on the same workflow checks
  its run before its writes, not under their lock; it needs two sessions refining
  one branch.
- A pass whose changes the owner all declined after it opened is spent.
- A completed run whose workflow is closed but not archived yet starts another
  run with no critique since; it left no blocker open.
- A run that completes with a code limit and no file change goes to a commit
  that finds nothing to commit: the owner archives the workflow.
- A command interrupted at a gate, before its finalize, leaves its operation
  open in a macro's lane, as any interrupted command does: the next one names
  it, and the owner clears it.
- A hold left to `commit` is still spent on a commit that refuses when the tree
  is clean after an unrelated commit, or when an edit is staged and taken back
  in the working tree.
- The judgment takes the classification it is given, without comparing it with
  the pass's note, and a judged heading quoted on a line of its own in a note
  reads as the record.
- An autopilot run id inherited on Codex leaves the limits writer inert, and a
  shell with `errexit` stops the settle at an empty dispatch directory.
- Without an active workflow on Codex, no record counts the passes and an
  interrupted refine starts over.
- The order of limits, checks and judgment is the reference's: a judgment made
  with no pass left before the limits are written sets the gate with exit (c)
  only.
- A document edited between the limits' write and the judgment is caught by
  the judgment's evidence check, not by the limits block.
- A pass settled and interrupted before its note takes the classification the
  agent writes again: the record keeps the attempt, not the classification.
- A Codex dispatch that leaves no result file is settled from the run's ledger
  directory: the Codex skill writes no dispatch record before the launch.

## Amendment 2026-12-19 — the refine phase of a start lifecycle (S11)

**Why.** S10 wired the standalone refine and left the lifecycle's refine phase
on its old settlement, with the new bound in prose only. This slice wires
`/<persona>:start`'s refine phase, on both hosts, to the budget, the pass
settle, the batch confirmation and the ledger carry, settling the item
"Left to the implementation" named.

**One reference, a mode of its own.** The bounded refine reference's position
block already printed `MODE=lifecycle`; it now leads, like `recorded`, through
the reference. The start block accepts a lifecycle at its refine phase (its
`verb` is `refine`), makes no write of its own there (the phase's block made
the workflow a refine at the lifecycle's phase), and refuses a lifecycle at
any other phase. An autopilot run keeps its own settlement, as before.

**The batch.** A new § The batch holds five blocks over `refine-batch`
(S3's writer): begin, a row per finding, the table shown, the owner's
decision (accept, reject rows, abandon) and the rollback. Step 1's
confirmation of which findings to address stays; the confirmation of each
change does not, in a lifecycle only. A re-critique-only pass has no batch.
The recovery table resumes a batch at the step its record names, and the
owner may abandon one interrupted before its decision.

**Settle at the boundary.** `start-phase-boundary` and the start skills'
intro said the refine phase settled the last pass at its boundary. Run
interactively it now settles nothing there: every pass settles in the
reference. Under an autopilot run the old rule stands. The refine skill's pass
settle step says it is for the reference's `autopilot` mode.

**The finalize.** § Finalize in a lifecycle records the run's note once (its
end, or its stop at a gate, a route or a hold) and makes no terminal write:
`finish-verb` would close the lifecycle at its refine phase. The lifecycle then
goes on from the record: a completed run is the phase's convergence.

**Each persona's start text.** A shared region, `start-refine-phase`, is
rendered into each persona's start command and start skill, beside the
refine phase's own text, which loses its unbounded "until findings converge"
loop. `start-resume` says that a lifecycle resumed at its refine phase goes on
through the position block, where a pending batch is resumed or abandoned
first.

**A defect found by the wiring.** A pass's settle run while its batch was
still pending recorded a review attempt with no peer run under the pass's own
key, then the pass settle refused it as begun before the batch's tree. Every
later settle of that pass with the same reason found the same stale attempt,
so the pass could not settle without a peer run. The settle block now refuses
before any write while the open pass's batch is not accepted or rolled back
(Decision 6).

**What the review of this slice found.** The compose's review (Codex, verdict
concerns) found more ways to reach a write that a later check refuses, or a
state no block leaves:

- The settle block now checks, before it records an attempt, the rules a
  refused pass settle would leave half-written by the batch: in a lifecycle a pass with revisions settles only on
  a batch (a pass opened and interrupted before its batch began would have
  settled with no owner confirmation), and `CONVERGED` must fit the pass
  (given for a re-critique-only pass, empty for one with revisions). The run
  records go to these checks on standard input: a large batch's projection
  passed as one argument exceeded the system's argument limit after the
  acceptance was recorded.
- `refine-batch --action decide` refuses a `--reject-file` that names no row: a
  file that read as none (blank, or a byte-order mark alone) recorded the batch
  accepted.
- The recovery table settles a pass whose attempt is already closed before it
  reads the batch's `verify`, so an interruption between the peer run's settle
  and the pass settle does not dispatch a second refine-verify; a
  re-critique-only pass has its own row.
- A lifecycle's resume clears the recorded next step, so after an incomplete
  run the position block also prints `next_action`, and the table names what
  the lifecycle does from its phase.
- A commit that stopped at `phase-7-commit` between two passes: the Start block
  refuses there, and the refine phase's own write moves the lifecycle back,
  keeping the run and its count.
- A recurring finding inside the refine phase is the run's own gate, answered
  by `refine-cap --action recurring`; the generic owner-gate commands, which
  refuse it inside an open run, are for the other phases.
- The two finalizes refuse each other's workflow: § Finalize a lifecycle's (its
  terminal write would close the lifecycle), § Finalize in a lifecycle a
  standalone one's. The Claude refine commands name `MODE=lifecycle` and each
  finalize by its section.

**What the critique of this slice found.** The critique (a Codex review and
an independent local review, round 1) found these, fixed in the same change:

- On Codex no start skill gives the refine phase's write, so § Start the run
  refused every Codex lifecycle (its verb was never `refine`). A new § Enter
  the refine phase makes that write wherever the lifecycle's text gives no
  block for it; the start texts point there.
- A single verb's resume write (a refine command run at another phase) made a
  lifecycle a refine at `phase-0-resume`, and a run started outside the refine
  phase. § Start the run refuses a lifecycle at `phase-0-resume`, and the
  Claude refine commands skip their resume write in `MODE=lifecycle`.
- `refine-batch --action begin` accepted a standalone refine; it refuses any
  workflow that is not a start lifecycle (Decision 6).
- A follow-up hold left to `close` in an engineer lifecycle was used up on a
  close the commit step refuses (`start-workflow`). That close is refused
  before any write (in `refine-hold` itself since the second round); closing a lifecycle with no change is a known
  limit (below).
- The entry judgment (`PASS_ID` `none`) appended its classification note
  before the judgment refused a run with a pass open; it now checks the run
  first.
- In a lifecycle "every change declined" could not settle (no batch); it is a
  batch begun and abandoned. The recovery table restricts the edit row to
  passes with revisions, routes a decided batch to the rollback block (not
  the decision's, which needs `reject.txt` again) and sends an attempt that
  does not count to a fresh refine-verify; an agent copy lives in the batch
  directory, released with it; a row's dependency is stated in the direction
  the rollback applies it.

A second round of the Codex review found more, also fixed in the change:

- The agent copies sat in a folder inside the batch directory, whose release
  refuses a nested folder: the copies stayed on disk. They are now files of
  the batch directory itself, listed in `baseline.txt`.
- The refusals the runbook made were not the writers': `refine-hold --to
  close` refuses a lifecycle of a persona with a commit surface, whose next
  action no longer offers it, and a lifecycle pass with revisions settles
  only on its batch (`pass-settle` refuses one with none).
- § Enter the refine phase took any phase id and an ended lifecycle; it takes
  only the persona's refine phase and refuses a lifecycle whose terminal
  marker is set.
- The entry judgment's check let a run with a settled pass append its note
  before the judgment refused stale evidence; it now refuses a settled pass
  too.
- The Codex start skill's resume cleared a `recurring-finding` gate of an
  open run as a generic owner gate, the recovery row counted a
  `privacy-gate` skip as one that does not count, and the hold's close was
  stated for every lifecycle where a persona without a commit surface keeps
  its manual handoff; each is corrected.

The third and last round found two more, fixed as well: § Enter's and the
entry judgment's checks passed their value to `node -e` with no `--`, so a
value node reads as its own option (`-v`) ended the check with success; and
the hold's other refusals (a new run's start, a terminal write, the commit
with nothing to commit) still named `close` in an engineer lifecycle; the
writer's messages now take their destinations from one helper.

Recorded as known limits, each on a rarer path than those fixed (the owner
rule of 2026-10-25):

- A row recorded again after an interruption takes the tree as it stands
  then, edits made since to other files included (recorded with S3); a
  rejection of that row rolls them back too.
- A lifecycle in flight across the upgrade with a refine-verify pending and no
  refine run is not reconciled: its old attempt is settled and then refused as
  predating the pass.
- Batch tables are bounded by characters, not bytes: three passes of tables
  near the bound in a multi-byte script can exceed the workflow's frontmatter
  limit before the judgment.
- An exit (c) whose lifecycle finalize is interrupted leaves no `finalize_due`
  for the incomplete run; two lifecycle finalizes run at once can each write
  the run's note.
- A start lifecycle cannot be closed with no change: its commit step closes
  none, so the follow-up hold goes to critique, or the owner archives it.
- A commit hook that fails after the lifecycle's refine run completed and was
  finalized is not taken back into the refine phase, which starts no new run
  without a new critique: the fix is made by hand, and the commit's review
  binding asks for a critique of the change or the owner's acceptance.
- The engineer start command's own Phase 6 block, which an agent runs by hand
  only after the lifecycle's own checks, does not check the workflow type
  itself as § Enter the refine phase does.
- An agent-copy batch over a document outside the checkout, rejected
  entirely while an edit of another hand is kept in that document, cannot
  name the document in `kept.txt`, which takes repository-relative paths
  only: the rollback waits there for the owner.
- Designer's and founder's lifecycle declarations list neither
  `phase-4-refine` nor their other middle phases, so a lifecycle continuation
  reads that phase as unrecognized, as it reads the others.

**The ledger carry, and its limit.** The refine phase runs
`known-limits-reconcile` and `review-status` on both hosts. The lifecycle's
critique phase does not open the review ledger (only the critique command
does), so a lifecycle has none: a document's deferrable finding cannot be
written to Known limits there, and exit (b) is not open to it. The owner
decided (2026-12-19) to keep this slice to the refine phase and give the
lifecycle critique's ledger a slice of its own (S12).

**Tests.** The branches run once in bash
(`tests/persona-pipeline/test-bounded-refine-lifecycle.mjs`: a partial
rejection and its rollback, two batches rejected entirely and the cap gate,
a re-critique-only pass, an agent-copy baseline, the refusals above, the
Codex phase entry and the lifecycle's follow-up hold), with mutation cases
B17 to B26 for the critique's refusals; the happy
path runs in every shell on the large tier
(`tests/persona-pipeline/test-bounded-refine-lifecycle-e2e.mjs`), entering the
refine phase through the engineer start command's own Phase 6 block.

## Amendment 2026-12-20 — the critique phase of a start lifecycle (S12)

**Why.** S11 left the lifecycle's critique phase outside the review ledger: a
`/<persona>:start` lifecycle ran its critique as a skill, never through the
critique command's ledger blocks, so it had no carry for the refine phase, a
document's deferrable finding could not be written to Known limits there, and
exit (b) was not open to it. The owner gave that its own slice (2026-12-19).
Decision 6's sentence naming the limit now states the wiring, and ADR-0063's
Known limits on lifecycle critiques is amended with it (that ADR's history,
same date).

**One reference, six entries.** A host-neutral reference,
`core/skills/_shared/references/lifecycle-critique.md`, holds the blocks, in
S11's pattern: a position block, the entry, the review scope, the close and
one finishing block. The six start surfaces (three Claude start commands,
three Codex start skills) carry a generated entry (`start-critique-phase`)
that points to it; the founder's and designer's start commands gain a
`Phase 3 — Critique (recorded)` section for it. The critique command's
`critique-scope-prepare` and `critique-scope-close` regions are adapted, not
copied: the reference takes `<plugin-root>` and `HOST` as the bounded refine
reference does, and has no standalone Phase 2 routing.

**The stage.** A read-only `state.mjs lifecycle-critique-status` reports
where the phase stands, from the workflow file and the ledger
(`lib/review-scope.mjs` `lifecycleCritiqueStage`): `enter`, `scope`, `review`,
`reconcile` or `closed`, or a position that takes no write (`not-lifecycle`,
`autopilot`, `ended`, `owner-gate`, `refine-hold`, `refine-open`,
`other-critique`). A critique is in
progress when the phase holds the workflow and its last critique-run marker
follows the last note that ended a critique (the lifecycle critique's own
note, a refine run's or pass's, the owner's leave of a follow-up hold to
critique); the ledger's generation is this critique's only when it was opened
at the same marker count. A re-entry (a hold or an owner's decision left to
critique, a resume) is told from a critique in progress on both hosts; the
phase representation is kept: a designer's or founder's hold to critique
still writes `phase-1-discover`, which the reader counts as the critique
phase.

**One marker.** The entry is the critique's only `--verb critique` write; the
phase note names no verb. The entry block refuses at any stage but `enter` and
`closed`, and the engineer start command's own Phase 5 block makes no write
while a critique of the phase is in progress (a state.mjs without the reader,
or a workflow that is no lifecycle, writes as before).

**Scope, close, finish.** The scope is always the default profile's: the
engineer's `parallel-review` stays in the workflow's metadata, and the
standalone profile semantics are unchanged. Every reviewer gets the Known
limits list (S9) with the same privacy gate. The close names the ledger and
generation the scope printed, so a ledger replaced since refuses, and a
refused close leaves the generation open (the refine phase then reads no
carry). The finishing block checks the stage against the named ledger and
generation, runs `known-limits-reconcile --ledger --generation` (a failure
stops the lifecycle; its rerun retries against the same pair), settles the
phase's review attempt (a run's id read as the bounded refine's settle reads
it; a run that never launched keyed on the critique's marker count) and
writes the note, the critique's last write. The start phase boundary and the
start skills' intro say the critique phase that feeds refine settles there,
not at the boundary; the start resume sends a lifecycle at its critique phase
through the position block.

**The draft.** A designer or founder saves the draft to its output location
before the scope when that location is in the checkout; a draft kept in the
conversation or saved outside the checkout stays `recorded: false`, a stated
limit. A peer reads the checkout, so a saved draft reaches it as written: the
draft is saved there only when the privacy gate lets the deliverable travel as
it is, else kept unsaved or reviewed local-only.

**The peer review's findings (compose, 2026-12-20).** The Codex review of the
change found, and this slice fixed: a critique at a phase that does not feed
refine (the engineer's Phase 3 plan-verify) read as one to enter, now the
stage `other-critique`, and the start resume routes only the deliverable's
critique phase; the engineer's Phase 5 guard let every stage but three fall
through to a second marker, and now writes only at `enter`, `closed` and
where nothing applies, and stops on a stage it cannot read; the finish took
the agent's verdict over the one recorded for a run settled earlier, left an
earlier run of a review begun again pending, keyed a no-run attempt on its
reason (two attempts for one critique), discarded a no-run settle that
recorded nothing, and closed with no ledger named over a ledger it could not
read, each now refused; an owner's decision to critique again, its next step
cleared by a resume, is told by `decided_since` (the position's
`DECIDED=yes`); and the status captures run under `sh -e`. Concurrent
finishes and note text quoting a heading the stage reads are stated limits.

**The critique's own review (critique, 2026-12-20).** A second Codex review,
of the fixed change, found and this slice fixed: a rerun of the finish could
name another run than the one it settled as a conflict, or none, and close
past the conflict gate, so the finish now keeps its run in the text
directory (`finish-run.json`) and a rerun settles that run only; a run the
runner judged `failed` or `degraded` could never be finished, since the
verdict had to equal the agent's, so only a conflict must agree and the note
follows the recorded verdict; a no-run settle that recorded an attempt with
no outcome passed; a refine run's follow-up hold not yet taken read as
`enter`, now the stage `refine-hold`; the stage `commit` kept a stopped
commit from going back to the critique its recovery names, so the commit
phase now reads as `enter` and the entry moves the phase back, as the refine
phase's Phase 0 write does; the status read touched the ledger before it
knew a run was autopilot; and a saved draft would reach the later phases'
peers past the privacy gate, so a draft the gate keeps from travelling stays
unsaved. Kept as stated limits: a ledger damaged between the close and the
reconcile reads as no generation of this critique, so the review scope runs
again and may move that ledger aside; and note text quoting a marker or a
heading the stage reads.

**The re-review before the commit (critique, 2026-12-20).** The commit's
review binding held the change, since the fixes above came after the review,
so a third Codex review read the change as it stands. This slice fixed: the
reference gave the peer's launch in prose only, and a launch without
`--kind ensemble`, the workflow and the run id would leave the finish nothing
to settle, so it now has a dispatch block of its own, which the end-to-end
run uses; a commit that stopped right after a critique keeps the verb
critique (`beginCommit` moves only the phase), so it read as another
critique and its return was refused, and now reads as `enter`; the finish
kept its run before the settle had accepted it, so a run named wrongly could
not be corrected from the same directory, and it now keeps the run only once
the settle succeeded; the close checked no stage; a `VERDICT` of `conflict`
against a run recorded `failed` was told to use a verdict the block refuses;
the reference said the note follows the recorded verdict where only the next
action does; and the refine phase's `needs-critique` refusal after a critique
whose review was no completed synthesis had no route back named. Kept as
stated limits: a review begun again whose earlier run is settled `conflict`
only after the later run's finish; a launched run whose review attempt is
left unrecorded (the commit's review hold reads it as unknown); and a draft
kept unsaved for privacy beside an earlier phase's saved document, which the
ledger then records. The bounded refine reference gives its refine-verify
launch in prose too: the same gap, left to a change of its own.

**Known limits of this wiring.**
- A critique an older release ran in the lifecycle reads as one in progress
  (its marker, no note): the next critique there opens its scope without a
  marker of its own, and is recorded all the same.
- Two sessions entering the same lifecycle's critique phase at once can each
  note a marker (the next scope finds a critique the ledger never recorded,
  and is full), and two finishing it at once can each write its note.
- A note whose text holds a line that reads as a critique-run marker or as a
  heading the stage reads (quoted in a code fence, say) is read as that line.
- A draft that is no document in the checkout has no ledger: exit (b) is not
  open to its deferrable findings. One kept unsaved for privacy beside a
  document an earlier phase saved leaves the ledger recording that document.
- The finish reads the verdict of the run it settles only: an earlier run of
  a review begun again, settled `conflict` after the later run's finish, is
  passed over.
- A launched run's settle can commit its verdict with its review attempt left
  unrecorded; the commit's review hold reads that outcome as unknown.
- The engineer's Phase 3 plan-verify critique opens no ledger, and the
  standalone critique skill on Codex still opens none (ADR-0063).

**Tests.** The branches run once in bash
(`tests/persona-pipeline/test-lifecycle-critique.mjs`: the stage reader, the
six surfaces, recorded:false beside recorded:true, a refused close, a failed
reconcile and its retry, a scoped re-entry through a follow-up hold with a
rejected row's target withdrawn, a scope abandoned within the critique and a
re-entry with no refine record giving full, round 2's deferral refused for a
CRITICAL, a veto's and a contested finding, a ledger replaced between scope
and close with an old finding id refused, an older lifecycle with no ledger,
the designer's convergence with the ledger converged, the engineer's Phase 5
entry, an owner gate and autopilot, a verdict other than the recorded one, an
earlier run left pending, a finish that named no run corrected from the same
directory, a conflict against a run recorded failed, a stopped commit after a
critique and an unreadable ledger under an unbound finish), with mutation
cases L1 to L12
(`scripts/mutation-specs/lifecycle-critique.mjs`). The happy path runs in
every shell on the large tier
(`tests/persona-pipeline/test-lifecycle-critique-e2e.mjs`): a founder
document's critique entered, scoped, reviewed by a stub companion's run,
closed, reconciled, settled and noted, then the refine phase reading the
carry and closing with a known limit by exit (b).

## Implementation note 2026-12-20 — exit (b) after two batches rejected entirely (S13)

The S12 plan-verify (macro-plan-20261219T182704Z-e3e26e) found that the
bounded refine reference's limits proposal builder took its evidence from the
refine run's last settled pass alone, and refused a run that settled none
("not open with a settled pass"), although Decision 5 item 1 judges a run
stopped after two batches rejected entirely (Decision 6) on the critique that
fed it, and `limitEvidenceProblem` and `knownLimitsEvidence` already selected
that critique (implementation note of 2026-12-15). The owner's way to close
such a run with its deferrable findings as limits, exit (b), was closed by the
runbook, not by the rule.

The selection is now one function, `feedingCritique` in
`scripts/lib/review-scope.mjs` (of the workflow's critique attempts closed
with a completed synthesis, the one completed last by the run's start), which
both evidence checks call. `refine-run-status` reports it for an open run that
settled no pass, as `open_run.fed_by` (`{attempt, completed}`, or null; with
`fed_by_reason: critiques-unreadable` when the review attempts cannot be
read). The builder takes exit (b) with `pass` null and that attempt as its
evidence, and refuses, naming what to do, a run whose batches were not
rejected twice (settle a pass first), an unreadable review record (repair it)
and a run no critique fed (exit (c) with a follow-up).

Its review (review-20261219T235426Z-d15b07) found that the evidence checks
themselves accepted a run with no pass settled and no batch rejected: a
deferral could be recorded right after a run started. Both checks now require
the run's two batches rejected entirely (`no-settled-pass` otherwise), as
Decision 3 states exit (b) with no pass settled. The review also found two
mutation anchors the extraction moved (Q54, Q60 of
`scripts/mutation-specs/review-scope.mjs`, now on `feedingCritique`) and an
assertion that matched the source line Node echoes with a crash rather than
the builder's own message.

A second review (review-20261220T034520Z-427461) reproduced three more ways
to a wrong close or a stray limit, and each is fixed:

- The clear judged the evidence by selecting the feeding critique again, not
  by the attempt the applied decision names: with that attempt pruned from
  the review record and another critique completed before the run, the other
  one stood in for it and the gate cleared. The clear now passes the attempts
  its no-pass decisions name to `knownLimitsEvidence`, which reads
  `unavailable (evidence-not-the-decision's:<attempt>)` when the critique it
  selects is not that one.
- The builder proposed exit (b) at a gate that did not offer it (an open
  blocker after the two rejected batches leaves exit (c) alone), so the limit
  was written and deferred where the gate takes none. It now reads
  `refine-cap-status` and proposes exit (b) only while the run's pending
  refine-cap gate offers it, after a settled pass as well as with none.
- A local-only feeding critique was proposed, and its limit written and
  deferred, before the clear refused it (`evidence-local-only`); taking exit
  (c) then left the limit deferred. Its refine-verify
  (refine-verify-20261220T040829Z-1f0bc7) found the same for a local-only
  settled pass and for evidence with no reviewed tree. `refine-run-status`
  now names, for the open run, why the attempt its limits would rest on is
  no evidence the clear accepts (`evidence_problem`: pruned, local-only, no
  reviewed tree, or the record unreadable), and the builder refuses such a
  run before any write, with or without a settled pass.

It also found `knownLimitsEvidence` reading an unreadable review record as no
critique (`no-settled-pass`); it now reads `not-comparable
(critiques-unreadable)`.

A third review (review-20261220T042752Z-a71d18) found that a check made piece by piece
still let through what the clear refuses: evidence whose review was never
dated (a registration that failed), and a checkout with `core.filemode`
false. The builder now runs the clear's own judgment before anything is
written, `known-limits-evidence --precheck true`, which judges the evidence
as the clear does but neither compares the limit set each path holds (the
limits are not written yet) nor stops at a write still pending (the writer's
to finish); a refusal there writes nothing. This also refuses the stale
evidence the second review left as a limit. The same review found a limit
named for another document than the one its finding lies in written there
and the finding deferred; `review-limits-propose` now refuses it
(`wrong-path`).

Its refine-verify (refine-verify-20261220T050426Z-a474db) found the check
before the write judging one document only: limits in a second document were
refused, the first document's write read as a change outside its scope. The
check now judges, with the document about to be written, every document this
run wrote limits in, as the clear judges them together. A write a crash
stopped before its rename may leave its temporary file, which the check no
longer counts as a change: the writer removes it when the block runs again.

Tests (`tests/persona-pipeline/test-bounded-refine-rejected-limits.mjs`,
medium, in bash through the reference's blocks, on S12's lifecycle ledger): a
founder lifecycle whose critique ran on a stub companion, its refine phase
stopped at the cap gate after two batches rejected entirely, proposes the
limit on the feeding critique, writes and defers it, and clears the gate with
exit (b); a local-only critique and a gate offering exit (c) alone are refused
by the builder before any write; with the document changed after the critique
(`plan.md:unrecorded-change`), and with the decision's critique replaced by
another, the gate stays; with the critique's attempt gone from the record,
and with that record unreadable, the builder refuses before any write; a run
that settled no pass before two batches were rejected is refused.
`test-bounded-refine-documents.mjs` refuses a settled pass whose attempt has
no reviewed tree, and `test-refine-cap-ledger.mjs` holds the rule in process,
`wrong-path` among it. The scenario is split over three files
(`test-bounded-refine-rejected-limits.mjs`, `-refusals.mjs`, `-evidence.mjs`,
sharing `_bounded-refine-rejected-fixture.mjs`), each under the suite's
per-file bound; the first holds the close in one document and in two.
Mutation cases B27 to B37
(`scripts/mutation-specs/bounded-refine.mjs`) and Q70 and Q71
(`scripts/mutation-specs/review-scope.mjs`).

Known limits, on rarer paths than the ones fixed (the owner rule of
2026-10-25):

- The builder checks the gate and the evidence, and the evidence again under
  no lock: a change between its check and the write is the clear's to find,
  and leaves the limit deferred if the owner then takes exit (c). The writers it calls
  (`review-limits-propose`, `known-limits-write`, `review-limits-defer`) do
  not check the pending gate under the workflow lock, and a proposal may name
  a finding the gate does not list as a limit, whose decision the clear then
  does not bind. Both need a writer called outside the block or a
  `limits.json` naming a finding outside the gate.
- A write a crash stopped before its rename, followed by an edit of the same
  document before the block runs again: the check before the write does not
  compare a path with a write still pending, so the limit is deferred and the
  clear then refuses the edit; exit (c) leaves it deferred. The temporary
  file such a crash leaves is skipped by its exact name, with no test of its
  own.
- A finding recorded at an absolute location whose path ends in another
  document's (`/checkout/sub/plan.md` for `plan.md`) may be deferred in that
  other document; critique records artifact-relative locations, so only a
  hand-written location reaches it.
- The feeding critique is selected by its completion time as the review
  record holds it; a calendar-invalid time there (a hand-edited record) is
  read as JavaScript normalizes it.
- Exit (b) with no pass settled still needs a critique recorded before the
  run; a first run with none has no evidence, and the builder says so.

## Amendment 2026-12-21 — Decision 6: the batch under interactive continuation (ADR-0074, W1b)

**Why.** ADR-0074 Decision 3 passes refine's choice of findings and its one
confirmation per pass for engineer, where a refine-verify reviews the code,
and lists this amendment in its Decision 7, item 5.

**What changed.** Decision 6 states when the confirmation passes and what
stays recorded. The batch's record, its rollback and every refusal are
unchanged: only who gives the accept differs.

**How it is built.** The decision block of `bounded-refine.md` takes
`CONTINUED`. `yes` goes with accept alone, and the block reads the claim
(`continue-claim --op status --check-executor true`): it must be this
session's, for `phase:phase-6-resolve`. A phase the owner's answer or a resume
led to holds no such claim, so its batch is asked about. The founder's and the
designer's block has no such value.
