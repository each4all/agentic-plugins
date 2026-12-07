import { describe, it } from 'node:test';
import { deepStrictEqual, ok, strictEqual, throws } from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { runContext } from '../../plugins/runtime/scripts/context.mjs';
import { runConsensus } from '../../plugins/runtime/scripts/consensus.mjs';
import {
  PROJECTED_SESSION_NOTE,
  formatText,
  parseArgs,
  runFooter,
} from '../../plugins/runtime/scripts/footer.mjs';
import { fileTmpDirs } from '../_tmp.mjs';

// Every temporary directory below is removed when the file's tests end, on
// failure too (tests/_tmp.mjs).
const newTmp = fileTmpDirs();

const RUN_ID = 'context-20260513T010000Z-abcdef';
const CONSENSUS_RUN_ID = 'consensus-20260513T010000Z-abcdef';

describe('runtime footer', () => {
  it('renders an advisory footer from explicit pointer-only fields', async () => {
    const root = newTmp('runtime-footer-explicit-');
    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      contextState: 'green',
      workflowKind: 'engineer',
      workflowId: 'engineer-20260513T010000Z-abc123',
      workflowPath: '.claude/agentic-engineer/workflows/engineer-20260513T010000Z-abc123.md',
      artifacts: ['diff:.agentic-plugins/runs/review/diff.txt'],
      recommendedNextWork: 'Open the pull request and watch CI.',
      nextSessionAction: 'Continue in this session only for small review follow-ups.',
      nextSessionCommand: '$engineer:critique --profile=parallel-review',
    });

    strictEqual(report.advisory, true);
    strictEqual(report.context_state, 'green');
    strictEqual(report.completion_state, 'next-work-available');
    strictEqual(report.completion.source, 'inferred');
    strictEqual(report.completion.next_action, 'Open the pull request and watch CI.');
    strictEqual(report.workflow.kind, 'engineer');
    ok(report.artifacts.some((artifact) => artifact.kind === 'workflow'));
    ok(report.artifacts.some((artifact) => artifact.kind === 'diff'));
    strictEqual(report.next_session.command, '$engineer:critique --profile=parallel-review');
    ok(report.limits.some((limit) => /does not mutate host session context/i.test(limit)));

    const text = formatText(report);
    ok(text.includes('Runtime completion footer (advisory)'));
    ok(text.includes('context state: green'));
    ok(text.includes('completion state: next-work-available'));
    ok(text.includes('completion next action: Open the pull request'));
    ok(text.includes('recommended next work: Open the pull request'));
  });

  it('allows callers to explicitly mark a fully closed completion state', async () => {
    const root = newTmp('runtime-footer-closed-');
    const report = await runFooter({
      repoRoot: root,
      host: 'neutral',
      contextState: 'green',
      completionState: 'closed',
      completionReason: 'All PR, release, installed-state, and cleanup evidence is complete.',
    });

    strictEqual(report.completion_state, 'closed');
    strictEqual(report.completion.source, 'explicit');
    ok(report.completion.next_action.includes('No further repo, PR, release, cleanup'));
    strictEqual(report.recommended_next_work, report.completion.next_action);
    strictEqual(report.next_session.action, 'No next session is required from this footer evidence.');

    const text = formatText(report);
    ok(text.includes('completion state: closed'));
    ok(text.includes('All PR, release, installed-state, and cleanup evidence is complete.'));
  });

  it('links a runtime context artifact without leaking summary or prompt bodies', async () => {
    const root = newTmp('runtime-footer-context-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T01:00:00.000Z'),
      summary: 'RAW PEER OUTPUT should stay hidden from the completion footer.',
      risk: 'red',
      artifacts: ['consensus:.agentic-plugins/runs/consensus/run-1/consensus.json'],
      nextAction: 'Start a fresh session from the prompt pointer.',
      nextSessionPrompt: 'RAW PEER OUTPUT should not be printed by the footer.',
    });

    const report = await runFooter({
      repoRoot: root,
      host: 'claude',
      contextRunId: RUN_ID,
      workflowKind: 'orchestrator',
      workflowId: 'macro-plan-20260513T010000Z-abc123',
      workflowPath: '.claude/agentic-orchestrator/workflows/macro-plan-20260513T010000Z-abc123.md',
      recommendedNextWork: 'Dispatch the next unblocked subtask.',
    });

    strictEqual(report.context_state, 'red');
    strictEqual(report.next_session.command, `/runtime:context status --run-id ${RUN_ID}`);
    strictEqual(report.next_session.prompt_pointer, `.agentic-plugins/runs/context/${RUN_ID}/next-session-prompt.md`);
    ok(report.context.lookup.guidance.commands.some((command) => command.includes('/runtime:context capture')));
    ok(report.artifacts.some((artifact) => artifact.kind === 'context-artifact'));
    ok(report.artifacts.some((artifact) => artifact.kind === 'consensus'));

    const serialized = JSON.stringify(report);
    ok(!serialized.includes('RAW PEER OUTPUT'));
    ok(!formatText(report).includes('RAW PEER OUTPUT'));
  });

  it('can link the latest runtime context artifact with stale metadata', async () => {
    const root = newTmp('runtime-footer-latest-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: 'context-20260513T000000Z-111111',
      now: new Date('2026-05-13T00:00:00.000Z'),
      summary: 'older context summary must stay hidden.',
      risk: 'green',
      nextSessionPrompt: 'older prompt must stay hidden.',
    });
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T01:00:00.000Z'),
      summary: 'latest context summary must stay hidden.',
      risk: 'yellow',
      artifacts: ['review:.agentic-plugins/runs/review/latest.json'],
      nextAction: 'Resume from the latest context pointer.',
      nextSessionPrompt: 'latest prompt must stay hidden.',
    });

    const opts = parseArgs([
      'render',
      '--repo-root',
      root,
      '--host',
      'codex',
      '--context-latest',
      '--stale-after-hours',
      '12',
      '--workflow-id',
      'engineer-latest',
      '--recommended-next-work',
      'Use the latest context handoff before continuing.',
    ]);
    const report = await runFooter({
      ...opts,
      now: new Date('2026-05-13T02:00:00.000Z'),
    });

    strictEqual(report.context_state, 'yellow');
    strictEqual(report.context.run_id, RUN_ID);
    strictEqual(report.context.lookup.mode, 'latest');
    strictEqual(report.context.lookup.stale, false);
    strictEqual(report.context.lookup.age_minutes, 60);
    strictEqual(report.context.lookup.stale_after_ms, 12 * 60 * 60 * 1000);
    strictEqual(report.context.lookup.guidance.state, 'inspect_context');
    strictEqual(report.context.lookup.guidance.recommended_session, 'fresh_or_resumed');
    strictEqual(report.next_session.command, `$runtime:context status --run-id ${RUN_ID}`);
    ok(report.artifacts.some((artifact) => artifact.kind === 'review'));

    const text = formatText(report);
    ok(text.includes('context artifact: .agentic-plugins/runs/context/'));
    ok(text.includes('context lookup:'));
    ok(text.includes('- mode: latest'));
    ok(text.includes('context handoff guidance: inspect_context'));
    ok(!text.includes('latest context summary'));
    ok(!JSON.stringify(report).includes('latest prompt'));
  });

  it('recommends reusing a fresh context artifact from the current source snapshot', async () => {
    const root = newTmp('runtime-footer-source-current-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T01:00:00.000Z'),
      summary: 'Reusable summary should stay hidden.',
      risk: 'green',
      sourceSnapshot: {
        status: 'observed',
        kind: 'git',
        commit: 'cccccccccccccccccccccccccccccccccccccccc',
        branch: 'main',
        dirty: false,
      },
    });

    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      contextRunId: RUN_ID,
      workflowId: 'runtime-context-source-current',
      now: new Date('2026-05-13T01:30:00.000Z'),
      currentSourceSnapshot: {
        status: 'observed',
        kind: 'git',
        commit: 'cccccccccccccccccccccccccccccccccccccccc',
        branch: 'main',
        dirty: false,
      },
    });

    strictEqual(report.context.lookup.stale, false);
    strictEqual(report.context.lookup.source_freshness.status, 'current');
    strictEqual(report.context.lookup.guidance.state, 'reuse_handoff');
    strictEqual(report.context.lookup.guidance.recommended_session, 'current_or_resumed');
    ok(report.context.lookup.guidance.commands.some((command) => command === `$runtime:context status --run-id ${RUN_ID}`));
    const text = formatText(report);
    ok(text.includes('context handoff guidance: reuse_handoff'));
    ok(text.includes(`context handoff command: $runtime:context status --run-id ${RUN_ID}`));
    ok(!text.includes('Reusable summary should stay hidden'));
  });

  it('surfaces source-stale context artifacts without printing context bodies', async () => {
    const root = newTmp('runtime-footer-source-stale-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T01:00:00.000Z'),
      summary: 'Summary body should stay hidden while source freshness is shown.',
      risk: 'yellow',
      sourceSnapshot: {
        status: 'observed',
        kind: 'git',
        commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        branch: 'main',
        dirty: false,
      },
    });

    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      contextRunId: RUN_ID,
      workflowId: 'runtime-context-source-freshness',
      currentSourceSnapshot: {
        status: 'observed',
        kind: 'git',
        commit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        branch: 'main',
        dirty: false,
      },
    });

    strictEqual(report.context.lookup.source_freshness.status, 'stale');
    strictEqual(report.context.lookup.source_freshness.artifact_commit, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    strictEqual(report.context.lookup.source_freshness.current_commit, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    strictEqual(report.context.lookup.guidance.state, 'capture_new_context');
    strictEqual(report.context.lookup.guidance.recommended_session, 'fresh_or_resumed');
    ok(report.context.lookup.guidance.recommended_action.includes('Capture a new runtime:context artifact'));
    ok(report.context.lookup.guidance.commands.some((command) => command.includes('$runtime:context capture')));
    const text = formatText(report);
    ok(text.includes('source freshness:'));
    ok(text.includes('- source status: stale'));
    ok(text.includes('context handoff guidance: capture_new_context'));
    ok(text.includes('context handoff command: $runtime:context capture --summary'));
    ok(!text.includes('Summary body should stay hidden'));
  });

  it('links consensus status guidance without leaking prompt bodies', async () => {
    const root = newTmp('runtime-footer-consensus-');
    await runConsensus({
      command: 'plan',
      repoRoot: root,
      runId: CONSENSUS_RUN_ID,
      now: new Date('2026-05-13T01:00:00.000Z'),
      task: 'RAW CONSENSUS PROMPT BODY must stay hidden from the footer.',
      peers: ['claude', 'codex'],
    });

    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      consensusRunId: CONSENSUS_RUN_ID,
      workflowKind: 'orchestrator',
      workflowId: 'macro-plan-20260513T010000Z-abcdef',
    });

    strictEqual(report.consensus.run_id, CONSENSUS_RUN_ID);
    strictEqual(report.consensus.status, 'planned');
    strictEqual(report.consensus.status_guidance.state, 'execute_or_record');
    strictEqual(report.completion_state, 'next-work-available');
    strictEqual(report.recommended_next_work, 'Execute the planned peer prompts, or run them manually and record each raw output as an artifact.');
    strictEqual(report.completion.next_action, report.recommended_next_work);
    strictEqual(report.next_session.command, `$runtime:consensus status --run-id ${CONSENSUS_RUN_ID}`);
    ok(report.consensus.status_guidance.next_steps.some((step) => step === `$runtime:consensus execute --run-id ${CONSENSUS_RUN_ID} --round 1 --execute`));
    ok(report.artifacts.some((artifact) => artifact.kind === 'consensus-run'));
    ok(report.artifacts.some((artifact) => artifact.kind === 'consensus-manifest'));

    const text = formatText(report);
    ok(text.includes(`consensus: ${CONSENSUS_RUN_ID}; status=planned`));
    ok(text.includes('consensus next action: Execute the planned peer prompts'));
    ok(text.includes(`$runtime:consensus execute --run-id ${CONSENSUS_RUN_ID} --round 1 --execute`));
    ok(!text.includes('RAW CONSENSUS PROMPT BODY'));
    ok(!JSON.stringify(report).includes('RAW CONSENSUS PROMPT BODY'));
  });

  it('links consensus owner decisions without leaking decision text', async () => {
    const root = newTmp('runtime-footer-consensus-decision-');
    await runConsensus({
      command: 'plan',
      repoRoot: root,
      runId: CONSENSUS_RUN_ID,
      task: 'Choose between unresolved consensus outcomes.',
      maxRounds: 1,
    });
    const summaryFile = join(root, 'summary.md');
    const disagreementsFile = join(root, 'disagreements.json');
    const decisionFile = join(root, 'owner-decision.md');
    await writeFile(summaryFile, 'The consensus remains unresolved.\n');
    await writeFile(disagreementsFile, JSON.stringify([
      { summary: 'One path ships now; the other waits for verifier coverage.', kind: 'contradiction' },
    ]));
    await writeFile(decisionFile, 'RAW OWNER DECISION BODY must stay hidden from the footer.\n');
    await runConsensus({
      command: 'synthesize',
      repoRoot: root,
      runId: CONSENSUS_RUN_ID,
      summaryFile,
      disagreementsFile,
    });
    await runConsensus({
      command: 'decide',
      repoRoot: root,
      runId: CONSENSUS_RUN_ID,
      decisionFile,
      nextAction: 'Proceed with the verifier-backed path.',
    });

    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      consensusRunId: CONSENSUS_RUN_ID,
    });

    strictEqual(report.consensus.status, 'owner-decided');
    strictEqual(report.consensus.status_guidance.state, 'owner_decided');
    strictEqual(report.completion_state, 'next-work-available');
    strictEqual(report.recommended_next_work, 'Proceed with the verifier-backed path.');
    ok(report.consensus.owner_decision_pointer.endsWith('/owner-decision.json'));
    ok(report.artifacts.some((artifact) => artifact.kind === 'consensus-owner-decision'));

    const text = formatText(report);
    ok(text.includes('consensus owner decision:'));
    ok(text.includes('consensus guidance: owner_decided'));
    ok(!text.includes('RAW OWNER DECISION BODY'));
    ok(!JSON.stringify(report).includes('RAW OWNER DECISION BODY'));
  });

  it('links consensus owner ratification without leaking ratification text', async () => {
    const root = newTmp('runtime-footer-consensus-ratify-');
    await runConsensus({
      command: 'plan',
      repoRoot: root,
      runId: CONSENSUS_RUN_ID,
      task: 'Ratify a converged consensus with a residual owner lever.',
    });
    const summaryFile = join(root, 'summary.md');
    const disagreementsFile = join(root, 'disagreements.json');
    const ratificationFile = join(root, 'owner-ratification.md');
    await writeFile(summaryFile, 'All peers converged; one residual owner lever remains.\n');
    await writeFile(disagreementsFile, JSON.stringify([
      { summary: 'Resolution lever (owner\'s call): implement now vs wait for a trigger.', kind: 'complementary' },
    ]));
    await writeFile(ratificationFile, 'RAW OWNER RATIFICATION BODY must stay hidden from the footer.\n');
    await runConsensus({
      command: 'synthesize',
      repoRoot: root,
      runId: CONSENSUS_RUN_ID,
      summaryFile,
      disagreementsFile,
      convergenceState: 'complementary',
    });
    await runConsensus({
      command: 'ratify',
      repoRoot: root,
      runId: CONSENSUS_RUN_ID,
      ratificationFile,
      lever: 'implement now vs wait: wait for a trigger',
      nextAction: 'Proceed with the ratified consensus.',
    });

    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      consensusRunId: CONSENSUS_RUN_ID,
    });

    strictEqual(report.consensus.status, 'converged');
    strictEqual(report.consensus.status_guidance.state, 'complete');
    ok(report.consensus.ratification_pointer.endsWith('/owner-ratification.json'));
    ok(report.artifacts.some((artifact) => artifact.kind === 'consensus-owner-ratification'));

    const text = formatText(report);
    ok(text.includes('consensus owner ratification:'));
    ok(!text.includes('RAW OWNER RATIFICATION BODY'));
    ok(!JSON.stringify(report).includes('RAW OWNER RATIFICATION BODY'));
  });

  it('links consensus cancellation without leaking cancellation reason text', async () => {
    const root = newTmp('runtime-footer-consensus-cancel-');
    await runConsensus({
      command: 'plan',
      repoRoot: root,
      runId: CONSENSUS_RUN_ID,
      task: 'Cancel this consensus run without exposing reason text.',
    });
    const reasonFile = join(root, 'cancel-reason.md');
    await writeFile(reasonFile, 'RAW CANCELLATION REASON must stay hidden from the footer.\n');
    await runConsensus({
      command: 'cancel',
      repoRoot: root,
      runId: CONSENSUS_RUN_ID,
      reasonFile,
      nextAction: 'Start a new consensus run only if the issue still needs peer review.',
    });

    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      consensusRunId: CONSENSUS_RUN_ID,
    });

    strictEqual(report.consensus.status, 'cancelled');
    strictEqual(report.consensus.status_guidance.state, 'cancelled');
    strictEqual(report.recommended_next_work, 'Start a new consensus run only if the issue still needs peer review.');
    ok(report.consensus.cancellation_pointer.endsWith('/cancellation.json'));
    ok(report.artifacts.some((artifact) => artifact.kind === 'consensus-cancellation'));

    const text = formatText(report);
    ok(text.includes('consensus cancellation:'));
    ok(text.includes('consensus guidance: cancelled'));
    ok(!text.includes('RAW CANCELLATION REASON'));
    ok(!JSON.stringify(report).includes('RAW CANCELLATION REASON'));
  });

  it('can link the latest consensus run by manifest freshness', async () => {
    const root = newTmp('runtime-footer-consensus-latest-');
    await runConsensus({
      command: 'plan',
      repoRoot: root,
      runId: 'consensus-20260513T000000Z-111111',
      now: new Date('2026-05-13T00:00:00.000Z'),
      task: 'older consensus task must stay hidden.',
    });
    await runConsensus({
      command: 'plan',
      repoRoot: root,
      runId: CONSENSUS_RUN_ID,
      now: new Date('2026-05-13T01:00:00.000Z'),
      task: 'latest consensus task must stay hidden.',
    });

    const report = await runFooter({
      repoRoot: root,
      host: 'neutral',
      consensusLatest: true,
    });

    strictEqual(report.consensus.run_id, CONSENSUS_RUN_ID);
    strictEqual(report.consensus.lookup.mode, 'latest');
    strictEqual(report.consensus.lookup.selected_at, '2026-05-13T01:00:00.000Z');
    strictEqual(report.next_session.command, `runtime:consensus status --run-id ${CONSENSUS_RUN_ID}`);

    const text = formatText(report);
    ok(text.includes('consensus lookup:'));
    ok(text.includes('- mode: latest'));
    ok(!text.includes('latest consensus task'));
  });

  it('can link the latest open consensus run without selecting terminal artifacts', async () => {
    const root = newTmp('runtime-footer-consensus-latest-open-');
    const openRunId = 'consensus-20260513T000000Z-111111';
    const cancelledRunId = CONSENSUS_RUN_ID;
    await runConsensus({
      command: 'plan',
      repoRoot: root,
      runId: openRunId,
      now: new Date('2026-05-13T00:00:00.000Z'),
      task: 'open consensus task must stay hidden.',
    });
    await runConsensus({
      command: 'plan',
      repoRoot: root,
      runId: cancelledRunId,
      now: new Date('2026-05-13T01:00:00.000Z'),
      task: 'cancelled consensus task must stay hidden.',
    });
    await runConsensus({
      command: 'cancel',
      repoRoot: root,
      runId: cancelledRunId,
      now: new Date('2026-05-13T02:00:00.000Z'),
      reason: 'No longer needed.',
    });

    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      consensusLatestOpen: true,
    });

    strictEqual(report.consensus.run_id, openRunId);
    strictEqual(report.consensus.lookup.mode, 'latest-open');
    strictEqual(report.consensus.lookup.latest_open, true);
    strictEqual(report.consensus.lookup.skipped_terminal, 1);
    strictEqual(report.consensus.status_guidance.state, 'execute_or_record');
    strictEqual(report.next_session.command, `$runtime:consensus status --run-id ${openRunId}`);

    const text = formatText(report);
    ok(text.includes('consensus lookup:'));
    ok(text.includes('- mode: latest-open'));
    ok(text.includes('consensus guidance: execute_or_record'));
    ok(!text.includes('open consensus task'));
    ok(!text.includes('cancelled consensus task'));
    ok(!JSON.stringify(report).includes('cancelled consensus task'));
  });

  it('recommends asking the user about PR handling only when readiness criteria pass', async () => {
    const root = newTmp('runtime-footer-pr-ready-');
    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      contextState: 'yellow',
      prCompletionBoundary: 'reached',
      prValidationState: 'waived',
      prReviewState: 'clear',
      prBranchState: 'pushable',
    });

    strictEqual(report.pr_handling.recommendation, 'ask-user');
    strictEqual(report.completion_state, 'publish-needed');
    ok(report.completion.next_action.includes('Ask the user whether to commit'));
    strictEqual(report.pr_handling.should_ask_user, true);
    ok(report.pr_handling.prompt.includes('Ask the user'));
    ok(report.pr_handling.criteria.every((criterion) => criterion.status === 'pass'));

    const text = formatText(report);
    ok(text.includes('PR handling:'));
    ok(text.includes('- recommendation: ask-user'));
    ok(text.includes('completion state: publish-needed'));
    ok(text.includes('deliverable_boundary: pass (reached)'));
  });

  it('blocks PR handling when validation, review, branch, or context criteria fail', async () => {
    const root = newTmp('runtime-footer-pr-block-');
    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      contextState: 'red',
      prCompletionBoundary: 'reached',
      prValidationState: 'failed',
      prReviewState: 'blocking',
      prBranchState: 'not-pushable',
    });

    strictEqual(report.pr_handling.recommendation, 'block');
    strictEqual(report.completion_state, 'blocked');
    ok(report.completion.next_action.includes('Resolve failed PR handling criteria'));
    strictEqual(report.pr_handling.should_ask_user, false);
    strictEqual(report.pr_handling.prompt, null);
    ok(report.pr_handling.criteria.some((criterion) => criterion.name === 'context_risk' && criterion.status === 'fail'));
    ok(report.pr_handling.criteria.some((criterion) => criterion.name === 'validation' && criterion.status === 'fail'));
  });

  it('defers PR handling when readiness evidence is incomplete', async () => {
    const root = newTmp('runtime-footer-pr-defer-');
    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      contextState: 'green',
      prHandling: true,
      prCompletionBoundary: 'reached',
      prValidationState: 'passed',
      prReviewState: 'unknown',
      prBranchState: 'pushable',
    });

    strictEqual(report.pr_handling.recommendation, 'defer');
    strictEqual(report.completion_state, 'review-needed');
    strictEqual(report.pr_handling.should_ask_user, false);
    ok(report.pr_handling.criteria.some((criterion) => criterion.name === 'blocking_reviews' && criterion.status === 'unknown'));
  });

  // ADR-0064 §Decision 5 retired runtime:cutover, and the footer's guidance for
  // its `record` command went with it. Each old flag is refused rather than
  // ignored, and a programmatic caller that still passes the old options gets
  // no cutover field or text.
  it('refuses the retired --cutover-* flags and renders no cutover record (ADR-0064)', async () => {
    for (const flag of ['--cutover-record', '--cutover-omcc-dev-active', '--cutover-omcc-dev-note', '--cutover-dogfood-date']) {
      throws(() => parseArgs(['render', flag, 'no']), { message: `Unknown argument: ${flag}` });
    }
    const root = newTmp('runtime-footer-retired-');
    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      completionState: 'next-work-available',
      cutoverRecord: true,
      cutoverOmccDevActive: 'no',
      cutoverDogfoodDate: '2026-05-16',
    });
    ok(!Object.hasOwn(report, 'cutover_record'), 'the report still carries a cutover_record field');
    const text = formatText(report);
    ok(text.includes('completion state: next-work-available'), 'the footer did not render');
    ok(!/cutover/i.test(text), 'the text footer still mentions cutover');
  });

  it('parses CLI arguments and rejects unsafe pointers or context ids', async () => {
    const opts = parseArgs([
      'render',
      '--repo-root',
      '/tmp/repo',
      '--format',
      'json',
      '--host',
      'neutral',
      '--context-state',
      'yellow',
      '--completion-state',
      'cleanup-needed',
      '--completion-reason',
      'Merged branch remains to clean up.',
      '--completion-next-action',
      'Delete merged local and remote branches.',
      '--consensus-run-id',
      'consensus-20260513T010000Z-abcdef',
      '--workflow-kind',
      'engineer',
      '--workflow-id',
      'engineer-1',
      '--artifact',
      'workflow:.claude/agentic-engineer/workflows/engineer-1.md',
      '--pr-handling',
      '--pr-completion-boundary',
      'reached',
      '--pr-validation-state',
      'passed',
      '--pr-review-state',
      'clear',
      '--pr-branch-state',
      'pushable',
      '--recommended-next-work',
      'Commit after review.',
    ]);
    strictEqual(opts.format, 'json');
    strictEqual(opts.host, 'neutral');
    strictEqual(opts.contextState, 'yellow');
    strictEqual(opts.completionState, 'cleanup-needed');
    strictEqual(opts.completionReason, 'Merged branch remains to clean up.');
    strictEqual(opts.completionNextAction, 'Delete merged local and remote branches.');
    strictEqual(opts.consensusRunId, 'consensus-20260513T010000Z-abcdef');
    strictEqual(opts.workflowKind, 'engineer');
    strictEqual(opts.prHandling, true);
    strictEqual(opts.prCompletionBoundary, 'reached');
    strictEqual(opts.prValidationState, 'passed');
    strictEqual(opts.prReviewState, 'clear');
    strictEqual(opts.prBranchState, 'pushable');

    throws(() => parseArgs(['render', '--context-latest', '--context-run-id', RUN_ID]), /Use either --context-run-id or --context-latest/);
    const latestOpenOpts = parseArgs(['render', '--consensus-latest-open']);
    strictEqual(latestOpenOpts.consensusLatestOpen, true);

    throws(() => parseArgs(['render', '--consensus-latest', '--consensus-run-id', CONSENSUS_RUN_ID]), /Use only one of --consensus-run-id, --consensus-latest, or --consensus-latest-open/);
    throws(() => parseArgs(['render', '--consensus-latest', '--consensus-latest-open']), /Use only one of --consensus-run-id, --consensus-latest, or --consensus-latest-open/);
    throws(() => parseArgs(['render', '--context-run-id', '../bad']), /Invalid --context-run-id/);
    throws(() => parseArgs(['render', '--consensus-run-id', '../bad']), /Invalid --consensus-run-id/);
    throws(() => parseArgs(['render', '--stale-after-hours', 'soon']), /non-negative integer/);
    throws(() => parseArgs(['render', '--context-state', 'orange']), /green, yellow, or red/);
    throws(() => parseArgs(['render', '--completion-state', 'done-ish']), /review-needed, publish-needed, cleanup-needed, next-work-available, blocked, or closed/);
    throws(() => parseArgs(['render', '--pr-completion-boundary', 'maybe']), /reached, not-reached, or unknown/);
    throws(() => parseArgs(['render', '--pr-validation-state', 'maybe']), /passed, waived, failed, not-run, or unknown/);
    throws(() => parseArgs(['render', '--pr-review-state', 'maybe']), /clear, blocking, or unknown/);
    throws(() => parseArgs(['render', '--pr-branch-state', 'maybe']), /pushable, not-pushable, or unknown/);
    throws(() => parseArgs(['render', '--artifact', 'bad\npath']), /single-line/);
    ok(formatText({ help: true }).includes('--consensus-latest-open'));

    const root = newTmp('runtime-footer-reject-');
    await rejectsAsync(
      runFooter({
        repoRoot: root,
        artifacts: [`bad:${resolve(root, '..', 'outside.md')}`],
      }),
      /escapes repo root/,
    );
  });

  it('the completion-state enum is closed at the six states', async () => {
    // Contract: parseArgs and resolveCompletion accept a --completion-state only
    // from VALID_COMPLETION_STATES, and the persona sidecars and the footer's
    // completion branches are written for these six — a seventh value is accepted
    // and rendered with no branch that handles it. The set is module-private, so
    // it is read from the source; the refusal above samples one outside value.
    const source = await readFile(new URL('../../plugins/runtime/scripts/footer.mjs', import.meta.url), 'utf8');
    const declared = source.match(/const VALID_COMPLETION_STATES = new Set\(\[([^\]]+)\]/);
    ok(declared, 'footer.mjs declares VALID_COMPLETION_STATES');
    const states = [...declared[1].matchAll(/'([a-z-]+)'/g)].map((m) => m[1]).sort();
    deepStrictEqual(states, ['blocked', 'cleanup-needed', 'closed', 'next-work-available', 'publish-needed', 'review-needed']);
    for (const state of states) {
      strictEqual(parseArgs(['render', '--completion-state', state]).completionState, state, `parseArgs accepts ${state}`);
    }
  });
});

