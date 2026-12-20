---
description: Evaluate an existing artifact from multiple independent perspectives — engineer's review/audit verb
argument-hint: --profile=full-codebase[:security|performance|code-quality|debt|full] | (default = recent diff)
---

# Engineer · Critique

$ARGUMENTS

Maintain one progress entry per phase and advance its status as you go — use the host's task-tracking tools when the session exposes them, and keep an inline checklist when it does not. The peer ensemble
runs automatically per
`core/skills/_shared/references/ensemble-protocol.md` — Review point type
for the default profile, Adversarial-scan for the `full-codebase`
profile. Never ask the user whether to invoke the peer.

<!-- pipeline:begin plugin-root -->
Plugin root: each shell block below opens by setting `$CLAUDE_PLUGIN_ROOT` —
from `AGENTIC_ENGINEER_ROOT` when that is set, else from the plugin path
Claude Code writes into this command when it loads it, else from the newest
version in the plugin cache. Keep those opening lines when you run a block: a
shell variable does not outlive a Bash call.
<!-- pipeline:end plugin-root -->

A verb-level sugar alias `/engineer:audit` exists per ADR-0010 §3,
expanding to `/engineer:critique --profile=full-codebase`. The
canonical command is `/engineer:critique`.

---

## Phase 0 — Workflow continuity (per ADR-0011 §5)

<!-- pipeline:begin critique-phase-0 -->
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
<!-- pipeline:end critique-phase-0 -->

Empty `$ACTIVE` → bootstrap a new workflow with verb=critique (profile e.g. `full-codebase:security`):

<!-- pipeline:begin critique-bootstrap -->
In the block, replace the profile placeholder with the profile the arguments
name; `AGENTIC_PROFILE` takes its place when it is set.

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
VERB='critique'
DEFAULT_PROFILE='default'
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
  --verb 'critique' --host "${AGENTIC_HOST:-claude}" --persona 'engineer' \
  --git-baseline-branch "$GIT_BRANCH" --git-baseline-head "$GIT_HEAD" \
  --status-digest "$STATUS_DIGEST" \
  --profile "${AGENTIC_PROFILE:-<profile from the arguments above — default ${DEFAULT_PROFILE}>}" \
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
<!-- pipeline:end critique-bootstrap -->

Non-empty `$ACTIVE` → append-on-resume:

<!-- pipeline:begin critique-resume -->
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

The profile reaches the block as a value a program reads, never as text you
fill into it (C133): `AGENTIC_PROFILE` when a dispatcher exported one (a
dispatched run, `/orchestrator:next`), else a file you write. When the
arguments name a profile and `AGENTIC_PROFILE` is unset or empty:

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

2. With your file-writing tool, not the shell, create `profile.txt` in that
   directory holding the profile alone, ending with one newline.

Then run the block with `TEXT_DIR` set to that directory, or empty when the
arguments name no profile (the verb's default) or `AGENTIC_PROFILE` names
one. The block takes the profile from `AGENTIC_PROFILE`, else from
`profile.txt` (empty: the verb's default; a directory without it stops the
block, so a profile you meant to write is never dropped), and checks it before
any write: one word of letters, digits, `.`, `_`, `:` and `-`, not starting with
`-`. Anything else stops it with nothing written, and the directory is kept
for the rerun once `profile.txt` is fixed. The block passes the profile to
`--profile` and into the phase note from its own variable, and releases the
directory once the append succeeded.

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
TEXT_DIR='<directory from step 1, or empty>'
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
VERB='critique'
case "$TEXT_DIR" in
  '<directory from step 1'*) echo "✗ TEXT_DIR is not set to the directory step 1 printed (empty when the arguments name no profile); nothing was written." >&2; exit 1 ;;
esac
[ -z "$TEXT_DIR" ] || [ -d "$TEXT_DIR" ] || { echo "✗ TEXT_DIR ($TEXT_DIR) is not a directory; nothing was written." >&2; exit 1; }
[ -z "$TEXT_DIR" ] || [ -f "$TEXT_DIR/profile.txt" ] || { echo "✗ profile.txt in TEXT_DIR ($TEXT_DIR) is missing; write it with the file tool (empty for the default), or leave TEXT_DIR empty. Nothing was written." >&2; exit 1; }
# C133 — the profile, a value read here, never text in the block: the
# dispatcher's AGENTIC_PROFILE, else profile.txt the agent wrote in TEXT_DIR,
# else empty (the verb's default). It is checked before any write, its
# alphabet spelled out (a bracket range follows the locale).
PROFILE="${AGENTIC_PROFILE:-}"
if [ -z "$PROFILE" ] && [ -n "$TEXT_DIR" ]; then
  PROFILE="$(cat "$TEXT_DIR/profile.txt")" || exit 1
