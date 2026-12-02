// Codex hooks on Windows — designer, engineer, founder and orchestrator (C185).
//
// Each package's Codex hooks.json runs its hooks through
// `/bin/sh run-node-hook.sh <hook>.mjs`, and Windows has no /bin/sh. Codex
// (codex-rs 0.172.0, hooks/src/engine/discovery.rs) runs a handler's
// `commandWindows` in place of `command` on Windows, with `${PLUGIN_ROOT}`
// substituted. This file pins both commands of every handler exactly: the POSIX
// one unchanged, the Windows one `& node` on the package's own hook file, which
// must ship. There is no Windows CI job (owner policy, 2026-11-21).
//
// C186: Codex hands the Windows command to the session shell, PowerShell by
// default, which finds `node` on PATH and never in the hook's working
// directory (the session checkout). When Codex falls back to `cmd.exe /C`,
// cmd would look in that checkout before PATH, so a bare `node` could run a
// checkout's own node.cmd as the trusted hook. The call operator `&` keeps
// PowerShell's lookup and is a syntax error for cmd, which then runs nothing.
//
// One file guards the four packages, for the reason
// test-checkpoint-reinjection-contract.mjs gives: one guard per persona would
// repeat the one-of-N-copies defect in the tests.
//
// Limit: node is found through the PATH of the session environment Codex
// replays into the hook; nothing here can show that a machine has it there.

import { describe, it } from 'node:test';
import { ok, strictEqual, deepStrictEqual } from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PACKAGES = ['designer', 'engineer', 'founder', 'orchestrator'];
const EVENTS = { SessionStart: 'session-start.mjs', PreCompact: 'pre-compact.mjs', Stop: 'stop.mjs' };

describe('Codex hooks.json carries a Windows command for every handler', () => {
  for (const pkg of PACKAGES) {
    it(`${pkg}: the POSIX command is unchanged and commandWindows runs the same shipped hook through node`, async () => {
      const hooks = JSON.parse(await readFile(resolve(REPO_ROOT, 'plugins', pkg, 'adapters/codex/hooks/hooks.json'), 'utf8'));
      deepStrictEqual(Object.keys(hooks.hooks).sort(), Object.keys(EVENTS).sort());
      for (const [event, file] of Object.entries(EVENTS)) {
        const handlers = hooks.hooks[event].flatMap((group) => group.hooks);
        strictEqual(handlers.length, 1, `${pkg} ${event}: one handler`);
        const [handler] = handlers;
        strictEqual(handler.type, 'command');
        strictEqual(
          handler.command,
          `/bin/sh "\${PLUGIN_ROOT}/adapters/codex/hooks/run-node-hook.sh" "\${PLUGIN_ROOT}/adapters/codex/hooks/${file}"`,
          `${pkg} ${event}: the POSIX command keeps the Node resolver wrapper`,
        );
        strictEqual(
          handler.commandWindows,
          `& node "\${PLUGIN_ROOT}/adapters/codex/hooks/${file}"`,
          `${pkg} ${event}: commandWindows runs the hook through PowerShell's call operator and node, with no POSIX shell`,
        );
        const shipped = await stat(resolve(REPO_ROOT, 'plugins', pkg, 'adapters/codex/hooks', file));
        ok(shipped.isFile(), `${pkg} ${event}: ${file} ships in the package`);
      }
    });
  }
});
