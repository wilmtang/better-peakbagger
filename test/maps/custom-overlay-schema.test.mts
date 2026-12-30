// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readCustomSource, customUrl, readCustomRegistry, readCustomSelection, CUSTOM_REGISTRY_KEY, type CustomRegistry } from '../../src/maps/custom-overlay-schema.ts';
import { createCustomOverlayStore, type CustomOverlayStorage, type CustomOverlayStoreOptions } from '../../src/background/custom-overlay-store.ts';
import { customLayerBackup } from '../../src/maps/custom-overlay-transfer.ts';
import { DEFAULT_OVERLAY_ORDER } from '../../src/maps/map-overlay-order.ts';
import { required } from '../helpers/required.mts';

const editor: chrome.runtime.MessageSender & { editor: true } = { editor: true };
const canEdit: CustomOverlayStoreOptions['canEdit'] = sender => 'editor' in sender && sender.editor === true;

function localStorageFixture() {
    const values: Record<string, unknown> = {};
    const storage: CustomOverlayStorage = {
        get: async () => structuredClone(values),
        set: async patch => { Object.assign(values, structuredClone(patch)); },
    };
    return { values, storage };
}
export const source = () => ({ id: 'custom:0537a032-271c-4d11-9b8c-0edc566b47c1', revision: 1, name: 'Trails', kind: 'raster',
    source: { tiles: ['https://tiles.example.com/{z}/{x}/{y}.png?key=a%2Fb'], minNativeZoom: 0, maxNativeZoom: 18, scheme: 'xyz', tileSize: 256 },
    approvedOrigins: ['https://tiles.example.com'], attribution: { text: 'Data' }, appearance: { opacity: 60, rules: [] } });
