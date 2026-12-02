# Codex hooks

Codex CLI loads bundled plugin hooks when the plugin is enabled and generic
`[features].hooks` (default on) is set. The dedicated `plugin_hooks` feature
flag was removed in Codex ~0.134; only legacy Codex 0.130–0.133 required
`[features].plugin_hooks = true` (stage-aware gate per ADR-0030).
The persona's Codex manifest exposes `./adapters/codex/hooks/hooks.json`, so
Codex plugin management can show host-specific lifecycle commands without
routing through Claude adapter paths. Automatic execution still depends on the
packaged hook passing Codex `/hooks` review/trust in the active host session.

## Files

- `session-start.mjs` — emits the same `[<persona>-active-metadata]`
  summary as the Claude SessionStart hook when Codex starts after compact.
- `pre-compact.mjs` — writes `last_snapshot + host_history` with
  `host=codex` before compact.
- `stop.mjs` — runs the same `last_snapshot + host_history` write
  that Claude's automatic Stop hook performs. Skills may still invoke
  this script as a fallback final step on Codex when plugin hooks are
  disabled, not yet trusted, or not active in the current session, e.g.:

  ```bash
  node "${PLUGIN_ROOT}/adapters/codex/hooks/stop.mjs"
  ```

  (Plugin-hook absence is non-fatal per ADR-0011 §4 — the workflow file
  itself is the authoritative state; this manual invocation is the
  Codex-side fallback accelerator.)
- Every hook validates the persona declaration (`persona.json`) first and
  does nothing when it is missing or broken. The git and stdin helpers the
  hooks share live in `scripts/lib/hook-helpers.mjs`, which both host
  adapters import, so neither adapter reaches into the other's tree.
- `run-node-hook.sh` — hook-entry wrapper used by `hooks.json` so automatic
  Codex hook execution can find Node from common version-manager locations
  even when the host hook runner does not inherit a login-shell `PATH`.

## Windows

Windows has no `/bin/sh`, so every handler in `hooks.json` also carries
`commandWindows`, which Codex runs in place of `command` on Windows. It is
`& node "<hook>.mjs"`, with no POSIX shell and no wrapper. Codex hands it to
the session shell, which on Windows is PowerShell (`pwsh`, else Windows
PowerShell 5.1), and runs it in the session's working directory, the checkout.
PowerShell's call operator `&` runs `node` as PowerShell finds commands: from
`PATH`, not from the current directory, so a `node.exe` or `node.cmd` at the
checkout's root is not the hook. **Limit:** this holds only while the session
`PATH` is trusted: a `PATH` entry that points into the checkout, or a relative
one, is searched like any other.

**cmd.exe.** Codex runs the hook with `cmd.exe /c` when it finds no
PowerShell, and with `%COMSPEC% /C` when the session has no single local
environment. cmd looks
for a bare `node` in the current directory before `PATH`, so a plain
`node "<hook>.mjs"` could run a checkout's own `node.cmd` as the trusted hook.
For cmd the leading `&` is a syntax error: the hook fails and nothing runs.
**Limit:** under that fallback the hooks do not run, and Codex shows each as
failed. The workflow itself is unaffected (ADR-0011 §4, as above).

Codex starts the hook with a cleared environment and replays its session
environment into it, so Node is found through that environment's `PATH`: the
Node installer, nvm-windows, Volta, Scoop, Chocolatey and winget all put it on
the user or system `PATH`, which a Windows session inherits. **Limit:** a Node
that only a shell profile activates (fnm without a persistent `PATH` entry,
for example) is not found, since Codex runs PowerShell with `-NoProfile`.
Unlike `run-node-hook.sh`, which exits 0 when it finds no Node, the command
then fails and Codex shows each hook as failed. Put Node on the user `PATH` to
fix it.

## Diagnostics

Use `$runtime:doctor` to verify whether the installed Codex CLI reports
generic `hooks` and the `plugin_hooks` stage (`removed` on current Codex),
whether the persona's manifest exposes hooks, and
whether the installed plugin cache carries the manifest-declared hook file.
