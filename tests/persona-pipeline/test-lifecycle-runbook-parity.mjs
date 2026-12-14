// ADR-0074 Decision 5, item 2 (C2-continue-check, owner decision O1 of
// 2026-12-10): the start lifecycle a persona declares (persona.json
// `lifecycle`, format 1.5) is the one its start runbook records. Small: text.
//
// Each `state.mjs append` in commands/start.md that names a literal
// `--current-phase` and `--verb` records a declared phase with that verb, and
// each declared phase is recorded so by the runbook, the bootstrap's
// `create` included. Engineer's bootstrap marker (phase-1-discover, which
// its brainstorm replaces in the next block) is no lifecycle phase. Codex
// runs the same command text, so one runbook holds for both hosts.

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

    it('records each declared phase with its verb, and no other phase with a verb', () => {
      ok(calls.length > 0, 'the runbook records a phase (guards a vacuous pass)');
      const declared = new Map(lifecycle.phases.map((p) => [p.id, p.verb]));
      const bootstrap = calls.filter((c) => c.call === 'create');
      deepStrictEqual(bootstrap.map((c) => [c.phase, c.verb]), [['phase-1-discover', 'investigate']]);
      for (const c of calls) {
        if (c.call === 'create' && !declared.has(c.phase)) continue;
        deepStrictEqual([c.phase, declared.get(c.phase)], [c.phase, c.verb], `${c.call} records ${c.phase} with ${c.verb}`);
      }
      const seen = new Set(calls.map((c) => c.phase));
      // The follow-up hold is recorded by refine's own writer at exit (c)
      // (state.mjs refine-cap, ADR-0073 Decision 3), not by a runbook call.
      for (const p of lifecycle.phases) if (p.id !== 'phase-8-refine-cap-hold') ok(seen.has(p.id), `${p.id} is declared but the runbook never records it`);
    });

    it('ends at the commit with the commit surface, at the owner\'s publish without it', () => {
      deepStrictEqual(lifecycle.end, P.capabilities.commit_surface === true ? 'commit' : 'owner-publish');
    });
  });
}
