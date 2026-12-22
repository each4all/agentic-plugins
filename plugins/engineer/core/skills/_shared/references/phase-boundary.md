# Phase boundary: how a start lifecycle goes from one phase to the next

A start lifecycle records where each phase begins and that it completed, and
checks at each boundary whether it goes on (ADR-0074 Decision 5, item 2). This
reference holds the steps, on both hosts.

<!-- pipeline:begin phase-boundary -->
## When this applies

Each phase of a `/engineer:start` lifecycle begins with one write, its
entry, and ends with one, its completion. The entry notes in the workflow
where the phase's evidence begins; the completion reads only the evidence
since then and records the phase as completed (`phase_done`, ADR-0074
Decision 5, item 2). Between the two phases stands a boundary, where the
continuation check decides whether the lifecycle goes on without asking.

Under an autopilot run none of this applies but the entry: the driver decides
every step, no completion is recorded, and no boundary is checked.

What the check changes, and what it does not:

- **With `interactive_continue` off, and on Codex** (which takes no claim),
  the boundary changes nothing: the lifecycle goes on as its text says, with
  every confirmation it names. Off, the block prints the advice lines and no
  `stop:` line (the reason is `level-off`); on Codex it prints the first stop
  that holds, `host-no-claim` when nothing else does. The entry and the
  completion are written all the same, so that a lifecycle switched on midway
  has them.
- **When the check goes on** (on Claude, with the setting on), it prints
  `continue: phase:<id> — …` and `CONTINUE_DIR=<path>`: enter that phase now,
  in this turn, with that directory. The phase is then *continued*, and the
  confirmations of § What a continued phase passes pass in it.
- **When it stops for `step-incomplete`, `synthesis-conflict` or
  `review-hold`** because the phase's peer did not answer, or its conflict
  stands, follow § A phase that does not complete.
- **When it stops** otherwise with the setting on, for any reason but
  `level-off`, `autopilot` and `host-no-claim`, show the proposal with the lines it printed
  and end the turn, unless the stop is a question the lifecycle's text puts to
  the owner here (the direction, a plan or spec approval, refine's choice of
  findings, a gate, the commit): then ask that question. An answer the owner
  already gave for this phase is not asked for again: it leads on by hand, the
  next phase entered with `CONTINUE_DIR` empty.

## The phases

| Phase | Verb | Goes on to | What stops there |
|---|---|---|---|
| `phase-1-brainstorm-investigate` | investigate | `phase-1-brainstorm-frame` | |
| `phase-1-brainstorm-frame` | frame | `phase-1-brainstorm-decide` | |
| `phase-1-brainstorm-decide` | decide | `phase-2-explore` | the owner's direction approval, until it is recorded |
| `phase-2-explore` | investigate | `phase-3-plan` | |
| `phase-3-plan` | compose | `phase-3-verify` | |
| `phase-3-verify` | critique | `phase-4-implement` | the plan approval, unless its three records hold (below) |
| `phase-4-implement` | compose | `phase-5-review` | |
| `phase-5-review` | critique | `phase-6-resolve`, or `end` | |
| `phase-6-resolve` | refine | `end` | |

`end` is the commit, Phase 7: the lifecycle stops there, whatever the setting,
and its confirmation is the owner's (ADR-0074 Decision 7, item 3).

## Enter a phase

Run this block once, when the lifecycle reaches the phase, before the phase
reads, dispatches or writes anything: a second entry begins the phase's
evidence again. A lifecycle resumed inside a phase does not enter it again.
Set `CONTINUE_DIR` to the directory the boundary before it printed, and leave
it empty when the owner's answer or a resume led here: with a directory the
block's write is held to the workflow the check read, and is refused, with
nothing written, when anything moved since.

A critique phase that feeds the refine phase is entered by this block or by
`lifecycle-critique.md` § Enter the critique phase, never by both, and a
refine phase by this block or by `bounded-refine.md` § Enter the refine phase;
a continued one is entered by this block, which alone passes the basis. The
phase then goes on from that reference's position block.

