// The machine host probe: the MACHINE-ONLY facts a runtime consumer needs about the
// operator's machine — host CLI presence/version/auth/feature-surface, installed-plugin
// rows per host, plugin cache state, and the OBSERVED Codex hook config — resolved from
// nothing but `$HOME` / `$CODEX_HOME` / the host CLIs.
//
// Extracted verbatim out of doctor.mjs (the `lib/peer-execution-context.mjs` and
// `lib/state-readers.mjs` precedent) so `runtime:bootstrap` can reason about a machine
// WITHOUT invoking `runDoctor` — which unconditionally reads the agentic-plugins source
// tree (`inspectSourcePluginState`, `inspectCatalogs`), repo settings runs, doctor
// proofs, ledgers, consensus/compat runs, and baseline data. `runDoctor` now sources its
// machine half from this ONE implementation, so the two cannot drift
// (machine-bootstrap-contract.md §1.1).
//
// The three normative details the seam pins (§1.1):
//   - `cwd` is NEUTRAL: host CLIs never run inside the caller's repository, so a repo-local
//     plugin scope cannot leak into a machine answer. Default: os.tmpdir().
//   - `codexHome` honors `$CODEX_HOME`: today's cache and hook reads hardcode `~/.codex`.
//   - Output is credential-scrubbed and carries no raw CLI stdout before it reaches an
//     artifact; the runner receives a bounded `timeoutMs`.
//
// This module takes `runner` as an injected dependency (like doctor's `inspectCli` did)
// and therefore imports NO `node:child_process` — it is not a capability importer. The
// ADR-0035 §4 executor registry recognizes its `runner(name, …)` fan-out + inline probe
// argv (tests/plugin-shape/runtime-executor-registry.mjs).

import { readdir } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { singleLine, redactSecrets, sanitizeValue } from './sanitize.mjs';
import { readJsonIfExists, readTextIfExists, resolveCodexHome } from './state-readers.mjs';
import { semverCompare } from './semver.mjs';
import { HOST_CLI_NOT_FOUND } from './host-cli-launch.mjs';
import { comparePrereleaseAware } from './runtime-floor.mjs';
import {
  assessCodexCurrentness,
  compareInstalledToPinnedTree,
  hashInstalledTreeStable,
  parseLsTreeZ,
  selectInstalledCacheDir,
  summarizeCodexCatalogTargets,
  unverifiedIdentity,
} from './codex-install-identity.mjs';

// $CODEX_HOME resolution lives in the host-CLI-free state-readers leaf (so importing it
// does not drag this probe — which NAMES host CLIs — into a spawn-sensitive closure);
// re-exported here because CODEX_HOME is a machine fact this module owns conceptually.
export { resolveCodexHome };

// The agentic-plugins machine plugin inventory — the single source of truth for the
// installed-manifest scans here AND doctor's source-tree scan (doctor re-exports it).
export const PLUGIN_NAMES = ['attention', 'companions', 'designer', 'engineer', 'founder', 'image', 'orchestrator', 'runtime'];

