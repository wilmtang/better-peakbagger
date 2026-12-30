/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixtureDom } from '../helpers/fixture-dom.mts';
import { waitFor } from '../helpers/fixture-page.mts';
import { rect } from '../helpers/page-types.mts';
import { installMapLayers } from '../../src/maps/map-layers.ts';
import { inspectionContext } from '../../src/maps/map-layer-inspection.ts';
import { box as zoneBox, canadianFixture, currentUSFixture, usCollection } from '../helpers/avalanche-fixture.mts';

type OwnerWindow = NonNullable<Parameters<typeof installMapLayers>[0]>;
// A message the layer owner posted, as the assertions read it.
interface Posted {
    type?: string; id?: string; action?: string; requestId: number; reveal?: boolean; occlusions?: number[][]; conditions: string[];
    __bpbMapLayers?: boolean; __bpbPeakSnow?: boolean; preferences: { landTypes: string[]; carriers: string[] };
    snapshot: { revision: number; state: Record<string, { enabled: boolean; opacity: number }>; cooldowns: Record<string, number>; slopeCooldowns: Record<string, number>; landTypes: string[] };
}
type MapHandler = (event: { target: object }) => void;

const station = { id: '679:WA:SNTL', name: 'Paradise', latitude: 46.78266, longitude: -121.74767, elevation: 1570 };
const bounds = [-121.77, 46.84, -121.75, 46.86];
function setup(terrain = false, { preferences = true, fetchImpl = (async () => { throw new Error('Unexpected provider request'); }) as typeof fetch,
    body = '<div id="map"></div>', url = 'https://www.peakbagger.com/Peak.aspx?pid=2296' } = {}) {
    const dom = fixtureDom(`<body>${body}</body>`, { url });
    const win = dom.window, messages: Posted[] = [], moves: unknown[] = [], removed: unknown[] = [], popups: HTMLElement[] = [], rasterPaints: [string, number][] = [], events = new Map<string, Set<MapHandler>>(); let currentBounds = bounds;
    const container = win.document.getElementById('map')!;
    container.getBoundingClientRect = () => rect({ left: 20, top: 40, right: 820, bottom: 440, width: 800, height: 400 });
    const map = { getBounds: () => ({ getWest: () => currentBounds[0], getSouth: () => currentBounds[1], getEast: () => currentBounds[2], getNorth: () => currentBounds[3] }),
        getCenter: () => ({ lat: 46.85, lng: -121.76 }), getZoom: () => 17, getSize: () => ({ x: 800, y: 400 }),
        getContainer: () => container, eachLayer() {}, removeLayer: (layer: unknown) => removed.push(layer), getPane: () => ({ style: {} }),
        latLngToContainerPoint: ([lat, lon]: number[]) => ({ x: lon >= currentBounds[0] && lon <= currentBounds[2] && lat >= currentBounds[1] && lat <= currentBounds[3] ? 400 : -1000, y: 200 }),
        on(name: string, handler: MapHandler) { if (!events.has(name)) events.set(name, new Set()); events.get(name)!.add(handler); },
        off(name: string, handler: MapHandler) { events.get(name)?.delete(handler); }, flyToBounds: (...args: unknown[]) => moves.push(args), stop() {} };
    if (terrain) { const frame = win.document.createElement('div'); frame.id = 'bpb-terrain-frame'; frame.getBoundingClientRect = container.getBoundingClientRect; win.document.body.append(frame); }
    // Leaflet page globals; the stubs implement only what the owner calls.
    const leafletPage = win as unknown as { mapsPlaceholder?: unknown; L?: unknown };
    leafletPage.mapsPlaceholder = map; win.fetch = fetchImpl;
    const rasterLayers: { id: string; createTile(coordinates: object, done: () => void): unknown }[] = [];
    leafletPage.L = ({ GridLayer: { extend: (prototype: { createTile(coordinates: object, done: () => void): unknown }) => class {
        declare id: string; createTile = prototype.createTile;
        constructor(options: { pane: string }) { this.id = options.pane.replace('bpb-overlay-', ''); rasterLayers.push(this); }
        on() { return this; } addTo() { return this; }
        setOpacity(opacity: number) { rasterPaints.push([this.id, opacity]); return this; }
    } }, marker: () => ({ bindPopup(content: HTMLElement) { popups.push(content); return this; }, addTo() { return this; } }),
    divIcon: () => ({}), layerGroup: () => ({ addTo() {} }) });
    win.postMessage = ((message: Posted) => messages.push(message)) as typeof win.postMessage;
    // The stubbed window carries only the Leaflet globals the owner reads.
    const owner = installMapLayers(win as unknown as OwnerWindow);
    const send = (detail: Record<string, unknown>, kind = '__bpbMapLayers') => win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window, origin: win.location.origin, data: { [kind]: true, dir: 'toPage', ...detail } }));
    if (preferences) send({ type: 'preferences', snotel: true, layersOff: [], slopeSource: 'aws' });
    if (terrain) { win.dispatchEvent(new win.MessageEvent('message', { source: win as unknown as Window, origin: win.location.origin, data: { __bpbTerrain: true, dir: 'toCS', type: 'init' } })); send({ type: 'loaded' }, '__bpbTerrain'); send({ type: 'layerView', bounds, zoom: 16 }, '__bpbTerrain'); }
    const toggle = () => win.document.querySelector('[data-layer="snotel"] input')!.click();
    const request = () => messages.filter(message => message.__bpbMapLayers && message.type === 'stations').at(-1);
    const panStart = () => { for (const handler of events.get('movestart') || []) handler({ target: map }); };
    const pan = () => { for (const handler of events.get('moveend') || []) handler({ target: map }); };
    return { win, messages, moves, removed, popups, rasterPaints, rasterLayers, events, send, toggle, request, pan, panStart,
        view(value: number[]) { currentBounds = value; if (terrain) send({ type: 'layerView', bounds: value, zoom: 16 }, '__bpbTerrain'); else pan(); },
        close() { owner!.dispose(); win.close(); } };
}

for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} controls wait for opacity preferences before accepting interaction`, () => {
    const env = setup(terrain, { preferences: false }), doc = env.win.document;
    try {
        assert.equal(doc.querySelector('.bpb-map-layers')!.hidden, true, 'unknown preferences cannot expose editable defaults');
        env.send({ type: 'preferences', snotel: true, preferences: { sentinel: 31, slope: 42, land: 73 } });
        assert.equal(doc.querySelector('.bpb-map-layers')!.hidden, false);
        assert.equal(doc.querySelector('[data-layer="land"] .bpb-layers-value-number')!.textContent, '73%');
        doc.querySelector('[data-layer="land"] input')!.click();
        const saved = env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot.state.land;
        assert.equal(saved.enabled, true); assert.equal(saved.opacity, 73);
        if (!terrain) assert.equal(env.rasterPaints.at(-1)![1], .73);
    } finally { env.close(); }
});
for (const id of ['slope', 'sentinel']) test(`3D ${id} status updates cannot shorten the cooldown relayed to 2D`, () => {
    const env = setup(true), retryAt = Date.now() + 600000;
    try {
        env.win.document.querySelector(`[data-layer="${id}"] input`)!.click();
        const revision = env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot.revision;
        for (const deadline of [retryAt, Date.now() + 5000, 0]) {
            env.send({ type: 'layerStatus', revision, id, error: true, retry: true, retryAt: deadline, ...(id === 'slope' ? { slopeSource: 'aws' } : {}) }, '__bpbTerrain');
        }
        // Returning to 2D publishes the same retained cooldown in the handoff.
        env.send({ type: 'destroyed' }, '__bpbTerrain');
        assert.equal(env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot.cooldowns[id], retryAt);
    } finally { env.close(); }
});

for (const { id, name, permission, prompt } of [
    { id: 'land', name: 'BC', permission: 'bcPermission', prompt: 'Allow BC parcel maps.' },
    { id: 'strava', name: 'Strava', permission: 'stravaPermission', prompt: 'Allow access to Strava’s map tiles.' },
]) test(`the answer to the ${name} access prompt survives replayed tile errors until a retry or a load`, () => {
    const env = setup(true), doc = env.win.document, denied = `${name} access not granted`;
    try {
        env.view([-123.12, 49.37, -123.08, 49.39]);
        doc.querySelector(`[data-layer="${id}"] input`)!.click();
        const revision = () => env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot.revision;
        const tiles = (patch: object) => env.send({ type: 'layerStatus', revision: revision(), id, retryAt: 0, ...patch }, '__bpbTerrain');
        const blocked = { pending: false, error: true, permission: true, retry: true, message: prompt };
        const shown = () => doc.querySelector('.bpb-layers-panel')!.textContent;
        tiles(blocked);
        assert.ok(shown().includes(prompt));
        env.send({ type: permission, pending: true });
        env.send({ type: permission, ok: false });
        assert.ok(shown().includes(denied));
        tiles(blocked);
        assert.ok(shown().includes(denied), 'a replayed tile error keeps the answer');
        tiles({ ...blocked, pending: true });
        assert.ok(shown().includes(denied), 'so does one reported while other tiles load');
        env.send({ type: permission, pending: true });
        tiles(blocked);
        assert.ok(!shown().includes(denied), 'asking again retires the last answer');
    } finally { env.close(); }
});

for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} opacity dragging updates only the edited overlay`, () => {
    const env = setup(terrain), doc = env.win.document;
    try {
        for (const id of ['slope', 'land']) doc.querySelector(`[data-layer="${id}"] input`)!.click();
        env.toggle(); env.send({ type: 'stations', requestId: env.request()!.requestId, stations: [station] });
        doc.querySelector('.bpb-layers-trigger')!.click(); doc.querySelector('[data-layer="slope"] .bpb-layers-disclosure')!.click();
        env.rasterPaints.length = 0; env.messages.length = 0;
        const slider = doc.querySelector('[aria-label="Slope angle opacity"]'); slider!.focus();
        for (const opacity of [30, 40, 50]) { slider!.value = String(opacity); slider!.dispatchEvent(new env.win.Event('input')); }
        assert.equal(doc.activeElement, slider);
        assert.equal(doc.querySelector('[data-layer="slope"] .bpb-layers-value-number')!.textContent, '50%', 'feedback updates in the input event');
        if (terrain) assert.equal(env.messages.filter(message => message.type === 'snowStations').length, 0, 'opacity does not resend station markers');
        else assert.deepEqual(env.rasterPaints, [['slope', .3], ['slope', .4], ['slope', .5]], 'opacity does not repaint unrelated raster layers');
        assert.equal(env.messages.filter(message => message.type === 'stations').length, 0);
        const state = env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot.state;
        assert.equal(state.land.enabled, true); assert.equal(state.snotel.enabled, true); assert.equal(state.slope.opacity, 50);
    } finally { env.close(); }
});

