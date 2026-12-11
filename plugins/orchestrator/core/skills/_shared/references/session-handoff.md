# Macro Completion Handoff Wiring (orchestrator, ADR-0029 + ADR-0031)

This is the orchestrator-side wiring for the two contracts a macro surface
consults **at completion**: the **Active Next-Action Proposal** (ADR-0029 — what
to do next) and the **session-level continue-vs-fresh preflight** (ADR-0031 —
whether to continue this session or hand off to a fresh one). Both **canonical
contracts** live in the engineer plugin's `entry-routing-contract.md` (the single
source; ADR-0010 §5 forbids a cross-plugin import, so this file points to those
sections **by name** rather than restating their schema, which would drift). This
file holds only the orchestrator-local wiring — how an orchestrator **macro**
surface adapts the proposal shape, and how it computes its own bounded projection
and passes it **into** the runtime seam — preserving the ADR-0010 L2 → L1
direction (the runtime layer never reads orchestrator state; projection /
inversion-of-control model).

## Active Next-Action Proposal (macro completion surfaces, ADR-0029)

Its **canonical contract** is `entry-routing-contract.md § Active Next-Action
Proposal (standalone verb completion)` in the engineer plugin (the single
source, cited by name per ADR-0010 §5). A **forward-decision** macro surface —
one whose completion leaves a genuine "what next?" choice: `/orchestrator:plan`,
`/orchestrator:approve`, `/orchestrator:next`, `/orchestrator:done`, and the `/orchestrator:audit` alias
(which reuses the `plan.md` runbook) — MUST NOT end with a **fixed lifecycle
literal** (e.g. always "recommend `/orchestrator:next`"). It emits an
**evidence-based proposal** derived from the macro's actual state — which
subtasks are ready, blocked, or terminal — with the seven contract fields:

- **selected_next**: the recommended next step, chosen from the macro state — a
  macro command (`/orchestrator:next` when a subtask is ready;
  `/orchestrator:finalize` / `/orchestrator:abort` when work is intentionally
  closed), `commit`, or `owner decision`. Not a fixed table entry.
- **rejected_alternatives**: 1-2 plausible next steps, each with a one-line why-not.
- **rationale**: why `selected_next` is best, grounded in the decisive quality
  axes (본질 essence / 근본 foundation) and the Standards/Root-Cause gate.
- **evidence_pointers**: the macro subtask table, phase notes, or artifact
  pointers that support the recommendation (pointers only — never raw peer output).
- **confidence**: HIGH / MEDIUM / LOW, based on available evidence.
- **next_command**: the exact next step matching `selected_next` — the
  `/orchestrator:<verb> …` (Claude) or `$orchestrator:<verb>` (Codex) mention for
  a macro command; the concrete action for `commit` / `owner decision`.
- **session**: where the proposed step should run, `same`, `new` or `either`,
  with a one-line reason, and on its second line the command a new session
  types to take the step, or `none: <why>`; § Session advice below fills it.

The default macro sequence (a ready subtask → `/orchestrator:next`; all subtasks
terminal → `/orchestrator:finalize` or the Stop-hook auto-archive) remains the
**fallback** when evidence is genuinely neutral — but a fixed literal is no longer
the default output. Where a forward-decision surface writes a durable next-action,
record the compact form (selected_next + one-line rationale + next_command); the
fuller proposal (alternatives + evidence + confidence) belongs in the completion
output and the phase note. A next action the agent words is text: it reaches
`state.mjs` as a file written with the file tool and passed to
`--next-action-file`, never spliced into `--next-action` (ADR-0059, amendment
of 2026-10-10). The inline `--next-action` takes a fixed literal only.

