---
name: refine
description: "Applies feedback, repairs defects, improves fit, iterates after critique — the engineer persona's refinement verb (per ADR-0010 §2 — replaces and extends omcc-dev/fix). Use to fix bugs, apply review findings, address feedback. Trigger phrases include 'fix this', 'fix the bug', 'address this issue', 'apply this fix', 'implement the fix', 'make this work', 'resolve the issue', 'apply the feedback', 'incorporate the suggestions', 'address the review findings', '고쳐줘', '수정', '버그 잡아줘', '리뷰 반영', '피드백 적용'."
---

# Refine (engineer persona)

The engineer plugin's refinement verb (per ADR-0010 §2). Apply a
fix, incorporate feedback, repair a defect, iterate on an existing
artifact based on critique findings. Refine assumes the *what to
change* is known; the work is doing it correctly and verifying.

This verb takes no `--profile` argument — refine is single-mode by
design (the verb's purpose is faithful application + verification
of an already-decided change). Sub-discipline context is supplied
through the orchestrator-level Task Profile per
`../_shared/references/orchestration.md`, not via per-call profile
arguments.

**Core principle**: do not modify code until the root cause is
confirmed. When refining a bug fix, the upstream contract is:

```
investigate (root-cause profile)  →  decide (if 2+ fix approaches)
                                  →  refine
```

Skipping investigate produces fixes that paper over symptoms.
Skipping decide when alternatives exist locks in an undeliberated
fix approach.

---

## When auto-activated (without command)

Lightweight in-context refinement — no subagent spawning, no peer
ensemble dispatch.

### Step 1: Verify upstream

Before applying a change, confirm:

- For bug fixes: a confirmed root cause from
  `/engineer:investigate --profile=root-cause`. If no root cause
  is confirmed, suggest running investigate first.
- For review-driven changes: a finding list from
  `/engineer:critique` (or equivalent feedback document).
- For decision-driven changes: the decision is confirmed via
  `/engineer:decide` (when 2+ viable approaches existed).

If multiple findings or feedback items are pending, present them
as a list and confirm with the user which to address now (apply
all? subset? defer the rest?).

### Step 2: Apply the fix

For each item being addressed:

1. State the change before applying it: "Plan: edit
   `<file>:<line>` to <action> because <reason>."
2. Apply the change with Edit (preferred) or Write (when creating
   new files).
3. If the change is non-trivial, present the diff and confirm
   before moving to the next item.
4. For straightforward single-finding fixes, apply directly and
   verify with tests.

When the fix approach involves 2+ viable alternatives, do NOT
choose silently — route through `/engineer:decide` first.

### Step 3: Verify

1. Run the relevant tests (if available) and confirm green: the
   quick ones in the step, the long ones as the long-check guidance
   below says.
2. If the fix transformed a pattern (rename, refactor), Grep for
   the old pattern to confirm 0 remaining occurrences.
3. Run any additional sanity checks the change calls for (a build,
   a lint, a manual reproduction).

If verification fails, return to Step 2 and report the failure to
the user. Do NOT mark the refinement complete on a failed verify.

<!-- pipeline:begin refine-long-checks -->
### Long checks (ADR-0068 Decision 5)

Sort the checks a change needs by the work they are expected to take:

- **Quick:** a few test files the change touches, expected to finish within
  minutes. Run them in the step, as always, and get them green first.
- **Long:** the whole test suite, a broad `npm test` (a directory, a glob,
  many files), any test file known to run long, and every mutation run
  (`npm run mutate`, and `npm run mutate:static` over every spec).

Where a long check runs depends on the session:

- **Under an autopilot run that offers verification** (Phase 0's preflight
  banner ends `This run offers verification`): run no long check in the
  step, and never wait for the heavy-work lock there — a wait on a lock is
  quiet and idle, which the driver judges stalled. Hand the long checks to the driver instead, with the finalize's
  verify form (`verify-request.json`): it runs them with no LLM after the step
  ends, and the step that follows reads their results, which Phase 0 prints.
  Failing tests named there are the evidence to work from; a check that ended
  with no evidence (a timeout, one cut short or never reached) says nothing
  about the code. What a request names depends on the step that follows it
  (ADR-0068 Decision 5, amendment of 2026-11-10):
  - **An intermediate request** (its `on_pass` is a verb, as after composing
    or refining): name only the test files the change touches. Do not name
    the whole suite, a broad `npm test` or a broad mutation set: the driver
    adds the small and medium tests the change selects, and the large ones
    wait for the final run. Name mutation cases only when the change touches
    gate or fail-closed code (a check that refuses, a guard, a bound), and
    then only those cases. A step with no test file to name names the
    cheapest declared check its change triggers.
  - **The final request** (its `on_pass` is `commit` or `done`): name the
    whole suite, the `test-suite` check, when the repository declares it. Its
    pass is the evidence the commit needs, and it holds only for the tree it
    ran on: after any later edit, regeneration, commit or rebase the driver
    asks for it again, and resumes a verb that asks for the commit without it.
  - **One batch runs at most 6 case ids of mutation in all**, the request's
    and the driver's together: a request over that is refused before any
    write.

  Recording the same checks again on an unchanged tree after they passed
  runs nothing: the driver reuses the pass once. A second time, or after one
  failed, it halts the lane `no-progress`: change the code first (the owner
  reruns a flaky check with `--next verify`).
- **Under an autopilot run that does not offer it** (the banner ends `This
  run does not offer verification`): in the step, as before.
