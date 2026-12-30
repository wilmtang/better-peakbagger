// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { favoriteClimbers as F, type FavoriteClimberEntry } from '../../src/favorites/favorite-climbers.ts';
import { mergeFavoritesLists } from '../../src/favorites/favorite-list-merge.ts';
import { createFavoritesStore } from '../../src/background/favorites-store.ts';
import {
    createClimberListSync, type IgnoredSyncClient, type IgnoredSyncStorage,
} from '../../src/background/climber-list-sync.ts';
import { favoritesListAdapter as adapter } from '../../src/background/favorites-sync-adapter.ts';
import { fieldsOf } from '../helpers/result-fields.mts';
import { required } from '../helpers/required.mts';

const entry = (cid: number, overrides: Partial<FavoriteClimberEntry> = {}): FavoriteClimberEntry =>
    ({ cid, name: `Climber ${cid}`, addedAt: 10, source: 'manual', ...overrides });

const githubFile = (entries: FavoriteClimberEntry[] | null) => ({
    text: entries ? adapter.serializeBackup(entries) : null, reads: 0, commits: 0,
});
const device = (entries: FavoriteClimberEntry[], remote: ReturnType<typeof githubFile>,
    baseline?: (scope: string, remote: readonly FavoriteClimberEntry[]) => Promise<boolean>) => {
    const values: Record<string, unknown> = { [F.FAVORITES_KEY]: { schemaVersion: 1, entries } };
    const storage: IgnoredSyncStorage = {
        get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, structuredClone(values[k])])),
        set: async changes => { Object.assign(values, structuredClone(changes)); },
    };
    const client: IgnoredSyncClient = {
        async readRootFile(path, options) {
            assert.equal(path, adapter.path); assert.equal(options?.maxBytes, adapter.maxBytes);
            remote.reads++;
            return remote.text;
        },
        async updateRootFile(path, update, _message, options) {
            assert.equal(path, adapter.path); assert.equal(options?.maxBytes, adapter.maxBytes);
            const next = await update(remote.text, { branch: 'main' });
            await options?.beforeCommit?.();
            if (next !== remote.text) { remote.text = next; remote.commits++; }
            return { branch: 'main' };
        },
    };
    const store = createFavoritesStore({ storage });
    const options = { adapter, storage, store, adoptBaseline: baseline, writeQueue: { run: async <T,>(f: () => T | Promise<T>) => f() },
        getAccess: async () => ({ client, authorizationEpoch: 1, repo: { owner: 'me', name: 'backup', branch: 'main' } }) };
    return { values, storage, store, options, engine: createClimberListSync(options) };
};
test('reading status with unreadable favorites cannot trigger a storage refresh loop', async () => {
    const d = device([], githubFile(null));
    d.values[F.FAVORITES_KEY] = { schemaVersion: 99 };
    let writes = 0;
    d.storage.set = async () => { writes++; };
    assert.equal((await d.engine.status()).ok, false);
    assert.equal((await d.engine.status()).ok, false);
    assert.equal(writes, 0);
});
test('independent devices converge favorites and Buddy imports without restoring or prompting for metadata', async () => {
    const remote = githubFile([entry(1)]);
    const a = device([entry(1)], remote), b = device([entry(1)], remote);
    for (const d of [a,b]) {
        await d.engine.action({ action: 'enable' });
        assert.equal((await d.engine.start()).ok, true);
    }
    const early = entry(2, { source: 'buddy', addedAt: 3 }), late = entry(2, { source: 'buddy', addedAt: 4 });
    await a.store.mutate({ kind: 'remove', cid: 1 });
    await a.store.mutate({ kind: 'add', entry: late });
    await b.store.mutate({ kind: 'add', entry: early });
    await b.store.mutate({ kind: 'add', entry: entry(3) });
    for (const d of [a,b,a]) assert.equal((await d.engine.action({ action: 'sync' })).ok, true);
    const signature = adapter.signature([early, entry(3)]);
    assert.equal(adapter.signature(required(adapter.parseBackup(remote.text))), signature);
    for (const d of [a,b]) {
        assert.equal(adapter.signature((await d.store.read()).entries), signature);
        assert.equal(Object.hasOwn(required(F.readList(d.values[F.FAVORITES_KEY])), 'revision'), false);
        assert.deepEqual(Object.keys(d.values[F.FAVORITES_KEY]!), ['schemaVersion', 'entries']);
    }
});

