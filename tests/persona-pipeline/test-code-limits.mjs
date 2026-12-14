// ADR-0073 Decision 5, item 2 and Decision 3, exit (c) (implementation note
// of 2026-12-13): the engineer's code limits record and the commit hold.
// The rules are held in process through the pure modules (lib/code-limits.mjs,
// lib/refine-runs.mjs refineCommitHold), then through the functions the CLI
// calls (state.mjs writeCodeLimits, readCodeLimits, allowRefineCommit) on a
// real workflow file; one CLI call covers the dispatcher's capability branch.

import { describe, it } from 'node:test';
import { deepStrictEqual, match, ok, rejects, strictEqual, throws } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { tmpDir } from '../_tmp.mjs';
import { personaInfo, personasFor, REPO_ROOT } from './_personas.mjs';

const RUN = 'rr-20261213T100000Z-abcdef';
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const RUN_B = 'rr-20261213T120000Z-123456';
const NOW = '2026-12-13T10:30:00Z';
const ORIGIN = { kind: 'refine-run', run: RUN };
const ACCEPT = { gate: 'recurring-finding', exit: 'defer', decided_at: '2026-12-13T10:20:00Z' };
const deferred = (n, extra = {}) => ({ key: `finding:F${n}`, severity: 'MAJOR', statement: `limit ${n}`, why: 'not on the primary path', revisit: 'when it is', ...extra });
const noEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('AGENTIC_')));
const AUTOPILOT_ENV = () => ({ ...noEnv(), AGENTIC_AUTOPILOT: 'autopilot-20261213T100000Z-abcdef' });

const run = (id, state, { ended = '2026-12-13T11:00:00Z', passes = [] } = {}) => ({
  id, state, started_at: '2026-12-13T10:00:00Z', ...(state === 'open' ? {} : { ended_at: ended }), passes, rejected_batches: 0, final_grant: 'none',
});
const openPassOf = (runId) => ({ id: `${runId}.p1`, state: 'open', opened_at: '2026-12-13T12:10:00Z', final: false, recritique_only: false });
const runsRaw = (...runs) => JSON.stringify({ v: 1, runs });
const overrideRaw = (runId, endedAt) => JSON.stringify({ v: 1, run: runId, run_ended_at: endedAt, decided_at: '2026-12-13T11:30:00Z', note_sha256: 'a'.repeat(64) });

