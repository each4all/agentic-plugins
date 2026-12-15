### Review scope (document deliverables, C120)

Before the fix, read the workflow's review ledger (ADR-0063, amendment of
2026-10-14):

```bash
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A failure (no workflow found, an older state.mjs without the subcommand)
# does not stop the refine: it runs as it always has.
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO_ROOT="$PWD"
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")"
# ADR-0073 Decision 5 item 1 (amendment of 2026-12-13) — the reconcile the
# last critique's close ran, again: one it could not finish is finished here.
if [ -n "$ACTIVE" ]; then
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" known-limits-reconcile \
    --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" \
    --host "${AGENTIC_HOST:-claude}" >/dev/null \
    || echo '{"reconciled": false, "reason": "known-limits-reconcile-failed"}' >&2
fi
[ -n "$ACTIVE" ] && node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" review-status \
  --workflow-path "$ACTIVE" \
  || echo '{"ledger": false, "reason": "review-status-failed"}'
```

- `reconciled: false` (on stderr): the Known limits section still holds a limit a
  critique reopened or resolved, or a limit lapsed (its entry gone or
  rewritten: its finding is open again, and `carry` below lists it); run
  `known-limits-reconcile` (the critique close's block shows it) before this
  refine ends.

- `ledger: false`: no critique of this workflow recorded a document
  deliverable, the ledger cannot be read, the last critique never closed, or
  a critique ran that the ledger never recorded (`reason` says which), so this refine runs as it always has, and the
  recurring rule below is judged as before. Skip the record block too.
- Otherwise refine's work is `carry`, every CRITICAL and MAJOR open in the
  ledger, targeted before or not (and, interactively, the MINOR and
  SUGGESTION findings the user picks). `left_open` findings are the owner's,
  not refine's, and so are `deferred` ones (C176, ADR-0063 amendment of
  2026-11-09): from a critique's second round a MAJOR on a rare path (a
  hand-made file, a gap of the same class, a special layout) was recorded as
  a known limit, its `defer_reason`, and is not fixed here. Fix every
  CRITICAL, and every MAJOR on a frequent, natural path, test gaps included;
  a recurring, contested or vetoed finding is never a known limit. A finding is recurring exactly when it is in `recurring`: a
  refine already targeted it and a critique closed since judged it
  unresolved. One in
  `recurring` ends this refine on the `recurring-finding` gate before any fix
  (Phase 2's owner-decision form), unless the owner already ruled on it: when
  an `Owner gate resolved: recurring-finding` note with the owner's Fix now
  was written after the last critique's notes, fix those findings in this
  refine (the owner made the call; the ledger still lists them until a
  critique judges the fix). Notes written after the resolution that record no
  critique, such as `Phase 0: Resume into refine`, leave the ruling standing.
  A finding in text no refine targeted is not recurring, however much it
  resembles an earlier one.

After the fix and its checks, before Refine-verify, record what this refine
targeted. Make a new private directory, and note the path it prints:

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

Write `targets.txt` there, one ledger id per line (the findings it fixed),
with your file-writing tool, then run the block. Once the record succeeded the
block releases the directory (ADR-0059 Decision 10); a failure keeps it, so
the fixed file can be run again. Run it again, from a new directory, after
any later edit in this refine: the next critique is scoped only while the
checkout holds the tree the last record saw.

```bash
TEXT_DIR='<directory holding targets.txt>'
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
# A checkout git cannot read (a broken HEAD) is the script's to judge, and
# it falls back: the block hands it this directory instead of stopping.
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO_ROOT="$PWD"
# A failure, or no workflow found, records nothing for this tree; a targets
# file it refuses (an id the ledger does not hold) is fixed and the block run
# again.
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")"
RECORD_RC=1
if [ -n "$ACTIVE" ]; then
  node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" refine-record \
    --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" \
    --targets-file "$TEXT_DIR/targets.txt" \
    && RECORD_RC=0
fi
[ "$RECORD_RC" -eq 0 ] || { echo '{"recorded": false, "reason": "refine-record-failed", "verify": {"mode": "full", "reason": "refine-record-failed"}}'; exit 0; }
# ADR-0059 Decision 10, item 1 — the record is written: no block, rerun or
# continuation reads the directory again (a later record uses a new one).
RELEASE_PATH="$TEXT_DIR"
{{> tmpdir-release}}
```

Refine-verify follows the record's `verify`. With `verify.mode: scoped`,
build its prompt from the ensemble protocol's § Scoped re-check (Scoped
refine-verify), the targets with their text and the patch, and the peer
judges whether each target is resolved and whether the patch regressed the
passages it touched. Otherwise (`full`, no record, or no ledger) build it
from § Refine-verify, as always: the ledger cannot vouch for a scoped check
of this tree (`verify.reason` says why). A record that failed leaves the next
critique full, unless an earlier record of this refine saw the same tree.

Either prompt carries the Known limits list (§ Known limits in review prompts
of the ensemble protocol). A reopening the refine-verify reports and the
synthesis upholds is not recorded in the ledger here: the refine note lists it
under `### Known limits reopened` (`- <qualified id> — <why>`), and the next
critique's prompt carries it, for that critique to judge and record.