describe('runtime footer session handoff (ADR-0031)', () => {
  const fullProjection = (overrides = {}) => ({
    workflow_kind: 'orchestrator',
    workflow_id: 'macro-x',
    workflow_path: '.agentic-plugins/state/orchestrator/workflows/macro-x.md',
    phase: 'phase-2-presented',
    next_action: 'dispatch the next subtask',
    archive_gate: 'not_terminal',
    routing_recommendation: '/orchestrator:next',
    ...overrides,
  });

  it('enriches the footer with the projection and session decision', async () => {
    const root = newTmp('runtime-footer-projection-');
    const projPath = join(root, 'proj.json');
    await writeFile(projPath, JSON.stringify(fullProjection()));
    const report = await runFooter({
      repoRoot: root,
      host: 'claude',
      contextState: 'red',
      workflowProjectionFile: projPath,
    });
    strictEqual(report.workflow.kind, 'orchestrator');
    strictEqual(report.workflow.archive_gate, 'not_terminal');
    strictEqual(report.session_handoff.recommended_session, 'fresh_or_resumed');
    strictEqual(report.session_handoff.routing_recommendation, '/orchestrator:next');
    strictEqual(report.session_handoff.next_command, '/orchestrator:next');
    const text = formatText(report);
    ok(text.includes('session handoff (continue-vs-fresh):'));
    ok(text.includes('workflow archive gate: not_terminal'));
    ok(text.includes('next command: /orchestrator:next'));
  });

  it('accepts founder and designer projections as first-class supported kinds (ADR-0043 §1)', async () => {
    for (const kind of ['founder', 'designer']) {
      const root = newTmp(`runtime-footer-${kind}-`);
      const projPath = join(root, 'proj.json');
      await writeFile(projPath, JSON.stringify(fullProjection({ workflow_kind: kind })));
      const report = await runFooter({
        repoRoot: root,
        host: 'claude',
        contextState: 'yellow',
        workflowProjectionFile: projPath,
      });
      strictEqual(report.projection_error, undefined, `${kind} must load without a projection error`);
      strictEqual(report.workflow.kind, kind);
      strictEqual(report.workflow.archive_gate, 'not_terminal');
      strictEqual('unsupported_workflow_kind' in report.session_handoff, false,
        `${kind} must not be reported as an unsupported kind`);
    }
  });

  it('reports an honest unsupported workflow_kind in the footer instead of no-active-workflow (runtime-unsupported-kind)', async () => {
    const root = newTmp('runtime-footer-unsupported-');
    const projPath = join(root, 'image.json');
    // The genuinely unsupported fixture is `image` (lean L2 with no workflow
    // state machine — ADR-0037): the degradation path outlived the
    // founder/designer enablement (ADR-0043 §1), and the footer must keep
    // reporting it honestly, not silently drop to the no-active-workflow
    // (absent) path.
    await writeFile(projPath, JSON.stringify(fullProjection({ workflow_kind: 'image', routing_recommendation: '/image:frame' })));
    const report = await runFooter({
      repoRoot: root,
      host: 'claude',
      contextState: 'yellow',
      workflowProjectionFile: projPath,
    });
    strictEqual(report.session_handoff.archive_gate, 'unsupported_kind');
    strictEqual(report.session_handoff.unsupported_workflow_kind, 'image');
    ok(report.projection_error, 'the projection rejection is still surfaced');
    const text = formatText(report);
    ok(text.includes('unsupported workflow kind: image'), 'footer text names the unsupported kind');
    ok(/enablement out of scope/.test(text), 'footer text records the enablement boundary');
  });

  it('degrades to per-field workflow flags and omits session_handoff without a projection', async () => {
    const root = newTmp('runtime-footer-noproj-');
    const report = await runFooter({
      repoRoot: root,
      host: 'claude',
      contextState: 'yellow',
      workflowKind: 'engineer',
      workflowId: 'w1',
    });
    strictEqual(report.workflow.kind, 'engineer');
    strictEqual('session_handoff' in report, false);
    strictEqual('archive_gate' in report.workflow, false);
  });

  it('degrades cleanly on a malformed projection and ignores legacy workflow flags', async () => {
    const root = newTmp('runtime-footer-badproj-');
    const badPath = join(root, 'bad.json');
    await writeFile(badPath, '{ not valid json');
    const report = await runFooter({
      repoRoot: root,
      host: 'claude',
      contextState: 'yellow',
      workflowProjectionFile: badPath,
      // legacy flags must NOT leak through once the projection model was opted into.
      workflowKind: 'engineer',
      workflowId: 'should-not-appear',
    });
    ok(report.projection_error);
    strictEqual(report.session_handoff.archive_gate, 'absent');
    strictEqual(report.workflow.kind, null);
    strictEqual(report.workflow.id, null);
  });

  it('rejects a projection with missing required fields (bounded schema)', async () => {
    const root = newTmp('runtime-footer-incomplete-');
    const badPath = join(root, 'incomplete.json');
    const incomplete = fullProjection();
    delete incomplete.phase;
    await writeFile(badPath, JSON.stringify(incomplete));
    const report = await runFooter({
      repoRoot: root,
      host: 'claude',
      contextState: 'yellow',
      workflowProjectionFile: badPath,
    });
    ok(/phase/.test(report.projection_error));
    strictEqual(report.workflow.kind, null);
  });

  // C16 — the next-session action and the recommended session come from one
  // decision when a valid projection is supplied: the two lines are asserted
  // together for each recommended_session value.
  const CONTINUE_ACTION = 'Continue in the current or a resumed session, as the session handoff recommends; keep artifact pointers available.';
  const FRESH_ACTION = 'Start a fresh or resumed session, as the session handoff recommends, before substantial follow-up work.';

  it('derives the next-session action from the projection\'s recommended session (C16)', async () => {
    const cases = [
      { risk: 'yellow', gate: 'not_terminal', session: 'current_or_resumed', action: CONTINUE_ACTION },
      { risk: 'yellow', gate: 'ready_to_archive', session: 'fresh_or_resumed', action: FRESH_ACTION },
      { risk: 'green', gate: 'ready_to_archive', session: 'current_or_resumed', action: CONTINUE_ACTION },
      { risk: 'red', gate: 'not_terminal', session: 'fresh_or_resumed', action: FRESH_ACTION },
    ];
    for (const { risk, gate, session, action } of cases) {
      const root = newTmp('runtime-footer-c16-');
      const projPath = join(root, 'proj.json');
      await writeFile(projPath, JSON.stringify(fullProjection({ archive_gate: gate })));
      const report = await runFooter({
        repoRoot: root,
        host: 'claude',
        contextState: risk,
        workflowProjectionFile: projPath,
      });
      const label = `${risk} + ${gate}`;
      strictEqual(report.session_handoff.recommended_session, session, label);
      strictEqual(report.next_session.action, action, label);
      const text = formatText(report);
      ok(text.includes(`- recommended session: ${session}\n`), label);
      ok(text.includes(`next-session action: ${action}\n`), label);
    }
  });

  it('lets a valid projection outrank a stored context next-session action, and nothing else (C16)', async () => {
    const root = newTmp('runtime-footer-c16-stored-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T01:00:00.000Z'),
      summary: 'stored handoff',
      risk: 'yellow',
      nextAction: 'Stored caller-authored action.',
    });
    const projPath = join(root, 'proj.json');
    await writeFile(projPath, JSON.stringify(fullProjection({ archive_gate: 'not_terminal' })));
    const base = { repoRoot: root, host: 'claude', contextRunId: RUN_ID };

    const projected = await runFooter({ ...base, workflowProjectionFile: projPath });
    strictEqual(projected.session_handoff.recommended_session, 'current_or_resumed');
    strictEqual(projected.next_session.action, CONTINUE_ACTION);

    // Without a projection, or with one that was rejected, the stored action stands.
    strictEqual((await runFooter(base)).next_session.action, 'Stored caller-authored action.');
    const badPath = join(root, 'bad.json');
    await writeFile(badPath, '{ not valid json');
    const rejected = await runFooter({ ...base, workflowProjectionFile: badPath });
    ok(rejected.projection_error);
    strictEqual(rejected.next_session.action, 'Stored caller-authored action.');

    // An explicit action and a closed completion state still come first.
    strictEqual((await runFooter({ ...base, workflowProjectionFile: projPath, nextSessionAction: 'Explicit action.' })).next_session.action,
      'Explicit action.');
    strictEqual((await runFooter({ ...base, workflowProjectionFile: projPath, completionState: 'closed' })).next_session.action,
      'No next session is required from this footer evidence.');
    strictEqual((await runFooter({ ...base, workflowProjectionFile: projPath, completionState: 'closed', nextSessionAction: 'Explicit action.' })).next_session.action,
      'Explicit action.', 'an explicit action outranks a closed completion state');
  });

  // C6 — the session-handoff envelope the persona and orchestrator scripts
  // print ({projection, status, routing, gate_failures}) is accepted as is.
  it('accepts the session-handoff envelope and validates its nested projection (C6)', async () => {
    const root = newTmp('runtime-footer-c6-');
    const okPath = join(root, 'envelope.json');
    await writeFile(okPath, JSON.stringify({
      projection: fullProjection({ archive_gate: 'ready_to_archive' }),
      status: 'ok',
      routing: '/orchestrator:next',
      gate_failures: [],
    }));
    const accepted = await runFooter({ repoRoot: root, host: 'claude', contextState: 'yellow', workflowProjectionFile: okPath });
    strictEqual(accepted.projection_error, undefined);
    strictEqual(accepted.workflow.kind, 'orchestrator');
    strictEqual(accepted.session_handoff.archive_gate, 'ready_to_archive');
    strictEqual(accepted.session_handoff.recommended_session, 'fresh_or_resumed');
    strictEqual(accepted.next_session.action, FRESH_ACTION);

    const noneJson = join(root, 'none.json');
    await writeFile(noneJson, JSON.stringify({ projection: null, status: 'no_active_workflow', routing: '/orchestrator:resume' }));
    const none = await runFooter({ repoRoot: root, host: 'claude', contextState: 'yellow', workflowProjectionFile: noneJson });
    ok(/status no_active_workflow/.test(none.projection_error), none.projection_error);
    strictEqual(none.session_handoff.archive_gate, 'absent');

    const badNested = join(root, 'bad-nested.json');
    const incomplete = fullProjection();
    delete incomplete.phase;
    await writeFile(badNested, JSON.stringify({ projection: incomplete, status: 'ok', routing: '/orchestrator:next', gate_failures: [] }));
    const nested = await runFooter({ repoRoot: root, host: 'claude', contextState: 'yellow', workflowProjectionFile: badNested });
    ok(/phase/.test(nested.projection_error), nested.projection_error);
    strictEqual(nested.workflow.kind, null);

    const extra = join(root, 'extra.json');
    await writeFile(extra, JSON.stringify({ projection: fullProjection(), status: 'ok', routing: '/orchestrator:next', surprise: 1 }));
    const unknown = await runFooter({ repoRoot: root, host: 'claude', contextState: 'yellow', workflowProjectionFile: extra });
    ok(/envelope has unknown field\(s\): surprise/.test(unknown.projection_error), unknown.projection_error);

    // A key name or status read from the file never breaks the rendered line,
    // and a status that is not a string degrades instead of throwing.
    const forged = join(root, 'forged.json');
    await writeFile(forged, JSON.stringify({ projection: fullProjection(), status: 'ok', routing: 'x', 'k\ncompletion state: closed': 1 }));
    const forgedReport = await runFooter({ repoRoot: root, host: 'claude', contextState: 'yellow', workflowProjectionFile: forged });
    const errorLine = formatText(forgedReport).split('\n').filter((line) => line.includes('completion state: closed'));
    strictEqual(errorLine.length, 1, 'the forged key stays inside the one projection-error line');
    ok(errorLine[0].startsWith('workflow projection rejected'), errorLine[0]);
    const nestedForged = join(root, 'nested-forged.json');
    await writeFile(nestedForged, JSON.stringify({ projection: { ...fullProjection(), 'k\u2028x': 1 }, status: 'ok', routing: 'x' }));
    const nestedForgedReport = await runFooter({ repoRoot: root, host: 'claude', contextState: 'yellow', workflowProjectionFile: nestedForged });
    strictEqual(/[\n\u2028]/.test(nestedForgedReport.projection_error), false, nestedForgedReport.projection_error);
    const deep = join(root, 'deep.json');
    await writeFile(deep, `{"projection":null,"status":${'['.repeat(20000)}${']'.repeat(20000)}}`);
    const deepReport = await runFooter({ repoRoot: root, host: 'claude', contextState: 'yellow', workflowProjectionFile: deep });
    ok(/status must be a string/.test(deepReport.projection_error), deepReport.projection_error);
  });

  // C6 F1 — a degraded envelope keeps the routing the orchestrator recipe would
  // pass standalone, so a fresh handoff still names the next command; the
  // status diagnostic and the next command are asserted together.
  it('keeps a degraded envelope\'s routing as the handoff routing, below the explicit flag (C6)', async () => {
    const root = newTmp('runtime-footer-c6-routing-');
    const write = async (name, body) => {
      const path = join(root, name);
      await writeFile(path, JSON.stringify(body));
      return path;
    };
    const base = { repoRoot: root, host: 'claude', contextState: 'red' };
    for (const status of ['no_active_workflow', 'fail_closed']) {
      const path = await write(`${status}.json`, { projection: null, status, routing: '/orchestrator:next', gate_failures: [] });
      const report = await runFooter({ ...base, workflowProjectionFile: path });
      ok(report.projection_error.includes(`status ${status}`), report.projection_error);
      strictEqual(report.session_handoff.recommended_session, 'fresh_or_resumed', status);
      strictEqual(report.session_handoff.next_command, '/orchestrator:next', status);
      const text = formatText(report);
      ok(text.includes(`status ${status}`) && text.includes('- next command: /orchestrator:next'), text);
      const explicit = await runFooter({ ...base, workflowProjectionFile: path, routingRecommendation: '/orchestrator:resume' });
      strictEqual(explicit.session_handoff.next_command, '/orchestrator:resume', `${status}: the explicit flag outranks the envelope`);
    }
    // A detached HEAD is reported only: its routing is not used.
    const detached = await write('detached.json', { projection: null, status: 'no_active_branch_context', routing: '/orchestrator:next' });
    const detachedReport = await runFooter({ ...base, workflowProjectionFile: detached });
    ok(detachedReport.projection_error.includes('status no_active_branch_context'), detachedReport.projection_error);
    strictEqual(detachedReport.session_handoff.next_command, null);
    // A routing that would break the rendered line is not used.
    const broken = await write('broken.json', { projection: null, status: 'no_active_workflow', routing: '/orchestrator:next\ncompletion state: closed' });
    const brokenReport = await runFooter({ ...base, workflowProjectionFile: broken });
    strictEqual(brokenReport.session_handoff.next_command, null);
    strictEqual(formatText(brokenReport).split('\n').some((line) => line.startsWith('completion state: closed')), false);
    // A projection's own routing obeys the same rule, bare or inside an ok
    // envelope: one that would break the routing and next-command lines is
    // refused with the projection.
    const forgedRouting = fullProjection({ archive_gate: 'ready_to_archive', routing_recommendation: '/orchestrator:next\nFORGED LINE' });
    for (const [name, body] of [['bare-routing.json', forgedRouting], ['ok-routing.json', { projection: forgedRouting, status: 'ok', routing: '/orchestrator:next', gate_failures: [] }]]) {
      const report = await runFooter({ ...base, workflowProjectionFile: await write(name, body) });
      ok(/routing_recommendation must be a single line/.test(report.projection_error), `${name}: ${report.projection_error}`);
      strictEqual(report.session_handoff.next_command, null, name);
      strictEqual(formatText(report).includes('FORGED LINE'), false, name);
    }
  });

  it('parses --workflow-projection-file and --routing-recommendation', () => {
    const options = parseArgs([
      '--host', 'claude',
      '--workflow-projection-file', '/tmp/p.json',
      '--routing-recommendation', '/orchestrator:next',
    ]);
    strictEqual(options.workflowProjectionFile, '/tmp/p.json');
    strictEqual(options.routingRecommendation, '/orchestrator:next');
  });
});

