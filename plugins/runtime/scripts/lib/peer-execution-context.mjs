// The peer execution context: the FILESYSTEM-ONLY inputs a cross-host peer dispatch
// needs — which companion script to spawn, and which model/effort to hand it.
//
// Moved verbatim out of doctor.mjs (the `lib/state-readers.mjs` precedent) so
// `consensus.mjs` can resolve those two values without invoking `runDoctor`. It used
// to call runDoctor for exactly `companions.directions[k].selected.path` and
// `model_effort.directions[k].{model,effort}.value`, paying ~3.1s of host-CLI probing
// it never read — 14 `claude`/`codex` processes, each of which received the ambient
// egress credential that `settings.mjs` then stripped before its own runDoctor call
// (ADR-0041 §2b/§2c; the strip went with egress, ADR-0064 Decision 1).
//
// This module takes NO `env`, NO `runner` and NO `now`, and its import allowlist is pinned
// by `tests/runtime/test-peer-execution-context.mjs` (a `child_process` scan alone would
// not catch an import of doctor's `runCommand`). Together those make probing through this
// seam impossible by accident — not impossible in principle: a future author could still
// import a spawner here, and the allowlist test is what would stop them at review time.
//
// Doctor behavior is unchanged: doctor.mjs re-imports these and re-exports
// CONTRACT_COMPATIBLE_MAJOR, so its public surface is identical.
// Runtime-internal import only — the ADR-0010 §5 import ban is cross-plugin.
//
// Companion candidates follow ADR-0061 §Decision 3. Each direction reads the
// versioned install cache of the host it starts from — the Claude cache for
// Claude -> Codex, the Codex cache (under $CODEX_HOME) for Codex -> Claude —
// manifest-verified, newest first. There is no repository candidate: the
// companions under a checkout are reached only through the explicit
// development override (`companionsOverride`, the caller's
// AGENTIC_COMPANIONS_ROOT), which replaces the caches rather than preceding
// them, so an installed runtime whose caches are empty never runs repository
// code by accident. The Codex marketplace clone (~/.codex/.tmp/marketplaces/…)
// tracks the repository's main branch and is never a candidate. Every candidate
// path is canonical: the companion's CLI entry guard compares argv[1] with Node's
// canonical module path and silently does nothing through a symlink spelling (a
// symlinked CODEX_HOME, or an override that names a link).
//
// Two orders read those caches (C49). The DIRECTIONS above are keyed by peer:
// the Claude -> Codex companion from the Claude cache, the Codex -> Claude one
// from the Codex cache. doctor diagnoses each direction that way, and the
// model/effort settings stay per peer. EXECUTION, when the caller names the
// host it runs from (`callerHost`), follows Decision 3's order for that host:
// both companions from the caller's own cache, then from the other host's only
// when the caller's holds no companions install at all. An install there that
// is unusable blocks rather than crossing, and a crossing is reported
// (`cross_host_fallback`). A checkout caller (`callerHost` null) keeps the
// direction lookup, one cache per peer; the override replaces both orders.