- **Interactively:** run a long check under the repository's heavy-work lock,
  so it does not run beside another session's heavy work:
  `agentic-autopilot heavy -- <command>` (or `node <orchestrator plugin
  root>/adapters/claude/autopilot/cli.mjs heavy -- <command>`). A command that
  takes the lock itself, as the mutation harness does (`locks_itself` in
  `.agentic-plugins/verify-checks.json`), runs directly: the wrapper refuses
  it. With no orchestrator installed, run the check directly.
<!-- pipeline:end refine-long-checks -->

### Step 4: Present the result

Follow the Presentation Mode Protocol
(`../_shared/references/presentation-protocol.md`) before
presenting.

Present:

```
## Refinement Summary
- Applied: [N findings / 1 fix / etc.]
- Verified: [test results, regression checks]
- Deferred: [items not addressed and why]
```

If review-driven and findings remain, that informs the Active
Next-Action Proposal at completion (see § Completion below) —
typically `/engineer:critique` again on the changed surface to detect
regressions or newly-exposed issues.

---

## When invoked by command (`/engineer:refine` Claude command or `$engineer:refine` Codex skill mention)

Full refinement with peer ensemble verification and (when invoked
from a workflow command) state writes.

**First, the mode (ADR-0073).** On Codex, and in a `/engineer:start` lifecycle's
refine phase on either host, run the position block of
`../_shared/references/bounded-refine.md` before anything below (a standalone
refine on Claude has the command run it). When it prints `MODE=recorded` or
`MODE=lifecycle`, no edit is made before that reference opens a pass, and its
blocks take the place of these steps where they differ: the targets record,
the recurring-finding gate, each settle, the finalize, and the route of a fork
between approaches, which never leaves an open run for another verb (its
§ Start the run). In a lifecycle they take the place of Step 2's confirmation
of each change too: each pass's batch is confirmed once (its § The batch).

<!-- pipeline:begin refine-gate -->
**On Codex, before the first step (ADR-0074 Decision 4; docket C199
item 3).** `$engineer:refine` has no command file whose Phase 0 checks
the workflow (ADR-0013), so it runs that check here, once, before it reads or
writes anything. Fill `<plugin-root>` with this plugin's installed root, the
path you read this skill from, cut before its `/core/skills/` directory:

```bash
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
# A workflow is anchored to a branch (ADR-0018 §sub-2): a branch git cannot
# tell would read as no workflow and skip the check, so it stops here.
[ -n "$(git branch --show-current)" ] || { echo "✗ No branch is checked out (a detached HEAD, or one git cannot tell); switch to a branch first." >&2; exit 1; }
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
# No workflow on this branch: nothing to check.
if [ -n "$ACTIVE" ]; then
  echo "Workflow: $ACTIVE"
  node "<plugin-root>/scripts/state.mjs" autopilot-preflight \
    --workflow-path "$ACTIVE" --host codex || exit $?
fi
```

Then, by what it printed:

- **No workflow** (no `Workflow:` line): the skill runs as it always has, and
  its proposal's `session` field comes from § Session advice's block in
  `../_shared/references/entry-routing-contract.md` with `BOUNDARY` empty.
- **A pending owner gate** (the preflight prints it): the gate is the
  owner's. Report it as the preflight printed it, with the step that resolves
  it (§ Owner gates), and stop: do not run the verb over it.
- **A workflow with no gate**: run the verb. At its end, run § Session
  advice's block with `BOUNDARY` `verb` and `CONTINUE_HOST` `codex`: the
  continuation check reads the workflow's recorded next step and stops, on
  Codex always (no continued step takes a claim there, ADR-0074 Decision 4,
  item 3; `host-no-claim` when nothing else stops), and the lines it prints
  are the proposal's `session` field.
- **A review the skill settles that records no new next step** (critique
  and refine, § the review's settle below): no check runs; the proposal is
  the settle's, and § Session advice's block runs with `BOUNDARY` empty.

Codex takes no continued step: the owner types each next command there.
<!-- pipeline:end refine-gate -->

### Step 1: Task Profile

Build the Task Profile per
`../_shared/references/orchestration.md` Step 1.

### Step 2: Apply the fix

Follow Step 2 above. If the change is non-trivial, the orchestrator
may dispatch local subagents (e.g., `correctness` or `conventions`
perspective on the diff in progress) — typically only on large
refinements.

### Step 3: Peer ensemble parallel verification

The prompt carries the deliverable's Known limits list, read with
`known-limits-list` after the refine record: § Known limits in review
prompts of `../_shared/references/ensemble-protocol.md` says how to build it;
a reopening the verification upholds goes to this refine's note under
`### Known limits reopened`, for the next critique to judge (ADR-0073
Decision 5, item 6). The note is the invoking command's to write, or the
pass's own in a recorded refine, on either host; invoked with neither (no
active workflow), present each reopening in the result instead: nothing
carries it to the next critique then (a known limit of ADR-0073).

Launch the peer ensemble per
`../_shared/references/ensemble-protocol.md` using the
**Refine-verify** ensemble point type (peer `task` invocation with
the Refine-verify prompt template per
`../_shared/references/ensemble-protocol.md` §Refine-verify). The
peer independently verifies the applied patch; the orchestrator
may run its own focused review in parallel.

The peer call is automatic (always-max policy); skills do not pass
`--model` or `--effort` flags.

### Step 4: Synthesize

After both sides return:

1. Run the tests: the quick ones in the step, the long ones as the
   long-check guidance (§ Long checks) says.
2. Collect the peer review.
3. Synthesize per
   `../_shared/references/ensemble-protocol.md` §Base Synthesis
   Categories.
