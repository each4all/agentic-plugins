# ADR-0073: A bounded interactive refine loop — a pass budget with an owner gate, known limits in the deliverable, and one confirmation per pass

## Status

Accepted (2026-12-05)

## Context

On 2026-12-05 the owner ran `/founder:start` end to end on a real venture
plan (docket C193 to C197; the trial's friction record, items R10, R13 and
R15). The refine phase did not converge:

| pass | findings addressed | resolved | new findings the pass's own fixes made |
|---|---|---|---|
| 1 | 15 | 6 | — |
| 2 | 16 | 3 | 4 MAJOR, 1 regression |

The loop ended only in the third round, when the owner, at a
`recurring-finding` gate, said "fix
the core, record the rest". No rule said where "the rest" goes, so the agent
invented a section of the plan for it. Inside the same lifecycle, refine
Step 2's before→after confirmation for each unit-economics or gate change
came to about 15 confirmations, and the agent batched them against the rule.

Each persona's refine runbook loops the same way today:

- **engineer** and **founder** refine loop "until no new findings emerge",
  with no pass bound. A recurring finding stops the loop on the owner gate
  `recurring-finding`, whose owner decision is "fix it now, or defer it".
- **designer** refine bounds its loop at "default 2, hard cap 3" passes and
  then pauses for an owner decision. The bound is in the runbook only:
  ADR-0042 SD4 item 5 says "until findings converge", with no bound.
- No runbook says where findings that remain open at the end go, and none
  batches the confirmations.
- The document review ledger
  (`persona-pipeline/files/scripts/lib/review-scope.mjs`) defers a finding
  only when a critique closes a generation (from round 2) and at the autopilot
  critique cap. Refine records no deferral.

The same shape was met under autopilot as C176, and is bounded there:
ADR-0063 § Critique convergence caps a subtask at 3 critique rounds, and
ADR-0072 Decision 2 turns the open MAJOR findings at that cap into known
limits listed in the commit and pull request bodies, while a CRITICAL, a
recurring, a contested or a veto finding still parks the lane on
`critique-cap`. ADR-0072 says "Interactive engineer use is unaffected: both
rules apply under an autopilot run only." Interactive refine has no recorded
bound: the engineer and founder loops have none, and the designer's lives in
its runbook, pauses without a stored gate, and says nothing of what happens to
the findings it leaves open.

The owner rule of 2026-10-25 (fix defects on a frequent, natural path;
document rare cases as limits), cited by ADR-0063 and ADR-0072, already says
what a finding past a bound should become.

Two facts constrain the mechanism. The owner gates are an enum,
`VALID_WORKFLOW_OWNER_GATES`, in the persona state script generated from
`persona-pipeline/files/scripts/state.mjs`, and the orchestrator copies the
engineer's gate list into
`plugins/orchestrator/adapters/claude/autopilot/codes.mjs`
(`ENGINEER_OWNER_GATES`), which
`tests/plugin-shape/test-autopilot-enum-parity.mjs` holds equal. A new gate is
therefore a persisted-format change in four release packages: engineer,
founder, designer and orchestrator. And the persona-pipeline region that
records refine's ledger carry (`refine-scope-record`) is generated into each
persona's `commands/refine.md` only: `/<persona>:start` runs the refine skill
in place and does not reach it, so the lifecycle needs wiring of its own.

This is a new ADR rather than an amendment of ADR-0072. ADR-0072's subject is
the engineer path under autopilot and the development path of this
repository; interactive refine across three personas is a different subject,
and the amendment would have to retitle it. ADR-0072's sentence about
interactive use stays true: this ADR changes none of its decisions.

## Decision

### 1. A refine run has a budget of two passes

1. **A pass** is one batch of revisions applied to the deliverable, its local
   verification, and its refine-verify synthesis (peer or local-only),
   settled once as a review attempt (C163 A1a). The count advances when, and
   only when, a pass's synthesis is settled. A peer retry, or a resumed
   settle of the same attempt, is not a new pass. A batch is *pending* from
   its first edit until its settle or its rollback, and no other batch is
   applied while one is pending:
   - a batch whose refine-verify failed after the edits stays pending: its
     synthesis is retried on the same edits (a completed local-only
     synthesis counts), and no new edit is made meanwhile;
   - a batch the owner rejects entirely (Decision 6) is rolled back and
     spends no pass;
   - a batch interrupted before its settle is resumed from what is
     recorded: one the owner has not yet decided has its batch table shown
     again; one whose row decisions are recorded continues from them, to its
     rollback or its refine-verify, without asking again. The owner may
     instead abandon an undecided batch, which is a rejection of every row,
     with the rollback rules of Decision 6. Either way it is settled or
     rolled back before anything else is edited;
   - when no revision is left to apply and only a re-critique is needed (a
     designer finding the owner accepted, which counts as closed only after a
     re-critique with it deferred converges, Decision 2), the pass is that
     re-critique alone, settled like any pass. It has no batch: it is opened
     as re-critique-only, skips Decision 6's confirmation and goes straight
     to its verification, and its settle records whether the re-critique
     converged. That record is the designer's convergence evidence, which the
     completion predicate still requires (item 4): a run whose last settled
     pass is a re-critique that did not converge does not complete on it. A
     pass that has a batch records no convergence of its own. *Amended
     2026-12-06 (K-2): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-06--the-refine-run-record-and-the-re-critique-only-pass-s2-k-2).*
2. **A refine run** is one standalone `/<persona>:refine`, or one refine
   phase of a `/<persona>:start` lifecycle. Each refine run, each pass and
   each pending batch has a stable identity, recorded durably and
   independent of peer attempt ids and of the ledger's `R<generation>`
   entries, with the run's pass count, its count of batches rejected
   entirely, and whether its final-pass grant (Decision 3) is open or spent.
   These are read from that record, never from the agent's memory, so they
   survive a resume. The record is the workflow's own: its `refine_runs`
   field, beside its review attempts. A run's id is `rr-<UTC time>-<hex>`,
   and a pass's is the run's id with `.p<n>`. Neither is derived from an
   attempt or from a text directory. A pending batch is kept on its pass in
   the same record, with the pass's id and `.b` (Decision 6). *Amended
   2026-12-11 (where the pending batch is kept):
   [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-11--the-pending-batch-and-its-rollback-s3).*
   - A pass is opened before its batch's first edit, and keeps its id until
     it is settled or rolled back. Opening again while it is open returns
     it, so a resume opens nothing new. No pass opens while an owner gate is
     pending, nor past the budget without the final-pass grant. Every write
     that acts on the open run names that run, so a delayed or replayed call
     never opens a pass in, or ends, a newer run.
   - A pass settles once, keyed on its id. Its evidence is the review
     attempt that counts, attached to it: a closed refine-verify attempt of
     the refine phase that is a completed synthesis, begun after the pass
     opened and listed after the last attempt the review record held when it
     opened. A run that launched counts with a usable answer (`passed`,
     `concerns` or `conflict`), or `unavailable` when its peer was never
     reached (its CLI not found, or not logged in), so the synthesis was
     made locally. An attempt for which no run launched counts only when its
     reason says a local-only synthesis was made: `local-only` or
     `privacy-gate` (`skipped`), or `peer-unavailable` (`unavailable`, the
     peer not found before any run); a skip with no reason given, or the
     owner's, does not. The step that settles a pass requires its synthesis
     note either way. A run that launched and then failed otherwise leaves
     the pass open, and its synthesis is retried on the same edits. No pass
     opens while the review attempts cannot be read, since none could be
     recorded to settle it. An attempt is the evidence of one pass only. So
     a rerun of the settle, a resumed settle, or a local-only retry from a
     fresh text directory, whose new attempt is offered for the same pass,
     counts nothing more.
   - The pass is settled before the step that settles its review releases
     what it kept (its text directory, with the run's result and the
     subject, and its operation directory) or makes any terminal write. An
     interruption between the two then leaves the pass open with its inputs,
     never a closed attempt beside an open pass whose inputs are gone.
   - The pass count is the number of settled passes. The final-pass grant is
     opened and spent as Decision 3 says, and a run ends once, `complete` or
     `incomplete`, with no pass open. Only refine's dedicated `refine-cap`
     writer opens the grant or ends a run `incomplete`.

   *Amended 2026-12-06 (where the record is kept): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-06--the-refine-run-record-and-the-re-critique-only-pass-s2-k-2).*
