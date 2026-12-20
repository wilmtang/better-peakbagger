// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import { createSettingsStore, STORAGE_KEY, DEVICE_STORAGE_KEY, type SettingsStorageArea, type SettingsStorageListener } from '../../src/settings/settings.ts';
import { settingsSchema as Schema } from '../../src/settings/settings-schema.ts';
import { settingsTransfer as Transfer } from '../../src/settings/settings-transfer.ts';
import { MAPTOOLKIT_BASEMAP } from '../../src/maps/vector-basemap.ts';

type Values = Record<string, unknown>;
const makeArea = (initial: Values = {}) => {
    const data: Values = { ...initial };
    const area: SettingsStorageArea & { data: Values } = {
        data,
        get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, data[String(key)]])),
        remove: async keys => { for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key]; },
        set: async values => { Object.assign(data, values); },
    };
    return area;
};
// A stored record, read as the fields these cases assert.
const record = (area: { data: Values }, key: string) => area.data[key] as Values | undefined;

test('restoring Maptoolkit requires a local choice and cannot be enabled by sync, migration or import', async () => {
    const area = makeArea({ bpbSettings: { rememberMapLayer: true, mapLastLayer: 'L_OT', rememberedAscentMaptoolkit: true } });
    const localArea = makeArea({ bpbGithubAuth: { token: 'existing', repo: { name: 'backup' } } });
    const store = createSettingsStore({ area, localArea });
    assert.equal((await store.migrate()).rememberedAscentMaptoolkit, false);
    const native = structuredClone(area.data);
    const selected = await store.applyPatch({ rememberedAscentMaptoolkit: true });
    assert.equal(selected.rememberedAscentMaptoolkit, true);
    assert.deepEqual(area.data, native, 'selecting Maptoolkit leaves the portable native choice alone');
    assert.equal((await createSettingsStore({ area, localArea: makeArea() }).requireCurrent()).rememberedAscentMaptoolkit, false);
    const file = Transfer.buildPayload(selected);
    assert.equal(Object.hasOwn(file.settings, 'rememberedAscentMaptoolkit'), false);
    file.settings.rememberedAscentMaptoolkit = true;
    const parsed = Transfer.parse(Transfer.serialize(file));
    assert.ok(parsed.ok);
    assert.equal(Object.hasOwn(parsed.settings, 'rememberedAscentMaptoolkit'), false);
    assert.equal((await store.applyPatch({ mapLastLayer: 'L_OT' })).rememberedAscentMaptoolkit, false,
        'switching back to the same native ID supersedes the local choice');
    await store.applyPatch({ rememberedAscentMaptoolkit: true });
    await store.applyPatch({ rememberMapLayer: false, mapLastLayer: '' });
    await store.applyPatch({ rememberedAscentMaptoolkit: true });
    await store.applyPatch({ mapLastLayer: 'L_AI' });
    const enabled = await store.applyPatch({ rememberMapLayer: true });
    assert.equal(enabled.rememberedAscentMaptoolkit, false, 'a late vector paint after opt-out is ignored');
    assert.equal(enabled.mapLastLayer, '', 'a late native choice after opt-out is ignored');
    const late = await store.applyPatch({ rememberedAscentMaptoolkit: true }, { mapChoiceAt: 1 });
    assert.equal(late.rememberedAscentMaptoolkit, false, 'a pick before opt-in cannot authorize a later automatic load');
});

test('a legacy device choice survives an upgrade and remains local', async () => {
    const area = makeArea({ bpbSettings: { rememberMapLayer: true } });
    const localArea = makeArea({ bpbDeviceSettings: { schemaVersion: 1, settings: { rememberedAscentMaptoolkit: true } } });
    const store = createSettingsStore({ area, localArea });
    const legacy = await store.migrate();
    assert.equal(legacy.rememberedAscentMaptoolkit, true);
    assert.equal(Schema.peakMapLayer(legacy), MAPTOOLKIT_BASEMAP.code);
    assert.equal((await store.applyPatch({ theme: 'dark' })).rememberedAscentMaptoolkit, true);
    assert.equal((await store.applyPatch({ mapLastLayer: 'L_OT' })).rememberedAscentMaptoolkit, false);
});

