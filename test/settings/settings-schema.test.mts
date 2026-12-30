// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The settings schema is the one definition of the extension's defaults and
// bounds. It has to be, because four surfaces validate settings independently:
// src/settings/settings.js on the way into storage, and the page-world GPX analyzer,
// the page-world BigMap, and the terrain frame on the way back out (each
// receives settings over postMessage, which crosses a trust boundary).
//
// These tests pin the validation semantics and scan for the route, viewport,
// and theme literals that previously drifted. A new shared setting needs its
// own structural guard when it is introduced; a regex cannot prove the absence
// of every possible literal copy throughout arbitrary source code.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { settingsSchema as Schema } from '../../src/settings/settings-schema.ts';

import { runtimeSources } from '../helpers/runtime-sources.mts';
import { settingsDefaultFindings } from '../helpers/source-policies.mts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('legacy unit preferences retain their default and all measurement overrides inherit', () => {
    for (const units of ['auto', 'metric', 'imperial']) {
        const clean = Schema.clean({ units });
        assert.equal(clean.units, units);
        for (const key of Object.values(Schema.UNIT_KEYS)) assert.equal(clean[key], 'default');
        assert.deepEqual(Schema.clean(clean), clean);
    }
});

test('every unit override shares validation and invalid values inherit the default', () => {
    for (const key of Object.values(Schema.UNIT_KEYS)) {
        for (const value of ['default', 'metric', 'imperial']) assert.equal(Schema.clean({ [key]: value })[key], value);
        for (const value of [null, 'auto', 'fahrenheit', {}, [], true]) assert.equal(Schema.clean({ [key]: value })[key], 'default');
    }
    assert.deepEqual(Schema.trackUnitsPatch('metric'), { distanceUnits: 'metric', elevationUnits: 'metric' });
    assert.deepEqual(Schema.trackUnitsPatch('default'), { distanceUnits: 'default', elevationUnits: 'default' });
    assert.deepEqual(Schema.trackUnitsPatch({ temperature: 'metric' }), {});
});

test('display preferences default on, retain explicit opt-outs and reject non-booleans', () => {
    for (const key of ['showSunMoon', 'showWeather', 'showSnotel'] as const) {
        assert.equal(Schema.DEFAULTS[key], true);
        assert.equal(Schema.clean({})[key], true);
        assert.equal(Schema.clean({ [key]: false })[key], false);
        assert.equal(Schema.clean(Schema.clean({ [key]: false }))[key], false);
        for (const value of [null, 0, 'false', [], {}]) assert.equal(Schema.clean({ [key]: value })[key], true);
    }
});

test('SNOTEL inherits legacy weather opt-outs until independently selected', () => {
    assert.equal(Schema.clean({ showWeather: false }).showSnotel, false);
    for (const showWeather of [true, false]) for (const showSnotel of [true, false]) {
        const clean = Schema.clean({ showWeather, showSnotel });
        assert.equal(clean.showWeather, showWeather); assert.equal(clean.showSnotel, showSnotel);
        assert.deepEqual(Schema.clean(clean), clean);
    }
    assert.equal(Schema.clean({ showWeather: false, showSnotel: 'true' }).showSnotel, false);
});

test('the summit cloud model is saved independently of the weather switch', () => {
    const cleaned = Schema.clean({ showWeather: false, bpbSummitCloudModel: 'gfs_global' });
    assert.equal(cleaned.bpbSummitCloudModel, 'gfs_global');
    assert.deepEqual(Schema.clean(cleaned), cleaned);
    assert.equal(Schema.clean({ bpbSummitCloudModel: '../invalid' }).bpbSummitCloudModel, null);
    assert.equal(Schema.clean({ bpbSummitCloudModel: 'auto' }).bpbSummitCloudModel, 'auto');
});

