# The direction approval and the plan's mark

ADR-0074 Decision 3, item 2 (owner's decision of 2026-12-06). The direction
is the owner's; the plan of work follows it. Two records hold that on the
workflow, written whether interactive continuation is on or not:

- **The direction approval** (`direction_approval`). Where the owner approves
  a direction (`/engineer:start` Phase 1, a standalone `/engineer:decide`),
  show the direction together with the **outline of the plan it leads to**:
  the deliverable in one line, then the work in a few items (what changes,
  where, and how it is checked), enough for the owner to see what the
  direction commits to. Ask one question; one answer approves both. Record
  that answer as "Record the owner's approval" below says. It is bound to the decide result the
  owner saw: the latest decide note (`### Phase 1: Decide (synthesized)`), its
  digest, and the run that decide settled.
- **The plan's mark** (`compose_within_direction`). After a plan compose (a
  standalone `/engineer:compose --profile=plan`, `/engineer:start` Phase 3),
  record whether the plan stays within the approved direction: `HIGH` only
  when no finding the plan took in changes the direction and the plan neither
  adds nor drops a deliverable; `MEDIUM` otherwise within the direction; no
  mark when the owner must decide ("Record the plan's mark" below).

With interactive continuation off, and on Codex, neither record changes a stop:
the owner approves the direction, and the plan of Phase 3 and of a standalone
plan compose. Under interactive continuation the direction is still the
owner's to approve, and its recorded answer is what leads on; a plan
approval passes without another question only when the approval is current,
the latest `plan-verify` attempt after it reads `passed` or `concerns`, and
the mark is `HIGH` for the latest plan note against that approval.

Both writes record only the record (no phase note, no history event), so they
may follow the verb's last write and leave its recorded next step as it was.
A later decide, plan or plan-verify attempt makes the earlier record not
current, which `direction-context` reports; no write deletes one for that.
The one removal is a `NONE` judgment's, of a mark recorded for the same plan
and approval. Each write compares the context it was given with the workflow
under its lock and refuses what moved since: the decide result, the approval,
the plan, the latest plan-verify attempt (registered or settled), and the
mark itself. The same judgment again writes nothing. A plan or decide note
holds no line beginning `### Phase ` (write a plan's phases as `####` or a
list): such a line ends the note the record is bound to. A record this version cannot
read is never replaced. Founder and designer keep their approvals as
they are: these writes are engineer's (`commit_surface`).

**Codex.** The blocks below find the plugin root as Claude Code does. On
Codex, inside `$engineer:start`, run the same `state.mjs` calls inline,
as its SKILL.md runs its other writes: `<plugin-root>` (the path the skill
was read from, cut before `/core/skills/`) in place of the root lines, and
`--host codex`. Run the blocks themselves with those two changes, their
directory steps included, and write the texts with the file tool, never in a
command (ADR-0059). A direct `$engineer:decide` or `$engineer:compose` skill
mention writes no workflow state (honest scope, ADR-0001 §5), so it records
neither.

**Known limits.** A standalone decide asks the owner after its last write, so
the Stop hook may archive the workflow at the end of the asking turn when its
other gates pass (HEAD moved since the baseline, the rare case for a decide);
the approval then has no workflow to land on, and the owner approves again
in the next lifecycle. A block finds the active workflow afresh, so a
workflow switched on the branch between the context read and the write is
refused by its workflow check, but a lifecycle note written in that window
lands on the new workflow.

<!-- pipeline:begin direction-approval -->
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
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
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
if grep -q -e "'tmpdir-make'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
  if [ -n "${MAKE_PARENT:-}" ]; then
    MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind op --parent "$MAKE_PARENT")" && MAKE_RC=0 || MAKE_RC=$?
  else
    MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind "$MAKE_KIND")" && MAKE_RC=0 || MAKE_RC=$?
  fi
elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
  MAKE_RC=old
else
  echo "✗ Cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs; no directory was made." >&2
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
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
PERSONA='engineer'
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
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA='engineer'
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
# ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
# empty), cleanup only. On standard error the CLI's own line, or one of these
# when its result cannot be read; the block's standard output and exit status
# stay what its own work set, errexit or not.
if [ -n "${RELEASE_PATH:-}" ]; then
  if grep -q -e "'tmpdir-release'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
    RELEASE_REPORT="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
    node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
      || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
  elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
    echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
  else
    echo "agentic-dir release: the result is unknown (cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
  fi
fi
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
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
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
if grep -q -e "'tmpdir-make'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
  if [ -n "${MAKE_PARENT:-}" ]; then
    MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind op --parent "$MAKE_PARENT")" && MAKE_RC=0 || MAKE_RC=$?
  else
    MADE_DIR="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-make --kind "$MAKE_KIND")" && MAKE_RC=0 || MAKE_RC=$?
  fi
elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
  MAKE_RC=old
else
  echo "✗ Cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs; no directory was made." >&2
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

2. Read the context, with `READ_DIR` set to that directory. It prints one JSON object and keeps it as `context.json` in the
   directory: `decide` (the latest decide note's `note_digest`, or null when
   the workflow holds none), `plan`, the latest `plan_verify_attempt`, and
   `approval` and `mark`, each `absent`, `unreadable`, `not-current` or
   `current` with why.

```bash
READ_DIR='<directory from step 1>'
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A fresh shell: the workflow is found again here, never carried from an
# earlier block.
PERSONA='engineer'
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
ROOT_OVERRIDE="$(printenv 'AGENTIC_ENGINEER_ROOT' || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/'engineer' -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA='engineer'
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
# ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
# empty), cleanup only. On standard error the CLI's own line, or one of these
# when its result cannot be read; the block's standard output and exit status
# stay what its own work set, errexit or not.
if [ -n "${RELEASE_PATH:-}" ]; then
  if grep -q -e "'tmpdir-release'" "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" 2>/dev/null; then
    RELEASE_REPORT="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
    node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
      || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
  elif [ -r "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" ]; then
    echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
  else
    echo "agentic-dir release: the result is unknown (cannot read $CLAUDE_PLUGIN_ROOT/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
  fi
fi
```
<!-- pipeline:end direction-approval -->
