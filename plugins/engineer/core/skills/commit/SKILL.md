---
name: commit
description: "Commits the change a verb-chain engineer workflow produced, or closes the workflow without a commit when the last verb said the work needs none — the engineer plugin's commit meta skill (ADR-0063 D3, over the ADR-0028 Phase 7 driver). A workflow-continuity meta operation, not a cognitive verb and not a lifecycle macro. Use after /engineer:compose or /engineer:refine (or another verb) recorded next_step commit or done. Trigger phrases include 'commit this workflow', 'commit the change', 'close without a commit', '커밋', '작업 커밋', '변경 없이 닫기'. /engineer:start workflows keep their own Phase 7."
---

# Commit (engineer persona, meta skill)

The `commit` meta skill ends a **verb-chain** workflow — one built with the
six verbs rather than `/engineer:start` — in one of two ways
([ADR-0063](../../../../../docs/adr/0063-autopilot-fresh-session-driver.md) D3):

- **commit**: the staging set is the workflow's `commit_manifest`
  intersected with the changes, split per release-please package
  ([ADR-0016](../../../../../docs/adr/0016-cross-package-commit-splitting.md)),
  committed with conventional subjects, then the post-commit gates, the note
  to a parent macro (P10) and `set-terminal commit-complete` — the
  [ADR-0028](../../../../../docs/adr/0028-engineer-phase7-commit-automation.md)
  §Layer-3 driver `scripts/phase7-commit.mjs`, unchanged;
- **no-changes close**: the last verb recorded `next_step_kind: done`,
  nothing was committed since the workflow began, and nothing is left to
  commit. The workflow is written `close-complete` with the terminal marker
  and archived, with no commit.

Neither completes a macro subtask. A committed subtask stays in progress
until its pull request merges and `/orchestrator:done` records the merge
commit ([ADR-0062](../../../../../docs/adr/0062-subtask-completion-recorded-at-landing.md));
a closed one is recorded with `/orchestrator:done <subtask> --no-commit` and a
reason.

It is a **meta skill** per [ADR-0022](../../../../../docs/adr/0022-engineer-meta-skill-category.md)
(ADR-0010 §3 cascade): no cognitive activity, no phase sequencing, and no
workflow bootstrap. It needs an active verb-chain workflow on the current
branch and refuses an `/engineer:start` workflow, whose Phase 7 commits it.

---

## Host availability

<!-- pipeline:begin commit-host-availability -->
| Operation | Claude | Codex |
|-----------|--------|-------|
| `phase7-commit.mjs --mode plan` / `execute` / `close` | `--host claude` | `--host codex` — the same driver and on-disk state; the host flag records write provenance and spells the `/orchestrator:done` pointer (`$orchestrator:done` on Codex) |
| `state.mjs autopilot-preflight` (mode + pending owner gate) | Yes | Yes — reports a pending gate the same way; there is no autopilot run on Codex, so it never prints the banner there |
| `phase7-commit.mjs --mode autopilot` (the whole step, decided in code) | Yes, only under an autopilot run (`AGENTIC_AUTOPILOT`) | No — autopilot mode is Claude-only (ADR-0063 D9); ignore it on Codex |
| Stop-hook archive after a commit | Yes — at the end of the committing turn when every gate passes | Once the plugin hooks are enabled and `/hooks`-trusted; otherwise `$engineer:resume` archives by hand |
<!-- pipeline:end commit-host-availability -->

---

## Claude/Codex command resolution

<!-- pipeline:begin commit-command-resolution -->
| Concern | Claude | Codex |
|---------|--------|-------|
| Plugin root | Each shell block of the Claude command sets `$CLAUDE_PLUGIN_ROOT` first: from `AGENTIC_ENGINEER_ROOT` when set, else from the plugin path Claude Code writes into the command body when it loads it, else from the newest release (`X.Y.Z`) under `~/.claude/plugins/cache/agentic-plugins/engineer/` | For a mentioned `engineer` skill, the plugin directory that contains it (inside `$engineer:start`, the mentioned skill is `start`, which runs the six verb skills in place): Codex injects a mentioned skill with its absolute path (`<path>…/core/skills/<skill>/SKILL.md</path>`), and dropping `/core/skills/<skill>/SKILL.md` from it leaves the root, which holds `.codex-plugin/plugin.json`. If that path is no longer in context, for example after compaction, a new mention of the skill supplies it again. With the default Codex home and the `agentic-plugins` marketplace added from Git, the root is `~/.codex/plugins/cache/agentic-plugins/engineer/<version>`, the versioned copy Codex loads skills from, and `~/.codex/.tmp/marketplaces/agentic-plugins/plugins/engineer` is the marketplace checkout, which tracks the repository's `main` branch, not that copy. |
| Entry path | `/engineer:commit` | `$engineer:commit` — this SKILL.md is the runbook |
| `--host` | `claude` | `codex` |

