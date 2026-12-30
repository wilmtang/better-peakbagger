/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { FixtureDom } from '../helpers/fixture-dom.mts';
import { createTerrainOverlays } from '../../src/terrain/terrain-overlays.ts';

// The overlay owner talks to a MapLibre map, document and protocol registry;
// these stubs implement only the calls it makes, so the options stay loose.
const createOverlays = (options: object) => (createTerrainOverlays as unknown as (options: object) => ReturnType<typeof createTerrainOverlays>)({ slopeSource: 'aws', ...options });
// A status post as the assertions read it.
interface Post {
    type?: string; id?: string; revision?: number; pending?: boolean; error?: boolean; retry?: boolean; stravaPage?: boolean;
    slopeSource?: string | null; message?: string; providerCooldowns?: Record<string, number>;
    capturePending?: boolean; retryAt?: number; status?: { error?: boolean; pending?: boolean };
}
interface StyleLayer { id: string }
interface StubSource { tiles: string[]; setTiles?(tiles: string[]): void }
type Protocol = (request: { url: string }, controller: AbortController) => Promise<unknown>;
type Extension = { chrome?: unknown; createImageBitmap?: unknown };
const nativeSetTimeout = globalThis.setTimeout.bind(globalThis);
const tick = () => new Promise(resolve => nativeSetTimeout(resolve, 0));
async function waitUntil(ready: () => boolean, label: string, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (!ready()) {
        if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
        await tick();
    }
}

test('custom terrain errors replay on a newer snapshot without restarting failed reads', async t => {
    const dom = new FixtureDom('', { url: 'https://www.peakbagger.com/' });
    const previous = (globalThis as Extension).chrome, posts: Post[] = [];
    let reads = 0, catalogs = 0;
    const source = { id: 'custom:0537a032-271c-4d11-9b8c-0edc566b47c1', revision: 1, name: 'Fixture', kind: 'raster',
        source: { tiles: [], metadataUrl: 'https://tiles.example.com/source.json', scheme: 'xyz', minNativeZoom: 0, maxNativeZoom: 18, tileSize: 256 },
        approvedOrigins: ['https://tiles.example.com'], attribution: { text: '' }, appearance: { opacity: 60, rules: [] } };
    (globalThis as Extension).chrome = { runtime: { getURL: (path: string) => path, sendMessage: async () => { catalogs++; return { ok: true, registry: { schemaVersion: 1, revision: 1, sources: [source] } }; } } };
    t.after(() => { if (previous === undefined) delete (globalThis as Extension).chrome; else (globalThis as Extension).chrome = previous; dom.window.close(); });
    (dom.window as unknown as { fetch: () => Promise<never> }).fetch = async () => { reads++; throw new TypeError('Controlled unavailable'); };
    const map = { getStyle: () => ({ layers: [] }), getLayersOrder: () => [], getSource() {}, getLayer() {} };
    const owner = createOverlays({ map, document: dom.window.document, maplibre: { addProtocol() {}, removeProtocol() {} }, post: (type: string, value: Post) => posts.push({ type, ...value }) });
    const snapshot = { revision: 1, state: {}, custom: [{ id: source.id, sourceRevision: 1, enabled: true }], customSession: 'fixture' };
    try {
        owner.update(snapshot);
        for (let n = 0; n < 20 && !posts.some((item: Post) => item.type === 'customLayerStatus' && item.status!.error); n++) await tick();
        assert(posts.some((item: Post) => item.type === 'customLayerStatus' && item.status!.error));
        owner.update({ ...snapshot, revision: 2, menuOpen: true });
        const latest = posts.filter((item: Post) => item.type === 'customLayerStatus').at(-1);
        assert.equal(latest!.revision, 2); assert.equal(latest!.status!.error, true); assert.equal(latest!.status!.pending, false);
        assert.equal(reads, 1); assert.equal(catalogs, 1, 'status replay does no new I/O');
    } finally { owner.dispose(); }
});

