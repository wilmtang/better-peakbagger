/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureDom } from '../helpers/fixture-dom.mts';
import { waitFor } from '../helpers/fixture-page.mts';
import { rect } from '../helpers/page-types.mts';
import { installMapLayers } from '../../src/maps/map-layers.ts';

type OwnerWindow = NonNullable<Parameters<typeof installMapLayers>[0]>;
// A message the layer owner posted, as the assertions read it.
interface Posted {
    type?: string; requestId: number; reveal?: boolean; occlusions?: number[][]; conditions: string[];
    __bpbMapLayers?: boolean; __bpbPeakSnow?: boolean; preferences: { landTypes: string[] };
    snapshot: { revision: number; state: Record<string, { enabled: boolean; opacity: number }>; cooldowns: Record<string, number>; landTypes: string[] };
}
type MapHandler = (event: { target: object }) => void;

const station = { id: '679:WA:SNTL', name: 'Paradise', latitude: 46.78266, longitude: -121.74767, elevation: 1570 };
const bounds = [-121.77, 46.84, -121.75, 46.86];
function setup(terrain = false, { preferences = true } = {}) {
    const dom = fixtureDom('<body><div id="map"></div></body>', { url: 'https://www.peakbagger.com/Peak.aspx?pid=2296' });
    const win = dom.window, messages: Posted[] = [], moves: unknown[] = [], removed: unknown[] = [], popups: HTMLElement[] = [], rasterPaints: [string, number][] = [], events = new Map<string, Set<MapHandler>>(); let currentBounds = bounds;
    const container = win.document.getElementById('map')!;
    container.getBoundingClientRect = () => rect({ left: 20, top: 40, bottom: 440, width: 800, height: 400 });
    const map = { getBounds: () => ({ getWest: () => currentBounds[0], getSouth: () => currentBounds[1], getEast: () => currentBounds[2], getNorth: () => currentBounds[3] }),
        getCenter: () => ({ lat: 46.85, lng: -121.76 }), getZoom: () => 17, getSize: () => ({ x: 800, y: 400 }),
        getContainer: () => container, eachLayer() {}, removeLayer: (layer: unknown) => removed.push(layer), getPane: () => ({}),
        latLngToContainerPoint: ([lat, lon]: number[]) => ({ x: lon >= currentBounds[0] && lon <= currentBounds[2] && lat >= currentBounds[1] && lat <= currentBounds[3] ? 400 : -1000, y: 200 }),
        on(name: string, handler: MapHandler) { if (!events.has(name)) events.set(name, new Set()); events.get(name)!.add(handler); },
        off(name: string, handler: MapHandler) { events.get(name)?.delete(handler); }, flyToBounds: (...args: unknown[]) => moves.push(args), stop() {} };
    if (terrain) { const frame = win.document.createElement('div'); frame.id = 'bpb-terrain-frame'; frame.getBoundingClientRect = container.getBoundingClientRect; win.document.body.append(frame); }
    // Leaflet page globals; the stubs implement only what the owner calls.
    const leafletPage = win as unknown as { mapsPlaceholder?: unknown; L?: unknown };
    leafletPage.mapsPlaceholder = map; win.fetch = async () => { throw new Error('Unexpected provider request'); };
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
    if (preferences) send({ type: 'preferences', snotel: true, sentinel: true });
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
        env.send({ type: 'preferences', snotel: true, sentinel: true, preferences: { sentinel: 31, slope: 42, land: 73 } });
        assert.equal(doc.querySelector('.bpb-map-layers')!.hidden, false);
        assert.equal(doc.querySelector('[data-layer="land"] .bpb-layers-value-number')!.textContent, '73%');
        doc.querySelector('[data-layer="land"] input')!.click();
        const saved = env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot.state.land;
        assert.equal(saved.enabled, true); assert.equal(saved.opacity, 73);
        if (!terrain) assert.equal(env.rasterPaints.at(-1)![1], .73);
    } finally { env.close(); }
});
for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} Sentinel-2 leaves the menu and the map while its feature is off`, () => {
    const env = setup(terrain, { preferences: false }), doc = env.win.document;
    const row = () => doc.querySelector('[data-layer="sentinel"]')!;
    const enabled = () => env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot.state.sentinel.enabled;
    try {
        env.send({ type: 'preferences', snotel: true, sentinel: false });
        assert.equal(row().hidden, true);
        row().querySelector('input')!.click();
        if (terrain) assert.equal(env.messages.filter(message => message.type === 'layers').at(-1)?.snapshot.state.sentinel.enabled ?? false, false, '3D never receives it');
        else assert.equal(env.rasterLayers.some(layer => layer.id === 'sentinel'), false, 'no 2D layer is created');
        assert.equal(enabled(), false, 'a hidden row cannot start provider requests');
        env.send({ type: 'preferences', snotel: true, sentinel: true });
        assert.equal(row().hidden, false);
        row().querySelector('input')!.click();
        assert.equal(enabled(), true);
        doc.querySelector('.bpb-layers-trigger')!.click(); row().querySelector('button')!.click();
        env.send({ type: 'preferences', snotel: true, sentinel: false });
        assert.equal(enabled(), false, 'turning the feature off in another tab turns the overlay off');
        assert.equal(row().hidden, true);
        assert.match(doc.querySelector('.bpb-layers-trigger')!.getAttribute('aria-label')!, /^Overlays$/);
    } finally { env.close(); }
});
for (const id of ['slope', 'sentinel']) test(`3D ${id} status updates cannot shorten the cooldown relayed to 2D`, () => {
    const env = setup(true), retryAt = Date.now() + 600000;
    try {
        env.win.document.querySelector(`[data-layer="${id}"] input`)!.click();
        const revision = env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot.revision;
        for (const deadline of [retryAt, Date.now() + 5000, 0]) {
            env.send({ type: 'layerStatus', revision, id, error: true, retry: true, retryAt: deadline }, '__bpbTerrain');
        }
        // Returning to 2D publishes the same retained cooldown in the handoff.
        env.send({ type: 'destroyed' }, '__bpbTerrain');
        assert.equal(env.messages.filter(message => message.type === 'handoffState').at(-1)!.snapshot.cooldowns[id], retryAt);
    } finally { env.close(); }
});

for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} opacity dragging updates only the edited overlay`, () => {
    const env = setup(terrain), doc = env.win.document;
    try {
        for (const id of ['slope', 'land']) doc.querySelector(`[data-layer="${id}"] input`)!.click();
        env.toggle(); env.send({ type: 'stations', requestId: env.request()!.requestId, stations: [station] });
        doc.querySelector('.bpb-layers-trigger')!.click(); doc.querySelector('[data-layer="slope"] button')!.click();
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
        env.send({ type: 'preferences', snotel: true, sentinel: true });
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
        assert.match(env.win.document.querySelector('.bpb-layers-detail:not([hidden])')!.textContent, /Showing loaded locations/);
        assert.equal(env.removed.length, 0, 'the existing marker group remains intact');
        env.win.document.querySelector('[aria-label="SNOTEL stations settings"] .bpb-layers-retry')!.click();
        assert.equal(env.request()!.reveal, false, 'retry cannot repeat the activation auto-zoom');
        env.send({ type: 'stations', requestId: env.request()!.requestId, stations: [visibleStation] });
        assert.equal(env.moves.length, 0);
        env.view([-122, 45, -121, 46]); t.mock.timers.tick(300);
        env.send({ type: 'stations', requestId: env.request()!.requestId, error: true });
        assert.equal(env.win.document.querySelector('[data-layer="snotel"] .bpb-layers-row-status')!.textContent, 'Couldn’t load');
        assert.doesNotMatch(env.win.document.querySelector('.bpb-layers-detail:not([hidden])')!.textContent, /No SNOTEL stations/);
    } finally { env.close(); }
});

