// ADR-0074 Decision 5, item 2 (C1) — a continued step's first write compares
// the revision and publication digest its check read, under the workflow's
// lock, before anything changes: append (a continued verb's Phase 0),
// awaiting-owner-clear and archive here, in process; Phase 7's execute (inside
// beginCommit, on both its paths, with the commit's projection) and close,
// through the driver against a sandbox repository. Moved is a refusal with
// nothing written (exit 11 and the JSON refusal on the CLI); a claim's write
// between the check and the first write moves only the revision, which the
// claim returns. Medium: temporary git repositories.

import { describe, it } from 'node:test';
import { deepStrictEqual, ok, rejects, strictEqual } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { personaInfo, personasFor, REPO_ROOT } from './_personas.mjs';
import { tmpDir } from '../_tmp.mjs';

const NOW = new Date('2026-12-10T05:00:00Z');
const fp = (starttime) => ({ kind: 'linux_proc_starttime', starttime, command: 'claude', clock: null });
const ME = { host: 'claude', session: 'sess-me', pid: 4242, fingerprint: fp('100') };
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_') && k !== 'ACCEPT_CURRENT_TREE'));
const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...cleanEnv(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trimEnd();

for (const persona of personasFor('scripts/lib/continuation-records.mjs')) {
  const P = personaInfo(persona);
  const STATE = P.path('scripts/state.mjs');
  const S = await import(pathToFileURL(STATE).href);

  async function checkout(t) {
    const repoRoot = tmpDir(t, `${persona}-basis-`);
    gitIn(repoRoot, 'init', '-q', '-b', 'work');
    writeFileSync(join(repoRoot, 'a.txt'), 'a\n');
    gitIn(repoRoot, 'add', 'a.txt');
    gitIn(repoRoot, 'commit', '-q', '-m', 'base');
    const head = gitIn(repoRoot, 'rev-parse', 'HEAD');
    const { filePath: workflowPath } = await S.createWorkflow({ repoRoot, verb: 'compose', host: 'claude', persona, gitBaseline: { branch: 'work', head, status_digest: '' }, originalRequest: 'basis', env: cleanEnv() });
    await S.appendPhase({ workflowPath, host: 'claude', event: 'updated', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' }, env: cleanEnv() });
    return { repoRoot, workflowPath };
  }
  const basisOf = (w) => {
    const { frontmatter, body } = S.parseWorkflowFile(readFileSync(w, 'utf8'));
    return { revision: S.projectRevision?.(frontmatter) ?? (frontmatter.revision ?? 0), digest: S.publicationDigest(frontmatter, body) };
  };
  const resume = (w, basis) => S.appendPhase({ workflowPath: w, host: 'claude', verb: 'critique', phaseLabel: 'Phase 0: Resume', clearNextStep: true, event: 'resumed', basis, env: cleanEnv() });
  const cli = (cwd, ...args) => spawnSync(process.execPath, [STATE, ...args], { cwd, encoding: 'utf8', env: cleanEnv() });

  describe(`${persona}: the first write's basis (ADR-0074 Decision 5, item 2)`, () => {
    it('a basis that holds writes and says so; a moved revision or digest writes nothing', async (t) => {
      const { workflowPath } = await checkout(t);
      const held = basisOf(workflowPath);
      strictEqual((await resume(workflowPath, held)).basisChecked, true);
      const stale = held;
      const before = readFileSync(workflowPath);
      await rejects(resume(workflowPath, stale), (err) => err instanceof S.BasisMovedError && err.detail.refused === 'basis-moved' && err.detail.revision_now === stale.revision + 1);
      deepStrictEqual(readFileSync(workflowPath), before);
      // An older writer that changes the record without moving the revision:
      // the digest half catches it.
      const now = basisOf(workflowPath);
      writeFileSync(workflowPath, readFileSync(workflowPath, 'utf8').replace(/\n$/, '\nan edit no revision recorded\n'));
      const edited = readFileSync(workflowPath);
      await rejects(resume(workflowPath, now), (err) => err instanceof S.BasisMovedError && err.detail.digest_moved === true && err.detail.revision_now === now.revision);
      deepStrictEqual(readFileSync(workflowPath), edited);
    });

    it('a record with no revision reads 0; one half alone, or a malformed half, is refused before the lock', async (t) => {
      const { workflowPath } = await checkout(t);
      writeFileSync(workflowPath, readFileSync(workflowPath, 'utf8').replace(/^revision: \d+\n/m, ''));
      const legacy = basisOf(workflowPath);
      strictEqual(legacy.revision, 0);
      strictEqual((await resume(workflowPath, legacy)).basisChecked, true);
      const now = basisOf(workflowPath);
      const before = readFileSync(workflowPath);
      await rejects(resume(workflowPath, { revision: now.revision }), /go together/);
      await rejects(resume(workflowPath, { revision: -1, digest: now.digest }), /whole number/);
      await rejects(resume(workflowPath, { revision: now.revision, digest: 'abc' }), /not a sha256/);
      deepStrictEqual(readFileSync(workflowPath), before);
    });

    it('a claim taken between the check and the first write moves the revision only: the claim\'s revision and the check\'s digest hold', async (t) => {
      const { repoRoot, workflowPath } = await checkout(t);
      const checked = basisOf(workflowPath);
      const taken = await S.continueClaim({
        op: 'take', workflowPath, repoRoot, transition: 'critique', expectRevision: checked.revision, expectDigest: checked.digest,
        env: cleanEnv(), now: NOW, resolveLevel: async () => ({ level: 'local', reason: null, detail: null, stepBudget: 3 }),
        executorOf: async () => ({ ok: true, executor: ME }), livenessOf: async () => 'live',
      });
      strictEqual(taken.state, 'claimed');
      strictEqual((await resume(workflowPath, { revision: taken.revision, digest: checked.digest })).basisChecked, true);
    });

    it('awaiting-owner-clear and archive compare it; a source gone is refused, never a quiet no-op', async (t) => {
      const { repoRoot, workflowPath } = await checkout(t);
      await S.setAwaitingOwner({ workflowPath, host: 'claude', gate: 'scope-routing', anchor: 'r', env: cleanEnv() });
      const stale = basisOf(workflowPath);
      await S.appendPhase({ workflowPath, host: 'claude', phaseLabel: 'meanwhile', phaseNote: 'another write', event: 'updated', env: cleanEnv() });
      const before = readFileSync(workflowPath);
      await rejects(S.clearAwaitingOwner({ workflowPath, host: 'claude', gate: 'scope-routing', nextStep: { kind: 'done', confidence: 'HIGH' }, basis: stale, env: cleanEnv() }), S.BasisMovedError);
      deepStrictEqual(readFileSync(workflowPath), before);
      const cleared = await S.clearAwaitingOwner({ workflowPath, host: 'claude', gate: 'scope-routing', nextStep: { kind: 'done', confidence: 'HIGH' }, basis: basisOf(workflowPath), env: cleanEnv() });
      strictEqual(cleared.basisChecked, true);
      const old = basisOf(workflowPath);
      await S.appendPhase({ workflowPath, host: 'claude', phaseLabel: 'meanwhile', phaseNote: 'another write', event: 'updated', env: cleanEnv() });
      await rejects(S.archiveWorkflow({ workflowPath, host: 'claude', repoRoot, onceOperationKind: 'archive', basis: old, env: cleanEnv() }), S.BasisMovedError);
      ok(existsSync(workflowPath));
      const archived = await S.archiveWorkflow({ workflowPath, host: 'claude', repoRoot, onceOperationKind: 'archive', basis: basisOf(workflowPath), env: cleanEnv() });
      strictEqual(archived.archived, true);
      await rejects(S.archiveWorkflow({ workflowPath, host: 'claude', repoRoot, onceOperationKind: 'archive', basis: old, env: cleanEnv() }), (err) => err instanceof S.BasisMovedError && err.detail.reason === 'source-missing');
      strictEqual((await S.archiveWorkflow({ workflowPath, host: 'claude', repoRoot, onceOperationKind: 'archive', env: cleanEnv() })).reason, 'source-missing');
    });

    it('the CLI prints basis_checked when it held, and the refusal as JSON with exit 11 when it moved', async (t) => {
      const { repoRoot, workflowPath } = await checkout(t);
      const b = basisOf(workflowPath);
      const args = ['append', '--workflow-path', workflowPath, '--host', 'claude', '--phase-label', 'Phase 0', '--event', 'resumed', '--expect-revision', String(b.revision), '--expect-digest', b.digest];
      const ok1 = cli(repoRoot, ...args);
      strictEqual(ok1.status, 0, ok1.stderr);
      deepStrictEqual(JSON.parse(ok1.stdout), { workflow_path: workflowPath, basis_checked: true });
      const moved = cli(repoRoot, ...args);
      strictEqual(moved.status, 11, moved.stderr);
      deepStrictEqual(JSON.parse(moved.stdout), { refused: 'basis-moved', revision_read: b.revision, revision_now: b.revision + 1, digest_moved: true, workflow_path: workflowPath });
      const half = cli(repoRoot, 'append', '--workflow-path', workflowPath, '--host', 'claude', '--expect-revision', String(b.revision));
      ok(half.status === 1 && /go together/.test(half.stderr), half.stderr);
      const twice = cli(repoRoot, ...args, '--expect-digest', b.digest);
      ok(twice.status === 2 && /given more than once/.test(twice.stderr), twice.stderr);
    });

    // Decision 5, item 3 — the chain archives through the checked archive,
    // the Stop gates: given a basis it writes nothing before its compare (no
    // snapshot), and refuses a moved one with exit 11.
    it('the checked archive (stop-archive) compares it before its gates, with no snapshot, and archives once both hold', async (t) => {
      const { repoRoot, workflowPath } = await checkout(t);
      const archive = (b, ...more) => cli(repoRoot, 'stop-archive', '--workflow-path', workflowPath, '--host', 'claude', '--repo-root', repoRoot,
        '--expect-revision', String(b.revision), '--expect-digest', b.digest, ...more);
      const stale = basisOf(workflowPath);
      await S.appendPhase({ workflowPath, host: 'claude', phaseLabel: 'meanwhile', event: 'updated', env: cleanEnv() });
      let before = readFileSync(workflowPath);
      let r = archive(stale);
      strictEqual(r.status, 11, r.stderr);
      strictEqual(JSON.parse(r.stdout).refused, 'basis-moved');
      deepStrictEqual(readFileSync(workflowPath), before);
      // Held, but the gates keep it: not archived, and not even a snapshot.
      r = archive(basisOf(workflowPath));
      strictEqual(r.status, 0, r.stderr);
      strictEqual(JSON.parse(r.stdout).reason, 'gate-not-met');
      deepStrictEqual(readFileSync(workflowPath), before);
      // set-terminal records the next step it writes with its detail.
      const set = cli(repoRoot, 'set-terminal', '--workflow-path', workflowPath, '--host', 'claude', '--terminal-phase', 'commit-complete', '--next-step-kind', 'commit', '--next-step-confidence', 'HIGH');
      strictEqual(set.status, 0, set.stderr);
      const detail = JSON.parse(S.parseWorkflowFile(readFileSync(workflowPath, 'utf8')).frontmatter.next_step_detail);
      deepStrictEqual([detail.for.kind, detail.args], ['commit', {}]);
      writeFileSync(join(repoRoot, 'a.txt'), 'a\nb\n');
      gitIn(repoRoot, 'commit', '-qam', 'docs: land it');
      before = readFileSync(workflowPath);
      r = archive(basisOf(workflowPath), '--head-sha', gitIn(repoRoot, 'rev-parse', 'HEAD'));
      strictEqual(r.status, 0, r.stderr);
      deepStrictEqual([JSON.parse(r.stdout).archived, JSON.parse(r.stdout).basis_checked], [true, true]);
      ok(!existsSync(workflowPath));
    });
  });
}

// -----------------------------------------------------------------------------
// Phase 7: execute's first write (beginCommit, on the commit and the recovery
// paths) and close's.

for (const persona of personasFor('scripts/phase7-commit.mjs')) {
  const P = personaInfo(persona);
  const PHASE7 = P.path('scripts/phase7-commit.mjs');
  const STATE = P.path('scripts/state.mjs');
  const S = await import(pathToFileURL(STATE).href);
  const env = () => ({ ...cleanEnv(), AGENTIC_ORCHESTRATOR_ROOT: resolve(REPO_ROOT, 'plugins/orchestrator') });
  const run = (cwd, args) => {
    const r = spawnSync(process.execPath, [PHASE7, ...args], { cwd, encoding: 'utf8', env: env() });
    return { code: r.status, stdout: r.stdout.trimEnd(), stderr: r.stderr.trimEnd() };
  };
  const state = (cwd, ...args) => execFileSync(process.execPath, [STATE, ...args], { cwd, encoding: 'utf8', env: env() }).trimEnd();

  function sandbox(t) {
    const dir = tmpDir(t, 'phase7-basis-');
    gitIn(dir, 'init', '-q', '-b', 'feat/s');
    gitIn(dir, 'config', 'commit.gpgsign', 'false');
    // Phase 7's own commits run with no GIT_* identity in their environment,
    // and CI has no global one: the sandbox names its own.
    gitIn(dir, 'config', 'user.name', 't');
    gitIn(dir, 'config', 'user.email', 't@t');
    writeFileSync(join(dir, 'release-please-config.json'), readFileSync(resolve(REPO_ROOT, 'release-please-config.json'), 'utf8'));
    writeFileSync(join(dir, '.gitignore'), '.agentic-plugins/state/\n');
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'a.md'), 'a\n');
    gitIn(dir, 'add', '.');
    gitIn(dir, 'commit', '-qm', 'chore: sandbox baseline', '--no-verify');
    return dir;
  }
  function workflow(dir, paths, nextStep = ['--next-step-kind', 'commit']) {
    const wf = state(dir, 'create', '--repo-root', dir, '--verb', 'compose', '--profile', 'code', '--persona', persona,
      '--host', 'claude', '--git-baseline-branch', 'feat/s', '--git-baseline-head', gitIn(dir, 'rev-parse', 'HEAD'),
      '--status-digest', '', '--current-phase', 'phase-0-bootstrap', '--next-action', 'Run skill', '--original-request', 'the change');
    for (const p of paths) state(dir, 'record-composed-file', '--workflow-path', wf, '--path', p, '--op', 'edit');
    state(dir, 'append', '--workflow-path', wf, '--host', 'claude', ...nextStep, '--next-step-confidence', 'HIGH', '--event', 'updated');
    return wf;
  }
  const basisArgs = (wf) => {
    const { frontmatter, body } = S.parseWorkflowFile(readFileSync(wf, 'utf8'));
    return ['--expect-revision', String(frontmatter.revision ?? 0), '--expect-digest', S.publicationDigest(frontmatter, body)];
  };
  // The index byte for byte: a scan that writes back a refreshed stat cache
  // changes it with no entry changed.
  const snapshot = (dir, wf) => ({ head: gitIn(dir, 'rev-parse', 'HEAD'), index: readFileSync(join(dir, '.git', 'index')).toString('base64'), wf: readFileSync(wf, 'utf8') });
  // git runs core.fsmonitor at each index refresh, the scans Phase 7 makes
  // after its read-only precheck and before its first write: the hook edits
  // the workflow there once, as a writer of an older release would, so only
  // the first write's locked compare can catch it.
  const EDIT = 'an edit after the precheck\n';
  const editAtFirstScan = (dir, wf) => {
    const hook = join(dir, '.git', 'edit-once.sh');
    const mark = join(dir, '.git', 'edited');
    writeFileSync(hook, `#!/bin/sh\n[ -e '${mark}' ] || { printf '%s\\n' '${EDIT.trimEnd()}' >> '${wf}'; : > '${mark}'; }\nexit 1\n`, { mode: 0o755 });
    gitIn(dir, 'config', 'core.fsmonitor', hook);
    return () => existsSync(mark);
  };
  const common = (dir, wf) => ['--workflow-path', wf, '--repo-root', dir, '--host', 'claude'];
  const plan = (dir, wf) => JSON.parse(run(dir, ['--mode', 'plan', ...common(dir, wf)]).stdout);

  describe(`${persona}: Phase 7's first write compares the basis and the projection (ADR-0074 Decision 5, item 2)`, () => {
    it('a write after the check, or an edit to a planned path after the plan, is refused with the workflow, index and HEAD as they were', (t) => {
      const dir = sandbox(t);
      writeFileSync(join(dir, 'docs', 'a.md'), 'a\nb\n');
      const wf = workflow(dir, ['docs/a.md']);
      const checked = basisArgs(wf);
      const { projected } = plan(dir, wf);
      ok(/^[0-9a-f]{64}$/.test(projected), String(projected));
      state(dir, 'append', '--workflow-path', wf, '--host', 'claude', '--phase-label', 'meanwhile', '--event', 'updated');
      let before = snapshot(dir, wf);
      let r = run(dir, ['--mode', 'execute', ...common(dir, wf), '--suggested-subjects', ...checked, '--expect-projection', projected]);
      strictEqual(r.code, 11, r.stderr);
      strictEqual(JSON.parse(r.stdout).refused, 'basis-moved');
      deepStrictEqual(snapshot(dir, wf), before);
      // The basis holds now; the planned path changed since the plan, so
      // the refusal comes after Phase 7's scans, which leave the index's
      // bytes as they were.
      writeFileSync(join(dir, 'docs', 'a.md'), 'a\nb\nc\n');
      before = snapshot(dir, wf);
      r = run(dir, ['--mode', 'execute', ...common(dir, wf), '--suggested-subjects', ...basisArgs(wf), '--expect-projection', projected]);
      strictEqual(r.code, 11, r.stderr);
      strictEqual(JSON.parse(r.stdout).reason, 'projection-moved');
      deepStrictEqual(snapshot(dir, wf), before);
      // A projection beside an extra could never match (plan projects none):
      // refused before anything.
      r = run(dir, ['--mode', 'execute', ...common(dir, wf), '--suggested-subjects', ...basisArgs(wf), '--expect-projection', projected, '--include-extra', 'docs/b.md']);
      ok(r.code === 1 && /takes no --include-extra/.test(r.stderr), r.stderr);
      deepStrictEqual(snapshot(dir, wf), before);
      // Both hold: the commit lands and says it compared them.
      r = run(dir, ['--mode', 'execute', ...common(dir, wf), '--suggested-subjects', ...basisArgs(wf), '--expect-projection', plan(dir, wf).projected]);
      strictEqual(r.code, 0, r.stderr);
      deepStrictEqual([JSON.parse(r.stdout).basis_checked, JSON.parse(r.stdout).projection_checked], [true, true]);
    });

    // The driver's precheck refuses every stale basis above before its
    // scans; a write landing after it reaches the first write, whose lock
    // alone catches it.
    it('a write after the read-only precheck is caught by beginCommit\'s lock, on the commit and the recovery path', (t) => {
      const dir = sandbox(t);
      writeFileSync(join(dir, 'docs', 'a.md'), 'a\nb\n');
      const wf = workflow(dir, ['docs/a.md']);
      const checked = basisArgs(wf);
      const { projected } = plan(dir, wf);
      const edited = editAtFirstScan(dir, wf);
      let before = snapshot(dir, wf);
      let r = run(dir, ['--mode', 'execute', ...common(dir, wf), '--suggested-subjects', ...checked, '--expect-projection', projected]);
      strictEqual(r.code, 11, r.stderr);
      ok(edited());
      deepStrictEqual(snapshot(dir, wf), { ...before, wf: `${before.wf}${EDIT}` });
      // The recovery path: the change landed by hand, the tree clean.
      const rec = sandbox(t);
      const wf2 = workflow(rec, ['docs/a.md']);
      writeFileSync(join(rec, 'docs', 'a.md'), 'a\nrecovered\n');
      const id = /^workflow_id: "([^"]+)"$/m.exec(readFileSync(wf2, 'utf8'))[1];
      gitIn(rec, 'commit', '-qam', `docs: land it\n\nWorkflow-ID: ${id}`);
      const checked2 = basisArgs(wf2);
      const edited2 = editAtFirstScan(rec, wf2);
      before = snapshot(rec, wf2);
      r = run(rec, ['--mode', 'execute', ...common(rec, wf2), ...checked2]);
      strictEqual(r.code, 11, r.stderr);
      ok(edited2());
      deepStrictEqual(snapshot(rec, wf2), { ...before, wf: `${before.wf}${EDIT}` });
    });

    it('the recovery path compares it before its first write', (t) => {
      const dir = sandbox(t);
      const wf = workflow(dir, ['docs/a.md']);
      writeFileSync(join(dir, 'docs', 'a.md'), 'a\nrecovered\n');
      const id = /^workflow_id: "([^"]+)"$/m.exec(readFileSync(wf, 'utf8'))[1];
      gitIn(dir, 'commit', '-qam', `docs: land it\n\nWorkflow-ID: ${id}`);
      const checked = basisArgs(wf);
      state(dir, 'append', '--workflow-path', wf, '--host', 'claude', '--phase-label', 'meanwhile', '--event', 'updated');
      const before = snapshot(dir, wf);
      const r = run(dir, ['--mode', 'execute', ...common(dir, wf), ...checked]);
      strictEqual(r.code, 11, r.stderr);
      deepStrictEqual(snapshot(dir, wf), before);
    });

    it('close compares it, and returns the reason only from a fresh done detail', (t) => {
      const dir = sandbox(t);
      const texts = tmpDir(t, 'phase7-basis-texts-');
      const file = join(texts, 'next-step.json');
      writeFileSync(file, `${JSON.stringify({ args: {}, rationale: 'already on main' })}\n`);
      const done = ['--next-step-kind', 'done', '--next-step-confidence', 'HIGH'];
      const sha = state(dir, 'next-step-detail-check', ...done, '--next-step-detail-file', file);
      const wf = workflow(dir, [], ['--next-step-detail-file', file, '--next-step-detail-sha256', sha, '--next-step-kind', 'done']);
      const checked = basisArgs(wf);
      state(dir, 'append', '--workflow-path', wf, '--host', 'claude', '--phase-label', 'meanwhile', '--event', 'updated');
      const before = snapshot(dir, wf);
      let r = run(dir, ['--mode', 'close', ...common(dir, wf), ...checked]);
      strictEqual(r.code, 11, r.stderr);
      deepStrictEqual(snapshot(dir, wf), before);
      // An owner gate set after the check reads as the stale request it is
      // (exit 11), never as the gate's own refusal (exit 1).
      const gated = basisArgs(wf);
      state(dir, 'awaiting-owner-set', '--workflow-path', wf, '--host', 'claude', '--gate', 'scope-routing', '--anchor', 'r');
      r = run(dir, ['--mode', 'close', ...common(dir, wf), ...gated]);
      strictEqual(r.code, 11, r.stderr);
      state(dir, 'awaiting-owner-clear', '--workflow-path', wf, '--host', 'claude', '--gate', 'scope-routing');
      // The detail is stale now (a write followed it): no reason. A
      // projection given is accepted and reported unchecked: a close commits
      // nothing.
      r = run(dir, ['--mode', 'close', ...common(dir, wf), ...basisArgs(wf), '--expect-projection', 'f'.repeat(64)]);
      strictEqual(r.code, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      deepStrictEqual([out.close_reason, out.basis_checked, out.projection_checked], [null, true, false]);
    });

    // The driver reads the basis before its review admission, which may fetch,
    // so its own refusals above never reach beginCommit: the lock's compare is
    // held here, through the function.
    it('a workflow gone since the check is refused as moved, and an in-process caller gets its GIT_OPTIONAL_LOCKS back', async (t) => {
      const dir = sandbox(t);
      const wf = workflow(dir, ['docs/a.md']);
      const checked = basisArgs(wf);
      const gone = `${wf}.gone`;
      for (const mode of ['execute', 'close']) {
        const r = run(dir, ['--mode', mode, ...common(dir, gone), ...checked]);
        strictEqual(r.code, 11, `${mode}: ${r.stderr}`);
        const refusal = JSON.parse(r.stdout);
        strictEqual(refusal.refused, 'basis-moved');
        strictEqual(refusal.reason, 'source-missing');
      }
      // Without a basis it is the plain read failure it always was.
      strictEqual(run(dir, ['--mode', 'close', ...common(dir, gone)]).code, 1);
      const { main } = await import(pathToFileURL(PHASE7).href);
      // The refusal's JSON line goes to this process's standard output, which
      // the test runner reports as output; the CLI runs above check its text.
      const saved = process.env.GIT_OPTIONAL_LOCKS;
      process.env.GIT_OPTIONAL_LOCKS = '1';
      let code;
      try {
        code = await main(['--mode', 'close', ...common(dir, gone), ...checked]);
      } finally {
        const after = process.env.GIT_OPTIONAL_LOCKS;
        if (saved === undefined) delete process.env.GIT_OPTIONAL_LOCKS; else process.env.GIT_OPTIONAL_LOCKS = saved;
        strictEqual(after, '1', 'main() restores the caller\'s GIT_OPTIONAL_LOCKS');
      }
      strictEqual(code, 11);
    });

    it('beginCommit compares it inside its lock, where a write landing after the read is caught', async (t) => {
      const dir = sandbox(t);
      const wf = workflow(dir, ['docs/a.md']);
      const [, revision, , digest] = basisArgs(wf);
      state(dir, 'append', '--workflow-path', wf, '--host', 'claude', '--phase-label', 'meanwhile', '--event', 'updated');
      const before = readFileSync(wf, 'utf8');
      await rejects(S.beginCommit({ workflowPath: wf, host: 'claude', env: env(), basis: { revision: Number(revision), digest } }),
        (err) => err instanceof S.BasisMovedError && err.detail.refused === 'basis-moved');
      strictEqual(readFileSync(wf, 'utf8'), before);
    });

    if (P.capabilities.dispatch_target) {
      it('autopilot mode refuses a moved basis before anything, and its staging-set gate compares it and records the detail', (t) => {
        const dir = sandbox(t);
        writeFileSync(join(dir, 'docs', 'a.md'), 'a\nb\n');
        // A baseline that was not clean: the staging set needs the owner.
        const wf = state(dir, 'create', '--repo-root', dir, '--verb', 'compose', '--profile', 'code', '--persona', persona,
          '--host', 'claude', '--git-baseline-branch', 'feat/s', '--git-baseline-head', gitIn(dir, 'rev-parse', 'HEAD'),
          '--status-digest', 'not-clean', '--current-phase', 'phase-0-bootstrap', '--next-action', 'Run skill', '--original-request', 'the change');
        state(dir, 'record-composed-file', '--workflow-path', wf, '--path', 'docs/a.md', '--op', 'edit');
        state(dir, 'append', '--workflow-path', wf, '--host', 'claude', '--next-step-kind', 'commit', '--next-step-confidence', 'HIGH', '--event', 'updated');
        const auto = (args) => {
          const r = spawnSync(process.execPath, [PHASE7, '--mode', 'autopilot', ...common(dir, wf), ...args], {
            cwd: dir, encoding: 'utf8', env: { ...env(), AGENTIC_AUTOPILOT: 'autopilot-20260930T010203Z-abcdef' },
          });
          return { code: r.status, stdout: r.stdout.trimEnd(), stderr: r.stderr.trimEnd() };
        };
        const checked = basisArgs(wf);
        state(dir, 'append', '--workflow-path', wf, '--host', 'claude', '--phase-label', 'meanwhile', '--event', 'updated');
        const before = snapshot(dir, wf);
        let r = auto(checked);
        strictEqual(r.code, 11, r.stderr);
        strictEqual(JSON.parse(r.stdout).refused, 'basis-moved');
        deepStrictEqual(snapshot(dir, wf), before);
        // A write after the precheck reaches the gate's append, whose lock
        // catches it: no gate, nothing but the write.
        const edited = editAtFirstScan(dir, wf);
        const held = basisArgs(wf);
        const prior = snapshot(dir, wf);
        r = auto(held);
        strictEqual(r.code, 11, r.stderr);
        ok(edited());
        deepStrictEqual(snapshot(dir, wf), { ...prior, wf: `${prior.wf}${EDIT}` });
        // The gate commits nothing: a projection given is left unchecked.
        r = auto([...basisArgs(wf), '--expect-projection', 'f'.repeat(64)]);
        strictEqual(r.code, 0, r.stderr);
        const out = JSON.parse(r.stdout);
        deepStrictEqual([out.action, out.basis_checked, out.projection_checked], ['staging-set', true, false]);
        const fm = S.parseWorkflowFile(readFileSync(wf, 'utf8')).frontmatter;
        strictEqual(fm.awaiting_owner_gate, 'staging-set');
        const detail = JSON.parse(fm.next_step_detail);
        deepStrictEqual([detail.for.kind, detail.args, detail.session], ['owner-decision', {}, null]);
      });
    }

    it('a fresh done detail gives the close its reason', (t) => {
      const dir = sandbox(t);
      const file = join(tmpDir(t, 'phase7-basis-texts-'), 'next-step.json');
      writeFileSync(file, `${JSON.stringify({ args: {}, rationale: 'already on main' })}\n`);
      const sha = state(dir, 'next-step-detail-check', '--next-step-kind', 'done', '--next-step-confidence', 'HIGH', '--next-step-detail-file', file);
      const wf = workflow(dir, [], ['--next-step-detail-file', file, '--next-step-detail-sha256', sha, '--next-step-kind', 'done']);
      const r = run(dir, ['--mode', 'close', ...common(dir, wf)]);
      strictEqual(r.code, 0, r.stderr);
      strictEqual(JSON.parse(r.stdout).close_reason, 'already on main');
    });
  });
}
