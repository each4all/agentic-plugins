# runtime:settings Report Contract — probe-free mode (`--skip-host-cli-probes`)

Decision record and normative contract for the `runtime:settings` mode that
skips host-CLI subprocess probes (`runDoctor`). Decided 2026-07-10 (macro
`macro-plan-20260710T052754Z-e49879` subtask S2A; engineer workflow
`decide-20260710T120430Z-37d290`; Codex Brainstorm ensemble
`brainstorm-20260710T120637Z-1785b2b`, verdict `concerns`, peer position on the
vehicle adopted after verification). The implementation subtask (S2B) consumes
this contract; the contract is complete enough that S2B re-litigates nothing.

This is a **command-level report contract**, not a mutation-policy change.
[ADR-0035](../../../docs/adr/0035-runtime-active-execution-boundary-policy.md)'s
tier model (R0/M1/H2/H3) and §4 ceiling are untouched: the mode introduces a
second, orthogonal **evidence-collection axis** (host-CLI probes run or
skipped) alongside the existing **mutation axis** (`dry_run` / `--apply` /
`--execute-*` / `--attest-*`). ADR-0035 §3 invariant 4 ("preflight from
host-native read probes") is exactly why the evidence-consuming executors are
rejected in this mode — no new policy is needed to justify the rejection. If a
second runtime command later adopts the evidence axis, promoting the axis to an
ADR is the expected step; this document does not preempt that.

Line references below are anchors observed at decision time
(`plugin-runtime` 0.77.2 tree) and may drift; the contract text governs.

## 1. Decision record

- **Flag name: `--skip-host-cli-probes`.** Names the evidence axis and aligns
  with the report's `skipped` status vocabulary. Rejected: `--plan-only`
  (misleading — settings is *already* a dry-run planner, and the plan flags it
  then had wrote M1 artifacts while `dry_run=true`; the name conflates the
  mutation axis with the evidence axis, which is the root cause this contract
  removes); `--no-host-cli-probes` (reserved by the analysis for a
  strict-R0 variant that was not chosen); `--local-only`/`--offline` (reads as
  a network property; the probes are local subprocesses).
- **Composition (owner lever, ratified 2026-07-10): allow `--apply` and the
  plan flags; reject the three evidence-consuming executors and their
  exclusive modifiers.** (No plan flag remains: ADR-0057 and ADR-0064 removed
  them with the surfaces they planned.) The gate rule is derivable, not enumerative in
  spirit: *a flag is rejected under `--skip-host-cli-probes` iff its effect
  consumes host-CLI probe evidence, or it exclusively parameterizes a rejected
  flag.* Applied to the current surface:
  - **Rejected**: `--execute-plugin-management` (consumes `doctor.plugins` /
    `doctor.clis`), `--execute-plugin-cleanup` (consumes
    `doctor.host_parity.issues`), `--attest-codex-hook-review` (consumes
    `doctor.codex_plugin_hooks`), plus `--plugin-management-host`,
    `--plugin-management-timeout-ms`, `--run-id`, and `--expected-plan-hash`
    (each exclusively parameterizes a rejected surface — `--run-id`'s only
    consumer is the settings execution artifact writer, and
    `--expected-plan-hash` only guards the plugin-management/cleanup executor).
  - **Allowed**: `--format`, `--host`, `--target`, `--repo-root`, every config
    flag (`--model`/`--effort`/direction-specific/session) and `--unset`,
    and `--apply` (`applyConfigPlans` consumes zero doctor evidence — it is a
    pure filesystem diff against `.agentic-plugins/config.toml`). The plan
    flags allowed at decision time took `{repoRoot, homeDir, env, now[, host]}`
    and never read doctor output. ADR-0057 removed `--permission-plan` with the
    permission advisor, and ADR-0064 removed `--notification-plan` and
    `--egress-launcher-plan` with the notification and egress surfaces.
  - Rejected-alternative posture: a strict output-only mode (also rejecting
    `--apply` + the plan flags) was scored and declined — it re-couples the
    two axes (the `--plan-only` conflation, mirrored) and pushes the primary
    beneficiary use case (pure filesystem config plan → apply) back onto full
    probe runs.
- **Vehicle: this runtime-owned contract document** (precedent:
  [`footer-contract.md`](footer-contract.md), [`artifact-policy.md`](artifact-policy.md)),
  linked from [`follow-ups.md`](follow-ups.md); commit type `docs(runtime)`.
  Rejected: a new ADR or an in-place ADR-0035 §7 amendment — both legitimate
  per `docs/adr/README.md` § Amendments-vs-Supersedes, but field-level report
  schema inside an immutable record manufactures freshness debt (the kind the
  2026-07-10 baseline recovery just paid down), and the mutation policy needs
  no amendment (§3.4 already covers the rejections).
- **Semantics wording**: the mode skips **host-CLI subprocess probes**; it is
  *not* "host-state-free". The peer-execution context and the readiness
  diagnoses still read local host files (e.g. the host plugin caches)
  read-only, as the plan builders did until their removal.

## 2. Behavioral contract

- Under `--skip-host-cli-probes`, `runSettings` MUST NOT call `runDoctor`
  (today: unconditional at `settings.mjs:110`) and MUST NOT spawn any host
  CLI subprocess.
- `report.config.resolution_order` and `buildCompanionSettingPlans`'
  `currentDirections` are sourced from
  `lib/peer-execution-context.mjs` `resolvePeerExecutionContext()` — pure
  filesystem, no subprocess, no network; it already returns exactly
  `{companions: {directions}, model_effort: {resolution_order, directions}}`
  (`peer-execution-context.mjs:35`).
- Flag-conflict validation MUST live inside the exported `runSettings`,
  **before** any probe, config write, or artifact write — not only in argv
  parsing (`parseArgs`, `settings.mjs:3052`) — so the exported API path cannot
  bypass the gate. Rejection is an error (non-zero exit via the CLI), not a
  warning.
- Default full-mode behavior is preserved: probes run, all sections evaluate,
  exit codes unchanged, text output byte-identical, JSON output changed only
  by the additive discriminator keys in §3. **Scope erratum (2026-07-10,
  Plan-verify)**: byte-compatibility is scoped to full-mode runs **without
  plan flags** — when a plan flag was requested, the §3
  `mutation_boundary.writes_allowed` honesty fix changed that value (and its
  text rendering) by design, in both modes. With the last plan flags removed
  (ADR-0064), the scope covers every full-mode run.
- Non-transactional ordering (ADR-0035 §3.10 disclosure): config apply ran
  before the plan-artifact writers, so a later plan-write failure could leave
  an applied config and earlier plan artifacts behind. This was deliberate —
  each write is independently idempotent and re-runnable; recovery is re-run,
  not rollback. The probe-free mode did not change this ordering, and the
  plan-artifact writers left with ADR-0057 and ADR-0064.
  - **Superseded, narrowly, for the plugin-management and cleanup executors**
    ([machine-bootstrap-contract.md §1.5](machine-bootstrap-contract.md),
    ADR-0046 §5): those two H2 executors are now **write-ahead**. They persist
    a `planned` record — carrying the `plan_hash` and the durable
    `planned_actions` list — *before* any host mutation, append a `journal[]`
    entry after *each* action, and finalize a terminal `completed`/`failed`
    record. A crash therefore leaves a durable record that names what landed
    (`planned`/`in-progress` are nonterminal statuses; the reader treats them as
    interrupted, never as a clean run). Recovery is still re-run, not rollback —
    nothing is auto-uninstalled — but the record is no longer written only
    *after* the mutation. The "re-run, not rollback" ordering above still governs
    config apply.
  - **Plan/executor drift** (§1.6): `--expected-plan-hash <sha256>` guards
    execution — the executor recomputes the mode-invariant executable-action
    hash and, on divergence, refuses (terminal `refused`, no action) and
    re-presents the fresh hash rather than running a plan the operator never saw.
- `dry_run` keeps its current meaning (mutation axis only:
  `!(apply || executePluginManagement || executePluginCleanup || attestCodexHookReview)`).
  Evidence collection never affects `dry_run`.

## 3. Report schema contract (`runtime-settings-1.30`)

`SETTINGS_SCHEMA_VERSION` bumped `runtime-settings-1.16` → `runtime-settings-1.17`
for the discriminator below, then `runtime-settings-1.17` →
`runtime-settings-1.18` (additive, consistent with the 1.x bump history) when the
§1.6 write-ahead work added `plan_hash` to `report.plugin_management` and
`report.plugin_cleanup` — the mode-invariant executable-action hash bootstrap
reads from a dry-run plan to present `--expected-plan-hash`. It is probe-derived,
so it is `null` alongside its section in `local_plan` mode; then
`runtime-settings-1.18` → `runtime-settings-1.19` (additive, S8a4) when
`report.codex_hook_review` gained the canonical `bound_versions` (Codex CLI +
list-authoritative per-plugin) and `attested_plugins` the completion reducer
re-validates, alongside the retained legacy `plugin_versions`; then
`runtime-settings-1.19` → `runtime-settings-1.20` (additive, ADR-0044 S2) when
the `session` config family landed: `report.session_settings` (the shape
`notify_settings` had, evaluated in both modes), `config.key_families.session`,
`overall.session_warnings` (numeric in both modes), the `session_settings`
`section_presence` row, and the fail-closed config-target hardening
(`config.targets[*].status` gains `unreadable` with a `read_error` field —
an unreadable layer plans no writes and refuses apply; absent stays
plannable); then `runtime-settings-1.20` → `runtime-settings-1.21`
(additive, ADR-0044 S4) when the session-capture readiness diagnosis
landed: `report.session_readiness` (the shared
`lib/session-readiness.mjs` assessment — overall status
`off | ready | blocked | config-fail-closed`, the half-enabled states of
[session-capture-contract.md §13](session-capture-contract.md), attention
install/enablement evidence, and the dynamically-read publisher-floor
declaration; filesystem+env reads only, so it is evaluated in **both**
report scopes, with `attention.enablement` honestly `unverified` in
`local_plan` mode where the host-CLI plugin list is not probed), the
`session_readiness` `section_presence` row, and
`overall.session_readiness_warnings` (numeric in both modes — derived
from the readiness **status**, never from recommendation counts: the
number of blocking states when `blocked`, `1` when `config-fail-closed`,
else `0`; `blocked` / `config-fail-closed` therefore degrade
`overall.status` to `warning` while `off` stays informational). The
section is **observed-current**: it rereads the on-disk config, so a
dry-run planning `stop-hook` renders the projected value under
`session_settings` beside a readiness that still reports the current
`off` — by design, and labeled `observed-current` in the text render. An
invalid stored `session_capture` value surfaces in both the
`session_settings` fail-closed warning and the readiness
`config-fail-closed` status; the two counters are independent views of
the same root cause by design. The additive-section erratum: the §2/§4
"byte-identical full-mode text" clauses are scoped to the sections that
existed at 1.17 — each additive 1.x section (1.20 `session_settings`,
1.21 `session_readiness`) appends its own text block in both scopes.
Then `runtime-settings-1.21` → `runtime-settings-1.22` (additive,
ADR-0045 S7b) when the session family gained the user-scope-only
`entry_brief` / `entry_brief_empty` keys: config target plans gained
`refused_user_scope_only`, `session_settings` keys gained
`user_scope_only` / `env_override` plus the family-level
`user_scope_only_keys` / `user_scope_resolution_order`, and the repo
target structurally refuses the user-scope-only pair.
Then `runtime-settings-1.22` → `runtime-settings-1.23` (additive,
ADR-0045 S8) when the entry-side readiness diagnosis landed:
`report.entry_readiness` (the shared `lib/session-readiness.mjs`
`assessEntryBriefReadiness` — overall status
`off | ready | blocked | config-fail-closed`, the `entry_brief`
half-enabled hook-chain states of
[session-capture-contract.md §18](session-capture-contract.md), the
user-scope-only gate report, attention install/enablement evidence, the
additive `floors.entry_brief` declaration, and the entry-executor
existence probe against the cached runtime build; filesystem+env reads
only, so it is evaluated in **both** report scopes), the
`entry_readiness` `section_presence` row, and
`overall.entry_readiness_warnings` (numeric in both modes, derived from
the readiness **status** exactly like `session_readiness_warnings`).
Same observed-current semantics and the same additive-section erratum
scope (1.23 `entry_readiness` appends its own text block in both
scopes).
`runtime-settings-1.29` → `runtime-settings-1.30` (additive, ADR-0074
Decision 1): `report.interactive_continue`, a read-only view of the
`interactive_continue` level and the `interactive_continue_land_grants` list
(the `lib/runtime-config.mjs` `loadInteractiveContinueConfig` the grant
resolver gates on): `checkout` (the nearest `.git` above the repository root,
found without git), `status` (the effective level, or `config-fail-closed`),
`level`, `reason`, `user_level`, `repo_level`, `unset_level`,
`repo_raise_ignored`, `grants` (`host/owner/name`), `grant_errors`,
`ignored_repo_keys`, `errors` and `grant_check`, the command that decides a
checkout's grant (the view names no checkout verdict: the grant also needs the
gh repository the write binds). Filesystem+env reads only, so it is evaluated
in **both** report scopes, with its `section_presence` row and
`overall.interactive_continue_warnings` (numeric in both modes: one for a
level that failed closed, one for an invalid grant list; a raise the
repository's file asks for is informational). Neither key is a config key
family, so settings never plans or applies a write for either; the text render
appends its own block in both scopes.
`runtime-settings-1.28` → `runtime-settings-1.29` (additive, C180), with
`runtime-settings-execution-artifact-1.3` → `-1.4`: every plugin-management and
cleanup plan with an argv gains `launch`, how its host CLI starts (`command`,
the resolved executable, and `args_prefix`), or null when the CLI could not be
resolved, beside the logical `command` and `argv` the owner is shown; a plan of
a host whose CLI could not be resolved is `blocked` with the reason, which
names `CLAUDE_BIN` or `CODEX_BIN`. Each `planned_actions` entry, and so the
§1.6 plan hash, gains `launch` as its last key: an override or a Windows shim
target that changes between the presented plan and its execution changes the
hash, and the executor refuses. Execution spawns the launch the plan recorded.
The hash of an unchanged plan differs from a 1.28 one, so a hash presented by
an older runtime is refused once and re-presented (plugins/runtime/README.md
§ Host CLI resolution and Windows).
`runtime-settings-1.27` → `runtime-settings-1.28` (additive, R2): a
plugin-management or cleanup `result` gains `child_running` and `child_pid`.
The CLI now exits once its report has flushed instead of waiting for every
live handle, so a mutating command still running after its timeout and
SIGTERM (it did not close within the grace) is reported as such: `failure_type`
`timeout_child_running`, not retryable, with the pid to wait for, and a
manual follow-up per host (`<host>-plugin-management-command-still-running`,
`<host>-plugin-cleanup-command-still-running`) that offers no command to
re-run. That host gets no further plugin-management or cleanup command in the
run: each remaining plan is `blocked` with `block_reason`
`host-command-still-running` and `blocked_by_pids`, and the follow-up lists
them in `not_started`. Nor does the report offer any command to run on that
host, from either area, requested or not: every plan there carries
`held_by_pids` and the wait guidance as its `next_step` (it keeps its
`command` and `executable` as the record of what was planned; the text output
labels it `held-command`); every recommendation there, in `plugins.*` and the
top-level list, has `command` and `argv` null, `executable` false,
`held_by_pids`, the wait guidance as its `next_step`, and its command as
`held_command`; and every other follow-up for that host moves its `commands`
to `held_commands`, carries `held_by_pids`, and opens its `verify` with the
wait. After the report, or after a failure once the command
started, the CLI still reads that command's output until it exits, then exits
itself: exiting first would close its pipes and cut the command short.
Read-only probes are not waited for.
`runtime-settings-1.26` → `runtime-settings-1.27` is **non-additive** too,
a minor bump for the reason given for 1.26 below (ADR-0064 Decision 7). ADR-0064
removed the notification emitter and the egress surfaces, and with them
`notify_settings`, `notification_plan`, `egress_launcher_plan`,
`overall.notify_warnings`, the three matching `section_presence` rows, the
`notify` entry of `config.key_families`, and the `--notify-*`,
`--notification-plan` and `--egress-launcher-plan` flags. A leftover
`notify_*` config line is now an unknown key the reader drops, so it is inert;
`--unset` refuses to name it, and removing the line is a manual edit
(ADR-0064 Decision 9). Nothing pins the settings report version, so a
partially upgraded host pair has no skew to resolve.
`runtime-settings-1.25` → `runtime-settings-1.26` was the first
**non-additive** bump in this contract's history. ADR-0057 §Decision 11 deleted
`permission_plan` and `permission_plan_codex` with the permission advisor that
produced them, and a field DELETION is not describable as an additive minor: a
1.25 reader meeting a 1.26 report finds two keys gone, and the version is what
says why rather than leaving it to look like a producer fault.
Then `runtime-settings-1.24` → `runtime-settings-1.25` (additive: the config
plan's fourth op — `planned_writes[].op = "remove"`, a `null` `after` for the
REMOVED state, and `removed_lines` on an applied plan that removed any). Before
that, `runtime-settings-1.23` → `runtime-settings-1.24` (additive,
ADR-0040 §4b) when the notification plan's read-check gained
`notification_plan.read_check.tui_notifications_form` — the trust
classification (`absent | true | false | array | invalid`, fail-closed)
through which the captured `tui_notifications_raw` must be read. The raw
alone is misleading: a duplicated `[tui]` table, a trailing-junk line, or
a key whose identity the scan cannot pin down all capture
canonical-looking text out of a config Codex will not load. The same
field rode the `runtime-notification-plan-1.1` plan artifact, where it
was validated on the write path; here it was observed-current and additive,
with the text renderer appending `(form=…)` to the read-check line, until
1.27 removed the section.
The execution artifact
carries the same hash plus the `planned_actions`/`journal[]` write-ahead fields, and
the same additive `codex_hook_review` canonical fields,
under its own `runtime-settings-execution-artifact-1.4` schema
([machine-bootstrap-contract.md §1.5/§1.6/§8.2](machine-bootstrap-contract.md)). The
discriminator exists in **both** modes — a narrowed report must never be
distinguishable only by what it lacks:

- `report_scope`: `"full"` | `"local_plan"`. Top-level, both modes.
- `host_cli_probes`: `{ status: "run", flag: null }` in full mode;
  `{ status: "skipped", flag: "--skip-host-cli-probes" }` in probe-free mode.
- `section_presence`: a map over every top-level report section, with enum
  `evaluated | not_evaluated | local_only`. (`not_requested` was carried only
  by the opt-in plan sections, `evaluated` when requested; 1.27 removed the
  last of them.)

  | Section | full | local_plan |
  |---|---|---|
  | `clis`, `plugins`, `plugin_command_surface`, `plugin_management`, `plugin_cleanup`, `hook_settings`, `codex_hook_review` | `evaluated` | `not_evaluated` (value `null`) |
  | `config`, `companion_settings`, `session_settings`, `session_readiness`, `entry_readiness`, `receivers`, `receiver_reinstall`, `mutation_boundary`, `artifacts`, `limits`, `overall` | `evaluated` | `evaluated` |
  | `recommendations` | `evaluated` | `local_only` |

- **Null, never empty**: probe-derived sections are `null` when skipped —
  never `{}`, `[]`, or zero counters. An empty container or zero counter must
  never read as "evaluated and clean" (the false-pass rule). `null`-vs-omit
  was resolved to `null`: it keeps the key set stable across modes and makes
  unguarded consumers fail visibly (`Object.values(null)` throws exactly like
  `Object.values(undefined)`; the discriminator carries the semantics, `null`
  carries the ergonomics).
- `recommendations` in `local_plan` mode is rebuilt from evaluated inputs only
  (config-derived hints, `companion_settings`,
  `session_settings`, `session_readiness`, `entry_readiness` — erratum 2026-07-10: the
  config-area hints are evaluated-derived and stay) and marked
  `local_only` in `section_presence` — it MUST NOT silently present as full
  coverage.
- `overall`: gains `scope: "full" | "local_plan"`. The `status` enum is
  unchanged (`pass` | `warning`) and is computed over evaluated sections only.
  **Erratum (2026-07-10, Plan-verify)**: in `local_plan` mode, "evaluated
  sections" included requested plan sections — a requested plan section whose
  own `status` was `blocked` (or failed) yielded `status: "warning"`, never an
  unqualified local pass. (Full mode had the same pre-existing gap — a
  blocked notification plan did not warn — deliberately unchanged by this
  contract and recorded as a follow-up.) 1.27 removed the last plan sections,
  so neither clause has a subject left.
  Probe-derived counters are `null` (not `0`) in `local_plan` mode:
  `plugin_recommendations`, `hook_warnings`, `hook_review_warnings`,
  `auth_warnings`, `plugin_cleanup_warnings`, `plugin_management_executed`,
  `plugin_management_failed`. Evaluated counters (`planned_config_writes`,
  `applied_config_targets`, `setting_warnings`,
  `session_warnings`, `session_readiness_warnings`,
  `entry_readiness_warnings`, `interactive_continue_warnings`) stay numeric. (`summarizeSettings`, today `settings.mjs:2096`, dereferences
  `report.clis`/`report.plugins`/`report.plugin_management` unconditionally
  and MUST gain scope-aware guards.)
- `mutation_boundary` honesty amendment (**both modes** — fixes a
  pre-existing gap surfaced by this decision's peer review):
  `mutation_boundary.writes_allowed` MUST enumerate requested plan-artifact
  families. It used to report `"none; dry-run only"` even while a requested
  plan wrote its artifact. "Dry run" must never render as "no writes" while
  plan artifacts are being written. (The example that surfaced this was
  `--permission-plan`, removed by ADR-0057; the rule outlived it and governed
  `--notification-plan` and `--egress-launcher-plan` until ADR-0064 removed
  them. No settings flag writes a plan artifact now, and the rule binds any
  that is added.)

## 4. Rendering contract

- **JSON**: full mode = current output plus the additive §3 discriminator
  keys, nothing else changed. `local_plan` mode = discriminator keys +
  `null`ed probe-derived sections; the key set matches full mode.
- **Text** (`formatText`, today `settings.mjs:2133`, dereferences
  `report.clis[name]`/`report.plugins[name]` unconditionally and MUST gain the
  same guards):
  - Full mode: byte-identical to pre-1.17 output.
  - `local_plan` mode: the header mode string gains the scope (e.g.
    `runtime:settings <version> (local-plan)` /
    `(local-plan+config-apply)` via `formatSettingsMode`), followed by
    explicit `report scope: local_plan` and
    `host CLI probes: skipped by --skip-host-cli-probes` lines; every skipped
    section renders one explicit `not evaluated` line instead of its normal
    body (never a zero-count summary line); the overall line is qualified —
    `local plan: pass` / `local plan: warning` — an unqualified `pass` is
    never printed from a narrowed report.

## 5. Artifact-family exclusion

- The mode MUST NOT create or update anything under
  `.agentic-plugins/runs/settings/**`. Both durable consumers treat that
  family as **execution evidence** — `dashboard.mjs:295` and
  `doctor.mjs:1955` read the newest `settings.json` there — so an unevaluated
  run recorded there could mask an earlier failed execution. Structurally,
  the single writer (`writeSettingsExecutionArtifact`, gated at
  `settings.mjs:321-328` on the three rejected executor/attest flags) is
  unreachable in this mode; a regression test pins the invariant regardless.
- The plan-artifact families (notification and egress-launcher) were
  unaffected: when their flags were requested they wrote their own families
  exactly as in full mode. Their artifact pointers lived inside each plan
  section (`notification_plan.artifact`, `egress_launcher_plan.artifact`) — **not** in `report.artifacts`, which
  carries only `settings_execution` (erratum 2026-07-10) — and
  `mutation_boundary.writes_allowed` enumerated the requested families
  (§3). ADR-0064 removed both flags; their retained runs stay on disk as
  history (ADR-0064 Decision 8).

## 6. Test obligations (S2B)

1. **New settings probe-boundary suite** (the existing
   `tests/runtime/test-consensus-probe-boundary.mjs` is consensus-specific by
   design): an injected-runner test asserting **zero** runner calls under
   `--skip-host-cli-probes`, plus a black-box CLI test with `claude`/`codex`
   marker shims on `PATH` proving no real host CLI is spawned.
2. Default full-mode regression: probes still run, sections evaluate, text
   output byte-compatible (modulo nothing), JSON delta limited to the §3 keys.
3. Renderer guards: `summarizeSettings` and `formatText` on a narrowed report
   (no throw, qualified output, explicit not-evaluated lines).
4. Schema-version lockstep: the `runtime-settings-1.30` report constant and the
   `runtime-settings-execution-artifact-1.4` execution-artifact constant, and the
   exact-version assertions that pin each (`test-settings-probe-boundary.mjs` pins
   both constants; `test-settings.mjs` pins the report version and the artifact
   version), updated together.
5. Conflict rejection: each rejected flag, exercised through the **exported
   `runSettings` API** (not only argv), rejects before any probe, config
   write, or artifact write.
6. Artifact-family exclusion: seed an earlier failed settings execution
   artifact, run every allowed probe-free combination (`--apply`, and each
   plan flag and their combinations while plan flags existed), and assert the
   `runs/settings` directory, its latest pointer, and the doctor/dashboard
   latest-run selection are unchanged (non-masking).
7. `mutation_boundary` honesty: with a plan flag requested,
   `writes_allowed` enumerated the plan-artifact family (both modes). With
   no plan flag left (1.27), the suite instead pins that the removed plan and
   `--notify-*` flags are refused and that a report carries none of the
   removed sections.

## 7. Non-goals

- No probe-free variant of `runtime:doctor` (doctor *is* the probe surface).
- No runtime-wide evidence-axis ADR yet — promote when a second command
  adopts the axis (see the preamble).
- No change to consensus's probe boundary (`lib/peer-execution-context.mjs`
  and its allowlist test own that seam); the capability-narrowed
  `runCompanion` executor remains a separate deliverable.
- No host-native config writes, no permission/sandbox changes, no host
  session mutation — unchanged ADR-0035 §4 ceiling.
