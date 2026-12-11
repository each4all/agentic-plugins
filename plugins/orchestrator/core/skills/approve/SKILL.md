---
name: approve
description: "Records the owner's approval of the macro plan as it stands — plan_approval bound to the plan's hash (ADR-0063 D6). A workflow meta operation, not a planning verb. Use only when the owner asks to approve the plan; never to approve on the owner's behalf."
---

# Approve (orchestrator meta skill)

`approve` records the owner's approval of a macro plan:
`plan_approval_status=approved`, `plan_approval_approved_at`, and
`plan_approval_plan_hash`, the sha256 of the subtasks as they stand
(ADR-0063 D6). It shows the plan it approves and binds the approval to it: the
hash shown is the hash approved, and a plan that changes in between is
refused. It does not mutate `current_phase`, `next_action`, or
`plan.subtasks[]`.

When the plan changed the `topic` or `profile` of a subtask already in
progress, the approval also rebinds that subtask's child to the words approved
(ADR-0068 Decision 8), records the rebinding with the approval
(`plan_rebindings`, `plan_approval_id`), and tells each active child the
change as a phase note, old and new words; the child's next step stays the one
it recorded. Its work is then accepted at its terminal note and at
`orchestrator:done` instead of being refused `dispatch-changed`. A `branch`
or `verb` change is never rebound.

Any later `plan-set` returns the plan to pending approval
(`awaiting_owner_gate=plan-conflict` when its Plan-verify verdict is
`conflict`, `plan-approval` otherwise). Under ADR-0063's Claude autopilot,
`orchestrator:next` dispatches only an approved plan whose hash still matches
the plan and refuses anything else (`plan-unapproved`); an interactive
`orchestrator:next` does not require an approval, and prints one warning line
for a plan pending approval or changed since it was approved.

---

## Host availability

| Operation | Claude | Codex |
|-----------|--------|-------|
| `state.mjs plan-hash` (read-only) | Yes | Yes |
| `state.mjs plan-approve` | `--host claude` | `--host codex` |
| `state.mjs awaiting-owner-clear --gate plan-conflict` | `--host claude` | `--host codex` |
| `state.mjs rebind-deliver` (ADR-0068 Decision 8) | `--host claude` | `--host codex` |
| Schema preservation | Yes | Yes |

Approval is host-neutral state: a plan approved on Codex is approved for a
Claude autopilot run, because both hosts read the same macro file.

---

## Command resolution

| Concern | Claude | Codex |
|---------|--------|-------|
| Entry | `/orchestrator:approve [--workflow=<macro-id>]` | `$orchestrator:approve [--workflow=<macro-id>]` |
| Plugin root | `$CLAUDE_PLUGIN_ROOT` or Claude cache fallback | For a mentioned `orchestrator` skill, the plugin directory that contains it: Codex injects a mentioned skill with its absolute path (`<path>…/core/skills/<skill>/SKILL.md</path>`), and dropping `/core/skills/<skill>/SKILL.md` from it leaves the root, which holds `.codex-plugin/plugin.json`. If that path is no longer in context, for example after compaction, a new mention of the skill supplies it again. With the default Codex home and the `agentic-plugins` marketplace added from Git, the root is `~/.codex/plugins/cache/agentic-plugins/orchestrator/<version>`, the versioned copy Codex loads skills from, and `~/.codex/.tmp/marketplaces/agentic-plugins/plugins/orchestrator` is the marketplace checkout, which tracks the repository's `main` branch, not that copy. |
| Host flag | `--host claude` | `--host codex` |

The Claude command runbook is `commands/approve.md`.

---

## Phase 0 — Resolve the macro

The arguments reach the block below through an args file, never as shell
source (ADR-0059, C134(a)): typed into a command, a quote, `$` or backquote in
them would be read as code. Create a private directory for it
(`mktemp -d "${TMPDIR:-/tmp}/agentic-args.XXXXXX"`, noting the path it
prints), write `args.json` in it with your file-editing tool, holding
`{"agentic_args": 1, "text": "…"}` with `text` set to the arguments exactly
as typed, as a JSON string (`""` when there are none), and put that path in
the block's `ARGS_DIR` line. The block reads it with `state.mjs command-args
--command approve` (grammar: `scripts/lib/command-args.mjs`), as
`commands/approve.md` Phase 0 does, which removes the file and its directory
once read; any argument but `--workflow=<macro-id>`, and a word holding a
quote or backslash, is refused. It resolves the macro by that id (refused
unless basename-shaped; `state.mjs resolve-workflow` looks in the orchestrator
workflow homes of this checkout's read set, ADR-0067 Decision 4, item 2, and
exits non-zero when no root holds it, 3, or two files do, 1), else the active
macro of the current branch, else the macro whose plan names it (`find-macro`),
and prints the macro's path and id:

```bash
ARGS_DIR='<directory from mktemp>'
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
GIT_BRANCH="$(git branch --show-current)"
ARGS_JSON="$(node "<plugin-root>/scripts/state.mjs" command-args \
  --command approve --args-file "$ARGS_DIR/args.json")" || exit 1
