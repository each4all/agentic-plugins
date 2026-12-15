// ADR-0073 Decision 5, item 6 (implementation note of 2026-12-15, S9) — the
// Known limits list a critique or refine-verify prompt carries
// (lib/review-limits.mjs, state.mjs readReviewLimits / known-limits-list).
// A K-<n> id is unique within one document only, so every entry is named by a
// qualified id, and only an active refine-cap limit the ledger holds is
// reopened through the critique close; what cannot be read makes the list
// incomplete, never empty.

import { describe, it } from 'node:test';
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

import { tmpDir } from '../_tmp.mjs';
import { personaInfo, personasFor } from './_personas.mjs';

const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_')));
const personas = personasFor('scripts/lib/review-limits.mjs');
deepStrictEqual(personas, ['designer', 'engineer', 'founder']);

const DEFERRED = { id: 'K-1', severity: 'MAJOR', accepted: false, statement: 'Pricing tiers are untested.', why: 'They are hypotheses.', revisit: 'After the pilot.' };
const ACCEPTED = { id: 'K-2', severity: 'MAJOR', accepted: true, statement: 'No churn model.', effect: 'The forecast is a range.', gate: 'critique-cap', decision: '2026-12-15T00:00:00Z', revisit: 'At the next plan.' };
const E1 = { key: 'finding:F1', severity: 'MAJOR', statement: 'Pricing tiers are untested.', why: 'They are hypotheses.', revisit: 'After the pilot.' };

const L = await import(pathToFileURL(personaInfo('engineer').path('scripts/lib/review-limits.mjs')).href);

describe('the Known limits list, in process', () => {
  it('names each entry by its document, so two documents\' K-1 stay apart, and maps only the ledger\'s active limit to its finding', () => {
    const out = L.reviewLimitsList({
      documents: [
        { path: 'a.md', state: 'ok', section: { entries: [DEFERRED] } },
        { path: 'b.md', state: 'ok', section: { entries: [DEFERRED, ACCEPTED] } },
      ],
      ledger: { state: 'ok', ledger_id: 'L1', limits: [{ finding: 'G1-F2', k_id: 'K-1', path: 'b.md' }] },
    });
    strictEqual(out.complete, true);
    deepStrictEqual(out.entries.map((e) => [e.qid, e.ledger_finding, e.reopen, e.state]), [
      ['a.md#K-1', null, 'note', 'deferred'],
      ['b.md#K-1', 'G1-F2', 'ledger', 'deferred'],
      ['b.md#K-2', null, 'note', 'accepted'],
    ]);
    deepStrictEqual([out.entries[2].effect, out.entries[2].gate], ['The forecast is a range.', 'critique-cap']);
  });

  it('lists a ledger limit its section no longer shows, and any source it cannot read, as a problem: the list is then incomplete', () => {
    const out = L.reviewLimitsList({
      documents: [{ path: 'a.md', state: 'ok', section: null }, { path: 'c.md', state: 'unreadable', diagnostic: 'ENOENT' }],
      ledger: { state: 'ok', limits: [{ finding: 'G1-F1', k_id: 'K-1', path: 'a.md' }, { finding: 'G1-F3', k_id: 'K-4', path: 'c.md' }] },
      code: { state: 'later-version', entries: [], diagnostic: 'v 2' },
    });
    strictEqual(out.complete, false);
    deepStrictEqual(out.entries, []);
    deepStrictEqual(out.problems.map((p) => [p.source, p.qid ?? p.path ?? null]), [['document', 'c.md'], ['ledger', 'a.md#K-1'], ['code', null]]);
    strictEqual(L.reviewLimitsList({ ledger: { state: 'unreadable', limits: [] } }).complete, false);
  });

  it('lists an entry the reconcile has yet to settle (reopened, removal outstanding, or rewritten since its decision) as a problem, never as a limit that suppresses its finding', () => {
    const out = L.reviewLimitsList({
      documents: [{ path: 'a.md', state: 'ok', section: { entries: [DEFERRED, ACCEPTED] } }],
      ledger: { state: 'ok', limits: [{ finding: 'G1-F2', k_id: 'K-2', path: 'a.md' }], settling: [{ path: 'a.md', k_id: 'K-1', finding: 'G1-F1' }, { path: 'a.md', k_id: 'K-2', finding: 'G1-F2', reason: 'rewritten' }] },
    });
    strictEqual(out.complete, false);
    deepStrictEqual(out.entries, []);
    deepStrictEqual(out.problems.map((p) => [p.qid, p.finding]), [['a.md#K-1', 'G1-F1'], ['a.md#K-2', 'G1-F2']]);
  });

  it('lists a settling entry its section no longer shows as a problem (its section gone), so the list is never complete without it', () => {
    const out = L.reviewLimitsList({
      documents: [{ path: 'a.md', state: 'ok', section: null }],
      ledger: { state: 'ok', limits: [], settling: [{ path: 'a.md', k_id: 'K-1', finding: 'G1-F1', reason: 'lapsed' }] },
    });
    strictEqual(out.complete, false);
    deepStrictEqual(out.problems.map((p) => [p.qid, p.finding]), [['a.md#K-1', 'G1-F1']]);
  });

  it('a former ledger limit disqualifies only a deferred entry still shown, never one gone or accepted since', () => {
    const sec = (entries) => ({ entries });
    const former = [{ finding: 'G1-F1', k_id: 'K-1', path: 'a.md' }];
    const K1 = { ...E1, id: 'K-1' };
    const shown = L.reviewLimitsList({ documents: [{ path: 'a.md', state: 'ok', section: sec([K1]) }], ledger: { state: 'ok', limits: [], former } });
    strictEqual(shown.complete, false);
    deepStrictEqual([shown.entries.length, shown.problems.map((p) => p.qid)], [0, ['a.md#K-1']]);
    const gone = L.reviewLimitsList({ documents: [{ path: 'a.md', state: 'ok', section: sec([]) }], ledger: { state: 'ok', limits: [], former } });
    deepStrictEqual([gone.complete, gone.problems], [true, []]);
    const accepted = L.reviewLimitsList({ documents: [{ path: 'a.md', state: 'ok', section: sec([{ ...K1, state: 'accepted', effect: 'e' }]) }], ledger: { state: 'ok', limits: [], former } });
    deepStrictEqual([accepted.complete, accepted.entries.map((e) => [e.qid, e.state])], [true, [['a.md#K-1', 'accepted']]]);
  });

  it('names a code limit by its bare id, reopened in the note', () => {
    const out = L.reviewLimitsList({ code: { state: 'ok', entries: [{ id: 'K-3', key: 'finding:F2', state: 'deferred', severity: 'MAJOR', statement: 's', why: 'w', revisit: 'r' }] } });
    deepStrictEqual(out.entries.map((e) => [e.qid, e.source, e.path, e.reopen]), [['K-3', 'code', null, 'note']]);
  });
});

