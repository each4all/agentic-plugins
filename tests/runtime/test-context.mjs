import { describe, it } from 'node:test';
import { deepStrictEqual, ok, strictEqual, throws, rejects } from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  buildHandoffGuidance,
  guidanceSessionNote,
  evaluateSessionHandoff,
  formatText,
  normalizeProjection,
  parseArgs,
  runContext,
} from '../../plugins/runtime/scripts/context.mjs';
import { fileTmpDirs } from '../_tmp.mjs';

// Every temporary directory below is removed when the file's tests end, on
// failure too (tests/_tmp.mjs).
const newTmp = fileTmpDirs();

const RUN_ID = 'context-20260513T000000Z-abcdef';
const LATER_RUN_ID = 'context-20260513T020000Z-fedcba';

describe('runtime context', () => {
  it('captures a bounded context artifact without mutating host session state', async () => {
    const root = newTmp('runtime-context-capture-');
    const report = await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:00:00.000Z'),
      summary: 'Context summary for the runtime context hygiene MVP.',
      risk: 'yellow',
      riskReason: 'Large follow-up work should start from an artifact pointer.',
      artifacts: ['readiness:.agentic-plugins/runs/doctor/latest.json'],
      nextAction: 'Start a fresh session before expanding runtime automation.',
      nextSessionPrompt: 'Continue from the runtime context artifact and keep scope bounded.',
    });

    strictEqual(report.command, 'capture');
    strictEqual(report.run_id, RUN_ID);
    strictEqual(report.risk_level, 'yellow');
    strictEqual(report.context_summary, 'Context summary for the runtime context hygiene MVP.');
    strictEqual(report.next_session.recommended_action, 'Start a fresh session before expanding runtime automation.');
    strictEqual(report.next_session.commands.claude, `/runtime:context status --run-id ${RUN_ID}`);
    strictEqual(report.next_session.commands.codex, `$runtime:context status --run-id ${RUN_ID}`);
    strictEqual(report.next_session.commands.neutral, `runtime:context status --run-id ${RUN_ID}`);
    ok(report.artifacts.some((artifact) => artifact.kind === 'readiness' && artifact.pointer === '.agentic-plugins/runs/doctor/latest.json'));
    ok(report.limits.some((limit) => /does not mutate host session context/i.test(limit)));

    const artifact = await readJson(join(root, '.agentic-plugins', 'runs', 'context', RUN_ID, 'context.json'));
    strictEqual(artifact.schema_version, 'runtime-context-artifact-1.0');
    strictEqual(artifact.context.risk_level, 'yellow');
    strictEqual(artifact.next_session.prompt_pointer, `.agentic-plugins/runs/context/${RUN_ID}/next-session-prompt.md`);
    strictEqual(artifact.next_session.commands.claude, `/runtime:context status --run-id ${RUN_ID}`);
    strictEqual(artifact.next_session.commands.codex, `$runtime:context status --run-id ${RUN_ID}`);

    const prompt = await readFile(join(root, artifact.next_session.prompt_pointer), 'utf8');
    strictEqual(prompt, 'Continue from the runtime context artifact and keep scope bounded.\n');
    ok(formatText(report).includes('context summary:'));
    ok(formatText(report).includes('recommended next action: Start a fresh session'));
    ok(formatText(report).includes(`- codex: $runtime:context status --run-id ${RUN_ID}`));
  });

  it('generates a next-session prompt and status report from the stored artifact', async () => {
    const root = newTmp('runtime-context-status-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:00:00.000Z'),
      summary: 'Use this context artifact for the next runtime PR.',
      risk: 'red',
      artifacts: ['consensus:.agentic-plugins/runs/consensus/run/consensus.json'],
    });

    const report = await runContext({
      command: 'status',
      repoRoot: root,
      runId: RUN_ID,
    });

    strictEqual(report.command, 'status');
    strictEqual(report.risk_level, 'red');
    strictEqual(report.next_session.commands.claude, `/runtime:context status --run-id ${RUN_ID}`);
    strictEqual(report.next_session.commands.codex, `$runtime:context status --run-id ${RUN_ID}`);
    ok(report.next_session.prompt_preview.includes('Use this context artifact for the next runtime PR.'));
    ok(report.next_session.prompt_preview.includes('Host handoff commands:'));
    ok(report.next_session.prompt_preview.includes(`Codex: $runtime:context status --run-id ${RUN_ID}`));
    ok(report.artifacts.some((artifact) => artifact.kind === 'consensus'));
    ok(!JSON.stringify(report).includes('RAW PEER OUTPUT'));
  });

  it('finds the latest context artifact and reports stale handoff status', async () => {
    const root = newTmp('runtime-context-latest-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:00:00.000Z'),
      summary: 'Older runtime handoff.',
      risk: 'green',
    });
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: LATER_RUN_ID,
      now: new Date('2026-05-13T02:00:00.000Z'),
      summary: 'Latest runtime handoff.',
      risk: 'yellow',
    });

    const report = await runContext({
      command: 'status',
      repoRoot: root,
      latest: true,
      now: new Date('2026-05-13T04:00:00.000Z'),
      staleAfterMs: 60 * 60 * 1000,
    });

    strictEqual(report.run_id, LATER_RUN_ID);
    strictEqual(report.context_summary, 'Latest runtime handoff.');
    strictEqual(report.handoff.mode, 'latest');
    strictEqual(report.handoff.latest, true);
    strictEqual(report.handoff.age_minutes, 120);
    strictEqual(report.handoff.stale, true);
    strictEqual(report.handoff.guidance.state, 'capture_new_context');
    strictEqual(report.handoff.guidance.reason, 'handoff artifact age exceeds the configured stale threshold');
    ok(report.handoff.guidance.recommended_action.includes('Capture a new runtime:context artifact'));
    ok(formatText(report).includes('handoff lookup:'));
    ok(formatText(report).includes('handoff guidance: capture_new_context'));
  });

  it('reports source-stale handoffs when the current git commit moved after capture', async () => {
    const root = newTmp('runtime-context-source-stale-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:00:00.000Z'),
      summary: 'Context from the previous runtime release.',
      risk: 'yellow',
      sourceSnapshot: {
        status: 'observed',
        kind: 'git',
        commit: '1111111111111111111111111111111111111111',
        branch: 'main',
        dirty: false,
      },
    });

    const report = await runContext({
      command: 'status',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:30:00.000Z'),
      currentSourceSnapshot: {
        status: 'observed',
        kind: 'git',
        commit: '2222222222222222222222222222222222222222',
        branch: 'main',
        dirty: false,
      },
    });

    strictEqual(report.source_snapshot.commit, '1111111111111111111111111111111111111111');
    strictEqual(report.handoff.source_freshness.status, 'stale');
    strictEqual(report.handoff.source_freshness.artifact_commit, '1111111111111111111111111111111111111111');
    strictEqual(report.handoff.source_freshness.current_commit, '2222222222222222222222222222222222222222');
    strictEqual(report.handoff.source_freshness.reason, 'current git commit differs from the context artifact commit');
    strictEqual(report.handoff.guidance.state, 'capture_new_context');
    strictEqual(report.handoff.guidance.recommended_session, 'fresh_or_resumed');
    ok(report.handoff.guidance.recommended_action.includes('Capture a new runtime:context artifact'));
    ok(report.handoff.guidance.commands.some((command) => command.includes('runtime:context capture')));
    ok(formatText(report).includes('source freshness:'));
    ok(formatText(report).includes('- source status: stale'));
    ok(formatText(report).includes('handoff guidance: capture_new_context'));
  });

  it('does not treat dirty-captured handoffs as source-verified when the commit still matches', async () => {
    const root = newTmp('runtime-context-dirty-artifact-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:00:00.000Z'),
      summary: 'Context captured while source had uncommitted runtime edits.',
      risk: 'yellow',
      sourceSnapshot: {
        status: 'observed',
        kind: 'git',
        commit: '3333333333333333333333333333333333333333',
        branch: 'main',
        dirty: true,
      },
    });

    const report = await runContext({
      command: 'status',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:15:00.000Z'),
      currentSourceSnapshot: {
        status: 'observed',
        kind: 'git',
        commit: '3333333333333333333333333333333333333333',
        branch: 'main',
        dirty: false,
      },
    });

    strictEqual(report.handoff.source_freshness.status, 'dirty_artifact');
    strictEqual(report.handoff.source_freshness.artifact_dirty, true);
    strictEqual(report.handoff.source_freshness.current_dirty, false);
    strictEqual(report.handoff.guidance.state, 'capture_after_source_settled');
    strictEqual(report.handoff.guidance.recommended_session, 'fresh_or_resumed');
    ok(report.handoff.guidance.reason.includes('captured from a dirty worktree'));
    ok(report.handoff.guidance.recommended_action.includes('Capture a new runtime:context artifact'));
    ok(formatText(report).includes('- source status: dirty_artifact'));
    ok(formatText(report).includes('handoff guidance: capture_after_source_settled'));
  });

  it('checks explicit context budget without creating artifacts', async () => {
    const root = newTmp('runtime-context-check-');
    const report = await runContext({
      command: 'check',
      repoRoot: root,
      tokenBudget: 100000,
      usedTokens: 82000,
    });

    strictEqual(report.command, 'check');
    strictEqual(report.read_only, true);
    strictEqual(report.risk_level, 'yellow');
    strictEqual(report.context_budget.status, 'observed');
    strictEqual(report.context_budget.used_percent, 82);
    strictEqual(report.context_budget.remaining_tokens, 18000);
    ok(report.next_session.recommended_action.includes('Prefer a fresh or resumed session'));
    ok(report.limits.some((limit) => /no context artifact is created/i.test(limit)));
    ok(formatText(report).includes('context budget:'));
    await rejects(stat(join(root, '.agentic-plugins')), /ENOENT/);
  });

  it('classifies green and red context checks from explicit inputs', async () => {
    const root = newTmp('runtime-context-check-risk-');
    const green = await runContext({
      command: 'check',
      repoRoot: root,
      tokenBudget: 100000,
      remainingTokens: 40000,
    });
    const red = await runContext({
      command: 'check',
      repoRoot: root,
      tokenBudget: 100000,
      usedTokens: 95000,
    });

    strictEqual(green.risk_level, 'green');
    strictEqual(green.context_budget.used_tokens, 60000);
    strictEqual(red.risk_level, 'red');
    strictEqual(red.context_budget.used_ratio, 0.95);
  });

  it('accepts caller-supplied check risk without pretending to measure host context', async () => {
    const root = newTmp('runtime-context-check-manual-');
    const report = await runContext({
      command: 'check',
      repoRoot: root,
      risk: 'red',
      riskReason: 'Long implementation session.',
    });

    strictEqual(report.risk_level, 'red');
    strictEqual(report.context_budget.status, 'not_provided');
    strictEqual(report.risk_reason, 'Long implementation session.');
  });

  it('normalizes absolute artifact pointers only when they stay inside the repo', async () => {
    const root = newTmp('runtime-context-artifacts-');
    const report = await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      summary: 'Absolute artifact pointers are normalized to repo-relative pointers.',
      artifacts: [`note:${resolve(root, 'notes', 'handoff.md')}`],
    });

    ok(report.artifacts.some((artifact) => artifact.kind === 'note' && artifact.pointer === 'notes/handoff.md'));
    await rejectsAsync(
      runContext({
        command: 'capture',
        repoRoot: root,
        runId: 'context-20260513T000001Z-abcdef',
        summary: 'bad',
        artifacts: [`bad:${resolve(root, '..', 'outside.md')}`],
      }),
      /escapes repo root/,
    );
  });

  it('parses CLI arguments and rejects unsafe ids or ambiguous text inputs', () => {
    const opts = parseArgs([
      'capture',
      '--repo-root',
      '/tmp/repo',
      '--format',
      'json',
      '--summary',
      'Context is getting large.',
      '--risk',
      'green',
      '--artifact',
      'workflow:.claude/agentic-engineer/workflows/id.md',
      '--next-action',
      'Continue carefully.',
    ]);
    strictEqual(opts.command, 'capture');
    strictEqual(opts.format, 'json');
    strictEqual(opts.risk, 'green');
    deepStrictEqual(opts.artifacts, ['workflow:.claude/agentic-engineer/workflows/id.md']);

    const commandStyle = parseArgs(['--repo-root', '/tmp/repo', 'status', '--run-id', RUN_ID]);
    strictEqual(commandStyle.command, 'status');
    strictEqual(commandStyle.runId, RUN_ID);

    const latestStatus = parseArgs(['status', '--latest', '--stale-after-hours', '6']);
    strictEqual(latestStatus.command, 'status');
    strictEqual(latestStatus.latest, true);
    strictEqual(latestStatus.staleAfterMs, 6 * 60 * 60 * 1000);

    const check = parseArgs(['check', '--repo-root', '/tmp/repo', '--token-budget', '100000', '--used-tokens', '71000']);
    strictEqual(check.command, 'check');
    strictEqual(check.tokenBudget, 100000);
    strictEqual(check.usedTokens, 71000);

    throws(() => parseArgs(['status', '--run-id', '../bad']), /Invalid --run-id/);
    throws(() => parseArgs(['capture', '--risk', 'orange']), /green, yellow, or red/);
    throws(() => parseArgs(['capture', '--artifact', 'bad\npath']), /single-line/);
    throws(() => parseArgs(['check', '--token-budget', '0', '--used-tokens', '1']), /positive integer/);
    throws(() => parseArgs(['check', '--used-tokens', 'abc']), /non-negative integer/);
  });

  it('rejects ambiguous or incomplete context budget checks', async () => {
    const root = newTmp('runtime-context-check-invalid-');
    await rejectsAsync(
      runContext({
        command: 'check',
        repoRoot: root,
        tokenBudget: 100000,
      }),
      /check requires --token-budget/,
    );
    await rejectsAsync(
      runContext({
        command: 'check',
        repoRoot: root,
        tokenBudget: 100000,
        usedTokens: 1000,
        remainingTokens: 99000,
      }),
      /Use either --used-tokens or --remaining-tokens/,
    );
    await rejectsAsync(
      runContext({
        command: 'check',
        repoRoot: root,
        tokenBudget: 100000,
        usedTokens: 1000,
        risk: 'green',
      }),
      /Use budget metrics or --risk/,
    );
  });

  it('rejects missing or ambiguous context status lookup inputs', async () => {
    const root = newTmp('runtime-context-status-invalid-');
    await rejectsAsync(
      runContext({
        command: 'status',
        repoRoot: root,
      }),
      /status requires --run-id or --latest/,
    );
    await rejectsAsync(
      runContext({
        command: 'status',
        repoRoot: root,
        runId: RUN_ID,
        latest: true,
      }),
      /Use either --run-id or --latest/,
    );
    await rejectsAsync(
      runContext({
        command: 'status',
        repoRoot: root,
        latest: true,
      }),
      /No context artifacts found/,
    );
  });
});

