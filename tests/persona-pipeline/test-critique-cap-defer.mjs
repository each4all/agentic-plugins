// ADR-0072 Decision 2 — at the critique cap, open MAJOR findings become known
// limits and the subtask proceeds; the gate still fires on a CRITICAL, a
// recurring, a peer-contested or a veto finding. In every persona the units
// reach:
//
//   - the document path (lib/review-scope.mjs closeGeneration { atCap }):
//     every MAJOR still open is deferred whatever its path (carried, judged
//     ambiguously, left open), its severity kept and a known limit drawn from
//     the finding when none was asked; a CRITICAL, a recurring, a veto and a
//     conflict finding stay open; below the cap nothing changes
//   - what the cap decision reads (lib/critique-outcome.mjs capFindings): the
//     open counts and the protected findings of a findings file or of the
//     ledger this critique closed, unknown otherwise
//   - the decision (state.mjs), under an autopilot run at the cap: finish-verb
//     refuses commit (and a request whose on_pass is commit) while a CRITICAL,
//     a protected finding or an undeferred MAJOR is open, or with no findings
//     it can read, writing nothing; the owner gate critique-cap proceeds; a
//     findings file that defers every open MAJOR proceeds, recording each as
//     deferred at the cap; critique-cap-check --findings-file decides the same
//     before settle; below the cap and interactively nothing is refused
//   - the commit body (phase7-commit.mjs): each finding deferred at the cap,
//     one line, under the landing pull request's heading, also after a body
//     the worker wrote and in every commit of a split, once

for (const name of Object.keys(process.env)) if (name.startsWith('AGENTIC_')) delete process.env[name];

import { describe, it } from 'node:test';
import { deepStrictEqual, ok, rejects, strictEqual } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { personaInfo, personasFor, REPO_ROOT } from './_personas.mjs';
import { tmpDir } from '../_tmp.mjs';

const RUN = 'autopilot-20261203T084139Z-141fe8';
const NOW = '2026-12-03T00:00:00Z';
const TREE = 'a'.repeat(40);

// ---------------------------------------------------------------------------
// The document path and what the decision reads (pure)