const DEFAULT_PROBE_TIMEOUT_MS = 5000;
const CLAUDE_PLUGIN_SURFACE_UNAVAILABLE_RE = /\/plugin (?:isn't|is not) available in this environment/i;

/**
 * Probe the machine-only host facts. Pure: reads $HOME / $CODEX_HOME / the injected host
 * CLIs, and nothing repo-scoped. Returns a structured object runDoctor maps into the same
 * report fields it builds today, plus the normalized installed rows the bootstrap contract
 * (§1.1) requires.
 */
export async function probeMachineHostState({
  homeDir = homedir(),
  codexHome,
  env = process.env,
  cwd,
  runner,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
} = {}) {
  if (typeof runner !== 'function') {
    throw new Error('probeMachineHostState requires an injected runner');
  }
  const resolvedHomeDir = resolve(homeDir);
  const resolvedCodexHome = codexHome ? resolve(codexHome) : resolveCodexHome(env, resolvedHomeDir);
  // NEUTRAL cwd: never the caller's repository (§1.1). Default to os.tmpdir().
  const probeCwd = cwd ? resolve(cwd) : tmpdir();

  const [claudeRaw, codexRaw] = await Promise.all([
    inspectCli('claude', {
      versionArgs: ['--version'],
      helpArgs: ['--help'],
      extraHelpArgs: ['plugin', '--help'],
      authArgs: ['auth', 'status'],
      pluginArgs: ['plugin', 'list'],
      pluginSurfaceArgs: ['/plugin', 'list'],
      marketplaceArgs: ['plugin', 'marketplace', 'list', '--json'],
      runner,
      cwd: probeCwd,
      env,
      timeoutMs,
    }),
    inspectCli('codex', {
      versionArgs: ['--version'],
      helpArgs: ['--help'],
      extraHelpArgs: ['exec', '--help'],
      featureArgs: ['features', 'list'],
      authArgs: ['login', 'status'],
      pluginArgs: ['plugin', 'marketplace', '--help'],
      pluginRootHelpArgs: ['plugin', '--help'],
      pluginListArgs: ['plugin', 'list', '--json'],
      marketplaceArgs: ['plugin', 'marketplace', 'list', '--json'],
      marketplaceFallbackArgs: ['plugin', 'marketplace', 'list'],
      runner,
      cwd: probeCwd,
      env,
      timeoutMs,
    }),
  ]);

  // Parse the installed lists AND the marketplace-registration output from the raw stdout
  // BEFORE it is scrubbed — the raw blobs never leave this module (§1.1, peer #12).
  // C15: the Claude list is gated on its command as the Codex list is (ADR-0034,
  // amendment of 2026-09-15). A command that did not succeed (a timeout, a nonzero
  // exit, a signal end) is never parsed: its partial stdout is not evidence of an
  // install. It yields no rows, and its outcome travels beside them as unknown list
  // evidence, which consumers keep apart from a definite absence. A Claude CLI that
  // is not present at all (its version probe found no executable, ENOENT) ran no
  // list: `host_unavailable`, not unknown. Any other failure to run it (a timeout,
  // a signal, EACCES, a C180 launch failure) may hide an install, so it stays unknown.
  const claudePluginListCommand = listCommandOutcome(claudeRaw.plugin);
  let claudeListStatus = 'unknown';
  if (claudePluginListCommand.status === 'available') claudeListStatus = 'available';
  else if (claudeRaw.status !== 'available' && claudeRaw.version?.error_code === 'ENOENT') claudeListStatus = 'host_unavailable';
  const claudePluginListEvidence = {
    status: claudeListStatus,
    command: claudePluginListCommand,
  };
  const claudePluginList = claudePluginListEvidence.status === 'available'
    ? parseClaudePluginList(claudeRaw.plugin?.stdout ?? '')
    : {};
  const codexPluginList = parseCodexPluginList(codexRaw.plugin_list);
  // §1.2 registration identity + §1.4.1 catalog currentness are two SEPARATE facts
  // (peer #1): parse the host-native registration list, then read the catalog AT the
  // registered installLocation (never cwd) so C3 can source `sourceVersion` from the
  // catalog the host actually registered rather than a repo checkout.
  const claudeMarketplaceReg = parseMarketplaceRegistration({ host: 'claude', result: claudeRaw.marketplace });
  const codexMarketplaceReg = parseMarketplaceRegistration({ host: 'codex', result: codexRaw.marketplace });

  const [caches, codexHookConfig, claudeCatalog, codexCatalog] = await Promise.all([
    inspectPluginCaches({ homeDir: resolvedHomeDir, codexHome: resolvedCodexHome }),
    readObservedCodexHookConfig({ codexHome: resolvedCodexHome }),
    readRegisteredMarketplaceCatalog({ host: 'claude', installLocation: claudeMarketplaceReg.install_location }),
    readRegisteredMarketplaceCatalog({ host: 'codex', installLocation: codexMarketplaceReg.install_location }),
  ]);
  const codexInstallIdentity = await inspectCodexInstallIdentity({
    runner,
    env,
    cwd: probeCwd,
    timeoutMs,
    snapshotRoot: codexMarketplaceReg.install_location,
    catalog: codexCatalog,
    codexPluginList,
    caches,
  });

  return {
    codexHome: resolvedCodexHome,
    claude: scrubCliRaw(claudeRaw),
    codex: scrubCliRaw(codexRaw),
    caches,
    claudePluginList,
    claudePluginListEvidence,
    codexPluginList,
    installed: normalizeInstalledRows({ claudePluginList, codexPluginList }),
    marketplaceRegistration: {
      claude: { ...claudeMarketplaceReg, catalog: claudeCatalog },
      codex: { ...codexMarketplaceReg, catalog: codexCatalog },
    },
    // ADR-0061 §Decision 4: per Codex plugin, catalog target / installed version /
    // content identity, kept as three separate facts.
    codexInstallIdentity,
    codexHookConfig,
  };
}

// Normalize both hosts' installed rows to the ONE contract shape
// {id, version, scope, enabled} (machine-bootstrap-contract.md §1.1, peer #4). Claude has
// no `plugin list --json` in the executor registry, so its TEXT parse is normalized here
// rather than switching to an unverified --json path; Codex `--json` already carries these.
// The two ambiguity fields travel through this contract too. They were added to
// the raw parsers first and stopped there, which cross-host review measured: the
// normalized rows are what `bootstrap.mjs` serializes into its probe object, so
// an ambiguous install was reported to the proof record as the single optimistic
// row the parser retained. Carrying the fields does NOT by itself change any
// readiness verdict — the consumers that must map ambiguity to unknown
// (`resolveCodexInstallState`, bootstrap's step evaluation, and `settings.mjs`'s
// own third parser) are recorded as a follow-up, because changing what those
// report is a gate change and belongs with a doctor wiring change (the cutover
// audit that once shared it was retired by ADR-0064 Decision 5).
// What this does is stop the fact from being destroyed before they can read it.
function normalizeInstalledRows({ claudePluginList, codexPluginList }) {
  const claude = Object.values(claudePluginList).map((row) => ({
    id: row.name,
    version: row.version ?? null,
    scope: row.scope ?? null,
    enabled: row.status === 'enabled' ? true : row.status === 'failed' ? false : null,
    ambiguous: row.ambiguous === true,
    observations: Number.isInteger(row.observations) ? row.observations : 1,
  }));
  const codex = Object.values(codexPluginList.entries ?? {}).map((row) => ({
    id: row.name,
    version: row.version ?? null,
    // Codex `plugin list --json` has no per-plugin scope concept (it is a per-plugin
    // install, not a Claude scope); keep the key for shape parity, value null.
    scope: null,
    enabled: typeof row.enabled === 'boolean' ? row.enabled : null,
    ambiguous: row.ambiguous === true,
    observations: Number.isInteger(row.observations) ? row.observations : 1,
  }));
  return { claude, codex };
}

// Strip the raw CLI stdout/stderr blobs from the cli facts before they leave the module —
// only normalized statuses/exit codes survive (§1.1, peer #12). Every downstream doctor
// consumer reads .plugin/.plugin_list only via {status, exit_code, error_code}; the raw
// stdout was consumed by the list parsers above.
function scrubCliRaw(cli) {
  const scrubbed = { ...cli };
  if (cli.plugin) {
    scrubbed.plugin = { status: cli.plugin.status, exit_code: cli.plugin.exit_code, error_code: cli.plugin.error_code };
  }
  if (cli.plugin_list) {
    scrubbed.plugin_list = { status: cli.plugin_list.status, exit_code: cli.plugin_list.exit_code, error_code: cli.plugin_list.error_code };
  }
  if (cli.marketplace) {
    scrubbed.marketplace = { status: cli.marketplace.status, exit_code: cli.marketplace.exit_code, error_code: cli.marketplace.error_code, format: cli.marketplace.format };
  }
  return scrubbed;
}

// ---------------------------------------------------------------------------
// Host CLI inspection
// ---------------------------------------------------------------------------

async function inspectCli(name, { versionArgs, helpArgs, extraHelpArgs = null, featureArgs = null, authArgs, pluginArgs, pluginSurfaceArgs = null, pluginRootHelpArgs = null, pluginListArgs = null, marketplaceArgs = null, marketplaceFallbackArgs = null, runner, cwd, env, timeoutMs }) {
  const version = await runner(name, versionArgs, { cwd, env, timeoutMs });
  const available = version.ok || version.exit_code !== null;
  const help = available ? await runner(name, helpArgs, { cwd, env, timeoutMs }) : skipped('cli unavailable');
  const extraHelp = available && extraHelpArgs ? await runner(name, extraHelpArgs, { cwd, env, timeoutMs }) : skipped('not requested');
  const featuresRaw = available && featureArgs ? await runner(name, featureArgs, { cwd, env, timeoutMs }) : skipped('not requested');
  const authRaw = available ? await runner(name, authArgs, { cwd, env, timeoutMs }) : skipped('cli unavailable');
  const pluginRaw = available ? await runner(name, pluginArgs, { cwd, env, timeoutMs }) : skipped('cli unavailable');
  const pluginSurfaceRaw = available && pluginSurfaceArgs ? await runner(name, pluginSurfaceArgs, { cwd, env, timeoutMs }) : skipped('not requested');
  // Codex `plugin --help` is captured separately so the per-plugin add/list/remove
  // subcommands are detected from their own Commands block, not from loose substring
  // matching over the combined help blob (which also carries marketplace add/list/remove).
  const pluginRootHelpRaw = available && pluginRootHelpArgs ? await runner(name, pluginRootHelpArgs, { cwd, env, timeoutMs }) : skipped('not requested');
  const pluginListRaw = available && pluginListArgs ? await runner(name, pluginListArgs, { cwd, env, timeoutMs }) : skipped('not requested');
  // Marketplace-registration probe (§1.2): prefer `--json`, and fall back to the text
  // list ONLY when the json probe fails (an older Codex without `--json`). Claude passes
  // no fallback — the contract's Claude read is json-native. Raw stdout is parsed before
  // the scrub (like the plugin lists) and never leaves the module (peer #12).
  const marketplaceJsonRaw = available && marketplaceArgs ? await runner(name, marketplaceArgs, { cwd, env, timeoutMs }) : skipped('not requested');
  const marketplaceFallbackRaw = available && marketplaceFallbackArgs && !marketplaceJsonRaw.ok
    ? await runner(name, marketplaceFallbackArgs, { cwd, env, timeoutMs })
    : skipped('not requested');
  const auth = name === 'claude' ? parseClaudeAuth(authRaw, env) : parseCodexAuth(authRaw);
  // C15: a Claude `plugin list` that did not succeed is no evidence of a feature
  // either; its partial output and error text never reach the feature detection.
  const claudeListText = pluginRaw.ok ? `${pluginRaw.stdout}\n${pluginRaw.stderr}` : '';
  const featureText = name === 'claude'
    ? `${help.stdout}\n${help.stderr}\n${extraHelp.stdout}\n${extraHelp.stderr}\n${claudeListText}\n${pluginSurfaceRaw.stdout}\n${pluginSurfaceRaw.stderr}`
    : `${help.stdout}\n${help.stderr}\n${extraHelp.stdout}\n${extraHelp.stderr}\n${pluginRaw.stdout}\n${pluginRaw.stderr}`;
  const pluginRootHelpText = `${pluginRootHelpRaw.stdout}\n${pluginRootHelpRaw.stderr}`;
  const featureSurface = name === 'claude'
    ? inspectClaudeFeatureSurface(featureText)
    : inspectCodexFeatureSurface(featureText, featuresRaw, pluginRootHelpText);

  return {
    name,
    status: available ? 'available' : 'unavailable',
    // C180: the CLI could not be resolved (an override that names nothing
    // runnable, a Windows shim runtime cannot run): no process ran, and the
    // reason names the variable to set, which every reader shows in place of a
    // bare "unavailable".
    launch_failure: version.error_code === HOST_CLI_NOT_FOUND
      ? { variable: version.launch_failure?.variable ?? null, reason: redactSecrets(singleLine(version.error_message ?? '')) }
      : null,
    version: {
      status: commandStatus(version),
      text: singleLine(version.ok ? version.stdout || version.stderr : version.stderr || version.error_message || ''),
      exit_code: version.exit_code,
      error_code: version.error_code,
    },
    auth,
    feature_surface: featureSurface,
    features: {
      status: commandStatus(featuresRaw),
      exit_code: featuresRaw.exit_code,
      error_code: featuresRaw.error_code,
    },
    plugin: {
      status: commandStatus(pluginRaw),
      stdout: pluginRaw.stdout,
      stderr: pluginRaw.stderr,
      exit_code: pluginRaw.exit_code,
      error_code: pluginRaw.error_code,
    },
    plugin_list: {
      status: commandStatus(pluginListRaw),
      stdout: pluginListRaw.stdout,
      stderr: pluginListRaw.stderr,
      exit_code: pluginListRaw.exit_code,
      error_code: pluginListRaw.error_code,
    },
    marketplace: selectMarketplaceRaw(marketplaceJsonRaw, marketplaceFallbackRaw),
    plugin_surface: inspectHostPluginSurface({ host: name, result: pluginSurfaceRaw }),
  };
}

// Pick the marketplace probe result and tag its FORMAT so the parser knows whether it is
// json or the text fallback. json wins when it succeeded; otherwise the text fallback if
// it actually ran; otherwise the (failed/absent) json result carries the status with a
// null format. Raw stdout is retained here for the pre-scrub parse and stripped by
// scrubCliRaw before the facts leave the module.
function selectMarketplaceRaw(jsonRaw, fallbackRaw) {
  if (jsonRaw.ok) {
    return { status: commandStatus(jsonRaw), stdout: jsonRaw.stdout, stderr: jsonRaw.stderr, exit_code: jsonRaw.exit_code, error_code: jsonRaw.error_code, format: 'json' };
  }
  if (fallbackRaw.error_code !== 'skipped') {
    return { status: commandStatus(fallbackRaw), stdout: fallbackRaw.stdout, stderr: fallbackRaw.stderr, exit_code: fallbackRaw.exit_code, error_code: fallbackRaw.error_code, format: 'text' };
  }
  return { status: commandStatus(jsonRaw), stdout: jsonRaw.stdout ?? '', stderr: jsonRaw.stderr ?? '', exit_code: jsonRaw.exit_code, error_code: jsonRaw.error_code, format: null };
}

function inspectHostPluginSurface({ host, result }) {
  if (result.error_code === 'skipped') {
    return {
      status: 'unknown',
      exit_code: null,
      error_code: 'skipped',
      reason: 'not requested',
    };
  }
  const text = singleLine(`${result.stdout} ${result.stderr} ${result.error_message ?? ''}`);
  if (host === 'claude' && CLAUDE_PLUGIN_SURFACE_UNAVAILABLE_RE.test(text)) {
    return {
      status: 'unavailable',
      exit_code: result.exit_code,
      error_code: 'HOST_PLUGIN_SURFACE_UNAVAILABLE',
      reason: 'host plugin command surface is unavailable in this environment',
    };
  }
  return {
    status: commandStatus(result),
    exit_code: result.exit_code,
    error_code: result.error_code,
    reason: result.ok ? null : redactSecrets(text),
  };
}

function skipped(reason) {
  return { ok: false, exit_code: null, stdout: '', stderr: reason, error_code: 'skipped', timed_out: false };
}

function commandStatus(result) {
  if (result.ok) return 'available';
  if (result.error_code === 'ENOENT' || result.error_code === HOST_CLI_NOT_FOUND) return 'unavailable';
  if (result.error_code === 'ETIMEDOUT') return 'blocked';
  if (result.error_code === 'skipped') return 'unknown';
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Host auth parsers
// ---------------------------------------------------------------------------

function parseClaudeAuth(result, env = {}) {
  const jsonAuth = parseClaudeAuthJson(result.stdout, env) ?? parseClaudeAuthJson(result.stderr, env);
  if (jsonAuth) return jsonAuth;
  if (!result.ok) return classifyAuthFailure(result, { host: 'claude', env });

  const text = singleLine(`${result.stdout} ${result.stderr}`);
  if (/not logged in|login required|unauth/i.test(text)) {
    if (isCodexSandboxEnv(env)) return sandboxLimitedAuth({ sensitiveFields: [] });
    return { status: 'unauthenticated', logged_in: false, sensitive_fields_redacted: [] };
  }
  return { status: 'unknown', logged_in: null, detail: redactSecrets(text), sensitive_fields_redacted: [] };
}

function parseClaudeAuthJson(text, env = {}) {
  if (!text || !text.trim()) return null;
  try {
    const json = JSON.parse(text);
    if (json.loggedIn === true) {
      return {
        status: 'available',
        logged_in: true,
        method: sanitizeValue(json.authMethod),
        provider: sanitizeValue(json.apiProvider),
        subscription: sanitizeValue(json.subscriptionType),
        sensitive_fields_redacted: ['email', 'orgId', 'orgName'],
      };
    }
    if (json.loggedIn === false) {
      if (isCodexSandboxEnv(env)) {
        return sandboxLimitedAuth({ sensitiveFields: ['email', 'orgId', 'orgName'] });
      }
      return { status: 'unauthenticated', logged_in: false, sensitive_fields_redacted: ['email', 'orgId', 'orgName'] };
    }
  } catch {
    return null;
  }
  return null;
}

function isCodexSandboxEnv(env = {}) {
  return Boolean(env.CODEX_SANDBOX);
}

function sandboxLimitedAuth({ sensitiveFields }) {
  return {
    status: 'sandbox_limited',
    logged_in: null,
    observed_logged_in: false,
    detail: 'auth status returned loggedIn=false inside the current Codex sandbox; host credentials may be inaccessible to this probe',
    next_step: 'Verify with an approved direct host auth command or rerun runtime:doctor outside the current sandbox before deciding to login.',
    sensitive_fields_redacted: sensitiveFields,
  };
}

function parseCodexAuth(result) {
  if (!result.ok) {
    return classifyAuthFailure(result, { host: 'codex' });
  }
  const text = singleLine(`${result.stdout} ${result.stderr}`);
  if (/logged in/i.test(text) && !/not logged in/i.test(text)) {
    const method = text.replace(/^Logged in using\s+/i, '').trim();
    return {
      status: 'available',
      logged_in: true,
      method: sanitizeValue(method),
      sensitive_fields_redacted: [],
    };
  }
  if (/not logged in|login required|unauth/i.test(text)) {
    return { status: 'unauthenticated', logged_in: false, sensitive_fields_redacted: [] };
  }
  return { status: 'unknown', logged_in: null, detail: redactSecrets(text), sensitive_fields_redacted: [] };
}

function classifyAuthFailure(result, { host = 'unknown', env = {} } = {}) {
  const text = singleLine(`${result.stdout} ${result.stderr} ${result.error_message ?? ''}`);
  if (result.error_code === 'ENOENT') return { status: 'unavailable', logged_in: null, detail: 'cli unavailable' };
  if (result.error_code === 'ETIMEDOUT') return { status: 'blocked', logged_in: null, detail: 'auth status probe timed out' };
  if (/not logged in|login required|unauth/i.test(text)) {
    if (host === 'claude' && isCodexSandboxEnv(env)) return sandboxLimitedAuth({ sensitiveFields: [] });
    return { status: 'unauthenticated', logged_in: false };
  }
  return { status: 'unknown', logged_in: null, detail: redactSecrets(text) };
}

// ---------------------------------------------------------------------------
// Host feature-surface parsers
// ---------------------------------------------------------------------------

function inspectClaudeFeatureSurface(helpText) {
  return {
    plugin_command: /\bplugin\|plugins\b|\bplugins?\s+Manage Claude Code plugins/i.test(helpText),
    plugin_list_command: /\bplugin\s+list\b|\bplugin list\b|Installed plugins/i.test(helpText),
    plugin_install_command: /\bplugin\s+install\b|\binstall\b/i.test(helpText),
    plugin_update_command: /\bplugin\s+update\b|\bupdate\b/i.test(helpText),
    plugin_uninstall_command: /\bplugin\s+uninstall\b|\buninstall\b/i.test(helpText),
    auth_status: /\bauth\b[\s\S]*\bstatus\b/i.test(helpText),
    print_mode: /--print|-p,\s*--print/.test(helpText),
    no_session_persistence: /--no-session-persistence/.test(helpText),
    model_flag: /--model\b/.test(helpText),
    effort_flag: /--effort\b/.test(helpText),
    permission_mode: /--permission-mode/.test(helpText),
    plugin_dir: /--plugin-dir/.test(helpText),
    automatic_plugin_hooks: true,
  };
}

function inspectCodexFeatureSurface(helpText, featuresRaw, pluginRootHelpText = '') {
  const featureList = parseCodexFeatureList(featuresRaw);
  const hooks = featureList.features.hooks ?? null;
  const pluginHooks = featureList.features.plugin_hooks ?? null;
  // Per-plugin surface (Codex >= ~0.137): detect the `codex plugin add/list/remove`
  // subcommands precisely from the `codex plugin --help` Commands block. `^\s+<cmd>\b`
  // matches only an indented subcommand entry, never a description word ("Add," in the
  // marketplace subcommand line), a flag (`--add`), or a longer token ("added").
  const pluginAddCommand = /^\s+add\b/im.test(pluginRootHelpText);
  const pluginListCommand = /^\s+list\b/im.test(pluginRootHelpText);
  const pluginRemoveCommand = /^\s+remove\b/im.test(pluginRootHelpText);
  return {
    exec_command: /\bexec\b[\s\S]*Run Codex non-interactively/i.test(helpText) || /\bexec\b/.test(helpText),
    login_status: /\blogin\b[\s\S]*\bstatus\b/i.test(helpText),
    plugin_marketplace: /\bplugin\b[\s\S]*\bmarketplace\b/i.test(helpText),
    plugin_marketplace_add: /\badd\b/.test(helpText),
    plugin_marketplace_list: /\blist\b/.test(helpText),
    plugin_marketplace_upgrade: /\bupgrade\b/.test(helpText),
    plugin_marketplace_remove: /\bremove\b/.test(helpText),
    // `codex plugin add` is Codex's per-plugin install verb; `list`/`remove` are the
    // per-plugin inventory/uninstall verbs. Absent: update/enable/disable/details/
    // validate/prune (not full Claude plugin parity).
    plugin_install_command: pluginAddCommand,
    plugin_list_command: pluginListCommand,
    plugin_remove_command: pluginRemoveCommand,
    model_flag: /--model\b|-m,\s*--model/.test(helpText),
    config_flag: /--config\b|-c,\s*--config/.test(helpText),
    cd_flag: /--cd\b|-C,\s*--cd/.test(helpText),
    sandbox_flag: /--sandbox\b/.test(helpText),
    approval_flag: /--ask-for-approval\b/.test(helpText),
    feature_list_command: featureList.status,
    codex_global_hooks: hooks?.enabled ?? null,
    codex_global_hooks_stage: hooks?.stage ?? null,
    codex_plugin_hooks: pluginHooks?.enabled ?? null,
    codex_plugin_hooks_stage: pluginHooks?.stage ?? null,
    automatic_plugin_hooks: pluginHooks?.enabled === true,
  };
}

function parseCodexFeatureList(result) {
  const status = commandStatus(result);
  const features = {};
  if (!result.ok) return { status, features };
  for (const rawLine of String(result.stdout ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([A-Za-z0-9_]+)\s+(.+?)\s+(true|false)$/);
    if (!match) continue;
    features[match[1]] = {
      stage: match[2].trim(),
      enabled: match[3] === 'true',
    };
  }
  return { status: 'available', features };
}

// ---------------------------------------------------------------------------
// Installed-plugin list parsers
// ---------------------------------------------------------------------------

function parseClaudePluginList(stdout) {
  const result = {};
  // Ambiguity is PRESERVED rather than collapsed (ADR-0053 §Decision 5, via
  // ADR-0054's assurance matcher). Keying by name silently overwrote a repeated
  // plugin, and a repeat is reachable rather than hypothetical: Claude installs
  // are SCOPED, so the same plugin can appear once at user scope and once at
  // project scope, at different versions and enablement. Last-wins then reports
  // one of the two as THE answer, and a consumer asking "which version of this
  // package is active" cannot tell it was guessing. The primary entry stays
  // last-wins so every existing consumer reads exactly what it read before; the
  // ambiguity travels beside it, for the one consumer whose verdict depends on
  // there being a single answer.
  const observations = new Map();
  const lines = stdout.split(/\r?\n/);
  let current = null;
  for (const raw of lines) {
    const line = raw.trim();
    const start = line.match(/^\S?\s*([A-Za-z0-9._-]+)@([A-Za-z0-9._-]+)/);
    if (start) {
      current = {
        name: start[1],
        marketplace: start[2],
        version: null,
        scope: null,
        status: null,
        error: null,
      };
      if (current.marketplace === 'agentic-plugins') {
        result[current.name] = current;
        if (!observations.has(current.name)) observations.set(current.name, []);
        observations.get(current.name).push(current);
      }
      continue;
    }
    if (!current || current.marketplace !== 'agentic-plugins') continue;
    if (/^Version:/i.test(line)) current.version = line.replace(/^Version:\s*/i, '');
    if (/^Scope:/i.test(line)) current.scope = line.replace(/^Scope:\s*/i, '');
    if (/^Status:/i.test(line)) {
      const statusText = line.replace(/^Status:\s*/i, '');
      current.status = /failed/i.test(statusText) ? 'failed' : /enabled/i.test(statusText) ? 'enabled' : redactSecrets(statusText);
    }
    if (/^Error:/i.test(line)) current.error = redactSecrets(line.replace(/^Error:\s*/i, ''));
  }
  // Attached AFTER the field lines are parsed: the rows are mutated in place as
  // the scan proceeds, so deciding agreement any earlier would compare records
  // that are not finished yet.
  for (const [name, rows] of observations) {
    result[name].observations = rows.length;
    result[name].ambiguous = installAmbiguity(rows.map((row) => ({ version: row.version, enabled: row.status })));
  }
  return result;
}

/**
 * Do repeated observations of ONE package disagree about the facts a coverage
 * decision reads?
 *
 * Ambiguity is about the ANSWER, not the row count, and the distinction is
 * load-bearing in both directions. Two rows agreeing on version and enablement
 * leave "which version is active" with one answer, so calling that ambiguous
 * would block a machine whose state is in fact determinate — over-blocking is a
 * defect too, and ADR-0053 §Decision 6 exists because a gate stricter than the
 * one it replaces relocates the treadmill rather than removing it. Two rows
 * DISAGREEING leave no answer runtime may pick, which is exactly §Decision 5's
 * ambiguous match.
 *
 * Compared as observed text, deliberately: `0.91.0` and `0.91.0+build.2` are
 * different installs, and normalizing them to one before this comparison would
 * be the collapse this function exists to detect.
 */
function installAmbiguity(facts) {
  if (facts.length < 2) return false;
  const distinct = new Set(facts.map((fact) => JSON.stringify([fact.version ?? null, fact.enabled ?? null])));
  return distinct.size > 1;
}

// Parse `codex plugin list --json` into a sanitized, Claude-comparable installed
// map. STDOUT only — Codex 0.137 prints valid JSON on stdout while emitting
// warnings on stderr, so a non-empty stderr must NOT downgrade a successful
// parse. Never throws. Raw JSON / source paths are NOT retained — only the
// fields the readiness decision needs.
//
// Two outcomes come back side by side, because they answer different questions
// (ADR-0034, Amendment 2026-09-15):
//   - `command` is what the list command did, as observed — the same
//     {status, exit_code, error_code} triple the redacted report records. A
//     command that did not succeed is never parsed: a timed-out command's partial
//     stdout is not evidence of an install.
//   - `status` is the parse outcome of a command that succeeded (`available` /
//     `empty` / `parse_error` / `malformed`), and null when nothing was parsed.
// Anything but `available` is non-authoritative -> cache fallback. This used to be
// one label that read every failure except ENOENT as `unsupported`, so a timed-out
// list looked like a Codex without the subcommand.
function parseCodexPluginList(pluginListResult) {
  const command = listCommandOutcome(pluginListResult);
  const degraded = (status) => ({ status, command, entries: {}, warnings: [] });
  if (command.status !== 'available') return degraded(null);
  const stdout = (pluginListResult.stdout ?? '').trim();
  if (!stdout) return degraded('empty');
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return degraded('parse_error');
  }
  if (!parsed || !Array.isArray(parsed.installed)) return degraded('malformed');
  const entries = {};
  const warnings = [];
  // The Codex MIRROR of the Claude collapse above, and it is one defect in two
  // places rather than two defects: this side kept the "strongest" of a
  // duplicate pair, which is worse than last-wins for a coverage decision
  // because it resolves a disagreement in the OPTIMISTIC direction — an
  // `enabled` row beats the `disabled` row beside it. ADR-0053 §Decision 8
  // makes "is disabled" an invalidation, so ranking it away is precisely the
  // fact the matcher must not lose. The warning and the kept entry stay as they
  // were; the counted observations travel beside them.
  const observations = new Map();
  for (const raw of parsed.installed) {
    if (!raw || typeof raw.name !== 'string' || raw.marketplaceName !== 'agentic-plugins') continue;
    const installed = raw.installed === true;
    const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : null;
    const status = !installed
      ? 'not_installed'
      : enabled === true ? 'enabled' : enabled === false ? 'disabled' : 'installed';
    const candidate = {
      name: raw.name,
      marketplace: 'agentic-plugins',
      version: typeof raw.version === 'string' ? raw.version : null,
      installed,
      enabled,
      status,
      install_policy: typeof raw.installPolicy === 'string' ? raw.installPolicy : null,
      auth_policy: typeof raw.authPolicy === 'string' ? raw.authPolicy : null,
      error: null,
    };
    if (!observations.has(raw.name)) observations.set(raw.name, []);
    observations.get(raw.name).push(candidate);
    if (entries[raw.name]) {
      warnings.push(`duplicate agentic-plugins entry for ${raw.name}; kept strongest install state`);
      entries[raw.name] = pickStrongerCodexEntry(entries[raw.name], candidate);
    } else {
      entries[raw.name] = candidate;
    }
  }
  for (const [name, rows] of observations) {
    entries[name].observations = rows.length;
    entries[name].ambiguous = installAmbiguity(rows.map((row) => ({ version: row.version, enabled: row.status })));
  }
  return { status: 'available', command, entries, warnings };
}

// The list command outcome, reduced to codes. The three fields are picked rather than
// spread: the probe result still carries raw stdout/stderr here, and this triple is
// copied into every fallback decision (ADR-0034 §Decision 5). A missing result is a
// probe that never ran, which the inspector records as `skipped`.
function listCommandOutcome(result) {
  if (!result) return { status: 'unknown', exit_code: null, error_code: 'skipped' };
  return { status: result.status ?? commandStatus(result), exit_code: result.exit_code ?? null, error_code: result.error_code ?? null };
}

const CODEX_INSTALL_STATUS_RANK = { enabled: 4, installed: 3, disabled: 2, not_installed: 1 };
function pickStrongerCodexEntry(a, b) {
  const ra = CODEX_INSTALL_STATUS_RANK[a.status] ?? 0;
  const rb = CODEX_INSTALL_STATUS_RANK[b.status] ?? 0;
  return rb > ra ? b : a;
}

// Single-source the Codex installed-state decision used across the doctor report
// (plugin matrix status, readiness row, version parity). List-authoritative:
// when the list probe succeeded, the list is the source of truth and a stale
// filesystem cache must NOT claim an install the list omits; only a
// list-unavailable probe (a command that did not succeed, or output that did not
// parse) falls back to cache evidence (decision='fallback', caller applies
// existing cache logic). Read-only; never mutates host state (ADR-0024 / ADR-0034).
//
// `name` is the plugin the decision is about. It exists only to render an
// honest evidence string: the not-installed branch used to hardcode "runtime",
// so a not-installed `designer` reported "codex plugin list does not report
// runtime as installed". The founder RT slice (ADR-0036) recorded this as a
// deferred generic-name fix; the designer RT slice closes it, because the
// inventory addition is exactly what surfaces the wrong name to an operator.
export function resolveCodexInstallState({ name, listStatus, listCommand = null, entry }) {
  if (listStatus === 'available') {
    if (entry) {
      // Defensive: an `installed:false` entry (only expected under --available,
      // which we never pass) must resolve to not-installed, not the installed
      // fall-through below.
      if (entry.status === 'not_installed') {
        return { decision: 'not_installed', source: 'list', version: null, enabled: false, evidence: 'codex plugin list reports the entry as not installed' };
      }
      if (entry.status === 'disabled') {
        return { decision: 'disabled', source: 'list', version: entry.version ?? null, enabled: false, evidence: 'codex plugin list reports installed but disabled' };
      }
      if (entry.status === 'enabled') {
        return { decision: 'installed', source: 'list', version: entry.version ?? null, enabled: true, evidence: 'codex plugin list reports enabled' };
      }
      return { decision: 'installed', source: 'list', version: entry.version ?? null, enabled: entry.enabled ?? null, evidence: 'codex plugin list reports installed' };
    }
    return { decision: 'not_installed', source: 'list', version: null, enabled: false, evidence: `codex plugin list does not report ${name} as installed` };
  }
  // A fallback says why with the two facts parseCodexPluginList keeps apart: what the
  // list command did, and what parsing its output found (null when nothing was parsed).
  return { decision: 'fallback', source: 'cache', version: null, enabled: null, evidence: null, list_command_status: listCommand, list_parse_status: listStatus ?? null };
}

// ---------------------------------------------------------------------------
// Marketplace-registration probe (machine-bootstrap-contract.md §1.2 / §1.4.1)
// ---------------------------------------------------------------------------

// The canonical agentic-plugins marketplace source identity. Registration is `satisfied`
// ONLY when a registered marketplace's SOURCE identity matches this — never when a
// marketplace is merely NAMED agentic-plugins (§1.2: a name proves nothing; it could
// point at a fork, a stale local directory, or a different project). Exported so C3's
// settings repair sources currentness from the SAME canonical identity.
export const CANONICAL_MARKETPLACE = { source: 'github', repo: 'each4all/agentic-plugins' };

// The canonical org/repo slug, anchored so `each4all/agentic-plugins-fork` and
// `noteach4all/agentic-plugins` do NOT match — substring identity is exactly how a fork
// gets mistaken for the canonical remote. Used for the loose text / Codex-source scan;
// the Claude json path compares the structured `repo` field with === instead.
const CANONICAL_REPO_RE = /(?<![\w-])each4all\/agentic-plugins(?![\w-])/;

function marketplaceFact({ status, canonical = false, source_kind = null, source_identity = null, install_location = null, flagged = null, format = null, reason = null }) {
  return { status, canonical, source_kind, source_identity, install_location, flagged, format, reason };
}

// Parse `<host> plugin marketplace list [--json]` into a registration fact keyed on
// SOURCE identity. Statuses (§1.2 / plan v2 edge pins):
//   registered — a canonical github source (satisfied), OR a directory source named
//                agentic-plugins (accepted but `flagged` so a contributor checkout is
//                never silently equated with a consumer install);
//   missing    — the list read successfully but carries no agentic-plugins entry
//                (including the empty list — absence is definite, not `unknown`);
//   unknown    — the subcommand is unavailable/failed, the output is malformed, or the
//                only signal is a non-canonical github source (a fork) or a name/local
//                root with no resolvable canonical identity. `unknown` is never satisfied.
// The catalog read (§1.4.1) is layered on SEPARATELY by readRegisteredMarketplaceCatalog
// so registration and currentness stay distinct (peer #1). Never throws.
export function parseMarketplaceRegistration({ host, result }) {
  if (!result || result.error_code === 'skipped') {
    return marketplaceFact({ status: 'unknown', format: result?.format ?? null, reason: 'marketplace probe not requested' });
  }
  if (result.status !== 'available') {
    return marketplaceFact({
      status: 'unknown',
      format: result.format ?? null,
      reason: result.error_code === 'ENOENT' ? 'host CLI unavailable' : 'marketplace list subcommand unavailable or failed',
    });
  }
  const stdout = (result.stdout ?? '').trim();
  if (!stdout) return marketplaceFact({ status: 'missing', format: result.format ?? null, reason: 'no registered marketplaces' });
  if (result.format === 'json') {
    return host === 'claude' ? parseClaudeMarketplaceJson(stdout) : parseCodexMarketplaceJson(stdout);
  }
  // Text fallback (older Codex without `--json`): satisfy ONLY on an explicit canonical
  // source slug; NEVER infer identity from a marketplace name or a local root (peer #5).
  return parseMarketplaceText(stdout);
}

// Claude `plugin marketplace list --json` → `[{ name, source: "github"|"directory",
// repo|path, installLocation }]` (§1.2). Canonical github match wins; a directory source
// named agentic-plugins is accepted-but-flagged; a github fork or a bare-name entry is
// not satisfied.
function parseClaudeMarketplaceJson(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return marketplaceFact({ status: 'unknown', format: 'json', reason: 'marketplace list --json was not valid JSON' });
  }
  const entries = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.marketplaces) ? parsed.marketplaces : null;
  if (!entries) return marketplaceFact({ status: 'unknown', format: 'json', reason: 'unrecognized marketplace list --json shape' });
  if (entries.length === 0) return marketplaceFact({ status: 'missing', format: 'json', reason: 'no registered marketplaces' });
  for (const entry of entries) {
    if (entry?.source === 'github' && typeof entry.repo === 'string' && entry.repo === CANONICAL_MARKETPLACE.repo) {
      return marketplaceFact({
        status: 'registered',
        canonical: true,
        source_kind: 'github',
        source_identity: { source: 'github', repo: entry.repo },
        install_location: marketplaceInstallLocation(entry),
        format: 'json',
      });
    }
  }
  // No canonical github entry — is one merely CLAIMING to be agentic-plugins by name?
  for (const entry of entries) {
    if (entry?.name !== 'agentic-plugins') continue;
    if (entry.source === 'directory') {
      return marketplaceFact({
        status: 'registered',
        canonical: false,
        source_kind: 'directory',
        source_identity: { source: 'directory', path: typeof entry.path === 'string' ? entry.path : null },
        install_location: marketplaceInstallLocation(entry),
        flagged: 'directory-source',
        format: 'json',
        reason: 'registered from a local directory checkout, not the canonical github remote',
      });
    }
    if (entry.source === 'github') {
      return marketplaceFact({
        status: 'unknown',
        source_kind: 'github',
        source_identity: { source: 'github', repo: typeof entry.repo === 'string' ? entry.repo : null },
        flagged: 'fork-repo',
        format: 'json',
        reason: `marketplace named agentic-plugins points at a non-canonical github source (${redactSecrets(String(entry.repo ?? 'unknown'))})`,
      });
    }
  }
  return marketplaceFact({ status: 'missing', format: 'json', reason: 'no registered marketplace has the canonical source identity' });
}

