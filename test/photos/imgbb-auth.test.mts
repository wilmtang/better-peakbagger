// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import { imgbbAuth as Auth } from '../../src/photos/imgbb-auth.ts';

const fakeArea = () => {
    const values: Record<string, unknown> = {};
    return {
        values,
        async get(key: string) { return { [key]: values[key] }; },
        async set(patch: Record<string, unknown>) { Object.assign(values, structuredClone(patch)); },
        async remove(key: string) { delete values[key]; },
    };
};

test('stores a valid ImgBB key only in its device-local record', async () => {
    const area = fakeArea();
    const store = Auth.createKeyStore(area);
    assert.equal(await store.getKey(), null);
    assert.deepEqual(await store.setKey(' api-key ', '2026-07-27T18:00:00.000Z'), {
        configured: true,
        savedAt: '2026-07-27T18:00:00.000Z',
    });
    assert.deepEqual(area.values, {
        [Auth.STORAGE_KEY]: {
            key: 'api-key',
            savedAt: '2026-07-27T18:00:00.000Z',
        },
        [Auth.FLAG_KEY]: true,
    });
    assert.equal(await store.getKey(), 'api-key');
    await store.clear();
    assert.equal(await store.getKey(), null);
    assert.deepEqual(area.values, { [Auth.FLAG_KEY]: false }, 'removal records that no key is saved');
});

// Settings reads the flag when the worker cannot answer, so it must say "no
// key" only when there is none, including for keys saved before it existed.
test('the non-secret flag follows every write and is backfilled for older keys', async () => {
    const area = fakeArea();
    const store = Auth.createKeyStore(area);
    assert.equal(await store.syncFlag(), false);
    assert.equal(area.values[Auth.FLAG_KEY], false, 'a fresh install records that no key is saved');

    area.values[Auth.STORAGE_KEY] = { key: 'legacy-key', savedAt: null };
    assert.equal(await store.syncFlag(), true);
    assert.equal(area.values[Auth.FLAG_KEY], true, 'a key saved before the flag gets one');

    const previous = await store.read();
    await store.replaceIfCurrent(previous, null);
    assert.equal(area.values[Auth.FLAG_KEY], false, 'an import that clears the key clears the flag');
    await store.replaceIfCurrent(null, { key: 'imported-key', savedAt: 'import-time' });
    assert.equal(area.values[Auth.FLAG_KEY], true);
});

test('an interrupted removal can leave the flag saying a key is saved, never the reverse', async () => {
    const area = fakeArea();
    const store = Auth.createKeyStore(area);
    await store.setKey('api-key', 'time');
    const set = area.set;
    area.set = async () => { throw new Error('interrupted'); };
    await assert.rejects(store.clear(), /interrupted/);
    area.set = set;
    assert.equal(area.values[Auth.STORAGE_KEY], undefined);
    assert.equal(area.values[Auth.FLAG_KEY], true);
    assert.equal(await store.syncFlag(), false, 'the next worker start corrects it');
    assert.equal(area.values[Auth.FLAG_KEY], false);
});

test('rejects malformed keys and ignores malformed stored values', async () => {
    const area = fakeArea();
    const store = Auth.createKeyStore(area);
    await assert.rejects(store.setKey('has whitespace'), /invalid/);
    area.values[Auth.STORAGE_KEY] = { key: 'has whitespace' };
    assert.equal(await store.read(), null);
});

test('conditional key restore yields to a newer queued replacement', async () => {
    const area = fakeArea();
    const store = Auth.createKeyStore(area);
    const previous = await store.replace({ key: 'old-key', savedAt: 'old-time' });
    const imported = await store.replace({ key: 'imported-key', savedAt: 'import-time' });

    const newer = store.setKey('newer-key', 'newer-time');
    const rollback = store.replaceIfCurrent(imported, previous);
    await newer;

    assert.deepEqual(await rollback, {
        replaced: false,
        current: { key: 'newer-key', savedAt: 'newer-time' },
    });
    assert.equal(await store.getKey(), 'newer-key');
});