for (const persona of personasFor('scripts/lib/review-scope.mjs')) {
  const RS = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/review-scope.mjs')).href);
  const CO = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/critique-outcome.mjs')).href);
  const FIELDS = { mode: 'full', reason: 'full', tree: 't', head: 'h', base: 'b', artifact: ['a.md'], document: true, targets: [] };
  const critique = (ledger, findings, fields = {}, atCap = false) => {
    const opened = RS.openGeneration(ledger, { ...FIELDS, ...fields }, NOW);
    return RS.closeGeneration(opened.ledger, opened.generation, { findings }, NOW, { atCap });
  };
  const NEW = (severity, extra = {}) => ({ id: 'NEW', severity, location: 'a.md:3', text: `a ${severity} finding`, ...extra });
  const byId = (ledger, id) => ledger.findings.find((f) => f.id === id);

  describe(`${persona}: ADR-0072 D2 — the review ledger at the cap (closeGeneration atCap)`, () => {
    it('defers every open MAJOR at the cap, carried, ambiguous and left open, with its severity; a CRITICAL, a recurring, a veto and a conflict one stay open', () => {
      const one = critique(RS.emptyLedger('wf'), [NEW('MAJOR'), NEW('MAJOR'), NEW('MAJOR'), NEW('CRITICAL'), NEW('MAJOR', { veto: true }), NEW('MAJOR', { conflict: true }), NEW('MAJOR')]);
      const refined = RS.recordRefine(one.ledger, { targets: ['G1-F7'], treeAfter: 't2' }, NOW).ledger;
      // A scoped critique: G1-F1 is carried unreported, G1-F2 judged
      // ambiguously (a defer and none), G1-F3 asked to defer, G1-F7 recurring
      // (its refine's target judged unresolved); a new MAJOR left open outside
      // the passage.
      const scoped = { mode: 'scoped', passages: [{ path: 'a.md', start: 1, end: 5, deleted: false }], targets: ['G1-F7'] };
      const two = critique(refined, [
        { id: 'G1-F2', defer: 'a special layout', location: 'a.md:3' }, { id: 'G1-F2', location: 'a.md:3' },
        { id: 'G1-F3', defer: 'a hand-made file only', location: 'a.md:3' },
        { id: 'G1-F7', verdict: 'unresolved', location: 'a.md:3' },
        NEW('MAJOR', { location: 'a.md:40', text: 'line one\nline\ttwo' }),
      ], scoped, true);
      strictEqual(byId(two.ledger, 'G2-F1') !== undefined, true);
      deepStrictEqual(two.result.at_cap, true);
      deepStrictEqual(two.result.deferred_at_cap.sort(), ['G1-F1', 'G1-F2', 'G1-F3', 'G2-F1']);
      for (const id of ['G1-F1', 'G1-F2', 'G1-F3', 'G2-F1']) deepStrictEqual([byId(two.ledger, id).disposition, byId(two.ledger, id).severity], ['deferred', 'MAJOR'], id);
      deepStrictEqual(two.result.carry.sort(), ['G1-F4', 'G1-F5', 'G1-F6', 'G1-F7']);
      // The limit asked for is kept; one drawn from the finding is one line.
      strictEqual(byId(two.ledger, 'G1-F3').defer_reason, 'a hand-made file only');
      strictEqual(byId(two.ledger, 'G2-F1').defer_reason, 'Deferred at the critique cap: a.md:40: line one line two');
      strictEqual(two.result.deferral_refused.some((r) => ['G1-F2', 'G1-F3'].includes(r.id)), false, 'a deferral taken at the cap is no refusal');
      RS.validateLedger(two.ledger, 'wf');
      // The outcome the ledger projects lists them as deferred at the cap.
      const entries = 2;
      two.ledger.generations.at(-1).critique_entries = entries;
      const projected = CO.projectLedger(two.ledger, { entries, round: 3, atCap: true });
      deepStrictEqual(projected.deferred.filter((d) => d.deferred_at_cap).map((d) => d.id).sort(), ['G1-F1', 'G1-F2', 'G1-F3', 'G2-F1']);
      // What the decision reads: the CRITICAL and the three protected left open.
      const cap = CO.capFindings({ ledger: two.ledger, entries });
      deepStrictEqual([cap.known, cap.open_critical, cap.open_major, cap.protected.sort()], [true, 1, 3, ['G1-F5', 'G1-F6', 'G1-F7']]);
      strictEqual(cap.critical.length, 1, 'the open CRITICAL is named by its id');
    });

    it('a deferral at the cap survives a critique run that recorded no outcome: a later close carries it as deferred at the cap', () => {
      const one = critique(RS.emptyLedger('wf'), [NEW('MAJOR')], {}, true);
      strictEqual(byId(one.ledger, 'G1-F1').deferred_at_cap, true);
      RS.validateLedger(one.ledger, 'wf');
      // The peer failed after this close: no outcome. The rerun closes G2.
      const two = critique(one.ledger, [], {}, true);
      two.ledger.generations.at(-1).critique_entries = 2;
      const projected = CO.projectLedger(two.ledger, { entries: 2, round: 3, atCap: true });
      deepStrictEqual(projected.deferred.map((d) => [d.id, d.deferred_at_cap, d.deferred_round]), [['G1-F1', true, 3]]);
      // left_open_now never names a finding the cap deferred.
      const scoped = critique(RS.emptyLedger('wf'), [NEW('MAJOR', { location: 'a.md:40' })], { mode: 'scoped', passages: [{ path: 'a.md', start: 1, end: 5, deleted: false }] }, true);
      deepStrictEqual([scoped.result.left_open_now, scoped.result.deferred_at_cap], [[], ['G1-F1']]);
    });

    it('C1-F5 — a recurred finding stays protected at the cap though a later critique reports it at a lower severity', () => {
      const one = critique(RS.emptyLedger('wf'), [NEW('MAJOR')]);
      const refined = RS.recordRefine(one.ledger, { targets: ['G1-F1'], treeAfter: 't2' }, NOW).ledger;
      const two = critique(refined, [{ id: 'G1-F1', verdict: 'unresolved', severity: 'MINOR', location: 'a.md:3' }], {}, true);
      two.ledger.generations.at(-1).critique_entries = 2;
      const f = byId(two.ledger, 'G1-F1');
      strictEqual(f.disposition === 'deferred', false, 'never swept at the cap');
      deepStrictEqual(RS.recurredFindings(two.ledger), ['G1-F1']);
      deepStrictEqual(CO.capFindings({ ledger: two.ledger, entries: 2 }).protected, ['G1-F1'], `severity now ${f.severity}`);
    });

    it('C1-F7 — a deferral carried from before the cap that the cap defers again is listed as deferred at the cap', () => {
      const one = critique(RS.emptyLedger('wf'), [NEW('MAJOR')]);
      const two = critique(one.ledger, [{ id: 'G1-F1', defer: 'a rare layout', location: 'a.md:3' }]);
      two.ledger.generations.at(-1).critique_entries = 2;
      const prior = CO.projectLedger(two.ledger, { entries: 2, round: 2, atCap: false });
      deepStrictEqual(prior.deferred.map((d) => [d.id, d.deferred_at_cap, d.deferred_round]), [['G1-F1', false, 2]]);
      // Round 3, at the cap: reported unresolved with no defer, then swept.
      const three = critique(two.ledger, [{ id: 'G1-F1', location: 'a.md:3' }], {}, true);
      three.ledger.generations.at(-1).critique_entries = 3;
      const projected = CO.projectLedger(three.ledger, { entries: 3, prior, round: 3, atCap: true });
      deepStrictEqual(projected.deferred.map((d) => [d.id, d.deferred_at_cap, d.deferred_round]), [['G1-F1', true, 3]]);
      // A carried deferral the cap did not touch keeps its provenance.
      const kept = critique(two.ledger, [], {}, true);
      kept.ledger.generations.at(-1).critique_entries = 3;
      deepStrictEqual(CO.projectLedger(kept.ledger, { entries: 3, prior, round: 3, atCap: true }).deferred.map((d) => [d.id, d.deferred_at_cap, d.deferred_round]), [['G1-F1', false, 2]]);
    });

    it('below the cap nothing is swept: an unasked MAJOR stays open and an ambiguous one is refused', () => {
      const one = critique(RS.emptyLedger('wf'), [NEW('MAJOR'), NEW('MAJOR')]);
      const two = critique(one.ledger, [{ id: 'G1-F1' }, { id: 'G1-F2', defer: 'x' }, { id: 'G1-F2' }]);
      deepStrictEqual([two.result.carry, two.result.at_cap, two.result.deferred_at_cap], [['G1-F1', 'G1-F2'], false, []]);
      deepStrictEqual(two.result.deferral_refused, [{ id: 'G1-F2', reason: 'ambiguous' }]);
    });

    it('C2-F2 — a generation opened again in the same critique run (a review dispatched again) keeps that critique\'s round; the next critique is one round on', () => {
      const one = critique(RS.emptyLedger('wf'), [NEW('MAJOR')], { critiqueEntries: 1 });
      strictEqual(one.ledger.generations.at(-1).round, 1);
      const again = critique(one.ledger, [{ id: 'G1-F1', location: 'a.md:3' }], { critiqueEntries: 1 });
      deepStrictEqual([again.ledger.generations.at(-1).round, RS.nextRound(again.ledger)], [1, 2]);
      const next = RS.openGeneration(again.ledger, { ...FIELDS, critiqueEntries: 2 }, NOW);
      strictEqual(next.ledger.generations.at(-1).round, 2);
      RS.validateLedger(again.ledger, 'wf');
    });

    it('C4-F1 — at the cap a full critique that leaves out a CRITICAL, a veto, a conflict or a recurred finding resolves none of them; a CRITICAL reported as a MAJOR stays CRITICAL', () => {
      const one = critique(RS.emptyLedger('wf'), [NEW('CRITICAL'), NEW('MAJOR', { veto: true }), NEW('MAJOR', { conflict: true }), NEW('MAJOR'), NEW('MAJOR')]);
      const refined = RS.recordRefine(one.ledger, { targets: ['G1-F4'], treeAfter: 't2' }, NOW).ledger;
      const two = critique(refined, [{ id: 'G1-F1', location: 'a.md:3' }, { id: 'G1-F2', location: 'a.md:3' }, { id: 'G1-F3', location: 'a.md:3' }, { id: 'G1-F4', verdict: 'unresolved', location: 'a.md:3' }, { id: 'G1-F5', location: 'a.md:3' }]);
      deepStrictEqual(RS.recurredFindings(two.ledger), ['G1-F4']);
      // The review dispatched again at the cap, in full mode, finds nothing.
      const empty = critique(two.ledger, [], {}, true);
      for (const id of ['G1-F1', 'G1-F2', 'G1-F3', 'G1-F4']) strictEqual(byId(empty.ledger, id).disposition, 'open', id);
      // An unprotected MAJOR left out is still resolved by the full critique.
      strictEqual(byId(empty.ledger, 'G1-F5').disposition, 'resolved');
      deepStrictEqual(empty.result.carry.sort(), ['G1-F1', 'G1-F2', 'G1-F3', 'G1-F4']);
      RS.validateLedger(empty.ledger, 'wf');
      empty.ledger.generations.at(-1).critique_entries = 3;
      const cap = CO.capFindings({ ledger: empty.ledger, entries: 3 });
      deepStrictEqual([cap.open_critical, cap.protected.sort()], [1, ['G1-F2', 'G1-F3', 'G1-F4']]);
      // Below the cap a full critique resolves what it does not report.
      strictEqual(byId(critique(two.ledger, []).ledger, 'G1-F1').disposition, 'resolved');
      // A CRITICAL reported as a MAJOR at the cap stays CRITICAL and is not swept.
      const lowered = critique(two.ledger, [{ id: 'G1-F1', severity: 'MAJOR', location: 'a.md:3' }], {}, true);
      deepStrictEqual([byId(lowered.ledger, 'G1-F1').severity, byId(lowered.ledger, 'G1-F1').disposition], ['CRITICAL', 'open']);
      strictEqual(byId(critique(two.ledger, [{ id: 'G1-F1', severity: 'MAJOR', location: 'a.md:3' }]).ledger, 'G1-F1').severity, 'MAJOR', 'below the cap the full critique may lower it');
    });

    it('a known limit drawn from a long finding is cut to one line of 2000 characters', () => {
      const limit = RS.capLimit({ id: 'G1-F1', location: '', text: 'y'.repeat(3000) });
      strictEqual(limit.length, 2000);
      strictEqual(/[\x00-\x1f\x7f]/.test(RS.capLimit({ id: 'G1-F1', location: 'a\u0001b', text: 'c\u007fd' })), false);
    });

    it('capFindings: a findings file counts its open findings and its flagged ones; a ledger not this critique\'s, or none, is unknown', () => {
      const parsed = CO.parseCritiqueFindings(JSON.stringify({ findings: [
        { id: 'C3-F1', severity: 'MAJOR', state: 'open', recurring: true },
        { id: 'C3-F2', severity: 'MAJOR', state: 'deferred', limit: 'x' },
        { id: 'C3-F3', severity: 'CRITICAL', state: 'open' },
        { id: 'C3-F4', severity: 'MINOR', state: 'open', veto: true },
      ] }));
      // A flagged finding is protected whatever its severity (the MINOR veto).
      deepStrictEqual(CO.capFindings({ findings: parsed }), { known: true, reason: 'findings', open_critical: 1, open_major: 1, critical: ['C3-F3'], protected: ['C3-F1', 'C3-F4'] });
      const one = critique(RS.emptyLedger('wf'), [NEW('MAJOR')]);
      strictEqual(CO.capFindings({ ledger: one.ledger, entries: 99 }).known, false);
      // A deferral whose limit the outcome cannot hold is unknown here, as the
      // locked write's projection records nothing for it.
      const long = critique(RS.emptyLedger('wf'), [NEW('MAJOR')], {}, true);
      long.ledger.generations.at(-1).critique_entries = 1;
      strictEqual(CO.capFindings({ ledger: long.ledger, entries: 1 }).known, true);
      byId(long.ledger, 'G1-F1').defer_reason = 'z'.repeat(2001);
      deepStrictEqual([CO.capFindings({ ledger: long.ledger, entries: 1 }).known, CO.projectLedger(long.ledger, { entries: 1, round: 3, atCap: true })], [false, null]);
      strictEqual(CO.capFindings({}).known, false);
    });
  });
}

