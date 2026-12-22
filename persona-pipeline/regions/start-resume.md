When the arguments above are a new request that does not belong to the active
workflow (its `original_request` says what it holds), do not run the first
block below, whichever the workflow's type: a start never takes unrelated work
into a workflow, and the block would resume it. Propose a worktree for the
request instead, with the second block, and leave the active workflow as it is
(ADR-0067 Decision 8, item 3). When the arguments are empty, or continue that
workflow, the ordinary resume is the selection: run the first block.

The first block refuses, writing nothing, a start workflow whose lifecycle has
ended and that the Stop hook has not archived yet (C109): Phase 7 recorded its
commit or closed without one or, for a persona without a commit surface, the
lifecycle's last write left the owner's publish (or nothing) as its next step.
Archive it with `/{{persona}}:resume archive`, then run the start again. A
terminal marker a verb's own finish-verb left on the workflow mid-lifecycle,
its next step still open, does not stop it: the block resumes the lifecycle
and turns the marker off in the same write. Without a commit surface, a verb
whose finish-verb selected the commit (the owner's publish) or done reads as
the lifecycle's end, and is refused the same way (a known limit).

A lifecycle resumed at the critique phase that feeds its refine phase (its
`verb` is `critique` at that phase, or, for a lifecycle whose follow-up hold
was left to critique, at the phase the hold wrote; outside an autopilot run;
never the engineer's Phase 3 plan-verify) goes on through the position block of
`core/skills/_shared/references/lifecycle-critique.md`, before any review: it
tells a critique in progress (its review scope open, its close or its finish
left to do) from one to enter anew, so a resume notes no second marker for
one critique (ADR-0073 Decision 6).

A lifecycle resumed at its refine phase (its `verb` is `refine`) goes on through
the position block of `core/skills/_shared/references/bounded-refine.md`,
before any edit: it finds the open refine run, and a batch left pending is
resumed or abandoned there before anything else is edited (ADR-0073 Decision
7, item 3). A `refine-cap` gate stays pending through the resume: only the
reference's Owner decision step clears it.

The block ends first what an interrupted continuation left, and prints
`RESUME_POSITION` with the phase: `completed` when that phase had made its
last write and the next one was not entered, `open` when the lifecycle goes on
inside it. `core/skills/_shared/references/phase-boundary.md` § Take a
lifecycle up again says what follows each.

```bash
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA={{name}}
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
# The read is checked on its own: a read that fails stops the block, whatever
# it printed, before the type is parsed.
WF_JSON="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" read --workflow-path "$ACTIVE")" || exit $?
WF_TYPE="$(printf '%s' "$WF_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{try{process.stdout.write(JSON.parse(s).workflow_type||"verb-chain")}catch{process.stdout.write("verb-chain")}})')"
# Resuming into the lifecycle clears the next step the last phase recorded, so
# a phase that stops before its own last write leaves none behind (ADR-0063
# D6); the position (verb, phase, next action) is kept, and so is a next step
# that is the owner's (a judgment left to them, the end they chose at a gate, or
# the verb they chose at a critique's), which the next phase's entry clears.
# Any other workflow is refused, unwritten: the lifecycle never takes a single-verb workflow into
# its phase space (ADR-0020 §Sub-decision 4).
# C109 — a start whose lifecycle ended (not yet archived) is refused too,
# under the append's own lock, writing nothing: archive it, then start again;
# a marker a verb left mid-lifecycle is turned off in the write. The flag is a
# positional parameter ("$@", no array: the block runs in any POSIX shell),
# passed only to a state.mjs that names it (ADR-0059), so an older install
# resumes as before.
set --
if grep -q -e "'require-open'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
  set -- --require-open true
fi
RESUME_POSITION=''
if [ "$WF_TYPE" = start ]; then
  # ADR-0074 Decision 4, item 3 (W1b) — before the resume's own write, which
  # makes a phase's completion record stale: what an interrupted chain left
  # is ended, and where the phase stood is read. Exit 2: another session holds
  # the step, the workflow was written meanwhile, or the claim record cannot be
  # read, and the resume's own write is not made.
  # The resume's write below compares the workflow as this left it.
{{#capability dispatch_target}}
  # Under an autopilot run the driver decides, and it answers so, reading
  # nothing; whether AGENTIC_AUTOPILOT names a run in force is its to judge.
{{/capability}}
  if grep -q -e "case 'continue-resume'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
    LEFT="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" continue-resume \
      --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host "${AGENTIC_HOST:-claude}")" \
      || { echo "✗ The lifecycle was not resumed: ${LEFT:-its continuation record cannot be read (the reason is above)}. The resume wrote no phase; a claim it ended or a budget it opened first is named in that answer (ended, budget)." >&2; exit 1; }
    RESUME_POSITION="$(printf '%s' "$LEFT" | node -e 'let r;try{r=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}process.stdout.write(!r.phase?"":(r.position==="completed"?"completed ":"open ")+r.phase)')" || exit $?
    LEFT_BASIS="$(printf '%s' "$LEFT" | node -e 'let r;try{r=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}process.stdout.write(r.digest?r.revision+" "+r.digest:"")')" || exit $?
    [ -z "$LEFT_BASIS" ] || set -- "$@" --expect-revision "${LEFT_BASIS%% *}" --expect-digest "${LEFT_BASIS#* }"
  elif [ $? -gt 1 ]; then
    # Status 1 is an older install; anything above it, a search that failed.
    echo "✗ The lifecycle was not resumed: whether the installed state.mjs has continue-resume could not be read. Nothing was written." >&2
    exit 1
  fi
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
    --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
    --clear-next-step true --event resumed "$@" || exit $?
  [ -z "$RESUME_POSITION" ] || printf 'RESUME_POSITION=%s\n' "$RESUME_POSITION"
else
  echo "✗ The active workflow on this branch is workflow_type=${WF_TYPE}, not start: /${PERSONA}:start does not take a single-verb workflow into its lifecycle." >&2
  echo "  Active workflow: $ACTIVE" >&2
  echo "  If this request continues it: continue it with its /${PERSONA}:<verb>, or archive it (/${PERSONA}:resume archive), then re-run /${PERSONA}:start." >&2
  echo "  If it is new work: a worktree first, which leaves this branch and its workflow as they are (the worktree block prints the command); switching this checkout's branch (git switch -c <new>) would carry its changes along." >&2
  exit 1
fi
```

{{#capability commit_surface}}
The worktree block, for a new request beside an active workflow, takes the
arguments above through an args file, never through the shell:
{{/capability}}
{{^capability commit_surface}}
The worktree block, for a new request beside an active workflow and for the
bootstrap's dirty refusal above, takes the arguments above through an args
file, never through the shell:
{{/capability}}

1. Create a private directory for the file, and note the path it prints:
   `mktemp -d "${TMPDIR:-/tmp}/agentic-args.XXXXXX"`.
2. With your file-writing tool, not the shell, create `args.json` in it
   holding `{"agentic_args": 1, "text": "…"}`, with `text` set to the
   arguments exactly as typed, as a JSON string.

Then run the block with `ARGS_DIR` set to that directory. It prints the
runtime:worktree planner's `git worktree add` command for the request,
{{#capability commit_surface}}
from the `--base-branch <ref>` in it when there is one,
{{/capability}}
or why there is none, and writes nothing; the args file is removed once read.

```bash
ARGS_DIR='<directory from step 1>'
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
REPO_ROOT="$(git rev-parse --show-toplevel)"
node "$CLAUDE_PLUGIN_ROOT/scripts/discover-runtime.mjs" worktree-plan --repo-root "$REPO_ROOT" \
  --args-file "$ARGS_DIR/args.json" --host "${AGENTIC_HOST:-claude}" --format text
```
