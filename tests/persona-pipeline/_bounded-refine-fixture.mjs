// tests/persona-pipeline/_bounded-refine-fixture.mjs
//
// Shared by the bounded refine suites (test-bounded-refine*.mjs, split to stay
// within a file's time limit): one persona's reference, its blocks by name,
// and a driver that fills a block as the agent does and runs it.

import { strictEqual, ok } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { blocks, verbRunbookFixture } from './_verb-runbook-fixture.mjs';

export const REF = 'core/skills/_shared/references/bounded-refine.md';
export const BLOCKS = {
  position: 'MODE=no-workflow',
  enter: '--current-phase "$PHASE"',
  start: '--action start ',
  open: '--action pass-open ',
  targets: 'refine-record ',
  settle: '--action pass-settle ',
  check: '--action check ',
  codeLimits: 'code-limits-write ',
  documentLimits: 'review-limits-propose ',
  accepted: 'accepted request.json>',
  stop: 'run no block when Phase 0 printed none',
  judge: '--action judge ',
  recurring: '--action recurring ',
  clear: '--action clear ',
  hold: 'refine-hold ',
  finalize: 'finish-verb ',
  // The lifecycle's batch (ADR-0073 Decision 6) and its finalize.
  batchBegin: '--action begin ',
  batchRow: '--action row ',
  batchPresent: '--action present ',
  batchDecide: '--action decide ',
  batchRollback: '--action rollback ',
  lifecycleFinalize: 'phase-note-file "$TEXT_DIR/run-note.txt" || exit',
};

export const row = (key, kind, extra = {}) => ({
  key, kind, severity: kind === 'minor' ? 'MINOR' : 'MAJOR', protected: 'none',
  changes_verdict: kind === 'blocker', fixable_by_pass: true, ...extra,
});
export const cls = (rows, extra = {}) => ({ v: 1, deliverable: 'code', rows, required_checks: [], ...extra });

/** One persona's reference, its blocks by name, and a driver that fills and runs them. */
export async function bounded(persona) {
  const F = await verbRunbookFixture(persona);
  const text = readFileSync(F.P.path(REF), 'utf8');
  const all = blocks(text);
  const named = (name) => {
    const hits = all.filter((b) => b.includes(BLOCKS[name]));
    strictEqual(hits.length, 1, `${persona}: the ${name} block`);
    return hits[0];
  };
  const drive = (dir, { shell = 'bash' } = {}) => {
    /** Fill a block's head as the agent does (each value a line of its own) and run it. */
    const run = (name, values = {}, env = {}) => {
      let b = named(name).replaceAll('<plugin-root>', F.P.root);
      for (const [k, v] of Object.entries({ HOST: 'codex', ...values })) {
        const line = new RegExp(`^${k}='[^'\\n]*'$`, 'm');
        // Contract: the line the agent fills; absent, the case would run an
        // unfilled block and prove nothing.
        ok(line.test(b) || (k === 'HOST' && !b.includes('HOST=')), `${name} has ${k}`);
        b = b.replace(line, () => `${k}='${v}'`);
      }
      return F.runBlock(shell, dir, b, env);
    };
    const good = (name, values, env) => {
      const r = run(name, values, env);
      strictEqual(r.status, 0, `${name}: ${r.stderr}`);
      return r;
    };
    const texts = async (files) => {
      const d = await F.makeTextDir();
      for (const [n, c] of Object.entries(files)) writeFileSync(join(d, n), typeof c === 'string' ? `${c}\n` : JSON.stringify(c));
      return d;
    };
    const json = (r) => JSON.parse(r.stdout.trim().split('\n').at(-1));
    const passDir = (classification, extra = {}) => texts({ 'summary.txt': 'fine', 'note.md': 'The synthesis.', 'classification.json': classification, ...extra });
    const start = () => json(good('start')).run.id;
    const open = (id, extra = {}) => json(good('open', { REFINE_RUN_ID: id, RECRITIQUE_ONLY: 'false', ...extra })).pass.id;
    const noRun = { DISPATCH_DIR: '', DISPATCH_TEXT_DIR: '', VERDICT: '', NO_RUN_REASON: 'local-only' };
    const settle = (pass, textDir, extra = {}) => run('settle', { TEXT_DIR: textDir, PASS_ID: pass, ...noRun, ...extra });
    const judge = (id, pass, textDir) => run('judge', { TEXT_DIR: textDir, REFINE_RUN_ID: id, PASS_ID: pass });
    /** One whole pass, opened, settled with no peer run, and judged: the judgment. */
    const pass = async (id, classification, extra = {}) => {
      const p = open(id, extra.open);
      const d = await passDir(classification, extra.files);
      const s = settle(p, d, extra.settle);
      strictEqual(s.status, 0, s.stderr);
      const j = judge(id, p, d);
      strictEqual(j.status, 0, j.stderr);
      return { id: p, dir: d, judged: JSON.parse(j.stdout.split('\n')[0]) };
    };
    const finalizeDir = (files) => texts({ 'note.md': 'What this refine did.', 'next-action.txt': 'Critique the result', ...files });
    const finalize = async (id, extra = {}, files = {}) => run('finalize', { TEXT_DIR: await finalizeDir(files), REFINE_RUN_ID: id, CONFIDENCE: 'HIGH', NEXT_STEP_KIND: 'verb', NEXT_STEP_VERB: 'critique', ...(F.dispatchOn ? { OP_DIR: '' } : {}), ...extra });
    // The lifecycle's batch: begun, one row per finding applied by `edit`,
    // shown, then the owner's decision.
    const batch = async (passId, rows, { baseline = 'git', edit = () => {}, decision = 'accept', reject = [] } = {}) => {
      good('batchBegin', { PASS_ID: passId, BASELINE: baseline });
      const d = await texts({});
      for (const r of rows) {
        edit(r.id);
        writeFileSync(join(d, 'row.json'), JSON.stringify(r));
        good('batchRow', { TEXT_DIR: d, PASS_ID: passId });
      }
      writeFileSync(join(d, 'table.txt'), `${rows.map((r) => `| ${r.id} | MAJOR | fix |`).join('\n')}\n`);
      good('batchPresent', { TEXT_DIR: d, PASS_ID: passId });
      if (reject.length > 0) writeFileSync(join(d, 'reject.txt'), `${reject.join('\n')}\n`);
      return { dir: d, decided: good('batchDecide', { TEXT_DIR: d, PASS_ID: passId, DECISION: decision, CONTINUED: '' }) };
    };
    const lifecycleFinalize = async (id) => run('lifecycleFinalize', { TEXT_DIR: await texts({ 'note.md': 'What this refine phase did.' }), REFINE_RUN_ID: id });
    return { run, good, texts, json, passDir, start, open, settle, judge, pass, finalize, noRun, batch, lifecycleFinalize };
  };
  const fm = async (wf) => (await F.readWorkflow(wf)).frontmatter;
  const capOf = (wf) => JSON.parse(F.state('refine-cap-status', '--workflow-path', wf));
  const runsOf = (wf) => JSON.parse(F.state('refine-run-status', '--workflow-path', wf));
  const count = (wf, s) => readFileSync(wf, 'utf8').split('\n').filter((l) => l.startsWith(s)).length;
  return { F, text, named, drive, fm, capOf, runsOf, count };
}