test('card layout uses bounded peak identities and independent boolean disclosures', async () => {
    const clean = Schema.clean({ peakCardOrder: ['snow', 'unknown', 'snow', 'weather'], peakSunCollapsed: true, peakSnowCollapsed: 'true' });
    assert.deepEqual(clean.peakCardOrder, ['snow', 'weather', 'sun', 'cloud']);
    assert.equal(clean.peakSunCollapsed, true); assert.equal(clean.peakSnowCollapsed, false);
    assert.deepEqual(Schema.clean(clean), clean);
    assert.notEqual(Schema.clean({}).peakCardOrder, Schema.DEFAULTS.peakCardOrder);
    for (const key of ['peakSunCollapsed', 'peakWeatherCollapsed', 'ascentWeatherCollapsed', 'peakSnowCollapsed', 'peakCloudCollapsed'] as const) {
        assert.equal(Schema.clean({ [key]: true })[key], true);
        for (const value of [null, 0, 'false', [], {}]) assert.equal(Schema.clean({ [key]: value })[key], Schema.DEFAULTS[key]);
    }
    const consumer = await readFile(path.join(root, 'src/ui/peak-card-layout.ts'), 'utf8');
    assert.match(consumer, /settings\.DEFAULTS\.peakCardOrder/);
    assert.doesNotMatch(consumer, /\[['"]sun['"],\s*['"]weather['"],\s*['"]snow['"]\]/, 'layout defaults belong only to the schema');
});

test('clean() clamps oversized values but resets a sub-minimum viewport width to the default', () => {
    // Width is asymmetric on purpose: values under the pixel minimum also cover
    // the short-lived pre-release percentage schema, so "100" must not be read
    // as 320 px. Oversized values still clamp.
    assert.equal(Schema.clean({ mapViewportWidth: 100 }).mapViewportWidth, Schema.VIEWPORT.width);
    assert.equal(Schema.clean({ mapViewportWidth: 5000 }).mapViewportWidth, Schema.BOUNDS.viewportWidth.max);
    assert.equal(Schema.clean({ mapViewportWidth: 700 }).mapViewportWidth, 700);

    // Height clamps in both directions.
    assert.equal(Schema.clean({ mapViewportHeight: 10 }).mapViewportHeight, Schema.BOUNDS.viewportHeight.min);
    assert.equal(Schema.clean({ mapViewportHeight: 9000 }).mapViewportHeight, Schema.BOUNDS.viewportHeight.max);
});

test('report image width is bounded, defaults to 640 px, and preserves Original', () => {
    assert.equal(Schema.DEFAULTS.reportImageWidth, 640);
    assert.equal(Schema.clean({}).reportImageWidth, 640);
    assert.equal(Schema.clean({ reportImageWidth: 10 }).reportImageWidth,
        Schema.BOUNDS.reportImageWidth.min);
    assert.equal(Schema.clean({ reportImageWidth: 5000 }).reportImageWidth,
        Schema.BOUNDS.reportImageWidth.max);
    assert.equal(Schema.clean({ reportImageWidth: '480' }).reportImageWidth, 480);
    assert.equal(Schema.clean({ reportImageWidth: 'wide' }).reportImageWidth, 640);
    assert.equal(Schema.clean({ reportImageWidth: null }).reportImageWidth, null);
    for (const value of [null, 64, 320, 640, 1600]) {
        const stored = Schema.clean({ reportImageWidth: value }).reportImageWidth;
        assert.equal(Schema.reportImageWidth(stored), stored);
    }
});

test('a casing always stays wider than the route it sits behind', () => {
    // The casing only reads as a casing when it is wider than the line, so the
    // route width raises the floor no matter what the setting says.
    const cleaned = Schema.clean({ mapRouteWidth: 12, mapRouteCasingWidth: 3 });
    assert.equal(cleaned.mapRouteCasingWidth, 14);

    const style = Schema.routeStyle({ width: 12, casingWidth: 3 });
    assert.equal(style.casingWidth, 14);
});