3. **Reset.** A new refine run starts at zero. A resume of the same run
   resets nothing. While a gate this decision sets is pending, no new refine
   run of that workflow starts: the gate is resolved first. A new budget
   starts only when refine is reached again through a new critique, after
   Decision 3's exit (c) took the workflow elsewhere (a route to decide or
   investigate, then compose and critique again): the owner chose that at
   the gate. A start while a refine run is open resumes it; a start after a
   run ended incomplete opens a new run only once a critique begun after
   that end has closed with a completed synthesis. A refine run that started
   before this decision shipped has no recorded count: its first pass
   settled under this decision is its pass 1, and a refine-verify attempt
   begun before that pass opened is not its evidence. *Amended 2026-12-06
   (the record's reset rules):
   [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-06--the-refine-run-record-and-the-re-critique-only-pass-s2-k-2).*
4. **Completion.** A refine run completes, at any pass, only when the
   *completion predicate* holds: no blocker and no deferrable finding
   (Decision 2) is open, or every deferrable finding open has been written to
   Known limits at an exit that allows it; and, for the designer, the
   convergence predicate of ADR-0042 SD4 holds with a known limit counted as
   closed. An open blocker prevents completion whether or not it is new.
   Refine judges what is open from its last settled synthesis; where the
   document ledger lists a finding that synthesis confirmed fixed, the
   synthesis decides for refine and the ledger keeps its own rule (the next
   critique judges the fix).
5. **The budget is two passes.** After pass 2's synthesis, a refine run whose
   completion predicate does not hold sets the owner gate `refine-cap`
   (Decision 3). It is set earlier, after any settled pass, when every open
   blocker is one no pass can fix (a re-rendered screen the owner has to
   supply, a claim that needs investigating), with exit (c) only: another
   batch would change nothing. Minor findings (Decision 2) never set it.
6. **Interactive only.** The budget applies to interactive refine on both
   hosts, in all three personas. Under an autopilot run (Claude only, and only
   the engineer, the one persona with `dispatch_target`), refine behaves as it
   does today, `refine-cap` is never set, and the bound is ADR-0063
   § Critique convergence with ADR-0072 Decision 2. Every writer of the
   refine-run record (item 2) is inert there and writes nothing.
   A standalone refine on a verb-chain workflow records its passes on both
   hosts, by one reference each persona ships
   (`core/skills/_shared/references/bounded-refine.md`), and `finish-verb`
   refuses to close a refine whose run is still open. The refine phase of a
   `/<persona>:start` lifecycle records its passes by the same reference, on
   both hosts, once the phase's own write has made the workflow a refine (where
   the lifecycle's text gives no block for that write, as on Codex, the
   reference's own phase write makes it; a lifecycle whose commit step began,
   or that a single verb's resume moved to `phase-0-resume`, starts no run): every
   pass, the last included, settles there and none at the phase's boundary,
   and the run's end is recorded as a note, the lifecycle making its one
   terminal write at its end. With no active workflow
   on Codex the bound is kept by prose alone and nothing is recorded. *Amended
   2026-12-16 (the standalone wiring): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-16--the-standalone-refine-on-both-hosts-s10).*
   *Amended 2026-12-19 (the lifecycle wiring): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-19--the-refine-phase-of-a-start-lifecycle-s11).* *Amended
   2026-12-06 (the record's writers): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-06--the-refine-run-record-and-the-re-critique-only-pass-s2-k-2).*

### 2. At the budget, open findings are blockers or deferrable

A finding open after a settled pass is one of three kinds:

1. **A blocker**, which no rule of this decision turns into a known limit:
   - a finding that changes the verdict (Decision 4), of any severity;
   - a protected finding: a CRITICAL, a recurring finding, one a peer
     contested, or one a persona veto raised (the designer's accessibility
     gate, the founder's regulatory or safety gates), as in ADR-0072
     Decision 2 item 2;
   - a failing check the deliverable requires (for the engineer, a failing
     test; for any persona, a verification its runbook makes required);
   - for the designer, an accessibility gate verdict of `FAIL`, a
     `CONDITIONAL` whose remediation is vague, deferred or unowned, or a
     re-critique flagged UNVERIFIED because the re-rendered screen is
     unavailable. A new designer MAJOR is not a blocker for being new: it is
     a blocker only on one of the grounds above, and otherwise deferrable,
     the convergence predicate counting it closed once it is a known limit
     (Decision 1 item 4).
2. **Deferrable**: an open MAJOR that is not a blocker. Deferrable findings
   become known limits (Decision 5) at the exits that allow it.
3. **Minor**: an open MINOR or SUGGESTION that is not a blocker (a MINOR that
   changes the verdict, or one a peer contested, is a blocker). These never
   set `refine-cap`; they
   stay as refine leaves them today (reported in the note, addressed at the
   owner's choice in Step 1), and may be listed as known limits.

"Never a known limit" means never by this decision's rule. The owner can still
accept a protected finding through an existing gate's own exits: the
`defer` answer of `recurring-finding`, or acceptance as a known limit at
`critique-cap`. A finding so accepted is written to Known limits as an
*accepted* entry (Decision 5 item 1). An accepted entry does not make the
completion predicate hold by itself: it counts as closed for the predicate
only when it does not change the verdict, and for the designer an accepted
accessibility veto finding never counts as closed, and any other accepted
entry counts as closed only once a re-critique with the finding deferred has
converged. This is the existing rule that deferring a finding does not make a
refine converge.

### 3. The owner gate `refine-cap`

`refine-cap` is a stored owner gate every persona can set; no capability
gates it. It is recorded with the heading `### Refine cap reached`, the anchor
`refine-cap` and the next step `owner-decision`, and leaves the workflow open.
It is recorded before any further edit to the deliverable. Refine's Owner
decision step resolves it with one of three exits:

- **(a) Final pass.** One more pass, at most one per refine run, so a refine
  run never settles more than three passes. The pass fixes the blockers a
  pass can fix (verdict-changing and protected findings, failing checks, a
  designer `FAIL` or unowned remediation) and nothing else; every deferrable
  finding goes to Known limits. The grant is spent when that pass settles; a
  final batch the owner rejects entirely leaves it open. This is the default
  when a blocker is open that a pass can fix.
- **(b) Close with limits.** No further pass: every deferrable finding goes to
  Known limits and the refine run completes. Allowed only when the
  completion predicate then holds (Decision 1 item 4), which rules out any
  open blocker and, for the designer, an unmet convergence predicate. The
  evidence is the run's last settled synthesis, or, when no pass settled
  (the owner rejected every batch, Decision 6), the critique that fed the
  refine run, and it must be about the artifact as it stands: when a
  rollback kept an edit that evidence never reviewed (the record lists the
  edits a batch rejected entirely kept, until a later pass settles,
  Decision 6), or a required check has not passed on the artifact as it
  stands, exit (b) is unavailable and exit (c) remains. *Amended 2026-12-11
  (how a kept unreviewed edit is known): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-11--the-pending-batch-and-its-rollback-s3).*
  Writing the limits themselves (the document's
  `## Known limits` section, or the structured record) is not a revision:
  the evidence rule does not apply to that write, which Decision 5 item 5
  tells apart from every other change, and the next review receives the
  section (Decision 5 item 6). *Amended 2026-12-11 (the limits write told
  apart): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-11--the-known-limits-section-and-its-evidence-s4-k-3).*
  This is the default when no blocker is open.
- **(c) Route.** The workflow leaves the refine run for `/<persona>:decide`
  (two or more remediation directions), `/<persona>:investigate` (a
  load-bearing claim is unverified, including a designer re-critique that
  needs a re-rendered screen the owner has to supply), or a follow-up the
  owner names, a `runtime:consensus` round the owner runs on a contested
  finding among them (ADR-0067 Decision 8 proposes that round for a conflict
  gate in decide, critique and investigate, never in refine, and this
  decision does not extend it). The refine run ends incomplete. The clear
  records the destination as the next step and, inside `/<persona>:start`,
  moves the lifecycle's position to it, so a resume continues there and
  never re-enters the capped refine phase. A follow-up outside the lifecycle
  leaves the workflow open on the next step `owner-decision`, naming the
  follow-up, with no terminal write; inside `/<persona>:start` its position
  is that hold, not the refine phase. The owner leaves the hold with a
  decision recorded on the workflow: back to critique, from which a new
  refine run with a new budget may follow; to the commit, with the override
  below; or to closing the workflow. Inside an engineer `/<persona>:start`
  (a persona with a commit surface) the hold is not left to a close: the
  lifecycle's commit step does not yet close one with no change, a known
  limit, so the owner leaves it to critique or archives the lifecycle; a
  persona without one closes it as its manual handoff (K-1). *Amended 2026-12-19 (S11):
  [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-19--the-refine-phase-of-a-start-lifecycle-s11).* An incomplete refine run is not
  committable by default: the commit surface refuses a workflow whose last
  refine run ended incomplete until a later refine run completes, or the
  owner says otherwise in a decision recorded on the workflow. The surface
  judges the last refine run that ended. It refuses too while any refine run
  has a pass open (its edits unreviewed, or its batch pending), whatever run
  ended before it, and no decision of the owner's lifts that; it refuses as
  well when the record of runs, the owner's decision or the code limits
  record cannot be read. While a commit it admitted is in progress, no
  refine run or pass opens, no run ends and no limit is written; that is
  read from the workflow's phase, so it holds only while nothing else
  rewrites the phase during the commit. A refine's resume or a verb's
  finish run in another process on the same workflow moves it on, after
  which a pass can open whose edits the commit takes unreviewed, or a limit
  be written that its body does not list: two processes on one workflow at
  once, which the interactive flow does not do, a known limit of this
  decision. It refuses a new commit only, never a recovery
  of commits already made or a close without one: so commits made by hand
  with the workflow's trailer after an incomplete run are recovered, and
  their bodies list no limits, a known limit of this decision. A workflow
  file that cannot be read (a record's key given twice among them) is no
  hold: nothing reads it, a recovery included, until it is repaired. It
  refuses before the commit's first write, under the workflow's lock; a
  refusal commits and stages nothing and leaves the workflow as it was,
  though the review comparison before it may add unreachable objects to
  git's store and, given a landing branch, fetch it (its remote-tracking
  ref and `FETCH_HEAD`). The owner's decision is a record bound to the incomplete run
  and its end time, written with a note in the workflow body by the owner
  alone, and refused under an autopilot run; an autopilot run that meets
  the refusal stops for the owner.
  *Amended 2026-12-13 (what the commit surface judges, and the owner's
  decision): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-13--the-code-limits-record-and-the-commit-hold-s6).*

