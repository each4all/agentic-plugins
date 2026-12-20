// Mutation spec — do the C120 tests catch the defects they exist for?
//
// Run: npm run mutate -- scripts/mutation-specs/review-scope.mjs
//
// The review ledger decides when a document's critique may be scoped and when
// a critique converges; a defect there either certifies convergence the work
// did not reach or sends a document round the loop again. Each mutation puts
// one defect into every generated copy (the suite runs each persona's copy)
// and names the test file that must notice.
//
// Groups: S when a critique (or a Refine-verify) is scoped, D what is a
// document, C the close's disposition, R refuses, F falls back instead of
// stopping the verb, L where a location is, V the severity a judgment leaves,
// B the baseline, K the convergence rule (C176: the deferral boundary and the
// critique cap, test-critique-convergence.mjs).
//
// Not here: the capture's index-copy timestamps (peer-snapshot.mjs, racy git).
// Whether git trusts a stale stat depends on the second the fixture's writes
// land in, so a mutation there would be scored by the clock; the fixture that
// found it is _review-scope-suite.mjs's mixed prose and code case.

// The suite, split per persona (_review-scope-suite.mjs run by one file each).
const T = ['designer', 'engineer', 'founder'].map((p) => `tests/persona-pipeline/test-review-scope-${p}.mjs`);

const RB = 'tests/persona-pipeline/test-review-scope-runbook.mjs';

const CC = ['tests/persona-pipeline/test-critique-convergence.mjs'];

// ADR-0072 Decision 2 — the cap decision on findings and the deferral at the cap.
const CD = ['tests/persona-pipeline/test-critique-cap-defer.mjs'];

// ADR-0073 Decision 5 item 1 (amendment of 2026-12-13): the refine-cap
// ledger deferral, its reader and its writers.
const TL = ['tests/persona-pipeline/test-refine-cap-ledger.mjs'];

export const TESTS = [...T, RB, ...CC, ...CD, ...TL];

const PERSONAS = ['designer', 'engineer', 'founder'];
const LIB = PERSONAS.map((p) => `plugins/${p}/scripts/lib/review-scope.mjs`);
const STATE = PERSONAS.map((p) => `plugins/${p}/scripts/state.mjs`);
const KL = PERSONAS.map((p) => `plugins/${p}/scripts/lib/known-limits.mjs`);
const OUTCOME = PERSONAS.map((p) => `plugins/${p}/scripts/lib/critique-outcome.mjs`);
const CRITIQUE = PERSONAS.map((p) => `plugins/${p}/commands/critique.md`);
const SNAPSHOT = PERSONAS.map((p) => `plugins/${p}/scripts/lib/peer-snapshot.mjs`);
const every = (files, from, to) => (copy, tools) => {
  for (const file of files) tools.applyEdit(copy, { file, from, to });
};

