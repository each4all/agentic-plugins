Codex takes no continued step (ADR-0074 Decision 4, item 3): `CONTINUE_DIR`
stays empty there. The block keeps the close's result in a directory of its
own and prints it as `CLOSE_DIR=<path>`: give that path to § Session advice's
block, with `BOUNDARY` `close-done`, which stops on Codex with the macro's
done as the proposal and releases the directory.

```bash
# The directory a continue block printed as CONTINUE_DIR= when it started
# this close; empty when the owner typed the command.
CONTINUE_DIR=''
PERSONA={{name}}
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
    {{> continue-release-skill}}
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
{{> continue-basis-skill}}
# W1a (owner decision O2 of 2026-12-20) — the close's result, kept in a
# directory of its own: § Session advice's check reads it (close-done), and
# the macro's done after it. Released here when the close fails.
unset CLOSE_DIR
release_close_failed() {
  OWN_RC=$?
  if [ "$OWN_RC" -ne 0 ]; then
    RELEASE_PATH="$CLOSE_DIR"
    {{> tmpdir-release-skill}}
  fi
  ENTRY_RC="$OWN_RC"
  continue_entry_failed
}
trap release_close_failed EXIT
MAKE_KIND='text'
MAKE_PARENT=''
{{> tmpdir-make-skill}}
CLOSE_DIR="$MADE_DIR"
node "<plugin-root>/scripts/phase7-commit.mjs" --mode close \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host <claude|codex> "$@" \
  > "$CLOSE_DIR/close-result.json" && CLOSE_RC=0 || CLOSE_RC=$?
cat "$CLOSE_DIR/close-result.json"
if [ "$CLOSE_RC" -ne 0 ]; then
  CLAIM_OPEN=''
  RELEASE_OUTCOME=stopped
  {{> continue-release-skill}}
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
{{#capability dispatch_target}}
The Stop hook never notes a `close-complete` workflow on a parent macro,
because it made no commit. For a macro subtask its output names the next step,
`/orchestrator:done <subtask> --no-commit`, which needs a reason.
{{/capability}}