**Forward-decision vs terminal-close.** Only forward-decision surfaces carry the
seven-field prose proposal, because only they leave a genuine forward branch to
reason about. The **terminal-close** surfaces — `/orchestrator:finalize` and
`/orchestrator:abort` — close the macro; they carry **no fixed literal** either,
but they do **not** hand-author the seven-field proposal (a close has no
rejected-alternatives / confidence branch to populate). Their state-derived next
action is surfaced by the **ADR-0039 code-emitted runtime footer** instead — a
proportionality boundary, not a claim that the footer reproduces the seven fields
(forcing the full proposal onto a terminal close would be the same
over-application ADR-0029 warns against for a trivial reversible step).
`/orchestrator:done` is a **hybrid**: when subtasks remain it is forward-decision
(emit the seven-field proposal); when its completion auto-terminalizes the macro's
final subtask it is a terminal close (the footer fires, no hand-authored proposal).

**Meta / guard exception.** A **guard path** — one that exits early because there
is nothing to act on, not a verb completion with a result — is **not** bound by
the seven-field proposal (mirroring the engineer meta skills, which ADR-0029 §1
likewise does not bind). A guard surfaces a **compact pointer to the single
honest recovery for its state**, which legitimately names a command: this is not
the W1 "fixed lifecycle table masking an evidence-based decision", because the
guard state has exactly one honest recovery (there is no branch to reason over).
The guard paths are:

- `/orchestrator:checkpoint` / `/orchestrator:resume` *no-active-workflow* → plan
  a macro **or** start a single-deliverable engineer workflow (`engineer:start`).
- `/orchestrator:next` dispatch guards → `empty_plan` points to
  `/orchestrator:plan`; `all_terminal` points to the terminal close
  (`/orchestrator:finalize` or the auto-archive Stop hook); `in_progress_or_blocked`
  points to `/orchestrator:done` for an in-flight subtask once its pull request
  has merged (ADR-0062).
- `/orchestrator:done` *no-child* → re-dispatch via `/orchestrator:next` (manual
  completion without a child is unsupported — `subtask-update` requires the
  `engineer_workflow_id`).

None carry the full seven-field proposal.

### Session advice (ADR-0074 Decision 6)