4. Resolve any new findings:
   - Straightforward → apply inline (return to Step 2).
   - 2+ viable approaches → route through `/engineer:decide`.
   - Re-occurring → report as a design-level issue and discuss with
     the user whether to address now or defer. A finding an earlier
     refine pass on this workflow already addressed that survives
     verification again is the owner's call (ADR-0063 D4): leave the
     loop, record the `recurring-finding` owner gate with the command's
     Phase 2 owner-decision variant, and stop. Under autopilot (Claude
     only) do not wait for an answer.

Loop Steps 2-4 until no new findings emerge, within the bound below.

**Bounded passes (ADR-0073).** An interactive refine has two passes, plus one
final pass only the owner grants: after the second, do not start a third on
your own. An autopilot run keeps its own bound (ADR-0063 § Critique
convergence), and nothing here applies to it. With an
active workflow, standalone or a lifecycle's refine phase, the passes are
recorded, on both hosts:
`../_shared/references/bounded-refine.md` holds the steps (its position block
first, before any write), the classification of what is still open (blocker,
deferrable or minor), the owner's gate and the finalize, and takes the place
of the pass settle and review settle below. On Codex, and in a lifecycle on
either host, run
`known-limits-reconcile` (`--workflow-path`, `--repo-root`) and
`review-status` (`--workflow-path`) of `<plugin-root>/scripts/state.mjs` before
the first pass. With no active workflow, keep the same bound by hand: after two
passes, stop and show what is still open. With a blocker open, ask the owner
for one final pass, for the blockers only, or for the route (decide,
investigate, or what they will do); with none, they may instead close with the
rest named as known limits. Say that nothing was recorded. That is a limit:
no record counts those passes.
Each change is still confirmed as Step 2 says, except in a lifecycle, where
each pass's batch is confirmed once, after it is applied and before its
refine-verify.

<!-- pipeline:begin refine-pass-settle -->
**Each pass settles its own run (C163 A1a).** This step is for a refine the
bounded-refine reference leaves to it (its mode `autopilot`); a recorded
refine, standalone or a lifecycle's, settles every pass there. Every
refine-verify a pass
runs, or would have run, is a review attempt of its own, and the workflow
keeps one outcome per attempt (ADR-0023, implementation note of 2026-11-05).
The finalize settles the last pass's attempt only: on Claude
`/engineer:refine`'s Phase 2, inside a `/engineer:start` or
`$engineer:start` lifecycle its refine phase, and on Codex this skill's
settle step below. So when the loop goes back to Step 2, settle the pass just
done first, once its synthesis is done, with the block below, whether it
launched a run or not; leave the last pass, launched or not, to the finalize.
Left unsettled, an earlier pass's launched run stays an open attempt that
reads `unknown`, its pending row stays, and settle refuses every later settle
of phase refine that names no run; an earlier pass that launched no run (the
peer not found, the privacy gate, a local-only pass) leaves no attempt at
all. With no active engineer workflow on this branch there is nothing to
settle, and the block says so.

Make a new private directory for the pass, and note the path it prints:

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

Write the pass's one-line synthesis résumé there as `summary.txt` with your
file-writing tool, not the shell (ADR-0059, amendment of 2026-10-10): that
directory is `TEXT_DIR`, a new one for each pass. Once the pass is settled,
the block releases it and the pass's dispatch directory, a run launched or
not (ADR-0059 Decision 10); a block that stops keeps both for its rerun. Set `HOST` to the host you
run on, `claude` or `codex`, and fill `<plugin-root>` with this plugin's
installed root, the path you read this SKILL.md from, cut before its
`/core/skills/` directory. Then:

- whenever the pass made a dispatch directory, a run launched or not:
  `DISPATCH_TEXT_DIR` set to it, so that the block releases it once the pass
  is settled (a dispatch that stopped before any run, its `prompt.xml.err`
  saying why, leaves one too); empty when none was made.
- a pass that launched a run: give its dispatch its own directory, as the
  dispatch step says; that directory, holding the runner's
  `prompt.xml.run.json`, is `DISPATCH_DIR`. Set `VERDICT` to the pass's
  synthesis verdict, one word: `resolved`, `concerns`, `regression` or
  `conflict`, or `degraded` when the answer parses to nothing usable or the
  run failed (settle records `failed`, `unavailable` or `malformed` from the
  ledger whatever the verdict). Leave `NO_RUN_REASON` empty.
- a pass that launched no run: `DISPATCH_DIR` and `VERDICT` empty, and
  `NO_RUN_REASON` why: `peer-unavailable` (the companion or the peer's CLI
  was not found before any run), `local-only`, `privacy-gate` (the prompt
  could not be made safe to send) or `owner-skip`. The attempt is recorded
  `unavailable` or `skipped` under an id derived from `TEXT_DIR`, so a rerun
  of the block with the same `TEXT_DIR` records it once.

A value left unfilled, an empty `TEXT_DIR`, another host, another verdict or
reason, a verdict with no run, a reason beside a run, and neither a run nor a
reason each stop the block before any write.

