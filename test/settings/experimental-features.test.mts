// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import {
    EXPERIMENTAL_FEATURES, EXPERIMENTAL_FEATURE_IDS, cleanExperimentalChoices, experimentalFeatureActive, experimentalFeatureEnabled, experimentalFeatureSummary, experimentalLayersOff, EXPERIMENTAL_LAYERS, EXPERIMENTAL_LAYER_IDS,
} from '../../src/settings/experimental-features.ts';
import { createSettingsStore, type SettingsStorageArea } from '../../src/settings/settings.ts';
import { settingsSchema as Schema } from '../../src/settings/settings-schema.ts';
import { readInstallation } from '../../src/background/installation.ts';
import { settingsTransfer as Transfer } from '../../src/settings/settings-transfer.ts';

type Values = Record<string, unknown>;
const makeArea = (initial: Values = {}) => {
    const data: Values = structuredClone(initial);
    const area: SettingsStorageArea & { data: Values } = {
        data,
        get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, data[String(key)]])),
        remove: async keys => { for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key]; },
        set: async values => { Object.assign(data, structuredClone(values)); },
    };
    return area;
};
const device = (settings: Values) => ({ bpbDeviceSettings: { schemaVersion: 1, settings } });

test('one feature definition decides availability for every kind of installation', () => {
    const feature = (customerFacing: boolean, defaultOn: boolean) => ({ customerFacing, defaultOn });
    // [customerFacing, defaultOn, choice, development] => on
    const cases: [boolean, boolean, boolean | undefined, boolean, boolean][] = [
        [true, true, undefined, false, true], [true, false, undefined, false, false],
        [true, true, false, false, false], [true, false, true, false, true],
        // A feature kept to development installs ignores a leftover choice.
        [false, true, undefined, false, false], [false, true, true, false, false],
        // Development installs ignore every other field.
        [true, false, false, true, true], [false, false, false, true, true],
    ];
    for (const [customerFacing, defaultOn, choice, development, expected] of cases) {
        assert.equal(experimentalFeatureActive(feature(customerFacing, defaultOn), choice, development), expected,
            JSON.stringify({ customerFacing, defaultOn, choice, development }));
    }
});

test('every listed feature has the text Settings needs', () => {
    for (const id of EXPERIMENTAL_FEATURE_IDS) {
        const { name, description } = EXPERIMENTAL_FEATURES[id];
        assert.match(id, /^[a-zA-Z]+$/);
        assert.ok(name && description, id);
    }
});

test('the Strava heatmap is off for store installs until someone turns it on', () => {
    const settings = Schema.clean({ developmentInstall: false });
    assert.equal(experimentalFeatureEnabled(settings, 'stravaHeatmap'), false);
    assert.equal(experimentalFeatureEnabled({ ...settings, experimentalFeatures: { stravaHeatmap: true } }, 'stravaHeatmap'), true);
    assert.match(EXPERIMENTAL_FEATURES.stravaHeatmap.description, /could stop working or affect your Strava account/);
});

test('an experimental layer names a real overlay, and switches decide which are off', () => {
    assert.deepEqual(EXPERIMENTAL_LAYERS, { strava: 'stravaHeatmap', cell: 'cellCoverage' });
    for (const layer of EXPERIMENTAL_LAYER_IDS) assert.ok(Schema.MAP_OVERLAY_IDS.includes(layer), layer);
    const settings = { developmentInstall: false, experimentalFeatures: {} };
    assert.deepEqual(experimentalLayersOff(settings), ['strava']);
    assert.deepEqual(experimentalLayersOff({ ...settings, experimentalFeatures: { stravaHeatmap: true, cellCoverage: false } }), ['cell']);
    assert.deepEqual(experimentalLayersOff({ ...settings, developmentInstall: true }), []);
    assert.deepEqual(experimentalLayersOff(null), ['strava'], 'unreadable settings leave each at its default');
});

