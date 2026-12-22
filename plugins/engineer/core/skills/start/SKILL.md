---
name: start
description: "Sequences the engineer single-deliverable lifecycle macro — Phase 0 continuity through Phase 7 commit — by chaining the six canonical verb skills (investigate / frame / decide / compose / critique / refine) with user-approval gates at brainstorm (Phase 1) and plan (Phase 3). Use when the user wants to take a single feature from idea to commit on the current branch in one pass. Trigger phrases include 'start feature', 'kick off feature', 'do this end-to-end', '기능 시작', '엔드 투 엔드로'. Single-pass only — for multi-deliverable features use `/orchestrator:plan` instead (ADR-0020 §Sub-decision 6)."
---

# Start (engineer persona, lifecycle macro)

The `start` macro is the engineer plugin's **single-deliverable
lifecycle macro skill** — a *macro skill* per ADR-0010 §3 cascade
(ADR-0021), and a *lifecycle macro command* on the Claude side per
ADR-0020 §Sub-decision 1. It sequences the canonical single-
deliverable lifecycle — Phase 0 continuity → Phase 1 brainstorm →
Phase 2 explore → Phase 3 plan-verify → Phase 4 implement → Phase 5
review → Phase 6 resolve → Phase 7 commit — through the six engineer
verb skills (`investigate / frame / decide / compose / critique /
refine` per ADR-0010 §3).

**Intra-document execution model**: this runbook executes the verb
skills' command-invoked semantics **in-place**. It does NOT invoke
the verb skills' commands recursively (recursive slash/skill dispatch
is not supported on either host's runtime). At each phase boundary
the orchestrator updates the workflow's `verb` field to the active
phase's primary cognitive activity (ADR-0020 §Sub-decision 5), keeping
SessionStart re-injection metadata current.

For multi-deliverable features use `/orchestrator:plan` (Claude) or
the orchestrator persona's equivalent on Codex (ADR-0020 §Sub-decision
6 — manual escalation; no automatic cross-plugin routing). `start` is
single-pass only.

`core/skills/_shared/references/entry-routing-contract.md` is the shared
operator-facing contract for routing and decision prompts. It keeps
Claude and Codex behavior equivalent by requiring the same outcome,
state, recovery path, and evidence even when command syntax differs.

---

## When invoked by command (`/engineer:start` Claude command or `$engineer:start` Codex skill mention)

<!-- pipeline:begin start-command-intro -->
Phase 0 host-side bootstrap (argument intake, detached-HEAD guard,
redundancy probe, clean-baseline gate, active-workflow branching) is owned by
the entry path:
`commands/start.md` carries the canonical bash on the Claude side, generated
from the shared start regions (ADR-0066). Direct `$engineer:start` on Codex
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
   (`$engineer:resume archive`), then runs `$engineer:start` again.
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
   continues it with its `$engineer:<verb>`,
   commits it (`$engineer:commit`),
   archives it (`$engineer:resume`) or switches branch, then runs
   `$engineer:start` again. Either type: when the arguments are a new
   request that does not belong to the active workflow, nothing is written;
   the proposal selects a worktree first (ADR-0067 Decision 8, item 3) —
   write the arguments into an args file and run `scripts/discover-runtime.mjs
   worktree-plan --repo-root <root> --args-file <path> --host codex --format
   text`, which prints the runtime:worktree planner's `git worktree add`
   command for the request — and the ordinary resume stays the selection when
   the request belongs to the workflow.
