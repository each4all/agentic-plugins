// ADR-0074 Decision 5, item 2 (W1a, Task 8) — the finalize of the personas
// without dispatch_target (founder, designer) records the next step's
// arguments from next-step.json, which the continuation check reads to tell
// the proposal's invocation. Through the committed runbook's own finalize, in
// bash, with no run launched (local-only):
//
//   - with the file, the last write records it (next_step_detail), bound to
//     the next step it names;
//   - without it, the verb form records none;
//   - a next step decide takes decision_size with request: a file without
//     them stops the block before its first write, nothing written;
//   - the convergent variant (designer refine) records it too.

for (const name of Object.keys(process.env)) if (name.startsWith('AGENTIC_')) delete process.env[name];

import { describe, it } from 'node:test';
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { PERSONAS, NEXT_VERB, verbRunbookFixture } from './_verb-runbook-fixture.mjs';

const shell = 'bash';
const textDirOf = (block) => /^TEXT_DIR='([^']+)'$/m.exec(block)[1];
// The arguments of the next step each finalize records, by that next verb.
const ARGS = {
  decide: { request: 'the sample', decision_size: 'minor' },
  compose: { request: 'the sample' },
  critique: {},
};

for (const persona of PERSONAS) {
  const fx = await verbRunbookFixture(persona);
  if (fx.dispatchOn) continue;
  const { runBlock, withRepo, createWorkflow, readWorkflow } = fx;
  const docs = fx.committed;
  async function finalized(dir, verb, detail) {
    const wf = createWorkflow(dir, verb);
    const b = (await fx.finalize(docs, verb)).replace("NO_RUN_REASON=''", () => "NO_RUN_REASON='local-only'");
    if (detail !== null) writeFileSync(join(textDirOf(b), 'next-step.json'), `${JSON.stringify(detail)}\n`);
    return { wf, r: runBlock(shell, dir, b) };
  }
  const detailOf = async (wf) => (await readWorkflow(wf)).frontmatter.next_step_detail;

  describe(`${persona}: next-step.json through the finalize (no dispatch_target)`, () => {
    // frame's next step is decide; refine's (convergent for designer) critique.
    for (const verb of ['frame', 'decide', ...(fx.convergent('refine') ? ['refine'] : [])]) {
      const next = NEXT_VERB[verb];
      it(`${verb} → ${next}: recorded with the file, none without it`, async () => {
        await withRepo(async (dir) => {
          const { wf, r } = await finalized(dir, verb, { args: ARGS[next], rationale: null });
          strictEqual(r.status, 0, r.stderr);
          const recorded = await detailOf(wf);
          ok(typeof recorded === 'string' && recorded.includes('the sample') === ('request' in ARGS[next]), String(recorded));
        });
        await withRepo(async (dir) => {
          const { wf, r } = await finalized(dir, verb, null);
          strictEqual(r.status, 0, r.stderr);
          strictEqual(await detailOf(wf), undefined);
        });
      });
    }

    it('frame → decide: a file without decision_size stops the block before its first write', async () => {
      await withRepo(async (dir) => {
        const { wf, r } = await finalized(dir, 'frame', { args: { request: 'the sample' }, rationale: null });
        strictEqual(r.status, 1, r.stdout);
        ok(r.stderr.includes('next-step.json'), r.stderr);
        // Nothing written: no phase note, and settle (the first write) recorded
        // no review attempt either.
        const before = readFileSync(wf, 'utf8');
        ok(!before.includes('### Ensemble synthesis: fixture'), 'nothing written');
        const fm = (await readWorkflow(wf)).frontmatter;
        deepStrictEqual([fm.review_attempts, fm.ensemble_results], [undefined, undefined]);
      });
    });
  });
}
