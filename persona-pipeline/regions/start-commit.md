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
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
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
   ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
   CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
   [ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
   MAKE_KIND='text'
   MAKE_PARENT=''
   {{> tmpdir-make}}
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
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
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
{{> tmpdir-release}}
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
