---
name: critique
description: "Evaluates an existing business artifact — a venture plan, a brief, a lean canvas, a strategy — against market evidence, unit-economics, the regulatory/safety gates, competition, and failure modes. The founder persona's critique verb (per ADR-0010 §2, ADR-0036 SD6). Use to review a plan before committing, pressure-test a strategy, or run an adversarial pre-mortem. Trigger phrases include 'review this plan', 'check my business plan', 'pressure-test this', 'what's wrong with this strategy', 'pre-mortem', 'red-team this venture', 'poke holes in this', 'is this plan sound', 'critique the canvas', '사업계획 검토', '플랜 리뷰', '약점 짚어줘', '이 전략 괜찮아', '구멍 찾아줘', '레드팀', '사전부검'."
---

# Critique (founder persona)

The founder plugin's critique verb (per ADR-0010 §2, ADR-0036 SD6).
Evaluate an existing **business artifact** (a venture plan, a brief, a
lean / business-model canvas, a go-to-market or pricing strategy) from
multiple independent business perspectives to catch what
single-perspective review misses — the inflated market, the
unit-economics hole, the unmitigated regulatory gate, the incumbent
response the plan assumed away.

| Profile | What it does |
|---------|--------------|
| (default) | Multi-perspective review of a specific business artifact (the plan / brief / canvas under review) |
| `red-team` | Adversarial **pre-mortem** of an entire venture or strategy, with a Risk-class sub-focus (market / unit-economics / competitive / regulatory / execution / full) |

A verb-level sugar alias `/founder:premortem` MAY be published per
ADR-0010 §3 verb-level alias policy, expanding to
`/founder:critique --profile=red-team`. The canonical command is
`/founder:critique`.

The profile is set via `--profile=<name>` on `/founder:critique`, or
inferred from intent when auto-activated. A missing profile means the
default (review the artifact on hand). An unknown profile falls back to
default with a one-line warning. The `red-team` sub-focus is read from
the Risk-class taxonomy per `../_shared/references/ensemble-protocol.md`
§Adversarial-scan focus text.

**Core principle**: validity is the orchestrator's judgment. When
synthesizing findings (in both modes), judge each finding's validity
yourself — do not ask the user "is this an issue?". Drop invalid ones;
surface valid ones by severity. A finding that an axis is weak needs a
market or logical basis, the same standard the artifact itself is held
to. When a remediation involves 2+ viable directions, route through
`/founder:decide`; founder does **not** fix here — `/founder:refine`
applies the changes.

**Gate severity rule**: an unmitigated **veto gate** (규제노출
Regulatory-Exposure, 안전리스크 Safety/Harm-Risk — the `gate: true` axes in
`../decide/references/decision-axes.yml`) is CRITICAL by definition, not
a tradeoff to fold into "execution concerns". This mirrors the decide
verb's veto rule.

---

## When auto-activated (without command)

Lightweight in-context review — no peer ensemble dispatch. The
orchestrator evaluates each selected business perspective directly in
context.

### Step 1: Identify what to review

Identify the artifact in scope. For the default profile, that is the
business artifact on hand — the venture plan from `/founder:compose`, a
brief from `/founder:investigate`, a canvas, or a strategy the user
supplies. If nothing is on hand, ask the user what to review.

For `red-team` profile, the scope is the whole venture / strategy; select
the Risk-class sub-focus (market / unit-economics / competitive /
regulatory / execution / full).

### Step 2: Determine review perspectives

Select perspectives based on the artifact's risk profile. Default
candidates align with founder's decision axes + Risk-class taxonomy:

- **시장성 Market-Attractiveness** — is the market real, reachable, sized honestly?
- **단위경제 Unit-Economics** — do the numbers reconcile? CAC vs value captured, contribution-margin path?
- **지불의사 Willingness-to-Pay** — is there behavioral demand evidence, not just stated interest?
- **경쟁강도 Competitive-Intensity** — is the wedge defensible, or a race to the bottom?
- **규제노출 Regulatory-Exposure** (gate) — does it clear licensing/compliance for the jurisdiction(s)?
- **안전리스크 Safety/Harm-Risk** (gate) — are safety / liability / privacy / harm exposures acceptable and mitigable?
- **Execution** — are the team, dependencies, and go-to-market assumptions realistic?
- **Evidence quality** — which load-bearing claims are presented as facts without support?

