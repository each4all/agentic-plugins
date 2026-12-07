# Completion Output Contract — flag minimum content, provenance, and the seven-field proposal split

Normative contract for **what persona completion surfaces must pass** into the
runtime completion footer (`scripts/footer.mjs render`) and **how the footer
reports the provenance of what it renders**. Decided 2026-07-13 (macro
`macro-plan-20260712T022752Z-d542f5` subtask S9; engineer workflow
`compose-20260712T213315Z-e16157`). Vehicle: runtime-owned contract document
per the [`settings-report-contract.md`](settings-report-contract.md) precedent
(also [`footer-contract.md`](footer-contract.md), [`artifact-policy.md`](artifact-policy.md));
no ADR — ADR-0029/0031/0039 own the policy layer and are unchanged.

Scope boundaries with the sibling contracts (single source, no restatement):

- [`footer-contract.md`](footer-contract.md) owns the footer's **rendering
  surface** (required fields, helper invocation, boundaries).
- The persona-side `entry-routing-contract.md`
  (engineer's copy is the reference implementation) owns the **projection
  schema, firing rules, and continue-vs-fresh policy** (ADR-0031).
- **This document** owns the **minimum content / depth criteria** of the
  completion flags, the **per-field provenance schema**, and the
  **seven-field Active Next-Action Proposal split** between code emission and
  prose (ADR-0029 §1).

Line references are anchors observed at decision time (`plugin-runtime`
0.79.0 tree) and may drift; the contract text governs.

## 1. Decision record

- **No new footer flags for COMPLETION provenance.** Completion provenance is
  computed runtime-internally from which inputs actually shaped each field.
  Rejected: a caller-declared `--completion-derived` flag — the generic fallback
  this contract exposes is the *runtime's own* no-input default path, not the
  persona sidecar's designed mapping (ADR-0039 §3 renders concrete by design),
  and a new flag would add a version-skew surface (older runtimes throw on
  unknown arguments → the footer would silently stop rendering) for no content
  gain. This decision is scoped to completion provenance; it is not a
  repository-wide ban on footer flags. `--context-state-source`
  ([`footer-contract.md`](footer-contract.md) § Context state and its
  measurement provenance) is the deliberate counterpart: context-risk
  measurement is a claim only the caller can make, so it cannot be derived
  runtime-internally. The version-skew concern above still governs its design —
  which is why the flag is optional and the honest unmeasured default is reached
  by omitting input rather than by adding it, so no consumer needs a runtime
  floor to become honest.
- **Provenance is tri-state, extending the legacy coarse field.** The
  pre-existing `completion.source` (`explicit` | `inferred`, keyed only on
  `--completion-state` presence) is **frozen for backward compatibility** and
  superseded in expressiveness by per-field `completion.sources`.
- **Only `generic` is marked in text output.** A marker that fires on honest
  evidence-based derivation would train readers to ignore it (false-positive
  fatigue); the marker exists to make *silent degradation* visible, not to
  annotate every default.
- **The durable `next_action` string stays schema-frozen** (ADR-0029 §3: no
  durable next_action schema change; the ADR-0031 projection is bounded —
  the runtime seam rejects unknown keys, and a field is added only with a new
  `projection_version`, as version 2 adds `next_step_session`, ADR-0074
  Decision 6, item 5). Everything this contract adds rides flag values,
  return values, and report fields.
- **S9 is additive-visible, not semantics-defining (ADR-0043 §4
  determination).** This slice adds no footer flags and no flag semantics a
  persona emission depends on: the enriched sidecar flags render correctly
  against any runtime ≥ the existing 0.63.0 footer floor
  (`--completion-next-action` predates it), and the provenance/marker
  rendering is a runtime-internal additive change. The founder/designer
  onboarding discovery floor therefore remains "the first released runtime
  version containing the ADR-0043 S2 enum expansion" — it is **not** moved
  by S9. **Known feature-skew window (intentional):** a contract-era persona
  against a 0.63.0–0.79.x runtime renders a fully functional footer without
  provenance fields, generic markers, or the checkpoint line (the sidecar
  still reports the render as successful — its validation gate is
  `session_handoff` presence, not feature completeness); a pre-contract
  persona against a contract-era runtime renders its broad legacy reasons
  unmarked (`explicit`) and shows one honest marker on a blocked
  `completion next action:` line (§3.2).
- **Name disambiguation.** The footer report's `session_handoff.next_command`
  and `next_session.command` are runtime **session-level** pointers (resume /
  `runtime:context status` / `runtime:consensus status` commands). They are
  distinct from the seven-field proposal's `next_command` field (§4), which
  travels inside the compact `next_action` string. Same identifier, two
  contracts — do not conflate them when asserting output.

## 2. Flag minimum-content contract

These criteria bind every caller of `footer.mjs render` that passes the flag
in question; the persona terminal sidecars (engineer + orchestrator today;
founder/designer must author against this contract from the start) are the
primary bound callers. All values are single-line (the footer rejects
multi-line flag values).

| Flag | Minimum content | Anti-pattern |
|---|---|---|
| `--completion-reason` | Names the **specific state evidence** that produced the completion state: for workflow terminals, the current phase and — when blocked — the specific failed archive gate tokens from the pure evaluator's verdict (e.g. `head_moved`, `all_subtasks_terminal`). | Restating the state enum ("work is blocked"), or enumerating *possible* causes instead of the observed one. |
| `--recommended-next-work` | Actionable next **work** in imperative form, concrete enough to start from in a fresh session. When a durable workflow exists, this SHOULD be the workflow's recorded `next_action` — which itself carries the ADR-0029 §1 compact proposal form (see §4). | A vague pointer ("continue the work"), or content that duplicates the completion reason. |
| `--completion-next-action` | The **state-scoped immediate action**. For `blocked`, names the concrete unblocking action derived from the failed gates (commit so HEAD moves, settle child workflows, advance the terminal phase, …). | Omitting it on `blocked` terminals (the runtime's static blocked default is generic by definition). |
| durable `next_action` (via the projection) | The ADR-0029 §1 **compact proposal form**: selected next step + one-line rationale + the exact next command (host-neutral or host-local colon-command; the footer host-localizes plugin commands on render). | A bare verb literal ("critique"), or a table-driven "next: X" without rationale. |

The completion-state enum itself is owned by
[`footer-contract.md`](footer-contract.md) §Completion state: `review-needed`,
`publish-needed`, `cleanup-needed`, `next-work-available`, `blocked`,
`closed`.

Sidecar mapping floor (the ADR-0039 §3 mapping, hardened by this contract).
This is the **per-persona-semantics mapping rule** ADR-0043 assigns to this
contract: a persona maps `--completion-state` from **its own terminal
semantics**, not by copying another persona's mapper.

- **Auto-committing lifecycles (engineer, orchestrator)**: `--completion-state`
  maps from the projection's `archive_gate` (`blocked` → `blocked`, else
  `next-work-available`). Their terminal paths commit (engineer Phase 7) or
  close over committed subtasks (macro finalize/abort/auto-terminal), so an
  unmet gate is genuinely *blocked* work.
- **Manually-published lifecycles (founder, designer — S3/S4)**: these
  personas terminalize **without** auto-committing (the owner publishes the
  deliverable manually), so their common unchanged-HEAD terminal is not
  *blocked* — the honest state is **`publish-needed`** (the deliverable is
  ready for the owner's save/commit decision). Their sidecars map:
  a gate verdict whose only unmet evidence is the unmoved HEAD →
  `publish-needed`; a genuinely blocking gate (e.g. live children, invalid
  terminal phase) → `blocked`; else `next-work-available`. S3/S4 encode the
  exact per-gate rule from their own evaluators under this principle.
- `cleanup-needed` / `closed` are never inferred by any sidecar.
- `--completion-reason` names the projection `phase`, and for `blocked` the
  failed gate tokens. The gate tokens travel from the pure stop-archive
  evaluator's `gateFailures` via the projection-compute **return value**
  (`gate_failures`), never inside the bounded projection JSON (its 8 fields, plus the two version 2 adds). Gate
  tokens are **fail-closed collapses**: `head_moved` also covers a failed
  git probe, and `no_active_engineer_children` also covers a failed child
  scan (the conservative sentinel) — unblocking-action wording must not
  overclaim a single cause.
- `--recommended-next-work` carries the projection's `next_action` verbatim.
- `--completion-next-action` is **always** added when
  `archive_gate === blocked`: gate-specific unblocking actions when the
  tokens are known, else a sidecar-authored fallback naming the raw tokens —
  never an omission that would let the runtime's no-input default render
  (the §3.2 marker-free floor).

## 3. Provenance schema and rendering

### 3.1 Report schema (additive)

- `completion.sources`: `{ state, reason, next_action }`, each
  `explicit | derived | generic`:
  - `explicit` — the field's own caller flag supplied the value
    (whitespace-only values do NOT count: they are treated as absent and
    fall through to the defaults, so a blank line can never render
    marker-free).
  - `derived` — a runtime default consumed **completion-specific evidence**:
    another caller flag's **content** (the recommended next work), consensus
    status guidance, PR-handling readiness, or red context risk. Selecting a
    state template from an explicit `--completion-state` alone is NOT
    evidence — state-only defaults classify `generic`. Evidence must also be
    **consistent** with the state: a blocked reason/next-action may cite
    consensus only when the guidance is itself blocking, and the
    publish-needed strings (which assert readiness passed) count PR handling
    as evidence only on an `ask-user` verdict.
  - `generic` — a static state-template fallback composed with **no**
    completion-specific evidence.
  - Documented exception: for `--completion-state closed`, the static
    reason/next-action restate a definitionally complete assertion and
    classify as `derived` — `closed` already asserts that evidence was
    checked outside the footer (footer-contract.md §Completion state), so a
    generic-fallback nudge would be a false positive.
- `recommended_next_work_source`: `explicit | derived | generic`. When the
  recommended next work falls back to `completion.next_action`, it inherits
  that field's provenance (an explicit `--completion-next-action` reads as
  `derived` here — authored content arriving via another flag).
- `completion.source` (legacy, coarse): unchanged semantics
  (`explicit | inferred` keyed on `--completion-state` presence only). New
  consumers use `completion.sources`.

### 3.2 Text rendering

- Every completion surface whose provenance is `generic` renders with the
  ` [generic fallback]` suffix — `completion state:`, `completion reason:`,
  `completion next action:`, and `recommended next work:` lines.
- The marker is **text-format only**. JSON report field values never carry
  it (the false-pass rule inverse: a machine consumer reads provenance from
  the schema fields, a human reads it from the marker — neither channel may
  silently disagree with the other).
- `workflow checkpoint:` renders when the projection carries a checkpoint —
  the durable checkpoint **summary** (the nearest durable analog to the
  proposal's `evidence_pointers`, §4). The renderer single-line-sanitizes it
  (control characters and newlines collapse to spaces): the projection file
  accepts free text, and interpolating it raw could fabricate footer lines.
- A version-2 projection (`projection_version: 2`) may carry
  `next_step_session`, `new` or `either`: the session its workflow records
  for the next step (ADR-0074 Decision 6, item 5). When it does, the handoff
  reports `next_step_session` with `next_step_session_source`
  (`projection`, or `measured_context` when a red context use measured in
  this session, the footer's `--context-state-source measured`, outranks a
  projected `either`), `recommended_session` follows it (`new` →
  `fresh_or_resumed`, `either` → `current_or_resumed`) for machine consumers
  and the stored handoff's freshness merge, `next_command` names the routing
  for both values, and the text prints `- next-step session: <value>` in
  place of `- recommended session:`. A declared, recorded or defaulted risk
  never outranks it. A projection without the field (unversioned, an
  explicit `projection_version: 1`, or version 2 without it) renders as
  before. Any other version, a `same` (live advice only), any other value,
  and the field in version 1 reject the projection, before the
  unsupported-kind path, so a rejected projection lends no routing. A
  producer that falls back to version 1 writes it unversioned: a runtime
  older than this reader refuses an explicit `projection_version`. A
  version-2 projection with a missing or malformed `workflow_kind` (a kind
  holding a newline or other control character included) lends no routing
  either; only a named unsupported kind does. The footer's action
  quotes the route localized for its host; `check`, which takes no host,
  quotes it as written, and its `--token-budget` figures are caller numbers
  with no provenance, never a measurement. `status` prints the stored
  capture's action and prompt as `saved next action (recorded at capture; …)`
  and `saved next-session prompt (recorded at capture):`, and notes on the
  guidance's `recommended_session` what decided it: the next-step session,
  or the stored handoff's freshness beside it.
- The footer's `next-session action:` is, in order (C16): an explicit
  `--next-session-action`; the closed line when the completion state is
  `closed`; the action that follows a valid projection's session decision —
  its `next_step_session` when it carries one (quoting the workflow's route,
  which may be prose, never calling it a command), else its
  `recommended_session` — so it advises the same session as the handoff's
  session line (it outranks a stored context
  `next_session.recommended_action`, since saved captures mix
  caller-authored and generated actions); the stored action; and the default
  for the one resolved context state. The first two tiers win over the
  projection, so with them the two lines may differ (a closed footer can show
  `fresh_or_resumed` beside "No next session is required").
  `runtime:context check` has two branches for its `recommended next
  action:`: the action that follows a valid projection's session decision
  (as in the footer), and otherwise the context-risk default. A projection
  that was rejected decides nothing for the action on either surface.
- `--workflow-projection-file` reads either the bare projection or the
  session-handoff envelope the persona and orchestrator scripts print,
  `{projection, status, routing, gate_failures}` (with `error` on a failure),
  in `runtime:context check`, `runtime:context status` and the footer, which
  share one loader (C6). An envelope with status `ok` has its `projection`
  validated as a bare one is; any other status carries no projection, and the
  seam degrades with that status named. A `no_active_workflow` or
  `fail_closed` envelope still lends its single-line `routing` as the
  handoff's routing, below an explicit `--routing-recommendation` (the
  orchestrator recipe passes it as that flag), so a fresh handoff keeps its
  next command; a `no_active_branch_context` envelope (a detached HEAD) is
  reported only, and its routing is not used. An envelope key outside those
  five is rejected. The shipped sidecars keep writing the bare projection.
- A persona sidecar terminal footer is **generic-marker-free by
  construction**: the sidecar passes state, reason, and recommended next
  work explicitly (and the unblocking next action when blocked). A marker
  appearing on a persona terminal footer means that persona is below this
  contract's flag floor — e.g. a pre-contract sidecar omitting the blocked
  unblocking action renders one honest marker on the `completion next
  action:` line against a contract-era runtime. The remedy is upgrading the
  persona plugin, not suppressing the marker.

## 4. The seven-field proposal split (code-backed floor vs prose)

The ADR-0029 §1 Active Next-Action Proposal has seven fields (ADR-0074
Decision 6 added `session`). Under the frozen
schemas (§1), they split honestly as follows:

| Field | Durable home | Code-emitted at terminal | Limit |
|---|---|---|---|
| `selected_next` | inside the compact `next_action` string | ✅ via `recommended next work` | not separately parseable (single string by design) |
| `rationale` (one-line) | inside the compact `next_action` string | ✅ via `recommended next work` | full rationale is prose-only |
| `next_command` | inside the compact `next_action` string | ✅ via `recommended next work` (+ host localization) | — |
| `evidence_pointers` | workflow path + `latest_checkpoint.summary` | ✅ via `workflow path` artifact + `workflow checkpoint` line | only pointer-shaped evidence; inline evidence lists are prose-only |
| `rejected_alternatives` | none | ❌ | prose-only — no durable home without a schema change (forbidden, ADR-0029 §3) |
| `confidence` | none | ❌ | prose-only — same reason |
| `session` | `next_step_session`, beside a fresh `next_step_detail` (ADR-0074 Decision 6, item 5) | ✅ from projection version 2, the value recorded | the persona writer records only `either` (for a `commit` next step), the orchestrator nothing; `same` and `new` are live only, computed in the completing session by `state.mjs session-advice`, and a phase note records the field as live; the live advice governs where it differs from the footer; a measured context reaches it only from `runtime:context reading` in the same session (below) |

**The measured context (ADR-0074 Decision 6, item 4).** The `session`
advice cites the context only from a reading measured in the completing
session: `runtime:context reading --host <host>` prints it, read-only and
stored nowhere. On Claude it is the session transcript's newest
main-conversation assistant token use (input + cache-read +
cache-creation), judged against 0.7 of the user-scope-only
`claude_context_window_tokens` and fresh for 15 minutes; its
`measured_context` is the advice's `measuredContext` input, null (with the
reason) for another session, a stale reading, or an undeclared window. Codex
has no sensor and never cites the context. The `state.mjs session-advice`
bridge refuses a reading from its input file; C2-continue-check wires the
reading into it and into the continuation check, and until then no proposal
cites the context. The wired consumers compute the reading in process at the
moment they advise and never take `measured_context` from a file or a pasted
value: a printed reading lands in the session transcript, which a forked
session copies.

