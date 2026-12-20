# ADR-0063 history: Autopilot — owner-launched fresh-session driver (Claude-only)

This file is the record: amendments, implementation notes and superseded text
of [ADR-0063](../0063-autopilot-fresh-session-driver.md), each as it was
written. The ADR states the current decision (ADR-0070). Records written as
dated text inside the ADR's decisions are gathered here under the date and
subject they carried, each passage under the place it stood.

## Amendment cascade (applied on acceptance, 2026-09-29)

The accepting commit applied these blocks as written, except in three places:
- item 1's date is filled in;
- item 6 cites ADR-0045 §5, not §16 (§Status);
- item 8's status column reads Accepted.

**1. ADR-0035 — Status block, after the ADR-0044 paragraph:**

```markdown
**§2 / §4 cross-referenced by [ADR-0063](0063-autopilot-fresh-session-driver.md)
(YYYY-MM-DD, domain S1).** ADR-0063 adds exactly one named effect domain —
**S1 (owner-launched fresh-session spawn)** — executed by the orchestrator
Claude adapter, **not by runtime**. Runtime's tiers and §4 ceiling are
unchanged: runtime still MUST NOT start, resume, fork, compact or switch host
sessions, and `runtime:context entry-brief` stays R0. See ADR-0063 D1 and the
§4 note below.
```

**2. ADR-0035 §4 — after the tier-E1 amendment blockquote:**

```markdown
> **Cross-reference — domain S1 (owner-launched fresh-session spawn),
> [ADR-0063](0063-autopilot-fresh-session-driver.md):** the "hidden host
> startup" line above continues to bind runtime without exception. ADR-0063
> authorizes, **outside runtime**, exactly one shape of host startup: the
> orchestrator Claude adapter's foreground driver, started by an explicit owner
> invocation, spawning **new** `claude -p` processes (never resuming, forking or
> compacting an existing session) under an owner-declared, never-escalated
> permission posture, with §3 invariants 2–10 adopted by reference, a finite
> per-step timeout, and child-only process-group termination. This is a bounded
> cross-reference, not a precedent for runtime-hosted session control.
```

**3. ADR-0031 §6 — appended note:**

```markdown
> **Note ([ADR-0063](0063-autopilot-fresh-session-driver.md)):** §6 continues to
> bind runtime. The `fresh_or_resumed` recommendation may now be *acted on* by
> the owner-launched autopilot driver outside runtime, which rotates at every
> step boundary and never compacts. §7 is unchanged for the footer: the driver's
> context sensor is scoped to its own worker streams. The Amendment item 7
> residual ("cannot guarantee a workflow is driven to completion") narrows, for
> autopilot runs, to "the driver halts at owner gates".
```

**4. ADR-0019 §1 — appended note:**

```markdown
> **Note ([ADR-0063](0063-autopilot-fresh-session-driver.md)):** the same-host
> runbook path is unchanged. The autopilot driver invokes `/orchestrator:next`
> and `/engineer:<verb>` inside fresh `claude -p` worker processes; each worker
> runs this same-host path in full (exports, engineer Phase 0, Phase 4 writeback
> in one process). `--peer` (PR-F) stays deferred and is not used for workers.
```

**5. ADR-0029 §3 — appended note (closed-enum sibling of `next_action`):**

```markdown
> **Amendment ([ADR-0063](0063-autopilot-fresh-session-driver.md)):** the compact
> durable next-action (selected_next + one-line rationale + next_command) keeps
> its free-text form for humans. Forward-decision verb completions additionally
> persist its closed-enum projection as flat scalars `next_step_kind`
> (`verb | commit | owner-decision | done`), `next_step_verb` (present iff
> kind=verb) and `next_step_confidence` (`HIGH | MEDIUM | LOW`). Confidence
> otherwise has no durable home. Machine consumers read only the closed-enum keys
> and never parse `next_action`.
```

**6. ADR-0045 §5 — amendment (entry-brief 1.1 rows):**

```markdown
> **Amendment ([ADR-0063](0063-autopilot-fresh-session-driver.md)):** the §5 state
> table (packaged as `session-capture-contract.md` §16) gains rows for engineer
> `next_step_*`, `awaiting_owner_*` (engineer and macro), and an unapproved macro
> plan (`plan_approval_status=pending`). Commands stay synthesized only from
> the table, never from stored text; a set `awaiting_owner_gate` or a pending
> approval yields `owner-choice-required`.
> Schema `runtime-entry-brief-1.1` adds closed enums only. R0 is unchanged: no
> writes, no consumption. Row design: ADR-0063's plugin change specification §3.
```

**7. ADR-0062 — appended note (autopilot and landing):**

This item replaces the draft's amendment of ADR-0019 §4. ADR-0062 superseded
that part of §4 before this ADR was adopted.

```markdown
> **Note ([ADR-0063](0063-autopilot-fresh-session-driver.md)):** completion is
> unchanged — `/orchestrator:done` records it after the pull request merges. In
> autopilot mode verbs do not set the terminal marker; only the verb-chain
> commit surface (`/engineer:commit`) does, and a subtask with nothing to commit
> is archived and then completed with `/orchestrator:done --no-commit`. The
> autopilot driver never pushes, opens or merges a pull request: it waits for
> the owner's landing, records it by running `/orchestrator:done` once
> `state.mjs resolve-landing` reports the merge, and halts `awaiting-landing`
> when nothing else can be dispatched (ADR-0063 D3a).
```

**8. `docs/adr/README.md` — index row:**

```markdown
| [0063](0063-autopilot-fresh-session-driver.md) | Autopilot — owner-launched fresh-session driver (Claude-only): adds one named effect domain **S1 (owner-launched fresh-session spawn)** executed by the orchestrator Claude adapter, **not runtime** (ADR-0035 §2/§4 cross-referenced, runtime ceiling unchanged); one command per fresh `claude -p` worker hosted over stream-json (background tasks survive, model re-invoked on completion); deterministic gate policy over closed-enum state (`next_step`, `awaiting_owner`, `plan_approval`) with halt-on-judgment and a closed halt reason set; boundary-based rotation with a context sensor as guard (oversize halt, PreCompact abort); `manual` + allow/deny posture, never escalated; ADR-0062 unchanged — the owner lands each pull request and the driver records the landing through `/orchestrator:done`, halting `awaiting-landing` when nothing else can run; ledger + terminal halt signal, no plugin notification; Codex non-parity documented | Proposed |
```

## Implementation note 2026-09-29 — S0 (headless-safe runbooks)

- **"Claude-provided" is a load-time substitution, not an environment
  variable.**
  - Claude Code 2.1.284 writes the plugin's path in place of the braced
    `${CLAUDE_PLUGIN_ROOT}` when it loads a plugin command or skill body. It
    leaves the bare `$CLAUDE_PLUGIN_ROOT` alone, and that is empty in a Bash
    tool call (probe B). Measured with a `--plugin-dir` probe and with this
    repository's directory marketplace.
  - So every command block that uses the root now opens with
    `CLAUDE_PLUGIN_ROOT="${AGENTIC_<PLUGIN>_ROOT:-${CLAUDE_PLUGIN_ROOT}}"`.
    When that is still empty, it falls back to the newest cached version.
    Only release directory names count: `X.Y.Z` without leading zeros,
    optionally with build metadata whose identifiers are all non-empty. `sort -V` alone ranks a prerelease or a
    stray name above the newest release. The resolution order in D5 is
    unchanged.
  - Path references in command prose use the braced form too, so the model
    reads where the skill files are.
- **On a directory marketplace the substituted path is the marketplace
  source.** On the owner's machine that is the repository's `plugins/<name>`,
  not the install cache. An interactive session there therefore runs the
  working tree's scripts with the text it loaded. A worker still runs the
  installed version, because the driver's `AGENTIC_<PLUGIN>_ROOT` exports come
  first (D5 Env).
- **No `rm` in runbook shell.** No runbook writes a temporary file it would
  have to remove:
  - stderr passes straight through;
  - the decide context is printed
    ([ADR-0027](../0027-decide-skill-multi-axis-evolution.md) amendment of this
    date);
  - `/orchestrator:done` pipes its note to `state.mjs --reason-file -`;
  - `/orchestrator:abort` and `/orchestrator:finalize` take the step-2 tally
    from the shim's exit status;
  - the args-file reader removes what it read
    ([ADR-0059](../0059-runbook-argument-transport.md) amendment of this date).
- **Runbook defects found on the way.** `/abort` and `/finalize` had four:
  - They ended with exit 0 when find-active or find-macro failed, because
    `$?` inside an `if !` branch is the negation's status.
  - Their step-2 gate skipped its check when the tally file was missing.
  - Their step-2 shim logged a child of the macro it could not read and moved
    on without counting it, so step 3 closed the macro over a live child.
  - Phases 1–3 read what Phase 0 set, but nothing said to run them in one
    shell. Run one per Bash call, they called `/scripts/state.mjs`, and
    Phase 3 printed success anyway.

  All four are fixed. The runbooks now say to run Phases 0–3 in one Bash
  invocation, and each later block stops when Phase 0 has not run in its
  shell. `tests/orchestrator/test-abort-finalize-runbook.mjs` runs the blocks
  to show it.
- `tests/plugin-shape/test-headless-safe-runbooks.mjs` pins both rules, and
  `scripts/mutation-specs/headless-safe-runbooks.mjs` shows each check fails
  on the defect it guards.
- **The plugin-root hint (D5)** is no longer needed by an installed version
  that carries S0.

## Implementation note 2026-09-30 — S1 (engineer schema 1.4)

- **Schema 1.4** adds the D6 engineer fields as six optional flat scalars:
  `next_step_kind`, `next_step_verb`, `next_step_confidence`,
  `awaiting_owner_gate`, `awaiting_owner_since` and `awaiting_owner_pointer`.
  - An absent key means null.
  - Validation is per key, so a file on disk schema 1.3 may carry them, and a
    write never changes a file's schema.
  - The engineer gates are `scope-routing`, `decide-conflict`,
    `recurring-finding`, `staging-set` and `pr-handling`. `plan-approval` and
    `plan-conflict` live on the macro, and `duplicate-workflow` is not stored.
- **Their position matters.** A 1.3 reader keeps keys it does not know in its
  forward-compat carrier and writes them after every key it knows. The six
  keys come after `parent_writeback_at`, which is where that puts them, so a
  1.3 reader's write leaves them byte for byte. A test builds such a reader
  from this build minus the six keys.
- **Formats the plugin change specification left open:**
  - `awaiting_owner_since` has the form the state script writes for its own
    timestamps, `YYYY-MM-DDTHH:MM:SSZ`, and must be a real instant.
    `Date.parse` alone would turn 2026-02-30 into 2026-03-02.
  - `awaiting_owner_pointer` is `path#anchor`. Both parts are non-empty, use
    only `[A-Za-z0-9._/-]`, and the pointer has no leading `/` and no `..`.
- **CLI:**
  - `append` and `set-terminal` take `--next-step-kind`, `--next-step-verb`
    and `--next-step-confidence`, which replace all three keys at once. The
    verb is required exactly when the kind is `verb`.
  - Every flag in this CLI takes a value, so clearing is
    `append --clear-next-step true`, parsed strictly. It cannot be combined
    with the `--next-step-*` flags; `--clear-next-step false` is the default
    and changes nothing.
  - `awaiting-owner-set` defaults `--since` to now. Setting the gate that is
    already set replaces its pointer and since; a different gate is refused.
  - `awaiting-owner-clear` is refused when no gate is set, when the gate named
    is not the one set, and when `AGENTIC_AUTOPILOT` names an autopilot run.
    The keys are deleted, so it appends
    `### Owner gate resolved: <gate> at <iso>` with the since and pointer it
    cleared (Q2).
  - Input is checked before the file lock is taken, and the frontmatter is
    checked again before it is written, so an inconsistent set never reaches
    disk.
- `tests/engineer/test-state-schema-14.mjs` and the last block of
  `tests/engineer/test-state-schema-forward-compat.mjs` cover this.
  `scripts/mutation-specs/engineer-schema-14.mjs` shows each check fails on
  the defect it guards.

## Implementation note 2026-09-30 — S2 (orchestrator schema 1.2 + plan approval)

- **Schema 1.2** adds the D6 macro fields as six optional flat scalars:
  `plan_approval_status`, `plan_approval_approved_at`,
  `plan_approval_plan_hash`, `awaiting_owner_gate`, `awaiting_owner_since`
  and `awaiting_owner_pointer`. They come after `terminal_marker`, where a 1.1
  reader's forward-compat carrier writes keys it does not know, so a 1.1
  reader's write leaves them byte for byte. The macro gates are
  `plan-approval` and `plan-conflict`; the since and pointer formats are S1's.
- **Invariants.** `approved_at` and `plan_hash` are present exactly when the
  status is `approved`, and the three `awaiting_owner_*` keys appear all or
  none. The specification required a pending plan to carry a macro gate. The
  converse holds too, because both macro gates concern the approval: a macro
  gate is set only while the plan is pending.
- **`plan_hash`** is sha256 over JSON with sorted keys and no whitespace. The
  input is `plan.subtasks[]` in order, each projected to `id`, `label`,
  `branch`, `blocked_by`, `verb`, `profile` and `topic`. An absent or null
  field is left out, because the serializer drops a null optional field, so
  a plan hashes the same before and after it is written. The order of
  `blocked_by` counts. `state.mjs plan-hash` prints the hash and the
  projection it covers, so no other plugin recomputes it.
- **Transitions.** Each is one write under the macro's lock:
  - `plan-set`, from any state, gives `pending`. The gate is
    `plan-conflict` when `--verdict conflict` is passed, and `plan-approval`
    otherwise.
  - `awaiting-owner-set --gate plan-conflict` raises `plan-approval` to
    `plan-conflict`.
  - `awaiting-owner-clear --gate plan-conflict` returns it to
    `plan-approval`.
  - `plan-approve` gives `approved` with no gate.

  The specification contradicted itself here. `plan-set` sets
  `plan-approval`, and the conflict path's later `awaiting-owner-set` would
  then refuse a different gate under the engineer contract. A later write would
  also leave a window in which another session could approve the disputed plan
  (the Codex review reproduced it). `/orchestrator:plan` knows its verdict
  before it writes the plan, so `plan-set` takes it and sets the conflict gate
  in the same write. Raising `plan-approval` to `plan-conflict` is still the
  one change of gate that `awaiting-owner-set` allows. Clearing
  `plan-conflict` does not leave the plan without a gate, because it is still
  pending. `plan-approval` is never cleared, only resolved by approving. This
  is the method of owner decision D7, which is still open.
- **`plan-set` revokes on every write.** That includes a write that leaves
  the hash unchanged: the specification says any plan edit revokes, and a
  re-plan is what the owner re-approves. Progress writes do not revoke an
  approval: `subtask-update`, the engineer terminal note and
  `bulk-subtask-status`.
- **`plan-approve`** takes `--expect-hash`. It is refused when that hash
  differs from the current one, while `plan-conflict` is set, on an empty
  plan, on a terminal macro, and under an autopilot run. Approving the same
  hash again writes nothing. Two cases are allowed, because each is the
  owner acting on a plan they were shown:
  - a macro planned before 1.2, which has no approval keys;
  - a stale approval, one whose hash a 1.1 writer's plan change no longer
    matches.
- **`next-ready`** adds `approval: {status: approved|pending|absent,
  hash_ok: true|false|null}` on every output shape.
- **`/orchestrator:approve`** and its Codex mirror show every field the hash
  covers, the topic included, then approve with `--expect-hash` set to the
  hash shown. `/orchestrator:plan` passes its verdict to `plan-set`; the
  state script computes the pointer from the macro's state home.
- **Pointer anchors are labels.** `#macro-plan` names the frontmatter
  `plan` block, and `#ensemble-synthesis` names the plan's Plan-verify
  synthesis: its `plan-verify` entry in `ensemble_results`, and the
  `### Ensemble synthesis` phase note that `/orchestrator:plan` appends.
  Neither is an HTML id: a macro collects one synthesis per revision, so a
  fixed id would be ambiguous, and the owner finds the section by name.
- **Not in S2:** the `/orchestrator:next` gate (S6) and the entry-brief rows
  (S7). Until S6 lands, nothing refuses to dispatch an unapproved plan: the
  documentation says the autopilot "is to" dispatch only an approved plan.
  - For S7: a plan hash is 64 hex characters, which the state scripts'
    secret scrubber (`[a-fA-F0-9]{32,}`) redacts. A reader that scrubs the
    frontmatter text before it reads the hash loses it.
  - A macro that `/orchestrator:finalize` or `/orchestrator:abort` closes
    keeps its approval keys as they were.