test('terrain scene changes reload the existing raster source and leave other layers attached', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const sources = new Map<string, StubSource>(), layers = new Map<string, StyleLayer>(), urls: string[][] = [], posts: Post[] = [];
    let scene = 'original';
    t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ features: [{ id: scene, collection: 'sentinel-2-l2a',
        properties: { datetime: new Date(Date.now() - 86400000).toISOString(), platform: 'Sentinel-2B', 'sat:relative_orbit': 13 },
        geometry: { type: 'Polygon', coordinates: [[[-122, 46], [-121, 46], [-121, 47], [-122, 47], [-122, 46]]] } }] })));
    const map = { getStyle: () => ({ layers: [...layers.values()] }), getLayersOrder: () => [...layers.keys()], getLayer: (id: string) => layers.get(id), getSource: (id: string) => sources.get(id),
        getZoom: () => 12, getBounds: () => ({ getWest: () => -122, getEast: () => -121, getSouth: () => 46, getNorth: () => 47 }),
        addLayer: (layer: StyleLayer) => layers.set(layer.id, layer), addSource: (id: string, source: StubSource) => sources.set(id, { ...source, setTiles(next: string[]) { this.tiles = next; urls.push(next); } }),
        removeLayer: (id: string) => layers.delete(id), removeSource: (id: string) => sources.delete(id), setPaintProperty() {}, moveLayer() {} };
    const owner = createOverlays({ map, document: {}, maplibre: { addProtocol() {}, removeProtocol() {} }, post: (_type: string, value: Post) => posts.push(value) });
    try {
        owner.update({ revision: 1, state: Object.fromEntries(['sentinel', 'slope', 'land'].map(id => [id, { enabled: true, opacity: 60 }])) });
        await waitUntil(() => sources.size === 3, 'initial three overlay sources');
        const originalSources = [...sources.values()], originalLayers = [...layers.values()];
        assert.equal(originalSources.length, 3);
        scene = 'next'; owner.refresh(); t.mock.timers.tick(300);
        await waitUntil(() => urls.length === 1, 'sentinel raster tile reload');
        assert.deepEqual([...sources.values()], originalSources, 'a pan keeps the existing raster textures reachable');
        assert.deepEqual([...layers.values()], originalLayers);
        assert.equal(urls.length, 1); assert.match(urls[0][0], /sentinel\/2\//, 'a fresh revision replaces the scene data in place');
        const beforeThird = posts.length;
        scene = 'next'; owner.refresh(); t.mock.timers.tick(300);
        await waitUntil(() => posts.length > beforeThird && posts.filter((item: Post) => item.id === 'sentinel').at(-1)?.capturePending === false, 'unchanged mosaic refresh to settle');
        assert.equal(urls.length, 1, 'unchanged mosaics never reload the raster source');
        assert.equal(posts.filter((item: Post) => item.id === 'sentinel').at(-1)!.capturePending, false);
        owner.suspend(); assert.equal(sources.size, 0); assert.equal(layers.size, 0);
    } finally { owner.dispose(); }
});

