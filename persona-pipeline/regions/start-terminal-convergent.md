This lifecycle closes only once Phase 4 converged
(`terminal_requires_convergence`), or once the owner accepted the open findings
at the critique's `critique-cap` gate and the boundary led from there to `end`
with no refine phase. Set `CONVERGED` in the block to `yes` only in those two
cases, and in the second list the accepted findings with the saved deliverable
as its known limits; anything else, an unset value
included, reads as not converged. Converged, the last write is `finish-verb`.
Not converged, the last write is an `append` that records the next step
resolving the flagged item (`refine`, `decide` or `investigate`) and turns off
a terminal marker an earlier write left, so the workflow stays open, the Stop
hook cannot archive it, and no footer prints. Write `next-action.txt` for that
case: the flagged item, and the next step that resolves it; the stop states
that step with its `session` field (`entry-routing-contract.md` § Session
advice).

The last write, `finish-verb`, records the lifecycle's next step in
closed-enum form, `--next-step-kind commit`: the owner saves and commits the
deliverable ({{persona}} runs no commit itself). It closes the workflow
`summary-complete`, and the code-emitted completion footer follows.

Its next action reaches `state.mjs` as a file, never in the block: in shell
source a quote, `$`, backtick or line of it would be read as code (ADR-0059,
amendment of 2026-10-10). Before the block:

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

2. With your file-writing tool, not the shell, create `next-action.txt` in
   that directory, ending with one newline: the compact form of the proposal
   (selected_next + one-line why + next_command), which the footer surfaces
   verbatim as "recommended next work". The lifecycle's default is

   ```text
   {{next_action}}
   ```

   The block releases the directory once its last write succeeded; a block
   that stops keeps it for its rerun.

Then run the block with `TEXT_DIR` set to that directory; a next action left
unwritten stops it before any write.

```bash
TEXT_DIR='<directory from step 1>'
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
PERSONA={{name}}
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
# The next action the agent wrote with its file tool: state.mjs reads it
# itself, so no line of it is shell source. A file left unwritten stops the
# block before any write.
grep -q '[^[:space:]]' "$TEXT_DIR/next-action.txt" 2>/dev/null || { echo "✗ next-action.txt in TEXT_DIR ($TEXT_DIR) is missing or blank; write it with the file tool first. Nothing was written." >&2; exit 1; }
# FAIL-CLOSED: shell state does not survive between Bash calls, so a
# CONVERGED set in the Phase 4 block is gone here, and an unset value reads as
# not converged, never as success. Assign it here, from the Phase 4 result or
# the end the owner chose at the critique's gate.
CONVERGED="<yes|no — from the Phase 4 re-critique verdict, or yes for the owner's acceptance at the critique's gate; unset means no>"
if [ "${CONVERGED:-no}" = "yes" ]; then
  # ADR-0029 §1 / completion-output contract §2 — next-action.txt holds the
  # COMPACT form (selected_next + one-line why + next_command), which the write
  # records from the file; the code-emitted footer surfaces it verbatim as
  # "recommended next work".
  # ADR-0063 D3 — finish-verb is the lifecycle's last write: the ADR-0017
  # §sub-decision 5 atomic terminal write (summary-complete + terminal marker)
  # with the next step. ADR-0066 Decision 3: an inherited AGENTIC_AUTOPILOT
  # changes nothing here.
  # ARCHIVE TIMING — on Claude the Stop hook fires at EVERY turn end, so the
  # archive gates are evaluated at the end of THIS turn, not at session close;
  # if a gate fails the workflow stays marked and a later Stop re-evaluates it.
  # Clearing the marker with `--terminal-marker false` works only before that
  # Stop fires, needs set-terminal's full flag set (--workflow-path, --host,
  # --terminal-phase), and does not restore the previous phase or next_action.
  # On Codex the Stop hook runs only once the operator has trusted the plugin
  # hooks (`/hooks`), so evaluation waits for that. Full contract:
  # core/skills/_shared/references/session-handoff.md § Archive timing.
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" finish-verb \
    --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
    --next-action-file "$TEXT_DIR/next-action.txt" \
    --next-step-kind commit --next-step-confidence "<HIGH|MEDIUM|LOW>" || exit $?
else
  # Not converged: the workflow stays open, with the next step that resolves
  # the flagged item, and a terminal marker an earlier write left turned off.
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
    --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
    --next-action-file "$TEXT_DIR/next-action.txt" \
    --next-step-kind verb --next-step-verb "<refine|decide|investigate>" \
    --next-step-confidence "<HIGH|MEDIUM|LOW>" \
    --clear-terminal-marker true --event updated || exit $?
  echo "→ PAUSED (not converged): the workflow stays open, not terminal. Resolve the flagged item, then run the next step recorded above." >&2
fi
# ADR-0059 Decision 10, item 1 — the last write succeeded: no block, rerun or
# continuation reads the directory again.
RELEASE_PATH="$TEXT_DIR"
{{> tmpdir-release}}
```

The runtime completion footer is **code-emitted** on this terminal write
(ADR-0039): `finish-verb` takes
`set-terminal`'s path, which fires the ADR-0031 session-handoff sidecar; it
shells out to the runtime `footer.mjs` and prints the rendered footer —
context state, completion state (`publish-needed` while only the owner's save
and commit remain) + state-derived next action, workflow id/path, artifact
pointers, recommended next work, and the continue-vs-fresh session handoff —
on this command's **stderr**. The workflow is then terminal, and the Stop hook
archives it once every archive gate passes (here, once the owner's commit
moves HEAD); until then `/{{persona}}:start` on this branch finds it and
refuses to resume it (C109), so start the next deliverable after the archive
(`/{{persona}}:resume archive` archives it at once), or on another branch. Do **not** hand-compose a
second footer; surface the emitted one. It is advisory, pointer-only and
fail-closed (a missing or too-old runtime emits nothing, and the SessionStart
backstop still re-surfaces the handoff); it never mutates host session
context. On a detached HEAD the branch-based preflight reports "no active
branch context" and never recommends a fresh session (ADR-0018 §sub-2); the
path-targeted terminal sidecar renders the footer as on a branch, its
continue-vs-fresh advice included. Wiring details:
`core/skills/_shared/references/session-handoff.md`.

After the footer, state the step that follows, the owner's save and commit,
with its `session` field (`entry-routing-contract.md` § Session advice).