for (const persona of personasFor('scripts/lib/code-limits.mjs')) {
  const P = personaInfo(persona);
  const C = await import(pathToFileURL(P.path('scripts/lib/code-limits.mjs')).href);
  const R = await import(pathToFileURL(P.path('scripts/lib/refine-runs.mjs')).href);
  const raise = (fn, code) => throws(fn, (err) => err instanceof C.CodeLimitsError && err.code === code);

  describe(`[${persona}] code limits record (lib/code-limits.mjs)`, () => {
    it('issues K-<n> ids by key, and the same request again changes nothing', () => {
      const one = C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1), deferred(2)] }, { origin: ORIGIN, now: NOW });
      deepStrictEqual(one.issued, ['K-1', 'K-2']);
      strictEqual(C.decodeCodeLimits(one.raw).state, 'ok');
      const again = C.applyCodeLimitsWrite(one.raw, { upsert: [deferred(1), deferred(2)] }, { origin: ORIGIN, now: '2026-12-13T10:40:00Z' });
      strictEqual(again.changed, false);
      strictEqual(again.raw, one.raw);
      const edited = C.applyCodeLimitsWrite(one.raw, { upsert: [deferred(1, { statement: 'limit one, restated' })] }, { origin: ORIGIN, now: '2026-12-13T10:40:00Z' });
      deepStrictEqual(edited.issued, []);
      strictEqual(edited.entries.find((e) => e.key === 'finding:F1').id, 'K-1');
    });

    it('never reuses an id, and a removed key comes back only as reopened, with a new id', () => {
      const one = C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW });
      const gone = C.applyCodeLimitsWrite(one.raw, { remove: ['K-1'] }, { origin: ORIGIN, now: NOW });
      deepStrictEqual(gone.removed, ['K-1']);
      strictEqual(C.applyCodeLimitsWrite(gone.raw, { remove: ['K-1'] }, { origin: ORIGIN, now: NOW }).changed, false);
      raise(() => C.applyCodeLimitsWrite(gone.raw, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW }), 'removed-key');
      const back = C.applyCodeLimitsWrite(gone.raw, { upsert: [deferred(1, { reopen: 'K-1' })] }, { origin: ORIGIN, now: NOW });
      deepStrictEqual(back.issued, ['K-2']);
      const next = C.applyCodeLimitsWrite(back.raw, { upsert: [deferred(3)] }, { origin: ORIGIN, now: NOW });
      deepStrictEqual(next.issued, ['K-3']);
    });

    it('a reopened limit is updated only by its current id: a delayed retry of the first write changes nothing', () => {
      const one = C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW });
      const gone = C.applyCodeLimitsWrite(one.raw, { remove: ['K-1'] }, { origin: ORIGIN, now: NOW });
      const back = C.applyCodeLimitsWrite(gone.raw, { upsert: [deferred(1, { reopen: 'K-1', statement: 'reopened' })] }, { origin: ORIGIN, now: NOW });
      raise(() => C.applyCodeLimitsWrite(back.raw, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW }), 'stale-write');
      const named = C.applyCodeLimitsWrite(back.raw, { upsert: [deferred(1, { id: 'K-2', statement: 'reopened, restated' })] }, { origin: ORIGIN, now: NOW });
      strictEqual(named.entries[0].statement, 'reopened, restated');
    });

    it('reopens a removed limit once, by its id: a replay changes nothing, and after a later removal it is refused', () => {
      const one = C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW });
      const gone = C.applyCodeLimitsWrite(one.raw, { remove: ['K-1'] }, { origin: ORIGIN, now: NOW });
      const reopen = { upsert: [deferred(1, { reopen: 'K-1' })] };
      const back = C.applyCodeLimitsWrite(gone.raw, reopen, { origin: ORIGIN, now: NOW });
      deepStrictEqual(back.issued, ['K-2']);
      const replay = C.applyCodeLimitsWrite(back.raw, reopen, { origin: ORIGIN, now: '2026-12-13T10:50:00Z' });
      strictEqual(replay.changed, false);
      const goneAgain = C.applyCodeLimitsWrite(back.raw, { remove: ['K-2'] }, { origin: ORIGIN, now: NOW });
      raise(() => C.applyCodeLimitsWrite(goneAgain.raw, reopen, { origin: ORIGIN, now: NOW }), 'stale-write');
      raise(() => C.applyCodeLimitsWrite(gone.raw, { upsert: [deferred(1, { reopen: 'K-9' })] }, { origin: ORIGIN, now: NOW }), 'unknown-id');
    });

    it('a plain write never removes or reopens an accepted entry, nor removes another source\'s', () => {
      const accepted = { key: 'finding:F9', accepted: true, severity: 'CRITICAL', statement: 's', effect: 'e', revisit: 'r' };
      const viaClear = C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW });
      raise(() => C.applyCodeLimitsWrite(viaClear.raw, { remove: ['K-1'] }, { origin: ORIGIN, now: NOW }), 'accepted-entry');
      raise(() => C.applyCodeLimitsWrite(viaClear.raw, { remove: ['K-1'], upsert: [deferred(9, { reopen: 'K-1' })] }, { origin: ORIGIN, now: NOW }), 'accepted-entry');
      const one = C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW });
      raise(() => C.applyCodeLimitsWrite(one.raw, { remove: ['K-1'] }, { origin: { kind: 'refine-run', run: RUN_B }, now: NOW }), 'other-source');
    });

    it('an accepted entry keeps its acceptance once removed: only its own gate removes or reopens it', () => {
      const accepted = { key: 'finding:F9', accepted: true, severity: 'CRITICAL', statement: 's', effect: 'e', revisit: 'r' };
      const other = { gate: 'critique-cap', exit: 'accept-known-limit', decided_at: '2026-12-13T10:25:00Z' };
      const viaClear = C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW });
      raise(() => C.applyCodeLimitsWrite(viaClear.raw, { remove: ['K-1'] }, { origin: ORIGIN, acceptedBy: other, now: NOW }), 'accepted-entry');
      const gone = C.applyCodeLimitsWrite(viaClear.raw, { remove: ['K-1'] }, { origin: ORIGIN, acceptedBy: { ...ACCEPT, decided_at: '2026-12-13T10:26:00Z' }, now: NOW });
      deepStrictEqual(JSON.parse(gone.raw).removed[0].accepted_by, ACCEPT);
      strictEqual(C.decodeCodeLimits(gone.raw).state, 'ok');
      raise(() => C.applyCodeLimitsWrite(gone.raw, { upsert: [deferred(9, { reopen: 'K-1' })] }, { origin: ORIGIN, now: NOW }), 'accepted-entry');
      raise(() => C.applyCodeLimitsWrite(gone.raw, { upsert: [{ ...accepted, reopen: 'K-1' }] }, { origin: ORIGIN, acceptedBy: other, now: NOW }), 'accepted-entry');
      deepStrictEqual(C.applyCodeLimitsWrite(gone.raw, { upsert: [{ ...accepted, reopen: 'K-1' }] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW }).issued, ['K-2']);
      // A removal keeps the state it had: an accepted one stripped of its
      // acceptance, or of both, reads unknown, never as a plain removal.
      const stripped = JSON.parse(gone.raw);
      strictEqual(stripped.removed[0].state, 'accepted');
      delete stripped.removed[0].accepted_by;
      strictEqual(C.decodeCodeLimits(JSON.stringify(stripped)).state, 'unreadable');
      delete stripped.removed[0].state;
      strictEqual(C.decodeCodeLimits(JSON.stringify(stripped)).state, 'unreadable');
      // An upsert by another gate never takes the accepted entry over.
      raise(() => C.applyCodeLimitsWrite(viaClear.raw, { upsert: [{ ...accepted, statement: 'taken over' }] }, { origin: ORIGIN, acceptedBy: other, now: NOW }), 'accepted-entry');
      strictEqual(C.applyCodeLimitsWrite(viaClear.raw, { upsert: [{ ...accepted, statement: 'restated' }] }, { origin: ORIGIN, acceptedBy: { ...ACCEPT, decided_at: '2026-12-13T10:26:00Z' }, now: NOW }).changed, true);
      const gateGone = C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: { kind: 'gate', ...ACCEPT }, acceptedBy: ACCEPT, now: NOW });
      const gateRemoved = JSON.parse(C.applyCodeLimitsWrite(gateGone.raw, { remove: ['K-1'] }, { origin: { kind: 'gate', ...ACCEPT }, acceptedBy: ACCEPT, now: NOW }).raw);
      strictEqual(C.decodeCodeLimits(JSON.stringify(gateRemoved)).state, 'ok');
      // A valid acceptance, but not the one the clear that wrote it recorded.
      gateRemoved.removed[0].accepted_by = { ...ACCEPT, decided_at: '2026-12-13T10:21:00Z' };
      strictEqual(C.decodeCodeLimits(JSON.stringify(gateRemoved)).state, 'unreadable');
    });

    it('an accepted entry never becomes a deferral, even from its own gate\'s clear, nor is reopened as one; a chain that changes gate reads unknown', () => {
      const accepted = { key: 'finding:F9', accepted: true, severity: 'MAJOR', statement: 's', effect: 'e', revisit: 'r' };
      const a = C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW });
      raise(() => C.applyCodeLimitsWrite(a.raw, { upsert: [deferred(9)] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW }), 'accepted-entry');
      const gone = C.applyCodeLimitsWrite(a.raw, { remove: ['K-1'] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW });
      raise(() => C.applyCodeLimitsWrite(gone.raw, { upsert: [deferred(9, { reopen: 'K-1' })] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW }), 'accepted-entry');
      const back = C.applyCodeLimitsWrite(gone.raw, { upsert: [{ ...accepted, reopen: 'K-1' }] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW });
      strictEqual(C.decodeCodeLimits(back.raw).state, 'ok');
      const other = { gate: 'critique-cap', exit: 'accept-known-limit', decided_at: '2026-12-13T10:25:00Z' };
      const forged = JSON.parse(back.raw);
      forged.entries[0].accepted_by = other;
      strictEqual(C.decodeCodeLimits(JSON.stringify(forged)).state, 'unreadable');
      // A chain forged to reopen the accepted limit as a deferral, every
      // entry well formed on its own, reads unknown too.
      const asDeferred = JSON.parse(back.raw);
      const deferral = JSON.parse(C.applyCodeLimitsWrite(undefined, { upsert: [deferred(9)] }, { origin: ORIGIN, now: NOW }).raw).entries[0];
      asDeferred.entries[0] = { ...deferral, id: asDeferred.entries[0].id };
      const read = C.decodeCodeLimits(JSON.stringify(asDeferred));
      strictEqual(read.state, 'unreadable');
      match(read.diagnostic, /not as accepted at that gate/);
    });

    it('reads a reopening chain with a missing link as unknown, and replays a reopening only with the same acceptance', () => {
      const one = C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW });
      const gone = C.applyCodeLimitsWrite(one.raw, { remove: ['K-1'] }, { origin: ORIGIN, now: NOW });
      const back = C.applyCodeLimitsWrite(gone.raw, { upsert: [deferred(1, { reopen: 'K-1' })] }, { origin: ORIGIN, now: NOW });
      const goneAgain = C.applyCodeLimitsWrite(back.raw, { remove: ['K-2'] }, { origin: ORIGIN, now: NOW });
      strictEqual(C.decodeCodeLimits(goneAgain.raw).state, 'ok');
      const unlinked = JSON.parse(goneAgain.raw);
      delete unlinked.removed[0].reopened_as;
      strictEqual(C.decodeCodeLimits(JSON.stringify(unlinked)).state, 'unreadable');
      const accepted = { key: 'finding:F9', accepted: true, severity: 'CRITICAL', statement: 's', effect: 'e', revisit: 'r' };
      const a = C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW });
      const aGone = C.applyCodeLimitsWrite(a.raw, { remove: ['K-1'] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW });
      const aBack = C.applyCodeLimitsWrite(aGone.raw, { upsert: [{ ...accepted, reopen: 'K-1' }] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW });
      strictEqual(C.applyCodeLimitsWrite(aBack.raw, { upsert: [{ ...accepted, reopen: 'K-1' }] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW }).changed, false);
      raise(() => C.applyCodeLimitsWrite(aBack.raw, { upsert: [{ ...accepted, reopen: 'K-1' }] }, { origin: ORIGIN, acceptedBy: { ...ACCEPT, decided_at: '2026-12-13T10:27:00Z' }, now: NOW }), 'stale-write');
      // The same acceptance with its members in another order is the same.
      const reordered = { decided_at: ACCEPT.decided_at, exit: ACCEPT.exit, gate: ACCEPT.gate };
      strictEqual(C.applyCodeLimitsWrite(aBack.raw, { upsert: [{ ...accepted, reopen: 'K-1' }] }, { origin: ORIGIN, acceptedBy: reordered, now: NOW }).changed, false);
      strictEqual(C.applyCodeLimitsWrite(a.raw, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: reordered, now: NOW }).changed, false);
      strictEqual(C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: reordered, now: NOW }).raw, a.raw);
      // A record stored with its origin and acceptance in another member
      // order is the same record: a write of the same entry changes nothing.
      const stored = JSON.parse(a.raw);
      stored.entries[0].origin = { run: RUN, kind: 'refine-run' };
      stored.entries[0].accepted_by = reordered;
      const storedRaw = JSON.stringify(stored);
      strictEqual(C.decodeCodeLimits(storedRaw).state, 'ok');
      strictEqual(C.applyCodeLimitsWrite(storedRaw, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW }).changed, false);
      // An origin given in another member order is stored in the one order.
      strictEqual(C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: { run: RUN, kind: 'refine-run' }, acceptedBy: ACCEPT, now: NOW }).raw, a.raw);
    });

    it('refuses a request whose upsert or remove is given but is not a list', () => {
      const one = C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW });
      raise(() => C.applyCodeLimitsWrite(one.raw, { upsert: null, remove: ['K-1'] }, { origin: ORIGIN, now: NOW }), 'bad-request');
      raise(() => C.applyCodeLimitsWrite(one.raw, { upsert: [deferred(2)], remove: null }, { origin: ORIGIN, now: NOW }), 'bad-request');
    });

    it('takes only calendar times: an acceptance, a write time or a removal time that is no date reads unknown', () => {
      const accepted = { key: 'finding:F9', accepted: true, severity: 'CRITICAL', statement: 's', effect: 'e', revisit: 'r' };
      raise(() => C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: { ...ACCEPT, decided_at: '2026-99-98T99:99:99Z' }, now: NOW }), 'bad-acceptance');
      raise(() => C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: '2026-02-30T10:00:00Z' }), 'bad-time');
      const a = C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW });
      strictEqual(C.decodeCodeLimits(a.raw.replace('"decided_at":"2026-12-13T10:20:00Z"', '"decided_at":"2026-99-98T99:99:99Z"')).state, 'unreadable');
      strictEqual(C.decodeCodeLimits(a.raw.replace(`"written_at":"${NOW}"`, '"written_at":"2026-12-32T10:30:00Z"')).state, 'unreadable');
      const removed = C.applyCodeLimitsWrite(C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW }).raw, { remove: ['K-1'] }, { origin: ORIGIN, now: '2026-12-13T10:40:00Z' }).raw;
      strictEqual(C.decodeCodeLimits(removed).state, 'ok');
      strictEqual(C.decodeCodeLimits(removed.replace('"at":"2026-12-13T10:40:00Z"', '"at":"2026-12-13T25:40:00Z"')).state, 'unreadable');
    });

    it('reads a record whose issued ids are not all accounted for, or whose acceptance contradicts its origin, as unknown', () => {
      strictEqual(C.decodeCodeLimits('{"v":1,"next":2,"entries":[],"removed":[]}').state, 'unreadable');
      const gate = { kind: 'gate', ...ACCEPT };
      const accepted = { key: 'finding:F9', accepted: true, severity: 'CRITICAL', statement: 's', effect: 'e', revisit: 'r' };
      const ok1 = C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: gate, acceptedBy: ACCEPT, now: NOW });
      strictEqual(C.decodeCodeLimits(ok1.raw).state, 'ok');
      const contradicted = ok1.raw.replace('"decided_at":"2026-12-13T10:20:00Z"}', '"decided_at":"2026-12-13T10:21:00Z"}');
      ok(contradicted !== ok1.raw);
      strictEqual(C.decodeCodeLimits(contradicted).state, 'unreadable');
      raise(() => C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: gate, acceptedBy: { ...ACCEPT, decided_at: NOW }, now: NOW }), 'bad-origin');
      raise(() => C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: gate, now: NOW }), 'bad-origin');
    });

    it('refuses a request whose text gives a member twice', () => {
      raise(() => C.parseCodeLimitsRequest('{"upsert":[{"key":"finding:F1"}],"upsert":[]}'), 'bad-request');
      raise(() => C.parseCodeLimitsRequest('{"upsert":[{"key":"finding:F1","key":"finding:F2"}]}'), 'bad-request');
      deepStrictEqual(C.parseCodeLimitsRequest(' { "remove" : [ "K-1" ] , "upsert":[{"a":"\\"x"}] } '), { remove: ['K-1'], upsert: [{ a: '"x' }] });
    });

    it('scopes a finding id to the refine run that wrote it, and never replaces an accepted entry with a deferral', () => {
      const one = C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW });
      const later = C.applyCodeLimitsWrite(one.raw, { upsert: [deferred(1, { statement: 'another finding F1' })] }, { origin: { kind: 'refine-run', run: RUN_B }, now: NOW });
      deepStrictEqual(later.issued, ['K-2']);
      deepStrictEqual(later.entries.map((e) => [e.id, e.statement]), [['K-1', 'limit 1'], ['K-2', 'another finding F1']]);
      const accepted = { key: 'finding:F9', accepted: true, severity: 'CRITICAL', statement: 's', effect: 'e', revisit: 'r' };
      const viaClear = C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW });
      raise(() => C.applyCodeLimitsWrite(viaClear.raw, { upsert: [deferred(9)] }, { origin: ORIGIN, now: NOW }), 'accepted-entry');
    });

    it('takes an acceptance only from a gate\'s accepting exit', () => {
      const accepted = { key: 'finding:F9', accepted: true, severity: 'CRITICAL', statement: 's', effect: 'e', revisit: 'r' };
      raise(() => C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: { ...ACCEPT, exit: 'fix-now' }, now: NOW }), 'bad-acceptance');
      for (const [gate, exits] of Object.entries(C.ACCEPTING_EXITS)) {
        for (const exit of exits) strictEqual(C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: { gate, exit, decided_at: NOW }, now: NOW }).changed, true);
      }
      const forged = C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: ACCEPT, now: NOW }).raw.replace('"exit":"defer"', '"exit":"fix-now"');
      strictEqual(C.decodeCodeLimits(forged).state, 'unreadable');
    });

    it('reads a later version, an unknown state, a duplicate member or a hand edit as unknown, never as none', () => {
      const one = C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW });
      const doc = JSON.parse(one.raw);
      strictEqual(C.decodeCodeLimits(JSON.stringify({ ...doc, v: 2 })).state, 'later-version');
      strictEqual(C.decodeCodeLimits(JSON.stringify({ ...doc, entries: [{ ...doc.entries[0], state: 'reopened' }] })).state, 'unreadable');
      strictEqual(C.decodeCodeLimits(JSON.stringify({ ...doc, entries: [{ ...doc.entries[0], origin: { kind: 'autopilot' } }] })).state, 'unreadable');
      strictEqual(C.decodeCodeLimits(one.raw.replace('"v":1,', '"v":1,"v":1,')).state, 'unreadable');
      strictEqual(C.decodeCodeLimits(one.raw.replace(',', ', ')).state, 'unreadable');
      strictEqual(C.activeCodeLimits(C.decodeCodeLimits(JSON.stringify({ ...doc, v: 2 }))), null);
      deepStrictEqual(C.activeCodeLimits(C.decodeCodeLimits(undefined)), []);
      raise(() => C.applyCodeLimitsWrite(JSON.stringify({ ...doc, v: 2 }), { upsert: [deferred(2)] }, { origin: ORIGIN, now: NOW }), 'unreadable');
    });

    it('refuses a ledger key, a CRITICAL deferral and an accepted entry outside its gate\'s clear', () => {
      raise(() => C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1, { key: 'ledger:abcdef12:F1' })] }, { origin: ORIGIN, now: NOW }), 'bad-entry');
      raise(() => C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1, { severity: 'CRITICAL' })] }, { origin: ORIGIN, now: NOW }), 'bad-entry');
      const accepted = { key: 'finding:F9', accepted: true, severity: 'CRITICAL', statement: 's', effect: 'e', revisit: 'r' };
      raise(() => C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: ORIGIN, now: NOW }), 'accepted-outside-clear');
      const viaClear = C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: { kind: 'gate', ...ACCEPT }, acceptedBy: ACCEPT, now: NOW });
      strictEqual(viaClear.entries[0].state, 'accepted');
      deepStrictEqual(viaClear.entries[0].accepted_by, ACCEPT);
      deepStrictEqual(C.codeLimitLines(viaClear.entries), ['- K-1 (CRITICAL): accepted at recurring-finding (exit defer, decided 2026-12-13T10:20:00Z): s — effect: e; revisit: r']);
      raise(() => C.applyCodeLimitsWrite(undefined, { upsert: [accepted] }, { origin: ORIGIN, acceptedBy: { ...ACCEPT, gate: 'scope-routing' }, now: NOW }), 'bad-acceptance');
    });

    it('refuses a write past its bounds rather than truncate', () => {
      const many = Array.from({ length: C.CODE_LIMITS_ENTRIES_MAX + 1 }, (_, i) => deferred(i + 1));
      raise(() => C.applyCodeLimitsWrite(undefined, { upsert: many }, { origin: ORIGIN, now: NOW }), 'bad-request');
      const long = (n) => deferred(n, { statement: 'x'.repeat(900), why: 'y'.repeat(900) });
      raise(() => C.applyCodeLimitsWrite(undefined, { upsert: Array.from({ length: 20 }, (_, i) => long(i + 1)) }, { origin: ORIGIN, now: NOW }), 'too-large');
    });

    it('renders one commit-body line per entry and a note section', () => {
      const one = C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW });
      deepStrictEqual(C.codeLimitLines(one.entries), ['- K-1 (MAJOR): limit 1 — why it does not change the verdict: not on the primary path; revisit: when it is']);
      match(C.renderCodeLimitsNote(one.entries), /^### Known limits \(deferred\)\n\n- \*\*K-1\*\* \(MAJOR\) limit 1/);
    });
  });

  describe(`[${persona}] commit hold (lib/refine-runs.mjs refineCommitHold)`, () => {
    const ENDED = '2026-12-13T11:00:00Z';
    it('holds a commit after an incomplete run, and not after a complete one or with no record', () => {
      strictEqual(R.refineCommitHold(undefined, undefined), null);
      strictEqual(R.refineCommitHold(runsRaw(run(RUN, 'complete')), undefined), null);
      strictEqual(R.refineCommitHold(runsRaw(run(RUN, 'incomplete')), undefined).state, 'held');
    });

    it('a reader\'s view (status, continuation) reads a record that is not its encoder\'s text as unreadable, as admission does', () => {
      const dup = `{"v":1,"runs":${JSON.stringify([run(RUN, 'incomplete')])},"runs":[]}`;
      strictEqual(R.projectRefineRuns(dup).state, 'unreadable');
      strictEqual(R.refineCommitHold(dup, undefined).state, 'unknown');
      strictEqual(R.projectRefineRuns(runsRaw(run(RUN, 'incomplete'))).state, 'ok');
    });

    it('judges the last ended run, not an open successor', () => {
      strictEqual(R.refineCommitHold(runsRaw(run(RUN, 'incomplete'), run(RUN_B, 'open')), undefined).state, 'held');
      strictEqual(R.refineCommitHold(runsRaw(run(RUN, 'incomplete'), run(RUN_B, 'complete', { ended: '2026-12-13T13:00:00Z' })), undefined), null);
      strictEqual(R.refineCommitHold(runsRaw(run(RUN, 'incomplete'), run(RUN_B, 'incomplete', { ended: '2026-12-13T13:00:00Z' })), overrideRaw(RUN, ENDED)).run, RUN_B);
    });

    it('lets an override bound to the run and its end time allow it, but not while a successor has a pass open', () => {
      const runs = runsRaw(run(RUN, 'incomplete'));
      strictEqual(R.refineCommitHold(runs, overrideRaw(RUN, ENDED)), null);
      strictEqual(R.refineCommitHold(runs, overrideRaw(RUN, '2026-12-13T11:00:01Z')).state, 'held');
      strictEqual(R.refineCommitHold(runs, overrideRaw(RUN_B, ENDED)).state, 'held');
      strictEqual(R.refineCommitHold(runsRaw(run(RUN, 'incomplete'), run(RUN_B, 'open')), overrideRaw(RUN, ENDED)), null);
      const busy = R.refineCommitHold(runsRaw(run(RUN, 'incomplete'), run(RUN_B, 'open', { passes: [openPassOf(RUN_B)] })), overrideRaw(RUN, ENDED));
      strictEqual(busy.state, 'held');
      strictEqual(busy.reason, 'pass-open');
    });

    it('holds while any open run has a pass open, whatever the last ended run, or with none ended', () => {
      for (const before of [[], [run(RUN, 'complete')], [run(RUN, 'incomplete')]]) {
        const held = R.refineCommitHold(runsRaw(...before, run(RUN_B, 'open', { passes: [openPassOf(RUN_B)] })), before.length ? overrideRaw(RUN, ENDED) : undefined);
        strictEqual(held?.state, 'held', JSON.stringify(before));
        strictEqual(held.reason, 'pass-open');
        strictEqual(held.run, RUN_B);
        strictEqual(held.open_pass, `${RUN_B}.p1`);
      }
      // An open run with no pass open does not hold a complete one.
      strictEqual(R.refineCommitHold(runsRaw(run(RUN, 'complete'), run(RUN_B, 'open')), undefined), null);
    });

    it('refuses every write of a record that is not its encoder\'s text, so a hidden run is never dropped', () => {
      const hidden = runsRaw(run(RUN, 'incomplete')).replace('{"v":1,', '{"v":1,"runs":[],');
      throws(() => R.startRun(hidden, { now: '2026-12-13T13:00:00Z' }), (e) => e.code === 'unreadable');
      throws(() => R.applyRefineCommitOverride(hidden, undefined, { runId: RUN, now: NOW, noteSha256: 'b'.repeat(64) }), (e) => e.code === 'unreadable');
    });

    it('reads a record it cannot use as unknown, which holds', () => {
      strictEqual(R.refineCommitHold('{"v":2,"runs":[]}', undefined).state, 'unknown');
      strictEqual(R.refineCommitHold(runsRaw(run(RUN, 'incomplete')).replace('{', '{ '), undefined).state, 'unknown');
      strictEqual(R.refineCommitHold(runsRaw(run(RUN, 'complete')), '{"v":2}').state, 'unknown');
      strictEqual(R.refineCommitHold(runsRaw(run(RUN, 'complete')), '{"v":1}').state, 'unknown');
    });

    it('records an override only for the last ended run, ended incomplete, once', () => {
      const runs = runsRaw(run(RUN, 'incomplete'));
      const sha = 'b'.repeat(64);
      const one = R.applyRefineCommitOverride(runs, undefined, { runId: RUN, now: NOW, noteSha256: sha });
      strictEqual(one.changed, true);
      strictEqual(R.applyRefineCommitOverride(runs, one.raw, { runId: RUN, now: '2026-12-13T12:00:00Z', noteSha256: sha }).changed, false);
      throws(() => R.applyRefineCommitOverride(runs, undefined, { runId: RUN_B, now: NOW, noteSha256: sha }), (e) => e.code === 'not-last');
      throws(() => R.applyRefineCommitOverride(runsRaw(run(RUN, 'complete')), undefined, { runId: RUN, now: NOW, noteSha256: sha }), (e) => e.code === 'not-incomplete');
      throws(() => R.applyRefineCommitOverride(undefined, undefined, { runId: RUN, now: NOW, noteSha256: sha }), (e) => e.code === 'no-record');
    });
  });
}

