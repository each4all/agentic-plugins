// Runtime executor allowlist registry — the data half of the ADR-0035 §4
// active-execution boundary guard.
//
// ADR-0035 §4 ("Permanent ceiling") requires that "every executor action MUST
// appear in an allowlist registry; an AST/registry-based plugin-shape test
// (over the child-process / fs / network primitives, not a raw grep) MUST
// reject forbidden patterns ... that appear outside that registry."
//
// This module is the registry. `runtime-executor-scan.mjs` is the scanner that
// reads it; `test-runtime-executor-guard.mjs` is the plugin-shape test that
// runs the scanner over `plugins/runtime/scripts/**/*.mjs` and asserts
// conformance. Adding a new runtime executor (ADR-0035 §5 add-gate) means
// adding its entry here — until then the conformance test fails closed.
//
// Scope (approved Phase 1/3): the HARD gate is runtime-only. fs-mutation path
// scoping, a repo-wide advisory sweep, and full argv taint-tracking are
// explicit follow-ups (see plugins/runtime/docs/follow-ups.md), not v1.
//
// Every entry below is justified against an observed source site so the
// registry never grows looser than the code it describes.

// ---------------------------------------------------------------------------
// Capability imports
// ---------------------------------------------------------------------------

// Node modules whose import grants a process/network capability. A runtime
// script importing any of these MUST be a CAPABILITY_IMPORTERS entry, or the
// import-gate fails closed (catches a new file gaining raw exec/network reach).
export const WATCHED_CAPABILITY_MODULES = [
  'node:child_process', 'child_process',
  'node:http', 'http',
  'node:https', 'https',
  'node:http2', 'http2',
  'node:net', 'net',
  'node:tls', 'tls',
  'node:dgram', 'dgram',
  'node:dns', 'dns', 'node:dns/promises',
  // node:module grants createRequire, which re-opens synchronous `require()` of ANY
  // capability module (`createRequire(import.meta.url)('node:https')`) — a load path the
  // import-gate's static import/dynamic-import detection cannot see. Watching it fails
  // closed on that bypass (Codex plan-verify CRITICAL). No runtime script imports it.
  'node:module', 'module',
];

// The only runtime scripts permitted to import a capability module, and which
// primitives each may bind. Observed via `rg "from 'node:child_process'"`.
// compat.mjs was the one NETWORK importer here (a GET-only release-note fetch);
// ADR-0060 removed it, so no runtime script is a network capability importer
// now. The network-gate stays in the scanner as generic infrastructure, and its
// tests run against an injected registry rather than against a real file.
export const CAPABILITY_IMPORTERS = {
  // doctor.mjs:315 runCommand → spawn(command, args, {stdio}) — the shared exec
  // wrapper every other runtime executor reuses. Tier M1/H2 per ADR-0035 §2.
  'doctor.mjs': { modules: ['node:child_process'], primitives: ['spawn'] },
  // migrate-workflow-storage.mjs:678 defaultRunner → spawn('git', [...]) for a
  // read-only `git status` probe during dry-run. Tier M1.
  'migrate-workflow-storage.mjs': { modules: ['node:child_process'], primitives: ['spawn'] },
  // bootstrap.mjs defaultRunner → spawn(name, args, {stdio}) — the injected
  // probe runner for probeMachineHostState (name loops over {claude, codex} in
  // machine-probe's inspectCli) plus the node-subprocess runner for the settings
  // DRY-RUN plan-hash read and the §8.2 `doctor --record` proof delegation
  // (resume-only, explicit-answer-gated). Tier M1 per ADR-0046 §4; bootstrap
  // itself executes no plugin management (no second executor, ADR-0046 §5).
  'bootstrap.mjs': { modules: ['node:child_process'], primitives: ['spawn'] },
  // source-snapshot.mjs:109 execFile('git', ['-C', root, ...readArgs]) — git
  // read snapshot (rev-parse / status). Tier R0/M1.
  'source-snapshot.mjs': { modules: ['node:child_process'], primitives: ['execFile'] },
  // notify.mjs (the ADR-0040 §2 osascript notification emitter, spawn) was an
  // entry here until ADR-0064 R4n2 deleted it with the rest of notification.
  // retention-planner.mjs defaultGitTrackedFiles → execFile('git', ['-C', repoRoot,
  // 'ls-files', '-z']) — the ADR-0047 §7 read-only tracked-file enumeration for the
  // citation pin scan. Tier R0: read-only, injectable (tests pass gitTrackedFiles
  // and never spawn), single fixed verb-path pinned in ARGV_VERB_ALLOWLIST.git.
  'retention-planner.mjs': { modules: ['node:child_process'], primitives: ['execFile'] },
  // receiver-api.mjs gitBranchFallback → spawnSync('git', ['branch', '--show-current'])
  // — the ADR-0048 §2 statusline branch probe. Tier R0: read-only, fixed argv,
  // shell:false, 1.5s timeout, 4 KiB maxBuffer, scrubbed child env (PATH/HOME
  // only), cwd validated from the session document; the verb-path is the one
  // already pinned in ARGV_VERB_ALLOWLIST.git for the session-capture probe.
  //
  // Worth noting WHY this appears in the registry only now: the same spawn has
  // existed since ADR-0048, but it lived in receivers/agentic-statusline.mjs —
  // outside plugins/runtime/scripts/ and therefore outside this guard's scan.
  // Making the statusline a delegating shim moved that execution INTO the
  // guarded surface, so it is audited here rather than shipping unexamined in
  // an installed file.
  'receiver-api.mjs': { modules: ['node:child_process'], primitives: ['spawnSync'] },
};

