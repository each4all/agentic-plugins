```bash
ROOT_OVERRIDE="$(printenv {{root_env}} || true)"
CLAUDE_PLUGIN_ROOT="${ROOT_OVERRIDE:-${CLAUDE_PLUGIN_ROOT}}"
[ -n "$CLAUDE_PLUGIN_ROOT" ] || CLAUDE_PLUGIN_ROOT="$(find ~/.claude/plugins/cache/agentic-plugins/{{name}} -mindepth 1 -maxdepth 1 -type d 2>/dev/null | grep -E '/(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' | sort -V | tail -1)"
PERSONA={{name}}
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "$CLAUDE_PLUGIN_ROOT/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
node "$CLAUDE_PLUGIN_ROOT/scripts/phase7-commit.mjs" --mode plan \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host "${AGENTIC_HOST:-claude}"
```

Each confirmation below (a close without a commit, the staging set and its
subjects) is a stop that prints no footer: it carries the `session` field
(`same`: the user is deciding now; `entry-routing-contract.md` § Session
advice).

Read the plan JSON and follow `core/skills/commit/SKILL.md` § Phase 1 — Plan:

- `branch: no-changes` → `no_changes.path` decides:
  - `recovery` → an earlier run's commits landed but its terminal write did
    not. Phase 2 finishes it (no subject needed).
  - `close` → the last verb recorded that the work needs no commit, and
    nothing was committed. Confirm with the user ("Recommended: close without
    a commit. Proceed?"), then Phase 3.
  - `blocked` → report `no_changes.reason` and stop; nothing is written.
- Otherwise present the staging set and `commits[].suggested_subject`, with
  `ask_user`, `extras` and `requires_split`, exactly as `/{{persona}}:start`
  Phase 7 does, and get the user's accept / edit / cancel. When a commit has
  a `subject_rule` (the repository's release-please configuration names
  packages), an edited subject takes one of its `allowed_types` and, for a
  package commit, one of its `scopes`; check it before execute. Execute warns
  on one that does not fit, commits it as given, and prints the corrected
  subject: pass the warning and the corrected subject to the user (ADR-0028
  §P6, note of 2026-11-04).

When the plan's `review_hold` is set, a review outcome holds this commit back:
show the user that line before asking anything. It names the attempt and the
ways on, and execute warns only as it commits, so this is where the user
decides (ADR-0028, note of 2026-11-07).

The plan's `review_binding` says how the change compares with its reviews
(ADR-0069 Decision 3). When its `hold` is set show that line too. `state:
different` means the change is not the one reviewed: execute refuses it (exit
10), and the way on is `/{{persona}}:critique` of the change as it is now, or the
owner's `state.mjs review-binding-accept`. `state: not-comparable` proves nothing
either way: execute warns and commits.
