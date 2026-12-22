// ADR-0074 Decision 5, item 2 and ADR-0063 D6 (W1b0): `phase_done`, the
// record that a /<persona>:start phase's last write succeeded, was read a
// release before its writer (W1b) emitted it. Its shape (the phase id by grammar
// only, the four forms of its result) and its projection are held in
// process through the pure module; its place among the digests, its carry
// by the writers this release has and its projection through the CLI's
// functions on a real workflow file. Its writer is test-phase-done-writer.mjs's
// subject, and the check that reads it as a phase's completion
// test-continue-check-cli.mjs's.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, notStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { personaInfo, personasFor } from './_personas.mjs';

const BASELINE = {
  branch: 'test',
  head: '0000000000000000000000000000000000000000',
  status_digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
};
const T0 = '2026-12-20T10:00:00Z';
const D = (c) => c.repeat(64);
const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_')));
const record = (over = {}) => ({
  v: 1, phase: 'phase-3-plan', verb: 'compose', entry_revision: 2, revision: 3,
  result: { attempt: 'plan-verify-20261220T100000Z-abcdef', outcome: 'concerns' },
  digest: D('4'), recorded_at: T0, ...over,
});
const scalar = (doc) => JSON.stringify(JSON.stringify(doc));

for (const persona of personasFor('scripts/lib/continuation-records.mjs')) {
  const P = personaInfo(persona);
  const C = await import(pathToFileURL(P.path('scripts/lib/continuation-records.mjs')).href);
  const S = await import(pathToFileURL(P.path('scripts/state.mjs')).href);
  const RA = await import(pathToFileURL(P.path('scripts/lib/review-attempts.mjs')).href);
  const CC = await import(pathToFileURL(P.path('scripts/lib/continue-claim.mjs')).href);
  const V = await import(pathToFileURL(P.path('scripts/lib/verify.mjs')).href);
  const decode = (doc) => C.decodeDocument(C.PHASE_DONE_KEY, typeof doc === 'string' ? doc : JSON.stringify(doc));

  describe(`${persona}: phase_done, the shape (ADR-0074 Decision 5, item 2)`, () => {
    it('is a continuation document of a persona workflow, never of a macro', () => {
      ok(C.PERSONA_CONTINUATION_KEYS.includes('phase_done'));
      strictEqual(C.PERSONA_CONTINUATION_KEYS.at(-1), 'phase_done', 'last, after every key a release before it reads');
      ok(C.CONTINUATION_DOCUMENT_KEYS.includes('phase_done'));
      ok(!C.MACRO_CONTINUATION_KEYS.includes('phase_done'));
      ok(!C.NEXT_STEP_COMPANION_KEYS.includes('phase_done'), 'workflow-scoped: not deleted with the next step');
    });

    it('its outcomes and no-run reasons are the review ledger\'s own', () => {
      deepStrictEqual([...C.PHASE_DONE_OUTCOMES], [...RA.REVIEW_OUTCOMES]);
      deepStrictEqual([...C.PHASE_DONE_NO_RUN_REASONS], Object.keys(RA.NO_RUN_REASONS));
    });

    it('each of the four result forms reads, with every outcome and reason', () => {
      for (const outcome of C.PHASE_DONE_OUTCOMES) strictEqual(decode(record({ result: { attempt: 'review-1', outcome } })).state, 'ok', outcome);
      strictEqual(decode(record({ verb: 'investigate', result: { run: 'brainstorm-20261220T100000Z-0001', verdict: 'agreed' } })).state, 'ok');
      // A verdict as the ensemble ledger keeps it (free text) or none, and a
      // run id as long as the peer runner takes, up to the bound.
      strictEqual(decode(record({ verb: 'decide', result: { run: 'r', verdict: null } })).state, 'ok');
      strictEqual(decode(record({ verb: 'decide', result: { run: 'r', verdict: 'two words, and more' } })).state, 'ok');
      strictEqual(decode(record({ verb: 'decide', result: { run: 'r', verdict: 'v'.repeat(4000) } })).state, 'ok');
      strictEqual(decode(record({ verb: 'decide', result: { run: 'r', verdict: 'v'.repeat(4001) } })).state, 'unreadable');
      strictEqual(decode(record({ verb: 'decide', result: { run: `r-${'x'.repeat(510)}`, verdict: 'agreed' } })).state, 'ok');
      strictEqual(decode(record({ verb: 'decide', result: { run: `r-${'x'.repeat(511)}`, verdict: 'agreed' } })).state, 'unreadable');
      for (const reason of C.PHASE_DONE_NO_RUN_REASONS) strictEqual(decode(record({ result: { no_run: reason } })).state, 'ok', reason);
      strictEqual(decode(record({ verb: 'refine', result: { refine_run: 'rr-20261220T100000Z-0a1b2c', feeding_attempt: 'review-2' } })).state, 'ok');
    });

    it('a phase id reads by grammar only: phases no persona declares yet read, up to 64 bytes', () => {
      const ids = P.declaration.lifecycle.phases.map((p) => p.id);
      const next = Math.max(...ids.map((id) => Number(id.split('-')[1]))) + 1;
      // One this persona declares no phase of, whatever it declares, and the
      // founder and designer phases W1b introduces.
      const undeclared = `phase-${next}-later`;
      ok(!ids.includes(undeclared));
      for (const phase of [undeclared, 'phase-2-frame', 'phase-4-critique', 'phase-12-x9']) strictEqual(decode(record({ phase })).state, 'ok', phase);
      const of = (n) => `phase-1-${'a'.repeat(n - 'phase-1-'.length)}`;
      strictEqual(of(58).length, 58);
      strictEqual(decode(record({ phase: of(58) })).state, 'ok');
      strictEqual(decode(record({ phase: of(64) })).state, 'ok');
      strictEqual(decode(record({ phase: of(65) })).state, 'unreadable');
      for (const phase of ['phase-0-x', 'phase-1', 'Phase-1-a', 'phase-1-A', 'phase-1-1a', 'phase-01-a', 'p-1-a', 1]) {
        match(decode(record({ phase })).diagnostic, /phase is not a phase id/, String(phase));
      }
    });

    it('anything else reads unreadable, never a read error', () => {
      const bad = [
        [{ verb: 'start' }, /verb is not one of the six/],
        [{ entry_revision: -1 }, /entry_revision is not a whole number/],
        [{ entry_revision: 1.5 }, /entry_revision is not a whole number/],
        [{ revision: -1 }, /revision is not a whole number/],
        [{ entry_revision: 4, revision: 3 }, /entry_revision is past revision/],
        [{ digest: 'abc' }, /digest is not a sha256/],
        [{ recorded_at: '2026-02-30T10:00:00Z' }, /real UTC instant/],
        [{ result: null }, /result is not an object/],
        [{ result: {} }, /result is not one of/],
        [{ result: { attempt: 'a', outcome: 'passed', no_run: 'local-only' } }, /result is not one of/],
        [{ result: { attempt: 'a', run: 'b' } }, /result is not one of/],
        [{ result: { attempt: 'a' } }, /result is not one of/],
        [{ result: { attempt: 'a', outcome: 'passed', extra: 1 } }, /result is not one of/],
        [{ result: { attempt: 'a..b', outcome: 'passed' } }, /result.attempt is not an attempt id/],
        [{ result: { attempt: 'a', outcome: 'unknown' } }, /result.outcome is not one of/],
        [{ result: { run: 'a..b', verdict: 'agreed' } }, /result.run is not a run id/],
        [{ result: { run: 'r/s', verdict: 'agreed' } }, /result.run is not a run id/],
        [{ result: { run: 'r', verdict: '' } }, /result.verdict is not non-blank text/],
        [{ result: { run: 'r', verdict: 5 } }, /result.verdict is not non-blank text/],
        [{ result: { no_run: 'local-only', zzz: 1 } }, /result is not one of/],
        [{ result: { no_run: 'unspecified' } }, /result.no_run is not one of/],
        [{ result: { refine_run: 'rr-1', feeding_attempt: 'a' } }, /result.refine_run is not a refine run id/],
        [{ result: { refine_run: 'rr-20261220T100000Z-0a1b2c', feeding_attempt: '' } }, /result.feeding_attempt is not an attempt id/],
      ];
      for (const [over, why] of bad) {
        const d = decode(record(over));
        strictEqual(d.state, 'unreadable', JSON.stringify(over));
        match(d.diagnostic, why, JSON.stringify(over));
      }
      for (const k of Object.keys(record())) {
        const { [k]: _gone, ...rest } = record();
        strictEqual(decode(rest).state, 'unreadable', `without ${k}`);
      }
      strictEqual(decode({ ...record(), more: 1 }).state, 'unreadable');
      // Only the encoder's text: a duplicate member, which JSON.parse reads as
      // its last value, and a hand-spaced document read unreadable.
      const text = JSON.stringify(record());
      const twice = text.replace('"result":', '"result":{"no_run":"local-only"},"result":');
      strictEqual(JSON.parse(twice).result.attempt, record().result.attempt, 'JSON.parse alone would take the second');
      match(decode(twice).diagnostic, /canonical text/);
      match(decode(text.replace('"v":1', '"v": 1')).diagnostic, /canonical text/);
      match(decode({ ...record(), v: 2 }).diagnostic, /newer/);
    });
  });

  describe(`${persona}: phase_done, the projection`, () => {
    const fm = (over = {}) => ({ current_phase: 'phase-3-plan', verb: 'compose', revision: 5, phase_done: JSON.stringify(record()), ...over });
    const p = (f, digest = D('4')) => C.projectPhaseDone(f, { digest });
    it('reads absent, unreadable, current, and stale for each way it stops describing the workflow', () => {
      strictEqual(p({}).state, 'absent');
      strictEqual(p({ phase_done: '{' }).state, 'unreadable');
      deepStrictEqual([p(fm()).state, p(fm()).doc.phase], ['current', 'phase-3-plan']);
      strictEqual(p(fm({ revision: 3 })).state, 'current', 'at the revision its write left');
      const stale = [
        [fm({ current_phase: 'phase-3-verify' }), D('4'), /another phase/],
        [fm({ verb: 'critique' }), D('4'), /another verb/],
        [fm(), D('5'), /a write has followed/],
        [fm(), null, /cannot be computed/],
        [fm({ revision: 2 }), D('4'), /not reached/],
        [fm({ revision: undefined }), D('4'), /not reached/],
      ];
      for (const [f, digest, why] of stale) {
        if (f.revision === undefined) delete f.revision;
        const r = p(f, digest);
        deepStrictEqual([r.state, r.doc.phase], ['stale', 'phase-3-plan']);
        match(r.diagnostic, why);
      }
    });
  });

  describe(`${persona}: phase_done on a workflow file`, () => {
    async function workflow(t) {
      const repoRoot = tmpDir(t, `${persona}-phase-done-`);
      await S.createWorkflow({ repoRoot, verb: 'compose', host: 'claude', persona, gitBaseline: BASELINE, originalRequest: 'phase done', env: noEnv(), workflowType: 'start' });
      const [workflowPath] = await S.listWorkflowFiles(repoRoot);
      await S.appendPhase({ workflowPath, host: 'claude', event: 'updated', verb: 'compose', currentPhase: 'phase-3-plan', env: noEnv() });
      return workflowPath;
    }
    const read = async (w) => S.parseWorkflowFile(await readFile(w, 'utf8'));
    // The record a writer would publish in this write: the digest of the
    // workflow as it reads back, which leaves the record out.
    async function publish(w, over = {}) {
      const { frontmatter, body } = await read(w);
      const digest = S.publicationDigest(frontmatter, body);
      const doc = record({ entry_revision: frontmatter.revision, revision: frontmatter.revision, digest, ...over });
      await writeFile(w, S.assembleWorkflowFile({ ...frontmatter, phase_done: JSON.stringify(doc) }, body));
      return doc;
    }
    const line = async (w) => (await readFile(w, 'utf8')).split('\n').find((l) => l.startsWith('phase_done:'));
    const projected = async (w) => {
      const { frontmatter, body } = await read(w);
      return S.continuationProjection(frontmatter, body).phase_done;
    };

    it('the digests that judge a change leave it out; the holds\' content digest keeps it', async (t) => {
      const w = await workflow(t);
      const before = await read(w);
      const content = (await S.contentDigest(w)).digest;
      await publish(w);
      const after = await read(w);
      strictEqual(S.publicationDigest(after.frontmatter, after.body), S.publicationDigest(before.frontmatter, before.body));
      strictEqual(CC.evidenceDigest(after.frontmatter), CC.evidenceDigest(before.frontmatter));
      strictEqual(V.handoffDigest(after.frontmatter), V.handoffDigest(before.frontmatter));
      notStrictEqual((await S.contentDigest(w)).digest, content);
      strictEqual((await projected(w)).state, 'current');
    });

    it('a non-review run as the ensemble ledger keeps it, a free-text verdict included, makes a record that reads current', async (t) => {
      const w = await workflow(t);
      const run = 'brainstorm-20261220T100000Z-0001';
      await S.appendPhase({ workflowPath: w, host: 'claude', event: 'updated', verb: 'investigate', currentPhase: 'phase-2-explore', env: noEnv() });
      await S.recordPendingEnsemble({ workflowPath: w, phase: 'investigate', ensemble_type: 'brainstorm', run_id: run, env: noEnv() });
      await S.commitEnsemble({ workflowPath: w, run_id: run, phase: 'investigate', ensemble_type: 'brainstorm', verdict: 'mostly agreed, two gaps', summary: 'done', completed_at: T0, env: noEnv() });
      const row = (await read(w)).frontmatter.ensemble_results.find((r) => r.run_id === run);
      strictEqual(row.verdict, 'mostly agreed, two gaps', 'the ledger keeps the free text');
      await publish(w, { phase: 'phase-2-explore', verb: 'investigate', result: { run: row.run_id, verdict: row.verdict } });
      strictEqual((await projected(w)).state, 'current');
    });

    it('a key given twice is a read error', async (t) => {
      const w = await workflow(t);
      await publish(w);
      const text = await readFile(w, 'utf8');
      const l = await line(w);
      await writeFile(w, text.replace(l, `${l}\n${l}`));
      let error = null;
      try { await read(w); } catch (err) { error = err; }
      match(error?.message ?? '', /phase_done appears twice/);
    });

    // A real claim is held in test-continue-check-cli.mjs (continueBegin).
    it('stays current across what moves no digest: a revision moved on, an approval, a snapshot', async (t) => {
      const w = await workflow(t);
      await publish(w);
      const { frontmatter, body } = await read(w);
      const approval = { v: 1, id: 'da-20261220T100000Z-0123abcd', approved_at: T0, decide: { workflow_id: 'decide-20261220T090000Z-abcdef', run_id: null, note_digest: D('1') }, shown_digest: D('2'), direction: 'Option A' };
      await writeFile(w, S.assembleWorkflowFile({ ...frontmatter, revision: frontmatter.revision + 1, direction_approval: JSON.stringify(approval) }, body));
      strictEqual((await projected(w)).state, 'current');
      const before = (await read(w)).frontmatter.last_snapshot;
      await S.snapshot({ workflowPath: w, host: 'claude', trigger: 'stop', statusDigest: BASELINE.status_digest, env: noEnv() });
      notStrictEqual((await read(w)).frontmatter.last_snapshot, before, 'the snapshot wrote');
      strictEqual((await projected(w)).state, 'current');
    });

    it('every writer of this release carries it as it was, and it then reads stale', async (t) => {
      const writers = [
        (w) => S.appendPhase({ workflowPath: w, host: 'claude', event: 'updated', env: noEnv() }),
        (w) => S.appendPhase({ workflowPath: w, host: 'claude', event: 'updated', verb: 'compose', currentPhase: 'phase-3-plan', env: noEnv() }),
        (w) => S.appendPhase({ workflowPath: w, host: 'claude', event: 'updated', nextStep: { kind: 'commit', confidence: 'HIGH' }, env: noEnv() }),
        (w) => S.finishVerb({ workflowPath: w, host: 'claude', nextAction: 'n', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' }, env: {} }),
        (w) => S.setTerminal({ workflowPath: w, host: 'claude', terminalPhase: 'summary-complete', terminalMarker: false, nextStep: { kind: 'done', confidence: 'HIGH' } }),
      ];
      for (const [i, write] of writers.entries()) {
        const w = await workflow(t);
        await publish(w);
        const kept = await line(w);
        await write(w);
        strictEqual(await line(w), kept, `writer ${i}`);
        const r = await projected(w);
        strictEqual(r.state, 'stale', `writer ${i}`);
      }
    });
  });
}
