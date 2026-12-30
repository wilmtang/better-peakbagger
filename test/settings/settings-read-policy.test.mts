// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Settings.get() intentionally hides storage failures behind defaults. Keep
// every call owned here so a new privacy or preservation gate cannot silently
// adopt that fail-soft behavior.

import test from 'node:test';
import assert from 'node:assert/strict';

import { runtimeSources } from '../helpers/runtime-sources.mts';
import { settingsReadCounts } from '../helpers/source-policies.mts';

const FAIL_SOFT = Object.freeze({
    'photos/photos.ts': [{ count: 1, kind: 'display', reason: 'render the passive export-size warning and inherited report image width; no transport is gated by this value' }],
    'options/options.ts': [{ count: 1, kind: 'display', reason: 'populate passive options controls' }],
    'options/favorites-page.ts': [{ count: 1, kind: 'display', reason: 'populate the passive favorite-climbers list page' }],
    'popup/popup.ts': [{ count: 1, kind: 'display', reason: 'resolve passive popup units' }],
    'src/ascent/ascent-gaia.ts': [{ count: 1, kind: 'display', reason: 'render provider buttons without reading any track data' }],
    'src/background/github-routes.ts': [
        { count: 3, kind: 'display', reason: 'render connection, ascent-backup and photo-recovery status' },
        { count: 2, kind: 'safe-gate', reason: 'return connection status and gate default-off ascent snapshots' },
    ],
    'src/background/terrain-prefetch.ts': [{ count: 1, kind: 'safe-gate', reason: 'default-off terrain gate' }],
    'src/favorites/climber-favorite.ts': [{ count: 2, kind: 'display', reason: 'render favorite-source state' }],
    'src/maps/coordinate-search.ts': [{ count: 1, kind: 'display', reason: 'resolve distance units for the passive distance-from-summit line' }],
    'src/maps/map-settings-bridge.ts': [{ count: 1, kind: 'display', reason: 'publish validated map settings for the BigMap and Peak-page bridges' }],
    'src/maps/peak-link-order.ts': [{ count: 1, kind: 'display', reason: 'restore passive planning-link order without fetching provider data' }],
    'src/profile/profile-units.ts': [{ count: 1, kind: 'display', reason: 'convert native profile readings without fetching data; defaults preserve native units' }],
    'src/reports/report-editor.ts': [{ count: 2, kind: 'display', reason: 'render editor and backup availability' }],
    'src/terrain/terrain-map.ts': [{ count: 1, kind: 'safe-gate', reason: 'default-off terrain gate' }],
});

