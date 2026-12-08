The decide result reaches `state.mjs` as a file you write with your file-writing
tool, never in the block: in shell source a quote, `$` or backtick of it
would be read as code (ADR-0059, amendment of 2026-10-10). Before the block:

1. Create a private directory for it, and note the path it prints:

```bash
# A private text directory, marked so that the step that reads it last
# releases it (ADR-0059 Decisions 9 and 10).
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
MAKE_KIND='text'
MAKE_PARENT=''
{{> tmpdir-make}}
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
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
PERSONA={{name}}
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
{{> tmpdir-release}}
```
