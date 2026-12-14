// tests/orchestrator/test-land-prepare-plan.mjs
//
// ADR-0062, amendment of 2026-11-11 — the pure decisions of the landing
// preparation helper (plugins/orchestrator/scripts/lib/land-prepare-plan.mjs).
// The git and GitHub side is held by test-land-prepare.mjs.

import { describe, it } from 'node:test';
import { deepStrictEqual, strictEqual, ok, match } from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { tmpDir } from '../_tmp.mjs';

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), '../../..');
const plan = await import(resolve(REPO_ROOT, 'plugins/orchestrator/scripts/lib/land-prepare-plan.mjs'));
// The CLI's URL rules; its entry guard keeps the import side-effect free.
const cli = await import(resolve(REPO_ROOT, 'plugins/orchestrator/scripts/land-prepare.mjs'));

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const msg = (subject, body, wf = 'compose-20261110T230321Z-8524d5') => `${subject}\n\n${body}\n\nWorkflow-ID: ${wf}\n`;
const CHILD = 'compose-20261110T230321Z-8524d5';
const KEYS = ['plugins/orchestrator', 'plugins/engineer', 'companions'];

describe('title and body rules', () => {
  it('takes a one-line title and refuses blank, multi-line and overlong ones', () => {
    strictEqual(plan.titleProblem('feat(x): add y\n'), null);
    match(plan.titleProblem('  \n'), /blank/);
    match(plan.titleProblem('a\nb'), /more than one line/);
    match(plan.titleProblem('x'.repeat(257)), /longer/);
  });

  it('refuses a body line release-please would route, and keeps prose about one', () => {
    strictEqual(plan.bodyProblem('Adds the helper.\n\nIt notes a breaking change in prose.'), null);
    match(plan.bodyProblem('Intro\n\nBREAKING CHANGE: gone'), /line 3 is a breaking-change footer/);
    // release-please reads Release-As as a version override.
    match(plan.bodyProblem('Intro\n\nRelease-As: 2.0.0'), /line 3 is a Release-As footer/);
    match(plan.bodyProblem('Intro\n  release as: 1.0.0'), /line 2 is a Release-As footer/);
    strictEqual(plan.bodyProblem('The release as a whole is unchanged.'), null);
    match(plan.bodyProblem('Intro\n  fix(x): y'), /line 2 reads as a conventional headline/);
    match(plan.bodyProblem('deps!: bump'), /headline/);
    strictEqual(plan.bodyProblem('- feat(x): y as a list item'), null);
    strictEqual(plan.bodyProblem('Note: a prose label'), null);
  });

  it("takes the squash text from the pull request as it reads, held to the same rules", () => {
    deepStrictEqual(plan.squashText({ title: ' W8: land \r\n', body: 'The body.\r\nSecond line.\r\n' }), { title: 'W8: land', body: 'The body.\nSecond line.' });
    match(plan.squashText({ title: 'x', body: 'Intro\n\nBREAKING CHANGE: gone' }).problem, /^body: line 3 is a breaking-change footer/);
    match(plan.squashText({ title: '', body: 'b' }).problem, /^title: the title is blank/);
    match(plan.squashText({ title: 'x', body: '' }).problem, /^body: the body is blank/);
    match(plan.squashText({ title: 'x' }).problem, /body could not be read/);
    match(plan.squashText(null).problem, /title could not be read/);
  });
});

describe('messages', () => {
  it('reads the last Workflow-ID trailer', () => {
    strictEqual(plan.workflowOfMessage(msg('s', 'b')), CHILD);
    strictEqual(plan.workflowOfMessage('s\n\nb\n'), null);
  });

  it('splits the subject from the body and drops the trailer block', () => {
    deepStrictEqual(plan.splitMessage(msg('fix(a): b', 'Line one.\n\nLine two.')), { subject: 'fix(a): b', body: 'Line one.\n\nLine two.' });
    deepStrictEqual(plan.splitMessage('only subject\n'), { subject: 'only subject', body: '' });
    // A last paragraph of Key: value lines with no Workflow-ID is body.
    deepStrictEqual(plan.splitMessage('s\n\nNote: kept\n'), { subject: 's', body: 'Note: kept' });
  });

  it('builds a pull request body from one commit or several', () => {
    strictEqual(plan.defaultPullRequestBody([{ message: msg('s', 'The body.') }]), 'The body.');
    strictEqual(plan.defaultPullRequestBody([{ message: msg('fix(a): one', 'B1') }, { message: msg('feat(b): two', 'B2\nmore') }]),
      '- fix(a): one\n\n  B1\n\n- feat(b): two\n\n  B2\n  more');
    // The list form passes the body rule: no headline at a line's start.
    strictEqual(plan.bodyProblem(plan.defaultPullRequestBody([{ message: msg('fix(a): one', 'B1') }, { message: msg('feat(b): two', 'B2') }])), null);
  });
});

