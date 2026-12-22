// ADR-0074 Decisions 4 and 5 (W1a) — the continuation chain's happy path,
// end to end through the committed runbooks' own blocks, in every shell the
// runbooks run in (large tier: it resolves the executor from this process's
// ancestry): with interactive continuation on, the completion block of
// § Session advice after a verb's last write takes the next step's claim,
// writes its basis and prints `continue:` and CONTINUE_DIR; the next verb's
// resume, entered with it, passes the basis to its append, which reports
// that it compared it; that verb's completion, given the directory as
// ENTERED_DIR, ends the claim and releases the directory. One branch that
// takes a claim runs here too, once, in bash: a write between the claim and
// the entry is refused by the append (exit 11, nothing written), and the
// claim ends stopped. The paths that take no claim run in
// test-continue-boundary-runbook.mjs.

for (const name of Object.keys(process.env)) if (name.startsWith('AGENTIC_') || name.startsWith('CLAUDE_')) delete process.env[name];

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, strictEqual } from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { PERSONAS, REPO_ROOT, SHELLS, TEXT_DIR_LINE, fill, verbRunbookFixture } from './_verb-runbook-fixture.mjs';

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

  // A HOME whose config sets the level, and the session a claim needs: this
  // test's own process is an ancestor of every block it runs.
  async function envOf(t, level) {
    const home = await realpath(tmpDir(t, `${persona}-boundary-home-`));
    mkdirSync(join(home, '.agentic-plugins'));
    writeFileSync(join(home, '.agentic-plugins', 'config.toml'), `interactive_continue = "${level}"\n`);
    return { HOME: home, AGENTIC_RUNTIME_ROOT: RUNTIME, CLAUDE_CODE_SESSION_ID: `sess-${persona}`, CLAUDE_PID: String(process.pid) };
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
    b = fill(b, CLOSE_LINE, "CLOSE_DIR=''");
    b = await withTexts(fill(b, ADVICE_LINE, TEXT_DIR_LINE), { 'advice.json': JSON.stringify(advice) });
    return { block: b, dir: /^TEXT_DIR='([^']+)'$/m.exec(b)[1] };
  }
  const claimOf = async (wf) => {
    const raw = (await readWorkflow(wf)).frontmatter.continue_claim;
    return raw === undefined ? null : JSON.parse(raw);
  };

  describe(`${persona}: the continuation chain, end to end (W1a)`, () => {
    for (const sh of SHELLS) {
      it(`${sh}: on, the completion takes the claim and prints CONTINUE_DIR; the next verb enters with its basis; its completion ends the claim`, async (t) => {
        const env = await envOf(t, 'local');
        await withRepo(async (dir) => {
          const wf = await finished(createWorkflow(dir, 'investigate'));
          const { block, dir: cdir } = await boundary();
          const r = runBlock(sh, dir, block, env);
          strictEqual(r.status, 0, r.stderr);
          match(r.stdout, new RegExp(`^continue: verb:frame — /${persona}:frame sample$`, 'm'));
          match(r.stdout, new RegExp(`^CONTINUE_DIR=${cdir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
          const basis = JSON.parse(readFileSync(join(cdir, 'basis.json'), 'utf8'));
          strictEqual((await claimOf(wf)).claim.id, basis.claim_id);
          // The next verb, entered with the directory: its append compares the basis.
          const entered = runBlock(sh, dir, resumeOf('frame').replace("CONTINUE_DIR=''", `CONTINUE_DIR='${cdir}'`), env);
          strictEqual(entered.status, 0, entered.stderr);
          match(entered.stdout, /"basis_checked":true/);
          // Its completion (no next step goes on here) ends the claim and
          // releases the directory it was entered with.
          const done = await boundary({ boundary: '', entered: cdir });
          const end = runBlock(sh, dir, done.block, env);
          strictEqual(end.status, 0, end.stderr);
          const c = await claimOf(wf);
          strictEqual(c.claim, null, JSON.stringify(c));
          strictEqual(c.last.id, basis.claim_id);
          ok(!existsSync(cdir), 'the entered directory is released');
          ok(!existsSync(done.dir), 'the stop released its own directory');
        });
      });
    }

    it('bash: an entry that stops before its basis check (a profile directory left unfilled) ends the claim stopped, writing nothing else (critique of W1a)', async (t) => {
      const env = await envOf(t, 'local');
      await withRepo(async (dir) => {
        const wf = await finished(createWorkflow(dir, 'investigate'));
        const { block, dir: cdir } = await boundary();
        strictEqual(runBlock('bash', dir, block, env).status, 0);
        strictEqual((await claimOf(wf)).claim !== null, true);
        // A profiled verb's resume, its TEXT_DIR placeholder left as written.
        const raw = fx.verbBlocks(fx.committed, 'compose').resume;
        ok(raw.includes("TEXT_DIR='<directory from step 1, or empty>'"));
        const entered = runBlock('bash', dir, raw.replace("CONTINUE_DIR=''", `CONTINUE_DIR='${cdir}'`), env);
        strictEqual(entered.status, 1, entered.stderr);
        match(entered.stderr, /TEXT_DIR is not set/);
        ok(!readFileSync(wf, 'utf8').includes('Phase 0: Resume into'), 'no resume phase written');
        const c = await claimOf(wf);
        deepStrictEqual([c.claim, c.last?.outcome], [null, 'stopped'], JSON.stringify(c) + entered.stderr);
      });
    });

    it('bash: a write between the claim and the entry: the append refuses (exit 11), nothing is written, and the claim ends stopped', async (t) => {
      const env = await envOf(t, 'local');
      await withRepo(async (dir) => {
        const wf = await finished(createWorkflow(dir, 'investigate'));
        const { block, dir: cdir } = await boundary();
        strictEqual(runBlock('bash', dir, block, env).status, 0);
        await S.appendPhase({ workflowPath: wf, host: 'claude', phaseLabel: 'Checkpoint', phaseNote: 'another writer' });
        const before = readFileSync(wf, 'utf8');
        const entered = runBlock('bash', dir, resumeOf('frame').replace("CONTINUE_DIR=''", `CONTINUE_DIR='${cdir}'`), env);
        strictEqual(entered.status, 11, entered.stderr);
        const after = readFileSync(wf, 'utf8');
        ok(!after.includes('Phase 0: Resume into'), 'no resume phase written');
        const c = await claimOf(wf);
        strictEqual(c.claim, null);
        strictEqual(c.last.outcome, 'stopped');
        ok(before !== after, 'only the claim\'s end was written');
      });
    });
  });
}
