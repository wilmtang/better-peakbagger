// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createClimberLists } from '../../src/background/climber-lists.ts';
import { createFavoritesStore } from '../../src/background/favorites-store.ts';
import { createIgnoredStore } from '../../src/background/ignored-store.ts';
import { readIgnoredSyncState, type IgnoredSyncClient } from '../../src/background/climber-list-sync.ts';
import { favoriteClimbers as F, FAVORITES_SYNC_KEY } from '../../src/favorites/favorite-climbers.ts';
import { favoritesListAdapter } from '../../src/background/favorites-sync-adapter.ts';
import * as I from '../../src/favorites/ignored-climbers.ts';
import { githubWriteQueue } from '../../src/github/github-write-queue.ts';
import { deferred } from '../helpers/deferred.mts';
import { fieldsOf } from '../helpers/result-fields.mts';
import { required } from '../helpers/required.mts';

const ignored = (cid: number) => ({ cid, name: `Climber ${cid}`, addedAt: 10 });
const favorite = (cid: number) => ({ ...ignored(cid), source: 'manual' as const });

function harness(legacyEnabled = false) {
    const values: Record<string, unknown> = {};
    const writes: string[][] = [];
    const remote = new Map<string, string>();
    const readPaths: string[] = [];
    const fixture = { connected: true, failWrite: false, legacyEnabled,
        accessHook: undefined as (() => Promise<void>) | undefined };
    const storage = {
        get: async (keys: string | string[]) => Object.fromEntries(
            (Array.isArray(keys) ? keys : [keys]).map(key => [key, structuredClone(values[key])])),
        set: async (patch: Record<string, unknown>) => {
            if (fixture.failWrite) throw new Error('write failed');
            writes.push(Object.keys(patch));
            Object.assign(values, structuredClone(patch));
        },
    };
    const client: IgnoredSyncClient = {
        readRootFile: async path => { readPaths.push(path); return remote.get(path) ?? null; },
        updateRootFile: async (path, update, _message, options) => {
            readPaths.push(path);
            const text = await update(remote.get(path) ?? null, { branch: 'main' });
            await options?.beforeCommit?.();
            remote.set(path, text);
            return { sha: 'head', branch: 'main' };
        },
    };
    const favoritesStore = createFavoritesStore({ storage });
    const ignoredStore = createIgnoredStore({ storage });
    const make = () => createClimberLists({
        storage, favoritesStore, ignoredStore,
        writeQueue: githubWriteQueue.createGithubWriteQueue({ commitFiles: () => assert.fail('unexpected batched write') }),
        legacyEnabled: async () => fixture.legacyEnabled,
        getAccess: async () => {
            await fixture.accessHook?.();
            return fixture.connected ? { authorizationEpoch: 1, repo: { owner: 'a', name: 'b', branch: 'main' }, client }
                : { error: { code: 'not-connected' } };
        },
    });
    const lists = make();
    const setRemote = (favorites: number[], ignoredIds: number[]) => {
        remote.set(favoritesListAdapter.path, favoritesListAdapter.serializeBackup(favorites.map(favorite)));
        remote.set(I.BACKUP_PATH, I.serializeBackup(ignoredIds.map(ignored)));
    };
    const setLocal = async (favorites: number[], ignoredIds: number[]) => {
        await storage.set({
            [F.FAVORITES_KEY]: { schemaVersion: 1, entries: favorites.map(favorite) },
            [I.IGNORED_KEY]: { schemaVersion: 1, revision: 1, entries: ignoredIds.map(ignored) },
        });
    };
    const expectLists = async (favorites: number[], ignoredIds: number[]) => {
        assert.deepEqual((await favoritesStore.read()).entries.map(e => e.cid).sort(), favorites.sort());
        assert.deepEqual((await ignoredStore.read()).entries.map(e => e.cid).sort(), ignoredIds.sort());
        assert.deepEqual(favoritesListAdapter.parseBackup(remote.get(favoritesListAdapter.path))?.map(e => e.cid).sort(), favorites);
        assert.deepEqual(I.parseBackup(remote.get(I.BACKUP_PATH))?.map(e => e.cid).sort(), ignoredIds);
    };
    return { fixture, storage, values, remote, readPaths, writes, setRemote, setLocal, expectLists, make, lists, favoritesStore, ignoredStore };
}

