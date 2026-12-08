# ADR-0074 history: Interactive continuation to done, and a session recommendation on every proposed next command

This file is the record: amendments, implementation notes and superseded text
of [ADR-0074](../0074-interactive-continuation-and-session-advice.md), each as
it was written. The ADR states the current decision (ADR-0070).

## Implementation note 2026-12-07 — the session advice and its first writer (A1-session-advice)

Decision 6 is one pure function, `scripts/lib/session-advice.mjs`
(`sessionAdvice`, generated into each persona from `persona-pipeline/`): the
precedence of item 2, first match wins, the capture clause of rule 1, the
`none:` line for a background task, the host's command syntax, and
`persistable`, true only for rules 4 and 5. Its inputs for rules 1 to 3 are
the caller's assertions about its own session; a measured reading arrives
as `{ atOrOverThreshold, measuredAt, source }`, already judged fresh by the
caller, since the threshold, the age bound and the sensor are item 4's and
come with a later slice.

The first writer is the interactive verb form of `finish-verb` (state.mjs
`setTerminal`, `recordSession`), terminal and held paths alike. It calls the
function with the workflow's facts only, so the value holds for any session,
and writes `next_step_session` with a fresh `next_step_detail` only when the
advice is `either`, which in practice means:

- the next step is `commit`. The detail records the arguments the proposed
  invocation needs (Decision 5, item 2): a profile
  (`compose --profile=code`), a decide step's `decision_size` and `request`,
  a `request` or `target` for any verb (a refine of the findings a critique
  selected), a done step's rationale. This writer has none of them, and
  empty arguments for a verb would record that the step needs none, which a
  continuation check could follow without them. Commit takes none.
  C1-boundary-records, the writer of the typed arguments, extends the set
  to verbs;
- no owner gate is set and the next step is no owner decision (rule 1);
- no `pending_ensemble` entry: the entry carries no session, so it only
  withholds the value and is never read as a task this session launched;
- the command's checkout has the workflow's branch out, since the resume
  route resumes the current branch's active workflow;
- the archive gate is not `ready_to_archive`: the advice there is `new`
  (rule 4), the workflow is archived at the turn's end so no route resumes
  it, and version 1's matrix already hands off at that seam. Persisting
  `new` is left to the writer of a new-deliverable seam;