```bash
TEXT_DIR='<the directory holding this pass summary.txt>'
DISPATCH_DIR='<the directory this pass dispatch ran with; empty when the pass launched no run>'
# The pass's dispatch directory, a run launched or not; empty when none was made.
DISPATCH_TEXT_DIR='<the directory this pass dispatch ran with, a run launched or not; empty when none was made>'
VERDICT='<this pass synthesis verdict; empty when the pass launched no run>'
# Why the pass launched no run (peer-unavailable, local-only, privacy-gate or
# owner-skip); empty when it launched one.
NO_RUN_REASON=''
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was settled." >&2; exit 1 ;;
esac
case "$NO_RUN_REASON" in
  ''|peer-unavailable|local-only|privacy-gate|owner-skip) ;;
  *) echo "✗ NO_RUN_REASON is not peer-unavailable, local-only, privacy-gate or owner-skip (empty when the pass launched a run); nothing was settled." >&2; exit 1 ;;
esac
# A placeholder left as written opens with "<"; a directory the make printed
# is an absolute path, which never does, whatever it holds further on.
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is empty or not filled in; nothing was settled." >&2; exit 1 ;;
esac
case "$DISPATCH_DIR" in
  '<'*) echo "✗ DISPATCH_DIR is not filled in (empty when the pass launched no run); nothing was settled." >&2; exit 1 ;;
esac
case "$DISPATCH_TEXT_DIR" in
  '<'*) echo "✗ DISPATCH_TEXT_DIR is not filled in (empty when the pass made no dispatch directory); nothing was settled." >&2; exit 1 ;;
esac
if [ -n "$DISPATCH_DIR" ]; then
  [ -z "$NO_RUN_REASON" ] || { echo "✗ NO_RUN_REASON is set, but DISPATCH_DIR names a run the pass launched: empty one or the other; nothing was settled." >&2; exit 1; }
  # The pass's verdict, one of the words a refine synthesis uses: another word
  # would record a clean pass failed (unrecognized-verdict).
  case "$VERDICT" in
    resolved|concerns|regression|conflict|degraded) ;;
    *) echo "✗ VERDICT is not resolved, concerns, regression, conflict or degraded, the words a refine synthesis uses; nothing was settled." >&2; exit 1 ;;
  esac
else
  [ -z "$VERDICT" ] || { echo "✗ VERDICT is set, but DISPATCH_DIR is empty (no run launched, so there is no verdict): empty one or set the other; nothing was settled." >&2; exit 1; }
  [ -n "$NO_RUN_REASON" ] || { echo "✗ DISPATCH_DIR and NO_RUN_REASON are both empty: a pass that launched no run names why; nothing was settled." >&2; exit 1; }
fi
# A fresh shell: the workflow is found again here. With none on this branch
# there is nothing to settle.
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
# With a workflow to settle in, the pass's synthesis résumé must be there
# (strict UTF-8, no NUL, not blank), as a finalize requires it: with no run,
# or a run whose peer was never reached, the synthesis made locally is the
# pass's only evidence, so a directory that is gone or was released settles
# nothing.
if [ -n "$ACTIVE" ]; then
  node -e 'let t;try{t=new TextDecoder("utf-8",{fatal:true}).decode(require("fs").readFileSync(process.argv[1]))}catch{process.exit(1)}process.exit(t.includes("\0")||t.trim()===""?1:0)' "$TEXT_DIR/summary.txt" \
    || { echo "✗ summary.txt in TEXT_DIR ($TEXT_DIR) is missing, blank or not UTF-8 text: a pass settles only on a synthesis it records; write it with the file tool first. Nothing was settled." >&2; exit 1; }
fi
if [ -z "$ACTIVE" ]; then
  echo "No active workflow on this branch: no review attempt to settle." >&2
elif [ -n "$DISPATCH_DIR" ]; then
  # The run's id, from the result the runner wrote beside the prompt, never
  # retyped: a well-formed run id (letters, digits, ".", "_", ":", "-", no "..").
  RUN_ID="$(node -e 'const fs=require("fs"),p=require("path");let r;try{r=JSON.parse(fs.readFileSync(p.join(process.argv[1],"prompt.xml.run.json"),"utf8"))}catch{process.exit(1)}const id=r&&r.run_id;if(typeof id!=="string"||!/^[A-Za-z0-9._:-]+$/.test(id)||id.includes(".."))process.exit(1);process.stdout.write(id)' "$DISPATCH_DIR")" \
    || { echo "✗ prompt.xml.run.json in DISPATCH_DIR ($DISPATCH_DIR) names no run id (a runner killed before it wrote its result leaves it empty): settle that run by hand, peer-runner.mjs settle --repo-root <the repository root> --workflow-path <the active workflow> --phase refine --run-id <the id the dispatch passed as --run-id>. Nothing was settled." >&2; exit 1; }
  node "<plugin-root>/scripts/peer-runner.mjs" settle --repo-root "$REPO_ROOT" \
    --workflow-path "$ACTIVE" --host "$HOST" --phase refine --run-id "$RUN_ID" \
    --verdict "$VERDICT" --summary-file "$TEXT_DIR/summary.txt" || exit $?
else
  node "<plugin-root>/scripts/peer-runner.mjs" settle --repo-root "$REPO_ROOT" \
    --workflow-path "$ACTIVE" --host "$HOST" --phase refine --run-id '' \
    --ensemble-type refine-verify --no-run-reason "$NO_RUN_REASON" \
    --attempt-key "$TEXT_DIR" || exit $?
fi
# ADR-0059 Decision 10, item 1 — the attempt is settled (or there was no
# workflow to settle it in): no block, rerun or continuation reads the summary
# or the dispatch's result again. The pass's dispatch directory is released
# from DISPATCH_TEXT_DIR, a run launched or not (an already released path is
# absent, and the release says nothing).
for RELEASE_PATH in "$TEXT_DIR" "$DISPATCH_DIR" "$DISPATCH_TEXT_DIR"; do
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
done
```

