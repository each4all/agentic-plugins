// ADR-0061 §Decision 4 — for each Codex plugin, three facts kept apart: the catalog
// target (the pin's ref version and sha), the observed installed version, and whether
// the installed bytes were verified against the pinned tree.
//
// The fixtures are REAL: a git repository stands in for the registered marketplace
// clone, and each "installed" cache is extracted from that repository with
// `git archive`, the way a successful materialization produces it. The two failure
// shapes the ADR names are then made by hand from a correct install:
//   - across a version change: the catalog pins C2 (0.2.0), the cache still holds C1
//     (0.1.0) — target and installed disagree;
//   - same version, divergent bytes: the catalog pins C1 (0.1.0), the cache holds
//     0.1.0 with one file changed — target and installed AGREE, and only the content
//     check can say the install is not the release. Never reported current.
// A correct install is the control for both: it must read `current`, or the failure
// assertions prove nothing about the check.

import { describe, it } from 'node:test';
import { deepStrictEqual, doesNotMatch, match, ok, strictEqual } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, cp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  assessCodexCurrentness,
  compareInstalledToPinnedTree,
  hashInstalledTree,
  diagnoseCodexPinPhase,
  hashInstalledTreeStable,
  parseCodexCatalogTarget,
  summarizeCodexCatalogTargets,
} from '../../plugins/runtime/scripts/lib/codex-install-identity.mjs';
import { probeMachineHostState, readCodexSnapshot, readRegisteredMarketplaceCatalog, readSnapshotRevisionDate } from '../../plugins/runtime/scripts/lib/machine-probe.mjs';
import { judgeSteps, serializeProbe } from '../../plugins/runtime/scripts/bootstrap.mjs';
import { recomputeHookAttestation } from '../../plugins/runtime/scripts/lib/completion-reducer.mjs';
import { codexSnapshotRevisionLine, formatText, inspectCodexInstallIdentityParity, runDoctor } from '../../plugins/runtime/scripts/doctor.mjs';
import {
  SHA,
  buildClone,
  enoent,
  installFromClone as install,
  mixedRunner,
  okResult,
  pinned,
  writeCatalog,
  writeSnapshotPhase,
} from './_codex-pinned-fixture.mjs';
import { fileTmpDirs } from '../_tmp.mjs';

// Every temporary directory below is removed when the file's tests end, on
// failure too (tests/_tmp.mjs).
const tmp = fileTmpDirs();

function probeMap(clone, { listVersion = null, listRows = null } = {}) {
  const map = {
    'codex --version': okResult('codex-cli 0.156.1\n'),
    'codex plugin --help': okResult('Commands:\n  add\n  list\n  remove\n'),
    'codex plugin marketplace list --json': okResult(JSON.stringify([
      { name: 'agentic-plugins', marketplaceSource: { sourceType: 'git', source: 'https://github.com/each4all/agentic-plugins.git' }, installLocation: clone },
    ])),
  };
  const rows = listRows ?? (listVersion ? [{ name: 'runtime', marketplaceName: 'agentic-plugins', version: listVersion, installed: true, enabled: true }] : null);
  if (rows) map['codex plugin list --json'] = okResult(JSON.stringify({ installed: rows }));
  return map;
}

async function probe({ clone, codexHome, env = {}, map, gitCalls }) {
  const home = tmp('codex-identity-home-');
  const result = await probeMachineHostState({ homeDir: home, codexHome, env, runner: mixedRunner(map, gitCalls) });
  return result.codexInstallIdentity.plugins.runtime;
}

describe('ADR-0061 §Decision 4 — the catalog target', () => {
  it('parses a pin into its version, and a local entry into an unpinned target with no version', () => {
    const pin = parseCodexCatalogTarget(pinned('runtime', '0.97.4'));
    strictEqual(pin.status, 'pinned');
    strictEqual(pin.version, '0.97.4');
    strictEqual(pin.sha, SHA);
    strictEqual(pin.path, 'plugins/runtime');
    const local = parseCodexCatalogTarget({ name: 'runtime', source: { source: 'local', path: './plugins/runtime' } });
    strictEqual(local.status, 'unpinned');
    strictEqual(local.version, null, 'a local entry names no release, and none is invented for it');
  });

  it('reads a version that itself contains -v (round 6, Codex review)', () => {
    for (const version of ['1.0.0-rc-v2', '1.0.0+build-v2']) {
      const target = parseCodexCatalogTarget({ name: 'runtime', source: { ...pinned('runtime', version).source } });
      strictEqual(target.status, 'pinned', `${version}: ${target.reason}`);
      strictEqual(target.version, version);
    }
    // And a plugin whose NAME contains -v is not split inside the name.
    const named = parseCodexCatalogTarget(pinned('dev-vault', '2.0.0'));
    strictEqual(named.version, '2.0.0');
  });

  it('rejects a malformed pin as invalid, never as a version', () => {
    for (const [label, entry, reason] of [
      ['short sha', pinned('runtime', '1.0.0', 'abc123'), /sha/],
      ['uppercase sha', pinned('runtime', '1.0.0', 'A'.repeat(40)), /sha/],
      ['ref for another plugin', { name: 'runtime', source: { ...pinned('engineer', '1.0.0').source, path: 'plugins/runtime' } }, /ref/],
      ['ref with no semver', { name: 'runtime', source: { ...pinned('runtime', '1.0.0').source, ref: 'plugin-runtime-vnext' } }, /ref/],
      ['path for another plugin', { name: 'runtime', source: { ...pinned('runtime', '1.0.0').source, path: 'plugins/engineer' } }, /path/],
      ['unknown source kind', { name: 'runtime', source: { ...pinned('runtime', '1.0.0').source, source: 'npm' } }, /source kind/],
      ['no source object', { name: 'runtime', source: './plugins/runtime' }, /no source object/],
    ]) {
      const target = parseCodexCatalogTarget(entry);
      strictEqual(target.status, 'invalid', label);
      strictEqual(target.version, null, `${label}: an invalid pin carries no version`);
      match(target.reason, reason, label);
    }
  });

  it('classifies a catalog as unpinned, pinned, mixed or empty', () => {
    const local = { name: 'engineer', source: { source: 'local', path: './plugins/engineer' } };
    strictEqual(summarizeCodexCatalogTargets([local]).pin_phase, 'unpinned');
    strictEqual(summarizeCodexCatalogTargets([pinned('runtime', '1.0.0')]).pin_phase, 'pinned');
    strictEqual(summarizeCodexCatalogTargets([pinned('runtime', '1.0.0'), local]).pin_phase, 'mixed');
    // A malformed pin still states pin intent: it cannot make a mixed catalog read as unpinned.
    strictEqual(summarizeCodexCatalogTargets([pinned('runtime', '1.0.0', 'bad'), local]).pin_phase, 'mixed');
    strictEqual(summarizeCodexCatalogTargets([]).pin_phase, 'empty');
  });

  it('the registered-catalog reader reports pinned versions and keeps local catalogs versionless', async () => {
    const pinnedCatalog = await readRegisteredMarketplaceCatalog({
      host: 'codex',
      installLocation: '/x',
      readJson: async () => ({ ok: true, json: { plugins: [pinned('runtime', '0.97.4'), pinned('engineer', '1.0.0', 'nope')] } }),
    });
    strictEqual(pinnedCatalog.read_status, 'read');
    strictEqual(pinnedCatalog.pin_phase, 'pinned');
    deepStrictEqual(pinnedCatalog.versions, { runtime: '0.97.4', engineer: null });
    strictEqual(pinnedCatalog.targets.engineer.status, 'invalid');
    const localCatalog = await readRegisteredMarketplaceCatalog({
      host: 'codex',
      installLocation: '/x',
      readJson: async () => ({ ok: true, json: { plugins: [{ name: 'runtime', source: { source: 'local', path: './plugins/runtime' } }] } }),
    });
    strictEqual(localCatalog.read_status, 'versionless');
    strictEqual(localCatalog.pin_phase, 'unpinned');
  });
});

