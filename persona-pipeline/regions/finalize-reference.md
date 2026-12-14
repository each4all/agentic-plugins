A verb runbook's finalize block (`/{{persona}}:compose`, `frame`,
`investigate`, `decide`, `critique` and `refine`, each in its Phase 2) says
what to set and what to write before the block. This reference holds the rest:
what the block does with a case that is not the plain one, and why each of its
steps is as it is. Read the section whose heading names what you see; a normal
step needs none of them.

## When the block stops

Every check the block makes before `peer-runner.mjs settle`, its first write,
says `nothing was written`: the workflow is as it was. Fix what the message
names and run the block again; the message names a fresh `TEXT_DIR` when the
rerun needs one.
A stop after settle is a stop on the workflow's own state, and its message
says what: see § Running the block again.

## Which run the block settles (`DISPATCH_DIR`)

The block reads the run's id from the result the runner wrote in
`DISPATCH_DIR`, `prompt.xml.run.json`, never from a value carried from the
dispatch's shell. A runner that ended without writing its result (killed, or
stopped by an error after it launched the run) leaves that file empty: the
block then takes the run from `prompt.xml.dispatch.json`, which the dispatch
block wrote there before the launch, naming the run and the workflow. A run
whose handle or record names another workflow than the one the block finds, a
handle that cannot be read as that run's (one gone is left to the dispatch's
record), or a directory with no result, or one naming no well-formed run id,
stops the block before any write; settle, its first write, refuses a run of
another phase. A well-formed run id is one the runner accepts: letters,
digits, `.`, `_`, `:` and `-`, with no `..`, so a run the runner launched can
always be finalized.

An empty `DISPATCH_DIR` is the empty id, "no run launched", and settle refuses
it while the workflow holds a run of this phase it would hide. It never stands
for a run whose directory is gone, and no run is chosen from the workflow's
pending entries.

When a run launched but its dispatch's directory is gone (a later session, or
a system that cleared its temporary files), `DISPATCH_DIR` is the run's own
ledger directory, the one holding the `envelope.json` the synthesis read
(`.agentic-plugins/state/{{persona}}/peer-runs/<run id>`): the block reads the
run from its `handle.json` and checks it as it checks a dispatch's, the
workflow in the block and the phase in settle, so the run settled is always
the one the synthesis read. With neither directory left, nothing binds the run
to the synthesis: the block cannot settle it, and settle does by hand
(`peer-runner.mjs settle --run-id`); then run the block with `DISPATCH_DIR`
empty from a fresh `TEXT_DIR`. A limit: a run already recorded with the
verdict `conflict` and no owner ruling is not ended that way (§ A conflict:
it holds every finish but its own, and the empty id names no run), so with
neither directory left that conflict is the owner's to decide.

## When no run launched (`NO_RUN_REASON`, `ATTEMPT_TYPE`)

For a review, settle records the attempt with the outcome the reason gives,
`unavailable` or `skipped`, under an id derived from `TEXT_DIR`, so a rerun
records it once (C163 A1a); with `NO_RUN_REASON` left empty, the attempt is
`skipped` with the reason `unspecified`. For an ensemble that is no review it
records nothing. Settle records `subject.json`, when the text directory holds
one, with the attempt (ADR-0069); with no such file the attempt covers no
path. `ATTEMPT_TYPE` records a review that never launched under the type it
would have had. A `peer-runner.mjs` older than the runbook takes none of
these flags, so the block passes them only when the script names them; it then
records no attempt, and settles as before.

## What settle records, and when it refuses

`peer-runner.mjs settle` decides from the run ledger what the workflow
records, not from the block's values alone: a run that never launched records
no verdict (for a review, the attempt of § When no run launched); a run that launched and failed, was cancelled or was abandoned
records verdict `failed` with the ledger's `error_kind`; a run that completed
records the synthesis verdict, or `degraded` when its answer was empty or
unreadable. It runs before the block writes anything, so its refusal leaves
the workflow as it was:

- while a run is still live, or its handle, not yet terminal, was last
  updated less than the stale grace (a minute) ago: collect it, or wait, and
  run the block again;
- for a run of another workflow or phase;
- when an empty id would hide an attempt the ledger holds for this phase:
  collect that run and synthesize it, then set `DISPATCH_DIR` to its
  directory, or to its ledger directory when that is gone, and finalize from a
  fresh text directory.

Once it has recorded a run, running the block again records nothing more for
it.

## Running the block again

Whatever run the block settles, the empty id included, it keeps in its text
directory as `finalize-run.json` before settle. Every value the last write
takes is checked before settle too, so a step that fails after it fails on the
workflow's own state, and its message says what. Run again with the same
`TEXT_DIR` after a later step failed, the block settles that same run again,
which records nothing more; a phase note the failed run already appended (the
failure came at the last write) is appended a second time. A kept run that
differs from the one this run of the block names stops it before any write:
each finalize takes a fresh text directory, and a record left by another stays
its own. The empty id binds too: after settle refuses it (a run of this phase
is pending), collect that run, synthesize it, and finalize it from a fresh
text directory. A file left unwritten, blank, or not UTF-8 text stops the
block as well: each of `note.md`, `summary.txt` and `next-action.txt` is held
to every reader's rule before any write (strict UTF-8, no NUL byte, text left
once blanks are trimmed), since the append reads the note only after settle
has written.