test('legacy consent migrates once and shared opt-in and offline opt-out write both states atomically', async () => {
    const h = harness(true);
    assert.deepEqual(await h.lists.action({ action: 'status' }), { ok: true, favorites: true, ignored: false });
    h.fixture.legacyEnabled = false;
    const afterRestart = h.make();
    assert.deepEqual(await afterRestart.action({ action: 'status' }), { ok: true, favorites: true, ignored: false });
    h.fixture.connected = false;
    assert.equal((await afterRestart.action({ action: 'enable' })).ok, false);
    h.fixture.connected = true;
    h.fixture.failWrite = true;
    assert.equal((await afterRestart.action({ action: 'enable' })).ok, false);
    h.fixture.failWrite = false;
    assert.deepEqual(await afterRestart.action({ action: 'status' }), { ok: true, favorites: true, ignored: false });
    assert.deepEqual(await afterRestart.action({ action: 'enable' }), { ok: true, favorites: true, ignored: true });
    assert.deepEqual(h.writes.at(-1), [FAVORITES_SYNC_KEY, I.SYNC_KEY]);
    h.fixture.connected = false;
    assert.deepEqual(await afterRestart.action({ action: 'disable' }), { ok: true, favorites: false, ignored: false });
    assert.deepEqual(h.writes.at(-1), [FAVORITES_SYNC_KEY, I.SYNC_KEY]);
    assert.equal(h.readPaths.length, 0);
});

for (const unavailable of ['favorites', 'ignored', 'both'] as const) {
    test(`unreadable ${unavailable} sync state is preserved while opting out of all functioning lists`, async () => {
        const h = harness();
        await h.lists.action({ action: 'enable' });
        const newer = { schemaVersion: 99, journal: 'preserve exactly' };
        if (unavailable !== 'ignored') h.values[FAVORITES_SYNC_KEY] = newer;
        if (unavailable !== 'favorites') h.values[I.SYNC_KEY] = newer;
        const active = { ok: true, unavailable, favorites: unavailable === 'ignored', ignored: unavailable === 'favorites' };
        assert.deepEqual(await h.lists.action({ action: 'status' }), active);
        const count = h.writes.length;
        assert.equal((await h.lists.action({ action: 'enable' })).ok, false);
        assert.equal(h.writes.length, count);
        const off = { ok: true, unavailable, favorites: false, ignored: false };
        assert.deepEqual(await h.lists.action({ action: 'disable' }), off);
        const restarted = h.make();
        assert.deepEqual(await restarted.action({ action: 'status' }), off);
        await h.setLocal([21], [32]);
        await restarted.start({ startup: true });
        await restarted.onAlarm('bpb-favorites-sync');
        await restarted.onAlarm('bpb-ignored-sync');
        assert.deepEqual(h.readPaths, [], 'restarting or receiving an old alarm must not contact GitHub');
        if (unavailable !== 'ignored') assert.deepEqual(h.values[FAVORITES_SYNC_KEY], newer);
        if (unavailable !== 'favorites') assert.deepEqual(h.values[I.SYNC_KEY], newer);
    });
}

test('a slow shared enable cannot supersede a newer opt-out', async () => {
    const h = harness();
    const entered = deferred<void>(), released = deferred<void>();
    h.fixture.accessHook = async () => { entered.resolve(); await released.promise; };
    const enable = h.lists.action({ action: 'enable' });
    await entered.promise;
    const disable = h.lists.action({ action: 'disable' });
    released.resolve();
    assert.equal((await enable).ok, false);
    assert.deepEqual(await disable, { ok: true, favorites: false, ignored: false });
    assert.equal(h.writes.length, 1);
});

for (const incoming of ['favorites', 'ignored'] as const) {
    test(`checking ${incoming} applies a cross-list move in one pass`, async () => {
        const h = harness();
        const favorites = incoming === 'favorites' ? [] : [1];
        const ignoredIds = incoming === 'ignored' ? [] : [1];
        await h.setLocal(favorites, ignoredIds);
        h.setRemote(favorites, ignoredIds);
        await h.lists.action({ action: 'enable' });
        await h.lists.start();
        h.setRemote(ignoredIds, favorites);
        assert.equal((await h.lists.action({ list: incoming, action: 'sync' })).ok, true);
        await h.expectLists(ignoredIds, favorites);
    });
}

test('simultaneous remote moves in opposite directions settle both files and local lists', async () => {
    const h = harness();
    await h.setLocal([1], [2]);
    h.setRemote([1], [2]);
    await h.lists.action({ action: 'enable' });
    await h.lists.start();
    h.setRemote([2], [1]);
    assert.equal((await h.lists.action({ list: 'favorites', action: 'sync' })).ok, true);
    await h.expectLists([2], [1]);
});

