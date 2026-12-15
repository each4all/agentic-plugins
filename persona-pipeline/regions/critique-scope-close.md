### Review ledger close (document deliverables, C120)

When `critique-scope` recorded this critique (`recorded: true`), close it
after the synthesis and before Phase 2, whatever the verdict. Make a new
private directory for the findings, and note the path it prints:

```bash
# A private text directory, marked so that the step that reads it
# last releases it (ADR-0059 Decisions 9 and 10).
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
MAKE_KIND='text'
MAKE_PARENT=''
{{> tmpdir-make}}
printf '%s\n' "$MADE_DIR"
```

Write the findings there with your file-writing tool, not the shell, as
`findings.json`:

```json
{"findings": [
  {"id": "G1-F2", "verdict": "resolved"},
  {"id": "NEW", "severity": "MAJOR", "location": "docs/x.md:12-14",
   "text": "what is wrong and why", "scope": "outside"}
]}
```

Every synthesized finding is there: a new one as `NEW` with its severity
(CRITICAL, MAJOR, MINOR or SUGGESTION), its location as `path:line` or
`path:start-end` in the current text, the path as the artifact set spells
it, its text, and in a scoped critique `scope` `in` or `outside` the passages
(a location in a passage is in, whatever the mark, and a finding with no
location, or one on a path the artifact set does not hold, counts in); a ledger
finding judged again by its id, with `verdict` `resolved` or `unresolved`. In a scoped critique every
target needs one verdict: a target with none, or with two, stays open.
From round 2 (C176), a MAJOR on a rare path carries `defer`, its known limit
in one line (`"defer": "only a hand-made file reaches it"`); a finding a peer
contested carries `conflict: true`, and one a veto gate raised `veto: true`,
which stay on it for every later critique. A finding the ledger holds as a
refine-cap known limit (its entry in `critique-scope`'s `findings` carries
`limit`, the id `K-<n>` of the document's Known limits section) stays one
when you restate it; to show the limit wrong, judge it with
`"reopen": {"limit": "<its limit>", "why": "<one line>"}`, naming that id (a
CRITICAL report, or `veto` or `conflict`, reopens it too).
A reviewer names a limit by its qualified id (`<path>#K-<n>`, from
`known-limits-list`, the ensemble protocol's § Known limits in review
prompts): the finding is that entry's `ledger_finding`, and `limit` its K-id
without the path. Never match a reopening by the K-id alone: two documents
may each hold one.
Once the close has recorded them,
the block releases the directory (ADR-0059 Decision 10); a refusal keeps it,
so the fixed file can be run again.

```bash
TEXT_DIR='<directory holding findings.json>'
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A checkout git cannot read (a broken HEAD) is the script's to judge, and
# it falls back: the block hands it this directory instead of stopping.
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO_ROOT="$PWD"
# A fresh shell: the workflow is found again here, never carried from an
# earlier block. A refusal, or no workflow found, records nothing and is no
# reason to stop the critique: the fallback below says so, and the bullets say
# what follows.
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")"
CLOSE_RC=1
if [ -n "$ACTIVE" ]; then
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" critique-close \
    --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" \
    --host "${AGENTIC_HOST:-claude}" \
    --ledger '<ledger from critique-scope>' \
    --generation '<generation from critique-scope>' \
    --findings-file "$TEXT_DIR/findings.json" \
    && CLOSE_RC=0
fi
[ "$CLOSE_RC" -eq 0 ] || { echo '{"closed": false, "reason": "critique-close-refused"}'; exit 0; }
# ADR-0059 Decision 10, item 1 — the close recorded the findings: no block,
# rerun or continuation reads the directory again.
RELEASE_PATH="$TEXT_DIR"
{{> tmpdir-release}}
```

When the close succeeded, reconcile the document's Known limits section
(ADR-0073 Decision 5 item 1, amendment of 2026-12-13), bound to the ledger
and generation the close recorded: a known limit the close reopened or
resolved leaves the section before any commit or handoff, and with nothing
to take out the block writes nothing.

```bash
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO_ROOT="$PWD"
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")"
[ -n "$ACTIVE" ] || { echo '{"reconciled": false, "reason": "no-active-workflow"}'; exit 1; }
node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" known-limits-reconcile \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" \
  --host "${AGENTIC_HOST:-claude}" \
  --ledger '<ledger from critique-scope>' \
  --generation '<generation from critique-scope>' \
  || { echo '{"reconciled": false, "reason": "known-limits-reconcile-refused"}'; exit 1; }
```

The close prints the disposition and the reconcile what it took out; Phase 2
follows them:

- The note's `### Findings` gives each finding its ledger id, and a
  `### Critique scope` section states the mode, its reason and the
  generation. Findings in `left_open` go under `### Left open`: new findings
  other than CRITICAL that a scoped critique saw outside the passages, the
  owner's to weigh when the work lands, never refine's.
- `deferred_now` are the findings this close deferred: they go under
  `### Known limits (deferred)`, each with its id, severity and known limit,
  and are no refine work. `deferral_refused` names each deferral asked for
  and refused, with its reason (`round`, `critical`, `not-major`,
  `recurring`, `veto`, `conflict`, `ambiguous` or `reopened`, a refine-cap
  limit this close reopened): that finding stays open, refine's work. A later
  critique that does not report a deferred finding leaves it deferred; one
  that reports it with no `defer` opens it again, except a refine-cap known
  limit (a `K-<n>` of the document's Known limits section), which a
  restatement leaves deferred at its severity and only a `reopen` naming its
  id, a CRITICAL report or a `veto` or `conflict` flag opens.
{{#capability dispatch_target}}
- `at_cap: true` (under an autopilot run, the subtask's critique cap reached,
  ADR-0072 Decision 2): the close deferred every MAJOR it could, whatever its
  path, carried, ambiguous and left-open ones included, each with the
  deferral asked for or a limit drawn from the finding, listed in
  `deferred_at_cap` (and in `deferred_now`). Each goes under `### Known
  limits (deferred)` too. What stays open at the cap is a CRITICAL, a
  recurring, contested or veto finding, or a refine-cap limit this close
  reopened, which ends the critique on `critique-cap`; with nothing open it
  ends with `commit`.
{{/capability}}
- `limits_reopened` and `limits_resolved` name the refine-cap known limits
  this close reopened (open again, refine's work, never deferred by this
  close) or resolved; the reconcile's `deferrals` lists each pending
  refine-cap deferral it applied or withdrew, and `removed` the ids it took
  out of each document's section (only entries whose text a refine-cap
  decision's write changed and that still read as it wrote them: a MINOR or
  already-deferred entry beside them stays, and one rewritten since is kept
  and named in `failed`). `lapsed` names each
  limit whose entry the section no longer shows as decided (gone, or its
  severity or statement rewritten): its finding is open again, refine's work,
  so the critique does not end clean. `reconciled: false` (exit 1): the close
  stands, but a section could not be reconciled (`failed` names each
  document and why), a limit lapsed, the ledger is no longer the one the
  close named, or the error is above: fix what it names and run
  `known-limits-reconcile` again before Phase 2. `removals_held` names why
  no removal was decided (a critique open or unrecorded, exit 1): close that
  critique, and its reconcile removes them.
{{#capability dispatch_target}}
- Under an autopilot run the reconcile is bound and judges as it does
  interactively, and writes nothing: `failed` (exit 1) names what it could
  not read. When a refine-cap limit made interactively was reopened or
  resolved and its entry still shows, or its entry no longer shows as
  decided (`owner_gate: known-limits-outstanding`, its `outstanding` and
  `lapsed` entries, exit 1), the block stops there, before Phase 2: the
  critique goes no further under the run, and the owner reconciles the
  section interactively.
{{/capability}}
- `converged: true` (no CRITICAL or MAJOR open in the ledger) puts the
  proposal on the commit route only when nothing else this runbook names
  stands in the way: a `conflict` verdict still ends on its gate first, and a
  persona's own conditions (a veto, a gate verdict, a required re-render)
  still hold. Otherwise refine's work is `carry`, every CRITICAL and MAJOR
  open in the ledger, targeted before or not.
- `closed: false`: the close refused (its error is above) and recorded
  nothing. It refuses when the checkout no longer holds the tree the critique
  reviewed, or the ledger was replaced since the critique opened: run
  `critique-scope` again and review what is there now. A
  finding id the ledger does not hold, or a malformed finding, refuses too;
  fix the file and run the block again. A critique left unclosed counts as a
  full one the ledger did not record: every CRITICAL and MAJOR it found is
  refine's work, nothing is left open by scope, and it never converges by
  the ledger. Until a later critique closes, the ledger vouches for nothing:
  `review-status` reads no ledger, `refine-record` records nothing, and the
  next critique is full.
