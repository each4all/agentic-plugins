---
description: Sequence the engineer single-deliverable lifecycle (Phase 0 continuity through Phase 7 commit) end-to-end using the six canonical verb skills
argument-hint: <feature description> [--base-branch <ref>]
---

# Engineer · Start

$ARGUMENTS

`/engineer:start` is a **lifecycle macro command** (ADR-0020 §Sub-
decision 1): neither a verb nor a verb-level sugar alias. Sequences
Phase 0 continuity → Phase 1 brainstorm → Phase 2 explore → Phase 3
plan-verify → Phase 4 implement → Phase 5 review → Phase 6 resolve
→ Phase 7 commit through the six engineer verb skills.

**Cognitive runbook lives in
`${CLAUDE_PLUGIN_ROOT}/core/skills/start/SKILL.md`** per ADR-0021 (macro-
skill category). This command file owns the Claude-host bootstrap
(Phase 0 below) and the `state.mjs` writes at each phase boundary;
for each Phase 1–7 below, follow the matching `§ Phase N` section
of SKILL.md for the cognitive description, user-approval gates, and
ensemble dispatch points.

<!-- pipeline:begin plugin-root -->
Plugin root: each shell block below opens by setting `$CLAUDE_PLUGIN_ROOT` —
from `AGENTIC_ENGINEER_ROOT` when that is set, else from the plugin path
Claude Code writes into this command when it loads it, else from the newest
version in the plugin cache. Keep those opening lines when you run a block: a
shell variable does not outlive a Bash call.
<!-- pipeline:end plugin-root -->

**Quality-first defaults**: optimize for
`best-results-over-token-minimization`, not token saving. Default peer breadth
is the documented phase-boundary ensemble; model/effort defaults are
host-native or explicit `runtime:settings` values and must not be downshifted
for token saving without a user constraint; review depth follows the workflow
phase, including Phase 5 `parallel-review` and re-review after each refine
pass, within the refine run's bound (Phase 6).

---

## Phase 0 — Bootstrap (continuity, redundancy probe, clean-baseline gate)

Engineer workflows are anchored to a branch (ADR-0018 §sub-2):
`/engineer:start` refuses a detached HEAD rather than bootstrap a workflow
that cannot be found again by branch. `find-active` runs first, so the resume
and typed-conflict paths short-circuit without the redundancy probe, which
only matters when this branch is about to receive a new workflow (ADR-0020
§Implementation Guide step 1).

<!-- pipeline:begin start-phase-0 -->
```bash
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA='engineer'
REPO_ROOT="$(git rev-parse --show-toplevel)"
GIT_BRANCH="$(git branch --show-current)"
# ADR-0018 §sub-2 — the persona's workflows are anchored to a branch.
if [ -z "$GIT_BRANCH" ]; then
  echo "✗ Detached HEAD detected — ${PERSONA} workflows are anchored to a branch (ADR-0018 §sub-2)." >&2
  echo "  Switch to a branch first: git switch <branch>" >&2
  exit 1
fi
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" \
  find-active --repo-root "$REPO_ROOT")"
FIND_RC=$?
if [ "$FIND_RC" -ne 0 ]; then
  echo "✗ find-active failed (exit $FIND_RC); its error is above." >&2
  exit "$FIND_RC"
fi
# ADR-0063 D4 — prints nothing in interactive mode. Under an autopilot run it
# prints the rules this command then follows
# (core/skills/_shared/references/autopilot-mode.md), and refuses when an owner
# gate is set on the workflow; interactively it prints a pending gate for the
# user. It runs before any write, so a refusal leaves the workflow as it was.
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" autopilot-preflight \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" || exit $?
```
<!-- pipeline:end start-phase-0 -->

Empty `$ACTIVE` → **redundancy probe, clean-baseline gate, then bootstrap**
with `workflow_type=start`:

<!-- pipeline:begin start-bootstrap -->
The arguments above are the feature description, with an optional
`--base-branch <ref>` anywhere in it (ADR-0059 Decision 7;
`scripts/start-args.mjs`). Empty arguments are refused (exit 2), so the
workflow's `original_request` has substance; `<ref>` is the redundancy
probe's base, `origin/main` when it is omitted. They reach the extractor
through an args file, never through the shell (ADR-0059): typed text spliced
into a command line is cut at `;`, expanded at `$(…)` and redirected at `>`,
and the damage can exit zero. Before each of the two blocks below:

1. Create a private directory for the file, and note the path it prints:

   ```bash
   mktemp -d "${TMPDIR:-/tmp}/agentic-args.XXXXXX"
   ```

2. With your file-writing tool, not the shell, create `args.json` in that
   directory holding `{"agentic_args": 1, "text": "…"}`, with `text` set to
   the arguments above exactly as typed, as a JSON string (`""` when there
   are none).

Then run the block with `ARGS_DIR` set to that directory. The extractor takes
the text as the description and removes one `--base-branch <ref>` wherever it
sits; a second `--base-branch`, the `--base-branch=<ref>` spelling, or a
missing ref is refused. Nothing else in the description is quoted, expanded
or split. It removes the args file and its directory once it has read them,
so the second block needs a new one.

The redundancy probe (ADR-0020 §Sub-decision 7) asks whether this branch
already holds overlapping work: recent commits and open pull requests against
the base. It writes nothing, and a failed probe never blocks the start.

```bash
ARGS_DIR='<directory from step 1>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
REPO_ROOT="$(git rev-parse --show-toplevel)"
GIT_BRANCH="$(git branch --show-current)"
START_ARGS="$(node "$CLAUDE_PLUGIN_ROOT/scripts/start-args.mjs" --args-file "$ARGS_DIR/args.json")" || exit $?
BASE_BRANCH="$(printf '%s' "$START_ARGS" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write(JSON.parse(s).base_branch))')" || exit $?
DIAG="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" diagnose-redundancy \
  --repo-root "$REPO_ROOT" --base-branch "$BASE_BRANCH")"
DIAG_RC=$?
if [ "$DIAG_RC" -ne 0 ]; then
  # The probe is informational: a failed probe never blocks the start.
  echo "⚠ diagnose-redundancy failed (exit $DIAG_RC); its error is above. Proceeding without overlap detection." >&2
  DIAG=''
fi
# One line: the status, then whether git was found and whether the base resolved.
FINDING="$(printf '%s' "$DIAG" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{let r={};try{r=JSON.parse(s)||{}}catch{}const sc=r.scanned||{};process.stdout.write([r.status||"",sc.git_present===false?"no-git":"",sc.base_resolution_failed===true?"no-base":""].join(" "))})')"
case "$FINDING" in
  *no-git*) echo "⚠ git is not on PATH — the redundancy probe is blind. Proceeding without overlap detection." ;;
  *no-base*) echo "⚠ Base branch '$BASE_BRANCH' did not resolve — pass --base-branch <ref> if another base applies (e.g. stacked branches). Proceeding without overlap detection." ;;
  redundancy*)
    echo "⚠ Redundancy detected on branch '$GIT_BRANCH' (base=$BASE_BRANCH):"
    printf '%s' "$DIAG" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const r=JSON.parse(s);for(const k of ["scanned","evidence","recommended_action"])console.log(JSON.stringify(r[k],null,2))})'
    echo
    echo "  Options:"
    echo "    - proceed: run the bootstrap block below if the evidence is unrelated"
    echo "    - abort:   stop here; review the evidence (recent commits / open PRs)"
    echo "               and either continue the existing PR or archive it first"
    echo "→ PAUSED: put the evidence to the user and wait for proceed or abort." ;;
esac
```