Every block below is the Claude command's block, with `<plugin-root>` for the
plugin root and `<claude|codex>` for the host, and resolves the workflow
again: a shell variable does not outlive a Bash call.
<!-- pipeline:end commit-command-resolution -->

---

## Phase 0 — Resolve the workflow and the mode

<!-- pipeline:begin commit-phase-0 -->
```bash
PERSONA='engineer'
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
GIT_BRANCH="$(git branch --show-current)"
if [ -z "$GIT_BRANCH" ]; then
  echo "✗ Detached HEAD detected — ${PERSONA} workflows are anchored to a branch (ADR-0018 §sub-2)." >&2
  exit 1
fi
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
if [ -z "$ACTIVE" ]; then
  echo "✗ No active ${PERSONA} workflow on $GIT_BRANCH — nothing for /${PERSONA}:commit to commit or close." >&2
  exit 1
fi
# The read is checked on its own: a read that fails stops the block, whatever
# it printed, before the type is parsed.
WF_JSON="$(node "<plugin-root>/scripts/state.mjs" read --workflow-path "$ACTIVE")" || exit $?
WORKFLOW_TYPE="$(printf '%s' "$WF_JSON" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{process.stdout.write(JSON.parse(d).workflow_type||"verb-chain")}catch{process.exit(1)}})')" || exit 1
if [ "$WORKFLOW_TYPE" = "start" ]; then
  echo "✗ $ACTIVE is an /${PERSONA}:start workflow; its own Phase 7 commits it — continue it with /${PERSONA}:start." >&2
  exit 1
fi
# ADR-0063 D4 — prints nothing in interactive mode; this command's autopilot
# rules under an autopilot run; exits 1 under autopilot when an owner gate is
# set; prints a pending gate for the owner otherwise.
node "<plugin-root>/scripts/state.mjs" autopilot-preflight \
  --workflow-path "$ACTIVE" --host <claude|codex> --surface commit || exit $?
echo "Workflow: $ACTIVE"
```

- The block stops, with the reason, on a detached HEAD, on a branch with no
  active workflow, and on a `/engineer:start` workflow (`workflow_type:
  start`), whose own Phase 7 commits it; a workflow it cannot read stops it
  too.
- The preflight printed the **autopilot banner** (Claude only) → run the
  command's Autopilot block (the plan, a subject file per commit, then
  `phase7-commit.mjs --mode autopilot`) and report its `action`; that is the
  whole step. It commits only when the staging set is fully implied, the
  workflow began on a clean tree and nothing is pre-staged; otherwise it
  stops at the `staging-set` owner gate. A subject whose type or scope does
  not fit its change is refused, writing nothing (ADR-0028 §P6).
- It printed a pending **`staging-set`** gate → the owner has to confirm
  the staging set an autopilot run stopped on.
  Continue with Phase 1 and clear the gate in Phase 2 once they do.
- It printed **any other** pending gate → stop and put it to the user; that
  gate is resolved by the surface the notice names. Execute and close refuse
  while any owner gate is set.
<!-- pipeline:end commit-phase-0 -->

---

## Phase 1 — Plan

<!-- pipeline:begin commit-plan -->
```bash
PERSONA='engineer'
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
node "<plugin-root>/scripts/phase7-commit.mjs" --mode plan \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host <claude|codex>
```

The plan is informational: execute and close re-derive everything.

Each confirmation this phase asks for (a close without a commit, the staging
set and its subjects) is a stop that prints no footer: it carries the
`session` field (`same`: the user is deciding now;
`core/skills/_shared/references/entry-routing-contract.md` § Session advice).