// Codex `plugin marketplace list --json` carries the marketplace source for source-backed
// marketplaces as of Codex 0.139.0 (observed), but the exact object shape is not
// pinned by non-interactive help. Scan defensively for an explicit canonical github source
// identity in a SOURCE field; degrade to `unknown` (never `missing`) on an unrecognized
// shape so absence of a recognizable source is never read as "not registered". Codex is
// versionless, so currentness comes from the catalog read as `unknown` regardless.
function parseCodexMarketplaceJson(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return marketplaceFact({ status: 'unknown', format: 'json', reason: 'marketplace list --json was not valid JSON' });
  }
  const entries = normalizeCodexMarketplaceEntries(parsed);
  if (entries === null) {
    return marketplaceFact({ status: 'unknown', format: 'json', reason: 'unrecognized marketplace list --json shape' });
  }
  if (entries.length === 0) return marketplaceFact({ status: 'missing', format: 'json', reason: 'no registered marketplaces' });
  for (const entry of entries) {
    for (const src of codexMarketplaceSourceStrings(entry)) {
      if (CANONICAL_REPO_RE.test(src)) {
        return marketplaceFact({
          status: 'registered',
          canonical: true,
          source_kind: 'github',
          source_identity: { source: 'github', repo: CANONICAL_MARKETPLACE.repo },
          install_location: codexMarketplaceRoot(entry),
          format: 'json',
        });
      }
    }
  }
  // Non-empty, but no entry carries a RESOLVABLE canonical github source. Codex identity
  // resolution is weaker than Claude's (local-path sources are not identity), so this is
  // `unknown` — no-resolvable-identity — NOT `missing`; only the empty list proves absence.
  return marketplaceFact({ status: 'unknown', format: 'json', reason: 'no registered marketplace has a resolvable canonical source identity' });
}