describe('runtime session handoff (ADR-0031)', () => {
  const fullProjection = (overrides = {}) => ({
    workflow_kind: 'engineer',
    workflow_id: 'w1',
    workflow_path: '.agentic-plugins/state/engineer/workflows/w1.md',
    phase: 'phase-2-presented',
    next_action: 'commit',
    archive_gate: 'ready_to_archive',
    routing_recommendation: 'commit then /orchestrator:next',
    ...overrides,
  });
  // evaluateSessionHandoff reads only archive_gate / routing_recommendation, so
  // its matrix tests can pass a minimal projection (it does not run normalizeProjection).
  const READY = { archive_gate: 'ready_to_archive' };
  const BLOCKED = { archive_gate: 'blocked' };

  it('applies the continue-vs-fresh decision-policy matrix', () => {
    const matrix = [
      ['green', READY, 'current_or_resumed'],
      ['green', BLOCKED, 'current_or_resumed'],
      ['yellow', READY, 'fresh_or_resumed'],
      ['yellow', BLOCKED, 'current_or_resumed'],
      ['yellow', null, 'current_or_resumed'],
      ['red', READY, 'fresh_or_resumed'],
      ['red', null, 'fresh_or_resumed'],
    ];
    for (const [risk, projection, expected] of matrix) {
      const result = evaluateSessionHandoff({ riskLevel: risk, projection });
      strictEqual(
        result.recommended_session,
        expected,
        `${risk} x ${projection?.archive_gate ?? 'absent'}`,
      );
    }
  });

  it('treats an absent or unrecognized caller risk as yellow (fail-soft, never throws)', () => {
    const absent = evaluateSessionHandoff({ projection: BLOCKED });
    strictEqual(absent.context_risk, 'yellow');
    strictEqual(absent.context_risk_supplied, false);
    // an unusual stored risk must degrade, not throw (the status path reads stored values).
    const weird = evaluateSessionHandoff({ riskLevel: 'orange', projection: READY });
    strictEqual(weird.context_risk, 'yellow');
    strictEqual(weird.context_risk_supplied, false);
    ok(absent.limits.some((limit) => /caller-supplied, not host-measured/i.test(limit)));
  });

  it('returns null only when risk, projection, and routing are all absent', () => {
    strictEqual(evaluateSessionHandoff({}), null);
    ok(evaluateSessionHandoff({ routing: '/orchestrator:next' }));
  });

  it('keeps routing available standalone when no projection is present and emits a fresh next_command', () => {
    const result = evaluateSessionHandoff({ riskLevel: 'red', routing: '/orchestrator:next' });
    strictEqual(result.recommended_session, 'fresh_or_resumed');
    strictEqual(result.routing_recommendation, '/orchestrator:next');
    strictEqual(result.next_command, '/orchestrator:next');
    // no next_command when staying in the current session.
    const stay = evaluateSessionHandoff({ riskLevel: 'green', projection: fullProjection() });
    strictEqual(stay.recommended_session, 'current_or_resumed');
    strictEqual(stay.next_command, null);
  });

  it('reports the archive gate without acting on it (runtime non-mutating)', () => {
    const result = evaluateSessionHandoff({ riskLevel: 'yellow', projection: READY });
    strictEqual(result.archive_gate, 'ready_to_archive');
    ok(/ready_to_archive/.test(result.archive_gate_report));
    ok(result.limits.some((limit) => /non-mutating/i.test(limit)));
  });

  // ADR-0043 §1: the projection seam models all four personas. The former
  // designer (ADR-0042 RT) and founder reject-pins flipped to acceptance when
  // the enablement ADR landed; the degradation path keeps its own live
  // regression against a genuinely unsupported kind below.
  it('accepts all four persona workflow kinds at the seam (ADR-0043 §1 enum expansion)', () => {
    for (const supported of ['engineer', 'orchestrator', 'founder', 'designer']) {
      const accepted = normalizeProjection(fullProjection({ workflow_kind: supported }));
      strictEqual(accepted.error, null, `${supported} must be a supported workflow kind`);
      strictEqual(accepted.projection.workflow_kind, supported);
    }
    // The newly supported kinds flow the archive gate through the session
    // decision exactly like engineer/orchestrator — no unsupported-kind report.
    const designer = evaluateSessionHandoff({
      riskLevel: 'yellow',
      projection: normalizeProjection(fullProjection({ workflow_kind: 'designer' })).projection,
    });
    strictEqual(designer.archive_gate, 'ready_to_archive');
    strictEqual(designer.workflow.kind, 'designer');
    strictEqual('unsupported_workflow_kind' in designer, false);
    strictEqual(designer.recommended_session, 'fresh_or_resumed');
    const founder = evaluateSessionHandoff({
      riskLevel: 'yellow',
      projection: normalizeProjection(fullProjection({ workflow_kind: 'founder', archive_gate: 'not_terminal' })).projection,
    });
    strictEqual(founder.archive_gate, 'not_terminal');
    strictEqual(founder.workflow.kind, 'founder');
    strictEqual('unsupported_workflow_kind' in founder, false);
    strictEqual(founder.recommended_session, 'current_or_resumed');
  });

  it('reports an honest unsupported workflow_kind instead of degrading to no-active-workflow (runtime-unsupported-kind)', () => {
    // The degradation path is the permanent honest-scope defense for typo'd
    // kinds and not-yet-modeled personas (ADR-0043 §1 keeps it, with this live
    // regression). The fixture is `image`: genuinely unsupported by design —
    // the image capability is a lean L2 with no workflow state machine at all
    // (ADR-0037), so it can never legitimately project into the seam.
    const handoff = evaluateSessionHandoff({
      riskLevel: 'yellow',
      projection: null,
      unsupportedKind: 'image',
      routing: '/image:frame',
    });
    strictEqual(handoff.archive_gate, 'unsupported_kind');
    strictEqual(handoff.unsupported_workflow_kind, 'image');
    ok(handoff.archive_gate !== 'absent', 'must NOT claim no-active-workflow/absent');
    ok(/image/.test(handoff.reason), 'reason names the unsupported kind');
    ok(/image/.test(handoff.archive_gate_report), 'report names the unsupported kind');
    ok(/engineer, orchestrator, founder, designer/.test(handoff.archive_gate_report),
      'report names all four supported kinds (ADR-0043 §1)');
    ok(handoff.limits.some((l) => /out of scope/i.test(l)), 'enablement boundary recorded');
    // runtime cannot read an unsupported workflow's archive readiness, so under
    // yellow the conservative decision still continues (no projected gate to act on).
    strictEqual(handoff.recommended_session, 'current_or_resumed');
    strictEqual(handoff.workflow, null);

    // Under red budget the handoff goes fresh, but the report stays honest about
    // the unsupported kind and the routing command flows through.
    const red = evaluateSessionHandoff({ riskLevel: 'red', unsupportedKind: 'image', routing: '/image:frame' });
    strictEqual(red.recommended_session, 'fresh_or_resumed');
    strictEqual(red.archive_gate, 'unsupported_kind');
    strictEqual(red.next_command, '/image:frame');

    // A malformed projection (empty/whitespace kind) is NOT an unsupported kind:
    // it stays the legacy absent path with no false unsupported_kind report.
    const malformed = evaluateSessionHandoff({ riskLevel: 'yellow', unsupportedKind: '   ' });
    strictEqual(malformed.archive_gate, 'absent');
    strictEqual('unsupported_workflow_kind' in malformed, false);
  });

  it('fail-closes a malformed projection and accepts a complete one (bounded schema)', () => {
    const rejected = [
      { workflow_kind: 'image' },
      fullProjection({ workflow_kind: 'enginer' }),
      fullProjection({ archive_gate: 'nope' }),
      fullProjection({ workflow_id: '' }),
      fullProjection({ phase: '' }),
      (() => { const p = fullProjection(); delete p.routing_recommendation; return p; })(),
      fullProjection({ workflow_path: '/etc/x' }),
      fullProjection({ workflow_path: 'C:\\Users\\me\\w.md' }),
      fullProjection({ workflow_path: '\\\\server\\share\\w.md' }),
      fullProjection({ workflow_path: '../x' }),
      { ...fullProjection(), unexpected_key: 1 },
      [1, 2],
    ];
    for (const raw of rejected) {
      const { projection, error } = normalizeProjection(raw);
      strictEqual(projection, null, `should reject ${JSON.stringify(raw).slice(0, 50)}`);
      ok(error, 'a rejection must carry an error message');
    }
    // runtime-unsupported-kind: a real, named-but-unsupported kind is surfaced as
    // a typed unsupportedKind signal (so the seam can report it honestly); a
    // malformed projection (empty/non-string kind) does NOT set it. founder and
    // designer left this bucket via ADR-0043 §1 — image (no workflow state
    // machine, ADR-0037) and a typo'd kind keep the signal covered.
    strictEqual(normalizeProjection({ workflow_kind: 'image' }).unsupportedKind, 'image');
    strictEqual(normalizeProjection(fullProjection({ workflow_kind: 'enginer' })).unsupportedKind, 'enginer');
    strictEqual(normalizeProjection({ workflow_kind: '' }).unsupportedKind ?? null, null);
    strictEqual(normalizeProjection({ workflow_kind: 42 }).unsupportedKind ?? null, null);
    // A whitespace-padded SUPPORTED kind is malformed (the bounded schema does
    // not trim-and-accept) and must NOT surface as an unsupported kind — that
    // report would contradict its own supported-kind list.
    strictEqual(normalizeProjection(fullProjection({ workflow_kind: ' founder ' })).projection, null);
    strictEqual(normalizeProjection(fullProjection({ workflow_kind: ' founder ' })).unsupportedKind ?? null, null);
    // the rejected projection's own routing is preserved so the honest fallback
    // keeps a routing-shaped next command (persona ok-case wiring supplies
    // routing only inside the projection file, never standalone).
    strictEqual(normalizeProjection(fullProjection({ workflow_kind: 'image' })).unsupportedRouting, 'commit then /orchestrator:next');
    strictEqual(normalizeProjection({ workflow_kind: 'image' }).unsupportedRouting ?? null, null);
    deepStrictEqual(normalizeProjection(null), { projection: null, error: null });
    const accepted = normalizeProjection(fullProjection({ workflow_kind: 'orchestrator', archive_gate: 'not_terminal' }));
    strictEqual(accepted.error, null);
    strictEqual(accepted.projection.workflow_kind, 'orchestrator');
    strictEqual(accepted.projection.routing_recommendation, 'commit then /orchestrator:next');
    strictEqual(accepted.projection.checkpoint, null); // the only optional field
  });

  it('composes the session decision into a check report and degrades on a bad projection', async () => {
    const root = newTmp('runtime-check-projection-');
    const projPath = join(root, 'proj.json');
    await writeFile(projPath, JSON.stringify(fullProjection({ archive_gate: 'ready_to_archive' })));
    const report = await runContext({ command: 'check', repoRoot: root, risk: 'yellow', workflowProjectionFile: projPath });
    strictEqual(report.session_handoff.recommended_session, 'fresh_or_resumed');
    strictEqual(report.session_handoff.archive_gate, 'ready_to_archive');
    strictEqual(report.session_handoff.next_command, 'commit then /orchestrator:next');
    strictEqual(report.projection_error, undefined);
    ok(formatText(report).includes('session handoff (continue-vs-fresh):'));

    // ADR-0043 §1 — a founder projection loads through the file path as a
    // first-class supported kind (no projection_error, no unsupported report).
    const founderPath = join(root, 'founder.json');
    await writeFile(founderPath, JSON.stringify(fullProjection({ workflow_kind: 'founder' })));
    const accepted = await runContext({ command: 'check', repoRoot: root, risk: 'yellow', workflowProjectionFile: founderPath });
    strictEqual(accepted.projection_error, undefined);
    strictEqual(accepted.session_handoff.workflow.kind, 'founder');
    strictEqual('unsupported_workflow_kind' in accepted.session_handoff, false);

    const badPath = join(root, 'bad.json');
    await writeFile(badPath, JSON.stringify({ workflow_kind: 'image', archive_gate: 'ready_to_archive' }));
    const degraded = await runContext({ command: 'check', repoRoot: root, risk: 'green', workflowProjectionFile: badPath });
    // runtime-unsupported-kind: a real-but-unmodelable kind degrades HONESTLY to
    // 'unsupported_kind' (naming the kind), NOT silently to 'absent' /
    // no-active-workflow. The decision still continues (green), the projection
    // error is still surfaced — only the report is now honest.
    strictEqual(degraded.session_handoff.archive_gate, 'unsupported_kind');
    strictEqual(degraded.session_handoff.unsupported_workflow_kind, 'image');
    strictEqual(degraded.session_handoff.recommended_session, 'current_or_resumed');
    ok(/workflow_kind|unknown/.test(degraded.projection_error));
  });

  it('leaves a green check with no projection unchanged but fires the preflight at yellow/red risk', async () => {
    const root = newTmp('runtime-check-green-');
    const green = await runContext({ command: 'check', repoRoot: root, risk: 'green' });
    strictEqual('session_handoff' in green, false);
    strictEqual('projection_error' in green, false);
    const yellow = await runContext({ command: 'check', repoRoot: root, risk: 'yellow' });
    ok(yellow.session_handoff);
    strictEqual(yellow.session_handoff.archive_gate, 'absent');
  });

  // C16 — with a valid projection, check's recommended next action follows the
  // session handoff's recommended_session; both lines asserted together.
  it('derives the check next action from the projection\'s recommended session (C16)', async () => {
    const CONTINUE = 'Continue in the current or a resumed session, as the session handoff recommends; keep artifact pointers available.';
    const FRESH = 'Start a fresh or resumed session, as the session handoff recommends, before substantial follow-up work; run runtime:context capture first if no handoff artifact exists.';
    const cases = [
      { risk: 'yellow', gate: 'not_terminal', session: 'current_or_resumed', action: CONTINUE },
      { risk: 'yellow', gate: 'ready_to_archive', session: 'fresh_or_resumed', action: FRESH },
      { risk: 'green', gate: 'ready_to_archive', session: 'current_or_resumed', action: CONTINUE },
      { risk: 'red', gate: 'not_terminal', session: 'fresh_or_resumed', action: FRESH },
    ];
    for (const { risk, gate, session, action } of cases) {
      const root = newTmp('runtime-check-c16-');
      const projPath = join(root, 'proj.json');
      await writeFile(projPath, JSON.stringify(fullProjection({ archive_gate: gate })));
      const report = await runContext({ command: 'check', repoRoot: root, risk, workflowProjectionFile: projPath });
      const label = `${risk} + ${gate}`;
      strictEqual(report.session_handoff.recommended_session, session, label);
      strictEqual(report.next_session.recommended_action, action, label);
      const text = formatText(report);
      ok(text.includes(`recommended next action: ${action}`), label);
      ok(text.includes(`- recommended session: ${session}`), label);
    }
    // A rejected projection keeps the context-risk default.
    const root = newTmp('runtime-check-c16-bad-');
    const badPath = join(root, 'bad.json');
    await writeFile(badPath, '{ not valid json');
    const degraded = await runContext({ command: 'check', repoRoot: root, risk: 'yellow', workflowProjectionFile: badPath });
    ok(degraded.projection_error);
    ok(degraded.next_session.recommended_action.startsWith('Prefer a fresh or resumed session'));
  });

  // C6 — check and status read the session-handoff envelope through the same
  // loader as the footer.
  it('accepts the session-handoff envelope in check and status (C6)', async () => {
    const root = newTmp('runtime-context-c6-');
    const envelopePath = join(root, 'envelope.json');
    await writeFile(envelopePath, JSON.stringify({
      projection: fullProjection({ archive_gate: 'ready_to_archive' }),
      status: 'ok',
      routing: 'commit then /orchestrator:next',
      gate_failures: [],
    }));
    const check = await runContext({ command: 'check', repoRoot: root, risk: 'yellow', workflowProjectionFile: envelopePath });
    strictEqual(check.projection_error, undefined);
    strictEqual(check.session_handoff.archive_gate, 'ready_to_archive');

    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:00:00.000Z'),
      summary: 'Envelope status test artifact.',
      risk: 'yellow',
      nextSessionPrompt: 'Continue from the artifact.',
    });
    const status = await runContext({
      command: 'status',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:05:00.000Z'),
      workflowProjectionFile: envelopePath,
    });
    strictEqual(status.projection_error, undefined);
    strictEqual(status.handoff.guidance.session_handoff.archive_gate, 'ready_to_archive');

    const failedPath = join(root, 'failed.json');
    await writeFile(failedPath, JSON.stringify({ projection: null, status: 'fail_closed', error: 'macro missing field', routing: '/orchestrator:resume' }));
    const failed = await runContext({ command: 'check', repoRoot: root, risk: 'yellow', workflowProjectionFile: failedPath });
    ok(/status fail_closed/.test(failed.projection_error), failed.projection_error);
    strictEqual(failed.session_handoff.archive_gate, 'absent');
    // F1 — at red the degraded envelope's routing is the fresh handoff's next
    // command, on check and on status; the explicit flag outranks it.
    const failedRed = await runContext({ command: 'check', repoRoot: root, risk: 'red', workflowProjectionFile: failedPath });
    ok(/status fail_closed/.test(failedRed.projection_error), failedRed.projection_error);
    strictEqual(failedRed.session_handoff.next_command, '/orchestrator:resume');
    ok(formatText(failedRed).includes('- next command: /orchestrator:resume'));
    const failedExplicit = await runContext({ command: 'check', repoRoot: root, risk: 'red', workflowProjectionFile: failedPath, routingRecommendation: '/orchestrator:next' });
    strictEqual(failedExplicit.session_handoff.next_command, '/orchestrator:next');
    const noneRedPath = join(root, 'none-red.json');
    await writeFile(noneRedPath, JSON.stringify({ projection: null, status: 'no_active_workflow', routing: '/orchestrator:next', gate_failures: [] }));
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: LATER_RUN_ID,
      now: new Date('2026-05-13T00:10:00.000Z'),
      summary: 'Red envelope status artifact.',
      risk: 'red',
      nextSessionPrompt: 'Continue from the artifact.',
    });
    const statusRed = await runContext({
      command: 'status',
      repoRoot: root,
      runId: LATER_RUN_ID,
      now: new Date('2026-05-13T00:15:00.000Z'),
      workflowProjectionFile: noneRedPath,
    });
    ok(/status no_active_workflow/.test(statusRed.projection_error), statusRed.projection_error);
    strictEqual(statusRed.handoff.guidance.session_handoff.next_command, '/orchestrator:next');

    // An ok envelope with no projection object is refused, not read as absent.
    const hollowPath = join(root, 'hollow.json');
    await writeFile(hollowPath, JSON.stringify({ projection: null, status: 'ok', routing: '/orchestrator:next' }));
    const hollow = await runContext({ command: 'check', repoRoot: root, risk: 'yellow', workflowProjectionFile: hollowPath });
    ok(/projection/.test(hollow.projection_error ?? ''), String(hollow.projection_error));
  });

  it('folds the session decision into a status handoff only when a projection is supplied', async () => {
    const root = newTmp('runtime-status-projection-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:00:00.000Z'),
      summary: 'Status projection test artifact.',
      risk: 'red',
      nextSessionPrompt: 'Continue from the artifact.',
    });
    const projPath = join(root, 'proj.json');
    await writeFile(projPath, JSON.stringify(fullProjection({ archive_gate: 'not_terminal' })));
    const withProjection = await runContext({
      command: 'status',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:05:00.000Z'),
      workflowProjectionFile: projPath,
    });
    ok(withProjection.handoff.guidance.session_handoff);
    strictEqual(withProjection.handoff.guidance.session_handoff.recommended_session, 'fresh_or_resumed');
    strictEqual(withProjection.handoff.guidance.session_handoff.archive_gate, 'not_terminal');
    // C3 — the nested session handoff is surfaced in text output too.
    ok(formatText(withProjection).includes('session handoff (continue-vs-fresh):'));

    const withoutProjection = await runContext({
      command: 'status',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:05:00.000Z'),
    });
    strictEqual('session_handoff' in withoutProjection.handoff.guidance, false);
  });

  it('surfaces an honest unsupported workflow_kind with preserved routing through the status handoff (runtime-unsupported-kind)', async () => {
    const root = newTmp('runtime-status-unsupported-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:00:00.000Z'),
      summary: 'Unsupported-kind status handoff test artifact.',
      risk: 'red',
      nextSessionPrompt: 'Continue from the artifact.',
    });
    const projPath = join(root, 'image.json');
    // An image projection: runtime does not model 'image' (lean L2 with no
    // workflow state machine — ADR-0037; the four personas are supported per
    // ADR-0043 §1), and persona ok-case wiring passes routing INSIDE the
    // projection file, not standalone.
    await writeFile(projPath, JSON.stringify(fullProjection({ workflow_kind: 'image', routing_recommendation: '/image:frame' })));
    const report = await runContext({
      command: 'status',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:05:00.000Z'),
      workflowProjectionFile: projPath,
    });
    const sh = report.handoff.guidance.session_handoff;
    ok(sh, 'the status handoff carries the session decision');
    strictEqual(sh.archive_gate, 'unsupported_kind');
    strictEqual(sh.unsupported_workflow_kind, 'image');
    // the projection's own routing survives unsupported-kind rejection, so a
    // red-risk fresh handoff still names the projected next command.
    strictEqual(sh.recommended_session, 'fresh_or_resumed');
    strictEqual(sh.routing_recommendation, '/image:frame');
    strictEqual(sh.next_command, '/image:frame');
    ok(report.projection_error, 'the projection rejection is still surfaced');
    ok(formatText(report).includes('unsupported workflow kind: image'));
  });

  it('keeps the merged handoff guidance coherent when the session forces fresh over a reusable artifact', () => {
    // freshness alone says reuse_handoff (verified source, not stale); the session
    // layer (red risk) must flip it to fresh AND carry a coherent reason/action.
    const sourceFreshness = { status: 'verified', current_dirty: false };
    const sessionHandoff = evaluateSessionHandoff({ riskLevel: 'red', projection: fullProjection({ archive_gate: 'blocked' }) });
    const guidance = buildHandoffGuidance({ runId: RUN_ID, stale: false, sourceFreshness, sessionHandoff });
    strictEqual(guidance.recommended_session, 'fresh_or_resumed');
    strictEqual(guidance.state, 'session_handoff_fresh');
    ok(/red/i.test(guidance.reason));
    ok(/fresh session/i.test(guidance.recommended_action));
    ok(guidance.session_handoff);
    // with no sessionHandoff the guidance is byte-for-byte the legacy freshness result.
    const legacy = buildHandoffGuidance({ runId: RUN_ID, stale: false, sourceFreshness });
    strictEqual(legacy.recommended_session, 'current_or_resumed');
    strictEqual('session_handoff' in legacy, false);
  });

  it('parses --workflow-projection-file and --routing-recommendation', () => {
    const options = parseArgs([
      'check', '--risk', 'yellow',
      '--workflow-projection-file', '/tmp/p.json',
      '--routing-recommendation', '/orchestrator:next',
    ]);
    strictEqual(options.workflowProjectionFile, '/tmp/p.json');
    strictEqual(options.routingRecommendation, '/orchestrator:next');
  });
});

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function rejectsAsync(promise, pattern) {
  try {
    await promise;
  } catch (error) {
    ok(pattern.test(error.message), `expected ${error.message} to match ${pattern}`);
    return;
  }
  throw new Error('Expected promise to reject');
}