// ADR-0039 follow-up — persona colon-commands (engineer:/orchestrator:/founder:/
// designer:/image:) must render host-correct on every advisory command surface,
// exactly like runtime: commands. The projection produces host-neutral data with
// Claude-shaped routing (/engineer:resume); the RENDER host decides the prefix.
// designer joined the localization set via ADR-0043 §1 (latent-omission fix).
describe('runtime footer persona command host-localization', () => {
  const personaProjection = (overrides = {}) => ({
    workflow_kind: 'engineer',
    workflow_id: 'w-1',
    workflow_path: 'wf/w-1.md',
    phase: 'summary-complete',
    next_action: 'Address findings via /engineer:refine before archiving',
    archive_gate: 'not_terminal',
    routing_recommendation: '/engineer:resume',
    ...overrides,
  });

  const renderWith = async (host, overrides = {}, options = {}) => {
    const root = newTmp('runtime-footer-persona-');
    const projPath = join(root, 'proj.json');
    await writeFile(projPath, JSON.stringify(personaProjection(overrides)));
    return runFooter({
      repoRoot: root,
      host,
      contextState: 'red', // red → fresh_or_resumed → next_command is populated
      workflowProjectionFile: projPath,
      ...options,
    });
  };

  it('rewrites Claude-shaped persona routing to $ for a codex render (report + text)', async () => {
    const report = await renderWith('codex');
    strictEqual(report.session_handoff.routing_recommendation, '$engineer:resume');
    strictEqual(report.session_handoff.next_command, '$engineer:resume');
    strictEqual(report.session_handoff.workflow.next_action, 'Address findings via $engineer:refine before archiving');
    strictEqual(report.workflow.routing_recommendation, '$engineer:resume');
    strictEqual(report.workflow.next_action, 'Address findings via $engineer:refine before archiving');
    const text = formatText(report);
    ok(text.includes('- routing: $engineer:resume'));
    ok(text.includes('- next command: $engineer:resume'));
    ok(!text.includes('/engineer:resume'), 'no Claude-shaped persona command may survive a codex render');
  });

  it('rewrites Codex-shaped routing back to / for a claude render (cross-host symmetry)', async () => {
    const report = await renderWith('claude', {
      workflow_kind: 'orchestrator',
      routing_recommendation: '$orchestrator:resume',
      next_action: 'Dispatch via $orchestrator:next',
    });
    strictEqual(report.session_handoff.routing_recommendation, '/orchestrator:resume');
    strictEqual(report.session_handoff.next_command, '/orchestrator:resume');
    strictEqual(report.workflow.next_action, 'Dispatch via /orchestrator:next');
  });

  it('keeps a neutral render untouched (existing behavior preserved)', async () => {
    const report = await renderWith('neutral');
    strictEqual(report.session_handoff.routing_recommendation, '/engineer:resume');
    strictEqual(report.session_handoff.next_command, '/engineer:resume');
    strictEqual(report.workflow.next_action, 'Address findings via /engineer:refine before archiving');
  });

  it('localizes designer routing on a supported-kind projection (ADR-0043 §1 latent-omission regression)', async () => {
    // Before ADR-0043, PLUGIN_COMMAND_RE omitted designer:, so a
    // /designer:<verb> command flowing through a footer survived a codex
    // render un-rewritten. Pin the fix on the now-supported designer kind.
    const report = await renderWith('codex', {
      workflow_kind: 'designer',
      routing_recommendation: '/designer:resume',
      next_action: 'Re-critique via /designer:critique before archiving',
    });
    strictEqual('unsupported_workflow_kind' in report.session_handoff, false);
    strictEqual(report.session_handoff.routing_recommendation, '$designer:resume');
    strictEqual(report.session_handoff.next_command, '$designer:resume');
    strictEqual(report.workflow.next_action, 'Re-critique via $designer:critique before archiving');
  });

  it('localizes the routing surviving an unsupported-kind projection (image)', async () => {
    const report = await renderWith('codex', {
      workflow_kind: 'image',
      routing_recommendation: '/image:frame',
    });
    strictEqual(report.session_handoff.unsupported_workflow_kind, 'image');
    strictEqual(report.session_handoff.routing_recommendation, '$image:frame');
    strictEqual(report.session_handoff.next_command, '$image:frame');
  });

  it('localizes every PLUGIN_COMMAND_RE member (table-driven omission guard)', async () => {
    // The designer omission fixed by ADR-0043 §1 was exactly this failure
    // mode: a plugin with a command surface missing from the regex. Drive
    // every member through the render path so the next omission cannot land
    // without failing here.
    const commands = ['runtime', 'engineer', 'orchestrator', 'founder', 'designer', 'image'];
    const root = newTmp('runtime-footer-persona-table-');
    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      contextState: 'green',
      recommendedNextWork: commands.map((name) => `/${name}:x`).join(' '),
    });
    strictEqual(
      report.recommended_next_work,
      commands.map((name) => `$${name}:x`).join(' '),
    );
  });

  it('localizes recommended-next-work and the completion next action (sidecar path)', async () => {
    const root = newTmp('runtime-footer-persona-rnw-');
    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      contextState: 'green',
      recommendedNextWork: 'Run /engineer:refine then runtime:doctor, /designer:critique and image:compose',
    });
    strictEqual(
      report.recommended_next_work,
      'Run $engineer:refine then $runtime:doctor, $designer:critique and $image:compose',
    );
    strictEqual(
      report.completion.next_action,
      'Run $engineer:refine then $runtime:doctor, $designer:critique and $image:compose',
    );
  });

  it('does not rewrite path-like text and is idempotent on already-localized commands', async () => {
    const root = newTmp('runtime-footer-persona-safe-');
    const report = await runFooter({
      repoRoot: root,
      host: 'codex',
      contextState: 'green',
      recommendedNextWork: 'See plugins/runtime/scripts and a/engineer:x then $engineer:resume',
    });
    strictEqual(
      report.recommended_next_work,
      'See plugins/runtime/scripts and a/engineer:x then $engineer:resume',
    );
  });
});