test('development details say what store installs get', () => {
    assert.equal(experimentalFeatureSummary({ customerFacing: true, defaultOn: true }), 'on by default, can be turned off');
    assert.equal(experimentalFeatureSummary({ customerFacing: true, defaultOn: false }), 'off by default, can be turned on');
    assert.equal(experimentalFeatureSummary({ customerFacing: false, defaultOn: true }), 'not available');
});

test('stored choices keep only known features and booleans', () => {
    assert.deepEqual(cleanExperimentalChoices({ summitCloud: false, sentinel: false, maptoolkit: false }), { summitCloud: false }, 'graduated features drop out');
    assert.deepEqual(cleanExperimentalChoices({ summitCloud: 'no' }), {});
    for (const value of [null, undefined, 'summitCloud', ['summitCloud'], 1]) assert.deepEqual(cleanExperimentalChoices(value), {});
    assert.equal(Schema.clean({ developmentInstall: 'true' }).developmentInstall, false);
});

test('switches stay in device storage and survive another quick change', async () => {
    const area = makeArea({ bpbSettings: { theme: 'dark' } }), localArea = makeArea();
    const store = createSettingsStore({ area, localArea });
    const sync = structuredClone(area.data);
    await Promise.all([
        store.applyPatch({ experimentalFeatures: { summitCloud: false } }),
        store.applyPatch({ mapViewportWidth: 500 }),
    ]);
    const settings = await store.requireCurrent();
    assert.deepEqual(settings.experimentalFeatures, { summitCloud: false });
    assert.equal(settings.mapViewportWidth, 500);
    assert.deepEqual(area.data, sync, 'browser sync is untouched');
    await store.applyPatch({ theme: 'light' });
    const synced = area.data.bpbSettings as Values;
    for (const key of ['experimentalFeatures', 'developmentInstall', 'slopeSource']) {
        assert.equal(Object.hasOwn(synced, key), false, key);
        assert.ok(Schema.DEVICE_KEYS.includes(key));
        assert.ok(!Schema.PORTABLE_KEYS.includes(key) && !Schema.TRANSFER_KEYS.includes(key));
    }
});

test('values planted in browser sync cannot switch a feature or claim a development install', async () => {
    const area = makeArea({ bpbSettings: { experimentalFeatures: { summitCloud: false }, developmentInstall: true } });
    const settings = await createSettingsStore({ area, localArea: makeArea() }).requireCurrent();
    assert.equal(settings.developmentInstall, false);
    assert.deepEqual(settings.experimentalFeatures, {});
});

test('the slope source comes only from this device, even while GitHub is connected', async () => {
    const auth = { bpbGithubAuth: { token: 'token', repo: { fullName: 'owner/repo' } } };
    for (const local of [{}, auth]) {
        const area = makeArea({ bpbSettings: { slopeSource: 'usgs' } }), localArea = makeArea(local);
        const store = createSettingsStore({ area, localArea });
        assert.equal((await store.requireCurrent()).slopeSource, 'aws', 'a planted synced value is ignored');
        await store.applyPatch({ slopeSource: 'usgs' });
        area.data.bpbSettings = { slopeSource: 'aws' };
        assert.equal((await store.requireCurrent()).slopeSource, 'usgs', 'the device record wins');
        await store.applyPatch({ theme: 'dark' });
        assert.equal(Object.hasOwn(area.data.bpbSettings as Values, 'slopeSource'), false);
        assert.doesNotMatch(JSON.stringify(Transfer.buildPayload(await store.requireCurrent(), { includeExperimental: true })), /slopeSource/);
    }
    for (const value of ['mapterhorn', 'AWS', true, null, ['usgs']]) {
        assert.equal(Schema.clean({ slopeSource: value }).slopeSource, 'aws');
        assert.equal(Schema.slopeSource(value), null, 'an unknown source is never guessed');
    }
});