describe('ADR-0061 §Decision 4 — currentness from the three facts', () => {
  it('ranks prerelease pins, and never calls a version match without verified bytes current', () => {
    const target = { status: 'pinned', version: '1.0.0-rc.2' };
    strictEqual(assessCodexCurrentness({ target, installed: { status: 'installed', version: '1.0.0-rc.1' } }), 'behind');
    strictEqual(assessCodexCurrentness({ target, installed: { status: 'installed', version: '1.0.0-rc.2' }, identity: { status: 'unverified' } }), 'content-unverified');
    strictEqual(assessCodexCurrentness({ target, installed: { status: 'installed', version: '1.0.0-rc.2' }, identity: { status: 'verified' } }), 'current');
    strictEqual(assessCodexCurrentness({ target, installed: { status: 'installed', version: 'not-semver' } }), 'unknown');
    strictEqual(assessCodexCurrentness({ target: { status: 'unpinned', version: null }, installed: { status: 'installed', version: '1.0.0' } }), 'unknown');
  });

  it('compares modes as well as contents and paths', () => {
    const pinnedTree = new Map([['a', { mode: '100755', type: 'blob', oid: 'x' }]]);
    strictEqual(compareInstalledToPinnedTree(pinnedTree, new Map([['a', { mode: '100755', oid: 'x' }]])).status, 'verified');
    const lostBit = compareInstalledToPinnedTree(pinnedTree, new Map([['a', { mode: '100644', oid: 'x' }]]));
    strictEqual(lostBit.status, 'mismatch');
    deepStrictEqual(lostBit.mode_differing_sample, ['a']);
    strictEqual(compareInstalledToPinnedTree(new Map([['s', { mode: '160000', type: 'commit', oid: 'x' }]]), new Map()).status, 'unverified');
  });

  it('hashes a symlink target by its bytes, so targets that decode alike do not collide (round 6)', async () => {
    const dir = tmp('codex-identity-link-');
    // The installed link points at the single byte 0xff; the pinned tree's link at the
    // three bytes of U+FFFD. Decoded, both read '\uFFFD'.
    await symlink(Buffer.from([0xff]), join(dir, 'link'));
    const installedTree = await hashInstalledTree(dir);
    const replacementBytes = Buffer.from([0xef, 0xbf, 0xbd]);
    const pinnedOid = createHash('sha1').update(`blob ${replacementBytes.length}\0`).update(replacementBytes).digest('hex');
    const result = compareInstalledToPinnedTree(new Map([['link', { mode: '120000', type: 'blob', oid: pinnedOid }]]), installedTree);
    strictEqual(result.status, 'mismatch');
    deepStrictEqual(result.differing_sample, ['link']);
  });

  it('never matches a path that decoded lossily (round 5, Codex review)', () => {
    // git names the file with byte 0xff; the install names it U+FFFD. Decoded, both
    // read as '\uFFFD' and would compare equal with identical contents and mode.
    const lossy = '\uFFFD.mjs';
    const entry = { mode: '100644', type: 'blob', oid: 'x' };
    const result = compareInstalledToPinnedTree(new Map([[lossy, entry]]), new Map([[lossy, { mode: '100644', oid: 'x' }]]));
    strictEqual(result.status, 'unverified');
    match(result.reason, /decoded losslessly/);
  });
});

