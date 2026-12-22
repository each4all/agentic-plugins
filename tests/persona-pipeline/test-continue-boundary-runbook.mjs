// ADR-0074 Decisions 4 and 5 (W1a) — the continuation boundary, run through
// the committed runbooks' own blocks in bash, in every persona: the
// completion block of § Session advice (entry-routing-contract.md) after a
// verb's last write, and the next verb's Phase 0 resume entered with the
// directory it printed.
//
// The paths that take a claim resolve the executor from the process
// ancestry, so they run in test-continue-chain-e2e.mjs, on the large tier;
// here, once, in bash, the paths that take none:
//
//   - on Codex the check stops (no claim is taken there) and the advice
//     lines print;
//   - with continuation off, the block prints the session advice alone and
//     releases its directory.

for (const name of Object.keys(process.env)) if (name.startsWith('AGENTIC_') || name.startsWith('CLAUDE_')) delete process.env[name];

import { describe, it } from 'node:test';
import { match, ok, strictEqual } from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { PERSONAS, REPO_ROOT, TEXT_DIR_LINE, fill, verbRunbookFixture } from './_verb-runbook-fixture.mjs';

const shell = 'bash';
const RUNTIME = join(REPO_ROOT, 'plugins', 'runtime');
const ADVICE_LINE = "TEXT_DIR='<the directory holding advice.json>'";
const BOUNDARY_LINE = "BOUNDARY='<verb at a verb end; start-phase after a lifecycle phase recorded its completion; close-done after a close without a commit; interrupted when the owner cuts a lifecycle phase short; empty at any other stop>'";
const TO_PHASE_LINE = "TO_PHASE='<with start-phase, the phase id chosen where the phase leads to more than one, or end; empty otherwise>'";
const ENTERED_LINE = "ENTERED_DIR='<the CONTINUE_DIR this step was entered with; empty when the owner typed its command>'";
const HOST_LINE = "CONTINUE_HOST='<claude|codex>'";
const CLOSE_LINE = "CLOSE_DIR='<the directory a close printed as CLOSE_DIR=; empty otherwise>'";