fi
case "$PROFILE" in
  -*|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ The profile (AGENTIC_PROFILE, else profile.txt in TEXT_DIR) is not one word of letters, digits, '.', '_', ':' and '-', not starting with '-' (empty for the default); nothing was written." >&2; exit 1 ;;
esac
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
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" --verb 'critique' \
  --operation-dir "$OP_DIR" --open-operation verb \
  --profile "$PROFILE" \
  --phase-label "Phase 0: Resume into ${VERB}" \
  --phase-note "Resumed from prior verb. Profile=${PROFILE:-(default)}." \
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
# ADR-0059 Decision 10, item 1 — the append recorded the profile: no block,
# rerun or continuation reads the directory again (nothing when it is empty).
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
echo "OP_DIR=$OP_DIR"
# ADR-0068 Decision 5 — the results a verification step recorded, read
# against the tree as it is now; nothing when the workflow holds no request.
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" verify-results \
  --workflow-path "$ACTIVE" --current-tree true --format text \
  || echo "⚠ The verification results could not be read (the error is above); ${VERB} goes on without them." >&2
```
<!-- pipeline:end critique-resume -->

---

## Phase 1 — Execute critique

Follow the critique skill's command-invoked mode at
`${CLAUDE_PLUGIN_ROOT}/core/skills/critique/SKILL.md`. Profiles:

- (default) — standard parallel review of a recent change set
  (working tree or specific commit).
- `full-codebase` — adversarial audit of an entire area or codebase,
  with optional sub-focus (`security`, `performance`,
  `code-quality`, `debt`, `full`).

Profile selection: `--profile=<name>[:<sub-profile>]` on the command,
else inferred. Missing profile → default (recent diff). Unknown
profile → fallback to default with one-line warning.

<!-- pipeline:begin critique-long-checks -->
### Long checks (ADR-0068 Decision 5)

Sort the checks a change needs by the work they are expected to take:

- **Quick:** a few test files the change touches, expected to finish within
  minutes. Run them in the step, as always, and get them green first.
- **Long:** the whole test suite, a broad `npm test` (a directory, a glob,
  many files), any test file known to run long, and every mutation run
  (`npm run mutate`, and `npm run mutate:static` over every spec).

Where a long check runs depends on the session. The rules are in the skill
this command follows, `core/skills/critique/SKILL.md` § Long checks: what a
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
<!-- pipeline:end critique-long-checks -->

<!-- pipeline:begin critique-scope-prepare -->
### Review scope (document deliverables, C120)

Before the prompt is built, open this critique in the workflow's review
ledger. The block prints the critique's scope as JSON; keep its `ledger` and
`generation` for the close below (ADR-0063, amendment of 2026-10-14).

```bash
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A checkout git cannot read (a broken HEAD) is the script's to judge, and
# it falls back: the block hands it this directory instead of stopping.
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO_ROOT="$PWD"
# A fresh shell: the workflow is found again here, never carried from an
# earlier block. A failure (no workflow found, an older state.mjs without the
# subcommand, a workflow it cannot read) is no reason to stop the critique: it
# runs as it always has.
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")"
[ -n "$ACTIVE" ] && node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" critique-scope \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" \
  --profile '<profile, empty for the default>' \
  || echo '{"recorded": false, "mode": "full", "reason": "critique-scope-failed"}'