```bash
PHASE='<the phase id, from the table>'
HOST='<claude or codex, the host you run on>'
CONTINUE_DIR='<the CONTINUE_DIR the boundary printed; empty otherwise>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$CONTINUE_DIR" in
  '<'*) echo "✗ CONTINUE_DIR is not filled in (empty when no boundary printed one); nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
CLAIM_DIR="$CONTINUE_DIR"
CONTINUE_HOST="$HOST"
# A refusal after the claim was taken ends it, so the next check is not held
# by a step that never began. The entry's write empties CLAIM_OPEN.
CLAIM_OPEN="$CONTINUE_DIR"
end_claim() {
  END_RC=$?
  if [ -n "$CLAIM_OPEN" ]; then
    RELEASE_OUTCOME=stopped
    # W1a (ADR-0074 Decision 4, item 3): end the claim of the continued step
    # whose directory CLAIM_DIR names (its basis.json), RELEASE_OUTCOME done
    # after the step's last write, stopped on a failure after the take. Cleanup
    # only: its answer goes to standard error, never the block's status. The
    # host is CONTINUE_HOST, the host the step ran on. A claim
    # an archive already ended, or one no longer held, is reported, not an error.
    if [ -n "${CLAIM_DIR:-}" ]; then
      if node "<plugin-root>/scripts/state.mjs" continue-step --op release --continue-dir "$CLAIM_DIR" \
        --repo-root "$REPO_ROOT" --host "$CONTINUE_HOST" --outcome "$RELEASE_OUTCOME" >&2; then
        :
      else
        echo "continue: the claim in $CLAIM_DIR was not released ($RELEASE_OUTCOME); the next check reads it" >&2
      fi
    fi
  fi
  exit "$END_RC"
}
trap end_claim EXIT
case "$PHASE" in
  phase-7-commit|''|*[!abcdefghijklmnopqrstuvwxyz0123456789-]*) echo "✗ PHASE is not a phase id of the table; nothing was written." >&2; exit 1 ;;
esac
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
# The phase's verb, as the persona declares it, on an open lifecycle. Exit 4:
# not a lifecycle, or an ended one; 5: a phase the persona does not declare.
# A read that fails gives the parser nothing, which refuses.
VERB="$(node "<plugin-root>/scripts/state.mjs" read --workflow-path "$ACTIVE" | PHASE="$PHASE" node -e 'const fs=require("fs");let w,d;try{w=JSON.parse(fs.readFileSync(0,"utf8"));d=JSON.parse(fs.readFileSync(process.argv[1],"utf8"))}catch{process.exit(1)}const f=w.frontmatter??w;if(f.workflow_type!=="start"||f.terminal_marker===true)process.exit(4);const p=(d.lifecycle?.phases??[]).find(function(x){return x.id===process.env.PHASE});if(!p||p.id==="phase-8-refine-cap-hold")process.exit(5);process.stdout.write(p.verb)' "<plugin-root>/persona.json")" && VERB_RC=0 || VERB_RC=$?
case "$VERB_RC" in
  0) ;;
  4) echo "✗ This workflow is no open start lifecycle: it has no phase to enter. Nothing was written." >&2; exit 1 ;;
  5) echo "✗ PHASE ($PHASE) is not a phase this lifecycle enters; nothing was written." >&2; exit 1 ;;
  *) echo "✗ The workflow or the persona's declaration cannot be read; nothing was written." >&2; exit 1 ;;
esac
PROFILE=''
NEXT_ACTION='Run this phase of the lifecycle'
case "$PHASE" in
  phase-1-brainstorm-investigate) NEXT_ACTION='Generate option candidates and gather supporting evidence' ;;
  phase-1-brainstorm-frame) NEXT_ACTION='Frame options across 5 perspectives' ;;
  phase-1-brainstorm-decide) NEXT_ACTION='Recommend direction and obtain user approval' ;;
  phase-2-explore) PROFILE=analysis; NEXT_ACTION='Map current codebase state and integration points' ;;
  phase-3-plan) PROFILE=plan; NEXT_ACTION='Produce plan artifact' ;;
  phase-3-verify) NEXT_ACTION='Verify plan completeness and feasibility' ;;
  phase-4-implement) PROFILE=code; NEXT_ACTION='RED-GREEN-REFACTOR loop per planned task' ;;
  phase-5-review) PROFILE=parallel-review; NEXT_ACTION='Multi-perspective code review + Codex working-tree review' ;;
  phase-6-resolve) NEXT_ACTION='Address findings; converge or escalate same-finding recurrence' ;;
esac
# ADR-0073 Decision 6 (amendment of 2026-12-20) — one critique-run marker per
# critique: the critique phase that feeds the refine phase is entered only
# where the lifecycle critique's stage takes an entry.
case "$PHASE" in
  phase-5-review|phase-3-critique)
    CRITIQUE_STATUS="$(node "<plugin-root>/scripts/state.mjs" lifecycle-critique-status --workflow-path "$ACTIVE" --host "$HOST")" || exit $?
    CRITIQUE_STAGE="$(printf '%s' "$CRITIQUE_STATUS" | node -e 'let s;try{s=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}process.stdout.write(String(s.stage))')" \
      || { echo "✗ The lifecycle's critique stage cannot be read; nothing was written." >&2; exit 1; }
    case "$CRITIQUE_STAGE" in
      enter|closed|autopilot) ;;
      scope|review|reconcile) echo "✗ The critique of this phase is in progress (stage $CRITIQUE_STAGE): go on from the position block of lifecycle-critique.md. Nothing was written." >&2; exit 0 ;;
      *) echo "✗ The critique phase takes no entry at stage $CRITIQUE_STAGE (the position block of lifecycle-critique.md says what comes next); nothing was written." >&2; exit 1 ;;
    esac ;;
esac
CONTINUE_TRANSITION="phase:$PHASE"
# W1a (ADR-0074 Decision 5, item 2): a continued step's entry. With CLAIM_DIR
# set (the directory the last step's continue block printed), its basis.json
# is checked against this workflow, host, checkout and step (the transition
# CONTINUE_TRANSITION names) and the claim this session holds, and
# the first write's --expect-revision and --expect-digest become the
# positional parameters ("$@"); a basis refused stops the block with nothing
# written and the claim released stopped. With CLAIM_DIR empty, "$@" is empty.
# The block sets CONTINUE_HOST and CONTINUE_TRANSITION before it, and
# CLAIM_OPEN, which a refusal here empties: it released the claim, or cannot.
set --
if [ -n "${CLAIM_DIR:-}" ]; then
  case "$CLAIM_DIR" in
    '<'*) echo "✗ CONTINUE_DIR is not filled in (empty when you typed this command); nothing was written." >&2; exit 1 ;;
  esac
  if ! grep -q -F -e "'continue-step'" "<plugin-root>/scripts/state.mjs" 2>/dev/null; then
    CLAIM_OPEN=''
    echo "✗ No continue-step in the installed state.mjs (an older release); nothing was written. Type the command yourself, with CONTINUE_DIR empty." >&2
    exit 1
  fi
  BASIS_LINE="$(node "<plugin-root>/scripts/state.mjs" continue-step --op basis --continue-dir "$CLAIM_DIR" \
    --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host "$CONTINUE_HOST" \
    --transition "$CONTINUE_TRANSITION")" && BASIS_RC=0 || BASIS_RC=$?
  if [ "$BASIS_RC" -ne 0 ]; then
    CLAIM_OPEN=''
    if node "<plugin-root>/scripts/state.mjs" continue-step --op release --continue-dir "$CLAIM_DIR" \
      --repo-root "$REPO_ROOT" --host "$CONTINUE_HOST" --outcome stopped >&2; then
      :
    else
      echo "continue: the claim in $CLAIM_DIR was not released (stopped); the next check reads it" >&2
    fi
    exit 1
  fi
  set -- --expect-revision "${BASIS_LINE%% *}" --expect-digest "${BASIS_LINE#* }"
fi
[ -z "$PROFILE" ] || set -- --profile "$PROFILE" "$@"
node "<plugin-root>/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "$HOST" \
  --verb "$VERB" --current-phase "$PHASE" \
  --next-action "$NEXT_ACTION" --clear-next-step true \
  --event updated "$@" || exit $?
CLAIM_OPEN=''
printf 'ENTERED %s\n' "$PHASE"
```