Settle refuses, writing nothing, while the run is still live (collect it
first), for a run of another workflow or phase, and with `DISPATCH_DIR` empty
while a run of phase refine is pending (settle that run by its id). Once it
has recorded the attempt, running it again records nothing more. The
finalize is for the last pass only: it settles a run it names again without
harm, but a pass that launched no run, settled here and again by the
finalize from its own text directory, would be recorded twice.
<!-- pipeline:end refine-pass-settle -->

### Step 5: Present

Follow the Presentation Mode Protocol
(`../_shared/references/presentation-protocol.md`) before
presenting. Use the same shape as auto-activated mode.

### State write (when invoked from a workflow command)

When `/engineer:refine` is invoked as a sub-step of a workflow
command, the invoking command writes:

- The applied fix (file:line, summary) to the workflow file.
- The verification result (tests passing, peer review verdict).
- For bug-fix workflows: the resolution commit SHA at terminal
  state.

This skill itself writes no phase note or progress — it hands the
result to the invoking command, which owns the write. Its own workflow
writes are the commit-manifest recording below and the settles of its
refine-verify attempts: each earlier pass's, launched or not (the pass
settle above) and, on Codex, the last pass's (the settle step below).

When invoked standalone with no active workflow, no workflow file write
occurs; with one, a recorded refine writes its passes as
`../_shared/references/bounded-refine.md` says.

### Layer 2 commit-manifest recording (command-mode only — ADR-0028 §Layer-2)

Whenever a workflow is active on this branch (a workflow command's sub-step,
or a recorded refine on either host), record every Write/Edit on a
tracked path into the workflow's `commit_manifest` so Phase 7 can
intersect the manifest with `git_changes` and stage only the
workflow-intended files.
Fill `<plugin-root>` with this plugin's installed root, on either host:
the path you read this SKILL.md from, cut before its
`/core/skills/refine/` directory (`../checkpoint/SKILL.md` has the Plugin
root row for each host). The block reads no variable and no Claude plugin
cache for it: on Codex either would run another copy's `state.mjs`.

```bash
# After each Write or Edit operation on a tracked path during the
# apply-fix loop, append a manifest entry. A fresh shell: the workflow is
# found again here, never carried from an earlier block.
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active engineer workflow on this branch; nothing was recorded." >&2; exit 1; }
node "<plugin-root>/scripts/state.mjs" record-refine-file \
  --workflow-path "$ACTIVE" \
  --path "<repo-relative path>" \
  --op edit || exit $?   # or "create" if the refine adds a new file
```

With no active workflow, skip this step. The snippet finds the
workflow in its own shell, so a manifest entry is never lost to a variable an
earlier Bash call set; with no active workflow it stops instead of recording
nothing (the CLI itself is a no-op when `--workflow-path ""` is passed, the
standalone-mode boundary). `--op` is `edit` for a modification of an
existing tracked file (the common refine case) and `create` for a
newly added file. The helper re-uses
`validate-commit.mjs#assertSafePath` to reject pathspec injection at
the write boundary (ADR-0028 N1).

<!-- pipeline:begin refine-review-settle -->
**On Codex, the skill settles its review (C163 A1a).** Besides the
workflow writes the state-write note above names, on Codex this skill also
settles its review in the workflow. A review leaves one outcome per attempt in the
workflow (ADR-0023, implementation note of 2026-11-05), and it is the settle
that records it. On Claude,
`/engineer:refine`'s finalize settles the attempt, and inside
`/engineer:start` or `$engineer:start` the lifecycle settles each phase:
skip this step there. On Codex, `$engineer:refine` has no command file to
run that finalize (ADR-0013), so when `state.mjs find-active` names an active
engineer workflow on this branch, this skill settles the attempt itself,
once the synthesis is done and before it reports. Where the skill runs more
than one review in one run (refine's loop), it settles each earlier pass's
attempt, launched or not, as its own step says, and this block settles the
last pass's only. Left unsettled, a launched
review stays an open attempt that reads `unknown`, and one that never launched
leaves no attempt at all. With no active workflow there is nothing to record:
dispatch a manual run, `--kind manual` with no `--workflow-path`, `--phase`,
`--ensemble-type` or `--run-id` (the runner refuses `--kind ensemble`
without a workflow), and once the synthesis has read the run's result run this
step's blocks all the same, `DISPATCH_DIR` empty and `NO_RUN_REASON`
`local-only`: the settle block finds no workflow, records nothing and
releases the directories (ADR-0059 Decision 10).

Dispatch the review as the ensemble protocol's Launch step says, through
`peer-runner.mjs run` with the workflow's accounting flags, all of them:
`--kind ensemble --workflow-path <the active workflow> --phase refine
--ensemble-type <type> --host codex --run-id <id>`, the id printed by
`peer-runner.mjs new-run-id --prefix <type>`, and the type `refine-verify`.
Without `--kind ensemble` the runner records a manual run: no attempt is
registered, and settle refuses the run. Write the prompt as
`prompt.xml` in a private directory of its own, made and marked as step 1
below makes the summary's (ADR-0059 Decision 9), and send the runner's JSON
result to `prompt.xml.run.json` beside it: that directory is the block's
`DISPATCH_DIR`. Beside the prompt, with your file-writing tool, write
`subject.json`, what you put in the reviewer's subject, `{"shown": [...],
"covered": [...]}` (repository-relative paths; `covered` are those shown at the
content the working tree holds now; ADR-0069 Decision 1, item 6), and pass it
with `--subject-file <that file>`. A review with no subject vouches for nothing.

The synthesis's summary reaches settle as a file, never in the block: in
shell source a quote, `$`, backtick or line break of it would be read as code
(ADR-0059, amendment of 2026-10-10). After the synthesis:

1. Create a private directory for it, and note the path it prints:

   ```bash
   # Step 1: a private text directory, marked so that the step that reads it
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

