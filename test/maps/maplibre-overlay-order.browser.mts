/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { FixtureDom } from '../helpers/fixture-dom.mts';
import { box as zoneBox } from '../helpers/avalanche-fixture.mts';
import { wildfireFixture } from '../helpers/wildfire-fixture.mts';
import { DEFAULT_OVERLAY_ORDER } from '../../src/maps/map-overlay-order.ts';
import { createTerrainOverlays } from '../../src/terrain/terrain-overlays.ts';

// Both MapLibre surfaces — the standalone peak map and the 3D terrain frame —
// draw overlays through createTerrainOverlays. The stack must match Leaflet's
// panes: the arranged order below wildfires, whatever order the user toggles in
// and across basemap swaps. The default is sentinel < avalanche < land < cell <
// snow < slope < strava < custom < wildfire.
const createOverlays = (options: object) => (createTerrainOverlays as unknown as (options: object) => ReturnType<typeof createTerrainOverlays>)({ slopeSource: 'aws', ...options });
type Kind = 'sentinel' | 'avalanche' | 'land' | 'cell' | 'snow' | 'slope' | 'strava' | 'custom' | 'wildfire';
const STACK: Kind[] = ['sentinel', 'avalanche', 'land', 'cell', 'snow', 'slope', 'strava', 'custom', 'wildfire'];
const kindOf = (id: string): Kind | null => {
    const raster = /^bpb-overlay-(sentinel|land|cell|snow|slope|strava)-/.exec(id);
    return raster ? raster[1] as Kind : id.startsWith('bpb-custom-') ? 'custom' : id.startsWith('bpb-avalanche-') ? 'avalanche' : id.startsWith('bpb-fire-') ? 'wildfire' : null;
};
interface StyleLayer { id: string; type?: string; source?: string }
type Extension = { chrome?: unknown };
const nativeSetTimeout = globalThis.setTimeout.bind(globalThis);
const tick = () => new Promise(resolve => nativeSetTimeout(resolve, 0));
async function waitUntil(ready: () => boolean, label: string, live: () => unknown, timeoutMs = 4000) {
    const deadline = Date.now() + timeoutMs;
    while (!ready()) {
        if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}; style is ${JSON.stringify(live())}`);
        await tick();
    }
}

// Implements MapLibre's ordering contract: addLayer(layer, beforeId) inserts
// directly below beforeId (or on top), moveLayer does the same for an existing
// layer, and both refuse duplicate or unknown ids instead of guessing.
function createStyle(base: StyleLayer[]) {
    const order: StyleLayer[] = [...base], sources = new Map<string, Record<string, unknown>>();
    const index = (id: string) => order.findIndex(layer => layer.id === id);
    const insert = (layer: StyleLayer, before?: string) => {
        if (before === undefined) { order.push(layer); return; }
        const at = index(before);
        if (at < 0) throw new Error(`Cannot add layer "${layer.id}" before non-existing layer "${before}".`);
        order.splice(at, 0, layer);
    };
    const map = {
        getStyle: () => ({ layers: [...order] }), getLayersOrder: () => order.map(layer => layer.id),
        getLayer: (id: string) => order[index(id)],
        addLayer(layer: StyleLayer, before?: string) {
            if (index(layer.id) >= 0) throw new Error(`Layer "${layer.id}" already exists.`);
            insert(layer, before);
        },
        moveLayer(id: string, before?: string) {
            const at = index(id);
            if (at < 0) throw new Error(`Cannot move non-existing layer "${id}".`);
            if (id === before) return;
            const [layer] = order.splice(at, 1);
            insert(layer, before);
        },
        removeLayer(id: string) { const at = index(id); if (at >= 0) order.splice(at, 1); },
        addSource(id: string, value: Record<string, unknown>) {
            if (sources.has(id)) throw new Error(`Source "${id}" already exists.`);
            const source: Record<string, unknown> = { ...value, setTiles(tiles: string[]) { source.tiles = tiles; }, setData(data: unknown) { source.data = data; } };
            sources.set(id, source);
        },
        getSource: (id: string) => sources.get(id), removeSource: (id: string) => sources.delete(id),
        setPaintProperty() {}, on() {}, off() {}, queryRenderedFeatures: () => [],
        getZoom: () => 12, getCenter: () => ({ lng: -121.5, lat: 46.5 }),
        getBounds: () => ({ getWest: () => -122, getEast: () => -121, getSouth: () => 46, getNorth: () => 47 }),
    };
    return { map, ids: () => order.map(layer => layer.id), insert, remove: map.removeLayer };
}

const customSource = { id: 'custom:0537a032-271c-4d11-9b8c-0edc566b47c1', revision: 1, name: 'Fixture', kind: 'raster',
    source: { tiles: [], metadataUrl: 'https://tiles.example.com/meta.json', scheme: 'xyz', minNativeZoom: 0, maxNativeZoom: 18, tileSize: 256 },
    approvedOrigins: ['https://tiles.example.com'], attribution: { text: '' }, appearance: { opacity: 60, rules: [] } };

function harness(t: test.TestContext, base: StyleLayer[], beforeLayer?: (style: ReturnType<typeof createStyle>) => string | undefined) {
    const dom = new FixtureDom('', { url: 'https://www.peakbagger.com/' });
    const previous = (globalThis as Extension).chrome;
    (globalThis as Extension).chrome = { runtime: { getURL: (path: string) => path,
        sendMessage: async () => ({ ok: true, registry: { schemaVersion: 1, revision: 1, sources: [customSource] }, preferences: {} }) } };
    (dom.window as unknown as { fetch: () => Promise<Response> }).fetch = async () =>
        Response.json({ tilejson: '3.0.0', minzoom: 0, maxzoom: 18, tiles: ['https://tiles.example.com/{z}/{x}/{y}.png'] });
    t.mock.method(globalThis, 'fetch', async (url: string) => {
        if (String(url).includes('arcgis')) return Response.json(wildfireFixture(String(url).includes('Interagency') ? 'perimeters' : 'incidents'));
        return Response.json({ features: [{ id: 'scene', collection: 'sentinel-2-l2a',
            properties: { datetime: new Date(Date.now() - 86400000).toISOString(), platform: 'Sentinel-2B', 'sat:relative_orbit': 13 },
            geometry: { type: 'Polygon', coordinates: [[[-122, 46], [-121, 46], [-121, 47], [-122, 47], [-122, 46]]] } }] });
    });
    const style = createStyle(base);
    const owner = createOverlays({ map: style.map, document: dom.window.document, maplibre: { addProtocol() {}, removeProtocol() {} },
        beforeLayer: beforeLayer && (() => beforeLayer(style)), post() {} });
    t.after(() => {
        owner.dispose(); dom.window.close();
        if (previous === undefined) delete (globalThis as Extension).chrome; else (globalThis as Extension).chrome = previous;
    });
    const enabled = new Set<Kind>();
    let revision = 0, order: string[] | undefined;
    const zones = [{ level: 3 as const, polygons: [[zoneBox(-122, 46, -121, 47) as [number, number][]]] }];
    const present = () => new Set(style.ids().map(kindOf).filter(Boolean));
    const apply = async (label: string) => {
        owner.update({ revision: ++revision, menuOpen: false, order,
            state: Object.fromEntries(STACK.filter(id => id !== 'custom').map(id => [id, { enabled: enabled.has(id), opacity: 100 }])),
            custom: enabled.has('custom') ? [{ id: customSource.id, sourceRevision: 1, enabled: true }] : [], customSession: 'fixture' });
        owner.avalanche({ visible: enabled.has('avalanche'), opacity: 40, outlineOnly: false }, zones);
        await waitUntil(() => STACK.every(kind => present().has(kind) === enabled.has(kind)), label, style.ids);
    };
    return {
        style, owner,
        async arrange(next: string[]) { order = next; await apply('arranged'); },
        async toggle(kind: Kind, on: boolean) { if (on) enabled.add(kind); else enabled.delete(kind); await apply(`${kind} ${on ? 'on' : 'off'}`); },
        async set(kinds: Kind[]) { enabled.clear(); for (const kind of kinds) enabled.add(kind); await apply(kinds.join('+')); },
    };
}

// Overlay layers must form one contiguous band, in stack order, directly
// below the vector anchor (labels, route, peaks), whatever happened before.
function assertStack(ids: string[], anchor: string, context: string, stack = STACK) {
    const kinds = ids.map(kindOf), overlays = kinds.flatMap((kind, i) => kind ? [i] : []);
    if (!overlays.length) return;
    const observed = overlays.map(i => kinds[i]!).filter((kind, i, all) => kind !== all[i - 1]);
    const expected = stack.filter(kind => observed.includes(kind));
    assert.deepEqual(observed, expected, `${context}: overlays stack bottom-to-top as ${expected.join(' < ')}; style is ${ids.join(', ')}`);
    assert.equal(overlays.at(-1)! - overlays[0] + 1, overlays.length, `${context}: overlays are contiguous; style is ${ids.join(', ')}`);
    assert.equal(ids[overlays.at(-1)! + 1], anchor, `${context}: overlays sit directly below ${anchor}; style is ${ids.join(', ')}`);
}

const TOGGLE_ORDERS: Kind[][] = [
    ['wildfire', 'custom', 'strava', 'slope', 'snow', 'land', 'avalanche', 'sentinel'],
    ['avalanche', 'strava', 'sentinel', 'wildfire', 'land', 'custom', 'snow', 'slope'],
    ['custom', 'sentinel', 'slope', 'wildfire', 'land', 'snow', 'avalanche', 'strava'],
];

// The 3D terrain frame has no beforeLayer; vector labels go above the route.
const terrainBase = (): StyleLayer[] => [{ id: 'basemap', type: 'raster' }, { id: 'terrain-hillshade', type: 'hillshade' },
    { id: 'bpb-route-main', type: 'line' }, { id: 'bpb-peaks-dots', type: 'circle' }, { id: 'bpb-highlight', type: 'line' }];
for (const sequence of TOGGLE_ORDERS) test(`3D terrain overlays keep the Leaflet stack when toggled ${sequence.join(' → ')}`, async t => {
    const env = harness(t, terrainBase());
    for (const kind of sequence) { await env.toggle(kind, true); assertStack(env.style.ids(), 'bpb-route-main', `after ${kind} on`); }
    await env.toggle('sentinel', false); await env.toggle('sentinel', true);
    assertStack(env.style.ids(), 'bpb-route-main', 'after re-enabling sentinel');
});

test('3D terrain overlays keep the Leaflet stack across a vector basemap swap', async t => {
    const env = harness(t, terrainBase());
    await env.set(['wildfire', 'custom', 'slope']);
    // terrain-frame-runtime's swap: ground under the hillshade, labels above the route.
    env.style.remove('basemap');
    env.style.insert({ id: 'bpb-vector-ground', type: 'fill' }, 'terrain-hillshade');
    env.style.insert({ id: 'bpb-vector-label', type: 'symbol' }, 'bpb-highlight');
    env.owner.basemapChanged();
    assertStack(env.style.ids(), 'bpb-route-main', 'after the swap');
    for (const kind of ['sentinel', 'land', 'snow'] as Kind[]) { await env.toggle(kind, true); assertStack(env.style.ids(), 'bpb-route-main', `after ${kind} on`); }
});

// The standalone map inserts each new basemap under the previous one and
// anchors overlays below the active basemap's first label, else the search pin.
const standaloneBase = (): StyleLayer[] => [{ id: 'bpb-base-0-raster', type: 'raster' }, { id: 'bpb-search-pin-halo', type: 'circle' }];
const standaloneAnchor = (style: ReturnType<typeof createStyle>) => style.ids().find(id => id.startsWith('bpb-base-') && style.map.getLayer(id)?.type === 'symbol') ?? 'bpb-search-pin-halo';
for (const sequence of TOGGLE_ORDERS) test(`standalone map overlays keep the Leaflet stack when toggled ${sequence.join(' → ')}`, async t => {
    const env = harness(t, standaloneBase(), standaloneAnchor);
    for (const kind of sequence) { await env.toggle(kind, true); assertStack(env.style.ids(), 'bpb-search-pin-halo', `after ${kind} on`); }
});

test('standalone map overlays keep the Leaflet stack across raster → vector → raster basemap swaps', async t => {
    const env = harness(t, standaloneBase(), standaloneAnchor);
    await env.set(['wildfire', 'sentinel', 'custom', 'land']);
    assertStack(env.style.ids(), 'bpb-search-pin-halo', 'before the swap');
    // peak-map-basemaps stages the vector style under the old basemap, then
    // removes the old one and announces the commit.
    for (const layer of [{ id: 'bpb-base-1-ground', type: 'fill' }, { id: 'bpb-base-1-water', type: 'fill' }, { id: 'bpb-base-1-label', type: 'symbol' }]) env.style.insert(layer, 'bpb-base-0-raster');
    env.style.remove('bpb-base-0-raster');
    env.owner.basemapChanged();
    assertStack(env.style.ids(), 'bpb-base-1-label', 'after the vector swap');
    await env.toggle('slope', true); assertStack(env.style.ids(), 'bpb-base-1-label', 'after slope on over vector');
    await env.toggle('sentinel', false); await env.toggle('sentinel', true);
    assertStack(env.style.ids(), 'bpb-base-1-label', 'after re-enabling sentinel over vector');
    env.style.insert({ id: 'bpb-base-2-raster', type: 'raster' }, 'bpb-base-1-ground');
    for (const id of ['bpb-base-1-label', 'bpb-base-1-water', 'bpb-base-1-ground']) env.style.remove(id);
    env.owner.basemapChanged();
    assertStack(env.style.ids(), 'bpb-search-pin-halo', 'after the raster swap');
    await env.toggle('snow', true); assertStack(env.style.ids(), 'bpb-search-pin-halo', 'after snow on over raster');
});

for (const [surface, base, anchor, name] of [['3D terrain', terrainBase, undefined, 'bpb-route-main'], ['standalone map', standaloneBase, standaloneAnchor, 'bpb-search-pin-halo']] as const) {
    test(`${surface} overlays follow an arranged order that mixes custom and built-in layers`, async t => {
        const env = harness(t, base(), anchor), arranged = ['snow', customSource.id, 'sentinel', 'strava', 'slope', 'cell', 'avalanche', 'land'];
        const stack: Kind[] = ['land', 'avalanche', 'cell', 'slope', 'strava', 'sentinel', 'custom', 'snow', 'wildfire'];
        await env.set([...STACK]); assertStack(env.style.ids(), name, 'by default');
        await env.arrange(arranged); assertStack(env.style.ids(), name, 'once arranged', stack);
        await env.toggle('slope', false); await env.toggle('slope', true); await env.toggle('custom', false); await env.toggle('custom', true); await env.toggle('avalanche', false); await env.toggle('avalanche', true);
        assertStack(env.style.ids(), name, 'after toggling', stack);
        env.owner.basemapChanged(); assertStack(env.style.ids(), name, 'after a basemap change', stack);
        await env.arrange([...DEFAULT_OVERLAY_ORDER]); assertStack(env.style.ids(), name, 'after a reset');
    });
}