// Text fallback: only an EXPLICIT canonical source slug satisfies. A marketplace name or a
// local root alone is not identity (peer #5) — those degrade to `unknown`, never satisfied.
function parseMarketplaceText(stdout) {
  if (CANONICAL_REPO_RE.test(stdout)) {
    return marketplaceFact({
      status: 'registered',
      canonical: true,
      source_kind: 'github',
      source_identity: { source: 'github', repo: CANONICAL_MARKETPLACE.repo },
      format: 'text',
      reason: 'canonical source identity found in marketplace list text output',
    });
  }
  return marketplaceFact({
    status: 'unknown',
    format: 'text',
    reason: 'no explicit canonical source identity in marketplace list text output (name / local root is not identity)',
  });
}

// Normalize a parsed Codex marketplace list --json into a flat entry array, or null when
// the shape is unrecognizable (valid json but no locatable entry list).
function normalizeCodexMarketplaceEntries(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    for (const key of ['marketplaces', 'installed', 'entries', 'sources']) {
      if (Array.isArray(parsed[key])) return parsed[key];
    }
  }
  return null;
}

// Collect every string that could carry a Codex marketplace's REMOTE source identity, from
// the documented source-backed fields. Nested `{sourceType, source}` shapes are flattened.
// Name AND local-`path` fields are deliberately NOT scanned — identity must come from a
// remote source, never from a name OR a local root (peer #5). A local checkout that happens
// to live under a `.../each4all/agentic-plugins` directory must NOT be read as the canonical
// github remote; its `path` is still available to codexMarketplaceRoot for the catalog read.
function codexMarketplaceSourceStrings(entry) {
  const out = [];
  const push = (value) => {
    if (typeof value === 'string') out.push(value);
    else if (value && typeof value === 'object') {
      for (const key of ['source', 'repo', 'url']) {
        if (typeof value[key] === 'string') out.push(value[key]);
      }
    }
  };
  if (entry && typeof entry === 'object') {
    push(entry.source);
    push(entry.marketplaceSource);
    push(entry.repo);
    push(entry.url);
  }
  return out;
}