After the final pass settles, refine judges again. When the completion
predicate holds, with the deferrable findings written to Known limits, the
refine run completes, with no second gate. Otherwise it is incomplete and
`refine-cap` is set again with exit (c) only; no second final pass is
granted.

**One gate at a time.** A workflow holds one owner gate at a time, so the
gates refine can meet are judged in order, each only after the one before it
is cleared: `scope-routing`, then `recurring-finding`, then `refine-cap`. Each
clear returns to this order, and to the completion predicate, before any
further edit. Refine sets no conflict gate: a finding the refine-verify peer
contests is a blocker (Decision 2), and at the budget exit (c) offers its
consensus round.

**Recurring findings.** A recurring finding stops the refine run on
`recurring-finding` wherever it is found, at the ledger carry before any edit
or after a pass's synthesis, and that gate is resolved before the budget is
judged. Its exits keep their meaning, with the budget applied:

- *Fix it now* applies the fix in the next pass, when a pass can fix it; a fix
  no pass can make (one the owner has to supply) is exit (c). With a pass of
  the budget left, it spends that pass. After pass 2 with the grant open,
  choosing it is choosing exit (a) of `refine-cap`, the final pass, with no
  second gate to ask it; the grant is spent, as always, only when that pass
  settles. With the grant spent, the run has no pass left, and the choice
  becomes exit (c), a follow-up.
- *Defer* writes the finding to Known limits as an accepted entry, and refine
  returns to the completion predicate: the run completes when it holds,
  continues while passes remain, and otherwise sets `refine-cap`.