test('favorite climber source defaults to buddies and accepts only known modes', () => {
    assert.equal(Schema.DEFAULTS.favoritesSource, 'buddies');
    assert.equal(Schema.clean({}).favoritesSource, 'buddies');
    assert.equal(Schema.clean({ favoritesSource: 'custom' }).favoritesSource, 'custom');
    assert.equal(Schema.clean({ favoritesSource: 'shared' }).favoritesSource, 'buddies');
    assert.equal(Schema.clean({ favoritesSource: null }).favoritesSource, 'buddies');
});

test('enum and beta consumers resolve through the shared schema', () => {
    assert.equal(Schema.chartDefaultSeries('time'), 'time');
    assert.equal(Schema.chartDefaultSeries('future-series'), Schema.DEFAULTS.chartDefaultSeries);
    assert.equal(Schema.favoritesSource('custom'), 'custom');
    assert.equal(Schema.favoritesSource('shared'), Schema.DEFAULTS.favoritesSource);
    assert.equal(Schema.reportEditorMode('markdown'), 'markdown');
    assert.equal(Schema.reportEditorMode('source'), Schema.DEFAULTS.reportEditorMode);

    assert.deepEqual(Schema.betaDefinitionFromSettings({
        betaTr: false,
        betaTrMinWords: '25',
        betaGps: true,
        betaLink: false,
    }), { tr: false, trMinWords: 25, gps: true, link: false });
    assert.deepEqual(Schema.betaDefinitionFromSettings({
        betaTr: false,
        betaGps: false,
        betaLink: false,
        betaTrMinWords: 'invalid',
    }), {
        tr: Schema.DEFAULTS.betaTr,
        trMinWords: Schema.DEFAULTS.betaTrMinWords,
        gps: Schema.DEFAULTS.betaGps,
        link: Schema.DEFAULTS.betaLink,
    });
});

test('removing a Buddy from custom favorites is opt-in', () => {
    assert.equal(Schema.DEFAULTS.removeFavoriteWhenBuddyRemoved, false);
    assert.equal(Schema.clean({}).removeFavoriteWhenBuddyRemoved, false);
    assert.equal(Schema.clean({ removeFavoriteWhenBuddyRemoved: true }).removeFavoriteWhenBuddyRemoved, true);
    assert.equal(Schema.clean({ removeFavoriteWhenBuddyRemoved: 'yes' }).removeFavoriteWhenBuddyRemoved, false);
});

test('automatic settings backup defaults off, preserves choices, and is independent of ascent and TR backup', () => {
    assert.equal(Schema.DEFAULTS.autoSettingsBackup, false);
    assert.equal(Schema.clean({}).autoSettingsBackup, false);
    assert.equal(Schema.clean({
        enableGithubBackup: false,
        autoSettingsBackup: true
    }).autoSettingsBackup, true);
    assert.equal(Schema.clean({ autoSettingsBackup: 'yes' }).autoSettingsBackup, false);
    assert.equal(Schema.clean({ autoSettingsBackup: false }).autoSettingsBackup, false);
});

test('enabling ascent backup also enables automatic saves, including legacy manual-only settings', () => {
    assert.equal(Schema.clean({ enableGithubBackup: true }).autoGithubBackup, true);
    assert.equal(Schema.clean({ enableGithubBackup: true, autoGithubBackup: false }).autoGithubBackup, true);
    assert.equal(Schema.clean({ enableGithubBackup: false, autoGithubBackup: true }).autoGithubBackup, false);
});

test('automatic favorites backup defaults off, preserves choices, and is independent of ascent and TR backup', () => {
    assert.equal(Schema.DEFAULTS.autoFavoritesBackup, false);
    assert.equal(Schema.clean({}).autoFavoritesBackup, false);
    assert.equal(Schema.clean({
        enableGithubBackup: false,
        autoFavoritesBackup: true
    }).autoFavoritesBackup, true);
    assert.equal(Schema.clean({ autoFavoritesBackup: false }).autoFavoritesBackup, false);
    assert.equal(Schema.clean({ autoFavoritesBackup: 'yes' }).autoFavoritesBackup, false);
});