**Honest limit (ADR-0031 lesson: prose-only = zero active triggers).** The
prose-only fields (`rejected_alternatives`, `confidence`, the full
`rationale`) have **no code trigger**: they render only because the model
follows the completion runbook. The code-backed floor is exactly the compact
`next_action` + the footer render on the terminal path; everything above the
floor is display-layer obligation, pinned by shape tests
(§5), not by execution.

### 4.1 Canonical template (single shared source)

Every persona completion surface (command `.md` and skill `SKILL.md`
completion sections, and the state-write phase-note blocks) emits the
proposal with **these seven field keys, in this order**, `session` followed
by its `new session:` line:

```
- selected_next:         <the recommended next step>
- rejected_alternatives: <1-2 alternatives, each + one-line why-not>
- rationale:             <why best — decisive axes + the persona's quality gate>
- evidence_pointers:     <pointers only — phase notes / files / artifacts>
- confidence:            <HIGH | MEDIUM | LOW>
- next_command:          <exact runnable next step>
- session:               <same | new | either> — <one-line reason, as state.mjs session-advice prints it>
                         new session: <the command a new session types to take the step, or "none: <why>">
```

Allowed per-persona/per-verb variation (**slots**, not structure):

- the `selected_next` value space follows the persona lifecycle (e.g.
  engineer's `commit` is the Phase 7 auto-commit; founder/designer may also
  name `commit` — there it means the **owner's manual publish step**, since
  their lifecycles terminalize without auto-committing);
