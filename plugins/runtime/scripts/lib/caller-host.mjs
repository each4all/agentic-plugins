// Which host a runtime script runs from: the one rule doctor and consensus
// share (ADR-0061 §Decision 3, C49).
//
// A runtime installed by a host lives under that host's trees: its versioned
// install cache, or a marketplace clone it installs from. Code under them is
// that host's, never a checkout; a checkout elsewhere under the host's home is
// still a checkout. No wrapper passes a host, so the script's own path and the
// resolved $CODEX_HOME are the evidence. doctor's engineer ladder and
// consensus's companion lookup both start from the host this returns.
//
// Filesystem only, as the callers' seams are: no env read here (the caller
// hands it in), no spawn.

import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveCodexHome } from './state-readers.mjs';

// The trees each host installs into and clones marketplaces into. Only these
// trees: the Codex marketplace clone is listed to REFUSE it as a checkout, never
// to resolve code from it (tests/plugin-shape/test-no-snapshot-locators.mjs).
export function hostTrees({ env, home }) {
  const codexHome = resolveCodexHome(env, home);
  return {
    claude: {
      roots: [
        join(home, '.claude', 'plugins', 'cache'),
        join(home, '.claude', 'plugins', 'marketplaces'),
      ],
    },
    codex: {
      roots: [
        join(codexHome, 'plugins', 'cache'),
        join(codexHome, '.tmp', 'marketplaces'),
      ],
    },
  };
}

// Canonical form: the nearest existing ancestor is realpath'd and the rest
// re-appended, so a symlinked prefix (macOS /var -> /private/var, a symlinked
// ~/.codex) compares equal on both sides even when the tail does not exist.
// A resolved plugin root is returned canonical too: the plugins' CLIs compare
// argv[1] with Node's canonical module path and silently do nothing when a
// symlink makes the two differ.
export function realOrResolvedPath(path) {
  let head = resolve(path);
  const tail = [];
  for (;;) {
    try {
      return join(realpathSync(head), ...tail.reverse());
    } catch {
      const parent = dirname(head);
      if (parent === head) return resolve(path);
      tail.push(basename(head));
      head = parent;
    }
  }
}

function isStrictlyWithin(child, parent) {
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

// The length of the most specific root in `roots` that holds `path`, compared
// both as spelled and canonically (a path reached through a symlink, or a tree
// symlinked elsewhere, still counts); 0 when none holds it.
export function rootOwnership(path, roots) {
  const spelled = resolve(path);
  const canonical = realOrResolvedPath(path);
  let best = 0;
  for (const root of roots) {
    const spelledRoot = resolve(root);
    const canonicalRoot = realOrResolvedPath(root);
    if (isStrictlyWithin(spelled, spelledRoot)) best = Math.max(best, spelledRoot.length);
    if (isStrictlyWithin(canonical, canonicalRoot)) best = Math.max(best, canonicalRoot.length);
  }
  return best;
}

// 'codex' | 'claude' when `selfPath` lies in that host's trees, else null (a
// checkout). When both hosts' trees hold it, the more specific root wins.
export function callerHostOf(selfPath, trees) {
  if (!selfPath) return null;
  const codex = rootOwnership(selfPath, trees.codex.roots);
  const claude = rootOwnership(selfPath, trees.claude.roots);
  if (codex === 0 && claude === 0) return null;
  return codex >= claude ? 'codex' : 'claude';
}

// The file path of a module URL, or null when it is not a file URL.
export function selfPathOf(selfUrl) {
  if (typeof selfUrl !== 'string' || selfUrl.length === 0) return null;
  try {
    return fileURLToPath(selfUrl);
  } catch {
    return null;
  }
}

// The host a script whose module URL is `selfUrl` runs from, under the home and
// $CODEX_HOME the caller resolved: 'claude', 'codex' or null (a checkout).
export function callerHostFromUrl(selfUrl, { env, home }) {
  return callerHostOf(selfPathOf(selfUrl), hostTrees({ env, home }));
}
