# Bounded refine: the recorded passes of a standalone refine

A standalone refine settles at most two passes, and a third only when the
owner grants it; what it leaves open is a known limit or the owner's decision
(ADR-0073). This reference holds the steps that record it, for both hosts.

## What changes the verdict

A finding changes the verdict when correcting it would change the
deliverable's recommended next action, a required acceptance check or a
blocking precondition (ADR-0073 Decision 4). Here:

| the verdict | changes it, for example |
|---|---|
| merge readiness against the accepted requirements | a failure on a supported primary path; a security or trust-boundary defect; a missing test the required behavior rests on |

A failing required test is a blocker: list it in `required_checks`.

`classification.json` for a code change:

```json
{"v": 1, "deliverable": "code", "required_checks": ["unit-tests"], "rows": [
  {"key": "F1", "severity": "MAJOR", "kind": "blocker", "protected": "none", "changes_verdict": true, "fixable_by_pass": true, "evidence": "the retry path drops the second write"},
  {"key": "F2", "severity": "MAJOR", "kind": "deferrable", "protected": "none", "changes_verdict": false, "fixable_by_pass": true}
]}
```

For a document (a plan, an ADR), each row names its file, and its limits live
in that file:

```json
{"v": 1, "deliverable": "document", "required_checks": [], "rows": [
  {"key": "G1-F2", "severity": "MAJOR", "kind": "deferrable", "protected": "none", "changes_verdict": false, "fixable_by_pass": true, "path": "docs/plan.md"}
]}
```

<!-- pipeline:begin bounded-refine -->
## When this applies (the mode)

A refine run interactively on a workflow, standalone or as the refine phase of
a `/engineer:start` lifecycle, is bounded and recorded (ADR-0073 Decisions 1
to 3): **two passes**, plus one final pass only the owner grants. Run the
position block below first, before any write of this refine, Phase 0's resume
included: that write clears the next step the position reads. The block prints
the mode, chosen once for the whole refine:

- `recorded` (a standalone refine on a verb-chain workflow): follow this
  reference from here to its finalize. It takes the place of the pass settle
  block and of the finalize; per-change confirmation (Step 2) stays as it is.
- `lifecycle` (the refine phase of a `/engineer:start` workflow): follow it
  the same way, with two differences (Decision 6). Step 1's confirmation of
  which findings to address stays, but no change is confirmed one by one: the
  pass's batch is confirmed once, after it is applied and before its
  refine-verify (§ The batch). And § Finalize in a lifecycle takes the place
  of § Finalize: the lifecycle makes the one terminal write, at its end. The
  refine phase then settles nothing at its phase boundary: every pass, the
  last included, settles here.
- `autopilot`: nothing here applies. It settles as before: the earlier passes
  with the refine skill's pass settle block, the last with its own finalize.
- `no-workflow`: no workflow is active on this branch. `/engineer:refine`
  on Claude bootstraps one and runs the block again, which then prints
  `recorded`. On Codex the skill makes none: keep the same bound by hand (two
  passes, then stop and ask the owner for one final pass, for the blockers
  only; close with known limits only when no blocker is open, and otherwise
  name the blockers and the route), and say at the end that nothing was recorded. This is a limit: no
  record counts those passes, and an interrupted refine starts over.

Every block here runs on both hosts. Fill `<plugin-root>` with this plugin's
installed root, the path you read this file from, cut before its
`/core/skills/` directory, and `HOST` with the host you run on. A value left
unfilled stops a block before its first write. Text (a synthesis, the owner's
words, a path) reaches a block as a file you write with your file-writing
tool, never in the block (ADR-0059).

```bash
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "MODE=no-workflow"; exit 0; }
WORKFLOW_JSON="$(node "<plugin-root>/scripts/state.mjs" read --workflow-path "$ACTIVE")" || exit $?
RUNS_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-run-status --workflow-path "$ACTIVE")" || exit $?
CAP_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-cap-status --workflow-path "$ACTIVE")" || exit $?
# An autopilot run, as the writers read it: the engineer's, on Claude only.
AUTOPILOT=''
if [ "$HOST" = claude ] && printf '%s\n' "${AGENTIC_AUTOPILOT:-}" | grep -Eq '^autopilot-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$'; then
  AUTOPILOT=yes
fi
# The mode, then what the recovery table reads: the runs, the gate or hold,
# the recorded next step, the peer runs still pending and the latest refine
# attempts. Exit 3: the workflow's type cannot be read.
# The records go in on standard input: one argument has a size limit.
{ printf '%s\0' "$WORKFLOW_JSON"; printf '%s' "$RUNS_JSON"; } | node -e 'let w,s;try{[w,s]=require("fs").readFileSync(0,"utf8").split("\0").map((x)=>JSON.parse(x))}catch{process.exit(3)}const f=w.frontmatter??w;const e=s.open_run?null:s.last_ended;console.log("MODE="+(process.argv[1]?"autopilot":f.workflow_type==="start"?"lifecycle":"recorded"));console.log("verb="+f.verb);console.log("phase="+(f.current_phase??""));console.log("finalize_due="+(e&&e.state==="complete"&&f.terminal_marker!==true&&e.critique_since!==true?"yes":"no"));console.log("next_step="+[f.next_step_kind,f.next_step_verb].filter(Boolean).join(" "));console.log("next_action="+String(f.next_action??"").split("\n")[0]);console.log("owner_gate="+(f.awaiting_owner_gate??""));console.log("pending_runs="+(f.pending_ensemble??[]).map((e)=>e.phase+":"+e.run_id).join(" "));let a=[];try{const r=f.review_attempts;a=(typeof r==="string"?JSON.parse(r):r??{}).attempts??[]}catch{a=[{id:"unreadable",phase:"refine"}]}console.log("refine_attempts="+a.filter((x)=>x.phase==="refine").slice(-3).map((x)=>x.id+":"+(x.state??"")+":"+(x.outcome??"")).join(" "))' "$AUTOPILOT" || exit 1
printf 'runs=%s\ncap=%s\n' "$RUNS_JSON" "$CAP_JSON"
# The notes this reference writes: a run's entry classification, a pass
# settled, a pass judged, a run finalized.
grep -E '^### Refine (pass rr-[0-9TZa-f.p-]+ (settled|judged)|run rr-[0-9TZa-f-]+ (entry|complete|finalized))' "$ACTIVE" || echo "notes=none"
```

## Where to continue (recovery)

Take the first row that holds, for the run the block printed. It is the same
table on a first run and after an interruption at any step; a pass is never
counted twice, because every block is keyed on the run's and the pass's ids.
With no gate pending, when `runs.open_run` is set and `verb` is not `refine`, another verb took the
workflow over in between, and on Codex a `phase` of `phase-7-commit` is a commit
that stopped between two passes: in both, run the Start block first, which
takes the workflow back and resumes the open run, then read the table. In a
lifecycle at `phase-7-commit`, on either host, once the commit is known to have
stopped, make the refine phase's own write first (§ Enter the refine phase,
or the entry block of `phase-boundary.md`), which moves the
lifecycle back to its refine phase keeping the run and its count, then run
the Start block.

At a gate, a hold, or a run that ended `incomplete` with no critique since
(`critique_since` is not `true`), skip Phase 0's resume
write on Claude: it would clear the owner's step. Run it once the owner's
answer lets the refine go on. In a lifecycle the start's own resume makes that
write, as at any phase; the lifecycle goes on from the phase the record holds,
which a route at the cap gate has moved already.

| what the position shows | continue at |
|---|---|
| `runs.state` or `cap.state` is `unreadable` | stop, report the diagnostic, and write nothing |
| `owner_gate` is set while `cap.gate` is not (`scope-routing`, or a `recurring-finding` an older refine left) | resolve it as the entry-routing contract's § Owner gates says (`awaiting-owner-clear`), then run the position block again |
| `cap.hold` is set | § Owner decision, the hold |
| `cap.gate` is set | § Owner decision, for that gate |
| `open_run.open_pass` is set, a peer run of phase `refine` is in `pending_runs` | collect that run, synthesize, then § Settle the pass with its directory, or its ledger directory |
| `open_run.open_pass` is set, its synthesis is done, or `refine_attempts` already holds its closed attempt | § Settle the pass, with the text directory it used when that is still there and the same run or `NO_RUN_REASON`: the same attempt is found again, never a second one. When the settle refuses that attempt as one that does not count (a failed or degraded run, one skipped for any reason but `local-only` or `privacy-gate`, or one begun before the pass), dispatch a fresh refine-verify and settle on it |
| `open_run.open_pass.batch.next` is `apply` (a lifecycle) | § The batch, from the row after the last one `open_pass.batch.rows` lists, comparing the files with the rows first; or the owner abandons the batch there (§ The batch, the owner's decision) |
| `open_run.open_pass.batch.next` is `decide` | § The batch, the owner's decision: show the table the batch recorded (`open_pass.batch.table`) again, as it stands |
| `open_run.open_pass.batch.next` is `rollback` | § The batch, its rollback block (not the decision's, which needs `reject.txt` again), with the batch directory the decision kept or a new one: the rollback completes from the record, and the owner is not asked again |
| `open_run.open_pass.batch.next` is `verify`, and no attempt of this pass is closed | dispatch the refine-verify on the batch as it stands, then § Settle the pass |
| `open_run.open_pass` is set, not re-critique-only, its edits not made yet, or only some | apply the pass's revisions (§ Open a pass), comparing the files first; in a lifecycle with no batch yet, § The batch from its begin |
| `open_run.open_pass` is set, its edits are made but not verified, or it is re-critique-only and not yet verified | dispatch the refine-verify (for a re-critique-only pass, the re-critique) on the deliverable as it stands, then § Settle the pass |
| `open_run.last_pass` has no `settled` note | § Settle the pass again: it records nothing but the missing note |
| `open_run.last_pass` has no `judged: continue` note, and `final_grant` is not `open` | § Judge, from its first step, with the classification kept in that pass's note |
| `open_run.rejected_batches` is `2` | § Judge, on the latest settled pass (`PASS_ID` `none` when none settled) and the classification of what is open: two batches rejected entirely end the loop, and the judgment sets the cap gate |
| `open_run.final_grant` is `open` | § Open a pass: the owner granted the final pass already, so do not ask again |
| `open_run` holds no pass yet | § Start the run, from its numbered steps |
| `open_run` is set otherwise | § Open a pass |
| `finalize_due` is `yes` | § Finalize for `last_ended.id` (in a lifecycle, § Finalize in a lifecycle), starting no new run: it writes nothing twice. The run may have been finalized already and wait for its commit; then say that the commit is next, and that another refine starts after a new critique. In a lifecycle whose notes hold that run's `finalized` note, the refine phase is done: the lifecycle goes on at its next phase |
| `last_ended.state` is `incomplete`, and no critique ran since | nothing here: take the recorded `next_step` (`decide`, `investigate` or `critique`, or the commit or close the owner left the hold to): a new budget starts only through a new critique. A lifecycle's resume clears that step: there `next_action` and the run's `### Owner decision` note say it, and the lifecycle goes on at its phase (a route or a critique moved it there; after a commit the owner chose, its commit step; after a close, a persona without a commit surface ends at its handoff) |
| anything else | § Start the run |

A pass judged again after the owner answered a recurring finding is judged on
the same classification. An older interactive workflow with no run recorded
starts one here: its earlier passes are not counted.

## A text directory

Each step below that names `TEXT_DIR` reads files from a private directory;
make a new one for each, and note the path it prints. One pass keeps one
directory from its settle to its judgment.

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

## Enter the refine phase (a lifecycle)

A lifecycle's refine phase begins with its own write, which makes the
workflow a refine at the phase: § Start the run refuses a lifecycle whose
verb is not `refine`. The entry block of `phase-boundary.md` makes that write
when the lifecycle reaches the phase, on both hosts, and a continued phase is
entered by it alone. Make it with this block when the refine phase resumes
after the commit step is known to have stopped. `PHASE`
is the refine phase's id in the lifecycle (`phase-6-resolve` in an engineer
lifecycle, `phase-4-refine` in a designer's or founder's). Then run the
position block.

```bash
PHASE='<the refine phase id>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$PHASE" in
  phase-7-commit|''|*[!abcdefghijklmnopqrstuvwxyz0123456789-]*) echo "✗ PHASE is not the refine phase's id (lowercase letters, digits and '-', not phase-7-commit); nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
WORKFLOW_JSON="$(node "<plugin-root>/scripts/state.mjs" read --workflow-path "$ACTIVE")" || exit $?
# Exit 4: not a lifecycle; 5: PHASE is not this persona's refine phase; 6:
# a lifecycle that ended (its terminal marker set); 1: a workflow that cannot
# be read.
printf '%s' "$WORKFLOW_JSON" | node -e 'let w;try{w=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}const f=w.frontmatter??w;if(f.workflow_type!=="start")process.exit(4);const ids={engineer:["phase-6-resolve"],designer:["phase-4-refine"],founder:["phase-4-refine"]};const want=ids[f.persona]??(f.persona===undefined?["phase-6-resolve","phase-4-refine"]:[]);if(!want.includes(process.argv[1]))process.exit(5);process.exit(f.terminal_marker===true?6:0)' -- "$PHASE" \
  && TYPE_RC=0 || TYPE_RC=$?
case "$TYPE_RC" in
  0) ;;
  4) echo "✗ This workflow is not a start lifecycle: a standalone refine needs no phase write (§ Start the run makes its own). Nothing was written." >&2; exit 1 ;;
  5) echo "✗ PHASE ($PHASE) is not this lifecycle's refine phase (phase-6-resolve for an engineer, phase-4-refine for a designer or founder); nothing was written." >&2; exit 1 ;;
  6) echo "✗ This lifecycle has ended (its terminal marker is set): it has no refine phase to enter. Nothing was written." >&2; exit 1 ;;
  *) echo "✗ The workflow cannot be read; nothing was written." >&2; exit 1 ;;
esac
node "<plugin-root>/scripts/state.mjs" append \
  --workflow-path "$ACTIVE" --host "$HOST" \
  --verb refine \
  --current-phase "$PHASE" \
  --next-action "Address findings; converge or escalate same-finding recurrence" \
  --event updated || exit $?
```

## Start the run

Run this after Phase 0 on Claude (the position block came before it), and
first on Codex. It makes the workflow a refine, clears the terminal marker an
earlier verb left, and starts the run or resumes the open one. In a lifecycle
it runs once the refine phase's own write has been made (§ Enter the refine
phase, or the entry of `phase-boundary.md`; the workflow's `verb` is then
`refine`), and starts or resumes the run only: that write made the workflow a
refine at the lifecycle's phase, which this one leaves. Never run it
while a commit of this workflow runs in another session. A request that
does not belong in this verb is decided before it: on Claude end with the
command's own Phase 2 and `OWNER_GATE` `scope-routing`, on Codex say which
route fits and stop. Once a run is open, only its cap gate routes it: another
verb would close the workflow over it and drop its count. A fork between
approaches is the owner's to settle here, before the next pass opens, and that
pass carries the direction they pick. One that needs the decide verb is
classified as a blocker no pass can fix (`fixable_by_pass` `false`), and exit
(c) of the cap gate routes it there.