describe('packages and the interval', () => {
  it('maps a path to the longest package key it lies under', () => {
    strictEqual(plan.packageOf('plugins/orchestrator/scripts/x.mjs', KEYS), 'plugins/orchestrator');
    strictEqual(plan.packageOf('plugins/orchestratorx/a', KEYS), null);
    strictEqual(plan.packageOf('docs/adr/0062.md', KEYS), null);
    deepStrictEqual(plan.packageKeysOf('{"packages":{"a":{},"b/c":{}}}'), ['a', 'b/c']);
    strictEqual(plan.packageKeysOf('nope'), null);
  });

  const commit = (sha, over = {}) => ({ sha, parents: [A], message: msg('s', 'b'), paths: ['plugins/orchestrator/x'], ...over });

  it('passes a series of one-package commits of the child, exempt paths alongside', () => {
    const r = plan.checkInterval([commit(B), commit(C, { paths: ['plugins/engineer/y', 'docs/z.md'] }), commit(A, { paths: ['docs/only.md'] })], { child: CHILD, packageKeys: KEYS });
    deepStrictEqual(r, { ok: true, packages: ['plugins/orchestrator', 'plugins/engineer', null] });
  });

  it('refuses an empty interval, a merge, a commit of no or another workflow, and a cross-package commit', () => {
    const run = (commits) => plan.checkInterval(commits, { child: CHILD, packageKeys: KEYS }).reason;
    strictEqual(run([]), 'empty-interval');
    strictEqual(run([commit(B, { parents: [A, C] })]), 'merge-commit');
    strictEqual(run([commit(B, { message: 's\n\nb\n' })]), 'commit-without-workflow');
    strictEqual(run([commit(B, { message: msg('s', 'b', 'compose-20260101T000000Z-000000') })]), 'commit-of-other-workflow');
    strictEqual(run([commit(B, { paths: ['plugins/orchestrator/a', 'plugins/engineer/b'] })]), 'cross-package-commit');
  });

  it('accepts a rebased series only when count, messages and paths are kept', () => {
    const before = [commit(A), commit(B)];
    strictEqual(plan.rebasedSeriesProblem(before, [commit(C), commit(C)]), null);
    match(plan.rebasedSeriesProblem(before, [commit(C)]), /1 commit\(s\) for 2/);
    match(plan.rebasedSeriesProblem(before, [commit(C), commit(C, { message: 'other' })]), /message/);
    match(plan.rebasedSeriesProblem(before, [commit(C), commit(C, { paths: ['x'] })]), /paths/);
  });
});

describe('the remote head (lease safety)', () => {
  // ancestry: A < B < C on one line; D off it.
  const line = [A, B, C];
  const ancestor = (x, y) => x === y || (line.includes(x) && line.includes(y) && line.indexOf(x) < line.indexOf(y));
  const D = 'd'.repeat(40);
  const E = 'e'.repeat(40);
  const F = 'f'.repeat(40);
  const G = '1'.repeat(40);

  it('accepts no remote, the local head, or an ancestor of it', () => {
    strictEqual(plan.remoteHeadProblem({ remote: null, local: C, ancestor }), null);
    strictEqual(plan.remoteHeadProblem({ remote: C, local: C, ancestor }), null);
    strictEqual(plan.remoteHeadProblem({ remote: A, local: C, ancestor }), null);
  });

  const pair = (before, after) => ({ before, after });

  it('accepts a remote at a head the local head was rebased from', () => {
    // C rebased to D: the remote at (an ancestor of) C is accepted.
    strictEqual(plan.remoteHeadProblem({ remote: B, local: D, lineage: [pair(C, D)], ancestor }), null);
    ok(plan.remoteHeadProblem({ remote: B, local: D, lineage: [], ancestor }));
    // The local head is not one the helper made (rewritten by hand).
    ok(plan.remoteHeadProblem({ remote: B, local: D, lineage: [pair(C, A)], ancestor }));
    // The remote is beside the chain.
    ok(plan.remoteHeadProblem({ remote: E, local: D, lineage: [pair(C, D)], ancestor }));
  });

  it('keeps every earlier pair: a pushed rebase rebased again, and a pair whose ref move never happened', () => {
    // O=C rebased to R1=D (pushed), then R1 rebased to R2=F: the remote at D.
    strictEqual(plan.remoteHeadProblem({ remote: D, local: F, lineage: [pair(C, D), pair(D, F)], ancestor }), null);
    // ...and at C, two rebases back.
    strictEqual(plan.remoteHeadProblem({ remote: C, local: F, lineage: [pair(C, D), pair(D, F)], ancestor }), null);
    // C rebased to D (not pushed: remote at C); a later rebase D→G was
    // appended but the ref never moved, so the local head is still D.
    strictEqual(plan.remoteHeadProblem({ remote: C, local: D, lineage: [pair(C, D), pair(D, G)], ancestor }), null);
  });

  it('refuses a remote of another chain: membership in the lineage is not enough', () => {
    // C→D recorded and pushed; someone grew the series to E and rebased it to
    // F (pushed); the local branch was reset to D. F is the remote: replacing
    // it with D would drop their commit.
    match(plan.remoteHeadProblem({ remote: F, local: D, lineage: [pair(C, D), pair(E, F)], ancestor }), /someone else pushed/);
    // A head the local head was rebased to, not from, does not count either.
    ok(plan.remoteHeadProblem({ remote: G, local: D, lineage: [pair(C, D), pair(D, G)], ancestor }));
  });

  it('refuses a remote that moved past or beside the local head', () => {
    match(plan.remoteHeadProblem({ remote: D, local: C, ancestor }), /someone else pushed/);
    ok(plan.remoteHeadProblem({ remote: C, local: A, ancestor }));
  });
});