test('the worker records a development install, where every feature is on', async () => {
    const localArea = makeArea(device({ experimentalFeatures: { summitCloud: false } }));
    const store = createSettingsStore({ area: makeArea(), localArea });
    let settings = await store.migrate({ developmentInstall: true });
    for (const id of EXPERIMENTAL_FEATURE_IDS) assert.equal(experimentalFeatureEnabled(settings, id), true);
    // Back on a store installation the earlier choice applies again.
    settings = await store.migrate({ developmentInstall: false });
    assert.equal(experimentalFeatureEnabled(settings, 'summitCloud'), false);
});

test('an upgrade keeps the old Summit Cloud Cover opt-out on this device', async () => {
    for (const [raw, expected] of [
        [{ showSummitCloud: false }, { summitCloud: false }],
        [{ showWeather: false }, { summitCloud: false }],
        [{ showWeather: false, showSummitCloud: true }, {}],
        [{ showSummitCloud: true }, {}],
        [{}, {}],
    ] as [Values, Values][]) {
        const area = makeArea({ bpbSettings: raw }), localArea = makeArea(device({ mapViewportWidth: 500 }));
        const store = createSettingsStore({ area, localArea });
        assert.deepEqual((await store.requireCurrent()).experimentalFeatures, expected, 'honored before the migration runs');
        assert.deepEqual((await store.migrate()).experimentalFeatures, expected);
        assert.equal((area.data.bpbSettings as Values).showSummitCloud, raw.showSummitCloud,
            'devices which have not updated yet still read the old switch');
        if (!expected.summitCloud) {
            await store.applyPatch({ experimentalFeatures: { summitCloud: true } });
            assert.equal((await store.requireCurrent()).experimentalFeatures.summitCloud, true, 'a new choice wins');
        }
    }
});

test('an old opt-out which syncs after installation is still honored', async () => {
    for (const late of [{ showSummitCloud: false }, { showWeather: false }]) {
        const area = makeArea(), localArea = makeArea();
        const store = createSettingsStore({ area, localArea });
        await store.migrate({ developmentInstall: false });
        await store.applyPatch({ mapViewportWidth: 500 });
        area.data.bpbSettings = late;
        assert.deepEqual((await store.requireCurrent()).experimentalFeatures, { summitCloud: false });
        await store.applyPatch({ theme: 'dark' });
        assert.deepEqual((localArea.data.bpbDeviceSettings as { settings: Values }).settings.experimentalFeatures, { summitCloud: false });
    }
    // Turning weather off later on a fresh device is not an old opt-out.
    const store = createSettingsStore({ area: makeArea(), localArea: makeArea() });
    await store.migrate(); await store.applyPatch({ showWeather: false });
    assert.deepEqual((await store.requireCurrent()).experimentalFeatures, {});
});

test('the worker reads the installation type and survives a missing answer', async () => {
    const read = (installType: string) => readInstallation({ getSelf: async () => ({ installType }) });
    assert.deepEqual(await read('development'), { developmentInstall: true });
    for (const type of ['normal', 'admin', 'sideload', 'other']) assert.deepEqual(await read(type), { developmentInstall: false });
    for (const management of [undefined, {}, { getSelf: async () => undefined }, { getSelf: async () => { throw new Error('unavailable'); } }]) {
        assert.deepEqual(await readInstallation(management), {}, 'an earlier answer is kept');
    }
});

test('forgetting the map layer does not lose an opt-out which has not migrated yet', async () => {
    const area = makeArea({ bpbSettings: { showSummitCloud: false } });
    const store = createSettingsStore({ area, localArea: makeArea(device({ rememberedAscentMaptoolkit: true })) });
    await store.forgetSyncedMapChoice();
    assert.deepEqual((await store.requireCurrent()).experimentalFeatures, { summitCloud: false });
});