```bash
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
# An autopilot run, as the writers read it: the engineer's, on Claude only.
AUTOPILOT=''
if [ "$HOST" = claude ] && printf '%s\n' "${AGENTIC_AUTOPILOT:-}" | grep -Eq '^autopilot-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{6}$'; then
  AUTOPILOT=yes
fi
WORKFLOW_JSON="$(node "<plugin-root>/scripts/state.mjs" read --workflow-path "$ACTIVE")" || exit $?
# The mode: recorded, or lifecycle (exit 4: a lifecycle not at its refine
# phase; exit 1: an autopilot run, or a workflow that cannot be read).
MODE="$(printf '%s' "$WORKFLOW_JSON" | node -e 'let w;try{w=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}const f=w.frontmatter??w;if(process.argv[1])process.exit(1);if(f.workflow_type!=="start"){process.stdout.write("recorded");process.exit(0)}if(f.verb!=="refine"||f.current_phase==="phase-7-commit"||f.current_phase==="phase-0-resume")process.exit(4);process.stdout.write("lifecycle")' "$AUTOPILOT")" && MODE_RC=0 || MODE_RC=$?
case "$MODE_RC" in
  0) ;;
  4) echo "✗ This lifecycle is not at its refine phase (its verb is not refine, its commit step began, or a single verb's resume moved it): make the refine phase's own write first (the entry block of phase-boundary.md, or § Enter the refine phase), and after a commit step only once that commit is known to have stopped. Nothing was written." >&2; exit 1 ;;
  *) echo "✗ This workflow is an autopilot run's, or cannot be read: an autopilot run settles its passes as before, and no refine run is recorded. Nothing was written." >&2; exit 1 ;;
esac
# On Codex no Phase 0 write moves the workflow on from a commit that stopped;
# this is that write. On Claude Phase 0 made it, and a commit begun since is
# left to refuse the run below. A lifecycle's phase block made its own.
if [ "$MODE" = recorded ]; then
  set --
  [ "$HOST" != codex ] || set -- --current-phase phase-0-resume
  node "<plugin-root>/scripts/state.mjs" append \
    --workflow-path "$ACTIVE" --host "$HOST" --verb refine \
    --clear-terminal-marker true --event updated "$@" || exit $?
fi
node "<plugin-root>/scripts/state.mjs" refine-run \
  --workflow-path "$ACTIVE" --host "$HOST" --action start || exit $?
```

The output's `run.id` is the run, `REFINE_RUN_ID` below: never a peer run's
id. Then, before the first edit:

1. Reconcile and read the review ledger (§ Review scope of the refine
   command; on Codex, and in a lifecycle on either host, run
   `known-limits-reconcile` and `review-status` as the refine skill's
   § Bounded passes says). A lifecycle whose critique phase opened no review
   ledger has none to read (`review-status` reports it): its findings are the
   critique phase's synthesis, and a document's deferrable finding then has no
   ledger to defer it in, so exit (b) is not open to it.
2. A finding already in the ledger's `recurring`, or one an earlier refine on
   this workflow addressed, is the owner's before any edit: classify the
   findings as below and run § Judge with `PASS_ID` set to `none`. It sets the
   `recurring-finding` gate; § Owner decision answers it. That block keeps the
   classification in a note (`### Refine run … entry`), from which an
   interrupted entry is judged again. Skip this judgment only with no
   recurring finding, or when each was answered *Fix it now* in
   `cap.resolved` while `cap.run` is this run: an answer given in an earlier
   run is not this run's. After a deferral, write its accepted entry and judge
   the entry again, as often as it was interrupted: no pass opens before it.
3. Choose the pass's kind and open it.

## Open a pass

Show the owner the changes and have each confirmed (Step 2 of the refine
skill) before the pass opens: one with no change confirmed is not opened. In
a lifecycle no change is confirmed one by one: Step 1's confirmation of which
findings to address stays, and the pass's whole batch is confirmed once,
after it is applied (§ The batch).
In a phase the continuation check entered, both pass without a question: the
findings are the ones the review carried, and the batch is accepted as
continued (`phase-boundary.md` § What a continued phase passes).
Show
then what stays open, and the owner decides: other changes, a re-critique
alone, or to stop here (§ Stop with the run open). When every change is
declined with the pass open already, make no edit: check each finding against
the files as they stand yourself, and settle the pass on that local synthesis,
`NO_RUN_REASON` `local-only`, with the findings still open in its
classification. It counts as a pass. Not in a lifecycle, where a pass with
revisions settles only on its batch: there the owner declines the changes
through the batch: begin it, abandon it before any row is applied (§ The
batch, the owner's decision) and run its rollback. That counts as a batch
rejected entirely and spends no pass (Decision 6).

Open the pass before its first edit. `RECRITIQUE_ONLY` is `true` only when no
revision is left to apply and a re-critique alone is needed (a designer
finding the owner accepted); else `false`. The block refuses the next pass
while the last settled one has not been judged, and the writer refuses it
while a gate is pending or the budget is spent.

```bash
REFINE_RUN_ID='<the refine run id, rr-…>'
RECRITIQUE_ONLY='<true or false>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$REFINE_RUN_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ REFINE_RUN_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$RECRITIQUE_ONLY" in
  true|false) ;;
  *) echo "✗ RECRITIQUE_ONLY is not true or false; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
RUNS_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-run-status --workflow-path "$ACTIVE")" || exit $?
CAP_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-cap-status --workflow-path "$ACTIVE")" || exit $?
# The last settled pass was judged: its judged note is there, the owner
# granted the final pass, or answered Fix now on that very pass. Before any
# pass, a finding the owner deferred at the entry was judged again.
{ printf '%s\0' "$RUNS_JSON"; printf '%s' "$CAP_JSON"; } | node -e 'const fs=require("fs");const [w]=process.argv.slice(1);const [r,c]=fs.readFileSync(0,"utf8").split("\0");let runs,cap,t;try{runs=JSON.parse(r);cap=JSON.parse(c);t=fs.readFileSync(w,"utf8")}catch{process.exit(1)}const run=runs.open_run;const p=run&&run.last_pass;if(!run||run.open_pass)process.exit(0);const has=(h)=>t.split(/\r?\n/).some((l)=>l.startsWith(h));if(!p){const put=cap.run===run.id&&(cap.resolved??[]).some((x)=>x.kind==="recurring-finding"&&x.exit==="defer");process.exit(put&&!has("### Refine run "+run.id+" entry judged: ")?1:0)}const noted=has("### Refine pass "+p.id+" judged: ");const fix=cap.run===run.id&&(cap.resolved??[]).some((x)=>x.kind==="recurring-finding"&&x.exit==="fix-now"&&x.pass===p.id);process.exit(noted||run.final_grant==="open"||fix?0:1)' "$ACTIVE" \
  || { echo "✗ The last settled pass, or the entry after a deferral, has not been judged (§ Judge), or its record cannot be read: no other pass opens before it is. Nothing was written." >&2; exit 1; }
node "<plugin-root>/scripts/state.mjs" refine-run \
  --workflow-path "$ACTIVE" --host "$HOST" --action pass-open \
  --run-id "$REFINE_RUN_ID" --recritique-only "$RECRITIQUE_ONLY" || exit $?
```

The output's `pass.id` is `PASS_ID`; `final` says it is the final pass, which
fixes the open blockers and nothing else. Then apply the confirmed revisions,
run the local checks,
record what was targeted, and dispatch the refine-verify from a directory of
its own. Nothing else is edited until the pass is settled. In a lifecycle the
revisions are applied as § The batch says, and the refine-verify is
dispatched only once the batch is accepted or its rejected rows are rolled
back; a re-critique-only pass has no batch and goes straight to its
verification.

With a review ledger, record the targets after the fix and its checks, and
again after any later edit of the pass: without it no critique can tell that a
finding recurred. Make a new directory (§ A text directory;
`tmpdir-make --kind text`) and with your file-writing tool write there
`targets.txt`, one ledger id per line. Build the refine-verify
from the `verify` it prints: `scoped`, or `full` with a reason.

```bash
TEXT_DIR='<directory holding targets.txt>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
[ -f "$TEXT_DIR/targets.txt" ] || { echo "✗ targets.txt in TEXT_DIR ($TEXT_DIR) is missing; nothing was written." >&2; exit 1; }
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
node "<plugin-root>/scripts/state.mjs" refine-record \
  --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
  --targets-file "$TEXT_DIR/targets.txt" || exit $?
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

## The batch (a lifecycle)

In a lifecycle each pass that has revisions applies them as one batch, and the
owner confirms the batch once, after it is applied and before its refine-verify
(ADR-0073 Decision 6). A re-critique-only pass has no batch: skip this section
and go straight to its verification. A standalone refine skips it too, and
keeps its confirmation of each change.

**Begin it before the first edit.** `BASELINE` is `git` when every file the
batch edits is in this checkout: the record takes the commit and the working
tree as they stand. Otherwise it is `agent-copy`: before the first edit, make
the batch's directory (below) and copy each file the batch edits into it,
as a file of its own named `baseline-<n>` (`n` counting from 1), with a
`baseline.txt` listing each copy's name and the path it copies, one pair a
line. Keep them in the batch directory itself, never in a folder within it:
its release refuses a directory that holds one. The release takes the copies
with it once the batch is accepted or rolled back. Begun again, it returns the batch
begun.

```bash
PASS_ID='<the open pass id, rr-….p<n>>'
BASELINE='<git or agent-copy>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$PASS_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ PASS_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$BASELINE" in
  git|agent-copy) ;;
  *) echo "✗ BASELINE is not git or agent-copy; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