test('SNOTEL overflow asks for a closer view instead of claiming zero stations', () => {
    const env = setup();
    try {
        env.toggle(); env.send({ type: 'stations', requestId: env.request()!.requestId, stations: [], overflow: true });
        env.win.document.querySelector('.bpb-layers-trigger')!.click();
        assert.equal(env.win.document.querySelector('[data-layer="snotel"] .bpb-layers-row-status')!.textContent, 'Zoom in');
        assert.match(env.win.document.querySelector('.bpb-layers-detail:not([hidden])')!.textContent, /More than 50 stations/);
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
        assert.doesNotMatch(env.win.document.querySelector('.bpb-layers-detail:not([hidden])')!.textContent, /Showing loaded locations/);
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
        env.win.document.querySelector('.bpb-layers-trigger')!.click(); env.win.document.querySelector('[data-layer="snotel"] button')!.click();
        env.win.document.querySelector('[aria-label="SNOTEL stations settings"] .bpb-layers-retry')!.click();
        const retry = env.request(); assert.ok(retry!.requestId > request!.requestId); assert.equal(retry!.reveal, true);
        env.send({ type: 'stations', requestId: retry!.requestId, stations: [station], nearby: true }); assert.equal(env.moves.length, 1);
    } finally { env.close(); }
});

for (const terrain of [false, true]) test(`${terrain ? '3D' : 'native'} land filters save and travel in validated renderer snapshots`, () => {
    const env = setup(terrain), doc = env.win.document;
    try {
        env.send({ type: 'preferences', snotel: true, sentinel: true, preferences: { landTypes: ['USFS'], land: 35 } });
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
        env.send({ type: 'preferences', snotel: true, sentinel: true, preferences: { landTypes: ['USFS'] } });
        assert.equal(doc.querySelector('[aria-label="USFS land"]')!.checked, false, 'late saved preferences cannot overwrite a new choice');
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

test('a late full-screen slope deadline blocks the mounted grid without replacing local choices', async () => {
    const env = setup(), retryAt = Date.now()+120000;
    try {
        env.win.document.querySelector('[data-layer="slope"] input')!.click();
        const layer = env.rasterLayers.find(item => item.id === 'slope')!;
        const before = env.messages.filter(item => item.type === 'handoffState').at(-1)!.snapshot;
        for (const deadline of [retryAt, retryAt-10000]) {
            env.send({type:'handoff',snapshot:{revision:1,state:{slope:{enabled:false,opacity:10}},cooldowns:{slope:deadline}}});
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
