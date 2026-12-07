// plugins/runtime/scripts/lib/land-grant.mjs
//
// ADR-0074 Decision 1, items 4 and 5 — the land grant resolver. A remote write
// of an interactive continuation (a push, a pull request written, a merge) is
// granted only when the effective level is `land` and the write's destination
// binds to exactly one repository the owner listed in the user-global config.
//
// The binding is the whole of what the write uses, not a repository name: the
// checkout (its canonical root and git directory), the remote, the exact
// effective push URL and the repository the writer binds gh to
// (host/owner/name). Its digest lets a writer that read the grant once
// require, at its next write, that nothing in it changed (a push URL rewritten
// to another URL of the same repository included).
//
// What this module reads, and what it leaves to the writer:
//   - git only, through the injected runner (lib callers pass doctor's
//     runCommand): the checkout root and git directory, the remote's push
//     URLs, the names and scopes of the effective configuration. No network:
//     gh's repository is an INPUT, the `--repo` target the writer passes to
//     gh; a runtime network read would need an ADR of its own (ADR-0035).
//   - nothing is cached: every call re-reads the config and git. The push URL
//     is read on both sides of the configuration read, and the whole read is
//     done twice, the policy last, so a grant revoked or lowered, or a
//     destination changed, so that what the grant depends on (the checkout,
//     the push URL, the screened transport settings, the effective policy)
//     differs between its first and final read, answers not granted; a
//     change that leaves those as they were is not seen. A change after the final read of a value (the last
//     configuration read for the transport settings, the last push URL read
//     for the URL), like one after the answer, is the writer's window: it
//     asks again immediately before each write, with the digest it was given.
//   - the writer's part (README § Interactive continuation): ask immediately
//     before each remote write; push with `--no-recurse-submodules` (a
//     submodule's remote is not the granted destination) and
//     `-c http.followRedirects=false` (git would otherwise follow an https
//     redirect to another host for the rest of the push); confirm with gh that
//     the canonical repository (`gh repo view --json nameWithOwner`) is the
//     granted one, since a transferred repository redirects.
//
// What the grant is, and is not: a policy check on the continuation's own
// writes, made from what git and the owner's files say, so that a cloned
// repository cannot widen what the owner allowed. It is not a sandbox against
// code the owner or the agent runs. Known limits, each the owner's
// configuration or code rather than the repository's: the owner's ssh
// configuration can map a host to another (`HostName`, `Port`); the owner's
// global git configuration (the one HOME or XDG_CONFIG_HOME selects) is not
// examined; and a pre-push hook (`.git/hooks`, `core.hooksPath`) runs as
// the push runs.
//
// Qualifying transports (the ones a grant can cover): https (default port or
// 443) and ssh (ssh:// on the default port or 22, ssh.github.com also on 443,
// or git's scp form), in a narrow spelling: a lower-case scheme, no
// percent-encoding, query, fragment, whitespace or control character, and a
// path of exactly owner/name. Anything else (a `<helper>::` remote helper,
// file://, git://, a local path, another scheme or port) is not granted. So is
// a checkout whose own configuration (local or worktree scope, includes
// followed, conditional ones as git evaluates them) can redirect or weaken
// the transport, and an environment that overrides the repository, git's
// configuration, the ssh or proxy command, TLS verification or gh's
// repository. The owner's user-global git configuration stays the owner's, and
// so do the standard proxy variables (an https proxy tunnels the TLS session;
// it cannot change the verified host).

import { createHash } from 'node:crypto';
import os from 'node:os';

import {
  loadInteractiveContinueConfig,
  normalizeRepositoryHost,
  parseRepositoryIdentity,
  sameRepositoryIdentity,
} from './runtime-config.mjs';

// Why a grant is or is not given: a closed set.
export const LAND_GRANT_REASONS = Object.freeze([
  'granted',
  'remote-invalid', 'gh-repo-required', 'gh-repo-invalid', 'expect-invalid',
  'environment-override', 'checkout-unresolved',
  'autopilot', 'config-fail-closed', 'level-off', 'level-local', 'grants-invalid',
  'unresolvable-destination', 'ambiguous-destination', 'unqualified-transport',
  'transport-override', 'destination-unreadable',
  'gh-repo-mismatch', 'not-listed', 'binding-changed',
]);