- the `rationale` quality gate names the persona's own gate (engineer:
  Standards/Root-Cause gate; founder: evidence-quality gate; designer:
  accessibility/consistency criteria);
- placeholder hints may be verb-specific (e.g. `spec sections / flow
  states` vs `plan sections / brief path`);
- surrounding prose (typical candidates, routing guidance) stays
  persona-authored.

Forbidden: dropping/renaming/reordering the seven keys or the `new session:`
line, and **re-enumerating
the field list in surrounding prose** (a second enumeration is the drift
vector this template exists to remove — point at the block or the persona's
contract section instead).

## 5. Test obligations

1. **Runtime provenance suite**
   (`tests/runtime/test-footer-completion-provenance.mjs`): per-field tier
   classification (explicit/derived/generic across the branch table), the
   `closed` exception, marker rendering including the 4-marker fully-generic
   case, marker absence from JSON values, checkpoint rendering, and legacy
   `completion.source` freeze.
2. **Persona flag floor** (`tests/persona-pipeline/test-footer-activation.mjs`,
   parametrized over the three personas, and
   `tests/orchestrator/test-footer-activation.mjs`): the sidecar mapping
   names phase + failed gates, passes the unblocking `--completion-next-action`
   when blocked, single-line values, and E2E terminal footers are
   generic-marker-free.