- Tests:
  - `tests/orchestrator/test-state-schema-12.mjs`;
  - `tests/orchestrator/test-approve-runbook.mjs`, which runs the approve block
    and `/orchestrator:plan`'s note + ensemble block in bash and zsh;
  - the last two blocks of `tests/orchestrator/test-state-schema-forward-compat.mjs`,
    one with a 1.1 reader derived from this build and one with the released
    1.1 code, read from the tag `plugin-orchestrator-v0.14.1` (skipped in a
    clone without it);
  - `tests/plugin-shape/test-autopilot-enum-parity.mjs`, which holds the
    engineer and orchestrator copies of `isAutopilotRun` and the pointer
    shape equal.

  `scripts/mutation-specs/orchestrator-schema-12.mjs` shows each check fails
  on the defect it guards, the lock included.

## Implementation note 2026-09-30 — S6 (`/orchestrator:next` approval gate)

S6 closes the gap the S2 note leaves open: `/orchestrator:next` now refuses,
under an autopilot run, a plan the owner has not approved at its current hash.

- **One decision point.** `state.mjs approval-gate --workflow-path <macro>
  --host claude|codex --subtask-json <subtask>` decides; `planApprovalGate`
  is its function. It reads
  the approval from `planApprovalState`, the facts `next-ready` reports, and
  `isAutopilotRun` for the mode. The runbooks neither compare hashes nor match
  `AGENTIC_AUTOPILOT` themselves, so the run-id pattern keeps the one copy per
  plugin that `tests/plugin-shape/test-autopilot-enum-parity.mjs` holds equal,
  and both hosts get the same decision and the same text.
- **Where it runs.** `commands/next.md` Phase 1, after the dispatch-ready
  validation and before Phase 2, for an explicit id as well as for the
  automatic pick (`subtask-readiness` reports no approval). The Codex mirror
  runs the same command with `--host codex`.
- **Autopilot.** Only an approved plan whose hash matches proceeds. A plan
  pending approval, one changed since it was approved, and one with no
  approval recorded are refused: `✗ plan-unapproved — …`, then
  `Pointer: <path#anchor>` and the owner's action, exit 1. The pointer is the
  macro's `awaiting_owner_pointer` when a gate is set (`#ensemble-synthesis`
  under `plan-conflict`), and `<macro file>#macro-plan` otherwise.
- **Bound to the selection.** The runbook dispatches the subtask as its
  selection step read it, which is an earlier read than the gate's. The gate
  therefore takes that subtask (`--subtask-json`) and, under autopilot,
  refuses it unless it equals the approved plan's entry for its id in every
  field the hash covers. Without this, a plan rewritten and approved between
  the two reads passed the gate while the old subtask went on to dispatch (the
  Codex review reproduced it in bash and zsh, by explicit id and automatic
  pick). The refusal tells the worker to run `/orchestrator:next` again.
  Interactive dispatch is not refused over it.
- **Interactive (D3 = a).** Never refused. One warning line for a plan pending
  approval, and also for one whose approved hash no longer matches: the
  specification names only pending, but D4 treats a mismatch as unapproved,
  and staying silent would present a stale approval as valid. A macro with no
  approval keys (planned before 1.2) and an approved plan get no line.
- **Not a lock.** The gate checks at dispatch. A `plan-set` that lands between
  the gate and Phase 5's `subtask-update` revokes the approval after the
  check, and the dispatch goes on with the subtask as it was approved; the
  driver's own policy (D4 rule 3, S8) halts before the next step.

  *Note 2026-10-20 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md),
  slice 4, accepted 2026-10-20):* the gate is unchanged.
  An approval that changes the plan joins the run locks as an admission, so
  it is refused beside a live run of the macro. A `plan-set` followed by an
  approval between two of the driver's looks therefore no longer passes
  unseen: the approval is refused, and the run halts at its next look. An
  approval that changes an in-progress subtask's topic or profile records a
  rebinding of its child, and is also refused while that lane is held, has
  a release awaiting comparison or has a persona operation open. The
  dispatch comparison accepts the rebinding only under the current
  approval, and for an active child only once the child has been told
  (ADR-0068 Decision 8).
- Tests: `tests/orchestrator/test-next-approval-gate.mjs` covers the function
  over every approval state in both modes, the binding, the CLI, the runbook
  block and Phase 1 end to end in bash and zsh (explicit id and automatic
  pick, and a plan replaced and approved between selection and gate), and the
  Codex mirror's snippet, run as written. `scripts/mutation-specs/orchestrator-next-approval-gate.mjs`
  shows each check fails on the defect it guards.

## Implementation note 2026-10-01 — S3+S4 (verb runbook deltas and `/engineer:commit`)

S3 and S4 land together: once autopilot verbs stop writing the terminal
marker, only the commit surface can close a workflow. The rules the runbooks
follow live in one file, `plugins/engineer/core/skills/_shared/references/autopilot-mode.md`.

- **Every mode decision is made in code.** A runbook never matches
  `AGENTIC_AUTOPILOT`:
  - `state.mjs autopilot-preflight [--surface verb|commit]` runs in Phase 0
    before any write. Interactively it prints nothing. Under an autopilot run
    it prints the rules for that surface. With an owner gate set it refuses
    under autopilot; interactively it prints the gate, its pointer, how it is
    resolved and the clear command.
  - `state.mjs finish-verb` is each verb's last write, in both modes.
    - Interactive: the old `set-terminal summary-complete` plus the next step,
      so the footer prints as before.

      *Note 2026-10-19 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md),
      accepted 2026-10-20):* not while the workflow's
      subtask is held or has a kept lane park, nor while a run of its macro
      is live: then it records the next step and leaves the terminal marker
      unset, as under autopilot, and the driver resumes the lane from that
      step (ADR-0068 Decision 2, item 6).
    - Autopilot: the next action and next step only. The terminal marker is
      turned off, an inherited one included, and the handoff sidecar is
      skipped. A pending peer ensemble is refused.
    - `set-terminal` with the marker on (the default) is refused under
      autopilot.
  - `phase7-commit.mjs --mode autopilot` is `/engineer:commit`'s whole step.
- **`next_step`.**
  - The six verbs pass kind, verb and confidence to `finish-verb`.
  - Phase 0's resume clears the next step.
  - Phase 0's resume write, Phase 2's note and Phase 2's `ensemble-commit`
    stop the block when they fail. Before, the final write ran anyway, so a
    failed write could still publish a next step.
  - The entry-routing contract states the projection, including `done`, and
    amends its "confidence has no durable home" paragraph (item 5 above).
- **Owner gates.** Specification §1.4 and D6 have the pausing surface set
  the gate, in either mode:
  - `decide-conflict`, `recurring-finding` and `scope-routing` are recorded in
    both modes. `finish-verb --owner-gate <gate> --owner-gate-anchor <label>`
    writes the gate and the next step `owner-decision` in one write, at the
    proposal's own confidence. The workflow stays non-terminal until the owner
    resolves the gate.
  - `staging-set` and `pr-handling` are autopilot set points, where the
    specification places them. Interactively the owner answers in the dialog.
  - Recording a gate turns an inherited terminal marker off in the same
    write, whichever path records it. A workflow waiting on its owner is not
    complete, and a refusal after the owner's resolution would otherwise leave
    the old marker in front of a Stop hook that sees HEAD moved.
  - They are resolved by D7's specification method, D7 still being open:
    decide's Owner selection step, refine's Owner decision step, interactive
    `/engineer:commit` for `staging-set`, and `awaiting-owner-clear` for the
    rest.
    - `awaiting-owner-clear` now takes `--next-step-*` and `--resolution`.
      The owner's decision in words, the clear and the next step it implies
      are one write. The next step therefore never becomes runnable without
      the decision behind it, and a failure cannot leave the `owner-decision`
      the gate recorded. Every resolving block uses it, resolves the workflow
      itself rather than relying on an earlier Bash call, and stops when a
      write fails.
  - The Stop hook's gate 5 means a workflow with a gate pending is not
    archived. The same holds in the branch-agnostic sweep, including for a
    workflow whose branch was deleted.
  - Anchors are labels, as in S2. `autopilot-mode.md`'s table is the source,
    and a shape test holds the anchors the runbooks and `phase7-commit.mjs`
    use to it.
- **Ceremonies.** The rules are stated where each ceremony lives:
  - the presentation-mode offer and "Recommended: X. Proceed?";
  - critique's MINOR pick;
  - each verb's Autopilot section;
  - the approval points inside the decide, compose and refine skills. Their
    own "wait for the user" instructions would otherwise stall an unattended
    step, since Claude commands run those skills too.

  compose and refine never commit.
- **Peer collection.** The six verb launch blocks ran the runner behind a
  shell `&`. That detaches it from the host's background-task tracking: under
  stream-json hosting the step can end before the peer does, and a model left
  waiting has nothing to wait on. Probe E saw workers sleep-poll for a peer;
  that the detached runner is why is an inference. The blocks now run the runner
  in the foreground of a host background task (Claude: `run_in_background`),
  and `ensemble-protocol.md` states the rule. The designer and founder
  runbooks keep the `&`; they are outside this slice.
- **`/engineer:commit`** is a new meta command with a Codex skill, over the
  ADR-0028 driver. Its changes to the driver:
  - **`classifyNoChanges`** decides what a clean tree means. Plan reports it,
    and execute and close act on it:
    - `recovery` is the A2 fast path, on its old condition;
    - `close` needs a clean `git status`, HEAD at the baseline, no marked
      commit, `next_step_kind: done`, and a workflow that is not an
      `/engineer:start` one;
    - `blocked` carries one of `partial-commit`, `unmarked-commits`,
      `next-step-not-done`, `no-baseline`, `git-probe-failed`,
      `status-not-clean` or `start-workflow`.

    `git diff --name-only HEAD` alone cannot prove a clean tree: it does not
    show a staged change the working tree reverted. Both endpoints of a
    rename count, so a rename into workflow storage is a deletion outside
    it.
  - **`--mode close`** writes `close-complete` with the marker, then archives
    the workflow: its HEAD never moved, so the Stop hook would not. It prints
    no handoff, whose projection would read the unmoved HEAD as blocked and
    advise a commit.
    - A close stopped between its two writes is finished by running it
      again.
    - The handoff a Stop hook renders for such a workflow names that rerun,
      not a commit.
    - The Stop hook never notes a `close-complete` workflow on its parent.
  - **Execute** takes the workflow out of its terminal state (`beginCommit`:
    `phase-7-commit`, marker off) once every subject is checked, before the
    first commit, and before the A2 fast path's gates.
    - Before this, a split failing at its second commit left an interactive
      verb's inherited marker in front of a Stop that saw HEAD moved. That
      Stop archived the half-committed workflow and noted its first commit on
      the macro.
    - `/engineer:start` gains only the phase name on a failed Phase 7 (ADR-0028
      §P5 note).
    - Execute and close refuse while an owner gate is set, in both modes.
  - **`--suggested-subjects`** uses plan mode's `inferSubject` for every
    commit, single or split, so no subject passes through a shell.
  - **`--mode autopilot`** refuses:
    - outside an autopilot run;
    - on an `/engineer:start` workflow;
    - over an owner gate;
    - with a pending peer ensemble, before anything is committed.

    On a clean tree it recovers, closes or refuses. It stops at `staging-set`
    when `ask_user` is true, when the workflow did not begin on a clean tree
    (its recorded status digest is not the digest of an empty status), or when
    the index is pre-staged: only the owner can tell pre-existing hunks from
    the workflow's own. Otherwise it commits with the suggested subjects and
    `--strict-cc`.
  - **Under autopilot** every staging bypass is refused with exit 2:
    `--confirm-non-interactive`, `--non-interactive`, `--accept-current-tree`,
    `--include-extra` and `ACCEPT_CURRENT_TREE=1`. So are `--mode execute` and
    `--mode close`: they run only from inside `--mode autopilot`, so no direct
    call steps around its clean-baseline and pre-staged rules.
  - **The next step is left as it was on a commit.** `done` means the
    no-commit close (D6), so writing it after a commit would send the driver
    to `--no-commit`. A routine commit sets no `pr-handling` gate: waiting to
    land is read from state (D3a).
- **Outcomes S8 reads.** This refines D3a's "archived with its terminal marker
  set". Once a workflow is terminal its phase is the outcome, and `next_step`
  is history:

  | durable state | meaning |
  |---|---|
  | active, not terminal (commits may exist) | in progress, or an interrupted commit: `/engineer:commit` recovers it |
  | archived, terminal, `commit-complete` | committed: check the landing (D3a) |
  | archived, terminal, `close-complete` | closed without a commit: `/orchestrator:done <id> --no-commit` |
  | active, terminal | the archive has not run (a Stop gate failed, or a close stopped before its archive): `/engineer:commit` again |

- **Capability floor for S8.** The S0 note explains how runbook text and
  scripts can come from different versions. The released engineer 0.23.0
  scripts have no `autopilot-preflight`, `finish-verb`, `--mode close` or
  `--mode autopilot`. With them, a verb's Phase 0 fails before any write,
  which a test checks against the tagged scripts. The driver has to require
  the engineer release that carries S3+S4 before it starts a run.
- **Known limits.**
  - The suggested subject's type follows the workflow's last verb, so a
    compose → critique → commit chain suggests `chore`. The squash title the
    owner lands is what reaches `main`. *(2026-11-04, C163: no longer a
    limit. The type is checked against the files each commit touches, and
    under autopilot the commit worker writes the subject. ADR-0028 §P6, its
    implementation note of that date.)*
  - The model-judged set points (`recurring-finding`, `scope-routing`,
    `pr-handling`) are pinned by shape tests, not by code; the driver's halts
    are the backstop.
- Tests:
  - `tests/engineer/test-autopilot-verbs.mjs` (state);
  - `tests/engineer/test-engineer-commit.mjs` (the driver against sandbox
    repositories, including the half-commit Stop case and the spec §1.9 chain);
  - `tests/engineer/test-verb-runbook-autopilot.mjs` (the blocks as written in
    bash and zsh, including the released 0.23.0 scripts);
  - `tests/plugin-shape/test-engineer-autopilot-runbooks.mjs` (placement and
    anchors).

  `scripts/mutation-specs/engineer-autopilot-verbs.mjs` shows each check fails
  on the defect it guards.

## Implementation note 2026-10-01 — S8 (the driver and `/orchestrator:autopilot`)

S8 ports the handoff prototype into `plugins/orchestrator/adapters/claude/autopilot/`
and replaces its four shims with the state the earlier slices added. The
driver is one loop — observe, decide, act, verify — over seven modules:
`observe.mjs` assembles the view through the owning plugins' CLIs and git,
`policy.mjs` decides from it (pure), `worker.mjs` hosts each step, `ledger.mjs`
keeps the run's record and locks, `roots.mjs` resolves and checks the plugin
roots, `driver.mjs` runs the loop, and `cli.mjs` is the entry of
`commands/autopilot.md` and of the optional launcher.

- **The shims are gone.**
  - SHIM-1: the next step and owner gates are read from the engineer workflow
    (`next_step_*`, `awaiting_owner_*`) and the macro. The worker's structured
    report stays as a cross-check (owner decision D11, 2026-10-01): it names the
    engineer workflow it echoes, and a report that disagrees with the state halts
    `owner-choice`. It never allows a step.
  - SHIM-2: `plan_approval_*` through `next-ready`'s `approval`.
  - SHIM-3: the plugin-root hint is removed. S0 is released, and the capability
    floor below requires releases that carry it; the appended system prompt keeps
    only the step rules.
  - SHIM-4: `/engineer:commit`.
- **Owner decisions taken for S8 (2026-10-01).**
  - D5: the model plan is asked before each start — `owner-default`, `mixed`
    (judgment verbs on the owner's default, compose and refine on sonnet/medium,
    the mechanical steps on sonnet/low) or `sonnet`. `/orchestrator:autopilot
    start` asks; a terminal start asks on its TTY; anything else must pass
    `--models` (or `--model`/`--effort`).
    *Note 2026-11-12 ([ADR-0071](../0071-autopilot-step-model-from-settings.md),
    Proposed):* on acceptance the plans become suggestions, and the
    `autopilot_*` settings a plan of their own: with a key set and no flag a
    start takes them without asking; with none set this decision stands.
  - D10: budgets stay finite, as D1 requires, but out of the way: 60 steps, $250
    a run, $25 and 60 minutes a step, 24 hours a run. The run's caps bound each
    step too (a step may spend only what is left, and run only until the run's
    deadline), a killed worker that reported no cost is charged its whole step
    budget, and a time bound under 60 seconds is refused rather than raised.
    The state is read before the budgets, so completion on the last step the cap
    allowed is completion.
  - D11: the report is kept as a cross-check (above).
  - D13: the launcher ships (`launcher.template.mjs`); `preview` prints the
    command that installs it, and nothing installs it for the owner.