describe('ADR-0061 §Decision 4 — content identity against a real pinned tree', () => {
  it('CONTROL: a correct materialization of the pin is verified and current', async () => {
    const { clone, c1 } = await buildClone();
    await writeCatalog(clone, [pinned('runtime', '0.1.0', c1)]);
    const codexHome = tmp('codex-identity-codex-');
    await install(clone, c1, codexHome, '0.1.0');
    const fact = await probe({ clone, codexHome, map: probeMap(clone, { listVersion: '0.1.0' }) });
    strictEqual(fact.catalog_target.version, '0.1.0');
    strictEqual(fact.catalog_target.sha, c1);
    strictEqual(fact.installed.version, '0.1.0');
    strictEqual(fact.installed.source, 'plugin-list');
    strictEqual(fact.content_identity.status, 'verified', JSON.stringify(fact.content_identity));
    strictEqual(fact.content_identity.compared_files, 3);
    strictEqual(fact.currentness, 'current');
  });

  it('failure across a version change: target and installed disagree, and the bytes are not claimed', async () => {
    const { clone, c1, c2 } = await buildClone();
    await writeCatalog(clone, [pinned('runtime', '0.2.0', c2)]);
    const codexHome = tmp('codex-identity-codex-');
    await install(clone, c1, codexHome, '0.1.0'); // the older cache stays
    const fact = await probe({ clone, codexHome, map: probeMap(clone, { listVersion: '0.1.0' }) });
    strictEqual(fact.catalog_target.version, '0.2.0');
    strictEqual(fact.installed.version, '0.1.0');
    strictEqual(fact.currentness, 'behind');
    strictEqual(fact.content_identity.verified, false);
    match(fact.content_identity.reason, /0\.1\.0 is not the pinned 0\.2\.0/);
  });

  it('failure in a same-version repair: versions agree, the bytes differ, and it is never current', async () => {
    const { clone, c1 } = await buildClone();
    await writeCatalog(clone, [pinned('runtime', '0.1.0', c1)]);
    const codexHome = tmp('codex-identity-codex-');
    const dest = await install(clone, c1, codexHome, '0.1.0');
    await writeFile(join(dest, 'scripts', 'a.mjs'), 'export const v = "main";\n'); // divergent bytes, same version
    const fact = await probe({ clone, codexHome, map: probeMap(clone, { listVersion: '0.1.0' }) });
    strictEqual(fact.catalog_target.version, fact.installed.version, 'the premise: version agreement');
    strictEqual(fact.content_identity.verified, false);
    strictEqual(fact.content_identity.status, 'mismatch');
    deepStrictEqual(fact.content_identity.differing_sample, ['scripts/a.mjs']);
    strictEqual(fact.currentness, 'content-mismatch');
  });

  it('a lost executable bit and an extra file are divergence too', async () => {
    const { clone, c1 } = await buildClone();
    await writeCatalog(clone, [pinned('runtime', '0.1.0', c1)]);
    const codexHome = tmp('codex-identity-codex-');
    const dest = await install(clone, c1, codexHome, '0.1.0');
    // 0654: group and other may execute, the owner may not — git calls that 100644, and
    // so must this check (any-execute-bit would read it as 100755).
    await chmod(join(dest, 'scripts', 'run.sh'), 0o654);
    await writeFile(join(dest, 'scripts', 'unreleased.mjs'), '// only on main\n');
    const fact = await probe({ clone, codexHome, map: probeMap(clone, { listVersion: '0.1.0' }) });
    strictEqual(fact.currentness, 'content-mismatch');
    deepStrictEqual(fact.content_identity.mode_differing_sample, ['scripts/run.sh']);
    deepStrictEqual(fact.content_identity.extra_sample, ['scripts/unreleased.mjs']);
  });

  it('with the list unavailable, the newest retained PRERELEASE is the installed fact (round 7)', async () => {
    const codexHome = tmp('codex-identity-codex-');
    for (const version of ['1.0.0-rc.2', '1.0.0-rc.10', '1.0.0-rc.1']) {
      const dir = join(codexHome, 'plugins', 'cache', 'agentic-plugins', 'runtime', version, '.codex-plugin');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'plugin.json'), JSON.stringify({ name: 'runtime', version }));
    }
    const home = tmp('codex-identity-home-');
    const result = await probeMachineHostState({ homeDir: home, codexHome, env: {}, runner: async (command) => enoent(command) });
    strictEqual(result.caches.codex.runtime.latest.manifest_version, '1.0.0-rc.10', 'rc.10 > rc.2 > rc.1');
    strictEqual(result.codexInstallIdentity.plugins.runtime.installed.version, '1.0.0-rc.10');
  });

  it('with the list unavailable, the manifest-verified cache is the installed fact', async () => {
    const { clone, c1 } = await buildClone();
    await writeCatalog(clone, [pinned('runtime', '0.1.0', c1)]);
    const codexHome = tmp('codex-identity-codex-');
    await install(clone, c1, codexHome, '0.1.0');
    const fact = await probe({ clone, codexHome, map: probeMap(clone) });
    strictEqual(fact.installed.source, 'cache');
    strictEqual(fact.currentness, 'current');
  });

  it('with two retained directories declaring the pinned version, hashes the one NAMED by it, and refuses a tie', async () => {
    const { clone, c1 } = await buildClone();
    await writeCatalog(clone, [pinned('runtime', '0.1.0', c1)]);
    const codexHome = tmp('codex-identity-codex-');
    // 0.1.0/ is what Codex serves, with divergent bytes; 0.0.9/ holds pristine release
    // bytes but ALSO declares 0.1.0. Picking the first match would certify the wrong one.
    const served = await install(clone, c1, codexHome, '0.1.0');
    await writeFile(join(served, 'scripts', 'a.mjs'), 'export const v = "main";\n');
    await install(clone, c1, codexHome, '0.0.9');
    const fact = await probe({ clone, codexHome, map: probeMap(clone, { listVersion: '0.1.0' }) });
    strictEqual(fact.currentness, 'content-mismatch', JSON.stringify(fact.content_identity));

    // No directory NAMED by the version: another name declaring it is never borrowed.
    const tieHome = tmp('codex-identity-codex-');
    await install(clone, c1, tieHome, '0.0.8');
    await install(clone, c1, tieHome, '0.0.9');
    const tie = await probe({ clone, codexHome: tieHome, map: probeMap(clone, { listVersion: '0.1.0' }) });
    strictEqual(tie.currentness, 'content-unverified');
    match(tie.content_identity.reason, /no install cache directory is named 0\.1\.0/);
  });

  it('a directory named by the version whose manifest declares another is never verified, and nothing else is borrowed', async () => {
    // Round 2 (Codex review): 0.1.0/ holds divergent bytes whose manifest says 0.2.0; a
    // retained 0.0.9/ holds pristine release bytes declaring 0.1.0. Filtering by manifest
    // alone would have certified 0.0.9/.
    const { clone, c1, c2 } = await buildClone();
    await writeCatalog(clone, [pinned('runtime', '0.1.0', c1)]);
    const codexHome = tmp('codex-identity-codex-');
    await install(clone, c2, codexHome, '0.1.0');
    await install(clone, c1, codexHome, '0.0.9');
    const fact = await probe({ clone, codexHome, map: probeMap(clone, { listVersion: '0.1.0' }) });
    strictEqual(fact.currentness, 'content-unverified');
    match(fact.content_identity.reason, /the install cache directory 0\.1\.0\/ declares 0\.2\.0/);
  });

  it('a tree that changes while it is hashed is not one install: unverified, even with the manifest unchanged', async () => {
    const { clone, c1 } = await buildClone();
    const codexHome = tmp('codex-identity-codex-');
    const dest = await install(clone, c1, codexHome, '0.1.0');
    const manifest = await readFile(join(dest, '.codex-plugin', 'plugin.json'), 'utf8');
    const still = await hashInstalledTreeStable(dest);
    strictEqual(still.stable, true, 'CONTROL: an untouched tree holds still');
    // Same-version replacement: the whole directory swapped in place, manifest byte-identical.
    const moved = await hashInstalledTreeStable(dest, {
      beforeRecheck: async () => {
        const staged = `${dest}.staged`;
        await cp(dest, staged, { recursive: true });
        await writeFile(join(staged, 'scripts', 'a.mjs'), 'export const v = "main";\n');
        await rm(dest, { recursive: true, force: true });
        await cp(staged, dest, { recursive: true });
      },
    });
    strictEqual(await readFile(join(dest, '.codex-plugin', 'plugin.json'), 'utf8'), manifest, 'the premise: the manifest is unchanged');
    strictEqual(moved.stable, false);
    // An in-place edit of one file is caught too.
    const edited = await hashInstalledTreeStable(dest, {
      beforeRecheck: async () => { await writeFile(join(dest, 'scripts', 'run.sh'), '#!/bin/sh\necho changed\n'); },
    });
    strictEqual(edited.stable, false);
  });

  it('a pinned commit the clone does not hold leaves identity unverified, never current', async () => {
    const { clone, c1 } = await buildClone();
    await writeCatalog(clone, [pinned('runtime', '0.1.0', 'b'.repeat(40))]);
    const codexHome = tmp('codex-identity-codex-');
    await install(clone, c1, codexHome, '0.1.0');
    const fact = await probe({ clone, codexHome, map: probeMap(clone, { listVersion: '0.1.0' }) });
    strictEqual(fact.currentness, 'content-unverified');
    match(fact.content_identity.reason, /could not be read from the marketplace clone/);
  });

  it('git that cannot run leaves identity unverified', async () => {
    const { clone, c1 } = await buildClone();
    await writeCatalog(clone, [pinned('runtime', '0.1.0', c1)]);
    const codexHome = tmp('codex-identity-codex-');
    await install(clone, c1, codexHome, '0.1.0');
    const home = tmp('codex-identity-home-');
    const map = probeMap(clone, { listVersion: '0.1.0' });
    const result = await probeMachineHostState({ homeDir: home, codexHome, env: {}, runner: async (command, args) => map[`${command} ${args.join(' ')}`] ?? enoent(command) });
    const fact = result.codexInstallIdentity.plugins.runtime;
    strictEqual(fact.currentness, 'content-unverified');
    match(fact.content_identity.reason, /git could not run/);
  });

  it('conflicting list rows leave identity unverified', async () => {
    const { clone, c1 } = await buildClone();
    await writeCatalog(clone, [pinned('runtime', '0.1.0', c1)]);
    const codexHome = tmp('codex-identity-codex-');
    await install(clone, c1, codexHome, '0.1.0');
    const rows = [
      { name: 'runtime', marketplaceName: 'agentic-plugins', version: '0.1.0', installed: true, enabled: true },
      { name: 'runtime', marketplaceName: 'agentic-plugins', version: '0.0.9', installed: true, enabled: true },
    ];
    const fact = await probe({ clone, codexHome, map: probeMap(clone, { listRows: rows }) });
    strictEqual(fact.content_identity.verified, false);
    match(fact.content_identity.reason, /conflicting rows/);
  });

  it('an unpinned catalog leaves currentness unknown and reads no repository or clone manifest version', async () => {
    const { clone, c1 } = await buildClone();
    await writeCatalog(clone, [{ name: 'runtime', source: { source: 'local', path: './plugins/runtime' } }]);
    const codexHome = tmp('codex-identity-codex-');
    await install(clone, c1, codexHome, '0.1.0');
    const gitCalls = [];
    // The clone's working tree says 0.2.0 — newer than the install. Unpinned, that is not a target.
    const fact = await probe({ clone, codexHome, map: probeMap(clone, { listVersion: '0.1.0' }), gitCalls });
    strictEqual(fact.catalog_target.status, 'unpinned');
    strictEqual(fact.catalog_target.version, null);
    strictEqual(fact.currentness, 'unknown');
    strictEqual(gitCalls.length, 0, 'nothing to verify against, so git is not read');
  });

  it('the git read ignores a caller GIT_DIR and runs immutable and offline', async () => {
    const { clone, c1 } = await buildClone();
    await writeCatalog(clone, [pinned('runtime', '0.1.0', c1)]);
    const codexHome = tmp('codex-identity-codex-');
    await install(clone, c1, codexHome, '0.1.0');
    // A different repository the caller's environment points at.
    const decoy = await buildClone();
    const gitCalls = [];
    const fact = await probe({
      clone,
      codexHome,
      env: { ...process.env, GIT_DIR: join(decoy.clone, '.git'), GIT_WORK_TREE: decoy.clone },
      map: probeMap(clone, { listVersion: '0.1.0' }),
      gitCalls,
    });
    strictEqual(fact.currentness, 'current', 'the pinned commit was read from the registered clone');
    strictEqual(gitCalls.length, 1);
    strictEqual(gitCalls[0].env.GIT_DIR, undefined);
    strictEqual(gitCalls[0].env.GIT_WORK_TREE, undefined);
    strictEqual(gitCalls[0].env.GIT_NO_REPLACE_OBJECTS, '1');
    strictEqual(gitCalls[0].env.GIT_NO_LAZY_FETCH, '1');
    deepStrictEqual(gitCalls[0].args.slice(0, 4), ['--no-optional-locks', '-C', clone, 'ls-tree']);
  });
});

