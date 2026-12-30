// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { mkdir, cp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Frame } from 'playwright';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import { SUMMIT_CLOUD_OFF, createBrowserFixtureServer, patchVerificationSettings, waitForCondition as waitForValue, resolveFixtureFile } from './browser-verification-fixtures.mts';
import { snowMapDocument } from './verify-snow-map-fixture.mts';
import { createVerificationRoot, launchVerificationChrome, launchVerificationFirefox, PEAKBAGGER_HOST_RULE } from './verification-launch.mts';
import { createResourceStack } from './resource-stack.mts';
import { decodePng } from './browser-verification-png.mts';
import { ADDED_BASEMAPS_LABEL, MAPTOOLKIT_BASEMAP, RESTORE_MAPTOOLKIT } from '../src/maps/vector-basemap.ts';
import { makeChromeStub } from '../test/helpers/chrome-stub.mts';


// Browser-side fixture globals these evaluated callbacks read; node strips the
// annotations in place, so each callback's page-world source is unchanged.
interface FixtureLatLng { lat: number; lng: number; wrap(): FixtureLatLng; }
interface FixtureLayer { options?: { bpbVector?: boolean }; surface: Element; painted?: { view: { zoom: number; center: number[] }; width: number; height: number }; element: Element; [field: string]: unknown; }
interface FixtureMap {
    invalidateSize(): void; setView(center: number[], zoom: number, options?: object): void; panBy(offset: number[], options?: object): void; panTo(center: number[], options?: object): void;
    getCenter(): FixtureLatLng; getZoom(): number; hasLayer(layer: unknown): boolean; eachLayer(callback: (layer: FixtureLayer) => void): void;
    zoomIn(delta?: number, options?: object): void; zoomOut(delta?: number, options?: object): void; setZoom(zoom: number, options?: object): void;
    latLngToContainerPoint(point: number[]): { x: number; y: number }; getContainer(): HTMLElement; _animatingZoom?: boolean; once(type: string, callback: () => void): void; on(type: string, callback: () => void): void;
    [field: string]: unknown;
}
interface TraceEntry { delta: number; [field: string]: unknown; }
interface TerrainTestMap {
    getStyle(): { layers: { id: string; source?: string; [field: string]: unknown }[]; sources: Record<string, { type?: string }>; [field: string]: unknown };
    getSource(id: string): { type?: string; tileSize?: number; [field: string]: unknown } | undefined; getLayer(id: string): unknown; getTerrain(): { source?: string } | null;
    getSprite(): { id: string; url: string }[]; project(point: unknown): { x: number; y: number }; queryRenderedFeatures(...args: unknown[]): unknown[]; queryTerrainElevation(point: unknown): number | null;
    jumpTo(options: object): void; loaded(): boolean; areTilesLoaded(): boolean; resize(): void; once(type: string, callback: () => void): void; getCanvas(): HTMLCanvasElement; fire(type: string, event?: object): void; [field: string]: unknown;
}
type FixtureElement = HTMLElement & { value: string; disabled: boolean; href: string; contentWindow: Window };
declare const mapsPlaceholder: FixtureMap, nativeTiles: unknown;
declare const nativePeak: { getElement(): SVGPathElement; setLatLng(point: unknown): void; setStyle(style: object): void; getLatLng(): { lat: number; lng: number } };
declare global {
    interface Window {
        __bpbTerrainTestMap: TerrainTestMap; zoomTrace: TraceEntry[]; vectorFirstPaintLatency: number | null; vectorEvents: unknown[]; vectorFixtureCode: string;
        vectorSettledViews: { center: number[] }[]; vectorChosenAt: number; staleSceneRejected: unknown; holdZoomView: boolean; holdSnapshotCenter: number[] | null;
        heldZoomViews: { data: unknown; origin: string }[]; heldSnapshots: (() => void)[]; nativeSelections: string[];
        insertPicker(): void; installSwitch(): void;
    }
}
// The legacy helper's default isReady hides its generic read result.
const waitForCondition = waitForValue as unknown as <T>(read: () => T | Promise<T>, options?: { description?: string; intervalMs?: number; timeoutMs?: number; isReady?: (value: T) => unknown }) => Promise<NonNullable<T>>;

