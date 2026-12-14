// Mutation spec — do the code limits tests catch the defects they exist for?
// (ADR-0073 Decision 5, item 2 and Decision 3, exit (c), implementation note
// of 2026-12-13: lib/code-limits.mjs, lib/refine-runs.mjs refineCommitHold,
// state.mjs and phase7-commit.mjs)
//
// Run (each check at most 6 ids):
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only H1,H2,H3,H4,H5,H6
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only L1,L2,W1,W2,W3,W4
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only H7,H8,H9,L3,L4,L5
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only L6,B1,B2,B3,R1,H10
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only L7,L8,L9,L10,L11,W5
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only W6,W7,B4,B5,B6,P1
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only L12,L13,L14,L15,L16,L17
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only L18,L19,H11,H12,H13,H14
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only H15
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only P2,P3,L20,L21,L22,B5
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only B7,H16,H17,H18,H19,L23
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only P1,P2,P3,P4,P5,L24
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only L25,H20,L19,L3,L14,L20
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only P1,P2,P5,P6,C1,C2
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only D1,D2,G1,P3,P4
//      npm run mutate -- scripts/mutation-specs/code-limits.mjs --only P1,P7,M2,S1,Q1,P5
//
// WHY THIS NEEDS A SPEC AT ALL. The hold is what keeps an incomplete refine
// run from being committed as if it had completed: one that judges the wrong
// run, takes an owner's decision for another run, reads a record it cannot
// read as none, or refuses only after the commit's first write, lets an
// unfinished change land. The record is what the commit body lists: one
// overwritten, dropped or written by a worker loses the limits the owner was
// meant to see. Each guard below fails closed, and its case removes it.
//
// Groups: H the hold (refine-runs.mjs, state.mjs beginCommit and the
// autopilot mode), L the record's reader and writer, W the writers' owner
// and autopilot rules and the workflow kept open, B the commit body, P the
// landed commits' trailer reads, C a baseline taken on an unborn branch, D a
// landed commit's paths, G the history read's framing, M the root commit's
// paths, S the landed subject read, Q the trailer read's time. Every case loads the engineer's generated copies, but
// H18 and H20, whose tests run on the founder's.

const T = 'tests/persona-pipeline/test-code-limits.mjs';
const T_BATCH = 'tests/persona-pipeline/test-refine-batch.mjs';
const T_SUBJECT = 'tests/persona-pipeline/test-phase7-subject-type.mjs';
const T_KL = 'tests/persona-pipeline/test-known-limits.mjs';
const T_TIME = 'tests/persona-pipeline/test-recovery-trailer-time.mjs';

const RUNS = 'plugins/engineer/scripts/lib/refine-runs.mjs';
const LIMITS = 'plugins/engineer/scripts/lib/code-limits.mjs';
const STATE = 'plugins/engineer/scripts/state.mjs';
const PHASE7 = 'plugins/engineer/scripts/phase7-commit.mjs';
// The K-3 evidence tests run on the founder's copy (test-known-limits.mjs).
const FOUNDER_STATE = 'plugins/founder/scripts/state.mjs';

export const TESTS = [T, T_BATCH, T_SUBJECT, T_KL];