ARG_WORKFLOW_ID="$(printf '%s' "$ARGS_JSON" | node -e 'let d="";process.stdin.setEncoding("utf8").on("data",c=>d+=c).on("end",()=>process.stdout.write(JSON.parse(d).workflow_id))')" || exit 1
if [ -n "$ARG_WORKFLOW_ID" ]; then
  case "$ARG_WORKFLOW_ID" in
    */*|*\\*|..|.*) echo "✗ --workflow=$ARG_WORKFLOW_ID is not a basename-shaped workflow id." >&2; exit 1;;
  esac
  MACRO_PATH="$(node "<plugin-root>/scripts/state.mjs" resolve-workflow \
    --repo-root "$REPO_ROOT" --workflow-id "$ARG_WORKFLOW_ID")" || exit 1
else
  [ -n "$GIT_BRANCH" ] || { echo "✗ Detached HEAD — name the macro with --workflow, or switch to the macro's branch or a subtask branch." >&2; exit 1; }
  MACRO_PATH="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit 1
  if [ -z "$MACRO_PATH" ]; then
    MACRO_PATH="$(node "<plugin-root>/scripts/state.mjs" find-macro \
      --repo-root "$REPO_ROOT" --subtask-branch "$GIT_BRANCH")" || exit 1
  fi
fi
[ -n "$MACRO_PATH" ] || { echo "✗ No macro workflow references branch '$GIT_BRANCH'; name one with --workflow." >&2; exit 1; }
printf 'MACRO_PATH=%s\nMACRO_ID=%s\n' "$MACRO_PATH" "$(basename "$MACRO_PATH" .md)"
```

When it stops, there is no plan to approve. The later blocks use the
`MACRO_PATH` it printed, the path a program found, never the id you were
given.

---

## Phase 1 — Show what the approval binds to

```bash
node "<plugin-root>/scripts/state.mjs" plan-hash --workflow-path "$MACRO_PATH"
```

It prints `{plan_hash, subtasks, approval, approved_at, awaiting_owner_gate,
awaiting_owner_pointer, rebind_view, rebind_digest}`. `subtasks` is exactly
what the hash covers: each subtask's id, label, branch, blocked_by, verb,
profile and topic. Progress (status, the engineer workflow, commit, pull
request) is not covered, so a plan stays approved while it executes. Show the
owner the subtask table and the hash.

`rebind_view.rows` holds one row per in-progress subtask the approval
rebinds, tells, or cannot rebind (ADR-0068 Decision 8, item 2): its `child`,
`child_state` (`active` or `archived`), `next_step`, the `kind`
(`rebind` on the fields in `changed`; `not-rebindable`, a `branch` or
`verb` change whose writes stay refused `dispatch-changed`; `matches`;
`told`, a subtask not in progress, in `status`, whose active child was told
other words and is told the change, though nothing rebinds it; or
why no child is rebound, in `detail`), the fields `not_compared` because the
child recorded none, and `delivery`, the fields a note will tell it
(with `restate`, a note that tells the words in full: the approval replaces a
record it could not read, or the child was there when an earlier approval
replaced one and no note has told it since, so what the child was last told
is not known). A row of an archived child that the told check below will
refuse carries `refused`, the refusal, and is shown even when it matches its
dispatch; render it as `refused at every write that binds it: <refused>`. The
macro's audit records such a row refused, never rebound.
`rebind_view.unknown` names the in-progress subtasks in that state that no
note restates yet; show them too: a run holds their next step until an
approval restates it. Whatever the view shows, and whatever a child's
dispatch, the writes that bind it (the re-attach, the terminal writeback and
`orchestrator:done`'s completion) refuse a child a note to which is still
pending, one last told other words for its subtask, and one whose last words
the record cannot vouch for, until a note has told it (a run's boundary, or
`state.mjs rebind-deliver`; ADR-0068 Decision 8, item 4), and a run does not
step it: the run's boundary asks the same check of the child it would step
(the recorded owner, or, with none, the one it selected). An approval tells
only the child it would rebind: while no owner is recorded and several
workflows claim the subtask, record the child its owner first
(`subtask-update --expect-dispatch`, which `orchestrator:done` prints). An archived child,
which no note reaches, is completed by `orchestrator:done --waive-dispatch`
with a reason, which the macro records; or the plan is revised back to the
words it was last told.
`rebind_view.carried` lists the completed subtasks whose rebinding is kept.
Show the owner a second table of these rows, and keep `rebind_digest`.

---

## Phase 2 — Approve exactly that

```bash
node "<plugin-root>/scripts/state.mjs" plan-approve \
  --workflow-path "$MACRO_PATH" --host <claude|codex> \
  --expect-hash "<plan_hash from Phase 1>" \
  --expect-rebind "<rebind_digest from Phase 1>"
```

It prints `{workflowPath, plan_hash, approved_at}` (`noop: true` when this
hash was already approved and nothing is left to record or tell; nothing is
written), with `rebindings` and `deliveries` when it rebound and told
children, removes the `plan-approval` gate, and appends `### Plan approved at
<iso> (hash <12 hex>)` to the macro, with each rebinding, row and note. A
child it could not tell yet is named on stderr (`⚠ … is not told yet`): its
work is not accepted under the new words until it is; `state.mjs
rebind-deliver --workflow-path "$MACRO_PATH" --host <claude|codex>` tells it,
as a Claude autopilot run does before the child's next step. It exits 1 with
the reason when:

- the plan changed since Phase 1 — show the new plan and ask again;
- the in-progress children changed since Phase 1 (a child's state, recorded
  dispatch or next step) — show the new rows and ask again;
- a run of the macro is live, or another command holds its run lock: every
  approval joins that lock (ADR-0068 Decision 8, item 3). Stop the run or wait
  for it to drain, then approve again. An approval killed while it held the
  lock leaves its entry; the refusal names the `state.mjs admission release …`
  command that removes it once that process is gone. The release refuses
  while a note's writer the approval started is still running (it may still
  append its note): wait for it to end;
- the approval would rebind or tell a subtask that is held, or whose release
  awaits its comparison;
- the record of its rebindings would exceed its cap (the in-progress
  instruction text it tells is too long);
- `awaiting_owner_gate=plan-conflict` — the Plan-verify ensemble disagreed.
  The owner revises the plan (`orchestrator:plan`), or decides the conflict,
  clears it with `state.mjs awaiting-owner-clear --workflow-path "$MACRO_PATH"
  --host <claude|codex> --gate plan-conflict` (the plan returns to
  `plan-approval` and the macro records the resolution), and approves again;
- the plan has no subtasks, or the macro is terminal;
- `AGENTIC_AUTOPILOT` names an autopilot run — only the owner approves.

---

## Completion

Report the approved hash (first 12 hex characters), the subtask count, and the
workflow path, then an **Active Next-Action Proposal** derived from the macro
state, per `core/skills/_shared/references/session-handoff.md § Active
Next-Action Proposal` — the canonical seven-field template (runtime
completion-output contract):

```
- selected_next:         <macro action | owner decision>
- rejected_alternatives: <1-2 alternatives, each + one-line why-not>
- rationale:             <why best — 본질/근본 (essence/foundation) + Standards/Root-Cause gate>
- evidence_pointers:     <macro plan / subtask states / phase notes — pointers only>
- confidence:            <HIGH | MEDIUM | LOW>
- next_command:          <the command state.mjs continue-check printed (session-handoff.md § Session advice), as printed>
- session:               <same | new | either> — <the reason; both lines as state.mjs continue-check prints them (session-handoff.md § Session advice)>
                         new session: <the command a new session types to take the step, or "none: <why>">
```

Fill `next_command` and `session` from the macro's continue check, run
after this command's last write to the macro: § Session advice of
`core/skills/_shared/references/session-handoff.md`, with `--boundary macro-approve`
and no `subtask.txt` (ADR-0074 Decisions 5 and 6). The check's stop line (`stop:
<reason>`, an owner gate beside it) says why the chain stops here; carry it
on the line after the proposal. `selected_next` and the other fields follow
the command it names, never a command of their own. When the command
refused or stopped before its last write, the proposal is the recovery the
refusal names (a worktree, a resume, a rerun with a flag), and the check is
not run for it.

For an approved plan the typical `selected_next` is `orchestrator:next`
(`$orchestrator:next` on Codex, `/orchestrator:next` on Claude); for a
refusal it is the recovery above. For an approved plan, after the proposal's
`session` field and its `new session:` line, add the line
`state.mjs lane-advice --workflow-path "$MACRO_PATH" --repo-root "$REPO_ROOT" --format line`
prints, when it prints one (ADR-0067 Decision 8, item 2): the subtasks that
could run side by side and the autopilot command that would run them so, or
that the state-root cutover comes first. Display only; the autopilot runs on
Claude Code only (ADR-0063 D9).

---

Two limits, stated as they are (ADR-0068 Decision 8, item 7): until the
persona's operations are visible to the orchestrator, the approval cannot see
one open in a person's session in that subtask's lane, so the owner closes
their own sessions there first; and an orchestrator older than this release
joins no lock and keeps the `plan_approval_id` it does not know, so its
approval can pass between two looks of a live run, and its approval of the
identical plan within the same second cannot be told from this one's.
Approve from hosts that run this release.

---

## Anti-patterns

- Do not approve on the owner's behalf, or as a side effect of another
  command.
- Do not clear `plan-conflict` without the owner's decision on the conflict.
- Do not edit the approval keys in the workflow frontmatter by hand.
- Do not approve a hash, or a rebinding view, the owner was not shown.