import { readdir, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

import { readJsonIfExists, readTextIfExists } from './state-readers.mjs';
import { semverCompare } from './semver.mjs';

export const CONTRACT_COMPATIBLE_MAJOR = 0;

/**
 * Resolve everything a peer dispatch needs, from the filesystem alone.
 * Returns the same two sections doctor embeds as `report.companions` and
 * `report.model_effort`.
 *
 * `codexHome` honors `$CODEX_HOME` (machine-bootstrap-contract.md §2/§10.2); it is passed
 * as an already-resolved path so this env-free seam never reads `env` itself. It defaults
 * to `~/.codex` for callers that do not thread it. `companionsOverride` is the value of
 * the caller's AGENTIC_COMPANIONS_ROOT, passed in for the same reason: a directory holding
 * both companion scripts, used INSTEAD of the install caches (ADR-0061 §Decision 3's
 * development path). Null or empty means the caches.
 */
export async function resolvePeerExecutionContext({
  repoRoot,
  homeDir,
  codexHome = join(homeDir, '.codex'),
  companionsOverride = null,
  callerHost = undefined,
  explicitModel = null,
  explicitEffort = null,
}) {
  const [companions, modelEffort] = await Promise.all([
    inspectCompanionContract({ repoRoot, homeDir, codexHome, companionsOverride, callerHost }),
    inspectModelEffort({ repoRoot, homeDir, explicitModel, explicitEffort }),
  ]);
  return { companions, model_effort: modelEffort };
}

// Each host's companions install cache, and the companion script each peer
// runs through. The direction of a peer is the host its companion starts from.
const HOST_CACHES = {
  claude: {
    baseDir: ({ homeDir }) => join(homeDir, '.claude', 'plugins', 'cache', 'agentic-plugins', 'companions'),
    manifestRel: join('.claude-plugin', 'plugin.json'),
    source: 'claude-cache',
  },
  codex: {
    baseDir: ({ codexHome }) => join(codexHome, 'plugins', 'cache', 'agentic-plugins', 'companions'),
    manifestRel: join('.codex-plugin', 'plugin.json'),
    source: 'codex-cache',
  },
};
const PEER_COMPANIONS = {
  codex: { filename: 'codex-companion.mjs', direction: 'claude_to_codex', directionHost: 'claude', label: 'Claude -> Codex' },
  claude: { filename: 'claude-companion.mjs', direction: 'codex_to_claude', directionHost: 'codex', label: 'Codex -> Claude' },
};
const OTHER_HOST = { claude: 'codex', codex: 'claude' };

async function inspectCompanionContract({ repoRoot, homeDir, codexHome, companionsOverride, callerHost }) {
  const contractPath = join(repoRoot, 'companions', 'contract.md');
  const contractText = await readTextIfExists(contractPath);
  const contractVersion = contractText.ok ? parseContractDocVersion(contractText.text) : null;
  const override = typeof companionsOverride === 'string' && companionsOverride.length > 0 ? companionsOverride : null;
  // One inspection per host cache and peer, shared by both orders.
  const inspected = new Map();
  const inspectHostPeer = async (host, peer) => {
    const key = `${host}:${peer}`;
    if (!inspected.has(key)) {
      const cache = HOST_CACHES[host];
      const { filename, label } = PEER_COMPANIONS[peer];
      inspected.set(key, inspectCompanionDirection({
        label,
        peer,
        filename,
        candidates: await latestVersionedScriptCandidates({
          baseDir: cache.baseDir({ homeDir, codexHome }),
          scriptRel: join('scripts', filename),
          manifestRel: cache.manifestRel,
          source: cache.source,
        }),
        contractVersion,
      }));
    }
    return inspected.get(key);
  };
  const inspectDirection = async (peer) => {
    const { filename, label, directionHost } = PEER_COMPANIONS[peer];
    return override
      ? inspectCompanionDirection({ label, peer, filename, candidates: overrideCandidates(override, filename), contractVersion })
      : inspectHostPeer(directionHost, peer);
  };
  const directions = {
    claude_to_codex: await inspectDirection('codex'),
    codex_to_claude: await inspectDirection('claude'),
  };
  const result = {
    contract_path: contractText.ok ? contractPath : null,
    contract_version: contractVersion,
    compatible_major: CONTRACT_COMPATIBLE_MAJOR,
    override: override ? { variable: 'AGENTIC_COMPANIONS_ROOT', path: override } : null,
    directions,
  };
  if (callerHost !== undefined) {
    const peers = {};
    for (const peer of Object.keys(PEER_COMPANIONS)) {
      peers[peer] = await resolveExecutionCompanion({
        peer, callerHost, override, directions, homeDir, codexHome, inspectHostPeer,
      });
    }
    result.execution = { caller_host: callerHost ?? 'checkout', peers };
  }
  return result;
}

// The companion a dispatch from `callerHost` runs for `peer` (C49, ADR-0061
// §Decision 3): the override when set; the direction's cache for a checkout
// caller; else the caller's own cache, then the other host's only when the
// caller's has no companions install (its candidates are the manifest-verified
// installs). An install that holds no usable companion blocks.
async function resolveExecutionCompanion({ peer, callerHost, override, directions, homeDir, codexHome, inspectHostPeer }) {
  const { direction, directionHost, filename } = PEER_COMPANIONS[peer];
  const tried = (host) => ({ source: HOST_CACHES[host].source, path: HOST_CACHES[host].baseDir({ homeDir, codexHome }) });
  const shaped = (inspection, sources, crossHostFallback) => ({
    peer,
    filename,
    status: inspection.status === 'available' ? 'available'
      : inspection.candidates.length > 0 ? 'blocked' : 'not_installed',
    selected: inspection.selected,
    candidates: inspection.candidates,
    sources_tried: sources,
    cross_host_fallback: crossHostFallback,
  });
  if (override) {
    return shaped(directions[direction], [{ source: 'env-override', path: override }], false);
  }
  if (callerHost !== 'claude' && callerHost !== 'codex') {
    return shaped(directions[direction], [tried(directionHost)], false);
  }
  const sources = [];
  for (const host of [callerHost, OTHER_HOST[callerHost]]) {
    sources.push(tried(host));
    const inspection = await inspectHostPeer(host, peer);
    if (inspection.candidates.length === 0) continue;
    return shaped(inspection, sources, host !== callerHost);
  }
  return shaped({ status: 'not_installed', selected: null, candidates: [] }, sources, false);
}

// The development override names a directory holding the companion scripts
// (the source tree's companions/, or any copy of it). It must be absolute, as
// every AGENTIC_*_ROOT override is; a relative value is reported as blocked
// rather than resolved against whatever the working directory happens to be.
function overrideCandidates(override, filename) {
  if (!isAbsolute(override)) {
    return [{ path: override, source: 'env-override', invalid: 'AGENTIC_COMPANIONS_ROOT must be an absolute path' }];
  }
  return [{ path: join(override, filename), source: 'env-override' }];
}

async function latestVersionedScriptCandidates({ baseDir, scriptRel, manifestRel, source }) {
  let entries;
  try {
    entries = await readdir(baseDir, { withFileTypes: true });
  } catch (err) {
    // A cache that is not there holds no install. One that cannot be read may
    // hold one: it blocks, so no lookup takes it for absent and crosses hosts.
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return [];
    return [{ path: baseDir, source, invalid: `the ${source} cannot be read (${err?.code ?? 'error'})` }];
  }
  const candidates = [];
  const unreadable = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(baseDir, entry.name, manifestRel);
    const manifest = await readJsonIfExists(manifestPath);
    if (!manifest.ok) {
      // A directory with no manifest is no install. A manifest that cannot be
      // read or parsed may be one: it blocks, as an unreadable cache does, so
      // no lookup takes it for absent and crosses hosts (ADR-0061 §Decision 3).
      if (manifest.reason === 'ENOENT' || manifest.reason === 'ENOTDIR') continue;
      // readJsonIfExists reports a filesystem error by its code, and a parse
      // error by its message.
      const code = typeof manifest.reason === 'string' && /^(E|ERR_)[A-Z0-9_]+$/.test(manifest.reason) ? manifest.reason : 'malformed JSON';
      unreadable.push({ path: manifestPath, source, invalid: `the companions manifest cannot be read (${code})` });
      continue;
    }
    const json = manifest.json;
    if (json === null || typeof json !== 'object' || Array.isArray(json) || typeof json.name !== 'string' || json.name === '') {
      // Parsed, but no manifest: it names no plugin, so it may be this one.
      unreadable.push({ path: manifestPath, source, invalid: 'the companions manifest cannot be read (no plugin name)' });
      continue;
    }
    if (json.name !== 'companions') continue;
    const version = typeof manifest.json.version === 'string' ? manifest.json.version : entry.name;
    candidates.push({ version, path: join(baseDir, entry.name, scriptRel) });
  }
  candidates.sort((a, b) => semverCompare(b.version, a.version));
  return [...candidates.map((c) => ({ path: c.path, source })), ...unreadable];
}

