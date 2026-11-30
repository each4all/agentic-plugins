import { describe, it } from 'node:test';
import { deepStrictEqual, notStrictEqual, ok, strictEqual } from 'node:assert/strict';

import {
  EXECUTABLE_PLUGIN_ACTIONS,
  EXECUTABLE_PLUGIN_CLEANUP_ACTIONS,
  buildPluginPlans,
  buildPluginManagementPlan,
  buildPluginCleanupPlans,
  collectMutationActions,
  computeMutationPlanHash,
} from '../../plugins/runtime/scripts/lib/plugin-management-plan.mjs';
import { PLUGIN_NAMES, parseMarketplaceRegistration } from '../../plugins/runtime/scripts/lib/machine-probe.mjs';

// C2 (machine-bootstrap-contract.md §1.3 extraction 5 + §1.6 drift guard). The
// plan half is now a pure lib so bootstrap can recompute the SAME executor hash
// from the same probe facts WITHOUT a source checkout. These tests pin exactly
// that: identical facts → identical hash, and the byte-exact serialization the
// §1.6 guard depends on. `deepFreeze` the inputs so any accidental input mutation
// (a future non-pure edit) throws instead of silently drifting the hash.

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

// A recommendation in the buildPluginPlans-output shape that buildPluginManagementPlan consumes.
function rec({ host, action, args, command }) {
  return { host, action, command: command ?? `${host} ${args.join(' ')}`, argv: { command: host, args } };
}

const CLIS_UP = deepFreeze({
  claude: { status: 'available', plugin: { status: 'available' }, feature_surface: { plugin_install_command: true, plugin_uninstall_command: true } },
  codex: { status: 'available' },
});
const CLIS_CODEX_DOWN = deepFreeze({
  claude: { status: 'available', plugin: { status: 'available' }, feature_surface: { plugin_install_command: true, plugin_uninstall_command: true } },
  codex: { status: 'unavailable' },
});

// Two plugins each recommend the byte-identical codex marketplace command — the
// dedup hazard Area C flagged. Plus one claude install (distinct per plugin).
const PLUGINS = deepFreeze({
  runtime: { recommendations: [rec({ host: 'claude', action: 'install-plugin', args: ['plugin', 'install', 'runtime@agentic-plugins'] })] },
  engineer: { recommendations: [rec({ host: 'codex', action: 'add-marketplace', args: ['plugin', 'marketplace', 'add', 'each4all/agentic-plugins'] })] },
  founder: { recommendations: [rec({ host: 'codex', action: 'add-marketplace', args: ['plugin', 'marketplace', 'add', 'each4all/agentic-plugins'] })] },
});

const HOST_PARITY_ISSUES = deepFreeze([
  { id: 'claude_retired_or_unknown_plugin', host: 'claude', plugin: 'research', severity: 'warning', summary: 'research is retired', evidence: { probed: true }, next_step: 'uninstall it' },
]);

function planHash({ plugins = PLUGINS, clis = CLIS_UP, hostParityIssues = HOST_PARITY_ISSUES, hostFilter = 'all', execute = false } = {}) {
  const pluginManagement = buildPluginManagementPlan({ plugins, clis, execute, hostFilter, timeoutMs: 120000 });
  const pluginCleanup = buildPluginCleanupPlans({ hostParityIssues, clis, execute, timeoutMs: 120000 });
  const actions = collectMutationActions({ pluginManagement, pluginCleanup });
  return { hash: computeMutationPlanHash(actions), actions, pluginManagement, pluginCleanup };
}

