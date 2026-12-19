// tests/persona-pipeline/_lifecycle-critique-fixture.mjs
//
// Shared by the lifecycle critique suites (test-lifecycle-critique*.mjs, the
// branches and the end-to-end run split by size): one persona's lifecycle
// critique reference, its blocks by name, and a driver that fills a block as
// the agent does and runs it, beside the bounded refine driver the refine
// phase runs through.

import { ok, strictEqual } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { bounded } from './_bounded-refine-fixture.mjs';
import { blocks } from './_verb-runbook-fixture.mjs';

export const LC_REF = 'core/skills/_shared/references/lifecycle-critique.md';
export const LC_BLOCKS = {
  position: 'echo "STAGE=no-workflow"',
  make: "MAKE_KIND='text'",
  enter: "NEXT_ACTION='Review the deliverable",
  scope: 'critique-scope \\',
  dispatch: '--ensemble-type review --run-id "$RUN_ID"',
  close: 'critique-close \\',
  finish: "--phase-label 'Lifecycle critique closed'",
};
export const MARKER = '<!-- agentic: critique run -->';

/** One persona's lifecycle critique blocks and their driver, beside its bounded refine. */
export async function lifecycleCritique(persona) {
  const R = await bounded(persona);
  const text = readFileSync(R.F.P.path(LC_REF), 'utf8');
  const all = blocks(text);
  const named = (name) => {
    const hits = all.filter((b) => b.includes(LC_BLOCKS[name]));
    strictEqual(hits.length, 1, `${persona}: the lifecycle critique ${name} block`);
    return hits[0];
  };
  const driveCritique = (dir, { shell = 'bash' } = {}) => {
    const D = R.drive(dir, { shell });
    /** Fill a block's head as the agent does (each value a line of its own) and run it. */
    const run = (name, values = {}, env = {}) => {
      let b = named(name).replaceAll('<plugin-root>', R.F.P.root);
      for (const [k, v] of Object.entries({ HOST: 'codex', ...values })) {
        const line = new RegExp(`^${k}='[^'\\n]*'$`, 'm');
        // Contract: the line the agent fills; absent, the case would run an
        // unfilled block and prove nothing.
        ok(line.test(b) || (k === 'HOST' && !b.includes('HOST=')), `${name} has ${k}`);
        b = b.replace(line, () => `${k}='${v}'`);
      }
      return R.F.runBlock(shell, dir, b, env);
    };
    const good = (name, values, env) => {
      const r = run(name, values, env);
      strictEqual(r.status, 0, `${name}: ${r.stderr}`);
      return r;
    };
    const stage = () => /^STAGE=(.*)$/m.exec(good('position').stdout)?.[1] ?? null;
    const scope = () => {
      const out = good('scope').stdout;
      return JSON.parse(out.slice(out.indexOf('{')));
    };
    const close = async (scoped, findings) => run('close', { TEXT_DIR: await D.texts({ 'findings.json': { findings } }), LEDGER: scoped.ledger, GENERATION: String(scoped.generation) });
    const noRun = { DISPATCH_DIR: '', DISPATCH_TEXT_DIR: '', VERDICT: '', NO_RUN_REASON: 'local-only' };
    const finish = async (scoped, extra = {}, files = {}) => run('finish', {
      TEXT_DIR: await D.texts({ 'summary.txt': 'The synthesis.', 'note.md': 'AGREED: the plan reads.', ...files }),
      ...noRun,
      LEDGER: scoped?.recorded ? scoped.ledger : '',
      GENERATION: scoped?.recorded ? String(scoped.generation) : '',
      ...extra,
    });
    return { D, run, good, stage, scope, close, finish, noRun };
  };
  const status = (wf) => JSON.parse(R.F.state('lifecycle-critique-status', '--workflow-path', wf, '--host', 'codex'));
  const markers = (wf) => readFileSync(wf, 'utf8').split(MARKER).length - 1;
  const draft = (dir, name = 'plan.md', body = '# Plan\n\nContext paragraph.\n\nDecision paragraph.\n') => {
    writeFileSync(join(dir, name), body);
    return name;
  };
  return { R, F: R.F, text, named, driveCritique, status, markers, draft };
}