Every forward-decision proposal above carries the `session` field
(`/orchestrator:plan`, `/orchestrator:approve`, `/orchestrator:next`,
`/orchestrator:done` with subtasks left), and so does a stop that prints no
footer (`plan-approval`, `plan-conflict`). One check fills it with the
`next_command` field beside it, the macro's continue check (`state.mjs
continue-check`, ADR-0074 Decision 5), so that the decision, the command and
the advice come from one read of the macro and name one command: a proposal
never decides either by hand. The check names the command the macro's state
calls for (first match wins): `/orchestrator:resume archive <id>` once every
subtask is terminal and the terminal marker is set, while the Stop hook's other
gates pass (the terminal phase, no active engineer child; otherwise
`/orchestrator:resume`); the consensus round's command for a current
`plan-conflict`, an empty plan's too; for a plan with no subtasks,
`/orchestrator:resume` while another `plan-conflict` waits on the owner,
otherwise `/orchestrator:finalize` once `plan-set` wrote it (a "no work
needed" plan) and `/orchestrator:plan` before;
an owner gate's resolution (`/orchestrator:approve` while `plan-approval` is
set, otherwise `/orchestrator:resume`);
`/orchestrator:finalize` once every subtask is terminal; `/orchestrator:done <subtask>` for the subtask the command just acted on
while it is in progress; `/orchestrator:next` when a subtask is ready; the
done of another subtask in progress; and `/orchestrator:resume` when nothing
can move (or when a subtask's id would not parse back to it as that command's). It then renders the advice with `scripts/lib/session-advice.mjs` (a
copy of the persona pipeline's, so a macro and a persona give the same advice),
whose header states its rules in order, first match wins. In short: a step
whose resolution needs this conversation (an owner gate, a question the owner
is answering now) or that waits on a background task this session launched (an
engineer dispatch it is driving, a peer run it has not collected) stays in the
`same` session; a context reading at or over its threshold, measured on Claude
by the runtime's sensor, is `new`; a clean seam (the macro is ready to
archive, or the next step is a new deliverable: the next subtask once the plan
is approved or one has landed) is `new`; anything else is `either`, since
every input the next step reads is in files. The orchestrator's chain never
continues: every answer is a stop, whose reason the check prints.

The check takes, as files in a private text directory, the macro file and the
subtask, and what only this session knows:

- `workflow-path.txt`: the macro file's absolute path, as the command
  resolved it.
- `subtask.txt`: the subtask the command acted on, required for `next`
  and `done`; left out for `plan` and `approve`.
- `advice.json`, left out when none applies: an object with
  - `backgroundTask`: a task this session launched and the step waits on;
    a `pending_ensemble` record alone is not one. The new-session line then
    reads `none: …`.
  - `needsConversation`: what the resolution needs from this conversation,
    on one line, for a question the owner is answering now (an owner gate is
    the check's own).
  - `checkout`: only when the step runs in another checkout than this one (a
    subtask dispatched into its own worktree).

The command, what it resumes, a clean seam, a context reading and
`chainContinues` are the check's, and refused in `advice.json`. The files
are text, so they reach `state.mjs` written with the file-writing tool, never
on the command line (ADR-0059, amendment of 2026-10-10), into a private text
directory. Step 1, this block, makes and marks it (ADR-0059 Decision 9); note
the path it prints. Fill `<plugin-root>` with this plugin's installed root,
the path you read this reference from, cut before its `/core/skills/`
directory:

```bash
# A private text directory, marked so that the step that reads it
# last releases it (ADR-0059 Decisions 9 and 10).
MAKE_KIND='text'
MAKE_PARENT=''
# ADR-0059 Decision 9: make and mark the directory MAKE_KIND names (text or
# op; MAKE_PARENT, when set, for an op nested in it); its path is MADE_DIR.
# The fallbacks of Decision 10, item 4 make it the old way: an older
# state.mjs, lacking tmpdir-make, and a platform where the make is unsupported
# with mktemp -d, a nested op in a parent made the old way with mkdir. A fallback's path is
# checked for what a single-quoted shell literal cannot carry, as the make
# checks its own. Each status is read in a condition, so errexit changes
# nothing here.
MADE_DIR=''
if grep -q -e "'tmpdir-make'" "<plugin-root>/scripts/state.mjs" 2>/dev/null; then
  if [ -n "${MAKE_PARENT:-}" ]; then
    MADE_DIR="$(node "<plugin-root>/scripts/state.mjs" tmpdir-make --kind op --parent "$MAKE_PARENT")" && MAKE_RC=0 || MAKE_RC=$?
  else
    MADE_DIR="$(node "<plugin-root>/scripts/state.mjs" tmpdir-make --kind "$MAKE_KIND")" && MAKE_RC=0 || MAKE_RC=$?
  fi
elif [ -r "<plugin-root>/scripts/state.mjs" ]; then
  MAKE_RC=old
else
  echo "✗ Cannot read <plugin-root>/scripts/state.mjs; no directory was made." >&2
  exit 1
fi
case "$MAKE_RC" in
  0) ;;
  3|4|old)
    if [ -n "${MAKE_PARENT:-}" ]; then
      MADE_DIR="$MAKE_PARENT/op"
      mkdir -m 700 "$MADE_DIR" || { echo "✗ $MADE_DIR already holds an operation directory, or cannot be made: run from a fresh directory. No directory was made." >&2; exit 1; }
    else
      MADE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/agentic-$MAKE_KIND.XXXXXX")" || exit 1
      [ "$MAKE_RC" != 3 ] || echo "agentic-dir make: unsupported on this platform; $MADE_DIR was made with mktemp -d and will not be released" >&2
    fi
    node -e 'process.exit(/[\x00-\x1f\x7f\x27]/.test(process.argv[1])?1:0)' "$MADE_DIR" \
      || { echo "✗ The directory made holds a quote or a control character, which a single-quoted shell literal cannot carry; set TMPDIR to a path without one." >&2; exit 1; }
    ;;
  5) echo "✗ TMPDIR (${TMPDIR:-/tmp}) holds a quote or a control character, which a single-quoted shell literal cannot carry; set TMPDIR to a path without one. No directory was made." >&2; exit 1 ;;
  *) exit 1 ;;
