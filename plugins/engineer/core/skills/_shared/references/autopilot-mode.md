# Autopilot mode (engineer, Claude only)

[ADR-0063](../../../../../../docs/adr/0063-autopilot-fresh-session-driver.md)
adds an owner-launched driver that runs one engineer command per fresh
`claude -p` process and decides the next step from durable state. This file
holds the rules those commands follow while they run under it, and the owner
gates they record in either mode. It is the one copy; the "Autopilot mode"
paragraphs in the verb commands, `/engineer:commit`,
`presentation-protocol.md` and `ensemble-protocol.md` point here.

**Codex:** autopilot mode is Claude-only (ADR-0063 D9). The owner gates below
are host-shared state; the autopilot rules do not apply on Codex.

## When it is on

When `AGENTIC_AUTOPILOT` names an autopilot run
(`autopilot-YYYYMMDDTHHMMSSZ-xxxxxx`). An empty or malformed value is off, so
an accidental global export changes nothing.

A runbook never tests the variable itself. Each verb's Phase 0 runs, before
any write:

```bash
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" autopilot-preflight \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" || exit $?
```

and `/engineer:commit` runs it with `--surface commit`, whose rules differ.

- **Interactive, no owner gate:** it prints nothing, and the command runs as it
  always has.
- **Autopilot:** it prints a banner beginning `Autopilot run <run-id>` that
  lists the rules below for that surface. Follow them for the rest of the
  command.
- **Autopilot with an owner gate set:** it refuses (exit 1) before anything is
  written. Stop: only the owner resolves an owner gate.
- **Interactive with an owner gate set:** it prints the gate, its pointer, how
  it is resolved, and the clear command. Put that to the user before the
  command continues.

A worker's scripts come from the installed plugin (`AGENTIC_ENGINEER_ROOT`),
while on a directory marketplace the command text can come from a newer
checkout. A script without these subcommands fails the Phase 0 line before any
write; the driver must also check that the installed engineer carries them
(ADR-0063, implementation note S3+S4).

## Ceremony gates auto-pass

| ceremony | interactive | autopilot |
|---|---|---|
| presentation-mode prompt (`presentation-protocol.md` § Offering the Choice) | ask once | do not ask; present in batch |
| "Recommended: X. Proceed?" | ask | proceed with X |
| decide: wait for the user to choose a direction | wait | no CONFLICT: the recommendation is the direction, at the synthesis's confidence |
| compose: plan approval, confirmation between code tasks | ask | the driver's: it runs the next step only on HIGH confidence |
| critique → refine MINOR / SUGGESTION pick (`/engineer:critique`) | the user picks | carry CRITICAL and MAJOR only; from the subtask's second critique, CRITICAL and frequent-path MAJOR only (§ Critique convergence) |
| end-of-verb Active Next-Action Proposal | shown; the user runs the next command | still shown, and recorded as `next_step`; the driver decides |
| commit subject (`/engineer:commit`) | the user confirms | the worker writes it from the plan (`subject_rule`); a type or scope that does not fit the change is refused (ADR-0028 §P6) |

## What a step never does under autopilot

- **Write the terminal marker from a verb.** A verb ends with
  `state.mjs finish-verb`, which records the next step and turns the marker
  off (an inherited one too); `set-terminal --terminal-marker true` is refused.
  Only `/engineer:commit` closes a workflow.
- **Run `git commit` from a verb.** Record `next_step_kind=commit` when the
  artifact is ready; `/engineer:commit` commits. The driver also denies
  `git commit` on every other step.
