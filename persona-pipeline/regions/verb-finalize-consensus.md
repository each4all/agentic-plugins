The phase note this step records — fill in every `<…>`. When no run launched
({{skip_cause}}; a run whose
companion is missing did launch, and settles `failed`), its first heading reads
`### Ensemble skipped: {{launched}} ({{skip_label}})` instead, and the synthesis
is local-only:

```markdown
### Ensemble launched: {{launched}} at <iso-utc>

### Ensemble synthesis: {{synthesis}} verdict=<{{verdicts}}>

<AGREED / LOCAL-ONLY / PEER-ONLY / CONFLICT breakdown>

{{artifact}}

### Active next-action proposal

(per `core/skills/_shared/references/entry-routing-contract.md` § Active Next-Action Proposal — derived from this artifact, not a fixed table)
- selected_next:         <verb | commit | done | owner decision>
- rejected_alternatives: <1-2 alternatives, each + one-line why-not>
- rationale:             <why best — {{rationale_gate}}>
- evidence_pointers:     <{{evidence_pointers}} — pointers only>
- confidence:            <HIGH | MEDIUM | LOW>
{{^capability commit_surface}}
- next_command:          <exact next step: /{{persona}}:<verb> … or ${{persona}}:<verb> for a verb; the owner's save and commit for commit; none for done; the owner's decision otherwise>
{{/capability}}
{{#capability commit_surface}}
- next_command:          <exact next step: /{{persona}}:<verb> … or ${{persona}}:<verb> for a verb; /{{persona}}:commit for commit or done; the owner-decision action otherwise>
{{/capability}}
- session:               <in this note: "live — printed at completion, not recorded (ADR-0074 Decision 6, item 5)"; in the completion output: same | new | either — the reason, as state.mjs session-advice prints it (entry-routing-contract.md § Session advice)>
                         new session: <in this note: "printed with it"; in the completion output: the command a new session types to take the step, or "none: <why>">
```

The note, and the two texts the block records with it, reach the scripts as
files, never in the block: in shell source a quote, `$`, backtick or line of
them would be read as code (ADR-0059, amendment of 2026-10-10). Before the
block:

1. Create a private directory for them, and note the path it prints:

   ```bash
   # Step 1: a private text directory, marked so that the step that reads it
   # last releases it (ADR-0059 Decisions 9 and 10).
   ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
   CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
   [ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
   MAKE_KIND='text'
   MAKE_PARENT=''
   {{> tmpdir-make}}
   printf '%s\n' "$MADE_DIR"
   ```