```

- `recorded: false`: the critique runs as it always has, and the close below
  is skipped. The deliverable is not a document — code, prose mixed with code
  or a file that is not a regular one, a change inside a fenced block
  (Markdown can execute), nothing changed since the workflow's baseline — or
  the ledger cannot vouch for it: a baseline that names no commit, a checkout
  it cannot read (a conflicted merge, HEAD moving, an index entry marked
  assume-unchanged or skip-worktree), a checkout on another
  branch, or the block's own failure (`reason` says which). A ledger an
  earlier critique of this workflow left is moved aside
  (`ledger_moved_aside`), so refine reads no findings this critique did not
  judge; on another branch it is left alone.
- `mode: full`: review the whole deliverable, as always. The first critique
  of a document is full, and so is every critique whose scope the ledger
  cannot vouch for: an operation in progress, HEAD or the baseline moved, a
  path added or removed, an edit after the last refine record, no refine
  recorded, a last critique with another profile, a target the ledger does
  not hold, an unreadable ledger, a critique since the last one that the
  ledger never recorded (`unrecorded-critique`: every `append --verb
  critique`, a lifecycle's critique phase included, notes a critique-run
  marker, an older release the `Phase 0: Resume into critique` heading, and
  the ledger counts them), or the
  tree the last critique reviewed no longer readable (`reason` names the
  first condition that failed). A full critique never leaves a finding open by scope: every
  CRITICAL and MAJOR it finds is refine's work.
- `mode: partial`: a profile other than the default. Review as that profile
  always has; its close judges only what it reports, resolves no finding it
  does not, leaves nothing open by scope, and is never the full critique a
  scoped one starts from. The `targets` are a refine's that no critique
  has judged yet: judge each one the lens covers; one it does not report
  stays open and stays a target.
- `mode: scoped`: build the prompt from the ensemble protocol's § Scoped
  re-check (Scoped review), and give local reviewers the same scope: the
  `passages` (each changed block's text now, and `before` it), the `targets`
  the last refine aimed at, and the other open `findings` with their ids.
  Review whether each target is resolved and whether the changed passages
  introduced a problem. A problem seen outside the passages is still reported,
  marked outside.

Whatever the mode, the JSON also names this critique's convergence `round`
(C176, ADR-0063 amendment of 2026-11-09): a recorded critique's is the
ledger's closed critiques plus one; with no ledger it is the critique cap's
count with this run in it (`rounds`, against `limit`). From round 2, sort each
MAJOR finding by the path it lies on: on a frequent, natural path it is
refine's work as before; on a rare one (a hand-made file, a gap of the same
class as one already recorded, a special layout) it is deferred as a known
limit, its severity kept. A CRITICAL, a recurring finding, a contested one
(a peer conflict), one a veto gate raised and a refine-cap known limit this
critique reopened are never deferred. With a ledger
the close below decides each deferral; with none (`recorded: false`, a code
deliverable) the note applies the same rule, listing such a finding under
`### Known limits (deferred)` instead of handing it to refine.

At the subtask's critique cap under an autopilot run (`rounds` with this run
reaching `limit`, the owner's grants included; ADR-0072 Decision 2) the path
no longer matters: every MAJOR left open is deferred as a known limit, its
severity kept, and the critique ends as a clean one does. The close below
defers them in the ledger itself, carried, ambiguous and left-open ones
included; with no ledger the note lists each under `### Known limits
(deferred)` by its stable id and `critique-findings.json` records it
`deferred`. A CRITICAL, a recurring, a contested and a veto finding, and a
refine-cap known limit this critique reopened, still are never deferred: one
left open ends the critique on `critique-cap`.
<!-- pipeline:end critique-scope-prepare -->

### Ensemble dispatch — Review (default) or Adversarial-scan (full-codebase)

The prompt, and each local reviewer's, carries the deliverable's Known
limits list, read with `known-limits-list` after the review scope and before
any reviewer, local or peer, is launched: §
Known limits in review prompts of `core/skills/_shared/references/ensemble-protocol.md`
says how to build it, the `REOPEN` line a reviewer returns, and how the
synthesis records a reopening (ADR-0073 Decision 5, item 6).

Build the prompt per the matching ensemble-protocol section:
- default profile → `core/skills/_shared/references/ensemble-protocol.md`
  § Review
- `full-codebase` → § Adversarial-scan (with the sub-focus narrowing)

The block dispatches `review`, the default profile's point type: for
`--profile=full-codebase`, with or without a sub-focus, set
`ENSEMBLE_TYPE='adversarial-scan'` in it before running it, and build the
prompt from § Adversarial-scan.

Run this block **as a host background task** — on Claude, the Bash tool's
`run_in_background` — never with a trailing `&`: the host then tracks the
task and notifies you when the runner exits (ADR-0063 D5; a shell `&` would
detach the runner where neither you nor an autopilot host can wait for it).

<!-- pipeline:begin critique-dispatch -->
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
ENSEMBLE_TYPE='review'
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
  --workflow-path "$ACTIVE" --phase 'critique' \
  --host "${AGENTIC_HOST:-claude}" --cwd "$REPO_ROOT" \
  --ensemble-type "$ENSEMBLE_TYPE" --run-id "$RUN_ID" \
  "$@" \
  > "$PROMPT_FILE.run.json" 2> "$PROMPT_FILE.err"