Add specialist depth only where the artifact's risk warrants it. A quick
viability sanity-check does not need all eight; a `build`-stage plan must
include unit-economics + the gates.

### Step 3: Synthesize

Follow the Presentation Mode Protocol
(`../_shared/references/presentation-protocol.md`) before presenting.

1. Merge findings from all perspectives.
2. Remove duplicates.
3. Sort by severity (CRITICAL > MAJOR > MINOR > SUGGESTION). An
   unmitigated veto gate is CRITICAL.
4. Present the consolidated review.

### Output format

```
## Review Summary
[1-2 sentence overall assessment — is this plan sound enough to commit?]

## Gate verdict
규제노출 [PASS/CONDITIONAL/FAIL] · 안전리스크 [PASS/CONDITIONAL/FAIL]
[if any FAIL/CONDITIONAL: the blocker and what would clear it]

## Critical Issues
- [section/claim] [perspective] — [description + the failure scenario]

## Major Issues
- [section/claim] [perspective] — [description]

## Suggestions
- [section/claim] [perspective] — [description]

## Looks Strong
- [what holds up under scrutiny]
```

Do NOT fix issues in this skill — critique produces findings. The
concrete next step is the Active Next-Action Proposal at completion (see
§ Completion below), not a fixed handoff.

---

## When invoked by command (`/founder:critique` Claude command or `$founder:critique` Codex skill mention)

Full review with Business Task Profile + peer ensemble parallel analysis
+ state-write.

<!-- pipeline:begin critique-gate -->
**On Codex, before the first step (ADR-0074 Decision 4; docket C199
item 3).** `$founder:critique` has no command file whose Phase 0 checks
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
<!-- pipeline:end critique-gate -->

### Step 1: Business Task Profile

Build the Business Task Profile per
`../_shared/references/orchestration.md` Step 1 — Persona=founder, the
Market / Segment / Stage / Risk-class / Evidence-confidence fields, and
the verb's Skill-profile (`(default)` / `red-team`).

### Step 2: Collect the artifact context