for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} delayed snow-card availability updates existing station actions without a pan`, () => {
    const env = setup(terrain);
    const card = (detail: Record<string, unknown>) => env.send(detail, '__bpbPeakSnow');
    const gets = () => env.messages.filter(message => message.__bpbPeakSnow && message.type === 'get');
    const hasConditions = () => terrain
        ? env.messages.filter(message => message.type === 'snowStations').at(-1)?.conditions.includes(station.id)
        : Boolean(env.popups.at(-1)?.querySelector('.bpb-snotel-show-conditions'));
    try {
        env.toggle(); env.send({ type: 'stations', requestId: env.request()!.requestId, stations: [station], nearby: true });
        assert.equal(hasConditions(), false);
        card({ type: 'availability', enabled: true });
        assert.equal(gets().length, 1, 'card readiness loads authorized membership immediately');
        card({ type: 'availability', enabled: true }); assert.equal(gets().length, 1, 'pending membership is not duplicated');
        const requestId = gets()[0].requestId;
        card({ type: 'stations', requestId, stations: [station] });
        assert.equal(hasConditions(), true, 'already rendered popups gain Show conditions');
        card({ type: 'availability', enabled: false });
        assert.equal(hasConditions(), false, 'card unavailability removes stale popup actions immediately');
        card({ type: 'stations', requestId, stations: [station] }); assert.equal(hasConditions(), false, 'late membership cannot restore an unavailable action');
        card({ type: 'availability', enabled: true }); assert.equal(gets().length, 2);
    } finally { env.close(); }
});

for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} SNOTEL activation reveals once and ignores passive updates`, () => {
    const env = setup(terrain);
    try {
        env.toggle(); const request = env.request(); assert.equal(request!.reveal, true);
        env.send({ type: 'stations', requestId: request!.requestId, stations: [station], nearby: true });
        env.send({ type: 'preferences', snotel: true });
        if (terrain) assert.equal(env.messages.filter(message => message.type === 'snowStations' && message.reveal === true).length, 1);
        else assert.equal(env.moves.length, 1);
    } finally { env.close(); }
});

for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} leaving SNOTEL coverage turns it off, rejects late stations and requires explicit re-enablement`, () => {
    const env = setup(terrain);
    try {
        env.toggle(); const request = env.request();
        const cancellations = env.messages.filter(message => message.type === 'cancel').length;
        env.view([7.6, 45.9, 7.7, 46]);
        const checkbox = env.win.document.querySelector('[data-layer="snotel"] input');
        assert.equal(checkbox!.disabled, true); assert.equal(checkbox!.checked, false);
        for (const id of ['slope', 'land']) assert.equal(env.win.document.querySelector(`[data-layer="${id}"] input`)!.disabled, true);
        assert.ok(env.messages.filter(message => message.type === 'cancel').length > cancellations);
        env.send({ type: 'stations', requestId: request!.requestId, stations: [station], nearby: true });
        assert.equal(env.moves.length, 0);
        assert.equal(env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot.state.snotel.enabled, false,
            'the parked renderer and Full Screen receive the disabled state');
        env.view(bounds); assert.equal(checkbox!.disabled, false); assert.equal(checkbox!.checked, false);
        env.toggle(); assert.ok(env.request()!.requestId > request!.requestId);
    } finally { env.close(); }
});

for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} SNOTEL refresh failures keep loaded markers without claiming an empty view or repeating auto-zoom`, t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const env = setup(terrain), visibleStation = { ...station, latitude: 46.85, longitude: -121.76 };
    try {
        env.toggle(); env.send({ type: 'stations', requestId: env.request()!.requestId, stations: [visibleStation] });
        env.win.document.querySelector('.bpb-layers-trigger')!.click();
        env.view(bounds); t.mock.timers.tick(300);
        env.send({ type: 'stations', requestId: env.request()!.requestId, error: true });
        assert.equal(env.win.document.querySelector('[data-layer="snotel"] .bpb-layers-row-status')!.textContent, 'Refresh failed');
        assert.match(env.win.document.querySelector('[data-overlay="snotel"]')!.textContent, /Showing loaded locations/);
        assert.equal(env.removed.length, 0, 'the existing marker group remains intact');
        env.win.document.querySelector('[aria-label="SNOTEL stations settings"] .bpb-layers-retry')!.click();
        assert.equal(env.request()!.reveal, false, 'retry cannot repeat the activation auto-zoom');
        env.send({ type: 'stations', requestId: env.request()!.requestId, stations: [visibleStation] });
        assert.equal(env.moves.length, 0);
        env.view([-122, 45, -121, 46]); t.mock.timers.tick(300);
        env.send({ type: 'stations', requestId: env.request()!.requestId, error: true });
        assert.equal(env.win.document.querySelector('[data-layer="snotel"] .bpb-layers-row-status')!.textContent, 'Couldn’t load');
        assert.doesNotMatch(env.win.document.querySelector('[data-overlay="snotel"]')!.textContent, /No SNOTEL stations/);
    } finally { env.close(); }
});

test('a new 3D view keeps naming the pinned Sentinel-2 capture until it has its own list', () => {
    const env = setup(true), doc = env.win.document;
    try {
        env.view([-123.12, 49.37, -123.08, 49.39]);
        doc.querySelector('[data-layer="sentinel"] input')!.click();
        const picker = doc.querySelector<HTMLSelectElement>('[aria-label="Sentinel-2 capture"]')!;
        const report = (patch: object) => env.send({ type: 'layerStatus', id: 'sentinel', retryAt: 0,
            revision: env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot.revision, ...patch }, '__bpbTerrain');
        const captures = [{ id: 'latest', label: 'Latest · 12-27' }, { id: 'middle', label: '12-26' }, { id: 'old', label: '12-25' }];
        const shown = () => [picker.value, [...picker.options].map(option => option.value).join()];
        env.send({ type: 'layerCapture', target: { time: Date.now() - 86400000, platform: 'Sentinel-2B', orbit: '13' } }, '__bpbTerrain');
        report({ captures, capture: 'old' });
        assert.deepEqual(shown(), ['old', 'latest,middle,old']);
        report({ pending: true, capturePending: true });
        assert.deepEqual(shown(), ['old', 'latest,old'], 'the first search of a new view does not rename the choice');
        assert.equal(picker.disabled, true);
        report({ error: true, captureError: true, retry: true });
        assert.deepEqual(shown(), ['old', 'latest,old'], 'a failed search offers only choices the view can apply');
        env.send({ type: 'layerCapture', target: null }, '__bpbTerrain');
        report({ pending: true, capturePending: true });
        assert.deepEqual(shown(), ['latest', 'latest'], 'choosing Latest shows at once');
        report({ captures, capture: 'latest' });
        assert.deepEqual(shown(), ['latest', 'latest,middle,old']);
    } finally { env.close(); }
});

test('SNOTEL overflow asks for a closer view instead of claiming zero stations', () => {
    const env = setup();
    try {
        env.toggle(); env.send({ type: 'stations', requestId: env.request()!.requestId, stations: [], overflow: true });
        env.win.document.querySelector('.bpb-layers-trigger')!.click();
        assert.equal(env.win.document.querySelector('[data-layer="snotel"] .bpb-layers-row-status')!.textContent, 'Zoom in');
        assert.match(env.win.document.querySelector('[data-overlay="snotel"]')!.textContent, /More than 50 stations/);
        assert.equal(env.moves.length, 0);
    } finally { env.close(); }
});

test('turning SNOTEL off clears loaded-location feedback even during a provider cooldown', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const env = setup(), visibleStation = { ...station, latitude: 46.85, longitude: -121.76 };
    try {
        env.toggle(); env.send({ type: 'stations', requestId: env.request()!.requestId, stations: [visibleStation] });
        env.win.document.querySelector('.bpb-layers-trigger')!.click();
        env.pan(); t.mock.timers.tick(300);
        env.send({ type: 'stations', requestId: env.request()!.requestId, error: true, retryAt: Date.now() + 120000 });
        assert.equal(env.win.document.querySelector('[data-layer="snotel"] .bpb-layers-row-status')!.textContent, 'Refresh failed');
        env.toggle(); env.toggle();
        assert.equal(env.win.document.querySelector('[data-layer="snotel"] .bpb-layers-row-status')!.textContent, 'Service busy');
        assert.doesNotMatch(env.win.document.querySelector('[data-overlay="snotel"]')!.textContent, /Showing loaded locations/);
    } finally { env.close(); }
});

