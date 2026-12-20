A close the last step's continue block started (its line
`CONTINUE_DIR=<path>`, ADR-0074 Decision 5) is entered with that directory:
set `CONTINUE_DIR` in the block to it; it stays empty when the owner typed
the command. The close then compares the basis recorded there in its first
write, and must report that it did. The block keeps the close's result in a
directory of its own and prints it as `CLOSE_DIR=<path>`: give that path to
§ Session advice's block, with `BOUNDARY` `close-done`, which continues into
the macro's done when the workflow is a macro's child, and releases the
directory otherwise.

```bash
# The directory a continue block printed as CONTINUE_DIR= when it started
# this close; empty when the owner typed the command.
CONTINUE_DIR=''
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA={{name}}
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
# W1a (ADR-0074 Decision 4, item 3) — a continued step's claim, taken by the
# last step's continue block, ends stopped on any failed exit of this block
# until the entry settles it: refused (and released) by the basis check, or
# passed to the close, whose first write compares it. CLAIM_OPEN names it
# while it is open; a trap the block sets later calls this one with its status.
CLAIM_DIR="$CONTINUE_DIR"
CONTINUE_HOST="${AGENTIC_HOST:-claude}"
CLAIM_OPEN="$CLAIM_DIR"
case "$CLAIM_OPEN" in '<'*) CLAIM_OPEN='' ;; esac
continue_entry_failed() {
  if [ "$ENTRY_RC" -ne 0 ] && [ -n "${CLAIM_OPEN:-}" ]; then
    CLAIM_OPEN=''
    RELEASE_OUTCOME=stopped
    {{> continue-release}}
  fi
  return "$ENTRY_RC"
}
trap 'ENTRY_RC=$?; continue_entry_failed' EXIT
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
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
{{> continue-basis}}
# W1a (owner decision O2 of 2026-12-20) — the close's result, kept in a
# directory of its own: § Session advice's check reads it (close-done), and
# the macro's done after it. Released here when the close fails.
unset CLOSE_DIR
release_close_failed() {
  OWN_RC=$?
  if [ "$OWN_RC" -ne 0 ]; then
    RELEASE_PATH="$CLOSE_DIR"
    {{> tmpdir-release}}
  fi
  ENTRY_RC="$OWN_RC"
  continue_entry_failed
}
trap release_close_failed EXIT
MAKE_KIND='text'
MAKE_PARENT=''
{{> tmpdir-make}}
CLOSE_DIR="$MADE_DIR"
node "$CLAUDE_PLUGIN_ROOT/scripts/phase7-commit.mjs" --mode close \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host "${AGENTIC_HOST:-claude}" "$@" \
  > "$CLOSE_DIR/close-result.json" && CLOSE_RC=0 || CLOSE_RC=$?
cat "$CLOSE_DIR/close-result.json"
if [ "$CLOSE_RC" -ne 0 ]; then
  CLAIM_OPEN=''
  RELEASE_OUTCOME=stopped
  {{> continue-release}}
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