describe('where a push to origin goes', () => {
  it('reads the GitHub repository from any spelling git accepts', () => {
    for (const url of ['https://github.com/o/r.git', 'https://user@GITHUB.COM:443/o/r', 'ssh://git@github.com:22/o/r.git', 'git@github.com:o/r.git', 'ssh://git@ssh.github.com:443/o/r.git', 'git+ssh://git@github.com/o/r']) {
      strictEqual(cli.githubSlugOf(url), 'o/r', url);
      ok(cli.isGithubUrl(url), url);
    }
    strictEqual(cli.githubSlugOf('/srv/mirror/r.git'), null);
    ok(!cli.isGithubUrl('/srv/mirror/r.git'));
    ok(cli.isGithubUrl('https://github.com/o'), 'a GitHub URL that names no repository is still GitHub');
  });

  it('refuses a rewrite to another GitHub repository in any spelling, and keeps a non-GitHub mirror', () => {
    const p = (fetchUrl, extra = {}) => cli.pushDestinationProblem({ slug: 'o/r', fetchUrl, pushUrls: [fetchUrl], ...extra });
    for (const other of ['ssh://git@github.com:22/other/repo.git', 'https://GITHUB.COM:443/other/repo', 'https://github.com/o', 'git@github.com.:other/repo.git', 'https://github.com./other/repo', 'git@[github.com.]:other/repo.git', 'git@[GitHub.com]:other/repo']) {
      match(p(other), /but git reaches/, other);
    }
    strictEqual(p('/srv/mirror/r.git'), null);
    strictEqual(p('git@github.com:O/R.git'), null);
    match(cli.pushDestinationProblem({ slug: 'o/r', fetchUrl: '/m.git', pushUrls: ['/n.git'] }), /pushes to \/n\.git but fetches from \/m\.git/);
    match(cli.pushDestinationProblem({ slug: 'o/r', fetchUrl: '/m.git', pushUrls: ['/m.git', '/n.git'] }), /2 URLs/);
    match(p('/srv/mirror/r.git', { overrides: ['remote.origin.receivepack'] }), /receivepack/);
  });
});

describe('the pull request of this attempt', () => {
  const since = new Date('2026-11-10T23:03:21Z');
  const pr = (over) => ({ number: 5, state: 'OPEN', headRefName: 'w8', baseRefName: 'main', createdAt: '2026-11-11T00:00:00Z', isCrossRepository: false, ...over });
  const pick = (prs) => plan.selectPullRequest(prs, { branch: 'w8', integration: 'main', since });

  it('reuses the one open, and creates when none is', () => {
    strictEqual(pick([pr()]).pr.number, 5);
    deepStrictEqual(pick([]), { pr: null });
  });

  it('ignores pull requests of an earlier attempt, another head and a fork', () => {
    deepStrictEqual(pick([pr({ createdAt: '2026-11-01T00:00:00Z' }), pr({ state: 'MERGED', createdAt: '2026-11-01T00:00:00Z' })]), { pr: null });
    deepStrictEqual(pick([pr({ headRefName: 'other' }), pr({ isCrossRepository: true })]), { pr: null });
  });

  it('stops at a merged or closed one, several open, or another base', () => {
    strictEqual(pick([pr({ state: 'MERGED' })]).refused, 'already-merged');
    strictEqual(pick([pr({ state: 'CLOSED' })]).refused, 'closed');
    strictEqual(pick([pr(), pr({ number: 6 })]).refused, 'ambiguous-pr');
    strictEqual(pick([pr({ baseRefName: 'dev' })]).refused, 'base-mismatch');
  });
});

describe('CI on the head', () => {
  const run = (over) => ({ headSha: C, status: 'completed', conclusion: 'success', createdAt: '2026-11-11T01:00:00Z', databaseId: 1, attempt: 1, url: 'u', ...over });
  const verdict = (byWf) => plan.ciVerdict(byWf, { head: C, workflows: ['full-tests.yml', 'validate.yml'] });

  it('is green only when the latest run of every workflow on the head succeeded', () => {
    strictEqual(verdict({ 'full-tests.yml': [run()], 'validate.yml': [run()] }).state, 'green');
  });

  it('never counts a run on an older sha', () => {
    const v = verdict({ 'full-tests.yml': [run({ headSha: B })], 'validate.yml': [run()] });
    strictEqual(v.state, 'pending');
    strictEqual(v.workflows[0].state, 'missing');
  });

  it('lets the latest attempt decide, and reads cancelled or skipped as not green', () => {
    const older = run({ conclusion: 'failure', createdAt: '2026-11-11T00:00:00Z', databaseId: 1 });
    strictEqual(verdict({ 'full-tests.yml': [older, run({ databaseId: 2 })], 'validate.yml': [run()] }).state, 'green');
    strictEqual(verdict({ 'full-tests.yml': [run({ databaseId: 1 }), run({ databaseId: 1, attempt: 2, conclusion: 'failure' })], 'validate.yml': [run()] }).state, 'failed');
    strictEqual(verdict({ 'full-tests.yml': [run({ conclusion: 'cancelled' })], 'validate.yml': [run()] }).state, 'failed');
    strictEqual(verdict({ 'full-tests.yml': [run({ conclusion: 'skipped' })], 'validate.yml': [run()] }).state, 'failed');
    strictEqual(verdict({ 'full-tests.yml': [run({ status: 'in_progress', conclusion: null })], 'validate.yml': [run()] }).state, 'pending');
  });

  it('lets a rerun of an older run that started last decide over a newer run', () => {
    const rerun = run({ databaseId: 1, attempt: 2, createdAt: '2026-11-11T00:00:00Z', startedAt: '2026-11-11T03:00:00Z', conclusion: 'failure' });
    const newer = run({ databaseId: 2, createdAt: '2026-11-11T01:00:00Z', startedAt: '2026-11-11T01:00:00Z' });
    strictEqual(verdict({ 'full-tests.yml': [newer, rerun], 'validate.yml': [run()] }).state, 'failed');
  });
});