test('automatic photo-library metadata backup defaults off, preserves choices, and is independent of ascent and TR backup', () => {
    assert.equal(Schema.DEFAULTS.autoPhotoLibraryBackup, false);
    assert.equal(Schema.clean({}).autoPhotoLibraryBackup, false);
    assert.equal(Schema.clean({
        enableGithubBackup: false,
        autoPhotoLibraryBackup: true
    }).autoPhotoLibraryBackup, true);
    assert.equal(Schema.clean({ autoPhotoLibraryBackup: 'yes' }).autoPhotoLibraryBackup, false);
    assert.equal(Schema.clean({ autoPhotoLibraryBackup: false }).autoPhotoLibraryBackup, false);
});

test('removing GitHub ascent files on Peakbagger deletion is a subordinate opt-in', () => {
    assert.equal(Schema.DEFAULTS.removeGithubBackupOnDelete, false);
    assert.equal(Schema.clean({
        enableGithubBackup: true,
        removeGithubBackupOnDelete: true
    }).removeGithubBackupOnDelete, true);
    assert.equal(Schema.clean({
        enableGithubBackup: false,
        removeGithubBackupOnDelete: true
    }).removeGithubBackupOnDelete, false);
    assert.equal(Schema.clean({
        enableGithubBackup: true,
        removeGithubBackupOnDelete: 'yes'
    }).removeGithubBackupOnDelete, false);
});

test('routeStyle() rejects untrusted values back to the shared defaults', () => {
    const style = Schema.routeStyle({
        color: 'javascript:alert(1)',
        width: 'not a number',
        casingColor: null,
        casingWidth: {}
    });
    assert.deepEqual(style, Schema.ROUTE_STYLE);
    assert.deepEqual(Schema.routeStyle(undefined), Schema.ROUTE_STYLE);
});

test('the storage writer and the page-world readers resolve a value identically', () => {
    // The whole point of the shared schema: whatever clean() writes, the
    // page-world resolvers must accept unchanged (validation is idempotent).
    for (const raw of [
        {},
        { mapRouteWidth: 99, mapRouteCasingWidth: 1, mapViewportWidth: 5000, terrainCacheLimitMb: -5 },
        { mapRouteColor: '#ABCDEF', mapRouteCasingWidth: 20, mapViewportHeight: 1 },
        { mapRouteColor: 'bogus', mapViewportWidth: 100, terrainCacheLimitMb: 99999 }
    ]) {
        const stored = Schema.clean(raw);
        assert.deepEqual(Schema.routeStyleFromSettings(stored), {
            color: stored.mapRouteColor,
            width: stored.mapRouteWidth,
            casingColor: stored.mapRouteCasingColor,
            casingWidth: stored.mapRouteCasingWidth
        }, `route style diverged for ${JSON.stringify(raw)}`);
        assert.deepEqual(Schema.viewportSizeFromSettings(stored), {
            width: stored.mapViewportWidth,
            height: stored.mapViewportHeight
        }, `viewport diverged for ${JSON.stringify(raw)}`);
        assert.equal(Schema.terrainCacheLimitMb(stored.terrainCacheLimitMb), stored.terrainCacheLimitMb,
            `cache limit diverged for ${JSON.stringify(raw)}`);
        assert.equal(Schema.reportImageWidth(stored.reportImageWidth), stored.reportImageWidth,
            `report image width diverged for ${JSON.stringify(raw)}`);
    }
});

test('known route, viewport, and theme defaults and bounds stay schema-owned', async () => {
    const sources = await runtimeSources();
    assert.ok(sources.length >= 15, 'expected the authored runtime module set');
    assert.deepEqual(sources.flatMap(settingsDefaultFindings), []);
});

