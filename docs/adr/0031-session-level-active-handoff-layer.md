# ADR-0031: Session-level active handoff layer

## Status

Accepted.

## Context

The active-guidance work to date (ADR-0029) operates at **verb
completion** granularity: a standalone `/engineer:<verb>` emits an
Active Next-Action Proposal, and a non-decide verb may surface a
cross-verb multi-axis lens at a 2+-branch point. There is no equivalent
at the **session** level. Nothing proactively answers, before guiding
the user toward the next piece of work, the question *"should this work
continue in the current session, or should it hand off to a fresh
session?"* — and if a fresh session is warranted, nothing prepares the
handoff (reports archive readiness, captures artifacts, emits a concrete
next-session start prompt).

An investigation (engineer workflow `investigate-20260603T112305Z-b2d268`,
peer envelope `investigate-20260603T112520Z-cd7742`) mapped the existing
parts and confirmed the gap precisely:

- A session-level continue-vs-fresh **primitive already exists** —
  `buildHandoffGuidance()` in `plugins/runtime/scripts/context.mjs:2259`
  returns a `recommended_session` of `current_or_resumed` vs
  `fresh_or_resumed`, and the green/yellow/red `defaultNextAction`
  strings in `context.mjs` / `footer.mjs:1164` already speak
  continue-vs-fresh.
- But **nothing composes the three inputs** a real session decision
  needs: (a) context budget risk, (b) the active engineer/orchestrator
  workflow state (phase, next_action, checkpoint, archive-gate
  readiness), and (c) the entry-routing-contract routing perspective.
  `context.mjs` reads neither workflow state nor the contract; every
  reference to the footer/context from the engineer and orchestrator
  runbooks is prose-only ("render the same fields manually").
- The runtime layer is bound by hard constraints: it must not mutate,
  compact, switch, or start host session context (ADR-0024; runtime
  `README.md:35` — runtime does not own persona or macro work); no new
  plugin / verb / skill category (ADR-0029); no cross-plugin imports,
  and lower layers must not depend on higher layers (ADR-0010 §dependency
  direction). runtime is L1; orchestrator is L2; engineer is L3.

A macro plan (`macro-plan-20260603T114201Z-d5b1c9`) decomposed the
feature into five subtasks. This ADR records the **architectural
decision** that subtask `handoff-adr` is responsible for: how the
runtime layer obtains input (b) and where the continue-vs-fresh
composition lives.

The decision was reached through two independent dual-host ensembles
that converged: a Plan-verify peer
(`macro-plan-20260603T114333Z-47900a4`) and a Brainstorm peer
(engineer decide workflow `decide-20260603T120419Z-e752e6`,
verdict `agreed`). Both, independently, recommended the projection
model over the shell-read draft.

## Decision

Adopt the **projection (inversion-of-control) model**. The owning
layers compute their own state; the runtime layer composes a generic
decision from bounded inputs and never reads higher-layer state.

