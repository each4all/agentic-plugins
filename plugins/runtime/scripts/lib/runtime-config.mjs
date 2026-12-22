// Runtime-internal contract lib for the .agentic-plugins/config.toml flat-key
// surface: key families, shipped session defaults, per-key semantic
// validators, the line-oriented TOML read parser, and the shared effective
// config loader (repo → user → shipped default) the per-family loaders build on.
//
// Extracted from settings.mjs (which re-exports the public names unchanged) so
// a consumer can read the OFFICIAL key contract without loading the
// settings/doctor plan pipeline. The ADR-0044 §3 `session` family lives here
// for that reason: the publish-session executor and the settings/doctor
// diagnosis surfaces must agree on the key, its default, and its validity.
// Deliberately dependency-light: node builtins for the config-layer reads, no
// doctor/plan machinery.
//
// ADR-0064 removed the `notify` family with the notification emitter. A
// leftover `notify_*` line is no longer a known key, so the parser drops it and
// it is inert, not an error (ADR-0064 Decision 9).
//
// Known remaining duplicate: lib/peer-execution-context.mjs carries a private line-parser twin
// (its private inspectModelEffort) with deliberately different semantics — it
// reports ALL keys for diagnosis, not just CONFIG_KEYS. It travelled with
// inspectModelEffort when that moved out of doctor.mjs; unifying it onto this module
// (e.g. a knownOnly option) is still open and still a behavior change.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ADR-0071 — the steps an autopilot run spawns a worker for, each with a key
// pair of its own. A dispatch counts as its verb, done-no-commit as done; a
// verification step runs no model and has no key.
export const AUTOPILOT_MODEL_STEPS = Object.freeze([
  'investigate', 'frame', 'decide', 'compose', 'critique', 'refine', 'commit', 'done', 'finalize',
]);
// The efforts a Claude worker takes, and the model-name grammar the autopilot
// CLI holds `--model` to: the same two the orchestrator's reader validates with.
export const AUTOPILOT_EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
export const AUTOPILOT_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,63}$/;

function autopilotConfigKeys() {
  return [
    'autopilot_model',
    'autopilot_effort',
    ...AUTOPILOT_MODEL_STEPS.flatMap((step) => [`autopilot_${step}_model`, `autopilot_${step}_effort`]),
  ];
}

// Config keys are grouped into families so the plan/apply pipeline stays a
// generic key-family differ: the differ, TOML parser/upsert, and CLI flag
// mapping all derive from this table instead of hardcoding one family's
// shape (ADR-0040 §2 generalized the former model/effort-only list).
export const CONFIG_KEY_FAMILIES = Object.freeze({
  model_effort: Object.freeze([
    'model',
    'effort',
    'claude_model',
    'claude_effort',
    'codex_model',
    'codex_effort',
    // The machine's model/effort POSTURE, not a coordinate (§6.1 Stage 4). It
    // declares that leaving a coordinate unset is deliberate — the last step of
    // the documented resolution order is literally `host-native default`, and
    // `resolveOneSetting` already returns `{value: null, source: 'host-native
    // default'}` there, so "no key" is a RESOLVED posture in the consuming code
    // and the only thing missing was a way to say it was chosen.
    //
    // It is POLICY METADATA and is never a model identifier: the peer resolver
    // reads a closed key list (`[<peer>_model, model]` / `[<peer>_effort,
    // effort]`), so this key cannot reach a companion as an argument. That is
    // the whole reason it is a separate key rather than a sentinel VALUE in
    // `model` — a sentinel would be handed to the companion verbatim.
    'model_effort_fallback',
  ]),
  // ADR-0044 §3 — the session-capture opt-in. An enum (not a boolean) so a
  // future origin can join without a schema break.
  // The shipped default "off" is what makes the hook-auto-invoked publisher
  // mutate nothing until the operator opts in (the narrow ADR-0035 §3
  // invariant-1 amendment scoped to publish-session).
  // ADR-0045 §7 adds the entry-brief pair to the same family. Being listed
  // here is what auto-generates their settings CLI flags — which is why the
  // §7 scope asymmetry (user-scope-only activation) must land in the same
  // change: without USER_SCOPE_ONLY_CONFIG_KEYS below, --target both (the
  // settings default) would write them repo-side the moment they exist.
  session: Object.freeze([
    'session_capture',
    'entry_brief',
    'entry_brief_empty',
  ]),
  // ADR-0071 — the model and effort of an autopilot run's workers: one pair for
  // every step, and one pair per step the driver spawns a worker for. Read by
  // the orchestrator's autopilot (adapters/claude/autopilot/model-settings.mjs,
  // a copy of this contract, not an import: ADR-0010 §5) once, when a run
  // starts. These are not the peer-companion keys above: an autopilot worker
  // never reads `model`/`effort`/`claude_*`, and a peer never reads these.
  autopilot: Object.freeze(autopilotConfigKeys()),
  // ADR-0074 Decision 6, item 4 — the context window the Claude context
  // sensor judges its reading against (lib/context-sensor.mjs): the session
  // transcript records the tokens a session uses but not its window, so the
  // operator declares it. User-scope-only (below): a cloned repository must
  // not declare the operator's window. Undeclared, the sensor judges nothing
  // and the session advice never cites the context.
  context_sensor: Object.freeze(['claude_context_window_tokens']),
});
export const CONFIG_KEYS = Object.freeze(Object.values(CONFIG_KEY_FAMILIES).flat());

// The declarable model/effort postures. An enum rather than a boolean so a
// future posture can join without a schema break, and deliberately NOT named
// "default": `host-native` says which
// authority chooses, which is the fact being recorded. It governs only the
// coordinates nothing else set — explicit command flags, a workflow override,
// repo config and user-global keys all still win for their own coordinate.
export const MODEL_EFFORT_FALLBACK_POSTURES = Object.freeze(['host-native']);

// The declarable context windows (ADR-0074 Decision 6, item 4): wide enough
// for any Claude window, narrow enough that a typo of a digit is refused.
export const CONTEXT_WINDOW_TOKENS_MIN = 1000;
export const CONTEXT_WINDOW_TOKENS_MAX = 10000000;

