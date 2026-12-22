{{^capability commit_surface}}
Phase 0 host-side bootstrap (argument intake, detached-HEAD guard,
clean-baseline gate, active-workflow branching) is owned by the entry path:
{{/capability}}
{{#capability commit_surface}}
Phase 0 host-side bootstrap (argument intake, detached-HEAD guard,
redundancy probe, clean-baseline gate, active-workflow branching) is owned by
the entry path:
{{/capability}}
`commands/start.md` carries the canonical bash on the Claude side, generated
from the shared start regions (ADR-0066). Direct `${{persona}}:start` on Codex
follows the same operational sequence inline, in this order, using the same
`scripts/state.mjs` CLI (the state writer is host-agnostic):

1. **Guard and find.** Refuse a detached HEAD (workflows are anchored to a
   branch), then `state.mjs find-active --repo-root <root>`, then
   `state.mjs autopilot-preflight --workflow-path <found> --host codex`
   before any write: it reports a pending owner gate and writes nothing.
2. **Active-workflow branching.** `workflow_type` `start` → resume. First,
   outside an autopilot run and when the `state.mjs` usage names it,
   `state.mjs continue-resume --workflow-path <found> --repo-root <root>
   --host codex`: it ends what an interrupted continuation left, or exits 2
   when another session holds the lifecycle's step, and then the start stops
   there. A step held before the resume wrote anything leaves nothing written;
   one another session took while the resume ended a gone claim keeps what the
   resume did (its `ended` and `budget` say it): report those. Its `position` and `phase` say where the
   lifecycle stood (`../_shared/references/phase-boundary.md` § Take a
   lifecycle up again). Then
   `state.mjs append --workflow-path <found> --host codex --clear-next-step
   true --event resumed --require-open true --expect-revision <its revision>
   --expect-digest <its digest>` (the last two only after a
   `continue-resume`; `--require-open` only when the `state.mjs` usage names
   it; an older one resumes without it).
   It refuses, under its own lock and writing nothing, a start whose
   lifecycle has ended and is not yet archived (C109: Phase 7 recorded its
   commit or closed without one or, without a commit surface, the last write
   left the owner's publish as the next step): the user archives it
   (`${{persona}}:resume archive`), then runs `${{persona}}:start` again.
   A marker a verb's finish-verb left mid-lifecycle is turned off in the
   write, and the lifecycle resumes; so does a file without the marker. Otherwise
   put an owner gate step 1 reported to the user
   first (once it is resolved, clear it with the phase the lifecycle
   continues at and that phase's next action, the owner's decision and the
   action each a file written with the file-writing tool:
   `--resolution-file`, `--next-action-file`; a `refine-cap` gate, or a
   `recurring-finding` gate of an open refine run, is never cleared so: only
   refine's Owner decision step, in the lifecycle's refine phase, clears it,
   through `state.mjs refine-cap --action clear` or `--action recurring`),
   then continue from its
   `current_phase`; no description is needed. Any other workflow
   (`verb-chain`, or a legacy one without the field) → typed conflict:
   refuse, writing nothing, its owner gate included — `start` must not
   absorb a single-verb workflow into lifecycle phase space. The user
   continues it with its `${{persona}}:<verb>`,
{{#capability commit_surface}}
   commits it (`${{persona}}:commit`),
{{/capability}}
   archives it (`${{persona}}:resume`) or switches branch, then runs
   `${{persona}}:start` again. Either type: when the arguments are a new
   request that does not belong to the active workflow, nothing is written;
   the proposal selects a worktree first (ADR-0067 Decision 8, item 3) —
   write the arguments into an args file and run `scripts/discover-runtime.mjs
   worktree-plan --repo-root <root> --args-file <path> --host codex --format
   text`, which prints the runtime:worktree planner's `git worktree add`
   command for the request — and the ordinary resume stays the selection when
   the request belongs to the workflow.
{{^capability commit_surface}}
3. **No active workflow.** The arguments are the description: the
   **clean-baseline gate** below, then `state.mjs create --workflow-type
   start --verb investigate --persona {{persona}} --original-request-file
   <the description's file>`. The description is text the user typed, so it
   reaches `state.mjs` as a file, never on the command line (ADR-0059,
   amendment of 2026-10-10): write it with the file-writing tool as
   `request.txt`, ending with one newline, in a private text directory made
   with the make block of **Inside the lifecycle** below (ADR-0059 Decision 9).
   Once `create` has recorded the request, that section's text-directory
   release block releases it; a failed `create` keeps it for the retry.
{{/capability}}
{{#capability commit_surface}}
3. **No active workflow.** The arguments are read from an args file, twice:
   first for the **redundancy probe** (`state.mjs diagnose-redundancy
   --repo-root <root> --base-branch <ref>`, informational — a failed probe
   never stops; a finding is put to the user for proceed or abort, and abort
   writes nothing), then, with a new args file, for the bootstrap: the
   **clean-baseline gate** below, then `state.mjs create --workflow-type
   start --verb investigate --persona {{persona}} --original-request-file
   <the description's file>`: the description the extractor read, program
   data the block writes to a file (`printf '%s\n' "$FEATURE"`) in a
   private text directory made with the make block of **Inside the
   lifecycle** below (ADR-0059 Decision 9), so a description beginning with
   `--` is never read as a flag (ADR-0059, amendment of 2026-10-10). Once
   `create` has recorded the request, that section's text-directory release
   block releases it; a failed `create` keeps it for the retry.

Argument parsing is `scripts/start-args.mjs --args-file <path>` on both
hosts (ADR-0059 Decision 7). The description, with any
`--base-branch <ref>` in it, goes into an args file — never into a command
line, where an apostrophe aborts the line and `;` or `$(…)` cuts or runs it.
Write `{"agentic_args": 1, "text": "…"}` with the file-editing tool into a
directory from `mktemp -d "${TMPDIR:-/tmp}/agentic-args.XXXXXX"`, then run
the extractor in the same shell as the steps that read `BASE_BRANCH` and
`FEATURE`. It removes the args file and its directory once it has read them,
so running it again needs a new args file:

```bash
ARGS_DIR='<directory mktemp printed>'
START_ARGS="$(node "<plugin-root>/scripts/start-args.mjs" --args-file "$ARGS_DIR/args.json")" || exit $?
printf '%s\n' "$START_ARGS"
BASE_BRANCH="$(printf '%s' "$START_ARGS" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write(JSON.parse(s).base_branch))')" || exit $?
# A command substitution drops trailing newlines; the sentinel keeps them.
FEATURE="$(printf '%s' "$START_ARGS" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write(JSON.parse(s).feature))'; printf x)"; FEATURE="${FEATURE%x}"
```
{{/capability}}

{{^capability commit_surface}}
The **clean-baseline gate** runs on the bootstrap branch (when `find-active`
{{/capability}}
{{#capability commit_surface}}
The **clean-baseline gate** (ADR-0028 §Layer-1) runs on the bootstrap branch
(when `find-active`
{{/capability}}
returns empty and a new workflow is about to be created) before `state.mjs
create`. It calls `state.mjs check-clean-baseline --repo-root <root>` (with
`--accept-current-tree true` once the user accepts the current tree, as
`ACCEPT_CURRENT_TREE=1` does in the command) and inspects the returned
`status` (`clean` / `dirty` / `accepted`). The gate fails closed: only an
explicit `clean` / `accepted` status proceeds; a non-zero check, a `dirty`
tree, or an unparseable status stops the bootstrap. On `dirty` the gate
refuses to bootstrap and selects a worktree first (ADR-0067 Decision 8,
item 3): with the arguments in a new args file, never on a command line
(`{"agentic_args": 1, "text": "…"}`, written with the file-editing tool into a
directory from `mktemp -d "${TMPDIR:-/tmp}/agentic-args.XXXXXX"`; the reader
removes it), `scripts/discover-runtime.mjs worktree-plan --repo-root <root>
--args-file <path> --host codex --format text` prints the runtime:worktree
planner's `git worktree add -b <branch> <path> <base>` for the request,
{{#capability commit_surface}}
from the `--base-branch <ref>` in it when there is one,
{{/capability}}
to run before the start again inside the new worktree, or why there is none
(no runtime with the planner, an existing branch, an occupied path, an
unresolved base). The resolutions here stay the rejected alternatives:
{{^capability commit_surface}}
clean the tree, stash, or set `ACCEPT_CURRENT_TREE=1` to acknowledge the
dirty tree. `.agentic-plugins/state/**` is excluded from the dirty check.
{{/capability}}
{{#capability commit_surface}}

- **clean** — `git restore . ; git clean -fd` and re-run;
- **stash** — `git stash push --include-untracked`, re-run, then `git stash pop`;
- **accept-current-tree** — set `ACCEPT_CURRENT_TREE=1` before re-running.
  The workflow's commit will sweep whatever was in the tree; the user
  acknowledges this.

`.agentic-plugins/state/**` is excluded from the dirty check — workflow
storage is the persona's own bookkeeping and never counts. An accepted tree
is not remembered: Phase 7 stages all of `git_changes` rather than the
manifest intersection only when it is told again, so pass
`--accept-current-tree` to both of its modes (the plan too, so its preview
matches what execute commits).
{{/capability}}

**Inside the lifecycle** (both hosts, ADR-0066 PC2b): Phase 0 runs
`state.mjs autopilot-preflight` once, before any write, and a resumed start
workflow clears the next step it carried, unless that step is the owner's (a
judgment left to them, or what they chose at a gate). Each phase is entered
once with §
Enter a phase of `../_shared/references/phase-boundary.md`, ends with its §
Complete the phase, and is followed by its § The boundary; on Codex, which
takes no claim, the boundary changes nothing and the lifecycle goes on as its
text says (ADR-0074 Decision 5, item 2). Each phase writes the texts of its
own writes (the phase note, the next action, the settle's summary, an
owner's decision) into a private text directory of its own, made and marked
with this block (ADR-0059 Decision 9); note the path it prints. Fill
`<plugin-root>` with this plugin's installed root, the path you read this
SKILL.md from, cut before its `/core/skills/` directory:

```bash
# A private text directory, marked so that the step that reads it
# last releases it (ADR-0059 Decisions 9 and 10).
MAKE_KIND='text'
MAKE_PARENT=''
{{> tmpdir-make-skill}}
printf '%s\n' "$MADE_DIR"
```

The phase's dispatch is not one of those texts: each dispatch, and each pass
of a refine that loops, writes its `prompt.xml` and `subject.json` in a
directory of its own, made as the ensemble protocol's launch step says, where
the runner writes its result. Each attempt's settle (below) is its dispatch
directory's last reader, so once that settle has succeeded, release the
directory with this block, a run launched or not; a settle that fails keeps
it for the retry. A phase that dispatches more than one ensemble runs it once
per attempt. The refine phase releases none here: run interactively, its
passes settle and release their directories in
`../_shared/references/bounded-refine.md`, and under an autopilot run its pass
settle releases each earlier pass's directory, so here its last pass only.
Nor does the critique phase that feeds it, run interactively: its attempt
settles and its directories are released in
`../_shared/references/lifecycle-critique.md` (ADR-0059 Decision 10):

```bash
# The dispatch directory of the ensemble attempt whose settle succeeded.
DISPATCH_TEXT_DIR='<the dispatch directory of the attempt whose settle succeeded>'
case "$DISPATCH_TEXT_DIR" in
  ''|'<'*) echo "✗ DISPATCH_TEXT_DIR is empty or not filled in; nothing was released." >&2; exit 1 ;;
esac
# ADR-0059 Decision 10, item 1 — the attempt's settle succeeded: no block,
# rerun or continuation reads its dispatch directory again.
RELEASE_PATH="$DISPATCH_TEXT_DIR"
{{> tmpdir-release-skill}}
```

Once the phase's last write has succeeded, release the phase's text
directory with this block; a write that fails keeps it for the retry. The
bootstrap's request directory and Phase 7's subject directory are released
with it too:

```bash
TEXT_DIR='<the text directory whose last write succeeded>'
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is empty or not filled in; nothing was released." >&2; exit 1 ;;
esac
# ADR-0059 Decision 10, item 1 — the last write that reads the directory
# succeeded: no block, rerun or continuation reads it again.
RELEASE_PATH="$TEXT_DIR"
{{> tmpdir-release-skill}}
```

Each phase's
ensemble attempt is settled from its run ledger (`peer-runner.mjs settle`) before the next phase,
a repeated phase under a new run id. The critique phase that feeds the
refine phase, run interactively, settles its attempt in
`../_shared/references/lifecycle-critique.md`, after its review ledger's
close and the reconcile bound to it, and before its phase note: not here.
The refine phase settles nothing here.
Run interactively it is a bounded, recorded refine run (ADR-0073): every pass,
the last included, settles in `../_shared/references/bounded-refine.md` (its
mode `lifecycle`), which also confirms each pass's batch once and records the
run's end. Under an autopilot run the refine skill's pass settle (the **Each
pass settles its own run** step) settles each earlier pass, launched or not,
and the refine phase settles the last pass's attempt only, so no pass is
settled twice (a pass that launched no run, settled twice, would be recorded
twice under two attempt keys). When no run launched for a phase whose
ensemble is a review, its empty-id settle also names that review, by the
type the phase's dispatch would have used (compose's `plan-verify`, or
`review` where the compose skill picks the Review point type for code;
critique's `review` or `adversarial-scan`; refine's `refine-verify`), and why
it never ran: `--ensemble-type <that type>
--no-run-reason <peer-unavailable|local-only|privacy-gate|owner-skip>
--subject-file <the paths it read, {"shown": [...], "covered": [...]}, ADR-0069>
--attempt-key <the phase's text directory>`, so the workflow records
the review's attempt with its outcome (`unavailable` or `skipped`) and a rerun
of that settle records it once (C163 A1a). A `peer-runner.mjs` that does not
name `--no-run-reason` in its usage predates the record: settle without those
flags then. No phase makes a verb's terminal write;
{{^capability commit_surface}}
the lifecycle's one terminal write is `finish-verb` at the end, once it
converged where the persona waits for convergence.
{{/capability}}
{{#capability commit_surface}}
the lifecycle's one terminal write is the Phase 7 commit driver
(`phase7-commit.mjs` in execute mode, which writes `set-terminal` last).
{{/capability}}
In the refine phase run interactively, a recurring finding and the cap are
the refine run's own gates: the bounded refine reference's judgment sets them
and its Owner decision step answers them (`refine-cap --action
recurring|clear`), and the two commands below refuse a recurring finding
inside an open run. An owner gate met in another
phase (a decide CONFLICT, a recurring finding outside a refine run) is recorded with
`state.mjs awaiting-owner-set`, which leaves the workflow open; the lifecycle
pauses, and continues at the next phase once the owner's decision clears it
(`state.mjs awaiting-owner-clear` with that phase as the next step and its
action as the next action). Both refuse `refine-cap`: only refine's own
writer, in the release that adds it, records and clears that gate, in the
lifecycle's refine phase. The `critique-cap` gate takes a clear of its own: a
refine or a critique chosen there is refused without the rounds granted, so
use the command of `../_shared/references/lifecycle-critique.md` § After the
phase, item 2.
