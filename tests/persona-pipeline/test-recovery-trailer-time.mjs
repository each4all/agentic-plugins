// ADR-0073 Decision 3, exit (c) (the S6 refine limits slice, history of
// 2026-12-14): the clean-tree recovery reads a commit's trailer block in one
// forward pass, so a block of many continuation lines takes time linear in
// it. Large tier (scripts/data/test-tiers.json): the case runs in a child
// process bounded in real time, far above what one pass takes (milliseconds
// on 100 000 lines) and far below what a scan back over the continuations
// before each one takes there (minutes).

import { describe, it } from 'node:test';
import { strictEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { personaInfo, personasFor } from './_personas.mjs';

for (const persona of personasFor('scripts/phase7-commit.mjs')) {
  const lib = pathToFileURL(personaInfo(persona).path('scripts/phase7-commit.mjs')).href;
  describe(`${persona}: the recovery's trailer read, in linear time`, () => {
    it('reads a trailer block of 100 000 continuation lines at once', () => {
      const code = `const P7 = await import(${JSON.stringify(lib)});
const message = 'fix: x\\n\\nCo-Authored-By: a\\n' + '  more\\n'.repeat(100000) + 'Workflow-ID: wf-1\\n';
process.stdout.write(String(P7.recoveryTrailerMatch(message, 'wf-1')));`;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 30_000 });
      strictEqual(r.signal, null, 'the read was stopped after 30 s');
      strictEqual(r.status, 0, r.stderr);
      strictEqual(r.stdout, 'true');
    });
  });
}
