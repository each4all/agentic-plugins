// C120 — the review-scope runbook path end to end, run as written in bash and
// (when installed) zsh, for every persona: a full critique opened and closed,
// a refine's ledger read and record, then a scoped critique, against a real
// repository whose path and text directories hold a space. Large tier
// (scripts/data/test-tiers.json); the regions, the refusal and the fallbacks
// run once, in bash, in test-review-scope-runbook.mjs. The reconcile after a
// close that reopened a refine-cap known limit runs once, in bash, for one
// persona (ADR-0073 Decision 5 item 1, amendment of 2026-12-13).

for (const name of Object.keys(process.env)) if (name.startsWith('AGENTIC_')) delete process.env[name];

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, strictEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { personasFor } from './_personas.mjs';
import { SHELLS, baseEnv, documentRepo, reviewScopeBlocks } from './_review-scope-runbook-fixture.mjs';

for (const persona of personasFor('scripts/lib/review-scope.mjs')) {
  const B = await reviewScopeBlocks(persona);

  describe(`${persona}: the review-scope runbook path, end to end (C120)`, () => {
    for (const shell of SHELLS) {
      it(`${shell}: full critique, refine read and record, scoped critique`, async (t) => {
        const dir = realpathSync(tmpDir(t, `${persona} review scope `));
        const top = join(dir, 'the repo');
        const filePath = await documentRepo(B.state, dir, top);
        // The make's TMPDIR is this test's directory, whose name holds spaces.
        const run = (block) => spawnSync(shell, ['-c', block], { cwd: top, encoding: 'utf8', env: { ...baseEnv(), [B.ROOT_ENV]: B.P.root, ACTIVE: filePath, TMPDIR: dir } });
        // ADR-0059 Decision 9 — the private directory the step makes and marks.
        const made = () => {
          const r = run(B.make);
          strictEqual(r.status, 0, r.stderr);
          return r.stdout.trim();
        };
        const ok0 = (r) => {
          strictEqual(r.status, 0, r.stderr);
          return JSON.parse(r.stdout);
        };

        const first = ok0(run(B.prepare()));
        strictEqual(first.mode, 'full');
        strictEqual(first.generation, 1);
        const LEDGER = first.ledger;
        match(LEDGER, /^[0-9a-f]{16}$/);

        let texts = made();
        writeFileSync(join(texts, 'findings.json'), `${JSON.stringify({ findings: [
          { id: 'NEW', severity: 'MAJOR', location: 'docs/adr.md:5', text: "a 'quoted' $(not run) finding" },
        ] })}\n`);
        const closed = ok0(run(B.close(texts, 1, LEDGER)));
        deepStrictEqual(closed.carry, ['G1-F1']);
        // ADR-0059 Decision 10 — the close recorded the findings and released their directory.
        strictEqual(existsSync(texts), false, 'the findings directory is released');

        const before = ok0(run(B.status));
        deepStrictEqual(before.carry, ['G1-F1']);
        deepStrictEqual(before.recurring, []);

        writeFileSync(join(top, 'docs', 'adr.md'), '# A\n\nContext.\n\nDecision, revised.\n\nConsequences.\n');
        texts = made();
        writeFileSync(join(texts, 'targets.txt'), 'G1-F1\n');
        const attempt = ok0(run(B.record(texts)));
        strictEqual(existsSync(texts), false, 'the targets directory is released');
        strictEqual(attempt.attempt, 'R1');
        deepStrictEqual(attempt.verify, { mode: 'scoped', reason: 'scoped' }, 'Refine-verify may be scoped');

        const second = ok0(run(B.prepare()));
        strictEqual(second.mode, 'scoped', second.reason);
        deepStrictEqual(second.targets, ['G1-F1']);
        deepStrictEqual(second.passages.map((p) => [p.path, p.start, p.end]), [['docs/adr.md', 5, 5]]);
      });
    }
  });
}