esac
[ -n "$MADE_DIR" ] || { echo "✗ The make printed no directory; nothing can be written." >&2; exit 1; }
printf '%s\n' "$MADE_DIR"
```

Step 2: with your file-writing tool, write `workflow-path.txt` (and
`subtask.txt` and `advice.json` when they apply) in the directory from step
1, after the command's last write to the macro, then run this block with
`--host` set to the host you run on (`claude` or `codex`) and `BOUNDARY`
(its `--boundary`) set to the command's boundary: `macro-plan`, `macro-approve`, `macro-next`
or `macro-done`. It prints the proposal's `next_command` and `session`
fields, aligned as its template, and the stop's line (`stop: <reason>`, the
owner gate beside it, and why), and releases the directory. Copy the two
fields into the proposal as printed (an `archive blocked:` line, when present,
names the Stop hook's gate that keeps the macro open): `selected_next` and the other fields
follow the command it names. A refused input (a file missing, `subtask.txt`
left out for `next` or `done`, an `advice.json` the check refuses, a host or
boundary left unfilled) stops it with the directory kept: fix it and run the
block again. A subtask the macro does not hold is no refusal: the answer reads
the macro as unreadable, proposes `/orchestrator:resume` and prints an
`unreadable:` line, so check that line before copying the fields. Under an
autopilot run (`AGENTIC_AUTOPILOT` set) the check reads no macro and answers
`autopilot`: the driver decides the next step, and the fields it prints are
not a proposal. Run only this block again, never a block before it whose
write succeeded. The block tells a `state.mjs` older than the check's
`--advice-file` apart itself and falls back to `session-advice`, which
prints the `session` field only and refuses an `advice.json` in the form
above, with the directory kept: on such an install, fill `next_command` by
the first-match list above, write `advice.json` in the older form, the
hints above plus `command` (that `next_command`), `resumes` (the macro or
subtask id) and `cleanSeam` when one holds, and run the block again; the
proposal then carries no stop line.

```bash
TEXT_DIR='<directory from step 1>'
case "$TEXT_DIR" in
  ''|'<'*) echo "✗ TEXT_DIR is empty or not filled in; nothing was computed." >&2; exit 1 ;;
esac
# grep exits 0 on a match, 1 on none, and 2 when it cannot read the file.
grep -q -e "'--advice-file'" "<plugin-root>/scripts/state.mjs" 2>/dev/null && SCAN_RC=0 || SCAN_RC=$?
if [ "$SCAN_RC" -eq 0 ]; then
  [ -f "$TEXT_DIR/workflow-path.txt" ] || { echo "✗ $TEXT_DIR/workflow-path.txt is missing: write the macro file's path there. The directory is kept." >&2; exit 1; }
  MACRO_PATH="$(cat "$TEXT_DIR/workflow-path.txt")" || exit 1
  REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
  set -- --workflow-path "$MACRO_PATH" --repo-root "$REPO_ROOT"
  BOUNDARY='<macro-plan|macro-approve|macro-next|macro-done>'
  # next and done act on a subtask: the check reads it, never a guess.
  case "$BOUNDARY" in
    macro-next|macro-done) [ -f "$TEXT_DIR/subtask.txt" ] || { echo "✗ $TEXT_DIR/subtask.txt is missing: write the subtask the command acted on there. The directory is kept." >&2; exit 1; } ;;
  esac
  if [ -f "$TEXT_DIR/subtask.txt" ]; then
    SUBTASK_ID="$(cat "$TEXT_DIR/subtask.txt")" || exit 1
    set -- "$@" --subtask-id "$SUBTASK_ID"
  fi
  if [ -f "$TEXT_DIR/advice.json" ]; then set -- "$@" --advice-file "$TEXT_DIR/advice.json"; fi
  # Exit 2 is the answer, a stop; 1 an error, with the directory kept.
  set -- --host '<claude|codex>' --boundary "$BOUNDARY" --format text "$@"
  if node "<plugin-root>/scripts/state.mjs" continue-check "$@"; then CHECK_RC=0; else CHECK_RC=$?; fi
  [ "$CHECK_RC" -eq 0 ] || [ "$CHECK_RC" -eq 2 ] || exit "$CHECK_RC"