test('favorite metadata tie breaks consistently, including non-BMP names', () => {
    for (const [preferred, other] of [
        [entry(1, { addedAt: 1, source: 'buddy' }), entry(1)],
        [entry(1), entry(1, { source: 'buddy' })],
        [entry(1, { name: '\uE000' }), entry(1, { name: '🧗' })],
    ]) {
        for (const [a,b] of [[preferred, other], [other, preferred]]) {
            assert.deepEqual(mergeFavoritesLists([], [a], [b]).entries, [preferred]);
        }
    }
});
test('favorite removal versus remote metadata edit pauses for the specific decision', async () => {
    const remote = githubFile([entry(1)]);
    const d = device([entry(1)], remote);
    await d.engine.action({ action: 'enable' }); await d.engine.start();
    await d.store.mutate({ kind: 'remove', cid: 1 });
    const renamed = entry(1, { name: 'Renamed' });
    remote.text = adapter.serializeBackup([renamed]);
    const blocked = fieldsOf(await d.engine.action({ action: 'sync' }));
    assert.equal(blocked.ok, false);
    const preview = required(blocked.preview);
    assert.deepEqual(preview.conflicts, [{ cid: 1, base: entry(1), device: null, github: renamed }]);
    assert.deepEqual(adapter.parseBackup(remote.text), [renamed]);
    assert.equal((await d.engine.action({ action: 'confirm', reviewId: preview.id, mode: 'merge', choices: { 1: 'device' } })).ok, true);
    assert.deepEqual(adapter.parseBackup(remote.text), []);
});
test('first favorite sync respects removals only with a verified legacy baseline', async () => {
    for (const adopted of [true, false]) {
        const remote = githubFile([entry(2), entry(1)]);
        let checks = 0;
        const d = device([entry(1)], remote, async (scope, entries) => {
            checks++;
            assert.equal(scope, '[1,"me","backup","main"]');
            assert.deepEqual(entries, [entry(2),entry(1)]);
            return adopted;
        });
        await d.engine.action({ action: 'enable' });
        assert.equal((await d.engine.start()).ok, true);
        assert.equal(checks, 1);
        assert.equal(adapter.signature(required(adapter.parseBackup(remote.text))),
            adapter.signature(adopted ? [entry(1)] : [entry(1),entry(2)]));
    }
});
test('interrupted favorite upload recovers without repeating the commit; restore Undo uses the store signature', async () => {
    const remote = githubFile(null);
    const d = device([entry(3),entry(1)], remote);
    await d.engine.action({ action: 'enable' });
    const set = d.storage.set;
    d.storage.set = async changes => {
        if (changes[F.FAVORITES_KEY]) throw Error('interrupted after remote write');
        await set(changes);
    };
    assert.equal((await d.engine.start()).ok, false);
    assert.equal(remote.commits, 1);
    d.storage.set = set;
    const recovered = fieldsOf(await createClimberListSync(d.options).start());
    assert.equal(recovered.result?.recovered, true);
    assert.equal(remote.commits, 1);
    remote.text = adapter.serializeBackup([entry(7),entry(2)]);
    const { preview } = fieldsOf(await d.engine.action({ action: 'restore' }));
    const restored = fieldsOf(await d.engine.action({ action: 'confirm', reviewId: required(preview).id }));
    const { entries, expectedSignature } = required(restored.undo);
    const undone = await d.store.mutate({ kind: 'replace', favorites: { schemaVersion: 1, entries }, expectedSignature });
    assert.ok(undone.ok);
    assert.deepEqual(undone.favorites.entries, [entry(3), entry(1)]);
});
test('an empty ignored backup cannot clear favorites during sync or restore', async () => {
    const remote = githubFile([entry(1)]);
    const d = device([entry(1)], remote);
    await d.engine.action({ action: 'enable' }); await d.engine.start();
    remote.text = JSON.stringify({ kind: 'better-peakbagger-ignored-climbers', schemaVersion: 1, exportedAt: new Date().toISOString(), entries: [] });
    for (const action of ['sync', 'restore']) {
        assert.equal(fieldsOf(await d.engine.action({ action })).error?.code, 'invalid');
        assert.deepEqual((await d.store.read()).entries, [entry(1)]);
    }
});
test('only a kept, scoped favorites restore establishes a common baseline before sync is enabled', async () => {
    for (const outcome of ['kept','undo','edit','reconnect']) {
        const remote = githubFile([entry(5)]);
        const d = device([entry(1)], remote);
        const prepared = fieldsOf(await d.engine.action({ action: 'restore' }));
        const response = fieldsOf(await d.engine.action({ action: 'confirm', reviewId: required(prepared.preview).id }));
        const accept = { action: 'accept-restore', reviewId: required(response.restoreId) };
        assert.equal(required(fieldsOf(await d.engine.status()).state).base, null);
        if (outcome === 'undo') {
            const undo = required(response.undo);
            await d.store.mutate({ kind: 'replace', expectedSignature: undo.expectedSignature, favorites: { schemaVersion: 1, entries: undo.entries } });
        }
        if (outcome === 'edit') await d.store.mutate({ kind: 'add', entry: entry(4) });
        if (outcome === 'reconnect') await d.engine.connectionChanged();
        assert.equal((await d.engine.action(accept)).ok, outcome === 'kept');
        assert.deepEqual(required(fieldsOf(await d.engine.status()).state).base, outcome === 'kept' ? [entry(5)] : null);
        if (outcome === 'undo') {
            await d.engine.action({ action: 'enable' }); await d.engine.start();
            assert.equal(adapter.signature(required(adapter.parseBackup(remote.text))), adapter.signature([entry(1),entry(5)]));
        }
    }
});
test('a blocked cross-list move never applies a remote removal over a local metadata edit', async () => {
    const remote = githubFile([entry(1),entry(3)]);
    const d = device([entry(1),entry(3)], remote);
    await d.engine.action({ action: 'enable' }); await d.engine.start();
    const before = required(F.readList(d.values[F.FAVORITES_KEY]));
    const local = [entry(1, { name: 'Edited locally' }),entry(3)];
    const mutation = await d.store.mutate({ kind: 'replace', expectedSignature: F.backupSignature(before),
        favorites: { schemaVersion: 1, entries: local } });
    assert.ok(mutation.ok);
    // The addition of #2 is blocked and both #1 and #3 were removed remotely.
    // Resolve the disputed removal first, before applying even the agreed one.
    d.values.bpbIgnoredClimbers = { schemaVersion: 1, revision: 1, entries: [{ cid: 2, name: 'Two', addedAt: 0 }] };
    remote.text = adapter.serializeBackup([entry(2)]);
    const response = fieldsOf(await d.engine.action({ action: 'sync' }, { softListConflict: true }));
    assert.equal(response.error?.code, 'review');
    assert.deepEqual(required(response.preview).conflicts.map(x => x.cid), [1]);
    assert.deepEqual((await d.store.read()).entries, local);
    assert.deepEqual(required(fieldsOf(await d.engine.status()).state).base, before.entries);
    assert.deepEqual(adapter.parseBackup(remote.text), [entry(2)]);
});
test('a periodic check notices a membership conflict resolved on another device and receives its next favorite', async () => {
    const remote = githubFile([]);
    const a = device([], remote), b = device([], remote);
    for (const d of [a,b]) {
        await d.engine.action({ action: 'enable' });
        await d.engine.start();
    }
    a.values.bpbIgnoredClimbers = { schemaVersion: 1, revision: 1, entries: [{ cid: 2, name: 'Two', addedAt: 0 }] };
    await b.store.mutate({ kind: 'add', entry: entry(2) });
    assert.equal((await b.engine.action({ action: 'sync' })).ok, true);
    assert.equal(fieldsOf(await a.engine.automatic()).error?.code, 'list-conflict');
    assert.equal(required(fieldsOf(await a.engine.status()).state).phase, 'review');
    await b.store.mutate({ kind: 'remove', cid: 2 });
    await b.store.mutate({ kind: 'add', entry: entry(3) });
    assert.equal((await b.engine.action({ action: 'sync' })).ok, true);
    const checked = await required(a.engine.onAlarm(adapter.alarms.periodic));
    assert.equal(required(fieldsOf(checked).state).phase, 'synced');
    assert.deepEqual((await a.store.read()).entries, [entry(3)]);
});

test('keeping a former buddy on one device survives an unchanged copy on the other', () => {
    const buddy = { cid: 2, name: 'Buddy Two', addedAt: 7, source: 'buddy' as const };
    const kept = { ...buddy, source: 'manual' as const };
    assert.deepEqual(mergeFavoritesLists([buddy], [kept], [buddy]).entries, [kept]);
    assert.deepEqual(mergeFavoritesLists([buddy], [buddy], [kept]).entries, [kept]);
});