describe('founder: a close that reopens a refine-cap known limit, then the reconcile block (ADR-0073 Decision 5 item 1)', () => {
  it('bash: the document changed before the handoff, the reconcile takes the reopened entry out', async (t) => {
    const B = await reviewScopeBlocks('founder');
    const { runInCommandDirectory } = await import(pathToFileURL(B.P.path('scripts/lib/state-root.mjs')).href);
    const dir = realpathSync(tmpDir(t, 'founder review scope limit '));
    const top = join(dir, 'the repo');
    const filePath = await documentRepo(B.state, dir, top);
    const run = (block) => spawnSync('bash', ['-c', block], { cwd: top, encoding: 'utf8', env: { ...baseEnv(), [B.ROOT_ENV]: B.P.root, ACTIVE: filePath, TMPDIR: dir } });
    const ok0 = (r) => {
      strictEqual(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };
    const made = () => {
      const r = run(B.make);
      strictEqual(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    const inProcess = (fn) => runInCommandDirectory(top, fn);

    const first = ok0(run(B.prepare()));
    let texts = made();
    writeFileSync(join(texts, 'findings.json'), `${JSON.stringify({ findings: [{ id: 'NEW', severity: 'MAJOR', location: 'docs/adr.md:5', text: 'the decision is ambiguous' }] })}\n`);
    deepStrictEqual(ok0(run(B.close(texts, first.generation, first.ledger))).carry, ['G1-F1']);

    // The refine run's exit (b) defers it, through the writers in process.
    // The run starts after the critique that fed it closed (M5).
    const RUN = 'rr-20261213T000000Z-abcdef';
    const at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const { frontmatter, body } = B.state.parseWorkflowFile(readFileSync(filePath, 'utf8'));
    writeFileSync(filePath, B.state.assembleWorkflowFile({ ...frontmatter, refine_runs: JSON.stringify({ v: 1, runs: [{
      id: RUN, state: 'open', started_at: at, rejected_batches: 0, final_grant: 'none',
      passes: [{ id: `${RUN}.p1`, state: 'settled', opened_at: at, final: false, recritique_only: false, number: 1, settled_at: at, attempt: { id: 'rv-1', outcome: 'passed' } }],
    }] }) }, body));
    const statement = 'Only a hand-made plan reaches it.';
    const p = await inProcess(() => B.state.proposeLimits({ workflowPath: filePath, proposal: {
      ledger: first.ledger, generation: first.generation, run: RUN, exit: 'b', evidence_attempt: 'rv-1', pass: 1,
      items: [{ finding: 'G1-F1', path: 'docs/adr.md', severity: 'MAJOR', statement }],
    } }));
    const w = await inProcess(() => B.state.writeKnownLimits({ workflowPath: filePath, repoRoot: top, path: 'docs/adr.md', request: {
      limit_decision: p.decision.id,
      upsert: [{ ledger: { id: first.ledger, finding: 'G1-F1' }, severity: 'MAJOR', statement, why: 'It does not change the verdict.', revisit: 'When it does.' }],
    } }));
    strictEqual((await inProcess(() => B.state.deferLimits({ workflowPath: filePath, repoRoot: top, decisionId: p.decision.id, opId: w.op }))).outcome, 'applied');
    ok(readFileSync(join(top, 'docs', 'adr.md'), 'utf8').includes('**K-1**'));

    // The document changes before the handoff, and the next critique
    // reopens the limit by its id.
    const doc = readFileSync(join(top, 'docs', 'adr.md'), 'utf8');
    writeFileSync(join(top, 'docs', 'adr.md'), doc.replace('Context.', 'Context, revised.'));
    const second = ok0(run(B.prepare()));
    strictEqual(second.findings.find((f) => f.id === 'G1-F1').limit, 'K-1', 'the scope names the active limit (C1-F11)');
    texts = made();
    writeFileSync(join(texts, 'findings.json'), `${JSON.stringify({ findings: [{ id: 'G1-F1', reopen: { limit: 'K-1', why: 'fixing it is cheap now' } }] })}\n`);
    const closed = ok0(run(B.close(texts, second.generation, second.ledger)));
    deepStrictEqual(closed.limits_reopened.map((r) => r.k_id), ['K-1']);

    const reconciled = ok0(run(B.reconcileFor(second.generation, second.ledger)));
    deepStrictEqual(reconciled.removed.map((r) => [r.path, r.ids]), [['docs/adr.md', ['K-1']]]);
    const after = readFileSync(join(top, 'docs', 'adr.md'), 'utf8');
    ok(!after.includes('**K-1**'));
    ok(after.includes('Context, revised.'), 'the edit before the handoff stays');
    deepStrictEqual(ok0(run(B.status)).carry, ['G1-F1']);
    // Bound to the close: a generation it did not name fails the block.
    const stale = run(B.reconcileFor(first.generation, second.ledger));
    strictEqual(stale.status, 1);
  });
});
