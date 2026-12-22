// tests/persona-pipeline/test-lifecycle-critique.mjs
//
// ADR-0073 Decision 6 (amendment of 2026-12-20, S12) — the critique phase of
// a /<persona>:start lifecycle recorded in the review ledger, through the
// lifecycle critique reference's blocks (core/skills/_shared/references/
// lifecycle-critique.md) and its stage reader. Each branch and refusal runs
// once, in bash; the happy path in every shell is
// test-lifecycle-critique-e2e.mjs (large tier).

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, strictEqual } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { cls, row } from './_bounded-refine-fixture.mjs';
import { phaseBoundary } from './_phase-boundary-fixture.mjs';
import { LC_REF, MARKER, lifecycleCritique } from './_lifecycle-critique-fixture.mjs';
import { AUTOPILOT_RUN_ID, REPO_ROOT } from './_verb-runbook-fixture.mjs';

const PERSONAS = ['designer', 'engineer', 'founder'];
const ledgerOf = (L, wf) => JSON.parse(L.F.state('review-status', '--workflow-path', wf));
// The owner's decision to critique again, as an owner gate's clear records it.
const critiqueAgain = (L, wf) => L.F.state('append', '--workflow-path', wf, '--host', 'codex',
  '--next-step-kind', 'verb', '--next-step-verb', 'critique', '--next-step-confidence', 'HIGH', '--event', 'updated');
// One recorded critique closed on `findings`, through the blocks.
async function recorded(L, C, findings) {
  strictEqual(C.stage(), 'enter');
  C.good('enter');
  const scoped = C.scope();
  strictEqual(scoped.recorded, true, JSON.stringify(scoped));
  let r = await C.close(scoped, findings);
  strictEqual(r.status, 0, r.stderr);
  r = await C.finish(scoped);
  strictEqual(r.status, 0, r.stderr);
  strictEqual(C.stage(), 'closed');
  return scoped;
}

describe('the stage reader (small)', () => {
  it('tells an entry from a critique in progress, a re-entry and the positions it never enters', async () => {
    const { lifecycleCritiqueStage } = await import(pathToFileURL(join(REPO_ROOT, 'plugins/founder/scripts/lib/review-scope.mjs')).href);
    const fm = (extra = {}) => ({ workflow_type: 'start', verb: 'critique', current_phase: 'phase-3-critique', ...extra });
    const at = (frontmatter, body, extra = {}) => lifecycleCritiqueStage({ frontmatter, body, persona: 'founder', reentryPhase: 'phase-1-discover', ...extra }).stage;
    const marked = `## a\n\n${MARKER}\n\n`;
    const closedBody = `${marked}### Lifecycle critique closed\n\nnote\n`;
    deepStrictEqual([
      at(fm({ workflow_type: 'verb-chain' }), ''),
      at(fm(), '', { autopilot: true }),
      at(fm({ terminal_marker: true }), marked),
      at(fm({ awaiting_owner_gate: '{"kind":"peer-conflict"}' }), marked),
      at(fm({ verb: 'refine', current_phase: 'phase-4-refine' }), closedBody, { refineHold: true, refineOpen: true }),
      at(fm({ verb: 'refine', current_phase: 'phase-4-refine' }), closedBody, { refineOpen: true }),
    ], ['not-lifecycle', 'autopilot', 'ended', 'owner-gate', 'refine-hold', 'refine-open']);
    // A commit that stopped sends the change back to critique: the entry moves it.
    strictEqual(at(fm({ verb: 'compose', current_phase: 'phase-7-commit' }), closedBody), 'enter');
    // The commit phase keeps the verb last run: after a critique that led
    // straight to the commit, the verb is still critique, and it is no other
    // critique.
    strictEqual(at(fm({ current_phase: 'phase-7-commit' }), closedBody), 'enter');
    // Arriving from an earlier phase, then in progress with no generation yet.
    strictEqual(at(fm({ verb: 'compose', current_phase: 'phase-2-compose' }), ''), 'enter');
    strictEqual(at(fm(), marked), 'scope');
    // A generation of this critique (as many markers as it was opened at), open, then closed.
    const gen = (state, entries = 1) => ({ ledger_id: 'a'.repeat(16), generations: [{ id: 1, state, mode: 'full', critique_entries: entries }] });
    strictEqual(at(fm(), marked, { ledger: gen('open') }), 'review');
    strictEqual(at(fm(), marked, { ledger: gen('closed') }), 'reconcile');
    // An abandoned generation, or one an earlier critique opened: none of this one.
    strictEqual(at(fm(), marked, { ledger: gen('abandoned') }), 'scope');
    strictEqual(at(fm(), marked + MARKER, { ledger: gen('open') }), 'scope');
    strictEqual(lifecycleCritiqueStage({ frontmatter: fm(), body: marked, persona: 'founder', ledger: gen('abandoned') }).generation, null);
    // The note: closed, and a second entry there is a new critique only by the owner's decision.
    strictEqual(at(fm(), closedBody, { ledger: gen('closed') }), 'closed');
    strictEqual(at(fm({ next_step_kind: 'verb', next_step_verb: 'critique' }), closedBody), 'enter');
    // A founder's follow-up hold to critique as an earlier release left it: verb critique at phase-1-discover,
    // the hold's note after the close; a resume clears the next step, not the note.
    const held = `${closedBody}\n### Refine run rr-20261219T000000Z-abcdef finalized\n\n### Owner decision: leave the refine-cap hold (rc-20261219T000000Z-abcdef) to critique at 2026-12-19T00:00:00Z\n\nx\n`;
    strictEqual(at(fm({ current_phase: 'phase-1-discover' }), held), 'enter');
    strictEqual(at(fm({ current_phase: 'phase-1-discover' }), held, { reentryPhase: null }), 'other-critique', 'a critique at a phase no hold writes is not this one');
    // A critique at a phase that does not feed refine (engineer plan-verify) is never entered over.
    strictEqual(lifecycleCritiqueStage({ frontmatter: fm({ current_phase: 'phase-3-verify' }), body: '', persona: 'engineer', reentryPhase: 'phase-5-review' }).stage, 'other-critique');
    // An owner's gate resolved after the close: told, though a resume cleared its next step.
    const decided = lifecycleCritiqueStage({ frontmatter: fm(), body: `${closedBody}\n### Owner gate resolved: peer-conflict at 2026-12-19T00:00:00Z\n\nCritique it again.\n`, persona: 'founder' });
    deepStrictEqual([decided.stage, decided.decided_since], ['closed', true]);
    // A heading that only quotes the close's text is no close.
    strictEqual(at(fm(), `${marked}### Lifecycle critique closed, said the peer\n`), 'scope');
  });
});