Collect the artifact under review and the claims it rests on (plan
sections, the brief's findings, the canvas boxes). For `red-team`, gather
the whole venture scope and the load-bearing assumptions. This is the
context the orchestrator reviews directly and (genericized) embeds in the
peer prompt.

### Step 3: Privacy gate (before any external call)

<!-- pipeline:begin critique-privacy-gate -->
PRIVACY GATE: proprietary venture concepts, interview/customer data, and unpublished business material
pass an explicit privacy gate before BOTH web search AND peer-host dispatch.
Genericize the artifact before the peer prompt; the pre-genericization value MUST never leave the local host.
See `../investigate/references/business-brief-spec.md` § Privacy Gate.
<!-- pipeline:end critique-privacy-gate -->

<!-- pipeline:begin critique-privacy-no-image -->
No dispatch passes `--image`: the companion peer path has no image channel, so
an image never reaches the peer as bytes.
<!-- pipeline:end critique-privacy-no-image -->

### Step 4: Peer ensemble parallel analysis

The prompt, and each local reviewer's, carries the deliverable's Known
limits list, read with `known-limits-list` after the review scope and before
any reviewer, local or peer, is launched: §
Known limits in review prompts of `../_shared/references/ensemble-protocol.md`
says how to build it, the `REOPEN` line a reviewer returns, and how the
synthesis records a reopening (ADR-0073 Decision 5, item 6). Invoked
without its command, the skill closes no ledger and writes no note: present
each upheld reopening in the result instead.

Launch the peer ensemble per `../_shared/references/ensemble-protocol.md`:

- Default profile → **Review** ensemble point type (peer `task` with the
  Review prompt template per `../_shared/references/ensemble-protocol.md`
  §Review).
- `red-team` profile → **Adversarial-scan** ensemble point type (peer
  `task` with the Adversarial-scan prompt template + the Risk-class
  sub-focus text per `../_shared/references/ensemble-protocol.md`
  §Adversarial-scan).

The peer call is automatic (always-max policy); skills do not pass
`--model` / `--effort`.

### Step 5: Synthesize

1. Collect the peer ensemble result.
2. Deduplicate findings across all sources by section/claim.
3. Unify severity ratings (take the higher on a duplicate). An
   unmitigated veto gate is CRITICAL.
4. Label sources per `../_shared/references/ensemble-protocol.md` §Base
   Synthesis Categories — `[Local]` / `[Peer]` / `[Both]` in the workflow
   phase notes; the saved review report strips them.
5. A CONFLICT the synthesis leaves (verdict `conflict`) is the owner's:
   `/founder:critique` ends with the `peer-conflict` owner gate, with a
   bounded consensus round proposed first (ADR-0067 Decision 8;
   `../_shared/references/entry-routing-contract.md` § Owner gates).

### Step 6: Present

Follow the Presentation Mode Protocol
(`../_shared/references/presentation-protocol.md`) before presenting.

Use the same output shape as auto-activated mode. Do NOT fix issues —
critique produces findings; the next action is the Active Next-Action
Proposal at completion.

### State write (when invoked from a workflow command)

When `/founder:critique` runs as a sub-step of a founder workflow
command, the invoking command writes the findings to its workflow file.
This skill itself does not write workflow state. When invoked standalone,
no workflow file write occurs.

<!-- pipeline:begin critique-review-settle -->
**On Codex, the skill settles its review (C163 A1a).** Besides the
workflow writes the state-write note above names, on Codex this skill also
settles its review in the workflow. A review leaves one outcome per attempt in the
workflow (ADR-0023, implementation note of 2026-11-05), and it is the settle
that records it. On Claude,
`/founder:critique`'s finalize settles the attempt, and inside
`/founder:start` or `$founder:start` the lifecycle settles each phase:
skip this step there. On Codex, `$founder:critique` has no command file to
run that finalize (ADR-0013), so when `state.mjs find-active` names an active
founder workflow on this branch, this skill settles the attempt itself,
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
`--kind ensemble --workflow-path <the active workflow> --phase critique
--ensemble-type <type> --host codex --run-id <id>`, the id printed by
`peer-runner.mjs new-run-id --prefix <type>`, and the type `review`, or `adversarial-scan` where this skill's profile picks the Adversarial-scan point type.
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
  `agreed`, `concerns` or `conflict`,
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
ENSEMBLE_TYPE='review'
# Why no run launched (peer-unavailable, local-only, privacy-gate or
# owner-skip); empty when a run launched.
NO_RUN_REASON=''
case "$ENSEMBLE_TYPE" in
  'review'|'adversarial-scan') ;;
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
    --workflow-path "$ACTIVE" --host codex --phase 'critique' --run-id "$RUN_ID" \
    --verdict "$VERDICT" --summary-file "$TEXT_DIR/summary.txt" || exit $?
else
  node "<plugin-root>/scripts/peer-runner.mjs" settle --repo-root "$REPO_ROOT" \
    --workflow-path "$ACTIVE" --host codex --phase 'critique' --run-id '' \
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
<!-- pipeline:end critique-review-settle -->

---

## Completion — Active Next-Action Proposal

At the end of a successful critique (both paths), emit an **Active
Next-Action Proposal** instead of a fixed next verb — derived from these
findings, not a fixed table:

```
- selected_next:         <verb | commit | done | owner decision>
- rejected_alternatives: <1-2 alternatives, each + one-line why-not>
- rationale:             <why best — 본질/근본 (essence/foundation) + the gate verdict>
- evidence_pointers:     <finding sections / artifact path — pointers only>
- confidence:            <HIGH | MEDIUM | LOW>
- next_command:          <exact next step: /founder:<verb> … or $founder:<verb> for a verb; the owner's save and commit for commit; none for done; the owner's decision otherwise>
- session:               <same | new | either> — <one-line reason, as state.mjs session-advice prints it (entry-routing-contract.md § Session advice)>
                         new session: <the command a new session types to take the step, or "none: <why>">
```

