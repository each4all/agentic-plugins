---
name: done
description: "Records an orchestrator macro subtask as completed once its work has landed, with the pull request's merge commit. Codex skill mirror for /orchestrator:done (ADR-0062)."
---

# Done (orchestrator completion skill)

`done` marks one macro subtask `completed` once its work has **landed**
on the integration branch, recording the pull request's merge commit
(ADR-0062). It is the step that completes a subtask: the engineer's
Phase 7 and Stop hook only note the branch commit and keep the subtask
`in_progress`, because this repository squash- or rebase-merges every
pull request and the branch commit never reaches `main`. Run it after the
pull request merges; successors become dispatchable then.

This is the Codex skill mirror of `commands/done.md`. Preserve that
command file as the canonical Claude runbook.

---

## Host availability

| Operation | Claude | Codex |
|-----------|--------|-------|
| Resolve macro via `find-active` / `find-macro` | Yes | Yes |
| Read subtask via `state.mjs read-subtask` | Yes | Yes |
| Fallback engineer child scan | Yes | Yes |
| Resolve the landing via `state.mjs resolve-landing` | Yes | Yes (needs an authenticated `gh`; otherwise `--commit`, ancestry-only) |
| `state.mjs subtask-update --status completed` | `--host claude` | `--host codex` |
| Engineer terminal note (`subtask-engineer-terminal`, not a completion) | Yes on Claude engineer Phase 7 / Stop | Yes after the bundled hooks load (generic `[features].hooks`) + `/hooks` review/trust |

---

## Command resolution

| Concern | Claude | Codex |
|---------|--------|-------|
| Entry | `/orchestrator:done <subtask-id> [--pr=<n>] [--commit=<sha>] [--correct \| --no-commit [--close-result=<path> [--expect-revision=<n> --expect-digest=<sha256>]]] [--waive-dispatch] [--workflow=<macro-id>] [--integration-branch=<b>] [reason]` | `$orchestrator:done` with the same arguments |
| Canonical command runbook | `commands/done.md` | `commands/done.md` is the behavioral source |
| Plugin root | `$CLAUDE_PLUGIN_ROOT` or Claude cache fallback | For a mentioned `orchestrator` skill, the plugin directory that contains it: Codex injects a mentioned skill with its absolute path (`<path>…/core/skills/<skill>/SKILL.md</path>`), and dropping `/core/skills/<skill>/SKILL.md` from it leaves the root, which holds `.codex-plugin/plugin.json`. If that path is no longer in context, for example after compaction, a new mention of the skill supplies it again. With the default Codex home and the `agentic-plugins` marketplace added from Git, the root is `~/.codex/plugins/cache/agentic-plugins/orchestrator/<version>`, the versioned copy Codex loads skills from, and `~/.codex/.tmp/marketplaces/agentic-plugins/plugins/orchestrator` is the marketplace checkout, which tracks the repository's `main` branch, not that copy. |
| Host flag | `--host claude` | `--host codex` |

---

## Phase 0 - Argument intake

The arguments reach the block through an args file, never as shell source
(ADR-0059, C134(a)): typed into a command, a quote, `$` or backquote in an id
or a reason would be read as code, and a heredoc ends at a line of the reason
that reads its delimiter. Create a private directory for it
(`mktemp -d "${TMPDIR:-/tmp}/agentic-args.XXXXXX"`, noting the path it
prints), write `args.json` in it with your file-editing tool, holding
`{"agentic_args": 1, "text": "…"}` with `text` set to the arguments exactly
as typed, as a JSON string, and put that path in the block's `ARGS_DIR` line.
The block reads it with `state.mjs command-args --command done` (grammar:
`scripts/lib/command-args.mjs`), as `commands/done.md` does, which removes the
file and its directory once read. The fields:

- `subtask_id`, the leading `<subtask-id>` (required);
- `pr`, from `--pr=<n>` — names the pull request when more than one merged
  the branch;
- `commit`, from `--commit=<sha>` — must equal that pull request's merge
  commit;
- `correct`, from `--correct` — replace a recorded value deliberately (needs
  a reason);
- `no_commit`, from `--no-commit` — the work landed no commit (needs a
  reason; excludes `--pr`, `--commit`, `--correct` and
  `--accept-landed-change`);
- `close_result`, from `--close-result=<path>`, with `--no-commit` only —
  the file holding the close result the subtask's engineer close printed
  (its JSON, with `archived_to` and `close_reason`), written with your
  file-writing tool into a private directory of your own (not the args
  directory, which the parse removes), and named by its absolute path; the
  command only reads it. With no reason typed and no `--waive-dispatch`,
  Phase 3 takes the reason from it (ADR-0074 Decision 5, item 3). A typed
  reason wins, written after a lone `--` (the parser refuses one without
  it, since a path holding a space would leave its rest as a reason), and
  `--waive-dispatch` needs one typed;
- `expect_revision`, `expect_digest`, from `--expect-revision=<n>` and
  `--expect-digest=<sha256>`, together and with `--close-result` only — the
  macro's revision and publication digest a persona's continued close-done
  check read (ADR-0074 Decision 5, items 2 and 3; W1a). Phase 3's no-commit
  write compares them under the macro's lock, refuses with nothing written
  when the macro moved since (exit 11), and must report that it compared them
  (`basis_checked`).
- `waive_dispatch`, from `--waive-dispatch` — complete in the recorded
  owner's name without comparing the dispatch it records, when no file of it
  is left to read it from (Phase 2), or, with that dispatch read, complete an
  archived owner the macro's record cannot vouch for (Phase 3; needs a
  reason, and the macro records both);