// ---------------------------------------------------------------------------
// The decision (state.mjs)

for (const persona of personasFor('scripts/state.mjs')) {
  const STATE_PATH = personaInfo(persona).path('scripts/state.mjs');
  const CAPS = personaInfo(persona).capabilities;
  if (!CAPS.dispatch_target) continue;
  const S = await import(pathToFileURL(STATE_PATH).href);
  const cli = (args, extra = {}) => spawnSync('node', [STATE_PATH, ...args], {
    encoding: 'utf8',
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_'))), ...extra },
  });
  const fmOf = async (wf) => S.parseWorkflowFile(await readFile(wf, 'utf8')).frontmatter;
  const outcomeOf = async (wf) => JSON.parse((await fmOf(wf)).critique_outcome);
  const AUTO = { AGENTIC_AUTOPILOT: RUN };
  const REFINE = { kind: 'verb', verb: 'refine', confidence: 'HIGH' };
  const COMMIT = { kind: 'commit', confidence: 'HIGH' };
  const OPEN = (id, severity = 'MAJOR', extra = {}) => ({ id, severity, state: 'open', ...extra });
  const findings = (list) => Buffer.from(JSON.stringify({ findings: list }));
  const PHASE7_BIN = personaInfo(persona).path('scripts/phase7-commit.mjs');
  const CO_MOD = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/critique-outcome.mjs')).href);
  const CO_OF = () => CO_MOD;
  const P7 = personasFor('scripts/phase7-commit.mjs').includes(persona) ? await import(pathToFileURL(PHASE7_BIN).href) : null;

  async function workflow(t) {
    const dir = tmpDir(t, `${persona}-cap-defer-`);
    execFileSync('git', ['init', '-q', '-b', 'feat/x'], { cwd: dir, stdio: 'ignore' });
    const { filePath } = await S.createWorkflow({
      repoRoot: dir, verb: 'compose', host: 'claude', gitBaseline: { branch: 'feat/x', head: '0'.repeat(40), status_digest: '' }, originalRequest: 'cap-defer',
    });
    return { wf: filePath, dir };
  }
  const resume = (wf, env = AUTO) => S.appendPhase({ workflowPath: wf, host: 'claude', verb: 'critique', phaseLabel: 'Phase 0: Resume into critique', env });
  let seq = 0;
  const settled = async (wf) => {
    seq += 1;
    const id = `review-20261203T000000Z-${String(seq).padStart(6, '0')}`;
    await S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: id, env: {} });
    await S.commitEnsemble({ workflowPath: wf, run_id: id, phase: 'critique', ensemble_type: 'review', verdict: 'concerns', summary: 's', review: { outcome: 'concerns', tree: { head: TREE, index_tree: TREE, worktree_tree: TREE } }, env: {} });
    return id;
  };
  const finish = (wf, nextStep, extra = {}, env = AUTO) => S.finishVerb({ workflowPath: wf, host: 'claude', nextAction: 'n', nextStep, env, ...extra });
  // Two critique rounds counted (`earlier`, the findings each recorded: none
  // by default, so C1-F1 is a finding the third critique found), and the third
  // critique run begun and its review settled: the critique at the cap, before
  // its finish.
  async function atCap(wf, earlier = [[], []]) {
    for (const list of earlier) {
      await resume(wf);
      const run = await settled(wf);
      await finish(wf, REFINE, { critiqueFindingsBytes: findings(list), settledRunId: run });
    }
    await resume(wf);
    return settled(wf);
  }

  describe(`${persona}: ADR-0072 D2 — the cap decision on findings`, () => {
    it('refuses commit while a MAJOR is open, a CRITICAL is open, or a protected finding is open, writing nothing; the critique-cap gate proceeds', async (t) => {
      const { wf } = await workflow(t);
      const run = await atCap(wf);
      const before = await readFile(wf, 'utf8');
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([OPEN('C1-F1')]), settledRunId: run }), /1 MAJOR finding\(s\) are still open/);
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([OPEN('C3-F1', 'CRITICAL')]), settledRunId: run }), /1 CRITICAL/);
      for (const flag of ['recurring', 'conflict', 'veto']) {
        await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([OPEN('C1-F1', 'MAJOR', { [flag]: true })]), settledRunId: run }), /protected C1-F1/, flag);
        // A flagged MINOR alone, which no count stops: only the protected rule does.
        await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([OPEN('C1-F9', 'MINOR', { [flag]: true })]), settledRunId: run }), /protected C1-F9/, flag);
      }
      // done ends the loop as commit does.
      await rejects(finish(wf, { kind: 'done', confidence: 'HIGH' }, { critiqueFindingsBytes: findings([OPEN('C1-F1')]), settledRunId: run }), /still open/);
      strictEqual(await readFile(wf, 'utf8'), before, 'a refusal writes nothing');
      await finish(wf, { kind: 'owner-decision', confidence: 'MEDIUM' }, {
        critiqueFindingsBytes: findings([OPEN('C1-F1', 'MAJOR', { recurring: true })]), settledRunId: run, ownerGate: { gate: 'critique-cap', anchor: 'critique-cap' },
      });
      const fm = await fmOf(wf);
      deepStrictEqual([fm.awaiting_owner_gate, fm.critique_rounds], ['critique-cap', 3]);
    });

    it('a findings file that defers every open MAJOR at the cap proceeds to commit, each recorded as deferred at the cap with its severity', async (t) => {
      const { wf } = await workflow(t);
      const run = await atCap(wf);
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([{ id: 'C1-F1', severity: 'MAJOR', state: 'deferred', limit: 'a rare layout' }]), settledRunId: run });
      const doc = await outcomeOf(wf);
      deepStrictEqual([doc.status, doc.round, doc.open_critical, doc.open_major], ['recorded', 3, 0, 0]);
      deepStrictEqual(doc.deferred, [{ id: 'C1-F1', severity: 'MAJOR', limit: 'a rare layout', deferred_at_cap: true, deferred_round: 3 }]);
      deepStrictEqual([(await fmOf(wf)).next_step_kind, (await fmOf(wf)).critique_rounds], ['commit', 3]);
    });

    it('C4-F2 — a MAJOR an earlier critique run left open and the file lists open again recurred: never deferred, protected at the cap, unflagged; resolved, it proceeds', async (t) => {
      const { wf } = await workflow(t);
      const run = await atCap(wf, [[OPEN('C1-F1')], [OPEN('C1-F1')]]);
      // The second run's record marked it recurring; the third run, begun,
      // carries its `open` mark as `was-open`.
      deepStrictEqual((await outcomeOf(wf)).protected, [{ id: 'C1-F1', flags: ['recurring', 'was-open'] }]);
      const before = await readFile(wf, 'utf8');
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([{ id: 'C1-F1', severity: 'MAJOR', state: 'deferred', limit: 'x' }]), settledRunId: run }), /never a known limit/);
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([OPEN('C1-F1', 'MINOR')]), settledRunId: run }), /protected C1-F1/);
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run }), /C1-F1 is protected .*leaves it out/);
      strictEqual(await readFile(wf, 'utf8'), before, 'a refusal writes nothing');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([{ id: 'C1-F1', severity: 'MAJOR', state: 'resolved' }]), settledRunId: run });
      strictEqual((await fmOf(wf)).next_step_kind, 'commit');
    });

    it('C4-F2 — a MAJOR open in one critique run only is no recurring finding: deferred at the cap the run after, it proceeds; before the cap, deferring it is refused', async (t) => {
      const { wf } = await workflow(t);
      const run = await atCap(wf, [[], [OPEN('C2-F1')]]);
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([{ id: 'C2-F1', severity: 'MAJOR', state: 'deferred', limit: 'x' }]), settledRunId: run }), /recurred/);
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([{ id: 'C2-F1', severity: 'MAJOR', state: 'resolved' }, { id: 'C3-F1', severity: 'MAJOR', state: 'deferred', limit: 'x' }]), settledRunId: run });
      strictEqual((await fmOf(wf)).next_step_kind, 'commit');
      // The run that left it open marks it `open`, which the next run carries as
      // `was-open`; in the same run (a later attempt) it stays `open`.
      deepStrictEqual(CO_OF(persona).carryPriorMarks([{ id: 'C1-F1', flags: ['open', 'veto'] }], false), [{ id: 'C1-F1', flags: ['veto', 'was-open'] }]);
      deepStrictEqual(CO_OF(persona).carryPriorMarks([{ id: 'C1-F1', flags: ['open'] }], true), [{ id: 'C1-F1', flags: ['open'] }]);
    });

    it('C4-F4 — a document critique at the cap under an autopilot run defers its open MAJOR through critique-close; interactively, or below the cap, it stays open', async (t) => {
      const dir = tmpDir(t, `${persona}-cap-defer-doc-`);
      const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
      git('init', '-q', '-b', 'feat/d');
      git('config', 'user.name', 'cap-defer');
      git('config', 'user.email', 'cap-defer@example.invalid');
      git('config', 'commit.gpgsign', 'false');
      mkdirSync(join(dir, 'docs'), { recursive: true });
      writeFileSync(join(dir, 'docs', 'plan.md'), '# Plan\n\nDraft.\n');
      git('add', '.');
      git('commit', '-qm', 'chore: baseline', '--no-verify');
      writeFileSync(join(dir, 'docs', 'plan.md'), '# Plan\n\nA document deliverable.\n');
      const { filePath: wf } = await S.createWorkflow({
        repoRoot: dir, verb: 'compose', host: 'claude', gitBaseline: { branch: 'feat/d', head: git('rev-parse', 'HEAD'), status_digest: '' }, originalRequest: 'doc',
      });
      const close = async (env) => {
        const opened = await S.openCritiqueScope({ workflowPath: wf, repoRoot: dir, env, host: 'claude' });
        strictEqual(opened.recorded, true, JSON.stringify(opened));
        return S.closeCritiqueScope({ workflowPath: wf, repoRoot: dir, ledgerId: opened.ledger, generation: opened.generation, input: { findings: [{ id: 'NEW', severity: 'MAJOR', location: 'docs/plan.md:3', text: 'a gap' }] }, env, host: 'claude' });
      };
      // Round 1, below the cap: the MAJOR stays open.
      await resume(wf);
      let r = await close(AUTO);
      deepStrictEqual([r.at_cap, r.deferred_at_cap, r.carry], [false, [], ['G1-F1']]);
      // Two rounds counted; the third critique is at the cap.
      for (let i = 0; i < 2; i++) {
        const run = await settled(wf);
        await finish(wf, REFINE, { settledRunId: run });
        await resume(wf);
      }
      // Interactively nothing is deferred at the cap.
      r = await close({});
      deepStrictEqual([r.at_cap, r.deferred_at_cap], [false, []]);
      r = await close(AUTO);
      strictEqual(r.at_cap, true);
      ok(r.deferred_at_cap.length > 0 && r.deferred_at_cap.every((id) => r.deferred.includes(id)), JSON.stringify(r));
      deepStrictEqual(r.carry, []);
    });

    it('with no findings it can read, commit at the cap is refused', async (t) => {
      const { wf } = await workflow(t);
      const run = await atCap(wf);
      await rejects(finish(wf, COMMIT, { settledRunId: run }), /no findings it can read/);
    });

    it('critique-cap-check --findings-file decides the same before settle; without the flag only another round is judged', async (t) => {
      const { wf, dir } = await workflow(t);
      await atCap(wf);
      const file = join(dir, 'critique-findings.json');
      const commit = ['critique-cap-check', '--workflow-path', wf, '--host', 'claude', '--next-step-kind', 'commit', '--next-step-confidence', 'HIGH'];
      await writeFile(file, JSON.stringify({ findings: [OPEN('C1-F1')] }));
      let r = cli([...commit, '--findings-file', file], AUTO);
      strictEqual(r.status, 1, r.stdout);
      ok(/still open/.test(r.stderr), r.stderr);
      deepStrictEqual(JSON.parse(r.stdout).findings.open_major, 1);
      // A request whose on_pass is commit is judged as commit.
      const req = join(dir, 'req.json');
      await writeFile(req, JSON.stringify({ checks: [], on_pass: { kind: 'commit', confidence: 'HIGH' }, confidence: 'HIGH' }));
      strictEqual(cli(['critique-cap-check', '--workflow-path', wf, '--host', 'claude', '--request-file', req, '--findings-file', file], AUTO).status, 1);
      // An empty path reads the review ledger: none here, so unknown.
      r = cli([...commit, '--findings-file', ''], AUTO);
      ok(r.status === 1 && /no findings it can read/.test(r.stderr), r.stderr);
      await writeFile(file, JSON.stringify({ findings: [{ id: 'C1-F1', severity: 'MAJOR', state: 'deferred', limit: 'x' }] }));
      strictEqual(cli([...commit, '--findings-file', file], AUTO).status, 0);
      strictEqual(cli(commit, AUTO).status, 0, 'no --findings-file: an older finalize judges only another round');
      // Interactively nothing is enforced.
      await writeFile(file, JSON.stringify({ findings: [OPEN('C1-F1', 'CRITICAL')] }));
      strictEqual(cli([...commit, '--findings-file', file]).status, 0);
    });

    it('C1-F1 — with the settle target, the check before settle judges the outcome the last write records: a no-run attempt that reviewed nothing is refused, a local-only one proceeds', async (t) => {
      const { wf, dir } = await workflow(t);
      for (let i = 0; i < 2; i++) {
        await resume(wf);
        const run = await settled(wf);
        await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: run });
      }
      await resume(wf);
      const file = join(dir, 'critique-findings.json');
      await writeFile(file, JSON.stringify({ findings: [{ id: 'C1-F1', severity: 'MAJOR', state: 'deferred', limit: 'x' }] }));
      const check = (reason) => cli(['critique-cap-check', '--workflow-path', wf, '--host', 'claude', '--next-step-kind', 'commit', '--next-step-confidence', 'HIGH',
        '--findings-file', file, '--settled-run-id', '', '--settled-attempt-key', dir, '--settled-attempt-type', 'review', '--no-run-reason', reason], AUTO);
      // The finalize's critique-outcome-check registers the attempt first (C2-F2),
      // and the check before settle binds only the attempt registered (C1-F1).
      await S.critiqueOutcomeCheck({ workflowPath: wf, host: 'claude', findingsBytes: await readFile(file), settledRunId: '', attemptKey: dir, attemptType: 'review', env: AUTO });
      for (const reason of ['peer-unavailable', 'privacy-gate']) {
        const r = check(reason);
        strictEqual(r.status, 1, `${reason}: ${r.stdout}`);
        deepStrictEqual([JSON.parse(r.stdout).findings.known, JSON.parse(r.stdout).findings.reason], [false, 'outcome-unreviewed'], reason);
      }
      // A reason left empty is recorded unspecified, which vouches for nothing.
      strictEqual(check('').status, 1);
      const r = check('local-only');
      strictEqual(r.status, 0, r.stderr);
      // The projection runs only where the decision reads it: a file it would
      // refuse (a CRITICAL deferred) is not judged interactively here, which is
      // critique-outcome-check's to refuse after it registered the attempt.
      await writeFile(file, JSON.stringify({ findings: [{ id: 'C9-F1', severity: 'CRITICAL', state: 'deferred', limit: 'x' }] }));
      strictEqual(cli(['critique-cap-check', '--workflow-path', wf, '--host', 'claude', '--next-step-kind', 'commit', '--next-step-confidence', 'HIGH',
        '--findings-file', file, '--settled-run-id', '', '--settled-attempt-key', dir, '--settled-attempt-type', 'review', '--no-run-reason', 'local-only']).status, 0);
      await writeFile(file, JSON.stringify({ findings: [{ id: 'C1-F1', severity: 'MAJOR', state: 'deferred', limit: 'x' }] }));
      // Without the settle target (an older finalize), the file alone decides.
      strictEqual(cli(['critique-cap-check', '--workflow-path', wf, '--host', 'claude', '--next-step-kind', 'commit', '--next-step-confidence', 'HIGH', '--findings-file', file], AUTO).status, 0);
    });

    it('C1-F3 — at the cap, a critique whose peer run failed cannot end the loop on commit: its outcome is not recorded', async (t) => {
      const { wf } = await workflow(t);
      for (let i = 0; i < 2; i++) {
        await resume(wf);
        const run = await settled(wf);
        await finish(wf, REFINE, { critiqueFindingsBytes: findings([OPEN('C1-F1')]), settledRunId: run });
      }
      await resume(wf);
      seq += 1;
      const id = `review-20261203T000000Z-${String(seq).padStart(6, '0')}`;
      await S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: id, env: {} });
      await S.commitEnsemble({ workflowPath: wf, run_id: id, phase: 'critique', ensemble_type: 'review', verdict: 'failed', summary: 's', review: { outcome: 'failed', tree: null }, env: {} });
      const before = await readFile(wf, 'utf8');
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([{ id: 'C1-F1', severity: 'MAJOR', state: 'deferred', limit: 'x' }]), settledRunId: id }), /vouches for nothing \(outcome-peer-failed/);
      strictEqual(await readFile(wf, 'utf8'), before, 'a refusal writes nothing');
      strictEqual((await fmOf(wf)).critique_rounds, 2);
    });

    it('below the cap an open MAJOR does not stop commit (the pre-cap rule is unchanged)', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      // Below the cap the check projects nothing: a first-round deferral, which
      // critique-outcome-check refuses after registering a retry, passes here.
      const file = join(dir, 'critique-findings.json');
      await writeFile(file, JSON.stringify({ findings: [{ id: 'C1-F1', severity: 'MAJOR', state: 'deferred', limit: 'x' }] }));
      const below = cli(['critique-cap-check', '--workflow-path', wf, '--host', 'claude', '--next-step-kind', 'commit', '--next-step-confidence', 'HIGH',
        '--findings-file', file, '--settled-run-id', '', '--settled-attempt-key', dir, '--settled-attempt-type', 'review', '--no-run-reason', 'local-only'], AUTO);
      strictEqual(below.status, 0, below.stderr);
      const run = await settled(wf);
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([OPEN('C1-F1')]), settledRunId: run });
      strictEqual((await fmOf(wf)).next_step_kind, 'commit');
    });

    const DEFERRED = { id: 'C1-F1', severity: 'MAJOR', state: 'deferred', limit: 'a rare layout' };
    const COMMIT_ARGS = (wf) => ['critique-cap-check', '--workflow-path', wf, '--host', 'claude', '--next-step-kind', 'commit', '--next-step-confidence', 'HIGH'];
    // Two critique rounds counted with nothing found, and the third critique
    // run begun: C1-F1 is a finding the critique at the cap found.
    async function twoRounds(wf) {
      for (let i = 0; i < 2; i++) {
        await resume(wf);
        const run = await settled(wf);
        await finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: run });
      }
      await resume(wf);
    }

    it('C1-F1 — the check before settle judges a launched run by its ledger, as settle records it: a failed run, an empty answer or a degraded synthesis is refused there; a completed review proceeds', async (t) => {
      const { wf, dir } = await workflow(t);
      await twoRounds(wf);
      seq += 1;
      const id = `review-20261203T000000Z-${String(seq).padStart(6, '0')}`;
      await S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: id, env: {} });
      const file = join(dir, 'critique-findings.json');
      await writeFile(file, JSON.stringify({ findings: [DEFERRED] }));
      // The run's ledger, in the workflow's own home.
      const ledger = join(dirname(dirname(wf)), 'peer-runs', id);
      mkdirSync(ledger, { recursive: true });
      const handle = (status, extra = {}) => writeFile(join(ledger, 'handle.json'), JSON.stringify({ run_id: id, status, output_format: 'json', ...extra }));
      const answer = (stdout) => writeFile(join(ledger, 'envelope.json'), JSON.stringify({ stdout }));
      const check = (verdict) => cli([...COMMIT_ARGS(wf), '--findings-file', file, '--settled-run-id', id, '--settled-verdict', verdict], AUTO);
      await handle('failed', { error_kind: 'peer_timeout' });
      let r = check('concerns');
      strictEqual(r.status, 1, r.stdout);
      strictEqual(JSON.parse(r.stdout).findings.reason, 'outcome-peer-failed');
      ok(/vouches for nothing/.test(r.stderr) && /settle --run-id/.test(r.stderr), r.stderr);
      await handle('completed');
      await answer('   ');
      strictEqual(check('concerns').status, 1, 'an empty answer is settled degraded');
      await answer('the review');
      strictEqual(check('degraded').status, 1, 'a degraded synthesis vouches for nothing');
      r = check('concerns');
      strictEqual(r.status, 0, r.stderr);
      // A run not ended, or a handle not this run's, is not known yet: refused,
      // and so is a run with no ledger, which settle records failed.
      await handle('running');
      r = check('concerns');
      ok(r.status === 1 && /run-not-ended/.test(r.stderr) && /collect the run first/.test(r.stderr), r.stderr);
      await writeFile(join(ledger, 'handle.json'), '{ not json');
      ok(/run-unreadable/.test(check('concerns').stderr));
      await rm(ledger, { recursive: true });
      strictEqual(JSON.parse(check('concerns').stdout).findings.reason, 'outcome-peer-failed', 'no ledger');
      mkdirSync(ledger, { recursive: true });
      await handle('failed', { error_kind: 'peer_timeout' });
      // The outcome check judges the run as settle records it too: a findings
      // file that leaves out a protected finding is not refused for a failed
      // run, whose outcome records no findings (the owner-gate rerun).
      const veto = Buffer.from(JSON.stringify({ findings: [] }));
      const ck = await S.critiqueOutcomeCheck({ workflowPath: wf, host: 'claude', findingsBytes: veto, settledRunId: id, settledVerdict: 'concerns', env: AUTO });
      strictEqual(ck.status, 'peer-failed');
      // The last write agrees once settle recorded the failure.
      await S.commitEnsemble({ workflowPath: wf, run_id: id, phase: 'critique', ensemble_type: 'review', verdict: 'failed', summary: 's', review: { outcome: 'failed', tree: null }, env: {} });
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([DEFERRED]), settledRunId: id }), /outcome-peer-failed/);
    });

    // The id settle gives a no-run attempt, and a no-run finalize's preflight
    // (it registers the attempt) and settle.
    const idOf = (wf, key) => `review-norun-${createHash('sha256').update([realpathSync(wf), 'critique', 'review', realpathSync(key)].join('\0')).digest('hex').slice(0, 16)}`;
    const keyIn = (dir, name) => { const k = join(dir, name); mkdirSync(k); return k; };
    const preflight = (wf, key) => S.critiqueOutcomeCheck({ workflowPath: wf, host: 'claude', findingsBytes: findings([DEFERRED]), settledRunId: '', attemptKey: key, attemptType: 'review', noRunReason: 'local-only', env: AUTO });
    const settleNoRun = async (wf, key) => {
      const r = await S.recordReviewAttempt({ workflowPath: wf, env: {}, attempt: { id: idOf(wf, key), phase: 'critique', type: 'review', state: 'closed', outcome: 'skipped', reason: 'local-only', tree: null, tree_reason: 'no-launch' } });
      strictEqual(r.changed, true, r.diagnostic);
      return idOf(wf, key);
    };

    it('C1-F1 — a replay of an older local-only finalize after a newer no-run attempt registered is refused before settle, as under the lock', async (t) => {
      const { wf, dir } = await workflow(t);
      await twoRounds(wf);
      const file = join(dir, 'critique-findings.json');
      await writeFile(file, JSON.stringify({ findings: [DEFERRED] }));
      const keyA = keyIn(dir, 'textA');
      const keyB = keyIn(dir, 'textB');
      await preflight(wf, keyA);
      const a = await settleNoRun(wf, keyA);
      await preflight(wf, keyB);
      const check = (key) => cli([...COMMIT_ARGS(wf), '--findings-file', file, '--settled-run-id', '', '--settled-attempt-key', key, '--settled-attempt-type', 'review', '--no-run-reason', 'local-only'], AUTO);
      const r = check(keyA);
      strictEqual(r.status, 1, r.stdout);
      strictEqual(JSON.parse(r.stdout).findings.reason, 'outcome-unrecorded');
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([DEFERRED]), settledRunId: '', settledAttemptId: a }), /outcome-unrecorded/);
      // The attempt registered last proceeds.
      strictEqual(check(keyB).status, 0, check(keyB).stderr);
    });

    it('C2-F1 — a finding a findings file flagged stays protected in later rounds: restated plain and deferred, or left out, it is refused; still open, it is protected unflagged', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      let run = await settled(wf);
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([OPEN('C1-F1', 'MAJOR', { veto: true }), OPEN('C1-F2')]), settledRunId: run });
      // Each open MAJOR is marked `open` too (C4-F2), which protects nothing alone.
      deepStrictEqual((await outcomeOf(wf)).protected, [{ id: 'C1-F1', flags: ['open', 'veto'] }, { id: 'C1-F2', flags: ['open'] }]);
      deepStrictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).prior_protected, ['C1-F1', 'C1-F2']);
      await resume(wf);
      run = await settled(wf);
      await rejects(finish(wf, REFINE, { critiqueFindingsBytes: findings([OPEN('C1-F2')]), settledRunId: run }), /C1-F1 is protected \(veto, was-open\).*leaves it out/);
      await rejects(finish(wf, REFINE, { critiqueFindingsBytes: findings([{ ...DEFERRED }, OPEN('C1-F2')]), settledRunId: run }), /never a known limit/);
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([OPEN('C1-F1', 'MAJOR', { recurring: true }), { id: 'C1-F2', severity: 'MAJOR', state: 'resolved' }]), settledRunId: run });
      // C1-F2, resolved, leaves the list.
      deepStrictEqual((await outcomeOf(wf)).protected, [{ id: 'C1-F1', flags: ['open', 'recurring', 'veto', 'was-open'] }]);
      await resume(wf);
      run = await settled(wf);
      // At the cap, open and unflagged, even as a MINOR: protected.
      const rest = { id: 'C3-F2', severity: 'MAJOR', state: 'deferred', limit: 'a hand-made file' };
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([OPEN('C1-F1', 'MINOR'), rest]), settledRunId: run }), /protected C1-F1/);
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([{ id: 'C1-F1', severity: 'MAJOR', state: 'resolved' }, rest]), settledRunId: run });
      const doc = await outcomeOf(wf);
      deepStrictEqual([doc.status, doc.protected, doc.deferred.map((d) => d.id)], ['recorded', [{ id: 'C1-F1', flags: ['recurring', 'veto'] }], ['C3-F2']]);
    });

    it('C3-F1 — a CRITICAL a findings file listed open must be accounted for by every later file: left out it is refused, even at the cap; resolved it proceeds', async (t) => {
      const { wf } = await workflow(t);
      await resume(wf);
      let run = await settled(wf);
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([OPEN('C1-F1', 'CRITICAL')]), settledRunId: run });
      deepStrictEqual((await outcomeOf(wf)).protected, [{ id: 'C1-F1', flags: ['critical', 'open'] }]);
      await resume(wf);
      run = await settled(wf);
      await finish(wf, REFINE, { critiqueFindingsBytes: findings([OPEN('C1-F1', 'CRITICAL')]), settledRunId: run });
      await resume(wf);
      run = await settled(wf);
      // Round 3, at the cap: a fresh critique that did not find it again.
      const before = await readFile(wf, 'utf8');
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([]), settledRunId: run }), /C1-F1 is protected \(critical, recurring, was-open\).*leaves it out/);
      // Downgraded and deferred, it is no known limit either.
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([{ ...DEFERRED }]), settledRunId: run }), /never a known limit/);
      strictEqual(await readFile(wf, 'utf8'), before, 'a refusal writes nothing');
      await finish(wf, COMMIT, { critiqueFindingsBytes: findings([{ id: 'C1-F1', severity: 'CRITICAL', state: 'resolved' }]), settledRunId: run });
      deepStrictEqual([(await outcomeOf(wf)).status, (await fmOf(wf)).next_step_kind], ['recorded', 'commit']);
    });

    it('C2-F1 — a round that reviewed nothing (privacy-gate) still records the veto its findings file submits: a later file that leaves it out is refused', async (t) => {
      const { wf, dir } = await workflow(t);
      await resume(wf);
      const key = keyIn(dir, 'text1');
      const vetoed = findings([OPEN('C1-F1', 'MINOR', { veto: true })]);
      await S.critiqueOutcomeCheck({ workflowPath: wf, host: 'claude', findingsBytes: vetoed, settledRunId: '', attemptKey: key, attemptType: 'review', noRunReason: 'privacy-gate', env: AUTO });
      const r = await S.recordReviewAttempt({ workflowPath: wf, env: {}, attempt: { id: idOf(wf, key), phase: 'critique', type: 'review', state: 'closed', outcome: 'skipped', reason: 'privacy-gate', tree: null, tree_reason: 'no-launch' } });
      strictEqual(r.changed, true, r.diagnostic);
      await finish(wf, REFINE, { critiqueFindingsBytes: vetoed, settledRunId: '', settledAttemptId: idOf(wf, key) });
      const doc = await outcomeOf(wf);
      deepStrictEqual([doc.status, doc.protected], ['unreviewed', [{ id: 'C1-F1', flags: ['veto'] }]]);
      deepStrictEqual((await S.readCritiqueOutcome({ workflowPath: wf })).prior_protected, ['C1-F1']);
      await resume(wf);
      const run = await settled(wf);
      await rejects(finish(wf, REFINE, { critiqueFindingsBytes: findings([]), settledRunId: run }), /C1-F1 is protected \(veto\).*leaves it out/);
    });

    it('C2-F1 — at the cap, a veto submitted with a failed peer run is kept by the check before settle: the review dispatched again cannot leave it out', async (t) => {
      const { wf } = await workflow(t);
      await twoRounds(wf);
      seq += 1;
      const failed = `review-20261203T000000Z-${String(seq).padStart(6, '0')}`;
      await S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: failed, env: {} });
      const vetoed = findings([OPEN('C3-F1', 'MINOR', { veto: true }), { ...DEFERRED }]);
      // The finalize's outcome check runs, then the cap check refuses it: no
      // finish-verb ever stores the outcome.
      await S.critiqueOutcomeCheck({ workflowPath: wf, host: 'claude', findingsBytes: vetoed, settledRunId: failed, settledVerdict: 'concerns', env: AUTO });
      deepStrictEqual((await outcomeOf(wf)).protected, [{ id: 'C3-F1', flags: ['veto'] }]);
      await S.commitEnsemble({ workflowPath: wf, run_id: failed, phase: 'critique', ensemble_type: 'review', verdict: 'failed', summary: 's', review: { outcome: 'failed', tree: null }, env: {} });
      const retry = await settled(wf);
      await rejects(finish(wf, COMMIT, { critiqueFindingsBytes: findings([{ ...DEFERRED }]), settledRunId: retry }), /C3-F1 is protected \(veto\).*leaves it out/);
      // Interactively nothing is kept.
      const { wf: other } = await workflow(t);
      await resume(other, {});
      await S.critiqueOutcomeCheck({ workflowPath: other, host: 'claude', findingsBytes: vetoed, settledRunId: failed, env: {} });
      strictEqual((await fmOf(other)).critique_outcome, undefined);
    });

    if (CAPS.legacy_homes) {
      it('C1-F1 — the check before settle reads a run ledger in the legacy home, where settle finds it', async (t) => {
        const { wf, dir } = await workflow(t);
        await twoRounds(wf);
        seq += 1;
        const id = `review-20261203T000000Z-${String(seq).padStart(6, '0')}`;
        await S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: id, env: {} });
        const file = join(dir, 'critique-findings.json');
        await writeFile(file, JSON.stringify({ findings: [DEFERRED] }));
        const ledger = join(dir, '.claude', `agentic-${persona}`, 'peer-runs', id);
        mkdirSync(ledger, { recursive: true });
        await writeFile(join(ledger, 'handle.json'), JSON.stringify({ run_id: id, status: 'completed', output_format: 'json' }));
        await writeFile(join(ledger, 'envelope.json'), JSON.stringify({ stdout: 'the review' }));
        const r = cli([...COMMIT_ARGS(wf), '--findings-file', file, '--settled-run-id', id, '--settled-verdict', 'concerns'], AUTO);
        strictEqual(r.status, 0, `${r.stderr}\n${r.stdout}`);
        // The same run id in both homes is one settle refuses: not known here.
        const canonical = join(dirname(dirname(wf)), 'peer-runs', id);
        mkdirSync(canonical, { recursive: true });
        await writeFile(join(canonical, 'handle.json'), JSON.stringify({ run_id: id, status: 'completed', output_format: 'json' }));
        ok(/run-unreadable/.test(cli([...COMMIT_ARGS(wf), '--findings-file', file, '--settled-run-id', id, '--settled-verdict', 'concerns'], AUTO).stderr));
      });
    }

    if (P7 !== null) {
      it('C2-F3 — executeMode lists each finding deferred at the cap in every commit of a split, from the durable record; a retry registered since lists none (C1-F2)', async (t) => {
        const dir = tmpDir(t, `${persona}-cap-defer-p7-`);
        const texts = tmpDir(t, `${persona}-cap-defer-p7-texts-`);
        const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
        git('init', '-q', '-b', 'feat/s');
        git('config', 'user.name', 'cap-defer');
        git('config', 'user.email', 'cap-defer@example.invalid');
        git('config', 'commit.gpgsign', 'false');
        writeFileSync(join(dir, 'release-please-config.json'), readFileSync(join(REPO_ROOT, 'release-please-config.json'), 'utf8'));
        writeFileSync(join(dir, '.gitignore'), '.agentic-plugins/state/\n');
        for (const d of ['plugins/engineer', 'plugins/runtime']) mkdirSync(join(dir, d), { recursive: true });
        writeFileSync(join(dir, 'plugins', 'engineer', 'a.mjs'), 'export const a = 0;\n');
        writeFileSync(join(dir, 'plugins', 'runtime', 'b.mjs'), 'export const b = 0;\n');
        git('add', '.');
        git('commit', '-qm', 'chore: baseline', '--no-verify');
        const { filePath: wf } = await S.createWorkflow({
          repoRoot: dir, verb: 'compose', host: 'claude', gitBaseline: { branch: 'feat/s', head: git('rev-parse', 'HEAD'), status_digest: '' }, originalRequest: 'the topic',
        });
        for (const p of ['plugins/engineer/a.mjs', 'plugins/runtime/b.mjs']) cli(['record-composed-file', '--workflow-path', wf, '--path', p, '--op', 'edit']);
        writeFileSync(join(dir, 'plugins', 'engineer', 'a.mjs'), 'export const a = 1;\n');
        writeFileSync(join(dir, 'plugins', 'runtime', 'b.mjs'), 'export const b = 1;\n');
        await twoRounds(wf);
        const run = await settled(wf);
        await finish(wf, COMMIT, { critiqueFindingsBytes: findings([DEFERRED]), settledRunId: run });
        const read = await S.readCritiqueOutcome({ workflowPath: wf });
        deepStrictEqual(P7.deferredAtCapLimits(read), [{ id: 'C1-F1', severity: 'MAJOR', limit: 'a rare layout' }]);
        const text = (name, content) => { const f = join(texts, name); writeFileSync(f, content); return f; };
        const r = spawnSync('node', [PHASE7_BIN, '--mode', 'execute', '--workflow-path', wf, '--repo-root', dir, '--host', 'claude', '--confirm-non-interactive',
          '--subject-pkg-file', `plugins/engineer=${text('s1', 'fix(engineer): set a to 1\n')}`,
          '--subject-pkg-file', `plugins/runtime=${text('s2', 'fix(runtime): set b to 1\n')}`,
          '--body-pkg-file', `plugins/engineer=${text('b1', 'Why a changes.\n')}`], {
          cwd: dir, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_'))), AGENTIC_ORCHESTRATOR_ROOT: join(REPO_ROOT, 'plugins/orchestrator') },
        });
        strictEqual(r.status, 0, r.stderr);
        const line = `${P7.DEFERRED_LIMITS_HEADING}\n- C1-F1 (MAJOR): a rare layout`;
        // The worker's body and the composed one each carry it once.
        for (const rev of ['HEAD~1', 'HEAD']) {
          const message = git('log', '-1', '--format=%B', rev);
          ok(message.includes(line), `${rev}: ${message}`);
          strictEqual(message.split(P7.DEFERRED_LIMITS_HEADING).length, 2, rev);
        }
        // A retry registered since supersedes the record: nothing is listed.
        await S.recordPendingEnsemble({ workflowPath: wf, phase: 'critique', ensemble_type: 'review', run_id: 'review-20261203T000000Z-999999', env: {} });
        strictEqual(P7.deferredAtCapLimits(await S.readCritiqueOutcome({ workflowPath: wf })), null);
      });
    }
  });
}

