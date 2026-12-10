// ADR-0074 Decision 6, item 4 (C2-continue-check): the session's context
// reading, measured in process by the runtime's sensor and never read from a
// file (lib/context-reading.mjs). Every outcome is an answer, none a throw,
// and only a well-formed measured reading cites the context. The sensor and
// its resolution are seams; one case runs a stub runtime through the default
// resolver and spawn (medium: a subprocess).

import { describe, it } from 'node:test';
import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { personaInfo, personasFor } from './_personas.mjs';

const MEASURED = { atOrOverThreshold: false, measuredAt: '2026-12-10T05:00:00Z', source: 'transcript usage' };
const report = (over = {}) => JSON.stringify({ command: 'reading', status: 'measured', reason: null, measured_context: MEASURED, ...over });
const found = async () => '/runtime';
const ran = (r) => async () => ({ status: 0, stdout: '', stderr: '', error: null, ...r });

for (const persona of personasFor('scripts/lib/context-reading.mjs')) {
  const P = personaInfo(persona);
  const R = await import(pathToFileURL(join(P.root, 'scripts/lib/context-reading.mjs')).href);
  const read = (over) => R.readContextReading({ host: 'claude', checkout: '/w', env: {}, discover: found, ...over });

  describe(`${persona}: context reading (ADR-0074 Decision 6, item 4)`, () => {
    it('cites a well-formed measured reading, and nothing else', async () => {
      const ok = await read({ run: ran({ stdout: report() }) });
      deepStrictEqual([ok.measured, ok.sensor.state], [MEASURED, 'measured']);
      const cases = [
        ['unavailable', { stdout: report({ status: 'unavailable', reason: 'window-undeclared', measured_context: null }) }],
        ['malformed', { stdout: 'not json' }],
        ['malformed', { stdout: JSON.stringify({ command: 'check' }) }],
        ['malformed', { stdout: report({ measured_context: { ...MEASURED, extra: 1 } }) }],
        ['malformed', { stdout: report({ measured_context: { ...MEASURED, measuredAt: 'yesterday' } }) }],
        ['malformed', { stdout: report({ measured_context: { ...MEASURED, source: 'a\nb' } }) }],
        // A day no calendar holds (Date.parse rolls it to March 2), and a
        // report that says it is not a measurement beside one (C1-F10).
        ['malformed', { stdout: report({ measured_context: { ...MEASURED, measuredAt: '2026-02-30T05:00:00Z' } }) }],
        ['malformed', { stdout: report({ reason: 'stale' }) }],
        ['malformed', { stdout: report({ status: 'unavailable' }) }],
        ['failed', { status: 1, stderr: 'boom\n' }],
        ['failed', { status: null, error: new Error('ETIMEDOUT') }],
      ];
      for (const [state, r] of cases) {
        const got = await read({ run: ran(r) });
        deepStrictEqual([got.measured, got.sensor.state], [null, state], JSON.stringify(r));
      }
      strictEqual((await read({ run: ran({ stdout: report({ measured_context: null, reason: 'window-undeclared' }) }) })).sensor.reason, 'window-undeclared');
    });

    it('on Codex spawns nothing; an unresolved runtime or a resolver that throws reads none', async () => {
      const never = async () => { throw new Error('spawned'); };
      deepStrictEqual(await R.readContextReading({ host: 'codex', discover: never, run: never }), { measured: null, sensor: { state: 'host-unsupported' } });
      strictEqual((await read({ discover: async () => null, run: never })).sensor.state, 'runtime-unresolved');
      strictEqual((await read({ discover: never, run: never })).sensor.state, 'failed');
    });

    it('resolves the runtime by its sensor and floor, and runs it in the checkout', async (t) => {
      const root = tmpDir(t, `${persona}-ctx-`);
      const runtime = join(root, 'runtime');
      mkdirSync(join(runtime, '.claude-plugin'), { recursive: true });
      mkdirSync(join(runtime, 'scripts'), { recursive: true });
      writeFileSync(join(runtime, 'scripts', 'context.mjs'), `process.stdout.write(${JSON.stringify(report({ measured_context: { ...MEASURED, source: 'cwd' } }))}.replace('"cwd"', JSON.stringify(process.cwd())) + '\\n');\n`);
      const env = { PATH: process.env.PATH, HOME: root, AGENTIC_RUNTIME_ROOT: runtime };
      writeFileSync(join(runtime, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'runtime', version: '0.106.9' }));
      strictEqual((await R.readContextReading({ host: 'claude', checkout: root, env })).sensor.state, 'runtime-unresolved', 'below the floor');
      writeFileSync(join(runtime, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'runtime', version: R.CONTEXT_SENSOR_FLOOR }));
      const got = await R.readContextReading({ host: 'claude', checkout: root, env });
      deepStrictEqual([got.sensor.state, got.measured.source], ['measured', realpathSync(root)]);
    });
  });
}
