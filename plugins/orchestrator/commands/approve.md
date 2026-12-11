---
description: Approve the macro plan as shown — records plan_approval bound to the plan's hash (ADR-0063 D6)
argument-hint: [--workflow=<macro-id>]
---

# Orchestrator · Approve

$ARGUMENTS

`/orchestrator:approve` records the owner's approval of a macro plan in the
macro workflow's frontmatter: `plan_approval_status=approved`,
`plan_approval_approved_at`, and `plan_approval_plan_hash`, the hash of the
subtasks as they stand (ADR-0063 D6). It prints the plan it approves and binds
the approval to that plan: the hash it shows is the hash it approves, and a
plan that changes in between is refused. Any later `plan-set` returns the plan
to pending approval, so an approval never outlives the plan it was given for.
Under ADR-0063's autopilot, `/orchestrator:next` dispatches only an approved
plan whose hash still matches and refuses anything else (`plan-unapproved`);
an interactive `/orchestrator:next` does not require an approval, and prints
one warning line for a plan pending approval or changed since it was approved.

When the plan changed the `topic` or `profile` of a subtask already in
progress, the approval also rebinds that subtask's child to the words approved
(ADR-0068 Decision 8): it prints a second table, one row per in-progress
subtask it rebinds, tells, or cannot rebind, with the child's state and next
step, and approves exactly what that table showed. It records the rebindings
with the approval (`plan_rebindings`, `plan_approval_id`), and the child's
work is then accepted at its terminal note and at `/orchestrator:done` instead
of being refused `dispatch-changed`. Each active child is told the change
first, as a phase note naming the old and new words; the child's next step
stays the one it recorded. A `branch` or `verb` change is never rebound: its
row says so, and its writes stay refused.

It does not mutate `current_phase`, `next_action`, or `plan.subtasks[]`. The
workflow namespace is `.agentic-plugins/state/orchestrator/` for new repos;
legacy `.claude/agentic-orchestrator/` state remains active until explicit
migration.

**Cognitive runbook lives in
`${CLAUDE_PLUGIN_ROOT}/core/skills/approve/SKILL.md`**. This command owns
Claude-host shell bootstrap; the skill documents Codex use.

Plugin root: each shell block below opens by setting `$CLAUDE_PLUGIN_ROOT` —
from `AGENTIC_ORCHESTRATOR_ROOT` when that is set, else from the plugin path
Claude Code writes into this command when it loads it, else from the newest
version in the plugin cache. Keep that opening line when you run a block: a
shell variable does not outlive a Bash call.

**Arguments** reach the block through an args file, never as shell source
(ADR-0059, C134(a)): typed into a block, a quote, `$` or backquote in them
would be read as code. Before the block:

1. Create a private directory for the file, and note the path it prints:

   ```bash
   mktemp -d "${TMPDIR:-/tmp}/agentic-args.XXXXXX"
   ```

2. With your file-writing tool, not the shell, create `args.json` in that
   directory holding `{"agentic_args": 1, "text": "…"}`, with `text` set to
   the arguments above exactly as typed, as a JSON string (`""` when there
   are none).

Then run the block with that directory in its `ARGS_DIR` line. The block reads
the file with `state.mjs command-args --command approve` (grammar:
`scripts/lib/command-args.mjs`), which removes the file and its directory once
read, so each run of the block takes a new args file. The field it reads:
- `workflow_id` ← the value of `--workflow=<id>`, or empty if absent.

Any other argument, and a word holding a quote or backslash, is refused before
anything is read or written.

Approval is the owner's act. Run this command only when the owner asked for
it; never approve on the owner's behalf, and never from an autopilot worker
(`state.mjs plan-approve` refuses when `AGENTIC_AUTOPILOT` names a run).

**Run the block below in one Bash invocation.** It resolves the macro, prints
what it will approve, and approves exactly that.

---

## Phase 0 — Resolve the macro, show the plan, approve it