describe('the next stage', () => {
  const base = { contains_tip: true, comparison_recorded: true, local: C, remote: C, pr: { number: 1, headRefOid: C }, ci: { state: 'green' } };
  it('walks rebase → record → push → PR → PR head → CI → ready', () => {
    strictEqual(plan.nextStage({ ...base, contains_tip: false }), 'rebase');
    strictEqual(plan.nextStage({ ...base, comparison_recorded: false }), 'record-comparison');
    strictEqual(plan.nextStage({ ...base, remote: B }), 'push');
    strictEqual(plan.nextStage({ ...base, remote: null }), 'push');
    strictEqual(plan.nextStage({ ...base, pr: null }), 'open-pr');
    strictEqual(plan.nextStage({ ...base, pr: { number: 1, headRefOid: B } }), 'wait-pr-head');
    strictEqual(plan.nextStage({ ...base, ci: null }), 'wait-ci');
    strictEqual(plan.nextStage({ ...base, ci: { state: 'pending' } }), 'wait-ci');
    strictEqual(plan.nextStage({ ...base, ci: { state: 'failed' } }), 'ci-failed');
    strictEqual(plan.nextStage(base), 'ready');
  });
});

describe('merge commands', () => {
  it('binds the head on both forms and reads the squash title through a variable', () => {
    deepStrictEqual(plan.mergeCommands({ prNumber: 7, head: C, commitCount: 2 }), [`gh pr merge 7 --rebase --match-head-commit ${C}`]);
    deepStrictEqual(plan.mergeCommands({ repo: 'o/r', prNumber: 7, head: C, commitCount: 2 }), [`gh pr merge 7 --repo o/r --rebase --match-head-commit ${C}`]);
    const [, squash] = plan.mergeCommands({ prNumber: 7, head: C, commitCount: 1, titleFile: "/r/it's/t.txt", bodyFile: '/r/b.txt' });
    strictEqual(squash, `TITLE="$(cat '/r/it'\\''s/t.txt')" && gh pr merge 7 --squash --match-head-commit ${C} --subject "$TITLE" --body-file '/r/b.txt'`);
  });
});