describe('all six start surfaces (small)', () => {
  it('carry the entry, each pointing to its persona\'s lifecycle critique reference', () => {
    for (const p of PERSONAS) {
      const ref = readFileSync(join(REPO_ROOT, 'plugins', p, LC_REF), 'utf8');
      ok(ref.includes('<!-- pipeline:begin lifecycle-critique -->') && ref.includes('known-limits-reconcile'), p);
      for (const [file, path] of [['commands/start.md', '${CLAUDE_PLUGIN_ROOT}/core/skills/_shared/references/lifecycle-critique.md'], ['core/skills/start/SKILL.md', '../_shared/references/lifecycle-critique.md']]) {
        const text = readFileSync(join(REPO_ROOT, 'plugins', p, file), 'utf8');
        const region = text.slice(text.indexOf('<!-- pipeline:begin start-critique-phase -->'), text.indexOf('<!-- pipeline:end start-critique-phase -->'));
        ok(region.length > 0 && region.includes(`\`${path}\``), `${p} ${file}`);
        // The critique phase comes before the refine phase's entry.
        ok(text.indexOf('<!-- pipeline:begin start-critique-phase -->') < text.indexOf('<!-- pipeline:begin start-refine-phase -->'), `${p} ${file}: order`);
      }
    }
  });
});

