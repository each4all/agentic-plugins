# ADR-0074 history: Interactive continuation to done, and a session recommendation on every proposed next command

This file is the record: amendments, implementation notes and superseded text
of [ADR-0074](../0074-interactive-continuation-and-session-advice.md), each as
it was written. The ADR states the current decision (ADR-0070).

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