node "<plugin-root>/scripts/state.mjs" refine-batch \
  --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
  --action begin --pass-id "$PASS_ID" --baseline "$BASELINE" || exit $?
```

**Record each row once its edits are made.** A row is one finding the batch
addresses, named by its id; it depends on the rows applied before it that its
edits build on (a row rejected takes every row that depends on it with it). Make one directory for the
batch's texts (§ A text directory; `tmpdir-make --kind text`), once per batch
(with an agent-copy baseline, before its begin) and, before each row's block,
write there with your file-writing tool `row.json`, `{"id": "<finding id>", "depends_on":
["<earlier row id>", ...]}`. Recording the same last row again, after an
interruption, takes the tree as it stands then.

```bash
TEXT_DIR='<the batch directory holding row.json>'
PASS_ID='<the open pass id, rr-….p<n>>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$PASS_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ PASS_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
[ -f "$TEXT_DIR/row.json" ] || { echo "✗ row.json in TEXT_DIR ($TEXT_DIR) is missing; nothing was written." >&2; exit 1; }
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
node "<plugin-root>/scripts/state.mjs" refine-batch \
  --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
  --action row --pass-id "$PASS_ID" --row-file "$TEXT_DIR/row.json" || exit $?
```

**Show the table.** Once every row is applied, its local checks run and its
targets recorded (§ Open a pass), write `table.txt` in the batch directory
with your file-writing tool: one
row per finding, with its id and severity; fix or limit, with its
classification (§ Classify what is open) and the evidence; the change made;
the before → after of every non-trivial change (unit economics, a
gate-relevant claim, a primary flow, a shared component, a non-trivial diff);
its gate impact; and the rows it depends on. The block records the table with
the tree as it stands: an edit made after it belongs to no row. Show the owner
that table, as recorded, and ask which rows to keep. On a resume, show the
table the batch recorded (`open_pass.batch.table`), not a new one.

```bash
TEXT_DIR='<the batch directory holding table.txt>'
PASS_ID='<the open pass id, rr-….p<n>>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$PASS_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ PASS_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
grep -q '[^[:space:]]' "$TEXT_DIR/table.txt" 2>/dev/null || { echo "✗ table.txt in TEXT_DIR ($TEXT_DIR) is missing or blank; nothing was written." >&2; exit 1; }
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
node "<plugin-root>/scripts/state.mjs" refine-batch \
  --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
  --action present --pass-id "$PASS_ID" --table-file "$TEXT_DIR/table.txt" || exit $?
```

**The owner's decision.** `DECISION` is `accept` (every row kept), `reject`
(the rows the owner rejects, one id a line, in `reject.txt`, written in the
batch directory with your file-writing tool; the rows that depend on one go with it) or `abandon` (every row
rejected, whether or not the table was shown: the owner's way out of a batch
interrupted before its decision). `CONTINUED` stays empty when the owner
decided.
In a refine phase this session entered by continuation (`phase-boundary.md` §
What a continued phase passes), show the table and set `DECISION` to `accept`
and `CONTINUED` to `yes` without asking: the block accepts only while this
session holds the claim of that phase, and otherwise leaves the batch to the
owner.
 A decision is recorded once: the same one
again changes nothing, another is refused. Accepted, the block releases the
batch directory, and the pass goes on to its refine-verify. With rows
rejected it prints the rollback as the next step.

```bash
TEXT_DIR='<the batch directory>'
PASS_ID='<the open pass id, rr-….p<n>>'
DECISION='<accept, reject or abandon>'
CONTINUED='<yes when a continued refine phase accepts the batch without the owner; empty when the owner decided>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$PASS_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ PASS_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$DECISION" in
  accept) set -- ;;
  reject)
    grep -q '[^[:space:]]' "$TEXT_DIR/reject.txt" 2>/dev/null || { echo "✗ reject.txt in TEXT_DIR ($TEXT_DIR) is missing or blank: name the rows rejected, or accept the batch; nothing was written." >&2; exit 1; }
    set -- --reject-file "$TEXT_DIR/reject.txt" ;;
  abandon) set -- --abandon true ;;
  *) echo "✗ DECISION is not accept, reject or abandon; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
case "$CONTINUED" in
  '') ;;
  yes)
    [ "$DECISION" = accept ] || { echo "✗ CONTINUED goes with accept only: rejecting or abandoning a batch is the owner's. Nothing was written." >&2; exit 1; }
    # ADR-0074 Decision 3 — the write itself judges, under its lock, that this
    # session holds the claim of the refine phase and no owner gate is set.
    set -- --continued true ;;
  *) echo "✗ CONTINUED is not a value this lifecycle takes (empty when the owner decided); nothing was written." >&2; exit 1 ;;
esac
DECIDED="$(node "<plugin-root>/scripts/state.mjs" refine-batch \
  --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
  --action decide --pass-id "$PASS_ID" "$@")" || exit $?
printf '%s\n' "$DECIDED"
BATCH_STATE="$(printf '%s' "$DECIDED" | node -e 'let o;try{o=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}process.stdout.write(String(o.batch?.state??""))')" || exit 1
if [ "$BATCH_STATE" != accepted ]; then
  echo "Rows were rejected: roll them back next (the rollback block), before anything else is edited." >&2
  exit 0
fi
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

**The rollback.** With a git baseline the block takes each rejected row out
from the record, latest first, and keeps every other edit; where an edit's
owner cannot be proved it writes nothing, keeps the batch pending with its
decision, and lists each path. Resolve those (or restore the rejected rows by
hand, keeping every other edit) and run it again; after restoring by hand set
`RESTORED` to `true`. With an agent-copy baseline restore the rejected rows
from their copies in the batch directory (`baseline.txt` names each) yourself, keeping every other edit, and set `RESTORED` to
`true`. When every row was rejected and you restored by hand, write
`kept.txt` in the batch directory with your file-writing tool: the repository-relative paths that still
differ from the baseline, one a line (an empty file when none). A rollback
interrupted after its decision completes from the record without asking the
owner again.

A batch rejected entirely spends no pass and rolls its pass back: open the
next pass (§ Open a pass), or, once two batches of the run were rejected
entirely, judge (§ Judge): the judgment sets the cap gate. A batch partly kept
leaves its pass open: dispatch its refine-verify on the tree as it stands.

```bash
TEXT_DIR='<the batch directory the decision kept>'
PASS_ID='<the open pass id, rr-….p<n>>'
RESTORED='<true or false>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$PASS_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ PASS_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$RESTORED" in
  true) set -- --restored true ;;
  false) set -- ;;
  *) echo "✗ RESTORED is not true or false; nothing was written." >&2; exit 1 ;;
esac
[ ! -f "$TEXT_DIR/kept.txt" ] || set -- "$@" --kept-unreviewed-file "$TEXT_DIR/kept.txt"
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
node "<plugin-root>/scripts/state.mjs" refine-batch \
  --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
  --action rollback --pass-id "$PASS_ID" "$@" || exit $?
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

## Classify what is open

After the synthesis, every finding still open is one row, those the
refine-verify found included; what it resolved has none. Put the table in the
pass's note and the same facts in `classification.json`:

- `protected`, the first that holds: `recurring` (an earlier pass of
  this workflow addressed it and it survived; for a document with a review
  ledger, exactly those in `recurring`), `veto` (a persona's veto gate),
  `contested` (the peer disputes it), `critical` (every other CRITICAL), else
  `none`. A recurring finding that is also a CRITICAL, contested or a veto's is
  `recurring`, so that the owner's gate comes first, with `changes_verdict`
  `true`, so that deferring it never closes it.
- `changes_verdict`: whether correcting it would change the recommended next
  action, a required check or a blocking precondition: § What changes the
  verdict, above. A CRITICAL always does. **In doubt, it does.**
- `fixable_by_pass`: `false` when no edit of this deliverable can fix it (the
  owner must supply something, or the direction itself is wrong).
- `kind` follows from the three: `blocker` when it is protected or changes the
  verdict, `deferrable` for any other MAJOR, `minor` for the rest. The writer
  refuses a row whose kind contradicts its facts.
- `path` (a document only): the repository-relative document it is in.
- `required_checks`: always stated, `[]` when the deliverable has none: the
  names (lowercase, digits, `.`, `_`, `:`, `-`) of the checks that must pass on
  the final tree, such as the tests the change rests on.

| finding | severity | kind | outcome now | outcome if corrected | evidence |
|---|---|---|---|---|---|

## Settle the pass

Every pass settles here, the last included, whether or not it launched a
peer. Make a new directory (§ A text directory; `tmpdir-make --kind text`), the
pass's `TEXT_DIR`, and with your file-writing tool write there `summary.txt` (one line: the synthesis),
`note.md` (the synthesis by AGREED / LOCAL-ONLY / PEER-ONLY / CONFLICT, the
table and, when the verification upheld the reopening of a known limit, a
`### Known limits reopened` list) and `classification.json`. With no peer run, also write
`subject.json` as the dispatch step says. The block keeps the run it settles
there (`settle-run.json`) and builds the pass's note (`pass-note.txt`).

- `DISPATCH_DIR`: the directory the pass's dispatch ran with; empty when no run
  launched; the run's own ledger directory when that directory is gone.
- `DISPATCH_TEXT_DIR`: the directory the dispatch ran with, a run launched or
  not, released once the pass is settled; empty when none was made. Never a
  ledger directory.
- `VERDICT`: `resolved`, `concerns`, `regression` or `conflict`, or `degraded`
  when the peer's answer parses to nothing usable; empty with no run.
- `NO_RUN_REASON`: empty when a run launched; else `peer-unavailable`,
  `local-only`, `privacy-gate` or `owner-skip`.
- `CONVERGED`: `true` or `false` for a re-critique-only pass; else empty.

