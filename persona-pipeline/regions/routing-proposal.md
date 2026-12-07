## Active Next-Action Proposal (standalone verb completion)

This contract applies not only to `{{persona}}:start` lifecycle entry but
to **every standalone verb completion** (`/{{persona}}:<verb>` or
`${{persona}}:<verb>` invoked without the lifecycle macro). A verb MUST NOT
end with a fixed lifecycle-table literal (e.g. always "next:
`/{{persona}}:decide`"). It MUST instead emit an evidence-based proposal
derived from the verb's actual result and the current workflow state:

{{#capability commit_surface}}
- **selected_next**: the recommended next step — a verb, `commit`,
  `owner decision`, or `done` (the deliverable is complete and produced
  nothing to commit, e.g. an investigation or decision whose output is the
  phase note itself). Chosen from the verb's result, not from a fixed
  table.
{{/capability}}
{{^capability commit_surface}}
- **selected_next**: the recommended next step — a verb, `commit`,
  `owner decision`, or `done`, chosen from the verb's result, not from a
  fixed table. A {{persona}} workflow has no commit command: `commit` means
  the owner saves, commits or publishes the {{deliverable_noun}}, and `done`
  that nothing is left to publish (an investigation or decision whose output
  is the phase note itself). Either way the verb command's terminal write,
  `finish-verb`, records that next step and marks the workflow
  `summary-complete`, and it stays active-terminal until its archive gates
  pass (the footer reports it as `publish-needed` while only the
  HEAD-movement gate is unmet). An `owner decision` that sets an owner gate
  leaves the workflow open until the owner resolves the gate. A verb whose
  terminal write waits for a converged re-critique stays non-terminal until it
  converges, and a skill invoked on its own, outside a workflow command, writes
  no workflow state.
{{/capability}}
- **rejected_alternatives**: 1-2 plausible next steps that were
  considered, each with a one-line why-not.
- **rationale**: why `selected_next` is best, grounded in the verb's
  declared quality gate (the Standards and Root-Cause Gate below names it
  per verb).
- **evidence_pointers**: workflow phase notes, files, or artifact
  pointers that support the recommendation (pointers only — never raw
  peer output or full comparison dumps).
- **confidence**: HIGH / MEDIUM / LOW, based on available evidence.
{{#capability commit_surface}}
- **next_command**: the exact next step, matching `selected_next` — for
  a verb, the `/{{persona}}:<verb> …` (Claude) or `${{persona}}:<verb>` (Codex)
  mention; for `commit`, `/{{persona}}:commit` / `${{persona}}:commit` (a
  `/{{persona}}:start` lifecycle commits at its Phase 7 instead); for `done`,
  the same command, which closes the workflow without a commit when there is
  nothing to commit; for `owner decision`, surfacing the decision to the
  owner rather than a command to run.
{{/capability}}
{{^capability commit_surface}}
- **next_command**: the exact next step, matching `selected_next` — for
  a verb, the `/{{persona}}:<verb> …` (Claude) or `${{persona}}:<verb>` (Codex)
  mention; for `commit`, the owner's save and commit, which nothing here
  runs; for `done`, none; for `owner decision`, surfacing the decision to
  the owner rather than a command to run. There is no `/{{persona}}:commit`.
{{/capability}}
- **session**: where the proposed step should run, `same` (this
  session), `new` (a new session) or `either`, with a one-line reason, and
  on its second line the command a new session types to take the step, or
  `none: <why>`; § Session advice below fills it.

**A conflict verdict (ADR-0067 Decision 8, amending ADR-0029 §3).** When
the synthesis verdict of `/{{persona}}:decide`, `/{{persona}}:critique` or
`/{{persona}}:investigate` is `conflict`, `selected_next` is the owner's
decision after a bounded consensus round, `next_command` is
`/runtime:consensus plan --task-file <the verb's contested-items file>
--peers claude,codex --max-rounds 2`, and "the owner decides now" is among
the `rejected_alternatives`, with the reason for this case. The projection
stays `owner-decision`, with decide's `decide-conflict` gate or the
`peer-conflict` gate of critique and investigate (§ Owner gates). compose,
frame and refine never propose it, and neither does any other verdict.
Nothing runs the round: the owner does, then decides with its result as
evidence.

The default verb sequence (Routing Recommendation table above) remains
the **fallback** when evidence is genuinely neutral — but a fixed
literal is no longer the default output. When a verb surfaces 2+ viable
next branches, surface the compact multi-axis lens per the decision
sizing below (sized to the decision's weight, not the full matrix for a
trivial reversible step).

Anti-pattern (explicitly forbidden): **static lifecycle table** —
ending a verb with a hardcoded "next: X" instead of reasoning about the
best next action given the current result and state.

The durable next-action write SHOULD carry the compact form
(selected_next + one-line rationale + next_command), as a file
(`state.mjs --next-action-file`, written with the file-writing tool,
never spliced into the command: ADR-0059, amendment of 2026-10-10); the
fuller proposal (alternatives + evidence + confidence) belongs in the
completion output and the phase note.

### Session advice (ADR-0074 Decision 6)

Every proposal carries the `session` field: a verb's end, a stop that
prints no footer (an owner gate, a pause of a `/{{persona}}:start`
lifecycle), the close, and `/{{persona}}:start`'s entry.
{{#capability commit_surface}}
Phase 7's confirmation and its close are such stops too.
{{/capability}}
One function decides it,
`scripts/lib/session-advice.mjs`, whose header states its rules in order,
first match wins; a proposal never decides it by hand. In short: a step whose
resolution needs this conversation (an owner gate, a question the owner is
answering now) or that waits on a background task this session launched
stays in the `same` session; a clean seam (the workflow is ready to
archive, or the next step is a new deliverable) is `new`; anything else is
`either`, since every input the next step reads is in files. The function's
other two inputs do not exist here yet: no context sensor supplies a
reading, so the advice never cites the context, and no continuation runs
(`interactive_continue` is off), so it never says "continuing
automatically".

The input is a JSON object, `advice.json`, with these keys:

- `command`: the step's command, with what it needs (its profile, the
  workflow or subtask): the verb;
{{#capability commit_surface}}
  `/{{persona}}:commit` for a commit or for `done` (it closes the workflow
  without a commit when there is nothing to commit);
{{/capability}}
{{^capability commit_surface}}
  for a `commit` next step, which leaves the owner's save and commit,
  `/{{persona}}:resume`, which re-enters the closed workflow with that next
  action; for `done`, `/{{persona}}:resume archive`, which archives the
  closed workflow at once (`/{{persona}}:start` refuses while it waits for
  its archive);
{{/capability}}
  for an owner decision, the command that resolves it: the verb whose step
  clears the gate when § Owner gates names one in its resolved-by column, otherwise `/{{persona}}:resume`, which re-enters the workflow with
  its next action naming the decision; once the deliverable is archived,
  `/{{persona}}:start` for the next one, with `cleanSeam`. Never `none`,
  which the function would print as a command. Either host's spelling is
  respelled for the host.
- `resumes`: the workflow id the command resumes, when there is one. It is
  a label: `/{{persona}}:resume` finds the workflow by the branch of the
  checkout the new-session line names, so that checkout matters.
- `needsConversation`: what the resolution needs from this conversation,
  on one line, for an owner gate or a question; left out otherwise.
- `backgroundTask`: a task this session launched and the step waits on (a
  peer run it dispatched and has not collected); a `pending_ensemble`
  record alone is not one. The new-session line then reads `none: …`.
- `cleanSeam`: `ready-to-archive` or `new-deliverable`, when one holds.
- `checkout`: only when the step runs in another checkout than this one.

A context reading and `chainContinues` are refused in the file. The command
and the reasons are text, so they reach `state.mjs` as a file written with
the file-writing tool, never on the command line (ADR-0059, amendment of
2026-10-10), into a private text directory this block makes and marks
(ADR-0059 Decision 9); note the path it prints. Fill `<plugin-root>` with
this plugin's installed root, the path you read this reference from, cut
before its `/core/skills/` directory:

```bash
# A private text directory, marked so that the step that reads it
# last releases it (ADR-0059 Decisions 9 and 10).
MAKE_KIND='text'
MAKE_PARENT=''
{{> tmpdir-make-skill}}
printf '%s\n' "$MADE_DIR"
```

Write `advice.json` there, then run this block with `--host` set to the
host you run on (`claude` or `codex`). It prints the field's two lines,
whose text the proposal carries, aligned as its template, and releases the directory. A refused
input stops it with the directory kept: fix `advice.json` and run it again.
Run only this block again, never a block before it whose write succeeded. A
`state.mjs` older than the subcommand says so, and the proposal fills the
field by the rules above.

```bash
TEXT_DIR='<the directory holding advice.json>'
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is empty or not filled in; nothing was computed." >&2; exit 1 ;;
esac
# grep exits 0 on a match, 1 on none, and 2 when it cannot read the file.
grep -q -e "'session-advice'" "<plugin-root>/scripts/state.mjs" 2>/dev/null && SCAN_RC=0 || SCAN_RC=$?
if [ "$SCAN_RC" -eq 0 ]; then
  node "<plugin-root>/scripts/state.mjs" session-advice --host '<claude|codex>' --input-file "$TEXT_DIR/advice.json" || exit $?
elif [ "$SCAN_RC" -eq 1 ]; then
  echo "session-advice: this state.mjs has no session-advice; fill the field by the rules in § Session advice" >&2
else
  echo "✗ Cannot read <plugin-root>/scripts/state.mjs; no advice was computed, and the directory is kept." >&2
  exit 1
fi
# ADR-0059 Decision 10, item 1 — the advice is printed: no block, rerun or
# continuation reads advice.json again.
RELEASE_PATH="$TEXT_DIR"
{{> tmpdir-release-skill}}
```

The verb's last write records, for a `commit` next step, the session any
session would get (`next_step_session`, `either` only; § The workflow's
recorded session), and the footer renders it; the advice printed here is
computed in this session, may also say `same` or `new`, and governs where
the two differ (ADR-0074 Decision 6, item 5). For the same reason a phase
note records no advice: its `session` line says the field is live and
printed at completion, and the completion output prints the computed lines
in its place.

**Closed-enum projection: `next_step` (ADR-0063 D6, amending ADR-0029
§3; every persona since ADR-0066 Stage 2).** A verb command's last write,
`state.mjs finish-verb`, also records `selected_next` and `confidence` as
three flat keys. `next_action` stays the free-text form for humans; a machine
consumer reads the closed-enum keys and never parses `next_action`.

| `selected_next` | `next_step_kind` | `next_step_verb` |
|---|---|---|
| a verb | `verb` | that verb |
| `commit` | `commit` | absent |
| `owner decision` | `owner-decision` | absent |
| `done` | `done` | absent |

`next_step_confidence` is the proposal's confidence. A verb's Phase 0 clears
the three keys when it resumes a workflow (`append --clear-next-step true`),
so a verb that stops before its last write leaves no next step behind.
