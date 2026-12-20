// ADR-0073 Decision 5 item 1 and ADR-0063 *Deferral in the ledger*
// (amendments of 2026-12-13) — the refine-cap resolution as the ledger's
// third deferral writer, and its reader (K-4). In every persona, the units
// reach:
//
//   - the ledger's shape (lib/review-scope.mjs validateLedger, activeLimit):
//     a finding's refine-cap provenance and the ledger's limit decisions are
//     checked when present; a ledger without them reads; the fields an older
//     reader leaves after its reopen, resolution or re-deferral are never an
//     active limit
//   - the decision (proposeLimitDecision, applyLimitDecision): bound to the
//     last closed critique, classified in a fixed order, refused whole on a
//     protected, resolved or unknown finding, applied only while the review
//     it was made on stands, withdrawn otherwise
//   - the reader (closeGeneration): a restated limit stays deferred, a
//     `reopen` naming its id or a CRITICAL, veto or conflict report opens it,
//     a resolution resolves it, an omission keeps it, a target included
//   - the writers under the workflow's lock (state.mjs review-limits-propose,
//     review-limits-defer, known-limits-reconcile) and the replay of an
//     interrupted removal, then the whole sequence through real functions

for (const name of Object.keys(process.env)) if (name.startsWith('AGENTIC_')) delete process.env[name];

import { describe, it } from 'node:test';
import { deepStrictEqual, ok, rejects, strictEqual, throws } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { personaInfo, personasFor } from './_personas.mjs';
import { fileTmpDirs } from '../_tmp.mjs';

const NOW = '2026-12-13T00:00:00Z';
const LATER = '2026-12-13T01:00:00Z';
const RUN = 'rr-20261213T000000Z-abcdef';
const sha = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
// A refine-run record whose last run, RUN, settled one pass per attempt id in
// `attempts` (pass n's evidence the n-th id; a third pass the final one).
// With no attempt, the run settled none because two of its batches were
// rejected entirely (`rejected`, 2 by default then): the only run with no pass
// whose evidence is the critique that fed it (ADR-0073 Decision 3, exit (b)).
const rolledBack = (run, n, at) => ({
  id: `${run}.p${n}`, state: 'rolled-back', opened_at: at, final: false, recritique_only: false,
  batch: {
    id: `${run}.p${n}.b`, state: 'rolled-back', begun_at: at, baseline: { kind: 'agent-copy' }, rows: [],
    decision: { at, requested: [], rejected: [], abandoned: true, all: true },
    rollback: { at, reverted: [], kept_unreviewed: [], manifest_removed: [], withdrawn_targets: [] },
  },
});
const runsDoc = (attempts, { run = RUN, before = [], started = NOW, rejected = attempts.length === 0 ? 2 : 0 } = {}) => ({
  v: 1,
  runs: [...before, {
    id: run, state: 'open', started_at: started, rejected_batches: rejected, final_grant: attempts.length > 2 ? 'spent' : 'none',
    passes: [
      ...Array.from({ length: rejected }, (_, i) => rolledBack(run, i + 1, started)),
      ...attempts.map((a, i) => ({
        id: `${run}.p${rejected + i + 1}`, state: 'settled', opened_at: NOW, final: i >= 2, recritique_only: false,
        number: i + 1, settled_at: NOW, attempt: { id: a, outcome: 'passed' },
      })),
    ],
  }],
});
// The critique attempts that closed with a completed synthesis, as the state
// CLI lists them: the one that fed RUN began before it started.
const EARLIER = '2026-12-12T23:00:00Z';
const CRITIQUES = [{ id: 'critique-attempt-1', began: EARLIER, completed: EARLIER }];
const endedRun = (id) => ({ id, state: 'incomplete', started_at: NOW, ended_at: NOW, rejected_batches: 0, final_grant: 'none', passes: [] });

// ---------------------------------------------------------------------------
// The ledger, the decision and the reader (pure)

