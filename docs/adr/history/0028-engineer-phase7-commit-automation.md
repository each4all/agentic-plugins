# ADR-0028 history: Engineer Phase 7 commit automation

This file is the record: amendments, implementation notes and superseded text
of [ADR-0028](../0028-engineer-phase7-commit-automation.md), each as it was
written. The ADR states the current decision (ADR-0070). Records written as
dated text inside the ADR's decisions are gathered here under the date and
subject they carried, each passage under the place it stood.

## Implementation note 2026-11-28 — the worker reads the subject files (C173)

Under §P6, the implementation note of 2026-11-04 named two texts left for a
change of their own: the autopilot worker's rule 3 ("use the suggested
conventional subject") and the commit banner ("commits with the suggested
subjects"). Both now name the subject files the commit worker writes
(`subject.txt`, or `subject-<n>.txt` per commit of a split), never the
suggested subject. So do plan mode's note when it runs under an autopilot run
and `pickSubjectForCommit`'s messages under `--mode autopilot` (a split
given one commit's file but not another's reached them past the step's
no-subject guard, and named `--suggested-subjects`, which the mode refuses).
Under an autopilot run plan mode also names no subject file on a clean
tree, and points the recovery, the close and the staging-set gate at
`--mode autopilot` rather than `--mode execute` or the user; the help no
longer labels `--suggested-subjects` an autopilot flag. Interactively both
keep the shortcut. The banner's `state.mjs` is generated
into every persona, so designer and founder release with it.

Minor corrections in the same change: the commit runbook's Autopilot section
now tells the worker to report a refused landed commit and stop, as this ADR
and the refusal say; the A2 fast-path's banner is printed only once the landed
subjects pass, not before their refusal; and the interactive warning on a
landed commit no longer tells the user to take a corrected subject when the
failure gives none (a commit across packages is to be split).

Superseded text, the §P6 Limits bullet as it stood before:

> - **Limits.** The autopilot worker's system prompt (the orchestrator's
>   `worker.mjs`) still tells a step to "use the suggested conventional
>   subject". That is another package's text, left for a change of its own.
>   The runbook's Autopilot section names that instruction and the banner below,
>   and says it governs; a suggestion written verbatim is refused when it is
>   the topic cut short. A refusal writes
>   nothing, so a workflow that an interactive verb left terminal keeps its
>   marker. That is rare: Stop archives such a workflow once HEAD moves. The
>   scopes accepted are `packageScope`'s spellings; two packages whose last
>   segments collide outside `plugins/` both accept the bare segment, as
>   `packageScope` itself does. The autopilot banner (`state.mjs`'s commit rules) still says
>   that `--mode autopilot` "commits with the suggested subjects". `state.mjs`
>   is generated into every persona, so correcting that sentence would release
>   designer and founder for a text neither prints. The runbook's Autopilot
>   block is the instruction that counts. A worker that follows the banner
>   alone gets the refusal, which names the plan, the files and the flags. The
>   sentence is corrected with the next `state.mjs` change that releases every
>   persona anyway.