test('an observed opt-out clears only the local basemaps even if sync cannot be read', async () => {
    const area = makeArea();
    area.get = async () => { throw new Error('sync unavailable'); };
    area.set = async () => assert.fail('must not republish settings');
    const localArea = makeArea({ bpbDeviceSettings: { schemaVersion: 1, settings: {
        rememberedAscentMaptoolkit: true, peakMapLayerFallback: 'L_OT', peakMapPanelWidth: 512,
    } } });
    await createSettingsStore({ area, localArea }).forgetSyncedMapChoice();
    const device = record(localArea, DEVICE_STORAGE_KEY)!.settings as Values;
    assert.equal(device.rememberedAscentMaptoolkit, false);
    assert.equal(device.peakMapLayerFallback, '');
    assert.equal(device.peakMapPanelWidth, 512);
});

test('shared basemaps survive regional choices without exporting the standalone fallback', async () => {
    const toolkit = MAPTOOLKIT_BASEMAP.code;
    const area = makeArea({ bpbSettings: { rememberMapLayer: true, mapLastLayer: 'L_CT', peakMapLayerFallback: toolkit } });
    const localArea = makeArea({ bpbGithubAuth: { token: 'existing', repo: { name: 'backup' } } });
    const store = createSettingsStore({ area, localArea });
    assert.equal(Schema.peakMapLayer(await store.migrate()), '', 'no local choice can come from a legacy sync record');
    const pick = async (id: string) => store.applyPatch(id === toolkit ? { rememberedAscentMaptoolkit: true } : { mapLastLayer: id });
    for (const shared of [toolkit, 'L_AI', 'L_OT', 'L_AG']) {
        assert.equal(Schema.peakMapLayer(await pick(shared)), shared);
        for (const native of ['L_RO', 'L_CT', 'L_AU']) {
            const saved = await pick(native);
            assert.equal(saved.mapLastLayer, native);
            assert.equal(saved.rememberedAscentMaptoolkit, false);
            const reopened = await createSettingsStore({ area, localArea }).requireCurrent();
            assert.equal(Schema.peakMapLayer(reopened), shared);
            assert.equal(Object.hasOwn(Transfer.buildPayload(saved).settings, 'peakMapLayerFallback'), false);
            assert.equal(Object.hasOwn(record(area, STORAGE_KEY)!, 'peakMapLayerFallback'), false);
        }
    }
    await pick(toolkit);
    await pick('L_RO');
    await store.applyPatch({ rememberMapLayer: false });
    const reset = await store.applyPatch({ rememberMapLayer: true });
    assert.equal(reset.mapLastLayer, '');
    assert.equal(Schema.peakMapLayer(reset), '');
});

test('migrated SNOTEL opt-outs persist independently through later weather changes', async () => {
    const area = makeArea({ [STORAGE_KEY]: { showWeather: false } });
    const store = createSettingsStore({ localArea: makeArea(), area, sendMessage: null });
    assert.equal((await store.requireCurrent()).showSnotel, false);
    assert.equal((await store.applyPatch({ showWeather: true })).showSnotel, false);
    await store.applyPatch({ showSnotel: true });
    assert.equal((await store.applyPatch({ showWeather: false })).showSnotel, true);
});

test('a settings mutation fails closed when the authoritative read fails', async () => {
    let writes = 0;
    const store = createSettingsStore({ localArea: makeArea(),
        area: {
            get: async () => { throw new Error('sync read failed'); },
            set: async () => { writes++; },
            remove: async () => {},
        },
        sendMessage: null,
    });

    await assert.rejects(store.applyPatch({ theme: 'dark' }), /sync read failed/);
    await assert.rejects(store.requireCurrent(), /sync read failed/,
        'privacy and preservation callers need the authoritative read failure');
    assert.equal(writes, 0, 'fallback defaults must never become the base of a mutation');
    assert.equal((await store.get()).theme, 'system', 'ordinary reads remain fail-soft');
});