3. **No active workflow.** The arguments are read from an args file, twice:
   first for the **redundancy probe** (`state.mjs diagnose-redundancy
   --repo-root <root> --base-branch <ref>`, informational — a failed probe
   never stops; a finding is put to the user for proceed or abort, and abort
   writes nothing), then, with a new args file, for the bootstrap: the
   **clean-baseline gate** below, then `state.mjs create --workflow-type
   start --verb investigate --persona engineer --original-request-file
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

The **clean-baseline gate** (ADR-0028 §Layer-1) runs on the bootstrap branch
(when `find-active`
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
from the `--base-branch <ref>` in it when there is one,
to run before the start again inside the new worktree, or why there is none
(no runtime with the planner, an existing branch, an occupied path, an
unresolved base). The resolutions here stay the rejected alternatives:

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
# ADR-0059 Decision 9: make and mark the directory MAKE_KIND names (text or
# op; MAKE_PARENT, when set, for an op nested in it); its path is MADE_DIR.
# The fallbacks of Decision 10, item 4 make it the old way: an older
# state.mjs, lacking tmpdir-make, and a platform where the make is unsupported
# with mktemp -d, a nested op in a parent made the old way with mkdir. A fallback's path is
# checked for what a single-quoted shell literal cannot carry, as the make
# checks its own. Each status is read in a condition, so errexit changes
# nothing here.
MADE_DIR=''
if grep -q -e "'tmpdir-make'" "<plugin-root>/scripts/state.mjs" 2>/dev/null; then
  if [ -n "${MAKE_PARENT:-}" ]; then
    MADE_DIR="$(node "<plugin-root>/scripts/state.mjs" tmpdir-make --kind op --parent "$MAKE_PARENT")" && MAKE_RC=0 || MAKE_RC=$?
  else
    MADE_DIR="$(node "<plugin-root>/scripts/state.mjs" tmpdir-make --kind "$MAKE_KIND")" && MAKE_RC=0 || MAKE_RC=$?
  fi
elif [ -r "<plugin-root>/scripts/state.mjs" ]; then
  MAKE_RC=old
else
  echo "✗ Cannot read <plugin-root>/scripts/state.mjs; no directory was made." >&2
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
# ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
# empty), cleanup only. On standard error the CLI's own line, or one of these
# when its result cannot be read; the block's standard output and exit status
# stay what its own work set, errexit or not.
if [ -n "${RELEASE_PATH:-}" ]; then
  if grep -q -e "'tmpdir-release'" "<plugin-root>/scripts/state.mjs" 2>/dev/null; then
    RELEASE_REPORT="$(node "<plugin-root>/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
    node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
      || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
  elif [ -r "<plugin-root>/scripts/state.mjs" ]; then
    echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
  else
    echo "agentic-dir release: the result is unknown (cannot read <plugin-root>/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
  fi
fi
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
# ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
# empty), cleanup only. On standard error the CLI's own line, or one of these
# when its result cannot be read; the block's standard output and exit status
# stay what its own work set, errexit or not.
if [ -n "${RELEASE_PATH:-}" ]; then
  if grep -q -e "'tmpdir-release'" "<plugin-root>/scripts/state.mjs" 2>/dev/null; then
    RELEASE_REPORT="$(node "<plugin-root>/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
    node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
      || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
  elif [ -r "<plugin-root>/scripts/state.mjs" ]; then
    echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
  else
    echo "agentic-dir release: the result is unknown (cannot read <plugin-root>/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
  fi
fi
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
the lifecycle's one terminal write is the Phase 7 commit driver
(`phase7-commit.mjs` in execute mode, which writes `set-terminal` last).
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
<!-- pipeline:end start-command-intro -->

State writes at each phase boundary (`state.mjs append --verb …`)
are an orchestrator concern, not a skill concern — see
`core/skills/_shared/references/ensemble-protocol.md` § State Bookkeeping
and `core/skills/_shared/references/orchestration.md` for the canonical
state-write pattern shared with the verb skills.

### Entry routing recommendation (before Phase 1)

Before Phase 1, present an **Entry routing recommendation** (the routes, the
prompt shape and the quality-first defaults are defined in
`../_shared/references/entry-routing-contract.md` § Routing Recommendation
and the sections after it):

- continue with `/engineer:start` / `$engineer:start` for one coherent
  deliverable on the current branch;
- switch to `/orchestrator:plan` / `$orchestrator:plan` for 2+
  independently completable deliverables, PRs, branches, owners, or
  dependency edges;
- run `/runtime:worktree plan` / `$runtime:worktree` when isolation or
  parallelization is likely because the checkout is dirty, risky,
  long-running, or suitable for parallel branches;
- run `/runtime:doctor`, `/runtime:settings`, or `/runtime:context`
  when the task is runtime readiness, install/update, or handoff;
- use a single `/engineer:<verb>` / `$engineer:<verb>` when the user
  only needs investigate/frame/decide/compose/critique/refine without
  lifecycle state.

Every proceed/abort, direction approval, plan approval, and route-switch
prompt must include **Options**, **Tradeoffs**, **Risks**,
**Recommendation**, **Confidence**, **Evidence pointers**, the
**Default next command** and the **Session** (`entry-routing-contract.md` § Session advice). Before recommending a quick implementation or
refinement path, state the standards/root-cause quality gate: source of
truth or standard, invariant or root cause, verification evidence, and
rollback/defer/escalation path.

When the recommended route is `engineer:decide`, also surface the
**decision size** per ADR-0027 §1.5: `--size=minor` → `compact`
4-axis preset with the `entry-routing-guarantee` hard-gate;
`--size=standard` → `default` 5-axis (backward-compatible);
`--size=major` → `nine-axis` 9-axis preset + auto-enabled
sensitivity. The full sizing taxonomy lives in the entry-routing
contract reference (§"Routing into `engineer:decide` — decision
sizing").

Apply the shared **Quality-first defaults** from the entry-routing contract:
optimize for `best-results-over-token-minimization`; use the documented
phase-boundary ensemble as default peer breadth; keep model/effort defaults at
host-native or explicit `runtime:settings` values without downshift for token saving;
and choose review depth from the workflow phase, including Phase 5
`parallel-review` plus re-review after refine until findings converge or a
design-level issue is surfaced. Treat budget, latency, model, effort, or peer
limits as user constraints and state the quality tradeoff before proceeding.

### Session-level handoff preflight (Phase 0, ADR-0031)

Before sequencing the Phase 1–7 lifecycle, surface the ADR-0031 session-level
continue-vs-fresh preflight per
`core/skills/_shared/references/session-handoff.md`: compute the engineer workflow
projection for the current branch and pass it — or, when no active workflow
exists, the standalone routing — to the runtime seam, so the Entry routing
recommendation above is sized by context-budget risk + archive-gate readiness.
On a detached HEAD the entry's guard (step 1 above) stops it before any write
(workflows are anchored to a branch); do not auto-recommend a fresh session.
This mirrors the `/engineer:start` command's Phase 0d preflight so
`$engineer:start` on Codex surfaces it identically.

### Phase 1 — Brainstorm composite (investigate → frame → decide)

Per ADR-0020 §Sub-decision 2, Phase 1 is a **composite** of three
verb skills. Execute each sub-phase's verb skill in-place by reading
its SKILL.md "When invoked by command" mode and applying its
presentation + ensemble protocol within this runbook context.

- **Sub-phase 1a — Investigate** (option generation): execute
  `core/skills/investigate/SKILL.md` to surface candidate directions and
  gather supporting evidence. Use `--profile=analysis` for codebase-
  grounded option discovery, or `--profile=cited-brief` when the
  decision needs external citations (ADR-0014).
- **Sub-phase 1b — Frame** (5-perspective model): execute
  `core/skills/frame/SKILL.md` to structure the option space across the
  five canonical perspectives.
- **Sub-phase 1c — Decide** (recommend + user approval): execute
  `core/skills/decide/SKILL.md` to converge on a single direction and
  surface it to the user for approval.

Each sub-phase is a phase of its own, entered when the one before it has
completed (`../_shared/references/phase-boundary.md` § Enter a phase, which
rotates the workflow's `verb`, so SessionStart re-injection and audit tooling
see the active cognitive activity): `phase-1-brainstorm-investigate`,
`phase-1-brainstorm-frame`, `phase-1-brainstorm-decide`. The opposite-host `brainstorm` ensemble dispatch follows
the always-max policy (ADR-0020 §Sub-decision 3) — never ask whether
to invoke the peer; the verb skills' own ensemble protocol handles
launch-and-collect automatically.

Once decide converges, record the decide result as the note labelled
`Phase 1: Decide (synthesized)`, then show the owner the direction together
with the outline of the plan it leads to and ask one question: one answer
approves both. Record it as a typed direction approval bound to that note,
whether interactive continuation is on or not (ADR-0074 Decision 3, item 2;
the `/engineer:start` command's Phase 1 blocks and
`../_shared/references/direction-approval.md`; on Codex, the same
`state.mjs` calls inline with `<plugin-root>` and `--host codex`, through
the blocks of the command and the reference, their directory steps included,
the note and the answer written with the file tool (ADR-0059): `append --phase-label 'Phase 1: Decide (synthesized)'
--phase-note-file`, then `direction-context` into `context.json`, then
`direction-approve --context-file`). After a `decide-conflict` selection the selection is the
one answer, recorded the same way. Founder's and designer's direction
approvals are unchanged.

**Do not proceed to Phase 2 until the user approves a direction.** The answer
recorded, complete `phase-1-brainstorm-decide` and run its boundary; with
continuation off and on Codex the answer itself leads to Phase 2.

### Phase 2 — Explore codebase (investigate --profile=analysis)

Enter `phase-2-explore`. Map the current codebase state and integration points
affected by the chosen direction. Execute `core/skills/investigate/SKILL.md` command-
invoked semantics with `--profile=analysis`. The opposite-host
`explore` ensemble runs in parallel per ADR-0020 §Sub-decision 3
(Independence Rule honored — local + peer build independent maps
before synthesis).

### Phase 3 — Plan-verify (compose --profile=plan + critique)

Two phases. In `phase-3-plan`, execute `core/skills/compose/SKILL.md` with
`--profile=plan` to produce the plan artifact, and dispatch and settle its
plan-verify (`--phase compose`). In `phase-3-verify`, execute
`core/skills/critique/SKILL.md` to verify completeness and feasibility on what
the plan-verify returned; it completes after the plan's mark below.

The opposite-host `plan-verify` ensemble runs at this phase boundary;
this is the documented **Independence Rule exception** (ADR-0020
§Sub-decision 3) — the peer receives the local draft plan rather than
building an independent plan from scratch, because re-deriving the
plan would waste tokens and surface false-disagreements on incidental
choices.

**Multi-deliverable detection prompt** (ADR-0020 §Sub-decision 6): if
the plan groups into 2+ independently completable deliverables,
surface this to the user — *"This feature reads as multi-deliverable.
`engineer:start` is single-pass only. Consider aborting and restarting
with `/orchestrator:plan` (Claude) or the orchestrator persona's
equivalent."* The user may abort or proceed in single-pass.

Once the plan-verify has settled and its findings are taken in, record the
final plan as the note labelled `Phase 3: Plan (synthesized)` and record
the typed "within direction" mark: `HIGH` only when no finding taken in
changes the direction and no deliverable is added or dropped, `MEDIUM`
otherwise within the direction, none when the owner must decide (the
command's Phase 3 blocks; `../_shared/references/direction-approval.md`;
on Codex, the same calls inline through those blocks, as in Phase 1:
`append --phase-label 'Phase 3: Plan (synthesized)' --phase-note-file`,
`direction-context` into a fresh `context.json`, then `direction-mark --confidence HIGH|MEDIUM|NONE
--context-file`).

**Do not proceed to Phase 4 until the user approves the plan, unless the
boundary goes on.** With continuation on, on Claude, the boundary after
`phase-3-verify` goes on without another question when the direction approval,
a plan-verify after it that passed or had concerns, and a `HIGH` mark for the
latest plan against that approval all hold (ADR-0074 Decision 3, item 2); where
it stops, with continuation off and on Codex, ask.

### Phase 4 — Implement (compose --profile=code)

Enter `phase-4-implement`. Its ensemble is the Review point type (`review`): the
plan was verified in Phase 3, and a `plan-verify` does not complete it. Execute `core/skills/compose/SKILL.md` with
`--profile=code`. RED-GREEN-
REFACTOR per planned task — write a failing test first, implement
minimally to pass, then clean up while keeping tests green. In
projects without a test framework, skip the cycle, implement
directly, and verify each task manually (inform the user about the
absent framework).

Mid-task brainstorm dispatch is allowed when ambiguity surfaces
(ADR-0020 §Sub-decision 3 — mid-task brainstorm only, not at phase
boundary). For genuine design forks discovered during implementation,
follow Phase 1's brainstorm composite and re-converge before
resuming.

### Phase 5 — Review (critique --profile=parallel-review)

Enter `phase-5-review`. Execute `core/skills/critique/SKILL.md` with
`--profile=parallel-review` for multi-perspective code review across the diff. The opposite-host
`review --scope working-tree` ensemble runs in parallel per ADR-0020
§Sub-decision 3 — the two reviews catch complementary findings
(per-file correctness vs runbook system patterns) per the doctrine
established in PR-E.

<!-- pipeline:begin start-critique-phase -->
**The critique phase is recorded in the review ledger (ADR-0073 Decision 6).**
Run interactively, on either host, the critique phase that feeds the refine
phase follows `../_shared/references/lifecycle-critique.md` from its position block, which prints the
stage the next step is for. Its entry notes the critique run's one marker;
`critique-scope` then opens the review ledger's generation for a document in
the checkout (with the default profile's scope, whatever profile the
reviewers use), every reviewer, local and peer, gets the deliverable's Known
limits list, and `critique-close` records the synthesis. One finishing block
reconciles the document's Known limits section bound to that close, settles
the phase's review attempt and writes the phase's note, which names no verb,
so the critique notes no second marker. A close that refuses records nothing,
and the lifecycle does not go on; a reconcile that fails stops it until a
rerun, against the same ledger and generation, succeeds. A `conflict` verdict
then ends on its gate before anything else; otherwise the refine phase reads
the ledger's carry. This phase's attempt settles there, never at the phase's
boundary. A lifecycle that comes back to the critique (a follow-up hold or an
owner's decision left to it, or a resume) goes on through the same position
block, which tells a critique in progress from a new one. A deliverable that
is no document in the checkout records nothing (`recorded: false`), and its
critique runs as it always has.
Under an autopilot run none of this applies: the critique phase runs as
before, and settles at this phase's boundary.
<!-- pipeline:end start-critique-phase -->

### Phase 6 — Resolve (refine)

Enter `phase-6-resolve`. Execute `core/skills/refine/SKILL.md` to address
Phase 5 findings,
each pass re-reviewed by a peer refine-verify under a fresh `run_id`.

<!-- pipeline:begin start-refine-phase -->
**The refine phase is bounded and recorded (ADR-0073).** Run interactively,
the refine phase is one refine run: two passes, plus one final pass only the
owner grants, counted on the workflow so that a resume counts nothing twice.
Once the phase's entry (`phase-boundary.md` § Enter a phase) has made the
workflow a refine, follow
`../_shared/references/bounded-refine.md` from its position block, which prints `MODE=lifecycle`.
It starts or resumes the run (reading the review ledger's carry when the
critique phase left a ledger), keeps refine Step 1's confirmation of which
findings to address, and applies each pass's revisions as one batch the owner
confirms once, after applying and before its refine-verify, in place of the
confirmation of each change; a re-critique-only pass has no batch.
Entered by the continuation check, the phase passes both without a question
(`phase-boundary.md` § What a continued phase passes).
It settles
every pass, the last included, judges each against the budget and the
recurring-finding gate, sets the `refine-cap` gate when the run cannot
complete, and records the run's end (§ Finalize in a lifecycle). No pass
settles at this phase's boundary.

The lifecycle then goes on from the record. A run that completed is the
phase's convergence, and the lifecycle goes on to its next step. A run stopped
at a gate pauses the lifecycle for the owner's decision, which the reference's
Owner decision step records; a run routed at the cap gate goes on at the phase
the route moved the workflow to.
Under an autopilot run none of this applies: the refine phase keeps its own
bound (ADR-0063 § Critique convergence), settles each earlier pass with the
refine skill's pass settle and the last at this phase's boundary.
<!-- pipeline:end start-refine-phase -->

### Phase 7 — Commit (ADR-0028 §Layer-3)

Terminal runbook: invoke the host-shared `phase7-commit.mjs` driver to
compose, stage, commit, gate, and set-terminal in one atomic pass.
Phase 7 itself has no cognitive verb update — `refine` is the last
cognitive activity recorded.

The driver is invoked in two steps (the agent loop has no stdin to
prompt the user from inside Node, so the user-approval gate runs in
the agent dialog between the two CLI invocations):

1. `phase7-commit.mjs --mode plan --workflow-path "$ACTIVE" --repo-root
   "$REPO_ROOT" --host "$AGENTIC_HOST"` — driver reads the workflow's
   `commit_manifest`, computes `git_changes` (tracked + untracked
   minus workflow storage), intersects, classifies cross-package
   routes (ADR-0028 §P12), and emits a JSON plan with suggested
   subjects + ask-user signals. It commits and stages nothing (its
   review comparison may fetch the landing branch and write `FETCH_HEAD`).
2. Codex (or Claude) presents the suggested subjects + staging set to
   the user, with the `session` field of that confirmation (`same`: the
   user is deciding now; `entry-routing-contract.md` § Session advice);
   the user accepts / edits the subjects and confirms the
   set (especially when `ask_user=true` because the manifest is empty
   or a subset of `git_changes`). When the branch is
   `manifest-subset-of-git` with non-empty extras, the user picks ONE
   of three resolutions per ADR-0028 PR4 A4: (a) intersection only
   (default — no flag), (b) opt specific extras back in via repeated
   `--include-extra <path>` per chosen extras entry, or (c) sweep the
   entire working tree with `--accept-current-tree` (all-or-nothing).
   When a commit of the plan has a `subject_rule` (the repository's
   release-please configuration names packages), its subject takes one
   of the rule's `allowed_types` and, for a package commit, one of its
   `scopes`: check a subject the user edited against it before execute,
   and say which part does not fit (ADR-0028 §P6, note of 2026-11-04).
   Execute warns on a subject that does not fit, commits it as given,
   and prints the corrected subject: pass the warning and the corrected
   subject to the user, who can amend the commit or retitle the pull
   request with it.
   When the plan's `refine_hold` is set (the plan exits 12), execute refuses
   a new commit (ADR-0073 Decision 3, exit (c)): show its `message` and stop.
   By its `reason`: `incomplete` (the last refine run ended incomplete) is
   lifted by a refine run that completes after a new critique, or by the
   owner's own decision, `state.mjs refine-commit-allow --workflow-path
   <workflow> --run-id <run> --note-file <the owner's reason>`, which only
   the owner runs and is refused under an autopilot run; `pass-open` (a pass
   open, or its batch pending) by settling that pass with its re-critique or
   rolling its batch back; `unreadable`, and `limits-unreadable` (the code
   limits record cannot be read), by repairing the record or upgrading the
   plugin. No decision of the owner's lifts the last three, and a `limits`
   other than `ok` or `absent` holds the commit whatever the `reason`.
   When the plan's `review_hold` is set, a review outcome holds this commit back:
   show the user that line before asking anything. It names the attempt
   and the ways on, and execute warns only as it commits, so this is where
   the user decides (ADR-0028, note of 2026-11-07).