// Raw child_process primitives. Any of these called in a file that is not a
// CAPABILITY_IMPORTERS entry → fail closed.
export const RAW_PROCESS_PRIMITIVES = [
  'spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork', 'execFileAsync',
];

// Network primitive member calls (on an http/https/net binding). They are allowed
// only in a network CAPABILITY_IMPORTERS entry, and there is none today (see the
// note on CAPABILITY_IMPORTERS). `fetch` is included so a `binding.fetch(` member
// call inside a network importer is also gated; the GLOBAL `fetch` (a bare call
// with no import to anchor on) is the global-fetch-gate's (Network egress below).
export const NETWORK_PRIMITIVES = ['get', 'request', 'connect', 'createConnection', 'createServer', 'fetch'];

// ---------------------------------------------------------------------------
// Network egress — none permitted
// ---------------------------------------------------------------------------

// No runtime script reaches the network since ADR-0064 retired tier E1, and the
// scanner holds that with rejections only:
//   - the import-gate rejects a static network module import in every file
//     that is not a CAPABILITY_IMPORTERS entry for that module (none is), and
//     the dynamic, escaped, createRequire and getBuiltinModule forms in every
//     file;
//   - the global-fetch-gate rejects every reference to the global `fetch`,
//     which has no import to anchor on (direct, aliased, member, computed or
//     reflective);
//   - the global-websocket-gate rejects a bare reference to the global
//     `WebSocket`; a member reference (`globalThis.WebSocket`) is not caught.
// These are a CI tripwire, not a sandbox: a determined author can still hide a
// reference from a token scanner (`globalThis['fet'+'ch']`, an escaped
// identifier in a USE position, `eval`) or edit this registry. Escaped
// identifiers in IMPORT and MODULE-SPECIFIER position are caught; a general
// check for them in a use position would flag legitimate `\u`-bearing regex
// character classes.
//
// Two tables used to permit one pinned request each: GLOBAL_FETCH_USERS (a
// direct `fetch(url, init)`) and PINNED_HTTPS_USERS (a `node:https` request,
// ADR-0041 §2d). notify.mjs was the last user of either, so they left with it,
// together with their validators and the pinned-https-gate. A future network
// user needs its own ADR and its own behavioral test of the request it sends
// (ADR-0035 §4): a static scan can tell that a file reaches the network, not
// where its request goes.

// ---------------------------------------------------------------------------
// Command origin (what binary is launched)
// ---------------------------------------------------------------------------

// Call names that originate or forward a command. Raw primitives plus the
// doctor.runCommand re-export chain (runner is the injected default) plus the
// per-file git wrappers and the settings command builder.
export const EXEC_CALL_NAMES = [
  ...RAW_PROCESS_PRIMITIVES,
  'runCommand', 'runner', 'runGit', 'execGit', 'defaultRunner', 'commandSpec',
];

// The only binaries runtime may launch as a literal command. `/usr/bin/osascript`
// (the ADR-0040 §2 fixed-argv notification dispatch in notify.mjs) left the list,
// and its ARGV_VERB_ALLOWLIST entry with it, when ADR-0064 R4n2 deleted notify.mjs.
export const ALLOWED_COMMAND_LITERALS = ['claude', 'codex', 'git'];

// Node itself, used to run agentic-plugins-owned scripts (engineer state.mjs,
// companions) inside ephemeral temp repos. Recognised as a member expression
// `process.execPath`; argv[0] is a script path, never a host-CLI verb, so Layer
// B's host-CLI verb allowlist does not apply to these calls.
export const NODE_COMMAND_SENTINEL = 'process.execPath';

// Command tokens that are identifiers (not literals) but human-verified safe,
// per file. lib/machine-probe.mjs inspectCli `runner(name, ...)` loops name over
// {claude, codex} (extracted from doctor.mjs for the machine-bootstrap probe seam).
// A `runCommand`/`spawn` with any OTHER bare identifier as its command fails the
// command-gate.
export const ALLOWED_COMMAND_VARIABLES = {
  'machine-probe.mjs': ['name'], // inspectCli(name, …) loops name over {claude, codex}
};

// Exec wrappers whose first positional is a passthrough parameter; the raw
// spawn/exec inside them uses that param, and the param's safety is enforced at
// the wrapper's CALL sites instead. doctor.runCommand(command,...) and
// migrate.defaultRunner(command,...) are the two. runCommand rebinds `command`
// and `args` to the resolved launch of `claude` or `codex` (C180,
// lib/host-cli-launch.mjs: a CLAUDE_BIN / CODEX_BIN override or a Windows npm
// shim's target), which only those two names reach.
export const EXEC_PASSTHROUGH_FNS = {
  'doctor.mjs': [{ fn: 'runCommand', param: 'command' }],
  'migrate-workflow-storage.mjs': [{ fn: 'defaultRunner', param: 'command' }],
  // bootstrap.defaultRunner(name, …) is the injected machine-probe runner (name
  // loops over {claude, codex} inside machine-probe's inspectCli) and the base
  // of defaultSubprocessRunner(scriptPath, …) → defaultRunner(process.execPath,
  // [scriptPath, …]) for the settings dry-run + doctor --record delegations.
  'bootstrap.mjs': [{ fn: 'defaultRunner', param: 'name' }],
};