test('favorites sync migration reads portable settings only for a connected pre-device installation', async () => {
    const area = makeArea({ [STORAGE_KEY]: { autoFavoritesBackup: true } });
    const localArea = makeArea();
    let reads = 0;
    const get = area.get;
    area.get = async keys => { reads++; return get(keys); };
    const store = createSettingsStore({ area, localArea, sendMessage: null });
    assert.equal(await store.legacyFavoritesBackupEnabled(), false);
    await localArea.set({ [DEVICE_STORAGE_KEY]: { schemaVersion: 1, settings: { autoFavoritesBackup: true } } });
    assert.equal(await store.legacyFavoritesBackupEnabled(), true);
    await localArea.set({ [DEVICE_STORAGE_KEY]: { schemaVersion: 1, settings: { autoFavoritesBackup: false } } });
    assert.equal(await store.legacyFavoritesBackupEnabled(), false);
    await localArea.set({ [DEVICE_STORAGE_KEY]: null });
    await assert.rejects(store.legacyFavoritesBackupEnabled(), /unavailable/);
    assert.equal(reads, 0);
    await localArea.remove(DEVICE_STORAGE_KEY);
    await localArea.set({ bpbGithubAuth: { token: 'existing', repo: { owner: 'me', name: 'backup' } } });
    assert.equal(await store.legacyFavoritesBackupEnabled(), true);
    assert.equal(reads, 1);
    area.get = async () => { throw new Error('unreadable legacy settings'); };
    await assert.rejects(store.legacyFavoritesBackupEnabled(), /unreadable legacy settings/);
});

test('a settings mutation propagates storage write failure and its queue recovers', async () => {
    const area = makeArea({ [STORAGE_KEY]: { theme: 'light', units: 'imperial' } });
    const nativeSet = area.set;
    let fail = true;
    area.set = async (values: Values) => {
        if (fail) {
            fail = false;
            throw new Error('sync write failed');
        }
        await nativeSet(values);
    };
    const store = createSettingsStore({ localArea: makeArea(), area, sendMessage: null });

    await assert.rejects(store.applyPatch({ theme: 'dark' }), /sync write failed/);
    const next = await store.applyPatch({ units: 'metric' });
    assert.equal(next.theme, 'light');
    assert.equal(next.units, 'metric');
});

test('a client mutation fails when the worker-owned settings route is absent', async () => {
    const area = makeArea({ [STORAGE_KEY]: { theme: 'light' } });
    let writes = 0;
    area.set = async () => { writes++; };
    const store = createSettingsStore({ localArea: makeArea(), area, sendMessage: async () => null });

    await assert.rejects(store.set({ theme: 'dark' }), /could not be saved/i);
    assert.equal(writes, 0, 'a client must not fall back to a competing local read-modify-write');
});

test('worker-owned settings patches preserve concurrent writes from separate contexts', async () => {
    const area = makeArea({ [STORAGE_KEY]: { theme: 'light', units: 'imperial' } });
    let releaseFirstRead!: () => void;
    let readCount = 0;
    const nativeGet = area.get;
    area.get = async (key?: string | string[] | null) => {
        readCount++;
        if (readCount === 1) await new Promise<void>(resolve => { releaseFirstRead = resolve; });
        return nativeGet(key);
    };

    const workerStore = createSettingsStore({ localArea: makeArea(), area, sendMessage: null });
    // The worker's SETTINGS_PATCH route, as the page clients message it.
    const route = async (message: unknown) => ({
        ok: true,
        settings: await workerStore.applyPatch((message as { patch: Values }).patch),
    });
    const firstContext = createSettingsStore({ localArea: makeArea(), area, sendMessage: route });
    const secondContext = createSettingsStore({ localArea: makeArea(), area, sendMessage: route });

    const themeWrite = firstContext.set({ theme: 'dark' });
    const unitsWrite = secondContext.set({ units: 'metric' });
    await new Promise(resolve => setTimeout(resolve, 0));
    releaseFirstRead();
    await Promise.all([themeWrite, unitsWrite]);

    assert.equal(record(area, STORAGE_KEY)?.theme, 'dark');
    assert.equal(record(area, STORAGE_KEY)?.units, 'metric');
});