- **`branch: no-changes`** — `no_changes.path` says what a clean tree means
  here. The same classifier runs in execute and close, so it is what they
  will do:
  - `recovery`: commits carrying this workflow's `Workflow-ID:` trailer
    landed and cover the manifest, but the run that made them stopped before
    its terminal write. Phase 2 finishes it with no subject.
  - `close`: nothing was committed since the workflow began, and the last
    verb recorded `next_step_kind: done`. Confirm with the user
    ("Recommended: close without a commit. Proceed?"), then Phase 3.
  - `blocked`, with `no_changes.reason`:
    - `partial-commit` — marked commits that do not cover the manifest;
    - `unmarked-commits` — HEAD moved with no marked commit;
    - `ambiguous-trailer` — a commit since the baseline names this
      workflow's id, but not as exactly `Workflow-ID: <id>` in its last
      paragraph's trailer block: check that commit and recover or close by
      hand;
    - `next-step-not-done` — nothing moved, but the last verb did not say
      the work needs no commit;
    - `no-baseline` — HEAD or the baseline could not be read;
    - `git-probe-failed` / `status-not-clean` — `git status` failed, or
      still reports a change the change list does not (a staged change the
      working tree reverted): a clean tree is proven, not inferred;
    - `start-workflow` — a `/engineer:start` workflow is never closed here.

    Report it and stop; nothing is written. A close never follows a commit
    of this workflow's, and a recovery never follows an empty history.
- **Otherwise** present the staging set and each
  `commits[].suggested_subject` for accept / edit / cancel, as
  `/engineer:start` Phase 7 does:
  - `ask_user: true` → also confirm the staging set: the intersection only
    (default), specific `extras` opted in, or the whole working tree.
  - `requires_split: true` → the change spans release-please packages, so it
    becomes one commit per package (ADR-0016). A split needs one subject per
    commit; a single `--subject-file` is refused.
  - `subject_rule` set (the repository's release-please configuration names
    packages) → the commit's subject takes one of its `allowed_types` and, for
    a package commit, one of its `scopes`; check an edited subject against it
    before execute. Execute warns on one that does not fit, commits it as
    given, and prints the corrected subject: pass the warning and the
    corrected subject to the user (ADR-0028 §P6, note of 2026-11-04).

When the plan's `review_binding.hold` is set, the change does not compare with
its reviews: show that line, and when `review_binding.state` is `different`,
review it again (execute refuses it) unless the owner accepts it (`state.mjs
review-binding-accept`), ADR-0069 Decision 3.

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
  batch back, in `/engineer:refine`; no decision of the owner's lifts it. When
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
<!-- pipeline:end commit-plan -->

---

## Phase 2 — Commit

<!-- pipeline:begin commit-staging-clear -->
If a `staging-set` gate was pending and the user has confirmed the set:

```bash
PERSONA='engineer'
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
node "<plugin-root>/scripts/state.mjs" awaiting-owner-clear \
  --workflow-path "$ACTIVE" --host <claude|codex> --gate staging-set \
  --next-action "Commit the confirmed staging set with /${PERSONA}:commit" \
  --next-step-kind commit --next-step-confidence HIGH || exit $?
```

The clear records the owner's resolution with the next step `commit` and its
next action in the same write, so a commit that fails afterwards leaves
neither the `owner-decision` the gate had recorded nor the gate's
`Owner: confirm the staging set …` next action.
<!-- pipeline:end commit-staging-clear -->

<!-- pipeline:begin commit-execute -->
Then commit.

An edited subject reaches the driver as a file, never in the block: in shell
source a quote, `$` or backtick of it would be read as code (ADR-0059,
amendment of 2026-10-10). When the user edited a subject or a body:

1. Create a private directory for them, and note the path it prints:

   ```bash
   # Step 1: a private text directory, marked so that the step that reads it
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

2. With your file-writing tool, not the shell, write each edited subject
   there, one line ending with one newline: `subject.txt`, or
   `subject-<n>.txt` per commit of a split.

Then run the block with `TEXT_DIR` set to that directory, or empty when the
user accepted every suggestion and none was made. Once the driver succeeds the
block releases it (ADR-0059 Decision 10); a failure keeps it for the rerun.

```bash
TEXT_DIR='<the directory the edited subjects are in; empty when every suggestion was accepted>'
case "$TEXT_DIR" in
  *'<'*) echo "✗ TEXT_DIR is not set to the directory the edited subjects are in (empty when every suggestion was accepted); nothing was committed." >&2; exit 1 ;;