3. `phase7-commit.mjs --mode execute --workflow-path "$ACTIVE"
   --repo-root "$REPO_ROOT" --host "$AGENTIC_HOST" --subject-file
   "$TEXT_DIR/subject.txt" --confirm-non-interactive` — the subject the
   user confirmed, written with the file-writing tool into a private text
   directory made with the make block of **Inside the lifecycle** above
   (ADR-0059 Decision 9), never on the command line (ADR-0059, amendment of
   2026-10-10), or `--suggested-subjects` for a suggestion taken as it
   stands. Once execute succeeds, that section's text-directory release
   block releases it; a failed execute keeps it for the retry
   (ADR-0059 Decision 10). The driver stages with explicit pathspecs (`git add <paths>`,
   never `-A`), commits per package (P8 split via repeated
   `--subject-pkg-file <pkg>=<file>`), runs P11 / no-children /
   clean-after-commit / P10 synchronous `writebackParent` (for a macro
   subtask this notes the terminal commit on the macro; the subtask
   completes when `/orchestrator:done` records the merge, ADR-0062), and
   writes set-terminal LAST (P5 terminal-marker-last invariant). Per-path
   extras opt-in (option b above) is forwarded as repeated
   `--include-extra <path>`; each path MUST appear in the plan-mode
   extras list AND clear `assertSafePath` — invalid entries throw.

