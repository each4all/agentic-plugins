// ADR-0074 Decision 3, item 2 (implementation note of 2026-12-08,
// D1-direction-approval): the direction approval and the "within direction"
// mark. What a record is bound to (the latest decide note, the latest plan
// note, the latest plan-verify attempt) is held in process through the pure
// module; the writers through the functions the CLI calls, on a real workflow
// file: records only (no note, no host_history event), never deleting or
// replacing a record this version cannot read, refused where the ADR keeps
// the owner's judgment, and engineer's alone. One CLI call covers the
// dispatcher's file flags.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, rejects, strictEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { personaInfo, personasFor } from './_personas.mjs';

const BASELINE = {
  branch: 'test',
  head: '0000000000000000000000000000000000000000',
  status_digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
};
const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_')));
const NOW = new Date('2026-12-08T01:02:03Z');
const DECIDE = 'Phase 1: Decide (synthesized)';
const PLAN = 'Phase 1: Compose (synthesized)';
const decideNote = (rec) => `### Ensemble skipped: decide (local-only)\n\n### Recommendation\n\n${rec}`;

for (const persona of personasFor('scripts/lib/direction-records.mjs')) {
  const root = personaInfo(persona).root;
  const L = await import(pathToFileURL(join(root, 'scripts/lib/direction-records.mjs')).href);
  const S = await import(pathToFileURL(join(root, 'scripts/state.mjs')).href);
  const engineer = JSON.parse(await readFile(join(root, 'persona.json'), 'utf8')).capabilities.commit_surface;

  describe(`${persona}: what the direction records are bound to`, () => {
    it('a note runs from its label to the next phase heading, owner gate resolution or run marker, CRLF read alike', () => {
      const body = [
        '### Phase 1: Decide (synthesized)', '', 'old', '',
        '### Phase 1: Decide (synthesized)', '', '### Ensemble launched: decide at x', '', 'new', '',
        '### Owner gate resolved: decide-conflict at y', '', 'z', '',
      ].join('\n');
      const note = L.latestNote(body, DECIDE);
      strictEqual(note.text, '### Phase 1: Decide (synthesized)\n\n### Ensemble launched: decide at x\n\nnew\n\n');
      strictEqual(L.latestNote(body.replace(/\n/g, '\r\n'), DECIDE).lines.join('|'), note.lines.join('|'));
      strictEqual(L.latestNote(`${body}<!-- agentic: critique run -->\n### Phase 1: Critique (synthesized)\n`, DECIDE).text, note.text);
      strictEqual(L.latestNote('### Phase 2: Explore\n', DECIDE), null);
      // A resume marker and a consultation end a note too.
      strictEqual(L.latestNote(`### ${DECIDE}\n\nr\n\n### Resume\n\nback\n`, DECIDE).text, `### ${DECIDE}\n\nr\n\n`);
      strictEqual(L.latestNote(`### ${DECIDE}\n\nr\n\n### [Peer] codex consultation\n\nq\n`, DECIDE).text, `### ${DECIDE}\n\nr\n\n`);
      // The digest drops the trailing blank lines a later write adds.
      strictEqual(L.noteDigest(L.latestNote(`### ${DECIDE}\n\nr`, DECIDE)), L.noteDigest(L.latestNote(`### ${DECIDE}\n\nr\n\n\n`, DECIDE)));
      // A later plan note of either label is the plan.
      strictEqual(L.planBinding(`### ${PLAN}\n\na\n\n### Phase 3: Plan (synthesized)\n\nb\n`).label, 'Phase 3: Plan (synthesized)');
    });

    it('the decide binding names the run only when the note says one launched', () => {
      const rows = [{ phase: 'decide', run_id: 'brainstorm-1' }, { phase: 'compose', run_id: 'plan-verify-1' }];
      const launched = `### ${DECIDE}\n\n### Ensemble launched: decide at x\n\nr\n`;
      deepStrictEqual(L.decideBinding({ workflowId: 'w', body: launched, ensembleResults: rows }),
        { workflow_id: 'w', run_id: 'brainstorm-1', note_digest: L.noteDigest(L.latestNote(launched, DECIDE)) });
      strictEqual(L.decideBinding({ workflowId: 'w', body: `### ${DECIDE}\n\n${decideNote('r')}\n`, ensembleResults: rows }).run_id, null);
      strictEqual(L.decideBinding({ workflowId: 'w', body: launched, ensembleResults: [] }).run_id, null);
      strictEqual(L.decideBinding({ workflowId: 'w', body: '', ensembleResults: rows }), null);
    });

    it('the attempt is the latest plan-verify one in ledger order, whatever its times', () => {
      const doc = { attempts: [
        { id: 'a1', type: 'plan-verify', registered_at: '2026-12-08T09:00:00Z' },
        { id: 'a2', type: 'plan-verify', recorded_at: '2026-12-08T01:00:00Z' },
        { id: 'a3', type: 'review', registered_at: '2026-12-08T10:00:00Z' },
      ] };
      strictEqual(L.latestPlanVerifyAttempt(doc), 'a2');
      strictEqual(L.latestPlanVerifyAttempt({ attempts: [{ id: 'r', type: 'review' }] }), null);
      strictEqual(L.latestPlanVerifyAttempt(null), null);
      match(L.newApprovalId(NOW, Buffer.from([0xde, 0xad, 0xbe, 0xef])), /^da-20261208T010203Z-deadbeef$/);
    });
  });

  describe(`${persona}: the direction writers on a workflow file`, () => {
    async function workflow(t) {
      const repoRoot = tmpDir(t, `${persona}-direction-`);
      await S.createWorkflow({ repoRoot, verb: 'decide', host: 'claude', persona, gitBaseline: BASELINE, originalRequest: 'direction', env: noEnv() });
      const [workflowPath] = await S.listWorkflowFiles(repoRoot);
      return { repoRoot, workflowPath };
    }
    const note = (workflowPath, phaseLabel, phaseNote, extra = {}) => S.appendPhase({
      workflowPath, host: 'claude', phaseLabel, phaseNote, currentPhase: 'phase-2-presented', nextAction: 'next', event: 'updated', env: noEnv(), ...extra,
    });
    const read = async (workflowPath) => S.parseWorkflowFile(await readFile(workflowPath, 'utf8'));
    const ctxOf = (workflowPath) => S.directionContext({ workflowPath });
    const approve = async (workflowPath, over = {}) => S.directionApprove({
      workflowPath, host: 'claude', direction: 'Two records, written by the owner\'s answer and the plan verb', shown: 'Direction\n\n- T1\n- T2', env: noEnv(), now: NOW,
      context: over.context ?? await ctxOf(workflowPath), ...over,
    });
    const asked = (body) => body.replace(/^\n+/, '');

    if (!engineer) {
      it('refuses: the approval and the mark are engineer\'s (commit_surface)', async (t) => {
        const { workflowPath } = await workflow(t);
        await note(workflowPath, DECIDE, decideNote('A'));
        const before = await readFile(workflowPath, 'utf8');
        await rejects(approve(workflowPath), /commit_surface/);
        await rejects(S.directionMark({ workflowPath, host: 'claude', confidence: 'HIGH', context: await ctxOf(workflowPath), env: noEnv() }), /commit_surface/);
        strictEqual(await readFile(workflowPath, 'utf8'), before);
      });
      return;
    }

    it('records the approval alone, bound to the decide result the context showed; the same answer writes nothing; a decide or an approval recorded since refuses', async (t) => {
      const { workflowPath } = await workflow(t);
      await note(workflowPath, DECIDE, decideNote('A'));
      const ctx = await ctxOf(workflowPath);
      deepStrictEqual([ctx.approval.state, ctx.decide.run_id], ['absent', null]);
      const before = await read(workflowPath);
      const first = await approve(workflowPath, { context: ctx });
      strictEqual(first.written, true);
      match(first.approval.id, /^da-20261208T010203Z-[0-9a-f]{8}$/);
      const after = await read(workflowPath);
      // Records only: the body (every write adds a leading blank line,
      // assembleWorkflowFile), the history and the publication digest unchanged.
      strictEqual(asked(after.body), asked(before.body));
      deepStrictEqual(after.frontmatter.host_history, before.frontmatter.host_history);
      strictEqual(S.publicationDigest(after.frontmatter, after.body), S.publicationDigest(before.frontmatter, before.body));
      // A retry of the same answer, with the context it was asked on.
      const again = await approve(workflowPath, { context: ctx, now: new Date('2026-12-08T05:00:00Z') });
      deepStrictEqual([again.written, again.approval.id], [false, first.approval.id]);
      // A delayed answer, asked before that approval, never replaces it.
      await rejects(approve(workflowPath, { context: ctx, direction: 'Another direction' }), /an approval was recorded since/);
      // An unrelated phase note, a resume and a consultation keep it current; a later decide does not.
      await note(workflowPath, 'Phase 2: Explore', 'map');
      await note(workflowPath, 'Resume', 'back');
      await note(workflowPath, '[Peer] codex consultation', 'asked');
      strictEqual((await ctxOf(workflowPath)).approval.state, 'current');
      await note(workflowPath, DECIDE, decideNote('B'));
      const later = await ctxOf(workflowPath);
      deepStrictEqual([later.approval.state, later.approval.id], ['not-current', first.approval.id]);
      // The answer to A, given after B was recorded.
      await rejects(approve(workflowPath, { context: ctx }), /not the one the context showed/);
      await rejects(approve(workflowPath, { context: { ...later, workflow_id: 'decide-other' } }), /read from workflow decide-other/);
    });

    it('marks the plan the context showed against its approval; HIGH only with the next step HIGH; NONE withdraws it; a later plan makes it not current', async (t) => {
      const { workflowPath } = await workflow(t);
      strictEqual((await S.directionMark({ workflowPath, host: 'claude', confidence: 'HIGH', context: await ctxOf(workflowPath), env: noEnv() })).reason, 'no-approval');
      await note(workflowPath, DECIDE, decideNote('A'));
      const { approval } = await approve(workflowPath);
      const mark = async (over) => S.directionMark({ workflowPath, host: 'claude', env: noEnv(), now: NOW, context: over.context ?? await ctxOf(workflowPath), ...over });
      await rejects(mark({ confidence: 'HIGH' }), /not the one the context showed/);
      await note(workflowPath, PLAN, 'T1, T2', { verb: 'compose', profile: 'plan', nextStep: { kind: 'verb', verb: 'critique', confidence: 'MEDIUM' } });
      await rejects(mark({ confidence: 'HIGH' }), /next step at HIGH/);
      await rejects(mark({ confidence: 'LOW' }), /HIGH, MEDIUM, NONE/);
      const seen = await ctxOf(workflowPath);
      await rejects(mark({ confidence: 'MEDIUM', context: { ...seen, approval: { ...seen.approval, id: 'da-20261208T010203Z-00000000' } } }), /judge the plan again/);
      strictEqual((await mark({ confidence: 'MEDIUM' })).mark.confidence, 'MEDIUM');
      await note(workflowPath, PLAN, 'T1, T2', { nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' } });
      const judged = await ctxOf(workflowPath);
      const before = await read(workflowPath);
      const high = await mark({ confidence: 'HIGH', context: judged });
      deepStrictEqual([high.mark.approval_id, high.mark.plan_verify_attempt], [approval.id, null]);
      const after = await read(workflowPath);
      strictEqual(asked(after.body), asked(before.body));
      deepStrictEqual(after.frontmatter.host_history, before.frontmatter.host_history);
      // A resume after the plan keeps the mark current.
      await note(workflowPath, 'Resume', 'back');
      strictEqual((await ctxOf(workflowPath)).mark.state, 'current');
      // NONE on the same plan and approval withdraws it; NONE again writes nothing.
      deepStrictEqual((await mark({ confidence: 'NONE' })).reason, 'withdrawn');
      strictEqual((await read(workflowPath)).frontmatter.compose_within_direction, undefined);
      deepStrictEqual((await mark({ confidence: 'NONE' })).written, false);
      strictEqual((await mark({ confidence: 'HIGH' })).mark.confidence, 'HIGH');
      // A judgment of the earlier plan, after a new one was recorded.
      await note(workflowPath, PLAN, 'T1, T2, T3');
      strictEqual((await ctxOf(workflowPath)).mark.state, 'not-current');
      await rejects(mark({ confidence: 'HIGH', context: judged }), /not the one the context showed/);
      // Against an approval a later decide made not current.
      await note(workflowPath, DECIDE, decideNote('B'));
      await note(workflowPath, PLAN, 'T1, T2, T3', { verb: 'compose', profile: 'plan' });
      await rejects(mark({ confidence: 'MEDIUM' }), /the approval is not current/);
    });

    it('a mark is bound to the review and the mark the context showed: an attempt registered or settled since, a mark recorded or withdrawn since, an unreadable ledger refuse; the same judgment writes nothing', async (t) => {
      const { workflowPath } = await workflow(t);
      await note(workflowPath, DECIDE, decideNote('A'));
      await approve(workflowPath);
      await note(workflowPath, PLAN, 'T1', { verb: 'compose', profile: 'plan', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' } });
      const mark = async (over) => S.directionMark({ workflowPath, host: 'claude', env: noEnv(), now: NOW, context: over.context ?? await ctxOf(workflowPath), ...over });
      // The review attempts ledger, set as a writer would leave it.
      const attempt = (id, closed) => ({ id, phase: 'compose', type: 'plan-verify', state: closed ? 'closed' : 'open', tree_reason: 'no-tree', registered_at: '2026-12-08T01:00:00Z',
        ...(closed ? { outcome: 'concerns', recorded_at: '2026-12-08T01:05:00Z' } : {}) });
      const setLedger = async (raw) => {
        const text = (await readFile(workflowPath, 'utf8')).replace(/^review_attempts: .*\n/m, '');
        const end = text.indexOf('\n---\n', 4);
        await writeFile(workflowPath, `${text.slice(0, end)}\nreview_attempts: ${JSON.stringify(raw)}${text.slice(end)}`);
      };
      const ledger = (...attempts) => JSON.stringify({ v: 1, attempts, coverage: { history_incomplete: false, reasons: [] } });
      await setLedger(ledger(attempt('plan-verify-a', false)));
      const open = await ctxOf(workflowPath);
      strictEqual(open.plan_verify.attempt, 'plan-verify-a');
      // A plan is judged after its plan-verify settled.
      await rejects(mark({ confidence: 'MEDIUM', context: open }), /plan-verify-a is still open/);
      // Settled since the context was read: another review than the one judged.
      await setLedger(ledger(attempt('plan-verify-a', true)));
      const unchanged = await readFile(workflowPath, 'utf8');
      await rejects(mark({ confidence: 'HIGH', context: open }), /plan-verify review is not the one the context showed/);
      const settled = await ctxOf(workflowPath);
      // A later attempt registered since.
      await setLedger(ledger(attempt('plan-verify-a', true), attempt('plan-verify-b', true)));
      await rejects(mark({ confidence: 'HIGH', context: settled }), /plan-verify review is not the one the context showed/);
      await setLedger(ledger(attempt('plan-verify-a', true)));
      strictEqual(await readFile(workflowPath, 'utf8'), unchanged);
      const first = await mark({ confidence: 'HIGH', context: settled });
      deepStrictEqual([first.written, first.mark.plan_verify_attempt], [true, 'plan-verify-a']);
      // A retry with the context it was judged on: the same judgment, nothing written.
      deepStrictEqual([(await mark({ confidence: 'HIGH', context: settled })).written, (await mark({ confidence: 'HIGH', context: settled })).reason], [false, 'same']);
      // A delayed MEDIUM or NONE, judged before that HIGH, neither replaces nor withdraws it.
      await rejects(mark({ confidence: 'MEDIUM', context: settled }), /a mark was recorded or withdrawn since/);
      await rejects(mark({ confidence: 'NONE', context: settled }), /a mark was recorded or withdrawn since/);
      // The same judgment again writes nothing.
      const marked = await ctxOf(workflowPath);
      const before = await readFile(workflowPath, 'utf8');
      deepStrictEqual([(await mark({ confidence: 'HIGH', context: marked })).written, (await mark({ confidence: 'HIGH', context: marked })).reason], [false, 'same']);
      strictEqual(await readFile(workflowPath, 'utf8'), before);
      // The same HIGH is still refused when a new HIGH would be: an owner gate pending.
      const end = before.indexOf('\n---\n', 4);
      await writeFile(workflowPath, `${before.slice(0, end)}\nawaiting_owner_gate: "scope-routing"\nawaiting_owner_since: "2026-12-08T00:00:00Z"\nawaiting_owner_pointer: "a.md#b"${before.slice(end)}`);
      await rejects(mark({ confidence: 'HIGH', context: marked }), /HIGH is withheld while an owner judgment is pending/);
      await writeFile(workflowPath, before);
      // Withdrawn since: a HIGH judged before the withdrawal does not restore it.
      await mark({ confidence: 'NONE', context: marked });
      await rejects(mark({ confidence: 'HIGH', context: marked }), /a mark was recorded or withdrawn since/);
      // A ledger this version cannot read: the review is unknown, nothing is
      // written, and a context read on it stays unknown once it is gone.
      await setLedger(JSON.stringify({ v: 99 }));
      const unknown = await ctxOf(workflowPath);
      strictEqual(unknown.plan_verify.readable, false);
      await rejects(mark({ confidence: 'MEDIUM' }), /review attempts the workflow holds cannot be read/);
      const text = (await readFile(workflowPath, 'utf8')).replace(/^review_attempts: .*\n/m, '');
      await writeFile(workflowPath, text);
      await rejects(mark({ confidence: 'MEDIUM', context: unknown }), /review attempts the context was read against cannot be read/);
    });

    it('NONE withdraws only the mark of the plan it judged; an unreadable mark is kept; a code compose note is not a plan; another persona\'s workflow is refused', async (t) => {
      const { workflowPath } = await workflow(t);
      await note(workflowPath, DECIDE, decideNote('A'));
      await approve(workflowPath);
      const planNote = (tasks) => `### Ensemble synthesis: compose (profile=plan) verdict=agreed\n\n${tasks}`;
      await note(workflowPath, PLAN, planNote('T1'), { verb: 'compose', profile: 'plan', nextStep: { kind: 'verb', verb: 'critique', confidence: 'HIGH' } });
      const mark = async (over) => S.directionMark({ workflowPath, host: 'claude', env: noEnv(), now: NOW, context: over.context ?? await ctxOf(workflowPath), ...over });
      await mark({ confidence: 'HIGH' });
      const markedPlan = (await ctxOf(workflowPath)).plan.plan_digest;
      // A code compose after the plan shares the label, and is not the plan,
      // in the runbook's form: the launched or skipped heading, which names no
      // profile, then the synthesis heading, which does.
      await note(workflowPath, PLAN, '### Ensemble launched: compose at 2026-12-08T02:00:00Z\n\n### Ensemble synthesis: compose (profile=code) verdict=agreed\n\nsrc/x.mjs');
      deepStrictEqual([(await ctxOf(workflowPath)).plan.plan_digest, (await ctxOf(workflowPath)).mark.state], [markedPlan, 'current']);
      await note(workflowPath, PLAN, '### Ensemble skipped: compose (local-only)\n\n### Ensemble synthesis: compose (profile=code) verdict=agreed\n\nsrc/y.mjs');
      deepStrictEqual([(await ctxOf(workflowPath)).plan.plan_digest, (await ctxOf(workflowPath)).mark.state], [markedPlan, 'current']);
      // Only the first compose heading decides: an example quoted in a plan does not.
      strictEqual(L.planBinding(`### ${PLAN}\n\n${planNote('T9')}\n\n    ### Ensemble synthesis: compose (profile=code) verdict=x\n### Ensemble synthesis: compose (profile=code) verdict=x\n`).label, PLAN);
      // NONE for a later plan leaves the earlier plan's mark alone.
      await note(workflowPath, PLAN, planNote('T1, T2'), { verb: 'compose', profile: 'plan' });
      const none = await mark({ confidence: 'NONE' });
      deepStrictEqual([none.written, none.reason], [false, 'none']);
      ok((await read(workflowPath)).frontmatter.compose_within_direction);
      // A mark this version cannot read is not replaced.
      const newer = JSON.stringify({ v: 2, confidence: 'HIGH' });
      const text = (await readFile(workflowPath, 'utf8')).replace(/^compose_within_direction: .*\n/m, '');
      const end = text.indexOf('\n---\n', 4);
      await writeFile(workflowPath, `${text.slice(0, end)}\ncompose_within_direction: ${JSON.stringify(newer)}${text.slice(end)}`);
      await rejects(mark({ confidence: 'MEDIUM' }), /recorded mark cannot be read by this version/);
      strictEqual((await read(workflowPath)).frontmatter.compose_within_direction, newer);
      // Another persona's workflow, though the id matches.
      const foreign = (await readFile(workflowPath, 'utf8')).replace(/^persona: .*$/m, 'persona: founder');
      await writeFile(workflowPath, foreign);
      await rejects(mark({ confidence: 'MEDIUM' }), /the workflow is founder's/);
      await rejects(approve(workflowPath), /the workflow is founder's/);
    });

    it('refuses under an autopilot run, with an owner gate pending, and over a record it cannot read, which it keeps', async (t) => {
      const { workflowPath } = await workflow(t);
      await note(workflowPath, DECIDE, decideNote('A'));
      await rejects(approve(workflowPath, { env: { ...noEnv(), AGENTIC_AUTOPILOT: 'autopilot-20261208T010203Z-abcdef' } }), /only the owner approves/);
      await S.setAwaitingOwner({ workflowPath, host: 'claude', gate: 'peer-conflict', anchor: 'ensemble-synthesis', env: noEnv() });
      await rejects(approve(workflowPath), /peer-conflict is pending/);
      await S.clearAwaitingOwner({ workflowPath, host: 'claude', gate: 'peer-conflict', resolution: 'go', nextAction: 'go', clearNextStep: true, env: noEnv() });
      const newer = JSON.stringify({ v: 2, id: 'da-20261208T010203Z-deadbeef' });
      const text = await readFile(workflowPath, 'utf8');
      const end = text.indexOf('\n---\n', 4);
      await writeFile(workflowPath, `${text.slice(0, end)}\ndirection_approval: ${JSON.stringify(newer)}${text.slice(end)}`);
      await rejects(approve(workflowPath), /cannot be read by this version.*not replaced/);
      strictEqual((await read(workflowPath)).frontmatter.direction_approval, newer);
      await rejects(S.directionMark({ workflowPath, host: 'claude', confidence: 'MEDIUM', context: await ctxOf(workflowPath), env: noEnv() }), /cannot be read by this version/);
    });

    it('the CLI reads the context, the direction and what was shown from files', async (t) => {
      const { repoRoot, workflowPath } = await workflow(t);
      await note(workflowPath, DECIDE, decideNote('A'));
      const run = (...args) => spawnSync(process.execPath, [join(root, 'scripts/state.mjs'), ...args], { cwd: repoRoot, encoding: 'utf8', env: noEnv() });
      const ctx = run('direction-context', '--workflow-path', workflowPath);
      strictEqual(ctx.status, 0, ctx.stderr);
      const dir = tmpDir(t, `${persona}-direction-text-`);
      await writeFile(join(dir, 'context.json'), ctx.stdout);
      await writeFile(join(dir, 'direction.txt'), 'Ship the two records\n');
      await writeFile(join(dir, 'shown.txt'), 'Direction: ship\n\n- T1\n');
      const args = ['--workflow-path', workflowPath, '--host', 'claude', '--direction-file', join(dir, 'direction.txt'), '--shown-file', join(dir, 'shown.txt')];
      const twice = run('direction-approve', ...args, '--shown-file', join(dir, 'direction.txt'), '--context-file', join(dir, 'context.json'));
      strictEqual(twice.status, 2);
      match(twice.stderr, /--shown-file is given more than once/);
      const missing = run('direction-approve', ...args, '--context-file', join(dir, 'absent.json'));
      strictEqual(missing.status, 1);
      match(missing.stderr, /cannot read the context/);
      const out = run('direction-approve', ...args, '--context-file', join(dir, 'context.json'));
      strictEqual(out.status, 0, out.stderr);
      const printed = JSON.parse(out.stdout);
      deepStrictEqual([printed.written, printed.direction], [true, 'Ship the two records']);
      strictEqual((await ctxOf(workflowPath)).approval.id, printed.approval_id);
      const doc = JSON.parse((await read(workflowPath)).frontmatter.direction_approval);
      // The trailing newline is the file's, not the text's.
      strictEqual(doc.shown_digest, (await import(pathToFileURL(join(root, 'scripts/lib/continuation-records.mjs')).href)).sha256Hex('Direction: ship\n\n- T1'));
    });
  });
}