// Wrappers that hardcode their command internally, so their call sites pass only
// argv. runGit (worktree.mjs) and execGit (source-snapshot.mjs) both wrap git.
export const COMMAND_HARDCODING_WRAPPERS = {
  runGit: 'git',
  execGit: 'git',
};

// Raw-primitive sites that FORWARD an already-validated argv parameter (a spread
// of a wrapper's args), so their argv is validated at the wrapper's call sites
// instead. source-snapshot.mjs execFile('git', ['-C', repoRoot, ...args]) is the
// implementation of execGit(repoRoot, args) — the literal subcommand is checked
// at each execGit(...) call. A NEW spread-argv primitive elsewhere is not exempt.
// `forwardsArgv`: the EXACT argv expression (whitespace-insensitive) the wrapper
// forwards. The site is exempt ONLY when its argv matches one of these exactly —
// a direct `callee('git', ['push', ...args])` does NOT match and is still gated
// (Codex review MAJOR #2: substring matching was too loose).
// `param` is the forwarded wrapper parameter. The exemption additionally
// requires that this identifier has NO local `const/let/var` definition in the
// file — so `const args = ['push']; runner('git', args)` is NOT exempt (it is a
// local literal, not the parameter), closing the exact-site gap (Codex re-review).
// `wrapper` is the enclosing forwarding function; the exemption applies ONLY to
// a forwarded call physically INSIDE that function body (scope-anchored, not
// file-wide), so a planted `const args = ['push']; runner('git', args)` elsewhere
// is never exempt and an unrelated `const args = ['status']` cannot break the
// real exemption (Codex re-review false-positive).
export const ARGV_FORWARDING_SITES = [
  {
    file: 'source-snapshot.mjs',
    callee: 'execFile',
    wrapper: 'execGit',
    forwardsArgv: ["['-C', repoRoot, ...args]"],
    justification: 'execGit implementation: execFile("git", ["-C", repoRoot, ...args]); validated at execGit call sites',
  },
  {
    file: 'worktree.mjs',
    callee: 'runner',
    wrapper: 'runGit',
    forwardsArgv: ['args'],
    justification: 'runGit implementation: runner("git", args); validated at runGit call sites',
  },
  {
    // ADR-0074 Decision 1 — the land grant resolver's read-only git reads; the
    // runner is doctor's runCommand, injected by interactive-continue.mjs.
    file: 'land-grant.mjs',
    callee: 'runner',
    wrapper: 'runGit',
    forwardsArgv: ['args'],
    justification: 'runGit implementation: runner("git", args); validated at runGit call sites',
  },
];

// Registered dynamic-argv projection sites: the command/argv are member
// expressions whose values flow from a separately-validated builder, so the
// call site itself is exempt from the literal command-gate. settings.mjs runs
// `runner(plan.argv.command, plan.argv.args)` where plan.argv comes from
// buildPluginCommand → commandSpec('claude'|'codex', <template>), which IS
// verb-path validated at its commandSpec sites.
export const ALLOWED_DYNAMIC_PROJECTIONS = [
  {
    file: 'settings.mjs',
    callee: 'runner',
    commandExpr: 'plan.argv.command',
    justification: 'argv flows from buildPluginCommand→commandSpec (validated at commandSpec sites)',
  },
];

// Call sites that pass host-CLI argv as inline object properties. lib/machine-probe.mjs
// (the machine-bootstrap probe seam, extracted from doctor.mjs) calls
// inspectCli('claude'|'codex', { versionArgs:[…], authArgs:[…], … }): the command is
// positional arg 0, and every array-literal property of the options object (arg 1) is
// argv to validate against that command. (There is no CLI_PROBES variable — the probe
// arrays are inline at the call.)
export const PROBE_CONFIGS = {
  'machine-probe.mjs': [
    { callee: 'inspectCli', commandArgIndex: 0, optionsArgIndex: 1 },
  ],
};

// ---------------------------------------------------------------------------
// Argv verb-path allowlist (Layer B)
// ---------------------------------------------------------------------------