describe('plugin-management-plan: shared §1.6 plan hash', () => {
  it('identical facts → identical hash, recomputed without a source checkout', () => {
    // Both runs build the plan from literal fixture facts only — no runDoctor, no
    // fs, no ./plugins read. That is exactly what bootstrap does to present the hash.
    const a = planHash();
    const b = planHash();
    ok(/^[0-9a-f]{64}$/.test(a.hash), 'hash is 64-hex sha256');
    strictEqual(a.hash, b.hash, 'deterministic across runs');
  });

  it('is content-addressed: a fresh deep-clone of the same facts hashes identically', () => {
    const clone = JSON.parse(JSON.stringify({ plugins: PLUGINS, clis: CLIS_UP, hostParityIssues: HOST_PARITY_ISSUES }));
    strictEqual(planHash().hash, planHash({ plugins: clone.plugins, clis: clone.clis, hostParityIssues: clone.hostParityIssues }).hash);
  });

  it('is mode-invariant: execute vs dry-run produce the same hash (§1.6 executor revalidates the dry-run hash)', () => {
    strictEqual(planHash({ execute: false }).hash, planHash({ execute: true }).hash);
  });

  it('CLI availability IS a hash input via dedup (the Area C hazard is preserved, not smoothed over)', () => {
    // codex available: the two identical marketplace commands dedup to ONE action.
    // codex unavailable: both survive as distinct `blocked` actions (distinct plugin).
    const up = planHash({ clis: CLIS_UP });
    const down = planHash({ clis: CLIS_CODEX_DOWN });
    const codexActionsUp = up.actions.filter((a) => a.host === 'codex');
    const codexActionsDown = down.actions.filter((a) => a.host === 'codex');
    strictEqual(codexActionsUp.length, 1, 'CLI available → duplicate marketplace command deduped to 1');
    strictEqual(codexActionsDown.length, 2, 'CLI unavailable → both blocked commands survive (distinct plugin)');
    notStrictEqual(up.hash, down.hash, 'a bootstrap blind to CLI availability would NOT reproduce this hash');
  });

  it('serializes actions with the byte-exact key order + sort the §1.6 guard depends on', () => {
    const { actions } = planHash({ clis: CLIS_CODEX_DOWN });
    for (const action of actions) {
      deepStrictEqual(Object.keys(action), ['area', 'host', 'plugin', 'action', 'command', 'args', 'launch'], 'fixed key insertion order');
    }
    const sortKey = (a) => JSON.stringify([a.area, a.command, a.args, a.host, a.plugin ?? '']);
    const keys = actions.map(sortKey);
    deepStrictEqual(keys, [...keys].sort(), 'actions are sorted by the canonical sort key');
  });

  it('drops skipped + deduplicated but keeps blocked (mgmt); keeps every cleanup with argv', () => {
    const { actions } = planHash({ clis: CLIS_CODEX_DOWN });
    // claude install (planned) + 2 codex blocked + 1 cleanup (manual_required, dry-run) with argv.
    const areas = actions.map((a) => `${a.area}:${a.host}:${a.plugin}`).sort();
    deepStrictEqual(areas, [
      'plugin-cleanup:claude:research',
      'plugin-management:claude:runtime',
      'plugin-management:codex:engineer',
      'plugin-management:codex:founder',
    ]);
  });

  it('host filter changes the hash (filtered plans become `skipped` and drop out)', () => {
    notStrictEqual(planHash({ hostFilter: 'all' }).hash, planHash({ hostFilter: 'claude' }).hash);
  });
});

