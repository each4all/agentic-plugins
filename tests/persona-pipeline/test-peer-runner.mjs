// plugins/<persona>/scripts/peer-runner.mjs unit tests (ADR-0023 PR-B/PR-C),
// run once for every persona the persona-pipeline manifest generates the unit
// into (ADR-0066 Decision 5). Persona values come from personaInfo().
//
// Covers the persona peer-runner primitive without invoking real peer CLIs:
// tests build a fake companions discovery root and fake companion script, then
// exercise ledger creation, status, cancellation, sweep reconciliation, and
// bounded retention under a temp repo root.
//
// tests/plugin-shape/test-peer-runner-spawn-parity.mjs pins the spawn shape
// across copies separately.
//
// Its fixtures write workflows as the owner, on the default process.env:
// every inherited AGENTIC_* variable is dropped at load (./_drop-session.mjs),
// checked under a planted autopilot session at the end of the file.
//
// Run via `node --test tests/persona-pipeline/test-peer-runner.mjs`.

import { runPlanted } from './_drop-session.mjs';
import { describe, it } from 'node:test';
import { EventEmitter } from 'node:events';
import { strictEqual, ok, deepStrictEqual, rejects } from 'node:assert/strict';
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { personasFor, personaInfo } from './_personas.mjs';
import { PIPE_FLOOR_BYTES, pipeEnv, runThroughPipe } from './_pipe-output.mjs';
import { describeRunIdAllocator, runbookRunIdPrefixes } from './_run-id-allocator.mjs';

// One allowed set for every persona copy: the prefixes all persona runbooks use.
const PERSONA_RUN_ID_PREFIXES = runbookRunIdPrefixes(
  personasFor('scripts/peer-runner.mjs').map((persona) => personaInfo(persona).root),
  { withEnsembleTypes: true },
);

async function exists(path) {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function writeFakeCompanions(root) {
  const companionsRoot = join(root, 'fake-companions');
  await mkdir(companionsRoot, { recursive: true });
  await writeFile(join(companionsRoot, 'discover-peer.mjs'), `
export async function discoverPeerCompanion({ peer } = {}) {
  if (peer !== 'claude' && peer !== 'codex') {
    return { ok: false, reason: 'bad peer' };
  }
  return { ok: true, path: new URL('./' + peer + '-companion.mjs', import.meta.url).pathname };
}
`, 'utf8');

  const companion = `#!/usr/bin/env node
const mode = process.env.FAKE_COMPANION_MODE || 'json-success';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const args = process.argv.slice(2);
const get = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
};
if (args[0] !== 'task') {
  process.stderr.write('bad subcommand\\\\n');
  process.exit(2);
}
const outputFormat = get('--output-format') || 'json';
const promptFile = get('--prompt-file');
if (promptFile) {
  await import('node:fs/promises').then(({ readFile }) => readFile(promptFile, 'utf8'));
}
if (mode === 'stream-text') {
  process.stdout.write('alpha\\\\n');
  process.stderr.write('warn-a\\\\n');
  // C183: with FAKE_RELEASE_FILE the run stays live until the test creates
  // that file, so a loaded machine cannot finish it before the test reads it.
  const releaseFile = process.env.FAKE_RELEASE_FILE;
  if (releaseFile) {
    const { existsSync } = await import('node:fs');
    const deadline = Date.now() + 30_000;
    while (!existsSync(releaseFile)) {
      if (Date.now() > deadline) {
        process.stderr.write('release file never appeared\\\\n');
        process.exit(1);
      }
      await delay(10);
    }
  } else {
    await delay(250);
  }
  process.stdout.write('omega\\\\n');
  process.stderr.write('warn-b\\\\n');
  process.exit(0);
}
if (mode === 'ignore-term') {
  process.on('SIGTERM', () => {
    process.stderr.write('term ignored\\\\n');
  });
  process.stdout.write('started\\\\n');
  setInterval(() => {}, 1000);
  await delay(60_000);
  process.exit(0);
}
if (outputFormat === 'json') {
  process.stdout.write(JSON.stringify({
    status: 'success',
    peer_host: 'claude',
    peer_model: null,
    stdout: 'fake ok',
    exit_code: 0
  }));
} else {
  process.stdout.write('fake ok\\\\n');
}
process.exit(0);
`;
  for (const peer of ['claude', 'codex']) {
    const path = join(companionsRoot, `${peer}-companion.mjs`);
    await writeFile(path, companion, 'utf8');
    await chmod(path, 0o755);
  }
  return companionsRoot;
}

function fakeEnv(companionsRoot, extra = {}) {
  return {
    ...process.env,
    AGENTIC_COMPANIONS_ROOT: companionsRoot,
    ...extra,
  };
}

async function writeMissingCompanions(root) {
  const companionsRoot = join(root, 'missing-companions');
  await mkdir(companionsRoot, { recursive: true });
  await writeFile(join(companionsRoot, 'discover-peer.mjs'), `
export async function discoverPeerCompanion() {
  return { ok: false, reason: 'not installed' };
}
`, 'utf8');
  return companionsRoot;
}

async function waitFor(predicate, { timeoutMs = 15000, intervalMs = 25, message = 'condition' } = {}) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    last = await predicate();
    if (last) return last;
    await new Promise((resolveP) => setTimeout(resolveP, intervalMs));
  }
  throw new Error(`timed out waiting for ${message}; last=${JSON.stringify(last)}`);
}