**The gate's writer.** Refine's own writer judges, sets and clears the gate,
and every rule below is held there, on a workflow of its own persona only. The judgment after a settled pass (or at
a stop, two batches rejected entirely) is the one point that completes a
run, says a pass is left, or sets a gate; the generic end of a run refuses
to complete it once its final pass is granted, after two batches rejected
entirely, or with a gate of the run recorded. A completion whose limits
cannot yet be proved waits for them while a pass is left, and with none left
sets the gate with exit (c). It reads the owner's
classification of every finding open in the synthesis of the latest settled
pass, which it names: one row per finding with the facts that make it a
blocker, deferrable or minor, in the deliverable form of the persona (a code
change only with a commit surface, the post-code form only for the
designer). It refuses a row whose stated kind its facts contradict; the
exits offered derive from those rows and from the run's record, never from
counts the agent states, in this order: batches rejected entirely (exit (b)
when it is allowed, and (c)), every open blocker one no pass can fix ((c)
only), then the budget ((a), (b) when allowed, and (c) with the grant
unused; (c) only once it is spent). A required check recorded failed on the
working tree is a blocker a pass can fix; the gate stores the checks it
judged failed, and its clear judges again with those, so a check recorded or
the tree edited since moves no exit. A CRITICAL always changes the verdict.
Inside an open refine run
`recurring-finding` is set by that judgment and answered by the same writer,
which maps *Fix it now* and *Defer* onto the budget as above (*Fix it now*
is refused on a finding no pass can fix: the owner defers it, and while it
changes the verdict the judgment routes the run, exit (c); it answers the
finding on the pass its gate was judged on, so one that recurs on a later
settled pass is the owner's again); the generic writers refuse it there, and no pass
opens while either gate of the run is pending. A deferral stays a limit to
prove for the rest of the run, whether or not a later classification lists
it again, and a deferred finding that changes the verdict, or that a later
classification says changes it or holds as a blocker of another kind (a
peer contesting it, a veto), stays a blocker, and one it lists at another
severity than the owner accepted is the owner's again, and one once
deferred as verdict-changing stays a blocker; a code deferral writes its
accepted entries, of the gate's findings only and each at its finding's
severity, in the same write. Each gate stores its id, the pass it was judged on and the
classification it read: a clear reads that classification, and is refused
when the judgment no longer gives that gate (the record edited, the run
moved on); a replay of a resolved clear with the same resolution (its exit,
route, follow-up, handoff and resolution texts) changes nothing, and any
other is refused. Exit (b), and a completion with limits, are refused until
every deferrable finding has a limit written in this run (a deferred code
limits entry of its severity, or the accepted entry of the owner's deferral;
for a document, an applied refine-cap decision whose entry in the section
still holds the severity and statement it wrote, or an accepted entry of the
finding's severity, one entry per finding, and
one evidence reading of Decision 5 item 5 over every document; for the
designer's post-code deliverable, one list item naming each finding in the
deferred note's section of the owner's handoff text) and every check the classification requires is
recorded passed on the working tree as it stands; not yet provable, the
writer says what is missing and writes nothing. A designer completion needs
no accessibility `FAIL` and positive convergence evidence, a converged
re-critique or the gate's `PASS` or `CONDITIONAL`, and a deferral counts as
closed only once a re-critique settled after it has converged. Exit (c) ends
the run incomplete, clears the gate and moves the position in one write:
inside `/<persona>:start` to the declared phase of the verb routed to (the
engineer's `phase-1-brainstorm-decide` or `phase-1-brainstorm-investigate`,
the founder's and the designer's `phase-1-discover`), or for a follow-up to
`phase-8-refine-cap-hold`, which every persona declares. The follow-up's
hold is left once, by the owner, to critique (back to the declared critique
phase, the engineer's `phase-5-review`), to the commit (the engineer's only;
the owner's decision to commit is recorded in the same write, and the direct
decision is refused while the hold stands) or to closing; no new refine run
starts while it stands. Without a commit surface the close is a manual
handoff: no convergence-gated publish follows an incomplete run, the
lifecycle ends at `handoff-complete`, which no other writer sets, no other
terminal write ends the workflow while the hold stands, and the
handoff reports it closed, never `publish-needed`. Every action is
interactive: the judgment writes nothing where autopilot applies (the
engineer on Claude), and the owner's resolutions are refused under any
autopilot run, on either host. *Amended 2026-12-15 (the
gate's writer): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-15--the-refine-cap-gates-writer-s8).*

### 4. A finding that changes the verdict

A finding changes the verdict when its correction would change the
deliverable's recommended next action, a required acceptance check, or a
blocking precondition. Per persona:

| persona | the verdict | changes it, for example |
|---|---|---|
| engineer | merge readiness against the accepted requirements | a failure on a supported primary path; a security or trust-boundary defect; a missing test the required behavior rests on |
| founder | the chosen direction, the go/no-go call, the conditions for proceeding | a corrected number that crosses a viability threshold; the outcome of a regulatory or safety gate |
| designer | primary-flow acceptance, the accessibility gate verdict, a required remediation | a barrier on the primary flow; a remediation that is missing or unowned |

A CRITICAL always changes the verdict. Each open finding's classification is
recorded with the outcome now, the outcome if corrected, and the evidence: in
the pass's batch table (Decision 6) for the findings the batch addresses, and
in the pass's synthesis note for every finding open after the pass, those its
refine-verify found included. A standalone refine, which has no batch table,
records them in its synthesis note alone. A doubtful case counts as changing
the verdict: it is fixed, not deferred.

### 5. Known limits live with the deliverable

1. **Documents** (founder plans, briefs and canvases; designer specs): a
   closing section `## Known limits` (a localized label may follow in
   parentheses), one entry per limit, holding a stable id, the severity, a
   one-line statement, why it does not change the verdict, and the condition
   to revisit it. An *accepted* entry (Decision 2), a protected finding the
   owner accepted at another gate, states instead its actual effect on the
   verdict and names the gate and the owner's decision that accepted it (a
   resolution of that gate the workflow records, checked for every accepted
   entry the section holds after a write, the ones already there included).
   Every entry's id is
   `K-<n>`, numbered by a counter the section carries, so an id is never
   reused in that document by any workflow; where the document ledger holds
   the finding, its ledger finding id, with the ledger's own id, is kept in
   the record of the write, and the ledger's deferral reason cites the `K-<n>`
   id. The section closes the document: nothing follows it. The saved
   artifact carries no discovery labels (the existing rule), in the section's
   fields, its label and the entries already there. A document that opens
   with a byte-order mark is refused. The writer reads and writes the section
   only in its own form, one line per field: a section in any other form (a
   hand edit, entries out of id order included), a CRITICAL entry not
   accepted, a heading named Known limits at another level or spacing, as a
   Setext heading (one running over two lines included), with a run of
   symbols, pictographs or keycaps before it (an emoji, `⚠️ Known limits`,
   `1️⃣ Known limits`, a dash or a colon after the run included, `⚠️ —
   Known limits`) or after it, punctuation but a parenthesis included
   (`Known limits ℹ️`, `Known limits ℹ️:`), each run set aside
   before the normalization below, which turns `ℹ️` into a letter; the
   name is also matched with the run before it in place, so `Ⓐ.` still
   marks a section number), with a section
   number before the name (digits, a Roman numeral up to XXXIX or a letter,
   marked as one by punctuation after it, `7.`, `1)`, `7:`, `7 :`, `7 -`,
   `II.`; digits with a letter, `7a`, in each of these forms but before a
   colon or a dash alone; a dotted form,
   `A.2`, `A.2a —`; parentheses, `(1)`, `( 7 )`; or a section sign, `§7`, `§7 —`), a
   run of punctuation or symbols ending it (`:`, `.`,
   `...`, `!`, `;`, a dash), its two words joined or hyphenated, or a character a reader does not
   see in it (a Unicode format or other default-ignorable character: a
   zero-width space or joiner, a soft hyphen, a direction mark, a variation
   selector), the name compared after compatibility normalization (a
   full-width digit is a digit), nested in a list item or a quote, or a
   second one,
   anything after the section, a duplicate id, an id at or above the counter,
   a field holding a control or separator character, a byte-order mark, a
   lone surrogate, a comment delimiter or a discovery label, a ledger binding
   whose ids are not strings, a label whose entity or backslash escape decodes to a
   parenthesis, a bare CR and mixed line endings are each refused, the
   document left as it is, and a document whose end does not take a closing
   section (an unclosed fence) is refused before any write. The section is
   written after the document's text with one blank line between them; the
   write owns the run of blank lines that ended the document, from its first
   line break, and keeps blank runs inside the text and trailing spaces on its
   last line. A bare number or letter before the name (`3 known limits`,
   `A known limits`), a word that is no such numeral (`Mild: known
   limits`, a numeral past XXXIX, `XL.`, and an acronym, `CLI:`, `CD.`,
   `MIX.`), digits with a letter before a colon or a dash (`3D: Known
   limits`), seven digits or more, a section number before `;`, `,` or in
   brackets (`7;`, `[7]`), words after its punctuation (`Known limits: memory and speed`)
   and a label in parentheses that does not close at the end of the name
   (`Known limits (memory) and performance`) make another heading, which the section is written after. The
   name is matched in time linear in the heading, the compatibility
   normalization before it aside (the platform's, not linear on a long run
   of combining marks, run once on each part of the name). A
   field holds at most 1000 characters, a label 80, the section 200 entries,
   each of the two regions a write records (the text from where the
   document's text ends to its end, before and after the write, the blank
   run before the section included) 16384 characters, so a document ending
   in a longer blank run is refused too, and the record 400 keys per path;
   past them the write is refused. *Amended 2026-12-11 (the
   ids, the form): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-11--the-known-limits-section-and-its-evidence-s4-k-3).*
   *Amended 2026-12-12 (accepted entries already in the section, the
   byte-order mark, the refusals stated here): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-critique-of-the-known-limits-write-and-its-evidence-s4).*
   *Amended 2026-12-12 (the heading's other forms, the blank run the write
   owns, the size bounds): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-third-critique-of-the-known-limits-write-s4).*
   *Amended 2026-12-12 (the heading's other forms and other headings, the
   regions' bound): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-fourth-critique-of-the-known-limits-write-s4).*
   *Amended 2026-12-12 (the heading's other forms and other headings, the
   match in linear time): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-fifth-critique-of-the-known-limits-write-s4).*
   *Amended 2026-12-12 (symbols after the name, keycaps and a dash after
   the symbols before it, the normalization's time): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-sixth-critique-of-the-known-limits-write-s4).* Where the document ledger
   exists it records each limit as deferred, severity kept, its reason citing
   the `refine-cap` resolution, so the limit no longer counts as open; this is
   a ledger writer of its own, beside a critique's close and the autopilot
   cap, at any round (Decision 8). Its decision is recorded in the ledger
   before the section is written (the critique it judged, the refine run,
   the exit, its evidence and each finding's key), its evidence checked
   against the refine-run record then and again when it is applied. The
   evidence is real: the run's latest settled pass and its attempt, or, with
   no pass settled, the critique attempt whose synthesis completed last
   before the run started (by its completion time), as the workflow's
   review record lists it; a run
   that ended `incomplete` has none, nor has one with a pass open (a
   rollback in progress included), nor one whose rollback since that pass
   kept an edit to the document that no synthesis reviewed (Decision 3); and
   it covers only findings raised by a critique that closed before the run
   started. A finding the bound
   critique reopened is not deferred again on it. The section's write for
   the decision carries the decision's id, holds each decided entry as
   decided and replaces or removes no accepted entry, or is refused; the
   decision is applied after it, by that write only while the section
   holds its entries as decided, only while that critique is still the last
   closed one with none opened or run since; otherwise it is withdrawn, and
   the entries whose text that write changed for it under this ledger, which
   nothing else holds, are removed or rewritten as accepted (an entry it
   bound or listed unchanged is not its own). A replay of an interrupted write completes a removal the
   ledger decided, or a write for a decision, only while that decision
   stands and its entries are still as decided. A later critique that
   restates such a limit leaves it deferred at its severity; one that names
   its `K-<n>` (shown as `limit` in the critique's scope) in a `reopen`,
   reports it CRITICAL or flags it `veto` or `conflict` opens it, and one
   that resolves it resolves it. After each critique's close the reconcile,
   bound to the ledger and generation that close recorded, settles what an
   interruption left, takes out each entry of those the known-limits record
   still traces whose text a refine-cap decision's write last changed and
   still reads as written, whose limit was reopened or resolved or whose
   decision was withdrawn (never a MINOR, not-MAJOR or already-deferred
   entry its write listed; one rewritten since is kept and reported), and
   lapses a limit whose entry the section no longer shows as decided, its
   finding open again, before any commit or handoff; a section it cannot
   read, a rewritten entry, a lapse, a removal it cannot decide, or a
   ledger unreadable or replaced stops the handoff (ADR-0063 *Deferral in
   the ledger*). The writer stays inert under an autopilot run (Decision
   1), so the reconcile there, bound and judging as it does interactively,
   writes nothing; what it cannot read stops the critique, and when a limit
   made interactively was reopened or resolved and its entry still shows,
   or would lapse, it exits non-zero naming the owner gate, and the
   critique goes no further until the owner reconciles it interactively;
   the critique's finalize under the run refuses to end the loop while that
   holds. Both cover the entries the record still traces: the record drops
   its oldest applied writes past either bound, a decision's write as any
   other, and an entry whose write was dropped is no longer the reconcile's
   to remove (history, known limits). *Amended 2026-12-13 (the decision record, the reader, the
   reconcile): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-13--the-refine-cap-limit-in-the-review-ledger-s5).* A MINOR or SUGGESTION listed as a limit
   leaves the ledger unchanged. An accepted entry leaves the ledger as the
   accepting gate's own rule leaves it (accepting at `critique-cap` leaves the
   ledger as it is, ADR-0063 § Critique convergence).
2. **Code** (engineer): one structured record holds the limits (id, severity,
   statement, reason, revisit condition), and both the Phase 7 commit driver
   and the landing pull request helper read it, as they read the critique
   outcome's `deferred_at_cap` today. It is rendered in the refine or critique
   note under `### Known limits (deferred)`, in the commit body and in the
   pull request body, one line each, as ADR-0072 Decision 2 item 3. A
   standalone `/engineer:refine` that completes with limits leaves its
   workflow active, with the next step `commit` and no terminal marker, so
   the Stop hook does not archive it before `/engineer:commit`, which needs
   an active workflow, reads the record. A pull request opened by hand
   carries the list only when its author copies the commit body, a known
   limit of this decision. The record is a workflow record of its own, apart
   from the critique outcome, bounded at 64 entries and 24 KiB and rendered
   in full; an entry keeps its id once given, and a removed one is not
   reused. Its section in the commit body has its own heading, `Known limits
   deferred at the refine cap (ADR-0073):`, after the critique cap's and
   never merged with it by finding id. An entry the owner accepts at the gate
   is recorded by the gate's clear in its own write. A record this reader
   cannot read refuses the commit and keeps the workflow open.
   *Amended 2026-12-13 (the record, its bounds and its heading):
   [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-13--the-code-limits-record-and-the-commit-hold-s6).*
3. **Designer post-code revisions**: the designer has no commit surface. Its
   limits go to the refine note's `### Known limits (deferred)` and to the
   handoff text the owner carries to whoever commits the code.

   In every form, an entry carries the fields item 1 names, an accepted
   entry its effect on the verdict and the gate and decision that accepted
   it.
4. **Durability.** Limits are written (the artifact's section, or the
   structured record) before the gate clear that makes the deliverable's
   completion runnable. A rewrite after an interruption updates the entry with
   the same id and adds no duplicate. The document written is a regular file
   in the workflow's own checkout (the root it records, on its branch; with
   no git, inside that root), reached through no symbolic link, outside git's
   directory (whatever its name, under `--separate-git-dir`, and however its
   path is spelled: a directory on the path that is git's by device and
   inode is git's, compared as exact integers, and a git directory whose
   file system reports no inode is compared by spelling only; a directory
   that cannot be compared stops the write, which a replay of a recorded
   write keeps pending) and
   the state homes; the writer is inert under an autopilot run.
   A write of the section is recorded
   before the file is replaced and acknowledged after, so an interrupted write
   is completed from its record, once the record proves against the file. A
   file that is neither the text the write was made from nor the text it
   writes, nor closes on the section it writes, a concurrent edit of the file
   (its bytes or its mode), a document
   that can no longer be reached (renamed, removed or unreadable), and, for a
   write not yet in the file, a mode changed since it was recorded, an
   accepted entry whose resolution the workflow no longer records, a
   replacement the file did not take (its directory refusing the temporary
   file) and an
   acknowledgement the record cannot hold withdraw the write: the file is
   left as it stands, the ids the write issued stay issued, and the key
   bindings it made are let go. A write withdrawn because its file is
   neither version and does not close on the section it writes keeps a binding it made (to an id it issued fresh, or a
   new key bound to an entry already there) whose whole entry, the list item
   a CommonMark reader takes for it (one opening on the bold id, however its
   marker is spaced or numbered, the id escaped or formatted inside the
   bold, or the bold alone inside an emphasis or a link; a bold broken over
   two lines renders no id) with every line of it, the file's
   closing section holds exactly as the write made it and once (an edit
   elsewhere in the section or above it since, the whole file's line endings
   changed); a copy of the entry outside the section is no evidence either
   way. Out of the writer's form, the closing section runs from its one
   top-level heading to the next top-level heading of its level or above, a
   byte-order mark before the document set aside. Every other withdrawal
   lets go of every binding it made, whatever the file holds (a replay reads
   the document to judge it, the accepted entries' resolutions included, but
   only this withdrawal compares the entries with the ones the write made), and
   so does a hand edit of the entry's own lines: a retry then adds a second
   entry for that finding, a known limit. A write already in the file, the section it
   wrote closing the file whatever edit was made above it since (the blank
   run before it included), is
   acknowledged, or, while the record has no room for that, stays pending;
   it is never withdrawn, nor is one whose file or directory cannot be read
   for now (its permissions, a directory on its path that cannot be
   compared with git's; one gone from its path meanwhile is a document that
   can no longer be reached). An edit above the section that leaves a text the
   writer no longer reads (mixed line endings, a bare CR, a byte-order mark
   put before it) is such an edit: the start of the section's line is found
   in time linear in the text, and the CommonMark parse that confirms its
   heading takes the parser's own time, quadratic on a long run of spaces,
   as every read of the document does; a text that ends in the section only inside a block left open (an
   unclosed fence) does not close on it. The record of the writes (the workflow's
   `known_limits` field) keeps per path the high-water mark of the ids issued
   and the key each entry was written under, and each write as an operation;
   past 32 operations, 96 KiB or the room the frontmatter's bound leaves, the
   oldest applied operations are dropped and counted, never a pending one nor
   the per-path marks (a refine-cap decision's write is dropped as any other,
   Decision 5 item 1), and a record this reader cannot use is never
   overwritten. The acknowledgement of a new write is sized before the file is
   replaced, at the revision it will be written at and with room kept below
   the bound, so a write the record could not acknowledge is refused before
   it; a write already in the file needs no such room. The write being
   acknowledged is never the one dropped to fit the record. A temporary file
   a failed write made is removed. *Amended 2026-12-11 (the write protocol):
   [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-11--the-known-limits-section-and-its-evidence-s4-k-3).*
   *Amended 2026-12-12 (what withdraws a write, the acknowledgement's size,
   the target and the record stated here):
   [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-critique-of-the-known-limits-write-and-its-evidence-s4).*
   *Amended 2026-12-12 (the bindings a withdrawal keeps):
   [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-third-critique-of-the-known-limits-write-s4).*
   *Amended 2026-12-12 (the whole entry in the closing section as the
   evidence, the withdrawals that read no file, git's directory by identity):
   [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-fourth-critique-of-the-known-limits-write-s4).*
   *Amended 2026-12-12 (the entry as a list item, the section's end, a
   directory that cannot be compared kept pending, the other withdrawals):
   [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-fifth-critique-of-the-known-limits-write-s4).*
   *Amended 2026-12-12 (the entry's id inside an emphasis or a link, a bold
   over two lines, a directory gone from the path):
   [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-sixth-critique-of-the-known-limits-write-s4).*
   *Amended 2026-12-13 (a refine-cap decision's write dropped as any other):
   [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-13--the-refine-cap-limit-in-the-review-ledger-s5).*
5. **Review binding (K-3).** A limits write made after the last synthesis
   leaves ADR-0069's review binding as it is. Before exit (b) closes a
   refine run with limits, the evidence that the only difference between the
   tree the run's last settled pass was reviewed on and the tree now, in the
   workflow's own checkout (the root it records), is that run's writes of the
   section recorded
   in a second after the review's registration began, in their order, is
   read, proved byte for byte for each path, over every path the two trees
   differ in as ADR-0069's manifest reads them (submodules shown, the state
   homes left out), and the full limit set each artifact must hold, read from
   the tree compared, not the live file. The run named must be the workflow's
   latest. The tree now is the working tree hashed again file by file, from
   an index that carries no stat data, so the stat data git trusts hides no
   change; it is hashed with the checkout's `core.ignoreCase` and with case
   kept, and two trees that differ (a file folded into
   another by case, an ignore rule matched but for case) are not comparable,
   as is a file read back other than that tree holds. A write recorded and not yet made on
   an artifact, a path that is not UTF-8, `core.filemode` false,
   `core.symlinks` false with a symbolic link in either tree, a git
   configuration or attributes override in the environment, and an attribute
   on any path of either tree, read before and after the capture, under which
   git stores other bytes than the file holds (a clean filter, a filter driver
   named "unspecified" included, `ident`, a working-tree encoding, whatever
   its value but unspecified) make the evidence not comparable; an accepted entry the workflow records no resolution of leaves
   it. An adjacent content edit, an edit before the write, a
   hand edit inside the section, an edit in another file and a change of a
   file's mode or type each leave that evidence, and exit (b) is then
   unavailable. Where the evidence cannot be read (its review attempt pruned or
   local-only with no tree, no git) it is unavailable, never assumed. A commit
   surface for documents, when one exists, applies the same carry. *Amended
   2026-12-11 (K-3): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-11--the-known-limits-section-and-its-evidence-s4-k-3).*
   *Amended 2026-12-12 (the manifest, the second, the captured limit set,
   masking settings, the latest run, the tree hashed again): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-critique-of-the-known-limits-write-and-its-evidence-s4).*
