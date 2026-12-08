# ADR-0072: Re-scoping the engineer path — gates that follow evidence, a critique cap that ends, and a native path for small changes

## Status

Accepted (2026-12-02)

## Context

On 2026-11-30 to 12-02 the owner measured the two ways this repository
builds a change, one task each:

- **Native Claude Code** (C185, #1109: a hook-command portability fix, 16
  files, +320/−35): about 40 minutes, no owner intervention, one
  `/code-review high` pass and one fix pass. An independent `codex review`
  afterwards found P1×1, P2×2, P3×2. The P1 is a trust-boundary defect (on
  Windows, `cmd.exe` may resolve a bare `node` from the session checkout
  before `PATH`; docket C186).
- **engineer autopilot** (C184, #1111: a fail-closed proof about git object
  graphs, 13 files, +3359/−199): about 6.5 hours of runs over 43 hours of
  wall clock, ≈ $59 (the driver's Max-plan estimate), five critique rounds,
  and six owner interventions besides the plan approval. The same judge
  found P1×0, P2×2, P3×2 (docket C187).

The tasks differ in size and kind, n is 1 per arm, and the judge was also
the engineer arm's peer reviewer, so the quality comparison is weak. The
cost comparison is not: the engineer arm's cost lay in its gates, not its
reviews. Of the six interventions:

| # | halt | what the owner did |
|---|---|---|
| 1 | `low-confidence` before compose | recorded HIGH and relaunched |
| 2 | `awaiting-owner:recurring-finding` | deferred the finding |
| 3 | `awaiting-owner:critique-cap` (round 3) | granted one round |
| 4 | `awaiting-owner:critique-cap` (round 4) | granted one more round |
| 5 | `low-confidence`: a `verify` request at MEDIUM after a clean round-5 critique (0 CRITICAL, 5 MAJOR deferred) | forced `--next verify` |
| 6 | `low-confidence`: `commit` at MEDIUM after that batch passed the whole suite | forced `--next commit` |

Interventions 5 and 6 asked the owner to confirm what durable evidence had
already settled: a clean critique and a passing whole-suite batch. In 3 and
4, each extra round found an edge case the previous round's fix had made,
and the findings past round 3 were real but increasingly rare. The owner
always answered "proceed".

The rules involved: ADR-0063 D4 halts every `next_step.confidence` below
HIGH (`low-confidence`); ADR-0068 Decision 5 item 2 applies that to a
verification request before anything runs; ADR-0063 § Critique convergence
(C176, amendment of 2026-11-09) defers rare-path MAJORs from round 2 and caps
a subtask at 3 critique rounds, parking a critique at the cap that is not
clean on the owner gate `critique-cap`. AGENTS.md principle 4 routes every
single deliverable of this repository through `/engineer:start` or a verb.

The owner rule of 2026-10-25 (fix defects and test gaps on a frequent,
natural path; document rare cases as limits) already says what a finding past
the cap should become. The owner's preference of 2026-10-03 (real-use
feedback over costly verification) says where the engineer path's weight is
worth paying.

## Decision

### 1. A confidence below HIGH does not halt a step that evidence already settled

Under an autopilot run, the driver dispatches a next step recorded at
`MEDIUM` without halting `low-confidence` in exactly these two cases, each
judged from durable state the driver already reads, never from the worker's
report or its prose:

1. **A verification request.** A `verify` request at `MEDIUM` runs its
   checks. The checks are the driver's own, run with no LLM and writing
   nothing to the tree (ADR-0068 Decision 5), so running them decides
   nothing the owner would. The request's `on_pass` keeps its own
   confidence and is judged after the batch by these same rules. This
   replaces, for `MEDIUM` only, ADR-0068 Decision 5 item 2's halt before
   anything runs.
2. **A commit the commit gate already admits.** `commit` (or `done` over a
   changed tree) at `MEDIUM` is dispatched when the commit gate holds
   (ADR-0063, amendment of 2026-11-10: a batch passed the whole suite on the
   lane's tree as it is, with the run's declaration and the lane's base) and
   the subtask's latest critique left nothing CRITICAL or MAJOR open (a
   deferred finding is not open). A repository that declares no
   `test-suite` check keeps the halt.

Everything else stays as it is: `LOW` always halts; `MEDIUM` halts for any
other next step (a verb, `owner-decision`); every owner gate, the review
gate, `no-progress` and the landing refusals stand; the owner's forced step
keeps its grammar and reach. Interventions 5 and 6 above would not have
halted; intervention 1 still would.

### 2. At the critique cap, open MAJOR findings become known limits and the subtask proceeds

ADR-0063 § Critique convergence keeps its deferral rule, its count and its
cap of 3 rounds. What changes is a critique at the cap that is not clean:

1. **MAJOR findings left open at the cap are deferred**, whatever their path,
   with their severity kept: in the review ledger as `deferred`, or for a
   code deliverable under `### Known limits (deferred)` in the critique's
   note. The critique then proceeds as a clean one does, to
   `/engineer:commit` (through the commit gate's verification when the
   repository declares one).
2. **The gate still fires** when the open findings at the cap include a
   CRITICAL, a recurring finding, one a peer contested or one a persona veto
   gate raised: those are never deferred (unchanged), and `critique-cap`
   parks the lane with the owner's exits as they are
   (`--grant-critique-rounds`, or acceptance as known limits).
