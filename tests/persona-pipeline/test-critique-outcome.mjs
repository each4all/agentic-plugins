// ADR-0072 groundwork — a critique's structured outcome (lib/critique-outcome.mjs,
// state.mjs projectCritiqueOutcome), in every persona the units reach:
//
//   - the codec and the currency rule (pure): only a v1 `recorded` document
//     of the critique run in progress, on a workflow whose verb is critique,
//     is current; stale, peer-failed, unrecorded, unreadable and later-version
//     documents read unknown; a null tree is current and names no tree
//   - the findings file's checks and the carry-forward of deferred findings
//   - the review ledger's projection: only the closed generation this
//     critique run opened records, left-open findings count open
//   - the writer in finish-verb's locked write under an autopilot run (code
//     findings, document ledger, peer failure, no source, the verify form, a
//     rerun, another findings file, a new critique run), the preflight
//     (critique-outcome-check) and the reader (critique-outcome)
//   - interactively, on Codex and with dispatch_target off nothing is written,
//     and an older reader (one that does not know the key) carries it

for (const name of Object.keys(process.env)) if (name.startsWith('AGENTIC_')) delete process.env[name];

import { describe, it } from 'node:test';
import { deepStrictEqual, ok, rejects, strictEqual, throws } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { personaInfo, personasFor } from './_personas.mjs';
import { tmpDir } from '../_tmp.mjs';

const RUN = 'autopilot-20261202T081642Z-d5e5b2';
const NOW = '2026-12-02T00:00:00Z';
const TREE = 'a'.repeat(40);

// ---------------------------------------------------------------------------
// The codec, the currency rule, the findings file and the ledger (pure)