describe('ADR-0061 S3 — bootstrap credits nothing to an install it cannot read', () => {
  // Round 3 (Codex review): Codex listed engineer installed at 1.0.0 with no install-cache
  // directory named 1.0.0. Doctor already refuses to call an attestation current there;
  // bootstrap's probe and reducer must agree.
  function raw({ cachePath }) {
    return {
      installed: { claude: [], codex: [{ id: 'engineer', version: '1.0.0', enabled: true }] },
      claude: { plugin: { status: 'available' } },
      codex: { plugin_list: { status: 'available' }, version: { text: 'codex-cli 0.137.0' } },
      codexInstallIdentity: { plugins: { engineer: { installed: { status: 'installed', version: '1.0.0', source: 'plugin-list', cache_path: cachePath } } } },
      codexHookConfig: { config_status: 'available', entries: [] },
    };
  }
  const record = {
    status: 'attested',
    attested_plugins: ['engineer'],
    bound_versions: { codex: '0.137.0', plugins: { codex: { engineer: '1.0.0' } } },
    attested_at: '2026-09-25T00:00:00Z',
  };
  const current = { codex: '0.137.0', plugins: { codex: { engineer: '1.0.0' } } };

  it('reads an installed plugin with no cache directory for its version as unknown, and does not attest it', () => {
    const unreadable = serializeProbe({ raw: raw({ cachePath: null }), now: '2026-09-25T00:00:00Z' });
    strictEqual(unreadable.hosts.codex.plugins.engineer.state, 'unknown');
    const verdict = recomputeHookAttestation(record, { current, expectedPlugins: ['engineer'], probe: unreadable, applicable: true });
    strictEqual(verdict.status, 'stale');
    match(verdict.reasons.join(' '), /engineer is unknown on Codex/);
  });

  it('CONTROL: the same install with its cache directory is installed and attests', () => {
    const readable = serializeProbe({ raw: raw({ cachePath: '/codex/plugins/cache/agentic-plugins/engineer/1.0.0' }), now: '2026-09-25T00:00:00Z' });
    strictEqual(readable.hosts.codex.plugins.engineer.state, 'installed');
    const verdict = recomputeHookAttestation(record, { current, expectedPlugins: ['engineer'], probe: readable, applicable: true });
    strictEqual(verdict.status, 'attested', verdict.reasons.join('; '));
  });
});

describe('ADR-0061 S3 — bootstrap names the manual Codex remedy', () => {
  // Round 4 (Codex review): the probe reads an unreadable install `unknown`; the step
  // must say what to do, and a Codex install below its floor must not be sent to a
  // per-plugin update Codex does not have.
  function judgeCodex(entry, { floor = null } = {}) {
    const [installed, enabled] = judgeSteps({
      expected: [
        { id: 'plugin.engineer.codex.installed', stage: 2, applicable: true, declinable: false, blocked_by: [] },
        { id: 'plugin.engineer.codex.enabled', stage: 2, applicable: true, declinable: false, blocked_by: [] },
      ],
      probe: { hosts: { claude: { plugins: {} }, codex: { plugins: { engineer: entry } } } },
      raw: {},
      pluginSet: { plugins: { engineer: { minimum_version: floor } } },
      readers: {},
      hookVerdict: null,
      now: new Date('2026-09-25T00:00:00Z'),
    });
    return { installed, enabled };
  }

  it('an unreadable Codex install is unknown on both steps, with the reinstall named', () => {
    const { installed, enabled } = judgeCodex({ version: '1.0.0', state: 'unknown' });
    for (const step of [installed, enabled]) {
      strictEqual(step.status, 'unknown');
      match(step.recovery, /no install-cache directory holds that version/);
      match(step.recovery, /codex plugin remove engineer@agentic-plugins/);
    }
  });

  it('CONTROL: an unknown with no version (the list could not be read) carries no reinstall advice', () => {
    const { installed } = judgeCodex({ version: null, state: 'unknown' });
    strictEqual(installed.status, 'unknown');
    strictEqual(installed.recovery ?? null, null);
  });

  it('a Codex install below its floor whose catalog already pins the floor is a reinstall, not a refresh (round 5)', () => {
    const [installed] = judgeSteps({
      expected: [{ id: 'plugin.engineer.codex.installed', stage: 2, applicable: true, declinable: false, blocked_by: [] }],
      probe: { hosts: { claude: { plugins: {} }, codex: { plugins: { engineer: { version: '0.1.0', state: 'installed' } } } } },
      raw: { codexInstallIdentity: { plugins: { engineer: { currentness: 'behind', catalog_target: { status: 'pinned', version: '0.2.0', ref: 'plugin-engineer-v0.2.0' } } } } },
      pluginSet: { plugins: { engineer: { minimum_version: '0.2.0' } } },
      readers: {},
      hookVerdict: null,
      now: new Date('2026-09-25T00:00:00Z'),
    });
    strictEqual(installed.status, 'pending');
    match(installed.recovery, /the catalog already pins plugin-engineer-v0\.2\.0/);
    match(installed.recovery, /codex plugin remove engineer@agentic-plugins/);
    doesNotMatch(installed.recovery, /marketplace upgrade/);
  });

  it('a Codex install below its floor is sent to a marketplace refresh, not a per-plugin update', () => {
    const { installed } = judgeCodex({ version: '0.6.0', state: 'installed' }, { floor: '0.7.0' });
    strictEqual(installed.status, 'pending');
    match(installed.recovery, /Codex has no per-plugin update/);
    match(installed.recovery, /codex plugin marketplace upgrade agentic-plugins/);
  });
});

describe('ADR-0061 §Decision 4 — doctor reports the three facts', () => {
  async function doctorFor({ clone, codexHome, listVersion }) {
    const root = tmp('codex-identity-repo-');
    const home = tmp('codex-identity-doctor-home-');
    return runDoctor({
      repoRoot: root,
      homeDir: home,
      env: { CODEX_HOME: codexHome },
      runner: mixedRunner(probeMap(clone, { listVersion })),
    });
  }

  it('names both failure shapes in host parity and text, and neither as current', async () => {
    const behind = await buildClone();
    await writeCatalog(behind.clone, [pinned('runtime', '0.2.0', behind.c2)]);
    const behindHome = tmp('codex-identity-codex-');
    await install(behind.clone, behind.c1, behindHome, '0.1.0');
    const behindReport = await doctorFor({ clone: behind.clone, codexHome: behindHome, listVersion: '0.1.0' });
    strictEqual(behindReport.plugins.runtime.codex_install.currentness, 'behind');
    ok(behindReport.host_parity.issues.some((issue) => issue.id === 'codex_install_behind_catalog_target' && issue.plugin === 'runtime'));
    match(formatText(behindReport), /- runtime: behind; target=plugin-runtime-v0\.2\.0@/);

    const divergent = await buildClone();
    await writeCatalog(divergent.clone, [pinned('runtime', '0.1.0', divergent.c1)]);
    const divergentHome = tmp('codex-identity-codex-');
    const dest = await install(divergent.clone, divergent.c1, divergentHome, '0.1.0');
    await writeFile(join(dest, 'scripts', 'a.mjs'), 'export const v = "main";\n');
    const divergentReport = await doctorFor({ clone: divergent.clone, codexHome: divergentHome, listVersion: '0.1.0' });
    strictEqual(divergentReport.plugins.runtime.codex_install.currentness, 'content-mismatch');
    const issue = divergentReport.host_parity.issues.find((entry) => entry.id === 'codex_install_content_mismatch');
    ok(issue, 'the same-version failure is a parity warning');
    strictEqual(issue.severity, 'warning');
    match(issue.evidence, /differing=1/);
  });

  it('CONTROL: a verified pinned install raises no identity issue, and an unpinned catalog raises none either', async () => {
    const good = await buildClone();
    await writeCatalog(good.clone, [pinned('runtime', '0.1.0', good.c1)]);
    const goodHome = tmp('codex-identity-codex-');
    await install(good.clone, good.c1, goodHome, '0.1.0');
    const report = await doctorFor({ clone: good.clone, codexHome: goodHome, listVersion: '0.1.0' });
    strictEqual(report.plugins.runtime.codex_install.currentness, 'current');
    ok(!report.host_parity.issues.some((issue) => issue.id.startsWith('codex_install_') || issue.id.startsWith('codex_catalog_pin_') || issue.id === 'codex_catalog_unpinned_after_activation'));

    const unpinned = await buildClone();
    await writeCatalog(unpinned.clone, [{ name: 'runtime', source: { source: 'local', path: './plugins/runtime' } }]);
    await writeSnapshotPhase(unpinned.clone, { activated: false });
    const unpinnedHome = tmp('codex-identity-codex-');
    await install(unpinned.clone, unpinned.c1, unpinnedHome, '0.1.0');
    const unpinnedReport = await doctorFor({ clone: unpinned.clone, codexHome: unpinnedHome, listVersion: '0.1.0' });
    strictEqual(unpinnedReport.codex_install_identity.pin_phase, 'unpinned');
    ok(!unpinnedReport.host_parity.issues.some((issue) => issue.id.startsWith('codex_install_') || issue.id.startsWith('codex_catalog_pin_') || issue.id === 'codex_catalog_unpinned_after_activation'));
    match(formatText(unpinnedReport), /pin-phase=unpinned \(before activation: currentness unknown, not stale\)/);
  });

  it('reports a malformed pin and a mixed catalog as errors, not as a fallback', async () => {
    const { clone, c1 } = await buildClone();
    await writeCatalog(clone, [
      pinned('runtime', '0.1.0', 'not-a-sha'),
      { name: 'engineer', source: { source: 'local', path: './plugins/engineer' } },
    ]);
    const codexHome = tmp('codex-identity-codex-');
    await install(clone, c1, codexHome, '0.1.0');
    const report = await doctorFor({ clone, codexHome, listVersion: '0.1.0' });
    strictEqual(report.codex_install_identity.pin_phase, 'mixed');
    ok(report.host_parity.issues.some((issue) => issue.id === 'codex_catalog_pin_mixed'));
    ok(report.host_parity.issues.some((issue) => issue.id === 'codex_catalog_pin_invalid' && issue.plugin === 'runtime'));
    strictEqual(report.plugins.runtime.codex_install.currentness, 'unknown');
  });
});

