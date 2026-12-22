# ADR-0074: Interactive continuation to done, and a session recommendation on every proposed next command

## Status

Accepted (2026-12-06), by the owner. Decision 4, items 5 and 6, and every clause of Decisions 2 and 5
that reads a review binding depend on ADR-0069 Decision 3, which is
Proposed: they stay Proposed until it is accepted (ADR-0070 Decision 2,
item 4); before then neither the landing of Decision 5 nor a Phase 7
commit without the owner's confirmation is enabled (Decision 7, item 3).

## Context

On 2026-12-06, during S2-run-state of macro `9428ee` (ADR-0073, PR #1126),
the owner raised two requirements, recorded in the open-items docket as C201
and C202 (the owner's words, translated):

- **C201.** "When the proposals chain to done, it is right to just do it
  without asking; agentic-plugins needs to do that."
- **C202.** "I keep asking whether to run the proposed next command in this
  session or a new one. If a new session is fine, slightly better, or
  harmless, say so clearly. Without that, I keep worrying about the context
  and asking."

**What an interactive verb does today.** Every verb ends with the Active
Next-Action Proposal of ADR-0029 §1: six fields (`selected_next`,
`rejected_alternatives`, `rationale`, `evidence_pointers`, `confidence`,
`next_command`), of which `selected_next` and `confidence` persist as the
closed-enum keys `next_step_kind`, `next_step_verb` and
`next_step_confidence` (ADR-0063 D6). Then the verb stops, and the owner
types the next command: `/engineer:critique`, `/engineer:refine`,
`/engineer:commit`. After Phase 7 the recorded next action is the landing,
"Open and merge the pull request, then run `/orchestrator:done`" for a macro
subtask and `archive` otherwise
(`plugins/engineer/scripts/phase7-commit.mjs:2210-2221`).
`/engineer:start` already runs its phases in place without a command between
them; it pauses at its Phase 1 direction and Phase 3 plan approvals and ends
at Phase 7.

**What autopilot does.** Under an autopilot run (ADR-0063) the driver
continues on `HIGH`, and ADR-0072 Decision 1 lets two evidence-settled
`MEDIUM` steps through. A worker never pushes, opens a pull request or
merges (`plugins/engineer/core/skills/_shared/references/autopilot-mode.md`
§ What a step never does under autopilot). ADR-0072's critique cap
(Decision 2) applies under autopilot only: its Consequences say interactive
use is unaffected, and the round count and the cap check do nothing outside
a run (`countCritiqueRound`, `assertCritiqueCap` in
`persona-pipeline/files/scripts/state.mjs`).

**What landing is today.** ADR-0062 records a macro subtask complete only
once its pull request has merged, and keeps the merge the owner's. Its
amendment of 2026-11-11 added an owner-invoked helper,
`plugins/orchestrator/scripts/land-prepare.mjs`, that takes a committed
macro subtask to the point of merging: it requires the engineer workflow
archived `commit-complete`, checks that each commit names the workflow and
touches at most one release-please package, rebases by compare-and-swap,
records the committed review comparison for the new head, pushes with a
lease to the URL the fetch reads, opens or reuses the pull request with the
known limits in its body, waits for the required workflows on exactly that
head, rechecks every head, and prints merge commands bound to the head
(`--match-head-commit`): always the rebase form, and the squash form too
for a single commit whose title and body pass the release text rules. It
exits 0 when ready, 1 on a refusal, 2 on a usage error, 3 when the landing
is not ready yet, 4 when CI failed. It requires a committed comparison to be
recorded, not that it reads `same`
(`plugins/orchestrator/scripts/lib/land-prepare-plan.mjs`, `nextStage`). It
refuses under an autopilot run and never merges. A deliverable outside a
macro has no such helper.

**What the session handoff says.** The runtime completion footer (ADR-0031,
code-emitted at terminal writes) prints `recommended_session` with two
values, `current_or_resumed` and `fresh_or_resumed`
(`plugins/runtime/scripts/context.mjs`, `evaluateSessionHandoff`, which
`buildHandoffGuidance` combines with a stored handoff's freshness). It
decides from a context risk the caller supplies and the archive gate; the
sidecar never supplies the risk, so the footer reads it as `yellow` and
recommends a fresh session only when the workflow is ready to archive. The
proposal carries no session field, and a stop that writes nothing terminal
(an owner gate) prints no footer. `current_or_resumed` reads as "here, or
resumed", which does not say whether a new session is safe; it nearly
always is, since workflow state lives in files (the workflow file and its
phase notes, the peer-run ledger, the review record) and `/engineer:resume`
or the verb itself re-enters it.

**The review-binding evidence.** ADR-0069 binds each review to the change it
saw. Phase 7's plan reports `review_binding`; execute refuses a change that
differs (exit 10, `review-binding-mismatch`) unless the owner accepts it
with `state.mjs review-binding-accept`
(`plugins/engineer/scripts/phase7-commit.mjs:3197-3202`; ADR-0069
Decision 3, Proposed). Exit 10 is not specific to a `different` comparison:
a repository the environment selects that is not the checkout refuses with
it too (`reviewAdmission`), and under an autopilot run so does a review
outcome hold. In S2 (workflow `compose-20261205T152402Z-22becd`), after a
refine-verify, the author fixed two more findings at further sites without
another verification, among them the Codex settle region's summary check.
The workflow's critique note records that round 3 ran "since the fixes
after the second refine-verify left the commit's review binding
`different`". That round found two MAJORs: C3-F2, in the class of the
post-verification fix (the non-blank summary check covered only the no-run
branches), and C3-F1, in code the earlier verification had passed (a
launched `unavailable` settle counted a `peer_invocation_error`, which can
follow partial output). The docket asked this ADR to decide how
continuation treats the case: re-run the verifier, widen the binding to
"same-class" fixes, or ask the owner. The record shows that the re-review
the binding forced found defects, one of them in a same-class fix.

**The owner's answers on 2026-12-06**, to the direction this ADR takes:
continuation that writes outside the machine (push, pull request, merge)
must still ask "in someone else's repository, or one unrelated to me"; and,
asked the same day whether `/engineer:start`'s direction and plan approvals
should pass under continuation, the owner chose to keep the direction
approval and let the plan approval pass (Decision 3, item 2).

## Decision

### 1. A switch, and a grant for remote writes

A setting, `interactive_continue`, takes one of three levels:

| level | what continues without asking |
|---|---|
| `off` | nothing: each verb proposes and stops, as today |
| `local` | the next verb, the local commit (Phase 7, `/engineer:commit`), the close and the archive; no remote write |
| `land` | everything `local` does, then the landing of Decision 5, item 4 |

1. **`local` makes no remote write**: no push, no pull request or issue
   created or edited, no merge, no release. Everything a step does in an
   interactive run today stays as it is: its network reads (the review
   comparison's fetch into a remote-tracking ref), its peer dispatches, its
   privacy gates (founder's and designer's web research), the host's own
   permission prompts and git's commit hooks. A commit is undone locally;
   a peer dispatch or a web search is not undone, and was already part of
   the step the verb proposed.
2. **The shipped default is `local`.** Each step it takes was proposed at
   `HIGH` by the verb before it, and none writes to a remote.
3. **This key has its own precedence.** The runtime's config layering puts
   a repository's `.agentic-plugins/config.toml` over the user-global
   `~/.agentic-plugins/config.toml` (`loadEffectiveConfig`,
   `plugins/runtime/scripts/lib/runtime-config.mjs`). For
   `interactive_continue` the user-global layer is the authority: a
   repository's own file may lower the level, never raise it, since a cloned
   repository could ship one. A user-global path that resolves to the
   repository's file is refused.
4. **`land` is granted per repository.** The user-global config lists the
   GitHub repositories (host, owner, name) in which `land` takes effect;
   listing one is the owner's statement that it is theirs or related to
   them. Elsewhere `land` acts as `local`, and the chain stops before the
   first remote write, also for a branch already pushed or a pull request
   already open, with the landing as its proposal. That stop hands the
   landing to the owner, who runs it as today; there is no one-landing
   grant, so every write the chain itself makes passes item 5.
5. **The grant is checked where the write happens.** Each remote write of
   the chain (each push, each pull request created or edited, the merge)
   re-reads the grant in installed code immediately before it, and binds it
   to the exact host, repository and destination that write uses: the
   effective push URL, the repository `gh` is bound to. A destination that
   does not resolve to exactly one listed repository is not granted, and
   the write does not happen.
6. **Under an autopilot run the setting is inert.** The driver decides
   every step there (ADR-0063 D4), and a worker still never pushes.

### 2. Where the chain stops

The chain moves from one step to the next only when the check of Decision 5
says `continue`. It stops, with the proposal and its session advice
(Decision 6), on any of the following. The named items are the known cases;
the rule is that any condition an existing reader treats as a gate, a hold
or a refusal stops it, and a condition the check cannot read stops it.

1. **The owner's judgment.** Any owner gate set on the workflow: the
   persona gates (`VALID_WORKFLOW_OWNER_GATES` in
   `persona-pipeline/files/scripts/state.mjs`: `scope-routing`,
   `decide-conflict`, `peer-conflict`, `recurring-finding`, `staging-set`,
   `pr-handling`, `critique-cap`, `refine-cap`) and, on a macro, the
   orchestrator's gates of ADR-0063 D4 (`plan-approval`, `plan-conflict`)
   and its `duplicate-workflow` halt; any gate added later.
   `next_step_kind` `owner-decision`. A synthesis verdict of `conflict`,
   for which decide, critique, investigate and orchestrator plan-verify
   still propose ADR-0067 Decision 8's bounded consensus round, and
   compose, frame and refine put the items to the owner as they are.
2. **Confidence below `HIGH`.** ADR-0072 Decision 1's two exceptions rest
   on autopilot evidence (a driver-run verification batch, the commit
   gate's whole-suite pass); interactively neither exists, so `MEDIUM`
   stops.
3. **An unsettled or doubtful state.** A peer run still pending; a CRITICAL
   left open; a refine run that ended incomplete (ADR-0073); a
   `review_hold` (the latest review outcome failed, degraded, unavailable,
   malformed, unknown or a skip that holds, ADR-0028 note of 2026-11-07);
   a `review_binding` that is `not-comparable` or `no-reviews`; a staging
   set the Phase 7 plan asks about (`ask_user`); a commit subject that does
   not fit the plan's `subject_rule`, or a repository with no
   `subject_rule` (the subject is then the owner's); at a verb boundary, a
   missing, stale or unrecognized next step (Decision 5, item 2, says what
   each boundary reads). Interactively Phase 7 execute warns on some of
   these and commits; under continuation they stop, since a warning nobody
   reads is no check.
4. **Landing refusals.** Any refusal or not-ready result of the landing
   (Decision 5, item 4): red CI, CI still pending past the bound, a merge
   conflict, a branch the rebase would move that a worktree has checked
   out, a pull request that is not mergeable, retargeted or of another
   base, a committed comparison that is not `same`, a failed or queued
   merge, a stale dispatch the macro's `done` would refuse.
5. **An ADR's acceptance.** A pull request whose complete diff against its
   base adds, deletes, renames or changes an ADR decision file
   (`docs/adr/NNNN-*.md`) or a status in `docs/adr/README.md` stops before
   its merge: merging it accepts the decision (AGENTS.md § ADR process,
   step 3), and only the owner accepts. A pull request that adds only to
   `docs/adr/history/` does not stop, since an implementation note decides
   nothing (ADR-0070). A diff the check cannot classify stops.
6. **A release.** The chain never merges a release-please pull request (a
   head branch release-please made, or a diff of release versions and
   changelogs only; a pull request the check cannot classify stops) and
   never installs a release: those publish to every consumer.
7. **The bounds of Decision 4**, and a measured context use at or above the
   runtime's threshold (Decision 6, item 2).
8. **The end of the deliverable.** After the merge and `done`, the next
   deliverable (`/orchestrator:next`, a new `/<persona>:start`) is a stop:
   it is new work, and a clean session seam.

### 3. Which confirmations pass

Continuation passes a confirmation only where the step it confirms is
re-checked by a later step; the others stay.

| confirmation | under continuation |
|---|---|
| a verb's end ("Recommended: X. Proceed?", the proposal) | passes on `continue` |
| presentation-mode prompt | passes: the result is presented in batch |
| direction approval: `/engineer:start` Phase 1, a standalone `/engineer:decide` selection | **stays** (item 2) |
| engineer's plan approval: `/engineer:start` Phase 3, a standalone `/engineer:compose --profile=plan` | passes under item 2's conditions; otherwise stays |
| founder's and designer's direction, plan and spec approvals | **stay**: their plan or spec is the deliverable itself, not a plan of work |
| a route change (`scope-routing`, a multi-deliverable prompt) | **stays** |
| compose `code`: confirmation between tasks | passes: the plan was approved, and critique reviews the diff |
| the pick of MINOR and SUGGESTION findings for refine | passes with autopilot's rule: CRITICAL and MAJOR are carried, from a workflow's second critique CRITICAL and frequent-path MAJOR (ADR-0063 § Critique convergence); the rest are listed as known limits |
| refine's choice of findings and its one confirmation per pass inside a lifecycle (ADR-0073 Decision 6) | passes for engineer, where refine-verify reviews the code; **stays** for founder and designer, whose changes are claims the owner owns |
| a standalone `/engineer:refine`'s confirmation of each change | stays: a standalone refine is asked for by hand |
| Phase 7 subject | passes when the plan's `subject_rule` admits the subject written from it (Decision 2, item 3), and only once ADR-0069 Decision 3 is accepted; until then Phase 7 keeps the owner's confirmation (Decision 7, item 3) |
| Phase 7 staging set when the plan asks (`ask_user`) | **stays** |
| `/engineer:commit`'s no-change close | passes when the last verb recorded `done` at `HIGH` and the plan's classifier says `close`; its reason is the last verb's recorded rationale |

1. These pass for runs with continuation on only; the runbooks' text for
   an interactive run without it is unchanged.
2. **The direction is the owner's; the plan of work follows it.**
   *Owner's decision of 2026-12-06.* The direction approval stays a stop:
   it is where the request's intent is set, and a wrong direction found
   after implementation costs the whole chain. At that stop the owner is
   shown the direction with the outline of the plan it leads to (Phase 1
   and a standalone decide gain that outline; today the plan exists only
   from Phase 3), and approves both in one answer. The answer is recorded
   on the workflow as a typed direction approval, bound to the decide
   result it approves (new persisted state; today the approval lives only
   in the conversation). Engineer's plan approval then passes without
   another question when all of these hold, and stops otherwise:
   - a direction approval is recorded on the workflow (a standalone
     `/engineer:compose --profile=plan` with none keeps its approval);
   - the latest `plan-verify` attempt in the workflow's review record, made
     after that approval, reads `passed` or `concerns`;
   - the compose verb recorded that the plan stays within the approved
     direction: no finding the plan took in changes the direction, and the
     plan neither adds nor drops a deliverable (the multi-deliverable
     prompt stays a stop). This is the verb's own judgment; what a script
     checks is its record, a typed "within direction" mark at `HIGH`, which
     the verb withholds, recording `MEDIUM` or an owner decision instead,
     when the judgment does not hold.

   The outline and the two records are written whether continuation is on
   or not, an exception to item 1: without continuation they change no
   stop, and with them a workflow switched to continuation midway still
   has what its plan approval reads.

   The direction approval is the record `direction_approval`: its id, when
   it was approved, the decide result it approves (the decide workflow, its
   synthesis run when one ran, and the digest of the decide note), the
   digest of what the owner was shown, and the direction in one line. The
   mark is `compose_within_direction`: when it was recorded, its confidence
   (`HIGH` or `MEDIUM`; an owner decision is a next step, not a mark), the
   approval it was judged against, the digest of the plan, and the
   plan-verify attempt it read, if any. A mark counts only against the
   approval it names. *Amended 2026-12-07 (the two records): [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-07--the-continuation-records-r1-readers).*

   Passing both approvals on `HIGH`, as autopilot's ceremony table does
   (`autopilot-mode.md` § Ceremony gates auto-pass), was rejected: autopilot
   proceeds against a macro plan the owner already approved, bound to its
   hash (ADR-0063 D4, `plan-unapproved`), which an interactive start does
   not have. Keeping both was rejected as a second question about a plan
   the plan-verify peer already checks. This ADR's own lifecycle (workflow
   `investigate-20261206T093959Z-a40f2f`) ran close to this way, by the
   conversation rather than any record: the owner approved the direction
   and the plan outline in one answer, and the plan-verify round's findings
   (among them the grant's move to the user-global layer) were taken into
   the plan without another approval.

### 4. Bounds that end the chain

1. **Critique** is capped at 3 counted rounds per workflow under
   continuation: every critique the workflow settles with a counting
   outcome (passed, concerns or conflict) counts once, whether a
   standalone `/engineer:critique` or a lifecycle's review phase ran it,
   from the round in which continuation was first on, with ADR-0072
   Decision 2's rule at the cap: open MAJORs of no protected kind become
   known limits listed in the commit and the pull request; a CRITICAL, a
   recurring, peer-contested or veto finding sets `critique-cap`. This
   needs an interactive round count and its cap writer (new persisted
   state), which slice B1 builds beside the autopilot ones. The count is the record
   `critique_rounds_interactive`: when continuation was first on, the cap,
   and each counted attempt once, by its id. *Amended 2026-12-07 (the count): [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-07--the-continuation-records-r1-readers).*
   *Amended 2026-12-08 (the count and writer built): [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-08--decision-4-item-1-the-count-and-writer-built-b1).*
2. **Refine** keeps ADR-0073's two-pass budget, its reset rules, its
   final-pass grant and its `refine-cap` gate.
3. **The chain as a whole** has a budget of continued steps per workflow,
   with a default the runtime declares. A step claims its slot durably,
   under the workflow's lock and in the same write that checks the
   workflow's revision, before it edits a file or launches a peer; the
   claim names its one live executor (the session and process), and a
   second session finds it held and stops. A resume or a replay of the
   same step reuses its claim rather than taking another, once its
   executor is gone, and first reconciles what the step may already have
   done: a peer run from its ledger, a commit from git, a remote write from
   git and GitHub (the landing helper derives each stage again on every
   run). Reaching the budget stops the chain; the owner's own command,
   typed after the stop, runs that step and opens a new budget. A step
   after which the next step, the tree and the review evidence (a new
   counting attempt, a new comparison) are all what they were before it
   also stops (no progress). Retries and waits inside a step keep their own
   bounds (a peer's timeout, a settle's retry, the landing's CI bound).
   The budget and its claim are the record `continue_claim`: the budget's
   limit, the steps used, and when and by whom it was opened (the default,
   or the owner's command); the claim held, if any, with its id, its
   transition, the revision it was taken at, its executor (host, session,
   process and the process's fingerprint, of a kind a reader knows and with
   that kind's identity fields, or the record reads unreadable) and what the
   step found before
   it (the next step, the tree and the review evidence's digest, which the
   no-progress rule compares); and how the last claim ended (`done`,
   `stopped` or `abandoned`). The workflow's revision is the flat key
   `revision`, a whole number, read as 0 when absent; every write of a
   workflow or macro record moves it on by one, but a snapshot (no change)
   and the archive's mark-only write. On Codex, where no process that
   outlives the step can be verified, no claim is taken and a continued
   step stops before it (an honest limit, principle 5). *Amended 2026-12-07 (the reservation and the revision): [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-07--the-continuation-records-r1-readers).*
   *Amended 2026-12-09 (the claim built): [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-09--decision-4-item-3-the-claim-built-b2).*
4. **CI** gets no automatic fix loop: a red check stops (Decision 2,
   item 4). The proposal names the failing job and, when the failure is in
   the change's own tests, `/engineer:refine` with it.
5. **A changed review binding re-reviews itself, once per change.** When
   Phase 7's plan reports `review_binding` in the state `different`, and no
   other stop applies, the chain does not ask the owner. It runs one
   verification (the transition `verify`) over the change as it now is, a
   refine-verify whose
   subject shows every changed path at the proposed tree, as a pass with
   no batch, then the plan again. It is charged to the workflow's open
   refine run when one is open and has a pass left; otherwise it is a
   verification allowance of one per change, which opens no refine run and
   never restarts ADR-0073's budget (a new budget still needs that ADR's
   reset). Then:
   - **`passed`** and a fresh `same`: Phase 7 proceeds;
   - **`concerns`**: refine, under its budget, as for any finding; the
     commit waits for a fresh verification of the result;
   - a verification that cannot bind (a local-only synthesis, an
     unavailable peer), a second `different` for the same change, or a
     result that needs another pass or another verification when none is
     left: a stop (`refine-cap` when the refine budget is spent). A
     `passed` verification that used the last pass or the allowance is not
     a spent budget: it proceeds by the first branch, as ADR-0073's
     completion predicate (its Decision 1, item 4) allows.
   An exit 10 for any other reason stops. The binding is never widened to
   "same-class" fixes, and the chain never runs `review-binding-accept`,
   which stays the owner's exit.
   The allowance is the record `verify_allowances`: one entry per change
   (its base and tree), reserved before the verification launches and
   marked used with its attempt, so a step interrupted between the two is
   found and reconciled. It holds at most 50 entries within the record's
   size bound, and a full list stops the chain. *Amended 2026-12-07 (the allowance): [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-07--the-continuation-records-r1-readers).*
6. **Refine sweeps before it verifies.** A refine pass searches for the
   other sites of each pattern it fixes (the copies, the mirror direction,
   the sibling readers) before its refine-verify, so the patch the peer
   verifies already holds them; an edit after the last verification is
   verified again (item 5).

### 5. One check, in code, on both hosts

The decision to continue is code, so both hosts, the three personas and the
orchestrator make it the same way; each host's runbook text maps the
result to its own command syntax and background mechanism (AGENTS.md
principle 2).

1. **A read-only check.** Each persona's `state.mjs` (generated from
   `persona-pipeline/`, ADR-0066) and the orchestrator's own `state.mjs`
   gain `continue-check`. It reads the workflow, the review record, the
   setting and its grant, and prints one JSON object: `continue` or `stop`;
   the reason, from a closed set; the transition, from a closed set (for
   example `verb:<verb>`, `phase:<phase>`, `verify`, `commit`, `close`,
   `archive`, `land`, `merge`, `done`, `none`); the next command in the host's syntax;
   the session advice of Decision 6; and the workflow's revision as read.
   Under an autopilot run it prints `stop` with the reason `autopilot`, so
   no runbook continues beside the driver.
2. **It runs at every boundary, before the next step writes**, and each
   kind of boundary has its own input: after a verb's last write, the
   fresh `next_step_*` that write recorded, which must be `HIGH`, with the
   typed arguments the proposed invocation needs (a profile, a decision
   size, a target) recorded beside it, since the closed enum names only the
   verb; a proposal whose invocation needs an argument it did not record
   stops; between
   `/<persona>:start`'s phases, whose writes name a phase, not a
   `next_step`, the lifecycle's own sequence, admitted once the phase's
   last write succeeded, which that write records as `phase_done`, and its
   own approvals (Decision 3) are met; the
   Phase 3 to Phase 4 boundary reads the three records of Decision 3,
   item 2 (the direction approval, the latest `plan-verify` attempt, the
   compose verb's "within direction" mark), and so does the boundary
   after a standalone `/engineer:compose --profile=plan`; after
   Phase 7 and before each landing stage, the commit's result and the
   landing helper's report. A founder or designer lifecycle that ends at
   the owner's publish (no commit surface) stops there: the publish is the
   owner's. The
   next step's first write compares the revision and the publication digest
   the check read, under the workflow's lock, before anything changes, and
   refuses with nothing written when either moved (exit 11 and a JSON
   refusal, the same in every `state.mjs`): a continued verb's Phase 0
   `append`, `awaiting-owner-clear`, the archive (the checked archive of
   item 3 among them), and Phase 7's execute (on its commit and its
   recovery path alike) and close; in the
   orchestrator `subtask-update` and `set-terminal`, and a read-only
   `basis-check` that `next` runs once it has joined the admission,
   before its dispatch mark and its switch. A claim taken in between moves
   the revision only: the step passes the claim's revision with the check's
   digest. The commit's admission also compares, in the same lock, the
   projection of the staging set and the tree a commit of it would leave,
   which Phase 7's plan reports. *Amended 2026-12-10 (the first write and the
   detail built): [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-10--decision-5-item-2-the-first-write-and-the-detail-built-c1).* On
   `stop` the runbook shows the proposal and ends. On `continue` it runs the
   transition: in the same turn for a local step; on Claude, a landing
   stage run as a background task resumes on its notification in the same
   session. This also gives a direct Codex verb skill a gate check at its
   boundary (docket C199, item 3, names the missing one before it).
   The typed arguments are the record `next_step_detail`, written by the
   write that records `next_step_*`: the next step it describes, the
   session advice, when it was written, the arguments (a profile the
   persona declares for the verb; a decision size and a request for decide;
   a request or a target for any verb; none for a next step that is not a
   verb), the rationale when the step is `done` (the close reason of
   item 3), and the digest of the workflow as that write left it. It is
   fresh only while the next step and that digest both match, so any later
   write that changes the workflow, by a writer of any version, makes it
   stale; a snapshot, the fields every write stamps and the continuation
   records themselves (the revision, the claim, the counters, the
   allowances, the approvals) do not count as a change. The check stops on a stale or unreadable one. *Amended 2026-12-07 (the typed arguments): [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-07--the-continuation-records-r1-readers).*
   The arguments are the ones the agent writes for the proposal's
   next_command, `next-step.json`, checked before the step's first write
   and recorded by its last; a write with none records no arguments for a
   verb or `done` (so the check stops), and the default, none, for any
   other kind. A decide whose options fit none of the argument keys records
   none, and stops the check. *Amended 2026-12-10 (the first write and the
   detail built): [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-10--decision-5-item-2-the-first-write-and-the-detail-built-c1).*
   The record `phase_done` is one JSON document: the phase (an id by the
   lifecycle grammar, `phase-<n>-<name>`, never checked against the phases a
   persona declares, so a phase a later release declares still reads), its
   verb, the workflow revision at the phase's first write and the one its
   last write left, its result (exactly one of: the review attempt it
   settled with its outcome; the non-review ensemble run with its verdict
   as the ensemble ledger keeps it, or none; the reason no run launched; a
   refine run closed with no settled pass, with the critique attempt that
   fed it), the publication digest its write left, and when. It reads only
   in its encoder's own text, so a member given twice is never read. Like
   every continuation record it is outside that digest. It is current only while
   the workflow is at that phase and verb, its publication digest is the
   one the record names, and the workflow has reached the record's
   revision. Two writes that undo each other restore that digest, so the
   check, which needs no write since, also accounts for the revisions
   between the record's and now (its own claims); whether the phase may
   lead on, and from which result, is the check's. Its reader ships a
   release before its writer (Decision 7, item 2). Each phase is entered by
   one write that notes in the workflow where the phase's evidence begins,
   and its last write records `phase_done` only when what settled since
   then completes it: the phase's own review with a usable outcome or a
   recorded reason none ran, a refine run that ended complete, for the
   plan's verification the plan-verify that followed the direction, with no
   gate, conflict or run open. An edit of the record or of the workflow
   after it makes it stale, and the check stops. *Amended 2026-12-21 (the
   writer): [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-21--decision-5-item-2-the-start-lifecycle-wired-w1b).*
   *Amended 2026-12-20
   (`phase_done`): [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-20--decision-5-item-2-phase_done-the-start-phases-record-w1b0).*
3. **The close is explicit, with its own transitions.** Under continuation
   a verb's terminal marker does not end the chain, and neither host's Stop
   hook dispatches anything. After Phase 7 the chain archives the workflow
   through the persona's checked archive, the gates the Stop hook
   evaluates, before any landing stage, since the helper requires it. A
   no-change close keeps its own path: it archives itself, and then, for a
   macro subtask, the chain runs `/orchestrator:done <subtask> --no-commit`
   with the close's reason; outside a macro the archive ends the chain. A
   refused archive stops with its recovery command. On Codex, whose hooks run only once trusted, the chain depends
   on neither hook.
4. **The landing extends ADR-0062's helper; it does not replace it.**
   Under `land`, for a macro subtask, the chain runs the helper in a
   continuation mode that re-checks the grant before each push and each
   pull request write (Decision 1, item 5), and refuses to publish (push,
   create or edit the pull request) unless the committed comparison for the
   head and base it publishes reads `same`. The pull request's title and
   body are files the chain writes from the commit (the squash message
   comes from the pull request, AGENTS.md § Release process; ADR-0059 for
   the file transport). On Claude the helper runs as a background task; on
   Codex in the foreground with a bounded `--ci-timeout`. The chain goes
   on to the merge only on exit 0 with a readiness report that carries a
   merge form; exit 0 without one stops. Exit 3 (not ready yet) and 4 (CI
   failed) stop with the helper's rerun as the resume command; exit 1 stops
   with the refusal's own recovery (a branch checked out in a worktree
   names that worktree, to switch away from first); exit 2, a usage error,
   is an adapter defect and stops without a rerun.
   **The merge is a subcommand of the helper**, never a command line the
   agent composes: it re-reads, immediately before merging, the grant, the
   pull request's identity, base, head and mergeability, its complete diff
   (for Decision 2, items 5 and 6), the required checks on the head and a
   `same` comparison, and merges bound to the head (`--match-head-commit`):
   squash when the helper prints the squash form, the rebase form when the
   series has several commits, which keeps each package's commit
   (AGENTS.md § Cross-package commit splitting); a squash form withheld for
   a title or body the text rules refuse stops instead. When the merge
   would be queued (a merge queue, or auto-merge), it stops before
   submitting it, since a queued merge writes later without a check. It
   reports merged, refused or failed. Only a verified merge of the exact
   pull request of the subtask's dispatch, whose landed comparison reads
   `same`, leads to `done`, on this path as on the rerun below; a landing
   `done` would record as not comparable stops for the owner. The forge's
   merge call takes a condition on the head only: the
   base and the diff are read immediately before it, and the window between
   that read and the merge is a known limit.
   `/orchestrator:done` then runs for that macro, subtask and pull request,
   whose landing check records the merge commit (ADR-0062). A rerun after
   an interruption that finds the pull request already merged gets a
   result of its own, never the helper's generic refusal: it leads to
   `done` only for the exact pull request of the subtask's dispatch, with
   the merge verified and a landed comparison of `same`; anything else
   stops. A
   deliverable outside a macro lands once the helper gains a standalone
   mode with the same checks; until then its chain stops before the push.

### 6. A session recommendation on every proposed next command

The Active Next-Action Proposal gains a seventh field:

```
- session:  same | new | either — <one-line reason>
            new session: <the command to type there, or "none: <why>">
```

1. **Every proposal carries it**: a verb's end, a stop of the chain (an
   owner gate included, which prints no footer), Phase 7, the close, a
   landing stop, `/<persona>:start`'s entry and the orchestrator's
   proposals (`/orchestrator:done` with subtasks left, `next`, `plan`).
2. **Precedence**, first match wins:
   1. the stop's resolution needs this conversation (an owner gate or a
      conflict being decided now, a question the owner is answering), or
      the next step waits on a background task this session launched →
      `same`; when a measured context use is at or above the threshold, the
      reason adds "capture the handoff (`runtime:context capture`) before
      continuing";
   2. a measured context use at or above the threshold → `new`, and the
      chain stops (Decision 2, item 7): continuing into a full context
      loses more than a resume costs;
   3. the chain is about to continue → `same` ("continuing
      automatically");
   4. a clean seam (the workflow is ready to archive, or the next step is a
      new deliverable) → `new`;
   5. otherwise → `either`: every input the next step reads is in files.
      The line says so plainly: "a new session works too; type `<command>`
      there and it resumes".
3. **The command for a new session** is the one that resumes there, with
   what it needs (the checkout, the workflow or subtask id): the verb
   itself, `/engineer:resume`, the landing helper's rerun, in the host's
   syntax. When none is safe (rule 1's background task), it says `none`
   and why.
4. **Context is a reason only when measured, and only in the session that
   measured it.** A host sensor may supply a reading with its time (on
   Claude the session transcript records each turn's token use; a later
   slice may read it through the attention hooks); the threshold and how
   old a reading may be are the runtime's to declare. Without a reading,
   the advice never cites the context and never presents an unmeasured risk
   as measured; the footer's conservative `yellow` stays an internal
   default, not a claim. A reading is never persisted for another session.
5. **One result, rendered in both places.** The advice is computed by one
   function, which `continue-check` and the verb's last write both call.
   The last write persists only what holds for any session, rules 4 and 5
   of item 2, as `next_step_session` (`new | either`) beside the other
   `next_step_*` keys, cleared with them. `same` (rules 1 and 3) depends on
   the session that wrote it, and rule 2 on its reading: neither is ever
   persisted, and every session recomputes them from its own conversation,
   its own background tasks, its own reading and the current check. The handoff projection (ADR-0031)
   gains that field in a new projection version, and the runtime footer
   renders it in place of `recommended_session`'s two values when the
   projection carries it: a projection carries `new` or `either`, and only
   live advice, computed in the session, also says `same`. The footer
   keeps its checks of a stored handoff's freshness. Where the footer fires before the check (the terminal write
   comes first), the proposal printed after the check is the one that
   counts, and the footer says so when the two could differ. A workflow or
   projection without the field (written by an older release) renders as
   today. Machine consumers keep reading the closed enum, never the prose.
   `next_step_session` counts only beside a fresh `next_step_detail` that
   records the same value; alone, it reads stale. *Amended 2026-12-07 (the session field): [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-07--the-continuation-records-r1-readers).*

### 7. Scope, rollout and the ADRs this changes

1. **Scope.** Landing is engineer's (the persona with a commit surface,
   `persona.json`) through the orchestrator's helper; `local` continuation
   and the session advice apply to the three personas and the
   orchestrator.
2. **Readers before writers.** Every persona's state reader, the
   orchestrator's and the runtime footer accept `next_step_session`, the
   continued-step reservation, the interactive critique count, the workflow
   revision, the direction approval, the "within direction" mark and the
   new projection version in a release before any writer emits them. Every
   persona's state reader and the orchestrator's copy of the records accept
   the start phase's record `phase_done` the same way (the runtime footer
   reads none of it), and its writer emits it only once that release is
   installed on both hosts, Codex through its pin. *Amended 2026-12-20
   (`phase_done`): [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-20--decision-5-item-2-phase_done-the-start-phases-record-w1b0).*
3. **Enabling.** `local` ships first and needs ADR-0073's refine-cap writer
   and its runbook wiring (the chain drives refine only within that bound).
   Until ADR-0069 Decision 3 is accepted, `local` continues up to Phase 7
   and Phase 7 keeps its owner confirmation, since interactively it warns
   and commits on evidence that cannot be compared.
   `land` follows, after ADR-0069 Decision 3 is accepted and the helper's
   continuation mode and merge subcommand exist. Each package releases as
   `feat`, one commit per package (ADR-0016); on Codex a release reaches an
   installed plugin only through its pin (ADR-0061).
4. **Acceptance cases**, on both hosts: a denied grant (not listed, raised
   by the repository's file, a destination that does not resolve, an
   aliased config path); a stale head, a retargeted base and a
   non-mergeable pull request at merge; a `different` comparison after a
   rebase; a hook not trusted on Codex; a landing interrupted between push
   and pull request, and after the merge; a `different` binding
   re-reviewed to `same`, one answered `concerns`, and one that cannot bind;
   advice on a non-terminal stop; the step budget reached across a resume.
5. **On acceptance, these ADRs change to match**, in the changes that
   implement this decision (ADR-0070):
   - **ADR-0029 §1**: the proposal gains the seventh field (an amendment).
   - **ADR-0031**: the projection gains `next_step_session` and a version,
     and the footer renders the projected `new | either`, with `same`
     only in live advice (an
     amendment of its Decision and of its firing amendment).
   - **ADR-0062**: its amendment of 2026-11-11 keeps the merge the
     owner's. Under a granted interactive continuation the merge is the
     helper's merge subcommand acting on the owner's standing grant; that
     portion is **superseded** for granted runs, and the helper's refusal
     under autopilot and the worker's no-push boundary stay.
   - **ADR-0063 D6**: the stored workflow keys gain `next_step_session`,
     the continued-step reservation, the workflow revision, the direction
     approval and the "within direction" mark (an amendment).
   - **ADR-0020**: its user-approval gate at Phase 3 passes under
     continuation on Decision 3, item 2's conditions, and Phase 1 shows the
     plan's outline with the direction (an amendment).
   - **ADR-0067 Decision 8**: its statement that ADR-0029's six fields are
     unchanged becomes seven; its consensus proposal on a conflict verdict
     stays as it is (an amendment).
   - **ADR-0072**: Decision 2's cap applies to interactive runs with
     continuation on, and its Neutral line "interactive engineer use is
     unaffected" no longer holds for them (an amendment).
   - **ADR-0073**: Decision 6's per-pass confirmation passes for engineer
     under continuation, and Decision 1 gains the verification pass with no
     batch of Decision 4, item 5 (an amendment).

### Left to the implementation

These are mechanics; the invariants above bind them.

- The grant's config shape, and how a listed repository is matched to the
  effective push URL and to `gh`'s repository.
- The closed sets of `continue-check`'s reasons and transitions, and its
  JSON shape.
- The continued-step budget's default (the form of its reservation is
  Decision 4, item 3's).
- Which writers check the workflow revision (the field is Decision 4,
  item 3's).
- *Amended 2026-12-07: the shape of the direction approval and the
  "within direction" mark, and how the approval is bound to the decide
  result, are settled in Decision 3, item 2; [history](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-07--the-continuation-records-r1-readers).*
- The helper's continuation mode and merge subcommand, and the standalone
  mode for a deliverable outside a macro.
- How a release-please pull request and an ADR decision change are
  classified from the pull request's diff.
- The context sensor, its threshold and its freshness.

## Consequences

**Positive**:

- In the S2 chain, the turns from critique to the commit and the landing's
  preparation would have run without the owner. Its merge would still have
  stopped, since #1126 amended ADR-0073 (Decision 2, item 5): the owner's
  judgment is asked for where the gates and this ADR's stops put it.
- The owner stops asking which session to use: every proposal answers it,
  with a reason and the command.
- A post-verification edit is verified again instead of becoming an owner
  question, and a `concerns` answer goes to refine, not to the commit.
- Remote writes stay tied to the owner's per-repository grant, checked at
  each write, and the landing extends a helper whose checks already hold.

**Negative**:

- More steps run without a human reading them in between. The stops and
  the bounds are the protection; a defect in `continue-check` now also
  skips an owner confirmation, as ADR-0072 Decision 1 accepted for the
  driver.
- Under `land`, a pull request merges without the owner reading the diff
  first. It still carries the commit body and the known limits, and an ADR
  change stops, as far as the merge subcommand's last read of the diff
  shows it (the first known limit below).
- **Known limits.** The forge's merge call conditions on the head only: a
  pull request retargeted between the merge subcommand's last read and the
  merge keeps its head, so the ADR and release stops hold up to that
  window. And a writer that does not know the step claim (an older release,
  a hand edit) can change the workflow while a claim is live, and may go
  undetected: such a writer carries the stored revision over unchanged,
  so the claim's revision check does not reliably catch it. Both are rare
  arrangements, recorded rather than built for (the owner's rule of
  2026-10-25).
- The persisted workflow format gains a session key, a step reservation, an
  interactive critique count, a revision, a direction approval and a
  "within direction" mark; the projection a version; the
  footer contract a field; the orchestrator's helper two modes.

**Neutral**:

- The verbs, the gates, their enum and the owner's exits keep their shape;
  continuation decides only whether the next proposed step runs now.
- Decisions 1 to 7 are code and runbook text in the persona pipeline, the
  runtime, the orchestrator and the engineer commands, released after this
  ADR is accepted, through `/orchestrator:plan`.

## Alternatives Considered

- **A rule in the runbooks only, no code.** Rejected: each persona's and
  each host's runbook would restate the stop set, and the conditions
  (review binding, CI, ADR paths, the grant) are facts a script reads
  better than prose; the autopilot driver's halt table showed that a closed
  set has to be code to stay closed.
- **Continue through `land` by default, or grant it from any config
  layer.** Rejected by the owner's answer, and as a trust boundary: in a
  repository that is not the owner's, a remote write must ask.
- **Check the grant around the helper only.** Rejected: between the two
  checks the helper can push and write the pull request several times, and
  a merge command the agent composes runs outside the helper's checks.
- **A new landing path for continuation.** Rejected: ADR-0062's helper
  already holds the checks (head binding, CI on the head, the push lease,
  per-package commits); a second path would drift from it.
- **Widen the review binding to cover same-class fixes.** Rejected on the
  S2 record (Context).
- **Ask the owner on `review_binding` `different`.** Rejected: the answer is
  "re-review", and asking is the friction C201 names.
- **A full critique round instead of a refine-verify on a changed
  binding.** Rejected as the default: the refine-verify binds the change
  and is narrower; the critique cap still governs a further round.
- **Leave the footer's two values and add the field only to the
  proposal.** Rejected: the two surfaces would answer the same question
  differently, and `current_or_resumed` is the ambiguity C202 names.

## History

The records behind this decision, in [the history file](history/0074-interactive-continuation-and-session-advice.md):

- 2026-12-07, amendment: [the continuation records (R1, readers)](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-07--the-continuation-records-r1-readers)
- 2026-12-07, implementation note: [the setting and the land grant (S1-settings-grant)](history/0074-interactive-continuation-and-session-advice.md#implementation-note-2026-12-07--the-setting-and-the-land-grant-s1-settings-grant)
- 2026-12-07, implementation note: [the session advice and its first writer (A1-session-advice)](history/0074-interactive-continuation-and-session-advice.md#implementation-note-2026-12-07--the-session-advice-and-its-first-writer-a1-session-advice)
- 2026-12-07, implementation note: [the session field on every proposal (A2-session-field)](history/0074-interactive-continuation-and-session-advice.md#implementation-note-2026-12-07--the-session-field-on-every-proposal-a2-session-field)
- 2026-12-07, implementation note: [the context sensor (A3-context-sensor)](history/0074-interactive-continuation-and-session-advice.md#implementation-note-2026-12-07--the-context-sensor-a3-context-sensor)
- 2026-12-08, implementation note: [the direction approval and the within-direction mark (D1-direction-approval)](history/0074-interactive-continuation-and-session-advice.md#implementation-note-2026-12-08--the-direction-approval-and-the-within-direction-mark-d1-direction-approval)
- 2026-12-08, amendment: [Decision 4, item 1: the count and writer built (B1)](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-08--decision-4-item-1-the-count-and-writer-built-b1)
- 2026-12-08, implementation note: [the interactive critique cap (B1-critique-cap)](history/0074-interactive-continuation-and-session-advice.md#implementation-note-2026-12-08--the-interactive-critique-cap-b1-critique-cap)
- 2026-12-09, amendment: [Decision 4, item 3: the claim built (B2)](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-09--decision-4-item-3-the-claim-built-b2)
- 2026-12-09, implementation note: [the continued-step claim (B2-step-claim)](history/0074-interactive-continuation-and-session-advice.md#implementation-note-2026-12-09--the-continued-step-claim-b2-step-claim)
- 2026-12-10, amendment: [Decision 5, item 2: the first write and the detail built (C1)](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-10--decision-5-item-2-the-first-write-and-the-detail-built-c1)
- 2026-12-10, implementation note: [the boundary records (C1-boundary-records)](history/0074-interactive-continuation-and-session-advice.md#implementation-note-2026-12-10--the-boundary-records-c1-boundary-records)
- 2026-12-10, implementation note: [the continue check (C2-continue-check)](history/0074-interactive-continuation-and-session-advice.md#implementation-note-2026-12-10--the-continue-check-c2-continue-check)
- 2026-12-11, implementation note: [the orchestrator's proposals wired to the check (W2-orch-wiring)](history/0074-interactive-continuation-and-session-advice.md#implementation-note-2026-12-11--the-orchestrators-proposals-wired-to-the-check-w2-orch-wiring)
- 2026-12-20, amendment: [Decision 5, item 2: `phase_done`, the start phase's record (W1b0)](history/0074-interactive-continuation-and-session-advice.md#amendment-2026-12-20--decision-5-item-2-phase_done-the-start-phases-record-w1b0)
