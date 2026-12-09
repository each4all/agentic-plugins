// ADR-0074 Decision 4, item 3 (implementation note of 2026-12-09, B2): the
// executor of a continued step and its liveness, from each persona's copy of
// lib/continue-claim.mjs, on this machine's own processes. Large: the
// process lineage is read from the live process table (on macOS the whole
// table, one ps), so this file runs on the large tier
// (scripts/data/test-tiers.json). The rules a fake system can hold are in
// test-continue-claim-cli.mjs.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, strictEqual } from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { personaInfo, personasFor } from './_personas.mjs';

// The executor and its liveness, from each persona's copy of the library, on
// this machine's own processes (Linux and macOS, where a lineage is read).
const lineageHere = process.platform === 'linux' || process.platform === 'darwin';

for (const persona of personasFor('scripts/lib/continue-claim.mjs')) {
  const LIBS = await import(pathToFileURL(join(personaInfo(persona).root, 'scripts/lib/continue-claim.mjs')).href);
  describe(`${persona}: the executor and its liveness (lib/continue-claim.mjs)`, { skip: !lineageHere && 'no process lineage on this platform' }, () => {
    const env = (pid, session = 'sess-x') => ({ CLAUDE_CODE_SESSION_ID: session, CLAUDE_PID: String(pid) });

    it('names an ancestor process with its session; anything else is no executor', async () => {
      const r = await LIBS.resolveExecutor({ host: 'claude', env: env(process.ppid) });
      strictEqual(r.ok, true, r.detail);
      deepStrictEqual([r.executor.host, r.executor.session, r.executor.pid], ['claude', 'sess-x', process.ppid]);
      // Sealed: no command line is recorded, which may carry a prompt; the
      // record still reads as every reader requires (the R1 readers too).
      match(r.executor.fingerprint.command, /^sha256:[0-9a-f]{64}$/);
      const RECORDS = await import(pathToFileURL(join(personaInfo(persona).root, 'scripts/lib/continuation-records.mjs')).href);
      const taken = RECORDS.takeClaim(undefined, { revision: 1, transition: 'verb:critique', next: null, executor: r.executor, before: { next: null, tree: null, evidence_digest: null }, now: new Date('2026-12-09T05:00:00Z'), claimId: RECORDS.claimIdFor(new Date('2026-12-09T05:00:00Z'), '0000aaaa'), budgetLimit: 20 });
      strictEqual(taken.state, 'claimed');
      strictEqual(RECORDS.claimState(taken.raw).state, 'current', 'the claim of a real executor reads back');
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
      try {
        const notAncestor = await LIBS.resolveExecutor({ host: 'claude', env: env(child.pid) });
        deepStrictEqual([notAncestor.ok, notAncestor.reason], [false, 'executor-unknown']);
      } finally {
        child.kill('SIGKILL');
      }
      strictEqual((await LIBS.resolveExecutor({ host: 'claude', env: { CLAUDE_PID: String(process.ppid) } })).ok, false);
      strictEqual((await LIBS.resolveExecutor({ host: 'claude', env: env('nope') })).ok, false);
      const codex = await LIBS.resolveExecutor({ host: 'codex', env: { ...env(process.ppid), CODEX_THREAD_ID: 't' } });
      deepStrictEqual([codex.ok, /Codex/.test(codex.detail)], [false, true]);
    });

    it('judges a recorded executor live, gone once it exits or its pid is another process, and unknown without a fingerprint', async () => {
      const { executor } = await LIBS.resolveExecutor({ host: 'claude', env: env(process.ppid) });
      strictEqual(await LIBS.executorLiveness(executor), 'live');
      if (executor.fingerprint.kind === 'linux_proc_starttime') {
        strictEqual(await LIBS.executorLiveness({ ...executor, fingerprint: { ...executor.fingerprint, starttime: '1' } }), 'gone', 'the pid reused');
        strictEqual(await LIBS.executorLiveness({ ...executor, fingerprint: { ...executor.fingerprint, clock: `other-boot${executor.fingerprint.clock.slice(executor.fingerprint.clock.indexOf('/'))}` } }), 'gone', 'booted since');
      }
      strictEqual(await LIBS.executorLiveness({ ...executor, fingerprint: { kind: 'none', clock: executor.fingerprint.clock } }), 'unknown', 'no fingerprint');
      const [boot, time, pidns] = executor.fingerprint.clock.split('/');
      if (pidns !== undefined) {
        strictEqual(await LIBS.executorLiveness({ ...executor, fingerprint: { ...executor.fingerprint, clock: [boot, time, 'pid:[1]'].join('/') } }), 'unknown', 'another pid namespace: its pid names another process');
        strictEqual(await LIBS.executorLiveness({ ...executor, fingerprint: { ...executor.fingerprint, clock: [boot, 'time:[1]', pidns].join('/') } }), 'unknown', 'another time namespace: its start times are offset');
      }
      strictEqual(await LIBS.executorLiveness({ ...executor, fingerprint: { ...executor.fingerprint, clock: null } }), 'unknown', 'no clock');
      const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
      await new Promise((r) => child.on('exit', r));
      strictEqual(await LIBS.executorLiveness({ ...executor, pid: child.pid }), 'gone');
    });
  });
}