- **The step table** (D3) is the closed set the policy renders from; only
  identifiers checked against a closed alphabet enter a prompt:
  `/orchestrator:next <id> --workflow=<macro>`, `/engineer:<verb>`,
  `/engineer:commit`, `/orchestrator:done <id> --workflow=<macro>`,
  `/orchestrator:done <id> --no-commit --workflow=<macro> <fixed reason>` and
  `/orchestrator:finalize --workflow=<macro>`. The macro is pinned on the first
  look, so a later step finds it whatever branch is checked out.
- **D3a, landing.** A subtask whose engineer workflow is archived terminal is
  checked with `git fetch origin <integration>` and `state.mjs resolve-landing`:
  merged → `/orchestrator:done`; `no_pr` or `not_merged` → it waits; any other
  answer → `owner-choice`. `close-complete` → `/orchestrator:done --no-commit`.
  When nothing else is dispatchable and a subtask waits, the run halts
  `awaiting-landing` with each branch's push and pull-request commands (none
  for a branch outside `[A-Za-z0-9._/-]`). Several subtasks may be in progress
  at once; the prototype's "more than one in progress halts" rule is gone.
  Success is the archived macro — and only for the plan the owner approved:
  an archived macro whose plan changed during the last step halts
  `plan-unapproved`. `gh` is found through PATH, the seam the tests use.
- **Rules the review added (Codex Plan-verify, round 1).**
  - Every live engineer workflow that claims the macro must be the active child
    of an in-progress subtask; a dispatch interrupted before it recorded the
    subtask in progress halts instead of dispatching beside it.
  - An archived child is held to the same linkage as an active one (parent,
    subtask, branch, id): a plan revision that moves an in-progress subtask to
    another branch keeps its old engineer id.
  - A live workflow in `phase-7-commit` (an interrupted commit) or in a terminal
    commit phase routes to `/engineer:commit`, never to its stale next step; an
    `/engineer:start` workflow, a detached child and a pending peer ensemble halt.
  - `--next` replaces only the judgment halts of the active engineer child
    (low confidence, an owner decision, no next step) and goes through its
    step's prerequisites. Its grammar is `/engineer:<verb>`,
    `/engineer:commit` and `/orchestrator:next [<subtask>]`:
    `/orchestrator:done` and `/orchestrator:finalize` run exactly when their
    prerequisites hold, so forcing one could only skip a prerequisite (round 2
    reproduced a forced `--no-commit` completing unlanded work).

    *Note 2026-10-20 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md),
    slice 4, accepted 2026-10-20):* the owner may also
    give a lane its next step while a run lives, as an instruction: the same
    grammar without the dispatch, and the same reach (it replaces the
    recorded step and its judgment halt, goes through the step's
    prerequisites, and leaves every gate, error and landing refusal
    standing), except that it never replaces an interrupted commit, which
    runs again first; with a note for the child, applied at the lane's next
    step boundary. A forced step on a lane with a pending instruction that
    carries a step is refused (ADR-0068 Decision 7).
  - Each step has a postcondition beyond "something changed": a dispatch leaves
    the subtask in progress with an active child; a commit archives, commits or
    sets a gate; a done completes the subtask; a finalize archives the macro.
    A commit recovery the Stop hook keeps refusing therefore halts once instead
    of repeating.
- **The worker's loaded plugins are checked at init.** The `system/init` event
  lists the plugins the worker loaded, with their paths and versions. Measured
  on the owner's machine (2.1.286): on a directory marketplace they are the
  marketplace checkout, so commands, skills and hooks come from that checkout's
  branch while the runbooks' scripts come from the pinned roots. The step is
  aborted before its first turn when a loaded orchestrator, engineer or runtime
  lies inside the repository the run drives (`owner-choice`: drive a separate
  worktree), or differs from the pinned version, or from what earlier steps
  loaded (`version-drift`). Roots inside the repository are refused at start for
  the same reason.
- **Pushes are blocked at the git level too.** Measured on 2.1.286: Claude
  Code's Bash rules match a command's leading words, so `git -C <dir> push`
  passes `Bash(git push:*)`, with or without a wildcard rule. Each worker's
  environment therefore carries `GIT_CONFIG_*` entries that rewrite a push to any
  https, http, ssh or git URL, and to each remote's own URL, to a scheme no
  remote helper serves (`pushInsteadOf`; `insteadOf` for an explicit pushurl,
  which git exempts from `pushInsteadOf`). Every push form fails at once; local
  pushes and fetches are untouched. `git@` covers the scp-style form of
  common hosts. A remote whose explicit pushurl equals a fetch URL cannot be
  covered without breaking the fetch, so the driver refuses to start on such a
  repository and says how to remove the redundant pushurl. Left open: an
  scp-style URL with another user that is no remote's URL.
- **The environment.** Beyond D5's list, the worker loses the launching
  session's `CLAUDE_CODE_SESSION_*`, `CLAUDE_BG_*` and `CLAUDE_RELAUNCH_*`
  variables (a background session's permission rules travel there), and the
  dispatch contract variables an outer session may have exported
  (`AGENTIC_PARENT_WORKFLOW`, `AGENTIC_ORIGINATING_SUBTASK`, `AGENTIC_PROFILE`,
  `AGENTIC_TOPIC`, `AGENTIC_HOST`, `CLAUDE_PLUGIN_ROOT`).
- **What a killed step leaves.** A peer runs detached from the worker's process
  group, so after a step that was aborted or failed, the driver cancels the peer
  runs that step left pending — on any engineer workflow of the macro, so a
  dispatch killed before it recorded its subtask in progress is covered —
  through engineer's own `peer-runner cancel`, which verifies the process
  fingerprint. A step that ended normally with a peer still pending halts for the
  owner instead.
- **Starting and stopping a worker.** Everything that can fail is set up before
  the worker is spawned, and the worker is recorded in the run's locks before it
  receives its prompt: a driver that dies in between leaves a worker with nothing
  to do, which exits when its stdin closes. An abort sends SIGTERM to the
  worker's process group, and SIGKILL five seconds later to a worker that has
  not exited. Once the worker has exited, output a descendant still holds is
  abandoned after three seconds rather than waited on.
- **Nothing a step started outlives it in its process group.** A step is over
  only once its worker's process group is empty. After every step, aborted or
  not, the group is sent SIGTERM (unless an abort already sent it) and is
  polled; five seconds after the signal, what is left gets SIGKILL. The driver
  releases its locks and exits only after that. Round 3 reproduced a driver that
  exited before an unreferenced SIGKILL timer fired, leaving a member that
  ignores SIGTERM running with no lock to show it. The ledger records
  `group_teardown` for each step: `empty`, `terminated`, `killed`, or
  `lingering` when a process outlives SIGKILL. A `lingering` step halts
  `worker-failed` whatever else it did, and the run keeps its lock entries,
  which name the worker's process group. Such an entry stays live while the
  group has members, so no run starts beside them; round 4 reproduced a run
  that went on to its next step. A process group under that id whose leader
  is provably another process does not count. POSIX reuses neither a pid nor
  a process group id while a group of that id exists, so a reused worker pid
  means the worker's group had ended. Round 5 reproduced a dead run's lock
  held by such an unrelated group. Only a different start time proves a
  reused pid. On macOS the fingerprint also holds the command line, which a
  wrapper that execs `claude` in place changes without becoming another
  process; round 6 reproduced a live worker's lock taken that way.
- **Locks.** There are two:
  - one per macro under the main worktree (D8);
  - one per worktree, because two runs of different macros must not switch one
    checkout's branch.

  A lock is a directory. Each run that wants it adds an entry of its own,
  `h-<pid>-<random>.json`, written whole. An entry records the driver and,
  while a step runs, its worker. It is stale only when both are gone, and a
  fingerprint that cannot be read counts as live. A process that has exited
  but that its parent has not yet reaped counts as gone, although
  `kill(pid, 0)` still finds it. The start time is compared first: an exited
  process that started after the recorded one is a stranger that reused the
  pid, not the recorded process having exited (round 8). The fingerprints are the driver's own
  (`processFingerprint`): `/proc` on Linux, and on macOS `ps` run in the C
  locale. peer-runner's `fingerprintForPid` reads the start time in the
  caller's locale, and its pattern fits only the C locale. Measured under
  ko_KR on 2026-10-03: the start time then swallowed the command line. The
  start alone could not be compared, and two processes in different locales
  fingerprinted the same process differently. A run holds the lock when,
  after adding its entry, it finds no other live entry. Otherwise it removes
  its own entry and retries after a random pause. It is refused when another
  run already holds the lock, or on its last attempt.

  Only entries whose runs are gone are removed, and no participant reuses
  another's name, so no run removes a live participant's entry. "Gone" holds
  only for the record it was judged on. An entry is read, then its processes
  are checked, so a gone entry is read once more after the check. Only an
  unchanged one is removed: only its owner writes it, and the check found that
  owner dead. Round 4 reproduced the failure this prevents. An owner recorded
  its worker and died between another run's read and its check, and that run
  removed the entry and started beside the worker. Two runs
  cannot both hold the lock: whichever added its entry second sees the first
  one's. This replaces the takeover protocol of rounds 1 and 2. Rounds 2 and 3
  each reproduced two holders in it: a paused contender lost an age-expired
  takeover, and then three contenders reclaimed one dead owner's takeover at
  the same time.

  The run takes its locks after its first look at the state. It looks again
  once it holds them and decides its first step from that second look.
  Round 6 reproduced the race this closes: a run that finished in between
  left a halt, and the new run stepped past it.
- **`stop`** signals only a pid it can prove is the run's process: alive, with
  a readable fingerprint that matches the lock's record. Liveness alone, which
  errs toward "held" for the lock, is not enough to signal. The pid it signals
  is one of:
  - the driver, which then empties its worker's group and records the halt;
  - when the driver died, the worker's process group, which `stop` empties
    itself the same way. It reports success only once the group is empty.
- **The ledger** writes a step's `started` record before the worker is spawned
  and its `finished` record after; `status` pairs them and names a driver that
  died mid-step.
- **Entry-brief.** Entry-brief 1.0 has no next-step rows (S7 has not shipped), so
  the driver composes the view itself (D8 = a) and uses the brief as a guard:
  `indeterminate`, `no-branch-context`, two live workflows competing on the
  branch, or a lead outside the step table halt `owner-choice`. The entry-capture
  lead and a leaderless `owner-choice-required` are normal between steps.
- **Not in S8:** the V1 harness (`e2e-macro.sh` still drives the prototype's
  interface), S7's entry-brief rows, worktree lanes, a dashboard row, and
  cross-run retention of the autopilot ledger (each raw worker stream is capped
  at 64 MiB).
- **Known limits.**
  - The denylist and the git-level block are guardrails, not a sandbox: a
    worker with `Bash` can reach the network another way (`curl` stays allowed,
    owner decision D17), and `gh` subcommands with global flags first pass the
    `Bash(gh pr:*)`-style rules.
  - The ADR-0059 args-file library's header still names four packages; the
    orchestrator copy is byte-identical, and the header is corrected in all five
    copies by a later change (one that touches those packages anyway).
- Tests: `tests/orchestrator/test-autopilot-policy.mjs` (every step and reason),
  `-worker.mjs` (a fake `claude`), `-ledger.mjs`, `-observe.mjs` (real state, a
  bare origin, a fake `gh`), `-driver.mjs` (the loop end to end with a scripted
  worker that runs `phase7-commit --mode autopilot` and the real Stop hooks,
  including the landing round trip), `-cli.mjs` (the runbook blocks in bash and
  zsh, the launcher); `tests/plugin-shape/test-orchestrator-plugin.mjs` (Claude
  only, no Codex skill) and `test-autopilot-enum-parity.mjs` (the driver's copies
  of the engineer enums and the D4 reason set).
  `scripts/mutation-specs/orchestrator-autopilot-driver.mjs` shows each check
  fails on the defect it guards.

## Amendment 2026-10-08 — worktree lanes (ADR-0067)

The Status section recorded it so:

- Amended by [ADR-0067](../0067-autopilot-worktree-lanes-and-proposals.md)
  (2026-10-08): R2's halt wording; D1's worktree-lanes clause; D3's
  `/orchestrator:next` row and D4's proceed rules 1, 2, 4 and 5, per lane;
  D4's gate enum, its `version-drift` and `budget` halt rows and its Lanes
  paragraph; D5's Spawn paragraph and Env; D8's ledger location, run
  directory list and Lock bullet.

ADR-0067 changed these places in their text, with no dated note in this
file; the wording it replaced is in ADR-0067's own applied amendment cascade.

## Amendment 2026-10-13 — bounds and the report close (C105, C136, C127, C123)

The Status section recorded it so:

- Amended 2026-10-13 by the owner's review decisions C105 and C136 (recorded
  outside this repository): D1's Bounded property, D4's proceed rule 6 and
  its `budget` row lose the run's wall clock; D7's guards and D4's
  `step-oversized` row retire the size halt, a step's size being an
  observation. Each place keeps its text and carries a dated note.

In D1, the Bounded property:

- **Bounded.** Max iterations, a total cost cap, a per-step `--max-budget-usd`,
  and a per-step wall clock. On timeout or abort the driver may kill **only the
  worker process group it spawned** (the ADR-0035 §4 child-only rule).
  *Amendment 2026-10-13 (C105):* these, with a halt and `stop`, are the
  bounds. No run wall clock bounds a run: a step that starts late gets its
  whole per-step wall clock. The `--max-time` option that set one is
  removed, and an args file that still passes it is refused as an unknown
  option.

In D4, proceed rule 6:

6. Budgets remain: iterations, total cost, wall clock. *Amendment 2026-10-13
   (C105):* the run's wall clock is removed. Iterations and total cost
   remain, and each step's own wall clock (D1) still bounds that step.

In D4, the halt table's `step-oversized` and `budget` rows:

| `step-oversized` | the step's peak context exceeds the oversize threshold (D7). *Retired 2026-10-13 (C136):* never raised; a step's peak context is recorded, an observation (D7) |
| `budget` | iteration, cost or time cap reached, or a rate-limit window that cannot reopen before the deadline ([ADR-0067](../0067-autopilot-worktree-lanes-and-proposals.md) Decision 6). *Amendment 2026-10-13 (C105):* there is no time cap and no deadline: the iteration or cost cap, or a rate-limit window that throttles new lanes with no reset time while nothing runs to refresh it |

In D5, after Session hosting:

*Amendment 2026-10-13 (C127, C123):* a worker that has finished its runbook
can leave a background task pending (a test run, a monitor), and item 3 then
held the step open to its wall clock: of the 11 step timeouts the owner
measured over the 264 steps run before this change, 8 ended that way. The step report gains a required boolean,
`waiting_on_background`: `true` in a report the worker files while it still
waits on a background task's notification (the provisional report, which also
says `failed`), `false` in its last. The worker's appended rule 6 says both.
- **Close on a finished report.** Item 3 stands, and one more close is added:
  when the last `result` is not an error and its report is valid in every
  required field with `waiting_on_background: false`, stdin closes after the
  2 s debounce even with background tasks pending. That close is armed once
  per result: other stream events, the task list moving included, do not
  push it back, and a new result, a task notification or an abort disarms
  it. A worker that exits before it fires is not closed on its report. A
  report that says it waits, or that is missing the field or invalid in
  another, keeps today's wait.
- **Shutdown after it.** A worker that has not exited 10 s after that EOF gets
  SIGTERM on its group, and SIGKILL 5 s later. Nothing after the EOF re-arms
  the grace. The group teardown of item 4 then ends what is left: the
  abandoned background tasks. An abort (timeout, PreCompact, interrupt,
  provenance) keeps its precedence throughout: it disarms the close and runs
  its own escalation.
- **Judging it.** `verifyStep` does not judge the exit status of a step closed
  on its report while that report is still the last result and is not an
  error: a signal of the teardown is not the step's failure. A result that
  arrives after the EOF ends that exception, never the record of the EOF. A failure report still halts
  `worker-failed`, a lingering group still halts, and a last report that says
  it still waits, from a worker that exited, halts `owner-choice` (or
  `worker-failed` when it says `failed`).
- **Ledger.** The step's `finished` line records `report_eof` (stdin was
  closed on a finished report), `closed_on_report` (that close still holds),
  `abandoned_background` (each `{task_id, task_type, description, run_id}`,
  the tasks pending at the EOF), `report_teardown` (`null`, `signalled` or
  `killed`) and `peer_settlements`.