2. With your file-writing tool, not the shell, create in that directory
   `note.md`, the phase note above filled in; `summary.txt`, a one-line
   résumé of its breakdown; and `next-action.txt`, the next action the
   `append` and the last write record: the compact form of the proposal
   (selected_next + one-line why + next_command). The typical-case default
   is

   ```text
   {{next_action}}
   ```

   Write another when the verb's result selects a different next step, and
   for an owner gate below `Owner: ` and the judgment in a few words. Each
   file holds its text as written and ends with one newline, which the
   scripts remove. This block releases the directory once its last write
   succeeded; a block that stops keeps it for its rerun.
{{#capability dispatch_target}}
3. When the last write's next step is a verb or done, with your file-writing
   tool create `next-step.json` in that directory: the arguments of the step
   the proposal's next_command names, `{"args": {…}, "rationale": …}`
   (ADR-0074 Decision 5, item 2). For a verb, `args` holds what that command
   is given, each key only when the next_command gives it: `profile` (one of
   that verb's profiles), `request` (its topic, one line) and `target`
   (the path or reference it acts on), and for decide `decision_size`
   (`minor`, `standard` or `major`) with `request`, both required;
   `{}` for a command given none; and `rationale` is `null`. For done, `args` is `{}` and `rationale` is
   why no commit follows, in one line. A decide whose options fit none of these
   keys gets no file. The block checks the file before its first write and
   passes it to the last; a file it would refuse stops it with nothing written.
   With no file, the last write records no arguments for a verb or done. An
   owner gate and the verify form take none: leave the file out then.
{{/capability}}
{{^capability dispatch_target}}
3. When the last write's next step is a verb or done, with your file-writing
   tool create `next-step.json` in that directory: the arguments of the step
   the proposal's next_command names, `{"args": {…}, "rationale": …}`
   (ADR-0074 Decision 5, item 2). For a verb, `args` holds what that command
   is given, each key only when the next_command gives it: `profile` (one of
   that verb's profiles), `request` (its topic, one line) and `target`
   (the path or reference it acts on), and for decide `decision_size`
   (`minor`, `standard` or `major`) with `request`, both required;
   `{}` for a command given none; and `rationale` is `null`. For done, `args` is `{}` and `rationale` is
   why no commit follows, in one line. A decide whose options fit none of these
   keys gets no file. The block checks the file before its first write and
   passes it to the last; a file it would refuse stops it with nothing written.
   With no file, the last write records no arguments for a verb or done.
{{/capability}}

Then run the block with its values set:

- `TEXT_DIR`: that directory, a fresh one for each finalize: the block keeps
  there the run it settles (`finalize-run.json`), and a rerun in it must name
  that same run.
- `DISPATCH_DIR`: the directory the dispatch block ran with; the block reads
  the run's id from the result the runner wrote there, `prompt.xml.run.json`.
  Leave it empty when no run launched (the verb ran local-only, or the
  dispatch's `prompt.xml.err` says why). When a run launched but that
  directory is gone, set it to the run's own ledger directory, the one holding
  the `envelope.json` the synthesis read
  (`.agentic-plugins/state/{{persona}}/peer-runs/<run id>`).
  When settle refuses an empty `DISPATCH_DIR` because a run of this phase is
  pending or unsettled, do not settle that run by hand, as its message reads,
  while its answer can be read: collect the run and synthesize it, then set
  `DISPATCH_DIR` to its directory (its ledger directory when that is gone)
  and finalize from a fresh `TEXT_DIR`, since this one keeps the empty id.
  Only with neither directory left is it settled by hand, as the reference
  says.
{{#capability dispatch_target}}
- `DISPATCH_TEXT_DIR`: the directory the dispatch block ran with, whenever
  one ran, a run launched or not; empty when no dispatch block ran. It is
  never a run's ledger directory: set it even when `DISPATCH_DIR` is empty or
  names the ledger. The block releases it, with its own `TEXT_DIR` and
  `OP_DIR`, once its last write succeeded (ADR-0059 Decision 10); a block
  that stops keeps all three for its rerun.
{{/capability}}
{{^capability dispatch_target}}
- `DISPATCH_TEXT_DIR`: the directory the dispatch block ran with, whenever
  one ran, a run launched or not; empty when no dispatch block ran. It is
  never a run's ledger directory: set it even when `DISPATCH_DIR` is empty or
  names the ledger. The block releases it, with its own `TEXT_DIR`, once its
  last write succeeded (ADR-0059 Decision 10); a block that stops keeps both
  for its rerun.
{{/capability}}
- `VERDICT`: the synthesis's verdict.
- `CONFIDENCE`: the proposal's confidence (`HIGH`, `MEDIUM` or `LOW`).
- `NO_RUN_REASON`: empty when a run launched. When none did, why:
  `peer-unavailable` (the companion or the peer's CLI was not found, or could
  not run, before any run), `local-only` (the verb ran without a peer by
  design), `privacy-gate` (the prompt could not be made safe to send) or
  `owner-skip` (the owner chose no review). With no run launched, a review
  still says what its local reviewers read: with your file-writing tool create
  `subject.json` in the text directory, as the dispatch's step says
  (`{"shown": [...], "covered": [...]}`); with no such file the attempt covers
  no path.
- `ATTEMPT_TYPE`: the ensemble type the dispatch block ran with, or would have
  run with: its `ENSEMBLE_TYPE`, the default this block names unless the
  dispatch's prose said to set another (critique's adversarial profiles set
  `adversarial-scan`).

`peer-runner.mjs settle`, the block's first write, decides from the run ledger
what the workflow records: a run that launched and failed records `failed`
whatever `VERDICT` says, and a completed run whose answer was empty or
unreadable records `degraded`.
An answer that parses to nothing usable, only structural
shell, reads to `settle` like any other, so set `VERDICT` to `degraded` then.
Every check before settle stops the block with nothing written, and its
message says what to set.

Read `core/skills/_shared/references/verb-finalize.md`, the section named for
what you see, only when the step is not the plain one: the block stopped and
its message does not settle what to do; the dispatch's directory is gone, or
the run is still live; you run the block a second time after it wrote; or you
need the reason a step of the block is as it is. A normal step reads none of
it.

A synthesis verdict of `conflict` ends this verb on its conflict gate,
`{{conflict_gate}}`, with a bounded consensus round proposed before the
owner decides (ADR-0067 Decision 8). The proposal's `selected_next` is the
owner decision, after a bounded consensus round; its `rejected_alternatives`
include "the owner decides now", with the reason for this case (what the two
positions leave unweighed that a round between the peers would weigh); and its
`next_command` is `/runtime:consensus plan --task-file <the task file> --peers
claude,codex --max-rounds 2`, two rounds at most. In the phase note the task
file is spelled from the state root,
`.agentic-plugins/state/{{persona}}/consensus/<workflow id>.<run id>.md`; the
completion output gives the command the block prints, with its absolute
path.

Whenever `VERDICT` is `conflict`, write the contested items before you run
the block, with the file tool, as `contested.md` in the `TEXT_DIR` directory:
each CONFLICT item with both positions and their evidence, prepared as the
peer prompt was, since the consensus peers read it. They come from the peers'
positions, so never put them in the block: there the shell would read a line
of them as a command. With `VERDICT` set to `conflict`, a `contested.md`
missing, blank or not UTF-8 text stops the block before any write. The block
writes them to the task file (`consensus-task`), then appends the note and
records the gate with the run id in the same write as the next step
`owner-decision`. Nothing runs the consensus round: the owner does, then
rules, and clearing the gate retires the task file. When the block stops on a
conflict (the recorded verdict and `VERDICT` disagree, a conflict gate is
pending, or an earlier conflict of this phase has no ruling), its message says
what to set, and the reference's § A conflict says why.

{{#capability dispatch_target}}
In a critique under an autopilot run, the block also checks the critique cap
(C176, ADR-0072 Decision 2) before settle. At its cap (the subtask's round
count with the owner's grants, `state.mjs critique-cap-check` prints it):

- a next step that would start another round (`NEXT_STEP_KIND` `verb`, or a
  request whose `on_pass` is a verb) stops the block with nothing written;
- every MAJOR finding still open is deferred as a known limit, whatever its
  path, with its severity kept: for a code deliverable, `state` `deferred`
  with its one-line `limit` in `critique-findings.json`, and the same finding
  ids under `### Known limits (deferred)` in the note; for a document,
  `critique-close` at the cap has already deferred them in the review ledger
  (carried, ambiguous and left-open ones included, a reopened known limit
  excepted). The critique then ends as
  a clean one does, with `commit` (through a verify request whose `on_pass`
  is `commit` when the repository declares the whole suite);
- a CRITICAL, a recurring finding (one a refine already addressed: mark it
  `recurring`), one a peer contested (`conflict`), one a persona veto gate
  raised (`veto`) and, for a document, a refine-cap known limit this
  critique reopened (`limits_reopened` of `critique-close`) are never
  deferred: with any of them open the critique ends on the owner gate
  `critique-cap`, whose exits stay the owner's (`--grant-critique-rounds`,
  or acceptance as known limits).

The check reads the same findings the last write does, and judges them on the
outcome the last write will record for the attempt this block settles (a
launched run's from its ledger, as settle reads it, with `VERDICT`), so a
commit, a `done` or a request ending the loop with such a finding open, with
an undeferred MAJOR, or with no findings it can read stops the block before
settle; the last write judges it again under the lock. An attempt that
reviewed nothing (a peer run that failed or answered nothing, `VERDICT`
`degraded`, or `NO_RUN_REASON` other than `local-only`) never ends the loop
at the cap, whatever the findings file defers: end the critique on
`critique-cap` (run the block again with the same `TEXT_DIR`, `OWNER_GATE`
set to `critique-cap` and the findings under `### Critique cap reached` in
`note.md`, the reference's § Running the block again; after a verify form,
which an owner gate takes no request for, from a fresh `TEXT_DIR` with no
`verify-request.json`), or, when the peer can review now, dispatch the review
again (a failed run settled first, `peer-runner.mjs settle --run-id`) and
finalize the new run from a fresh `TEXT_DIR`. For a document (critique-scope
recorded the review ledger), the new review needs a ledger generation of its
own, opened after the failed run was settled and before the new dispatch: run
the critique-scope block again first (it opens the next generation, full, in
the same round), dispatch, and run the critique-close block on the new
review's findings with the `ledger` and `generation` that run printed; a
review dispatched with no generation of its own binds none, and its outcome
reads `unrecorded`. An owner gate always ends the
loop. Before the cap the rule is unchanged: only a rare-path MAJOR is
deferred, from the second round.

In a critique under an autopilot run, finish-verb also records the critique's
outcome (ADR-0072 groundwork), in the same write as the round count and the
next step, whatever form that write takes: the counts of CRITICAL and MAJOR
findings left open and each deferred finding with its known limit, from a
source the scripts read, never from the note. For a document (critique-scope
recorded the review ledger) the ledger is that source, and you write nothing.
For any other deliverable, write `critique-findings.json` in the text
directory with your file-writing tool:
`{"findings": [{"id", "severity", "state", "limit"?, "conflict"?, "veto"?, "recurring"?}]}`,
one entry per CRITICAL or MAJOR finding this critique judged (`state` `open`,
`deferred` with its one-line known `limit`, or `resolved`); MINOR and
SUGGESTION ones may be left out, except one flagged `conflict`, `veto` or
`recurring`, which is listed whatever its severity: the cap never lets the
loop end past it. An empty list says none is open. Keep a
finding's id across rounds: `state.mjs critique-outcome --workflow-path
"$ACTIVE"` lists the ids an earlier critique deferred (`prior_deferred`) and
the ids an earlier findings file flagged, listed open as a CRITICAL, or
listed open as a MAJOR and no later file resolved (`prior_protected`, the
flags kept even from an attempt that reviewed nothing), and a new finding
takes `C<round>-F<n>`. List each `prior_protected` finding in every later
file, whatever its severity, `open` or `resolved` (a file that leaves it out
is refused). A flagged one or a CRITICAL is never `deferred`, and while open
it is protected at the cap, flagged again or not; a MAJOR an earlier critique
run left open that this file lists open again came back after the refine
between them, so it is recurring, marked so whether or not you flag it, and
never `deferred` either (C4-F2). A deferred finding the file leaves out stays
deferred; only a MAJOR is deferred, and only from the subtask's second
critique (at the cap, every open MAJOR, as above), never one a peer
contested, a veto gate raised or a refine already addressed. The block checks the file before settle (`critique-outcome-check`),
refusing one finish-verb would refuse (fix it and run the block again). Only
once the critique cap check after it passed too does the block stage the file
with the settled run and the review ledger as it read it in the operation
directory (`OP_DIR`), where finish-verb reads it, and then keep its sha256 in
the text directory (`finalize-outcome.json`), so a file either check refused
is fixed in place, and a rerun after that takes the same file.
For a run that never launched, the check first registers its attempt, so an
earlier attempt's outcome stops vouching even when the check refuses. With no
file and no ledger the outcome is recorded `unrecorded`, and with a run that
never launched for a reason other than `local-only` (`NO_RUN_REASON`) it is
recorded `unreviewed`: a reader takes both as unknown.

{{/capability}}
In a critique with interactive continuation on (`interactive_continue`
`local` or `land`; not under an autopilot run), the settle counts the round
in the workflow's interactive critique count, and the block then judges it
at the interactive cap with `state.mjs critique-cap-dispose` (ADR-0074
Decision 4, item 1), after the settle and before the phase note, on the
findings file `critique-findings.json` in the text directory (the shape
above; for a document, none: the review ledger generation `critique-close`
closed, which at the cap has already deferred every open MAJOR it may, the
round taken as counted). Below the cap it goes on.
{{#capability dispatch_target}}
It records the round's outcome there, so a flagged finding or a CRITICAL
stays protected in the rounds after.
{{/capability}}
At the cap, with no CRITICAL, recurring, peer-contested or veto finding
open, the open MAJOR findings are recorded as known limits (each `deferred`
with its `limit` in the file) and it goes on; with one of them open it sets
the owner gate `critique-cap`, and the last write records that gate. An open
MAJOR not deferred at the cap, or findings it cannot judge, stop the block
with the settle its only write: defer them, or set `OWNER_GATE` to
`critique-cap` with the findings under `### Critique cap reached` in the
note, and run it again (the same text directory while the findings file
there is unchanged, else a fresh one). With continuation off it writes
nothing.

An owner gate named in `OWNER_GATE`, where the block has one, beside `VERDICT`
`conflict` stops the block before any write: the conflict ends on its own
gate. A conflict records no next step's
arguments: a `next-step.json` it finds is not recorded.

The last write, `finish-verb`, records the proposal's next step in closed-enum
{{^capability commit_surface}}
form: `--next-step-kind` `verb` (with `--next-step-verb`), `commit` (the owner
saves and commits the artifact; {{persona}} runs no commit itself) or `done`,
each closing the workflow `summary-complete`. End instead with an owner gate
when the owner must judge, with the judgment under the gate's heading in the
note:
{{/capability}}
{{#capability commit_surface}}
form: `--next-step-kind` `verb` (with `--next-step-verb`), `commit`
(`/{{persona}}:commit` commits the change, or closes the workflow when there is
none) or `done`, each closing the workflow `summary-complete`.
{{/capability}}
{{#capability dispatch_target}}
Under an autopilot run it records the next step only and leaves the terminal
marker for `/{{persona}}:commit`, the only command that closes a workflow
there (`core/skills/_shared/references/autopilot-mode.md`).
{{/capability}}
{{#capability commit_surface}}
End instead with an owner gate when the owner must judge, with the judgment
under the gate's heading in the note:
{{/capability}}

{{owner_gates}}
{{#capability dispatch_target}}
- `pr-handling` (heading `### Outward action needed`, anchor `pr-handling`):
  under an autopilot run, the task itself needs a push, a pull request or
  another outward action; interactively the user acts instead.
{{/capability}}

The owner-decision form below records the gate with the next step in one
write and leaves the workflow open, not terminal, until the owner resolves it.
{{#capability dispatch_target}}

Set `OP_DIR` to the operation directory the Phase 0 bootstrap or resume block
printed (`OP_DIR=<path>`), or leave it empty when it printed none. A value left
unfilled stops the block before any write.

**The verify form** (ADR-0068 Decision 5). Under an autopilot run that offers
verification (Phase 0's preflight banner says so: `This run offers
verification`), the long checks this verb's change
needs are not run in its step: the driver runs them, with no LLM, after the
step ends (§ Long checks in `/{{persona}}:compose`, `/{{persona}}:refine` and
`/{{persona}}:critique` says which are long).
To hand them over, write `verify-request.json` in the text directory with your
file-writing tool before the block; the block then ends with the next step
`verify` and the request, in place of the verb form. The request is JSON: an
ordered list of `checks`, each a `kind` the repository declares
(`.agentic-plugins/verify-checks.json` at the run's baseline) with its `args`
as data (the files of the tested tree a check names, a mutation spec and its
case ids); `on_pass`, the next step once every check passed on the unchanged
tree (`verb` with its `verb`, `commit` or `done`, and its confidence); and
`confidence`, which is the proposal's and `CONFIDENCE`'s. For example:

```json
{
  "checks": [
    { "kind": "test", "args": { "files": ["tests/persona-pipeline/test-verify-record.mjs"] } },
    { "kind": "mutate", "args": { "spec": "scripts/mutation-specs/verify-runbooks.mjs", "ids": ["K1", "F1"] } }
  ],
  "on_pass": { "kind": "verb", "verb": "critique", "confidence": "HIGH" },
  "confidence": "HIGH"
}
```

Size the request by its `on_pass` (ADR-0068 Decision 5, amendment of
2026-11-10). With `on_pass` a verb the request is intermediate: name only the
test files the change touches, never the whole suite or a broad mutation set
(the driver adds the small and medium tests the change selects, and leaves the
large ones to the final run), and name mutation cases only for gate or
fail-closed code. With `on_pass` `commit` or `done` it is final: name the
whole suite, the `test-suite` check, when the repository declares it. The
driver takes the commit only with that suite passed on the tree as it is, and
resumes a verb that asks for the commit without it. A request that names more
than 6 mutation case ids in all is refused.

Then `next-action.txt` names the verification (for example `Verify: the
changed tests and the mutation cases, then critique`). When every check
passed, the driver dispatches `on_pass`; otherwise it resumes this verb, whose
Phase 0 prints the results. The block checks the request before its first
write, so a request it would refuse stops it with nothing written: fix the
request, or remove the file to end with the verb form. Once it has written,
a request added, removed or changed stops a rerun: the block keeps the form it
took in the text directory (`finalize-verify.json`). A conflict takes no
request, and neither does any other owner gate: a step that ends on its
owner's judgment writes no `verify-request.json`. Set `OWNER_GATE` in the
block to the gate whenever the step ends on one: the last write is then the
owner-decision form, which records that gate with the anchor the gate list
above names, in place of the verb or verify form. With no
`verify-request.json`, the block ends with the verb form as always.

`NEXT_STEP_KIND` in the block names the verb form's next step: `verb` (the
verb its last write names), or `commit` or `done` when the result selects one
of them; set it rather than editing the last write's flags.
{{/capability}}

```bash
TEXT_DIR='<directory from step 1>'
DISPATCH_DIR='<the directory the dispatch block ran with; empty when no run launched; the run ledger directory when a run launched and that directory is gone>'
DISPATCH_TEXT_DIR='<the directory the dispatch block ran with, a run launched or not; empty when no dispatch block ran>'
VERDICT='<the synthesis verdict>'
CONFIDENCE='<HIGH|MEDIUM|LOW>'
# Why no run launched (peer-unavailable, local-only, privacy-gate or
# owner-skip); empty when a run launched.
NO_RUN_REASON=''
# The ensemble type the dispatch ran with, or would have (its ENSEMBLE_TYPE).
ATTEMPT_TYPE={{ensemble_type}}
{{#capability dispatch_target}}
OP_DIR='<the operation directory the Phase 0 block printed as OP_DIR; empty when it printed none>'
# The owner gate this step ends on, when it ends on one; empty otherwise.
# Naming it selects the last write's owner-decision form, which records it.
OWNER_GATE=''
# The verb form's next step: verb (the verb its last write names), or commit
# or done when the result selects one of them; the last write records it.
NEXT_STEP_KIND='verb'
{{/capability}}
{{^capability dispatch_target}}
# No owner gate is named in this block: only the interactive cap's dispose
# below sets one, never a value the shell inherited.
OWNER_GATE=''
{{/capability}}
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A fresh shell: the workflow and the run are found again here, never carried
# from an earlier block.
PERSONA={{name}}
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch; nothing was written." >&2; exit 1; }
{{#capability dispatch_target}}
case "$OP_DIR" in
  *'<'*) echo "✗ OP_DIR is not set to the operation directory Phase 0 printed (empty when it printed none); nothing was written." >&2; exit 1 ;;
esac
{{/capability}}
case "$DISPATCH_TEXT_DIR" in
  *'<'*) echo "✗ DISPATCH_TEXT_DIR is not set to the directory the dispatch block ran with (empty when no dispatch block ran); nothing was written." >&2; exit 1 ;;
esac
case "$VERDICT" in
  ''|*'<'*) echo "✗ VERDICT is not set to the synthesis verdict; nothing was written." >&2; exit 1 ;;
esac
# The last write's confidence, checked before settle, the first write.
case "$CONFIDENCE" in
  HIGH|MEDIUM|LOW) ;;
  *) echo "✗ CONFIDENCE is not HIGH, MEDIUM or LOW, the proposal's confidence the last write records; nothing was written." >&2; exit 1 ;;
esac
# C163 A1a — why no run launched, which settle records for a review's attempt.
case "$NO_RUN_REASON" in
  ''|peer-unavailable|local-only|privacy-gate|owner-skip) ;;
  *) echo "✗ NO_RUN_REASON is not peer-unavailable, local-only, privacy-gate or owner-skip (empty when a run launched); nothing was written." >&2; exit 1 ;;
esac
# The runner's grammar for a type: a lowercase letter, then up to 40
# lowercase letters or hyphens, spelled out (a range follows the locale).
case "$ATTEMPT_TYPE" in
  ''|[!abcdefghijklmnopqrstuvwxyz]*|*[!abcdefghijklmnopqrstuvwxyz-]*|??????????????????????????????????????????*) echo "✗ ATTEMPT_TYPE is not an ensemble type (the dispatch's ENSEMBLE_TYPE); nothing was written." >&2; exit 1 ;;
esac
{{#capability dispatch_target}}
# The owner gate selects the last write's owner-decision form, with the anchor
# the gate list names. A gate this verb does not end on with it, and a gate's
# heading in note.md while OWNER_GATE is empty, stop the block here, before
# settle, its first write.
OWNER_GATE_ANCHOR=''
case "$OWNER_GATE" in
  '') ;;
  scope-routing) OWNER_GATE_ANCHOR=routing-recommendation ;;
  pr-handling) OWNER_GATE_ANCHOR=pr-handling ;;
  recurring-finding) [ {{verb}} != refine ] || OWNER_GATE_ANCHOR=recurring-finding ;;
  decide-conflict) [ {{verb}} != decide ] || OWNER_GATE_ANCHOR=ensemble-synthesis ;;
  critique-cap) [ {{verb}} != critique ] || OWNER_GATE_ANCHOR=critique-cap ;;
esac
[ -z "$OWNER_GATE" ] || [ -n "$OWNER_GATE_ANCHOR" ] \
  || { echo "✗ OWNER_GATE is $OWNER_GATE, which is not a gate this verb ends on with the owner-decision form (the gate list above names them); nothing was written." >&2; exit 1; }
[ -n "$OWNER_GATE" ] || ! grep -Eq '^ {0,3}###[[:blank:]]+(Recurring finding|Routing recommendation|Outward action needed|Critique cap reached)([[:space:]]|$)' "$TEXT_DIR/note.md" 2>/dev/null \
  || { echo "✗ note.md in TEXT_DIR ($TEXT_DIR) records an owner gate (its heading), but OWNER_GATE is empty: set OWNER_GATE to that gate, and the last write records it. Nothing was written." >&2; exit 1; }
case "$NEXT_STEP_KIND" in
  verb|commit|done) ;;
  *) echo "✗ NEXT_STEP_KIND is not verb, commit or done, the verb form's next step; nothing was written." >&2; exit 1 ;;
esac
{{/capability}}
# The run's id, from the result the runner wrote beside the dispatch's prompt
# or, when DISPATCH_DIR is the run's own ledger directory, from its
# handle.json. Exit 5: an empty DISPATCH_DIR, the empty id, no run launched.
# Exit 2: the handle names another workflow. Exit 3: the handle cannot be read
# as the run's. Exit 4: the result is empty or the handle gone, so the
# dispatch's own record decides (its id printed). Exit 1: no result, or no
# well-formed run id.
RUN_ID="$(node -e 'const [d,w]=process.argv.slice(1);if(d==="")process.exit(5);const fs=require("fs"),p=require("path");const good=(v)=>typeof v==="string"&&/^[A-Za-z0-9._:-]+$/.test(v)&&!v.includes("..");const same=(a,b)=>{try{return fs.realpathSync(a)===fs.realpathSync(b)}catch{return p.resolve(a)===p.resolve(b)}};const bound=(h,id)=>{if(h===null||typeof h!=="object"||h.run_id!==id)process.exit(3);if(typeof h.workflow_path!=="string"||!same(h.workflow_path,w))process.exit(2);process.stdout.write(id);process.exit(0)};let t,r,h;try{t=fs.readFileSync(p.join(d,"prompt.xml.run.json"),"utf8")}catch(e){if(!(e&&e.code==="ENOENT"))process.exit(1);try{h=fs.readFileSync(p.join(d,"handle.json"),"utf8")}catch(e){process.exit(e&&(e.code==="ENOENT"||e.code==="ENOTDIR")?1:3)}const id=p.basename(p.resolve(d));if(!good(id))process.exit(1);try{h=JSON.parse(h)}catch{process.exit(3)}bound(h,id)}if(t.trim()==="")process.exit(4);try{r=JSON.parse(t)}catch{process.exit(1)}const id=r&&r.run_id;if(!good(id))process.exit(1);try{h=fs.readFileSync(r.handle_path,"utf8")}catch(e){if(e&&e.code==="ENOENT"){process.stdout.write(id);process.exit(4)}process.exit(3)}try{h=JSON.parse(h)}catch{process.exit(3)}bound(h,id)' "$DISPATCH_DIR" "$ACTIVE")"
RUN_READ=$?
if [ "$RUN_READ" -eq 2 ]; then
  echo "✗ The run in DISPATCH_DIR ($DISPATCH_DIR) is not one of $ACTIVE: its handle names another workflow, or none (a peer-now or manual run, dispatched for no workflow); nothing was written. Finalize on the branch whose workflow the dispatch ran for; a run dispatched for no workflow is not this finalize's to settle." >&2
  exit 1
elif [ "$RUN_READ" -eq 3 ]; then
  echo "✗ The handle of the run in DISPATCH_DIR ($DISPATCH_DIR) cannot be read as that run's, so the run cannot be bound to $ACTIVE; nothing was written." >&2
  exit 1
elif [ "$RUN_READ" -eq 4 ]; then
  # The run the dispatch recorded before the launch (prompt.xml.dispatch.json),
  # for the workflow found above only; a run the result names must be that one.
  RUN_ID="$(node -e 'const [d,w,named]=process.argv.slice(1);const fs=require("fs"),p=require("path");const same=(a,b)=>{try{return fs.realpathSync(a)===fs.realpathSync(b)}catch{return p.resolve(a)===p.resolve(b)}};let m;try{m=JSON.parse(fs.readFileSync(p.join(d,"prompt.xml.dispatch.json"),"utf8"))}catch{process.exit(1)}const id=m&&m.run_id;if(typeof id!=="string"||!/^[A-Za-z0-9._:-]+$/.test(id)||id.includes("..")||(named!==""&&named!==id))process.exit(1);if(typeof m.workflow_path!=="string"||!same(m.workflow_path,w))process.exit(2);process.stdout.write(id)' "$DISPATCH_DIR" "$ACTIVE" "$RUN_ID")"
  case $? in
    0) ;;
    2) echo "✗ The run in DISPATCH_DIR ($DISPATCH_DIR) was dispatched for another workflow than $ACTIVE; nothing was written. Finalize on the branch whose workflow the dispatch ran for." >&2; exit 1 ;;
    *) echo "✗ The runner left no usable result in DISPATCH_DIR ($DISPATCH_DIR), and prompt.xml.dispatch.json there is missing, malformed or names another run; nothing was written. When the run launched, set DISPATCH_DIR to its ledger directory, the one holding the envelope.json the synthesis read, and run this block again; with no ledger directory either, settle the run by hand (peer-runner.mjs settle --run-id), then run this block with DISPATCH_DIR empty from a fresh TEXT_DIR. When the runner refused before any ledger (prompt.xml.err says why), no run launched: leave DISPATCH_DIR empty." >&2; exit 1 ;;
  esac
elif [ "$RUN_READ" -eq 5 ]; then
  # No run launched: the empty id, which settle accepts only when no attempt
  # of this phase is open.
  :
elif [ "$RUN_READ" -ne 0 ]; then
  echo "✗ prompt.xml.run.json in DISPATCH_DIR ($DISPATCH_DIR) is missing or names no well-formed run id, and DISPATCH_DIR is no run ledger directory; nothing was written. Set DISPATCH_DIR to the directory the dispatch block ran with; leave it empty when no run launched (prompt.xml.err there says why), or, when a run launched and that directory is gone, set it to the run's ledger directory, the one holding the envelope.json the synthesis read." >&2
  exit 1
fi
# The run this block settles is kept in TEXT_DIR (finalize-run.json) before
# settle, the empty id too, so a rerun settles the same run. Exit 3: another
# run was kept. Exit 7: the record is malformed, or of another workflow or
# phase.
KEPT_ID="$(node -e 'const [rec,id,w,ph]=process.argv.slice(1);const fs=require("fs"),p=require("path");const good=(v)=>typeof v==="string"&&(v===""||/^[A-Za-z0-9._:-]+$/.test(v)&&!v.includes(".."));const same=(a,b)=>{try{return fs.realpathSync(a)===fs.realpathSync(b)}catch{return p.resolve(a)===p.resolve(b)}};let m,has=true;try{m=JSON.parse(fs.readFileSync(rec,"utf8"))}catch(e){if(!(e&&e.code==="ENOENT"))process.exit(7);has=false}if(has&&(!m||!good(m.run_id)||m.phase!==ph||typeof m.workflow_path!=="string"||!same(m.workflow_path,w)))process.exit(7);if(has&&m.run_id!==id){process.stdout.write(m.run_id);process.exit(3)}if(!has){try{fs.writeFileSync(rec,JSON.stringify({run_id:id,workflow_path:w,phase:ph})+"\n")}catch{process.exit(8)}}process.stdout.write(id);process.exit(0)' "$TEXT_DIR/finalize-run.json" "$RUN_ID" "$ACTIVE" {{verb}})"
case $? in
  0) ;;
  3) echo "✗ finalize-run.json in TEXT_DIR ($TEXT_DIR), left by an earlier run of this block, keeps run '$KEPT_ID', not '$RUN_ID'; nothing was written. Use a fresh TEXT_DIR for each finalize." >&2; exit 1 ;;
  7) echo "✗ finalize-run.json in TEXT_DIR ($TEXT_DIR), left by an earlier run of this block, is malformed or names another workflow or phase than this one of $ACTIVE; nothing was written. Use a fresh TEXT_DIR for each finalize." >&2; exit 1 ;;
  8) echo "✗ Could not keep the run in TEXT_DIR ($TEXT_DIR) as finalize-run.json; nothing was written." >&2; exit 1 ;;
  *) echo "✗ Could not check finalize-run.json in TEXT_DIR ($TEXT_DIR); nothing was written." >&2; exit 1 ;;
esac
{{#capability dispatch_target}}
# ADR-0068 Decision 5 — the verify form: a request the agent wrote in
# TEXT_DIR (verify-request.json) makes the last write record it with the next
# step verify, in place of the verb form. It is checked here with the last
# write's own checks, before settle, the first write; a conflict takes none,
# nor does an owner gate.
VERIFY_FILE="$TEXT_DIR/verify-request.json"
VERIFY_FORM=''
if [ -e "$VERIFY_FILE" ] || [ -L "$VERIFY_FILE" ]; then
  VERIFY_FORM=verify
  [ "$VERDICT" != conflict ] || { echo "✗ verify-request.json is in TEXT_DIR ($TEXT_DIR), but VERDICT is conflict: a conflict ends on its gate and takes no request. Remove the file; nothing was written." >&2; exit 1; }
  [ -z "$OWNER_GATE" ] || { echo "✗ verify-request.json is in TEXT_DIR ($TEXT_DIR), but OWNER_GATE is $OWNER_GATE: a step that ends on its owner's judgment takes no request, or the driver would run on past it. Remove the file, and the owner-decision form records the gate; nothing was written." >&2; exit 1; }
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" verify-request-check \
    --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
    --request-file "$VERIFY_FILE" --next-step-confidence "$CONFIDENCE" \
    --settling-run-id "$RUN_ID" > /dev/null \
    || { echo "✗ The last write would refuse verify-request.json in TEXT_DIR ($TEXT_DIR), for the reason above; nothing was written. Fix the request, or remove it to end with the verb form, and run this block again." >&2; exit 1; }
fi
{{/capability}}
{{#capability dispatch_target}}
# The next step the last write records, for next-step.json (below): none for
# an owner gate or the verify form.
DETAIL_TAKES=yes
DETAIL_KIND="$NEXT_STEP_KIND"
DETAIL_VERB=''
[ -z "$OWNER_GATE" ] && [ -z "$VERIFY_FORM" ] || DETAIL_TAKES=''
[ "$NEXT_STEP_KIND" != verb ] || DETAIL_VERB={{next_verb}}
{{/capability}}
{{^capability dispatch_target}}
# The next step the last write records, for next-step.json (below); change
# them with the last write's --next-step-* flags.
DETAIL_TAKES=yes
DETAIL_KIND='verb'
DETAIL_VERB={{next_verb}}
{{/capability}}
{{> next-step-detail}}
# The texts the agent wrote with its file tool (ADR-0059, amendment of
# 2026-10-10), each held to every reader's rule before any write: strict
# UTF-8, no NUL byte, and text left once blanks are trimmed.
for TEXT_FILE in note.md summary.txt next-action.txt; do
  node -e 'let t;try{t=new TextDecoder("utf-8",{fatal:true}).decode(require("fs").readFileSync(process.argv[1]))}catch{process.exit(1)}process.exit(t.includes("\0")||t.trim()===""?1:0)' "$TEXT_DIR/$TEXT_FILE" || { echo "✗ $TEXT_FILE in TEXT_DIR ($TEXT_DIR) is missing, blank or not UTF-8 text; write it with the file tool first. Nothing was written." >&2; exit 1; }
done
# The contested items a conflict ends on, from contested.md, held to the same
# rule here: a conflict without them would stop after the settle, before the
# gate.
if [ "$VERDICT" = conflict ]; then
  node -e 'let t;try{t=new TextDecoder("utf-8",{fatal:true}).decode(require("fs").readFileSync(process.argv[1]))}catch{process.exit(1)}process.exit(t.includes("\0")||t.trim()===""?1:0)' "$TEXT_DIR/contested.md" || { echo "✗ contested.md in TEXT_DIR ($TEXT_DIR) is missing, blank or not UTF-8 text; a conflict needs the contested items: write them with the file tool first. Nothing was written." >&2; exit 1; }
fi
# The run id where the later steps of this variant read it: state.mjs's
# parser takes a value opening with "--" as a flag, and a conflict's run id
# names its task file and its gate (state.mjs isSafeConsensusRunId).
case "$RUN_ID" in
  --*) echo "✗ Run id '$RUN_ID' opens with '--', which state.mjs reads as a flag; nothing was written. Settle the run by hand (peer-runner.mjs settle --run-id), then run this block with DISPATCH_DIR empty from a fresh TEXT_DIR." >&2; exit 1 ;;
esac
if [ "$VERDICT" = conflict ] && [ -n "$RUN_ID" ]; then
  node -e 'process.exit(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(process.argv[1])?0:1)' "$RUN_ID" || { echo "✗ VERDICT is conflict, but run id '$RUN_ID' cannot name a consensus task file or a gate (a letter or digit, then letters, digits, _ and -, 128 at most, as the runbook's dispatch makes them); nothing was written. Dispatch the review again with the runbook's dispatch block, settle this run by hand (peer-runner.mjs settle --run-id), and finalize the new run." >&2; exit 1; }
fi
# R4 K2, L1, L2 — the conflict itself holds the phase, from the workflow's
# own record, read before settle: every result this phase recorded, and the
# gate. HOLD is empty, or names what holds the finish: this verb's pending
# conflict gate (gate), a conflict with no ruling (its run id), or one whose
# id could never name a gate (owner). A read that fails, or prints no
# workflow, stops the block too.
WF_JSON="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" read --workflow-path "$ACTIVE")" \
  || { echo "✗ Could not read the results recorded on $ACTIVE; nothing was written." >&2; exit 1; }
HOLD="$(printf '%s' "$WF_JSON" | node -e 'let s="";process.stdin.setEncoding("utf8");process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const [w,ph,g,run,v]=process.argv.slice(1);const fs=require("fs"),p=require("path");let o;try{o=JSON.parse(s)}catch{process.exit(1)}if(o===null||typeof o!=="object")process.exit(1);const safe=(id)=>/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id);const named=(id)=>id===""?"(no id)":id;if(o.awaiting_owner_gate===g){const gr=typeof o.awaiting_owner_run_id==="string"?o.awaiting_owner_run_id:"";if(gr===""||run!==gr||v!=="conflict")process.stdout.write("gate "+named(gr));process.exit(0)}const held=(Array.isArray(o.ensemble_results)?o.ensemble_results:[]).filter((e)=>e&&e.phase===ph&&e.verdict==="conflict").map((e)=>typeof e.run_id==="string"?e.run_id:"").filter((id)=>!(safe(id)&&typeof o.workflow_id==="string"&&fs.existsSync(p.join(p.dirname(p.dirname(w)),"consensus",o.workflow_id+"."+id+".resolved.md"))));if(held.length===0||(v==="conflict"&&run!==""&&held.includes(run)))process.exit(0);const owner=held.find((id)=>!safe(id));process.stdout.write(owner===undefined?"conflict "+held[0]:"owner "+named(owner))})' "$ACTIVE" {{verb}} {{conflict_gate_word}} "$RUN_ID" "$VERDICT")" \
  || { echo "✗ The read of $ACTIVE printed no workflow; nothing was written." >&2; exit 1; }
HELD_RUN="${HOLD#* }"
case "$HOLD" in
  '') ;;
  'gate (no id)')
    echo "✗ This verb's conflict gate is pending and names no run: until the owner rules on it, no run of this block can finish the verb. The owner resolves the gate first; nothing was written." >&2
    exit 1 ;;
  gate\ *)
    echo "✗ This verb's conflict gate is pending for run $HELD_RUN: until the owner rules on it, only that run, finalized again with VERDICT conflict, can run this block, so VERDICT $VERDICT for run '$RUN_ID' cannot. The owner resolves the gate first; nothing was written." >&2
    exit 1 ;;
  owner\ *)
    echo "✗ Run $HELD_RUN is recorded in this phase with the verdict conflict, and no owner ruling names it: a recorded conflict ends on its gate. Its id cannot name a consensus task file or a gate (a letter or digit, then letters, digits, _ and -, 128 at most), so no run of this block can end it on its gate: the conflict is the owner's to decide, outside this block. Nothing was written." >&2
    exit 1 ;;
  *)
    echo "✗ Run $HELD_RUN is recorded in this phase with the verdict conflict, and no owner ruling names it: a recorded conflict ends on its gate, so only that run, finalized with VERDICT conflict, can finish the verb, not VERDICT $VERDICT for run '$RUN_ID'. Finalize that run first: set DISPATCH_DIR to its directory, or to its ledger directory when that is gone, VERDICT to conflict, write contested.md, and run this block from a fresh TEXT_DIR. Nothing was written." >&2
    exit 1 ;;
