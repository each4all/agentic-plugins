# Lifecycle critique: the recorded critique phase of a start lifecycle

The critique phase of a start lifecycle opens and closes the review ledger as
the standalone critique command does, on both hosts, so that the refine phase
reads its carry (ADR-0073 Decision 6). This reference holds the steps that
record it.

<!-- pipeline:begin lifecycle-critique -->
## When this applies

The critique phase of a `/engineer:start` lifecycle that feeds its refine
phase (the engineer's Phase 5, the designer's and founder's Phase 3) opens
and closes the workflow's review ledger as `/engineer:critique` does, on
both hosts (ADR-0073 Decision 6, amendment of 2026-12-20). Follow this
reference from its position block whenever the lifecycle reaches that phase,
comes back to it, or resumes in it. In order: the phase's entry, which notes
the critique run's one marker; the review scope (`critique-scope`); the
deliverable's Known limits list for every reviewer, local and peer; the
review and its synthesis; the close (`critique-close`); then one block that
reconciles the document's Known limits section bound to that close, settles
the phase's review attempt and writes the phase's note, the critique's last
write. The refine phase then reads the ledger's carry (its own reference,
`bounded-refine.md`). The phase note names no verb: a second `--verb
critique` would note a second marker, and the ledger would count a critique
it never recorded.

A deliverable that is not a document in the checkout (code, a draft never
saved there, a checkout the ledger cannot vouch for) records nothing:
`critique-scope` prints `recorded: false`, the critique runs as it always has,
full, with no close, and the refine phase has no ledger to carry.
Under an autopilot run none of this applies: the critique phase runs as
before, and the position block says so (`STAGE=autopilot`).
The engineer's Phase 3 plan-verify critique opens no ledger: its review is of
a plan, not the deliverable (a known limit).

Every block here runs on both hosts. Fill `<plugin-root>` with this plugin's
installed root, the path you read this file from, cut before its
`/core/skills/` directory, and `HOST` with the host you run on. A value left
unfilled stops a block before its first write. Text (the synthesis, the
findings, a path) reaches a block as a file you write with your file-writing
tool, never in the block (ADR-0059).

## Where the critique stands (the position)

Run this first, and again whenever the next step is not plain. It writes
nothing, and prints the stage on its first line, then what the stage reads:

```bash
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was read." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "STAGE=no-workflow"; exit 0; }
STATUS_JSON="$(node "<plugin-root>/scripts/state.mjs" lifecycle-critique-status --workflow-path "$ACTIVE" --host "$HOST")" || exit $?
# The record goes in on standard input: one argument has a size limit.
printf '%s' "$STATUS_JSON" | node -e 'let s;try{s=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}console.log("STAGE="+s.stage);console.log("PHASE="+(s.critique_phase??""));console.log("LEDGER="+(s.ledger&&!s.ledger.unreadable?s.ledger.id:""));console.log("GENERATION="+(s.generation??""));console.log("ENTRIES="+s.entries);console.log("DECIDED="+(s.decided_since===true?"yes":"no"))' || exit 1
printf '%s\n' "$STATUS_JSON"
```

Take the row of the stage printed:

| `STAGE` | What it means | What comes next |
|---|---|---|
| `enter` | No critique of the phase is in progress, and the lifecycle is arriving at it, or is back at it (a follow-up hold or an owner's decision left to critique, a refine since the last critique, or a commit that stopped and sends the change back to critique) | § Enter the critique phase |
| `scope` | The entry is noted; the ledger holds no generation of this critique (none yet, one abandoned, or none at all) | § Where the draft is, then § Review scope; with `recorded: false` there, the review, then § Finish the phase |
| `review` | This critique's generation is open | The review, if it was cut short; § Close the critique, then § Finish the phase |
| `reconcile` | This critique's generation is closed | § Finish the phase, with the ledger and generation printed here (it reconciles, settles and writes the note) |
| `closed` | The phase's note follows the critique's marker, and nothing has moved the lifecycle on since | § After the phase. Enter again only when the owner's decision asks for the critique again, or the refine phase cannot start for want of a completed critique (§ After the phase): that is a new critique. With `DECIDED=yes` an owner's gate was resolved after the note: its `### Owner gate resolved` note says what the owner chose (a resume keeps the next step it recorded), and when that is the critique again, enter |
| `other-critique` | A critique at a phase that does not feed the refine phase (the engineer's Phase 3 plan-verify) | Nothing here: that phase's own text; never enter from it |
| `owner-gate` | An owner gate is pending | Answer it first, as the lifecycle's text says; then run this block again |
| `refine-hold` | A refine run left a follow-up hold the owner has not taken | The owner leaves it first (`refine-hold --to …`, the refine phase's text); then run this block again |
| `refine-open` | A refine run is open | The refine phase (`bounded-refine.md`): only its cap gate routes it |
| `ended` | The lifecycle has ended | Nothing here |
| `not-lifecycle` | The workflow is not a start lifecycle | `/engineer:critique`, which has its own ledger blocks |
| `autopilot` | An autopilot run | The critique phase as before: nothing here applies |

A critique interrupted at any step resumes from its row: no block below
writes twice what it wrote once.

## A text directory

Each step below that names `TEXT_DIR` reads files from a private directory;
make a new one for each, and note the path it prints.

```bash
# A private text directory, marked so that the step that reads it
# last releases it (ADR-0059 Decisions 9 and 10).
MAKE_KIND='text'
MAKE_PARENT=''
# ADR-0059 Decision 9: make and mark the directory MAKE_KIND names (text or
# op; MAKE_PARENT, when set, for an op nested in it); its path is MADE_DIR.
# The fallbacks of Decision 10, item 4 make it the old way: an older
# state.mjs, lacking tmpdir-make, and a platform where the make is unsupported
# with mktemp -d, a nested op in a parent made the old way with mkdir. A fallback's path is
# checked for what a single-quoted shell literal cannot carry, as the make
# checks its own. Each status is read in a condition, so errexit changes
# nothing here.
MADE_DIR=''
if grep -q -e "'tmpdir-make'" "<plugin-root>/scripts/state.mjs" 2>/dev/null; then
  if [ -n "${MAKE_PARENT:-}" ]; then
    MADE_DIR="$(node "<plugin-root>/scripts/state.mjs" tmpdir-make --kind op --parent "$MAKE_PARENT")" && MAKE_RC=0 || MAKE_RC=$?
  else
    MADE_DIR="$(node "<plugin-root>/scripts/state.mjs" tmpdir-make --kind "$MAKE_KIND")" && MAKE_RC=0 || MAKE_RC=$?
  fi
elif [ -r "<plugin-root>/scripts/state.mjs" ]; then
  MAKE_RC=old
else
  echo "✗ Cannot read <plugin-root>/scripts/state.mjs; no directory was made." >&2
  exit 1
fi
case "$MAKE_RC" in
  0) ;;
  3|4|old)
    if [ -n "${MAKE_PARENT:-}" ]; then
      MADE_DIR="$MAKE_PARENT/op"
      mkdir -m 700 "$MADE_DIR" || { echo "✗ $MADE_DIR already holds an operation directory, or cannot be made: run from a fresh directory. No directory was made." >&2; exit 1; }
    else
      MADE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/agentic-$MAKE_KIND.XXXXXX")" || exit 1
      [ "$MAKE_RC" != 3 ] || echo "agentic-dir make: unsupported on this platform; $MADE_DIR was made with mktemp -d and will not be released" >&2
    fi
    node -e 'process.exit(/[\x00-\x1f\x7f\x27]/.test(process.argv[1])?1:0)' "$MADE_DIR" \
      || { echo "✗ The directory made holds a quote or a control character, which a single-quoted shell literal cannot carry; set TMPDIR to a path without one." >&2; exit 1; }
    ;;
  5) echo "✗ TMPDIR (${TMPDIR:-/tmp}) holds a quote or a control character, which a single-quoted shell literal cannot carry; set TMPDIR to a path without one. No directory was made." >&2; exit 1 ;;
  *) exit 1 ;;
esac
[ -n "$MADE_DIR" ] || { echo "✗ The make printed no directory; nothing can be written." >&2; exit 1; }
printf '%s\n' "$MADE_DIR"
```

## Enter the critique phase

The phase's one write before its review: it makes the workflow a critique at
the phase the position printed (`phase-5-review` in an engineer lifecycle,
`phase-3-critique` in a designer's or founder's, keeping the engineer's
`parallel-review` profile in the workflow's metadata), and notes the critique
run's marker. The block refuses unless the stage is `enter` or `closed`, so a
critique in progress is never entered twice. The entry block of
`phase-boundary.md` makes the same write and the same check, and a lifecycle
that reaches the phase in its order enters it there, a continued one always;
make it here when the critique comes back to be entered anew (§ After the
phase, a hold or an owner's decision left to it).

```bash
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
STATUS_JSON="$(node "<plugin-root>/scripts/state.mjs" lifecycle-critique-status --workflow-path "$ACTIVE" --host "$HOST")" || exit $?
# The stage, the phase and the profile; exit 4 for a stage that takes no entry.
ENTRY="$(printf '%s' "$STATUS_JSON" | node -e 'let s;try{s=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}if(s.stage!=="enter"&&s.stage!=="closed"){process.stdout.write(s.stage);process.exit(4)}if(typeof s.critique_phase!=="string"||!/^[a-z0-9-]+$/.test(s.critique_phase))process.exit(1);process.stdout.write(s.critique_phase+" "+(s.profile??""))')" && ENTRY_RC=0 || ENTRY_RC=$?
case "$ENTRY_RC" in
  0) ;;
  4) echo "✗ The critique phase takes no entry at stage $ENTRY (the position block's table says what comes next); nothing was written." >&2; exit 1 ;;
  *) echo "✗ The lifecycle's critique position cannot be read; nothing was written." >&2; exit 1 ;;
esac
PHASE="${ENTRY%% *}"
PROFILE="${ENTRY#* }"
case "$PROFILE" in
  ''|parallel-review) ;;
  *) echo "✗ The lifecycle's critique profile is not one this entry writes; nothing was written." >&2; exit 1 ;;
esac
set --
[ -z "$PROFILE" ] || set -- --profile "$PROFILE"
NEXT_ACTION='Review the deliverable: its review scope, its Known limits list, the reviewers and their synthesis'
node "<plugin-root>/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "$HOST" \
  --verb critique --current-phase "$PHASE" \
  --next-action "$NEXT_ACTION" \
  --event updated "$@" || exit $?
```

## Where the draft is

The ledger reviews what changed in the checkout since the workflow's
baseline, on the workflow's branch. Before the review scope, save the
lifecycle's draft where its terminal step will save it, when that location is
inside the checkout (the output root, `./output/` by default): the critique
then reviews the file the refine phase edits, and that file holds its Known
limits section. A peer reads the checkout, untracked files included, here and in every
later phase that dispatches one (the refine phase's verification among them),
so a draft saved there reaches it as written, past the privacy gate's
genericized prompt: save it there only when the privacy gate lets the
deliverable travel as it is; otherwise keep it unsaved, and the ledger does
not hold it (a document an earlier phase saved there, such as a brief, may
still be recorded: a known limit). A draft kept only in the conversation, or saved outside the
checkout (an output root outside it, a path git ignores), is no document the
ledger can hold: it stays `recorded: false` (a known limit), and its critique
runs as it always has. An engineer's deliverable is already in the checkout.

## Review scope

At stage `scope` (or `review`, when the review must begin again: a new scope
abandons the open generation, so the review is full), open this critique in
the ledger. A review begun again first settles the peer run its earlier
dispatch launched, if any (`peer-runner.mjs settle --phase critique --run-id
<that run>` with its verdict and a summary, or `degraded` when its answer
was never synthesized): § Finish the phase refuses while a run of this phase is pending. The scope is always the default profile's: the lifecycle's
critique profile (the engineer's `parallel-review`) changes what the
reviewers look at, never what the ledger vouches for. Keep the JSON it prints:
its `ledger` and `generation` are the close's.

```bash
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
STAGE="$(node "<plugin-root>/scripts/state.mjs" lifecycle-critique-status --workflow-path "$ACTIVE" --host "$HOST" | node -e 'let s;try{s=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}process.stdout.write(String(s.stage))')" \
  || { echo "✗ The lifecycle's critique position cannot be read; nothing was written." >&2; exit 1; }
case "$STAGE" in
  scope|review) ;;
  *) echo "✗ The review scope is opened at stage scope (or review, to begin the review again), not at stage $STAGE; nothing was written." >&2; exit 1 ;;
esac
# A failure (an older state.mjs without the subcommand, a workflow it cannot
# read) is no reason to stop the critique: it runs as it always has.
SCOPE_JSON="$(node "<plugin-root>/scripts/state.mjs" critique-scope \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host "$HOST" --profile '')" \
  || SCOPE_JSON='{"recorded": false, "mode": "full", "reason": "critique-scope-failed"}'
printf '%s\n' "$SCOPE_JSON"
```

What it prints decides the review (the critique command's § Review scope says
the same, in full):

- `recorded: false`: the critique runs as it always has, full, and nothing is
  closed in the ledger (`reason` says why: no document, no baseline commit, a
  checkout it cannot read or on another branch). A ledger an earlier critique
  left is moved aside (`ledger_moved_aside`).
- `mode: full`, recorded: review the whole deliverable. It is the first
  critique of a document, or one whose scope the ledger cannot vouch for: no
  refine recorded, the tree changed after the last refine record, a
  generation abandoned, a path added or removed, a critique the ledger never
  recorded (`reason` names the first). A full critique leaves no finding open
  by scope: every CRITICAL and MAJOR it finds is refine's work.
- `mode: scoped`: only where the ledger vouches for it. Build the peer's
  prompt from the ensemble protocol's § Scoped re-check (Scoped review), and
  give local reviewers the same scope: the `passages`, the `targets` the last
  refine aimed at, and the other open `findings` with their ids. A problem
  seen outside the passages is still reported, marked outside.
- `round`: from round 2, a MAJOR on a rare path (a hand-made file, a gap of the
  same class as one already recorded, a special layout) is deferred as a known
  limit, its severity kept, by the close below; a CRITICAL, a recurring
  finding, a contested one, one a veto gate raised and a refine-cap known
  limit this critique reopened never are.

## The review and its synthesis

Before any reviewer is launched, local or peer, read the deliverable's Known
limits list with the block of the ensemble protocol's § Known limits in review
prompts (`ensemble-protocol.md` beside this file), and give every reviewer
that list: the peer inside its `<known_limits>` block, local reviewers in
their mission prompts, with the same rule (a limit is not reported again; a
limit shown wrong is reported on a `REOPEN` line naming its qualified id,
`<path>#K-<n>`). The list leaves this host only through the privacy gate the
artifact passes: a field that names what the gate hides is sent as a label,
mapped back to the qualified id in the synthesis.

Then run the phase's review as the lifecycle's text says: its local reviewers,
and the peer, dispatched with the block below. Make a text directory (§ A
text directory, whose block runs `state.mjs tmpdir-make --kind text`) and write there, with your file-writing tool, `prompt.xml`,
built from the ensemble protocol's Review template (§ Review, or § Scoped
re-check for a scoped critique) once the privacy gate has passed, and
`subject.json`, what the prompt shows (`{"shown": [...], "covered":
[...]}`, as the protocol's § Launch says). Run the block as a background task
where the host offers one (on Claude, the Bash tool's `run_in_background`),
never behind a shell `&`; otherwise in the foreground, which waits for the
run. Keep the directory: the runner writes its result there
(`prompt.xml.run.json`), § Finish the phase reads the run from it as its
`DISPATCH_DIR` and releases it as its `DISPATCH_TEXT_DIR`.

```bash
TEXT_DIR='<the directory holding prompt.xml and subject.json>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude) PEER=codex ;;
  codex) PEER=claude ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was dispatched." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was dispatched." >&2; exit 1 ;;
esac
PROMPT_FILE="$TEXT_DIR/prompt.xml"
grep -q '[^[:space:]]' "$PROMPT_FILE" 2>/dev/null || { echo "✗ prompt.xml in TEXT_DIR ($TEXT_DIR) is missing or blank; write it with the file tool first. Nothing was dispatched." >&2; exit 1; }
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was dispatched." >&2; exit 1; }
STAGE="$(node "<plugin-root>/scripts/state.mjs" lifecycle-critique-status --workflow-path "$ACTIVE" --host "$HOST" | node -e 'let s;try{s=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}process.stdout.write(String(s.stage))')" \
  || { echo "✗ The lifecycle's critique position cannot be read; nothing was dispatched." >&2; exit 1; }
case "$STAGE" in
  scope|review) ;;
  *) echo "✗ The review is dispatched once the review scope is open (stage scope or review), not at stage $STAGE; nothing was dispatched." >&2; exit 1 ;;
esac
# The run's id, allocated by the runner before the launch, and the dispatch's
# own record of it, which § Finish the phase reads when the runner ends
# without writing its result.
RUN_ID="$(node "<plugin-root>/scripts/peer-runner.mjs" new-run-id --prefix review)" || RUN_ID=''
[ -n "$RUN_ID" ] || { echo "✗ peer-runner.mjs new-run-id allocated no run id (its error, if any, is above); nothing was dispatched." >&2; exit 1; }
node -e 'require("fs").writeFileSync(process.argv[1],JSON.stringify({run_id:process.argv[2],workflow_path:process.argv[3]})+"\n")' "$PROMPT_FILE.dispatch.json" "$RUN_ID" "$ACTIVE" \
  || { echo "✗ Could not record the dispatch in TEXT_DIR ($TEXT_DIR); nothing was dispatched." >&2; exit 1; }
set --
[ ! -f "$TEXT_DIR/subject.json" ] || set -- --subject-file "$TEXT_DIR/subject.json"
node "<plugin-root>/scripts/peer-runner.mjs" run \
  --repo-root "$REPO_ROOT" --kind ensemble \
  --peer "$PEER" --prompt-file "$PROMPT_FILE" --output-format json \
  --workflow-path "$ACTIVE" --phase critique \
  --host "$HOST" --cwd "$REPO_ROOT" \
  --ensemble-type review --run-id "$RUN_ID" \
  "$@" \
  > "$PROMPT_FILE.run.json" 2> "$PROMPT_FILE.err"
```

Synthesize by AGREED / LOCAL-ONLY / PEER-ONLY / CONFLICT, with
each upheld reopening recorded as the protocol's § Known limits in review
prompts says, and its verdict: `agreed`, `concerns`, `conflict`, or
`degraded` when the peer's answer parses to nothing usable.

## Close the critique

With `recorded: true`, close the critique in the ledger after the synthesis,
whatever the verdict. Make a text directory (§ A text directory, whose block runs `state.mjs tmpdir-make --kind text`) and write
there, with your file-writing tool, `findings.json`: every synthesized
finding, a new one as `{"id": "NEW", "severity": …, "location": "path:line"
or "path:start-end", "text": …}` (in a scoped critique with `"scope": "in"` or
`"outside"`), a ledger finding judged again by its id with `"verdict":
"resolved"` or `"unresolved"`, every target of a scoped critique given one
verdict; from round 2 a rare-path MAJOR carries `"defer": "<its known limit,
one line>"`; a contested finding `"conflict": true`, a veto gate's `"veto":
true`; an upheld reopening of a refine-cap limit `"reopen": {"limit":
"K-<n>", "why": "<one line>"}` on its `ledger_finding`. The format is the
critique command's § Review ledger close, in full.

`LEDGER` and `GENERATION` are the ones `critique-scope` printed: a ledger
replaced since the scope opened, or a checkout that no longer holds the tree
the critique reviewed, makes the close refuse, and the review begins again
from § Review scope. A refusal records nothing: the generation stays open, no
carry is handed to refine, and the lifecycle does not go on past § Finish the
phase until a close succeeds. A finding id the ledger does not hold, or a
malformed finding, refuses too: fix the file and run the block again from the
same directory.

```bash
TEXT_DIR='<the directory holding findings.json>'
LEDGER='<the ledger critique-scope printed>'
GENERATION='<the generation critique-scope printed>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR$LEDGER$GENERATION" in
  *'<'*) echo "✗ TEXT_DIR, LEDGER or GENERATION is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$GENERATION" in
  ''|*[!0123456789]*) echo "✗ GENERATION is not the generation number critique-scope printed; nothing was written." >&2; exit 1 ;;
esac
case "$LEDGER" in
  ''|*[!0123456789abcdef]*) echo "✗ LEDGER is not the ledger id critique-scope printed; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
STAGE="$(node "<plugin-root>/scripts/state.mjs" lifecycle-critique-status --workflow-path "$ACTIVE" --host "$HOST" | node -e 'let s;try{s=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}process.stdout.write(String(s.stage))')" \
  || { echo "✗ The lifecycle's critique position cannot be read; nothing was written." >&2; exit 1; }
[ "$STAGE" = review ] || { echo "✗ The critique is closed at stage review, not at stage $STAGE (the position block's table says what comes next); nothing was written." >&2; exit 1; }
node "<plugin-root>/scripts/state.mjs" critique-close \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host "$HOST" \
  --ledger "$LEDGER" --generation "$GENERATION" \
  --findings-file "$TEXT_DIR/findings.json" \
  || { echo "✗ The close refused and recorded nothing (the reason is above): the generation stays open. Fix findings.json and run this block again, or, when the checkout or the ledger changed since the scope, begin the review again from § Review scope. TEXT_DIR ($TEXT_DIR) is kept." >&2; exit 1; }
# ADR-0059 Decision 10, item 1 — the close recorded the findings: no block,
# rerun or continuation reads the directory again.
RELEASE_PATH="$TEXT_DIR"
# ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
# empty), cleanup only. On standard error the CLI's own line, or one of these
# when its result cannot be read; the block's standard output and exit status
# stay what its own work set, errexit or not.
if [ -n "${RELEASE_PATH:-}" ]; then
  if grep -q -e "'tmpdir-release'" "<plugin-root>/scripts/state.mjs" 2>/dev/null; then
    RELEASE_REPORT="$(node "<plugin-root>/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
    node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
      || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
  elif [ -r "<plugin-root>/scripts/state.mjs" ]; then
    echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
  else
    echo "agentic-dir release: the result is unknown (cannot read <plugin-root>/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
  fi
fi
```

The close prints the disposition the phase note reports: each finding's
ledger id, under `### Findings`; `left_open` under `### Left open` (the
owner's to weigh, never refine's); `deferred_now` under `### Known limits
(deferred)`, with each id, severity and known limit; `deferral_refused` with
each reason, those findings refine's work; `limits_reopened` and
`limits_resolved`; and `converged`.

## Finish the phase

One block for the rest of the phase, at stage `scope` (a critique the ledger
does not record: `recorded: false`) or `reconcile` (its close succeeded). In
order, it reconciles the document's Known limits section bound to the close
(`known-limits-reconcile --ledger --generation`: a known limit the close
reopened or resolved leaves the section, and with nothing to take out it
writes nothing), settles the phase's review attempt, and writes the phase's
note. A reconcile that fails stops the block before the settle, and the
lifecycle with it: fix what it names and run the block again, which retries
the reconcile against the same ledger and generation (the position prints
them). The note is the critique's last write: once it is there the stage is
`closed`, and the settle, which runs before it, is done. A rerun after an
interruption settles nothing twice (a settled run is reported already
settled, and a run that never launched is keyed on this critique) and writes
the note once. Once its settle succeeded, the block keeps the run it settled
in the text directory (`finish-run.json`, the empty id for a critique that
launched none), so a rerun from that directory settles the same run and no
other; a settle that refused keeps nothing, and the rerun may name the run it
should have. It refuses a
`VERDICT` of `conflict` the workflow does not record for the run, and a
recorded conflict under another `VERDICT` (a run settled earlier keeps its
verdict; a run the runner judged `failed` or `degraded` is recorded so
whatever `VERDICT` says, and the next action follows the recorded one:
write `note.md`'s synthesis with it), a run
of this phase still pending (a review begun again settles its earlier run
first), a settle that recorded no attempt or no outcome for it, and, with no ledger and
generation named, a ledger the critique did not record (an unreadable one, or
one the review scope did not move aside): open the review scope first. The
note's next action names the conflict gate when the verdict is `conflict`, so
a resume reads it.

Make a text directory (§ A text directory, whose block runs `state.mjs tmpdir-make --kind text`) and write there, with your file-writing tool, `summary.txt`
(one line: the synthesis) and `note.md`: the synthesis by AGREED / LOCAL-ONLY
/ PEER-ONLY / CONFLICT, then `### Findings`, `### Critique scope` (the mode,
its reason and the generation, or `recorded: false` and why), and the close's
`### Left open`, `### Known limits (deferred)` and `### Known limits reopened`
lists where they have entries. With no peer run, also write `subject.json`
(`{"shown": [...], "covered": [...]}`, what the local reviewers read). For a
critique `critique-scope` did not record, also write `critique-findings.json`,
every finding still open in the shape the critique command's finalize takes
(`/engineer:critique`): the interactive critique cap is judged on it. From the
cap on, an open MAJOR is deferred there with its one-line `limit`, and in the
ledger's close for a document (ADR-0074 Decision 4, item 1).

- `DISPATCH_DIR`: the directory the phase's dispatch ran with; empty when no
  run launched; the run's own ledger directory when that directory is gone.
- `DISPATCH_TEXT_DIR`: the directory the dispatch ran with, a run launched or
  not, released once the attempt is settled; empty when none was made.
- `VERDICT`: `agreed`, `concerns`, `conflict` or `degraded`; empty with no
  run.
- `NO_RUN_REASON`: empty when a run launched; else `peer-unavailable`,
  `local-only`, `privacy-gate` or `owner-skip`.
- `LEDGER` and `GENERATION`: the ones the close named (the position prints
  them at stage `reconcile`); both empty for a critique `critique-scope` did
  not record.

```bash
TEXT_DIR='<the directory holding summary.txt and note.md>'
DISPATCH_DIR='<the directory the phase dispatch ran with; empty when no run launched>'
DISPATCH_TEXT_DIR='<the directory the phase dispatch ran with, a run launched or not; empty when none was made>'
VERDICT='<the synthesis verdict; empty when no run launched>'
NO_RUN_REASON=''
LEDGER='<the ledger the close named; empty when critique-scope recorded nothing>'
GENERATION='<the generation the close named; empty when critique-scope recorded nothing>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$DISPATCH_DIR$DISPATCH_TEXT_DIR$VERDICT$LEDGER$GENERATION" in
  *'<'*) echo "✗ DISPATCH_DIR, DISPATCH_TEXT_DIR, VERDICT, LEDGER or GENERATION is not filled in (each empty where its line says); nothing was written." >&2; exit 1 ;;
esac
case "$NO_RUN_REASON" in
  ''|peer-unavailable|local-only|privacy-gate|owner-skip) ;;
  *) echo "✗ NO_RUN_REASON is not peer-unavailable, local-only, privacy-gate or owner-skip (empty when a run launched); nothing was written." >&2; exit 1 ;;
esac
if [ -n "$DISPATCH_DIR" ]; then
  [ -z "$NO_RUN_REASON" ] || { echo "✗ NO_RUN_REASON is set beside a run in DISPATCH_DIR: empty one or the other; nothing was written." >&2; exit 1; }
  case "$VERDICT" in
    agreed|concerns|conflict|degraded) ;;
    *) echo "✗ VERDICT is not agreed, concerns, conflict or degraded; nothing was written." >&2; exit 1 ;;
  esac
else
  [ -n "$NO_RUN_REASON" ] || { echo "✗ DISPATCH_DIR and NO_RUN_REASON are both empty: a critique that launched no run names why; nothing was written." >&2; exit 1; }
  [ -z "$VERDICT" ] || { echo "✗ VERDICT is set with no run in DISPATCH_DIR: empty it; nothing was written." >&2; exit 1; }
fi
case "$LEDGER" in
  *[!0123456789abcdef]*) echo "✗ LEDGER is not a ledger id; nothing was written." >&2; exit 1 ;;
esac
case "$GENERATION" in
  '') [ -z "$LEDGER" ] || { echo "✗ LEDGER is set without GENERATION: both, or neither for a critique critique-scope did not record; nothing was written." >&2; exit 1; } ;;
  *[!0123456789]*) echo "✗ GENERATION is not a generation number; nothing was written." >&2; exit 1 ;;
  *) [ -n "$LEDGER" ] || { echo "✗ GENERATION is set without LEDGER: both, or neither; nothing was written." >&2; exit 1; } ;;
esac
for TEXT_FILE in summary.txt note.md; do
  node -e 'let t;try{t=new TextDecoder("utf-8",{fatal:true}).decode(require("fs").readFileSync(process.argv[1]))}catch{process.exit(1)}process.exit(t.includes("\0")||t.trim()===""?1:0)' "$TEXT_DIR/$TEXT_FILE" || { echo "✗ $TEXT_FILE in TEXT_DIR ($TEXT_DIR) is missing, blank or not UTF-8 text; write it with the file tool first. Nothing was written." >&2; exit 1; }
done
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
STATUS_JSON="$(node "<plugin-root>/scripts/state.mjs" lifecycle-critique-status --workflow-path "$ACTIVE" --host "$HOST")" || exit $?
# Where the critique stands against the ledger and generation named: exit 4,
# a stage this block does not finish; 5, a generation named that is not this
# critique's closed one; 6, none named while the ledger holds this critique's
# generation; 7, none named while a ledger this critique did not record is
# there (unreadable, or never moved aside). Prints the stage, then the critique's marker count.
POSITION="$(printf '%s' "$STATUS_JSON" | node -e 'let s;try{s=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}const [l,g]=process.argv.slice(1);process.stdout.write(s.stage+" "+s.entries);if(s.stage==="closed")process.exit(0);if(s.stage!=="scope"&&s.stage!=="reconcile"&&s.stage!=="review")process.exit(4);if(g===""){if(s.generation!==null)process.exit(6);process.exit(s.ledger===null?0:7)}if(s.stage!=="reconcile"||!s.ledger||s.ledger.id!==l||String(s.generation)!==g)process.exit(5)' -- "$LEDGER" "$GENERATION")" && POSITION_RC=0 || POSITION_RC=$?
STAGE="${POSITION%% *}"
ENTRIES="${POSITION#* }"
case "$POSITION_RC" in
  0) ;;
  4) echo "✗ The critique phase is not finished at stage $STAGE (the position block's table says what comes next); nothing was written." >&2; exit 1 ;;
  5) echo "✗ LEDGER $LEDGER and GENERATION $GENERATION are not this critique's closed generation (stage $STAGE): close it first (§ Close the critique), or, when the ledger was replaced since the scope, begin the review again from § Review scope. Nothing was written." >&2; exit 1 ;;
  6) echo "✗ The ledger holds this critique's generation (stage $STAGE): name its LEDGER and GENERATION here, once the close has recorded it (§ Close the critique). Nothing was written." >&2; exit 1 ;;
  7) echo "✗ No ledger and generation are named, and the workflow holds a review ledger this critique did not record (unreadable, or one the review scope did not move aside): run § Review scope, which records this critique or moves that ledger aside. Nothing was written." >&2; exit 1 ;;
  *) echo "✗ The lifecycle's critique position cannot be read; nothing was written." >&2; exit 1 ;;
esac
if [ "$STAGE" = closed ]; then
  echo "→ The critique phase is closed already: its note is written. Nothing was written." >&2
else
  # ADR-0073 Decision 5 item 1 — bound to the close: a failure stops here,
  # and a rerun retries it against the same ledger and generation.
  if [ -n "$GENERATION" ]; then
    node "<plugin-root>/scripts/state.mjs" known-limits-reconcile \
      --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host "$HOST" \
      --ledger "$LEDGER" --generation "$GENERATION" \
      || { echo "✗ The reconcile did not bring the Known limits section in line with the close (the reason is above): the lifecycle stops here. Fix what it names and run this block again, which retries it against ledger $LEDGER, generation $GENERATION. Nothing else was written." >&2; exit 1; }
  fi
# The run's id, from the result the runner wrote beside the dispatch's prompt
# or, when DISPATCH_DIR is the run's own ledger directory, from its
# handle.json. Exit 5: an empty DISPATCH_DIR, the empty id, no run launched.
# Exit 2: the handle names another workflow. Exit 3: the handle cannot be read
# as the run's. Exit 4: the result is empty or the handle gone, so the
# dispatch's own record decides (its id printed). Exit 1: no result, or no
# well-formed run id.
PEER_RUN_ID="$(node -e 'const [d,w]=process.argv.slice(1);if(d==="")process.exit(5);const fs=require("fs"),p=require("path");const good=(v)=>typeof v==="string"&&/^[A-Za-z0-9._:-]+$/.test(v)&&!v.includes("..");const same=(a,b)=>{try{return fs.realpathSync(a)===fs.realpathSync(b)}catch{return p.resolve(a)===p.resolve(b)}};const bound=(h,id)=>{if(h===null||typeof h!=="object"||h.run_id!==id)process.exit(3);if(typeof h.workflow_path!=="string"||!same(h.workflow_path,w))process.exit(2);process.stdout.write(id);process.exit(0)};let t,r,h;try{t=fs.readFileSync(p.join(d,"prompt.xml.run.json"),"utf8")}catch(e){if(!(e&&e.code==="ENOENT"))process.exit(1);try{h=fs.readFileSync(p.join(d,"handle.json"),"utf8")}catch(e){process.exit(e&&(e.code==="ENOENT"||e.code==="ENOTDIR")?1:3)}const id=p.basename(p.resolve(d));if(!good(id))process.exit(1);try{h=JSON.parse(h)}catch{process.exit(3)}bound(h,id)}if(t.trim()==="")process.exit(4);try{r=JSON.parse(t)}catch{process.exit(1)}const id=r&&r.run_id;if(!good(id))process.exit(1);try{h=fs.readFileSync(r.handle_path,"utf8")}catch(e){if(e&&e.code==="ENOENT"){process.stdout.write(id);process.exit(4)}process.exit(3)}try{h=JSON.parse(h)}catch{process.exit(3)}bound(h,id)' "$DISPATCH_DIR" "$ACTIVE")" && RUN_READ=0 || RUN_READ=$?
if [ "$RUN_READ" -eq 2 ]; then
  echo "✗ The run in DISPATCH_DIR ($DISPATCH_DIR) is not one of $ACTIVE: its handle names another workflow, or none (a peer-now or manual run); nothing was settled, and the note is not written. Settle on the branch whose workflow the dispatch ran for." >&2
  exit 1
elif [ "$RUN_READ" -eq 3 ]; then
  echo "✗ The handle of the run in DISPATCH_DIR ($DISPATCH_DIR) cannot be read as that run's, so the run cannot be bound to $ACTIVE; nothing was settled, and the note is not written." >&2
  exit 1
elif [ "$RUN_READ" -eq 4 ]; then
  # The run the dispatch recorded before the launch (prompt.xml.dispatch.json),
  # for the workflow found above only; a run the result names must be that one.
  PEER_RUN_ID="$(node -e 'const [d,w,named]=process.argv.slice(1);const fs=require("fs"),p=require("path");const same=(a,b)=>{try{return fs.realpathSync(a)===fs.realpathSync(b)}catch{return p.resolve(a)===p.resolve(b)}};let m;try{m=JSON.parse(fs.readFileSync(p.join(d,"prompt.xml.dispatch.json"),"utf8"))}catch{process.exit(1)}const id=m&&m.run_id;if(typeof id!=="string"||!/^[A-Za-z0-9._:-]+$/.test(id)||id.includes("..")||(named!==""&&named!==id))process.exit(1);if(typeof m.workflow_path!=="string"||!same(m.workflow_path,w))process.exit(2);process.stdout.write(id)' "$DISPATCH_DIR" "$ACTIVE" "$PEER_RUN_ID")" && DISPATCH_READ=0 || DISPATCH_READ=$?
  case "$DISPATCH_READ" in
    0) ;;
    2) echo "✗ The run in DISPATCH_DIR ($DISPATCH_DIR) was dispatched for another workflow than $ACTIVE; nothing was settled, and the note is not written." >&2; exit 1 ;;
    *) echo "✗ The runner left no usable result in DISPATCH_DIR ($DISPATCH_DIR), and prompt.xml.dispatch.json there is missing, malformed or names another run; nothing was settled. When the run launched, set DISPATCH_DIR to its ledger directory, the one holding the envelope.json the synthesis read, and run this block again; when the runner refused before any ledger (prompt.xml.err says why), no run launched: leave DISPATCH_DIR empty and name NO_RUN_REASON." >&2; exit 1 ;;
  esac
elif [ "$RUN_READ" -eq 5 ]; then
  # No run launched: the empty id, which settle accepts only when no attempt
  # of this phase is open.
  :
elif [ "$RUN_READ" -ne 0 ]; then
  echo "✗ prompt.xml.run.json in DISPATCH_DIR ($DISPATCH_DIR) is missing or names no well-formed run id, and DISPATCH_DIR is no run ledger directory; nothing was settled. Set DISPATCH_DIR to the directory the dispatch ran with; leave it empty when no run launched, or, when a run launched and that directory is gone, set it to the run's ledger directory." >&2
  exit 1
fi
  # The run an earlier run of this block settled, kept in TEXT_DIR once its
  # settle succeeded (the empty id too): a rerun from this directory names the
  # same run, or stops. A settle that refused keeps nothing, so the selection
  # it refused can be corrected.
  KEPT_RUN="$(node -e 'const [rec,id,w]=process.argv.slice(1);const fs=require("fs");let m;try{m=JSON.parse(fs.readFileSync(rec,"utf8"))}catch(e){if(!(e&&e.code==="ENOENT"))process.exit(7);process.exit(0)}if(m===null||typeof m!=="object"||typeof m.run_id!=="string"||m.workflow_path!==w)process.exit(7);if(m.run_id!==id){process.stdout.write(m.run_id||"(none launched)");process.exit(3)}' "$TEXT_DIR/finish-run.json" "$PEER_RUN_ID" "$ACTIVE")" && KEPT_RC=0 || KEPT_RC=$?
  # Keeps the run settled (its id, empty for none launched); one kept already
  # is the same, as the check above found.
  KEEP_RUN='const [rec,id,w]=process.argv.slice(1);try{require("fs").writeFileSync(rec,JSON.stringify({run_id:id,workflow_path:w})+"\n",{flag:"wx"})}catch(e){process.exit(e&&e.code==="EEXIST"?0:1)}'
  case "$KEPT_RC" in
    0) ;;
    3) echo "✗ finish-run.json in TEXT_DIR ($TEXT_DIR), left by an earlier run of this block, keeps run $KEPT_RUN, not ${PEER_RUN_ID:-none launched}: a rerun settles the same run. Set DISPATCH_DIR (or NO_RUN_REASON) back to that run's; the note is not written." >&2; exit 1 ;;
    *) echo "✗ finish-run.json in TEXT_DIR ($TEXT_DIR) cannot be kept or read as this workflow's; the note is not written." >&2; exit 1 ;;
  esac
  if [ -n "$PEER_RUN_ID" ]; then
    SETTLED="$(node "<plugin-root>/scripts/peer-runner.mjs" settle --repo-root "$REPO_ROOT" \
      --workflow-path "$ACTIVE" --host "$HOST" --phase critique --run-id "$PEER_RUN_ID" \
      --verdict "$VERDICT" --summary-file "$TEXT_DIR/summary.txt")" || exit $?
    node -e "$KEEP_RUN" "$TEXT_DIR/finish-run.json" "$PEER_RUN_ID" "$ACTIVE" \
      || { echo "✗ Run $PEER_RUN_ID is settled, but it could not be kept in TEXT_DIR ($TEXT_DIR) as finish-run.json; the note is not written. Run this block again from the same directory." >&2; exit 1; }
    # The verdict the workflow records for the run: a run settled earlier
    # keeps its own, a run the runner judged failed or degraded is recorded
    # so, and the next action follows the recorded one. A conflict is never taken
    # or dropped by this block's VERDICT alone.
    SETTLED_VERDICT="$(printf '%s' "$SETTLED" | node -e 'let r;try{r=JSON.parse(require("fs").readFileSync(0,"utf8").trim().split("\n").at(-1))}catch{process.exit(1)}process.stdout.write(String(r.verdict??""))')" || SETTLED_VERDICT=''
    [ -n "$SETTLED_VERDICT" ] || { echo "✗ The settle of run $PEER_RUN_ID printed no recorded verdict; the note is not written." >&2; exit 1; }
    if [ "$SETTLED_VERDICT" = conflict ] && [ "$VERDICT" != conflict ]; then
      echo "✗ The workflow records verdict conflict for run $PEER_RUN_ID, not VERDICT ($VERDICT): a recorded conflict ends on its gate (§ After the phase). Set VERDICT to conflict and run this block again. The note is not written." >&2; exit 1
    elif [ "$VERDICT" = conflict ] && [ "$SETTLED_VERDICT" != conflict ]; then
      echo "✗ VERDICT is conflict, but the workflow records verdict $SETTLED_VERDICT for run $PEER_RUN_ID: set VERDICT to the recorded one (degraded for a run recorded failed; the recorded verdict is kept whatever VERDICT says) and run this block again from the same directory. The note is not written." >&2; exit 1
    fi
    VERDICT="$SETTLED_VERDICT"
  else
    # The key is this critique's own (its marker count), so a rerun from
    # another directory finds the same attempt. The subject: what the local
    # reviewers read.
    set --
    [ ! -f "$TEXT_DIR/subject.json" ] || set -- --subject-file "$TEXT_DIR/subject.json"
    SETTLED="$(node "<plugin-root>/scripts/peer-runner.mjs" settle --repo-root "$REPO_ROOT" \
      --workflow-path "$ACTIVE" --host "$HOST" --phase critique --run-id '' \
      --ensemble-type review --no-run-reason "$NO_RUN_REASON" \
      --attempt-key "$ACTIVE.lifecycle-critique.$ENTRIES" "$@")" || exit $?
    node -e "$KEEP_RUN" "$TEXT_DIR/finish-run.json" '' "$ACTIVE" \
      || { echo "✗ The attempt is settled, but it could not be kept in TEXT_DIR ($TEXT_DIR) as finish-run.json; the note is not written. Run this block again from the same directory." >&2; exit 1; }
    printf '%s' "$SETTLED" | node -e 'let r;try{r=JSON.parse(require("fs").readFileSync(0,"utf8").trim().split("\n").at(-1))}catch{process.exit(1)}process.exit(typeof r.attempt_id==="string"&&r.attempt_id!==""&&typeof r.outcome==="string"&&r.outcome!==""?0:1)' \
      || { echo "✗ The settle recorded no review attempt, or no outcome for it, for this critique (its warning, if any, is above): fix what it names and run this block again. The note is not written." >&2; exit 1; }
  fi
  # ADR-0074 Decision 4, item 1 — interactively, ADR-0072 Decision 2 at the
  # interactive critique cap, as the critique command's finalize applies it:
  # the attempt just settled is judged once, on the ledger generation this
  # critique closed or, with none, on critique-findings.json. off, below-cap
  # and deferred go on; gate set critique-cap, which the lifecycle ends on
  # after the note; a refusal stops before the note. An older state.mjs has
  # no such judgment, and a conflict ends on its own gate.
  CAP_GATE=''
  if [ "$VERDICT" != conflict ] && grep -q -e "'attempt-type' in flags" "<plugin-root>/scripts/state.mjs" 2>/dev/null; then
    DISPOSE_FINDINGS=''
    if [ -z "$GENERATION" ] && [ -f "$TEXT_DIR/critique-findings.json" ]; then
      DISPOSE_FINDINGS="$TEXT_DIR/critique-findings.json"
    fi
    if [ -n "$PEER_RUN_ID" ]; then
      set -- --settled-run-id "$PEER_RUN_ID"
    else
      set -- --attempt-key "$ACTIVE.lifecycle-critique.$ENTRIES" --attempt-type review
    fi
    DISPOSED="$(node "<plugin-root>/scripts/state.mjs" critique-cap-dispose \
      --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
      --findings-file "$DISPOSE_FINDINGS" "$@")" \
      || { echo "✗ The settle is recorded, but the interactive critique cap refused this round, for the reason above; the note is not written. At the cap every open MAJOR is deferred as a known limit: in the ledger's close for a document, else in critique-findings.json (state deferred, with its limit) and under ### Known limits (deferred) in note.md. Then run this block again from the same directory." >&2; exit 1; }
    # "gate" for a critique-cap gate that stands, "resolved" for one the owner
    # has answered since (this block run again after an interruption), "on" to
    # go on.
    CAP_GATE="$(node -e 'let r;try{r=JSON.parse(process.argv[1])}catch{process.exit(1)}if(!r||!/^(off|below-cap|deferred|gate|conflict)$/.test(r.disposition))process.exit(1);process.stdout.write(r.disposition!=="gate"?"on":r.resolved===true?"resolved":"gate")' "$DISPOSED")" \
      || { echo "✗ critique-cap-dispose printed no disposition it names; the note is not written. Run this block again from the same directory." >&2; exit 1; }
  fi
  # A run of this phase still pending (a review begun again whose earlier run
  # was never settled) is settled first: the note never leaves one behind.
  PENDING="$(node "<plugin-root>/scripts/state.mjs" read --workflow-path "$ACTIVE" | node -e 'let w;try{w=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}const f=w.frontmatter??w;process.stdout.write((f.pending_ensemble??[]).filter((e)=>e&&e.phase==="critique").map((e)=>String(e.run_id)).join(" "))')" \
    || { echo "✗ The workflow cannot be read; the note is not written." >&2; exit 1; }
  [ -z "$PENDING" ] || { echo "✗ A review run of this phase is still pending ($PENDING): settle it (peer-runner.mjs settle --phase critique --run-id <it> with its verdict and a summary, or degraded) and run this block again. The note is not written." >&2; exit 1; }
  # The phase's note, the critique's last write: it names no verb, so it notes
  # no second critique-run marker, and it clears the next step a re-entry
  # recorded.
  case "$VERDICT" in
    conflict) NEXT_ACTION='The critique ended in conflict: its peer-conflict gate comes before the refine phase' ;;
    *) NEXT_ACTION='Go on from the critique: the refine phase, or the owner gate the critique met' ;;
  esac
  # A gate that stands is the owner's to decide: that is the next step. One the
  # owner answered already keeps the step and the action their answer recorded
  # (the commit, the end or the rounds they chose).
  set -- --next-action "$NEXT_ACTION" --clear-next-step true
  if [ "$CAP_GATE" = gate ]; then
    NEXT_ACTION='Owner: the critique cap is reached with a finding that is never deferred open; grant rounds, or accept the findings as known limits'
    set -- --next-action "$NEXT_ACTION" --next-step-kind owner-decision --next-step-confidence HIGH
    echo "critique cap: the owner gate critique-cap is set; the lifecycle pauses for the owner (grant rounds, or accept the findings as known limits)." >&2
  elif [ "$CAP_GATE" = resolved ]; then
    set --
    echo "critique cap: the owner answered this round's gate already; the note keeps the next step their answer recorded." >&2
  fi
  node "<plugin-root>/scripts/state.mjs" append \
    --workflow-path "$ACTIVE" --host "$HOST" \
    --phase-label 'Lifecycle critique closed' --phase-note-file "$TEXT_DIR/note.md" \
    --event updated "$@" || exit $?
fi
# ADR-0059 Decision 10, item 1 — the attempt is settled and the note written:
# no block, rerun or continuation reads either directory again.
RELEASE_PATH="$DISPATCH_TEXT_DIR"
# ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
# empty), cleanup only. On standard error the CLI's own line, or one of these
# when its result cannot be read; the block's standard output and exit status
# stay what its own work set, errexit or not.
if [ -n "${RELEASE_PATH:-}" ]; then
  if grep -q -e "'tmpdir-release'" "<plugin-root>/scripts/state.mjs" 2>/dev/null; then
    RELEASE_REPORT="$(node "<plugin-root>/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
    node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
      || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
  elif [ -r "<plugin-root>/scripts/state.mjs" ]; then
    echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
  else
    echo "agentic-dir release: the result is unknown (cannot read <plugin-root>/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
  fi
fi
RELEASE_PATH="$TEXT_DIR"
# ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
# empty), cleanup only. On standard error the CLI's own line, or one of these
# when its result cannot be read; the block's standard output and exit status
# stay what its own work set, errexit or not.
if [ -n "${RELEASE_PATH:-}" ]; then
  if grep -q -e "'tmpdir-release'" "<plugin-root>/scripts/state.mjs" 2>/dev/null; then
    RELEASE_REPORT="$(node "<plugin-root>/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
    node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
      || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
  elif [ -r "<plugin-root>/scripts/state.mjs" ]; then
    echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
  else
    echo "agentic-dir release: the result is unknown (cannot read <plugin-root>/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
  fi
fi
```

## After the phase

The lifecycle goes on from the critique's record, in this order:

1. **A `conflict` verdict ends on its gate first**, whatever the ledger says:
   write the contested items with the file tool to a new file and pass it to
   `state.mjs consensus-task`, which prints the bounded consensus round to
   propose to the owner, then set `peer-conflict` with `--anchor
   ensemble-synthesis --run-id <that run id>` (the lifecycle's phase boundary
   rules). The owner's decision names the next step: the refine phase, or the
   critique again (a new critique, from § Enter the critique phase).
2. **The `critique-cap` gate, when the finish set it.** The interactive count
   of critiques reached its cap with a finding open that no round defers (a
   CRITICAL, a recurring, a peer-contested or a veto finding): the owner grants
   rounds or accepts the findings, and the gate's own clear records which:
   `state.mjs awaiting-owner-clear --workflow-path <the workflow> --host <host>
   --gate critique-cap --next-step-confidence HIGH --next-action-file <a file
   naming the step chosen, in place of the gate's question>` with, for a grant,
   `--grant-critique-rounds <n> --next-step-kind verb --next-step-verb refine`
   (`critique` for another review first) or, for an acceptance,
   `--next-step-kind commit --resolution-file <a file naming the findings
   accepted>`, the lifecycle's end. Nothing here goes on before.
3. **Every gate the critique's findings keep.** A recurring finding, a veto
   (the designer's accessibility gate, the founder's regulatory or safety
   gate) and a CRITICAL keep their gates and are refine's work, deferred by no
   round; a finding a peer contested stays contested.
4. **Otherwise the refine phase.** Complete the phase and run its boundary
   (`phase-boundary.md`), then enter it with that reference's § Enter a phase
   (with the `CONTINUE_DIR` the boundary printed, empty when it stopped) and
   follow `bounded-refine.md` from its position block: it reads the ledger's carry, every
   CRITICAL and MAJOR open in the ledger. `converged: true` (nothing CRITICAL
   or MAJOR open) means the ledger holds nothing for refine to fix; the
   persona's own conditions still hold (the designer's convergence, its
   required re-render; the founder's veto gates), and an engineer lifecycle
   goes on as its Phase 5 says. A refine run cannot start (its
   `needs-critique`) after an earlier run ended incomplete when this
   critique's review is no completed synthesis (a peer run that failed or
   answered nothing): enter the critique again, a new critique, from
   § Enter the critique phase (stage `closed` takes the entry).

## Known limits of this wiring

- A critique an older release ran in the lifecycle (its marker with no phase
  note after it) reads as one in progress: the next critique there opens its
  scope without a marker of its own. It is recorded all the same, since the
  ledger counts every marker the workflow notes.
- Two sessions entering the same lifecycle's critique phase at once can each
  note a marker (the next scope then finds a critique the ledger never
  recorded, and is full), and two finishing it at once can each write its
  note: no lock spans a block's check and its write.
- The stage is read from the workflow's notes as written: a note whose text
  holds a line that reads as a critique-run marker or as one of the headings
  the stage reads (quoted in a code fence, say) is read as that line.
- A ledger damaged between the close and the reconcile no longer shows this
  critique's generation: the stage reads `scope`, and a review scope run
  there may move that ledger aside, the reconcile's binding with it.
- A finish run again from a fresh text directory, not the one it kept its
  run in, is not held to that run.
- A finish cut short between the cap's gate and its note keeps the owner's
  answer when it is run again from its text directory. Taken up without it,
  the stage reads `scope` where no ledger holds the critique: the review runs
  again and counts as one more, so it uses up a round the owner granted. With
  none left the owner is asked again, but only while a finding no round defers
  is still open.
- The gate a finish set is known by the judgment its note names. A
  `critique-cap` gate set by hand (for a review that answered nothing, say)
  carries none, so a finish run again after a grant clears the step the answer
  recorded: name that step again. A note that repeats the judgment's heading
  and line outside a code fence reads as one.
- The step at this phase is read as the owner's by its kind and by the absence
  of a verb's terminal marker, not by who wrote it: one recorded by hand with
  `append`, or by an autopilot run's critique, is taken as chosen.
- An owner's answer another session records between the finish's judgment and
  its note loses its next step to that note; the decision's own note stays. No
  lock spans the two.
- An engineer's findings too large to record refuse a finish run again after a
  grant; the answer stays on the workflow.
- The closing note names the review attempt settled last when it is written,
  not the one the finish judged at the cap: a review another session settles
  between the finish's judgment and its note is named, and the phase completes
  without that review's own judgment at the cap. No lock spans the two writes.
- A draft that is not a document in the checkout (§ Where the draft is) has
  no ledger, so its deferrable findings cannot be deferred to Known limits in
  the lifecycle, and the refine phase's exit (b) is not open to them.
- The finish reads the verdict of the run it settles, never of an earlier
  run of the same critique: a review begun again whose earlier run is
  settled `conflict` only after the later run's finish (its pending refusal
  followed the other way) closes the critique under the later run's verdict,
  past that conflict's gate.
- A launched run's settle can commit its verdict while its review attempt is
  left unrecorded (an attempt record that cannot be read): the finish checks
  the attempt of a run that never launched, not of a launched one; the commit
  phase's review hold reads such an outcome as unknown.
- A draft kept unsaved for privacy, while an earlier phase saved another
  document in the checkout (a brief), leaves the ledger recording that
  document: its findings on the unsaved draft count in, never by location.
- The engineer's Phase 3 plan-verify critique opens no ledger.
- The standalone `$engineer:critique` skill on Codex still opens no ledger
  (ADR-0063, Known limits): only the lifecycle's critique phase does.
<!-- pipeline:end lifecycle-critique -->