- **The step's peers.** A peer runs detached from the worker's group, so the
  teardown does not reach a peer run the step left pending. `finish-verb`
  already refuses under autopilot while a peer is pending on its workflow,
  so such a run is one left after the verb's last write, or on another
  workflow that claims the subtask. On this success
  path (any step whose stdin was closed on its report) the driver cancels each run that became pending during the step on its
  own subtask's engineer workflows (the same scope as after a failed step,
  [ADR-0067](../0067-autopilot-worktree-lanes-and-proposals.md) Decision 6), then
  settles it from its ledger with `peer-runner settle` and no verdict: a run
  that failed, was cancelled or was abandoned is recorded `failed`, one that
  completed with no usable answer `degraded`. A run that completed with an
  answer is not settled, since no synthesis took it: the step halts
  `owner-choice` naming it. The step is judged before this cleanup, and the
  next decision reads the state after it. A cancellation that does not go
  through keeps the run's open-run record for the next run's cleanup; a
  settlement that does not leaves the pending row, which the policy halts on
  until it is settled. Either halts the step with the command to run. A
  step that changed nothing but such a peer row then halts `no-progress`:
  the row alone passed the progress check, and the next decision would run
  the step again. With
  lanes the work runs off the loop, in the lane's checkout. The run refuses
  to start on an engineer without `peer-runner settle`.
- **Known limits.** A peer whose pending row was never recorded is not
  found, as after a failed step. `peer-runner cancel` signals the run's
  verified process; a detached descendant that leaves its group is not
  reached. A dead run's cleanup still cancels without settling.
  `peer-runner cancel` reads the run's status before it verifies the
  process, so a peer that completes in between is recorded cancelled, and
  then settled `failed` though it had an answer; closing that race is the
  engineer's.
- **C123.** The serial driver checks for an interrupt once more after the
  last await before a spawn (the drift check's root resolution), and an
  interrupt there releases the step's reservation and ends the run
  `interrupted` with no worker started and no `started` line, before any
  drift the same resolution found. A run with lanes already yields at that
  point.

In D7, Occupancy and the `step-oversized` guard:

- **Occupancy.** Per assistant message it is
  `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`.
  Percent is that divided by `result.modelUsage.<model>.contextWindow`.
  *Amendment 2026-10-13 (C136):* a `modelUsage` key may carry a window
  suffix the stream's model name lacks (`<model>[1m]`). The key as written
  decides first, then every key that is the model once a bracketed suffix is
  dropped from both, the largest window among them.
- **Guards.**
  - `step-oversized`: halt after the step if the peak exceeds 25% of the window
    (configurable). The step or verb should be split.
    *Amendment 2026-10-13 (C136):* retired, with its `--oversize-pct`
    option. A step's size is an observation: the ledger records each step's
    `peak_ctx`, `peak_pct` and `context_window`, and no halt reads them. Over
    the 116 verb steps the owner measured, every size band ended normally 86%
    of the time or more, and each abnormal end was a worker failure of
    another cause. What a step's result shows (critique, a recurring finding,
    a postcondition, the tests) is what halts.

## Amendment 2026-10-14 — document deliverables converge (C120)

**The problem.** A document subtask (an ADR, a runbook, other prose as the
main artifact) under autopilot did not converge. Every critique reviewed the
whole document again, so each round found new MINOR or MAJOR points in text
no refine had touched; refine fixed them, the next full critique found more,
and the model-judged recurring-finding rule could not tell a finding that
survived a fix from a new one in unchanged text. Code does not show this: its
review is held to the change set, and tests decide most findings.

**The rule.** A document deliverable gets one full critique. After a refine,
the next critique reviews the passages the refine changed and the findings it
targeted (a *scoped* critique). A new finding outside those passages is left
open for the owner (`### Left open` in the note), unless it is CRITICAL, which
refine carries. Every CRITICAL and MAJOR finding open in the ledger is
refine's work, targeted before or not, so a prior finding a refine skipped
still blocks. A finding a refine targeted that a critique leaves open is
*recurring*, and fixing it again is the owner's call (`recurring-finding`). A
code deliverable keeps the full critique and the judged recurring rule.

**What is a document.** The artifact set is every path that differs between
the workflow's `git_baseline.head` and the working tree (the state homes left
out). The deliverable is a document only when that set is not empty, every
path is a regular Markdown file ending in `.md` or `.markdown` (`.mdx`
carries code), no changed line, on either side, blank lines included, is or
may be code, and no path's code is changed by its prose: the sequence of
CommonMark code blocks and HTML blocks in the old text, each block's kind,
info string and content, is the one in the new text. A line is code when
either of two readers says so:

- *Reader 1*, a stateless over-reading with no fence pairing and no container
  tracking, so nothing in it can be paired or tracked wrong: every line from
  the file's first fence-like line (one holding three or more backticks or
  tildes, wherever they sit) to its last; every line whose leading white
  space reaches column 4 at the line start, or five columns past a
  block-quote or list marker in its prefix (tabs to the next multiple of
  four), with no paragraph exception; each blank run between two such lines;
  and each such line's neighbours.
- *Reader 2*, the CommonMark reference parser (commonmark.js): every line a
  code block spans, fenced or indented, fence lines included, and every line
  an HTML block spans, whatever its tags (a `<pre><code>` block carries a
  command as text, and a list of tags would pass one it does not name). CommonMark also
  ends a line at a bare CR, which git does not, so a text holding one is read
  as code throughout (its parser lines are not git's).

Reader 2 settles where an unclosed or mis-paired fence ends, which reader 1
cannot without pairing; reader 1 covers what the specification reads as text
but an agent may run (an indented line CommonMark joins to a link definition's
title or a paragraph). Markdown can execute, and a runbook's shell block is
code. Other prose formats stay full: a `.txt` name is no evidence
(`CMakeLists.txt`, `requirements.txt`), and reStructuredText and AsciiDoc have
code block forms the test does not read.

*Note 2026-10-15 (the owner's ruling on the recurring M3 finding).* Three
refine rounds each fixed the reported cases of a hand-written classifier that
paired fences and tracked containers, and each Refine-verify found new
CommonMark cases where a command edit read as prose (a quoted fence closed
early, a rejected closer that desynchronized later fences, code characters
read as container markers, a paragraph exception that trusted a link title,
a blank line inside indented code). The union above replaces that classifier.
On the owner's prototype measurement (not peer-verified), of 204 all-Markdown
commits on `main` the earlier classifier called documents, the union keeps
183, and it only ever moves a change from document to code. Reader 2 is the
persona scripts' first third-party code: commonmark.js 0.31.2 (BSD-2-Clause,
with the MIT notice of one derived file), its self-contained
`dist/commonmark.min.js` vendored byte for byte as
`persona-pipeline/files/scripts/lib/vendor/commonmark.min.cjs` under a copy
notice that carries its LICENSE, the npm tarball's shasum and the sha256 of
the upstream bytes, which a test checks; `review-scope.mjs` loads it with
`createRequire` on first use. It is a parser of a frozen specification, read
for its code blocks and HTML blocks only (their positions, and the kind, info
string and content the block-sequence rule compares), so it is updated only
for a CommonMark release or a parser fix that changes those, by replacing
the bytes, the LICENSE and the two hashes together. Refine-verify of the union
found one more shape: an explicit HTML code block (`<pre><code
class="language-sh">` with a command inside) is an HTML block to CommonMark,
not a code block, and reader 1 has no rule for it, so a changed command there
read as prose. The owner widened reader 2 to every HTML block, with no tag
list: on `main` it moves 7 of the union's 183 documents to code (176 kept),
where counting only blocks that name `<pre>`, `<code>`, `<script>`,
`<textarea>` or `<style>` moved none but would pass a tag it does not name.
The closing critique then found that a change can leave every changed line
prose and still change code (its M1): dropping a list marker four lines above
a fence pulls an unchanged, unindented `rm -rf ~/work` into the fence, the
passage is only the edited line, and a new MAJOR at the command could be left
open. A fuzzer found 25 of 1,187 document verdicts whose code or HTML block
contents differed between the two texts. The owner ruled for the
block-sequence rule above, beside the union: it reads what the blocks hold,
not where, so prose that only moves a block changes nothing, and it only ever
moves a change from document to code. On `main` it moves none of the 176
documents.

**The evidence a fresh worker reads** is the review ledger,
`<state home>/reviews/<workflow id>.json`, written by `state.mjs` holding the
workflow's lock; no plan field and no frontmatter key is added (the plan's
field set is closed and hashed, and the ledger's name derives from the
workflow's). It holds one *generation* per critique (mode, reason, the
working tree it reviewed as a tree object, HEAD, the baseline, the artifact
set, the passages of a scoped one, its targets, the critique runs the
workflow had noted when it opened, open / closed / abandoned),
every finding with a workflow-wide id (`G<generation>-F<n>`), severity,
location, text, disposition (open / resolved / left-open) and the refine
attempts that targeted it, and one refine attempt per critique (`R<generation>`:
its targets and the tree it left). Each ledger has an id of its own, which
`critique-scope` prints and `critique-close` must name: ids restart in a
ledger that replaced another, so a close from before the reset is refused,
never applied to findings it did not see.

- `critique-scope` opens generation g at the working tree T, captured as
  `peer-snapshot.mjs` captures a snapshot, without materializing it, and
  prints the scope. A deliverable that is not a document records nothing,
  and a ledger an earlier critique left is moved aside, so a document that
  turned into code hands refine no findings its last critique never judged.
  So does a checkout the ledger cannot vouch for: a baseline that is not a
  full commit id resolving to a commit (a symbolic `HEAD` or branch moves
  with the checkout), or a working tree the capture cannot read (a conflicted
  merge, HEAD moving) or cannot vouch for (an index entry marked
  assume-unchanged or skip-worktree: `git add -A` keeps its staged blob, so
  an edit to that file would not be in T).
- `refine-record` (after the fix, before Refine-verify) records the targets
  and the tree the refine left; a later edit in the same refine re-records.
  It also prints `verify`, the mode the next critique would have on that
  tree: Refine-verify is scoped only when that is `scoped`, so it is held to
  the same conditions.
- `critique-close --ledger <id> --generation g` records the synthesis's
  findings and prints the disposition (`converged`, `carry`, `left_open`,
  `recurring`). It refuses when the checkout no longer holds T, or the
  ledger is not the one `critique-scope` named: findings are never held to
  text nobody reviewed. A generation a crashed run left open is abandoned by the next
  `critique-scope`.
- `review-status` prints the ledger for refine: its work (`carry`) and the
  recurring findings (a refine targeted it, and a critique closed since
  judged it unresolved; a target no critique has judged since its refine,
  such as one a partial critique did not report, is not one),
  which end it on the gate before any fix, unless the owner already cleared
  that gate with Fix now after the last critique's notes (the resume note a
  fresh worker writes after it does not count against the ruling).
- From a checkout that is not on the workflow's branch, whatever state its
  working tree is in, `critique-scope` and `refine-record` record nothing
  and leave the ledger alone, and `critique-close` refuses: a worktree sharing the state root never writes
  another branch's ledger. A ledger whose entries are malformed is moved
  aside and the critique is full; `review-status` reads it as no ledger. So
  is one whose stored passages are not line ranges on its artifact paths, or
  whose generation ids do not run 1, 2, 3 in order. A checkout whose HEAD git
  cannot read reaches the script all the same, which falls back.
- None of this stops a verb. The runbook blocks fall back when the script
  fails (an older release without the subcommands answers `unknown
  subcommand`): the critique runs unrecorded and full, refine reads no
  ledger, and a missing refine record makes the next critique full unless an
  earlier record of the refine saw the same tree. A critique whose close
  refuses counts as a full one the ledger did not record, and until a later
  critique closes the ledger vouches for nothing: `review-status` reads no
  ledger, `refine-record` records nothing and the next critique is full.
- A critique the ledger never opened a generation for (its `critique-scope`
  failed, an older release ran it, the checkout was on another branch or
  mid-rebase, a `/<persona>:start` lifecycle ran it in its own phase) is
  caught from the workflow file, which the critique writes in any case:
  `state.mjs append --verb critique`, which the critique command's resume and
  each critique phase of a lifecycle run, notes a marker line
  (`<!-- agentic: critique run -->`) before the phase note, and each
  generation counts those notes when it opens. An older release noted only
  the critique command's `Phase 0: Resume into critique` heading, which
  counts when no marker stands on the line before it; a critique an older
  release runs inside a lifecycle notes nothing and is not caught. A run
  that names no verb in its writes (a host skill used outside the commands)
  is not caught either, and its findings are not in the notes refine reads. More runs noted than the last generation counted (plus the caller's
  own run, for `critique-scope`) means a critique the ledger did not see:
  `review-status` and `refine-record` read no ledger, and `critique-scope`
  moves it aside and opens a full one. A run stopped before it reached
  `critique-scope` counts too, which costs only the scope.

**Scoped, or full.** A critique is scoped only when all of these hold, and
full otherwise, with the first that failed as its reason: the default review
profile (another profile is `partial`, below); no merge, rebase, cherry-pick
or revert in progress; a non-empty
document artifact set; a full generation closed in the ledger; a last closed
generation that is not partial; a refine recorded after it whose tree the checkout still holds
(nothing was edited after the record, and an older release's refine, which
records nothing, falls back); HEAD and the baseline unchanged since that
generation (no commit and no merge); the same artifact set (no path added,
removed or renamed); every target a ledger finding; and the tree the last
critique reviewed still readable (it is unreferenced, so `git gc` may prune
it, and a lost file is not an absent one). A full critique never
takes the left-open route: every CRITICAL and MAJOR it finds is carried, and
a prior finding it does not report again is resolved. A *partial* critique (a
profile other than the default, such as a single lens) judges only what it
reports: it resolves no finding it does not, leaves nothing open by scope,
and is never the full critique a scoped one starts from. A refine's targets
stay targets until a critique judges them (a full one judges them all, the
ones it does not report included): one a partial critique does not
report is open, it stays a target of the next partial critique, and since the
lens may not cover it, the omission is no judgment the recurring rule counts. A finding's severity
follows the latest judgment, except that a scoped or partial critique never
lowers a CRITICAL or MAJOR one, and references that disagree take the
highest. A scoped critique resolves a finding the refine did not target only
when the critique places it in a passage, in the current text (the ledger's
location is in the coordinates of the text it was found in, which the refine
may have shifted): elsewhere it read no text, so the verdict is noted and the
finding stays.

**Passages.** The diff from the last critique's tree to the current one, per
artifact path, at Markdown block level in the current text: a code or HTML
block as CommonMark reads it, a list or a table with no blank line in it, and a heading
are each one block. A
deletion anchors to the blocks just before and after it, with the deleted text
shown as before; a change that leaves a file with no block makes the whole
file the passage. A finding is in scope when its location overlaps a passage,
whatever scope the peer claimed, and when the review marks it in; a location
with no line range on a passage path counts in scope unless marked outside,
and a finding with no location cannot be shown outside. A location is read
the ways reviewers write it (`path:12`, `path:12-20`, `path:12:3`,
`path#L12`, `./path`, an absolute path ending in an artifact path); one on
a path the artifact set does not hold (a relative path that only ends in an
artifact path is another file) cannot be placed, and counts in scope.
A reversed line range is refused. A left-open finding reported again, not
CRITICAL, stays left open only when every report of it places it outside the
passages in the current text, or each scoped critique would pull it back
into refine; a report with no location is not placed outside (the ledger's
location may have shifted). A finding a refine targeted is judged as any
target, whatever it was before: left open, or resolved by an earlier critique
and edited again, it is carried when unresolved or given no verdict.

