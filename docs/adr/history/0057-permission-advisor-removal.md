# ADR-0057 history: Remove the permission-prompt advisor — the host solved the problem, and the advisor now recommends against the cure

This file is the record: amendments of
[ADR-0057](../0057-permission-advisor-removal.md), each as it was written.
The ADR states the current decision (ADR-0070). The ADR's earlier in-file
amendments (2026-08-27, 2026-08-28, and the ADR-0064 amendment of
2026-10-04) still stand in the ADR as written; they have not been moved
here. Moving them, and folding their operative changes into the decisions
they change, is the full migration of ADR-0070 Decision 1 item 7, which is
left to a change of its own: ADR-0070 is Proposed (2026-11-12).

## Amendment 2026-11-29 — the description row's figure and named row citations

**What changed.** Decision 9's verdict on the `follow-ups.md` row about the
settings skill's `description` (cited by row number as "Row 45") is
corrected, and every row-number citation of `plugins/runtime/docs/follow-ups.md`
in the ADR's present text (§Context's failure table and its "rows 42 and 43"
sentence, Decision 9's opening and its bullets) now names the row by its
title.

**Why.** The ADR predicted that removing the `--permission-plan` clause would
shrink the `description` without clearing Codex's 1,024-character cap, so the
row would survive with a smaller number. The figure it reasoned from, "~1.6k
before the advisor clause pushed it to ~1.8k", was copied from the row, and
the row was already stale. Measured by parsing the frontmatter
`description` at each revision (`git show <rev>:<path>`):

| Revision | Date | `description` length |
|---|---|---|
| `106a7bf^` | 2026-08-03, before `106a7bf` | 2,445 |
| `106a7bf` | 2026-08-03 | 983 |
| `0be3ae54` (this ADR proposed) | 2026-08-27 | 983 |
| `9d014b7e` (the advisor removal) | 2026-08-28 | 959 |
| `e28cd4b5` (`core/skills/settings/SKILL.md`) | 2026-11-29 | 805 |

So the field was under the cap before this ADR was written, and the row
split as the follow-ups triage of 2026-08-28 recorded it: the `description`
half resolved (by `106a7bf`, not by this removal) and the
`agents/openai.yaml` half surviving. Row numbers also drifted as rows were
added above them (the grade, divergence and description rows stood at lines
42, 43 and 45 when the ADR was written and at 57, 58 and 60 on 2026-11-29),
so the ADR now cites them by title.

**The wording it replaced.** Decision 9's bullet read:

> - **Row 45 `splits`.** It reports `skills/settings/SKILL.md`'s frontmatter
>   `description` exceeding Codex's 1,024-character skill-creator cap, noting the
>   field was already ~1.6k *before* the advisor clause pushed it to ~1.8k.
>   Removing the clause shrinks it and does **not** clear the cap. The row
>   survives with a smaller number.

The cited rows as they read on `0be3ae54`: row 42 "Permission-advisor safety
grade vs. wildcard generalization", row 43 "Permission-advisor grader vs.
pattern-emitter divergence on a path-shaped program", row 45
"`skills/settings/SKILL.md` frontmatter `description` exceeds Codex's bundled
skill-creator cap", row 66 "A decline recorded while a step was
non-applicable becomes a sticky waiver when it later applies", row 82 "The
fragment-composition readers are unpinned, and fragment builders re-read
config independently of the snapshot".