export const SESSION_CAPTURE_MODES = Object.freeze(['off', 'stop-hook']);

export const ENTRY_BRIEF_MODES = Object.freeze(['off', 'startup']);

export const ENTRY_BRIEF_EMPTY_MODES = Object.freeze(['silent', 'report']);

export const SESSION_KEY_DEFAULTS = Object.freeze({
  session_capture: 'off',
  entry_brief: 'off',
  entry_brief_empty: 'silent',
});

// Keys the settings plan/apply path refuses to write repo-side. Two distinct
// reasons live here, and both end at the same rule:
//
//   * ADR-0045 §7 — the deliberate deviation from repo → user precedence:
//     `entry_brief*` activate a session-shaping injected line, so a tracked repo
//     value can NEVER enable them (a cloned repository could otherwise flip the
//     key against the operator's global off). They are read from user-global
//     config and env only; a repo value is detected and reported as ignored.
//   * §6.1 Stage 4 — `model_effort_fallback` declares a MACHINE posture, and the
//     only reader that judges it (bootstrap's Stage-4 step) reads user-global
//     config exclusively, while the peer resolver never reads it at all. A
//     repo-side copy would therefore be a key nothing consults: dead
//     configuration that looks live. Repo-local model/effort COORDINATES stay
//     perfectly legitimate — it is the posture declaration that has one home.
//   * ADR-0074 Decision 6, item 4 — `claude_context_window_tokens` is the
//     window of the operator's own model plan; a repo-side value would let a
//     cloned repository decide when the operator's sessions are told to start
//     afresh. Its loader reads the user layer only (loadContextSensorConfig).
export const USER_SCOPE_ONLY_CONFIG_KEYS = Object.freeze(['entry_brief', 'entry_brief_empty', 'model_effort_fallback', 'claude_context_window_tokens']);

// Env overrides sit ABOVE user-global config for the user-scope-only keys —
// env is per-machine operator state, never repo-trackable, so it keeps the
// same trust class as the user layer while allowing per-session overrides.
export const ENTRY_BRIEF_ENV_KEYS = Object.freeze({
  entry_brief: 'AGENTIC_ENTRY_BRIEF',
  entry_brief_empty: 'AGENTIC_ENTRY_BRIEF_EMPTY',
});

// Per-key semantic validators, applied by settings' normalizeDesiredConfig
// after the generic single-line normalization — every desired-config entry
// path (CLI parseArgs, programmatic runSettings, upsertRuntimeConfigToml)
// funnels through that gate, and loadEffectiveConfig applies the same
// validators to every effective value it resolves (fail-closed on invalid).
// Keys without an entry accept any single-line value (model/effort stay
// free-form host identifiers).
export const CONFIG_KEY_VALIDATORS = {
  model_effort_fallback: (value, key) => {
    if (!MODEL_EFFORT_FALLBACK_POSTURES.includes(value)) {
      throw new Error(`${key} must be one of ${MODEL_EFFORT_FALLBACK_POSTURES.join(', ')}`);
    }
  },
  session_capture: (value, key) => {
    if (!SESSION_CAPTURE_MODES.includes(value)) {
      throw new Error(`${key} must be one of ${SESSION_CAPTURE_MODES.join(', ')}`);
    }
  },
  entry_brief: (value, key) => {
    if (!ENTRY_BRIEF_MODES.includes(value)) {
      throw new Error(`${key} must be one of ${ENTRY_BRIEF_MODES.join(', ')}`);
    }
  },
  entry_brief_empty: (value, key) => {
    if (!ENTRY_BRIEF_EMPTY_MODES.includes(value)) {
      throw new Error(`${key} must be one of ${ENTRY_BRIEF_EMPTY_MODES.join(', ')}`);
    }
  },
  claude_context_window_tokens: (value, key) => {
    const text = String(value);
    const n = /^[1-9][0-9]{0,7}$/.test(text) ? Number(text) : NaN;
    if (!(n >= CONTEXT_WINDOW_TOKENS_MIN && n <= CONTEXT_WINDOW_TOKENS_MAX)) {
      throw new Error(`${key} must be a whole number of tokens from ${CONTEXT_WINDOW_TOKENS_MIN} to ${CONTEXT_WINDOW_TOKENS_MAX}`);
    }
  },
};

// ADR-0071 D2 — every autopilot key is validated, unlike the free-form peer
// model/effort keys: the value reaches a worker's `--model`/`--effort`.
for (const key of CONFIG_KEY_FAMILIES.autopilot) {
  CONFIG_KEY_VALIDATORS[key] = key.endsWith('_effort')
    ? (value, k) => {
      if (!AUTOPILOT_EFFORTS.includes(value)) throw new Error(`${k} must be one of ${AUTOPILOT_EFFORTS.join(', ')}`);
    }
    : (value, k) => {
      if (!AUTOPILOT_MODEL_RE.test(value)) throw new Error(`${k} ${JSON.stringify(value)} is not a model name`);
    };
}

export function validateConfigValue(key, value) {
  CONFIG_KEY_VALIDATORS[key]?.(value, key);
}

export function normalizeConfigKey(key) {
  return String(key).replace(/[.-]/g, '_');
}

/**
 * THE line scan both the reader and the writer share.
 *
 * Split out because a config REMOVER must delete exactly the lines the reader
 * READS as a given key — no more, no less. A second hand-rolled line regex is
 * how the two drift, and the drift is asymmetric: a reader that misses a line
 * mis-reports, while a writer that matches a line the reader ignores DESTROYS
 * data the runtime never owned. Reproduced before this split: `--unset
 * notify_kinds` deleted a `notify_kinds` line inside an unrelated `[foo]` table,
 * which `parseRuntimeConfigToml` deliberately never reads.
 *
 * Each row carries the line's own bytes and its terminator, so a caller can
 * rebuild the file byte-for-byte minus whatever it drops — CRLF, a missing final
 * newline, and every untouched line survive exactly.
 *
 * `key` is non-null iff the reader would take this line as a KNOWN config key.
 */
