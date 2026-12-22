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

## Amendment 2026-12-08 — Decision 4, item 1: the count and writer built (B1)

Decision 4, item 1 read: "This needs an interactive round count and cap
writer, which today exist under autopilot only (new persisted state)." Slice
B1 built both, so the clause now says the slice builds them beside the
autopilot ones. The rule is unchanged; how it is built is the implementation
note below.

## Implementation note 2026-12-08 — the interactive critique cap (B1-critique-cap)

Decision 4, item 1. The plan this slice was composed from offered two
scopes; the owner confirmed **scope A**. B1 ships the count, the cap state,
the decision at the cap, its writer, the gate and the grant. The verbs'
calls to the writer come with slices W1a (engineer) and W1b (founder and
designer), so until then nothing runs it unprompted. Autopilot behaviour
is unchanged. With the level `off`, every writer here writes nothing new.

- **The level** (`lib/continuation-level.mjs`, each persona). A writer
  reads the effective level of the workflow's checkout from the runtime's
  `interactive-continue.mjs level` (found by `discover-runtime` at 0.106.0
  or newer, run as a child process) before it takes the workflow's lock.
  Each of these reads `off`, with its reason: a named autopilot run
  (`AGENTIC_AUTOPILOT`, which only `state.mjs` reads and passes in, so a
  persona with dispatch_target off keeps its rule that only `state.mjs`
  reads the variable), a caller that does not say, no checkout, no runtime, a run that fails or times
  out (30 s), and a report that is not JSON, names no level or does not say
  it succeeded (`ok` other than `true`). A report of `off` keeps its own
  reason. The read never throws.
- **The count** (`critique_rounds_interactive`, the shape the R1 amendment
  gave it). A settle counts a round only when all of these hold:
  - its phase is `critique` (a standalone critique and a lifecycle's review
    phase both settle with it);
  - it is a review;
  - its outcome is passed, concerns or conflict;
  - the level is on and no autopilot run is named;
  - its review attempt went from open to closed in this write
    (`stageReviewAttempt` recorded and changed, nothing kept).

  So a replay, a second concurrent settle or a settle whose result row
  retention pruned counts nothing more. The first count writes `since`. A
  count at the limit counts nothing (`past-cap`) until a grant raises it. A
  record this version cannot read is kept byte for byte, with a warning.
  `peer-runner settle` asks for the level only for a critique review with a
  counting outcome, and only of a `--repo-root` whose workflow homes hold the
  workflow and which has the workflow's branch checked out (a settle from
  another checkout, or from a linked worktree on another branch that sees
  the workflow through the shared state root, counts nothing; the commit
  checks that checkout's branch again under its lock, so a checkout that
  switched branch since counts nothing either), and prints
  `interactive_round`. A count the record could not hold is not counted,
  with a warning, and never stops the settle.
- **The decision at the cap** is one function, `capFindingsDecision`, read
  by the autopilot commit refusal (its messages unchanged) and by the new
  writer. It returns one of:
  - a gate, for an open CRITICAL or a protected finding;
  - a deferral, for an open MAJOR;
  - proceed;
  - one of three refusals: nothing it can vouch for, a run still pending, or
    findings it cannot judge;
  - `unjudged`, when no findings were read at all, which the autopilot
    refusal passes over (its locked write judges them).