for (const id of ['slope', 'land', 'snow', 'strava']) test(`terrain ${id} retry publishes loading and keeps its painted source`, async t => {
    // Native PNG from slopePng(Buffer.alloc(256 * 256 * 4)). Browser suites have no Node zlib.
    const blank = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhmAAABFUlEQVR4nO3BMQEAAADCoPVP7WsIoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAeAMBPAABPO1TCQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
    const held: ((response: Response) => void)[] = [], posts: Post[] = [], sources = new Map<string, StubSource>(), layers = new Map<string, StyleLayer>(); let protocol!: Protocol, reloads = 0;
    const previous = (globalThis as Extension).createImageBitmap;
    (globalThis as Extension).createImageBitmap = async () => ({ width: 256, height: 256, close() {} });
    t.after(() => { if (previous === undefined) delete (globalThis as Extension).createImageBitmap; else (globalThis as Extension).createImageBitmap = previous; });
    t.mock.method(globalThis, 'fetch', () => new Promise(resolve => held.push(resolve)));
    if (id === 'strava') {
        // Strava tiles come from the worker, so answer as it would.
        const scope = globalThis as unknown as { chrome?: unknown; browser?: unknown }, { chrome, browser } = scope;
        const sendMessage = async (message: { type: string }) => {
            if (message.type !== 'STRAVA_TILE_GET') return undefined;
            const response = await new Promise<Response>(resolve => held.push(resolve));
            return response.ok ? { ok: true, image: btoa(String.fromCharCode(...new Uint8Array(await response.arrayBuffer()))) } : { ok: false, code: 'strava-sign-in-required' };
        };
        scope.chrome = { runtime: { sendMessage } }; scope.browser = undefined;
        t.after(() => { scope.chrome = chrome; scope.browser = browser; });
    }
    const map = { getStyle: () => ({ layers: [...layers.values()] }), getLayersOrder: () => [...layers.keys()], getLayer: (name: string) => layers.get(name), getSource: (name: string) => sources.get(name),
        addLayer: (layer: StyleLayer) => layers.set(layer.id, layer), addSource: (name: string, source: StubSource) => sources.set(name, { ...source, setTiles(tiles: string[]) { this.tiles = tiles; reloads++; } }),
        removeLayer: (name: string) => layers.delete(name), removeSource: (name: string) => sources.delete(name), setPaintProperty() {}, moveLayer() {} };
    const document = { createElement: () => ({ getContext: () => ({ clearRect() {}, drawImage() {}, getImageData: () => ({data:new Uint8ClampedArray(256*256*4)}), putImageData() {} }), toBlob: (callback: (blob: Blob) => void) => callback(new Blob(['png'])) }) };
    const owner = createOverlays({ map, document, maplibre: { addProtocol: (_name: string, handler: Protocol) => { protocol = handler; }, removeProtocol() {} }, post: (type: string, value: Post) => posts.push({ type, ...value }) });
    const latest = () => posts.filter((item: Post) => item.id === id).at(-1);
    const draw = () => protocol({ url: `bpb-overlay://${id}/0/11/326/718` }, new AbortController());
    try {
        owner.update({ revision: 1, state: { [id]: { enabled: true, opacity: 60 } } });
        const first = draw(); await tick(); assert.equal(latest()!.pending, true);
        held.shift()!(new Response('', { status: 404 })); await assert.rejects(first);
        assert.equal(latest()!.error, true); assert.equal(latest()!.pending, false); assert.equal(latest()!.retry, true);
        assert.equal(latest()!.stravaPage, id === 'strava', 'the outer menu learns that Strava’s page is needed');
        const originalSource = [...sources.keys()][0];
        owner.action({ id, action: 'retry' }); assert.equal(latest()!.pending, true); assert.equal(latest()!.error, false);
        assert.equal([...sources.keys()][0], originalSource, 'retry retains the painted source rather than removing good shading');
        const retrySource = [...sources.keys()][0]; owner.action({ id, action: 'retry' });
        assert.equal([...sources.keys()][0], retrySource, 'repeated actions cannot restart a pending source');
        const before = reloads; owner.action({ id, action: 'granted' });
        assert.equal(reloads - before, ['land', 'strava'].includes(id) ? 1 : 0, 'new access restarts a load that began without it');
        const next = draw(); await tick();
        owner.update({ revision: 2, state: { [id]: { enabled: true, opacity: 50 } } });
        assert.equal(latest()!.revision, 2); assert.equal(latest()!.pending, true, 'opacity updates reattach current loading to the accepted revision');
        held.shift()!(new Response(blank, { headers: { 'content-type': 'image/png' } })); await next;
        assert.equal(latest()!.pending, false); assert.equal(latest()!.error, false); assert.equal(latest()!.retry, false); assert.equal(latest()!.stravaPage, false);
        const count = posts.length; owner.tileError([...sources.keys()][0], new DOMException('Cancelled.', 'AbortError') as Error);
        assert.equal(posts.length, count, 'cancelled renderer work is not a user-visible failure');
        if (id === 'strava') {
            const deadline = Date.now() + 120000, state = { strava: { enabled: true, opacity: 50 } };
            const at = (revision: number, x = 326) => protocol({ url: `bpb-overlay://strava/${revision}/11/${x}/718` }, new AbortController());
            const reloaded = reloads; owner.update({ revision: 3, state, stravaSports: ['run'] }); assert.equal(reloads, reloaded, 'the same sports redraw nothing');
            owner.update({ revision: 4, state, stravaSports: ['run', 'winter'] }); assert.equal(reloads, reloaded + 1);
            assert.match([...sources.values()][0].tiles[0], /strava\/1\//); assert.equal([...sources.keys()][0], originalSource, 'other sports stay up while a new one loads');
            // MapLibre blanks a tile whose request fails, so an overtaken one must answer.
            const overtaken = at(1); await waitUntil(() => held.length === 1, 'winter to be requested');
            owner.update({ revision: 5, state, stravaSports: ['run', 'winter', 'ride'] });
            assert.ok(await overtaken, 'a tile already loading keeps its last picture'); assert.ok(await at(1), 'so does one still waiting in line');
            await assert.rejects(at(1, 327), { name: 'AbortError' }); held.length = 0;
            const sports = ['run', 'winter', 'ride'];
            owner.update({ revision: 6, state, stravaSports: sports, cooldowns: { strava: deadline } });
            await assert.rejects(at(2, 327), { retryAt: deadline }); assert.equal(held.length, 0, 'a limit reached in 2D holds in 3D');
            assert.ok(await at(2)); assert.equal(held.length, 0, 'a loaded sport needs no request');
            owner.update({ revision: 7, state, stravaSports: sports }); assert.equal(latest()!.retryAt, deadline, 'a snapshot without the limit cannot lift it');
            owner.update({ revision: 8, state, stravaSports: [] }); assert.equal(sources.size, 0, 'nothing picked draws nothing');
            owner.update({ revision: 9, state, stravaSports: sports }); await assert.rejects(at(1), { name: 'AbortError' }, 'a removed layer keeps no old pictures');
        }
        if (id === 'slope') {
            const deadline = Date.now()+120000;
            owner.update({revision:3,state:{slope:{enabled:true,opacity:50}},slopeCooldowns:{aws:deadline,usgs:Date.now()+500000}});
            const blocked = assert.rejects(draw(),{retryAt:deadline});
            await tick();
            assert.equal(held.length,0,'a mounted terrain source respects an incoming deadline');
            await blocked;
        }
    } finally { owner.dispose(); }
});
test('a terrain slope source is held until confirmed, then replaced without reviving old tiles or limits', async () => {
    const sources = new Map<string, StubSource & { attribution?: string }>(), layers = new Map<string, StyleLayer>(), posts: Post[] = [];
    let protocol!: Protocol, retries = 0;
    const map = { getStyle: () => ({ layers: [...layers.values()] }), getLayersOrder: () => [...layers.keys()], getLayer: (id: string) => layers.get(id), getSource: (id: string) => sources.get(id),
        addLayer: (layer: StyleLayer) => layers.set(layer.id, layer), addSource: (id: string, source: StubSource) => sources.set(id, source),
        removeLayer: (id: string) => layers.delete(id), removeSource: (id: string) => sources.delete(id), setPaintProperty() {}, moveLayer() {} };
    const owner = createOverlays({ map, document: { createElement: () => ({ getContext: () => ({}) }) }, slopeSource: null, onSlopeSourceRetry: () => { retries++; },
        maplibre: { addProtocol: (_name: string, handler: Protocol) => { protocol = handler; }, removeProtocol() {} },
        post: (_type: string, value: Post) => posts.push(structuredClone(value)) });
    const slope = () => [...sources].find(([id]) => id.includes('slope')), latest = () => posts.filter(item => item.id === 'slope').at(-1)!;
    const state = { slope: { enabled: true, opacity: 60 }, land: { enabled: true, opacity: 25 } }, deadline = Date.now() + 120000;
    try {
        // A forged source in a page snapshot has no effect.
        owner.update({ revision: 1, state, slopeSource: 'usgs', slopeCooldowns: { usgs: deadline } });
        assert.equal(slope(), undefined, 'nothing loads before the choice is read');
        const land = [...sources].find(([id]) => id.includes('land'))!;
        owner.slopeSource(null, true);
        assert.match(latest().message!, /Couldn’t read your slope source/); assert.equal(latest().retry, true); assert.equal(latest().slopeSource, null);
        owner.action({ id: 'slope', action: 'retry' }); assert.equal(retries, 1); assert.equal(slope(), undefined);
        owner.slopeSource('aws');
        const aws = slope()!, stale = aws[1].tiles[0].replace('{z}/{x}/{y}', '12/675/1421');
        assert.match(aws[1].attribution!, /AWS Terrain Tiles/); assert.equal(latest().message, 'Loading AWS Terrain Tiles…');
        owner.slopeSource('usgs');
        assert.equal(slope(), undefined, 'the old layer leaves at once, and the USGS limit still applies');
        assert.equal(latest().retryAt, deadline); assert.equal(latest().message, 'USGS 3DEP is busy. Try again later.');
        await assert.rejects(protocol({ url: stale }, new AbortController()), { name: 'AbortError' });
        owner.slopeSource('aws');
        assert.equal(latest().error, false, 'one provider’s limit never blocks the other'); assert.ok(slope());
        assert.notEqual(slope()![1].tiles[0], aws[1].tiles[0], 'returning to a source uses a new tile identity');
        owner.slopeSource('usgs'); assert.equal(latest().retryAt, deadline, 'its own limit survives the round trip');
        assert.equal(sources.get(land[0]), land[1], 'other overlays keep their painted tiles');
    } finally { owner.dispose(); }
});

test('terrain feedback preserves a provider cooldown through first load, opacity changes and resume', () => {
    const posts: Post[] = [], sources = new Map<string, StubSource>(), retryAt = Date.now() + 120000;
    const map = { getStyle: () => ({ layers: [] }), getLayersOrder: () => [], getLayer() {}, getSource: (id: string) => sources.get(id),
        addSource: (id: string, source: StubSource) => sources.set(id, source), addLayer() {}, setPaintProperty() {}, moveLayer() {} };
    const owner = createOverlays({ map, document: {}, maplibre: {}, post: (_type: string, value: Post) => posts.push(value) });
    const snapshot = (revision: number) => ({ revision, state: { land: { enabled: true, opacity: 25 } }, cooldowns: { land: retryAt } });
    try {
        owner.update(snapshot(1));
        assert.equal(posts.filter((item: Post) => item.id === 'land').at(-1)!.retryAt, retryAt);
        assert.equal(posts.filter((item: Post) => item.id === 'land').at(-1)!.error, true); assert.equal(sources.size, 0);
        owner.update({ ...snapshot(2), state: { land: { enabled: true, opacity: 50 } } });
        owner.suspend(); owner.update(snapshot(3)); owner.action({ id: 'land', action: 'retry' });
        assert.equal(posts.filter((item: Post) => item.id === 'land').at(-1)!.retryAt, retryAt); assert.equal(sources.size, 0, 'replaying feedback never clears a known service wait or creates blocked work');
    } finally { owner.dispose(); }
});

test('terrain filter changes invalidate old tile identities while opacity and menu updates retain the source', async () => {
    const sources = new Map<string, StubSource>(), layers = new Map<string, StyleLayer>(); let protocol!: Protocol;
    const map = { getStyle: () => ({ layers: [...layers.values()] }), getLayersOrder: () => [...layers.keys()], getLayer: (id: string) => layers.get(id), getSource: (id: string) => sources.get(id),
        addLayer: (layer: StyleLayer) => layers.set(layer.id, layer), addSource: (id: string, source: StubSource) => sources.set(id, source),
        removeLayer: (id: string) => layers.delete(id), removeSource: (id: string) => sources.delete(id), setPaintProperty() {}, moveLayer() {} };
    const owner = createOverlays({ map, document: {}, maplibre: { addProtocol: (_name: string, handler: Protocol) => { protocol = handler; }, removeProtocol() {} }, post() {} });
    const value = { revision: 1, state: { land: { enabled: true, opacity: 25 }, slope: { enabled: true, opacity: 60 } } };
    try {
        owner.update(value); const original = [...sources.entries()], stale = original.find(([id]: [string, StubSource]) => id.includes('land'))![1].tiles[0].replace('{z}/{x}/{y}', '10/163/359');
        owner.update({ ...value, revision: 2, landTypes: ['BLM'] });
        const filtered = [...sources.entries()], land = filtered.find(([id]: [string, StubSource]) => id.includes('land'))!;
        assert.notEqual(land[0], original.find(([id]: [string, StubSource]) => id.includes('land'))![0]);
        assert.equal(filtered.find(([id]: [string, StubSource]) => id.includes('slope'))![1], original.find(([id]: [string, StubSource]) => id.includes('slope'))![1]);
        assert.match(land[1].tiles[0], /land\/1\//);
        await assert.rejects(protocol({ url: stale }, new AbortController()), { name: 'AbortError' });
        owner.update({ ...value, revision: 3, menuOpen: true, landTypes: ['BLM'], state: { ...value.state, land: { enabled: true, opacity: 50 } } });
        assert.equal(sources.get(land[0]), land[1], 'pan, opacity and disclosure snapshots never remove painted tiles');
        owner.update({ ...value, revision: 4, landTypes: [] });
        assert.equal([...sources.keys()].some(id => id.includes('land')), false, 'empty selection immediately removes old land pixels');
        const cell = { ...value, state: { ...value.state, cell: { enabled: true, opacity: 50 } } }, coverage = () => [...sources.entries()].find(([id]) => id.includes('cell'));
        owner.update({ ...cell, revision: 5 }); const every = coverage()!; assert.match(every[1].tiles[0], /cell\/0\//);
        owner.update({ ...cell, revision: 6, carriers: ['vzw'] }); assert.match(coverage()![1].tiles[0], /cell\/1\//); assert.notEqual(coverage()![0], every[0]);
        await assert.rejects(protocol({ url: every[1].tiles[0].replace('{z}/{x}/{y}', '10/163/359') }, new AbortController()), { name: 'AbortError' });
        owner.update({ ...cell, revision: 7, carriers: [] }); assert.equal(coverage(), undefined, 'no carriers removes the layer');
    } finally { owner.dispose(); }
});

test('terrain retries an initially blocked slope source after expiry and retains rounded raster zoom', t => {
    let now = Date.now(), sources = 0, rounded = false;
    t.mock.method(Date, 'now', () => now);
    const map = {
        getLayersOrder: () => [], getLayer() {}, getSource(id:string) { assert.ok(id); },
        addSource() { sources++; }, addLayer() {}, setPaintProperty() {},
        coveringTiles(options:{roundZoom?: boolean}) { rounded = options.roundZoom === true; return []; },
    };
    const owner = createOverlays({map,document:{},maplibre:{addProtocol() {},removeProtocol() {}},post() {}});
    try {
        owner.update({revision:1,state:{slope:{enabled:true,opacity:60}},slopeCooldowns:{aws:now+120000}});
        owner.action({id:'slope',action:'retry'});
        assert.equal(sources,0);
        now += 120001;
        owner.action({id:'slope',action:'retry'});
        assert.equal(sources,1);
        assert.equal(rounded,true);
    } finally { owner.dispose(); }
});