export function scanRuntimeConfigLines(text) {
  // Lines WITH their terminators, so nothing has to be re-synthesized on the
  // way out. The final segment has no terminator when the file lacks a trailing
  // newline, which is itself a byte fact worth preserving.
  const parts = String(text ?? '').match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const rows = [];
  let insideTable = false;
  for (const part of parts) {
    const eol = part.endsWith('\n') ? (part.endsWith('\r\n') ? '\r\n' : '\n') : '';
    const body = eol ? part.slice(0, -eol.length) : part;
    const withoutComment = body.replace(/#.*/, '').trim();
    if (!withoutComment) { rows.push({ body, eol, key: null, value: null, insideTable }); continue; }
    // The config surface is FLAT-KEY by contract. A `[section]` header opens a
    // table scope this parser does not model — keys under it must NOT be read
    // as if they were top-level authorization keys (S2 plan-verify finding: a
    // `session_capture` under `[some.table]` was silently treated as the
    // global gate key). Once a table opens, everything after it is ignored.
    if (withoutComment.startsWith('[')) {
      insideTable = true;
      rows.push({ body, eol, key: null, value: null, insideTable });
      continue;
    }
    if (insideTable) { rows.push({ body, eol, key: null, value: null, insideTable }); continue; }
    const match = withoutComment.match(/^([A-Za-z0-9_.-]+)\s*=\s*("?)(.*?)\2\s*$/);
    if (!match) { rows.push({ body, eol, key: null, value: null, insideTable }); continue; }
    const key = normalizeConfigKey(match[1]);
    // Presence of a KNOWN key is preserved even for an empty value: dropping
    // `session_capture = ""` would let a lower-precedence layer win the
    // precedence chain and flip a gate the higher layer explicitly set — the
    // empty value must instead reach the per-key validator and fail closed
    // (S2 plan-verify finding).
    rows.push({ body, eol, key: CONFIG_KEYS.includes(key) ? key : null, value: match[3].trim(), insideTable });
  }
  return rows;
}

export function parseRuntimeConfigToml(text) {
  const result = {};
  for (const row of scanRuntimeConfigLines(text)) {
    if (row.key !== null) result[row.key] = row.value;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Shared effective-config loading (repo → user → shipped default)
// ---------------------------------------------------------------------------

// ONLY a genuinely absent layer reads as empty (ENOENT; ENOTDIR = a parent
// path component is a file). Any other failure (EACCES, EISDIR, EIO) is NOT
// "absent" and fail-closes the whole load (Codex review MAJOR on the former
// notify loader, promoted here as the one shared rule): treating an unreadable
// HIGHER-precedence layer as missing would let a lower-precedence layer flip
// a gate on against the operator's recorded intent.
export function readTomlIfExists(filePath) {
  try {
    return { ok: true, text: fs.readFileSync(filePath, 'utf8') };
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return { ok: true, text: '' };
    }
    return { ok: false, error: `${filePath}: ${error?.code ?? error?.message ?? 'unreadable'}` };
  }
}

// The single effective-config core every family loader builds on: two-layer
// read (repo-local .agentic-plugins/config.toml over user-global
// ~/.agentic-plugins/config.toml), repo → user → shipped-default precedence
// per key, each non-null effective value validated by the OFFICIAL per-key
// validators (fail-closed on invalid). Family loaders add only their own
// post-processing (e.g. a key rename or type coercion) — never a
// second copy of layering or validation, so a precedence or fail-closed fix
// lands once here instead of per-family (the mirror-fix rule).
export function loadEffectiveConfig({ repoRoot, homeDir = os.homedir(), keys, defaults = {} } = {}) {
  const repoRead = readTomlIfExists(path.join(repoRoot, '.agentic-plugins', 'config.toml'));
  const userRead = readTomlIfExists(path.join(homeDir, '.agentic-plugins', 'config.toml'));
  const readErrors = [repoRead, userRead]
    .filter((layer) => !layer.ok)
    .map((layer) => `config layer unreadable (fail-closed): ${layer.error}`);
  if (readErrors.length > 0) return { ok: false, effective: null, errors: readErrors };
  const repoConfig = parseRuntimeConfigToml(repoRead.text);
  const userConfig = parseRuntimeConfigToml(userRead.text);
  const errors = [];
  const effective = {};
  for (const key of keys) {
    const value = repoConfig[key] ?? userConfig[key] ?? defaults[key] ?? null;
    if (value !== null) {
      try {
        validateConfigValue(key, value);
      } catch (error) {
        errors.push(error.message);
        continue;
      }
    }
    effective[key] = value;
  }
  if (errors.length > 0) return { ok: false, effective: null, errors };
  return { ok: true, effective, errors: [] };
}

// Effective `session_capture` config (ADR-0044 §3). Consumed by the
// publish-session executor's config gate and by the settings/doctor
// readiness surfaces — one loader so the gate and the diagnosis can never
// disagree about what "on" means. Fail-closed on unreadable layers or an
// invalid effective value: a broken config never turns capture on.
//
// Deliberately loads ONLY session_capture, not the whole session family: the
// ADR-0045 entry-brief keys share the family (settings surface + CLI flags)
// but have their own user-scope-only loader below — an invalid entry_brief
// value in some layer must not fail-close the capture gate, and vice versa
// (independent gates, independent failure domains).
const SESSION_CAPTURE_KEYS = Object.freeze(['session_capture']);

export function loadSessionConfig({ repoRoot, homeDir = os.homedir() } = {}) {
  const loaded = loadEffectiveConfig({
    repoRoot,
    homeDir,
    keys: SESSION_CAPTURE_KEYS,
    defaults: SESSION_KEY_DEFAULTS,
  });
  if (!loaded.ok) return { ok: false, config: null, errors: loaded.errors };
  return {
    ok: true,
    errors: [],
    config: { sessionCapture: loaded.effective.session_capture },
  };
}

// Effective entry-brief config (ADR-0045 §7) — the deliberate precedence
// deviation: env (per-machine operator state) > user-global config > shipped
// default, with the REPO layer never effective. The repo file is still read
// (best-effort) so callers can report a tracked value as ignored; an
// unreadable repo layer cannot affect the gate (this key has no repo
// precedence to protect) and degrades to `repo_layer: 'unreadable'` instead
// of fail-closing. The USER layer keeps the shared fail-closed rule: an
// unreadable user config or an invalid effective value never turns the
// injected line on.
export function loadEntryBriefConfig({ repoRoot = null, homeDir = os.homedir(), env = process.env } = {}) {
  const userPath = path.join(homeDir, '.agentic-plugins', 'config.toml');
  const userRead = readTomlIfExists(userPath);
  if (!userRead.ok) {
    return {
      ok: false,
      config: null,
      errors: [`config layer unreadable (fail-closed): ${userRead.error}`],
      ignoredRepoKeys: [],
      repoLayer: 'unknown',
    };
  }
  let userConfig = parseRuntimeConfigToml(userRead.text);

  let repoLayer = 'absent';
  const ignoredRepoKeys = [];
  if (repoRoot) {
    const repoPath = path.join(repoRoot, '.agentic-plugins', 'config.toml');
    const repoRead = readTomlIfExists(repoPath);
    if (!repoRead.ok) {
      repoLayer = 'unreadable';
    } else {
      const repoConfig = parseRuntimeConfigToml(repoRead.text);
      repoLayer = repoRead.text === '' ? 'absent' : 'read';
      // The context window's ignored repo value is reported by its own
      // reader (`runtime:context reading`), never as an entry-brief key.
      for (const key of USER_SCOPE_ONLY_CONFIG_KEYS) {
        if (key !== CONTEXT_WINDOW_KEY && Object.hasOwn(repoConfig, key)) ignoredRepoKeys.push(key);
      }
    }
    // Path-alias defense (codex review MAJOR, reproduced with
    // repoRoot === homeDir): when the "user" file IS the repo file, its
    // values are repo-trackable and must not become user-effective — the
    // user layer is stripped of the user-scope-only keys and the aliasing
    // is reported. realpath collapses symlink aliases; a vanished file
    // falls back to the resolved-path comparison.
    if (repoLayer !== 'absent' || Object.keys(userConfig).length > 0) {
      if (sameConfigFile(repoPath, userPath)) {
        const stripped = { ...userConfig };
        for (const key of USER_SCOPE_ONLY_CONFIG_KEYS) {
          if (Object.hasOwn(stripped, key)) {
            delete stripped[key];
            if (key !== CONTEXT_WINDOW_KEY && !ignoredRepoKeys.includes(key)) ignoredRepoKeys.push(key);
          }
        }
        userConfig = stripped;
        repoLayer = 'aliased-to-user';
      }
    }
  }

  const errors = [];
  const effective = {};
  // Every user-scope-only key but the context window, as before it joined:
  // the window has its own reader (loadContextSensorConfig), and an invalid
  // value of it must not turn the entry brief off.
  for (const key of USER_SCOPE_ONLY_CONFIG_KEYS.filter((k) => k !== CONTEXT_WINDOW_KEY)) {
    const envName = ENTRY_BRIEF_ENV_KEYS[key];
    const envRaw = envName ? env?.[envName] : undefined;
    // Presence semantics mirror the TOML parser's security rule (plan-verify
    // peer): an env var that EXISTS with an empty/whitespace value reaches
    // the validator and fails closed — it never falls through to the user
    // layer as if absent.
    const envValue = typeof envRaw === 'string' ? envRaw.trim() : null;
    const userValue = userConfig[key] ?? null;
    // BOTH layers validate, not just the winner (codex review MAJOR): a
    // valid env over an invalid stored user value must still fail-close —
    // contract §17 binds any invalid env or user value for either key.
    for (const [candidate, label] of [[envValue, envName], [userValue, null]]) {
      if (candidate === null) continue;
      try {
        validateConfigValue(key, candidate);
      } catch (error) {
        errors.push(label !== null ? `${label}: ${error.message}` : error.message);
      }
    }
    effective[key] = envValue ?? userValue ?? SESSION_KEY_DEFAULTS[key] ?? null;
  }
  if (errors.length > 0) {
    return { ok: false, config: null, errors, ignoredRepoKeys, repoLayer };
  }
  return {
    ok: true,
    errors: [],
    config: {
      entryBrief: effective.entry_brief,
      entryBriefEmpty: effective.entry_brief_empty,
    },
    ignoredRepoKeys,
    repoLayer,
  };
}

// ADR-0074 Decision 6, item 4 — the context window the Claude sensor judges
// against, read from the user layer only (USER_SCOPE_ONLY_CONFIG_KEYS): a repo
// value is never effective and is reported as ignored, and a user file that IS
// the repo file (a symlink or a hard link) counts as repo-side. Fail-closed: an unreadable
// user layer or an invalid value gives no window, so the sensor judges
// nothing. Its own reader, so a bad value here touches no other gate.
const CONTEXT_WINDOW_KEY = 'claude_context_window_tokens';

export function loadContextSensorConfig({ repoRoot = null, homeDir = os.homedir() } = {}) {
  // Only an absolute home names the user layer: an empty or relative one
  // would resolve against the working directory, a checkout's.
  if (typeof homeDir !== 'string' || !path.isAbsolute(homeDir)) {
    return { ok: false, windowTokens: null, errors: ['no absolute home directory for the user config layer (fail-closed)'], ignoredRepoKeys: [] };
  }
  const userPath = path.join(homeDir, '.agentic-plugins', 'config.toml');
  const userRead = readTomlIfExists(userPath);
  if (!userRead.ok) {
    // A fixed diagnostic: the reading's output carries no local path.
    return { ok: false, windowTokens: null, errors: ['the user config layer could not be read (fail-closed)'], ignoredRepoKeys: [] };
  }
  let userConfig = parseRuntimeConfigToml(userRead.text);
  const ignoredRepoKeys = [];
  if (repoRoot) {
    const repoPath = path.join(repoRoot, '.agentic-plugins', 'config.toml');
    const repoRead = readTomlIfExists(repoPath);
    if (repoRead.ok && Object.hasOwn(parseRuntimeConfigToml(repoRead.text), CONTEXT_WINDOW_KEY)) {
      ignoredRepoKeys.push(CONTEXT_WINDOW_KEY);
    }
    if (Object.hasOwn(userConfig, CONTEXT_WINDOW_KEY) && sameFileIdentity(repoPath, userPath)) {
      userConfig = { ...userConfig };
      delete userConfig[CONTEXT_WINDOW_KEY];
      if (!ignoredRepoKeys.includes(CONTEXT_WINDOW_KEY)) ignoredRepoKeys.push(CONTEXT_WINDOW_KEY);
    }
  }
  const raw = userConfig[CONTEXT_WINDOW_KEY] ?? null;
  if (raw === null) return { ok: true, windowTokens: null, errors: [], ignoredRepoKeys };
  try {
    validateConfigValue(CONTEXT_WINDOW_KEY, raw);
  } catch (error) {
    return { ok: false, windowTokens: null, errors: [error.message], ignoredRepoKeys };
  }
  return { ok: true, windowTokens: Number(raw), errors: [], ignoredRepoKeys };
}

function sameConfigFile(aPath, bPath) {
  const canonical = (candidate) => {
    try {
      return fs.realpathSync(candidate);
    } catch {
      return path.resolve(candidate);
    }
  };
  return canonical(aPath) === canonical(bPath);
}

// ---------------------------------------------------------------------------
// ADR-0074 Decision 1 — interactive continuation and its land grant
// ---------------------------------------------------------------------------
//
// Two keys with a precedence of their own, read here and nowhere else:
//
//   interactive_continue              off | local | land
//   interactive_continue_land_grants  "host/owner/name, host/owner/name ..."
//
// They are deliberately NOT in CONFIG_KEY_FAMILIES: runtime:settings shows them
// (a read-only view) but never plans or applies a write for them, so a
// settings run cannot raise the level or add a grant. The owner edits the file.
//
// Precedence (Decision 1, item 3): the user-global layer is the authority; a
// repository's own file may lower the level, never raise it, and its grants
// are ignored (a cloned repository could ship either). A user-global path that
// resolves to the repository's file is refused. Under an autopilot run the
// setting is inert (item 6).
//
// The values decide a trust boundary, so these two keys are read by a strict
// scanner of their own, not by the lenient flat-key one above: an assignment
// the scanner cannot read with certainty makes the read fail closed.

export const INTERACTIVE_CONTINUE_KEY = 'interactive_continue';
export const INTERACTIVE_CONTINUE_GRANTS_KEY = 'interactive_continue_land_grants';
export const INTERACTIVE_CONTINUE_KEYS = Object.freeze([INTERACTIVE_CONTINUE_KEY, INTERACTIVE_CONTINUE_GRANTS_KEY]);

// Ordered lowest to highest: a repository's value counts only when it is lower.
export const INTERACTIVE_CONTINUE_LEVELS = Object.freeze(['off', 'local', 'land']);

// The level when neither layer sets one: `local`, the ADR's shipped default
// (ADR-0074 Decision 1, item 2), in effect since the release that wired the
// start lifecycle (W1b, Decision 7, item 3). `not-yet-enabled`, the reason an
// unset level had before it, stays in the vocabulary: an earlier runtime
// prints it, and its readers keep reading it.
export const INTERACTIVE_CONTINUE_UNSET_LEVEL = 'local';

// ADR-0074 Decision 4, item 3 — the continued-step budget's default, declared
// here and printed in the level report (`step_budget`) for the persona's and
// the orchestrator's claim writer, which opens a workflow's budget with it.
// The longest ordinary chain is about 18 steps (start's six phases, three
// critiques, two refines with their verifications, one changed-binding
// verification, then commit, archive, land, merge and done), so 20 lets one
// deliverable finish and still bounds a loop. A reader that finds no
// declaration (a runtime older than this one) opens no budget.
export const INTERACTIVE_CONTINUE_STEP_BUDGET = 20;

// Why the effective level is what it is: a closed set.
export const INTERACTIVE_CONTINUE_REASONS = Object.freeze([
  'set-by-user', 'lowered-by-repo', 'not-yet-enabled', 'default',
  'autopilot', 'aliased-config', 'unreadable-config', 'invalid-config',
]);

// The hosts that serve github.com repositories, spelled as one.
const GITHUB_HOST_ALIASES = new Set(['github.com', 'www.github.com', 'ssh.github.com']);
const HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const NAME_RE = /^[A-Za-z0-9_.-]+$/;

/** A host lower-cased, a trailing dot dropped, github.com's aliases as github.com. */
export function normalizeRepositoryHost(host) {
  const h = String(host ?? '').toLowerCase().replace(/\.$/, '');
  return GITHUB_HOST_ALIASES.has(h) ? 'github.com' : h;
}

/**
 * A repository identity `host/owner/name` as {host, owner, name}, or null: the
 * host a DNS name (github.com's aliases normalized), the owner and name in
 * GitHub's charset, a name neither `.`/`..` nor ending in `.git`.
 */
export function parseRepositoryIdentity(text) {
  const parts = String(text ?? '').split('/');
  if (parts.length !== 3) return null;
  const host = normalizeRepositoryHost(parts[0]);
  const [, owner, name] = parts;
  if (!HOST_RE.test(host) || !OWNER_RE.test(owner) || !NAME_RE.test(name)) return null;
  if (name === '.' || name === '..' || /\.git$/i.test(name)) return null;
  return { host, owner, name };
}

/** Whether two identities name the same repository (owner and name case-insensitive). */
export function sameRepositoryIdentity(a, b) {
  return Boolean(a && b)
    && normalizeRepositoryHost(a.host) === normalizeRepositoryHost(b.host)
    && String(a.owner).toLowerCase() === String(b.owner).toLowerCase()
    && String(a.name).toLowerCase() === String(b.name).toLowerCase();
}

/**
 * The land grant list: entries separated by commas and/or whitespace, each
 * `host/owner/name`; duplicates collapse. One invalid entry invalidates the
 * whole list ({grants: [], errors}), so a typo never grants a neighbour.
 */
export function parseLandGrants(value) {
  const grants = [];
  const errors = [];
  const entries = String(value ?? '').split(/[\s,]+/).filter(Boolean);
  for (const [index, entry] of entries.entries()) {
    const identity = parseRepositoryIdentity(entry);
    if (!identity) {
      // By position, never the entry itself: a URL pasted by mistake may
      // carry a credential.
      errors.push(`${INTERACTIVE_CONTINUE_GRANTS_KEY}: entry ${index + 1} is not host/owner/name`);
      continue;
    }
    if (!grants.some((g) => sameRepositoryIdentity(g, identity))) grants.push(identity);
  }
  return errors.length > 0 ? { grants: [], errors } : { grants, errors: [] };
}

// The strict scanner reads the whole file as TOML structure (strings of every
// kind, arrays, inline tables, comments, dotted and quoted keys), so text
// inside a value is never read as a key or a header. A segment of a key or
// a table header is about the two keys when it starts like them, however it is
// spelled or quoted (decoded first, so an escape spells nothing new).
const ABOUT_KEY_SEGMENT_RE = /^interactive[^A-Za-z0-9]*continue/i;
// The only value forms the two keys take: a basic string with no escape or
// quote, a literal string, or a bare word.
const STRICT_RAW_VALUE_RE = /^(?:"([^"\\\n]*)"|'([^'\n]*)'|([A-Za-z]+))$/;
const BARE_KEY_RE = /[A-Za-z0-9_-]/;
// Where a nested unquoted value ends.
const NESTED_SCALAR_STOP_RE = /[\s,[\]{}#"'=]/;
// Arrays and inline tables deeper than this fail closed.
const MAX_NESTING = 64;

class StrictScanError extends Error {}

/**
 * The strict read of the two interactive_continue keys from one config file's
 * text: {values, errors}. Only the exact bare spelling of a key, at the top
 * level (before the first table header, outside any inline table), counts.
 * Fail-closed cases, each an error: a key or table header anywhere else whose
 * segment is about either key (a respelling such as `interactive-continue`, a
 * quoted, escaped, upper-case or dotted key, one inside a table or an inline
 * table), a value in any other form, a key set twice, and text the scanner
 * cannot read as TOML structure (an unterminated string or array, a malformed
 * header, a line with something after its value), which ends the read.
 */
export function scanInteractiveContinueConfig(text) {
  // A UTF-8 byte order mark, as some editors write one, is not content.
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  const values = {};
  const errors = [];
  let i = 0;
  let table = null; // null before the first table header
  const lineAt = (at) => s.slice(0, at).split('\n').length;
  const fail = (what) => { throw new StrictScanError(`line ${lineAt(i)}: ${what}: the interactive_continue keys cannot be read with certainty`); };
  const skipBlanks = () => { while (s[i] === ' ' || s[i] === '\t') i += 1; };
  const skipComment = () => {
    if (s[i] !== '#') return;
    while (i < s.length && s[i] !== '\n') i += 1;
  };
  const atNewline = () => s[i] === '\n' || (s[i] === '\r' && s[i + 1] === '\n');
  const skipNewline = () => { i += s[i] === '\r' ? 2 : 1; };
  const endOfLine = () => {
    skipBlanks();
    skipComment();
    if (i >= s.length) return;
    if (!atNewline()) fail('something follows a value or header on its line');
    skipNewline();
  };
  const skipBlankLinesAndComments = () => {
    for (;;) {
      skipBlanks();
      skipComment();
      if (i < s.length && atNewline()) skipNewline();
      else return;
    }
  };

  const basicString = () => {
    i += 1;
    let out = '';
    for (;;) {
      const ch = s[i];
      if (ch === undefined || ch === '\n' || ch === '\r') fail('an unterminated string');
      if (ch === '"') { i += 1; return out; }
      if (ch === '\\') {
        const esc = s[i + 1];
        const simple = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
        if (Object.hasOwn(simple, esc)) { out += simple[esc]; i += 2; continue; }
        const width = esc === 'u' ? 4 : esc === 'U' ? 8 : 0;
        const hex = s.slice(i + 2, i + 2 + width);
        if (width === 0 || !new RegExp(`^[0-9A-Fa-f]{${width}}$`).test(hex)) fail('an escape that is not valid TOML');
        const cp = Number.parseInt(hex, 16);
        if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) fail('an escape that is not valid TOML');
        out += String.fromCodePoint(cp);
        i += 2 + width;
        continue;
      }
      out += ch;
      i += 1;
    }
  };
  const literalString = () => {
    const end = s.indexOf("'", i + 1);
    const nl = s.indexOf('\n', i + 1);
    if (end < 0 || (nl >= 0 && nl < end)) fail('an unterminated string');
    const out = s.slice(i + 1, end);
    i = end + 1;
    return out;
  };
  // A multiline string, skipped: its content is never a key or a header.
  const multilineString = (quote) => {
    const delimiter = quote.repeat(3);
    i += 3;
    for (;;) {
      if (i >= s.length) fail('an unterminated multiline string');
      if (quote === '"' && s[i] === '\\') { i += 2; continue; }
      if (s.startsWith(delimiter, i)) {
        i += 3;
        // Up to two more quotes belong to the content, before the delimiter.
        for (let extra = 0; extra < 2 && s[i] === quote; extra += 1) i += 1;
        return;
      }
      i += 1;
    }
  };

  // A dotted key: [{text, bare}], each segment decoded.
  const key = () => {
    const segments = [];
    for (;;) {
      skipBlanks();
      if (s[i] === '"') segments.push({ text: basicString(), bare: false });
      else if (s[i] === "'") segments.push({ text: literalString(), bare: false });
      else {
        const start = i;
        while (i < s.length && BARE_KEY_RE.test(s[i])) i += 1;
        if (i === start) fail('a key that is not valid TOML');
        segments.push({ text: s.slice(start, i), bare: true });
      }
      skipBlanks();
      if (s[i] !== '.') return segments;
      i += 1;
    }
  };
  const dotted = (segments) => segments.map((seg) => seg.text).join('.');
  // A key or header naming either key anywhere but the one place it counts.
  const misplaced = (segments, where) => {
    // Each segment, and each dotted run from a segment on (`interactive.continue`).
    const about = segments.some((_, k) => ABOUT_KEY_SEGMENT_RE.test(dotted(segments.slice(k))));
    if (!about) return false;
    errors.push(`${JSON.stringify(dotted(segments).slice(0, 60))} ${where} names an interactive_continue key; only the exact bare key interactive_continue or interactive_continue_land_grants at the top level, before the first table, counts`);
    return true;
  };

  // A value, at `path` (the full key path it is assigned to: a key inside an
  // inline table is checked with it). On its own line (`atLine`), an unquoted
  // value runs to the comment or the line's end, as the runtime's flat-key
  // reader reads it (`model = provider/model`, `worker[1]`): it cannot
  // open a structure, since it does not start with one, and it ends with its
  // line. It may not hold a quote, which may be a string the scanner would
  // misread. Nested in an
  // array or an inline table, it is one token. Scalar spelling is not
  // validated: an unquoted value cannot hide a key or a header.
  let depth = 0;
  const enter = () => { depth += 1; if (depth > MAX_NESTING) fail(`nesting deeper than ${MAX_NESTING} levels`); };
  const value = (path, atLine) => {
    if (s.startsWith('"""', i)) return multilineString('"');
    if (s.startsWith("'''", i)) return multilineString("'");
    if (s[i] === '"') return basicString();
    if (s[i] === "'") return literalString();
    if (s[i] === '[') return array(path);
    if (s[i] === '{') return inlineTable(path);
    const start = i;
    if (atLine) {
      while (i < s.length && s[i] !== '#' && s[i] !== '\n' && !(s[i] === '\r' && s[i + 1] === '\n')) i += 1;
      while (i > start && (s[i - 1] === ' ' || s[i - 1] === '\t')) i -= 1;
      const token = s.slice(start, i);
      // An empty value (`model =`) is the flat-key reader's empty string; for
      // either interactive_continue key it is refused by the strict form check.
      if (/["']/.test(token)) fail('a value that is not valid TOML');
      return token;
    }
    // One token; a date-time keeps the one space before its time.
    while (i < s.length && !NESTED_SCALAR_STOP_RE.test(s[i])) {
      i += 1;
      if (s[i] === ' ' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s.slice(start, i)) && /[0-9]/.test(s[i + 1] ?? '')) i += 1;
    }
    if (i === start) fail('a value that is not valid TOML');
    return s.slice(start, i);
  };
  const array = (path) => {
    enter();
    i += 1;
    for (;;) {
      skipBlankLinesAndComments();
      if (i >= s.length) fail('an unterminated array');
      if (s[i] === ']') { i += 1; depth -= 1; return; }
      value(path, false);
      skipBlankLinesAndComments();
      if (s[i] === ',') { i += 1; continue; }
      if (s[i] === ']') { i += 1; depth -= 1; return; }
      fail('an array that is not valid TOML');
    }
  };
  const inlineTable = (path) => {
    enter();
    i += 1;
    skipBlanks();
    if (s[i] === '}') { i += 1; depth -= 1; return; }
    for (;;) {
      const inner = [...path, ...key()];
      misplaced(inner, 'inside an inline table');
      if (s[i] !== '=') fail('an inline table that is not valid TOML');
      i += 1;
      skipBlanks();
      value(inner, false);
      skipBlanks();
      if (s[i] === ',') { i += 1; continue; }
      if (s[i] === '}') { i += 1; depth -= 1; return; }
      fail('an inline table that is not valid TOML');
    }
  };

  try {
    for (;;) {
      skipBlankLinesAndComments();
      if (i >= s.length) break;
      if (s[i] === '[') {
        const arrayTable = s[i + 1] === '[';
        i += arrayTable ? 2 : 1;
        const segments = key();
        if (!s.startsWith(arrayTable ? ']]' : ']', i)) fail('a malformed table header');
        i += arrayTable ? 2 : 1;
        endOfLine();
        misplaced(segments, 'as a table header');
        table = segments;
        continue;
      }
      const segments = key();
      if (s[i] !== '=') fail('a line that is not a TOML key/value pair');
      i += 1;
      skipBlanks();
      const exact = table === null && segments.length === 1 && segments[0].bare
        && INTERACTIVE_CONTINUE_KEYS.includes(segments[0].text);
      if (!exact) {
        const full = table === null ? segments : [...table, ...segments];
        misplaced(full, table === null ? 'at the top level' : 'inside a table');
        value(full, true);
        endOfLine();
        continue;
      }
      const name = segments[0].text;
      const start = i;
      value(segments, true);
      const raw = s.slice(start, i);
      endOfLine();
      if (Object.hasOwn(values, name)) {
        errors.push(`${name} is set more than once`);
        continue;
      }
      const strict = STRICT_RAW_VALUE_RE.exec(raw);
      if (!strict) {
        errors.push(`${name}: the value is not a plain quoted string or a bare word`);
        continue;
      }
      values[name] = (strict[1] ?? strict[2] ?? strict[3]).trim();
    }
  } catch (error) {
    // Any failure fails closed with a report, never an exception (a stack
    // exhausted by input the depth bound did not foresee included).
    errors.push(error instanceof StrictScanError
      ? error.message
      : `the file cannot be read as TOML structure (${error?.name ?? 'error'}): the interactive_continue keys cannot be read with certainty`);
  }
  return { values, errors };
}

// One layer's text, strictly: an absent file reads as empty; a present entry
// that is not a readable regular file (a dangling symlink, a directory, a
// FIFO) fails closed. So does a config directory that exists but cannot be
// traversed (a dangling or looping symlink, a file in its place): only a
// directory that is not there at all reads as an absent layer.
function readStrictLayerText(filePath) {
  const dir = path.dirname(filePath);
  try {
    fs.lstatSync(dir);
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: true, text: '' };
    return { ok: false, error: `${dir}: ${error?.code ?? 'unreadable'}` };
  }
  try {
    if (!fs.statSync(dir).isDirectory()) return { ok: false, error: `${dir}: not a directory` };
  } catch (error) {
    return { ok: false, error: `${dir}: ${error?.code ?? 'unreadable'}` };
  }
  try {
    fs.lstatSync(filePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: true, text: '' };
    return { ok: false, error: `${filePath}: ${error?.code ?? 'unreadable'}` };
  }
  try {
    if (!fs.statSync(filePath).isFile()) return { ok: false, error: `${filePath}: not a regular file` };
    return { ok: true, text: fs.readFileSync(filePath, 'utf8') };
  } catch (error) {
    return { ok: false, error: `${filePath}: ${error?.code ?? 'unreadable'}` };
  }
}

function readConfigLayer(filePath) {
  const read = readStrictLayerText(filePath);
  if (!read.ok) return { ok: false, values: {}, errors: [`config layer unreadable (fail-closed): ${read.error}`], unreadable: true };
  const scanned = scanInteractiveContinueConfig(read.text);
  const errors = scanned.errors.map((e) => `${filePath}: ${e}`);
  const level = scanned.values[INTERACTIVE_CONTINUE_KEY];
  if (level !== undefined && !INTERACTIVE_CONTINUE_LEVELS.includes(level)) {
    errors.push(`${filePath}: ${INTERACTIVE_CONTINUE_KEY} must be one of ${INTERACTIVE_CONTINUE_LEVELS.join(', ')}`);
    // Never echoed: a value pasted by mistake may carry a credential.
    delete scanned.values[INTERACTIVE_CONTINUE_KEY];
  }
  return { ok: errors.length === 0, values: scanned.values, errors, unreadable: false };
}


// Whether two config paths are one file: by canonical path (a symlink), or by
// device and inode when both exist (a hard link).
function sameFileIdentity(aPath, bPath) {
  if (sameConfigFile(aPath, bPath)) return true;
  try {
    const a = fs.statSync(aPath);
    const b = fs.statSync(bPath);
    return a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}

const levelRank = (level) => INTERACTIVE_CONTINUE_LEVELS.indexOf(level);

/**
 * The effective interactive_continue level and land grants of a checkout.
 * `repoRoot` is the checkout's root as git resolves it (the caller resolves
 * it: a subdirectory would miss the repository's file). Never throws; every
 * failure reads `off` with `ok: false`.
 *
 * Returns {ok, level, reason, user_level, repo_level, unset_level,
 * repo_raise_ignored, grants, grant_errors, ignored_repo_keys, errors,
 * step_budget}: `step_budget` is the continued-step budget's default
 * (INTERACTIVE_CONTINUE_STEP_BUDGET), whatever the level.
 */
export function loadInteractiveContinueConfig({ repoRoot, homeDir = os.homedir(), env = process.env } = {}) {
  const userPath = path.join(homeDir, '.agentic-plugins', 'config.toml');
  const repoPath = path.join(String(repoRoot ?? ''), '.agentic-plugins', 'config.toml');
  const result = {
    ok: true,
    level: 'off',
    reason: 'not-yet-enabled',
    user_level: null,
    repo_level: null,
    unset_level: INTERACTIVE_CONTINUE_UNSET_LEVEL,
    repo_raise_ignored: false,
    grants: [],
    grant_errors: [],
    ignored_repo_keys: [],
    errors: [],
    step_budget: INTERACTIVE_CONTINUE_STEP_BUDGET,
  };
  const fail = (reason, errors) => Object.assign(result, { ok: false, level: 'off', reason, grants: [], errors });
  const finish = () => {
    // Decision 1, item 6 — inert beside an autopilot driver. Any non-empty
    // value counts (whitespace too), not only a well-formed run id, so a malformed one cannot
    // re-enable continuation there.
    if (typeof env?.AGENTIC_AUTOPILOT === 'string' && env.AGENTIC_AUTOPILOT !== '') {
      Object.assign(result, { level: 'off', reason: 'autopilot' });
    }
    return result;
  };

  if (!repoRoot) return finish(fail('unreadable-config', ['no checkout root was given']));
  if (sameFileIdentity(userPath, repoPath)) {
    return finish(fail('aliased-config', [`the user-global config ${userPath} resolves to the repository's ${repoPath}: refused, since a repository's file may only lower the level`]));
  }
  const user = readConfigLayer(userPath);
  const repo = readConfigLayer(repoPath);
  result.user_level = user.values[INTERACTIVE_CONTINUE_KEY] ?? null;
  result.repo_level = repo.values[INTERACTIVE_CONTINUE_KEY] ?? null;
  if (Object.hasOwn(repo.values, INTERACTIVE_CONTINUE_GRANTS_KEY)) result.ignored_repo_keys.push(INTERACTIVE_CONTINUE_GRANTS_KEY);
  if (!user.ok || !repo.ok) {
    return finish(fail(user.unreadable || repo.unreadable ? 'unreadable-config' : 'invalid-config', [...user.errors, ...repo.errors]));
  }

  const userEffective = result.user_level ?? INTERACTIVE_CONTINUE_UNSET_LEVEL;
  let level = userEffective;
  let reason = result.user_level !== null
    ? 'set-by-user'
    : INTERACTIVE_CONTINUE_UNSET_LEVEL === 'off' ? 'not-yet-enabled' : 'default';
  if (result.repo_level !== null) {
    if (levelRank(result.repo_level) < levelRank(userEffective)) {
      level = result.repo_level;
      reason = 'lowered-by-repo';
    } else if (levelRank(result.repo_level) > levelRank(userEffective)) {
      result.repo_raise_ignored = true;
      result.ignored_repo_keys.push(INTERACTIVE_CONTINUE_KEY);
    }
  }
  result.level = level;
  result.reason = reason;

  // The grants: user-global only, a failure domain of their own (an invalid
  // list never changes the level).
  const parsed = parseLandGrants(user.values[INTERACTIVE_CONTINUE_GRANTS_KEY] ?? '');
  result.grants = parsed.grants;
  result.grant_errors = parsed.errors;
  return finish();
}
