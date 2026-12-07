# ADR-0029 history: Extend entry-routing contract enforcement to standalone verbs — active, evidence-based next-action guidance

This file is the record: amendments and superseded text of
[ADR-0029](../0029-entry-routing-contract-enforcement.md), each as it was
written. The ADR states the current decision (ADR-0070). The ADR moved to this layout
with the amendment of 2026-12-07 (ADR-0070 item 7): its in-file records
follow, each as it stood. Links to other ADRs inside the moved passages
point from this directory; their text is as written.

## Correction note (process transparency)

The first draft of this ADR asserted the contract was "orphaned (0
consumers)" and that the file needed CR→LF normalization. Both claims
came from subagent/peer reports adopted without first-party
verification, and both were **disproven** by direct file reads before
this ADR was finalized: the contract is consulted at
`commands/start.md:282` + `skills/decide/SKILL.md`, and the file is
already LF (CR=0). The diagnosis was corrected to "enforcement reaches
`/engineer:start` but not standalone verbs," the false hygiene section
was removed, and the host-asymmetry claim was downgraded out of scope.
This note is retained so a future reader sees the decision rests on the
verified state, not the first pass.

## Amendment 2026-08-08

Three passages in this ADR attribute the `decide-registry` host asymmetry
to a **Codex auto-activated skill mode**: the §Context parenthetical
("Codex's auto-activated `decide` falls back to the in-code default"), the
§3 boundary ("the command-mode vs auto-activated `decide-registry` reach
difference is ADR-0013 territory"), and the References entry for ADR-0013.
Their original text is preserved above; this amendment qualifies all three
rather than rewriting them.

**What was measured (2026-08-08, Codex CLI `0.147.0`):**

- Every one of the ten `plugins/engineer/skills/*/agents/openai.yaml`
  files sets `policy.allow_implicit_invocation: false` — zero absent, zero
  non-`false`. The Codex binary parses `allow_implicit_invocation`,
  `policy.allow_implicit_invocation`, and `agents/openai.yaml`, so the key
  is honored rather than decorative. **There is no auto-activated mode for
  these skills to fall back from.**
- A Codex agent shell exposes no plugin-root variable:
  `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`, `PLUGIN_ROOT` and
  `PLUGIN_DATA` all read empty. `${PLUGIN_ROOT}` substitution exists only
  for hook commands, which do receive it. So the documented
  `$CLAUDE_PLUGIN_ROOT/scripts/decide-registry.mjs` invocation resolves to
  an empty path on a Codex skill mention.
- `decide-registry.mjs` and `skills/decide/references/decision-axes.yml`
  are both present and runnable inside the Codex install. The script is
  reachable; what fails is building its path from an unset variable.

**What changes and what does not.** The conditional rule — when the
resolver is not reachable, keep the decisive axes and read the YAML — is
sound and stays. Its stated reason is replaced across the contract and the
five verb SKILLs with the measured one, plus a pointer to the Codex
install root already documented in `skills/checkpoint/SKILL.md`, which
narrows the fallback from "always on Codex" to "only when the path cannot
be built". The scope-out stands: ADR-0013 still owns the absent Codex
command file that would run this resolution automatically. It does not own
filesystem or CLI reachability, and the three passages above should be read
with that distinction.

## Superseded text 2026-12-07 — before the ADR-0070 migration

The Status section, and the two amendment notes that closed §3, as they
stood before the migration folded them into the decision text. The ADR-0063
note was appended by that ADR's accepting commit on 2026-09-29
([ADR-0063 history](0063-autopilot-fresh-session-driver.md#amendment-cascade-applied-on-acceptance-2026-09-29)
lists it as block 5); the ADR-0067 note by that ADR's accepting commit on
2026-10-08. The migration also rewrote the three passages the amendment of
2026-08-08 qualified, whose wording follows the notes.

### Status

Accepted

> Amended 2026-08-08 — see [Amendment 2026-08-08](#amendment-2026-08-08).
> The registry-resolution host asymmetry this ADR scopes out is real, but
> the reason recorded for it in three places below is not: it names a Codex
> auto-activated skill mode that does not exist for these skills. The
> measured cause is that a Codex skill mention has no plugin-root variable
> in its environment. The scope-out itself stands.

> Amended 2026-10-08 by [ADR-0067](../0067-autopilot-worktree-lanes-and-proposals.md)
> — see the note at the end of §3.

At the end of §3:

> **Amendment ([ADR-0063](../0063-autopilot-fresh-session-driver.md)):** the compact
> durable next-action (selected_next + one-line rationale + next_command) keeps
> its free-text form for humans. Forward-decision verb completions additionally
> persist its closed-enum projection as flat scalars `next_step_kind`
> (`verb | commit | owner-decision | done`), `next_step_verb` (present iff
> kind=verb) and `next_step_confidence` (`HIGH | MEDIUM | LOW`). Confidence
> otherwise has no durable home. Machine consumers read only the closed-enum keys
> and never parse `next_action`.

> **Amendment ([ADR-0067](../0067-autopilot-worktree-lanes-and-proposals.md)):**
> the six fields and the closed-enum projection are unchanged. On a synthesis
> verdict of `conflict` in decide, critique, investigate or orchestrator
> plan-verify, `selected_next` is the owner's decision after a bounded
> consensus round, `next_command` is `/runtime:consensus plan --task-file <the
> verb's contested-items file> --peers claude,codex --max-rounds 2`, and "the
> owner decides now" is a rejected alternative; the projection stays
> `owner-decision`, and critique and investigate record the `peer-conflict`
> gate. Orchestrator plan and approve completions may add one display-only
> line after the six fields, `lane_advice`, derived from the plan's
> dependency graph each time; it is never projected into `next_step` and
> never read by a machine.

The three passages the amendment of 2026-08-08 qualified, in §Context:

> (A host-asymmetry concern was considered and **dropped** as a driver
> for this ADR: the contract is consulted identically on both hosts via
> the shared SKILL.md runbooks. The only host difference is that
> command-mode `decide` reaches `decide-registry.mjs` while Codex's
> auto-activated `decide` falls back to the in-code default — that is the
> registry-resolution asymmetry already deferred under
> [ADR-0013](../README.md#status), not a contract-enforcement gap this ADR
> owns.)

in §3:

> - **Registry host-asymmetry stays out of scope** — the command-mode
>   vs auto-activated `decide-registry` reach difference is ADR-0013
>   territory.

and in the References:

> - [ADR-0013](../README.md#status) — Codex command-schema deferral; owns
>   the registry-resolution host asymmetry kept out of scope here.

## Amendment 2026-12-07 — the session field

**Why.** [ADR-0074](../0074-interactive-continuation-and-session-advice.md)
Decision 6 gives every Active Next-Action Proposal a seventh field, `session`,
and Decision 7, item 5 names this amendment of §1. Subtask A2-session-field of
macro 13 (`macro-plan-20261206T135803Z-befc3c`) implements it.

**What changed.** §1's template block gained the field's two lines after
`next_command`, with a paragraph saying what it carries and how it is filled.
§3's conflict and lane-advice item (the ADR-0067 amendment, folded into §3
by the same change's migration) counts seven fields, and its `lane_advice`
line follows the field's `new session:` line.

**The text it replaced**, at the end of §1's block:

```
- next_command:          <exact next step: /engineer:<verb> ... / $engineer:<verb> for a verb; the commit / owner-decision action otherwise>
```

and, in the ADR-0067 amendment under §3, "the six fields and the closed-enum
projection are unchanged" and "line after the six fields, `lane_advice`".
