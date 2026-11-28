---
name: finalize
description: "Closes an orchestrator macro plan with remaining work intentionally deferred. Codex skill mirror for /orchestrator:finalize and ADR-0019 finalize lifecycle."
---

# Finalize (orchestrator lifecycle skill)

`finalize` closes a macro plan when remaining subtasks should be
recorded as `deferred` for a future revision. It preserves the
ADR-0019 three-step ritual:

1. bulk transition non-terminal subtasks to `deferred`;
2. archive or detach active engineer children with no parent lock held;
3. set macro terminal markers to `current_phase: finalized` and
   `terminal_marker: true`.

This is the Codex skill mirror of `commands/finalize.md`. Preserve that
command file as the canonical Claude runbook.

---

## Host availability

| Operation | Claude | Codex |
|-----------|--------|-------|
| Resolve macro via `find-active` / `find-macro` | Yes | Yes |
| Bulk subtask transition to `deferred` | `--host claude` | `--host codex` |
| Engineer child `stop-archive` / `detach-archive` pass | Yes | Yes |
| Set macro terminal markers | `--host claude` | `--host codex` |
| Macro auto-archive Stop hook | Automatic on Claude Stop | Automatic after the bundled hooks load (generic `[features].hooks`) + `/hooks` review/trust; manual helper fallback: `adapters/codex/hooks/stop.mjs` |

---

## Command resolution

| Concern | Claude | Codex |
|---------|--------|-------|
| Entry | `/orchestrator:finalize [--workflow=<macro-id>]` | `$orchestrator:finalize [--workflow=<macro-id>]` |
| Canonical command runbook | `commands/finalize.md` | `commands/finalize.md` is the behavioral source |
| Plugin root | `$CLAUDE_PLUGIN_ROOT` or Claude cache fallback | For a mentioned `orchestrator` skill, the plugin directory that contains it: Codex injects a mentioned skill with its absolute path (`<path>…/core/skills/<skill>/SKILL.md</path>`), and dropping `/core/skills/<skill>/SKILL.md` from it leaves the root, which holds `.codex-plugin/plugin.json`. If that path is no longer in context, for example after compaction, a new mention of the skill supplies it again. With the default Codex home and the `agentic-plugins` marketplace added from Git, the root is `~/.codex/plugins/cache/agentic-plugins/orchestrator/<version>`, the versioned copy Codex loads skills from, and `~/.codex/.tmp/marketplaces/agentic-plugins/plugins/orchestrator` is the marketplace checkout, which tracks the repository's `main` branch, not that copy. |
| Host flag | `--host claude` | `--host codex` |

---

## Phase 0 - Resolve macro