test('incompatible membership stops with a named conflict and a local removal settles both files', async () => {
    const h = harness();
    await h.setLocal([], []);
    h.setRemote([], []);
    await h.lists.action({ action: 'enable' });
    await h.lists.start();
    await h.favoritesStore.mutate({ kind: 'add', entry: favorite(1) });
    h.setRemote([], [1]);
    const failure = fieldsOf(await h.lists.action({ list: 'ignored', action: 'sync' }));
    assert.equal(failure.error?.code, 'list-conflict');
    assert.match(failure.error?.message ?? '', /Climber 1.*Remove from favorites/);
    assert.deepEqual((await h.ignoredStore.read()).entries, []);
    assert.deepEqual((await h.favoritesStore.read()).entries, [favorite(1)]);
    await h.favoritesStore.mutate({ kind: 'remove', cid: 1 });
    // A local change on the opposite list must release the automatic review
    // gate. Wait for the actual storage transition before firing the alarm.
    const changed = deferred<void>();
    const originalSet = h.storage.set;
    h.storage.set = async patch => {
        await originalSet(patch);
        if (readIgnoredSyncState(patch[I.SYNC_KEY])?.phase === 'pending') changed.resolve();
    };
    h.lists.onChanged({ [F.FAVORITES_KEY]: { newValue: h.values[F.FAVORITES_KEY] } }, false);
    await changed.promise;
    assert.equal((await required(h.lists.onAlarm('bpb-ignored-sync-changes'))).ok, true);
    await required(h.lists.onAlarm(favoritesListAdapter.alarms.changes));
    await h.expectLists([], [1]);
});

test('checking a blocked move leaves an opted-out peer local and reports the incompatible membership', async () => {
    const h = harness(true);
    await h.setLocal([], [1]);
    h.setRemote([], [1]);
    await h.lists.start();
    h.setRemote([1], []);
    h.readPaths.length = 0;
    const failure = fieldsOf(await required(h.lists.onAlarm(favoritesListAdapter.alarms.periodic)));
    assert.equal(failure.error?.code, 'list-conflict');
    assert.equal(h.readPaths.includes(I.BACKUP_PATH), false);
    assert.deepEqual((await h.ignoredStore.read()).entries, [ignored(1)]);
    assert.deepEqual((await h.favoritesStore.read()).entries, []);
    const blocked = fieldsOf(await h.lists.action({ list: 'favorites', action: 'status' }));
    assert.match(blocked.state?.error ?? '', /Unignore/);
    await h.ignoredStore.mutate({ kind: 'remove', cid: 1 });
    h.lists.onChanged({ [I.IGNORED_KEY]: { newValue: h.values[I.IGNORED_KEY] } }, false);
    assert.equal((await h.lists.action({ list: 'favorites', action: 'sync' })).ok, true);
    await h.expectLists([1], []);
});

test('refreshing a Buddy List wakes an ignored sync previously blocked by that buddy', async () => {
    const h = harness();
    await h.setLocal([], []);
    h.setRemote([], []);
    await h.lists.action({ action: 'enable' });
    await h.lists.start();
    h.values[F.BUDDY_CACHE_KEY] = { ownerCid: 5, entries: [ignored(1)], fetchedAt: 1000 };
    h.setRemote([], [1]);
    assert.equal(fieldsOf(await h.lists.action({ action: 'sync', list: 'ignored' })).error?.code, 'list-conflict');
    const refreshed = { ownerCid: 5, entries: [], fetchedAt: 2000 };
    h.values[F.BUDDY_CACHE_KEY] = refreshed;
    const changed = deferred<void>();
    const originalSet = h.storage.set;
    h.storage.set = async patch => {
        await originalSet(patch);
        if (readIgnoredSyncState(patch[I.SYNC_KEY])?.phase === 'pending') changed.resolve();
    };
    h.lists.onChanged({ [F.BUDDY_CACHE_KEY]: { newValue: refreshed } }, false);
    await changed.promise;
    assert.equal((await required(h.lists.onAlarm('bpb-ignored-sync-changes'))).ok, true);
    await h.expectLists([], [1]);
});

test('an ignored-climber add respects the pending favorites upload even before local reconciliation', async () => {
    const h = harness();
    h.values[FAVORITES_SYNC_KEY] = { ...readIgnoredSyncState(undefined), pending: { result: [favorite(4)] } };
    const adding = fieldsOf(await h.ignoredStore.mutate({ kind: 'add', entry: ignored(4) }));
    assert.equal(adding.error?.code, 'list-conflict');
    assert.match(adding.error?.message ?? '', /pending favorites/);
    assert.deepEqual((await h.ignoredStore.read()).entries, []);
});
