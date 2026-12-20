// ADR-0074 Decision 7, item 2 (implementation note of 2026-12-06): the
// continuation records are read before any writer emits them. The shapes and
// projections are held in process through the pure module; the read rules
// (strict flat keys, a duplicated key, a newer document that still reads),
// the key order, and the companions' deletion by every writer that replaces
// or clears the next step through the functions the CLI calls, on a real
// workflow file; one CLI `read` per persona covers the dispatcher's output.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, strictEqual, throws } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { personaInfo, personasFor } from './_personas.mjs';

const BASELINE = {
  branch: 'test',
  head: '0000000000000000000000000000000000000000',
  status_digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
};
const T0 = '2026-12-06T10:00:00Z';
const D = (c) => c.repeat(64);
const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_')));

// One valid document of each kind.
const detail = (over = {}) => ({
  v: 1, published_digest: D('a'), for: { kind: 'verb', verb: 'critique', confidence: 'HIGH' },
  session: 'new', recorded_at: T0, args: {}, rationale: null, ...over,
});
const claimRecord = (over = {}) => ({
  v: 1,
  budget: { limit: 3, used: 1, opened_at: T0, opened_by: 'default' },
  claim: {
    id: 'cs-20261206T100000Z-0123abcd', transition: 'compose:critique', revision: 4, claimed_at: T0,
    executor: { host: 'claude', session: 'sess-1', pid: 4242, fingerprint: null },
    before: { next: { kind: 'verb', verb: 'critique', confidence: 'HIGH' }, tree: 'b'.repeat(40), evidence_digest: null },
  },
  last: { id: 'cs-20261206T090000Z-89abcdef', ended_at: T0, outcome: 'done' },
  ...over,
});
const rounds = (over = {}) => ({ v: 1, since: T0, limit: 2, counted: [{ attempt: 'run-1', at: T0 }], ...over });
const allowances = (over = {}) => ({
  v: 1,
  entries: [
    { base: 'c'.repeat(40), tree: 'd'.repeat(40), state: 'reserved', reserved_at: T0, attempt: null, used_at: null },
    { base: 'c'.repeat(40), tree: 'e'.repeat(40), state: 'used', reserved_at: T0, attempt: 'run-2', used_at: T0 },
  ],
  ...over,
});
const approval = (over = {}) => ({
  v: 1, id: 'da-20261206T100000Z-0123abcd', approved_at: T0,
  decide: { workflow_id: 'decide-20261206T090000Z-abcdef', run_id: null, note_digest: D('1') },
  shown_digest: D('2'), direction: 'Option B: one lib per record', ...over,
});
const within = (over = {}) => ({
  v: 1, recorded_at: T0, confidence: 'HIGH', approval_id: 'da-20261206T100000Z-0123abcd', plan_digest: D('3'), plan_verify_attempt: null, ...over,
});
const phaseDone = (over = {}) => ({
  v: 1, phase: 'phase-3-plan', verb: 'compose', entry_revision: 4, revision: 5, result: { attempt: 'plan-verify-20261206T100000Z-abcdef', outcome: 'concerns' },
  digest: D('4'), recorded_at: T0, ...over,
});

const scalar = (doc) => JSON.stringify(JSON.stringify(doc));