The arguments reach the block through an args file, never as shell source
(ADR-0059, C134(a)): typed into a command, a quote, `$` or backquote in them
would be read as code. Create a private directory for it
(`mktemp -d "${TMPDIR:-/tmp}/agentic-args.XXXXXX"`, noting the path it
prints), write `args.json` in it with your file-editing tool, holding
`{"agentic_args": 1, "text": "…"}` with `text` set to the arguments exactly
as typed, as a JSON string (`""` when there are none), and put that path in
the block's `ARGS_DIR` line. The block reads it with `state.mjs command-args
--command finalize` (grammar: `scripts/lib/command-args.mjs`), as
`commands/finalize.md` Phase 0 does, which removes the file and its directory
once read, so each run of the block takes a new args file; any argument but
`--workflow=<macro-id>`, and a word holding a quote or backslash, is refused.
It resolves the macro by that id (refused unless basename-shaped; `state.mjs
resolve-workflow` looks in the orchestrator workflow homes of this checkout's
read set, ADR-0067 Decision 4, item 2, and exits non-zero when no root holds
it, 3, or two files do, 1), else the active macro of the current branch, else
the macro whose plan names it (`find-macro`). Every later phase uses the path
a program found, never the id you were given.

## Phase 1 - Bulk transition to deferred

Before the first write the block joins the macro's run lock (ADR-0067
Decision 4, item 5): an autopilot run or another session holding it refuses,
naming the holder, and nothing is written. The holds are checked next
(ADR-0068 Decision 2, item 8): an open persona operation in a lane, a busy
lane, holds that cannot be read, or (the holds on) an engineer whose archive
is not hold-aware stops the block, naming each, and nothing is written. Then
`bulk-subtask-status` moves every `pending`, `blocked` and `in_progress`
subtask to `deferred` under the macro file lock, which it releases when it
returns: the lock is never held while the children are archived.

## Phase 2 - Archive or detach engineer children

The block resolves and preflights the engineer plugin with
`scripts/discover-engineer.mjs` (`preflight --purpose lifecycle`: this path
needs only the engineer's detach-archive / stop-archive, not the ADR-0062
dispatch capability).

It scans the canonical and legacy engineer workflow homes of every root
`state.mjs scan-roots --repo-root <checkout>` prints (the read set, then
every other worktree, ADR-0067 Decision 1(b)) for files whose frontmatter has
`parent_workflow == <macro id>`, each physical file once. It stops when
scan-roots fails (the worktrees cannot be listed), and counts a file that
cannot be read as a failure: either could hide a child.

For each child:

- if the child's branch HEAD exists and the child is terminal, it invokes
  engineer `state.mjs stop-archive` with the child's branch HEAD;
- otherwise (no baseline branch, or a branch that is gone) it invokes engineer
  `state.mjs detach-archive`;
- when `stop-archive` answers with an envelope of `archived: false`, whatever
  its `reason` (`gate-not-met`, or `held-lane` for a child in a held lane,
  ADR-0068 Decision 2, item 7), it invokes engineer `state.mjs detach-archive`
  for that child, as `commands/finalize.md` does: that answer is not a
  failure;
- it counts failures (a `stop-archive` or `detach-archive` that fails, or
  prints no envelope) and stops before Phase 3 if any child failed to archive.

Every engineer-side CLI invocation uses `$ENGINEER_PLUGIN_ROOT` in argv,
never a rebound `$CLAUDE_PLUGIN_ROOT`.

## Phase 3 - Set macro terminal markers

Only when every child was archived or detached does the block set the macro
`current_phase: finalized` and `terminal_marker: true`, then retire the
macro's holds. The macro then passes A1/A2/A3; A4 passes once no active
engineer children remain.

---

## The block — Phases 0 to 3, in one shell call

One block, run in one shell call (bash or zsh; it uses nothing a POSIX `sh`
lacks): every value it uses is a field of its parsed arguments or something it read itself, so it
runs as written in a fresh shell, and nothing is carried from one call to the
next. The admission it joins is held from the join to its last line, and one
EXIT trap releases it on every exit after the join: a refusal, a child that
failed to archive after the bulk write, the terminal write's failure, and
success (ADR-0067 Decision 4, item 5).

A stop after the bulk write leaves the subtasks `deferred` and the macro not
terminal. Fix the cause the block printed, write a new args file and run the
block again: it joins again, the bulk transition finds nothing left to move,
and it scans the children afresh before it sets the marker, so a child that
appeared or changed since the first run is archived or detached first.

```bash
ARGS_DIR='<directory from mktemp>'
DETECTED_HOST=codex
# --- Phase 0: the macro plan ---
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
GIT_BRANCH="$(git branch --show-current)"
[ -n "$GIT_BRANCH" ] || { echo "✗ Detached HEAD — orchestrator macros are branch-anchored, as commands/finalize.md refuses it." >&2; exit 1; }
ARGS_JSON="$(node "<orchestrator-plugin-root>/scripts/state.mjs" command-args \
  --command finalize --args-file "$ARGS_DIR/args.json")" || exit 1