// Per host-CLI, the allowed argv "verb-paths". Matching (see scan.mjs):
//   - a literal token must equal the argv token at that position;
//   - '*' matches exactly one variable target token (plugin name, ref, path);
//   - '...' (only as the final entry token) matches zero or more trailing
//     tokens, none of which may be in DANGEROUS_ARGV_TOKENS.
// An argv whose verb-path matches no entry for its command fails closed. This
// is what distinguishes `codex login status` (read probe, allowed) from a bare
// `codex login` (auth mutation, rejected) — the gap plan-verify surfaced.
export const ARGV_VERB_ALLOWLIST = {
  // doctor CLI_PROBES.claude + settings buildPluginCommand(claude) + retired cleanup.
  claude: [
    ['--version'], ['--help'],
    ['auth', 'status'],
    ['plugin', '--help'], ['plugin', 'list'], ['/plugin', 'list'],
    // machine-probe.mjs §1.2 marketplace-registration read probe. json-native on Claude
    // (contract §1.2); read-only, source-identity match, never a mutation.
    ['plugin', 'marketplace', 'list', '--json'],
    ['plugin', 'install', '*'],
    ['plugin', 'update', '*'],
    // 'plugin uninstall' is NOT a general verb here — it is governed solely by
    // ALLOWED_DESTRUCTIVE_TEMPLATES (the single §4 retired-cleanup exception).
  ],
  // doctor CLI_PROBES.codex + settings buildPluginCommand(codex).
  codex: [
    ['--version'], ['--help'],
    ['exec', '--help'],
    ['features', 'list'],
    ['login', 'status'],
    ['plugin', '--help'], ['plugin', 'list'], ['plugin', 'list', '--json'],
    ['plugin', 'list', '--available', '--json'], // C pre-flight policy probe (ADR-0035 §6)
    ['plugin', 'add', '*'], // C: codex plugin add <name>@agentic-plugins (ADR-0035 §5/§6, H2 install)
    ['plugin', 'marketplace', '--help'],
    // machine-probe.mjs §1.2 marketplace-registration read probe: prefer --json
    // (source identity as of Codex 0.139.0), text fallback for an older
    // Codex without --json. Both read-only, source-identity match, never a mutation.
    ['plugin', 'marketplace', 'list'], ['plugin', 'marketplace', 'list', '--json'],
    ['plugin', 'marketplace', 'add', '*'],
    ['plugin', 'marketplace', 'upgrade', '*'],
  ],
  // source-snapshot execGit + worktree runGit + migrate + doctor temp-repo init.
  // All read-only except `init` (ephemeral temp repo). `worktree` is restricted
  // to the read-only `list` subcommand — `worktree add/remove/prune` are NOT
  // here (line 190's `worktree add` is a manual recommendation object, never
  // executed). A `git push`/`config`/`clean` would fail closed.
  git: [
    ['--version'],
    ['rev-parse', '...'],
    ['status', '...'],
    // observeSessionGitFacts branch probe — the session-capture-contract.md §6
    // NORMATIVE branch observation for the ADR-0044 publisher (read-only;
    // detached HEAD ⇒ empty output). Exactly this two-token form; a bare
    // `git branch` (list) or any mutating branch subcommand still fails.
    ['branch', '--show-current'],
    // observeSessionGitFacts porcelain probe with optional index locks
    // DISABLED: a plain `git status` may refresh and write .git/index —
    // outside the publisher's declared session-capture write authority
    // (ADR-0035 M1; plan-verify peer). Exactly this leading global flag.
    ['--no-optional-locks', 'status', '...'],
    ['show-ref', '--verify', '*'],
    ['worktree', 'list', '...'],
    ['init', '-q', '-b', '*'],
    // retention-planner.mjs defaultGitTrackedFiles — the ADR-0047 §7 citation
    // pin scan's read-only tracked-file enumeration. `ls-files` never mutates;
    // `-z` is NUL-delimited output. Exact four-token literal (repoRoot → '*').
    ['-C', '*', 'ls-files', '-z'],
    // lib/machine-probe.mjs verifyPinnedTree — the ADR-0061 §Decision 4 content-identity
    // read: list the tree at a catalog-pinned commit from the registered Codex
    // marketplace clone's object store (never its working tree). Read-only, index locks
    // disabled, GIT_* redirect variables scrubbed from the child env. Exact literal:
    // clone root, 40-hex sha and plugin path are the three '*' positions.
    ['--no-optional-locks', '-C', '*', 'ls-tree', '-r', '-z', '*', '--', '*'],
    // lib/machine-probe.mjs readSnapshotRevisionDate — C54: the committer date of the
    // revision the registered Codex snapshot's install record names, from that clone's
    // repository. Read-only (`show -s` prints no diff), index locks disabled, signature
    // display off (`--no-show-signature`, which outranks a configured log.showSignature), the same scrubbed env as the identity read (no transport allowed).
    // Exact literal: the snapshot's .git and `<rev>^{commit}` are the two '*' positions.
    ['--no-optional-locks', '--git-dir', '*', 'show', '-s', '--no-show-signature', '--format=%cI', '*', '--'],
    // lib/land-grant.mjs (ADR-0074 Decision 1, item 5) — the grant resolver's
    // reads: the checkout's git directory and root, the remote's push URLs as
    // git expands them (pushurl, insteadOf and pushInsteadOf applied), and the
    // NAMES with their scopes (no values) of the effective configuration,
    // includes followed. Read-only; exact literals, the remote name the one '*'.
    ['rev-parse', '--absolute-git-dir', '--show-toplevel'],
    ['remote', 'get-url', '--push', '--all', '--', '*'],
    ['config', '--includes', '--show-scope', '--null', '--name-only', '--list'],
  ],
};