for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} user movement cancels a pending station reveal`, () => {
    const env = setup(terrain);
    try {
        env.toggle(); const request = env.request();
        const cancellations = env.messages.filter(message => message.type === 'cancel').length;
        if (terrain) env.send({ type: 'layerView', bounds: [-121.78, 46.84, -121.76, 46.86], zoom: 16 }, '__bpbTerrain');
        else env.pan();
        env.send({ type: 'stations', requestId: request!.requestId, stations: [station], nearby: true });
        assert.equal(env.moves.length, 0);
        assert.equal(env.messages.some(message => message.type === 'snowStations' && message.reveal === true), false);
        assert.ok(env.messages.filter(message => message.type === 'cancel').length > cancellations, 'the pan cancels the pending reveal request');
    } finally { env.close(); }
});

test('turning SNOTEL off rejects late reveal data, while retry retains unfulfilled activation intent', () => {
    const env = setup();
    try {
        env.toggle(); let request = env.request(); env.toggle();
        env.send({ type: 'stations', requestId: request!.requestId, stations: [station], nearby: true }); assert.equal(env.moves.length, 0);
        env.toggle(); request = env.request(); env.send({ type: 'stations', requestId: request!.requestId, error: true });
        env.win.document.querySelector('.bpb-layers-trigger')!.click(); env.win.document.querySelector('[data-layer="snotel"] .bpb-layers-disclosure')!.click();
        env.win.document.querySelector('[aria-label="SNOTEL stations settings"] .bpb-layers-retry')!.click();
        const retry = env.request(); assert.ok(retry!.requestId > request!.requestId); assert.equal(retry!.reveal, true);
        env.send({ type: 'stations', requestId: retry!.requestId, stations: [station], nearby: true }); assert.equal(env.moves.length, 1);
    } finally { env.close(); }
});

for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} land filters save and travel in validated renderer snapshots`, () => {
    const env = setup(terrain), doc = env.win.document;
    try {
        env.send({ type: 'preferences', snotel: true, preferences: { landTypes: ['USFS'], land: 35 } });
        doc.querySelector('[data-layer="land"] input')!.click();
        assert.equal(doc.querySelector('[aria-label="USFS land"]')!.checked, true);
        assert.equal(doc.querySelector('[aria-label="BLM land"]')!.checked, false);
        doc.querySelector('[aria-label="Show only BLM land"]')!.click();
        assert.deepEqual(env.messages.filter(message => message.type === 'save').at(-1)!.preferences.landTypes, ['BLM']);
        assert.deepEqual(env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot.landTypes, ['BLM']);
        const saves = env.messages.filter(message => message.type === 'save').length;
        doc.querySelector('[aria-label="Show only BLM land"]')!.click();
        assert.equal(env.messages.filter(message => message.type === 'save').length, saves, 'reselecting Only neither restarts work nor clears provider feedback');
        const all = doc.querySelector('[aria-label="All land types"]'); all!.click(); all!.click();
        assert.deepEqual(env.messages.filter(message => message.type === 'save').at(-1)!.preferences.landTypes, []);
        env.send({ type: 'preferences', snotel: true, preferences: { landTypes: ['USFS'] } });
        assert.equal(doc.querySelector('[aria-label="USFS land"]')!.checked, false, 'late saved preferences cannot overwrite a new choice');
    } finally { env.close(); }
});


for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} cell carriers save and travel in validated renderer snapshots`, () => {
    const env = setup(terrain), doc = env.win.document, last = (type: string) => env.messages.filter(message => message.type === type).at(-1)!;
    try {
        env.send({ type: 'preferences', snotel: true, layersOff: [], preferences: { carriers: ['tmo', 'vzw'], cell: 35 } });
        assert.equal(doc.querySelector<HTMLElement>('[data-layer="cell"]')!.parentElement!.hidden, false);
        doc.querySelector('[data-layer="cell"] input')!.click();
        const box = (id: string) => doc.querySelector(`[data-carrier="${id}"] input`)!;
        assert.deepEqual(['att', 'tmo', 'vzw'].map(id => box(id).checked), [false, true, true]);
        doc.querySelector('[aria-label="Only AT&T"]')!.click();
        assert.deepEqual(last('save').preferences.carriers, ['att']);
        assert.deepEqual((last('handoffState').snapshot as unknown as { carriers: string[] }).carriers, ['att']);
        box('att').click(); assert.deepEqual(last('save').preferences.carriers, []);
        assert.equal(doc.querySelector('[data-layer="cell"] input')!.checked, true, 'no carriers leaves the overlay on');
        env.send({ type: 'preferences', snotel: true, layersOff: [], preferences: { carriers: ['tmo'] } });
        assert.equal(box('tmo').checked, false, 'late saved preferences cannot overwrite a new choice');
    } finally { env.close(); }
});

for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} navigation start cancels discovery before a late response can interrupt the gesture`, () => {
    const env = setup(terrain);
    const start = () => terrain ? env.send({ type: 'layerMoveStart' }, '__bpbTerrain') : env.panStart();
    try {
        env.toggle(); const request = env.request(); start();
        env.send({ type: 'stations', requestId: request!.requestId, stations: [station], nearby: true });
        assert.equal(env.moves.length, 0);
        assert.equal(env.messages.some(message => message.type === 'snowStations' && message.reveal === true), false);
        env.toggle(); env.toggle();
        assert.equal(env.request()!.reveal, false, 'activation during a gesture must not schedule a delayed camera move');
    } finally { env.close(); }
});

const openStats = (env: ReturnType<typeof setup>, terrain = false) => {
    const doc = env.win.document, target = doc.getElementById('map')!;
    if (terrain) env.send({ type: 'context', map: 'terrain', latitude: 46.85, longitude: -121.76, x: 100, y: 100 }, '__bpbMapLocation');
    else target.dispatchEvent(new env.win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 100, clientY: 100 }));
    return doc.querySelector<HTMLButtonElement>('.bpb-map-location-stats')!;
};
const frames = (env: ReturnType<typeof setup>) => new Promise<void>(resolve => env.win.requestAnimationFrame(() => env.win.requestAnimationFrame(() => resolve())));
const stat = (env: ReturnType<typeof setup>, id: string) => env.win.document.querySelector(`.bpb-map-stats [data-stat="${id}"] dd`)!.textContent;

test('3D Stats asks for camera numbers only while open and never repeats overlay or station work', async () => {
    const env = setup(true), doc = env.win.document, asked = () => env.messages.filter(message => message.type === 'stats').map(message => (message as { enabled?: boolean }).enabled);
    try {
        env.view(bounds);
        const button = openStats(env, true); assert.match(button.textContent!, /Zoom 16\.00/, `the settled view supplies the zoom at once: ${button.textContent}`);
        assert.deepEqual(asked(), []);
        button.click(); assert.deepEqual(asked(), [true]);
        assert.equal(doc.querySelector('.bpb-map-stats strong')!.textContent, '16.00'); assert.equal(stat(env, 'camera'), '—');
        await frames(env); const before = env.messages.length, rasters = env.rasterPaints.length;
        for (let step = 0; step < 30; step++) env.send({ type: 'stats', camera: 15 + step / 116, pitch: 45, bearing: -45, width: 798, height: 398 }, '__bpbTerrain');
        await frames(env);
        assert.equal(doc.querySelector('.bpb-map-stats strong')!.textContent, '16.25');
        assert.deepEqual([stat(env, 'renderer'), stat(env, 'camera'), stat(env, 'angle'), stat(env, 'size')], ['MapLibre · 3D', '15.25', '45° / 315°', '798 × 398 px']);
        assert.equal(env.messages.length, before, 'camera readings post nothing'); assert.equal(env.rasterPaints.length, rasters);
        for (const bad of [{ camera: NaN }, { camera: 99 }, { pitch: '4' }]) env.send({ type: 'stats', camera: 9, pitch: 1, bearing: 1, width: 10, height: 10, ...bad }, '__bpbTerrain');
        await frames(env); assert.equal(stat(env, 'camera'), '15.25');
        env.send({ type: 'destroyed' }, '__bpbTerrain'); await frames(env);
        assert.equal(stat(env, 'renderer'), 'Leaflet'); assert.equal(doc.querySelector('.bpb-map-stats strong')!.textContent, '17.00');
        assert.equal(doc.querySelector<HTMLElement>('.bpb-map-stats [data-stat="camera"]')!.hidden, true);
        env.send({ type: 'stats', camera: 3, pitch: 1, bearing: 1, width: 10, height: 10 }, '__bpbTerrain'); await frames(env);
        assert.equal(doc.querySelector('.bpb-map-stats strong')!.textContent, '17.00', 'a late 3D reading cannot reach the 2D map');
    } finally { env.close(); }
});

test('one Escape from the 3D frame closes Stats and the frame is told to stop', () => {
    const env = setup(true), doc = env.win.document;
    try {
        env.view(bounds); openStats(env, true).click(); assert.ok(doc.querySelector('.bpb-map-stats'));
        env.send({ type: 'statsClose' }, '__bpbTerrain'); assert.equal(doc.querySelector('.bpb-map-stats'), null);
        assert.equal((env.messages.filter(message => message.type === 'stats').at(-1) as { enabled?: boolean }).enabled, false);
    } finally { env.close(); }
});

test('with nothing focused in 3D, Escape closes Stats and leaves the press after it for 3D', () => {
    const env = setup(true), doc = env.win.document;
    const press = (target: Element) => { const event = new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }); target.dispatchEvent(event); return event.defaultPrevented; };
    try {
        env.view(bounds); openStats(env, true).click();
        const field = doc.createElement('input'); doc.body.append(field);
        assert.equal(press(field), false, 'another control keeps its own Escape'); assert.ok(doc.querySelector('.bpb-map-stats'));
        assert.equal(press(doc.body), true); assert.equal(doc.querySelector('.bpb-map-stats'), null);
        assert.equal(press(doc.body), false);
    } finally { env.close(); }
});

test('opening Overlays moves Stats out from under it, and scrolling Stats does not re-place it', async () => {
    const env = setup(), doc = env.win.document;
    try {
        openStats(env).click(); const stats = doc.querySelector<HTMLElement>('.bpb-map-stats')!, body = stats.querySelector('.bpb-map-stats-body')!;
        doc.querySelector<HTMLButtonElement>('.bpb-layers-trigger')!.click(); await frames(env);
        const panel = doc.querySelector('.bpb-layers-panel')!.getBoundingClientRect(), box = stats.getBoundingClientRect();
        assert.ok(panel.width > 0 && (box.left > panel.right - .1 || box.right < panel.left + .1 || box.top > panel.bottom - .1 || box.bottom < panel.top + .1), JSON.stringify({ panel, box }));
        stats.style.left = '3px'; body.dispatchEvent(new env.win.Event('scroll')); assert.equal(stats.style.left, '3px');
        doc.getElementById('map')!.dispatchEvent(new env.win.Event('scroll')); assert.notEqual(stats.style.left, '3px');
    } finally { env.close(); }
});