// C180: settings resolves how each host CLI starts and hands the planner the
// launches as data. The plan shows the owner the logical command, records the
// resolved argv beside it, and hashes it, so an override or Windows shim
// target that changes between the presented plan and its execution is a plan
// change the §1.6 guard refuses.
describe('plugin-management-plan: host CLI launches (C180)', () => {
  const bare = deepFreeze({
    claude: { ok: true, name: 'claude', command: 'claude', args_prefix: [], source: 'bare', shim: null },
    codex: { ok: true, name: 'codex', command: 'codex', args_prefix: [], source: 'bare', shim: null },
  });
  const viaOverride = (path) => deepFreeze({ ...bare, codex: { ok: true, name: 'codex', command: path, args_prefix: [], source: 'override', shim: null } });
  const viaShim = (target) => deepFreeze({ ...bare, codex: { ok: true, name: 'codex', command: 'C:\\node\\node.exe', args_prefix: [target], source: 'path', shim: 'C:\\npm\\codex.cmd' } });
  const unresolved = deepFreeze({
    ...bare,
    codex: { ok: false, name: 'codex', variable: 'CODEX_BIN', reason: 'peer CLI "codex": CODEX_BIN=/gone names no file; set CODEX_BIN to the codex executable, or unset it', detail: null },
  });
  function launchHash(launches, { execute = false } = {}) {
    const pluginManagement = buildPluginManagementPlan({ plugins: PLUGINS, clis: CLIS_UP, execute, hostFilter: 'all', timeoutMs: 120000, launches });
    const pluginCleanup = buildPluginCleanupPlans({ hostParityIssues: HOST_PARITY_ISSUES, clis: CLIS_UP, execute, timeoutMs: 120000, launches });
    const actions = collectMutationActions({ pluginManagement, pluginCleanup });
    return { hash: computeMutationPlanHash(actions), actions, pluginManagement, pluginCleanup };
  }

  it('records the resolved launch beside the logical command it shows', () => {
    const { pluginManagement, actions } = launchHash(viaOverride('/opt/codex/bin/codex'));
    const codexPlan = pluginManagement.plans.find((plan) => plan.host === 'codex' && plan.status === 'planned');
    strictEqual(codexPlan.command, 'codex plugin marketplace add each4all/agentic-plugins', 'the owner sees the logical command');
    deepStrictEqual(codexPlan.argv, { command: 'codex', args: ['plugin', 'marketplace', 'add', 'each4all/agentic-plugins'] });
    deepStrictEqual(codexPlan.launch, { command: '/opt/codex/bin/codex', args_prefix: [] });
    deepStrictEqual(actions.find((a) => a.host === 'codex').launch, ['/opt/codex/bin/codex']);
    deepStrictEqual(actions.find((a) => a.area === 'plugin-cleanup').launch, ['claude'], 'the cleanup action hashes its launch too');
  });

  it('a changed override or shim target changes the hash; the same launches do not', () => {
    strictEqual(launchHash(bare).hash, launchHash(bare).hash);
    strictEqual(launchHash(bare).hash, launchHash(bare, { execute: true }).hash, 'still mode-invariant');
    notStrictEqual(launchHash(viaOverride('/opt/a/codex')).hash, launchHash(viaOverride('/opt/b/codex')).hash, 'override path');
    notStrictEqual(launchHash(viaShim('C:\\npm\\a\\cli.js')).hash, launchHash(viaShim('C:\\npm\\b\\cli.js')).hash, 'shim target');
    notStrictEqual(launchHash(bare).hash, launchHash(viaOverride('/opt/a/codex')).hash, 'an override set after the plan');
  });

  it('blocks the plans of a host CLI it could not resolve, with the reason naming the variable', () => {
    const { pluginManagement, pluginCleanup } = launchHash(unresolved, { execute: true });
    const codexPlans = pluginManagement.plans.filter((plan) => plan.host === 'codex');
    ok(codexPlans.length > 0);
    for (const plan of codexPlans) {
      strictEqual(plan.status, 'blocked');
      strictEqual(plan.executable, false);
      ok(plan.reason.includes('CODEX_BIN'), plan.reason);
      strictEqual(plan.launch, null);
    }
    strictEqual(pluginManagement.plans.find((plan) => plan.host === 'claude').status, 'planned', 'the other host is unaffected');
    strictEqual(pluginCleanup.plans[0].status, 'planned');
    const cleanupBlocked = launchHash({ ...bare, claude: { ok: false, name: 'claude', variable: 'CLAUDE_BIN', reason: 'peer CLI "claude": CLAUDE_BIN=x is not on PATH', detail: null } }, { execute: true }).pluginCleanup.plans[0];
    strictEqual(cleanupBlocked.status, 'blocked');
    ok(cleanupBlocked.next_step.includes('CLAUDE_BIN'), cleanupBlocked.next_step);
  });
});

