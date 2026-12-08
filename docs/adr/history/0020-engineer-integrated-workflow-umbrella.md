# ADR-0020 history: engineer integrated workflow umbrella

This file is the record: amendments, implementation notes and superseded text
of [ADR-0020](../0020-engineer-integrated-workflow-umbrella.md), each as it
was written. The ADR states the current decision (ADR-0070).

## Amendment 2026-12-08 — the direction approval and the within-direction mark (ADR-0074)

**Why.** [ADR-0074](../0074-interactive-continuation-and-session-advice.md)
Decision 3, item 2 (accepted 2026-12-06, #1128) names this ADR among those it
amends: Phase 1 shows the plan's outline with the direction, and the Phase 3
user-approval gate passes under continuation on that item's conditions.
Slice D1-direction-approval of the implementing macro writes the two records
that item defines, so this ADR now states them.

**What changed.** In Sub-decision 2 the table's Phase 1 row read
"`decide` (recommend + approve)" and its Phase 3 row ended at
"`critique` (plan-verify ensemble check)"; both now name the new step, and a
paragraph after the table states the approval, the two note labels, the mark,
that both records are written whether continuation is on or not, the Phase 3
gate's pass under ADR-0074's conditions, and that founder's and designer's
approvals are unchanged. Implementation Guide steps 2 and 4 read, before:

> 2. **Phase 1 — brainstorm**: dispatch `omcc-dev:brainstorm`-equivalent
>    composite (investigate → frame → decide); Codex `brainstorm`
>    ensemble in parallel; user-approval gate.

> 4. **Phase 3 — plan-verify**: `compose --profile=plan` →
>    `critique`; Codex `plan-verify` ensemble (plan as input per
>    Independence Rule exception); user-approval gate. **Multi-
>    deliverable detection prompt** per Sub-decision 6 fires here if
>    the plan groups into 2+ deliverables.

**Implementation.** `state.mjs` gains `direction-context` (a read),
`direction-approve` and `direction-mark` (engineer's, `commit_surface`;
records only: no phase note, no history event), with the binding in
`persona-pipeline/files/scripts/lib/direction-records.mjs`. The blocks are
the persona-pipeline regions `direction-approval` (the engineer reference
`core/skills/_shared/references/direction-approval.md`), `start-decide-note`
and `start-plan-note` (`commands/start.md`). The pass itself is
C2-continue-check's; until it ships the Phase 3 gate stops as before.