async function rejectsAsync(promise, pattern) {
  try {
    await promise;
  } catch (error) {
    ok(pattern.test(error.message), `expected ${error.message} to match ${pattern}`);
    return;
  }
  throw new Error('Expected promise to reject');
}

// ADR-0074 Decision 6, item 5 — the footer renders a version-2 projection's
// next_step_session in place of recommended_session's two values, and its
// next-session action follows it; a projection without it renders as today.
describe('runtime footer projection version 2 (ADR-0074 D6.5)', () => {
  const v1 = (overrides = {}) => ({
    workflow_kind: 'engineer',
    workflow_id: 'w1',
    workflow_path: '.agentic-plugins/state/engineer/workflows/w1.md',
    phase: 'phase-2-presented',
    next_action: 'critique',
    archive_gate: 'ready_to_archive',
    routing_recommendation: '/engineer:resume',
    ...overrides,
  });
  const v2 = (overrides = {}) => v1({ projection_version: 2, ...overrides });
  const write = async (root, name, body) => {
    const path = join(root, name);
    await writeFile(path, typeof body === 'string' ? body : JSON.stringify(body));
    return path;
  };
  const EITHER_ACTION = 'Continue here, or in a new session: every input the next step reads is in files; in the new session, follow the workflow\'s route (/engineer:resume) and it resumes.';
  const NEW_ACTION = 'Start a new session for the next step, as the workflow records; in the new session, follow the workflow\'s route (/engineer:resume) and it resumes.';

  it('renders the projected value and an action that follows it, where the matrix would differ', async () => {
    const root = newTmp('runtime-footer-v2-');
    // yellow (the conservative fallback) + ready_to_archive: the matrix says fresh.
    const either = await runFooter({ repoRoot: root, host: 'claude', workflowProjectionFile: await write(root, 'either.json', v2({ next_step_session: 'either' })) });
    strictEqual(either.projection_error, undefined);
    strictEqual(either.session_handoff.next_step_session, 'either');
    strictEqual(either.session_handoff.recommended_session, 'current_or_resumed');
    strictEqual(either.next_session.action, EITHER_ACTION);
    let text = formatText(either);
    ok(text.includes('- next-step session: either\n'), text);
    strictEqual(text.includes('- recommended session:'), false);
    ok(text.includes(`next-session action: ${EITHER_ACTION}\n`), text);
    // ADR-0074 Decision 6, item 5 — a later proposal computed in this session governs.
    ok(text.includes(`- ${PROJECTED_SESSION_NOTE}\n`), text);

    // green + new: the matrix says current.
    const fresh = await runFooter({ repoRoot: root, host: 'claude', contextState: 'green', workflowProjectionFile: await write(root, 'new.json', v2({ next_step_session: 'new', archive_gate: 'not_terminal' })) });
    strictEqual(fresh.session_handoff.next_step_session, 'new');
    strictEqual(fresh.session_handoff.recommended_session, 'fresh_or_resumed');
    strictEqual(fresh.next_session.action, NEW_ACTION);
    ok(formatText(fresh).includes('- next-step session: new\n'));
  });

  it('lets only a measured red reading outrank either, and says so', async () => {
    const root = newTmp('runtime-footer-v2-red-');
    const path = await write(root, 'either.json', v2({ next_step_session: 'either' }));
    const declared = await runFooter({ repoRoot: root, host: 'claude', contextState: 'red', workflowProjectionFile: path });
    strictEqual(declared.session_handoff.next_step_session, 'either', 'a declared red is no measurement');
    strictEqual(declared.next_session.action, EITHER_ACTION);
    const measured = await runFooter({ repoRoot: root, host: 'claude', contextState: 'red', contextStateSource: 'measured', workflowProjectionFile: path });
    strictEqual(measured.session_handoff.next_step_session, 'new');
    strictEqual(measured.session_handoff.next_step_session_source, 'measured_context');
    strictEqual(measured.next_session.action,
      'Start a new session for the next step: context use was measured red in this session; in the new session, follow the workflow\'s route (/engineer:resume) and it resumes.');
    ok(formatText(measured).includes('- next-step session: new (measured context use; the workflow records either)\n'));
    strictEqual(formatText(measured).includes(PROJECTED_SESSION_NOTE), false, 'a reading measured here is no record for any session');
  });

  it('never lets a red recorded in a stored capture outrank either: it was read in another session', async () => {
    const root = newTmp('runtime-footer-v2-stored-red-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T01:00:00.000Z'),
      summary: 'stored red',
      risk: 'red',
    });
    const report = await runFooter({ repoRoot: root, host: 'claude', contextRunId: RUN_ID, workflowProjectionFile: await write(root, 'either.json', v2({ next_step_session: 'either' })) });
    strictEqual(report.context_state, 'red', 'the stored reading is read');
    strictEqual(report.context_state_measurement, 'unknown');
    strictEqual(report.session_handoff.next_step_session, 'either');
    strictEqual(report.session_handoff.next_step_session_source, 'projection');
    strictEqual(report.next_session.action, EITHER_ACTION);
  });

  it('localizes the route the action quotes for the host, as the handoff\'s own command', async () => {
    const root = newTmp('runtime-footer-v2-codex-');
    const report = await runFooter({ repoRoot: root, host: 'codex', workflowProjectionFile: await write(root, 'either.json', v2({ next_step_session: 'either' })) });
    strictEqual(report.session_handoff.next_command, '$engineer:resume');
    strictEqual(report.next_session.action,
      'Continue here, or in a new session: every input the next step reads is in files; in the new session, follow the workflow\'s route ($engineer:resume) and it resumes.');
    strictEqual(report.next_session.action.includes('/engineer:resume'), false);
  });

  it('renders unversioned, explicit version 1 and fieldless version 2 identically', async () => {
    const root = newTmp('runtime-footer-v2-same-');
    const render = async (name, body) => runFooter({ repoRoot: root, host: 'claude', contextState: 'yellow', workflowProjectionFile: await write(root, name, body) });
    const plain = await render('v1.json', v1());
    const explicit = await render('v1-explicit.json', v1({ projection_version: 1 }));
    const fieldless = await render('v2.json', v2());
    deepStrictEqual(explicit, plain);
    deepStrictEqual(fieldless, plain);
    deepStrictEqual(formatText(fieldless), formatText(plain));
    ok(formatText(plain).includes('- recommended session: fresh_or_resumed\n'));
    strictEqual(formatText(plain).includes(PROJECTED_SESSION_NOTE), false, 'no projected session, no note');
  });

  it('keeps an explicit action and a closed completion first, and the stored action under a refused projection', async () => {
    const root = newTmp('runtime-footer-v2-precedence-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T01:00:00.000Z'),
      summary: 'stored handoff',
      risk: 'yellow',
      nextAction: 'Stored caller-authored action.',
    });
    const base = { repoRoot: root, host: 'claude', contextRunId: RUN_ID };
    const path = await write(root, 'either.json', v2({ next_step_session: 'either' }));
    strictEqual((await runFooter({ ...base, workflowProjectionFile: path })).next_session.action, EITHER_ACTION);
    strictEqual((await runFooter({ ...base, workflowProjectionFile: path, nextSessionAction: 'Explicit action.' })).next_session.action, 'Explicit action.');
    strictEqual((await runFooter({ ...base, workflowProjectionFile: path, completionState: 'closed' })).next_session.action,
      'No next session is required from this footer evidence.');
    // A future version, bare or in an ok envelope, is refused: the stored action stands.
    for (const body of [v1({ projection_version: 3 }), { projection: v2({ next_step_session: 'same' }), status: 'ok', routing: '/engineer:resume', gate_failures: [] }]) {
      const refused = await runFooter({ ...base, workflowProjectionFile: await write(root, 'refused.json', body) });
      ok(refused.projection_error, JSON.stringify(body));
      strictEqual(refused.next_session.action, 'Stored caller-authored action.');
      strictEqual(formatText(refused).includes('next-step session'), false);
    }
  });
});