6. **Later reviews.** Critique and refine-verify receive the list, their
   local reviewers as their peer; plan-verify does not. A finding that
   restates an entry is not new. One that shows the entry's verdict judgment
   was wrong is reported as reopening that entry, the review records the
   reopening against the id, and a reopened limit is judged again as a
   blocker or deferrable. An entry is named by a qualified id, its document's
   path with its `K-<n>` (a code limit, its `K-<n>`), since a `K-<n>` is
   unique within one document only, and a document's entry is never matched
   by its K-id alone (a code limit, the one record's, is named by it). The list is read from the deliverable's own records (each
   document's section, the review ledger's refine-cap limits, the code
   limits record; a limit kept only in a note, as the note states it), and
   one a source of it cannot be read for, or with a limit the reconcile has
   yet to settle, is sent as incomplete, never as empty. A limit a review
   note reopened is listed as reopened, not as a limit, until a refine
   removes it or a critique judges it again. A critique records a reopening of a limit the review ledger holds
   as that finding's reopening (K-4); every other reopening, and every one a
   refine-verify reports, is recorded in the review's note, the finding open
   again, and a refine-verify's goes to the next critique to judge. A code
   limit so reopened stays in its record, and in the commit and pull request
   bodies, until the refine run that wrote it removes it (an accepted one is
   not removed). A limit sent to a
   peer passes the same privacy gate as the artifact it belongs to (the
   founder's genericization included). *Amended 2026-12-15 (the list, the
   qualified id, where a reopening is recorded):
   [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-15--the-known-limits-in-review-prompts-s9).*
7. A known limit opens no gate of its own, as in ADR-0072 Decision 2 item 3.

### 6. One confirmation per pass inside a lifecycle

Inside `/<persona>:start`, refine Step 1's confirmation (which findings to
address) stays as it is. Step 2's confirmation of each change becomes one
confirmation per pass, after the batch is applied and before refine-verify. It
shows a table with, for each finding: its id and severity; fix or limit, with
the Decision 4 classification and its evidence; the change made; the
before→after of every non-trivial change (unit economics, a gate-relevant
claim, a primary flow, a shared component, a non-trivial diff); and its gate
impact. The table names rows that depend on one another. A re-critique-only
pass (Decision 1 item 1) has no batch and no table: it skips this
confirmation and goes straight to its verification.

