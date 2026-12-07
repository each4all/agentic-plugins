# ADR-0031 history: Session-level active handoff layer

This file is the record: amendments, implementation notes and superseded text
of [ADR-0031](../0031-session-level-active-handoff-layer.md), each as it was
written. The ADR states the current decision (ADR-0070).

## Amendment (2026-06-22): Active firing via completion-script sidecar

### Context

The original decision shipped the projection **model** (PRs #376–#386):
each owning layer computes a bounded projection and passes it into the
runtime seam, which composes the continue-vs-fresh decision. That model
is sound and remains unchanged.

But it is **passive**. The firing rules (item 5 above) are realized only
as **prose** in command runbooks and `SKILL.md` files ("render the
runtime completion footer", "surface the ADR-0031 preflight"). Nothing
runs the seam unless the agent follows that prose. In practice the
session-level continue-vs-fresh handoff has **zero active triggers** —
it depends entirely on the LLM choosing to honor a markdown instruction
at the end of a verb. This amendment closes that gap: it makes the
handoff fire from code that runs on the completion path itself.

The firing surfaces and their binding constraints were mapped by the
activation macro's first subtask (`handoff-surface-map`,
`investigate-20260622T042540Z-7cf0ae`; local 3-agent scan + Codex peer
`investigate-20260622T043327Z-1c378c79`). The durable map is
[`0031-activation-firing-surface-map.md`](../0031-activation-firing-surface-map.md).

### Decision

**Fire the session-handoff projection from within the must-run
completion *scripts*, not from runbook prose.** Concretely:

1. **Firing locus = the exported mutation helper, fired once on success.**
   The sidecar attaches to the *exported helper* that performs the
   terminal mutation — engineer `setTerminal()` and orchestrator
   `setMacroTerminal()` — **not** the `set-terminal` CLI `case`. This is
   load-bearing: `phase7-commit.mjs` imports and calls `setTerminal()`
   **directly** (`plugins/engineer/scripts/phase7-commit.mjs:46`,
   `:1006`), so wiring only the CLI case would miss the entire
   `/engineer:start` Phase 7 path, while wiring **both** the helper and
   `phase7-commit` would double-fire. Wiring the single helper covers the
   standalone-verb CLI path *and* the Phase 7 path with exactly one
   emission. The sidecar runs **after the mutation succeeds and after the
   per-file lock is released** (never against pre-terminal state, never
   under the lock). It keys on the mutation succeeding, never on parsing
   or appending to stdout.

   For the orchestrator `updateSubtask` auto-terminal pass, the sidecar
   fires **only when `autoTerminal === true`** (the macro actually became
   terminal this call;
   `plugins/orchestrator/scripts/state.mjs:2814`) — never on the
   non-terminal `status=in_progress` dispatch path that `/orchestrator:next`
   uses (`plugins/orchestrator/commands/next.md:354`).

2. **Output channel = a projection file (guaranteed) + a best-effort
   stderr advisory — never stdout.** The completion scripts have
   load-bearing stdout contracts callers already parse:
   `set-terminal`/`setMacroTerminal` emit the workflow **path only**
   (`state.mjs:3544` / `:3793`); `phase7-commit` emits **JSON**
   `{ok, landed}` (`phase7-commit.mjs:1420`); `updateSubtask` emits a
   **JSON envelope** (`state.mjs:3848`). The sidecar MUST NOT add prose
   to stdout. The **guaranteed** channel is a materialized projection
   **file/pointer** the footer step reads — because successful **stderr
   can be captured or discarded by programmatic callers** (e.g. the
   phase7 test wrapper returns `stderr: ''` on success,
   `tests/engineer/test-phase7-commit.mjs:581`), so a stderr advisory is
   a **best-effort nudge for visible shell/tool invocations only**, not a
   guaranteed surface. Both are emitted; neither touches stdout.

3. **Wiring respects the import graph — lazy, inside an async function,
   never top-level.** A static `state.mjs → session-handoff.mjs` import
   creates a module cycle: `session-handoff.mjs` statically imports
   `state.mjs` **and** `stop-archive.mjs` (`session-handoff.mjs:21`), and
   `stop-archive.mjs` imports `state.mjs` (`stop-archive.mjs:22`). The
   helper therefore invokes the projection via the **lazy `await
   import()`** pattern already used for `state.mjs`'s stop-archive call
   (`plugins/engineer/scripts/state.mjs:3610`). The safety condition is
   strict: the dynamic import must sit **inside an async function**, never
   at top level — `state.mjs:3640` warns that a top-level `await import`
   of a module that imports back into `state.mjs` can deadlock module
   settlement. A subprocess is the alternative if a synchronous mutation
   path cannot host an `await`.

4. **Risk defaults to `yellow` when fired from a script.** Context-budget
   risk is caller-supplied and not host-measurable (item 7). When the
   sidecar fires from a completion script there is no caller risk to
   read, so it defaults to **`yellow`** — matching runtime's existing
   treatment of absent/unrecognized risk as yellow
   (`plugins/runtime/scripts/context.mjs:789`; asserted by
   `tests/runtime/test-context.mjs:436`). Yellow is the *conservative
   composer input*, not a verdict: yellow + a `blocked`/`not_terminal`
   archive gate still composes to **continue** (`context.mjs:807`), while
   yellow + `ready_to_archive` leans fresh. The agent may refine the risk
   when it renders the footer with better context.

5. **Reuse projection compute only; do not import runtime; resolve
   repo-root.** The sidecar calls the existing per-plugin
   `computeEngineerProjection` / `computeOrchestratorProjection`
   (`session-handoff.mjs:77` / `:87`) and **emits the bounded projection
   to the file/pointer** (decision 2) plus a one-line advisory. It does
   **not** import or call the runtime seam: the continue-vs-fresh
   composition (`evaluateSessionHandoff`, `context.mjs:789`) stays in the
   footer/`runtime:context` path exactly as today — keeping the hot
   completion path free of an L3/L2 → L1 runtime dependency and leaving
   composition single-sourced. Because `state.mjs set-terminal` takes no
   `--repo-root` (`state.mjs:3518`) but the compute functions are
   repo-root based, the helper resolves repo-root via the existing private
   path inference (`state.mjs:242`, orchestrator `state.mjs:355`).

6. **Fail-closed and non-fatal.** A projection error must never fail the
   completion or the commit. On any error the sidecar writes a one-line
   diagnostic to stderr, emits no projection file, and the completion
   script proceeds and exits normally. This reuses the existing
   fail-closed precedents (`context.mjs`
   `loadWorkflowProjection`/`normalizeProjection` degrade to no
   projection; `stop-archive` returns non-throwing failure envelopes; the
   orchestrator A4 scan sets a fail-closed sentinel).

7. **Honest limit (markdown-command boundary).** This makes firing
   *script-enforced* but not *host-enforced*. The completion script still
   only runs because the completion runbook invokes it — and a markdown
   command/skill cannot be *forced* to run by either host. So the sidecar
   guarantees: *if a workflow actually reaches its terminal mutation, the
   handoff fires.* It cannot guarantee a workflow is driven to completion
   at all. That residual limit is the same markdown-honesty boundary
   ADR-0031 already acknowledged for risk measurement (item 7) and is
   documented, not hidden. The optional `engineer-hook-backstop` /
   `orchestrator-hook-backstop` subtasks narrow it further: the repo
   already ships SessionStart/PreCompact/Stop hook bindings
   (`plugins/engineer/hooks/hooks.json`,
   `plugins/engineer/adapters/codex/hooks/hooks.json`) on which a
   late-reinjection backstop can ride — subject to the documented Codex
   `/hooks` trust boundary (`plugins/orchestrator/core/skills/finalize/SKILL.md`).

8. **A mandated regression test guards the wiring.** Because the failure
   mode is silent (a refactor that drops the sidecar call reverts to the
   passive gap with no error), each wired completion script gains a test.
   The test is host-free and deterministic: spawn the CLI on a temp
   workflow, assert (a) exit 0, (b) **stdout byte-for-byte unchanged**
   (path-only / JSON contract intact), (c) the projection **file** was
   written and (d) a bounded advisory reached stderr, and (e) the
   terminal state mutation actually landed. It must **not** assert on the
   current checkout branch — `currentGitBranch` shells out under
   `repoRoot` and returns empty on detached/non-git
   (`plugins/engineer/scripts/state.mjs:655`), which would make the test
   environment-dependent. Existing host-free projection/risk tests are the
   precedent (`tests/runtime/test-footer.mjs`, `test-context.mjs`).

### Why script-level (B), not runbook-level (A)

The `handoff-surface-map` compact lens leaned toward **(A) wiring at the
command-runbook level** (call session-handoff as a separate runbook step
after the mutation) on the Foundation axis — it keeps the scripts
untouched, so there is trivially no cycle and no stdout risk. That lens
**under-weighted the Essence axis for the activation goal**: a runbook
step is *also* markdown prose, so (A) does not escape the very
prose-dependence this amendment exists to remove — it would re-state the
passive gap in a different file. **(B) script-level firing** fires from
code on the completion path without depending on the agent reading prose,
and the constraints that disfavored it (cycle, stdout) are fully solvable
with the lazy-import precedent (decision 3) and the file/stderr channel
(decision 2). On the decisive Essence + Foundation axes, B wins once
Essence is scored correctly; A survives only as the trivial-speed option
that does not actually activate.

B is **not** the only code-level trigger — the repo also ships host hook
bindings (SessionStart/PreCompact/Stop), so a **hook-backed variant**
("C", fire from a host hook) also escapes prose. C is deferred to the
optional `*-hook-backstop` subtasks rather than chosen as the primary,
because hooks are host-conditional (Codex requires `/hooks` trust, not
non-interactively provable) whereas the completion scripts run on every
host. B is the host-independent primary; C is the complementary backstop.
This ordering is consistent with the macro plan's pre-committed direction
("sidecar firing at must-run completion scripts").

### Scope — founder deferred

`founder` is a shipped L3 persona that copied the workflow machinery
including `session-handoff.mjs` (ADR-0036), and therefore has the same
firing surfaces: `setTerminal()` (`plugins/founder/scripts/state.mjs:2274`),
a path-only `set-terminal` CLI (`:3284`), and
`computeFounderProjection` (`plugins/founder/scripts/session-handoff.mjs`).
This activation macro **explicitly excludes** founder-side wiring — its
subtasks cover engineer and orchestrator only. Founder-side activation is
**deferred** (consistent with founder skills already marking deeper
ADR-0031 integration "future work"); when taken up it follows this
amendment's same eight decisions verbatim, since founder's surfaces are
structurally identical to engineer's.

### Implementation ordering (for the sidecar subtasks)

Per the Plan-verify peer: implement a **shared per-plugin sidecar helper
first** (compute projection → write file → best-effort stderr advisory →
catch-all → no stdout), then wire it into the mutation helper call sites.
The helper runs **after the mutation succeeds and after lock release**, so
it computes against terminal (not pre-terminal) state and never holds the
lock during projection I/O.

### Consequences

**Positive**: the continue-vs-fresh handoff fires from the completion
path instead of from hope-the-agent-reads-the-footer prose; the projection
model is unchanged (pure extension); stdout contracts and the L2/L3 → L1
dependency direction are preserved; the failure mode is guarded by a
regression test.

**Negative**: each completion script gains a lazy-import + emit step and a
test; the wiring is spread across engineer + orchestrator scripts (the
later sidecar subtasks); the honest limit (decision 7) means firing is
script-enforced, not host-enforced.

**Neutral**: surfacing shifts from a footer-prose step to a script-emitted
stderr advisory plus the (still prose-rendered) footer — the footer
remains, but no longer the *only* trigger.

This amendment governs the remaining activation subtasks: `engineer-sidecar`
and `orchestrator-sidecar` (wire the emit into each plugin's completion
scripts), `runtime-unsupported-kind` (honest unsupported-kind reporting),
and the optional `engineer-hook-backstop` / `orchestrator-hook-backstop`
(host-hook backstops that narrow the decision-6 limit).

## Superseded text 2026-12-07 — the Status section before the move

The Status section as it stood until the move to the ADR-0070 layout. Its
first paragraph pointed at the June amendment, now the record above; the two
notes after it recorded amendments by other ADRs, whose rules now stand in
Decision items 1 (ADR-0045 §2.1, 2026-07-19) and 6 (ADR-0044 §4,
2026-07-18), each marked.

Accepted (amended 2026-06-22 — *active firing via completion-script
sidecar*; see [Amendment](#amendment-2026-06-22-active-firing-via-completion-script-sidecar) below. The original projection-model decision stands unchanged; the amendment adds how it **actively fires**.)

**Alternatives §Approach A's reader-boundary rejection narrowly amended
by [ADR-0045](../0045-entry-time-proposal-surfaces.md) §2.1 (2026-07-19),
scoped to the entry-brief observer only.** The rejection stands for the
completion/handoff seam: personas keep computing and pushing their own
projections, and runtime's footer path stays push-not-pull. For the
*entry* surface only, ADR-0045 authorizes one runtime-owned, read-only
observer (the `runtime:context entry-brief` arbiter) over
persona/orchestrator state through a **versioned, tolerant parser layer**
that degrades to `indeterminate` on any schema drift, parse failure,
ambiguity, or scan overflow instead of interpreting. Approach C
(persona-produced neutral entry projections) remains the recorded
escalation shape if that parser's drift cost materializes.

**Decision §6's second-artifact clause narrowly amended by
[ADR-0044](../0044-session-generic-handoff-capture.md) §4 (2026-07-18).**
§6 ruled that cross-session persistence of the next-session prompt
"reuses the existing `runtime:context` artifact rather than introducing a
second state-like artifact" — a ruling that governed the in-workflow
prompt-persistence surface and did not contemplate a turn-frequency
automatic producer, for which the append-only run ledger is structurally
unsuitable. ADR-0044 §4 authorizes the session-capture **slot**
(`.agentic-plugins/state/runtime/session-capture/`) as a second,
bounded-by-construction artifact home for the out-of-workflow limb only;
everything else in §6 — non-mutating runtime, no host-session mutation —
stands.

## Amendment 2026-12-07 — projection version 2 (R2, reader)

**Why.** [ADR-0074](../0074-interactive-continuation-and-session-advice.md)
Decision 6, item 5 gives the handoff projection `next_step_session` in a new
projection version, which the runtime footer renders in place of
`recommended_session`'s two values; Decision 7, item 2 has the runtime read
that version in a release before any producer writes it, and Decision 7,
item 5 names this amendment. Subtask R2-runtime-readers of macro 13
(`macro-plan-20261206T135803Z-befc3c`) ships the reader. This amendment is
also ADR-0031's move to the ADR-0070 layout (its item 7: an ADR moves when it
is next amended).

**What changed.** Decision item 2 gained `projection_version` and
`next_step_session`, and its `workflow_kind` list names the four kinds
ADR-0043 §1 admitted (the code has read them since; the list had not been
updated). Decision item 5 gained the firing rules of the amendment of
2026-06-22, folded from its eight decisions under their numbers; that
amendment's text is above as it was written, under its own heading, so its
anchor and the code comments citing "ADR-0031 amendment decision N" still
resolve. The Status section's notes, two amendments by ADR-0044 and ADR-0045, moved into Decision items 6 and 1, their text kept as the superseded-text record above, and Status keeps only the status.

**Choices made here, and why** (Plan-verify of the subtask,
`plan-verify-20261207T005506Z-19cbce`, every finding adopted):

- **A version key, not a new field alone.** The bounded projection rejects an
  unknown key, so a field added without a version would make every older
  runtime refuse the whole projection without saying why. The version is read
  first, so a newer one is refused as a version this runtime does not read.
- **Version and field are checked before the unsupported-kind path.** That
  path keeps the projection's routing, which becomes a next command; a
  projection whose versioned fields cannot be trusted keeps none.
- **Version 1 normalizes and renders byte for byte as before**, absent or
  explicit: the normalized projection gains the two keys only for version 2,
  and the handoff gains `next_step_session` only when a projection carried it.
- **Only a measured reading outranks a projected `either`.** ADR-0074
  Decision 6, item 4 makes context a reason only when measured in the session
  that cites it. The footer's `--context-state-source measured` is such a
  reading; a declared value, a capture's recorded risk (`runtime:context
  status`) and `check --risk` are not, so they never turn `either` into
  `new`. Under version 1 a supplied red still decides as before.
- **The action quotes the route; it does not call it a command.** A routing
  may be prose (`commit then /orchestrator:next`). The next-session action of
  a projected value says "follow the workflow's route (…) and it resumes".
  `next_command` names the routing for `either` as well as `new`, since a new
  session works there too (Decision 6, item 2, rule 5).

**Live citations moved.** ADR-0031's own `path:line` citations in its
Context and Decision item 7 point at the lines where the text now stands;
ADR-0063's citation of the June amendment's decision 7 points at its record
here and names Decision item 5, rule 7; ADR-0044's three citations of the
June amendment point at its record here, and ADR-0045's two of Approaches A
and C at their lines now (all three were already stale before the move).
The folds of ADR-0043 §1 and §2 (the founder and designer kinds, their
onboarding and the `emitHandoff` opt-in, 2026-07-12) carry their own dated
markers, linked to ADR-0043, which holds their record, and the June
decision 4's composition note and the agent's refinement of the risk,
dropped by a first draft of the fold, stand in rule 4.

**What the writers of the later subtasks must keep** (each also stands in
Decision item 2, a review of the code finding that a history-only gate binds
no writer).

- A producer emits `projection_version: 2` only once this reader is released
  and installed on both hosts, with the Codex pin advanced (ADR-0061): an
  older runtime refuses the projection, and the persona sidecar then renders
  no footer. Its fallback writes version 1 unversioned.
- A version-2 producer emits `next_step_session` only beside a fresh
  `next_step_detail` recording the same value, and its routing must resume
  the next step in a new session (the action promises it), the case of a
  workflow archived by then included.
- The SessionStart backstops (the persona and orchestrator one-shot
  messages built from the handoff slot) copy only identity, archive gate
  and routing today; a writer that puts version 2 in a durable slot first
  makes them carry `next_step_session`, or a missed footer loses it.
- Once a producer emits version 2 the runtime keeps reading it; a rollback
  is a forward fix.
- The persona routing-preflight region
  (`persona-pipeline/regions/routing-preflight-policy.md`) says
  `next_command` is given only for `fresh_or_resumed`; under version 2 it is
  given for `either` too, and the writer slice changes that text with its
  producer.

**The critique's changes.** An independent review (a Codex peer and two
local reviewers) found `runtime:context status` printing the capture's
stored action as `recommended next action` after a projected `new`, the
third review to raise the pairing: `status` now labels the capture's action
and prompt as saved at capture, and its freshness value as the stored
handoff's, under version 2 only. It also found a version-2 projection with a
missing kind lending its route, a fieldless version 2 normalizing to a key
the normalizer refuses, and no test that a red recorded in a stored capture
leaves `either` standing; each is fixed and tested, and hand mutations of
each fix fail the suite. The refine's verification of that patch found the
merged guidance's session credited to the capture's freshness where the
projected `new` had decided it, and a version-2 kind holding a newline
counted as a named unsupported kind: the guidance now names what decided its
session, and version 2 names an unsupported kind only by a single-line
name. It also asked that Decision item 2 state the footer's explicit-action
and `closed` precedence and that rule 1 carry the orchestrator's opt-in,
which it now does.

**Known limits, left as they are.** The footer's stored-capture lookup and
its prompt pointer are read apart from the projection, as under version 1
(C16): a stale capture still reports its own freshness verdict and pointer
beside a projected value, and the projected action does not cite the
capture. `runtime:context check` takes no host, so its action quotes the
route as the producer wrote it; a projection shared across hosts is rare,
and the footer, the completion surface, localizes it. ADR-0074 Decision 7,
item 5 amends ADR-0031's Decision and its firing rules; this record amends
the Decision (item 2) only. The firing part, the footer rendering before the
continue-check and its note when the proposal printed after the check
differs, waits for that check (ADR-0074 subtask C2).

**Migration bytes.** The ADR was 24,900 bytes, its June amendment inline; it is now 18,969 bytes, which a reader loads to reach the last decision.
