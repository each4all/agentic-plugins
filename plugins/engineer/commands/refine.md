---
description: Apply feedback, repair defects, iterate after critique — engineer's refinement verb
argument-hint: (fix description, finding reference, or critique scope)
---

# Engineer · Refine

$ARGUMENTS

Maintain one progress entry per phase and advance its status as you go — use the host's task-tracking tools when the session exposes them, and keep an inline checklist when it does not. The peer ensemble
runs automatically per
`core/skills/_shared/references/ensemble-protocol.md` (Refine-verify point
type) — never ask the user whether to invoke the peer. When the
companions plugin or peer CLI is unavailable, the ensemble degrades
silently to local-only.

<!-- pipeline:begin plugin-root -->
Plugin root: each shell block below opens by setting `$CLAUDE_PLUGIN_ROOT` —
from `AGENTIC_ENGINEER_ROOT` when that is set, else from the plugin path
Claude Code writes into this command when it loads it, else from the newest
version in the plugin cache. Keep those opening lines when you run a block: a
shell variable does not outlive a Bash call.
<!-- pipeline:end plugin-root -->

Core principle: do not modify code until the root cause is confirmed.
When refining a bug fix, the upstream contract is investigate
(root-cause profile) → decide (if 2+ fix approaches) → refine.
Skipping investigate paper-fixes symptoms.

---

## Phase 0 — Workflow continuity (per ADR-0011 §5)

<!-- pipeline:begin refine-phase-0 -->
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
<!-- pipeline:end refine-phase-0 -->

Empty `$ACTIVE` → bootstrap a new workflow with verb=refine:

<!-- pipeline:begin refine-bootstrap -->
A step entered as a continued one (a `CONTINUE_DIR` the last step's block
printed) never bootstraps: its claim and basis are on the workflow the check
read, which this branch no longer has active (the checkout moved, or the
workflow was archived since). End its claim first, stopped: `state.mjs
continue-step --op release --continue-dir <that directory> --repo-root <the
checkout> --host <this host> --outcome stopped`. Then stop, report that, and
leave the next command to the owner, who types it with `CONTINUE_DIR` empty.

The request reaches `state.mjs` as a file, never in the block: in shell
source a quote, `$`, backtick or line break of it would be read as code
(ADR-0059, amendment of 2026-10-10). Before the block:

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

2. With your file-writing tool, not the shell, create `request.txt` in that
   directory holding a one-line scrubbed user request, ending with one newline.

Then run the block with `TEXT_DIR` set to that directory; a request file left
unwritten stops it before any write, and the directory is kept for the rerun.
Once `create` has recorded the request, the block releases the directory. When
`AGENTIC_TOPIC` is set (a dispatched run), the block writes it to a directory
of its own, records that instead and releases it on each of its exits; steps
1–2 are not needed, and the block releases no directory its `TEXT_DIR` names.

The block prints `OP_DIR=<path>`, this command's operation directory: when
the workflow is a macro's child, its write opens the command's persona
operation there (ADR-0068 Decision 2, item 7). Keep the path for the finalize
block's `OP_DIR`, which releases it after the operation's last write.

```bash
TEXT_DIR='<directory from step 1>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
VERB='refine'
# A fresh shell: nothing is carried from the Phase 0 block.
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
GIT_BRANCH="$(git branch --show-current)"
GIT_HEAD="$(git rev-parse HEAD)"
STATUS_DIGEST="$(git status --porcelain=v1 -z --untracked-files=normal | shasum -a 256 | cut -d' ' -f1)"
# The parent linkage /orchestrator:next exports when it dispatches this
# command (ADR-0019 §3): both ids, or neither for a direct invocation. The
# macro's path and the dispatch selection (ADR-0067 Decisions 3 and 4) are
# valid only with both ids; an older orchestrator sets neither of the two.
PARENT_ARGS=()
if [ -n "${AGENTIC_PARENT_WORKFLOW:-}" ] || [ -n "${AGENTIC_ORIGINATING_SUBTASK:-}" ]; then
  if [ -z "${AGENTIC_PARENT_WORKFLOW:-}" ] || [ -z "${AGENTIC_ORIGINATING_SUBTASK:-}" ]; then
    echo "✗ AGENTIC_PARENT_WORKFLOW and AGENTIC_ORIGINATING_SUBTASK must be set together (ADR-0019 §3 immutable parent-child linkage). This usually indicates a dispatcher bug — /orchestrator:next must export both env vars or neither. If you set them manually, set both or neither." >&2
    exit 1
  fi
  PARENT_ARGS=(--parent-workflow "$AGENTIC_PARENT_WORKFLOW" --originating-subtask "$AGENTIC_ORIGINATING_SUBTASK")
  if [ -n "${AGENTIC_PARENT_WORKFLOW_PATH:-}" ]; then
    PARENT_ARGS+=(--parent-workflow-path "$AGENTIC_PARENT_WORKFLOW_PATH")
  fi
  if [ -n "${AGENTIC_DISPATCH_SELECTION:-}" ]; then
    PARENT_ARGS+=(--dispatch-selection "$AGENTIC_DISPATCH_SELECTION")
  fi
elif [ -n "${AGENTIC_PARENT_WORKFLOW_PATH:-}" ]; then
  echo "✗ AGENTIC_PARENT_WORKFLOW_PATH is set without AGENTIC_PARENT_WORKFLOW and AGENTIC_ORIGINATING_SUBTASK (ADR-0067 Decision 3: the macro path is valid only with both ids). This usually indicates a dispatcher bug, or a variable left over from another session; unset it, or set all three." >&2
  exit 1
elif [ -n "${AGENTIC_DISPATCH_SELECTION:-}" ]; then
  echo "✗ AGENTIC_DISPATCH_SELECTION is set without AGENTIC_PARENT_WORKFLOW and AGENTIC_ORIGINATING_SUBTASK (ADR-0067 Decision 4, item 5: the dispatch selection is valid only with both ids). This usually indicates a dispatcher bug, or a variable left over from another session; unset it, or set all three." >&2
  exit 1
fi
# The directories this block makes for itself (ADR-0059 Decision 10, item
# 1), released on each of its exits from the variables their makes printed
# to: the topic directory always, and, when the block fails, the operation
# directory, which every run makes afresh.
TOPIC_DIR=''
unset OP_DIR
release_own() {
  OWN_RC=$?
  RELEASE_PATH="$TOPIC_DIR"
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
  if [ "$OWN_RC" -ne 0 ]; then
    RELEASE_PATH="$OP_DIR"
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
  fi
  return "$OWN_RC"
}
trap release_own EXIT
# The request, as a file (ADR-0059, amendment of 2026-10-10): the one the
# agent wrote, or the AGENTIC_TOPIC a dispatcher exports, written here to a
# private directory of its own.
REQUEST_FILE="$TEXT_DIR/request.txt"
if [ -n "${AGENTIC_TOPIC:-}" ]; then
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
  TOPIC_DIR="$MADE_DIR"
  REQUEST_FILE="$TOPIC_DIR/topic.txt"
  printf '%s\n' "$AGENTIC_TOPIC" > "$REQUEST_FILE" || exit 1
fi
grep -q '[^[:space:]]' "$REQUEST_FILE" 2>/dev/null || { echo "✗ request.txt in TEXT_DIR ($TEXT_DIR) is missing or blank; write it with the file tool first. Nothing was written." >&2; exit 1; }
# ADR-0068 Decision 2, item 7 — this command's operation directory.
MAKE_KIND='op'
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
OP_DIR="$MADE_DIR"
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" create \
  --repo-root "$REPO_ROOT" \
  --verb 'refine' --host "${AGENTIC_HOST:-claude}" --persona 'engineer' \
  --git-baseline-branch "$GIT_BRANCH" --git-baseline-head "$GIT_HEAD" \
  --status-digest "$STATUS_DIGEST" \
  --original-request-file "$REQUEST_FILE" \
  --current-phase phase-0-bootstrap \
  --next-action "Run ${VERB} skill" \
  --operation-dir "$OP_DIR" \
  "${PARENT_ARGS[@]}")" || exit $?
echo "OP_DIR=$OP_DIR"
# ADR-0059 Decision 10, item 1 — the request is recorded, so the directory
# the agent wrote it in has no reader left; a dispatched run read none.
if [ -z "$TOPIC_DIR" ]; then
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
fi
```
<!-- pipeline:end refine-bootstrap -->