describe('plugin-management-plan: recommendation computer composes purely (full chain, no source checkout)', () => {
  // buildPluginPlans iterates PLUGIN_NAMES and reads plugins[name].* — a machine
  // profile hands it probe facts, never a ./plugins read. A minimal all-names fixture
  // proves the chain runs pure + deterministic end to end.
  function doctorPluginsFixture() {
    const plugins = {};
    for (const name of PLUGIN_NAMES) {
      plugins[name] = { status: 'ok', source: { present: false }, installed: {}, cache: {}, marketplace: { claude: true, codex: true } };
    }
    // One plugin missing its codex marketplace registration → a real recommendation.
    plugins.engineer.marketplace = { claude: true, codex: false };
    plugins.engineer.source = { present: true, claude_manifest: { version: '0.7.0' } };
    return plugins;
  }

  it('buildPluginPlans → hash is deterministic across two independent runs', () => {
    const facts = deepFreeze(doctorPluginsFixture());
    const run = () => {
      const plugins = buildPluginPlans(facts, { codexPerPluginVerbList: ['add'], marketplaceRegistration: null });
      const pluginManagement = buildPluginManagementPlan({ plugins, clis: CLIS_UP, execute: false, hostFilter: 'all', timeoutMs: 120000 });
      const pluginCleanup = buildPluginCleanupPlans({ hostParityIssues: [], clis: CLIS_UP, execute: false, timeoutMs: 120000 });
      return computeMutationPlanHash(collectMutationActions({ pluginManagement, pluginCleanup }));
    };
    strictEqual(run(), run());
  });

  // ADR-0061 §Decision 4/7. The Codex currentness verdict comes from the probe's three
  // facts (`codex_install`), not from a version comparison the planner makes: a same-version
  // install whose bytes differ from the pin has no version gap at all.
  it('turns a Codex content mismatch or a behind install into a manual repair, never an executable upgrade', () => {
    for (const currentness of ['content-mismatch', 'behind']) {
      const facts = doctorPluginsFixture();
      facts.runtime = {
        status: 'ok',
        source: { present: true, claude_manifest: { version: '9.9.9' } },
        marketplace: { claude: true, codex: true },
        installed: { codex_resolved: { decision: 'installed', version: '0.1.0', enabled: true } },
        // A newer retained cache directory beside the listed one: the explanation must
        // name the version the verdict was reached on (the list's), not the newest cache.
        cache: { codex: { latest: { manifest_version: '0.3.0', path: '/c/runtime/0.3.0' } } },
        codex_install: { currentness, installed: { version: '0.1.0', source: 'plugin-list' } },
      };
      const registration = { codex: { catalog: { versions: { runtime: '0.1.0' }, targets: { runtime: { status: 'pinned', ref: 'plugin-runtime-v0.1.0', version: '0.1.0' } } } } };
      const plans = buildPluginPlans(deepFreeze(facts), { codexPerPluginVerbList: ['add'], marketplaceRegistration: registration });
      const codex = plans.runtime.recommendations.filter((rec) => rec.host === 'codex');
      const repair = codex.find((rec) => rec.action === 'repair-codex-install');
      ok(repair, `${currentness}: a repair follow-up`);
      strictEqual(repair.executable, false);
      ok(repair.detail.includes('plugin-runtime-v0.1.0'), repair.detail);
      ok(!repair.detail.includes('0.3.0'), `${currentness}: never the newest retained cache's version: ${repair.detail}`);
      if (currentness === 'behind') ok(repair.detail.includes('runtime 0.1.0 below'), repair.detail);
      const management = buildPluginManagementPlan({ plugins: plans, clis: CLIS_UP, execute: false, hostFilter: 'all', timeoutMs: 120000 });
      const followup = management.manual_followups.find((entry) => entry.id === 'codex-install-repair');
      ok(followup, `${currentness}: the repair reaches the manual follow-ups aggregate`);
      strictEqual(followup.status, 'advisory');
      ok(codex.every((rec) => rec.action !== 'upgrade-marketplace'), `${currentness}: no executable upgrade`);
    }
    // CONTROL: the same facts with a current install produce no repair — and the 9.9.9
    // source manifest is not a Codex target either.
    const facts = doctorPluginsFixture();
    facts.runtime = {
      status: 'ok',
      source: { present: true, claude_manifest: { version: '9.9.9' } },
      marketplace: { claude: true, codex: true },
      installed: { codex_resolved: { decision: 'installed', version: '0.1.0', enabled: true } },
      cache: { codex: { latest: { manifest_version: '0.1.0', path: '/c/runtime/0.1.0' } } },
      codex_install: { currentness: 'current' },
    };
    const plans = buildPluginPlans(deepFreeze(facts), { codexPerPluginVerbList: ['add'], marketplaceRegistration: null });
    deepStrictEqual(plans.runtime.recommendations.filter((rec) => rec.host === 'codex'), []);
  });

  it('keeps the repair beside the enable follow-up for a disabled install that is behind its pin', () => {
    const facts = doctorPluginsFixture();
    facts.runtime = {
      status: 'ok',
      source: { present: false },
      marketplace: { claude: true, codex: true },
      installed: { codex_resolved: { decision: 'disabled', version: '0.1.0', enabled: false } },
      cache: { codex: { latest: { manifest_version: '0.1.0', path: '/c/runtime/0.1.0' } } },
      codex_install: { currentness: 'behind', installed: { version: '0.1.0', source: 'plugin-list' } },
    };
    const registration = { codex: { catalog: { versions: { runtime: '0.2.0' }, targets: { runtime: { status: 'pinned', ref: 'plugin-runtime-v0.2.0', version: '0.2.0' } } } } };
    const plans = buildPluginPlans(deepFreeze(facts), { codexPerPluginVerbList: ['add'], marketplaceRegistration: registration });
    const actions = plans.runtime.recommendations.filter((rec) => rec.host === 'codex').map((rec) => rec.action);
    deepStrictEqual(actions, ['enable-plugin', 'repair-codex-install']);
    const enable = plans.runtime.recommendations.find((rec) => rec.action === 'enable-plugin');
    ok(!enable.detail.includes('Cache materialization is not the issue'), enable.detail);
    const management = buildPluginManagementPlan({ plugins: plans, clis: CLIS_UP, execute: false, hostFilter: 'all', timeoutMs: 120000 });
    ok(management.manual_followups.some((entry) => entry.id === 'codex-install-repair'));
  });

  it('C52: a Codex local override is not an absent registration: a manual follow-up, never an add', () => {
    const facts = doctorPluginsFixture();
    const local = { codex: { status: 'unknown', canonical: false, source_kind: 'local', flagged: 'local-source', catalog: { targets: {}, versions: {} } } };
    const actions = (registration) => buildPluginPlans(deepFreeze(facts), { codexPerPluginVerbList: ['add'], marketplaceRegistration: registration })
      .engineer.recommendations
      // The repo-catalog entry this fixture also asks for is another recommendation.
      .filter((rec) => rec.host === 'codex' && rec.action !== 'register-marketplace-entry').map((rec) => [rec.action, rec.executable]);
    deepStrictEqual(actions(local), [['local-override-manual', false]]);
    // CONTROL: with no registration at all, the add stays.
    deepStrictEqual(actions(null), [['add-marketplace', true]]);
  });

  it('C52: a retained canonical clone does not turn a Codex local override into an install', () => {
    const local = { codex: { status: 'unknown', canonical: false, source_kind: 'local', flagged: 'local-source', catalog: { targets: {}, versions: {} } } };
    const retained = { status: 'available', manifest_version: '0.7.0', path: '/h/.codex/.tmp/marketplaces/agentic-plugins/plugins/engineer' };
    const codexActions = (facts, registration) => buildPluginPlans(deepFreeze(facts), { codexPerPluginVerbList: ['add'], marketplaceRegistration: registration })
      .engineer.recommendations
      .filter((rec) => rec.host === 'codex' && rec.action !== 'register-marketplace-entry').map((rec) => [rec.action, rec.executable]);
    // The list is authoritative and reports the plugin not installed.
    const listed = doctorPluginsFixture();
    listed.engineer.cache = { codex_tmp_marketplace: retained };
    listed.engineer.installed = { codex_resolved: { decision: 'not_installed', version: null, enabled: null } };
    deepStrictEqual(codexActions(listed, local), [['local-override-manual', false]]);
    // CONTROL: the same retained clone under no local override is the executable add.
    deepStrictEqual(codexActions(listed, null), [['install-plugin', true]]);
    // The list could not decide: the cache fallback path.
    const fallback = doctorPluginsFixture();
    fallback.engineer.cache = { codex_tmp_marketplace: retained };
    deepStrictEqual(codexActions(fallback, local), [['local-override-manual', false]]);
    // CONTROL: without the override the fallback names the clone's materialization.
    deepStrictEqual(codexActions(fallback, null), [['materialize-plugin-cache', false]]);
  });

  it('C52: a local agentic-plugins row beside a canonical row under another name still blocks the install', () => {
    // From the marketplace-list output Codex prints with both registered, through the
    // planner: every command names agentic-plugins, which resolves to the local row.
    const fromList = (rows) => ({
      codex: parseMarketplaceRegistration({ host: 'codex', result: { status: 'available', format: 'json', stdout: JSON.stringify({ marketplaces: rows }) } }),
    });
    const LOCAL_ROW = { name: 'agentic-plugins', root: '/home/dev/each4all/agentic-plugins', marketplaceSource: { sourceType: 'local', source: '/home/dev/each4all/agentic-plugins' } };
    const GIT_ROW = { name: 'agentic-plugins-release', root: '/snap', marketplaceSource: { sourceType: 'git', source: 'https://github.com/each4all/agentic-plugins.git' } };
    const both = fromList([LOCAL_ROW, GIT_ROW]);
    strictEqual(both.codex.canonical, true, 'the canonical row is still the snapshot read');
    strictEqual(both.codex.local_override_named, true);
    const retained = { status: 'available', manifest_version: '0.7.0', path: '/h/.codex/.tmp/marketplaces/agentic-plugins/plugins/engineer' };
    const codexActions = (facts, registration) => buildPluginPlans(deepFreeze(facts), { codexPerPluginVerbList: ['add'], marketplaceRegistration: registration })
      .engineer.recommendations
      .filter((rec) => rec.host === 'codex' && rec.action !== 'register-marketplace-entry').map((rec) => [rec.action, rec.executable]);
    const listed = doctorPluginsFixture();
    listed.engineer.cache = { codex_tmp_marketplace: retained };
    listed.engineer.installed = { codex_resolved: { decision: 'not_installed', version: null, enabled: null } };
    deepStrictEqual(codexActions(listed, both), [['local-override-manual', false]]);
    const bare = doctorPluginsFixture();
    bare.engineer.installed = { codex_resolved: { decision: 'not_installed', version: null, enabled: null } };
    deepStrictEqual(codexActions(bare, both), [['local-override-manual', false]], 'no marketplace add either');
    // CONTROL: the canonical row alone keeps the executable install.
    const alone = fromList([{ ...GIT_ROW, name: 'agentic-plugins' }]);
    strictEqual(alone.codex.local_override_named, undefined);
    deepStrictEqual(codexActions(listed, alone), [['install-plugin', true]]);
  });

  it('names no entry shape in a register-marketplace-entry detail', () => {
    const plans = buildPluginPlans(deepFreeze(doctorPluginsFixture()), { codexPerPluginVerbList: ['add'], marketplaceRegistration: null });
    const register = plans.engineer.recommendations.find((rec) => rec.action === 'register-marketplace-entry' && rec.host === 'codex');
    ok(register, 'the fixture yields one');
    ok(!register.detail.includes('./plugins/'), register.detail);
  });

  it('exports the executable-action allowlists as the single authority', () => {
    ok(EXECUTABLE_PLUGIN_ACTIONS.has('install-plugin'));
    ok(EXECUTABLE_PLUGIN_ACTIONS.has('add-marketplace'));
    ok(EXECUTABLE_PLUGIN_CLEANUP_ACTIONS.has('uninstall-retired-plugin'));
  });
});

