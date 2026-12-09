// ADR-0074 Decision 4, item 3 (implementation note of 2026-12-09, B2): the
// continued-step claim as the state CLI takes it, through the function the
// CLI calls (continueClaim), on a real workflow in a temporary git checkout,
// with the level, the executor and its liveness as seams. Medium: git. The
// reducer's rules are held in process by test-continue-claim-records.mjs; one
// CLI call covers the dispatcher's flags and exit codes.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, notStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { personaInfo, personasFor } from './_personas.mjs';

const KEY = 'continue_claim';
const NOW = new Date('2026-12-09T05:00:00Z');
const LATER = new Date('2026-12-09T05:10:00Z');
const fp = (starttime) => ({ kind: 'linux_proc_starttime', starttime, command: 'claude', clock: null });
const ME = { host: 'claude', session: 'sess-me', pid: 4242, fingerprint: fp('100') };
const THEM = { host: 'claude', session: 'sess-them', pid: 5151, fingerprint: fp('200') };
const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_')));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...noEnv(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
const level = (stepBudget = 3) => async () => ({ level: 'local', reason: null, detail: null, stepBudget });
const as = (executor) => async () => ({ ok: true, executor });

for (const persona of personasFor('scripts/lib/continue-claim.mjs')) {
  const P = personaInfo(persona);
  const S = await import(pathToFileURL(join(P.root, 'scripts/state.mjs')).href);
  const LIBC = await import(pathToFileURL(join(P.root, 'scripts/lib/continue-claim.mjs')).href);

  describe(`${persona}: continue-claim (ADR-0074 Decision 4, item 3)`, () => {
    async function checkout(t) {
      const repoRoot = tmpDir(t, `${persona}-claim-`);
      git(repoRoot, 'init', '-q', '-b', 'work');
      await writeFile(join(repoRoot, 'a.txt'), 'a\n');
      git(repoRoot, 'add', 'a.txt');
      git(repoRoot, 'commit', '-q', '-m', 'base');
      const head = git(repoRoot, 'rev-parse', 'HEAD');
      await S.createWorkflow({ repoRoot, verb: 'compose', host: 'claude', persona, gitBaseline: { branch: 'work', head, status_digest: '' }, originalRequest: 'claim', env: noEnv() });
      const [workflowPath] = await S.listWorkflowFiles(repoRoot);
      await S.appendPhase({ workflowPath, host: 'claude', event: 'updated', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' }, env: noEnv() });
      return { repoRoot, workflowPath };
    }
    const read = async (w) => S.parseWorkflowFile(await readFile(w, 'utf8'));
    const basis = async (w) => {
      const { frontmatter, body } = await read(w);
      return { expectRevision: frontmatter.revision, expectDigest: S.publicationDigest(frontmatter, body) };
    };
    const claim = (c, over = {}) => S.continueClaim({ workflowPath: c.workflowPath, repoRoot: c.repoRoot, env: noEnv(), now: NOW, resolveLevel: level(), executorOf: as(ME), livenessOf: async () => 'live', ...over });
    const take = async (c, over = {}) => claim(c, { op: 'take', transition: 'verb:critique', ...(await basis(c.workflowPath)), ...over });

    it('takes the claim in one write that moves the revision and changes nothing a reader publishes', async (t) => {
      const c = await checkout(t);
      const before = await read(c.workflowPath);
      const r = await take(c);
      strictEqual(r.state, 'claimed');
      const after = await read(c.workflowPath);
      strictEqual(r.revision, before.frontmatter.revision + 1);
      strictEqual(after.frontmatter.revision, r.revision);
      strictEqual(r.claim.revision, r.revision, 'the claim records the revision its write gave');
      strictEqual(S.publicationDigest(after.frontmatter, after.body), S.publicationDigest(before.frontmatter, before.body));
      deepStrictEqual(after.frontmatter.host_history, before.frontmatter.host_history);
      strictEqual(after.body.replace(/^\n+/, ''), before.body.replace(/^\n+/, ''), 'no phase note');
      const doc = JSON.parse(after.frontmatter[KEY]);
      deepStrictEqual([doc.budget.limit, doc.budget.used, doc.claim.executor, doc.claim.before.next], [3, 1, ME, { kind: 'verb', verb: 'critique', confidence: 'HIGH' }]);
      match(doc.claim.before.tree, /^[0-9a-f]{40}$/);
      match(doc.claim.before.evidence_digest, /^[0-9a-f]{64}$/);
    });

    it('writes nothing with the level off, under an autopilot run, or for a host with no executor', async (t) => {
      const c = await checkout(t);
      const bytes = await readFile(c.workflowPath, 'utf8');
      strictEqual((await take(c, { resolveLevel: async () => ({ level: 'off', reason: 'not-yet-enabled', detail: null, stepBudget: null }) })).state, 'off');
      await take(c, { env: { ...noEnv(), AGENTIC_AUTOPILOT: 'run-1' } }).then(() => { throw new Error('taken under autopilot'); }, (err) => match(err.message, /autopilot/));
      const codex = await take(c, { host: 'codex', executorOf: undefined });
      deepStrictEqual([codex.state, /Codex/.test(codex.diagnostic)], ['executor-unknown', true]);
      strictEqual(await readFile(c.workflowPath, 'utf8'), bytes);
    });

    it('stops when the revision or the publication digest moved since the check read them', async (t) => {
      const c = await checkout(t);
      const b = await basis(c.workflowPath);
      await S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', event: 'updated', phaseLabel: 'Phase 2', phaseNote: 'later', env: noEnv() });
      const bytes = await readFile(c.workflowPath, 'utf8');
      strictEqual((await claim(c, { op: 'take', transition: 'verb:critique', ...b })).state, 'basis-moved');
      const now = await basis(c.workflowPath);
      strictEqual((await claim(c, { op: 'take', transition: 'verb:critique', ...now, expectDigest: 'f'.repeat(64) })).state, 'basis-moved');
      strictEqual(await readFile(c.workflowPath, 'utf8'), bytes);
    });

    it('a live competing executor finds the claim held; one whose liveness cannot be judged too', async (t) => {
      const c = await checkout(t);
      strictEqual((await take(c)).state, 'claimed');
      const bytes = await readFile(c.workflowPath, 'utf8');
      for (const liveness of ['live', 'unknown']) {
        const r = await take(c, { executorOf: as(THEM), livenessOf: async () => liveness });
        deepStrictEqual([r.state, r.claim.executor.session], ['held', 'sess-me']);
      }
      strictEqual(await readFile(c.workflowPath, 'utf8'), bytes);
    });

    it('interrupted after a peer launch: every step, its own rerun included, waits for the run to settle; then the same step is taken over', async (t) => {
      const c = await checkout(t);
      const first = await take(c);
      const runId = 'run-20261209T050100Z-0001';
      await S.recordPendingEnsemble({ workflowPath: c.workflowPath, phase: 'critique', ensemble_type: 'review', run_id: runId, env: noEnv() });
      const gone = { executorOf: as(THEM), livenessOf: async () => 'gone', now: LATER };
      for (const transition of ['verb:refine', 'verb:critique']) {
        const r = await take(c, { ...gone, transition });
        deepStrictEqual([r.state, r.reconcile.facts.map((f) => f.kind)], ['reconcile-first', ['peer']], transition);
        strictEqual(JSON.parse((await read(c.workflowPath)).frontmatter[KEY]).claim.id, first.claim.id, `${transition}: nothing was written`);
      }
      await S.commitEnsemble({ workflowPath: c.workflowPath, run_id: runId, phase: 'critique', ensemble_type: 'review', verdict: 'agreed', summary: 'settled', completed_at: '2026-12-09T05:02:00Z', env: noEnv() });
      const same = await take(c, gone);
      strictEqual(same.state, 'takeover');
      notStrictEqual(same.claim.id, first.claim.id);
      const doc = JSON.parse((await read(c.workflowPath)).frontmatter[KEY]);
      deepStrictEqual([doc.budget.used, doc.last.id, doc.last.outcome, doc.claim.executor.session], [1, first.claim.id, 'abandoned', 'sess-them']);
    });

    it('a peer run left pending outside any claim keeps a new step out too', async (t) => {
      const c = await checkout(t);
      await S.recordPendingEnsemble({ workflowPath: c.workflowPath, phase: 'critique', ensemble_type: 'review', run_id: 'run-20261209T050100Z-0002', env: noEnv() });
      const r = await take(c);
      deepStrictEqual([r.state, r.reconcile.facts.map((f) => f.kind)], ['reconcile-first', ['peer']]);
      ok(!(await read(c.workflowPath)).frontmatter[KEY], 'nothing was written');
    });

    it('interrupted after a partial package commit: the marked commit admits the commit step alone', async (t) => {
      const c = await checkout(t);
      const first = await take(c);
      await writeFile(join(c.repoRoot, 'b.txt'), 'b\n');
      git(c.repoRoot, 'add', 'b.txt');
      const { frontmatter } = await read(c.workflowPath);
      git(c.repoRoot, 'commit', '-q', '-m', `feat(x): part one\n\nWorkflow-ID: ${frontmatter.workflow_id}`);
      const r = await take(c, { executorOf: as(THEM), livenessOf: async () => 'gone', transition: 'commit', now: LATER });
      strictEqual(r.state, 'reconcile-first');
      deepStrictEqual(r.reconcile.facts.map((f) => f.kind), ['commit']);
      deepStrictEqual(r.reconcile.facts[0].commits, [git(c.repoRoot, 'rev-parse', 'HEAD').trim()]);
      // Not the interrupted critique's rerun either: only the commit step
      // records the commit.
      const same = await take(c, { executorOf: as(THEM), livenessOf: async () => 'gone', now: LATER });
      deepStrictEqual([same.state, same.reconcile.facts.map((f) => f.kind)], ['reconcile-first', ['commit']]);
      // Once the workflow's next step is the commit, it is taken behind the
      // gone claim, which ends abandoned, the fact named.
      await S.appendPhase({ workflowPath: c.workflowPath, host: 'claude', event: 'updated', nextStep: { kind: 'commit', verb: null, confidence: 'HIGH' }, env: noEnv() });
      const commitStep = await take(c, { executorOf: as(THEM), livenessOf: async () => 'gone', transition: 'commit', now: LATER });
      deepStrictEqual([commitStep.state, commitStep.abandoned, commitStep.reconcile.facts.map((f) => f.kind)], ['claimed', first.claim.id, ['commit']]);
    });

    it('a commit counts only by its Workflow-ID trailer, exactly; a baseline that is no commit is a fact git cannot read', async (t) => {
      const c = await checkout(t);
      const { frontmatter } = await read(c.workflowPath);
      const id = frontmatter.workflow_id;
      const commit = async (name, message) => { await writeFile(join(c.repoRoot, name), `${name}\n`); git(c.repoRoot, 'add', name); git(c.repoRoot, 'commit', '-q', '-m', message); };
      await commit('m1.txt', `docs: mentions Workflow-ID: ${id} in its subject`);
      await commit('m2.txt', `docs: another\n\nWorkflow-ID: ${id}-later`);
      const base = frontmatter.git_baseline.head;
      deepStrictEqual(LIBC.markedCommits({ repoRoot: c.repoRoot, baseline: base, workflowId: id, env: noEnv() }), []);
      await commit('m3.txt', `feat: part\n\nWorkflow-ID: ${id}`);
      deepStrictEqual(LIBC.markedCommits({ repoRoot: c.repoRoot, baseline: base, workflowId: id, env: noEnv() }), [git(c.repoRoot, 'rev-parse', 'HEAD').trim()]);
      strictEqual(LIBC.markedCommits({ repoRoot: c.repoRoot, baseline: 'f'.repeat(40), workflowId: id, env: noEnv() }), null);
      strictEqual(LIBC.markedCommits({ repoRoot: c.repoRoot, baseline: 'nope', workflowId: id, env: noEnv() }), null);
      strictEqual(LIBC.markedCommits({ repoRoot: c.repoRoot, baseline: '0'.repeat(40), workflowId: id, env: noEnv() }).length, 1, 'an unborn baseline reads all of HEAD');
      strictEqual(LIBC.markedCommits({ repoRoot: c.repoRoot, baseline: git(c.repoRoot, 'rev-parse', `${base}^{tree}`), workflowId: id, env: noEnv() }), null, 'a tree is no baseline');
      // HEAD unborn reads none; a HEAD git cannot read is no answer, even
      // under an unborn baseline.
      const unborn = tmpDir(t, `${persona}-unborn-`);
      git(unborn, 'init', '-q', '-b', 'work');
      deepStrictEqual(LIBC.markedCommits({ repoRoot: unborn, baseline: '0'.repeat(40), workflowId: id, env: noEnv() }), []);
      strictEqual(LIBC.markedCommits({ repoRoot: tmpDir(t, `${persona}-nogit-`), baseline: '0'.repeat(40), workflowId: id, env: { ...noEnv(), GIT_CEILING_DIRECTORIES: '/' } }), null);
    });

    it('the budget reached across a resume stops a new step; the owner\'s command after the stop opens a new one', async (t) => {
      const c = await checkout(t);
      const small = { resolveLevel: level(1) };
      const first = await take(c, small);
      await writeFile(join(c.repoRoot, 'a.txt'), 'changed\n');
      const done = await claim(c, { op: 'release', claimId: first.claim.id, outcome: 'done', now: LATER });
      deepStrictEqual([done.state, done.outcome], ['released', 'done']);
      strictEqual((await take(c, { ...small, transition: 'verb:refine' })).state, 'budget-reached');
      const opened = await claim(c, { op: 'open', ...small, now: LATER });
      deepStrictEqual([opened.state, opened.budget.opened_by, opened.budget.used], ['opened', 'owner', 0]);
      strictEqual((await take(c, small)).state, 'claimed');
      strictEqual((await claim(c, { op: 'open', ...small })).state, 'held', 'never over a held claim');
    });

    it('a done with nothing changed is recorded as a no-progress stop, and a repeated release replays it', async (t) => {
      const c = await checkout(t);
      const first = await take(c);
      const r = await claim(c, { op: 'release', claimId: first.claim.id, outcome: 'done', now: LATER });
      deepStrictEqual([r.state, r.outcome], ['no-progress', 'stopped']);
      const again = await claim(c, { op: 'release', claimId: first.claim.id, outcome: 'done', now: LATER });
      deepStrictEqual([again.state, again.outcome], ['replay', 'stopped']);
      strictEqual((await claim(c, { op: 'release', claimId: first.claim.id, outcome: 'done', executorOf: as(THEM) })).state, 'replay');
    });

    it('a lost take response: the same executor asking again for the same step gets its claim back', async (t) => {
      const c = await checkout(t);
      const first = await take(c);
      const again = await take(c);
      deepStrictEqual([again.state, again.claim.id], ['replay', first.claim.id]);
    });

    it('an unreadable claim record is kept: every operation stops on it', async (t) => {
      const c = await checkout(t);
      const text = await readFile(c.workflowPath, 'utf8');
      const end = text.indexOf('\n---\n', 4);
      await writeFile(c.workflowPath, `${text.slice(0, end)}\n${KEY}: "{\\"v\\":1}"${text.slice(end)}`);
      const bytes = await readFile(c.workflowPath, 'utf8');
      strictEqual((await take(c)).state, 'unreadable');
      strictEqual((await claim(c, { op: 'open' })).state, 'unreadable');
      strictEqual((await claim(c, { op: 'release', claimId: 'cs-20261209T050000Z-00000000', outcome: 'done' })).state, 'unreadable');
      strictEqual((await claim(c, { op: 'status' })).state, 'unreadable');
      strictEqual(await readFile(c.workflowPath, 'utf8'), bytes);
    });

    it('two takes from one check: one claims, the other finds the workflow changed', async (t) => {
      const c = await checkout(t);
      const b = await basis(c.workflowPath);
      const results = await Promise.all([ME, THEM].map((e) => claim(c, { op: 'take', transition: 'verb:critique', ...b, executorOf: as(e) })));
      deepStrictEqual(results.map((r) => r.state).sort(), ['basis-moved', 'claimed']);
    });

    it('an archive ends a claim still held, in the archived copy, where no release reaches it', async (t) => {
      const c = await checkout(t);
      const first = await take(c);
      const r = await S.archiveWorkflow({ workflowPath: c.workflowPath, host: 'claude', repoRoot: c.repoRoot, env: noEnv(), now: LATER });
      strictEqual(r.archived, true, JSON.stringify(r));
      const doc = JSON.parse((await read(r.to)).frontmatter[KEY]);
      deepStrictEqual([doc.claim, doc.last.id, doc.last.outcome], [null, first.claim.id, 'abandoned']);
    });

    it('a release whose tree cannot be read (an unmerged index) still ends the claim; a stopped one reads none', async (t) => {
      const c = await checkout(t);
      const first = await take(c);
      const broken = async () => { throw new Error('unmerged index'); };
      const r = await claim(c, { op: 'release', claimId: first.claim.id, outcome: 'done', captureTree: broken, now: LATER });
      deepStrictEqual([r.state, r.outcome], ['released', 'done']);
      const second = await take(c, { now: LATER });
      const never = async () => { throw new Error('the tree was read'); };
      strictEqual((await claim(c, { op: 'release', claimId: second.claim.id, outcome: 'stopped', captureTree: never, now: LATER })).state, 'released');
    });

    it('release, abandon and status read no level, so a step taken before a rollback still ends', async (t) => {
      const c = await checkout(t);
      const first = await take(c);
      const never = async () => { throw new Error('the level was read'); };
      const s = await claim(c, { op: 'status', resolveLevel: never, livenessOf: async () => 'unknown' });
      deepStrictEqual([s.state, s.claim.id, s.liveness, s.remaining], ['current', first.claim.id, 'unknown', 2]);
      const live = await claim(c, { op: 'abandon', claimId: first.claim.id, resolveLevel: never, livenessOf: async () => 'live', now: LATER });
      strictEqual(live.state, 'held', 'a claim whose executor still runs is not abandoned');
      strictEqual(JSON.parse((await read(c.workflowPath)).frontmatter[KEY]).claim.id, first.claim.id);
      const a = await claim(c, { op: 'abandon', claimId: first.claim.id, resolveLevel: never, livenessOf: async () => 'unknown', now: LATER });
      strictEqual(a.state, 'abandoned');
      strictEqual(JSON.parse((await read(c.workflowPath)).frontmatter[KEY]).last.outcome, 'abandoned');
    });

    it('a take whose tree cannot be captured stops, writing nothing', async (t) => {
      const c = await checkout(t);
      const bytes = await readFile(c.workflowPath, 'utf8');
      const broken = async () => { throw new Error('unmerged index'); };
      strictEqual((await take(c, { captureTree: broken })).state, 'tree-unreadable');
      strictEqual((await take(c, { captureTree: async () => null })).state, 'tree-unreadable');
      strictEqual(await readFile(c.workflowPath, 'utf8'), bytes);
    });

    it('a release reads no reconciliation facts: it ends the claim whatever was left, and the next take reads them', async (t) => {
      const c = await checkout(t);
      const first = await take(c);
      const { frontmatter } = await read(c.workflowPath);
      await writeFile(join(c.repoRoot, 'b.txt'), 'b\n');
      git(c.repoRoot, 'add', 'b.txt');
      git(c.repoRoot, 'commit', '-q', '-m', `feat(x): part\n\nWorkflow-ID: ${frontmatter.workflow_id}`);
      const r = await claim(c, { op: 'release', claimId: first.claim.id, outcome: 'abandoned', now: LATER });
      deepStrictEqual([r.state, r.reconcile], ['released', undefined]);
      strictEqual((await take(c, { now: LATER })).state, 'reconcile-first');
    });

    it('a take, or a release that grows nothing, past the frontmatter an entry brief reads: the take stops, the release lands', async (t) => {
      const c = await checkout(t);
      const first = await take(c);
      const text = await readFile(c.workflowPath, 'utf8');
      const end = text.indexOf('\n---\n', 4);
      await writeFile(c.workflowPath, `${text.slice(0, end)}\nzz_padding: ${JSON.stringify('p'.repeat(S.FRONTMATTER_READ_MAX_BYTES))}${text.slice(end)}`);
      await take(c, { executorOf: as(THEM), livenessOf: async () => 'gone', transition: 'verb:refine' }).then(() => { throw new Error('a grown claim was written'); }, (err) => match(err.message, /256|bytes an entry brief reads/));
      const r = await claim(c, { op: 'release', claimId: first.claim.id, outcome: 'abandoned', now: LATER });
      strictEqual(r.state, 'released');
    });

    it('a takeover that leaves a claim held, its record no larger, past the frontmatter an entry brief reads: refused', async (t) => {
      const c = await checkout(t);
      const LONG = { ...ME, session: `sess-${'l'.repeat(100)}` };
      const first = await take(c, { executorOf: as(LONG) });
      strictEqual((await claim(c, { op: 'release', claimId: first.claim.id, outcome: 'abandoned', executorOf: as(LONG), now: LATER })).state, 'released');
      strictEqual((await take(c, { executorOf: as(LONG), now: LATER })).state, 'claimed');
      const text = await readFile(c.workflowPath, 'utf8');
      const end = text.indexOf('\n---\n', 4);
      await writeFile(c.workflowPath, `${text.slice(0, end)}\nzz_padding: ${JSON.stringify('p'.repeat(S.FRONTMATTER_READ_MAX_BYTES))}${text.slice(end)}`);
      const padded = await readFile(c.workflowPath, 'utf8');
      await take(c, { executorOf: as(THEM), livenessOf: async () => 'gone', now: LATER }).then(() => { throw new Error('a held claim was written past the bound'); }, (err) => match(err.message, /bytes an entry brief reads/));
      strictEqual(await readFile(c.workflowPath, 'utf8'), padded, 'nothing was written');
    });

    it('a release goes on only when its step ended done: a stop, and a replay of one, end the chain there', () => {
      deepStrictEqual([S.continueClaimExit({ state: 'released', outcome: 'stopped' }), S.continueClaimExit({ state: 'released', outcome: 'done' }), S.continueClaimExit({ state: 'claimed' })], [2, 0, 0]);
      deepStrictEqual(
        [['claimed'], ['replay'], ['released', 'done'], ['replay', 'done'], ['abandoned'], ['opened']].map(([st, o]) => S.continueClaimGoes(st, o)),
        [true, true, true, true, true, true],
      );
      deepStrictEqual(
        [['no-progress', 'stopped'], ['released', 'stopped'], ['released', 'abandoned'], ['replay', 'stopped'], ['replay', 'abandoned'], ['held'], ['tree-unreadable']].map(([st, o]) => S.continueClaimGoes(st, o)),
        [false, false, false, false, false, false, false],
      );
    });

    it('the CLI prints the answer and exits 2 at a stop (no runtime resolves the level here)', async (t) => {
      const c = await checkout(t);
      const cli = (...args) => spawnSync(process.execPath, [join(P.root, 'scripts/state.mjs'), 'continue-claim', '--workflow-path', c.workflowPath, '--host', 'claude', '--repo-root', c.repoRoot, ...args], { encoding: 'utf8', env: { ...noEnv(), HOME: c.repoRoot, CLAUDE_PLUGIN_ROOT: '' } });
      const status = cli('--op', 'status');
      strictEqual(status.status, 0, status.stderr);
      strictEqual(JSON.parse(status.stdout).state, 'absent');
      const b = await basis(c.workflowPath);
      const taken = cli('--op', 'take', '--transition', 'verb:critique', '--expect-revision', String(b.expectRevision), '--expect-digest', b.expectDigest);
      strictEqual(taken.status, 2, taken.stderr);
      strictEqual(JSON.parse(taken.stdout).state, 'off');
      const bad = cli('--op', 'take', '--transition', 'verb:critique');
      strictEqual(bad.status, 1);
      match(bad.stderr, /--expect-revision/);
      ok(!(await read(c.workflowPath)).frontmatter[KEY]);
    });
  });
}

for (const persona of personasFor('scripts/lib/continue-claim.mjs')) {
  const LIBS = await import(pathToFileURL(join(personaInfo(persona).root, 'scripts/lib/continue-claim.mjs')).href);
  describe(`${persona}: sealed fingerprints (lib/continue-claim.mjs)`, () => {
    it('records a macOS command line only as its sha256, and compares the sealed forms', () => {
      const read = (command) => ({ kind: 'macos_lstart_command', lstart: 'x', command, pinned: { lstart: 'Wed Dec  9 05:00:00 2026', command } });
      const a = LIBS.sealFingerprint(read('claude --prompt secret'), 'darwin-boot/1.2');
      ok(!JSON.stringify(a).includes('secret'), JSON.stringify(a));
      match(a.command, /^sha256:/);
      match(a.pinned.command, /^sha256:/);
      strictEqual(LIBS.sealedComparison(a, LIBS.sealFingerprint(read('claude --prompt secret'), 'darwin-boot/1.2')), 'match');
      strictEqual(LIBS.sealedComparison(a, LIBS.sealFingerprint(read('another'), 'darwin-boot/1.2')), 'unknown', 'the same start under another line: a process may rewrite what ps shows');
      const later = { kind: 'macos_lstart_command', lstart: 'x', command: 'claude --prompt secret', pinned: { lstart: 'Wed Dec  9 05:00:01 2026', command: 'claude --prompt secret' } };
      strictEqual(LIBS.sealedComparison(a, LIBS.sealFingerprint(later, 'darwin-boot/1.2')), 'differ', 'another start: another process');
      strictEqual(LIBS.sealedComparison(a, LIBS.sealFingerprint({ kind: 'macos_lstart_command', lstart: 'x', command: 'c' }, 'darwin-boot/1.2')), 'unknown', 'no pinned reading');
      const linux = LIBS.sealFingerprint({ kind: 'linux_proc_starttime', starttime: '42', command: 'claude --prompt secret' }, 'b/t/p');
      deepStrictEqual([linux.kind, linux.starttime, linux.clock, /^sha256:[0-9a-f]{64}$/.test(linux.command)], ['linux_proc_starttime', '42', 'b/t/p', true]);
      ok(!('pinned' in LIBS.sealFingerprint({ kind: 'macos_lstart_command', lstart: 'x', command: 'c' }, 'darwin-boot/1.2')), 'no pinned reading: none recorded, as a reader requires an object when present');
    });

    it('seals the start a macOS ps printed in the caller\'s locale, which holds the whole line when the reader cannot split a date off', () => {
      // A locale whose date does not parse: ps's line is kept whole as lstart.
      const read = { kind: 'macos_lstart_command', lstart: 'mer.  9 déc. 05:00:00 2026 claude --prompt secret', command: '', pinned: { lstart: 'Wed Dec  9 05:00:00 2026', command: 'claude --prompt secret' } };
      const a = LIBS.sealFingerprint(read, 'darwin-boot/1.2');
      ok(!JSON.stringify(a).includes('secret'), JSON.stringify(a));
      match(a.lstart, /^sha256:[0-9a-f]{64}$/);
      strictEqual(a.pinned.lstart, 'Wed Dec  9 05:00:00 2026', 'the C-locale start alone is kept: it is what a reader compares');
      // A pinned reading that is no C-locale start alone is left out, as a
      // reader would refuse it.
      ok(!('pinned' in LIBS.sealFingerprint({ ...read, pinned: { lstart: read.lstart, command: 'x' } }, 'darwin-boot/1.2')));
    });

    it('names an executor only with a fingerprint a later reader can compare', () => {
      strictEqual(LIBS.comparableFingerprint({ kind: 'linux_proc_starttime', starttime: '1', command: 'sha256:x', clock: 'b/t/p' }), true);
      strictEqual(LIBS.comparableFingerprint({ kind: 'macos_lstart_command', lstart: 'sha256:x', command: 'sha256:y', pinned: { lstart: 'Wed Dec  9 05:00:00 2026', command: 'sha256:y' }, clock: 'darwin-boot/1.2' }), true);
      strictEqual(LIBS.comparableFingerprint({ kind: 'macos_lstart_command', lstart: 'sha256:x', command: 'sha256:y', clock: 'darwin-boot/1.2' }), false, 'no pinned reading');
      strictEqual(LIBS.comparableFingerprint({ kind: 'none', clock: 'b/t/p' }), false);
      strictEqual(LIBS.comparableFingerprint({ kind: 'linux_proc_starttime', starttime: '1', command: 'sha256:x', clock: null }), false, 'no clock');
    });

    it('judges a macOS executor by its own start when the boot time moved with the wall clock', async () => {
      const line = (lstart) => `${lstart} claude --flag`;
      const darwin = (boot, lstart) => ({
        platform: 'darwin', pid: 1, env: {},
        spawnSync: (name) => ({ status: 0, stdout: /sysctl/.test(name) ? `{ sec = ${boot}, usec = 0 } Wed Dec  9 04:00:00 2026` : `${line(lstart)}\n` }),
      });
      const recorded = LIBS.sealFingerprint({ kind: 'macos_lstart_command', lstart: 'Wed Dec  9 05:00:00 2026', command: 'claude --flag', pinned: { lstart: 'Wed Dec  9 05:00:00 2026', command: 'claude --flag' } }, 'darwin-boot/100.0');
      const executor = { host: 'claude', session: 's', pid: 77, fingerprint: recorded };
      const alive = async () => true;
      strictEqual(await LIBS.executorLiveness(executor, { system: darwin(100, 'Wed Dec  9 05:00:00 2026'), alive }), 'live');
      strictEqual(await LIBS.executorLiveness(executor, { system: darwin(160, 'Wed Dec  9 05:00:00 2026'), alive }), 'live', 'the clock was set: the same process');
      strictEqual(await LIBS.executorLiveness(executor, { system: darwin(160, 'Wed Dec  9 06:00:00 2026'), alive }), 'gone', 'another process holds the pid');
      const renamed = { ...darwin(100, 'Wed Dec  9 05:00:00 2026'), spawnSync: (name) => ({ status: 0, stdout: /sysctl/.test(name) ? '{ sec = 100, usec = 0 }' : 'Wed Dec  9 05:00:00 2026 claude-renamed\n' }) };
      strictEqual(await LIBS.executorLiveness(executor, { system: renamed, alive }), 'unknown', 'a rewritten command line is no proof the process is gone');
      strictEqual(await LIBS.executorLiveness(executor, { system: darwin(160, 'Wed Dec  9 05:00:00 2026'), alive: async () => false }), 'gone');
      strictEqual(await LIBS.executorLiveness({ ...executor, fingerprint: { ...recorded, clock: 'b/t/p' } }, { system: darwin(100, 'Wed Dec  9 05:00:00 2026'), alive }), 'unknown', 'a Linux clock read on macOS');
    });

    it('digests the latest usable review attempt and HEAD\'s committed comparison, none recorded reading as none usable', () => {
      // Ledgers the canonical decoder accepts (review-attempts.mjs).
      const fm = (attempts) => ({ current_phase: 'p', review_attempts: attempts === undefined ? undefined : JSON.stringify({ v: 1, attempts, coverage: { history_incomplete: false, reasons: [] } }) });
      const usable = { id: 'a1', phase: 'critique', type: 'review', state: 'closed', outcome: 'concerns', verdict: 'concerns', recorded_at: '2026-12-09T05:00:00Z', tree: { worktree_tree: 'f'.repeat(40) } };
      const none = LIBS.evidenceDigest(fm(undefined));
      strictEqual(LIBS.evidenceDigest(fm([])), none);
      const open = { id: 'x', phase: 'critique', type: 'review', state: 'open' };
      for (const [outcome, reason] of [['failed'], ['degraded'], ['unavailable'], ['malformed'], ['superseded'], [undefined], ['skipped', 'owner-skip'], ['skipped', 'privacy-gate'], ['skipped', 'local-only'], ['skipped', 'unspecified']]) {
        const row = outcome === undefined ? open : { ...usable, id: 'x', outcome, reason, ...(outcome === 'superseded' ? { superseded_by: 'y' } : {}) };
        const digest = LIBS.evidenceDigest(fm([row]));
        match(digest, /^[0-9a-f]{64}$/, `the ledger with an attempt ${outcome ?? 'still open'} decodes`);
        strictEqual(digest, none, `an attempt ${outcome ?? 'still open'} ${reason ?? ''} is no evidence`);
      }
      notStrictEqual(LIBS.evidenceDigest(fm([usable])), none);
      // A compaction that dropped an older attempt, with a failed one added,
      // is no progress: the latest usable attempt is as it was.
      const older = { ...usable, id: 'a0' };
      strictEqual(LIBS.evidenceDigest(fm([usable, { ...usable, id: 'x', outcome: 'failed' }])), LIBS.evidenceDigest(fm([older, usable])));
      // A comparison recorded for HEAD is progress.
      const head = 'c'.repeat(40);
      const withHead = { current_phase: 'p' };
      const bindings = (c) => ({ ...withHead, review_bindings: JSON.stringify({ v: 1, attempts: {}, answers: {}, seen: {}, comparisons: { [head]: c } }) });
      const compared = bindings({ state: 'different', result_tree: 'd'.repeat(40), manifest_sha256: 'e'.repeat(64), paths: [], at: '2026-12-09T05:00:00Z' });
      notStrictEqual(LIBS.evidenceDigest(compared, { head }), LIBS.evidenceDigest(withHead, { head }));
      const base = JSON.parse(compared.review_bindings).comparisons[head];
      const declined = LIBS.evidenceDigest(bindings({ ...base, accepted: false }), { head });
      const accepted = LIBS.evidenceDigest(bindings({ ...base, accepted: true }), { head });
      match(declined, /^[0-9a-f]{64}$/, 'a valid acceptance decodes');
      match(accepted, /^[0-9a-f]{64}$/, 'a valid acceptance decodes');
      notStrictEqual(accepted, declined, 'the owner accepting it is progress');
      strictEqual(declined, LIBS.evidenceDigest(compared, { head }), 'an explicit false is no acceptance');
      // Evidence its own decoder refuses cannot be told: no digest.
      strictEqual(LIBS.evidenceDigest({ ...withHead, review_bindings: JSON.stringify({ comparisons: { [head]: { state: 'different' } } }) }, { head }), null);
      strictEqual(LIBS.evidenceDigest({ ...withHead, review_bindings: '{' }, { head }), null);
      strictEqual(LIBS.evidenceDigest({ ...withHead, review_bindings: '{' }), null, 'with no HEAD read, refused bindings still give no digest');
      strictEqual(LIBS.evidenceDigest({ current_phase: 'p', review_attempts: JSON.stringify({ v: 99, attempts: [usable] }) }), null, 'a later-version ledger');
      strictEqual(LIBS.evidenceDigest(fm([{ ...usable, state: 'open' }])), null, 'an open attempt carrying an outcome: a ledger the decoder refuses');
      notStrictEqual(LIBS.evidenceDigest({ current_phase: 'p', review_attempts: '{' }), none, 'an unreadable ledger is not an empty one');
    });
  });
}