// Argv tokens that are NEVER legitimate in a runtime-built host-CLI argv array
// (auth mutation, sandbox/approval relaxation, hook-trust, session mutation,
// destructive verbs, Codex per-plugin config flags excluded by ADR-0035 §6).
// Checked against collected host-CLI argv arrays ONLY — never against prose,
// regex literals, or identifiers (those legitimately mention `--sandbox`,
// `remove`, etc.). Defense-in-depth behind the positive verb-path allowlist.
export const DANGEROUS_ARGV_TOKENS = [
  'login', 'logout', // bare auth flow (NOTE: 'login status' read probe is allowed by verb-path; bare 'login' as a sole/first verb is not)
  '--dangerously-bypass-approvals-and-sandbox',
  '--dangerously-bypass-approvals',
  '--dangerously-skip-permissions',
  '--yolo',
  '--sandbox', 'danger-full-access',
  'trust',
  'resume', 'fork', 'compact',
  'prune',
  // Codex config-injection / feature-toggle flags — ADR-0035 §6 requires the
  // `codex plugin add`/`list` argv template to EXCLUDE these (they could write
  // arbitrary config or toggle features = H3 escalation). None appear in any
  // current runtime host-CLI argv (git uses `-C`, not `-c`).
  '-c', '--config', '--enable', '--disable',
];

// Tokens from DANGEROUS_ARGV_TOKENS that ARE legitimate as a NON-leading token
// in a specific allowed verb-path (so the denylist does not contradict the
// allowlist). 'login' is allowed only in the exact ['login','status'] codex
// probe; 'logout' has no allowed path; everything else stays fully denied.
export const DANGEROUS_ARGV_EXCEPTIONS = [
  { command: 'codex', verbPath: ['login', 'status'] },
];

// ---------------------------------------------------------------------------
// The single permitted destructive (uninstall) executor — ADR-0035 §4
// ---------------------------------------------------------------------------

// "a general uninstall/remove/prune/delete ... only the ADR-approved,
// doctor-detected retired-plugin cleanup may exist." The retired-cleanup command
// template moved with buildPluginCleanupCommand out of settings.mjs into the pure
// plan-half lib (machine-bootstrap-contract.md §1.3 extraction 5):
// lib/plugin-management-plan.mjs commandSpec('claude', ['plugin','uninstall',
// `${plugin}@agentic-plugins`]). The executor that runs it (executePluginCleanupPlans
// → runner) stays in settings.mjs (ALLOWED_DYNAMIC_PROJECTIONS above).
export const ALLOWED_DESTRUCTIVE_TEMPLATES = [
  {
    file: 'plugin-management-plan.mjs',
    command: 'claude',
    verb: 'uninstall',
    targetSuffix: '@agentic-plugins',
    justification: 'retired/unknown agentic-plugins plugin cleanup (ADR-0035 §2 H2, §4 sole uninstall)',
  },
];

// ---------------------------------------------------------------------------
// The single permitted process-kill — ADR-0035 §4
// ---------------------------------------------------------------------------

// "runtime MAY terminate a child it spawned to enforce a finite timeout, and
// nothing else." doctor.mjs:328 child.kill('SIGTERM') inside runCommand's
// timeout timer. Any other `.kill(` / `process.kill(` / SIGKILL fails closed.
export const ALLOWED_KILL_SITES = [
  {
    file: 'doctor.mjs',
    receiver: 'child', // the spawn() return bound in runCommand
    signal: 'SIGTERM',
    form: "child.kill('SIGTERM')",
    justification: 'SIGTERM on self-spawned child to enforce runCommand timeout (ADR-0035 §4)',
  },
  {
    file: 'bootstrap.mjs',
    receiver: 'child', // the spawn() return bound in defaultRunner
    signal: 'SIGTERM',
    form: "child.kill('SIGTERM')",
    justification: 'SIGTERM on self-spawned child to enforce the bootstrap probe/subprocess runner timeout (ADR-0035 §4, ADR-0046 §4)',
  },
];

// ---------------------------------------------------------------------------
// Signal-0 liveness probes — NOT kills, and deliberately a separate list
// ---------------------------------------------------------------------------

// `process.kill(pid, 0)` sends NO signal. POSIX defines signal 0 as an
// existence/permission check: ESRCH means the process is gone, EPERM means it
// exists under another uid. It cannot terminate, stop, or signal anything — the
// only thing it shares with a kill is the function name, which is a Node/POSIX
// spelling accident.
//
// This is a SEPARATE list from ALLOWED_KILL_SITES, not an entry in it, because the
// two authorize different things: a kill site authorizes terminating a process,
// this authorizes asking whether one exists. Folding the probe into the kill list
// would make "runtime may terminate a child it spawned, and nothing else" quietly
// untrue, and the next reader of that list would have to re-derive which entries
// actually kill.
//
// The form is pinned exactly — `process.kill(<ident>, 0)`. A literal `0` second
// argument is the whole exemption; `process.kill(pid, sig)` where sig is a variable
// is NOT covered and still fails, because a variable could hold 'SIGKILL'.
export const ALLOWED_PID_LIVENESS_SITES = [
  {
    file: 'bootstrap-artifacts.mjs',
    form: 'process.kill(pid, 0)',
    justification:
      'stale family-lock reclaim needs to know whether the owning pid is gone; machine-bootstrap-contract.md §13 fixes this exact probe (ESRCH ⇒ gone, EPERM ⇒ exists) as the staleness rule, alongside the 10-minute age bound (ADR-0035 §4 — a liveness read, not a mutation)',
  },
  // doctor.mjs had a second entry for the egress intent-WAL blocker wording
  // (classifyClaimHolder, ADR-0048 residual (a)) until ADR-0064 R4n2 removed
  // the WAL; the same probe in doctor.mjs is a kill-gate finding again.
];