test('switching another feature before synced settings arrive keeps the old opt-out reachable', async () => {
    const area = makeArea(), localArea = makeArea();
    const store = createSettingsStore({ area, localArea });
    await store.migrate({ developmentInstall: false });
    await store.applyPatch({ experimentalFeatures: { peakMap: true } });
    await store.applyPatch({ mapViewportWidth: 500 });
    assert.deepEqual((await store.requireCurrent()).experimentalFeatures, { peakMap: true });
    area.data.bpbSettings = { showSummitCloud: false };
    const both = { summitCloud: false, peakMap: true };
    assert.deepEqual((await store.requireCurrent()).experimentalFeatures, both);
    await store.applyPatch({ mapViewportWidth: 600 });
    delete area.data.bpbSettings;
    assert.deepEqual((await store.requireCurrent()).experimentalFeatures, both, 'the opt-out is now this device’s own choice');

    // Once settled, a later weather change is not an old opt-out.
    const settledArea = makeArea({ bpbSettings: { theme: 'dark' } });
    const settled = createSettingsStore({ area: settledArea, localArea: makeArea() });
    await settled.applyPatch({ experimentalFeatures: { peakMap: true } });
    settledArea.data.bpbSettings = { theme: 'dark', showWeather: false };
    assert.deepEqual((await settled.requireCurrent()).experimentalFeatures, { peakMap: true });
});

test('the standalone peak map stays off until it is switched on', () => {
    const settings = (experimentalFeatures = {}, developmentInstall = false) => Schema.clean({ experimentalFeatures, developmentInstall });
    assert.equal(experimentalFeatureEnabled(settings(), 'peakMap'), false);
    assert.equal(experimentalFeatureEnabled(settings({ peakMap: true }), 'peakMap'), true);
    assert.equal(experimentalFeatureEnabled(settings({}, true), 'peakMap'), true);
});

test('forgetting the map layer without browser sync does not reopen a settled choice', async () => {
    const area = makeArea({ bpbSettings: { theme: 'dark' } });
    const store = createSettingsStore({ area, localArea: makeArea(device({ experimentalFeatures: {}, rememberedAscentMaptoolkit: true })) });
    const read = area.get;
    area.get = async () => { throw new Error('unavailable'); };
    await store.forgetSyncedMapChoice();
    area.get = read;
    // Weather turned off later on another device is not an opt-out from before the list.
    area.data.bpbSettings = { theme: 'dark', showWeather: false };
    assert.deepEqual((await store.requireCurrent()).experimentalFeatures, {});
});

test('only an explicit settings file carries the switches', () => {
    const settings = Schema.clean({ experimentalFeatures: { summitCloud: false }, developmentInstall: true });
    const github = Transfer.buildPayload(settings);
    assert.doesNotMatch(Transfer.serialize(github), /showSummitCloud|experimentalFeatures|developmentInstall|summitCloud": false/);
    assert.equal(Transfer.signature(settings), Transfer.signature(Schema.clean({})), 'a switch never triggers a GitHub backup');

    const file = Transfer.buildPayload(settings, { includeExperimental: true });
    assert.equal(file.experimentalFeatures?.summitCloud, false, 'the stored choice, not the development override');
    assert.equal(Transfer.buildPayload(Schema.clean({}), { includeExperimental: true }).experimentalFeatures?.summitCloud, EXPERIMENTAL_FEATURES.summitCloud.defaultOn);
    assert.doesNotMatch(Transfer.serialize(file), /developmentInstall/);
    assert.equal(file.settings.showSummitCloud, false, 'older versions read the switch among the ordinary settings');
    const parsed = Transfer.parse(Transfer.serialize(file));
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.experimentalFeatures, file.experimentalFeatures);
});

test('settings files tolerate missing, retired and older switches', () => {
    const parse = (extra: Values, settings: Values = {}) => {
        const result = Transfer.parse(JSON.stringify({ ...Transfer.buildPayload(Schema.clean(settings)), ...extra }));
        assert.ok(result.ok);
        return result.experimentalFeatures;
    };
    assert.equal(parse({}), undefined);
    assert.equal(parse({}, { showWeather: false }), undefined, 'a GitHub backup opened as a file changes no switch');
    assert.equal(parse({ experimentalFeatures: { retired: true } }), undefined);
    assert.equal(parse({ experimentalFeatures: 'all' }), undefined);
    assert.deepEqual(parse({ settings: { showSummitCloud: false } }), { summitCloud: false });
});
