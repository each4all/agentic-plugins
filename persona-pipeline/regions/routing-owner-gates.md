### Owner gates

A genuine owner judgment ends a verb with an owner gate instead of a terminal
write. The verb records the judgment in its phase note under the heading the
table names, then its last write is `finish-verb --next-step-kind
owner-decision --owner-gate <gate> --owner-gate-anchor <anchor>`: the gate
and the next step in one write, with the workflow left open. Recording a gate
turns an inherited terminal marker off, the Stop hook never archives a
workflow with a gate pending (on its branch or in the off-branch sweep), and
the session handoff names the gate's resolving surface as the next action.
Such a stop prints no footer, and its proposal still carries the `session`
field (§ Session advice): `same`, since the resolution needs this
conversation, with `needsConversation` naming the gate and `command` as § Session
advice says for an owner decision. The same holds for a gate a later invocation finds
pending, and for a lifecycle pause `awaiting-owner-set` records.

| gate | set when | heading · anchor | resolved by |
|---|---|---|---|
| `decide-conflict` | `/{{persona}}:decide` leaves the decision to the owner: a CONFLICT remained (recorded with its run id) or a veto gate is unresolved | `Ensemble synthesis` · `ensemble-synthesis` | the owner's selection in `/{{persona}}:decide` (its Owner selection step clears the gate) |
| `peer-conflict` | `/{{persona}}:critique` or `/{{persona}}:investigate`: the synthesis verdict is `conflict` (recorded with its run id) | `Ensemble synthesis` · `ensemble-synthesis` | the owner rules on the contested items, then `awaiting-owner-clear --gate peer-conflict --resolution-file <the ruling's file>` with the next step |
| `recurring-finding` | `/{{persona}}:refine`: a finding an earlier refine pass on this workflow already addressed survives verification again | `Recurring finding` · `recurring-finding` | the owner's fix-now-or-defer in `/{{persona}}:refine` (its Owner decision step clears the gate) |
| `scope-routing` | a verb concludes the request does not belong in this verb or workflow (another route in the Routing Recommendation fits) | `Routing recommendation` · `routing-recommendation` | the owner picks the route, then `awaiting-owner-clear` with the next step |
{{#capability commit_surface}}
| `staging-set` | `/{{persona}}:commit` under autopilot (with `dispatch_target` on, the one path that records it): the staging set needs the owner | `Phase 7 plan` · `phase7-plan` | interactive `/{{persona}}:commit`, which clears it once the owner confirms the set |
{{/capability}}
{{#capability dispatch_target}}
| `pr-handling` | under autopilot, the task itself needs an outward action: a push, a pull request, a release or an issue | `Outward action needed` · `pr-handling` | the owner takes or declines the action, then `awaiting-owner-clear` with the next step |
| `critique-cap` | `/{{persona}}:critique` under autopilot ends at the subtask's critique cap (3 rounds by default, the owner's grants included) with a CRITICAL, recurring, peer-contested or veto finding still open (C176, ADR-0072 Decision 2: an open MAJOR of any other kind is deferred as a known limit at the cap instead) | `Critique cap reached` · `critique-cap` | the owner grants further rounds (`awaiting-owner-clear --gate critique-cap --grant-critique-rounds <n>` with the next step refine) or accepts the open findings as known limits (`--resolution-file` naming them, the next step commit) |
{{/capability}}

One more gate is read like these but set by no verb's finish: `refine-cap`
(heading `### Refine cap reached`, anchor `refine-cap`, the next step
`owner-decision`). Refine's own writer, `state.mjs refine-cap --action
judge`, records it interactively when a refine run's two-pass budget is spent with its completion predicate unmet,
after any settled pass when every open blocker is one no pass can fix (then
with the route as its only exit), or when a second batch was rejected
entirely. It is never recorded under an autopilot run.
{{#capability dispatch_target}}
There a pending one refuses at the preflight like any gate.
{{/capability}}
The owner picks one exit
in `/{{persona}}:refine`'s Owner decision step, of those it offers for the run:
a final pass, close with the open MAJOR findings as known limits, or a route,
the one always open (ADR-0073 Decision 3 says when each applies). Only
refine's own refine-cap writer, which records the gate with the refine run it
caps, sets and clears it (`state.mjs refine-cap --action clear --gate-id
<the gate's id> --exit a|b|c`); every generic writer refuses it
(`awaiting-owner-set`, `finish-verb --owner-gate`, `awaiting-owner-clear`,
so the recipe below is never its clear), inside a
`/{{persona}}:start` lifecycle too. While a refine run is open,
`recurring-finding` is set by the same judgment and answered through
`state.mjs refine-cap --action recurring --answer fix-now|defer`, which maps
the answer onto the run's budget; the generic writers refuse it there. A
route to a follow-up leaves a hold the owner leaves once, with `state.mjs
refine-hold --to critique|commit|close`. A
release that reads the gate but lacks that writer cannot clear it: clear a
pending `refine-cap` with the release that set it, before any downgrade
(ADR-0073 Decision 7, item 4).

`state.mjs awaiting-owner-clear --gate <gate> --resolution-file <the decision's
file> --next-step-kind … --next-step-confidence … [--next-step-verb …]
--next-action-file <the next action's file>` records the owner's decision,
clears the gate, names the next step and replaces the gate's `Owner: …` next
action in one write; it refuses, writing nothing, when the gate set on the
workflow is another one. The decision and the next action are text: each
reaches `state.mjs` as a file written with the file-writing tool, never on
the command line (ADR-0059, amendment of 2026-10-10), into a private text
directory this block makes and marks (ADR-0059 Decision 9); note the path it
prints. Fill `<plugin-root>` with this plugin's installed root, the path you
read this reference from, cut before its `/core/skills/` directory:

```bash
# A private text directory, marked so that the step that reads it
# last releases it (ADR-0059 Decisions 9 and 10).
MAKE_KIND='text'
MAKE_PARENT=''
{{> tmpdir-make-skill}}
printf '%s\n' "$MADE_DIR"
```

Once the clear has succeeded, nothing reads the two files again: release
their directory with this block (Decision 10). A clear that refused keeps it
for the retry.

```bash
TEXT_DIR='<the directory holding the decision and the next action>'
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is empty or not filled in; nothing was released." >&2; exit 1 ;;
esac
# ADR-0059 Decision 10, item 1 — the clear succeeded: no block, rerun or
# continuation reads the decision or the next action again.
RELEASE_PATH="$TEXT_DIR"
{{> tmpdir-release-skill}}
```
Inside a `/{{persona}}:start` lifecycle, decide's Owner selection records no
next step instead (`--clear-next-step true`): the lifecycle owns its phase
order.
{{^capability commit_surface}}
`staging-set` belongs to a commit command, and {{persona}} declares
`commit_surface` off, so `state.mjs` refuses to set it, naming the capability.
{{/capability}}
{{^capability dispatch_target}}
`pr-handling` and `critique-cap` belong to autopilot dispatch, and
{{persona}} declares `dispatch_target` off, so `state.mjs` refuses to set
them, naming the capability; an inherited `AGENTIC_AUTOPILOT` changes nothing a {{persona}}
command writes (ADR-0066 Decision 3).
{{/capability}}
Reading a workflow file, `state.mjs` accepts all eight gate names (ADR-0066
Decision 7 validates each schema 1.4 key on its own).

**The conflict gates and their consensus task file (ADR-0067 Decision 8).**
`decide-conflict` and `peer-conflict` are the conflict gates. On a synthesis
verdict of `conflict` the verb writes the contested items to
`.agentic-plugins/state/{{persona}}/consensus/<workflow id>.<run id>.md`, in
the workflow's own home (`state.mjs consensus-task`, which refuses unless
`ensemble_results` holds the run with the verdict `conflict`), and records the
gate with that run id, `awaiting_owner_run_id` (`finish-verb
--owner-gate-run-id`, or `awaiting-owner-set --run-id` inside a lifecycle).
The file is current only while the gate names the run, `ensemble_results`
holds that run with the verdict `conflict`, and the file exists
(`state.mjs consensus-proposal`). A gate set without a run id (an owner
selection, a veto) deletes the key; a gate set again over itself that names
another run, or none, and every clear retire the file of the run they
replace, renamed `<workflow id>.<run id>.resolved.md` and kept as evidence.
The proposal selects the owner's decision after a bounded consensus round,
`/runtime:consensus plan --task-file <the file's absolute path> --peers
claude,codex --max-rounds 2`, which the owner runs; nothing runs it
automatically.