for (const persona of personasFor('scripts/lib/review-scope.mjs')) {
  const RS = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/review-scope.mjs')).href);
  const RR = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/refine-runs.mjs')).href);
  const CO = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/critique-outcome.mjs')).href);
  // The record decoded as the state CLI decodes it: a fixture it would refuse
  // fails here.
  const runsOf = (doc) => {
    const d = RR.decodeRefineRuns(JSON.stringify(doc));
    strictEqual(d.state, 'ok', d.diagnostic);
    return d;
  };
  const FIELDS = { mode: 'full', reason: 'full', tree: 't', head: 'h', base: 'b', artifact: ['a.md'], document: true, targets: [] };
  const critique = (ledger, findings, fields = {}, atCap = false, at = NOW) => {
    const opened = RS.openGeneration(ledger, { ...FIELDS, ...fields }, at);
    return RS.closeGeneration(opened.ledger, opened.generation, { findings }, at, { atCap });
  };
  const NEW = (severity, extra = {}) => ({ id: 'NEW', severity, location: 'a.md:3', text: `a ${severity} finding`, ...extra });
  const byId = (ledger, id) => ledger.findings.find((f) => f.id === id);
  const item = (finding, extra = {}) => ({ finding, path: 'a.md', severity: 'MAJOR', statement: `Limit for ${finding}.`, ...extra });
  const proposal = (ledger, items, extra = {}) => ({
    generation: ledger.generations.filter((g) => g.state === 'closed').at(-1).id,
    run: RUN, exit: 'b', evidenceAttempt: 'rv-1', pass: 2, items, entries: 0,
    runs: runsOf(runsDoc(extra.pass === null ? [] : ['rv-0', 'rv-1'])), critiques: CRITIQUES, ...extra,
  });
  // A ledger whose one critique closed with the given findings.
  const closedWith = (findings) => critique(RS.emptyLedger('wf', 'a'.repeat(16)), findings).ledger;
  // Propose and apply in one: the limit K-<n> for each deferred item.
  let seq = 0;
  const defer = (ledger, items, extra = {}) => {
    seq += 1;
    const prop = proposal(ledger, items, extra);
    const p = RS.proposeLimitDecision(ledger, prop, NOW, seq.toString(16).padStart(6, '0'));
    const assigned = p.decision.items.map((it, i) => ({ key: it.key, id: `K-${i + 1}` }));
    return { proposed: p, assigned, ...RS.applyLimitDecision(p.ledger, p.decision.id, { assigned, klOp: 'kl-20261213T000000Z-aaaaaa', entries: 0, runs: prop.runs, critiques: prop.critiques }, NOW) };
  };

  describe(`${persona}: the refine-cap provenance and the limit decisions in the ledger (shape)`, () => {
    it('a ledger without the new fields reads; malformed provenance or a malformed decision is refused', () => {
      const ledger = closedWith([NEW('MAJOR')]);
      RS.validateLedger(structuredClone(ledger), 'wf');
      const { ledger: deferred } = defer(ledger, [item('G1-F1')]);
      RS.validateLedger(structuredClone(deferred), 'wf');
      const bad = (mutate) => {
        const l = structuredClone(deferred);
        mutate(l);
        throws(() => RS.validateLedger(l, 'wf'), /not usable/);
      };
      bad((l) => { l.findings[0].deferred_by = 'critique'; });
      bad((l) => { l.findings[0].known_limit = { ...l.findings[0].known_limit, id: 'K-0' }; });
      bad((l) => { l.findings[0].known_limit = { ...l.findings[0].known_limit, reason_sha256: 'x' }; });
      bad((l) => { delete l.findings[0].known_limit.generation; });
      bad((l) => { l.findings[0].known_limit.extra = 1; });
      bad((l) => { l.limit_decisions = {}; });
      bad((l) => { l.limit_decisions[0].state = 'done'; });
      bad((l) => { l.limit_decisions[0].kind = 'other'; });
      bad((l) => { l.limit_decisions[0].items = [{ finding: 'G1-F1' }]; });
      bad((l) => { l.limit_decisions.push(structuredClone(l.limit_decisions[0])); });
    });

    it('active only while deferred by the refine cap with its reason intact: an older reader\'s reopen, resolution or re-deferral leaves fields that are not active', () => {
      const { ledger } = defer(closedWith([NEW('MAJOR')]), [item('G1-F1')]);
      const f = byId(ledger, 'G1-F1');
      ok(RS.activeLimit(f));
      // An older closeGeneration deletes only defer_reason, deferred_in and
      // deferred_at_cap: known_limit and deferred_by survive.
      const reopened = { ...structuredClone(f), disposition: 'open' };
      delete reopened.defer_reason;
      delete reopened.deferred_in;
      strictEqual(RS.activeLimit(reopened), false, 'reopened');
      strictEqual(RS.activeLimit({ ...structuredClone(f), disposition: 'resolved' }), false, 'resolved');
      strictEqual(RS.activeLimit({ ...structuredClone(f), defer_reason: 'a critique\'s own limit' }), false, 're-deferred by a critique');
      strictEqual(RS.activeLimit({ ...structuredClone(f), deferred_by: undefined }), false);
      strictEqual(RS.activeLimit({ ...structuredClone(f), deferred_in: 2 }), false, 'deferred in another generation: another writer');
    });

    it('a critique deferral that copies a removed limit\'s reason word for word is the critique\'s: no active limit, and a plain report opens it (item 9)', () => {
      const { ledger } = defer(closedWith([NEW('MAJOR')]), [item('G1-F1')]);
      const reason = byId(ledger, 'G1-F1').defer_reason;
      const reopened = critique(ledger, [{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]).ledger;
      const copied = critique(reopened, [{ id: 'G1-F1', defer: reason }]);
      const f = byId(copied.ledger, 'G1-F1');
      strictEqual(f.disposition, 'deferred');
      strictEqual(f.defer_reason, reason, 'the reason is the limit\'s, word for word');
      deepStrictEqual(copied.result.deferred_now, ['G1-F1']);
      strictEqual(RS.activeLimit(f), false, 'deferred by the critique, not the refine cap');
      strictEqual(byId(critique(copied.ledger, [{ id: 'G1-F1' }]).ledger, 'G1-F1').disposition, 'open');
    });
  });

  describe(`${persona}: proposeLimitDecision and applyLimitDecision`, () => {
    it('classifies in order: accepted, minor entry, minor finding, already deferred, then defers an open or left-open MAJOR', () => {
      const one = closedWith([NEW('MAJOR'), NEW('MINOR'), NEW('MAJOR'), NEW('MAJOR'), NEW('CRITICAL')]);
      // G1-F4 deferred by a critique (round 2 is needed: close again).
      const two = critique(one, [{ id: 'G1-F1', verdict: 'unresolved' }, { id: 'G1-F2', verdict: 'unresolved' }, { id: 'G1-F3', verdict: 'unresolved' }, { id: 'G1-F4', defer: 'a critique limit' }, { id: 'G1-F5', verdict: 'unresolved' }]).ledger;
      const p = RS.proposeLimitDecision(two, proposal(two, [
        item('G1-F5', { severity: 'CRITICAL', accepted: true }),
        item('G1-F3', { severity: 'MINOR' }),
        item('G1-F2'),
        item('G1-F4'),
        item('G1-F1'),
      ]), NOW, 'aaaaaa');
      deepStrictEqual(p.classification.map((c) => [c.finding, c.outcome, c.reason]), [
        ['G1-F5', 'unchanged', 'accepted'],
        ['G1-F3', 'unchanged', 'minor'],
        ['G1-F2', 'unchanged', 'not-major'],
        ['G1-F4', 'unchanged', 'already-deferred'],
        ['G1-F1', 'defer', null],
      ]);
      deepStrictEqual(p.decision.items.map((i) => i.finding), ['G1-F1']);
      strictEqual(p.decision.state, 'pending');
      strictEqual(p.decision.key ?? p.decision.items[0].key, `ledger:${'a'.repeat(16)}:G1-F1`);
      strictEqual(p.decision.ledger_generation, 2);
      strictEqual(byId(p.ledger, 'G1-F1').disposition, 'open', 'a proposal defers nothing');
    });

    it('refuses the whole proposal on a protected, resolved or unknown finding, or one named twice, leaving the ledger unchanged', () => {
      const one = closedWith([NEW('MAJOR'), NEW('CRITICAL'), NEW('MAJOR', { veto: true }), NEW('MAJOR', { conflict: true }), NEW('MAJOR'), NEW('MAJOR')]);
      const resolved = critique(one, [{ id: 'G1-F1' }, { id: 'G1-F2' }, { id: 'G1-F3' }, { id: 'G1-F4' }, { id: 'G1-F6' }]).ledger;
      // G1-F6 recurred: targeted, then judged unresolved after.
      const targeted = RS.recordRefine(resolved, { targets: ['G1-F6'], treeAfter: 't2' }, NOW).ledger;
      const recurred = critique(targeted, [{ id: 'G1-F1' }, { id: 'G1-F2' }, { id: 'G1-F3' }, { id: 'G1-F4' }, { id: 'G1-F6', verdict: 'unresolved' }]).ledger;
      const refuse = (items, code) => {
        const before = JSON.stringify(recurred);
        throws(() => RS.proposeLimitDecision(recurred, proposal(recurred, items), NOW, 'aaaaaa'), (err) => err.reason === code);
        strictEqual(JSON.stringify(recurred), before);
      };
      refuse([item('G1-F1'), item('G1-F2', { severity: 'MAJOR' })], 'protected');
      refuse([item('G1-F3')], 'protected');
      refuse([item('G1-F4')], 'protected');
      refuse([item('G1-F6')], 'protected');
      refuse([item('G1-F5')], 'resolved');
      refuse([item('G9-F9')], 'unknown');
      refuse([item('G1-F1'), item('G1-F1')], 'one-limit-per-finding');
      refuse([item('G1-F1'), item('G1-F1', { path: 'b.md' })], 'one-limit-per-finding');
    });

    it('binds to the last closed critique only: an older or a future generation, an unclosed or an unrecorded critique is refused', () => {
      const one = closedWith([NEW('MAJOR')]);
      const two = critique(one, [{ id: 'G1-F1', verdict: 'unresolved' }]).ledger;
      const code = (fn) => { try { fn(); } catch (err) { return err.reason; } return null; };
      strictEqual(code(() => RS.proposeLimitDecision(two, proposal(two, [item('G1-F1')], { generation: 1 }), NOW, 'aaaaaa')), 'stale-generation');
      strictEqual(code(() => RS.proposeLimitDecision(two, proposal(two, [item('G1-F1')], { generation: 3 }), NOW, 'aaaaaa')), 'stale-generation');
      const open = RS.openGeneration(two, FIELDS, NOW).ledger;
      strictEqual(code(() => RS.proposeLimitDecision(open, proposal(two, [item('G1-F1')]), NOW, 'aaaaaa')), 'unclosed-critique');
      strictEqual(code(() => RS.proposeLimitDecision(two, proposal(two, [item('G1-F1')], { entries: 5 }), NOW, 'aaaaaa')), 'unrecorded-critique');
    });

    it('applies exactly what was decided once; a rerun changes nothing; zero settled passes keep a null pass', () => {
      const one = closedWith([NEW('MAJOR'), NEW('MAJOR')]);
      const { proposed, ledger, outcome } = defer(one, [item('G1-F1')], { pass: null, evidenceAttempt: 'critique-attempt-1' });
      strictEqual(outcome, 'applied');
      const f = byId(ledger, 'G1-F1');
      strictEqual(f.disposition, 'deferred');
      strictEqual(f.severity, 'MAJOR');
      strictEqual(f.deferred_by, 'refine-cap');
      deepStrictEqual(f.known_limit, {
        decision: proposed.decision.id, generation: 1, id: 'K-1', path: 'a.md', key: `ledger:${'a'.repeat(16)}:G1-F1`,
        reason_sha256: sha(f.defer_reason), statement_sha256: sha('Limit for G1-F1.'),
      });
      ok(f.defer_reason.startsWith(`Known limit K-1 (a.md), refine-cap exit b, decision ${proposed.decision.id}, run ${RUN}: `), f.defer_reason);
      deepStrictEqual(f.history.at(-1), { generation: 1, verdict: 'not-judged', limit: 'deferred', decision: proposed.decision.id });
      strictEqual(byId(ledger, 'G1-F2').disposition, 'open');
      const d = ledger.limit_decisions[0];
      strictEqual(d.state, 'applied');
      strictEqual(d.pass, null);
      strictEqual(d.evidence_attempt, 'critique-attempt-1');
      const again = RS.applyLimitDecision(ledger, d.id, { assigned: [{ key: d.items[0].key, id: 'K-1' }], klOp: d.kl_op, entries: 0 }, LATER);
      strictEqual(again.outcome, 'already');
      strictEqual(JSON.stringify(again.ledger), JSON.stringify(ledger));
      // A deferred limit is no refine work: converged on what is left.
      deepStrictEqual(RS.reviewStatus(ledger).carry, ['G1-F2']);
    });

    it('a decision whose review moved on is withdrawn, not applied: a newer close, an unrecorded critique, an unclosed one', () => {
      const one = closedWith([NEW('MAJOR')]);
      const p = RS.proposeLimitDecision(one, proposal(one, [item('G1-F1')]), NOW, 'aaaaaa');
      const assigned = [{ key: p.decision.items[0].key, id: 'K-1' }];
      const closedAgain = critique(p.ledger, [{ id: 'G1-F1', verdict: 'unresolved' }]).ledger;
      for (const [why, ledger, entries] of [
        ['a newer close', closedAgain, 0],
        ['an unrecorded critique', p.ledger, 3],
        ['an unclosed critique', RS.openGeneration(p.ledger, FIELDS, NOW).ledger, 0],
      ]) {
        const r = RS.applyLimitDecision(ledger, p.decision.id, { assigned, klOp: 'kl-20261213T000000Z-aaaaaa', entries }, NOW);
        strictEqual(r.outcome, 'withdrawn', why);
        strictEqual(byId(r.ledger, 'G1-F1').disposition === 'deferred', false, why);
        strictEqual(r.ledger.limit_decisions.find((d) => d.id === p.decision.id).state, 'withdrawn', why);
      }
      // A decision this ledger does not hold (it was replaced) is refused.
      throws(() => RS.applyLimitDecision(RS.emptyLedger('wf'), p.decision.id, { assigned, klOp: 'kl-20261213T000000Z-aaaaaa', entries: 0 }, NOW), (err) => err.reason === 'unknown-decision');
      // A key the write did not assign is refused, the ledger unchanged.
      throws(() => RS.applyLimitDecision(p.ledger, p.decision.id, { assigned: [], klOp: 'kl-20261213T000000Z-aaaaaa', entries: 0 }, NOW), (err) => err.reason === 'unassigned');
    });

    it('the same proposal again returns its pending decision; another one withdraws the older pending one', () => {
      const one = closedWith([NEW('MAJOR'), NEW('MAJOR')]);
      const a = RS.proposeLimitDecision(one, proposal(one, [item('G1-F1')]), NOW, 'aaaaaa');
      const again = RS.proposeLimitDecision(a.ledger, proposal(one, [item('G1-F1')]), LATER, 'bbbbbb');
      strictEqual(again.decision.id, a.decision.id);
      strictEqual(again.ledger.limit_decisions.length, 1);
      const other = RS.proposeLimitDecision(a.ledger, proposal(one, [item('G1-F2')]), LATER, 'cccccc');
      deepStrictEqual(other.ledger.limit_decisions.map((d) => d.state), ['withdrawn', 'pending']);
    });

    it('checks the evidence against the refine-run record at the proposal: the run, the exit, the latest settled pass and its attempt (item 1)', () => {
      const one = closedWith([NEW('MAJOR')]);
      const code = (extra) => { try { RS.proposeLimitDecision(one, proposal(one, [item('G1-F1')], extra), NOW, 'aaaaaa'); } catch (err) { return err.reason; } return null; };
      strictEqual(code({}), null, 'pass 2, the latest, with its attempt');
      strictEqual(code({ runs: { state: 'unreadable', doc: null, diagnostic: 'x' } }), 'runs-unreadable');
      strictEqual(code({ runs: undefined }), 'runs-unreadable');
      strictEqual(code({ runs: RR.decodeRefineRuns(undefined) }), 'no-such-run', 'no record: no run');
      strictEqual(code({ run: 'rr-20261213T000000Z-000000' }), 'no-such-run');
      strictEqual(code({ runs: runsOf(runsDoc(['rv-0', 'rv-1'], { run: 'rr-20261212T000000Z-000000', before: [endedRun(RUN)] })) }), 'superseded-run');
      strictEqual(code({ exit: 'c' }), 'bad-exit', 'exit (c) writes no limits');
      strictEqual(code({ exit: 'a' }), 'bad-exit', 'exit (a) only after the final pass');
      strictEqual(code({ exit: 'a', pass: 3, evidenceAttempt: 'rv-2', runs: runsOf(runsDoc(['rv-0', 'rv-1', 'rv-2'])) }), null, 'exit (a) after the final pass');
      strictEqual(code({ pass: 88 }), 'no-such-pass');
      strictEqual(code({ pass: 1, evidenceAttempt: 'rv-0' }), 'superseded-pass', 'not the latest settled pass');
      strictEqual(code({ evidenceAttempt: 'rv-0' }), 'evidence-mismatch');
      strictEqual(code({ pass: null, evidenceAttempt: 'critique-attempt-1' }), null, 'no pass: the run settled none, the critique that fed it its evidence');
      strictEqual(code({ pass: null, runs: runsOf(runsDoc(['rv-0'])) }), 'superseded-pass', 'no pass named while one settled');
      // Before two batches rejected entirely, a run with no pass has no evidence of its own.
      strictEqual(code({ pass: null, evidenceAttempt: 'critique-attempt-1', runs: runsOf(runsDoc([], { rejected: 0 })) }), 'no-settled-pass');
      strictEqual(code({ pass: null, evidenceAttempt: 'critique-attempt-1', runs: runsOf(runsDoc([], { rejected: 1 })) }), 'no-settled-pass');
    });

    it('exit (b) with no pass settled takes the critique that fed the run as its evidence, recorded; never a fabricated attempt (C1-F3)', () => {
      const one = closedWith([NEW('MAJOR')]);
      const code = (extra) => { try { RS.proposeLimitDecision(one, proposal(one, [item('G1-F1')], { pass: null, evidenceAttempt: 'critique-attempt-1', ...extra }), NOW, 'aaaaaa'); } catch (err) { return err.reason; } return null; };
      strictEqual(code({}), null, 'the feeding critique');
      strictEqual(code({ evidenceAttempt: 'made-up' }), 'evidence-mismatch');
      strictEqual(code({ critiques: [] }), 'evidence-mismatch', 'no critique recorded');
      strictEqual(code({ critiques: null }), 'critiques-unreadable');
      strictEqual(code({ critiques: [...CRITIQUES, { id: 'critique-attempt-2', began: EARLIER, completed: EARLIER }] }), 'evidence-mismatch', 'a later critique fed the run');
      strictEqual(code({ critiques: [...CRITIQUES, { id: 'critique-attempt-2', began: LATER, completed: LATER }] }), null, 'a critique begun after the run started fed nothing');
      // Begun before the run but completed after it started: it fed nothing (M5).
      strictEqual(code({ critiques: [{ id: 'critique-attempt-1', began: EARLIER, completed: LATER }] }), 'evidence-mismatch');
      // The one completed last fed the run, whatever order they registered in (#4).
      const reordered = [
        { id: 'critique-attempt-1', began: '2026-12-12T22:00:00Z', completed: '2026-12-12T23:15:00Z' },
        { id: 'critique-attempt-2', began: '2026-12-12T22:30:00Z', completed: '2026-12-12T23:10:00Z' },
      ];
      strictEqual(code({ critiques: reordered }), null);
      strictEqual(code({ critiques: reordered, evidenceAttempt: 'critique-attempt-2' }), 'evidence-mismatch');
    });

    it('a run that ended incomplete, or a rollback that kept unreviewed edits to the document, holds no evidence (C1-F3)', () => {
      const one = closedWith([NEW('MAJOR')]);
      const code = (extra) => { try { RS.proposeLimitDecision(one, proposal(one, [item('G1-F1')], extra), NOW, 'aaaaaa'); } catch (err) { return err.reason; } return null; };
      const incomplete = runsDoc(['rv-0', 'rv-1']);
      Object.assign(incomplete.runs[0], { state: 'incomplete', ended_at: NOW });
      strictEqual(code({ runs: runsOf(incomplete) }), 'run-incomplete');
      // Pass 3 opened under the final-pass grant, its batch rejected entirely
      // and rolled back keeping an edit no synthesis reviewed.
      const rolledBack = (kept) => {
        let raw = RR.grantFinalPass(JSON.stringify(runsDoc(['rv-0', 'rv-1'])), { runId: RUN }).raw;
        const opened = RR.openPass(raw, { runId: RUN, now: LATER });
        const passId = opened.pass.id;
        raw = RR.beginBatch(opened.raw, { passId, now: LATER, baseline: { kind: 'agent-copy' } }).raw;
        raw = RR.recordRow(raw, { passId, now: LATER, rowId: 'F1' }).raw;
        raw = RR.presentBatch(raw, { passId, now: LATER, table: '| F1 | fix |' }).raw;
        raw = RR.decideBatch(raw, { passId, now: LATER, reject: ['F1'] }).raw;
        raw = RR.finishRollback(raw, { passId, now: LATER, keptUnreviewed: kept }).raw;
        return runsOf(JSON.parse(raw));
      };
      strictEqual(code({ runs: rolledBack(['a.md']) }), 'unreviewed-edits');
      strictEqual(code({ runs: rolledBack(['b.md']) }), null, 'an unreviewed edit to another document');
      strictEqual(code({ runs: rolledBack([]) }), null);
    });

    it('a pass opened since the evidence, its batch rejected but not yet rolled back included, holds no evidence; checked again at the application (M4)', () => {
      const one = closedWith([NEW('MAJOR')]);
      const opened = () => {
        const raw = RR.grantFinalPass(JSON.stringify(runsDoc(['rv-0', 'rv-1'])), { runId: RUN }).raw;
        return RR.openPass(raw, { runId: RUN, now: LATER });
      };
      const code = (runs) => { try { RS.proposeLimitDecision(one, proposal(one, [item('G1-F1')], { runs }), NOW, 'aaaaaa'); } catch (err) { return err.reason; } return null; };
      strictEqual(code(runsOf(JSON.parse(opened().raw))), 'pass-open');
      const o = opened();
      const passId = o.pass.id;
      let raw = RR.beginBatch(o.raw, { passId, now: LATER, baseline: { kind: 'agent-copy' } }).raw;
      raw = RR.recordRow(raw, { passId, now: LATER, rowId: 'F1' }).raw;
      raw = RR.presentBatch(raw, { passId, now: LATER, table: '| F1 | fix |' }).raw;
      raw = RR.decideBatch(raw, { passId, now: LATER, reject: ['F1'] }).raw;
      strictEqual(code(runsOf(JSON.parse(raw))), 'pass-open', 'a rollback in progress');
      // Proposed before the pass opened, withdrawn at the application.
      const prop = proposal(one, [item('G1-F1')]);
      const p = RS.proposeLimitDecision(one, prop, NOW, 'bbbbbb');
      const r = RS.applyLimitDecision(p.ledger, p.decision.id, { assigned: [{ key: p.decision.items[0].key, id: 'K-1' }], klOp: 'kl-20261213T000000Z-bbbbbb', entries: 0, runs: runsOf(JSON.parse(opened().raw)), critiques: CRITIQUES }, NOW);
      strictEqual(r.outcome, 'withdrawn');
      strictEqual(r.reason, 'pass-open');
    });

    it('the evidence authorizes only findings of a critique closed before the run started (M5)', () => {
      const one = closedWith([NEW('MAJOR')]);
      const later = critique(one, [{ id: 'G1-F1', verdict: 'unresolved' }, NEW('MAJOR', { location: 'a.md:9' })], {}, false, LATER).ledger;
      const code = (items) => { try { RS.proposeLimitDecision(later, proposal(later, items), LATER, 'aaaaaa'); } catch (err) { return err.reason; } return null; };
      strictEqual(code([item('G2-F1')]), 'finding-after-run');
      strictEqual(code([item('G1-F1')]), null, 'a finding of the critique that fed the run');
    });

    it('an attempt id the refine-run record takes is one the decision takes, 129 characters included (C1-F12)', () => {
      const one = closedWith([NEW('MAJOR')]);
      const long = 'a'.repeat(129);
      const p = RS.proposeLimitDecision(one, proposal(one, [item('G1-F1')], { pass: 1, evidenceAttempt: long, runs: runsOf(runsDoc([long])) }), NOW, 'aaaaaa');
      strictEqual(p.decision.evidence_attempt, long);
      RS.validateLedger(structuredClone(p.ledger), 'wf');
    });

    it('a finding the bound critique reopened is protected: neither proposed nor applied as a limit (C1-F10)', () => {
      const { ledger } = defer(closedWith([NEW('MAJOR')]), [item('G1-F1')]);
      const reopened = critique(ledger, [{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]).ledger;
      throws(() => RS.proposeLimitDecision(reopened, proposal(reopened, [item('G1-F1')]), NOW, 'bbbbbb'), (err) => err.reason === 'reopened');
      // A decision proposed before the reopen could be recorded is withdrawn.
      const forged = structuredClone(reopened);
      const later = critique(forged, [{ id: 'G1-F1', verdict: 'unresolved' }]).ledger;
      const p = RS.proposeLimitDecision(later, proposal(later, [item('G1-F1')]), NOW, 'cccccc');
      const hist = p.ledger.findings[0].history;
      hist[hist.length - 1] = { ...hist.at(-1), limit: 'reopened' };
      const r = RS.applyLimitDecision(p.ledger, p.decision.id, { assigned: [{ key: p.decision.items[0].key, id: 'K-2' }], klOp: 'kl-20261213T000000Z-cccccc', entries: 0, runs: proposal(later, []).runs, critiques: CRITIQUES }, NOW);
      strictEqual(r.outcome, 'withdrawn');
      strictEqual(r.reason, 'reopened');
    });

    it('checks it again at the application: a pass settled since withdraws the decision; a record it cannot read refuses it, unchanged (item 1)', () => {
      const one = closedWith([NEW('MAJOR')]);
      const prop = proposal(one, [item('G1-F1')], { pass: 1, evidenceAttempt: 'rv-0', runs: runsOf(runsDoc(['rv-0'])) });
      const p = RS.proposeLimitDecision(one, prop, NOW, 'aaaaaa');
      const assigned = [{ key: p.decision.items[0].key, id: 'K-1' }];
      const args = (runs) => ({ assigned, klOp: 'kl-20261213T000000Z-aaaaaa', entries: 0, runs });
      throws(() => RS.applyLimitDecision(p.ledger, p.decision.id, args({ state: 'unreadable', doc: null }), NOW), (err) => err.reason === 'runs-unreadable');
      const later = RS.applyLimitDecision(p.ledger, p.decision.id, args(runsOf(runsDoc(['rv-0', 'rv-1']))), NOW);
      strictEqual(later.outcome, 'withdrawn');
      strictEqual(later.reason, 'superseded-pass');
      strictEqual(byId(later.ledger, 'G1-F1').disposition, 'open');
      strictEqual(RS.applyLimitDecision(p.ledger, p.decision.id, args(prop.runs), NOW).outcome, 'applied');
    });

    it('an applied decision is already applied only for its own write while it carries its limits; otherwise it is refused (item 10)', () => {
      const { ledger, assigned, proposed } = defer(closedWith([NEW('MAJOR')]), [item('G1-F1')]);
      const id = proposed.decision.id;
      const args = (klOp, ids = assigned) => ({ assigned: ids, klOp, entries: 0 });
      strictEqual(RS.applyLimitDecision(ledger, id, args('kl-20261213T000000Z-aaaaaa'), LATER).outcome, 'already');
      throws(() => RS.applyLimitDecision(ledger, id, args('kl-20261213T000000Z-bbbbbb'), LATER), (err) => err.reason === 'superseded', 'another write');
      throws(() => RS.applyLimitDecision(ledger, id, args('kl-20261213T000000Z-aaaaaa', [{ key: assigned[0].key, id: 'K-2' }]), LATER), (err) => err.reason === 'superseded', 'another id');
      const reopened = critique(ledger, [{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]).ledger;
      throws(() => RS.applyLimitDecision(reopened, id, args('kl-20261213T000000Z-aaaaaa'), LATER), (err) => err.reason === 'superseded', 'reopened since');
    });

    it('a limit named for another document than its finding was found in is refused (wrong-path)', () => {
      throws(() => defer(closedWith([NEW('MAJOR')]), [item('G1-F1', { path: 'b.md' })]), (err) => err.reason === 'wrong-path' && /G1-F1 lies in a\.md, not b\.md/.test(err.message));
      strictEqual(byId(defer(closedWith([NEW('MAJOR', { location: './a.md#L3' })]), [item('G1-F1')]).ledger, 'G1-F1').disposition, 'deferred');
    });

    it('the reason puts the ids first and is cut at its tail to 2000 characters', () => {
      const { ledger } = defer(closedWith([NEW('MAJOR', { location: `${'d/'.repeat(600)}a.md:3` })]), [item('G1-F1', { statement: 'x'.repeat(1000), path: `${'d/'.repeat(600)}a.md` })]);
      const f = byId(ledger, 'G1-F1');
      strictEqual(f.defer_reason.length, 2000);
      ok(f.defer_reason.startsWith('Known limit K-1 ('));
      ok(f.defer_reason.endsWith('…'));
    });
  });

  describe(`${persona}: the reader (K-4) in closeGeneration`, () => {
    // A ledger whose G1-F1 is an active limit K-1 since generation 2, and
    // whose G1-F2 is an ordinary open MAJOR.
    const limited = () => {
      const one = closedWith([NEW('MAJOR'), NEW('MAJOR')]);
      return defer(one, [item('G1-F1')]).ledger;
    };
    const limitOf = (ledger) => byId(ledger, 'G1-F1');

    it('a restatement, with or without defer, keeps it deferred and is a judgment of a target', () => {
      for (const ref of [{ id: 'G1-F1', verdict: 'unresolved' }, { id: 'G1-F1', defer: 'still a limit' }, { id: 'G1-F1', severity: 'MAJOR' }]) {
        const r = critique(limited(), [ref]);
        const f = limitOf(r.ledger);
        strictEqual(f.disposition, 'deferred', JSON.stringify(ref));
        ok(RS.activeLimit(f), JSON.stringify(ref));
        deepStrictEqual(f.history.at(-1), { generation: 2, verdict: 'unresolved', limit: 'restated' });
        deepStrictEqual(r.result.limits_reopened, []);
        ok(!r.result.carry.includes('G1-F1'));
        ok(!r.result.deferred_now.includes('G1-F1'), 'not deferred again by the critique');
      }
    });

    it('a reopen naming its id opens it, MAJOR at least, and the same close cannot defer it again', () => {
      const r = critique(limited(), [{ id: 'G1-F1', severity: 'MINOR', reopen: { limit: 'K-1', why: 'the verdict turns on it' }, defer: 'no' }]);
      const f = limitOf(r.ledger);
      strictEqual(f.disposition, 'open');
      strictEqual(f.severity, 'MAJOR');
      strictEqual(RS.activeLimit(f), false);
      deepStrictEqual(f.history.at(-1), { generation: 2, verdict: 'unresolved', limit: 'reopened' });
      deepStrictEqual(r.result.limits_reopened, [{ finding: 'G1-F1', k_id: 'K-1', path: 'a.md', decision: f.known_limit.decision }]);
      ok(r.result.carry.includes('G1-F1'));
      deepStrictEqual(r.result.deferral_refused, [{ id: 'G1-F1', reason: 'reopened' }]);
      // Nor at the cap.
      const atCap = critique(limited(), [{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }], {}, true);
      strictEqual(limitOf(atCap.ledger).disposition, 'open');
    });

    it('a reopen naming another id, or a finding that is no active limit, is refused', () => {
      throws(() => critique(limited(), [{ id: 'G1-F1', reopen: { limit: 'K-2', why: 'w' } }]), /reopen/);
      throws(() => critique(limited(), [{ id: 'G1-F2', reopen: { limit: 'K-1', why: 'w' } }]), /reopen/);
      throws(() => critique(limited(), [{ id: 'G1-F1', reopen: { limit: 'K-1' } }]), /reopen/);
      throws(() => critique(limited(), [NEW('MAJOR', { reopen: { limit: 'K-1', why: 'w' } })]), /reopen/);
    });

    it('a CRITICAL report, or a veto or conflict flag, opens it without a reopen (O1)', () => {
      for (const ref of [{ id: 'G1-F1', severity: 'CRITICAL' }, { id: 'G1-F1', veto: true }, { id: 'G1-F1', conflict: true }]) {
        const r = critique(limited(), [ref]);
        strictEqual(limitOf(r.ledger).disposition, 'open', JSON.stringify(ref));
        strictEqual(limitOf(r.ledger).history.at(-1).limit, 'reopened');
      }
    });

    it('a reopen and a resolution that disagree open it (fail closed), in two references or in one, as one disposition (item 12)', () => {
      for (const refs of [
        [{ id: 'G1-F1', verdict: 'resolved' }, { id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }],
        [{ id: 'G1-F1', verdict: 'resolved', reopen: { limit: 'K-1', why: 'w' } }],
      ]) {
        const r = critique(limited(), refs);
        strictEqual(limitOf(r.ledger).disposition, 'open', JSON.stringify(refs));
        ok(r.result.carry.includes('G1-F1'));
        ok(!r.result.resolved.includes('G1-F1'), 'not resolved as well');
        deepStrictEqual(r.result.limits_resolved, []);
        deepStrictEqual(limitOf(r.ledger).history.at(-1), { generation: 2, verdict: 'unresolved', limit: 'reopened' });
      }
    });

    it('a restatement at a lower severity keeps the limit MAJOR, as the document holds it, and in the critique outcome\'s deferred list (item 13)', () => {
      for (const mode of ['full', 'scoped']) {
        const r = critique(limited(), [{ id: 'G1-F1', severity: 'MINOR', verdict: 'unresolved', location: 'a.md:3' }], { mode, passages: [{ path: 'a.md', start: 1, end: 9 }] });
        const f = limitOf(r.ledger);
        strictEqual(f.disposition, 'deferred', mode);
        strictEqual(f.severity, 'MAJOR', mode);
        ok(RS.activeLimit(f), mode);
        const gen = r.ledger.generations.at(-1);
        const projected = CO.projectLedger(r.ledger, { entries: gen.critique_entries, round: 2, atCap: false });
        deepStrictEqual(projected.deferred.map((d) => d.id), ['G1-F1'], mode);
      }
    });

    it('a limit reopened at the cap is protected in the cap decision as in the close: the owner gate, never a deferral (item 8)', async () => {
      const r = critique(limited(), [{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }, { id: 'G1-F2', verdict: 'resolved' }], {}, true);
      strictEqual(limitOf(r.ledger).disposition, 'open', 'the close kept it open');
      const gen = r.ledger.generations.at(-1);
      const found = CO.capFindings({ ledger: r.ledger, entries: gen.critique_entries });
      deepStrictEqual(found.protected, ['G1-F1']);
      strictEqual(found.open_major, 1);
      const state = await import(pathToFileURL(personaInfo(persona).path('scripts/state.mjs')).href);
      strictEqual(state.capFindingsDecision(found).kind, 'gate');
      // A later cap close (the limit no longer reopened by it) sweeps it as
      // any open MAJOR, and the cap decision agrees.
      const later = critique(r.ledger, [], { mode: 'partial' }, true);
      strictEqual(limitOf(later.ledger).disposition, 'deferred');
    });

    it('a resolution resolves it and is reported', () => {
      const r = critique(limited(), [{ id: 'G1-F1', verdict: 'resolved' }]);
      const f = limitOf(r.ledger);
      strictEqual(f.disposition, 'resolved');
      deepStrictEqual(f.history.at(-1), { generation: 2, verdict: 'resolved', limit: 'resolved' });
      deepStrictEqual(r.result.limits_resolved, [{ finding: 'G1-F1', k_id: 'K-1', path: 'a.md', decision: f.known_limit.decision }]);
    });

    it('not reported, by a full, a scoped or a partial critique, it stays deferred: a stored target included', () => {
      for (const mode of ['full', 'scoped', 'partial']) {
        const r = critique(limited(), [], { mode, targets: mode === 'full' ? [] : ['G1-F1'], passages: [] });
        const f = limitOf(r.ledger);
        strictEqual(f.disposition, 'deferred', mode);
        deepStrictEqual(f.history.at(-1), { generation: 2, verdict: 'not-judged', limit: 'kept' }, mode);
      }
    });

    it('a scoped resolution outside the passages keeps it deferred', () => {
      const r = critique(limited(), [{ id: 'G1-F1', verdict: 'resolved', location: 'a.md:40' }], { mode: 'scoped', passages: [{ path: 'a.md', start: 1, end: 2, deleted: false }] });
      const f = limitOf(r.ledger);
      strictEqual(f.disposition, 'deferred');
      deepStrictEqual(f.history.at(-1), { generation: 2, verdict: 'resolved-outside-passages', limit: 'kept' });
    });

    it('decideScope and outstandingTargets leave an active limit out of the targets', () => {
      const one = closedWith([NEW('MAJOR'), NEW('MAJOR')]);
      const refined = RS.recordRefine(one, { targets: ['G1-F1', 'G1-F2'], treeAfter: 't2' }, NOW).ledger;
      const { ledger } = defer(refined, [item('G1-F1')]);
      deepStrictEqual(RS.outstandingTargets(ledger), ['G1-F2']);
      const d = RS.decideScope(ledger, { defaultProfile: true, tree: 't2', head: 'h', base: 'b', artifact: ['a.md'], document: true, operation: null });
      deepStrictEqual(d.targets, ['G1-F2']);
    });

    it('successive closes: restated, reopened, then deferred again under a new decision on a later critique: the latest transition wins', () => {
      const restated = critique(limited(), [{ id: 'G1-F1', verdict: 'unresolved' }]).ledger;
      const reopened = critique(restated, [{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]).ledger;
      strictEqual(limitOf(reopened).disposition, 'open');
      // Reopened by the critique it would be bound to, it is protected (C1-F10).
      throws(() => defer(reopened, [item('G1-F1')]), (err) => err.reason === 'reopened');
      const later = critique(reopened, [{ id: 'G1-F1', verdict: 'unresolved' }]).ledger;
      const again = defer(later, [item('G1-F1')]);
      strictEqual(again.outcome, 'applied');
      const f = limitOf(again.ledger);
      ok(RS.activeLimit(f));
      strictEqual(f.known_limit.decision, again.proposed.decision.id);
      const kept = critique(again.ledger, [{ id: 'G1-F1', verdict: 'unresolved' }]).ledger;
      strictEqual(limitOf(kept).disposition, 'deferred');
    });

    it('a deferral a critique made keeps today\'s rule: reported with no defer, it opens', () => {
      const one = closedWith([NEW('MAJOR')]);
      const deferred = critique(one, [{ id: 'G1-F1', defer: 'a critique limit' }]).ledger;
      strictEqual(byId(deferred, 'G1-F1').disposition, 'deferred');
      strictEqual(byId(critique(deferred, [{ id: 'G1-F1' }]).ledger, 'G1-F1').disposition, 'open');
    });

    it('removals: only an entry a refine-cap decision wrote, once its limit was reopened or resolved or its decision withdrawn; never an active, pending, other-ledger or unknown-finding entry (C1-F4, C1-F5)', () => {
      const ledger = limited();
      const d1 = limitOf(ledger).known_limit.decision;
      const key = `ledger:${ledger.ledger_id}:G1-F1`;
      const c = (k, id, decision = d1) => ({ key: k, k_id: id, decision });
      deepStrictEqual(RS.limitRemovals(ledger, 'a.md', [c(key, 'K-1')]), [], 'active');
      const reopened = critique(ledger, [{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]).ledger;
      deepStrictEqual(RS.limitRemovals(reopened, 'a.md', [c(key, 'K-1')]), [{ finding: 'G1-F1', key, k_id: 'K-1' }]);
      deepStrictEqual(RS.limitRemovals(reopened, 'a.md', [c(`ledger:${'b'.repeat(16)}:G1-F1`, 'K-2')]), [], 'another ledger');
      deepStrictEqual(RS.limitRemovals(reopened, 'a.md', [c(`ledger:${ledger.ledger_id}:F1`, 'K-3')]), [], 'a key whose finding is no ledger finding id');
      deepStrictEqual(RS.limitRemovals(reopened, 'a.md', [c(`ledger:${ledger.ledger_id}:G9-F9`, 'K-3')]), [], 'a finding the ledger does not hold');
      const resolved = critique(ledger, [{ id: 'G1-F1', verdict: 'resolved' }]).ledger;
      deepStrictEqual(RS.limitRemovals(resolved, 'a.md', [c(key, 'K-1')]).map((r) => r.k_id), ['K-1']);
      // A pending decision (the candidate's own, or one that may still write
      // the key) keeps the entry.
      const pending = RS.proposeLimitDecision(ledger, proposal(ledger, [item('G1-F2')]), NOW, 'cccccc');
      deepStrictEqual(RS.limitRemovals(pending.ledger, 'a.md', [c(`ledger:${ledger.ledger_id}:G1-F2`, 'K-4', pending.decision.id)]), [], 'its decision pending');
      // A removal decision stands while its review does.
      const items = RS.limitRemovals(reopened, 'a.md', [c(key, 'K-1')]);
      const { ledger: recorded } = RS.recordRemovalDecision(reopened, { path: 'a.md', items, klOp: 'kl-20261213T000000Z-000001' }, NOW, '0000aa');
      ok(RS.limitRemovalStands(recorded, 'kl-20261213T000000Z-000001'));
      strictEqual(RS.limitRemovalStands(recorded, 'kl-20261213T000000Z-000002'), false, 'another write');
      strictEqual(RS.limitRemovalStands(RS.emptyLedger('wf'), 'kl-20261213T000000Z-000001'), false, 'a replaced ledger');
      strictEqual(RS.limitRemovalStands(null, 'kl-20261213T000000Z-000001'), false, 'no ledger');
      const closedSince = critique(recorded, [{ id: 'G1-F1', verdict: 'unresolved' }]).ledger;
      strictEqual(RS.limitRemovalStands(closedSince, 'kl-20261213T000000Z-000001'), false, 'a newer close');
      const settled = RS.settleLimitDecisions(recorded, 'kl-20261213T000000Z-000001', 'applied', LATER);
      ok(settled.changed);
      strictEqual(RS.limitRemovalStands(settled.ledger, 'kl-20261213T000000Z-000001'), false, 'settled');
    });

    it('a removal decision is checked against the ledger\'s own validator before it is kept: an item that names no ledger finding is refused (C1-F5)', () => {
      const reopened = critique(limited(), [{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]).ledger;
      const code = (items) => { try { RS.recordRemovalDecision(reopened, { path: 'a.md', items, klOp: 'kl-20261213T000000Z-000001' }, NOW, '0000aa'); } catch (err) { return err.reason; } return null; };
      const key = `ledger:${reopened.ledger_id}:G1-F1`;
      strictEqual(code([{ finding: 'G1-F1', key, k_id: 'K-1' }]), null);
      strictEqual(code([{ finding: 'F1', key: `ledger:${reopened.ledger_id}:F1`, k_id: 'K-1' }]), 'bad-removal');
      strictEqual(code([{ finding: 'G9-F9', key: `ledger:${reopened.ledger_id}:G9-F9`, k_id: 'K-1' }]), 'bad-removal');
      strictEqual(code([{ finding: 'G1-F1', key: `ledger:${'b'.repeat(16)}:G1-F1`, k_id: 'K-1' }]), 'bad-removal');
      strictEqual(code([{ finding: 'G1-F1', key, k_id: 'K-0' }]), 'bad-removal');
      strictEqual(code([]), 'bad-removal');
    });

    it('a removal on a ledger its validator refuses is refused whole, never written (m3)', () => {
      const reopened = critique(limited(), [{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]).ledger;
      const broken = structuredClone(reopened);
      broken.findings.find((f) => f.id === 'G1-F1').severity = 'SEVERE';
      throws(() => RS.recordRemovalDecision(broken, { path: 'a.md', items: [{ finding: 'G1-F1', key: `ledger:${reopened.ledger_id}:G1-F1`, k_id: 'K-1' }], klOp: 'kl-20261213T000000Z-000001' }, NOW, '0000aa'), (err) => err.reason === 'bad-removal');
    });

    it('a limit whose entry the section no longer holds as decided lapses: the finding opens, refine\'s work again (C1-F6)', () => {
      const ledger = limited();
      const out = RS.lapseLimits(ledger, [{ finding: 'G1-F1', reason: 'gone' }], LATER);
      const f = limitOf(out.ledger);
      strictEqual(f.disposition, 'open');
      strictEqual(RS.activeLimit(f), false);
      deepStrictEqual(f.history.at(-1), { generation: 1, verdict: 'not-judged', limit: 'lapsed', reason: 'gone' });
      deepStrictEqual(out.lapsed, [{ finding: 'G1-F1', k_id: 'K-1', path: 'a.md', reason: 'gone' }]);
      deepStrictEqual(RS.reviewStatus(out.ledger).carry, ['G1-F1', 'G1-F2']);
      RS.validateLedger(structuredClone(out.ledger), 'wf');
      // A finding that is no active limit is left as it is.
      deepStrictEqual(RS.lapseLimits(ledger, [{ finding: 'G1-F2', reason: 'x' }], LATER).lapsed, []);
    });

    it('the review status names each active limit\'s id, never a former one\'s whose reason a critique copied (C1-F11)', () => {
      const ledger = limited();
      strictEqual(RS.reviewStatus(ledger).findings.find((f) => f.id === 'G1-F1').limit, 'K-1');
      strictEqual(RS.reviewStatus(ledger).findings.find((f) => f.id === 'G1-F2').limit, undefined);
      const reason = limitOf(ledger).defer_reason;
      const reopened = critique(ledger, [{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]).ledger;
      const copied = critique(reopened, [{ id: 'G1-F1', defer: reason }]).ledger;
      const shown = RS.reviewStatus(copied).findings.find((f) => f.id === 'G1-F1');
      strictEqual(shown.defer_reason, reason);
      strictEqual(shown.limit, undefined);
    });

    it('a removal is decided and replayed only on the last closed critique with none open or unrecorded (item 5); a pending deferral keeps its entry', () => {
      const reopened = critique(limited(), [{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]).ledger;
      const key = `ledger:${reopened.ledger_id}:G1-F1`;
      const items = RS.limitRemovals(reopened, 'a.md', [{ key, k_id: 'K-1', decision: limitOf(reopened).known_limit.decision }]);
      const code = (fn) => { try { fn(); } catch (err) { return err.reason; } return null; };
      const open = RS.openGeneration(reopened, FIELDS, NOW).ledger;
      strictEqual(code(() => RS.recordRemovalDecision(open, { path: 'a.md', items, klOp: 'kl-20261213T000000Z-000001', entries: 0 }, NOW, '0000aa')), 'unclosed-critique');
      strictEqual(code(() => RS.recordRemovalDecision(reopened, { path: 'a.md', items, klOp: 'kl-20261213T000000Z-000001', entries: 9 }, NOW, '0000aa')), 'unrecorded-critique');
      const { ledger: recorded } = RS.recordRemovalDecision(reopened, { path: 'a.md', items, klOp: 'kl-20261213T000000Z-000001', entries: 0 }, NOW, '0000aa');
      ok(RS.limitRemovalStands(recorded, 'kl-20261213T000000Z-000001', 0));
      strictEqual(RS.limitRemovalStands(recorded, 'kl-20261213T000000Z-000001', 9), false, 'a critique ran unrecorded since');
      strictEqual(RS.limitRemovalStands(RS.openGeneration(recorded, FIELDS, NOW).ledger, 'kl-20261213T000000Z-000001', 0), false, 'a critique open since');
    });

    it('an older reader\'s leftover fields are no active limit: restated, the finding opens as any deferral would', () => {
      const ledger = limited();
      const f = limitOf(ledger);
      f.defer_reason = 'rewritten by an older close';
      strictEqual(RS.activeLimit(f), false);
      strictEqual(limitOf(critique(ledger, [{ id: 'G1-F1' }]).ledger).disposition, 'open');
    });
  });
}

// ---------------------------------------------------------------------------
// The writers under the workflow's lock, the replay, and the whole sequence
// (medium: a git checkout and a workflow, one persona; the units above hold
// every persona's library)

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t',
  GIT_AUTHOR_DATE: '2026-12-13T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-13T00:00:00Z',
  GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
};
for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name];
Object.assign(process.env, GIT_ENV);
const cleanEnv = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_'))),
  ...GIT_ENV,
});
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
const DOC_PATH = 'plan.md';
const DOC = '# Plan\n\nContext paragraph.\n\nDecision paragraph.\n\nConsequences.\n';
const tmpDirs = fileTmpDirs();

async function ledgerFixture(persona) {
  const P = personaInfo(persona);
  const state = await import(pathToFileURL(P.path('scripts/state.mjs')).href);
  const { runInCommandDirectory } = await import(pathToFileURL(P.path('scripts/lib/state-root.mjs')).href);
  const dir = tmpDirs(`${persona}-refine-cap-ledger-`);
  const top = join(dir, 'repo');
  mkdirSync(top);
  git(top, 'init', '-q', '-b', 'feat/doc');
  writeFileSync(join(top, DOC_PATH), '# Plan\n\nDraft.\n');
  git(top, 'add', '-A');
  git(top, 'commit', '-q', '-m', 'base');
  const base = git(top, 'rev-parse', 'HEAD').trim();
  writeFileSync(join(top, DOC_PATH), DOC);
  const { filePath } = await state.createWorkflow({
    repoRoot: top, verb: 'refine', host: 'claude',
    gitBaseline: { branch: 'feat/doc', head: base, status_digest: '' },
    originalRequest: 'refine-cap ledger', currentPhase: 'phase-0-bootstrap',
  });
  const run = async (fn) => JSON.parse(JSON.stringify(await runInCommandDirectory(top, fn)));
  const env = cleanEnv();
  // The workflow's refine-run record, written as the refine-run writer leaves
  // it (the test stands in for that writer).
  const setRuns = (doc) => {
    const { frontmatter, body } = state.parseWorkflowFile(readFileSync(filePath, 'utf8'));
    writeFileSync(filePath, state.assembleWorkflowFile({ ...frontmatter, refine_runs: JSON.stringify(doc) }, body));
  };
  setRuns(runsDoc(['rv-1']));
  // A pass opened in the refine run now, as refine-run-pass leaves it (M4).
  const RRm = await import(pathToFileURL(personaInfo(persona).path('scripts/lib/refine-runs.mjs')).href);
  const openPass = () => {
    const { frontmatter, body } = state.parseWorkflowFile(readFileSync(filePath, 'utf8'));
    const raw = RRm.openPass(frontmatter.refine_runs, { runId: RUN, now: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') }).raw;
    writeFileSync(filePath, state.assembleWorkflowFile({ ...frontmatter, refine_runs: raw }, body));
  };
  const ctx = {
    state, top, wf: filePath, env, ledger: null, setRuns, openPass,
    doc: () => readFileSync(join(top, DOC_PATH), 'utf8'),
    scope: async () => {
      const s = await run(() => state.openCritiqueScope({ workflowPath: filePath, repoRoot: top, env }));
      strictEqual(s.recorded, true, JSON.stringify(s));
      strictEqual(s.ledger_moved_aside, undefined);
      if (ctx.ledger !== null) strictEqual(s.ledger, ctx.ledger, 'the same ledger');
      ctx.ledger = s.ledger;
      return s;
    },
    close: (generation, findings) => run(() => state.closeCritiqueScope({ workflowPath: filePath, repoRoot: top, ledgerId: ctx.ledger, generation, input: { findings }, env })),
    // One critique, scope and close.
    critique: async (findings) => ctx.close((await ctx.scope()).generation, findings),
    status: () => run(() => state.readReviewStatus({ workflowPath: filePath })),
    // The refine run starts after the critique that fed it, as the refine-run
    // writer starts it (M5): its start is stamped now unless the test set it.
    propose: (proposal, opts = {}) => {
      if (opts.keepRuns !== true) {
        const { frontmatter, body } = state.parseWorkflowFile(readFileSync(filePath, 'utf8'));
        const doc = JSON.parse(frontmatter.refine_runs);
        doc.runs.at(-1).started_at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
        writeFileSync(filePath, state.assembleWorkflowFile({ ...frontmatter, refine_runs: JSON.stringify(doc) }, body));
      }
      return run(() => state.proposeLimits({ workflowPath: filePath, proposal, env: opts.env ?? env }));
    },
    write: (request, hooks = {}) => run(() => state.writeKnownLimits({ workflowPath: filePath, repoRoot: top, path: DOC_PATH, request, env, hooks })),
    defer: (decisionId, opId, opts = {}) => run(() => state.deferLimits({ workflowPath: filePath, repoRoot: top, decisionId, opId, env: opts.env ?? env })),
    // Every reconcile path leaves a ledger review-status reads (C1-F5).
    reconcile: async (hooks = {}, opts = {}) => {
      try {
        return await run(() => state.reconcileKnownLimits({ workflowPath: filePath, repoRoot: opts.repoRoot ?? top, env: opts.env ?? env, hooks, expect: opts.expect }));
      } finally {
        if (ctx.ledger !== null && opts.unreadable !== true) {
          const st = await ctx.status();
          ok(st.ledger === true ? st.ledger_id === ctx.ledger : st.reason !== 'unreadable-ledger', `the ledger still reads (m3): ${JSON.stringify(st).slice(0, 200)}`);
        }
      }
    },
    finding: async (id) => (await ctx.status()).findings.find((f) => f.id === id),
    ledgerFile: () => join(dirname(dirname(filePath)), 'reviews', readdirSync(join(dirname(dirname(filePath)), 'reviews')).find((f) => f.endsWith('.json'))),
  };
  return ctx;
}

const statementOf = (finding, again = false) => `The limit of ${finding}${again ? ', again' : ''}.`;
const proposalFor = (ctx, generation, findings, extra = {}, again = false) => ({
  ledger: ctx.ledger, generation, run: RUN, exit: 'b', evidence_attempt: 'rv-1', pass: 1,
  items: findings.map((finding) => ({ finding, path: DOC_PATH, severity: 'MAJOR', statement: statementOf(finding, again) })), ...extra,
});
const entryFor = (ctx, finding, again = false) => ({ ledger: { id: ctx.ledger, finding }, severity: 'MAJOR', statement: statementOf(finding, again), why: 'It does not change the verdict.', revisit: 'When it does.' });
const runIn = (ctx, fn) => import(pathToFileURL(personaInfo('founder').path('scripts/lib/state-root.mjs')).href).then((m) => m.runInCommandDirectory(ctx.top, fn));
const NEWF = (text, line = 5) => ({ id: 'NEW', severity: 'MAJOR', location: `${DOC_PATH}:${line}`, text });
const decisionsOf = (ctx) => JSON.parse(readFileSync(ctx.ledgerFile(), 'utf8')).limit_decisions.map((d) => [d.kind, d.state]);
// The workflow's known-limits record, as it stands.
const recordOf = (ctx) => JSON.parse(ctx.state.parseWorkflowFile(readFileSync(ctx.wf, 'utf8')).frontmatter.known_limits);
// A request written for refine-cap decision `decision` (C1-F1).
const forDecision = (decision, request) => ({ limit_decision: decision, ...request });
// Propose, write, defer: the limit's id.
async function deferThrough(ctx, generation, finding) {
  const p = await ctx.propose(proposalFor(ctx, generation, [finding]));
  const w = await ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, finding)] }));
  const d = await ctx.defer(p.decision.id, w.op);
  strictEqual(d.outcome, 'applied', JSON.stringify(d));
  return { decision: p.decision.id, op: w.op, id: w.assigned[0].id };
}

describe('founder: the refine-cap ledger writers and the K-4 sequence (medium)', () => {
  it('critique, propose, write, defer; restated it stays; reopened, reconcile removes it; deferred again, resolved, reconcile removes it', async () => {
    const ctx = await ledgerFixture('founder');
    const first = await ctx.critique([{ id: 'NEW', severity: 'MAJOR', location: `${DOC_PATH}:5`, text: 'the decision is ambiguous' }]);
    deepStrictEqual(first.carry, ['G1-F1']);
    strictEqual((await ctx.status()).ledger_id, ctx.ledger, 'review-status names its ledger');
    const k1 = await deferThrough(ctx, 1, 'G1-F1');
    strictEqual(k1.id, 'K-1');
    strictEqual((await ctx.finding('G1-F1')).disposition, 'deferred');
    ok(ctx.doc().includes('**K-1**'));
    // Restated: the document stays a document, the ledger the same, the
    // limit deferred.
    const restated = await ctx.critique([{ id: 'G1-F1', verdict: 'unresolved' }]);
    strictEqual(restated.converged, true);
    strictEqual((await ctx.finding('G1-F1')).disposition, 'deferred');
    deepStrictEqual((await ctx.reconcile()).removed, [], 'a restated limit is kept');
    ok(ctx.doc().includes('**K-1**'));
    // Reopened: open again, and the reconcile takes the entry out.
    const reopened = await ctx.critique([{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'fixing it moves the break-even past the threshold' } }]);
    deepStrictEqual(reopened.limits_reopened.map((r) => r.k_id), ['K-1']);
    deepStrictEqual(reopened.carry, ['G1-F1']);
    const rec = await ctx.reconcile();
    deepStrictEqual(rec.removed.map((r) => [r.path, r.ids]), [[DOC_PATH, ['K-1']]]);
    ok(!ctx.doc().includes('**K-1**'));
    deepStrictEqual((await ctx.reconcile()).removed, [], 'a rerun removes nothing');
    // Judged by a later critique, deferred again under a new decision (the
    // critique that reopened it protects it, C1-F10), then resolved: removed
    // too.
    await ctx.critique([{ id: 'G1-F1', verdict: 'unresolved' }]);
    const k2 = await deferThrough(ctx, 4, 'G1-F1');
    strictEqual(k2.id, 'K-2');
    const resolved = await ctx.critique([{ id: 'G1-F1', verdict: 'resolved' }]);
    deepStrictEqual(resolved.limits_resolved.map((r) => r.k_id), ['K-2']);
    deepStrictEqual((await ctx.reconcile()).removed.map((r) => r.ids), [['K-2']]);
    ok(!ctx.doc().includes('**K-2**'));
  });

  it('defer refuses a pending write, a decision the ledger does not hold, and withdraws a stale one, naming the ids to take out', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([{ id: 'NEW', severity: 'MAJOR', location: `${DOC_PATH}:5`, text: 'one' }, { id: 'NEW', severity: 'MAJOR', location: `${DOC_PATH}:7`, text: 'two' }]);
    const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    const again = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    strictEqual(again.decision.id, p.decision.id, 'the same proposal again');
    // A write the interruption left pending.
    await rejects(ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1')] }), { afterRecord: () => { throw new Error('stopped'); } }), /stopped/);
    const pendingOp = recordOf(ctx).ops.find((o) => o.state === 'pending').id;
    await rejects(ctx.defer(p.decision.id, pendingOp), /pending/);
    const w = await ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1')] }));
    strictEqual(w.replayed.length, 1);
    // Another decision's id names nothing of this write (C1-F7).
    await rejects(ctx.defer('ld-20261213T000000Z-ffffff', pendingOp), /not in this review ledger.*holds no entry of this write/s);
    // A critique closed since the decision: withdrawn, never applied.
    await ctx.critique([{ id: 'G1-F1', verdict: 'unresolved' }, { id: 'G1-F2', verdict: 'unresolved' }]);
    const stale = await ctx.defer(p.decision.id, pendingOp);
    strictEqual(stale.outcome, 'withdrawn');
    deepStrictEqual(stale.take_out, ['K-1']);
    strictEqual((await ctx.finding('G1-F1')).disposition, 'open');
    await rejects(ctx.defer(p.decision.id, pendingOp), /withdrawn/);
  });

  it('an interrupted removal whose ledger was replaced is withdrawn on replay, never applied; one written but not acknowledged is acknowledged', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([{ id: 'NEW', severity: 'MAJOR', location: `${DOC_PATH}:5`, text: 'one' }]);
    await deferThrough(ctx, 1, 'G1-F1');
    await ctx.critique([{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]);
    await rejects(ctx.reconcile({ afterRecord: () => { throw new Error('stopped'); } }), /stopped/);
    // The ledger replaced (moved aside), then an unrelated write.
    const { renameSync } = await import('node:fs');
    renameSync(ctx.ledgerFile(), `${ctx.ledgerFile()}.superseded-1`);
    await rejects(ctx.write({ label: 'Limits' }), /withdrawn/);
    ok(ctx.doc().includes('**K-1**'), 'the stale removal was not applied');
    strictEqual((await ctx.write({ label: 'Limits' })).changed, true, 'the next write goes through');

    const two = await ledgerFixture('founder');
    await two.critique([{ id: 'NEW', severity: 'MAJOR', location: `${DOC_PATH}:5`, text: 'one' }]);
    await deferThrough(two, 1, 'G1-F1');
    await two.critique([{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]);
    await rejects(two.reconcile({ afterFileWrite: () => { throw new Error('stopped'); } }), /stopped/);
    ok(!two.doc().includes('**K-1**'), 'written');
    const replay = await two.reconcile();
    strictEqual(replay.replayed.length, 1, 'acknowledged');
    deepStrictEqual(replay.removed, []);
    const { ledger } = JSON.parse(JSON.stringify({ ledger: JSON.parse(readFileSync(two.ledgerFile(), 'utf8')) }));
    deepStrictEqual(ledger.limit_decisions.map((d) => [d.kind, d.state]), [['defer', 'applied'], ['remove', 'applied']]);
  });

  it('the evidence and the entry bind the deferral: a refused proposal; a later write, a MINOR or reworded entry refuses it; a pass settled since withdraws it (items 1, 2)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one'), NEWF('two', 7)]);
    await rejects(ctx.propose(proposalFor(ctx, 1, ['G1-F1'], { run: 'rr-20261213T000000Z-000000' })), /no-such-run/);
    await rejects(ctx.propose(proposalFor(ctx, 1, ['G1-F1'], { pass: 88 })), /no-such-pass/);
    await rejects(ctx.propose(proposalFor(ctx, 1, ['G1-F1'], { exit: 'c' })), /bad-exit/);
    const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    // A write for the decision holds its entries as decided, or is refused
    // with nothing written (C1-F2).
    const before = ctx.doc();
    await rejects(ctx.write(forDecision(p.decision.id, { upsert: [{ ...entryFor(ctx, 'G1-F1'), severity: 'MINOR' }] })), /not as decision .* decided it.*nothing was written/s);
    await rejects(ctx.write(forDecision(p.decision.id, { upsert: [{ ...entryFor(ctx, 'G1-F1'), statement: 'Another statement.' }] })), /not as decision .* decided it.*nothing was written/s);
    strictEqual(ctx.doc(), before);
    const w1 = await ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1')] }));
    const w2 = await ctx.write({ upsert: [{ ...entryFor(ctx, 'G1-F1'), severity: 'MINOR' }] });
    await rejects(ctx.defer(p.decision.id, w1.op), /written since by/);
    await rejects(ctx.defer(p.decision.id, w2.op), /carries no refine-cap decision|is not the write of decision/);
    const w4 = await ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1')] }));
    // Edited by hand since its write: the section no longer holds it as
    // decided.
    const written = ctx.doc();
    writeFileSync(join(ctx.top, DOC_PATH), written.replace('- **K-1** (MAJOR) ', '- **K-1** (MINOR) '));
    await rejects(ctx.defer(p.decision.id, w4.op), /MINOR in the section/);
    writeFileSync(join(ctx.top, DOC_PATH), written.replace(statementOf('G1-F1'), 'Reworded by hand.'));
    await rejects(ctx.defer(p.decision.id, w4.op), /statement in the section is not the decision's/);
    writeFileSync(join(ctx.top, DOC_PATH), written);
    strictEqual((await ctx.finding('G1-F1')).disposition, 'open', 'nothing deferred');
    // A pass settled since the decision: its evidence is no longer the latest.
    ctx.setRuns(runsDoc(['rv-1', 'rv-2']));
    const stale = await ctx.defer(p.decision.id, w4.op);
    strictEqual(stale.outcome, 'withdrawn');
    strictEqual(stale.reason, 'superseded-pass');
    deepStrictEqual(stale.take_out, ['K-1']);
    strictEqual((await ctx.finding('G1-F1')).disposition, 'open');
  });

  it('with no pass settled, the evidence is the critique attempt that fed the run, as the review record lists it (C1-F3)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    ctx.setRuns(runsDoc([]));
    const started = new Date(Date.now() + 2000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    ctx.setRuns(runsDoc([], { started }));
    const attempt = (id, registered, completed) => runIn(ctx, () => ctx.state.recordReviewAttempt({
      workflowPath: ctx.wf, env: ctx.env, now: new Date(completed),
      attempt: { id, phase: 'critique', type: 'review', state: 'closed', outcome: 'concerns', run_id: id, tree: null, tree_reason: 'not-isolated', registered_at: registered },
    }));
    await attempt('cr-1', '2026-12-12T23:00:00Z', '2026-12-12T23:30:00Z');
    // Begun before the run, its synthesis completed after the run started (M5).
    await attempt('cr-pending', '2026-12-12T23:40:00Z', '2099-01-01T00:00:00Z');
    await attempt('cr-late', '2099-01-01T01:00:00Z', '2099-01-01T02:00:00Z');
    const none = (extra) => proposalFor(ctx, 1, ['G1-F1'], { pass: null, ...extra });
    await rejects(ctx.propose(none({ evidence_attempt: 'cr-late' }), { keepRuns: true }), /evidence-mismatch/);
    await rejects(ctx.propose(none({ evidence_attempt: 'cr-pending' }), { keepRuns: true }), /evidence-mismatch/);
    await rejects(ctx.propose(none({ evidence_attempt: 'made-up' }), { keepRuns: true }), /evidence-mismatch/);
    const p = await ctx.propose(none({ evidence_attempt: 'cr-1' }), { keepRuns: true });
    strictEqual(p.decision.evidence_attempt, 'cr-1');
    // A later synthesis completed before the run started is the one that fed
    // it, whether or not its record names when it was registered (verify #4).
    await attempt('cr-unregistered', undefined, '2026-12-12T23:45:00Z');
    await rejects(ctx.propose(none({ evidence_attempt: 'cr-1' }), { keepRuns: true }), /evidence-mismatch/);
    strictEqual((await ctx.propose(none({ evidence_attempt: 'cr-unregistered' }), { keepRuns: true })).decision.evidence_attempt, 'cr-unregistered');
    const { frontmatter, body } = ctx.state.parseWorkflowFile(readFileSync(ctx.wf, 'utf8'));
    writeFileSync(ctx.wf, ctx.state.assembleWorkflowFile({ ...frontmatter, review_attempts: 'not json' }, body));
    await rejects(ctx.propose(none({ evidence_attempt: 'cr-unregistered' }), { keepRuns: true }), /critiques-unreadable/);
  });

  it('a deferral is applied only by a write that carries its decision id: a plain write of the same keys recovers nothing (C1-F1)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    const plain = await ctx.write({ upsert: [entryFor(ctx, 'G1-F1')] });
    await rejects(ctx.defer(p.decision.id, plain.op), /carries no refine-cap decision/);
    // The reconcile infers no decision from the keys and times.
    const r = await ctx.reconcile();
    deepStrictEqual(r.deferrals, []);
    deepStrictEqual(r.removed, [], 'a plain entry is no refine-cap write');
    strictEqual((await ctx.finding('G1-F1')).disposition, 'open');
    deepStrictEqual(decisionsOf(ctx), [['defer', 'pending']]);
    // A write naming a decision that is not pending on this document is
    // refused, nothing written.
    await rejects(ctx.write(forDecision('ld-20261213T000000Z-ffffff', { upsert: [entryFor(ctx, 'G1-F1')] })), /no pending refine-cap decision.*nothing was written/s);
    strictEqual(recordOf(ctx).ops.every((o) => o.limit_decision === undefined), true);
    const w = await ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1')] }));
    strictEqual(recordOf(ctx).ops.find((o) => o.id === w.op).limit_decision, p.decision.id);
    strictEqual((await ctx.defer(p.decision.id, w.op)).outcome, 'applied');
  });

  it('a replay judges every assignment of a decision\'s write: an update for a decision no longer standing is withdrawn; a write never replaces an accepted entry (C1-F2)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    await ctx.write({ upsert: [{ ...entryFor(ctx, 'G1-F1'), statement: 'A draft limit.' }] });
    const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    await rejects(ctx.write(forDecision(p.decision.id, { upsert: [{ id: 'K-1', ...entryFor(ctx, 'G1-F1') }] }), { afterRecord: () => { throw new Error('stopped'); } }), /stopped/);
    const op = recordOf(ctx).ops.find((o) => o.state === 'pending');
    deepStrictEqual(op.assigned.map((a) => [a.id, a.new]), [['K-1', false]], 'an update, no new entry');
    await ctx.critique([{ id: 'G1-F1', verdict: 'unresolved' }]);
    const r = await ctx.reconcile();
    ok(/no longer stands \(stale-generation\)/.test(r.withdrawn ?? ''), JSON.stringify(r));
    ok(ctx.doc().includes('A draft limit.'), 'the update was not made');

    const two = await ledgerFixture('founder');
    await two.critique([NEWF('one')]);
    const { frontmatter, body } = two.state.parseWorkflowFile(readFileSync(two.wf, 'utf8'));
    writeFileSync(two.wf, two.state.assembleWorkflowFile(frontmatter, `${body}\n### Owner gate resolved: critique-cap at 2026-12-13T00:00:00Z\n\nAccepted.\n`));
    const accepted = { ledger: { id: two.ledger, finding: 'G1-F1' }, severity: 'MAJOR', accepted: true, statement: 'Accepted by the owner.', effect: 'None.', gate: 'critique-cap', decision: '2026-12-13T00:00:00Z', revisit: 'r' };
    await two.write({ upsert: [accepted] });
    const p2 = await two.propose(proposalFor(two, 1, ['G1-F1']));
    const held = two.doc();
    await rejects(two.write(forDecision(p2.decision.id, { upsert: [{ id: 'K-1', ...entryFor(two, 'G1-F1') }] })), /accepted.*nothing was written/s);
    strictEqual(two.doc(), held, 'the owner\'s entry stays');
  });

  it('reconcile removes only an entry a refine-cap decision wrote: never a MINOR or already-deferred entry its write listed (C1-F4)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one'), NEWF('two', 7)]);
    await ctx.critique([{ id: 'G1-F1', verdict: 'unresolved' }, { id: 'G1-F2', defer: 'a rare path only' }]);
    const p = await ctx.propose(proposalFor(ctx, 2, ['G1-F1', 'G1-F2']));
    deepStrictEqual(p.classification.map((c) => [c.finding, c.outcome, c.reason]), [['G1-F1', 'defer', null], ['G1-F2', 'unchanged', 'already-deferred']]);
    const w = await ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1'), entryFor(ctx, 'G1-F2')] }));
    strictEqual((await ctx.defer(p.decision.id, w.op)).outcome, 'applied');
    deepStrictEqual((await ctx.reconcile()).removed, [], 'the critique\'s own deferral G1-F2 keeps its entry');
    ok(ctx.doc().includes('**K-2**'));

    const two = await ledgerFixture('founder');
    await two.critique([NEWF('major one'), { id: 'NEW', severity: 'MINOR', location: `${DOC_PATH}:7`, text: 'minor two' }]);
    const p2 = await two.propose({ ...proposalFor(two, 1, ['G1-F1']), items: [
      { finding: 'G1-F1', path: DOC_PATH, severity: 'MAJOR', statement: statementOf('G1-F1') },
      { finding: 'G1-F2', path: DOC_PATH, severity: 'MINOR', statement: statementOf('G1-F2') }] });
    const w2 = await two.write(forDecision(p2.decision.id, { upsert: [entryFor(two, 'G1-F1'), { ...entryFor(two, 'G1-F2'), severity: 'MINOR' }] }));
    strictEqual((await two.defer(p2.decision.id, w2.op)).outcome, 'applied');
    deepStrictEqual((await two.reconcile()).removed, [], 'a MINOR entry is no refine-cap limit');
    ok(two.doc().includes('**K-2**'));
    // Reopened, only the decided entry leaves (the mixed write judged per item).
    await two.critique([{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }, { id: 'G1-F2', verdict: 'unresolved' }]);
    deepStrictEqual((await two.reconcile()).removed.map((r) => r.ids), [['K-1']]);
    ok(two.doc().includes('**K-2**') && !two.doc().includes('**K-1**'));
  });

  it('an active limit whose entry the section no longer holds as decided lapses: reopened to refine, reported, the CLI exits non-zero (C1-F6)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    const k = await deferThrough(ctx, 1, 'G1-F1');
    const written = ctx.doc();
    writeFileSync(join(ctx.top, DOC_PATH), written.replace(statementOf('G1-F1'), 'Reworded by hand.'));
    const again = await ctx.defer(k.decision, k.op);
    strictEqual(again.outcome, 'lapsed');
    deepStrictEqual(again.lapsed.map((l) => [l.finding, l.k_id]), [['G1-F1', 'K-1']]);
    strictEqual((await ctx.finding('G1-F1')).disposition, 'open');

    const two = await ledgerFixture('founder');
    await two.critique([NEWF('one')]);
    await deferThrough(two, 1, 'G1-F1');
    writeFileSync(join(two.top, DOC_PATH), DOC);
    const r = await two.reconcile();
    deepStrictEqual(r.lapsed.map((l) => [l.finding, l.k_id, l.path]), [['G1-F1', 'K-1', DOC_PATH]]);
    strictEqual((await two.finding('G1-F1')).disposition, 'open');
    deepStrictEqual((await two.status()).carry, ['G1-F1']);
    deepStrictEqual((await two.reconcile()).lapsed, [], 'reported once');

    const three = await ledgerFixture('founder');
    await three.critique([NEWF('one')]);
    await deferThrough(three, 1, 'G1-F1');
    writeFileSync(join(three.top, DOC_PATH), DOC);
    const STATE = personaInfo('founder').path('scripts/state.mjs');
    const cli = spawnSync(process.execPath, [STATE, 'known-limits-reconcile', '--workflow-path', three.wf, '--repo-root', three.top], { cwd: three.top, encoding: 'utf8', env: three.env });
    strictEqual(cli.status, 1, cli.stderr);
    deepStrictEqual(JSON.parse(cli.stdout).lapsed.map((l) => l.k_id), ['K-1']);
  });

  it('reconcile is bound to the ledger the close named and fails on one it cannot read or that was replaced (C1-F8); with nothing recorded it needs no checkout (C1-F13)', async () => {
    const ctx = await ledgerFixture('founder');
    // No known-limits record and nothing to do: the checkout is not read.
    await ctx.critique([NEWF('one')]);
    const elsewhere = join(dirname(ctx.top), 'elsewhere');
    mkdirSync(elsewhere);
    deepStrictEqual((await ctx.reconcile({}, { repoRoot: elsewhere })).removed, []);
    const expect = { ledger: ctx.ledger, generation: 1 };
    deepStrictEqual((await ctx.reconcile({}, { expect })).failed, []);
    await rejects(ctx.reconcile({}, { expect: { ledger: 'a'.repeat(16), generation: 1 } }), /not the ledger the close named/);
    await rejects(ctx.reconcile({}, { expect: { ledger: ctx.ledger, generation: 2 } }), /not the generation the close named/);
    const { renameSync } = await import('node:fs');
    const file = ctx.ledgerFile();
    renameSync(file, `${file}.superseded-1`);
    await rejects(ctx.reconcile({}, { expect, unreadable: true }), /no review ledger/);
    writeFileSync(file, '{"not": "a ledger"}\n');
    await rejects(ctx.reconcile({}, { unreadable: true }), /cannot be read/);
    const STATE = personaInfo('founder').path('scripts/state.mjs');
    const cli = spawnSync(process.execPath, [STATE, 'known-limits-reconcile', '--workflow-path', ctx.wf, '--repo-root', ctx.top, '--ledger', ctx.ledger, '--generation', '1'], { cwd: ctx.top, encoding: 'utf8', env: ctx.env });
    strictEqual(cli.status, 1, cli.stderr);
  });

  it('take_out\'s guards each keep their entry alone: a later write, an owner\'s acceptance, an active replacement (C1-F15)', async () => {
    // The last write: rewritten by a plain write since, the entry is that
    // write's.
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    const w1 = await ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1')] }));
    await ctx.write({ upsert: [{ id: 'K-1', ...entryFor(ctx, 'G1-F1'), statement: 'Rewritten by the author.' }] });
    await rejects(ctx.defer(p.decision.id, w1.op), (err) => /written since by/.test(err.message) && /holds no entry of this write/.test(err.message));

    // The owner's acceptance: an entry accepted by hand since its write is
    // neither deferred nor taken out.
    const two = await ledgerFixture('founder');
    await two.critique([NEWF('one')]);
    const { frontmatter, body } = two.state.parseWorkflowFile(readFileSync(two.wf, 'utf8'));
    writeFileSync(two.wf, two.state.assembleWorkflowFile(frontmatter, `${body}\n### Owner gate resolved: critique-cap at 2026-12-13T00:00:00Z\n\nAccepted.\n`));
    const p2 = await two.propose(proposalFor(two, 1, ['G1-F1']));
    const w2 = await two.write(forDecision(p2.decision.id, { upsert: [entryFor(two, 'G1-F1')] }));
    writeFileSync(join(two.top, DOC_PATH), two.doc().replace('- **K-1** (MAJOR) ', '- **K-1** (MAJOR, accepted) ')
      .replace(/ {2}- Why it does not change the verdict: .*\n/, '  - Effect on the verdict: None.\n  - Accepted at: critique-cap, owner decision of 2026-12-13T00:00:00Z\n'));
    await rejects(two.defer(p2.decision.id, w2.op), (err) => /accepted at an owner gate/.test(err.message) && /holds no entry of this write/.test(err.message));
    strictEqual((await two.finding('G1-F1')).disposition, 'open');

    // The active replacement: a decision applied since carries the entry,
    // its write dropped from the record as the record's bound drops it.
    const three = await ledgerFixture('founder');
    await three.critique([NEWF('one')]);
    const p3 = await three.propose(proposalFor(three, 1, ['G1-F1']));
    const w3 = await three.write(forDecision(p3.decision.id, { upsert: [entryFor(three, 'G1-F1')] }));
    await three.critique([{ id: 'G1-F1', verdict: 'unresolved' }]);
    strictEqual((await three.defer(p3.decision.id, w3.op)).outcome, 'withdrawn');
    const p4 = await three.propose(proposalFor(three, 2, ['G1-F1'], {}, true));
    const w4 = await three.write(forDecision(p4.decision.id, { upsert: [entryFor(three, 'G1-F1', true)] }));
    strictEqual((await three.defer(p4.decision.id, w4.op)).outcome, 'applied');
    const { frontmatter: fm3, body: body3 } = three.state.parseWorkflowFile(readFileSync(three.wf, 'utf8'));
    const rec = JSON.parse(fm3.known_limits);
    rec.ops = rec.ops.filter((o) => o.id !== w4.op);
    rec.dropped = (rec.dropped ?? 0) + 1;
    writeFileSync(three.wf, three.state.assembleWorkflowFile({ ...fm3, known_limits: JSON.stringify(rec) }, body3));
    await rejects(three.defer(p3.decision.id, w3.op), (err) => /withdrawn/.test(err.message) && /holds no entry of this write/.test(err.message));
    ok(three.doc().includes('**K-1**'));
  });

  it('a deferral refused because a record cannot be read names nothing to take out: the reconcile would not withdraw its decision either (m2)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    const w = await ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1')] }));
    const { frontmatter, body } = ctx.state.parseWorkflowFile(readFileSync(ctx.wf, 'utf8'));
    writeFileSync(ctx.wf, ctx.state.assembleWorkflowFile({ ...frontmatter, refine_runs: '{"v": 1, "runs": 7}' }, body));
    await rejects(ctx.defer(p.decision.id, w.op), (err) => /runs-unreadable/.test(err.message) && /holds no entry of this write/.test(err.message));
    deepStrictEqual(decisionsOf(ctx), [['defer', 'pending']]);
  });

  it('a write that lists a decision\'s entry unchanged beside a new one is no later write of it: the pending deferral is applied, by defer and by the reconcile (#3)', async () => {
    for (const via of ['defer', 'reconcile']) {
      const ctx = await ledgerFixture('founder');
      await ctx.critique([NEWF('one')]);
      const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
      const w = await ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1')] }));
      await ctx.write({ upsert: [{ id: 'K-1', ...entryFor(ctx, 'G1-F1') }, { key: 'finding:M1', severity: 'MINOR', statement: 'A minor one.', why: 'Small.', revisit: 'Later.' }] });
      if (via === 'defer') strictEqual((await ctx.defer(p.decision.id, w.op)).outcome, 'applied');
      else deepStrictEqual((await ctx.reconcile()).deferrals.map((d) => d.outcome), ['applied']);
      strictEqual((await ctx.finding('G1-F1')).disposition, 'deferred');
      ok(ctx.doc().includes('**K-1**'));
    }
  });

  it('take_out follows the write recovery would judge: a refusal of an earlier write names nothing the decision\'s latest write still applies (#5)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    const w1 = await ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1')] }));
    writeFileSync(join(ctx.top, DOC_PATH), ctx.doc().replace(statementOf('G1-F1'), 'Reworded by the author.'));
    const w2 = await ctx.write(forDecision(p.decision.id, { upsert: [{ id: 'K-1', ...entryFor(ctx, 'G1-F1') }] }));
    ok(w2.op !== w1.op);
    await rejects(ctx.defer(p.decision.id, w1.op), (err) => /written since/.test(err.message) && /holds no entry of this write/.test(err.message));
    deepStrictEqual((await ctx.reconcile()).deferrals.map((d) => [d.op, d.outcome]), [[w2.op, 'applied']]);
    ok(ctx.doc().includes('**K-1**'));
  });

  it('a rewritten entry fails its own removal and no other: another limit of that path still lapses (#7)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one'), NEWF('two', 7)]);
    await deferThrough(ctx, 1, 'G1-F1');
    await deferThrough(ctx, 1, 'G1-F2');
    writeFileSync(join(ctx.top, DOC_PATH), ctx.doc().replace(statementOf('G1-F1'), 'Reworded one.').replace(statementOf('G1-F2'), 'Reworded two.'));
    // The first lapses on its rewrite, then its removal is refused; the second
    // lapses beside it.
    const first = await ctx.reconcile();
    deepStrictEqual(first.lapsed.map((l) => l.k_id).sort(), ['K-1', 'K-2']);
    const two = await ledgerFixture('founder');
    await two.critique([NEWF('one'), NEWF('two', 7)]);
    await deferThrough(two, 1, 'G1-F1');
    await deferThrough(two, 1, 'G1-F2');
    await two.critique([{ id: 'G1-F1', verdict: 'resolved' }]);
    writeFileSync(join(two.top, DOC_PATH), two.doc().replace(statementOf('G1-F1'), 'Reworded one.').replace(statementOf('G1-F2'), 'Reworded two.'));
    const r = await two.reconcile();
    deepStrictEqual(r.failed.map((f) => f.path), [DOC_PATH]);
    deepStrictEqual(r.lapsed.map((l) => l.k_id), ['K-2'], 'the second limit is still checked');
    strictEqual((await two.finding('G1-F2')).disposition, 'open');
  });

  it('a reopened or resolved limit shows no deferral reason, in the status and in the next scope (#10)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one'), NEWF('two', 7)]);
    await deferThrough(ctx, 1, 'G1-F1');
    await deferThrough(ctx, 1, 'G1-F2');
    // The ledger's own field (verify #11): set by the deferral, gone once the
    // limit is reopened or resolved.
    const deferredIn = (id) => JSON.parse(readFileSync(ctx.ledgerFile(), 'utf8')).findings.find((f) => f.id === id).deferred_in;
    for (const id of ['G1-F1', 'G1-F2']) strictEqual(deferredIn(id), 1, id);
    await ctx.critique([{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }, { id: 'G1-F2', verdict: 'resolved' }]);
    for (const id of ['G1-F1', 'G1-F2']) strictEqual(deferredIn(id), undefined, id);
    await ctx.reconcile();
    for (const id of ['G1-F1', 'G1-F2']) {
      strictEqual((await ctx.finding(id)).defer_reason, undefined, id);
      strictEqual(deferredIn(id), undefined, id);
    }
  });

  it('a pass opened between the proposal and the write refuses the write, and one opened before an interrupted write\'s replay withdraws it (#12)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    ctx.openPass();
    await rejects(ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1')] })), /pass-open/);
    ok(!ctx.doc().includes('**K-1**'));

    const two = await ledgerFixture('founder');
    await two.critique([NEWF('one')]);
    const p2 = await two.propose(proposalFor(two, 1, ['G1-F1']));
    await rejects(two.write(forDecision(p2.decision.id, { upsert: [entryFor(two, 'G1-F1')] }), { afterRecord: () => { throw new Error('stopped'); } }), /stopped/);
    two.openPass();
    await rejects(two.write({ label: 'Limits' }), (err) => /withdrawn/.test(err.message) && /pass-open/.test(err.message));
    ok(!two.doc().includes('**K-1**'));
  });

  // A known limit (ADR-0073 history, S5): eviction is oldest first, so one
  // later write past the byte bound drops a decision's write, and the entry it
  // wrote is no longer the reconcile's to remove.
  it('a later write that pushes the record past its byte bound drops a decision\'s write: its entry stays, the reconcile removes nothing (#6, a stated limit)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    await deferThrough(ctx, 1, 'G1-F1');
    const long = (n) => `${'Ünïcödé text that runs long. '.repeat(32)}${n}`;
    for (let n = 1; n <= 7; n += 1) await ctx.write({ upsert: [{ key: `finding:M${n}`, severity: 'MINOR', statement: long(n), why: long(n), revisit: 'Later.' }] });
    await ctx.write({ label: 'Limits' });
    ok(recordOf(ctx).dropped > 0, 'the record dropped operations');
    ok(!recordOf(ctx).ops.some((o) => o.limit_decision !== undefined), 'the decision\'s write was dropped');
    await ctx.critique([{ id: 'G1-F1', verdict: 'resolved' }]);
    deepStrictEqual((await ctx.reconcile()).removed, []);
    ok(ctx.doc().includes('**K-1**'), 'the entry stays, for the owner to take out');
  });

  it('take_out names only the entries its own write changed: never a later decision\'s rewrite of the same key (C1-F15, M2)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    const p1 = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    const w1 = await ctx.write(forDecision(p1.decision.id, { upsert: [entryFor(ctx, 'G1-F1')] }));
    await ctx.critique([{ id: 'G1-F1', verdict: 'unresolved' }]);
    strictEqual((await ctx.defer(p1.decision.id, w1.op)).outcome, 'withdrawn');
    const p2 = await ctx.propose(proposalFor(ctx, 2, ['G1-F1'], {}, true));
    const w2 = await ctx.write(forDecision(p2.decision.id, { upsert: [entryFor(ctx, 'G1-F1', true)] }));
    strictEqual((await ctx.defer(p2.decision.id, w2.op)).outcome, 'applied');
    await ctx.critique([{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]);
    // K-1 is the second decision's text now: the first names nothing.
    await rejects(ctx.defer(p1.decision.id, w1.op), (err) => /withdrawn/.test(err.message) && /holds no entry of this write/.test(err.message));
    deepStrictEqual((await ctx.reconcile()).removed.map((r) => r.ids), [['K-1']], 'the reconcile takes it out as the second decision\'s');
  });

  it('ownership is per entry: a decision\'s write that binds an unchanged entry beside a new one neither takes it out nor removes it; an unchanged entry it lists keeps its own decision (M2)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one'), { id: 'NEW', severity: 'MINOR', location: `${DOC_PATH}:7`, text: 'minor two' }]);
    await ctx.write({ upsert: [entryFor(ctx, 'G1-F1')] });
    const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    const w = await ctx.write(forDecision(p.decision.id, { upsert: [{ id: 'K-1', ...entryFor(ctx, 'G1-F1') }, { ...entryFor(ctx, 'G1-F2'), severity: 'MINOR' }] }));
    deepStrictEqual(w.assigned.map((a) => a.id), ['K-1', 'K-2']);
    await ctx.critique([{ id: 'G1-F1', verdict: 'unresolved' }, { id: 'G1-F2', verdict: 'unresolved' }]);
    const stale = await ctx.defer(p.decision.id, w.op);
    strictEqual(stale.outcome, 'withdrawn');
    deepStrictEqual(stale.take_out, [], 'K-1 was only bound');
    deepStrictEqual((await ctx.reconcile()).removed, []);
    ok(ctx.doc().includes('**K-1**'));

    const two = await ledgerFixture('founder');
    await two.critique([NEWF('one'), NEWF('two', 7)]);
    const a = await deferThrough(two, 1, 'G1-F1');
    const pb = await two.propose(proposalFor(two, 1, ['G1-F2']));
    const wb = await two.write(forDecision(pb.decision.id, { upsert: [{ id: a.id, ...entryFor(two, 'G1-F1') }, entryFor(two, 'G1-F2')] }));
    strictEqual((await two.defer(pb.decision.id, wb.op)).outcome, 'applied');
    await two.critique([{ id: 'G1-F1', verdict: 'resolved' }, { id: 'G1-F2', verdict: 'unresolved' }]);
    deepStrictEqual((await two.reconcile()).removed.map((r) => r.ids), [['K-1']], 'K-1 stays the first decision\'s, resolved');
  });

  it('an entry rewritten by hand is never removed: the lapse is reported, then the removal fails (M3)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    await deferThrough(ctx, 1, 'G1-F1');
    writeFileSync(join(ctx.top, DOC_PATH), ctx.doc().replace(statementOf('G1-F1'), 'Reworded by the author.'));
    deepStrictEqual((await ctx.reconcile()).lapsed.map((l) => l.k_id), ['K-1']);
    const r = await ctx.reconcile();
    deepStrictEqual(r.removed, []);
    deepStrictEqual(r.failed.map((f) => f.path), [DOC_PATH]);
    ok(/rewritten/.test(r.failed[0].reason), r.failed[0].reason);
    ok(ctx.doc().includes('Reworded by the author.'));

    // A pending decision's entry rewritten: withdrawn, not deleted.
    const two = await ledgerFixture('founder');
    await two.critique([NEWF('one')]);
    const p = await two.propose(proposalFor(two, 1, ['G1-F1']));
    await two.write(forDecision(p.decision.id, { upsert: [entryFor(two, 'G1-F1')] }));
    writeFileSync(join(two.top, DOC_PATH), two.doc().replace(statementOf('G1-F1'), 'Reworded by the author.'));
    const r2 = await two.reconcile();
    deepStrictEqual(r2.removed, []);
    ok(two.doc().includes('Reworded by the author.'));
  });

  it('a bound reconcile whose removal is held exits non-zero (M7)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    await deferThrough(ctx, 1, 'G1-F1');
    await ctx.critique([{ id: 'G1-F1', verdict: 'resolved' }]);
    await ctx.scope();
    const STATE = personaInfo('founder').path('scripts/state.mjs');
    const cli = spawnSync(process.execPath, [STATE, 'known-limits-reconcile', '--workflow-path', ctx.wf, '--repo-root', ctx.top, '--ledger', ctx.ledger, '--generation', '2'], { cwd: ctx.top, encoding: 'utf8', env: ctx.env });
    strictEqual(cli.status, 1, cli.stderr);
    strictEqual(JSON.parse(cli.stdout).removals_held, 'unclosed-critique');
    ok(ctx.doc().includes('**K-1**'));
  });

  it('an ordinary removal of a ledger-keyed entry, interrupted, is completed by the next write (m1)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    await ctx.write({ upsert: [entryFor(ctx, 'G1-F1')] });
    await rejects(ctx.write({ remove: ['K-1'] }, { afterRecord: () => { throw new Error('stopped'); } }), /stopped/);
    const w = await ctx.write({ label: 'Limits' });
    deepStrictEqual(w.replayed.map((r) => r.from), ['before']);
    ok(!ctx.doc().includes('**K-1**'));
  });

  it('reconcile lists a document it cannot read as failed, and the CLI exits non-zero (item 3)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    await deferThrough(ctx, 1, 'G1-F1');
    await ctx.critique([{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]);
    writeFileSync(join(ctx.top, DOC_PATH), `${ctx.doc()}\nA paragraph after the section.\n`);
    const r = await ctx.reconcile();
    deepStrictEqual(r.removed, []);
    deepStrictEqual(r.failed.map((f) => f.path), [DOC_PATH]);
    ok(/closing section/.test(r.failed[0].reason), r.failed[0].reason);
    const STATE = personaInfo('founder').path('scripts/state.mjs');
    const cli = spawnSync(process.execPath, [STATE, 'known-limits-reconcile', '--workflow-path', ctx.wf, '--repo-root', ctx.top], { cwd: ctx.top, encoding: 'utf8', env: ctx.env });
    strictEqual(cli.status, 1, cli.stderr);
    deepStrictEqual(JSON.parse(cli.stdout).failed.map((f) => f.path), [DOC_PATH]);
  });

  it('reconcile judges an interrupted addition\'s decision before replaying it, and recovers each pending deferral: applied while it stands, withdrawn and taken out when not (item 4)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one'), NEWF('two', 7)]);
    const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    await rejects(ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1')] }), { afterRecord: () => { throw new Error('stopped'); } }), /stopped/);
    await ctx.critique([{ id: 'G1-F1', verdict: 'resolved' }, { id: 'G1-F2', verdict: 'unresolved' }]);
    const r = await ctx.reconcile();
    ok(/no longer stands \(stale-generation\)/.test(r.withdrawn), r.withdrawn);
    ok(!ctx.doc().includes('**K-1**'), 'the stale entry was not written');
    deepStrictEqual(r.deferrals, [{ decision: p.decision.id, op: null, outcome: 'withdrawn', reason: 'stale-generation' }]);
    deepStrictEqual(decisionsOf(ctx), [['defer', 'withdrawn']]);

    const two = await ledgerFixture('founder');
    await two.critique([NEWF('one')]);
    const p2 = await two.propose(proposalFor(two, 1, ['G1-F1']));
    const w2 = await two.write(forDecision(p2.decision.id, { upsert: [entryFor(two, 'G1-F1')] }));
    const r2 = await two.reconcile();
    deepStrictEqual(r2.deferrals, [{ decision: p2.decision.id, op: w2.op, outcome: 'applied' }]);
    strictEqual((await two.finding('G1-F1')).disposition, 'deferred');
    strictEqual((await two.defer(p2.decision.id, w2.op)).outcome, 'already');

    const three = await ledgerFixture('founder');
    await three.critique([NEWF('one')]);
    const p3 = await three.propose(proposalFor(three, 1, ['G1-F1']));
    const w3 = await three.write(forDecision(p3.decision.id, { upsert: [entryFor(three, 'G1-F1')] }));
    await three.critique([{ id: 'G1-F1', verdict: 'unresolved' }]);
    const r3 = await three.reconcile();
    deepStrictEqual(r3.deferrals, [{ decision: p3.decision.id, op: w3.op, outcome: 'withdrawn', reason: 'stale-generation' }]);
    deepStrictEqual(r3.removed.map((x) => x.ids), [['K-1']]);
    ok(!three.doc().includes('**K-1**'));
  });

  it('an interrupted removal met by an open critique is withdrawn, and no removal is decided again in that reconcile (item 5)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    await deferThrough(ctx, 1, 'G1-F1');
    await ctx.critique([{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]);
    await rejects(ctx.reconcile({ afterRecord: () => { throw new Error('stopped'); } }), /stopped/);
    await ctx.scope();
    const r = await ctx.reconcile();
    ok(r.withdrawn !== undefined, 'the replay withdrew the removal');
    strictEqual(r.removals_held, 'unclosed-critique');
    deepStrictEqual(r.removed, []);
    ok(ctx.doc().includes('**K-1**'));
    deepStrictEqual(decisionsOf(ctx), [['defer', 'applied'], ['remove', 'withdrawn']]);
  });

  it('a removal is made only on the text it was decided on: an entry rewritten as accepted meanwhile stays, and the reconcile fails (item 6)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    await deferThrough(ctx, 1, 'G1-F1');
    await ctx.critique([{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]);
    const accept = (text) => text.replace('- **K-1** (MAJOR) ', '- **K-1** (MAJOR, accepted) ')
      .replace(/ {2}- Why it does not change the verdict: .*\n/, '  - Effect on the verdict: None.\n  - Accepted at: critique-cap, owner decision of 2026-12-13T00:00:00Z\n');
    const r = await ctx.reconcile({ beforeRemovalWrite: () => writeFileSync(join(ctx.top, DOC_PATH), accept(ctx.doc())) });
    deepStrictEqual(r.removed, []);
    deepStrictEqual(r.failed.map((f) => f.path), [DOC_PATH]);
    ok(/changed after the reconcile read it/.test(r.failed[0].reason), r.failed[0].reason);
    ok(ctx.doc().includes('- **K-1** (MAJOR, accepted) '), 'the owner\'s entry stays');
    deepStrictEqual(decisionsOf(ctx), [['defer', 'applied'], ['remove', 'withdrawn']]);
    const again = await ctx.reconcile();
    deepStrictEqual(again.removed, [], 'an accepted entry is never removed');
    // The owner's entry, not a hand rewrite of the decision's: kept quietly.
    deepStrictEqual(again.failed, []);
  });

  it('take_out names only the withdrawn decision\'s own entries: never another key\'s, nor one its replacement carries (item 7)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one'), NEWF('two', 7)]);
    const p1 = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    const other = { key: 'finding:other', severity: 'MAJOR', statement: 'Another limit.', why: 'It does not change the verdict.', revisit: 'When it does.' };
    const w1 = await ctx.write(forDecision(p1.decision.id, { upsert: [entryFor(ctx, 'G1-F1'), other] }));
    deepStrictEqual(w1.assigned.map((a) => a.id), ['K-1', 'K-2']);
    await ctx.critique([{ id: 'G1-F1', verdict: 'unresolved' }, { id: 'G1-F2', verdict: 'unresolved' }]);
    const stale = await ctx.defer(p1.decision.id, w1.op);
    deepStrictEqual(stale.take_out, ['K-1']);
    await rejects(ctx.defer(p1.decision.id, w1.op), (err) => /withdrawn/.test(err.message) && /holds K-1 for this write/.test(err.message) && !/K-2/.test(err.message));
    // A replacement decision rewrites K-1 and is applied: the withdrawn one
    // names nothing to take out.
    const p2 = await ctx.propose(proposalFor(ctx, 2, ['G1-F1'], {}, true));
    const w2 = await ctx.write(forDecision(p2.decision.id, { upsert: [entryFor(ctx, 'G1-F1', true)] }));
    strictEqual((await ctx.defer(p2.decision.id, w2.op)).outcome, 'applied');
    await rejects(ctx.defer(p1.decision.id, w1.op), (err) => /holds no entry of this write that nothing else carries/.test(err.message));
  });

  it('a replay of the original write after its limit was reopened and removed is no deferral: refused, and a plain write of it is the author\'s entry (item 10)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    const k1 = await deferThrough(ctx, 1, 'G1-F1');
    await ctx.critique([{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]);
    deepStrictEqual((await ctx.reconcile()).removed.map((r) => r.ids), [['K-1']]);
    // Its decision applied, a write naming it again is refused; a plain one
    // is no deferral, and an ordinary entry the reconcile leaves.
    await rejects(ctx.write(forDecision(k1.decision, { upsert: [entryFor(ctx, 'G1-F1')] })), /no pending refine-cap decision/);
    const w = await ctx.write({ upsert: [entryFor(ctx, 'G1-F1')] });
    strictEqual(w.assigned[0].id, 'K-2');
    await rejects(ctx.defer(k1.decision, w.op), (err) => /superseded/.test(err.message) && /holds no entry of this write/.test(err.message));
    strictEqual((await ctx.finding('G1-F1')).disposition, 'open');
    deepStrictEqual((await ctx.reconcile()).removed, []);
  });

  it('a key-only binding is an operation of its own: its id is returned, and again for the same request, and the deferral takes it (item 11)', async () => {
    const ctx = await ledgerFixture('founder');
    await ctx.critique([NEWF('one')]);
    await ctx.write({ upsert: [{ key: 'finding:G1-F1', severity: 'MAJOR', statement: statementOf('G1-F1'), why: 'It does not change the verdict.', revisit: 'When it does.' }] });
    const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    const before = ctx.doc();
    const req = forDecision(p.decision.id, { upsert: [{ id: 'K-1', ...entryFor(ctx, 'G1-F1') }] });
    const bound = await ctx.write(req);
    strictEqual(bound.changed, false);
    ok(/^kl-/.test(bound.op ?? ''), JSON.stringify(bound));
    strictEqual(ctx.doc(), before, 'the file is not rewritten');
    const again = await ctx.write(req);
    strictEqual(again.op, bound.op);
    strictEqual(again.already, true);
    strictEqual((await ctx.defer(p.decision.id, bound.op)).outcome, 'applied');

    // Withdrawn, a key-only binding wrote no bytes: nothing is taken out
    // of the document (C1-F7).
    const two = await ledgerFixture('founder');
    await two.critique([NEWF('one')]);
    await two.write({ upsert: [{ key: 'finding:G1-F1', severity: 'MAJOR', statement: statementOf('G1-F1'), why: 'It does not change the verdict.', revisit: 'When it does.' }] });
    const p2 = await two.propose(proposalFor(two, 1, ['G1-F1']));
    const bound2 = await two.write(forDecision(p2.decision.id, { upsert: [{ id: 'K-1', ...entryFor(two, 'G1-F1') }] }));
    await two.critique([{ id: 'G1-F1', verdict: 'unresolved' }]);
    const stale = await two.defer(p2.decision.id, bound2.op);
    strictEqual(stale.outcome, 'withdrawn');
    deepStrictEqual(stale.take_out, []);
    deepStrictEqual((await two.reconcile()).removed, []);
    ok(two.doc().includes('**K-1**'));
  });

  it('with no ledger the writers refuse or do nothing; a proposal naming another ledger is refused', async () => {
    const ctx = await ledgerFixture('founder');
    await rejects(ctx.propose({ ...proposalFor(ctx, 1, ['G1-F1']), ledger: 'a'.repeat(16) }), /no review ledger/);
    deepStrictEqual((await ctx.reconcile()).removed, []);
    await ctx.critique([{ id: 'NEW', severity: 'MAJOR', location: `${DOC_PATH}:5`, text: 'one' }]);
    await rejects(ctx.propose({ ...proposalFor(ctx, 1, ['G1-F1']), ledger: 'a'.repeat(16) }), /not this workflow's review ledger/);
  });
});