Typical `selected_next` candidates for critique: `/founder:refine` to
address selected findings (typically CRITICAL + MAJOR; the user picks
which MINOR / SUGGESTION to include) — or `/founder:decide` when a
finding opens a genuine fork (two remediation directions, or a reframe vs
persevere call), or `/founder:investigate` when a finding rests on a
load-bearing claim that needs evidence before it can be judged. When the
artifact holds up and only minor polish remains, `selected_next` may be
"the plan is sound — proceed". The routing is a fallback only when
evidence is genuinely neutral — do not end with a hardcoded "next: X".

<!-- pipeline:begin critique-finish -->
Run by `/founder:critique`, the command's last write, `state.mjs
finish-verb`, records this proposal's closed-enum form — `next_step_kind`,
`next_step_verb` and `next_step_confidence` (ADR-0063 D6;
`../_shared/references/entry-routing-contract.md` § Active Next-Action
Proposal); the fields are host-shared. Unless it ends with an owner gate, that
write is terminal. Inside `/founder:start` no phase makes a verb's
terminal write: the lifecycle makes its one terminal write at its end. A
standalone skill invocation writes no workflow state and emits no footer.
The owner gates, and the step that resolves each:
`../_shared/references/entry-routing-contract.md` § Owner gates.

The runtime completion footer is **code-emitted** on that terminal write
(ADR-0039): its completion state is
`publish-needed` when only the owner's save and commit remain, since
founder runs no commit itself.
The write fires the session-handoff sidecar, which renders the runtime
`footer.mjs`, the ADR-0031 continue-vs-fresh session handoff included, on that
command's stderr. Do not hand-compose a second footer or hand-pass the
projection; surface the emitted one. On a detached HEAD the branch-based
preflight reports "no active branch context" and never recommends a fresh
session (ADR-0018 §sub-2); the path-targeted terminal sidecar renders the
footer as on a branch, its continue-vs-fresh advice included.
`$founder:critique` on Codex surfaces the footer as
`/founder:critique` does. Wiring:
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
<!-- pipeline:end critique-finish -->

---

## Multi-axis lens at a 2+-branch point (ADR-0029 §2)

When critique reaches a **genuine 2+-branch decision point** — two viable
remediation directions, or two severity reads of the same finding, or a
non-neutral `selected_next` with 2+ candidates in the proposal above —
surface a **compact multi-axis lens** comparing the branches across the
decisive business axes (시장성 / 단위경제) + the veto gates, instead of a flat
list, reading `../decide/references/decision-axes.yml` (the
`scripts/decide-registry.mjs resolve --size=minor` compact 4-axis set; the
registry file is readable even when the resolver CLI is not). Bounded:
only at a genuine 2+-branch point, never the full matrix for a trivial
reversible step. A weightier fork should route to `/founder:decide`.

---

## Anti-patterns (do not produce)

- **Asking the user "is this an issue?"** Validity is the orchestrator's
  judgment. Drop invalid findings; surface valid ones by severity.
- **Folding a failed gate into "execution concerns"**. An unmitigated
  규제노출 / 안전리스크 exposure is CRITICAL — surface it as a veto-grade
  finding, never soften it to keep a market-attractive plan looking sound.
- **Single-perspective review** when the artifact's risk profile warrants
  more (e.g., reviewing a regulated-domain plan without the regulatory +
  safety gates).
- **Fixing in the same skill**. Critique produces findings;
  `/founder:refine` applies the changes.
- **Severity inflation**. CRITICAL is reserved for fatal flaws and
  unmitigated gates; SUGGESTION is for polish that does not gate the
  decision.
- **Findings without basis**. "The market is too small" with no source is
  as weak as the claim it critiques — cite a market reality or mark it
  INFERENCE:.
- **Leaking proprietary material** to the peer or to web search.
  Genericize the artifact before any external call.
- **Professional-advice claims**. founder does not produce legal,
  financial, tax, or clinical advice (ADR-0036 Non-Goal 6); flag
  regulated-domain findings as needing a qualified professional.