**The peer contract.** Scoped review and Scoped refine-verify templates (the
ensemble protocol's § Scoped re-check) give the peer the passages and the
findings by id, and ask one line per finding: id or NEW, a verdict for an id,
severity, location, in or outside, evidence. A target with no verdict, two or
contradictory ones counts unresolved. The convergence rule is the script's,
never the synthesis's.

**Precedence.** A `conflict` verdict ends on `peer-conflict` first. `converged`
only adds the commit route when the persona's own conditions also hold
(designer's accessibility veto and re-render, founder's gate verdicts).

**Plans.** `/orchestrator:plan` proposes an ADR or other document subtask
that would settle more than two decisions as chained slices of one or two,
each stating what it owns, the ADR number every slice claims and how later
slices amend it, at the cost of one landing round per slice. Advice, not a
`plan-set` rule.

**Known limits.**

- Interactively a verb's last write is terminal and the Stop hook archives the
  workflow; the next verb starts a new workflow with no ledger, so its
  critique is full. Under autopilot one workflow carries the critique-refine
  loop, which is where the loop did not converge.
- `/engineer:commit` commits the tree as it is; it does not check the tree the
  last critique reviewed, for any verb (not a property this rule adds).
- A `/<persona>:start` lifecycle runs critique and refine as skills, not as
  the commands that hold the ledger blocks, so its critique stays full; so
  does every critique on Codex, where the verbs run as skills.
- The ledger is not archived with its workflow and is not pruned.

Implemented in `persona-pipeline/files/scripts/lib/review-scope.mjs` and
`state.mjs` (the four subcommands), the regions `critique-scope-prepare`,
`critique-scope-close`, `refine-scope-record` and `ensemble-scoped-recheck`,
the vendored CommonMark parser (`lib/vendor/commonmark.min.cjs`), and the
orchestrator plan skill's Step 2. The capture now stamps its index
copies with the live index's times, so a same-size edit made in the second the
index was written is not missed (racy git). Tests:
`tests/persona-pipeline/_review-scope-suite.mjs` (real repositories, every
persona, run by one `test-review-scope-<persona>.mjs` each); `scripts/mutation-specs/review-scope.mjs`.

## Amendment 2026-10-14 — the ceremony gates (C120)

In D4, after the ceremony gates:

*Amendment 2026-10-14 (C120):* for a document deliverable, "CRITICAL + MAJOR"
is the open CRITICAL and MAJOR findings of the workflow's review ledger, a
scoped re-critique leaves a new non-CRITICAL finding outside the passages a
refine changed open for the owner instead of carrying it, and the
`recurring-finding` gate fires on the ledger's recurring findings only. Code
deliverables keep the rule above. § Amendment 2026-10-14 — document
deliverables converge (C120).

## Amendment 2026-10-14 — the landing report in the ledger (C123)

In D8, the run directory list:

- `landing.jsonl` (listed 2026-10-14, docket C123): one line per landing
  report the run published, each a subtask committed and not landed with its
  commit, its readiness (`sync`: ready, needs-sync or unknown), its overlap and
  the merge order. The macro's landing log under the main worktree holds the
  same records across runs ([ADR-0067](../0067-autopilot-worktree-lanes-and-proposals.md)
  Decision 7 and its note of that date).

In D8, Other rules:

- **Status** (listed 2026-10-14, docket C123): `agentic-autopilot status`
  reads these files, a run's landing records among them, one line each with
  its readiness; `status --json` prints them as `landing`, beside `run`,
  `steps`, `lanes` and `halt`.

## Amendment 2026-10-19 — lanes that keep going (ADR-0068, slice 1)

The Status section recorded it so:

- Amended 2026-10-19 by
  [ADR-0068](../0068-autopilot-lanes-that-keep-going.md) (accepted 2026-10-20): with
  lanes, a lane halt parks only its lane, and the owner can hold a lane and
  release it. R2, D4's halt table and Lanes paragraph, D6's `next_step`,
  D8's macro-scoped files and halt signal, and the S3+S4 note on
  `finish-verb` carry dated notes.

In Context, after the owner requirements:

*Note 2026-10-19 on R2 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md),
accepted 2026-10-20):* with lanes, a judgment point in a
lane parks that lane only, and the other lanes go on; the run-wide halts
still drain, and the run reports once nothing can start (ADR-0068 Decision
1).

In D4, after the halt table:

*Note 2026-10-19 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md),
accepted 2026-10-20):* the codes are unchanged, and with
lanes each halt has a scope, set by its cause, not by its code or by
whether it names a subtask. The run-wide causes are a closed list:
`version-drift`, `budget`, `plan-unapproved`, a gate on the macro, a halt
that names no lane of the plan (the other macro-level halts, the aggregate
halts), the run's footing wherever it is met (the baseline fetch, the
rollback fence), a finalize's halts, a done's once its worker started (a
done that could not spawn parks its lane), the checks on the driver's own
checkout, a worker group that outlived SIGKILL (in any lane, although its
code is the lane's `worker-failed`) and an unreadable holds directory; they
drain the run. `interrupted` aborts it. Every other halt is a lane halt and
parks only that lane (ADR-0068 Decision 1, item 1). Serial runs keep the
drain.

In D4, after the Lanes paragraph:

*Note 2026-10-19 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md),
accepted 2026-10-20):* only a run-wide halt drains. A
lane halt parks its lane while the other lanes go on, the park is kept for
the next run, and the lane is judged again once its record changes or the
owner releases it; a lane the owner holds is left alone (ADR-0068 Decisions
1 and 2).

In D6, under `next_step`:

  *Note 2026-10-19 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md),
  accepted 2026-10-20):* every persona operation of a
  macro's child also stays visible, from its first write to its last (the
  write that records `next_step`, the close without a commit, or, for a
  commit, its archive and the parent writeback after it), through one new
  field of the child and a record beside the macro's holds. A release can so
  tell that no persona operation is still open in a held lane, those begun
  before the macro had a holds directory included (ADR-0068 Decision 2,
  items 7 and 9).

In D8, after the run directory list:

*Note 2026-10-19 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md),
accepted 2026-10-20):* the macro-scoped files under the
main worktree gain the macro's holds directory,
`.agentic-plugins/runs/autopilot/holds/<macro-id>/`: the owner's hold
records, what the driver and the persona record beside them, and the lane
parks kept for the next run, under a lock of their own (ADR-0068 Decision
1, item 3; Decision 2, item 1).

In D8, under Halt signal:

  *Note 2026-10-19 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md),
  accepted 2026-10-20):* with lanes, the run ends when
  nothing runs and nothing can start, every remaining lane parked, held
  (its handoff done or pending, or its record unreadable), waiting to land,
  or blocked behind one of those, or the plan done; exit 2 keeps its
  meaning, and `halt.json` gives each lane its state and resolution
  (ADR-0068 Decision 1, items 7 and 9).

The note on `finish-verb` stands in the S3+S4 implementation note above.

## Amendment 2026-10-19 — stall detection and the driver's event file (ADR-0068, slice 2)

The Status section recorded it so:

- Amended 2026-10-19 by ADR-0068's slice 2 (accepted 2026-10-20): stall
  detection, log-only until the owner switches it on, and the driver's event
  file that the main session watches. D1's Bounded property, D4's proceed
  rule 6, D5's session hosting, D8's halt signal and Q5 carry dated notes.

In D1, the Bounded property:

  *Note 2026-10-19 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md), slice 2,
  accepted 2026-10-20):* a stall
  detector judges every step from its stream and its descendants' CPU. It
  records only, and the per-step wall clock stays the step's bound, until
  the owner switches it on after reviewing its verdicts; then a step stalled
  10 minutes is aborted, and the wall clock's default becomes an 8-hour
  emergency cap (ADR-0068 Decision 3).

In D4, proceed rule 6:

   *Note 2026-10-19 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md), slice 2,
   accepted 2026-10-20):* once the
   owner switches the stall detector on, a step is bounded by the stall rule
   and by the emergency cap (ADR-0068 Decision 3, item 8).

In D5, Session hosting item 4:

   *Note 2026-10-19 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md), slice 2,
   accepted 2026-10-20):* the host also
   keeps the time of the last stream event other than heartbeats and hooks,
   and the driver samples the worker's descendants' CPU. Log-only, the
   verdicts are recorded and nothing is aborted; switched on, a `stalled`
   verdict is one more abort, `stalled`, with the timeout's teardown,
   outranking a close on a finished report as every abort does. The detector
   stops watching at that close (ADR-0068 Decision 3).

In D8, under Halt signal:

  *Note 2026-10-19 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md), slice 2,
  accepted 2026-10-20):* beside
  these, the driver appends one JSON line per event (a park, a halt, a
  failed step, a finished commit, a stall verdict, the run's end) to the
  event file of its lock scope, `events/<macro-id>.jsonl` under the main
  worktree's `.agentic-plugins/runs/autopilot/` for a macro, and the main
  session watches it with the Monitor tool. The lines hold codes, ids and
  pointers, never free text; `--notify-local` is unchanged (ADR-0068
  Decision 4).

In Open questions, Q5:

  *Note 2026-10-19 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md), slice 2,
  accepted 2026-10-20):* the
  resolution stands. The driver's event file is part of the ledger, appended
  and read by local processes: no plugin notification, no egress, no
  ADR-0047 kind (ADR-0068 Decision 4, item 7).

## Amendment 2026-10-20 — driver-run verification and the heavy-work lock (ADR-0068, slice 3)

The Status section recorded it so:

- Amended 2026-10-20 by ADR-0068's slice 3 (accepted 2026-10-20): a
  verification step the driver runs with no LLM, and one heavy-work lock.
  D1's effect domain, D3's step model, D4's `no-progress` trigger, D5's
  worker contract and D8's Lock bullet carry dated notes.

In D1, Worktree lanes:

  *Note 2026-10-20 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md), slice 3,
  accepted 2026-10-20):* S1 also covers the driver's
  verification checks: each a kind the repository declares, read from the
  run's baseline, run as an argv array with checked arguments in the lane's
  checkout (serial: the driven checkout), in its own process group, which
  only the driver kills, with a worker's environment minus the run's
  admission token and autopilot flag, under the heavy-work lock (ADR-0068
  Decisions 5 and 6).

In D3, after the step table:

*Note 2026-10-20 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md), slice 3,
accepted 2026-10-20):* one more step, which runs no
`claude` process: when the child's next step is `verify` and the run offers
verification, the driver runs the requested checks with no LLM, records each
result in the workflow, and then dispatches the request's `on_pass` when
every check passed on the lane's current tree, leaves the request for later
when a stop, a hold, a drain or the driver's end cut the batch short, or
resumes the requesting verb otherwise. It costs nothing and is bounded by
the checks' timeouts, the batch's running time and its wait for the
heavy-work lock (ADR-0068 Decision 5).

In D4, after the halt table:

*Note 2026-10-20 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md), slice 3,
accepted 2026-10-20):* `no-progress` gains one trigger: a
verb that asks for the same checks again on an unchanged tree after a
verification batch in which they all passed or one failed (after a timeout
with no failure they run again). A batch is judged by its results, never
by `no-progress`, and its recorded results count as a change of the child
for the step it dispatches (ADR-0068 Decision 5, items 7 and 10).

In D5, after Permission posture:

*Note 2026-10-20 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md), slice 3,
accepted 2026-10-20):* in a run that offers verification
(recorded in `run.json` and told to each worker), a worker makes its edits
and the quick checks it judges to take minutes, runs no mutation run and not
the whole test suite in its step, never waits there for the heavy-work lock,
and ends with the next step `verify`, a request naming declared checks with
data arguments and the step that follows. The posture does not bind the
processes a check starts, as it does not bind those a worker's script starts
(ADR-0068 Decision 5, items 1, 2 and 8).

In D8, the Lock bullet:

  *Note 2026-10-20 ([ADR-0068](../0068-autopilot-lanes-that-keep-going.md), slice 3,
  accepted 2026-10-20):* beside these, one heavy-work lock
  per repository, the mutation harness's
  `<git-common-dir>/mutation-harness.lock`, with one holder at a time: the
  harness, or the wrapper `agentic-autopilot heavy --`, which the driver uses
  for a verification check whose command does not take the lock itself. A
  holder's descendants join its ownership by an inherited proof (an older
  harness copy cannot, and waits), and it releases only after its process
  group has stopped; an older harness copy, as a reader, may start after a
  holder's end beside a process that outlived it. The driver waits for it
  while holding its run locks; no holder of it waits for a run lock, so the
  order cannot deadlock (ADR-0068 Decision 6).

## Amendment 2026-10-20 — main-session instructions and rebinding (ADR-0068, slice 4)

The Status section recorded it so:

- Amended 2026-10-20 by ADR-0068's slice 4 (accepted 2026-10-20): the main
  session's instructions to a lane, applied at its next step boundary, and
  the rebinding of a dispatched subtask by an approved change of its
  instructions. The S6 note and the S8 note's forced-step rules carry dated
  notes.

Its two notes stand in the S6 and S8 implementation notes above.

## Implementation note 2026-11-04 — a verb step's evidence (C163)

**The gap.** The step postconditions (S8 above) covered a dispatch, a commit,
a done and a finalize; a dispatch was held only to leave its subtask in
progress with an active child, and a later engineer verb step to nothing but
`no-progress`. The fingerprint holds the child's next step and its event
count, so a worker that only rewrote `next_step` (to `commit @ HIGH`, say)
passed, on the dispatch's first verb or any later verb, and the driver
followed it. The look's git facts were HEAD and the porcelain status, which an
edit of a file it already lists leaves as they were.

**The rule.** From facts the observer reads itself, never from the worker's
report:

1. *Evidence of the verb.* A step that runs a verb (a dispatch's first verb,
   and every later verb step, a verification resumption included) must leave
   at least one new `### Phase 1: <Verb> (synthesized)` section of that verb
   in its child's phase notes (the headings after the body's `## Phase
   notes`, never the request quoted before it), with text under its synthesis
   or its artifact (a subsection other than `Ensemble launched …` and `Active
   next-action proposal`; a fence delimiter is not text), in what the step
   appended: the body the look before the step read must be the start of the
   body after it, and the section must begin past it. So a heading put in
   front of old findings does not make them new. The verb is the step's; a
   dispatch whose subtask names none is judged by the verb its child recorded
   at dispatch (`dispatched_verb`), or else by any verb. A dispatch's child is
   new, so its baseline is an empty body; only a dispatch's is. A later verb
   step is bound to the child the look before it read: when that look holds
   no child for the subtask, one with another workflow id, or one it could not
   resolve (an `error` child), its old sections would count as new, so the
   step halts. A later verb step must also leave
   its child active (only `/engineer:commit` closes a workflow under
   autopilot), so a step that archives its child, completes its subtask or
   archives the macro cannot leave the rule with nothing to judge. Otherwise
   the step halts `owner-choice` on its subtask with no pointer, the shape of
   every postcondition, its detail naming the missing section; so does a look
   that could not read the notes before or after the step, and a step that
   changed the notes before it.
2. *Legitimate no-change outcomes.* A verb that concludes nothing changes
   records that in its own section (a refine's `### Changes applied` saying
   none, a critique's findings, a compose of a plan) and passes; no verb is
   required to change a file, and a file changed never stands in for the
   section.
3. *Content progress.* The look also projects the content of the checkout's
   files (`lane-digest.mjs` `contentProjection`: the tree its non-ignored
   files make through a temporary index, without HEAD, without
   `.agentic-plugins/state` and `.agentic-plugins/runs`, and with each
   checked-out submodule by its own projection in place of its gitlink, so a
   commit inside one is no content either). `no-progress` (and
   the C127 peers-only check) hold a step unchanged only when its fingerprint
   and that content are both unchanged, so an edit of an already-modified file
   is progress. A look that could not project it compares as before. The
   projection is no fingerprint's, so no park record changes version, and it
   is never evidence of a verb.
4. *Kept as they are.* An owner-forced step (the owner named it), a verify
   step (it runs no verb), and a step whose child now records an owner gate
   (the gate halts the next decision for the owner) are not held to rule 1.

**Where.** `stepEvidence` and `contentMoved` in `policy.mjs`; the serial
driver and the scheduler call `stepEvidence` after a step's other checks and
after the peers a step left are settled (C127), so that accounting still runs
before it. The observer reads the phase notes as the artifact they are
(`phase-evidence.mjs`): no engineer CLI prints a workflow's body, and ADR-0010
§5 forbids an import, not reading an artifact, so its header now says "CLIs
and git", with this one read. The six `--phase-label` literals of the
engineer's finalize blocks are held equal to its grammar by a test, and a body
it does not recognize (no `## Phase notes`) is no evidence, which halts. The
grammar reads the request before `## Phase notes` as no markdown (its first
such line ends it), so a fence there cannot hide the notes, and inside the
notes it opens a backtick fence only as CommonMark 4.5 does (an info string
with no backtick), so a note line such as "```a``` inline" swallows no later
section.

**Limits.** This proves a recorded completion, not the truth of the worker's
analysis: a fabricated section with text passes, and so does a note appended
twice. A dispatch's child is taken as new, which the look cannot prove (it
observes no child of a pending subtask, and the claims it reads are active
workflows only): a worker that brings back an archived workflow of the
subtask as its child passes on that workflow's old sections, as one that
fabricates a section does. When a step fails the rule and something the next decision would
diagnose more precisely (a plan revised past its approval, a peer left
pending) both hold, the step's halt is the one reported; the other shows at
the next run. A child archived between the look's read of its frontmatter and
of its body reads as unreadable notes, a halt, with no retry (a verb step
under autopilot archives nothing). The look keeps each child's body in its
view, and projects the content with a `git add -A` into a temporary index at
every look (about 0.1–0.3 s measured on this repository). The content projection
trusts each entry's stat as `git status` does, so an edit whose file times
were put back is not seen (the step then reads as no progress, a halt). The
blank lines the engineer's writes add before a body are dropped before the
comparison, since they are no change of the notes. A fence a note opens and
never closes runs to the end of the body, as in CommonMark, and hides the
sections after it: the step halts, a limit that fails closed.

Tests: `tests/orchestrator/test-autopilot-step-evidence.mjs` (the grammar,
the rule, the projection) and `test-autopilot-step-evidence-runs.mjs` (the
serial driver and the scheduler end to end, through the scripted worker's
`handoff-only`, `no-change` and `edit-only` steps);
`scripts/mutation-specs/autopilot-step-evidence.mjs`.

