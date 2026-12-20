// Mixed versions (ADR-0063 D6, ADR-0074 Decision 7, item 2; W1b0): what the
// release before this one does with `phase_done`, which it does not know,
// and what each release then reads of the other's records, recorded rather
// than assumed. The writer (W1b) waits for this release on every host
// because of these facts:
//
//   - the previous reader carries a phase_done scalar through its own writes
//     byte for byte (its forward-compat carrier), at the absolute tail, so it
//     never corrupts one, and this release reads it back;
//   - the previous reader hashes the key it does not know into its
//     publication digest, so a next step's detail either release publishes
//     beside a phase_done reads stale in the other;
//   - the two releases compute another content digest for one file (the
//     holds' comparison fails closed across an upgrade or a downgrade).
//
// The older code is read from the release tag with `git archive`; a missing
// tag fails the test (CI checks out with full history and tags), never
// skips. Medium: git and temporary directories.

import { describe, it } from 'node:test';
import { deepStrictEqual, notStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { fileTmpDirs, tmpDir } from '../_tmp.mjs';
import { REPO_ROOT, personaInfo } from './_personas.mjs';

// The engineer release before W1b0, which reads every continuation record
// but phase_done.
const PREVIOUS = 'plugin-engineer-v0.48.0';

const shared = fileTmpDirs();
const oldRoot = shared('engineer-previous-');
{
  const tag = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', '--verify', '-q', `refs/tags/${PREVIOUS}^{commit}`], { encoding: 'utf8' });
  if (tag.status !== 0) throw new Error(`${PREVIOUS} is not in this clone: fetch the tags (CI checks out with fetch-depth 0); this test fails rather than skip`);
  // Through a file, never tar's stdin (bsdtar and git archive's padding).
  const archive = join(oldRoot, '.release.tar');
  execFileSync('git', ['-C', REPO_ROOT, 'archive', '--format=tar', '-o', archive, tag.stdout.trim(), 'plugins/engineer']);
  execFileSync('tar', ['-xf', archive, '-C', oldRoot]);
}
const OLD = await import(pathToFileURL(join(oldRoot, 'plugins/engineer/scripts/state.mjs')).href);
const OLD_C = await import(pathToFileURL(join(oldRoot, 'plugins/engineer/scripts/lib/continuation-records.mjs')).href);
const NEW = await import(pathToFileURL(personaInfo('engineer').path('scripts/state.mjs')).href);

const BASELINE = {
  branch: 'test',
  head: '0000000000000000000000000000000000000000',
  status_digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
};
const T0 = '2026-12-20T10:00:00Z';
const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_')));
const lines = async (w) => (await readFile(w, 'utf8')).split('\n---\n')[0].split('\n');
const phaseLine = async (w) => (await lines(w)).find((l) => l.startsWith('phase_done:'));

async function workflow(t) {
  const repoRoot = tmpDir(t, 'engineer-phase-done-mixed-');
  await NEW.createWorkflow({ repoRoot, verb: 'compose', host: 'claude', persona: 'engineer', gitBaseline: BASELINE, originalRequest: 'mixed', env: noEnv(), workflowType: 'start' });
  const [w] = await NEW.listWorkflowFiles(repoRoot);
  await NEW.appendPhase({ workflowPath: w, host: 'claude', event: 'updated', verb: 'compose', currentPhase: 'phase-3-plan', env: noEnv() });
  return w;
}
// phase_done as a writer of this release's shape would publish it, beside
// the keys an older carrier moves it past.
async function publish(w, extra = {}) {
  if (Object.keys(extra).length > 0) {
    const r = NEW.parseWorkflowFile(await readFile(w, 'utf8'));
    await writeFile(w, NEW.assembleWorkflowFile({ ...r.frontmatter, ...extra }, r.body));
  }
  const { frontmatter, body } = NEW.parseWorkflowFile(await readFile(w, 'utf8'));
  const doc = {
    v: 1, phase: 'phase-3-plan', verb: 'compose', entry_revision: frontmatter.revision, revision: frontmatter.revision,
    result: { attempt: 'plan-verify-20261220T100000Z-abcdef', outcome: 'passed' },
    digest: NEW.publicationDigest(frontmatter, body), recorded_at: T0,
  };
  await writeFile(w, NEW.assembleWorkflowFile({ ...frontmatter, phase_done: JSON.stringify(doc) }, body));
}
const project = async (S, w) => {
  const { frontmatter, body } = S.parseWorkflowFile(await readFile(w, 'utf8'));
  return S.continuationProjection(frontmatter, body);
};

describe(`engineer mixed versions: ${PREVIOUS} and phase_done (W1b0)`, () => {
  it('the previous release really is the one before: it reads every continuation record but phase_done', () => {
    deepStrictEqual([...OLD_C.PERSONA_CONTINUATION_KEYS], ['next_step_session', 'next_step_detail', 'revision', 'continue_claim',
      'critique_rounds_interactive', 'verify_allowances', 'direction_approval', 'compose_within_direction']);
  });

  it('its writes carry phase_done byte for byte, at the absolute tail past the keys added after the continuation records; this release reads it back', async (t) => {
    const w = await workflow(t);
    await publish(w, { refine_cap: JSON.stringify({ v: 9 }), known_limits: JSON.stringify({ v: 9 }) });
    const kept = await phaseLine(w);
    const keys = (await lines(w)).map((l) => l.slice(0, l.indexOf(':')));
    ok(keys.indexOf('phase_done') < keys.indexOf('refine_cap'), 'this release writes it among the continuation records');
    strictEqual((await project(NEW, w)).phase_done.state, 'current');
    await OLD.appendPhase({ workflowPath: w, host: 'claude', event: 'updated', env: noEnv() });
    strictEqual(await phaseLine(w), kept);
    strictEqual((await lines(w)).filter((l) => l.includes(':')).at(-1), kept, 'the older carrier re-emits it last of all');
    const back = await project(NEW, w);
    deepStrictEqual([back.phase_done.state, back.phase_done.doc.phase], ['stale', 'phase-3-plan'], 'read back, and stale: a write followed it');
  });

  it('a snapshot by the previous release leaves it current', async (t) => {
    const w = await workflow(t);
    await publish(w);
    const before = NEW.parseWorkflowFile(await readFile(w, 'utf8')).frontmatter.last_snapshot;
    await OLD.snapshot({ workflowPath: w, host: 'claude', trigger: 'stop', statusDigest: BASELINE.status_digest, env: noEnv() });
    notStrictEqual(NEW.parseWorkflowFile(await readFile(w, 'utf8')).frontmatter.last_snapshot, before, 'the snapshot wrote');
    strictEqual((await project(NEW, w)).phase_done.state, 'current');
  });

  // finishVerb is the writer of a detail; a lifecycle phase calls none, so
  // this is the compatibility of the detail, on a start workflow all the same.
  it('a next step\'s detail either release publishes beside phase_done reads stale in the other', async (t) => {
    const owner = { kind: 'owner-decision', confidence: 'HIGH' };
    const gate = { gate: 'scope-routing', anchor: 'routing-recommendation' };
    // This release publishes; the previous one hashes the unknown key in.
    const a = await workflow(t);
    await publish(a);
    await NEW.finishVerb({ workflowPath: a, host: 'claude', nextAction: 'Owner: route', nextStep: owner, ownerGate: gate, env: {} });
    strictEqual((await project(NEW, a)).next_step_detail.state, 'fresh');
    strictEqual((await project(OLD, a)).next_step_detail.state, 'stale');
    // The previous release publishes with phase_done in its carrier.
    const b = await workflow(t);
    await publish(b);
    await OLD.finishVerb({ workflowPath: b, host: 'claude', nextAction: 'Owner: route', nextStep: owner, ownerGate: gate, env: {} });
    strictEqual((await project(OLD, b)).next_step_detail.state, 'fresh');
    strictEqual((await project(NEW, b)).next_step_detail.state, 'stale');
  });

  it('the two releases compute another content digest for one file holding phase_done', async (t) => {
    const w = await workflow(t);
    const same = [(await NEW.contentDigest(w)).digest, (await OLD.contentDigest(w)).digest];
    strictEqual(same[0], same[1], 'without it they agree');
    await publish(w);
    notStrictEqual((await NEW.contentDigest(w)).digest, (await OLD.contentDigest(w)).digest);
  });
});
