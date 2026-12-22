This lifecycle closes only once Phase 4 converged
(`terminal_requires_convergence`), or once the owner accepted the open findings
at the critique's `critique-cap` gate and the boundary led from there to `end`
(the accepted findings go with the saved deliverable as its known limits). Not converged, it leaves the workflow open
and prints no footer: the last write is an `append` that records the next step
resolving the flagged item (`refine`, `decide` or `investigate`) and turns off
a terminal marker an earlier write left (`--clear-terminal-marker true`), so
the Stop hook cannot archive it; its next action is a file too
(`--next-action-file`): the flagged item, and the next step that resolves it.
Converged, it ends as follows.

The lifecycle's last write, `state.mjs finish-verb`, records its next step in
closed-enum form, `--next-step-kind commit`: the owner saves and commits the
deliverable ({{persona}} runs no commit itself). It closes the workflow
`summary-complete` and sets the terminal marker. The next action shown is the
lifecycle's default; when the result selects another, write the compact form
of the proposal instead (selected_next, a one-line why, next_command), which
the footer shows as recommended next work.

The next action is text, so it reaches `state.mjs` as a file, never on the
command line: in shell source a quote, `$` or backtick of it would be read as
code (ADR-0059, amendment of 2026-10-10). Before the block:

1. Create a private directory for it, and note the path it prints:

   ```bash
   # Step 1: a private text directory, marked so that the step that reads it
   # last releases it (ADR-0059 Decisions 9 and 10).
   MAKE_KIND='text'
   MAKE_PARENT=''
   {{> tmpdir-make-skill}}
   printf '%s\n' "$MADE_DIR"
   ```

2. With your file-writing tool, not the shell, create `next-action.txt` in
   that directory, ending with one newline. The lifecycle's default is

   ```text
   {{next_action}}
   ```

   The block releases the directory once its last write succeeded; a block
   that stops keeps it for its rerun.

Then run the block with `TEXT_DIR` set to that directory.

```bash
TEXT_DIR='<directory from step 1>'
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
PERSONA={{name}}
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
# ADR-0063 D3 — finish-verb is the lifecycle's last write: the ADR-0017
# §sub-decision 5 atomic terminal write (summary-complete + terminal marker)
# with the next step, kind commit (the owner saves and commits).
# ARCHIVE TIMING — on Claude the Stop hook fires at EVERY turn end, so the
# archive gates are evaluated at the end of THIS turn, not at session close;
# if a gate fails the workflow stays marked and a later Stop re-evaluates it.
# Clearing the marker with `--terminal-marker false` works only before that
# Stop fires, needs set-terminal's full flag set (--workflow-path, --host,
# --terminal-phase), and does not restore the previous phase or next_action.
# On Codex the Stop hook runs only once the operator has trusted the plugin
# hooks (`/hooks`), so evaluation waits for that. Full contract:
# core/skills/_shared/references/session-handoff.md § Archive timing.
node "<plugin-root>/scripts/state.mjs" finish-verb \
  --workflow-path "$ACTIVE" --host <claude|codex> \
  --next-action-file "$TEXT_DIR/next-action.txt" \
  --next-step-kind commit --next-step-confidence "<HIGH|MEDIUM|LOW>" || exit $?
# ADR-0059 Decision 10, item 1 — the last write succeeded: no block, rerun or
# continuation reads the directory again.
RELEASE_PATH="$TEXT_DIR"
{{> tmpdir-release-skill}}
```

The runtime completion footer is **code-emitted** on that terminal write
(ADR-0039): its completion state is
`publish-needed` while only the owner's save and commit remain, since
{{persona}} runs no commit itself.
The write fires the session-handoff sidecar, which renders the runtime
`footer.mjs`, the ADR-0031 continue-vs-fresh session handoff included, on that
command's stderr. It is advisory and pointer-only, and never mutates host
session context. The workflow is then terminal, and the Stop hook archives it
once every archive gate passes; until then `${{persona}}:start` on this branch
(`/{{persona}}:start` on Claude) finds it and refuses to resume it (C109), so
start the next deliverable after the archive (`${{persona}}:resume archive`,
`/{{persona}}:resume archive` on Claude, archives it at once), or on another
branch. Do not hand-compose a second footer or hand-pass the
projection; surface the emitted one. On a detached HEAD the branch-based
preflight reports "no active branch context" and never recommends a fresh
session (ADR-0018 §sub-2); the path-targeted terminal sidecar renders the
footer as on a branch, its continue-vs-fresh advice included.
`${{persona}}:start` on Codex surfaces the footer as `/{{persona}}:start`
does. Wiring: `core/skills/_shared/references/session-handoff.md`.

Converged, after the footer, state the step that follows, the owner's save and commit,
with its `session` field (`../_shared/references/entry-routing-contract.md` § Session advice).
Not converged, the stop states the next step that resolves the flagged item
with its `session` field (`../_shared/references/entry-routing-contract.md` § Session advice).

On Claude the Stop hook fires at **every turn end**, so that terminal write puts
the workflow in front of the archive gates at the end of **that same turn**, not
at session close — it archives then if every gate passes, and otherwise stays
marked for a later Stop to re-evaluate. Clearing the marker
(`--terminal-marker false`, with set-terminal's full flag set) works only before
that Stop fires and does not restore the previous phase. On Codex the hook runs
only once the operator has trusted the plugin hooks (`/hooks`), so evaluation
waits. Full contract: `core/skills/_shared/references/session-handoff.md`
§ Archive timing.