// C52 — where an installed runtime reads the ADR-0061 phase: the registered snapshot's own
// marker, read between two reads of its install record, and only for a canonical
// registration. A catalog whose every entry is local is a regression only when that
// marker says activation happened.
describe('C52 — the pin-phase diagnosis', () => {
  const canonical = { status: 'registered', canonical: true, source_kind: 'github', install_location: '/snap' };
  const allLocal = { read_status: 'versionless', pin_phase: 'unpinned', row_counts: { total: 2, local: 2, pinned: 0, other: 0, unnamed: 0 } };
  const read = (activated) => ({ status: 'read', activated, reason_code: null });

  it('names each case, and only a canonical all-local catalog with the marker set is a regression', () => {
    for (const [label, input, diagnosis, reasonCode] of [
      ['regression', { registration: canonical, catalog: allLocal, phaseEvidence: read(true) }, 'regression', null],
      ['before activation', { registration: canonical, catalog: allLocal, phaseEvidence: read(false) }, 'before-activation', null],
      ['no marker', { registration: canonical, catalog: allLocal, phaseEvidence: { status: 'absent', reason_code: 'marker-missing' } }, 'phase-unknown', 'marker-missing'],
      ['moved snapshot', { registration: canonical, catalog: allLocal, phaseEvidence: { status: 'changed', reason_code: 'snapshot-changed' } }, 'phase-unknown', 'snapshot-changed'],
      ['no evidence (older probe)', { registration: canonical, catalog: allLocal, phaseEvidence: null }, 'phase-unknown', 'phase-evidence-missing'],
      ['not registered', { registration: { status: 'missing', canonical: false }, catalog: allLocal, phaseEvidence: read(true) }, 'not-registered', null],
      ['local override', { registration: { status: 'unknown', canonical: false, source_kind: 'local', install_location: null }, catalog: allLocal, phaseEvidence: read(true) }, 'local-override', null],
      ['provenance unknown', { registration: { status: 'unknown', canonical: false, source_kind: null }, catalog: allLocal, phaseEvidence: read(true) }, 'provenance-unknown', null],
      ['no root', { registration: { ...canonical, install_location: null }, catalog: allLocal, phaseEvidence: read(true) }, 'no-root', null],
      ['unreadable', { registration: canonical, catalog: { read_status: 'unreadable', reason: 'ENOENT' }, phaseEvidence: read(true) }, 'unreadable', 'catalog-unreadable'],
      ['not a catalog', { registration: canonical, catalog: { read_status: 'unreadable', reason: 'catalog-shape' }, phaseEvidence: read(true) }, 'unreadable', 'catalog-shape'],
      ['a local row beside an npm row', { registration: canonical, catalog: { ...allLocal, row_counts: { total: 2, local: 1, pinned: 0, other: 1, unnamed: 0 } }, phaseEvidence: read(true) }, 'partial', null],
      ['a local row beside an unnamed row', { registration: canonical, catalog: { ...allLocal, row_counts: { total: 2, local: 1, pinned: 0, other: 0, unnamed: 1 } }, phaseEvidence: read(true) }, 'partial', null],
      ['empty', { registration: canonical, catalog: { read_status: 'versionless', pin_phase: 'empty', row_counts: { total: 0, local: 0, pinned: 0, other: 0, unnamed: 0 } }, phaseEvidence: read(true) }, 'empty', null],
      ['pinned', { registration: canonical, catalog: { read_status: 'read', pin_phase: 'pinned', row_counts: { total: 1, local: 0, pinned: 1, other: 0, unnamed: 0 } }, phaseEvidence: read(true) }, 'pinned', null],
    ]) {
      deepStrictEqual(diagnoseCodexPinPhase(input), { diagnosis, reason_code: reasonCode }, label);
    }
  });

  it('counts every catalog row, unnamed and unrecognized ones included', () => {
    const counts = summarizeCodexCatalogTargets([
      { name: 'runtime', source: { source: 'local', path: './plugins/runtime' } },
      { source: { source: 'local', path: './plugins/x' } },
      { name: 'engineer', source: { source: 'npm', package: 'x' } },
    ]).row_counts;
    deepStrictEqual(counts, { total: 3, local: 1, pinned: 0, other: 1, unnamed: 1 });
    // A blank name is no name, and a local row without a path is not a local entry.
    deepStrictEqual(summarizeCodexCatalogTargets([{ name: '', source: { source: 'local', path: './plugins/x' } }, { name: 'runtime', source: { source: 'local' } }]).row_counts,
      { total: 2, local: 0, pinned: 0, other: 1, unnamed: 1 });
  });
});

