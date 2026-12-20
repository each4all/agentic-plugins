{{#capability dispatch_target}}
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

{{/capability}}
The profile reaches the block as a value a program reads, never as text you
fill into it (C133): `AGENTIC_PROFILE` when a dispatcher exported one (a
dispatched run, `/orchestrator:next`), else a file you write. When the
arguments name a profile and `AGENTIC_PROFILE` is unset or empty:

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
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
PERSONA={{name}}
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
    {{> continue-release}}
  fi
  return "$ENTRY_RC"
}
trap 'ENTRY_RC=$?; continue_entry_failed' EXIT
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
VERB={{verb}}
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
{{#capability dispatch_target}}
# ADR-0068 Decision 2, item 7 — this command's operation directory, which
# every run makes afresh: released here when the block fails (ADR-0059
# Decision 10, item 1), and otherwise by the finalize after the operation's
# last write.
unset OP_DIR
release_failed() {
  OWN_RC=$?
  if [ "$OWN_RC" -ne 0 ]; then
    RELEASE_PATH="$OP_DIR"
    {{> tmpdir-release}}
  fi
  ENTRY_RC="$OWN_RC"
  continue_entry_failed
}
trap release_failed EXIT
MAKE_KIND='op'
MAKE_PARENT=''
{{> tmpdir-make}}
OP_DIR="$MADE_DIR"
{{/capability}}
# W1a (ADR-0074 Decision 5, item 2) — a continued step's entry: its basis
# checked, and passed to the append below, its first write.
CONTINUE_TRANSITION="verb:$VERB"
{{> continue-basis}}
APPEND_OUT="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" --verb {{verb}} \
{{#capability dispatch_target}}
  --operation-dir "$OP_DIR" --open-operation verb \
{{/capability}}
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
  {{> continue-release}}
  exit "$APPEND_RC"
fi
if [ -n "$CLAIM_DIR" ] && ! printf '%s' "$APPEND_OUT" | grep -q -F -e '"basis_checked":true'; then
  echo "✗ The append did not report that it compared the continued step's basis (basis_checked); type the command yourself." >&2
  CLAIM_OPEN=''
  RELEASE_OUTCOME=stopped
  {{> continue-release}}
  exit 1
fi
# The first write passed the basis: the step holds the claim now, and its own
# continue block ends it after its last write.
CLAIM_OPEN=''
# ADR-0059 Decision 10, item 1 — the append recorded the profile: no block,
# rerun or continuation reads the directory again (nothing when it is empty).
RELEASE_PATH="$TEXT_DIR"
{{> tmpdir-release}}
{{#capability dispatch_target}}
echo "OP_DIR=$OP_DIR"
# ADR-0068 Decision 5 — the results a verification step recorded, read
# against the tree as it is now; nothing when the workflow holds no request.
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" verify-results \
  --workflow-path "$ACTIVE" --current-tree true --format text \
  || echo "⚠ The verification results could not be read (the error is above); ${VERB} goes on without them." >&2
{{/capability}}
```