for (const persona of personasFor('scripts/lib/continuation-records.mjs')) {
  const P = personaInfo(persona);
  const C = await import(pathToFileURL(P.path('scripts/lib/continuation-records.mjs')).href);
  const S = await import(pathToFileURL(P.path('scripts/state.mjs')).href);
  const PI = await import(pathToFileURL(P.path('scripts/lib/process-identity.mjs')).href);
  const verbProfiles = Object.fromEntries(Object.entries(P.declaration.verbs).map(([v, d]) => [v, d.profiles ?? []]));
  const composeProfiles = verbProfiles.compose;
  const state = (key, doc, ctx) => C.decodeDocument(key, typeof doc === 'string' ? doc : JSON.stringify(doc), ctx).state;

  describe(`${persona}: the continuation records, in process`, () => {
    it('each document decodes: absent, ok, and unreadable when malformed, unknown, too large or newer', () => {
      const docs = {
        [C.NEXT_STEP_DETAIL_KEY]: detail(), [C.CONTINUE_CLAIM_KEY]: claimRecord(), [C.CRITIQUE_ROUNDS_INTERACTIVE_KEY]: rounds(),
        [C.VERIFY_ALLOWANCES_KEY]: allowances(), [C.DIRECTION_APPROVAL_KEY]: approval(), [C.WITHIN_DIRECTION_KEY]: within(),
        [C.PHASE_DONE_KEY]: phaseDone(),
      };
      deepStrictEqual(Object.keys(docs).sort(), [...C.CONTINUATION_DOCUMENT_KEYS].sort());
      for (const [key, doc] of Object.entries(docs)) {
        strictEqual(C.decodeDocument(key, undefined).state, 'absent', key);
        strictEqual(state(key, doc), 'ok', key);
        strictEqual(state(key, '{not json'), 'unreadable', key);
        strictEqual(state(key, { ...doc, extra: 1 }), 'unreadable', key);
        const newer = C.decodeDocument(key, JSON.stringify({ ...doc, v: 2 }));
        strictEqual(newer.state, 'unreadable', key);
        match(newer.diagnostic, /version 2 is newer than this reader's 1/);
        // Too large, though valid JSON of a valid document (trailing whitespace).
        const big = `${JSON.stringify(doc)}${' '.repeat(C.DOCUMENT_MAX_BYTES)}`;
        strictEqual(JSON.parse(big).v, 1);
        strictEqual(state(key, big), 'unreadable', key);
        // Nested deeper than a validator can walk: unreadable, never a throw.
        const deep = `{"v":${'['.repeat(8000)}${']'.repeat(8000)}}`;
        strictEqual(state(key, deep), 'unreadable', key);
        strictEqual(C.encodeDocument(key, doc), JSON.stringify(doc), key);
        throws(() => C.encodeDocument(key, { ...doc, v: 2 }), C.ContinuationRecordError);
      }
    });

    it('the shapes hold their own rules', () => {
      const bad = [
        [C.CONTINUE_CLAIM_KEY, claimRecord({ budget: { limit: 3, used: 0, opened_at: T0, opened_by: 'default' } }), /budget.used is 0/],
        [C.CONTINUE_CLAIM_KEY, claimRecord({ budget: { limit: 1, used: 2, opened_at: T0, opened_by: 'owner' } }), /past budget.limit/],
        [C.CONTINUE_CLAIM_KEY, claimRecord({ last: { id: 'cs-20261206T100000Z-0123abcd', ended_at: T0, outcome: 'done' } }), /still held/],
        [C.CONTINUE_CLAIM_KEY, claimRecord({ budget: { limit: 3, used: 1, opened_at: '2026-02-30T10:00:00Z', opened_by: 'default' } }), /real UTC instant/],
        [C.CRITIQUE_ROUNDS_INTERACTIVE_KEY, rounds({ counted: [{ attempt: 'a', at: T0 }, { attempt: 'a', at: T0 }] }), /counted twice/],
        [C.CRITIQUE_ROUNDS_INTERACTIVE_KEY, rounds({ counted: [{ attempt: 'a', at: '2026-12-06T09:59:59Z' }] }), /counted before since/],
        [C.VERIFY_ALLOWANCES_KEY, allowances({ entries: [{ ...allowances().entries[1], used_at: '2026-12-06T09:00:00Z' }] }), /used before it was reserved/],
        [C.CRITIQUE_ROUNDS_INTERACTIVE_KEY, rounds({ limit: 1, counted: [{ attempt: 'a', at: T0 }, { attempt: 'b', at: T0 }] }), /past limit/],
        [C.VERIFY_ALLOWANCES_KEY, allowances({ entries: [allowances().entries[0], allowances().entries[0]] }), /repeats the change/],
        [C.VERIFY_ALLOWANCES_KEY, allowances({ entries: [{ ...allowances().entries[1], attempt: null }] }), /used with no attempt/],
        [C.DIRECTION_APPROVAL_KEY, approval({ direction: 'two\nlines' }), /one non-blank line/],
        [C.WITHIN_DIRECTION_KEY, within({ confidence: 'LOW' }), /confidence is not one of HIGH, MEDIUM/],
        // C1-F2: a fingerprint the identity comparer cannot use reads unreadable.
        [C.CONTINUE_CLAIM_KEY, claimRecord({ claim: { ...claimRecord().claim, executor: { ...claimRecord().claim.executor, fingerprint: { kind: 'linux_proc_starttime', command: 'node' } } } }), /starttime is not a Linux start time/],
        [C.CONTINUE_CLAIM_KEY, claimRecord({ claim: { ...claimRecord().claim, executor: { ...claimRecord().claim.executor, fingerprint: { kind: 'linux_proc_starttime', starttime: 12, command: 'node' } } } }), /starttime is not a Linux start time/],
        [C.CONTINUE_CLAIM_KEY, claimRecord({ claim: { ...claimRecord().claim, executor: { ...claimRecord().claim.executor, fingerprint: { kind: 'linux_proc_starttime', starttime: '0123', command: 'node' } } } }), /starttime is not a Linux start time/],
        [C.CONTINUE_CLAIM_KEY, claimRecord({ claim: { ...claimRecord().claim, executor: { ...claimRecord().claim.executor, fingerprint: { kind: 'macos_lstart_command', command: 'node' } } } }), /lstart is not a start time/],
        [C.CONTINUE_CLAIM_KEY, claimRecord({ claim: { ...claimRecord().claim, executor: { ...claimRecord().claim.executor, fingerprint: { kind: 'macos_lstart_command', lstart: 'x', command: 'node', pinned: { lstart: 'Tue 6 Dec', command: 'node' } } } } }), /pinned is not a C-locale start time/],
        [C.CONTINUE_CLAIM_KEY, claimRecord({ claim: { ...claimRecord().claim, executor: { ...claimRecord().claim.executor, fingerprint: { kind: 'macos_lstart_command', lstart: 'x', command: 'node', pinned: { lstart: 'Foo Bar 99 99:99:99 2026', command: 'node' } } } } }), /pinned is not a C-locale start time/],
        [C.CONTINUE_CLAIM_KEY, claimRecord({ claim: { ...claimRecord().claim, executor: { ...claimRecord().claim.executor, fingerprint: { kind: 'macos_lstart_command', lstart: 'x', command: 'node', pinned: { lstart: 'Sun Dec 32 10:00:00 2026', command: 'node' } } } } }), /pinned is not a C-locale start time/],
        [C.CONTINUE_CLAIM_KEY, claimRecord({ claim: { ...claimRecord().claim, executor: { ...claimRecord().claim.executor, fingerprint: { kind: 'windows_start' } } } }), /kind is not a fingerprint kind this reader knows/],
      ];
      for (const [key, doc, why] of bad) match(C.documentProblem(key, doc) ?? '', why, `${key}: ${JSON.stringify(doc)}`);
      // A pinned start time is held field by field: weekday, month, day, hour,
      // and a date that exists with that weekday (round 2).
      const pinned = (lstart) => claimRecord({ claim: { ...claimRecord().claim, executor: { ...claimRecord().claim.executor, fingerprint: { kind: 'macos_lstart_command', lstart: 'x', command: 'node', pinned: { lstart, command: 'node' } } } } });
      for (const lstart of ['Sun Dec  6 10:00:00 2026', 'Sun Dec 06 10:00:00 2026', 'Tue Feb 29 10:00:00 2028']) strictEqual(C.documentProblem(C.CONTINUE_CLAIM_KEY, pinned(lstart)), null, lstart);
      for (const lstart of ['Xyz Dec  6 10:00:00 2026', 'Sun Dez  6 10:00:00 2026', 'Sun Dec  6 24:00:00 2026', 'Fri Feb 31 10:00:00 2026', 'Mon Dec  6 10:00:00 2026', 'Sun Feb 29 10:00:00 2026']) {
        match(C.documentProblem(C.CONTINUE_CLAIM_KEY, pinned(lstart)) ?? '', /pinned is not a C-locale start time/, lstart);
      }
      // Nested deep in a member no validator walks (C2-F4): unreadable past the
      // bound, where a reader formatting it would overflow; read below it.
      const nestedClaim = (n) => JSON.stringify(claimRecord({ claim: { ...claimRecord().claim, executor: { ...claimRecord().claim.executor, fingerprint: { kind: 'none', ancestors: JSON.parse(`${'['.repeat(n)}${']'.repeat(n)}`) } } } }));
      strictEqual(C.decodeDocument(C.CONTINUE_CLAIM_KEY, nestedClaim(20)).state, 'ok');
      const tooDeep = C.decodeDocument(C.CONTINUE_CLAIM_KEY, nestedClaim(40));
      strictEqual(tooDeep.state, 'unreadable');
      match(tooDeep.diagnostic, /nested deeper than 32 levels/);
      throws(() => C.encodeDocument(C.CONTINUE_CLAIM_KEY, JSON.parse(nestedClaim(40))), /nested deeper than 32 levels/);
      strictEqual(C.encodeDocument(C.CONTINUE_CLAIM_KEY, JSON.parse(nestedClaim(20))), nestedClaim(20));
      // The fingerprints the identity reader takes (lib/process-identity.mjs fingerprintForPid) read.
      for (const f of [
        null, { kind: 'none' },
        { kind: 'linux_proc_starttime', starttime: '123456', command: 'node x', clock: 'pid:[1]', ancestors: [] },
        { kind: 'macos_lstart_command', lstart: 'Di  6 Dez 10:00:00 2026', command: 'node' },
        { kind: 'macos_lstart_command', lstart: 'x', command: 'node', pinned: { lstart: 'Sun Dec  6 10:00:00 2026', command: 'node' } },
        // A long command line, which a macOS fingerprint carries twice.
        { kind: 'macos_lstart_command', lstart: 'x', command: 'n'.repeat(3000), pinned: { lstart: 'Sun Dec  6 10:00:00 2026', command: 'n'.repeat(3000) } },
      ]) strictEqual(C.documentProblem(C.CONTINUE_CLAIM_KEY, claimRecord({ claim: { ...claimRecord().claim, executor: { ...claimRecord().claim.executor, fingerprint: f } } })), null, JSON.stringify(f).slice(0, 200));
    });

    it('the fingerprint the identity reader takes of this process reads (C1-F2)', async () => {
      const f = await PI.fingerprintForPid(process.pid);
      strictEqual(C.documentProblem(C.CONTINUE_CLAIM_KEY, claimRecord({ claim: { ...claimRecord().claim, executor: { ...claimRecord().claim.executor, fingerprint: f } } })), null, JSON.stringify(f));
    });

    it('a detail carries the arguments its verb takes, and a rationale exactly when the step is done', () => {
      const p = (over) => C.documentProblem(C.NEXT_STEP_DETAIL_KEY, detail(over), { verbProfiles });
      strictEqual(p({ for: { kind: 'verb', verb: 'compose', confidence: 'HIGH' }, args: { profile: composeProfiles.at(-1), request: 'do it' } }), null);
      match(p({ for: { kind: 'verb', verb: 'compose', confidence: 'HIGH' }, args: { profile: 'no-such-profile' } }), /is not a profile of compose/);
      match(p({ for: { kind: 'verb', verb: 'frame', confidence: 'HIGH' }, args: { profile: 'x' } }), /unknown field "profile"/);
      match(p({ for: { kind: 'verb', verb: 'decide', confidence: 'HIGH' }, args: { request: 'A or B' } }), /missing field "decision_size"/);
      strictEqual(p({ for: { kind: 'verb', verb: 'decide', confidence: 'HIGH' }, args: { decision_size: 'minor', request: 'A or B' } }), null);
      match(p({ for: { kind: 'verb', verb: 'refine', confidence: 'HIGH' }, args: { request: '   ' } }), /request is not non-blank/);
      match(p({ for: { kind: 'commit', verb: null, confidence: 'HIGH' }, args: { request: 'x' } }), /must be empty for a commit/);
      match(p({ for: { kind: 'done', verb: null, confidence: 'HIGH' } }), /rationale is required for a done/);
      strictEqual(p({ for: { kind: 'done', verb: null, confidence: 'HIGH' }, rationale: 'nothing to change' }), null);
      match(p({ rationale: 'why' }), /only for a done next step/);
    });

    it('the companions read fresh only beside their own next step at the digest they recorded; a session needs a fresh detail', () => {
      const next = { next_step_kind: 'verb', next_step_verb: 'critique', next_step_confidence: 'HIGH' };
      const fm = { ...next, next_step_session: 'new', next_step_detail: JSON.stringify(detail()) };
      let r = C.projectNextStep(fm, { digest: D('a'), verbProfiles });
      deepStrictEqual([r.detail.state, r.session.state, r.session.value], ['fresh', 'fresh', 'new']);
      r = C.projectNextStep(fm, { digest: D('f'), verbProfiles });
      deepStrictEqual([r.detail.state, r.session.state], ['stale', 'stale']);
      r = C.projectNextStep({ ...fm, next_step_confidence: 'LOW' }, { digest: D('a'), verbProfiles });
      deepStrictEqual([r.detail.state, r.session.state], ['stale', 'stale']);
      r = C.projectNextStep({ ...fm, next_step_session: 'either' }, { digest: D('a'), verbProfiles });
      deepStrictEqual([r.detail.state, r.session.state], ['fresh', 'stale']);
      // A session with no next step, as an older writer can leave it.
      r = C.projectNextStep({ next_step_session: 'new' }, { digest: D('a'), verbProfiles });
      deepStrictEqual([r.detail.state, r.session.state], ['absent', 'stale']);
      r = C.projectNextStep({ ...fm, next_step_detail: JSON.stringify(detail({ v: 2 })) }, { digest: D('a'), verbProfiles });
      deepStrictEqual([r.detail.state, r.detail.doc, r.session.state], ['unreadable', null, 'stale']);
      // The close reason survives a later write, never another next step.
      const done = { next_step_kind: 'done', next_step_confidence: 'HIGH', next_step_detail: JSON.stringify(detail({ for: { kind: 'done', verb: null, confidence: 'HIGH' }, rationale: 'no change needed' })) };
      strictEqual(C.closeReason(done), 'no change needed');
      strictEqual(C.closeReason({ ...done, next_step_kind: 'commit' }), null);
    });

    it('the within-direction mark is current only against the approval it names', () => {
      const fm = { direction_approval: JSON.stringify(approval()), compose_within_direction: JSON.stringify(within()) };
      deepStrictEqual(Object.values(C.projectDirection(fm)).map((x) => x.state), ['current', 'current']);
      fm.compose_within_direction = JSON.stringify(within({ approval_id: 'da-20261206T110000Z-0123abcd' }));
      deepStrictEqual(Object.values(C.projectDirection(fm)).map((x) => x.state), ['current', 'stale']);
      fm.direction_approval = JSON.stringify(approval({ v: 2 }));
      deepStrictEqual(Object.values(C.projectDirection(fm)).map((x) => x.state), ['unreadable', 'stale']);
      strictEqual(C.projectRevision({}), 0);
      throws(() => C.validateRevision(-1), C.ContinuationRecordError);
      throws(() => C.validateNextStepSession('same'), C.ContinuationRecordError);
    });
  });

  describe(`${persona}: the continuation records on a workflow file`, () => {
    async function workflow(t) {
      const repoRoot = tmpDir(t, `${persona}-continuation-`);
      await S.createWorkflow({ repoRoot, verb: 'compose', host: 'claude', persona, gitBaseline: BASELINE, originalRequest: 'continuation', env: noEnv() });
      const [workflowPath] = await S.listWorkflowFiles(repoRoot);
      return workflowPath;
    }
    const scoped = [
      'revision: 7',
      `continue_claim: ${scalar(claimRecord())}`,
      `critique_rounds_interactive: ${scalar(rounds())}`,
      `verify_allowances: ${scalar(allowances())}`,
      `direction_approval: ${scalar(approval())}`,
      `compose_within_direction: ${scalar(within())}`,
      `phase_done: ${scalar(phaseDone())}`,
    ];
    // Put `lines` at the end of the frontmatter, as a writer of these keys
    // would, in place of the lines of the same keys the file holds (every
    // write records a revision, B2).
    async function put(workflowPath, lines) {
      const text = await readFile(workflowPath, 'utf8');
      const end = text.indexOf('\n---\n', 4);
      const keyOf = (l) => l.slice(0, l.indexOf(':'));
      const given = new Set(lines.map(keyOf));
      const kept = text.slice(0, end).split('\n').filter((l, i) => i === 0 || !given.has(keyOf(l)));
      await writeFile(workflowPath, `${kept.join('\n')}\n${lines.join('\n')}${text.slice(end)}`);
    }
    const frontLines = async (workflowPath) => {
      const text = await readFile(workflowPath, 'utf8');
      return text.slice(4, text.indexOf('\n---\n', 4)).split('\n');
    };
    const read = async (workflowPath) => S.parseWorkflowFile(await readFile(workflowPath, 'utf8'));

    it('a writer puts every key last, in key order, and a document a newer writer left reads unreadable while the workflow still reads', async (t) => {
      const workflowPath = await workflow(t);
      const { frontmatter, body } = await read(workflowPath);
      // Given out of order, with a newer claim record.
      const fm = { ...frontmatter, compose_within_direction: JSON.stringify(within()), revision: 2, next_step_session: 'new',
        continue_claim: JSON.stringify({ ...claimRecord(), v: 2, novel: true }), refine_runs: JSON.stringify({ v: 1, runs: [] }) };
      await writeFile(workflowPath, S.assembleWorkflowFile(fm, body));
      const keys = (await frontLines(workflowPath)).map((l) => l.slice(0, l.indexOf(':')));
      // After refine_runs, the last key an older reader knows.
      deepStrictEqual(keys.slice(-5), ['refine_runs', 'next_step_session', 'revision', 'continue_claim', 'compose_within_direction']);
      const back = await read(workflowPath);
      strictEqual(back.frontmatter.revision, 2);
      const projection = S.continuationProjection(back.frontmatter, back.body);
      strictEqual(projection.continue_claim.state, 'unreadable');
      match(projection.continue_claim.diagnostic, /newer/);
      deepStrictEqual([projection.revision, projection.next_step_session.state, projection.compose_within_direction.state], [2, 'stale', 'stale']);
    });

    it('a flat key out of form and a key given twice are read errors; a session with no next step is not', async (t) => {
      const workflowPath = await workflow(t);
      const good = await readFile(workflowPath, 'utf8');
      const cases = [
        [['next_step_session: "same"'], /next_step_session must be one of new, either/],
        [['revision: -1'], /revision must be a whole number/],
        [['revision: "3"'], /revision must be a whole number/],
        [['revision: 9007199254740992'], /revision must be a whole number/],
        [['revision: 1', 'revision: 2'], /revision appears twice/],
        [[`next_step_detail: ${scalar(detail())}`, `next_step_detail: ${scalar(detail())}`], /next_step_detail appears twice/],
      ];
      for (const [lines, why] of cases) {
        await writeFile(workflowPath, good);
        await put(workflowPath, lines);
        throws(() => S.parseWorkflowFile(readFileSync(workflowPath, 'utf8')), why);
      }
      await writeFile(workflowPath, good);
      await put(workflowPath, ['next_step_session: "either"', `next_step_detail: ${scalar(detail({ v: 9 }))}`]);
      const { frontmatter } = await read(workflowPath);
      strictEqual(frontmatter.next_step_session, 'either');
    });

    // Every writer that replaces or clears the next step drops the
    // companions, readable or not, and leaves every workflow-scoped record
    // as it was, but the revision, which every write moves on by one (B2).
    const writers = [
      ['append, a next step replaced', (w) => S.appendPhase({ workflowPath: w, host: 'claude', event: 'updated', nextStep: { kind: 'commit', confidence: 'HIGH' } })],
      ['append, the same next step again', (w) => S.appendPhase({ workflowPath: w, host: 'claude', event: 'updated', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' } })],
      ['append, the next step cleared', (w) => S.appendPhase({ workflowPath: w, host: 'claude', event: 'updated', clearNextStep: true })],
      ['set-terminal', (w) => S.setTerminal({ workflowPath: w, host: 'claude', terminalPhase: 'summary-complete', terminalMarker: false, nextStep: { kind: 'done', confidence: 'HIGH' } })],
      ['finish-verb', (w) => S.finishVerb({ workflowPath: w, host: 'claude', nextAction: 'n', nextStep: { kind: 'verb', verb: 'frame', confidence: 'LOW' }, env: {} })],
      ['finish-verb with an owner gate', (w) => S.finishVerb({ workflowPath: w, host: 'claude', nextAction: 'Owner: pick A or B', nextStep: { kind: 'owner-decision', confidence: 'HIGH' },
        ownerGate: { gate: 'decide-conflict', anchor: 'ensemble-synthesis' }, env: {} }), undefined, 'owner-decision'],
      ['awaiting-owner-clear', async (w) => {
        await S.clearAwaitingOwner({ workflowPath: w, host: 'claude', gate: 'scope-routing', nextStep: { kind: 'done', confidence: 'HIGH' }, env: {} });
      }, (w) => S.setAwaitingOwner({ workflowPath: w, host: 'claude', gate: 'scope-routing', anchor: 'r' })],
      ['awaiting-owner-clear, no next step', async (w) => {
        await S.clearAwaitingOwner({ workflowPath: w, host: 'claude', gate: 'scope-routing', clearNextStep: true, env: {} });
      }, (w) => S.setAwaitingOwner({ workflowPath: w, host: 'claude', gate: 'scope-routing', anchor: 'r' })],
    ];
    // A writer that records a detail of its own (C1: finish-verb's owner-gate
    // form, its next step taking no arguments) replaces the companions with
    // its own, fresh, rather than leaving none.
    for (const [name, write, setup, recordsOwn] of writers) {
      for (const docVersion of [1, 2]) {
        it(`${name} drops the companions (detail v${docVersion}), keeps every workflow-scoped record and moves the revision on`, async (t) => {
          const workflowPath = await workflow(t);
          await S.appendPhase({ workflowPath, host: 'claude', event: 'updated', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' } });
          if (setup) await setup(workflowPath);
          await put(workflowPath, ['next_step_session: "new"', `next_step_detail: ${scalar(detail({ v: docVersion }))}`, ...scoped]);
          await write(workflowPath);
          const lines = await frontLines(workflowPath);
          if (recordsOwn) {
            ok(!lines.includes('next_step_session: "new"'), lines.join('\n'));
            const r = await read(workflowPath);
            const p = S.continuationProjection(r.frontmatter, r.body);
            deepStrictEqual([p.next_step_detail.state, p.next_step_detail.doc.for.kind, p.next_step_detail.doc.args], ['fresh', recordsOwn, {}]);
            deepStrictEqual(lines.filter((l) => !l.startsWith('next_step_detail:')).slice(-scoped.length), ['revision: 8', ...scoped.slice(1)]);
          } else {
            ok(!lines.some((l) => l.startsWith('next_step_session:') || l.startsWith('next_step_detail:')), lines.join('\n'));
            deepStrictEqual(lines.slice(-scoped.length), ['revision: 8', ...scoped.slice(1)]);
          }
        });
      }
    }

    it('a write that leaves the next step alone keeps the companions, which then read stale', async (t) => {
      const workflowPath = await workflow(t);
      await S.appendPhase({ workflowPath, host: 'claude', event: 'updated', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' } });
      const before = await read(workflowPath);
      const digest = S.publicationDigest(before.frontmatter, before.body);
      await put(workflowPath, ['next_step_session: "new"', `next_step_detail: ${scalar(detail({ published_digest: digest }))}`]);
      let r = await read(workflowPath);
      strictEqual(S.publicationDigest(r.frontmatter, r.body), digest, 'the companions are outside the digest');
      deepStrictEqual([S.continuationProjection(r.frontmatter, r.body).next_step_detail.state, S.continuationProjection(r.frontmatter, r.body).next_step_session.state], ['fresh', 'fresh']);
      await S.appendPhase({ workflowPath, host: 'claude', event: 'updated', phaseLabel: 'Phase 2', phaseNote: 'unrelated' });
      r = await read(workflowPath);
      strictEqual(r.frontmatter.next_step_session, 'new');
      const p = S.continuationProjection(r.frontmatter, r.body);
      deepStrictEqual([p.next_step_detail.state, p.next_step_session.state], ['stale', 'stale']);
    });

    it('the publication digest leaves out the companions and what a write stamps, and takes in what changes the workflow', async (t) => {
      const workflowPath = await workflow(t);
      const { frontmatter, body } = await read(workflowPath);
      const d = S.publicationDigest(frontmatter, body);
      const same = [
        { ...frontmatter, verify_handoff: { v: 1, generation: 9, handoff: D('c') } },
        { ...frontmatter, verify_attempt: { v: 1 } },
        { ...frontmatter, updated_at: '2030-01-01T00:00:00Z', last_snapshot: '2030-01-01T00:00:00Z' },
        { ...frontmatter, host_history: [...frontmatter.host_history, { event: 'snapshot', host: 'claude', at: '2030-01-01T00:00:00Z' }] },
        { ...frontmatter, next_step_session: 'new', next_step_detail: JSON.stringify(detail()) },
        // C1-F1: the workflow-scoped records are bookkeeping about carrying the next step out.
        { ...frontmatter, revision: 5, continue_claim: JSON.stringify(claimRecord()), critique_rounds_interactive: JSON.stringify(rounds()),
          verify_allowances: JSON.stringify(allowances()), direction_approval: JSON.stringify(approval()), compose_within_direction: JSON.stringify(within()) },
      ];
      for (const fm of same) strictEqual(S.publicationDigest(fm, body), d, JSON.stringify(Object.keys(fm)));
      // The body as assembleWorkflowFile writes it: leading blank lines dropped, a final newline added.
      const ends = S.publicationDigest(frontmatter, '# x\n');
      strictEqual(S.publicationDigest(frontmatter, '# x'), ends, 'the body as written');
      strictEqual(S.publicationDigest(frontmatter, '\n\n# x\n'), ends, 'the body as written');
      ok(S.publicationDigest({ ...frontmatter, next_action: 'other' }, body) !== d);
      ok(S.publicationDigest({ ...frontmatter, host_history: [...frontmatter.host_history, { event: 'updated', host: 'claude', at: T0 }] }, body) !== d);
      ok(S.publicationDigest(frontmatter, `${body}### Phase 2\n`) !== d);
      // C1-F3: a key this reader carries hashes as the key a reader that knows it reads.
      const known = { ...frontmatter, next_action: 'later' };
      const carried = { ...frontmatter };
      delete carried.next_action;
      carried[S.FORWARD_COMPAT_UNKNOWNS] = [{ key: 'next_action', value: 'later', raw: '"later"' }];
      strictEqual(S.publicationDigest(carried, body), S.publicationDigest(known, body));
      // An entry a caller built, with no raw text, as the serializer writes it.
      carried[S.FORWARD_COMPAT_UNKNOWNS] = [{ key: 'next_action', value: 'later' }];
      strictEqual(S.publicationDigest(carried, body), S.publicationDigest(known, body));
      // A carried key named like a prototype member is a key like any other.
      const proto = (value) => ({ ...frontmatter, [S.FORWARD_COMPAT_UNKNOWNS]: [{ key: 'constructor', value, raw: JSON.stringify(value) }] });
      ok(S.publicationDigest(proto('a'), body) !== S.publicationDigest(proto('b'), body));
      ok(S.publicationDigest(proto('a'), body) !== d);
    });

    it('a claim that reserves the step and moves the revision leaves its detail fresh (C1-F1)', async (t) => {
      const workflowPath = await workflow(t);
      await S.appendPhase({ workflowPath, host: 'claude', event: 'updated', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' } });
      const before = await read(workflowPath);
      const digest = S.publicationDigest(before.frontmatter, before.body);
      await put(workflowPath, ['next_step_session: "new"', `next_step_detail: ${scalar(detail({ published_digest: digest }))}`, 'revision: 4', `continue_claim: ${scalar(claimRecord())}`]);
      const r = await read(workflowPath);
      const p = S.continuationProjection(r.frontmatter, r.body);
      deepStrictEqual([p.next_step_detail.state, p.next_step_session.state, p.continue_claim.state], ['fresh', 'fresh', 'current']);
    });

    it('every write moves the revision on by one, from 1 at the creation; a snapshot keeps it (B2)', async (t) => {
      const workflowPath = await workflow(t);
      const rev = async () => (await read(workflowPath)).frontmatter.revision;
      strictEqual(await rev(), 1);
      await S.appendPhase({ workflowPath, host: 'claude', event: 'updated', phaseLabel: 'Phase 2', phaseNote: 'n' });
      strictEqual(await rev(), 2);
      await S.snapshot({ workflowPath, host: 'claude', trigger: 'stop', statusDigest: '' });
      strictEqual(await rev(), 2, 'a snapshot is no change');
      await S.appendPhase({ workflowPath, host: 'claude', event: 'updated', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' } });
      strictEqual(await rev(), 3);
      await put(workflowPath, [`revision: ${Number.MAX_SAFE_INTEGER}`]);
      const full = await readFile(workflowPath, 'utf8');
      await S.appendPhase({ workflowPath, host: 'claude', event: 'updated', phaseLabel: 'Phase 3', phaseNote: 'n' }).then(
        () => { throw new Error('a revision at the largest safe integer moved on'); },
        (err) => match(err.message, /cannot move on/),
      );
      strictEqual(await readFile(workflowPath, 'utf8'), full, 'nothing was written');
    });

    it('read shows the projection beside the raw keys (the CLI)', async (t) => {
      const workflowPath = await workflow(t);
      const r0 = spawnSync(process.execPath, [P.path('scripts/state.mjs'), 'read', '--workflow-path', workflowPath], { encoding: 'utf8', env: noEnv() });
      strictEqual(r0.status, 0, r0.stderr);
      strictEqual(JSON.parse(r0.stdout)._continuation.revision, 1, 'a workflow created records its first revision');
      await put(workflowPath, scoped);
      const r = spawnSync(process.execPath, [P.path('scripts/state.mjs'), 'read', '--workflow-path', workflowPath], { encoding: 'utf8', env: noEnv() });
      strictEqual(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      strictEqual(out.revision, 7);
      deepStrictEqual(
        Object.fromEntries(Object.entries(out._continuation).map(([k, v]) => [k, typeof v === 'object' ? v.state : v])),
        { revision: 7, next_step_session: 'absent', next_step_detail: 'absent', continue_claim: 'current', critique_rounds_interactive: 'current',
          verify_allowances: 'current', direction_approval: 'current', compose_within_direction: 'current',
          // At another phase than the workflow's: a record that does not describe it.
          phase_done: 'stale' },
      );
    });
  });
}

