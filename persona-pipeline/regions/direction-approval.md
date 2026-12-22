### Record the owner's approval

Where the owner approves a direction, the approval is recorded from a
private directory of the path's own. The direction and what the owner was
shown reach `state.mjs` as files you write with your file-writing tool
(step 3), never in a block: in shell source a quote,
`$`, backtick or line of them would be read as code (ADR-0059, amendment of
2026-10-10). An id or a digest is never copied into a block by hand either:
the context read keeps it in `context.json`, which the recording block reads.

1. Before you ask, create the directory, and note the path it prints:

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

2. Read the context, with `TEXT_DIR` set to that directory. It prints one JSON object and keeps it as `context.json` in the
   directory: `decide` (the latest decide note's `note_digest`, or null when
   the workflow holds none), `plan`, the latest `plan_verify_attempt`, and
   `approval` and `mark`, each `absent`, `unreadable`, `not-current` or
   `current` with why. When `decide` is null, ask nothing yet: record the
   decide note first, then read the context again.
   Show the owner the direction and the plan outline, and ask once. On a
   decide conflict path the owner's selection is that one answer: ask
   nothing more, and write the selected direction as the answer.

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
CONTEXT="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" direction-context --workflow-path "$ACTIVE")" || exit $?
# Kept for the recording block, which reads it rather than an id or a digest
# copied by hand.
printf '%s\n' "$CONTEXT" > "$TEXT_DIR/context.json" || exit 1
printf '%s\n' "$CONTEXT"
```

3. Once the owner has answered, approving the direction and the outline in
   one answer: with your file-writing tool, not the shell, create in the
   directory `direction.txt`, the approved direction in one line of at most
   200 bytes, and `shown.txt`, the direction and the plan outline exactly as
   you showed them. Each ends with one newline, which the script removes.
   When the owner asks for another direction instead, keep the directory:
   step 2 runs again in it after the new decide note, before you ask again.

4. Run the block with `TEXT_DIR` set to that directory. It binds the
   approval to the decide result `context.json` holds; a decide note or run
   recorded since then, or an approval recorded since, stops it: run step 2
   again and ask the owner about that result. The block releases the directory once its write succeeded; a
   block that stops keeps it for its rerun.

```bash
TEXT_DIR='<directory from step 1>'
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA={{name}}
# The context the owner was asked against, as the context read kept it; a
# missing one stops the block before any write.
grep -q '[^[:space:]]' "$TEXT_DIR/context.json" 2>/dev/null || { echo "✗ context.json in TEXT_DIR ($TEXT_DIR) is missing; run the context read first. Nothing was written." >&2; exit 1; }
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch; nothing was written." >&2; exit 1; }
# The texts the agent wrote with its file tool: state.mjs reads them itself.
for TEXT_FILE in direction.txt shown.txt; do
  grep -q '[^[:space:]]' "$TEXT_DIR/$TEXT_FILE" 2>/dev/null || { echo "✗ $TEXT_FILE in TEXT_DIR ($TEXT_DIR) is missing or blank; write it with the file tool first. Nothing was written." >&2; exit 1; }
done
# Records only: the approval, bound to the decide result the context holds,
# which the script compares with the workflow under its lock; no note and no
# history event, so the next step the verb recorded stays as it was.
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" direction-approve \
  --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
  --direction-file "$TEXT_DIR/direction.txt" --shown-file "$TEXT_DIR/shown.txt" \
  --context-file "$TEXT_DIR/context.json" || exit $?
# ADR-0059 Decision 10, item 1 — the approval is recorded: no block, rerun or
# continuation reads the directory again.
RELEASE_PATH="$TEXT_DIR"
{{> tmpdir-release}}
```

### Record the plan's mark

After the plan note is final (the compose finalize; in a start lifecycle,
Phase 3's plan note), judge whether the plan stays within the approved
direction, from a private read directory of this path's own: programs
write it alone (the context read keeps `context.json` there), and the
recording block reads the approval from it.

1. Create the directory, and note the path it prints:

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

2. Read the context, with `READ_DIR` set to that directory. It prints one JSON object and keeps it as `context.json` in the
   directory: `decide` (the latest decide note's `note_digest`, or null when
   the workflow holds none), `plan`, the latest `plan_verify_attempt`, and
   `approval` and `mark`, each `absent`, `unreadable`, `not-current` or
   `current` with why.

```bash
READ_DIR='<directory from step 1>'
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
PERSONA={{name}}
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
CONTEXT="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" direction-context --workflow-path "$ACTIVE")" || exit $?
# Kept for the recording block, which reads it rather than an id or a digest
# copied by hand.
printf '%s\n' "$CONTEXT" > "$READ_DIR/context.json" || exit 1
printf '%s\n' "$CONTEXT"
```

3. Set `CONFIDENCE` to `HIGH` only when the approval is `current`, no
   finding the plan took in changes the direction, no CRITICAL its plan-verify
   raised is still open in the plan as recorded, the plan neither adds nor
   drops a deliverable, and no owner gate is pending (outside a start
   lifecycle, the proposal you recorded must also be `HIGH`); to `MEDIUM` when the plan stays within the direction but you
   are not sure of it. A plan that changes the direction, or adds or drops a
   deliverable, records no mark: set it to `NONE`, which also withdraws a
   mark recorded earlier for the same plan, and the owner decides (a
   deliverable added or dropped ends compose on the `scope-routing` gate).
   With no approval in `context.json` the block writes nothing and says so:
   a compose with none keeps its plan approval. The block binds the mark to
   the plan, its plan-verify attempt and the approval `context.json` holds;
   one recorded since stops it (read the context and judge again). With
   the approval `not-current` there is nothing current to judge against:
   set `NONE`, and the owner approves again. It
   releases the directory once it is done; a block that stops keeps it for
   its rerun.

```bash
READ_DIR='<directory from step 1>'
CONFIDENCE='<HIGH|MEDIUM|NONE>'
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA={{name}}
case "$CONFIDENCE" in
  HIGH|MEDIUM|NONE) ;;
  *) echo "✗ CONFIDENCE is not HIGH, MEDIUM or NONE; nothing was written." >&2; exit 1 ;;
esac
# The approval the plan was judged against, as the context read kept it:
# absent writes nothing; unreadable stops, keeping the directory.
APPROVAL_STATE="$(node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(c.approval?.state??""))' "$READ_DIR/context.json")" || { echo "✗ context.json in READ_DIR ($READ_DIR) cannot be read; run the context read first. Nothing was written." >&2; exit 1; }
case "$APPROVAL_STATE" in
  absent) echo "No mark: the workflow records no direction approval; the plan approval stays as it is." ;;
  current|not-current)
    REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
    ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
    [ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch; nothing was written." >&2; exit 1; }
    # Records only: the judgment of the plan the context holds, against its
    # approval, which the script compares with the workflow under its lock;
    # NONE withdraws a mark recorded for that plan and approval.
    node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" direction-mark \
      --workflow-path "$ACTIVE" --host "${AGENTIC_HOST:-claude}" \
      --confidence "$CONFIDENCE" --context-file "$READ_DIR/context.json" || exit $?
    ;;
  *) echo "✗ The approval in context.json is $APPROVAL_STATE; it cannot be judged against. Nothing was written." >&2; exit 1 ;;
esac
# ADR-0059 Decision 10, item 1 — the mark is judged: no block, rerun or
# continuation reads the directory again.
RELEASE_PATH="$READ_DIR"
{{> tmpdir-release}}
```