for (const persona of PERSONAS) {
  const fx = await verbRunbookFixture(persona);
  const { P, runBlock, withTexts, withRepo, createWorkflow, readWorkflow } = fx;
  const S = await import(pathToFileURL(P.path('scripts/state.mjs')).href);
  const reference = readFileSync(P.path('core/skills/_shared/references/entry-routing-contract.md'), 'utf8');
  const completion = [...reference.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).find((b) => b.startsWith(ADVICE_LINE));
  ok(completion, 'the completion block of § Session advice');
  const resumeOf = (verb) => {
    const b = fx.verbBlocks(fx.committed, verb).resume;
    return b.replace("TEXT_DIR='<directory from step 1, or empty>'", "TEXT_DIR=''");
  };

  // A HOME whose config sets the level; no session: these paths take no claim.
  async function envOf(t, level) {
    const home = await realpath(tmpDir(t, `${persona}-boundary-home-`));
    mkdirSync(join(home, '.agentic-plugins'));
    writeFileSync(join(home, '.agentic-plugins', 'config.toml'), `interactive_continue = "${level}"\n`);
    return { HOME: home, AGENTIC_RUNTIME_ROOT: RUNTIME };
  }
  const finished = async (wf) => {
    await S.finishVerb({ workflowPath: wf, host: 'claude', nextAction: 'Go on', nextStep: { kind: 'verb', verb: 'frame', confidence: 'HIGH' }, nextStepDetail: { args: { request: 'sample' }, rationale: null } });
    return wf;
  };
  const advice = { command: `/${persona}:frame sample`, resumes: 'w-1' };
  async function boundary({ boundary = 'verb', entered = '', host = 'claude' } = {}) {
    let b = completion.replaceAll('<plugin-root>', P.root);
    b = fill(b, BOUNDARY_LINE, `BOUNDARY='${boundary}'`);
    b = fill(b, TO_PHASE_LINE, "TO_PHASE=''");
    b = fill(b, ENTERED_LINE, `ENTERED_DIR='${entered}'`);
    b = fill(b, HOST_LINE, `CONTINUE_HOST='${host}'`);
    if (boundary !== 'close-done') b = fill(b, CLOSE_LINE, "CLOSE_DIR=''");
    b = await withTexts(fill(b, ADVICE_LINE, TEXT_DIR_LINE), { 'advice.json': JSON.stringify(advice) });
    return { block: b, dir: /^TEXT_DIR='([^']+)'$/m.exec(b)[1] };
  }
  const claimOf = async (wf) => {
    const raw = (await readWorkflow(wf)).frontmatter.continue_claim;
    return raw === undefined ? null : JSON.parse(raw);
  };

  describe(`${persona}: the continuation boundary, run (W1a)`, () => {
    it('on Codex: the check stops (no claim is taken there), the advice lines print, and the directory is released', async (t) => {
      const env = await envOf(t, 'local');
      await withRepo(async (dir) => {
        const wf = await finished(createWorkflow(dir, 'investigate'));
        const { block, dir: cdir } = await boundary({ host: 'codex' });
        const r = runBlock(shell, dir, block, env);
        strictEqual(r.status, 0, r.stderr);
        ok(!/^CONTINUE_DIR=/m.test(r.stdout), r.stdout);
        // The check ran and stopped for the host, not the fallback alone.
        match(r.stdout, /^stop: host-no-claim — /m);
        match(r.stdout, new RegExp(`\\$${persona}:frame sample`));
        strictEqual(await claimOf(wf), null, 'no claim on Codex');
        ok(!existsSync(cdir), 'released');
      });
    });

    // Engineer's no-change close (owner decision O2): the close keeps its
    // result in a directory it prints; a workflow outside a macro ends the
    // chain there, and the boundary block releases that directory.
    if (persona === 'engineer') it('a close outside a macro: the close prints CLOSE_DIR; close-done stops (end of the deliverable) and releases it', async (t) => {
      const env = await envOf(t, 'local');
      const commit = readFileSync(P.path('commands/commit.md'), 'utf8');
      const region = commit.slice(commit.indexOf('<!-- pipeline:begin commit-close -->'), commit.indexOf('<!-- pipeline:end commit-close -->'));
      const close = [...region.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).find((b) => b.includes('--mode close'));
      await withRepo(async (dir) => {
        const wf = createWorkflow(dir, 'investigate');
        await S.finishVerb({ workflowPath: wf, host: 'claude', nextAction: 'Done', nextStep: { kind: 'done', confidence: 'HIGH' }, nextStepDetail: { args: {}, rationale: 'nothing to change' } });
        const closed = runBlock(shell, dir, close, env);
        strictEqual(closed.status, 0, closed.stderr);
        const closeDir = /^CLOSE_DIR=(.+)$/m.exec(closed.stdout)?.[1];
        ok(closeDir && existsSync(join(closeDir, 'close-result.json')), closed.stdout);
        strictEqual(JSON.parse(readFileSync(join(closeDir, 'close-result.json'), 'utf8')).close_reason, 'nothing to change');
        let { block, dir: cdir } = await boundary({ boundary: 'close-done' });
        block = fill(block, "CLOSE_DIR='<the directory a close printed as CLOSE_DIR=; empty otherwise>'", `CLOSE_DIR='${closeDir}'`);
        const r = runBlock(shell, dir, block, env);
        strictEqual(r.status, 0, r.stderr);
        match(r.stdout, /^stop: end-of-deliverable/m);
        ok(!/^CONTINUE_DIR=/m.test(r.stdout), r.stdout);
        ok(!existsSync(closeDir), 'the close\'s directory is released');
        ok(!existsSync(cdir), 'its own directory is released');
      });
    });

    it('off: the block prints the session advice alone and releases its directory', async (t) => {
      const env = await envOf(t, 'off');
      await withRepo(async (dir) => {
        await finished(createWorkflow(dir, 'investigate'));
        const { block, dir: cdir } = await boundary();
        const r = runBlock(shell, dir, block, env);
        strictEqual(r.status, 0, r.stderr);
        ok(!/^CONTINUE_DIR=/m.test(r.stdout), r.stdout);
        match(r.stdout, new RegExp(`/${persona}:frame sample`));
        ok(!existsSync(cdir), 'released');
      });
    });
  });
}