function codexMarketplaceRoot(entry) {
  if (!entry || typeof entry !== 'object') return null;
  for (const key of ['installLocation', 'install_location', 'root', 'path']) {
    if (typeof entry[key] === 'string') return entry[key];
  }
  if (entry.source && typeof entry.source === 'object' && typeof entry.source.path === 'string') return entry.source.path;
  return null;
}

function marketplaceInstallLocation(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.installLocation === 'string') return entry.installLocation;
  if (typeof entry.install_location === 'string') return entry.install_location;
  if (entry.source === 'directory' && typeof entry.path === 'string') return entry.path;
  return null;
}

// Read the marketplace catalog AT the registered installLocation (§1.4.1) — the currentness
// authority. Per-plugin versions come from the catalog the host actually registered, NEVER
// from process.cwd() or a repo checkout (that is exactly the source-manifest path the
// contract rejects). A missing installLocation or an unreadable catalog yields `unknown`
// currentness with NO repo fallback (edge pin). Never throws. `readJson` is injectable for
// tests.
//
// A Codex catalog carries no top-level entry version. Before ADR-0061's activation its
// entries are `local` paths and it is `versionless`; after, each entry pins its release in
// `source.ref` / `source.sha`, and `versions` holds the pinned version of every VALID pin
// (lib/codex-install-identity.mjs). `targets` keeps each entry's full catalog target, so a
// malformed pin stays visible as `invalid` instead of reading as an absent version.
export async function readRegisteredMarketplaceCatalog({ host, installLocation, readJson = readJsonIfExists }) {
  const empty = host === 'claude' ? {} : { pin_phase: null, targets: {} };
  if (!installLocation) {
    return { read_status: 'unknown', reason: 'no registered installLocation', path: null, last_updated: null, versions: {}, ...empty };
  }
  const catalogPath = host === 'claude'
    ? join(installLocation, '.claude-plugin', 'marketplace.json')
    : join(installLocation, '.agents', 'plugins', 'marketplace.json');
  const read = await readJson(catalogPath);
  if (!read.ok) {
    return { read_status: 'unreadable', reason: read.reason ?? 'catalog read failed', path: catalogPath, last_updated: null, versions: {}, ...empty };
  }
  const catalog = read.json;
  const plugins = Array.isArray(catalog?.plugins) ? catalog.plugins : [];
  const codexTargets = host === 'claude' ? null : summarizeCodexCatalogTargets(plugins);
  const versions = {};
  for (const entry of plugins) {
    if (typeof entry?.name !== 'string') continue;
    versions[entry.name] = host === 'claude'
      ? (typeof entry.version === 'string' ? entry.version : null)
      : codexTargets.targets[entry.name]?.version ?? null;
  }
  const lastUpdated = typeof catalog?.metadata?.lastUpdated === 'string'
    ? catalog.metadata.lastUpdated
    : typeof catalog?.lastUpdated === 'string' ? catalog.lastUpdated : null;
  const anyVersion = Object.values(versions).some((v) => v !== null);
  // A catalog with no per-entry version — Claude's never, Codex's before activation — is
  // reported `versionless`, which maps to `unknown` currentness (never a failure).
  return {
    read_status: anyVersion ? 'read' : 'versionless',
    reason: null,
    path: catalogPath,
    last_updated: lastUpdated,
    versions,
    ...(codexTargets ?? {}),
  };
}

