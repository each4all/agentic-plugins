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