// ADR-0074 Decision 6, item 5 and Decision 7, item 2 — the runtime reads a
// version-2 projection, whose optional next_step_session (new | either) is
// rendered in place of recommended_session's two values, before any producer
// writes one. The unversioned projection reads exactly as before.
describe('runtime projection version 2 (ADR-0074 D6.5)', () => {
  const v1 = (overrides = {}) => ({
    workflow_kind: 'engineer',
    workflow_id: 'w1',
    workflow_path: '.agentic-plugins/state/engineer/workflows/w1.md',
    phase: 'phase-2-presented',
    next_action: 'critique',
    archive_gate: 'not_terminal',
    routing_recommendation: '/engineer:resume',
    ...overrides,
  });
  const v2 = (overrides = {}) => v1({ projection_version: 2, ...overrides });

  it('normalizes version 1 unchanged, absent or explicit, and version 2 with its field', () => {
    const absent = normalizeProjection(v1());
    strictEqual(absent.error, null);
    deepStrictEqual(normalizeProjection(v1({ projection_version: 1 })), absent);
    strictEqual('projection_version' in absent.projection, false, 'a version-1 projection normalizes with no new key');
    strictEqual('next_step_session' in absent.projection, false);
    const fieldless = normalizeProjection(v2());
    strictEqual(fieldless.error, null);
    strictEqual(fieldless.projection.projection_version, 2);
    strictEqual('next_step_session' in fieldless.projection, false, 'a fieldless version 2 keeps the key absent');
    // A normalized projection reads back through the normalizer unchanged.
    for (const raw of [v1(), v2(), v2({ next_step_session: 'either' })]) {
      const once = normalizeProjection(raw).projection;
      deepStrictEqual(normalizeProjection(once).projection, once, JSON.stringify(raw));
    }
    for (const value of ['new', 'either']) {
      const accepted = normalizeProjection(v2({ next_step_session: value }));
      strictEqual(accepted.error, null, value);
      strictEqual(accepted.projection.next_step_session, value);
    }
  });

  it('refuses a version it does not read, a field value it does not know, and the field in version 1', () => {
    const cases = [
      [v1({ projection_version: 3 }), /projection_version must be absent or one of 1, 2/],
      [v1({ projection_version: '2' }), /projection_version/],
      [v1({ projection_version: 0 }), /projection_version/],
      [v1({ projection_version: null }), /projection_version/],
      [v1({ projection_version: 2.5 }), /projection_version/],
      [v2({ next_step_session: 'same' }), /same is live advice only/],
      [v2({ next_step_session: 'fresh' }), /next_step_session must be absent or one of new, either/],
      [v2({ next_step_session: null }), /next_step_session/],
      [v2({ next_step_session: 1 }), /next_step_session/],
      [v1({ next_step_session: 'new' }), /next_step_session needs projection_version 2/],
      [v1({ projection_version: 1, next_step_session: 'either' }), /needs projection_version 2/],
      [{ ...v2(), unexpected_key: 1 }, /unknown field\(s\): unexpected_key/],
      // The versioned fields are judged before an unknown key, so a newer
      // producer's projection is refused as a version, not as a stray key.
      [{ ...v1({ projection_version: 3 }), newer_key: 1 }, /projection_version must be absent or one of 1, 2/],
      [{ ...v2({ next_step_session: 'same' }), newer_key: 1 }, /same is live advice only/],
    ];
    for (const [raw, pattern] of cases) {
      const { projection, error } = normalizeProjection(raw);
      strictEqual(projection, null, JSON.stringify(raw));
      ok(pattern.test(error), `${error} should match ${pattern}`);
    }
  });

  it('keeps the routing of a valid version-2 unsupported kind and drops it when a versioned field is invalid', () => {
    const valid = normalizeProjection(v2({ workflow_kind: 'image', next_step_session: 'either', routing_recommendation: '/image:frame' }));
    strictEqual(valid.unsupportedKind, 'image');
    strictEqual(valid.unsupportedRouting, '/image:frame');
    for (const raw of [
      v2({ workflow_kind: 'image', next_step_session: 'same', routing_recommendation: '/image:frame' }),
      v1({ workflow_kind: 'image', projection_version: 9, routing_recommendation: '/image:frame' }),
    ]) {
      const refused = normalizeProjection(raw);
      strictEqual(refused.unsupportedKind ?? null, null, JSON.stringify(raw));
      strictEqual(refused.unsupportedRouting ?? null, null, JSON.stringify(raw));
    }
    // A missing or malformed kind names no workflow: version 2 lends no route,
    // where version 1 keeps its behavior.
    for (const kind of [undefined, '', 7]) {
      const body = { ...v2({ next_step_session: 'either' }), workflow_kind: kind };
      if (kind === undefined) delete body.workflow_kind;
      const refused = normalizeProjection(body);
      ok(refused.error, String(kind));
      strictEqual(refused.unsupportedRouting, null, String(kind));
    }
    const legacy = { ...v1() };
    delete legacy.workflow_kind;
    strictEqual(normalizeProjection(legacy).unsupportedRouting, '/engineer:resume');
  });

  it('decides from the projected next-step session where the version-1 matrix would differ', () => {
    // green + new: the matrix says current_or_resumed; the projection says new.
    const greenNew = evaluateSessionHandoff({ riskLevel: 'green', projection: normalizeProjection(v2({ next_step_session: 'new' })).projection });
    strictEqual(greenNew.next_step_session, 'new');
    strictEqual(greenNew.next_step_session_source, 'projection');
    strictEqual(greenNew.recommended_session, 'fresh_or_resumed');
    strictEqual(greenNew.next_command, '/engineer:resume');
    // yellow + ready_to_archive + either: the matrix says fresh_or_resumed.
    const either = evaluateSessionHandoff({
      riskLevel: 'yellow',
      projection: normalizeProjection(v2({ archive_gate: 'ready_to_archive', next_step_session: 'either' })).projection,
    });
    strictEqual(either.next_step_session, 'either');
    strictEqual(either.recommended_session, 'current_or_resumed');
    strictEqual(either.next_command, '/engineer:resume', 'either names the route too: a new session works there');
    ok(/new session works too/.test(either.reason), either.reason);
    // A version-2 projection without the field decides by the matrix, with no new key.
    const fieldless = evaluateSessionHandoff({ riskLevel: 'yellow', projection: normalizeProjection(v2({ archive_gate: 'ready_to_archive' })).projection });
    strictEqual(fieldless.recommended_session, 'fresh_or_resumed');
    strictEqual('next_step_session' in fieldless, false);
  });

  it('lets only a measured red reading outrank a projected either', () => {
    const projection = normalizeProjection(v2({ next_step_session: 'either' })).projection;
    for (const args of [{ riskLevel: 'red' }, { riskLevel: 'red', riskSupplied: true }, { riskLevel: 'red', riskMeasured: 'yes' }]) {
      const unmeasured = evaluateSessionHandoff({ ...args, projection });
      strictEqual(unmeasured.next_step_session, 'either', JSON.stringify(args));
      strictEqual(unmeasured.recommended_session, 'current_or_resumed', JSON.stringify(args));
      strictEqual(/context/.test(unmeasured.reason), false, 'an unmeasured risk is never cited');
    }
    const measured = evaluateSessionHandoff({ riskLevel: 'red', riskSupplied: true, riskMeasured: true, projection });
    strictEqual(measured.next_step_session, 'new');
    strictEqual(measured.next_step_session_source, 'measured_context');
    strictEqual(measured.projected_next_step_session, 'either');
    strictEqual(measured.recommended_session, 'fresh_or_resumed');
    // A measured red beside a projected new agrees with it: the workflow's own value.
    const agreeing = evaluateSessionHandoff({ riskLevel: 'red', riskMeasured: true, projection: normalizeProjection(v2({ next_step_session: 'new' })).projection });
    strictEqual(agreeing.next_step_session, 'new');
    strictEqual(agreeing.next_step_session_source, 'projection');
    strictEqual('projected_next_step_session' in agreeing, false);
    // A measured yellow or green leaves the projected value in place.
    strictEqual(evaluateSessionHandoff({ riskLevel: 'yellow', riskMeasured: true, projection }).next_step_session, 'either');
  });

  it('renders one result in check: the session line, the next action quoting the route, and identical version-1 output', async () => {
    const root = newTmp('runtime-check-v2-');
    const write = async (name, body) => {
      const path = join(root, name);
      await writeFile(path, JSON.stringify(body));
      return path;
    };
    const check = (path) => runContext({ command: 'check', repoRoot: root, risk: 'yellow', workflowProjectionFile: path });

    const either = await check(await write('either.json', v2({ next_step_session: 'either' })));
    strictEqual(either.projection_error, undefined);
    strictEqual(either.next_session.recommended_action,
      'Continue here, or in a new session: every input the next step reads is in files; in the new session, follow the workflow\'s route (/engineer:resume) and it resumes.');
    let text = formatText(either);
    ok(text.includes('- next-step session: either\n'), text);
    strictEqual(text.includes('- recommended session:'), false, 'the projected value replaces the two values');
    ok(text.includes('- next command: /engineer:resume'), text);

    const fresh = await check(await write('new.json', v2({ next_step_session: 'new' })));
    strictEqual(fresh.next_session.recommended_action,
      'Start a new session for the next step, as the workflow records; in the new session, follow the workflow\'s route (/engineer:resume) and it resumes.');
    ok(formatText(fresh).includes('- next-step session: new\n'));

    // Unversioned, explicit 1 and fieldless 2 render the same text and JSON.
    const plain = await check(await write('v1.json', v1()));
    const explicit = await check(await write('v1-explicit.json', v1({ projection_version: 1 })));
    const fieldless = await check(await write('v2-fieldless.json', v2()));
    deepStrictEqual(explicit, plain);
    deepStrictEqual(fieldless, plain);
    text = formatText(plain);
    ok(text.includes('- recommended session: current_or_resumed'), text);
    strictEqual(text.includes('next-step session'), false);

    // A future version inside an ok envelope is refused with the versions named.
    const future = await check(await write('future.json', { projection: v1({ projection_version: 3 }), status: 'ok', routing: '/engineer:resume', gate_failures: [] }));
    ok(/one of 1, 2/.test(future.projection_error), future.projection_error);
    strictEqual('next_step_session' in future.session_handoff, false);
    ok(future.next_session.recommended_action.startsWith('Prefer a fresh or resumed session'), 'the risk default stands');
  });

  it('keeps the stored handoff\'s freshness checks beside a projected either in status', async () => {
    const root = newTmp('runtime-status-v2-');
    await runContext({
      command: 'capture',
      repoRoot: root,
      runId: RUN_ID,
      now: new Date('2026-05-13T00:00:00.000Z'),
      summary: 'Stored handoff for the v2 freshness test.',
      risk: 'yellow',
      nextSessionPrompt: 'Continue from the artifact.',
    });
    const projPath = join(root, 'either.json');
    await writeFile(projPath, JSON.stringify(v2({ next_step_session: 'either' })));
    const status = (now) => runContext({ command: 'status', repoRoot: root, runId: RUN_ID, now: new Date(now), workflowProjectionFile: projPath });

    const fresh = await status('2026-05-13T00:05:00.000Z');
    strictEqual(fresh.handoff.guidance.session_handoff.next_step_session, 'either');
    const freshText = formatText(fresh);
    ok(freshText.includes('- next-step session: either'));
    // The capture's own action and prompt read as saved, the freshness value
    // as the stored handoff's, never as a second recommendation.
    ok(freshText.includes('\nsaved next action (recorded at capture; the next-step session above is the current advice): '), freshText);
    strictEqual(freshText.includes('\nrecommended next action:'), false, freshText);
    ok(freshText.includes('\nsaved next-session prompt (recorded at capture):\n'), freshText);
    // This capture's source cannot be verified, so its freshness asks for a new
    // capture, and the guidance credits that, not the projection.
    strictEqual(fresh.handoff.guidance.state, 'inspect_context');
    ok(freshText.includes("- recommended_session: fresh_or_resumed (the stored handoff's freshness: capture again before reusing it; the next-step session below is the workflow's advice)\n"), freshText);
    // A version-1 projection renders the old labels.
    await writeFile(join(root, 'v1.json'), JSON.stringify(v1()));
    const v1Text = formatText(await runContext({ command: 'status', repoRoot: root, runId: RUN_ID, now: new Date('2026-05-13T00:05:00.000Z'), workflowProjectionFile: join(root, 'v1.json') }));
    ok(v1Text.includes('\nrecommended next action: '), v1Text);
    strictEqual(v1Text.includes('saved next action'), false);
    strictEqual(v1Text.includes('the next-step session below'), false);
    strictEqual(v1Text.includes('decided by the next-step session'), false);

    // The guidance's session names what decided it, over a reusable capture.
    const reusable = { status: 'verified', current_dirty: false };
    const guide = (session, stale = false) => buildHandoffGuidance({
      runId: RUN_ID, stale, sourceFreshness: reusable,
      sessionHandoff: evaluateSessionHandoff({ riskLevel: 'green', projection: normalizeProjection(v2({ next_step_session: session })).projection }),
    });
    const decided = guide('new');
    strictEqual(decided.state, 'session_handoff_fresh');
    strictEqual(guidanceSessionNote(decided), ' (decided by the next-step session below)');
    strictEqual(guidanceSessionNote(guide('either')), " (the stored handoff is reusable; the next-step session below is the workflow's advice)");
    strictEqual(guidanceSessionNote(guide('either', true)), " (the stored handoff's freshness: capture again before reusing it; the next-step session below is the workflow's advice)");
    strictEqual(guidanceSessionNote(buildHandoffGuidance({ runId: RUN_ID, stale: false, sourceFreshness: reusable, sessionHandoff: evaluateSessionHandoff({ riskLevel: 'red', projection: normalizeProjection(v1()).projection }) })), '', 'a version-1 guidance has no note');

    // Past the stale bound the stored handoff still forces a fresh capture,
    // whatever the projection records.
    const stale = await status('2026-05-15T00:05:00.000Z');
    strictEqual(stale.handoff.stale, true);
    strictEqual(stale.handoff.guidance.recommended_session, 'fresh_or_resumed');
    strictEqual(stale.handoff.guidance.state, 'capture_new_context');
    strictEqual(stale.handoff.guidance.session_handoff.next_step_session, 'either');
    ok(formatText(stale).includes("- recommended_session: fresh_or_resumed (the stored handoff's freshness: capture again before reusing it; the next-step session below is the workflow's advice)\n"), formatText(stale));
  });

  it('lends no route from a version-2 kind that would break a line, bare or in an envelope, and counts check figures as no measurement', async () => {
    const root = newTmp('runtime-check-v2-kind-');
    const bad = { ...v2({ next_step_session: 'either' }), workflow_kind: 'ima\nge' };
    strictEqual(normalizeProjection(bad).unsupportedKind ?? null, null);
    strictEqual(normalizeProjection(bad).unsupportedRouting, null);
    // Version 1 keeps its behavior.
    strictEqual(normalizeProjection({ ...v1(), workflow_kind: 'ima\nge' }).unsupportedRouting, '/engineer:resume');
    for (const [name, body] of [['bare.json', bad], ['envelope.json', { projection: bad, status: 'ok', routing: '/engineer:resume', gate_failures: [] }]]) {
      const path = join(root, name);
      await writeFile(path, JSON.stringify(body));
      const red = await runContext({ command: 'check', repoRoot: root, risk: 'red', workflowProjectionFile: path });
      ok(red.projection_error, name);
      strictEqual(red.session_handoff?.next_command ?? null, null, name);
      strictEqual(formatText(red).includes('ima\nge'), false, name);
    }
    // check's token figures are caller numbers with no provenance: a red
    // reading from them leaves a projected either standing.
    const eitherPath = join(root, 'either.json');
    await writeFile(eitherPath, JSON.stringify(v2({ next_step_session: 'either' })));
    const figures = await runContext({ command: 'check', repoRoot: root, tokenBudget: 1000, usedTokens: 950, workflowProjectionFile: eitherPath });
    strictEqual(figures.risk_level, 'red');
    strictEqual(figures.session_handoff.next_step_session, 'either');
    strictEqual(figures.session_handoff.next_step_session_source, 'projection');
  });
});