## Complete the phase

The completion is the phase's last write. Run it once everything else the
phase writes is written: its settle, its notes, an approval or a mark, a
critique's finish, a refine run's finalize; any write after it makes the
record stale. `NO_RUN` names why no peer ran, for an investigate, frame or
decide phase that dispatched none (a review's own settle records its reason);
leave it empty otherwise. When the evidence does not complete the phase (a run
that failed, a review still open, a conflict, a gate, a refine run that ended
incomplete) the block says so and records nothing: the check then stops, and
the lifecycle goes on by § A phase that does not complete. Run again, it judges
the same evidence again.

```bash
PHASE='<the phase id>'
NO_RUN='<peer-unavailable, local-only, privacy-gate or owner-skip when an investigate, frame or decide phase launched no peer; empty otherwise>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$PHASE" in
  ''|*[!abcdefghijklmnopqrstuvwxyz0123456789-]*) echo "✗ PHASE is not a phase id; nothing was written." >&2; exit 1 ;;
esac
case "$NO_RUN" in
  ''|peer-unavailable|local-only|privacy-gate|owner-skip) ;;
  *) echo "✗ NO_RUN is not peer-unavailable, local-only, privacy-gate, owner-skip or empty; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
set --
[ -z "$NO_RUN" ] || set -- --phase-no-run "$NO_RUN"
node "<plugin-root>/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "$HOST" \
  --phase-done "$PHASE" --event updated "$@" || exit $?
```

## The boundary

After the completion, run the two blocks of `entry-routing-contract.md` §
Session advice: write `advice.json` with `command` set to `/engineer:start`,
which resumes the lifecycle, then run its second block with `BOUNDARY` set to
`start-phase`, `ENTERED_DIR` set to the `CONTINUE_DIR` this phase was entered
with (empty when none), and `TO_PHASE` empty, or the phase chosen where the
table names two. Then act on what it prints, by § When this applies.

`phase-5-review` leads to two. Set `TO_PHASE` to `phase-6-resolve` when the
review left a finding refine carries, and to `end` when it left none: a
CRITICAL or a MAJOR is carried, and from the workflow's second critique on a
CRITICAL and a MAJOR on a frequent path (ADR-0063 § Critique convergence); the
rest are listed as known limits. After a `critique-cap` gate the owner's answer
decides instead: `end` when they accepted the open findings (the recorded next
step is the commit, and the check refuses the refine phase), `phase-6-resolve`
when they granted rounds. A critique they chose there instead is
`phase-5-review` entered again.

At `phase-3-verify` the plan approval passes without a question only when the
check goes on: the direction approval, a plan-verify after it that passed or
had concerns, and the plan's mark at `HIGH` are what it reads (ADR-0074
Decision 3, item 2). Stopped there, ask the owner to approve the plan.


