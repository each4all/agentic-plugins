A critique and a refine-verify tell the reviewer what the deliverable already
records as known limits (ADR-0073 Decision 5, item 6), so a limit is not
reported again as new, and a limit shown wrong is reported against its id.
The templates that carry the list: Review, Adversarial-scan, Refine-verify,
and the Scoped review and Scoped refine-verify of § Scoped re-check. Every
other point type carries none, and neither does a compose that reuses the
Review template for its own change.

**The list.** Read it before the prompt is built: after `critique-scope`
(this read does not replace it, and opens nothing), or after `refine-record`.
Fill `<plugin-root>` with this plugin's installed root, the path you read
this reference from, cut before its `/core/skills/` directory:

```bash
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO_ROOT="$PWD"
ACTIVE="$(node "<plugin-root>/scripts/state.mjs" find-active --repo-root "$REPO_ROOT")"
LIST=''
[ -n "$ACTIVE" ] && LIST="$(node "<plugin-root>/scripts/state.mjs" known-limits-list \
  --workflow-path "$ACTIVE" --repo-root "$REPO_ROOT")"
[ -n "$LIST" ] || LIST='{"complete": false, "entries": [], "problems": [{"source": "known-limits-list", "reason": "no workflow, or the read failed"}]}'
printf '%s\n' "$LIST"
```

- `entries`: each limit, named by its qualified id (`qid`): `<path>#K-<n>` for
  an entry of a document's closing Known limits section, `K-<n>` for an entry
  of a code limits record. A `K-<n>` is unique within one document only, so a
  reply and the synthesis name the qualified id, never the K-id alone. Each
  entry carries its `state` (`deferred`, with `why`; `accepted`, with
  `effect`, `gate` and `decision`), its `severity`, `statement` and
  `revisit`, and how a reopening of it is recorded (`reopen`): `ledger`, with
  the review ledger finding that holds it (`ledger_finding`), or `note`.
- The notes are read next, from the body of the workflow file at `$ACTIVE`
  (read the file itself; `known-limits-list` does not read notes): the latest refine note's `### Known limits (deferred)`
  lines with no record or section behind them (a limit kept only in a refine
  note) join the list as that note states them, each named by its finding
  key, `reopen` `note`; and every `### Known limits reopened` line of a
  review note (a critique's or a refine's) since the workflow's last commit
  marks the entry it names as reopened: it is listed as reopened, not as a
  limit, and suppresses nothing, until a refine removes it or a later
  critique judges it again (a code limit reopened stays in its record, so
  this is what keeps it from being listed as a limit again). For a critique,
  those a refine-verify reported since the last critique are each marked as
  reported by refine-verify, for the critique to judge again and record. A
  workflow file that cannot be read makes the list incomplete, as below. In
  a refine run of more than one pass, a reopening an earlier pass of this
  run upheld is not in the notes until the run's finalize writes them: mark
  its entry reopened as well, for every later pass of the run.
- `complete: false`: a source could not be read, or a limit awaits the
  reconcile (`problems` names each). So is the list when this critique's
  `critique-scope` moved an unreadable ledger aside (its
  `ledger_moved_aside` names a `.unreadable-` file): the ledger it opened
  is new, and the limits the old one held are not known. The prompt says the
  list is incomplete and names what is missing; no finding is dropped as
  restating a limit the list does not show.
- An empty list, complete, with no note line to carry: the block below is
  left out.

**The block**, inside the template's `<task>`, after the material reviewed:

```xml
<known_limits>
The deliverable already records these known limits (qualified id | state |
severity | statement | why it does not change the verdict, or its accepted
effect | revisit when):
{one line per entry of the list; then each reopened entry, marked
"reopened" (and, for a critique, "reported by refine-verify" when it was);
when the list is incomplete, a line naming what could not be read}
A problem one of these limits states is not new: do not report it again.
An entry marked "reopened" is no limit: judge it afresh, and report what you
find on it as any other finding.
When the deliverable shows a limit's judgment was wrong (it does change the
verdict, or the reason given is false), report it on its own line, naming
its qualified id exactly as listed:
- REOPEN <qualified id> | <evidence that the judgment was wrong>
</known_limits>
```

Each template's output contract keeps its own lines and allows the `REOPEN`
line after them. Local reviewers get the same list and the same rule in their
mission prompts.

**The synthesis.**

- A finding, peer or local, that restates a listed limit is dropped, not
  recorded as new. One that raises a deferred limit to CRITICAL, or a veto or
  a conflict on it, is a reopening. An accepted limit is reopened only by a
  `REOPEN` the synthesis upholds, or by a severity above the one the owner
  accepted: the owner's acceptance already weighed what it states.
- A `REOPEN` the synthesis upholds, of an entry whose `reopen` is `ledger`, in
  a critique: the critique close records it, on the ledger finding that holds
  the limit, as `{"id": "<its ledger_finding>", "verdict": "unresolved",
  "reopen": {"limit": "<its K-<n>, without the path>", "why": "<one line>"}}`
  (§ Review ledger close of the critique command), adding `"severity"` when
  the synthesis rates it otherwise than the entry (a CRITICAL above all,
  which no cap closes).
- In a critique, a finding upheld on an entry marked "reopened" whose
  `reopen` is `ledger` (a refine-verify reported it) is that same reopening:
  record it exactly as an upheld `REOPEN` above, on its `ledger_finding`, never
  as a plain unresolved finding, which leaves the limit deferred.
- Any other upheld reopening (an entry whose `reopen` is `note`, or one a
  refine-verify reports): the review's note records it under `### Known
  limits reopened`, one line per limit, `- <qualified id> — <why>`, and the
  finding is open again, refine's work, to be fixed or judged anew as
  deferrable. In a critique with a review ledger it is also recorded as a
  `NEW` finding, its scope `in` in a scoped critique, so the scope never
  leaves it open. A code limit stays in its record, shown in the commit and the
  pull request, until a refine run that wrote it removes it: the note is
  where its reopening is read (a known limit of ADR-0073, implementation note
  of 2026-12-15).
- A `REOPEN` is matched to the entry whose qualified id it names exactly
  (a code limit's `K-<n>` included). One naming no listed id, or a bare
  `K-<n>` that is no code limit's and that more than one document holds,
  is dropped, with one line in the note saying so. Two of one qualified id
  are one.