for (const name of personas) {
  const S = await import(pathToFileURL(personaInfo(name).path('scripts/state.mjs')).href);
  describe(`${name}: readReviewLimits reads the sections the record wrote`, () => {
    it('lists each document\'s entries under its qualified id, and an unreadable document as a problem', async (t) => {
      const repoRoot = tmpDir(t, `${name}-limits-list-`);
      writeFileSync(join(repoRoot, 'a.md'), '# A\n');
      writeFileSync(join(repoRoot, 'b.md'), '# B\n');
      await S.createWorkflow({ repoRoot, verb: 'refine', host: 'claude', persona: name, gitBaseline: { branch: 'test', head: '0'.repeat(40), status_digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' }, originalRequest: 'list', env: noEnv() });
      const [workflowPath] = await S.listWorkflowFiles(repoRoot);
      for (const path of ['a.md', 'b.md']) await S.writeKnownLimits({ workflowPath, repoRoot, path, request: { upsert: [E1] }, env: noEnv() });
      const out = await S.readReviewLimits({ workflowPath, repoRoot });
      strictEqual(out.complete, true, JSON.stringify(out.problems));
      deepStrictEqual(out.entries.map((e) => [e.qid, e.reopen]), [['a.md#K-1', 'note'], ['b.md#K-1', 'note']]);
      rmSync(join(repoRoot, 'b.md'));
      const gone = await S.readReviewLimits({ workflowPath, repoRoot });
      strictEqual(gone.complete, false);
      deepStrictEqual(gone.entries.map((e) => e.qid), ['a.md#K-1']);
      deepStrictEqual(gone.problems.map((p) => p.path), ['b.md']);
    });
  });
}

// The deliverable's own documents (C1-F4): a section the workflow's record
// never wrote is read when the deliverable changed its document, and a
// checkout git cannot read makes the list incomplete, never empty.
describe('engineer: readReviewLimits reads the documents the deliverable changed', () => {
  it('lists a section another workflow wrote, and is incomplete when the checkout cannot be read', async (t) => {
    const S = await import(pathToFileURL(personaInfo('engineer').path('scripts/state.mjs')).href);
    const BASE = { branch: 'main', status_digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' };
    // The section text, written by a workflow in a directory of its own.
    const scratch = tmpDir(t, 'limits-list-src-');
    writeFileSync(join(scratch, 'a.md'), '# A\n');
    await S.createWorkflow({ repoRoot: scratch, verb: 'refine', host: 'claude', persona: 'engineer', gitBaseline: { ...BASE, head: '0'.repeat(40) }, originalRequest: 'src', env: noEnv() });
    const [srcPath] = await S.listWorkflowFiles(scratch);
    await S.writeKnownLimits({ workflowPath: srcPath, repoRoot: scratch, path: 'a.md', request: { upsert: [E1] }, env: noEnv() });
    const repoRoot = tmpDir(t, 'limits-list-git-');
    const git = (...args) => execFileSync('git', ['-C', repoRoot, ...args], { env: { ...noEnv(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } }).toString().trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repoRoot, 'a.md'), '# A\n');
    writeFileSync(join(repoRoot, 'other.txt'), 'x\n');
    writeFileSync(join(repoRoot, '.gitignore'), '.agentic-plugins/\n');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    await S.createWorkflow({ repoRoot, verb: 'critique', host: 'claude', persona: 'engineer', gitBaseline: { ...BASE, head: git('rev-parse', 'HEAD') }, originalRequest: 'list', env: noEnv() });
    const [workflowPath] = await S.listWorkflowFiles(repoRoot);
    writeFileSync(join(repoRoot, 'a.md'), readFileSync(join(scratch, 'a.md'), 'utf8'));
    const out = await S.readReviewLimits({ workflowPath, repoRoot });
    strictEqual(out.complete, true, JSON.stringify(out.problems));
    deepStrictEqual(out.entries.map((e) => [e.qid, e.state]), [['a.md#K-1', 'deferred']]);
    git('update-index', '--assume-unchanged', 'other.txt');
    const blind = await S.readReviewLimits({ workflowPath, repoRoot });
    strictEqual(blind.complete, false);
    deepStrictEqual(blind.problems.map((p) => p.source), ['deliverable']);
  });
});

// The prompts that carry the list (ADR-0073 Decision 5, item 6): each
// critique and refine-verify template of each persona, and the scoped ones;
// Plan-verify, which reviews a plan and not a deliverable with limits, does not.
describe('the review templates carry the Known limits block, and Plan-verify does not', () => {
  const CARRY = {
    engineer: ['Review (critique phase', 'Adversarial-scan (critique phase', 'Refine-verify (refine phase)'],
    founder: ['Review (critique phase', 'Adversarial-scan (critique phase', 'Refine-verify (refine phase)'],
    designer: ['Review (critique phase)', 'Refine-verify (refine phase)'],
  };
  const section = (text, head) => {
    const start = text.indexOf(`\n### ${head}`);
    if (start < 0) return null;
    const end = text.indexOf('\n### ', start + 1);
    return text.slice(start, end < 0 ? undefined : end);
  };
  for (const [name, heads] of Object.entries(CARRY)) {
    it(name, () => {
      const text = readFileSync(personaInfo(name).path('core/skills/_shared/references/ensemble-protocol.md'), 'utf8');
      for (const head of [...heads, 'Scoped re-check']) {
        const s = section(text, head);
        const blocks = (s ?? '').split('{the <known_limits> block of § Known limits in review prompts;').length - 1;
        const replies = (s ?? '').split('Then a REOPEN line for each listed known limit shown wrong').length - 1;
        deepStrictEqual([head, blocks, replies], [head, head === 'Scoped re-check' ? 2 : 1, head === 'Scoped re-check' ? 2 : 1]);
      }
      ok(!section(text, 'Plan-verify (compose phase)').includes('<known_limits>'), 'Plan-verify carries no list');
      ok(text.includes('### Known limits in review prompts (ADR-0073 Decision 5, item 6)'));
      // The region itself, not only its placeholders: the read, the reopened
      // entries judged afresh, and the carried reopening mapped to the ledger.
      const region = text.slice(text.indexOf('<!-- pipeline:begin ensemble-known-limits -->'), text.indexOf('<!-- pipeline:end ensemble-known-limits -->'));
      const flat = region.replace(/\s+/g, ' ');
      ok(/state\.mjs" known-limits-list \\? ?--workflow-path/.test(flat), 'the read command');
      for (const needle of ['An entry marked "reopened" is no limit: judge it afresh', 'marked "reopened" whose `reopen` is `ledger` (a refine-verify reported it) is that same reopening', 'never as a plain unresolved finding', '"verdict": "unresolved"']) ok(flat.includes(needle), needle);
    });
  }
});