describe('founder: the lifecycle critique and the ledger (medium)', () => {
  it('a draft outside the ledger stays recorded:false, full, noted once, with nothing to carry', async () => {
    const L = await lifecycleCritique('founder');
    await L.F.withRepo(async (dir) => {
      const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
      const C = L.driveCritique(dir);
      C.good('enter');
      const scoped = C.scope();
      deepStrictEqual([scoped.recorded, scoped.mode], [false, 'full'], JSON.stringify(scoped));
      // No ledger: the finish names none, and refuses one.
      let r = await C.finish(scoped, { LEDGER: 'abcdef0123456789', GENERATION: '1' });
      strictEqual(r.status, 1, r.stdout);
      match(r.stderr, /not this critique's closed generation/);
      r = await C.finish(scoped);
      strictEqual(r.status, 0, r.stderr);
      deepStrictEqual([C.stage(), L.markers(wf), L.R.count(wf, '### Lifecycle critique closed'), L.status(wf).ledger], ['closed', 1, 1, null]);
      // A rerun writes nothing again.
      r = await C.finish(scoped);
      strictEqual(r.status, 0, r.stderr);
      match(r.stderr, /closed already/);
      strictEqual(L.R.count(wf, '### Lifecycle critique closed'), 1);
    });
  });

  it('a refused close leaves the generation open and no carry; the finish waits for a close, and a second entry is refused', async () => {
    const L = await lifecycleCritique('founder');
    await L.F.withRepo(async (dir) => {
      L.draft(dir);
      const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
      const C = L.driveCritique(dir);
      C.good('enter');
      let r = C.run('enter');
      strictEqual(r.status, 1, r.stdout);
      match(r.stderr, /no entry at stage scope/);
      const scoped = C.scope();
      r = C.run('enter');
      strictEqual(r.status, 1, r.stdout);
      strictEqual(L.markers(wf), 1, 'one marker for one critique');
      r = await C.close(scoped, [{ id: 'G9-F9', verdict: 'resolved' }]);
      strictEqual(r.status, 1, r.stdout);
      // The generation stays open, and the refine phase reads no carry.
      deepStrictEqual([C.stage(), L.status(wf).ledger.last.state, ledgerOf(L, wf)], ['review', 'open', { ledger: false, reason: 'unclosed-critique' }]);
      r = await C.finish(scoped);
      strictEqual(r.status, 1, r.stdout);
      match(r.stderr, /not this critique's closed generation/);
      r = await C.finish(null);
      strictEqual(r.status, 1, r.stdout);
      match(r.stderr, /holds this critique's generation/);
      deepStrictEqual([L.R.count(wf, '### Lifecycle critique closed'), (await L.R.fm(wf)).ensemble_results ?? null], [0, null]);
      r = await C.close(scoped, [{ id: 'NEW', severity: 'MAJOR', location: 'plan.md:3', text: 'thin' }]);
      strictEqual(r.status, 0, r.stderr);
      strictEqual(C.stage(), 'reconcile');
    });
  });

  it('a close followed by a failed reconcile stops the lifecycle, and the rerun retries against the same ledger and generation', async () => {
    const L = await lifecycleCritique('founder');
    await L.F.withRepo(async (dir) => {
      L.draft(dir);
      const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
      const C = L.driveCritique(dir);
      C.good('enter');
      const scoped = C.scope();
      strictEqual((await C.close(scoped, [{ id: 'NEW', severity: 'MAJOR', location: 'plan.md:3', text: 'thin' }])).status, 0);
      const good = readFileSync(wf, 'utf8');
      // The known-limits record the reconcile reads, broken.
      writeFileSync(wf, good.replace(/^---\n/, "---\nknown_limits: 'broken'\n"));
      let r = await C.finish(scoped);
      strictEqual(r.status, 1, r.stdout);
      match(r.stderr, /the lifecycle stops here/);
      match(r.stderr, new RegExp(`ledger ${scoped.ledger}, generation ${scoped.generation}`));
      deepStrictEqual([C.stage(), L.R.count(wf, '### Lifecycle critique closed'), (await L.R.fm(wf)).review_attempts ?? null], ['reconcile', 0, null]);
      writeFileSync(wf, readFileSync(wf, 'utf8').replace("known_limits: 'broken'\n", ''));
      r = await C.finish(scoped);
      strictEqual(r.status, 0, r.stderr);
      deepStrictEqual([C.stage(), L.R.count(wf, '### Lifecycle critique closed'), L.markers(wf)], ['closed', 1, 1]);
      ok((await L.R.fm(wf)).review_attempts, 'the attempt is settled');
      // The close's carry reaches the refine phase.
      deepStrictEqual(ledgerOf(L, wf).carry.length, 1);
    });
  });

  it('a re-entry is scoped only where the ledger vouches for it: a rejected row\'s target is withdrawn, an abandoned generation and a missing refine record give full, and the gates keep their findings', async () => {
    const L = await lifecycleCritique('founder');
    await L.F.withRepo(async (dir) => {
      L.draft(dir);
      const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
      const C = L.driveCritique(dir);
      const D = C.D;
      await recorded(L, C, [
        { id: 'NEW', severity: 'MAJOR', location: 'plan.md:3', text: 'the context is thin' },
        { id: 'NEW', severity: 'MAJOR', location: 'plan.md:5', text: 'the decision is vague' },
      ]);
      const [f1, f2] = ledgerOf(L, wf).findings.map((f) => f.id);
      D.good('enter', { PHASE: 'phase-4-refine' });
      await new Promise((done) => { setTimeout(done, 1100); });
      const id = D.start();
      strictEqual(C.stage(), 'refine-open', 'an open refine run is never entered over');
      strictEqual(C.run('enter').status, 1);
      // Pass 1: both targets recorded, the second row rejected and rolled back.
      const p1 = D.open(id);
      D.good('batchBegin', { PASS_ID: p1, BASELINE: 'git' });
      const bd = await D.texts({});
      writeFileSync(join(dir, 'plan.md'), '# Plan\n\nContext paragraph, fuller.\n\nDecision paragraph.\n');
      writeFileSync(join(bd, 'row.json'), JSON.stringify({ id: f1 }));
      D.good('batchRow', { TEXT_DIR: bd, PASS_ID: p1 });
      writeFileSync(join(dir, 'plan.md'), '# Plan\n\nContext paragraph, fuller.\n\nDecision paragraph, decided.\n');
      writeFileSync(join(bd, 'row.json'), JSON.stringify({ id: f2, depends_on: [] }));
      D.good('batchRow', { TEXT_DIR: bd, PASS_ID: p1 });
      D.good('targets', { TEXT_DIR: await D.texts({ 'targets.txt': `${f1}\n${f2}` }) });
      writeFileSync(join(bd, 'table.txt'), `| ${f1} | MAJOR | fix |\n| ${f2} | MAJOR | fix |\n`);
      D.good('batchPresent', { TEXT_DIR: bd, PASS_ID: p1 });
      writeFileSync(join(bd, 'reject.txt'), `${f2}\n`);
      D.good('batchDecide', { TEXT_DIR: bd, PASS_ID: p1, DECISION: 'reject', CONTINUED: '' });
      D.good('batchRollback', { TEXT_DIR: bd, PASS_ID: p1, RESTORED: 'false' });
      const byId = Object.fromEntries(ledgerOf(L, wf).findings.map((f) => [f.id, f.targeted_by]));
      deepStrictEqual([byId[f1].length, byId[f2]], [1, []], 'the rejected row\'s target is withdrawn');
      // The rollback changed the tree after the record: the kept target is
      // recorded again over the tree the next critique reads.
      D.good('targets', { TEXT_DIR: await D.texts({ 'targets.txt': f1 }) });
      const open = cls([row(f2, 'blocker', { path: 'plan.md' })], { deliverable: 'document' });
      let d = await D.passDir(open);
      strictEqual(D.settle(p1, d).status, 0);
      strictEqual(D.judge(id, p1, d).status, 0);
      const recritique = { open: { RECRITIQUE_ONLY: 'true' }, settle: { CONVERGED: 'false' } };
      await D.pass(id, open, recritique);
      const gate = L.R.capOf(wf).gate.id;
      let r = D.run('clear', { TEXT_DIR: await D.texts({ 'resolution.txt': 'Hold it.', 'follow-up.txt': 'Ask the owner.' }), REFINE_RUN_ID: id, GATE_ID: gate, EXIT: 'c', ROUTE: 'follow-up' });
      strictEqual(r.status, 0, r.stderr);
      strictEqual((r = await D.lifecycleFinalize(id)).status, 0, r.stderr);
      // The hold not yet taken: no critique is entered before the owner routes it.
      strictEqual(C.stage(), 'refine-hold');
      r = C.run('enter');
      strictEqual(r.status, 1, r.stdout);
      strictEqual(L.markers(wf), 1);
      D.good('hold', { TEXT_DIR: await D.texts({ 'note.txt': 'Critique it again.' }), REFINE_RUN_ID: id, GATE_ID: gate, HOLD_TO: 'critique' });
      // The hold's own representation: a founder's critique at its critique phase.
      deepStrictEqual([(await L.R.fm(wf)).verb, (await L.R.fm(wf)).current_phase, C.stage()], ['critique', 'phase-3-critique', 'enter']);
      // A resume clears the next step, never the note the stage reads.
      L.F.state('append', '--workflow-path', wf, '--host', 'codex', '--clear-next-step', 'true', '--event', 'resumed');
      strictEqual(C.stage(), 'enter');
      C.good('enter');
      deepStrictEqual([(await L.R.fm(wf)).current_phase, L.markers(wf)], ['phase-3-critique', 2]);
      const scoped = C.scope();
      deepStrictEqual([scoped.mode, scoped.targets], ['scoped', [f1]], JSON.stringify(scoped));
      // Scoping again within the same critique abandons that generation: full.
      const again = C.scope();
      deepStrictEqual([again.mode, again.generation, L.markers(wf)], ['full', scoped.generation + 1, 2], JSON.stringify(again));
      // Round 2: a rare-path MAJOR defers; a CRITICAL, a veto's and a contested one never do.
      r = await C.close(again, [
        { id: f1, verdict: 'resolved' },
        { id: 'NEW', severity: 'MAJOR', location: 'plan.md:5', text: 'a hand-made file', defer: 'only a hand-made file reaches it' },
        { id: 'NEW', severity: 'CRITICAL', location: 'plan.md:5', text: 'critical', defer: 'x' },
        { id: 'NEW', severity: 'MAJOR', location: 'plan.md:5', text: 'veto', veto: true, defer: 'x' },
        { id: 'NEW', severity: 'MAJOR', location: 'plan.md:5', text: 'contested', conflict: true, defer: 'x' },
      ]);
      strictEqual(r.status, 0, r.stderr);
      const closed = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
      deepStrictEqual([closed.deferred_now.length, closed.deferral_refused.length], [1, 3], r.stdout);
      strictEqual((r = await C.finish(again)).status, 0, r.stderr);
      // The owner asks for a critique again, with no refine since: full.
      critiqueAgain(L, wf);
      strictEqual(C.stage(), 'enter');
      C.good('enter');
      const third = C.scope();
      deepStrictEqual([third.mode, third.reason], ['full', 'no-refine-recorded-since-the-last-critique'], JSON.stringify(third));
    });
  });

  it('a ledger replaced between scope and close is refused, and no finding id of the old ledger is judged in the new one', async () => {
    const L = await lifecycleCritique('founder');
    await L.F.withRepo(async (dir) => {
      L.draft(dir);
      const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
      const C = L.driveCritique(dir);
      await recorded(L, C, [{ id: 'NEW', severity: 'MAJOR', location: 'plan.md:3', text: 'thin' }]);
      const [old] = ledgerOf(L, wf).findings.map((f) => f.id);
      critiqueAgain(L, wf);
      C.good('enter');
      const first = C.scope();
      // Critiques no ledger recorded (an older release's markers) make the
      // next scope move the ledger aside.
      for (let n = 0; n < 2; n++) L.F.state('append', '--workflow-path', wf, '--host', 'codex', '--verb', 'critique', '--event', 'updated');
      strictEqual(C.stage(), 'scope');
      const second = C.scope();
      ok(second.ledger !== first.ledger && second.ledger_moved_aside, JSON.stringify(second));
      let r = await C.close(first, []);
      strictEqual(r.status, 1, r.stdout);
      r = await C.close(second, [{ id: old, verdict: 'resolved' }]);
      strictEqual(r.status, 1, r.stdout);
      deepStrictEqual([C.stage(), L.status(wf).ledger.id, L.status(wf).ledger.last.state], ['review', second.ledger, 'open']);
    });
  });

  it('an older lifecycle with no ledger enters a recorded, full critique', async () => {
    const L = await lifecycleCritique('founder');
    await L.F.withRepo(async (dir) => {
      L.draft(dir);
      const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
      const C = L.driveCritique(dir);
      // An older release's critique and refine phase: a marker, no ledger, no note.
      L.F.state('append', '--workflow-path', wf, '--host', 'codex', '--verb', 'critique', '--current-phase', 'phase-3-critique', '--event', 'updated');
      L.F.state('append', '--workflow-path', wf, '--host', 'codex', '--verb', 'refine', '--current-phase', 'phase-4-refine', '--event', 'updated');
      strictEqual(C.stage(), 'enter');
      C.good('enter');
      const scoped = C.scope();
      deepStrictEqual([scoped.recorded, scoped.mode, L.markers(wf)], [true, 'full', 2], JSON.stringify(scoped));
      strictEqual((await C.close(scoped, [])).status, 0);
    });
  });
});

describe('founder: the finish holds to the record (medium)', () => {
  it('a verdict other than the recorded one is refused, a conflict\'s note names its gate, and an earlier run left pending holds the note', async () => {
    const L = await lifecycleCritique('founder');
    const companions = await L.F.stubCompanions();
    try {
      await L.F.withRepo(async (dir) => {
        L.draft(dir);
        const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
        const C = L.driveCritique(dir);
        C.good('enter');
        C.scope();
        // The first review's run, then the review begun again with a run of its own.
        const first = await L.F.dispatched(L.F.launch(dir, wf, 'critique', 'review', 'review-lc-a', companions));
        const scoped = C.scope();
        const second = await L.F.dispatched(L.F.launch(dir, wf, 'critique', 'review', 'review-lc-b', companions));
        strictEqual((await C.close(scoped, [])).status, 0);
        const run = (dirOf, verdict) => ({ DISPATCH_DIR: dirOf, DISPATCH_TEXT_DIR: dirOf, VERDICT: verdict, NO_RUN_REASON: '' });
        // One text directory for this finish and its reruns, as the agent keeps it.
        const T = await C.D.texts({ 'summary.txt': 'The synthesis.', 'note.md': 'CONFLICT: the peers disagree.' });
        const finishIn = (extra) => C.run('finish', { TEXT_DIR: T, ...C.noRun, LEDGER: scoped.ledger, GENERATION: String(scoped.generation), ...extra });
        // A finish that names no run while runs are pending: its settle
        // refuses and keeps nothing, so the rerun from the same directory can
        // name the run.
        let r = finishIn({});
        strictEqual(r.status === 0, false, r.stdout);
        strictEqual(existsSync(join(T, 'finish-run.json')), false, 'a settle that refused keeps no run');
        r = finishIn(run(second, 'conflict'));
        strictEqual(r.status, 1, r.stdout);
        match(r.stderr, /still pending \(review-lc-a\)/);
        strictEqual(L.R.count(wf, '### Lifecycle critique closed'), 0);
        // The settled run keeps its verdict: another one is refused.
        r = finishIn(run(second, 'agreed'));
        strictEqual(r.status, 1, r.stdout);
        match(r.stderr, /records verdict conflict for run review-lc-b/);
        // A rerun from the same directory settles the same run, never another
        // one or none: the recorded conflict is not passed over.
        r = finishIn(run(first, 'agreed'));
        strictEqual(r.status, 1, r.stdout);
        match(r.stderr, /keeps run review-lc-b/);
        r = finishIn({});
        strictEqual(r.status, 1, r.stdout);
        match(r.stderr, /keeps run review-lc-b/);
        strictEqual(L.R.count(wf, '### Lifecycle critique closed'), 0);
        r = spawnSync('node', [L.F.PEER_RUNNER, 'settle', '--repo-root', dir, '--workflow-path', wf, '--host', 'codex', '--phase', 'critique', '--run-id', 'review-lc-a', '--verdict', 'degraded', '--summary', 'Begun again before its synthesis.'], { encoding: 'utf8' });
        strictEqual(r.status, 0, r.stderr);
        r = finishIn(run(second, 'conflict'));
        strictEqual(r.status, 0, r.stderr);
        deepStrictEqual([C.stage(), L.R.count(wf, '### Lifecycle critique closed')], ['closed', 1]);
        match((await L.R.fm(wf)).next_action, /peer-conflict gate comes before the refine phase/);
      });
    } finally { await rm(companions, { recursive: true, force: true }); }
  });

  it('a run the runner judged failed is finished under its recorded verdict', async () => {
    const L = await lifecycleCritique('founder');
    const companions = await L.F.stubCompanions({ missing: true });
    try {
      await L.F.withRepo(async (dir) => {
        L.draft(dir);
        const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
        const C = L.driveCritique(dir);
        C.good('enter');
        const scoped = C.scope();
        const failed = await L.F.dispatched(L.F.launch(dir, wf, 'critique', 'review', 'review-lc-f', companions));
        strictEqual((await C.close(scoped, [])).status, 0);
        const T = await C.D.texts({ 'summary.txt': 'The synthesis.', 'note.md': 'DEGRADED: the peer did not answer.' });
        const finishIn = (verdict) => C.run('finish', { TEXT_DIR: T, DISPATCH_DIR: failed, DISPATCH_TEXT_DIR: failed, VERDICT: verdict, NO_RUN_REASON: '', LEDGER: scoped.ledger, GENERATION: String(scoped.generation) });
        // A conflict the record does not hold is refused with a verdict the
        // block takes, never the recorded failed, which it does not.
        let r = finishIn('conflict');
        strictEqual(r.status, 1, r.stdout);
        match(r.stderr, /records verdict failed for run review-lc-f: set VERDICT to the recorded one \(degraded for a run recorded failed/);
        r = finishIn('degraded');
        strictEqual(r.status, 0, r.stderr);
        deepStrictEqual((await L.R.fm(wf)).ensemble_results.map((e) => [e.run_id, e.verdict]), [['review-lc-f', 'failed']]);
        strictEqual(C.stage(), 'closed');
      });
    } finally { await rm(companions, { recursive: true, force: true }); }
  });

  it('with no ledger named, a ledger the critique did not record holds the note', async () => {
    const L = await lifecycleCritique('founder');
    await L.F.withRepo(async (dir) => {
      L.draft(dir);
      const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
      const C = L.driveCritique(dir);
      C.good('enter');
      C.scope();
      writeFileSync(join(dirname(dirname(wf)), 'reviews', `${basename(wf, '.md')}.json`), '{ not json');
      strictEqual(C.stage(), 'scope');
      const r = await C.finish(null);
      strictEqual(r.status, 1, r.stdout);
      match(r.stderr, /did not record/);
      strictEqual(L.R.count(wf, '### Lifecycle critique closed'), 0);
    });
  });
});

describe('designer: the ledger converged, the convergence still the designer\'s (medium)', () => {
  it('a critique that closes with nothing open leaves the accessibility gate to decide the refine', async () => {
    const L = await lifecycleCritique('designer');
    await L.F.withRepo(async (dir) => {
      L.draft(dir, 'flow.md', '# Flow\n\nStep one.\n');
      const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
      const C = L.driveCritique(dir);
      C.good('enter');
      const scoped = C.scope();
      const r = await C.close(scoped, []);
      strictEqual(r.status, 0, r.stderr);
      match(r.stdout, /"converged": true/);
      strictEqual((await C.finish(scoped)).status, 0);
      const D = C.D;
      D.good('enter', { PHASE: 'phase-4-refine' });
      await new Promise((done) => { setTimeout(done, 1100); });
      const id = D.start();
      const { judged } = await D.pass(id, cls([], { deliverable: 'document', accessibility_gate: 'FAIL' }), { open: { RECRITIQUE_ONLY: 'true' }, settle: { CONVERGED: 'true' } });
      ok(judged.outcome !== 'complete', JSON.stringify(judged));
      strictEqual(L.markers(wf), 1);
    });
  });
});

describe('engineer: Phase 5 and autopilot (medium)', () => {
  it('the shared entry block enters the critique phase once; under autopilot nothing here applies', async () => {
    const L = await lifecycleCritique('engineer');
    await L.F.withRepo(async (dir) => {
      const phase5 = () => phaseBoundary(L.F).enter('bash', dir, 'phase-5-review');
      const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
      let r = phase5();
      strictEqual(r.status, 0, r.stderr);
      deepStrictEqual([(await L.R.fm(wf)).profile, L.status(wf).stage, L.markers(wf)], ['parallel-review', 'scope', 1]);
      // Run again in progress: nothing written.
      r = phase5();
      strictEqual(r.status, 0, r.stderr);
      strictEqual(L.markers(wf), 1, 'a critique in progress takes no second entry');
      match(r.stderr, /in progress \(stage scope\)/);
      // A pending owner gate: the entry stops, and writes nothing.
      L.F.state('awaiting-owner-set', '--workflow-path', wf, '--host', 'claude', '--gate', 'pr-handling', '--anchor', 'pr-handling');
      r = phase5();
      strictEqual(r.status, 1, r.stdout);
      match(r.stderr, /no entry at stage owner-gate/);
      strictEqual(L.markers(wf), 1);
      L.F.state('awaiting-owner-clear', '--workflow-path', wf, '--host', 'claude', '--gate', 'pr-handling');
      // The scope is the default profile's, whatever the reviewers' profile.
      const C = L.driveCritique(dir);
      const scoped = C.scope();
      ok(scoped.mode !== 'partial', JSON.stringify(scoped));
      // Under an autopilot run the stage says so, and the entry refuses.
      strictEqual(JSON.parse(L.F.state('lifecycle-critique-status', '--workflow-path', wf, '--host', 'claude')).stage, 'scope');
      const env = { ...process.env, AGENTIC_AUTOPILOT: AUTOPILOT_RUN_ID };
      const under = JSON.parse(execFileSync('node', [L.F.STATE, 'lifecycle-critique-status', '--workflow-path', wf, '--host', 'claude'], { encoding: 'utf8', env }));
      strictEqual(under.stage, 'autopilot');
      r = C.run('enter', { HOST: 'claude' }, { AGENTIC_AUTOPILOT: AUTOPILOT_RUN_ID });
      strictEqual(r.status, 1, r.stdout);
      // A workflow that is no lifecycle has no phase to enter.
      L.F.archive(dir, wf);
      const single = L.F.createWorkflow(dir, 'compose');
      strictEqual(phase5().status, 1);
      strictEqual(L.markers(single), 0);
    });
  });
});

// ADR-0074 Decision 4, item 1 (W1b) — a lifecycle's critique counts toward the
// interactive cap as a standalone one does, and its finish judges it.
describe('the interactive critique cap in a lifecycle\'s critique phase (medium)', () => {
  for (const persona of ['engineer', 'founder']) {
    it(`${persona}: at the cap an open MAJOR stops the finish before its note, a deferred one goes on, and a CRITICAL sets the gate its next step keeps`, async (t) => {
      const L = await lifecycleCritique(persona);
      const K = await import(pathToFileURL(L.F.P.path('scripts/lib/continuation-records.mjs')).href);
      const KEY = 'critique_rounds_interactive';
      const home = tmpDir(t, `${persona}-lifecycle-cap-home-`);
      mkdirSync(join(home, '.agentic-plugins'));
      writeFileSync(join(home, '.agentic-plugins', 'config.toml'), 'interactive_continue = "local"\n');
      const env = { HOME: home, AGENTIC_RUNTIME_ROOT: join(REPO_ROOT, 'plugins', 'runtime') };
      const phase = persona === 'engineer' ? 'phase-5-review' : 'phase-3-critique';
      // Two rounds of three counted before this one.
      const atCap = (dir) => {
        const wf = L.F.createWorkflow(dir, 'compose', { type: 'start' });
        const doc = { v: K.CONTINUATION_VERSION, since: '2026-12-20T00:00:00Z', limit: 3, counted: [0, 1].map((i) => ({ attempt: `review-20261220T00000${i}Z-00000${i}`, at: '2026-12-20T00:00:00Z' })) };
        const text = readFileSync(wf, 'utf8');
        const end = text.indexOf('\n---\n', 4);
        writeFileSync(wf, `${text.slice(0, end)}\n${KEY}: ${JSON.stringify(K.encodeDocument(KEY, doc))}${text.slice(end)}`);
        strictEqual(phaseBoundary(L.F).enter('bash', dir, phase, { env }).status, 0);
        return wf;
      };
      const finish = async (dir, companions, wf, findings) => {
        const runId = `review-20261221T00000${findings.length}Z-abcdef`;
        const launched = L.F.launch(dir, wf, 'critique', 'review', runId, companions);
        strictEqual(launched.status, 0, launched.stderr);
        const C = L.driveCritique(dir);
        const run = await L.F.dispatched(launched);
        const d = await C.D.texts({ 'summary.txt': 'The synthesis.', 'note.md': 'AGREED: read.', 'critique-findings.json': { findings } });
        const values = { TEXT_DIR: d, DISPATCH_DIR: run, DISPATCH_TEXT_DIR: run, VERDICT: 'concerns', NO_RUN_REASON: '', LEDGER: '', GENERATION: '' };
        return { d, run: (more = {}) => C.run('finish', values, { ...env, ...more }) };
      };
      const companions = await L.F.stubCompanions();
      try {
        await L.F.withRepo(async (dir) => {
          const wf = atCap(dir);
          const f = await finish(dir, companions, wf, [{ id: 'C1-F1', severity: 'MAJOR', state: 'open' }]);
          let r = f.run();
          strictEqual(r.status, 1, r.stdout);
          match(r.stderr, /interactive critique cap refused this round/);
          strictEqual(L.R.count(wf, '### Lifecycle critique closed'), 0, 'no note');
          strictEqual(K.decodeDocument(KEY, (await L.R.fm(wf))[KEY]).doc.counted.length, 3, 'the settle counted the round once');
          writeFileSync(join(f.d, 'critique-findings.json'), JSON.stringify({ findings: [{ id: 'C1-F1', severity: 'MAJOR', state: 'deferred', limit: 'a hand-made file only' }] }));
          r = f.run();
          strictEqual(r.status, 0, r.stderr);
          const fm = await L.R.fm(wf);
          deepStrictEqual([L.R.count(wf, '### Lifecycle critique closed'), fm.awaiting_owner_gate, K.decodeDocument(KEY, fm[KEY]).doc.counted.length], [1, undefined, 3]);
          match(readFileSync(wf, 'utf8'), /### Critique cap: known limits recorded/);
        });
        await L.F.withRepo(async (dir) => {
          const wf = atCap(dir);
          const r = (await finish(dir, companions, wf, [{ id: 'C1-F1', severity: 'CRITICAL', state: 'open' }])).run();
          strictEqual(r.status, 0, r.stderr);
          match(r.stderr, /owner gate critique-cap is set/);
          const fm = await L.R.fm(wf);
          deepStrictEqual([L.R.count(wf, '### Lifecycle critique closed'), fm.awaiting_owner_gate, fm.next_step_kind, fm.terminal_marker === true], [1, 'critique-cap', 'owner-decision', false]);
        });
        // Interrupted between the cap's judgment and its note, then answered:
        // the finish run again keeps the step and the action the owner chose
        // (F30), whatever the level or a granted limit is by then (F36, F38).
        const off = tmpDir(t, `${persona}-lifecycle-off-home-`);
        mkdirSync(join(off, '.agentic-plugins'));
        writeFileSync(join(off, '.agentic-plugins', 'config.toml'), 'interactive_continue = "off"\n');
        for (const [end, answer, later] of [
          ['commit', ['--resolution', 'accept C1-F1'], {}],
          ['done', ['--resolution', 'accept C1-F1'], { HOME: off }],
          ['commit', ['--resolution', 'accept C1-F1'], { AGENTIC_AUTOPILOT: AUTOPILOT_RUN_ID }],
          ['verb', ['--next-step-verb', 'refine', '--grant-critique-rounds', '1'], {}],
        ]) {
          await L.F.withRepo(async (dir) => {
            const wf = atCap(dir);
            const f = await finish(dir, companions, wf, [{ id: 'C1-F1', severity: 'CRITICAL', state: 'open' }]);
            // The session ends at the note's write, after the cap's judgment.
            const shim = tmpDir(t, `${persona}-interrupted-`);
            writeFileSync(join(shim, 'node'), `#!/bin/sh\nfor a in "$@"; do [ "$a" = 'Lifecycle critique closed' ] && exit 9; done\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
            let r = f.run({ PATH: `${shim}:${process.env.PATH}` });
            strictEqual(r.status, 9, r.stderr);
            deepStrictEqual([L.R.count(wf, '### Lifecycle critique closed'), (await L.R.fm(wf)).awaiting_owner_gate], [0, 'critique-cap']);
            L.F.state('awaiting-owner-clear', '--workflow-path', wf, '--host', 'claude', '--gate', 'critique-cap', '--next-step-kind', end, '--next-step-confidence', 'HIGH', '--next-action', 'Owner: what was answered', ...answer);
            r = f.run(later);
            strictEqual(r.status, 0, r.stderr);
            match(r.stderr, /answered this round's gate already/);
            const fm = await L.R.fm(wf);
            deepStrictEqual([L.R.count(wf, '### Lifecycle critique closed'), fm.awaiting_owner_gate, fm.next_step_kind, fm.next_action], [1, undefined, end, 'Owner: what was answered'], `${end} ${Object.keys(later)}`);
          });
        }
      } finally { await rm(companions, { recursive: true, force: true }); }
    });
  }
});