const AUTHORITATIVE = Object.freeze({
    'src/settings/bridge.ts': [{ count: 1, kind: 'privacy', reason: 'confirm the Sun and Moon opt-out before the summit request' }],
    'options/inbox.ts': [{ count: 1, kind: 'privacy', reason: 'hide the inbox until the master switch is read authoritatively' }],
    'popup/popup.ts': [{ count: 1, kind: 'privacy', reason: 'hide the inbox entry and the experimental map button until their switches are read authoritatively' }],
    'options/garmin.ts': [{ count: 1, kind: 'preservation', reason: 'populate import range controls without replacing unreadable settings with defaults' }],
    'src/garmin/garmin-badge.ts': [{ count: 1, kind: 'privacy', reason: 'keep the last accurate badge instead of drawing the queue from default settings' }],
    'options/inbox-toolbar-setting.ts': [{ count: 1, kind: 'preservation', reason: 'populate the toolbar count control without replacing unreadable settings with defaults' }],
    'src/garmin/garmin-imports.ts': [{ count: 9, kind: 'privacy', reason: 'read schedule, discovery scope, retention preferences and whether import history applies to toolbar captures authoritatively' }],
    'src/ascent/ascent-weather.ts': [{ count: 1, kind: 'privacy', reason: 'respect the weather opt-out before summit and archive requests' }],
    'src/weather/peak-weather.ts': [{ count: 1, kind: 'privacy', reason: 'respect the weather opt-out before forecast requests' }],
    'src/weather/summit-cloud.ts': [{ count: 1, kind: 'privacy', reason: 'respect summit-cloud visibility and the saved model before profile requests' }],
    'src/maps/map-layer-bridge.ts': [{ count: 1, kind: 'privacy', reason: 'respect the SNOTEL opt-out and experimental switches before viewport requests; read again when a cached page returns' }],
    'src/maps/basemap-memory.ts': [{ count: 1, kind: 'privacy', reason: 'confirm local Maptoolkit selection before restoring a native map' }],
    'src/maps/standalone/peak-map-gate.ts': [{ count: 1, kind: 'privacy', reason: 'load no map code until its experimental switch is known to be on' }],
    'src/maps/standalone/peak-map-page.ts': [{ count: 1, kind: 'privacy', reason: 'apply provider feature opt-outs and units to the standalone map; read again when a cached page returns' }],
    'src/snow/peak-snow.ts': [{ count: 1, kind: 'privacy', reason: 'respect the SNOTEL opt-out before public snow catalog and observation requests' }],
    'src/favorites/favorite-source.ts': [{ count: 1, kind: 'preservation', reason: 'resolve the selected source without substituting defaults after a failed settings read' }],
    'src/favorites/climber-hover-card.ts': [{ count: 1, kind: 'preservation', reason: 'enable favorite actions only after resolving the selected source authoritatively' }],
    'src/ascent/ascent-filter.ts': [{ count: 1, kind: 'preservation', reason: 'migrate legacy order only after an authoritative settings read' }],
    'src/ascent/ascent-delete.ts': [{ count: 1, kind: 'preservation', reason: 'do not delete an ascent while cleanup settings are unreadable' }],
    'src/ascent/ascent-upload.ts': [{ count: 3, kind: 'privacy', reason: 'gate local-file parsing and allowlisted fields, and know whether timestamp removal turned on' }],
    'src/background/background.ts': [
        { count: 1, kind: 'privacy', reason: 'Strava hears nothing unless its experimental switch is known to be on' },
        { count: 1, kind: 'privacy', reason: 'gate provider and local-upload capture in the worker' },
        { count: 1, kind: 'privacy', reason: 'refuse a timed capture once GPX timestamp removal is on' },
        { count: 1, kind: 'preservation', reason: 'reconcile favorites after a confirmed Buddy change using the current source and removal preference' },
    ],
    'src/background/github-routes.ts': [
        { count: 3, kind: 'preservation', reason: 'keep GitHub writes and coordinated deletion fail closed on unreadable settings' },
        { count: 3, kind: 'privacy', reason: 'settings and photo transfer and connection scheduling require authoritative preferences' },
    ],
    'src/background/settings-file-routes.ts': [
        { count: 2, kind: 'preservation', reason: 'export and import complete authoritative settings with API keys' },
    ],
    'src/background/instagram-frames.ts': [{ count: 2, kind: 'privacy', reason: 'automatic post grants require current device consent at both issue and claim' }],
    'src/reports/instagram-ui.ts': [{ count: 1, kind: 'privacy', reason: 'automatic post presentation starts only after current device consent is available' }],
    'src/reports/instagram-frame.ts': [{ count: 1, kind: 'preservation', reason: 'resolve the stored display theme without overwriting a newer subscription update' }],
    'src/terrain/terrain-frame.ts': [{ count: 1, kind: 'privacy', reason: 'gate provider-backed renderer startup inside the frame' }],
    'src/theme/theme.ts': [{ count: 1, kind: 'preservation', reason: 'reconcile the synchronous theme mirror' }],
    'src/theme/panel-theme.ts': [{ count: 1, kind: 'preservation', reason: 'preserve the panel mirror on failed reconciliation' }],
    'src/ui/peak-card-layout.ts': [{ count: 1, kind: 'preservation', reason: 'restore the saved card layout without treating a failed read as a new preference' }],
});

const occurrences = async (method: 'get' | 'requireCurrent') => settingsReadCounts(await runtimeSources(), method);

interface Owner {count: number; kind: string; reason: string}
const expectedCounts = (policy: Record<string, Owner[]>) => Object.fromEntries(Object.entries(policy)
    .map(([file, owners]) => [file, owners.reduce((sum, owner) => sum + owner.count, 0)]));

test('every fail-soft settings read has an explicit display or safe-gate owner', async () => {
    assert.deepEqual(await occurrences('get'), expectedCounts(FAIL_SOFT));
});

test('privacy and preservation gates use authoritative settings reads', async () => {
    assert.deepEqual(await occurrences('requireCurrent'), expectedCounts(AUTHORITATIVE));
});