```bash
TEXT_DIR='<the directory holding this pass summary.txt, note.md and classification.json>'
PASS_ID='<the pass id, rr-….p<n>>'
DISPATCH_DIR='<the directory this pass dispatch ran with; empty when no run launched>'
DISPATCH_TEXT_DIR='<the directory this pass dispatch ran with, a run launched or not; empty when none was made>'
VERDICT='<this pass synthesis verdict; empty when no run launched>'
NO_RUN_REASON=''
CONVERGED=''
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$PASS_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ PASS_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$DISPATCH_DIR$DISPATCH_TEXT_DIR$VERDICT" in
  *'<'*) echo "✗ DISPATCH_DIR, DISPATCH_TEXT_DIR or VERDICT is not filled in (empty when no run launched); nothing was written." >&2; exit 1 ;;
esac
case "$NO_RUN_REASON" in
  ''|peer-unavailable|local-only|privacy-gate|owner-skip) ;;
  *) echo "✗ NO_RUN_REASON is not peer-unavailable, local-only, privacy-gate or owner-skip (empty when a run launched); nothing was written." >&2; exit 1 ;;
esac
case "$CONVERGED" in
  ''|true|false) ;;
  *) echo "✗ CONVERGED is not true or false (empty for a pass with revisions); nothing was written." >&2; exit 1 ;;
esac
if [ -n "$DISPATCH_DIR" ]; then
  [ -z "$NO_RUN_REASON" ] || { echo "✗ NO_RUN_REASON is set beside a run in DISPATCH_DIR: empty one or the other; nothing was written." >&2; exit 1; }
  case "$VERDICT" in
    resolved|concerns|regression|conflict|degraded) ;;
    *) echo "✗ VERDICT is not resolved, concerns, regression, conflict or degraded; nothing was written." >&2; exit 1 ;;
  esac
else
  [ -n "$NO_RUN_REASON" ] || { echo "✗ DISPATCH_DIR and NO_RUN_REASON are both empty: a pass that launched no run names why; nothing was written." >&2; exit 1; }
  [ -z "$VERDICT" ] || { echo "✗ VERDICT is set with no run in DISPATCH_DIR: empty it; nothing was written." >&2; exit 1; }
fi
for TEXT_FILE in summary.txt note.md classification.json; do
  node -e 'let t;try{t=new TextDecoder("utf-8",{fatal:true}).decode(require("fs").readFileSync(process.argv[1]))}catch{process.exit(1)}process.exit(t.includes("\0")||t.trim()===""?1:0)' "$TEXT_DIR/$TEXT_FILE" || { echo "✗ $TEXT_FILE in TEXT_DIR ($TEXT_DIR) is missing, blank or not UTF-8 text; write it with the file tool first. Nothing was written." >&2; exit 1; }
done
# As the judgment will read it: one it would refuse is never stored.
node "<plugin-root>/scripts/state.mjs" refine-classification-check \
  --classification-file "$TEXT_DIR/classification.json" > /dev/null \
  || { echo "✗ The judgment would refuse classification.json in TEXT_DIR ($TEXT_DIR), for the reason above: fix it and run this block again. Nothing was written." >&2; exit 1; }
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
# Where the pass stands: open (settle it), settled (only its note may be
# missing), or neither, which is refused.
RUNS_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-run-status --workflow-path "$ACTIVE")" || exit $?
WORKFLOW_JSON="$(node "<plugin-root>/scripts/state.mjs" read --workflow-path "$ACTIVE")" || exit $?
# Where the pass stands, and what an open pass's settle needs before any write
# (ADR-0073 Decisions 1 and 6): in a lifecycle a pass with revisions settles
# only on its batch, accepted or rolled back, since one recorded before it
# would stand under the pass's key and refuse every later settle; a
# re-critique-only pass names whether it converged, and a pass with revisions
# does not. Exit 4: no batch in a lifecycle; 5: its batch pending; 6: CONVERGED
# does not fit the pass. The records go in on standard input: one argument has
# a size limit.
PASS_STATE="$({ printf '%s\0' "$WORKFLOW_JSON"; printf '%s' "$RUNS_JSON"; } | node -e 'let w,s;try{[w,s]=require("fs").readFileSync(0,"utf8").split("\0").map((x)=>JSON.parse(x))}catch{process.exit(1)}const f=w.frontmatter??w;const [id,conv]=process.argv.slice(1),r=s.open_run;if(r&&!r.open_pass&&r.last_pass&&r.last_pass.id===id){process.stdout.write("settled");process.exit(0)}if(!(r&&r.open_pass&&r.open_pass.id===id)){process.stdout.write("other");process.exit(0)}const p=r.open_pass;if(p.recritique_only!==(conv!==""))process.exit(6);if(!p.recritique_only&&f.workflow_type==="start"&&!p.batch)process.exit(4);if(p.batch&&p.batch.next!=="verify")process.exit(5);process.stdout.write("open")' "$PASS_ID" "$CONVERGED")"
case $? in
  0) ;;
  4) echo "✗ $PASS_ID has no batch: in a lifecycle a pass with revisions is confirmed once, as its batch (§ The batch), before its refine-verify. Nothing was written." >&2; exit 1 ;;
  5) echo "✗ The batch of $PASS_ID is not accepted or rolled back yet (§ The batch): its refine-verify comes after. Nothing was written." >&2; exit 1 ;;
  6) echo "✗ CONVERGED does not fit $PASS_ID: true or false for a re-critique-only pass, empty for a pass with revisions. Nothing was written." >&2; exit 1 ;;
  *) echo "✗ The workflow or its refine-run record cannot be read; nothing was written." >&2; exit 1 ;;
esac
case "$PASS_STATE" in
  open|settled) ;;
  *) echo "✗ $PASS_ID is neither the open pass of the open refine run nor its last settled one; run the position block. Nothing was written." >&2; exit 1 ;;
esac
if [ "$PASS_STATE" = open ]; then
# The run's id, from the result the runner wrote beside the dispatch's prompt
# or, when DISPATCH_DIR is the run's own ledger directory, from its
# handle.json. Exit 5: an empty DISPATCH_DIR, the empty id, no run launched.
# Exit 2: the handle names another workflow. Exit 3: the handle cannot be read
# as the run's. Exit 4: the result is empty or the handle gone, so the
# dispatch's own record decides (its id printed). Exit 1: no result, or no
# well-formed run id.
PEER_RUN_ID="$(node -e 'const [d,w]=process.argv.slice(1);if(d==="")process.exit(5);const fs=require("fs"),p=require("path");const good=(v)=>typeof v==="string"&&/^[A-Za-z0-9._:-]+$/.test(v)&&!v.includes("..");const same=(a,b)=>{try{return fs.realpathSync(a)===fs.realpathSync(b)}catch{return p.resolve(a)===p.resolve(b)}};const bound=(h,id)=>{if(h===null||typeof h!=="object"||h.run_id!==id)process.exit(3);if(typeof h.workflow_path!=="string"||!same(h.workflow_path,w))process.exit(2);process.stdout.write(id);process.exit(0)};let t,r,h;try{t=fs.readFileSync(p.join(d,"prompt.xml.run.json"),"utf8")}catch(e){if(!(e&&e.code==="ENOENT"))process.exit(1);try{h=fs.readFileSync(p.join(d,"handle.json"),"utf8")}catch(e){process.exit(e&&(e.code==="ENOENT"||e.code==="ENOTDIR")?1:3)}const id=p.basename(p.resolve(d));if(!good(id))process.exit(1);try{h=JSON.parse(h)}catch{process.exit(3)}bound(h,id)}if(t.trim()==="")process.exit(4);try{r=JSON.parse(t)}catch{process.exit(1)}const id=r&&r.run_id;if(!good(id))process.exit(1);try{h=fs.readFileSync(r.handle_path,"utf8")}catch(e){if(e&&e.code==="ENOENT"){process.stdout.write(id);process.exit(4)}process.exit(3)}try{h=JSON.parse(h)}catch{process.exit(3)}bound(h,id)' "$DISPATCH_DIR" "$ACTIVE")"
RUN_READ=$?
if [ "$RUN_READ" -eq 2 ]; then
  echo "✗ The run in DISPATCH_DIR ($DISPATCH_DIR) is not one of $ACTIVE: its handle names another workflow, or none (a peer-now or manual run, dispatched for no workflow); nothing was written. Settle on the branch whose workflow the dispatch ran for; a run dispatched for no workflow is not this pass's to settle." >&2
  exit 1
elif [ "$RUN_READ" -eq 3 ]; then
  echo "✗ The handle of the run in DISPATCH_DIR ($DISPATCH_DIR) cannot be read as that run's, so the run cannot be bound to $ACTIVE; nothing was written." >&2
  exit 1
elif [ "$RUN_READ" -eq 4 ]; then
  # The run the dispatch recorded before the launch (prompt.xml.dispatch.json),
  # for the workflow found above only; a run the result names must be that one.
  PEER_RUN_ID="$(node -e 'const [d,w,named]=process.argv.slice(1);const fs=require("fs"),p=require("path");const same=(a,b)=>{try{return fs.realpathSync(a)===fs.realpathSync(b)}catch{return p.resolve(a)===p.resolve(b)}};let m;try{m=JSON.parse(fs.readFileSync(p.join(d,"prompt.xml.dispatch.json"),"utf8"))}catch{process.exit(1)}const id=m&&m.run_id;if(typeof id!=="string"||!/^[A-Za-z0-9._:-]+$/.test(id)||id.includes("..")||(named!==""&&named!==id))process.exit(1);if(typeof m.workflow_path!=="string"||!same(m.workflow_path,w))process.exit(2);process.stdout.write(id)' "$DISPATCH_DIR" "$ACTIVE" "$PEER_RUN_ID")"
  case $? in
    0) ;;
    2) echo "✗ The run in DISPATCH_DIR ($DISPATCH_DIR) was dispatched for another workflow than $ACTIVE; nothing was written. Settle on the branch whose workflow the dispatch ran for." >&2; exit 1 ;;
    *) echo "✗ The runner left no usable result in DISPATCH_DIR ($DISPATCH_DIR), and prompt.xml.dispatch.json there is missing, malformed or names another run; nothing was written. When the run launched, set DISPATCH_DIR to its ledger directory, the one holding the envelope.json the synthesis read, and run this block again; with no ledger directory either, settle the run by hand (peer-runner.mjs settle --run-id), then run this block with DISPATCH_DIR empty from a fresh TEXT_DIR. When the runner refused before any ledger (prompt.xml.err says why), no run launched: leave DISPATCH_DIR empty." >&2; exit 1 ;;
  esac
elif [ "$RUN_READ" -eq 5 ]; then
  # No run launched: the empty id, which settle accepts only when no attempt
  # of this phase is open.
  :
elif [ "$RUN_READ" -ne 0 ]; then
  echo "✗ prompt.xml.run.json in DISPATCH_DIR ($DISPATCH_DIR) is missing or names no well-formed run id, and DISPATCH_DIR is no run ledger directory; nothing was written. Set DISPATCH_DIR to the directory the dispatch block ran with; leave it empty when no run launched (prompt.xml.err there says why), or, when a run launched and that directory is gone, set it to the run's ledger directory, the one holding the envelope.json the synthesis read." >&2
  exit 1
fi
# The run this block settles is kept in TEXT_DIR (settle-run.json) before
# settle, the empty id too, so a rerun settles the same run. Exit 3: another
# run was kept. Exit 7: the record is malformed, or of another workflow or
# phase.
KEPT_ID="$(node -e 'const [rec,id,w,ph]=process.argv.slice(1);const fs=require("fs"),p=require("path");const good=(v)=>typeof v==="string"&&(v===""||/^[A-Za-z0-9._:-]+$/.test(v)&&!v.includes(".."));const same=(a,b)=>{try{return fs.realpathSync(a)===fs.realpathSync(b)}catch{return p.resolve(a)===p.resolve(b)}};let m,has=true;try{m=JSON.parse(fs.readFileSync(rec,"utf8"))}catch(e){if(!(e&&e.code==="ENOENT"))process.exit(7);has=false}if(has&&(!m||!good(m.run_id)||m.phase!==ph||typeof m.workflow_path!=="string"||!same(m.workflow_path,w)))process.exit(7);if(has&&m.run_id!==id){process.stdout.write(m.run_id);process.exit(3)}if(!has){try{fs.writeFileSync(rec,JSON.stringify({run_id:id,workflow_path:w,phase:ph})+"\n")}catch{process.exit(8)}}process.stdout.write(id);process.exit(0)' "$TEXT_DIR/settle-run.json" "$PEER_RUN_ID" "$ACTIVE" 'refine')"
case $? in
  0) ;;
  3) echo "✗ settle-run.json in TEXT_DIR ($TEXT_DIR), left by an earlier run of this block, keeps run '$KEPT_ID', not '$PEER_RUN_ID'; nothing was written. Use a fresh TEXT_DIR for each pass." >&2; exit 1 ;;
  7) echo "✗ settle-run.json in TEXT_DIR ($TEXT_DIR), left by an earlier run of this block, is malformed or names another workflow or phase than this one of $ACTIVE; nothing was written. Use a fresh TEXT_DIR for each pass." >&2; exit 1 ;;
  8) echo "✗ Could not keep the run in TEXT_DIR ($TEXT_DIR) as settle-run.json; nothing was written." >&2; exit 1 ;;
  *) echo "✗ Could not check settle-run.json in TEXT_DIR ($TEXT_DIR); nothing was written." >&2; exit 1 ;;
esac
  if [ -n "$PEER_RUN_ID" ]; then
    node "<plugin-root>/scripts/peer-runner.mjs" settle --repo-root "$REPO_ROOT" \
      --workflow-path "$ACTIVE" --host "$HOST" --phase refine --run-id "$PEER_RUN_ID" \
      --verdict "$VERDICT" --summary-file "$TEXT_DIR/summary.txt" || exit $?
    ATTEMPT_ID="$PEER_RUN_ID"
  else
    # The key is the pass's own, so a rerun from another directory finds the
    # same attempt. The subject: what the local review read.
    set --
    [ ! -f "$TEXT_DIR/subject.json" ] || set -- --subject-file "$TEXT_DIR/subject.json"
    SETTLED_JSON="$(node "<plugin-root>/scripts/peer-runner.mjs" settle --repo-root "$REPO_ROOT" \
      --workflow-path "$ACTIVE" --host "$HOST" --phase refine --run-id '' \
      --ensemble-type refine-verify --no-run-reason "$NO_RUN_REASON" \
      --attempt-key "$ACTIVE.$PASS_ID.$NO_RUN_REASON" "$@")" || exit $?
    ATTEMPT_ID="$(node -e 'let r;try{r=JSON.parse(process.argv[1])}catch{process.exit(1)}if(typeof r.attempt_id!=="string")process.exit(1);process.stdout.write(r.attempt_id)' "$SETTLED_JSON")" \
      || { echo "✗ settle recorded no review attempt for this pass; the pass stays open." >&2; exit 1; }
  fi
  set --
  [ -z "$CONVERGED" ] || set -- --converged "$CONVERGED"
  PASS_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-run \
    --workflow-path "$ACTIVE" --host "$HOST" --action pass-settle \
    --pass-id "$PASS_ID" --attempt-id "$ATTEMPT_ID" "$@")" \
    || { echo "✗ $PASS_ID stays open: make no new edit, complete the synthesis on the same edits (a local-only one counts, with NO_RUN_REASON and a new TEXT_DIR), and settle again." >&2; exit 1; }
  printf '%s\n' "$PASS_JSON"
  node -e 'let r;try{r=JSON.parse(process.argv[1])}catch{process.exit(1)}process.exit(r.pass&&r.pass.attempt&&r.pass.attempt.id===process.argv[2]?0:1)' "$PASS_JSON" "$ATTEMPT_ID" \
    || { echo "✗ $PASS_ID was settled with another attempt than $ATTEMPT_ID; run the position block before anything else." >&2; exit 1; }
fi
# The pass's note, once, with its classification for a later judgment.
if ! grep -qxF "### Refine pass $PASS_ID settled" "$ACTIVE"; then
  { printf '### Refine pass %s settled\n\n' "$PASS_ID"; cat "$TEXT_DIR/note.md"; printf '\n~~~json\n'; cat "$TEXT_DIR/classification.json"; printf '\n~~~\n'; } > "$TEXT_DIR/pass-note.txt" || exit 1
  node "<plugin-root>/scripts/state.mjs" append \
    --workflow-path "$ACTIVE" --host "$HOST" \
    --phase-label 'Refine pass settled' --phase-note-file "$TEXT_DIR/pass-note.txt" \
    --event updated || exit $?
fi
# ADR-0059 Decision 10, item 1 — the dispatch's result has no reader left.
# TEXT_DIR is kept: the judgment reads the classification there.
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

## Required checks

Record each name in `required_checks` once it ran on the tree as it stands;
any later edit, a Known limits write included, needs the check run and
recorded again. `CHECK_RESULT` is what it did, `passed` or `failed`: a failed
one is a blocker.

```bash
REFINE_RUN_ID='<the refine run id, rr-…>'
CHECK_NAME='<the check name, as required_checks lists it>'
CHECK_RESULT='<passed or failed>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$REFINE_RUN_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ REFINE_RUN_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$CHECK_NAME" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ CHECK_NAME is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$CHECK_RESULT" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ CHECK_RESULT is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
node "<plugin-root>/scripts/state.mjs" refine-cap \
  --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
  --action check --run-id "$REFINE_RUN_ID" \
  --check-name "$CHECK_NAME" --check-result "$CHECK_RESULT" || exit $?