test('terrain discovery receives the union of the overlay trigger and expanded menu', () => {
    const env = setup(true), doc = env.win.document;
    try {
        const frame = doc.createElement('div'); frame.id = 'bpb-terrain-frame'; doc.body.append(frame);
        frame.getBoundingClientRect = () => rect({ left: 20, top: 40, bottom: 440, width: 800, height: 400 });
        doc.querySelector('.bpb-layers-trigger')!.getBoundingClientRect = () => rect({ left: 30, top: 50, right: 140, bottom: 82 });
        doc.querySelector('.bpb-layers-panel')!.getBoundingClientRect = () => rect({ left: 30, top: 88, right: 262, bottom: 360 });
        doc.querySelector('.bpb-layers-trigger')!.click(); env.toggle();
        const request = env.request(); env.send({ type: 'stations', requestId: request!.requestId, stations: [station], nearby: true });
        const reveal = env.messages.filter(message => message.type === 'snowStations' && message.reveal).at(-1);
        assert.deepEqual(reveal!.occlusions, [[.0125, .025, .3025, .8]]);
    } finally { env.close(); }
});

test('native adapter stays up through terrain boot, detaches once 3D covers the map and rebinds on return', () => {
    const env = setup();
    try {
        assert.equal(env.events.get('moveend')!.size, 1);
        env.send({ type: 'init', dir: 'toCS' }, '__bpbTerrain');
        assert.equal(env.events.get('moveend')!.size, 1, 'overlays stay on the native map until 3D covers it');
        env.send({ type: 'loaded' }, '__bpbTerrain');
        assert.equal(env.events.get('moveend')!.size, 0, '3D owning the map releases the native adapter');
        env.send({ type: 'destroyed' }, '__bpbTerrain');
        assert.equal(env.events.get('moveend')!.size, 1, 'returning to 2D restores exactly one adapter');
        env.send({ type: 'init', dir: 'toCS' }, '__bpbTerrain'); env.send({ type: 'destroy', dir: 'toCS' }, '__bpbTerrain'); env.send({ type: 'loaded' }, '__bpbTerrain');
        assert.equal(env.events.get('moveend')!.size, 1, 'a loaded queued behind a cancel cannot take the map from 2D');
    } finally { env.close(); }
});

// Peakbagger MasterMap's page state as its MapChange leaves it: 'GG'/'BB' put a
// Google or Bing map over the Leaflet one, restacking #map, #gmap and #bmap.
type NativePage = { maptype?: string; mapsPlaceholder: Record<string, unknown>; L: { CRS?: { EPSG3857: object } } };
const nativeSwitch = (env: ReturnType<typeof setup>, maptype: string, how: 'picker' | 'restack') => {
    const page = env.win as unknown as NativePage, doc = env.win.document;
    page.maptype = maptype;
    if (how === 'picker') {
        const picker = doc.getElementById('selmap') || doc.body.appendChild(Object.assign(doc.createElement('select'), { id: 'selmap' }));
        // vector-map stops the picker's own listeners for its options.
        picker.addEventListener('change', event => event.stopImmediatePropagation(), { capture: true, once: true });
        picker.dispatchEvent(new env.win.Event('change', { bubbles: true }));
    } else doc.getElementById('map')!.style.zIndex = maptype === 'LL' ? '3' : '2';
};
// The owner reconciles one task after MapChange; observer records arrive in a microtask.
const nativeSettled = async (env: ReturnType<typeof setup>) => { await Promise.resolve(); await new Promise<void>(resolve => { env.win.setTimeout(resolve, 0); }); };
const rows = (doc: Document) => ['slope', 'sentinel', 'snotel'].map(id => {
    const row = doc.querySelector<HTMLElement>(`[data-layer="${id}"]`)!, checkbox = row.querySelector('input')!;
    return { id, checked: checkbox.checked, disabled: checkbox.disabled, status: row.dataset.status };
});

test('native Stats follows its Leaflet map, closes on the map’s Escape and drops the zoom of a covered map', async () => {
    const env = setup(), doc = env.win.document, page = env.win as unknown as NativePage & { mapsPlaceholder: { getZoom(): number } }, map = doc.getElementById('map')!;
    const zoom = () => doc.querySelector('.bpb-map-stats strong')!.textContent, note = () => doc.querySelector('.bpb-map-stats p')!.textContent;
    const escape = (target: Element) => { const event = new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }); target.dispatchEvent(event); return event.defaultPrevented; };
    const open = () => { doc.querySelector<HTMLButtonElement>('.bpb-map-location-stats')!.click(); };
    page.maptype = 'LL';
    try {
        const listeners = () => env.events.get('zoom')?.size ?? 0;
        assert.equal(listeners(), 0); open(); assert.equal(listeners(), 1); assert.equal(zoom(), '17.00');
        assert.deepEqual([stat(env, 'renderer'), stat(env, 'source'), stat(env, 'status')], ['Leaflet', 'AWS Terrain Tiles', 'Off']);
        page.mapsPlaceholder.getZoom = () => 10.5; for (const handler of env.events.get('zoom')!) handler({ target: map });
        await frames(env); assert.equal(zoom(), '10.50');
        assert.equal(env.request(), undefined, 'zoom readings look up no stations');
        doc.querySelector<HTMLInputElement>('[data-layer="slope"] input')!.click(); await frames(env);
        assert.equal(stat(env, 'status'), 'Active · 60%');
        env.send({ type: 'preferences', snotel: true, slopeSource: 'usgs' }); await frames(env); assert.equal(stat(env, 'source'), 'USGS 3DEP');
        nativeSwitch(env, 'GG', 'picker'); await nativeSettled(env); await frames(env);
        assert.equal(zoom(), '—'); assert.equal(stat(env, 'renderer'), 'Google Maps'); assert.equal(note(), 'Slope unavailable on this map');
        nativeSwitch(env, 'BB', 'picker'); await nativeSettled(env); await frames(env); assert.equal(stat(env, 'renderer'), 'Bing Maps', 'a direct switch between covering maps renames the renderer');
        nativeSwitch(env, 'LL', 'picker'); await nativeSettled(env); await frames(env); assert.equal(zoom(), '10.50');
        assert.equal(escape(doc.body), false, 'Escape elsewhere on the page is not this map’s'); assert.ok(doc.querySelector('.bpb-map-stats'));
        assert.equal(escape(map), true); assert.equal(doc.querySelector('.bpb-map-stats'), null); assert.equal(listeners(), 0);
        assert.equal(escape(map), false, 'the next press is free for the page');
    } finally { env.close(); }
});

test('native Stats names MapLibre only while a vector basemap is what Leaflet shows', async () => {
    const env = setup(), page = env.win as unknown as { mapsPlaceholder: { eachLayer(callback: (layer: object) => void): void } };
    const layers: { options: { bpbVector?: boolean }; painted?: object | null }[] = [{ options: {} }];
    page.mapsPlaceholder.eachLayer = callback => layers.forEach(callback);
    const changed = async (type: string) => { for (const handler of env.events.get(type) ?? []) handler({ target: page.mapsPlaceholder }); await frames(env); };
    try {
        openStats(env).click(); assert.equal(stat(env, 'renderer'), 'Leaflet');
        const vector: typeof layers[number] = { options: { bpbVector: true }, painted: null };
        layers.push(vector); await changed('layeradd');
        assert.equal(stat(env, 'renderer'), 'Leaflet', 'Leaflet tiles stay on screen until the first vector frame');
        vector.painted = {}; layers.shift(); await changed('layerremove');
        assert.equal(stat(env, 'renderer'), 'Leaflet + MapLibre');
        layers.splice(0, 1, { options: {} }); await changed('layeradd');
        assert.equal(stat(env, 'renderer'), 'Leaflet');
    } finally { env.close(); }
});

for (const how of ['picker', 'restack'] as const) test(`Google or Bing basemaps hold overlays instead of drawing them unseen (${how})`, async () => {
    const env = setup(), doc = env.win.document, page = env.win as unknown as NativePage;
    page.maptype = 'LL';
    try {
        for (const id of ['slope', 'land']) doc.querySelector<HTMLInputElement>(`[data-layer="${id}"] input`)!.click();
        env.toggle(); env.send({ type: 'stations', requestId: env.request()!.requestId, stations: [station] });
        assert.equal(env.popups.length, 1, 'SNOTEL markers draw on the Leaflet basemap');
        env.removed.length = 0; env.messages.length = 0;
        nativeSwitch(env, 'GG', how); await nativeSettled(env);
        assert.deepEqual(env.removed.map(layer => (layer as { id?: string }).id).filter(Boolean).sort(), ['land', 'slope'], 'slope and land leave the hidden Leaflet map');
        assert.ok(env.removed.some(layer => !(layer as { id?: string }).id), 'SNOTEL markers leave it too');
        const note = doc.querySelector<HTMLElement>('.bpb-layers-note')!;
        assert.equal(note.hidden, false); assert.match(note.textContent!, /Google or Bing/);
        assert.deepEqual(rows(doc).map(row => [row.id, row.checked, row.disabled, row.status]),
            [['slope', true, true, 'basemap'], ['sentinel', false, true, 'basemap'], ['snotel', true, true, 'basemap']],
            'choices stay visible but cannot be changed while no overlay can draw');
        assert.match(doc.querySelector('.bpb-layers-trigger')!.getAttribute('aria-label')!, /unavailable on this basemap/);
        nativeSwitch(env, 'BB', how); await nativeSettled(env);
        assert.equal(note.hidden, false, 'Bing holds overlays too');
        const painted = env.rasterPaints.length;
        nativeSwitch(env, 'LL', how); await nativeSettled(env);
        assert.equal(note.hidden, true);
        assert.deepEqual([...new Set(env.rasterPaints.slice(painted).map(([id]) => id))].sort(), ['land', 'slope'], 'overlays resume on the Leaflet basemap');
        assert.deepEqual(rows(doc).map(row => [row.id, row.checked, row.disabled]), [['slope', true, false], ['sentinel', false, false], ['snotel', true, false]]);
    } finally { env.close(); }
});

