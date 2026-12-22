// ADR-0074 Decision 5, item 2 (W1b): what completes a /<persona>:start phase
// (lib/phase-done.mjs), held in process: the entry marker, the evidence each
// verb's phase needs since it, each refusal, and the writes the check accounts
// for. The writer and the check through the state CLI's own functions, on a
// real workflow, are test-continue-check-cli.mjs's start-phase cases.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, strictEqual } from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

import { personaInfo, personasFor } from './_personas.mjs';

const T = (s) => `2026-12-21T10:00:${String(s).padStart(2, '0')}Z`;

for (const persona of personasFor('scripts/lib/phase-done.mjs')) {
  const P = personaInfo(persona);
  const D = await import(pathToFileURL(P.path('scripts/lib/phase-done.mjs')).href);
  const lifecycle = P.declaration.lifecycle;
  const byVerb = (verb) => lifecycle.phases.find((p) => p.verb === verb && p.gate !== 'plan-approval' && p.id !== 'phase-8-refine-cap-hold');
  const at = (phase, over = {}) => ({ workflow_type: 'start', verb: phase.verb, current_phase: phase.id, revision: 9, ...over });
  const attempt = (id, over = {}) => ({ id, phase: 'critique', type: 'review', state: 'closed', outcome: 'passed', status: 'completed', tree: null, tree_reason: 'no-snapshot', registered_at: T(1), recorded_at: T(2), ...over });
  const attempts = (...list) => JSON.stringify({ v: 1, attempts: list, coverage: { history_incomplete: false, reasons: [] } });
  const entered = (phase, before = {}, revision = 5) => `## Phase 0: Bootstrap\n\n${D.phaseEntryMarker(before, { phase: phase.id, verb: phase.verb, revision })}\n### a note\n\ntext\n`;
  const complete = (fm, body, phase, over = {}) => D.phaseCompletion(fm, body, { phase, lifecycle, critiqueClosed: () => true, ...over });
  const run = (id, verdict, over = {}) => ({ run_id: id, phase: 'investigate', ensemble_type: 'brainstorm', verdict, summary: 's', completed_at: T(3), ...over });

  describe(`${persona}: what completes a start phase (ADR-0074 Decision 5, item 2)`, () => {
    const inv = byVerb('investigate');

    it('a run of the phase settled since its entry completes it; an earlier one never does', () => {
      const old = [run('old-1', 'agreed')];
      const body = entered(inv, { ensemble_results: old });
      match(complete(at(inv, { ensemble_results: old }), body, inv).why, /no investigate run settled since/);
      const done = complete(at(inv, { ensemble_results: [...old, run('new-1', 'concerns')] }), body, inv);
      deepStrictEqual(done, { ok: true, result: { run: 'new-1', verdict: 'concerns' }, entry_revision: 5 });
      // A later failed run outranks the success before it.
      match(complete(at(inv, { ensemble_results: [...old, run('new-1', 'agreed'), run('new-2', 'failed')] }), body, inv).why, /new-2 settled failed/);
      // The row the entry names was pruned: where the phase's evidence begins is unknown.
      match(complete(at(inv, { ensemble_results: [run('new-1', 'agreed')] }), body, inv).why, /no longer list/);
    });

    it('a run in flight at the entry is an earlier phase\'s, whenever it settles', () => {
      const body = entered(inv, { pending_ensemble: [{ run_id: 'late-1' }] });
      match(complete(at(inv, { ensemble_results: [run('late-1', 'agreed')] }), body, inv).why, /no investigate run settled since/);
      strictEqual(complete(at(inv, { ensemble_results: [run('own-1', 'agreed'), run('late-1', 'agreed')] }), body, inv).result.run, 'own-1');
    });

    it('with no run launched, only its named reason completes the phase', () => {
      const body = entered(inv);
      match(complete(at(inv), body, inv).why, /no reason names why/);
      deepStrictEqual(complete(at(inv), body, inv, { noRun: 'local-only' }).result, { no_run: 'local-only' });
      match(complete(at(inv), body, inv, { noRun: 'tired' }).why, /not a no-run reason/);
      match(complete(at(inv, { ensemble_results: [run('r1', 'agreed')] }), body, inv, { noRun: 'local-only' }).why, /a run launched/);
    });

    it('refuses a workflow that is elsewhere, ended, gated, held or with a run in flight', () => {
      const body = entered(inv);
      const good = { ensemble_results: [run('r1', 'agreed')] };
      const why = (over, opts) => complete(at(inv, { ...good, ...over }), body, inv, opts).why;
      match(why({ workflow_type: 'verb-chain' }), /not a start lifecycle/);
      match(why({ terminal_marker: true }), /terminal write/);
      match(why({ current_phase: 'phase-0-resume' }), /is at "phase-0-resume"/);
      match(why({ verb: 'frame' }), /verb is frame/);
      match(why({ awaiting_owner_gate: 'decide-conflict' }), /decide-conflict is pending/);
      match(why({ pending_ensemble: [{ run_id: 'x' }] }), /not settled/);
      match(why({}, { holdOpen: true }), /follow-up hold/);
      match(why({ ensemble_results: [run('r1', 'conflict')] }, { conflictOpen: () => true }), /conflict of run r1 stands/);
      strictEqual(complete(at(inv, { ensemble_results: [run('r1', 'conflict')] }), body, inv).ok, true, 'a resolved conflict completes it');
    });

    it('needs this phase\'s own entry, the last one noted', () => {
      const good = { ensemble_results: [run('r1', 'agreed')] };
      match(complete(at(inv, good), '## Phase 0\n', inv).why, /no entry of/);
      const other = byVerb('compose');
      const two = `${entered(inv)}${D.phaseEntryMarker({}, { phase: other.id, verb: other.verb, revision: 7 })}\n`;
      match(complete(at(inv, good), two, inv).why, /no entry of/);
      // A quoted marker of a revision not reached, or older than the last, is no entry.
      const quoted = `${entered(inv)}${D.phaseEntryMarker({}, { phase: other.id, verb: other.verb, revision: 99 })}\n${D.phaseEntryMarker({}, { phase: other.id, verb: other.verb, revision: 4 })}\n`;
      strictEqual(complete(at(inv, good), quoted, inv).ok, true);
    });

    it('a marker quoted in a note or a heading is broken, so it begins no phase again (C1-F3)', () => {
      const marker = D.phaseEntryMarker({}, { phase: inv.id, verb: inv.verb, revision: 7 });
      const quoted = D.quoteEntryMarkers(`a review quotes ${marker} twice ${marker}`);
      strictEqual(D.phaseEntries(`${entered(inv)}${quoted}\n`, { revision: 9 }).length, 1);
      strictEqual(D.phaseEntries(`${entered(inv)}${marker}\n`, { revision: 9 }).length, 2, 'the control: unbroken, it is an entry');
      deepStrictEqual([D.quoteEntryMarkers('plain <!-- text -->'), D.quoteEntryMarkers(undefined)], ['plain <!-- text -->', undefined]);
    });

    it('a refine-verify completes neither a compose nor a critique phase, whatever verb it settled under (C1-F7)', () => {
      for (const verb of ['compose', 'critique']) {
        const p = lifecycle.phases.filter((x) => x.verb === verb && x.gate !== 'plan-approval').at(-1);
        const ends = (type) => complete(at(p, { review_attempts: attempts(attempt('rv-1', { phase: verb, type })) }), `${entered(p)}${D.critiqueClosedMarker({ review_attempts: attempts(attempt('rv-1')) })}\n`, p);
        match(ends('refine-verify').why ?? '', new RegExp(`no ${verb} review settled`));
        strictEqual(ends('review').ok, true, verb);
      }
    });

    it('a review phase completes by its last attempt since the entry, a completed synthesis or a no-run outcome', () => {
      const crit = lifecycle.phases.filter((p) => p.verb === 'critique').at(-1);
      const old = attempts(attempt('review-old'));
      const closes = (id) => `${D.critiqueClosedMarker({ review_attempts: attempts(attempt(id)) })}\n`;
      const opened = entered(crit, { review_attempts: old });
      const body = `${opened}${closes('review-new')}`;
      match(complete(at(crit, { review_attempts: old }), body, crit).why, /no critique review settled/);
      const ends = (...list) => complete(at(crit, { review_attempts: attempts(attempt('review-old'), ...list) }), body, crit);
      deepStrictEqual(ends(attempt('review-new', { outcome: 'concerns' })).result, { attempt: 'review-new', outcome: 'concerns' });
      match(ends(attempt('review-new'), attempt('review-bad', { outcome: 'failed', status: 'failed' })).why, /review-bad settled failed/);
      match(ends({ id: 'review-open', phase: 'critique', type: 'review', state: 'open', run_id: 'review-open', registered_at: T(4) }).why, /review-open is open/);
      match(complete(at(crit, { review_attempts: attempts(attempt('review-new')) }), body, crit).why, /no longer list/);
      match(complete(at(crit, { review_attempts: '{broken' }), body, crit).why, /review attempts read/);
      match(complete(at(crit), body, crit, { noRun: 'local-only' }).why, /its own no-run reason/);
      // A settled attempt is not the critique's last write: its finish is.
      const settled = at(crit, { review_attempts: attempts(attempt('review-old'), attempt('review-new')) });
      match(complete(settled, body, crit, { critiqueClosed: () => false }).why, /has not made its last write/);
      // A review settled after the finish was never judged at the cap (F24).
      match(ends(attempt('review-new'), attempt('review-again')).why, /did not settle review attempt review-again/);
      match(complete(settled, opened, crit).why, /did not settle review attempt review-new/);
      strictEqual(D.closedCritiqueAttempt(D.quoteEntryMarkers(closes('review-new'))), null, 'a quoted one closes nothing');
      // The note names the critique's review, never a check settled under the
      // critique phase after it (F33).
      for (const type of ['refine-verify', 'plan-verify']) {
        const mixed = attempts(attempt('review-a'), attempt('check-b', { type }));
        strictEqual(D.closedCritiqueAttempt(`${D.critiqueClosedMarker({ review_attempts: mixed })}\n`), 'review-a', type);
        deepStrictEqual(complete(at(crit, { review_attempts: attempts(attempt('review-old'), attempt('review-a'), attempt('check-b', { type })) }), `${opened}${D.critiqueClosedMarker({ review_attempts: mixed })}\n`, crit).result, { attempt: 'review-a', outcome: 'passed' }, type);
      }
    });

    const verify = lifecycle.phases.find((p) => p.gate === 'plan-approval');
    if (verify) {
      it('the plan\'s verification completes by the plan-verify its plan phase settled, never by a critique', () => {
        const plan = lifecycle.phases.find((p) => p.next.includes(verify.id));
        const pv = attempt('plan-verify-1', { phase: 'compose', type: 'plan-verify', outcome: 'concerns' });
        const body = `${entered(plan, {}, 4)}${D.phaseEntryMarker({ review_attempts: attempts(pv) }, { phase: verify.id, verb: verify.verb, revision: 6 })}\n`;
        deepStrictEqual(complete(at(verify, { review_attempts: attempts(pv) }), body, verify), { ok: true, result: { attempt: 'plan-verify-1', outcome: 'concerns' }, entry_revision: 6 });
        match(complete(at(verify, { review_attempts: attempts(attempt('review-1')) }), `${entered(plan, {}, 4)}${D.phaseEntryMarker({}, { phase: verify.id, verb: verify.verb, revision: 6 })}\n`, verify).why, /no plan-verify review settled/);
        // Entered again, the verification needs a plan-verify of its own.
        const entry = (p, revision) => D.phaseEntryMarker({ review_attempts: attempts(pv) }, { phase: p.id, verb: p.verb, revision });
        match(complete(at(verify, { review_attempts: attempts(pv) }), `${entered(plan, {}, 4)}${entry(verify, 6)}\n${entry(verify, 8)}\n`, verify).why, /no plan-verify review settled/);
        // A plan-verify judges the plan, never what is composed after it.
        const impl = lifecycle.phases.find((p) => p.id === verify.next[0]);
        const done = (type) => complete(at(impl, { review_attempts: attempts(attempt('r-1', { phase: impl.verb, type })) }), entered(impl), impl);
        match(done('plan-verify').why, /no compose review settled/);
        strictEqual(done('review').ok, true);
      });
    }

    it('a workflow no refine run ended on completes no refine phase', () => {
      const ref = byVerb('refine');
      match(complete(at(ref), entered(ref), ref).why, /no refine run ended/);
    });
  });

  describe(`${persona}: the writes since the record (W1b)`, () => {
    const doc = { revision: 5, recorded_at: T(10) };
    const claim = (over) => JSON.stringify({ v: 1, budget: { limit: 3, used: 1, opened_at: T(1), opened_by: 'owner' }, claim: null, last: null, ...over });
    it('accounts for a claim taken, one released and an owner\'s budget, and for nothing else', () => {
      strictEqual(D.unaccountedWrites({ revision: 5 }, doc), null);
      match(D.unaccountedWrites({ revision: 6 }, doc), /1 write\(s\) followed/);
      strictEqual(D.unaccountedWrites({ revision: 6, continue_claim: claim({ last: { id: 'cs-20261221T100000Z-0123abcd', ended_at: T(11), outcome: 'done' } }) }, doc), null);
      match(D.unaccountedWrites({ revision: 7, continue_claim: claim({ last: { id: 'cs-20261221T100000Z-0123abcd', ended_at: T(11), outcome: 'done' } }) }, doc), /2 write\(s\) followed/);
      match(D.unaccountedWrites({ revision: 6, continue_claim: '{' }, doc), /cannot be read/);
    });
  });
}