ARG_WORKFLOW_ID="$(printf '%s' "$ARGS_JSON" | node -e 'let d="";process.stdin.setEncoding("utf8").on("data",c=>d+=c).on("end",()=>process.stdout.write(JSON.parse(d).workflow_id))')" || exit 1
if [ -n "$ARG_WORKFLOW_ID" ]; then
  case "$ARG_WORKFLOW_ID" in
    */*|*\\*|..|.*) echo "✗ --workflow=$ARG_WORKFLOW_ID is not a basename-shaped workflow id." >&2; exit 1;;
  esac
  MACRO_PATH="$(node "<orchestrator-plugin-root>/scripts/state.mjs" resolve-workflow \
    --repo-root "$REPO_ROOT" --workflow-id "$ARG_WORKFLOW_ID")" || exit 1
else
  MACRO_PATH="$(node "<orchestrator-plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit 1
  if [ -z "$MACRO_PATH" ]; then
    MACRO_PATH="$(node "<orchestrator-plugin-root>/scripts/state.mjs" find-macro \
      --repo-root "$REPO_ROOT" --subtask-branch "$GIT_BRANCH")" || exit 1
  fi
fi
[ -n "$MACRO_PATH" ] || { echo "✗ No macro workflow references branch '$GIT_BRANCH'; name one with --workflow." >&2; exit 1; }
MACRO_ID="$(basename "$MACRO_PATH" .md)"
echo "→ Finalizing macro: $MACRO_ID (host=$DETECTED_HOST)"
# What Phase 0 found, the path a program resolved (never the id you were given).
printf 'MACRO_PATH=%s\nMACRO_ID=%s\n' "$MACRO_PATH" "$MACRO_ID"

# --- Phase 1: the bulk transition ---
# ADR-0067 Decision 4, item 5 — join the macro's run lock before the first
# write: a run or another session holding it refuses here, naming the holder,
# and nothing is written. The trap releases the admission on every exit from
# here, after Phase 3's last write included; no later line sets another trap.
ADMISSION="$(node "<orchestrator-plugin-root>/scripts/state.mjs" admission join \
  --macro "$MACRO_ID" --checkout "$REPO_ROOT" --command finalize --host "$DETECTED_HOST")" || exit 1
release_admission() {
  node "<orchestrator-plugin-root>/scripts/state.mjs" admission release \
    --macro "$MACRO_ID" --checkout "$REPO_ROOT" --admission "$ADMISSION"
}
trap 'release_admission' EXIT
# ADR-0068 Decision 2, item 8 — the holds are checked before the first bulk
# status write: an open persona operation in a lane, a busy lane, holds that
# cannot be read, or (the holds on) an engineer whose archive is not
# hold-aware stops here, naming each, and nothing is written.
HOLDS_ENGINEER_ROOT="$(node "<orchestrator-plugin-root>/scripts/discover-engineer.mjs" discover 2>/dev/null)" || HOLDS_ENGINEER_ROOT=''
node "<orchestrator-plugin-root>/scripts/state.mjs" holds-preflight \
  --workflow-path "$MACRO_PATH" --engineer-root "$HOLDS_ENGINEER_ROOT" || exit 1
# The macro file lock is held only inside this call: it is released before the
# children are archived below (ADR-0019 §6 lock order).
node "<orchestrator-plugin-root>/scripts/state.mjs" bulk-subtask-status \
  --workflow-path "$MACRO_PATH" \
  --host "$DETECTED_HOST" \
  --from-statuses pending,blocked,in_progress \
  --to-status deferred || exit 1

# --- Phase 2: the engineer children, no parent lock held ---
ENGINEER_PLUGIN_ROOT="$(node "<orchestrator-plugin-root>/scripts/discover-engineer.mjs" discover)"  # stderr kept: a cross-host fallback is reported there (ADR-0061)
[ -n "$ENGINEER_PLUGIN_ROOT" ] || { echo "✗ engineer plugin not found — cannot detach children. Install engineer, or set AGENTIC_ENGINEER_ROOT to its root." >&2; exit 1; }
node "<orchestrator-plugin-root>/scripts/discover-engineer.mjs" preflight --root "$ENGINEER_PLUGIN_ROOT" --purpose lifecycle || exit 1
# ADR-0067 Decision 1(b) — every root of the repository, each file once;
# scan-roots fails rather than leave a worktree out, and so does this step.
SCAN_ROOTS="$(node "<orchestrator-plugin-root>/scripts/state.mjs" scan-roots --repo-root "$REPO_ROOT")" || {
  echo "✗ Could not list the repository's worktrees to scan for children of $MACRO_ID (see the error above); refusing to close the macro over a child left unseen." >&2
  exit 1
}
STEP2_RC=0
env MACRO_ID="$MACRO_ID" REPO_ROOT="$REPO_ROOT" SCAN_ROOTS="$SCAN_ROOTS" \
  ENGINEER_PLUGIN_ROOT="$ENGINEER_PLUGIN_ROOT" DETECTED_HOST="$DETECTED_HOST" \
  node -e '
    const fs = require("fs/promises");
    const path = require("path");
    const { execFile } = require("child_process");
    const { promisify } = require("util");
    const execFileAsync = promisify(execFile);
    const { MACRO_ID, REPO_ROOT, SCAN_ROOTS, ENGINEER_PLUGIN_ROOT, DETECTED_HOST } = process.env;
    const ENG_STATE = path.join(ENGINEER_PLUGIN_ROOT, "scripts/state.mjs");
    let failures = 0;
    (async () => {
      const ID_RE = /^[a-z]+-[0-9]{8}T[0-9]{6}Z-[0-9a-f]+\.md$/;
      const DIRS = JSON.parse(SCAN_ROOTS).flatMap((root) => [
        path.join(root, ".agentic-plugins", "state", "engineer", "workflows"),
        path.join(root, ".claude", "agentic-engineer", "workflows"),
      ]);
      // One file reached through two roots (a linked home) is one child.
      const seen = new Set();
      for (const dir of DIRS) {
        let entries;
        try { entries = await fs.readdir(dir); }
        catch (err) { if (err.code === "ENOENT") continue; throw err; }
        for (const name of entries) {
          if (!ID_RE.test(name)) continue;
          let childPath;
          try { childPath = await fs.realpath(path.join(dir, name)); }
          catch (err) { if (err.code === "ENOENT") continue; throw err; }
          if (seen.has(childPath)) continue;
          seen.add(childPath);
          // Only a file gone since the listing is no child: one that cannot
          // be read may belong to this macro, so it counts as a failure.
          let text;
          try { text = await fs.readFile(childPath, "utf8"); }
          catch (err) {
            if (err.code === "ENOENT") continue;
            process.stderr.write(`  ! cannot read ${childPath}: ${err.code || err.message}\n`);
            failures += 1;
            continue;
          }
          const fmM = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
          if (!fmM) continue;
          const parentM = fmM[1].match(/^parent_workflow:\s*(?:"([^"]+)"|'"'"'([^'"'"']+)'"'"'|(\S+))\s*\r?$/m);
          if (!parentM) continue;
          if ((parentM[1] ?? parentM[2] ?? parentM[3]) !== MACRO_ID) continue;
          let frontmatter;
          try {
            const { stdout } = await execFileAsync(process.execPath, [ENG_STATE, "read", "--workflow-path", childPath], { encoding: "utf8" });
            frontmatter = JSON.parse(stdout);
          } catch (err) {
            process.stderr.write(`  ! failed to read ${name}: ${err.message}\n`);
            failures += 1;
            continue;
          }
          const branch = frontmatter?.git_baseline?.branch;
          if (typeof branch !== "string" || branch.length === 0) {
            process.stderr.write(`  ! child ${name} has no git_baseline.branch — falling back to detach-archive\n`);
            await detachArchive(childPath);
            continue;
          }
          let branchHead = "", branchSubject = "";
          try {
            branchHead = (await execFileAsync("git", ["-C", REPO_ROOT, "rev-parse", "--verify", `refs/heads/${branch}`], { encoding: "utf8" })).stdout.trim();
            branchSubject = (await execFileAsync("git", ["-C", REPO_ROOT, "log", "-1", "--pretty=%s", branchHead], { encoding: "utf8" })).stdout.trim();
          } catch {
            process.stderr.write(`  ! child ${name} branch ${branch} unresolved — routing to detach-archive\n`);
            await detachArchive(childPath);
            continue;
          }
          let envelope;
          try {
            const r = await execFileAsync(process.execPath, [
              ENG_STATE, "stop-archive", "--workflow-path", childPath, "--host", DETECTED_HOST,
              "--repo-root", REPO_ROOT, "--head-sha", branchHead, "--head-subject", branchSubject,
            ], { encoding: "utf8" });
            envelope = JSON.parse(r.stdout.trim());
          } catch (err) {
            process.stderr.write(`  ! engineer stop-archive failed for ${name}: ${err.message}\n`);
            failures += 1;
            continue;
          }
          if (envelope.archived) {
            process.stdout.write(`  ✓ terminal child archived: ${name} → ${envelope.to}\n`);
          } else {
            // archived: false is no failure, whatever its reason (gate-not-met,
            // held-lane): the child is detached instead.
            process.stdout.write(`  · child ${name} not archivable (${envelope.reason}) → detach-archive\n`);
            await detachArchive(childPath);
          }
        }
      }
      async function detachArchive(childPath) {
        try {
          const r = await execFileAsync(process.execPath, [
            ENG_STATE, "detach-archive", "--workflow-path", childPath, "--host", DETECTED_HOST, "--repo-root", REPO_ROOT,
          ], { encoding: "utf8" });
          const env = JSON.parse(r.stdout.trim());
          if (env.detached) {
            process.stdout.write(`  ✓ mid-flight child detached: ${path.basename(childPath)} → ${env.to}\n`);
          } else {
            process.stderr.write(`  ! detach-archive no-op for ${path.basename(childPath)}: ${env.reason}\n`);
            failures += 1;
          }
        } catch (err) {
          process.stderr.write(`  ! detach-archive threw for ${path.basename(childPath)}: ${err.message}\n`);
          failures += 1;
        }
      }
    })()
      .catch((err) => { process.stderr.write(`  ! finalize step 2 error: ${err.message}\n`); failures += 1; })
      .finally(() => {
        if (failures > 0) {
          process.stderr.write(`✗ ${failures} engineer child(ren) failed to archive in finalize step 2.\n`);
          process.exitCode = 3;
        }
      });
  ' || STEP2_RC=$?
if [ "$STEP2_RC" -ne 0 ]; then
  echo "✗ Step 2 did not archive every engineer child (exit $STEP2_RC; see above) — refusing to set macro terminal markers." >&2
  echo "  Reconcile the child named above, then run this block again with a new args file: it rejoins, rescans and only then sets the marker." >&2
  exit 1
fi

# --- Phase 3: the terminal markers ---
# ARCHIVE TIMING — on Claude the Stop hook fires at EVERY turn end, so the
# macro archive gates are evaluated at the end of THIS turn, not at session
# close; if a gate fails (a subtask still non-terminal, an engineer child
# still active) the macro stays marked and a later Stop re-evaluates it.
# Clearing the marker with `--terminal-marker false` works only before that
# Stop fires, needs set-terminal's full flag set (--workflow-path, --host,
# --terminal-phase), and does not reopen the subtasks /finalize or /abort
# already closed. Once archived the macro is outside find-active, so recovery
# is a fresh /orchestrator:plan. On Codex the Stop hook runs only once the
# operator has trusted the plugin hooks (`/hooks`), so evaluation waits.
node "<orchestrator-plugin-root>/scripts/state.mjs" set-terminal \
  --workflow-path "$MACRO_PATH" \
  --host "$DETECTED_HOST" \
  --terminal-phase finalized \
  --terminal-marker true \
  --next-action archive || exit $?
# ADR-0068 Decision 2, item 8 — only after the terminal write, the macro's
# holds retire: its holds directory goes. One that waits says why on stderr,
# and a later Stop retries it.
node "<orchestrator-plugin-root>/scripts/state.mjs" holds-retire \
  --workflow-path "$MACRO_PATH" --macro-end true || true
echo "✓ macro $MACRO_ID marked terminal (current_phase=finalized, terminal_marker=true)."
```

---

## A stranded admission

The trap cannot run when the shell is killed outright (a `SIGKILL`, a host
that ends the call without letting it exit), and an older copy of this skill,
which ran each phase in a shell call of its own and carried the admission by
hand, could stop between calls without releasing it. Either leaves the
session's entry in the macro lock, and the next join, of this block or of
`/orchestrator:next`, `:done`, `:abort` or `:resume`, refuses with `an
interactive session holds …`, naming the command, the checkout, the host, the
age and the admission id, and ends with the release command, `state.mjs
admission release` with that macro, checkout and admission filled in.

The owner runs it, with `node` and this plugin root's `scripts/state.mjs`,
only after confirming that the invocation which joined is over: its session
gone, and no process it started still running (a shell killed outright can
leave its child scan, or an engineer `stop-archive` or `detach-archive`
it called, running on). An entry older than 4 hours is marked stale, which is
a prompt to judge, not proof. The values the refusal prints are data, not
shell source: pass each as one quoted argument (`--checkout "<the printed
checkout>"`), since a checkout path may hold a space. Then run the block
again with a new args file.

Never release an admission a live session or an autopilot run holds: this
block checks its admission only at the join, so a holder whose admission was
released goes on writing, and a second writer admitted beside it overlaps its
writes.

---

## Phase 4 - Codex Stop hook / fallback

Codex can load orchestrator's bundled Stop hook when the plugin is enabled,
generic `[features].hooks` (default on) is set, and the hook has passed Codex
review/trust.
After a successful Codex finalize, run the manual helper when plugin hooks are
disabled, not yet trusted, not active in the current host session, or the user
wants immediate archive parity:

```bash
node "<orchestrator-plugin-root>/adapters/codex/hooks/stop.mjs"
```

Claude runs the Stop hook automatically through the Claude plugin hook
binding.

---

## Completion

Report the macro id, deferred subtask count, child archive/detach
summary, whether Codex Stop hook automation is expected for the active session,
and whether the fallback helper was run. The runtime completion footer is
**code-emitted** on this verb's terminal path (ADR-0039): the macro terminal
write (`set-terminal`) fires the ADR-0031 session-handoff sidecar, which renders
the runtime `footer.mjs` on the command's stderr. Do not hand-compose the footer
or hand-pass the projection here; surface the emitted one. A finalized macro
normally projects `archive_gate=ready_to_archive` once every macro gate passes;
the footer reports whatever gate it computes — never archive from it. The render
computes identically on Codex; only auto re-injection of the next-session prompt
depends on the stage-appropriate Codex hook gate (generic `[features].hooks`,
default on) + a `/hooks` trust (operator-attested; not provable
non-interactively). The terminal footer resolves the macro by PATH (not by
branch), so it renders even on detached HEAD — the "no active branch context"
degradation applies only to the branch-resolved `/plan`/`/next` preflight.

---

## Anti-patterns

- Do not set terminal markers if any child failed to archive or detach.
- Do not hold the parent macro lock while archiving children.
- Do not split the block into several shell calls, or carry `ADMISSION`,
  `MACRO_ID` or `MACRO_PATH` from one call to another: the admission is
  released only by the trap of the call that joined it.
- Do not mark remaining work `completed`; finalize means `deferred`.
- Do not claim Codex Stop hook auto-archive runs automatically unless
  the stage-appropriate hook gate (generic `[features].hooks`, default on)
  and `/hooks` review/trust are complete for
  the active session.