Layer 3 read-side defense: every `commit_manifest[*].path` is
re-validated via `assertSafePath` before each `git add` — a workflow
file hand-edited with an injected path is rejected at the driver
boundary even though the parser left the field permissive (ADR-0028
N1).

Hook failures (pre-commit, commit-msg, partial split) emit a
refine-fallback message on stderr and exit non-zero. The workflow
remains active (terminal_marker unset); recovery is via
`/engineer:refine "<failure>"` followed by a fresh `/engineer:start`
that resumes at Phase 7. Once the lifecycle's refine run has completed
and been finalized, refine starts no new run for the fix (ADR-0073: a new
budget starts only through a new critique): fix the cause by hand and
rerun Phase 7, whose review binding then asks for a critique of the
change as it is, or the owner's acceptance of it (a known limit).

The Stop hook gates auto-archive on four conditions (A1–A4):
terminal marker, terminal phase, HEAD movement (real commit progress),
and no active children. When all four hold, the workflow archives
without manual cleanup.

When the deliverable boundary is reached, include PR handling readiness
fields in the footer. Ask the user what to do with PR handling only when
the helper returns `pr_handling.recommendation == "ask-user"`; `defer`
means evidence is incomplete, and `block` means a readiness criterion
failed.

<!-- pipeline:begin start-finish-commit -->
The lifecycle's one terminal write is the Phase 7 driver in execute mode
(`phase7-commit.mjs`): it commits, runs the post-commit gates and the P10
parent writeback, and writes `set-terminal` last; no `finish-verb` runs. The
driver writes the marker itself, so decide before running execute mode whether
the workflow may close in this turn (the archive timing below).