- **The writer** (`state.mjs critique-cap-dispose`, `plain` lane, under the
  lock). It is refused under an autopilot run. It writes nothing with the
  level off. Before the lock it checks two things:
  - the caller names the attempt its settle closed (`--settled-run-id`, or
    `--attempt-id` for a no-run attempt);
  - `--repo-root` is a checkout whose workflow homes hold the workflow (each
    listed file taken where it lies, never through a link of its own, so a
    link in one checkout's home to another's workflow holds nothing). The
    level is read from that checkout, so another checkout decides nothing
    for it.

  Under the lock it requires, in this order:
  - the checkout on the workflow's branch (when the workflow records one; a
    branch git cannot tell is refused);
  - a count it can read. Below the cap a persona with dispatch_target off
    returns `below-cap` here, writing nothing, before any check below;
  - the verb to be critique;
  - the attempt named to be the critique attempt listed last, and closed.
    A call whose attempt has a later one after it is stale, so findings are
    never bound to another session's review;
  - no other critique run pending;
  - then a `critique-cap` gate already set at the cap returns `already`;
  - then a conflict returns `conflict` and writes nothing, with its
    `peer-conflict` gate pending or no gate, so it keeps the route it has;
  - no other owner gate pending;
  - an attempt that vouches for a review (`critiqueAttemptVouches`, the rule
    the reader applies: a launched run synthesized, or a no-run attempt
    `local-only` by design). One that reviewed nothing (a failed or empty
    peer run, a no-run attempt for another reason) records nothing below the
    cap and is refused at it, as the autopilot cap refuses it.

  A review settled past the cap (not counted) is judged like any other: it
  is the latest.

  The findings come from the findings file a code critique wrote
  (`--findings-file`). A findings file beside this critique's review ledger
  is refused, and a review ledger it cannot read refuses a disposition not
  already recorded, a file given or not (a call that finds its attempt
  disposed returns before the ledger is read). With no file they come from the ledger generation this
  attempt closed: opened after the critique attempt listed before it, and
  opened and closed around this attempt's registration
  (`ledgerGenerationOf`, the autopilot path's rule). A retry that reuses an
  earlier attempt's generation binds none.

  The same attempt's outcome recorded again writes nothing (`already`); another
  findings file for it is refused where a record holds its digest. Founder
  and designer, with no record, find the note naming the attempt at the head
  of its section, outside fenced code blocks (`Critique attempt <id> disposed at the interactive cap`,
  with the findings file's digest when one was given) and write nothing
  more; another findings file is refused.

  What the writer does below the cap: with dispatch_target on it records the
  round's outcome in `critique_outcome`, with no note, so a finding a findings
  file flagged, or a CRITICAL it listed, stays protected in the rounds after
  (C2-F1, C3-F1). Founder and designer write nothing there.

  At the cap, a findings file is first checked against the marks the
  earlier rounds left (a protected finding left out, or restated plain and
  deferred, is refused), whatever the decision, so a gate never stands on
  findings that dropped one. Then:
  - **Gate**: sets `critique-cap` (anchor `critique-cap`) with a
    `### Critique cap reached` note naming the findings (the CRITICAL ids
    and the protected ones), and retires a
    consensus task the gate replaces. With dispatch_target on, the same
    write records the round's outcome in `critique_outcome`, so the marks
    this round left (a CRITICAL it found, a flag) stay protected in the
    rounds a grant opens, and a retry finds the record. A record over its
    size cap is left out there: the gate is set without it. The note opens with `Critique attempt
    <id> judged at the interactive cap.`: a second call, with the gate still
    standing, after the owner cleared it, or below the cap a grant raised,
    finds the note and writes nothing, so a rerun never undoes the owner's
    decision. Notes are read outside fenced code blocks; a fence an earlier
    note never closed hides nothing after it.
  - **Deferral**: refused with nothing written. Each open MAJOR must be
    deferred first, in the findings file, or for a document by the review
    ledger's close.
  - **Proceed**: records the critique's outcome in `critique_outcome` (its
    round and limit from the count, `review_attempt` the attempt named,
    `since` from the attempt listed before it; a ledger-sourced record
    carries the protection marks an earlier round's findings file left, as
    the autopilot record does) and a
    `### Critique cap: known limits recorded` note. Phase 7 and the landing
    read that record already, so the commit body and the pull request list
    the limits with no new reader. Founder and designer do not carry
    `critique_outcome` (dispatch_target), and have no commit: the note is
    their list.
- **The gate and the grant.** Founder and designer may set `critique-cap`
  only on an interactive count at its cap, or one that cannot be read
  (which reads as a stop). Engineer's check stays as it
  was. Clearing `critique-cap` with another round (or `peer-conflict` on a
  critique) at the interactive cap needs `--grant-critique-rounds`. The
  grant raises the interactive limit to the rounds counted plus the grant,
  never lower than it was and never past 64 (`INTERACTIVE_CRITIQUE_LIMIT_MAX`:
  64 counted entries of the longest attempt ids fit the record's size cap,
  so a later count's write never fails on it). When the interactive count
  is at its cap and the autopilot count has not reached its own, the grant
  leaves the autopilot limit as it is. Otherwise engineer's autopilot grant
  works as before C176 made it (the limit becomes the rounds counted plus
  the grant). A grant with neither an autopilot cap (dispatch_target) nor an
  interactive count at its cap is refused. An interactive count that cannot
  be read stops a clear that starts another round; a clear that accepts the
  findings (the next step commit or done) goes through.
- **The plan-verify round of 2026-12-08** (Codex) raised twelve points.
  These were fixed:
  - findings bound to whichever attempt was latest;
  - a document ledger not tied to its attempt, and a findings file beside it;
  - a call stranded by a review settled past the cap;
  - protection marks lost between interactive rounds;
  - an unchecked checkout;
  - a relative checkout;
  - a grant that could outgrow the record;
  - a retried call writing a second note.

  The rest are the last four known limits below.
- **The critique round of 2026-12-08** (Codex and two local reviewers)
  raised five MAJOR and eight MINOR points. These were fixed:
  - an outcome recorded for an attempt that reviewed nothing, which the
    reader then took as unreviewed (C1-F1);
  - a settle from another checkout reading that checkout's level (C1-F3);
  - a grant ceiling of 100 that longest-form ids overflow (C1-F4);
  - the phase guard on counting, untested (C1-F5);
  - founder and designer writing a second note on a retry (C1-F6);
  - documents that said more than the code (C1-F7);
  - a gate note that named no CRITICAL id (C1-F8);
  - a conflict refused because its own gate was pending (C1-F9);
  - the refusals and the no-run path, untested (C1-F10).

  C1-F2, C1-F11, C1-F12 and C1-F13 are known limits below. The refine's
  verification (Codex) found three more, fixed: a linked worktree on
  another branch counting with its own level, a note matched anywhere in the
  body, and a conflict passing another pending owner gate.
- **The critique round 2 of 2026-12-08** (Codex and a local reviewer) raised
  five MAJOR and six MINOR points. All are fixed but one MINOR, recorded
  as a known limit below (a conflict carries no marks):
  - a gate written before the earlier rounds' protected findings were
    checked;
  - an unreadable ledger passed over when a findings file was given;
  - a note quoted whole in a fenced block taken for the note;
  - a branch switch during settle's level read;
  - a branch git cannot tell let through;
  - a stale call answered `already` by a standing gate;
  - a ledger-sourced record that dropped the marks the autopilot record
    carries. C1-F11 as first recorded called that shared; it was not;
  - a rerun after the owner cleared the gate setting it again (the gate
    note now names its attempt);
  - a checkout or workflow named through a link refused or not counted
    (paths are compared as real paths, and the writer locks and writes the
    workflow's real path);
  - documents that said more than the code about the clear and the gate.

  The refine's verification (Codex) then found four more, fixed: a retry
  after a grant re-judging an attempt already gated, an unclosed fence
  hiding the gate note, the lock and ledger taking a link's spelling of the
  workflow path, and settle's branch check made before the commit's lock.
- **The critique round 3 of 2026-12-08** (Codex and a local reviewer) raised
  three MAJOR and four MINOR points:
  - the gate's write recorded no outcome, so a CRITICAL the gated round found
    could be left out after a grant (both reviewers). Fixed: the gate
    records it;
  - a link in another checkout's workflow home admitted that checkout.
    Fixed: listed files are taken where they lie;
  - a later fence closing a fence an earlier note left open could hide the
    founder and designer note. Engineer now rests on the record; for the
    note it is a known limit below;
  - the branch compared trimmed in one place and not in the other (fixed:
    one comparison);
  - the founder and designer help hid the writer and the grant (fixed);
  - a level report with `ok` missing or not `true` (fixed: refused);
  - founder and designer carrying no marks between rounds, a known limit
    below.

  The refine's verification (Codex) confirmed the owner's acceptance path
  through a real Phase 7 commit. It found a record over its size cap
  blocking the gate (fixed: the gate is set without it). It also found two
  more, recorded as known limits below: a document round after a grant, and
  a linked workflow home.
- **Known limits.**
  - A document critique's at-cap deferral in `critique-close` stays
    autopilot-only (C4-F4). Interactively, a document at the cap with an
    open MAJOR is therefore refused by the writer until the ledger defers it.
    The close's protection of a finding a full review omits at the cap is
    autopilot-only for the same reason. So after a grant, a document round
    that omits the CRITICAL the gated round found reads it resolved. W1a
    wires both with the verb's call.
  - The writer reads the level once, before the lock. A setting changed
    between that read and the write is read on the next call.
  - The count trusts the settle's phase label, as the autopilot count does.
  - The count outlives the setting. A workflow that reached its interactive
    cap and then had continuation turned off still asks for a grant to
    start another round from `critique-cap` or a critique's `peer-conflict`,
    and founder and designer can still set `critique-cap` on that count.
    The grant is the exit. The clear reads no level, as it takes no
    checkout.
  - A replay counts as a fresh close once both its result row and its
    attempt entry have been pruned while its peer ledger survives. An
    attempt settled with the level off, or past the cap, has no id in the
    count, so a replay of it after continuation is turned on or a grant
    raises the limit can take a round. This takes retention pruning of
    the attempts as well, which is rare.
  - One grant moves both limits when a workflow has reached both its
    autopilot and its interactive cap. An unreadable interactive count stops
    the clear of an autopilot `critique-cap` too. Gates carry no
    provenance, and both cases take one workflow run both ways.
  - An older persona writer settles a critique without counting it, and
    keeps the count as it was. During a rolling upgrade or a rollback, the
    count can understate the rounds run. An older persona clears a
    `critique-cap` gate the interactive count set without the grant, since
    it knows the gate but not the count (C1-F13): the same mixed-version
    case.
  - Nothing ties a review attempt to the critique run that dispatched it:
    the body's critique-run markers carry no time and the released attempt
    schema no run. A disposition run by hand for an earlier critique's
    attempt after the next critique's Phase 0 (that attempt still the latest,
    and never disposed, as after a `critique-cap` gate the owner cleared)
    records it under the new run (C1-F2). The same holds for a call whose
    level read, before the lock, a next critique's Phase 0 overtakes, which
    takes two sessions on one workflow. The verbs' runbooks call the writer
    in the finalize that settled the attempt, so a stale hand call or such a
    race reaches it; the autopilot path, whose run begins with its own
    record, is unaffected.
  - Founder and designer record no outcome (dispatch_target), so nothing
    carries a round's marks to the next: a CRITICAL or a flagged finding
    listed below the cap and left out at it is not refused, and a MAJOR
    that came back after a refine is not marked recurring, so it may be
    deferred where engineer would gate. Their idempotence rests on the note,
    read outside fenced code blocks: an earlier note's unclosed fence that a
    later fence then closes can hide it, which takes hand-written fences in
    phase notes.
  - A workflow home that is itself a link into another checkout's state is
    that checkout's home too: both checkouts hold its workflows, and either
    one's level decides for them. Membership follows a home directory's
    link (its real path), and only a file's own link is never followed.
  - A conflict writes nothing, below the cap too, so a CRITICAL or a
    flagged finding its findings file listed is not carried as protected
    into the rounds after. The conflict's consensus route decides it first.
  - A record whose limit was written past 64 by hand can hold fewer counted
    entries than its limit once long attempt ids fill it: the next count is
    not recorded, with a warning, and the cap is not reached. No writer
    grants past 64.
  - The interactive writer applies the shared rules of the autopilot path as
    they are: a ledger-sourced judgement carries the protection marks a code
    critique's findings file left but does not check the ledger's findings
    against them, so a deliverable that turns from code to a document is
    judged by the ledger alone (C1-F11); and a MAJOR listed open
    by two critique runs with no refine between them reads as recurring
    (C4-F2's rule, C1-F12), which sends it to the gate rather than a
    deferral. Both are as rare here as there, and are left to the shared
    rule's owner.

## Amendment 2026-12-09 — Decision 4, item 3: the claim built (B2)

Decision 4, item 3 named the claim's executor as "the session and process"
with no word on a host where no such process can be verified, and said the
workflow's revision is a whole number read as 0 when absent, without saying
which writes move it. Slice B2 built the claim and the revision, and the
owner chose (2026-12-09, decision 1, option A) that a host with no
verifiable executor takes no claim. Two rules now stand in the Decision
text:

- every write of a workflow or macro record moves `revision` on by one, but
  a snapshot (the Stop and pre-compact hooks' `snapshot`, no change) and the
  archive's mark-only write, which keep it; and
- on Codex no process that outlives the step can be verified, so no claim
  is taken there and a continued step stops before it, an honest limit
  (principle 5) until a claim kind of its own is designed.

How it is built is the implementation note below.

## Implementation note 2026-12-09 — the continued-step claim (B2-step-claim)

Decision 4, item 3. The owner confirmed the Codex limit (option A) and a
budget default of 20. B2 ships the revision writer, the budget's declared
default, the claim's reducer, its resolvers and its CLI in every persona and
the orchestrator. Nothing calls the CLI yet: the continue check (C2) and the
verbs' first writes (C1) do, so until then nothing runs it unprompted.
Autopilot behaviour is unchanged. With the level `off`, nothing new is
written but the revision.

- **The revision** (`bumpRevision`, each `state.mjs`). Every write moves it
  on by one, from 1 at the creation: in a persona through `workflowText`
  (and `createWorkflow`), in the orchestrator through `revisedText` at each
  of its fifteen write sites. A snapshot and the archive's mark-only write
  keep it, with `{ keepRevision: true }` in a persona; the archive's
  destination moves it. A revision at the largest safe integer refuses the
  write, nothing written. The assembly of a record that is read back (the
  forward-compatibility readers, `assembleWorkflowFile` itself) moves
  nothing.
- **The budget's default.** The runtime declares it: `interactive-continue
  level` reports `step_budget` (20, `INTERACTIVE_CONTINUE_STEP_BUDGET`) with
  every level; the off report of an override or an unresolved checkout
  declares none. A persona's `resolveContinuationLevel` returns it as
  `stepBudget` when it is a whole number from 1 to 64, else null. The floor
  stays 0.106.0: only opening a budget needs the declaration, and a runtime
  without it refuses that (`budget-undeclared`), never a step under a budget
  already open. The longest chain the ADR's examples describe takes about
  eighteen steps.
- **The reducer** (`continuation-records.mjs`, pure; `takeClaim`,
  `releaseClaim`, `openOwnerBudget`, `abandonClaim`, `claimState`,
  `sameExecutor`, `progressEqual`). A step is its transition and the next
  step it was taken for. A held claim keeps every other executor out while
  its executor is live or cannot be judged (`held`). Its own executor asking
  again for the same step gets it back (`replay`, nothing written) only
  while nothing was written since the claim (the revision is the claim's):
  the retry of a take whose answer was lost. Once the workflow moved on, the
  same request is another agent of the one session, which shares its
  executor, and is `held`; for another step it is `release-first`. Once
  the executor is gone the same step is taken over with a new id in the same
  slot, the old id ended `abandoned`, so the old executor's late release
  changes nothing (it reads its claim's end, `abandoned`). A pending peer
  run, or a fact git cannot read, keeps every step out, a replay and the
  interrupted step's rerun included, until it is settled; a marked commit
  admits the commit step alone (a commit transition, `commit` or
  `commit:<…>`, to a commit next step), whatever claim stands, since only
  its recovery records it (`reconcile-first`, nothing written). C2 names
  the commit step's transition so.
  The facts are read on the workflow on every take, a claim held or not, so
  an abandoned claim or a step run outside the chain hides nothing.
  `used == limit` stops a new step but never the one holding the last slot.
  A chain whose last claim ended `stopped` (a no-progress stop included)
  takes no new step (`chain-stopped`) until the owner opens a new budget.
  Which budget a stop ended in is read from the budget's count, never the
  clock: a claim is held only with a slot of its budget used, and a new
  budget has none. A release is fenced by the claim id
  and the executor; a `done` whose next step, tree and evidence digest are
  what the claim recorded before is recorded `stopped` (no progress). A
  release repeated replays its recorded outcome while `last` names it, a
  later claim held or not, and an `abandon` repeated replays too. The
  owner's `open` writes a new budget only after a stop (none, used up, or
  the last claim stopped or abandoned in the budget now open), never over
  a held claim, and touches nothing but this record: ADR-0073's refine runs
  are their own; a retry of it finds the budget it opened unused and keeps
  it. `abandon` ends a claim whose executor is gone or cannot be judged,
  never one still running (`held`). An archive ends a claim still held in
  the archived copy, as `abandoned`: no release reaches an archived file.
  An unreadable record stops every operation and is never replaced.
- **The executor** (`lib/continue-claim.mjs`, each persona, copied to the
  orchestrator). On Claude Code it is `CLAUDE_CODE_SESSION_ID` and
  `CLAUDE_PID`, which must be an ancestor of the CLI's process with the
  start time its fingerprint reads, the fingerprint carrying the clock it
  was read in. Anything else is `executor-unknown` and no claim is taken; on
  Codex it always is (the amendment above). The fingerprint is recorded
  sealed (`sealFingerprint`): the start time and clock, every command line
  as its sha256 and, on macOS, the start ps printed in the caller's locale as
  its sha256 too (it holds the whole line when its date does not split off),
  never a line itself, which may carry a prompt; the C-locale start of the
  pinned reading is kept, as the comparison reads it. An executor whose
  fingerprint no later reader could compare (none, no clock, a macOS reading
  without its pinned form) is `executor-unknown`. Two executors are one
  only in one clock, but for two macOS clocks, whose boot time moves when the
  wall clock is set; two macOS readings are one process by their pinned
  start, since a process may rewrite the command line ps shows. Liveness: `gone` when a Linux boot id differs (the
  machine booted since), no process has the pid, or another one does
  (another sealed fingerprint); `live` on a matching one; `unknown`
  otherwise, which holds: a reader in another pid or time namespace than the
  one recorded (a pid there names another process, a start time there is
  offset), a clock or fingerprint it cannot read. On macOS the process's own
  start, read at its fork, decides in place of the boot time: another start
  is `gone`, the same start under another command line `unknown`.
- **The facts to reconcile** (`reconcileFacts`). A pending peer run on the
  workflow (settled from its ledger through the verb's own settle), and, in
  a persona, the commits in baseline..HEAD whose `Workflow-ID` trailer is
  exactly the workflow's id, of a workflow not yet terminal (Phase 7's
  recovery records them), listed by hash; git that cannot say (a baseline
  that is no commit, a tree included, or a HEAD it cannot read, even under a
  zero baseline) leaves them open. `release` and `abandon` read none: they
  end a claim whatever was left, and the next take reads them. A macro commits nothing of
  its own, so only its pending runs count; an interrupted dispatch is
  reconciled by its own rerun, `/orchestrator:next`'s re-attach. A remote
  write is a `land` step's, which slice L1a reconciles.
- **The evidence digest** (`evidenceDigest`): sha256 over the phase, the
  terminal marker, HEAD, the pending runs, the latest usable review attempt,
  read by the ledger's own decoder (a closed `passed`, `concerns` or
  `conflict`: its id, type, outcome and tree; an attempt failed, degraded,
  unavailable, malformed, superseded, skipped, for whatever reason, since a
  skip records no review of its own, or still open is no evidence, and a
  compaction that drops older attempts while the latest usable one stays
  moves nothing), the committed comparison recorded for HEAD, read by the
  bindings' own decoder (its state, tree, manifest and whether the owner
  accepted it: a new comparison, or a change to one, is progress)
  and, for a macro, each
  subtask's status and commit. The claim's `before.tree` is the working
  tree as a review capture takes it (`captureWorkingTree`, which writes its
  blobs to the repository's object store as every capture does). A ledger or
  bindings document its decoder refuses gives no digest (null), and a step
  whose evidence could not be read, before or after it, shows no progress
  (`progressEqual`): it stops.
- **The CLI** (`state.mjs continue-claim --op take|release|open|abandon|status
  --workflow-path <p> --host <h> --repo-root <checkout>`, `plain` lane, in
  every persona and the orchestrator). Refused under an autopilot run. The
  checkout must hold the workflow (and, for a persona, have its branch
  checked out; a macro spans its subtasks' branches). `take` needs
  `--transition`, `--expect-revision` and `--expect-digest`, the revision
  and publication digest the check read, and compares both under the lock;
  it returns the claim id and the revision its write gave, which the claim
  records. `release` needs `--claim-id` and `--outcome`; it reads the tree
  only for a `done`, and one it cannot read (an unmerged index) still ends
  the claim; a `take` whose tree cannot be captured stops
  (`tree-unreadable`). `take` and `open`
  read the level (off writes nothing, `off`); `release`, `abandon` and
  `status` read none, so a step taken before a rollback still ends. A write
  changes the claim record and the revision only, so a fresh detail stays
  fresh, and refuses a write that grows the claim record, or leaves a claim
  held, when the frontmatter as written would pass 256 KiB, since an entry
  brief that cannot read the file cannot see the claim (a release or an
  abandon that ends the claim always lands, whatever the rewrite of other
  fields adds). The answer is JSON;
  the exit is 0 when the step goes on and 2 at a stop, a release that ended
  its step other than `done` included (a no-progress stop, `stopped`,
  `abandoned`, and a replay of one). The orchestrator gained
  the macro's `publicationDigest`, computed as the persona's.

**For C1 and C2.** The check reads `revision` and `publicationDigest` and
passes both to `take`; `status` (and `claimState`) gives it the budget left,
the held claim with its liveness, and the facts. A verb's first write after
its claim compares the revision the claim returned. A continued step ends
its claim with `release` on every path, `done` on success.

**Limits.**

- A claim whose executor cannot be judged (no fingerprint, a reader in
  another pid namespace) holds until its process is gone, and the owner's
  `abandon` is the way out.
- A peer run whose `pending_ensemble` registration failed (the runner goes
  on and records it in its ledger only) is no fact here: the facts read the
  workflow, not the ledger. The verb's own settle still finds it.
- The orchestrator's runtime resolver gates on the runtime's version alone
  (the floor 0.106.0 ships `interactive-continue.mjs`), not on the file;
  a runtime past the floor that lacks it reads as level `off`.
- A release after its step archived the workflow is refused (the path is no
  longer active); the archive has already ended the claim.
- The tree capture stages into a private index of its own, so a configured
  clean filter runs on it, as on every review capture.
- The tree is captured before the lock, so a file written between the
  capture and the claim is counted as the step's own progress; the revision
  and digest compare covers the workflow, not the tree.
- `abandon` and `open` are the owner's commands by the runbook that calls
  them; the CLI cannot tell who typed them.
- Live means the session's host process runs: a step interrupted inside a
  session that stays open (Esc mid-step) holds its claim until that session
  releases it or ends, and `abandon` refuses it meanwhile.
- A fact git cannot read (a baseline that is no commit, a broken HEAD) keeps
  every step out until the checkout or the workflow's baseline is repaired;
  no owner command overrides it.
- Two agents of one session are one executor. Both asking for the same
  step before the workflow is written get the claim (`replay`), and may
  both edit files before either writes it; either's release ends the claim.
  A continued step is driven by the session's main agent, so this needs a
  subagent running `continue-claim` itself, which no runbook does; C1's
  first write, comparing the revision the claim returned, narrows it.
- A step whose only new evidence is an older attempt closed in place, while
  a later usable attempt stands, reads no progress and stops (the safe way).
  A ledger compaction that drops the only usable attempt, which needs a
  ledger at its byte bound holding one usable attempt among attempts of no
  evidence, reads as progress; the budget still bounds the chain.
- A release repeated replays what `last` recorded without the executor
  check (nothing is written): another session naming an ended claim's id
  reads its outcome.
- A macOS executor is told by its process's start second and sealed command
  line: after a reboot, a pid reused by the same command started in the same
  second would read `live`. A Linux clock read on macOS, or the other way,
  reads `unknown`.

## Amendment 2026-12-10 — Decision 5, item 2: the first write and the detail built (C1)

Decision 5, item 2 said the next step's first write refuses when the
workflow's revision moved since the check read it, and that the typed
arguments are recorded beside the next step, without naming the writes
that compare, what else they compare, or where the arguments come from.
Slice C1 built both, and the owner chose (2026-12-10) the commit's
projection in this slice (O1, option A), no arguments for a decide whose
options fit none of the keys (O2, option A), and one release whose runbook
guard probes the very `state.mjs` it calls (O3, option A). Three rules now
stand in the Decision text:

- the first write compares the publication digest as well as the revision,
  so a write of an older release, which moves no revision, is caught; the
  writes that compare are named (a continued verb's Phase 0 `append`,
  `awaiting-owner-clear`, the archive, the checked archive of item 3 among
  them, Phase 7's execute on both its paths and its close; the orchestrator's `subtask-update`, `set-terminal` and
  the read-only `basis-check`), each refusing with exit 11 and nothing
  written;
- the commit's admission compares a projection, the staging set with the
  tree a commit of it would leave, which Phase 7's plan reports; and
- the arguments are `next-step.json`, which the agent writes; a write with
  none records none for a verb or `done`, and a decide whose options fit no
  key records none, so the check stops there (docket item C204 names it).

How it is built is the implementation note below.

## Implementation note 2026-12-10 — the boundary records (C1-boundary-records)

Decision 5, items 2 and 3. Nothing passes the compare's flags yet: the
continue check (C2) and the runbooks that call it (W1) do, so until then the
compare runs only when asked. The detail is recorded from this release on,
by every writer of a next step, interactively and under autopilot.

- **The detail on every writer** (`state.mjs`, each persona). The write that
  records `next_step_*` records `next_step_detail` in its final
  serialization (`workflowText`), so its `published_digest` is the digest of
  the record as it reads back: `finish-verb` in each of its forms (the verify
  request, the owner gate, the autopilot form, the terminal write), `append`
  and `awaiting-owner-clear` given a next step. A verb or `done` takes its
  arguments and rationale from `next-step.json` only; with none it records
  no detail, and the companions an earlier write left are removed with the
  next step they described. Any other kind records no arguments. The session
  advice of Decision 6 is the detail's `session` (`either`, or null under a
  pending peer run, an owner gate or an owner decision). A detail that would
  push the frontmatter past what a reader takes refuses the write, nothing
  written.
- **The file and its check.** `next-step-detail-check` (read-only) holds the
  file to the rules the write applies (strict UTF-8, no BOM or NUL, exactly
  `{args, rationale}`, at most 16 KiB, the arguments valid for the next step
  and the persona's profiles) and prints its sha256; the write is given the
  file with that digest (`--next-step-detail-file`,
  `--next-step-detail-sha256`, together) and refuses a file changed since.
  The finalize blocks run the check before their first write (before
  `critique-outcome-check`, which writes, in the consensus variant), under a
  guard that probes the same `state.mjs` they call, and pass the file to
  the verb form's last write; an owner gate and the verify form take none,
  and refuse a file there. Not converged, the convergent finalize records
  the file for `RESOLVE_VERB`, the verb its last write names. The decide
  owner selection passes it to its clear and its terminal write. A conflict
  ignores the file, a malformed one included, so it still reaches its gate.
- **The first write's basis** (`--expect-revision`, `--expect-digest`,
  together; `BasisMovedError`, exit 11). Compared right after the parse,
  inside the lock: `appendPhase`, `clearAwaitingOwner`, `archiveWorkflow`
  (a source gone, before or after the lock, or before a closing
  operation's read, is refused, never a quiet no-op), `beginCommit` and
  `setTerminal` for the close. The checked archive of Decision 5, item 3
  (`stop-archive`, the Stop gates) takes it too: given one it writes no
  snapshot, compares the record as read before its gates and again on the
  locked source, and refuses a moved or gone one with exit 11; the Stop hook
  passes none. Phase 7's execute, close and autopilot modes also read it
  once before anything else, so a basis that moved, or a gate set since, is
  refused before the review admission, which may fetch; the autopilot mode's
  staging-set gate, its own first write, compares it in the lock and records
  the gate's detail. Given a basis, Phase 7 takes no optional git lock, so
  its scans before the compare leave the index's bytes as they were. The CLI
  prints `basis_checked: true` when the first write compared the basis
  (taken from that write, not from the flags), which an older release,
  ignoring the flags, never prints. `set-terminal` given a next step
  records its detail too. The orchestrator's `updateSubtask` and
  `setMacroTerminal` compare it the same way, over the macro's digest, and
  `basis-check` reads it under the macro's lock.
- **The projection** (`commitProjection`): sha256 over the canonical JSON of
  the sorted staging set and the tree `projectedTree` computes. Phase 7's
  plan reports it as `projected` (null with `projected_reason` when the tree
  cannot be projected); execute, given `--expect-projection`, takes the
  projection just before `beginCommit`'s lock (staging into a temporary
  index can take long) and compares it inside, after the basis, refusing
  `projection-moved`, or `projection-unavailable` when the tree gives none.
  The result's `projection_checked` says whether a commit's admission
  compared it: a close and the staging-set gate commit nothing, take the
  flag and report false. Beside `--include-extra` it is refused before
  anything: plan projects no extra, and a staging set the owner widened is
  no continued commit.
- **The close reason.** `setTerminal` reads, under its lock, the rationale of
  a fresh `done` detail; Phase 7's close reports it as `close_reason` (null
  when stale or absent), the reason `done --no-commit` takes.

Known limits (principle 5): the driver's verify pass records no detail for
its `on_pass`; the writes that record the verb resolving an unconverged item
in the refine owner decision and at the start lifecycle's end, and the
refine owner decision's fix clear, record none, the next step there being a
placeholder the agent fills in; a conflict records none. Each stops the
continue check, which is the safe side. A Codex skill follows its command's
blocks. "Nothing written" is the workflow, the index and HEAD: a refusal
inside the lock leaves an operation's transport file as any refusal there
does (a rerun continues it), and the projection may leave unreferenced git
objects. The projection guards the interval from the plan to the moment
execute takes it, just before the commit's admission (the workflow's lock
guards the workflow, not the tree, so no lock holds the tree still after
it): an edit to a staged path after that moment, while the commit waits for
the lock or while its loop stages, lands, as it always could, and the
result still reports `projection_checked: true`, the comparison it made; the continued chain drives Phase 7
itself, so only an edit outside it, during the commit, reaches that. The detail's check reads the file, not the workflow, so a detail
that fits the file's limit but would carry a frontmatter already near its
bound past it refuses at the last write, after settle and the phase note
landed; the rerun with a shorter file finishes it.

## Implementation note 2026-12-10 — the continue check (C2-continue-check)

Slice C2 built Decision 5, items 1 and 2 (the check, the input at each
boundary) and the stops of Decision 2, read-only, in each persona's
`state.mjs` (generated from `persona-pipeline/`) and the orchestrator's.
The owner chose (2026-12-10) the start lifecycle's edges declared in
`persona.json` (O1, option A), the commit boundary's read-only Phase 7 facts
in this slice with the review binding's comparison left to V1 (O2,
option A), and an orchestrator check that never continues in this release
(O3, option A).

- **One decision, one gatherer.** `lib/continue-check.mjs` holds the closed
  sets and the decision, pure: `RULE_ORDER` (21 rules, the first that stops
  wins), `REASONS` (41: `admitted` and 40 stops), `TRANSITION_KINDS` (the
  Decision's list), `PERSONA_BOUNDARIES` (`verb`, `start-phase`,
  `plan-approval`, `commit`, `close`, `archive`, `close-done`, `land`) and
  `MACRO_BOUNDARIES` (`macro-plan`, `macro-approve`, `macro-next`,
  `macro-done`). `state.mjs continueCheck` gathers the facts from one parsed
  snapshot of the workflow, writing nothing (no lock, no workflow write, no
  temporary index; the CLI sets `GIT_OPTIONAL_LOCKS=0`, so no index refresh
  either). Its git reads run with no optional lock, no lazy fetch and
  `core.fsmonitor` off (the last through `GIT_CONFIG_PARAMETERS`); the level
  reads the caller's environment with the first two only, since the
  runtime's `level` reads a `GIT_CONFIG_PARAMETERS` it was not given by the
  caller as a checkout override, and so off (critique 3 of C2, C3-F1). The
  caller's environment is the one it passed, unless that is the live
  `process.env` (or none), which an overlapping check may have changed: then
  a copy with the values the first overlapping check found put back
  (`callerEnvironment`, shared with the orchestrator's check). On Claude a
  check that read no claim, or whose claim read threw, stops `unreadable`. The orchestrator copies the library byte for byte below a
  three-line header.
- **The answer.** One JSON object: `v` (1), `decision`, `reason`,
  `transition`, `boundary`, `invocation` (the command as `<plugin>:<verb>`
  and its arguments as data, or null), `next_command` (the invocation in
  the host's syntax, null past 512 characters or with a control character,
  where `resume_command` stands for it), `resume_command`,
  `session_advice` (Decision 6, computed in process), `revision` and
  `digest` (the basis a claim's take and the next step's first write
  compare), `evidence` and `detail` (its message, an owner gate, the
  consensus proposal of a conflict, the sensor's outcome). Exit 0 continue,
  2 stop, 1 an error, which prints no JSON. The decision is the first
  stop's; the session advice reads the first stop about the workflow,
  passing over the level off, the host, the claim's budget and executor and
  the context reading, which say only whether a continuation can run here
  (a claim another session holds, a chain stopped, a reconcile the take asks
  for and a claim the take cannot read stay stops about the workflow): an owner's judgment
  behind them (the level is off by default) still keeps the conversation
  that met it, its gate in `detail`, and the end of a deliverable or a
  ready archive behind them is still a clean seam (critique 2 of C2, C2-F1), while a step not
  complete or a proposal below HIGH decides the advice as it does the
  decision (its refine-verify). An owner gate, an owner decision or a
  conflict a record states outright stays the advice's beside an unreadable
  fact (an ensemble list at its cap), Phase 7's questions to the owner (the
  staging set, a subject the rule leaves open) keep the conversation, and
  the archive's ready seam stands only where no stop about the workflow
  does.
- **Under an autopilot run** (a non-empty `AGENTIC_AUTOPILOT`) the answer is
  `stop`/`autopilot` before anything is read: the checkout, the level, an
  input file, the sensor.
- **A parse that classifies.** The strict reader runs first; where it
  refuses, a parse without the schema's checks (`parseWorkflowFile(text,
  { validate: false })`, used by nothing that writes) tells a gate this
  version does not know (`owner-gate`) and a next step kind it does not know
  (`next-step-unrecognized`) from anything else (`unreadable`).
- **The verb boundary** reads the terminal marker, the fresh next step and
  its detail (`argument-missing` for a verb or `done` with none, `stale` for
  a commit with none, since its freshness cannot be shown), the confidence,
  a synthesis conflict of the verb's own phase not resolved by a later
  detail, pending peer runs, the macro's holds, and for the step proposed:
  the critique cap (a critique), an open CRITICAL in the current critique
  outcome (leaving a critique for anything but refine; an outcome that is not
  the current critique's is `unreadable`), the refine record (an open pass,
  a run still open where the step leaves refine, an incomplete end with no
  critique since), and the approvals of Decision 3: after decide, the
  direction approval, which passes once its record is current; after a plan
  compose, the plan approval's three records; founder's and designer's plan
  or spec and their refine choices stay the owner's (`owner-approval`), and
  so does a standalone refine in a verb chain (Decision 3: it is asked for
  by hand), read ahead of the direction and plan approvals, whose current
  record says nothing about the refine after them (C2-F2). A critique of a persona that records no critique outcome
  (founder, designer) leads to nothing but refine: whether a CRITICAL is
  open cannot be told (`unreadable`).
- **The plan approval** (`planApprovalStop`) passes only on a current
  direction approval, the latest plan-verify attempt in ledger order closed
  at `passed` or `concerns` and registered strictly after the approval (a
  newer attempt of any outcome is the one read; a plan-verify result an
  older writer recorded with no attempt stops it), and a current `HIGH`
  mark naming that attempt.
- **The start lifecycle** is declared in `persona.json` (format 1.5):
  `lifecycle.phases[]` (`id`, `verb`, `next`, `gate` of `none`,
  `direction-approval`, `plan-approval`, `owner-approval`) and
  `lifecycle.end` (`commit` with the commit surface, `owner-publish`
  without). The generator checks the cross-field rules (each id once, each
  edge to a declared phase or `end`, the plan approval and the commit end
  only with the commit surface) and a test holds the declaration to each
  `--current-phase`/`--verb` pair `commands/start.md` records. The check
  reads the declared phase, its edges (a phase with two needs `--to`) and
  its gate, but reads no phase complete: a phase's entry moves the verb and
  the phase and keeps earlier results, and a failed run settles a result
  too, so no record shows a phase's last write succeeded. The start
  boundary stops `step-incomplete` until the lifecycle's wiring records the
  completion (W1a), the safe side (the Codex review of the slice reproduced
  a continue on the earlier heuristic).
- **The commit boundary** (engineer) reads Phase 7's facts through
  `phase7-commit.mjs commitAdmissionFacts` and the review gate, in that
  order: `review-hold`, `subject-rule-absent` (any commit with no subject
  rule: no package map, the subject is the owner's), `staging-ask-user`;
  then `review-binding-inactive`, since the commit reads the review binding,
  which takes effect only with ADR-0069 Decision 3 (V1). Founder and
  designer stop at `owner-publish`. The `close` boundary reads Phase 7's
  active-children refusal and the no-change classifier (`close-refused`
  unless it reads `close`); `archive` reads the checked archive's gates and
  a Phase 7 result (Phase 7's own `commit-complete` write and a commit
  marked with the workflow since its baseline; a done proposal's rationale
  is a proposal, never a result; `archive-refused` otherwise), after the
  workflow-wide holds and the conflicts every step reads; `close-done`
  reads the close result the caller kept, a regular file only (`archived_to`
  in an archive home, `close_reason`; `close-result-missing` otherwise) and,
  inside a macro,
  the archived workflow's terminal marker and the parent's revision, then
  stops `orchestrator-no-continue`, since the macro's done is the
  orchestrator's (O3); outside a macro the archive ends the chain
  (`end-of-deliverable`). `land` stops at `review-binding-inactive`.
- **The claim's dry take.** On Claude the check runs `takeClaim` on the
  snapshot (nothing written) with the resolved executor, its liveness, the
  facts to reconcile and the level's step budget, and maps its state
  (`CLAIM_ADMISSION`), after the branch check the locked take makes; the
  locked take stays the authority (its working-tree capture, an unmerged
  index refused, is not run by the check). On Codex it stops at
  `host-no-claim`.
- **Stops read at every step, not only at the commit** (the refine of the
  slice's first critique). A compose given no profile, or one it does not
  declare, is read as its verb's declared default, a plan, whose approval
  the owner keeps (the command runs an unknown profile as a plan). Every
  synthesis conflict of the workflow, of any phase (a verb interrupted
  before its gate leaves one for the next), is read before the next step
  and stands until its run's consensus task is renamed resolved (a regular
  file), the rule the decide and investigate runbooks' own hold reads;
  every way a conflict gate leaves retires the task. The workflow's prose
  is never read for it, since text an owner or a peer wrote can quote any
  clear, and a next step recorded since resolves nothing. A results list at
  its retention cap (20) is unreadable: the prune keeps no record of what
  it cut, so a conflict may have gone with it. A refine
  run that ended incomplete holds
  whatever step is proposed (a critique proposed to recover included) until
  a critique attempt of a critique review type, begun after the end, closed
  with a completed synthesis, the refine writer's own test. A review hold
  (`reviewGate`, a later-version review record included) stops every step
  and the archive; an owner acceptance of the held attempt stops
  `unreadable`, since only a capture of the working tree, a write, shows it
  is the tree the acceptance was given for (Phase 7 compares it).
- **Read-only, also as a function.** `continueCheck` sets
  `GIT_OPTIONAL_LOCKS=0`, `GIT_NO_LAZY_FETCH=1` and `core.fsmonitor=false`
  (appended to `GIT_CONFIG_PARAMETERS`, the environment's configuration of
  highest precedence) for its own run (overlapping checks in one process, of any
  persona, share one count on the process: the last to end restores the
  values the first found), so Phase 7's
  helpers, which run git with the process environment, write no index
  refresh; a workflow the checkout does not hold, or a path that is not a
  regular file, is never opened; an admission read that fails reads
  `unreadable` rather than ending in an error.
- **The context reading** (`lib/context-reading.mjs`, Decision 6, item 4):
  on Claude the check, and `state.mjs session-advice` in both packages (once
  the input file has passed, so a refused input spawns nothing), run
  the runtime's `context.mjs reading --host claude --format json`, resolved
  by discover-runtime with the capability `context.mjs` at runtime 0.107.0
  or newer (the orchestrator's discovery gained the capability option), and
  pass its `measured_context` in memory, a reading whose time a calendar
  holds and whose report names no reason and no status but `measured`.
  Every outcome is an answer
  (`measured`, `unavailable`, `host-unsupported`, `runtime-unresolved`,
  `failed`, `malformed`); only `measured` cites the context, and at the
  threshold the chain stops (`context-threshold`). On Codex nothing is
  spawned.
- **The orchestrator** stops at every macro boundary: `autopilot`,
  `level-off`, `unreadable`, `owner-gate`, `end-of-deliverable` at
  `macro-done` once every subtask is terminal, and otherwise
  `orchestrator-no-continue`. It reports the macro's publication digest.

Known limits (principle 5): no runbook calls the check yet (the
continuation's wiring does, W1a), so it decides nothing anyone runs; the
start boundary never continues before W1a. Founder's and designer's
lifecycles declare only their discovery phase, their later phases being
unnamed in their runbooks. The direction approval's reader compares the
decide note's digest only, so a decide rerun with the same note keeps its
approval current (D1's reader, unchanged here). The level is read even where the
answer is already decided by an earlier fact, and a check whose level is
off still reads the workflow (its `revision` and `digest` are reported). A
check reads the facts as they are at its read; the claim's locked take and
the first write's basis comparison catch what moved after it. An
interactive critique records no outcome (`critique_outcome` is written
under an autopilot run only, ADR-0072 groundwork), so a critique followed by
any step but refine stops `unreadable` until its writer records one
interactively (docket item C206). The archive's Phase 7 result is
Phase 7's terminal write with a marked commit: Phase 7 records no list of
the commits it made, so a branch reset after a split commit to one of its
commits still reads as landed (the archive's own gates still run). The
claim's dry take refuses an unmerged index (the repository's own index,
whatever GIT_INDEX_FILE selects), as the locked take does, and is measured
against the frontmatter bound with its tree and evidence digest at their
longest, the attempt mark
the lock adds aside; no test reaches the bound (a snapshot can grow the
frontmatter while the next step stays fresh), and the locked take refuses
past it in any case. A path checked as a regular file may still be
replaced before it is opened. Before git 2.44, which reads no
`GIT_NO_LAZY_FETCH`, a `git status` in a partial clone may still fetch a
missing object, and a filter or other command the repository configures
(a clean filter `git status` runs) is the repository's own code, which may
write: the check runs git's reads as Phase 7 does and promises only that it
writes nothing itself. A conflict with no task to retire keeps stopping the
check, and the owner continues by hand: a compose, frame or refine conflict
Decision 2 routes straight to the owner, a clear whose rename failed, a gate
set before ADR-0067. A conflict gate set again on the same gate for a later
run retires the earlier run's task, so the owner's ruling on the later run
resolves both, by design: the later run redid the work the earlier one
reviewed. Four rarer paths critique 2 found are left to the steps that
follow the check (C176 rule, MAJOR kept): an operation record left open by
a step that died reads nowhere in the check (the next write's operation
check refuses it); two active workflows on one branch are not compared
(find-active refuses them first); a manifest path written by hand at the
close is read as Phase 7 left it (Phase 7's own staging checks it); and the
check reads the persona declaration and the `-file` flags of the step it
names before an autopilot run would stop it, a read with no write. The
advice reads only the facts the gatherer reached: a stale or missing next
step ends the read before the approvals (the conflicts are read first), a
next step kind this version does not know ends it while parsing, before
the conflicts, and an ensemble list at its cap stops the conflict scan; the
advice then follows that stop and the measured context (an owner gate,
decision or conflict read before a capped list aside), and the owner's
resume reads the rest. At a completed macro the new-session command is the
macro's next, which finds nothing left to dispatch, and the orchestrator's
strict parse refuses a macro gate this version does not know before the
advice can name it (it stops `unreadable`).
A ready archive's seam still advises a new session where the chain's step
budget is spent (the owner continues by hand, as well in a new session as
in this one), and where the check runs on Codex or with no executor
identified it reads no claim, so a live claim another session holds on the
same workflow does not suppress the seam (two sessions on one workflow,
a rare path; the claim still refuses any take). A close result naming an
archived child with no `close_reason` stops `close-result-missing` without
the terminal-marker check, behind any owner gate the archived file still
carries (predating C2's refine). Critique 3 of C2 left four more to the
owner (MINOR, or MAJOR on a rare path, C176): git tracing an operator
points at a file (`GIT_TRACE` and its kin) is appended to by the check's
git reads, as by Phase 7's, being the operator's own request; at an
archived macro child's close the commands are the macro's done, given
without the close reason the done asks for, and a resume that finds the
archived child no longer active; at a clean seam (a standalone close, a
ready archive) the new-session command is the persona's resume, which a
Stop-hook archive leaves nothing to resume, where the next deliverable
takes a start; and a code compose reached from investigate or frame at
HIGH continues with no approval read, Decision 3 reading the approvals
after decide or a plan compose only. A peer run pending on the workflow
stops the check, and its advice follows that stop as any other: a pending
row names no session, so the check cannot tell whether this session
launched the run (Decision 6, rule 1 keeps a task this session launched),
and the owner, who knows, collects it here. A macro check that begins with
no persona check holding the environment reads the level from the live
`process.env`, which keeps the platform's own lookup (case-insensitive on
Windows); a persona check that an embedding caller starts in the same
process while the macro check awaits its runtime can then put the
read-only variables in front of that read, and the level reads off, a stop
(the CLIs run one check per process).

## Implementation note 2026-12-11 — the orchestrator's proposals wired to the check (W2-orch-wiring)

Slice W2 wired the orchestrator's four boundaries to the macro check C2
built, so that each proposal's `next_command` and `session` fields come from
one read of the macro, and gave `/orchestrator:done --no-commit` the close's
reason of Decision 5, item 3. The owner chose (2026-12-11) a gatherer in the
orchestrator's `state.mjs` that names the command and renders the advice,
the shared reducer untouched (O1, option A); an advice file that carries
only what the session knows (O2, option A, narrowed); the close result
Phase 7 printed, bound to the subtask and checked, as the source of the
carried reason, a typed reason winning and a waiver needing one typed (O3,
option A'); and a new session advised for the first `/orchestrator:next`
after an approval (O4).

- **One command per answer.** `continueCheck` keeps the reducer's decision
  and its stop reason, then replaces `resume_command`, which the reducer
  renders as `/orchestrator:next` at every macro stop, with the command the
  macro's state calls for (`macroProposal`, first match wins): an owner
  gate's resolution (`/orchestrator:approve` for `plan-approval`; the
  consensus round's command for a `plan-conflict` whose task file is
  current, else `/orchestrator:resume`; `/orchestrator:resume` for another
  gate); `/orchestrator:plan` for a plan with no subtasks;
  `/orchestrator:resume archive <id>` once every subtask is terminal and the
  terminal marker is set, `/orchestrator:finalize` before it;
  `/orchestrator:done <subtask>` for the subtask the command acted on
  (`--subtask-id`) while it is in progress; `/orchestrator:next` when a
  subtask is ready; the done of another subtask in progress; and
  `/orchestrator:resume` when nothing can move. The session advice is
  rendered again with the shared `sessionAdvice` for that command, from the
  same snapshot: an owner gate is the conversation the step needs (rule 1),
  the context reading is the check's own (rule 2), a ready subtask and a
  ready archive are the clean seams `new-deliverable` and
  `ready-to-archive` (rule 4), and `chainContinues` is always false. An
  autopilot answer and an unreadable macro keep the reducer's answer as it
  is; an unreadable macro proposes `/orchestrator:resume`, never a
  dispatch, and `detail.unreadable` says what could not be read, whichever
  stop the decision names first (the level off comes before it). The
  consensus round counts only when its run is the one the snapshot's gate
  records, since `consensusProposal` reads the macro again.
  `evidence.proposal` names the branch that chose the command.
- **What the session knows.** `--advice-file` takes a JSON object of
  `backgroundTask`, `needsConversation` and `checkout`, each one line of at
  most 512 characters (`checkout` absolute); any other key, the command, a
  seam or a context reading among them, refuses the call. `--format text`
  prints the two fields aligned as the seven-field template and the stop's
  line. The shared reference's § Session advice now runs the check with the
  boundary, the macro file and the subtask written as files (ADR-0059),
  probes for `'--advice-file'`, and falls back to `session-advice` on an
  older `state.mjs`. Its prose said no context sensor supplied a reading;
  A3's sensor does, on Claude, and the prose now says so.
- **The carried reason.** `done --no-commit --close-result=<path>` (the
  grammar refuses `--close-result` without `--no-commit`) skips the typed
  reason's requirement only with no `--waive-dispatch` and no reason typed.
  With `--close-result`, a typed reason is taken only after a lone `--`:
  a value is one word, so a path holding a space would otherwise leave its
  rest as a reason that wins over the close result.
  After the admission join and the last active-child check (the critique
  below moved it there from before the join), `state.mjs close-result-check` reads the result (a
  regular file holding JSON with an absolute `archived_to` and a non-blank
  `close_reason`), finds the subtask's owner as `owner-dispatch` does (the
  recorded owner, else the sole claimant), refuses an owner with an active
  copy, requires `archived_to` to be the same file as one of that owner's
  archived copies, requires its terminal marker and the phase Phase 7's
  no-change close writes (`close-complete`, so a commit's archive, which
  printed no close result, is refused), and compares
  `close_reason` with the rationale `closeReason` reads from that file's
  done detail. It writes `Reason carried from the close of <child>
  (<archived file>): <reason>` to the block's reason file, which the write
  records as any reason; a refusal (exit 3) names why and nothing is
  written. Phase 7 checked the detail's freshness under the workflow's lock
  when it printed the result; the archived file is frozen after, and the
  byte-copied `closeReason` reads it without the digest check, so the
  comparison binds the result to what the close recorded, not to a later
  state.
- **Tests and cases.** `tests/orchestrator/test-continue-check.mjs` holds
  the command table on frontmatter objects, the advice file's refusals, the
  check on a real macro (approve while pending, next as a new seam after the
  approval, a background task keeping the step, the threshold, an unknown
  subtask, Codex's spelling) and `close-result-check` with its CLI;
  `tests/orchestrator/test-done-runbook.mjs` runs the block on both hosts for
  the carried reason, an unbound result, a waiver without a typed reason and
  a typed reason that wins. Mutation cases W1–W8 (in
  `scripts/mutation-specs/continue-check.mjs`) remove the active-owner, the
  terminal-marker and the rationale checks, open the advice file to any key,
  let a waiver carry the reason, skip the check in the block, drop the
  close-complete check and the grammar's `--` rule; all eight are killed.

Limits, kept: the chain that runs `done --no-commit` with the close's reason
under continuation (Decision 5, item 3) is not built, since the
orchestrator's chain still never continues; a person or the agent copies the
close result into a file. The check binds the result to the done detail the
archived file still holds, not to Phase 7's own reading of it: Phase 7
reads the detail's freshness before its terminal write, which changes the
publication digest, so the archived file cannot show it again. A detail
that was stale at the close (Phase 7 printed `close_reason: null`) still
holds its rationale, and a result written by hand with that rationale
passes; the close records no reason of its own that a later reader could
compare (a persona change, left for the slice that builds the chain's close).

Critique of W2 (round 1: a Codex review and two local reviewers, verdict
concerns, no CRITICAL) and its refine, the same day:

- **The order of the proposal.** A terminal macro whose subtasks are all
  terminal is proposed the archive first, then a current consensus round
  (an empty plan's too, which a re-plan would retire), then the plan for a
  plan with no subtasks whatever other gate is set: `plan-approve` refuses
  an empty plan and the plan refuses a terminal macro, so the earlier order
  proposed commands that refuse. A subtask id the `done` grammar refuses or
  reads back as another (a plan may store one with a space, or ` T1 `,
  which parses as `T1`) proposes `/orchestrator:resume` instead.
- **A clean seam only at the edge.** Fed `pending_ensemble`, the decision
  stops on a pending peer run while the proposal still named the next
  subtask's seam, so the advice read `new` beside a stop that is no seam. The
  seam now stands only where the first stop about the workflow is the macro's
  edge (`level-off` is the one situational stop ordered before it), as the
  shared reducer does.
- **The carried reason under the admission.** `close-result-check` runs after
  the join and the last scan for an active child, not before them, so the
  archive it binds is read under the admission the write holds. It also
  refuses an archive entry that is a link (it could stand for a file outside
  every home), a terminal marker that is not the one line `terminal_marker:
  true` Phase 7 writes (a quoted value, a second marker line, text after
  the value), and an archived file whose claim changed since the owner scan
  read it. The refine-verify peer found the consensus order, the id that
  reads back as another and the marker forms after the first refine pass;
  W13 now widens the owner match instead of removing the guard, whose
  removal only dereferenced nothing.
- **The runbooks.** The `next` runbooks named another `next` as the usual
  proposal while the check names the dispatched subtask's `done`; the `done`
  runbooks named `finalize` for deferred work only. Both now describe what
  the check names. § Session advice requires `subtask.txt` for `next` and
  `done`, says that an unknown subtask answers unreadable (exit 2) rather
  than refusing, that an autopilot answer is not a proposal, and how an older
  install is told apart. The `close_result` field says where the file lives
  and that its path is absolute; the refusal's hint names the lone `--`.
- **Cases.** W9 (the link), W11 (the quoted marker), W12 (the seam guard) and
  W13 (an archive of another subtask's owner, now tested with a real file)
  join W1–W8; W2 now removes the whole marker check.

Limit recorded: `/orchestrator:resume` takes no workflow id, so the check's
resume fallbacks (a gate other than the two it resolves, nothing ready, an
unreadable macro, an unparsable subtask id) find the active macro of the
branch the owner runs it on; run from another branch they may open another
macro or none. A resume selector is a grammar change outside this subtask.
A check run under an autopilot run reads no macro and keeps the reducer's
`/orchestrator:next`: the driver, not the proposal, decides there. The
archive's entry type and its bytes are read by two lookups of its path, so
a writer that swaps the entry between them is not caught by the type check;
the claim read again from those bytes still binds the subtask and owner,
and the archive homes are the owner's own files (a rare path, a known limit).

Critique of W2, round 2 (a Codex review and a local reviewer, verdict
concerns, no CRITICAL), and its refine, the same day:

- **The archive the Stop hook would take.** The proposal named the archive
  from the terminal marker and the subtasks' statuses alone; the gatherer now
  judges the Stop hook's other gates (`macroTerminalPhaseCheck`, and
  `noActiveEngineerChildrenScan`, a scan that fails counting as a child), and
  a blocked archive proposes `/orchestrator:resume` with no seam.
- **An empty plan.** A plan `plan-set` wrote with no subtasks (it records the
  approval state) is a "no work needed" plan, as the plan runbooks say, and is
  proposed `/orchestrator:finalize --workflow=<id>`; a macro whose plan was
  never written is proposed `/orchestrator:plan`, which selects by branch
  (the class of the resume selector limit above).
- **Smaller fixes.** The macro-done edge no longer calls every landing's next
  step new work at a clean seam; a `done` command past session advice's
  512-character limit falls back to resume; a test pins the default path
  (level off, approved plan: advice new) that the seam guard's `level-off`
  filter keeps. Cases W14 to W17 cover the filter, the blocked archive, the
  child scan and the written empty plan.

Limits recorded: an in-progress subtask whose engineer child already archived
through a no-change close is proposed the pull-request `done`, which refuses
for want of a merged pull request; the close itself prints its result and
`done --no-commit` is the owner's step (detecting it means reading the
child's archive and printing a command that needs a reason the check cannot
supply, left to the slice that builds the close's chain). Rare paths, left as
they are: an active copy of the owner's workflow with other linkage is not
counted active; a consensus result landing between the snapshot and the
round's read is proposed with the earlier digest; a pre-1.1 macro is proposed
`next`, which refuses that schema.

The round-2 refine-verify (Codex) ran finalize on a written empty plan and
the archive proposal against the Stop hook, and found three more, fixed in
the same refine: an empty plan whose conflict waits on the owner, its round
not yet published, was proposed `finalize` (now `/orchestrator:resume`, the
gate's); the child scan took the `--repo-root` as given, so a relative path
made it refuse and a ready archive read blocked (now the resolved checkout);
the text output did not say which archive gate blocked (now an `archive
blocked:` line). Cases W18 and W19. Recorded as limits: the blocked-archive
fallback is a resume, with the resume selector's limit above; a schema 1.1
empty plan written before the approval keys is proposed `plan`; finalize
needs the engineer plugin installed, as the orchestrator's dispatch does.


## 2026-12-20 — W1a: the verbs' continuation wiring (macro befc3c)

Implementation note; no decision changed. The check (`continue-check`), the
step plan (`continue-step --op plan`) and the claim were reachable only from
tests and a hand-run CLI; W1a wires them into the three personas' runbooks
(owner decisions O1–O4 of 2026-12-20: all three personas; a close-done leads
to `/orchestrator:done --no-commit --close-result`; B1's interactive critique
cap writer is wired; the continued step's basis travels as a directory and a
program-written `basis.json`).

- **The end of a verb, a close and any other stop** run § Session advice's
  block in `entry-routing-contract.md` (`BOUNDARY` `verb`, `close-done` or
  empty). `continue-step --op begin` writes the answer, the step and its
  arguments, takes the claim at the plan's basis, re-reads the workflow and,
  when it did not move, writes `basis.json` and the block prints
  `CONTINUE_DIR=`. A stop prints the session-advice lines, and a claim refused
  prints the owner's instruction for that state with the command.
- **The continued step** is entered with that directory: the resume append
  (`verb-resume`, `verb-resume-profiled`) and the close (`commit-close`) take
  their first-write basis from `continue-step --op basis`, which binds
  `basis.json` to the workflow, host, checkout and held claim, and require the
  write to print `basis_checked`. A write that moved in between exits 11, and
  the claim is released `stopped`; the next check ends the claim of a step
  entered with it (`--op release`).
- **A close without a commit** keeps its result in a directory of its own
  (`CLOSE_DIR=`); the check reads it (`--input-file`) and, inside a macro,
  proposes the macro's `done` with the subtask's basis in the command
  (exit 4, no claim), keeping the directory for that `done`.
- **Codex.** The direct verb skills run the preflight before their first
  step and the check at their end; Codex takes no claim, so the check always
  stops there (`host-no-claim`) and the owner types each command (C199 item 3).
- **Founder and designer** record the next step's arguments
  (`next-step.json`) through the same finalize; tests hold it.
- **Plan-verify (Codex, 2026-12-20)** found 16; taken in: the macro's
  `done` line holds only a subtask id of the orchestrator's grammar and a
  close-result path with no blank or quote; begin compares the digest too after
  the take, and ends the claim `stopped` on any error after it; entry binds the
  step's transition, the claim's own revision and this session's executor; a
  release that cannot read the claim's status fails rather than reading
  `not-held`; founder's and designer's finalize no longer read an inherited
  `OWNER_GATE`; the dispose's `resolved` keeps an owner's cleared gate; the
  engineer compose and refine skills run the Codex gate under their command
  section; a question mid-step is no stop for § Session advice; a continued
  step never bootstraps; and four tests were tightened. Cases W1 to W5 of
  `scripts/mutation-specs/continue-wiring.mjs` hold the entry and the take.

Limits recorded:

- A close killed between its archive and the print of `CLOSE_DIR` leaves no
  result to read: the check stops (`close-result-missing`) and the owner runs
  the macro's `done` by hand.
- The `CLOSE_DIR` a macro's `done` goes on with is released by no block of
  this slice; `tmpdir-list` shows it, and the owner removes it.
- The post-commit archive (`stop-archive`) and a continuation after a commit
  are not wired: after `/engineer:commit` commits, the owner types the next
  step.
- C206: with interactive continuation on, each persona's critique is judged
  at the interactive cap (`critique-cap-dispose`), and below the cap the
  writer records the round's `critique_outcome` for engineer (a
  `dispatch_target` persona), so the check can read an engineer critique's
  result. Founder's and designer's outcome stays unrecorded (owner decision
  O3=A'): their critique leads to an owner-approved refine, which reads none.
- A continued step entered on a refused basis, or whose first write found the
  workflow moved, ends its claim `stopped` but keeps its `CONTINUE_DIR`: the
  owner retypes the command with it empty, and `tmpdir-list` shows the
  directory to remove.
- A release the claim refuses (another executor holds it, or the checkout
  moved to another branch between steps) is reported and exits 1, but the
  completion block still releases the entered directory; the claim stays held
  and the next check stops on it.
- A dispatcher's `AGENTIC_PROFILE` overrides the profile the check's
  invocation named: entry binds the transition (`verb:<verb>`, `close`), not
  each argument. A commit transition that finds the tree clean when it runs
  closes under the `close` token and is refused: the owner types it.
- The critique cap's rerun after the owner cleared its gate keeps the owner's
  decision (the dispose's `resolved`): the block stops there and writes
  nothing more, keeping its directories for `tmpdir-list`; no test interrupts
  a finalize between the dispose and its last write to show it.
- A claim refused prints the owner's instruction without a context reading:
  the refusal says why the chain stopped, and a session's context does not
  change that.

### Critique of the W1a change (2026-12-20)

The critique (Codex review `review-20261220T100722Z-ec8d17` and two local
reviewers) found eight MAJOR defects. All were fixed in the step, and each is
pinned by a test and by mutation cases W10–W14 of
`scripts/mutation-specs/continue-wiring.mjs`:

- An inherited `AGENTIC_AUTOPILOT` stopped founder's and designer's critique
  after settle. `critique-cap-dispose` now refuses only an active run.
- An entry that stopped before its basis check left the claim held. One EXIT
  trap, installed before any refusal, now ends it stopped.
- A release that failed after the take was silent. The stop now names the
  claim and the command that ends it.
- `step.json` and `args.json` were not bound at entry.
- The plan's command was not bound to its validated invocation.
- Free text could be read as a flag.
- A rerun after the owner resolved the cap gate overwrote the owner's next
  step.
- The macro's done carried no `--workflow`.

The release now binds its workflow, host and checkout, reports an unreadable
claim record, and counts `replay` as ended. The Codex verb gate stops without
a branch. These rare paths remain limits:

- A command typed with `CONTINUE_DIR` empty runs over a held claim without
  checking it. The owner's own invocation supersedes the chain, and the next
  check stops on the held claim.
- A branch switched between a step's finalize and its § Session advice block
  binds that branch's workflow.
- A same-session entry replayed after another entry already wrote can
  release that entry's claim. The release cannot tell its failed entry from
  another writer.
- The interactive dispose reads the findings file again without the digest
  that engineer's finalize pinned before settle.
- At the interactive cap, `critique-close` defers before the settle confirms
  that the round counted. A failed or degraded review at the last round can
  defer a MAJOR. This is the assumption the autopilot cap already makes.
- Codex's direct critique skills count interactive rounds but run no
  dispose. A protected finding at the cap sets no `critique-cap` gate there.
- The orchestrator's `done` takes its fast path for an already completed
  subtask before it compares a supplied basis. `--workflow` names the macro,
  so another macro is not read.

## Amendment 2026-12-20 — Decision 5, item 2: phase_done, the start phase's record (W1b0)

**Why.** Decision 5, item 2 admits a `/<persona>:start` boundary once the
phase's last write succeeded, but no record said so: continue-check reads
every start phase as `step-incomplete`, since a settled result of the
phase's verb can belong to an earlier run of it (W1a). W1b writes that
record. It is a new persisted record, so ADR-0063 D6 has its reader ship a
release before its writer (owner decision of 2026-12-20, O1=A: macro
befc3c's subtask W1b0 before W1b).

**What changed.** Decision 5, item 2 names `phase_done` and states its
shape and when it reads current. Decision 7, item 2 lists it among the
records read before any writer emits them, and ADR-0063 D6 counts nine
persona continuation keys.

**How it is built (W1b0).** `lib/continuation-records.mjs` (persona
pipeline, the orchestrator's byte copy) holds the decoder, the registry
entry and `projectPhaseDone`. Nothing writes the record, and continue-check
does not read it: a current record still leaves a start boundary at
`step-incomplete` (`test-continue-check-cli.mjs`).
- The record names two revisions: the one at the phase's first write and
  the one its last write left, the latter at least the former.
- The result's four forms come from the settlements the code really makes
  (Plan-verify `plan-verify-20261220T130851Z-88c72d`):
  - a review attempt and its outcome, every outcome of the review ledger
    accepted (a recorded no-run review included);
  - a non-review ensemble's run and its verdict (investigate, frame,
    decide). The run id is as the peer runner accepts it, up to 512 bytes.
    The verdict is the text `ensemble_results` keeps, any non-blank text up
    to 4000 bytes, or null. Only a review attempt drops a verdict that is not
    a word. The critique of W1b0 (`review-20261220T134932Z-762861`) corrected
    the code review's word-only verdict here;
  - one of the four named no-run reasons, never `unspecified`;
  - a refine run that exit (b) closed with no settled pass, with the
    critique attempt that fed it.
  Which of them complete a phase is W1b's rule.
- A phase id reads by grammar alone, up to 64 bytes. A claim transition
  `phase:<id>` holds 64 bytes with its prefix, so a phase W1b claims across
  has at most 58.
- The record reads only in its encoder's own text (`JSON.stringify` of the
  decoded document), as the refine-run and code-limits records do. A
  duplicate member, which `JSON.parse` reads as its last value, would
  otherwise hide a second result form or verdict.
- A record reads `stale` at another phase or verb, behind a later write
  (its digest, with its own diagnostic when the digest cannot be computed),
  and when the workflow is below the record's revision. A
  claim (held in `test-continue-check-cli.mjs` through `continueClaim`), an
  approval and a snapshot leave it current.
- The digests: the publication digest leaves it out, as it leaves out every
  continuation record. The continue claim's evidence digest, the verify
  handoff digest and the review change manifest (tree paths) never see it.
  The holds' content digest keeps it.

**Known limits (mixed versions, `test-phase-done-mixed-version.mjs`
against `plugin-engineer-v0.48.0`).**
- The previous reader carries the key byte for byte through its writes, but
  at the absolute tail, past `known_limits` and `refine_cap`.
- It hashes the key into its publication digest, so a next step's detail
  either release publishes beside a `phase_done` reads stale in the other.
- The two releases compute another content digest for one file holding it,
  so a hold's comparison across an upgrade or a downgrade fails closed.
- W1b emits the record only once this release is installed on both hosts
  (Codex through its pin).
- Current is not monotonic. Two writes that undo each other restore the
  digest, for example a settled run registered again and then settled
  idempotently. W1b's check therefore also compares the record's revision
  with the claims it can account for. This path is rare and is not fixed in
  the reader.

**For W1b (the writer), from the code review.**
- A lifecycle re-entry's `resumed` append changes the digest, so the
  completion is judged before that write, under the lock.
- A non-review settle with no run keeps no reason (the peer runner returns
  `skipped`), so the writer captures the reason itself to fill `no_run`.
- A claimable phase id is at most 58 bytes.
- `ensemble_results` takes any non-empty run id. A run settled by hand
  under an id outside the peer runner's grammar, or longer than 512 bytes,
  cannot be recorded, and the writer refuses it rather than truncating.

## Amendment 2026-12-21 — Decision 5, item 2: the start lifecycle wired (W1b)

**Why.** W1b0 shipped the reader of `phase_done`; this slice writes it and
wires `/<persona>:start` to the check. It is also where the shipped default
of Decision 1, item 2 takes effect (Decision 7, item 3): an unset
`interactive_continue` is now `local`.

**What changed.** Decision 5, item 2 says what records a phase as completed.
ADR-0073 Decision 6 says when a pass's confirmation passes.

**The entry and the completion.** `lib/phase-done.mjs` decides both, in
process. An `append` that names a declared phase with its verb writes an entry
note: the phase, the revision, and the last run, review attempt and refine run
recorded before it. `append --phase-done` reads the evidence after that note
and records the phase, or records nothing and says why (the write lands
either way, and the lifecycle goes on by hand). A note whose earlier row the
ledger has since pruned gives no window, and the completion refuses. The
check reads the record, which a later write to the workflow makes stale, and
accounts for the revisions since it: its own claims, never another write.

**What the code review changed** (`review-20261221T090558Z-406fbd`). Each was a
way to go on over evidence that was not the phase's, reproduced by the peer:
- The entry note also names the runs in flight, whose results stay an earlier
  phase's whenever they settle, and the direction approval recorded, which
  answers no decision made again.
- A plan verification entered again needs a plan-verify of its own. A
  `plan-verify` completes neither a critique nor the implementation.
- The critique phase completes only after its finish, so a round the critique
  cap refused leads nowhere.
- A CRITICAL recorded in the plan's verification stops the plan approval.
- The accept of a batch without the owner is judged inside the write that
  records it: the claim, its phase, no owner gate, and a batch begun since.
- The resume's write compares the workflow as `continue-resume` left it, and
  the direct Codex start runs that command too.

**What the critique changed** (`review-20261221T103230Z-272601`).
- Text a caller appends cannot begin a phase: a quoted entry marker is broken.
- An approval is refused when a phase was entered since its context was read.
- A `refine-verify` completes no compose and no critique phase.
- The resume checks the revision each of its writes leaves, so a write another
  session makes between them stops it.
- A next step left to the owner is asked before a resumed phase counts as
  completed; one that names the commit or the end, as the critique cap's exits
  do, leads to the end and never to refine. The start's resume keeps these
  (it cleared every next step before), and a phase's entry clears them. Only
  an autopilot run the resume acts on clears them: a variable a Codex resume
  ignores does not. The critique's finish, run again after the owner answered
  its cap gate, keeps the step and the action the answer recorded:
  `critique-cap-dispose` reports a gate its attempt set before it asks the
  continuation level or a limit a grant raised since.
- The critique's closing note names the review attempt its finish settled. A
  review settled after it completes nothing: the phase is entered again, so the
  critique cap judges it.
- A phase the owner cuts short ends its claim stopped (`BOUNDARY`
  `interrupted`).
- The runbook says what leads on from a phase that does not complete, and that
  founder's and designer's Terminal step follows `owner-publish` in the same
  turn.

One finding was not taken: a review that leaves an open CRITICAL leads to
refine. Refine is where a CRITICAL is resolved (Decision 3 carries it there),
and the commit after it stops while one is open.

**The plan's verification.** Engineer's Phase 3 is two phases, `phase-3-plan`
(compose) and `phase-3-verify` (critique). The plan-verify settles under
compose, so it does not count toward the critique cap, and the second phase
completes on it.

**One reference for six start surfaces.** `phase-boundary.md` holds the entry
block, the completion block, what a continued phase passes and what a resume
does. Its table is held equal to each `persona.json` lifecycle
(`test-lifecycle-runbook-parity.mjs`). The founder's and designer's lifecycles
now declare the three phases of their Phase 1 separately, since each verb has
its own evidence. A plan step of kind `phase` has no command: the lifecycle
enters it in the same turn, with the basis directory.

**What passes.** Only a phase entered with a claim passes a confirmation. With
the setting off, on Codex and under autopilot the lifecycle goes on as its
text says. Founder's and designer's lifecycles go on through their evidence
phases and stop at the direction, the deliverable's approval and refine's
choice of findings.

**The critique cap in a lifecycle.** The critique phase's finish now runs
`critique-cap-dispose` after its settle (Decision 4, item 1), which until now
only the standalone critique did. The step the owner chooses at its gate
stands through a resume. The end leads past the refine phase in every persona,
declared or not, and the designer's Terminal step, which otherwise needs Phase
4 to converge, closes on it; another critique enters the critique phase again.

**The resume.** `state.mjs continue-resume` runs before the resumed write. It
ends this session's claim or a gone session's, opens the owner's new budget,
and says whether the phase had made its last write. Another live session's
claim, or one that cannot be judged, stops the resume with nothing written.
Where `AGENTIC_AUTOPILOT` names a run the command does not act on (on Codex,
or in a persona that is no dispatch target), the claim operations refuse, so
the record is only read: a claim on it stops the resume, and no budget is
opened.

**Known limits.**
- A phase an older release entered has no entry note: its completion records
  nothing, and the check stops once.
- A completion judges what the workflow records. It cannot see work the agent
  left undone after the phase's settle.
- A record that a review of the phase was skipped, or that no peer was
  available, completes the phase, as it settles the phase today.
- Times are recorded to the second: a change to the approval or the mark in
  the same second as an earlier claim or budget write is not told apart.
- The check trusts a well-formed `phase_done` record. One written by hand is
  not judged against the evidence again.
- Only `append`'s notes and headings have a quoted entry marker broken. Another
  writer of the body, or a hand edit, that carries one is read as an entry.
- A conflict the owner settles without a consensus round stays unresolved for
  the check: the lifecycle goes on by hand from there. So does a phase whose
  peer could not answer.
- The level is the runtime's. A persona rolled back beside this runtime keeps
  reading `local`: set `off` first.
- The critique's closing note names the review settled last when it is
  written. A review another session settles between the finish's cap judgment
  and its note is named, and the phase completes without that review's own
  judgment at the cap.
- A lifecycle whose critique an older release closed has no closing marker:
  its critique phase records no completion, and the lifecycle goes on by hand.
- A finish cut short between the cap's gate and its note, then taken up
  without its text directory, runs the review again where no ledger holds the
  critique. That uses up a round the owner granted; with none left they are
  asked again while a finding no round defers is still open. The window is
  inside one block.
- A `critique-cap` gate set by hand names no judgment, so a finish run again
  after a grant clears the step the grant recorded. A note that repeats the
  judgment's heading and line outside a fence reads as one.
- The step at the critique is read as the owner's by its kind and the absence
  of a verb's terminal marker, not by its writer.
- An owner's answer another session records between the finish's judgment and
  its note loses its next step to that note; the decision's own note stays.
- An engineer's findings too large to record refuse a finish run again after a
  grant.
- A batch begun in the second a claim was taken counts as under it, and a
  claim taken and released before its phase was entered leaves the phase before
  it to be completed again.
- A resume of an ended lifecycle can open a budget before it is refused.