// Turns Strava on in 2D and answers its first tile as the worker would.
const answerStrava = async (env: ReturnType<typeof setup>, reply: object) => {
    env.win.document.querySelector<HTMLInputElement>('[data-layer="strava"] input')!.click();
    env.rasterLayers.find(layer => layer.id === 'strava')!.createTile({ x: 5250, y: 11500, z: 15 }, () => {});
    const request = () => env.messages.find(message => message.type === 'stravaTile') as unknown as { message: { requestId: string } } | undefined;
    await waitFor({ window: env.win }, request);
    env.send({ type: 'stravaTileReply', requestId: request()!.message.requestId, reply });
};
test('a Strava limit that ends with nothing missing leaves no error behind', async () => {
    const env = setup(), doc = env.win.document, retryAt = Date.now() + 1500, text = () => stravaRow(env).text();
    const asked = () => env.messages.filter(message => message.type === 'stravaTile') as unknown as { message: { requestId: string; sport: string } }[];
    const winter = () => doc.querySelector<HTMLInputElement>('[data-overlay="strava"] [aria-label="Winter"]')!;
    const failed = () => /Didn’t load/.test(winter().closest('.bpb-layers-land-type')!.textContent!);
    try {
        await answerStrava(env, { ok: true, image: '' }); await waitFor({ window: env.win }, () => !/Loading/.test(text())); winter().click();
        const second = () => asked().find(({ message }) => message.sport === 'winter');
        await waitFor({ window: env.win }, second);
        env.send({ type: 'stravaTileReply', requestId: second()!.message.requestId, reply: { ok: false, code: 'rate-limit', retryAt } });
        await waitFor({ window: env.win }, () => /Retry after/.test(text()) && failed());
        winter().click(); await waitFor({ window: env.win }, () => !failed()); assert.match(text(), /Retry after/);
        await waitFor({ window: env.win }, () => Date.now() > retryAt && !/Retry after/.test(text()));
        assert.doesNotMatch(text(), /unavailable|couldn’t/); assert.equal(stravaRow(env).action.hidden, true);
    } finally { env.close(); }
});
test('a Strava limit outlives a basemap that hides the overlay', async () => {
    const env = setup(), page = env.win as unknown as NativePage, retryAt = Date.now() + 600000;
    page.maptype = 'LL';
    try {
        await answerStrava(env, { ok: false, code: 'rate-limit', retryAt });
        const panel = () => env.win.document.querySelector('.bpb-layers-panel')!.textContent!;
        await waitFor({ window: env.win }, () => /Retry after/.test(panel()));
        nativeSwitch(env, 'GG', 'picker'); await nativeSettled(env);
        nativeSwitch(env, 'LL', 'picker'); await nativeSettled(env);
        assert.match(panel(), /Retry after/, 'the pause is still shown');
        assert.equal(env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot.cooldowns.strava, retryAt);
    } finally { env.close(); }
});