```

## Write the known limits

A deferrable finding the run ends with is written as a known limit first
(ADR-0073 Decision 5): when the final pass is settled, before its judgment; at
the cap, after the owner chose exit (b) and before its clear; and whenever the
judgment answers `complete-blocked`. The order is limits, then the required
checks, then the judgment or the clear. Each block here takes
a new directory (§ A text directory; `tmpdir-make --kind text`), whose files
you write with your file-writing tool.

**A code change** keeps its limits in the workflow's code limits record, which
the commit lists. Write `code-limits.json` in a new `TEXT_DIR`:
`{"upsert": [{"key": "finding:<id>", "severity": "MAJOR", "statement": "…",
"why": "…", "revisit": "…"}], "remove": []}`, one entry per deferrable finding,
each with its row's severity.

```bash
TEXT_DIR='<directory holding code-limits.json>'
REFINE_RUN_ID='<the refine run id, rr-…>'
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$REFINE_RUN_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ REFINE_RUN_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
node "<plugin-root>/scripts/state.mjs" code-limits-write \
  --workflow-path "$ACTIVE" --run-id "$REFINE_RUN_ID" \
  --request-file "$TEXT_DIR/code-limits.json" || exit $?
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

**A document** keeps them in its closing `## Known limits` section, one
document at a time. Write `limits.json` in a new `TEXT_DIR`: `{"path": "<the
document>", "limits": [{"finding": "<ledger id>", "statement": "…", "why":
"…", "revisit": "…"}]}`, each text one line. The block proposes the decision
in the review ledger, writes the section and applies the deferral; it takes the
ledger, the pass and the evidence from the records (after two batches
rejected entirely, with no pass settled, the critique that fed the run), and
running it again after an interruption continues where it stopped. It builds `precheck.json`,
`proposal.json` and `request.json` there.

```bash
TEXT_DIR='<directory holding limits.json>'
REFINE_RUN_ID='<the refine run id, rr-…>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$REFINE_RUN_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ REFINE_RUN_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
LEDGER_JSON="$(node "<plugin-root>/scripts/state.mjs" review-status --workflow-path "$ACTIVE")" || exit $?
RUNS_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-run-status --workflow-path "$ACTIVE")" || exit $?
CAP_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-cap-status --workflow-path "$ACTIVE")" || exit $?
# The proposal, from the agent's limits and the records: the last closed
# critique, the run's last settled pass and its attempt; exit a after the
# final pass, else b. A run that settled no pass after two batches rejected
# entirely takes exit b on the critique that fed it, the attempt its status
# names (fed_by); none before those two batches, when the review record
# cannot be read, or when no critique fed it. Either way none when its
# evidence attempt is one the clear refuses (pruned, local-only, no reviewed
# tree), or for exit b when the run's pending refine-cap gate does not offer it.
{ printf '%s\0' "$LEDGER_JSON"; printf '%s\0' "$RUNS_JSON"; printf '%s' "$CAP_JSON"; } | node -e 'const fs=require("fs"),p=require("path");const [d,id]=process.argv.slice(1);const [l,r,c]=fs.readFileSync(0,"utf8").split("\0");const no=(m)=>{console.error("✗ "+m+"; nothing was written.");process.exit(1)};let q,led,run,cap;try{q=JSON.parse(fs.readFileSync(p.join(d,"limits.json"),"utf8"))}catch{no("limits.json in TEXT_DIR is missing or not JSON")}try{led=JSON.parse(l);run=JSON.parse(r).open_run;cap=JSON.parse(c)}catch{no("the records cannot be read")}if(!q||typeof q.path!=="string"||!Array.isArray(q.limits)||q.limits.length===0)no("limits.json holds no path and limits");if(!led.ledger_id||!led.last)no("this workflow has no usable review ledger ("+(led.reason??"none")+"): no document limit can be deferred here, so the way on is exit (c) with a follow-up, left to critique");if(!run||run.id!==id)no("refine run "+id+" is not open");const lp=run.last_pass;if(!lp&&!(run.rejected_batches>=2))no("refine run "+id+" has settled no pass and had no two batches rejected entirely: no review judges its text yet, so settle a pass first");if(!lp&&run.fed_by_reason)no("the review attempts cannot be read ("+run.fed_by_reason+"), so the critique that fed refine run "+id+" is not known: repair the record before any limit");if(!lp&&!(run.fed_by&&run.fed_by.attempt))no("refine run "+id+" settled no pass, and no critique with a completed synthesis was recorded before it started: exit (b) rests on no review here, so the way on is exit (c) with a follow-up, left to critique");if(run.evidence_problem)no("the evidence of refine run "+id+" ("+(lp?"pass "+lp.number+", "+lp.attempt.id:"the critique that fed it, "+run.fed_by.attempt)+") reads "+run.evidence_problem+": the clear would refuse it, so no limit is written on it; the way on is exit (c) with a follow-up, left to critique");const g=cap&&cap.run===id?cap.gate:null;const ex=lp&&lp.final?"a":"b";if(ex==="b"&&!(g&&g.kind==="refine-cap"&&Array.isArray(g.exits)&&g.exits.includes("b")))no("refine run "+id+" "+(lp?"proposes exit (b) on pass "+lp.number:"settled no pass")+", and "+(g&&Array.isArray(g.exits)?"its pending gate "+g.id+" offers "+g.exits.map((e)=>"("+e+")").join(", ")+", not exit (b): take one of those":"no refine-cap gate of it is pending: exit (b) is taken at the gate"));const ev=lp?{exit:lp.final?"a":"b",evidence_attempt:lp.attempt.id,pass:lp.number}:{exit:"b",evidence_attempt:run.fed_by.attempt,pass:null};fs.writeFileSync(p.join(d,"proposal.json"),JSON.stringify({ledger:led.ledger_id,generation:led.last.id,run:id,...ev,items:q.limits.map((x)=>({finding:x.finding,path:q.path,severity:"MAJOR",statement:x.statement}))}))' \
  "$TEXT_DIR" "$REFINE_RUN_ID" || exit 1
# The clear's own judgment of the evidence, before anything is written: a
# limit it would refuse (the review undated, the document changed since it,
# a checkout it cannot compare) is never written and deferred.
node -e 'const fs=require("fs"),p=require("path");const d=process.argv[1];const q=JSON.parse(fs.readFileSync(p.join(d,"limits.json"),"utf8"));fs.writeFileSync(p.join(d,"precheck.json"),JSON.stringify({limits:{[q.path]:[]}}))' "$TEXT_DIR" || exit 1
PRECHECK_RC=0
PRECHECK_JSON="$(node "<plugin-root>/scripts/state.mjs" known-limits-evidence \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --run-id "$REFINE_RUN_ID" \
  --expected-file "$TEXT_DIR/precheck.json" --precheck true)" || PRECHECK_RC=$?
if [ "$PRECHECK_RC" -ne 0 ]; then
  printf '%s\n' "$PRECHECK_JSON" >&2
  echo "✗ The clear would refuse this evidence (its reasons are above), so no limit is written on it; nothing was written. The way on is exit (c) with a follow-up, left to critique." >&2
  exit 1
fi
PROPOSED_JSON="$(node "<plugin-root>/scripts/state.mjs" review-limits-propose \
  --workflow-path "$ACTIVE" --host "$HOST" --proposal-file "$TEXT_DIR/proposal.json")" \
  || { echo "✗ The ledger takes no such deferral (the reason is above): a finding a refine pass raised first, or one reopened, is judged by a new critique before it can be a limit. Say so to the owner; the way there is the gate, exit (c) with a follow-up, whose hold is left to critique." >&2; exit 1; }
printf '%s\n' "$PROPOSED_JSON"
# No decision: every finding named is a limit already, or no MAJOR.
DECISION_ID="$(node -e 'let r;try{r=JSON.parse(process.argv[1])}catch{process.exit(1)}process.stdout.write(r.decision?r.decision.id:"")' "$PROPOSED_JSON")" || exit 1
if [ -n "$DECISION_ID" ]; then
  DOC_PATH="$(node -e 'const fs=require("fs"),p=require("path");const d=process.argv[1];const q=JSON.parse(fs.readFileSync(p.join(d,"limits.json"),"utf8")),r=JSON.parse(process.argv[2]);const due=new Set(r.decision.items.map((i)=>i.finding));fs.writeFileSync(p.join(d,"request.json"),JSON.stringify({limit_decision:r.decision.id,upsert:q.limits.filter((x)=>due.has(x.finding)).map((x)=>({ledger:{id:r.ledger,finding:x.finding},severity:"MAJOR",statement:x.statement,why:x.why,revisit:x.revisit}))}));process.stdout.write(q.path)' "$TEXT_DIR" "$PROPOSED_JSON")" || exit 1
  WRITTEN_JSON="$(node "<plugin-root>/scripts/state.mjs" known-limits-write \
    --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
    --path "$DOC_PATH" --request-file "$TEXT_DIR/request.json")" || exit $?
  printf '%s\n' "$WRITTEN_JSON"
# The commit stages the files its manifest lists, this document among them.
node "<plugin-root>/scripts/state.mjs" record-refine-file \
  --workflow-path "$ACTIVE" --host "$HOST" --path "$DOC_PATH" --op edit || exit $?
  OP_ID="$(node -e 'let r;try{r=JSON.parse(process.argv[1])}catch{process.exit(1)}if(typeof r.op!=="string")process.exit(1);process.stdout.write(r.op)' "$WRITTEN_JSON")" || { echo "✗ known-limits-write named no operation; run the block again." >&2; exit 1; }
  node "<plugin-root>/scripts/state.mjs" review-limits-defer \
    --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
    --decision "$DECISION_ID" --op "$OP_ID" \
    || { echo "✗ The deferral was withdrawn, lapsed or refused: run known-limits-reconcile (--workflow-path, --repo-root), which takes its entries out of the section, then run the position block: a pending gate is still the owner's to answer, and without one the pass is judged again." >&2; exit 1; }
fi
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

**An entry the owner accepted** at a `recurring-finding` gate in a document is
written once the answer is recorded, with the `decided_at` the answer printed (after an interruption, that gate's
`resolved_at` in `cap.resolved`).
Write `path.txt` (the document, one line) and `request.json`: `{"upsert":
[{"ledger": {"id": "<ledger id>", "finding": "<id>"}, "accepted": true,
"severity": "<its row's>", "statement": "<id>: …", "effect": "…", "gate":
"recurring-finding", "decision": "<decided_at>", "revisit": "…"}]}`, one entry
per finding, its statement naming it (with no ledger, `"key": "finding:<id>"` in
place of `ledger`).

```bash
TEXT_DIR='<directory holding path.txt and the accepted request.json>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
DOC_PATH="$(cat "$TEXT_DIR/path.txt")" || exit 1
[ -n "$DOC_PATH" ] || { echo "✗ path.txt in TEXT_DIR is empty; nothing was written." >&2; exit 1; }
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
node "<plugin-root>/scripts/state.mjs" known-limits-write \
  --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
  --path "$DOC_PATH" --request-file "$TEXT_DIR/request.json" || exit $?