elif [ "$SCAN_RC" -eq 1 ]; then
  if grep -q -e "'session-advice'" "<plugin-root>/scripts/state.mjs" 2>/dev/null; then
    node "<plugin-root>/scripts/state.mjs" session-advice --host '<claude|codex>' --input-file "$TEXT_DIR/advice.json" || exit $?
  else
    echo "session-advice: this state.mjs has no session-advice; fill the field by the rules in § Session advice of session-handoff.md" >&2
  fi
else
  echo "✗ Cannot read <plugin-root>/scripts/state.mjs; no advice was computed, and the directory is kept." >&2
  exit 1
fi
# ADR-0059 Decision 10, item 1 — the answer is printed: no block, rerun or
# continuation reads these files again.
RELEASE_PATH="$TEXT_DIR"
# ADR-0059 Decision 10, item 4: release RELEASE_PATH (nothing when it is
# empty), cleanup only. On standard error the CLI's own line, or one of these
# when its result cannot be read; the block's standard output and exit status
# stay what its own work set, errexit or not.
if [ -n "${RELEASE_PATH:-}" ]; then
  if grep -q -e "'tmpdir-release'" "<plugin-root>/scripts/state.mjs" 2>/dev/null; then
    RELEASE_REPORT="$(node "<plugin-root>/scripts/state.mjs" tmpdir-release --path "$RELEASE_PATH")" || :
    node -e 'let r=null;try{r=JSON.parse(process.argv[1])}catch{}process.exit(r!==null&&typeof r==="object"&&typeof r.outcome==="string"?0:1)' "$RELEASE_REPORT" 2>/dev/null \
      || echo "agentic-dir release: the result is unknown; the directory may remain at $RELEASE_PATH or at its .removing- path" >&2
  elif [ -r "<plugin-root>/scripts/state.mjs" ]; then
    echo "agentic-dir release: no tmpdir-release in this state.mjs; the directory is kept at $RELEASE_PATH" >&2
  else
    echo "agentic-dir release: the result is unknown (cannot read <plugin-root>/scripts/state.mjs); the directory may remain at $RELEASE_PATH" >&2
  fi