**The refine's mode (ADR-0073).** Run the position block of
`core/skills/_shared/references/bounded-refine.md` (`HOST` `claude`): with an
active workflow, before the resume write below, which clears the next step it
reads; with none, right after the bootstrap. At a pending gate, a hold or a run that
ended incomplete with no critique since, skip that resume write until the owner has answered (`OP_DIR`
stays empty until then). When it prints `MODE=recorded` (a
standalone refine, run interactively), this refine is bounded to two passes,
plus one final pass only the owner grants, and recorded: follow that
reference's recovery table, and take its blocks in place of the pass settle and
of Phase 2's finalize. When it prints `MODE=lifecycle` (this refine runs at
the refine phase of a `/engineer:start` lifecycle), follow the reference the
same way: its § The batch confirms each pass's batch once in place of the
confirmation of each change, and its § Finalize in a lifecycle takes the place
of Phase 2's finalize, since the lifecycle makes its one terminal write. Skip
the resume write below then: the lifecycle's own refine phase write stands,
and § Start the run refuses a lifecycle a resume write moved.
`autopilot` follows this command as written.

Non-empty `$ACTIVE` → append-on-resume:

<!-- pipeline:begin refine-resume -->
The block prints `OP_DIR=<path>`, this command's operation directory: when
the workflow is a macro's child, its write opens the command's persona
operation there (ADR-0068 Decision 2, item 7). Keep the path for the finalize
block's `OP_DIR`, which releases it after the operation's last write.

After the append, the block prints the results of the checks a verification
step ran for this workflow (ADR-0068 Decision 5), and nothing when it holds no
request: the latest batch, each check's outcome, whether it is evidence (it
ran to its end on an unchanged tree) and whether it applies to the tree now,
its failing tests and its log. Read them before you act: a failing test named
there is the evidence to work from, and a check with no evidence (a timeout,
one cut short or never reached) says nothing about the code. A read that fails
prints a warning and the verb goes on without them.

A step the last step's continue block started in this turn (its line
`CONTINUE_DIR=<path>`, ADR-0074 Decision 5) is entered with that directory:
set `CONTINUE_DIR` in the block to it; it stays empty when the owner typed
this command. A continued step entered without it never takes its basis,
and the next check stops on the claim it still holds. The block then checks the basis the continue block recorded
there (this workflow, this host and checkout, the claim it took still held)
and passes it to the append, its first write, which refuses a workflow that
changed since (exit 11, nothing written) and must report that it compared it;
any refusal ends the claim `stopped`, and the owner types the command. Keep
the directory: this step's own continue block, after its last write, ends
the claim and releases it.

```bash
# The directory a continue block printed as CONTINUE_DIR= when it started
# this step; empty when the owner typed this command.
CONTINUE_DIR=''
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
PERSONA='engineer'
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
# W1a (ADR-0074 Decision 4, item 3) — a continued step's claim, taken by the
# last step's continue block, ends stopped on any failed exit of this block
# until the entry settles it: refused (and released) by the basis check, or
# passed to the first write. CLAIM_OPEN names it while it is open; a trap the
# block sets later calls this one with its status.
CLAIM_DIR="$CONTINUE_DIR"
CONTINUE_HOST="${AGENTIC_HOST:-claude}"
CLAIM_OPEN="$CLAIM_DIR"
case "$CLAIM_OPEN" in '<'*) CLAIM_OPEN='' ;; esac
continue_entry_failed() {
  if [ "$ENTRY_RC" -ne 0 ] && [ -n "${CLAIM_OPEN:-}" ]; then
    CLAIM_OPEN=''
    RELEASE_OUTCOME=stopped
    # W1a (ADR-0074 Decision 4, item 3): end the claim of the continued step
    # whose directory CLAIM_DIR names (its basis.json), RELEASE_OUTCOME done
    # after the step's last write, stopped on a failure after the take. Cleanup
    # only: its answer goes to standard error, never the block's status. The
    # host is CONTINUE_HOST, the host the step ran on. A claim
    # an archive already ended, or one no longer held, is reported, not an error.
    if [ -n "${CLAIM_DIR:-}" ]; then
      if node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" continue-step --op release --continue-dir "$CLAIM_DIR" \
        --repo-root "$REPO_ROOT" --host "$CONTINUE_HOST" --outcome "$RELEASE_OUTCOME" >&2; then
        :
      else
        echo "continue: the claim in $CLAIM_DIR was not released ($RELEASE_OUTCOME); the next check reads it" >&2
      fi
    fi
  fi
  return "$ENTRY_RC"
}
trap 'ENTRY_RC=$?; continue_entry_failed' EXIT
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
VERB='refine'
# ADR-0068 Decision 2, item 7 — this command's operation directory, which
# every run makes afresh: released here when the block fails (ADR-0059
# Decision 10, item 1), and otherwise by the finalize after the operation's
# last write.
unset OP_DIR
release_failed() {
  OWN_RC=$?
  if [ "$OWN_RC" -ne 0 ]; then
    RELEASE_PATH="$OP_DIR"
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
  fi
  ENTRY_RC="$OWN_RC"
  continue_entry_failed
}
trap release_failed EXIT
MAKE_KIND='op'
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
OP_DIR="$MADE_DIR"
# W1a (ADR-0074 Decision 5, item 2) — a continued step's entry: its basis
# checked, and passed to the append below, its first write.
CONTINUE_TRANSITION="verb:$VERB"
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
  if ! grep -q -F -e "'continue-step'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
    CLAIM_OPEN=''
    echo "✗ No continue-step in the installed state.mjs (an older release); nothing was written. Type the command yourself, with CONTINUE_DIR empty." >&2
    exit 1
  fi
  BASIS_LINE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" continue-step --op basis --continue-dir "$CLAIM_DIR" \
    --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host "$CONTINUE_HOST" \
    --transition "$CONTINUE_TRANSITION")" && BASIS_RC=0 || BASIS_RC=$?
  if [ "$BASIS_RC" -ne 0 ]; then
    CLAIM_OPEN=''
    if node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" continue-step --op release --continue-dir "$CLAIM_DIR" \
      --repo-root "$REPO_ROOT" --host "$CONTINUE_HOST" --outcome stopped >&2; then
      :
    else
      echo "continue: the claim in $CLAIM_DIR was not released (stopped); the next check reads it" >&2
    fi
    exit 1
  fi
  set -- --expect-revision "${BASIS_LINE%% *}" --expect-digest "${BASIS_LINE#* }"
fi
APPEND_OUT="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" --verb 'refine' \
  --operation-dir "$OP_DIR" --open-operation verb \
  --phase-label "Phase 0: Resume into ${VERB}" \
  --phase-note "Resumed from prior verb." \
  --current-phase phase-0-resume \
  --clear-next-step true \
  --next-action "Run ${VERB} skill" --event resumed "$@")" && APPEND_RC=0 || APPEND_RC=$?
[ -z "$APPEND_OUT" ] || printf '%s\n' "$APPEND_OUT"
if [ "$APPEND_RC" -ne 0 ]; then
  CLAIM_OPEN=''
  RELEASE_OUTCOME=stopped
  # W1a (ADR-0074 Decision 4, item 3): end the claim of the continued step
  # whose directory CLAIM_DIR names (its basis.json), RELEASE_OUTCOME done
  # after the step's last write, stopped on a failure after the take. Cleanup
  # only: its answer goes to standard error, never the block's status. The
  # host is CONTINUE_HOST, the host the step ran on. A claim
  # an archive already ended, or one no longer held, is reported, not an error.
  if [ -n "${CLAIM_DIR:-}" ]; then
    if node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" continue-step --op release --continue-dir "$CLAIM_DIR" \
      --repo-root "$REPO_ROOT" --host "$CONTINUE_HOST" --outcome "$RELEASE_OUTCOME" >&2; then
      :
    else
      echo "continue: the claim in $CLAIM_DIR was not released ($RELEASE_OUTCOME); the next check reads it" >&2
    fi
  fi
  exit "$APPEND_RC"
fi
if [ -n "$CLAIM_DIR" ] && ! printf '%s' "$APPEND_OUT" | grep -q -F -e '"basis_checked":true'; then
  echo "✗ The append did not report that it compared the continued step's basis (basis_checked); type the command yourself." >&2
  CLAIM_OPEN=''
  RELEASE_OUTCOME=stopped
  # W1a (ADR-0074 Decision 4, item 3): end the claim of the continued step
  # whose directory CLAIM_DIR names (its basis.json), RELEASE_OUTCOME done
  # after the step's last write, stopped on a failure after the take. Cleanup
  # only: its answer goes to standard error, never the block's status. The
  # host is CONTINUE_HOST, the host the step ran on. A claim
  # an archive already ended, or one no longer held, is reported, not an error.
  if [ -n "${CLAIM_DIR:-}" ]; then
    if node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" continue-step --op release --continue-dir "$CLAIM_DIR" \
      --repo-root "$REPO_ROOT" --host "$CONTINUE_HOST" --outcome "$RELEASE_OUTCOME" >&2; then
      :
    else
      echo "continue: the claim in $CLAIM_DIR was not released ($RELEASE_OUTCOME); the next check reads it" >&2
    fi
  fi
  exit 1
fi
# The first write passed the basis: the step holds the claim now, and its own
# continue block ends it after its last write.
CLAIM_OPEN=''
echo "OP_DIR=$OP_DIR"
# ADR-0068 Decision 5 — the results a verification step recorded, read
# against the tree as it is now; nothing when the workflow holds no request.
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" verify-results \
  --workflow-path "$ACTIVE" --current-tree true --format text \
  || echo "⚠ The verification results could not be read (the error is above); ${VERB} goes on without them." >&2
```
<!-- pipeline:end refine-resume -->