On a redundancy finding, put the evidence to the user and ask for an
explicit proceed-or-abort decision: `/engineer:start` never archives on
redundancy, which is a user judgment, not a plugin policy. Abort stops here,
with nothing written. A missing git or an unresolved base is informational.

To proceed, or when the probe found nothing, run the bootstrap block with a
new args file (steps 1–2). It runs the clean-baseline gate (ADR-0028
§Layer-1) before `state.mjs create`: the Phase 7 commit stages the paths the
workflow recorded that git shows changed, a signal that holds only when the
baseline was clean. A dirty baseline would let the commit sweep adjacent,
unrelated changes into the workflow's commit, unless the user accepts the
current tree (`ACCEPT_CURRENT_TREE=1`), which stages all of it at Phase 7.
`.agentic-plugins/state/**`, the workflow storage, never counts as dirty.

A dirty tree's refusal selects a worktree first (ADR-0067 Decision 8, item 3):
`scripts/discover-runtime.mjs worktree-plan` prints the runtime:worktree
planner's `git worktree add -b <branch> <path> <base>` for this request, to
run before `/engineer:start` again inside the new worktree; this checkout's
changes stay where they are. It is the refusal's `selected_next`. Cleaning,
stashing or accepting the tree here stay among the rejected alternatives: right
when the changes are finished or belong to this request, wrong when they are
other work. When no runtime with the planner resolves, or the planner blocks
(an existing branch, an occupied path, an unresolved base), the line names the
reason and `/runtime:worktree plan`.
The refusal plans it for the description and base the args file held.

```bash
ARGS_DIR='<directory from step 1>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA='engineer'
REPO_ROOT="$(git rev-parse --show-toplevel)"
GIT_BRANCH="$(git branch --show-current)"
# The directory this block writes the request in, for itself (ADR-0059
# Decision 10, item 1): released on each of its exits from the variable its
# make printed to; every run makes it afresh.
REQUEST_DIR=''
release_own() {
  OWN_RC=$?
  RELEASE_PATH="$REQUEST_DIR"
  # ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
  # empty), cleanup only. On standard error the CLI's own line, or one of these
  # when its result cannot be read; the block's standard output and exit status
  # stay what its own work set, errexit or not.
  if [ -n "${RELEASE_PATH:-}" ]; then
    if grep -q -e "'tmpdir-release'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
      RELEASE_REPORT="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
      node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
        || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
    elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
      echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
    else
      echo "agentic-dir release: the result is unknown (cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
    fi
  fi
  return "$OWN_RC"
}
trap release_own EXIT
START_ARGS="$(node "$CLAUDE_PLUGIN_ROOT/scripts/start-args.mjs" --args-file "$ARGS_DIR/args.json")" || exit $?
# A command substitution drops trailing newlines; the sentinel keeps them.
FEATURE="$(printf '%s' "$START_ARGS" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write(JSON.parse(s).feature))'; printf x)"; FEATURE="${FEATURE%x}"
[ -n "$FEATURE" ] || { echo "✗ No feature description was read; nothing was written." >&2; exit 2; }
BASE_BRANCH="$(printf '%s' "$START_ARGS" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write(JSON.parse(s).base_branch))')" || exit $?
# ACCEPT_CURRENT_TREE=1, exported or set in this block, accepts a dirty tree;
# the flag carries it to the check either way.
case "${ACCEPT_CURRENT_TREE:-}" in 1) ACCEPT_TREE=true ;; *) ACCEPT_TREE=false ;; esac
BASELINE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" check-clean-baseline --repo-root "$REPO_ROOT" --accept-current-tree "$ACCEPT_TREE")"
BASELINE_RC=$?
if [ "$BASELINE_RC" -ne 0 ]; then
  echo "✗ clean-baseline check failed (exit $BASELINE_RC); its error is above." >&2; exit "$BASELINE_RC"
fi
STATUS="$(printf '%s' "$BASELINE" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{try{process.stdout.write(JSON.parse(s).status||"")}catch{process.stdout.write("")}})')"
# Fail CLOSED: only an explicit clean/accepted proceeds. A dirty tree, an
# empty status, or any unrecognized value stops the bootstrap — the gate
# must never fail open on a parse error or a non-zero check.
case "$STATUS" in
  clean|accepted) ;;  # proceed
  dirty)
    echo "✗ Working tree not clean — /${PERSONA}:start gates a clean baseline before bootstrapping a deliverable." >&2
    printf '%s' "$BASELINE" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>console.log(JSON.stringify(JSON.parse(s).categories,null,2)))' >&2
    # ADR-0067 Decision 8, item 3 — a worktree first: the runtime planner's
    # command for this request, read-only.
    node "$CLAUDE_PLUGIN_ROOT/scripts/discover-runtime.mjs" worktree-plan --repo-root "$REPO_ROOT" \
      --task "$FEATURE" --base "$BASE_BRANCH" --host "${AGENTIC_HOST:-claude}" --format text >&2
    echo "  Or resolve it here, then re-run:" >&2
    echo "    • clean:  git restore . ; git clean -fd" >&2
    echo "    • stash:  git stash push --include-untracked  (re-run, then git stash pop)" >&2
    echo "    • accept: set ACCEPT_CURRENT_TREE=1 to sweep the current tree into the workflow's commit (Phase 7 stages all of it)" >&2
    exit 1;;
  *)
    echo "✗ clean-baseline check returned an unrecognized status ('$STATUS') — refusing to bootstrap (fail-closed)." >&2
    exit 1;;
esac
GIT_HEAD="$(git rev-parse HEAD)"
STATUS_DIGEST="$(git status --porcelain=v1 -z --untracked-files=normal | shasum -a 256 | cut -d' ' -f1)"
# The description the extractor read reaches state.mjs as a file the block
# writes (ADR-0059, amendment of 2026-10-10): program data, never shell source,
# and a description that begins with `--` is not read as a flag.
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
if grep -q -e "'tmpdir-make'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
  if [ -n "${MAKE_PARENT:-}" ]; then
    MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind op --parent "$MAKE_PARENT")" && MAKE_RC=0 || MAKE_RC=$?
  else
    MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind "$MAKE_KIND")" && MAKE_RC=0 || MAKE_RC=$?
  fi
elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
  MAKE_RC=old
else
  echo "✗ Cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs; no directory was made." >&2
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
REQUEST_DIR="$MADE_DIR"
REQUEST_FILE="$REQUEST_DIR/request.txt"
printf '%s\n' "$FEATURE" > "$REQUEST_FILE" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" create \
  --repo-root "$REPO_ROOT" \
  --verb investigate --workflow-type start \
  --host "${AGENTIC_HOST:-claude}" --persona 'engineer' \
  --git-baseline-branch "$GIT_BRANCH" --git-baseline-head "$GIT_HEAD" \
  --status-digest "$STATUS_DIGEST" \
  --original-request-file "$REQUEST_FILE" \
  --current-phase phase-1-discover \
  --next-action "Run Phase 1 discover+frame+decide composite")" || exit $?
```
<!-- pipeline:end start-bootstrap -->

