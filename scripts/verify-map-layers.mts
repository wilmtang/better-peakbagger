/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/* eslint-disable @typescript-eslint/no-shadow -- page-world callbacks take the outer value as their argument. */
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/* global chrome, document, window, Image, requestAnimationFrame, mapsPlaceholder, nativeTiles, nativeRoute */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import { createBrowserFixtureServer, waitForCondition as untypedWaitForCondition } from './browser-verification-fixtures.mts';
import { createResourceStack } from './resource-stack.mts';
import { createVerificationRoot, launchVerificationChrome, PEAKBAGGER_HOST_RULE } from './verification-launch.mts';

import { snotelStations, snotelFixture } from '../test/helpers/snotel-fixture.mts';
import { terrainTileUrl } from '../src/maps/slope-grid.ts';
import { slopePng, steepTerrain } from '../test/helpers/slope-png.mts';

// Experimental layers say so in their name.
const layerName = (name: string) => new RegExp(`^${name}(, experimental)?$`);
/** Shows one overlay's settings alone, so one detail is on screen. */
async function showSettings(page: Page, name: string): Promise<void> {
    const row = page.locator('.bpb-layers-row').filter({ has: page.getByRole('checkbox', { name: layerName(name) }) }), key = await row.getAttribute('data-layer');
    const others = page.locator(`.bpb-layers-row[data-selected="true"]:not([data-layer="${key}"]) .bpb-layers-disclosure`);
    while (await others.count()) await others.first().click();
    if (await row.getAttribute('data-selected') !== 'true') await row.locator('.bpb-layers-disclosure').click();
}
async function turnOn(page: Page, name: string): Promise<void> {
    await page.getByRole('checkbox', { name: layerName(name) }).check();
    await showSettings(page, name);
}
// Page-world shapes: Leaflet internals and what the fixtures leave on the page.
type PageElement = HTMLElement & HTMLInputElement & HTMLSelectElement;
interface LeafletTile { el: HTMLCanvasElement & HTMLImageElement; loaded?: unknown; active?: unknown; current?: unknown }
interface LeafletLayer { options?: Record<string, unknown>; _tiles?: Record<string, LeafletTile>; _url?: string; _container?: HTMLElement; getElement?(): Element; [member: string]: unknown }
interface FixtureMap {
    _layers: Record<string, LeafletLayer>; getBounds(): { contains(point: number[]): boolean; [member: string]: unknown }; getZoom(): number;
    hasLayer(layer: unknown): boolean; on(event: string, listener: () => void): void;
    panBy(offset: number[], options?: object): void; setView(center: number[], zoom?: number, options?: object): void; setZoom(zoom: number, options?: object): void;
}
interface BCPermissionHost { __bpbBCPermission: { allowed: boolean; requests: number; setup?: boolean; finish?: (allowed: boolean) => void } }
interface StravaPermissionHost { __bpbStrava: { allowed: boolean; requests: chrome.permissions.Permissions[]; finish?: (allowed: boolean) => void } }
interface PageItem { [member: string]: unknown }
declare global {
    var mapsPlaceholder: FixtureMap;
    var nativeTiles: LeafletLayer;
    var nativeRoute: LeafletLayer;
    interface Window {
        __membershipLink: HTMLElement; __membershipRequest: string; __membershipStations: { id: string }[];
        __panBasemap: unknown; __panFades: unknown[]; __panLayers: { layer: LeafletLayer; tile: HTMLElement }[]; __panObserver: MutationObserver;
        __panRoute: Element; __panStationMarkers: HTMLElement[]; __slopeGoodTiles: (HTMLCanvasElement & HTMLImageElement)[];
        __slopeOpacity: number[]; __slopeObserver: MutationObserver;
        __snotelRevealMoves: number; __stationPanSettled: boolean; __bcSetup: { requests: number; notified: number; finish?: (granted: boolean) => void; closed?: boolean };
        scrollFrames: { scrollY: number; x: number; y: number; [edge: string]: number }[]; traceScroll: boolean;
    }
}
const waitForCondition = untypedWaitForCondition as unknown as <T>(read: () => T | Promise<T>, options: { description?: string; isReady?: (value: T) => unknown; timeoutMs?: number; intervalMs?: number }) => Promise<T>;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.BPB_VERIFY_LAYERS_SCREENSHOT_DIR;
assert.equal(process.argv.length, 2, 'Usage: node scripts/verify-map-layers.mts');
const resources = createResourceStack();
let primaryError: unknown, summary: unknown;
try {
    // Real Leaflet, pinned independently of Peakbagger's live CDN. These files
    // are used only in this disposable test and never shipped by the extension.
    const assets = await Promise.all([
        ['js', '20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo='],
        ['css', 'p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY='],
    ].map(async ([extension, hash]) => {
        const response = await fetch(`https://unpkg.com/leaflet@1.9.4/dist/leaflet.${extension}`, { signal: AbortSignal.timeout(30_000) });
        assert.equal(response.ok, true, `Leaflet ${extension} download`);
        const body = Buffer.from(await response.arrayBuffer());
        assert.equal(createHash('sha256').update(body).digest('base64'), hash, `pinned Leaflet ${extension}`);
        return body;
    }));
    const temporaryRoot = await createVerificationRoot(resources, 'bpb-sentinel-verify-', 'Sentinel temporary profile');
    const fixture = await createBrowserFixtureServer({ temporaryRoot } as unknown as Parameters<typeof createBrowserFixtureServer>[0]);
    resources.defer('Sentinel HTTPS fixture', () => fixture.close());
    const origin = `https://www.peakbagger.com:${fixture.port}`;
    const dist = path.join(root, 'dist');
    const context = await launchVerificationChrome(resources, 'Sentinel Chrome context', temporaryRoot, {
        viewport: { width: 1000, height: 700 }, ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
        chromeBinary: process.env.CHROME_BIN, extension: dist, hosts: [PEAKBAGGER_HOST_RULE], trustArgs: fixture.chromeTrustArgs,
    });
    const page = await context.newPage(), errors: string[] = [], held: (() => void)[] = [];
    page.on('pageerror', error => errors.push(error.message));
    resources.defer('Sentinel held catalogs', () => held.splice(0).forEach(resolve => resolve()));
    let searches = 0, tileRequests = 0, forbidCatalog = false;
    const holdCatalog = false, failedCatalog = false;
    let imageryMode = 'ready', missingImageryUrl: string | null = null; const heldImagery: (() => void)[] = [];
    resources.defer('held imagery tiles', () => { imageryMode = 'ready'; heldImagery.splice(0).forEach(resolve => resolve()); });
    const capture = (id: string) => ({ id, collection: 'sentinel-2-l2a',
        properties: { datetime: new Date(Date.now() - (id === 'scene_new' ? 2 : 3) * 86400000).toISOString(),
            platform: 'Sentinel-2B', 'sat:relative_orbit': 13, 'eo:cloud_cover': 4 },
        geometry: { type: 'Polygon', coordinates: [[[-122, 46], [-121, 46], [-121, 47], [-122, 47], [-122, 46]]] } });
    const catalog = [capture('scene_new'), capture('scene_old')];
    await context.route(`${origin}/leaflet.*`, route => route.fulfill({ body: assets[route.request().url().endsWith('.js') ? 0 : 1],
        contentType: route.request().url().endsWith('.js') ? 'text/javascript' : 'text/css' }));
    // `switch=1` adds Peakbagger's basemap switch as MasterMap.aspx ships it:
    // Google/Bing stack over the Leaflet map; leaving them or a regional
    // projection replaces the map; every switch then removes each layer that
    // has an attribution and adds the new credited basemap.
    const nativeSwitch = `var maptype='LL', REGIONAL=['L_RO'];
        function MapChange(code){
            var lmap=mapsPlaceholder, center=lmap.getCenter(), zoom=lmap.getZoom(), leaflet=document.getElementById('map'), google=document.getElementById('gmap');
            if(code.charAt(0)==='G'){ maptype='GG'; google.style.zIndex=3; leaflet.style.zIndex=2; }
            else {
                if(maptype!=='LL'||REGIONAL.indexOf(code)>=0||lmap.options.crs!==L.CRS.EPSG3857){
                    lmap.off(); lmap.remove();
                    lmap=window.mapsPlaceholder=L.map('map',{inertia:false,zoomControl:false,crs:REGIONAL.indexOf(code)>=0?L.CRS.EPSG4326:L.CRS.EPSG3857}).setView(center,zoom);
                }
                maptype='LL'; leaflet.style.zIndex=3; google.style.zIndex=2;
            }
            lmap.eachLayer(function(layer){ if(layer.getAttribution()!=null) lmap.removeLayer(layer); });
            if(maptype==='LL') window.nativeTiles=L.tileLayer('/native/{z}/{x}/{y}.png',{attribution:'Native '+code}).addTo(lmap);
        }`;
    await context.route(`${origin}/map/MasterMap.aspx*`, route => { const switching = new URL(route.request().url()).searchParams.has('switch'); return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head>
        <link rel="stylesheet" href="/leaflet.css"><style>html,body,#map{height:100%;margin:0}#selmap{position:absolute;top:10px;right:10px;z-index:1000}${switching ? '#map{z-index:3}#gmap{position:absolute;inset:0;z-index:2;background:#c33}' : ''}</style>
        </head><body>${switching ? '<div id="gmap"></div>' : ''}<div id="map"></div><select id="selmap" aria-label="Base map"${switching ? ' onchange="MapChange(this.value)"' : ''}><option value="L_FIX">Base map</option>${switching ? '<option value="L_CT">Other map</option><option value="G_SA">Google Satellite</option><option value="L_RO">Regional map</option>' : ''}</select><script src="/leaflet.js"></script><script>
        window.mapsPlaceholder=L.map('map',{inertia:false,zoomControl:false}).setView([46.78,-121.74],13);
        L.control.zoom({position:'bottomright'}).addTo(mapsPlaceholder);
        window.nativeTiles=L.tileLayer('/native/{z}/{x}/{y}.png'${switching ? ",{attribution:'Native L_FIX'}" : ''}).addTo(mapsPlaceholder);
        window.nativeRoute=L.polyline([[46.48,-121.51],[46.52,-121.49]],{color:'#e55',weight:5}).addTo(mapsPlaceholder);
        ${switching ? nativeSwitch : ''}
        </script></body></html>` }); });
    // Solid, decoded PNG tiles distinguish loaded satellite imagery from the
    // grey native fallback without using the live imagery service.
    const tiles = await page.evaluate(() => Object.fromEntries(['#a8b1ba', '#315bb0', '#347d61'].map(color => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
        const context = canvas.getContext('2d'); context!.fillStyle = color; context!.fillRect(0, 0, 256, 256);
        return [color, canvas.toDataURL().split(',')[1]];
    })));
    const tile = (color: string) => Buffer.from(tiles[color], 'base64');
    // One composed service tile contains BLM, USFS and other federal parcels.
    const landTiles = await page.evaluate(() => Object.fromEntries(Array.from({length:8}, (_, mask) => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
        const context = canvas.getContext('2d');
        for (const [index, [color, x, width]] of ([['#e69f00', 0, 96], ['#0072b2', 96, 96], ['#919191', 192, 64]] as [string, number, number][]).entries()) {
            if (mask & (1 << index)) { context!.fillStyle = color; context!.fillRect(x, 0, width, 256); }
        }
        return [mask, canvas.toDataURL().split(',')[1]];
    })));
    // Map pixels only: the open menu's swatches, text and slider match map colors.
    // Opacity, unlike visibility, leaves the focused control focused.
    const mapOnly = { style: '.bpb-map-layers, .bpb-map-stats { opacity: 0 !important; }' };
    const mapImage = (pathname: string) => (pathname.includes('MasterMap') ? page.locator('#map') : page.locator('iframe#if'))
        .screenshot(mapOnly);
    const countImageColors = (png: Buffer, colors: number[][]) => page.evaluate(async ({ data, colors }) => {
        const image = new Image(); image.src = 'data:image/png;base64,' + data; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d'); context!.drawImage(image, 0, 0);
        const pixels = context!.getImageData(0, 0, canvas.width, canvas.height).data;
        return colors.map((color: number[]) => {
            let count = 0;
            for (let i = 0; i < pixels.length; i += 4) if (color.every((value: number, channel: number) => Math.abs(value - pixels[i + channel]) <= 2)) count++;
            return count;
        });
    }, { data: png.toString('base64'), colors });
    await context.route(`${origin}/native/**`, route => route.fulfill({ contentType: 'image/png', body: tile('#a8b1ba') }));
    await context.route('https://planetarycomputer.microsoft.com/**', async route => {
        const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type' };
        if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers: cors }); return; }
        if (route.request().url().includes('/api/stac/')) {
            searches++;if(forbidCatalog)errors.push('A disabled overlay requested a catalog while the parked renderer resumed.');
            if (holdCatalog) await new Promise(resolve => held.push(resolve as () => void));
            await route.fulfill({ status: failedCatalog ? 503 : 200, contentType: 'application/json',
                headers: cors, body: JSON.stringify({ features: catalog }) });
        } else {
            tileRequests++;
            const url = route.request().url();
            // Failure belongs to the selected older pass. An outgoing Latest
            // request can still reach the interceptor after the picker changes.
            if (imageryMode === 'partial' && url.includes('item=scene_old')) missingImageryUrl ??= url;
            if (imageryMode === 'hold' && url === missingImageryUrl || imageryMode === 'pan-hold' && url.includes('item=scene_pan'))
                await new Promise(resolve => heldImagery.push(resolve as () => void));
            await route.fulfill({ status: imageryMode === 'partial' && url === missingImageryUrl ? 404 : 200, contentType: 'image/png', headers: cors,
                body: tile(url.includes('scene_old') || url.includes('scene_pan_old') ? '#315bb0' : '#347d61') });
        }
    });
    let slopeMode = 'ready', missingSlopeUrl: string | null = null; const slopeRequests = new Map(), heldSlope: (() => void)[] = [];
    // Routing disables HTTP caching here. Check exact URL identity through
    // the installed handoff, leaving cache-hit counts to --usgs-trace.
    const exportsByPage = new WeakMap<typeof page,Set<string>>();
    let sharedSlopeUrls = 0;
    resources.defer('held slope tiles', () => { slopeMode = 'ready'; heldSlope.splice(0).forEach(resolve => resolve()); });
    const terrainPng = slopePng(steepTerrain());
    await context.route('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/**', async route => {
        const url = route.request().url(), count = (slopeRequests.get(url) || 0) + 1; slopeRequests.set(url, count);
        const owner = route.request().frame().page();
        if (!exportsByPage.has(owner)) exportsByPage.set(owner,new Set());
        exportsByPage.get(owner)!.add(url);
        const [z,x,y] = new URL(url).pathname.slice(0,-4).split('/').slice(-3).map(Number);
        if (z < 11 || url !== terrainTileUrl({z,x,y})) errors.push('Noncanonical terrain tile');
        if (slopeMode === 'partial' || slopeMode === 'network-recover') missingSlopeUrl ??= url;
        if (slopeMode === 'network-recover' && url === missingSlopeUrl && count === 1) return route.abort('failed');
        if (slopeMode === 'hold' && url === missingSlopeUrl) await new Promise(resolve => heldSlope.push(resolve as () => void));
        if (slopeMode === 'partial' && url === missingSlopeUrl || slopeMode === 'recover' && count === 1)
            return route.fulfill({ status: slopeMode === 'partial' ? 404 : 503, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' }, body: 'Unavailable' });
        return route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: terrainPng });
    });
    let landMode = 'ready'; const heldLand: (() => void)[] = [];
    resources.defer('held public-land tiles', () => { landMode = 'ready'; heldLand.splice(0).forEach(resolve => resolve()); });
    await context.route('https://edits.nationalmap.gov/**', async route => {
        const layers = JSON.parse(new URL(route.request().url()).searchParams.get('dynamicLayers')!);
        // The live provider rejects this old compound ownership predicate.
        // Reproduce its refusal so a healthy-looking fixture cannot hide it.
        if (layers.some((layer: {definitionExpression: string}) => /\bNOT IN\b|\bOR\b/.test(layer.definitionExpression))) {
            return route.fulfill({ status: 403, contentType: 'text/html', body: 'Map service refused the compound filter.' });
        }
        const base = layers.find((layer: LeafletLayer) => layer.id === 0);
        assert.equal(base.drawingInfo.renderer.defaultSymbol.style, 'esriSFSNull');
        assert.match(base.definitionExpression, /1=0|Own_Type IN/);
        const mask = (layers.some((layer: LeafletLayer) => layer.definitionExpression === "Own_Type = 'FED' AND Mang_Name = 'BLM'") ? 1 : 0)
            | (layers.some((layer: LeafletLayer) => layer.definitionExpression === "Own_Type = 'FED' AND Mang_Name = 'USFS'") ? 2 : 0)
            | (layers.some((layer: {definitionExpression: string; drawingInfo: {renderer: {field1?: string}}}) =>
                layer.definitionExpression === "Own_Type = 'FED'" && layer.drawingInfo.renderer.field1 === 'Mang_Name') ? 4 : 0);
        if (landMode === 'hold') await new Promise(resolve => heldLand.push(resolve as () => void));
        if (landMode === 'error') return route.fulfill({ status: 503, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' }, body: 'Unavailable' });
        return route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: Buffer.from(landTiles[mask], 'base64') });
    });
    let bcRequests = 0, albertaRequests = 0;
    const canadianTile = Buffer.from(await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
        const context = canvas.getContext('2d'); context!.fillStyle = '#e69f00'; context!.fillRect(0, 0, 112, 256);
        context!.fillStyle = '#ae8596'; context!.fillRect(112, 0, 64, 256);
        return canvas.toDataURL().split(',')[1];
    }), 'base64');
    await context.route('https://maps.gov.bc.ca/**', route => {
        bcRequests++;
        const url = new URL(route.request().url());
        assert.equal(url.pathname, '/arcgis/rest/services/whse/bcgw_pub_whse_cadastre/MapServer/export');
        assert.equal(JSON.parse(url.searchParams.get('dynamicLayers')!)[0].drawingInfo.renderer.defaultSymbol.style, 'esriSFSNull');
        return route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: canadianTile });
    });
    await context.route('https://geospatial.alberta.ca/**', route => {
        albertaRequests++;
        const params = new URL(route.request().url()).searchParams;
        assert.equal(params.get('outFields'), 'objectid,crownclass');
        assert.equal(params.get('resultOffset'), '0');
        const [left, bottom, right, top] = params.get('geometry')!.split(',').map(Number);
        const ring = (x1: number, y1: number, x2: number, y2: number) => [[left + (right-left)*x1, bottom + (top-bottom)*y1], [left + (right-left)*x2, bottom + (top-bottom)*y1], [left + (right-left)*x2, bottom + (top-bottom)*y2], [left + (right-left)*x1, bottom + (top-bottom)*y2], [left + (right-left)*x1, bottom + (top-bottom)*y1]];
        return route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ spatialReference: { wkid: 3857 }, features: [
            { attributes: { objectid: 1, crownclass: 'Provincial' }, geometry: { rings: [ring(0,0,.65,1), ring(.2,.2,.4,.4)] } },
            { attributes: { objectid: 2, crownclass: 'Municipal' }, geometry: { rings: [ring(.65,0,.85,1)] } },
            { attributes: { objectid: 3, crownclass: 'Private' }, geometry: { rings: [ring(.85,0,1,1)] } },
        ] }) });
    });
    // Half full heat, half no activity. The first answer after consent is the
    // refusal Strava gives a browser without a signed-in session.
    let stravaSignedIn = false; const stravaRequests: string[] = [];
    const stravaTile = Buffer.from(await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 512;
        const context = canvas.getContext('2d')!; context.fillStyle = '#000'; context.fillRect(0, 0, 512, 512);
        context.fillStyle = '#fff'; context.fillRect(0, 0, 256, 512);
        return canvas.toDataURL().split(',')[1];
    }), 'base64');
    await context.route('https://content-a.strava.com/**', route => {
        stravaRequests.push(route.request().url());
        return stravaSignedIn ? route.fulfill({ contentType: 'image/png', body: stravaTile })
            : route.fulfill({ status: 403, contentType: 'application/xml', body: '<Error><Code>MissingKey</Code></Error>' });
    });
    let snotelCatalogAttempts = 0;
    await context.route('https://wcc.sc.egov.usda.gov/**', route => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith('/stations') && ++snotelCatalogAttempts === 1)
            return route.fulfill({ status: 503, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' }, body: 'Temporarily unavailable' });
        return route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
            body: JSON.stringify(url.pathname.endsWith('/stations') ? snotelStations() : snotelFixture(url.searchParams.get('stationTriplets')!, url.searchParams.get('duration')!, Date.now())) });
    });
    const wait = (fn: () => unknown, description: string) => waitForCondition(() => page.evaluate(fn), { description, timeoutMs: 20000 });
    const verifyCaptureMetadata = async () => {
        const metadata = await waitForCondition(() => page.getByRole('combobox', { name: 'Sentinel-2 capture' }).evaluate(element => ({
            title: (element as HTMLSelectElement).title, selected: (element as HTMLSelectElement).selectedOptions[0]?.title,
            options: Array.from((element as HTMLSelectElement).options, option => ({ label: option.textContent, title: option.title, accessible: option.getAttribute('aria-label') })) })),
        { description: 'dated Sentinel capture choices have loaded', timeoutMs: 20000, isReady: value => value.options.length > 1 });
        assert.ok(metadata.options.length > 1, 'the capture dropdown lists dated alternatives');
        for (const option of metadata.options) {
            assert.match(option.label, /☁ (?:\d+%|\?)/, 'every capture has cloud coverage in its list item');
            assert.match(option.title, /Clouds (?:\d+%|unknown)$/);
            assert.equal(option.accessible, option.title);
        }
        assert.equal(metadata.title, metadata.selected, 'the compact picker retains its full date, timezone and cloud tooltip');
    };
    const registry = await context.newPage();
    await registry.goto('chrome://extensions-internals/');
    const extension = await registry.waitForFunction(() => { try { return JSON.parse(document.body.innerText).find((item: PageItem) => item.name === 'Better Peakbagger'); } catch { return false; } }).then(handle => handle.jsonValue());
    await registry.goto(`chrome-extension://${extension.id}/options/options.html`);
    await registry.evaluate(async () => chrome.storage.sync.set({ bpbSettings: { enable3dMap: true, showSnotel: true, terrainCacheLimitMb: 0, theme: 'light' } }));
    await registry.close();
    await context.route(`${origin}/map/BigMap.aspx?t=OTHER&handoff=1`, route => route.fulfill({contentType:'text/html',body:'<!doctype html><iframe id="if" style="width:100%;height:500px" src="/map/MasterMap.aspx?t=P"></iframe>'}));
    const cases = [];
    for (const pathname of ['/map/MasterMap.aspx?t=P', '/Peak.aspx?pid=2296&layersFixture=1', '/climber/ascent.aspx?aid=1&layersFixture=1', '/map/BigMap.aspx?t=OTHER&layersFixture=1']) {
        exportsByPage.delete(page);
        if (pathname.includes('layersFixture')) await context.route(`${origin}${pathname}`, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>body{margin:16px;font:14px system-ui}iframe{width:100%;height:360px;border:0}</style><h1>Native map fixture</h1><iframe id="if" src="/map/MasterMap.aspx?t=P"></iframe><h2>Following native content</h2><a id="fullscreen" target="_blank" href="/map/BigMap.aspx?t=OTHER&amp;handoff=1">Full Screen</a>' }));
        await page.goto(origin + pathname);
        await wait(() => document.querySelector<PageElement>('.bpb-layers-trigger') && !document.querySelector<PageElement>('.bpb-map-layers')!.hidden, 'real extension Overlays control');
        const native = pathname.includes('MasterMap') ? page : page.frames().find(frame => frame.url().includes('MasterMap.aspx'));
        assert.equal(await native!.locator('.bpb-map-layers').count(), pathname.includes('MasterMap') ? 1 : 0, 'one outer owner');
        assert.equal(await native!.locator('#selmap').isVisible(), true, 'native basemap picker stays visible in its original corner');
        const mapBox = (await (pathname.includes('MasterMap') ? page.locator('#map') : page.locator('iframe#if')).boundingBox())!;
        const overlayBox = (await page.locator('.bpb-layers-trigger').boundingBox())!, baseBox = (await native!.locator('#selmap').boundingBox())!;
        assert.ok(Math.abs(overlayBox.x - mapBox.x - 10) <= 1, 'overlay trigger is 10px from the actual map left edge');
        assert.ok(Math.abs(mapBox.x + mapBox.width - baseBox.x - baseBox.width - 10) <= 1, 'native basemap stays 10px from the map right edge');
        assert.equal(await page.locator('.bpb-layers-panel [aria-label="Base map"]').count(), 0, 'overlay menu contains no basemap selector');
        assert.equal(await page.locator('.bpb-layers-panel').isVisible(), false, 'starts collapsed');
        await page.getByRole('button', { name: /^Overlays/ }).click();
        await native!.locator('#map').click({ position: { x: mapBox.width - 50, y: 80 } });
        assert.equal(await page.locator('.bpb-layers-panel').isVisible(), true, 'native map clicks preserve the open overlay menu');
        await native!.locator('#selmap').click(); await page.keyboard.press('Escape');
        assert.equal(await page.locator('.bpb-layers-panel').isVisible(), true, 'native basemap and Escape preserve the open overlay menu');
        if (pathname.includes('layersFixture')) {
            await page.getByRole('heading', { name: 'Following native content', exact: true }).click();
            assert.equal(await page.locator('.bpb-layers-panel').isVisible(), true, 'clicking other page content preserves the open overlay menu');
        }
        await turnOn(page, 'Sentinel-2');
        assert.equal(await page.getByRole('slider', { name: 'Sentinel-2 opacity' }).isVisible(), true, 'Sentinel settings open under their row');
        await page.locator('.bpb-layers-detail:not([hidden])').filter({ hasText: 'Coverage' }).waitFor();
        await verifyCaptureMetadata();
        await waitForCondition(() => native!.evaluate(() => Object.values(mapsPlaceholder._layers).some(layer => layer.options?.bpbOverlay && Object.values(layer._tiles || {}).some(({el}) => el.width && el.getContext?.('2d')!.getImageData(128,128,1,1).data[3] === 255))), { description: 'decoded opaque Sentinel mosaic tile' });
        const slider = page.getByRole('slider', { name: 'Sentinel-2 opacity' });
        await slider.fill('50'); await slider.dispatchEvent('input'); await slider.dispatchEvent('change');
        assert.ok(await native!.evaluate(() => Object.values(mapsPlaceholder._layers).some(layer => layer.options?.bpbOverlay && layer.options.opacity === 0.5)));
        const pixel = async () => {
            const png = await mapImage(pathname);
            return page.evaluate(async data => {const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;const ctx=canvas.getContext('2d');ctx!.drawImage(image,0,0);return [...ctx!.getImageData(Math.floor(canvas.width*.7),Math.floor(canvas.height*.7),1,1).data];},png.toString('base64'));
        };
        const expected=[110,151,142];
        await waitForCondition(pixel,{description:'50 percent opacity applied once to overlapping scenes',isReady:rgba=>expected.every((value,i)=>Math.abs(value-rgba[i])<=2)});
        if(cases.length===0){
            const naive=await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d');ctx!.fillStyle='#a8b1ba';ctx!.fillRect(0,0,1,1);ctx!.globalAlpha=.5;ctx!.fillStyle='#347d61';ctx!.fillRect(0,0,1,1);ctx!.fillRect(0,0,1,1);return [...ctx!.getImageData(0,0,1,1).data];});
            assert.throws(()=>assert.ok(expected.every((value,i)=>Math.abs(value-naive[i])<=2)),'the pixel assertion rejects per-scene alpha');
            await slider.fill('0');await slider.dispatchEvent('input');
            await waitForCondition(pixel,{description:'zero opacity exposes the unchanged native map',isReady:rgba=>[168,177,186].every((value,i)=>Math.abs(value-rgba[i])<=2)});
            await slider.fill('100');await slider.dispatchEvent('input');
            await waitForCondition(pixel,{description:'full opacity paints the composed imagery',isReady:rgba=>[52,125,97].every((value,i)=>Math.abs(value-rgba[i])<=2)});
        }
        for (const label of ['Slope angle', 'Public lands']) await turnOn(page, label);
        const landResult = await waitForCondition(() => page.evaluate(() => {
            const row = document.querySelector('[data-layer="land"]');
            return { ready: row?.querySelector<PageElement>('.bpb-layers-value')?.hidden === false,
                status: row?.querySelector('.bpb-layers-row-status')?.textContent || '' };
        }), { description: 'default public-land request reaches a visible result', isReady: result => result.ready || /Couldn.t load/.test(result.status) });
        assert.equal(landResult.ready,true,`Public lands must render default selected types; status=${landResult.status}`);
        await waitForCondition(() => native!.evaluate(() => Object.values(mapsPlaceholder._layers).filter(layer => layer.options?.bpbOverlay && layer._tiles).length === 3), { description: 'three independently layered rasters' });
        // A different scene set from the same pass is normal near a footprint
        // boundary. Hold replacement imagery after a same-zoom pan: removing
        // the layer here would visibly expose the native basemap again.
        await page.getByRole('checkbox', { name: 'Slope angle', exact: true }).uncheck();
        await page.getByRole('checkbox', { name: 'Public lands', exact: true }).uncheck();
        const sentinelOpacity = page.getByRole('slider', { name: 'Sentinel-2 opacity' });
        await showSettings(page, 'Sentinel-2');
        await sentinelOpacity.fill('100'); await sentinelOpacity.dispatchEvent('input');
        const painted = await waitForCondition(async () => countImageColors(await mapImage(pathname), [[52, 125, 97]]),
            { description: `loaded imagery before panning ${pathname}`, isReady: counts => counts[0] > 10000 });
        if (output && cases.length === 0) { await mkdir(output, { recursive: true }); await page.screenshot({ path: path.join(output, 'sentinel-before-pan.png') }); }
        const originalCapture = catalog[0];
        catalog[0] = { ...originalCapture, id: 'scene_pan' }; imageryMode = 'pan-hold';
        await native!.evaluate(() => { window.__panBasemap = nativeTiles; mapsPlaceholder.panBy([32, 0], { animate: false }); });
        await waitForCondition(() => heldImagery.length, { description: 'replacement scene tiles are held after the pan', isReady: count => count > 0 });
        const during = await countImageColors(await mapImage(pathname), [[52, 125, 97]]);
        assert.ok(during[0] >= painted[0] * .8, `panning retains painted imagery while replacements load: ${during[0]} of ${painted[0]} pixels`);
        if (output && cases.length === 0) await page.screenshot({ path: path.join(output, 'sentinel-pan-pending.png') });
        assert.equal(await native!.evaluate(() => nativeTiles === window.__panBasemap && mapsPlaceholder.hasLayer(nativeTiles)), true, 'pan preserves the native basemap');
        imageryMode = 'ready'; heldImagery.splice(0).forEach(resolve => resolve());
        await wait(() => document.querySelector<PageElement>('[data-layer="sentinel"] .bpb-layers-value')?.hidden === false, 'replacement scene tiles finish');
        catalog[0] = originalCapture;
        for (const label of ['Slope angle', 'Public lands']) await turnOn(page, label);
        await waitForCondition(() => native!.evaluate(() => Object.values(mapsPlaceholder._layers).filter(layer => layer._tiles)
            .every(layer => !layer._loading && Object.values(layer._tiles!).every(({ el, loaded }) => loaded && Number(window.getComputedStyle(el).opacity) >= .99))),
        { description: 'all native rasters finish loading and fading before the pan' });
        await native!.evaluate(() => {
            const bounds = document.getElementById('map')!.getBoundingClientRect(), cx = (bounds.left + bounds.right) / 2, cy = (bounds.top + bounds.bottom) / 2;
            window.__panLayers = Object.values(mapsPlaceholder._layers).filter(layer => layer._tiles).map(layer => ({ layer,
                tile: Object.values(layer._tiles!).map(({ el }) => el).sort((a, b) => {
                    const distance = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return Math.hypot((r.left + r.right) / 2 - cx, (r.top + r.bottom) / 2 - cy); };
                    return distance(a) - distance(b);
                })[0] }));
            window.__panFades = [];
            window.__panRoute = nativeRoute.getElement!();
            window.__panObserver = new window.MutationObserver(() => {
                for (const { layer, tile } of window.__panLayers) if (tile.isConnected && Number(window.getComputedStyle(tile).opacity) < .99) window.__panFades.push(layer.options!.pane);
            });
            for (const { tile } of window.__panLayers) window.__panObserver.observe(tile, { attributes: true, attributeFilter: ['style'] });
            mapsPlaceholder.panBy([-16, 16], { animate: false });
        });
        await wait(() => ['sentinel', 'slope', 'land'].every(id => document.querySelector<PageElement>(`[data-layer="${id}"] .bpb-layers-value`)?.hidden === false),
            'all rasters settle after panning');
        await native!.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await native!.evaluate(() => window.__panLayers.every(({ layer, tile }) => mapsPlaceholder.hasLayer(layer) && tile.isConnected)), true,
            'basemap, Sentinel, slope and land retain their painted center tiles');
        assert.deepEqual(await native!.evaluate(() => { window.__panObserver.disconnect(); return window.__panFades; }), [],
            'already visible native tiles do not fade out when their pixels refresh');
        assert.equal(await native!.evaluate(() => mapsPlaceholder.hasLayer(nativeRoute) && nativeRoute.getElement!() === window.__panRoute && window.__panRoute.isConnected), true,
            'the native route remains attached through raster refreshes');
        await page.getByRole('checkbox', { name: 'Slope angle', exact: true }).uncheck();
        await showSettings(page, 'Public lands');
        await page.getByRole('checkbox', { name: 'All land types', exact: true }).check();
        assert.deepEqual(await page.locator('.bpb-layers-detail:not([hidden]) [data-land-type] label').allTextContents(), ['BLM', 'USFS', 'Other federal', 'State', 'Local / district', 'Tribal']);
        assert.equal(await page.getByRole('link', { name: 'BLM camping rules', exact: true }).isVisible(), true);
        const landOpacity = page.getByRole('slider', { name: 'Public lands opacity' });
        const setLandOpacity = async (value: number) => { await landOpacity.fill(String(value)); await landOpacity.dispatchEvent('input'); };
        const palette = [[230, 159, 0], [0, 114, 178], [145, 145, 145]];
        const landPixels = async (colors: number[][]) => countImageColors(await mapImage(pathname), colors);
        await setLandOpacity(100);
        await waitForCondition(() => landPixels(palette), { description: `BLM, USFS and other federal colors on ${pathname}`, isReady: counts => counts.every(count => count > 1000) });
        await page.getByRole('button', { name: 'Show only BLM land', exact: true }).click();
        await waitForCondition(() => landPixels(palette), { description: `Only BLM removes USFS and other federal pixels on ${pathname}`, isReady: counts => counts[0] > 1000 && counts[1] < 100 && counts[2] < 100 });
        await page.getByRole('checkbox', { name: 'USFS land', exact: true }).check();
        await waitForCondition(() => landPixels(palette), { description: 'independent agency selection colors both requested types', isReady: counts => counts[0] > 1000 && counts[1] > 1000 && counts[2] < 100 });
        const allTypes = page.getByRole('checkbox', { name: 'All land types', exact: true });
        await allTypes.check(); await allTypes.uncheck();
        await waitForCondition(() => landPixels(palette), { description: 'empty filter clears every public-land color', isReady: counts => counts.every(count => count < 100) });
        await allTypes.check();
        await waitForCondition(() => landPixels(palette), { description: 'all types restores all public-land colors', isReady: counts => counts.every(count => count > 1000) });
        await setLandOpacity(0);
        await waitForCondition(() => landPixels(palette), { description: 'zero land opacity exposes lower layers', isReady: counts => counts.every(count => count < 1000) });
        const under = await pixel();
        await setLandOpacity(50);
        const blended = palette.map(color => color.map((value, i) => Math.round((value + under[i]) / 2)));
        await waitForCondition(() => landPixels(blended), { description: 'BLM/USFS opacity applies once to the composed export', isReady: counts => counts.every(count => count > 1000) });
        await setLandOpacity(25);
        const defaultBlend = palette.map(color => color.map((value, i) => Math.round(value * 0.25 + under[i] * 0.75)));
        await waitForCondition(() => landPixels(defaultBlend), { description: 'BLM/USFS default opacity preserves distinct tints', isReady: counts => counts.every(count => count > 1000) });
        if (output && cases.length === 0) { await mkdir(output, { recursive: true }); await page.screenshot({ path: path.join(output, 'native-land-25.png') }); }
        await turnOn(page, 'Slope angle');
        await native!.evaluate(() => mapsPlaceholder.setZoom(7, { animate: false }));
        await wait(() => document.querySelector('[data-layer="sentinel"] .bpb-layers-row-status')?.textContent === 'Zoom in', 'zoomed-out Sentinel explains its catalog limit');
        if (output && cases.length === 0) await page.screenshot({ path: path.join(output, 'native-zoom.png') });
        for (const id of ['slope', 'land']) {
            await wait(() => ['slope', 'land'].every(id => document.querySelector(`[data-layer="${id}"] .bpb-layers-row-status`)?.textContent === 'Zoom in'), 'zoomed-out native rasters request a closer view');
            assert.equal(await page.locator(`[data-layer="${id}"] .bpb-layers-spinner`).isVisible(), false);
        }
        await native!.evaluate(() => {
            mapsPlaceholder.setView([46.851731, -121.760395], 17, { animate: false });
            window.__snotelRevealMoves = 0; mapsPlaceholder.on('moveend', () => window.__snotelRevealMoves++);
        });
        if (cases.length === 0) await page.evaluate(() => {
            window.addEventListener('message', event => {
                const data = event.data;
                if (event.source !== window || event.origin !== window.location.origin) return;
                if (data?.__bpbMapLayers && data.dir === 'toPage' && data.type === 'stations' && !data.error) window.__membershipStations = data.stations;
                if (data?.__bpbPeakSnow && data.dir === 'toCS' && data.type === 'get') window.__membershipRequest = data.requestId;
            });
        });
        await turnOn(page, 'SNOTEL stations');
        await waitForCondition(() => native!.evaluate(() => window.__snotelRevealMoves > 0 && mapsPlaceholder.getZoom() < 17
            && mapsPlaceholder.getBounds().contains([46.78266, -121.74767])), { description: `SNOTEL activation auto-zoom on ${pathname}` });
        assert.equal(await page.locator('[data-layer="snotel"]').getAttribute('data-selected'), 'true', 'SNOTEL activation selects its own details');
        await page.locator('.bpb-layers-detail:not([hidden])').filter({ hasText: /stations? in view/ }).waitFor();
        assert.ok(await native!.locator('.bpb-snotel-marker').count() > 0, 'viewport stations rendered');
        await page.evaluate(() => {
            window.__stationPanSettled = false;
            const settled = (event: MessageEvent) => {
                const data = event.data;
                if (event.source === window && event.origin === window.location.origin && data?.__bpbMapLayers && data.dir === 'toPage' && data.type === 'stations') {
                    window.__stationPanSettled = true; window.removeEventListener('message', settled);
                }
            };
            window.addEventListener('message', settled);
        });
        await native!.evaluate(() => { window.__panStationMarkers = [...document.querySelectorAll<HTMLElement>('.bpb-snotel-marker')]; mapsPlaceholder.panBy([2, 0], { animate: false }); });
        await wait(() => window.__stationPanSettled && document.querySelector<PageElement>('[data-layer="snotel"] .bpb-layers-value')?.hidden === false,
            'station membership refresh completes after a same-zoom pan');
        assert.equal(await native!.evaluate(() => window.__panStationMarkers.every(marker => marker.isConnected)), true,
            'unchanged SNOTEL markers remain attached while panning');
        if (cases.length === 0) {
            await native!.locator('.bpb-snotel-marker').first().click();
            const link = native!.getByRole('link', { name: 'View NRCS snow data', exact: true }); await link.focus();
            await link.evaluate(element => { window.__membershipLink = element as HTMLElement; });
            await page.evaluate(() => window.postMessage({ __bpbPeakSnow: true, dir: 'toPage', type: 'availability', enabled: true }, window.location.origin));
            await page.waitForFunction(() => Number.isInteger(window.__membershipRequest));
            await page.evaluate(() => window.postMessage({ __bpbPeakSnow: true, dir: 'toPage', type: 'stations', requestId: window.__membershipRequest, stations: window.__membershipStations }, window.location.origin));
            await native!.getByRole('button', { name: /^Show conditions at/ }).waitFor();
            assert.equal(await link.evaluate(element => element === window.__membershipLink && document.activeElement === element), true, 'late membership keeps the real Leaflet popup and focused link');
            if (output) await page.screenshot({ path: path.join(output, 'native-popup-membership.png') });
            await native!.getByRole('button', { name: /^Show conditions at/ }).focus();
            await page.evaluate(() => window.postMessage({ __bpbPeakSnow: true, dir: 'toPage', type: 'availability', enabled: false }, window.location.origin));
            await native!.getByRole('button', { name: /^Show conditions at/ }).waitFor({ state: 'detached' });
            assert.equal(await link.evaluate(element => document.activeElement === element), true, 'revoked action returns focus to its NRCS link');
            await native!.locator('.leaflet-popup-close-button').click();
        }
        assert.equal(snotelCatalogAttempts, 2, 'station metadata recovered once, then reused the device-local catalog');
        assert.equal(await native!.evaluate(() => mapsPlaceholder.hasLayer(nativeTiles) && mapsPlaceholder.hasLayer(nativeRoute)), true, 'native layers preserved');
        const before = searches;
        await slider.count();
        await native!.evaluate(() => mapsPlaceholder.panBy([10,0], {animate:false}));
        await waitForCondition(() => searches > before, {description:'one active catalog owner refreshes'});
        if(output){await mkdir(output,{recursive:true});await page.screenshot({path:path.join(output,`detail-${cases.length}.png`)});await page.locator('[data-layer="snotel"] .bpb-layers-disclosure').click();await page.screenshot({path:path.join(output,`overview-${cases.length}.png`)});if(cases.length===1){for(const id of ['slope','land']){await page.locator(`[data-layer="${id}"] .bpb-layers-disclosure`).click();await page.screenshot({path:path.join(output,`${id}-detail.png`)});await page.locator(`[data-layer="${id}"] .bpb-layers-disclosure`).click();}}}
        await page.getByRole('button', {name:/^Overlays/}).click();
        assert.equal(await page.locator('.bpb-layers-panel').isVisible(), false);
        if (output) { await mkdir(output,{recursive:true}); await page.screenshot({path:path.join(output,`map-${cases.length}.png`)}); }
        if(pathname.startsWith('/Peak.aspx')){
            await page.getByRole('button',{name:/^Overlays/}).click();
            await showSettings(page, 'Public lands');
            await page.getByRole('button',{name:'Show only BLM land',exact:true}).click();
            await showSettings(page, 'Sentinel-2');
            const picker=page.locator('[aria-label="Sentinel-2 capture"]');const chosen=await picker.locator('option').nth(1).getAttribute('value');await picker.selectOption(chosen);
            await page.getByRole('button',{name:/^Overlays/}).click();
            const [destination]=await Promise.all([context.waitForEvent('page'),page.locator('#fullscreen').click()]);await destination.waitForLoadState();
            await destination.waitForFunction(()=>document.querySelector<PageElement>('[data-layer="slope"] input')?.checked===true);
            await destination.waitForFunction(()=>document.querySelector<PageElement>('[data-layer="slope"] .bpb-layers-value')?.hidden===false);
            sharedSlopeUrls = [...exportsByPage.get(destination) ?? []].filter(url=>exportsByPage.get(page)?.has(url)).length;
            assert.ok(sharedSlopeUrls,'Embedded and Full Screen must share exact elevation URLs');
            assert.equal(await destination.locator('.bpb-layers-panel').isVisible(),false,'full-screen handoff starts compact');
            assert.equal(await destination.locator('[data-layer="sentinel"] input').isChecked(),true);
            await destination.locator('.bpb-layers-trigger').click();await destination.locator('[data-layer="sentinel"] .bpb-layers-disclosure').click();
            await destination.waitForFunction(expected=>document.querySelector<PageElement>('[aria-label="Sentinel-2 capture"]')?.value===expected,chosen);
            await destination.locator('[data-layer="land"] .bpb-layers-disclosure').click();
            assert.equal(await destination.getByRole('checkbox',{name:'BLM land',exact:true}).isChecked(),true);
            assert.equal(await destination.getByRole('checkbox',{name:'USFS land',exact:true}).isChecked(),false,'Full Screen retains the selected types');
            await destination.reload();await destination.waitForFunction(()=>!!document.querySelector('[data-layer="slope"] input'));
            assert.equal(await destination.locator('[data-layer="slope"] input').isChecked(),false,'consumed handoff is not replayed on reload');
            await destination.locator('.bpb-layers-trigger').click();await destination.locator('[data-layer="land"] .bpb-layers-disclosure').click();
            assert.equal(await destination.getByRole('checkbox',{name:'BLM land',exact:true}).isChecked(),true);
            assert.equal(await destination.getByRole('checkbox',{name:'USFS land',exact:true}).isChecked(),false,'saved filter persists after reload with layers off');
            await turnOn(destination, 'Public lands');
            await destination.getByRole('checkbox',{name:'All land types',exact:true}).check();
            await waitForCondition(() => context.serviceWorkers()[0].evaluate(async () => ((await chrome.storage.sync.get('bpbSettings')).bpbSettings as { bpbMapOverlayOpacityV1?: { landTypes?: string[] } } | undefined)?.bpbMapOverlayOpacityV1?.landTypes?.includes('USFS')),
                {description:'restored type selection reaches synced settings before closing its page'});
            await destination.close();
        }
        cases.push(pathname);
    }
    await page.goto(`${origin}/Peak.aspx?pid=2296&layersFixture=1`);
    await page.getByRole('button', { name: /^Overlays/ }).click();
    const regionalMap = page.frames().find(frame => frame.url().includes('MasterMap.aspx'))!;
    for (const label of ['Slope angle', 'Public lands', 'SNOTEL stations']) await turnOn(page, label);
    await page.locator('.bpb-layers-detail:not([hidden])').filter({ hasText: /stations? in view/ }).waitFor();
    const regionGeometry = () => page.evaluate(() => ['h1', 'iframe#if', 'h2', '.bpb-layers-trigger', ...['sentinel','slope','land','snotel'].map(id => `[data-layer="${id}"]`)]
        .map(selector => { const rect = document.querySelector(selector)!.getBoundingClientRect(); return [rect.x, rect.y, rect.width, rect.height]; }));
    const regionalBefore = await regionGeometry();
    await regionalMap.evaluate(() => mapsPlaceholder.setView([45.98, 7.65], 13, { animate: false }));
    await wait(() => ['slope','land','snotel'].every(id => {
        const checkbox = document.querySelector<PageElement>(`[data-layer="${id}"] input`); return checkbox?.disabled && !checkbox.checked;
    }), 'unsupported native overlays turn off and become unavailable');
    assert.deepEqual(await regionGeometry(), regionalBefore, 'regional availability keeps native headings, map, following content and overview anchored');
    assert.equal(await regionalMap.evaluate(() => Object.values(mapsPlaceholder._layers).some(layer => layer.options?.bpbOverlay)), false, 'unsupported native overlays and stations are removed');
    assert.equal(await page.getByRole('checkbox', { name: 'Sentinel-2', exact: true }).isEnabled(), true, 'global imagery remains offered');
    if (output) await page.screenshot({ path: path.join(output, 'regional-alps-native.png') });
    await regionalMap.evaluate(() => mapsPlaceholder.setView([46.78, -121.74], 13, { animate: false }));
    await wait(() => ['slope','land','snotel'].every(id => !document.querySelector<PageElement>(`[data-layer="${id}"] input`)?.disabled), 'returning to coverage restores available controls');
    for (const id of ['slope','land','snotel']) assert.equal(await page.locator(`[data-layer="${id}"] input`).isChecked(), false, 'returning never silently re-enables overlays');
    cases.push('native regional availability cancels overlays and preserves layout without auto-reactivation');
    // The reported bug: overlays on, then Peakbagger's own basemap picker.
    await page.goto(`${origin}/map/MasterMap.aspx?t=P&switch=1`);
    await page.getByRole('button', { name: /^Overlays/ }).click();
    for (const label of ['Sentinel-2', 'Slope angle', 'Public lands']) await turnOn(page, label);
    const overlayIds = ['sentinel', 'slope', 'land'];
    const overlaysPainted = (description: string) => wait(() => ['sentinel', 'slope', 'land'].every(id => document.querySelector<PageElement>(`[data-layer="${id}"] .bpb-layers-value`)?.hidden === false)
        && Object.values(mapsPlaceholder._layers).filter(layer => layer.options?.bpbOverlay && layer._tiles && Object.keys(layer._tiles).length).length === 3, description);
    const switchState = () => page.evaluate(() => ({
        note: document.querySelector<PageElement>('.bpb-layers-note')?.hidden === false ? document.querySelector('.bpb-layers-note')!.textContent : null,
        rows: ['sentinel', 'slope', 'land'].map(id => { const input = document.querySelector<HTMLInputElement>(`[data-layer="${id}"] input`)!; return [input.checked, input.disabled]; }),
        overlays: Object.values(mapsPlaceholder._layers).filter(layer => layer.options?.bpbOverlay).length,
        credit: document.querySelector('#map .leaflet-control-attribution')?.textContent || '',
        controls: document.querySelectorAll('.bpb-map-layers').length,
        trigger: document.querySelector('.bpb-layers-trigger')!.getAttribute('aria-label'),
    }));
    await overlaysPainted('three overlays paint before the basemap switch');
    await page.locator('#selmap').selectOption('L_CT');
    await overlaysPainted('overlays stay painted through a Leaflet-to-Leaflet switch');
    let switched = await switchState();
    assert.deepEqual(switched.rows, overlayIds.map(() => [true, false]), 'the switch leaves every chosen overlay on and usable');
    assert.match(switched.credit, /Native L_CT/); assert.doesNotMatch(switched.credit, /Native L_FIX/);
    assert.match(switched.credit, /Copernicus Sentinel-2/, 'overlay sources stay credited after the native credit clear');
    assert.match(switched.credit, /AWS Terrain Tiles/); assert.match(switched.credit, /PAD-US/);
    await page.locator('#selmap').selectOption('G_SA');
    await wait(() => document.querySelector<PageElement>('.bpb-layers-note')?.hidden === false, 'Google explains why overlays are held');
    switched = await switchState();
    assert.match(switched.note!, /Google or Bing/);
    assert.deepEqual(switched.rows, overlayIds.map(() => [true, true]), 'held overlays keep the user’s choice but cannot be toggled unseen');
    assert.equal(switched.overlays, 0, 'nothing draws on the hidden Leaflet map');
    assert.match(switched.trigger!, /unavailable on this basemap/);
    assert.equal(await page.locator('.bpb-layers-trigger').isVisible(), true, 'the Overlays control stays reachable over Google');
    if (output) await page.screenshot({ path: path.join(output, 'native-google-held.png') });
    const googleMap = await page.evaluateHandle(() => mapsPlaceholder);
    await page.locator('#selmap').selectOption('L_FIX');
    await overlaysPainted('overlays resume on the replacement map after Google');
    switched = await switchState();
    assert.equal(await page.evaluate(previous => previous !== mapsPlaceholder, googleMap), true, 'leaving Google replaced the Leaflet map');
    assert.equal(switched.note, null); assert.deepEqual(switched.rows, overlayIds.map(() => [true, false]));
    assert.equal(switched.controls, 1, 'one Overlays control after the map is replaced');
    assert.match(switched.credit, /Copernicus Sentinel-2/);
    await page.locator('#selmap').selectOption('L_RO');
    await wait(() => /regional basemap/.test(document.querySelector<PageElement>('.bpb-layers-note')?.hidden === false ? document.querySelector('.bpb-layers-note')!.textContent! : ''), 'a regional projection holds overlays');
    switched = await switchState();
    assert.equal(switched.overlays, 0, 'nothing draws in a projection the tiles do not match');
    assert.deepEqual(switched.rows, overlayIds.map(() => [true, true])); assert.equal(switched.controls, 1);
    await page.locator('#selmap').selectOption('L_CT');
    await overlaysPainted('overlays resume after the regional map');
    switched = await switchState();
    assert.deepEqual(switched.rows, overlayIds.map(() => [true, false])); assert.equal(switched.controls, 1);
    await page.getByRole('checkbox', { name: 'Slope angle', exact: true }).uncheck();
    await wait(() => Object.values(mapsPlaceholder._layers).filter(layer => layer.options?.bpbOverlay && layer._tiles).length === 2, 'toggling still works after the switches');
    await turnOn(page, 'Slope angle');
    await overlaysPainted('re-enabled slope paints after the switches');
    // The real link, Settings page, background route and storage event, with the
    // map left open in the other tab.
    const usgsRequests: string[] = [];
    await context.route('https://elevation.nationalmap.gov/**', route => {
        const url = new URL(route.request().url()); usgsRequests.push(url.href);
        if (!url.pathname.endsWith('/exportImage') || !url.searchParams.get('renderingRule')?.includes('"outputPixelType":"F32"')) errors.push('Unexpected USGS slope request');
        return route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: terrainPng });
    });
    const sourceSwitch = async (name: string, credit: RegExp, former: RegExp) => {
        await page.waitForFunction(name => document.querySelector('.bpb-slope-provider [data-shown="true"]')?.textContent === name
            && document.querySelector<HTMLElement>('[data-layer="slope"] .bpb-layers-value')?.hidden === false, name);
        const state = await switchState();
        assert.match(state.credit, credit); assert.doesNotMatch(state.credit, former, 'the previous source is no longer credited');
        assert.deepEqual(state.rows, overlayIds.map(() => [true, false]), 'changing the source changes no overlay choice');
        assert.equal(state.overlays, 3);
    };
    if (await page.locator('[data-layer="slope"] .bpb-layers-disclosure').getAttribute('aria-expanded') !== 'true') await page.locator('[data-layer="slope"] .bpb-layers-disclosure').click();
    const slider = page.getByRole('slider', { name: 'Slope angle opacity' }); await slider.fill('45'); await slider.dispatchEvent('input');
    assert.equal(usgsRequests.length, 0, 'the default never contacts USGS for shading');
    const [settingsPage] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: 'Change source' }).click()]);
    await settingsPage.waitForURL(/^chrome-extension:.*options\.html#map-chart-map$/);
    await settingsPage.getByRole('radio', { name: 'USGS 3DEP' }).check();
    await sourceSwitch('USGS 3DEP', /USGS 3DEP/, /AWS Terrain Tiles/);
    assert.ok(usgsRequests.length, 'the open map asked the chosen provider');
    if (output) await page.screenshot({ path: path.join(output, 'slope-source-usgs.png') });
    const awsRequests = [...slopeRequests.values()].reduce((sum, count) => sum + count, 0);
    await page.evaluate(() => mapsPlaceholder.panBy([300, 0], { animate: false }));
    await overlaysPainted('USGS paints new tiles after a pan');
    assert.equal([...slopeRequests.values()].reduce((sum, count) => sum + count, 0), awsRequests, 'AWS receives nothing while USGS is selected');
    await settingsPage.getByRole('radio', { name: /^AWS Terrain Tiles/ }).check();
    await sourceSwitch('AWS Terrain Tiles', /AWS Terrain Tiles/, /USGS 3DEP/);
    assert.equal(await slider.inputValue(), '45', 'opacity survives both switches');
    await settingsPage.close();
    cases.push('Change source opens Settings; an open map switches AWS → USGS → AWS with one provider, credit and set of requests');
    await page.getByRole('checkbox', { name: 'Slope angle', exact: true }).uncheck();
    await page.getByRole('checkbox', { name: 'Public lands', exact: true }).uncheck();
    await page.getByRole('checkbox', { name: 'Sentinel-2', exact: true }).uncheck();
    cases.push('native basemap picker keeps Sentinel, slope and land through Leaflet, Google, replaced and regional maps; held state explained; one control');
    await page.goto(`${origin}/Peak.aspx?pid=2296&layersFixture=1`);
    await page.getByRole('button', { name: /^Overlays/ }).click();
    const slopeMap = page.frames().find(frame => frame.url().includes('MasterMap.aspx'))!;
    // Check the stylesheet in the real embedded document as soon as
    // Leaflet marks the loaded canvas, before its next animation tick.
    await slopeMap.evaluate(() => {
        window.__slopeOpacity = [];
        window.__slopeObserver = new MutationObserver(records => {
            for (const {target} of records) {
                if (target instanceof HTMLCanvasElement && target.classList.contains('leaflet-tile-loaded')) {
                    window.__slopeOpacity.push(Number(getComputedStyle(target).opacity));
                }
            }
        });
        window.__slopeObserver.observe(document.getElementById('map')!,{subtree:true,attributes:true,attributeFilter:['class']});
    });
    slopeMode = 'recover'; slopeRequests.clear();
    await turnOn(page, 'Slope angle');
    await wait(() => document.querySelector<PageElement>('[data-layer="slope"] .bpb-layers-value')?.hidden === false, 'temporary slope failures recover automatically');
    const readyOpacity = await slopeMap.evaluate(() => {
        window.__slopeObserver.disconnect();
        return window.__slopeOpacity;
    });
    assert.ok(readyOpacity.length && readyOpacity.every(value => value === 1), 'ready slope canvases still fade in the embedded map');
    assert.ok([...slopeRequests.values()].some(count => count === 2), 'real transient requests were retried');
    assert.ok([...slopeRequests.values()].every(count => count <= 2), 'slope recovery stays bounded');
    await page.getByRole('checkbox', { name: 'Slope angle', exact: true }).uncheck();
    slopeMode = 'network-recover'; slopeRequests.clear(); missingSlopeUrl = null;
    await turnOn(page, 'Slope angle');
    const networkRecovery = await waitForCondition(() => page.evaluate(() => {
        const row = document.querySelector('[data-layer="slope"]');
        return {ready:row?.querySelector<PageElement>('.bpb-layers-value')?.hidden === false,
            status:row?.querySelector('.bpb-layers-row-status')?.textContent || ''};
    }), {description:'embedded-map network failure reaches a visible slope result', isReady:value=>value.ready || /Partly loaded|Couldn.t load/.test(value.status)});
    assert.equal(networkRecovery.ready,true,`embedded-map slope fetch recovers automatically; status=${networkRecovery.status}`);
    assert.equal(slopeRequests.get(missingSlopeUrl),2,'retry the failed native iframe fetch once');
    assert.ok([...slopeRequests.values()].every(count=>count<=2),'network recovery cannot loop');
    cases.push('embedded-map native network rejection recovers automatically without partial slope feedback');
    await page.getByRole('checkbox', { name: 'Slope angle', exact: true }).uncheck();
    slopeMode = 'partial'; slopeRequests.clear(); missingSlopeUrl = null;
    await turnOn(page, 'Slope angle');
    await wait(() => document.querySelector('[data-layer="slope"] .bpb-layers-row-status')?.textContent === 'Partly loaded', 'partial slope shading is explained');
    await slopeMap.evaluate(() => {
        const layer = Object.values(mapsPlaceholder._layers).find(item => item.options?.pane === 'bpb-overlay-slope');
        window.__slopeGoodTiles = Object.values(layer!._tiles!).map(item => item.el).filter(el => el.getContext('2d')!.getImageData(128, 128, 1, 1).data[3] === 255);
    });
    assert.ok(await slopeMap.evaluate(() => window.__slopeGoodTiles.length > 0), 'available shading is painted');
    if (output) await page.screenshot({ path: path.join(output, 'slope-partial.png') });
    const slopeRecovery = page.getByRole('button', { name: /^(Retry|Reload)$/ }); await slopeRecovery.focus();
    const slopeRecoveryBox = await slopeRecovery.boundingBox(), beforeSlopeRequests = [...slopeRequests.values()].reduce((sum, count) => sum + count, 0);
    slopeMode = 'hold'; await slopeRecovery.click();
    await waitForCondition(() => heldSlope.length, { description: 'native slope retry waits only for the missing tile', isReady: count => count === 1 });
    assert.equal([...slopeRequests.values()].reduce((sum, count) => sum + count, 0), beforeSlopeRequests + 1);
    assert.deepEqual(await slopeRecovery.boundingBox(), slopeRecoveryBox);
    assert.equal(await slopeMap.evaluate(() => window.__slopeGoodTiles.every(el => el.isConnected && el.getContext('2d')!.getImageData(128, 128, 1, 1).data[3] === 255)), true, 'retry leaves successful native canvases painted');
    slopeMode = 'ready'; heldSlope.splice(0).forEach(resolve => resolve());
    await wait(() => document.querySelector<PageElement>('[data-layer="slope"] .bpb-layers-value')?.hidden === false, 'native slope recovery clears the partial warning');
    assert.deepEqual(await slopeRecovery.boundingBox(), slopeRecoveryBox);
    cases.push('native slope automatic recovery, partial coverage and retry only missing tiles without clearing good shading');
    await page.goto(`${origin}/Peak.aspx?pid=2296&layersFixture=1`);
    await page.getByRole('button', { name: /^Overlays/ }).click(); landMode = 'error';
    await turnOn(page, 'Public lands');
    await wait(() => document.querySelector('[data-layer="land"] .bpb-layers-row-status')?.textContent === 'Couldn’t load', 'native public-land failure is explained in its row');
    await wait(() => document.querySelector('.bpb-layers-detail:not([hidden]) .bpb-layers-retry')?.getAttribute('aria-disabled') === 'false', 'native land retries have settled before user recovery');
    const recovery = page.getByRole('button', { name: /^(Retry|Reload)$/ }); await recovery.focus();
    const recoveryBox = (await recovery.boundingBox())!; landMode = 'hold'; await recovery.click();
    await waitForCondition(() => heldLand.length, { description: 'retry is waiting on actual public-land tile work', isReady: count => count >= 4 });
    assert.equal(await page.locator('[data-layer="land"] .bpb-layers-row-status').textContent(), 'Loading');
    assert.equal(await recovery.getAttribute('aria-disabled'), 'true'); assert.deepEqual(await recovery.boundingBox(), recoveryBox);
    const heldCount = heldLand.length; await recovery.press('Enter'); assert.equal(heldLand.length, heldCount, 'repeated activation does not duplicate tile work');
    if (output) await page.screenshot({ path: path.join(output, 'native-loading.png') });
    landMode = 'ready'; heldLand.splice(0).forEach(resolve => resolve());
    await wait(() => document.querySelector<PageElement>('[data-layer="land"] .bpb-layers-value')?.hidden === false, 'successful native retry clears the failure');
    assert.equal(await recovery.textContent(), 'Reload'); assert.equal(await recovery.evaluate(element => document.activeElement === element), true);
    assert.deepEqual(await recovery.boundingBox(), recoveryBox);
    if (output) await page.screenshot({ path: path.join(output, 'native-recovered.png') });
    cases.push('native readable loading/failure, body wait, guarded retry and focused recovery');
    await turnOn(page, 'Sentinel-2');
    await verifyCaptureMetadata();
    const nativePicker = page.getByRole('combobox', { name: 'Sentinel-2 capture' });
    const nativePinned = await nativePicker.locator('option').nth(1).getAttribute('value');
    await wait(() => document.querySelector<PageElement>('[data-layer="sentinel"] .bpb-layers-value')?.hidden === false, 'Latest imagery settles before the user selects a different capture');
    imageryMode = 'partial'; missingImageryUrl = null; await nativePicker.selectOption(nativePinned);
    await waitForCondition(() => page.locator('[data-layer="sentinel"] .bpb-layers-row-status').textContent(),
        { description: 'native imagery explains partial coverage', isReady: value => value === 'Partly loaded' });
    const searchesBeforeRecovery = searches, imageryRetry = page.getByRole('button', { name: /^(Retry|Reload)$/ });
    imageryMode = 'hold'; await imageryRetry.click();
    await waitForCondition(() => heldImagery.length, { description: 'native imagery retries its missing tile', isReady: count => count === 1 });
    assert.equal(searches, searchesBeforeRecovery, 'image recovery does not repeat the capture search');
    assert.equal(await nativePicker.inputValue(), nativePinned);
    imageryMode = 'ready'; heldImagery.splice(0).forEach(resolve => resolve());
    await wait(() => document.querySelector<PageElement>('[data-layer="sentinel"] .bpb-layers-value')?.hidden === false, 'native imagery recovery clears its partial warning');
    await verifyCaptureMetadata();
    await page.getByRole('checkbox', { name: 'Sentinel-2', exact: true }).uncheck();
    await showSettings(page, 'Public lands');
    cases.push('native imagery recovers the pinned pass without a new catalog or full redraw');
    // Exercise real MAIN -> isolated -> worker tile messages. Native permission
    // prompts are deliberately stubbed so this hidden check cannot steal focus.
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    await worker.evaluate(() => {
        (globalThis as unknown as BCPermissionHost).__bpbBCPermission = { allowed: false, requests: 0 };
        const contains = chrome.permissions.contains.bind(chrome.permissions);
        chrome.permissions.contains = permission => permission.origins?.includes('https://maps.gov.bc.ca/*') ? Promise.resolve((globalThis as unknown as BCPermissionHost).__bpbBCPermission.allowed) : contains(permission);
        chrome.permissions.request = () => {
            (globalThis as unknown as BCPermissionHost).__bpbBCPermission.requests++;
            if ((globalThis as unknown as BCPermissionHost).__bpbBCPermission.setup) throw new Error('permissions.request requires an extension user action');
            return new Promise(resolve => { (globalThis as unknown as BCPermissionHost).__bpbBCPermission.finish = (allowed: boolean) => { (globalThis as unknown as BCPermissionHost).__bpbBCPermission.allowed = allowed; resolve(allowed); }; });
        };
    });
    for (const [index, pathname] of cases.slice(0, 4).entries()) {
        await page.goto(origin + pathname);
        const native = pathname.includes('MasterMap') ? page : page.frames().find(frame => frame.url().includes('/map/MasterMap.aspx'));
        await waitForCondition(() => native!.evaluate(() => !!window.mapsPlaceholder), { description: 'Canadian native map ready' });
        await native!.evaluate(() => { mapsPlaceholder.setView([54,-124],12,{animate:false}); });
        await page.getByRole('button', { name: /^Overlays/ }).click();
        await turnOn(page, 'Public lands');
        assert.equal(await page.getByRole('slider', { name: 'Public lands opacity' }).isVisible(), true, 'Canadian public land settings open under their row');
        const opacity = page.getByRole('slider', { name: 'Public lands opacity' });
        await opacity.fill('100'); await opacity.dispatchEvent('input');
        await page.getByRole('link', { name: 'BC Crown land rules', exact: true }).waitFor();
        await page.getByRole('checkbox', { name: 'All land types', exact: true }).check();
        if (index === 0) {
            const allow = page.getByRole('button', { name: 'Allow BC land maps', exact: true });
            await allow.waitFor(); assert.equal(bcRequests, 0, 'no BC provider traffic before consent');
            const geometry = (await allow.boundingBox())!;
            await allow.click();
            await waitForCondition(() => worker.evaluate(() => (globalThis as unknown as BCPermissionHost).__bpbBCPermission.requests), { description: 'trusted Allow reaches the worker synchronously', isReady: value => value === 1 });
            assert.deepEqual(await allow.boundingBox(), geometry, 'Allow remains anchored while permission is pending');
            assert.equal(await allow.evaluate(element => element === document.activeElement), true, 'permission pending retains action focus');
            await worker.evaluate(() => (globalThis as unknown as BCPermissionHost).__bpbBCPermission.finish!(false));
            await wait(() => document.querySelector('.bpb-layers-detail:not([hidden])')?.textContent.includes('BC access not granted.'), 'permission denial feedback');
            assert.deepEqual(await allow.boundingBox(), geometry, 'denial keeps the action anchored');
            await worker.evaluate(() => { (globalThis as unknown as BCPermissionHost).__bpbBCPermission.setup = true; });
            const [setup] = await Promise.all([context.waitForEvent('page'), allow.click()]); await setup.waitForLoadState();
            assert.ok(new URL(setup.url()).pathname === '/bc-land/access.html', 'Firefox-style gesture failure opens only the packaged setup');
            await setup.evaluate(() => { chrome.permissions.request = () => new Promise(resolve => { (globalThis as unknown as { __bcSetupFinish: unknown }).__bcSetupFinish = resolve; }); });
            await setup.getByRole('button', { name: 'Allow access', exact: true }).click();
            await setup.waitForFunction(() => typeof (globalThis as unknown as { __bcSetupFinish: unknown }).__bcSetupFinish === 'function');
            await worker.evaluate(() => { (globalThis as unknown as BCPermissionHost).__bpbBCPermission.allowed = true; });
            await setup.evaluate(() => (globalThis as unknown as { __bcSetupFinish(granted: boolean): void }).__bcSetupFinish(true));
            await setup.getByRole('button', { name: 'Return to map', exact: true }).waitFor();
            if (output) await setup.screenshot({ path: path.join(output, 'bc-setup.png') });
            await Promise.all([setup.waitForEvent('close'), setup.getByRole('button', { name: 'Return to map', exact: true }).click()]);
        }
        const screenshot = () => mapImage(pathname);
        const counts = () => screenshot().then(png => countImageColors(png, [[230,159,0],[174,133,150]]));
        await waitForCondition(counts, { description: `Crown and municipal BC pixels on ${pathname}`, isReady: values => values.every((value: number) => value > 1000) });
        if (output) await page.screenshot({ path: path.join(output, `canada-bc-${index}.png`) });
        await opacity.fill('0'); await opacity.dispatchEvent('input');
        await waitForCondition(counts, { description: 'zero Canadian land opacity', isReady: values => values.every((value: number) => value < 1000) });
        const beforeBC = bcRequests;
        await native!.evaluate(() => { mapsPlaceholder.setView([51.18,-115.57],13,{animate:false}); });
        await page.getByRole('link', { name: 'Alberta camping rules', exact: true }).waitFor();
        assert.equal(await page.getByRole('link', { name: 'BC Crown land rules', exact: true }).count(), 0, 'Banff does not request BC access');
        await opacity.fill('100'); await opacity.dispatchEvent('input');
        await waitForCondition(counts, { description: `Alberta classified polygons on ${pathname}`, isReady: values => values.every((value: number) => value > 1000) });
        assert.equal(bcRequests, beforeBC, 'Alberta camera uses no BC provider');
        assert.equal(await native!.evaluate(() => Object.values(mapsPlaceholder._layers).filter(layer => layer.options?.bpbOverlay).every(layer => Object.values(layer._tiles || {}).filter(tile => tile.loaded).every(({el}) => {
            const context = el.getContext('2d');
            return context!.getImageData(76,179,1,1).data[3] === 0 && context!.getImageData(240,128,1,1).data[3] === 0;
        }))), true, 'Alberta polygon holes and private parcels remain clear');
        if (output) await page.screenshot({ path: path.join(output, `canada-ab-${index}.png`) });
        await native!.evaluate(() => { mapsPlaceholder.setView([55,-112],13,{animate:false}); });
        await wait(() => {
            const input = document.querySelector<PageElement>('[data-layer="land"] input'); return input?.disabled && !input.checked;
        }, 'unsupported Alberta area disables public lands');
        assert.equal(await native!.evaluate(() => Object.values(mapsPlaceholder._layers).some(layer => layer.options?.pane === 'bpb-overlay-land')), false,
            'unsupported Alberta removes the overlay instead of keeping empty tile resources');
    }
    const boundaryMap = page.frames().find(frame => frame.url().includes('MasterMap.aspx'));
    await worker.evaluate(() => { (globalThis as unknown as BCPermissionHost).__bpbBCPermission.allowed = false; (globalThis as unknown as BCPermissionHost).__bpbBCPermission.setup = false; delete (globalThis as unknown as BCPermissionHost).__bpbBCPermission.finish; });
    await boundaryMap!.evaluate(() => mapsPlaceholder.setView([49,-122],10,{animate:false}));
    await turnOn(page, 'Public lands');
    await page.getByRole('slider', { name: 'Public lands opacity' }).fill('100');
    await page.getByRole('slider', { name: 'Public lands opacity' }).dispatchEvent('input');
    await wait(() => document.querySelector('[data-layer="land"] .bpb-layers-row-status')?.textContent === 'Partly loaded', 'BC permission does not hide US land coverage');
    if (output) await page.screenshot({ path: path.join(output, 'land-boundary-partial.png') });
    await waitForCondition(() => mapImage('/peak.aspx').then(png => countImageColors(png, [[230,159,0]])),
        { description: 'US land remains painted at the provider boundary', isReady: values => values[0] > 1000 });
    await page.getByRole('button', { name: 'Allow BC land maps', exact: true }).click();
    await waitForCondition(() => worker.evaluate(() => typeof (globalThis as unknown as BCPermissionHost).__bpbBCPermission.finish === 'function'), { description: 'explicit boundary access action' });
    await worker.evaluate(() => (globalThis as unknown as BCPermissionHost).__bpbBCPermission.finish!(true));
    await wait(() => document.querySelector<PageElement>('[data-layer="land"] .bpb-layers-value')?.hidden === false, 'boundary provider access recovers missing coverage');
    cases.push('partial land at the US/BC boundary preserves US coverage and explicit BC access');
    await page.getByRole('checkbox', { name: 'Public lands', exact: true }).uncheck();
    // The Strava heatmap uses the same relay. Its tiles need consent first,
    // then the user's own Strava session.
    await worker.evaluate(() => {
        const strava: StravaPermissionHost['__bpbStrava'] = { allowed: false, requests: [] };
        (globalThis as unknown as StravaPermissionHost).__bpbStrava = strava;
        const contains = chrome.permissions.contains.bind(chrome.permissions);
        chrome.permissions.contains = permission => permission.origins?.includes('https://content-a.strava.com/*') ? Promise.resolve(strava.allowed) : contains(permission);
        chrome.permissions.request = permission => {
            strava.requests.push(permission);
            return new Promise(resolve => { strava.finish = allowed => { strava.allowed = allowed; resolve(allowed); }; });
        };
    });
    await turnOn(page, 'Strava heatmap');
    const allowStrava = page.getByRole('button', { name: 'Allow Strava access', exact: true });
    await allowStrava.waitFor();
    assert.deepEqual(stravaRequests, [], 'no Strava traffic before consent');
    // Clicking scrolls to the action once, so measure from there.
    await allowStrava.scrollIntoViewIfNeeded();
    const allowBox = await allowStrava.boundingBox();
    for (const allowed of [false, true]) {
        await allowStrava.click();
        await waitForCondition(() => worker.evaluate(() => typeof (globalThis as unknown as StravaPermissionHost).__bpbStrava.finish === 'function'), { description: 'trusted Strava Allow reaches the worker' });
        assert.deepEqual(await allowStrava.boundingBox(), allowBox, 'Strava Allow stays anchored while pending');
        await worker.evaluate(answer => { const { __bpbStrava: strava } = globalThis as unknown as StravaPermissionHost; strava.finish!(answer); delete strava.finish; }, allowed);
        if (!allowed) {
            await wait(() => document.querySelector('[data-overlay="strava"]:not([hidden])')?.textContent.includes('Strava access not granted.'), 'Strava denial feedback');
            assert.deepEqual(stravaRequests, [], 'a refusal sends nothing');
        }
    }
    assert.deepEqual(await worker.evaluate(() => (globalThis as unknown as StravaPermissionHost).__bpbStrava.requests),
        [{ origins: ['https://content-a.strava.com/*'] }, { origins: ['https://content-a.strava.com/*'] }]);
    await wait(() => document.querySelector('[data-overlay="strava"]:not([hidden])')?.textContent.includes('Open Strava’s heatmap page'), 'Strava sign-in guidance');
    if (output) await page.screenshot({ path: path.join(output, 'strava-sign-in.png') });
    // Its page is another tab. Opening it lets the tiles through, and coming
    // back is all the user has to do.
    await context.route('https://www.strava.com/**', route => { stravaSignedIn = true; return route.fulfill({ contentType: 'text/html', body: '<title>Strava</title>' }); });
    const stravaOpacity = page.getByRole('slider', { name: 'Strava heatmap opacity' });
    await stravaOpacity.fill('100'); await stravaOpacity.dispatchEvent('input');
    const heatPixels = () => page.locator('iframe#if').screenshot().then(png => countImageColors(png, [[253, 224, 71]]));
    assert.ok((await heatPixels())[0] < 1000);
    const openStrava = page.getByRole('button', { name: 'Open Strava’s heatmap page. Opens in a new tab.', exact: true });
    const [stravaPage] = await Promise.all([context.waitForEvent('page'), openStrava.click()]);
    await stravaPage.waitForLoadState();
    assert.equal(stravaPage.url(), 'https://www.strava.com/maps/global-heatmap'); assert.equal(await stravaPage.evaluate(() => window.opener === null && document.referrer === ''), true, 'Strava’s page learns nothing about this one');
    // Outlast the pause that one refusal starts, as reading the page would.
    await new Promise(resolve => setTimeout(resolve, 2100));
    await stravaPage.close(); await page.bringToFront();
    // Automation keeps every tab visible and focused, so report the return.
    await page.evaluate(() => {
        for (const hidden of [true, false]) {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
            document.dispatchEvent(new Event('visibilitychange'));
        }
        Reflect.deleteProperty(document, 'hidden');
    });
    await waitForCondition(heatPixels, { description: 'Strava heat painted on the native map', timeoutMs: 30000, intervalMs: 500, isReady: values => values[0] > 1000 });
    assert.ok(stravaRequests.every(url => /^https:\/\/content-a\.strava\.com\/identified\/globalheat\/run\/grayscale\/\d+\/\d+\/\d+\.png\?v=20&missing=empty$/.test(url)), 'only heatmap tiles are requested');
    if (output) await page.screenshot({ path: path.join(output, 'strava-native.png') });
    const firstSport = stravaRequests.length;
    await page.getByRole('checkbox', { name: 'Winter', exact: true }).check();
    await waitForCondition(async () => stravaRequests.length, { description: 'winter tiles are requested', timeoutMs: 20000, isReady: count => count > firstSport });
    await wait(() => document.querySelector('[data-overlay="strava"]:not([hidden])')?.textContent.includes('Dark lines are quiet trails'), 'both sports have loaded');
    assert.ok((stravaRequests as string[]).slice(firstSport).every((url: string) => url.includes('/globalheat/winter/')), 'foot tiles already on the map are not requested again');
    if (output) await page.screenshot({ path: path.join(output, 'strava-sports-native.png') });
    await page.getByRole('button', { name: 'Show only foot sports', exact: true }).click();
    await waitForCondition(heatPixels, { description: 'foot heat alone', timeoutMs: 20000, isReady: values => values[0] > 1000 });
    await stravaOpacity.fill('0'); await stravaOpacity.dispatchEvent('input');
    await waitForCondition(heatPixels, { description: 'zero Strava opacity', isReady: values => values[0] < 1000 });
    await page.getByRole('checkbox', { name: 'Strava heatmap, experimental', exact: true }).uncheck();
    await page.locator('[data-layer="strava"] .bpb-layers-disclosure').click();
    cases.push('Strava heatmap stays silent until allowed, explains a missing sign-in and paints on the native map');
    const dem = Buffer.from('UklGRoIAAABXRUJQVlA4THYAAAAv/8F/AD8gFkzyR94dhICgyHPTY/6zQwZFtW1TKqigggoqqKCC/rM/wx3R/wkI/M//A+P38h+YpefnP1DLz8t/4Fauz38gV4/Pf2DXtuc/0OvT+Y//+I/41uc/wDsv/wHdffkP4N6T/4DtvfkP0P6T/4CM/8Ef', 'base64');
    await context.route('https://tiles.mapterhorn.com/**', route => route.fulfill({contentType:'image/webp',headers:{'access-control-allow-origin':'*'},body:dem}));
    // Full Screen uses the viewport, rather than an unstyled iframe's 300x150
    // HTML default, so corner and navigation measurements match the live shell.
    await context.route(`${origin}/map/BigMap.aspx?t=A&d=1&c=900001`, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>html,body,iframe{width:100%;height:100%;margin:0;border:0;display:block}</style><iframe id="if" src="/map/MasterMap.aspx?t=A&d=2296&c=900001"></iframe>' }));
    await page.goto(`${origin}/map/BigMap.aspx?t=A&d=1&c=900001`);
    await page.getByRole('button',{name:/^Overlays/}).click();
    await turnOn(page, 'Sentinel-2');
    assert.equal(await page.getByRole('slider',{name:'Sentinel-2 opacity'}).isVisible(),true);
    const capturePicker = page.getByRole('combobox',{name:'Sentinel-2 capture'});
    await wait(() => document.querySelector<PageElement>('[aria-label="Sentinel-2 capture"]')!.options.length > 1,'native capture choices');
    const older = await capturePicker.locator('option').nth(1).getAttribute('value');
    await capturePicker.selectOption(older);
    await page.getByRole('slider',{name:'Sentinel-2 opacity'}).fill('100');
    await page.getByRole('slider',{name:'Sentinel-2 opacity'}).dispatchEvent('input');
    const toggle = page.locator('#bpb-terrain-toggle');
    await page.waitForFunction(() => (document.getElementById('bpb-terrain-toggle') as HTMLButtonElement | null)?.disabled === false);
    // Every frame of the switch must name the pinned pass, not only the last one.
    await capturePicker.evaluate(node => { const host = window as unknown as { __pinnedNames: Set<string> }; host.__pinnedNames = new Set();
        const record = () => { host.__pinnedNames.add((node as HTMLSelectElement).value); requestAnimationFrame(record); }; record(); });
    await toggle.click();
    const terrain = page.frameLocator('#bpb-terrain-frame');
    await terrain.locator('canvas.maplibregl-canvas').waitFor();
    await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')?.getAttribute('aria-pressed') === 'true');
    assert.equal(await page.locator('.bpb-layers-panel').isVisible(),true,'switching to 3D preserves the expanded menu');
    await wait(() => document.querySelector('.bpb-layers-detail:not([hidden])')?.textContent.includes('Coverage'),'preserved Sentinel detail in 3D');
    await verifyCaptureMetadata();
    const renderer = await terrain.locator('canvas.maplibregl-canvas').evaluate(canvas => {const gl=(canvas as HTMLCanvasElement).getContext('webgl2')!;const info=gl.getExtension('WEBGL_debug_renderer_info');return info?gl.getParameter(info.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);});
    assert.ok(renderer && !/swiftshader|software|llvmpipe/i.test(renderer), `hardware renderer required: ${renderer}`);
    const coloredPixels = async (color: string) => {
        const png = await terrain.locator('canvas.maplibregl-canvas').screenshot(mapOnly);
        return page.evaluate(async ({data,color}) => {const image = new Image();image.src='data:image/png;base64,'+data;await image.decode();const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;const ctx=canvas.getContext('2d');ctx!.drawImage(image,0,0);const pixels=ctx!.getImageData(0,0,canvas.width,canvas.height).data;let count=0;for(let i=0;i<pixels.length;i+=4)if(color==='slope'?pixels[i+2]>pixels[i]*1.15&&pixels[i]>pixels[i+1]*1.12:color==='blue'?pixels[i+2]>pixels[i+1]*1.3&&pixels[i+2]>pixels[i]*1.5:color==='usfs'?pixels[i+2]>pixels[i]*1.3&&pixels[i+2]>pixels[i+1]*.9:color==='gold'?pixels[i]>pixels[i+1]*1.1&&pixels[i+1]>pixels[i+2]*1.7:pixels[i+1]>pixels[i+2]*1.15&&pixels[i+1]>pixels[i]*1.4)count++;return count;},{data:png.toString('base64'),color});
    };
    const bluePixels=()=>coloredPixels('blue');
    await waitForCondition(bluePixels,{description:'painted pinned capture in hardware 3D',timeoutMs:30000,isReady:count=>count>1000});
    assert.deepEqual(await page.evaluate(() => [...(window as unknown as { __pinnedNames: Set<string> }).__pinnedNames]), [older], 'pinned pass survives engine handoff');
    const beforeTerrainPan = await bluePixels(), originalOldCapture = catalog[1];
    catalog[1] = { ...originalOldCapture, id: 'scene_pan_old' }; imageryMode = 'pan-hold';
    const drag = (await terrain.locator('canvas.maplibregl-canvas').boundingBox())!;
    assert.equal(await terrain.locator('canvas.maplibregl-canvas').evaluate(canvas => {
        const r = canvas.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width * .75, r.top + r.height * .72) === canvas;
    }), true, 'terrain pan begins on exposed canvas');
    await page.mouse.move(drag.x + drag.width * .75, drag.y + drag.height * .72);
    await page.mouse.down(); await page.mouse.move(drag.x + drag.width * .75 - 24, drag.y + drag.height * .72, { steps: 6 }); await page.mouse.up();
    await waitForCondition(() => heldImagery.length, { description: 'terrain replacement imagery held after dragging', timeoutMs: 30000, isReady: count => count > 0 });
    const duringTerrainPan = await bluePixels();
    assert.ok(duringTerrainPan >= beforeTerrainPan * .75, `hardware terrain retains imagery while a new mosaic loads: ${duringTerrainPan} of ${beforeTerrainPan} pixels`);
    if (output) await page.screenshot({ path: path.join(output, 'sentinel-terrain-pan-pending.png') });
    imageryMode = 'ready'; heldImagery.splice(0).forEach(resolve => resolve()); catalog[1] = originalOldCapture;
    await wait(() => document.querySelector<PageElement>('[data-layer="sentinel"] .bpb-layers-value')?.hidden === false, 'terrain replacement imagery finishes');
    cases.push('native basemap/all raster center tiles and fades remain stable through same-zoom pans on four surfaces; hardware Sentinel retains textures during scene refresh');
    await page.getByRole('checkbox', { name: 'Sentinel-2', exact: true }).uncheck();
    imageryMode = 'partial'; missingImageryUrl = null;
    await turnOn(page, 'Sentinel-2');
    await wait(() => document.querySelector('[data-layer="sentinel"] .bpb-layers-row-status')?.textContent === 'Partly loaded', 'terrain imagery explains partial coverage');
    const availableImagery = await waitForCondition(bluePixels, { description: 'available pinned imagery is visible', isReady: count => count > 1000 });
    const terrainImagerySearches = searches; imageryMode = 'hold';
    await page.getByRole('button', { name: /^(Retry|Reload)$/ }).click();
    await waitForCondition(() => heldImagery.length, { description: 'terrain imagery retries its missing tile', isReady: count => count === 1 });
    assert.ok(await bluePixels() >= availableImagery * .9, 'terrain imagery recovery preserves painted tiles');
    assert.equal(searches, terrainImagerySearches); assert.equal(await capturePicker.inputValue(), older);
    imageryMode = 'ready'; heldImagery.splice(0).forEach(resolve => resolve());
    await wait(() => document.querySelector<PageElement>('[data-layer="sentinel"] .bpb-layers-value')?.hidden === false, 'terrain imagery clears recovered failure');
    cases.push('hardware imagery recovers the same capture while retaining good textures');
    await capturePicker.selectOption('latest');
    await waitForCondition(()=>coloredPixels('green'),{description:'explicit latest capture painted in 3D',timeoutMs:30000,isReady:count=>count>1000});
    await page.locator('[data-layer="sentinel"] .bpb-layers-disclosure').click();await page.locator('[data-layer="sentinel"] .bpb-layers-disclosure').click();
    assert.equal(await capturePicker.inputValue(),'latest','frame acknowledgement preserves its matching capture status');
    await capturePicker.selectOption(older);await waitForCondition(bluePixels,{description:'explicit pinned capture repainted in 3D',timeoutMs:30000,isReady:count=>count>1000});
    await terrain.getByRole('combobox',{name:'Base map',exact:true}).selectOption('terrain');
    await waitForCondition(bluePixels,{description:'Sentinel remains painted over terrain-only base',timeoutMs:30000,isReady:count=>count>1000});
    assert.equal(await page.getByRole('checkbox',{name:'Sentinel-2',exact:true}).isChecked(),true);
    await terrain.getByRole('combobox',{name:'Base map',exact:true}).click(); await page.keyboard.press('Escape');
    assert.equal(await page.locator('.bpb-layers-panel').isVisible(),true,'3D basemap interaction preserves the expanded menu');
    const canvas = terrain.locator('canvas.maplibregl-canvas');
    const canvasBox = (await canvas.boundingBox())!;
    await canvas.click({position:{x:canvasBox.width*.7,y:canvasBox.height*.7}});
    assert.equal(await page.locator('.bpb-layers-panel').isVisible(),true,'3D map click preserves the expanded menu');
    await canvas.press('Escape');
    await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')?.getAttribute('aria-pressed') === 'false');
    assert.equal(await page.locator('.bpb-layers-panel').isVisible(),true,'Escape leaves 3D without collapsing Overlays');
    assert.equal(await page.locator('[aria-label="Sentinel-2 capture"]').inputValue(),older);
    await toggle.click();
    await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')?.getAttribute('aria-pressed') === 'true');
    await waitForCondition(bluePixels,{description:'parked renderer resumes selected overlay',timeoutMs:30000,isReady:count=>count>1000});
    assert.equal(await terrain.locator('.bpb-sentinel').count(),0,'overlay settings remain in the outer menu');
    assert.equal(await terrain.getByRole('combobox',{name:'Base map',exact:true}).inputValue(),'terrain','resuming preserves the independent basemap selector');
    assert.ok(await terrain.locator('[aria-label="Base map"] option').count()>=2);
    if(output){await wait(()=>document.querySelector('.bpb-layers-detail:not([hidden])')?.textContent.includes('Coverage'),'settled capture detail for visual inspection');await page.screenshot({path:path.join(output,'3d.png')});}
    await toggle.click();await page.waitForFunction(()=>document.getElementById('bpb-terrain-toggle')!.getAttribute('aria-pressed')==='false');
    await page.locator('[data-layer="sentinel"] input').uncheck();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));forbidCatalog=true;
    await toggle.click();await page.waitForFunction(()=>document.getElementById('bpb-terrain-toggle')!.getAttribute('aria-pressed')==='true');
    assert.equal(await page.locator('[data-layer="sentinel"] input').isChecked(),false,'2D off wins over the parked renderer snapshot');
    await terrain.locator('canvas.maplibregl-canvas').screenshot();
    await turnOn(page, 'Strava heatmap');
    await stravaOpacity.fill('100'); await stravaOpacity.dispatchEvent('input');
    const heat = await waitForCondition(() => coloredPixels('gold'), { description: 'Strava heat over hardware terrain', timeoutMs: 30000, isReady: count => count > 1000 });
    if (output) await page.screenshot({ path: path.join(output, '3d-strava.png') });
    await page.getByRole('checkbox', { name: 'Strava heatmap, experimental', exact: true }).uncheck();
    await page.locator('[data-layer="strava"] .bpb-layers-disclosure').click();
    await waitForCondition(() => coloredPixels('gold'), { description: 'terrain clears the Strava heatmap', timeoutMs: 30000, isReady: count => count < heat / 5 });
    cases.push('Strava heatmap paints and clears on hardware terrain');
    await turnOn(page, 'Public lands');
    assert.equal(await page.getByRole('slider', { name: 'Public lands opacity' }).isVisible(), true, 'settings open under their row in 3D');
    await page.getByRole('checkbox', { name: 'All land types', exact: true }).check();
    assert.equal(await page.getByRole('link', { name: 'BLM camping rules', exact: true }).isVisible(), true);
    const landOpacity = page.getByRole('slider', { name: 'Public lands opacity' });
    await landOpacity.fill('100'); await landOpacity.dispatchEvent('input');
    const gold = await waitForCondition(() => coloredPixels('gold'), { description: 'gold BLM pixels over hardware terrain', timeoutMs: 30000, isReady: count => count > 1000 });
    if (output) await page.screenshot({ path: path.join(output, '3d-land.png') });
    // Terrain lighting shifts blue toward cyan. Require its cool tint here,
    // then prove the colored surface disappears when opacity reaches zero.
    const blue = await waitForCondition(() => coloredPixels('usfs'), { description: 'blue USFS pixels over hardware terrain', timeoutMs: 30000, isReady: count => count > 1000 });
    await page.getByRole('button', { name: 'Show only BLM land', exact: true }).click();
    await waitForCondition(() => coloredPixels('usfs'), { description: 'terrain filter removes unchecked USFS', timeoutMs: 30000, isReady: count => count < blue / 5 });
    await waitForCondition(() => coloredPixels('gold'), { description: 'terrain filter retains selected BLM', timeoutMs: 30000, isReady: count => count > 1000 });
    await toggle.click(); await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')!.getAttribute('aria-pressed') === 'false');
    assert.equal(await page.getByRole('checkbox', { name: 'BLM land', exact: true }).isChecked(), true);
    assert.equal(await page.getByRole('checkbox', { name: 'USFS land', exact: true }).isChecked(), false, 'filter survives terrain-to-native switch');
    await toggle.click(); await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')!.getAttribute('aria-pressed') === 'true');
    await waitForCondition(() => coloredPixels('usfs'), { description: 'parked terrain resumes the current filter', timeoutMs: 30000, isReady: count => count < blue / 5 });
    await page.getByRole('checkbox', { name: 'All land types', exact: true }).check();
    await waitForCondition(() => coloredPixels('usfs'), { description: 'terrain select all restores USFS', timeoutMs: 30000, isReady: count => count > 1000 });
    landMode = 'error'; await page.getByRole('checkbox', { name: 'Public lands', exact: true }).uncheck();
    await turnOn(page, 'Public lands');
    await wait(() => document.querySelector('[data-layer="land"] .bpb-layers-row-status')?.textContent === 'Couldn’t load', 'terrain public-land failure is explained');
    await wait(() => document.querySelector('.bpb-layers-detail:not([hidden]) .bpb-layers-retry')?.getAttribute('aria-disabled') === 'false', 'terrain land retries have settled before user recovery');
    const terrainRetry = page.getByRole('button', { name: /^(Retry|Reload)$/ }); landMode = 'hold'; await terrainRetry.click();
    await waitForCondition(() => heldLand.length, { description: 'terrain retry waits on actual tile work', isReady: count => count >= 4 });
    assert.equal(await page.locator('[data-layer="land"] .bpb-layers-row-status').textContent(), 'Loading');
    assert.equal(await terrainRetry.getAttribute('aria-disabled'), 'true');
    landMode = 'ready'; heldLand.splice(0).forEach(resolve => resolve());
    await wait(() => document.querySelector<PageElement>('[data-layer="land"] .bpb-layers-value')?.hidden === false, 'terrain retry clears stale failure and loading');
    await waitForCondition(() => coloredPixels('gold'), { description: 'terrain repaints after its recovery', timeoutMs: 30000, isReady: count => count > 1000 });
    cases.push('terrain readable failure and real retry loading/success');
    await landOpacity.fill('0'); await landOpacity.dispatchEvent('input');
    await waitForCondition(() => coloredPixels('gold'), { description: 'zero opacity exposes the terrain below BLM', timeoutMs: 30000, isReady: count => count < gold / 5 });
    await waitForCondition(() => coloredPixels('usfs'), { description: 'zero opacity exposes the terrain below USFS', timeoutMs: 30000, isReady: count => count < blue / 5 });
    await page.getByRole('checkbox', { name: 'Slope angle', exact: true }).uncheck();
    slopeMode = 'partial'; missingSlopeUrl = null; slopeRequests.clear();
    await turnOn(page, 'Slope angle');
    await wait(() => document.querySelector('[data-layer="slope"] .bpb-layers-row-status')?.textContent === 'Partly loaded', 'hardware terrain reports partial slope shading');
    const paintedSlope = await waitForCondition(() => coloredPixels('slope'), { description: 'successful slope tiles painted over hardware terrain', timeoutMs: 30000, isReady: count => count > 1000 });
    const terrainSlopeRetry = page.getByRole('button', { name: /^(Retry|Reload)$/ }); slopeMode = 'hold'; await terrainSlopeRetry.click();
    await waitForCondition(() => heldSlope.length, { description: 'terrain slope retry holds its missing tile', isReady: count => count === 1 });
    assert.ok(await coloredPixels('slope') >= paintedSlope * .9, 'reloading the existing terrain source keeps successful slope shading visible');
    if (output) await page.screenshot({ path: path.join(output, 'terrain-slope-loading.png') });
    slopeMode = 'ready'; heldSlope.splice(0).forEach(resolve => resolve());
    await wait(() => document.querySelector<PageElement>('[data-layer="slope"] .bpb-layers-value')?.hidden === false, 'terrain slope recovery clears the partial warning');
    cases.push('hardware terrain keeps available slope shading through partial-tile recovery');
    await page.getByRole('checkbox', { name: 'Slope angle', exact: true }).uncheck();
    await showSettings(page, 'Public lands');
    await toggle.click(); await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')!.getAttribute('aria-pressed') === 'false');
    const canadianNative = page.frames().find(frame => frame.url().includes('/map/MasterMap.aspx'))!;
    await canadianNative.evaluate(() => { mapsPlaceholder.setView([54,-124],12,{animate:false}); });
    await landOpacity.fill('100'); await landOpacity.dispatchEvent('input');
    await page.getByRole('link', { name: 'BC Crown land rules', exact: true }).waitFor();
    await page.getByRole('checkbox', { name: 'All land types', exact: true }).check();
    const before3DBC = bcRequests;
    await toggle.click(); await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')!.getAttribute('aria-pressed') === 'true');
    await waitForCondition(() => coloredPixels('gold'), { description: 'BC Crown parcels through the packaged terrain sender', timeoutMs: 30000, isReady: count => count > 1000 });
    assert.ok(bcRequests > before3DBC, 'embedded terrain frame received BC tiles from the worker');
    if (output) await page.screenshot({ path: path.join(output, 'canada-bc-3d.png') });
    await landOpacity.fill('0'); await landOpacity.dispatchEvent('input');
    await waitForCondition(() => coloredPixels('gold'), { description: 'zero Crown opacity in hardware terrain', timeoutMs: 30000, isReady: count => count < 1000 });
    await toggle.click(); await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')!.getAttribute('aria-pressed') === 'false');
    await canadianNative.evaluate(() => { mapsPlaceholder.setView([51.18,-115.57],13,{animate:false}); });
    await page.getByRole('link', { name: 'Alberta camping rules', exact: true }).waitFor();
    const before3DAB = albertaRequests;
    await landOpacity.fill('100'); await landOpacity.dispatchEvent('input');
    await toggle.click(); await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')!.getAttribute('aria-pressed') === 'true');
    await waitForCondition(() => coloredPixels('gold'), { description: 'Alberta polygons over hardware terrain', timeoutMs: 30000, isReady: count => count > 1000 });
    assert.ok(albertaRequests > before3DAB, 'terrain queried Alberta class-only geometry');
    if (output) await page.screenshot({ path: path.join(output, 'canada-ab-3d.png') });
    await turnOn(page, 'Slope angle');
    // Each activation must finish its camera change before the next one. With
    // reduced motion the native navigation buttons complete synchronously.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (let step = 0; step < 8; step++) await terrain.getByRole('button', { name: 'Zoom out', exact: true }).click();
    await wait(() => ['slope', 'land'].every(id => document.querySelector(`[data-layer="${id}"] .bpb-layers-row-status`)?.textContent === 'Zoom in'), 'zoomed-out hardware rasters request a closer view');
    if (output) await page.screenshot({ path: path.join(output, 'terrain-zoom.png') });
    cases.push('native and hardware 3D zoom limits show Zoom in instead of stale loading');
    await toggle.click(); await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')!.getAttribute('aria-pressed') === 'false');
    await canadianNative.evaluate(() => mapsPlaceholder.setView([45.98, 7.65], 13, { animate: false }));
    await wait(() => ['slope','land','snotel'].every(id => document.querySelector<PageElement>(`[data-layer="${id}"] input`)?.disabled), 'unsupported-region state before terrain handoff');
    await toggle.click(); await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')!.getAttribute('aria-pressed') === 'true');
    await wait(() => ['slope','land','snotel'].every(id => {
        const input = document.querySelector<PageElement>(`[data-layer="${id}"] input`); return input?.disabled && !input.checked;
    }), 'hardware terrain preserves regional availability');
    if (output) await page.screenshot({ path: path.join(output, 'regional-alps-terrain.png') });
    cases.push('unsupported regional state survives native-to-hardware-terrain handoff');
    cases.push('BC Allow pending/denial/retry without layout shift (native prompt stubbed)', 'BC/Alberta native ownership and opacity on all four surfaces', 'Alberta holes/private/unsupported coverage stay clear', 'BC embedded worker sender and Alberta polygons in hardware 3D');
    cases.push('0/50/100 percent mosaic and BLM/USFS pixels with negative control','one-use Full Screen state and pinned pass','3D capture choices, independent base, suspend/resume','off while parked prevents catalog replay', 'BLM/USFS legend, guidance and native/terrain alpha');
    assert.deepEqual(errors, []);
    summary = {browser:'chromium', version:context.browser()!.version(), hidden:true, leaflet:'1.9.4', cases, viewports:[[1000,700]], renderer, tileRequests, sharedSlopeUrls, profile:temporaryRoot};
} catch (error) { primaryError = error; }
await resources.dispose(primaryError as null);
console.log(JSON.stringify({...(summary as object), teardown:'passed'}));