esac
{{#capability dispatch_target}}
# A conflict ends on its own gate, bound to its run: an owner gate named
# beside it would be dropped by the conflict branch.
[ -z "$OWNER_GATE" ] || [ "$VERDICT" != conflict ] \
  || { echo "✗ OWNER_GATE is $OWNER_GATE, but VERDICT is conflict: a conflict ends on its own gate, bound to its run. Leave OWNER_GATE empty; nothing was written." >&2; exit 1; }
{{/capability}}
{{#capability dispatch_target}}
# ADR-0072 groundwork — a critique's outcome, checked before settle, the first
# write, by a state.mjs that names the check. The findings file the agent
# wrote (critique-findings.json; none for a document, whose review ledger
# records it) is read once for its sha256, which the check takes, so the bytes
# it checks and stages are those; it refuses a file finish-verb would refuse.
# Only after the critique cap check below passed is the file staged, with this
# critique run and the run this block settles, in OP_DIR, where finish-verb,
# the last write, whatever form it takes, reads the input staged for the run
# this block names (--staged-*), no other, and its digest kept in TEXT_DIR
# (finalize-outcome.json, null for no file): so a file either check refused can
# be fixed in the same TEXT_DIR and OP_DIR, and a rerun after a write takes the
# same file: one added, removed or changed since (exit 3) stops it.
OUTCOME_CHECKED=''
if [ {{verb}} = critique ] && grep -q -e "'critique-outcome-check'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
  FINDINGS_FILE=''
  if [ -e "$TEXT_DIR/critique-findings.json" ] || [ -L "$TEXT_DIR/critique-findings.json" ]; then
    FINDINGS_FILE="$TEXT_DIR/critique-findings.json"
  fi
  FINDINGS_SHA="$(node -e 'const [rec,f]=process.argv.slice(1);const fs=require("fs");let now=null;try{now=require("crypto").createHash("sha256").update(fs.readFileSync(f)).digest("hex")}catch(e){if(!(e&&e.code==="ENOENT"))process.exit(1)}let m;try{m=JSON.parse(fs.readFileSync(rec,"utf8"))}catch(e){if(!(e&&e.code==="ENOENT"))process.exit(7);process.stdout.write(now??"");process.exit(0)}if(m===null||typeof m!=="object"||!(m.findings_sha256===null||typeof m.findings_sha256==="string"&&/^[0-9a-f]{64}$/.test(m.findings_sha256)))process.exit(7);if(m.findings_sha256!==now)process.exit(3);process.stdout.write(now??"")' "$TEXT_DIR/finalize-outcome.json" "$TEXT_DIR/critique-findings.json")" && PIN_RC=0 || PIN_RC=$?
  case "$PIN_RC" in
    0) ;;
    3) echo "✗ finalize-outcome.json in TEXT_DIR ($TEXT_DIR), left by an earlier run of this block, keeps another findings file than critique-findings.json there gives now (it was added, removed or changed since); nothing was written. Put the file back as it was, or finalize from a fresh TEXT_DIR." >&2; exit 1 ;;
    7) echo "✗ finalize-outcome.json in TEXT_DIR ($TEXT_DIR) is malformed; nothing was written. Use a fresh TEXT_DIR for each finalize." >&2; exit 1 ;;
    *) echo "✗ Could not read critique-findings.json, or keep its digest as finalize-outcome.json, in TEXT_DIR ($TEXT_DIR); nothing was written." >&2; exit 1 ;;
  esac
  # A run that never launched is named by the key and type its settle derives
  # its attempt id from (TEXT_DIR, ATTEMPT_TYPE), so the outcome binds that
  # attempt and no other; a launched run, with the verdict settle records for
  # it, so a run that failed is judged as the last write will judge it.
  set --
  if [ -n "$RUN_ID" ]; then
    set -- --settled-verdict "$VERDICT"
  else
    set -- --settled-attempt-key "$TEXT_DIR" --settled-attempt-type "$ATTEMPT_TYPE" --no-run-reason "$NO_RUN_REASON"
  fi
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" critique-outcome-check \
    --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
    --findings-file "$FINDINGS_FILE" --findings-sha256 "$FINDINGS_SHA" \
    --settled-run-id "$RUN_ID" "$@" > /dev/null \
    || { echo "✗ The last write would refuse critique-findings.json in TEXT_DIR ($TEXT_DIR), for the reason above; nothing was written. Fix the file (or remove it for a document, whose outcome the review ledger records), and run this block again." >&2; exit 1; }
  OUTCOME_CHECKED=1