- `accept_landed_change`, from `--accept-landed-change` — complete a subtask
  whose landing differs from what was reviewed (needs a reason, and the macro
  records it; ADR-0069 Decision 3). It and `--waive-dispatch` are the owner's
  alone: the write refuses either under an autopilot run (`AGENTIC_AUTOPILOT`
  names one), so a worker never gives them;
- `workflow_id`, from `--workflow=<macro-id>`;
- `integration_branch`, from `--integration-branch=<b>` — default is the
  macro's `git_baseline.branch`;
- `reason`, the free text after the subtask id and the options, byte for
  byte (a lone `--` before it lets it name one of done's options). The block
  writes it to a file of its own, which `state.mjs` reads.

The parser refuses, and nothing is written: a missing subtask id, an unknown
or repeated option, `--no-commit` with `--pr`, `--commit`, `--correct` or
`--accept-landed-change`,
an option after the reason began (unless `--` opened it), and a subtask id
or option holding a quote or backslash (a value is written bare, so a subtask
whose id holds a quote, a backslash or a space, or starts with `-`, cannot be
named here). The reason takes any text.

**Phases 1–3 are one block, run in one shell call** (below, after the phases
it runs), as `commands/done.md` runs them. Each shell call is a fresh shell:
the block reads its arguments from the args file at its top. A refusal is
answered by running the whole block again with other arguments, in a new args
file (`--waive-dispatch` after exit 3, a binding line after an ambiguity,
`--correct`), never by running part of it.

---

## Phase 1 - Resolve macro and subtask

`--workflow=<id>` names the macro (refused unless basename-shaped, and
resolved in the orchestrator workflow homes of this checkout's read set);
otherwise `find-active` on the current branch, then `find-macro` for a
subtask branch. Then the subtask as the macro records it. A `deferred` or
`abandoned` subtask is refused (terminal-partial states are absorbing); a
`completed` one, without `--correct`, is a no-op and the block ends there.
With `--correct`, `--no-commit`, `--waive-dispatch` or
`--accept-landed-change`, a reason is required; `--no-commit` without
`--waive-dispatch` may name the close result instead (`--close-result`,
checked in Phase 3). The reason stays in the file the block wrote it to (`REASON_FILE`):
the block only checks that it holds text, and Phase 3 hands the file's bytes
to `state.mjs`, so the shell never reads the reason as text.

---

## Phase 2 - Resolve engineer workflow id

The write in Phase 3 completes the subtask in its owner's name, so it compares
the dispatch that owner records (ADR-0067 Decision 4, item 5), and is refused
(`dispatch-changed`) under the macro's file lock when the subtask is no longer
the one the owner was dispatched for. `state.mjs owner-dispatch` finds the
owner and reads that dispatch: it reads every engineer workflow file in the
workflow homes **and archive homes** of every root of the repository (by the
time the work has merged the child has normally archived itself) and parses
the frontmatter values it needs, never matching serialized text:

- the subtask records an `engineer_workflow_id` → the file of that workflow
  that claims the subtask. When no file of it is left anywhere in the
  repository the dispatch cannot be read, and the command exits 3: the block
  refuses, and only a rerun with `--waive-dispatch` and a reason completes the
  subtask without the comparison. A file of it that claims another subtask
  refuses, with no waiver.
- otherwise → the one workflow whose `parent_workflow` is the macro id **and**
  whose `originating_subtask` is the subtask id. None refuses: this subtask
  was likely never dispatched via `$orchestrator:next` — re-dispatch it with
  `$orchestrator:next <id>` to create the engineer child (the single honest
  recovery for this guard state). Manual completion without a child is **not**
  supported — `subtask-update` requires `--engineer-workflow-id`. More than
  one refuses and lists each claimant with a binding line that carries its
  dispatch (`subtask-update --engineer-workflow-id=<id>
  --expect-dispatch=<its dispatch>`); surface them, and let the user pick the
  one that did the work, then rerun the block.

A home or file that cannot be read (anything but a missing one) also refuses,
since it could hide a claimant or the owner's file. Do not invent an engineer
workflow id. `DISPATCH_ARGS` carries the comparison, or the waiver, into
Phase 3.

---

## Phase 3 - Record the completion

With `--no-commit` and `--close-result` and no reason typed, the reason is
the one the close carried, and only after `state.mjs close-result-check` has
bound it to the subtask: the result's `archived_to` must be an archived file
of Phase 2's owner, with no active copy of it, closed without a commit (its
terminal marker set, its phase `close-complete`), and its `close_reason` the rationale of the done detail that file
records. It runs under the macro's admission, after the last scan for an
active child. Anything else refuses, naming why, and nothing is written: type
the reason instead, or close the child again. The record then reads
`Reason carried from the close of <child> (<archived file>): <reason>`.

With `--no-commit`: refused while an engineer workflow for the subtask is
still **active** (it could never archive and would keep the macro's
no-active-children gate closed), and refused when a workflow home or file
cannot be read (anything but a missing one), since the unreadable entry could
be that child. The check runs again after the join (ADR-0067 Decision 4, item
5), since a run's step could have dispatched the subtask again before it.

Otherwise `resolve-landing` finds the merged pull request whose head is the
subtask branch and that was opened after the owner Phase 2 found was
dispatched, checks its base is the integration branch, and verifies its merge
commit is reachable from `refs/remotes/origin/<integration>`. On `{ok: false}`
the block reports its `reason` and `detail` and stops (`not_merged`, `no_pr`,
`ambiguous`, `base_mismatch`, `commit_mismatch`, `not_reachable`,
`gh_unavailable`, `no_integration_ref`). With `verification: "ancestry-only"`
(no working `gh`), the block adds that fact to the reason it records. Never
record the subtask branch tip or `HEAD`.

The checks above only read: a routine refusal (`not_merged`, an active child)
leaves nothing behind. Before the write, the block joins the macro's run lock
(ADR-0067 Decision 4, item 5): an autopilot run or another session holding it
refuses, naming the holder, and nothing is written. Every exit from the join
on releases the admission, the write's failure included; `subtask-update`
checks ownership and provenance itself, under the macro's file lock.

## The block — Phases 1 to 3, in one shell call

One block, run in one shell call: every value it reads is either a field of
its parsed arguments or something it read itself, so it runs as written in a
fresh shell (C75), bash or zsh (it uses bash arrays, which a POSIX `sh` such
as dash does not have). The one file it writes is the reason's, in a directory
the block makes and releases on every exit (ADR-0059 Decision 10). Each JSON
document goes to its parser through `printf`, the parser reads the whole
document, and a read's status is checked apart from its parser's (C110).

```bash
ARGS_DIR='<directory from mktemp>'
# --- Phase 1: the macro plan ---
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
GIT_BRANCH="$(git branch --show-current)"
if [ -z "$GIT_BRANCH" ]; then
  echo "✗ Detached HEAD — orchestrator workflows are branch-anchored. Switch to any tracked branch first." >&2
  exit 1
fi

# --- The arguments: the args file, parsed (ADR-0059, C134(a)) ---
# command-args reads the file by done's grammar and removes it: it refuses a
# missing subtask id, an unknown or repeated option, --no-commit with --pr,
# --commit, --correct or --accept-landed-change, and an id or option holding a quote or backslash. Each value
# below is read from what it printed, so no character the user typed is shell
# source. The reason goes from there to a file of its own, which state.mjs
# reads; the shell never holds it.
ARGS_JSON="$(node "<orchestrator-plugin-root>/scripts/state.mjs" command-args \
  --command done --args-file "$ARGS_DIR/args.json")" || exit 1
# Prints the field named by JSON_KEY of the JSON document on stdin, or "" when
# it is absent or null; a document that does not parse fails (C68). The
# document goes through printf, not echo, whose zsh builtin expands the
# backslash escapes inside JSON strings.
JSON_FIELD='let d="";process.stdin.setEncoding("utf8").on("data",c=>d+=c).on("end",()=>{const v=JSON.parse(d)[process.env.JSON_KEY];process.stdout.write(v==null?"":String(v))})'
ARG_SUBTASK_ID="$(printf '%s' "$ARGS_JSON" | JSON_KEY=subtask_id node -e "$JSON_FIELD")" || exit 1
ARG_PR="$(printf '%s' "$ARGS_JSON" | JSON_KEY=pr node -e "$JSON_FIELD")" || exit 1
ARG_COMMIT="$(printf '%s' "$ARGS_JSON" | JSON_KEY=commit node -e "$JSON_FIELD")" || exit 1
ARG_WORKFLOW_ID="$(printf '%s' "$ARGS_JSON" | JSON_KEY=workflow_id node -e "$JSON_FIELD")" || exit 1
ARG_INTEGRATION_BRANCH="$(printf '%s' "$ARGS_JSON" | JSON_KEY=integration_branch node -e "$JSON_FIELD")" || exit 1
# The switches read true or false.
CORRECT="$(printf '%s' "$ARGS_JSON" | JSON_KEY=correct node -e "$JSON_FIELD")" || exit 1
NO_COMMIT="$(printf '%s' "$ARGS_JSON" | JSON_KEY=no_commit node -e "$JSON_FIELD")" || exit 1
# ADR-0074 Decision 5, item 3 (W2) — the close result a no-change close
# printed, a path; empty when not given (or from a parser without the field).
CLOSE_RESULT="$(printf '%s' "$ARGS_JSON" | JSON_KEY=close_result node -e "$JSON_FIELD")" || exit 1
# W1a (ADR-0074 Decision 5, items 2 and 3) — the macro's revision and digest
# a persona's close-done check read, which the write compares under the
# macro's lock; both empty when not given (the grammar takes them together,
# only with --close-result).
EXPECT_REVISION="$(printf '%s' "$ARGS_JSON" | JSON_KEY=expect_revision node -e "$JSON_FIELD")" || exit 1
EXPECT_DIGEST="$(printf '%s' "$ARGS_JSON" | JSON_KEY=expect_digest node -e "$JSON_FIELD")" || exit 1
WAIVE_DISPATCH="$(printf '%s' "$ARGS_JSON" | JSON_KEY=waive_dispatch node -e "$JSON_FIELD")" || exit 1
ACCEPT_LANDED="$(printf '%s' "$ARGS_JSON" | JSON_KEY=accept_landed_change node -e "$JSON_FIELD")" || exit 1
# ADR-0059 Decision 10, item 1 — one EXIT trap, set before the reason's
# directory is made, runs on every exit of the block from here: it releases
# the macro's admission once a join has set ADMISSION, then the reason's
# directory, which no rerun reads (each run of the block writes the reason
# afresh from its args file). No later line sets another EXIT trap.
ADMISSION=''
REASON_DIR=''
release_admission() {
  node "<orchestrator-plugin-root>/scripts/state.mjs" admission release \
    --macro "$MACRO_ID" --checkout "$REPO_ROOT" --admission "$ADMISSION"
}
done_exit() {
  # A failed admission release prints its own reason and changes neither the
  # block's status nor the directory's release, errexit or not.
  if [ -n "$ADMISSION" ]; then release_admission || :; fi
  RELEASE_PATH="$REASON_DIR"
  # ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
  # empty), cleanup only. On standard error the CLI's own line, or one of these
  # when its result cannot be read; the block's standard output and exit status
  # stay what its own work set, errexit or not.
  if [ -n "${RELEASE_PATH:-}" ]; then
    if grep -q -e "'tmpdir-release'" "<orchestrator-plugin-root>/scripts/state.mjs" 2>/dev/null; then
      RELEASE_REPORT="$(node "<orchestrator-plugin-root>/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
      node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
        || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
    elif [ -r "<orchestrator-plugin-root>/scripts/state.mjs" ]; then
      echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
    else
      echo "agentic-dir release: the result is unknown (cannot read <orchestrator-plugin-root>/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
    fi
  fi
}
trap done_exit EXIT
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
if grep -q -e "'tmpdir-make'" "<orchestrator-plugin-root>/scripts/state.mjs" 2>/dev/null; then
  if [ -n "${MAKE_PARENT:-}" ]; then
    MADE_DIR="$(node "<orchestrator-plugin-root>/scripts/state.mjs" tmpdir-make --kind op --parent "$MAKE_PARENT")" && MAKE_RC=0 || MAKE_RC=$?
  else
    MADE_DIR="$(node "<orchestrator-plugin-root>/scripts/state.mjs" tmpdir-make --kind "$MAKE_KIND")" && MAKE_RC=0 || MAKE_RC=$?
  fi
elif [ -r "<orchestrator-plugin-root>/scripts/state.mjs" ]; then
  MAKE_RC=old
else
  echo "✗ Cannot read <orchestrator-plugin-root>/scripts/state.mjs; no directory was made." >&2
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
REASON_DIR="$MADE_DIR"
REASON_FILE="$REASON_DIR/reason.txt"
printf '%s' "$ARGS_JSON" | node -e 'const fs=require("fs");let d="";process.stdin.setEncoding("utf8").on("data",c=>d+=c).on("end",()=>fs.writeFileSync(process.argv[1],JSON.parse(d).reason))' "$REASON_FILE" || exit 1

MACRO_PATH=""
if [ -n "$ARG_WORKFLOW_ID" ]; then
  # Reject path-component overrides — `--workflow=../archive/<id>` would
  # otherwise let the macro path escape `workflows/`.
  case "$ARG_WORKFLOW_ID" in
    # No NUL case: a shell variable cannot hold NUL, and bash expands $'\0'
    # to an empty string, which made the pattern match every id.
    */*|*\\*|..|.*)
      echo "✗ --workflow=$ARG_WORKFLOW_ID invalid — must be a basename-shaped workflow id (no '/', '\\\\', '..', or leading '.')." >&2
      exit 1;;
  esac
  # ADR-0067 Decision 4, item 2 — the macro file in the orchestrator workflow
  # homes of this checkout's read set, the default state root's first. Two
  # files holding the id are an error, named on stderr, never a choice.
  if ! MACRO_PATH="$(node "<orchestrator-plugin-root>/scripts/state.mjs" \
    resolve-workflow --repo-root "$REPO_ROOT" --workflow-id "$ARG_WORKFLOW_ID")"; then
    echo "✗ --workflow=$ARG_WORKFLOW_ID names no single macro file in the orchestrator workflow homes of this checkout's read set (the reason is above; archived macros are not addressed)." >&2
    exit 1
  fi
else
  MACRO_PATH="$(node "<orchestrator-plugin-root>/scripts/state.mjs" \
    find-active --repo-root "$REPO_ROOT")"
  RC=$?
  if [ "$RC" -ne 0 ]; then
    exit "$RC"
  fi
  if [ -z "$MACRO_PATH" ]; then
    MACRO_PATH="$(node "<orchestrator-plugin-root>/scripts/state.mjs" \
      find-macro --repo-root "$REPO_ROOT" --subtask-branch "$GIT_BRANCH")"
    RC=$?
    if [ "$RC" -ne 0 ]; then
      exit "$RC"
    fi
  fi
fi
if [ -z "$MACRO_PATH" ]; then
  echo "✗ No macro workflow references branch '$GIT_BRANCH'. Use --workflow=<id>." >&2
  exit 1
fi
MACRO_ID="$(basename "$MACRO_PATH" .md)"

# --- Phase 1: the subtask, the flags, the reason file ---
SUBTASK_JSON="$(node "<orchestrator-plugin-root>/scripts/state.mjs" \
  read-subtask --workflow-path "$MACRO_PATH" --subtask-id "$ARG_SUBTASK_ID")" || exit 1

SUBTASK_ID="$ARG_SUBTASK_ID"
SUBTASK_BRANCH="$(printf '%s' "$SUBTASK_JSON" | JSON_KEY=branch node -e "$JSON_FIELD")" || exit 1
SUBTASK_STATUS="$(printf '%s' "$SUBTASK_JSON" | JSON_KEY=status node -e "$JSON_FIELD")" || exit 1
EXISTING_ENG_WF_ID="$(printf '%s' "$SUBTASK_JSON" | JSON_KEY=engineer_workflow_id node -e "$JSON_FIELD")" || exit 1
EXISTING_COMMIT="$(printf '%s' "$SUBTASK_JSON" | JSON_KEY=commit node -e "$JSON_FIELD")" || exit 1
EXISTING_CLOSED_AT="$(printf '%s' "$SUBTASK_JSON" | JSON_KEY=closed_at node -e "$JSON_FIELD")" || exit 1

if [ "$SUBTASK_STATUS" = "deferred" ] || [ "$SUBTASK_STATUS" = "abandoned" ]; then
  echo "✗ Subtask $SUBTASK_ID is $SUBTASK_STATUS — terminal-partial states are absorbing (set by \$orchestrator:finalize or \$orchestrator:abort)." >&2
  exit 1
fi
if [ "$SUBTASK_STATUS" = "completed" ] && [ "$CORRECT" != true ]; then
  echo "✓ Subtask $SUBTASK_ID is already completed at $EXISTING_CLOSED_AT with commit ${EXISTING_COMMIT:-<none>}. Nothing to do; to change the record, rerun with --correct and a reason." >&2
  # ADR-0068 Decision 2, item 8 — a retirement of its hold records that
  # waited (a persona operation open, or a run process in the lane) is
  # finished here; one that still waits says why.
  node "<orchestrator-plugin-root>/scripts/state.mjs" holds-retire \
    --workflow-path "$MACRO_PATH" --subtask-id "$SUBTASK_ID" || true
  exit 0
fi

HAS_REASON=0
if grep -q '[^[:space:]]' "$REASON_FILE"; then HAS_REASON=1; fi
# A --no-commit with --close-result and no waiver may take its reason from the
# close result, which Phase 3 checks; every other case needs one typed.
CARRY_REASON=0
if [ "$NO_COMMIT" = true ] && [ -n "$CLOSE_RESULT" ] && [ "$WAIVE_DISPATCH" != true ] && [ "$HAS_REASON" -eq 0 ]; then CARRY_REASON=1; fi
if { [ "$CORRECT" = true ] || [ "$NO_COMMIT" = true ] || [ "$WAIVE_DISPATCH" = true ] || [ "$ACCEPT_LANDED" = true ]; } && [ "$HAS_REASON" -eq 0 ] && [ "$CARRY_REASON" -eq 0 ]; then
  echo "✗ --correct, --no-commit, --waive-dispatch and --accept-landed-change need a reason (the free text after the flags); --no-commit without --waive-dispatch may name the file holding the close result instead (--close-result)." >&2
  exit 1
fi
if [ "$HAS_REASON" -eq 1 ] && [ -n "$CLOSE_RESULT" ]; then
  echo "→ The typed reason is recorded; the close result $CLOSE_RESULT is not read." >&2
fi

# --- Phase 2: the owning engineer workflow and the dispatch it records ---
# ADR-0067 Decision 4, item 5 — the owner and the dispatch it records. Every
# refusal's reason is printed by owner-dispatch; exit 3 alone (the recorded
# owner has no file left) may be waived. With the dispatch read, the waiver is
# of the told check only (ADR-0068 Decision 8, item 4): subtask-update applies
# it to an archived child the macro's record cannot vouch for, and refuses it
# for any other.
OWNER_ARGS=(--repo-root "$REPO_ROOT" --macro-id "$MACRO_ID" --workflow-path "$MACRO_PATH" --subtask-id "$SUBTASK_ID" --host codex)
[ -n "$EXISTING_ENG_WF_ID" ] && OWNER_ARGS+=(--engineer-workflow-id "$EXISTING_ENG_WF_ID")
# Under set -e an unguarded nonzero exit would end the block before OWNER_RC.
OWNER_JSON="$(node "<orchestrator-plugin-root>/scripts/state.mjs" owner-dispatch "${OWNER_ARGS[@]}")" && OWNER_RC=0 || OWNER_RC=$?
if [ "$OWNER_RC" -eq 0 ]; then
  EXISTING_ENG_WF_ID="$(printf '%s' "$OWNER_JSON" | JSON_KEY=engineer_workflow_id node -e "$JSON_FIELD")" || exit 1
  OWNER_DISPATCH="$(printf '%s' "$OWNER_JSON" | JSON_KEY=dispatch node -e "$JSON_FIELD")" || exit 1
  if [ -z "$EXISTING_ENG_WF_ID" ] || [ -z "$OWNER_DISPATCH" ]; then
    echo "✗ Could not read owner-dispatch's answer for $SUBTASK_ID; refusing to guess." >&2
    exit 1
  fi
  DISPATCH_ARGS=(--expect-dispatch "$OWNER_DISPATCH")
  if [ "$WAIVE_DISPATCH" = true ]; then DISPATCH_ARGS+=(--waive-told); fi
elif [ "$OWNER_RC" -eq 3 ] && [ "$WAIVE_DISPATCH" = true ]; then
  # The recorded owner's file is gone, and the operator completes in its name
  # anyway; subtask-update records the waiver and the reason in the macro.
  DISPATCH_ARGS=(--waive-dispatch)
else
  exit 1
fi

# --- Phase 3, --no-commit: completion without a landed commit ---
if [ "$NO_COMMIT" = true ]; then
  # Returns non-zero, the reason on stderr, when an engineer workflow of this
  # subtask is active or a home cannot be read. active-child reads every root of
  # the repository (ADR-0067 Decision 1(b)) and parses each frontmatter, as
  # owner-dispatch does.
  no_active_child() {
    ACTIVE_CHILD="$(node "<orchestrator-plugin-root>/scripts/state.mjs" active-child \
      --repo-root "$REPO_ROOT" --macro-id "$MACRO_ID" --subtask-id "$SUBTASK_ID")" || {
      echo "✗ Could not scan the engineer workflow homes for an active child of $SUBTASK_ID (see the error above); refusing --no-commit." >&2
      return 1
    }
    if [ -n "$ACTIVE_CHILD" ]; then
      echo "✗ An engineer workflow for $SUBTASK_ID is still active: $ACTIVE_CHILD" >&2
      echo "  Archive it first (\$engineer:resume archive on its branch), then rerun \$orchestrator:done $SUBTASK_ID --no-commit." >&2
      return 1
    fi
  }
  no_active_child || exit 1
  # ADR-0067 Decision 4, item 5 — join the macro's run lock before the write:
  # a refusal names the autopilot run or session holding it, and writes
  # nothing. Every exit from here releases the admission (done_exit).
  ADMISSION="$(node "<orchestrator-plugin-root>/scripts/state.mjs" admission join \
    --macro "$MACRO_ID" --checkout "$REPO_ROOT" --command done --host codex)" || exit 1
  # A run's step could have dispatched the subtask again before the join.
  no_active_child || exit 1
  # ADR-0074 Decision 5, item 3 (W2) — the reason carried from the close: the
  # close result bound to Phase 2's owner, archived, its close finished, and
  # the rationale its done detail records; written to the reason file, never
  # read as shell text. Checked under the admission, after the last scan for
  # an active child, so the archive it binds is the one the write records
  # beside; a refusal names why, and nothing is written.
  if [ "$CARRY_REASON" -eq 1 ]; then
    node "<orchestrator-plugin-root>/scripts/state.mjs" close-result-check \
      --repo-root "$REPO_ROOT" --macro-id "$MACRO_ID" --subtask-id "$SUBTASK_ID" \
      --engineer-workflow-id "$EXISTING_ENG_WF_ID" --result-file "$CLOSE_RESULT" \
      --reason-out "$REASON_FILE" >/dev/null || exit 1
  fi
  # W1a — the basis a continued close-done read, compared by the write under
  # the macro's lock: a macro that moved since is refused with nothing
  # written (exit 11), and the write's answer must say it compared it.
  BASIS_ARGS=()
  if [ -n "$EXPECT_REVISION" ]; then BASIS_ARGS=(--expect-revision "$EXPECT_REVISION" --expect-digest "$EXPECT_DIGEST"); fi
  # The write completes the subtask in its owner's name: only while the
  # subtask is the one that owner records it was dispatched for, unless the
  # operator waived that check (Phase 2).
  UPDATE_OUT="$(node "<orchestrator-plugin-root>/scripts/state.mjs" subtask-update \
    --workflow-path "$MACRO_PATH" --host codex --subtask-id "$SUBTASK_ID" \
    --status completed --engineer-workflow-id "$EXISTING_ENG_WF_ID" \
    --closed-at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --expect-branch "$SUBTASK_BRANCH" \
    "${DISPATCH_ARGS[@]}" "${BASIS_ARGS[@]}" --reason-file "$REASON_FILE" --event updated)" && UPDATE_RC=0 || UPDATE_RC=$?
  printf '%s\n' "$UPDATE_OUT"
  [ "$UPDATE_RC" -eq 0 ] || exit "$UPDATE_RC"
  if [ -n "$EXPECT_REVISION" ] && ! printf '%s' "$UPDATE_OUT" | node -e 'let d="";process.stdin.setEncoding("utf8").on("data",c=>d+=c).on("end",()=>{let r;try{r=JSON.parse(d)}catch{process.exit(1)}process.exit(r&&r.basis_checked===true?0:1)})'; then
    echo "✗ The write did not report that it compared the basis (basis_checked); the subtask may be recorded without the check: read the macro before going on." >&2
    exit 1
  fi
  exit 0
fi

# --- Phase 3: resolve the landing and record it ---
if [ -n "$ARG_INTEGRATION_BRANCH" ]; then
  INTEGRATION_BRANCH="$ARG_INTEGRATION_BRANCH"
else
  # The read's status is its own, apart from the parser's: piped, a failed
  # read would leave the branch empty and the fetch below would name none
  # (C110).
  MACRO_JSON="$(node "<orchestrator-plugin-root>/scripts/state.mjs" read --workflow-path "$MACRO_PATH")" || exit 1
  INTEGRATION_BRANCH="$(printf '%s' "$MACRO_JSON" | node -e 'let d="";process.stdin.setEncoding("utf8").on("data",c=>d+=c).on("end",()=>process.stdout.write((JSON.parse(d).git_baseline||{}).branch||""))')" || exit 1
  if [ -z "$INTEGRATION_BRANCH" ]; then
    echo "✗ The macro records no git_baseline.branch; name the integration branch with --integration-branch." >&2
    exit 1
  fi
fi
if ! git -C "$REPO_ROOT" fetch --quiet origin "$INTEGRATION_BRANCH"; then
  echo "⚠ git fetch origin $INTEGRATION_BRANCH failed; verifying against the last fetched origin/$INTEGRATION_BRANCH." >&2
fi
# The owner may have been recovered by the Phase 2 scan rather than read from
# the macro; pass it so the landing is bound to this attempt's dispatch time.
LANDING_ARGS=(--repo-root "$REPO_ROOT" --workflow-path "$MACRO_PATH" --subtask-id "$SUBTASK_ID" --integration-branch "$INTEGRATION_BRANCH" --engineer-workflow-id "$EXISTING_ENG_WF_ID")
[ -n "$ARG_PR" ] && LANDING_ARGS+=(--pr "$ARG_PR")
[ -n "$ARG_COMMIT" ] && LANDING_ARGS+=(--commit "$ARG_COMMIT")
LANDING="$(node "<orchestrator-plugin-root>/scripts/state.mjs" resolve-landing "${LANDING_ARGS[@]}")"
LANDING_RC=$?
if [ "$LANDING_RC" -ne 0 ]; then
  echo "✗ Cannot record $SUBTASK_ID yet — $(printf '%s' "$LANDING" | JSON_KEY=reason node -e "$JSON_FIELD"): $(printf '%s' "$LANDING" | JSON_KEY=detail node -e "$JSON_FIELD")" >&2
  exit 1
fi
COMMIT_SHA="$(printf '%s' "$LANDING" | JSON_KEY=commit node -e "$JSON_FIELD")" || exit 1
PR_URL="$(printf '%s' "$LANDING" | JSON_KEY=pr_url node -e "$JSON_FIELD")" || exit 1
VERIFICATION="$(printf '%s' "$LANDING" | JSON_KEY=verification node -e "$JSON_FIELD")" || exit 1
LANDING_NOTE=""
if [ "$VERIFICATION" = "ancestry-only" ]; then
  # Keep the weaker verification visible in the macro's record.
  LANDING_NOTE="Landing verified by ancestry only: gh was unavailable, so $COMMIT_SHA could not be matched to its pull request."
fi
# C163 A2b (ADR-0069 Decision 3) — what landed against what was reviewed. A
# difference has landed, so nothing here undoes it: the subtask is not recorded
# until the owner says what follows (--accept-landed-change, with a reason). A
# landing that cannot be compared proves nothing either way: it is recorded, and
# the macro says so.
LANDED_STATE="$(printf '%s' "$LANDING" | node -e 'let d="";process.stdin.setEncoding("utf8").on("data",c=>d+=c).on("end",()=>{const r=JSON.parse(d).landed_review||{};process.stdout.write(String(r.state||""))})')" || exit 1
LANDED_WHY="$(printf '%s' "$LANDING" | node -e 'let d="";process.stdin.setEncoding("utf8").on("data",c=>d+=c).on("end",()=>{const r=JSON.parse(d).landed_review||{};process.stdout.write(r.state==="different"?(r.failures||[]).map(f=>f.path).join(", "):String(r.reason||""))})')" || exit 1
LANDED_NOTE=""
if [ "$LANDED_STATE" = "different" ]; then
  if [ "$ACCEPT_LANDED" != true ]; then
    echo "✗ Not recorded — what landed at $COMMIT_SHA is not the change reviewed: $LANDED_WHY. It has landed: review what landed and fix it forward, then rerun with --accept-landed-change and a reason." >&2
    exit 1
  fi
  LANDED_NOTE="Landed change differs from what was reviewed ($LANDED_WHY); the owner recorded it (--accept-landed-change)."
elif [ "$LANDED_STATE" = "not-comparable" ]; then
  LANDED_NOTE="Landed change not compared with its reviews: $LANDED_WHY."
fi

# ADR-0067 Decision 4, item 5 — join the macro's run lock before the write: a
# routine refusal above (not_merged and the rest) left no entry; this one names
# the autopilot run or session holding the lock, and writes nothing. Every exit
# from here releases the admission (done_exit). subtask-update checks
# ownership and provenance itself, under the macro's file lock.
ADMISSION="$(node "<orchestrator-plugin-root>/scripts/state.mjs" admission join \
  --macro "$MACRO_ID" --checkout "$REPO_ROOT" --command done --host codex)" || exit 1

UPDATE_ARGS=(--workflow-path "$MACRO_PATH" --host codex --subtask-id "$SUBTASK_ID"
  --status completed --engineer-workflow-id "$EXISTING_ENG_WF_ID" --commit "$COMMIT_SHA"
  --closed-at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --expect-branch "$SUBTASK_BRANCH" --event updated)
[ -n "$PR_URL" ] && UPDATE_ARGS+=(--pr-url "$PR_URL")
# The write completes the subtask in its owner's name: only while the subtask
# is the one that owner records it was dispatched for, unless the operator
# waived that check (Phase 2).
UPDATE_ARGS+=("${DISPATCH_ARGS[@]}")
[ "$CORRECT" = true ] && UPDATE_ARGS+=(--correct)
# ADR-0069 Decision 3 — the owner's acceptance reaches the write, which
# refuses it, as it refuses both waivers, under an autopilot run: only the
# owner gives them, never a worker rerunning done.
[ "$ACCEPT_LANDED" = true ] && UPDATE_ARGS+=(--accept-landed-change)
if [ -n "$LANDING_NOTE" ] || [ -n "$LANDED_NOTE" ] || [ "$HAS_REASON" -eq 1 ]; then
  # The note reaches state.mjs on stdin: the landing line, then the reason
  # copied byte for byte from REASON_FILE. No temporary file is written.
  {
    if [ -n "$LANDING_NOTE" ]; then printf '%s\n' "$LANDING_NOTE"; fi
    if [ "$HAS_REASON" -eq 1 ]; then cat "$REASON_FILE"; fi
    if [ -n "$LANDED_NOTE" ]; then printf '\n%s\n' "$LANDED_NOTE"; fi
  } | node "<orchestrator-plugin-root>/scripts/state.mjs" subtask-update "${UPDATE_ARGS[@]}" --reason-file - || exit $?
else
  node "<orchestrator-plugin-root>/scripts/state.mjs" subtask-update "${UPDATE_ARGS[@]}" || exit $?
fi
```

`--commit` and `--pr-url` are passed only with a landing, `--pr-url` only when
the landing has one. `--expect-branch` refuses the write if a plan revision
moved the subtask after the landing was resolved. `DISPATCH_ARGS` carries the
owner's dispatch: the write is refused (`dispatch-changed`) when the subtask
is no longer the one that owner was dispatched for, and binds or completes
nothing, unless the macro's current approval rebound that very child to the
subtask's current `topic` and `profile` and an active child has been told
(ADR-0068 Decision 8). The refusal's `No rebinding applies: …` clause names
why it was not: the plan is pending approval, the approval rebound another
child or other words, the child is not told yet (`state.mjs rebind-deliver`),
or the change is to a `branch` or `verb`. The owner's exits: revise the plan
back, dispatch the subtask again, or, for a `topic` or `profile` change,
approve the revised plan (`orchestrator:approve`). Whatever the comparison
found, the write also refuses an owner the macro's record cannot vouch for
(`<child> is not bound to subtask …`, ADR-0068 Decision 8, item 4): a note to
it still pending, other words last told for the subtask, or last words not
known after an approval replaced an unreadable record. The refusal names the
way out: for an active owner, deliver the note (`state.mjs rebind-deliver`),
approve the plan as it stands, or revise it back to the words the owner was
last told; for an archived owner, which no note reaches, revise it back, or
the user reruns with `--waive-dispatch` and a reason, which then carries
`--waive-told`: the write completes it and the macro body records `Told
check waived (--waive-dispatch)` and the reason (refused for an active owner,
or when nothing is refused). With `--waive-dispatch` and exit 3 it carries the waiver instead,
which the macro body records with the reason. A recorded `commit` or
`pr_url` is never replaced, and a recorded `closed_at` is kept, unless
`--correct` with a reason; the macro body then records old value, new
value and reason.

Surface the JSON envelope. `subtask-update` owns single-writer
ownership checks, absorbing-completed semantics, unblock propagation,
and macro auto-terminal promotion; `noop: true` means the record already held
these values.

`updateSubtask` treats `--status=completed`, `--commit`, `--closed-at` and
`--pr-url` alike as completion fields: each requires `--engineer-workflow-id` and
throws without it.

---

## Completion

Report the subtask id, commit, pull request, closed_at timestamp, and
whether the macro auto-promoted to terminal — or the refusal reason when
the work has not landed yet.

When subtasks remain (no auto-terminal), `$orchestrator:done` is a
**forward-decision** surface — emit an **Active Next-Action Proposal** (not a
fixed next command) per
`core/skills/_shared/references/session-handoff.md § Active Next-Action Proposal`
(canonical: `entry-routing-contract.md § Active Next-Action Proposal` in the
engineer plugin) — the canonical seven-field template (runtime
completion-output contract):

```
- selected_next:         <macro action | owner decision>
- rejected_alternatives: <1-2 alternatives, each + one-line why-not>
- rationale:             <why best — 본질/근본 (essence/foundation) + Standards/Root-Cause gate>
- evidence_pointers:     <macro plan / subtask states / phase notes — pointers only>
- confidence:            <HIGH | MEDIUM | LOW>
- next_command:          <the command state.mjs continue-check printed (session-handoff.md § Session advice), as printed>
- session:               <same | new | either> — <the reason; both lines as state.mjs continue-check prints them (session-handoff.md § Session advice)>
                         new session: <the command a new session types to take the step, or "none: <why>">
```

Fill `next_command` and `session` from the macro's continue check, run
after this command's last write to the macro: § Session advice of
`core/skills/_shared/references/session-handoff.md`, with `--boundary macro-done`
and `subtask.txt` holding the subtask this command recorded (ADR-0074 Decisions 5 and 6). The check's stop line (`stop:
<reason>`, an owner gate beside it) says why the chain stops here; carry it
on the line after the proposal. `selected_next` and the other fields follow
the command it names, never a command of their own. When the command
refused or stopped before its last write, the proposal is the recovery the
refusal names (a worktree, a resume, a rerun with a flag), and the check is
not run for it.

The check names what follows the completion: `$orchestrator:next` when a
subtask is ready, a remaining subtask's `$orchestrator:done` when one is in
progress, `$orchestrator:finalize` once every subtask is terminal, and the
archive once the macro's terminal marker is set.

The runtime completion footer is
**code-emitted** on this verb's terminal path (ADR-0039): when this `/done`
auto-promotes the macro to terminal (its final subtask), the `subtask-update`
sidecar renders the runtime `footer.mjs` on the command's stderr — surface that
one, do not hand-compose a duplicate (a terminal close needs no hand-authored
proposal). When subtasks remain, the macro stays
active and no terminal footer fires. Independently, a real completed subtask
typically leaves an open PR on its branch — surface that PR follow-up if it has
not already been handled (orchestrator computes no PR-readiness recommendation).

ARCHIVE TIMING — that auto-terminal promotion marks the macro terminal, and on
Claude the Stop hook fires at **every turn end**, so the macro archive gates are
**evaluated** at the end of **this** turn, not at session close. By the time the
work has merged, the engineer child has normally archived itself, so the gates
often all pass and the macro moves this turn; a still-active child keeps the
no-active-children gate closed and the macro stays marked for a later Stop. To hold it open, run the full
`state.mjs set-terminal` form (`--workflow-path`, `--host`, `--terminal-phase` all
required) with `--terminal-marker false` before that Stop fires. On Codex the Stop
hook runs only once the operator has trusted the plugin hooks (`/hooks`), so the
evaluation waits. Full contract:
`core/skills/_shared/references/session-handoff.md` § Archive timing.

---

## Anti-patterns

- Do not record the subtask branch tip or current `HEAD`; record the merge commit `resolve-landing` returns.
- Do not override `deferred` or `abandoned`.
- Do not complete without a matching engineer workflow id.
- Do not edit macro frontmatter by hand.