test('conditional settings restore yields to a newer queued patch', async () => {
    const area = makeArea({ [STORAGE_KEY]: { theme: 'light', units: 'imperial' } });
    const store = createSettingsStore({ localArea: makeArea(), area, sendMessage: null });
    const previous = await store.requireCurrent();
    const imported = await store.applyPatch({ theme: 'dark' });

    const newer = store.applyPatch({ units: 'metric' });
    const rollback = store.replaceIfCurrent(imported, previous);
    await newer;

    assert.deepEqual(await rollback, {
        replaced: false,
        current: await store.requireCurrent(),
    });
    assert.equal(record(area, STORAGE_KEY)?.theme, 'dark');
    assert.equal(record(area, STORAGE_KEY)?.units, 'metric');
});

test('legacy order migration fills missing lists without overwriting a newer choice', async () => {
    const area = makeArea();
    const store = createSettingsStore({ localArea: makeArea(), area, sendMessage: null });
    const selected = ['beta', 'month', 'gps', 'tr', 'link', 'fav'];
    await Promise.all([
        store.applyPatch({ betaPeakFilterOrder: selected }),
        store.applyPatch({ betaPeakFilterOrder: ['fav', 'gps', 'tr', 'link', 'beta'], betaPersonalFilterOrder: ['beta', 'link', 'tr', 'gps'] }, { onlyIfUnset: true }),
    ]);
    assert.deepEqual(record(area, STORAGE_KEY)?.betaPeakFilterOrder, selected);
    assert.deepEqual(record(area, STORAGE_KEY)?.betaPersonalFilterOrder, ['beta', 'link', 'tr', 'gps', 'month']);
});

test('two devices share personal preferences while keeping geometry and transfer consent local', async () => {
    const area = makeArea({ bpbSettings: { theme: 'dark', autoSettingsBackup: true, mapViewportWidth: 900 } });
    const firstLocal = makeArea({ bpbGithubAuth: { token: 'existing', repo: { name: 'backup' } },
        bpbPeakWeatherModelPast: 'gfs_global', bpbMapOverlayOpacityV1: { land: 80 },
        'bpbPhotoTool:anchor': { rotation: 45 }, bpbPhotoSharedStyle: { color: '#123456', opacity: 0.5 } });
    const secondLocal = makeArea();
    const first = createSettingsStore({ area, localArea: firstLocal });
    const second = createSettingsStore({ area, localArea: secondLocal });
    assert.equal((await second.requireCurrent()).autoSettingsBackup, false);
    await first.migrate(); await second.migrate();
    assert.equal((await first.requireCurrent()).autoSettingsBackup, true);
    await second.applyPatch({ mapViewportWidth: 500, autoSettingsBackup: false, theme: 'light' });
    assert.equal((await first.requireCurrent()).mapViewportWidth, 900);
    assert.equal((await first.requireCurrent()).theme, 'light');
    assert.equal((await second.requireCurrent()).mapViewportWidth, 500);
    assert.equal((await second.requireCurrent()).bpbPeakWeatherModelPast, 'gfs_global');
    assert.equal(((await second.requireCurrent() as Values)['bpbPhotoTool:anchor'] as { rotation?: number } | undefined)?.rotation, 45);
    for (const key of Schema.DEVICE_KEYS) assert.equal(Object.hasOwn(record(area, 'bpbSettings')!, key), false);
    const file = Transfer.buildPayload(await first.requireCurrent());
    for (const key of Schema.DEVICE_KEYS) (file.settings as Values)[key] = true; // even legacy imports cannot transfer consent
    const parsed = Transfer.parse(Transfer.serialize(file));
    assert.ok(parsed.ok);
    await second.applyPatch(parsed.settings);
    assert.equal((await second.requireCurrent()).autoSettingsBackup, false);
    assert.equal((await second.requireCurrent()).mapViewportWidth, 500);
    assert.equal(((await second.requireCurrent()).bpbMapOverlayOpacityV1 as { land?: number } | null)?.land, 80);
});