3. **Cross-persona template conformance**
   (`tests/plugin-shape/test-completion-output-contract.mjs`): every
   `- selected_next:` block across the four personas' commands/skills carries
   the seven keys in canonical order, `session` followed by its `new session:`
   line; per-persona site floors hold; no
   surrounding-prose re-enumeration of 3+ field tokens on one line.
4. ~~**Doc ↔ code lockstep**~~ — retired 2026-10-07 with the check that this
   document's own template block stays in lockstep (E1's rule, owner-approved
   2026-10-05): no program reads this document. The completion states, the
   provenance tiers and the ` [generic fallback]` marker are held where
   `footer.mjs` renders them (items 1 and 2), and `tests/runtime/test-footer.mjs`
   closes the completion-state enum at its six states.

## 6. Non-goals

- No durable `next_action` schema change (ADR-0029 §3), and no projection
  field outside a declared `projection_version` (ADR-0031 Decision 2).
- No new footer flags and no new runtime command surface
  (footer-contract.md "script, not a command" posture stands).
- No parsing of the compact `next_action` string back into structured
  fields — the string is the contract; fragile prose parsing is explicitly
  rejected.
- No founder/designer sidecar wiring here — their onboarding subtasks
  (macro S3/S4) build against this contract from the start.
- No change to consensus/PR-handling guidance semantics; their states feed
  the `derived` tier and are otherwise untouched. (Cutover record guidance
  was listed here too, until ADR-0064 §Decision 5 removed it with
  `runtime:cutover`.)
