```bash
PERSONA={{name}}
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")" || exit $?
[ -n "$ACTIVE" ] || { echo "✗ No active ${PERSONA} workflow on this branch." >&2; exit 1; }
node "<plugin-root>/scripts/phase7-commit.mjs" --mode plan \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT" --host <claude|codex>
```

The plan is informational: execute and close re-derive everything.

Each confirmation this phase asks for (a close without a commit, the staging
set and its subjects) is a stop that prints no footer: it carries the
`session` field (`same`: the user is deciding now;
`core/skills/_shared/references/entry-routing-contract.md` § Session advice).

- **`branch: no-changes`** — `no_changes.path` says what a clean tree means
  here. The same classifier runs in execute and close, so it is what they
  will do:
  - `recovery`: commits carrying this workflow's `Workflow-ID:` trailer
    landed and cover the manifest, but the run that made them stopped before
    its terminal write. Phase 2 finishes it with no subject.
  - `close`: nothing was committed since the workflow began, and the last
    verb recorded `next_step_kind: done`. Confirm with the user
    ("Recommended: close without a commit. Proceed?"), then Phase 3.
  - `blocked`, with `no_changes.reason`:
    - `partial-commit` — marked commits that do not cover the manifest;
    - `unmarked-commits` — HEAD moved with no marked commit;
    - `ambiguous-trailer` — a commit since the baseline names this
      workflow's id, but not as exactly `Workflow-ID: <id>` in its last
      paragraph's trailer block: check that commit and recover or close by
      hand;
    - `next-step-not-done` — nothing moved, but the last verb did not say
      the work needs no commit;
    - `no-baseline` — HEAD or the baseline could not be read;
    - `git-probe-failed` / `status-not-clean` — `git status` failed, or
      still reports a change the change list does not (a staged change the
      working tree reverted): a clean tree is proven, not inferred;
    - `start-workflow` — a `/{{persona}}:start` workflow is never closed here.

    Report it and stop; nothing is written. A close never follows a commit
    of this workflow's, and a recovery never follows an empty history.
- **Otherwise** present the staging set and each
  `commits[].suggested_subject` for accept / edit / cancel, as
  `/{{persona}}:start` Phase 7 does:
  - `ask_user: true` → also confirm the staging set: the intersection only
    (default), specific `extras` opted in, or the whole working tree.
  - `requires_split: true` → the change spans release-please packages, so it
    becomes one commit per package (ADR-0016). A split needs one subject per
    commit; a single `--subject-file` is refused.
  - `subject_rule` set (the repository's release-please configuration names
    packages) → the commit's subject takes one of its `allowed_types` and, for
    a package commit, one of its `scopes`; check an edited subject against it
    before execute. Execute warns on one that does not fit, commits it as
    given, and prints the corrected subject: pass the warning and the
    corrected subject to the user (ADR-0028 §P6, note of 2026-11-04).

When the plan's `review_binding.hold` is set, the change does not compare with
its reviews: show that line, and when `review_binding.state` is `different`,
review it again (execute refuses it) unless the owner accepts it (`state.mjs
review-binding-accept`), ADR-0069 Decision 3.

When the plan's `refine_hold` is set (the plan exits 12), execute refuses a
new commit (ADR-0073 Decision 3, exit (c)); a recovery and a close are never
held. Show the user its `message` and stop. The way on depends on its
`reason`:

- `incomplete`: the last refine run ended incomplete. A new critique
  followed by a refine run that completes, or the owner's own decision to
  commit anyway, `state.mjs refine-commit-allow --workflow-path <workflow>
  --run-id <run> --note-file <the owner's reason>`, which binds to that run,
  only the owner runs, and is refused under an autopilot run.
- `pass-open`: a refine run has a pass open (its edits not yet reviewed, or
  its batch pending). Settle that pass with its re-critique, or roll its
  batch back, in `/{{persona}}:refine`; no decision of the owner's lifts it. When
  its `incomplete` is set, a run before it ended incomplete too: that hold
  stays once the pass is settled, and its way on is `incomplete`'s, for the
  run it names.
- `unreadable` (`state` `unknown`): a record the hold reads cannot be read.
  Repair it, or upgrade the plugin to the release that wrote it; no decision
  of the owner's lifts it.
- `limits-unreadable` (`state` `limits-unknown`): the code limits record
  cannot be read, so the commit would drop its known limits. Repair it, or
  upgrade the plugin; no decision of the owner's lifts it.

Whatever the `reason`, a `limits` other than `ok` or `absent` (the code
limits record cannot be read) holds the commit as well: the way on for the
reason leaves that standing, and its `message` names both.

When the plan's `review_hold` is set, a review outcome holds this commit back:
show the user that line before asking anything. It names the attempt and the
ways on, and execute warns only as it commits, so this is where the user
decides (ADR-0028, note of 2026-11-07).