- the probe reads the checked-out branch, HEAD and its subject, each git
  call bounded to one second because the write holds the workflow's lock
  (the checkout itself is resolved before the lock, as the terminal sidecar
  resolves its slot's, a `--repo-root` given included); and the encoding succeeds. Any failure writes neither key and never fails
  the write.

The detail's digest is computed over the record as it reads back from the
text being written (`assembleWorkflowFile`, then `parseWorkflowFile`), as R1's
note requires. The route the value goes with is the persona's default resume
route.

The session-handoff sidecar resolves the runtime root once per emit and uses
it both for the version gate (`runtimeReadsProjectionV2`, floor 0.106.0, R2's
reader) and for every footer render, so a projection and its render never
meet two installs. It writes projection version 2 only with a fresh value and
the default route, and only while the workflow is not ready to archive and its
branch is checked out in the projecting checkout. A fresh record does not
prove those last two: a commit made after the write leaves the record
unchanged, and a projection can be computed from another branch. A route
supplied by a caller keeps version 1, since that route might not present the
recorded next action in a new session. A caller that supplies the default
route's exact text is given version 2, since the route is the same. The
standalone `session-handoff.mjs project` command writes version 1 whatever
runtime it finds: its caller hands the projection to a runtime it did not
select, which below 0.106.0 refuses version 2 whole. Discovery's own report
(a cross-host fallback) is held and written only by a render that claims the
footer, as before the selection moved ahead of the slot write. The
orchestrator's macro projection stays at version 1: a macro records no next
step for the value to describe.

The footer adds one line after the reason whenever it shows the projected
session, a red reading measured in this session aside: a proposal computed
later in the same session governs where it differs (item 5). The one-shot SessionStart backstop carries a version-2
slot's value as `next_step_session`, as the terminal write recorded it.

Known limits:

- A verb next step records no session yet, not even one without profiles
  (`refine`, `frame`): its `request` or `target` cannot be told from none
  until C1-boundary-records writes the typed arguments.
- The version-2 gate compares the workflow's branch with the checkout's, not
  the resume command's own lookup: a branch moved between linked worktrees
  after the write can give version 2 for a workflow the new worktree's
  resume does not read. A rare layout.
- The terminal slot carries version 2 for the runtime this process found.
  The sidecar's advisory line also names `runtime:context check
  --workflow-projection-file` on the slot: run with an older runtime on the
  other host, that check refuses the slot. Both hosts install a release
  together.

- The SessionStart backstop that carries the value fires on compaction only
  (the persona's `SessionStart` matcher is `compact`, as before this
  release). A fresh session after a missed footer gets runtime's entry brief,
  not the backstop line.
- The sidecar now resolves the runtime before it writes the slot. A missing
  runtime resolves at once to version 1; a discovery read that stalls delays
  the slot write.
- A host whose persona is older than this release re-surfaces a version-2
  slot through the older backstop, without the value. The reader then
  decides from `archive_gate` alone, which gives a weaker signal but not a
  wrong one.
- In this slice, nothing yet computes the advice in the session for the
  seventh proposal field or for continue-check. Until those callers ship,
  the footer's note describes a proposal that is not yet printed.

## Implementation note 2026-12-07 — the setting and the land grant (S1-settings-grant)

Decision 1 is read by runtime: `lib/runtime-config.mjs`
(`loadInteractiveContinueConfig`), `lib/land-grant.mjs` (`resolveLandGrant`)
and the CLI `scripts/interactive-continue.mjs`, which is also the capability
file the consumers (the lifecycle writers) gate on through their
discover-runtime resolver; each declares the floor of the runtime release that
ships it. `runtime:settings` shows both keys read-only
(`runtime-settings-1.30`).

- The unset level is `off` (`INTERACTIVE_CONTINUE_UNSET_LEVEL`) until the
  lifecycle subtask flips it to `local`, per Decision 7, item 3.
- The two keys are outside `CONFIG_KEY_FAMILIES`, so no settings run can raise
  the level or add a grant, and they are read by a strict scanner of their own,
  which reads the whole file as TOML structure: a respelling the flat-key
  surface would fold into the same key, a key set inside a table, an inline
  table or as a dotted key, another value form, a duplicate, or text it cannot
  read as TOML makes the level `off`, and text inside a value is never read
  as a key.
- The alias refusal compares canonical paths and, when both files exist,
  device and inode, so a hard link is refused like a symlink.
- The grant is bound to the gh repository the writer passes (`--gh-repo`):
  runtime makes no network call (ADR-0035), so the writer, which already binds
  gh with `--repo` and confirms it with `gh repo view`, supplies it, and the
  resolver requires it to equal the push URL's repository.
- The binding digest covers the checkout root and git directory, the remote,
  the exact push URL and the repository, so a writer comparing it across two
  writes refuses a push URL rewritten to another URL of the same repository.
  The push URL itself is never printed.
- The cross-host plan-verify review (run `plan-verify-20261207T022448Z-3127b1`)
  found the first draft too lenient in eleven places, all fixed before the
  change landed: a percent-encoded or otherwise unusual URL that git reads as
  another host, a `core.worktree` or a trailing space that resolved another
  checkout, trimmed push URLs, scope-limited configuration reads that missed a
  conditional include, unscreened `http.extraHeader` and redirects, presence-
  read environment variables, a scanner that skipped a line it could not
  read, a dangling symlink read as absent, a policy re-read before the final
  git read, `level` not refusing what `grant` refused, and a redactor that
  printed part of a credential.
- The engineer critique (run `review-20261207T024137Z-050482`) found seven
  more, fixed before the change landed: a scanner that read text inside a TOML
  value as a key, skipped an escaped key and ignored the key inside a table or
  as a dotted key (now a structural scanner); a push URL rewritten during the
  final configuration read (now read on both sides of it); a URL-scoped
  setting name or a git message printed in `detail` (now closed names and
  sentences); a dangling `.agentic-plugins` directory read as an absent layer;
  `level` refusing the transport and gh variables, which change no checkout
  (only `grant` refuses them now); a git-valid remote name such as
  `fork/acme` refused (now git's grammar, passed after `--`); and a runner
  that throws escaping the one-report contract. Its refine-verify (run
  `refine-verify-20261207T025842Z-0e7c7d`) found the fixes partial in five
  places, fixed in a second pass: a key inside an inline table checked without
  its enclosing key (`interactive = { continue = "off" }`); an unquoted value
  the flat-key reader accepts (`model = provider/model`) refused, which would
  have turned continuation off (scalar spelling is not validated now; it
  cannot hide a key); nesting deep enough to exhaust the stack (a bound of 64,
  and every failure reported); a runner result without a boolean status and a
  string output read as a success; git-valid remote names (`_work`,
  `team+repo`) and `GIT_INDEX_FILE` refused by `level`; and an invalid
  grant entry echoed in the report (now named by position).
  The second pass's verification (run `refine-verify-20261207T030821Z-bb1a09`)
  found the remote-name grammar still narrower than git's, a recurring
  finding; the owner ruled to fix it now, at its root: the resolver no
  longer copies git's grammar, refuses only a name it cannot pass to git
  (empty, option-shaped or with a control character) and lets git's own
  `remote get-url -- <name>` judge. The same third pass moved
  `GIT_OBJECT_DIRECTORY` and `GIT_ALTERNATE_OBJECT_DIRECTORIES` back to the
  checkout-selecting variables (git's discovery reads them), stopped echoing
  an invalid level value, and accepted a leading UTF-8 byte order mark and a
  bracketed unquoted value.
- Left to the writer (README § Interactive continuation): push with
  `--no-recurse-submodules` and `-c http.followRedirects=false`, and compare
  gh's canonical repository with the granted one, since a transferred
  repository redirects; the resolver cannot see these from git alone without a
  network read.
- What the grant is: a policy check on the continuation's own writes, so that
  a cloned repository cannot widen what the owner allowed, not a sandbox
  against code the owner or the agent runs.
- Limits, each the owner's configuration or code: the owner's user-global and
  system git configuration (the one `HOME` or `XDG_CONFIG_HOME` selects) and
  the standard proxy variables are not refused (refusing them would refuse
  ordinary sessions, and an https proxy cannot change the verified host); the
  owner's ssh configuration can map a host to another (`HostName`, `Port`);
  a pre-push hook runs as the push runs; a credential helper is not judged; a
  file changed between the resolver's last read and the write is caught only
  by the writer's own next grant.

## Amendment 2026-12-07 — the continuation records (R1, readers)

**Why.** Decision 7, item 2 has every reader accept the new records a
release before any writer emits them. Subtask R1-state-readers of macro 13
(`macro-plan-20261206T135803Z-befc3c`) ships those readers, which needs the
records' shapes. § Left to the implementation left three of them open: the
form of the continued-step reservation, the workflow revision field, and
the shape of the direction approval and the "within direction" mark with the
approval's binding to the decide result. This amendment settles them, with
the interactive critique count, the verification allowance and the typed
arguments, which the ADR named as new persisted state without a shape.

**What changed.** Decision 3, item 2; Decision 4, items 1, 3 and 5;
Decision 5, item 2; and Decision 6, item 5 each gained the record's shape.
§ Left to the implementation keeps the budget's default and which writers
check the revision open, and marks the direction records settled.

**The rules a reader keeps**, all in ADR-0063 D6 (amended the same day): the
keys come last; the two flat keys (`next_step_session`, `revision`) are
strict; a key given twice is a read error; each other record is one JSON
document with a version, decoded on demand, and a document that is
malformed, breaks its shape or is newer reads `unreadable` without failing
the read; a pairing an older writer can break reads `stale`; every write
that replaces or clears the next step deletes its companions.

**Choices made here, and why.**

- **A digest, not a generation counter, makes the detail fresh.** A writer
  older than these records carries `next_step_detail` through its
  forward-compat carrier while it rewrites the keys it knows. A counter
  only a new writer bumps would leave such a detail looking current; the
  digest of the whole workflow but the two companions moves on any write
  that changes the workflow, by any writer, a same-tuple replacement
  included (its `host_history` event changes). It leaves out what
  `contentDigest` leaves out, a snapshot and the fields every write
  stamps, so the Stop hook's snapshot at a turn's end does not make a
  recommendation stale before the next session reads it. It also leaves
  out every continuation record: the claim that reserves a step and moves
  the revision is bookkeeping about carrying the step out, and counted in
  it would make that step's own detail stale, so a resume after a crash
  could not replay the claim (critique of 2026-12-06, C1-F1). A key the
  reader carries for a newer writer is hashed as the key it is, its scalar
  parsed beside the known keys, so readers of two versions compute the
  same digest (C1-F3).
- **A fingerprint is held to its kind.** The claim's executor fingerprint
  must be `none`, or `linux_proc_starttime` with a start time in clock
  ticks, spelled as `/proc` spells it (no leading zero), and a command, or
  `macos_lstart_command` with a start time, a command and, when present, a
  `pinned` reading whose start time is a C-locale one naming a moment that
  exists (an English weekday and month, the day space- or zero-padded as the
  producer accepts it, a date the month has, with that weekday, and a time of
  day). Anything else
  reads unreadable: the identity comparer would take such a fingerprint for
  another process while the recorded one still runs, and a recovery could
  take over a live claim (C1-F2). A kind a later release adds reads
  unreadable here until this reader learns it. The fingerprint has no size
  cap of its own, only the document's: a macOS one carries its command line
  twice.
- **A document is bounded in depth as in size.** One nested deeper than 32
  levels reads unreadable. A member a validator keeps as written (a
  fingerprint's `ancestors`) is never walked by it, and a document nested
  thousands deep there, still under 16 KiB, overflowed the stack of a reader
  that formats it (`state.mjs read`) (critique of 2026-12-06, round 2,
  C2-F4). The encoder refuses one too. The deepest record a writer makes
  nests six levels.
- **`next_step_session` is valid alone.** An older writer that clears the
  next step leaves the session beside nothing. Making that a read error
  would stop every reader on a file an older writer produced, as the
  `awaiting_owner_run_id` precedent (ADR-0067 Decision 8) avoided; the
  pairing is a projection instead.
- **The close reason reads a stale detail.** `done --no-commit` runs after
  the archive, whose own write moves the digest; a detail of the current
  `done` next step still carries its rationale.
- **The macro gets two records.** The orchestrator has no next step,
  critique, verification or direction of its own under this ADR; it needs
  only the revision and the claim.

**Known limits**, each reached only by a hand-made file or a rare
sequence, recorded rather than fixed (the owner rule of 2026-10-25):

- A document with a member given twice (`{"v":2,"v":1}`) reads by its last
  value, as `JSON.parse` does. Every writer encodes with `JSON.stringify`,
  which never repeats a member.
- A key spelled other than a writer spells it (`revision : 4`, or a
  document left unquoted) is not caught as a duplicate or refused for its
  form: the line parser reads the first as an unknown key, the second as
  plain text that still decodes.
- A persona's `contentDigest`, which a hold release compares, changes for
  a file holding these keys when the persona's reader is upgraded between
  the hold and its release: the older reader hashed them as carried
  unknown keys. The release is refused, fail-closed, and the owner clears
  the hold. It needs a writer of these keys, which no release has yet.
- `revision` alone cannot see a write by a reader older than it, which
  carries the field unchanged; the compare-and-swap of Decision 4, item 3
  must compare the publication digest too (slice B2). `closeReason`
  returns the rationale of an older `done` detail when such a writer
  records another `done` at the same confidence.
- A key a newer writer adds as an inline list (`key: []`) is hashed by a
  reader that carries it as the text `[]`, by one that knows it as an
  empty list, so the older reader reads the detail stale. Every additive
  key so far is a scalar.
- A key a later reader decodes from JSON to an object (as
  `persona_operations` is) hashes as that object there and as text in a
  reader that carries it, so the two disagree on freshness. No key is
  promoted that way across these readers.
- A continuation record a later release adds is hashed by this reader as a
  carried key, so a write of that record alone makes the detail stale here:
  the safe direction.
- A scalar with a missing closing quote fails the whole read in the line
  parser, before its document can be classified, as it does for every
  quoted key today; only a hand-damaged file reaches it.
- A document key with an empty value (`continue_claim:`) fails the read as
  a block key the parser does not know, as it does for every document key
  today, before the decoder can classify it; no writer spells one so.

**For the writers (B2).** The claim keeps its step's detail fresh only
when its write changes nothing but the continuation records and the
fields every write stamps: no phase note, no `host_history` event. A claim
whose command line would carry it past the document's 16 KiB bound is
refused by the encoder; record the fingerprint as `none` then, which no
recovery takes for another process. Compute the publication digest over the
record as it reads back from the text being written, never over the record
in memory: a value the serializer spells another way (a null `next_action`
is written `""`) gives a digest no reader of the file computes, so the
detail would read stale at once (C2-F2). And runtime's entry brief reads at
most 256 KiB of a workflow's frontmatter, through its closing delimiter, as
written (escapes included): a claim adds to frontmatter that may be near it,
so the writer that adds one keeps the frontmatter within that bound (C2-F6).

**Implementation.** Notes on the code are in
[ADR-0063's history](0063-autopilot-fresh-session-driver.md#amendment-2026-12-07--the-continuation-records-adr-0074).

## Implementation note 2026-12-07 — the session field on every proposal (A2-session-field)

Subtask A2-session-field of macro 13 (`macro-plan-20261206T135803Z-befc3c`)
implements Decision 6, item 1, with `interactive_continue` off.

- **The field.** Every Active Next-Action Proposal template carries
  `- session:` after `next_command`, followed by its `new session:` line:
  the persona verb runbooks (generated from the `verb-finalize` regions),
  every persona skill, `/engineer:commit`, the orchestrator's plan, approve,
  next and done on both hosts (the Codex approve skill gained the full block
  its Claude command had), and the runtime contract's template.
  `/<persona>:start` asks with the decision prompt shape, which gained a
  **Session** item, at its entry and at each approval pause; Phase 7 and the
  founder and designer lifecycle finish state the landing or save step with
  its field after the footer (a designer lifecycle that has not converged, the
  step that resolves the flagged item); the owner-gate section says a gate's
  stop, which prints no footer, carries it (`same`), as do the confirmations
  of `/engineer:commit` and Phase 7 and the orchestrator plan's wait for
  approval or for the owner's decision on a conflict.
- **Filled from the one function.** `state.mjs session-advice --host
  <claude|codex> --input-file <advice.json> [--format text|json]`, read-only,
  in each persona and in the orchestrator (a COPIED
  `scripts/lib/session-advice.mjs`, held by the parity test), prints the
  field's two lines. Both CLIs call the same bridge,
  `sessionAdviceFromInput`, so their refusals agree. The input is a file the
  agent writes (ADR-0059): `command`, `resumes`, `needsConversation`,
  `backgroundTask`, `cleanSeam`, `checkout`; the checkout defaults to the one
  the command runs in. The fill block lives once per plugin, in
  `entry-routing-contract.md` § Session advice and the orchestrator's
  `session-handoff.md` § Session advice, with a private text directory it
  releases after the print, and a fallback line for a `state.mjs` that
  predates the subcommand (the rules are then applied by hand).
- **Never persisted (Decision 6, item 5).** A verb's phase note records the
  field as live ("live — printed at completion, not recorded"), and the
  completion output prints the computed lines in its place, so no workflow
  file holds a `same` true only for the session that wrote it.
- **What this slice refuses.** A context reading in the file (Decision 6,
  item 4: a reading is never read back from a file; the sensor is A3's) and
  `chainContinues` (no continuation runs before W1a, which passes it).
  The checkout default keeps a name's trailing spaces (only the line end
  is cut) and is asked of git only when the file names none.
- **A stop with no runnable step** names the command that resolves it: an
  owner decision, the verb whose step clears the gate, else
  `/<persona>:resume` (`/orchestrator:resume`; while `plan-conflict` is set,
  the consensus round's command), which re-enters with its next action
  naming the decision; engineer `done`, `/engineer:commit`; a founder or
  designer `commit`, `/<persona>:resume`, and `done`, `/<persona>:resume
  archive` (`start` refuses until the closed workflow is archived); an archived
  deliverable, the next deliverable's command with `cleanSeam`. Never
  `none`. The function is unchanged. A checkout whose name ends in a
  carriage return is refused (A1's path check), never silently shortened.
- **Tests.** The completion checker requires seven keys and the `new
  session:` line (`session` is left out of the prose re-enumeration rule, a
  plain word there); the orchestrator floor rose to 9 with approve required;
  each persona's start surfaces and prompt shape name the Session; the
  bridge is tested in process for every copy (a non-terminal owner-gate stop
  is `same` in each host's syntax), and each dispatcher once.

**Known limits.**
- `resumes` is a label: `/<persona>:resume` and `/orchestrator:resume` find
  the workflow by the branch of the checkout the new-session line names.
- A repeated `--input-file` or `--host`, the `--flag=value` spelling, and an
  unsupported text-file flag (read before the subcommand refuses it) behave
  as for every subcommand of the same parser; none is new here.
- [ADR-0043](../0043-founder-designer-footer-enablement.md) says the persona
  shape converges on "the ADR-0029 six-field proposal": the decision is the
  convergence on ADR-0029's proposal, which now has seven fields; ADR-0043 is
  not amended for the count.
- ADR-0029 moved to the ADR-0070 layout with its amendment of the same day
  (ADR-0070 item 7): its in-file amendments are folded into §Context, §3 and
  the References, and its records are in its new history file.
- `/<persona>:resume`'s next-verb recommendation carries no `session`
  field: resume is outside Decision 6, item 1's list.
- The completion output's session line is computed from the route the
  finalize will write. When the finalize changes it (settle records `failed`, a
  conflict's consensus command), the proposal printed after the last write
  governs (Decision 6, item 5).
- Landing stops of a continued chain belong to W1a and L2; the owner-run
  landing helper's own refusal is a script message, not a proposal.
- The orchestrator's terminal closes (`finalize`, `abort`, `done` on the last
  subtask) carry no hand-written proposal, as before; the footer reports
  them.
- No program checks that a proposal's field matches what the function would
  print; shape tests hold the template, and the fill block makes the
  function the path of least effort.

## Implementation note 2026-12-07 — the context sensor (A3-context-sensor)

Subtask A3-context-sensor of macro 13 (`macro-plan-20261206T135803Z-befc3c`)
settles Decision 6, item 4's mechanics, which the ADR left to the
implementation: the sensor, its threshold and its freshness.

- **Pulled, in the runtime.** `runtime:context reading --host <claude|codex>
  [--session-id <id>] [--format text|json]` (`plugins/runtime/scripts/lib/context-sensor.mjs`)
  computes the reading each time it is asked and stores nothing. The
  attention hooks play no part: the Stop hook fires at the end of a turn,
  after the boundary a continuation check reads, and a reading it pushed
  would have to be stored for a later reader, which item 4 rules out.
- **The reading.** On Claude, the newest record of the session transcript
  (`<CLAUDE_CONFIG_DIR or ~/.claude>/projects/*/<session id>.jsonl`) that is
  a main-conversation assistant response (not a sidechain, not synthetic):
  `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`, at
  its timestamp. Only complete records count; a malformed newest sample, an
  unparsable line before it or a compaction boundary after it makes the
  reading unavailable, so an older and larger count is never revived. The
  read is bounded (4 MiB of tail, once 16 MiB; at most 10000 project
  directories), through a no-follow, nonblocking handle of a regular file; a
  link or a FIFO is refused, and no path or transcript text is reported.
- **The threshold.** 0.7 of the context window, the ratio `context check`
  already advises a fresh or resumed session at (its `yellowAt` now imports
  it). The transcript does not record the window, so the operator declares
  it: `claude_context_window_tokens`, 1000 to 10000000, user-scope-only (a
  repo value is ignored and reported; an aliased user file counts as
  repo-side), read by its own loader so an invalid value disables nothing
  else. Undeclared or unreadable, the tokens are reported and nothing is
  judged. A session that switches between a 200k and a 1M window keeps being
  judged against the declared one: a documented limit (owner ruling of
  2026-12-07, over the peer's preference for a per-session window).
- **The freshness and the session.** A reading counts for 15 minutes after
  its timestamp (the shared 60-second skew allowed ahead), and only in the
  session that measured it: `measured_context`, the advice's input, is
  supplied only when the transcript read is the caller's own session
  (`CLAUDE_CODE_SESSION_ID`). `--session-id` naming another session is
  measured for diagnosis and never supplied. A row a forked session copied
  from its parent (`forkedFrom` set, or a `requestSessionId` other than its
  `sessionId`) is skipped as the parent's.
- **Codex.** No sensor: `reading --host codex` reports `host-unsupported`
  before reading anything, inherited Claude variables included, and the
  advice never cites the context there (AGENTS.md principle 5).
- **Not wired yet.** The `state.mjs session-advice` bridge still refuses a
  reading from its input file, and no caller passes one: by the owner's
  ruling of 2026-12-07, C2-continue-check wires the reading into the bridge
  and the continuation check (persona-pipeline and orchestrator packages),
  after this runtime release is installed on both hosts. Until then no
  proposal cites the context. The wiring computes the reading in process
  when it advises and never accepts `measured_context` from an input file or
  a pasted value: the command's printed reading lands in the session
  transcript, which a forked session copies.
- **Known limits.** A second, zeroed usage row the host may write for a
  response it already recorded makes the reading `invalid-sample` when it is
  newest (fail-closed; none in the 17723 assistant records measured on
  2026-12-07). Windows has no `O_NOFOLLOW`, so there the search's `lstat` is
  the only guard against a link; a link at the Claude config directory or its
  `projects` directory is followed, and a directory swapped between the
  search and the open is not guarded (both need write access to the
  operator's home). The home is `HOME`, else the platform's; an empty or
  relative one names no user layer and no transcript. A Windows path rooted
  on the current drive (`\\home`) counts as absolute there. Shared with every
  user-scope-only key, not this slice's: `runtime:settings` with an empty
  `HOME` plans its user target against the working directory, and a repo
  config replaced by a FIFO blocks every config loader. The binding is the
  record's `sessionId`, which a resumed session keeps (`claude -p --resume`,
  measured 2026-12-07); transcripts of Claude Code 2.1.332 also carry rows
  whose `session_id` differs after a resume. Should the environment name
  such an id, the reading is unavailable when no transcript bears it, and is
  that transcript's when one does (the id names another conversation's file,
  whose newest row the binding then reads).

## Implementation note 2026-12-08 — the direction approval and the within-direction mark (D1-direction-approval)

- **Writers.** `state.mjs direction-approve` records `direction_approval`
  and `direction-mark` records `compose_within_direction`, both engineer's
  (`commit_surface`; founder and designer refuse, their approvals
  unchanged) and both `plain` lane writers. Each writes its record and
  `updated_at` alone: no phase note and no `host_history` event, so the
  publication digest, and with it a fresh next-step detail, stays as it was,
  and either may follow the verb's terminal write. Neither rewrites the
  other record or replaces one this version cannot read (malformed or
  newer). `direction-context` prints what both are bound to; the runbook
  keeps that output as `context.json`, and each writer takes it
  (`--context-file`) and compares it under the workflow's lock with what
  the workflow holds: the workflow id, the decide result (note digest and
  run), the approval seen, and for a mark the plan digest and the latest
  `plan-verify` attempt. Anything recorded since refuses the write, so an
  answer or a judgment lands only on what it was given for, and a delayed
  answer never replaces an approval recorded after it was asked.
- **The binding.** The approval is bound to the latest note labelled
  `Phase 1: Decide (synthesized)` (decide's finalize label; start's Phase 1
  now records its decide result under it), by the digest of the note's text
  from its heading to the next `### Phase `, `### Resume`, `### [Peer] `
  or `### Owner gate resolved: ` heading or `<!-- agentic:` marker, its
  trailing blank lines dropped (a later write adds some). Its run is the latest
  `decide` row of `ensemble_results` when the note's first ensemble heading
  says one launched, else null (start's brainstorm runs record no `decide`
  row, so a start approval names none). The mark is bound to the latest
  note labelled
  `Phase 1: Compose (synthesized)` or `Phase 3: Plan (synthesized)`, a
  compose note whose synthesis heading names another profile than `plan`
  (a code compose shares the label) passed over, and reads the latest
  `plan-verify` attempt in ledger order. A later decide,
  plan or plan-verify attempt makes a record `not-current` in
  `directionBinding`, which C2 reads.
- **Refusals.** Both: a workflow of another persona, or another workflow
  than the context's. The approval: under an autopilot run, with an owner
  gate pending, with no decide note, a decide result or an approval recorded
  since. The mark: an approval, plan or plan-verify review recorded or
  settled since (the context keeps a digest of the latest attempt's entry),
  a mark recorded or withdrawn since (a digest of the stored record), a
  review attempts ledger this version cannot read (now, or when the context
  was read), a latest plan-verify attempt still open (a plan is judged after
  its review settled, so the attempt the mark names never changes its
  outcome later), an approval that is not
  current, a workflow not at a plan compose (compose with
  profile plan, or a start lifecycle's Phase 3), and `HIGH` with an owner
  judgment pending or, outside a start lifecycle, a next step not at
  `HIGH`. With no approval recorded the mark writes nothing; `NONE` (the
  owner decides) withdraws a mark recorded for the same plan and approval,
  so an earlier `HIGH` does not outlive a later judgment; the same judgment
  again writes nothing, whatever context it carries (a retry of a write that
  landed), once every check a new write makes has passed. A compose note's
  profile is read from its first `### Ensemble synthesis: compose` heading
  only (the launched or skipped heading before it names none), so an example
  quoted in a plan decides nothing. A closed attempt's entry may still gain
  fields after settlement (a snapshot tree backfilled); its digest then moves
  and a context read before it is refused, to be read again. A file flag given twice is refused, as the text-file
  flags are.
- **Runbooks.** The region `direction-approval` (engineer's reference
  `direction-approval.md`) reads the context into a private directory, and
  the recording block reads the digest or the approval id from the
  `context.json` it kept there, never a value copied by hand. Start's Phase 1
  and Phase 3, decide's Completion (and its conflict path, after the Owner
  selection step) and compose's Completion for the plan profile follow it.
  The lifecycle's note appends keep the verb its phase entry recorded (a
  second `--verb` would write a second run marker). On Codex,
  `$engineer:start` runs the same calls inline with `<plugin-root>` and
  `--host codex`.
- **Known limits.** A direct `$engineer:decide` or `$engineer:compose`
  mention on Codex writes no workflow state, so it records neither
  (`$engineer:start` records both). A note holding a line that begins with a
  boundary heading ends early at it; the runbooks tell the agent to write
  none (no record read on 2026-12-08 held one). The approval's run is the
  latest `decide` row, not one the note names (its heading names none): a
  decide run settled without its note pairs with the earlier note, and a row
  pruned between the context read and the write refuses the answer, which
  is asked again. A standalone decide asks after its last write, so the Stop hook may
  archive the workflow at the end of the asking turn when its other gates
  pass (HEAD moved since the baseline); the approval then has nowhere to
  land. A lifecycle note written while another workflow became active on
  the branch lands on that workflow (the writers' workflow check refuses the
  records themselves). Both are rare; the plan-verify round of 2026-12-08
  raised them. The mark's record digest is null both before any mark and
  after a withdrawal, so a judgment read before a mark that was then written
  and withdrawn still lands: three judgments of one plan in flight at once,
  rare, raised by the refine-verify round of 2026-12-08. On a decide
  conflict path the owner's selection precedes the decide note it approves,
  so the context is read after the answer; an approval another session wrote
  in that interval binds the earlier note and is not current once the new
  note is recorded.