// ---------------------------------------------------------------------------
// Filesystem mutation modeling (ADR-0044 S3b — the ADR-0035 §5 registry
// extension the publish-session add-gate requires)
// ---------------------------------------------------------------------------

// Until this section, the guard modeled process/network/kill reach only and
// the registry header explicitly deferred "fs-mutation path scoping". The
// publish-session executor introduces new mutation primitives (O_EXCL lock
// creation, bounded temp writes, rename publication, scoped sweep deletion),
// so the registry now models the filesystem mutation surface: WHICH runtime
// script may import/call WHICH mutating fs primitive, the write-open shape
// (read-only or O_EXCL-create — overwrite/append opens bypass the temp+rename
// atomicity discipline), pinned recursive removals, and each file's declared
// write roots. Read-only fs use (readFile/readdir/lstat/stat/realpath/access)
// stays ungated. This is a token-level model, not a path-flow analysis —
// state-root declarations are drift-checked against the source's literal
// path segments, and the behavioral truth stays with each executor's tests
// (KEEP-ZERO-DEP: no AST dependency).

export const WATCHED_FS_MODULES = ['node:fs', 'fs', 'node:fs/promises', 'fs/promises'];

// Mutating primitives (async + callback/sync twins, plus the fd-anchored
// forms — plan-verify peer: `write`/`writev`/`ftruncate` were omitted).
// `open`/`openSync` are watched because they can create/truncate; the
// fs-open-gate then constrains every call site to read-only or
// O_EXCL-create shapes — which also bounds FileHandle methods (a handle
// opened read-only cannot write, so handle.writeFile is covered by the
// open-shape gate rather than name-anchored detection).
export const FS_MUTATION_PRIMITIVES = [
  'writeFile', 'appendFile', 'rename', 'rm', 'rmdir', 'unlink', 'mkdir', 'mkdtemp',
  'open', 'copyFile', 'cp', 'link', 'symlink', 'truncate', 'chmod', 'chown', 'lchmod',
  'lchown', 'utimes', 'lutimes', 'createWriteStream', 'watch',
  'write', 'writev', 'ftruncate', 'fchmod', 'fchown', 'futimes',
  'writeFileSync', 'appendFileSync', 'renameSync', 'rmSync', 'rmdirSync', 'unlinkSync',
  'mkdirSync', 'mkdtempSync', 'openSync', 'copyFileSync', 'cpSync', 'linkSync',
  'symlinkSync', 'truncateSync', 'chmodSync', 'chownSync', 'utimesSync',
  'writeSync', 'writevSync', 'ftruncateSync', 'fchmodSync', 'fchownSync', 'futimesSync',
];

