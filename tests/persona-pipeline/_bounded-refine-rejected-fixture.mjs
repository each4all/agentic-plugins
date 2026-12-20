// tests/persona-pipeline/_bounded-refine-rejected-fixture.mjs
//
// The scenario the test-bounded-refine-rejected-*.mjs files share: a founder
// lifecycle whose refine phase stopped at the cap gate after two batches
// rejected entirely, and the record rewrites their refusal cases use.

import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { cls, row } from './_bounded-refine-fixture.mjs';

export const BODY = '# Plan\n\nContext paragraph.\n\nDecision paragraph.\n';
export const NOTES = '# Notes\n\nA note.\n';
export const limitsOf = (finding) => ({ path: 'plan.md', limits: [{ finding, statement: 'The context stays thin.', why: 'It changes no verdict.', revisit: 'At the next plan.' }] });

/**
 * A founder lifecycle whose critique, launched on the stub companion or
 * local-only, closed in the ledger, then its refine phase stopped at the cap
 * gate after two batches rejected entirely: the run settled no pass.
 */
export async function rejectedTwice(L, dir, companions, { local = false, before = () => {}, notes = false } = {}) {
  // The lifecycle's draft, saved in the checkout and not yet committed.
  writeFileSync(join(dir, 'plan.md'), BODY);
  if (notes) writeFileSync(join(dir, 'notes.md'), NOTES);
  const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
  const C = L.driveCritique(dir);
  C.good('enter');
  const scoped = C.scope();
  strictEqual(scoped.recorded, true, JSON.stringify(scoped));
  let finish = {};
  if (!local) {
    const shown = notes ? ['notes.md', 'plan.md'] : ['plan.md'];
    const runDir = await C.D.texts({ 'prompt.xml': '<task>fixture</task>', 'subject.json': { shown, covered: shown } });
    const r = C.run('dispatch', { TEXT_DIR: runDir, HOST: 'claude' }, { AGENTIC_COMPANIONS_ROOT: companions });
    strictEqual(r.status, 0, r.stderr);
    finish = { DISPATCH_DIR: runDir, DISPATCH_TEXT_DIR: runDir, VERDICT: 'concerns', NO_RUN_REASON: '' };
  }
  let r = await C.close(scoped, [{ id: 'NEW', severity: 'MAJOR', location: 'plan.md:3', text: 'the context is thin' },
    ...(notes ? [{ id: 'NEW', severity: 'MAJOR', location: 'notes.md:3', text: 'the note is thin' }] : [])]);
  strictEqual(r.status, 0, r.stderr);
  strictEqual((r = await C.finish(scoped, finish)).status, 0, r.stderr);
  const D = C.D;
  D.good('enter', { PHASE: 'phase-4-refine' });
  const [limit, second] = JSON.parse(L.F.state('review-status', '--workflow-path', wf)).findings.map((x) => x.id);
  before(wf);
  // The run starts a second later than its critique completed.
  await new Promise((done) => { setTimeout(done, 1100); });
  const id = D.start();
  const edit = () => writeFileSync(join(dir, 'plan.md'), `${BODY}\nAn edit the owner rejects.\n`);
  for (let n = 0; n < 2; n++) {
    const p = D.open(id);
    const b = await D.batch(p, [{ id: limit }], { edit, decision: 'abandon' });
    D.good('batchRollback', { TEXT_DIR: b.dir, PASS_ID: p, RESTORED: 'false' });
  }
  const open = L.R.runsOf(wf).open_run;
  deepStrictEqual([open.rejected_batches, open.pass_count, open.last_pass], [2, 0, null]);
  const rows = [row(limit, 'deferrable', { path: 'plan.md' }), ...(notes ? [row(second, 'deferrable', { path: 'notes.md' })] : [])];
  strictEqual((r = D.judge(id, 'none', await D.passDir(cls(rows, { deliverable: 'document' })))).status, 0, r.stderr);
  const gate = L.R.capOf(wf).gate;
  deepStrictEqual([gate?.kind, gate?.reason], ['refine-cap', 'batches-rejected']);
  const clear = async () => D.run('clear', { TEXT_DIR: await D.texts({ 'resolution.txt': 'Close with the limit.' }), REFINE_RUN_ID: id, GATE_ID: gate.id, EXIT: 'b' });
  return { wf, D, id, gate, limit, second, clear };
}

// The review attempts as the workflow holds them, and a rewrite of them.
export const attemptsOf = (wf) => {
  const line = readFileSync(wf, 'utf8').split('\n').find((l) => l.startsWith('review_attempts: '));
  return JSON.parse(JSON.parse(line.slice('review_attempts: '.length)));
};
export const rewriteAttempts = (wf, fn) => {
  const text = readFileSync(wf, 'utf8');
  const at = text.split('\n').findIndex((l) => l.startsWith('review_attempts: '));
  const lines = text.split('\n');
  lines[at] = `review_attempts: ${JSON.stringify(JSON.stringify(fn(attemptsOf(wf))))}`;
  writeFileSync(wf, lines.join('\n'));
};
// The same for the refine-cap record.
export const rewriteCap = (wf, fn) => {
  const lines = readFileSync(wf, 'utf8').split('\n');
  const at = lines.findIndex((l) => l.startsWith('refine_cap: '));
  lines[at] = `refine_cap: ${JSON.stringify(JSON.stringify(fn(JSON.parse(JSON.parse(lines[at].slice('refine_cap: '.length))))))}`;
  writeFileSync(wf, lines.join('\n'));
};