In an engineer refine phase that interactive continuation entered (ADR-0074
Decision 3), this confirmation and Step 1's pass without the owner: the batch
is begun, its rows and its table are recorded as below, the table is shown,
and the accept is taken only while the session holds the claim of that phase.
Rejecting or abandoning a batch stays the owner's, and so does every
confirmation of a founder's or a designer's batch. *Amended 2026-12-21 (the
pass under continuation): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-21--decision-6-the-batch-under-interactive-continuation-adr-0074-w1b).* *Amended 2026-12-06
(K-2): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-06--the-refine-run-record-and-the-re-critique-only-pass-s2-k-2).*

The owner accepts the batch or rejects rows. Rejecting a row is a rollback:

- it reverts to the pass's baseline, taken before the batch was applied
  (git for code; for a document without a git baseline, the agent's copy
  until the helper C195 tracks lands);
- rows that depend on a rejected row are rejected with it;
- an edit made between applying and confirming that belongs to no rejected
  row is kept;
- refine-verify reviews the surviving batch, and the engineer's commit
  manifest and scope targets are reconciled with it (a path whose every
  change was rejected leaves them unless another change touched it).

The batch is recorded so that whose edit is whose, and what the owner
decided, never rest on the agent's memory:

- It is begun before its first edit, with its baseline: for a deliverable in
  a git checkout, the commit and the working tree as a tree object, the
  workflow state directories left out; otherwise the agent's copy. Each row
  is recorded once its edits are made, with the rows it depends on (rows
  applied before it) and, for git, the working tree after it. The table is
  recorded when it is shown, with the working tree then: an edit made after
  it belongs to no row.
- The owner's decision names the rows rejected, none accepting the batch, or
  abandons it. A decision is recorded once; the same decision again changes
  nothing and another is refused. An abandon of a batch whose table was not
  shown takes every edit since the baseline.
- For git, a rejected row's edits are what changed between the tree before
  it and the tree after it, and the rollback takes each rejected row out,
  latest first, by a three-way merge of each path the row changed, every
  row rejected or not: an edit made since in another part of a file, or in
  another file, or after the last row was recorded, is kept. Where an
  edit's owner cannot be proved, no file is written, the batch stays
  pending with its decision recorded, and each such path is shown, with every
  rejected row that changed it: an edit
  since that overlaps the row's own change (a shared hunk); a file the row
  created or deleted that changed since; a binary file changed on both
  sides, or one git does not text-merge (the `binary` or `-merge`
  attribute, or a merge driver other than `text`); an entry that is not a regular file on every side, a path below a
  directory that is a symlink included; a path a rejected row changed whose
  staged content differs from HEAD, whether or not a write is left there; a
  path the record cannot hold, among those a rejected row changed or, for a
  batch rejected entirely, those it keeps; a `.gitignore` or `.gitattributes`
  a rejected row changed, since what git sees and how it reads every other
  path then changed with it (the rollback then plans nothing); a file the
  rollback would delete as a rejected row's new one that last changed before
  the batch began (its inode change time, which a rename or a copy sets) and
  holds no bytes a rejected row deleted (a move), since a change to what git
  ignores outside the tree uncovered it;
  HEAD moved since the baseline (drift, as on a resume). The rollback runs
  again once each is resolved; where the owner resolves it by restoring the
  rejected rows by hand, keeping every other edit, the agent reports that, as
  below. The rollback accepts the report only where it refused, never for a
  path the record cannot hold or a staged edit, and still makes the writes it
  can prove, unless what git ignores or how it reads a file changed, when it
  makes none.
  Files are compared, merged and written in the form the working tree holds
  them: a side the batch captured is taken as git checks it out, so a file is
  written only in a form the checkout had, and a conversion git would make
  differently reads as a change.
- Before its first write the rollback records its plan: the working tree it
  read, each path as the plan read it, and the one it makes. Interrupted
  after some of its writes, it
  completes from that plan without asking again: a path as the plan left it
  is done, a path as the plan read it is written, and any other is a
  conflict. Each write checks first that its file is still as the plan read
  it, and replaces the file whole, keeping the file's own permissions.