// C15: a `claude plugin list` that did not succeed leaves no row, and doctor records
// the list evidence `unknown`. With no cache either, the planner used to read that as
// an absence and plan an executable `claude plugin install`, hashed like the plan of a
// successful empty list. The install is now planned but never executable.
describe('plugin-management-plan: an install is not executed from unknown Claude list evidence', () => {
  function factsWithClaudeList(claudeList) {
    const plugins = {};
    for (const name of PLUGIN_NAMES) {
      plugins[name] = { status: 'ok', source: { present: false }, installed: { claude_list: claudeList }, cache: {}, marketplace: { claude: true, codex: true } };
    }
    return deepFreeze(plugins);
  }
  const claudeInstall = (claudeList, execute = false) => {
    const plugins = buildPluginPlans(factsWithClaudeList(claudeList), { codexPerPluginVerbList: ['add'], marketplaceRegistration: null });
    const pluginManagement = buildPluginManagementPlan({ plugins, clis: CLIS_UP, execute, hostFilter: 'all', timeoutMs: 120000 });
    return pluginManagement.plans.find((plan) => plan.host === 'claude' && plan.action === 'install-plugin' && plan.plugin === 'runtime');
  };

  it('a failed list: the install is blocked, not executable, in dry run and under execute', () => {
    for (const execute of [false, true]) {
      const plan = claudeInstall({ status: 'unknown', list_command_status: { status: 'unknown', exit_code: 1, error_code: null } }, execute);
      ok(plan, 'the install stays visible in the plan');
      strictEqual(plan.status, 'blocked');
      strictEqual(plan.executable, false);
      ok(/whether this plugin is installed is unknown/.test(plan.reason), plan.reason);
    }
  });

  it('CONTROL: a successful list that omits the plugin plans an executable install', () => {
    const plan = claudeInstall({ status: 'absent' });
    strictEqual(plan.status, 'planned');
    strictEqual(plan.executable, true);
  });

  // §1.6: a hash taken while the list could not decide must not admit the executable
  // install a later successful empty list plans. A successful list hashes as it did
  // before C15 (no inventory key on its actions).
  it('the unknown→absent transition changes the plan hash; a successful list carries no inventory key', () => {
    const hashFor = (claudeList) => {
      const plugins = buildPluginPlans(factsWithClaudeList(claudeList), { codexPerPluginVerbList: ['add'], marketplaceRegistration: null });
      const pluginManagement = buildPluginManagementPlan({ plugins, clis: CLIS_UP, execute: false, hostFilter: 'all', timeoutMs: 120000 });
      const actions = collectMutationActions({ pluginManagement, pluginCleanup: { plans: [] } });
      return { hash: computeMutationPlanHash(actions), actions };
    };
    const unknown = hashFor({ status: 'unknown', list_command_status: { status: 'unknown', exit_code: 1, error_code: null } });
    const absent = hashFor({ status: 'absent' });
    const install = (actions) => actions.find((a) => a.host === 'claude' && a.action === 'install-plugin' && a.plugin === 'runtime');
    strictEqual(install(unknown.actions).claude_inventory, 'unknown');
    ok(!Object.hasOwn(install(absent.actions), 'claude_inventory'), 'a successful list hashes as before');
    notStrictEqual(unknown.hash, absent.hash);
  });
});
