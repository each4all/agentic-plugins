// tests/persona-pipeline/_phase-boundary-fixture.mjs
//
// The blocks of a start lifecycle's phase boundary (phase-boundary.md and the
// boundary's block of entry-routing-contract.md § Session advice), filled as
// the agent fills them. Shared by the split halves of the boundary's suite:
// test-phase-boundary-runbook.mjs (its branches) and the start lifecycles'
// end-to-end runs (_start-lifecycle-e2e.mjs).

import { ok, strictEqual } from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { TEXT_DIR_LINE, blocks } from './_verb-runbook-fixture.mjs';

export function phaseBoundary(F) {
  const read = (rel) => blocks(readFileSync(F.P.path(`core/skills/_shared/references/${rel}`), 'utf8'));
  const own = read('phase-boundary.md');
  strictEqual(own.length, 2, 'the entry and the completion');
  const advice = read('entry-routing-contract.md').find((b) => b.startsWith("TEXT_DIR='<the directory holding advice.json>'"));
  ok(advice, 'the boundary block of § Session advice');
  // Contract: each value the agent fills has its line; absent, a case would
  // run an unfilled block and prove nothing.
  const fill = (block, values) => {
    let b = block.replaceAll('<plugin-root>', F.P.root);
    for (const [k, v] of Object.entries(values)) {
      const line = new RegExp(`^${k}='<[^'\\n]*'$`, 'm');
      ok(line.test(b), `the block has ${k} to fill`);
      b = b.replace(line, () => `${k}='${v}'`);
    }
    return b;
  };
  const enter = (sh, dir, phase, { entered = '', host = 'claude', env = {} } = {}) => F.runBlock(sh, dir, fill(own[0], { PHASE: phase, HOST: host, CONTINUE_DIR: entered }), env);
  const complete = (sh, dir, phase, { noRun = '', host = 'claude', env = {} } = {}) => F.runBlock(sh, dir, fill(own[1], { PHASE: phase, NO_RUN: noRun, HOST: host }), env);
  const boundary = async (sh, dir, { at = 'start-phase', to = '', entered = '', host = 'claude', env = {} } = {}) => {
    const b = fill(advice, { BOUNDARY: at, TO_PHASE: to, ENTERED_DIR: entered, CONTINUE_HOST: host, CLOSE_DIR: '' })
      .replace(/^TEXT_DIR='<the directory holding advice\.json>'$/m, () => TEXT_DIR_LINE);
    const r = F.runBlock(sh, dir, await F.withTexts(b, { 'advice.json': JSON.stringify({ command: `/${F.P.name}:start`, resumes: 'w-1' }) }), env);
    return { ...r, dir: /^CONTINUE_DIR=(.+)$/m.exec(r.stdout)?.[1] ?? '', goes: /^continue: (\S+)/m.exec(r.stdout)?.[1] ?? null };
  };
  return { enter, complete, boundary };
}