```bash
ARGS_DIR='<directory from step 1>'
CLAUDE_PLUGIN_ROOT="${AGENTIC_ORCHESTRATOR_ROOT:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/orchestrator -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
REPO_ROOT="$(git rev-parse --show-toplevel)"
GIT_BRANCH="$(git branch --show-current)"
# The arguments, parsed from the args file the agent wrote (ADR-0059,
# C134(a)): command-args reads it by approve's grammar and removes it, so no
# character the user typed is shell source.
ARGS_JSON="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" command-args \
  --command approve --args-file "$ARGS_DIR/args.json")" || exit 1
ARG_WORKFLOW_ID="$(printf '%s' "$ARGS_JSON" | node -e 'let d="";process.stdin.setEncoding("utf8").on("data",c=>d+=c).on("end",()=>process.stdout.write(JSON.parse(d).workflow_id))')" || exit 1
MACRO_PATH=""
if [ -n "$ARG_WORKFLOW_ID" ]; then
  # Reject path-component overrides — `--workflow=../archive/<id>` would
  # otherwise address an archived or unrelated file.
  case "$ARG_WORKFLOW_ID" in
    */*|*\\*|..|.*)
      echo "✗ --workflow=$ARG_WORKFLOW_ID invalid — must be a basename-shaped workflow id (no '/', '\\\\', '..', or leading '.')." >&2
      exit 1;;
  esac
  # ADR-0067 Decision 4, item 2 — the macro file in the orchestrator workflow
  # homes of this checkout's read set, the default state root's first. Two
  # files holding the id are an error, named on stderr, never a choice.
  if ! MACRO_PATH="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" \
    resolve-workflow --repo-root "$REPO_ROOT" --workflow-id "$ARG_WORKFLOW_ID")"; then
    echo "✗ --workflow=$ARG_WORKFLOW_ID names no single macro file in the orchestrator workflow homes of this checkout's read set (the reason is above; archived macros are not addressed)." >&2
    exit 1
  fi
else
  if [ -z "$GIT_BRANCH" ]; then
    echo "✗ Detached HEAD — pass --workflow=<macro-id>, or switch to the macro's branch or a subtask branch." >&2
    exit 1
  fi
  MACRO_PATH="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit 1
  if [ -z "$MACRO_PATH" ]; then
    MACRO_PATH="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-macro --repo-root "$REPO_ROOT" --subtask-branch "$GIT_BRANCH")" || exit 1
  fi
fi
if [ -z "$MACRO_PATH" ]; then
  echo "✗ No macro workflow on branch '$GIT_BRANCH'. Pass --workflow=<macro-id>, or run /orchestrator:plan first." >&2
  exit 1
fi

# What the approval binds to: the hash and the subtask fields it covers.
SHOWN="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" plan-hash --workflow-path "$MACRO_PATH")" || exit 1
# Every field the hash covers is shown — id, label, branch, blocked_by,
# verb, profile, topic — with | and line breaks escaped so a cell stays one cell.
printf '%s\n' "$SHOWN" | node -e 'let d="";process.stdin.setEncoding("utf8").on("data",c=>d+=c).on("end",()=>{const o=JSON.parse(d);const keys=["id","label","verb","profile","branch","blocked_by","topic"];const cell=(v)=>(v===undefined?"":Array.isArray(v)?v.join(", "):String(v)).replace(/\\/g,"\\\\").replace(/\|/g,"\\|").replace(/\r\n|\r|\n/g,"\\n");process.stdout.write("| "+keys.join(" | ")+" |\n|"+keys.map(()=>"---").join("|")+"|\n");for(const s of o.subtasks)process.stdout.write("| "+keys.map((k)=>cell(s[k])).join(" | ")+" |\n");process.stdout.write("\nplan_hash: "+o.plan_hash+"\napproval before: "+o.approval.status+(o.awaiting_owner_gate?" (awaiting_owner_gate="+o.awaiting_owner_gate+")":"")+"\n")})' || exit 1
PLAN_HASH="$(printf '%s\n' "$SHOWN" | node -e 'let d="";process.stdin.setEncoding("utf8").on("data",c=>d+=c).on("end",()=>process.stdout.write(JSON.parse(d).plan_hash))')" || exit 1
# ADR-0068 Decision 8, item 2 — the in-progress children the approval rebinds,
# tells, or cannot rebind, each with its state and next step; the digest it
# approves is the one of this view.
printf '%s\n' "$SHOWN" | node -e 'let d="";process.stdin.setEncoding("utf8").on("data",c=>d+=c).on("end",()=>{const o=JSON.parse(d);const v=o.rebind_view;const cell=(t)=>String(t??"").replace(/\\/g,"\\\\").replace(/\|/g,"\\|").replace(/\r\n?|\n/g,"\\n");const kinds={rebind:(r)=>"rebound on "+r.changed.join(", "),"not-rebindable":(r)=>"not rebindable ("+r.not_rebindable.join(", ")+" changed): stays refused dispatch-changed",matches:()=>"matches its dispatch",told:(r)=>"not in progress ("+r.status+"): rebound by nothing; its active child is told",none:()=>"no child: nothing rebound",ambiguous:(r)=>"not rebound: "+r.detail,"owner-missing":(r)=>"not rebound: "+r.detail,elsewhere:(r)=>"not rebound: "+r.detail,unreadable:(r)=>"not rebound: "+r.detail};if(v.rows.length===0&&v.carried.length===0){process.stdout.write("\nin-progress children: nothing to rebind or tell\n");}else{process.stdout.write("\n| subtask | child | state | next step | rebinding | note to the child |\n|---|---|---|---|---|---|\n");for(const r of v.rows){const what=kinds[r.kind](r)+(r.not_compared.length?"; not compared on "+r.not_compared.join(", "):"")+(r.refused!==undefined?"; refused at every write that binds it: "+r.refused:"");process.stdout.write("| "+[r.subtask,r.child??"",r.child_state??"",r.next_step??"",what,r.delivery?(r.delivery.restate?"told its words in full":"told the change of "+r.delivery.fields.join(", ")):""].map(cell).join(" | ")+" |\n");}for(const e of v.carried)process.stdout.write("| "+cell(e.subtask)+" | "+cell(e.child)+" | completed |  | kept as recorded |  |\n");}if((v.unknown??[]).length)process.stdout.write("what the child was last told is not known (told its words in full once rebindable): "+v.unknown.map(cell).join(", ")+"\n");process.stdout.write("rebind_digest: "+o.rebind_digest+"\n")})' || exit 1
REBIND_DIGEST="$(printf '%s\n' "$SHOWN" | node -e 'let d="";process.stdin.setEncoding("utf8").on("data",c=>d+=c).on("end",()=>process.stdout.write(JSON.parse(d).rebind_digest))')" || exit 1

node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" plan-approve \
  --workflow-path "$MACRO_PATH" --host claude \
  --expect-hash "$PLAN_HASH" --expect-rebind "$REBIND_DIGEST" || exit 1
echo "workflow: $MACRO_PATH"
# ADR-0067 Decision 8, item 2 — the lane advice, display only: one line, or
# nothing when two lanes would not shorten the plan.
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" lane-advice \
  --workflow-path "$MACRO_PATH" --repo-root "$REPO_ROOT" --format line
```