A phase that ends at a gate, or that the owner interrupts, is not completed:
do not run the completion. Run the Session advice block with `ENTERED_DIR` as
above and `BOUNDARY` empty at a gate, `interrupted` when the owner interrupts:
both end the phase's claim, and after an interruption the chain stays stopped
until the owner takes the lifecycle up again.

## A phase that does not complete

The completion says why, or the check does (`synthesis-conflict` for a conflict,
`review-hold` for a review with no usable answer, whose phase may be recorded
as completed). What leads on:

- **A peer that failed or answered nothing usable** (an investigate, frame or
  decide run, or a review): dispatch the phase's ensemble again under a new run
  id, settle it, and complete the phase on it. A critique whose finish is made
  (`lifecycle-critique.md` § Finish the phase) is not reviewed again in place:
  enter its phase again, with `CONTINUE_DIR` empty, and follow that reference
  from its position block, so that the critique cap judges the new review.
  When no peer can answer, show
  what the local work found and ask the owner whether to go on without it.
  Their yes leads on by hand: no completion is recorded, and the next phase is
  entered in this turn with `CONTINUE_DIR` empty.
- **A conflict that stands**: it is the owner's. Its gate, where the phase has
  one, and a consensus round settle it for the check. An answer given without a
  round leads on by hand in the same way, since nothing marks that conflict
  resolved; and the check stops at the later boundaries too, so the lifecycle
  goes on by hand from there.