2. With your file-writing tool, not the shell, create `summary.txt` in that
   directory holding a one-line résumé of the synthesis, ending with one
   newline. Once the attempt is settled, the block releases this directory
   and the dispatch's, a run launched or not (ADR-0059 Decision 10); a block
   that stops keeps both for its rerun.

Then run the block with `TEXT_DIR` set to that directory and `<plugin-root>`
filled with this plugin's installed root, the path you read this SKILL.md
from, cut before its `/core/skills/` directory:

- whenever a dispatch directory was made, a run launched or not:
  `DISPATCH_TEXT_DIR` set to it, so that the block releases it once the
  attempt is settled (a dispatch that stopped before any run, its
  `prompt.xml.err` saying why, leaves one too); empty when none was made.
- a run launched: `DISPATCH_DIR` set, `VERDICT` the synthesis verdict, one
  word, this verb's
  `resolved`, `concerns`, `regression` or `conflict`,
  or `degraded` when the answer parses to nothing usable or the run failed.
  `NO_RUN_REASON` is left empty. Settle
  decides from the run's ledger what is recorded: a run that failed records
  `failed`, `unavailable` or `malformed` whatever the verdict, and an empty
  or unreadable answer `degraded`.
- no run launched: `DISPATCH_DIR` and `VERDICT` empty, `ENSEMBLE_TYPE` the type the
  dispatch would have used (the block names this skill's default; set the
  other only where the skill picked that point type), and `NO_RUN_REASON`
  why: `peer-unavailable` (the companion or the peer's CLI was not found
  before any run), `local-only`, `privacy-gate` (the prompt could not be
  made safe to send) or `owner-skip`. The attempt is recorded `unavailable`
  or `skipped` under an id derived from `TEXT_DIR`, so a rerun of this block
  with the same `TEXT_DIR` records it once; use a new `TEXT_DIR` for each
  attempt. With no run launched, a review still says what its local
  reviewers read: with your file-writing tool create `subject.json` in
  `TEXT_DIR`, beside `summary.txt` (there is no prompt for it to sit beside),
  in the form the dispatch step above gives (`{"shown": [...], "covered":
  [...]}`), and settle records it with the attempt (ADR-0069). With no such
  file the attempt covers no path and never binds.

A type that is not one of this verb's review types, or a reason not in that
list, stops the block before any write: settle would record nothing for a type
that is no review. The check is the verb's, shared by every persona: it does
not know whether this persona's skill ever picks the other type, so keep the
default unless the skill's own step names the other point type.

A launched run's `VERDICT` must be one of the words the persona verbs use:
`agreed`, `resolved`, `concerns`, `regression`, `conflict` or `degraded`.
Any other stops the block before any write: a word settle does not know
(`AGREED`, `looks good`, the unfilled placeholder) would record a clean
review `failed` (`unrecognized-verdict`), and `failed` itself is refused by
settle for a run that completed. So do a `VERDICT` set with no run
launched, a `TEXT_DIR` or `DISPATCH_DIR` left as its placeholder, and an
empty `TEXT_DIR`. The check takes every persona verb's words: settle reads
`agreed` and `resolved` alike, so keep to this verb's.

