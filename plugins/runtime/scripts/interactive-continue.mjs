#!/usr/bin/env node
// plugins/runtime/scripts/interactive-continue.mjs
//
// ADR-0074 Decision 1 — the interactive_continue level and the land grant, as
// a read-only CLI. It is also the capability file other plugins gate on: a
// persona or the orchestrator finds it through its discover-runtime resolver
// (capability `interactive-continue.mjs`, with a floor naming the first runtime
// release that ships it) and runs it as a child process (copy-not-import,
// ADR-0010 §5). A missing or too-old runtime resolves no root, which a
// consumer reads as level `off` and no grant.
//
// The consumer contract:
//   - `level` is the checkout's effective level. `local` lets the local steps
//     continue; `land` means `local` everywhere, plus remote writes where
//     `grant` answers granted: a `land` whose grant is denied acts as `local`
//     and stops before the first remote write (Decision 1, item 4).
//   - `grant` is asked immediately before each remote write, with the gh
//     repository the write binds gh to; a writer that asked before passes the
//     digest it was given (`--expect-binding-digest`), so a destination changed
//     in between is refused.
//
// Usage:
//   interactive-continue.mjs level --repo-root <path>
//     One JSON object: {ok, level, reason, user_level, repo_level, unset_level,
//     repo_raise_ignored, grants, grant_errors, ignored_repo_keys, errors,
//     step_budget, checkout}. `step_budget` is the continued-step budget's
//     default (ADR-0074 Decision 4, item 3), which a claim writer opens a
//     workflow's budget with; a report without it declares none. Exit 0 (a failure reads level off, ok false; beside the
//     loader's reasons, environment-override and checkout-unresolved).
//   interactive-continue.mjs grant --repo-root <path> --gh-repo <host/owner/name>
//                                  [--remote <name>] [--expect-binding-digest <hex>]
//     One JSON object: {granted, reason, detail, level, binding, binding_digest}.
//     Exit 0 when granted, 1 when not.
//   Exit 2 on a usage error.

import { runCommand } from './doctor.mjs';
import { absorbOutputErrors, exitAfterFlush, isCliEntry } from './lib/cli-entry.mjs';
import { checkoutOverrides, resolveCheckout, resolveLandGrant } from './lib/land-grant.mjs';
import { loadInteractiveContinueConfig } from './lib/runtime-config.mjs';

const USAGE = [
  'Usage:',
  '  interactive-continue.mjs level --repo-root <path>',
  '  interactive-continue.mjs grant --repo-root <path> --gh-repo <host/owner/name> [--remote <name>] [--expect-binding-digest <hex>]',
].join('\n');

const FLAGS = {
  level: ['--repo-root'],
  grant: ['--repo-root', '--gh-repo', '--remote', '--expect-binding-digest'],
};

/** {command, options} or throws a usage error. */
export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!Object.hasOwn(FLAGS, command ?? '')) throw new Error(`the command must be one of: ${Object.keys(FLAGS).join(', ')}`);
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i];
    const value = rest[i + 1];
    if (!FLAGS[command].includes(flag)) throw new Error(`unknown flag for ${command}: ${flag}`);
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} needs a value`);
    if (Object.hasOwn(options, flag)) throw new Error(`${flag} is given twice`);
    options[flag] = value;
  }
  if (!options['--repo-root']) throw new Error('--repo-root is required');
  if (command === 'grant' && !options['--gh-repo']) throw new Error('--gh-repo is required');
  return { command, options };
}

/** Runs one command; returns {code, report}. Seams: env, homeDir, runner. */
export async function run(argv, { env = process.env, homeDir, runner = runCommand } = {}) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    return { code: 2, error: `interactive-continue.mjs: ${error.message}\n${USAGE}` };
  }
  const { command, options } = parsed;
  if (command === 'level') {
    const offReport = (reason, error) => ({ code: 0, report: { ok: false, level: 'off', reason, checkout: null, errors: [error] } });
    // A variable that makes git resolve another checkout or configuration, or
    // a checkout core.worktree sends elsewhere, reads off. The transport and gh
    // variables leave the checkout and its policy as they are: only `grant`
    // refuses them.
    const overrides = checkoutOverrides(env);
    if (overrides.length > 0) return offReport('environment-override', `the environment sets ${overrides.join(', ')}`);
    const resolved = await resolveCheckout({ repoRoot: options['--repo-root'], runner, env });
    if (!resolved) return offReport('checkout-unresolved', `git cannot resolve one checkout at ${options['--repo-root']}`);
    const { checkout } = resolved;
    const config = loadInteractiveContinueConfig({ repoRoot: checkout, env, ...(homeDir ? { homeDir } : {}) });
    return { code: 0, report: { ...config, checkout } };
  }
  const report = await resolveLandGrant({
    repoRoot: options['--repo-root'],
    remote: options['--remote'] ?? 'origin',
    ghRepo: options['--gh-repo'],
    expectBindingDigest: options['--expect-binding-digest'] ?? null,
    env,
    runner,
    ...(homeDir ? { homeDir } : {}),
  });
  return { code: report.granted ? 0 : 1, report };
}

if (isCliEntry(import.meta.url)) {
  absorbOutputErrors();
  (async () => {
    let code = 1;
    try {
      const result = await run(process.argv.slice(2));
      if (result.error) process.stderr.write(`${result.error}\n`);
      if (result.report) process.stdout.write(`${JSON.stringify(result.report)}\n`);
      code = result.code;
    } catch (error) {
      process.stderr.write(`${error?.stack ?? error}\n`);
      code = 1;
    }
    exitAfterFlush(code);
  })();
}