Non-empty `$ACTIVE` → **read `workflow_type` first** (ADR-0020 §Sub-decision
4): the lifecycle macro never absorbs a single-verb (`verb-chain`) workflow
into its phase space, and never archives one either:

<!-- pipeline:begin start-resume -->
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
Archive it with `/engineer:resume archive`, then run the start again. A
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

```bash
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA='engineer'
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
# D6); the position (verb, phase, next action) is kept. Any other workflow is
# refused, unwritten: the lifecycle never takes a single-verb workflow into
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
if [ "$WF_TYPE" = start ]; then
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
    --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
    --clear-next-step true --event resumed "$@" || exit $?
else
  echo "✗ The active workflow on this branch is workflow_type=${WF_TYPE}, not start: /${PERSONA}:start does not take a single-verb workflow into its lifecycle." >&2
  echo "  Active workflow: $ACTIVE" >&2
  echo "  If this request continues it: continue it with its /${PERSONA}:<verb>, or archive it (/${PERSONA}:resume archive), then re-run /${PERSONA}:start." >&2
  echo "  If it is new work: a worktree first, which leaves this branch and its workflow as they are (the worktree block prints the command); switching this checkout's branch (git switch -c <new>) would carry its changes along." >&2
  exit 1
fi
```

The worktree block, for a new request beside an active workflow, takes the
arguments above through an args file, never through the shell:

1. Create a private directory for the file, and note the path it prints:
   `mktemp -d "${TMPDIR:-/tmp}/agentic-args.XXXXXX"`.
2. With your file-writing tool, not the shell, create `args.json` in it
   holding `{"agentic_args": 1, "text": "…"}`, with `text` set to the
   arguments exactly as typed, as a JSON string.

Then run the block with `ARGS_DIR` set to that directory. It prints the
runtime:worktree planner's `git worktree add` command for the request,
from the `--base-branch <ref>` in it when there is one,
or why there is none, and writes nothing; the args file is removed once read.

```bash
ARGS_DIR='<directory from step 1>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
REPO_ROOT="$(git rev-parse --show-toplevel)"
node "$CLAUDE_PLUGIN_ROOT/scripts/discover-runtime.mjs" worktree-plan --repo-root "$REPO_ROOT" \
  --args-file "$ARGS_DIR/args.json" --host "${AGENTIC_HOST:-claude}" --format text
```
<!-- pipeline:end start-resume -->

- `workflow_type == start` → **resume into start**: report the active
  workflow's `verb` / `current_phase` / `next_action` and continue the
  lifecycle from where it stopped (do not re-bootstrap). An owner gate
  Phase 0 reported is put to the user first; once resolved, clear it with
  the phase the lifecycle continues at (§ Phase boundaries).
- `workflow_type != start` (a `verb-chain` workflow, or a legacy one
  without the field) → **typed conflict**: the block stopped without
  writing. The user clears the workflow deliberately — continue it with its
  `/engineer:<verb>`, let it commit (`/engineer:commit`) or archive it
  (`/engineer:resume archive <id>`), or switch branch — then re-runs
  `/engineer:start`.

<!-- pipeline:begin start-initial-verb -->
The initial `verb` is `investigate` (Phase 1a); rotate the `verb` field at
each phase boundary via `state.mjs append --verb <verb>` so SessionStart
re-injection sees the active cognitive activity (SKILL.md § intra-document
execution model).
<!-- pipeline:end start-initial-verb -->

---

## Phase 0d — Entry routing and decision contract

Before Phase 1, present an **Entry routing recommendation** using
`core/skills/_shared/references/entry-routing-contract.md`. This is a
user-facing contract, not a hidden classifier. The recommendation must
name the selected route and the plausible alternatives:

- continue with `/engineer:start` / `$engineer:start` for one coherent
  deliverable on the current branch;
- switch to `/orchestrator:plan` / `$orchestrator:plan` for 2+
  independently completable deliverables, PRs, branches, owners, or
  dependency edges;
- run `/runtime:worktree plan` / `$runtime:worktree` when isolation or
  parallelization is likely because the checkout is dirty, risky,
  long-running, or suitable for parallel branches;
- run `/runtime:doctor`, `/runtime:settings`, or `/runtime:context`
  when the task is runtime readiness, install/update, or handoff;
- use a single `/engineer:<verb>` / `$engineer:<verb>` when the user
  only needs investigate/frame/decide/compose/critique/refine without
  lifecycle state.

Whenever `/engineer:start` asks the user to proceed, abort, approve a
direction, approve a plan, or switch to another route, use this
decision prompt shape: **Options**, **Tradeoffs**, **Risks**,
**Recommendation**, **Confidence**, **Evidence pointers**, the
**Default next command** and the **Session** (`entry-routing-contract.md` § Session advice).

Surface the **ADR-0031 session-level continue-vs-fresh preflight here**, at
Phase 0 before sequencing the lifecycle, per
`core/skills/_shared/references/session-handoff.md`: compute the engineer workflow
projection for the current branch and pass it — or, when no active workflow
exists, the standalone routing — to the runtime seam, so the routing
recommendation above is sized by context-budget risk + archive-gate readiness.
On detached HEAD the Phase 0 guard stops the command before any write
(workflows are anchored to a branch); do not auto-recommend a fresh session.

Before recommending a quick implementation/refinement path, state the
standards and root-cause quality gate: the source of truth or standard,
the invariant or root cause, the required verification evidence, and the
rollback/defer/escalation path. If that gate cannot be met, route back
to `engineer:investigate`, `engineer:decide`, or `orchestrator:plan`
instead of patching symptoms.

When the recommended route is `engineer:decide`, also surface the
**decision size** per ADR-0027 §1.5: `--size=minor` → `compact`
4-axis preset with the `entry-routing-guarantee` hard-gate;
`--size=standard` → `default` 5-axis (backward-compatible);
`--size=major` → `nine-axis` 9-axis preset + auto-enabled
sensitivity. The full sizing taxonomy lives in
`core/skills/_shared/references/entry-routing-contract.md` §"Routing into
`engineer:decide` — decision sizing".

