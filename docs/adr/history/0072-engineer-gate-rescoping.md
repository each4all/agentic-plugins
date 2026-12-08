# ADR-0072 history: Re-scoping the engineer path

This file is the record: amendments, implementation notes and superseded text
of [ADR-0072](../0072-engineer-gate-rescoping.md), each as it was written.
The ADR states the current decision (ADR-0070).

## Amendment 2026-12-08 — Decision 2 at the interactive cap (B1-critique-cap)

**Why.** ADR-0074 Decision 4, item 1 (accepted 2026-12-06) caps critique
at 3 counted rounds per workflow under interactive continuation, "with
ADR-0072 Decision 2's rule at the cap". This ADR said that both of its
rules apply under an autopilot run only. Slice B1-critique-cap of the
ADR-0074 macro builds the interactive count and the cap writer, so
Decision 2 now applies in a second place, and its text says so.

**Decision 2.** It ended at "Intervention 2 (`recurring-finding`) is
unchanged by this decision." A paragraph is added after it: the same rule
holds at the interactive cap in a workflow whose continuation level is
`local` or `land`; `--grant-critique-rounds` raises that cap; with the level
`off` an interactive critique counts no round and no cap is set on a
workflow that never counted one, as before, while a count reached with the
level on still stands and its gate still takes the grant.

**Neutral.** The bullet read:

> The gates, their enum and the owner's exits keep their shape; only when
> `low-confidence` and `critique-cap` fire changes. Interactive engineer use
> is unaffected: both rules apply under an autopilot run only.

It now says that Decision 1 applies under an autopilot run only, that
Decision 2 also applies at the interactive cap with continuation on, and
that interactive use with continuation off is unaffected but for a
workflow whose interactive count reached its cap while it was on.

**Implementation** (persona-pipeline `state.mjs`, `peer-runner.mjs`,
`lib/continuation-records.mjs`, `lib/continuation-level.mjs`):

- The decision on a critique's findings at the cap is one function,
  `capFindingsDecision`, which both the autopilot commit refusal
  (`critiqueCapRefusal`, its messages unchanged) and the interactive writer
  `critique-cap-dispose` read.
- `critique-cap-dispose` records known limits (dispatch_target) in the same
  `critique_outcome` record Phase 7 and the landing already read, so the
  commit body and the pull request list them with no new reader. Founder
  and designer have no commit and do not carry that record: there the
  limits are listed in the workflow note.
- Founder and designer may now set `critique-cap` (dispatch_target off),
  but only on an interactive count at its cap. The clear's grant raises the
  interactive limit. With the interactive count at its cap and the autopilot
  count below its own, it leaves the autopilot limit as it is; otherwise
  engineer's autopilot grant works as it did.
- The details, the known limits and the verbs' calls (slices W1a and W1b)
  are in [ADR-0074's implementation note of 2026-12-08](0074-interactive-continuation-and-session-advice.md#implementation-note-2026-12-08--the-interactive-critique-cap-b1-critique-cap).