3. **The limits travel with the change.** The commit body lists each
   deferred finding at the cap in one line, and the landing pull request's
   body carries the same list, so the owner reads them at review and can
   enter them in the open-items docket. A deferred finding opens no gate of
   its own.

Intervention 2 (`recurring-finding`) is unchanged by this decision.

The same rule holds at the interactive critique cap of ADR-0074 Decision 4,
item 1: in a workflow whose interactive continuation level is `local` or
`land`, a critique at its third counted round (or at the limit a grant
raised) defers its open MAJORs of no protected kind as known limits, which
the commit body and the landing pull request list as above, and sets
`critique-cap` for a CRITICAL, a recurring, a peer-contested or a veto
finding. The owner's exit `--grant-critique-rounds` raises that cap. With
the level `off`, an interactive critique counts no round, and no cap is set
on a workflow that never counted one, as before; a count a workflow reached
while the level was on still stands, and its gate still takes the grant.
*Amended
2026-12-08 (the interactive cap): [history](history/0072-engineer-gate-rescoping.md#amendment-2026-12-08--decision-2-at-the-interactive-cap-b1-critique-cap).*

### 3. Small changes to this repository take the native path by default

AGENTS.md principle 4 is amended: the engineer and orchestrator plugins
remain this repository's tools for work that needs them, and a small change
takes the native path.

1. **The native path**: the change made in an ordinary Claude Code (or
   Codex) session, one `/code-review high` pass over the diff, a fix pass for
   its findings, the test run and the usual branch, PR and CI. No engineer
   workflow, no autopilot run.
2. **The engineer path stays the default** for a change that does any of
   the following, whatever its size:
   - adds or changes a fail-closed gate, a trust or security boundary (what
     a hook, a companion or a runbook executes, and from where), or a
     permission;
   - changes a contract this repository versions as MAJOR (companion
     contract, adapter contract, manifest schema) or a persisted state or
     ledger format;
   - is expected to exceed about 400 changed lines, or to span more than
     one release package (several deliverables still go through
     `/orchestrator:plan`).
3. **When in doubt, the engineer path.** The author states the path chosen
   in the PR body in one line. A reviewer may move a native change to the
   engineer path; the reverse needs no ceremony.

C185 is evidence for item 2's first bullet: its P1 sat on a trust boundary,
and under this rule it would have taken the engineer path.

## Consequences

**Positive**:

- In the C184 run, interventions 3 to 6 would not have halted. The lane
  waited on them about 10.6 hours of the 43 (8 h 21 min, 1 h 13 min,
  1 h 2 min and 2 min, by the run log), and rounds 4 and 5 cost about
  $21 more. The cap ends the loop at the point of diminishing returns the
  run showed.
- Small fixes stop paying the workflow's fixed cost (≈ 40 minutes against
  hours for comparable reviews), which is the owner's stated preference for
  real-use feedback over ceremony.
- Deferred findings become visible text in the commit and PR instead of an
  owner gate, and reach the docket through review.

**Negative**:

- Findings past round 3 now ship as limits. The C184 judge's P2 on
  `.gitattributes` `merge=union` was in exactly a class the reviews had
  deferred; under this decision more such findings land and are fixed
  forward.
- Decision 1 trusts the commit gate and the critique record as evidence; a
  defect in either now also skips an owner confirmation.
- Decision 3's criteria are a judgment at authoring time; a change misfiled
  as small loses the peer review the engineer path gives.

**Neutral**:

- The gates, their enum and the owner's exits keep their shape; only when
  `low-confidence` and `critique-cap` fire changes. Decision 1 applies
  under an autopilot run only; Decision 2 applies under an autopilot run
  and, with interactive continuation on, at the interactive cap (ADR-0074
  Decision 4, item 1). Interactive use with continuation off is unaffected,
  but for a workflow whose interactive count reached its cap while it was
  on.
  *Amended 2026-12-08 (the interactive cap): [history](history/0072-engineer-gate-rescoping.md#amendment-2026-12-08--decision-2-at-the-interactive-cap-b1-critique-cap).*
- Decisions 1 and 2 are code (the orchestrator driver, engineer `state.mjs`
  and the critique runbook), released as `fix` or `feat` of those packages
  after this ADR is accepted; Decision 3 is the text of AGENTS.md
  principle 4.

## Alternatives Considered

- **Auto-proceed every MEDIUM.** Rejected: confidence below HIGH before a
  verb (intervention 1) or an owner decision has no evidence behind it; the
  halt there is the only check.
- **Raise the cap instead of ending it.** Rejected: rounds 4 and 5 each
  found an edge case made by the previous fix; a higher cap pays more rounds
  for the same tail.
- **Lower the cap to 2.** Rejected for now: round 2 still found a recurring
  finding and two MAJORs worth fixing in C184. Revisit with more runs.
- **Retire the engineer path for this repository.** Rejected: the evidence
  is n=1, the engineer arm had no P1, and the native arm's P1 was on a trust
  boundary, where the engineer path's peer review earns its cost.
- **Size alone as the criterion.** Rejected: C185 was small and still
  carried a security P1; the kind of change matters more than its size.

## History

The records behind this decision, in [the history file](history/0072-engineer-gate-rescoping.md):

- 2026-12-08, amendment: [Decision 2 at the interactive cap (B1-critique-cap)](history/0072-engineer-gate-rescoping.md#amendment-2026-12-08--decision-2-at-the-interactive-cap-b1-critique-cap)