```
<!-- pipeline:end critique-dispatch -->

Local agents (orchestrator side): default profile spawns review-style
agents (correctness, conventions, simplicity, security, etc.) per
`core/skills/_shared/references/agent-taxonomy.md`. `full-codebase` spawns
adversarial-mindset agents.

The background command's stdout is the small runner JSON result
(`envelope_path`, `stdout_path`, `stderr_path`, `handle_path`); the raw
peer output stays in the peer-run ledger. Synthesize per AGREED /
LOCAL-ONLY / PEER-ONLY / CONFLICT. Findings get severity ratings (CRITICAL / MAJOR / MINOR /
SUGGESTION) per the critique SKILL's contract.

<!-- pipeline:begin critique-scope-close -->
### Review ledger close (document deliverables, C120)

When `critique-scope` recorded this critique (`recorded: true`), close it
after the synthesis and before Phase 2, whatever the verdict. Make a new
private directory for the findings, and note the path it prints:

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

Write the findings there with your file-writing tool, not the shell, as
`findings.json`:

```json
{"findings": [
  {"id": "G1-F2", "verdict": "resolved"},
  {"id": "NEW", "severity": "MAJOR", "location": "docs/x.md:12-14",
   "text": "what is wrong and why", "scope": "outside"}
]}
```

Every synthesized finding is there: a new one as `NEW` with its severity
(CRITICAL, MAJOR, MINOR or SUGGESTION), its location as `path:line` or
`path:start-end` in the current text, the path as the artifact set spells
it, its text, and in a scoped critique `scope` `in` or `outside` the passages
(a location in a passage is in, whatever the mark, and a finding with no
location, or one on a path the artifact set does not hold, counts in); a ledger
finding judged again by its id, with `verdict` `resolved` or `unresolved`. In a scoped critique every
target needs one verdict: a target with none, or with two, stays open.
From round 2 (C176), a MAJOR on a rare path carries `defer`, its known limit
in one line (`"defer": "only a hand-made file reaches it"`); a finding a peer
contested carries `conflict: true`, and one a veto gate raised `veto: true`,
which stay on it for every later critique. A finding the ledger holds as a
refine-cap known limit (its entry in `critique-scope`'s `findings` carries
`limit`, the id `K-<n>` of the document's Known limits section) stays one
when you restate it; to show the limit wrong, judge it with
`"reopen": {"limit": "<its limit>", "why": "<one line>"}`, naming that id (a
CRITICAL report, or `veto` or `conflict`, reopens it too).
A reviewer names a limit by its qualified id (`<path>#K-<n>`, from
`known-limits-list`, the ensemble protocol's § Known limits in review
prompts): the finding is that entry's `ledger_finding`, and `limit` its K-id
without the path. Never match a reopening by the K-id alone: two documents
may each hold one.
Once the close has recorded them,
the block releases the directory (ADR-0059 Decision 10); a refusal keeps it,
so the fixed file can be run again.

```bash
TEXT_DIR='<directory holding findings.json>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A checkout git cannot read (a broken HEAD) is the script's to judge, and
# it falls back: the block hands it this directory instead of stopping.
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO_ROOT="$PWD"
# A fresh shell: the workflow is found again here, never carried from an
# earlier block. A refusal, or no workflow found, records nothing and is no
# reason to stop the critique: the fallback below says so, and the bullets say
# what follows.
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")"
CLOSE_RC=1
if [ -n "$ACTIVE" ]; then
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" critique-close \
    --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" \
    --host "${AGENTIC_HOST:-claude}" \
    --ledger '<ledger from critique-scope>' \
    --generation '<generation from critique-scope>' \
    --findings-file "$TEXT_DIR/findings.json" \
    && CLOSE_RC=0
fi
[ "$CLOSE_RC" -eq 0 ] || { echo '{"closed": false, "reason": "critique-close-refused"}'; exit 0; }
# ADR-0059 Decision 10, item 1 — the close recorded the findings: no block,
# rerun or continuation reads the directory again.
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

When the close succeeded, reconcile the document's Known limits section
(ADR-0073 Decision 5 item 1, amendment of 2026-12-13), bound to the ledger
and generation the close recorded: a known limit the close reopened or
resolved leaves the section before any commit or handoff, and with nothing
to take out the block writes nothing.

```bash
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO_ROOT="$PWD"
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")"
[ -n "$ACTIVE" ] || { echo '{"reconciled": false, "reason": "no-active-workflow"}'; exit 1; }
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" known-limits-reconcile \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" \
  --host "${AGENTIC_HOST:-claude}" \
  --ledger '<ledger from critique-scope>' \
  --generation '<generation from critique-scope>' \
  || { echo '{"reconciled": false, "reason": "known-limits-reconcile-refused"}'; exit 1; }