The runtime completion footer is **code-emitted** on that terminal write
(ADR-0039).
The write fires the session-handoff sidecar, which renders the runtime
`footer.mjs`, the ADR-0031 continue-vs-fresh session handoff included, on that
command's stderr. It is advisory and pointer-only, and never mutates host
session context. The workflow is then terminal, and the Stop hook archives it
once every archive gate passes; until then `$engineer:start` on this branch
(`/engineer:start` on Claude) finds it and refuses to resume it (C109), so
start the next deliverable after the archive (`$engineer:resume archive`,
`/engineer:resume archive` on Claude, archives it at once), or on another
branch. Do not hand-compose a second footer or hand-pass the
projection; surface the emitted one. On a detached HEAD the branch-based
preflight reports "no active branch context" and never recommends a fresh
session (ADR-0018 §sub-2); the path-targeted terminal sidecar renders the
footer as on a branch, its continue-vs-fresh advice included.
`$engineer:start` on Codex surfaces the footer as `/engineer:start`
does. Wiring: `core/skills/_shared/references/session-handoff.md`.

After the footer, state the step that follows, the owner's landing (the push
and the pull request; for a macro subtask, `$orchestrator:done <subtask>` once
it has merged), with its `session` field (`../_shared/references/entry-routing-contract.md`
§ Session advice).