# The commit stages the files its manifest lists, this document among them.
node "<plugin-root>/scripts/state.mjs" record-refine-file \
  --workflow-path "$ACTIVE" --host "$HOST" --path "$DOC_PATH" --op edit || exit $?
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

When the owner changes the exit after some limits were written, run
`known-limits-reconcile` (`--workflow-path`, `--repo-root`) before any other
edit or route: it settles a decision left pending, and prints whether it was
applied or withdrawn. One applied stays a known limit, and the next critique
judges it.

## Judge

First, what the judgment will ask the record to prove. When no blocker is left
(a recurring finding the owner deferred, with `changes_verdict` `false`, is
none), write what is still missing now, limits first, then the
checks:

- the accepted entry of each document finding the owner deferred at a
  `recurring-finding` gate;
- after the final pass, every deferrable finding's limit (§ Write the known
  limits);
- every name in `required_checks`, run on the tree as it stands.

With no pass left, a judgment made before them sets the gate with exit (c)
alone, and writing them afterwards does not bring the other exits back. After
pass 2, deferrable findings wait for the owner's exit (b).

Then judge, after every settled pass, and at the entry when a finding recurs
(`PASS_ID` `none`). `TEXT_DIR` is the pass's own directory, where the block also builds
`judged.txt` and `entry-note.txt`; when it is gone, or no pass settled, make a new one
(§ A text directory; `tmpdir-make --kind text`) and with your file-writing tool
write `classification.json` again from the pass's note, unchanged. When the
judgment refuses the classification, correct the fact its message names, judge
again, and say in the finalize's note what was corrected. For
the designer's post-code deliverable with limits, `handoff.txt` there holds the
owner's handoff text with its `### Known limits (deferred)` list, one item per
finding that also says why it does not change the verdict and what stays open:

```markdown
### Known limits (deferred)

- F2 (MAJOR): the empty state shows no next step. The verdict stands: no user
  reaches it before the list ships. Open until then.
```

```bash
TEXT_DIR='<the directory holding this pass classification.json>'
REFINE_RUN_ID='<the refine run id, rr-…>'
PASS_ID='<the settled pass id, rr-….p<n>; none before any pass settled>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$REFINE_RUN_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ REFINE_RUN_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$PASS_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ PASS_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
[ -f "$TEXT_DIR/classification.json" ] || { echo "✗ classification.json in TEXT_DIR ($TEXT_DIR) is missing; nothing was written." >&2; exit 1; }
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
# The entry's classification, kept before its gate is set: no pass's note
# holds it. One the judgment would refuse is never kept.
if [ "$PASS_ID" = none ] && ! grep -qxF "### Refine run $REFINE_RUN_ID entry" "$ACTIVE"; then
  node "<plugin-root>/scripts/state.mjs" refine-classification-check \
    --classification-file "$TEXT_DIR/classification.json" > /dev/null \
    || { echo "✗ The judgment would refuse classification.json in TEXT_DIR ($TEXT_DIR), for the reason above: fix it and run this block again. Nothing was written." >&2; exit 1; }
  # The judgment's own refusals of the run, checked before the note: the run
  # open, no pass of it open (a batch pending or rolling back included), and
  # none settled (PASS_ID none).
  RUNS_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-run-status --workflow-path "$ACTIVE")" || exit $?
  printf '%s' "$RUNS_JSON" | node -e 'let o;try{o=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}const r=o.open_run;process.exit(r&&r.id===process.argv[1]&&!r.open_pass&&!r.last_pass?0:1)' -- "$REFINE_RUN_ID" \
    || { echo "✗ Refine run $REFINE_RUN_ID is not the open run, a pass of it is open (its batch pending or rolling back), or a pass of it settled (judge that pass: PASS_ID is its id): settle the pass or finish its rollback first. Nothing was written." >&2; exit 1; }
  { printf '### Refine run %s entry\n\n~~~json\n' "$REFINE_RUN_ID"; cat "$TEXT_DIR/classification.json"; printf '\n~~~\n'; } > "$TEXT_DIR/entry-note.txt" || exit 1
  node "<plugin-root>/scripts/state.mjs" append \
    --workflow-path "$ACTIVE" --host "$HOST" \
    --phase-label 'Refine entry' --phase-note-file "$TEXT_DIR/entry-note.txt" \
    --event updated || exit $?
fi
set --
[ ! -f "$TEXT_DIR/handoff.txt" ] || set -- --handoff-file "$TEXT_DIR/handoff.txt"
JUDGED_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-cap \
  --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
  --action judge --run-id "$REFINE_RUN_ID" --evidence-pass "$PASS_ID" \
  --classification-file "$TEXT_DIR/classification.json" "$@")" || exit $?
printf '%s\n' "$JUDGED_JSON"
OUTCOME="$(node -e 'let r;try{r=JSON.parse(process.argv[1])}catch{process.exit(1)}process.stdout.write(String(r.outcome??""))' "$JUDGED_JSON")" || exit 1
case "$OUTCOME" in
  continue|complete-blocked)
    # A gate and a completion are in the record; any other judgment is said
    # here, and the next pass opens only once it is.
    JUDGED_HEAD="### Refine pass $PASS_ID judged: $OUTCOME"
    [ "$PASS_ID" != none ] || JUDGED_HEAD="### Refine run $REFINE_RUN_ID entry judged: $OUTCOME"
    if ! grep -qxF "$JUDGED_HEAD" "$ACTIVE"; then
      printf '%s\n' "$JUDGED_HEAD" > "$TEXT_DIR/judged.txt" || exit 1
      node "<plugin-root>/scripts/state.mjs" append \
        --workflow-path "$ACTIVE" --host "$HOST" \
        --phase-label 'Refine pass judged' --phase-note-file "$TEXT_DIR/judged.txt" \
        --event updated || exit $?
    fi
    if [ "$OUTCOME" = complete-blocked ]; then
      echo "The run completes once each problem above is cleared: write the limits and record the checks, then run this block again with the same TEXT_DIR." >&2
      exit 0
    fi
    ;;
  complete|gate) ;;
  *) echo "✗ The judgment gave no outcome this block knows; run the position block." >&2; exit 1 ;;
esac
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

- `continue`: a pass is left: § Open a pass.
- `complete`: § Finalize.
- `gate`: stop editing. Ask the owner now, in § Owner decision, or end the
  turn with § Finalize, which records where the refine stopped.
- `complete-blocked`: a pass is still left. Write the missing limits and
  checks, then judge again. A problem no writing clears (`evidence-local-only`
  or another `evidence-…` reason: the last review ran no peer, or left no
  tree) takes the next pass instead: § Open a pass with `RECRITIQUE_ONLY`
  `true`, verified by a peer run. If no peer can run, no gate is set yet: say
  so, and the owner chooses between stopping here until a peer can run (§ Stop
  with the run open) and a re-critique with no peer, which spends the pass. A
  judgment with no pass left then sets the cap gate, whose exit (c) ends it.

## Stop with the run open

With no gate set and no pass open, the owner may stop between two steps: there
is no finalize, and the position block finds the run again. In a lifecycle the
stop leaves the lifecycle at its refine phase, and its resume comes back here.
Close this command's operation first, when Phase 0 printed an `OP_DIR`: left
open, it refuses the next command in a macro's lane.

```bash
OP_DIR='<the directory Phase 0 printed as OP_DIR>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$OP_DIR" in
  ''|'<'*) echo "✗ OP_DIR is not filled in (run no block when Phase 0 printed none); nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