---

## Phase boundaries (Phases 1–6)

<!-- pipeline:begin start-phase-boundary -->
Each phase boundary writes state via `state.mjs append --verb <verb>
--current-phase <phase> --next-action-file <file> --event updated` and
dispatches
the per-phase peer ensemble per
`core/skills/_shared/references/ensemble-protocol.md` (always-max). Every text
a write carries (a phase note, a next action, a summary, an owner's
decision) reaches `state.mjs` and `peer-runner.mjs` as a file, never the
text in a command (ADR-0059, amendment of 2026-10-10). At each phase, make the
phase's private text directory with this block, and note the path it prints:

```bash
# The phase's private text directory, marked so that the step that reads it
# last releases it (ADR-0059 Decisions 9 and 10).
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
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
if grep -q -e "'tmpdir-make'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
  if [ -n "${MAKE_PARENT:-}" ]; then
    MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind op --parent "$MAKE_PARENT")" && MAKE_RC=0 || MAKE_RC=$?
  else
    MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind "$MAKE_KIND")" && MAKE_RC=0 || MAKE_RC=$?
  fi
elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
  MAKE_RC=old
else
  echo "✗ Cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs; no directory was made." >&2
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

With the file-writing tool, write each text of the phase's own writes into
it (the phase note, the next action, the settle's summary, an owner's
decision) and pass the `-file` form of its flag. The phase's dispatch is not
one of them: each dispatch, and each pass of a refine that loops, writes its
`prompt.xml` and `subject.json` in a directory of its own, made as the
ensemble protocol's launch step says, where the runner writes its result.
Each attempt's settle (the first rule below) is its dispatch directory's last
reader, so once that settle has succeeded, release the directory with this
block, a run launched or not; a settle that fails keeps it for the retry. A
phase that dispatches more than one ensemble (an investigate, a frame and a
decide in turn) runs it once per attempt. The refine phase releases none
here: run interactively, its passes settle and release their directories in
`core/skills/_shared/references/bounded-refine.md`, and under an autopilot run
its pass settle releases each earlier pass's directory, so here its last pass
only. Nor does the critique phase that feeds it, run interactively: its
attempt settles and its directories are released in
`core/skills/_shared/references/lifecycle-critique.md` (ADR-0059 Decision 10):

```bash
# The dispatch directory of the ensemble attempt whose settle succeeded.
DISPATCH_TEXT_DIR='<the dispatch directory of the attempt whose settle succeeded>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
case "$DISPATCH_TEXT_DIR" in
  ''|'<'*) echo "✗ DISPATCH_TEXT_DIR is empty or not filled in; nothing was released." >&2; exit 1 ;;
esac
# ADR-0059 Decision 10, item 1 — the attempt's settle succeeded: no block,
# rerun or continuation reads its dispatch directory again.
RELEASE_PATH="$DISPATCH_TEXT_DIR"
# ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
# empty), cleanup only. On standard error the CLI's own line, or one of these
# when its result cannot be read; the block's standard output and exit status
# stay what its own work set, errexit or not.
if [ -n "${RELEASE_PATH:-}" ]; then
  if grep -q -e "'tmpdir-release'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
    RELEASE_REPORT="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
    node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
      || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
  elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
    echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
  else
    echo "agentic-dir release: the result is unknown (cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
  fi
fi
```

Once the phase's last write has succeeded (its settle, its append, and an
owner gate's set or clear), release the phase's text directory with this
block; a write that fails keeps it for the retry:

```bash
TEXT_DIR='<the text directory of the phase>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is empty or not filled in; nothing was released." >&2; exit 1 ;;
esac
# ADR-0059 Decision 10, item 1 — the phase's last write succeeded: no block,
# rerun or continuation reads its text directory again.
RELEASE_PATH="$TEXT_DIR"
# ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
# empty), cleanup only. On standard error the CLI's own line, or one of these
# when its result cannot be read; the block's standard output and exit status
# stay what its own work set, errexit or not.
if [ -n "${RELEASE_PATH:-}" ]; then
  if grep -q -e "'tmpdir-release'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
    RELEASE_REPORT="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
    node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
      || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
  elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
    echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
  else
    echo "agentic-dir release: the result is unknown (cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
  fi
fi
```

Inside the lifecycle each verb runs in place, so three rules hold at every
phase (ADR-0066 PC2b):

- **Each ensemble attempt is settled.** After its synthesis note, settle the
  phase's attempt from its run ledger with `peer-runner.mjs settle --phase
  <verb> --run-id <that attempt's run id>` (empty when no run launched) and
  its `--summary-file`, before
  the next phase. A repeated phase dispatches under a new run id. The
  critique phase that feeds the refine phase, run interactively, settles its
  attempt in `core/skills/_shared/references/lifecycle-critique.md`, after its
  review ledger's close and the reconcile bound to it, and before its phase
  note: not here. The refine
  phase settles nothing here. Run interactively it is a bounded, recorded
  refine run (ADR-0073): every pass, the last included, settles in
  `core/skills/_shared/references/bounded-refine.md` (its mode `lifecycle`),
  which also confirms each pass's batch once and records the run's end. Under
  an autopilot run the refine skill's pass settle (the **Each pass settles its
  own run** step) settles each earlier pass, launched or not, as the loop goes
  back, and the refine phase settles here the last pass's attempt only.
  Settling a pass twice would record a pass that launched no run twice, under
  two attempt keys. When no run launched for a phase whose
  ensemble is a review, the empty-id settle also names that review, by the
  type the phase's dispatch would have used (compose's `plan-verify`, or
  `review` where the compose skill picks the Review point type for code;
  critique's `review` or `adversarial-scan`; refine's `refine-verify`), and
  why it never ran: `--ensemble-type <that
  type> --no-run-reason <peer-unavailable|local-only|privacy-gate|owner-skip>
  --attempt-key <the phase's text directory>`, so the workflow records the
  review's attempt with its outcome (`unavailable` or `skipped`) and a rerun
  of that settle records it once (C163 A1a). A dispatch that launched takes
  `--subject-file <file>` (`{"shown": [...], "covered": [...]}`, the paths its
  prompt shows, and those at the content the tree holds now), and so does an
  empty-id settle for what the local reviewers read (ADR-0069 Decision 1). A `peer-runner.mjs` that does not name
  `--no-run-reason` in its usage predates the record: settle without those
  flags then.
- **No phase closes the workflow.** A verb's own terminal write
  (`finish-verb`) never runs inside the lifecycle; the lifecycle's last step
  below makes its one terminal write.