export const MUTATIONS = [
  // ── S: when a critique is scoped ──────────────────────────────────────────
  {
    id: 'S1', tests: T,
    prepare: every(LIB, "  if (attempt.tree_after !== current.tree) return full('tree-changed-since-the-refine-record');", ''),
    why: 'an edit after the refine record is scoped as if the refine had made it',
  },
  {
    id: 'S2', tests: T,
    prepare: every(LIB, "  if (last.head !== current.head) return full('head-moved');", ''),
    why: 'a commit since the last critique still scopes the next one',
  },
  {
    id: 'S3', tests: T,
    prepare: every(LIB, "  if (!sameSet(last.artifact, current.artifact)) return full('artifact-set-changed');", ''),
    why: 'a path added since the last critique is never reviewed',
  },
  {
    id: 'S4', tests: T,
    prepare: every(LIB, "  if (!closed.some((g) => g.mode === 'full')) return full('no-full-critique-recorded');", ''),
    why: 'a document is scoped without ever having had a full critique',
  },
  {
    id: 'S5', tests: T,
    prepare: every(LIB, "  if (current.operation) return full(`operation-in-progress:${current.operation}`);", ''),
    why: 'a merge in progress is scoped as if the tree were the refine\'s',
  },
  {
    id: 'S6', tests: T,
    prepare: every(LIB, "  if (!current.defaultProfile) return { mode: 'partial',", "  if (false) return { mode: 'partial',"),
    why: 'another review profile is scoped to the last refine',
  },
  // ── D: what is a document ─────────────────────────────────────────────────
  {
    id: 'D1', tests: T,
    prepare: every(LIB, '    if (!hasExtension(c.path, DOCUMENT_EXTENSIONS)) return', '    if (false) return'),
    why: 'prose mixed with code reads as a document',
  },
  {
    id: 'D2', tests: T,
    prepare: every(LIB, "    for (let n = h.ns; n < h.ns + h.nc; n++) if (after.has(n)) return 'code-changed';", ''),
    why: 'a fenced block added to a runbook reads as prose',
  },
  {
    id: 'D3', tests: T,
    prepare: every(LIB, "    for (let n = h.os; n < h.os + h.oc; n++) if (before.has(n)) return 'code-changed';", ''),
    why: 'a fenced block removed from a runbook reads as prose',
  },
  // ── C: the close's disposition ────────────────────────────────────────────
  {
    id: 'C1', tests: T,
    prepare: every(LIB, "      if (f.severity !== 'CRITICAL' && outsidePassages(f.location, f.scope)) disposition = 'left-open';", "      if (outsidePassages(f.location, f.scope)) disposition = 'left-open';"),
    why: 'a new CRITICAL outside the passages is left open instead of carried',
  },
  {
    id: 'C2', tests: T,
    prepare: every(LIB, '    if (overlap === true) return false;\n', ''),
    why: 'a finding the peer marks outside is left open although it sits in a changed passage',
  },
  {
    id: 'C3', tests: T,
    prepare: every(LIB, '    const single = references.length === 1 || !mustBeSingle;', '    const single = true;'),
    why: 'a target with two verdicts counts resolved',
  },
  {
    id: 'C4', tests: T,
    prepare: every(LIB, "    if (gen.mode === 'scoped') {\n      if (f.severity", "    if (true) {\n      if (f.severity"),
    why: 'a full critique leaves a MAJOR open by scope and certifies convergence',
  },
  {
    id: 'C5', tests: T,
    prepare: every(LIB, "    } else if (gen.mode === 'full' && finding.disposition !== 'resolved' && finding.disposition !== 'deferred') {", "    } else if (finding.disposition !== 'resolved' && finding.disposition !== 'deferred') {"),
    why: 'a scoped critique resolves a prior MAJOR the refine never targeted',
  },
  {
    id: 'C6', tests: T,
    prepare: every(LIB, '      recurring: recurringFindings(next),', '      recurring: [],'),
    why: 'a target a refine left unresolved is never recurring, so the loop goes on',
  },
  {
    id: 'C7', tests: T,
    prepare: every(LIB, "  for (const g of next.generations) if (g.state === 'open') g.state = 'abandoned';\n", ''),
    why: 'a critique a crashed run left open can still be closed after a newer one opened',
  },
  // ── R: refuses ────────────────────────────────────────────────────────────
  {
    id: 'R1', tests: T,
    prepare: every(STATE, '    if (checkout.tree !== gen.tree || checkout.head !== gen.head) {', '    if (false) {'),
    why: 'a close records findings against a tree the critique never reviewed',
  },
  {
    id: 'R2', tests: T,
    prepare: every(LIB, "    if (typeof t !== 'string' || !ids.has(t)) throw new ReviewScopeError(", "    if (false) throw new ReviewScopeError("),
    why: 'a refine records a target that names no finding',
  },
  {
    id: 'R4', tests: T,
    prepare: every(STATE, '        await renameHeld(paths.file, superseded, ownership);\n', ''),
    why: 'a document that turned into code leaves its ledger, and refine works from findings its last critique never judged',
  },
  {
    id: 'R3', tests: T,
    // The branch is checked before the capture and again after it, so both
    // checks go.
    prepare: (copy, tools) => {
      every(STATE, '  if (early !== null && early !== expected) return onAnotherBranch(repoRoot, early);\n', '')(copy, tools);
      every(STATE, '  if (branch !== expected) return onAnotherBranch(captured.top, branch);\n', '')(copy, tools);
    },
    why: 'a checkout on another branch is held to this workflow\'s ledger',
  },
  {
    id: 'C8', tests: T,
    prepare: every(LIB, "    } else if (finding.disposition === 'left-open' && gen.mode === 'scoped' && !mustBeSingle && finding.severity !== 'CRITICAL'", "    } else if (false"),
    why: 'a left-open finding reported again outside the passages is pulled back into refine',
  },
  {
    id: 'C9', tests: T,
    // inPassages counts a location it cannot parse in scope too, so both
    // guards go.
    prepare: (copy, tools) => {
      every(LIB, "    if (typeof location !== 'string' || location.trim() === '') return false;\n", '')(copy, tools);
      every(LIB, '  if (loc === null) return true;\n', '  if (loc === null) return false;\n')(copy, tools);
    },
    why: 'a new MAJOR with no location, marked outside, is left open and lets the critique converge',
  },
  {
    id: 'C10', tests: T,
    // inPassages, not overlapsPassage: the line after it returns null there.
    prepare: every(LIB, '  if (onPath.some((p) => p.deleted || p.whole)) return true;\n  if (loc.start === null) return null;', '  if (onPath.some((p) => p.deleted)) return true;\n  if (loc.start === null) return null;'),
    why: 'a refine that left a file with no block anchors nothing, and a finding in it is left open',
  },
  {
    id: 'D4', tests: T,
    prepare: every(LIB, '  for (const n of commonmarkCodeLines(text, { exempt })) code.add(n);\n', ''),
    why: 'without CommonMark, an unclosed final fence and a fence pairing reader 1 cannot see read as prose',
  },
  // ── D: the union that reads executable Markdown (the owner's M3 ruling) ──
  // Each shape in _review-scope-suite.mjs's CODE_SHAPES is the witness of one
  // of these: D4 (an unclosed final fence, inline backticks), D5 (G3, G6),
  // D8 (G4's reader-1 row), D9 (plain prose), D10 (G5's reader-1 row), D11
  // (G6, and the HTML-comment G6's reader-1 row), D12 and D13 (reader 1's
  // blank runs and neighbours; G7 is held by both, so each is checked alone),
  // D14 (a bare CR), D15 (an explicit HTML code block).
  {
    id: 'D5', tests: T,
    prepare: every(LIB, '  const code = possibleCodeLines(text);\n', '  const code = new Set();\n'),
    why: 'without reader 1, a quoted fence CommonMark closes early (G3) and indented code after a link title (G6) read as prose',
  },
  {
    id: 'D8', tests: T,
    prepare: every(LIB, '  if (fences.length > 0) for (let n = fences[0]; n <= fences.at(-1); n++) code.add(n);\n', ''),
    why: 'reader 1 pairs nothing, so without the fence range it reads the command between fences as prose',
  },
  {
    id: 'D9', tests: T,
    prepare: every(LIB, 'for (let n = fences[0]; n <= fences.at(-1); n++)', 'for (let n = fences[0]; n <= all.length; n++)'),
    why: 'the fence range runs to the end of the file, and plain prose after a closed fence reads as code (keeps 40 percent of documents)',
  },
  {
    id: 'D10', tests: T,
    prepare: every(LIB, "      if (marker === null ? start === 0 && column >= 4 : column - marker >= 5) return true;", "      if (marker === null && start === 0 && column >= 4) return true;"),
    why: 'indented code behind a quote or list marker (G5) is not read by reader 1',
  },
  {
    id: 'D11', tests: T,
    prepare: every(LIB, "      if (marker === null ? start === 0 && column >= 4 : column - marker >= 5) return true;", "      if (marker !== null && column - marker >= 5) return true;"),
    why: 'a line indented four columns, the plainest indented code, is not read by reader 1, and after a link definition title (G6) nothing reads it',
  },
  {
    id: 'D12', tests: T,
    prepare: every(LIB, '    if (blank) for (let n = indented[k] + 1; n < indented[k + 1]; n++) deep.add(n);\n', ''),
    why: 'a blank line deep in a run between two indented lines is not code',
  },
  {
    id: 'D13', tests: T,
    prepare: every(LIB, '    for (const m of [n - 1, n, n + 1]) if (m >= 1 && m <= all.length) code.add(m);', '    code.add(n);'),
    why: "an indented line's neighbours read as prose",
  },
  {
    id: 'D14', tests: T,
    prepare: every(LIB, '  if (/\\r(?!\\n)/.test(text)) return [{ start: 1, end: Math.max(1, lines(text).length) }];\n', ''),
    why: 'a bare CR shifts CommonMark\'s line numbers off git\'s, and a changed command reads as prose',
  },
  {
    id: 'D15', tests: T,
    prepare: every(LIB, "const CODE_NODE_TYPES = new Set(['code_block', 'html_block']);", "const CODE_NODE_TYPES = new Set(['code_block']);"),
    why: 'a command in an explicit HTML code block (`<pre><code>`) reads as prose, and a scoped critique can converge past it',
  },
  // The closing critique's M1 (the owner's ruling, 2026-10-15): its witness is
  // the prose edit that pulls an unchanged command into a fence.
  {
    id: 'D16', tests: T,
    prepare: every(LIB, "  if (!sequenceKept) return 'code-blocks-changed';\n", ''),
    why: 'dropping a list marker pulls an unchanged command into a fence while every changed line is prose, and a scoped critique converges past a MAJOR at the command',
  },
  // ADR-0063, amendment of 2026-12-13 (the Known limits counter): the Known limits
  // counter is the one HTML block read as prose, and only in the writer's form.
  {
    id: 'D17', tests: T,
    prepare: every(LIB, '  return start === exempt && end === exempt;\n', '  return true;\n'),
    why: 'every HTML block of a document with a closing section in form is exempt, so a comment or tag added above the section reads as prose',
  },
  {
    id: 'D18', tests: T,
    prepare: every(LIB, "  } catch {\n    return null;\n  }\n  if (shape.section === null) return null;\n", "  } catch {\n    const at = text.indexOf('<!-- next K-');\n    return at < 0 ? null : text.slice(0, at).split('\\n').length;\n  }\n  if (shape.section === null) return null;\n"),
    why: 'a counter-shaped comment is exempt where no section in the writer\'s form holds it, so the same comment added elsewhere reads as prose',
  },
  {
    id: 'D19', tests: T,
    prepare: every(LIB, '  const newCounter = newLossless ? knownLimitsCounterLine(newText) : null;\n', '  const newCounter = oldCounter ?? (newLossless ? knownLimitsCounterLine(newText) : null);\n'),
    why: 'one side\'s exemption covers the other, so a counter line edited out of the form on the new side reads as prose and the change passes as a document',
  },
  {
    id: 'D20', tests: T,
    prepare: every(LIB, '  const oldCounter = oldLossless ? knownLimitsCounterLine(oldText) : null;\n  const newCounter = newLossless ? knownLimitsCounterLine(newText) : null;\n', '  const oldCounter = knownLimitsCounterLine(oldText);\n  const newCounter = knownLimitsCounterLine(newText);\n'),
    why: 'a counter in a text that is not UTF-8, which the Known limits writer never reads, is exempt, and the change passes as a document',
  },
  {
    id: 'D21', tests: T,
    prepare: every(LIB, "    if (!event.entering || !CODE_NODE_TYPES.has(event.node.type) || isExempt(event.node, exempt)) continue;\n    blocks.push(", "    if (!event.entering || !CODE_NODE_TYPES.has(event.node.type) || (exempt !== null && event.node.type === 'html_block')) continue;\n    blocks.push("),
    why: 'the sequence read with the counter left out drops every HTML block, so a blank line that turns paragraph text into an HTML block beside a limits write passes as a document',
  },
  {
    id: 'D22', tests: T,
    prepare: every(LIB, '  const oldCounter = oldLossless ? knownLimitsCounterLine(oldText) : null;\n', '  const oldCounter = knownLimitsCounterLine(oldText);\n'),
    why: 'an old side that is not UTF-8 gets the exemption, so its counter removed or replaced passes as a document',
  },
  {
    id: 'D23', tests: T,
    prepare: every(LIB, '  const oldCounter = oldLossless ? knownLimitsCounterLine(oldText) : null;\n', '  const oldCounter = newLossless ? knownLimitsCounterLine(newText) : null;\n'),
    why: 'the old side is exempt where the new side\'s counter sits, so a counter line out of the form brought back into it passes as a document',
  },
  {
    id: 'D24', tests: T,
    prepare: every(LIB, '  const code = possibleCodeLines(text);\n', '  const code = exempt === null ? possibleCodeLines(text) : new Set();\n'),
    why: 'reader 1 is skipped for a document whose counter is exempt, so a change inside its fence range reads as prose',
  },
  {
    id: 'D25', tests: T,
    prepare: every(LIB, '      oldLossless: before?.lossless ?? true, newLossless: after?.lossless ?? true,\n', '      oldLossless: true, newLossless: after?.lossless ?? true,\n'),
    why: 'classifyDeliverable stops forwarding the baseline blob\'s decoding, so a counter removed from a section whose baseline is not UTF-8 passes as a document',
  },
  {
    id: 'D26', tests: T,
    prepare: every(LIB, '      oldLossless: before?.lossless ?? true, newLossless: after?.lossless ?? true,\n', '      oldLossless: false, newLossless: after?.lossless ?? true,\n'),
    why: 'every baseline is read as not UTF-8, so a counter advancing from a valid baseline section reads as code and the ledger is moved aside',
  },
  {
    id: 'D27', tests: T,
    prepare: every(LIB, '      && same(codeBlockSequence(oldText, { exempt: oldCounter }), codeBlockSequence(newText, { exempt: newCounter })));\n', '      && same([], codeBlockSequence(newText, { exempt: newCounter })));\n'),
    why: 'the old side\'s blocks are dropped from the second reading, so an HTML block that disappears beside a counter advance passes as a document',
  },
  {
    id: 'R5', tests: T,
    prepare: every(STATE, '    if (!checkout.ok) return unrecorded(checkout.reason, { detail: checkout.message });\n', ''),
    why: 'a worktree on another branch records a refine in this workflow\'s ledger',
  },
  {
    id: 'R6', tests: T,
    prepare: every(LIB, '  ledger.generations.forEach((g, i) => {\n', '  [].forEach((g, i) => {\n'),
    why: 'a ledger with a malformed generation is used instead of moved aside',
  },
  // ── the critique's findings on C120, one defect per fix ───────────────────
  {
    id: 'S7', tests: T,
    prepare: every(LIB, "  if (last.mode === 'partial') return full('last-critique-had-another-profile');\n", ''),
    why: 'a critique with another profile is the baseline a scoped one starts from, so passages it never reviewed by the default lens are skipped',
  },
  {
    id: 'C11', tests: T,
    prepare: every(LIB, '  return ledger.findings.filter((f) => f.targeted_by.some((a) => judgedAfter(f, a))).map((f) => f.id);', '  return ledger.findings.filter((f) => f.targeted_by.length > 0).map((f) => f.id);'),
    why: 'a target is recurring right after its refine record, before any critique judged the fix, so a retried refine halts on a false gate',
  },
  {
    id: 'L1', tests: T,
    prepare: every(LIB, '  if (path === null) return true;\n', '  if (path === null) return false;\n'),
    why: 'a location on a path the artifact set does not hold reads as outside, and a MAJOR there is left open',
  },
  {
    id: 'L2', tests: T,
    prepare: every(LIB, '  const hits = [...known].filter((k) => p.endsWith(`/${k}`));', '  const hits = [];'),
    why: 'an absolute spelling of an artifact path cannot be placed, so a finding outside the passages is carried as if in',
  },
  {
    id: 'V1', tests: T,
    prepare: every(LIB, "      const keep = ambiguous || (gen.mode !== 'full' && BLOCKING_SEVERITIES.includes(finding.severity))\n", '      const keep = ambiguous\n'),
    why: 'a scoped critique lowers an open MAJOR target to MINOR and reports convergence',
  },
  {
    id: 'V2', tests: T,
    prepare: every(LIB, "      const keep = ambiguous || (gen.mode !== 'full' && BLOCKING_SEVERITIES.includes(finding.severity))\n", '      const keep = false\n'),
    why: "contradictory judgments of a target take the last one's lower severity",
  },
  {
    id: 'B1', tests: T,
    // The full-id rule and the resolution check each refuse a symbolic
    // name, so both go.
    prepare: (copy, tools) => {
      every(LIB, "  if (typeof base !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base)) return null;", "  if (typeof base !== 'string') return null;")(copy, tools);
      every(LIB, '  return resolved === base ? base : null;', "  return resolved !== '' ? base : null;")(copy, tools);
    },
    why: 'a symbolic baseline (HEAD, a branch) is diffed against a ref that moves with the checkout',
  },
  {
    id: 'F1', tests: T,
    prepare: every(STATE, '    captured = await captureWorkingTree({ cwd: repoRoot });\n  } catch (err) {\n', '    captured = await captureWorkingTree({ cwd: repoRoot });\n  } catch (err) {\n    throw err;\n'),
    why: 'a conflicted merge aborts the critique instead of falling back to an unrecorded one',
  },
  {
    id: 'F2', tests: T,
    prepare: every(STATE, '    if (!checkout.ok && checkout.otherBranch) return unrecorded;\n', ''),
    why: "a checkout on another branch moves this workflow's ledger aside",
  },
  {
    id: 'F3', tests: T,
    prepare: every(STATE, '    if (!checkout.ok) throw new ReviewScopeError(`critique-close: ${checkout.message}`);\n', ''),
    why: 'a close from another branch is refused for the wrong reason, or not at all when the trees match',
  },
  {
    id: 'F4', tests: [RB],
    prepare: every(CRITIQUE, `  || echo '{"recorded": false, "mode": "full", "reason": "critique-scope-failed"}'`, '  || exit $?'),
    why: 'an older state.mjs without critique-scope stops every critique',
  },
  {
    id: 'F5', tests: T,
    prepare: every(STATE, "    return { ledger: false, reason: 'unreadable-ledger' };\n", '    throw err;\n'),
    why: 'an unreadable ledger fails review-status instead of reading as no ledger',
  },
  {
    id: 'S8', tests: [...T, RB],
    prepare: every(STATE, '    return { recorded: true, ...done.attempt, verify: { mode: verify.mode, reason: verify.reason } };', "    return { recorded: true, ...done.attempt, verify: { mode: 'scoped', reason: 'scoped' } };"),
    why: 'Refine-verify is scoped whenever a ledger exists, after code was added or HEAD moved',
  },
  {
    id: 'C12', tests: T,
    prepare: every(LIB, "  const judgedAfter = (f, attempt) => f.history.some((h) => h.verdict === 'unresolved' && h.generation > (after.get(attempt) ?? Infinity));", '  const judgedAfter = (f, attempt) => closedGenerations(ledger).some((g) => g.id > (after.get(attempt) ?? Infinity));'),
    why: 'a partial critique that never judged a target makes it recurring, and the refine halts on the gate',
  },
  {
    id: 'L3', tests: T,
    prepare: every(LIB, '  if (!/^(?:\\/|[A-Za-z]:\\/)/.test(p)) return null;\n', ''),
    why: 'another file whose relative path ends in an artifact path reads as that artifact, and a MAJOR there is left open',
  },
  {
    id: 'F6', tests: T,
    prepare: every(STATE, '  if (early !== null && early !== expected) return onAnotherBranch(repoRoot, early);\n', ''),
    why: "a conflicted checkout on another branch reads as unreadable, not as another branch's, and moves this workflow's ledger aside",
  },
  {
    id: 'F7', tests: [RB],
    prepare: every(CRITIQUE, `[ "$CLOSE_RC" -eq 0 ] || { echo '{"closed": false, "reason": "critique-close-refused"}'; exit 0; }`, '[ "$CLOSE_RC" -eq 0 ] || exit 1'),
    why: 'a refused close stops the critique instead of falling back to an unrecorded full one',
  },
  {
    id: 'R7', tests: T,
    prepare: every(LIB, '    && (p.deleted === true || p.whole === true ? p.start === 0 && p.end === 0 : p.start >= 1 && p.end >= p.start);', '    && true;'),
    why: 'a stored passage with a reversed range is trusted, and a MAJOR in the changed text is left open',
  },
  {
    id: 'U1', tests: T,
    prepare: every(LIB, "  if (unclosedCritique(ledger)) return full('unclosed-critique-since-the-last-close');\n", ''),
    why: 'a critique whose close refused is skipped, and the next one is scoped from the ledger that never saw its findings',
  },
  {
    id: 'U2', tests: T,
    prepare: every(STATE, "  if (unclosedCritique(ledger)) return { ledger: false, reason: 'unclosed-critique' };\n", ''),
    why: "refine works from the ledger's stale carry after a critique whose close refused",
  },
  {
    id: 'U3', tests: T,
    prepare: every(STATE, "    if (unclosedCritique(ledger)) return unrecorded('unclosed-critique');\n", ''),
    why: 'a refine after a refused close records an attempt the next critique could scope from',
  },
  {
    id: 'R8', tests: T,
    prepare: every(LIB, '      || !g.passages.every((p) => isPassage(p) && g.artifact.includes(p.path))) throw bad(', '      || !g.passages.every((p) => isPassage(p))) throw bad('),
    why: 'a stored passage on a path no artifact holds is trusted, and a MAJOR in the changed text is left open',
  },
  {
    id: 'R9', tests: T,
    prepare: every(LIB, '    if (!isObject(g) || g.id !== i + 1 ||', '    if (!isObject(g) || !Number.isInteger(g.id) ||'),
    why: 'a generation id out of order hides an unclosed critique, and the ledger is trusted again',
  },
  {
    id: 'F8', tests: [RB],
    // The prepare block's line (the close block has one too).
    prepare: every(CRITIQUE, 'REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || REPO_ROOT="$PWD"\n# A fresh shell: the workflow is found again here, never carried from an\n# earlier block. A failure (no workflow found', 'REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1\n# A fresh shell: the workflow is found again here, never carried from an\n# earlier block. A failure (no workflow found'),
    why: 'a broken HEAD stops the critique before critique-scope can fall back',
  },
  // ── a critique the ledger never recorded, a lost tree, a replaced ledger ──
  {
    id: 'U4', tests: T,
    prepare: every(STATE, '    if (unrecordedCritique(ledger, entries, 1)) {', '    if (false) {'),
    why: 'a critique the ledger never recorded is skipped, and the next one is scoped from findings that miss its MAJOR',
  },
  {
    id: 'U5', tests: T,
    prepare: every(STATE, "  if (unrecordedCritique(ledger, entries, 0)) return { ledger: false, reason: 'unrecorded-critique' };\n", ''),
    why: "refine works from the ledger's carry, which misses an unrecorded critique's MAJOR",
  },
  {
    id: 'U6', tests: T,
    prepare: every(STATE, "    if (unrecordedCritique(ledger, entries, 0)) return unrecorded('unrecorded-critique');\n", ''),
    why: 'a refine after an unrecorded critique records an attempt the next critique could scope from',
  },
  {
    id: 'U7', tests: T,
    prepare: every(LIB, '  return last !== undefined && entries > last.critique_entries + pending;', '  return last !== undefined && entries > last.critique_entries + pending + 1;'),
    why: 'one unrecorded critique run goes unnoticed',
  },
  {
    id: 'C20', tests: T,
    prepare: every(LIB, "    const unread = ok && gen.mode === 'scoped' && !mustBeSingle", "    const unread = false && gen.mode === 'scoped' && !mustBeSingle"),
    why: 'a scoped critique resolves an untargeted MAJOR in text it never read, and converges',
  },
  {
    id: 'D7', tests: T,
    prepare: every(LIB, "export const DOCUMENT_EXTENSIONS = Object.freeze(['.md', '.markdown']);", "export const DOCUMENT_EXTENSIONS = Object.freeze(['.md', '.markdown', '.txt']);"),
    why: 'a CMakeLists.txt change reads as prose, and its MAJOR can be left open',
  },
  {
    id: 'B4', tests: T,
    prepare: every(LIB, "  const entry = git(top, ['ls-tree', '-z', '--full-tree', treeish, '--', path]);", "  const entry = gitOrNull(top, ['ls-tree', '-z', '--full-tree', treeish, '--', path]) ?? '';"),
    why: 'a pruned tree reads as an absent file, so a scoped critique gets passages it cannot show',
  },
  {
    id: 'R10', tests: T,
    prepare: every(STATE, '    if (ledger.ledger_id !== ledgerId) {', '    if (false) {'),
    why: 'a close from before a ledger reset resolves findings in the ledger that replaced it',
  },
  {
    id: 'C21', tests: T,
    prepare: every(LIB, '      && !references.every((r) => overlapsPassage(r.location, gen.passages, gen.artifact));', '      && !references.every((r) => overlapsPassage(r.location, gen.passages, gen.artifact) || overlapsPassage(finding.location, gen.passages, gen.artifact));'),
    why: "the ledger's old line, shifted by the refine, resolves an untouched finding",
  },
  {
    id: 'S9', tests: T,
    prepare: every(STATE, "        verify = { mode: 'full', reason: `passages-unreadable:", "        void { mode: 'full', reason: `passages-unreadable:"),
    why: 'Refine-verify is scoped on a tree the next critique cannot read',
  },
  // ── a re-reported left-open finding, every critique run, flagged index entries
  {
    id: 'C22', tests: T,
    prepare: every(LIB, '      && references.every((r) => outsidePassages(r.location, r.scope))) {', "      && outsidePassages(finding.location, references.at(-1).scope ?? 'outside')) {"),
    why: "a left-open MAJOR re-reported with no location, or by its last report only, is judged on the ledger's shifted line and converges",
  },
  {
    id: 'C23', tests: T,
    prepare: every(LIB, "gen.mode === 'scoped' && !mustBeSingle && finding.severity !== 'CRITICAL'", "gen.mode === 'scoped' && finding.severity !== 'CRITICAL'"),
    why: 'a left-open MAJOR the refine targeted, judged unresolved outside the passages, stays left open and the critique converges',
  },
  {
    id: 'C24', tests: T,
    prepare: every(LIB, "    else if (references === undefined && targets.has(finding.id)) {\n      finding.disposition = 'open';\n", "    else if (references === undefined && targets.has(finding.id)) {\n"),
    why: 'a left-open MAJOR the refine targeted, which the scoped critique does not judge, stays left open and the critique converges',
  },
  {
    id: 'C25', tests: T,
    prepare: every(LIB, "    else if (references === undefined && targets.has(finding.id)) {", "    else if (references === undefined && targets.has(finding.id) && finding.disposition !== 'resolved') {"),
    why: 'a resolved MAJOR a refine edits again and targets, which the scoped critique does not judge, stays resolved and the critique converges',
  },
  {
    id: 'C26', tests: T,
    prepare: every(LIB, '      && !references.every((r) => overlapsPassage(r.location, gen.passages, gen.artifact));', '      && !overlapsPassage(references.at(-1).location, gen.passages, gen.artifact);'),
    why: 'two resolved reports, one outside the passages, resolve an untargeted MAJOR when the one in a passage comes last',
  },
  {
    id: 'C27', tests: T,
    prepare: every(LIB, '    const accepted = ok && !unread;\n', "    const accepted = ok && !unread;\n    if (unread) {\n      finding.history.push({ generation: id, verdict: 'resolved-outside-passages' });\n      return;\n    }\n"),
    why: 'a resolution not taken skips the severity it reports and the left-open placement rule, and the critique converges',
  },
  {
    id: 'C28', tests: T,
    prepare: every(LIB, "    } else if (unread && finding.disposition !== 'left-open') {", '    } else if (false) {'),
    why: 'a resolved finding a scoped critique reports resolved outside the passages is reopened',
  },
  {
    id: 'S10', tests: T,
    prepare: every(STATE, "      findings: status.findings.filter((f) => f.disposition !== 'resolved' || decision.targets.includes(f.id)),", "      findings: status.findings.filter((f) => f.disposition !== 'resolved'),"),
    why: 'a resolved finding the refine targeted again reaches the reviewer with no entry to judge',
  },
  {
    id: 'S11', tests: T,
    prepare: every(LIB, "from: null, targets: outstandingTargets(ledger) };", 'from: null, targets: [] };'),
    why: "a partial critique drops the refine's targets, and a resolved one targeted again converges unreviewed",
  },
  {
    id: 'C29', tests: T,
    prepare: every(LIB, "verdict: gen.mode === 'partial' ? 'not-judged' : 'unresolved' });", "verdict: 'unresolved' });"),
    why: 'a target a partial lens did not judge counts as judged unresolved, and gates the next refine as recurring',
  },
  {
    id: 'S12', tests: T,
    prepare: every(LIB, "const TARGET_JUDGMENTS = new Set(['resolved', 'unresolved', 'not-reported']);", "const TARGET_JUDGMENTS = new Set(['resolved', 'unresolved', 'not-reported', 'not-judged']);"),
    why: "a partial critique's omission discharges a target, so the next partial critique resolves it on two verdicts",
  },
  {
    id: 'S13', tests: T,
    prepare: every(LIB, "      if (!(f.history ?? []).some((h) => h.generation > after && TARGET_JUDGMENTS.has(h.verdict))) out.push(t);", '      out.push(t);'),
    why: 'a target a critique already resolved is a target of every later partial critique',
  },
  {
    id: 'S14', tests: T,
    prepare: every(LIB, "    if (ledger.generations.some((g) => g.state === 'closed' && g.mode === 'full' && g.id > after)) continue;\n", ''),
    why: 'a resolved target a full critique did not report stays a target, and a later partial critique reopens it with no edit',
  },
  {
    id: 'U8', tests: T,
    prepare: every(STATE, "    const run = verb === 'critique' ?", '    const run = false ?'),
    why: "a lifecycle's critique phase notes no run, so the ledger hands refine a carry that misses its findings",
  },
  {
    id: 'U9', tests: T,
    prepare: every(LIB, '    else if (CRITIQUE_RESUME_RE.test(line) && all[i - 1] !== CRITIQUE_RUN_MARKER) n += 1;\n', ''),
    why: "an older release's critique, which notes the resume heading alone, goes uncounted",
  },
  {
    id: 'U10', tests: T,
    prepare: every(LIB, '    else if (CRITIQUE_RESUME_RE.test(line) && all[i - 1] !== CRITIQUE_RUN_MARKER) n += 1;', '    if (CRITIQUE_RESUME_RE.test(line)) n += 1;'),
    why: "the critique command's own run counts twice, so every critique after a refine is full",
  },
  {
    id: 'R11', tests: T,
    prepare: every(STATE, '  if (captured.flagged.length > 0) {', '  if (false) {'),
    why: 'an edit to an assume-unchanged file is left out of the tree a scoped critique converges on',
  },
  {
    id: 'R12', tests: T,
    prepare: every(SNAPSHOT, 'tree: snap.worktreeTree, flagged: [...new Set([...snap.assumeUnchanged, ...snap.skipWorktree])]', 'tree: snap.worktreeTree, flagged: [...new Set([...snap.assumeUnchanged])]'),
    why: 'an edit to a skip-worktree file is left out of the tree a scoped critique converges on',
  },
  // ── K: the convergence rule (C176) ────────────────────────────────────────
  {
    id: 'K1', tests: CC,
    prepare: every(LIB, '    if (round < DEFERRAL_ROUND && !atCap) reason = \'round\';', '    if (round < 1 && !atCap) reason = \'round\';'),
    why: "a first critique's MAJOR is deferred, so the loop converges before any refine",
  },
  {
    id: 'K2', tests: CC,
    prepare: every(LIB, "    else if (recurringBefore.has(fid)) reason = 'recurring';", "    else if (false) reason = 'recurring';"),
    why: 'a finding a refine already failed to fix is deferred instead of reaching the owner',
  },
  {
    id: 'K3', tests: CC,
    prepare: every(LIB, "    else if (finding.veto === true) reason = 'veto';", "    else if (references.some((r) => r.veto === true)) reason = 'veto';"),
    why: 'a veto flag holds for its own close only, so a later critique defers what a veto gate raised',
  },
  {
    id: 'K11', tests: CC,
    prepare: every(LIB, '      flag(finding, references);\n      judge(finding, references, { mustBeSingle: targets.has(finding.id) });\n', '      judge(finding, references, { mustBeSingle: targets.has(finding.id) });\n'),
    why: 'a veto or conflict raised on an earlier finding is never stored, so that finding is deferred like any MAJOR',
  },
  {
    id: 'K4', tests: CC,
    prepare: every(STATE, 'at_cap: critique && after >= limit', 'at_cap: critique && after > limit'),
    why: 'the critique cap fires one round late, so a subtask gets a fourth round of three',
  },
  {
    id: 'K5', tests: CC,
    prepare: every(STATE, '  const pending = critique && identity > entry && (assumeCounted || !critiqueAttemptFailed(frontmatter, identity));', '  const pending = critique && (assumeCounted || !critiqueAttemptFailed(frontmatter, identity));'),
    why: 'a finalize run again counts its critique twice, so the cap fires early',
  },
  {
    id: 'K7', tests: CC,
    prepare: every(STATE, '  const pending = critique && identity > entry && (assumeCounted || !critiqueAttemptFailed(frontmatter, identity));', '  const pending = critique && identity > entry;'),
    why: 'a critique whose peer attempt failed counts a round, so a failing peer spends the cap',
  },
  {
    id: 'K10', tests: CC,
    prepare: every(STATE, "    if (latest === undefined || String(a.recorded_at ?? '') >= String(latest.recorded_at ?? '')) latest = a;", '    latest = a;'),
    why: 'the critique counts on the attempt registered last, so a run finalized after a failed one registered later is left uncounted',
  },
  {
    id: 'K8', tests: CC,
    prepare: every(STATE, '  if (cap === undefined || !autopilotMode({ env: cap.env, host: cap.host }).active) return false;', '  if (cap === undefined) return false;'),
    why: 'an interactive critique counts a round, so a workflow the owner drives alone is capped',
  },
  {
    id: 'K9', tests: CC,
    prepare: every(STATE, '  if (capRefusal !== null) throw new Error(capRefusal);\n', ''),
    why: 'verify-request-check passes a request whose on_pass starts another round at the cap, so the finalize settles before the last write refuses',
  },
  {
    id: 'K6', tests: CC,
    prepare: every(LIB, " && finding.disposition !== 'resolved' && finding.disposition !== 'deferred') {", " && finding.disposition !== 'resolved') {"),
    why: 'a full critique that does not report a deferred finding resolves it, so its known limit is lost',
  },
  // ── K: the cap decision on findings (ADR-0072 Decision 2) ─────────────────
  {
    id: 'K12', tests: CD,
    prepare: every(STATE, "  if (findings.open_critical > 0 || findings.protected.length > 0) return { kind: 'gate',", "  if (findings.open_critical > 0) return { kind: 'gate',"),
    why: 'a recurring, peer-contested or veto finding left open at the cap is let through to commit instead of the critique-cap gate',
  },
  {
    id: 'K13', tests: CD,
    prepare: every(STATE, "  if (findings.open_major > 0) return { kind: 'defer',", "  if (false) return { kind: 'defer',"),
    why: 'a MAJOR left open and undeferred at the cap is committed with no known limit recorded',
  },
  {
    id: 'K14', tests: CD,
    prepare: every(STATE, "  if (!findings.known) return { kind: 'unknown', reason: findings.reason };\n", ''),
    why: 'a critique at the cap whose findings cannot be read ends the loop as if it were clean',
  },
  {
    id: 'K15', tests: CD,
    prepare: every(STATE, '    if ((clearTerminalMarker || requireOpen) && frontmatter.terminal_marker === true) frontmatter.terminal_marker = false;\n    if (countCritique) {\n      countCritiqueRound(frontmatter, body, { env, host, nextStep });\n      await recordCritiqueOutcome(workflowPath, frontmatter, body, { env, host, input: critiqueOutcome, now });\n      // ADR-0072 Decision 2 — the cap decided on the findings just recorded.\n      await assertCapFindings(workflowPath, frontmatter, body, { env, host, nextStep, input: critiqueOutcome, repoRoot: knownLimitsRepoRoot });\n', '    if ((clearTerminalMarker || requireOpen) && frontmatter.terminal_marker === true) frontmatter.terminal_marker = false;\n    if (countCritique) {\n      countCritiqueRound(frontmatter, body, { env, host, nextStep });\n      await recordCritiqueOutcome(workflowPath, frontmatter, body, { env, host, input: critiqueOutcome, now });\n'),
    why: "finish-verb's locked write takes a commit at the cap with a MAJOR open, so a finalize that skips the check before settle commits it",
  },
  {
    id: 'K16', tests: CD,
    prepare: every(LIB, '  if (atCap) {\n    for (const finding of next.findings) {', '  if (false) {\n    for (const finding of next.findings) {'),
    why: "a document's critique at the cap leaves its carried and left-open MAJORs open, so the subtask parks on the gate the cap was meant to end",
  },
  {
    id: 'K17', tests: CD,
    prepare: every(STATE, 'attempt.placeholder ? (attempt.noRun === true || attempt.judged === true) && !critiqueAttemptVouches(attempt) : !critiqueAttemptVouches(attempt)', '!attempt.placeholder && !critiqueAttemptVouches(attempt)'),
    why: 'the check before settle takes a no-run attempt that reviewed nothing as recorded, so it passes a commit at the cap that finish-verb refuses after settle (C1-F1)',
  },
  {
    id: 'K18', tests: CD,
    prepare: every(STATE, 'autopilot: true, assumeCounted: loopEnds, findings });', 'autopilot: true, findings });'),
    why: 'a critique at the cap whose peer run failed counts no round, so finish-verb skips the cap decision and commits deferrals no record holds (C1-F3)',
  },
  {
    id: 'K19', tests: CD,
    prepare: every(OUTCOME, 'const recurring = new Set(recurredFindings(ledger));', 'const recurring = new Set(recurredFindings(ledger).filter((fid) => open.some((f) => f.id === fid)));'),
    why: 'a recurred finding a later critique reported below MAJOR loses its protection, so the cap lets the loop end past it (C1-F5)',
  },
  {
    id: 'K20', tests: CD,
    prepare: every(STATE, 'if (runOutcome !== null) return {', 'if (false) return {'),
    why: 'the check before settle takes an open launched run as a review whatever its ledger says, so a failed peer at the cap passes it and finish-verb refuses after settle (C1-F1)',
  },
  {
    id: 'K21', tests: CD,
    prepare: every(STATE, '  const pend = sameRun ? old.pending : undefined;\n  if (attempt !== null) {', '  const pend = sameRun ? old.pending : undefined;\n  if (!assumeSettled && attempt !== null) {'),
    why: 'the check before settle skips the registration rule, so a replay of an older local-only finalize passes it and finish-verb refuses after settle (C1-F1)',
  },
  {
    id: 'K22', tests: CD,
    prepare: every(OUTCOME, 'protected: open.filter((f) => sticky.has(f.id) || PROTECTED_FLAGS', 'protected: open.filter((f) => PROTECTED_FLAGS'),
    why: 'a finding an earlier critique protected, restated plain and open at the cap, is no longer protected, so commit ends the loop past it (C2-F1)',
  },
  {
    id: 'K23', tests: CD,
    prepare: every(OUTCOME, '    if (f === undefined) {\n      throw new CritiqueOutcomeError(', '    if (f === undefined) {\n      continue;\n      throw new CritiqueOutcomeError('),
    why: 'a later findings file may leave out a finding an earlier critique protected, so it drops out of the cap decision (C2-F1)',
  },
  {
    id: 'K24', tests: CD,
    prepare: every(['plugins/engineer/scripts/phase7-commit.mjs'], '    deferredLimits = deferredAtCapLimits(await readCritiqueOutcome({ workflowPath }));', '    deferredLimits = null;'),
    why: 'executeMode no longer passes the deferred-at-cap list to its commits, so no commit of a split lists the findings deferred at the cap (C2-F3)',
  },
  {
    id: 'K25', tests: CD,
    prepare: every(['plugins/engineer/scripts/phase7-commit.mjs'], "read.state !== 'ok' || read.current !== true", "read.state !== 'ok'"),
    why: 'the commit body lists the deferrals of a record a retry superseded, which is not the latest critique\'s (C1-F2)',
  },
  {
    id: 'K26', tests: CD,
    prepare: every(STATE, "  if (!SETTLED_RUN_STATUSES.has(handle.status)) return { pending: 'run-not-ended' };", '  if (!SETTLED_RUN_STATUSES.has(handle.status)) return null;'),
    why: 'the check before settle takes a run not ended (abandoned, which settle records orphaned) as a review, so it passes a commit finish-verb refuses after settle (C1-F1)',
  },
  {
    id: 'K27', tests: CD,
    prepare: every(LIB, "    } else if (gen.mode === 'full' && atCap && gated(finding)) {", '    } else if (false) {'),
    why: 'a full document critique at the cap (the review dispatched again) resolves a CRITICAL or a vetoed finding by leaving it out, so the cap commits past it (C4-F1)',
  },
  {
    id: 'K28', tests: CD,
    prepare: every(OUTCOME, '  if (list === undefined || sameRun) return list;', '  return list;'),
    why: "a MAJOR an earlier critique run left open and the next lists open again is not recurring, so the cap defers it and commits (C4-F2)",
  },
  {
    id: 'K29', tests: CD,
    prepare: every(STATE, '    const autopilotAtCap = cap.at_cap && autopilotMode(', '    const autopilotAtCap = false && autopilotMode('),
    why: "critique-close never runs at the cap, so a document's open MAJORs are never deferred and every document subtask parks on the gate (C4-F4)",
  },
  // ── ADR-0073 Decision 5 item 1 (amendment of 2026-12-13): the refine-cap
  // resolution as the ledger's third deferral writer, and its reader (K-4) ──
  {
    id: 'Q1', tests: [...TL, ...CC],
    prepare: every(LIB, "      const shown = references.some((r) => r.reopen !== undefined || r.severity === 'CRITICAL' || r.veto === true || r.conflict === true);\n", '      const shown = true;\n'),
    why: 'a critique that restates a refine-cap limit reopens it, and the limit loops back into refine (K-4)',
  },
  {
    id: 'Q2', tests: TL,
    prepare: every(LIB, '      if (finding === undefined || !activeLimit(finding) || finding.known_limit.id !== f.reopen.limit) {\n', '      if (finding === undefined || !activeLimit(finding)) {\n'),
    why: 'a reopen naming another limit\'s id reopens this one',
  },
  {
    id: 'Q3', tests: TL,
    prepare: every(LIB, "      if (references === undefined) {\n        finding.history.push({ generation: id, verdict: 'not-judged', limit: 'kept' });\n", "      if (references === undefined) {\n        if (targets.has(finding.id)) finding.disposition = 'open';\n        finding.history.push({ generation: id, verdict: 'not-judged', limit: 'kept' });\n"),
    why: 'a refine-cap limit a refine once targeted is reopened by a scoped or partial critique that does not report it',
  },
  {
    id: 'Q4', tests: TL,
    prepare: every(LIB, "    if (f.severity === 'CRITICAL' || recurred.has(f.id) || f.veto === true || f.conflict === true) {\n", "    if (f.severity === 'CRITICAL') {\n"),
    why: 'a recurred, vetoed or contested MAJOR becomes a refine-cap limit without the owner gate',
  },
  {
    id: 'Q5', tests: TL,
    prepare: every(LIB, "  if (last === undefined || last.id !== generation) return 'stale-generation';\n", "  if (last === undefined) return 'stale-generation';\n"),
    why: 'a decision made on an older critique is applied after a newer one judged again',
  },
  {
    id: 'Q6', tests: TL,
    prepare: every(LIB, "  if (unrecordedCritique(ledger, entries, 0)) return 'unrecorded-critique';\n", ''),
    why: 'a decision is made and applied while a critique ran that the ledger never recorded',
  },
  {
    id: 'Q7', tests: TL,
    prepare: every(STATE, "  const gate = limitsInert(env, host, 'review-limits-defer');\n  if (gate.inert) return gate.out;\n", "  const gate = limitsInert(env, host, 'review-limits-defer');\n"),
    why: 'review-limits-defer writes the ledger under an autopilot run, past refine\'s interactive budget',
  },
  {
    id: 'Q8', tests: TL,
    prepare: every(STATE, "    if (op.state !== 'applied') throw new Error(`review-limits-defer: the operation ${opId} is ${op.state}: run known-limits-write again to complete it, then defer; nothing was written`);\n", ''),
    why: 'a limit is deferred in the ledger while the write of its entry is still pending',
  },
  {
    id: 'Q9', tests: TL,
    prepare: every(LIB, " || !K_ID_RE.test(kId ?? '') || accepted.includes(kId)) continue;\n", " || !K_ID_RE.test(kId ?? '')) continue;\n"),
    why: 'the reconcile removes an entry an owner gate accepted',
  },
  {
    id: 'Q10', tests: TL,
    prepare: every(STATE, "      if (where === 'before' && pending.limit_removal !== undefined\n", "      if (false && where === 'before' && pending.limit_removal !== undefined\n"),
    why: 'an interrupted removal is applied after the ledger that decided it was replaced (G3)',
  },
  {
    id: 'Q11', tests: TL,
    prepare: every(LIB, "    && typeof f.defer_reason === 'string' && f.known_limit.reason_sha256 === sha256(f.defer_reason);\n", '    ;\n'),
    why: 'the provenance an older reader leaves after it defers the finding again reads as an active limit (G5)',
  },
  // The S5 code review (plan-verify-20261213T054512Z-2ec8fe), items 1 to 10.
  {
    id: 'Q12', tests: TL,
    prepare: every(LIB, '  const evidence = limitEvidenceProblem(runs, {\n', '  const evidence = null && limitEvidenceProblem(runs, {\n'),
    why: 'a decision is recorded on a refine run, pass or exit the refine-run record does not hold (item 1)',
  },
  {
    id: 'Q13', tests: TL,
    prepare: every(LIB, "  if (named !== latest) return 'superseded-pass';\n", ''),
    why: 'a decision whose pass a later settled pass superseded is still applied (item 1)',
  },
  {
    id: 'Q14', tests: TL,
    prepare: every(STATE, '    if (last !== null && record.ops.indexOf(last) > record.ops.indexOf(op)) return refuse(', '    if (false) return refuse('),
    why: 'an older write applies the deferral after a later one rewrote its entry (item 2)',
  },
  {
    id: 'Q15', tests: TL,
    prepare: every(STATE, '    if (e.severity !== it.severity) return refuse(', '    if (false) return refuse('),
    why: 'a MAJOR is deferred while the section holds its entry as MINOR (item 2)',
  },
  {
    id: 'Q16', tests: TL,
    prepare: every(STATE, '        fail(path, section.error);\n        continue;\n      }\n      if (section.gone) continue;\n', '        continue;\n      }\n      if (section.gone) continue;\n'),
    why: 'the reconcile skips a document it cannot read and reports success with the limit still shown (item 3)',
  },
  {
    id: 'Q17', tests: TL,
    prepare: every(STATE, '        if (pending.limit_decision !== undefined) {\n', '        if (false) {\n'),
    why: 'an interrupted write is replayed for a decision that no longer stands, an update included (item 4, C1-F2)',
  },
  {
    id: 'Q18', tests: TL,
    prepare: every(STATE, "    for (const d of (ledger.limit_decisions ?? []).filter((x) => x.kind === 'defer' && x.state === 'pending')) {\n", '    for (const d of []) {\n'),
    why: 'a deferral left pending between its write and its application is never recovered (item 4)',
  },
  {
    id: 'Q19', tests: TL,
    prepare: every(LIB, '  if (problem !== null) throw refusal(`no removal is decided while', '  if (false) throw refusal(`no removal is decided while'),
    why: 'a removal is decided again on a critique a newer open one is judging (item 5)',
  },
  {
    id: 'Q20', tests: TL,
    prepare: every(LIB, '  if (bindingProblem(ledger, decision.ledger_generation, entries) !== null) return false;\n', ''),
    why: 'an interrupted removal is replayed while a critique is open or ran unrecorded (item 5)',
  },
  {
    id: 'Q21', tests: TL,
    prepare: every(STATE, '      const guard = (text) => (knownLimitsSha(text) === readSha ? null :', '      const guard = (text) => (true ? null :'),
    why: 'the reconcile removes an entry rewritten as accepted after it decided the removal (item 6)',
  },
  {
    id: 'Q22', tests: TL,
    prepare: every(STATE, " take_out: takeOut(code !== 'runs-unreadable' && code !== 'critiques-unreadable'),\n", ' take_out: takeOut(true),\n'),
    why: 'a deferral refused on a record it cannot read names its entries to take out, though the reconcile would keep its decision pending (m2)',
  },
  // C1-F15: take_out's guards and the deferral's accepted check, each alone.
  // Q23b (a later write's entry) and Q23c (an accepted entry) are gone with
  // the second refine pass: take_out is the reconcile's predicate (Q23), and
  // an entry another write rewrote, an owner's acceptance included, no
  // longer reads as the decision's write wrote it (Q52), so dropping either
  // guard alone is an equivalent mutation.
  {
    id: 'Q23', tests: TL,
    prepare: every(STATE, '  return limitRemovals(view, decision.path, mine, accepted).map((it) => it.k_id);\n', '  return mine.map((c) => c.k_id);\n'),
    why: 'a withdrawn deferral names the entry an active replacement or a pending decision holds to take out (item 7, C1-F15, m2)',
  },
  {
    id: 'Q23d', tests: TL,
    prepare: every(STATE, '    if (e.accepted === true) return refuse(', '    if (false) return refuse('),
    why: 'a deferral is applied to an entry the owner accepted since its write (C1-F15)',
  },
  {
    id: 'Q24', tests: TL,
    prepare: every(LIB, '    && isKnownLimit(f.known_limit) && f.deferred_in === f.known_limit.generation\n', '    && isKnownLimit(f.known_limit)\n'),
    why: 'a critique deferral that copies a removed limit\'s reason reactivates the limit (item 9)',
  },
  {
    id: 'Q25', tests: TL,
    prepare: every(LIB, '    if (!carries) {\n', '    if (false) {\n'),
    why: 'an applied decision answers already for another write, leaving its new entry beside an open finding (item 10)',
  },
  {
    id: 'Q26', tests: TL,
    prepare: every(OUTCOME, ' || recurring.has(f.id) || reopened(f)).map((f) => f.id),\n', ' || recurring.has(f.id)).map((f) => f.id),\n'),
    why: 'the cap decision defers a refine-cap limit the close reopened and refused to defer (item 8)',
  },
  // The S5 critique, refine pass 1 (C1-F1 to C1-F13).
  {
    id: 'Q27', tests: TL,
    prepare: every(STATE, '  if (pending && op.limit_decision !== decision.id) {\n', '  if (false) {\n'),
    why: 'a plain write of the same keys applies a decision it was not made for (C1-F1)',
  },
  {
    id: 'Q28', tests: TL,
    prepare: every(STATE, " && o.state === 'applied' && o.limit_decision === decision.id) ?? null;\n", " && o.state === 'applied') ?? null;\n"),
    why: 'the reconcile recovers a pending deferral from a write that does not carry its id (C1-F1)',
  },
  {
    id: 'Q29', tests: TL,
    prepare: every(STATE, "    if (kept === undefined || JSON.stringify(kept) !== JSON.stringify(e)) return 'accepted-entry';\n", ''),
    why: 'a write for a decision replaces an entry the owner accepted (C1-F2)',
  },
  {
    id: 'Q30', tests: TL,
    prepare: every(STATE, "    if (e === undefined || e.accepted === true || e.severity !== it.severity || e.statement !== it.statement) return 'not-as-decided';\n", ''),
    why: 'a write for a decision holds its entries otherwise than decided (C1-F2)',
  },
  {
    id: 'Q31', tests: TL,
    prepare: every(LIB, "  if (found.state === 'incomplete') return 'run-incomplete';\n", ''),
    why: 'a run that ended incomplete is evidence for a limit (C1-F3)',
  },
  {
    id: 'Q32', tests: TL,
    prepare: every(LIB, "some((x) => paths.includes(x)))) return 'unreviewed-edits';\n", "some((x) => paths.includes(x)))) return null;\n"),
    why: 'a rollback that kept an unreviewed edit to the document leaves the evidence standing (C1-F3)',
  },
  {
    id: 'Q33', tests: TL,
    prepare: every(LIB, "    return fed !== undefined && fed.id === evidenceAttempt ? null : 'evidence-mismatch';\n", '    return null;\n'),
    why: 'with no pass settled, any attempt id is taken as the evidence (C1-F3)',
  },
  {
    id: 'Q34', tests: TL,
    prepare: every(STATE, "  if (review.state !== 'ok' && review.state !== 'absent') return null;\n", ''),
    why: 'a review attempt record that cannot be read reads as no critique, not as unreadable (C1-F3)',
  },
  {
    id: 'Q35', tests: TL,
    prepare: every(LIB, '    if (!wrote || !limitEntryUnheld(', '    if (!limitEntryUnheld('),
    why: 'the reconcile removes a MINOR or already-deferred entry a decision\'s write listed (C1-F4)',
  },
  {
    id: 'Q36', tests: TL,
    prepare: every(LIB, '    && ids.has(it.finding) && it.key === ledgerKey(ledger.ledger_id, it.finding)', '    && true'),
    why: 'a removal naming a finding the ledger does not hold, or another ledger\'s key, is recorded (C1-F5)',
  },
  {
    id: 'Q37', tests: TL,
    prepare: every(STATE, '      const unheld = unheldLimits(ledger, path, section.entries);\n', '      const unheld = [];\n'),
    why: 'the reconcile leaves a limit active whose entry is gone from the section (C1-F6)',
  },
  {
    id: 'Q38', tests: TL,
    prepare: every(STATE, "    else if (e.severity !== 'MAJOR' || sha256Of(e.statement) !== f.known_limit.statement_sha256) {\n", "    else if (e.severity !== 'MAJOR') {\n"),
    why: 'a retried deferral answers already while its entry was reworded by hand (C1-F6)',
  },
  {
    id: 'Q39', tests: TL,
    prepare: every(STATE, '    && (o.assigned.some((a) => a.id === id && a.changed !== false) || o.removed.includes(id))) ?? null;\n', '    && (o.assigned.some((a) => a.id === id) || o.removed.includes(id))) ?? null;\n'),
    why: 'a decision\'s write that bound or listed an entry unchanged owns it: withdrawn, it names it to take out, and the reconcile removes it (C1-F7, M2)',
  },
  // Q40 is gone with the second refine pass: an entry whose text a plain
  // write last changed carries no decision, so limitRemovals finds no write
  // of it (no item, no deferral in its finding's history) and keeps it;
  // dropping decisionWritten's own check alone is an equivalent mutation.
  {
    id: 'Q41', tests: TL,
    prepare: every(STATE, '    if (ledger.ledger_id !== expect.ledger) throw', '    if (false) throw'),
    why: 'the reconcile runs on a ledger other than the one the close named (C1-F8)',
  },
  {
    id: 'Q42', tests: TL,
    prepare: every(STATE, '    if (last !== expect.generation) throw', '    if (false) throw'),
    why: 'the reconcile runs after another critique closed than the one that named it (C1-F8)',
  },
  {
    id: 'Q43', tests: TL,
    prepare: every(STATE, '    ledger = await readReviewLedger(paths, frontmatter.workflow_id);\n  } catch (err) {\n    if (err instanceof ReviewScopeError) throw new Error(`known-limits-reconcile: the review ledger cannot be read', '    ledger = await readReviewLedger(paths, frontmatter.workflow_id).catch(() => null);\n  } catch (err) {\n    if (err instanceof ReviewScopeError) throw new Error(`known-limits-reconcile: the review ledger cannot be read'),
    why: 'the reconcile reads an unreadable ledger as none and succeeds (C1-F8)',
  },
  {
    id: 'Q44', tests: TL,
    prepare: every(STATE, '    if (outstanding.length === 0 && lapsed.length === 0) return { ...gate.out, failed };\n', '    return { ...gate.out, failed };\n'),
    why: 'an autopilot reconcile passes an interactive limit a critique reopened, its entry still shown (C1-F9)',
  },
  {
    id: 'Q45', tests: TL,
    prepare: every(LIB, '    if (reopenedIn(f, generation)) {\n', '    if (false) {\n'),
    why: 'a limit is deferred again on the critique that reopened it (C1-F10)',
  },
  {
    id: 'Q46', tests: TL,
    prepare: every(STATE, '    if (req === null && pending === undefined) return { replayed };\n', ''),
    why: 'a reconcile with nothing recorded reads the checkout (C1-F13)',
  },
  {
    id: 'Q47', tests: TL,
    prepare: every(LIB, '      ...(activeLimit(f) ? { limit: f.known_limit.id } : {}),\n', '      ...(f.known_limit ? { limit: f.known_limit.id } : {}),\n'),
    why: 'the review status names a former limit\'s id after a critique copied its reason (C1-F11)',
  },
  // Its verification (refine-verify-20261213T075517Z-a77537): M1 to M7.
  {
    id: 'Q48', tests: TL,
    prepare: every(STATE, '  const { frontmatter, entries, ledger } = await reconcileLedger(workflowPath, expect);\n', '  const { frontmatter, entries, ledger } = await reconcileLedger(workflowPath, null);\n'),
    why: 'an autopilot reconcile runs on a ledger or generation other than the close named (M1)',
  },
  {
    id: 'Q49', tests: TL,
    prepare: every(STATE, '    out.lapsed.push(...lapseLimits(view, unheldLimits(view, path, section.entries)).lapsed);\n', ''),
    why: 'an autopilot reconcile passes a limit whose entry was deleted (M1)',
  },
  {
    id: 'Q50', tests: TL,
    prepare: every(STATE, '    if (outstanding.length === 0 && lapsed.length === 0) return { ...gate.out, failed };\n', '    if (outstanding.length === 0 && lapsed.length === 0) return { ...gate.out, failed: [] };\n'),
    why: 'an autopilot reconcile that cannot read a section succeeds (M1)',
  },
  {
    id: 'Q51', tests: TL,
    prepare: every(KL, '      return d === undefined ? { id, key, new: n } : { id, key, new: n, changed: d.from !== d.to,', '      return d === undefined ? { id, key, new: n } : { id, key, new: n, changed: true,'),
    why: 'a write that lists an entry unchanged is recorded as changing it, and takes it over (M2)',
  },
  {
    id: 'Q52', tests: TL,
    prepare: every(STATE, "    const intact = typeof a.entry_sha256 === 'string' && sectionText !== null && knownLimitEntryDigest(sectionText, e.id) === a.entry_sha256;\n", '    const intact = true;\n'),
    why: 'the reconcile removes an entry rewritten by hand since its decision wrote it (M3)',
  },
  {
    id: 'Q53', tests: TL,
    prepare: every(LIB, "  if (found.passes.some((p) => p.state === 'open')) return 'pass-open';\n", ''),
    why: 'a decision is recorded or applied while a pass is open, its rollback in progress (M4)',
  },
  {
    id: 'Q54', tests: TL,
    prepare: every(LIB, "  return critiques.filter((c) => typeof c?.completed === 'string' && Date.parse(c.completed) <= start)\n", "  return critiques.filter((c) => typeof c?.began === 'string' && Date.parse(c.began) < start)\n"),
    why: 'a critique begun before the run but completed after it started is taken as its evidence (M5)',
  },
  {
    id: 'Q55', tests: TL,
    prepare: every(LIB, "  return late ? 'finding-after-run' : null;\n", '  return null;\n'),
    why: 'a settled pass defers a finding a critique raised after its run started (M5)',
  },
  {
    id: 'Q56', tests: TL,
    prepare: every(STATE, '\n          || (expect !== null && out.removals_held !== undefined) ? 1 : 0;\n', ' ? 1 : 0;\n'),
    why: 'a bound reconcile that could decide no removal exits 0, and the block goes on (M7)',
  },
  // Its second verification (refine-verify-20261213T090741Z-d48e30).
  {
    id: 'Q57', tests: TL,
    prepare: every(STATE, '    if (made) record = recordKnownLimitsApplied(record, { opId: pending.id, now: isoUtc(now) });\n', ''),
    why: 'an autopilot reconcile misses a decision\'s write that reached the file before its acknowledgement (#1)',
  },
  {
    id: 'Q58', tests: TL,
    prepare: every(STATE, '    refusal = await knownLimitsGateRefusal({ workflowPath, repoRoot, env });\n', ''),
    why: 'the critique cap check ends the loop under autopilot past an outstanding known limit (#2)',
  },
  {
    id: 'Q59', tests: TL,
    prepare: every(STATE, '    const last = lastTextOp(record, op.path, a.id);\n', "    const last = [...record.ops].reverse().find((o) => o.path === op.path && o.state === 'applied' && o.assigned.some((x) => x.id === a.id)) ?? null;\n"),
    why: 'a write that lists an entry unchanged reads as a later write of it, and the pending deferral is withdrawn (#3)',
  },
  {
    id: 'Q60', tests: TL,
    prepare: every(LIB, '    .reduce((best, c) => (best === undefined || Date.parse(c.completed) >= Date.parse(best.completed) ? c : best), undefined);\n', '    .at(-1);\n'),
    why: 'the critique listed last, not the one completed last, is taken as the run\'s evidence (#4)',
  },
  {
    id: 'Q61', tests: TL,
    prepare: every(STATE, "      if (r.refused === undefined && r.outcome !== 'withdrawn') return [];\n", ''),
    why: 'a refused earlier write names an entry the decision\'s latest write still applies to take out (#5)',
  },
  {
    id: 'Q62', tests: TL,
    prepare: every(STATE, '      if (rewritten.length > 0) failed.push({ path, reason: rewrittenReason(path, rewritten) });\n', '      if (rewritten.length > 0) fail(path, rewrittenReason(path, rewritten));\n'),
    why: 'one rewritten entry hides another limit\'s lapse on its path (#7)',
  },
  {
    id: 'Q63', tests: TL,
    prepare: every(STATE, '  return limitDecisionProblem(ledger, decision, { entries: critiqueEntries(body), runs: decodeRefineRuns(frontmatter[REFINE_RUNS_KEY]), critiques: critiqueEvidence(frontmatter) });\n', "  return ((p) => (p === 'pass-open' ? null : p))(limitDecisionProblem(ledger, decision, { entries: critiqueEntries(body), runs: decodeRefineRuns(frontmatter[REFINE_RUNS_KEY]), critiques: critiqueEvidence(frontmatter) }));\n"),
    why: 'a decision\'s write, or its replay, is made while a pass is open (#12)',
  },
  {
    id: 'Q65', tests: TL,
    prepare: every(LIB, '        // Open, it shows no deferral reason (#10).\n        delete finding.defer_reason;\n', ''),
    why: 'a reopened limit\'s finding still shows its deferral reason (#10)',
  },
  {
    id: 'Q66', tests: TL,
    prepare: every(STATE, '    const gate = await knownLimitsGateRefusal({ workflowPath, repoRoot, env });\n    if (gate !== null) throw new Error(gate);\n', ''),
    why: 'finish-verb\'s locked write ends the critique past an outstanding limit that its finalize\'s check missed (verify #1)',
  },
  {
    id: 'Q67', tests: TL,
    prepare: every(STATE, '    const r = judgeDeferral({ ledger: view, decisionId: d.id, op, record, held: section.entries, heldText: section.text, entries, runs, critiques, nowIso });\n', '    const r = { ledger: view };\n'),
    why: 'the autopilot reconcile keeps a pending deferral whose write no longer stands, and misses the entry the interactive one removes (verify #6)',
  },
  {
    id: 'Q68', tests: TL,
    prepare: every(STATE, "completedSynthesis(a) && typeof a.recorded_at === 'string')", "completedSynthesis(a) && attemptBegan(a) !== null && typeof a.recorded_at === 'string')"),
    why: 'a critique whose record names no registration time is passed over, and an older synthesis taken as the run\'s evidence (verify #4)',
  },
  {
    id: 'Q69', tests: TL,
    prepare: every(LIB, '        delete finding.deferred_in;\n        reopenedNow.add(finding.id);\n', '        reopenedNow.add(finding.id);\n'),
    why: 'a reopened limit\'s finding keeps the generation it was deferred in (verify #11)',
  },  // ADR-0073 Decision 3, exit (b) (implementation note of 2026-12-20, S13).
  {
    id: 'Q70', tests: TL,
    prepare: every(LIB, "    if ((found.rejected_batches ?? 0) < REJECTED_BATCHES_LIMIT) return 'no-settled-pass';\n", ''),
    why: 'a run that merely settled no pass yet, no batch rejected, defers a limit on the critique that fed it',
  },
  {
    id: 'Q71', tests: TL,
    prepare: every(LIB, "    if (at !== null && at.path.trim() !== '' && knownPath(at.path, new Set([it.path])) === null) {\n", '    if (false) {\n'),
    why: 'a limit named for another document than its finding was found in is proposed: that document is written and the finding deferred, its own text left as it was',
  },
];