// Variables that select another repository, checkout or git configuration
// (an injected core.worktree moves the checkout; git's discovery also reads
// the object store's location). They change which checkout,
// and so which policy, a read sees: both `level` and `grant` refuse them.
// Presence counts, an empty value included.
const CHECKOUT_VARS = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM',
  'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM',
];
const CHECKOUT_RE = /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/;
// Variables that choose the ssh or proxy command, weaken TLS, replace git's
// helpers, pick gh's repository, or change what a push reads (the index,
// the ref namespace). They leave the checkout and its
// policy as they are, so only `grant` refuses them. Presence counts: git
// reads some of them (GIT_SSL_NO_VERIFY) by presence alone.
const TRANSPORT_VARS = [
  'GIT_INDEX_FILE', 'GIT_NAMESPACE',
  'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT', 'GIT_PROXY_COMMAND',
  'GIT_SSL_NO_VERIFY', 'GIT_SSL_CAINFO', 'GIT_SSL_CAPATH', 'GIT_SSL_CERT', 'GIT_SSL_KEY', 'GIT_EXEC_PATH',
  'GH_REPO', 'GH_HOST',
];

const definedNames = (env, test) => Object.keys(env ?? {}).filter((k) => test(k) && env[k] !== undefined).sort();

/** The checkout-selecting variables `env` defines (any value, empty included), sorted. */
export function checkoutOverrides(env = {}) {
  return definedNames(env, (k) => CHECKOUT_VARS.includes(k) || CHECKOUT_RE.test(k));
}