test('explicit synced values win over legacy local preferences and migration is idempotent', async () => {
    const area = makeArea({ bpbSettings: { bpbAscentWeatherModel: 'era5', bpbPhotoSharedStyle: null } });
    const localArea = makeArea({ bpbAscentWeatherModel: 'gfs_global', bpbPhotoSharedStyle: { color: '#abcdef' } });
    const store = createSettingsStore({ area, localArea });
    await store.migrate(); const snapshot = structuredClone(area.data);
    await store.migrate();
    assert.deepEqual(area.data, snapshot);
    assert.equal((await store.requireCurrent()).bpbAscentWeatherModel, 'era5');
    assert.equal((await store.requireCurrent()).bpbPhotoSharedStyle, null);
    assert.ok(Buffer.byteLength('bpbSettings' + JSON.stringify(record(area, 'bpbSettings'))) < 8192);
});

test('device settings fail closed and a failed synced write rolls back its local half', async () => {
    const area = makeArea(); const localArea = makeArea();
    const store = createSettingsStore({ area, localArea });
    await store.migrate(); const previous = structuredClone(localArea.data);
    area.set = async () => { throw new Error('quota'); };
    await assert.rejects(store.applyPatch({ theme: 'dark', autoSettingsBackup: true }), /quota/);
    assert.deepEqual(localArea.data, previous);
    localArea.data.bpbDeviceSettings = { schemaVersion: 99 };
    await assert.rejects(store.requireCurrent(), /unavailable/);
    assert.equal((await store.get()).autoSettingsBackup, false);
});

test('a fresh installation freezes local consent without publishing defaults to browser sync', async () => {
    const area = makeArea(), localArea = makeArea();
    const store = createSettingsStore({ area, localArea });
    await store.migrate();
    assert.equal(area.data.bpbSettings, undefined);
    assert.equal((record(localArea, 'bpbDeviceSettings')?.settings as Values | undefined)?.autoSettingsBackup, false);
    area.data.bpbSettings = { theme: 'dark', autoSettingsBackup: true };
    assert.equal((await store.requireCurrent()).theme, 'dark');
    assert.equal((await store.requireCurrent()).autoSettingsBackup, false);
});

test('device-only changes leave empty and partially downloaded sync records untouched', async () => {
    const area = makeArea();
    const store = createSettingsStore({ area, localArea: makeArea() });
    await store.migrate();
    area.set = async () => assert.fail('device preferences must not publish portable defaults');
    await store.applyPatch({ mapViewportWidth: 900 });
    assert.equal((await store.requireCurrent()).mapViewportWidth, 900);
    area.data[STORAGE_KEY] = { theme: 'dark' };
    await store.applyPatch({ autoSettingsBackup: true });
    assert.equal((await store.requireCurrent()).autoSettingsBackup, true);
    assert.deepEqual(area.data[STORAGE_KEY], { theme: 'dark' });
});

test('another device removing legacy keys cannot turn missing choices into transfer consent', async () => {
    const area = makeArea({ bpbSettings: {
        autoSettingsBackup: false, autoPhotoLibraryBackup: false, autoFavoritesBackup: false,
    } });
    const connected = () => createSettingsStore({ area, localArea: makeArea({
        bpbGithubAuth: { token: 'existing', repo: { name: 'backup' } },
    }) });
    const second = connected();
    await connected().migrate();
    assert.deepEqual(area.data[STORAGE_KEY], {});
    assert.equal(await second.legacyFavoritesBackupEnabled(), false);
    const migrated = await second.migrate();
    assert.equal(migrated.autoSettingsBackup, false);
    assert.equal(migrated.autoPhotoLibraryBackup, false);
    assert.equal(migrated.autoFavoritesBackup, false);
});

test('unsubscribing discards an in-flight settings notification', async () => {
    let notify!: SettingsStorageListener;
    const store = createSettingsStore({
        area: makeArea(), localArea: makeArea(),
        onChanged: {
            addListener(listener) { notify = listener; },
            removeListener(listener) { assert.equal(listener, notify); },
        },
    });
    const received: string[] = [];
    const unsubscribe = store.subscribe(settings => received.push(settings.theme));
    const pending = notify({ [STORAGE_KEY]: { newValue: { theme: 'dark' } } }, 'sync');
    unsubscribe();
    await pending;
    assert.deepEqual(received, []);
});