describe('C52 — the snapshot read pairs a catalog with the marker of the same revision', () => {
  const ROOT = '/snap';
  const RECORD = { source_type: 'git', source: 'https://github.com/each4all/agentic-plugins.git', ref_name: null, sparse_paths: [], revision: 'c'.repeat(40) };
  const LOCAL_CATALOG = { plugins: [{ name: 'runtime', source: { source: 'local', path: './plugins/runtime' } }] };
  const enoentRead = { ok: false, reason: 'ENOENT' };

  // Files by path relative to the root; a function value is called once per read, so a
  // test can change what the second install-record read sees.
  function reader(files) {
    const reads = [];
    const readJson = async (path) => {
      const rel = path.slice(ROOT.length + 1);
      reads.push(rel);
      const value = files[rel];
      const resolved = typeof value === 'function' ? value() : value;
      return resolved === undefined ? enoentRead : resolved;
    };
    return { readJson, reads };
  }
  const okRead = (json) => ({ ok: true, json });
  const files = (overrides = {}) => ({
    '.codex-marketplace-install.json': okRead(RECORD),
    '.agents/plugins/marketplace.json': okRead(LOCAL_CATALOG),
    'scripts/data/codex-pin-floors.json': okRead({ activated: true }),
    ...overrides,
  });

  it('reads the record, the catalog, the marker, then the record again, in that order', async () => {
    const { readJson, reads } = reader(files());
    const snap = await readCodexSnapshot({ installLocation: ROOT, readJson });
    deepStrictEqual(reads, ['.codex-marketplace-install.json', '.agents/plugins/marketplace.json', 'scripts/data/codex-pin-floors.json', '.codex-marketplace-install.json']);
    strictEqual(snap.catalog.pin_phase, 'unpinned');
    deepStrictEqual(snap.phase_evidence, { status: 'read', reason_code: null, activated: true, revision: RECORD.revision, ref_name: null, sparse: false });
  });

  it('a marker that reads false at a historical ref is evidence of the phase, not unknown', async () => {
    const { readJson } = reader(files({
      '.codex-marketplace-install.json': okRead({ ...RECORD, ref_name: 'plugin-runtime-v0.90.0' }),
      'scripts/data/codex-pin-floors.json': okRead({ activated: false }),
    }));
    const snap = await readCodexSnapshot({ installLocation: ROOT, readJson });
    strictEqual(snap.phase_evidence.status, 'read');
    strictEqual(snap.phase_evidence.activated, false);
    strictEqual(snap.phase_evidence.ref_name, 'plugin-runtime-v0.90.0');
  });

  it('names a missing or malformed marker and install record with fixed reason codes', async () => {
    for (const [label, overrides, status, reasonCode] of [
      ['no marker', { 'scripts/data/codex-pin-floors.json': undefined }, 'absent', 'marker-missing'],
      ['activated is not a boolean', { 'scripts/data/codex-pin-floors.json': okRead({ activated: 'yes' }) }, 'invalid', 'marker-invalid'],
      ['marker is not JSON', { 'scripts/data/codex-pin-floors.json': { ok: false, reason: 'Unexpected token } in JSON at position 3' } }, 'invalid', 'marker-invalid'],
      ['no install record', { '.codex-marketplace-install.json': undefined }, 'unavailable', 'install-record-missing'],
      ['a record without a revision', { '.codex-marketplace-install.json': okRead({ ...RECORD, revision: undefined }) }, 'unavailable', 'install-record-invalid'],
    ]) {
      const { readJson } = reader(files(overrides));
      const snap = await readCodexSnapshot({ installLocation: ROOT, readJson });
      strictEqual(snap.phase_evidence.status, status, label);
      strictEqual(snap.phase_evidence.reason_code, reasonCode, label);
      strictEqual(snap.phase_evidence.activated, null, label);
    }
  });

  it('a snapshot that keeps moving is changed: its catalog is withheld, and no regression is diagnosed', async () => {
    // Every record read sees another revision: the catalog of one revision is never
    // paired with the marker of another, and none of its targets is reported.
    let recordReads = 0;
    const { readJson } = reader(files({
      '.agents/plugins/marketplace.json': okRead({ plugins: [pinned('runtime', '0.1.0')] }),
      '.codex-marketplace-install.json': () => okRead({ ...RECORD, revision: String(recordReads++ % 10).repeat(40) }),
    }));
    const snap = await readCodexSnapshot({ installLocation: ROOT, readJson });
    strictEqual(snap.phase_evidence.status, 'changed');
    strictEqual(snap.phase_evidence.reason_code, 'snapshot-changed');
    strictEqual(snap.catalog.read_status, 'unknown');
    deepStrictEqual(snap.catalog.targets, {}, 'no target of a superseded revision');
    const registration = { status: 'registered', canonical: true, source_kind: 'github', install_location: ROOT };
    deepStrictEqual(diagnoseCodexPinPhase({ registration, catalog: snap.catalog, phaseEvidence: snap.phase_evidence }), { diagnosis: 'phase-unknown', reason_code: 'snapshot-changed' });
  });

  it('a snapshot replaced once during the read is read again, and the second pass is the evidence', async () => {
    let recordReads = 0;
    const { readJson, reads } = reader(files({
      '.codex-marketplace-install.json': () => okRead(recordReads++ === 0 ? RECORD : { ...RECORD, revision: 'd'.repeat(40) }),
    }));
    const snap = await readCodexSnapshot({ installLocation: ROOT, readJson });
    strictEqual(reads.length, 8, 'two full passes');
    strictEqual(snap.phase_evidence.status, 'read');
    strictEqual(snap.phase_evidence.revision, 'd'.repeat(40));
  });

  it('a record that appears or vanishes between the two reads is a move, read again', async () => {
    // Codex moves the old snapshot aside, then renames the staged one in: the first record
    // read finds none, the second finds the new one. The second pass reads the new catalog.
    const PINNED = { plugins: [pinned('runtime', '0.2.0')] };
    for (const [label, sequence] of [
      ['missing → valid', [undefined, okRead(RECORD)]],
      ['valid → missing', [okRead(RECORD), undefined]],
      ['invalid → valid', [okRead({ ...RECORD, revision: 'local' }), okRead(RECORD)]],
    ]) {
      let recordReads = 0;
      let catalogReads = 0;
      const { readJson, reads } = reader(files({
        '.codex-marketplace-install.json': () => (recordReads < 2 ? sequence[recordReads++] : (recordReads++, okRead(RECORD))),
        '.agents/plugins/marketplace.json': () => (catalogReads++ === 0 ? okRead(LOCAL_CATALOG) : okRead(PINNED)),
      }));
      const snap = await readCodexSnapshot({ installLocation: ROOT, readJson });
      strictEqual(reads.length, 8, `${label}: two full passes`);
      strictEqual(snap.phase_evidence.status, 'read', label);
      strictEqual(snap.catalog.pin_phase, 'pinned', `${label}: the second pass's catalog`);
    }
    // Two parseable invalid records that differ are a move too.
    {
      let recordReads = 0;
      const { readJson, reads } = reader(files({
        '.codex-marketplace-install.json': () => okRead(recordReads++ === 0 ? { ...RECORD, revision: 'x1' } : { ...RECORD, revision: 'x2' }),
      }));
      await readCodexSnapshot({ installLocation: ROOT, readJson });
      strictEqual(reads.length, 8, 'invalid → another invalid: two passes');
    }
    // CONTROL: a record missing from both reads is unavailable after one pass.
    const { readJson, reads } = reader(files({ '.codex-marketplace-install.json': undefined }));
    strictEqual((await readCodexSnapshot({ installLocation: ROOT, readJson })).phase_evidence.reason_code, 'install-record-missing');
    strictEqual(reads.length, 4);
  });

  it('a ref with printable non-ASCII characters is a ref Codex writes', async () => {
    const { readJson } = reader(files({ '.codex-marketplace-install.json': okRead({ ...RECORD, ref_name: 'release-한글' }) }));
    const snap = await readCodexSnapshot({ installLocation: ROOT, readJson });
    strictEqual(snap.phase_evidence.status, 'read');
    strictEqual(snap.phase_evidence.ref_name, 'release-한글');
    // CONTROL: a ref holding a space or a control character is not one word.
    for (const ref of ['two words', 'tab\there']) {
      const bad = reader(files({ '.codex-marketplace-install.json': okRead({ ...RECORD, ref_name: ref }) }));
      strictEqual((await readCodexSnapshot({ installLocation: ROOT, readJson: bad.readJson })).phase_evidence.reason_code, 'install-record-invalid', ref);
    }
  });

  it('a record missing a field Codex always writes is invalid', async () => {
    for (const field of ['source_type', 'sparse_paths', 'ref_name']) {
      for (const value of [undefined, ...(field === 'ref_name' ? [] : [null])]) {
        const record = { ...RECORD };
        if (value === undefined) delete record[field]; else record[field] = value;
        const { readJson } = reader(files({ '.codex-marketplace-install.json': okRead(record) }));
        const snap = await readCodexSnapshot({ installLocation: ROOT, readJson });
        strictEqual(snap.phase_evidence.reason_code, 'install-record-invalid', `${field}=${value}`);
      }
    }
  });

  it('a move in any record field, the revision held, is a move', async () => {
    for (const [field, value] of [
      ['source', 'git@github.com:each4all/agentic-plugins.git'],
      ['source_type', 'github'],
      ['ref_name', 'main'],
      ['sparse_paths', ['plugins/runtime']],
    ]) {
      let recordReads = 0;
      const { readJson } = reader(files({
        '.codex-marketplace-install.json': () => okRead(recordReads++ % 2 === 0 ? RECORD : { ...RECORD, [field]: value }),
      }));
      strictEqual((await readCodexSnapshot({ installLocation: ROOT, readJson })).phase_evidence.status, 'changed', field);
    }
  });

  it('a record that is malformed, or attests a local checkout or a foreign remote, is no evidence', async () => {
    for (const [label, record, reasonCode] of [
      ['a numeric ref', { ...RECORD, ref_name: 42 }, 'install-record-invalid'],
      ['a non-string sparse path', { ...RECORD, sparse_paths: [42] }, 'install-record-invalid'],
      ['a revision that is not a commit id', { ...RECORD, revision: 'local' }, 'install-record-invalid'],
      ['a local checkout', { ...RECORD, source_type: 'local', source: '/tmp/checkout' }, 'install-record-foreign'],
      ['a foreign remote', { ...RECORD, source: 'https://example.invalid/other.git' }, 'install-record-foreign'],
    ]) {
      const { readJson } = reader(files({ '.codex-marketplace-install.json': okRead(record) }));
      const snap = await readCodexSnapshot({ installLocation: ROOT, readJson });
      strictEqual(snap.phase_evidence.status, 'unavailable', label);
      strictEqual(snap.phase_evidence.reason_code, reasonCode, label);
    }
  });

  it('a catalog that cannot be read records a fixed code, never the parse message', async () => {
    const { readJson } = reader(files({ '.agents/plugins/marketplace.json': { ok: false, reason: 'Unexpected token C52_PRIVATE_FRAGMENT' } }));
    const snap = await readCodexSnapshot({ installLocation: ROOT, readJson });
    strictEqual(snap.catalog.reason, 'catalog-unreadable');
    doesNotMatch(JSON.stringify(snap), /C52_PRIVATE_FRAGMENT/);
  });

  it('a catalog whose plugins field is not an array is unreadable; an empty array is empty', async () => {
    const shapeless = reader(files({ '.agents/plugins/marketplace.json': okRead({ name: 'agentic-plugins' }) }));
    const snap = await readCodexSnapshot({ installLocation: ROOT, readJson: shapeless.readJson });
    strictEqual(snap.catalog.read_status, 'unreadable');
    strictEqual(snap.catalog.reason, 'catalog-shape');
    const none = reader(files({ '.agents/plugins/marketplace.json': okRead({ plugins: [] }) }));
    strictEqual((await readCodexSnapshot({ installLocation: ROOT, readJson: none.readJson })).catalog.pin_phase, 'empty');
  });
});