test('provider and filter lists validate duplicates, unknown IDs, and explicit all-off', () => {
    const clean = Schema.clean({ mapProviderOrder: ['caltopo', 'caltopo', 'unknown'], mapProvidersEnabled: [], betaPeakFilterOrder: ['beta', 'gps', 'bad', 'gps'] });
    assert.deepEqual(clean.mapProviderOrder, ['caltopo', 'gaia', 'onx', 'alltrails']);
    assert.deepEqual(clean.mapProvidersEnabled, []);
    assert.deepEqual(clean.betaPeakFilterOrder, ['beta', 'gps', 'fav', 'tr', 'link', 'month']);
    assert.equal(clean.betaPersonalFilterOrder, null);
    assert.deepEqual(Schema.clean(clean), clean);
    assert.deepEqual(Schema.clean({}).mapProvidersEnabled, Schema.MAP_PROVIDERS);
    assert.notEqual(Schema.clean({}).mapProviderOrder, Schema.DEFAULTS.mapProviderOrder);
});

test('planning link order removes unknown and duplicate IDs and fills missing slots', () => {
    const clean = Schema.clean({ peakLinkOrder: ['avalanche', 'unknown', 'windy', 'windy', 'avalanche-2'] });
    assert.deepEqual(clean.peakLinkOrder, ['avalanche', 'windy', 'avalanche-2', 'copernicus', 'airnow', 'cascadeclimbers',
        'avalanche-3', 'avalanche-4', 'avalanche-5', 'avalanche-6', 'avalanche-7', 'avalanche-8']);
    assert.deepEqual(Schema.clean(clean), clean);
    assert.deepEqual(Schema.clean({ peakLinkOrder: 'windy' }).peakLinkOrder, Schema.PEAK_LINK_ORDER);
    assert.notEqual(Schema.clean({}).peakLinkOrder, Schema.DEFAULTS.peakLinkOrder);
});

test('peak-card columns reject unknown destinations and return independent validated maps', () => {
    const cleaned = Schema.clean({ peakCardColumns: { sun: 'details', weather: 'unknown', snow: 'details-bottom', unknown: 'details' } });
    assert.deepEqual(cleaned.peakCardColumns, { sun: 'details', weather: 'map', cloud: 'map', snow: 'details-bottom' });
    assert.deepEqual(Schema.clean(cleaned), cleaned);
    assert.notEqual(Schema.clean({}).peakCardColumns, Schema.DEFAULTS.peakCardColumns);
});

test('device-local land preferences preserve legacy defaults and explicit empty selection', () => {
    assert.deepEqual(Schema.mapOverlayPreferences({ land: 35 }).landTypes, [...Schema.MAP_LAND_TYPE_IDS]);
    for (const invalid of [null, {}, 'BLM', Array(65).fill('BLM')]) assert.deepEqual(Schema.mapLandTypes(invalid), []);
    const saved = Schema.mapOverlayPreferences({ landTypes: ['USFS', 'BLM', 'BLM', 'unknown'], land: 40 });
    assert.deepEqual(saved.landTypes, ['BLM', 'USFS']);
    assert.deepEqual(Schema.mapOverlayPreferences(saved), saved);
    assert.deepEqual(Schema.mapOverlayPreferences({ landTypes: [] }).landTypes, []);
});

test('cell coverage starts with every carrier and remembers an empty choice', () => {
    assert.deepEqual(Schema.mapOverlayPreferences({ land: 35 }).carriers, ['att', 'tmo', 'vzw'], 'records saved before this overlay keep working');
    for (const invalid of [null, {}, 'att', Array(65).fill('att')]) assert.deepEqual(Schema.mapCarriers(invalid), []);
    const saved = Schema.mapOverlayPreferences({ carriers: ['vzw', 'att', 'att', 'sprint'], cell: 35 }) as { carriers: string[]; cell?: number };
    assert.deepEqual(saved.carriers, ['att', 'vzw']); assert.equal(saved.cell, 35);
    assert.deepEqual(Schema.mapOverlayPreferences(saved), saved);
    assert.equal((Schema.mapOverlayPreferences() as { cell?: number }).cell, 50);
});