```bash
TEXT_DIR='<the directory holding summary.txt>'
DISPATCH_DIR='<the directory the dispatch ran with; empty when no run launched>'
# The dispatch's directory, a run launched or not; empty when none was made.
DISPATCH_TEXT_DIR='<the directory the dispatch ran with, a run launched or not; empty when none was made>'
VERDICT='<the synthesis verdict; empty when no run launched>'
# The review type the dispatch used, or would have used: this skill's default,
# or the other type where the skill picked that point type.
ENSEMBLE_TYPE='refine-verify'
# Why no run launched (peer-unavailable, local-only, privacy-gate or
# owner-skip); empty when a run launched.
NO_RUN_REASON=''
case "$ENSEMBLE_TYPE" in
  'refine-verify'|'refine-verify') ;;
  *) echo "✗ ENSEMBLE_TYPE is not one of this verb's review types; nothing was settled." >&2; exit 1 ;;
esac
case "$NO_RUN_REASON" in
  ''|peer-unavailable|local-only|privacy-gate|owner-skip) ;;
  *) echo "✗ NO_RUN_REASON is not peer-unavailable, local-only, privacy-gate or owner-skip (empty when a run launched); nothing was settled." >&2; exit 1 ;;
esac
# A placeholder left as written opens with "<"; a directory the make printed
# is an absolute path, which never does, whatever it holds further on.
for FILLED in "$TEXT_DIR" "$DISPATCH_DIR" "$DISPATCH_TEXT_DIR"; do
  case "$FILLED" in
    '<'*) echo "✗ TEXT_DIR, DISPATCH_DIR or DISPATCH_TEXT_DIR is not filled in (DISPATCH_DIR empty when no run launched, DISPATCH_TEXT_DIR when no dispatch directory was made); nothing was settled." >&2; exit 1 ;;
  esac
done
[ -n "$TEXT_DIR" ] || { echo "✗ TEXT_DIR is empty: set it to the directory holding summary.txt; nothing was settled." >&2; exit 1; }
# The verdict, one of the words the persona verbs use: most others would
# record a clean review as failed (unrecognized-verdict). None when no run
# launched.
if [ -n "$DISPATCH_DIR" ]; then
  case "$VERDICT" in
    agreed|resolved|concerns|regression|conflict|degraded) ;;
    *) echo "✗ VERDICT is not agreed, resolved, concerns, regression, conflict or degraded, the words settle maps; nothing was settled." >&2; exit 1 ;;
  esac
elif [ -n "$VERDICT" ]; then
  echo "✗ VERDICT is set, but DISPATCH_DIR is empty (no run launched, so there is no verdict): empty one or set the other; nothing was settled." >&2
  exit 1
fi
# A fresh shell: the workflow is found again here. With none on this branch
# there is nothing to record.
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
# With a workflow to settle in, the review's synthesis résumé must be there
# (strict UTF-8, no NUL, not blank), as a finalize requires it: with no run,
# or a run whose peer was never reached, the synthesis made locally is the
# review's only evidence, so a directory that is gone or was released
# settles nothing.
if [ -n "$ACTIVE" ]; then
  node -e 'let t;try{t=new TextDecoder("utf-8",{fatal:true}).decode(require("fs").readFileSync(process.argv[1]))}catch{process.exit(1)}process.exit(t.includes("\0")||t.trim()===""?1:0)' "$TEXT_DIR/summary.txt" \
    || { echo "✗ summary.txt in TEXT_DIR ($TEXT_DIR) is missing, blank or not UTF-8 text: a review settles only on a synthesis it records; write it with the file tool first. Nothing was settled." >&2; exit 1; }
fi
if [ -z "$ACTIVE" ]; then
  echo "No active workflow on this branch: no review attempt to settle." >&2
elif [ -n "$DISPATCH_DIR" ]; then
  # The run's id, from the result the runner wrote beside the prompt, never
  # retyped: a well-formed run id (letters, digits, ".", "_", ":", "-", no "..").
  RUN_ID="$(node -e 'const fs=require("fs"),p=require("path");let r;try{r=JSON.parse(fs.readFileSync(p.join(process.argv[1],"prompt.xml.run.json"),"utf8"))}catch{process.exit(1)}const id=r&&r.run_id;if(typeof id!=="string"||!/^[A-Za-z0-9._:-]+$/.test(id)||id.includes(".."))process.exit(1);process.stdout.write(id)' "$DISPATCH_DIR")" \
    || { echo "✗ prompt.xml.run.json in DISPATCH_DIR ($DISPATCH_DIR) names no run id (a runner killed before it wrote its result leaves it empty): settle that run by hand, peer-runner.mjs settle --run-id <the id the dispatch passed as --run-id>. Nothing was settled." >&2; exit 1; }
  node "<plugin-root>/scripts/peer-runner.mjs" settle --repo-root "$REPO_ROOT" \
    --workflow-path "$ACTIVE" --host codex --phase 'refine' --run-id "$RUN_ID" \
    --verdict "$VERDICT" --summary-file "$TEXT_DIR/summary.txt" || exit $?
else
  node "<plugin-root>/scripts/peer-runner.mjs" settle --repo-root "$REPO_ROOT" \
    --workflow-path "$ACTIVE" --host codex --phase 'refine' --run-id '' \
    --ensemble-type "$ENSEMBLE_TYPE" --no-run-reason "$NO_RUN_REASON" \
    --subject-file "$TEXT_DIR/subject.json" \
    --attempt-key "$TEXT_DIR" || exit $?
fi
# ADR-0059 Decision 10, item 1 — the attempt is settled (or there was no
# workflow to settle it in): no block, rerun or continuation reads the summary
# or the dispatch's result again. The dispatch's directory is released from
# DISPATCH_TEXT_DIR, a run launched or not (an already released path is
# absent, and the release says nothing).
for RELEASE_PATH in "$TEXT_DIR" "$DISPATCH_DIR" "$DISPATCH_TEXT_DIR"; do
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
done
```

Settle refuses, writing nothing, while the run is still live (collect it
first), for a run of another workflow or phase, and with `DISPATCH_DIR` empty
while a run of this phase is pending (settle that run by its id). Once it has
recorded the attempt, running it again records nothing more.
<!-- pipeline:end refine-review-settle -->

---

## Completion — Active Next-Action Proposal

At the end of a successful refine (both the auto-activated and the command
path above), emit an **Active Next-Action Proposal** instead of a fixed
next verb, per `../_shared/references/entry-routing-contract.md`
§ Active Next-Action Proposal — derived from this refinement, not a fixed
table:

```
- selected_next:         <verb | commit | done | owner decision>
- rejected_alternatives: <1-2 alternatives, each + one-line why-not>
- rationale:             <why best — 본질/근본 (essence/foundation) + Standards/Root-Cause gate>
- evidence_pointers:     <phase notes / files / artifacts — pointers only>
- confidence:            <HIGH | MEDIUM | LOW>
- next_command:          <exact next step: /engineer:<verb> … or $engineer:<verb> for a verb; /engineer:commit or $engineer:commit for commit or done; the owner-decision action otherwise>
- session:               <same | new | either> — <one-line reason, as state.mjs session-advice prints it (entry-routing-contract.md § Session advice)>
                         new session: <the command a new session types to take the step, or "none: <why>">
```

Typical `selected_next` candidates for refine: `/engineer:critique` to
confirm with another review pass, or `commit` when the change is small and
verified — or `/engineer:investigate --profile=root-cause` when a deeper
root cause is suspected. The routing table is the fallback only when
evidence is genuinely neutral — do not end with a hardcoded "next: X".
When `selected_next` is `engineer:decide`, also name the decision size
(`--size=minor|standard|major`) per the contract. The auto-activated path
stays lightweight (ADR-0029 §3): it emits this proposal shape and routing
reasoning without dispatching a peer. The blocked outcome (peer flagged a
regression) pauses for user direction before any forward proposal.