## Implementation note 2026-11-07 — the review gate (C163 A1b)

**The gap.** A lane reached `/engineer:commit` on the next step its last verb
recorded. Since C163 A1a each review attempt keeps one outcome in its
workflow (ADR-0023 implementation note of 2026-11-05), but nothing read it: a
review that failed, degraded or never ran was followed by a commit like any
other, and the landing report said nothing of it.

**The rule.** The observer reads each child's review record through the
orchestrator's byte copy of the persona library (`reviewGate`,
`observe.mjs reviewSummary`): its latest review outcome, whether that outcome
holds the commit back (`failed`, `degraded`, `unavailable`, `malformed` or
`unknown`, and `skipped` with no reason given or as `owner-skip`, which an
autopilot step can write with no owner present; no skip, of any reason,
clears an earlier outcome that holds, and a superseded
attempt listed last reads `unknown`; ADR-0028's note of the same date gives
the rule and the owner's acceptance), each outcome, and whether the history
is complete.

1. *The halt.* A lane whose next step would run `/engineer:commit` (a commit
   or done step, or the recovery of a commit begun) while its latest outcome
   holds the commit back halts `awaiting-owner:review-outcome`, pointing at
   the child's `review_attempts`. Its detail names the attempt, its outcome
   and error kind, why no acceptance covers it, whether the history is
   incomplete, and both ways on: run the review again (`--next
   /engineer:critique`, or `--lane <subtask> --next /engineer:critique` in a
   run with lanes), or the owner's `state.mjs review-accept` of that attempt in
   the lane's checkout, then relaunch. The command names the workflow file's
   own path, quoted as one shell word when it holds a space, a quote or a
   non-ASCII character; only a path with a control character, which no line can
   print, is left out, and the attempt is still named. Each way on is one the
   command takes, the `--next` printed with nothing attached that
   `parseForcedStep` would refuse: an attempt still open offers only the new
   review, and a record this reader cannot use offers neither, saying to
   upgrade the plugins or to repair `review_attempts` by hand. A parked lane's
   `resolution.change` names the same ways on, from its record, since there is
   no gate to clear. A verb next step is not held: the lane can review again.
2. *A derived gate.* `review-outcome` is never stored (codes.mjs
   `DERIVED_OWNER_GATES`): a recorded owner gate would stop classification
   before the owner's `--next` and would be refused by Phase 7, leaving no way
   on but a hand edit. The halt is a judgment halt, so the owner's `--next
   <verb>` (a new review) replaces it; `--next /engineer:commit`, and `--lane
   <id> /engineer:commit` with lanes, are refused while the lane is held. A
   worker's step report cannot name it (the report's gates are the stored
   ones). A forced commit a run with lanes took at its start meets the gate
   again at each decision, so an outcome recorded since holds it too.
3. *Resolution, restart, invalidation.* An acceptance naming the latest
   attempt, with the outcome, error kind and reason it reads now, lets the
   commit; the relaunched run reads it at its first look. A later review
   attempt makes it stale for good, and so do another outcome of the attempt
   accepted and a gap in the history found since (ADR-0028's note: the
   acceptance records the record as the owner saw it); the lane halts again
   on the new outcome. Whether the working tree is still the accepted one is Phase 7's
   to compare (it reads the tree a snapshot would hold; this policy does not).
   The observer asks it (`state.mjs review-gate`) in the checkout it looks from,
   for a child of that checkout's branch whose accepted outcome blocks, and a
   tree that moved or cannot be compared reads `held`: a serial run halts on
   the gate with no worker spent. A run with lanes decides from the main
   checkout, which reads no lane's tree, so there the commit step runs, Phase 7
   refuses it (exit 10, writing nothing), and the look from the lane reads the
   gate holding. `verifyStep` turns a commit step that leaves the gate holding,
   with no new commit and no owner gate, into this same halt, with the record,
   the ways on and what the worker reported; no new commit alone says nothing
   of the review, so a step stopped by a refused subject or an unfinished
   recovery, whose acceptance still covers its tree, is judged as any other. A
   worker that reports the refusal as a failure stays `worker-failed`, so the
   run cancels its peers, and carries the record. The latest outcome (while it
   blocks) and the acceptance with its tree, its state (matching or stale, so a
   re-acceptance of the same attempt and tree after it settled with another
   outcome counts) and its time (so accepting the first tree again, after a
   refusal at a second, counts: an act of the owner's is always reconsidered)
   are added to the lane's fingerprint, only while
   one of them is there, so a child with neither keeps the fingerprint it had:
   a lane parked on the gate is picked up again when the owner accepts, accepts
   again for another tree, or a new outcome is recorded (a no-run outcome
   moves no count the fingerprint held; a skip after a failure clears
   nothing, so it moves nothing). Those facts changed what a park's
   fingerprint hashes, so `PARK_FINGERPRINT_VERSION` is 4: a park an earlier
   release kept is never compared, and resumes only on the owner's release.
4. *Reports.* Each subtask waiting to land carries its review record: the
   landing-ready event and its log line (`review`), the terminal headline and
   the `awaiting-landing` halt name each outcome (id, phase, type, outcome,
   error kind or reason), whether the latest holds the commit back, the
   acceptance, and when the history is incomplete with its reasons. A
   review-outcome halt's record keeps the same, and so does a lane's park,
   its entry in the run's lane report (a lane parked in the run, one parked
   by an earlier run, a release re-applied), its printed park line, and the
   halt a run with lanes ends on, the first held lane's as the halt's own and
   every other held lane's in its `also`. The landing log's observation
   key includes the outcomes, the acceptance and the completeness, so a new
   outcome at unchanged commits is reported again; a record logged before the
   outcomes observed none, and its subject is reported once more.

*Version floor.* The driver's capability floor (roots.mjs) requires an
engineer with `review-accept`, so a run never pairs this gate with an
engineer that can neither record an acceptance nor refuse the commit itself.
The observer also reads the record from an engineer's forward-compat carrier
(`_forward_compat_unknowns`), where an engineer older than the record lists
it.

*Limits.* A workflow begun before C163 A1a holds only legacy review rows:
its lane halts once on `unknown`, and the owner accepts or reviews again. A `done`
step is held like a commit, since `/engineer:commit` commits whatever the tree
holds; over a clean tree it would only close, and the owner's acceptance lets
it. In a run with lanes a commit step over a moved tree spends a worker, as
above. A park's fingerprint holds the acceptance, not the tree compare, so a
lane parked over a moved tree is picked up by a new acceptance or a new outcome,
not by restoring the tree alone. A legacy row pruned from `ensemble_results` is
no longer seen (ADR-0028's note, Limits).

Tests: `tests/orchestrator/test-autopilot-review-gate.mjs`, with a serial run and
a run with lanes through the real `review-accept` and the real Phase 7;
`scripts/mutation-specs/review-gate.mjs` (groups L, K and O, one case for each
outcome class).

## Implementation note 2026-11-07 — review binding under autopilot (C163 A2b, ADR-0069)

It stood after D9, as written:

> **Implementation note of 2026-11-07 (C163 A2b, ADR-0069), as the owner's
> instruction of 2026-11-09 simplified it.** No look compares a change with its
> reviews: the main checkout's look never runs `review-gate` in a lane's worktree
> nor touches a lane's index, and every look reads the review record as it is (the
> outcome gate above, and the committed comparison Phase 7 recorded, which the
> landing report shows as provisional). The comparison is Phase 7's, on every route
> that lands a commit; under autopilot its refusal (exit 10, `review-held`, nothing
> written) ends the step, whose report needs the owner, and the lane halts
> `owner-choice` with the refusal's text; the owner's `review-binding-accept` joins the
> lane's fingerprint once given, so it picks the parked lane up. A landing that differs from what was
> committed halts `owner-choice` before the done step; one that cannot be compared
> goes on, and the macro records why. ADR-0069 Decisions 3 and 4 hold the rule. A
> worker's `/orchestrator:done` with `--accept-landed-change` or a waiver is refused
> at the write, `subtask-update`, as the owner's acceptance of a review binding is
> (`--correct` is not an owner override and is not refused), and a done step that
> completed its subtask with no landed commit (`--no-commit`) halts, the macro's
> last subtask included, whose done archives the macro: only the driver's
> done-no-commit step completes one that way.

## Amendment 2026-11-09 — critique convergence (C176)

**The problem.** The critique → refine loop of an autopilot subtask had no
bound. The 2026-10-14 amendment made a document deliverable's re-critique
scoped, but every CRITICAL and MAJOR it found was still refine's work, and a
code deliverable kept the full critique: each round could find a new MAJOR on
a path almost no one walks, refine fixed it, and the next critique found
another. Nothing counted the rounds.

**The rule.** From a subtask's second critique, refine takes only CRITICAL
findings and MAJOR findings on a frequent, natural path, test gaps included.
A MAJOR on a rare path — a hand-made file, a gap of the same class as one
already recorded, a special layout — is *deferred*: recorded as a known limit,
its severity kept. This is the owner rule of 2026-10-25 (fix the defects and
test gaps of frequent, natural use; document the rare cases as limits) applied
by the loop itself. A recurring finding, one a peer contested and one a
persona veto gate raised (designer accessibility, founder regulatory or
safety) are never deferred. A subtask also gets a cap of critique rounds,
3 by default: a critique at the cap with nothing CRITICAL or MAJOR open
proceeds to the commit; one that is not clean parks only its lane on a new
owner gate, `critique-cap`, and the owner decides.

**Decisions.**

- *D-A, the gate.* `critique-cap` is a stored engineer owner gate (heading
  `### Critique cap reached`, anchor `critique-cap`), settable only with
  `dispatch_target` on, as `pr-handling` is: only an autopilot subject has a
  cap. The existing paths do the rest: the policy halts
  `awaiting-owner:critique-cap` with the subtask id; the serial driver halts;
  the lane scheduler parks that lane only; the owner's clear moves the lane's
  fingerprint. The orchestrator's copy of the gate list
  (`codes.mjs ENGINEER_OWNER_GATES`) gains it, held equal by the enum parity
  test.
- *D-B, the count.* `critique_rounds` counts the critique syntheses a
  finish-verb recorded under an autopilot run, in all three of its forms
  (verb, owner-decision, verify), inside the same locked write; an
  interactive critique is no round, so a workflow the owner drives alone never
  reaches the cap. It counts once per critique run:
  `critique_rounds_entry` keeps the run identity last counted, the
  critique-run markers of the body (`lib/review-scope.mjs critiqueEntries`)
  plus one for a workflow the critique verb created. A finalize run again
  counts nothing more; a critique stopped before its finish-verb counts
  nothing; a failed peer attempt is an attempt, not a synthesis: the
  finalize settles the run's review attempt before finish-verb counts, and a
  launched run whose critique attempt closed last ended with an outcome that is
  no synthesis (anything but passed, concerns or conflict) counts nothing. A
  critique that launched no peer (skipped, or the peer unavailable) is a
  local synthesis and counts. A critique
  resumed after a failed verification batch is a new run and a new round. The
  keys are flat integers at the frontmatter's tail (`dispatch_target`'s), so a
  relaunch, an install and an older reader's carrier keep them.
- *D-C, the limit.* `critique_round_limit` is absolute, the default 3 when
  absent. A critique is at the cap when the rounds, this one counted, reach
  the limit. Only an autopilot run enforces it: `finish-verb` refuses a next
  step that goes on past the critique (any verb — refine, compose, a critique
  again — or a verify request whose `on_pass` is one), naming
  `OWNER_GATE=critique-cap`, before any write and again in its locked write,
  so a writer between the two cannot carry a round past the cap. The
  critique's finalize block asks the same before settle, its first write:
  `state.mjs critique-cap-check` for the verb form (`NEXT_STEP_KIND`) and
  `verify-request-check` for a request's `on_pass`, both read-only, so a
  critique at the cap stops with nothing written and ends on its gate. Run
  before the settle, they take the run as counted. At the cap only commit,
  done and an owner gate end a critique.
- *D-D, the deferral round.* A review ledger generation stores its `round`,
  1 plus the closed generations of the current ledger; `critique-scope`
  prints it, with the cap's `rounds` and `limit`. A `/<persona>:start`
  lifecycle's critiques count here though they never call finish-verb, and a
  ledger that replaced another starts again at round 1, so a finding recurring
  in the old one cannot come back deferrable. With no ledger (a code
  deliverable) the round is the cap's count with this run in it.
- *D-E, deferral in the ledger.* `closeGeneration` alone decides it. A
  reference may carry `defer` (its known limit, one line), `veto: true` and
  `conflict: true`. A deferral is taken only from round 2, for a finding that
  is MAJOR after this judgment, not recurring (computed before any deferral,
  with each candidate still open), never flagged `veto` or `conflict` (the
  flags are sticky across generations), and when every reference to it in
  this close carries `defer`, with no `resolved` verdict and one severity.
  Otherwise it stays open and the result names the refusal
  (`deferral_refused`: round, critical, not-major, recurring, veto, conflict
  or ambiguous). The disposition `deferred` keeps the severity, stores
  `defer_reason`, and does not block convergence. A later critique that does
  not report it, a full one included, leaves it deferred; one that reports it
  with no `defer` opens it again; a `resolved` verdict resolves it. The schema
  stays `review-ledger-1`.
- *D-F, the owner's exits.* Clearing `critique-cap` with
  `--grant-critique-rounds <n>` (n of 1 or more) and a verb as the next step
  (refine) sets
  the limit to the rounds counted plus n in the same write, so the cap does
  not fire again at once. Or
  the owner accepts the open findings as known limits: the next step commit,
  with a resolution naming them. Acceptance is the owner's and distinct from
  the automatic deferral; it grants no round and leaves the ledger as it is.
  Clearing `critique-cap` or `peer-conflict` with another round while the
  rounds have reached the limit, without a sufficient grant, is refused; a
  grant on any other gate is refused; every clear stays refused under
  autopilot (Q2). A `peer-conflict` at the cap keeps precedence: the conflict
  ends on its own gate.

**Where it lives.** `persona-pipeline/files/scripts/lib/review-scope.mjs`
(D-D, D-E), `persona-pipeline/files/scripts/state.mjs` (D-A to D-C, D-F,
the banner's wording), the critique, refine and finalize regions, and the
engineer's `autopilot-mode.md` § Critique convergence; the orchestrator's
`codes.mjs`.

**Known limits.**

- The budget is per workflow: a replacement attempt of a subtask (a new
  workflow) starts its count again.
- For a code deliverable, which has no ledger, the deferral is applied in the
  critique's note (`### Known limits (deferred)`) by the runbook, not by code;
  the cap still bounds the loop in code.
- Mixed versions. An engineer older than this amendment never writes the gate
  or the count, so the cap is simply not enforced, as before. An older reader
  refuses a workflow that holds `critique-cap`: ship engineer and orchestrator
  in one release, and recover a downgraded workflow by clearing the gate with
  the newer engineer first. An older reader also refuses a ledger that holds
  `deferred` and starts a new one with a full critique, which only costs a
  round.
- With no ledger, the deferral round is the cap's count, which only an
  autopilot verb chain's finish-verb advances: a code deliverable's critique
  in a `/<persona>:start` lifecycle, or in a persona with `dispatch_target`
  off, stays at round 1 and defers nothing (it converges as before).
- The run identity counts critique-run marker lines in the body; a note that
  quotes one (or the resume heading of an older release) on a line of its
  own, appended again by a rerun of its finalize, counts as another round.
  Only a hand-made note does that.
- The finalize's checks before settle cannot see how the run ended, and take
  it as counted: a critique at the cap whose peer failed ends on
  `critique-cap` (the owner grants a round), though finish-verb would have
  counted nothing. The binding of a failed attempt to the run is the critique
  attempt closed last (`recorded_at`, to the second; a tie goes to the later
  entry), never the one registered last; a run settled by hand outside the
  finalize, or two finalizes in one second, can leave another run's attempt
  the one closed last.
- A peer that fails on every critique counts no round, so the cap does not
  bound that loop; the driver's other halts do.

Tests: `tests/persona-pipeline/test-critique-convergence.mjs` (the deferral
boundary in every persona, the cap's count, enforcement and the owner's
exits), `tests/orchestrator/test-autopilot-critique-cap.mjs` (the serial halt,
the lane park, and park → grant → resume through the real scheduler).

## Amendment 2026-11-10 — the commit gate (C178)

D4's rule that only `/engineer:commit` closes a workflow under autopilot gains
a condition the driver holds before it starts that command. In a run that
offers verification over a declaration with a suite kind, the commit step is
taken only with the whole suite's evidence for the lane's tree as it is.
Without it the driver resumes the workflow's last verb, with one fixed
sentence of its own after the verb's command, so that the verb ends with the
final verification. The owner's forced commit is refused the same way, and an
interrupted commit is taken up only on the content it was admitted on.

The sentence is the first text the driver puts after a verb's command. It is
fixed in the driver (`policy.mjs` `FINAL_VERIFY_SENTENCE`), in a closed
alphabet, and carries no word of the owner's, of a worker's or of a file's:
the rule that the driver hands a worker only the step grammar holds with this
one addition. The owner's `--next` still accepts the bare commands alone.

The rule, its routes, its records and its limits are ADR-0068's (Amendment
2026-11-10, rule 4). The resumed verb is usually a critique, and counts as a
round of the critique cap of the 2026-11-09 amendment above.