1. **Direction of data flow.** engineer (L3) and orchestrator (L2)
   completion surfaces read their **own** workflow state (via their own
   `state.mjs read` / `find-active`) and compute a **bounded workflow
   projection**. They pass that projection **into** the runtime seam.
   The runtime layer (L1) does **not** shell out to, import, or
   otherwise discover engineer/orchestrator state. Dependency direction
   stays L2/L3 → L1, matching ADR-0010.

   The one exception is the **entry** surface: runtime's read-only
   `runtime:context entry-brief` observer reads persona and orchestrator
   state through a versioned, tolerant parser layer that degrades to
   `indeterminate` on any schema drift, parse failure, ambiguity or scan
   overflow instead of interpreting
   ([ADR-0045](0045-entry-time-proposal-surfaces.md) §2.1). The
   completion/handoff seam stays push-only, and Approach C (persona-produced
   neutral entry projections) remains the escalation shape if that parser's
   drift cost materializes. *Amended 2026-07-19 (the entry-brief observer,
   by ADR-0045 §2.1): [history](history/0031-session-level-active-handoff-layer.md#superseded-text-2026-12-07--the-status-section-before-the-move).*

2. **Projection schema (bounded, generic).** The projection carries
   only these fields, and only **generic semantic** values — never raw
   higher-layer internals the runtime would have to reinterpret:

   - `workflow_kind` (`engineer` | `orchestrator` | `founder` |
     `designer`). *Amended 2026-07-12 (founder and designer, by
     [ADR-0043](0043-founder-designer-footer-enablement.md) §1): the kind set the ADR first named was
     `engineer` | `orchestrator`.*
   - `workflow_id`, `workflow_path`
   - `phase`, `next_action`
   - `checkpoint` (latest checkpoint summary, optional)
   - `archive_gate` — a generic readiness state
     (`ready_to_archive` | `blocked` | `not_terminal`), computed by the
     owning plugin's **pure** evaluator (`evaluateStopArchive` /
     `evaluateMacroStopArchive`), never by running the side-effecting
     Stop runner
   - `routing_recommendation` — the entry-routing-contract perspective,
     resolved by the owning surface
   - `projection_version` — absent for version 1, the fields above; an
     explicit `1` reads the same, but a producer that falls back to
     version 1 omits the key, since a runtime older than the version-2
     reader refuses it. `2` for version 2. Any other value is refused,
     before the kind check, so a refused projection lends no routing.
   - `next_step_session` — version 2 only, optional: `new` | `either`,
     the session the workflow records for its next step
     ([ADR-0074](0074-interactive-continuation-and-session-advice.md)
     Decision 6, item 5), present only when the producer's stored value
     is fresh (beside a `next_step_detail` recording the same value).
     `same` is never projected: only live advice computed in a session
     says it. The footer and `runtime:context` (`check`, `status`) render
     the field in place of `recommended_session`'s two values. The
     footer's and `check`'s next-session action follows it (in the footer,
     after an explicit `--next-session-action` and a `closed` completion,
     which outrank it), quoting the
     routing as the workflow's route, which the producer writes so that it
     resumes the next step in a new session, the case of a workflow
     archived by then included; the footer localizes the route for its
     host, while `check`, which takes no host, quotes it as the producer
     wrote it. `status` prints the stored capture's action and prompt
     labeled as saved at capture, and notes on its merged session what
     decided it, the projected value or the stored handoff's freshness;
     `recommended_session` follows it too (`new` → `fresh_or_resumed`,
     `either` → `current_or_resumed`) for machine consumers and for the
     merge with a stored handoff, whose freshness checks still apply.
     Only a red context use measured in the session that renders it
     outranks `either` (shown `new`, source `measured_context`): the
     footer's caller-supplied reading with `--context-state-source
     measured`, attested by the caller, with no age bound the runtime
     applies. A declared, recorded or defaulted risk never does, nor
     `check`'s token figures, which are caller-supplied numbers with no
     provenance. Where a later `continue-check` proposal can differ from
     the projected value, the proposal printed after the check governs
     (ADR-0074 Decision 6, item 5). A projection without
     the field renders as before. A producer emits version 2 only to a
     runtime that reads it: the runtime its discovery selects, override
     included, is at or above the release of the version-2 reader, on both
     hosts, the Codex pin advanced (ADR-0061); its SessionStart backstop
     carries `next_step_session` before the producer writes it into a
     durable handoff slot. Once any producer emits version 2, the runtime
     keeps reading it: a rollback is a forward fix, and the reader goes only
     after every producer has stopped and no version-2 file is left to read.
     *Amended 2026-12-07 (projection version 2): [history](history/0031-session-level-active-handoff-layer.md#amendment-2026-12-07--projection-version-2-r2-reader).*

   It is passed as a single bounded `--workflow-projection-file`
   (mirroring the existing `--subtasks-json-file` /
   `$AGENTIC_DECIDE_CONTEXT_FILE` patterns), not as an explosion of
   per-field flags.

3. **Composition locus.** The runtime seam owns **only** the generic
   continue-vs-fresh composition (combining context budget risk +
   the bounded projection + routing recommendation via the existing
   `buildHandoffGuidance` primitive) and the next-session prompt
   rendering. Each owning plugin owns its own state interpretation and
   projection computation.

4. **Surface extension, not new surface.** The projection contract and
   firing rules are documented by **extending** the existing
   `plugins/runtime/docs/footer-contract.md` and
   `plugins/engineer/core/skills/_shared/references/entry-routing-contract.md`
   (a new session-level section). No new plugin, verb, skill category,
   or reference file is introduced (ADR-0029).

5. **Firing rules.** The session-level preflight is surfaced before the
   layer guides the user toward substantial next work — at engineer
   `start` Phase 0, at verb completion, and when context risk is
   yellow/red. On detached HEAD it reports *"no active branch context"*
   rather than auto-recommending a fresh session.

   It fires from code on the completion path, not from runbook prose. The
   rules, numbered as the amendment of 2026-06-22 numbered its decisions
   (citations such as "ADR-0031 amendment decision 6" name these):

   1. **Locus.** The exported helper that performs the terminal mutation
      fires it once, after the mutation succeeds and its lock is released:
      `setTerminal()` of engineer, founder and designer, and the
      orchestrator's `setMacroTerminal()`. It is wired in the helper, not
      in the `set-terminal` CLI case (`phase7-commit.mjs` calls the
      helper directly, so the CLI case alone misses Phase 7), and not in
      both the helper and `phase7-commit` (a double fire). Each helper,
      persona and orchestrator, fires only when its caller opts in
      (`emitHandoff`, default off; the production completion entry points
      opt in), so library callers and tests fire nothing. The
      orchestrator's `updateSubtask`, opted in, fires it only when its
      auto-terminal pass made the macro terminal.
      *Amended 2026-07-12 (founder and designer onboarded, the opt-in
      parameter, by [ADR-0043](0043-founder-designer-footer-enablement.md) §2).*
   2. **Channel.** A projection file, the guaranteed channel, and a
      best-effort one-line stderr advisory; never stdout, whose path-only
      and JSON contracts callers parse.
   3. **Import graph.** The sidecar is loaded by a lazy `await import()`
      inside an async function, never at top level, where the module cycle
      through `session-handoff.mjs` and `stop-archive.mjs` could deadlock
      settlement; a subprocess is the alternative.
   4. **Risk.** A script measures no context budget; the composer's
      absent-risk default (`yellow`) applies, reported as a fallback.
      Yellow is a conservative input, not a verdict: with a `blocked` or
      `not_terminal` archive gate it composes to continue, with
      `ready_to_archive` it leans fresh. The agent may refine the risk when
      it renders the footer with better context; under a version-2
      projected value only a measured red counts (item 2).
   5. **Compute.** The sidecar reuses its plugin's projection compute,
      resolves the repository root itself and never imports the runtime
      seam: the composition stays in the footer and `runtime:context`.
   6. **Fail-closed, non-fatal.** On any error it writes a one-line stderr
      diagnostic and no projection file, and the completion proceeds.
   7. **Honest limit.** Firing is script-enforced, not host-enforced: a
      workflow that reaches its terminal mutation through an opted-in
      entry point fires the handoff, and nothing guarantees a workflow
      reaches it.
   8. **Regression test.** Each wired completion script keeps a host-free
      test: exit 0, stdout unchanged, the projection file written, a
      bounded stderr advisory, the terminal mutation landed, and no
      assertion on the checkout's branch.

   *Amended 2026-06-22 (active firing): [history](history/0031-session-level-active-handoff-layer.md#amendment-2026-06-22-active-firing-via-completion-script-sidecar).*

6. **Boundaries (unchanged).** runtime remains non-mutating: it emits a
   prompt and command and reports archive-gate readiness; it never marks
   a workflow terminal, never archives, and never mutates/compacts/
   switches/starts host session context. Cross-session persistence of
   the next-session prompt reuses the **existing** `runtime:context`
   artifact rather than introducing a second state-like artifact. The one
   second artifact home is the session-capture **slot**
   (`.agentic-plugins/state/runtime/session-capture/`), bounded by
   construction, for the out-of-workflow limb only
   ([ADR-0044](0044-session-generic-handoff-capture.md) §4): a
   turn-frequency automatic producer, for which the append-only run ledger
   is unsuitable. *Amended 2026-07-18 (the session-capture slot, by
   ADR-0044 §4): [history](history/0031-session-level-active-handoff-layer.md#superseded-text-2026-12-07--the-status-section-before-the-move).*

   > **Note ([ADR-0063](0063-autopilot-fresh-session-driver.md)):** §6 continues to
   > bind runtime. The `fresh_or_resumed` recommendation may now be *acted on* by
   > the owner-launched autopilot driver outside runtime, which rotates at every
   > step boundary and never compacts. §7 is unchanged for the footer: the driver's
   > context sensor is scoped to its own worker streams. The item 5, rule 7
   > residual ("cannot guarantee a workflow is driven to completion") narrows, for
   > autopilot runs, to "the driver halts at owner gates".

7. **Honest limit.** Context budget risk is **caller-supplied**, not
   host-measured (`context.mjs:2398`, the limit `evaluateSessionHandoff` reports). The session preflight cannot read
   true token usage on its own; it composes whatever risk the caller
   supplies (or defaults), and this limitation is surfaced, not hidden.

This decision governs the remaining macro subtasks: `contract` (the
contract-section compose), `runtime-seam` (the generic composer),
`engineer-wiring` and `orchestrator-wiring` (each computes its own
projection and calls the seam).

## Consequences

**Positive**:

- Correct layer direction: runtime stays generic and depends on nothing
  higher; future plugins (e.g., a `designer` persona) pass the same
  projection shape without runtime learning their schemas.
- Matches the existing runtime design exactly — `footer.mjs` /
  `context.mjs` already take caller-supplied bounded fields, so the seam
  is an extension of a proven pattern, not a new coupling.
- Archive readiness stays gate-driven and side-effect-free (pure
  evaluators), preserving the ADR-0017 Stop-hook auto-archive
  invariants.
- No new plugin/category; the smallest accurate structural footprint
  (ADR-0029 alignment).

**Negative**:

- More wiring than the shell-read draft: engineer and orchestrator each
  gain projection-computation code at their completion surfaces, rather
  than the logic living centrally in runtime.
- Two completion surfaces (engineer + orchestrator) must each be wired,
  and Codex parity (plugin_hooks + `/hooks` trust) applies to the
  orchestrator macro hooks — diagnosable but not non-interactively
  provable.

**Neutral**:

- The continue-vs-fresh decision shifts from an implicit, manual footer
  rendering to an explicit composed preflight — a change in shape that
  makes the existing primitive observable, without changing what runtime
  is allowed to do.

## Alternatives Considered

**Approach A — runtime shell-read / active resolver.** Runtime extends
`context.mjs` / `footer.mjs` to shell out to engineer/orchestrator
`state.mjs read` and compose the handoff centrally. *Rejected on the
decisive Foundation axis*: even though shelling avoids imports (and
ADR-0019 has command-surface precedent for orchestrator querying
engineer state), it makes L1 runtime know L2/L3 script paths and
frontmatter schemas, inverting the ADR-0010 dependency direction and
making runtime brittle to higher-layer schema drift. It also pulls
runtime toward owning persona/macro semantics (archive-gate
interpretation) it explicitly does not own (ADR-0024). Tempting only for
implementation speed (smallest change to completion surfaces).
*(Narrowly amended for the entry surface only by
[ADR-0045](0045-entry-time-proposal-surfaces.md) §2.1 — see Decision item 1; the
completion/handoff rejection recorded here stands.)*

**Approach C — neutral session-handoff projection artifact.** Define a
versioned neutral projection artifact written by engineer/orchestrator
and read by runtime by explicit pointer / latest lookup. *Rejected as
over-machinery for the first slice*: architecturally clean on layer
direction (runtime reads only an explicit neutral artifact), and the
best long-term shape if the projection ever needs durable cross-session
reuse, but it introduces a second state-like artifact with its own
freshness, retention, latest-selection, and conflict-handling lifecycle
— unnecessary when the continue-vs-fresh decision is computed and
consumed in the **same** completion flow. The durable cross-session need
is already met by the existing `runtime:context` artifact, so the chosen
Approach B borrows exactly that one element from C and no more.

Both A and C were evaluated against the nine-axis preset; A lost on the
two decisive axes (Essence, Foundation), C lost on Practical Fit /
Maintainability for the first slice. The full comparison is recorded in
the decide workflow `decide-20260603T120419Z-e752e6` and the macro plan
`macro-plan-20260603T114201Z-d5b1c9`.

## History

The records behind this decision, in [the history file](history/0031-session-level-active-handoff-layer.md):

- 2026-06-22, amendment: [Active firing via completion-script sidecar](history/0031-session-level-active-handoff-layer.md#amendment-2026-06-22-active-firing-via-completion-script-sidecar)
- 2026-12-07, superseded text: [the Status section before the move](history/0031-session-level-active-handoff-layer.md#superseded-text-2026-12-07--the-status-section-before-the-move)
- 2026-12-07, amendment: [projection version 2 (R2, reader)](history/0031-session-level-active-handoff-layer.md#amendment-2026-12-07--projection-version-2-r2-reader)