- **Push, open or update a pull request, or take another outward action.**
  Record the `pr-handling` gate instead (below). Reading through `gh` inside a
  plugin script (`/orchestrator:done`'s landing check) is not an outward
  action, and neither is the "open and merge the pull request" next action
  Phase 7 writes after every commit: that is the owner's routine landing.
- **Clear an owner gate.** `awaiting-owner-clear` refuses.
- **Call `phase7-commit.mjs --mode execute` or `--mode close` directly.**
  Both refuse under autopilot; `--mode autopilot` runs them after its own
  checks.
- **Publish a next step with a peer still pending.** `finish-verb` refuses
  while `pending_ensemble` is non-empty.
- **Sleep-poll for a peer.** See Peer ensembles below.
- **Run a long check in a run that offers verification.** No whole test
  suite, no broad `npm test`, no mutation run, and no wait for the heavy-work
  lock in the step: hand them to the driver with the verify form (Verification
  below).

## `next_step`

Every forward-decision verb (investigate, frame, decide, compose, critique,
refine) ends with `finish-verb`, whose flags are the closed-enum form of the
proposal's `selected_next` and `confidence`
(`entry-routing-contract.md` § Active Next-Action Proposal):

| `selected_next` | `--next-step-kind` | `--next-step-verb` |
|---|---|---|
| a verb | `verb` | that verb |
| `commit` | `commit` | — |
| `owner decision` | `owner-decision` | — |
| `done`: the deliverable is complete and produced nothing to commit | `done` | — |

`--next-step-confidence` is the proposal's confidence. The driver continues
only on `HIGH`. `commit` and `done` both route to `/engineer:commit`: it
commits what there is, and closes the workflow without a commit when the last
verb said `done` and nothing was ever committed. Phase 0 of every verb clears
the next step first, and each Phase 0 and Phase 2 write stops the block when
it fails, so a verb that stops before `finish-verb` leaves no next step, and
the driver halts rather than repeat the previous verb.

## Verification (ADR-0068 Decision 5)

A run may offer verification: its driver runs long checks itself, with no
LLM, between steps. Phase 0's preflight banner says whether this run does: its
last sentence is `This run offers verification` or `This run does not offer
verification` (`state.mjs autopilot-preflight` reads the offer the driver
gives the step: `AGENTIC_AUTOPILOT_VERIFY`, the commit the run started from,
with the step number and the repository's declaration at that commit). Under
an offering run:

- **The step runs only its quick checks** (a few test files the change
  touches, minutes of work) and hands the long ones over: each verb's skill
  says which are which (§ Long checks).
- **The handoff is a request, not a proposal kind.** `verify` is not a
  `selected_next` of the table above: the proposal still names the step that
  follows the checks, which becomes the request's `on_pass`. The agent writes
  `verify-request.json` in the finalize's text directory, and the finalize's
  last write records it with the next step `verify` in one write
  (`finish-verb --next-step-kind verify --verify-request-file`), after
  checking it before any write (`state.mjs verify-request-check`).
- **What follows.** When every check passed on the unchanged tree, the driver
  dispatches `on_pass`; otherwise it resumes the requesting verb, whose
  Phase 0 prints the results (`verify-results --format text`): each check's
  outcome, whether it is evidence and applies to the tree now, its failing
  tests and its log. Failing tests are the evidence to work from; a check with
  no evidence (a timeout, one cut short or never reached) says nothing about
  the code.
- **Intermediate and final requests** (amendment of 2026-11-10). A request
  whose `on_pass` is a verb is intermediate: it names the test files the
  change touches, no whole suite and no broad mutation set, and its batch
  leaves the repository's large tests to the final run. A request whose
  `on_pass` is `commit` or `done` is final: its batch holds the whole suite
  once, when the repository declares a `test-suite` check. One batch runs at
  most 6 mutation case ids in all, named only for gate or fail-closed code.
- **The commit gate.** Where the repository declares a `test-suite` check,
  the driver takes the commit only when a batch passed the whole suite on the
  lane's tree as it is, with the run's declaration and the lane's base. A verb
  that records `commit`, or `done` over a changed tree, without it is resumed
  once with the driver's sentence after its command: end that step with the
  verify form, the suite named, `on_pass` commit. A second resume on the same
  tree halts the lane `no-progress`. The owner's forced commit is refused the
  same way, and an interrupted commit is taken up only on the content it was
  admitted on.
- **Repeats.** The same checks recorded again on an unchanged tree after they
  all passed run nothing: the driver reuses that pass once, and `on_pass`
  follows. A second time, or after one failed, they halt the lane
  `no-progress` and run nothing; after a batch that ended with no evidence
  they run again. A flaky check is rerun only after a change, or by the owner
  (`--next verify`).

A run that does not offer verification takes no request (`finish-verb`
refuses one), and its steps check as before.

## Outcomes the driver reads

Once a workflow is terminal, its phase is the outcome and `next_step` is
history: it may still say `done`, `commit` or `owner-decision`.

| durable state | meaning |
|---|---|
| active, not terminal, commits may already exist | in progress, or an interrupted commit: `/engineer:commit` recovers it |
| archived, terminal, `commit-complete` | committed: check whether the pull request landed (ADR-0063 D3a) |
| archived, terminal, `close-complete` | closed without a commit: `/orchestrator:done <subtask> --no-commit` |
| active, terminal (`commit-complete` / `close-complete`) | the archive did not run yet (a failed Stop gate, or a close stopped before its archive): run `/engineer:commit` again |

## Owner gates

A genuine owner judgment stops the step. A verb records it with the phase
note the table names, then its last write: the verb's Phase 2 finalize block,
with `OWNER_GATE` set to the gate, ends with this write (an excerpt of that
block, which sets its values and checks them first: run the block, never the
excerpt alone):

```bash
# ARCHIVE TIMING — with an owner gate this write is never terminal, so the
# Stop hook, which fires at EVERY turn end on Claude, leaves the workflow
# active (it also refuses to archive while a gate is pending); the
# `--terminal-marker false` escape is not needed. On Codex the Stop hook runs
# only once the plugin hooks are trusted (`/hooks`).
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" finish-verb \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --operation-dir "$OP_DIR" \
  --next-action-file "$FINALIZE_DIR/next-action.txt" \
  --next-step-kind owner-decision --next-step-confidence "$CONFIDENCE" \
  --owner-gate "$OWNER_GATE" --owner-gate-anchor "$OWNER_GATE_ANCHOR" || exit $?
```

Its next action is `next-action.txt`, a file the verb wrote with its
file-writing tool into the finalize's text directory (`FINALIZE_DIR` above,
the block's `TEXT_DIR`), never text on the command line (ADR-0059, amendment
of 2026-10-10); once that write succeeded the block releases the directory
(ADR-0059 Decision 10). The run's removal of the
step's temporary directory at the step's end is a backstop for what a stopped
block kept, not the release.

That records the gate and the next step in one write and leaves the workflow
open: recording any gate turns an inherited terminal marker off. In a verb's
Phase 2 finalize block, setting `OWNER_GATE` to the gate makes this the
block's last write, with the anchor the table names; a note holding a gate's
heading while `OWNER_GATE` is empty stops the block before any write. The Stop hook
never archives a workflow with a gate pending, not even once its branch is
gone, and `/engineer:commit` refuses to commit or close over one.

The gates, when each is set, the phase-note heading and anchor each takes,
and what resolves each are tabled once, in `entry-routing-contract.md` § Owner
gates. Under autopilot what differs is when a gate is recorded:
`decide-conflict`, `peer-conflict`, `recurring-finding` and `scope-routing`
are recorded in either mode; `staging-set` (`/engineer:commit`: the staging
set needs the owner — `ask_user`, a workflow that did not begin on a clean
tree, or a pre-staged index), `pr-handling` and `critique-cap` (§ Critique
convergence) only under an autopilot run. `refine-cap`, an interactive refine
run's pass budget (ADR-0073), is never recorded under an autopilot run: the
serial driver halts `awaiting-owner:refine-cap` on a child holding one, and a
lane scheduler parks that lane, before any step is dispatched, as for any
owner gate; a step that still meets one refuses at its Phase 0 preflight, and
only the owner resolves it.
A conflict gate (`decide-conflict` or `peer-conflict`, set on a synthesis
verdict of `conflict`) records its run id beside a consensus task file; the
driver's halt report carries the bounded consensus round it proposes, for the
owner to run (ADR-0067 Decision 8). No step runs it.

For every gate but `refine-cap` (which only refine's own writer clears),
`awaiting-owner-clear --resolution-file <the decision's file> --next-step-kind …
--next-step-confidence … [--next-step-verb …] --next-action-file <the next
action's file>` records the owner's decision, each text a file written with
the file-writing tool, clears the gate, names the next step and
replaces the gate's `Owner: …` next action in one write. The next step is never
runnable without the decision behind it, and the `owner-decision` the gate
left does not stop the driver again. Every resolving block in these runbooks
does this, and resolves the workflow itself; inside an `/engineer:start`
lifecycle, decide's Owner selection records no next step instead
(`--clear-next-step true`), since the lifecycle owns its phase order.

**Anchors are labels.** A pointer's `#anchor` names the phase note with that
heading — the latest one when a workflow has several — not an HTML id (the
macro's `#macro-plan` / `#ensemble-synthesis` convention).

`/engineer:commit` never sets `pr-handling` for the commit it just made.
Landing a committed subtask is the owner's routine step: the driver reads it
from state (§ Outcomes the driver reads) and halts `awaiting-landing`.

`duplicate-workflow` is never stored: two live workflows on one branch have
no single file to hold it. The driver meets it as an entry-brief
`owner-choice-required` and halts `owner-choice`.

## Critique convergence (C176, ADR-0063 amendment of 2026-11-09)

The critique → refine loop of a subtask converges by rule, not by patience:

- **Deferral.** From the subtask's second critique (the `round`
  `critique-scope` prints), refine takes every CRITICAL and every MAJOR on a
  frequent, natural path, test gaps included (the owner rule of 2026-10-25).
  A MAJOR on a rare path — a hand-made file, a gap of the same class as one
  already recorded, a special layout — is deferred: it keeps its severity,
  is recorded as a known limit, and no longer blocks convergence. For a
  document deliverable the review ledger decides it (`critique-close`, a
  `defer` on the finding); for a code deliverable the note lists it under
  `### Known limits (deferred)`. A CRITICAL, a recurring finding, one a peer
  contested and one a veto gate raised are never deferred.
- **The cap.** Each subtask gets `limit` critique rounds, 3 by default.
  `finish-verb` under an autopilot run counts a critique once per critique
  run (a rerun of its finalize, an interrupted critique and a failed peer
  attempt count nothing; an interactive critique is no round), in the
  workflow file (`critique_rounds`), so the count survives a relaunch and an
  install. One that would go on past the critique (any verb as the next
  step — refine, compose, a critique again — or a verify request whose
  `on_pass` is one) is refused by the finalize block before settle
  (`critique-cap-check`, `verify-request-check`) and by `finish-verb`.
- **At the cap, open MAJORs become known limits** (ADR-0072 Decision 2).
  The effective cap is the workflow's round count against its limit, the
  owner's grants included (never the review ledger's generation count).
  Every MAJOR still open at the cap is deferred, whatever its path, with its
  severity kept: for a document `critique-close` defers it in the review
  ledger (carried, ambiguously judged and left-open findings included, each
  with the `defer` asked or a limit drawn from the finding); for a code
  deliverable the finalize's `critique-findings.json` records it `deferred`
  with its one-line limit, and the note lists it by its stable id under
  `### Known limits (deferred)`. The critique then proceeds to
  `/engineer:commit` (through a verify request whose `on_pass` is commit when
  the repository declares the whole suite), and each finding deferred at the
  cap is listed in one line in every commit body (a split's commits
  included, after a body the worker wrote) and in the landing pull request's
  body, from the durable `critique_outcome`.
- **The gate still fires** when a CRITICAL, a recurring finding, one a peer
  contested or one a persona veto gate raised is open at the cap: those are
  never deferred, and the critique ends on the owner gate `critique-cap`
  (heading `### Critique cap reached`, anchor `critique-cap`), which parks
  only its lane. A code deliverable marks them in its findings file
  (`recurring`, `conflict`, `veto`), keeping each finding's id across rounds;
  a document's ledger knows them itself. The decision is one rule, in
  `state.mjs critiqueCapRefusal`, which the finalize's `critique-cap-check
  --findings-file` applies before settle and `finish-verb` applies again in
  its locked write to the outcome it records: a commit, `done` or a request
  ending the loop is refused while such a finding or an undeferred MAJOR is
  open, or when no findings can be read. An owner gate always ends the loop,
  and a `peer-conflict` keeps precedence: the conflict ends on its own gate.
  Before the cap the deferral rule above is unchanged.
- **A crash between `critique-close` and `finish-verb`** leaves the ledger's
  deferrals at the cap in place, its generation closed: a rerun of the same
  finalize, from the same text directory, reads them from the ledger, and no
  close runs twice (a fresh text directory settles a run that never launched
  as a new attempt, which cannot bind that generation). The round is counted,
  and the outcome recorded, only in `finish-verb`'s one write. A critique at
  the cap whose outcome is not recorded (its peer run failed, it reviewed
  nothing, or its ledger generation does not bind to the attempt) cannot end
  the loop on a commit: the check before settle refuses it, a failed peer run
  included, which it reads from the run's ledger as settle will, and
  `finish-verb` refuses it again under the lock. Deferring findings changes
  nothing there: it ends on `critique-cap`, or the review is dispatched again
  (a failed run settled first) and the new run finalized from a fresh text
  directory. For a document, the new review needs a ledger generation of its
  own: critique-scope runs again before the dispatch, and critique-close on
  the new review's findings after it.
- **Protected findings across rounds** (a code deliverable). A finding a
  findings file flagged `conflict`, `veto` or `recurring`, or listed open as
  a CRITICAL, stays protected in the critique's outcome (`protected`;
  `state.mjs critique-outcome` prints the ids as `prior_protected`), also
  when the attempt that submitted the file reviewed nothing (an unavailable
  peer, a privacy gate, a failed run): every later findings file lists it,
  whatever its severity, open or resolved, never deferred, and while open it
  is protected at the cap whether or not it is flagged again. A MAJOR a
  findings file listed open is listed too until a later file resolves it;
  one an earlier critique run left open that a later run lists open again
  came back after the refine between them, so it is recurring whether or not
  the agent flags it, never deferred, and protected at the cap (C4-F2).
- **What a document's full critique leaves out at the cap.** At the cap a
  full critique (the review dispatched again included) resolves no CRITICAL,
  vetoed, contested or recurred finding by not reporting it: each stays as
  it was until a critique judges it resolved, and a CRITICAL reported as a
  MAJOR stays CRITICAL (C4-F1).
- **The owner's exits.** `awaiting-owner-clear --gate critique-cap` with
  `--grant-critique-rounds <n>` and a verb as the next step (refine) sets
  the limit to the rounds counted plus n, so the cap does not fire again at
  once; or, with the next step commit or done, a `--resolution-file` naming
  the findings the owner accepts as known limits (acceptance, which grants
  no round). Any other clear of `critique-cap` is refused. Another round
  at or over the cap without a grant is refused, after `peer-conflict` too.

### The critique's outcome (ADR-0072 groundwork)

Under an autopilot run a critique's `finish-verb` also records what the
critique left, in the workflow file's `critique_outcome`, in the same locked
write as the round count and the next step (the verify form, the owner gates
and the conflict gate included). It is read from a source the scripts check,
never from the note: the review ledger for a document (its last generation,
when this critique run opened it and closed it), or the findings file the
finalize block passes for any other deliverable (`critique-findings.json`,
`{"findings": [{id, severity, state, limit?, conflict?, veto?, recurring?}]}`,
checked before settle by `critique-outcome-check`, pinned by its sha256 and
staged in the command's operation directory, where `finish-verb` reads it).
It records the critique run, the autopilot run and step that wrote it, the
round and limit, the review attempt the finalize settled and its run id, the
CRITICAL and MAJOR findings left open (a left-open ledger finding counts),
each deferred finding (`{id, severity, limit, deferred_at_cap,
deferred_round, ledger?}`: a deferral is stamped with the round it was made
in and whether that round was at the cap, and carried forward, through a
retry of the same critique too, while later critiques do not list it; one the
ledger made also names the ledger, so a reset ledger's reused id is a new
finding), the ledger's id and generation for a document, and the tree the
critique reviewed (`null` when nothing records it). A findings file that
defers a finding anew before the subtask's second critique is refused, as the
ledger refuses it.

The write that begins a critique run (its Phase 0, or the creation of a
workflow as a critique) records the run's outcome as `unrecorded`, with
`since`, the review attempt listed last at that moment, the count of
attempts compaction had dropped then, the critique review results with no
attempt then (their run ids) and the coverage gaps a reader of the attempts
document saw then (those its next writer would note included, the attempts
document absent too). The attempts a finish of this run can
bind are the critique attempts listed after it, by their place in the list,
never by a time: an attempt of the earlier run settled after this Phase 0
binds nothing, and once compaction drops an attempt during the run (an open
attempt of the earlier run among them could come back after `since`), no
attempt binds. The round count judges the same attempt: with `since` known,
the run counts unless its last closed attempt is a failed peer attempt. The finish binds the attempt only when it
is the run's critique attempt listed last, closed, registered at dispatch
when it launched, and the one the finalize settled (its run id, or, for a run that never launched, the attempt id its
settle derives from the finalize's text directory and type, which the
finalize passes to the check); otherwise it records `unrecorded`, and a finish
that names no settled attempt binds none. A finish that names its attempt
when a later one is listed last is stale: its locked write refuses it,
writing nothing, its next step included (with this run's attempts unknown
after a compaction, the critique attempt listed last anywhere decides), and
so is the preflight of a finalize whose attempt is already listed with a
later one after it, which stops a replay before settle, its note and its
next action. The
check stages one input per settle target in the operation directory, created
once and never replaced: another finalize staging other input for the same
target is refused. `finish-verb` takes the input staged for the target its
finalize names (`--staged-run-id`, or for a run that never launched
`--staged-attempt-key` and `--staged-attempt-type`), never another
finalize's; a finish naming none where input is staged, or naming a target
with none staged, or input whose content names another attempt than its
target, is refused, writing nothing, so a replayed finalize never records
its findings under a later attempt. A launched attempt with no
registration recorded binds nothing. A run that never launched is registered
by its finalize's check, before anything else the check does, every refusal
included (a findings file it cannot read, a digest that changed): the record of this critique run gives up the attempt it named
(status `unrecorded`, its source, counts, attempt and tree cleared, its
deferrals kept) and names the new attempt as `pending`, with the review
attempt listed last at that moment, so an earlier clean
outcome stops vouching while the retry is in flight, interrupted or refused,
as a launched retry's pending row makes it stop at dispatch. A finish binds a
no-run attempt only when it is the one pending, or the one the record already
names (a rerun of its finish), and, while one is pending, a launched attempt
only when it was registered after that registration; one settled with no
registration (an abandoned finalize of an earlier run, settled late) binds
nothing, and neither a replayed finish of the attempt given up, nor a rerun
of its finalize (whose check takes the registration over no more), nor a
delayed finish of a launched attempt settled before it records anything; a
replayed check of an attempt with a later one listed after it is refused as
stale and gives up no later record. Known limits, each needing a finalize
run out of turn: a no-run finalize stopped before its settle, rerun after a
newer retry registered and stopped too, takes the registration back and
records its own review (no record of the newer retry existed); a finalize
whose check first runs after the next critique run's Phase 0 (a step's
finalize continuing past the step, which the autopilot host prevents by
ending it) is taken as the new run's, since nothing on a no-run attempt
names the run its review began in; and a findings file the shell cannot
read at all stops the block in its digest step, before the check registers
anything, leaving an earlier record of the run current until a finalize
reaches the check. A run that began with no such record (interactively, or under
an older release) binds no attempt, and so records `unrecorded`. For a
document, the ledger's last generation is the attempt's own only when it
was opened after every earlier attempt of the run was registered and closed
and no later than this attempt was registered, and closed after this attempt
was registered and no later than it was settled (each strictly, so a
generation opened in the second the attempt was registered, which may be
another critique-scope's, binds nothing): a retry without a critique-scope of
its own records `unrecorded`, whoever closed the generation. The check also
stages the ledger as it read it (its id, its last generation with that
generation's state and close time, and the sha256 of its findings), and a
finish records from the ledger only when it takes that staged input and the
ledger still reads the same under the finish's lock: a generation another
critique-scope opened and closed between the two, or one still open at the
check, records `unrecorded`, and so does a finish given the direct flags
with no staged input.

Its status says how much it vouches for: `recorded` (from its source),
`peer-failed` (the critique's launched peer attempt failed), `unreviewed`
(its attempt launched no run for a reason other than `local-only`: an
unavailable peer, a privacy gate, a skip or no reason given), `unrecorded`
(no findings file and no ledger of this run, the ledger open, replaced or
unreadable, or no review attempt settled during this critique run) or
`oversize` (a ledger whose findings would pass the 16 KiB cap; nothing is
truncated, and a findings file that would is refused before settle). A
reader takes it as **current** only when it decodes at version 1, its run is
the workflow's critique run now, the verb is still critique, its status is
`recorded`, its review attempt is still the critique attempt listed last,
closed, and a review that vouches: one rule, the writer's and the reader's,
takes a launched attempt only with a synthesis of the peer's answer and a
no-run attempt only when it ran without a peer by design (`local-only`) (a retry registered since, open,
failed or superseded, or only dispatched and pending, or a critique review
result with no attempt behind it that was not there when the run began,
wherever retention sorted it, makes it stale at once; one from before the run
does not),
no attempt has been dropped by compaction and no coverage gap noted since the
run began (a result whose row was pruned leaves its gap, and rows an older
writer pruned unseen read `pruned-unseen`; the gaps are a set,
so a second such result of a kind the run began with leaves no trace once
pruned, a known limit: such a result comes from an older writer or a hand
edit, beside a run already under way),
and, for a document, the ledger's last generation is still the closed one it
names (a critique-scope rerun that opened another makes it stale)
(`state.mjs critique-outcome` prints the judgment). Anything
else is unknown, and a reader fails closed on unknown: a later critique run
(even one interrupted before its finish-verb) makes an earlier record stale,
so a failed or abandoned critique never leaves an earlier clean outcome
current. A current record whose `tree` is `null` names no tree; a reader that
needs the reviewed tree fails closed on it too. Within one critique run a
recorded outcome stands for the review attempt it was recorded with: a rerun
of the finalize that settled the same attempt leaves it as it is, and another
findings file is refused; a later attempt the same run settles (a retry
without a new Phase 0) is a new review, and its outcome, a failed one
included, replaces the record; the finalize of an earlier attempt replayed
after it is refused. The preflight of a rerun takes an attempt
already settled as it is, so another findings file for it is refused before
settle. Input staged for another critique run, or bytes other than the ones
the finalize checked, are refused.

**Downgrade and recovery.** The key is one double-quoted JSON scalar, last
in the frontmatter, so an older release (or a persona with dispatch_target
off) carries it through its forward-compat carrier byte for byte and never
updates it; the next critique run makes it stale by run identity, so it reads
unknown until a release that writes it runs a critique again. A value this
release cannot decode reads unknown, and the next autopilot critique replaces
it; so does a value that is not the encoder's own text (a duplicate member,
or any hand edit), never read for another value. A value of a later version
is another release's: it is preserved, never
overwritten, and reads unknown here. A line that is not a valid quoted scalar
at all fails the frontmatter parser before the outcome is ever read: the
owner removes the `critique_outcome:` line, and the next critique records
again.

## Peer ensembles

Launch the peer runner **as a host background task** — on Claude, the Bash
tool's `run_in_background` — never behind a shell `&`, and collect it exactly
as `ensemble-protocol.md` § Step 2 says. The driver hosts each step over
stream-json: the session stays alive while a tracked background task is
pending, and the model is re-invoked when it completes. A shell `&` detaches
the runner where the host cannot see it, so the step would end before the
peer does. Wait for the notification; never sleep-poll a file or loop on
`sleep`.

**A report taken while you wait is provisional.** Under `claude -p` the host
takes the structured step report each time your turn ends, including a turn
you end to wait for a background task. That report does not end the step.
When the task's notification re-invokes you, carry on where the runbook left
off: collect the peer, synthesize, record the ensemble result (Phase 2's
`peer-runner.mjs settle`) and the verb's last write (`finish-verb`), then
end with a new report.
The driver judges the step by the last report only. A report you file
while still waiting says `failed`, sets `waiting_on_background` to `true`
and names what it waits for, so a step that never gets past it halts rather
than passes. On the first two autopilot runs of a real macro
(2026-10-04), workers took that first report as final and left the ensemble
unsettled.

**Your last report says you are finished.** Set `waiting_on_background` to
`false` in it only once nothing you started is still needed: the host then
ends the step after a short debounce, and stops every background task still
running (a test run, a monitor) with the step's process group. A peer run you
left pending is cancelled and settled `failed` from its ledger, or the step
halts for the owner when the peer completed with an answer you never
synthesized. A last report that still says `true` from a session that ends
halts the run (ADR-0063 D5, amendment of 2026-10-13).
