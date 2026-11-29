// lib/caller-host.mjs — the host a runtime script runs from, the one rule
// doctor's engineer ladder and consensus's companion order share (C49,
// ADR-0061 §Decision 3).

import { describe, it } from 'node:test';
import { strictEqual } from 'node:assert/strict';
import { realpath, symlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { callerHostFromUrl } from '../../plugins/runtime/scripts/lib/caller-host.mjs';
import { tmpDir } from '../_tmp.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const runtimeScript = (root) => pathToFileURL(join(root, 'plugins', 'cache', 'agentic-plugins', 'runtime', '0.1.0', 'scripts', 'consensus.mjs')).href;

describe('caller host (C49)', () => {
  it('a script under the Claude cache is Claude-hosted', async (t) => {
    const home = await realpath(await tmpDir(t, 'caller-host-claude-'));
    strictEqual(callerHostFromUrl(runtimeScript(join(home, '.claude')), { env: {}, home }), 'claude');
  });

  it('a script under ~/.codex is Codex-hosted by default', async (t) => {
    const home = await realpath(await tmpDir(t, 'caller-host-codex-'));
    strictEqual(callerHostFromUrl(runtimeScript(join(home, '.codex')), { env: {}, home }), 'codex');
  });

  it('a custom CODEX_HOME moves the Codex trees, through either spelling of a symlink', async (t) => {
    const home = await realpath(await tmpDir(t, 'caller-host-custom-'));
    const real = await realpath(await tmpDir(t, 'caller-host-custom-codex-'));
    const link = join(home, 'codex-link');
    await symlink(real, link);
    for (const codexHome of [link, real]) {
      for (const root of [link, real]) {
        strictEqual(callerHostFromUrl(runtimeScript(root), { env: { CODEX_HOME: codexHome }, home }), 'codex', `${codexHome} / ${root}`);
      }
    }
    // The default ~/.codex no longer counts once CODEX_HOME names another tree.
    strictEqual(callerHostFromUrl(runtimeScript(join(home, '.codex')), { env: { CODEX_HOME: link }, home }), null);
  });

  it('a checkout, and a non-file URL, are no host', async (t) => {
    const home = await realpath(await tmpDir(t, 'caller-host-checkout-'));
    strictEqual(callerHostFromUrl(pathToFileURL(join(REPO_ROOT, 'plugins', 'runtime', 'scripts', 'consensus.mjs')).href, { env: {}, home }), null);
    strictEqual(callerHostFromUrl('data:text/javascript,0', { env: {}, home }), null);
    strictEqual(callerHostFromUrl('', { env: {}, home }), null);
  });
});