```

The close prints the disposition and the reconcile what it took out; Phase 2
follows them:

- The note's `### Findings` gives each finding its ledger id, and a
  `### Critique scope` section states the mode, its reason and the
  generation. Findings in `left_open` go under `### Left open`: new findings
  other than CRITICAL that a scoped critique saw outside the passages, the
  owner's to weigh when the work lands, never refine's.
- `deferred_now` are the findings this close deferred: they go under
  `### Known limits (deferred)`, each with its id, severity and known limit,
  and are no refine work. `deferral_refused` names each deferral asked for
  and refused, with its reason (`round`, `critical`, `not-major`,
  `recurring`, `veto`, `conflict`, `ambiguous` or `reopened`, a refine-cap
  limit this close reopened): that finding stays open, refine's work. A later
  critique that does not report a deferred finding leaves it deferred; one
  that reports it with no `defer` opens it again, except a refine-cap known
  limit (a `K-<n>` of the document's Known limits section), which a
  restatement leaves deferred at its severity and only a `reopen` naming its
  id, a CRITICAL report or a `veto` or `conflict` flag opens.
- `at_cap: true` (under an autopilot run, the subtask's critique cap reached,
  ADR-0072 Decision 2): the close deferred every MAJOR it could, whatever its
  path, carried, ambiguous and left-open ones included, each with the
  deferral asked for or a limit drawn from the finding, listed in
  `deferred_at_cap` (and in `deferred_now`). Each goes under `### Known
  limits (deferred)` too. What stays open at the cap is a CRITICAL, a
  recurring, contested or veto finding, or a refine-cap limit this close
  reopened, which ends the critique on `critique-cap`; with nothing open it
  ends with `commit`.
- `limits_reopened` and `limits_resolved` name the refine-cap known limits
  this close reopened (open again, refine's work, never deferred by this
  close) or resolved; the reconcile's `deferrals` lists each pending
  refine-cap deferral it applied or withdrew, and `removed` the ids it took
  out of each document's section (only entries whose text a refine-cap
  decision's write changed and that still read as it wrote them: a MINOR or
  already-deferred entry beside them stays, and one rewritten since is kept
  and named in `failed`). `lapsed` names each
  limit whose entry the section no longer shows as decided (gone, or its
  severity or statement rewritten): its finding is open again, refine's work,
  so the critique does not end clean. `reconciled: false` (exit 1): the close
  stands, but a section could not be reconciled (`failed` names each
  document and why), a limit lapsed, the ledger is no longer the one the
  close named, or the error is above: fix what it names and run
  `known-limits-reconcile` again before Phase 2. `removals_held` names why
  no removal was decided (a critique open or unrecorded, exit 1): close that
  critique, and its reconcile removes them.
- Under an autopilot run the reconcile is bound and judges as it does
  interactively, and writes nothing: `failed` (exit 1) names what it could
  not read. When a refine-cap limit made interactively was reopened or
  resolved and its entry still shows, or its entry no longer shows as
  decided (`owner_gate: known-limits-outstanding`, its `outstanding` and
  `lapsed` entries, exit 1), the block stops there, before Phase 2: the
  critique goes no further under the run, and the owner reconciles the
  section interactively.
- `converged: true` (no CRITICAL or MAJOR open in the ledger) puts the
  proposal on the commit route only when nothing else this runbook names
  stands in the way: a `conflict` verdict still ends on its gate first, and a
  persona's own conditions (a veto, a gate verdict, a required re-render)
  still hold. Otherwise refine's work is `carry`, every CRITICAL and MAJOR
  open in the ledger, targeted before or not.
- `closed: false`: the close refused (its error is above) and recorded
  nothing. It refuses when the checkout no longer holds the tree the critique
  reviewed, or the ledger was replaced since the critique opened: run
  `critique-scope` again and review what is there now. A
  finding id the ledger does not hold, or a malformed finding, refuses too;
  fix the file and run the block again. A critique left unclosed counts as a
  full one the ledger did not record: every CRITICAL and MAJOR it found is
  refine's work, nothing is left open by scope, and it never converges by
  the ledger. Until a later critique closes, the ledger vouches for nothing:
  `review-status` reads no ledger, `refine-record` records nothing, and the
  next critique is full.
<!-- pipeline:end critique-scope-close -->

---

<!-- pipeline:begin critique-finalize-heading -->
## Phase 2 — State finalize
<!-- pipeline:end critique-finalize-heading -->

<!-- pipeline:begin critique-finalize -->
The phase note this step records — fill in every `<…>`. When no run launched
(the verb ran local-only, so no dispatch ran; a run whose
companion is missing did launch, and settles `failed`), its first heading reads
`### Ensemble skipped: critique (profile=<profile>) (local-only)` instead, and the synthesis
is local-only:

```markdown
### Ensemble launched: critique (profile=<profile>) at <iso-utc>

### Ensemble synthesis: critique (profile=<profile>) verdict=<agreed|concerns|conflict>

<AGREED / LOCAL-ONLY / PEER-ONLY / CONFLICT breakdown>

### Findings

<severity-grouped findings: CRITICAL / MAJOR / MINOR / SUGGESTION>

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
   Refine to address findings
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

A synthesis verdict of `conflict` ends this verb on its conflict gate,
`peer-conflict`, with a bounded consensus round proposed before the
owner decides (ADR-0067 Decision 8). The proposal's `selected_next` is the
owner decision, after a bounded consensus round; its `rejected_alternatives`
include "the owner decides now", with the reason for this case (what the two
positions leave unweighed that a round between the peers would weigh); and its
`next_command` is `/runtime:consensus plan --task-file <the task file> --peers
claude,codex --max-rounds 2`, two rounds at most. In the phase note the task
file is spelled from the state root,
`.agentic-plugins/state/engineer/consensus/<workflow id>.<run id>.md`; the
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

In a critique with interactive continuation on (`interactive_continue`
`local` or `land`; not under an autopilot run), the settle counts the round
in the workflow's interactive critique count, and the block then judges it
at the interactive cap with `state.mjs critique-cap-dispose` (ADR-0074
Decision 4, item 1), after the settle and before the phase note, on the
findings file `critique-findings.json` in the text directory (the shape
above; for a document, none: the review ledger generation `critique-close`
closed, which at the cap has already deferred every open MAJOR it may, the
round taken as counted). Below the cap it goes on.
It records the round's outcome there, so a flagged finding or a CRITICAL
stays protected in the rounds after.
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
form: `--next-step-kind` `verb` (with `--next-step-verb`), `commit`
(`/engineer:commit` commits the change, or closes the workflow when there is
none) or `done`, each closing the workflow `summary-complete`.
Under an autopilot run it records the next step only and leaves the terminal
marker for `/engineer:commit`, the only command that closes a workflow
there (`core/skills/_shared/references/autopilot-mode.md`).
End instead with an owner gate when the owner must judge, with the judgment
under the gate's heading in the note:

- `peer-conflict` (the `Ensemble synthesis` heading, anchor
  `ensemble-synthesis`): the synthesis verdict is `conflict`; the block's
  conflict branch records it with the run id, and the owner rules on the
  contested items, then clears it with `awaiting-owner-clear --gate
  peer-conflict --resolution-file <the ruling's file>` and the next step,
  the ruling written with the file-writing tool.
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
ATTEMPT_TYPE='review'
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
  recurring-finding) [ 'critique' != refine ] || OWNER_GATE_ANCHOR=recurring-finding ;;
  decide-conflict) [ 'critique' != decide ] || OWNER_GATE_ANCHOR=ensemble-synthesis ;;
  critique-cap) [ 'critique' != critique ] || OWNER_GATE_ANCHOR=critique-cap ;;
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
KEPT_ID="$(node -e 'const [rec,id,w,ph]=process.argv.slice(1);const fs=require("fs"),p=require("path");const good=(v)=>typeof v==="string"&&(v===""||/^[A-Za-z0-9._:-]+$/.test(v)&&!v.includes(".."));const same=(a,b)=>{try{return fs.realpathSync(a)===fs.realpathSync(b)}catch{return p.resolve(a)===p.resolve(b)}};let m,has=true;try{m=JSON.parse(fs.readFileSync(rec,"utf8"))}catch(e){if(!(e&&e.code==="ENOENT"))process.exit(7);has=false}if(has&&(!m||!good(m.run_id)||m.phase!==ph||typeof m.workflow_path!=="string"||!same(m.workflow_path,w)))process.exit(7);if(has&&m.run_id!==id){process.stdout.write(m.run_id);process.exit(3)}if(!has){try{fs.writeFileSync(rec,JSON.stringify({run_id:id,workflow_path:w,phase:ph})+"\n")}catch{process.exit(8)}}process.stdout.write(id);process.exit(0)' "$TEXT_DIR/finalize-run.json" "$RUN_ID" "$ACTIVE" 'critique')"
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
[ "$NEXT_STEP_KIND" != verb ] || DETAIL_VERB='refine'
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
HOLD="$(printf '%s' "$WF_JSON" | node -e 'let s="";process.stdin.setEncoding("utf8");process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const [w,ph,g,run,v]=process.argv.slice(1);const fs=require("fs"),p=require("path");let o;try{o=JSON.parse(s)}catch{process.exit(1)}if(o===null||typeof o!=="object")process.exit(1);const safe=(id)=>/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id);const named=(id)=>id===""?"(no id)":id;if(o.awaiting_owner_gate===g){const gr=typeof o.awaiting_owner_run_id==="string"?o.awaiting_owner_run_id:"";if(gr===""||run!==gr||v!=="conflict")process.stdout.write("gate "+named(gr));process.exit(0)}const held=(Array.isArray(o.ensemble_results)?o.ensemble_results:[]).filter((e)=>e&&e.phase===ph&&e.verdict==="conflict").map((e)=>typeof e.run_id==="string"?e.run_id:"").filter((id)=>!(safe(id)&&typeof o.workflow_id==="string"&&fs.existsSync(p.join(p.dirname(p.dirname(w)),"consensus",o.workflow_id+"."+id+".resolved.md"))));if(held.length===0||(v==="conflict"&&run!==""&&held.includes(run)))process.exit(0);const owner=held.find((id)=>!safe(id));process.stdout.write(owner===undefined?"conflict "+held[0]:"owner "+named(owner))})' "$ACTIVE" 'critique' 'peer-conflict' "$RUN_ID" "$VERDICT")" \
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
# A conflict ends on its own gate, bound to its run: an owner gate named
# beside it would be dropped by the conflict branch.
[ -z "$OWNER_GATE" ] || [ "$VERDICT" != conflict ] \
  || { echo "✗ OWNER_GATE is $OWNER_GATE, but VERDICT is conflict: a conflict ends on its own gate, bound to its run. Leave OWNER_GATE empty; nothing was written." >&2; exit 1; }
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
if [ 'critique' = critique ] && grep -q -e "'critique-outcome-check'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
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
if [ 'critique' = critique ] && [ -z "$OWNER_GATE" ] && [ "$VERDICT" != conflict ]; then
  CAP_FINDINGS=''
  if [ -e "$TEXT_DIR/critique-findings.json" ] || [ -L "$TEXT_DIR/critique-findings.json" ]; then
    CAP_FINDINGS="$TEXT_DIR/critique-findings.json"
  fi
  if [ -n "$VERIFY_FORM" ]; then
    set -- --request-file "$VERIFY_FILE"
  elif [ "$NEXT_STEP_KIND" = verb ]; then
    set -- --next-step-kind verb --next-step-verb 'refine'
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
  --host "${AGENTIC_HOST:-claude}" --phase 'critique' --run-id "$RUN_ID" \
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
if [ 'critique' = critique ] && [ -z "${OWNER_GATE:-}" ] && [ "$RECORDED" != conflict ] && [ -z "${AGENTIC_AUTOPILOT:-}" ] \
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
  --phase-label 'Phase 1: Critique (synthesized)' \
  --phase-note-file "$TEXT_DIR/note.md" \
  --current-phase phase-2-presented \
  --next-action-file "$TEXT_DIR/next-action.txt" \
  --event updated || exit $?