fi
{{/capability}}
{{#capability dispatch_target}}
# C176, ADR-0072 Decision 2 — the critique cap, before settle, the first
# write, after the outcome check above registered a run that never launched: under an autopilot run, a critique at its cap stops here with nothing
# written when its next step would start another round, or when it would end
# the loop (commit, done, or a request whose on_pass is one) while a CRITICAL,
# a recurring, peer-contested or veto finding, or an undeferred MAJOR is open,
# or with no findings the check can read: the findings file below for a code
# deliverable, the review ledger this critique closed for a document. An
# owner gate ends the loop whatever is open. The check refuses nothing
# interactively, nor in any other verb. Nothing is staged or pinned yet, so
# the findings file it refused is fixed in place and the block run again.
if [ {{verb}} = critique ] && [ -z "$OWNER_GATE" ] && [ "$VERDICT" != conflict ]; then
  CAP_FINDINGS=''
  if [ -e "$TEXT_DIR/critique-findings.json" ] || [ -L "$TEXT_DIR/critique-findings.json" ]; then
    CAP_FINDINGS="$TEXT_DIR/critique-findings.json"
  fi
  if [ -n "$VERIFY_FORM" ]; then
    set -- --request-file "$VERIFY_FILE"
  elif [ "$NEXT_STEP_KIND" = verb ]; then
    set -- --next-step-kind verb --next-step-verb {{next_verb}}
  else
    set -- --next-step-kind "$NEXT_STEP_KIND"
  fi
  # The run this block settles, with the verdict settle records for it, or the
  # no-run attempt with its key, type and reason, so the check judges the
  # outcome the last write will record for it.
  if [ -n "$RUN_ID" ]; then
    set -- "$@" --settled-verdict "$VERDICT"
  else
    set -- "$@" --settled-attempt-key "$TEXT_DIR" --settled-attempt-type "$ATTEMPT_TYPE" --no-run-reason "$NO_RUN_REASON"
  fi
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" critique-cap-check \
    --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host "${AGENTIC_HOST:-claude}" "$@" \
    --next-step-confidence "$CONFIDENCE" --findings-file "$CAP_FINDINGS" \
    --settled-run-id "$RUN_ID" > /dev/null \
    || { echo "✗ The last write would refuse this critique's next step at the critique cap, for the reason above; nothing was written. Defer every open MAJOR as a known limit (state deferred with its limit in critique-findings.json, and under ### Known limits (deferred) in note.md) and end with commit, or, when a CRITICAL, recurring, peer-contested or veto finding, or for a document a refine-cap known limit this critique reopened, is open, set OWNER_GATE to critique-cap with the open findings under ### Critique cap reached in note.md, and run this block again. A review that vouches for nothing (the reason says so) takes no deferral: set OWNER_GATE to critique-cap, or dispatch the review again (for a document, after the critique-scope block, and closed with critique-close) and finalize the new run from a fresh TEXT_DIR. A known-limits-outstanding refusal (a document's refine-cap limit still shown or lapsed): run known-limits-reconcile first; under the run it stops for the owner, who reconciles the section interactively." >&2; exit 1; }
fi
{{/capability}}
{{#capability dispatch_target}}
# ADR-0072 groundwork — both checks passed: the findings file, at the digest
# read above (a file changed since is refused), is staged for finish-verb, and
# only then is its digest kept in TEXT_DIR.
if [ -n "$OUTCOME_CHECKED" ]; then
  set --
  if [ -n "$RUN_ID" ]; then
    set -- --settled-verdict "$VERDICT"
  else
    set -- --settled-attempt-key "$TEXT_DIR" --settled-attempt-type "$ATTEMPT_TYPE" --no-run-reason "$NO_RUN_REASON"
  fi
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" critique-outcome-check \
    --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
    --findings-file "$FINDINGS_FILE" --findings-sha256 "$FINDINGS_SHA" \
    --settled-run-id "$RUN_ID" --stage-dir "$OP_DIR" "$@" > /dev/null \
    || { echo "✗ The last write would refuse critique-findings.json in TEXT_DIR ($TEXT_DIR), or it could not be staged in OP_DIR, for the reason above; nothing was written. Put the file back as it was checked, or finalize from a fresh TEXT_DIR, and run this block again." >&2; exit 1; }
  node -e 'const [rec,sha]=process.argv.slice(1);const fs=require("fs");const want=sha===""?null:sha;try{fs.writeFileSync(rec,JSON.stringify({findings_sha256:want})+"\n",{flag:"wx"});process.exit(0)}catch(e){if(!(e&&e.code==="EEXIST"))process.exit(1)}let m;try{m=JSON.parse(fs.readFileSync(rec,"utf8"))}catch{process.exit(1)}process.exit(m!==null&&typeof m==="object"&&m.findings_sha256===want?0:1)' "$TEXT_DIR/finalize-outcome.json" "$FINDINGS_SHA" \
    || { echo "✗ Could not keep the digest of critique-findings.json as finalize-outcome.json in TEXT_DIR ($TEXT_DIR), or another run of this block kept another one there meanwhile; nothing was written. Finalize from a fresh TEXT_DIR." >&2; exit 1; }
fi
{{/capability}}
{{#capability dispatch_target}}
# The verify form, kept in TEXT_DIR (finalize-verify.json: the request's
# sha256, or null for the verb form) after every check above: a rerun takes
# the same form, and a request added, removed or changed since (exit 3) stops
# it before any write.
node -e 'const [rec,f]=process.argv.slice(1);const fs=require("fs");let now=null;try{now=require("crypto").createHash("sha256").update(fs.readFileSync(f)).digest("hex")}catch(e){if(!(e&&e.code==="ENOENT"))process.exit(1)}let m;try{m=JSON.parse(fs.readFileSync(rec,"utf8"))}catch(e){if(!(e&&e.code==="ENOENT"))process.exit(7);try{fs.writeFileSync(rec,JSON.stringify({request_sha256:now})+"\n")}catch{process.exit(8)}process.exit(0)}if(m===null||typeof m!=="object"||!(m.request_sha256===null||typeof m.request_sha256==="string"&&/^[0-9a-f]{64}$/.test(m.request_sha256)))process.exit(7);process.exit(m.request_sha256===now?0:3)' "$TEXT_DIR/finalize-verify.json" "$VERIFY_FILE"
case $? in
  0) ;;
  3) echo "✗ finalize-verify.json in TEXT_DIR ($TEXT_DIR), left by an earlier run of this block, keeps another form than verify-request.json there gives now (the request was added, removed or changed since); nothing was written. Put the request back as it was, or finalize from a fresh TEXT_DIR." >&2; exit 1 ;;
  7) echo "✗ finalize-verify.json in TEXT_DIR ($TEXT_DIR) is malformed; nothing was written. Use a fresh TEXT_DIR for each finalize." >&2; exit 1 ;;
  *) echo "✗ Could not read verify-request.json, or keep the form as finalize-verify.json, in TEXT_DIR ($TEXT_DIR); nothing was written." >&2; exit 1 ;;
esac
{{/capability}}

# C163 A1a — the review attempt of a run that never launched: its type, why,
# and the key its id derives from, passed only to a peer-runner that names
# these flags, as the positional parameters settle takes last ("$@").
set --
if grep -q -e "'--no-run-reason'" "$CLAUDE_PLUGIN_ROOT/scripts/peer-runner.mjs" 2>/dev/null; then
  set -- --ensemble-type "$ATTEMPT_TYPE" --no-run-reason "$NO_RUN_REASON" --attempt-key "$TEXT_DIR"
fi
# ADR-0069 Decision 1, item 6 — with no run launched, what the local reviewers
# read, when the agent wrote it (subject.json in TEXT_DIR, as the dispatch's).
if [ -f "$TEXT_DIR/subject.json" ] && grep -q -e "'--subject-file'" "$CLAUDE_PLUGIN_ROOT/scripts/peer-runner.mjs" 2>/dev/null; then
  set -- "$@" --subject-file "$TEXT_DIR/subject.json"
fi
# ADR-0066 PC2b — settle the ensemble attempt from its ledger: the first write
# and the one judge of the run. Its refusal stops the block before any write.
node "$CLAUDE_PLUGIN_ROOT/scripts/peer-runner.mjs" settle \
  --repo-root "$REPO_ROOT" --workflow-path "$ACTIVE" \
  --host "${AGENTIC_HOST:-claude}" --phase {{verb}} --run-id "$RUN_ID" \
  --verdict "$VERDICT" --summary-file "$TEXT_DIR/summary.txt" "$@" || exit $?

# ADR-0067 Decision 8 — the verdict the settle above recorded for the run
# (empty when it recorded none), read before the phase note: a mismatch stops
# the block with the settle its only write. A recorded conflict writes the
# contested items as the consensus task file and ends on the conflict gate,
# bound to its run. Any other verdict makes the typical last write.
RECORDED="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ensemble-verdict \
  --workflow-path "$ACTIVE" --run-id "$RUN_ID")" || exit $?
if [ "$RECORDED" = conflict ] && [ "$VERDICT" = conflict ]; then
  # The contested items, from contested.md, written with the file tool: the
  # shell never reads them, so no line of them runs as a command. A file
  # missing stops the block before the note; consensus-task refuses an empty
  # one.
  CONTESTED_FILE="$TEXT_DIR/contested.md"
  [ -f "$CONTESTED_FILE" ] || { echo "✗ contested.md in TEXT_DIR ($TEXT_DIR) is missing; the phase note and the gate were not recorded. Write it with the file tool and run this block again." >&2; exit 1; }
  # The task file, once the settle above recorded the run with the verdict
  # conflict; it prints the consensus round the proposal selects. Written
  # again on a later run of the block, it is replaced whole.
  PROPOSED="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" consensus-task \
    --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" --run-id "$RUN_ID" \
    --text-file "$CONTESTED_FILE")" \
    || { echo "✗ The consensus task file for run $RUN_ID was not written; the phase note and the gate were not recorded. Run this block again with the same TEXT_DIR and DISPATCH_DIR: its settle records nothing more for the run." >&2; exit 1; }
elif [ "$RECORDED" = conflict ]; then
  echo "✗ Run $RUN_ID is recorded with the verdict conflict (an earlier run of this block settled it), but VERDICT is $VERDICT: a recorded conflict ends on its gate. Set VERDICT to conflict, write contested.md, and run this block again with the same DISPATCH_DIR. The settle aside, nothing was written." >&2
  exit 1
elif [ "$VERDICT" = conflict ] && [ -z "$RUN_ID" ]; then
  echo "✗ VERDICT is conflict, but DISPATCH_DIR names no run, so no conflict is recorded for a consensus round. Set DISPATCH_DIR to the directory the dispatch block ran with, or to the run's ledger directory when that is gone, and run this block again from a fresh TEXT_DIR. Nothing was written." >&2
  exit 1
elif [ "$VERDICT" = conflict ]; then
  echo "✗ VERDICT is conflict, but run $RUN_ID is recorded with ${RECORDED:-no verdict}: a consensus round needs a recorded conflict. Set VERDICT to ${RECORDED:-the recorded verdict}, rewrite the synthesis heading of note.md to that verdict, and run this block again with the same TEXT_DIR and DISPATCH_DIR: its settle records nothing more for the run. The settle aside, nothing was written." >&2
  exit 1
fi

# ADR-0074 Decision 4, item 1 (W1a) — interactively, ADR-0072 Decision 2 at
# the interactive critique cap: after the settle that counted the round,
# critique-cap-dispose judges the attempt it closed (the run, or the no-run
# attempt by its key and type) on the findings file, or with none on the
# review ledger generation the critique closed. off, below-cap and deferred go
# on; gate set critique-cap, so the last write is the owner-decision form; a
# refusal (an open MAJOR at the cap, findings it cannot judge) stops the block
# before the phase note. Not under an autopilot run, whose cap decides there,
# nor after a conflict or with an owner gate the step already ends on.
{{#capability dispatch_target}}
if [ {{verb}} = critique ] && [ -z "${OWNER_GATE:-}" ] && [ "$RECORDED" != conflict ] && [ -z "${AGENTIC_AUTOPILOT:-}" ] \
{{/capability}}
{{^capability dispatch_target}}
if [ {{verb}} = critique ] && [ -z "${OWNER_GATE:-}" ] && [ "$RECORDED" != conflict ] \
{{/capability}}
  && grep -q -e "'attempt-type' in flags" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
  DISPOSE_FINDINGS=''
  if [ -e "$TEXT_DIR/critique-findings.json" ] || [ -L "$TEXT_DIR/critique-findings.json" ]; then
    DISPOSE_FINDINGS="$TEXT_DIR/critique-findings.json"
  fi
  if [ -n "$RUN_ID" ]; then
    set -- --settled-run-id "$RUN_ID"
  else
    set -- --attempt-key "$TEXT_DIR" --attempt-type "$ATTEMPT_TYPE"
  fi
  DISPOSED="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" critique-cap-dispose \
    --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" --repo-root "$REPO_ROOT" \
    --findings-file "$DISPOSE_FINDINGS" "$@")" \
    || { echo "✗ The settle is recorded, but the critique's interactive cap refused this round, for the reason above; the phase note and the last write were not recorded. At the cap, defer every open MAJOR as a known limit (state deferred with its limit in critique-findings.json, and under ### Known limits (deferred) in note.md; for a document, the review ledger's close defers them), or, when a CRITICAL, recurring, peer-contested or veto finding is open, set OWNER_GATE to critique-cap with the open findings under ### Critique cap reached in note.md. Then run this block again: its settle records nothing more for the run. Use the same TEXT_DIR when critique-findings.json there is unchanged, else a fresh one." >&2; exit 1; }
  DISPOSITION="$(node -e 'let r;try{r=JSON.parse(process.argv[1])}catch{process.exit(1)}if(!r||typeof r.disposition!=="string"||!/^(off|below-cap|deferred|gate|conflict)$/.test(r.disposition))process.exit(1);process.stdout.write(r.disposition)' "$DISPOSED")" \
    || { echo "✗ critique-cap-dispose printed no disposition it names; the phase note and the last write were not recorded. Run this block again." >&2; exit 1; }
  # A gate this attempt set that the owner has since cleared (a rerun after
  # the owner decided): the owner's decision stands, its next step with it,
  # so the block writes nothing more (critique of W1a: the verb form below
  # would put refine over the owner's commit or done).
  GATE_RESOLVED="$(node -e 'let r;try{r=JSON.parse(process.argv[1])}catch{process.exit(1)}process.stdout.write(r&&r.resolved===true?"yes":"no")' "$DISPOSED")" \
    || { echo "✗ critique-cap-dispose printed no disposition it names; the phase note and the last write were not recorded. Run this block again." >&2; exit 1; }
  if [ "$DISPOSITION" = gate ] && [ "$GATE_RESOLVED" = yes ]; then
    # A rerun's stop: its directories are kept, the owner's to list and
    # remove (tmpdir-list).
    echo "critique cap: the owner already resolved this attempt's gate critique-cap; the owner's decision and next step stand, and this block writes nothing more (its directories are kept)." >&2
    exit 0
  elif [ "$DISPOSITION" = gate ]; then
    # The gate stands (the dispose wrote it, with its note): the last write
    # records it with the next step owner-decision.
    echo "critique cap: the interactive cap is reached with a finding that is never deferred open; the owner gate critique-cap is set, and the owner decides (grant rounds, or accept the findings as known limits)." >&2
    OWNER_GATE=critique-cap
    OWNER_GATE_ANCHOR=critique-cap
  fi
fi

node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --phase-label {{phase_label}} \
  --phase-note-file "$TEXT_DIR/note.md" \
  --current-phase phase-2-presented \
  --next-action-file "$TEXT_DIR/next-action.txt" \
  --event updated || exit $?

# ADR-0074 Decision 5, item 2 (C1): the file next-step-detail-check read, with
# its digest, for the last write's verb form ("$@"; nothing without a file).
set --
[ -z "$DETAIL_SHA" ] || set -- --next-step-detail-file "$DETAIL_FILE" --next-step-detail-sha256 "$DETAIL_SHA"

if [ "$RECORDED" != conflict ]; then
  {{#capability dispatch_target}}
  # The owner-decision form when OWNER_GATE names a gate; otherwise, ADR-0068
  # Decision 5, the verb form unless a request was checked above, and the
  # verify form after the last else.
  if [ -n "$OWNER_GATE" ]; then
    # The gate and the next step owner-decision in one write: the workflow
    # stays open until the owner resolves the gate.
    # ARCHIVE TIMING — with an owner gate this write is never terminal, so the
    # Stop hook, which fires at EVERY turn end on Claude, leaves the workflow
    # active (it refuses to archive while a gate is pending); the
    # `--terminal-marker false` escape is not needed. On Codex the Stop hook runs
    # only once the plugin hooks are trusted (`/hooks`).
    node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" finish-verb \
      --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
      --operation-dir "$OP_DIR" \
      --staged-run-id "$RUN_ID" --staged-attempt-key "$TEXT_DIR" --staged-attempt-type "$ATTEMPT_TYPE" \
      --next-action-file "$TEXT_DIR/next-action.txt" \
      --next-step-kind owner-decision --next-step-confidence "$CONFIDENCE" \
      --owner-gate "$OWNER_GATE" --owner-gate-anchor "$OWNER_GATE_ANCHOR" || exit $?
  elif [ -z "$VERIFY_FORM" ] && [ "$NEXT_STEP_KIND" != verb ]; then
    # The verb form with commit or done as its next step (NEXT_STEP_KIND), in
    # place of the verb the form below names.
    # ARCHIVE TIMING — interactively this is the verb form's terminal write: on
    # Claude the Stop hook fires at EVERY turn end, so the archive gates are
    # evaluated at the end of THIS turn; `--terminal-marker false` clears the
    # marker only before that Stop fires (the verb form's note below says how).
    # Under an autopilot run it records the next step only. On Codex the Stop
    # hook runs only once the plugin hooks are trusted (`/hooks`).
    node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" finish-verb \
      --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
      --operation-dir "$OP_DIR" \
      --staged-run-id "$RUN_ID" --staged-attempt-key "$TEXT_DIR" --staged-attempt-type "$ATTEMPT_TYPE" \
      --next-action-file "$TEXT_DIR/next-action.txt" \
      --next-step-kind "$NEXT_STEP_KIND" --next-step-confidence "$CONFIDENCE" "$@" || exit $?
  elif [ -z "$VERIFY_FORM" ]; then
  {{/capability}}
  {{^capability dispatch_target}}
  # W1a — the owner gate critique-cap a critique's cap dispose set (the
  # consensus finalize's critique-cap-dispose; no other verb sets it): the
  # owner-decision form records it with the next step, and the workflow stays
  # open until the owner resolves it.
  if [ "${OWNER_GATE:-}" = critique-cap ]; then
    # ARCHIVE TIMING — with an owner gate this write is never terminal, so the
    # Stop hook, which fires at EVERY turn end on Claude, leaves the workflow
    # active (it refuses to archive while a gate is pending); the
    # `--terminal-marker false` escape is not needed. On Codex the Stop hook runs
    # only once the plugin hooks are trusted (`/hooks`).
    node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" finish-verb \
      --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
      --next-action-file "$TEXT_DIR/next-action.txt" \
      --next-step-kind owner-decision --next-step-confidence "$CONFIDENCE" \
      --owner-gate critique-cap --owner-gate-anchor critique-cap || exit $?
  else
  {{/capability}}
  # ADR-0029 §1 / completion-output contract §2 — next-action.txt, which the
  # append above and this terminal write record, holds the COMPACT form of the
  # proposal above. Step 2 shows the typical-case default; write
  # another, and change the --next-step-* flags, when the verb's result
  {{^capability commit_surface}}
  # selects a different next step (e.g. the owner's save and commit).
  {{/capability}}
  {{#capability commit_surface}}
  # selects a different next step (e.g. commit).
  {{/capability}}
  # ADR-0063 D3 — finish-verb is the verb's last write: the ADR-0017
  # §sub-decision 5 atomic terminal write (summary-complete + terminal marker)
  {{^capability dispatch_target}}
  # with the next step. ADR-0066 Decision 3: an inherited AGENTIC_AUTOPILOT
  # changes nothing here.
  {{/capability}}
  {{#capability dispatch_target}}
  # with the next step, interactively. Under an autopilot run it writes the
  # next step only and leaves the terminal marker for the commit command.
  {{/capability}}
  # ARCHIVE TIMING — on Claude the Stop hook fires at EVERY turn end, so the
  # archive gates are evaluated at the end of THIS turn, not at session close.
  # Clearing the marker with `--terminal-marker false` works only before that
  # Stop fires. On Codex the Stop hook runs only once the operator has trusted
  # the plugin hooks (`/hooks`), so evaluation waits for that. Full contract:
  # core/skills/_shared/references/session-handoff.md § Archive timing.
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" finish-verb \
    --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  {{#capability dispatch_target}}
    --operation-dir "$OP_DIR" \
    --staged-run-id "$RUN_ID" --staged-attempt-key "$TEXT_DIR" --staged-attempt-type "$ATTEMPT_TYPE" \
  {{/capability}}
    --next-action-file "$TEXT_DIR/next-action.txt" \
    --next-step-kind verb --next-step-verb {{next_verb}} \
    --next-step-confidence "$CONFIDENCE" "$@" || exit $?
  {{^capability dispatch_target}}
  fi
  {{/capability}}
  {{#capability dispatch_target}}
  else
    # The verify form: the request and the next step verify in one write; the
    # driver runs the checks, then dispatches the request's on_pass, or resumes
    # this verb with the results.
    # ARCHIVE TIMING — this write is never terminal (an autopilot run only, and
    # it turns the marker off), so the Stop hook, which fires at EVERY turn end
    # on Claude, leaves the workflow active; the `--terminal-marker false`
    # escape is not needed. On Codex no run offers verification.
    node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" finish-verb \
      --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
      --operation-dir "$OP_DIR" \
      --staged-run-id "$RUN_ID" --staged-attempt-key "$TEXT_DIR" --staged-attempt-type "$ATTEMPT_TYPE" \
      --next-action-file "$TEXT_DIR/next-action.txt" \
      --next-step-kind verify --next-step-confidence "$CONFIDENCE" \
      --verify-request-file "$VERIFY_FILE" || exit $?
  fi
  {{/capability}}
else
  # The gate, bound to its run, and the next step owner-decision in one
  # write: the workflow stays open until the owner rules.
  # ARCHIVE TIMING — with an owner gate this write is never terminal, so the
  # Stop hook, which fires at EVERY turn end on Claude, leaves the workflow
  # active (it refuses to archive while a gate is pending); the
  # `--terminal-marker false` escape is not needed. On Codex the Stop hook runs
  # only once the plugin hooks are trusted (`/hooks`).
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" finish-verb \
    --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  {{#capability dispatch_target}}
    --operation-dir "$OP_DIR" \
    --staged-run-id "$RUN_ID" --staged-attempt-key "$TEXT_DIR" --staged-attempt-type "$ATTEMPT_TYPE" \
  {{/capability}}
    --next-action "Owner decision, after a bounded consensus round: $PROPOSED" \
    --next-step-kind owner-decision --next-step-confidence "$CONFIDENCE" \
    --owner-gate {{conflict_gate_word}} --owner-gate-anchor ensemble-synthesis \
    --owner-gate-run-id "$RUN_ID" || exit $?
  echo "→ Proposed, for the owner to run before deciding: $PROPOSED" >&2
fi
{{^capability dispatch_target}}
# The owner-decision form, for an owner gate named above this block: it
# records the gate with the next step in one write, and the workflow stays
# open until the owner resolves the gate.
# node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" finish-verb \
#   --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
#   --next-action-file "$TEXT_DIR/next-action.txt" \
#   --next-step-kind owner-decision --next-step-confidence "$CONFIDENCE" \
#   --owner-gate '<gate>' --owner-gate-anchor '<anchor>' || exit $?
{{/capability}}
# ADR-0059 Decision 10, item 1 — the last write succeeded, whatever form it
# took: no block, rerun or continuation reads these directories again.
{{#capability dispatch_target}}
for RELEASE_PATH in "$TEXT_DIR" "$DISPATCH_TEXT_DIR" "$OP_DIR"; do
{{/capability}}
{{^capability dispatch_target}}
for RELEASE_PATH in "$TEXT_DIR" "$DISPATCH_TEXT_DIR"; do
{{/capability}}
  {{> tmpdir-release}}
done
```
