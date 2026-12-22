**The refine phase is bounded and recorded (ADR-0073).** Run interactively,
the refine phase is one refine run: two passes, plus one final pass only the
owner grants, counted on the workflow so that a resume counts nothing twice.
Once the phase's entry (`phase-boundary.md` § Enter a phase) has made the
workflow a refine, follow
`{{reference_path}}` from its position block, which prints `MODE=lifecycle`.
It starts or resumes the run (reading the review ledger's carry when the
critique phase left a ledger), keeps refine Step 1's confirmation of which
findings to address, and applies each pass's revisions as one batch the owner
confirms once, after applying and before its refine-verify, in place of the
confirmation of each change; a re-critique-only pass has no batch.
{{#capability commit_surface}}
Entered by the continuation check, the phase passes both without a question
(`phase-boundary.md` § What a continued phase passes).
{{/capability}}
It settles
every pass, the last included, judges each against the budget and the
recurring-finding gate, sets the `refine-cap` gate when the run cannot
complete, and records the run's end (§ Finalize in a lifecycle). No pass
settles at this phase's boundary.

The lifecycle then goes on from the record. A run that completed is the
phase's convergence, and the lifecycle goes on to its next step. A run stopped
at a gate pauses the lifecycle for the owner's decision, which the reference's
Owner decision step records; a run routed at the cap gate goes on at the phase
the route moved the workflow to.
{{#capability dispatch_target}}
Under an autopilot run none of this applies: the refine phase keeps its own
bound (ADR-0063 § Critique convergence), settles each earlier pass with the
refine skill's pass settle and the last at this phase's boundary.
{{/capability}}
