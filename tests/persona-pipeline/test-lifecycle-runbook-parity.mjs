// ADR-0074 Decision 5, item 2 (W1b): the start lifecycle a persona declares
// (persona.json `lifecycle`) is the one its phase boundary reference tables
// and its start runbooks enter. Small: text.
//
// Each phase is entered by the reference's one entry block, which reads the
// verb from the declaration, so what can drift is the table (phase, verb,
// what it goes on to) and a runbook that never names a phase. A runbook's own
// `state.mjs append` that records a phase with a verb would be a second
// entry. Engineer's bootstrap marker (phase-1-discover, which its brainstorm
// replaces) is no lifecycle phase.

import { describe, it } from 'node:test';
import { deepStrictEqual, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { REPO_ROOT, personaInfo, personasFor } from './_personas.mjs';

// The (phase, verb, call) triples the runbook records: each state.mjs call's
// own text, from its command word to the end of its continued lines.
function recorded(text) {
  const out = [];
  const re = /state\.mjs"? (append|create) \\\n((?:[^\n]*\\\n)*[^\n]*)/g;
  for (const m of text.matchAll(re)) {
    const phase = /--current-phase (phase-[a-z0-9-]+)/.exec(m[2])?.[1];
    const verb = /--verb '?([a-z]+)'?/.exec(m[2])?.[1];
    if (phase && verb) out.push({ call: m[1], phase, verb });
  }
  return out;
}

for (const persona of personasFor('scripts/state.mjs')) {
  const P = personaInfo(persona);
  describe(`${persona}: the declared start lifecycle is the runbook's (ADR-0074 Decision 5)`, () => {
    const lifecycle = P.declaration.lifecycle;
    const runbook = readFileSync(join(REPO_ROOT, 'plugins', persona, 'commands', 'start.md'), 'utf8');
    const calls = recorded(runbook);

    // The follow-up hold is recorded by refine's own writer at exit (c)
    // (state.mjs refine-cap, ADR-0073 Decision 3), never entered.
    const entered = lifecycle.phases.filter((p) => p.id !== 'phase-8-refine-cap-hold');

    it('the reference tables each declared phase with its verb and where it goes on to', () => {
      const reference = readFileSync(join(REPO_ROOT, 'plugins', persona, 'core/skills/_shared/references/phase-boundary.md'), 'utf8');
      const rows = [...reference.matchAll(/^\| `(phase-[a-z0-9-]+)` \| ([a-z]+) \| ([^|]+) \|/gm)]
        .map((m) => [m[1], m[2], [...m[3].matchAll(/`([a-z0-9-]+)`/g)].map((x) => x[1])]);
      deepStrictEqual(rows, entered.map((p) => [p.id, p.verb, p.next]));
    });

    it('each start surface names every declared phase, and no block of its own enters one', () => {
      const skill = readFileSync(join(REPO_ROOT, 'plugins', persona, 'core/skills/start/SKILL.md'), 'utf8');
      for (const [label, text] of [['command', runbook], ['skill', skill]]) {
        for (const p of entered) ok(text.includes(p.id), `${label}: ${p.id} is declared but never named`);
        ok(text.includes('references/phase-boundary.md'), `${label} points to the reference`);
      }
      deepStrictEqual(calls.map((c) => [c.call, c.phase, c.verb]), [['create', 'phase-1-discover', 'investigate']]);
    });

    it('ends at the commit with the commit surface, at the owner\'s publish without it', () => {
      deepStrictEqual(lifecycle.end, P.capabilities.commit_surface === true ? 'commit' : 'owner-publish');
    });
  });
}