describe('engineer: the refine-cap ledger writers are inert under an autopilot run', () => {
  it('propose, defer and reconcile write nothing', async () => {
    const ctx = await ledgerFixture('engineer');
    await ctx.critique([{ id: 'NEW', severity: 'MAJOR', location: `${DOC_PATH}:5`, text: 'one' }]);
    const autopilot = { ...ctx.env, AGENTIC_AUTOPILOT: 'autopilot-20261213T000000Z-abcdef' };
    const before = readFileSync(ctx.ledgerFile(), 'utf8');
    strictEqual((await ctx.propose(proposalFor(ctx, 1, ['G1-F1']), { env: autopilot })).inert, true);
    strictEqual((await ctx.defer('ld-20261213T000000Z-aaaaaa', 'kl-20261213T000000Z-aaaaaa', { env: autopilot })).inert, true);
    strictEqual((await ctx.reconcile({}, { env: autopilot })).inert, true);
    strictEqual(readFileSync(ctx.ledgerFile(), 'utf8'), before);
  });

  it('an interactive limit a critique reopened, its entry still in the section, stops an autopilot reconcile on the owner gate (C1-F9)', async () => {
    const ctx = await ledgerFixture('engineer');
    await ctx.critique([NEWF('one')]);
    await deferThrough(ctx, 1, 'G1-F1');
    const autopilot = { ...ctx.env, AGENTIC_AUTOPILOT: 'autopilot-20261213T000000Z-abcdef' };
    const quiet = await ctx.reconcile({}, { env: autopilot });
    strictEqual(quiet.inert, true);
    strictEqual(quiet.owner_gate, undefined, 'an active limit is no outstanding one');
    await ctx.critique([{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'w' } }]);
    const doc = ctx.doc();
    const r = await ctx.reconcile({}, { env: autopilot });
    strictEqual(r.inert, true);
    strictEqual(r.owner_gate, 'known-limits-outstanding');
    deepStrictEqual(r.outstanding.map((o) => [o.path, o.k_id, o.finding]), [[DOC_PATH, 'K-1', 'G1-F1']]);
    strictEqual(ctx.doc(), doc, 'nothing written');
    const STATE = personaInfo('engineer').path('scripts/state.mjs');
    const cli = spawnSync(process.execPath, [STATE, 'known-limits-reconcile', '--workflow-path', ctx.wf, '--repo-root', ctx.top], { cwd: ctx.top, encoding: 'utf8', env: autopilot });
    strictEqual(cli.status, 1, cli.stderr);
    strictEqual(JSON.parse(cli.stdout).owner_gate, 'known-limits-outstanding');
    // Interactive, the reconcile takes it out, and the gate clears.
    deepStrictEqual((await ctx.reconcile()).removed.map((x) => x.ids), [['K-1']]);
    strictEqual((await ctx.reconcile({}, { env: autopilot })).owner_gate, undefined);
  });

  it('an autopilot reconcile is bound and checked as an interactive one: a wrong ledger or generation, an unreadable section and a lapsed limit fail it, writing nothing (M1)', async () => {
    const ctx = await ledgerFixture('engineer');
    await ctx.critique([NEWF('one')]);
    await deferThrough(ctx, 1, 'G1-F1');
    const autopilot = { ...ctx.env, AGENTIC_AUTOPILOT: 'autopilot-20261213T000000Z-abcdef' };
    const STATE = personaInfo('engineer').path('scripts/state.mjs');
    const cli = (...extra) => spawnSync(process.execPath, [STATE, 'known-limits-reconcile', '--workflow-path', ctx.wf, '--repo-root', ctx.top, ...extra], { cwd: ctx.top, encoding: 'utf8', env: autopilot });
    strictEqual(cli('--ledger', ctx.ledger, '--generation', '1').status, 0);
    strictEqual(cli('--ledger', 'a'.repeat(16), '--generation', '1').status, 1);
    strictEqual(cli('--ledger', ctx.ledger, '--generation', '2').status, 1);
    const doc = ctx.doc();
    // The limit's entry deleted by hand: it would lapse, so the owner gate.
    writeFileSync(join(ctx.top, DOC_PATH), DOC);
    const lapse = cli();
    strictEqual(lapse.status, 1, lapse.stderr);
    const out = JSON.parse(lapse.stdout);
    strictEqual(out.owner_gate, 'known-limits-outstanding');
    deepStrictEqual(out.lapsed.map((l) => l.k_id), ['K-1']);
    strictEqual((await ctx.finding('G1-F1')).disposition, 'deferred', 'nothing written');
    // A section it cannot read fails it.
    writeFileSync(join(ctx.top, DOC_PATH), `${doc}\nA paragraph after the section.\n`);
    const unreadable = cli();
    strictEqual(unreadable.status, 1);
    deepStrictEqual(JSON.parse(unreadable.stdout).failed.map((f) => f.path), [DOC_PATH]);
  });

  it('an autopilot reconcile counts a decision\'s write that reached the file before its acknowledgement (#1)', async () => {
    const ctx = await ledgerFixture('engineer');
    await ctx.critique([NEWF('one')]);
    const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1']));
    await rejects(ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1')] }), { afterFileWrite: () => { throw new Error('stopped'); } }), /stopped/);
    ok(ctx.doc().includes('**K-1**'));
    await ctx.critique([{ id: 'G1-F1', verdict: 'resolved' }]);
    const autopilot = { ...ctx.env, AGENTIC_AUTOPILOT: 'autopilot-20261213T000000Z-abcdef' };
    const STATE = personaInfo('engineer').path('scripts/state.mjs');
    const cli = spawnSync(process.execPath, [STATE, 'known-limits-reconcile', '--workflow-path', ctx.wf, '--repo-root', ctx.top], { cwd: ctx.top, encoding: 'utf8', env: autopilot });
    strictEqual(cli.status, 1, cli.stderr);
    const out = JSON.parse(cli.stdout);
    strictEqual(out.owner_gate, 'known-limits-outstanding');
    deepStrictEqual(out.outstanding.map((o) => o.k_id), ['K-1']);
    strictEqual(recordOf(ctx).ops.at(-1).state, 'pending', 'nothing was acknowledged');
  });

  it('an autopilot reconcile judges a pending decision\'s write as the interactive one does: a write since that changed one entry withdraws it, and the other entry is outstanding (verify #6)', async () => {
    const ctx = await ledgerFixture('engineer');
    await ctx.critique([NEWF('one'), NEWF('two', 7)]);
    const p = await ctx.propose(proposalFor(ctx, 1, ['G1-F1', 'G1-F2']));
    await ctx.write(forDecision(p.decision.id, { upsert: [entryFor(ctx, 'G1-F1'), entryFor(ctx, 'G1-F2')] }));
    // A plain write since changes K-1's explanation: the decision no longer
    // stands as written.
    await ctx.write({ upsert: [{ id: 'K-1', ...entryFor(ctx, 'G1-F1'), why: 'Explained again by the author.' }] });
    const autopilot = { ...ctx.env, AGENTIC_AUTOPILOT: 'autopilot-20261213T000000Z-abcdef' };
    const doc = ctx.doc();
    const ledgerBefore = readFileSync(ctx.ledgerFile(), 'utf8');
    const r = await ctx.reconcile({}, { env: autopilot });
    strictEqual(r.inert, true);
    strictEqual(r.owner_gate, 'known-limits-outstanding', JSON.stringify(r));
    deepStrictEqual(r.outstanding.map((o) => o.k_id), ['K-2']);
    strictEqual(ctx.doc(), doc, 'nothing written');
    strictEqual(readFileSync(ctx.ledgerFile(), 'utf8'), ledgerBefore, 'nothing written');
    // Interactively the decision is withdrawn and K-2 taken out: the same
    // judgment.
    const i = await ctx.reconcile();
    deepStrictEqual(i.deferrals.map((d) => d.outcome), ['withdrawn']);
    deepStrictEqual(i.removed.map((x) => x.ids), [['K-2']]);
  });

  it('the critique cap check under autopilot refuses a step that ends the loop while the reconcile would stop for the owner (#2)', async () => {
    const ctx = await ledgerFixture('engineer');
    await ctx.critique([NEWF('one')]);
    await deferThrough(ctx, 1, 'G1-F1');
    const autopilot = { ...ctx.env, AGENTIC_AUTOPILOT: 'autopilot-20261213T000000Z-abcdef' };
    const check = () => runIn(ctx, () => ctx.state.critiqueCapCheck({ workflowPath: ctx.wf, host: 'claude', nextStep: { kind: 'commit', confidence: 'HIGH' }, env: autopilot, repoRoot: ctx.top }));
    strictEqual((await check()).refusal, null);
    await ctx.critique([{ id: 'G1-F1', verdict: 'resolved' }]);
    const r = await check();
    ok(/known-limits-outstanding/.test(r.refusal ?? ''), JSON.stringify(r));
    const interactive = await runIn(ctx, () => ctx.state.critiqueCapCheck({ workflowPath: ctx.wf, host: 'claude', nextStep: { kind: 'commit', confidence: 'HIGH' }, env: ctx.env, repoRoot: ctx.top }));
    strictEqual(interactive.refusal, null, 'interactively the reconcile takes it out');
  });

  it('finish-verb\'s locked check under autopilot refuses a step that ends the critique while the reconcile would stop for the owner (verify #1)', async () => {
    const ctx = await ledgerFixture('engineer');
    await ctx.critique([NEWF('one')]);
    await deferThrough(ctx, 1, 'G1-F1');
    await ctx.critique([{ id: 'G1-F1', verdict: 'resolved' }]);
    // The workflow is the critique's, as its finalize leaves it.
    const { frontmatter, body } = ctx.state.parseWorkflowFile(readFileSync(ctx.wf, 'utf8'));
    writeFileSync(ctx.wf, ctx.state.assembleWorkflowFile({ ...frontmatter, verb: 'critique' }, body));
    const autopilot = { ...ctx.env, AGENTIC_AUTOPILOT: 'autopilot-20261213T000000Z-abcdef' };
    const finish = () => runIn(ctx, () => ctx.state.finishVerb({ workflowPath: ctx.wf, host: 'claude', nextAction: 'Commit.', nextStep: { kind: 'commit', confidence: 'HIGH' }, env: autopilot, cwd: ctx.top }));
    const before = readFileSync(ctx.wf, 'utf8');
    await rejects(finish(), /known-limits-outstanding/);
    strictEqual(readFileSync(ctx.wf, 'utf8'), before, 'nothing written');
    // Once the reconcile took the entry out, the same step is recorded.
    deepStrictEqual((await ctx.reconcile()).removed.map((x) => x.ids), [['K-1']]);
    strictEqual((await finish()).mode, 'autopilot');
  });

  it('the CLI dispatcher: each writer takes its file flags, and refuses without them', () => {
    const STATE = personaInfo('engineer').path('scripts/state.mjs');
    for (const sub of ['review-limits-propose', 'review-limits-defer', 'known-limits-reconcile']) {
      const r = spawnSync(process.execPath, [STATE, sub], { encoding: 'utf8', env: cleanEnv() });
      strictEqual(r.status, 1, sub);
      ok(/--workflow-path/.test(r.stderr), `${sub}: ${r.stderr}`);
    }
  });
});