describe('C52 — doctor reports a canonical catalog that lost its pins after activation', () => {
  const LOCAL_ROWS = [{ name: 'runtime', source: { source: 'local', path: './plugins/runtime' } }];

  async function doctorWith({ clone, codexHome, registrationRows = null }) {
    const map = probeMap(clone, { listVersion: '0.1.0' });
    if (registrationRows) map['codex plugin marketplace list --json'] = okResult(JSON.stringify(registrationRows));
    return runDoctor({ repoRoot: tmp('codex-identity-repo-'), homeDir: tmp('codex-identity-doctor-home-'), env: { CODEX_HOME: codexHome }, runner: mixedRunner(map) });
  }

  async function snapshot({ activated, record = {} }) {
    const built = await buildClone();
    await writeCatalog(built.clone, LOCAL_ROWS);
    await writeSnapshotPhase(built.clone, { activated, record });
    const codexHome = tmp('codex-identity-codex-');
    await install(built.clone, built.c1, codexHome, '0.1.0');
    return { clone: built.clone, codexHome };
  }

  it('the marker set and every entry local: one warning, with the revision and the recovery', async () => {
    const report = await doctorWith(await snapshot({ activated: true, record: { revision: 'e'.repeat(40) } }));
    deepStrictEqual(report.codex_install_identity.pin_diagnosis, { diagnosis: 'regression', reason_code: null });
    const issues = report.host_parity.issues.filter((issue) => issue.id === 'codex_catalog_unpinned_after_activation');
    strictEqual(issues.length, 1);
    strictEqual(issues[0].severity, 'warning');
    strictEqual(issues[0].evidence, `revision=${'e'.repeat(12)}, ref=default`);
    match(issues[0].next_step, /marker-without-pins recovery in docs\/runbooks\/codex-pin-activation\.md/);
    match(issues[0].next_step, /codex plugin marketplace upgrade agentic-plugins/);
    match(formatText(report), /pin-phase=unpinned \(after activation: the canonical catalog lost its pins\)/);
  });

  it('an install record without a marker is phase-unknown, and raises nothing', async () => {
    const report = await doctorWith(await snapshot({ activated: undefined }));
    deepStrictEqual(report.codex_install_identity.pin_diagnosis, { diagnosis: 'phase-unknown', reason_code: 'marker-missing' });
    ok(!report.host_parity.issues.some((issue) => issue.id === 'codex_catalog_unpinned_after_activation'));
    match(formatText(report), /activation phase unknown \(marker-missing\): currentness unknown, not stale/);
  });

  it('a typed local registration over the same files is a local override: nothing of it is read', async () => {
    const files = await snapshot({ activated: true });
    const report = await doctorWith({
      ...files,
      registrationRows: [{ name: 'agentic-plugins', root: files.clone, marketplaceSource: { sourceType: 'local', source: '/home/dev/each4all/agentic-plugins' } }],
    });
    deepStrictEqual(report.codex_install_identity.pin_diagnosis, { diagnosis: 'local-override', reason_code: null });
    strictEqual(report.codex_install_identity.catalog_read_status, 'unknown', 'the override root is not read as the registered snapshot');
    strictEqual(report.codex_install_identity.phase_evidence, null);
    ok(!report.host_parity.issues.some((issue) => issue.id === 'codex_catalog_unpinned_after_activation'));
    match(formatText(report), /local override: registered from a local source/);
  });

  it('a report from a runtime that read no phase evidence never renders or raises a regression', async () => {
    // A genuine legacy summary: the fields an older runtime wrote, and no phase evidence.
    const legacy = { catalog_read_status: 'versionless', pin_phase: 'unpinned', snapshot_root_registered: true, invalid: [], unpinned: ['runtime'], plugins: {}, sibling_resolution: { cross_host: [] } };
    deepStrictEqual(inspectCodexInstallIdentityParity(legacy), [], 'no warning without a diagnosis');
    const report = await doctorWith(await snapshot({ activated: true }));
    const text = formatText({ ...report, codex_install_identity: legacy, host_parity: { ...report.host_parity, issues: inspectCodexInstallIdentityParity(legacy) } });
    match(text, /pin-phase=unpinned \(no phase evidence: currentness unknown, not stale\)/);
    doesNotMatch(text, /after activation/);
    doesNotMatch(text, /codex_catalog_unpinned_after_activation/);
    match(formatText({ ...report, codex_install_identity: { ...legacy, pin_phase: 'mixed' } }), /pin-phase=mixed \(no phase evidence/);
  });
});

describe('C54 — doctor shows the snapshot revision at info level, never as a warning', () => {
  async function doctorFor({ clone, codexHome }) {
    return runDoctor({ repoRoot: tmp('codex-identity-repo-'), homeDir: tmp('codex-identity-doctor-home-'), env: { CODEX_HOME: codexHome }, runner: mixedRunner(probeMap(clone, { listVersion: '0.1.0' })) });
  }

  function commitAt(clone, message, date) {
    const env = { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date };
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', message], { cwd: clone, env });
    return execFileSync('git', ['-C', clone, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  }

  async function pinnedSnapshot(record) {
    const built = await buildClone();
    // The recorded commit is not HEAD, and its date differs from HEAD's.
    built.recorded = commitAt(built.clone, 'recorded', '2020-01-02T03:04:05+00:00');
    built.head = commitAt(built.clone, 'later', '2021-06-07T08:09:10+00:00');
    await writeCatalog(built.clone, [pinned('runtime', '0.1.0', built.c1)]);
    await writeSnapshotPhase(built.clone, { activated: true, record: record(built) });
    const codexHome = tmp('codex-identity-codex-');
    await install(built.clone, built.c1, codexHome, '0.1.0');
    return { ...built, codexHome };
  }

  it('reads the recorded revision\'s commit date (not HEAD\'s) and prints it with the refresh command, raising nothing', async () => {
    const built = await pinnedSnapshot(({ recorded }) => ({ revision: recorded }));
    const report = await doctorFor(built);
    const evidence = report.codex_install_identity.phase_evidence;
    strictEqual(evidence.revision, built.recorded);
    strictEqual(evidence.revision_committed_at, '2020-01-02T03:04:05Z');
    const line = formatText(report).split('\n').find((entry) => entry.startsWith('- snapshot: '));
    ok(line, 'the snapshot line is printed');
    match(line, new RegExp(`^- snapshot: recorded revision=${built.recorded.slice(0, 12)} \\(committed 2020-01-02T03:04:05Z\\); recorded ref=default \\(info: `));
    match(line, /cannot tell whether a newer revision exists/);
    match(line, /can fail silently/);
    match(line, /`codex plugin marketplace upgrade agentic-plugins`/);
    ok(!report.host_parity.issues.some((issue) => /snapshot|refresh|refill/.test(issue.id)), 'no parity entry for the snapshot');
  });

  it('a revision absent from the snapshot\'s objects prints "commit date unknown"', async () => {
    const report = await doctorFor(await pinnedSnapshot(() => ({ revision: 'b'.repeat(40) })));
    strictEqual(report.codex_install_identity.phase_evidence.revision_committed_at, null);
    match(formatText(report), /- snapshot: recorded revision=bbbbbbbbbbbb \(commit date unknown\); recorded ref=default/);
  });

  it('CONTROL: no line without a valid install record, or for a snapshot that moved during the read', async () => {
    const report = await doctorFor(await pinnedSnapshot(() => ({ revision: 'not-a-revision' })));
    strictEqual(report.codex_install_identity.phase_evidence.revision, null);
    doesNotMatch(formatText(report), /- snapshot: /);
    strictEqual(codexSnapshotRevisionLine({ status: 'changed', revision: 'c'.repeat(40), ref_name: null }), null);
    strictEqual(codexSnapshotRevisionLine(null), null);
  });

  it('the date is read inside the pass: a snapshot replaced while git runs is changed, and carries no date', async () => {
    const rec = (revision) => ({ ok: true, json: { source_type: 'git', source: 'https://github.com/each4all/agentic-plugins.git', ref_name: null, sparse_paths: [], revision } });
    const order = [];
    let generation = 0;
    const readJson = async (path) => {
      order.push(path.split('/').pop());
      if (path.endsWith('.codex-marketplace-install.json')) return rec((generation % 2 ? 'f' : 'e').repeat(40));
      if (path.endsWith('codex-pin-floors.json')) return { ok: true, json: { activated: true } };
      return { ok: true, json: { plugins: [] } };
    };
    // The replacement lands while the date is being read, in both passes.
    const readRevisionDate = async (revision) => { order.push(`date:${revision.slice(0, 1)}`); generation += 1; return '2020-01-02T03:04:05Z'; };
    const moved = await readCodexSnapshot({ installLocation: '/snap', readJson, readRevisionDate });
    strictEqual(moved.phase_evidence.status, 'changed');
    strictEqual(Object.hasOwn(moved.phase_evidence, 'revision_committed_at'), false);
    deepStrictEqual(order.slice(0, 5), ['.codex-marketplace-install.json', 'marketplace.json', 'codex-pin-floors.json', 'date:e', '.codex-marketplace-install.json']);
    // CONTROL: the same snapshot held still carries the date.
    const still = await readCodexSnapshot({ installLocation: '/snap', readJson: async (path) => (path.endsWith('.codex-marketplace-install.json') ? rec('e'.repeat(40)) : readJson(path)), readRevisionDate: async () => '2020-01-02T03:04:05Z' });
    strictEqual(still.phase_evidence.status, 'read');
    strictEqual(still.phase_evidence.revision_committed_at, '2020-01-02T03:04:05Z');
  });

  it('only doctor asks for the date: the shared probe without the option runs no git show and records no date', async () => {
    const built = await pinnedSnapshot(({ recorded }) => ({ revision: recorded }));
    const gitCalls = [];
    const result = await probeMachineHostState({ homeDir: tmp('codex-identity-home-'), codexHome: built.codexHome, env: {}, runner: mixedRunner(probeMap(built.clone, { listVersion: '0.1.0' }), gitCalls) });
    strictEqual(Object.hasOwn(result.codexInstallIdentity.phase_evidence, 'revision_committed_at'), false);
    ok(!gitCalls.some((call) => call.args.includes('show')), 'no git show without the option');
  });

  it('a snapshot without its own .git never borrows the enclosing repository\'s answer', async () => {
    const { clone, c1 } = await buildClone();
    const nested = join(clone, 'nested-snapshot');
    await mkdir(nested);
    const read = (snapshotRoot) => readSnapshotRevisionDate({ runner: mixedRunner({}), env: process.env, cwd: tmpdir(), timeoutMs: 10000, snapshotRoot, revision: c1 });
    strictEqual(await read(nested), null);
    match(await read(clone), /^\d{4}-\d{2}-\d{2}T/, 'CONTROL: the repository itself answers');
  });

  it('the date read is offline, scrubbed, signature-free and fails closed to null', async () => {
    const calls = [];
    const runner = async (command, args, options) => { calls.push({ command, args, env: options.env }); return okResult('2026-11-29T05:00:00+09:00\n'); };
    const revision = 'd'.repeat(40);
    strictEqual(await readSnapshotRevisionDate({ runner, env: { GIT_DIR: '/elsewhere', GIT_ALLOW_PROTOCOL: 'https' }, cwd: '/', timeoutMs: 1000, snapshotRoot: '/snap', revision }), '2026-11-29T05:00:00+09:00');
    deepStrictEqual(calls[0].args, ['--no-optional-locks', '--git-dir', join('/snap', '.git'), 'show', '-s', '--no-show-signature', '--format=%cI', `${revision}^{commit}`, '--']);
    strictEqual(calls[0].env.GIT_DIR, undefined);
    strictEqual(calls[0].env.GIT_NO_LAZY_FETCH, '1');
    strictEqual(calls[0].env.GIT_ALLOW_PROTOCOL, '', 'no transport is allowed');
    // A zero offset reads Z whichever spelling the installed git prints for UTC.
    for (const spelled of ['2020-01-02T03:04:05+00:00\n', '2020-01-02T03:04:05-00:00\n', '2020-01-02T03:04:05Z\n']) {
      strictEqual(await readSnapshotRevisionDate({ runner: async () => okResult(spelled), env: {}, cwd: '/', timeoutMs: 1000, snapshotRoot: '/snap', revision }), '2020-01-02T03:04:05Z');
    }
    for (const answer of [okResult('not a date\n'), okResult('2026-11-29T05:00:00Z\n2026-11-29T05:00:00Z\n'), { ok: false, exit_code: 128, stdout: '', stderr: '' }]) {
      strictEqual(await readSnapshotRevisionDate({ runner: async () => answer, env: {}, cwd: '/', timeoutMs: 1000, snapshotRoot: '/snap', revision }), null);
    }
    strictEqual(await readSnapshotRevisionDate({ runner: async () => { throw new Error('boom'); }, env: {}, cwd: '/', timeoutMs: 1000, snapshotRoot: '/snap', revision }), null);
    strictEqual(await readSnapshotRevisionDate({ runner, env: {}, cwd: '/', timeoutMs: 1000, snapshotRoot: '/snap', revision: 'HEAD' }), null);
    strictEqual(calls.length, 1, 'a revision that is not a hex id runs no git');
  });
});

describe('C52 — bootstrap reads a Codex local override as a flagged registration', () => {
  const LOCAL = { status: 'unknown', canonical: false, source_kind: 'local', flagged: 'local-source', install_location: null };
  function judgeMarketplace(fact) {
    const [step] = judgeSteps({
      expected: [{ id: 'marketplace.codex.registered', stage: 0, applicable: true, declinable: false, blocked_by: [] }],
      probe: { hosts: { claude: { plugins: {} }, codex: { plugins: {} } } },
      raw: { marketplaceRegistration: { codex: fact } },
      pluginSet: { plugins: {} },
      readers: {},
      hookVerdict: null,
      now: new Date('2026-11-30T00:00:00Z'),
    });
    return step;
  }

  it('satisfied and flagged, as a Claude directory source is, never unregistered', () => {
    const step = judgeMarketplace(LOCAL);
    strictEqual(step.status, 'satisfied');
    strictEqual(step.observed, 'local:non-canonical');
    match(step.recovery, /not the canonical github remote/);
    strictEqual(serializeProbe({ raw: { marketplaceRegistration: { codex: LOCAL } }, now: '2026-11-30T00:00:00Z' }).hosts.codex.marketplace, 'registered');
  });

  it('CONTROL: an unresolved registration stays unknown', () => {
    strictEqual(judgeMarketplace({ status: 'unknown', canonical: false, source_kind: null, flagged: null }).status, 'unknown');
  });
});
