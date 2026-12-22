// ADR-0074 Decision 4, item 1 (W1a) — the critique finalize judges the
// interactive critique cap: with interactive continuation on, after the
// settle that counts the round, the block runs critique-cap-dispose on the
// attempt it settled and the findings file in its text directory, in every
// persona. One case per disposition, through the committed runbook's own
// blocks in bash (the real runner, a companion that answers at once):
//
//   - below the cap it goes on (with dispatch_target on the round's outcome
//     is recorded), the verb form's terminal write as before;
//   - at the cap with every open MAJOR deferred, the known limits are
//     recorded and it goes on;
//   - at the cap with a CRITICAL open, the gate critique-cap is set and the
//     last write is the owner-decision form;
//   - at the cap with a MAJOR open, the block stops after the settle: no
//     phase note, no last write; deferred, the same text directory runs
//     again to the end;
//   - with continuation off, nothing of this runs.

for (const name of Object.keys(process.env)) if (name.startsWith('AGENTIC_')) delete process.env[name];

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, strictEqual } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { PERSONAS, REPO_ROOT, verbRunbookFixture } from './_verb-runbook-fixture.mjs';

const shell = 'bash';
const RUNTIME = join(REPO_ROOT, 'plugins', 'runtime');
const KEY = 'critique_rounds_interactive';
const textDirOf = (block) => /^TEXT_DIR='([^']+)'$/m.exec(block)[1];