// The only runtime scripts permitted to import/call mutating fs primitives,
// with the exact primitive set each may bind and the write roots it declares.
// `stateRoots` is the documented write surface, drift-checked segment-wise
// against the file's source (registry never looser than the code): a
// `HOME:`-prefixed root lives under ~/.agentic-plugins (machine-global,
// bootstrap-only per ADR-0046), `os-tmpdir` marks self-created mkdtemp
// scratch. Justifications cite the observed source sites.
export const FS_MUTATION_USERS = {
  // consensus run artifacts (task/prompt/raw/synthesis/decision files), and
  // (C163 D2a) the private, evidence-bounded copy of a prompt artifact that
  // `execute` hands the companion: a self-created mkdtemp scratch directory
  // under the OS tmpdir, recursively removed once the companion returns (the
  // pinned recursive-removal site below).
  'consensus.mjs': {
    primitives: ['mkdir', 'mkdtemp', 'rm', 'writeFile'],
    stateRoots: ['.agentic-plugins/runs/consensus', 'os-tmpdir'],
    justification: 'ADR-0024 consensus run artifacts under runs/consensus, plus the self-created mkdtemp scratch directory holding the bounded prompt copy a companion reads during execute, and its teardown (C163 D2a); the recorded artifact itself is never rewritten',
  },
  // context capture ledger + ADR-0044 session-capture slot (note staging,
  // publish-session slot/entry + O_EXCL lock + bounded sweep). `link` restores
  // a stale-lock claim that turned out to be another contender's fresh lock
  // without replacing any `.lock` (claimStaleSlotLock → restoreClaimedLock).
  'context.mjs': {
    primitives: ['link', 'mkdir', 'open', 'rename', 'rm', 'writeFile'],
    stateRoots: ['.agentic-plugins/runs/context', '.agentic-plugins/state/runtime/session-capture'],
    justification: 'context run ledger (runs/context) + ADR-0044 slot home: temp+rename writes, wx lock, own-temp sweep and note --clear removals (ADR-0044 §3 deletion grant), and the no-replace link(2) restore of a wrongly claimed slot lock inside the same lock directory',
  },
  // doctor run artifacts + ephemeral temp-repo probes (mkdtemp under the OS
  // tmpdir, recursively removed — the pinned recursive-removal site below).
  // `link`, `open` and `unlink` left this entry with the ADR-0048 residual
  // (a)/(b) egress intent WAL, and the egress-ack-proof temp repo with the
  // proof, when ADR-0064 R4n2 removed egress.
  'doctor.mjs': {
    primitives: ['mkdir', 'mkdtemp', 'rename', 'rm', 'writeFile'],
    stateRoots: ['.agentic-plugins/runs/doctor', 'os-tmpdir'],
    justification: 'doctor run artifacts (temp+rename atomic writeDoctorArtifact — the artifact bytes are hash-linked evidence, ADR-0048 §3; `rm` drops only the staged temp when the publish fails) + the self-created mkdtemp workflow-continuation proof repo and its teardown',
  },
  // ADR-0045 S7a entry-brief read layer: `open` is imported ONLY for
  // read-only TOCTOU-safe handle reads (O_RDONLY|O_NOFOLLOW|O_NONBLOCK +
  // fstat-on-handle + bounded read — the lstat→readFile pair it replaces was
  // swappable between check and read). No write flag is ever passed and no
  // state root is mutated; the module stays R0.
  'entry-brief-readers.mjs': {
    primitives: ['open'],
    stateRoots: [],
    justification: 'R0 entry-brief reader: read-only O_NOFOLLOW handle opens for TOCTOU-safe bounded reads; never a write flag, no mutation',
  },
  // ADR-0074 D6.4 context sensor: `openSync` only for the read-only,
  // no-follow, nonblocking handle of a Claude transcript (fstat-on-handle +
  // bounded tail read); never a write flag, no state root; the module is R0.
  'context-sensor.mjs': {
    primitives: ['openSync'],
    stateRoots: [],
    justification: 'R0 context sensor: readTail opens the session transcript O_RDONLY|O_NOFOLLOW|O_NONBLOCK with an fstat-on-handle regular-file check for a bounded tail read; never a write flag, no mutation',
  },
  'retention-planner.mjs': {
    primitives: ['open'],
    stateRoots: [],
    justification: "R0 retention planner: readBoundedRegularFile opens latest/live/cross-artifact pin sources read-only ('r') with an fstat-on-handle regular-file re-check for TOCTOU-safe bounded reads; never a write flag, no mutation (the fs-open-gate pins it read-only)",
  },
  'retention-apply.mjs': {
    primitives: ['mkdir', 'writeFile', 'rename', 'rm', 'rmSync', 'open'],
    stateRoots: ['.agentic-plugins/state/runtime/retention', '.agentic-plugins/runs'],
    justification: 'ADR-0047 §7 M1 retention-apply executor: write-ahead receipts + family lock under state/runtime/retention (mkdir/open-wx/writeFile/rename/rm), and the enumerated recursive removal of unpinned/over-cap/age-cleared run dirs under runs/<family> (rmSync recursive, the ALLOWED_RECURSIVE_REMOVALS site below); dry-run default, plan-hash-bound, containment + no-follow re-run at the destructive boundary',
  },
  'migrate-workflow-storage.mjs': {
    primitives: ['mkdir', 'rename', 'rm', 'writeFile'],
    stateRoots: ['.agentic-plugins/state'],
    justification: 'ADR-0025 explicit workflow-storage migration: legacy→canonical renames, non-recursive collision removal, migration receipt',
  },
  'settings.mjs': {
    primitives: ['mkdir', 'realpath', 'rename', 'rm', 'writeFile'],
    stateRoots: ['.agentic-plugins/config.toml', 'HOME:.agentic-plugins/config.toml', '.agentic-plugins/runs/settings'],
    justification: 'explicit --apply config.toml upsert AND removal (repo + user-global) and settings run artifacts. The config write is temp+rename ATOMIC because it is now a read-modify-write that can DELETE lines (`--unset`), so an interrupted in-place write would truncate the operator\'s config — `rename` publishes, and `rm` drops ONLY this process\'s own `<target>.agentic-tmp-<pid>` staging file when the publish fails. `realpath` resolves a symlinked config so the temp lands on the same filesystem as its rename target and so the report can DISCLOSE where the bytes actually went; a symlinked config is a legitimate dotfiles layout and is followed deliberately, never rewritten.',
  },
  // lib/ (basename-keyed like every other registry table)
  // ADR-0059 args-file reader, amended 2026-09-29 (ADR-0063 S0): after
  // reading, it removes the file and its directory — the ones the runbook's
  // own `mktemp -d "${TMPDIR:-/tmp}/agentic-args.XXXXXX"` step made — so no
  // runbook runs `rm`. Never recursive: unlink of `args.json`, then rmdir of
  // the now-empty directory.
  'args-file.mjs': {
    primitives: ['rmdirSync', 'unlinkSync'],
    stateRoots: ['os-tmpdir'],
    justification: 'ADR-0059 (amended 2026-09-29) consume-on-read cleanup: unlinkSync of the args.json just read and rmdirSync of its agentic-args.<suffix> directory, only when that directory sits directly under the temporary directory, holds nothing else, and neither is a symbolic link (removeReadArgsFile); any other path is read and left in place',
  },
  'bootstrap-artifacts.mjs': {
    primitives: ['link', 'mkdir', 'open', 'rename', 'rmdir', 'unlink', 'writeFile'],
    stateRoots: ['HOME:.agentic-plugins'],
    justification: 'ADR-0046 machine-global bootstrap run artifacts (manifests, fragments, proofs): temp+rename writes, hardlink family locks, bounded lock/temp cleanup',
  },
  // notify.mjs and lib/{egress-config, egress-launcher-plan, egress-semantics,
  // notification-plan, notify-schema}.mjs were entries here until ADR-0064 R4n2
  // deleted them; with them went every registered state root under
  // state/runtime/notify and the only `openSync`/`writeSync`/`utimesSync` users.
};