- For the agent's copy, the agent restores the rejected rows, keeping every
  other edit, and reports it; so does the agent of a git batch when the
  repository no longer holds a tree or commit the batch recorded, since
  whose edit is whose can no longer be proved, or after a refusal the owner
  resolved by hand.
- The commit manifest drops a path only when the rollback left it as HEAD
  has it. The review ledger's refine attempt withdraws each rejected row's
  target it did not list when the batch began, so a rejected fix never makes
  its finding read as recurring; the ledger is read before any file is
  written.
- A batch rejected entirely records the paths that differ from its baseline
  after the rollback, edits no synthesis reviewed, which make exit (b)
  unavailable until a later pass settles (Decision 3). A batch partly kept
  records none: its pass's refine-verify reviews the tree as it stands. The
  pass settles only once its batch is accepted or its partial rollback is
  done, and only on a refine-verify begun after that.
- After the second batch rejected entirely, the record opens no further
  pass in the run, of either kind.
- No review attempt of a pass is recorded while its batch is neither
  accepted nor rolled back, nor, in a lifecycle, for a pass with revisions
  that has no batch: the pass's settle refuses before it records one, since an
  attempt begun before the tree its refine-verify reviews is not the pass's
  evidence and, recorded under the pass's key, would refuse every later settle
  of it, and a pass with no batch was confirmed by no one. A rejection names at
  least one row; one that names none is refused, never read as an
  acceptance. *Amended 2026-12-19 (S11):
  [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-19--the-refine-phase-of-a-start-lifecycle-s11).*