for (const persona of personasFor('scripts/lib/critique-outcome.mjs')) {
  const CO = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/critique-outcome.mjs')).href);
  const RS = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/review-scope.mjs')).href);
  const DOC = Object.freeze({
    v: 1, run: 2, attempt: { run_id: RUN, step: 4 }, round: 2, limit: 3, status: 'recorded', source: 'findings',
    review_attempt: 'review-1', settled_run_id: 'review-1', findings_digest: 'f'.repeat(64),
    open_critical: 0, open_major: 0, deferred: [], tree: { head: TREE, worktree_tree: TREE }, since: { after: null, truncated: 0, orphans: [], gaps: [] }, recorded_at: NOW,
  });
  const ATTEMPT = (id, extra = {}) => ({ id, phase: 'critique', type: 'review', state: 'closed', outcome: 'concerns', run_id: id, tree: null, tree_reason: 'not-isolated', recorded_at: NOW, ...extra });
  const attempts = (...list) => JSON.stringify({ v: 1, attempts: list, coverage: { history_incomplete: false, reasons: [] } });
  const fm = (doc, extra = {}) => ({ verb: 'critique', critique_outcome: typeof doc === 'string' ? doc : JSON.stringify(doc), review_attempts: attempts(ATTEMPT('review-1')), ...extra });

  describe(`${persona}: critique outcome — codec and currency`, () => {
    it('round-trips a document; absent, not JSON, a bad shape and a later version are told apart and never throw', () => {
      deepStrictEqual(CO.decodeCritiqueOutcome(CO.encodeCritiqueOutcome(DOC)).doc, DOC);
      strictEqual(CO.decodeCritiqueOutcome(undefined).state, 'absent');
      strictEqual(CO.decodeCritiqueOutcome('{').state, 'unreadable');
      strictEqual(CO.decodeCritiqueOutcome(JSON.stringify({ ...DOC, extra: 1 })).state, 'unreadable');
      strictEqual(CO.decodeCritiqueOutcome(JSON.stringify({ ...DOC, open_major: null })).state, 'unreadable', 'a recorded outcome has its counts');
      strictEqual(CO.decodeCritiqueOutcome(JSON.stringify({ ...DOC, deferred: [{ id: 'C1', severity: 'CRITICAL', limit: 'x', deferred_at_cap: false, deferred_round: 1 }] })).state, 'unreadable', 'a CRITICAL is never deferred');
      strictEqual(CO.decodeCritiqueOutcome(JSON.stringify({ v: 2, anything: true })).state, 'later-version');
      strictEqual(CO.decodeCritiqueOutcome(3).state, 'unreadable');
    });

    it('only the encoder\'s canonical text decodes: a duplicate member or a hand edit reads unreadable, never the last value', () => {
      const raw = CO.encodeCritiqueOutcome(DOC);
      strictEqual(CO.decodeCritiqueOutcome(raw.replace('"open_critical":0', '"open_critical":1,"open_critical":0')).state, 'unreadable');
      strictEqual(CO.decodeCritiqueOutcome(JSON.stringify(DOC, null, 1)).state, 'unreadable');
      strictEqual(CO.decodeCritiqueOutcome(raw).state, 'ok', 'the control');
    });

    it('a value whose fields are not what they claim (an object for a string) reads unreadable and never throws', () => {
      for (const attempt of [{ run_id: { toString: null } }, { run_id: [RUN] }, { run_id: RUN, step: '4' }]) {
        strictEqual(CO.decodeCritiqueOutcome(JSON.stringify({ ...DOC, attempt })).state, 'unreadable', JSON.stringify(attempt));
      }
      strictEqual(CO.decodeCritiqueOutcome(JSON.stringify({ ...DOC, recorded_at: [NOW] })).state, 'unreadable');
    });

    it('refuses to encode an invalid document or one over the size cap: nothing is truncated', () => {
      throws(() => CO.encodeCritiqueOutcome({ ...DOC, status: 'clean' }), CO.CritiqueOutcomeError);
      const many = Array.from({ length: 200 }, (_, i) => ({ id: `C1-F${i}`, severity: 'MAJOR', limit: 'x'.repeat(200), deferred_at_cap: true, deferred_round: 1 }));
      throws(() => CO.encodeCritiqueOutcome({ ...DOC, deferred: many }), /never truncated/);
    });

    it('only a recorded v1 document of the run in progress, on a critique, is current; every other case reads unknown', () => {
      strictEqual(CO.currentCritiqueOutcome(fm(DOC), 2).current, true);
      const cases = [
        [fm(DOC), 3, 'stale'],
        [fm(DOC, { verb: 'refine' }), 2, 'not-critique'],
        [fm({ ...DOC, status: 'peer-failed', source: null, findings_digest: null, open_critical: null, open_major: null }), 2, 'peer-failed'],
        [fm({ ...DOC, status: 'unrecorded', source: null, findings_digest: null, open_critical: null, open_major: null, review_attempt: null, settled_run_id: null }), 2, 'unrecorded'],
        [fm('not json'), 2, 'unreadable'],
        [fm({ v: 2 }), 2, 'later-version'],
        [{ verb: 'critique' }, 2, 'absent'],
        // A retry registered since the record (open, failed or superseded) is the critique's latest review.
        [fm(DOC, { review_attempts: attempts(ATTEMPT('review-1'), { id: 'review-2', phase: 'critique', type: 'review', state: 'open', run_id: 'review-2', registered_at: NOW }) }), 2, 'superseded'],
        [fm(DOC, { review_attempts: attempts(ATTEMPT('review-1'), ATTEMPT('review-2', { outcome: 'failed' })) }), 2, 'superseded'],
        [fm(DOC, { review_attempts: undefined }), 2, 'superseded'],
        [fm(DOC, { review_attempts: '{' }), 2, 'attempts-unreadable'],
      ];
      for (const [front, identity, reason] of cases) {
        const r = CO.currentCritiqueOutcome(front, identity);
        deepStrictEqual([r.current, r.reason], [false, reason], reason);
      }
      // A refine's attempt after the critique is not a critique attempt.
      strictEqual(CO.currentCritiqueOutcome(fm(DOC, { review_attempts: attempts(ATTEMPT('review-1'), ATTEMPT('rv-1', { phase: 'refine', type: 'refine-verify' })) }), 2).current, true);
      // A ledger-sourced record is current only while the ledger's last generation is the closed one it names.
      const LDOC = { ...DOC, source: 'ledger', findings_digest: null, ledger: { id: '0123456789abcdef', generation: 1 } };
      const L = (gens, id = '0123456789abcdef') => ({ state: 'ok', ledger: { ledger_id: id, generations: gens } });
      strictEqual(CO.currentCritiqueOutcome(fm(LDOC), 2, { ledger: L([{ id: 1, state: 'closed' }]) }).current, true);
      for (const [ledger, why] of [
        [L([{ id: 1, state: 'closed' }, { id: 2, state: 'open' }]), 'an open replacement generation'],
        [L([{ id: 1, state: 'closed' }], 'fedcba9876543210'), 'a reset ledger'],
        [{ state: 'unreadable', ledger: null }, 'an unreadable ledger'],
        [undefined, 'no ledger read'],
      ]) deepStrictEqual([CO.currentCritiqueOutcome(fm(LDOC), 2, { ledger }).reason], ['ledger-moved'], why);
      // C2-F1 — a no-run attempt vouches only when it ran local-only by design.
      const NORUN = (outcome, reason) => ({ id: 'rn-1', phase: 'critique', type: 'review', state: 'closed', outcome, reason, tree: null, tree_reason: 'no-launch', recorded_at: NOW });
      const NDOC = { ...DOC, review_attempt: 'rn-1', settled_run_id: null, tree: null };
      strictEqual(CO.currentCritiqueOutcome(fm(NDOC, { review_attempts: attempts(NORUN('skipped', 'local-only')) }), 2).current, true, 'local-only: the control');
      for (const [outcome, reason] of [['unavailable', 'peer-unavailable'], ['skipped', 'privacy-gate'], ['skipped', 'owner-skip'], ['skipped', 'unspecified']]) {
        const r = CO.currentCritiqueOutcome(fm(NDOC, { review_attempts: attempts(NORUN(outcome, reason)) }), 2);
        deepStrictEqual([r.current, r.reason], [false, 'unreviewed'], reason);
        strictEqual(CO.critiqueAttemptVouches(NORUN(outcome, reason)), false, reason);
      }
      // A pending registration goes with an outcome not recorded only.
      strictEqual(CO.decodeCritiqueOutcome(JSON.stringify({ ...DOC, pending: { id: 'rn-2', after: null } })).state, 'unreadable');
      const UNREC = { ...DOC, status: 'unrecorded', source: null, findings_digest: null, open_critical: null, open_major: null, pending: { id: 'rn-2', after: 'review-1' } };
      strictEqual(CO.decodeCritiqueOutcome(JSON.stringify({ ...UNREC, pending: 'rn-2' })).state, 'unreadable', 'pending is {id, after}');
      strictEqual(CO.decodeCritiqueOutcome(JSON.stringify(UNREC)).state, 'ok');
      const nullTree = CO.currentCritiqueOutcome(fm({ ...DOC, tree: null }), 2);
      deepStrictEqual([nullTree.current, nullTree.doc.tree], [true, null], 'current, naming no tree: a reader that needs the tree fails closed on null');
    });
  });

  describe(`${persona}: critique outcome — the findings file`, () => {
    const parse = (findings) => CO.parseCritiqueFindings(JSON.stringify({ findings }));
    const F = (id, severity, state, extra = {}) => ({ id, severity, state, ...extra });

    it('refuses a duplicate id, a deferred CRITICAL or MINOR, a deferral flagged conflict, veto or recurring, a deferral with no limit, a limit on an open finding, an unknown field', () => {
      for (const bad of [
        [F('A', 'MAJOR', 'open'), F('A', 'MINOR', 'open')],
        [F('A', 'CRITICAL', 'deferred', { limit: 'x' })],
        [F('A', 'MINOR', 'deferred', { limit: 'x' })],
        [F('A', 'MAJOR', 'deferred', { limit: 'x', conflict: true })],
        [F('A', 'MAJOR', 'deferred', { limit: 'x', veto: true })],
        [F('A', 'MAJOR', 'deferred', { limit: 'x', recurring: true })],
        [F('A', 'MAJOR', 'deferred')],
        [F('A', 'MAJOR', 'deferred', { limit: 'two\nlines' })],
        [F('A', 'MAJOR', 'open', { limit: 'x' })],
        [F('A', 'MAJOR', 'open', { deferred_at_cap: true })],
        [F('../x', 'MAJOR', 'open')],
      ]) throws(() => parse(bad), CO.CritiqueOutcomeError, JSON.stringify(bad));
      throws(() => CO.parseCritiqueFindings('{"findings": {}}'), CO.CritiqueOutcomeError);
      throws(() => CO.parseCritiqueFindings(Buffer.alloc(CO.CRITIQUE_FINDINGS_MAX_BYTES + 1, 32)), /over/);
    });

    it('an explicit empty list records no finding, with its digest', () => {
      const p = parse([]);
      deepStrictEqual([p.findings, p.digest.length], [[], 64]);
      deepStrictEqual(CO.projectFindings(p, { round: 1, atCap: false }), { open_critical: 0, open_major: 0, deferred: [] });
    });

    it('carries a prior deferral the file omits, takes the file state of one it lists, and stamps a new deferral with its round and the cap', () => {
      const prior = { deferred: [
        { id: 'K', severity: 'MAJOR', limit: 'kept', deferred_at_cap: false, deferred_round: 2 },
        { id: 'R', severity: 'MAJOR', limit: 'reopened', deferred_at_cap: false, deferred_round: 2 },
        { id: 'D', severity: 'MAJOR', limit: 'dropped', deferred_at_cap: false, deferred_round: 2 },
      ] };
      const p = parse([F('R', 'MAJOR', 'open'), F('D', 'MAJOR', 'resolved'), F('N', 'MAJOR', 'deferred', { limit: 'new' }), F('X', 'CRITICAL', 'open'), F('M', 'MINOR', 'open')]);
      const out = CO.projectFindings(p, { prior, round: 3, atCap: true });
      deepStrictEqual([out.open_critical, out.open_major], [1, 1]);
      deepStrictEqual(out.deferred, [prior.deferred[0], { id: 'N', severity: 'MAJOR', limit: 'new', deferred_at_cap: true, deferred_round: 3 }]);
    });

    it('refuses a deferral made anew before the critique\'s second round; one carried from a prior record stays', () => {
      const p = parse([F('N', 'MAJOR', 'deferred', { limit: 'new' })]);
      throws(() => CO.projectFindings(p, { round: 1, atCap: false }), /only from a critique's second round/);
      const prior = { deferred: [{ id: 'N', severity: 'MAJOR', limit: 'old', deferred_at_cap: false, deferred_round: 2 }] };
      strictEqual(CO.projectFindings(p, { prior, round: 1, atCap: false }).deferred[0].deferred_round, 2);
      strictEqual(CO.projectFindings(p, { round: 2, atCap: false }).deferred[0].deferred_round, 2, 'the control: round 2 defers');
    });
  });

  describe(`${persona}: critique outcome — the review ledger`, () => {
    const FIELDS = { mode: 'full', reason: 'full', tree: TREE, head: TREE, base: 'b', artifact: ['a.md'], document: true, targets: [] };
    const NEW = (severity, extra = {}) => ({ id: 'NEW', severity, location: 'a.md:3', text: `a ${severity} finding`, ...extra });

    it('records only the closed generation this critique run opened; open findings and left-open ones count, a deferred MAJOR carries its limit', () => {
      const opened = RS.openGeneration(RS.emptyLedger('wf', '0123456789abcdef'), { ...FIELDS, critiqueEntries: 1 }, NOW);
      strictEqual(CO.projectLedger(opened.ledger, { entries: 1, round: 1, atCap: false }), null, 'an open generation records nothing');
      const one = RS.closeGeneration(opened.ledger, opened.generation, { findings: [NEW('MAJOR'), NEW('CRITICAL')] }, NOW);
      strictEqual(CO.projectLedger(one.ledger, { entries: 2, round: 1, atCap: false }), null, 'another critique run\'s generation records nothing');
      const r1 = CO.projectLedger(one.ledger, { entries: 1, round: 1, atCap: false });
      deepStrictEqual([r1.open_critical, r1.open_major, r1.ledger, r1.tree], [1, 1, { id: '0123456789abcdef', generation: 1 }, { head: TREE, worktree_tree: TREE }]);
      const opened2 = RS.openGeneration(one.ledger, { ...FIELDS, critiqueEntries: 2 }, NOW);
      const two = RS.closeGeneration(opened2.ledger, opened2.generation, { findings: [{ id: 'G1-F1', severity: 'MAJOR', defer: 'a hand-made file only' }, { id: 'G1-F2', verdict: 'resolved' }] }, NOW);
      const r2 = CO.projectLedger(two.ledger, { entries: 2, round: 3, atCap: true });
      deepStrictEqual([r2.open_critical, r2.open_major], [0, 0]);
      deepStrictEqual(r2.deferred, [{ id: 'G1-F1', severity: 'MAJOR', limit: 'a hand-made file only', deferred_at_cap: true, deferred_round: 3, ledger: '0123456789abcdef' }]);
      // A carried deferral matches on the ledger id too: another ledger's G1-F1 is not this one.
      const other = { deferred: [{ id: 'G1-F1', severity: 'MAJOR', limit: 'old', deferred_at_cap: false, deferred_round: 1, ledger: 'fedcba9876543210' }] };
      deepStrictEqual(CO.projectLedger(two.ledger, { entries: 2, prior: other, round: 3, atCap: true }).deferred[0].deferred_round, 3);
      const same = { deferred: [{ ...other.deferred[0], ledger: '0123456789abcdef' }] };
      // Off the cap a carried deferral keeps its provenance; at the cap, this
      // close deferring it again (deferred_in is this generation) makes it a
      // deferral at the cap, of this round (C1-F7).
      deepStrictEqual(CO.projectLedger(two.ledger, { entries: 2, prior: same, round: 3, atCap: false }).deferred[0].deferred_round, 1);
      const reswept = CO.projectLedger(two.ledger, { entries: 2, prior: same, round: 3, atCap: true }).deferred[0];
      deepStrictEqual([reswept.deferred_round, reswept.deferred_at_cap, reswept.limit], [3, true, 'a hand-made file only']);
      const leftOpen = structuredClone(two.ledger);
      leftOpen.findings.push({ id: 'G2-F9', severity: 'MAJOR', disposition: 'left-open', targeted_by: [], history: [] });
      strictEqual(CO.projectLedger(leftOpen, { entries: 2, round: 3, atCap: true }).open_major, 1, 'a left-open MAJOR is unresolved');
      // A deferral whose reason the record cannot hold whole is never
      // shortened: the ledger's outcome is not recorded.
      const long = structuredClone(two.ledger);
      long.findings.find((f) => f.id === 'G1-F1').defer_reason = 'x'.repeat(2001);
      strictEqual(CO.projectLedger(long, { entries: 2, round: 3, atCap: true }), null);
    });
  });
}

// ---------------------------------------------------------------------------
// The writer, the preflight and the reader (state.mjs)

for (const persona of personasFor('scripts/state.mjs')) {
  const STATE_PATH = personaInfo(persona).path('scripts/state.mjs');
  const CAPS = personaInfo(persona).capabilities;
  const S = await import(pathToFileURL(STATE_PATH).href);
  const cli = (args, extra = {}) => spawnSync('node', [STATE_PATH, ...args], {
    encoding: 'utf8',
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_'))), ...extra },
  });
  const fmOf = async (wf) => S.parseWorkflowFile(await readFile(wf, 'utf8')).frontmatter;
  const outcomeOf = async (wf) => {
    const raw = (await fmOf(wf)).critique_outcome;
    return raw === undefined ? undefined : JSON.parse(raw);
  };
  // No step: each finish here is a write of the same run, not of a step the
  // attempt mark would hold it to; the first case names one.
  const AUTO = { AGENTIC_AUTOPILOT: RUN };
  const REFINE = { kind: 'verb', verb: 'refine', confidence: 'HIGH' };
  const COMMIT = { kind: 'commit', confidence: 'HIGH' };

  async function workflow(t, verb = 'compose') {
    const dir = tmpDir(t, `${persona}-outcome-`);
    execFileSync('git', ['init', '-q', '-b', 'feat/x'], { cwd: dir, stdio: 'ignore' });
    const { filePath } = await S.createWorkflow({
      repoRoot: dir, verb, host: 'claude', gitBaseline: { branch: 'feat/x', head: '0'.repeat(40), status_digest: '' }, originalRequest: 'outcome',
    });
    return { wf: filePath, dir };
  }
  // Phase 0 under the autopilot run: a critique run's beginning records where its attempts begin.
  const resume = (wf, verb = 'critique', env = AUTO) => S.appendPhase({ workflowPath: wf, host: 'claude', verb, phaseLabel: `Phase 0: Resume into ${verb}`, env });
  // A launched review attempt registered at dispatch (open), and its settle.
  const register = (wf, id, at) => S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: id, env: {}, now: new Date(at) });
  const close = (wf, id, outcome, at) => S.commitEnsemble({
    workflowPath: wf, run_id: id, phase: 'critique', ensemble_type: 'review', verdict: outcome === 'passed' ? 'agreed' : outcome, summary: 's',
    review: { outcome, tree: { head: TREE, index_tree: TREE, worktree_tree: TREE } }, env: {}, now: new Date(at),
  });
  let seq = 0;
  // The review attempt a critique's finalize settles: launched (its run id) or not.
  // A launched one is registered at dispatch first, as peer-runner does, unless `registered` is false.
  const settled = async (wf, outcome, { launched = true, registered = true } = {}) => {
    seq += 1;
    const id = launched ? `review-20261202T000000Z-${String(seq).padStart(6, '0')}` : `review-norun-${String(seq).padStart(16, '0')}`;
    const tree = launched ? { head: TREE, index_tree: TREE, worktree_tree: TREE } : null;
    if (launched && registered) {
      await S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: id, env: {} });
      await S.commitEnsemble({ workflowPath: wf, run_id: id, phase: 'critique', ensemble_type: 'review', verdict: outcome === 'passed' ? 'agreed' : outcome, summary: 's', review: { outcome, tree }, env: {} });
      settled.lastId = id;
      return id;
    }
    const r = await S.recordReviewAttempt({
      workflowPath: wf,
      attempt: { id, phase: 'critique', type: 'review', state: 'closed', outcome, ...(launched ? { run_id: id } : { reason: 'local-only' }), tree, ...(tree ? {} : { tree_reason: 'no-launch' }) },
      env: {},
    });
    strictEqual(r.changed, true, r.diagnostic);
    settled.lastId = id;
    return launched ? id : '';
  };
  const findings = (list) => Buffer.from(JSON.stringify({ findings: list }));
  const finish = (wf, nextStep, extra = {}, env = AUTO) => S.finishVerb({ workflowPath: wf, host: 'claude', nextAction: 'n', nextStep, env, ...extra });
  // A finalize as the runbook runs it: the preflight stages the input (and the
  // ledger as it read it) in a fresh operation directory, and the finish takes it.
  let ops = 0;
  const stagedFinish = async (wf, nextStep, run) => {
    ops += 1;
    const op = join(wf, '..', `op-${ops}`);
    mkdirSync(op);
    await S.critiqueOutcomeCheck({ workflowPath: wf, host: 'claude', findingsBytes: null, settledRunId: run, stageDir: op, env: AUTO });
    return finish(wf, nextStep, { operationDir: op, stagedTarget: { runId: run } });
  };

  describe(`${persona}: critique outcome — carried by a reader ${CAPS.dispatch_target ? 'that knows it' : 'that does not know it (as an older release)'}`, () => {
    it('keeps the line byte for byte through an append and a snapshot', async (t) => {
      const { wf } = await workflow(t);
      const text = await readFile(wf, 'utf8');
      const end = text.indexOf('\n---\n');
      const line = 'critique_outcome: "{\\"v\\":1,\\"run\\":9}"';
      await writeFile(wf, `${text.slice(0, end)}\n${line}${text.slice(end)}`);
      await S.appendPhase({ workflowPath: wf, host: 'claude', phaseNote: 'later', event: 'updated', env: {} });
      await S.snapshot({ workflowPath: wf, host: 'claude', trigger: 'stop', env: {} });
      ok((await readFile(wf, 'utf8')).split('\n').includes(line));
    });
  });

  if (!CAPS.dispatch_target) {
    describe(`${persona}: critique outcome (dispatch_target off)`, () => {
      it('nothing is written under an autopilot run, and the key is no schema key', async (t) => {
        const { wf } = await workflow(t);
        await resume(wf);
        const run = await settled(wf, 'concerns');
        await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: run });
        ok(!(await readFile(wf, 'utf8')).includes('critique_outcome'));
      });
    });
    continue;
  }

  describe(`${persona}: critique outcome — the writer`, () => {
    it('a code critique records its findings file, bound to the settled run, with its tree; the reader finds it current', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      await finish(wf, REFINE, {
        critiqueFindingsBytes: findings([{ id: 'C1-F1', severity: 'MAJOR', state: 'open' }, { id: 'C1-F2', severity: 'MINOR', state: 'open' }]),
        settledRunId: run,
      }, { ...AUTO, AGENTIC_AUTOPILOT_STEP: '4' });
      const doc = await outcomeOf(wf);
      deepStrictEqual(
        [doc.status, doc.source, doc.run, doc.round, doc.open_critical, doc.open_major, doc.settled_run_id, doc.attempt, doc.tree],
        ['recorded', 'findings', 1, 1, 0, 1, run, { run_id: RUN, step: 4 }, { head: TREE, worktree_tree: TREE }],
      );
      ok(/^critique_outcome: "\{/m.test(await readFile(wf, 'utf8')), 'one double-quoted scalar');
      const read = await S.readCritiqueOutcome({ workflowPath: wf });
      deepStrictEqual([read.current, read.reason], [true, 'current']);
      const r = cli(['critique-outcome', '--workflow-path', wf]);
      strictEqual(r.status, 0, r.stderr);
      strictEqual(JSON.parse(r.stdout).current, true);
    });

    it('a rerun leaves the record as it is; another findings file for the same run is refused with nothing written', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      const file = findings([]);
      await finish(wf, COMMIT, { critiqueFindingsBytes: file, settledRunId: run });
      const first = await outcomeOf(wf);
      await finish(wf, COMMIT, { critiqueFindingsBytes: file, settledRunId: run, now: new Date('2030-01-01T00:00:00Z') });
      deepStrictEqual(await outcomeOf(wf), first, 'recorded_at kept');
      const before = await readFile(wf, 'utf8');
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([{ id: 'X', severity: 'MAJOR', state: 'open' }]), settledRunId: run }), /already recorded from another findings file/);
      strictEqual(await readFile(wf, 'utf8'), before);
      // Without its findings file a rerun keeps the recorded outcome.
      await finish(wf, COMMIT, { settledRunId: run });
      deepStrictEqual(await outcomeOf(wf), first);
    });

    it('a failed peer attempt records peer-failed; no source records unrecorded; a run id that names no settled attempt binds nothing: none is current', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const failed = await settled(wf, 'failed');
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: failed });
      deepStrictEqual([(await outcomeOf(wf)).status, (await outcomeOf(wf)).open_major], ['peer-failed', null]);
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, false);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      await finish(wf, REFINE, { settledRunId: run });
      strictEqual((await outcomeOf(wf)).status, 'unrecorded', 'no findings file and no ledger');
      await resume(wf);
      await settled(wf, 'concerns');
      // A finish naming another attempt than the latest is stale: refused, writing nothing.
      await rejects(finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: 'review-20261202T000000Z-999999' }), /this finish is stale/);
    });

    it('a retry settled in the same critique run replaces the recorded outcome: a failed retry leaves nothing current', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run });
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, true);
      // No new Phase 0: the same critique run settles a second, failed attempt.
      const retry = await settled(wf, 'failed');
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: retry });
      const doc = await outcomeOf(wf);
      deepStrictEqual([doc.status, doc.settled_run_id, doc.open_major], ['peer-failed', retry, null]);
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, false);
    });

    it('a review ledger that cannot be read records unrecorded, with no findings file standing in', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      const fm = await fmOf(wf);
      const reviews = join(wf, '..', '..', 'reviews');
      mkdirSync(reviews, { recursive: true });
      await writeFile(join(reviews, `${fm.workflow_id}.json`), '{ not json');
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: run });
      deepStrictEqual([(await outcomeOf(wf)).status, (await outcomeOf(wf)).source], ['unrecorded', null]);
    });

    // The id settle gives a no-run attempt, as state.mjs derives it from the finalize's key.
    const idOf = (wf, key) => `review-norun-${createHash('sha256').update([realpathSync(wf), 'critique', 'review', realpathSync(key)].join('\0')).digest('hex').slice(0, 16)}`;
    const keyIn = (dir, name) => { const k = join(dir, name); mkdirSync(k); return k; };
    // A no-run finalize's preflight (it registers the attempt), and its settle.
    const preflight = (wf, key, bytes = findings([])) => S.critiqueOutcomeCheck({ workflowPath: wf, host: 'claude', findingsBytes: bytes, settledRunId: '', attemptKey: key, attemptType: 'review', env: AUTO });
    const settleNoRun = async (wf, key, outcome = 'skipped', reason = 'local-only') => {
      const r = await S.recordReviewAttempt({ workflowPath: wf, env: {}, attempt: { id: idOf(wf, key), phase: 'critique', type: 'review', state: 'closed', outcome, reason, tree: null, tree_reason: 'no-launch' } });
      strictEqual(r.changed, true, r.diagnostic);
      return idOf(wf, key);
    };

    it('a critique that launched no peer binds its no-run attempt once its preflight registered it; one settled unregistered (an earlier run\'s, late) binds nothing', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      await settled(wf, 'skipped', { launched: false });
      const unregistered = settled.lastId;
      // Named by no key, it binds nothing.
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: '' });
      strictEqual((await outcomeOf(wf)).status, 'unrecorded');
      // Named, but no preflight registered it (C2-F2): nothing.
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: '', settledAttemptId: unregistered });
      deepStrictEqual([(await outcomeOf(wf)).status, (await outcomeOf(wf)).review_attempt], ['unrecorded', null]);
      const key = keyIn(dir, 'text');
      await preflight(wf, key);
      deepStrictEqual([(await outcomeOf(wf)).status, (await outcomeOf(wf)).pending?.id], ['unrecorded', idOf(wf, key)]);
      const id = await settleNoRun(wf, key);
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: '', settledAttemptId: id });
      const doc = await outcomeOf(wf);
      deepStrictEqual([doc.status, doc.settled_run_id, doc.tree, doc.review_attempt, doc.pending], ['recorded', null, null, id, undefined]);
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, true);
      // A rerun of that finish leaves it as it is.
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: '', settledAttemptId: id });
      deepStrictEqual(await outcomeOf(wf), doc);
      // The next critique run settles no attempt of its own (an older runbook):
      // in the same second, so only the attempts' place in the list tells them apart.
      await resume(wf);
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]) });
      strictEqual((await outcomeOf(wf)).status, 'unrecorded');
    });

    it('a no-run attempt for any reason but local-only records unreviewed, which the reader takes as unknown (C2-F1)', async (t) => {
      for (const [outcome, reason] of [['unavailable', 'peer-unavailable'], ['skipped', 'privacy-gate'], ['skipped', 'owner-skip'], ['skipped', 'unspecified']]) {
        const { wf, dir } = await workflow(t);
        await resume(wf);
        const key = keyIn(dir, 'text');
        await preflight(wf, key);
        const id = await settleNoRun(wf, key, outcome, reason);
        await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: '', settledAttemptId: id });
        const doc = await outcomeOf(wf);
        deepStrictEqual([doc.status, doc.source, doc.open_major, doc.review_attempt], ['unreviewed', null, null, id], reason);
        const read = await S.readCritiqueOutcome({ workflowPath: wf });
        deepStrictEqual([read.current, read.reason], [false, 'unreviewed'], reason);
      }
    });

    it('a no-run retry\'s preflight makes the recorded outcome stop vouching at once, a preflight that refuses included; a replayed finish of the earlier attempt records nothing (C2-F2)', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const keyA = keyIn(dir, 'textA');
      const keyB = keyIn(dir, 'textB');
      await preflight(wf, keyA);
      const a = await settleNoRun(wf, keyA);
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: '', settledAttemptId: a });
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, true);
      // A rerun of A's own preflight leaves it current.
      await preflight(wf, keyA);
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, true, 'a rerun of the attempt recorded');
      // B's preflight refuses its file (a deferral in round 1), and has registered B: A vouches no more, before any settle.
      await rejects(preflight(wf, keyB, findings([{ id: 'X', severity: 'MAJOR', state: 'deferred', limit: 'rare' }])), /deferred in round/);
      let read = await S.readCritiqueOutcome({ workflowPath: wf });
      deepStrictEqual([read.current, read.reason, read.outcome.pending?.id, read.outcome.review_attempt], [false, 'unrecorded', idOf(wf, keyB), null]);
      // A's finish replayed (A is still the latest attempt): it binds nothing, and B stays registered.
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: '', settledAttemptId: a });
      read = await S.readCritiqueOutcome({ workflowPath: wf });
      deepStrictEqual([read.current, read.outcome.status, read.outcome.pending?.id], [false, 'unrecorded', idOf(wf, keyB)]);
      // B settles and finishes: its own record.
      const b = await settleNoRun(wf, keyB);
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([{ id: 'C1-F1', severity: 'MAJOR', state: 'open' }]), settledRunId: '', settledAttemptId: b });
      read = await S.readCritiqueOutcome({ workflowPath: wf });
      deepStrictEqual([read.current, read.outcome.review_attempt, read.outcome.open_major], [true, b, 1]);
      // A's preflight replayed now is stale: refused, and B's record is left as it is.
      await rejects(preflight(wf, keyA), /this finish is stale/);
      read = await S.readCritiqueOutcome({ workflowPath: wf });
      deepStrictEqual([read.current, read.outcome.review_attempt], [true, b]);
    });

    it('while a no-run retry is registered, neither a rerun of the earlier finalize nor a delayed launched finish vouches again; a launched attempt registered since does (C2-F2)', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const keyA = keyIn(dir, 'textA');
      const keyB = keyIn(dir, 'textB');
      await preflight(wf, keyA);
      const a = await settleNoRun(wf, keyA);
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: '', settledAttemptId: a });
      await preflight(wf, keyB);
      // A's finalize rerun from its kept text directory: its preflight takes the registration over no more, and its finish binds nothing.
      await preflight(wf, keyA);
      strictEqual((await outcomeOf(wf)).pending.id, idOf(wf, keyB));
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: '', settledAttemptId: a });
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, false);
      // A launched attempt settled before B's registration finishes late: it binds nothing.
      const { wf: wf2, dir: dir2 } = await workflow(t);
      await resume(wf2);
      const launched = await settled(wf2, 'concerns');
      await preflight(wf2, keyIn(dir2, 'textB'));
      await finish(wf2, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: launched });
      deepStrictEqual([(await outcomeOf(wf2)).status, (await S.readCritiqueOutcome({ workflowPath: wf2 })).current], ['unrecorded', false]);
      // A launched retry registered after B's registration binds, B abandoned.
      const retry = await settled(wf2, 'concerns');
      await finish(wf2, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: retry });
      deepStrictEqual([(await outcomeOf(wf2)).status, (await outcomeOf(wf2)).review_attempt, (await outcomeOf(wf2)).pending], ['recorded', retry, undefined]);
    });

    it('a no-run preflight registers its attempt before the CLI refuses a findings file it cannot read (C2-F2)', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const keyA = keyIn(dir, 'textA');
      await preflight(wf, keyA);
      const a = await settleNoRun(wf, keyA);
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: '', settledAttemptId: a });
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, true);
      const big = join(dir, 'big.json');
      writeFileSync(big, Buffer.alloc(70000, 32));
      const keyB = keyIn(dir, 'textB');
      const r = cli(['critique-outcome-check', '--workflow-path', wf, '--host', 'claude', '--findings-file', big, '--settled-run-id', '', '--settled-attempt-key', keyB, '--settled-attempt-type', 'review'], AUTO);
      strictEqual(r.status, 1, r.stdout);
      ok(/cannot read/.test(r.stderr), r.stderr);
      const read = await S.readCritiqueOutcome({ workflowPath: wf });
      deepStrictEqual([read.current, read.outcome.pending?.id], [false, idOf(wf, keyB)]);
    });

    it('a document finish takes the ledger only as its preflight checked it, and a generation opened in the dispatch\'s second binds nothing (C2-F3)', async (t) => {
      const RS = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/review-scope.mjs')).href);
      const setup = async (openedAt) => {
        const { wf, dir } = await workflow(t);
        await resume(wf);
        const fm = await fmOf(wf);
        const entries = RS.critiqueEntries(S.parseWorkflowFile(await readFile(wf, 'utf8')).body);
        const opened = RS.openGeneration(RS.emptyLedger(fm.workflow_id, '0123456789abcdef'), { mode: 'full', reason: 'full', tree: TREE, head: TREE, base: 'b', artifact: ['a.md'], document: true, targets: [], passages: [], critiqueEntries: entries }, openedAt);
        const run = 'review-20261202T000001Z-cdcdcd';
        await register(wf, run, '2026-12-02T00:00:01Z');
        const closeWith = (list) => RS.closeGeneration(opened.ledger, opened.generation, { findings: list }, '2026-12-02T00:00:02Z').ledger;
        const ledgerFile = join(wf, '..', '..', 'reviews', `${fm.workflow_id}.json`);
        mkdirSync(join(ledgerFile, '..'), { recursive: true });
        await writeFile(ledgerFile, JSON.stringify(closeWith([])));
        await close(wf, run, 'passed', '2026-12-02T00:00:03Z');
        const op = join(dir, 'op');
        mkdirSync(op);
        return { wf, run, op, ledgerFile, closeWith };
      };
      const { wf, run, op, ledgerFile, closeWith } = await setup(NOW);
      await S.critiqueOutcomeCheck({ workflowPath: wf, host: 'claude', findingsBytes: null, settledRunId: run, stageDir: op, env: AUTO });
      // Between the preflight and the finish the ledger's findings change (the same generation id, another close).
      await writeFile(ledgerFile, JSON.stringify(closeWith([{ id: 'NEW', severity: 'CRITICAL', location: 'a.md:1', text: 't' }])));
      const fin = () => finish(wf, REFINE, { operationDir: op, stagedTarget: { runId: run } });
      await fin();
      deepStrictEqual([(await outcomeOf(wf)).status, (await outcomeOf(wf)).source], ['unrecorded', null]);
      // The ledger as the preflight checked it: the control.
      await writeFile(ledgerFile, JSON.stringify(closeWith([])));
      await fin();
      deepStrictEqual([(await outcomeOf(wf)).status, (await outcomeOf(wf)).source, (await outcomeOf(wf)).open_critical], ['recorded', 'ledger', 0]);
      // The same generation with another tree than the preflight read: nothing.
      const tr = await setup(NOW);
      await S.critiqueOutcomeCheck({ workflowPath: tr.wf, host: 'claude', findingsBytes: null, settledRunId: tr.run, stageDir: tr.op, env: AUTO });
      const edited = tr.closeWith([]);
      edited.generations.at(-1).tree = 'b'.repeat(40);
      await writeFile(tr.ledgerFile, JSON.stringify(edited));
      await finish(tr.wf, REFINE, { operationDir: tr.op, stagedTarget: { runId: tr.run } });
      strictEqual((await outcomeOf(tr.wf)).status, 'unrecorded');
      // A generation still open at the preflight, closed later with the same findings: nothing.
      const o = await setup(NOW);
      const fmO = await fmOf(o.wf);
      const entriesO = RS.critiqueEntries(S.parseWorkflowFile(await readFile(o.wf, 'utf8')).body);
      const openG = RS.openGeneration(RS.emptyLedger(fmO.workflow_id, '0123456789abcdef'), { mode: 'full', reason: 'full', tree: TREE, head: TREE, base: 'b', artifact: ['a.md'], document: true, targets: [], passages: [], critiqueEntries: entriesO }, NOW);
      await writeFile(o.ledgerFile, JSON.stringify(openG.ledger));
      await S.critiqueOutcomeCheck({ workflowPath: o.wf, host: 'claude', findingsBytes: null, settledRunId: o.run, stageDir: o.op, env: AUTO });
      await writeFile(o.ledgerFile, JSON.stringify(o.closeWith([])));
      await finish(o.wf, REFINE, { operationDir: o.op, stagedTarget: { runId: o.run } });
      strictEqual((await outcomeOf(o.wf)).status, 'unrecorded');
      // A generation opened in the second the attempt was registered may be another critique-scope's: it binds nothing.
      const tie = await setup('2026-12-02T00:00:01Z');
      await stagedFinish(tie.wf, REFINE, tie.run);
      strictEqual((await outcomeOf(tie.wf)).status, 'unrecorded');
    });

    it('a new critique run makes the record stale; deferred findings carry forward across rounds with their provenance', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      let run = await settled(wf, 'concerns');
      // Round 1 records C1-F2 open, which round 2 resolves: C1-F1, deferred in
      // round 2, is a finding round 2 found (one round 1 left open would have
      // recurred after the refine, and is never deferred, C4-F2).
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([{ id: 'C1-F2', severity: 'MAJOR', state: 'open' }]), settledRunId: run });
      await resume(wf, 'refine');
      await finish(wf, { kind: 'verb', verb: 'critique', confidence: 'HIGH' });
      deepStrictEqual([(await S.readCritiqueOutcome({ workflowPath: wf })).current, (await S.readCritiqueOutcome({ workflowPath: wf })).reason], [false, 'not-critique']);
      await resume(wf);
      deepStrictEqual([(await S.readCritiqueOutcome({ workflowPath: wf })).current, (await S.readCritiqueOutcome({ workflowPath: wf })).reason], [false, 'unrecorded'], 'an interrupted critique never leaves the earlier record current');
      run = await settled(wf, 'concerns');
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([{ id: 'C1-F2', severity: 'MAJOR', state: 'resolved' }, { id: 'C1-F1', severity: 'MAJOR', state: 'deferred', limit: 'a special layout' }]), settledRunId: run });
      deepStrictEqual((await outcomeOf(wf)).deferred, [{ id: 'C1-F1', severity: 'MAJOR', limit: 'a special layout', deferred_at_cap: false, deferred_round: 2 }]);
      await resume(wf, 'refine');
      await finish(wf, { kind: 'verb', verb: 'critique', confidence: 'HIGH' });
      await resume(wf);
      run = await settled(wf, 'concerns');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run });
      const doc = await outcomeOf(wf);
      deepStrictEqual([doc.round, doc.limit, doc.open_major, doc.deferred.map((d) => [d.id, d.deferred_round])], [3, 3, 0, [['C1-F1', 2]]]);
      deepStrictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).prior_deferred, ['C1-F1']);
    });

    it('a document critique records from the review ledger; a findings file beside it is refused', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const fm = await fmOf(wf);
      const RS = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/review-scope.mjs')).href);
      const entries = RS.critiqueEntries(S.parseWorkflowFile(await readFile(wf, 'utf8')).body);
      const opened = RS.openGeneration(RS.emptyLedger(fm.workflow_id, '0123456789abcdef'), { mode: 'full', reason: 'full', tree: TREE, head: TREE, base: 'b', artifact: ['a.md'], document: true, targets: [], passages: [], critiqueEntries: entries }, NOW);
      const run = 'review-20261202T000001Z-ababab';
      await register(wf, run, '2026-12-02T00:00:01Z');
      const closed = RS.closeGeneration(opened.ledger, opened.generation, { findings: [{ id: 'NEW', severity: 'CRITICAL', location: 'a.md:1', text: 't' }] }, '2026-12-02T00:00:02Z');
      await close(wf, run, 'concerns', '2026-12-02T00:00:03Z');
      const reviews = join(wf, '..', '..', 'reviews');
      mkdirSync(reviews, { recursive: true });
      await writeFile(join(reviews, `${fm.workflow_id}.json`), JSON.stringify(closed.ledger));
      await rejects(finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: run }), /read from the ledger/);
      // A finish with no staged input (the direct flags) publishes no ledger (C2-F3).
      await finish(wf, REFINE, { settledRunId: run });
      strictEqual((await outcomeOf(wf)).status, 'unrecorded');
      await stagedFinish(wf, REFINE, run);
      const doc = await outcomeOf(wf);
      deepStrictEqual([doc.status, doc.source, doc.open_critical, doc.ledger, doc.findings_digest], ['recorded', 'ledger', 1, { id: '0123456789abcdef', generation: 1 }, null]);
    });

    it('a launched attempt with no registration recorded binds no ledger generation', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const fm = await fmOf(wf);
      const RS = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/review-scope.mjs')).href);
      const entries = RS.critiqueEntries(S.parseWorkflowFile(await readFile(wf, 'utf8')).body);
      const opened = RS.openGeneration(RS.emptyLedger(fm.workflow_id, '0123456789abcdef'), { mode: 'full', reason: 'full', tree: TREE, head: TREE, base: 'b', artifact: ['a.md'], document: true, targets: [], passages: [], critiqueEntries: entries }, NOW);
      const closed = RS.closeGeneration(opened.ledger, opened.generation, { findings: [] }, NOW);
      const reviews = join(wf, '..', '..', 'reviews');
      mkdirSync(reviews, { recursive: true });
      await writeFile(join(reviews, `${fm.workflow_id}.json`), JSON.stringify(closed.ledger));
      const run = await settled(wf, 'passed', { registered: false });
      await finish(wf, COMMIT, { settledRunId: run });
      strictEqual((await outcomeOf(wf)).status, 'unrecorded');
    });

    it('an earlier run\'s unregistered launched attempt settled after the next Phase 0 binds nothing', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns', { registered: false });
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run });
      strictEqual((await outcomeOf(wf)).status, 'unrecorded');
    });

    it('a critique review result with no attempt from before the run began does not block it; a gap noted since the run began does', async (t) => {
      const { wf } = await workflow(t);
      await S.commitEnsemble({ workflowPath: wf, run_id: 'review-20261201T000000Z-000000', phase: 'critique', ensemble_type: 'review', verdict: 'concerns', summary: 's', env: {} });
      // An older writer left the row and never noted its gap: the run's first
      // registration notes it, which is no news.
      {
        const { frontmatter: fm0, body: body0 } = S.parseWorkflowFile(await readFile(wf, 'utf8'));
        if (fm0.review_attempts !== undefined) {
          const d = JSON.parse(fm0.review_attempts);
          d.coverage.reasons = d.coverage.reasons.filter((r) => r !== 'missing-outcome');
          d.coverage.history_incomplete = d.coverage.reasons.length > 0;
          fm0.review_attempts = JSON.stringify(d);
          await writeFile(wf, S.assembleWorkflowFile(fm0, body0));
        }
      }
      await resume(wf);
      const run = await settled(wf, 'concerns');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run });
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, true, 'a historical orphan row');
      // A gap the attempts document noted since (its row since pruned).
      const text = await readFile(wf, 'utf8');
      const doc = JSON.parse(S.parseWorkflowFile(text).frontmatter.review_attempts);
      const gapsAtStart = JSON.parse(S.parseWorkflowFile(text).frontmatter.critique_outcome).since.gaps;
      ok(gapsAtStart.includes('missing-outcome'), 'noted before the run began');
      doc.coverage.reasons = [...doc.coverage.reasons, 'legacy-writer'];
      await writeFile(wf, text.replace(/^review_attempts: .*$/m, () => `review_attempts: ${JSON.stringify(JSON.stringify(doc))}`));
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).reason, 'superseded');
    });

    it('a finish takes the input staged for the attempt its finalize names: a replay of an earlier finalize in the same operation is stale, and a finish naming none, or one with nothing staged, is refused', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const op = join(dir, 'op');
      mkdirSync(op);
      const file = join(dir, 'f.json');
      await writeFile(file, JSON.stringify({ findings: [] }));
      const run = 'review-20261202T000001Z-acacac';
      await register(wf, run, '2026-12-02T00:00:01Z');
      let r = cli(['critique-outcome-check', '--workflow-path', wf, '--host', 'claude', '--findings-file', file, '--settled-run-id', run, '--stage-dir', op], AUTO);
      strictEqual(r.status, 0, r.stderr);
      await close(wf, run, 'concerns', '2026-12-02T00:00:02Z');
      const run2 = 'review-20261202T000003Z-adadad';
      await register(wf, run2, '2026-12-02T00:00:03Z');
      const file2 = join(dir, 'f2.json');
      await writeFile(file2, JSON.stringify({ findings: [{ id: 'C1-F1', severity: 'MAJOR', state: 'open' }] }));
      r = cli(['critique-outcome-check', '--workflow-path', wf, '--host', 'claude', '--findings-file', file2, '--settled-run-id', run2, '--stage-dir', op], AUTO);
      strictEqual(r.status, 0, r.stderr);
      await close(wf, run2, 'concerns', '2026-12-02T00:00:04Z');
      const fin = (...target) => cli(['finish-verb', '--workflow-path', wf, '--host', 'claude', '--next-action', 'n', '--operation-dir', op, ...target, '--next-step-kind', 'commit', '--next-step-confidence', 'HIGH'], AUTO);
      const before = await readFile(wf, 'utf8');
      r = fin('--staged-run-id', run);
      strictEqual(r.status, 1, r.stdout);
      ok(/this finish is stale/.test(r.stderr), r.stderr);
      r = fin();
      strictEqual(r.status, 1, r.stdout);
      ok(/names no settle target/.test(r.stderr), r.stderr);
      r = fin('--staged-run-id', 'review-20261202T000005Z-aeaeae');
      strictEqual(r.status, 1, r.stdout);
      ok(/no critique outcome input is staged/.test(r.stderr), r.stderr);
      strictEqual(await readFile(wf, 'utf8'), before, 'each refusal writes nothing');
      // The replayed finalize stops at its preflight, before settle, its note and its next action.
      r = cli(['critique-outcome-check', '--workflow-path', wf, '--host', 'claude', '--findings-file', file, '--settled-run-id', run, '--stage-dir', op], AUTO);
      strictEqual(r.status, 1, r.stdout);
      ok(/this finish is stale/.test(r.stderr), r.stderr);
      // A stage whose content names another attempt than its file name is refused.
      const { readdirSync, copyFileSync } = await import('node:fs');
      const stages = readdirSync(op).filter((n) => n.startsWith(S.CRITIQUE_OUTCOME_STAGE));
      strictEqual(stages.length, 2);
      const runStage = stages.find((n) => readFileSync(join(op, n), 'utf8').includes(`"settled_run_id":"${run}"`));
      const run2Stage = stages.find((n) => n !== runStage);
      const kept = readFileSync(join(op, run2Stage));
      copyFileSync(join(op, runStage), join(op, run2Stage));
      r = fin('--staged-run-id', run2);
      strictEqual(r.status, 1, r.stdout);
      ok(/names another attempt/.test(r.stderr), r.stderr);
      writeFileSync(join(op, run2Stage), kept);
      r = fin('--staged-run-id', run2);
      strictEqual(r.status, 0, r.stderr);
      deepStrictEqual([(await outcomeOf(wf)).status, (await outcomeOf(wf)).open_major, (await outcomeOf(wf)).settled_run_id], ['recorded', 1, run2]);
    });

    it('a review result from before the attempts document existed does not make the run\'s own clean outcome stale', async (t) => {
      const { wf } = await workflow(t);
      await S.commitEnsemble({ workflowPath: wf, run_id: 'review-20261201T000000Z-000001', phase: 'critique', ensemble_type: 'review', verdict: 'concerns', summary: 's', env: {} });
      {
        const { frontmatter: fm0, body: body0 } = S.parseWorkflowFile(await readFile(wf, 'utf8'));
        delete fm0.review_attempts;
        await writeFile(wf, S.assembleWorkflowFile(fm0, body0));
      }
      await resume(wf);
      const run = await settled(wf, 'concerns');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run });
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, true);
    });

    it('rows an older writer pruned unseen since the run began make the record stale', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run });
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, true);
      const { frontmatter: fm, body } = S.parseWorkflowFile(await readFile(wf, 'utf8'));
      const seen = JSON.parse(fm.review_attempts).seen;
      ok(typeof seen === 'string', 'the last writer noted the newest row it saw');
      fm.ensemble_results = fm.ensemble_results.filter((r) => r.run_id !== seen);
      await writeFile(wf, S.assembleWorkflowFile(fm, body));
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).reason, 'superseded');
    });

    it('a critique review result with no attempt that arrives during the run makes the record stale wherever retention sorts it', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run });
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, true);
      // An orphan whose completion sorts it first among the rows.
      const { frontmatter: fm, body } = S.parseWorkflowFile(await readFile(wf, 'utf8'));
      fm.ensemble_results = [{ ...fm.ensemble_results[0], run_id: 'review-20261101T000000Z-0f0f0f', completed_at: '2026-11-01T00:00:00Z' }, ...fm.ensemble_results];
      await writeFile(wf, S.assembleWorkflowFile(fm, body));
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).reason, 'superseded');
    });

    it('a critique review result with no attempt behind it (an older writer\'s commit) leaves the record not current', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run });
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, true);
      await S.commitEnsemble({ workflowPath: wf, run_id: 'review-20261202T000009Z-999999', phase: 'critique', ensemble_type: 'review', verdict: 'concerns', summary: 's', env: {} });
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).reason, 'superseded');
    });

    it('a recovery finalize settling the real run beside an earlier empty-id stage in the same operation directory records from its own input', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const op = join(dir, 'op');
      mkdirSync(op);
      const empty = join(dir, 'e.json');
      await writeFile(empty, JSON.stringify({ findings: [] }));
      const real = join(dir, 'r.json');
      await writeFile(real, JSON.stringify({ findings: [{ id: 'C1-F1', severity: 'MAJOR', state: 'open' }] }));
      const check = (file, args) => cli(['critique-outcome-check', '--workflow-path', wf, '--host', 'claude', '--findings-file', file, '--stage-dir', op, ...args], AUTO);
      const key = join(dir, 'text1');
      mkdirSync(key);
      // The first finalize staged for no run, then its settle refused (a run was pending).
      let r = check(empty, ['--settled-run-id', '', '--settled-attempt-key', key, '--settled-attempt-type', 'review']);
      strictEqual(r.status, 0, r.stderr);
      const run = await settled(wf, 'concerns');
      r = check(real, ['--settled-run-id', run]);
      strictEqual(r.status, 0, r.stderr);
      const fin = cli(['finish-verb', '--workflow-path', wf, '--host', 'claude', '--next-action', 'n', '--operation-dir', op, '--staged-run-id', run, '--next-step-kind', 'verb', '--next-step-verb', 'refine', '--next-step-confidence', 'HIGH'], AUTO);
      strictEqual(fin.status, 0, fin.stderr);
      deepStrictEqual([(await outcomeOf(wf)).status, (await outcomeOf(wf)).open_major, (await outcomeOf(wf)).settled_run_id], ['recorded', 1, run]);
    });

    it('the preflight refuses what finish-verb would, before settle, and writes nothing', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const file = join(dir, 'f.json');
      await writeFile(file, JSON.stringify({ findings: [{ id: 'A', severity: 'CRITICAL', state: 'deferred', limit: 'x' }] }));
      const before = await readFile(wf, 'utf8');
      let r = cli(['critique-outcome-check', '--workflow-path', wf, '--host', 'claude', '--findings-file', file, '--settled-run-id', ''], AUTO);
      strictEqual(r.status, 1);
      ok(/a CRITICAL never is/.test(r.stderr), r.stderr);
      await writeFile(file, JSON.stringify({ findings: [{ id: 'A', severity: 'MAJOR', state: 'open' }] }));
      r = cli(['critique-outcome-check', '--workflow-path', wf, '--host', 'claude', '--findings-file', file, '--settled-run-id', ''], AUTO);
      strictEqual(r.status, 0, r.stderr);
      // A finalize that names no attempt (no key) binds none, before settle as
      // in finish-verb's write (C1-F1): nothing it would record vouches.
      deepStrictEqual([JSON.parse(r.stdout).status, JSON.parse(r.stdout).open_major], ['unrecorded', null]);
      strictEqual(await readFile(wf, 'utf8'), before);
      // Interactively it checks the file and enforces nothing.
      r = cli(['critique-outcome-check', '--workflow-path', wf, '--host', 'claude', '--findings-file', '', '--settled-run-id', '']);
      deepStrictEqual([r.status, JSON.parse(r.stdout).enforced], [0, false]);
      // finish-verb refuses the flags for another verb.
      await resume(wf, 'refine');
      r = cli(['finish-verb', '--workflow-path', wf, '--host', 'claude', '--next-action', 'n', '--next-step-kind', 'commit', '--next-step-confidence', 'HIGH', '--critique-findings-file', file, '--settled-run-id', ''], AUTO);
      strictEqual(r.status, 1);
      ok(/go with the critique verb/.test(r.stderr), r.stderr);
    });

    it('the preflight stages the checked input in the operation directory, and finish-verb given that directory records from it', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      const file = join(dir, 'critique-findings.json');
      await writeFile(file, JSON.stringify({ findings: [{ id: 'C1-F1', severity: 'CRITICAL', state: 'open' }] }));
      const made = cli(['tmpdir-make', '--kind', 'op'], AUTO);
      strictEqual(made.status, 0, made.stderr);
      const op = made.stdout.trim();
      t.after(() => cli(['tmpdir-release', '--path', op]));
      const r = cli(['critique-outcome-check', '--workflow-path', wf, '--host', 'claude', '--findings-file', file, '--settled-run-id', run, '--stage-dir', op], AUTO);
      strictEqual(r.status, 0, r.stderr);
      ok(JSON.parse(r.stdout).staged.includes(S.CRITIQUE_OUTCOME_STAGE));
      const fin = cli(['finish-verb', '--workflow-path', wf, '--host', 'claude', '--next-action', 'n', '--operation-dir', op, '--staged-run-id', run,
        '--next-step-kind', 'verb', '--next-step-verb', 'refine', '--next-step-confidence', 'HIGH'], AUTO);
      strictEqual(fin.status, 0, fin.stderr);
      const doc = await outcomeOf(wf);
      deepStrictEqual([doc.status, doc.open_critical, doc.settled_run_id], ['recorded', 1, run]);
    });

    it('the preflight checks the bytes the finalize pinned; input staged for another critique run is refused', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      const file = join(dir, 'critique-findings.json');
      await writeFile(file, JSON.stringify({ findings: [] }));
      const made = cli(['tmpdir-make', '--kind', 'op'], AUTO);
      strictEqual(made.status, 0, made.stderr);
      const op = made.stdout.trim();
      t.after(() => cli(['tmpdir-release', '--path', op]));
      const check = (sha) => cli(['critique-outcome-check', '--workflow-path', wf, '--host', 'claude', '--findings-file', file, '--findings-sha256', sha, '--settled-run-id', run, '--stage-dir', op], AUTO);
      let r = check('0'.repeat(64));
      strictEqual(r.status, 1);
      ok(/not the one the finalize pinned/.test(r.stderr), r.stderr);
      r = check(createHash('sha256').update(await readFile(file)).digest('hex'));
      strictEqual(r.status, 0, r.stderr);
      // A new critique run (a new Phase 0) must not take the input staged for this one.
      await resume(wf);
      const run2 = await settled(wf, 'concerns');
      const before = await readFile(wf, 'utf8');
      const fin = cli(['finish-verb', '--workflow-path', wf, '--host', 'claude', '--next-action', 'n', '--operation-dir', op, '--staged-run-id', run,
        '--next-step-kind', 'verb', '--next-step-verb', 'refine', '--next-step-confidence', 'HIGH'], AUTO);
      strictEqual(fin.status, 1, `staged for ${run}, finished after ${run2}`);
      ok(/is critique run 1's, not this run's|this finish is stale/.test(fin.stderr), fin.stderr);
      strictEqual(await readFile(wf, 'utf8'), before);
    });

    it('interactively and on Codex nothing is written; a later-version record is preserved byte for byte', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf, 'critique', {});
      const run = await settled(wf, 'concerns');
      await finish(wf, { kind: 'owner-decision', confidence: 'MEDIUM' }, { critiqueFindingsBytes: findings([]), settledRunId: run, ownerGate: { gate: 'scope-routing', anchor: 'routing-recommendation' } }, {});
      strictEqual((await fmOf(wf)).critique_outcome, undefined, 'interactive');
      await S.finishVerb({ workflowPath: wf, host: 'codex', nextAction: 'n', nextStep: { kind: 'owner-decision', confidence: 'MEDIUM' }, ownerGate: { gate: 'scope-routing', anchor: 'routing-recommendation' }, env: AUTO, critiqueFindingsBytes: findings([]), settledRunId: run });
      strictEqual((await fmOf(wf)).critique_outcome, undefined, 'codex');
      const text = await readFile(wf, 'utf8');
      const end = text.indexOf('\n---\n');
      const later = 'critique_outcome: "{\\"v\\":2,\\"new\\":true}"';
      await writeFile(wf, `${text.slice(0, end)}\n${later}${text.slice(end)}`);
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: run });
      ok((await readFile(wf, 'utf8')).includes(later), 'a later version is another release\'s');
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).reason, 'later-version');
    });

    it('the verify form records the outcome in its write', async (t) => {
      const dir = tmpDir(t, `${persona}-outcome-verify-`);
      const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-C', dir, ...args], { encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'feat/x');
      await writeFile(join(dir, '.gitignore'), '.agentic-plugins/state/\n');
      mkdirSync(join(dir, 'tests'), { recursive: true });
      mkdirSync(join(dir, '.agentic-plugins'), { recursive: true });
      await writeFile(join(dir, 'tests/a.mjs'), '// fixture\n');
      await writeFile(join(dir, '.agentic-plugins/verify-checks.json'), await readFile(join(personaInfo(persona).path('.'), '..', '..', '.agentic-plugins/verify-checks.json'), 'utf8'));
      git('add', '-A');
      git('commit', '-q', '-m', 'fixture');
      const sha = git('rev-parse', 'HEAD');
      const { filePath: wf } = await S.createWorkflow({ repoRoot: dir, verb: 'compose', host: 'claude', gitBaseline: { branch: 'feat/x', head: sha, status_digest: '' }, originalRequest: 'outcome' });
      await resume(wf);
      const run = await settled(wf, 'concerns');
      const env = { ...AUTO, AGENTIC_AUTOPILOT_VERIFY: sha, AGENTIC_AUTOPILOT_STEP: '3' };
      await S.finishVerb({
        workflowPath: wf, host: 'claude', nextAction: 'Verify', nextStep: { kind: 'verify', confidence: 'HIGH' }, env, cwd: dir,
        verifyRequest: { checks: [{ kind: 'test', args: { files: ['tests/a.mjs'] } }], on_pass: COMMIT, confidence: 'HIGH' },
        critiqueFindingsBytes: findings([]), settledRunId: run,
      });
      deepStrictEqual([(await fmOf(wf)).next_step_kind, (await outcomeOf(wf)).status, (await outcomeOf(wf)).round], ['verify', 'recorded', 1]);
    });

    it('the verify form records in its one write: an outcome the write refuses leaves the round and the next step unchanged', async (t) => {
      const dir = tmpDir(t, `${persona}-outcome-verify-refused-`);
      const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-C', dir, ...args], { encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'feat/x');
      await writeFile(join(dir, '.gitignore'), '.agentic-plugins/state/\n');
      mkdirSync(join(dir, 'tests'), { recursive: true });
      mkdirSync(join(dir, '.agentic-plugins'), { recursive: true });
      await writeFile(join(dir, 'tests/a.mjs'), '// fixture\n');
      await writeFile(join(dir, '.agentic-plugins/verify-checks.json'), await readFile(join(personaInfo(persona).path('.'), '..', '..', '.agentic-plugins/verify-checks.json'), 'utf8'));
      git('add', '-A');
      git('commit', '-q', '-m', 'fixture');
      const sha = git('rev-parse', 'HEAD');
      const { filePath: wf } = await S.createWorkflow({ repoRoot: dir, verb: 'compose', host: 'claude', gitBaseline: { branch: 'feat/x', head: sha, status_digest: '' }, originalRequest: 'outcome' });
      await resume(wf);
      const run = await settled(wf, 'concerns');
      const before = await fmOf(wf);
      const env = { ...AUTO, AGENTIC_AUTOPILOT_VERIFY: sha, AGENTIC_AUTOPILOT_STEP: '3' };
      const request = { checks: [{ kind: 'test', args: { files: ['tests/a.mjs'] } }], on_pass: COMMIT, confidence: 'HIGH' };
      // A deferral in round 1 is refused inside the write, after the count.
      await rejects(S.finishVerb({
        workflowPath: wf, host: 'claude', nextAction: 'Verify', nextStep: { kind: 'verify', confidence: 'HIGH' }, env, cwd: dir, verifyRequest: request,
        critiqueFindingsBytes: findings([{ id: 'C1-F1', severity: 'MAJOR', state: 'deferred', limit: 'a special layout' }]), settledRunId: run,
      }), /only from a critique's second round/);
      const after = await fmOf(wf);
      deepStrictEqual([after.critique_rounds, after.next_step_kind, after.critique_outcome], [before.critique_rounds, before.next_step_kind, before.critique_outcome]);
    });

    it('a retry registered in the same critique run makes the recorded outcome stale at once, and a replayed earlier finish records nothing current', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      await register(wf, 'review-20261202T000001Z-aaaaaa', '2026-12-02T00:00:01Z');
      await close(wf, 'review-20261202T000001Z-aaaaaa', 'concerns', '2026-12-02T00:00:05Z');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: 'review-20261202T000001Z-aaaaaa' });
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, true);
      // Registered, not yet settled: the record is no longer the latest review's.
      await register(wf, 'review-20261202T000006Z-bbbbbb', '2026-12-02T00:00:06Z');
      deepStrictEqual([(await S.readCritiqueOutcome({ workflowPath: wf })).current, (await S.readCritiqueOutcome({ workflowPath: wf })).reason], [false, 'superseded']);
      // The first attempt's finalize replayed once the retry settled binds nothing.
      await close(wf, 'review-20261202T000006Z-bbbbbb', 'failed', '2026-12-02T00:00:09Z');
      const before = await readFile(wf, 'utf8');
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([{ id: 'C1-F1', severity: 'MAJOR', state: 'open' }]), settledRunId: 'review-20261202T000001Z-aaaaaa' }), /this finish is stale/);
      strictEqual(await readFile(wf, 'utf8'), before, 'its next step is never published');
    });

    it('an attempt of the earlier critique run settled after the next Phase 0 binds nothing, in the same second or not', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      await register(wf, 'review-20261202T000001Z-cccccc', '2026-12-02T00:00:01Z');
      // The next critique run begins before the first run's attempt is settled.
      await resume(wf);
      await close(wf, 'review-20261202T000001Z-cccccc', 'concerns', '2026-12-02T00:00:01Z');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: 'review-20261202T000001Z-cccccc' });
      deepStrictEqual([(await outcomeOf(wf)).status, (await outcomeOf(wf)).review_attempt], ['unrecorded', null]);
      // A run that began with no record of where its attempts start (interactively) binds none either.
      await resume(wf, 'critique', {});
      const run = await settled(wf, 'concerns');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run });
      strictEqual((await outcomeOf(wf)).status, 'unrecorded');
    });

    it('a document retry reusing the generation an earlier attempt closed records nothing; an open replacement generation leaves nothing current', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const fm = await fmOf(wf);
      const RS = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/review-scope.mjs')).href);
      const entries = RS.critiqueEntries(S.parseWorkflowFile(await readFile(wf, 'utf8')).body);
      const reviews = join(wf, '..', '..', 'reviews');
      mkdirSync(reviews, { recursive: true });
      const ledgerFile = join(reviews, `${fm.workflow_id}.json`);
      const GEN = { mode: 'full', reason: 'full', tree: TREE, head: TREE, base: 'b', artifact: ['a.md'], document: true, targets: [], passages: [], critiqueEntries: entries };
      const opened = RS.openGeneration(RS.emptyLedger(fm.workflow_id, '0123456789abcdef'), GEN, '2026-12-02T00:00:00Z');
      await register(wf, 'review-20261202T000001Z-dddddd', '2026-12-02T00:00:01Z');
      const closed = RS.closeGeneration(opened.ledger, opened.generation, { findings: [] }, '2026-12-02T00:00:04Z');
      await writeFile(ledgerFile, JSON.stringify(closed.ledger));
      await close(wf, 'review-20261202T000001Z-dddddd', 'passed', '2026-12-02T00:00:05Z');
      await stagedFinish(wf, COMMIT, 'review-20261202T000001Z-dddddd');
      deepStrictEqual([(await outcomeOf(wf)).status, (await outcomeOf(wf)).source], ['recorded', 'ledger']);
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, true);
      // A replacement generation opened since (a rerun of critique-scope) leaves it not current.
      const reopened = RS.openGeneration(closed.ledger, GEN, '2026-12-02T00:00:05Z');
      await writeFile(ledgerFile, JSON.stringify(reopened.ledger));
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).reason, 'ledger-moved');
      await writeFile(ledgerFile, JSON.stringify(closed.ledger));
      // A second attempt of the same run, with no new critique-scope: the closed generation is the first one's.
      await register(wf, 'review-20261202T000006Z-eeeeee', '2026-12-02T00:00:06Z');
      await close(wf, 'review-20261202T000006Z-eeeeee', 'passed', '2026-12-02T00:00:09Z');
      await stagedFinish(wf, COMMIT, 'review-20261202T000006Z-eeeeee');
      deepStrictEqual([(await outcomeOf(wf)).status, (await outcomeOf(wf)).review_attempt], ['unrecorded', 'review-20261202T000006Z-eeeeee']);
    });

    it('the preflight of a rerun takes the attempt already settled: another findings file is refused before settle', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([{ id: 'C1-F1', severity: 'MAJOR', state: 'open' }]), settledRunId: run });
      const file = join(dir, 'other.json');
      await writeFile(file, JSON.stringify({ findings: [] }));
      const r = cli(['critique-outcome-check', '--workflow-path', wf, '--host', 'claude', '--findings-file', file, '--settled-run-id', run], AUTO);
      strictEqual(r.status, 1, r.stdout);
      ok(/already recorded from another findings file/.test(r.stderr), r.stderr);
    });

    it('a retry of the same critique run keeps a deferral its findings file leaves out', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      let run = await settled(wf, 'concerns');
      // Round 1 records C1-F2 open, which round 2 resolves: C1-F1, deferred in
      // round 2, is a finding round 2 found (one round 1 left open would have
      // recurred after the refine, and is never deferred, C4-F2).
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([{ id: 'C1-F2', severity: 'MAJOR', state: 'open' }]), settledRunId: run });
      await resume(wf, 'refine');
      await finish(wf, { kind: 'verb', verb: 'critique', confidence: 'HIGH' });
      await resume(wf);
      run = await settled(wf, 'concerns');
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([{ id: 'C1-F2', severity: 'MAJOR', state: 'resolved' }, { id: 'C1-F1', severity: 'MAJOR', state: 'deferred', limit: 'a special layout' }]), settledRunId: run });
      // A retry in the same run, its file listing nothing.
      run = await settled(wf, 'concerns');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run });
      deepStrictEqual((await outcomeOf(wf)).deferred.map((d) => [d.id, d.deferred_round]), [['C1-F1', 2]]);
    });

    it('an attempt dropped by compaction since the run began leaves its attempts unknown: nothing binds, and a record reads not current', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run });
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).current, true);
      // Compaction dropped an attempt since (coverage.truncated grew).
      const text = await readFile(wf, 'utf8');
      const fm0 = S.parseWorkflowFile(text).frontmatter;
      const doc = JSON.parse(fm0.review_attempts);
      doc.coverage = { history_incomplete: true, reasons: ['truncation'], truncated: 1 };
      const raw = JSON.stringify(JSON.stringify(doc));
      await writeFile(wf, text.replace(/^review_attempts: .*$/m, () => `review_attempts: ${raw}`));
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).reason, 'attempts-truncated');
      const late = await settled(wf, 'concerns');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: late });
      strictEqual((await outcomeOf(wf)).status, 'unrecorded');
    });

    it('a retry dispatched but not yet registered as an attempt (its pending row) makes the record stale', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run });
      const text = await readFile(wf, 'utf8');
      const end = text.indexOf('\n---\n');
      await writeFile(wf, `${text.slice(0, end)}\npending_ensemble:\n  - phase: critique\n    ensemble_type: review\n    run_id: review-20261202T000009Z-ffffff\n    started_at: '2026-12-02T00:00:09Z'${text.slice(end)}`);
      strictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).reason, 'superseded');
    });

    it('a no-run attempt is bound by the key its settle derives its id from: a replay of an earlier no-run finalize binds nothing', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const keyA = join(dir, 'textA');
      const keyB = join(dir, 'textB');
      mkdirSync(keyA);
      mkdirSync(keyB);
      // The ids settle would give, as state.mjs derives them.
      const idOf = (key) => {
        const digest = createHash('sha256').update([realpathSync(wf), 'critique', 'review', realpathSync(key)].join('\0')).digest('hex').slice(0, 16);
        return `review-norun-${digest}`;
      };
      const noRun = (key) => S.recordReviewAttempt({ workflowPath: wf, env: {}, attempt: { id: idOf(key), phase: 'critique', type: 'review', state: 'closed', outcome: 'skipped', reason: 'local-only', tree: null, tree_reason: 'no-launch' } });
      const op = (name) => { const d = join(dir, name); mkdirSync(d); return d; };
      const check = (key, file, stage) => cli(['critique-outcome-check', '--workflow-path', wf, '--host', 'claude', '--findings-file', file, '--settled-run-id', '', '--stage-dir', stage, '--settled-attempt-key', key, '--settled-attempt-type', 'review'], AUTO);
      const fileA = join(dir, 'a.json');
      await writeFile(fileA, JSON.stringify({ findings: [] }));
      const fileB = join(dir, 'b.json');
      await writeFile(fileB, JSON.stringify({ findings: [{ id: 'C1-F1', severity: 'MAJOR', state: 'open' }] }));
      const opA = op('opA');
      strictEqual(check(keyA, fileA, opA).status, 0);
      await noRun(keyA);
      // B settles after A, then A's finish is replayed.
      const opB = op('opB');
      strictEqual(check(keyB, fileB, opB).status, 0);
      await noRun(keyB);
      const finishOp = (o, key) => cli(['finish-verb', '--workflow-path', wf, '--host', 'claude', '--next-action', 'n', '--operation-dir', o, '--staged-run-id', '', '--staged-attempt-key', key, '--staged-attempt-type', 'review', '--next-step-kind', 'commit', '--next-step-confidence', 'HIGH'], AUTO);
      // A's input names an attempt that is no longer the one settled last: refused, writing nothing.
      let r = finishOp(opA, keyA);
      strictEqual(r.status, 1, r.stdout);
      ok(/this finish is stale/.test(r.stderr), r.stderr);
      strictEqual((await outcomeOf(wf)).status, 'unrecorded', 'A\'s findings are never recorded as B\'s');
      r = finishOp(opB, keyB);
      strictEqual(r.status, 0, r.stderr);
      deepStrictEqual([(await outcomeOf(wf)).status, (await outcomeOf(wf)).open_major, (await outcomeOf(wf)).review_attempt], ['recorded', 1, idOf(keyB)]);
      // A rerun of B's preflight with another file is refused before settle.
      const opC = op('opC');
      r = check(keyB, fileA, opC);
      strictEqual(r.status, 1, r.stdout);
      ok(/already recorded from another findings file/.test(r.stderr), r.stderr);
    });

    it('one input per operation directory: a second finalize staging another input is refused', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const run = await settled(wf, 'concerns');
      const stage = join(dir, 'op');
      mkdirSync(stage);
      const file = join(dir, 'f.json');
      await writeFile(file, JSON.stringify({ findings: [] }));
      const check = () => cli(['critique-outcome-check', '--workflow-path', wf, '--host', 'claude', '--findings-file', file, '--settled-run-id', run, '--stage-dir', stage], AUTO);
      strictEqual(check().status, 0);
      strictEqual(check().status, 0, 'the same input again');
      await writeFile(file, JSON.stringify({ findings: [{ id: 'C1-F1', severity: 'MAJOR', state: 'open' }] }));
      const r = check();
      strictEqual(r.status, 1, r.stdout);
      ok(/already staged/.test(r.stderr), r.stderr);
    });

    it('a findings file naming a ledger deferral\'s id borrows none of its provenance', async () => {
      const prior = { deferred: [{ id: 'G1-F1', severity: 'MAJOR', limit: 'ledger', deferred_at_cap: false, deferred_round: 2, ledger: '0123456789abcdef' }] };
      const CO = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/critique-outcome.mjs')).href);
      const p = CO.parseCritiqueFindings(JSON.stringify({ findings: [{ id: 'G1-F1', severity: 'MAJOR', state: 'deferred', limit: 'x' }] }));
      throws(() => CO.projectFindings(p, { prior, round: 1, atCap: false }), /second round/);
      deepStrictEqual(CO.projectFindings(CO.parseCritiqueFindings('{"findings":[]}'), { prior, round: 1, atCap: false }).deferred, prior.deferred, 'carried while unnamed');
    });

    it('the round count judges the attempt the outcome binds: an earlier attempt failing late does not uncount the run', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      await register(wf, 'review-20261202T000001Z-111111', '2026-12-02T00:00:01Z');
      await register(wf, 'review-20261202T000002Z-222222', '2026-12-02T00:00:02Z');
      await close(wf, 'review-20261202T000002Z-222222', 'concerns', '2026-12-02T00:00:05Z');
      await close(wf, 'review-20261202T000001Z-111111', 'failed', '2026-12-02T00:00:06Z');
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: 'review-20261202T000002Z-222222' });
      deepStrictEqual([(await fmOf(wf)).critique_rounds, (await outcomeOf(wf)).status, (await outcomeOf(wf)).round], [1, 'recorded', 1]);
    });
  });
}