---

## Phase 1 — Execute refine

Follow the refine skill's command-invoked mode at
`${CLAUDE_PLUGIN_ROOT}/core/skills/refine/SKILL.md`. The skill applies the
fix, runs verification (tests / lint / type-check / smoke), and
confirms the change addresses the root cause without regressions.

Refine is single-mode (no `--profile` argument). Sub-discipline
context flows through the orchestrator-level Task Profile.

In command-mode (an active workflow on this branch), the skill's **Layer 2
commit-manifest recording** step requires
`state.mjs record-refine-file --workflow-path <the active workflow> --path <p>
--op edit|create` after each Write/Edit on a tracked path; its snippet finds
the workflow itself in each shell. See
`core/skills/refine/SKILL.md` § Layer 2 commit-manifest recording for the
full pattern (ADR-0028 §Layer-2).

<!-- pipeline:begin refine-long-checks -->
### Long checks (ADR-0068 Decision 5)

Sort the checks a change needs by the work they are expected to take:

- **Quick:** a few test files the change touches, expected to finish within
  minutes. Run them in the step, as always, and get them green first.
- **Long:** the whole test suite, a broad `npm test` (a directory, a glob,
  many files), any test file known to run long, and every mutation run
  (`npm run mutate`, and `npm run mutate:static` over every spec).

Where a long check runs depends on the session. The rules are in the skill
this command follows, `core/skills/refine/SKILL.md` § Long checks: what a
verify request names by the step that follows it, the cap on mutation cases,
the repeat rule, and the commands the lock wrapper refuses. In short:

- **Under an autopilot run that offers verification** (Phase 0's preflight
  banner ends `This run offers verification`): run no long check in the
  step, and never wait for the heavy-work lock there. Hand the long checks to
  the driver with the finalize's verify form (`verify-request.json`).
- **Under an autopilot run that does not offer it** (the banner ends `This
  run does not offer verification`): in the step, as before.
- **Interactively:** run a long check under the repository's heavy-work lock,
  `agentic-autopilot heavy -- <command>`; directly when the command takes the
  lock itself (the wrapper refuses it) or no orchestrator is installed.
<!-- pipeline:end refine-long-checks -->

<!-- pipeline:begin refine-scope-record -->
### Review scope (document deliverables, C120)

Before the fix, read the workflow's review ledger (ADR-0063, amendment of
2026-10-14):

```bash
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A failure (no workflow found, an older state.mjs without the subcommand)
# does not stop the refine: it runs as it always has.
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO_ROOT="$PWD"
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")"
# ADR-0073 Decision 5 item 1 (amendment of 2026-12-13) — the reconcile the
# last critique's close ran, again: one it could not finish is finished here.
if [ -n "$ACTIVE" ]; then
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" known-limits-reconcile \
    --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" \
    --host "${AGENTIC_HOST:-claude}" >/dev/null \
    || echo '{"reconciled": false, "reason": "known-limits-reconcile-failed"}' >&2
fi
[ -n "$ACTIVE" ] && node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" review-status \
  --workflow-path "$ACTIVE" \
  || echo '{"ledger": false, "reason": "review-status-failed"}'
```

- `reconciled: false` (on stderr): the Known limits section still holds a limit a
  critique reopened or resolved, or a limit lapsed (its entry gone or
  rewritten: its finding is open again, and `carry` below lists it); run
  `known-limits-reconcile` (the critique close's block shows it) before this
  refine ends.

- `ledger: false`: no critique of this workflow recorded a document
  deliverable, the ledger cannot be read, the last critique never closed, or
  a critique ran that the ledger never recorded (`reason` says which), so this refine runs as it always has, and the
  recurring rule below is judged as before. Skip the record block too.
- Otherwise refine's work is `carry`, every CRITICAL and MAJOR open in the
  ledger, targeted before or not (and, interactively, the MINOR and
  SUGGESTION findings the user picks). `left_open` findings are the owner's,
  not refine's, and so are `deferred` ones (C176, ADR-0063 amendment of
  2026-11-09): from a critique's second round a MAJOR on a rare path (a
  hand-made file, a gap of the same class, a special layout) was recorded as
  a known limit, its `defer_reason`, and is not fixed here. Fix every
  CRITICAL, and every MAJOR on a frequent, natural path, test gaps included;
  a recurring, contested or vetoed finding is never a known limit. A finding is recurring exactly when it is in `recurring`: a
  refine already targeted it and a critique closed since judged it
  unresolved. One in
  `recurring` ends this refine on the `recurring-finding` gate before any fix
  (Phase 2's owner-decision form), unless the owner already ruled on it: when
  an `Owner gate resolved: recurring-finding` note with the owner's Fix now
  was written after the last critique's notes, fix those findings in this
  refine (the owner made the call; the ledger still lists them until a
  critique judges the fix). Notes written after the resolution that record no
  critique, such as `Phase 0: Resume into refine`, leave the ruling standing.
  A finding in text no refine targeted is not recurring, however much it
  resembles an earlier one.

After the fix and its checks, before Refine-verify, record what this refine
targeted. Make a new private directory, and note the path it prints:

```bash
# A private text directory, marked so that the step that reads it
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

Write `targets.txt` there, one ledger id per line (the findings it fixed),
with your file-writing tool, then run the block. Once the record succeeded the
block releases the directory (ADR-0059 Decision 10); a failure keeps it, so
the fixed file can be run again. Run it again, from a new directory, after
any later edit in this refine: the next critique is scoped only while the
checkout holds the tree the last record saw.

```bash
TEXT_DIR='<directory holding targets.txt>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A checkout git cannot read (a broken HEAD) is the script's to judge, and
# it falls back: the block hands it this directory instead of stopping.
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO_ROOT="$PWD"
# A failure, or no workflow found, records nothing for this tree; a targets
# file it refuses (an id the ledger does not hold) is fixed and the block run
# again.
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")"
RECORD_RC=1
if [ -n "$ACTIVE" ]; then
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" refine-record \
    --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" \
    --targets-file "$TEXT_DIR/targets.txt" \
    && RECORD_RC=0
fi
[ "$RECORD_RC" -eq 0 ] || { echo '{"recorded": false, "reason": "refine-record-failed", "verify": {"mode": "full", "reason": "refine-record-failed"}}'; exit 0; }
# ADR-0059 Decision 10, item 1 — the record is written: no block, rerun or
# continuation reads the directory again (a later record uses a new one).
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

Refine-verify follows the record's `verify`. With `verify.mode: scoped`,
build its prompt from the ensemble protocol's § Scoped re-check (Scoped
refine-verify), the targets with their text and the patch, and the peer
judges whether each target is resolved and whether the patch regressed the
passages it touched. Otherwise (`full`, no record, or no ledger) build it
from § Refine-verify, as always: the ledger cannot vouch for a scoped check
of this tree (`verify.reason` says why). A record that failed leaves the next
critique full, unless an earlier record of this refine saw the same tree.

