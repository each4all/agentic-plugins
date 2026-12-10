// ADR-0074 Decision 6, item 5, and ADR-0031 Decision item 2 — the session a
// verb's last write records for its next step, and the projection that
// carries it: finish-verb's interactive verb form records `either` beside a
// fresh detail, and nothing where the advice would be `same` or `new` or the
// detail cannot describe the step; the projection is version 2 only for a
// runtime at or above the version-2 reader and the default route; the
// backstop line carries a version-2 slot's session. Medium: temporary git
// repositories, in process.

import { describe, it } from 'node:test';
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { personaInfo, personasFor } from './_personas.mjs';
import { tmpDir } from '../_tmp.mjs';

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_') && !k.startsWith('GIT_')));

function repo(t) {
  const dir = tmpDir(t, 'advice-writer-');
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: cleanEnv() }).trim();
  git('init', '-q', '-b', 'feat/x');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  git('config', 'commit.gpgsign', 'false');
  git('commit', '-q', '--allow-empty', '-m', 'feat: base');
  return { dir, git, head: git('rev-parse', 'HEAD') };
}

// A stub runtime of the given version that discovery finds (its manifest and
// the footer capability, a script that renders nothing): the version gate,
// not the discovery, decides.
function runtime(t, version) {
  const root = tmpDir(t, 'advice-runtime-');
  mkdirSync(join(root, '.claude-plugin'), { recursive: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  writeFileSync(join(root, '.claude-plugin', 'plugin.json'), `${JSON.stringify({ name: 'runtime', version })}\n`);
  writeFileSync(join(root, 'scripts', 'footer.mjs'), 'process.exit(0);\n');
  return root;
}

for (const persona of personasFor('scripts/lib/session-advice.mjs')) {
  const P = personaInfo(persona);
  const S = await import(pathToFileURL(P.path('scripts/state.mjs')).href);
  const H = await import(pathToFileURL(P.path('scripts/session-handoff.mjs')).href);

  const begin = async (dir, head) => (await S.createWorkflow({
    repoRoot: dir, verb: 'compose', host: 'claude', persona, originalRequest: 'advice',
    gitBaseline: { branch: 'feat/x', head, status_digest: '' }, env: cleanEnv(),
  })).filePath;
  const finish = (filePath, nextStep, extra = {}) => S.finishVerb({
    workflowPath: filePath, host: 'claude', nextAction: 'Go on', nextStep, env: cleanEnv(), ...extra,
  });
  const recorded = (filePath) => {
    const { frontmatter, body } = S.parseWorkflowFile(readFileSync(filePath, 'utf8'));
    return { frontmatter, session: S.continuationProjection(frontmatter, body).next_step_session };
  };

  // The one next step the writer records for: commit takes no argument.
  const COMMIT = { kind: 'commit', confidence: 'HIGH' };

  describe(`${persona}: the recorded next-step session (ADR-0074 Decision 6, item 5)`, () => {
    it('a commit next step records either, fresh, beside a detail for that step with no arguments', async (t) => {
      const { dir, head } = repo(t);
      const filePath = await begin(dir, head);
      await finish(filePath, COMMIT);
      const { frontmatter, session } = recorded(filePath);
      deepStrictEqual(session, { state: 'fresh', value: 'either' });
      const detail = JSON.parse(frontmatter.next_step_detail);
      deepStrictEqual(detail.for, { ...COMMIT, verb: null });
      strictEqual(detail.session, 'either');
      deepStrictEqual(detail.args, {});
    });

    it('a verb next step with no detail file records nothing: its profile, request and target come only from the file (C1)', async (t) => {
      for (const verb of ['refine', 'frame', 'compose', 'critique', 'decide']) {
        const { dir, head } = repo(t);
        const filePath = await begin(dir, head);
        await finish(filePath, { kind: 'verb', verb, confidence: 'HIGH' });
        const { frontmatter } = recorded(filePath);
        strictEqual(frontmatter.next_step_session, undefined, verb);
        strictEqual(frontmatter.next_step_detail, undefined, verb);
      }
    });

    it("a checkout with another branch out records nothing: the resume route would not find the workflow", async (t) => {
      const { dir, git, head } = repo(t);
      const filePath = await begin(dir, head);
      git('switch', '-q', '-c', 'other');
      await finish(filePath, COMMIT, { cwd: dir });
      strictEqual(recorded(filePath).frontmatter.next_step_session, undefined);
    });

    it('a pending peer run withholds it', async (t) => {
      const { dir, head } = repo(t);
      const filePath = await begin(dir, head);
      await S.recordPendingEnsemble({ workflowPath: filePath, phase: 'compose', ensemble_type: 'plan-verify', run_id: 'plan-verify-20261207T000000Z-abcdef', env: cleanEnv() });
      await finish(filePath, COMMIT);
      strictEqual(recorded(filePath).frontmatter.next_step_session, undefined);
    });

    it('a workflow ready to archive records nothing (a clean seam is new, and the workflow is archived)', async (t) => {
      const { dir, git, head } = repo(t);
      const filePath = await begin(dir, head);
      writeFileSync(join(dir, 'a.txt'), 'a\n');
      git('add', 'a.txt');
      git('commit', '-q', '-m', 'feat: the change');
      await finish(filePath, COMMIT);
      strictEqual(recorded(filePath).frontmatter.next_step_session, undefined);
    });

    it("a later write that changes the record leaves the value stale, so it is not read", async (t) => {
      const { dir, head } = repo(t);
      const filePath = await begin(dir, head);
      await finish(filePath, COMMIT);
      await S.appendPhase({ workflowPath: filePath, host: 'claude', phaseLabel: 'Later', phaseNote: 'a later note', env: cleanEnv() });
      strictEqual(recorded(filePath).session.state === 'fresh', false);
    });
  });

  describe(`${persona}: the projection's version (ADR-0031 Decision item 2)`, () => {
    const workflowWithSession = async (t) => {
      const { dir, head } = repo(t);
      const filePath = await begin(dir, head);
      await finish(filePath, COMMIT);
      return { dir, filePath };
    };

    it('version 2 with the session for a gated runtime and the default route', async (t) => {
      const { dir, filePath } = await workflowWithSession(t);
      const { projection } = await H.computeProjectionForPath({ repoRoot: dir, workflowPath: filePath, readsVersion2: true });
      strictEqual(projection.projection_version, 2);
      strictEqual(projection.next_step_session, 'either');
    });

    it('version 1 without the gate, or with a route of the caller', async (t) => {
      const { dir, filePath } = await workflowWithSession(t);
      for (const opts of [{}, { readsVersion2: true, routing: `${P.commandPrefix}critique` }]) {
        const { projection } = await H.computeProjectionForPath({ repoRoot: dir, workflowPath: filePath, ...opts });
        ok(!('projection_version' in projection) && !('next_step_session' in projection), JSON.stringify(opts));
      }
    });

    it('version 1 once a commit after the write made the workflow ready to archive, the record unchanged', async (t) => {
      const { dir, filePath } = await workflowWithSession(t);
      const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: cleanEnv() }).trim();
      writeFileSync(join(dir, 'a.txt'), 'a\n');
      git('add', 'a.txt');
      git('commit', '-q', '-m', 'feat: the change');
      deepStrictEqual(recorded(filePath).session, { state: 'fresh', value: 'either' }, 'the record still reads fresh');
      const { projection } = await H.computeProjectionForPath({ repoRoot: dir, workflowPath: filePath, readsVersion2: true });
      strictEqual(projection.archive_gate, 'ready_to_archive');
      ok(!('projection_version' in projection) && !('next_step_session' in projection), JSON.stringify(projection));
    });

    it('version 1 when the checkout has another branch out', async (t) => {
      const { dir, filePath } = await workflowWithSession(t);
      execFileSync('git', ['switch', '-q', '-c', 'other'], { cwd: dir, env: cleanEnv() });
      const { projection } = await H.computeProjectionForPath({ repoRoot: dir, workflowPath: filePath, readsVersion2: true });
      ok(!('projection_version' in projection) && !('next_step_session' in projection), JSON.stringify(projection));
    });

    it('version 1 once a later write left the value stale', async (t) => {
      const { dir, filePath } = await workflowWithSession(t);
      await S.appendPhase({ workflowPath: filePath, host: 'claude', phaseLabel: 'Later', phaseNote: 'a later note', env: cleanEnv() });
      const { projection } = await H.computeProjectionForPath({ repoRoot: dir, workflowPath: filePath, readsVersion2: true });
      ok(!('projection_version' in projection) && !('next_step_session' in projection), JSON.stringify(projection));
    });

    it('the standalone project command writes version 1, whatever runtime is found', async (t) => {
      const { dir } = await workflowWithSession(t);
      const saved = process.env.AGENTIC_RUNTIME_ROOT;
      process.env.AGENTIC_RUNTIME_ROOT = join(P.path('.'), '..', 'runtime');
      try {
        const { projection } = await H.runSessionHandoff({ repoRoot: dir });
        ok(projection && !('projection_version' in projection) && !('next_step_session' in projection), JSON.stringify(projection));
      } finally {
        if (saved === undefined) delete process.env.AGENTIC_RUNTIME_ROOT;
        else process.env.AGENTIC_RUNTIME_ROOT = saved;
      }
    });

    it('the gate opens at runtime 0.106.0 and not below, nor with no runtime', async (t) => {
      strictEqual(await H.runtimeReadsProjectionV2(runtime(t, '0.106.0')), true);
      strictEqual(await H.runtimeReadsProjectionV2(runtime(t, '0.105.9')), false);
      strictEqual(await H.runtimeReadsProjectionV2(null), false);
    });
  });

  describe(`${persona}: the terminal write's slot, through runtime discovery`, () => {
    const slotOf = (dir) => JSON.parse(readFileSync(join(dir, P.stateDirRel, 'last-session-handoff.json'), 'utf8'));
    const emitWith = async (t, runtimeRoot) => {
      const { dir, head } = repo(t);
      const filePath = await begin(dir, head);
      const saved = process.env.AGENTIC_RUNTIME_ROOT;
      process.env.AGENTIC_RUNTIME_ROOT = runtimeRoot;
      try {
        await finish(filePath, COMMIT, { emitHandoff: true, cwd: dir });
      } finally {
        if (saved === undefined) delete process.env.AGENTIC_RUNTIME_ROOT;
        else process.env.AGENTIC_RUNTIME_ROOT = saved;
      }
      return slotOf(dir);
    };

    it('the repository runtime (0.106.0 or later) gets version 2', async (t) => {
      const slot = await emitWith(t, join(P.path('.'), '..', 'runtime'));
      strictEqual(slot.projection_version, 2);
      strictEqual(slot.next_step_session, 'either');
    });

    it('a runtime below 0.106.0, or none, gets version 1', async (t) => {
      for (const root of [runtime(t, '0.105.9'), join(tmpDir(t, 'advice-none-'), 'missing')]) {
        const slot = await emitWith(t, root);
        ok(!('projection_version' in slot) && !('next_step_session' in slot), JSON.stringify(slot));
      }
    });
  });

  describe(`${persona}: the backstop line carries a version-2 session`, () => {
    const slot = (dir, extra) => {
      const target = join(dir, P.stateDirRel, 'last-session-handoff.json');
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, `${JSON.stringify({
        workflow_kind: persona, workflow_id: 'compose-20261207T000000Z-abcdef', workflow_path: `${P.workflowDirRel}/compose-20261207T000000Z-abcdef.md`,
        phase: 'summary-complete', next_action: 'x', archive_gate: 'blocked', routing_recommendation: `${P.commandPrefix}resume`, ...extra,
      })}\n`);
    };
    const summary = async (dir) => JSON.parse((await H.pendingHandoffReinjectionLine(dir)).line.match(/\{.*\}/)[0]);

    it('a version-2 slot: the session, and a note that it decides', async (t) => {
      const dir = tmpDir(t, 'advice-backstop-');
      slot(dir, { projection_version: 2, next_step_session: 'either' });
      const s = await summary(dir);
      strictEqual(s.next_step_session, 'either');
      ok(/next_step_session is the session the workflow recorded/.test(s.note), s.note);
    });

    it('a version-1 slot, or a value out of the set, carries none', async (t) => {
      for (const extra of [{}, { projection_version: 2, next_step_session: 'same' }, { next_step_session: 'either' }]) {
        const dir = tmpDir(t, 'advice-backstop-');
        slot(dir, extra);
        strictEqual('next_step_session' in await summary(dir), false, JSON.stringify(extra));
      }
    });
  });
}