/** Every variable a grant refuses: the checkout-selecting ones and the transport ones, sorted. */
export function environmentOverrides(env = {}) {
  return definedNames(env, (k) => CHECKOUT_VARS.includes(k) || CHECKOUT_RE.test(k) || TRANSPORT_VARS.includes(k));
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The configuration names that can send a push elsewhere than its URL says,
 * or weaken or reroute its transport: the ssh and proxy commands, the ssh
 * variant, TLS verification and certificates, an http proxy, extra headers,
 * redirects, name resolution, and the remote's own transport overrides.
 * Names are matched as git prints them: section and variable lower-cased, a
 * subsection as written (so `remote.Origin.*` is not `remote.origin.*`).
 */
export function transportOverrideNames(names, remote) {
  const remoteRe = new RegExp(`^remote\\.${escapeRe(remote)}\\.(receivepack|uploadpack|vcs|proxy|proxyauthmethod)$`);
  const plain = /^(core\.(sshcommand|gitproxy)|ssh\.variant)$/;
  const http = /^http\.(?:(.+)\.)?(proxy|proxyauthmethod|sslverify|sslcainfo|sslcapath|sslbackend|sslcert|sslkey|curloptresolve|extraheader|followredirects)$/;
  const found = new Set();
  for (const name of names) {
    if (plain.test(name)) found.add(name);
    const m = http.exec(name);
    // A URL-scoped name is reported without its URL, which may carry a
    // credential: the closed form `http.<url>.<variable>`.
    if (m) found.add(m[1] === undefined ? `http.${m[2]}` : `http.<url>.${m[2]}`);
    const r = remoteRe.exec(name);
    if (r) found.add(`remote.<remote>.${r[1]}`);
  }
  return [...found].sort();
}

// What a qualifying URL may carry anywhere: no percent-encoding (git decodes
// before it splits the authority), query, fragment, backslash, whitespace or
// control character.
const UNSAFE_URL_CHARS = /[%?#\\\s\x00-\x1f\x7f]/;
const SEGMENT = '[A-Za-z0-9_.-]+';
const URL_RE = new RegExp(`^(https|ssh)://(?:([A-Za-z0-9._~-]+)(?::[^@/]*)?@)?([A-Za-z0-9.-]+)(?::(\\d+))?/(${SEGMENT})/(${SEGMENT})/?$`);
const SCP_RE = new RegExp(`^(?:([A-Za-z0-9._~-]+)@)?([A-Za-z0-9.-]+):/?(${SEGMENT})/(${SEGMENT})/?$`);

/**
 * A push URL's transport and repository: {ok: true, transport, host, owner,
 * name} or {ok: false, reason}. Only https and ssh in the narrow spelling the
 * header names qualify; a URL git would read differently is refused, never
 * re-read leniently.
 */
export function parsePushUrl(url) {
  const s = String(url ?? '');
  if (s === '') return { ok: false, reason: 'unresolvable-destination' };
  // git's remote-helper syntax, `<transport>::<address>`.
  if (/^[A-Za-z][A-Za-z0-9+.-]*::/.test(s)) return { ok: false, reason: 'unqualified-transport' };
  const hasScheme = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(s);
  if (UNSAFE_URL_CHARS.test(s)) return { ok: false, reason: 'unqualified-transport' };
  let transport;
  let rawHost;
  let owner;
  let name;
  if (hasScheme) {
    const m = URL_RE.exec(s);
    if (!m) {
      return { ok: false, reason: /^(https|ssh):\/\//.test(s) ? 'unresolvable-destination' : 'unqualified-transport' };
    }
    [, transport, , rawHost, , owner, name] = m;
    const port = m[4] ?? '';
    rawHost = rawHost.toLowerCase().replace(/\.$/, '');
    if (transport === 'https' && port !== '' && port !== '443') return { ok: false, reason: 'unqualified-transport' };
    if (transport === 'ssh' && port !== '' && port !== '22' && !(port === '443' && rawHost === 'ssh.github.com')) return { ok: false, reason: 'unqualified-transport' };
  } else {
    // git's scp form, `[user@]host:path`: a host of at least two characters
    // (one is a Windows drive) with no slash before the colon.
    const m = SCP_RE.exec(s);
    if (!m || m[2].length < 2) return { ok: false, reason: 'unqualified-transport' };
    transport = 'ssh';
    [, , rawHost, owner, name] = m;
    rawHost = rawHost.toLowerCase().replace(/\.$/, '');
  }
  if (name.toLowerCase().endsWith('.git')) name = name.slice(0, -4);
  const identity = parseRepositoryIdentity(`${normalizeRepositoryHost(rawHost)}/${owner}/${name}`);
  if (!identity) return { ok: false, reason: 'unresolvable-destination' };
  return { ok: true, transport, ...identity };
}

/** The digest a writer passes back to require an unchanged binding. */
export function bindingDigest(binding) {
  const canonical = JSON.stringify([
    binding.checkout, binding.git_dir, binding.remote, binding.push_url,
    binding.host, binding.owner.toLowerCase(), binding.name.toLowerCase(),
    binding.gh_repo.toLowerCase(),
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

// The binding as printed: never the push URL itself (it may carry
// credentials), only its transport and the repository it names.
function publicBinding(binding) {
  const { push_url: _pushUrl, ...rest } = binding;
  return rest;
}

// A runner that throws or answers malformed is a failed read, never an
// exception: the resolver's contract is one report on every path. A success
// needs `ok` exactly true and a string stdout; nothing of stderr is kept.
async function runGit({ cwd, runner, env, args }) {
  try {
    const result = await runner('git', args, { cwd, env });
    const ok = result?.ok === true;
    const stdout = result?.stdout;
    if (!ok || typeof stdout !== 'string') return { ok: false, stdout: '' };
    return { ok: true, stdout };
  } catch {
    return { ok: false, stdout: '' };
  }
}

// Output lines exactly as git printed them: one trailing newline removed per
// line, nothing trimmed. Null when the output is not newline-terminated.
function exactLines(stdout) {
  const text = String(stdout ?? '');
  if (text === '' || !text.endsWith('\n')) return null;
  return text.slice(0, -1).split('\n');
}

const CONTROL = /[\x00-\x1f\x7f]/;

// git's own answer to where the checkout is, from `cwd`: {top, gitDir} or null.
async function readCheckout({ cwd, runner, env }) {
  const out = await runGit({ cwd, runner, env, args: ['rev-parse', '--absolute-git-dir', '--show-toplevel'] });
  if (!out.ok) return null;
  const lines = exactLines(out.stdout);
  if (!lines || lines.length !== 2 || lines.some((l) => l === '' || CONTROL.test(l))) return null;
  return { gitDir: lines[0], top: lines[1] };
}

/**
 * The checkout as git resolves it from `repoRoot`: {checkout, gitDir} or null.
 * The root and git directory read from `repoRoot` must be what git reads from
 * the root itself, so a `core.worktree` that names another directory (whose
 * own repository git would use from there) resolves nothing.
 */
export async function resolveCheckout({ repoRoot, runner, env = process.env }) {
  if (typeof repoRoot !== 'string' || repoRoot === '') return null;
  const from = await readCheckout({ cwd: repoRoot, runner, env });
  if (!from) return null;
  const again = await readCheckout({ cwd: from.top, runner, env });
  if (!again || again.top !== from.top || again.gitDir !== from.gitDir) return null;
  return { checkout: from.top, gitDir: from.gitDir };
}

/** The checkout's root as git resolves it (see resolveCheckout), or null. */
export async function resolveCheckoutRoot(args) {
  return (await resolveCheckout(args))?.checkout ?? null;
}

// The remote's push URLs as git resolves them: {ok, reason, detail, url}.
// Details are closed sentences: git's own message may quote a URL.
async function readPushUrl({ checkout, remote, runner, env }) {
  const pushes = await runGit({ cwd: checkout, runner, env, args: ['remote', 'get-url', '--push', '--all', '--', remote] });
  if (!pushes.ok) return { ok: false, reason: 'unresolvable-destination', detail: `git cannot resolve a push URL for ${remote}` };
  const urls = exactLines(pushes.stdout);
  if (!urls) return { ok: false, reason: 'unresolvable-destination', detail: `${remote} has no push URL` };
  if (urls.length > 1) return { ok: false, reason: 'ambiguous-destination', detail: `${remote} pushes to ${urls.length} URLs` };
  return { ok: true, url: urls[0] };
}

// The destination a push through `remote` uses, read from git: {ok, reason,
// detail, push_url, overrides}. The push URL is read on both sides of the
// configuration read and must not change between them, so the URL and the
// names checked come from one configuration state (a URL rewritten just
// before the configuration read is caught by the read after it).
async function readDestination({ checkout, remote, runner, env }) {
  const before = await readPushUrl({ checkout, remote, runner, env });
  if (!before.ok) return before;
  // One configuration read, every scope, includes followed (conditional ones
  // as git evaluates them here): a name counts when git reports it in the
  // checkout's own scopes, local or worktree.
  const listed = await runGit({ cwd: checkout, runner, env, args: ['config', '--includes', '--show-scope', '--null', '--name-only', '--list'] });
  if (!listed.ok) return { ok: false, reason: 'destination-unreadable', detail: 'git cannot list the checkout\'s configuration' };
  // With --null, git separates the scope and the name by NUL too: the output
  // is scope, name, scope, name, ..., each NUL-terminated.
  const names = [];
  const fields = String(listed.stdout ?? '').split('\0');
  if (fields.pop() !== '' || fields.length % 2 !== 0) {
    return { ok: false, reason: 'destination-unreadable', detail: 'git config --show-scope --null printed an unexpected shape' };
  }
  for (let i = 0; i < fields.length; i += 2) {
    if (fields[i] === 'local' || fields[i] === 'worktree') names.push(fields[i + 1]);
  }
  const after = await readPushUrl({ checkout, remote, runner, env });
  if (!after.ok) return after;
  if (after.url !== before.url) return { ok: false, reason: 'binding-changed', detail: `the push URL of ${remote} changed while the configuration was read` };
  return { ok: true, push_url: before.url, overrides: transportOverrideNames(names, remote) };
}

// A remote name the resolver can pass to git: not empty, not option-shaped,
// no control character. Whether it names a remote is git's to judge (its
// `remote get-url -- <name>` refuses one it does not accept, which reads
// unresolvable-destination): a grammar copied here only drifts from git's.
function validRemoteName(remote) {
  return typeof remote === 'string' && remote !== '' && !remote.startsWith('-') && !/[\x00-\x1f\x7f]/.test(remote);
}

// What the policy says, as the grant depends on it: a change between two
// reads is a changed binding.
const policySnapshot = (config) => JSON.stringify([config.ok, config.level, config.reason, config.grants, config.grant_errors]);

/**
 * Whether a remote write through `remote` of the checkout at `repoRoot` is
 * granted, for a writer that binds gh to `ghRepo` (host/owner/name). Never
 * throws. Returns {granted, reason, detail, level, binding, binding_digest}:
 * binding {checkout, git_dir, remote, transport, host, owner, name, gh_repo}
 * once the destination resolved, else null (the push URL itself is never
 * printed); binding_digest only when granted. `expectBindingDigest`, when
 * given, must equal the binding's digest.
 */
export async function resolveLandGrant({
  repoRoot,
  remote = 'origin',
  ghRepo = null,
  expectBindingDigest = null,
  homeDir = os.homedir(),
  env = process.env,
  runner,
} = {}) {
  const out = { granted: false, reason: null, detail: null, level: 'off', binding: null, binding_digest: null };
  const deny = (reason, detail = null) => Object.assign(out, { granted: false, reason, detail, binding_digest: null });

  if (!validRemoteName(remote)) return deny('remote-invalid', `remote ${JSON.stringify(remote)} is not a remote name`);
  if (ghRepo === null || ghRepo === undefined || ghRepo === '') return deny('gh-repo-required', 'the writer must name the repository it binds gh to (host/owner/name)');
  const gh = parseRepositoryIdentity(ghRepo);
  // Not echoed: a URL passed by mistake may carry a credential.
  if (!gh) return deny('gh-repo-invalid', 'the gh repository is not host/owner/name');
  if (expectBindingDigest !== null && !/^[0-9a-f]{64}$/.test(String(expectBindingDigest))) return deny('expect-invalid', 'the expected binding digest is not 64 lower-case hex digits');
  const overrides = environmentOverrides(env);
  if (overrides.length > 0) return deny('environment-override', `the environment sets ${overrides.join(', ')}`);

  const resolved = await resolveCheckout({ repoRoot, runner, env });
  if (!resolved) return deny('checkout-unresolved', `git cannot resolve one checkout at ${repoRoot}`);
  const { checkout, gitDir } = resolved;
  const loadPolicy = () => loadInteractiveContinueConfig({ repoRoot: checkout, homeDir, env });

  const config = loadPolicy();
  out.level = config.level;
  if (config.level !== 'land') {
    if (config.reason === 'autopilot') return deny('autopilot', 'inert under an autopilot run');
    if (!config.ok) return deny('config-fail-closed', config.errors.join('; '));
    return deny(config.level === 'local' ? 'level-local' : 'level-off', `the effective level is ${config.level} (${config.reason})`);
  }
  if (config.grant_errors.length > 0) return deny('grants-invalid', config.grant_errors.join('; '));
  if (config.grants.length === 0) return deny('not-listed', 'no repository is listed in interactive_continue_land_grants');

  const dest = await readDestination({ checkout, remote, runner, env });
  if (!dest.ok) return deny(dest.reason, dest.detail);
  const parsed = parsePushUrl(dest.push_url);
  if (!parsed.ok) return deny(parsed.reason, `the push URL of ${remote} is not a qualifying destination`);
  const binding = {
    checkout,
    git_dir: gitDir,
    remote,
    transport: parsed.transport,
    push_url: dest.push_url,
    host: parsed.host,
    owner: parsed.owner,
    name: parsed.name,
    gh_repo: `${gh.host}/${gh.owner}/${gh.name}`,
  };
  out.binding = publicBinding(binding);
  if (dest.overrides.length > 0) return deny('transport-override', `the checkout's own configuration sets ${dest.overrides.join(', ')}`);
  if (!sameRepositoryIdentity(parsed, gh)) return deny('gh-repo-mismatch', `the push goes to ${parsed.host}/${parsed.owner}/${parsed.name}, but gh is bound to ${binding.gh_repo}`);
  const listed = config.grants.filter((g) => sameRepositoryIdentity(g, parsed));
  if (listed.length !== 1) return deny('not-listed', `${parsed.host}/${parsed.owner}/${parsed.name} is not in interactive_continue_land_grants`);

  // Read everything again, the policy last, after the final git read: a
  // change while this call ran is a changed binding.
  const checkoutAgain = await resolveCheckout({ repoRoot, runner, env });
  const again = await readDestination({ checkout, remote, runner, env });
  const configAgain = loadPolicy();
  if (!checkoutAgain || checkoutAgain.checkout !== checkout || checkoutAgain.gitDir !== gitDir
    || !again.ok
    || again.push_url !== dest.push_url
    || again.overrides.join('\n') !== dest.overrides.join('\n')
    || policySnapshot(configAgain) !== policySnapshot(config)) {
    out.level = configAgain.level;
    return deny('binding-changed', 'the checkout, the destination, the level or the grant changed while the grant was read');
  }
  const digest = bindingDigest(binding);
  if (expectBindingDigest !== null && expectBindingDigest !== digest) return deny('binding-changed', 'the binding differs from the one the writer read before');
  return Object.assign(out, { granted: true, reason: 'granted', detail: null, binding_digest: digest });
}