On Claude the Stop hook fires at **every turn end**, so that terminal write puts
the workflow in front of the archive gates at the end of **that same turn**, not
at session close — it archives then if every gate passes, and otherwise stays
marked for a later Stop to re-evaluate. Clearing the marker
(`--terminal-marker false`, with set-terminal's full flag set) works only before
that Stop fires and does not restore the previous phase. On Codex the hook runs
only once the operator has trusted the plugin hooks (`/hooks`), so evaluation
waits. Full contract: `core/skills/_shared/references/session-handoff.md`
§ Archive timing.
<!-- pipeline:end start-finish-commit -->

---

## Anti-patterns (do not produce)

- Skipping the Phase 1 brainstorm composite or the Phase 3 user-
  approval gate. The composite + approval is what distinguishes
  `start` from a bare `compose --profile=plan`; auto-proceeding past
  either gate is a protocol violation, except where the boundary's own
  check passes the plan approval (ADR-0074 Decision 3, item 2).
- Silent multi-deliverable splitting. When Phase 3 surfaces the
  Multi-deliverable Detection Prompt, the user — not the runbook —
  decides whether to abort and restart with `/orchestrator:plan`.

The remaining structural invariants (no 7th verb, no recursive
slash/skill dispatch, branch=workflow anchor) are policy concerns
codified in ADR-0010 §2 / ADR-0020 §Sub-decision 1 / ADR-0018 §sub-2,
not runbook decisions — they hold for the whole engineer persona,
not just `start`.

---

## Notes

- ADR-0020 §Sub-decision 1 — `start` is a **lifecycle macro**, not a
  7th canonical verb; the six-verb enum is unchanged.
- ADR-0021 — this SKILL.md is the Codex-side parity mirror for the
  `/engineer:start` command (ADR-0010 §3 macro-skill category
  amendment formalizes the structural rule).
- ADR-0018 §sub-2 — branch=workflow invariant; `start` cannot run
  from detached HEAD.
- ADR-0019 — `start` is engineer-internal verb sequencing and does
  NOT transit cross-plugin boundaries; `parent_workflow` is unset
  for direct invocation.
- ADR-0017 §sub-decision-5 — Stop hook auto-archive gates evaluate
  `terminal_marker`, terminal phase, HEAD movement, and no-active-
  children transparently. `workflow_type` is read transparently and
  does NOT affect gate logic.