// The git environment variables that would redirect `git -C <dir>` to some other
// repository, index or object store, or inject configuration. The identity read must
// look at the registered marketplace clone's own objects and nothing else, whatever
// the caller exported.
const GIT_REDIRECT_ENV = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE',
  'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM', 'GIT_REPLACE_REF_BASE',
  'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
];

// …and the read is pinned to be immutable and offline: replace refs cannot substitute
// another object for the pinned commit, a partial clone cannot lazily fetch a missing
// object over the network (a missing object leaves identity unverified instead), and
// nothing may prompt.
function scrubbedGitEnv(env) {
  const out = { ...env };
  for (const key of Object.keys(out)) {
    if (GIT_REDIRECT_ENV.includes(key) || /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key)) delete out[key];
  }
  return { ...out, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' };
}

// The installed Codex fact (Decision 4 fact 2), list-authoritative (ADR-0034): the list's
// version when it answered, the newest manifest-verified cache directory when it did not.
function codexInstalledFact({ name, codexPluginList, cache }) {
  const decision = resolveCodexInstallState({
    name,
    listStatus: codexPluginList.status,
    listCommand: codexPluginList.command ?? null,
    entry: codexPluginList.entries?.[name] ?? null,
  });
  if (decision.decision === 'fallback') {
    const latest = cache?.latest ?? null;
    if (!latest) {
      return { status: cache?.status === 'not_installed' || cache?.status === 'missing' ? 'not_installed' : 'unknown', version: null, source: 'cache', cache_path: null };
    }
    const version = latest.manifest_version ?? null;
    const selected = selectInstalledCacheDir(cache?.versions, version);
    return { status: 'installed', version, source: 'cache', cache_path: selected.dir?.path ?? null, cache_reason: selected.reason };
  }
  if (decision.decision === 'not_installed') {
    return { status: 'not_installed', version: null, source: 'plugin-list', cache_path: null };
  }
  const version = decision.version ?? null;
  // The directory that holds the listed version is the one Codex serves.
  const selected = selectInstalledCacheDir(cache?.versions, version);
  return {
    status: decision.decision === 'disabled' ? 'disabled' : 'installed',
    version,
    source: 'plugin-list',
    cache_path: selected.dir?.path ?? null,
    cache_reason: selected.reason,
    // The list carried more than one row for this plugin that disagree; the parser kept
    // one, so its version is not a fact to verify bytes against.
    ambiguous: codexPluginList.entries?.[name]?.ambiguous === true,
  };
}

/**
 * ADR-0061 §Decision 4 — the three facts for every Codex plugin: catalog target, observed
 * installed version, and whether the installed bytes are the pinned tree.
 *
 * Content identity is checked only where it can mean something: a valid pin, an install
 * whose version IS the pinned version, and a cache directory holding it. The pinned tree
 * is read from the registered marketplace clone's object store by commit id — the
 * released tree, never the clone's working tree, which tracks main — with one read-only
 * `git ls-tree`. Every other case is `unverified` with the reason, never a success.
 */