for (const persona of PERSONAS) {
  const fx = await verbRunbookFixture(persona);
  const { P, readWorkflow, dispatchOn, runBlock, withTexts, lastTextDir, withRepo, createWorkflow, stubCompanions } = fx;
  const C = await import(pathToFileURL(P.path('scripts/lib/continuation-records.mjs')).href);
  const docs = fx.committed;
  const blocks = fx.verbBlocks(docs, 'critique');

  // A HOME whose config turns interactive continuation on, and the
  // repository's runtime, which reads it.
  async function on(t, level = 'local') {
    const home = await realpath(tmpDir(t, `${persona}-cap-finalize-home-`));
    if (level === null) return home;
    mkdirSync(join(home, '.agentic-plugins'));
    writeFileSync(join(home, '.agentic-plugins', 'config.toml'), `interactive_continue = "${level}"\n`);
    return home;
  }

  // `counted` rounds already in the workflow's interactive count (limit 3).
  function seed(wf, counted) {
    if (counted === 0) return;
    const doc = {
      v: C.CONTINUATION_VERSION, since: '2026-12-20T00:00:00Z', limit: 3,
      counted: Array.from({ length: counted }, (_, i) => ({ attempt: `review-20261220T00000${i}Z-00000${i}`, at: '2026-12-20T00:00:00Z' })),
    };
    const text = readFileSync(wf, 'utf8');
    const end = text.indexOf('\n---\n', 4);
    writeFileSync(wf, `${text.slice(0, end)}\n${KEY}: ${JSON.stringify(C.encodeDocument(KEY, doc))}${text.slice(end)}`);
  }

  // One critique: the dispatch block launches a run, and the finalize settles
  // it with `findings` written beside its texts.
  async function critique(dir, wf, companions, env, findings, { note = '### Ensemble synthesis: fixture' } = {}) {
    let r = runBlock(shell, dir, await withTexts(blocks.dispatch, { 'prompt.xml': '<task>fixture</task>' }), { ...env, AGENTIC_COMPANIONS_ROOT: companions });
    strictEqual(r.status, 0, r.stderr);
    const runDir = lastTextDir();
    const b = await fx.finalize(docs, 'critique', { runDir, note });
    writeFileSync(join(textDirOf(b), 'critique-findings.json'), `${JSON.stringify({ findings })}\n`);
    r = runBlock(shell, dir, b, env);
    return { r, block: b };
  }
  const front = async (wf) => (await readWorkflow(wf)).frontmatter;
  const body = (wf) => readFileSync(wf, 'utf8');
  const OPEN = (id, severity) => ({ id, severity, state: 'open' });
  const DEFERRED = (id) => ({ id, severity: 'MAJOR', state: 'deferred', limit: 'a hand-made file only' });

  describe(`${persona}: the critique finalize at the interactive cap (W1a)`, () => {
    it('below the cap it goes on; at the cap a deferred MAJOR is recorded and it goes on; a CRITICAL sets critique-cap', async (t) => {
      const companions = await stubCompanions();
      const home = await on(t);
      const env = { HOME: home, AGENTIC_RUNTIME_ROOT: RUNTIME };
      try {
        await withRepo(async (dir) => {
          const wf = createWorkflow(dir, 'critique');
          const { r } = await critique(dir, wf, companions, env, [OPEN('C1-F1', 'MAJOR')]);
          strictEqual(r.status, 0, r.stderr);
          const fm = await front(wf);
          strictEqual(C.decodeDocument(KEY, fm[KEY]).doc.counted.length, 1, 'the settle counted the round');
          deepStrictEqual([fm.current_phase, fm.next_step_kind, fm.awaiting_owner_gate], ['summary-complete', 'verb', undefined]);
          // With dispatch_target on, the round's outcome is recorded (C206).
          strictEqual('critique_outcome' in fm, dispatchOn);
        });
        await withRepo(async (dir) => {
          const wf = createWorkflow(dir, 'critique');
          seed(wf, 2);
          const { r } = await critique(dir, wf, companions, env, [DEFERRED('C1-F1')]);
          strictEqual(r.status, 0, r.stderr);
          const fm = await front(wf);
          deepStrictEqual([fm.current_phase, fm.awaiting_owner_gate], ['summary-complete', undefined]);
          match(body(wf), /### Critique cap: known limits recorded/);
        });
        await withRepo(async (dir) => {
          const wf = createWorkflow(dir, 'critique');
          seed(wf, 2);
          // An OWNER_GATE the shell inherited is not the block's: the cap is
          // still judged, and its gate set (peer round W1a #10).
          const { r } = await critique(dir, wf, companions, { ...env, OWNER_GATE: 'scope-routing' }, [OPEN('C1-F1', 'CRITICAL')]);
          strictEqual(r.status, 0, r.stderr);
          match(r.stderr, /owner gate critique-cap is set/);
          const fm = await front(wf);
          deepStrictEqual([fm.awaiting_owner_gate, fm.next_step_kind, fm.terminal_marker === true], ['critique-cap', 'owner-decision', false]);
          match(body(wf), /### Critique cap reached/);
        });
      } finally {
        await rm(companions, { recursive: true, force: true });
      }
    });

    it('an open MAJOR at the cap stops the block after the settle; deferred, the same text directory runs to the end; off, nothing is judged', async (t) => {
      const companions = await stubCompanions();
      const home = await on(t);
      const env = { HOME: home, AGENTIC_RUNTIME_ROOT: RUNTIME };
      try {
        await withRepo(async (dir) => {
          const wf = createWorkflow(dir, 'critique');
          seed(wf, 2);
          const { r, block } = await critique(dir, wf, companions, env, [OPEN('C1-F1', 'MAJOR')]);
          strictEqual(r.status, 1, r.stdout);
          match(r.stderr, /interactive cap refused this round/);
          const fm = await front(wf);
          ok(fm.current_phase !== 'summary-complete' && fm.current_phase !== 'phase-2-presented', fm.current_phase);
          ok(!body(wf).includes('### Ensemble synthesis: fixture'), 'no phase note');
          // With dispatch_target on, the findings file is pinned: a changed
          // one takes a fresh text directory; off, the same one runs again.
          if (dispatchOn) return;
          writeFileSync(join(textDirOf(block), 'critique-findings.json'), `${JSON.stringify({ findings: [DEFERRED('C1-F1')] })}\n`);
          const again = runBlock(shell, dir, block, env);
          strictEqual(again.status, 0, again.stderr);
          strictEqual((await front(wf)).current_phase, 'summary-complete');
        });
        await withRepo(async (dir) => {
          // Off, set in the config: the same open MAJOR passes. Unset is no longer
          // off (the default level is local).
          const wf = createWorkflow(dir, 'critique');
          seed(wf, 2);
          const { r } = await critique(dir, wf, companions, { AGENTIC_RUNTIME_ROOT: RUNTIME, HOME: await on(t, 'off') }, [OPEN('C1-F1', 'MAJOR')]);
          strictEqual(r.status, 0, r.stderr);
          const fm = await front(wf);
          deepStrictEqual([fm.current_phase, fm.awaiting_owner_gate], ['summary-complete', undefined]);
          strictEqual(C.decodeDocument(KEY, fm[KEY]).doc.counted.length, 2, 'nothing counted with continuation off');
        });
      } finally {
        await rm(companions, { recursive: true, force: true });
      }
    });
  });
}