A limit (C148): the block's writes are not one transaction. Settle, the append
and the last write each land on their own, so a block that stops between them
leaves a partial write: the run settled, perhaps the note appended, and no
last write. Only the same finalize run again completes it. Keep the text
directory as it is, `finalize-run.json` and every file you wrote there with
it, and the dispatch's directory (and the operation directory, where the block
has one); fix what the message names, correcting a value it names (after a
recorded `failed`, `VERDICT` and the note's heading); and run the block again
with the same `TEXT_DIR` and the same run in `DISPATCH_DIR` (its ledger
directory when the dispatch's is gone). While the workflow still holds the
run's recorded result, it settles nothing twice and ends with the last write;
the note may be appended a second time, as above. A fresh `TEXT_DIR` loses
the record that binds the rerun to its run, and for a review that launched no
run records the attempt again, under another id. No such
failure has been measured since the rerun became idempotent, so this stays a
documented limit rather than a transaction.

Once the last write succeeded, whatever form it took, the block releases its
text directory and the dispatch's (`DISPATCH_TEXT_DIR`)
(ADR-0059 Decision 10): no block, rerun or continuation reads them again, so
nothing runs the block again then. A release that is refused or skipped prints
one line naming the directory and where it was kept; it never asks for a step
to be repeated. A stop before the last write keeps them, and the rerun above
reads the same files.
{{#capability dispatch_target}}
The operation directory goes with them: a last write given an operation
directory that is missing writes nothing and says that it may have been
released after that write already ran, in which case nothing is to be
repeated.
{{/capability}}
{{#capability dispatch_target}}

## The verify form: a refused or changed request

The block checks `verify-request.json` before its first write with the last
write's own checks (`state.mjs verify-request-check`; the run settle pops
first is not counted), so a request it would refuse (a run that offers no
verification, a kind not declared, a path not in the tree, a confidence that
is not `CONFIDENCE`, more than 6 mutation case ids in all) stops it with
nothing written: fix the request, or remove the file to end with the verb
form. An entry the check cannot read (a dangling link) refuses too. A
conflict takes no request, and neither does any other owner gate: the driver
would otherwise run the checks and then `on_pass` past the owner's judgment.

Once every other check has passed, just before settle, the block keeps the
form it took in the text directory (`finalize-verify.json`: the request's
sha256, or none), so a run those checks stop keeps none and may add a request:
run again with the same `TEXT_DIR` after a write, it takes the same form and
the same request, and a request added, removed or changed since stops it
before any write. Put the request back as it was, or finalize from a fresh
`TEXT_DIR`.

When every check passed, the driver dispatches `on_pass`; otherwise it resumes
the verb, whose Phase 0 prints the results. The driver takes a commit only
with the whole suite passed on the tree as it is, and resumes a verb that asks
for the commit without it.

## Owner gates in the block (`OWNER_GATE`)

`OWNER_GATE` selects the last write's owner-decision form, with the anchor the
runbook's gate list names. A gate the verb does not end on with that form, a
request beside it, and a note that holds the heading of `recurring-finding`,
`scope-routing`, `pr-handling` or `critique-cap` while `OWNER_GATE` is empty
each stop the block before any write: with `OWNER_GATE` empty the verb form
would close the step past the owner's judgment. A heading indented by up to
three spaces, or with more than one space or a tab after its `###`, is still a
heading (CommonMark); one quoted in a fenced example matches too, a limit that
fails closed (the block stops, nothing written).

A limit (ADR-0068 VR6): interactively, with another owner gate already
pending, the owner-decision write refuses after settle and the note, so a
rerun appends the note again; an autopilot run's preflight refuses a pending
gate first.

`OP_DIR` is where the last write closes the persona operation Phase 0 opened
when the workflow is a macro's child (ADR-0068 Decision 2, item 7).
{{/capability}}

## The last write and the Stop hook

`next-action.txt`, which the append and the last write record, holds the
compact form of the proposal (selected_next + one-line why + next_command) so
the durable state and the code-emitted completion footer agree with the Active
Next-Action Proposal (ADR-0029 §1). In the verb form `finish-verb` is the
verb's last write (ADR-0063 D3): the ADR-0017 §sub-decision 5 atomic terminal
write (summary-complete + terminal marker) with the next step. A write that
records an owner gate is never terminal, and neither is the `append` a verb
that waits for convergence ends with when it did not converge.
{{#capability dispatch_target}}
Under an autopilot run (ADR-0066 Decision 3: `AGENTIC_AUTOPILOT` names a run,
on Claude) it writes the next step only and leaves the terminal marker for the
commit command, which alone closes a workflow there.
{{/capability}}
{{^capability dispatch_target}}
An inherited `AGENTIC_AUTOPILOT` changes nothing in it (ADR-0066 Decision 3).
{{/capability}}

After a terminal write the archive gates are evaluated, on Claude, at the end
of that turn, not at session close (on Codex only once the plugin hooks are
trusted); if a gate fails the workflow stays marked and a
later Stop re-evaluates it. Clearing the marker with `set-terminal
--terminal-marker false` needs set-terminal's full flag set
(`--workflow-path`, `--host`, `--terminal-phase`), and does not restore the
previous phase or next_action. Full contract: `session-handoff.md` § Archive
timing.

## A conflict (`investigate`, `decide` and `critique`)

The block branches on the verdict the settle recorded for the run, not on
`VERDICT` alone, and before it appends the phase note. Recorded `conflict`,
with `VERDICT` set to `conflict`, it writes the contested items to the task
file (`consensus-task`), then appends the note and records the gate with the
run id in the same write as the next step `owner-decision`. When the recorded
verdict and `VERDICT` disagree (a run recorded `failed`, or a conflict
recorded by an earlier attempt), or the task file cannot be written, the block
stops after the settle and before the phase note, and its message says what to
set: the recorded verdict, with `contested.md` when that is `conflict`, or,
for a conflict with no run named, the run's directory. Run the block again:
its settle does nothing for a run it already recorded, so the branch that
matches runs and the note is appended once: on a conflict, `consensus-task`
first, then the note and the gate. The task file, written again on a later run
of the block, is replaced whole. compose, frame and refine, and every other
verdict, never take this branch.

Before settle, the block reads every result this phase recorded on the
workflow, and the gate it holds. A recorded conflict with no owner ruling
holds the phase, and only that same run, finalized with `VERDICT` set to
`conflict`, gets past it. Two machine-written records count as a ruling: the
verb's conflict gate, pending and naming that run, and that run's retired task
file (the owner cleared the gate). While the verb's conflict gate is pending,
it holds every finish but a run of the block for the gate's own run with
`VERDICT` set to `conflict`, the empty id included; its message says the owner
resolves the gate first. With no such gate pending, a conflict whose task file
was never retired (the gate was never set, for example because an earlier run
of the block stopped at `consensus-task`) holds every finish but its own run's
as a conflict, whatever later run the phase recorded since: any other
`VERDICT`, the empty id, and any other run finalized as a conflict stop the
block before any write, and its message names that run, to finalize first with
`VERDICT` set to `conflict`. A conflict whose id could never name a gate (a
run settled by hand under such an id) stops it too, and its message says the
owner decides it: no run of the block can end it on its gate. A recorded
conflict thus never ends without its gate. The read comes before settle
because a run settled now is not yet recorded, and a run recorded later cannot
hide an earlier conflict.

With `VERDICT` set to `conflict`, the run id must also suit the task file and
the gate: a letter or digit, then letters, digits, `_` and `-`, 128 at most,
as the runbook's dispatch makes them; and on every path an id opening with
`--` stops the block, since the verdict read takes it as a flag. Both stop it
before any write.
{{#capability dispatch_target}}

In a critique under an autopilot run, the block checks the critique cap (C176,
ADR-0072 Decision 2) before settle with `critique-cap-check`, given the
findings the last write reads (`--findings-file`: the file, or empty for the
review ledger): at its cap a next step that starts another round is refused;
one that ends the loop (commit, done, or a request whose `on_pass` is one)
is refused while a CRITICAL or a recurring, peer-contested or veto finding, or
for a document a refine-cap known limit this critique reopened, is open,
which ends on the owner gate `critique-cap`, while a MAJOR is open and not
deferred, or when no findings can be read. At any round, a step that ends the
loop is also refused while the document's known limits are what
`known-limits-reconcile` stops for (`known-limits-outstanding`: a refine-cap
limit reopened or resolved whose entry still shows, one that would lapse, or
a section it cannot read), judged by the same read. The last write, finish-verb,
judges the same decision again under the workflow's lock, on the outcome it
records in that write, so nothing slips through between the two. An owner
gate and a conflict end on their own gate.

The check before settle judges the findings on the outcome the last write
will record for the attempt the block settles (`--settled-run-id` with
`--settled-verdict`, and for a run that never launched its key, type and
`NO_RUN_REASON`), with the registration rule the last write applies: a
launched run's outcome is read from its ledger as settle reads it (a run that
ended other than completed, an empty or unreadable answer, a `degraded`
synthesis), so an attempt that reviewed nothing, a replay of an attempt a
later one superseded, or a review ledger that does not bind to the attempt,
is refused there, not after settle. Only a run not ended yet, which settle
refuses too, is taken as a review. A review that vouches for nothing ends the
loop at the cap on no deferral: the critique ends on `critique-cap` (run the
block again as § Running the block again says, with `OWNER_GATE` set), or the
review is dispatched again, a failed run settled first, and the new run
finalized from a fresh `TEXT_DIR`.

A crash between `critique-close` and finish-verb leaves the ledger's
deferrals at the cap in place, the generation closed, and no close runs
twice. Recover by running `known-limits-reconcile` first, as the close's block
does (a stop there is the owner's), then the same finalize again, with the
same `TEXT_DIR` (§ Running the block again): it reads the deferrals from the
ledger, and its cap check refuses to end the loop while the reconcile would
stop. For a
launched run a fresh `TEXT_DIR` naming the same run in `DISPATCH_DIR` binds
too; for a run that never launched it does not once that attempt settled,
since settle derives the attempt's id from the text directory, and a new
attempt cannot bind the generation closed before it: the last write then records the outcome
`unrecorded`, which at the cap ends on `critique-cap`. Nothing is counted
until finish-verb's write, which counts the round and records the outcome
together; a finish-verb whose peer attempt failed counts no round and records
no `recorded` outcome.
{{/capability}}