*Amended 2026-12-11 (the pending batch and its rollback):
[history](history/0073-bounded-interactive-refine.md#amendment-2026-12-11--the-pending-batch-and-its-rollback-s3).*

When the owner rejects every row, no pass is spent, and the run's count of
batches rejected entirely, which is recorded durably (Decision 1 item 2),
goes up by one; a final batch rejected entirely leaves the grant open. The
second batch rejected entirely in the same refine run, at any pass, ends the
loop on `refine-cap` whatever the pass count, with exits (b), when allowed
(its evidence as Decision 3 says), and (c).

A standalone `/<persona>:refine` keeps its confirmation of each change, and
no batch begins on it. In a lifecycle the owner declines every change of an
open pass through its batch, begun and abandoned before any row: a batch
rejected entirely. *Amended 2026-12-19 (S11):
[history](history/0073-bounded-interactive-refine.md#amendment-2026-12-19--the-refine-phase-of-a-start-lifecycle-s11).*
Under
autopilot the ceremony passes automatically, as today (ADR-0063 D4).

The lifecycle's refine phase reaches the batch confirmation, the budget and
the ledger carry through the bounded refine reference (Decision 1 item 6), in
its lifecycle mode; each persona's start text points there, and the refine
phase reads the review ledger's carry (`known-limits-reconcile`,
`review-status`) on both hosts as a standalone refine on Codex does. *Amended 2026-12-19 (S11):
[history](history/0073-bounded-interactive-refine.md#amendment-2026-12-19--the-refine-phase-of-a-start-lifecycle-s11).*

The lifecycle's critique phase that feeds its refine phase (the engineer's
Phase 5, the designer's and founder's Phase 3) opens and closes the review
ledger as the critique command does, on both hosts, through a lifecycle
critique reference each persona's six start surfaces point to: its entry
notes the critique run's one marker, `critique-scope` opens the generation
(with the default profile's scope; the engineer's `parallel-review` stays in
the workflow's metadata), every reviewer gets the Known limits list,
`critique-close` records the synthesis, and one block then runs
`known-limits-reconcile` bound to that close, settles the phase's review
attempt and writes the phase's note, which names no verb, so a critique notes
one marker. A refused close records nothing and the lifecycle does not go on;
a reconcile that fails after a close stops the lifecycle, and its rerun
retries against the same ledger and generation. A `conflict` verdict ends on
its gate before the refine phase, which reads the carry. A read-only
`state.mjs lifecycle-critique-status` tells each step's stage, so a re-entry
(a follow-up hold or an owner's decision left to critique, a resume) is told
from a critique in progress, on both hosts, with the phase representation
kept (a designer or founder hold to critique still writes
`phase-1-discover`). A deliverable that is no document in the checkout (a
draft kept only in the conversation, or saved outside the checkout) stays
`recorded: false`: its findings cannot be deferred to Known limits there, so
exit (b) is not open to them (a known limit); a designer or founder saves the
draft to its output location before the scope when that location is in the
checkout and the privacy gate lets the deliverable travel as it is (a peer
reads the checkout). The reference launches the review's peer with a block
of its own. The finishing block keeps the run its settle accepted, refuses a
conflict the run's record does not hold or a recorded conflict under another
verdict, a review run of the phase still pending, and an unbound
finish over a ledger the critique did not record. A commit that stopped after
the critique reads as a return to it. The engineer's Phase 3 plan-verify critique opens no ledger (a
known limit). Under autopilot the critique phase runs as before. *Amended
2026-12-20 (S12):
[history](history/0073-bounded-interactive-refine.md#amendment-2026-12-20--the-critique-phase-of-a-start-lifecycle-s12).*

### 7. Durability and rollout

1. **Order.** `refine-cap` is recorded before any further edit to the
   deliverable, and known limits are written before the clear that makes
   completion runnable (Decision 5 item 4).
2. **Once only.** Each pass is settled once, each final-pass grant is spent
   once, and each batch's rejection is counted once. The owner's row
   decisions are recorded, with the count of batches rejected entirely, in
   one write before the rollback starts. A rerun of a settle, a gate set, a
   gate clear, a row decision or a limits write after an interruption
   changes nothing already recorded and records no duplicate.
3. **Recovery.** Interrupted after a pass's settle, a resume judges that
   pass as refine would have, the gate order and the completion predicate
   first (Decision 3), and sets `refine-cap` only when that judgment does.
   Interrupted after the gate set, a resume shows the pending gate, as an
   owner gate is shown today.
   Interrupted after a final-pass grant, a resume runs that pass without
   asking again; a grant whose pass never settled is not spent. Interrupted
   with a batch pending, a resume resumes or abandons that batch (Decision 1
   item 1) before anything else; a rollback interrupted after its decision
   was recorded is completed from that record, without asking the owner
   again. The second batch rejected entirely is
   recovered from the recorded count, not from the pass count.
4. **Readers first.** Every reader of `refine-cap` (each persona's gate enum,
   the orchestrator's copy, resume and preflight display) ships in the same
   release as any writer, or before it. A machine whose two hosts carry
   different versions over one state directory may meet a gate its older
   reader rejects; the release notes say so, and a pending `refine-cap` is
   cleared before a downgrade.
   The same holds for the code limits record and the commit hold (Decision
   5 item 2, Decision 3 exit (c)): a release that does not know them
   carries the records unread, so its Phase 7 driver commits a held
   workflow and drops the limits from the body. The release that adds the
   readers wires no writer into a runbook; it is installed on both hosts
   before any later release wires one (the refine runbook's limits write
   and note, the gate clears' accepted entries), and that later release
   requires, as its minimum engineer version, the one carrying the readers.
   The release that wires the standalone refine is that later release: it
   requires engineer 0.47.0 and orchestrator 0.51.0 on both hosts. *Amended
   2026-12-16 (the standalone wiring): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-16--the-standalone-refine-on-both-hosts-s10).*
   *Amended 2026-12-13 (the readers of the code limits record and the
   commit hold first): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-13--the-code-limits-record-and-the-commit-hold-s6).*

### 8. Scope

This decision changes interactive refine in the three personas, through the
persona-pipeline sources and each persona's authored refine text. It does not
change autopilot behavior, ADR-0072 Decisions 1 to 3, `recurring-finding` or
`critique-cap`, beyond what Decision 3 says about how they meet the budget and
one stop Decision 5 item 1 adds: under an autopilot run a critique does not
end while a refine-cap known limit made interactively is outstanding or would
lapse, or its section cannot be read; the owner reconciles it interactively.
*Amended 2026-12-13 (the autopilot stop on outstanding limits): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-13--the-refine-cap-limit-in-the-review-ledger-s5).*

On acceptance, two ADRs are amended to match (ADR-0070), in the change that
implements this decision:

- **ADR-0063**: add `refine-cap` to its gate enums, the policy enum of
  `awaiting_owner.gate` in D4 and the stored engineer workflow enum in D6,
  and state its resolution semantics there: it is never set under autopilot,
  and a pending one makes the autopilot preflight refuse, as any owner gate
  does. Its § Critique convergence ledger rule, which gives deferral to a
  critique's close from round 2 and to the autopilot cap, gains the
  `refine-cap` resolution as a third writer, at any round, for MAJOR
  findings, and its reader (K-4) (Decision 5 item 1). These add to ADR-0063
  without reversing it: an amendment. *Amended 2026-12-13 (the reader):
  [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-13--the-refine-cap-limit-in-the-review-ledger-s5).*
- **ADR-0042 SD4 item 5**: a refine that ends at this decision's exit (c) ends
  without converging, and one that ends at exit (b) converges only with its
  known limits counted as closed, so the item's "until findings converge" is
  no longer operatively accurate for the loop's bound. That portion is
  superseded (README § Amendments vs Supersedes, partial supersedure): the
  owner's acceptance change sets ADR-0042's status to name ADR-0073 for the
  SD4 item 5 loop bound only, and marks the item, its heading kept, with a
  pointer here. The convergence predicate stays ADR-0042's, with Decision 1
  item 4's reading of a known limit as closed; the runbook's "default 2, hard
  cap 3" gives way to this decision's budget.

### Left to the implementation

These are mechanics; the invariants above bind them. *Amended 2026-12-15
(the gate's clear flags and the position exit (c) moves to, decided in
Decision 3): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-15--the-refine-cap-gates-writer-s8).*
*Amended 2026-12-15 (the reviewer prompt text, decided in Decision 5 item
6): [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-15--the-known-limits-in-review-prompts-s9).*

- The baseline helper for documents without git (C195).

*Amended 2026-12-19 (how the refine phase of `/<persona>:start` reaches the
ledger carry and the batch confirmation, decided in Decision 6):
[history](history/0073-bounded-interactive-refine.md#amendment-2026-12-19--the-refine-phase-of-a-start-lifecycle-s11).*

## Consequences

**Positive**:

- In the trial, the loop would have stopped after pass 2 on one owner
  decision, rather than in its third round on `recurring-finding`. A
  granted final pass can still be followed by a gate (a recurring finding,
  or `refine-cap` with exit (c) only), never by a fourth pass. The
  owner's "fix the core, record the rest" becomes a gate exit rather than an
  improvisation.
- About 15 confirmations in the trial's refine phase become one per pass;
  Step 1's confirmation remains, so the saving is in Step 2.
- Findings left open have one place per persona, and later reviews stop
  reporting them again as new.
- The designer's runbook-only bound becomes the shared, recorded rule.

**Negative**:

- MAJOR findings past the budget ship as known limits, the cost ADR-0072
  Decision 2 already accepted under autopilot.
- A stored gate is a persisted-format change in four release packages, with a
  rollout order to keep (Decision 7 item 4).
- Whether a finding changes the verdict is a judgment. The batch table makes
  it visible, and doubt resolves toward fixing, but a wrong call ships a
  limit that should have been fixed until a later review reopens it.
- A row rejection now has rollback rules, and documents without git depend on
  the agent's copy of the baseline until C195 lands.

**Neutral**:

- Autopilot behavior is unchanged but for one stop: under an autopilot run a
  critique does not end while a refine-cap known limit made interactively is
  outstanding or would lapse, or its section cannot be read (Decision 5 item
  1). ADR-0072 Decisions 1 to 3, `recurring-finding` and `critique-cap` are
  unchanged. *Amended 2026-12-13 (the autopilot stop):
  [history](history/0073-bounded-interactive-refine.md#amendment-2026-12-13--the-refine-cap-limit-in-the-review-ledger-s5).*
- A standalone `/<persona>:refine` keeps its confirmation of each change; only
  the lifecycle batches.

## Alternatives Considered

- **Amend ADR-0072.** Rejected: its subject is the engineer path under
  autopilot and this repository's development path. Interactive refine in
  three personas is a different subject, and the amendment would retitle the
  ADR. Its interactive-use sentence stays true.
- **A runbook-only stop, recorded in phase notes**, as the designer's bound
  pauses today. Rejected by the owner: a resume would depend on reading
  notes, while the pauses the lifecycle already records for an owner's
  judgment (a decide conflict, a recurring finding, a request that belongs
  elsewhere) are stored gates.
- **Reuse `recurring-finding`.** Rejected: the findings open at the budget
  need not recur, and that gate's wording and exits would mislead.
- **Defer automatically at the budget, as ADR-0072 Decision 2 does.**
  Rejected for interactive use: the owner is present, and the trial's best
  outcome came from the owner's decision.
- **A budget of three passes, or of one.** Rejected: in the trial pass 2
  already made more findings than it cleared, and a single pass leaves no room
  to fix what its own revisions break. Three remains reachable through exit
  (a).
- **Confirm before applying.** Rejected by the owner: the before→after the
  owner asked for is the edit actually made, and a plan table can differ from
  it.
- **Keep code limits in a tracked document.** Rejected by the owner: ADR-0072
  Decision 2 already carries them in the commit and pull request bodies, and
  one place per kind of deliverable is the point.
- **Gate on severity alone (any open MAJOR blocks).** Rejected: a MAJOR
  that does not change the verdict would still block, so the loop would go on
  whenever a pass leaves a MAJOR open, as pass 2 of the trial did.
  Deferrability, not severity, decides.

## History

The records behind this decision, in [the history file](history/0073-bounded-interactive-refine.md):

- 2026-12-06, amendment: [the refine-run record and the re-critique-only pass (S2, K-2)](history/0073-bounded-interactive-refine.md#amendment-2026-12-06--the-refine-run-record-and-the-re-critique-only-pass-s2-k-2)
- 2026-12-11, amendment: [the pending batch and its rollback (S3)](history/0073-bounded-interactive-refine.md#amendment-2026-12-11--the-pending-batch-and-its-rollback-s3)
- 2026-12-11, amendment: [the Known limits section and its evidence (S4, K-3)](history/0073-bounded-interactive-refine.md#amendment-2026-12-11--the-known-limits-section-and-its-evidence-s4-k-3)
- 2026-12-12, amendment: [the critique of the Known limits write and its evidence (S4)](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-critique-of-the-known-limits-write-and-its-evidence-s4)
- 2026-12-12, amendment: [the third critique of the Known limits write (S4)](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-third-critique-of-the-known-limits-write-s4)
- 2026-12-12, amendment: [the fourth critique of the Known limits write (S4)](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-fourth-critique-of-the-known-limits-write-s4)
- 2026-12-12, amendment: [the fifth critique of the Known limits write (S4)](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-fifth-critique-of-the-known-limits-write-s4)
- 2026-12-12, amendment: [the sixth critique of the Known limits write (S4)](history/0073-bounded-interactive-refine.md#amendment-2026-12-12--the-sixth-critique-of-the-known-limits-write-s4)
- 2026-12-13, observation: [the Known limits counter and the review ledger (S4b)](history/0073-bounded-interactive-refine.md#observation-2026-12-13--the-known-limits-counter-and-the-review-ledger-s4b)
- 2026-12-13, amendment: [the refine-cap limit in the review ledger (S5)](history/0073-bounded-interactive-refine.md#amendment-2026-12-13--the-refine-cap-limit-in-the-review-ledger-s5)
- 2026-12-13, amendment: [the code limits record and the commit hold (S6)](history/0073-bounded-interactive-refine.md#amendment-2026-12-13--the-code-limits-record-and-the-commit-hold-s6)
- 2026-12-15, amendment: [the refine-cap gate's writer (S8)](history/0073-bounded-interactive-refine.md#amendment-2026-12-15--the-refine-cap-gates-writer-s8)
- 2026-12-15, amendment: [the Known limits in review prompts (S9)](history/0073-bounded-interactive-refine.md#amendment-2026-12-15--the-known-limits-in-review-prompts-s9)
- 2026-12-16, amendment: [the standalone refine on both hosts (S10)](history/0073-bounded-interactive-refine.md#amendment-2026-12-16--the-standalone-refine-on-both-hosts-s10)