esac
PERSONA='engineer'
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
# Subjects, one of:
#   --suggested-subjects                   the user accepted every suggestion (single or split);
#   --subject-file "$TEXT_DIR/subject.txt"
#                                          one commit, edited;
#   --subject-pkg-file '<package>'="$TEXT_DIR/subject-<n>.txt"
#                                          repeated, one per commit of a split
#                                          (the docs commit's key is `docs`).
# Bodies, only when the user edited the composed one (written as subjects are):
#   --body-file "$TEXT_DIR/body.txt"       one commit;
#   --body-pkg-file '<package>'="$TEXT_DIR/body-<n>.txt"
#                                          repeated, one per commit of a split.
# Staging, only when the plan had ask_user=true and the user confirmed the set:
#   --confirm-non-interactive, plus --include-extra <path> per extra they opted
#   in, or --accept-current-tree to take every change.
# A recovery (no_changes.path=recovery) needs no subject flag.
node "<plugin-root>/scripts/phase7-commit.mjs" --mode execute \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host <claude|codex> \
  --suggested-subjects || exit $?
# ADR-0059 Decision 10, item 1 — the driver succeeded: no block, rerun or
# continuation reads the subjects again (nothing when TEXT_DIR is empty).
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

- Subject flags: `--suggested-subjects` when the user accepted every
  suggestion; otherwise `--subject-file "$TEXT_DIR/subject.txt"` for one
  commit, or `--subject-pkg-file '<package>'="$TEXT_DIR/subject-<n>.txt"`
  once per commit of a split (the docs commit's key is `docs`), each file
  written as above. A recovery needs none.
- Staging flags, only when the plan had `ask_user: true` and the user
  confirmed: `--confirm-non-interactive`, plus `--include-extra <path>` per
  opted-in extra or `--accept-current-tree`.

Before the first commit the driver takes the workflow out of its terminal
state (`phase-7-commit`, no marker), so a split that fails halfway is never
archived by a Stop hook that sees HEAD moved. On success it has
sent the parent note and
written `set-terminal commit-complete` last. On failure it printed what
landed and what did not; the workflow stays active, and running this skill
again resumes: a rerun plans only what is left, and a clean tree whose
commits all landed is the `recovery` path.

ARCHIVE TIMING — decide before running execute. On Claude the Stop hook fires
at **every turn end**, so a successful commit's terminal write is evaluated
by the archive gates at the end of that turn, not at session close. Clearing
the marker with `--terminal-marker false` works only before that Stop fires
and needs set-terminal's full flag set. On Codex the Stop hook runs only once
the operator has trusted the plugin hooks (`/hooks`); until then archive the
committed workflow with `$engineer:resume`. The close path archives the
workflow itself. Full contract:
`../_shared/references/session-handoff.md` § Archive timing.
<!-- pipeline:end commit-execute -->

---

## Phase 3 — Close without a commit

<!-- pipeline:begin commit-close -->
Codex takes no continued step (ADR-0074 Decision 4, item 3): `CONTINUE_DIR`
stays empty there. The block keeps the close's result in a directory of its
own and prints it as `CLOSE_DIR=<path>`: give that path to § Session advice's
block, with `BOUNDARY` `close-done`, which stops on Codex with the macro's
done as the proposal and releases the directory.

```bash
# The directory a continue block printed as CONTINUE_DIR= when it started
# this close; empty when the owner typed the command.
CONTINUE_DIR=''
PERSONA='engineer'
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
# W1a (ADR-0074 Decision 4, item 3) — a continued step's claim, taken by the
# last step's continue block, ends stopped on any failed exit of this block
# until the entry settles it: refused (and released) by the basis check, or
# passed to the close, whose first write compares it. CLAIM_OPEN names it
# while it is open; a trap the block sets later calls this one with its status.
CLAIM_DIR="$CONTINUE_DIR"
CONTINUE_HOST=<claude|codex>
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
      if node "<plugin-root>/scripts/state.mjs" continue-step --op release --continue-dir "$CLAIM_DIR" \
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
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
# Re-checks everything: git status clean (index, working tree, untracked),
# nothing committed since the workflow began, next_step_kind done, not a
# /start workflow, no owner gate or pending ensemble. Writes close-complete
# with the terminal marker, then archives the workflow (its HEAD never moved,
# so the Stop hook would not). A close stopped between the two is finished by
# running it again.
# W1a (ADR-0074 Decision 5, item 2) — a continued close's entry: its basis
# checked, and passed to the close, whose first write compares it.
CONTINUE_TRANSITION=close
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
# W1a (owner decision O2 of 2026-12-20) — the close's result, kept in a
# directory of its own: § Session advice's check reads it (close-done), and
# the macro's done after it. Released here when the close fails.
unset CLOSE_DIR
release_close_failed() {
  OWN_RC=$?
  if [ "$OWN_RC" -ne 0 ]; then
    RELEASE_PATH="$CLOSE_DIR"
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
  fi
  ENTRY_RC="$OWN_RC"
  continue_entry_failed
}
trap release_close_failed EXIT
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
CLOSE_DIR="$MADE_DIR"
node "<plugin-root>/scripts/phase7-commit.mjs" --mode close \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host <claude|codex> "$@" \
  > "$CLOSE_DIR/close-result.json" && CLOSE_RC=0 || CLOSE_RC=$?
cat "$CLOSE_DIR/close-result.json"
if [ "$CLOSE_RC" -ne 0 ]; then
  CLAIM_OPEN=''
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
  exit "$CLOSE_RC"
fi
# The close ran: its own write settled the claim (an archive ends it).
CLAIM_OPEN=''
if [ -n "$CLAIM_DIR" ] && ! grep -q -F -e '"basis_checked": true' "$CLOSE_DIR/close-result.json"; then
  echo "✗ The close did not report that it compared the continued step's basis (basis_checked); its result is above, and no step continues from it: run § Session advice's block with BOUNDARY empty, or the macro's done yourself." >&2
  exit 1
fi
echo "CLOSE_DIR=$CLOSE_DIR"
```

It re-checks the close (`git status` clean, nothing committed,
`next_step_kind: done`, not a start workflow, no owner gate or pending
ensemble), writes `close-complete` with the terminal marker, and archives the
workflow: its HEAD never moved, so the Stop hook would not. It prints no
session-handoff footer, whose projection would read the unmoved HEAD as a
blocked archive. A close stopped between its two writes is finished by
running it again.
The Stop hook never notes a `close-complete` workflow on a parent macro,
because it made no commit. For a macro subtask its output names the next step,
`/orchestrator:done <subtask> --no-commit`, which needs a reason.
<!-- pipeline:end commit-close -->

---

## Completion outcomes

- `✓ Committed.` + each landed `<sha> <subject>`.
- `✓ Closed without a commit.` + the archived path.
- `⏸ The staging set needs the owner.` — autopilot recorded the
  `staging-set` gate (Claude only).
- `✗ Nothing to commit, and the workflow cannot close (<reason>).` — or the
  driver's failure message.

Then the Active Next-Action Proposal, per
`../_shared/references/entry-routing-contract.md` § Active Next-Action
Proposal:

```
- selected_next:         <owner decision | verb>
- rejected_alternatives: <1-2 alternatives, each + one-line why-not>
- rationale:             <why best — 본질/근본 (essence/foundation) + Standards/Root-Cause gate>
- evidence_pointers:     <phase notes / files / artifacts — pointers only>
- confidence:            <HIGH | MEDIUM | LOW>
- next_command:          <exact next step: the landing action, $orchestrator:done / /orchestrator:done …, or a verb>
- session:               <same | new | either> — <one-line reason, as state.mjs session-advice prints it (entry-routing-contract.md § Session advice)>
                         new session: <the command a new session types to take the step, or "none: <why>">
```

After a commit the next step is the owner's landing — push, open and merge
the pull request — then `/orchestrator:done <subtask>` for a macro subtask.
That is routine, not an owner gate: nothing records `pr-handling` for it.

---

## Anti-patterns

- **Committing with plain `git commit`.** It bypasses the manifest staging,
  the per-package split and the `Workflow-ID` trailer that recovery depends
  on.
- **Closing a workflow whose commits have not landed.** A close is only for
  work that produced no commit; `blocked/unmarked-commits` and
  `blocked/partial-commit` exist so it cannot be mistaken for one.
- **Passing a confirm flag the user did not give.** Under an autopilot run
  every bypass flag is refused; interactively it would stage what the user
  never saw.
- **Using it for an `/engineer:start` workflow.** Its Phase 7 commits it.