node "<plugin-root>/scripts/state.mjs" operation \
  --workflow-path "$ACTIVE" --host "$HOST" \
  --operation-dir "$OP_DIR" --close-operation true || exit $?
RELEASE_PATH="$OP_DIR"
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

## Owner decision

Only the owner answers a gate; under an autopilot run every action here is
refused. Show the gate as the records hold it (`cap.gate`: its findings, and
for `refine-cap` the exits it offers, no other), with each open blocker and
each finding that would become a known limit in plain words. For each block
here make a new directory (§ A text directory; `tmpdir-make --kind text`) and write the owner's words to
`resolution.txt` there with your file-writing tool.

**A recurring finding.** *Fix it now* spends the next pass, or, after pass 2,
grants the final pass itself: do not ask for it again. After the final pass it
grants nothing: judge the same pass again, which sets the cap gate with exit
(c). One answer covers every finding of the gate: when no pass can fix one of
them, the gate takes *defer* only. Before the owner answers, name each finding
with `changes_verdict` `true`: deferring does not close it, and while the
deferral stands the run ends only through exit (c). Recommend *Fix it now*
when the gate holds such a finding and a pass can fix every one of them.
Deferring a code change writes its accepted entries in the same write:
`code-limits.json`, `{"upsert": [{"key": "finding:<id>", "accepted": true,
"severity": "<its row's>", "statement": "…", "effect": "…", "revisit":
"…"}], "remove": []}`, one per finding of the gate.
Deferring one in a document is followed by its accepted entry (§ Write the
known limits). After a deferral, judge the same pass again on the same
classification.

```bash
TEXT_DIR='<directory holding resolution.txt>'
REFINE_RUN_ID='<the refine run id, rr-…>'
GATE_ID='<the gate id, rc-…>'
ANSWER='<fix-now or defer>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$REFINE_RUN_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ REFINE_RUN_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$GATE_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ GATE_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$ANSWER" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ ANSWER is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
set --
[ ! -f "$TEXT_DIR/code-limits.json" ] || set -- --code-limits-file "$TEXT_DIR/code-limits.json"
node "<plugin-root>/scripts/state.mjs" refine-cap \
  --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
  --action recurring --run-id "$REFINE_RUN_ID" --gate-id "$GATE_ID" \
  --answer "$ANSWER" --resolution-file "$TEXT_DIR/resolution.txt" "$@" || exit $?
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

**The refine cap.** Recommend (a) while a blocker a pass can fix is open, (b)
when none is, and (c) when every open blocker is a finding the owner deferred
at a `recurring-finding` gate: a final pass does not close those. Offer only
the exits the gate holds:

- **(a) One final pass**, for the blockers only; every deferrable finding goes
  to known limits. There is no fourth pass.
- **(b) Close with known limits.** The designer's post-code limits go to
  `handoff.txt`, as § Judge says. Before the owner chooses, name each finding
  exit (b) cannot carry, and why. In a document that is a MAJOR a refine pass
  raised first, one a critique reopened, and one whose evidence is a pass with
  no peer run: no critique has judged them as the ledger needs, so they lead
  back to critique, through exit (c) and a follow-up hold left to critique.
  After the final pass, judge first: its gate offers exit (c).
  Once (b) is chosen, write the limits, record the checks, then clear.
- **(c) Route** and end the run incomplete: `decide` (two or more directions),
  `investigate` (an unverified claim), or `follow-up`, in `follow-up.txt`: what
  the owner will do, a `runtime:consensus` round on a contested finding
  included.

```bash
TEXT_DIR='<directory holding resolution.txt, and follow-up.txt or handoff.txt when the exit takes one>'
REFINE_RUN_ID='<the refine run id, rr-…>'
GATE_ID='<the gate id, rc-…>'
EXIT='<a, b or c>'
# For exit c: decide, investigate or follow-up; empty otherwise.
ROUTE=''
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$REFINE_RUN_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ REFINE_RUN_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$GATE_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ GATE_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$EXIT" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ EXIT is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
set --
case "$ROUTE" in
  '') ;;
  decide|investigate|follow-up) set -- "$@" --route "$ROUTE" ;;
  *) echo "✗ ROUTE is not decide, investigate or follow-up (empty for exits a and b); nothing was written." >&2; exit 1 ;;
esac
[ ! -f "$TEXT_DIR/follow-up.txt" ] || set -- "$@" --follow-up-file "$TEXT_DIR/follow-up.txt"
[ ! -f "$TEXT_DIR/handoff.txt" ] || set -- "$@" --handoff-file "$TEXT_DIR/handoff.txt"
CLEARED_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-cap \
  --workflow-path "$ACTIVE" --host "$HOST" --repo-root "$REPO_ROOT" \
  --action clear --run-id "$REFINE_RUN_ID" --gate-id "$GATE_ID" \
  --exit "$EXIT" --resolution-file "$TEXT_DIR/resolution.txt" "$@")" || exit $?
printf '%s\n' "$CLEARED_JSON"
node -e 'let r;try{r=JSON.parse(process.argv[1])}catch{process.exit(1)}process.exit(r.outcome==="blocked"?1:0)' "$CLEARED_JSON" \
  || { echo "✗ Exit (b) is not proved yet (the problems are above) and the gate stays: write the limits, record the checks, and run this block again; or the owner picks another exit." >&2; exit 1; }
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

After (a): § Open a pass. After (b): § Finalize. After (c): § Finalize, then
the route.

**The follow-up hold.** A `follow-up` leaves the workflow open until the owner
says where it goes, with the reason in `note.txt`: `critique`, after which a
new refine starts a new budget;
`commit`, the owner's decision to commit after an incomplete run;
or `close`.
Offer `close` only on a clean working tree whose HEAD is still the workflow's
baseline, and never in a `/engineer:start` lifecycle: the commit command
closes a workflow on nothing else, a lifecycle's commit step does not yet
close one with no change (a known limit: there the owner leaves the hold to
`critique`, or archives the lifecycle with `/engineer:resume`), and the
hold is used up once left. The block refuses it otherwise: `commit` takes changes in the
tree, and `critique` is the way on after HEAD moved. `commit` is refused the
same way when there is nothing to commit.

```bash
TEXT_DIR='<directory holding note.txt>'
REFINE_RUN_ID='<the refine run id, rr-…>'
GATE_ID='<the gate id the hold names, rc-…>'
HOLD_TO='<critique, commit or close>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$REFINE_RUN_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ REFINE_RUN_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$GATE_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ GATE_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$HOLD_TO" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ HOLD_TO is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
if [ "$HOLD_TO" != critique ]; then
  CHANGES="$(git -C "$REPO_ROOT" status --porcelain --untracked-files=normal)" || exit $?
  [ "$HOLD_TO" = commit ] || [ -z "$CHANGES" ] || { echo "✗ The working tree holds changes, and a workflow closes without a commit only on a clean one: leave the hold to commit or critique, or take the changes out first. Nothing was written." >&2; exit 1; }
  WORKFLOW_JSON="$(node "<plugin-root>/scripts/state.mjs" read --workflow-path "$ACTIVE")" || exit $?
  HEAD_SHA="$(git -C "$REPO_ROOT" rev-parse HEAD)" || exit $?
  AT_BASELINE=''
  if printf '%s' "$WORKFLOW_JSON" | node -e 'let w;try{w=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}process.exit((w.frontmatter??w).git_baseline?.head===process.argv[1]?0:1)' "$HEAD_SHA"; then
    AT_BASELINE=yes
  fi
  [ "$HOLD_TO" != commit ] || [ -n "$CHANGES" ] || [ -z "$AT_BASELINE" ] \
    || { echo "✗ There is nothing to commit: leave the hold to critique, or to close outside a start lifecycle. Nothing was written." >&2; exit 1; }
  [ "$HOLD_TO" = commit ] || [ -n "$AT_BASELINE" ] \
    || { echo "✗ HEAD is not the commit this workflow began on, and the commit command closes it on no other: leave the hold to critique. Nothing was written." >&2; exit 1; }
fi
node "<plugin-root>/scripts/state.mjs" refine-hold \
  --workflow-path "$ACTIVE" --host "$HOST" --run-id "$REFINE_RUN_ID" \
  --gate-id "$GATE_ID" --to "$HOLD_TO" --note-file "$TEXT_DIR/note.txt" || exit $?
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

## Finalize

The refine's last block, in place of the command's finalize, on both hosts. Make
a new directory (§ A text directory; `tmpdir-make --kind text`) and with your file-writing tool
write there `note.md` (what this refine did, its verification, and
the Active Next-Action Proposal) and `next-action.txt` (the proposal's compact
form, one line). `REFINE_RUN_ID` is the run this refine worked on, so the block
never finalizes another. `NEXT_STEP_KIND` is `verb` (with `NEXT_STEP_VERB`), `commit` or
`done`; it is used only when the run completed. For a verb or done, also write
`next-step.json`, the step's arguments, as the command's Phase 2 says
(ADR-0074 Decision 5, item 2); it is left out of any other last write. The block adds the run's heading to the
note (`run-note.txt`).

The block refuses, with nothing written, while the run is open with no gate. At
a gate, a hold or a routed run it records the note and makes no terminal
write: the workflow stays open on the step the record holds, and no footer is
printed.
It closes this command's operation there too.
After a completed run it makes the terminal write, whose footer you surface.
While the code limits record lists a limit, or cannot be read, the next step is
`commit` whatever you set, and the workflow stays open for
`/engineer:commit`, which lists them: no footer is printed then either, and
the block writes the next action itself (`commit-action.txt`).

```bash
TEXT_DIR='<directory holding note.md and next-action.txt>'
REFINE_RUN_ID='<the refine run id, rr-…>'
CONFIDENCE='<HIGH|MEDIUM|LOW>'
NEXT_STEP_KIND='<verb, commit or done>'
# The verb, when NEXT_STEP_KIND is verb; empty otherwise.
NEXT_STEP_VERB=''
OP_DIR='<the operation directory the Phase 0 block printed as OP_DIR; empty when it printed none>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$REFINE_RUN_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ REFINE_RUN_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
case "$CONFIDENCE" in
  HIGH|MEDIUM|LOW) ;;
  *) echo "✗ CONFIDENCE is not HIGH, MEDIUM or LOW; nothing was written." >&2; exit 1 ;;
esac
case "$NEXT_STEP_KIND:$NEXT_STEP_VERB" in
  verb:investigate|verb:frame|verb:decide|verb:compose|verb:critique|verb:refine|commit:|done:) ;;
  *) echo "✗ NEXT_STEP_KIND is not verb with a NEXT_STEP_VERB, or commit or done with none; nothing was written." >&2; exit 1 ;;
esac
case "$OP_DIR" in
  *'<'*) echo "✗ OP_DIR is not filled in (empty when Phase 0 printed none); nothing was written." >&2; exit 1 ;;
esac
for TEXT_FILE in note.md next-action.txt; do
  node -e 'let t;try{t=new TextDecoder("utf-8",{fatal:true}).decode(require("fs").readFileSync(process.argv[1]))}catch{process.exit(1)}process.exit(t.includes("\0")||t.trim()===""?1:0)' "$TEXT_DIR/$TEXT_FILE" || { echo "✗ $TEXT_FILE in TEXT_DIR ($TEXT_DIR) is missing, blank or not UTF-8 text; nothing was written." >&2; exit 1; }
