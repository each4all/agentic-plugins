// Mutation spec — a commit at MEDIUM on settled evidence (ADR-0072
// Decision 1, item 2).
//
// Run: npm run mutate -- scripts/mutation-specs/medium-settled.mjs
//
// The driver dispatches a commit (or a done over a changed tree) recorded at
// MEDIUM without the low-confidence halt only when the commit gate holds
// affirmatively and the subtask's current critique outcome names its reviewed
// tree, that tree is the lane's working tree the suite passed on, and it left
// 0 CRITICAL and 0 MAJOR open. Each case below drops one part of that rule, of
// the boundary it applies to, of the observer's projection, of the outcome the
// step carries to its admission (and the admission's check of it) or of the
// fingerprint that picks a parked lane up, and names the test that must
// notice. The admission's call of that check in scheduler.mjs has no case: no
// small test reaches a lane's admission. Every case runs one small test file (well under a minute).

const T = 'tests/orchestrator/test-autopilot-medium-settled.mjs';

const AP = 'plugins/orchestrator/adapters/claude/autopilot';
const POLICY = `${AP}/policy.mjs`;
const OBSERVE = `${AP}/observe.mjs`;

export const TESTS = [T];

export const MUTATIONS = [
  {
    id: 'M1', file: POLICY, tests: [T],
    from: "  if (fact?.ok !== true) return `no batch passed the whole suite on the lane's tree as it is (${fact?.why ?? 'its evidence was not read'})`;\n",
    to: '',
    why: 'a commit at MEDIUM runs with no batch that passed the whole suite on the lane\'s tree: the gate\'s resume replaces the owner\'s halt',
    killed_by: [/halts low-confidence when no batch passed the whole suite on the tree as it is/, /halts low-confidence when the fact was never read/],
  },
  {
    id: 'M2', file: POLICY, tests: [T],
    from: "  if (verify.suite !== true) return 'the repository declares no test-suite check';\n",
    to: '',
    why: 'suiteGate\'s null for a repository with no declared suite reads as evidence: a commit at MEDIUM runs on nothing',
    killed_by: /halts low-confidence when no test-suite check is declared/,
  },
  {
    id: 'M3', file: POLICY, tests: [T],
    from: "  if (c.current !== true) return `its critique outcome is not current (${c.reason ?? 'unknown'})`;\n",
    to: '',
    why: 'an outcome that is not the current critique\'s (superseded, stale, or carried unread by an older persona) settles a commit at MEDIUM',
    killed_by: [/halts low-confidence when it is not current/, /halts low-confidence when an older persona carries it unread/],
  },
  {
    id: 'M4', file: POLICY, tests: [T],
    from: "  if (c.open_critical !== 0 || c.open_major !== 0) return",
    to: "  if (c.open_major !== 0) return",
    why: 'a critique that left a CRITICAL open settles a commit at MEDIUM',
    killed_by: /halts low-confidence when a CRITICAL is open/,
  },
  {
    id: 'M5', file: POLICY, tests: [T],
    from: "  if (c.open_critical !== 0 || c.open_major !== 0) return",
    to: "  if (c.open_critical !== 0) return",
    why: 'a critique that left a MAJOR open settles a commit at MEDIUM',
    killed_by: /halts low-confidence when a MAJOR is open/,
  },
  {
    id: 'M6', file: POLICY, tests: [T],
    from: "  if (c.tree !== true || typeof c.reviewed_tree !== 'string') return 'its critique outcome names no reviewed tree';\n",
    to: '',
    why: 'a current outcome that names no reviewed tree settles a commit at MEDIUM (the library\'s fail-closed rule for `tree: null`)',
    killed_by: /halts low-confidence when it names no reviewed tree/,
  },
  {
    id: 'M7', file: POLICY, tests: [T],
    from: "      const unsettled = ns.confidence === 'MEDIUM' && (ns.kind === 'commit' || ns.kind === 'done')",
    to: "      const unsettled = (ns.kind === 'commit' || ns.kind === 'done')",
    why: 'a commit at LOW runs on the same evidence: LOW no longer always halts',
    killed_by: /LOW, a verb at MEDIUM and an owner decision are unchanged/,
  },
  {
    id: 'M8', file: POLICY, tests: [T],
    from: "      const unsettled = ns.confidence === 'MEDIUM' && (ns.kind === 'commit' || ns.kind === 'done')",
    to: "      const unsettled = ns.confidence === 'MEDIUM'",
    why: 'a verb at MEDIUM runs on a commit\'s evidence: the halt before a verb, which has none, is gone',
    killed_by: /LOW, a verb at MEDIUM and an owner decision are unchanged/,
  },
  {
    id: 'M9', file: POLICY, tests: [T],
    from: "  if (ns.kind === 'done' && fact?.dirty === false) return 'a done over a tree with no change is not one evidence settles';\n",
    to: '',
    why: 'a done at MEDIUM over a tree with no change runs, which the decision does not cover',
    killed_by: /a done over a changed tree goes too; over a tree with no change it halts/,
  },
  {
    id: 'M10', file: OBSERVE, tests: [T],
    from: "  if (out.current && (out.open_critical === null || out.open_major === null)) return { ...out, current: false, reason: 'unreadable' };\n",
    to: '',
    why: 'a current read whose counts the projection cannot use stays current, and a later reader may take a missing count for none',
    killed_by: /a current read with no counts, or anything it does not know, is not current/,
  },
  {
    id: 'M11', file: OBSERVE, tests: [T],
    from: "  if (carried) return { current: false, reason: 'older-persona' };\n",
    to: '',
    why: 'an engineer older than the record, which carries it unread, is asked for a reader it lacks: the reason names no older persona',
    killed_by: /an older persona carrying it unread is unknown, with no call/,
  },
  {
    id: 'M12', file: POLICY, tests: [T],
    from: '  const co = c.critique ?? null;\n  if (co) {',
    to: '  const co = null;\n  if (co) {',
    why: 'a lane parked low-confidence on a commit at MEDIUM is never picked up when its critique outcome changes',
    killed_by: /a lane parked on it is picked up when the outcome changes/,
  },
  {
    id: 'M13', file: POLICY, tests: [T],
    from: 'export const PARK_FINGERPRINT_VERSION = 5;',
    to: 'export const PARK_FINGERPRINT_VERSION = 4;',
    why: 'a park kept before the outcome facts is compared, reads `changed` once its child holds an outcome, and resumes without the owner',
    killed_by: /a park kept before the outcome facts \(fingerprint version 4\) is never compared/,
  },
  {
    id: 'M14', file: OBSERVE, tests: [T],
    from: "    current: read.current === true && reason === 'current' && doc !== null\n      && doc.v === OUTCOME_VERSION && doc.status === 'recorded',\n",
    to: '    current: read.current === true && doc !== null,\n',
    why: 'a reader that says current of a record of a version this projection does not know, or of findings never recorded, authorizes a commit at MEDIUM',
    killed_by: /current only on the reader's own success state/,
  },
  {
    id: 'M15', file: OBSERVE, tests: [T],
    from: "    reviewed_tree: typeof doc?.tree?.worktree_tree === 'string' && TREE_ID_RE.test(doc.tree.worktree_tree) ? doc.tree.worktree_tree : null,\n",
    to: "    reviewed_tree: typeof doc?.tree?.worktree_tree === 'string' ? doc.tree.worktree_tree : null,\n",
    why: 'an empty or malformed tree id reads as a reviewed tree, so a record that names none settles a commit at MEDIUM',
    killed_by: /current only on the reader's own success state/,
  },
  {
    id: 'M16', file: POLICY, tests: [T],
    from: "  if (c.reviewed_tree !== fact.worktree_tree) return 'its critique reviewed another tree than the one the suite passed on';\n",
    to: '',
    why: 'a critique of one tree and a suite pass on another settle a commit at MEDIUM: the lane edited after the critique commits what no critique reviewed (critique C1-F1)',
    killed_by: /halts low-confidence when the critique reviewed another tree than the one the suite passed on/,
  },
  {
    id: 'M17', file: POLICY, tests: [T],
    from: "  if (now.run !== carried.run || now.review_attempt !== carried.review_attempt || now.reviewed_tree !== carried.reviewed_tree) {",
    to: '  if (false) {',
    why: 'an outcome replaced since the commit was decided (a new critique run, a retry, another reviewed tree) still admits it (critique C1-F2)',
    killed_by: [/refuses it when a new critique run/, /refuses it when a new review attempt/, /refuses it when another reviewed tree/],
  },
  {
    id: 'M18', file: POLICY, tests: [T],
    from: "    const settled = ns.confidence === 'MEDIUM'\n",
    to: '    const settled = false\n',
    why: 'a commit settled at MEDIUM carries no outcome to its admission, which then never checks it again (critique C1-F2)',
    killed_by: /goes, carrying the gate's record as a commit at HIGH does, and the outcome it was decided on/,
  },
  {
    id: 'M19', file: `${AP}/verify-run.mjs`, tests: ['tests/orchestrator/test-autopilot-verify-gate.mjs'],
    from: '    if (again !== tree) worktreeTree = null;\n',
    to: '',
    why: 'a capture taken after the checkout moved past the tested digest pairs one state\'s suite pass with another state\'s review tree, and a serial run commits on it',
    killed_by: /on one state of the checkout/,
  },
];
