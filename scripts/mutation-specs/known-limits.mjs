// Mutation spec — do the Known limits tests catch the defects they exist for?
// (ADR-0073 Decision 5, items 1, 4 and 5, implementation note of 2026-12-11:
// lib/known-limits.mjs and state.mjs writeKnownLimits and
// knownLimitsEvidence)
//
// Run: npm run mutate -- scripts/mutation-specs/known-limits.mjs
//
// WHY THIS NEEDS A SPEC AT ALL. The evidence is what lets exit (b) close a
// refine run on a tree no reviewer saw: one that carries an edit beside the
// limits write, in another file, or from another run vouches for an
// unreviewed change. The writer replaces the owner's document: one that
// writes over a concurrent edit, or completes an interrupted write onto a
// file that moved on, destroys work, and one that reuses an id makes two
// limits one. Each guard below fails closed, and its case removes it.
//
// Groups: F the section's form and ids (lib/known-limits.mjs, engineer's
// generated copy, which its in-process cases load), W the writer and E the
// evidence (state.mjs, founder's generated copy, which the checkout cases
// load).

const T = 'tests/persona-pipeline/test-known-limits.mjs';

const LIB = 'plugins/engineer/scripts/lib/known-limits.mjs';
const STATE = 'plugins/founder/scripts/state.mjs';

const TIME = 'tests/persona-pipeline/test-known-limits-name-time.mjs';

export const TESTS = [T];