// ADR-0072 Decision 2, item 3 — the known limits deferred at the critique cap.
describe('known limits deferred at the critique cap', () => {
  const H = plan.DEFERRED_LIMITS_HEADING;
  const at = (id, limit, cap = true) => ({ id, severity: 'MAJOR', limit, deferred_at_cap: cap, deferred_round: 3 });
  const ok1 = (deferred) => plan.deferredLimitsOf({ state: 'ok', outcome: { v: 1, status: 'recorded', deferred } });

  it('lists the findings deferred at the cap, in order, an empty list included', () => {
    deepStrictEqual(ok1([at('F2', 'two'), at('F1', 'one', false), at('F3', 'three')]), {
      state: 'listed', reason: null,
      limits: [{ id: 'F2', severity: 'MAJOR', limit: 'two' }, { id: 'F3', severity: 'MAJOR', limit: 'three' }],
    });
    deepStrictEqual(ok1([at('F1', 'one', false)]), { state: 'listed', limits: [], reason: null });
  });

  it('is unknown for any reply or entry it cannot vouch for', () => {
    // An absent answer is asked only of a child that names the record: it
    // contradicts the frontmatter (critique round 1, peer).
    for (const reply of [null, [], 'x', { state: 'absent', outcome: null }, { state: 'later-version' }, { state: 'unreadable' }, { state: 'ok' },
      { state: 'ok', outcome: { v: 1, status: 'recorded', deferred: {} } }, { state: 'ok', outcome: { v: 2, status: 'recorded', deferred: [] } }, { state: 'ok', outcome: { status: 'recorded', deferred: [] } },
      // A record whose findings were not recorded carries only the earlier
      // list forward (critique round 1, C1-F3).
      ...['oversize', 'unrecorded', 'peer-failed', 'unreviewed', undefined].map((status) => ({ state: 'ok', outcome: { v: 1, status, deferred: [] } }))]) {
      strictEqual(plan.deferredLimitsOf(reply).state, 'unknown', JSON.stringify(reply));
    }
    for (const bad of [
      { ...at('F1', 'x'), deferred_at_cap: 'yes' },
      at('../x', 'x'),
      { ...at('F1', 'x'), severity: 'HIGH' },
      at('F1', 'two\nlines'),
      at('F1', '   '),
    ]) strictEqual(ok1([bad]).state, 'unknown', JSON.stringify(bad));
    strictEqual(ok1([at('F1', 'a'), at('F1', 'b')]).state, 'unknown', 'an id listed twice');
  });

  it('appends the section once, replaces one already there, and is its own fixed point', () => {
    const limits = [{ id: 'F2', severity: 'MAJOR', limit: 'two' }];
    const section = `${H}\n- F2 (MAJOR): two`;
    strictEqual(plan.withDeferredLimits('Body.\r\n', limits), `Body.\n\n${section}`);
    strictEqual(plan.withDeferredLimits('', limits), section);
    const stale = `Intro.\n\n${H}\n- F9 (MAJOR): old\n- F8 (MAJOR): older\n\nOutro.\n\n  ${H}\n\n- F7 (MAJOR): indented, a blank line before it`;
    const once = plan.withDeferredLimits(stale, limits);
    strictEqual(once, `Intro.\n\nOutro.\n\n${section}`);
    strictEqual(plan.withDeferredLimits(once, limits), once);
  });

  it("never takes the owner's text: a line of another shape after the section, a fenced example, a bare heading", () => {
    const limits = [{ id: 'F2', severity: 'MAJOR', limit: 'two' }];
    const section = `${H}\n- F2 (MAJOR): two`;
    strictEqual(plan.withDeferredLimits(`Intro.\n\n${H}\n- F9 (MAJOR): old\n## Rollback\nRevert it.`, limits), `Intro.\n\n## Rollback\nRevert it.\n\n${section}`);
    const fenced = `Example:\n\n\`\`\`\n${H}\n- F9 (MAJOR): shown\n\`\`\``;
    strictEqual(plan.withDeferredLimits(fenced, limits), `${fenced}\n\n${section}`);
    strictEqual(plan.withDeferredLimits(`${H}\nprose after it`, limits), `prose after it\n\n${section}`);
  });

  it('delimits fences as CommonMark does: a longer fence, the other character, an unclosed fence (critique round 1, C1-F2)', () => {
    const limits = [{ id: 'F2', severity: 'MAJOR', limit: 'two' }];
    const section = `${H}\n- F2 (MAJOR): two`;
    // A four-backtick example holding a three-backtick line: the inner line
    // does not close it, so the example's section-shaped text is kept.
    const four = `Example:\n\n\`\`\`\`md\n\`\`\`\n${H}\n- F9 (MAJOR): shown\n\`\`\`\n\`\`\`\``;
    strictEqual(plan.withDeferredLimits(four, limits), `${four}\n\n${section}`);
    // A tilde fence is not closed by backticks.
    const tilde = `~~~\n\`\`\`\n${H}\n- F9 (MAJOR): shown\n~~~`;
    strictEqual(plan.withDeferredLimits(tilde, limits), `${tilde}\n\n${section}`);
    // An unclosed fence is closed before the section, which stays outside it
    // and is found again: the result is its own fixed point.
    const F4 = '`'.repeat(4);
    const open = `Log:\n\n${F4}\nline`;
    const once = plan.withDeferredLimits(open, limits);
    strictEqual(once, `${open}\n${F4}\n\n${section}`);
    strictEqual(plan.withDeferredLimits(once, limits), once);
    strictEqual(plan.withDeferredLimits(once, [{ id: 'F3', severity: 'MINOR', limit: 'three' }]), `${open}\n${F4}\n\n${H}\n- F3 (MINOR): three`);
  });

  it('removes a stale section for a verified empty list, and leaves the body alone with no record', () => {
    strictEqual(plan.withDeferredLimits(`A\n\n${H}\n- F9 (MAJOR): x\n`, []), 'A');
    strictEqual(plan.withDeferredLimits(`A\n\n${H}\n- F9 (MAJOR): x\n`, null), `A\n\n${H}\n- F9 (MAJOR): x`);
  });

  it('passes the release text rules, whatever the limit says', () => {
    const limits = [{ id: 'F1', severity: 'MAJOR', limit: 'BREAKING CHANGE: a phrase in the limit, not a footer' }, { id: 'F2', severity: 'MAJOR', limit: 'feat(x): not a headline here' }];
    strictEqual(plan.bodyProblem(plan.withDeferredLimits('Body.', limits)), null);
  });
});

