// ADR-0074 Decision 6, items 2 to 5 — the one session-advice function
// (persona-pipeline/files/scripts/lib/session-advice.mjs, generated into each
// persona): its precedence, first match wins; the capture clause; `none:` for
// a background task; the host's syntax; which results may be persisted; and
// the inputs it refuses. Small: function calls only. The persona copies are
// held to the source by the persona-pipeline drift check.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, strictEqual, throws } from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

import { REPO_ROOT } from './_personas.mjs';

const SOURCE = `${REPO_ROOT}/persona-pipeline/files/scripts/lib/session-advice.mjs`;
const A = await import(pathToFileURL(SOURCE).href);
const base = { host: 'claude', checkout: '/work/repo', command: '/engineer:resume', resumes: 'compose-20261207T000000Z-abcdef' };
const reading = (over) => ({ atOrOverThreshold: over, measuredAt: '2026-12-07T06:00:00Z', source: 'transcript usage' });

describe('session advice: precedence (Decision 6, item 2)', () => {
  const cases = [
    ['rule 1: the conversation, over everything below', { needsConversation: 'the owner gate scope-routing', measuredContext: reading(true), chainContinues: true, cleanSeam: 'ready-to-archive' }, 'same', 1],
    ['rule 1: a background task this session launched', { backgroundTask: 'peer run plan-verify-1' }, 'same', 1],
    ['rule 2: a measured reading at or above the threshold, over a continuing chain and a seam', { measuredContext: reading(true), chainContinues: true, cleanSeam: 'ready-to-archive' }, 'new', 2],
    ['rule 3: the chain continues, over a seam', { measuredContext: reading(false), chainContinues: true, cleanSeam: 'new-deliverable' }, 'same', 3],
    ['rule 4: a workflow ready to archive', { cleanSeam: 'ready-to-archive' }, 'new', 4],
    ['rule 4: a new deliverable', { cleanSeam: 'new-deliverable' }, 'new', 4],
    ['rule 5: otherwise', {}, 'either', 5],
    ['rule 5: a reading under the threshold is no reason', { measuredContext: reading(false) }, 'either', 5],
  ];
  for (const [name, input, session, rule] of cases) {
    it(name, () => {
      const advice = A.sessionAdvice({ ...base, ...input });
      strictEqual(advice.session, session);
      strictEqual(advice.rule, rule);
      strictEqual(advice.rule_name, A.ADVICE_RULES[rule - 1]);
      strictEqual(advice.persistable, rule === 4 || rule === 5);
    });
  }
});

describe('session advice: the reason and the command for a new session', () => {
  it('rule 1 with a measured reading at or above the threshold adds the capture clause; without one, never cites the context', () => {
    const over = A.sessionAdvice({ ...base, needsConversation: 'the conflict being decided', measuredContext: reading(true) });
    match(over.reason, /capture the handoff \(`runtime:context capture`\) before continuing/);
    const none = A.sessionAdvice({ ...base, needsConversation: 'the conflict being decided' });
    strictEqual(/context/.test(none.reason), false);
    const either = A.sessionAdvice(base);
    strictEqual(/context/.test(either.reason), false);
  });

  it('a background task gives none and why; the conversation alone still gives the command', () => {
    const task = A.sessionAdvice({ ...base, needsConversation: 'x', backgroundTask: 'peer run plan-verify-1' });
    match(task.new_session, /^none: peer run plan-verify-1 /);
    const talk = A.sessionAdvice({ ...base, needsConversation: 'the owner gate scope-routing' });
    strictEqual(talk.new_session, 'in /work/repo: /engineer:resume (resumes compose-20261207T000000Z-abcdef)');
  });

  it('rule 5 says a new session works too and names the command to type there', () => {
    strictEqual(A.sessionAdvice(base).reason, 'a new session works too; type /engineer:resume there and it resumes');
  });

  it('rule 2 names the reading it was measured from', () => {
    match(A.sessionAdvice({ ...base, measuredContext: reading(true) }).reason, /transcript usage, 2026-12-07T06:00:00Z/);
  });

  it("the command is spelled in the host's syntax, its arguments left as written", () => {
    const codex = A.sessionAdvice({ ...base, host: 'codex', command: '/orchestrator:next A2 --workflow=macro-x' });
    strictEqual(codex.command, '$orchestrator:next A2 --workflow=macro-x');
    match(codex.new_session, /^in \/work\/repo: \$orchestrator:next /);
    strictEqual(A.localizeCommand('$engineer:critique', 'claude'), '/engineer:critique');
    strictEqual(A.localizeCommand('/engineer:frame /engineer:notes', 'codex'), '$engineer:frame /engineer:notes');
    strictEqual(A.localizeCommand('see /tmp/a:b', 'codex'), 'see /tmp/a:b');
  });

  it('renders the seventh field as two lines', () => {
    deepStrictEqual(A.sessionAdviceLines(A.sessionAdvice({ ...base, cleanSeam: 'new-deliverable' })), [
      '- session:  new — a clean seam: the next step is a new deliverable',
      '            new session: in /work/repo: /engineer:resume (resumes compose-20261207T000000Z-abcdef)',
    ]);
  });
});

describe('session advice: refused inputs', () => {
  const bad = [
    ['an unknown host', { host: 'neutral' }],
    ['a relative checkout', { checkout: 'repo' }],
    ['a command over two lines', { command: '/engineer:resume\n/engineer:commit' }],
    ['an unknown input', { risk: 'red' }],
    ['a reading without its time', { measuredContext: { atOrOverThreshold: true, source: 's' } }],
    ['a reading of an impossible instant', { measuredContext: { atOrOverThreshold: true, measuredAt: '2026-02-31T00:00:00Z', source: 's' } }],
    ['a reading with an extra field', { measuredContext: { ...reading(true), stale: false } }],
    ['a clean seam out of its set', { cleanSeam: 'merged' }],
    ['a chain flag that is no boolean', { chainContinues: 'yes' }],
    ['a blank conversation reason', { needsConversation: '  ' }],
  ];
  for (const [name, over] of bad) {
    it(name, () => throws(() => A.sessionAdvice({ ...base, ...over }), A.SessionAdviceError));
  }
});