**A finding that recurs** — one an earlier refine pass on this workflow
already addressed survives verification again — is the owner's call:
`/engineer:refine` ends with the `recurring-finding` owner gate instead of a
terminal write, and its Owner decision step records fix-now-or-defer and
clears the gate (`../_shared/references/entry-routing-contract.md` § Owner
gates).

<!-- pipeline:begin refine-finish -->
Run by `/engineer:refine`, the command's last write, `state.mjs
finish-verb`, records this proposal's closed-enum form — `next_step_kind`,
`next_step_verb` and `next_step_confidence` (ADR-0063 D6;
`../_shared/references/entry-routing-contract.md` § Active Next-Action
Proposal); the fields are host-shared. Unless it ends with an owner gate, that
write is terminal. Inside `/engineer:start` no phase makes a verb's
terminal write: the lifecycle makes its one terminal write at its end. A
standalone skill invocation writes no workflow state and emits no footer.
The owner gates, and the step that resolves each:
`../_shared/references/entry-routing-contract.md` § Owner gates.

Autopilot mode, which changes the ceremonies and leaves the terminal marker
unset, is Claude-only (ADR-0063); ignore it on Codex. Under an autopilot run
`finish-verb` writes the next step only and leaves the terminal marker for the
commit command, which alone closes a workflow there, so no footer is printed:
the driver is the handoff.

The runtime completion footer is **code-emitted** on that terminal write
(ADR-0039): its completion state is
`blocked`, with the commit as its unblocking action, when only the commit
remains — `/engineer:commit` commits the change, or closes the workflow
when there is none.
The write fires the session-handoff sidecar, which renders the runtime
`footer.mjs`, the ADR-0031 continue-vs-fresh session handoff included, on that
command's stderr. Do not hand-compose a second footer or hand-pass the
projection; surface the emitted one. On a detached HEAD the branch-based
preflight reports "no active branch context" and never recommends a fresh
session (ADR-0018 §sub-2); the path-targeted terminal sidecar renders the
footer as on a branch, its continue-vs-fresh advice included.
`$engineer:refine` on Codex surfaces the footer as
`/engineer:refine` does. Wiring:
`core/skills/_shared/references/session-handoff.md`.

On Claude the Stop hook fires at **every turn end**, so that terminal write puts
the workflow in front of the archive gates at the end of **that same turn**, not
at session close — it archives then if every gate passes, and otherwise stays
marked for a later Stop to re-evaluate. Clearing the marker
(`--terminal-marker false`, with set-terminal's full flag set) works only before
that Stop fires and does not restore the previous phase. On Codex the hook runs
only once the operator has trusted the plugin hooks (`/hooks`), so evaluation
waits. Full contract: `core/skills/_shared/references/session-handoff.md`
§ Archive timing.
<!-- pipeline:end refine-finish -->

---

## Multi-axis lens at a 2+-branch point (ADR-0029 §2)

When this verb reaches a **genuine 2+-branch decision point** — two
viable fix strategies, or two refactor paths, or a non-neutral
`selected_next` with 2+ candidates in the proposal above — surface a
**compact multi-axis lens** comparing the branches across the decisive
axes (본질/근본 essence/foundation) + the size-appropriate supporting
axes, instead of a flat list, per
`../_shared/references/entry-routing-contract.md`
§ "Surfacing the multi-axis lens from a non-decide verb".

Resolve the sized axis set from the shared `decide-registry.mjs`
resolver (`scripts/decide-registry.mjs resolve --size=<minor|standard|major>`)
— the single axis source of truth, not a hand-authored list. The lens
is bounded: only at a genuine 2+-branch point (not every invocation),
default `--size=minor` (compact 4-axis), never the full 9-axis matrix
for a trivial reversible step.

On Codex the resolver takes one extra step: a skill mention runs with no
plugin-root variable in its environment — the names Codex substitutes into
hook commands are not exported to a skill mention's shell, where
`CLAUDE_PLUGIN_ROOT` and `PLUGIN_ROOT` both read empty — so resolve the
path from the installed plugin root rather than from
`$CLAUDE_PLUGIN_ROOT`. Codex injects the mentioned skill with its absolute
path, and `../checkpoint/SKILL.md` § Claude/Codex command resolution shows
how to take the root from it. When the resolver CLI still does not run,
keep the decisive axes 본질/근본 (essence/foundation, universal to
every preset) and read the size-appropriate supporting axes for the
`compact` preset directly from `../decide/references/decision-axes.yml`
(the registry file is readable even when the resolver CLI is not). Do not
hand-author a supporting-axis list here — the YAML stays the single
source. ADR-0013 owns the missing Codex command file that would run this
resolution automatically, not the reachability of the script.

---

## Anti-patterns (do not produce)

- **Refining before root cause is confirmed** for bug fixes.
  Apply the upstream contract: investigate → decide (if needed) →
  refine.
- **Choosing silently between fix alternatives** when 2+ viable
  approaches exist. Route through `/engineer:decide`.
- **Marking refinement complete on a failing verify**. If tests
  fail, the refinement is not done.
- **Skipping the peer ensemble** in command mode. Engineer's
  policy is always-max.
- **Patching the symptom instead of the root cause** to make a
  test pass. If the change does not address the confirmed root
  cause, return to investigate.