// ADR-0073 Decision 5, item 2 — the limits a refine run left (the engineer's
// code limits record) travel beside the critique cap's, under their own
// heading, in the Phase 7 commit body's order.
describe('known limits deferred at the refine cap', () => {
  const R = plan.REFINE_LIMITS_HEADING;
  const H = plan.DEFERRED_LIMITS_HEADING;
  const DEF = { id: 'K-1', key: 'finding:F3', state: 'deferred', severity: 'MAJOR', statement: 'A retry may list twice.', why: 'Only after a crash.', revisit: 'When the ledger is rewritten.', origin: { kind: 'refine-run', run: 'rr-20261213T000000Z-abcdef' }, written_at: '2026-12-13T00:00:00Z' };
  const ACC = { id: 'K-2', key: 'finding:F4', state: 'accepted', severity: 'CRITICAL', statement: 'No lock on X.', effect: 'A race may lose a write.', revisit: 'Next release.', origin: { kind: 'gate', gate: 'critique-cap', exit: 'accept-known-limit', decided_at: '2026-12-13T01:00:00Z' }, accepted_by: { gate: 'critique-cap', exit: 'accept-known-limit', decided_at: '2026-12-13T01:00:00Z' }, written_at: '2026-12-13T01:00:00Z' };
  const reply = (entries, extra = {}) => ({ v: 1, state: 'ok', record_v: 1, entries, diagnostic: null, ...extra });

  it('lists every entry of a record it reads, in order, an empty list included', () => {
    const r = plan.refineLimitsOf(reply([DEF, ACC]));
    strictEqual(r.state, 'listed');
    deepStrictEqual(r.limits.map((l) => [l.id, l.state]), [['K-1', 'deferred'], ['K-2', 'accepted']]);
    deepStrictEqual(plan.refineLimitsOf(reply([])), { state: 'listed', limits: [], reason: null });
  });

  it('is unknown for a reply or record it cannot vouch for, never none', () => {
    // absent contradicts the frontmatter key the helper asked for; an older
    // or a later reader's reply, or record, is not this helper's to read.
    for (const r of [null, [], 'x', { v: 1, state: 'absent', record_v: null, entries: [], diagnostic: null },
      { v: 1, state: 'later-version', record_v: null, entries: null, diagnostic: 'code_limits is a later version' },
      { v: 1, state: 'unreadable', record_v: null, entries: null, diagnostic: 'x' },
      reply([DEF], { v: 2 }), reply([DEF], { v: undefined }), reply([DEF], { record_v: 2 }), reply({}), reply(Array(65).fill(DEF))]) {
      strictEqual(plan.refineLimitsOf(r).state, 'unknown', JSON.stringify(r)?.slice(0, 120));
    }
    match(plan.refineLimitsOf({ v: 1, state: 'later-version', entries: null, diagnostic: 'code_limits is a later version (v 2)' }).reason, /later-version \(code_limits is a later version/);
  });

  it("is unknown for an entry the engineer's record would not hold", () => {
    const LS = String.fromCharCode(0x2028);
    for (const bad of [
      { ...DEF, id: 'K-0' }, { ...DEF, id: 'F1' }, { ...DEF, id: 'K-1000000' },
      { ...DEF, severity: 'HIGH' }, { ...DEF, severity: 'CRITICAL' }, { ...DEF, state: 'open' },
      { ...DEF, statement: 'two\nlines' }, { ...DEF, statement: `a${LS}b` }, { ...DEF, why: ' padded' }, { ...DEF, revisit: '' },
      { ...DEF, statement: 'x'.repeat(1001) }, { ...DEF, why: undefined }, { ...DEF, effect: 'e' }, { ...DEF, accepted_by: ACC.accepted_by },
      { ...ACC, effect: undefined }, { ...ACC, why: 'w' }, { ...ACC, accepted_by: undefined },
      { ...ACC, accepted_by: { ...ACC.accepted_by, exit: 'defer' } }, { ...ACC, accepted_by: { ...ACC.accepted_by, gate: 'scope-routing' } },
      { ...ACC, accepted_by: { ...ACC.accepted_by, decided_at: '2026-02-30T00:00:00Z' } }, { ...ACC, accepted_by: { ...ACC.accepted_by, decided_at: '2026-12-13T01:00:00.000Z' } },
    ]) strictEqual(plan.refineLimitsOf(reply([bad])).state, 'unknown', JSON.stringify(bad).slice(0, 160));
    strictEqual(plan.refineLimitsOf(reply([DEF, { ...ACC, id: 'K-1' }])).state, 'unknown', 'an id listed twice');
    // An ok reply that carries a diagnostic contradicts itself; a gate that is
    // not a string never reaches the exits table by coercion (review run 4c0cec).
    strictEqual(plan.refineLimitsOf({ ...reply([]), diagnostic: 'failed' }).state, 'unknown');
    strictEqual(plan.refineLimitsOf(reply([{ ...ACC, accepted_by: { ...ACC.accepted_by, gate: ['critique-cap'] } }])).state, 'unknown');
    const rf = { gate: 'recurring-finding', exit: 'defer', decided_at: '2026-12-13T01:00:00Z' };
    strictEqual(plan.refineLimitsOf(reply([{ ...ACC, origin: { kind: 'gate', ...rf }, accepted_by: rf }])).state, 'listed');
    // The engineer's v1 decoder refuses these, so no reply of it holds them
    // (critique C1-F1): a gate origin that is not the acceptance, an entry
    // missing its key, origin or time, a field the record does not have, a
    // deferred entry whose origin is a gate.
    for (const bad of [
      { ...ACC, accepted_by: rf },
      (({ key, ...e }) => e)(DEF), (({ origin, ...e }) => e)(DEF), (({ written_at, ...e }) => e)(DEF),
      { ...DEF, extra: 1 }, { ...DEF, origin: { kind: 'refine-run', run: 'not-a-run' } },
      { ...DEF, origin: { kind: 'gate', ...rf } },
      { ...ACC, accepted_by: { ...ACC.accepted_by, note: 'x' } },
    ]) strictEqual(plan.refineLimitsOf(reply([bad])).state, 'unknown', JSON.stringify(bad).slice(0, 160));
  });

  it("renders each entry as the engineer's own reader does (drift guard)", async () => {
    const eng = await import(resolve(REPO_ROOT, 'plugins/engineer/scripts/lib/code-limits.mjs'));
    const listed = plan.refineLimitsOf(reply([DEF, ACC])).limits;
    deepStrictEqual(plan.refineLimitsLines(listed), [eng.REFINE_LIMITS_HEADING, ...eng.codeLimitLines([DEF, ACC])]);
  });

  it("keeps a Phase 7 commit body's two sections once, in order, through the pull request's default body", async () => {
    const p7 = await import(resolve(REPO_ROOT, 'plugins/engineer/scripts/phase7-commit.mjs'));
    const critique = [{ id: 'F2', severity: 'MAJOR', limit: 'A cap limit.' }];
    // The same finding id in both sources: never merged.
    const refine = plan.refineLimitsOf(reply([{ ...DEF, key: 'finding:F2' }, ACC])).limits;
    const deferredRead = { state: 'ok', current: true, outcome: { status: 'recorded', deferred: [{ id: 'F2', severity: 'MAJOR', limit: 'A cap limit.', deferred_at_cap: true }] } };
    const body = p7.composeBody({ workflowId: CHILD, intendedBody: 'The intended body.', deferredLimits: p7.deferredAtCapLimits(deferredRead), refineLimits: [{ ...DEF, key: 'finding:F2' }, ACC] });
    for (const n of [1, 3]) {
      const commits = Array.from({ length: n }, (_, i) => ({ message: `feat(x): part ${i}\n\n${body}\n` }));
      const pr = plan.defaultPullRequestBody(commits);
      const once = plan.withLimitSections(pr, { critique, refine });
      strictEqual(plan.withLimitSections(once, { critique, refine }), once, `a fixed point (${n} commits)`);
      strictEqual(once.split(H).length - 1, 1, `the critique cap's section once (${n} commits)`);
      strictEqual(once.split(R).length - 1, 1, `the refine cap's section once (${n} commits)`);
      ok(once.indexOf(H) < once.indexOf(R), 'the critique cap first');
      deepStrictEqual(plan.limitSectionsCarried(once, { critique, refine }), { critique: true, refine: true });
      strictEqual(plan.bodyProblem(once), null);
      if (n === 1) strictEqual(once, pr, 'a single commit body is already reconciled');
    }
  });

  it('reconciles each source on its own: null leaves its sections, [] removes them, the order is critique then refine', () => {
    const critique = [{ id: 'F2', severity: 'MAJOR', limit: 'two' }];
    const refine = plan.refineLimitsOf(reply([DEF])).limits;
    const C = plan.deferredLimitsLines(critique).join('\n');
    const RS = plan.refineLimitsLines(refine).join('\n');
    const staleR = `${R}\n- K-9 (MINOR): old — why it does not change the verdict: w; revisit: r`;
    strictEqual(plan.withLimitSections(`Body.\n\n${staleR}\n\n${C}`, { critique, refine }), `Body.\n\n${C}\n\n${RS}`);
    strictEqual(plan.withLimitSections(`Body.\n\n${staleR}`, { critique: null, refine }), `Body.\n\n${RS}`);
    strictEqual(plan.withLimitSections(`Body.\n\n${C}\n\n${staleR}`, { critique, refine: null }), `Body.\n\n${staleR}\n\n${C}`);
    strictEqual(plan.withLimitSections(`Body.\n\n${C}\n\n${staleR}`, { critique: null, refine: [] }), `Body.\n\n${C}`);
    strictEqual(plan.withLimitSections(`${C}\n\n${staleR}`, { critique: [], refine: [] }), '');
    strictEqual(plan.withLimitSections('Body.\r\n', {}), 'Body.');
    // An owner's line in the critique's form right after the refine section
    // is not one of its lines, and stays (critique C2-F3).
    const owned = plan.withLimitSections(`Body.\n\n${RS}\n- F4 (MAJOR): An owner-added follow-up.`, { critique: null, refine });
    ok(owned.includes('- F4 (MAJOR): An owner-added follow-up.'), owned);
    strictEqual(plan.withLimitSections(owned, { critique: null, refine }), owned);
    // The critique-only wrapper leaves the refine cap's section alone.
    strictEqual(plan.withDeferredLimits(`Body.\n\n${staleR}`, critique), `Body.\n\n${staleR}\n\n${C}`);
  });

  it('judges each section carried on its own, and only as recorded', () => {
    const critique = [{ id: 'F2', severity: 'MAJOR', limit: 'two' }];
    const refine = plan.refineLimitsOf(reply([DEF])).limits;
    const C = plan.deferredLimitsLines(critique).join('\n');
    const RS = plan.refineLimitsLines(refine).join('\n');
    deepStrictEqual(plan.limitSectionsCarried(`B\n\n${C}\n\n${RS}`, { critique, refine }), { critique: true, refine: true });
    // Out of order is still carried; only the edit puts it back in order.
    deepStrictEqual(plan.limitSectionsCarried(`B\n\n${RS}\n\n${C}`, { critique, refine }), { critique: true, refine: true });
    deepStrictEqual(plan.limitSectionsCarried(`B\n\n${C}`, { critique, refine }), { critique: true, refine: false });
    deepStrictEqual(plan.limitSectionsCarried(`B\n\n${RS}\n\n${RS}`, { critique: null, refine }), { critique: null, refine: false });
    deepStrictEqual(plan.limitSectionsCarried(`B\n\n${RS.replace('Only after', 'Not after')}`, { critique: [], refine }), { critique: true, refine: false });
    deepStrictEqual(plan.limitSectionsCarried(`B\n\n${RS}`, { critique, refine: [] }), { critique: false, refine: false });
    deepStrictEqual(plan.limitSectionsCarried('B', { critique: [], refine: [] }), { critique: true, refine: true });
    // A heading inside a fenced example is the owner's text, never a section.
    deepStrictEqual(plan.limitSectionsCarried(`B\n\n\`\`\`\n${RS}\n\`\`\``, { refine }), { critique: null, refine: false });
  });

  it('says in the text headline when the known limits withhold the merge of a ready pull request', () => {
    const base = { stage: 'ready', mode: 'dry-run', macro: 'm', subtask: 'A', branch: 'b', integration: 'main', head: A, remote_head: A, integration_tip: B, fresh: true, commits: [], packages: [], comparison: { state: 'same' }, pull_request: null, ci: null, actions: [], notes: [], merge_commands: [],
      deferred_limits: { state: 'none', limits: [], carried: null }, refine_limits: { state: 'unknown', reason: 'x', limits: [], carried: null } };
    const text = cli.reportText({ ...base, merge_withheld: true });
    match(text, /^◆ Ready, merge withheld \(known limits\)/);
    match(text, /known limits deferred at the refine cap: unknown \(x\)/);
    match(cli.reportText({ ...base, merge_withheld: false }), /^✓ Ready to merge/);
  });

  it('pins the scanner where it reads Markdown differently from Phase 7 (owner O1 = A, a stated limit)', () => {
    const refine = plan.refineLimitsOf(reply([DEF])).limits;
    const RS = plan.refineLimitsLines(refine).join('\n');
    // An indented code block (four spaces) is not a fence to this scanner:
    // a heading inside it is read as a section and replaced.
    const indented = `Example:\n\n    ${R}\n    - K-7 (MINOR): shown — why it does not change the verdict: w; revisit: r\n\nEnd.`;
    strictEqual(plan.withLimitSections(indented, { refine }), `Example:\n\nEnd.\n\n${RS}`);
  });
});

describe('readDeferredLimits frontmatter probe (critique round 1, peer)', () => {
  const write = (t, fm) => {
    const dir = tmpDir(t, 'limits-probe-');
    const file = join(dir, 'child.md');
    writeFileSync(file, `---\n${fm}---\n\nbody mentions critique_outcome: too\n`);
    return file;
  };
  const noEngine = { engineerRoot: null, node: () => { throw new Error('not asked'); }, repoRoot: '/' };

  it('finds no record from a mention inside a value or in the body', (t) => {
    const file = write(t, 'original_request: "read critique_outcome: from the child"\n');
    deepStrictEqual(cli.readDeferredLimits({ childFile: file, ...noEngine }), { state: 'none', limits: [], reason: null });
  });

  it('reads no line break inside a value: U+2028 is not one (critique round 1, C1-F4)', (t) => {
    const file = write(t, 'original_request: "a\u2028critique_outcome: b"\n');
    deepStrictEqual(cli.readDeferredLimits({ childFile: file, ...noEngine }), { state: 'none', limits: [], reason: null });
  });

  it('finds the top-level key past a value that starts with dashes, and asks the reader', (t) => {
    const file = write(t, 'note: "---metadata"\n---x: 1\ncritique_outcome: "{}"\n');
    strictEqual(cli.readDeferredLimits({ childFile: file, ...noEngine }).state, 'unknown');
  });

  // Owner decision O2 compares copies of the child on what the reader gave,
  // not only on what the body shows (critique C1-F2, C1-F3).
  it("keeps the reader's state and full entries, so copies that differ beyond the body differ", (t) => {
    const root = tmpDir(t, 'limits-engine-');
    mkdirSync(join(root, 'scripts'));
    writeFileSync(join(root, 'scripts', 'state.mjs'), "// 'critique-outcome' 'code-limits'\n");
    const reading = (stdout) => ({ engineerRoot: root, repoRoot: '/', node: () => ({ ok: true, code: 0, stdout, stderr: '' }) });
    const outcome = (round) => JSON.stringify({ state: 'ok', outcome: { v: 1, status: 'recorded', deferred: [{ id: 'F2', severity: 'MAJOR', limit: 'L.', deferred_at_cap: true, deferred_round: round }] } });
    const crit = write(t, 'critique_outcome: "{}"\n');
    const [a2, a3] = [2, 3].map((r) => cli.readDeferredLimits({ childFile: crit, ...reading(outcome(r)) }));
    deepStrictEqual(a2.limits, a3.limits);
    ok(a2.record !== a3.record, 'a deferral round the body does not show still differs');
    const code = write(t, 'code_limits: "{}"\n');
    const [later, bad] = ['later-version', 'unreadable'].map((state) => cli.readRefineLimits({ childFile: code, ...reading(JSON.stringify({ v: 1, state, record_v: null, entries: null, diagnostic: 'x' })) }));
    strictEqual(later.state, 'unknown');
    strictEqual(bad.state, 'unknown');
    ok(later.record !== bad.record, "the reader's own state tells the copies apart");
    // Two later versions of the record are two records (critique C2-F2).
    const [v2, v3] = [2, 3].map((v) => cli.readRefineLimits({ childFile: code, ...reading(JSON.stringify({ v: 1, state: 'later-version', record_v: v, entries: null, diagnostic: 'later' })) }));
    ok(v2.record !== v3.record, 'record versions tell the copies apart');
    // Member order is not a difference (refine-verify run 335c55).
    const flip = (o) => Object.fromEntries(Object.entries(o).reverse());
    const entry = { id: 'K-1', key: 'finding:F2', state: 'deferred', severity: 'MAJOR', statement: 'S.', why: 'W.', revisit: 'R.', origin: { kind: 'refine-run', run: 'rr-20261213T000000Z-abcdef' }, written_at: '2026-12-13T00:00:00Z' };
    const [x, y] = [entry, flip(entry)].map((e) => cli.readRefineLimits({ childFile: code, ...reading(JSON.stringify({ v: 1, state: 'ok', record_v: 1, entries: [e], diagnostic: null })) }));
    strictEqual(x.state, 'listed');
    strictEqual(x.record, y.record);
  });
});