for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} Strava sports save and travel in validated renderer snapshots`, () => {
    const env = setup(terrain, { preferences: false }), doc = env.win.document;
    const latest = (type: string) => env.messages.filter(message => message.type === type).at(-1)! as unknown as { preferences: { stravaSports: string[] }; snapshot: { stravaSports: string[] } };
    const click = (name: string) => doc.querySelector<HTMLElement>(`[data-overlay="strava"] [aria-label="${name}"]`)!.click();
    try {
        env.send({ type: 'preferences', snotel: true, layersOff: [], preferences: { stravaSports: ['winter', '../x'], strava: 35 } });
        doc.querySelector<HTMLElement>('[data-layer="strava"] input')!.click();
        assert.equal(doc.querySelector<HTMLInputElement>('[data-overlay="strava"] [aria-label="Winter"]')!.checked, true);
        click('Foot'); assert.deepEqual(latest('save').preferences.stravaSports, ['run', 'winter']);
        assert.deepEqual(latest('handoffState').snapshot.stravaSports, ['run', 'winter']);
        click('Show only cycling sports'); assert.deepEqual(latest('handoffState').snapshot.stravaSports, ['ride']);
        const saves = env.messages.filter(message => message.type === 'save').length;
        click('Show only cycling sports'); assert.equal(env.messages.filter(message => message.type === 'save').length, saves, 'the same choice is not saved again');
        click('Cycling'); assert.deepEqual(latest('save').preferences.stravaSports, []);
        assert.match(doc.querySelector('[data-overlay="strava"] .bpb-layers-feedback')!.textContent!, /Select a sport/);
        env.send({ type: 'preferences', snotel: true, layersOff: [], preferences: { stravaSports: ['water'] } });
        assert.equal(doc.querySelector<HTMLInputElement>('[data-overlay="strava"] [aria-label="Water"]')!.checked, false, 'late saved preferences cannot overwrite a new choice');
    } finally { env.close(); }
});
for (const terrain of [false, true]) for (const id of ['strava', 'cell']) test(`${terrain ? '3D' : 'native'} turning the experimental switch off takes ${id} off the map and out of the menu`, async () => {
    const env = setup(terrain), doc = env.win.document, row = doc.querySelector<HTMLElement>(`[data-layer="${id}"]`)!;
    const drawn = () => (env.messages.filter(message => message.type === 'layers').at(-1) as unknown as { snapshot?: { state: Record<string, { enabled: boolean }> } } | undefined)?.snapshot?.state[id]!.enabled;
    try {
        assert.equal(row.parentElement!.hidden, false); row.querySelector<HTMLElement>('input')!.click();
        const choice = id === 'strava' ? 'Show only winter sports' : 'Only Verizon';
        doc.querySelector<HTMLElement>(`[data-overlay="${id}"] [aria-label="${choice}"]`)!.click();
        if (terrain) await waitFor({ window: env.win }, () => drawn() === true);
        env.send({ type: 'preferences', snotel: true, layersOff: [id], slopeSource: 'aws' });
        assert.equal(row.parentElement!.hidden, true); assert.equal(doc.querySelector<HTMLElement>(`[data-overlay="${id}"]`)!.hidden, true);
        if (terrain) await waitFor({ window: env.win }, () => drawn() === false); else assert.ok(env.removed.some(layer => (layer as { id?: string }).id === id));
        env.send({ type: 'preferences', snotel: true, layersOff: [], slopeSource: 'aws' });
        assert.equal(row.parentElement!.hidden, false); assert.equal(row.querySelector('input')!.checked, false, 'it comes back off');
        if (terrain) {
            // The 3D bridge drops these layers with the page, so the same choice is sent again.
            row.querySelector<HTMLElement>('input')!.click(); await waitFor({ window: env.win }, () => drawn() === true);
            env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide', { persisted: true })); env.messages.length = 0;
            env.win.dispatchEvent(new env.win.PageTransitionEvent('pageshow', { persisted: true }));
            env.send({ type: 'preferences', snotel: true, layersOff: [], slopeSource: 'aws' });
            await waitFor({ window: env.win }, () => drawn() === true);
        }
        if (id === 'strava') assert.equal(doc.querySelector<HTMLInputElement>('[data-overlay="strava"] [aria-label="Winter"]')!.checked, true, 'the sports are kept');
        else assert.deepEqual([...doc.querySelectorAll<HTMLInputElement>('[data-overlay="cell"] [data-carrier] input')].map(box => box.checked), [false, false, true], 'the carriers are kept');
    } finally { env.close(); }
});

for (const id of ['strava', 'cell']) for (const on of [true, false]) test(`a handed-over ${id} overlay waits for the switch, then ${on ? 'draws' : 'stays away'}`, () => {
    const env = setup(false, { preferences: false }), doc = env.win.document, drawn = () => env.rasterLayers.some(layer => layer.id === id);
    try {
        env.send({ type: 'handoff', snapshot: { revision: 1, state: { [id]: { enabled: true, opacity: 60 } }, stravaSports: ['winter'] } });
        assert.equal(drawn(), false, 'nothing is drawn before the switch is known');
        env.send({ type: 'preferences', snotel: true, layersOff: on ? [] : [id], slopeSource: 'aws' });
        assert.equal(drawn(), on); const row = doc.querySelector<HTMLElement>(`[data-layer="${id}"]`)!;
        assert.equal(row.parentElement!.hidden, !on); assert.equal(row.querySelector('input')!.checked, on);
        if (on) assert.equal(doc.querySelector<HTMLInputElement>('[data-overlay="strava"] [aria-label="Winter"]')!.checked, true);
        const inspected = () => inspectionContext(doc as unknown as Document, { longitude: -121.76, latitude: 46.85, x: 100, y: 100 })?.state[id]!.enabled;
        assert.equal(inspected(), on);
        // A cached page keeps the choice but neither draws nor reads it until the switch is read again.
        const restore = (type: string) => env.win.dispatchEvent(new env.win.PageTransitionEvent(type, { persisted: true }));
        restore('pagehide'); env.rasterLayers.length = 0; restore('pageshow');
        assert.equal(drawn(), false); assert.equal(row.querySelector('input')!.checked, on); assert.equal(inspected(), false);
        env.send({ type: 'preferences', snotel: true, layersOff: on ? [] : [id], slopeSource: 'aws' });
        assert.equal(drawn(), on); assert.equal(inspected(), on);
    } finally { env.close(); }
});
const stravaRow = (env: ReturnType<typeof setup>) => {
    const doc = env.win.document, action = doc.querySelector<HTMLButtonElement>('[data-overlay="strava"] .bpb-layers-retry')!;
    return { action, text: () => doc.querySelector('[data-overlay="strava"] .bpb-layers-feedback')!.textContent!, status: () => doc.querySelector('[data-layer="strava"] .bpb-layers-row-status')!.textContent };
};
test('a private window gets no action for Strava, because none can help', async () => {
    const env = setup();
    try {
        await answerStrava(env, { ok: false, code: 'strava-private-window' });
        const { action, text } = stravaRow(env);
        await waitFor({ window: env.win }, () => text().includes('Not available in private windows.'));
        assert.equal(action.hidden, true);
    } finally { env.close(); }
});
test('Strava opens its own heatmap page instead of retrying, and loads once the user comes back', async () => {
    const env = setup(), doc = env.win.document, opened: unknown[][] = [];
    let hidden = false;
    Object.defineProperty(doc, 'hidden', { configurable: true, get: () => hidden });
    doc.hasFocus = () => true;
    env.win.open = ((...args: unknown[]) => { opened.push(args); return null; }) as typeof env.win.open;
    const visit = (value: boolean) => { hidden = value; doc.dispatchEvent(new env.win.Event('visibilitychange')); };
    try {
        await answerStrava(env, { ok: false, code: 'strava-sign-in-required' });
        const { action, text, status } = stravaRow(env), loading = () => /Loading Strava activity/.test(text());
        await waitFor({ window: env.win }, () => action.textContent === 'Open Strava');
        assert.equal(action.hidden, false); assert.equal(status(), 'Needs Strava'); assert.match(text(), /Open Strava’s heatmap page/);
        assert.equal(action.getAttribute('aria-label'), 'Open Strava’s heatmap page. Opens in a new tab.');
        action.click();
        assert.deepEqual(opened, [['https://www.strava.com/maps/global-heatmap', '_blank', 'noopener,noreferrer']]);
        assert.equal(loading(), false, 'opening the page is not a retry');
        // Focus moving into the 3D frame, or a stray focus event, is not a return.
        env.win.dispatchEvent(new env.win.Event('blur')); await new Promise(resolve => setTimeout(resolve, 10)); env.win.dispatchEvent(new env.win.Event('focus'));
        assert.equal(loading(), false);
        visit(true); assert.equal(loading(), false, 'nothing loads while the page is away'); visit(false);
        assert.equal(loading(), true, 'coming back reloads without a click');
        assert.equal(action.textContent, 'Open Strava'); assert.equal(action.getAttribute('aria-disabled'), 'true');
    } finally { env.close(); }
});
for (const on of [true, false]) test(`Strava ${on ? 'reloads' : 'stays off'} when another window gives focus back`, async () => {
    const env = setup(), doc = env.win.document; let focused = true;
    doc.hasFocus = () => focused;
    const leaveAndReturn = async () => {
        focused = false; env.win.dispatchEvent(new env.win.Event('blur')); await new Promise(resolve => setTimeout(resolve, 10));
        focused = true; env.win.dispatchEvent(new env.win.Event('focus'));
    };
    try {
        await answerStrava(env, { ok: false, code: 'strava-sign-in-required' });
        const { action, text } = stravaRow(env), toggle = doc.querySelector<HTMLInputElement>('[data-layer="strava"] input')!;
        await waitFor({ window: env.win }, () => action.textContent === 'Open Strava');
        if (!on) toggle.click();
        const paints = env.rasterPaints.length; await leaveAndReturn();
        assert.match(text(), on ? /Loading Strava activity/ : /Turn on to show/); if (!on) assert.equal(env.rasterPaints.length, paints);
    } finally { env.close(); }
});

test('a regional basemap that replaces the map rebinds overlays to the new map and holds them off its projection', async () => {
    const env = setup(), doc = env.win.document, page = env.win as unknown as NativePage;
    const mercator = {}; page.L.CRS = { EPSG3857: mercator }; page.maptype = 'LL';
    const original = page.mapsPlaceholder;
    try {
        doc.querySelector<HTMLInputElement>('[data-layer="slope"] input')!.click();
        assert.equal(original.__bpbOverlayOwner, env.win);
        // A slope tile still loading when the map goes: cancelling it repaints the panel.
        env.rasterLayers.find(layer => layer.id === 'slope')!.createTile({ x: 5250, y: 11500, z: 15 }, () => {});
        // `map.off(); map.remove()` strips 'unload' first; discovery reports the removal.
        // A removed Leaflet map has no panes left to measure.
        const getBounds = original.getBounds;
        original.getBounds = () => { throw new TypeError("Cannot read properties of undefined (reading '_leaflet_pos')"); };
        env.win.dispatchEvent(new env.win.CustomEvent('bpb-map-removed', { detail: { map: original } }));
        assert.equal(env.events.get('moveend')!.size, 0, 'the removed map is released');
        const replacement = (crs: object) => { const map: typeof original = { ...original, getBounds, options: { crs } }; delete map.__bpbOverlayOwner; delete map.__bpbOverlayRemoved; return map; };
        const regional = replacement({});
        page.mapsPlaceholder = regional;
        await waitFor({ window: env.win }, () => regional.__bpbOverlayOwner === env.win, 2000);
        assert.equal(env.events.get('moveend')!.size, 1, 'exactly one adapter follows the replacement map');
        const note = doc.querySelector<HTMLElement>('.bpb-layers-note')!;
        assert.equal(note.hidden, false); assert.match(note.textContent!, /regional basemap/);
        assert.equal(doc.querySelectorAll('.bpb-map-layers').length, 1);
        env.win.dispatchEvent(new env.win.CustomEvent('bpb-map-removed', { detail: { map: regional } }));
        const standard = replacement(mercator);
        page.mapsPlaceholder = standard; const painted = env.rasterPaints.length;
        await waitFor({ window: env.win }, () => standard.__bpbOverlayOwner === env.win, 2000);
        assert.equal(note.hidden, true);
        assert.deepEqual([...new Set(env.rasterPaints.slice(painted).map(([id]) => id))], ['slope'], 'the chosen overlay returns on the standard map');
    } finally { env.close(); }
});

const slopeText = (doc: Document) => doc.querySelector('[data-overlay="slope"]')!.textContent!;
const openSlope = (doc: Document) => { doc.querySelector<HTMLElement>('.bpb-layers-trigger')!.click(); doc.querySelector<HTMLElement>('[data-layer="slope"] .bpb-layers-disclosure')!.click(); };
test('the confirmed slope source drives an edited native map and never a guess', () => {
    const env = setup(false, { preferences: false }), doc = env.win.document as unknown as Document;
    const mounted = () => env.rasterLayers.filter(layer => layer.id === 'slope').length;
    const prefer = (detail: object) => env.send({ type: 'preferences', snotel: true, mapSettingsUrl: 'chrome-extension://bpb/options/options.html#map-chart-map', ...detail });
    try {
        prefer({ slopeSource: null });
        doc.querySelector<HTMLInputElement>('[data-layer="slope"] input')!.click(); openSlope(doc);
        assert.equal(mounted(), 0, 'an unread source holds the layer');
        prefer({ slopeSource: 'mapterhorn', slopeSourceFailed: true });
        assert.equal(mounted(), 0); assert.match(slopeText(doc), /Couldn’t read your slope source/);
        const retry = doc.querySelector<HTMLButtonElement>('[data-overlay="slope"] .bpb-layers-retry')!; assert.equal(retry.hidden, false);
        retry.click();
        assert.deepEqual(env.messages.filter(message => message.type === 'slopeSource').map(message => Object.keys(message).sort()), [['__bpbMapLayers', 'dir', 'type']], 'the page asks for a read and names no source');
        prefer({ slopeSource: 'usgs' });
        assert.equal(mounted(), 1);
        assert.equal(doc.querySelector('.bpb-slope-provider [data-shown="true"]')!.textContent, 'USGS 3DEP');
        const link = doc.querySelector<HTMLAnchorElement>('a[data-bpb-map-settings]')!; assert.equal(link.href, 'chrome-extension://bpb/options/options.html#map-chart-map');
        const state = () => env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot;
        const slider = doc.querySelector<HTMLInputElement>('[aria-label="Slope angle opacity"]')!; slider.value = '35'; slider.dispatchEvent(new env.win.Event('input') as unknown as Event);
        prefer({ slopeSource: 'aws' });
        assert.equal(mounted(), 2, 'a map with local edits still follows the setting');
        assert.equal(state().state.slope.opacity, 35); assert.equal(state().state.slope.enabled, true);
        assert.doesNotMatch(JSON.stringify(env.messages.filter(message => message.type === 'handoffState').at(-1)), /slopeSource/, 'a handoff carries no source');
        env.send({ type: 'mapSettings', ok: false });
        assert.match(slopeText(doc), /Open Settings → Map & GPX chart → Map controls/);
        env.send({ type: 'mapSettings', ok: true }); assert.doesNotMatch(slopeText(doc), /Couldn’t open/);
    } finally { env.close(); }
});
test('3D opens Strava’s page and reloads in the frame when the user comes back', () => {
    const env = setup(true), doc = env.win.document, opened: unknown[] = [];
    let hidden = false; Object.defineProperty(doc, 'hidden', { configurable: true, get: () => hidden });
    env.win.open = ((url: string) => { opened.push(url); return null; }) as typeof env.win.open;
    const retries = () => env.messages.filter(message => message.type === 'layerAction' && message.id === 'strava' && message.action === 'retry').length;
    try {
        doc.querySelector<HTMLInputElement>('[data-layer="strava"] input')!.click();
        const { revision } = env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot;
        env.send({ type: 'layerStatus', id: 'strava', revision, error: true, retry: true, stravaPage: true, message: 'Open Strava’s heatmap page.' }, '__bpbTerrain');
        const { action } = stravaRow(env); assert.equal(action.textContent, 'Open Strava'); action.click();
        assert.deepEqual(opened, ['https://www.strava.com/maps/global-heatmap']); assert.equal(retries(), 0);
        for (hidden of [true, false]) doc.dispatchEvent(new env.win.Event('visibilitychange'));
        assert.equal(retries(), 1); assert.equal(action.getAttribute('aria-disabled'), 'true');
    } finally { env.close(); }
});

test('3D slope feedback from the previous source is ignored and each limit stays with its provider', () => {
    const env = setup(true), doc = env.win.document as unknown as Document, deadline = Date.now() + 120000;
    const snapshot = () => env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot;
    const status = (detail: object) => env.send({ type: 'layerStatus', id: 'slope', revision: snapshot().revision, ...detail }, '__bpbTerrain');
    try {
        doc.querySelector<HTMLInputElement>('[data-layer="slope"] input')!.click(); openSlope(doc);
        status({ slopeSource: 'usgs', error: true, retry: true, message: 'USGS 3DEP couldn’t load. Try again.' });
        assert.doesNotMatch(slopeText(doc), /couldn’t load/);
        status({ slopeSource: 'aws', error: true, retry: true, retryAt: deadline, providerCooldowns: { aws: deadline } });
        assert.match(slopeText(doc), /AWS Terrain Tiles is busy\. Retry after/); assert.deepEqual(snapshot().slopeCooldowns, { aws: deadline });
        env.send({ type: 'preferences', snotel: true, slopeSource: 'usgs' });
        assert.doesNotMatch(slopeText(doc), /busy/); assert.equal(snapshot().cooldowns.slope, 0); assert.deepEqual(snapshot().slopeCooldowns, { aws: deadline });
        env.send({ type: 'preferences', snotel: true, slopeSource: 'aws' });
        assert.match(slopeText(doc), /AWS Terrain Tiles is busy/); assert.equal(snapshot().cooldowns.slope, deadline);
        // The frame reads the setting itself, so its own failure must show too.
        env.send({ type: 'preferences', snotel: true, slopeSource: 'usgs' });
        status({ slopeSource: null, error: true, retry: true, message: 'Couldn’t read your slope source. Try again.' });
        assert.match(slopeText(doc), /Couldn’t read your slope source/);
    } finally { env.close(); }
});

test('a late full-screen slope deadline blocks the mounted grid without replacing local choices', async () => {
    const env = setup(), retryAt = Date.now()+120000;
    try {
        env.win.document.querySelector('[data-layer="slope"] input')!.click();
        const layer = env.rasterLayers.find(item => item.id === 'slope')!;
        const before = env.messages.filter(item => item.type === 'handoffState').at(-1)!.snapshot;
        for (const deadline of [retryAt, retryAt-10000]) {
            env.send({type:'handoff',snapshot:{revision:1,state:{slope:{enabled:false,opacity:10}},slopeCooldowns:{aws:deadline}}});
        }
        const after = env.messages.filter(item => item.type === 'handoffState').at(-1)!.snapshot;
        assert.equal(after.cooldowns.slope,retryAt);
        assert.deepEqual(after.state.slope,before.state.slope);
        assert.equal(after.state.slope.enabled,true);
        await new Promise<void>((resolve,reject) => layer.createTile({z:12,x:675,y:1421},(error?: {retryAt?:number}) => {
            if (error?.retryAt === retryAt) resolve();
            else reject(new Error('Mounted slope layer ignored deadline'));
        }));
    } finally { env.close(); }
});

const PEAK_BODY = '<iframe id="Gmap"></iframe><a href="/map/BigMap.aspx?t=P&d=2296&cy=46.851731&cx=-121.760395&z=14">Full Screen Map</a><div id="map"></div>';
async function avalancheOwner(view = [-124, 49.5, -122, 50.5], place = {}, native = async () => new Response('', { status: 503 })) {
    const now = Date.now(), requests: string[] = [], drawn: { features: unknown[] }[] = [];
    const data = canadianFixture([{ id: 'coast', title: 'Garibaldi', box: [-124, 49, -122, 51] }], now);
    const us = usCollection(currentUSFixture({ name: 'West Slopes South' }, 1, zoneBox(-122.2, 46.4, -121.2, 47.2)));
    let fail = ''; // part of a provider's host
    // The owner binds the page's fetch when it installs.
    const env = setup(false, { ...place, fetchImpl: (async (input: string) => {
        requests.push(String(input)); const url = new URL(input);
        if (url.host === 'www.peakbagger.com') return native();
        if (fail && url.host.endsWith(fail)) return new Response('{}', { status: fail === '.org' ? 429 : 503, headers: { 'retry-after': '600' } });
        return new Response(JSON.stringify(url.host.endsWith('.org') ? us : data[url.pathname.split('/').at(-1) as 'areas']), { headers: { 'content-type': 'application/json' } });
    }) as typeof fetch }), doc = env.win.document;
    const page = env.win as unknown as { mapsPlaceholder: Record<string, unknown>; L: Record<string, unknown> };
    page.L.geoJSON = (collection: { features: unknown[] }) => { drawn.push(collection); return { on() {}, setStyle() {}, addTo() {} }; };
    page.mapsPlaceholder.getZoom = () => 9; page.mapsPlaceholder.getCenter = () => ({ lat: (view[1] + view[3]) / 2, lng: (view[0] + view[2]) / 2 });
    env.view(view);
    const row = doc.querySelector('[data-layer="avalanche"]')!, input = row.querySelector<HTMLInputElement>('input')!;
    return { ...env, view(next: number[]) { view = next; env.view(next); }, doc, requests, drawn, row, input, fail(value: string) { fail = value; }, detail: () => doc.querySelector('[data-overlay="avalanche"]')!,
        inspect: (longitude: number, latitude: number) => inspectionContext(doc as unknown as Document, { longitude, latitude, x: 100, y: 100 })?.avalanche?.peek({ longitude, latitude, x: 100, y: 100 }) };
}
test('avalanche zones load only when turned on, and the row, drawing and point lookup agree', async () => {
    const env = await avalancheOwner();
    try {
        assert.equal(env.requests.length, 0); assert.equal(env.row.querySelector<HTMLElement>('.bpb-layers-value')!.hidden, true);
        env.input.click(); assert.match(env.row.textContent!, /Loading/); assert.equal(env.inspect(-123, 50), null, 'the menu waits for the first answer');
        await waitFor({ window: env.win }, () => env.drawn.at(-1)?.features.length === 2);
        assert.equal(env.requests.length, 4); assert.ok(env.requests.every(url => !new URL(url).search), 'no request carries the view');
        assert.equal(env.row.querySelector('.bpb-layers-value-number')!.textContent, '3 Considerable');
        assert.match(env.detail().textContent!, /Map center: 3\sConsiderable until .+\./);
        const link = env.detail().querySelector<HTMLAnchorElement>('.bpb-layers-place-links a')!; assert.equal(link.textContent, 'Garibaldi forecast'); assert.match(link.href, /^https:\/\/avalanche\.ca\/en\/forecasts\//);
        assert.match(env.row.querySelector('.bpb-layers-disclosure')!.getAttribute('aria-label')!, /40 percent\. Map center: 3 Considerable$/);
        assert.equal(env.inspect(-123, 50)!.links[0].name, 'Garibaldi'); assert.equal(env.inspect(-110, 52)!.message, 'No avalanche forecast zone here');
        env.input.click(); assert.equal(env.inspect(-123, 50), undefined, 'an off layer answers nothing'); assert.equal(env.requests.length, 4);
    } finally { env.close(); }
});
test('a Peak page rates its summit wherever the map has moved', async () => {
    const env = await avalancheOwner([-124, 49.5, -122, 50.5], { body: PEAK_BODY });
    try {
        env.input.click(); await waitFor({ window: env.win }, () => env.drawn.at(-1)?.features.length === 2);
        assert.equal(env.row.querySelector('.bpb-layers-value')!.textContent, 'Summit:3 Considerable'); assert.equal(env.detail().querySelector('.bpb-layers-place-links a')!.textContent, 'West Slopes South forecast');
        assert.match(env.row.querySelector('.bpb-layers-disclosure')!.getAttribute('aria-label')!, /\. Summit: 3 Considerable$/);
        env.view([-124, 53, -122, 54]); assert.equal(env.row.querySelector('.bpb-layers-value')!.textContent, 'Summit:3 Considerable', 'panning does not change the rated place');
        assert.ok(env.detail().querySelector('.bpb-layers-feedback[data-empty]'), 'nothing to report takes no space'); assert.equal(env.requests.length, 4);
    } finally { env.close(); }
});
test('an ascent and a Full Screen map look up their summit when the layer is turned on', async () => {
    const [ascent, peak] = await Promise.all(['climber-ascent', 'peak-rainier'].map(name => readFile(new URL(`../fixtures/pages/${name}.html`, import.meta.url), 'utf8')));
    for (const [url, body] of [['https://www.peakbagger.com/climber/ascent.aspx?aid=7654321', ascent.match(/<body[^>]*>([\s\S]*)<\/body>/)![1]], ['https://www.peakbagger.com/map/BigMap.aspx?t=P&d=2296', '']]) {
        let release = () => {}; const held = new Promise<void>(resolve => { release = resolve; });
        const env = await avalancheOwner([-124, 49.5, -122, 50.5], { url, body: `${body}<div id="map"></div>` }, async () => { await held; return new Response(peak, { headers: { 'content-type': 'text/html' } }); });
        const value = () => env.row.querySelector('.bpb-layers-value')!.textContent, place = () => env.detail().querySelector('.bpb-layers-place p')!.textContent;
        const native = () => env.requests.filter(request => request.includes('peakbagger.com'));
        try {
            assert.deepEqual(native(), []); env.input.click(); await waitFor({ window: env.win }, () => env.drawn.at(-1)?.features.length === 2);
            assert.equal(place(), 'Summit: loading…'); assert.equal((env.row as HTMLElement).dataset.status, 'loading');
            release(); await waitFor({ window: env.win }, () => /^Summit: 3/.test(place() ?? '')); assert.equal(value(), 'Summit:3 Considerable');
            env.view([-124, 53, -122, 54]); env.input.click(); env.input.click(); assert.equal(value(), 'Summit:3 Considerable');
            assert.deepEqual(native(), ['https://www.peakbagger.com/peak.aspx?pid=2296'], 'one native read');
        } finally { release(); env.close(); }
    }
});
test('Retry asks for the summit’s forecast while the map shows another country', async () => {
    const down = await avalancheOwner([-124, 53, -122, 54], { body: PEAK_BODY });
    try {
        down.fail('avalanche.org'); down.input.click(); await waitFor({ window: down.win }, () => /Partly loaded/.test(down.row.textContent!));
        assert.match(down.detail().textContent!, /Summit: forecast unavailable\..+Couldn’t load US forecasts\./);
        down.doc.querySelector<HTMLButtonElement>('.bpb-layers-trigger')!.click(); down.fail('');
        down.detail().querySelector<HTMLButtonElement>('.bpb-layers-retry')!.click(); await waitFor({ window: down.win }, () => /Summit:3 Considerable/.test(down.row.textContent!));
        assert.equal(down.requests.length, 5, 'only the provider that failed is asked again');
    } finally { down.close(); }
});
test('US zones work like Canadian ones, and a busy US feed leaves Canada alone', async () => {
    const env = await avalancheOwner([-122, 46.5, -121, 47]);
    try {
        env.input.click(); await waitFor({ window: env.win }, () => env.drawn.at(-1)?.features.length === 2);
        assert.equal(env.row.querySelector('.bpb-layers-value-number')!.textContent, '3 Considerable');
        assert.equal(env.inspect(-121.7, 46.8)!.links[0].href, 'https://nwac.us/forecasts/avalanche/stevens-pass');
    } finally { env.close(); }
    const busy = await avalancheOwner([-122, 46.5, -121, 47]);
    try {
        busy.fail('.org'); busy.input.click(); await waitFor({ window: busy.win }, () => /Service busy/.test(busy.row.textContent!) && busy.drawn.length === 1);
        assert.equal(busy.inspect(-121.7, 46.8)!.links[0].href, 'https://avalanche.org/');
        const saved = busy.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot as unknown as { forecastCooldowns: Record<string, number> };
        assert.deepEqual(Object.keys(saved.forecastCooldowns), ['us'], 'only the busy provider’s deadline travels');
        // A view across the border keeps Canada's rating beside the US trouble.
        busy.view([-124, 48.6, -122, 49.8]); assert.match(busy.row.textContent!, /3 Considerable.*Service busy/);
        assert.match(busy.detail().textContent!, /Map center: 3\sConsiderable until .+Couldn’t load US forecasts\. Avalanche\.org is busy until /);
        busy.view([-124, 49.5, -122, 50.5]); assert.equal((busy.row as HTMLElement).dataset.status, '', 'no US trouble is reported over British Columbia');
        const next = await avalancheOwner();
        try {
            next.send({ type: 'handoff', snapshot: { revision: 1, state: { avalanche: { enabled: true, opacity: 40 } }, forecastCooldowns: saved.forecastCooldowns } });
            await waitFor({ window: next.win }, () => next.drawn.length === 1);
            assert.ok(next.requests.length === 3 && next.requests.every(url => url.includes('avalanche.ca')), 'the next page waits for the US and still loads Canada');
        } finally { next.close(); }
    } finally { busy.close(); }
});
test('a failed avalanche load offers Retry, which recovers', async () => {
    const env = await avalancheOwner();
    try {
        env.fail('.ca'); env.input.click(); await waitFor({ window: env.win }, () => /Couldn’t load/.test(env.row.textContent!));
        env.doc.querySelector<HTMLButtonElement>('.bpb-layers-trigger')!.click();
        const retry = env.detail().querySelector<HTMLButtonElement>('.bpb-layers-retry')!; assert.equal(retry.hidden, false);
        env.fail(''); retry.click(); await waitFor({ window: env.win }, () => env.drawn.at(-1)?.features.length === 2); assert.match(env.row.textContent!, /3 Considerable/);
    } finally { env.close(); }
});
test('3D draws the same forecasts and answers right-clicks, without asking for them again', async () => {
    const env = await avalancheOwner();
    try {
        env.input.click(); await waitFor({ window: env.win }, () => env.drawn.at(-1)?.features.length === 2); const drawn = env.drawn.length;
        const terrain = (type: string, dir = 'toPage', detail = {}) => env.win.dispatchEvent(new env.win.MessageEvent('message', { source: env.win as unknown as Window, origin: env.win.location.origin, data: { __bpbTerrain: true, dir, type, ...detail } }));
        type Sent = { type?: string; __bpbTerrain?: boolean; view: { visible: boolean; opacity: number; outlineOnly: boolean }; shapes?: { level: number; polygons: unknown[] }[] };
        const sent = () => (env.messages as unknown as Sent[]).filter(message => message.__bpbTerrain && message.type === 'avalanche');
        const frame = env.doc.createElement('div'); frame.id = 'bpb-terrain-frame'; frame.getBoundingClientRect = env.doc.getElementById('map')!.getBoundingClientRect; env.doc.body.append(frame);
        assert.equal(sent().length, 0, '2D posts nothing into the terrain bridge');
        terrain('init', 'toCS'); terrain('loaded');
        assert.equal(sent().length, 1); assert.deepEqual(sent()[0].view, { visible: true, opacity: 40, outlineOnly: false });
        assert.deepEqual(sent()[0].shapes!.map(shape => Object.keys(shape)), [['level', 'polygons'], ['level', 'polygons']], 'only what is drawn enters the frame');
        assert.deepEqual(sent()[0].shapes!.map(({ level }) => level), [3, 3]);
        // The tilted view's own center, not the middle of its long bounds, names the rating.
        const view = (zoom: number, center?: { lat: number; lng: number }) => terrain('layerView', 'toPage', { bounds: [-124, 49.5, -118, 53], zoom, ...(center ? { center } : {}) });
        view(10, { lat: 49.9, lng: -123 }); assert.match(env.row.textContent!, /3 Considerable/); view(10); assert.match(env.row.textContent!, /No zone here/);
        view(10, { lat: 49.9, lng: 237 }); assert.match(env.row.textContent!, /3 Considerable/, 'a wrapped center finds the same zone');
        assert.equal(sent().length, 1, 'moving posts no boundaries');
        assert.equal(env.inspect(-123, 50)!.links[0].name, 'Garibaldi');
        env.doc.querySelector<HTMLInputElement>('[data-layer="slope"] input')!.click(); view(11, { lat: 49.9, lng: -123 });
        assert.equal(sent().at(-1)!.view.outlineOnly, true); assert.equal(sent().at(-1)!.shapes, undefined, 'a style change sends no boundaries');
        env.input.click(); assert.equal(sent().at(-1)!.view.visible, false); assert.equal(env.inspect(-123, 50), undefined);
        env.input.click(); assert.equal(sent().at(-1)!.view.visible, true);
        terrain('destroyed'); await waitFor({ window: env.win }, () => env.drawn.length === drawn + 1);
        assert.equal(env.input.checked, true); assert.equal(env.requests.length, 4, 'both switches reuse the forecasts');
        // A restored page corrects the frame's kept zones without waiting for preferences.
        const restore = (type: string) => env.win.dispatchEvent(new env.win.PageTransitionEvent(type, { persisted: true }));
        terrain('init', 'toCS'); terrain('loaded'); view(10, { lat: 49.9, lng: -123 }); restore('pagehide'); const count = sent().length, real = Date.now;
        try {
            Date.now = () => real() + 7 * 86400000; restore('pageshow');
            assert.equal(sent().length, count + 1); assert.deepEqual(sent().at(-1)!.shapes!.map(({ level }) => level), [0, 0], 'expired zones lose their color');
        } finally { Date.now = real; }
    } finally { env.close(); }
});
test('opening 3D during the first forecast load keeps that load', async () => {
    const env = await avalancheOwner();
    try {
        env.input.click(); assert.equal(env.requests.length, 4);
        const terrain = (type: string, dir = 'toPage') => env.win.dispatchEvent(new env.win.MessageEvent('message', { source: env.win as unknown as Window, origin: env.win.location.origin, data: { __bpbTerrain: true, dir, type } }));
        terrain('init', 'toCS'); terrain('loaded');
        const shapes = () => (env.messages as unknown as { type?: string; shapes?: unknown[] }[]).filter(message => message.type === 'avalanche').at(-1)?.shapes;
        await waitFor({ window: env.win }, () => shapes()?.length === 2); assert.equal(env.requests.length, 4);
    } finally { env.close(); }
});
test('moving a row restacks the panes already on the 2D map', () => {
    const env = setup(), doc = env.win.document, panes = new Map<string, { style: { cssText: string; zIndex: string } }>();
    const map = (env.win as unknown as { mapsPlaceholder: Record<string, unknown> }).mapsPlaceholder;
    map.createPane = (name: string) => { panes.set(name, { style: doc.createElement('i').style as unknown as { cssText: string; zIndex: string } }); };
    map.getPane = (name: string) => panes.get(name);
    const z = (id: string) => Number(panes.get('bpb-overlay-' + id)!.style.zIndex);
    try {
        doc.querySelector('.bpb-layers-trigger')!.click();
        for (const id of ['slope', 'land']) doc.querySelector(`[data-layer="${id}"] input`)!.click();
        assert.ok(z('slope') > z('land'), 'slope starts above land');
        doc.querySelector('.bpb-layers-edit')!.click();
        doc.querySelector('[data-layer="slope"] .bpb-layers-grip')!.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        assert.ok(z('slope') < z('land'), 'and drops below it with its row'); assert.ok(z('slope') >= 250);
    } finally { env.close(); }
});