async function inspectCodexInstallIdentity({ runner, env, cwd, timeoutMs, snapshotRoot, catalog, codexPluginList, caches }) {
  const plugins = {};
  for (const name of PLUGIN_NAMES) {
    const target = catalog?.targets?.[name] ?? null;
    const installed = codexInstalledFact({ name, codexPluginList, cache: caches.codex[name] });
    let identity;
    if (!target) {
      identity = unverifiedIdentity(catalog?.read_status === 'read' || catalog?.read_status === 'versionless'
        ? 'the registered catalog has no entry for this plugin'
        : `the registered catalog was not read (${catalog?.read_status ?? 'unknown'})`);
    } else if (target.status !== 'pinned') {
      identity = unverifiedIdentity(target.status === 'unpinned' ? 'the catalog entry is not pinned' : `the catalog pin is invalid: ${target.reason}`);
    } else if (installed.status === 'not_installed' || !installed.version) {
      identity = unverifiedIdentity('no installed version to compare');
    } else if (installed.ambiguous) {
      identity = unverifiedIdentity('codex plugin list reports conflicting rows for this plugin');
    } else if (comparePrereleaseAware(installed.version, target.version) !== 0) {
      identity = unverifiedIdentity(`the installed version ${installed.version} is not the pinned ${target.version}`);
    } else if (!installed.cache_path) {
      identity = unverifiedIdentity(installed.cache_reason ?? `no install cache directory holds ${installed.version}`);
    } else if (!snapshotRoot) {
      identity = unverifiedIdentity('the marketplace install location is not registered');
    } else {
      identity = await verifyPinnedTree({ runner, env, cwd, timeoutMs, snapshotRoot, target, installRoot: installed.cache_path });
    }
    plugins[name] = {
      catalog_target: target ?? { status: 'unknown', source_kind: null, path: null, url: null, ref: null, sha: null, version: null, reason: 'no catalog entry was read' },
      installed,
      content_identity: identity,
      currentness: assessCodexCurrentness({ target, installed, identity }),
    };
  }
  return {
    catalog_read_status: catalog?.read_status ?? 'unknown',
    pin_phase: catalog?.pin_phase ?? null,
    snapshot_root_registered: Boolean(snapshotRoot),
    plugins,
  };
}

async function verifyPinnedTree({ runner, env, cwd, timeoutMs, snapshotRoot, target, installRoot }) {
  const listed = await runner('git', ['--no-optional-locks', '-C', snapshotRoot, 'ls-tree', '-r', '-z', target.sha, '--', target.path], {
    cwd,
    env: scrubbedGitEnv(env),
    timeoutMs,
  });
  if (!listed?.ok) {
    return unverifiedIdentity(listed?.exit_code === null || listed?.exit_code === undefined
      ? `git could not run (${listed?.error_code ?? 'unknown error'})`
      : `the pinned commit ${target.sha} could not be read from the marketplace clone (git exit ${listed.exit_code})`);
  }
  // A marketplace refresh can reinstall the directory while it is being hashed, even
  // under the same version. A tree that did not hold still is not one install, and the
  // answer is unverified rather than a verdict about either.
  let inspected;
  try {
    inspected = await hashInstalledTreeStable(installRoot);
  } catch (err) {
    return unverifiedIdentity(err?.code === 'EBOUNDS'
      ? 'the install cache exceeds the inspection bounds'
      : `the install cache could not be read (${err?.code ?? 'unknown error'})`);
  }
  if (!inspected.stable) {
    return unverifiedIdentity('the install cache changed while it was being inspected');
  }
  return compareInstalledToPinnedTree(parseLsTreeZ(listed.stdout ?? '', target.path), inspected.tree);
}

// ---------------------------------------------------------------------------
// Plugin cache inspection ($HOME / $CODEX_HOME reads)
// ---------------------------------------------------------------------------

async function inspectPluginCaches({ homeDir, codexHome }) {
  const result = {
    claude: {},
    codex: {},
    codex_tmp_marketplace: {},
  };
  for (const name of PLUGIN_NAMES) {
    result.claude[name] = await scanVersionedManifestDir({
      baseDir: join(homeDir, '.claude', 'plugins', 'cache', 'agentic-plugins', name),
      manifestRel: join('.claude-plugin', 'plugin.json'),
      pluginName: name,
    });
    result.codex[name] = await scanVersionedManifestDir({
      baseDir: join(codexHome, 'plugins', 'cache', 'agentic-plugins', name),
      manifestRel: join('.codex-plugin', 'plugin.json'),
      pluginName: name,
    });
    result.codex_tmp_marketplace[name] = await readSingleManifest({
      manifestPath: join(
        codexHome,
        '.tmp',
        'marketplaces',
        'agentic-plugins',
        'plugins',
        name,
        '.codex-plugin',
        'plugin.json',
      ),
    });
  }
  return result;
}

// `pluginName` BINDS a manifest to the plugin it was asked about. Cross-host
// review measured the gap: `manifest_name` was recorded and never checked, so a
// cache directory under .../agentic-plugins/runtime/0.90.3/ whose manifest says
// `{"name":"engineer"}` was admitted as a runtime install, and with the Codex
// list unavailable a cutover version row could be satisfied from it.
// `session-readiness.mjs`'s sibling scanner already refuses a name mismatch and
// says why ("a manifest that names a different plugin is not an install of that
// plugin"); this makes the two agree. The direction is strictly fail-closed —
// a mismatched manifest was never a legitimate install.
async function scanVersionedManifestDir({ baseDir, manifestRel, pluginName = null }) {
  let entries;
  try {
    entries = await readdir(baseDir, { withFileTypes: true });
  } catch (err) {
    return { status: 'missing', base_dir: baseDir, versions: [], error: err.code ?? err.message };
  }
  const versions = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(baseDir, entry.name, manifestRel);
    const manifest = await readJsonIfExists(manifestPath);
    if (!manifest.ok) continue;
    if (pluginName !== null && manifest.json?.name !== pluginName) continue;
    const pluginRoot = dirname(dirname(manifestPath));
    versions.push({
      version_dir: entry.name,
      manifest_version: manifest.json.version ?? null,
      manifest_name: manifest.json.name ?? null,
      path: pluginRoot,
      manifest_hooks: summarizeManifestHookField(manifest.json.hooks),
      manifest_hooks_file: await manifestHooksFileSummary({
        pluginRoot,
        manifestHooks: summarizeManifestHookField(manifest.json.hooks),
      }),
      default_hooks_file: await hooksFileSummary(join(pluginRoot, 'hooks', 'hooks.json')),
    });
  }
  // Newest first, prereleases RANKED (`1.0.0-rc.2` above `1.0.0-rc.1`): `latest` is what a
  // list-unavailable probe reads as the install, and the shared semverCompare leaves
  // equal-core prereleases tied (ADR-0061 S3, Codex review round 7). A version that is
  // not SemVer falls back to that numeric order.
  versions.sort((a, b) => {
    const va = String(a.manifest_version ?? a.version_dir);
    const vb = String(b.manifest_version ?? b.version_dir);
    return comparePrereleaseAware(vb, va) ?? semverCompare(vb, va);
  });
  return {
    status: versions.length > 0 ? 'available' : 'not_installed',
    base_dir: baseDir,
    latest: versions[0] ?? null,
    versions,
  };
}

async function readSingleManifest({ manifestPath }) {
  const manifest = await readJsonIfExists(manifestPath);
  if (!manifest.ok) return { status: 'missing', manifest_path: manifestPath, error: manifest.reason };
  return {
    status: 'available',
    manifest_path: manifestPath,
    manifest_name: manifest.json.name ?? null,
    manifest_version: manifest.json.version ?? null,
    path: dirname(dirname(manifestPath)),
    manifest_hooks: summarizeManifestHookField(manifest.json.hooks),
    manifest_hooks_file: await manifestHooksFileSummary({
      pluginRoot: dirname(dirname(manifestPath)),
      manifestHooks: summarizeManifestHookField(manifest.json.hooks),
    }),
    default_hooks_file: await hooksFileSummary(join(dirname(dirname(manifestPath)), 'hooks', 'hooks.json')),
  };
}

// ---------------------------------------------------------------------------
// Manifest / hooks-file inspection — shared by this module's cache scan AND
// doctor's source-tree scan (doctor imports these), so there is one parser.
// ---------------------------------------------------------------------------

export function summarizeManifestHookField(value) {
  if (value === undefined || value === null) {
    return {
      declared: false,
      type: null,
      paths: [],
    };
  }
  if (typeof value === 'string') {
    return {
      declared: true,
      type: 'path',
      paths: [value],
    };
  }
  if (Array.isArray(value)) {
    const paths = value.filter((item) => typeof item === 'string');
    return {
      declared: true,
      type: paths.length === value.length ? 'path-array' : 'mixed-array',
      paths,
    };
  }
  if (typeof value === 'object') {
    return {
      declared: true,
      type: 'inline',
      paths: [],
    };
  }
  return {
    declared: true,
    type: typeof value,
    paths: [],
  };
}