export const MUTATIONS = [
  // ---- H: the hold ---------------------------------------------------------
  {
    id: 'H1', file: RUNS, tests: [T],
    from: "  const last = lastEndedOf(runs.doc);\n  const doc = override.doc;\n  const incomplete",
    to: "  const last = runs.doc.runs.at(-1) ?? null;\n  const doc = override.doc;\n  const incomplete",
    why: 'the latest run is judged, so an open successor hides the incomplete run before it',
  },
  {
    id: 'H2', file: RUNS, tests: [T],
    from: "&& (doc === null || doc.run !== last.id || doc.run_ended_at !== last.ended_at)\n",
    to: "&& (doc === null || doc.run !== last.id)\n",
    why: 'an owner\'s decision bound to the run id alone covers a record of that run rewritten with another end',
  },
  {
    id: 'H3', file: RUNS, tests: [T],
    from: "&& (doc === null || doc.run !== last.id || doc.run_ended_at !== last.ended_at)\n",
    to: "&& (doc === null || doc.run_ended_at !== last.ended_at)\n",
    why: 'an owner\'s decision for another run that ended at the same time lets this one commit',
  },
  {
    id: 'H4', file: RUNS, tests: [T],
    from: "  const runs = decodeRefineRunsStrict(runsRaw);\n  if (runs.state === 'unreadable') return unknown(runs.diagnostic);\n",
    to: "  const runs = decodeRefineRunsStrict(runsRaw);\n  if (runs.state === 'unreadable') return null;\n",
    why: 'a refine-run record this reader cannot read is read as no run, so an incomplete run it hides is committed',
  },
  {
    id: 'H5', file: STATE, tests: [T],
    from: "    if (admit) {\n      const refusal = refineCommitAdmission(frontmatter, { workflowPath });\n",
    to: "    if (false) {\n      const refusal = refineCommitAdmission(frontmatter, { workflowPath });\n",
    why: 'the commit\'s first write no longer admits it under the lock, so a hold recorded after the early check is committed past',
  },
  {
    id: 'H6', file: PHASE7, tests: [T],
    from: '    const held = await refineAdmission({ workflowPath, stderr });\n    if (held) return held;\n',
    to: '',
    why: 'the autopilot mode no longer refuses a held commit up front, so one on a clean baseline with no subject is refused for its subject (exit 9), and the worker is sent to write one',
  },

  {
    id: 'H7', file: PHASE7, tests: [T],
    from: '      admitRefine: true,\n',
    to: '',
    why: 'the autopilot staging-set gate no longer admits the commit under its lock, so a hold recorded after the early check is written past',
  },
  {
    id: 'H8', file: RUNS, tests: [T],
    from: "  if (openPass) return { state: 'held', reason: 'pass-open', run: open.id, ended_at: null, open_pass: openPass.id, incomplete, diagnostic: null };\n",
    to: '',
    why: 'a pass open after a complete run, or with none ended, no longer holds, so its unreviewed edits are committed',
  },
  {
    id: 'H9', file: RUNS, tests: [T],
    from: "function editable(raw) {\n  const d = decodeRefineRunsStrict(raw);\n",
    to: "function editable(raw) {\n  const d = decodeRefineRuns(raw);\n",
    why: 'a write of a record with a duplicate member rewrites it as its last value, and the run the other one held is lost',
  },

  // ---- L: the record --------------------------------------------------------
  {
    id: 'L1', file: LIMITS, tests: [T],
    from: "  if (decoded.state !== 'ok' && decoded.state !== 'absent') {\n    fail(`the code limits record cannot be read",
    to: "  if (decoded.state === 'unreadable') {\n    fail(`the code limits record cannot be read",
    why: 'a record of a later version is overwritten as if absent, losing the limits a newer writer recorded',
  },
  {
    id: 'L2', file: STATE, tests: [T],
    from: "  const limitsUnknown = limits.state !== 'ok' && limits.state !== 'absent';\n",
    to: '  const limitsUnknown = false;\n',
    why: 'a code limits record this reader cannot read admits the commit, whose body then drops its limits',
  },

  {
    id: 'L3', file: LIMITS, tests: [T],
    from: "      if (was.state === 'accepted' && (!accepted || acceptedBy?.gate !== was.accepted_by.gate)) {\n",
    to: '      if (false) {\n',
    why: 'a deferral replaces a limit the owner accepted, erasing the acceptance',
  },
  {
    id: 'L4', file: LIMITS, tests: [T],
    from: '      if (wasRemoved && input.id === undefined) {\n',
    to: '      if (false) {\n',
    why: 'a delayed retry of a write older than a reopening overwrites the reopened entry',
  },
  {
    id: 'L5', file: LIMITS, tests: [T],
    from: '    const at = doc.entries.findIndex((e) => e.key === input.key && sourceOf(e.origin) === source);\n',
    to: '    const at = doc.entries.findIndex((e) => e.key === input.key);\n',
    why: 'a later run\'s finding of a repeated id replaces an unrelated earlier limit under its id',
  },
  {
    id: 'L6', file: LIMITS, tests: [T],
    from: '  if (!ACCEPTING_EXITS[a.gate].includes(a.exit)) return',
    to: '  if (false) return',
    why: 'an acceptance names an exit that does not accept a finding (fix-now), and the entry reads as accepted',
  },

  // ---- W: the writers and the workflow kept open ---------------------------
  {
    id: 'W1', file: STATE, tests: [T],
    from: "  requireCapability('commit_surface', 'code-limits-write');\n  if (isAutopilotRun(env)) {\n",
    to: "  requireCapability('commit_surface', 'code-limits-write');\n  if (false) {\n",
    why: 'a worker under an autopilot run writes known limits, which are written at refine\'s interactive budget only',
  },
  {
    id: 'W2', file: STATE, tests: [T],
    from: "  requireCapability('commit_surface', 'refine-commit-allow');\n  if (isAutopilotRun(env)) {\n",
    to: "  requireCapability('commit_surface', 'refine-commit-allow');\n  if (env.AGENTIC_HOST !== 'codex' && isAutopilotRun(env)) {\n",
    why: 'a worker of a Codex autopilot run takes the owner\'s decision to commit after an incomplete run',
  },
  {
    id: 'W3', file: LIMITS, tests: [T],
    from: "    if (wasRemoved) {\n      fail(`${input.key} was removed",
    to: "    if (false) {\n      fail(`${input.key} was removed",
    why: 'a removed limit is written again under its old key without being reopened, so its id comes back',
  },
  {
    id: 'W4', file: STATE, tests: [T],
    from: '    const limitsHeld = limitsAware ? limitsKeepOpenOf(frontmatter, nextStep) : null;\n',
    to: '    const limitsHeld = null;\n',
    why: 'a standalone refine that left known limits closes, and the Stop hook archives it before the commit reads them',
  },

  // ---- B: the commit body and the staging order ----------------------------
  {
    id: 'B1', file: LIMITS, tests: [T],
    from: "    : `- ${e.id} (${e.severity}): ${e.statement} — why it does not change the verdict: ${e.why}; revisit: ${e.revisit}`));\n",
    to: "    : `- ${e.id} (${e.severity}): ${e.statement}`));\n",
    why: 'the commit body lists a limit without its reason and revisit condition, which the record holds',
  },
  {
    id: 'B2', file: PHASE7, tests: [T],
    from: '    if (fenced.has(i) || lines[i].trim() !== heading) {\n',
    to: '    if (lines[i].trim() !== heading) {\n',
    why: 'a section heading shown inside a fenced example in a worker\'s body is removed as if generated',
  },
  {
    id: 'B3', tests: [T],
    prepare: (copy, tools) => {
      tools.applyEdit(copy, { file: PHASE7, from: '  const refineHeld = await refineAdmission({ workflowPath, stderr });\n  if (refineHeld) return refineHeld;\n', to: '' });
      tools.applyEdit(copy, { file: PHASE7, from: "      '--confirm-non-interactive (or pass ACCEPT_CURRENT_TREE=1 to bypass).',\n    );\n  }\n", to: "      '--confirm-non-interactive (or pass ACCEPT_CURRENT_TREE=1 to bypass).',\n    );\n  }\n  const refineHeld = await refineAdmission({ workflowPath, stderr });\n  if (refineHeld) return refineHeld;\n" });
    },
    why: 'a held commit is put to the user to confirm its staging set before it is refused, so the refusal is an error, not exit 12',
  },
  {
    id: 'B4', file: PHASE7, tests: [T],
    from: "    if (!ev.entering || node.type !== 'code_block' || node.sourcepos === null) continue;\n",
    to: "    if (!ev.entering || node.type !== 'code_block' || node.sourcepos === null || !node._isFenced) continue;\n",
    why: 'an indented code block in a worker\'s body is not read as code, and a section heading shown in it is removed as if generated',
  },
  {
    id: 'B5', file: PHASE7, tests: [T],
    from: "    if (node._isFenced && (node.literal ?? '').split('\\n').length - 1 !== to - from - 1) continue;\n",
    to: '',
    why: 'a fence never closed protects the rest of the body, and a stale section after it is kept beside the new one',
  },
  {
    id: 'B6', file: PHASE7, tests: [T],
    from: "    if (!ev.entering || node.type !== 'code_block' || node.sourcepos === null) continue;\n",
    to: "    if (!ev.entering || node.type !== 'code_block' || node.sourcepos === null || node.parent.type !== 'document') continue;\n",
    why: 'a fence nested in a list item is not read as code, and a section heading shown in it is removed as if generated',
  },
  {
    id: 'P1', file: PHASE7, tests: [T],
    from: '    if (!TRAILER_LINE_RE.test(line)) return false;\n',
    to: '',
    why: 'a line of prose or a fence around an exact Workflow-ID line is read as part of a trailer block, and a recovery closes a workflow on a commit that may not be its',
  },
  {
    id: 'R1', file: PHASE7, tests: [T],
    from: 'const begun = await beginCommit({ workflowPath, host: flags.host, admit: false, ',
    to: 'const begun = await beginCommit({ workflowPath, host: flags.host, ',
    why: 'a recovery of commits already landed is held as a new commit would be (ADR-0073 Decision 3, exit (c): new commits only)',
  },
  {
    id: 'H10', file: STATE, tests: [T_BATCH],
    from: "    const decoded = decodeRefineRunsStrict(raw);\n    if (decoded.state === 'unreadable') throw fail(`the refine-run record cannot be read (${decoded.diagnostic}); nothing was written`, 'unreadable');\n",
    to: "    const decoded = decodeRefineRuns(raw);\n",
    why: 'a resumed rollback writes the checkout before its record is found not to be its encoder\'s text',
  },
  {
    id: 'L7', file: LIMITS, tests: [T],
    from: "    const was = doc.entries[i];\n    if (was.state === 'accepted' && acceptedBy?.gate !== was.accepted_by.gate) {\n",
    to: '    const was = doc.entries[i];\n    if (false) {\n',
    why: 'a plain write removes a limit the owner accepted, and may reopen its finding as a deferral',
  },
  {
    id: 'L8', file: LIMITS, tests: [T],
    from: '    if (acceptedBy === undefined && sourceOf(was.origin) !== sourceOf(origin)) {\n',
    to: '    if (false) {\n',
    why: 'a refine run removes a limit another run wrote',
  },
  {
    id: 'L9', file: LIMITS, tests: [T],
    from: '  if (ids.size !== doc.next - 1) return',
    to: '  if (false) return',
    why: 'a record that lost an issued id reads as one with no such limit, and the commit lists none',
  },
  {
    id: 'L10', file: LIMITS, tests: [T],
    from: "  if (e.origin.kind === 'gate' && !(accepted && sameAcceptance(e.origin, e.accepted_by))) {\n",
    to: '  if (false) {\n',
    why: 'an entry whose acceptance contradicts the gate clear that wrote it reads as accepted',
  },
  {
    id: 'L11', file: LIMITS, tests: [T],
    from: '      if (r.reopened_as !== undefined) {\n',
    to: '      if (false) {\n',
    why: 'a replayed reopening issues another id, and after the reopened entry is removed it brings the finding back',
  },
  {
    id: 'W5', file: LIMITS, tests: [T],
    from: '        if (top.keys.has(key)) fail(',
    to: '        if (false) fail(',
    why: 'a request that gives a member twice is read as its last value, and the findings in the first are dropped unseen',
  },
  {
    id: 'W6', file: STATE, tests: [T],
    from: "    if ((action === 'start' || action === 'pass-open') && frontmatter.current_phase === 'phase-7-commit') {\n",
    to: '    if (false) {\n',
    why: 'a refine run opens while a commit admitted under its lock is in progress, and its edits land unreviewed',
  },
  {
    id: 'W7', file: STATE, tests: [T],
    from: '  if (frontmatter[FORWARD_COMPAT_UNKNOWNS] !== undefined) fm[FORWARD_COMPAT_UNKNOWNS] = structuredClone(frontmatter[FORWARD_COMPAT_UNKNOWNS]);\n',
    to: '',
    why: 'a limits write is measured without the keys a later release added, and leaves a frontmatter past the bound that the next write refuses',
  },
  {
    id: 'L12', file: LIMITS, tests: [T],
    from: "    const was = doc.entries[i];\n    if (was.state === 'accepted' && acceptedBy?.gate !== was.accepted_by.gate) {\n",
    to: "    const was = doc.entries[i];\n    if (was.state === 'accepted' && acceptedBy === undefined) {\n",
    why: 'another gate\'s clear removes a limit the owner accepted at a different gate',
  },
  {
    id: 'L13', file: LIMITS, tests: [T],
    from: '...(gone.accepted_by === undefined ? {} : { accepted_by: gone.accepted_by }), ',
    to: '',
    why: 'a removed accepted entry loses its acceptance, and a plain deferral then reopens it',
  },
  {
    id: 'L14', file: LIMITS, tests: [T],
    from: "      if (r.state === 'accepted' && (!accepted || acceptedBy?.gate !== r.accepted_by.gate)) {\n",
    to: '      if (false) {\n',
    why: 'a removed accepted entry is reopened by a plain deferral or another gate\'s clear',
  },
  {
    id: 'L15', file: LIMITS, tests: [T],
    from: '      if (next === undefined ? item.reopened_as !== undefined : item.reopened_as !== next.id) {\n',
    to: '      if (false) {\n',
    why: 'a record whose reopening link was lost reads ok, and the lost link\'s removal is reopened again with another id',
  },
  {
    id: 'L16', file: LIMITS, tests: [T],
    from: '        if (cur !== undefined && sameFields(cur, fields)) continue;\n',
    to: '        if (cur !== undefined && sameFields(cur, { ...fields, origin: cur.origin, accepted_by: cur.accepted_by })) continue;\n',
    why: 'another gate decision with the same text is taken as a replay of the reopening, and is dropped unseen',
  },
  {
    id: 'L17', file: LIMITS, tests: [T],
    from: '  const upsert = request.upsert === undefined ? [] : request.upsert;\n',
    to: '  const upsert = request.upsert ?? [];\n',
    why: 'a malformed request (upsert null) is read as upserting nothing, and its removals are applied',
  },
  {
    id: 'L18', file: LIMITS, tests: [T],
    from: "const isTime = (v) => typeof v === 'string' && ISO_RE.test(v) && isIsoUtc(v);\n",
    to: "const isTime = (v) => typeof v === 'string' && ISO_RE.test(v);\n",
    why: 'an acceptance or a write dated on no calendar day reads as a valid record',
  },
  {
    id: 'L19', file: LIMITS, tests: [T],
    from: "    if (r.origin.kind === 'gate' && !sameAcceptance(r.origin, r.accepted_by)) {\n",
    to: '    if (false) {\n',
    why: 'a removal written at a gate\'s clear that lost its acceptance reads ok, and a plain deferral may then reopen it',
  },
  {
    id: 'H11', file: PHASE7, tests: [T],
    from: 'repoRoot, frontmatter: begun.frontmatter, flags, stderr, shape',
    to: 'repoRoot, frontmatter, flags, stderr, shape',
    why: 'the commit body lists the limits of the driver\'s first read, and drops one written before beginCommit admitted the commit',
  },
  {
    id: 'H12', file: STATE, tests: [T],
    from: "    if ((action === 'start' || action === 'pass-open') && frontmatter.current_phase === 'phase-7-commit') {\n",
    to: "    if (action === 'start' && frontmatter.current_phase === 'phase-7-commit') {\n",
    why: 'a pass of an open refine run opens while an admitted commit is in progress, and its edits land unreviewed',
  },
  {
    id: 'H13', file: STATE, tests: [T],
    from: 'function codeLimitsRun(frontmatter, runId) {\n  const runs = decodeRefineRunsStrict(frontmatter[REFINE_RUNS_KEY]);\n',
    to: 'function codeLimitsRun(frontmatter, runId) {\n  const runs = decodeRefineRuns(frontmatter[REFINE_RUNS_KEY]);\n',
    why: 'a limits write is made over a refine-run record that hides a run behind a duplicate member',
  },
  {
    id: 'H14', file: RUNS, tests: [T],
    from: 'export function projectRefineRuns(raw) {\n  const d = decodeRefineRunsStrict(raw);\n',
    to: 'export function projectRefineRuns(raw) {\n  const d = decodeRefineRuns(raw);\n',
    why: 'status and the continuation read a record admission refuses, and report no run where one is hidden',
  },
  {
    id: 'H15', file: STATE, tests: [T],
    from: '  if (hold !== null && limitsUnknown) {\n',
    to: '  if (false) {\n',
    why: 'a hold that needs both the owner\'s decision and a repaired limits record names only the decision, which does not lift it',
  },
  {
    id: 'P2', file: PHASE7, tests: [T, T_SUBJECT],
    from: 'const pattern = `workflow-id[[:space:]]*:[[:space:]]*${',
    to: 'const pattern = `workflow-id: ${',
    why: 'a trailer with two blanks after its colon is not found, so a retry no longer checks the landed commit\'s subject and a recovery is missed',
  },
  {
    id: 'P3', file: PHASE7, tests: [T],
    from: '  if (shas === null) {\n    throw new Error(`the history since',
    to: '  if (shas === null) return [];\n  if (false) {\n    throw new Error(`the history since',
    why: 'a history read that fails or overflows is taken for no landed commits, and a retry commits past a landed subject that does not fit',
  },
  {
    id: 'L20', file: LIMITS, tests: [T],
    from: "      if (was.state === 'accepted' && (!accepted || acceptedBy?.gate !== was.accepted_by.gate)) {\n",
    to: "      if (was.state === 'accepted' && !accepted) {\n",
    why: 'another gate\'s clear takes an accepted entry over by an upsert, and may then remove it',
  },
  {
    id: 'L21', file: LIMITS, tests: [T],
    from: "    if (r.state === 'accepted') {\n      const p = acceptanceProblem(r.accepted_by, `${at}.accepted_by`);\n",
    to: "    if (r.accepted_by !== undefined) {\n      const p = acceptanceProblem(r.accepted_by, `${at}.accepted_by`);\n",
    why: 'an accepted removal stripped of its acceptance reads as a plain one, which a deferral may reopen',
  },
  {
    id: 'L22', file: LIMITS, tests: [T],
    from: 'const acceptanceOf = (a) => ({ gate: a.gate, exit: a.exit, decided_at: a.decided_at });\n',
    to: 'const acceptanceOf = (a) => ({ ...a });\n',
    why: 'the same acceptance given in another member order is stored as other text',
  },
  {
    id: 'B7', file: PHASE7, tests: [T],
    from: "    if (node._isFenced && (node.literal ?? '').split('\\n').length - 1 !== to - from - 1) continue;\n",
    to: "    if (node._isFenced && !/^[ \\t>]*(`{3,}|~{3,})[ \\t]*$/.test(lines[to - 1] ?? '')) continue;\n",
    why: 'a line indented four blanks is taken as a closing fence, and a stale section in an unclosed fence is kept beside the new one',
  },
  {
    id: 'H16', file: STATE, tests: [T],
    from: "    if (frontmatter.current_phase === 'phase-7-commit') {\n      throw new Error('code-limits-write: a commit",
    to: "    if (false) {\n      throw new Error('code-limits-write: a commit",
    why: 'a limit written while an admitted commit runs is in the record but not in its body',
  },
  {
    id: 'H17', file: STATE, tests: [T],
    from: "    if (action === 'end' && frontmatter.current_phase === 'phase-7-commit') {\n",
    to: '    if (false) {\n',
    why: 'a refine run ends while an admitted commit runs, completing limits its body does not list',
  },
  {
    id: 'H18', file: FOUNDER_STATE, tests: [T_KL],
    from: "  const runs = decodeRefineRunsStrict(frontmatter[REFINE_RUNS_KEY]);\n  if (runs.state === 'absent') return end('unavailable', 'no-refine-run');\n",
    to: "  const runs = decodeRefineRuns(frontmatter[REFINE_RUNS_KEY]);\n  if (runs.state === 'absent') return end('unavailable', 'no-refine-run');\n",
    why: 'the K-3 evidence carries a record admission refuses, a run hidden behind a duplicate member',
  },
  {
    id: 'H19', file: STATE, tests: [T],
    from: '    if (hold.incomplete) {\n',
    to: '    if (false) {\n',
    why: 'an open pass\'s hold hides the incomplete run before it, which still holds once the pass is settled',
  },
  {
    id: 'L23', file: LIMITS, tests: [T],
    from: '    if (!isTime(r.at)) return',
    to: "    if (typeof r.at !== 'string') return",
    why: 'a removal dated on no calendar day reads as a valid record',
  },
  {
    id: 'P4', file: PHASE7, tests: [T],
    from: '  if (shas === null) return { landed: false, failed: true, coveredBy: [], missingManifest: manifestPaths };\n',
    to: '  if (shas === null) return { landed: false, coveredBy: [], missingManifest: manifestPaths };\n',
    why: 'a recovery whose history read failed reads as one with nothing landed, not as unproven',
  },
  {
    id: 'P5', file: PHASE7, tests: [T],
    from: '  if (from === 0) return false;\n',
    to: '',
    why: 'a message that is a title alone is read as a trailer block',
  },
  {
    id: 'L24', file: LIMITS, tests: [T],
    from: "      if (r.state === 'accepted' && (!accepted || acceptedBy?.gate !== r.accepted_by.gate)) {\n",
    to: "      if (r.state === 'accepted' && acceptedBy?.gate !== r.accepted_by.gate) {\n",
    why: 'an accepted removal is reopened as a deferral by its own gate\'s clear',
  },
  {
    id: 'L25', file: LIMITS, tests: [T],
    from: "      if (next !== undefined && item.state === 'accepted' && (next.state !== 'accepted' || next.accepted_by.gate !== item.accepted_by.gate)) {\n",
    to: '      if (false) {\n',
    why: 'a reopening chain whose accepted limit is reopened at another gate reads ok',
  },
  {
    id: 'H20', file: FOUNDER_STATE, tests: [T_KL],
    from: "    if (runRecord.state !== 'ok' && runRecord.state !== 'absent') {\n",
    to: '    if (false) {\n',
    why: 'a document limits write over a refine-run record that cannot be read is bound to no run, and the document is changed',
  },
  {
    id: 'P6', file: PHASE7, tests: [T],
    from: '    if (!recoveryTrailerMatch(message, workflowId)) return',
    to: '    if (false) return',
    why: 'a commit the recovery does not read beyond doubt counts toward it, and a recovery closes a workflow on a commit that may not be its',
  },
  {
    id: 'C1', file: PHASE7, tests: [T],
    from: "  const unbornBaseline = /^0+$/.test(baselineHead) || baselineHead === 'HEAD';\n",
    to: "  const unbornBaseline = /^0+$/.test(baselineHead);\n",
    why: 'a workflow begun on an unborn branch, its baseline the HEAD git prints there, cannot make its first commit',
  },
  {
    id: 'C2', file: PHASE7, tests: [T],
    from: '    return unborn && unbornBaseline ? [] : null;\n',
    to: '    return null;\n',
    why: 'an unborn HEAD under an unborn-branch baseline is taken for an unreadable history, and the first commit is refused',
  },
  {
    id: 'D1', file: PHASE7, tests: [T],
    from: '  return raw === null ? null : splitZ(raw);\n',
    to: "  return splitZ(raw ?? '');\n",
    why: 'the paths of a landed commit that cannot be read are taken for none, and its subject is checked against the docs rule',
  },
  {
    id: 'D2', file: PHASE7, tests: [T],
    from: '    if (touched === null) return { landed: false, failed: true,',
    to: '    if (false) return { landed: false, failed: true,',
    why: 'a recovery whose landed commit\'s paths cannot be read reads them as none, not as unproven',
  },
  {
    id: 'G1', file: PHASE7, tests: [T],
    from: "  if (!text.endsWith('\\n')) return null;\n",
    to: '',
    why: 'a history read cut off mid-name is read as whole, a shorter list of landed commits',
  },
  {
    id: 'P7', file: PHASE7, tests: [T],
    from: '      if (i === from) return false;\n',
    to: '',
    why: 'a paragraph that opens with an indented line, continuing nothing, is read as a trailer block',
  },
  {
    id: 'M2', file: PHASE7, tests: [T],
    from: "['show', '--root', '--name-only',",
    to: "['show', '--name-only',",
    why: 'log.showRoot=false hides a marked root commit\'s paths, and a retry commits past its package subject unchecked',
  },
  {
    id: 'S1', file: PHASE7, tests: [T],
    from: '    if (subject === null) throw new Error(`the subject of landed commit',
    to: '    if (false) throw new Error(`the subject of landed commit',
    why: 'a landed commit whose subject cannot be read is checked as if its subject were empty, not refused',
  },
  {
    id: 'Q1', file: PHASE7, tests: [T_TIME],
    from: '      if (i === from) return false;\n',
    to: "      for (let j = i - 1; j >= from && /^[ \\t]/.test(lines[j]); j -= 1);\n      if (i === from) return false;\n",
    why: 'each continuation line scans back over the ones before it, and a long trailer block takes quadratic time',
  },
];
