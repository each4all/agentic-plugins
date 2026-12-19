**The critique phase is recorded in the review ledger (ADR-0073 Decision 6).**
Run interactively, on either host, the critique phase that feeds the refine
phase follows `{{reference_path}}` from its position block, which prints the
stage the next step is for. Its entry notes the critique run's one marker;
`critique-scope` then opens the review ledger's generation for a document in
the checkout (with the default profile's scope, whatever profile the
reviewers use), every reviewer, local and peer, gets the deliverable's Known
limits list, and `critique-close` records the synthesis. One finishing block
reconciles the document's Known limits section bound to that close, settles
the phase's review attempt and writes the phase's note, which names no verb,
so the critique notes no second marker. A close that refuses records nothing,
and the lifecycle does not go on; a reconcile that fails stops it until a
rerun, against the same ledger and generation, succeeds. A `conflict` verdict
then ends on its gate before anything else; otherwise the refine phase reads
the ledger's carry. This phase's attempt settles there, never at the phase's
boundary. A lifecycle that comes back to the critique (a follow-up hold or an
owner's decision left to it, or a resume) goes on through the same position
block, which tells a critique in progress from a new one. A deliverable that
is no document in the checkout records nothing (`recorded: false`), and its
critique runs as it always has.
{{#capability dispatch_target}}
Under an autopilot run none of this applies: the critique phase runs as
before, and settles at this phase's boundary.
{{/capability}}