`plan-approve` prints `{workflowPath, plan_hash, approved_at}`, with
`noop: true` when this hash was already approved and nothing is left to
record or tell (nothing is written), `rebindings` when it rebound children,
and `deliveries` when it told them. A child it could not tell yet is named on
stderr (`⚠ … is not told yet`): its work is not accepted under the new words
until it is. A run of the macro tells it before the child's next step, or the
owner tells it now with
`node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" rebind-deliver --workflow-path "$MACRO_PATH" --host claude`,
or approves again. Until a note has told the child, every write that binds it
(the re-attach, the terminal writeback and `/orchestrator:done`'s completion)
refuses it, whatever its dispatch, as it refuses a child last told other words
for its subtask (ADR-0068 Decision 8, item 4), and a run does not step it:
the run's boundary asks the same check of the child it would step (the
recorded owner, or, with none, the one it selected). An approval tells only
the child it would rebind: while no owner is recorded and several workflows
claim the subtask, record the child its owner first (`subtask-update
--expect-dispatch`, which `/orchestrator:done` prints). An archived child, which no
note reaches, is completed by `/orchestrator:done --waive-dispatch` with a
reason, which the macro records; or the plan is revised back to the words it
was last told. The table shows that refusal before the approval: an archived
child's row ends `refused at every write that binds it: <why>`, even when it
matches its dispatch, and the macro's audit records it refused, never
rebound. On a refusal it exits 1 with the reason on stderr; surface
it verbatim:

- **the plan changed since it was shown** — another session rewrote the plan
  between the two calls. Run `/orchestrator:approve` again and review the new
  table.
- **the in-progress children changed since they were shown** — a child's
  state, recorded dispatch or next step moved between the display and the
  approval (ADR-0068 Decision 8, item 2). Run `/orchestrator:approve` again.
- **refused, nothing written: another autopilot run holds …** or **an
  interactive session holds …** — every approval joins the macro's run lock
  (ADR-0068 Decision 8, item 3), so it never passes between two looks of a
  live run, and no run or dispatch starts while it holds it. Stop the run, or
  wait for it to drain (a `plan-set` already made it halt `plan-unapproved`),
  then approve again. An approval killed while it held the lock leaves its
  entry: the refusal names it with the `state.mjs admission release …`
  command that removes it, once that process is gone. The release refuses
  while a note's writer the approval started is still running, since it may
  still append its note to the child: wait for it to end.
- **the approval would rebind or tell `<subtask>`, which is held or has a
  release awaiting its comparison** — wait for the hold to end, then approve
  again.
- **the record of this approval's rebindings would take … over the cap** —
  the in-progress instruction text it tells is too long; shorten it.
- **the Plan-verify ensemble reported a conflict** (`awaiting_owner_gate=plan-conflict`)
  — the owner revises the plan (`/orchestrator:plan`), or decides the conflict
  and clears it first:
  `node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" awaiting-owner-clear --workflow-path "$MACRO_PATH" --host claude --gate plan-conflict`,
  then approves again. Clearing returns the plan to `plan-approval` and
  records the resolution in the macro.
- **no subtasks to approve** / **this macro is terminal** — there is no plan
  to approve; plan the work with `/orchestrator:plan`.
- **refused under autopilot** — only the owner approves.

Two limits of the rebinding, stated as they are (ADR-0068 Decision 8, item 7):

- **Operations.** Until the persona's operations are visible to the
  orchestrator (ADR-0068 Decision 2, item 9), the approval cannot see one open
  in a person's session in that subtask's lane; close your own sessions there
  before approving.
- **An older approver.** An orchestrator older than this release joins no
  lock, so on a host that has not installed it an approval can still pass
  between two looks of a live run. It also keeps the `plan_approval_id` it
  does not know: its approval of a different plan, or of the same plan at
  another second, rebinds nothing (the record names its own approval), but
  its approval of the identical plan within the same second cannot be told
  from this one's. Approve from hosts that run this release.

---

## Completion

- `✓ Plan approved: <n> subtasks, hash <first 12 hex>.` + the workflow path.
- `✓ Plan already approved at <approved_at> (hash <first 12 hex>); nothing written.`
- `✗ Approval refused: <reason>.` + the recovery above.

Then emit an **Active Next-Action Proposal** instead of a fixed next command, per
`core/skills/_shared/references/session-handoff.md § Active Next-Action Proposal`
(canonical: `entry-routing-contract.md § Active Next-Action Proposal` in the
engineer plugin) — the canonical seven-field template (runtime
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

For an approved plan the typical `selected_next` is `/orchestrator:next`, which
dispatches the first ready subtask; for a refusal it is the recovery above.
Derive it from the macro state (`state.mjs next-ready` reports readiness and
approval together), not from a fixed table.

After the seven fields of an approved plan's proposal (the `session` field's
`new session:` line last), repeat the `- lane_advice:`
line the block printed, when it printed one (ADR-0067 Decision 8, item 2): the
subtasks that could run side by side, and the
`/orchestrator:autopilot start --execute --macro <id> --lanes 2` that would run
them so, or that the state-root cutover comes first. It is beside the
selection, never in place of it, and nothing stores it.