test('custom source validation preserves templates/query encoding and rejects privilege/format changes', () => {
    const valid = source(), parsed = readCustomSource(valid);
    assert.ok(parsed?.kind === 'raster');
    assert.equal(parsed.source.tiles[0], valid.source.tiles[0]);
    for (const url of ['http://tiles.example.com/{z}/{x}/{y}', 'https://localhost/{z}/{x}/{y}', 'https://127.0.0.1/{z}/{x}/{y}', 'https://a:b@tiles.example.com/{z}/{x}/{y}', 'https://tiles.example.com/{quadkey}']) assert.equal(customUrl(url, true), null);
    assert.equal(readCustomSource({ ...valid, approvedOrigins: [] }), null);
    assert.equal(readCustomSource({ ...valid, kind: 'style' }), null);
    assert.equal(readCustomSource({ ...valid, source: { ...valid.source, minNativeZoom: 19 } }), null);
    assert.equal(readCustomRegistry({ schemaVersion: 1, revision: 1, sources: [valid, valid] }), null);
    assert.deepEqual(readCustomSelection([{ id: valid.id, sourceRevision: 1, enabled: true }]), [{ id: valid.id, sourceRevision: 1, enabled: true }]);
});
test('registry serializes stale editors, rejects page writes and preserves corrupt/unavailable storage', async () => {
    const { values, storage } = localStorageFixture();
    const store = createCustomOverlayStore({ storage, canRead: () => true, canEdit });
    const valid = source(), save = { type: 'CUSTOM_OVERLAYS_SAVE', id: valid.id, source: valid, expectedRevision: 0 };
    assert.equal((await store.handle(save, {})).ok, false);
    const replies = await Promise.all([store.handle(save, editor), store.handle(save, editor)]);
    assert.deepEqual(replies.map(reply => reply.ok), [true, false]);
    assert.equal((await store.handle({ type: 'CUSTOM_OVERLAYS_OPACITY', id: valid.id, opacity: 20 }, {})).ok, true);
    // This assertion reads the saved record before parsing can normalize it.
    assert.equal((values[CUSTOM_REGISTRY_KEY] as CustomRegistry).sources[0].revision, 1);
    values[CUSTOM_REGISTRY_KEY] = { corrupt: true };
    assert.equal((await store.handle(save, editor)).ok, false);
    assert.deepEqual(values[CUSTOM_REGISTRY_KEY], { corrupt: true });
});
test('restores reject intervening source/opacity changes and invalidate old revisions and previews', async () => {
    const { storage } = localStorageFixture();
    const store = createCustomOverlayStore({ storage, canRead: () => true, canEdit: () => true }), valid = source();
    const sender: chrome.runtime.MessageSender = { tab: {
        id: 4, index: 0, groupId: -1, windowId: 1, lastAccessed: 0, active: true, highlighted: true, selected: true,
        pinned: false, frozen: false, incognito: false, discarded: false, autoDiscardable: true,
    } };
    await store.handle({ type: 'CUSTOM_OVERLAYS_SAVE', id: valid.id, source: valid, expectedRevision: 0 }, sender);
    const snapshot = await store.snapshot(), backup = customLayerBackup(snapshot);
    await store.handle({ type: 'CUSTOM_OVERLAYS_OPACITY', id: valid.id, opacity: 20 }, sender);
    assert.equal((await store.replaceIfCurrent(snapshot, backup)).replaced, false, 'opacity participates in the compare-and-swap');
    await store.handle({ type: 'CUSTOM_OVERLAYS_PREVIEW', mapId: 'map-one', source: { ...valid, name: 'Temporary' } }, sender);
    const current = await store.snapshot(), result = await store.replaceIfCurrent(current, backup);
    assert.equal(result.replaced, true); assert.equal(result.current.registry.generation, 1);
    assert.equal(result.current.registry.sources[0].revision, 2);
    const reply = await store.handle({ type: 'CUSTOM_OVERLAYS_GET', mapId: 'map-one' }, sender);
    assert.ok(reply.ok);
    assert.equal(required(reply.registry).sources[0].name, valid.name, 'restore drops temporary drafts');
    assert.equal((await store.handle({ type: 'CUSTOM_OVERLAYS_SAVE', id: valid.id, source: valid, expectedRevision: 1 }, sender)).ok, false);
});
test('saved order is an authorized, revision-checked permutation without changing definitions or opacity', async () => {
    const { storage } = localStorageFixture();
    const store = createCustomOverlayStore({ storage, canRead: () => true, canEdit });
    const first = source(), second = { ...source(), id: 'custom:1537a032-271c-4d11-9b8c-0edc566b47c1', name: 'Second' };
    for (const item of [first, second]) await store.handle({ type: 'CUSTOM_OVERLAYS_SAVE', id: item.id, source: item, expectedRevision: 0 }, editor);
    const snapshot = await store.snapshot(), message = { type: 'CUSTOM_OVERLAYS_REORDER', ids: [second.id, first.id], expectedRevision: snapshot.registry.revision };
    assert.equal((await store.handle(message, {})).ok, false);
    assert.equal((await store.handle({ ...message, ids: [first.id, first.id] }, editor)).ok, false);
    const result = await store.handle(message, editor); assert.ok(result.ok);
    const registry = required(result.registry), preferences = required(result.preferences);
    assert.deepEqual(registry.sources.map(item => item.id), message.ids); assert.deepEqual(registry.sources.map(item => item.revision), [1, 1]);
    assert.deepEqual(preferences, snapshot.preferences); assert.equal(registry.generation, undefined);
    assert.equal((await store.handle(message, editor)).ok, false, 'stale reorder cannot overwrite a concurrent edit');
    assert.notDeepEqual(customLayerBackup(snapshot).sources, customLayerBackup({ registry, preferences }).sources, 'backup preserves the saved order');
});
test('a map arranges custom and built-in layers together, and a backup carries that order', async () => {
    const { values, storage } = localStorageFixture(), reader = {}, stranger = { url: 'https://example.com/' };
    const store = createCustomOverlayStore({ storage, canRead: sender => sender !== stranger, canEdit });
    const first = source(), second = { ...source(), id: 'custom:1537a032-271c-4d11-9b8c-0edc566b47c1', name: 'Second' };
    for (const item of [first, second]) await store.handle({ type: 'CUSTOM_OVERLAYS_SAVE', id: item.id, source: item, expectedRevision: 0 }, editor);
    const before = await store.snapshot(), order = ['cell', 'slope', second.id, 'snow', first.id, 'strava', 'sentinel', 'land', 'avalanche'];
    const arrange = (value: unknown, sender: chrome.runtime.MessageSender = reader) => store.handle({ type: 'CUSTOM_OVERLAYS_ARRANGE', order: value }, sender);
    assert.equal((await arrange(order, stranger)).ok, false);
    for (const bad of [null, ['slope', 'slope'], ['wildfire'], [{}]]) assert.equal((await arrange(bad)).ok, false);
    assert.deepEqual(await store.snapshot(), before, 'a refused arrangement writes nothing');
    assert.equal((await arrange(order)).ok, true);
    const saved = await store.snapshot();
    assert.deepEqual(saved.registry.order, order); assert.deepEqual(saved.registry.sources.map(item => item.id), [second.id, first.id], 'Settings lists custom layers in the same order');
    assert.deepEqual(saved.registry.sources.map(item => item.revision), [1, 1]); assert.equal(saved.registry.revision, before.registry.revision + 1);
    await arrange(order); assert.deepEqual(await store.snapshot(), saved, 'saving the same order again wakes no map or backup');
    // A map that has not heard of every layer cannot drop one.
    assert.equal((await arrange(['snow', first.id, 'slope', 'land', 'avalanche', 'sentinel'])).ok, true);
    assert.deepEqual((await store.snapshot()).registry.sources.map(item => item.id), [first.id, second.id]);
    await arrange(order); const backup = customLayerBackup(await store.snapshot()); assert.deepEqual(backup.order, order);
    await arrange([first.id, second.id, ...DEFAULT_OVERLAY_ORDER]);
    assert.equal('order' in (values[CUSTOM_REGISTRY_KEY] as object), false, 'the default order is not stored');
    assert.equal('order' in customLayerBackup(await store.snapshot()), false);
    assert.equal((await store.replaceIfCurrent(await store.snapshot(), backup)).replaced, true); assert.deepEqual((await store.snapshot()).registry.order, order);
    values[CUSTOM_REGISTRY_KEY] = { ...(values[CUSTOM_REGISTRY_KEY] as object), order: ['nonsense'] };
    assert.equal((await store.snapshot()).registry.order, undefined, 'a damaged order falls back to the default and keeps the layers'); assert.equal((await store.snapshot()).registry.sources.length, 2);
});