// ---------------------------------------------------------------------------
// The commit body (phase7-commit.mjs)

const LAND = await import(pathToFileURL(join(REPO_ROOT, 'plugins/orchestrator/scripts/lib/land-prepare-plan.mjs')).href);

for (const persona of personasFor('scripts/phase7-commit.mjs')) {
  const P7 = await import(pathToFileURL(personaInfo(persona).path('scripts/phase7-commit.mjs')).href);
  const LIMITS = [{ id: 'C1-F1', severity: 'MAJOR', limit: 'a rare layout' }, { id: 'G2-F3', severity: 'MAJOR', limit: 'a hand-made file' }];
  const outcome = (deferred) => JSON.stringify({
    v: 1, run: 3, attempt: null, round: 3, limit: 3, status: 'recorded', source: 'findings', review_attempt: 'review-1', settled_run_id: 'review-1',
    findings_digest: 'f'.repeat(64), open_critical: 0, open_major: 0, deferred, tree: null, since: { after: null, truncated: 0, orphans: [], gaps: [] }, recorded_at: NOW,
  });

  describe(`${persona}: ADR-0072 D2 — the commit body lists the findings deferred at the cap`, () => {
    it('reads them from the durable record the reader takes as current, at-cap ones only; none for any other', () => {
      const doc = JSON.parse(outcome([
        { id: 'C1-F1', severity: 'MAJOR', limit: 'a rare layout', deferred_at_cap: true, deferred_round: 3 },
        { id: 'C2-F1', severity: 'MAJOR', limit: 'before the cap', deferred_at_cap: false, deferred_round: 2 },
      ]));
      // The reply of state.mjs readCritiqueOutcome.
      const read = (over = {}) => ({ state: 'ok', current: true, reason: 'current', outcome: doc, ...over });
      deepStrictEqual(P7.deferredAtCapLimits(read()), [LIMITS[0]]);
      strictEqual(P7.deferredAtCapLimits(null), null);
      strictEqual(P7.deferredAtCapLimits(read({ state: 'absent', current: false, outcome: null })), null);
      strictEqual(P7.deferredAtCapLimits(read({ state: 'unreadable', current: false, outcome: null })), null);
      // C1-F2 — a recorded record a retry superseded is not the latest
      // critique's: the reader's current-record rule, so nothing is listed.
      strictEqual(P7.deferredAtCapLimits(read({ current: false, reason: 'superseded' })), null);
      // A record of another status carries an earlier list forward.
      for (const status of ['peer-failed', 'unreviewed', 'unrecorded']) {
        strictEqual(P7.deferredAtCapLimits(read({ current: false, reason: status, outcome: { ...doc, status, source: null, findings_digest: null, open_critical: null, open_major: null } })), null, status);
      }
    });

    it('the composed body and a worker\'s body each carry the section once, before the trailer, as the landing pull request writes it', () => {
      const lines = LAND.deferredLimitsLines(LIMITS).join('\n');
      strictEqual(P7.DEFERRED_LIMITS_HEADING, LAND.DEFERRED_LIMITS_HEADING);
      const composed = P7.composeBody({ originalRequest: 'topic', diffStat: '', ensembleSummary: '', workflowId: 'wf-1', deferredLimits: LIMITS });
      ok(composed.endsWith(`${lines}\n\nWorkflow-ID: wf-1`), composed);
      // A worker's body that already wrote the section (an earlier list) gets
      // the current one, once.
      const worker = `What the change does.\n\n${LAND.deferredLimitsLines([LIMITS[1]]).join('\n')}\n\nA closing note.`;
      const body = P7.composeBody({ originalRequest: 'topic', workflowId: 'wf-1', intendedBody: worker, deferredLimits: LIMITS });
      strictEqual(body, `What the change does.\n\nA closing note.\n\n${lines}\n\nWorkflow-ID: wf-1`);
      strictEqual(body.split(P7.DEFERRED_LIMITS_HEADING).length, 2);
      strictEqual(P7.withDeferredLimitsSection(P7.withDeferredLimitsSection(worker, LIMITS), LIMITS), P7.withDeferredLimitsSection(worker, LIMITS));
      // The landing body taken from this commit body keeps one section.
      const pr = LAND.withDeferredLimits(body.replace(/\n\nWorkflow-ID: wf-1$/, ''), LIMITS);
      strictEqual(pr.split(LAND.DEFERRED_LIMITS_HEADING).length, 2);
      // No section without limits, and nothing a body check refuses.
      strictEqual(P7.composeBody({ originalRequest: 'topic', workflowId: 'wf-1', intendedBody: 'Body.', deferredLimits: [] }), 'Body.\n\nWorkflow-ID: wf-1');
      deepStrictEqual(P7.checkBodyText({ body: P7.withDeferredLimitsSection('Body.', LIMITS) }), []);
    });
  });
}