fi
```

The macro's projection records no session of its own: the advice printed here
is the one that counts, and the runtime footer, which renders before it,
shows `recommended_session` as before (ADR-0074 Decision 6, item 5).


## Archive timing — Claude same-turn Stop vs Codex

`state.mjs set-terminal --terminal-marker true` is **not** a deferred marker on
Claude. The Stop hook fires at **every turn end**, so the macro archive gates —
terminal marker, macro terminal phase, every subtask terminal, no active engineer
child — are evaluated at the end of **that same turn**, not when the session
closes. If they all pass the macro workflow file is archived then; if any fails it
stays marked and a later Stop re-evaluates it. Same-turn *evaluation* is the
guarantee; same-turn *archival* is not, and the move itself is best-effort and
non-fatal.

The macro has no parent of its own. Note that `/orchestrator:done` can trip the
auto-terminal pass while the engineer child it recorded is still active — the
marker lands, the no-active-children gate fails, and the archive waits for a
later Stop once that child closes.

Consequences for a runbook author:

- **Decide before writing the marker.** If the workflow must stay open past this
  turn, do not set `--terminal-marker true` yet.
- **The unset window closes at that Stop, and it is a partial rollback.**
  `set-terminal --terminal-marker false` is accepted by both CLIs (covered by
  `tests/orchestrator/test-handoff-sidecar.mjs`), but it is not a bare flag —
  `--workflow-path`, `--host` and `--terminal-phase` are all still required, it
  rewrites `current_phase` to whatever phase you pass rather than restoring the
  previous one, it leaves `next_action` untouched unless you pass a new one, and
  it does not retract a handoff projection or footer the `true` write already
  emitted. Once the file has moved, recovery is a fresh `/orchestrator:plan` — an archived macro is outside `find-active`.
- **Codex defers rather than skips.** Its Stop hook is declared in
  `adapters/codex/hooks/hooks.json`, but it runs only once the operator has
  reviewed and trusted the plugin hooks (`/hooks`). Until then no evaluation
  happens at all, so the unset window stays open across turns and the archive
  lands on the first trusted Stop (or a manual run of the adapter hook).

## Session-Level Continue-vs-Fresh Preflight (ADR-0031)

The Active Next-Action Proposal above answers *"what is the next macro step?"*.
This section adds its **session-level** counterpart: *"should that step continue
in the current session, or hand off to a fresh one?"* Its **canonical contract**
— the firing rules, the three inputs, the bounded projection schema, and the
continue-vs-fresh decision policy — is the `entry-routing-contract.md
§ Session-Level Continue-vs-Fresh Preflight (ADR-0031)` section in the engineer
plugin (the single source; cited by name per ADR-0010 §5). The wiring below is
the orchestrator-local single source for how an orchestrator **macro** surface
computes its own bounded projection and passes it **into** the runtime seam.

### When to surface it

Per the contract's firing rules, surface the preflight at the **macro-level
equivalents of verb completion** — before guiding the user toward substantial
next work:

- at **`orchestrator:next` dispatch completion** (after the dispatch summary), and
- at **`orchestrator:plan` / `orchestrator:finalize` / `orchestrator:abort`
  completion** (alongside the runtime completion footer), and
- whenever the caller-supplied **context risk is yellow/red** (continuing a
  near-full session is the case the handoff exists to catch).

The sidecar itself supplies **no** context risk — it owns no context-budget
sensor. Against runtime **≥ 0.92.0**, where context provenance shipped, the
runtime applies its conservative yellow and the footer reports
`context state: unmeasured (no budget sensor)`, naming the fallback as
runtime's own rather than presenting it as an observation. Older runtimes are
still reachable — discovery floors at **0.63.0** here — and there the render is
unchanged (`context state: yellow`): omitting the flag is byte-identical to
passing it below 0.92.0, which is why no capability floor guards the omission.

It is not emitted on a trivial reversible step.

### How to compute + pass the projection

The orchestrator macro projection is computed **fail-closed** by a read-only
script that uses the **pure** `evaluateMacroStopArchive` evaluator (never the
side-effecting `runMacroStopArchive` runner), so computing it has no side
effects. The macro is resolved **across branches** — `find-active` on the
macro's own branch, then `find-macro` on a subtask branch — never `find-active`
alone on a subtask branch (it keys on the macro's own `git_baseline.branch` and
would miss the parent):

```bash
# 1. Compute the bounded macro projection from orchestrator's OWN state.
#    --routing is the macro's resolved next route (e.g. /orchestrator:next to
#    dispatch the next ready subtask, else /orchestrator:resume).
HANDOFF="$(node "$CLAUDE_PLUGIN_ROOT/scripts/session-handoff.mjs" project \
  --repo-root "$REPO_ROOT" --routing "/orchestrator:next")" || exit 1
# The result goes through printf, not echo, whose zsh builtin (and a POSIX
# sh's) expands the backslash escapes inside JSON strings; each parser reads the
# whole document, and one that does not parse stops here (C68).
STATUS="$(printf '%s' "$HANDOFF" | node -e 'let s="";process.stdin.setEncoding("utf8").on("data",d=>s+=d);process.stdin.on("end",()=>{process.stdout.write(JSON.parse(s).status||"")})')" || exit 1
# Routing is always present in the result (ADR-0031 input (c)) — pass it
# standalone when there is no projection so the seam never loses it.
ROUTING="$(printf '%s' "$HANDOFF" | node -e 'let s="";process.stdin.setEncoding("utf8").on("data",d=>s+=d);process.stdin.on("end",()=>{process.stdout.write(JSON.parse(s).routing||"")})')" || exit 1