async function inspectCompanionDirection({ label, peer, filename, candidates, contractVersion }) {
  const seen = new Set();
  const inspected = [];
  for (const candidate of candidates) {
    if (seen.has(candidate.path)) continue;
    seen.add(candidate.path);
    const preflight = candidate.invalid
      ? { status: 'blocked', reason: candidate.invalid }
      : await preflightCompanionScript(candidate.path, contractVersion);
    const path = candidate.invalid ? candidate.path : await realpath(candidate.path).catch(() => candidate.path);
    inspected.push({ path, source: candidate.source, ...preflight });
  }
  const selected = inspected.find((c) => c.status === 'available') ?? null;
  return {
    label,
    peer,
    filename,
    status: selected ? 'available' : inspected.some((c) => c.status === 'blocked') ? 'blocked' : 'not_installed',
    selected,
    candidates: inspected,
  };
}

async function preflightCompanionScript(path, contractVersion) {
  const text = await readTextIfExists(path);
  if (!text.ok) return { status: 'missing', reason: text.reason };
  const scriptVersion = parseScriptContractVersion(text.text);
  const hasPromptFile = /['"]prompt-file['"]|--prompt-file/.test(text.text);
  const scriptMajor = scriptVersion ? Number.parseInt(scriptVersion.split('.')[0], 10) : null;
  const contractMajor = contractVersion ? Number.parseInt(contractVersion.split('.')[0], 10) : CONTRACT_COMPATIBLE_MAJOR;
  const compatible = hasPromptFile && scriptMajor === contractMajor && scriptMajor === CONTRACT_COMPATIBLE_MAJOR;
  // A companion imports its sibling cli-entry.mjs (C180, C48); without it the
  // script cannot load, whatever its contract says. Node resolves the sibling
  // beside the file the path leads to, so it is looked for there. One that
  // imports no sibling, as releases before C180 did not, needs none.
  let missingSibling = null;
  const dir = dirname(await realpath(path).catch(() => path));
  for (const m of text.text.matchAll(/(?:\bfrom\s*|^\s*import\s*)['"]\.\/([\w.-]+\.mjs)['"]/gm)) {
    const found = await stat(join(dir, m[1])).then((s) => s.isFile(), () => false);
    if (!found) { missingSibling = m[1]; break; }
  }
  const usable = compatible && missingSibling === null;
  return {
    status: usable ? 'available' : 'blocked',
    contract_version: scriptVersion,
    has_prompt_file: hasPromptFile,
    compatible,
    reason: !compatible
      ? 'missing --prompt-file support or incompatible CONTRACT_VERSION major'
      : missingSibling ? `imports ./${missingSibling}, which is missing beside it` : null,
  };
}

function parseContractDocVersion(text) {
  const match = text.match(/Version\*\*:\s*`?v?([0-9]+\.[0-9]+\.[0-9]+)/i);
  return match?.[1] ?? null;
}

function parseScriptContractVersion(text) {
  const match = text.match(/CONTRACT_VERSION\s*=\s*['"]([0-9]+\.[0-9]+\.[0-9]+)['"]/);
  return match?.[1] ?? null;
}

async function inspectModelEffort({ repoRoot, homeDir, explicitModel, explicitEffort }) {
  const repoConfigPath = join(repoRoot, '.agentic-plugins', 'config.toml');
  const userConfigPath = join(homeDir, '.agentic-plugins', 'config.toml');
  const repoConfig = await readTextIfExists(repoConfigPath);
  const userConfig = await readTextIfExists(userConfigPath);
  const repoDefaults = repoConfig.ok ? parseRuntimeConfigToml(repoConfig.text) : {};
  const userDefaults = userConfig.ok ? parseRuntimeConfigToml(userConfig.text) : {};
  const directions = {
    claude_to_codex: resolveModelEffortForPeer({
      peer: 'codex',
      explicitModel,
      explicitEffort,
      repoDefaults,
      userDefaults,
    }),
    codex_to_claude: resolveModelEffortForPeer({
      peer: 'claude',
      explicitModel,
      explicitEffort,
      repoDefaults,
      userDefaults,
    }),
  };
  return {
    resolution_order: [
      'explicit command flags',
      'workflow/subtask override',
      'repo-local .agentic-plugins/config.toml',
      'user-global ~/.agentic-plugins/config.toml',
      'host-native default',
    ],
    explicit: {
      model: explicitModel,
      effort: explicitEffort,
    },
    workflow_override: {
      status: 'not_observed',
      reason: 'doctor v0.1 reads current files and ledgers but does not infer a workflow/subtask override unless a future runtime field records one',
    },
    repo_config: {
      path: repoConfigPath,
      status: repoConfig.ok ? 'available' : 'missing',
      keys: Object.keys(repoDefaults).sort(),
    },
    user_config: {
      path: userConfigPath,
      status: userConfig.ok ? 'available' : 'missing',
      keys: Object.keys(userDefaults).sort(),
    },
    directions,
  };
}

// A DELIBERATE private twin of `lib/runtime-config.mjs`'s exported parser: the two have
// different semantics and must not be merged. It was private in doctor.mjs and stays
// private here.
function parseRuntimeConfigToml(text) {
  const result = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line || line.startsWith('[')) continue;
    const match = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*("?)(.*?)\2\s*$/);
    if (!match) continue;
    const key = match[1].replace(/[.-]/g, '_');
    const value = match[3].trim();
    if (value) result[key] = value;
  }
  return result;
}

function resolveModelEffortForPeer({ peer, explicitModel, explicitEffort, repoDefaults, userDefaults }) {
  return {
    model: resolveOneSetting({
      explicit: explicitModel,
      repoDefaults,
      userDefaults,
      keys: [`${peer}_model`, 'model'],
    }),
    effort: resolveOneSetting({
      explicit: explicitEffort,
      repoDefaults,
      userDefaults,
      keys: [`${peer}_effort`, 'effort'],
    }),
  };
}

function resolveOneSetting({ explicit, repoDefaults, userDefaults, keys }) {
  if (explicit) return { value: explicit, source: 'explicit command flags' };
  for (const key of keys) {
    if (repoDefaults[key]) return { value: repoDefaults[key], source: `repo config ${key}` };
  }
  for (const key of keys) {
    if (userDefaults[key]) return { value: userDefaults[key], source: `user config ${key}` };
  }
  return { value: null, source: 'host-native default' };
}