# ADR-0074 Decision 5, item 2 (C1): the file next-step-detail-check read, with
# its digest, for the last write's verb form ("$@"; nothing without a file).
set --
[ -z "$DETAIL_SHA" ] || set -- --next-step-detail-file "$DETAIL_FILE" --next-step-detail-sha256 "$DETAIL_SHA"

if [ "$RECORDED" != conflict ]; then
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
    --staged-run-id "$RUN_ID" --staged-attempt-key "$TEXT_DIR" --staged-attempt-type "$ATTEMPT_TYPE" \
    --next-action-file "$TEXT_DIR/next-action.txt" \
    --next-step-kind verb --next-step-verb 'refine' \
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
      --staged-run-id "$RUN_ID" --staged-attempt-key "$TEXT_DIR" --staged-attempt-type "$ATTEMPT_TYPE" \
      --next-action-file "$TEXT_DIR/next-action.txt" \
      --next-step-kind verify --next-step-confidence "$CONFIDENCE" \
      --verify-request-file "$VERIFY_FILE" || exit $?
  fi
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
    --operation-dir "$OP_DIR" \
    --staged-run-id "$RUN_ID" --staged-attempt-key "$TEXT_DIR" --staged-attempt-type "$ATTEMPT_TYPE" \
    --next-action "Owner decision, after a bounded consensus round: $PROPOSED" \
    --next-step-kind owner-decision --next-step-confidence "$CONFIDENCE" \
    --owner-gate 'peer-conflict' --owner-gate-anchor ensemble-synthesis \
    --owner-gate-run-id "$RUN_ID" || exit $?
  echo "→ Proposed, for the owner to run before deciding: $PROPOSED" >&2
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
<!-- pipeline:end critique-finalize -->