case "$STATUS" in
  ok)
    # 2. Materialize just the projection object to a temp file and pass it to
    #    the runtime seam. runtime composes context-risk × archive_gate into
    #    the continue-vs-fresh decision + next-session prompt/command.
    PROJ_FILE="$(mktemp -t orchestrator-projection.XXXXXX).json"
    printf '%s' "$HANDOFF" | node -e 'let s="";process.stdin.setEncoding("utf8").on("data",d=>s+=d);process.stdin.on("end",()=>{process.stdout.write(JSON.stringify(JSON.parse(s).projection))})' > "$PROJ_FILE" || exit 1
    # The runtime footer/check is advisory + pointer-only; --risk is the
    # caller-supplied context-budget risk (host-measured tokens are not
    # available — ADR-0031 §7). Use the runtime footer helper when present:
    #   runtime:context check --risk <green|yellow|red> --workflow-projection-file "$PROJ_FILE"
    #   runtime footer --workflow-projection-file "$PROJ_FILE" ...
    ;;
  no_active_branch_context)
    # Detached HEAD — report it, do NOT auto-recommend a fresh session
    # (ADR-0018 §sub-2). Surface: "no active branch context".
    ;;
  no_active_workflow|fail_closed)
    # No active macro on this branch, or a corrupt / ambiguous (canonical+legacy
    # split, or one subtask branch matching 2+ macros) state. Degrade: NO
    # projection, but routing is still available — pass it standalone so the
    # seam keeps the routing-shaped next command:
    #   runtime:context check --risk <green|yellow|red> --routing-recommendation "$ROUTING"
    # Surface the reason from the handoff result.
    ;;
esac
```

The projection schema (workflow_kind=`orchestrator`, workflow_id, workflow_path,
phase, next_action, checkpoint, archive_gate, routing_recommendation) and its
fail-closed rules are owned by the canonical contract named above; this wiring
just produces a schema-valid macro projection and hands it to the seam.

### Codex hook parity (diagnose + operator attestation only)

The preflight itself fires **synchronously at completion** and is fully
host-symmetric: a Codex `$orchestrator:{next,plan,finalize,abort}` skill
computes and passes the macro projection exactly as the Claude command does.

What is **not** non-interactively provable on Codex is the *re-surfacing* of the
emitted next-session prompt in the next post-compact session: that re-injection
rides the SessionStart hook — registered `matcher: "compact"` on both hosts —
which on Codex additionally requires the stage-appropriate
hook gate (generic `[features].hooks`, default on, on current Codex;
`[features].plugin_hooks = true` enabled manually on legacy Codex < ~0.134)
plus a `/hooks` review/trust of the packaged hook. agentic-plugins
cannot prove that trust state from a headless run (settings.mjs:955) — so this
is **diagnose + operator attestation only**:

- diagnose readiness with `runtime:doctor` (Codex plugin-hook readiness) and
  attest with `runtime:settings` (`--attest-codex-hook-review`; hook-gate
  enablement is manual per ADR-0035 §6);
- the durable handoff (the `runtime:context` artifact's next-session field)
  is host-shared and survives regardless — only its automatic re-injection
  depends on the attested Codex hook state.

This is the honest-scope boundary (ADR-0001 §5): the preflight computes and
reports identically on both hosts; only Codex auto-re-injection is gated on an
operator-attested hook trust the framework does not silently assume.

## Boundaries

- **Read-only / non-mutating.** `session-handoff.mjs` only reads orchestrator
  state and runs the pure evaluator; it never archives, marks terminal, or
  mutates the macro. The runtime footer it feeds is advisory and pointer-only.
- **Fail-closed.** A corrupt or ambiguous macro state (canonical+legacy
  duplicates, or one subtask branch matching 2+ macros) yields no projection;
  the seam degrades to context-risk + routing rather than trusting a partial
  projection.
- **Macro resolution, not subtask.** Resolve the macro via `find-active` then
  `find-macro`; a completing surface projects the **macro** workflow only. An
  engineer verb on a subtask branch projects the engineer workflow at its own
  completion — the two are never merged (one projection per surface).
- **HEAD-independent readiness.** Macro `archive_gate` comes from the pure
  `evaluateMacroStopArchive` gates (terminal_marker + macro_terminal_phase +
  all_subtasks_terminal + no_active_engineer_children); it never probes git
  HEAD, because a macro spans branches and HEAD comparison is meaningless.
- **No auto-fresh on detached HEAD.** Report "no active branch context"; do not
  recommend a fresh session from a state with no branch to anchor to.