for (const persona of personasFor('scripts/peer-runner.mjs')) {
  const P = personaInfo(persona);
  const PEER_RUNNER_PATH = P.path('scripts/peer-runner.mjs');
  const STATE_PATH = P.path('scripts/state.mjs');

  const {
    HANDLE_SCHEMA_VERSION,
    peerRunPaths,
    readHandle,
    writeHandle,
    runPeer,
    statusPeerRun,
    cancelPeerRun,
    sweepPeerRuns,
    fingerprintForPid,
  } = await import(pathToFileURL(PEER_RUNNER_PATH).href);
  const { createWorkflow, readWorkflow, appendPhase, commitEnsemble } = await import(pathToFileURL(STATE_PATH).href);
  const { EVIDENCE_BOUNDARY } = await import(pathToFileURL(P.path('scripts/lib/evidence-boundary.mjs')).href);

  async function withTmpRepo(fn) {
    const dir = await mkdtemp(join(tmpdir(), `${persona}-peer-runner-test-`));
    try {
      await fn(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  function baseHandle(repoRoot, runId, overrides = {}) {
    const at = overrides.updated_at ?? new Date().toISOString();
    return {
      schema_version: HANDLE_SCHEMA_VERSION,
      run_id: runId,
      plugin: P.name,
      kind: 'manual',
      workflow_path: null,
      phase: null,
      ensemble_type: null,
      host: 'codex',
      peer_host: 'claude',
      model: null,
      effort: null,
      cwd: repoRoot,
      output_format: 'json',
      status: 'queued',
      pid: null,
      pgid: null,
      process_fingerprint: { kind: 'none' },
      started_at: at,
      updated_at: at,
      completed_at: null,
      last_output_at: null,
      stdout_bytes: 0,
      stderr_bytes: 0,
      exit_code: null,
      error_kind: null,
      prompt_retained: false,
      ...overrides,
    };
  }

  async function writeHandleFixture(repoRoot, runId, overrides = {}, opts = {}) {
    const paths = peerRunPaths(repoRoot, runId, opts);
    await mkdir(paths.dir, { recursive: true, mode: 0o700 });
    await writeFile(paths.stdout, '', { mode: 0o600 });
    await writeFile(paths.stderr, '', { mode: 0o600 });
    await writeHandle(paths.handle, baseHandle(repoRoot, runId, overrides));
    return paths;
  }

  describe(`${persona}: peer-runner.mjs — run ledger and handle schema`, () => {
    if (P.capabilities.dispatch_target === true) {
      it("an ensemble run's pending entry is its step's own write, held to the step's attempt through runPeer's env, not this process's (ADR-0068 Decision 5)", async () => {
        await withTmpRepo(async (repoRoot) => {
          const companionsRoot = await writeFakeCompanions(repoRoot);
          const step = { AGENTIC_AUTOPILOT: 'autopilot-20261020T010203Z-abcdef', AGENTIC_AUTOPILOT_STEP: '3' };
          ok(!('AGENTIC_AUTOPILOT' in process.env), 'this process runs outside any run');
          const { filePath: workflowPath } = await createWorkflow({
            repoRoot, verb: 'refine', originalRequest: 'pending env', host: 'claude',
            gitBaseline: { branch: 'main', head: 'abc123', status_digest: '' }, currentPhase: 'phase-1-refine', nextAction: 'refine',
          });
          // Step 3's first write records its mark.
          await appendPhase({ workflowPath, host: 'claude', currentPhase: 'phase-1-refine', clearNextStep: true, env: step });
          const result = await runPeer({
            repoRoot, runId: 'refine-verify-env', kind: 'ensemble', workflowPath, phase: 'refine', ensembleType: 'refine-verify',
            host: 'claude', peer: 'claude', promptText: '<task>hello</task>', outputFormat: 'json', cwd: repoRoot,
            env: fakeEnv(companionsRoot, step),
          });
          strictEqual(result.status, 'completed');
          const fm = (await readWorkflow(workflowPath)).frontmatter;
          deepStrictEqual(fm.pending_ensemble.map((e) => e.run_id), ['refine-verify-env']);
          // The registration was step 3's: the mark moved on with it, so the
          // record holds the handoff step 3 last left.
          deepStrictEqual([fm.verify_attempt.step, fm.verify_attempt.handoff, fm.verify_attempt.generation], [3, fm.verify_handoff.handoff, fm.verify_handoff.generation]);
          // So step 3 settles its run and finishes.
          await commitEnsemble({ workflowPath, run_id: 'refine-verify-env', phase: 'refine', ensemble_type: 'refine-verify', verdict: 'resolved', summary: 'Settled.', env: step });
          await appendPhase({ workflowPath, host: 'claude', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' }, env: step });
          strictEqual((await readWorkflow(workflowPath)).frontmatter.next_step_verb, 'critique');
        });
      });
    }

    it('run creates hidden ledger files, handle schema 1.0, and final envelope', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        const { filePath: workflowPath } = await createWorkflow({
          repoRoot,
          verb: 'compose',
          originalRequest: 'peer-runner pending test',
          gitBaseline: {
            branch: 'main',
            head: 'abc123',
            status_digest: '',
          },
          host: 'codex',
          currentPhase: 'phase-test',
          nextAction: 'test peer-runner',
        });

        const result = await runPeer({
          repoRoot,
          runId: 'plan-verify-test',
          kind: 'ensemble',
          workflowPath,
          phase: 'compose',
          ensembleType: 'plan-verify',
          host: 'codex',
          peer: 'claude',
          promptText: '<task>hello</task>',
          outputFormat: 'json',
          cwd: repoRoot,
          env: fakeEnv(companionsRoot),
        });

        strictEqual(result.ok, true);
        strictEqual(result.run_id, 'plan-verify-test');
        strictEqual(result.status, 'completed');

        const paths = peerRunPaths(repoRoot, 'plan-verify-test');
        const handle = await readHandle(paths.handle);
        strictEqual(handle.schema_version, HANDLE_SCHEMA_VERSION);
        // The handle names the persona read from its declaration (ADR-0066 Decision 2).
        strictEqual(handle.plugin, P.name);
        strictEqual(handle.kind, 'ensemble');
        strictEqual(handle.workflow_path, workflowPath);
        strictEqual(handle.phase, 'compose');
        strictEqual(handle.ensemble_type, 'plan-verify');
        strictEqual(handle.status, 'completed');
        strictEqual(handle.prompt_retained, false);
        strictEqual(await exists(paths.prompt), false, 'prompt.xml should be opt-in debug data');
        // ADR-0061 §Decision 4 — the ledger records where the companion came from.
        strictEqual(handle.companion.source, 'env');
        strictEqual(handle.companion.caller_host, 'checkout');
        strictEqual(handle.companion.cross_host_fallback, false);
        strictEqual(/[\\/]fake-companions[\\/](claude|codex)-companion\.mjs$/.test(handle.companion.path), true, handle.companion.path);

        const envelope = await readJson(paths.envelope);
        strictEqual(envelope.status, 'success');
        strictEqual(envelope.stdout, 'fake ok');

        const { frontmatter } = await readWorkflow(workflowPath);
        deepStrictEqual(frontmatter.pending_ensemble, [{
          phase: 'compose',
          ensemble_type: 'plan-verify',
          run_id: 'plan-verify-test',
          started_at: handle.started_at,
        }]);

        const dirMode = (await stat(paths.dir)).mode & 0o777;
        const handleMode = (await stat(paths.handle)).mode & 0o777;
        strictEqual(dirMode, 0o700);
        strictEqual(handleMode, 0o600);
      });
    });

    it('run can retain prompt.xml only when explicitly requested', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        await runPeer({
          repoRoot,
          runId: 'retain-prompt-test',
          kind: 'manual',
          peer: 'claude',
          promptText: '<task>retain me</task>',
          outputFormat: 'json',
          cwd: repoRoot,
          retainPrompt: true,
          env: fakeEnv(companionsRoot),
        });

        const paths = peerRunPaths(repoRoot, 'retain-prompt-test');
        // The prompt the peer read: the evidence boundary first (C163 D2a).
        strictEqual(await readFile(paths.prompt, 'utf8'), `${EVIDENCE_BOUNDARY}\n\n<task>retain me</task>`);
        const handle = await readHandle(paths.handle);
        strictEqual(handle.prompt_retained, true);
      });
    });

    // legacy_homes off (ADR-0066 Decision 3): the canonical home only.
    if (!P.capabilities.legacy_homes) it('run always writes peer-run ledgers to the canonical persona home, even with a legacy-shaped dir present (legacy_homes off)', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        // A stray legacy-shaped home must neither attract the ledger nor
        // block the run (a persona that declares legacy_homes off is
        // canonical-only, ADR-0066 Decision 3).
        const strayDir = join(repoRoot, '.claude', `agentic-${persona}`, 'peer-runs', 'stray-run');
        await mkdir(strayDir, { recursive: true });

        await runPeer({
          repoRoot,
          runId: 'canonical-ledger',
          kind: 'manual',
          peer: 'claude',
          promptText: '<task>canonical</task>',
          outputFormat: 'json',
          cwd: repoRoot,
          env: fakeEnv(companionsRoot),
        });

        const canonicalPaths = peerRunPaths(repoRoot, 'canonical-ledger');
        strictEqual(await exists(canonicalPaths.handle), true,
          `ledger must land in ${P.peerRunsDirRel}`);
        ok(canonicalPaths.handle.includes(`/${P.peerRunsDirRel}/`));

        const status = await statusPeerRun({ repoRoot, runId: 'canonical-ledger' });
        strictEqual(status.paths.handle, canonicalPaths.handle);
        strictEqual(status.handle.status, 'completed');
      });
    });

    if (!P.capabilities.legacy_homes) it('peerRunsDir rejects a legacy home request (canonical-only contract)', () => {
      let threw = false;
      try {
        peerRunPaths('/tmp/x', 'r1', { home: 'legacy' });
      } catch (err) {
        threw = true;
        ok(/unknown peer-run state home/.test(err.message));
      }
      strictEqual(threw, true, `home=legacy must be an unknown home for ${persona}`);
    });

    // legacy_homes on (ADR-0025): the pre-migration .claude/agentic-<persona>
    // home is kept while legacy state exists, and a dual-home tree is refused.
    if (P.capabilities.legacy_homes) it('run keeps peer-run ledgers in the legacy home while legacy state exists (legacy_homes on)', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        const legacyWorkflowDir = join(repoRoot, '.claude', `agentic-${persona}`, 'workflows');
        await mkdir(legacyWorkflowDir, { recursive: true });
        await writeFile(join(legacyWorkflowDir, 'wf.md'), 'legacy workflow marker\n', 'utf8');

        await runPeer({
          repoRoot,
          runId: 'legacy-ledger',
          kind: 'manual',
          peer: 'claude',
          promptText: '<task>legacy</task>',
          outputFormat: 'json',
          cwd: repoRoot,
          env: fakeEnv(companionsRoot),
        });

        const legacyPaths = peerRunPaths(repoRoot, 'legacy-ledger', { home: 'legacy' });
        const canonicalPaths = peerRunPaths(repoRoot, 'legacy-ledger');
        ok(legacyPaths.handle.includes(`/.claude/agentic-${persona}/peer-runs/`));
        strictEqual(await exists(legacyPaths.handle), true);
        strictEqual(await exists(canonicalPaths.handle), false);

        const status = await statusPeerRun({ repoRoot, runId: 'legacy-ledger' });
        strictEqual(status.paths.handle, legacyPaths.handle);
        strictEqual(status.handle.status, 'completed');
      });
    });

    if (P.capabilities.legacy_homes) it('run refuses to create peer-run state when canonical and legacy homes both contain state (legacy_homes on)', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        await mkdir(join(repoRoot, P.workflowDirRel), { recursive: true });
        await writeFile(join(repoRoot, P.workflowDirRel, 'canonical.md'), 'canonical marker\n', 'utf8');
        await mkdir(join(repoRoot, '.claude', `agentic-${persona}`, 'peer-runs', 'legacy-run'), { recursive: true });

        await rejects(
          runPeer({
            repoRoot,
            runId: 'blocked-ledger',
            kind: 'manual',
            peer: 'claude',
            promptText: '<task>blocked</task>',
            outputFormat: 'json',
            cwd: repoRoot,
            env: fakeEnv(companionsRoot),
          }),
          /Workflow storage migration blocked/,
        );
      });
    });

    if (P.capabilities.legacy_homes) it('sweep reads the runs of a legacy-only home from that home (legacy_homes on)', async () => {
      await withTmpRepo(async (repoRoot) => {
        const paths = await writeHandleFixture(repoRoot, 'legacy-sweep', { status: 'running', pid: 99999999 }, { home: 'legacy' });
        await writeFile(paths.envelope, JSON.stringify({ status: 'success', peer_host: 'claude', peer_model: null, stdout: 'done', exit_code: 0 }), { mode: 0o600 });
        const report = await sweepPeerRuns({ repoRoot, staleGraceMs: 60_000 });
        deepStrictEqual(report.reconciled, [{ run_id: 'legacy-sweep', from: 'running', to: 'completed' }]);
        strictEqual((await readHandle(paths.handle)).status, 'completed');
      });
    });

    if (P.capabilities.legacy_homes) it('a peer-now run beside a legacy workflow lands in the legacy home and leaves the workflow untouched (legacy_homes on)', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        const workflowPath = join(repoRoot, '.claude', `agentic-${persona}`, 'workflows', 'wf.md');
        await mkdir(resolve(workflowPath, '..'), { recursive: true });
        const before = ['---', 'schema_version: "1.1"', 'ensemble_results: []', '---', 'body', ''].join('\n');
        await writeFile(workflowPath, before, 'utf8');

        await runPeer({
          repoRoot,
          runId: 'peer-now-side-channel',
          kind: 'peer-now',
          workflowPath,
          peer: 'claude',
          promptText: 'verbatim',
          outputFormat: 'text',
          cwd: repoRoot,
          env: fakeEnv(companionsRoot),
        });

        strictEqual(await readFile(workflowPath, 'utf8'), before);
        const handle = await readHandle(peerRunPaths(repoRoot, 'peer-now-side-channel', { home: 'legacy' }).handle);
        strictEqual(handle.kind, 'peer-now');
        strictEqual(handle.status, 'completed');
      });
    });
    it('missing companion fails the run as peer_cli_not_found and records what was tried', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeMissingCompanions(repoRoot);
        const result = await runPeer({
          repoRoot,
          runId: 'no-companion',
          kind: 'manual',
          peer: 'claude',
          promptText: '<task>no companion</task>',
          outputFormat: 'json',
          cwd: repoRoot,
          env: fakeEnv(companionsRoot),
        });
        strictEqual(result.ok, false);
        strictEqual(result.status, 'failed');
        strictEqual(result.error_kind, 'peer_cli_not_found');
        // The ensemble protocol's Collect step branches on this before any
        // envelope (PC2a4 RV10): no companion, no envelope.
        strictEqual(result.envelope_path, null);
        // ADR-0061 §Decision 4 — a failed resolution still records what was tried.
        const handle = await readHandle(peerRunPaths(repoRoot, 'no-companion').handle);
        strictEqual(handle.status, 'failed');
        strictEqual(handle.companion.path, null);
        strictEqual(handle.companion.source, 'env');
        strictEqual(handle.companion.reason, 'not installed');
      });
    });
    // The peer-now runbook's dispatch and its status control, through the CLI.
    it('CLI: a peer-now run with no companion exits 3 with its result JSON, and status --json reads that ledger back (kind peer-now, failed, no workflow)', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeMissingCompanions(repoRoot);
        const promptFile = join(repoRoot, 'p.txt');
        await writeFile(promptFile, 'verbatim probe');
        const env = fakeEnv(companionsRoot, { HOME: repoRoot });
        const runId = 'peer-now-missing-companion';
        const run = spawnSync(process.execPath, [
          PEER_RUNNER_PATH, 'run',
          '--repo-root', repoRoot,
          '--run-id', runId,
          '--kind', 'peer-now',
          '--peer', 'codex',
          '--prompt-file', promptFile,
          '--output-format', 'text',
          '--cwd', repoRoot,
        ], { encoding: 'utf8', env, cwd: repoRoot });
        strictEqual(run.status, 3, `expected the missing-companion exit 3; stderr: ${run.stderr}`);
        const result = JSON.parse(run.stdout);
        deepStrictEqual([result.run_id, result.status, result.error_kind], [runId, 'failed', 'peer_cli_not_found']);
        strictEqual(result.handle_path, peerRunPaths(repoRoot, runId).handle, 'the run exposes the handle in this persona\'s ledger');

        const status = spawnSync(process.execPath, [
          PEER_RUNNER_PATH, 'status', '--repo-root', repoRoot, '--run-id', runId, '--json',
        ], { encoding: 'utf8', env, cwd: repoRoot });
        strictEqual(status.status, 0, `status stderr: ${status.stderr}`);
        const parsed = JSON.parse(status.stdout);
        deepStrictEqual([parsed.handle.kind, parsed.status, parsed.handle.workflow_path], ['peer-now', 'failed', null]);
      });
    });
    it('reports envelope_path only when an envelope was written: unparsable stdout fails as envelope_parse_error with none (PC2a4 RV10)', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        const run = (runId, extra) => runPeer({
          repoRoot,
          runId,
          kind: 'manual',
          peer: 'claude',
          promptText: '<task>collect</task>',
          outputFormat: 'json',
          cwd: repoRoot,
          env: fakeEnv(companionsRoot, extra),
        });
        const malformed = await run('collect-malformed', { FAKE_COMPANION_MODE: 'stream-text' });
        strictEqual(malformed.status, 'failed');
        strictEqual(malformed.error_kind, 'envelope_parse_error');
        strictEqual(malformed.envelope_path, null);
        const success = await run('collect-success', {});
        strictEqual(success.status, 'completed');
        strictEqual(success.envelope_path, peerRunPaths(repoRoot, 'collect-success').envelope);
        strictEqual((await readJson(success.envelope_path)).status, 'success');
      });
    });
  });

  describe(`${persona}: peer-runner.mjs — spawn-synchronous lifecycle registration (2026-07-11 CI hang regression)`, () => {
    // Root cause of the intermittent 30-minute CI hang: runPeer used to await
    // fingerprintForPid() and updateHandle() between spawn() and its listener
    // registrations. A fast-exiting companion (~30ms) emitted 'exit'/'close'
    // (and its only stdout chunk) into zero listeners during that window, the
    // late once('close') then never settled, and node:test's keep-alive held
    // the file process forever. The invariant below is deterministic in both
    // directions: 'spawn' is emitted from a later tick than spawn() itself, so
    // synchronous registration always wins and await-deferred registration
    // always loses — no load or timing dependence.
    it('attaches data/error/close observers before the companion emits spawn', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        const observed = [];
        const origEmit = EventEmitter.prototype.emit;
        EventEmitter.prototype.emit = function patchedEmit(ev, ...rest) {
          if (
            ev === 'spawn'
            && this?.constructor?.name === 'ChildProcess'
            && this.spawnargs?.some?.((a) => String(a).includes('-companion.mjs'))
          ) {
            observed.push({
              close: this.listenerCount('close'),
              error: this.listenerCount('error'),
              stdoutData: this.stdout?.listenerCount?.('data') ?? 0,
              stderrData: this.stderr?.listenerCount?.('data') ?? 0,
            });
          }
          return origEmit.apply(this, arguments);
        };
        try {
          const result = await runPeer({
            repoRoot,
            runId: 'sync-registration',
            kind: 'manual',
            peer: 'claude',
            promptText: '<task>sync</task>',
            outputFormat: 'json',
            cwd: repoRoot,
            env: fakeEnv(companionsRoot),
          });
          strictEqual(result.status, 'completed');
        } finally {
          EventEmitter.prototype.emit = origEmit;
        }
        strictEqual(observed.length, 1, 'exactly one companion spawn must be observed');
        ok(observed[0].close >= 1,
          `a close observer must already exist when spawn is emitted (got ${observed[0].close})`);
        ok(observed[0].error >= 1,
          `an error observer must already exist when spawn is emitted (got ${observed[0].error})`);
        ok(observed[0].stdoutData >= 1,
          `a stdout data collector must already exist when spawn is emitted (got ${observed[0].stdoutData})`);
        ok(observed[0].stderrData >= 1,
          `a stderr data collector must already exist when spawn is emitted (got ${observed[0].stderrData})`);
      });
    });

    it('preserves the full output of an immediately-exiting companion', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        const result = await runPeer({
          repoRoot,
          runId: 'exact-output',
          kind: 'manual',
          peer: 'claude',
          promptText: '<task>exact</task>',
          outputFormat: 'json',
          cwd: repoRoot,
          env: fakeEnv(companionsRoot),
        });
        strictEqual(result.status, 'completed');

        const paths = peerRunPaths(repoRoot, 'exact-output');
        const expectedStdout = JSON.stringify({
          status: 'success',
          peer_host: 'claude',
          peer_model: null,
          stdout: 'fake ok',
          exit_code: 0,
        });
        strictEqual(await readFile(paths.stdout, 'utf8'), expectedStdout,
          'the ledger stdout log must retain the exact companion output');
        strictEqual(await readFile(paths.stderr, 'utf8'), '',
          'the ledger stderr log must be empty for a silent companion');
        const handle = await readHandle(paths.handle);
        strictEqual(handle.stdout_bytes, Buffer.byteLength(expectedStdout));
        strictEqual(handle.stderr_bytes, 0);
        const envelope = await readJson(paths.envelope);
        strictEqual(envelope.stdout, 'fake ok');
      });
    });

    it('finalizes a terminal ledger when the spawn itself fails (no node on PATH)', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        // PATH must point at a real but EMPTY directory: merely omitting it
        // lets execvp fall back to the confstr default (/bin:/usr/bin), so the
        // spawn would succeed on any machine with a system node there.
        const emptyBin = join(repoRoot, 'empty-bin');
        await mkdir(emptyBin, { recursive: true });
        const rejections = [];
        const onRejection = (err) => rejections.push(err);
        process.on('unhandledRejection', onRejection);
        try {
          const result = await runPeer({
            repoRoot,
            runId: 'spawn-error',
            kind: 'manual',
            peer: 'claude',
            promptText: '<task>fail</task>',
            outputFormat: 'json',
            cwd: repoRoot,
            // spawn('node', …) cannot resolve the executable, so the child
            // emits 'error' (ENOENT) and then 'close' without 'spawn'.
            env: {
              PATH: emptyBin,
              AGENTIC_COMPANIONS_ROOT: companionsRoot,
            },
          });
          strictEqual(result.ok, false);
          strictEqual(result.status, 'failed');
          strictEqual(result.error_kind, 'ENOENT');

          const paths = peerRunPaths(repoRoot, 'spawn-error');
          const handle = await readHandle(paths.handle);
          strictEqual(handle.status, 'failed');
          strictEqual(handle.error_kind, 'ENOENT');
          strictEqual(handle.pid, null, 'a never-spawned child must not leave a recorded pid');
          strictEqual(handle.pgid, null);
          ok(handle.completed_at, 'the failed run must be terminal');
          strictEqual(handle.exit_code, null);
          strictEqual(await exists(paths.envelope), false, 'no envelope for a failed spawn');
          // Both ledger streams must be finalized (created then closed) — a
          // leaked stream here would re-orphan the event loop.
          strictEqual(await readFile(paths.stdout, 'utf8'), '');
          strictEqual(await readFile(paths.stderr, 'utf8'), '');
        } finally {
          process.removeListener('unhandledRejection', onRejection);
        }
        deepStrictEqual(rejections, [], 'a failed spawn must not surface unhandled rejections');
      });
    });

    it('finalizes as failed when a ledger stream errors instead of reporting completed', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        // Deterministically break the stdout ledger stream: destroy it with an
        // injected error the moment it opens. The run's companion still
        // succeeds, but a run whose ledger log was never persisted must NOT
        // report completed (its byte counters would point at a missing file).
        const origEmit = EventEmitter.prototype.emit;
        EventEmitter.prototype.emit = function patchedEmit(ev, ...rest) {
          if (
            ev === 'open'
            && this?.constructor?.name === 'WriteStream'
            && String(this.path ?? '').replaceAll('\\', '/').endsWith(`${'ledger-stream-error'}/stdout.log`)
          ) {
            queueMicrotask(() => {
              this.destroy(Object.assign(new Error('injected ledger failure'), { code: 'EIO' }));
            });
          }
          return origEmit.apply(this, arguments);
        };
        try {
          const result = await runPeer({
            repoRoot,
            runId: 'ledger-stream-error',
            kind: 'manual',
            peer: 'claude',
            promptText: '<task>ledger</task>',
            outputFormat: 'json',
            cwd: repoRoot,
            env: fakeEnv(companionsRoot),
          });
          strictEqual(result.ok, false, 'a run with an unpersisted ledger must not be ok');
          strictEqual(result.status, 'failed');
          strictEqual(result.error_kind, 'EIO');
        } finally {
          EventEmitter.prototype.emit = origEmit;
        }
        const handle = await readHandle(peerRunPaths(repoRoot, 'ledger-stream-error').handle);
        strictEqual(handle.status, 'failed');
        strictEqual(handle.error_kind, 'EIO');
        ok(handle.completed_at, 'the failed run must still be terminal');
      });
    });
  });

  describe(`${persona}: peer-runner.mjs — status and output byte tracking`, () => {
    it('updates stdout/stderr byte counts while a run is active', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        const releaseFile = join(repoRoot, 'stream-run.release');
        const child = spawn(process.execPath, [
          PEER_RUNNER_PATH,
          'run',
          '--repo-root', repoRoot,
          '--run-id', 'stream-run',
          '--kind', 'manual',
          '--peer', 'claude',
          '--prompt-text', '<task>stream</task>',
          '--output-format', 'text',
          '--cwd', repoRoot,
        ], {
          env: fakeEnv(companionsRoot, { FAKE_COMPANION_MODE: 'stream-text', FAKE_RELEASE_FILE: releaseFile }),
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        // Same lost-close class as the runPeer fix: the observers must exist
        // before the awaits below, or a child that finishes during the polling
        // window emits 'close' (and its output) into nothing and this test
        // hangs the whole file.
        const closePromise = new Promise((resolveP) => {
          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (c) => { stdout += c; });
          child.stderr.on('data', (c) => { stderr += c; });
          child.on('close', (code) => resolveP({ code, stdout, stderr }));
        });

        const paths = peerRunPaths(repoRoot, 'stream-run');
        try {
          await waitFor(async () => {
            if (!(await exists(paths.handle))) return false;
            const handle = await readHandle(paths.handle);
            return handle.status === 'running' && handle.stdout_bytes > 0 && handle.stderr_bytes > 0;
          }, { message: 'active run with output byte counts' });

          // The companion waits for releaseFile, so the run is still live here
          // however long the poll above took (C183).
          const mid = await statusPeerRun({ repoRoot, runId: 'stream-run' });
          strictEqual(mid.live, true);
          ok(mid.handle.stdout_bytes >= Buffer.byteLength('alpha\n'));
          ok(mid.handle.stderr_bytes >= Buffer.byteLength('warn-a\n'));
          ok(mid.handle.last_output_at, 'last_output_at should be set after data');
        } finally {
          await writeFile(releaseFile, 'release\n');
        }

        const close = await closePromise;
        strictEqual(close.code, 0, `stderr: ${close.stderr}`);

        const final = await readHandle(paths.handle);
        strictEqual(final.status, 'completed');
        strictEqual(final.stdout_bytes, Buffer.byteLength(await readFile(paths.stdout)));
        strictEqual(final.stderr_bytes, Buffer.byteLength(await readFile(paths.stderr)));
        ok((await readFile(paths.stdout, 'utf8')).includes('omega'));
      });
    });
  });

  describe(`${persona}: peer-runner.mjs — cancel`, () => {
    it('cancel terminates verified processes and fails closed when process identity is unverifiable', async () => {
      await withTmpRepo(async (repoRoot) => {
        const readyFile = join(repoRoot, 'cancel-run.ready');
        const detached = process.platform !== 'win32';
        const child = spawn(process.execPath, ['-e', `
const { writeFileSync } = require('node:fs');
process.on('SIGTERM', () => {});
writeFileSync(process.env.FAKE_READY_FILE, 'ready\\n');
setInterval(() => {}, 1000);
`], {
          env: { ...process.env, FAKE_READY_FILE: readyFile },
          detached,
          stdio: ['ignore', 'ignore', 'ignore'],
        });
        const closePromise = new Promise((resolveP) => child.on('close', (code, signal) => resolveP({ code, signal })));

        try {
          await waitFor(() => exists(readyFile), { message: 'running cancellable peer process' });
          const processFingerprint = await fingerprintForPid(child.pid);
          await writeHandleFixture(repoRoot, 'cancel-run', {
            status: 'running',
            pid: child.pid,
            pgid: detached ? child.pid : null,
            process_fingerprint: processFingerprint,
          });

          const cancelled = await cancelPeerRun({ repoRoot, runId: 'cancel-run', graceMs: 50 });
          if (processFingerprint.kind === 'none') {
            strictEqual(cancelled.ok, false);
            strictEqual(cancelled.reason, 'unsupported_unverifiable');
            const handle = await readHandle(peerRunPaths(repoRoot, 'cancel-run').handle);
            strictEqual(handle.status, 'running');
            return;
          }
          strictEqual(cancelled.ok, true);
          strictEqual(cancelled.status, 'cancelled');

          await closePromise;
          const handle = await readHandle(peerRunPaths(repoRoot, 'cancel-run').handle);
          strictEqual(handle.status, 'cancelled');
          strictEqual(handle.error_kind, 'cancelled');
          strictEqual(handle.pid, null);
          strictEqual(handle.pgid, null);
        } finally {
          if (detached && child.pid) {
            try { process.kill(-child.pid, 'SIGKILL'); } catch {}
          } else if (child.pid) {
            try { process.kill(child.pid, 'SIGKILL'); } catch {}
          }
        }
      });
    });

    it('cancel finalizes a run that exits on SIGTERM, without escalating to SIGKILL', async () => {
      await withTmpRepo(async (repoRoot) => {
        const readyFile = join(repoRoot, 'cancel-term.ready');
        const detached = process.platform !== 'win32';
        const child = spawn(process.execPath, ['-e', `
const { writeFileSync } = require('node:fs');
writeFileSync(process.env.FAKE_READY_FILE, 'ready\\n');
setInterval(() => {}, 1000);
`], {
          env: { ...process.env, FAKE_READY_FILE: readyFile },
          detached,
          stdio: ['ignore', 'ignore', 'ignore'],
        });
        const closePromise = new Promise((resolveP) => child.on('close', (code, signal) => resolveP({ code, signal })));

        try {
          await waitFor(() => exists(readyFile), { message: 'running cancellable peer process' });
          const processFingerprint = await fingerprintForPid(child.pid);
          await writeHandleFixture(repoRoot, 'cancel-term', {
            status: 'running',
            pid: child.pid,
            pgid: detached ? child.pid : null,
            process_fingerprint: processFingerprint,
          });

          const cancelled = await cancelPeerRun({ repoRoot, runId: 'cancel-term', graceMs: 5000 });
          if (processFingerprint.kind === 'none') {
            // Unverifiable platform: the test above pins the fail-closed path.
            strictEqual(cancelled.ok, false);
            return;
          }
          strictEqual(cancelled.ok, true);
          strictEqual(cancelled.status, 'cancelled');

          const { signal } = await closePromise;
          strictEqual(signal, 'SIGTERM', 'the run exits on SIGTERM; cancel must not escalate to SIGKILL');
          const handle = await readHandle(peerRunPaths(repoRoot, 'cancel-term').handle);
          strictEqual(handle.status, 'cancelled');
          strictEqual(handle.error_kind, 'cancelled');
          strictEqual(handle.pid, null);
          strictEqual(handle.pgid, null);
        } finally {
          if (detached && child.pid) {
            try { process.kill(-child.pid, 'SIGKILL'); } catch {}
          } else if (child.pid) {
            try { process.kill(child.pid, 'SIGKILL'); } catch {}
          }
          await closePromise;
        }
      });
    });

    it('PID fingerprint mismatch fails closed with unsupported_unverifiable', async () => {
      await withTmpRepo(async (repoRoot) => {
        await writeHandleFixture(repoRoot, 'fingerprint-mismatch', {
          status: 'running',
          pid: process.pid,
          pgid: null,
          process_fingerprint: {
            kind: process.platform === 'linux' ? 'linux_proc_starttime' : 'macos_lstart_command',
            starttime: 'definitely-not-this-process',
            lstart: 'definitely not this process',
            command: 'not-this-command',
          },
        });

        const result = await cancelPeerRun({
          repoRoot,
          runId: 'fingerprint-mismatch',
          graceMs: 10,
        });
        strictEqual(result.ok, false);
        strictEqual(result.reason, 'unsupported_unverifiable');

        const handle = await readHandle(peerRunPaths(repoRoot, 'fingerprint-mismatch').handle);
        strictEqual(handle.status, 'running');
      });
    });

    it('cancel-after-exit is idempotent and preserves completed result', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        await runPeer({
          repoRoot,
          runId: 'already-complete',
          kind: 'manual',
          peer: 'claude',
          promptText: '<task>done</task>',
          outputFormat: 'json',
          cwd: repoRoot,
          env: fakeEnv(companionsRoot),
        });

        const result = await cancelPeerRun({ repoRoot, runId: 'already-complete', graceMs: 10 });
        strictEqual(result.ok, true);
        strictEqual(result.reason, 'already_terminal');

        const handle = await readHandle(peerRunPaths(repoRoot, 'already-complete').handle);
        strictEqual(handle.status, 'completed');
        strictEqual(handle.error_kind, null);
      });
    });
  });

  describe(`${persona}: peer-runner.mjs — sweep and retention`, () => {
    it('sweep lets envelope.json win over stale running status and surfaces completed_uncommitted', async () => {
      await withTmpRepo(async (repoRoot) => {
        const workflowPath = join(repoRoot, P.workflowDirRel, 'wf.md');
        await mkdir(resolve(workflowPath, '..'), { recursive: true });
        await writeFile(workflowPath, [
          '---',
          'pending_ensemble:',
          '  - phase: compose',
          '    ensemble_type: plan-verify',
          '    run_id: envelope-wins',
          '---',
          '',
        ].join('\n'), 'utf8');

        const paths = await writeHandleFixture(repoRoot, 'envelope-wins', {
          status: 'running',
          pid: 99999999,
          workflow_path: workflowPath,
        });
        await writeFile(paths.envelope, JSON.stringify({
          status: 'success',
          peer_host: 'claude',
          peer_model: null,
          stdout: 'done',
          exit_code: 0,
        }), { mode: 0o600 });

        const report = await sweepPeerRuns({ repoRoot, staleGraceMs: 60_000 });
        deepStrictEqual(report.reconciled, [
          { run_id: 'envelope-wins', from: 'running', to: 'completed' },
        ]);

        const handle = await readHandle(paths.handle);
        strictEqual(handle.status, 'completed');

        const status = await statusPeerRun({ repoRoot, runId: 'envelope-wins' });
        strictEqual(status.derived_status, 'completed_uncommitted');

        const workflowText = await readFile(workflowPath, 'utf8');
        ok(workflowText.includes('run_id: envelope-wins'), 'sweep must not pop pending_ensemble');
      });
    });

    it('sweep marks no-envelope dead process as orphaned after stale grace', async () => {
      await withTmpRepo(async (repoRoot) => {
        const old = new Date(Date.now() - 10_000).toISOString();
        const paths = await writeHandleFixture(repoRoot, 'orphan-me', {
          status: 'running',
          pid: 99999999,
          updated_at: old,
          started_at: old,
        });

        const report = await sweepPeerRuns({ repoRoot, staleGraceMs: 0 });
        deepStrictEqual(report.reconciled, [
          { run_id: 'orphan-me', from: 'running', to: 'orphaned' },
        ]);

        const handle = await readHandle(paths.handle);
        strictEqual(handle.status, 'orphaned');
        strictEqual(handle.error_kind, 'orphaned');
      });
    });

    it('sweep fails a run whose envelope.json does not parse (envelope_parse_error)', async () => {
      await withTmpRepo(async (repoRoot) => {
        const paths = await writeHandleFixture(repoRoot, 'corrupt-envelope', {
          status: 'running',
          pid: 99999999,
        });
        await writeFile(paths.envelope, 'not-json{', { mode: 0o600 });

        const report = await sweepPeerRuns({ repoRoot, staleGraceMs: 60_000 });
        deepStrictEqual(report.reconciled, [
          { run_id: 'corrupt-envelope', from: 'running', to: 'failed' },
        ]);

        const handle = await readHandle(paths.handle);
        strictEqual(handle.status, 'failed');
        strictEqual(handle.error_kind, 'envelope_parse_error');
        ok(handle.completed_at, 'the reconciled failure records completed_at');
      });
    });

    it('sweep treats PID fingerprint mismatch as not live', async () => {
      await withTmpRepo(async (repoRoot) => {
        const old = new Date(Date.now() - 10_000).toISOString();
        const paths = await writeHandleFixture(repoRoot, 'reused-pid', {
          status: 'running',
          pid: process.pid,
          updated_at: old,
          started_at: old,
          process_fingerprint: {
            kind: 'macos_lstart_command',
            lstart: 'Mon Jan  1 00:00:00 2001',
            pinned: { lstart: 'Mon Jan  1 00:00:00 2001', command: 'definitely-not-this-process' },
            command: 'definitely-not-this-process',
          },
        });

        const report = await sweepPeerRuns({ repoRoot, staleGraceMs: 0 });
        deepStrictEqual(report.reconciled, [
          { run_id: 'reused-pid', from: 'running', to: 'orphaned' },
        ]);

        const handle = await readHandle(paths.handle);
        strictEqual(handle.status, 'orphaned');
      });
    });

    it('retention prunes terminal runs by TTL and cap while preserving non-terminal runs', async () => {
      await withTmpRepo(async (repoRoot) => {
        const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
        const mid = new Date(Date.now() - 1000).toISOString();
        const newest = new Date().toISOString();

        const oldPaths = await writeHandleFixture(repoRoot, 'old-terminal', {
          status: 'completed',
          completed_at: old,
          updated_at: old,
          exit_code: 0,
        });
        const midPaths = await writeHandleFixture(repoRoot, 'mid-terminal', {
          status: 'completed',
          completed_at: mid,
          updated_at: mid,
          exit_code: 0,
        });
        const newestPaths = await writeHandleFixture(repoRoot, 'newest-terminal', {
          status: 'completed',
          completed_at: newest,
          updated_at: newest,
          exit_code: 0,
        });
        const runningPaths = await writeHandleFixture(repoRoot, 'running-preserved', {
          status: 'running',
          updated_at: old,
          pid: process.pid,
          process_fingerprint: { kind: 'none' },
        });

        const report = await sweepPeerRuns({
          repoRoot,
          applyRetention: true,
          staleGraceMs: 60_000,
          retentionTtlDays: 1,
          retentionCap: 1,
        });

        const prunedIds = report.pruned.map((p) => p.run_id).sort();
        deepStrictEqual(prunedIds, ['mid-terminal', 'old-terminal']);
        strictEqual(await exists(oldPaths.dir), false);
        strictEqual(await exists(midPaths.dir), false);
        strictEqual(await exists(newestPaths.dir), true);
        strictEqual(await exists(runningPaths.dir), true);
      });
    });

    it('a sweep PREVIEW states what --apply would delete, and deletes nothing', async () => {
      // The defect: the whole retention block sat inside `if (applyRetention)`,
      // so a preview reported `pruned: []` and read as "nothing would be
      // deleted" while the very next `--apply` deleted runs. A preview that
      // understates a destructive action is worse than no preview.
      await withTmpRepo(async (repoRoot) => {
        const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
        const newest = new Date().toISOString();
        const oldPaths = await writeHandleFixture(repoRoot, 'preview-old', {
          status: 'completed', completed_at: old, updated_at: old, exit_code: 0,
        });
        await writeHandleFixture(repoRoot, 'preview-newest', {
          status: 'completed', completed_at: newest, updated_at: newest, exit_code: 0,
        });

        const opts = { repoRoot, staleGraceMs: 60_000, retentionTtlDays: 1, retentionCap: 1 };
        const preview = await sweepPeerRuns({ ...opts, applyRetention: false });

        deepStrictEqual(preview.planned_prunes.map((p) => p.run_id), ['preview-old'],
          'the preview NAMES what apply would delete');
        deepStrictEqual(preview.pruned, [], 'and deletes nothing itself');
        strictEqual(preview.retention_applied, false, 'and says the retention half did not run');
        strictEqual(await exists(oldPaths.dir), true, 'the run is still on disk after a preview');

        // The two halves must agree: same predicate, same set.
        const applied = await sweepPeerRuns({ ...opts, applyRetention: true });
        strictEqual(applied.retention_applied, true);
        deepStrictEqual(
          applied.pruned.map((p) => p.run_id).sort(),
          preview.planned_prunes.map((p) => p.run_id).sort(),
          'apply deletes exactly what the preview planned — drift between them is the bug',
        );
        strictEqual(await exists(oldPaths.dir), false);
      });
    });

    it('a run whose updated_at does not parse is neither ranked nor deleted, and is NAMED', async () => {
      // A destructive default must not act on data it cannot evaluate. Silently
      // carrying undateable runs would also make the cap stop meaning anything,
      // so they are reported rather than merely skipped.
      await withTmpRepo(async (repoRoot) => {
        const newest = new Date().toISOString();
        const badPaths = await writeHandleFixture(repoRoot, 'undateable-run', {
          status: 'completed', completed_at: newest, updated_at: 'not-a-timestamp', exit_code: 0,
        });
        await writeHandleFixture(repoRoot, 'dateable-run', {
          status: 'completed', completed_at: newest, updated_at: newest, exit_code: 0,
        });

        const report = await sweepPeerRuns({
          repoRoot, applyRetention: true, staleGraceMs: 60_000, retentionTtlDays: 1, retentionCap: 0,
        });

        deepStrictEqual(report.undateable.map((u) => u.run_id), ['undateable-run']);
        ok(!report.pruned.some((p) => p.run_id === 'undateable-run'), 'it is never deleted');
        ok(!report.planned_prunes.some((p) => p.run_id === 'undateable-run'), 'and never planned for deletion');
        strictEqual(await exists(badPaths.dir), true, 'the payload survives');
      });
    });

    it('a cap tie keeps the lexicographically smallest run id', async () => {
      // Sorting on updated_at alone leaves ties to sort stability over readdir
      // order, so two runs sharing a timestamp can land on opposite sides of the
      // cap once that order changes — which it does on any directory that has
      // seen deletions, and on filesystems that return hash order rather than
      // alphabetical.
      //
      // HONEST LIMIT, measured rather than assumed: a mutation removing the
      // `run_id` tiebreaker SURVIVES this test on macOS/APFS, because readdir
      // there returns entries alphabetically and V8's sort is stable, so the
      // tiebreaker's answer and the incidental one coincide. It is kept because
      // it is correct and free, and this case pins the CONTRACT (which run
      // survives) rather than the mechanism. On a hash-order filesystem — ext4,
      // i.e. CI — removing it does change the outcome, and this assertion is
      // what would catch it there.
      await withTmpRepo(async (repoRoot) => {
        const same = new Date().toISOString();
        for (const id of ['tie-c', 'tie-a', 'tie-b']) {
          await writeHandleFixture(repoRoot, id, {
            status: 'completed', completed_at: same, updated_at: same, exit_code: 0,
          });
        }
        const report = await sweepPeerRuns({
          repoRoot, applyRetention: false, staleGraceMs: 60_000, retentionTtlDays: 365, retentionCap: 1,
        });
        deepStrictEqual(report.planned_prunes.map((p) => p.run_id).sort(), ['tie-b', 'tie-c'],
          'the tie keeps tie-a — the smallest id — and plans the other two');
      });
    });

    it('a run id recreated as a NEW running run is not deleted under the old run\'s verdict', async () => {
      // Computing the whole plan first is what makes the preview honest, and it
      // also widens the window between deciding to delete and deleting. A run id
      // is reusable once its directory is gone, so without a re-read the
      // replacement is destroyed under the old run's TTL verdict — live data, on
      // an operation the operator approved for something else entirely.
      await withTmpRepo(async (repoRoot) => {
        const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
        const paths = await writeHandleFixture(repoRoot, 'reused-id', {
          status: 'completed', completed_at: old, updated_at: old, exit_code: 0,
        });
        const opts = { repoRoot, staleGraceMs: 60_000, retentionTtlDays: 1, retentionCap: 0 };
        const preview = await sweepPeerRuns({ ...opts, applyRetention: false });
        deepStrictEqual(preview.planned_prunes.map((p) => p.run_id), ['reused-id']);

        // The window: the id is recycled by a new, LIVE run before apply lands.
        await writeHandleFixture(repoRoot, 'reused-id', {
          status: 'running', updated_at: new Date().toISOString(), pid: process.pid,
          process_fingerprint: { kind: 'none' },
        });

        const applied = await sweepPeerRuns({ ...opts, applyRetention: true });
        deepStrictEqual(applied.pruned, [], 'the live replacement is NOT deleted');
        strictEqual(await exists(paths.dir), true, 'the replacement payload survives');
        // MEASURED, and it corrects what this test first asserted: the protection
        // here comes from the apply pass RE-SCANNING (the replacement is
        // `running`, so it never enters `terminal` and is never planned), not
        // from the pre-delete re-verify — `prune_skipped` is empty. The re-verify
        // guards the strictly narrower window INSIDE one invocation, between the
        // scan and the deletion loop, which computing the whole plan up front is
        // what opened. Reaching that window from a test needs the scan paused
        // mid-flight (the Refine-verify peer used a FIFO); it is not covered
        // here, and saying so is better than an assertion that passes for the
        // wrong reason.
        deepStrictEqual(applied.prune_skipped, [], 'the re-scan handled it before the re-verify had to');
      });
    });

    it('the sweep report pins its full shape, not just the run ids', async () => {
      // Projecting ids let three mutations through: reporting every prune reason
      // as `ttl`, nulling every undateable `updated_at`, and printing `{}` from
      // the CLI. The operator reads the objects, so the test asserts the objects.
      await withTmpRepo(async (repoRoot) => {
        const now = new Date();
        const old = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000).toISOString();
        const recent = new Date(now.getTime() - 1000).toISOString();
        await writeHandleFixture(repoRoot, 'by-ttl', {
          status: 'completed', completed_at: old, updated_at: old, exit_code: 0,
        });
        await writeHandleFixture(repoRoot, 'by-cap-a', {
          status: 'completed', completed_at: recent, updated_at: recent, exit_code: 0,
        });
        await writeHandleFixture(repoRoot, 'by-cap-b', {
          status: 'completed', completed_at: recent, updated_at: recent, exit_code: 0,
        });
        await writeHandleFixture(repoRoot, 'undateable-x', {
          status: 'completed', completed_at: recent, updated_at: 'not-a-timestamp', exit_code: 0,
        });

        const report = await sweepPeerRuns({
          repoRoot, applyRetention: false, staleGraceMs: 60_000, retentionTtlDays: 1, retentionCap: 1,
        });
        // `ttl` and `cap` must be distinguishable — they are different operator facts.
        const byId = new Map(report.planned_prunes.map((p) => [p.run_id, p.reason]));
        strictEqual(byId.get('by-ttl'), 'ttl', 'an expired run is reported as ttl');
        strictEqual(byId.get('by-cap-b'), 'cap', 'an over-cap run is reported as cap, not ttl');
        // The undateable entry carries the offending VALUE, not a null placeholder.
        deepStrictEqual(report.undateable, [{ run_id: 'undateable-x', updated_at: 'not-a-timestamp' }]);
        deepStrictEqual(report.prune_skipped, []);
      });
    });

    it('peer-now managed runs remain excluded from ensemble_results/frontmatter', async () => {
      await withTmpRepo(async (repoRoot) => {
        const companionsRoot = await writeFakeCompanions(repoRoot);
        const workflowPath = join(repoRoot, P.workflowDirRel, 'wf.md');
        await mkdir(resolve(workflowPath, '..'), { recursive: true });
        const before = [
          '---',
          'schema_version: "1.1"',
          'ensemble_results: []',
          '---',
          'body',
          '',
        ].join('\n');
        await writeFile(workflowPath, before, 'utf8');

        await runPeer({
          repoRoot,
          runId: 'peer-now-side-channel',
          kind: 'peer-now',
          workflowPath,
          peer: 'claude',
          promptText: 'verbatim',
          outputFormat: 'text',
          cwd: repoRoot,
          env: fakeEnv(companionsRoot),
        });

        strictEqual(await readFile(workflowPath, 'utf8'), before);
        const handle = await readHandle(
          peerRunPaths(repoRoot, 'peer-now-side-channel').handle,
        );
        strictEqual(handle.kind, 'peer-now');
        strictEqual(handle.status, 'completed');
      });
    });
  });

  describe(`${persona}: peer-runner.mjs — CLI misuse`, () => {
    it('kind=ensemble requires workflow-path, phase, ensemble-type, and run-id', () => {
      const cp = spawnSync(process.execPath, [
        PEER_RUNNER_PATH,
        'run',
        '--kind', 'ensemble',
        '--peer', 'claude',
        '--prompt-text', 'x',
      ], { encoding: 'utf8' });

      strictEqual(cp.status, 2);
      ok(/run-id is required/.test(cp.stderr), cp.stderr);
    });
  });

  describeRunIdAllocator({
    label: persona,
    peerRunnerPath: PEER_RUNNER_PATH,
    mod: await import(pathToFileURL(PEER_RUNNER_PATH).href),
    expectedPrefixes: PERSONA_RUN_ID_PREFIXES,
    foreignPrefix: 'macro-plan',
    env: pipeEnv(),
  });

  // The owner's discussion-2 decision R2: a sweep report grows with the
  // ledger, and the CLI exits only once the pipe has taken all of it
  // (exitAfterFlush, scripts/lib/cli-entry.mjs).
  describe(`${persona}: peer-runner.mjs CLI — a sweep report over 64 KiB through a pipe`, () => {
    it('sweep previews the retention of a large ledger, and the reader gets the whole report', async () => {
      await withTmpRepo(async (repoRoot) => {
        const RUNS = 1000;
        const now = Date.now();
        const ids = [];
        for (let i = 0; i < RUNS; i += 1) {
          // Newest first: run 0 is the one a cap of 1 keeps.
          const runId = `sweep-${String(i).padStart(4, '0')}-${'r'.repeat(230)}`;
          const at = new Date(now - i * 1000).toISOString();
          await writeHandleFixture(repoRoot, runId, { status: 'completed', completed_at: at, updated_at: at, exit_code: 0 });
          ids.push(runId);
        }
        const r = await runThroughPipe(process.execPath, [
          PEER_RUNNER_PATH, 'sweep', '--repo-root', repoRoot, '--retention-cap', '1', '--retention-ttl-days', '3650',
        ], { cwd: repoRoot, env: pipeEnv() });
        strictEqual(r.timedOut, false, 'the CLI must exit');
        strictEqual(r.status, 0, `stderr: ${r.stderr}`);
        ok(Buffer.byteLength(r.stdout) > PIPE_FLOOR_BYTES,
          `the report is over ${PIPE_FLOOR_BYTES} bytes, more than a pipe takes at once, and arrives whole (got ${Buffer.byteLength(r.stdout)}; less is the exit before the pipe drained)`);
        const report = JSON.parse(r.stdout);
        deepStrictEqual(
          report.planned_prunes.map((p) => p.run_id).sort(),
          ids.slice(1).sort(),
          'the preview names every run but the newest',
        );
        ok(report.planned_prunes.every((p) => p.reason === 'cap'));
        deepStrictEqual(report.pruned, [], 'a preview deletes nothing');
      });
    });
  });
}

describe('peer-runner fixtures write as the owner: no inherited AGENTIC_* variable reaches them', () => {
  it('under a planted autopilot session the pending-entry probe passes, and fails without the drop (control)', () => {
    const file = fileURLToPath(import.meta.url);
    const probe = "an ensemble run's pending entry is its step's own write";
    const personas = personasFor('scripts/peer-runner.mjs').filter((p) => personaInfo(p).capabilities.dispatch_target === true).length;
    ok(personas > 0);
    const planted = runPlanted(file, probe);
    strictEqual(planted.status, 0, planted.out);
    deepStrictEqual([planted.pass, planted.fail], [personas, 0], planted.out);
    const control = runPlanted(file, probe, { control: true });
    strictEqual(control.status, 1, control.out);
    deepStrictEqual([control.pass, control.fail], [0, personas], control.out);
  });
});