- **An entry an older release made**: go on by hand to the next phase.
- **A run in flight, or a gate**: collect the run, or ask the owner; then
  complete the phase.

Going on by hand passes none of the confirmations above.

## What a continued phase passes

These confirmations pass only in a phase entered with a `CONTINUE_DIR`, whose
claim this session took. The setting alone passes none: a phase the owner's
answer or a resume led to asks what it always asked. An owner gate, a route
change (`scope-routing`, more than one deliverable) and a conflict stop in any
phase.

- The proposal at a verb's end and the presentation-mode question: go on, and
  present the result in one batch.
- In `phase-4-implement`, the confirmation between tasks: the plan was
  approved, and the critique phase reviews the diff.
- In `phase-6-resolve`, refine's choice of findings (the ones the review
  carried, above) and its confirmation of each pass's batch: the batch is
  begun, its rows and its table recorded as always, and the table shown; then
  the decision block takes `DECISION` `accept` with `CONTINUED` `yes`, which
  judges the claim under its lock (`bounded-refine.md` § The batch). A batch begun before the
  phase was continued, or one the claim no longer covers, is the owner's.

## Take a lifecycle up again

`/engineer:start` on a branch with an active lifecycle resumes it. Its
resume block ends first what an interrupted chain left (`state.mjs
continue-resume`) and prints `RESUME_POSITION`:

- `completed`: the phase had made its last write and the next was never
  entered. Run § Complete the phase again for that phase (the resume's own
  write made its record stale; the evidence is unchanged, and `NO_RUN` is the
  `result.no_run` of the workflow's `phase_done`, empty when it names none), then
  § The boundary. An approval the owner gave before the phase completed still
  stands, and is not asked for again: when the check stops there, enter the next
  phase with `CONTINUE_DIR` empty.
- `open`: the phase is not completed. Go on inside it, without entering it
  again; for this phase its confirmations are the owner's. When the workflow's
  next step is an owner's decision (`owner-decision`), ask for it first, even
  when its `next_action` names no more than the phase's work. The resume keeps
  that step, so the check stops there again after the phase completes: with the
  answer given, enter the next phase with `CONTINUE_DIR` empty, which clears it. A
  lifecycle that entered no phase yet (its `current_phase` is one it started
  with, and no entry is noted) enters its first phase of the table.

A claim another live session holds stops the resume, with nothing written. One
another session takes, or a write it makes, while the resume ends a gone
claim or opens the budget stops it too: what it did by then stays, and its
`ended` and `budget` say it.

## Turning continuation off

`interactive_continue = "off"` at the top level of
`~/.agentic-plugins/config.toml` turns continuation off on this machine, for
both hosts; the repository's own config file can lower it to `off` too, never
raise it. Setting it to `off` ends nothing: a lifecycle in progress goes on by
hand from where it is, and every record it holds stays readable.

Before installing an older release of this plugin, take care of two things
first. A pending `refine-cap` gate must be cleared, since a release without
its writer cannot clear it (ADR-0073). And the runtime keeps its own default:
set `off` as above on that machine, since a persona rolled back alone still
reads the installed runtime's level. A `phase_done` record needs nothing: the
releases that know it read it, and an older one carries it untouched.

## Limits

- A phase an older release entered has no entry noted, so its completion
  records nothing and the check stops once; the next phase is entered here and
  has one.
- A completion judges what the workflow records: a phase whose own work was
  cut short after its last settle completes when this block is run.
- A write in the same second as an earlier claim or budget write counts as
  that one: times are recorded to the second. The records it could hide are
  the approval's and the mark's.
- The check trusts a well-formed `phase_done`: one written by hand is not
  judged against the evidence again.
- Two sessions driving one lifecycle by hand are not kept apart: only a
  continued step takes a claim.
- A batch begun in the second a refine step's claim was taken counts as begun
  under that claim.
- A claim taken and released before its phase was entered leaves the phase
  before it to be completed again.
- A resume of a lifecycle that has ended can open a new budget before it is
  refused; nothing goes on from it.
<!-- pipeline:end phase-boundary -->