## Observation 2026-11-12 — per-step model settings proposed (ADR-0071)

In Open questions, Q4:

- **Q4. Model and effort defaults per verb** (D5, open). For example, compose/critique on the
  owner default and mechanical steps on sonnet.
  *Note 2026-11-12:* answered by
  [ADR-0071](../0071-autopilot-step-model-from-settings.md) (Proposed): per-step
  `autopilot_<step>_model`/`_effort` settings, read once when a run starts.

Its note on owner decision D5 stands in the S8 implementation note above.

## Superseded text 2026-11-14 — the Status section before the ADR-0070 migration

The Status section and the draft comment after it, as they stood before
the ADR moved to the ADR-0070 layout; the Status section now holds the
status only.

Accepted (2026-09-29, owner decision).
- Drafted 2026-09-24/25 in the owner's handoff package, outside this repository.
- Adopted here as Proposed on 2026-09-29 (#835) with its probe record,
  [`docs/assurance/evidence/autopilot-probes-2026-09-24/`](../../assurance/evidence/autopilot-probes-2026-09-24/).
- Realigned before adoption to ADR-0059–0062 (§Context, "Since the probes").
- Owner decisions taken for this ADR on 2026-09-29:
  - D1: ADR-0035 is cross-referenced, not amended;
  - D2: a new `/engineer:commit`;
  - D4: v1 covers macros and verb-chains only;
  - D23: the owner lands, and the driver records the landing.
- Accepted the same day. The accepting commit applied the §Amendment cascade,
  with one citation corrected:
  - The draft named the entry-brief state→command table "ADR-0045 §16".
  - ADR-0045 has no §16. The table is its §5, and §16 is the section of
    `plugins/runtime/docs/session-capture-contract.md` that carries it.
  - Cascade item 6 therefore amends ADR-0045 §5, and §Context and §References
    cite §5.
- Amended by [ADR-0067](../0067-autopilot-worktree-lanes-and-proposals.md)
  (2026-10-08): R2's halt wording; D1's worktree-lanes clause; D3's
  `/orchestrator:next` row and D4's proceed rules 1, 2, 4 and 5, per lane;
  D4's gate enum, its `version-drift` and `budget` halt rows and its Lanes
  paragraph; D5's Spawn paragraph and Env; D8's ledger location, run
  directory list and Lock bullet.
- Amended 2026-10-13 by the owner's review decisions C105 and C136 (recorded
  outside this repository): D1's Bounded property, D4's proceed rule 6 and
  its `budget` row lose the run's wall clock; D7's guards and D4's
  `step-oversized` row retire the size halt, a step's size being an
  observation. Each place keeps its text and carries a dated note.
- Amended 2026-10-14 by the owner's review decision C120 (recorded outside
  this repository): a document deliverable is critiqued in full once, then
  re-checked only where a refine changed it, and its recurring findings come
  from a review ledger. D4's ceremony gates carry a dated note; the contract
  is § Amendment 2026-10-14 — document deliverables converge (C120).
- Amended 2026-10-19 by
  [ADR-0068](../0068-autopilot-lanes-that-keep-going.md) (accepted 2026-10-20): with
  lanes, a lane halt parks only its lane, and the owner can hold a lane and
  release it. R2, D4's halt table and Lanes paragraph, D6's `next_step`,
  D8's macro-scoped files and halt signal, and the S3+S4 note on
  `finish-verb` carry dated notes.
- Amended 2026-10-19 by ADR-0068's slice 2 (accepted 2026-10-20): stall
  detection, log-only until the owner switches it on, and the driver's event
  file that the main session watches. D1's Bounded property, D4's proceed
  rule 6, D5's session hosting, D8's halt signal and Q5 carry dated notes.
- Amended 2026-10-20 by ADR-0068's slice 3 (accepted 2026-10-20): a
  verification step the driver runs with no LLM, and one heavy-work lock.
  D1's effect domain, D3's step model, D4's `no-progress` trigger, D5's
  worker contract and D8's Lock bullet carry dated notes.
- Amended 2026-10-20 by ADR-0068's slice 4 (accepted 2026-10-20): the main
  session's instructions to a lane, applied at its next step boundary, and
  the rebinding of a dispatched subtask by an approved change of its
  instructions. The S6 note and the S8 note's forced-step rules carry dated
  notes.

<!--
Adds one named effect domain — S1, owner-launched fresh-session spawn —
executed by the orchestrator Claude adapter, NOT by runtime. Cross-references
(does not relax) ADR-0035 §2/§4 and ADR-0031 §6; notes ADR-0019 §1 and
ADR-0062. On acceptance apply the §Amendment cascade blocks verbatim. The
handoff package's DESIGN.md is the design source this ADR copies its names,
enums and reason codes from; it wins on any drift until this ADR is Accepted.
Citations are `path:line` at agentic-plugins 68438b9e (re-verified 2026-09-29;
the draft was written at 1346e36).
-->

## Amendment 2026-12-04 — confidence below HIGH and the critique cap (ADR-0072)

[ADR-0072](../0072-engineer-gate-rescoping.md) (Accepted 2026-12-02)
changed when two of D4's halts fire, and its Decisions 1 and 2 shipped in
the orchestrator (#1117, #1119) and the three personas (2026-12-04). This
folds them into D4; the gates, their enum and the owner's exits keep their
shape. The status of each decision is unchanged.

**Decision 1, confidence below HIGH.** The halt table's `low-confidence` row
read:

> | `low-confidence` | `next_step.confidence` is MEDIUM or LOW |

It now names the two `MEDIUM` cases that durable evidence settles, and a new
paragraph after the table, **Confidence below HIGH**, states them: a
`verify` request at `MEDIUM` runs its checks (the driver's own, with no LLM,
writing nothing to the tree), its `on_pass` judged at its own confidence
after the batch; and a `commit`, or a `done` over a changed tree, at
`MEDIUM` is dispatched when the commit gate holds affirmatively and the
subtask's current critique outcome reviewed the tree the suite passed on and
left nothing CRITICAL or MAJOR open. `LOW` still halts (unless the owner's
forced `verify` authorized its request, the C168 continuation), and `MEDIUM`
still halts for a verb; an owner decision halts on its own code first. The reason is ADR-0072's Context: in
the C184 run, interventions 5 and 6 asked the owner to confirm what a clean
critique and a passing whole-suite batch had already settled. The parts the
implementation made binding (the critique outcome must be current and name
its reviewed tree, which must equal the tree the suite passed on; a run with
lanes carries the outcome to the commit's admission and decides again if it
changed) are stated in the paragraph. D3's step table, whose
`/engineer:commit` row read `next_step.kind ∈ {commit, done}`,
`confidence=HIGH`, adds `MEDIUM` when evidence already settled it. The `decide` (R4) rule, `next_step.confidence < HIGH → halt`, is unchanged:
decide's next step is a verb.

**Decision 2, the critique cap.** § Critique convergence's opening paragraph
read, after its deferral rule:

> A subtask also gets a cap of critique rounds, 3 by default: a
> critique at the cap with nothing CRITICAL or MAJOR open proceeds to the
> commit; one that is not clean parks only its lane on the owner gate
> `critique-cap`, and the owner decides.

It now defers every MAJOR still open at the cap, whatever its path, its
severity kept, and proceeds as a clean critique does; only a CRITICAL, a
recurring, a peer-contested or a veto finding open at the cap parks the lane
on `critique-cap`, and so may a review at the cap that vouches for nothing
(its peer failed, or it launched no peer for a reason other than local-only),
unless it is dispatched again. The deferred findings travel with the change, in the
commit body (one line each, written by the Phase 7 driver from the durable
record) and in the landing pull request's body (`land-prepare`). The reason
is ADR-0072's Context: interventions 3 and 4 each granted a round that found
an edge case the previous fix had made, and the owner rule of 2026-10-25
already says a rare finding past that point is a limit to document.

In *The limit*, the sentence that `finish-verb` "refuses a next step that
goes on past the critique (any verb, or a verify request whose `on_pass` is
one), naming `OWNER_GATE=critique-cap`" now judges the findings: at the cap a
next step that starts another round is refused, and one that ends the loop
is refused while a protected finding is open (naming the gate), while a
MAJOR is open and not deferred, or when no findings can be read, so a commit,
or a request whose `on_pass` is commit, cannot pass a protected finding.
`finish-verb`'s check before any write judges only the next step (it is
given no findings, `assertCritiqueCap`); the findings are judged in its
locked write and, before settle, by the finalize's `critique-cap-check`,
given the findings and, in the verify form, the request. Each refusal names
its way out, and not every one is the gate: a run not yet ended or unreadable
is collected and the block run again, and a review that vouches for nothing
may be dispatched again (`critiqueCapRefusal`). The C176 known limit that a
critique at the cap whose peer failed "ends on `critique-cap` (the owner
grants a round)" now adds "or dispatches the review again".
The replaced text also called settle the finalize's first write and said a
refusal writes nothing; the outcome preflight before the cap check
(`critique-outcome-check`) may already have registered a never-launched
run's attempt and kept the marks a findings file submits, so the amended
text says a cap refusal leaves the run unsettled and no next step recorded,
and names that preflight's writes.
*The deferral round* gains the stable ids a code deliverable's note lists at
the cap; *Deferral in the ledger* gains the cap's sweep (carried, ambiguous
and left-open MAJORs deferred, protected findings left as they were, a
CRITICAL never lowered); *The owner's exits* notes that the owner now meets
`critique-cap` for findings deferral never takes and for a review at the
cap that vouches for nothing (which may instead be dispatched again). The count, the limit
of 3, the deferral rule before the cap and the owner's exits are unchanged.

The replaced sentences of *The limit* read:

> Only an
> autopilot run enforces it: `finish-verb` refuses a next step that goes on
> past the critique (any verb, or a verify request whose `on_pass` is one),
> naming `OWNER_GATE=critique-cap`, before any write and again in its locked
> write, and the critique's finalize asks the same before settle, its first
> write (`state.mjs critique-cap-check` for the verb form,
> `verify-request-check` for a request's `on_pass`), both read-only, so a
> critique at the cap stops with nothing written and ends on its gate;

and the end of *The deferral round* read:

> and the deferral is applied
> in the critique's note (`### Known limits (deferred)`) by the runbook, not
> by code; the cap still bounds the loop in code.

The fold also states, where a reader of D4 would otherwise miss them, what
the implementation made binding around the two decisions: in **The commit
gate** (D3), that its resume of the last verb is for a commit at `HIGH`,
since one at `MEDIUM` without the suite's evidence halts `low-confidence`;
in **Confidence below HIGH**, that the rule judges a fresh decision only (an
interrupted commit first admitted at `MEDIUM` is recovered on the commit
gate's rules, a known limit of #1117), and that an `owner-decision` step and
a `verify` request in a run offering no verification halt on their own codes
first; in D3a, how the deferred list reaches the landing pull request and the
refusals `land-prepare` holds (#1119); in § Document deliverables, that at
the cap a full critique does not resolve a CRITICAL, recurring, `veto` or
`conflict` finding it leaves out (its sentence read "a prior finding it does
not report again is resolved (a deferred one excepted, § Critique
convergence)"); and in § Critique convergence, that a review at the cap that
vouches for nothing also ends on `critique-cap` (or is dispatched again), and
that an owner gate already set ends the critique first. ADR-0072's own text
(its Context and Consequences, which describe the rules before it) is left
as accepted.

## Amendment 2026-12-05 — the refine-cap gate (ADR-0073)

[ADR-0073](../0073-bounded-interactive-refine.md) (Accepted 2026-12-05)
bounds an interactive refine run at two passes with a stored owner gate,
`refine-cap`, and its Decision 8 amends this ADR's gate enums and states the
gate's resolution semantics here. This entry is that change's first slice,
the readers (ADR-0073 Decision 7, item 4): no writer of the gate ships with
it. The ledger rule of § Critique convergence, which gains the
`refine-cap` resolution as a third deferral writer, is amended in a later
slice. The status of each decision is unchanged.

**D4, `awaiting_owner.gate`.** The enum read:

> `plan-approval`, `plan-conflict`, `scope-routing`, `decide-conflict`,
> `peer-conflict` (ADR-0067 Decision 8: a conflict verdict in critique or
> investigate), `recurring-finding`, `staging-set`, `pr-handling`,
> `critique-cap`, `duplicate-workflow`.

It adds `refine-cap` after `critique-cap`, and a paragraph states its
resolution semantics: it is never set under an autopilot run, where refine
keeps § Critique convergence as its bound (ADR-0073 Decision 1, item 6); a
pending one is resolved as any owner gate is, the preflight refusing, the
driver halting `awaiting-owner:refine-cap` and only the owner resolving it,
through refine's Owner decision step. The orchestrator's copy of the
engineer gates (`ENGINEER_OWNER_GATES` in the autopilot `codes.mjs`) adds it,
held equal by the enum parity test, so the policy's `gateReason` halts on it
and a worker's step report may name it; nothing else in the policy changes.

**D6, `awaiting_owner`.** The engineer gate list read:

> The engineer gates are `scope-routing`, `decide-conflict`,
> `peer-conflict`, `recurring-finding`, `staging-set`, `pr-handling` and
> `critique-cap`;

It adds `refine-cap`, and a new item states the rule the plan-verify of the
implementing macro raised as CRITICAL: adding the gate to the enum the
generic setter checks (`assertSettableOwnerGate`, reached by
`awaiting-owner-set` and `finish-verb --owner-gate`, the latter through the
`appendPhase` owner gate)
and to the generic clear's enum would let any runbook set or clear it outside
the refine run it belongs to. So the persona state script keeps it out of
`settableOwnerGates` (`DEDICATED_WRITER_OWNER_GATES`), and both the setter
and `awaiting-owner-clear` refuse it with one refusal, worded per act, naming refine's own
writer, which a later slice of ADR-0073 adds. The interactive preflight shows
a pending one with refine's three exits and no hand-clear recipe, inside a
`/<persona>:start` lifecycle too (its exit (c) moves the lifecycle's
position, ADR-0073 Decision 3); the session handoff's resolving surfaces and
the owner-gates reference name it the same way. The reference keeps it out of
the owner-gates table, which lists exactly the gates a verb's `finish-verb
--owner-gate` accepts, and describes it in a paragraph below.

**Mixed versions.** The released engineer 0.41.0, founder 0.21.0 and designer
0.20.0 refuse a workflow that holds `refine-cap` (`awaiting_owner_gate must
be one of`, measured on `read` and `autopilot-preflight`); a release from
before schema 1.4 ignores owner gates altogether, the note ADR-0066 Decision
7 already carries. An older orchestrator halts on a child holding it as an
unknown gate (`owner-choice`), and an older engineer beneath the autopilot
fails its read of any engineer workflow holding it, which stops the run (the
plan-verify peer of this slice found the last two). Until refine's writer ships no workflow holds it; once it does, a
machine whose two hosts carry different versions over one state directory
clears a pending `refine-cap` with the release that set it before a
downgrade. The release notes of the four packages say so.

The same plan-verify found gaps every owner gate shares, which this
amendment leaves as they were: `/<persona>:resume archive` archives a gated
workflow without rechecking the gate, the resume report shows no gate, a
direct Codex verb skill runs no preflight, and the session handoff names a
gate's resolving surface only for a terminal-marked workflow. They are
recorded for a later change, not decided here.

## Amendment 2026-12-07 — the continuation records (ADR-0074)

**Why.** ADR-0074 Decision 7, item 5 lists D6 among the decisions that
change to match: the stored workflow keys gain `next_step_session`, the
continued-step reservation, the workflow revision, the direction approval
and the "within direction" mark. Decision 7, item 2 has every reader accept
them a release before any writer emits them. Subtask R1-state-readers of
macro 13 ships those readers, and D6 now names the keys and the rules a
reader keeps (the new bullet "The continuation records").

**What changed.** D6 gained that bullet. ADR-0074 itself records the
shapes (its Decisions 3, 4, 5 and 6, amended the same day).

**Implementation.** These are notes on the code, not rules:

- `persona-pipeline/files/scripts/lib/continuation-records.mjs` is the pure
  module: the key names, each document's validator, `decodeDocument`,
  `encodeDocument`, and the projections. It is generated into each persona,
  and `plugins/orchestrator/scripts/lib/continuation-records.mjs` is a byte
  copy that `tests/orchestrator/test-continuation-records.mjs` holds equal.
- Each persona's `state.mjs` emits the eight keys last, checks the two flat
  keys and a duplicated key at read, deletes the companions at the three
  sites that delete `next_step_*` (`applyNextStepWrite`,
  `recordVerifyRequest`, `recordPass`), and exports `publicationDigest`
  and `continuationProjection`. `state.mjs read` adds `_continuation`
  once any of the keys is present. The orchestrator's does the same for its
  two keys.
- `publicationDigest` leaves out all eight keys and hashes each carried
  unknown key as its parsed scalar beside the known keys; the library's
  `fingerprintProblem` checks each fingerprint kind's identity fields
  (critique of 2026-12-06, C1-F1 to C1-F3).
- No writer emits any of the keys yet.

## Amendment 2026-12-13 — the Known limits counter (ADR-0073)

**Why.** ADR-0073's writer of a document's closing `## Known limits`
section (slice S4) keeps the section's id counter as an HTML comment,
`<!-- next K-<n> -->`. Reader 2 read every HTML block as code, and the
classifier compares the whole change since the workflow's baseline, so
every critique after the first limits write found `code-changed`, recorded
nothing, and moved the review ledger aside. The limit's finding was then in
no ledger, and no later critique could judge it. It was reproduced end to
end in all three personas during the Plan-verify of ADR-0073's slice S5.

**What changed.** *What is a document* gained the exemption. It read:

> … the sequence of CommonMark code blocks and HTML blocks in the old text,
> each block's kind, info string and content, is the one in the new text. A
> line is code when either of two readers says so:

It now says that one HTML block is not code: the counter line of a closing
section the writer reads in its own form, in a text that decodes as UTF-8
without loss (the writer reads strict UTF-8 only), judged on each side for
itself.
The sequences agree when they agree as read with every block, or with each
side's own counter left out, so a hand edit that takes a section out of the
form with its counter unchanged is judged as it was before. The same
comment elsewhere, any other HTML block, and a section in any other form
stay code, and reader 1 is unchanged. A counter deleted by hand, or
replaced by prose, is a prose change, where before it was code: the old
side's counter is exempt and the new side holds no code, unless reader 1
reads a changed line as code on its own. Each side is judged
on the text Git captured, which the classifier reads.

**Implementation.** These are notes on the code, not rules:

- `persona-pipeline/files/scripts/lib/review-scope.mjs`:
  `knownLimitsCounterLine` returns the counter's line when
  `lib/known-limits.mjs` `analyzeDocument` reads the section (any refusal
  gives none). `codeBlockRanges`, `codeBlockSequence`, `commonmarkCodeLines`
  and `codeLines` take `{ exempt }`, which leaves out only a one-line HTML
  block at that line. `codeChange` is the per-path check `classifyDeliverable`
  runs; `blobContent` reads each side's bytes and says whether they decode as
  strict UTF-8, and a side that does not gets no exemption. A text with no
  `<!-- next K-` in it skips the section's parse.
- Tests: `tests/persona-pipeline/_review-scope-suite.mjs` (a limits write,
  then a critique that records in the same ledger; a counter advancing from a
  baseline section, and an HTML block lost beside it; a baseline that is not
  UTF-8; the exemption's cases). Mutation cases D17 to D27 in
  `scripts/mutation-specs/review-scope.mjs`, with D15 and D16.
- Eligibility is judged on each side's blob, the text the classifier already
  reads; the checked-out file is not read.

**Known limits.**

- A ledger a critique already moved aside after a limits write is not
  recovered: it stays `<workflow id>.json.superseded-<time>` beside the
  state home's reviews, and the next critique starts a new ledger.
- Only the counter is exempt; reader 1 is not. A limits write whose lines
  reader 1 reads as code still makes the document code and moves the ledger
  aside. For example, after a document that ends in an indented code block,
  the blank line the write puts before the section is that block's
  neighbour, which reader 1 counts; and three backticks or tildes in the
  section's label or an entry's field put the lines between them in reader
  1's fence range. This errs toward a full review, as intended.
- Git's normalization (`text eol=lf`, `working-tree-encoding`) can make a
  section the writer refuses in the checkout, such as one with mixed line
  endings, read in the writer's form in the captured blob, so its counter is
  exempt there. The classifier reads only the blob, and the counter alone is
  exempt, so nothing but that comment is read as prose.

## Amendment 2026-12-13 — the refine-cap limit writer and its reader (ADR-0073)

**Why.** ADR-0073 Decision 8 asked this ADR's ledger rule to gain the
`refine-cap` resolution as a third deferral writer, and its Decision 5
item 1 says the ledger records each limit the resolution writes. Without a
reader for such a limit, a later critique that mentioned it reopened it
(today's rule for a critique's deferral), and the refine looped back on the
same finding (the K-4 risk in ADR-0073's Context).

**What changed.** *Deferral in the ledger* read "`closeGeneration` alone
decides it." It now names the third writer and states its rule at the end
of the item: a decision recorded before the section is written and applied
only while the critique it was made on stands; the provenance, active only
while the finding is deferred with the reason the decision wrote; the
reader (restated, resolved outside the passages or not reported, it stays;
a `reopen` naming its id, a CRITICAL report or a `veto` or `conflict` flag
opens it, and that close does not defer it again; resolved, it is resolved);
and the reconcile that takes a reopened or resolved limit's entry out of the
section after the close.

The owner's decisions, on the S5 plan after its Plan-verify:

- O1 = A: a `reopen` naming the limit's id reopens it, and so does a
  CRITICAL report or a `veto` or `conflict` flag without one; a `reopen` and
  a resolution in one close reopen it (fail closed), and no close re-defers
  a limit it reopened.
- O2 = A: the reconcile runs right after `critique-close`, and again at
  refine's ledger read as recovery.
- O3 = A: the decision is a `limit_decisions` record in the review ledger,
  written before the section.
- O4 = A (i): the counter's exemption (the amendment above) landed first.

The code review of the implementation (plan-verify-20261213T054512Z-2ec8fe)
found the decision bound to evidence nothing checked, applied by a write
that no longer carried its entry, answered `already` for another write,
and reactivated by a critique deferral that copied its reason; the
reconcile skipping a document it could not read, replaying an addition
before judging its decision, deciding a removal again while a newer
critique was open, and removing an entry rewritten as accepted between its
reads; `take_out` naming entries other writes or a replacement carried; and
a limit reopened at the cap left to the cap's sweep in the cap decision.
The rule above states each fix: the evidence checked at both ends, the
decision's own write and entry, the generation in the provenance, the
reconcile's order and failure, the removal's binding and text, the scope of
what is named for removal, and the cap's protection.

The critique of that implementation (its first refine pass, C1-F1 to
C1-F16) found the decision's write inferred from keys and times rather than
named; a replay judging only the entries a write added; the evidence of
exit (b) with no settled pass taken on trust, from an `incomplete` run, or
past a rollback that kept unreviewed edits; the reconcile removing every
entry under a ledger key (a critique's own deferral, a MINOR entry) and
copying a key's suffix into a removal the ledger's validator refused;
nothing noticing a limit whose entry was deleted or rewritten; `take_out`
naming entries of a write that only bound keys; the reconcile running on
whatever ledger it found, an unreadable one read as none, and reading the
checkout with nothing to do; a limit re-deferred on the critique that
reopened it; and, under autopilot, an outstanding interactive limit passing
silently. The rule above states each fix; the cap text in *Critique
convergence* names a reopened limit among the findings the owner meets at
the cap.

Its verification (refine-verify-20261213T075517Z-a77537) found the second
pass short: the reconcile under autopilot unbound and reading failures as
nothing; ownership judged by the whole document's bytes, so a write that
listed an entry unchanged beside a new one took it over; an entry rewritten
by hand removed with the rest; a write or deferral allowed while a pass was
open or its rollback in progress; a critique taken as the run's evidence
when it had begun, not finished, before the run; a bound reconcile that
could not decide a removal exiting 0; a replay inferring a ledger removal
from the operation's shape, so an ordinary removal of a ledger-keyed entry
interrupted was withdrawn; the cap's recovery message and the scope
prompt's protected list leaving out a reopened limit, and the refusal list
above without `reopened`. The rule above states each fix; the history of
ADR-0073 records the rare paths left as known limits. Its second
verification (refine-verify-20261213T090741Z-d48e30) found an interrupted
write that reached the file missed under autopilot, the finalize's recovery
ending the loop past an outstanding limit, unchanged assignments still read
as later writes when a deferral is judged, the feeding critique chosen by
registration order, take_out judging another write than recovery, one
rewritten entry hiding another's lapse, and a stale deferral reason on a
reopened finding; the third pass fixes each. Its third verification found
finish-verb's last write ending the loop past an outstanding limit, the
autopilot reconcile skipping the write judgment of a pending deferral, the
feeding critique still filtered by registration, and the third pass's
eviction order restoring a rewritten entry to its decision; the last pass,
with the review cap reached, fixes these and states the rest in ADR-0073's
history as known limits.

**Implementation.** These are notes on the code, not rules:

- `persona-pipeline/files/scripts/lib/review-scope.mjs`: `activeLimit`,
  `proposeLimitDecision`, `applyLimitDecision`, `limitRemovals`,
  `recordRemovalDecision`, `limitRemovalStands`, `settleLimitDecisions`; the
  reader in `closeGeneration` (results `limits_reopened`, `limits_resolved`,
  and the refusal reason `reopened`); `decideScope` and `outstandingTargets`
  leave an active limit out of the targets; `reviewStatus` gains
  `ledger_id`. The ledger keeps at most 32 decisions, dropping settled ones
  first. The schema stays `review-ledger-1`: an older reader ignores the new
  keys, and the digest of the reason makes the provenance it leaves inert.
- `state.mjs`: `review-limits-propose`, `review-limits-defer` and
  `known-limits-reconcile`, each under the workflow's lock and inert under an
  autopilot run; `writeKnownLimits` is a lock wrapper around
  `writeKnownLimitsHeld`, which the reconcile calls inside its own lock.
- Tests: `tests/persona-pipeline/test-refine-cap-ledger.mjs`. Mutation cases
  Q1 to Q26 in `scripts/mutation-specs/review-scope.mjs`.
- After the code review: `limitEvidenceProblem` (the exits that write
  limits are `a` and `b`), `limitDecisionProblem` and
  `withdrawLimitDecision` in `lib/review-scope.mjs`; `known_limit.generation`
  (schema still `review-ledger-1`: no ledger had shipped with
  `known_limit`); `capFindings` in `lib/critique-outcome.mjs` protects a
  limit reopened by the critique it reads. In `state.mjs`, `judgeDeferral`
  holds the deferral's checks for `review-limits-defer` and the reconcile;
  the reconcile reports `deferrals`, `failed` (the CLI exits 1 on any) and
  `removals_held`; a key-only binding of an unchanged entry is recorded as
  an applied operation, whose id the write returns.
- After the critique: a Known limits operation carries `limit_decision`
  (`lib/known-limits.mjs`, request field `limit_decision`);
  `decisionWriteProblem` judges a decision's write and its replay;
  `limitRemovals` takes the entries the record shows a decision wrote
  (`decisionWritten`, passing over a key-only binding); `recordRemovalDecision`
  validates its items and the ledger (`bad-removal`); `lapseLimits` and
  `known_limit.statement_sha256` back the lapse (the reconcile's `lapsed`,
  and `review-limits-defer`'s `outcome: lapsed`); `reviewStatus` names an
  active limit's `limit`; `known-limits-reconcile` takes `--ledger` and
  `--generation`, and under autopilot reports `owner_gate:
  known-limits-outstanding` with its `outstanding` entries (exit 1).
  Mutation cases Q27 onward.
- After its verification: each assignment of a Known limits operation
  records `changed` and `entry_sha256` (`lib/known-limits.mjs` `planWrite`'s
  `digests`, `entryDigest`), and `decisionWritten` takes an entry's text
  owner from the last assignment that changed it, `intact` while its digest
  holds; `deferralTakeOut` is `limitRemovals` on the ledger with the
  decision withdrawn; a reconcile's removal is recorded with `limit_removal`,
  the only operation a replay binds to its decision; `limitEvidenceProblem`
  refuses `pass-open` and takes the critique by `completed` (the closed
  attempt's `recorded_at`), and `findingAfterRunProblem` refuses
  `finding-after-run`; the autopilot reconcile (`outstandingLimits`) shares
  `reconcileLedger` and `removalsOf` and reports `lapsed` and `failed`; the
  CLI exits 1 on `removals_held` when bound. Mutation cases Q48 onward.
- After its second verification: `lastTextOp` is the one owner rule
  (`judgeDeferral` asks whether a write since the deferral's changed the
  entry); `decisionWriteOp` picks the write recovery judges, and take_out
  consults it; the autopilot read acknowledges a landed pending write in
  memory; `critique-cap-check` takes `--repo-root` and refuses
  `known-limits-outstanding` (`knownLimitsGateRefusal`). A reopened or
  resolved limit's finding loses `defer_reason` and `deferred_in`.
  Mutation cases Q57 onward.
- After its third verification (the last pass, no further verification):
  `assertCapFindings`, finish-verb's locked check, refuses the same
  `known-limits-outstanding` stop, in the checkout finish-verb runs in
  (`repoRoot`, else the top of its working directory); `outstandingLimits`
  judges each pending deferral with `judgeDeferral`, in memory;
  `critiqueEvidence` no longer leaves out an attempt with no
  `registered_at`. Eviction is oldest first again (ADR-0073 history, known
  limits). Mutation cases Q66 onward.

**Known limits.**

- A restatement a critique files as `NEW` rather than under the finding's
  id opens a new finding; the limit stays deferred beside it until the
  prompts map a limit to its id (ADR-0073 slice S9).
- A decision is one document's: limits for two documents take two.
## Amendment 2026-12-13 — the ambiguous-trailer refusal (ADR-0073)

**Why.** ADR-0073 D3(c)'s refine limits slice (S6 of macro 12) narrowed the
clean-tree recovery: a commit counts toward it only when its last paragraph
holds exactly `Workflow-ID: <id>` as a trailer line, read beyond doubt. A
commit that names the workflow's id in any other layout (a mention in its
prose, a trailer block a continuation line makes doubtful) no longer counts
as a marked commit, and no longer falls to `unmarked-commits` either: the
driver cannot tell it is not the workflow's.

**What changed.** The list of `blocked` reasons in the `/engineer:commit`
paragraph gained `ambiguous-trailer`: report it and stop, as for every
other reason; the owner checks that commit and recovers or closes by hand.

## Amendment 2026-12-14 — the refine cap's section in the landing pull request (ADR-0073)

**Why.** ADR-0073 Decision 5, item 2 has the landing pull request helper read
the engineer's code limits record as it reads the critique outcome's
`deferred_at_cap`. Slice S7 of the implementing macro built it, and D3a said
`land-prepare` reconciles "that one section".

**What changed.** D3a names the second source: the limits a refine run left,
read only through the engineer's `state.mjs code-limits`, under their own
heading after the critique cap's section, each section reconciled once. A
record either reader cannot read, an engineer too old to know the command
included, refuses `--execute` before any write; a body that does not carry
either recorded list gets no merge command.

## Amendment 2026-12-20 — the lifecycle critique phase is recorded (ADR-0073)

**Why.** The Known limits paragraph said a `/<persona>:start` lifecycle ran
critique and refine as skills, never through the command blocks that open
and close the review ledger, so its critique stayed full, and so did every
critique on Codex. ADR-0073's S12 wires the lifecycle's critique phase that
feeds its refine phase to the ledger on both hosts, through a lifecycle
critique reference (ADR-0073 Decision 6, amendment of 2026-12-20).

**What changed.** The sentence now states what still holds: the engineer's
Phase 3 plan-verify critique records no critique in the ledger, nor does the
standalone critique skill on Codex, whose critique stays full. The rest of
the paragraph (a verb's last write is terminal interactively; the commit does
not check the tree the last critique reviewed) is unchanged. Autopilot's
critique convergence is unchanged: under an autopilot run the lifecycle
critique reference applies nothing.

## Amendment 2026-12-20 — phase_done, the start phase's record (ADR-0074)

**Why.** ADR-0074 Decision 5, item 2 gains `phase_done`, the record that a
`/<persona>:start` phase's last write succeeded. As a persisted
continuation record it is read a release before any writer emits it.

**What changed.** D6's continuation-record bullet counts nine persona keys,
adding `phase_done`. It also states where an older reader puts a key it
does not know: its forward-compat carrier re-emits the key at the absolute
tail, its bytes kept, past keys added after the continuation records (as
`known_limits` and `refine_cap`). The text no longer says "last of all"
without that qualification. The macro's keys are unchanged.