test('Garmin scope and schedule use the shared schema with explicit manual mode', () => {
    const defaults = Schema.clean({});
    assert.equal(defaults.garminCheckHours, 4); assert.equal(defaults.garminRecentDays, 30);
    assert.equal(Schema.clean({ garminCheckHours: 0 }).garminCheckHours, 0);
    for (const value of [-1, 169, 0.5, '4', null]) assert.equal(Schema.clean({ garminCheckHours: value }).garminCheckHours, defaults.garminCheckHours);
    for (const value of [0, 366, 1.5, '30']) assert.equal(Schema.clean({ garminRecentDays: value }).garminRecentDays, defaults.garminRecentDays);
    assert.equal(Schema.clean({ garminHistoryStart: '2026-02-30' }).garminHistoryStart, '');
    assert.equal(Schema.clean({ garminHistoryStart: '2024-02-29' }).garminHistoryStart, '2024-02-29');
    assert.equal(Schema.clean({ garminHistoryStart: 'all' }).garminHistoryStart, 'all');
    for (const [min, max] of [[Schema.BOUNDS.garminRecentDays.min, Schema.BOUNDS.garminRecentDays.max]]) {
        assert.equal(Schema.clean({ garminRecentDays: min }).garminRecentDays, min);
        assert.equal(Schema.clean({ garminRecentDays: max }).garminRecentDays, max);
    }
});

test('automatic Instagram loading is explicit device-local consent and defaults off',()=>{
    assert.equal(Schema.DEFAULTS.loadInstagramAutomatically,false);
    assert.equal(Schema.clean({loadInstagramAutomatically:'true'}).loadInstagramAutomatically,false);
    assert.equal(Schema.clean({loadInstagramAutomatically:true}).loadInstagramAutomatically,true);
    assert(Schema.DEVICE_KEYS.includes('loadInstagramAutomatically'));
    assert(!Schema.PORTABLE_KEYS.includes('loadInstagramAutomatically'));
});

test('the toolbar count choice is a portable boolean that defaults on', () => {
    assert(Schema.PORTABLE_KEYS.includes('showInboxToolbarCount'), 'it travels through sync, settings files and GitHub');
    assert(!Schema.DEVICE_KEYS.includes('showInboxToolbarCount'));
    assert.equal(Schema.DEFAULTS.showInboxToolbarCount, true);
    assert.equal(Schema.clean({ showInboxToolbarCount: false }).showInboxToolbarCount, false);
    assert.equal(Schema.clean({ showInboxToolbarCount: 'no' }).showInboxToolbarCount, true);
});

test('the standalone map panel width is a bounded device-local choice that follows the window by default', () => {
    assert.equal(Schema.DEFAULTS.peakMapPanelWidth, null);
    assert.equal(Schema.clean({}).peakMapPanelWidth, null);
    assert.equal(Schema.clean({ peakMapPanelWidth: 'wide' }).peakMapPanelWidth, null);
    assert.equal(Schema.clean({ peakMapPanelWidth: 10 }).peakMapPanelWidth, Schema.BOUNDS.peakMapPanelWidth.min);
    assert.equal(Schema.clean({ peakMapPanelWidth: 99999 }).peakMapPanelWidth, Schema.BOUNDS.peakMapPanelWidth.max);
    assert.equal(Schema.clean({ peakMapPanelWidth: 455.6 }).peakMapPanelWidth, 455);
    assert(Schema.DEVICE_KEYS.includes('peakMapPanelWidth'));
    assert(!Schema.TRANSFER_KEYS.includes('peakMapPanelWidth'), 'another screen never inherits it');
    assert(!Schema.PORTABLE_KEYS.includes('peakMapPanelWidth'));
});