done
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
# A lifecycle's refine phase finalizes with § Finalize in a lifecycle: this
# block's terminal write would close the lifecycle there.
WORKFLOW_JSON="$(node "<plugin-root>/scripts/state.mjs" read --workflow-path "$ACTIVE")" || exit $?
printf '%s' "$WORKFLOW_JSON" | node -e 'let w;try{w=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}process.exit((w.frontmatter??w).workflow_type==="start"?1:0)' \
  || { echo "✗ This workflow is a lifecycle's, or cannot be read: finalize its refine phase with § Finalize in a lifecycle. Nothing was written." >&2; exit 1; }
RUNS_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-run-status --workflow-path "$ACTIVE")" || exit $?
CAP_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-cap-status --workflow-path "$ACTIVE")" || exit $?
# "complete <run> finalized", "stopped <run> at gate <id>" or "stopped <run>
# incomplete" (routed, or held), which the note's heading carries; exit 3: a run open with no gate, no run, or a record that cannot be read.
ENDED="$({ printf '%s\0' "$RUNS_JSON"; printf '%s' "$CAP_JSON"; } | node -e 'let r,c;try{[r,c]=require("fs").readFileSync(0,"utf8").split("\0").map((x)=>JSON.parse(x))}catch{process.exit(3)}if(r.state!=="ok"||c.state==="unreadable"||(r.open_run??r.last_ended??{}).id!==process.argv[1])process.exit(3);if(r.open_run){if(c.gate&&c.run===r.open_run.id&&!r.open_run.open_pass)process.stdout.write("stopped "+r.open_run.id+" at gate "+c.gate.id);else process.exit(3)}else if(r.last_ended)process.stdout.write(r.last_ended.state==="complete"?"complete "+r.last_ended.id+" finalized":"stopped "+r.last_ended.id+" incomplete");else process.exit(3)' "$REFINE_RUN_ID")" \
  || { echo "✗ The refine run is still open with no gate (settle its pass and judge it first), none was recorded, REFINE_RUN_ID is not the latest run, or the record cannot be read; run the position block. Nothing was written." >&2; exit 1; }
# One note per stop, and one for the run's end, whatever reruns.
NOTE_HEAD="### Refine run ${ENDED#* }"
{ printf '%s\n\n' "$NOTE_HEAD"; cat "$TEXT_DIR/note.md"; } > "$TEXT_DIR/run-note.txt" || exit 1
# The known limits the run leaves, as the commit will list them.
if ! node "<plugin-root>/scripts/state.mjs" code-limits --workflow-path "$ACTIVE" --format note >> "$TEXT_DIR/run-note.txt"; then
  printf '\nThe code limits record cannot be read.\n' >> "$TEXT_DIR/run-note.txt" || exit 1
fi
NEXT_ACTION_FILE="$TEXT_DIR/next-action.txt"
DETAIL_SHA=''
case "$ENDED" in
  complete*)
    # ADR-0073 Decision 5, item 2 — the limits reach the commit's body, so a
    # run that left any goes to the commit.
    LIMITS_JSON="$(node "<plugin-root>/scripts/state.mjs" code-limits --workflow-path "$ACTIVE" --format json)" && LIMITS_RC=0 || LIMITS_RC=$?
    if [ "$LIMITS_RC" -ne 0 ] || ! printf '%s' "$LIMITS_JSON" | node -e 'let l;try{l=JSON.parse(require("fs").readFileSync(0,"utf8")).entries}catch{process.exit(1)}process.exit(Array.isArray(l)&&l.length===0?0:1)'; then
      NEXT_STEP_KIND=commit
      NEXT_STEP_VERB=''
      NEXT_ACTION_FILE="$TEXT_DIR/commit-action.txt"
      printf 'Commit the change; the commit lists the known limits\n' > "$NEXT_ACTION_FILE" || exit 1
      echo "Known limits are listed, or their record cannot be read: the next step is the commit command." >&2
    fi
    # ADR-0074 Decision 5, item 2 — the next step's arguments, checked before
    # the first write; the digest binds the file the last write reads.
    if [ "$NEXT_STEP_KIND" != commit ] && [ -f "$TEXT_DIR/next-step.json" ]; then
      set -- --next-step-kind "$NEXT_STEP_KIND"
      [ -z "$NEXT_STEP_VERB" ] || set -- "$@" --next-step-verb "$NEXT_STEP_VERB"
      DETAIL_SHA="$(node "<plugin-root>/scripts/state.mjs" next-step-detail-check "$@" \
        --next-step-confidence "$CONFIDENCE" --next-step-detail-file "$TEXT_DIR/next-step.json")" \
        || { echo "✗ The last write would refuse next-step.json in TEXT_DIR ($TEXT_DIR), for the reason above; nothing was written." >&2; exit 1; }
    fi
    ;;
esac
set --
grep -qxF "$NOTE_HEAD" "$ACTIVE" || set -- --phase-label 'Refine finalize' --phase-note-file "$TEXT_DIR/run-note.txt"
case "$ENDED" in
  complete*)
    # The verb again: a workflow another verb took over in between would be
    # closed past the limits its commit has to list.
    node "<plugin-root>/scripts/state.mjs" append \
      --workflow-path "$ACTIVE" --host "$HOST" --verb refine \
      --clear-terminal-marker true --event updated "$@" || exit $?
    set -- --next-step-kind "$NEXT_STEP_KIND"
    [ -z "$NEXT_STEP_VERB" ] || set -- "$@" --next-step-verb "$NEXT_STEP_VERB"
    [ -z "$DETAIL_SHA" ] || set -- "$@" --next-step-detail-file "$TEXT_DIR/next-step.json" --next-step-detail-sha256 "$DETAIL_SHA"
    # ARCHIVE TIMING — the terminal write: on Claude the Stop hook, which
    # fires at EVERY turn end, evaluates the archive gates at the end of THIS
    # turn; `--terminal-marker false` clears the marker only before that Stop.
    # On Codex the hook runs only once the plugin hooks are trusted (`/hooks`).
    node "<plugin-root>/scripts/state.mjs" finish-verb \
      --workflow-path "$ACTIVE" --host "$HOST" \
      --operation-dir "$OP_DIR" \
      --next-action-file "$NEXT_ACTION_FILE" \
      --next-step-confidence "$CONFIDENCE" "$@" || exit $?
    ;;
  *)
    # The owner's step, or the route, stays the one the record holds.
    node "<plugin-root>/scripts/state.mjs" append \
      --workflow-path "$ACTIVE" --host "$HOST" --event updated "$@" || exit $?
    if [ -n "$OP_DIR" ]; then
      node "<plugin-root>/scripts/state.mjs" operation \
        --workflow-path "$ACTIVE" --host "$HOST" \
        --operation-dir "$OP_DIR" --close-operation true || exit $?
    fi
    ;;
esac
for RELEASE_PATH in "$TEXT_DIR" "$OP_DIR"; do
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

## Finalize in a lifecycle

In a lifecycle this block takes the place of § Finalize, on both hosts: the
refine phase makes no terminal write and no footer, since the lifecycle makes
its one terminal write at its end. It records the run's note, as § Finalize
does, and nothing else. Make a new directory (§ A text directory;
`tmpdir-make --kind text`) and with your file-writing tool write there
`note.md`: what this refine phase did and its verification. The block adds the
run's heading to it (`run-note.txt`) and records that once. It refuses,
with nothing written, while the run is open with no gate.

Then the lifecycle goes on from the record. A run that completed goes on to the
lifecycle's next phase (its commit, or its terminal step, where the run's
completion is its convergence). A gate pauses the lifecycle at the owner's
decision (§ Owner decision); a run routed at the cap gate goes on at the phase
the route moved the workflow to, and a hold waits for the owner to leave it.

```bash
TEXT_DIR='<directory holding note.md>'
REFINE_RUN_ID='<the refine run id, rr-…>'
HOST='<claude or codex, the host you run on>'
case "$HOST" in
  claude|codex) ;;
  *) echo "✗ HOST is not claude or codex, the host you run on; nothing was written." >&2; exit 1 ;;
esac
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is not filled in; nothing was written." >&2; exit 1 ;;
esac
case "$REFINE_RUN_ID" in
  ''|*[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-]*) echo "✗ REFINE_RUN_ID is not filled in with one word of letters, digits, '.', '_', ':' and '-'; nothing was written." >&2; exit 1 ;;
esac
node -e 'let t;try{t=new TextDecoder("utf-8",{fatal:true}).decode(require("fs").readFileSync(process.argv[1]))}catch{process.exit(1)}process.exit(t.includes("\0")||t.trim()===""?1:0)' "$TEXT_DIR/note.md" || { echo "✗ note.md in TEXT_DIR ($TEXT_DIR) is missing, blank or not UTF-8 text; nothing was written." >&2; exit 1; }
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active workflow on this branch; nothing was written." >&2; exit 1; }
# A standalone refine finalizes with § Finalize, which makes its terminal write.
WORKFLOW_JSON="$(node "<plugin-root>/scripts/state.mjs" read --workflow-path "$ACTIVE")" || exit $?
printf '%s' "$WORKFLOW_JSON" | node -e 'let w;try{w=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}process.exit((w.frontmatter??w).workflow_type==="start"?0:1)' \
  || { echo "✗ This workflow is no lifecycle's, or cannot be read: finalize a standalone refine with § Finalize. Nothing was written." >&2; exit 1; }
RUNS_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-run-status --workflow-path "$ACTIVE")" || exit $?
CAP_JSON="$(node "<plugin-root>/scripts/state.mjs" refine-cap-status --workflow-path "$ACTIVE")" || exit $?
# "complete <run> finalized", "stopped <run> at gate <id>" or "stopped <run>
# incomplete" (routed, or held), which the note's heading carries; exit 3: a run open with no gate, no run, or a record that cannot be read.
ENDED="$({ printf '%s\0' "$RUNS_JSON"; printf '%s' "$CAP_JSON"; } | node -e 'let r,c;try{[r,c]=require("fs").readFileSync(0,"utf8").split("\0").map((x)=>JSON.parse(x))}catch{process.exit(3)}if(r.state!=="ok"||c.state==="unreadable"||(r.open_run??r.last_ended??{}).id!==process.argv[1])process.exit(3);if(r.open_run){if(c.gate&&c.run===r.open_run.id&&!r.open_run.open_pass)process.stdout.write("stopped "+r.open_run.id+" at gate "+c.gate.id);else process.exit(3)}else if(r.last_ended)process.stdout.write(r.last_ended.state==="complete"?"complete "+r.last_ended.id+" finalized":"stopped "+r.last_ended.id+" incomplete");else process.exit(3)' "$REFINE_RUN_ID")" \
  || { echo "✗ The refine run is still open with no gate (settle its pass and judge it first), none was recorded, REFINE_RUN_ID is not the latest run, or the record cannot be read; run the position block. Nothing was written." >&2; exit 1; }
# One note per stop, and one for the run's end, whatever reruns.
NOTE_HEAD="### Refine run ${ENDED#* }"
if ! grep -qxF "$NOTE_HEAD" "$ACTIVE"; then
  { printf '%s\n\n' "$NOTE_HEAD"; cat "$TEXT_DIR/note.md"; } > "$TEXT_DIR/run-note.txt" || exit 1
  # The known limits the run leaves, as the commit will list them.
  if ! node "<plugin-root>/scripts/state.mjs" code-limits --workflow-path "$ACTIVE" --format note >> "$TEXT_DIR/run-note.txt"; then
    printf '\nThe code limits record cannot be read.\n' >> "$TEXT_DIR/run-note.txt" || exit 1
  fi
  node "<plugin-root>/scripts/state.mjs" append \
    --workflow-path "$ACTIVE" --host "$HOST" --event updated \
    --phase-label 'Refine finalize' --phase-note-file "$TEXT_DIR/run-note.txt" || exit $?
fi
printf 'ENDED=%s\n' "$ENDED"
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
<!-- pipeline:end bounded-refine -->
