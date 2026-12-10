// ADR-0074 Decision 5, item 2 (C1) — the next step's detail its writers
// record: the agent's next-step.json read with its cap and held to the next
// step it describes, before any write; the detail recorded by finish-verb in
// each form, and by append and awaiting-owner-clear when they write a next
// step, built over the record as written (fresh on disk), a verb's or done's
// only from the file and any other kind's with no arguments; the frontmatter
// bound; the CLI's check, its digest and the write that takes both. Medium:
// temporary git repositories, in process, and the CLI for its own branches.

import { describe, it } from 'node:test';
import { deepStrictEqual, ok, rejects, strictEqual, throws } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { personaInfo, personasFor } from './_personas.mjs';
import { tmpDir } from '../_tmp.mjs';

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_')));

function repo(t) {
  const dir = tmpDir(t, 'detail-writer-');
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: cleanEnv() }).trim();
  git('init', '-q', '-b', 'feat/x');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  git('config', 'commit.gpgsign', 'false');
  git('commit', '-q', '--allow-empty', '-m', 'feat: base');
  return { dir, git, head: git('rev-parse', 'HEAD') };
}

for (const persona of personasFor('scripts/lib/continuation-records.mjs')) {
  const P = personaInfo(persona);
  const STATE = P.path('scripts/state.mjs');
  const S = await import(pathToFileURL(STATE).href);
  const profiles = JSON.parse(readFileSync(P.path('persona.json'), 'utf8')).verbs.compose.profiles;

  const begin = async (dir, head, originalRequest = 'detail') => (await S.createWorkflow({
    repoRoot: dir, verb: 'compose', host: 'claude', persona, originalRequest,
    gitBaseline: { branch: 'feat/x', head, status_digest: '' }, env: cleanEnv(),
  })).filePath;
  const detailOf = (filePath) => {
    const { frontmatter, body } = S.parseWorkflowFile(readFileSync(filePath, 'utf8'));
    return { frontmatter, body, projection: S.continuationProjection(frontmatter, body) };
  };
  const input = (args, rationale = null) => ({ args, rationale });
  const bytes = (doc) => Buffer.from(JSON.stringify(doc));
  const COMPOSE = { kind: 'verb', verb: 'compose', confidence: 'HIGH' };

  describe(`${persona}: next-step.json and its rules (ADR-0074 Decision 5, item 2)`, () => {
    it('the file is exactly {args, rationale}, UTF-8, at most the cap', () => {
      deepStrictEqual(S.parseNextStepDetailInput(bytes({ args: { profile: 'x' }, rationale: null })), { args: { profile: 'x' }, rationale: null });
      const refused = [
        [Buffer.alloc(S.NEXT_STEP_INPUT_MAX_BYTES + 1, 0x20), /larger than 16384 bytes/],
        [Buffer.from([0x7b, 0xff, 0x7d]), /not UTF-8/],
        [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes({ args: {}, rationale: null })]), /byte-order mark/],
        [Buffer.from('{"args":{},"rationale":"a\u0000"}'), /NUL/],
        [bytes({ args: {}, rationale: null, extra: 1 }), /unknown member "extra"/],
        [bytes({ args: {} }), /missing member "rationale"/],
        [bytes({ args: [], rationale: null }), /args is not a JSON object/],
        [bytes({ args: {}, rationale: 3 }), /rationale is not text or null/],
        [Buffer.from('[]'), /not a JSON object/],
      ];
      for (const [b, why] of refused) throws(() => S.parseNextStepDetailInput(b), why);
    });

    it('the arguments are held to the next step they describe', () => {
      strictEqual(S.nextStepDetailInputProblem(input({ profile: profiles[0] }), COMPOSE), null);
      strictEqual(S.nextStepDetailInputProblem(input({ decision_size: 'minor', request: 'pick one' }), { kind: 'verb', verb: 'decide', confidence: 'HIGH' }), null);
      strictEqual(S.nextStepDetailInputProblem(input({}, 'nothing left to change'), { kind: 'done', confidence: 'HIGH' }), null);
      const refused = [
        [input({ profile: 'backend' }), COMPOSE, /not a profile of compose/],
        [input({ request: 'pick one' }), { kind: 'verb', verb: 'decide', confidence: 'HIGH' }, /missing field "decision_size"/],
        [input({ profile: 'x' }), { kind: 'verb', verb: 'refine', confidence: 'HIGH' }, /unknown field "profile"/],
        [input({}, 'why'), COMPOSE, /rationale is recorded only for a done/],
        [input({}), { kind: 'done', confidence: 'HIGH' }, /rationale is required for a done/],
        [input({ target: 'x' }), { kind: 'commit', confidence: 'HIGH' }, /must be empty for a commit/],
      ];
      for (const [i, next, why] of refused) ok(why.test(S.nextStepDetailInputProblem(i, next) ?? ''), `${JSON.stringify(i)} ${why}`);
    });
  });

  describe(`${persona}: the writers record the detail (ADR-0074 Decision 5, item 2)`, () => {
    it('finish-verb records a verb\'s arguments from the file, fresh on disk, beside the session', async (t) => {
      const { dir, head } = repo(t);
      const filePath = await begin(dir, head);
      await S.finishVerb({ workflowPath: filePath, host: 'claude', nextAction: 'Go on', nextStep: COMPOSE, nextStepDetail: input({ profile: profiles[0], request: 'implement the plan' }), env: cleanEnv() });
      const { projection } = detailOf(filePath);
      strictEqual(projection.next_step_detail.state, 'fresh');
      deepStrictEqual(projection.next_step_detail.doc.args, { profile: profiles[0], request: 'implement the plan' });
      deepStrictEqual(projection.next_step_session, { state: 'fresh', value: 'either' });
    });

    it('a done next step carries its rationale, which a close reads while fresh and not once stale', async (t) => {
      const { dir, head } = repo(t);
      const filePath = await begin(dir, head);
      await S.finishVerb({ workflowPath: filePath, host: 'claude', nextAction: 'Close', nextStep: { kind: 'done', confidence: 'HIGH' }, nextStepDetail: input({}, 'the change was already on main'), env: cleanEnv() });
      let r = detailOf(filePath);
      strictEqual(S.freshCloseReason(r.frontmatter, r.body), 'the change was already on main');
      await S.appendPhase({ workflowPath: filePath, host: 'claude', phaseLabel: 'Later', phaseNote: 'a later note', env: cleanEnv() });
      r = detailOf(filePath);
      strictEqual(S.freshCloseReason(r.frontmatter, r.body), null);
    });

    it('an owner gate records the owner decision with no arguments and no session', async (t) => {
      const { dir, head } = repo(t);
      const filePath = await begin(dir, head);
      await S.finishVerb({ workflowPath: filePath, host: 'claude', nextAction: 'Owner: pick', nextStep: { kind: 'owner-decision', confidence: 'HIGH' }, ownerGate: { gate: 'scope-routing', anchor: 'routing-recommendation' }, env: cleanEnv() });
      const { frontmatter, projection } = detailOf(filePath);
      strictEqual(projection.next_step_detail.state, 'fresh');
      deepStrictEqual([projection.next_step_detail.doc.args, projection.next_step_detail.doc.session], [{}, null]);
      strictEqual(frontmatter.next_step_session, undefined);
    });

    it('append records a verb\'s detail over the body it writes, a critique run begun included; with no file none', async (t) => {
      const { dir, head } = repo(t);
      const filePath = await begin(dir, head);
      await S.appendPhase({
        workflowPath: filePath, host: 'claude', verb: 'critique', phaseLabel: 'Phase 1', phaseNote: 'a note', event: 'updated',
        nextStep: { kind: 'verb', verb: 'refine', confidence: 'MEDIUM' }, recordDetail: true, nextStepDetail: input({ target: 'C1-F2' }), env: cleanEnv(),
      });
      strictEqual(detailOf(filePath).projection.next_step_detail.state, 'fresh');
      await S.appendPhase({ workflowPath: filePath, host: 'claude', event: 'updated', nextStep: { kind: 'verb', verb: 'refine', confidence: 'MEDIUM' }, recordDetail: true, env: cleanEnv() });
      strictEqual(detailOf(filePath).frontmatter.next_step_detail, undefined);
    });

    it('a pending peer run keeps the detail and drops only the session', async (t) => {
      const { dir, head } = repo(t);
      const filePath = await begin(dir, head);
      await S.recordPendingEnsemble({ workflowPath: filePath, phase: 'compose', ensemble_type: 'plan-verify', run_id: 'plan-verify-20261210T000000Z-abcdef', env: cleanEnv() });
      await S.appendPhase({ workflowPath: filePath, host: 'claude', event: 'updated', nextStep: { kind: 'commit', confidence: 'HIGH' }, recordDetail: true, env: cleanEnv() });
      const { frontmatter, projection } = detailOf(filePath);
      deepStrictEqual([projection.next_step_detail.state, projection.next_step_detail.doc.session], ['fresh', null]);
      strictEqual(frontmatter.next_step_session, undefined);
    });

    it('input that does not fit the next step, or a frontmatter past the bound, writes nothing', async (t) => {
      const { dir, head } = repo(t);
      const filePath = await begin(dir, head);
      const before = readFileSync(filePath);
      await rejects(S.finishVerb({ workflowPath: filePath, host: 'claude', nextAction: 'Go on', nextStep: COMPOSE, nextStepDetail: input({ profile: 'backend' }), env: cleanEnv() }), /not a profile of compose \(.*\); nothing was written/);
      deepStrictEqual(readFileSync(filePath), before);
      const other = repo(t);
      const big = await begin(other.dir, other.head, 'x'.repeat(240 * 1024));
      const bigBefore = readFileSync(big);
      await rejects(S.finishVerb({ workflowPath: big, host: 'claude', nextAction: 'Go on', nextStep: { kind: 'commit', confidence: 'HIGH' }, env: cleanEnv() }), /past \d+ bytes/);
      deepStrictEqual(readFileSync(big), bigBefore);
    });
  });

  describe(`${persona}: the CLI's check and the write that takes it`, () => {
    const cli = (cwd, ...args) => spawnSync(process.execPath, [STATE, ...args], { cwd, encoding: 'utf8', env: cleanEnv() });

    it('next-step-detail-check prints the digest the write takes; bytes changed since are refused, writing nothing', async (t) => {
      const { dir, head } = repo(t);
      const filePath = await begin(dir, head);
      const file = join(tmpDir(t, 'detail-input-'), 'next-step.json');
      writeFileSync(file, `${JSON.stringify(input({ target: 'C1-F1' }))}\n`);
      const next = ['--next-step-kind', 'verb', '--next-step-verb', 'refine', '--next-step-confidence', 'HIGH'];
      const check = cli(dir, 'next-step-detail-check', ...next, '--next-step-detail-file', file);
      strictEqual(check.status, 0, check.stderr);
      const sha = check.stdout.trim();
      ok(/^[0-9a-f]{64}$/.test(sha));
      writeFileSync(file, `${JSON.stringify(input({ target: 'C1-F9' }))}\n`);
      const before = readFileSync(filePath);
      const moved = cli(dir, 'append', '--workflow-path', filePath, '--host', 'claude', '--event', 'updated', ...next, '--next-step-detail-file', file, '--next-step-detail-sha256', sha);
      strictEqual(moved.status, 1);
      ok(/changed since next-step-detail-check read it/.test(moved.stderr), moved.stderr);
      deepStrictEqual(readFileSync(filePath), before);
      const again = cli(dir, 'next-step-detail-check', ...next, '--next-step-detail-file', file).stdout.trim();
      const written = cli(dir, 'append', '--workflow-path', filePath, '--host', 'claude', '--event', 'updated', ...next, '--next-step-detail-file', file, '--next-step-detail-sha256', again);
      strictEqual(written.status, 0, written.stderr);
      deepStrictEqual(detailOf(filePath).projection.next_step_detail.doc.args, { target: 'C1-F9' });
    });

    it('the check refuses what the write would, and the file goes with its digest, once', async (t) => {
      const { dir, head } = repo(t);
      const filePath = await begin(dir, head);
      const file = join(tmpDir(t, 'detail-input-'), 'next-step.json');
      writeFileSync(file, `${JSON.stringify(input({ profile: 'backend' }))}\n`);
      const compose = ['--next-step-kind', 'verb', '--next-step-verb', 'compose', '--next-step-confidence', 'HIGH'];
      const bad = cli(dir, 'next-step-detail-check', ...compose, '--next-step-detail-file', file);
      strictEqual(bad.status, 1);
      ok(/not a profile of compose/.test(bad.stderr), bad.stderr);
      const alone = cli(dir, 'append', '--workflow-path', filePath, '--host', 'claude', ...compose, '--next-step-detail-file', file);
      ok(alone.status !== 0 && /go together/.test(alone.stderr), alone.stderr);
      const twice = cli(dir, 'append', '--workflow-path', filePath, '--host', 'claude', ...compose, '--next-step-detail-file', file, '--next-step-detail-file', file);
      ok(twice.status !== 0 && /given more than once/.test(twice.stderr), twice.stderr);
    });
  });
}