export const MUTATIONS = [
  // ---- F: the section's form and ids ---------------------------------------
  {
    id: 'F1', file: LIB, tests: [T],
    from: '  if (parsed === null || renderSection(parsed, eol) !== text.slice(start)) {\n',
    to: '  if (parsed === null) {\n',
    why: 'a hand edit inside the section that still parses (entries out of id order) is read as the canonical section, and a later write rewrites it',
  },
  {
    id: 'F2', file: LIB, tests: [T],
    from: '  let high = Math.max(mark.issued ?? 0, section ? section.counter - 1 : 0, ...[...byId.keys()].map(idNumber));\n',
    to: '  let high = Math.max(0, ...[...byId.keys()].map(idNumber));\n',
    why: 'an id removed from the section is issued again, so two limits share one id',
  },
  {
    id: 'F3', file: LIB, tests: [T],
    from: '  return typeof text === \'string\' && (DISCOVERY_BRACKET_RE.test(text) || DISCOVERY_TAG_RE.test(text));\n',
    to: '  return false;\n',
    why: 'a source-of-discovery label is saved in the artifact, which then says a peer ran',
  },
  {
    id: 'F4', tests: [T],
    prepare: (copy, tools) => {
      tools.applyEdit(copy, { file: LIB, from: "  if (back.cut !== cut || back.section === null || renderSection(back.section, eol) !== sectionText) {\n", to: '  if (false) {\n' });
      tools.applyEdit(copy, { file: LIB, from: "    fail(`the document's end does not take a closing section (${err.message}): close what is open at its end first`, 'end-unfit');\n", to: '    back = { cut, section: null };\n' });
    },
    why: 'the read-back check skipped, a section appended into an unclosed fence is written where no reader finds it',
  },
  {
    id: 'F5', file: LIB, tests: [T],
    from: "  if (before.slice(0, op.cut) !== prefix || sha256(prefix) !== op.prefix_sha256) return 'the text before the section differs';\n",
    to: '',
    why: 'the proof accepts two versions whose text before the section differs',
  },
  // ---- W: the writer --------------------------------------------------------
  {
    id: 'W1', file: STATE, tests: [T],
    from: "      if (where === 'third') {\n",
    to: '      if (false) {\n',
    why: 'an interrupted write is completed onto a file someone edited since, overwriting the edit',
  },
  {
    id: 'W6', file: STATE, tests: [T],
    from: "        const why = proveKnownLimitsOperation(prev, target_, pending);\n",
    to: '        const why = null;\n',
    // For every record the writer itself makes, pendingTarget and the two
    // whole-file hashes already fix both versions: the case is killed by a
    // record edited by hand, its region and that region's hash in agreement.
    why: 'an interrupted write is completed from a record that does not prove against the file, writing what no plan made',
  },
  {
    id: 'E8', file: STATE, tests: [T],
    from: " && o.run === runId && afterReview(o))\n",
    to: " && o.run === runId)\n",
    why: 'a write made before the review began explains a hand edit that restored its text after it',
  },
  {
    id: 'E9', file: STATE, tests: [T],
    from: "    root = knownLimitsRoot(repoRoot, workflowPath, frontmatter);\n  } catch (err) {\n    return end('not-comparable',",
    to: "    root = { top: repoRoot, git: true };\n  } catch (err) {\n    return end('not-comparable',",
    why: 'another clone on the workflow\'s branch, holding the reviewed tree, vouches for this checkout',
  },
  {
    id: 'E10', file: STATE, tests: [T],
    from: "    if (ops.some((o) => o.path === p && o.state === 'pending')) note({ path: p, outcome: 'not-comparable', reason: 'operation-pending' });\n",
    to: '',
    why: 'a write recorded but not yet made on an unchanged artifact is carried',
  },
  {
    id: 'W2', file: STATE, tests: [T],
    from: "    if (st === null || !st.isFile() || st.ino !== target.ino || st.dev !== target.dev || (st.mode & 0o7777) !== target.mode\n      || !readFileSync(target.abs).equals(Buffer.from(before, 'utf8'))) {\n",
    to: '    if (false) {\n',
    why: 'a concurrent edit made after the read is overwritten by the rename',
  },
  {
    id: 'W3', file: STATE, tests: [T],
    from: "    const unresolved = unresolvedAccepted(plan.entries, body);\n    if (unresolved.length > 0) {\n",
    to: "    const unresolved = unresolvedAccepted(plan.entries, body);\n    if (false) {\n",
    why: 'an accepted entry, requested or already in the section, names an owner decision the workflow never recorded',
  },
  {
    id: 'W4', file: STATE, tests: [T],
    from: '  if (real !== abs) throw new Error(`${path} is reached through a symbolic link (it resolves to ${real})`);\n',
    to: '',
    why: 'a document reached through a symbolic directory is written outside its path',
  },
  {
    id: 'W5', file: STATE, tests: [T],
    from: "    if (branch !== frontmatter.git_baseline?.branch) {\n      throw new Error(`the checkout ${real} is on",
    to: "    if (false) {\n      throw new Error(`the checkout ${real} is on",
    why: 'a checkout of another branch writes the limits of this workflow\'s deliverable',
  },
  // ---- E: the evidence -----------------------------------------------------
  {
    id: 'E1', file: STATE, tests: [T],
    from: "    if (!scope.has(c.path)) entry.reason = 'outside-scope';\n",
    to: "    if (false) entry.reason = 'outside-scope';\n",
    why: 'an edit in a file outside the artifact scope is not left, and the run closes over it',
  },
  {
    id: 'E2', file: STATE, tests: [T],
    from: "    else if (c.oldMode !== c.newMode) entry.reason = 'mode-changed';\n",
    to: '',
    why: 'a mode change since the review is carried as if only the limits were written',
  },
  {
    id: 'E3', file: STATE, tests: [T],
    from: '      if (step > 0 && blob === c.oldBlob) {\n',
    to: '      if (step > 0) {\n',
    why: 'one recorded operation carries the file whatever it held before the write, so an edit made before it passes',
  },
  {
    id: 'E4', tests: [T],
    prepare: (copy, tools) => {
      tools.applyEdit(copy, { file: STATE, from: " && o.state === 'applied' && o.run === runId && afterReview(o))\n", to: " && o.run === runId && afterReview(o))\n" });
      tools.applyEdit(copy, { file: STATE, from: "    if (ops.some((o) => o.path === p && o.state === 'pending')) note({ path: p, outcome: 'not-comparable', reason: 'operation-pending' });\n", to: '' });
      tools.applyEdit(copy, { file: STATE, from: "    if (ops.some((o) => o.path === c.path && o.state === 'pending')) continue;\n", to: '' });
    },
    why: 'a write still pending is carried as if it had been made',
  },
  {
    id: 'E7', file: STATE, tests: [T],
    from: " && o.state === 'applied' && o.run === runId && afterReview(o))\n",
    to: " && o.state === 'applied' && afterReview(o))\n",
    why: 'a write recorded in another refine run is carried as this run\'s',
  },
  {
    id: 'E5', file: STATE, tests: [T],
    from: "    if (!match) note({ path: p, outcome: 'left', reason: 'limit-set-mismatch' });\n",
    to: '',
    why: 'an artifact holding fewer limits than the clear expects is carried',
  },
  {
    id: 'E6', file: STATE, tests: [T],
    from: "  if (isNoRunAttempt(attempt)) return end('unavailable', 'evidence-local-only');\n",
    to: '',
    why: 'a local-only evidence attempt, which recorded no tree, is read as if it had one',
  },
  // ---- Added by the refine of 2026-12-12 (critique C1-F1..F11) -------------
  {
    id: 'F6', file: LIB, tests: [T],
    from: "  if (text.startsWith('\\ufeff')) fail(",
    to: "  if (false) fail(",
    why: 'a document that opens with a byte-order mark is written, its mark kept before the text a reader compares',
  },
  {
    id: 'F7', file: LIB, tests: [T],
    from: "  const keys = { ...op.prior_keys };\n",
    to: "  const keys = { ...(out.paths[op.path]?.keys ?? {}) };\n",
    why: 'a withdrawn write keeps the keys it bound, so a later upsert by a key finds an id no section holds',
  },
  {
    id: 'E11', file: STATE, tests: [T],
    from: '    const afterReview = (o) => knownLimitsSecond(o.recorded_at) > cutoff;\n',
    to: '    const afterReview = (o) => knownLimitsSecond(o.recorded_at) >= cutoff;\n',
    why: 'a write recorded in the second the review registered, which may have come before it, explains a hand edit made after it',
  },
  {
    id: 'E12', file: STATE, tests: [T],
    from: "      entries = documentKnownLimitEntries(decodeDocumentText(bytes, p));\n",
    to: "      entries = documentKnownLimitEntries(readFileSync(join(top, p), 'utf8'));\n",
    why: 'the limit set is read from the live file, which an edit after the capture can change, not from the tree compared',
  },
  {
    id: 'E13', file: STATE, tests: [T],
    from: '      current = decodeDocumentText(bytes, c.path);\n',
    to: "      current = new TextDecoder('utf-8').decode(bytes);\n",
    why: 'a byte-order mark put before the written text is dropped when the file is read, so the change no write made is carried',
  },
  {
    id: 'E14', file: STATE, tests: [T],
    from: "    if (unresolved.length > 0) note({ path: p, outcome: 'left', reason: `accepted-without-resolution:${unresolved.map((e) => e.id).join(',')}` });\n",
    to: '',
    why: 'an accepted entry the workflow records no owner resolution of is carried',
  },

  {
    id: 'W7', file: STATE, tests: [T],
    from: "      if (where === 'before' && t.mode !== pending.mode) {\n",
    to: '      if (false) {\n',
    why: 'an interrupted write is completed over a file whose mode changed since it was recorded, resetting the mode',
  },
  {
    id: 'W8', file: STATE, tests: [T],
    from: "        throw await withdraw(`its document cannot be reached now (${err.message})`);\n",
    to: '        throw err;\n',
    why: 'a pending write whose document is gone blocks every later write of the workflow',
  },
  {
    id: 'E15', file: STATE, tests: [T],
    from: "  if (gitOut(top, ['config', '--type=bool', 'core.filemode'])?.trim() === 'false') return end('not-comparable', 'core-filemode-false');\n",
    to: '',
    why: 'with core.filemode false a capture takes each mode from the index, so a mode change since the review is carried',
  },
  {
    id: 'W9', file: STATE, tests: [T],
    from: '      fitted(recordKnownLimitsApplied(recorded, { opId, now: nowIso }), 2, true, opId);\n      await persist(recorded);\n',
    to: '      await persist(recorded);\n',
    why: 'near the record\'s bound the file is replaced and its acknowledgement then cannot be recorded, leaving the write pending on a written file',
  },
  // ---- Added by the refine's second pass (refine-verify of 2026-12-12) -----
  {
    id: 'E16', file: STATE, tests: [T],
    from: "  if (override !== null) return end('not-comparable', `git-environment:${override}`);\n",
    to: '',
    why: 'a git configuration in the environment (core.filemode false) holds for the capture and not for the evidence\'s own read of it, so a mode change is carried',
  },
  {
    id: 'E17', file: STATE, tests: [T],
    from: "    if (fields[i + 2] !== 'unspecified') return { attr: fields[i + 1],",
    to: "    if (fields[i + 2] !== 'unspecified' && fields[i + 2] !== 'unset') return { attr: fields[i + 1],",
    why: 'filter=unset, a filter named "unset" that git prints as it prints -filter, is read as no filter, and an edit it cleans is carried',
  },
  {
    id: 'E18', tests: [T],
    prepare: (copy, tools) => {
      tools.applyEdit(copy, { file: STATE, from: '  const maskedBefore = maskedPath(root.top, reviewed);\n', to: '  const maskedBefore = null;\n' });
      tools.applyEdit(copy, { file: STATE, from: '  const masked = maskedPath(top, current);\n', to: '  const masked = null;\n' });
    },
    why: '(both reads, before and after the capture) an attribute that changes the bytes git stores (ident, a clean filter, a working-tree encoding) hides an edit, on a path that then never shows as changed',
  },
  {
    id: 'W10', file: STATE, tests: [T],
    from: '      fitted(recordKnownLimitsApplied(recorded, { opId, now: nowIso }), 2, true, opId);\n',
    to: '      fitted(recordKnownLimitsApplied(recorded, { opId, now: nowIso }), 1, false, opId);\n',
    why: 'the acknowledgement is sized at the revision the frontmatter holds now and with no room kept (each alone covers a revision that gains a digit), so one that does not fit after the file is replaced passes',
  },
  {
    id: 'W11', file: STATE, tests: [T],
    from: "        if (where !== 'before') {\n",
    to: '        if (false) {\n',
    why: 'a write already in the file is withdrawn when its acknowledgement does not fit, letting go of the keys of entries the section holds',
  },
  {
    id: 'W12', file: STATE, tests: [T],
    from: "        if (unresolved.length > 0) {\n          throw await withdraw(`${unresolved[0].id} is accepted",
    to: "        if (false) {\n          throw await withdraw(`${unresolved[0].id} is accepted",
    why: 'an interrupted write is made with an accepted entry whose owner resolution the workflow no longer records',
  },
  {
    id: 'W13', file: STATE, tests: [T],
    from: '\n      && unresolvedIn(before).length === 0) {\n',
    to: ') {\n',
    why: 'the same request again is answered as done though an accepted entry it wrote lost its recorded resolution',
  },
  {
    id: 'F8', file: LIB, tests: [T],
    from: "  if (/[&\\\\]/.test(label)) fail(",
    to: '  if (false) fail(',
    why: 'a label whose entity or escape decodes to a parenthesis is written, and the section then reads as another heading',
  },
  // ---- Added by the refine's third pass (refine-verify of 2026-12-12) ------
  {
    id: 'E19', file: STATE, tests: [T],
    from: '  if (maskedBefore !== null) return maskedEnd(maskedBefore);\n',
    to: '',
    why: 'an attribute rule that masked a path at the capture and was removed right after it is never seen',
  },
  {
    id: 'E20', file: STATE, tests: [T],
    from: '  if (driver === 0) return { attr: \'filter\', path: \'(a filter driver named "unspecified")\' };\n',
    to: '',
    why: 'a filter driver named "unspecified", which git prints as no filter, cleans an edit out of the stored blob unseen',
  },
  {
    id: 'E21', file: STATE, tests: [T],
    from: "    if (links.includes(true)) return end('not-comparable', 'core-symlinks-false');\n",
    to: '',
    why: 'with core.symlinks false a link replaced by a file holding its target keeps the captured tree, and the change is carried',
  },
  {
    id: 'W14', file: STATE, tests: [T],
    from: "        if (typeof err.readCode === 'string' && !['ENOENT', 'ENOTDIR'].includes(err.readCode)) {\n",
    to: '        if (false) {\n',
    why: 'a write already in a file that cannot be read for now is withdrawn, and a retry gives its entry a second id',
  },
  {
    id: 'W15', file: STATE, tests: [T],
    from: "      if (!Number.isSafeInteger(revision)) throw new KnownLimitsBoundError(",
    to: "      if (false) throw new KnownLimitsBoundError(",
    why: 'a workflow whose revision cannot move on twice more has its file replaced and the acknowledgement refused',
  },
  {
    id: 'F9', file: LIB, tests: [T],
    from: "\\\\s*\\\\((?:[^)]*|.*",
    to: "\\\\s*\\\\((?:.*",
    why: 'a heading whose label is left open is read as another heading, and a write adds a second section',
  },
  // ---- Added by the refine of the second critique (2026-12-12) -------------
  {
    id: 'E22', file: STATE, tests: [T],
    from: '    current = await rehashWorkingTree({ top, tree: checkout.tree });\n',
    to: '    current = checkout.tree;\n',
    why: 'the capture\'s tree, read through the live index\'s stat data, is compared: an edit of the same size with its times put back is carried as no change',
  },
  {
    id: 'E23', file: STATE, tests: [T],
    from: "  if (strict !== current) return end('not-comparable', 'core-ignorecase-differs');\n",
    to: '',
    why: 'under core.ignoreCase a new file named as a tracked one but for case is folded into it, and the evidence never sees it',
  },
  {
    id: 'E24', file: STATE, tests: [T],
    from: '    if (recorded !== real) {\n      throw new Error(`the checkout ${real} is not the workflow\'s own checkout',
    to: '    if (false) {\n      throw new Error(`the checkout ${real} is not the workflow\'s own checkout',
    why: 'a worktree forced onto the workflow\'s branch is read and written as the workflow\'s own checkout',
  },
  {
    id: 'E25', file: STATE, tests: [T],
    from: '    if (hashAsBlob(top, c.path, bytes) !== c.newBlob) {\n',
    to: '    if (false) {\n',
    why: 'a file read back other than the captured tree holds is proved instead of it, carrying an edit the capture holds',
  },
  {
    id: 'E26', file: STATE, tests: [T],
    from: 'Object.keys(env).find((k) => /^GIT_(?:CONFIG|ATTR)/i.test(k))',
    to: 'Object.keys(env).find((k) => /^GIT_(?:CONFIG|ATTR)/.test(k))',
    why: 'a configuration variable named in another case, which git on Windows reads, holds for the capture and not for the evidence\'s own reads',
  },
  {
    id: 'E27', file: STATE, tests: [T],
    from: '      const found = mine.find(({ o, index }) => index < below && o.to_sha256 === sha);\n',
    to: '      const found = mine.find(({ o }) => o.to_sha256 === sha);\n',
    why: 'the walk back takes a write recorded after the one it just undid, reaching the reviewed text through edits no write made',
  },
  {
    id: 'E28', file: STATE, tests: [T],
    from: '  const pass = settled.at(-1);\n',
    to: '  const pass = settled[0];\n',
    why: 'the evidence compares with the first settled pass\'s tree, not the latest',
  },
  {
    id: 'W16', file: 'plugins/founder/scripts/lib/known-limits.mjs', tests: [T],
    from: "      if (shape.section !== null && section(current.slice(shape.cut)) === wrote) return 'written';\n",
    to: '',
    why: 'a write already in the file, with an edit made above its section since, is withdrawn, letting go of the keys of the entries the section holds',
  },
  {
    id: 'W17', file: STATE, tests: [T],
    from: '`), { readCode: err.code ?? null });\n  }\n  if (!st.isFile())',
    to: '`), { readCode: undefined });\n  }\n  if (!st.isFile())',
    why: 'a document whose directory cannot be read for now has its interrupted write withdrawn, as if the file were gone',
  },
  {
    id: 'W18', file: STATE, tests: [T],
    from: "        fitted(acknowledged, 1, where === 'before', pending.id);\n",
    to: '        fitted(acknowledged, 1, true, pending.id);\n',
    why: 'the acknowledgement of a write the file already holds keeps the room a preflight keeps, and is refused where it fits',
  },
  {
    id: 'W19', file: STATE, tests: [T],
    from: "          const i = rec.ops.findIndex((o) => o.state === 'applied' && o.id !== keep);\n          if (i < 0) throw err;\n",
    to: "          throw err;\n",
    why: 'a record at the frontmatter\'s bound drops no older applied write, so a write already in the file stays pending',
  },
  {
    id: 'W20', tests: [T],
    prepare: (copy, tools) => {
      tools.applyEdit(copy, { file: STATE, from: '    } catch (err) {\n      // The file is as it was (the rename is the last step, and a failed one\n      // moves nothing): the write is withdrawn, so it holds back no other.\n', to: '    } catch (err) {\n      if (!(err instanceof KnownLimitsConcurrentEdit)) throw err;\n' });
      tools.applyEdit(copy, { file: STATE, from: "          throw await withdraw(err instanceof KnownLimitsConcurrentEdit ? err.message : `it could not be completed (${err.message})`);\n", to: "          if (!(err instanceof KnownLimitsConcurrentEdit)) throw err;\n          throw await withdraw(err.message);\n" });
    },
    why: '(both writes, new and replayed) a file that cannot be replaced, and was not, leaves its write pending, holding back every later one',
  },
  {
    id: 'W21', file: STATE, tests: [T],
    from: "  if (segs[0] === '.git' || segs[0] === '.agentic-plugins' || (segs[0] === '.claude' && /^agentic-/.test(segs[1] ?? ''))) {\n",
    to: "  if (segs[0] === '.agentic-plugins') {\n",
    why: 'a file in git\'s directory or in a .claude/agentic-* state home is written as a deliverable',
  },  {
    id: 'W22', file: STATE, tests: [T],
    from: '  } catch (err) {\n    await unlink(tmp).catch(() => {});\n    throw err;\n  }\n}\n',
    to: '  } catch (err) {\n    throw err;\n  }\n}\n',
    why: 'a failure while the temporary file is written leaves it beside the document',
  },
  {
    id: 'W23', file: STATE, tests: [T],
    from: '  if (knownLimitsInGitDir(real, root.gitDirs ?? [])) {\n',
    to: '  if (false) {\n',
    why: 'a file in git\'s directory under another name (`--separate-git-dir` inside the checkout) is written as a deliverable',
  },
  {
    id: 'W24', file: 'plugins/founder/scripts/lib/known-limits.mjs', tests: [T],
    from: "    const i = out.ops.findIndex((op) => op.state === 'applied' && op.id !== keep);\n",
    to: "    const i = out.ops.findIndex((op) => op.state === 'applied');\n",
    why: 'the encoding drops the write it acknowledges to fit the record, leaving its section with no record of it',
  },
  {
    id: 'W25', file: STATE, tests: [T],
    from: '[KNOWN_LIMITS_KEY]: encodeKnownLimits(rec, { keep }),',
    to: '[KNOWN_LIMITS_KEY]: encodeKnownLimits(rec),',
    why: 'the writer does not name the write it acknowledges, so the encoding may drop it to fit the record',
  },
  {
    id: 'W26', file: 'plugins/founder/scripts/lib/known-limits.mjs', tests: [T],
    from: "      if (rest === '' || rest.endsWith('\\n') || rest.endsWith('\\r')) {\n",
    to: "      if (false) {\n",
    why: "a write already in the file whose blank line before the section was made CRLF is withdrawn, letting go of its keys",
  },
  // ---- Round 3 (critique of 2026-12-12) -----------------------------------
  {
    id: 'F10', file: LIB, tests: [T],
    from: "    if (a.cut !== op.cut || b.cut !== op.cut || b.section === null) return 'the section is not where the operation put it';\n",
    to: '',
    why: 'a record whose region puts a paragraph between the text before and the section proves, and the evidence carries the paragraph',
  },
  {
    id: 'F11', file: LIB, tests: [T],
    from: "      if (key !== null && keys[key] !== undefined && keys[key] !== id) fail(`upsert[${i}]: ${key} was written as ${keys[key]}, not ${id}`, 'key-mismatch');\n",
    to: '',
    why: 'an update by id moves a key bound to another entry onto it',
    killed_by: /refuses an update by id under a ledger key bound to another entry/,
  },
  {
    id: 'F12', file: LIB, tests: [T],
    from: "    else if (ev.entering && (ev.node.type === 'softbreak' || ev.node.type === 'linebreak')) out += ' ';\n",
    to: '',
    why: 'a Setext Known limits heading over two lines reads as another heading, and a second section is appended beside it',
  },
  {
    id: 'F13', file: LIB, tests: [T],
    from: "  const seen = text.replace(INVISIBLE_RE, '').trim();\n",
    to: "  const seen = text.trim();\n",
    why: 'a heading named Known limits with a zero-width space or a soft hyphen in it reads as another heading, and a second section is appended beside it',
  },
  {
    id: 'F14', file: LIB, tests: [T],
    from: 'keyOf.get(id) !== key && keys[key] !== id && !(',
    to: 'keyOf.get(id) !== key && !(',
    why: 'the finding key an entry was first written under stops naming it once a ledger key is bound, so a rerun of the first request is refused',
  },
  {
    id: 'F15', file: LIB, tests: [T],
    from: '  if (!shapeOk) {\n',
    to: '  if (false) {\n',
    why: 'something after the section is refused for its form only, not named as what follows the section',
  },
  {
    id: 'F16', file: LIB, tests: [T],
    from: '  if (fromRegion.length > KNOWN_LIMITS_REGION_MAX || toRegion.length > KNOWN_LIMITS_REGION_MAX) {\n',
    to: '  if (false) {\n',
    why: 'a section longer than the record keeps is written, and its operation cannot be recorded',
  },
  {
    id: 'W27', file: LIB, tests: [T],
    from: '    if (mine?.length === 1 && now?.length === 1 && now[0] === mine[0]) keys[a.key] = a.id;\n',
    to: '',
    why: 'a withdrawal lets go of the key of an entry the write added and the file still holds, so the next write of that key adds a second entry for one finding',
  },
  {
    id: 'W28', file: STATE, tests: [T],
    from: "nor closes on the section it writes (an edit since?)', cur);\n",
    to: "nor closes on the section it writes (an edit since?)');\n",
    why: 'the writer withdraws a write in the file without the text it holds, so the keys of the entries it added are let go',
  },
  {
    id: 'W29', file: STATE, tests: [T],
    from: "  const bytes = Buffer.byteLength(serializeFrontmatter(fm), 'utf8') + 1;\n",
    to: "  const bytes = Buffer.byteLength(serializeFrontmatter(fm), 'utf8');\n",
    why: 'the bound is measured without the line end after the closing ---, so an acknowledgement leaves the frontmatter a byte past it',
  },
  // ---- The refine-verify of the third critique (2026-12-12) ---------------
  {
    id: 'F17', file: LIB, tests: [T],
    from: '    if (mine?.length === 1 && now?.length === 1 && now[0] === mine[0]) keys[a.key] = a.id;\n',
    to: '    if (mine?.length === 1 && now?.length === 1) keys[a.key] = a.id;\n',
    why: 'a withdrawal keeps a binding on the id alone, so a retry overwrites another finding\'s entry under the same id',
  },
  {
    id: 'F18', file: LIB, tests: [T],
    from: '    if (mine?.length === 1 && now?.length === 1 && now[0] === mine[0]) keys[a.key] = a.id;\n',
    to: '    if (mine?.length === 1 && now !== undefined && now[0] === mine[0]) keys[a.key] = a.id;\n',
    why: 'a copy of the entry line elsewhere (a fenced example) passes for the entry the write made',
  },
  {
    id: 'F19', file: LIB, tests: [T],
    from: '    if (a.key === null || keys[a.key] === a.id) continue;\n',
    to: '    if (a.key === null || !a.new || keys[a.key] === a.id) continue;\n',
    why: 'a withdrawal lets go of a new key bound to an entry already there, so a retry under that key adds a second entry',
  },
  {
    id: 'F20', file: LIB, tests: [T],
    from: 'const INVISIBLE_RE = /[\\p{Cf}\\p{Default_Ignorable_Code_Point}]/gu;\n',
    to: 'const INVISIBLE_RE = /[\\u00ad\\u200b-\\u200d\\u2060\\ufeff]/g;\n',
    why: 'a heading named Known limits with a direction mark, a combining grapheme joiner or a variation selector in it reads as another heading, and a second section is appended',
  },
  {
    id: 'F21', file: LIB, tests: [T],
    from: "const NUMERAL = '(?:[0-9]{1,6}|(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3})(?<=[ivx])|[a-hj-uwyz])';\n",
    to: "const NUMERAL = '(?:[0-9]{1,3}|[a-z])';\n",
    why: "a heading numbered `II. Known limits` or `1000. Known limits` reads as another heading, and a second section is appended",
  },
  {
    id: 'F22', file: LIB, tests: [T],
    from: "  + `|${NUMERAL}(?:\\\\.${NUMERAL})*(?:\\\\s*:|\\\\s*[-\\\\u2010-\\\\u2015])`\n",
    to: "  + `|${NUMERAL}(?:\\\\.${NUMERAL})*(?:\\\\s*:|\\\\s*[-\\\\u2010-\\\\u2015])?`\n",
    why: "a bare number or letter before the name (`3 known limits`, `A known limits`) is read as a section number, and the heading is refused as the section in another form, blocking every write",
  },
  {
    id: 'W30', file: STATE, tests: [T],
    from: "  stampHandoff(fm);\n  const bytes = Buffer.byteLength(serializeFrontmatter(fm), 'utf8') + 1;\n",
    to: "  const bytes = Buffer.byteLength(serializeFrontmatter(fm), 'utf8') + 1;\n",
    why: 'the bound is measured without the handoff generation the write stamps, so an acknowledgement leaves the frontmatter a byte past it',
  },
  {
    id: 'W31', file: STATE, tests: [T],
    from: '  if (own.length === 0) return false;\n',
    to: '  if (own.length === 0 || true) return false;\n',
    why: 'a directory that is git\'s by identity but spelled otherwise (another case or Unicode normalization) is let through, and a document is written into git\'s directory',
  },
  // ---- The refine of the fourth critique (2026-12-12) -----------------------
  {
    id: 'F23', file: LIB, tests: [T],
    from: "seen.slice(prefix.length)).normalize('NFKC');\n",
    to: "seen.slice(prefix.length));\n",
    why: "a heading named Known limits with a full-width section number reads as another heading, and a second section is appended",
  },
  {
    id: 'F24', file: LIB, tests: [T],
    from: "|.*\\\\)(?:\\\\s*(?:",
    to: "|.*(?:\\\\s*(?:",
    why: "a heading whose label closes before more words (`Known limits (memory) and performance`) is refused as the section in another form, blocking every write",
  },
  {
    id: 'F25', file: LIB, tests: [T],
    from: "|\\\\s*[\\\\p{P}\\\\p{S}]+)?$'",
    to: "|\\\\s*[:.]+)?$'",
    why: 'a heading named Known limits with a run of punctuation after it (`Known limits...`, `Known limits!`) reads as another heading, and a second section is appended',
  },
  {
    id: 'F26', file: LIB, tests: [T],
    from: "known[\\\\s_\\\\u2010-\\\\u2015-]*limits",
    to: "known\\\\s+limits",
    why: 'a heading whose two words are hyphenated or joined (`Known-limits`) reads as another heading, and a second section is appended',
  },
  {
    id: 'F27', file: LIB, tests: [T],
    from: '  const held = entryBlocksIn(closingSectionOf(current));\n',
    to: '  const held = entryBlocksIn(current);\n',
    why: 'a withdrawal reads entries in the whole document, so a fenced copy of the entry above the section lets go of a binding the section still holds, and a retry adds a second entry',
  },
  {
    id: 'F28', file: LIB, tests: [T],
    from: "      blocks.get(id).push(ls.slice(from - 1, to).join('\\n'));\n",
    to: "      blocks.get(id).push(ls.slice(from - 1, from).join('\\n'));\n",
    why: "a withdrawal compares only the entry's first line, so an entry under the same id with another owner decision keeps the binding, and a retry overwrites that decision",
  },
  {
    id: 'F29', file: LIB, tests: [T],
    from: '      if (named.length !== 1) return null;\n',
    to: '      return null;\n',
    why: 'a withdrawal finds no section once a hand edit takes it out of the writer\'s form, so it lets go of a binding the section still holds, and a retry adds a second entry',
  },
  {
    id: 'W32', file: STATE, tests: [T],
    from: "    } catch (err) {\n      throw uncomparable(dir, err);\n    }\n",
    to: "    } catch {\n      return false;\n    }\n",
    why: "a directory on the path that cannot be compared with git's is taken for another, and a document may be written into git's directory",
  },
  {
    id: 'W33', file: STATE, tests: [T],
    from: "      throw uncomparable(d, err);\n",
    to: "      continue;\n",
    why: "a git directory that cannot be read for now is taken for none, so a path into it is let through",
  },
  {
    id: 'F30', file: LIB, tests: [T],
    from: "(?:\\\\s*(?:[^\\\\P{P})]|\\\\p{S})+)?)|",
    to: ")|",
    why: "a heading whose label is followed by punctuation (`Known limits (draft).`) reads as another heading, and a second section is appended",
  },
  {
    id: 'F31', file: LIB, tests: [T],
    from: "      const id = entryIdOf(item);\n",
    to: "      const id = /^ {0,3}[-*+] \\*\\*(K-[1-9][0-9]{0,5})\\*\\* \\(/.exec(ls[from - 1])?.[1] ?? null;\n",
    why: "a second entry for the id spaced or numbered otherwise (` - **K-1**`, `-  **K-1**`, `1. **K-1**`) is not read as one, so a withdrawal keeps a binding the section no longer proves, and a retry overwrites one of the two",
  },
  {
    id: 'F32', file: LIB, tests: [T],
    from: "(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3})(?<=[ivx])",
    to: "[a-z]{1,8}",
    why: "a word (`Mild: known limits`, `Civil. Known limits`) is read as a section number, and the heading is refused as the section in another form, blocking every write",
  },
  // ---- The refine of the fifth critique (2026-12-12) ------------------------
  {
    id: 'F33', file: LIB, tests: [TIME],
    from: "|[a-hj-uwyz])';\n",
    to: "|[a-z])';\n",
    why: "a numeral letter (i, v, x) is also read as a letter, so a heading built of a dotted chain of them takes hours to match while the writer holds the lock",
  },
  {
    id: 'F34', file: LIB, tests: [TIME],
    from: "(?:\\\\s*(?:[^\\\\P{P})]|\\\\p{S})+)?)|",
    to: "(?:\\\\s*[\\\\p{P}\\\\p{S}]+)?)|",
    why: "the label's tail also takes `)`, so a heading with a long run of them takes quadratic time to match while the writer holds the lock",
  },
  {
    id: 'F35', file: LIB, tests: [T],
    from: "const NUMERAL = '(?:[0-9]{1,6}|(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3})(?<=[ivx])|[a-hj-uwyz])';\n",
    to: "const NUMERAL = '(?:[0-9]{1,6}|(?=[ivxlcdm])m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})(?<=[ivxlcdm])|[a-hj-uwyz])';\n",
    why: "an acronym that is a Roman numeral (`CLI: Known limits`, `CD. Known limits`) is read as a section number, and the heading is refused as the section in another form, blocking every write",
  },
  {
    id: 'F36', file: LIB, tests: [T],
    from: "  + `|${NUMERAL}(?:\\\\.${NUMERAL})*(?:\\\\s*:",
    to: "  + `|${SECTION_NUMBER}(?:\\\\.${SECTION_NUMBER})*(?:\\\\s*:",
    why: "digits with a letter before a colon (`3D: Known limits`) are read as a section number, and the heading is refused as the section in another form, blocking every write",
  },
  {
    id: 'F37', file: LIB, tests: [T],
    from: "|[\\p{S}\\p{Extended_Pictographic}])\\p{M}*\\s*)+",
    to: "|\\p{Extended_Pictographic})\\p{M}*\\s*)+",
    why: "a heading named Known limits after a symbol that is no pictograph (`★ Known limits`) reads as another heading, and a second section is appended",
  },
  {
    id: 'F38', file: LIB, tests: [T],
    from: "  + `|\\\\(\\\\s*${SECTION_NUMBER}(?:\\\\.${SECTION_NUMBER})*\\\\s*\\\\)`\n",
    to: "  + `|\\\\(${SECTION_NUMBER}(?:\\\\.${SECTION_NUMBER})*\\\\)`\n",
    why: "a section number with spaces inside its parentheses (`( 7 ) Known limits`) reads as another heading, and a second section is appended",
  },
  {
    id: 'F39', file: LIB, tests: [T],
    from: "next === undefined ? lf.length : starts[next.sourcepos[0][0] - 1]",
    to: "lf.length",
    why: "out of the writer's form, the section is read to the end of the file, so an entry-shaped item in a section added after it lets go of a binding the section still holds, and a retry adds a second entry",
  },
  {
    id: 'F40', file: LIB, tests: [T],
    from: "text.replace(/^\\ufeff/, '')",
    to: "text",
    why: "a byte-order mark put before a document that opens on the section hides its heading, so a withdrawal lets go of a binding the section still holds, and a retry adds a second entry",
  },
  {
    id: 'F41', file: LIB, tests: [T],
    from: "            if (n.type === 'heading' && n.sourcepos[0][0] === line) return 'written';\n",
    to: "            return 'written';\n",
    why: "a text the writer no longer reads that ends in the section inside a fence left open is taken for the written section, and an interrupted write is acknowledged that the document does not hold",
  },
  {
    id: 'F42', file: LIB, tests: [T],
    from: "      if (named.length !== 1) return null;\n",
    to: "      if (named.length === 0) return null;\n",
    why: "with two sections named Known limits, a withdrawal reads the first as the closing one and keeps a binding the document no longer proves",
  },
  {
    id: 'W34', file: STATE, tests: [T], count: 2,
    from: ", { bigint: true })",
    to: ")",
    why: "inodes above 2^53 are compared as numbers that round, so another directory is taken for git's and a write is refused",
  },
  {
    id: 'W35', file: STATE, tests: [T],
    from: "    if (BigInt(s.ino) !== 0n) own.push(",
    to: "    own.push(",
    why: "a git directory whose file system reports no inode matches every directory there, and every write is refused",
  },
  {
    id: 'W36', file: STATE, tests: [T],
    from: "    if (dirname(dir) === dir) return false;\n",
    to: "    return false;\n",
    why: "only the file's own directory is compared with git's, so a path two levels into git's directory, spelled otherwise, is let through",
  },
  // ---- The refine-verify of the fifth critique (2026-12-12) ----------------
  {
    id: 'F43', file: LIB, tests: [T],
    from: "current.slice(0, current.length - wrote.length).replace(/^\\ufeff/, '')",
    to: "current.slice(0, current.length - wrote.length)",
    why: "a byte-order mark put before a document that opens on the section withdraws a write already in the file, and a retry adds a second entry",
  },
  {
    id: 'F44', file: LIB, tests: [T],
    from: " || rest.endsWith('\\r')) {",
    to: ") {",
    why: "a bare CR before the section withdraws a write already in the file, and a retry adds a second entry",
  },
  {
    id: 'F45', file: LIB, tests: [TIME],
    from: "rest === '' || rest.endsWith('\\n') || rest.endsWith('\\r')",
    to: "/(?:^|\\n)(?:[ \\t]*\\r?\\n)*$/.test(rest) || rest.endsWith('\\r')",
    why: "a replay retries a long blank run from each of its line breaks, taking minutes while the writer holds the lock",
  },
  {
    id: 'F46', file: LIB, tests: [T],
    from: "(?:\\\\.${SECTION_NUMBER})+(?:\\\\s*:|\\\\s*[-\\\\u2010-\\\\u2015])?)",
    to: "(?:\\\\.${SECTION_NUMBER})+)",
    why: "a dotted section number ending in a dash or a colon (`A.2a — Known limits`) reads as another heading, and a second section is appended",
  },
  {
    id: 'F47', file: LIB, tests: [T],
    from: "  const prefix = PICTOGRAPHIC_PREFIX_RE.exec(seen)?.[0] ?? '';\n",
    to: "  const prefix = '';\n",
    why: "a run of symbols or pictographs before the name (`⚠️ Known limits`, `ℹ️ Known limits`) hides it, and a second section is appended",
  },
  {
    id: 'F48', file: LIB, tests: [T],
    from: "    if (ev.entering && (ev.node.type === 'text' || ev.node.type === 'code')) id += ev.node.literal;\n",
    to: "    if (ev.entering && ev.node.type === 'text' && ev.node.parent === strong && id === '') id += ev.node.literal;\n",
    why: "a second entry whose id is escaped (`**K\\\\-1**`, `**K&#45;1**`) is no entry, so a withdrawal keeps a binding the section no longer proves, and a retry overwrites one of the two",
  },
  {
    id: 'F49', file: LIB, tests: [T],
    from: "\n    || (prefix !== '' && KNOWN_LIMITS_NAME_RE.test(`${prefix.normalize('NFKC')}${name}`.trim()));",
    to: ";",
    why: "a symbol the normalization turns into a section number (`Ⓐ. Known limits`), set aside before it, no longer marks one, and a second section is appended",
  },
  {
    id: 'F50', file: LIB, tests: [T],
    from: "    if (ev.entering && (ev.node.type === 'text' || ev.node.type === 'code')) id += ev.node.literal;\n",
    to: "    if (ev.entering && ev.node.type === 'text' && ev.node.parent === strong) id += ev.node.literal;\n",
    why: "a second entry whose id is formatted inside the bold (`**_K-1_**`, `**[K-1](#k-1)**`) is no entry, so a withdrawal keeps a binding the section no longer proves, and a retry overwrites one of the two",
  },
  // ---- The sixth critique (2026-12-12) -------------------------------------
  // The lookbehind `(?<=[ivx])` in NUMERAL has no case: removing it is an
  // equivalent mutation (an empty numeral stands only before i, v or x, where
  // nothing that follows can match).
  {
    id: 'F51', file: LIB, tests: [T],
    from: "withoutTrailingSymbols(seen.slice(prefix.length))",
    to: "seen.slice(prefix.length)",
    why: "a symbol after the name that the normalization turns into a letter (`Known limits ℹ️`) hides it, and a second section is appended",
  },
  {
    id: 'F52', file: LIB, tests: [TIME],
    from: "withoutTrailingSymbols(seen.slice(prefix.length))",
    to: "seen.slice(prefix.length).replace(/(?:\\s*[\\p{S}\\p{Extended_Pictographic}])+$/u, '')",
    why: "the run of symbols after the name is set aside by a pattern anchored at the end, which retries a long run from each of its characters while the writer holds the lock",
  },
  {
    id: 'F53', file: LIB, tests: [T],
    from: "/^(?:(?:[0-9#*]\\u20e3|[\\p{S}",
    to: "/^(?:(?:[\\p{S}",
    why: "a keycap before the name (`1️⃣ Known limits`) hides it, and a second section is appended",
  },
  {
    id: 'F54', file: LIB, tests: [T],
    from: "\\s*)+(?:[-\\u2010-\\u2015:]\\s*)?/u;",
    to: "\\s*)+/u;",
    why: "a dash after the symbols before the name (`⚠️ — Known limits`) hides it, and a second section is appended",
  },
  {
    id: 'F55', file: LIB, tests: [T],
    from: "(ev.node.type === 'text' || ev.node.type === 'code')) id += ",
    to: "ev.node.type === 'text') id += ",
    why: "a second entry whose id is code inside the bold (`**\`K-1\`**`) is no entry, so a withdrawal keeps a binding the section no longer proves, and a retry overwrites one of the two",
  },
  {
    id: 'F56', file: LIB, tests: [T],
    from: "  while ((strong?.type === 'emph' || strong?.type === 'link') && strong.firstChild === strong.lastChild) strong = strong.firstChild;\n",
    to: "",
    why: "a second entry whose bold id sits alone in an emphasis or a link (`***K-1***`, `[**K-1**](#k-1)`) is no entry, so a withdrawal keeps a binding the section no longer proves, and a retry overwrites one of the two",
  },
  {
    id: 'F57', file: LIB, tests: [T],
    from: "    else if (ev.node.type === 'softbreak' || ev.node.type === 'linebreak') return null;\n",
    to: "",
    why: "a bold broken over two lines (`**K-\\n1**`, rendered `K- 1`) is read as a second entry for the id, so a withdrawal lets go of a binding the section still holds, and a retry adds a second entry",
  },
  {
    id: 'F58', file: LIB, tests: [T],
    from: "    else if (ev.node.type === 'softbreak' || ev.node.type === 'linebreak') return null;\n",
    to: "    else if (ev.node.type === 'softbreak') return null;\n",
    why: "a bold broken by a hard line break (a backslash at the end of `**K-`) is read as a second entry for the id, so a withdrawal lets go of a binding the section still holds, and a retry adds a second entry",
  },
  {
    id: 'F59', file: LIB, tests: [T],
    from: "const TRAILING_CHAR_RE = /^(?![()])[\\p{S}\\p{Extended_Pictographic}\\p{P}]$/u;",
    to: "const TRAILING_CHAR_RE = /^[\\p{S}\\p{Extended_Pictographic}]$/u;",
    why: "punctuation after a symbol after the name (`Known limits ℹ️:`) stops the run, the normalization turns the symbol into a letter, and a second section is appended",
  },
];