---

## Autopilot mode (ADR-0063, Claude only)

When Phase 0's preflight printed the autopilot banner, this command follows
`${CLAUDE_PLUGIN_ROOT}/core/skills/_shared/references/autopilot-mode.md`,
which holds the rules in full (the preflight prints nothing interactively, and
none of this applies then). What this command does with them:

- **Ceremony gates auto-pass.** Present in batch, and proceed with the
  recommended option instead of asking.
- **Refine carries CRITICAL and MAJOR findings only** — the default rule; the
  MINOR / SUGGESTION pick the user makes interactively is skipped. From the
  subtask's second critique (the `round` critique-scope prints), a MAJOR on
  a rare path (a hand-made file, a gap of the same class, a special layout)
  is deferred as a known limit instead (§ Review ledger close; with no ledger
  the note lists it under `### Known limits (deferred)`); a CRITICAL, a
  recurring, contested or vetoed finding never is (C176, ADR-0063 amendment
  of 2026-11-09).
- **The critique cap** (C176). A subtask gets at most `limit` critique rounds
  (3 by default; critique-scope prints `rounds` and `limit`). Phase 2's block
  checks the cap before settle, with the next step it will write
  (`NEXT_STEP_KIND`, or the verify request's `on_pass`) and the findings it
  reads (`critique-findings.json`, or the review ledger for a document). At
  the cap (ADR-0072 Decision 2) every MAJOR left open is deferred as a known
  limit, whatever its path, with its severity kept: `state` `deferred` with
  its one-line `limit` in `critique-findings.json`, and the same finding ids
  under `### Known limits (deferred)` in the note (for a document,
  `critique-close` at the cap has deferred them in the ledger). The critique
  then proceeds to commit as a clean one does (`NEXT_STEP_KIND=commit`, or a
  verify request whose `on_pass` is commit). A CRITICAL, a recurring finding,
  one a peer contested and one a veto gate raised are never deferred: with
  any of them open, unless the verdict is `conflict` (its own gate keeps
  precedence), end on the owner gate `critique-cap`, with the open findings
  under the heading `### Critique cap reached` and `OWNER_GATE=critique-cap`.
  The check refuses another round at the cap, and a commit with such a
  finding, an undeferred MAJOR or no findings it can read. How a round is
  counted and the owner's two exits (more rounds, or the open findings
  accepted as known limits): `autopilot-mode.md` § Critique convergence.
- **A CONFLICT is the owner's.** When the synthesis verdict is `conflict`, do
  not pick a side: Phase 2's block takes its conflict branch, which writes the
  contested items as the consensus task file and records the `peer-conflict`
  gate (anchor `ensemble-synthesis`) with the run id; it does so
  interactively too (ADR-0067 Decision 8). The driver halts on the gate, and
  its report carries the bounded consensus round proposed for the owner;
  nothing runs it.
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

## Multi-axis lens at a 2+-branch point (ADR-0029 §2)

If executing this verb surfaces a **genuine 2+-branch decision point**
— two viable remediation directions, or two severity reads of the same
finding, or a non-neutral `selected_next` with 2+ candidates in the
proposal below — surface a **compact multi-axis lens** comparing the
branches across the resolved decisive axes (본질/근본 essence/foundation)
+ supporting axes, instead of a flat list. Resolve the sized axis set
from the shared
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

Output the severity-grouped findings and one of:

- `✓ Critique complete.` + count by severity.
- `✓ Critique complete (no significant findings).` — when no
  CRITICAL or MAJOR surfaced. The artifact is in good shape.

Then emit the **Active Next-Action Proposal** the phase note above carries
(per `core/skills/_shared/references/entry-routing-contract.md`
§ Active Next-Action Proposal), instead of a fixed next verb.

Typical `selected_next` candidates for critique:
`/engineer:refine` to address selected findings (typically CRITICAL +
MAJOR; the user picks which MINOR / SUGGESTION items to include — under
autopilot, CRITICAL + MAJOR only, with no pick) — or
`commit` when no significant findings surfaced and the artifact is in good
shape. The routing table is the fallback only when evidence is genuinely
neutral — do not end with a hardcoded "next: X". When `selected_next` is
`engineer:decide`, also name the decision size
(`--size=minor|standard|major`) per the contract.

Always include the workflow path:

```
Workflow: <absolute path to workflow .md file>
```

<!-- pipeline:begin critique-completion-footer -->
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
<!-- pipeline:end critique-completion-footer -->