// The only recursive removals runtime may perform, pinned to the exact
// callee + first-argument identifier (the ALLOWED_KILL_SITES shape). A
// recursive:true removal anywhere else — or with any other target — fails
// closed: recursive deletion is the highest-blast-radius fs primitive and
// every legitimate site removes something the same file provably created.
export const ALLOWED_RECURSIVE_REMOVALS = {
  'consensus.mjs': [
    { callee: 'rm', target: 'promptDir', justification: 'C163 D2a: teardown of the self-created mkdtemp directory holding the evidence-bounded prompt copy executePeer hands the companion, in a finally once the companion returns' },
  ],
  'doctor.mjs': [
    // The pinned `rm(tempRepo, ...)` shape is the workflow-continuation proof
    // workspace's teardown. It also covered the egress-ack proof's ephemeral
    // notify-state repo until ADR-0064 R4n2 removed that proof.
    { callee: 'rm', target: 'tempRepo', justification: 'teardown of the self-created mkdtemp temp repo used for the workflow-continuation proof' },
  ],
  // notify.mjs (lockDir) and notify-schema.mjs (lockDir, tombstone) were
  // entries here until ADR-0064 R4n2 deleted both files.
  'retention-apply.mjs': [
    { callee: 'rmSync', target: 'runDir', justification: 'ADR-0047 §7 the ONE enumerated deletion: recursive removal of an unpinned/over-cap/age-cleared run directory under runs/<family>, gated by dry-run default + plan-hash binding + scan_complete + family lock + write-ahead receipt + containment/no-follow re-validated at the destructive boundary (validateDeletionTarget). Containment and no-follow are proven by the behavioral/mutation tests, not this static scan (ADR-0047 §7 enforcement-honesty)' },
  ],
};

// ---------------------------------------------------------------------------
// Retired with tier E1 (ADR-0064 R4n2) — delegated emitters, credential readers
// ---------------------------------------------------------------------------

// DELEGATED_EGRESS_EMITTERS pinned doctor.mjs's in-process `runEmit` import
// from notify.mjs (ADR-0048 §3, the egress-ack-proof executor's network reach
// without a network import). ADR-0064 R4n2 deleted notify.mjs and the proof, so
// the table and its guard went with them: no module exports `runEmit` any more.

// Named credential readers (ADR-0048 §4). That section allowlisted, in two
// tiers, the files whose source may read the egress credential VALUE out of an
// environment object (the E1 activation checker egress-config.mjs and the
// pinned emitter notify.mjs) and the files that may mention its KEY at all
// (those two, doctor.mjs's activation-fingerprint name input and
// egress-launcher-plan.mjs's placeholder rendering). ADR-0064 retired §4 with
// E1 and deleted or cleaned every one of those files, so both tiers are EMPTY.
// The guard stays: until the owner's cleanup (ADR-0064 Decision 9) the
// credential is still exported into the processes runtime runs in, and
// ADR-0048 §2 still requires the statusline shim to be credential-free. With
// empty tiers it asserts that no runtime script or receiver references the key
// or reads the value; a new entry needs a new ADR, as a new egress would.
//
// Like every table here this is a tripwire, not a sandbox: an alias of the key
// into a computed read is invisible to the regex.
export const CREDENTIAL_VALUE_READERS = {};

export const CREDENTIAL_KEY_REFERENCING_FILES = {};

// The runtime scripts the guard scans. Anything matching plugins/runtime/scripts
// recursively; listed explicitly so a deleted/renamed executor is visible.
export const RUNTIME_SCRIPT_GLOB_ROOT = 'plugins/runtime/scripts';

// The operator-home receiver/shim template directory — the statusline shim
// since ADR-0064 R4n2 deleted the Codex notify receivers. The credential guard
// scans it alongside scripts/ with a `receivers/`-qualified name: receivers
// install into the operator's ~/.agentic-plugins home and MUST stay
// credential-free (ADR-0048 §2's "credential-free" shim; the retired §4 said
// "statusline inline commands and shims MUST NOT read the credential
// variable"), so no receiver may ever appear in either credential tier above —
// a receiver referencing the key or reading the value fails closed with no
// allowlist row to hide behind.
export const RUNTIME_RECEIVER_GLOB_ROOT = 'plugins/runtime/receivers';