export async function manifestHooksFileSummary({ pluginRoot, manifestHooks }) {
  if (!manifestHooks?.declared) {
    return {
      status: 'not_declared',
      path: null,
      events: [],
      handler_count: 0,
    };
  }
  if (!Array.isArray(manifestHooks.paths) || manifestHooks.paths.length === 0) {
    return {
      status: 'missing',
      path: null,
      error: `manifest hooks field is ${manifestHooks.type ?? 'declared'}; no file path is available`,
      events: [],
      handler_count: 0,
    };
  }
  const summaries = [];
  for (const path of manifestHooks.paths) {
    const resolved = resolve(pluginRoot, path);
    const rel = relative(pluginRoot, resolved);
    if (rel.startsWith('..') || rel === '..' || rel.startsWith(`..${sep}`)) {
      summaries.push({
        status: 'missing',
        path: resolved,
        error: 'manifest hooks path escapes plugin root',
        events: [],
        handler_count: 0,
      });
      continue;
    }
    summaries.push(await hooksFileSummary(resolved));
  }
  if (summaries.length === 1) return summaries[0];

  const available = summaries.filter((entry) => entry.status === 'available');
  if (available.length === 0) {
    return {
      ...summaries[0],
      paths: summaries.map((entry) => entry.path).filter(Boolean),
      summaries,
    };
  }
  const commands = available.flatMap((entry) => entry.command_analysis?.commands ?? []);
  return {
    status: 'available',
    path: available[0].path,
    paths: available.map((entry) => entry.path).filter(Boolean),
    events: uniqueStrings(available.flatMap((entry) => entry.events ?? [])).sort(),
    handler_count: available.reduce((sum, entry) => sum + (entry.handler_count ?? 0), 0),
    command_analysis: analyzeHookCommands(commands),
    summaries,
  };
}

export async function hooksFileSummary(path) {
  const readResult = await readJsonIfExists(path);
  if (!readResult.ok) {
    return {
      status: 'missing',
      path,
      error: readResult.reason,
      events: [],
      handler_count: 0,
    };
  }
  const hooks = readResult.json?.hooks && typeof readResult.json.hooks === 'object'
    ? readResult.json.hooks
    : {};
  const events = Object.keys(hooks).sort();
  let handlerCount = 0;
  const commands = [];
  for (const groups of Object.values(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (!Array.isArray(group?.hooks)) continue;
      handlerCount += group.hooks.length;
      for (const hook of group.hooks) {
        if (hook?.type === 'command' && typeof hook.command === 'string') commands.push(hook.command);
      }
    }
  }
  return {
    status: 'available',
    path,
    events,
    handler_count: handlerCount,
    command_analysis: analyzeHookCommands(commands),
  };
}

function analyzeHookCommands(commands) {
  const uniqueCommands = uniqueStrings(commands);
  const claudePluginRootReferences = uniqueCommands.filter((command) => command.includes('${CLAUDE_PLUGIN_ROOT}') || command.includes('$CLAUDE_PLUGIN_ROOT')).length;
  const claudeAdapterReferences = uniqueCommands.filter((command) => /\/adapters\/claude\/hooks\//.test(command)).length;
  const bareNodeCommandReferences = uniqueCommands.filter((command) => /^node(?:\s|$)/.test(command.trim())).length;
  const warnings = [];
  if (claudeAdapterReferences > 0) warnings.push('claude-adapter-hook-command');
  if (bareNodeCommandReferences > 0) warnings.push('bare-node-hook-command');
  return {
    commands: uniqueCommands,
    command_count: uniqueCommands.length,
    claude_plugin_root_references: claudePluginRootReferences,
    claude_adapter_references: claudeAdapterReferences,
    bare_node_command_references: bareNodeCommandReferences,
    warnings,
  };
}

// A private twin of doctor's trivial dedup util (kept local so this pure module
// carries no import for a two-line helper); both are non-consequential.
function uniqueStrings(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value.length > 0))];
}

// ---------------------------------------------------------------------------
// Observed Codex hook config — the READ + PARSE half only. The correlation of
// these entries against repo-derived expected review targets STAYS in doctor
// (machine-bootstrap-contract.md §1.1, peer #11): doctor imports the normalize
// helpers below and does its own enrichment.
// ---------------------------------------------------------------------------

async function readObservedCodexHookConfig({ codexHome }) {
  const configPath = join(codexHome, 'config.toml');
  const currentText = await readTextIfExists(configPath);
  const parsed = currentText.ok
    ? parseCodexHookStateConfigToml(currentText.text)
    : { entries: [] };
  const entries = parsed.entries.map((entry) => ({
    id: entry.id,
    plugin_id: entry.plugin_id,
    plugin: entry.plugin,
    marketplace: entry.marketplace,
    hooks_path: entry.hooks_path,
    event: entry.event,
    // The INDIVIDUAL-HANDLER coordinates from the `[hooks.state]` id
    // (`plugin@marketplace:path:event:group:hook`). Dropping them here is what made
    // per-handler disabled evidence underivable downstream (S8a5): doctor's
    // aggregation could only reason at the (plugin,path,event) group grain, so an
    // explicitly disabled handler beside an enabled sibling vanished.
    group_index: entry.group_index,
    hook_index: entry.hook_index,
    enabled: entry.enabled,
    trusted: Boolean(entry.trusted_hash),
  }));
  // The read verdict is classified HERE, at the read site, three ways — not collapsed
  // to available/missing and re-derived downstream (refine-verify: doctor's probe
  // projection re-split the errno and disagreed with this flat status on an EACCES
  // machine — the live report said `missing` while the persisted evidence said
  // `unreadable`, two derivations of one read). Plain absence follows the repo's
  // ENOENT||ENOTDIR rule (the precedent the notification plan's
  // isNotificationReadBlocked set before ADR-0064 removed it — a $CODEX_HOME
  // component that is a regular file is absence, not an I/O failure); anything else is `unreadable`: the state is unknown, which is a
  // different operator recovery than "no hook was ever trusted".
  const readAbsent = currentText.reason === 'ENOENT' || currentText.reason === 'ENOTDIR';
  return {
    config_path: configPath,
    config_status: currentText.ok ? 'available' : readAbsent ? 'missing' : 'unreadable',
    read_error: currentText.ok ? null : currentText.reason,
    entries,
  };
}

export function parseCodexHookStateConfigToml(text) {
  const entries = [];
  let current = null;
  const commit = () => {
    if (current) entries.push(current);
  };
  for (const raw of String(text ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const section = raw.match(/^\s*\[hooks\.state\."([^"]+)"]\s*(?:#.*)?$/);
    if (section) {
      commit();
      current = parseCodexHookStateId(section[1]);
      continue;
    }
    if (/^\s*\[[^\]]+]\s*(?:#.*)?$/.test(raw)) {
      commit();
      current = null;
      continue;
    }
    if (!current) continue;
    const withoutComment = raw.replace(/#.*/, '').trim();
    const enabled = withoutComment.match(/^enabled\s*=\s*(true|false)\s*$/);
    if (enabled) {
      current.enabled = enabled[1] === 'true';
      continue;
    }
    const trustedHash = withoutComment.match(/^trusted_hash\s*=\s*"([^"]+)"\s*$/);
    if (trustedHash) current.trusted_hash = trustedHash[1];
  }
  commit();
  return { entries };
}

function parseCodexHookStateId(id) {
  const parts = String(id ?? '').split(':');
  const pluginId = parts[0] ?? null;
  const pluginMatch = pluginId?.match(/^([^@]+)@(.+)$/);
  return {
    id,
    plugin_id: pluginId,
    plugin: pluginMatch?.[1] ?? null,
    marketplace: pluginMatch?.[2] ?? null,
    hooks_path: normalizeCodexHookStatePath(parts[1] ?? null, pluginMatch?.[1] ?? null),
    event: normalizeCodexHookStateEvent(parts[2] ?? null),
    group_index: parts[3] ?? null,
    hook_index: parts[4] ?? null,
    enabled: null,
    trusted_hash: null,
  };
}

export function normalizeCodexHookStatePath(path, plugin) {
  const text = sanitizeValue(path);
  if (!text) return null;
  const normalized = text.replaceAll('\\', '/').replace(/^\.\//, '');
  if (plugin) {
    const marker = `/plugins/${plugin}/`;
    const markerIndex = normalized.indexOf(marker);
    if (markerIndex >= 0) return normalized.slice(markerIndex + marker.length);
    const bareMarker = `plugins/${plugin}/`;
    if (normalized.startsWith(bareMarker)) return normalized.slice(bareMarker.length);
    // Versioned install-cache layout (`…/cache/agentic-plugins/<plugin>/<version>/…`):
    // Codex writes hooks.state paths RELATIVE to the plugin root regardless of
    // install origin, but cache inspection records the absolute hooks-file
    // path. Without this marker a cache-only consumer repo (no plugins/
    // source) could never match a single hooks.state row — every expected
    // entry read `missing` and every trusted row read unexpected
    // (refine-verify reproduced expected_missing=14 / unexpected=14), which
    // also kept the attestation disabled-gate unreachable.
    const escapedPlugin = plugin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const cacheMarker = new RegExp(`(?:^|/)${escapedPlugin}/\\d+\\.\\d+\\.\\d+[^/]*/`);
    const cacheMatch = normalized.match(cacheMarker);
    if (cacheMatch) return normalized.slice(cacheMatch.index + cacheMatch[0].length);
  }
  return normalized;
}

export function normalizeCodexHookStateEvent(event) {
  const text = sanitizeValue(event);
  if (!text) return null;
  if (text === 'PreCompact') return 'pre_compact';
  if (text === 'SessionStart') return 'session_start';
  if (text === 'Stop') return 'stop';
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[-\s]+/g, '_')
    .toLowerCase();
}