- **An owner gate pauses the lifecycle.** In the refine phase run
  interactively, a recurring finding and the cap are the refine run's own
  gates: the bounded refine reference's judgment sets them and its Owner
  decision step answers them (`refine-cap --action recurring|clear`), and the
  two commands below refuse a recurring finding inside an open run. When any
  other phase meets one (a decide CONFLICT, a recurring finding outside a
  refine run, a request that belongs elsewhere), record it
  after the phase note with `state.mjs awaiting-owner-set --gate <gate>
  --anchor <anchor>`, a write that leaves the workflow open, and pause. Once
  the owner decides, clear it with `state.mjs awaiting-owner-clear --gate
  <gate> --resolution-file <the owner's decision> --next-step-kind verb
  --next-step-verb <the next phase's verb> --next-step-confidence HIGH
  --next-action-file <the next phase's action>`, and continue at that phase
  (never for `refine-cap`, which both commands refuse: only refine's own
  writer, in the release that adds it, records it and, in its Owner decision
  step run in the lifecycle's refine phase, clears it). The
  verb's own resolving step (decide's Owner selection, refine's Owner
  decision), run inside the lifecycle, clears the gate and stops instead of
  making the verb's terminal write; resume the lifecycle from it. A
  synthesis verdict of `conflict` in decide, critique or investigate is such a
  gate (ADR-0067 Decision 8): once the settle has recorded it, write the
  contested items with the file tool to a new file, never into a command (they
  come from the peers' positions), and pass that file to
  `state.mjs consensus-task --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" --run-id <that run id> --text-file <that file>`,
  which prints the bounded consensus round to propose to the owner; then set
  `decide-conflict` (decide) or `peer-conflict` (critique, investigate) with
  `--anchor ensemble-synthesis --run-id <that run id>`.
<!-- pipeline:end start-phase-boundary -->

---

## Phase 1 — Brainstorm composite (investigate → frame → decide)

Composite of three verbs per ADR-0020 §Sub-decision 2; rotate the
workflow's `verb` field at each sub-phase entry so SessionStart
re-injection sees the active cognitive activity (intra-document
execution, no recursive slash dispatch):

```bash
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA='engineer'
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch; nothing was written." >&2; exit 1; }
# Sub-phase 1a — Investigate (option generation)
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --verb investigate \
  --current-phase phase-1-brainstorm-investigate \
  --next-action "Generate option candidates and gather supporting evidence" \
  --event updated || exit $?

# Sub-phase 1b — Frame (5-perspective model)
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --verb frame \
  --current-phase phase-1-brainstorm-frame \
  --next-action "Frame options across 5 perspectives" \
  --event updated || exit $?

# Sub-phase 1c — Decide (recommend + user approval)
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --verb decide \
  --current-phase phase-1-brainstorm-decide \
  --next-action "Recommend direction and obtain user approval" \
  --event updated || exit $?
```

Once the decide sub-phase has converged, record its result and ask the owner
for the direction (ADR-0074 Decision 3, item 2; ADR-0020 §Sub-decision 2 as
amended 2026-12-08), whether interactive continuation is on or not:

1. Record the decide result as the note the approval is bound to:

<!-- pipeline:begin start-decide-note -->
The decide result reaches `state.mjs` as a file you write with your file-writing
tool, never in the block: in shell source a quote, `$` or backtick of it
would be read as code (ADR-0059, amendment of 2026-10-10). Before the block:

1. Create a private directory for it, and note the path it prints:

```bash
# A private text directory, marked so that the step that reads it last
# releases it (ADR-0059 Decisions 9 and 10).
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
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
if grep -q -e "'tmpdir-make'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
  if [ -n "${MAKE_PARENT:-}" ]; then
    MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind op --parent "$MAKE_PARENT")" && MAKE_RC=0 || MAKE_RC=$?
  else
    MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind "$MAKE_KIND")" && MAKE_RC=0 || MAKE_RC=$?
  fi
elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
  MAKE_RC=old
else
  echo "✗ Cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs; no directory was made." >&2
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

2. With your file-writing tool, not the shell, create `note.md` in that
   directory holding the decide result: the recommended direction and its
   rationale, the alternatives weighed, and the outline of the plan it leads
   to, as you will show it to the owner. End it with one newline. Write no
   line beginning `### Phase ` in it: such a line ends the note.

Then run the block with `TEXT_DIR` set to that directory; a note left
unwritten stops it before the write. The block releases the directory once
its write succeeded; a block that stops keeps it for its rerun.

```bash
TEXT_DIR='<directory from step 1>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
PERSONA='engineer'
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch; nothing was written." >&2; exit 1; }
# The note the agent wrote with its file tool: state.mjs reads it itself.
grep -q '[^[:space:]]' "$TEXT_DIR/note.md" 2>/dev/null || { echo "✗ note.md in TEXT_DIR ($TEXT_DIR) is missing or blank; write it with the file tool first. Nothing was written." >&2; exit 1; }
# ADR-0074 Decision 3, item 2 — the note the direction approval is bound to, under
# its fixed label.
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --current-phase phase-1-brainstorm-decide \
  --phase-label "Phase 1: Decide (synthesized)" --phase-note-file "$TEXT_DIR/note.md" \
  --event updated || exit $?
# ADR-0059 Decision 10, item 1 — the note is written: no block, rerun or
# continuation reads the directory again.
RELEASE_PATH="$TEXT_DIR"
# ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
# empty), cleanup only. On standard error the CLI's own line, or one of these
# when its result cannot be read; the block's standard output and exit status
# stay what its own work set, errexit or not.
if [ -n "${RELEASE_PATH:-}" ]; then
  if grep -q -e "'tmpdir-release'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
    RELEASE_REPORT="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
    node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
      || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
  elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
    echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
  else
    echo "agentic-dir release: the result is unknown (cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
  fi
fi
```
<!-- pipeline:end start-decide-note -->

2. Show the owner the direction together with the outline of the plan it
   leads to, ask one question, and record the answer: follow "Record the
   owner's approval" in
   `core/skills/_shared/references/direction-approval.md`. One answer
   approves both. The note's blocks above and the approval each make a
   directory of their own: never give one the other's. When the owner asks
   for another direction, converge again, record the new decide note (the
   blocks above, from a fresh directory) and ask again. After a
   `decide-conflict` gate, the owner's selection is the one answer: record
   the decide note with the selected direction, then the approval, before
   Phase 2.

**Do not proceed to Phase 2 until the user approves a direction.**

---

## Phase 2 — Explore codebase (investigate --profile=analysis)

```bash
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA='engineer'
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch; nothing was written." >&2; exit 1; }
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --verb investigate --profile analysis \
  --current-phase phase-2-explore \
  --next-action "Map current codebase state and integration points" \
  --event updated || exit $?
```

---

## Phase 3 — Plan-verify (compose --profile=plan + critique)

```bash
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA='engineer'
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch; nothing was written." >&2; exit 1; }
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --verb compose --profile plan \
  --current-phase phase-3-plan \
  --next-action "Produce plan artifact" \
  --event updated || exit $?

node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --verb critique \
  --current-phase phase-3-verify \
  --next-action "Verify plan completeness and feasibility" \
  --event updated || exit $?
```

Surface the **multi-deliverable detection prompt** if the plan
groups into 2+ deliverables (ADR-0020 §Sub-decision 6); user chooses
abort vs single-pass continuation.

Once the plan-verify has settled and you have taken in its findings, record
the plan and judge it against the approved direction (ADR-0074 Decision 3,
item 2), whether interactive continuation is on or not:

1. Record the final plan as the note the mark is bound to:

<!-- pipeline:begin start-plan-note -->
The final plan reaches `state.mjs` as a file you write with your file-writing
tool, never in the block: in shell source a quote, `$` or backtick of it
would be read as code (ADR-0059, amendment of 2026-10-10). Before the block:

1. Create a private directory for it, and note the path it prints:

```bash
# A private text directory, marked so that the step that reads it last
# releases it (ADR-0059 Decisions 9 and 10).
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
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
if grep -q -e "'tmpdir-make'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
  if [ -n "${MAKE_PARENT:-}" ]; then
    MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind op --parent "$MAKE_PARENT")" && MAKE_RC=0 || MAKE_RC=$?
  else
    MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind "$MAKE_KIND")" && MAKE_RC=0 || MAKE_RC=$?
  fi
elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
  MAKE_RC=old
else
  echo "✗ Cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs; no directory was made." >&2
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

2. With your file-writing tool, not the shell, create `note.md` in that
   directory holding the plan as it stands after the plan-verify settle and
   the findings you took in: the deliverable, the tasks, and how each is
   checked. End it with one newline. Write no line beginning `### Phase ` in
   it: such a line ends the note.

Then run the block with `TEXT_DIR` set to that directory; a note left
unwritten stops it before the write. The block releases the directory once
its write succeeded; a block that stops keeps it for its rerun.

```bash
TEXT_DIR='<directory from step 1>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
PERSONA='engineer'
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch; nothing was written." >&2; exit 1; }
# The note the agent wrote with its file tool: state.mjs reads it itself.
grep -q '[^[:space:]]' "$TEXT_DIR/note.md" 2>/dev/null || { echo "✗ note.md in TEXT_DIR ($TEXT_DIR) is missing or blank; write it with the file tool first. Nothing was written." >&2; exit 1; }
# ADR-0074 Decision 3, item 2 — the note the plan's mark is bound to, under
# its fixed label.
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --current-phase phase-3-verify \
  --phase-label "Phase 3: Plan (synthesized)" --phase-note-file "$TEXT_DIR/note.md" \
  --event updated || exit $?
# ADR-0059 Decision 10, item 1 — the note is written: no block, rerun or
# continuation reads the directory again.
RELEASE_PATH="$TEXT_DIR"
# ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
# empty), cleanup only. On standard error the CLI's own line, or one of these
# when its result cannot be read; the block's standard output and exit status
# stay what its own work set, errexit or not.
if [ -n "${RELEASE_PATH:-}" ]; then
  if grep -q -e "'tmpdir-release'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
    RELEASE_REPORT="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
    node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
      || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
  elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
    echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
  else
    echo "agentic-dir release: the result is unknown (cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
  fi
fi
```
<!-- pipeline:end start-plan-note -->

2. Record the plan's mark: follow "Record the plan's mark" in
   `core/skills/_shared/references/direction-approval.md`. A plan that
   groups into 2+ deliverables records no mark (`NONE`).

**Do not proceed to Phase 4 until the user approves the plan.** The mark
does not lift this stop today; under interactive continuation, once its
check ships, a `HIGH` mark for the latest plan against the current
approval, with the plan-verify after it passed or with concerns, lets the
plan approval pass without another question.

---

## Phase 4 — Implement (compose --profile=code)

```bash
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA='engineer'
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch; nothing was written." >&2; exit 1; }
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --verb compose --profile code \
  --current-phase phase-4-implement \
  --next-action "RED-GREEN-REFACTOR loop per planned task" \
  --event updated || exit $?
```

---

## Phase 5 — Review (critique --profile=parallel-review)

```bash
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA='engineer'
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch; nothing was written." >&2; exit 1; }
# ADR-0073 Decision 6 (amendment of 2026-12-20) — one critique-run marker per
# critique: the entry is written only where the lifecycle critique's stage
# takes one (enter, or closed for a critique the owner asked for again), and
# where nothing here applies (a workflow that is no lifecycle, an autopilot
# run). A critique of this phase in progress goes on in the lifecycle critique
# reference; a stage that takes no entry, or a stage that cannot be read,
# stops the block. A state.mjs without the read writes as before.
if grep -q -e "'lifecycle-critique-status'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
  CRITIQUE_STATUS="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" lifecycle-critique-status \
    --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}")" || exit $?
  CRITIQUE_STAGE="$(printf '%s' "$CRITIQUE_STATUS" | node -e 'let s;try{s=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}process.stdout.write(String(s.stage))')" \
    || { echo "✗ The lifecycle's critique stage cannot be read; nothing was written." >&2; exit 1; }
  case "$CRITIQUE_STAGE" in
    enter|closed|not-lifecycle|autopilot) ;;
    scope|review|reconcile)
      echo "→ The critique of this phase is in progress (stage $CRITIQUE_STAGE): nothing was written. Go on from the position block of core/skills/_shared/references/lifecycle-critique.md." >&2
      exit 0 ;;
    *)
      echo "✗ The critique phase takes no entry at stage $CRITIQUE_STAGE (the position block of core/skills/_shared/references/lifecycle-critique.md says what comes next); nothing was written." >&2
      exit 1 ;;
  esac
fi
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --verb critique --profile parallel-review \
  --current-phase phase-5-review \
  --next-action "Multi-perspective code review + Codex working-tree review" \
  --event updated || exit $?
```

<!-- pipeline:begin start-critique-phase -->
**The critique phase is recorded in the review ledger (ADR-0073 Decision 6).**
Run interactively, on either host, the critique phase that feeds the refine
phase follows `${CLAUDE_PLUGIN_ROOT}/core/skills/_shared/references/lifecycle-critique.md` from its position block, which prints the
stage the next step is for. Its entry notes the critique run's one marker;
`critique-scope` then opens the review ledger's generation for a document in
the checkout (with the default profile's scope, whatever profile the
reviewers use), every reviewer, local and peer, gets the deliverable's Known
limits list, and `critique-close` records the synthesis. One finishing block
reconciles the document's Known limits section bound to that close, settles
the phase's review attempt and writes the phase's note, which names no verb,
so the critique notes no second marker. A close that refuses records nothing,
and the lifecycle does not go on; a reconcile that fails stops it until a
rerun, against the same ledger and generation, succeeds. A `conflict` verdict
then ends on its gate before anything else; otherwise the refine phase reads
the ledger's carry. This phase's attempt settles there, never at the phase's
boundary. A lifecycle that comes back to the critique (a follow-up hold or an
owner's decision left to it, or a resume) goes on through the same position
block, which tells a critique in progress from a new one. A deliverable that
is no document in the checkout records nothing (`recorded: false`), and its
critique runs as it always has.
Under an autopilot run none of this applies: the critique phase runs as
before, and settles at this phase's boundary.
<!-- pipeline:end start-critique-phase -->

---

## Phase 6 — Resolve (refine)

```bash
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA='engineer'
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch; nothing was written." >&2; exit 1; }
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --verb refine \
  --current-phase phase-6-resolve \
  --next-action "Address findings; converge or escalate same-finding recurrence" \
  --event updated || exit $?
```

<!-- pipeline:begin start-refine-phase -->
**The refine phase is bounded and recorded (ADR-0073).** Run interactively,
the refine phase is one refine run: two passes, plus one final pass only the
owner grants, counted on the workflow so that a resume counts nothing twice.
Once the phase's own write has made the workflow a refine (where this text
gives no block for it, the reference's § Enter the refine phase), follow
`${CLAUDE_PLUGIN_ROOT}/core/skills/_shared/references/bounded-refine.md` from its position block, which prints `MODE=lifecycle`.
It starts or resumes the run (reading the review ledger's carry when the
critique phase left a ledger), keeps refine Step 1's confirmation of which
findings to address, and applies each pass's revisions as one batch the owner
confirms once, after applying and before its refine-verify, in place of the
confirmation of each change; a re-critique-only pass has no batch. It settles
every pass, the last included, judges each against the budget and the
recurring-finding gate, sets the `refine-cap` gate when the run cannot
complete, and records the run's end (§ Finalize in a lifecycle). No pass
settles at this phase's boundary.

The lifecycle then goes on from the record. A run that completed is the
phase's convergence, and the lifecycle goes on to its next step. A run stopped
at a gate pauses the lifecycle for the owner's decision, which the reference's
Owner decision step records; a run routed at the cap gate goes on at the phase
the route moved the workflow to.
Under an autopilot run none of this applies: the refine phase keeps its own
bound (ADR-0063 § Critique convergence), settles each earlier pass with the
refine skill's pass settle and the last at this phase's boundary.
<!-- pipeline:end start-refine-phase -->

---

## Phase 7 — Commit (ADR-0028 §Layer-3)

<!-- pipeline:begin start-commit -->
The lifecycle's one terminal write is the Phase 7 commit driver,
`phase7-commit.mjs` (ADR-0028 §Layer-3): it computes the staging set from
`commit_manifest` ∩ `git_changes`, splits it per release-please package
(ADR-0016, P8), commits with the subject(s) the user confirmed, runs the
post-commit gates (P11 pending ensemble, no active children, clean after
commit, the P10 parent writeback), and writes `set-terminal` last (P5). No
`finish-verb` runs here.

Phase 7 never commits on its own (P6). It takes two steps, each its own
block: plan mode reads the workflow and git and suggests subjects; present
them to the user with [a]ccept / [e]dit / [c]ancel, and when the plan says
`ask_user` also confirm the staging set and its extras. The user picks one
of: the intersection only (the default, no extra flag); specific extras
opted back in (`--include-extra <path>` for each, PR4 A4); or the whole
working tree (`--accept-current-tree`, all or nothing). Then execute mode
commits with the subject(s) the user confirmed.

When a commit of the plan has a `subject_rule` (the repository's
release-please configuration names packages), the subject it takes has one
of the rule's `allowed_types` and, for a package commit, one of its `scopes`;
check a subject the user edited against it before execute, and say which
part does not fit (ADR-0028 §P6, note of 2026-11-04). Execute warns on a
subject that does not fit, commits it as given, and prints the corrected
subject: pass the warning and the corrected subject to the user, who can
amend the commit or retitle the pull request with it.

When the plan's `review_binding.hold` is set, the change does not compare with
its reviews: show that line, and when `review_binding.state` is `different`,
go back to the critique phase unless the owner accepts it (`state.mjs
review-binding-accept`): execute refuses it (ADR-0069 Decision 3).

When the plan's `refine_hold` is set (the plan exits 12), execute refuses a
new commit (ADR-0073 Decision 3, exit (c)); a recovery and a close are never
held. Show the user its `message` and stop. The way on depends on its
`reason`:

- `incomplete`: the last refine run ended incomplete. A new critique
  followed by a refine run that completes, or the owner's own decision to
  commit anyway, `state.mjs refine-commit-allow --workflow-path <workflow>
  --run-id <run> --note-file <the owner's reason>`, which binds to that run,
  only the owner runs, and is refused under an autopilot run.
- `pass-open`: a refine run has a pass open (its edits not yet reviewed, or
  its batch pending). Settle that pass with its re-critique, or roll its
  batch back, in a refine; no decision of the owner's lifts it. When
  its `incomplete` is set, a run before it ended incomplete too: that hold
  stays once the pass is settled, and its way on is `incomplete`'s, for the
  run it names.
- `unreadable` (`state` `unknown`): a record the hold reads cannot be read.
  Repair it, or upgrade the plugin to the release that wrote it; no decision
  of the owner's lifts it.
- `limits-unreadable` (`state` `limits-unknown`): the code limits record
  cannot be read, so the commit would drop its known limits. Repair it, or
  upgrade the plugin; no decision of the owner's lifts it.

Whatever the `reason`, a `limits` other than `ok` or `absent` (the code
limits record cannot be read) holds the commit as well: the way on for the
reason leaves that standing, and its `message` names both.

When the plan's `review_hold` is set, a review outcome holds this commit back:
show the user that line before asking anything. It names the attempt and the
ways on, and execute warns only as it commits, so this is where the user
decides (ADR-0028, note of 2026-11-07).

```bash
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
# A shell variable does not outlive a Bash call: unless ACTIVE is set, the
# workflow is the one find-active names on this branch.
if [ -z "${ACTIVE:-}" ]; then
  ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
fi
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; Phase 7 has nothing to commit." >&2; exit 1; }
# Step 1 — plan mode: read the workflow and git, suggest subjects. It commits
# and stages nothing; its review comparison may fetch the landing branch and
# add unreachable objects.
node "$CLAUDE_PLUGIN_ROOT/scripts/phase7-commit.mjs" \
  --mode plan \
  --workflow-path "$ACTIVE" \
  --repo-root "$REPO_ROOT" \
  --host "${AGENTIC_HOST:-claude}" || exit $?
```

The subject the user confirmed reaches the driver as a file, never in the
block: in shell source a quote, `$` or backtick of it would be read as code
(ADR-0059, amendment of 2026-10-10). Before the execute block:

1. Create a private directory for it, and note the path it prints:

   ```bash
   # Step 1: a private text directory, marked so that the step that reads it
   # last releases it (ADR-0059 Decisions 9 and 10).
   ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
   CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
   [ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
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
   if grep -q -e "'tmpdir-make'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
     if [ -n "${MAKE_PARENT:-}" ]; then
       MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind op --parent "$MAKE_PARENT")" && MAKE_RC=0 || MAKE_RC=$?
     else
       MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind "$MAKE_KIND")" && MAKE_RC=0 || MAKE_RC=$?
     fi
   elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
     MAKE_RC=old
   else
     echo "✗ Cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs; no directory was made." >&2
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

2. With your file-writing tool, not the shell, create `subject.txt` in that
   directory holding the subject, one line ending with one newline.

Then run the block with `TEXT_DIR` set to that directory. When the user
accepted the suggested subject as it stands, pass `--suggested-subjects`
instead of `--subject-file`, and no file is needed. When the plan splits the
commit across packages (`shouldSplit`), write one file per package
(`subject-1.txt`, `subject-2.txt`, …) and pass one
`--subject-pkg-file '<package path>'="$TEXT_DIR/subject-<n>.txt"` per package
instead of `--subject-file`, or `--suggested-subjects` for every suggestion;
the body (P1, with the P9 trailer allowlist) is shared by every per-package
commit. Add each extra the user opted in with `--include-extra
<path>`, or `--accept-current-tree` for the whole tree; when the bootstrap
accepted the current tree (`ACCEPT_CURRENT_TREE=1`), pass it again here, so
the driver stages all of `git_changes` rather than the intersection. Once the
driver succeeds the block releases the directory (ADR-0059 Decision 10); a
failure keeps it, and the resumed Phase 7 reads the subject again.

ARCHIVE TIMING — decide before running execute mode. The driver writes
`set-terminal` as its last step, and on Claude the Stop hook fires at every
turn end, so the archive gates are evaluated at the end of this turn, not at
session close. If the workflow must stay open past this turn, do not run
execute mode yet: clearing the marker afterwards works only before that Stop
fires and needs set-terminal's full flag set (`--workflow-path`, `--host`,
`--terminal-phase`). Full contract:
`core/skills/_shared/references/session-handoff.md` § Archive timing.

```bash
TEXT_DIR='<directory from step 1>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
# A shell variable does not outlive a Bash call: unless ACTIVE is set, the
# workflow is the one find-active names on this branch.
if [ -z "${ACTIVE:-}" ]; then
  ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
fi
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; Phase 7 has nothing to commit." >&2; exit 1; }
# Step 2 — execute mode: commit with the approved subject, which the driver
# reads from the file the agent wrote with its file tool before it writes
# anything, run the gates, then set-terminal. A failure leaves the workflow
# open (no terminal marker); the driver names the recovery on stderr: refine,
# then run this start command again, which resumes at Phase 7.
node "$CLAUDE_PLUGIN_ROOT/scripts/phase7-commit.mjs" \
  --mode execute \
  --workflow-path "$ACTIVE" \
  --repo-root "$REPO_ROOT" \
  --host "${AGENTIC_HOST:-claude}" \
  --subject-file "$TEXT_DIR/subject.txt" \
  --confirm-non-interactive || exit $?
# On success the driver already ran the P10 parent writeback synchronously
# (for a macro subtask: a note on the macro, not its completion, which
# /orchestrator:done records after the merge, ADR-0062) and then wrote
# set-terminal; the Stop hook evaluates the archive gates (ADR-0017
# §sub-decision 5) and only retries the writeback idempotently, or backstops a
# driver that died between the two writes.
# ADR-0059 Decision 10, item 1 — the commit landed: no block, rerun or
# continuation reads the subject again.
RELEASE_PATH="$TEXT_DIR"
# ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
# empty), cleanup only. On standard error the CLI's own line, or one of these
# when its result cannot be read; the block's standard output and exit status
# stay what its own work set, errexit or not.
if [ -n "${RELEASE_PATH:-}" ]; then
  if grep -q -e "'tmpdir-release'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
    RELEASE_REPORT="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
    node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
      || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
  elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
    echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
  else
    echo "agentic-dir release: the result is unknown (cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
  fi
fi
```

The runtime completion footer is **code-emitted** on this terminal path
(ADR-0039): `set-terminal` fires the ADR-0031 session-handoff sidecar, which
shells out to the runtime `footer.mjs` and prints the rendered footer —
context state, completion state + state-derived next action, workflow
id/path, artifact pointers, recommended next work, and the continue-vs-fresh
session handoff — on the commit command's **stderr**. Do **not** hand-compose
a second footer; surface the emitted one. It is advisory, pointer-only and
fail-closed (a missing or too-old runtime emits nothing, and the SessionStart
backstop still re-surfaces the handoff); it never mutates host session
context. On a detached HEAD the branch-based preflight reports "no active
branch context" and never recommends a fresh session (ADR-0018 §sub-2); the
path-targeted terminal sidecar renders the footer as on a branch, its
continue-vs-fresh advice included. Wiring details:
`core/skills/_shared/references/session-handoff.md`.

After the footer, state the step that follows, the owner's landing (the push
and the pull request; for a macro subtask, `/orchestrator:done <subtask>` once
it has merged), with its `session` field (`entry-routing-contract.md`
§ Session advice). Phase 7's confirmation before the commit is a stop that
prints no footer: its decision prompt carries the field too (`same`, the owner
is deciding now).
<!-- pipeline:end start-commit -->

When the deliverable boundary is reached, include PR handling readiness
fields in the footer. Ask the user what to do with PR handling only when
the helper returns `pr_handling.recommendation == "ask-user"`; `defer`
means evidence is incomplete, and `block` means a readiness criterion
failed.

---

## Notes

- ADR-0020 §Sub-decision 1 — `/engineer:start` is a **command**, not a
  7th canonical verb; the six-verb enum (`VALID_VERBS` in `state.mjs`)
  is unchanged.
- ADR-0021 — The canonical lifecycle runbook lives in
  `core/skills/start/SKILL.md` (macro-skill category per ADR-0010 §3
  cascade). This command file owns the Claude-host bootstrap (Phase 0)
  and the state.mjs writes at each phase boundary. The Codex-side
  parity is `$engineer:start` (same SKILL.md content).
- ADR-0018 §sub-2 — branch=workflow invariant; one workflow per branch.
- ADR-0019 — `/engineer:start` is engineer-internal verb sequencing
  and does NOT transit cross-plugin boundaries; `parent_workflow` is
  unset for direct `/engineer:start` invocation.
- ADR-0017 §sub-decision-5 — Stop hook auto-archive gates evaluate
  `terminal_marker`, terminal phase, HEAD movement, and no-active-children
  transparently. `workflow_type` is read transparently and does NOT
  affect gate logic.
- ADR-0066 — Phase 0's blocks, the phase-boundary rules and Phase 7 are
  generated from `persona-pipeline/` (the `start-*` regions, shared with
  founder and designer; the redundancy probe and Phase 7 follow the
  `commit_surface` capability). The phase list, its state writes and the
  entry routing stay authored here.