const args = process.argv.slice(2);
const modes = ['--preflight', '--live', '--camera-only', '--recovery-only', '--cooldown-only', '--layout-only', '--performance-only', '--zoom-only', '--memory-only', '--stats-only', '--credits-only'];
assert.ok(new Set(args).size === args.length && args.every(arg => ['--firefox', '--terrain', ...modes].includes(arg))
    && args.filter(arg => modes.includes(arg)).length <= 1,
`Usage: node scripts/verify-vector-map.mts [--firefox] [--terrain] [${modes.join(' | ')}]`);
const terrainMode = args.includes('--terrain');
const zoomMode = args.includes('--zoom-only');
assert.ok(!args.includes('--stats-only') || !args.includes('--firefox'), 'Stats runs from the real extension, which only Chrome loads here');
assert.ok(!terrainMode || !args.some(arg => arg.endsWith('-only')), 'Terrain selection requires the full, live or preflight mode');
const instrumentMap = (source: string) => {
    assert.ok(source.includes('startTerrainFrame(maplibre);'), 'Packaged frame exposes its expected startup call');
    return source.replace('startTerrainFrame(maplibre);', `startTerrainFrame({ ...maplibre, Map: new Proxy(maplibre.Map, {
        construct(Target, args, newTarget) { const map = Reflect.construct(Target, args, newTarget); window.__bpbTerrainTestMap = map; return map; }
    }) });`);
};
const instrumentVectorMap = (source: string) => {
    assert.ok(source.includes('map = new maplibre.Map({'), 'Packaged 2D frame exposes its expected constructor');
    return `window.heldZoomViews = []; window.holdZoomView = false;
    window.heldSnapshots = []; window.holdSnapshotCenter = null;
    const originalSnapshot = window.createImageBitmap.bind(window);
    window.createImageBitmap = (...args) => {
        const snapshot = originalSnapshot(...args), center = window.__bpbVectorTestMap?.getCenter();
        if (!window.holdSnapshotCenter || !center || Math.abs(center.lat - window.holdSnapshotCenter[0]) > .00001 || Math.abs(center.lng - window.holdSnapshotCenter[1]) > .00001) return snapshot;
        return snapshot.then(bitmap => new Promise(resolve => window.heldSnapshots.push(() => resolve(bitmap))));
    };
    window.addEventListener('message', event => {
        if (!window.holdZoomView || event.data?.__bpbVectorMap !== true || event.data.type !== 'view') return;
        event.stopImmediatePropagation(); window.heldZoomViews.push({ data: event.data, origin: event.origin });
    });\n` + source.replace('map = new maplibre.Map({', 'map = window.__bpbVectorTestMap = new maplibre.Map({');
};
const basemap = MAPTOOLKIT_BASEMAP;
const providerOrigin = 'https://tiles.maptoolkit.org';
const chooseKeys = 'Maptoolkit';
const firefoxMode = args.includes('--firefox'), preflight = args.includes('--preflight'), liveMode = args.includes('--live'), cameraOnly = args.includes('--camera-only');
const recoveryOnly = args.includes('--recovery-only');
const cooldownOnly = args.includes('--cooldown-only');
const root = path.resolve(import.meta.dirname, '..'), resources = createResourceStack();
let failure, summary, failurePage, failureContext;
try {
    const profile = await createVerificationRoot(resources, 'bpb-vector-map-', 'vector profile');
    console.log(`Hidden vector profile ${profile}`);
    let html = await snowMapDocument();
    html = html.replace('html,body,#map{height:100%;margin:0}', 'html,body{margin:0}#map{height:440px}h1,p{margin:12px;font:16px Arial}')
        .replace('#selmap{position:absolute;top:10px;right:10px;z-index:1000}', '#map{position:relative}#selboxdiv{font:11px Tahoma,Verdana,Arial Narrow;padding:5px;top:10px;right:10px;width:170px;position:absolute;z-index:1000;background:white;border:2px solid black}')
        .replace('<body><div id="map"></div>', '<body><h1>Native map heading</h1><div id="map">')
        .replace('<select id="selmap">', '<div id="selboxdiv"><select id="selmap" aria-label="Base map">')
        .replace('</select>', '<option value="L_SECOND">Other native map</option></select></div></div><p id="following">Following native content</p>')
        .replace('</script></body>', `window.nativeChanges=0;
        window.nativeSelections=[];
        const mapType = new URLSearchParams(location.search).get('t');
        if (parent !== window || mapType === 'G') {
            const picker = document.getElementById('selmap');
            document.querySelector('h1').hidden=true;
            document.getElementById('following').hidden=true;
            document.getElementById('map').style.height='100vh';
            mapsPlaceholder.invalidateSize();
            picker.add(new Option('ArcGIS Gray Canvas', 'L_XX', true, true));
            picker.add(new Option('Topographic (OpenTopoMap)', 'L_OT'));
            picker.add(new Option('Esri Satellite', 'L_AI'));
            if (mapType === 'A') picker.add(new Option('Regional map', 'L_RO'));
        }
        const tilesFor = code => '/vector-native/'+code+'/{z}/{x}/{y}.png';
        document.getElementById('selmap').onchange=event=>{
            window.nativeChanges++;window.nativeSelections.push(event.target.value);
            window.nativeTiles.setUrl(tilesFor(event.target.value));
        };
        window.nativeTiles=L.tileLayer(tilesFor(document.getElementById('selmap').value)).addTo(mapsPlaceholder);
        </script></body>`);
    const fixture = await createBrowserFixtureServer({ temporaryRoot: profile, masterMapDocument: html, peakMapDocument: html, bigMapDocument: html } as Parameters<typeof createBrowserFixtureServer>[0]);
    resources.defer('vector HTTPS fixture', () => fixture.close());
    const origin = `https://www.peakbagger.com:${fixture.port}`;
    const extensionRoot = path.join(profile, 'extension');
    await cp(path.join(root, 'dist'), extensionRoot, { recursive: true });
    if ((terrainMode || zoomMode) && !firefoxMode) {
        const module = path.join(extensionRoot, terrainMode ? 'terrain/terrain-frame.js' : 'terrain/vector-map-frame.js');
        await writeFile(module, (terrainMode ? instrumentMap : instrumentVectorMap)(await readFile(module, 'utf8')));
    }
    const browserViewport = { width: 1280, height: 800 };
    const context = firefoxMode
        ? await launchVerificationFirefox(resources, 'vector browser', profile, { viewport: browserViewport, firefoxUserPrefs: { 'webgl.sanitize-unmasked-renderer': false } })
        : await launchVerificationChrome(resources, 'vector browser', profile, { viewport: browserViewport, ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
            hosts: [PEAKBAGGER_HOST_RULE], trustArgs: fixture.chromeTrustArgs, extension: extensionRoot });
    if (terrainMode && !firefoxMode) {
        const worker = await waitForCondition(() => context.serviceWorkers()[0], { description: 'real extension worker startup' });
        await worker.evaluate(async () => {
            await globalThis.chrome.storage.sync.set({ bpbSettings: { enable3dMap: true } });
            await globalThis.chrome.storage.local.set({ bpbDeviceSettings: { schemaVersion: 1, settings: { terrainCacheLimitMb: 0 } } });
        });
    }
    await context.addInitScript(code => { window.vectorFixtureCode = code; }, basemap.code);
    const page = await context.newPage(), errors: string[] = [], requests: string[] = [];
    failurePage = page;
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.text().startsWith('Better Peakbagger vector map:')) console.error(message.text()); });
    let mode = 'hold', tileFailures = 0, partialUrl: string | null = null; const held = new Set<(value?: unknown) => void>();
    let retrySeconds = '2';
    failureContext = () => ({ mode, partialUrl, lastRequests: requests.slice(-12) });
    const release = () => { for (const done of held) done(); held.clear(); };
    resources.defer('held vector styles', release);
    const dem = Buffer.from('UklGRoIAAABXRUJQVlA4THYAAAAv/8F/AD8gFkzyR94dhICgyHPTY/6zQwZFtW1TKqigggoqqKCC/rM/wx3R/wkI/M//A+P38h+YpefnP1DLz8t/4Fauz38gV4/Pf2DXtuc/0OvT+Y//+I/41uc/wDsv/wHdffkP4N6T/4DtvfkP0P6T/4CM/8Ef', 'base64');
    const pngTile = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPYcWDLfwAHjAMsIXX3PwAAAABJRU5ErkJggg==', 'base64');
    await context.route('**/vector-native/**', route => route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'image/png', body: pngTile }));
    const geographicPoints = [[5, 90], [75, 5], [-75, 5], [5, 5], [46.851731, -121.760395]];
    const tile = (url: string) => {
        const match = /\/fixture\/(\d+)\/(\d+)\/(\d+)\.pbf$/.exec(url); assert.ok(match, `Unexpected vector tile ${url}`);
        const [, z, x, y] = match.map(Number), scale = 2 ** z;
        const features = geographicPoints.flatMap(([lat, lon]) => {
            const worldX = (lon + 180) / 360 * scale, worldY = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * scale;
            if (Math.floor(worldX) !== x || Math.floor(worldY) !== y) return [];
            const point: [number, number] = [Math.round((worldX - x) * 4096), Math.round((worldY - y) * 4096)];
            return [{ type: 1 as const, geometry: [point], tags: {} }];
        });
        return Buffer.from(fromGeojsonVt({ land: { features: [{ type: 3, geometry: [[[0, 0], [4096, 0], [4096, 4096], [0, 4096], [0, 0]]], tags: {} }] }, probes: { features } }, { version: 2, extent: 4096 }));
    };
    const emptyTile = Buffer.from(fromGeojsonVt({ land: { features: [] }, probes: { features: [] } }, { version: 2, extent: 4096 }));
    const style: { version: number; sprite?: unknown; sources: Record<string, object>; layers: { id: string; type: string; source?: string; 'source-layer'?: string; paint?: Record<string, unknown> }[] } = { version: 8, sources: { fixture: { type: 'vector', url: `${providerOrigin}/vector.json` } }, layers: [
        { id: 'background', type: 'background', paint: { 'background-color': '#d5dec9' } },
        { id: 'land', type: 'fill', source: 'fixture', 'source-layer': 'land', paint: { 'fill-color': '#c4ddac' } },
        { id: 'probes', type: 'circle', source: 'fixture', 'source-layer': 'probes', paint: { 'circle-radius': 12, 'circle-color': '#1e64d2' } },
    ] };
    if (zoomMode) style.layers.find(layer => layer.id === 'probes')!.paint!['circle-radius'] = 20;
    if (basemap === MAPTOOLKIT_BASEMAP) {
        // The real Hiking style shades from Mapterhorn. A healthy DEM must not hide a cartography outage.
        style.sources.dem = { type: 'raster-dem', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'], tileSize: 512, encoding: 'terrarium' };
        style.layers.splice(1, 0, { id: 'relief', type: 'hillshade', source: 'dem' });
    }
    if (basemap === MAPTOOLKIT_BASEMAP) style.sprite = [{ id: 'sdf', url: 'https://icons.maptoolkit.org/sprite' }, { id: 'nature', url: 'https://icons.maptoolkit.org/nature' }];
    await context.route(url => basemap.origins.some(candidate => url.origin === candidate) || terrainMode && url.origin === 'https://tiles.mapterhorn.com', async route => {
        const url = route.request().url(); requests.push(url);
        assert.equal(route.request().headers().cookie, undefined); assert.equal(route.request().headers().referer, undefined);
        if (liveMode) return route.continue();
        if (url.startsWith('https://tiles.mapterhorn.com/')) return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'image/webp', body: dem });
        const isStyle = url === basemap.styleUrl;
        if (isStyle && mode === 'hold') await new Promise(resolve => held.add(resolve));
        if (mode === 'tile-hold' && url.endsWith('.pbf')) {
            const [, z, x, y] = /\/(\d+)\/(\d+)\/(\d+)\.pbf$/.exec(url)!.map(Number), scale = 2 ** z;
            const centerX = Math.floor((-121.760395 + 180) / 360 * scale);
            const centerY = Math.floor((1 - Math.asinh(Math.tan(46.851731 * Math.PI / 180)) / Math.PI) / 2 * scale);
            if (x !== centerX || y !== centerY) partialUrl ??= url;
            if (url === partialUrl) await new Promise(resolve => held.add(resolve));
        }
        if (url.startsWith('https://icons.maptoolkit.org/')) return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: url.endsWith('.png') ? 'image/png' : 'application/json', body: url.endsWith('.png') ? pngTile : '{}' });
        const metadata = url.endsWith('/vector.json');
        if (mode === 'partial' && url.endsWith('.pbf')) partialUrl ??= url;
        const atCenter = url.endsWith('.pbf') && (() => {
            const [, z, x, y] = /\/(\d+)\/(\d+)\/(\d+)\.pbf$/.exec(url)!.map(Number), scale = 2 ** z;
            return x === Math.floor((-121.760395 + 180) / 360 * scale) && y === Math.floor((1 - Math.asinh(Math.tan(46.851731 * Math.PI / 180)) / Math.PI) / 2 * scale);
        })();
        const tileFailed = url.endsWith('.pbf') && (mode === 'tile-error' || mode === 'partial' && url === partialUrl || mode === 'center-error' && atCenter);
        const limited = mode === 'style-limit' && isStyle || mode === 'tile-limit' && url.endsWith('.pbf');
        if (tileFailed) tileFailures++;
        try {
            await route.fulfill({ status: limited ? 429 : tileFailed || mode === 'error' && isStyle || mode === 'metadata-error' && metadata ? 503 : 200,
                headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store', ...(limited ? { 'retry-after': retrySeconds, 'access-control-expose-headers': 'Retry-After' } : {}) },
                contentType: url.endsWith('.pbf') ? 'application/x-protobuf' : 'application/json',
                body: url.endsWith('.pbf') ? mode === 'empty' ? emptyTile : tile(url) : JSON.stringify(metadata
                    ? { tilejson: '3.0.0', tiles: [`${providerOrigin}/fixture/{z}/{x}/{y}.pbf`], minzoom: 0, maxzoom: 14,
                        ...(basemap === MAPTOOLKIT_BASEMAP ? { attribution: "<a href='https://www.maptoolkit.com/copyright/' target='_blank' rel='noopener noreferrer'>&copy; Maptoolkit</a> <a href='https://www.openstreetmap.org/copyright' target='_blank' rel='noopener noreferrer'>&copy; Openstreetmap</a>" } : {}) } : style),
            });
        } catch { /* A deliberately cancelled frame no longer owns its request. */ }
    });
    if (firefoxMode) {
        await context.route(`${origin}/dist/**`, async route => {
            const shipped = await resolveFixtureFile(new URL(route.request().url()).pathname);
            assert.ok(shipped, `Packaged Firefox fixture asset exists: ${route.request().url()}`);
            const file = path.join(extensionRoot, path.relative(path.join(root, 'dist'), shipped));
            if (terrainMode && file.endsWith('/terrain-frame.js')) return route.fulfill({ body: instrumentMap(await readFile(file, 'utf8')), contentType: 'text/javascript' });
            if (zoomMode && file.endsWith('/vector-map-frame.js')) return route.fulfill({ body: instrumentVectorMap(await readFile(file, 'utf8')), contentType: 'text/javascript' });
            await route.fulfill({ path: file, contentType: file.endsWith('.html') ? 'text/html' : file.endsWith('.css') ? 'text/css' : file.endsWith('.png') ? 'image/png' : 'text/javascript' });
        });
        // Firefox exercises real Leaflet and hardware MapLibre; only extension
        // runtime/capability transport is stubbed. Chrome loads the real addon.
        await context.addInitScript(({ origin: pageOrigin, terrainMode: enableTerrain }) => { const read = (_keys: unknown, callback: ((result?: unknown) => void) | undefined) => {
            const result = { bpbSettings: { enable3dMap: enableTerrain }, bpbDeviceSettings: { schemaVersion: 1, settings: { terrainCacheLimitMb: 0 } } }; callback?.(result); return Promise.resolve(result);
        }; const event = { addListener() {}, removeListener() {} };
        const write = (_data: unknown, callback: ((result?: unknown) => void) | undefined) => { callback?.(); return Promise.resolve(); };
        (window as unknown as { chrome: unknown }).chrome = { storage: { sync: { get: read, set: write }, local: { get: read, set: write }, session: { get: read, set: write }, onChanged: event }, runtime: {
            getURL: (value: string) => `${pageOrigin}/dist/${value}`, sendMessage: async () => ({ ok: true, token: 'fixture-activation', expiresAt: Date.now() + 5000 }),
            onMessage: event,
        } }; }, { origin, terrainMode });
    }
    const open = async () => {
        await page.goto(`${origin}/map/${terrainMode ? 'BigMap' : 'MasterMap'}.aspx?t=A`);
        if (firefoxMode) {
            await page.addStyleTag({ path: path.join(extensionRoot, 'css/vector-map.css') });
            await page.addScriptTag({ path: path.join(extensionRoot, 'content/vector-map-bridge.js') });
            await page.addScriptTag({ path: path.join(extensionRoot, 'content/vector-map.js') });
            if (terrainMode) {
                await page.addStyleTag({ path: path.join(extensionRoot, 'css/terrain-map.css') });
                for (const file of ['big-map-bridge', 'big-map', 'terrain-map']) await page.addScriptTag({ path: path.join(extensionRoot, `content/${file}.js`) });
            }
        }
        await page.waitForFunction(() => !!(window as unknown as { mapsPlaceholder?: FixtureMap }).mapsPlaceholder?.getSize);
        if (!preflight) await page.locator(`#selmap option[value="${basemap.code}"]`).waitFor({ state: 'attached' });
        // The extension's first-run tab can become the active tab in this
        // disposable headless browser. Native picker defaults need page focus.
        await page.bringToFront();
        await page.evaluate(() => {
            document.addEventListener('change', event => {
                if (event.isTrusted && (event.target as FixtureElement).id === 'selmap' && (event.target as FixtureElement).value === window.vectorFixtureCode) {
                    window.vectorChosenAt = performance.now(); window.vectorFirstPaintLatency = null;
                }
            }, true);
            window.addEventListener('message', event => {
                if (event.data?.__bpbVectorMap === true && event.data.dir === 'toPage' && event.data.type === 'painted'
                    && window.vectorFirstPaintLatency == null && window.vectorChosenAt != null
                    && document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1') window.vectorFirstPaintLatency = performance.now() - window.vectorChosenAt;
            });
            window.vectorEvents = [];
            for (const type of ['keydown', 'change', 'input']) document.addEventListener(type, event => {
                if ((event.target as FixtureElement).id === 'selmap') window.vectorEvents.push({ type, key: (event as KeyboardEvent).key, trusted: event.isTrusted, value: (event.target as FixtureElement).value });
            });
            // Optional hover/focus warming is covered by its own suite. Keep
            // this fixture's elevation requests in the visible frame so all
            // synthetic DEM replies are intercepted deterministically.
            for (const type of ['mouseenter', 'focus']) document.addEventListener(type, event => {
                if ((event.target as FixtureElement | null)?.id === 'bpb-terrain-toggle') event.stopImmediatePropagation();
            }, true);
            window.vectorSettledViews = [];
            window.addEventListener('message', event => {
                if (event.source === document.querySelector<FixtureElement>('.bpb-vector-slot iframe')?.contentWindow
                    && event.data?.__bpbVectorMap === true && event.data.type === 'loaded' && event.data.view) window.vectorSettledViews.push(event.data.view);
            });
        });
    };
    await open();
    await page.evaluate(() => {
        window.vectorEvents = [];
        for (const type of ['keydown', 'change', 'input']) document.addEventListener(type, event => {
            if ((event.target as FixtureElement).id === 'selmap') window.vectorEvents.push({ type, key: (event as KeyboardEvent).key, trusted: event.isTrusted, value: (event.target as FixtureElement).value });
        }, true);
    });
    const renderer = await page.evaluate(() => {
        const gl = document.createElement('canvas').getContext('webgl2');
        if (!gl) return null;
        const debug = gl.getExtension('WEBGL_debug_renderer_info');
        const result = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        gl.getExtension('WEBGL_lose_context')?.loseContext(); return result;
    });
    assert.ok(renderer && !/swiftshader|llvmpipe|software/i.test(renderer), `Hardware renderer required; got ${renderer}`);
    const verifyPicker = async () => {
        const boxes = await page.evaluate(() => ['#map', '#selboxdiv', '#selmap'].map(selector => {
            const r = document.querySelector(selector)!.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        }));
        const [map, surround, picker] = boxes;
        assert.ok(picker.left >= surround.left && picker.right <= surround.right && picker.top >= surround.top && picker.bottom <= surround.bottom,
            `Basemap picker must fit its native surround: ${JSON.stringify(boxes)}`);
        assert.ok(surround.left >= map.left && surround.right <= map.right, `Picker surround must fit the map: ${JSON.stringify(boxes)}`);
        const groups = await page.locator('#selmap').evaluate(select => [...select.children].filter(child => child.localName === 'optgroup')
            .map(group => [(group as HTMLOptGroupElement).label, ...[...group.children].map(option => option.textContent)]));
        assert.deepEqual(groups, [[ADDED_BASEMAPS_LABEL, basemap.name]], 'the menu says who adds this map');
    };
    const verifyPickerLayouts = async () => {
        let cases = 0;
        for (const [width, zoom] of [[1280, 1], [375, 1], [1280, 2], [375, 2]] as [number, number][]) {
            await page.setViewportSize({ width, height: 800 }); await open();
            await page.evaluate(pageZoom => { document.body.style.zoom = pageZoom as unknown as string; mapsPlaceholder.invalidateSize(); }, zoom);
            for (const theme of ['light', 'dark']) {
                await page.evaluate(pageTheme => { document.documentElement.dataset.bpbTheme = pageTheme; }, theme);
                await verifyPicker(); cases++;
                if (process.env.BPB_VECTOR_SCREENSHOTS) {
                    await mkdir(process.env.BPB_VECTOR_SCREENSHOTS, { recursive: true });
                    await page.screenshot({ path: path.join(process.env.BPB_VECTOR_SCREENSHOTS, `${firefoxMode ? 'firefox' : 'chrome'}-picker-${width}-${zoom}-${theme}.png`) });
                }
            }
        }
        return cases;
    };
    const verifyProgressive = async () => {
        mode = 'tile-hold'; partialUrl = null; await open();
        const started = performance.now();
        await page.locator('#selmap').focus(); await page.keyboard.type(chooseKeys);
        await waitForCondition(() => held.size, { description: 'a held secondary vector tile' });
        await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1', null, { timeout: 5000 });
        assert.ok(held.size > 0, 'Usable map appears before the delayed secondary tile finishes');
        assert.equal(await page.evaluate(() => mapsPlaceholder.hasLayer(nativeTiles)), false, 'Visible progressive map replaces the fallback');
        const firstLatency = await page.evaluate(() => window.vectorFirstPaintLatency);
        assert.ok(Number.isFinite(firstLatency) && firstLatency! >= 0, 'Initial paint must be measured after the trusted choice');
        const firstPaintMs = Math.round(firstLatency!), firstDriverElapsedMs = Math.round(performance.now() - started);
        mode = 'ready'; release(); await verifyPicker();
        const frame = page.frames().find(item => /\/terrain\/vector.html/.test(item.url())); assert.ok(frame);
        const styles = requests.filter(url => url === basemap.styleUrl).length;
        await page.locator('#selmap').selectOption('L_FIX');
        await page.waitForFunction(() => !document.querySelector<FixtureElement>('.bpb-vector-slot'));
        await page.evaluate(() => { mapsPlaceholder.panBy([60, 20], { animate: false }); });
        assert.equal(await page.evaluate(() => mapsPlaceholder.hasLayer(nativeTiles)), true);
        const resumed = performance.now();
        if (firefoxMode) {
            await page.locator('#selmap').focus();
            if (basemap === MAPTOOLKIT_BASEMAP) await page.keyboard.press('End');
            else { await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); }
        } else { await page.locator('#selmap').click(); await page.keyboard.type(chooseKeys); await page.keyboard.press('Enter'); }
        await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1');
        const warmLatency = await page.evaluate(() => window.vectorFirstPaintLatency);
        assert.ok(Number.isFinite(warmLatency) && warmLatency! >= 0, 'Warm paint must be measured after the trusted choice');
        const warmPaintMs = Math.round(warmLatency!);
        const driverElapsedMs = Math.round(performance.now() - resumed);
        assert.equal(page.frames().find(item => /\/terrain\/vector.html/.test(item.url())), frame, 'Layer reselection reuses its initialized renderer');
        assert.equal(requests.filter(url => url === basemap.styleUrl).length, styles, 'Warm selection reuses its validated style');
        await verifyPicker(); await verifyCredits();
        return { cases: 2, firstPaintMs, warmPaintMs, driverElapsedMs, firstDriverElapsedMs };
    };
    // Stats names the engines from the layer the vector adapter really installs,
    // through its first frame, a failure and a switch back to Leaflet's own tiles.
    const verifyStats = async () => {
        const panel = page.locator('.bpb-map-stats'), engine = panel.locator('[data-stat="renderer"] dd');
        const reads = (value: string, description: string) => waitForCondition(async () => await engine.textContent() === value, { description });
        const painted = () => page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1', null, { timeout: 8000 });
        const choose = async () => { await page.locator('#selmap').focus(); await page.keyboard.type(chooseKeys); };
        let cases = 0;
        for (const [width, theme] of [[1280, 'light'], [375, 'dark']] as const) {
            release(); await page.setViewportSize({ width, height: 800 }); mode = 'hold'; await open();
            await page.evaluate(value => { document.documentElement.dataset.bpbTheme = value; }, theme);
            const map = (await page.locator('#map').boundingBox())!;
            await page.mouse.click(map.x + map.width * .4, map.y + map.height * .6, { button: 'right' });
            await page.locator('.bpb-map-location-stats').click(); await panel.waitFor({ state: 'visible' });
            const disclosure = panel.locator('[aria-expanded]');
            if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
            assert.equal(await engine.textContent(), 'Leaflet'); const before = await panel.boundingBox();
            await choose(); await waitForCondition(() => held.size, { description: 'the vector style is held' });
            assert.equal(await engine.textContent(), 'Leaflet', 'Leaflet tiles are still on screen while the vector map loads');
            mode = 'ready'; release(); await painted(); await reads('Leaflet + MapLibre', 'Stats names both engines once MapLibre has drawn');
            assert.deepEqual(await panel.boundingBox(), before, `the longer engine name neither wraps nor moves Stats at ${width}`);
            assert.equal(await panel.locator('[data-stat="tiles"]').innerText().then(text => text.replace(/\s+/g, ' ')), 'Slope tiles Up to zoom 15');
            assert.deepEqual(await panel.evaluate(node => [...node.querySelectorAll<HTMLElement>('dt, dd')]
                .filter(item => item.getClientRects().length && item.scrollWidth > item.clientWidth + 1).map(item => item.textContent)), [], `no clipped Stats text at ${width}`);
            if (process.env.BPB_VECTOR_SCREENSHOTS) {
                await mkdir(process.env.BPB_VECTOR_SCREENSHOTS, { recursive: true });
                await page.screenshot({ path: path.join(process.env.BPB_VECTOR_SCREENSHOTS, `stats-${width}-${theme}.png`) });
            }
            mode = 'tile-error'; await page.evaluate(() => mapsPlaceholder.setView([-30, 100], 10, { animate: false }));
            await page.locator('.bpb-vector-status button[data-bpb-vector-map]').waitFor({ state: 'visible', timeout: 6000 });
            await reads('Leaflet', 'a failed vector map returns Stats to Leaflet');
            mode = 'ready'; await page.locator('.bpb-vector-status button[data-bpb-vector-map]').press('Enter'); await painted(); await reads('Leaflet + MapLibre', 'Stats follows the recovered vector map');
            await page.locator('#selmap').selectOption('L_FIX'); await reads('Leaflet', 'a raster basemap is Leaflet alone'); cases++;
        }
        await page.setViewportSize(browserViewport);
        return cases;
    };
    const verifyCredits = async () => {
        if (basemap !== MAPTOOLKIT_BASEMAP) return;
        const result = await page.evaluate(async () => {
            const logo = document.querySelector<FixtureElement>('.bpb-vector-maptoolkit-logo'), credits = document.querySelector<FixtureElement>('.bpb-vector-credits');
            const image = new Image(); image.src = window.getComputedStyle(logo!).backgroundImage.slice(5, -2); await image.decode();
            const box = (element: Element) => { const r = element.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
            return { logoHeight: logo!.offsetHeight, imageWidth: image.naturalWidth, links: [...credits!.querySelectorAll('a')].map(a => a.href),
                logo: box(logo!), credits: box(credits!), map: box(document.getElementById('map')!), zoom: box(document.querySelector<FixtureElement>('.leaflet-control-zoom')!),
                nativeVisibility: window.getComputedStyle(document.querySelector<FixtureElement>('.leaflet-control-attribution:not(.bpb-vector-credits)')!).visibility };
        });
        assert.ok(result.logoHeight >= 24 && result.imageWidth > 0, 'Official logo is loaded at its required minimum size');
        assert.deepEqual(result.links, ['https://www.maptoolkit.com/copyright/', 'https://www.openstreetmap.org/copyright', 'https://mapterhorn.com/attribution/']);
        for (const name of ['logo', 'credits'] as const) {
            const box = result[name]; assert.ok(box.left >= result.map.left - 1 && box.right <= result.map.right + 1 && box.top >= result.map.top - 1 && box.bottom <= result.map.bottom + 1, `${name} stays inside the map: ${JSON.stringify(result)}`);
            assert.ok(box.right <= result.zoom.left || box.bottom <= result.zoom.top || box.left >= result.zoom.right || box.top >= result.zoom.bottom, `${name} does not cover native zoom controls: ${JSON.stringify(result)}`);
        }
        assert.ok(result.logo.bottom <= result.credits.top, 'Logo and copyright do not overlap');
        assert.equal(result.nativeVisibility, 'hidden', 'Native credits reserve their layout without covering provider credits');
        const trigger = page.locator('.bpb-layers-trigger');
        if (await trigger.count()) {
            await trigger.click(); const menu = page.locator('.bpb-layers-panel'); await menu.waitFor({ state: 'visible' });
            const panel = await menu.boundingBox(), logo = await page.locator('.bpb-vector-maptoolkit-logo').boundingBox();
            assert.ok(panel!.y + panel!.height <= logo!.y - 4, 'Open overlays cannot cover the provider logo');
            await trigger.click(); await page.locator('#selmap').focus();
        }
    };
    // Peakbagger's scale sits where a longer credit line ends on a narrow map.
    const verifyCreditFit = async () => {
        let cases = 0;
        for (const [width, theme, zoom, lifted] of [[1280, 'light', 1, false], [1280, 'dark', 2, false], [375, 'dark', 1, false], [320, 'light', 1, true]] as const) {
            mode = 'ready'; await page.setViewportSize({ width, height: 800 }); await open();
            await page.evaluate(value => {
                document.documentElement.dataset.bpbTheme = value.theme; document.body.style.zoom = String(value.zoom); mapsPlaceholder.invalidateSize();
                (window as unknown as { L: { control: { scale(): { addTo(map: FixtureMap): void } } } }).L.control.scale().addTo(mapsPlaceholder);
            }, { theme, zoom });
            const boxes = () => page.evaluate(() => Object.fromEntries(['.bpb-vector-credits', '.leaflet-control-scale', '.leaflet-control-zoom', '.bpb-vector-maptoolkit-logo'].map(selector => {
                const rect = document.querySelector(selector)!.getBoundingClientRect(); return [selector, { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }];
            })));
            // Measured from the map's edge, so a page still settling above it cannot matter.
            const gap = () => page.evaluate(() => Math.round(document.getElementById('map')!.getBoundingClientRect().bottom - document.querySelector('.leaflet-control-scale')!.getBoundingClientRect().bottom));
            const before = await gap();
            await page.locator('#selmap').focus(); await page.keyboard.type(chooseKeys);
            await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1');
            const clear = async () => { const all = Object.values(await boxes());
                return all.every((a, index) => all.slice(index + 1).every(b => a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom)); };
            await waitForCondition(clear, { description: `credits, logo, scale and zoom buttons stay apart at ${width}, ${zoom}` });
            assert.equal(await gap() > before, lifted, `the scale moves only when the credits reach it: ${width}`);
            if (process.env.BPB_VECTOR_SCREENSHOTS) {
                await mkdir(process.env.BPB_VECTOR_SCREENSHOTS, { recursive: true });
                await page.locator('#map').screenshot({ path: path.join(process.env.BPB_VECTOR_SCREENSHOTS, `${firefoxMode ? 'firefox' : 'chrome'}-credits-${width}-${zoom}.png`) });
            }
            await page.locator('#selmap').selectOption('L_FIX');
            await waitForCondition(async () => await gap() === before, { description: `the scale returns at ${width}` }); cases++;
        }
        await page.setViewportSize(browserViewport);
        return cases;
    };
    // The menu may already be open when the logo arrives with its basemap.
    const verifyMenuClearance = async () => {
        let cases = 0;
        for (const [width, height, zoom] of [[1280, 300, 1], [375, 440, 1], [1280, 440, 2]] as const) for (const openFirst of [true, false]) {
            mode = 'ready'; await page.setViewportSize({ width, height: 800 }); await open();
            await page.evaluate(value => { document.body.style.zoom = String(value.zoom); document.getElementById('map')!.style.height = `${value.height}px`; mapsPlaceholder.invalidateSize(); }, { height, zoom });
            const trigger = page.locator('.bpb-layers-trigger'), menu = page.locator('.bpb-layers-panel');
            await trigger.waitFor(); if (openFirst) await trigger.click();
            await page.locator('#selmap').focus(); await page.keyboard.type(chooseKeys);
            await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1');
            if (!openFirst) await trigger.click();
            await waitForCondition(async () => { const panel = await menu.boundingBox(), logo = await page.locator('.bpb-vector-maptoolkit-logo').boundingBox();
                return !!panel && !!logo && panel.y + panel.height <= logo.y - 4; }, { description: `the Overlays menu ends above the logo: ${JSON.stringify({ width, height, zoom, openFirst })}` });
            cases++;
        }
        await page.setViewportSize(browserViewport);
        return cases;
    };
    const verifyCameraAlignment = async () => {
        mode = 'ready'; await open();
        await page.locator('#selmap').focus(); await page.keyboard.type(chooseKeys);
        await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1');
        const cameras = [
            { center: [0, 0], zoom: 0, point: [5, 90] },
            { center: [0, 0], zoom: 1, point: [5, 90] },
            { center: [80, 0], zoom: 3, point: [75, 5] },
            { center: [-80, 0], zoom: 3, point: [-75, 5] },
            { center: [0, 0], zoom: 3, point: [5, 5] },
        ];
        for (const camera of cameras) {
            await page.evaluate(value => { nativePeak.setLatLng(value.point); mapsPlaceholder.setView(value.center, value.zoom, { animate: false }); }, camera);
            await waitForCondition(async () => {
                const pngData = (await page.locator('#map').screenshot()).toString('base64');
                return page.evaluate(async ({ data, point }) => {
                    const image = new Image(); image.src = 'data:image/png;base64,' + data; await image.decode();
                    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
                    const context2d = canvas.getContext('2d'); context2d!.drawImage(image, 0, 0);
                    const target = mapsPlaceholder.latLngToContainerPoint(point), bounds = document.getElementById('map')!.getBoundingClientRect();
                    const pixels = [[10, 0], [-10, 0], [0, 10], [0, -10]].map(([dx, dy]) => [...context2d!.getImageData(
                        Math.round((target.x + dx) * image.width / bounds.width), Math.round((target.y + dy) * image.height / bounds.height), 1, 1).data]);
                    return { pixels, point: target, nativeZoom: mapsPlaceholder.getZoom() };
                }, { data: pngData, point: camera.point });
            }, { description: `geographic vector/native alignment ${JSON.stringify(camera)}`, timeoutMs: 5000,
                isReady: result => result.pixels.every(pixel => [30, 100, 210].every((value, channel) => Math.abs(pixel[channel] - value) <= 8)) });
            if (process.env.BPB_VECTOR_SCREENSHOTS) {
                await mkdir(process.env.BPB_VECTOR_SCREENSHOTS, { recursive: true });
                await page.screenshot({ path: path.join(process.env.BPB_VECTOR_SCREENSHOTS, `${firefoxMode ? 'firefox' : 'chrome'}-camera-${camera.center[0]}-${camera.zoom}.png`) });
            }
        }
        return cameras.length;
    };
    const verifyZoomContinuity = async () => {
        let cases = 0, samples = 0, animatedSamples = 0;
        const sample = async (label: string) => {
            const bounds = await page.locator('#map').boundingBox(), viewport = page.viewportSize();
            const clip = { x: Math.max(0, bounds!.x), y: Math.max(0, bounds!.y), width: 0, height: 0 };
            clip.width = Math.min(viewport!.width, bounds!.x + bounds!.width) - clip.x;
            clip.height = Math.min(viewport!.height, bounds!.y + bounds!.height) - clip.y;
            const png = decodePng(await page.screenshot({ clip }));
            const alignment: { points: { count: number; x: number; y: number; unclipped: boolean }[]; animated?: boolean; native?: boolean; zoom?: number } = (() => {
                const { pixels } = png;
                const colors = [[30, 100, 210], [208, 32, 208]].map(rgb => ({ rgb, count: 0, x: 0, y: 0, minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }));
                for (let row = 0; row < png.height; row++) for (let col = 0; col < png.width; col++) {
                    const i = (row * png.width + col) * png.bpp;
                    for (const color of colors) if (color.rgb.every((value, channel) => Math.abs(pixels[i + channel] - value) < 8)) {
                        color.count++; color.x += col; color.y += row; color.minX = Math.min(color.minX, col); color.maxX = Math.max(color.maxX, col); color.minY = Math.min(color.minY, row); color.maxY = Math.max(color.maxY, row);
                    }
                }
                return { points: colors.map(color => ({ count: color.count, x: (color.minX + color.maxX) / 2 * clip.width / png.width, y: (color.minY + color.maxY) / 2 * clip.width / png.width,
                    unclipped: color.minX > 0 && color.maxX < png.width - 1 && color.minY > 0 && color.maxY < png.height - 1 })) };
            })();
            Object.assign(alignment, await page.evaluate(() => ({ animated: !!mapsPlaceholder._animatingZoom, native: mapsPlaceholder.hasLayer(nativeTiles), zoom: mapsPlaceholder.getZoom() })));
            const [vector, native] = alignment.points;
            if (Math.hypot(vector.x - native.x, vector.y - native.y) > 4) console.log(JSON.stringify({ label, geometry: await page.evaluate(() => {
                const slot = document.querySelector<FixtureElement>('.bpb-vector-slot'), peakPath = nativePeak.getElement(), svg = peakPath.ownerSVGElement;
                let layer!: FixtureLayer; mapsPlaceholder.eachLayer(item => { if (item.options?.bpbVector) layer = item; });
                return { elements: ([slot, layer.surface, svg] as Element[]).map(element => ({ tag: element!.tagName, style: element!.getAttribute('style'), class: element!.getAttribute('class'), transform: window.getComputedStyle(element).transform, transition: window.getComputedStyle(element).transition })),
                    paint: layer.painted, path: peakPath.getAttribute('d'), trace: window.zoomTrace.filter(item => item.delta > 4).slice(-5) };
            }) }));
            assert.ok(vector.count > 20 && native.count > 20, `Zoom retains painted map and native marker: ${label} ${JSON.stringify(alignment)}`);
            assert.ok(vector.unclipped && native.unclipped, `Pixel probes must remain fully visible: ${label}`);
            assert.ok(Math.hypot(vector.x - native.x, vector.y - native.y) <= 4,
                `Vector map jumps away from the native peak during zoom: ${label} ${JSON.stringify(alignment)}`);
            assert.equal(alignment.native, false, 'Zoom must not flash the native raster');
            samples++; if (alignment.animated) animatedSamples++;
            return alignment;
        };
        const layouts = [[1280, 1, 'light'], [375, 1, 'dark'], [1280, 2, 'light'], [375, 2, 'dark']] as [number, number, string][];
        for (const [width, textZoom, theme] of Array.from({ length: 3 }, () => layouts).flat()) {
            await page.setViewportSize({ width, height: 800 }); mode = 'ready'; await open();
            await page.evaluate(({ textZoom: pageZoom, theme: pageTheme }) => {
                document.body.style.zoom = pageZoom as unknown as string; document.documentElement.dataset.bpbTheme = pageTheme; mapsPlaceholder.invalidateSize();
                nativePeak.setStyle({ color: '#d020d0', fillColor: '#d020d0' });
                mapsPlaceholder.setView([46.851731, -121.760395 - .04 / pageZoom], 10, { animate: false });
            }, { textZoom, theme });
            await page.locator('#selmap').focus(); await page.keyboard.type(chooseKeys);
            await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1');
            const frame = page.frames().find(item => /\/terrain\/vector.html/.test(item.url())); assert.ok(frame);
            await page.evaluate(() => {
                window.zoomTrace = [];
                const trace = () => {
                    let layer!: FixtureLayer; mapsPlaceholder.eachLayer(item => { if (item.options?.bpbVector) layer = item; });
                    if (layer?.painted) {
                        const paint = layer.painted, point = nativePeak.getLatLng(), surface = layer.surface.getBoundingClientRect(), marker = nativePeak.getElement().getBoundingClientRect();
                        const mercator = (lat: number) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2;
                        const scale = 512 * 2 ** paint.view.zoom;
                        const x = surface.left + (paint.width / 2 + (point.lng - paint.view.center[1]) / 360 * scale) / paint.width * surface.width;
                        const y = surface.top + (paint.height / 2 + (mercator(point.lat) - mercator(paint.view.center[0])) * scale) / paint.height * surface.height;
                        window.zoomTrace.push({ delta: Math.hypot(x - marker.x - marker.width / 2, y - marker.y - marker.height / 2),
                            animated: !!mapsPlaceholder._animatingZoom, transform: window.getComputedStyle(layer.element).transform,
                            nativeTransform: window.getComputedStyle(nativePeak.getElement().ownerSVGElement!).transform });
                        if (window.zoomTrace.length > 512) window.zoomTrace.shift();
                    }
                    window.requestAnimationFrame(trace);
                }; window.requestAnimationFrame(trace);
            });
            for (const [direction, target] of [['in', 11], ['out', 10], ['wheel', 11]] as [string, number][]) {
                await frame.evaluate(() => { window.holdZoomView = true; });
                const button = page.locator(`.leaflet-control-zoom-${direction === 'wheel' ? 'in' : direction}`);
                await button.scrollIntoViewIfNeeded();
                await sample(`${width}/${textZoom} before ${direction}`);
                const click = direction === 'wheel' ? (async () => {
                    const marker = await page.locator('.leaflet-interactive').first().boundingBox();
                    await page.mouse.move(marker!.x + marker!.width / 2 + 10, marker!.y + marker!.height / 2);
                    await page.mouse.wheel(0, -1);
                })() : button.click();
                const deadline = Date.now() + 5000;
                let state;
                do { state = await sample(`${width}/${textZoom} ${direction}`); }
                while ((state.zoom !== target || state.animated) && Date.now() < deadline);
                await click;
                assert.equal(state.zoom, target); assert.equal(state.animated, false);
                await frame.waitForFunction(() => window.heldZoomViews.length > 0);
                await sample(`${width}/${textZoom} delayed ${direction}`);
                await frame.evaluate(() => {
                    window.holdZoomView = false;
                    for (const item of window.heldZoomViews.splice(0)) window.dispatchEvent(new MessageEvent('message', { data: item.data, origin: item.origin, source: parent }));
                });
                await page.waitForFunction(() => {
                    const surface = document.querySelector<FixtureElement>('.bpb-vector-surface'); return surface && Math.abs(new window.DOMMatrix(window.getComputedStyle(surface).transform).a - 1) < .001;
                });
                await sample(`${width}/${textZoom} handed off ${direction}`);
                const failures = await page.evaluate(() => window.zoomTrace.filter(item => item.delta > 4));
                assert.deepEqual(failures, [], `Every measured paint stays aligned through zoom: ${width}/${textZoom}`);
                cases++;
            }
        }
        assert.ok(animatedSamples > 0, 'Actual intermediate animation frames must be inspected');
        const frame = page.frames().find(item => /\/terrain\/vector.html/.test(item.url()));
        const original = await page.evaluate(() => ({ center: [mapsPlaceholder.getCenter().lat, mapsPlaceholder.getCenter().lng], zoom: mapsPlaceholder.getZoom() }));
        await page.evaluate(() => {
            window.staleSceneRejected = false;
            window.addEventListener('message', event => {
                if (event.data?.dir !== 'toPage' || event.data.type !== 'painted' || event.data.view?.center[0] !== 5) return;
                mapsPlaceholder.eachLayer(layer => { if (layer.options?.bpbVector) window.staleSceneRejected = layer.painted?.view.center[0] !== 5; });
            });
        });
        await frame!.evaluate(() => { window.holdSnapshotCenter = [5, 5]; });
        await page.evaluate(() => { mapsPlaceholder.setView([5, 5], mapsPlaceholder.getZoom(), { animate: false }); });
        await frame!.waitForFunction(() => window.heldSnapshots.length > 0);
        await page.evaluate(value => { mapsPlaceholder.setView(value.center, value.zoom, { animate: false }); }, original);
        await frame!.evaluate(() => { window.holdSnapshotCenter = null; for (const resolve of window.heldSnapshots.splice(0)) resolve(); });
        await page.waitForFunction(() => window.staleSceneRejected);
        await sample('late distant image after camera reversal'); cases++;
        const queuedProvider = await page.evaluate(otherProvider => {
            const select = (document.getElementById('selmap') as FixtureElement | null), chosen = select!.value;
            window.dispatchEvent(new MessageEvent('message', { source: window, origin: window.location.origin,
                data: { __bpbVectorMap: true, dir: 'toPage', type: 'error', id: select!.dataset.bpbVectorMap, basemap: otherProvider } }));
            return { chosen, selected: select!.value, visible: document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1',
                errorHidden: document.querySelector<FixtureElement>('.bpb-vector-status')!.hidden };
        }, 'retired-provider');
        assert.equal(queuedProvider.selected, queuedProvider.chosen, 'A queued error from a different provider cannot reset this choice');
        assert.ok(queuedProvider.visible && queuedProvider.errorHidden, 'The current cartography survives an outgoing provider error');
        return { cases, samples, animatedSamples };
    };
    const verifyProviderRecovery = async () => {
        const geometry = () => page.evaluate(() => ({ scroll: scrollY, boxes: ['h1', '#map', '#selmap', '#following', '.leaflet-control-zoom'].map(selector => {
            const rect = document.querySelector(selector)!.getBoundingClientRect(); return [rect.x, rect.y, rect.width, rect.height];
        }) }));
        const stable = async (baseline: { boxes: number[][]; [field: string]: unknown }) => {
            const actual = await geometry(); assert.equal(actual.scroll, baseline.scroll);
            actual.boxes.forEach((rect, index) => rect.forEach((value, dimension) => assert.ok(Math.abs(value - baseline.boxes[index][dimension]) <= 1, `Recovery shifted box ${index}/${dimension}`)));
        };
        const activate = async () => { await page.locator('#selmap').focus(); await page.keyboard.type(chooseKeys); await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1'); };
        const screenshot = async (name: string) => { if (process.env.BPB_VECTOR_SCREENSHOTS) { await mkdir(process.env.BPB_VECTOR_SCREENSHOTS, { recursive: true }); await page.screenshot({ path: path.join(process.env.BPB_VECTOR_SCREENSHOTS, `${firefoxMode ? 'firefox' : 'chrome'}-recovery-${name}.png`) }); } };
        let cases = 0;
        for (const [width, theme, zoom] of [[1280, 'light', 1], [375, 'dark', 1], [1280, 'light', 2]] as [number, string, number][]) {
            await page.setViewportSize({ width, height: 800 }); mode = 'ready'; await open();
            await page.evaluate(value => { document.documentElement.dataset.bpbTheme = value.theme; document.body.style.zoom = value.zoom as unknown as string; mapsPlaceholder.invalidateSize(); }, { theme, zoom });
            await activate(); const baseline = await geometry(); mode = 'tile-error';
            await page.evaluate(() => mapsPlaceholder.setView([-30, 100], 10, { animate: false }));
            await page.locator('.bpb-vector-status button[data-bpb-vector-map]').waitFor({ state: 'visible', timeout: 6000 });
            assert.equal(await page.evaluate(() => mapsPlaceholder.hasLayer(nativeTiles)), true, 'A wholly failed viewport restores native imagery');
            assert.equal(await page.locator('.bpb-vector-slot iframe').count(), 0); await stable(baseline); await screenshot(`${width}-${zoom}-error`);
            const retry = page.locator('.bpb-vector-status button[data-bpb-vector-map]');
            mode = 'hold'; await retry.focus();
            // At 200% zoom the user first scrolls/focuses the offscreen action.
            // Its active reading position is the baseline for the async change.
            const before = await retry.boundingBox(), retryBaseline = await geometry();
            await page.keyboard.press('Enter');
            await waitForCondition(() => held.size, { description: 'post-load outage retry is pending' });
            const during = await retry.boundingBox();
            for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(before![key] - during![key]) <= 1, `Outage Retry moved: ${key}`);
            assert.equal(await retry.evaluate(element => document.activeElement === element), true); await stable(retryBaseline);
            mode = 'ready'; release(); await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1');
            assert.equal(await page.evaluate(() => mapsPlaceholder.hasLayer(nativeTiles)), false); await stable(retryBaseline); await screenshot(`${width}-${zoom}-recovered`); cases++;
        }
        await page.setViewportSize({ width: 1280, height: 800 }); mode = 'empty'; await open(); await activate();
        assert.equal(await page.locator('.bpb-vector-status').evaluate(element => (element as HTMLElement).hidden), true, 'Valid empty tiles stay healthy');
        const failuresBefore = tileFailures; mode = 'tile-error';
        await page.evaluate(() => mapsPlaceholder.panBy([512, 0], { animate: false }));
        await waitForCondition(() => tileFailures > failuresBefore, { description: 'mixed cached-empty/new failed tiles' });
        await page.waitForFunction(() => window.vectorSettledViews.some(view => {
            const center = mapsPlaceholder.getCenter().wrap(); return Math.abs(view.center[0] - center.lat) < 1e-7 && Math.abs(view.center[1] - center.lng) < 1e-7;
        }));
        assert.equal(await page.locator('.bpb-vector-slot').evaluate(element => element.style.opacity), '1', 'Cached empty tiles remain usable beside failures'); cases++;
        partialUrl = null; mode = 'partial'; await open(); await activate();
        assert.ok(partialUrl); assert.equal(await page.locator('.bpb-vector-status').evaluate(element => (element as HTMLElement).hidden), true, 'Partial tile loss preserves usable output'); cases++;
        const centerFailures = tileFailures; mode = 'center-error'; await open();
        const centerStart = Date.now(); await activate();
        assert.ok(tileFailures > centerFailures, 'The fixture failed the center tile');
        assert.ok(Date.now() - centerStart < 10000, `A failed center tile waited for the deadline: ${Date.now() - centerStart} ms`);
        assert.equal(await page.locator('.bpb-vector-status').evaluate(element => (element as HTMLElement).hidden), true, 'A failed center tile keeps its usable neighbors'); cases++;
        mode = 'metadata-error'; await open(); await page.locator('#selmap').focus(); await page.keyboard.type(chooseKeys);
        await page.locator('.bpb-vector-status button[data-bpb-vector-map]').waitFor({ state: 'visible', timeout: 6000 });
        assert.equal(await page.evaluate(() => mapsPlaceholder.hasLayer(nativeTiles)), true, 'Failed TileJSON is unavailable, not a valid empty viewport'); cases++;
        return cases;
    };
    const verifyProviderCooldown = async () => {
        let cases = 0;
        for (const [width, theme, zoom, limit] of [[1280, 'light', 1, 'style-limit'], [375, 'dark', 1, 'tile-limit'], [1280, 'light', 2, 'style-limit']] as [number, string, number, string][]) {
            await page.setViewportSize({ width, height: 800 }); mode = limit; retrySeconds = cases === 0 ? '120' : '3'; await open();
            await page.evaluate(value => { document.documentElement.dataset.bpbTheme = value.theme; document.body.style.zoom = value.zoom as unknown as string; mapsPlaceholder.invalidateSize(); }, { theme, zoom });
            await page.locator('#selmap').focus(); await page.keyboard.type(chooseKeys);
            const retry = page.locator('.bpb-vector-status button[data-bpb-vector-map]'); await retry.waitFor({ state: 'visible' });
            await page.waitForFunction(() => !document.querySelector<FixtureElement>('.bpb-vector-slot iframe'));
            assert.equal(await retry.getAttribute('aria-disabled'), 'true', 'Retry-After must survive renderer disposal');
            assert.match(await page.locator('.bpb-vector-status').innerText(), new RegExp(`${basemap.provider} is busy\\. Retry after`));
            assert.equal(await page.evaluate(() => mapsPlaceholder.hasLayer(nativeTiles)), true);
            await retry.focus(); const bounds = await retry.boundingBox();
            const geometry = () => page.evaluate(() => ({ scroll: scrollY, boxes: ['h1', '#map', '#selmap', '#following', '.leaflet-control-zoom'].map(selector => {
                const rect = document.querySelector(selector)!.getBoundingClientRect(); return [rect.x, rect.y, rect.width, rect.height];
            }) }));
            const baseline = await geometry(), count = requests.length;
            const stable = async () => {
                const actual = await geometry(); assert.equal(actual.scroll, baseline.scroll);
                actual.boxes.forEach((rect, index) => rect.forEach((value, dimension) => assert.ok(Math.abs(value - baseline.boxes[index][dimension]) <= 1, `Cooldown shifted box ${index}/${dimension}`)));
            };
            await page.keyboard.press('Enter'); await page.keyboard.press('Space'); await retry.click({ force: true });
            assert.equal(await retry.evaluate(element => document.activeElement === element), true);
            await page.evaluate(() => document.querySelector<FixtureElement>('.bpb-vector-status button[data-bpb-vector-map]')!.click());
            // The deadline also guards activation if the disabled hint changes.
            await retry.evaluate(element => element.setAttribute('aria-disabled', 'false')); await retry.click({ force: true });
            await retry.evaluate(element => element.setAttribute('aria-disabled', 'true'));
            assert.equal(requests.length, count, 'Retry cannot bypass the cooldown');
            const actual = await retry.boundingBox();
            for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(bounds![key] - actual![key]) <= 1, `Cooldown moved Retry: ${key}`);
            await stable();
            if (process.env.BPB_VECTOR_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.BPB_VECTOR_SCREENSHOTS, `${firefoxMode ? 'firefox' : 'chrome'}-cooldown-${width}-${zoom}.png`) });
            if (cases === 0) {
                // Prove the full 120-second header is retained without sleeping
                // through it. Short cases below exercise real timer expiry.
                cases++; continue;
            }
            mode = 'ready';
            await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-status button[data-bpb-vector-map]')?.getAttribute('aria-disabled') === 'false', null, { timeout: 6000 });
            assert.equal(requests.length, count, 'Expiry does not automatically replay requests');
            const expired = await retry.boundingBox();
            for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(bounds![key] - expired![key]) <= 1, `Expiry moved Retry: ${key}`);
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1');
            await stable(); assert.ok(requests.length > count); cases++;
        }
        return cases;
    };
    const verifyTerrain = async () => {
        const toggle = page.locator('#bpb-terrain-toggle');
        const readyToggle = async () => { await toggle.waitFor({ state: 'visible' }); await page.waitForFunction(() => {
            const button = (document.getElementById('bpb-terrain-toggle') as FixtureElement | null); return button && !button.disabled && button.getAttribute('aria-disabled') !== 'true';
        }); };
        const openTerrain = async (fromVector = true) => {
            mode = 'ready'; await open(); await readyToggle();
            if (fromVector) { await page.locator('#selmap').focus(); await page.keyboard.type(chooseKeys); await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1'); }
            await toggle.click();
            await page.waitForFunction(() => (document.getElementById('bpb-terrain-toggle') as FixtureElement | null)?.textContent.trim() === '2D');
            const frame = page.frames().find(item => /\/terrain\/terrain.html/.test(item.url())); assert.ok(frame);
            await frame.waitForFunction(() => !!window.__bpbTerrainTestMap?.getLayer('bpb-route'));
            return frame;
        };
        const readyVector = (frame: Frame) => frame.waitForFunction((id: string) => document.querySelector<FixtureElement>('.bpb-terrain-picker')?.value === id
            && window.__bpbTerrainTestMap?.getStyle().layers.some(layer => layer.id.startsWith('bpb-vector:')), basemap.id);
        const geometry = (frame: Frame) => frame.evaluate(() => ['.bpb-terrain-picker', '.maplibregl-ctrl-group'].map(selector => {
            const rect = document.querySelector(selector)!.getBoundingClientRect(); return [rect.x, rect.y, rect.width, rect.height];
        }));
        const stable = async (frame: Frame, before: number[][]) => {
            const after = await geometry(frame);
            after.forEach((box: number[], index: number) => box.forEach((value: number, dimension: number) => assert.ok(Math.abs(value - before[index][dimension]) <= 1, `3D control moved ${index}/${dimension}: ${JSON.stringify({ before, after })}`)));
        };
        const check = async (frame: Frame) => {
            await readyVector(frame);
            const result = await waitForCondition(() => frame.evaluate(async () => {
                const map = window.__bpbTerrainTestMap, bounds = (map.getBounds as () => { getWest(): number; getEast(): number; getSouth(): number; getNorth(): number })(), values: number[] = [];
                for (const x of [.25, .5, .75]) for (const y of [.25, .5, .75]) {
                    const value = map.queryTerrainElevation([bounds.getWest() + (bounds.getEast() - bounds.getWest()) * x, bounds.getSouth() + (bounds.getNorth() - bounds.getSouth()) * y]);
                    if (Number.isFinite(value)) values.push(value!);
                }
                const logo = document.querySelector<FixtureElement>('.bpb-terrain-maptoolkit-logo');
                if (logo && !logo.hidden) { const image = new Image(); image.src = window.getComputedStyle(logo!).backgroundImage.slice(5, -2); await image.decode(); }
                const vectorLayers = map.getStyle().layers.filter(layer => layer.id.startsWith('bpb-vector:') && layer.source && map.getSource(layer.source)?.type === 'vector').map(layer => layer.id);
                return { terrain: map.getTerrain()?.source, route: !!map.getLayer('bpb-route'), sprites: map.getSprite().map(item => item.id),
                    settled: map.areTilesLoaded(), vectorFeatures: vectorLayers.length ? map.queryRenderedFeatures({ layers: vectorLayers }).length : 0,
                    logoHeight: logo?.offsetHeight, logoHidden: logo?.hidden, credits: [...document.querySelectorAll<HTMLAnchorElement>('.maplibregl-ctrl-attrib a')].map(a => a.href),
                    relief: values.length > 1 ? Math.max(...values) - Math.min(...values) : 0 };
            }), { description: '3D basemap on decoded non-flat elevation', isReady: state => state.terrain === 'terrain' && state.route && state.relief > 100 && state.settled && state.vectorFeatures > 0 });
            if (basemap === MAPTOOLKIT_BASEMAP) {
                assert.ok(!result.logoHidden && result.logoHeight! >= 24); assert.ok(result.sprites.includes('sdf') && result.sprites.includes('nature'));
                assert.ok(result.credits.includes('https://www.maptoolkit.com/copyright/') && result.credits.includes('https://www.openstreetmap.org/copyright'));
                assert.equal(result.credits.filter((href: string) => href.startsWith('https://mapterhorn.com/attribution')).length, 1, '3D credits Mapterhorn once');
                assert.equal(result.credits.filter((href: string) => href === 'https://www.maptoolkit.com/copyright/').length, 1, 'Maptoolkit copyright is displayed once');
                const trigger = page.locator('.bpb-layers-trigger');
                if (await trigger.count()) {
                    await trigger.click(); const panel = await page.locator('.bpb-layers-panel').boundingBox();
                    const owner = await frame.frameElement(), box = await owner.boundingBox();
                    const inner = await frame.evaluate(() => ({ width: window.innerWidth, top: document.querySelector<FixtureElement>('.bpb-terrain-maptoolkit-logo')!.getBoundingClientRect().top }));
                    assert.ok(panel!.y + panel!.height <= box!.y + inner.top * box!.width / inner.width - 4, '3D overlay menu stays clear of the provider logo');
                    await trigger.click();
                }
            }
        };
        // The 2D map stays on screen until 3D covers it, and neither direction
        // falls back to native tiles. Sampled every frame, because the defect
        // was an intermediate state no settled assertion can see.
        const sampleTransition = () => page.evaluate(() => {
            const samples: { opacity?: string; painted: boolean; native: boolean }[] = [], start = document.getElementById('bpb-terrain-toggle')!.textContent;
            return new Promise<typeof samples>(resolve => {
                const sample = () => {
                    samples.push({ opacity: document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity,
                        painted: (document.querySelector<HTMLCanvasElement>('.bpb-vector-surface')?.width || 0) > 0, native: mapsPlaceholder.hasLayer(nativeTiles) });
                    if (document.getElementById('bpb-terrain-toggle')!.textContent === start && samples.length < 2000) requestAnimationFrame(sample); else resolve(samples);
                };
                requestAnimationFrame(sample);
            });
        });
        const pickerGeometry = async (frame: Frame) => {
            const native = await page.evaluate(() => { const box = document.querySelector('#selboxdiv')!.getBoundingClientRect(), owner = document.querySelector('#map')!.getBoundingClientRect(); return { width: box.width, height: box.height, top: box.top - owner.top, right: owner.right - box.right }; });
            const framed = await frame.evaluate(() => { const box = document.querySelector('.bpb-terrain-picker-box')!.getBoundingClientRect(); return { width: box.width, height: box.height, top: box.top, right: window.innerWidth - box.right }; });
            // The frame measures from inside its own border; place it on the page's map.
            const edge = await page.evaluate(() => { const shell = document.getElementById('bpb-terrain-frame')!, box = shell.getBoundingClientRect(), owner = document.querySelector('#map')!.getBoundingClientRect();
                return { top: box.top + shell.clientTop - owner.top, right: owner.right - (box.right - (shell.offsetWidth - shell.clientWidth - shell.clientLeft)) }; });
            return { native, framed: { ...framed, top: framed.top + edge.top, right: framed.right + edge.right } };
        };
        const verifyTransition = async () => {
            await page.setViewportSize({ width: 1280, height: 800 }); mode = 'ready'; await open(); await readyToggle();
            await page.locator('#selmap').focus(); await page.keyboard.type(chooseKeys);
            await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1');
            // A 'loaded' queued behind a cancel arrives with no launch open.
            const parked = await page.evaluate(() => new Promise<boolean>(resolve => {
                window.postMessage({ __bpbTerrain: true, dir: 'toPage', type: 'loaded' }, window.location.origin);
                window.postMessage({ __bpbTerrainProbe: true }, window.location.origin);
                window.addEventListener('message', function done(event) {
                    if (!event.data?.__bpbTerrainProbe) return;
                    window.removeEventListener('message', done);
                    setTimeout(() => resolve(document.querySelector<HTMLElement>('.bpb-vector-slot iframe')?.dataset.bpbVectorParked === 'true'), 100);
                });
            }));
            assert.equal(parked, false, 'A stale loaded must not release the 2D renderer');
            const nativeRequests: string[] = [], track = (request: { url(): string }) => { if (request.url().includes('/vector-native/')) nativeRequests.push(request.url()); };
            page.on('request', track); mode = 'hold';
            const entering = sampleTransition(); await toggle.click();
            for (const item of await entering) assert.ok(item.opacity === '1' && item.painted && !item.native, `2D must stay painted until 3D covers it: ${JSON.stringify(item)}`);
            const frame = page.frames().find(item => /\/terrain\/terrain.html/.test(item.url())); assert.ok(frame);
            await frame.waitForFunction(() => !!window.__bpbTerrainTestMap?.getLayer('bpb-drape-2d'));
            const pixel = await frame.evaluate(() => {
                const canvas = (window.__bpbTerrainTestMap.getSource('bpb-drape-2d') as unknown as { canvas: HTMLCanvasElement }).canvas;
                return [...canvas.getContext('2d')!.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data];
            });
            assert.ok(pixel[3] === 255 && pixel.slice(0, 3).some(value => value < 250), `3D must drape the real 2D paint, not an empty image: ${pixel}`);
            if (process.env.BPB_VECTOR_SCREENSHOTS) { await mkdir(process.env.BPB_VECTOR_SCREENSHOTS, { recursive: true }); await page.screenshot({ path: path.join(process.env.BPB_VECTOR_SCREENSHOTS, 'transition-drape.png') }); }
            for (const theme of ['light', 'dark']) {
                await page.evaluate(value => { document.documentElement.dataset.bpbTheme = value; }, theme);
                await frame.evaluate(value => { document.getElementById('bpb-terrain-map')!.dataset.theme = value; }, theme);
                const { native, framed } = await pickerGeometry(frame);
                for (const key of Object.keys(native) as (keyof typeof native)[]) assert.ok(Math.abs(native[key] - framed[key]) <= 1, `${theme}: the base map control changes ${key} between 2D and 3D: ${JSON.stringify({ native, framed })}`);
            }
            await frame.evaluate(() => { document.getElementById('bpb-terrain-map')!.dataset.theme = 'light'; });
            mode = 'ready'; release();
            await frame.waitForFunction(() => !window.__bpbTerrainTestMap.getLayer('bpb-drape-2d') && window.__bpbTerrainTestMap.getStyle().layers.some(layer => layer.id.startsWith('bpb-vector:')));
            const leaving = sampleTransition(); await toggle.click();
            for (const item of await leaving) assert.ok(item.opacity === '1' && item.painted && !item.native, `2D must already be painted on return: ${JSON.stringify(item)}`);
            await page.waitForFunction(() => document.getElementById('bpb-terrain-frame')?.style.opacity === '0');
            page.off('request', track);
            assert.deepEqual(nativeRequests, [], 'Neither direction requests native tiles nobody sees');
            // A camera moved off the paint must show native tiles, never a blank map.
            await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1');
            await toggle.click();
            await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')!.textContent!.trim() === '2D');
            await frame.evaluate(() => { window.__bpbTerrainTestMap.jumpTo({ center: [-119, 44], zoom: 12 }); });
            const moved = sampleTransition(); await toggle.click();
            for (const item of await moved) assert.ok(item.native || item.opacity === '1' && item.painted, `A moved camera must not uncover an empty map: ${JSON.stringify(item)}`);
            await page.waitForFunction(() => mapsPlaceholder.hasLayer(nativeTiles) || document.querySelector<HTMLCanvasElement>('.bpb-vector-surface')!.width > 0);
        };
        let cases = 0;
        if (!preflight && !liveMode) { await verifyTransition(); cases++; }
        for (const [width, theme, zoom] of [[1280, 'light', 1], [375, 'dark', 1], [1280, 'light', 2], [375, 'dark', 2]] as [number, string, number][]) {
            await page.setViewportSize({ width, height: 800 }); const frame = await openTerrain(!liveMode);
            if (liveMode) await frame.locator('.bpb-terrain-picker').selectOption(basemap.id);
            await frame.evaluate(value => { document.getElementById('bpb-terrain-map')!.dataset.theme = value.theme;
                if (value.zoom === 2) { const sheet = document.createElement('style'); sheet.textContent = '#bpb-terrain-map, #bpb-terrain-map .bpb-terrain-picker {font-size:24px} #bpb-terrain-map .maplibregl-ctrl-attrib {font-size:22px}'; document.head.append(sheet); }
                window.__bpbTerrainTestMap.resize(); }, { theme, zoom });
            await check(frame); const before = await geometry(frame);
            if (process.env.BPB_VECTOR_SCREENSHOTS) { await mkdir(process.env.BPB_VECTOR_SCREENSHOTS, { recursive: true }); await frame.locator('#bpb-terrain-map').screenshot({ path: path.join(process.env.BPB_VECTOR_SCREENSHOTS, `${firefoxMode ? 'firefox' : 'chrome'}-terrain-${width}-${zoom}.png`) }); }
            if (liveMode) { cases++; break; }
            const picker = frame.locator('.bpb-terrain-picker'); await picker.selectOption('terrain');
            await frame.waitForFunction(() => !window.__bpbTerrainTestMap.getLayer('bpb-vector:land'));
            await stable(frame, before); await picker.selectOption(basemap.id); await check(frame); await stable(frame, before);
            await toggle.click(); await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1');
            assert.equal(await page.locator('#selmap').inputValue(), basemap.code, 'Returning to 2D retains its chosen provider'); cases++;
            if (preflight || liveMode) break;
        }
        if (!preflight && !liveMode) {
            await page.setViewportSize({ width: 1280, height: 800 });
            let frame = await openTerrain(false), picker = frame.locator('.bpb-terrain-picker'), before = await geometry(frame);
            mode = 'hold'; await picker.focus(); await picker.selectOption(basemap.id);
            await waitForCondition(() => held.size, { description: '3D style pending' }); await stable(frame, before);
            await picker.selectOption('terrain'); mode = 'ready'; release();
            await frame.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-terrain-picker')!.value === 'terrain');
            await picker.selectOption(basemap.id); await check(frame); await stable(frame, before); cases++;

            frame = await openTerrain(false); picker = frame.locator('.bpb-terrain-picker'); before = await geometry(frame);
            mode = 'error'; await picker.selectOption(basemap.id);
            await frame.waitForFunction(() => /unavailable/.test(document.querySelector<FixtureElement>('.bpb-terrain-notice')!.textContent));
            await stable(frame, before); mode = 'ready'; await picker.focus(); await page.keyboard.type(chooseKeys); await check(frame); await stable(frame, before); cases++;

            frame = await openTerrain(false); picker = frame.locator('.bpb-terrain-picker'); before = await geometry(frame);
            retrySeconds = '3'; mode = 'style-limit'; await picker.selectOption(basemap.id);
            await frame.waitForFunction(id => document.querySelector<FixtureElement>(`.bpb-terrain-picker option[value="${id}"]`)!.disabled, basemap.id);
            const count = requests.filter(url => url === basemap.styleUrl).length;
            await picker.evaluate((element, id) => { (element as FixtureElement).value = id; element.dispatchEvent(new Event('change')); }, basemap.id);
            await frame.waitForFunction(() => /request limit/.test(document.querySelector<FixtureElement>('.bpb-terrain-notice')!.textContent));
            assert.equal(requests.filter(url => url === basemap.styleUrl).length, count); await stable(frame, before);
            mode = 'ready'; await frame.waitForFunction(id => !document.querySelector<FixtureElement>(`.bpb-terrain-picker option[value="${id}"]`)!.disabled, basemap.id);
            assert.equal(requests.filter(url => url === basemap.styleUrl).length, count, '3D expiry enables selection without fetching');
            await picker.selectOption(basemap.id); await check(frame); await stable(frame, before); cases++;

            mode = 'tile-limit'; await frame.evaluate(() => window.__bpbTerrainTestMap.jumpTo({ center: [100, -30], zoom: 9 }));
            await frame.waitForFunction(id => document.querySelector<FixtureElement>(`.bpb-terrain-picker option[value="${id}"]`)!.disabled
                && document.querySelector<FixtureElement>('.bpb-terrain-picker')!.value === 'terrain', basemap.id);
            assert.equal(await frame.evaluate(() => window.__bpbTerrainTestMap.getTerrain()!.source), 'terrain');
            await stable(frame, before); mode = 'ready';
            await frame.waitForFunction(id => !document.querySelector<FixtureElement>(`.bpb-terrain-picker option[value="${id}"]`)!.disabled, basemap.id);
            await picker.selectOption(basemap.id); await check(frame); await stable(frame, before); cases++;
            if (!firefoxMode) for (const [width, theme] of [[1280, 'light'], [375, 'dark']] as [number, string][]) {
                const worker = context.serviceWorkers()[0]; assert.ok(worker);
                await worker.evaluate(async pageTheme => {
                    const { bpbSettings = {} } = await globalThis.chrome.storage.sync.get('bpbSettings') as { bpbSettings?: object };
                    await globalThis.chrome.storage.sync.set({ bpbSettings: { ...bpbSettings, enable3dMap: false, theme: pageTheme } });
                }, theme);
                await page.setViewportSize({ width, height: 800 }); mode = 'ready'; await open(); await readyToggle(); await toggle.click();
                const dialog = page.locator('#bpb-terrain-consent [role="dialog"]'); await dialog.waitFor({ state: 'visible' });
                assert.match(await dialog.innerText(), /Maptoolkit/); assert.equal(await dialog.locator('a[href="https://www.maptoolkit.org/privacy"]').count(), 1);
                const box = await dialog.boundingBox(); assert.ok(box!.x >= 0 && box!.y >= 0 && box!.x + box!.width <= width + 1 && box!.y + box!.height <= 801, 'Consent remains readable inside the viewport');
                if (process.env.BPB_VECTOR_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.BPB_VECTOR_SCREENSHOTS, `chrome-consent-${width}.png`) });
                await dialog.locator('.bpb-terrain-consent-primary').click();
                await page.waitForFunction(() => (document.getElementById('bpb-terrain-toggle') as FixtureElement | null)?.textContent.trim() === '2D');
                assert.equal(await worker.evaluate(async () => ((await globalThis.chrome.storage.sync.get('bpbSettings')).bpbSettings as { enable3dMap?: boolean }).enable3dMap), true);
                cases++;
            }
        }
        assert.deepEqual(errors, []);
        return { verification: liveMode ? 'terrain-vector-live' : 'terrain-vector', provider: basemap.provider, cases, renderer, browser: context.browser()!.version(), hidden: true, realExtension: !firefoxMode, instrumentedMapOnly: true };
    };
    const verifyBasemapMemory = async () => {
        const options = await context.newPage();
        const stub = makeChromeStub();
        if (firefoxMode) {
            // The fixture uses the production settings store across reloads.
            await page.exposeFunction('writeFixtureSettings', (message: { type: string; patch?: unknown }) =>
                stub.runtime.sendMessage(message));
        } else {
            const worker = await waitForCondition(() => context.serviceWorkers()[0], { description: 'settings worker' });
            await options.goto(new URL('/options/options.html#map-chart-map', worker.url()).href);
        }
        const patchSettings = async (patch: Record<string, unknown>) => {
            if (firefoxMode) await stub.runtime.sendMessage({ type: 'SETTINGS_PATCH', patch });
            else await patchVerificationSettings(options, patch);
        };
        const configure = (enabled: boolean) => patchSettings({ rememberMapLayer: enabled, ...(!enabled && { mapLastLayer: '' }),
            showWeather: false, ...SUMMIT_CLOUD_OFF, experimentalFeatures: { summitCloud: false, peakMap: true }, showSnotel: false });
        const remembered = (expected: boolean) => waitForCondition(async () => {
            const device = firefoxMode ? stub._localStore.bpbDeviceSettings?.settings
                : await options.evaluate(async () => {
                    const result = await chrome.storage.local.get('bpbDeviceSettings');
                    return (result.bpbDeviceSettings as { settings?: Record<string, unknown> })?.settings;
                });
            return device?.rememberedAscentMaptoolkit;
        }, { description: `device-local Maptoolkit memory ${expected}`, isReady: result => result === expected });
        const savedNative = (expected: string) => waitForCondition(async () => firefoxMode
            ? stub._store.bpbSettings?.mapLastLayer
            : options.evaluate(async () => {
                const result = await chrome.storage.sync.get('bpbSettings');
                return (result.bpbSettings as { mapLastLayer?: string })?.mapLastLayer;
            }), { description: `saved native layer ${expected}`, isReady: code => code === expected });
        const ascentPath = '/climber/Ascent.aspx?aid=2296';
        const peakPath = '/peak.aspx?pid=2829';
        const openMap = async (target?: string, lateInline = false) => {
            if (target) await page.goto(origin + target);
            else await page.reload();
            await page.bringToFront();
            if (!firefoxMode && page.url().endsWith(ascentPath)) await page.locator('#bpb-map-viewport iframe').waitFor();
            const frame = lateInline ? page.mainFrame() : await waitForCondition(() => page.frames().find(item => item.url().includes('MasterMap.aspx')), { description: 'native map' });
            if (firefoxMode) {
                await frame.evaluate(stored => {
                    chrome.storage.sync.get = chrome.storage.local.get = (async () => stored) as typeof chrome.storage.local.get;
                    const send = chrome.runtime.sendMessage;
                    const write = (window as unknown as { writeFixtureSettings(patch: unknown): Promise<unknown> }).writeFixtureSettings;
                    chrome.runtime.sendMessage = ((message: { type: string; patch?: unknown }) => message.type === 'SETTINGS_PATCH'
                        ? write(message) : send(message)) as typeof chrome.runtime.sendMessage;
                }, { bpbSettings: stub._store.bpbSettings, bpbDeviceSettings: stub._localStore.bpbDeviceSettings });
                await frame.addStyleTag({ path: path.join(extensionRoot, 'css/vector-map.css') });
                for (const bundle of ['vector-map-bridge', 'vector-map']) await frame.addScriptTag({ path: path.join(extensionRoot, `content/${bundle}.js`) });
            }
            if (lateInline) await frame.evaluate(() => window.insertPicker());
            await frame.locator(`#selmap option[value="${basemap.code}"]`).waitFor({ state: 'attached' });
            return frame;
        };
        const visible = (frame: Frame, expected: string) => waitForCondition(() => frame.evaluate(() => ({
            picker: document.querySelector<HTMLSelectElement>('#selmap')!.value,
            painted: document.querySelector<HTMLElement>('.bpb-vector-slot')?.style.opacity === '1',
            native: mapsPlaceholder.hasLayer(nativeTiles),
            tiles: document.querySelector<HTMLImageElement>('.leaflet-tile-loaded[src*="/vector-native/"]')?.src,
            changes: window.nativeSelections,
        })), { description: `${page.url()} shows ${expected}`, isReady: state => state.picker === expected
            && state.painted === (expected === basemap.code) && state.native !== state.painted
            && (state.painted || state.tiles?.includes(`/vector-native/${expected}/`)) });
        const choose = async (frame: Frame, key: string) => {
            await frame.locator('#selmap').focus();
            await page.keyboard.press(key);
        };
        const shot = async (name: string) => {
            if (!process.env.BPB_VECTOR_SCREENSHOTS) return;
            await mkdir(process.env.BPB_VECTOR_SCREENSHOTS, { recursive: true });
            await page.screenshot({ path: path.join(process.env.BPB_VECTOR_SCREENSHOTS, `${firefoxMode ? 'firefox' : 'chrome'}-ascent-${name}.png`) });
        };
        const geometry = (frame: Frame) => frame.evaluate(() => {
            const { x, y, width, height } = document.querySelector('.leaflet-control-zoom')!.getBoundingClientRect();
            const boxes = ['#map', '#selboxdiv', '#selmap'].map(selector => {
                const r = document.querySelector(selector)!.getBoundingClientRect();
                return [r.x, r.y, r.width, r.height];
            });
            return { zoomTop: y, fixed: { boxes, zoom: [x, width, height], scroll: [scrollX, scrollY, parent.scrollX, parent.scrollY] } };
        });
        await page.setViewportSize({ width: 1280, height: 800 });
        await configure(true);
        mode = 'ready';
        let embedded = await openMap(ascentPath);
        await visible(embedded, 'L_XX');
        await embedded.locator('#selmap').evaluate((select, type) => select.dispatchEvent(new Event(type)), RESTORE_MAPTOOLKIT);
        assert.equal(await embedded.locator('#selmap').inputValue(), 'L_XX', 'the page cannot spoof a saved selection');
        await remembered(false);
        await choose(embedded, 'M');
        await visible(embedded, basemap.code);
        await remembered(true);
        await shot('selected');
        mode = 'hold';
        embedded = await openMap();
        await embedded.locator('#selmap[aria-busy=true]').waitFor();
        await waitForCondition(() => held.size, { description: 'restored provider waiting on style' });
        const pending = await geometry(embedded);
        await shot('loading');
        mode = 'ready'; release();
        const restored = await visible(embedded, basemap.code);
        assert.ok(!restored.changes.includes(basemap.code), 'Native MapChange never receives the private layer code');
        const drawn = await geometry(embedded);
        // Leaflet's bottom-anchored zoom control can round its top to the
        // nearest CSS pixel when the provider attribution changes.
        assert.ok(Math.abs(drawn.zoomTop - pending.zoomTop) <= 0.5, `Zoom control moved from ${pending.zoomTop} to ${drawn.zoomTop}`);
        assert.deepEqual(drawn.fixed, pending.fixed, 'a restored vector paint keeps the native picker and scroll position stable');
        await shot('restored');
        await choose(embedded, 'T');
        await visible(embedded, 'L_OT');
        await remembered(false);
        embedded = await openMap();
        assert.deepEqual((await visible(embedded, 'L_OT')).changes, ['L_OT'], 'native restoration runs MapChange once');
        embedded = await openMap(peakPath);
        assert.deepEqual((await visible(embedded, 'L_OT')).changes, ['L_OT'], 'the peak page uses the saved native layer');
        await shot('peak-native');
        // The original device key is sufficient on every compatible surface.
        await patchSettings({ rememberMapLayer: true, rememberedAscentMaptoolkit: true });
        embedded = await openMap(ascentPath);
        await visible(embedded, basemap.code);
        embedded = await openMap(peakPath);
        await visible(embedded, basemap.code);
        await choose(embedded, 'T');
        await visible(embedded, 'L_OT');
        await remembered(false);
        // Reload verifies the native handoff and resets the select's typeahead
        // before the next single-letter keyboard choice.
        embedded = await openMap();
        await visible(embedded, 'L_OT');
        const peakGeometry = await geometry(embedded);
        await choose(embedded, 'M');
        await visible(embedded, basemap.code);
        await remembered(true);
        assert.deepEqual((await geometry(embedded)).fixed, peakGeometry.fixed, 'the peak picker stays in place while switching');
        await shot('peak-vector');
        embedded = await openMap('/map/BigMap.aspx?t=P&d=2829');
        await visible(embedded, basemap.code);
        await choose(embedded, 'E');
        await visible(embedded, 'L_AI');
        await remembered(false);
        embedded = await openMap('/map/MasterMap.aspx?t=G&d=2829');
        assert.deepEqual((await visible(embedded, 'L_AI')).changes, ['L_AI'], 'a direct group map uses the Full Screen choice');
        await choose(embedded, 'T');
        await visible(embedded, 'L_OT');
        await savedNative('L_OT');
        embedded = await openMap(ascentPath);
        await visible(embedded, 'L_OT');
        mode = 'error';
        await choose(embedded, 'M');
        const retry = embedded.locator('.bpb-vector-status button[data-bpb-vector-map]');
        await retry.waitFor();
        await visible(embedded, 'L_OT');
        await remembered(false);
        mode = 'ready'; await retry.press('Enter');
        await visible(embedded, basemap.code);
        await remembered(true);
        embedded = await openMap();
        await visible(embedded, basemap.code);
        await choose(embedded, 'A');
        await visible(embedded, 'L_XX');
        await remembered(false);
        embedded = await openMap();
        await visible(embedded, 'L_XX');
        await choose(embedded, 'M');
        await visible(embedded, basemap.code);
        await remembered(true);
        if (!firefoxMode) {
            // Use the actual extension page and worker so this also checks
            // sender restrictions, the device record and reload persistence.
            const standalone = await context.newPage();
            const load = standalone.getByRole('button', { name: 'Load map' });
            const picker = standalone.getByRole('combobox', { name: 'Base map' });
            const active = () => standalone.locator('#bpb-map-viewport[data-basemap]').getAttribute('data-basemap');
            await standalone.route(/^https:\/\/(services\.arcgisonline\.com|a\.tile\.opentopomap\.org)\//, route =>
                route.fulfill({ contentType: 'image/png', body: pngTile, headers: { 'access-control-allow-origin': '*' } }));
            await standalone.goto(new URL('/map/peak-map.html', options.url()).href);
            await standalone.getByRole('status').filter({ hasText: 'Maptoolkit and Mapterhorn' }).waitFor();
            await load.click();
            assert.equal(await active(), basemap.code, 'the ascent choice carries over to the standalone map');
            await picker.press('o');
            await standalone.locator('#bpb-map-viewport[data-basemap=L_OT]').waitFor();
            await remembered(false);
            await standalone.reload();
            await load.click();
            assert.equal(await active(), 'L_OT');
            await picker.press('m');
            assert.equal(await picker.inputValue(), basemap.code);
            await standalone.locator(`#bpb-map-viewport[data-basemap="${basemap.code}"]`).waitFor();
            await standalone.getByRole('link', { name: '© Maptoolkit' }).waitFor();
            await remembered(true);
            const styles = () => requests.filter(url => url === basemap.styleUrl).length;
            const before = styles();
            await standalone.reload();
            await standalone.getByRole('status').filter({ hasText: 'Maptoolkit and Mapterhorn' }).waitFor();
            assert.equal(styles(), before, 'no vector traffic before Load map');
            await load.click();
            assert.equal(await active(), basemap.code, 'standalone map reopens on Maptoolkit');
            embedded = await openMap();
            await visible(embedded, basemap.code);
            await choose(embedded, 'R');
            await visible(embedded, 'L_RO');
            await remembered(false);
            await standalone.bringToFront();
            await standalone.reload();
            await load.click();
            assert.equal(await active(), basemap.code, 'a regional choice preserves the last compatible layer');
            await picker.press('o');
            await standalone.locator('#bpb-map-viewport[data-basemap=L_OT]').waitFor();
            await standalone.reload();
            await load.click();
            assert.equal(await active(), 'L_OT', 'standalone remembers a subsequent raster');
            await standalone.close();
            embedded = await openMap();
            await visible(embedded, 'L_OT');
        }
        await configure(false);
        await remembered(false);
        embedded = await openMap();
        await visible(embedded, 'L_XX');
        await choose(embedded, 'M');
        await visible(embedded, basemap.code);
        await configure(true);
        await remembered(false);
        embedded = await openMap();
        await visible(embedded, 'L_XX');
        await choose(embedded, 'R');
        await visible(embedded, 'L_RO');
        await savedNative('L_RO');
        embedded = await openMap(peakPath);
        assert.deepEqual((await visible(embedded, 'L_XX')).changes, [], 'an unavailable layer leaves the native default intact');
        embedded = await openMap(ascentPath);
        assert.deepEqual((await visible(embedded, 'L_RO')).changes, ['L_RO']);

        // Keep real Leaflet and the shipped adapter. Only the host's picker
        // creation and assignment of its onchange property are deferred.
        const inlinePath = '/map/BigMap.aspx?t=G&d=2829';
        const late = html.replace('</script></body>', `
            const menu = document.getElementById('selmap'), switchMap = menu.onchange;
            menu.onchange = null; menu.remove();
            window.insertPicker = () => document.getElementById('selboxdiv').append(menu);
            window.installSwitch = () => {
                // A browser-restored selection can already match while the tiles are Gray.
                menu.value = 'L_OT'; menu.onchange = switchMap;
            };
            </script></body>`);
        await page.route(origin + inlinePath, route => route.fulfill({ contentType: 'text/html', body: late }));
        await patchSettings({ rememberedAscentMaptoolkit: true });
        embedded = await openMap(inlinePath, true);
        await visible(embedded, 'L_XX');
        await embedded.evaluate(() => window.installSwitch());
        await visible(embedded, basemap.code);
        await patchSettings({ mapLastLayer: 'L_OT' });
        embedded = await openMap(inlinePath, true);
        await visible(embedded, 'L_XX');
        await embedded.evaluate(() => window.installSwitch());
        assert.deepEqual((await visible(embedded, 'L_OT')).changes, ['L_OT'], 'late inline handler applies the saved layer once');
        await choose(embedded, 'E');
        await visible(embedded, 'L_AI');
        await savedNative('L_AI');
        await page.unroute(origin + inlinePath);
        embedded = await openMap(peakPath);
        await visible(embedded, 'L_AI');

        // Reject a switch synchronously, then exercise a different layer
        // with a completed load in which every native image failed.
        await embedded.locator('#selmap').evaluate((select: HTMLSelectElement) => {
            select.onchange = () => { window.nativeSelections.push(select.value); select.value = 'L_AI'; };
        });
        await choose(embedded, 'T');
        assert.deepEqual((await visible(embedded, 'L_AI')).changes, ['L_AI', 'L_OT']);
        embedded = await openMap(peakPath);
        await visible(embedded, 'L_AI');
        // A failed switch can leave the menu changed and the old layer
        // still responding to pans. Its next tile is not a successful pick.
        await embedded.locator('#selmap').evaluate((select: HTMLSelectElement) => {
            select.onchange = () => {
                (nativeTiles as { once(name: string, fn: () => void): void }).once('load', () => {
                    document.body.dataset.panComplete = 'true';
                });
                mapsPlaceholder.panBy([320, 0], { animate: false });
            };
        });
        await choose(embedded, 'T');
        await embedded.locator('body[data-pan-complete]').waitFor({ state: 'attached' });
        assert.equal(await embedded.locator('#selmap').inputValue(), 'L_OT');
        embedded = await openMap(peakPath);
        await visible(embedded, 'L_AI');
        const denied = '**/vector-native/L_OT/**';
        await page.route(denied, route => route.fulfill({ status: 503, body: 'unavailable' }));
        await embedded.evaluate(() => {
            const layer = nativeTiles as { on(name: string, fn: () => void): void };
            let failures = 0;
            layer.on('tileerror', () => failures++);
            layer.on('load', () => { if (failures) document.body.dataset.failedTiles = String(failures); });
        });
        await choose(embedded, 'T');
        await embedded.locator('body[data-failed-tiles]').waitFor({ state: 'attached' });
        await page.unroute(denied);
        embedded = await openMap(peakPath);
        await visible(embedded, 'L_AI');

        // A renderer bitmap can still fail on the visible Leaflet canvas.
        mode = 'hold';
        await choose(embedded, 'M');
        await waitForCondition(() => held.size, { description: 'style held before first canvas paint' });
        assert.ok(await embedded.evaluate(() => {
            let found = false;
            mapsPlaceholder.eachLayer(layer => {
                if (layer.options?.bpbVector) { layer.context = null; found = true; }
            });
            return found;
        }));
        mode = 'ready'; release();
        await embedded.locator('.bpb-vector-status button[data-bpb-vector-map]').waitFor();
        await visible(embedded, 'L_AI');
        embedded = await openMap(peakPath);
        await visible(embedded, 'L_AI');
        await remembered(false);

        // Leaving Maptoolkit reattaches Esri before the host runs its switch.
        // That paint counts when Esri was chosen, never for a rejected OpenTopoMap.
        const heldPath = '/map/MasterMap.aspx?t=G&d=2829&held=1';
        const heldMap = html.replace('window.nativeTiles=L.tileLayer', "document.getElementById('selmap').value='L_AI';window.nativeTiles=L.tileLayer");
        await page.route(origin + heldPath, route => route.fulfill({ contentType: 'text/html', body: heldMap }));
        await patchSettings({ rememberedAscentMaptoolkit: true });
        for (const key of ['T', 'E']) {
            embedded = await openMap(heldPath);
            await visible(embedded, basemap.code);
            await embedded.locator('#selmap').evaluate((select: HTMLSelectElement) => { select.onchange = null; });
            await choose(embedded, key);
            await embedded.locator('.leaflet-tile-loaded[src*="/vector-native/L_AI/"]').first().waitFor({ state: 'attached' });
            assert.equal(await embedded.locator('#selmap').inputValue(), key === 'T' ? 'L_OT' : 'L_AI');
            if (key === 'E') await remembered(false);
        }
        await page.unroute(origin + heldPath);
        embedded = await openMap(peakPath);
        await visible(embedded, 'L_AI');
        await options.close();
        assert.deepEqual(errors, []);
        return firefoxMode ? 20 : 22;
    };
    if (args.includes('--memory-only')) summary = { verification: 'basemap-memory', cases: await verifyBasemapMemory(), renderer,
        browser: context.browser()!.version(), hidden: true, realExtension: !firefoxMode };
    else if (terrainMode) summary = await verifyTerrain();
    else if (args.includes('--layout-only')) summary = { verification: 'vector-picker-layout', cases: await verifyPickerLayouts(), renderer, browser: context.browser()!.version(), hidden: true };
    else if (args.includes('--performance-only')) summary = { verification: 'vector-progressive', ...await verifyProgressive(), renderer, browser: context.browser()!.version(), hidden: true };
    else if (args.includes('--credits-only')) summary = { verification: 'vector-credits', cases: await verifyCreditFit() + (firefoxMode ? 0 : await verifyMenuClearance()), renderer, browser: context.browser()!.version(), hidden: true, realExtension: !firefoxMode };
    else if (args.includes('--stats-only')) summary = { verification: 'vector-stats', cases: await verifyStats(), renderer, browser: context.browser()!.version(), hidden: true, realExtension: true };
    else if (args.includes('--zoom-only')) summary = { verification: 'vector-zoom', ...await verifyZoomContinuity(), renderer, browser: context.browser()!.version(), hidden: true };
    else if (preflight) summary = { preflight: true, cases: 1, renderer, browser: context.browser()!.version() };
    else if (cameraOnly) summary = { verification: 'vector-camera', cases: await verifyCameraAlignment(), renderer, browser: context.browser()!.version(), hidden: true, realExtension: !firefoxMode };
    else if (recoveryOnly) summary = { verification: 'vector-recovery', cases: await verifyProviderRecovery(), renderer, browser: context.browser()!.version(), hidden: true, realExtension: !firefoxMode };
    else if (cooldownOnly) summary = { verification: 'vector-cooldown', cases: await verifyProviderCooldown(), renderer, browser: context.browser()!.version(), hidden: true, realExtension: !firefoxMode };
    else if (liveMode) {
        await page.locator('#selmap').focus(); await page.keyboard.type(chooseKeys);
        await page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1');
        await verifyCredits();
        for (const direction of ['initial', 'in', 'out']) {
            const targetZoom = await page.evaluate(() => mapsPlaceholder.getZoom()) + (direction === 'in' ? 1 : direction === 'out' ? -1 : 0);
            if (direction !== 'initial') await page.locator(`.leaflet-control-zoom-${direction}`).click();
            await page.waitForFunction(target => {
                let current!: FixtureLayer; mapsPlaceholder.eachLayer(layer => { if (layer.options?.bpbVector) current = layer; });
                const center = mapsPlaceholder.getCenter(), painted = current?.painted;
                return mapsPlaceholder.getZoom() === target && !mapsPlaceholder._animatingZoom && painted && Math.abs(painted.view.zoom + 1 - target) < .001
                    && Math.abs(painted.view.center[0] - center.lat) < .00001 && Math.abs(painted.view.center[1] - center.lng) < .00001;
            }, targetZoom);
            if (process.env.BPB_VECTOR_SCREENSHOTS) {
                await mkdir(process.env.BPB_VECTOR_SCREENSHOTS, { recursive: true });
                await page.screenshot({ path: path.join(process.env.BPB_VECTOR_SCREENSHOTS, `vector-live-${direction}.png`) });
            }
        }
        summary = { verification: '2d-vector-map-live', cases: 3, renderer, hidden: true, realExtension: !firefoxMode, requests: requests.length, browser: context.browser()!.version() };
    }
    else {
        const geometry = () => page.evaluate(() => ({ scroll: scrollY,
            boxes: ['h1', '#map', '#selmap', '#following', '.leaflet-control-zoom'].map(selector => {
                const r = document.querySelector(selector)!.getBoundingClientRect(); return [r.x, r.y, r.width, r.height];
            }),
        }));
        const stable = async (baseline: { boxes: number[][]; [field: string]: unknown }) => {
            const actual = await geometry(); assert.equal(actual.scroll, baseline.scroll);
            actual.boxes.forEach((rect, index) => rect.forEach((value, dimension) => assert.ok(Math.abs(value - baseline.boxes[index][dimension]) <= 1, `Layout changed at box ${index}, dimension ${dimension}: ${JSON.stringify({ actual, baseline })}`)));
        };
        const chooseVector = async () => { await page.locator('#selmap').focus(); await page.keyboard.type(chooseKeys); };
        const chooseNative = async () => { await page.locator('#selmap').selectOption('L_FIX'); };
        const ready = () => page.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1');
        const shots = process.env.BPB_VECTOR_SCREENSHOTS;
        const screenshot = async (name: string) => { if (shots) { await mkdir(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${firefoxMode ? 'firefox' : 'chrome'}-${name}.png`), fullPage: basemap === MAPTOOLKIT_BASEMAP }); } };
        let cases = 0;
        for (const [width, theme, zoom] of [[1280, 'light', 1], [375, 'dark', 1], [1280, 'light', 2]] as [number, string, number][]) {
            // Each viewport is a separate document. This also resets the native
            // picker's type-ahead buffer instead of typing impossible strings
            // such as "FixtureOSM" through several instantaneous transitions.
            if (cases) await open();
            await page.setViewportSize({ width, height: 800 });
            await page.evaluate(({ theme: pageTheme, zoom: pageZoom }) => { document.documentElement.dataset.bpbTheme = pageTheme; document.body.style.zoom = pageZoom as unknown as string; mapsPlaceholder.invalidateSize(); }, { theme, zoom });
            const baseline = await geometry(); assert.equal(requests.length, 0, 'No vector traffic before selection');
            await verifyPicker();
            await page.evaluate(() => { const select = (document.getElementById('selmap') as FixtureElement | null); select!.value = window.vectorFixtureCode; select!.dispatchEvent(new Event('change', { bubbles: true })); });
            assert.equal(requests.length, 0, 'Forged selection cannot authorize provider requests');
            await chooseVector();
            await page.waitForFunction(() => (document.getElementById('selmap') as FixtureElement | null)!.getAttribute('aria-busy') === 'true', null, { timeout: 10000 });
            await waitForCondition(() => held.size, { description: 'held vector style' });
            await stable(baseline); await screenshot(`${width}-${zoom}-pending`);
            mode = 'ready'; release(); await ready(); await stable(baseline);
            await verifyCredits();
            assert.equal(await page.locator('#selmap').evaluate(element => document.activeElement === element), true, 'Selection retains keyboard focus');
            assert.equal(await page.evaluate(() => mapsPlaceholder.hasLayer(nativePeak)), true, 'Native marker survives');
            assert.equal(await page.evaluate(() => mapsPlaceholder.hasLayer(nativeTiles)), false, 'Hidden native raster stops requesting tiles');
            assert.equal(await page.evaluate(() => window.nativeSelections.includes(window.vectorFixtureCode)), false, 'Vector choice bypasses native MapChange');
            await page.locator('.leaflet-interactive').first().click(); await page.locator('.leaflet-popup').waitFor();
            await page.evaluate(() => (mapsPlaceholder.closePopup as () => void)());
            await screenshot(`${width}-${zoom}-ready`);
            const frame = page.frames().find(item => /\/terrain\/vector.html/.test(item.url()));
            assert.ok(frame, 'Vector renderer iframe exists');
            const canvas = frame.locator('canvas'); assert.ok((await canvas.boundingBox())!.width > 0);
            if (cases === 0) {
                const rect = await page.locator('#map').boundingBox();
                await page.mouse.move(rect!.x + rect!.width * .3, rect!.y + rect!.height * .45);
                await page.mouse.down();
                try {
                    await page.mouse.move(rect!.x + rect!.width * .8, rect!.y + rect!.height * .45, { steps: 10 });
                    await waitForCondition(async () => {
                        const pngData = (await page.locator('#map').screenshot()).toString('base64');
                        return page.evaluate(async data => {
                            const image = new Image(); image.src = 'data:image/png;base64,' + data; await image.decode();
                            const target = document.createElement('canvas'); target.width = image.width; target.height = image.height;
                            const context2d = target.getContext('2d'); context2d!.drawImage(image, 0, 0);
                            const pixels = context2d!.getImageData(0, 0, image.width, image.height).data;
                            let painted = 0;
                            for (let i = 0; i < pixels.length; i += 4) if (Math.abs(pixels[i] - 196) < 3 && Math.abs(pixels[i + 1] - 221) < 3 && Math.abs(pixels[i + 2] - 172) < 3) painted++;
                            return painted / (image.width * image.height);
                        }, pngData);
                    }, { isReady: fraction => fraction > .9, description: 'vector tiles cover the map during a long held drag', timeoutMs: 3000 });
                    await screenshot('drag-held');
                } finally { await page.mouse.up(); }
            }
            await page.evaluate(() => mapsPlaceholder.panBy([60, 20], { animate: false })); await ready();
            await chooseNative(); await page.waitForFunction(() => !document.querySelector<FixtureElement>('.bpb-vector-slot'));
            assert.equal(await page.evaluate(() => mapsPlaceholder.hasLayer(nativeTiles)), true, 'Native raster restored');
            assert.equal(await page.locator('.leaflet-control-attribution:not(.bpb-vector-credits)').evaluate(element => element.style.visibility), '', 'Native attribution visibility is restored');
            requests.length = 0; mode = 'hold'; cases++;
        }
        await open();
        const baseline = await geometry(); mode = 'error'; await chooseVector();
        await page.locator('.bpb-vector-status button[data-bpb-vector-map]').waitFor({ state: 'visible' }); await stable(baseline); await screenshot('error');
        assert.notEqual(await page.locator('#selmap').inputValue(), basemap.code);
        assert.equal(await page.evaluate(() => mapsPlaceholder.hasLayer(nativeTiles)), true);
        const retryBounds = await page.locator('.bpb-vector-status button[data-bpb-vector-map]').boundingBox();
        mode = 'hold'; await page.locator('.bpb-vector-status button[data-bpb-vector-map]').focus(); await page.keyboard.press('Enter');
        await waitForCondition(() => held.size, { description: 'retry style is pending' }); await stable(baseline);
        assert.equal(await page.locator('.bpb-vector-status button[data-bpb-vector-map]').evaluate(element => document.activeElement === element), true, 'Retry retains keyboard focus while busy');
        const busyBounds = await page.locator('.bpb-vector-status button[data-bpb-vector-map]').boundingBox();
        for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(retryBounds![key] - busyBounds![key]) <= 1, `Retry moved during loading: ${key}`);
        const pendingRequests = held.size; await page.keyboard.press('Enter'); assert.equal(held.size, pendingRequests, 'Busy Retry does not duplicate work');
        mode = 'ready'; release(); await ready(); await stable(baseline);
        assert.equal(await page.locator('#selmap').evaluate(element => document.activeElement === element), true, 'Successful retry returns focus to the basemap choice');
        await open(); mode = 'hold'; await chooseVector(); await waitForCondition(() => held.size, { description: 'cancelled style is pending' });
        await chooseNative(); mode = 'ready'; release();
        await page.waitForFunction(() => !document.querySelector<FixtureElement>('.bpb-vector-slot iframe'));
        assert.equal(await page.locator('#selmap').inputValue(), 'L_FIX', 'Late completion cannot reactivate a cancelled layer');
        await open(); await chooseVector(); await ready();
        await page.evaluate(() => (mapsPlaceholder.remove as () => void)());
        await page.waitForFunction(() => !document.querySelector<FixtureElement>('.bpb-vector-slot iframe'));
        assert.deepEqual(await page.locator('#selmap').evaluate(element => [element.style.width, element.querySelectorAll('optgroup').length]), ['', 0],
            'Map teardown restores the native picker sizing and removes the added group');
        // Peakbagger stacks Google over its Leaflet map; Maptoolkit draws in
        // Leaflet, so choosing it must first bring the last Leaflet basemap back.
        await open();
        type NativeSwitch = { maptype?: string; MapChange?: (code: string) => void; nativeMapChanges: string[] };
        await page.evaluate(() => {
            const native = window as unknown as NativeSwitch; native.maptype = 'LL'; native.nativeMapChanges = [];
            // As MasterMap.aspx: leaving Google strips the Leaflet map's listeners,
            // removes it and builds a new one in the same container.
            native.MapChange = code => {
                native.nativeMapChanges.push(code);
                if (code.startsWith('G_')) { native.maptype = 'GG'; return; }
                if (native.maptype !== 'LL') {
                    const leaflet = window as unknown as { L: { map(id: string, options: object): FixtureMap; tileLayer(url: string): { addTo(map: FixtureMap): unknown } }; mapsPlaceholder: FixtureMap; nativeTiles: unknown };
                    const center = mapsPlaceholder.getCenter(), zoom = mapsPlaceholder.getZoom();
                    (mapsPlaceholder.off as () => void)(); (mapsPlaceholder.remove as () => void)();
                    leaflet.mapsPlaceholder = leaflet.L.map('map', { zoomControl: false }); leaflet.mapsPlaceholder.setView([center.lat, center.lng], zoom);
                    leaflet.nativeTiles = leaflet.L.tileLayer('/vector-native/{z}/{x}/{y}.png').addTo(leaflet.mapsPlaceholder);
                }
                native.maptype = 'LL';
            };
            (window as unknown as { replacedMap: unknown }).replacedMap = mapsPlaceholder;
            (document.getElementById('selmap') as unknown as HTMLSelectElement).add(new Option('Google Satellite', 'G_SA'));
        });
        await page.locator('#selmap').selectOption('G_SA'); await page.evaluate(() => (window as unknown as NativeSwitch).MapChange!('G_SA'));
        // One trusted choice, as a click on the option: typing the whole name
        // would re-select Maptoolkit on the replacement map and hide a lost choice.
        await page.locator('#selmap').focus(); await page.keyboard.press('M'); await ready();
        assert.deepEqual(await page.evaluate(() => [(window as unknown as NativeSwitch).nativeMapChanges, (window as unknown as NativeSwitch).maptype]), [['G_SA', 'L_FIX'], 'LL'],
            'Maptoolkit over Google restores the last Leaflet basemap before drawing');
        assert.equal(await page.evaluate(() => (window as unknown as { replacedMap: unknown }).replacedMap !== mapsPlaceholder
            && !!mapsPlaceholder.getContainer().querySelector('.bpb-vector-slot')), true, 'Maptoolkit draws on the replacement Leaflet map');
        assert.equal(await page.locator('#selmap').inputValue(), basemap.code);
        assert.deepEqual([await page.locator('#selmap option[value="' + basemap.code + '"]').count(), await page.locator('#selmap optgroup').count()], [1, 1],
            'one Maptoolkit choice in one group after the map is replaced');
        await chooseNative(); await page.waitForFunction(() => !document.querySelector<FixtureElement>('.bpb-vector-slot'));
        assert.equal(await page.evaluate(() => mapsPlaceholder.hasLayer(nativeTiles)), true, 'leaving Maptoolkit restores the replacement map’s native basemap');
        if (!firefoxMode) {
            // Peak, ascent and Full Screen pages embed MasterMap in an iframe, whose
            // runtime messages Chrome reports from 'about:blank'.
            await page.goto(`${origin}/map/BigMap.aspx?t=P`);
            const embedded = await waitForCondition(() => page.frames().find(item => item.url().includes('MasterMap.aspx')), { description: 'embedded MasterMap frame' });
            await embedded.locator(`#selmap option[value="${basemap.code}"]`).waitFor({ state: 'attached' });
            await page.bringToFront(); await embedded.locator('#selmap').focus(); await page.keyboard.press('M');
            await embedded.waitForFunction(() => document.querySelector<FixtureElement>('.bpb-vector-slot')?.style.opacity === '1');
            assert.equal(await embedded.locator('.bpb-vector-status').evaluate(element => (element as HTMLElement).hidden), true, 'embedded Maptoolkit loads without an error');
        }
        const cameraCases = await verifyCameraAlignment();
        const recoveryCases = await verifyProviderRecovery();
        const cooldownCases = await verifyProviderCooldown();
        const memoryCases = await verifyBasemapMemory();
        const statsCases = firefoxMode ? 0 : await verifyStats(), creditCases = await verifyCreditFit() + (firefoxMode ? 0 : await verifyMenuClearance());
        assert.deepEqual(errors, []);
        summary = { verification: '2d-vector-map', hidden: true, browser: context.browser()!.version(), renderer, provider: basemap.provider,
            cases: cases + (firefoxMode ? 4 : 5) + cameraCases + recoveryCases + cooldownCases + memoryCases + statsCases + creditCases, viewports: '1280/375 × 800, light/dark, 200% CSS zoom', realExtension: !firefoxMode,
            syntheticProvider: true, loadingSuccessErrorRetryCancellation: true, stableGeometry: true, nativeMarkerInteraction: true };
    }
} catch (error) {
    failure = error;
    console.error(failureContext?.());
    if (failurePage && !failurePage.isClosed()) console.error(await failurePage.evaluate(() => ({
        selected: (document.getElementById('selmap') as FixtureElement | null)?.value, busy: (document.getElementById('selmap') as FixtureElement | null)?.getAttribute('aria-busy'),
        events: window.vectorEvents, focused: document.activeElement?.id || document.activeElement?.tagName, hasFocus: document.hasFocus(),
        camera: (window as unknown as { mapsPlaceholder?: FixtureMap }).mapsPlaceholder && { center: mapsPlaceholder.getCenter(), zoom: mapsPlaceholder.getZoom() },
        status: document.querySelector<FixtureElement>('.bpb-vector-status')?.outerHTML, slot: document.querySelector<FixtureElement>('.bpb-vector-slot')?.outerHTML,
        terrain: document.getElementById('bpb-terrain-frame')?.outerHTML,
        terrainToggle: (document.getElementById('bpb-terrain-toggle') as FixtureElement | null)?.outerHTML,
        terrainNotice: document.querySelector<FixtureElement>('.bpb-terrain-failure')?.outerHTML,
        dialogs: [...document.querySelectorAll('[role="dialog"]')].map(node => node.textContent),
    })).catch(() => null));
}
await resources.dispose(failure as Parameters<typeof resources.dispose>[0]);
assert.ok((summary?.cases ?? 0) > 0, 'No vector-map verification cases executed');
console.log(JSON.stringify(summary));