Either prompt carries the Known limits list (§ Known limits in review prompts
of the ensemble protocol). A reopening the refine-verify reports and the
synthesis upholds is not recorded in the ledger here: the refine note lists it
under `### Known limits reopened` (`- <qualified id> — <why>`), and the next
critique's prompt carries it, for that critique to judge and record.
<!-- pipeline:end refine-scope-record -->

### Ensemble dispatch (Refine-verify point type)

The prompt carries the deliverable's Known limits list, read with
`known-limits-list` after the refine record: § Known limits in review
prompts of `core/skills/_shared/references/ensemble-protocol.md` says how to build it;
a reopening the verification upholds goes to this refine's note under
`### Known limits reopened`, for the next critique to judge (ADR-0073
Decision 5, item 6).

Build the Refine-verify prompt per
`core/skills/_shared/references/ensemble-protocol.md` § Refine-verify.
The peer independently verifies that the fix addresses the symptom,
checks for over-fitting, and probes for regressions.

Run this block **as a host background task** — on Claude, the Bash tool's
`run_in_background` — never with a trailing `&`: the host then tracks the
task and notifies you when the runner exits (ADR-0063 D5; a shell `&` would
detach the runner where neither you nor an autopilot host can wait for it).

When the refine loops (the skill's loop goes back to Step 2 after a pass),
each pass dispatches from a text directory of its own,
and that pass's run is settled before the next pass, with the pass settle
block of `core/skills/refine/SKILL.md` (`HOST` `claude`); a pass that
launched no run is settled there too, with its `NO_RUN_REASON`. Phase 2's
finalize settles the last pass only, from that pass's directory, so every
attempt keeps one outcome (C163 A1a). In `recorded` mode every pass, the last
included, is opened, settled and judged with the blocks of
`core/skills/_shared/references/bounded-refine.md` instead, and no edit comes before
its pass is open.

<!-- pipeline:begin refine-dispatch -->
The prompt reaches the runner as a file the block never builds: it carries the
artifact and the peer's instructions, and in shell source a quote, `$`,
backtick or line of them would be read as code (ADR-0059, amendment of
2026-10-10). Before the block:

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

2. With your file-writing tool, not the shell, create `prompt.xml` in that
   directory holding the prompt (where this runbook has a privacy gate above,
   it must have passed, and the prompt carries only genericized text).

3. When this ensemble is a review (`plan-verify`, `review`,
   `adversarial-scan`, `refine-verify`), with your file-writing tool create
   `subject.json` in that directory: what you put in the reviewer's subject,
   `{"shown": [...], "covered": [...]}`, each a list of repository-relative
   paths (ADR-0069 Decision 1, item 6). `shown` is every path the prompt shows;
   `covered`, those it shows at the content the working tree holds now. A
   critique of the pending change covers its staged and unstaged hunks' paths
   and the untracked files it embeds; one of the entire branch shows the
   committed `HEAD`, so a path also dirty in the checkout is in `shown` only; a
   refine-verify shows its patch's paths; a scoped pass, its passages' paths,
   a deleted passage's included; an adversarial scan, the files it collected in
   scope; a plan held outside the tree, none, so both lists are empty. A review
   with no such file is unbound, and vouches for nothing it saw.

Then run the block with `TEXT_DIR` set to that directory; a prompt left
unwritten stops it before the dispatch. Keep the directory: the runner writes
its result there, `prompt.xml.run.json`, and the finalize block reads the run's
id from that file (its `DISPATCH_DIR`), never from this block's shell. The
finalize also releases the directory (its `DISPATCH_TEXT_DIR`) once its last
write succeeded, whether or not a run launched; no block before it does.

```bash
TEXT_DIR='<directory from step 1>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
ENSEMBLE_TYPE='refine-verify'
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
PERSONA='engineer'
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch; nothing was dispatched." >&2; exit 1; }
# The prompt the agent wrote with its file tool: the runner reads it, so no
# line of it is shell source. A prompt left unwritten stops the block here.
PROMPT_FILE="$TEXT_DIR/prompt.xml"
grep -q '[^[:space:]]' "$PROMPT_FILE" 2>/dev/null || { echo "✗ prompt.xml in TEXT_DIR ($TEXT_DIR) is missing or blank; write it with the file tool first. Nothing was dispatched." >&2; exit 1; }
# ADR-0017 §sub-decision 4 — stable run-id BEFORE dispatch, allocated by the
# runner; an allocation that prints nothing stops the block too.
RUN_ID="$(node "$CLAUDE_PLUGIN_ROOT/scripts/peer-runner.mjs" new-run-id --prefix "$ENSEMBLE_TYPE")" || RUN_ID=''
[ -n "$RUN_ID" ] || { echo "✗ peer-runner.mjs new-run-id allocated no run id for $ENSEMBLE_TYPE (its error, if any, is above); nothing was dispatched." >&2; exit 1; }
# The dispatch's own record of the run it launches and the workflow it found,
# written before the launch: the finalize settles that run from it when the
# runner ends without writing its result (R4 F1).
node -e 'require("fs").writeFileSync(process.argv[1],JSON.stringify({run_id:process.argv[2],workflow_path:process.argv[3]})+"\n")' "$PROMPT_FILE.dispatch.json" "$RUN_ID" "$ACTIVE" \
  || { echo "✗ Could not record the dispatch in TEXT_DIR ($TEXT_DIR); nothing was dispatched." >&2; exit 1; }
# ADR-0069 Decision 1, item 6 — the subject the agent wrote, for a review,
# passed only to a peer-runner that names the flag (an older one does not), as
# positional parameters: the block runs in any POSIX shell, which has no arrays.
set --
if [ -f "$TEXT_DIR/subject.json" ] && grep -q -e "'--subject-file'" "$CLAUDE_PLUGIN_ROOT/scripts/peer-runner.mjs" 2>/dev/null; then
  set -- --subject-file "$TEXT_DIR/subject.json"
fi
# Run this block as a host background task (on Claude, the Bash tool's
# run_in_background), never with a trailing `&`: the host tracks the runner
# and notifies you when it exits, where a shell `&` would detach it from both.
node "$CLAUDE_PLUGIN_ROOT/scripts/peer-runner.mjs" run \
  --repo-root "$REPO_ROOT" --kind ensemble \
  --peer codex --prompt-file "$PROMPT_FILE" --output-format json \
  --workflow-path "$ACTIVE" --phase 'refine' \
  --host "${AGENTIC_HOST:-claude}" --cwd "$REPO_ROOT" \
  --ensemble-type "$ENSEMBLE_TYPE" --run-id "$RUN_ID" \
  "$@" \
  > "$PROMPT_FILE.run.json" 2> "$PROMPT_FILE.err"
```
<!-- pipeline:end refine-dispatch -->

The background command's stdout is the small runner JSON result
(`envelope_path`, `stdout_path`, `stderr_path`, `handle_path`); the raw
peer output stays in the peer-run ledger. Synthesize per AGREED /
LOCAL-ONLY / PEER-ONLY / CONFLICT. Peer-flagged regressions or over-fitting concerns block
completion until addressed.

In `recorded` mode the judgment of
`core/skills/_shared/references/bounded-refine.md` sets the gate for a finding
that recurs, and the rest of this paragraph does not apply. Otherwise, when a
finding that an earlier refine pass on this workflow already addressed survives
verification again, fixing it again is not this verb's call (ADR-0063 D4): record a `### Recurring finding` note naming it, and end
with the `recurring-finding` gate (Phase 2's owner-decision form); the Owner
decision step below resolves it.
For a document deliverable with a review ledger, the ledger decides which
findings recur: those `review-status` lists in `recurring` (§ Review scope
above), and no other (C120).

---

<!-- pipeline:begin refine-finalize-heading -->
## Phase 2 — State finalize
<!-- pipeline:end refine-finalize-heading -->

In `recorded` mode, finalize with the block of § Finalize of
`core/skills/_shared/references/bounded-refine.md` instead of the one below, and
in `lifecycle` mode with its § Finalize in a lifecycle; `finish-verb` refuses to
close a refine whose run is still open.

<!-- pipeline:begin refine-finalize -->
The phase note this step records — fill in every `<…>`. When no run launched
(the verb ran local-only, so no dispatch ran; a run whose
companion is missing did launch, and settles `failed`), its first heading reads
`### Ensemble skipped: refine (local-only)` instead, and the synthesis
is local-only:

```markdown
### Ensemble launched: refine at <iso-utc>

### Ensemble synthesis: refine verdict=<resolved|concerns|regression|conflict>

<AGREED / LOCAL-ONLY / PEER-ONLY / CONFLICT breakdown>

### Changes applied

<list of edited files with one-line summary; test/lint/type-check status>

### Verification

<test results, regression checks, root-cause confirmation>

### Active next-action proposal

(per `core/skills/_shared/references/entry-routing-contract.md` § Active Next-Action Proposal — derived from this artifact, not a fixed table)
- selected_next:         <verb | commit | done | owner decision>
- rejected_alternatives: <1-2 alternatives, each + one-line why-not>
- rationale:             <why best — 본질/근본 (essence/foundation) + Standards/Root-Cause gate>
- evidence_pointers:     <phase notes / files / artifacts — pointers only>
- confidence:            <HIGH | MEDIUM | LOW>
- next_command:          <exact next step: /engineer:<verb> … or $engineer:<verb> for a verb; /engineer:commit for commit or done; the owner-decision action otherwise>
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

2. With your file-writing tool, not the shell, create in that directory
   `note.md`, the phase note above filled in; `summary.txt`, a one-line
   résumé of its breakdown; and `next-action.txt`, the next action the
   `append` and the last write record: the compact form of the proposal
   (selected_next + one-line why + next_command). The typical-case default
   is

   ```text
   Critique to verify, or investigate deeper if root cause is uncertain
   ```

   Write another when the verb's result selects a different next step, and
   for an owner gate below `Owner: ` and the judgment in a few words. Each
   file holds its text as written and ends with one newline, which the
   scripts remove. This block releases the directory once its last write
   succeeded; a block that stops keeps it for its rerun.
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
  (`.agentic-plugins/state/engineer/peer-runs/<run id>`).
  When settle refuses an empty `DISPATCH_DIR` because a run of this phase is
  pending or unsettled, do not settle that run by hand, as its message reads,
  while its answer can be read: collect the run and synthesize it, then set
  `DISPATCH_DIR` to its directory (its ledger directory when that is gone)
  and finalize from a fresh `TEXT_DIR`, since this one keeps the empty id.
  Only with neither directory left is it settled by hand, as the reference
  says.
- `DISPATCH_TEXT_DIR`: the directory the dispatch block ran with, whenever
  one ran, a run launched or not; empty when no dispatch block ran. It is
  never a run's ledger directory: set it even when `DISPATCH_DIR` is empty or
  names the ledger. The block releases it, with its own `TEXT_DIR` and
  `OP_DIR`, once its last write succeeded (ADR-0059 Decision 10); a block
  that stops keeps all three for its rerun.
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

The last write, `finish-verb`, records the proposal's next step in closed-enum
form: `--next-step-kind` `verb` (with `--next-step-verb`), `commit`
(`/engineer:commit` commits the change, or closes the workflow when there is
none) or `done`, each closing the workflow `summary-complete`.
Under an autopilot run it records the next step only and leaves the terminal
marker for `/engineer:commit`, the only command that closes a workflow
there (`core/skills/_shared/references/autopilot-mode.md`).
End instead with an owner gate when the owner must judge, with the judgment
under the gate's heading in the note:

- `recurring-finding` (heading `### Recurring finding`, anchor
  `recurring-finding`): a finding an earlier refine pass on this workflow
  already addressed survives verification again; fixing it again is the
  owner's call, and § Owner decision below resolves it.
- `scope-routing` (heading `### Routing recommendation`, anchor
  `routing-recommendation`): the request does not belong in this verb or
  workflow; the owner picks the route, then clears the gate.
- `pr-handling` (heading `### Outward action needed`, anchor `pr-handling`):
  under an autopilot run, the task itself needs a push, a pull request or
  another outward action; interactively the user acts instead.

The owner-decision form below records the gate with the next step in one
write and leaves the workflow open, not terminal, until the owner resolves it.

Set `OP_DIR` to the operation directory the Phase 0 bootstrap or resume block
printed (`OP_DIR=<path>`), or leave it empty when it printed none. A value left
unfilled stops the block before any write.

**The verify form** (ADR-0068 Decision 5). Under an autopilot run that offers
verification (Phase 0's preflight banner says so: `This run offers
verification`), the long checks this verb's change
needs are not run in its step: the driver runs them, with no LLM, after the
step ends (§ Long checks in `/engineer:compose`, `/engineer:refine` and
`/engineer:critique` says which are long).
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
ATTEMPT_TYPE='refine-verify'
OP_DIR='<the operation directory the Phase 0 block printed as OP_DIR; empty when it printed none>'
# The owner gate this step ends on, when it ends on one; empty otherwise.
# Naming it selects the last write's owner-decision form, which records it.
OWNER_GATE=''
# The verb form's next step: verb (the verb its last write names), or commit
# or done when the result selects one of them; the last write records it.
NEXT_STEP_KIND='verb'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A fresh shell: the workflow and the run are found again here, never carried
# from an earlier block.
PERSONA='engineer'
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch; nothing was written." >&2; exit 1; }
case "$OP_DIR" in
  *'<'*) echo "✗ OP_DIR is not set to the operation directory Phase 0 printed (empty when it printed none); nothing was written." >&2; exit 1 ;;
esac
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
# The owner gate selects the last write's owner-decision form, with the anchor
# the gate list names. A gate this verb does not end on with it, and a gate's
# heading in note.md while OWNER_GATE is empty, stop the block here, before
# settle, its first write.
OWNER_GATE_ANCHOR=''
case "$OWNER_GATE" in
  '') ;;
  scope-routing) OWNER_GATE_ANCHOR=routing-recommendation ;;
  pr-handling) OWNER_GATE_ANCHOR=pr-handling ;;
  recurring-finding) [ 'refine' != refine ] || OWNER_GATE_ANCHOR=recurring-finding ;;
  decide-conflict) [ 'refine' != decide ] || OWNER_GATE_ANCHOR=ensemble-synthesis ;;
  critique-cap) [ 'refine' != critique ] || OWNER_GATE_ANCHOR=critique-cap ;;
esac
[ -z "$OWNER_GATE" ] || [ -n "$OWNER_GATE_ANCHOR" ] \
  || { echo "✗ OWNER_GATE is $OWNER_GATE, which is not a gate this verb ends on with the owner-decision form (the gate list above names them); nothing was written." >&2; exit 1; }
[ -n "$OWNER_GATE" ] || ! grep -Eq '^ {0,3}###[[:blank:]]+(Recurring finding|Routing recommendation|Outward action needed|Critique cap reached)([[:space:]]|$)' "$TEXT_DIR/note.md" 2>/dev/null \
  || { echo "✗ note.md in TEXT_DIR ($TEXT_DIR) records an owner gate (its heading), but OWNER_GATE is empty: set OWNER_GATE to that gate, and the last write records it. Nothing was written." >&2; exit 1; }
case "$NEXT_STEP_KIND" in
  verb|commit|done) ;;
  *) echo "✗ NEXT_STEP_KIND is not verb, commit or done, the verb form's next step; nothing was written." >&2; exit 1 ;;
esac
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
KEPT_ID="$(node -e 'const [rec,id,w,ph]=process.argv.slice(1);const fs=require("fs"),p=require("path");const good=(v)=>typeof v==="string"&&(v===""||/^[A-Za-z0-9._:-]+$/.test(v)&&!v.includes(".."));const same=(a,b)=>{try{return fs.realpathSync(a)===fs.realpathSync(b)}catch{return p.resolve(a)===p.resolve(b)}};let m,has=true;try{m=JSON.parse(fs.readFileSync(rec,"utf8"))}catch(e){if(!(e&&e.code==="ENOENT"))process.exit(7);has=false}if(has&&(!m||!good(m.run_id)||m.phase!==ph||typeof m.workflow_path!=="string"||!same(m.workflow_path,w)))process.exit(7);if(has&&m.run_id!==id){process.stdout.write(m.run_id);process.exit(3)}if(!has){try{fs.writeFileSync(rec,JSON.stringify({run_id:id,workflow_path:w,phase:ph})+"\n")}catch{process.exit(8)}}process.stdout.write(id);process.exit(0)' "$TEXT_DIR/finalize-run.json" "$RUN_ID" "$ACTIVE" 'refine')"
case $? in
  0) ;;
  3) echo "✗ finalize-run.json in TEXT_DIR ($TEXT_DIR), left by an earlier run of this block, keeps run '$KEPT_ID', not '$RUN_ID'; nothing was written. Use a fresh TEXT_DIR for each finalize." >&2; exit 1 ;;
  7) echo "✗ finalize-run.json in TEXT_DIR ($TEXT_DIR), left by an earlier run of this block, is malformed or names another workflow or phase than this one of $ACTIVE; nothing was written. Use a fresh TEXT_DIR for each finalize." >&2; exit 1 ;;
  8) echo "✗ Could not keep the run in TEXT_DIR ($TEXT_DIR) as finalize-run.json; nothing was written." >&2; exit 1 ;;
  *) echo "✗ Could not check finalize-run.json in TEXT_DIR ($TEXT_DIR); nothing was written." >&2; exit 1 ;;
esac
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
# The next step the last write records, for next-step.json (below): none for
# an owner gate or the verify form.
DETAIL_TAKES=yes
DETAIL_KIND="$NEXT_STEP_KIND"
DETAIL_VERB=''
[ -z "$OWNER_GATE" ] && [ -z "$VERIFY_FORM" ] || DETAIL_TAKES=''
[ "$NEXT_STEP_KIND" != verb ] || DETAIL_VERB='critique'
# ADR-0074 Decision 5, item 2 (C1): the next step's arguments, next-step.json
# in TEXT_DIR, checked before the block's first write against the next step
# the last write records (DETAIL_KIND, DETAIL_VERB, CONFIDENCE). The digest
# the check prints (DETAIL_SHA) binds the file the last write reads. A last
# write that takes none (DETAIL_TAKES empty) refuses the file, never drops it;
# a state.mjs that records no arguments (an older release) takes none, and
# says so. A conflict (VERDICT) ignores the file, so a stray one never keeps
# a conflict from reaching its gate. The check writes nothing; settle, the
# first write, resets "$@".
DETAIL_FILE="$TEXT_DIR/next-step.json"
DETAIL_SHA=''
if [ "${VERDICT:-}" != conflict ] && { [ -e "$DETAIL_FILE" ] || [ -L "$DETAIL_FILE" ]; }; then
  [ -n "$DETAIL_TAKES" ] || { echo "✗ next-step.json is in TEXT_DIR ($TEXT_DIR), but the last write records no next step that takes arguments (an owner gate, the verify form, or a lifecycle's clear). Remove the file; nothing was written." >&2; exit 1; }
  if grep -q -e "'next-step-detail-file'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
    set -- --next-step-kind "$DETAIL_KIND"
    [ -z "$DETAIL_VERB" ] || set -- "$@" --next-step-verb "$DETAIL_VERB"
    DETAIL_SHA="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" next-step-detail-check "$@" \
      --next-step-confidence "$CONFIDENCE" --next-step-detail-file "$DETAIL_FILE")" \
      || { echo "✗ The last write would refuse next-step.json in TEXT_DIR ($TEXT_DIR), for the reason above; nothing was written. Fix it, or remove it where the next step takes no arguments, and run this block again." >&2; exit 1; }
  else
    echo "next-step.json: this state.mjs records no next step's arguments (an older release); the last write goes on without them" >&2
  fi
fi
# The texts the agent wrote with its file tool (ADR-0059, amendment of
# 2026-10-10), each held to every reader's rule before any write: strict
# UTF-8, no NUL byte, and text left once blanks are trimmed.
for TEXT_FILE in note.md summary.txt next-action.txt; do
  node -e 'let t;try{t=new TextDecoder("utf-8",{fatal:true}).decode(require("fs").readFileSync(process.argv[1]))}catch{process.exit(1)}process.exit(t.includes("\0")||t.trim()===""?1:0)' "$TEXT_DIR/$TEXT_FILE" || { echo "✗ $TEXT_FILE in TEXT_DIR ($TEXT_DIR) is missing, blank or not UTF-8 text; write it with the file tool first. Nothing was written." >&2; exit 1; }
done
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
  --host "${AGENTIC_HOST:-claude}" --phase 'refine' --run-id "$RUN_ID" \
  --verdict "$VERDICT" --summary-file "$TEXT_DIR/summary.txt" "$@" || exit $?

node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --phase-label 'Phase 1: Refine (synthesized)' \
  --phase-note-file "$TEXT_DIR/note.md" \
  --current-phase phase-2-presented \
  --next-action-file "$TEXT_DIR/next-action.txt" \
  --event updated || exit $?

# ADR-0074 Decision 5, item 2 (C1): the file next-step-detail-check read, with
# its digest, for the last write's verb form ("$@"; nothing without a file).
set --
[ -z "$DETAIL_SHA" ] || set -- --next-step-detail-file "$DETAIL_FILE" --next-step-detail-sha256 "$DETAIL_SHA"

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
    --next-action-file "$TEXT_DIR/next-action.txt" \
    --next-step-kind "$NEXT_STEP_KIND" --next-step-confidence "$CONFIDENCE" "$@" || exit $?
elif [ -z "$VERIFY_FORM" ]; then
# ADR-0029 §1 / completion-output contract §2 — next-action.txt, which the
# append above and this terminal write record, holds the COMPACT form of the
# proposal above. Step 2 shows the typical-case default; write
# another, and change the --next-step-* flags, when the verb's result
# selects a different next step (e.g. commit).
# ADR-0063 D3 — finish-verb is the verb's last write: the ADR-0017
# §sub-decision 5 atomic terminal write (summary-complete + terminal marker)
# with the next step, interactively. Under an autopilot run it writes the
# next step only and leaves the terminal marker for the commit command.
# ARCHIVE TIMING — on Claude the Stop hook fires at EVERY turn end, so the
# archive gates are evaluated at the end of THIS turn, not at session close.
# Clearing the marker with `--terminal-marker false` works only before that
# Stop fires. On Codex the Stop hook runs only once the operator has trusted
# the plugin hooks (`/hooks`), so evaluation waits for that. Full contract:
# core/skills/_shared/references/session-handoff.md § Archive timing.
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" finish-verb \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --operation-dir "$OP_DIR" \
  --next-action-file "$TEXT_DIR/next-action.txt" \
  --next-step-kind verb --next-step-verb 'critique' \
  --next-step-confidence "$CONFIDENCE" "$@" || exit $?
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
    --next-action-file "$TEXT_DIR/next-action.txt" \
    --next-step-kind verify --next-step-confidence "$CONFIDENCE" \
    --verify-request-file "$VERIFY_FILE" || exit $?
fi
# ADR-0059 Decision 10, item 1 — the last write succeeded, whatever form it
# took: no block, rerun or continuation reads these directories again.
for RELEASE_PATH in "$TEXT_DIR" "$DISPATCH_TEXT_DIR" "$OP_DIR"; do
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
done
```
<!-- pipeline:end refine-finalize -->

---

## Autopilot mode (ADR-0063, Claude only)

When Phase 0's preflight printed the autopilot banner, this command follows
`${CLAUDE_PLUGIN_ROOT}/core/skills/_shared/references/autopilot-mode.md`,
which holds the rules in full (the preflight prints nothing interactively, and
none of this applies then). What this command does with them:

- **Ceremony gates auto-pass.** Present in batch, and proceed with the
  recommended option instead of asking.
- **Never run `git commit`.** Set `--next-step-kind commit` when the artifact
  is ready (`NEXT_STEP_KIND` in Phase 2's block); `/engineer:commit` commits
  it.
- **A recurring finding is the owner's** (§ Ensemble dispatch above says
  which findings recur): stop, and set `OWNER_GATE` to `recurring-finding`
  in Phase 2's finalize block, whose owner-decision form records the gate.
- **The last write is Phase 2's `finish-verb`**, which records the next step
  and leaves the terminal marker unset: only `/engineer:commit` closes a
  workflow there.
- **Owner judgments.** Stop with the gate that names the judgment and do not
  decide it yourself (`scope-routing`, `pr-handling`; Phase 2's gate list
  says when): set `OWNER_GATE` in Phase 2's finalize block, after a phase
  note under the gate's heading (`autopilot-mode.md` § Owner gates).
- **Long checks.** As § Long checks above says: in a run that offers
  verification, only the quick checks run in the step, and it never waits for
  the heavy-work lock (`autopilot-mode.md` § Verification).
- **Peers.** Collect the ensemble as `ensemble-protocol.md` § Step 2 says:
  wait for the background notification; never sleep-poll. A step report
  taken while you wait is provisional: when the notification re-invokes you,
  finish the verb through `finish-verb`, then report again
  (`autopilot-mode.md` § Peer ensembles).

---

In `recorded` mode, a `recurring-finding` or `refine-cap` gate is answered with
`core/skills/_shared/references/bounded-refine.md` (§ Owner decision), never with the
block below.

<!-- pipeline:begin refine-owner-decision -->
## Owner decision (recurring-finding)

The `recurring-finding` gate is resolved by the owner's decision (ADR-0063
Q2), in either of two ways:

- **In this session**, right after the refine stopped on it.
- **Later**, when Phase 0's preflight reports a pending `recurring-finding`
  gate (an autopilot run, or an earlier session, stopped on it): present the
  finding recorded at the gate's pointer, the latest `Recurring finding` note.

Ask the owner: fix it now, or defer it. The clear records the owner's decision
(`--resolution-file`, the file below) and the next step it implies in one
write, which also replaces the gate's next action. Inside a
`/engineer:start` lifecycle both blocks clear the gate and stop there:
resume the lifecycle, which fixes the finding in its refine phase or continues
at its terminal step, and makes its one terminal write.

The owner's decision reaches `state.mjs` as a file, never in a block: in
shell source a quote, `$`, backtick or line of it would be read as code
(ADR-0059, amendment of 2026-10-10). Before either block:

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

2. With your file-writing tool, not the shell, create `resolution.txt` in
   that directory, ending with one newline: for Fix now, `Owner decision: fix
   the finding now` with what the owner added; for Defer, `Owner decision:
   defer the finding` with the reason and where it is tracked (a rare case
   the owner rule of 2026-10-25 records as a known limit, C176).

Then run the block with `TEXT_DIR` set to that directory; a resolution left
unwritten stops it before any write. Once its last write succeeded, the block
releases the directory, with the operation directory its last write closed
(ADR-0059 Decision 10); a block that stops keeps them for its rerun.

Set `OP_DIR` in either block to the operation directory this run's Phase 0
printed (`OP_DIR=<path>`) when you resolve the gate in a later run of the
verb; leave it empty when Phase 0 printed none, and when you resolve it right
after this refine's own finalize, which closed that operation. The block then
opens one (ADR-0068 Decision 2, item 7): Fix now prints its `OP_DIR`, which
the finalize of the phases it runs takes; Defer closes it with its
`finish-verb`.

**Fix now.** Clear the gate with this refine as the next step, then run the
phases above on that finding, as usual (inside a `/engineer:start`
lifecycle, resume the lifecycle instead):

```bash
TEXT_DIR='<directory from step 1>'
OP_DIR='<the operation directory Phase 0 of this run printed as OP_DIR; empty when it printed none or the finalize of this refine already ran>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA='engineer'
# The operation directory this block makes for the refine when no Phase 0
# opened one (ADR-0059 Decision 10, item 1): printed as OP_DIR for the finalize
# of the phases it runs, which releases it; released here only when the block
# fails, since a rerun makes it afresh (the release keeps one holding an
# operation the clear opened).
FIX_OP_DIR=''
release_own() {
  OWN_RC=$?
  if [ "$OWN_RC" -ne 0 ]; then
    RELEASE_PATH="$FIX_OP_DIR"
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
  fi
  return "$OWN_RC"
}
trap release_own EXIT
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
# A gate met inside a /start lifecycle is resolved there. A failed read, or a
# type that cannot be parsed, stops the block.
WF_JSON="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" read --workflow-path "$ACTIVE")" \
  || { echo "✗ Could not read the workflow type; nothing was written." >&2; exit 1; }
WF_TYPE="$(printf '%s' "$WF_JSON" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{try{process.stdout.write(JSON.parse(s).workflow_type||"verb-chain")}catch{process.exit(1)}})')" \
  || { echo "✗ Could not read the workflow type; nothing was written." >&2; exit 1; }
# The owner's resolution, the file the agent wrote with its file tool: one
# left unwritten stops the block before any write.
grep -q '[^[:space:]]' "$TEXT_DIR/resolution.txt" 2>/dev/null || { echo "✗ resolution.txt in TEXT_DIR ($TEXT_DIR) is missing or blank; write it with the file tool first. Nothing was written." >&2; exit 1; }
if [ "$WF_TYPE" = start ]; then
  NEXT_ACTION="Resume /${PERSONA}:start: its refine phase fixes the recurring finding"
else
  NEXT_ACTION='Fix the recurring finding in this refine, then re-critique'
fi
# ADR-0068 Decision 2, item 7 — the clear is a write of this refine's persona
# operation: the one Phase 0 opened (OP_DIR set), or one it opens here and
# prints. Inside a /start lifecycle it closes Phase 0's, or is its own write.
case "$OP_DIR" in
  *'<'*) echo "✗ OP_DIR is not set to the operation directory this run's Phase 0 printed (empty when it printed none, or when this refine's finalize already ran); nothing was written." >&2; exit 1 ;;
esac
OP_ARGS=()
if [ -n "$OP_DIR" ] && [ "$WF_TYPE" = start ]; then
  OP_ARGS=(--operation-dir "$OP_DIR" --close-operation true)
elif [ -n "$OP_DIR" ]; then
  OP_ARGS=(--operation-dir "$OP_DIR")
elif [ "$WF_TYPE" != start ]; then
  MAKE_KIND='op'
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
  FIX_OP_DIR="$MADE_DIR"
  OP_ARGS=(--operation-dir "$FIX_OP_DIR" --open-operation verb)
fi
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" awaiting-owner-clear \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" --gate recurring-finding \
  "${OP_ARGS[@]}" \
  --resolution-file "$TEXT_DIR/resolution.txt" --next-action "$NEXT_ACTION" \
  --next-step-kind verb --next-step-verb refine --next-step-confidence HIGH || exit $?
[ -z "${FIX_OP_DIR:-$OP_DIR}" ] || echo "OP_DIR=${FIX_OP_DIR:-$OP_DIR}"
if [ "$WF_TYPE" = start ]; then
  echo "→ Gate cleared. Resume the lifecycle with /${PERSONA}:start (\$${PERSONA}:start on Codex); its refine phase fixes the finding." >&2
fi
# ADR-0059 Decision 10, item 1 — the clear recorded the resolution: no block,
# rerun or continuation reads the directory again. Inside a lifecycle the
# clear closed Phase 0's operation too; elsewhere the operation goes on, and
# the finalize of the phases this refine runs releases its directory.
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
if [ "$WF_TYPE" = start ]; then
  RELEASE_PATH="$OP_DIR"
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
fi
```

**Defer.** Clear the gate with the deferral and `commit` as the next step
(`/engineer:commit` commits the change, or closes the workflow when there is
none), then end the verb:

```bash
TEXT_DIR='<directory from step 1>'
OP_DIR='<the operation directory Phase 0 of this run printed as OP_DIR; empty when it printed none or the finalize of this refine already ran>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA='engineer'
# The operation directory this block makes for the resolution when no Phase 0
# opened one (ADR-0059 Decision 10, item 1), released on each of its exits
# from the variable its make printed to: a run that fails makes it afresh, and
# the release keeps one holding an operation still open.
GATE_OP_DIR=''
release_own() {
  OWN_RC=$?
  RELEASE_PATH="$GATE_OP_DIR"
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
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
# A gate met inside a /start lifecycle is resolved there. A failed read, or a
# type that cannot be parsed, stops the block.
WF_JSON="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" read --workflow-path "$ACTIVE")" \
  || { echo "✗ Could not read the workflow type; nothing was written." >&2; exit 1; }
WF_TYPE="$(printf '%s' "$WF_JSON" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{try{process.stdout.write(JSON.parse(s).workflow_type||"verb-chain")}catch{process.exit(1)}})')" \
  || { echo "✗ Could not read the workflow type; nothing was written." >&2; exit 1; }
# The owner's resolution, the file the agent wrote with its file tool: one
# left unwritten stops the block before any write.
grep -q '[^[:space:]]' "$TEXT_DIR/resolution.txt" 2>/dev/null || { echo "✗ resolution.txt in TEXT_DIR ($TEXT_DIR) is missing or blank; write it with the file tool first. Nothing was written." >&2; exit 1; }
if [ "$WF_TYPE" = start ]; then
  NEXT_ACTION="Resume /${PERSONA}:start: the finding is deferred, and the lifecycle continues at its terminal step"
else
  NEXT_ACTION='Commit the refined change; the recurring finding is deferred'
fi
# ADR-0068 Decision 2, item 7 — the clear and the finish-verb below are one
# persona operation: the one Phase 0 opened (OP_DIR set), or one the clear
# opens here. Inside a /start lifecycle it closes Phase 0's, or is its own write.
case "$OP_DIR" in
  *'<'*) echo "✗ OP_DIR is not set to the operation directory this run's Phase 0 printed (empty when it printed none, or when this refine's finalize already ran); nothing was written." >&2; exit 1 ;;
esac
OP_ARGS=()
if [ -n "$OP_DIR" ] && [ "$WF_TYPE" = start ]; then
  OP_ARGS=(--operation-dir "$OP_DIR" --close-operation true)
elif [ -n "$OP_DIR" ]; then
  OP_ARGS=(--operation-dir "$OP_DIR")
elif [ "$WF_TYPE" != start ]; then
  MAKE_KIND='op'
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
  GATE_OP_DIR="$MADE_DIR"
  OP_ARGS=(--operation-dir "$GATE_OP_DIR" --open-operation gate)
fi
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" awaiting-owner-clear \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" --gate recurring-finding \
  "${OP_ARGS[@]}" \
  --resolution-file "$TEXT_DIR/resolution.txt" --next-action "$NEXT_ACTION" \
  --next-step-kind commit --next-step-confidence HIGH || exit $?
if [ "$WF_TYPE" = start ]; then
  echo "→ Gate cleared. Resume the lifecycle with /${PERSONA}:start (\$${PERSONA}:start on Codex); it continues at its terminal step." >&2
else
  # ARCHIVE TIMING — this finish-verb is a terminal write: on Claude the Stop
  # hook fires at EVERY turn end, so the archive gates are evaluated at the end
  # of THIS turn; `--terminal-marker false` clears the marker only before that
  # Stop fires. On Codex the Stop hook runs only once the plugin hooks are
  # trusted (`/hooks`).
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" finish-verb \
    --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
    --operation-dir "${GATE_OP_DIR:-$OP_DIR}" \
    --next-action 'Commit the refined change; the recurring finding is deferred' \
    --next-step-kind commit --next-step-confidence HIGH || exit $?
fi
# ADR-0059 Decision 10, item 1 — the last write succeeded and closed the
# operation: no block, rerun or continuation reads these directories again (an
# operation still open keeps its directory: the release refuses it).
for RELEASE_PATH in "$TEXT_DIR" "$OP_DIR"; do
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
done
```

`awaiting-owner-clear` records `### Owner gate resolved: recurring-finding at
<iso>` with the pointer it cleared and the resolution, and replaces the gate's
next action. It refuses, writing
nothing, when the gate set on the workflow is not `recurring-finding`.
It refuses under an autopilot run too: only the owner resolves an owner gate.

When the clear succeeded and the terminal write after it did not, a rerun of
the whole block stops at the clear, since the gate is gone: a rare failure
between the block's two writes, for which the block keeps its directories
(ADR-0059 Decision 10, item 3). Recover by running only the block's
`finish-verb` call, as written, with the same values, once the workflow's
record (`state.mjs read`: `current_phase`, `terminal_marker` and
`next_step`) shows that it did not land. Give it the operation directory
Phase 0 printed when there was one; when the block opened its own, its exit
released it, so run the call with no operation directory, as the write's
refusal of a missing one says (ADR-0059 Decision 10, item 5). `TEXT_DIR` stays
where it is: the runbook releases none by hand (item 2), and the owner lists
and removes it (`tmpdir-list`, item 6).
<!-- pipeline:end refine-owner-decision -->

---

## Multi-axis lens at a 2+-branch point (ADR-0029 §2)

If executing this verb surfaces a **genuine 2+-branch decision point**
— two viable fix strategies, or two refactor paths, or a non-neutral
`selected_next` with 2+ candidates in the proposal below — surface a
**compact multi-axis lens** comparing the branches across the resolved
decisive axes (본질/근본 essence/foundation) + supporting axes, instead
of a flat list. Resolve the sized axis set from the shared
`${CLAUDE_PLUGIN_ROOT}/scripts/decide-registry.mjs resolve --size=<minor|standard|major>`
resolver — the single axis source of truth, not a hand-authored list —
per `core/skills/_shared/references/entry-routing-contract.md`
§ "Surfacing the multi-axis lens from a non-decide verb".

Bounded: only at a genuine 2+-branch point (not every invocation),
default `--size=minor` (compact 4-axis), escalating only for weightier
branches — never the full 9-axis matrix for a trivial reversible step.
The full mechanism + the Codex path-resolution fallback live in
the contract subsection cited above.

---

## Completion

Output the change summary and one of:

- `✓ Refinement complete.` + edited files + verification status.
- `✓ Refinement blocked (peer flagged regression).` — when CONFLICT
  or significant peer concerns surfaced. Surface the issues; pause
  for user direction before retrying.
- `✓ Refinement complete (known limits listed).` — a recorded refine ended
  with deferrable findings written as known limits: name each.
- `✓ Refine stopped for the owner (refine cap).` — the passes are spent and a
  finding is still open. Show the open blockers, the findings that would
  become known limits and the exits the gate offers; the workflow stays open.
- `✓ Refinement complete (deeper root cause suspected).` — the fix did
  not hold or the symptom recurred.

Then emit the **Active Next-Action Proposal** the phase note above carries
(per `core/skills/_shared/references/entry-routing-contract.md`
§ Active Next-Action Proposal), instead of a fixed next verb.

Typical `selected_next` candidates for refine:
`/engineer:critique` to confirm with another review pass, or `commit` when
the change is small and verified — or `/engineer:investigate
--profile=root-cause` when a deeper root cause is suspected. The routing
table is the fallback only when evidence is genuinely neutral — do not end
with a hardcoded "next: X". When `selected_next` is `engineer:decide`, also
name the decision size (`--size=minor|standard|major`) per the contract.
The `blocked` case pauses for user direction before any forward proposal.

Always include the workflow path:

```
Workflow: <absolute path to workflow .md file>
```

<!-- pipeline:begin refine-completion-footer -->
The runtime completion footer is **code-emitted** on this verb's terminal
path (ADR-0039): the terminal write (`state.mjs finish-verb`, which takes
`set-terminal`'s path) fires the ADR-0031 session-handoff sidecar, which
shells out to the runtime `footer.mjs` and prints the rendered footer —
context state, completion state
(`blocked`, with the commit as its unblocking action, when only the commit
remains) + state-derived next action,
workflow id/path, artifact pointers, recommended next work, and the
continue-vs-fresh session-handoff — on that command's **stderr**.
Do **not** hand-compose a second footer; surface the one the terminal
command already emitted. The footer is advisory + pointer-only and
fail-closed (a missing/too-old runtime emits nothing, and the SessionStart
backstop still re-surfaces the handoff); it never mutates host session
context. On a detached HEAD the branch-based preflight reports "no active
branch context" and never recommends a fresh session (ADR-0018 §sub-2); the
path-targeted terminal sidecar renders the footer as on a branch, its
continue-vs-fresh advice included.
Under an autopilot run `finish-verb` makes no terminal write, so no footer is
printed: the driver is the handoff.
Wiring details:
`core/skills/_shared/references/session-handoff.md`.
<!-- pipeline:end refine-completion-footer -->