// The functions the CLI calls, on a workflow file. The engineer writes and
// reads the records; the founder and the designer carry them unread.
const BASELINE = {
  branch: 'test',
  head: '0000000000000000000000000000000000000000',
  status_digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
};
// The record's line set to `raw` (or added), as a later writer would leave it.
function setRecord(workflowPath, key, raw) {
  const text = readFileSync(workflowPath, 'utf8');
  const line = `${key}: ${JSON.stringify(raw)}`;
  const re = new RegExp(`^${key}: .*$`, 'm');
  writeFileSync(workflowPath, re.test(text) ? text.replace(re, () => line) : text.replace(/\n---\n/, () => `\n${line}\n---\n`));
}

for (const persona of personasFor('scripts/lib/code-limits.mjs')) {
  const P = personaInfo(persona);
  const S = await import(pathToFileURL(P.path('scripts/state.mjs')).href);
  const C = await import(pathToFileURL(P.path('scripts/lib/code-limits.mjs')).href);
  const engineer = P.declaration.capabilities?.commit_surface === true;
  async function workflow(t) {
    const repoRoot = tmpDir(t, `${persona}-code-limits-`);
    await S.createWorkflow({ repoRoot, verb: 'refine', host: 'claude', persona, gitBaseline: BASELINE, originalRequest: 'code limits', env: noEnv() });
    const [workflowPath] = await S.listWorkflowFiles(repoRoot);
    return { repoRoot, workflowPath };
  }
  const cli = (...args) => spawnSync(process.execPath, [P.path('scripts/state.mjs'), ...args], { encoding: 'utf8', env: noEnv() });

  if (!engineer) {
    describe(`[${persona}] code limits: the commit surface's records, carried unread`, () => {
      it('has no code-limits subcommand and round-trips both records byte for byte', async (t) => {
        const { workflowPath } = await workflow(t);
        strictEqual(cli('code-limits', '--workflow-path', workflowPath).status, 2);
        setRecord(workflowPath, 'code_limits', '{"v":1,"next":1,"entries":[],"removed":[]}');
        setRecord(workflowPath, 'refine_commit_override', overrideRaw(RUN, '2026-12-13T11:00:00Z'));
        const before = readFileSync(workflowPath, 'utf8');
        await S.writeRefineRun({ workflowPath, action: 'start', env: noEnv(), now: new Date(NOW) });
        const after = readFileSync(workflowPath, 'utf8');
        ok(after.includes(`code_limits: ${JSON.stringify('{"v":1,"next":1,"entries":[],"removed":[]}')}`));
        ok(after.includes(`refine_commit_override: ${JSON.stringify(overrideRaw(RUN, '2026-12-13T11:00:00Z'))}`));
        ok(before !== after);
      });

      it('a refine with a carried code limits record still closes as it always has', async (t) => {
        const { workflowPath } = await workflow(t);
        setRecord(workflowPath, 'code_limits', '{"v":2}');
        const out = await S.finishVerb({ workflowPath, host: 'claude', nextAction: 'Commit', nextStep: { kind: 'commit', confidence: 'HIGH' }, env: noEnv(), now: new Date('2026-12-13T11:00:00Z') });
        strictEqual(out.terminal, true);
      });
    });
    continue;
  }

  describe(`[${persona}] code limits on a workflow file (writeCodeLimits, readCodeLimits, allowRefineCommit)`, () => {
    it('writes deferred limits in the open refine run, once, and reads them back as json, body and note', async (t) => {
      const { workflowPath } = await workflow(t);
      const started = await S.writeRefineRun({ workflowPath, action: 'start', env: noEnv(), now: new Date(NOW) });
      const runId = started.run.id;
      const one = await S.writeCodeLimits({ workflowPath, runId, request: { upsert: [deferred(1)] }, env: noEnv(), now: new Date(NOW) });
      deepStrictEqual(one.issued, ['K-1']);
      const before = readFileSync(workflowPath, 'utf8');
      const again = await S.writeCodeLimits({ workflowPath, runId, request: { upsert: [deferred(1)] }, env: noEnv(), now: new Date('2026-12-13T10:45:00Z') });
      strictEqual(again.changed, false);
      strictEqual(readFileSync(workflowPath, 'utf8'), before);
      const read = await S.readCodeLimits({ workflowPath });
      strictEqual(read.v, 1);
      strictEqual(read.state, 'ok');
      deepStrictEqual(read.entries.map((e) => e.id), ['K-1']);
      const body = cli('code-limits', '--workflow-path', workflowPath, '--format', 'body');
      strictEqual(body.status, 0, body.stderr);
      strictEqual(body.stdout, 'Known limits deferred at the refine cap (ADR-0073):\n- K-1 (MAJOR): limit 1 — why it does not change the verdict: not on the primary path; revisit: when it is\n');
      const note = cli('code-limits', '--workflow-path', workflowPath, '--format', 'note');
      strictEqual(note.status, 0, note.stderr);
      strictEqual(note.stdout, C.renderCodeLimitsNote(read.entries));
    });

    it('measures the frontmatter a limits write leaves with the keys a later release added, and refuses one past the bound', async (t) => {
      const { workflowPath } = await workflow(t);
      const started = await S.writeRefineRun({ workflowPath, action: 'start', env: noEnv(), now: new Date(NOW) });
      setRecord(workflowPath, 'zz_later_release', 'x'.repeat(240000));
      const before = readFileSync(workflowPath, 'utf8');
      const many = Array.from({ length: 12 }, (_, i) => deferred(i + 1, { statement: 's'.repeat(400) }));
      await rejects(S.writeCodeLimits({ workflowPath, runId: started.run.id, request: { upsert: many }, env: noEnv(), now: new Date(NOW) }), /past \d+ bytes/);
      strictEqual(readFileSync(workflowPath, 'utf8'), before);
    });

    it('refuses a request file that gives a member twice, writing nothing', async (t) => {
      const { workflowPath } = await workflow(t);
      const started = await S.writeRefineRun({ workflowPath, action: 'start', env: noEnv(), now: new Date(NOW) });
      const file = join(tmpDir(t, `${persona}-request-`), 'request.json');
      writeFileSync(file, `{"upsert":[${JSON.stringify(deferred(1))}],"upsert":[${JSON.stringify(deferred(2))}]}`);
      const before = readFileSync(workflowPath, 'utf8');
      const r = cli('code-limits-write', '--workflow-path', workflowPath, '--run-id', started.run.id, '--request-file', file);
      ok(r.status !== 0, r.stdout);
      match(r.stderr, /twice/);
      strictEqual(readFileSync(workflowPath, 'utf8'), before);
    });

    it('refuses a run that is not the latest open one, an accepted entry, and is inert under autopilot', async (t) => {
      const { workflowPath } = await workflow(t);
      await rejects(S.writeCodeLimits({ workflowPath, runId: RUN, request: { upsert: [deferred(1)] }, env: noEnv(), now: new Date(NOW) }), /is absent/);
      const runId = (await S.writeRefineRun({ workflowPath, action: 'start', env: noEnv(), now: new Date(NOW) })).run.id;
      await rejects(S.writeCodeLimits({ workflowPath, runId: RUN_B, request: { upsert: [deferred(1)] }, env: noEnv(), now: new Date(NOW) }), /not the workflow's latest/);
      const accepted = { key: 'finding:F9', accepted: true, severity: 'MAJOR', statement: 's', effect: 'e', revisit: 'r' };
      await rejects(S.writeCodeLimits({ workflowPath, runId, request: { upsert: [accepted] }, env: noEnv(), now: new Date(NOW) }), /only by the clear of the gate/);
      const before = readFileSync(workflowPath, 'utf8');
      const inert = await S.writeCodeLimits({ workflowPath, runId, request: { upsert: [deferred(1)] }, env: { ...AUTOPILOT_ENV(), AGENTIC_HOST: 'codex' }, now: new Date(NOW) });
      strictEqual(inert.inert, true);
      strictEqual(readFileSync(workflowPath, 'utf8'), before);
    });

    it('refuses a limits write over a refine-run record that is not its encoder\'s text, writing nothing', async (t) => {
      const { workflowPath } = await workflow(t);
      const runId = (await S.writeRefineRun({ workflowPath, action: 'start', env: noEnv(), now: new Date(NOW) })).run.id;
      const runs = (await S.readWorkflow(workflowPath)).frontmatter.refine_runs;
      setRecord(workflowPath, 'refine_runs', runs.replace('{"v":1,', '{"v":1,"runs":[],'));
      const before = readFileSync(workflowPath, 'utf8');
      await rejects(S.writeCodeLimits({ workflowPath, runId, request: { upsert: [deferred(1)] }, env: noEnv(), now: new Date(NOW) }), /cannot be read/);
      strictEqual(readFileSync(workflowPath, 'utf8'), before);
    });

    it('never overwrites a record it cannot read, and reads it as unknown', async (t) => {
      const { workflowPath } = await workflow(t);
      const runId = (await S.writeRefineRun({ workflowPath, action: 'start', env: noEnv(), now: new Date(NOW) })).run.id;
      setRecord(workflowPath, 'code_limits', '{"v":2,"next":1,"entries":[],"removed":[]}');
      const before = readFileSync(workflowPath, 'utf8');
      await rejects(S.writeCodeLimits({ workflowPath, runId, request: { upsert: [deferred(1)] }, env: noEnv(), now: new Date(NOW) }), /never overwritten/);
      strictEqual(readFileSync(workflowPath, 'utf8'), before);
      const read = await S.readCodeLimits({ workflowPath });
      strictEqual(read.state, 'later-version');
      strictEqual(read.entries, null);
      strictEqual(cli('code-limits', '--workflow-path', workflowPath, '--format', 'body').status, 1);
    });

    it('a standalone refine that completes with limits stays active on the next step commit, with no terminal marker', async (t) => {
      const finish = (workflowPath) => S.finishVerb({ workflowPath, host: 'claude', nextAction: 'Commit the refined change', nextStep: { kind: 'commit', confidence: 'HIGH' }, env: noEnv(), now: new Date('2026-12-13T11:00:00Z') });
      const limited = async (verb, { dropType = false } = {}) => {
        const repoRoot = tmpDir(t, `${persona}-limits-finish-`);
        await S.createWorkflow({ repoRoot, verb, host: 'claude', persona, gitBaseline: BASELINE, originalRequest: 'code limits', env: noEnv() });
        const [workflowPath] = await S.listWorkflowFiles(repoRoot);
        setRecord(workflowPath, 'code_limits', C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW }).raw);
        if (dropType) writeFileSync(workflowPath, readFileSync(workflowPath, 'utf8').replace(/^workflow_type: .*\n/m, ''));
        return workflowPath;
      };
      for (const dropType of [false, true]) {
        const workflowPath = await limited('refine', { dropType });
        const out = await finish(workflowPath);
        strictEqual(out.terminal, false);
        strictEqual(out.held.kind, 'limits');
        const { frontmatter } = await S.readWorkflow(workflowPath);
        strictEqual(frontmatter.terminal_marker, undefined);
        strictEqual(frontmatter.next_step_kind, 'commit');
      }
      strictEqual((await finish(await limited('critique'))).terminal, true);
      const plain = await workflow(t);
      strictEqual((await finish(plain.workflowPath)).terminal, true);
    });

    it('refuses a record key given twice', async (t) => {
      const { workflowPath } = await workflow(t);
      const text = readFileSync(workflowPath, 'utf8');
      writeFileSync(workflowPath, text.replace(/\n---\n/, () => `\nrefine_runs: ${JSON.stringify(runsRaw(run(RUN, 'incomplete')))}\nrefine_runs: ${JSON.stringify(runsRaw(run(RUN, 'complete')))}\n---\n`));
      await rejects(S.readCodeLimits({ workflowPath }), /refine_runs appears twice/);
    });

    it('reads the owner\'s note as a text argument file, given once', async (t) => {
      const { workflowPath } = await workflow(t);
      setRecord(workflowPath, 'refine_runs', runsRaw(run(RUN, 'incomplete')));
      const dir = tmpDir(t, `${persona}-note-`);
      const good = join(dir, 'good');
      const bad = join(dir, 'bad');
      writeFileSync(good, 'the owner commits it\n');
      writeFileSync(bad, Buffer.from([0x6f, 0x6b, 0x00, 0xff]));
      const before = readFileSync(workflowPath, 'utf8');
      const args = (...notes) => ['refine-commit-allow', '--workflow-path', workflowPath, '--run-id', RUN, ...notes.flatMap((n) => ['--note-file', n])];
      for (const notes of [[good, bad], [bad], [good, good]]) {
        const r = cli(...args(...notes));
        ok(r.status !== 0, `${notes}: ${r.stdout}`);
        strictEqual(readFileSync(workflowPath, 'utf8'), before);
      }
      strictEqual(cli(...args(good)).status, 0);
    });

    it('records the owner\'s decision to commit after the incomplete run, owner-only on either host, bound to that run', async (t) => {
      const { workflowPath } = await workflow(t);
      setRecord(workflowPath, 'refine_runs', runsRaw(run(RUN, 'incomplete')));
      const { frontmatter: held } = await S.readWorkflow(workflowPath);
      strictEqual(S.refineCommitAdmission(held).reason, 'refine-held');
      for (const host of ['claude', 'codex']) {
        await rejects(S.allowRefineCommit({ workflowPath, runId: RUN, note: 'ship it', host, env: { ...AUTOPILOT_ENV(), AGENTIC_HOST: host }, now: new Date(NOW) }), /refused under an autopilot run/);
      }
      await rejects(S.allowRefineCommit({ workflowPath, runId: RUN_B, note: 'ship it', env: noEnv(), now: new Date(NOW) }), /not the last ended run/);
      const out = await S.allowRefineCommit({ workflowPath, runId: RUN, note: 'ship it: the open findings are tracked', env: noEnv(), now: new Date(NOW) });
      strictEqual(out.changed, true);
      const { frontmatter, body } = await S.readWorkflow(workflowPath);
      strictEqual(S.refineCommitAdmission(frontmatter), null);
      match(body, /### Owner decision: commit after incomplete refine run rr-20261213T100000Z-abcdef at 2026-12-13T10:30:00Z\n\nship it: the open findings are tracked/);
      strictEqual((await S.allowRefineCommit({ workflowPath, runId: RUN, note: 'again', env: noEnv(), now: new Date('2026-12-13T12:00:00Z') })).changed, false);
      // A record the reader cannot use holds the commit, whatever the override says.
      setRecord(workflowPath, 'code_limits', '{"v":2}');
      strictEqual(S.refineCommitAdmission((await S.readWorkflow(workflowPath)).frontmatter).limits.state, 'later-version');
    });

    it('names an incomplete run before an open pass with the pass: it holds once the pass is settled', async (t) => {
      const { workflowPath } = await workflow(t);
      setRecord(workflowPath, 'refine_runs', runsRaw(run(RUN, 'incomplete'), run(RUN_B, 'open', { passes: [openPassOf(RUN_B)] })));
      const held = S.refineCommitAdmission((await S.readWorkflow(workflowPath)).frontmatter);
      strictEqual(held.hold.reason, 'pass-open');
      deepStrictEqual(held.hold.incomplete, { run: RUN, ended_at: '2026-12-13T11:00:00Z' });
      match(held.message, new RegExp(`pass ${RUN_B}\\.p1 open.*refine run ${RUN} ended incomplete.*refine-commit-allow .*--run-id ${RUN}`));
      setRecord(workflowPath, 'refine_runs', runsRaw(run(RUN, 'complete'), run(RUN_B, 'open', { passes: [openPassOf(RUN_B)] })));
      strictEqual(S.refineCommitAdmission((await S.readWorkflow(workflowPath)).frontmatter).hold.incomplete, null);
    });

    it('names every way on a hold needs: an unreadable limits record alone, and beside an incomplete run', async (t) => {
      const { workflowPath } = await workflow(t);
      setRecord(workflowPath, 'code_limits', '{"v":2}');
      const alone = S.refineCommitAdmission((await S.readWorkflow(workflowPath)).frontmatter);
      match(alone.message, /code limits record cannot be read/);
      setRecord(workflowPath, 'refine_runs', runsRaw(run(RUN, 'incomplete')));
      const both = S.refineCommitAdmission((await S.readWorkflow(workflowPath)).frontmatter);
      match(both.message, /refine-commit-allow/);
      match(both.message, /code limits record cannot be read .*: the owner's decision does not lift that/);
    });
  });
}

// ---------------------------------------------------------------------------
// The commit surface (phase7-commit.mjs): the refine limits in the commit
// body, and the hold on a new commit after an incomplete refine run.

for (const persona of personasFor('scripts/phase7-commit.mjs')) {
  const P = personaInfo(persona);
  const S = await import(pathToFileURL(P.path('scripts/state.mjs')).href);
  const C = await import(pathToFileURL(P.path('scripts/lib/code-limits.mjs')).href);
  const P7 = await import(pathToFileURL(P.path('scripts/phase7-commit.mjs')).href);
  const PHASE7_BIN = P.path('scripts/phase7-commit.mjs');
  const ENTRIES = C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1), deferred(2)] }, { origin: ORIGIN, now: NOW }).entries;
  const CAP = [{ id: 'C1-F1', severity: 'MAJOR', limit: 'a rare layout' }];

  describe(`[${persona}] the commit body lists the refine limits after the critique cap's`, () => {
    it('each section once, in order, before the trailer, in a composed body and after a worker\'s', () => {
      const refine = `${C.REFINE_LIMITS_HEADING}\n- K-1 (MAJOR): limit 1 — why it does not change the verdict: not on the primary path; revisit: when it is\n- K-2 (MAJOR): limit 2 — why it does not change the verdict: not on the primary path; revisit: when it is`;
      const cap = `${P7.DEFERRED_LIMITS_HEADING}\n- C1-F1 (MAJOR): a rare layout`;
      const composed = P7.composeBody({ originalRequest: 'topic', workflowId: 'wf-1', deferredLimits: CAP, refineLimits: ENTRIES });
      ok(composed.endsWith(`${cap}\n\n${refine}\n\nWorkflow-ID: wf-1`), composed);
      const stale = `What the change does.\n\n${C.REFINE_LIMITS_HEADING}\n- K-9 (MAJOR): an old one\n\nA closing note.`;
      const body = P7.composeBody({ workflowId: 'wf-1', intendedBody: stale, deferredLimits: CAP, refineLimits: ENTRIES });
      strictEqual(body, `What the change does.\n\nA closing note.\n\n${cap}\n\n${refine}\n\nWorkflow-ID: wf-1`);
      strictEqual(P7.composeBody({ workflowId: 'wf-1', intendedBody: 'Body.', refineLimits: [] }), 'Body.\n\nWorkflow-ID: wf-1');
      // A section shown inside a fenced example in the worker's body is the
      // body's text, not a generated section: it stays, with or without limits.
      const example = `How the section looks:\n\n\`\`\`\n${C.REFINE_LIMITS_HEADING}\n- K-1 (MAJOR): an example\n${P7.DEFERRED_LIMITS_HEADING}\n- C1-F1 (MAJOR): an example\n\`\`\`\n\nThe end.`;
      strictEqual(P7.composeBody({ workflowId: 'wf-1', intendedBody: example }), `${example}\n\nWorkflow-ID: wf-1`);
      strictEqual(P7.composeBody({ workflowId: 'wf-1', intendedBody: example, refineLimits: ENTRIES }), `${example}\n\n${refine}\n\nWorkflow-ID: wf-1`);
      // An inline span of three backticks opens no fence, and a fence never
      // closed protects nothing: the stale section after either is replaced.
      for (const opener of ['```inline``` code', '```']) {
        const stale = `${opener}\n\n${C.REFINE_LIMITS_HEADING}\n- K-9 (MAJOR): an old one`;
        const out = P7.composeBody({ workflowId: 'wf-1', intendedBody: stale, refineLimits: ENTRIES });
        strictEqual(out, `${opener}\n\n${refine}\n\nWorkflow-ID: wf-1`, opener);
      }
      // A line indented four blanks never closes a fence: the fence above
      // stays open, so it protects nothing, and the stale section is replaced.
      for (const fence of ['~~~', '```']) {
        const stale = `${fence}\n\n${C.REFINE_LIMITS_HEADING}\n- K-9 (MAJOR): an old one\n\n    ${fence}`;
        const out = P7.composeBody({ workflowId: 'wf-1', intendedBody: stale, refineLimits: ENTRIES });
        strictEqual(out, `${fence}\n\n    ${fence}\n\n${refine}\n\nWorkflow-ID: wf-1`, fence);
      }
      // With a closed fence later in the body, the inline span still opens none.
      const later = '```\nan example\n```';
      const spanThenFence = `\`\`\`inline\`\`\` code\n\n${C.REFINE_LIMITS_HEADING}\n- K-9 (MAJOR): an old one\n\n${later}`;
      strictEqual(P7.composeBody({ workflowId: 'wf-1', intendedBody: spanThenFence, refineLimits: ENTRIES }), `\`\`\`inline\`\`\` code\n\n${later}\n\n${refine}\n\nWorkflow-ID: wf-1`);
      // A fence nested in a list item, indented four spaces, is a fence too,
      // as is an indented code block: what CommonMark reads as code stays.
      const nested = `- an example:\n\n    \`\`\`\n    ${C.REFINE_LIMITS_HEADING}\n    - K-1 (MAJOR): an example\n    \`\`\`\n\nThe end.`;
      strictEqual(P7.composeBody({ workflowId: 'wf-1', intendedBody: nested, refineLimits: ENTRIES }), `${nested}\n\n${refine}\n\nWorkflow-ID: wf-1`);
      const indented = `An example:\n\n    ${C.REFINE_LIMITS_HEADING}\n    - K-1 (MAJOR): an example\n\nThe end.`;
      strictEqual(P7.composeBody({ workflowId: 'wf-1', intendedBody: indented, refineLimits: ENTRIES }), `${indented}\n\n${refine}\n\nWorkflow-ID: wf-1`);
      // The same finding id in both sources is two limits: never merged.
      const same = P7.composeBody({ workflowId: 'wf-1', intendedBody: 'Body.', deferredLimits: [{ id: 'K-1', severity: 'MAJOR', limit: 'x' }], refineLimits: ENTRIES });
      strictEqual(same.split('- K-1 (MAJOR)').length, 3);
    });
  });

  describe(`[${persona}] the commit is held after an incomplete refine run`, () => {
    async function repo(t, { clean = false } = {}) {
      const dir = tmpDir(t, `${persona}-refine-held-`);
      const texts = tmpDir(t, `${persona}-refine-held-texts-`);
      const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
      git('init', '-q', '-b', 'feat/s');
      git('config', 'user.name', 'refine-held');
      git('config', 'user.email', 'refine-held@example.invalid');
      git('config', 'commit.gpgsign', 'false');
      writeFileSync(join(dir, '.gitignore'), '.agentic-plugins/state/\n');
      writeFileSync(join(dir, 'a.mjs'), 'export const a = 0;\n');
      git('add', '.');
      git('commit', '-qm', 'chore: baseline', '--no-verify');
      const { filePath: wf } = await S.createWorkflow({
        repoRoot: dir, verb: 'refine', host: 'claude', gitBaseline: { branch: 'feat/s', head: git('rev-parse', 'HEAD'), status_digest: clean ? EMPTY : '' }, originalRequest: 'the topic', env: noEnv(),
      });
      await S.recordComposedFile({ workflowPath: wf, path: 'a.mjs', op: 'edit', env: noEnv() });
      writeFileSync(join(dir, 'a.mjs'), 'export const a = 1;\n');
      setRecord(wf, 'refine_runs', runsRaw(run(RUN, 'incomplete')));
      const subject = join(texts, 'subject');
      writeFileSync(subject, 'fix: set a to 1\n');
      const phase7 = (mode, env = noEnv(), extra = []) => spawnSync('node', [PHASE7_BIN, '--mode', mode, '--workflow-path', wf, '--repo-root', dir, '--host', 'claude', ...extra], { cwd: dir, encoding: 'utf8', env });
      const state = () => ({ head: git('rev-parse', 'HEAD'), index: git('diff', '--cached', '--name-only'), wf: readFileSync(wf, 'utf8') });
      return { dir, wf, git, subject, phase7, state };
    }

    it('plan and execute refuse it with nothing written; the owner\'s decision for that run lets it commit, the limits in its body', async (t) => {
      const { wf, git, subject, phase7, state } = await repo(t);
      const plan = phase7('plan');
      strictEqual(plan.status, P7.REFINE_HELD_EXIT, plan.stderr);
      const planned = JSON.parse(plan.stdout);
      strictEqual(planned.refine_hold.state, 'held');
      strictEqual(planned.refine_hold.run, RUN);
      const before = state();
      const refused = phase7('execute', noEnv(), ['--confirm-non-interactive', '--subject-file', subject]);
      strictEqual(refused.status, P7.REFINE_HELD_EXIT, refused.stderr);
      match(refused.stderr, /refine-commit-allow/);
      deepStrictEqual(state(), before);
      await S.allowRefineCommit({ workflowPath: wf, runId: RUN, note: 'the owner commits it', env: noEnv(), now: new Date(NOW) });
      setRecord(wf, 'code_limits', C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW }).raw);
      strictEqual(phase7('plan').status, 0);
      const done = phase7('execute', noEnv(), ['--confirm-non-interactive', '--subject-file', subject]);
      strictEqual(done.status, 0, done.stderr);
      ok(git('log', '-1', '--format=%B').includes(`${C.REFINE_LIMITS_HEADING}\n- K-1 (MAJOR): limit 1 — why it does not change the verdict: not on the primary path; revisit: when it is`));
    });

    it('the body lists the limits of the workflow beginCommit admitted, a limit written after the driver first read it included', { skip: process.platform === 'win32' && 'a POSIX sh fsmonitor hook' }, async (t) => {
      const { dir, wf, git, subject, phase7 } = await repo(t);
      await S.allowRefineCommit({ workflowPath: wf, runId: RUN, note: 'the owner commits it', env: noEnv(), now: new Date(NOW) });
      const read = readFileSync(wf, 'utf8');
      setRecord(wf, 'code_limits', C.applyCodeLimitsWrite(undefined, { upsert: [deferred(1)] }, { origin: ORIGIN, now: NOW }).raw);
      const later = join(tmpDir(t, `${persona}-refine-held-later-`), 'wf');
      writeFileSync(later, readFileSync(wf, 'utf8'));
      writeFileSync(wf, read);
      // The driver's first git call (after it read the workflow, before
      // beginCommit's lock) runs git's fsmonitor hook, which writes the limit:
      // a write between the driver's read and the admission.
      const hook = join(tmpDir(t, `${persona}-refine-held-hook-`), 'fsmonitor');
      writeFileSync(hook, `#!/bin/sh\n[ -e '${hook}.done' ] || { cp '${later}' '${wf}'; : > '${hook}.done'; }\nexit 1\n`, { mode: 0o755 });
      git('config', 'core.fsmonitor', hook);
      const done = phase7('execute', noEnv(), ['--confirm-non-interactive', '--subject-file', subject]);
      strictEqual(done.status, 0, done.stderr);
      ok(readFileSync(`${hook}.done`, 'utf8') === '');
      ok(git('log', '-1', '--format=%B').includes(`${C.REFINE_LIMITS_HEADING}\n- K-1 (MAJOR): limit 1`), git('log', '-1', '--format=%B'));
      void dir;
    });

    it('refuses a held commit before asking to confirm the staging set; a clean tree is never a commit, whatever --accept-current-tree says', async (t) => {
      const { dir, phase7, subject, state } = await repo(t);
      writeFileSync(join(dir, 'extra.txt'), 'not in the manifest\n');
      const before = state();
      const asked = phase7('execute', noEnv(), ['--subject-file', subject]);
      strictEqual(asked.status, P7.REFINE_HELD_EXIT, asked.stderr);
      deepStrictEqual(state(), before);
      strictEqual(P7.decideStagingBranch({ gitChanges: [], manifestPaths: ['a.mjs'], acceptCurrentTree: true }).branch, 'no-changes');
    });

    it('refuses a code limits record it cannot read, and under autopilot before any write', async (t) => {
      const { wf, subject, phase7, state } = await repo(t);
      await S.allowRefineCommit({ workflowPath: wf, runId: RUN, note: 'the owner commits it', env: noEnv(), now: new Date(NOW) });
      setRecord(wf, 'code_limits', '{"v":2}');
      const before = state();
      const refused = phase7('execute', noEnv(), ['--confirm-non-interactive', '--subject-file', subject]);
      strictEqual(refused.status, P7.REFINE_HELD_EXIT, refused.stderr);
      deepStrictEqual(state(), before);
      setRecord(wf, 'code_limits', '{"v":1,"next":1,"entries":[],"removed":[]}');
      setRecord(wf, 'refine_commit_override', overrideRaw(RUN_B, '2026-12-13T11:00:00Z'));
      const held = state();
      const auto = phase7('autopilot', { ...AUTOPILOT_ENV(), AGENTIC_HOST: 'claude' }, ['--subject-file', subject]);
      strictEqual(auto.status, P7.REFINE_HELD_EXIT, auto.stderr);
      deepStrictEqual(state(), held);
    });

    it('the plan names an incomplete run before an open pass in its refine_hold', async (t) => {
      const { wf, phase7 } = await repo(t);
      setRecord(wf, 'refine_runs', runsRaw(run(RUN, 'incomplete'), run(RUN_B, 'open', { passes: [openPassOf(RUN_B)] })));
      const plan = phase7('plan');
      strictEqual(plan.status, P7.REFINE_HELD_EXIT, plan.stderr);
      const hold = JSON.parse(plan.stdout).refine_hold;
      strictEqual(hold.reason, 'pass-open');
      deepStrictEqual(hold.incomplete, { run: RUN, ended_at: '2026-12-13T11:00:00Z' });
    });

    it('a refine run or pass does not open while a commit beginCommit admitted is in progress', async (t) => {
      const { wf } = await repo(t);
      await S.allowRefineCommit({ workflowPath: wf, runId: RUN, note: 'the owner commits it', env: noEnv(), now: new Date(NOW) });
      await S.beginCommit({ workflowPath: wf, host: 'claude', env: noEnv() });
      const before = readFileSync(wf, 'utf8');
      await rejects(S.writeRefineRun({ workflowPath: wf, action: 'start', env: noEnv() }), (e) => e.code === 'commit-in-progress');
      strictEqual(readFileSync(wf, 'utf8'), before);
    });

    it('neither a limits write nor a refine run\'s end lands while a commit beginCommit admitted is in progress', async (t) => {
      const { wf } = await repo(t);
      setRecord(wf, 'refine_runs', runsRaw(run(RUN, 'incomplete'), run(RUN_B, 'open')));
      await S.allowRefineCommit({ workflowPath: wf, runId: RUN, note: 'the owner commits it', env: noEnv(), now: new Date(NOW) });
      await S.beginCommit({ workflowPath: wf, host: 'claude', env: noEnv() });
      const before = readFileSync(wf, 'utf8');
      await rejects(S.writeCodeLimits({ workflowPath: wf, runId: RUN_B, request: { upsert: [deferred(1)] }, env: noEnv(), now: new Date(NOW) }), /commit of this workflow is in progress/);
      await rejects(S.writeRefineRun({ workflowPath: wf, action: 'end', runId: RUN_B, state: 'complete', env: noEnv() }), (e) => e.code === 'commit-in-progress');
      strictEqual(readFileSync(wf, 'utf8'), before);
    });

    it('a pass of an open refine run does not open while a commit beginCommit admitted is in progress', async (t) => {
      const { wf } = await repo(t);
      setRecord(wf, 'refine_runs', runsRaw(run(RUN, 'incomplete'), run(RUN_B, 'open')));
      await S.allowRefineCommit({ workflowPath: wf, runId: RUN, note: 'the owner commits it', env: noEnv(), now: new Date(NOW) });
      await S.beginCommit({ workflowPath: wf, host: 'claude', env: noEnv() });
      const before = readFileSync(wf, 'utf8');
      await rejects(S.writeRefineRun({ workflowPath: wf, action: 'pass-open', runId: RUN_B, env: noEnv() }), (e) => e.code === 'commit-in-progress');
      strictEqual(readFileSync(wf, 'utf8'), before);
    });

    it('a recovery of commits already landed is not held (ADR-0073 Decision 3, exit (c): new commits only)', async (t) => {
      const { wf, git, phase7 } = await repo(t);
      const id = (await S.readWorkflow(wf)).frontmatter.workflow_id;
      git('add', 'a.mjs');
      git('commit', '-qm', `fix: set a to 1\n\nWorkflow-ID: ${id}`, '--no-verify');
      const r = phase7('execute', noEnv(), ['--confirm-non-interactive']);
      strictEqual(r.status, 0, r.stderr);
      match(r.stderr, /A2 fast-path/);
    });

    it('a recovery reads the Workflow-ID trailer whatever trailer.separators says, and with any blank after its colon', async (t) => {
      for (const [config, gap] of [[['trailer.separators', '='], ' '], [null, '  '], [['trailer.wf.key', 'Workflow-ID:'], ' ']]) {
        const { wf, git, phase7 } = await repo(t);
        const id = (await S.readWorkflow(wf)).frontmatter.workflow_id;
        if (config) git('config', ...config);
        git('add', 'a.mjs');
        git('commit', '-qm', `fix: set a to 1\n\nWorkflow-ID:${gap}${id}`, '--no-verify');
        const r = phase7('execute', noEnv(), ['--confirm-non-interactive']);
        strictEqual(r.status, 0, r.stderr);
        match(r.stderr, /A2 fast-path/);
      }
    });

    it('a history read that fails is never read as no commits: it refuses', async (t) => {
      const { dir, wf, git } = await repo(t);
      const { frontmatter } = await S.readWorkflow(wf);
      const id = frontmatter.workflow_id;
      const baselineHead = frontmatter.git_baseline.head;
      git('add', 'a.mjs');
      git('commit', '-qm', `fix: set a to 1\n\nWorkflow-ID: ${id}`, '--no-verify');
      const head = git('rev-parse', 'HEAD');
      deepStrictEqual(P7.workflowCandidateShas({ repoRoot: dir, baselineHead, workflowId: id }), [head]);
      deepStrictEqual(P7.workflowCandidateShas({ repoRoot: dir, baselineHead, workflowId: 'wf-other' }), []);
      strictEqual(P7.workflowCandidateShas({ repoRoot: dir, baselineHead, workflowId: id, maxBuffer: 16 }), null);
      strictEqual(P7.workflowCandidateShas({ repoRoot: dir, baselineHead: 'f'.repeat(40), workflowId: id }), null);
      throws(() => P7.markedCommitShas({ repoRoot: dir, frontmatter, maxBuffer: 16 }), /cannot be read/);
      strictEqual(P7.classifyNoChanges({ repoRoot: dir, frontmatter, manifestPaths: ['a.mjs'], maxBuffer: 16 }).reason, 'git-probe-failed');
      // The paths a landed commit touched: a read past its buffer is null,
      // and the landed-subject check refuses on it.
      deepStrictEqual(P7.commitTouchedPaths(dir, head), ['a.mjs']);
      strictEqual(P7.commitTouchedPaths(dir, head, { maxBuffer: 2 }), null);
      strictEqual(P7.commitTouchedPaths(dir, 'f'.repeat(40)), null);
      throws(() => P7.landedSubjectProblems({ repoRoot: dir, shas: ['f'.repeat(40)], packageMap: [] }), /cannot be read/);
      // A subject that cannot be read while the paths can (one past the
      // subject read's output bound) refuses for the subject.
      const long = join(tmpDir(t, `${persona}-long-subject-`), 'message');
      writeFileSync(long, `fix: ${'x'.repeat(2 * 1024 * 1024)}\n`);
      git('commit', '-q', '--allow-empty', '-F', long, '--no-verify');
      const longSha = git('rev-parse', 'HEAD');
      deepStrictEqual(P7.commitTouchedPaths(dir, longSha), []);
      throws(() => P7.landedSubjectProblems({ repoRoot: dir, shas: [longSha], packageMap: [] }), /^Error: the subject of landed commit [0-9a-f]{7} cannot be read/);
      git('reset', '-q', '--hard', head);
      // A commit whose subject reads but whose tree is gone: its paths
      // cannot be read, and neither check takes that for no paths.
      // A later commit keeps git status readable while the marked commit's
      // own tree is gone.
      writeFileSync(join(dir, 'b.txt'), 'b\n');
      git('add', 'b.txt');
      git('commit', '-qm', 'chore: add b', '--no-verify');
      strictEqual(P7.classifyNoChanges({ repoRoot: dir, frontmatter, manifestPaths: ['a.mjs'] }).path, 'recovery');
      const tree = git('rev-parse', `${head}^{tree}`);
      rmSync(join(dir, '.git', 'objects', tree.slice(0, 2), tree.slice(2)));
      throws(() => P7.landedSubjectProblems({ repoRoot: dir, shas: [head], packageMap: [] }), /paths landed commit .* cannot be read/);
      strictEqual(git('status', '--porcelain'), '');
      strictEqual(P7.classifyNoChanges({ repoRoot: dir, frontmatter, manifestPaths: ['a.mjs'] }).reason, 'git-probe-failed');
    });

    it('reads object names only whole: each of the object format\'s length, the last ended by its newline', () => {
      const a = 'a'.repeat(40);
      const b = 'b'.repeat(64);
      deepStrictEqual(P7.parseObjectNames('', 40), []);
      deepStrictEqual(P7.parseObjectNames(`${a}\n${a}\n`, 40), [a, a]);
      deepStrictEqual(P7.parseObjectNames(`${b}\n`, 64), [b]);
      strictEqual(P7.parseObjectNames(`${a}\n${a}`, 40), null);
      strictEqual(P7.parseObjectNames(`${a}\n${a}a`, 40), null);
      strictEqual(P7.parseObjectNames(`${a}\n${a.slice(0, 39)}\n`, 40), null);
      strictEqual(P7.parseObjectNames(`${b}\n`, 40), null);
      strictEqual(P7.parseObjectNames(`${a}\n`, 64), null);
      strictEqual(P7.parseObjectNames(`${a}\n\n`, 40), null);
    });

    it('the recovery reads a trailer only beyond doubt: exactly `Workflow-ID: <id>`, in the last paragraph, nothing continuing it', () => {
      strictEqual(P7.recoveryTrailerMatch('fix: x\n\nBody.\n\nCo-Authored-By: a <a@b>\nworkflow-id:\t wf-1 \n', 'wf-1'), true);
      strictEqual(P7.recoveryTrailerMatch('fix: x\n\nWorkflow-ID: wf-1\n\nA closing paragraph.\n', 'wf-1'), false);
      strictEqual(P7.recoveryTrailerMatch('fix: x\n\nThe earlier Workflow-ID: wf-1 attempt.\nWorkflow-ID: wf-2\n', 'wf-1'), false);
      strictEqual(P7.recoveryTrailerMatch('fix: x\n\nWorkflow-ID: wf-12\n', 'wf-1'), false);
      strictEqual(P7.recoveryTrailerMatch('fix: x\n\nWorkflow-ID: wf-1 and more\n', 'wf-1'), false);
      strictEqual(P7.recoveryTrailerMatch('fix: x\n\nWorkflow-ID: wf-1\n  continued\n', 'wf-1'), false);
      strictEqual(P7.recoveryTrailerMatch('fix: x\n\n  See the following earlier workflow\nWorkflow-ID: wf-1\n', 'wf-1'), false);
      strictEqual(P7.recoveryTrailerMatch('fix: x\n\nA prose line\n  indented\nWorkflow-ID: wf-1\n', 'wf-1'), false);
      strictEqual(P7.recoveryTrailerMatch('fix: x\n\nCo-Authored-By: a\n  <a@b>\nWorkflow-ID: wf-1\n', 'wf-1'), true);
      strictEqual(P7.recoveryTrailerMatch('Workflow-ID: wf-1\n', 'wf-1'), false);
      // Every line of the paragraph is a trailer or continues one: a line of
      // prose or a fence around the Workflow-ID line is no trailer block.
      strictEqual(P7.recoveryTrailerMatch('fix: x\n\nThe workflow before this one ended with\nWorkflow-ID: wf-1\n', 'wf-1'), false);
      strictEqual(P7.recoveryTrailerMatch('fix: x\n\n```\nWorkflow-ID: wf-1\n```\n', 'wf-1'), false);
      strictEqual(P7.recoveryTrailerMatch('fix: x\n\nWorkflow-ID: wf-1\nas the example shows.\n', 'wf-1'), false);
    });

    for (const [name, body] of [['indented prose', '  See the following earlier workflow\nWorkflow-ID: '], ['unindented prose', 'The workflow before this one ended with\nWorkflow-ID: '], ['a fenced example', '```\nWorkflow-ID: ']]) {
      it(`a recovery blocks, never recovers, when the commit naming the workflow has ${name} in its last paragraph`, async (t) => {
        const { dir, wf, git, phase7 } = await repo(t);
        const { frontmatter } = await S.readWorkflow(wf);
        const id = frontmatter.workflow_id;
        git('add', 'a.mjs');
        git('commit', '-qm', `fix: set a to 1\n\n${body}${id}${name === 'a fenced example' ? '\n```' : ''}`, '--no-verify');
        strictEqual(P7.classifyNoChanges({ repoRoot: dir, frontmatter, manifestPaths: ['a.mjs'] }).reason, 'ambiguous-trailer');
        const before = readFileSync(wf, 'utf8');
        const r = phase7('execute', noEnv(), ['--confirm-non-interactive']);
        ok(r.status !== 0, r.stderr);
        match(r.stderr + r.stdout, /ambiguous-trailer|beyond doubt/);
        strictEqual(readFileSync(wf, 'utf8'), before);
      });
    }

    for (const baseline of ['0'.repeat(40), 'HEAD']) {
      it(`a workflow begun on an unborn branch (baseline ${baseline.slice(0, 4)}…) makes its first commit`, async (t) => {
        const dir = tmpDir(t, `${persona}-unborn-`);
        const texts = tmpDir(t, `${persona}-unborn-texts-`);
        const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
        git('init', '-q', '-b', 'feat/s');
        git('config', 'user.name', 'unborn');
        git('config', 'user.email', 'unborn@example.invalid');
        git('config', 'commit.gpgsign', 'false');
        writeFileSync(join(dir, '.gitignore'), '.agentic-plugins/state/\n');
        writeFileSync(join(dir, 'a.mjs'), 'export const a = 1;\n');
        const { filePath: wf } = await S.createWorkflow({
          repoRoot: dir, verb: 'compose', host: 'claude', gitBaseline: { branch: 'feat/s', head: baseline, status_digest: '' }, originalRequest: 'the topic', env: noEnv(),
        });
        await S.recordComposedFile({ workflowPath: wf, path: 'a.mjs', op: 'create', env: noEnv() });
        await S.recordComposedFile({ workflowPath: wf, path: '.gitignore', op: 'create', env: noEnv() });
        const { frontmatter } = await S.readWorkflow(wf);
        deepStrictEqual(P7.workflowCandidateShas({ repoRoot: dir, baselineHead: baseline, workflowId: frontmatter.workflow_id }), []);
        deepStrictEqual(P7.markedCommitShas({ repoRoot: dir, frontmatter }), []);
        const subject = join(texts, 'subject');
        writeFileSync(subject, 'feat: add a\n');
        const r = spawnSync('node', [PHASE7_BIN, '--mode', 'execute', '--workflow-path', wf, '--repo-root', dir, '--host', 'claude', '--confirm-non-interactive', '--subject-file', subject], { cwd: dir, encoding: 'utf8', env: noEnv() });
        strictEqual(r.status, 0, r.stderr);
        strictEqual(git('log', '-1', '--format=%s'), 'feat: add a');
        deepStrictEqual(P7.workflowCandidateShas({ repoRoot: dir, baselineHead: baseline, workflowId: frontmatter.workflow_id }), [git('rev-parse', 'HEAD')]);
      });

      it(`a retry after a marked root commit (baseline ${baseline.slice(0, 4)}…) checks its package paths, whatever log.showRoot says`, async (t) => {
        const dir = tmpDir(t, `${persona}-unborn-root-`);
        const texts = tmpDir(t, `${persona}-unborn-root-texts-`);
        const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
        git('init', '-q', '-b', 'feat/s');
        git('config', 'user.name', 'unborn');
        git('config', 'user.email', 'unborn@example.invalid');
        git('config', 'commit.gpgsign', 'false');
        git('config', 'log.showRoot', 'false');
        writeFileSync(join(dir, 'release-please-config.json'), readFileSync(join(REPO_ROOT, 'release-please-config.json'), 'utf8'));
        writeFileSync(join(dir, '.gitignore'), '.agentic-plugins/state/\n');
        mkdirSync(join(dir, 'plugins', 'engineer'), { recursive: true });
        mkdirSync(join(dir, 'plugins', 'runtime'), { recursive: true });
        writeFileSync(join(dir, 'plugins', 'engineer', 'a.mjs'), 'export const a = 1;\n');
        writeFileSync(join(dir, 'plugins', 'runtime', 'b.mjs'), 'export const b = 1;\n');
        const { filePath: wf } = await S.createWorkflow({
          repoRoot: dir, verb: 'compose', host: 'claude', gitBaseline: { branch: 'feat/s', head: baseline, status_digest: EMPTY }, originalRequest: 'the topic', env: noEnv(),
        });
        for (const path of ['plugins/engineer/a.mjs', 'plugins/runtime/b.mjs']) await S.recordComposedFile({ workflowPath: wf, path, op: 'create', env: noEnv() });
        const id = (await S.readWorkflow(wf)).frontmatter.workflow_id;
        git('add', '.gitignore', 'release-please-config.json', 'plugins/engineer/a.mjs');
        git('commit', '-qm', `chore: first package\n\nWorkflow-ID: ${id}`, '--no-verify');
        const root = git('rev-parse', 'HEAD');
        ok(P7.commitTouchedPaths(dir, root).includes('plugins/engineer/a.mjs'));
        const subject = join(texts, 'subject');
        writeFileSync(subject, 'fix(runtime): set b to 1\n');
        const r = spawnSync('node', [PHASE7_BIN, '--mode', 'autopilot', '--workflow-path', wf, '--repo-root', dir, '--host', 'claude', '--subject-file', subject], { cwd: dir, encoding: 'utf8', env: AUTOPILOT_ENV() });
        strictEqual(r.status, 9, r.stderr);
        strictEqual(git('rev-parse', 'HEAD'), root);
      });
    }

    it('a recovery counts only a commit whose trailer names the workflow, not one whose prose mentions it', async (t) => {
      const { wf, git, phase7 } = await repo(t);
      const id = (await S.readWorkflow(wf)).frontmatter.workflow_id;
      git('add', 'a.mjs');
      git('commit', '-qm', `fix: set a to 1\n\nThe earlier attempt Workflow-ID: ${id} is gone.\n\nWorkflow-ID: wf-other`, '--no-verify');
      const before = readFileSync(wf, 'utf8');
      const r = phase7('execute', noEnv(), ['--confirm-non-interactive', '--accept-current-tree']);
      ok(r.status !== 0, r.stderr);
      strictEqual(readFileSync(wf, 'utf8'), before);
    });

    it('under autopilot, a held commit on a clean baseline with no subject is refused as held (12), not for its subject', async (t) => {
      const { phase7, subject: _s, state } = await repo(t, { clean: true });
      const before = state();
      const auto = phase7('autopilot', { ...AUTOPILOT_ENV(), AGENTIC_HOST: 'claude' });
      strictEqual(auto.status, P7.REFINE_HELD_EXIT, auto.stderr);
      deepStrictEqual(state(), before);
    });

    it('beginCommit admits a new commit again under its lock: a hold recorded since its check refuses it, nothing written', async (t) => {
      const { wf } = await repo(t);
      const before = readFileSync(wf, 'utf8');
      await rejects(S.beginCommit({ workflowPath: wf, host: 'claude', env: noEnv() }), (err) => err instanceof S.RefineHeldError && err.refusal.hold.run === RUN);
      strictEqual(readFileSync(wf, 'utf8'), before);
      // A recovery lands nothing new: not held.
      await S.beginCommit({ workflowPath: wf, host: 'claude', env: noEnv(), admit: false });
    });

    it('the autopilot staging-set gate admits the commit again under its lock: a hold recorded since its check refuses it, nothing written', async (t) => {
      const { wf } = await repo(t);
      const before = readFileSync(wf, 'utf8');
      const out = await P7.recordStagingSetGate({ workflowPath: wf, host: 'claude', note: 'the set', env: noEnv() });
      strictEqual(out.refine_held?.hold.run, RUN);
      strictEqual(readFileSync(wf, 'utf8'), before);
      await S.allowRefineCommit({ workflowPath: wf, runId: RUN, note: 'the owner commits it', env: noEnv(), now: new Date(NOW) });
      const gated = await P7.recordStagingSetGate({ workflowPath: wf, host: 'claude', note: 'the set', env: noEnv() });
      strictEqual(gated.refine_held, undefined);
      strictEqual((await S.readWorkflow(wf)).frontmatter.awaiting_owner_gate, 'staging-set');
    });
  });
}
