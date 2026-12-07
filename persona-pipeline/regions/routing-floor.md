**Code-backed floor vs prose-only fields (honest limits).** Of the seven
fields, only the compact core survives into durable state (the
`next_action` string) and is therefore **code-emitted** at terminal
completions — the runtime footer renders it as `recommended next work`,
alongside the pointer-shaped evidence it also code-emits (the workflow
path artifact and the `workflow checkpoint` line). `rejected_alternatives`
and the full `rationale` have **no durable home** (ADR-0029 §3 freezes the
`next_action` schema) and thus **zero active triggers** (the ADR-0031
lesson): they render only because the completing surface follows this
contract, and are pinned by shape tests, not by execution. `confidence` had
none either until ADR-0063 D6: it now persists as `next_step_confidence`
beside `selected_next`'s closed-enum form (above). `session` is computed
live in the completing session (§ Session advice); of it only `either` for a
`commit` next step persists, as `next_step_session`, which the footer renders
from projection version 2 (ADR-0074 Decision 6, item 5); `same` and `new`
are live only. The
canonical seven-field template, the completion-flag minimum-content
criteria, and the footer's generic-fallback visibility rules live in the
runtime plugin's `docs/completion-output-contract.md`; every persona
completion surface carries the template as a structure-pinned block
(`tests/plugin-shape/test-completion-output-contract.mjs`).
