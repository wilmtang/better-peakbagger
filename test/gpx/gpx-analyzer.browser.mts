/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { FixtureDom, builtBundle, type FixtureWindow } from '../helpers/fixture-dom.mts';
import { waitFor } from '../helpers/fixture-page.mts';
import { rect } from '../helpers/page-types.mts';
import { readCompressedGpxFixture } from '../helpers/gpx-fixtures.mts';
import { suspectSegments, segmentsGpx } from '../helpers/suspect-gpx.mts';
import { localAsUtcGpx, localAsUtcWithStrayPointGpx } from '../helpers/local-as-utc-gpx.mts';

// The MAIN-world analyzer bundle carries tz-lookup, metrics, basemap, the
// peak-marker feed, schema, and the analyzer itself.
const analyzerBundle = await builtBundle('content/gpx-analyzer.js');
const capitolRegressionGpx =
    await readCompressedGpxFixture('capitol-2021-segment-order.gpx.gz.b64');

interface BridgeSettings {
    units?: string;
    distanceUnits?: string;
    elevationUnits?: string;
    temperatureUnits?: string;
    precipitationUnits?: string;
    theme?: string;
    chartDefaultSeries?: string;
    enable3dMap?: boolean;
    showSunMoon?: boolean;
    mapRouteColor?: string;
    mapRouteWidth?: number;
    mapRouteCasingColor?: string;
    mapRouteCasingWidth?: number;
    mapViewportWidth?: number;
    mapViewportHeight?: number;
    rememberMapLayer?: boolean;
    mapLastLayer?: string;
}

interface BridgeMessage {
    __bpb?: boolean;
    __bpbTerrain?: boolean;
    dir?: string;
    kind?: string;
    type?: string;
    requestId?: number;
    ok?: boolean;
    message?: unknown;
    patch?: Record<string, unknown>;
    routeSegments?: unknown[];
    camera?: { center: number[]; zoom: number };
    cacheLimitMb?: number;
    basemap?: Record<string, unknown>;
    basemaps?: { name: string; [key: string]: unknown }[];
    coordinates?: number[] | null;
    series?: string;
    unavailable?: boolean;
    peaks?: Record<string, unknown>[];
    hoverTime?: number | null;
    hovering?: boolean;
    selected?: boolean;
    selectionTime?: number | null;
    [key: string]: unknown;
}

interface ChartPointRaw {
    lat: number;
    lon: number;
    ms?: number;
    rawEleM?: number;
    distM?: number;
    sourceIndex?: number;
    sourcePointId?: string;
}

interface ChartPoint {
    x: number;
    y: number | null;
    _raw: ChartPointRaw | null;
}

interface ChartDataset {
    label: string;
    hidden?: boolean;
    _bpbSeries?: string;
    data: ChartPoint[];
    pointRadius(context: { raw: ChartPoint }): number;
}

interface ChartConfig {
    data: { datasets: ChartDataset[] };
    options: {
        animation?: boolean;
        interaction?: Record<string, unknown>;
        plugins: { legend: { display: boolean } };
        scales: {
            x: { title: { text: string } };
            y: { title: { text: string } };
            xTime?: { position?: string; min?: number; max?: number };
            yDistance?: { title: { text: string } };
            yRoute?: { display: boolean };
        };
        onHover(event: unknown, elements: { datasetIndex: number; index: number }[]): void;
    };
}

interface ChartStubInstance {
    data: ChartConfig['data'];
    options: ChartConfig['options'];
    destroy(): void;
    update?(mode?: string): void;
    isDatasetVisible?(index: number): boolean;
    setDatasetVisibility?(index: number, visible: boolean): void;
}

type AnalyzerWindow = Omit<FixtureWindow, 'Chart'> & {
    Chart?: new (context: unknown, config: ChartConfig) => ChartStubInstance;
};

interface FetchStubResponse {
    ok: boolean;
    status?: number;
    url?: string;
    redirected?: boolean;
    headers?: Headers;
    text(): Promise<string>;
}

const waitForIframe = (frame: HTMLIFrameElement): Promise<void> => {
    const isReady = () => {
        try {
            const doc = frame.contentDocument;
            return Boolean(doc && doc.readyState === 'complete' && doc.location.href === frame.src);
        } catch {
            return false;
        }
    };
    if (isReady()) return Promise.resolve();
    return new Promise(resolve => {
        const onLoad = () => {
            if (!isReady()) return;
            frame.removeEventListener('load', onLoad);
            resolve();
        };
        frame.addEventListener('load', onLoad);
    });
};

const onReparentedIframeLoad = (frame: HTMLIFrameElement, attach: () => void): Promise<void> =>
    new Promise(resolve => {
        const onLoad = () => {
            try {
                if (frame.contentDocument?.location.href !== frame.src) return;
            } catch { /* cross-origin or already stubbed */ }
            frame.removeEventListener('load', onLoad);
            attach();
            // Let the analyzer's load listener and its queued microtasks
            // settle before returning control to the test.
            setTimeout(resolve, 0);
        };
        frame.addEventListener('load', onLoad);
    });

const settingsRevisions = new WeakMap<object, number>();
const bridgeSnapshot = (win: object, settings: BridgeSettings, detail: { kind?: string; requestId?: number; ok?: boolean } = {}) => {
    const revision = (settingsRevisions.get(win) || 0) + 1;
    settingsRevisions.set(win, revision);
    return {
        __bpb: true,
        dir: 'toPage',
        ...detail,
        settings,
        snapshotRevision: revision,
        throughRequestId: detail.kind === 'setResult' ? detail.requestId : 0,
    };
};

const gpx = `<?xml version="1.0"?>
<gpx version="1.1">
  <trk>
    <trkseg>
      <trkpt lat="48.7000" lon="-121.8000"><ele>1000</ele><time>2026-07-10T12:00:00Z</time></trkpt>
      <trkpt lat="48.7100" lon="-121.8100"><ele>1200</ele><time>2026-07-10T12:30:00Z</time></trkpt>
    </trkseg>
    <trkseg>
      <trkpt lat="48.7500" lon="-121.8200"><ele>1800</ele><time>2026-07-10T13:00:00Z</time></trkpt>
      <trkpt lat="48.7600" lon="-121.8150"><ele>2000</ele><time>2026-07-10T13:30:00Z</time></trkpt>
    </trkseg>
  </trk>
</gpx>`;

test('GPX analyzer adds a thick, segment-preserving route casing behind native Leaflet layers', async () => {
    const dom = new FixtureDom(`<!doctype html><body>
      <p>
        <iframe src="https://www.peakbagger.com/map/MasterMap.aspx?cy=48.7&cx=-121.8&z=14&t=A&d=1&c=900001&hj=0"></iframe><br><br>
        GPS Waypoints - Hover or click to see name and lat/long<br>
        <a href="https://www.peakbagger.com/map/BigMap.aspx">Click Here for a Full Screen Map</a><br>
        <span>Note: GPS Tracks may not be accurate.</span>
      </p>
      <table><tr><td>Elevation:</td><td>2,000 m</td></tr></table>
      <p><a href="https://www.peakbagger.com/demo.gpx">Download this GPS track</a></p>
    </body>`, {
        url: 'https://www.peakbagger.com/climber/ascent.aspx?aid=1',
        runScripts: 'outside-only',
    });
    const win = dom.window as unknown as AnalyzerWindow;
    const iframe = win.document.querySelector('iframe') as unknown as HTMLIFrameElement;
    await waitForIframe(iframe);

    interface PolylineLayer {
        _map: MapStub | null;
        broughtToBack: boolean;
        addTo(targetMap: MapStub): this;
        bringToBack(): this;
    }
    interface MapStub {
        layers: PolylineLayer[];
        _layers: Record<string, unknown>;
        invalidateCalls: number;
        center: { lat: number; lng: number };
        zoom: number;
        setViewCalls: { center: number[]; zoom: number; options: Record<string, unknown> }[];
        hasLayer(layer: unknown): boolean;
        getCenter(): { lat: number; lng: number };
        getZoom(): number;
        setView(center: number[], zoom: number, options: Record<string, unknown>): void;
        invalidateSize(): void;
        removeLayer(layer: PolylineLayer): void;
    }

    const polylineCalls: { latLngs: unknown; options: { color?: string; weight?: number; interactive?: boolean }; layer: PolylineLayer }[] = [];
    const sentPatches: Record<string, unknown>[] = [];
    const sentSettingMessages: BridgeMessage[] = [];
    const terrainMessages: BridgeMessage[] = [];
    let chartConfig: ChartConfig | null = null;
    const baseTileLayer = {
        _url: 'https://{s}.tile.example.com/{z}/{x}/{y}{r}.png',
        options: {
            subdomains: 'abc',
            tileSize: 256,
            minZoom: 2,
            maxZoom: 17,
            attribution: '<a href="https://example.com/copyright">© Example Maps</a>',
        },
    };
    const labelTileLayer = {
        _url: 'https://labels.example.com/{z}/{x}/{y}.png',
        options: { zIndex: -1, attribution: 'Labels' },
    };
    // Peakbagger builds basemaps on demand with no per-layer global, so the 3D
    // picker mirrors the #selmap codes via built-in drape specs rather than
    // reading globals; every code below maps to a spec, so all four are offered.
    const calTopoLayer = {
        _url: 'https://ct.example.com/{z}/{x}/{y}.png',
        options: { minZoom: 3, maxZoom: 16, attribution: 'CalTopo' },
    };
    const openTopoLayer = {
        _url: 'https://ot.example.com/{z}/{x}/{y}.png',
        options: { attribution: 'OpenTopo' },
    };
    const makeMap = (): MapStub => ({
        layers: [],
        _layers: { labels: labelTileLayer, base: baseTileLayer },
        invalidateCalls: 0,
        center: { lat: 48.72, lng: -121.79 },
        zoom: 15,
        setViewCalls: [],
        hasLayer(layer) { return layer === baseTileLayer || layer === labelTileLayer; },
        getCenter() { return this.center; },
        getZoom() { return this.zoom; },
        setView(center, zoom, options) {
            this.center = { lat: center[0]!, lng: center[1]! };
            this.zoom = zoom;
            this.setViewCalls.push({ center: [...center], zoom, options: { ...options } });
        },
        invalidateSize() { this.invalidateCalls++; },
        removeLayer(layer) {
            this.layers = this.layers.filter(candidate => candidate !== layer);
            layer._map = null;
        },
    });
    const map = makeMap();
    const L = {
        Browser: { retina: false },
        polyline(latLngs: unknown, options: { color?: string; weight?: number; interactive?: boolean }) {
            const layer: PolylineLayer = {
                _map: null,
                broughtToBack: false,
                addTo(targetMap) {
                    this._map = targetMap;
                    targetMap.layers.push(this);
                    return this;
                },
                bringToBack() {
                    this.broughtToBack = true;
                    return this;
                },
            };
            polylineCalls.push({ latLngs, options, layer });
            return layer;
        },
        circleMarker() {
            throw new Error('hover marker should not be needed to install the route overlay');
        },
    };

    const layerSelect = win.document.createElement('select');
    layerSelect.id = 'selmap';
    layerSelect.innerHTML = '<option value="L_CT">CalTopo</option><option value="L_MT">MyTopo USA/Canada</option><option value="L_OT">Open Topo Map</option><option value="L_OS">Open Street Map</option>';
    let nativeLayerChanges = 0;
    layerSelect.addEventListener('change', () => { nativeLayerChanges++; });
    const iframeDocument = { getElementById: (id: string) => id === 'selmap' ? layerSelect : null };
    // Wrapping the iframe into #bpb-map-viewport reloads it in a real browser;
    // attach Leaflet globals on that settled load before the analyzer's load
    // listener inspects it, matching how MasterMap.aspx initializes.
    const reparentLoaded = onReparentedIframeLoad(iframe, () => {
        Object.defineProperty(iframe, 'contentWindow', {
            configurable: true,
            value: { mapsPlaceholder: map, L, L_CT: calTopoLayer, L_MT: baseTileLayer, L_OT: openTopoLayer, document: iframeDocument, location: { href: 'https://www.peakbagger.com/map/MasterMap.aspx' } },
        });
    });

    (win as unknown as { matchMedia: () => { matches: boolean } }).matchMedia = () => ({ matches: false });
    (win.HTMLCanvasElement.prototype as unknown as { getContext: () => Record<string, unknown> }).getContext = () => ({});
    const peakFeedRequests: string[] = [];
    const peakFeedXml = '<?xml version=\'1.0\' encoding=\'UTF-8\'?><ts>'
        + '<t i="58603" n="Iron Mountain" a="48.72" o="-121.79" c="1" r="246"/>'
        + '<t i="-114297" n="Peak 5000 (Prov)" a="48.74" o="-121.82" c="2" r="10"/>'
        + '</ts>';
    (win as unknown as { fetch: (url: string) => Promise<FetchStubResponse> }).fetch = async url => {
        if (String(url).includes('/Async/PLLBB.aspx')) {
            peakFeedRequests.push(String(url));
            return { ok: true, text: async () => peakFeedXml };
        }
        return { ok: true, text: async () => gpx };
    };
    win.Chart = class ChartStub implements ChartStubInstance {
        data: ChartConfig['data'];
        options: ChartConfig['options'];
        constructor(_context: unknown, config: ChartConfig) {
            chartConfig = config;
            this.data = config.data;
            this.options = config.options;
        }
        destroy() {}
        update() {}
        setDatasetVisibility() {}
        isDatasetVisible(index: number) { return this.data.datasets[index]?.hidden !== true; }
    };

    const sendSettings = (settings: BridgeSettings) => win.queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: bridgeSnapshot(win, settings),
    })));
    const confirmSetting = (message: BridgeMessage, settings: BridgeSettings) => win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: bridgeSnapshot(win, settings, {
            kind: 'setResult',
            requestId: message.requestId,
            ok: true,
        }),
    }));
    (win as unknown as { postMessage: (message: BridgeMessage) => void }).postMessage = message => {
        if (message && message.__bpbTerrain === true) {
            terrainMessages.push(message);
            return;
        }
        if (!message || message.dir !== 'toCS') return;
        if (message.kind === 'set') {
            sentPatches.push(message.patch!);
            sentSettingMessages.push(message);
            return;
        }
        if (message.kind !== 'get') return;
        sendSettings({ units: 'imperial', theme: 'light', chartDefaultSeries: 'time', enable3dMap: true });
    };

    Object.defineProperty(win.document, 'readyState', { configurable: true, value: 'complete' });
    win.eval(analyzerBundle);
    await reparentLoaded;
    await waitFor(dom, () => polylineCalls.length === 2);

    const analysis = win.document.getElementById('bpb-gpx-analysis');
    const fullScreenMapLink = win.document.querySelector('a[href*="BigMap.aspx"]');
    const routeExplorer = win.document.getElementById('bpb-route-explorer');
    const mapColumn = win.document.querySelector('.bpb-route-explorer__map-column');
    const mapDetails = win.document.querySelector('.bpb-route-explorer__map-details');
    assert.ok(analysis, 'the analysis panel should be added');
    assert.ok(iframe.compareDocumentPosition(analysis) & win.Node.DOCUMENT_POSITION_FOLLOWING,
        'the analysis should render below the map');
    assert.equal(routeExplorer.getAttribute('role'), 'region');
    assert.equal(routeExplorer.getAttribute('aria-label'), 'Route explorer');
    assert.deepEqual(Array.from(routeExplorer.children, child => child.id || child.className), [
        'bpb-route-explorer__map-column', 'bpb-gpx-analysis',
    ]);
    assert.deepEqual(Array.from(mapColumn.children, child => child.id || child.className), [
        'bpb-map-viewport', 'bpb-route-explorer__map-details',
    ]);
    assert.equal(fullScreenMapLink.parentElement, mapDetails,
        'the native map details and Full Screen link stay associated with the map');
    assert.match(mapDetails.textContent, /GPS Waypoints.*Full Screen Map/s);
    assert.notEqual(mapDetails.firstChild?.nodeName, 'BR',
        'legacy iframe spacer breaks do not become blank lines inside the block details wrapper');
    assert.match(mapDetails.firstChild?.textContent || '', /^\s*GPS Waypoints/,
        'the first visible details line follows the compact resize rail directly');
    assert.equal(win.document.querySelector('a[href$="demo.gpx"]').closest('#bpb-route-explorer'), null,
        'the GPX download stays in the page flow rather than being mistaken for map metadata');

    const unitSelect = win.document.getElementById('bpb-gpx-units') as unknown as HTMLSelectElement;
    assert.equal(unitSelect.getAttribute('aria-label'), 'Distance and elevation');
    assert.deepEqual(Array.from(unitSelect.options, option => [option.value, option.textContent]), [
        ['default', 'Default units'],
        ['imperial', 'mi / ft'],
        ['metric', 'km / m'],
        ['custom', 'Custom'],
    ]);
    assert.equal(unitSelect.value, 'default', 'legacy users inherit their explicit global default');
    const compactControls = analysis.querySelector('.bpb-gpx-controls') as HTMLElement;
    const routeStyleControls = analysis.querySelector('.bpb-gpx-route-style-controls') as HTMLElement;
    assert.equal(compactControls.style.flexWrap, 'wrap');
    assert.equal(compactControls.style.flexDirection, '');
    assert.equal(routeStyleControls.style.marginTop, '',
        'units and route colors share a row when their combined width fits');
    assert.match(analysis.textContent, /miles\b/);

    sendSettings({ units: 'auto', theme: 'light', chartDefaultSeries: 'time', enable3dMap: true });
    await waitFor(dom, () => unitSelect.value === 'default' && /\bkm\b/.test(analysis.textContent));
    assert.equal(chartConfig!.options.scales.x.title.text, 'Distance (km)',
        'Auto remains selected while calculations resolve against the metric page');

    unitSelect.value = 'imperial';
    unitSelect.dispatchEvent(new win.Event('change'));
    assert.deepEqual(JSON.parse(JSON.stringify(sentPatches.at(-1))), { units: 'imperial' });
    assert.match(analysis.textContent, /miles\b/);
    confirmSetting(sentSettingMessages.at(-1)!, {
        units: 'auto', distanceUnits: 'imperial', elevationUnits: 'imperial', theme: 'light', chartDefaultSeries: 'time', enable3dMap: true,
    });

    unitSelect.value = 'metric';
    unitSelect.dispatchEvent(new win.Event('change'));
    assert.deepEqual(JSON.parse(JSON.stringify(sentPatches.at(-1))), { units: 'metric' });
    assert.match(analysis.textContent, /\bkm\b/);
    confirmSetting(sentSettingMessages.at(-1)!, {
        units: 'auto', distanceUnits: 'metric', elevationUnits: 'metric', theme: 'light', chartDefaultSeries: 'time', enable3dMap: true,
    });

    unitSelect.value = 'default';
    unitSelect.dispatchEvent(new win.Event('change'));
    assert.deepEqual(JSON.parse(JSON.stringify(sentPatches.at(-1))), { units: 'default' },
        'returning to the default removes only the track overrides');
    assert.equal(unitSelect.value, 'default');
    assert.match(analysis.textContent, /\bkm\b/);
    confirmSetting(sentSettingMessages.at(-1)!, {
        units: 'auto', theme: 'light', chartDefaultSeries: 'time', enable3dMap: true,
    });
    sendSettings({ units: 'imperial', distanceUnits: 'metric', elevationUnits: 'imperial', temperatureUnits: 'metric', precipitationUnits: 'metric', theme: 'light', chartDefaultSeries: 'time', enable3dMap: true });
    await waitFor(dom, () => unitSelect.value === 'custom');
    assert.equal(chartConfig!.options.scales.x.title.text, 'Distance (km)');
    assert.equal(chartConfig!.options.scales.y.title.text, 'Elevation (ft)');
    assert.equal((unitSelect.querySelector('[value="custom"]') as HTMLOptionElement).disabled, true);
    sendSettings({ units: 'auto', theme: 'light', chartDefaultSeries: 'time', enable3dMap: true });

    const mapViewport = win.document.getElementById('bpb-map-viewport');
    const mapResizeHandle = win.document.getElementById('bpb-map-resize-handle');
    // The synthetic pointers below have no browser pointer to capture; the
    // real setPointerCapture rejects their ids (Firefox throws NotFoundError).
    mapResizeHandle.setPointerCapture = () => {};
    assert.equal(mapViewport.style.width, '450px');
    assert.equal(mapViewport.style.maxWidth, '100%');
    assert.equal(mapViewport.style.height, '466px');
    assert.equal(iframe.style.width, '100%');
    assert.equal(iframe.style.maxWidth, '100%');
    await waitFor(dom, () => map.invalidateCalls > 0);

    layerSelect.value = 'L_MT';
    layerSelect.dispatchEvent(new win.Event('change'));
    await new Promise(resolve => win.setTimeout(resolve, 0));
    assert.equal(sentPatches.some(patch => Boolean(patch.mapLastLayer)), false,
        'the native layer control should remain unpersisted while the setting is off');

    const calls = polylineCalls.map(call => ({
        latLngs: JSON.parse(JSON.stringify(call.latLngs)),
        options: call.options,
        broughtToBack: call.layer.broughtToBack,
    }));

    const expectedSegments = [
        [[48.7, -121.8], [48.71, -121.81]],
        [[48.75, -121.82], [48.76, -121.815]],
    ];
    assert.deepEqual(calls.map(call => call.latLngs), [expectedSegments, expectedSegments],
        'the outline and route should receive the original segments without bridging the gap');
    assert.deepEqual(calls.map(call => [call.options.color, call.options.weight]), [
        ['#ffffff', 9],
        ['#d9483b', 5],
    ]);
    assert.ok(calls.every(call => call.options.interactive === false));
    assert.ok(calls.every(call => call.broughtToBack));

    const terrainToggle = win.document.getElementById('bpb-terrain-toggle');
    const terrainCompass = win.document.getElementById('bpb-terrain-compass');
    const terrainCompassDisc = terrainCompass.querySelector('.bpb-map-compass-disc') as HTMLElement;
    assert.equal(terrainToggle.disabled, false);
    assert.equal(terrainCompass.hidden, true, 'the analyzer compass stays hidden in 2D and while loading');
    assert.equal(win.document.getElementById('bpb-terrain-disclosure'), null);
    terrainToggle.click();
    await waitFor(dom, () => terrainMessages.some(message => message.type === 'init'));
    assert.equal(win.document.getElementById('bpb-terrain-message').textContent, '',
        'the toggle button is the only loading cue; no separate loading banner');
    assert.equal(win.document.getElementById('bpb-terrain-message').style.display, 'none');
    assert.equal(terrainToggle.disabled, false, 'the loading state remains cancelable');
    assert.equal(terrainToggle.getAttribute('aria-label'), 'Cancel loading 3D terrain');
    const terrainInit = terrainMessages.find(message => message.type === 'init')!;
    assert.deepEqual(JSON.parse(JSON.stringify(terrainInit.routeSegments)), expectedSegments);
    assert.deepEqual(Object.keys(terrainInit).sort(), ['__bpbTerrain', 'basemap', 'basemaps', 'cacheLimitMb', 'camera', 'dir', 'pickerWidth', 'routeSegments', 'routeStyle', 'theme', 'type']);
    assert.deepEqual(JSON.parse(JSON.stringify(terrainInit.camera)), { center: [48.72, -121.79], zoom: 14 });
    assert.equal(terrainInit.cacheLimitMb, 512);
    // The active layer (the test selects L_MT above) drapes from its shared
    // spec so it dedupes cleanly against the picker list.
    assert.deepEqual(JSON.parse(JSON.stringify(terrainInit.basemap)), {
        name: 'MyTopo USA/Canada',
        tiles: ['https://tileserver.trimbleoutdoors.com/SecureTile/TileHandler.ashx?mapType=Topo&partnerID=12153&hash=b19f07d8-6f01-4981-9146-40875a18d2fa&x={x}&y={y}&z={z}'],
        tileSize: 256,
        minzoom: 9,
        maxzoom: 16,
        scheme: 'xyz',
        thriftyLod: false,
        attribution: '&copy; <a href="https://mytopo.com" target="_blank" rel="noopener noreferrer">MyTopo</a>',
    });
    // The picker mirrors the full native #selmap menu of drape-able layers,
    // not just the one active layer — the core of the multi-layer picker fix.
    assert.deepEqual(JSON.parse(JSON.stringify(terrainInit.basemaps!.map(basemap => basemap.name))),
        ['CalTopo', 'MyTopo USA/Canada', 'Open Topo Map', 'Open Street Map']);
    assert.deepEqual(JSON.parse(JSON.stringify(terrainInit.basemaps![3])), {
        name: 'Open Street Map',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        minzoom: 0,
        maxzoom: 18,
        scheme: 'xyz',
        thriftyLod: false,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    });
    assert.equal(JSON.stringify(terrainInit).includes('<gpx'), false);
    assert.equal(JSON.stringify(terrainInit).includes('2026-07-10'), false);

    terrainToggle.click();
    assert.equal(terrainMessages.at(-1)!.type, 'destroy', 'clicking the loading toggle cancels the frame boot');
    assert.equal(terrainToggle.textContent, '3D');
    terrainToggle.click();
    await waitFor(dom, () => terrainMessages.filter(message => message.type === 'init').length === 2);

    win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: { __bpbTerrain: true, dir: 'toPage', type: 'loaded' },
    }));
    assert.equal(iframe.style.visibility, 'hidden');
    assert.equal(iframe.getAttribute('aria-hidden'), 'true');
    assert.equal(terrainToggle.textContent, '2D');
    assert.equal(terrainToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(terrainCompass.hidden, false, 'the analyzer exposes the same north-reset affordance once 3D is active');
    assert.equal(terrainCompass.dataset.theme, 'light');
    win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: { __bpbTerrain: true, dir: 'toPage', type: 'view', bearing: 30, pitch: 55 },
    }));
    assert.equal(terrainCompassDisc.style.transform, 'rotateX(55deg) rotateZ(-30deg)');
    const solarNorth = win.document.querySelector('.bpb-sun-calculator [data-azimuth="0"]');
    await waitFor(dom, () => /rotate\(-30deg\)/.test(solarNorth.style.transform));
    terrainCompass.click();
    assert.equal(terrainMessages.at(-1)!.type, 'resetNorth');
    // The floating toggle overlays the map, not the panel below it.
    assert.equal(terrainToggle.parentElement!.id, 'bpb-map-viewport');

    assert.equal(chartConfig!.data.datasets[0]!.hidden, true);
    assert.equal(chartConfig!.data.datasets[1]!.hidden, false);
    chartConfig!.options.onHover(null, [{ datasetIndex: 1, index: 0 }]);
    assert.deepEqual(JSON.parse(JSON.stringify(terrainMessages.at(-1))), {
        __bpbTerrain: true,
        dir: 'toCS',
        type: 'highlight',
        coordinates: [-121.8, 48.7],
        series: 'time',
    }, 'hovering the blue time series identifies it to the 3D chaser');

    // The frame asks for peak dots; the analyzer serves them from the same
    // PLLBB feed the native map uses, parameterized from the iframe URL.
    win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: {
            __bpbTerrain: true, dir: 'toPage', type: 'peaksRequest',
            requestId: 1, bounds: { miny: 48.65, maxy: 48.8, minx: -121.9, maxx: -121.7 },
        },
    }));
    await waitFor(dom, () => terrainMessages.some(message => message.type === 'peaks'));
    assert.deepEqual(peakFeedRequests, [
        'https://www.peakbagger.com/Async/PLLBB.aspx?miny=48.65&maxy=48.8&minx=-121.9&maxx=-121.7&t=A&cid=900001',
    ], 'the feed request mirrors the native query: type and climber id, no pid on ascent maps');
    const peaksReply = terrainMessages.find(message => message.type === 'peaks')!;
    assert.equal(peaksReply.requestId, 1);
    assert.notEqual(peaksReply.unavailable, true);
    assert.deepEqual(JSON.parse(JSON.stringify(peaksReply.peaks)), [
        { id: 58603, name: 'Iron Mountain', lat: 48.72, lon: -121.79, state: 'climbed' },
        { id: -114297, name: 'Peak 5000 (Prov)', lat: 48.74, lon: -121.82, state: 'unknown' },
    ]);

    win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: {
            __bpbTerrain: true,
            dir: 'toPage',
            type: 'camera',
            camera: { center: [48.8, -121.7], zoom: 13.75 },
        },
    }));
    sendSettings({ units: 'imperial', theme: 'light', chartDefaultSeries: 'both', enable3dMap: false });
    await waitFor(dom, () => terrainMessages.at(-1)!.type === 'cameraRequest');
    const cameraRequestId = terrainMessages.at(-1)!.requestId;
    win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: {
            __bpbTerrain: true,
            dir: 'toPage',
            type: 'camera',
            requestId: cameraRequestId,
            camera: { center: [48.8, -121.7], zoom: 13.75 },
        },
    }));
    await waitFor(dom, () => terrainMessages.at(-1)!.type === 'destroy');
    assert.deepEqual(JSON.parse(JSON.stringify(map.setViewCalls)), [{
        center: [48.8, -121.7],
        zoom: 14.75,
        options: { animate: false },
    }], 'the current terrain camera is applied before the native ascent map returns');
    assert.equal(terrainToggle.hidden, false, 'the 3D entry point stays visible while the feature is off');
    assert.equal(terrainToggle.disabled, false);
    assert.equal(iframe.style.visibility, 'visible');
    assert.equal(iframe.hasAttribute('aria-hidden'), false);
    assert.equal(terrainMessages.at(-1)!.type, 'destroy');
    assert.equal(terrainToggle.textContent, '3D');
    assert.equal(terrainCompass.hidden, true, 'the compass hides as soon as the analyzer returns to 2D');
    await waitFor(dom, () => /rotate\(0deg\)/.test(solarNorth.style.transform));

    const initCountBeforeConsent = terrainMessages.filter(message => message.type === 'init').length;
    terrainToggle.click();
    assert.equal(terrainMessages.at(-1)!.type, 'requestConsent');
    assert.equal(terrainMessages.filter(message => message.type === 'init').length, initCountBeforeConsent,
        'clicking while disabled must request confirmation, not start external tile requests');
    win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: { __bpbTerrain: true, dir: 'toPage', type: 'consentResult', enabled: false },
    }));

    sendSettings({ units: 'imperial', theme: 'light', chartDefaultSeries: 'both', enable3dMap: true });
    terrainToggle.click();
    await waitFor(dom, () => terrainMessages.filter(message => message.type === 'init').length === initCountBeforeConsent + 1);
    win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: { __bpbTerrain: true, dir: 'toPage', type: 'loaded' },
    }));
    assert.equal(iframe.style.visibility, 'hidden');
    win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: { __bpbTerrain: true, dir: 'toPage', type: 'error', reason: 'maplibre' },
    }));
    assert.equal(iframe.style.visibility, 'visible');
    assert.equal(terrainToggle.textContent, '3D');
    assert.match(win.document.getElementById('bpb-terrain-message').textContent, /could not render 3D terrain/);

    sendSettings({
        units: 'imperial', theme: 'light', chartDefaultSeries: 'both',
        mapRouteColor: '#2457a7', mapRouteWidth: 7,
        mapRouteCasingColor: '#f1eadc', mapRouteCasingWidth: 13,
        mapViewportWidth: 700, mapViewportHeight: 600,
        rememberMapLayer: true, mapLastLayer: 'L_OT', enable3dMap: true,
    });
    await waitFor(dom, () => polylineCalls.length === 4);
    assert.equal(layerSelect.value, 'L_MT', 'a settings push cannot switch the map being viewed');
    assert.deepEqual(polylineCalls.slice(-2).map(call => [call.options.color, call.options.weight]), [
        ['#f1eadc', 13],
        ['#2457a7', 7],
    ]);
    assert.equal(mapViewport.style.width, '700px');
    assert.equal(mapViewport.style.height, '616px');
    assert.equal(nativeLayerChanges, 1, 'the analyzer leaves picker events to the isolated map bridge');

    layerSelect.value = 'L_OS';
    layerSelect.dispatchEvent(new win.Event('change'));
    assert.equal(sentPatches.some(patch => 'mapLastLayer' in patch), false, 'the page cannot save synthetic choices');
    assert.equal(polylineCalls.length, 4, 'changing the native basemap should not rebuild the route overlay');

    mapResizeHandle.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown' }));
    assert.equal(mapViewport.style.height, '626px');
    mapResizeHandle.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown' }));
    assert.equal(mapViewport.style.height, '636px');
    assert.equal(sentPatches.some(patch => 'mapViewportHeight' in patch), false,
        'keyboard resize must not persist on every keystroke');
    await waitFor(dom, () => sentPatches.some(patch => 'mapViewportHeight' in patch));
    assert.equal(sentPatches.filter(patch => 'mapViewportHeight' in patch).length, 1,
        'repeated keystrokes should persist once, after the last step');
    assert.equal(sentPatches.at(-1)!.mapViewportHeight, 620);

    routeExplorer.getBoundingClientRect = () => rect({ left: 0, right: 800, width: 800 });
    mapViewport.getBoundingClientRect = () => rect({ left: 80, right: 720, width: 640 });
    const dispatchPointer = (type: string, values: Record<string, unknown>) => {
        const event = new win.Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }])));
        mapResizeHandle.dispatchEvent(event);
    };
    dispatchPointer('pointerdown', { button: 0, pointerId: 1, clientX: 720, clientY: 0 });
    dispatchPointer('pointermove', { pointerId: 1, clientX: 800, clientY: 50 });
    dispatchPointer('pointerup', { pointerId: 1 });
    assert.equal(mapViewport.style.width, '800px');
    assert.equal(mapViewport.style.height, '686px');
    assert.equal(sentPatches.at(-1)!.mapViewportWidth, 800);
    assert.equal(sentPatches.at(-1)!.mapViewportHeight, 670);

    const routeColor = win.document.getElementById('bpb-map-route-color');
    const casingColor = win.document.getElementById('bpb-map-route-casing-color');
    assert.equal(routeColor.value, '#2457a7');
    assert.equal(casingColor.value, '#f1eadc');
    assert.equal(casingColor.previousElementSibling!.textContent, 'Outline');
    assert.equal(casingColor.getAttribute('aria-label'), 'Outline color');

    routeColor.value = '#347a3f';
    routeColor.dispatchEvent(new win.Event('change'));
    await waitFor(dom, () => polylineCalls.length === 6);
    assert.equal(sentPatches.at(-1)!.mapRouteColor, '#347a3f');
    assert.deepEqual(polylineCalls.slice(-2).map(call => [call.options.color, call.options.weight]), [
        ['#f1eadc', 13],
        ['#347a3f', 7],
    ]);

    const failedColorWrite = sentSettingMessages.at(-1)!;
    win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: {
            __bpb: true,
            dir: 'toPage',
            kind: 'setResult',
            requestId: failedColorWrite.requestId,
            ok: false,
            message: 'Settings couldn’t be saved. Try again.',
        },
    }));
    await waitFor(dom, () => routeColor.value === '#2457a7');
    assert.deepEqual(polylineCalls.slice(-2).map(call => [call.options.color, call.options.weight]), [
        ['#f1eadc', 13],
        ['#2457a7', 7],
    ], 'a failed bridge write must roll the optimistic route color back');

    // ...and it says so, rather than rolling back in silence.
    const panelMessage = win.document.getElementById('bpb-terrain-message');
    assert.equal(panelMessage.textContent, 'Settings couldn’t be saved. Try again.');
    assert.equal(panelMessage.style.display, 'block');
    assert.equal(panelMessage.getAttribute('role'), 'status');

    // A malformed message from the bridge never reaches the DOM verbatim. Uses
    // the units dropdown, which does not rebuild the route overlay.
    const unitsForFailure = win.document.getElementById('bpb-gpx-units');
    unitsForFailure.value = unitsForFailure.value === 'metric' ? 'imperial' : 'metric';
    unitsForFailure.dispatchEvent(new win.Event('change'));
    win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: {
            __bpb: true,
            dir: 'toPage',
            kind: 'setResult',
            requestId: sentSettingMessages.at(-1)!.requestId,
            ok: false,
            message: { toString: () => 'not a string' },
        },
    }));
    await waitFor(dom, () => panelMessage.textContent === 'That setting couldn’t be saved.');
    assert.equal(panelMessage.textContent, 'That setting couldn’t be saved.');

    const reloadedMap = makeMap();
    Object.defineProperty(iframe, 'contentWindow', {
        configurable: true,
        value: { mapsPlaceholder: reloadedMap, L, L_MT: baseTileLayer, document: iframeDocument, location: { href: 'https://www.peakbagger.com/map/MasterMap.aspx' } },
    });
    iframe.dispatchEvent(new win.Event('load'));
    await waitFor(dom, () => polylineCalls.length === 10);

    assert.equal(map.layers.length, 0, 'layers from the discarded map should be removed');
    assert.equal(reloadedMap.layers.length, 2, 'route casing should be recreated on the new map');

    dom.window.close();
});

// Hourly track at lat 48.7 / lon −121.8 (America/Los_Angeles, PDT in July;
// solar-estimate fallback UTC−8) climbing 05:00Z–11:00Z: mountain-local
// evening through the small hours of the next day. The route crosses the
// mountain's local midnight but not UTC midnight, so the Day 2 labels and
// the camping spot below only appear when day boundaries are computed in
// the mountain's timezone — regardless of the machine running this test.
const loadOvernightAnalyzer = async ({ forceTimeZoneFailure = false, elevations = [1000, 1200, 1400, 1600, 2000, 1600, 1200] } = {}) => {
    const points = elevations.map((ele, index) =>
        `<trkpt lat="${(48.7 + index * 0.01).toFixed(2)}" lon="-121.8000"><ele>${ele}</ele>`
        + `<time>2026-07-10T${String(5 + index).padStart(2, '0')}:00:00Z</time></trkpt>`).join('\n');
    const overnightGpx = `<?xml version="1.0"?><gpx version="1.1"><trk><trkseg>${points}</trkseg></trk></gpx>`;

    const dom = new FixtureDom(`<!doctype html><body>
      <p><a href="https://www.peakbagger.com/demo.gpx">Download this GPS track</a></p>
    </body>`, {
        url: 'https://www.peakbagger.com/climber/ascent.aspx?aid=1',
        runScripts: 'outside-only',
    });
    const win = dom.window as unknown as AnalyzerWindow;
    (win as unknown as { matchMedia: () => { matches: boolean } }).matchMedia = () => ({ matches: false });
    if (forceTimeZoneFailure) {
        const NativeDateTimeFormat = win.Intl.DateTimeFormat;
        const WrappedDateTimeFormat = function DateTimeFormat(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
            if (options?.timeZone) throw new RangeError('unsupported test timezone');
            return new NativeDateTimeFormat(locales, options);
        };
        WrappedDateTimeFormat.prototype = NativeDateTimeFormat.prototype;
        (win.Intl as unknown as { DateTimeFormat: typeof Intl.DateTimeFormat }).DateTimeFormat =
            WrappedDateTimeFormat as unknown as typeof Intl.DateTimeFormat;
    }
    (win.HTMLCanvasElement.prototype as unknown as { getContext: () => Record<string, unknown> }).getContext = () => ({});
    (win as unknown as { fetch: () => Promise<FetchStubResponse> }).fetch = async () => ({ ok: true, text: async () => overnightGpx });
    win.Chart = class ChartStub implements ChartStubInstance {
        data: ChartConfig['data'];
        options: ChartConfig['options'];
        constructor(_context: unknown, config: ChartConfig) {
            this.data = config.data;
            this.options = config.options;
        }
        destroy() {}
    };
    (win as unknown as { postMessage: (message: BridgeMessage) => void }).postMessage = message => {
        if (!message || message.dir !== 'toCS' || message.kind !== 'get') return;
        win.queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', {
            source: win as unknown as Window,
            origin: win.location.origin,
            data: bridgeSnapshot(win, { units: 'imperial', theme: 'light' }),
        })));
    };

    Object.defineProperty(win.document, 'readyState', { configurable: true, value: 'complete' });
    win.eval(analyzerBundle);
    const analysisText = () => win.document.getElementById('bpb-gpx-analysis')?.textContent || '';
    await waitFor(dom, () => analysisText().includes('Possible Camping'));
    return { dom, analysisText };
};

test('a local write is not handed back to the subscriber as an external change', async () => {
    // Change detection used to depend on six hand-written
    // `appliedSettings = { ...BPB.get() }` lines after six BPB.set() calls.
    // The client owns that snapshot now; this pins the behaviour it protects —
    // writing the unit preference must not make an unrelated later change look
    // like it also touched units and rebuild the route overlay for nothing.
    const dom = new FixtureDom(`<!doctype html><body>
      <p>
        <iframe src="https://www.peakbagger.com/map/MasterMap.aspx?cy=48.7&cx=-121.8&z=14"></iframe><br>
        GPS Waypoints - Hover or click to see name and lat/long<br>
        <a href="https://www.peakbagger.com/map/BigMap.aspx">Click Here for a Full Screen Map</a><br>
      </p>
      <table><tr><td>Elevation:</td><td>2,000 m</td></tr></table>
      <p><a href="https://www.peakbagger.com/demo.gpx">Download this GPS track</a></p>
    </body>`, {
        url: 'https://www.peakbagger.com/climber/ascent.aspx?aid=1',
        runScripts: 'outside-only',
    });
    const win = dom.window as unknown as AnalyzerWindow;
    const iframe = win.document.querySelector('iframe') as unknown as HTMLIFrameElement;
    await waitForIframe(iframe);

    interface SimpleLayer { _map: SimpleMap | null; addTo(target: SimpleMap): this; bringToBack(): this; }
    interface SimpleMap {
        layers: SimpleLayer[];
        _layers: Record<string, unknown>;
        hasLayer(): boolean;
        getCenter(): { lat: number; lng: number };
        getZoom(): number;
        setView(): void;
        invalidateSize(): void;
        removeLayer(layer: SimpleLayer): void;
    }

    const polylineCalls: { latLngs: unknown; options: Record<string, unknown>; layer: SimpleLayer }[] = [];
    const sentMessages: BridgeMessage[] = [];
    const map: SimpleMap = {
        layers: [], _layers: {}, hasLayer: () => false,
        getCenter: () => ({ lat: 48.72, lng: -121.79 }), getZoom: () => 15,
        setView() {}, invalidateSize() {},
        removeLayer(layer) { this.layers = this.layers.filter(l => l !== layer); },
    };
    const L = {
        Browser: { retina: false },
        polyline(latLngs: unknown, options: Record<string, unknown>) {
            const layer: SimpleLayer = {
                _map: null,
                addTo(target) { this._map = target; target.layers.push(this); return this; },
                bringToBack() { return this; },
            };
            polylineCalls.push({ latLngs, options, layer });
            return layer;
        },
        circleMarker() { throw new Error('not needed'); },
    };
    const reparentLoaded = onReparentedIframeLoad(iframe, () => {
        Object.defineProperty(iframe, 'contentWindow', {
            configurable: true,
            value: {
                mapsPlaceholder: map, L,
                document: { getElementById: () => null },
                location: { href: 'https://www.peakbagger.com/map/MasterMap.aspx' },
            },
        });
    });
    (win as unknown as { matchMedia: () => { matches: boolean } }).matchMedia = () => ({ matches: false });
    (win.HTMLCanvasElement.prototype as unknown as { getContext: () => Record<string, unknown> }).getContext = () => ({});
    (win as unknown as { fetch: (url: string) => Promise<FetchStubResponse> }).fetch = async url => ({
        ok: true,
        text: async () => (String(url).includes('/Async/PLLBB.aspx') ? '<ts></ts>' : gpx),
    });
    win.Chart = class ChartStub implements ChartStubInstance {
        data: ChartConfig['data'];
        options: ChartConfig['options'];
        constructor(_context: unknown, config: ChartConfig) {
            this.data = config.data;
            this.options = config.options;
        }
        destroy() {}
        update() {}
        setDatasetVisibility() {}
        isDatasetVisible() { return true; }
    };

    let current: BridgeSettings = { units: 'metric', theme: 'light', mapRouteColor: '#2457a7', enable3dMap: false };
    const push = (settings: BridgeSettings) => win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window, origin: win.location.origin,
        data: bridgeSnapshot(win, settings),
    }));
    (win as unknown as { postMessage: (message: BridgeMessage) => void }).postMessage = message => {
        if (!message || message.dir !== 'toCS') return;
        if (message.kind === 'get') { win.queueMicrotask(() => push(current)); return; }
        if (message.kind !== 'set') return;
        sentMessages.push(message);
        current = { ...current, ...(message.patch as BridgeSettings) };
        // Confirm the write the way the bridge does.
        win.queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', {
            source: win as unknown as Window, origin: win.location.origin,
            data: bridgeSnapshot(win, current, {
                kind: 'setResult', requestId: message.requestId, ok: true,
            }),
        })));
    };

    Object.defineProperty(win.document, 'readyState', { configurable: true, value: 'complete' });
    win.eval(analyzerBundle);
    await reparentLoaded;
    await waitFor(dom, () => polylineCalls.length >= 2);

    // A local write of an analyzer-owned setting.
    const unitSelect = win.document.getElementById('bpb-gpx-units');
    unitSelect.value = 'imperial';
    unitSelect.dispatchEvent(new win.Event('change'));
    await new Promise(resolve => setTimeout(resolve, 40));
    const afterLocalWrite = polylineCalls.length;

    // Now an unrelated change arrives from another surface. Only the theme
    // moved, so the route overlay must not be rebuilt.
    push({ ...current, theme: 'dark' });
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(polylineCalls.length, afterLocalWrite,
        'a theme-only change must not rebuild the route overlay');

    // ...and a genuine route-colour change still does.
    push({ ...current, theme: 'dark', mapRouteColor: '#347a3f' });
    await waitFor(dom, () => polylineCalls.length > afterLocalWrite);
    assert.ok(polylineCalls.length > afterLocalWrite,
        'a real route-style change must still rebuild the overlay');
    dom.window.close();
});

test('a late or replaced map frame atomically receives every analyzer map feature', async () => {
    const dom = new FixtureDom(`<!doctype html><body>
      <p>
        GPS Waypoints - Hover or click to see name and lat/long<br>
        <a href="https://www.peakbagger.com/map/BigMap.aspx">Click Here for a Full Screen Map</a><br>
      </p>
      <table><tr><td>Elevation:</td><td>2,000 m</td></tr></table>
      <p><a href="https://www.peakbagger.com/demo.gpx">Download this GPS track</a></p>
    </body>`, {
        url: 'https://www.peakbagger.com/climber/ascent.aspx?aid=1',
        runScripts: 'outside-only',
    });
    const win = dom.window as unknown as AnalyzerWindow;

    interface FrameLayer { _map: FrameMap | null; addTo(target: FrameMap): this; bringToBack?(): this; }
    interface HoverMarker extends FrameLayer {
        latLng?: unknown;
        style?: Record<string, unknown>;
        setLatLng(next: unknown): void;
        setStyle(style: Record<string, unknown>): void;
        remove(): void;
    }
    interface FrameMap {
        layers: FrameLayer[];
        _layers: Record<string, unknown>;
        invalidateCalls: number;
        hasLayer(): boolean;
        getCenter(): { lat: number; lng: number };
        getZoom(): number;
        setView(): void;
        invalidateSize(): void;
        removeLayer(layer: FrameLayer): void;
    }

    const polylineCalls: { latLngs: unknown; options: Record<string, unknown>; layer: FrameLayer; map: FrameMap }[] = [];
    const markerCalls: { marker: HoverMarker; map: FrameMap; latLng: unknown }[] = [];
    const terrainMessages: BridgeMessage[] = [];
    const peakFeedRequests: string[] = [];
    let chartConfig: ChartConfig | null = null;
    (win as unknown as { matchMedia: () => { matches: boolean } }).matchMedia = () => ({ matches: false });
    (win.HTMLCanvasElement.prototype as unknown as { getContext: () => Record<string, unknown> }).getContext = () => ({});
    (win as unknown as { fetch: (url: string) => Promise<FetchStubResponse> }).fetch = async url => {
        if (String(url).includes('/Async/PLLBB.aspx')) {
            peakFeedRequests.push(String(url));
            return {
                ok: true,
                text: async () => '<ts><t i="7" n="Late Peak" a="48.72" o="-121.79" c="1" r="100"/></ts>',
            };
        }
        return { ok: true, text: async () => gpx };
    };
    win.Chart = class ChartStub implements ChartStubInstance {
        data: ChartConfig['data'];
        options: ChartConfig['options'];
        constructor(_context: unknown, config: ChartConfig) {
            chartConfig = config;
            this.data = config.data;
            this.options = config.options;
        }
        destroy() {}
        update() {}
        setDatasetVisibility() {}
        isDatasetVisible() { return true; }
    };
    (win as unknown as { postMessage: (message: BridgeMessage) => void }).postMessage = message => {
        if (message?.__bpbTerrain === true) {
            terrainMessages.push(message);
            return;
        }
        if (message?.dir === 'toCS' && message.kind === 'get') {
            win.queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', {
                source: win as unknown as Window,
                origin: win.location.origin,
                data: bridgeSnapshot(win, {
                    units: 'metric', theme: 'light', enable3dMap: true,
                }),
            })));
        }
    };

    Object.defineProperty(win.document, 'readyState', { configurable: true, value: 'complete' });
    win.eval(analyzerBundle);
    await waitFor(dom, () => chartConfig !== null);
    assert.equal(polylineCalls.length, 0, 'there is no map frame to draw into yet');
    assert.equal(win.document.getElementById('bpb-map-viewport'), null);

    const createFrame = (climberId: number) => {
        const map: FrameMap = {
            layers: [],
            _layers: {},
            invalidateCalls: 0,
            hasLayer: () => false,
            getCenter: () => ({ lat: 48.72, lng: -121.79 }),
            getZoom: () => 15,
            setView() {},
            invalidateSize() { this.invalidateCalls++; },
            removeLayer(layer) {
                this.layers = this.layers.filter(candidate => candidate !== layer);
                layer._map = null;
            },
        };
        const L = {
            Browser: { retina: false },
            polyline(latLngs: unknown, options: Record<string, unknown>) {
                const layer: FrameLayer = {
                    _map: null,
                    addTo(target) { this._map = target; target.layers.push(this); return this; },
                    bringToBack() { return this; },
                };
                polylineCalls.push({ latLngs, options, layer, map });
                return layer;
            },
            circleMarker(latLng: unknown) {
                const marker: HoverMarker = {
                    _map: null,
                    addTo(target) {
                        this._map = target;
                        markerCalls.push({ marker: this, map: target, latLng });
                        return this;
                    },
                    setLatLng(next) { this.latLng = next; },
                    setStyle(style) { this.style = style; },
                    remove() { this._map?.removeLayer(this); },
                };
                return marker;
            },
        };
        const iframe = win.document.createElement('iframe');
        iframe.src = `https://www.peakbagger.com/map/MasterMap.aspx?cy=48.7&cx=-121.8&z=14&t=A&c=${climberId}`;
        const loaded = new Promise<void>(resolve => {
            const onLoad = () => {
                let ready = false;
                try {
                    const doc = iframe.contentDocument;
                    ready = Boolean(doc && doc.readyState === 'complete' && doc.location?.href === iframe.src);
                } catch {
                    ready = false;
                }
                if (!ready) return;
                iframe.removeEventListener('load', onLoad);
                setTimeout(resolve, 0);
            };
            iframe.addEventListener('load', onLoad);
        });
        Object.defineProperty(iframe, 'contentWindow', {
            configurable: true,
            value: {
                mapsPlaceholder: map,
                L,
                document: { getElementById: () => null, querySelector: () => null },
                location: { href: iframe.src },
            },
        });
        return { iframe, map, loaded };
    };

    // No wall-clock sleep represents the old five-second budget: insertion is
    // driven by the condition itself, so test speed and machine load cannot
    // define correctness.
    const first = createFrame(900001);
    win.document.body.appendChild(first.iframe);
    await first.loaded;
    await waitFor(dom, () => polylineCalls.length >= 2);
    await waitFor(dom, () => first.map.invalidateCalls > 0);
    const viewport = win.document.getElementById('bpb-map-viewport');
    assert.ok(viewport);
    assert.equal(first.iframe.parentElement, viewport);
    assert.equal(viewport.querySelectorAll('#bpb-map-resize-handle').length, 1);
    assert.equal(viewport.querySelectorAll('#bpb-terrain-toggle').length, 1);
    assert.equal(viewport.querySelectorAll('#bpb-terrain-compass').length, 1);
    assert.equal(first.map.layers.length, 2);

    const replacement = createFrame(900002);
    first.iframe.replaceWith(replacement.iframe);
    await replacement.loaded;
    await waitFor(dom, () => replacement.iframe.parentElement === viewport
        && replacement.map.layers.length === 2);
    assert.equal(first.map.layers.length, 0, 'the discarded map loses only extension-owned layers');
    assert.equal(viewport.querySelectorAll('#bpb-map-resize-handle').length, 1);
    assert.equal(viewport.querySelectorAll('#bpb-terrain-toggle').length, 1);
    assert.equal(viewport.querySelectorAll('#bpb-terrain-compass').length, 1);
    await waitFor(dom, () => replacement.map.invalidateCalls > 0);

    const callsBeforeDiscardedLoad = polylineCalls.length;
    first.iframe.dispatchEvent(new win.Event('load'));
    await new Promise(resolve => win.setTimeout(resolve, 0));
    assert.equal(polylineCalls.length, callsBeforeDiscardedLoad,
        'the old frame no longer owns a load listener');

    chartConfig!.options.onHover(null, [{ datasetIndex: 0, index: 0 }]);
    assert.equal(markerCalls.at(-1)!.map, replacement.map,
        'the hover marker follows the replacement map identity');

    // Chart.js never replays onHover once the pointer leaves the plot area, so
    // the panel has to clear the map marker itself; otherwise it stays parked
    // on the last hovered point after the cursor has left the chart.
    const chartCanvas = win.document.querySelector('#bpb-gpx-analysis canvas');
    const hoverMarker = markerCalls.at(-1)!.marker;
    assert.equal(hoverMarker.style, undefined, 'the marker is visible while the cursor is on the chart');
    chartCanvas.dispatchEvent(new win.Event('mouseleave'));
    assert.deepEqual(JSON.parse(JSON.stringify(hoverMarker.style)), { opacity: 0, fillOpacity: 0 },
        'leaving the chart hides the hover marker on the map');

    const terrainToggle = win.document.getElementById('bpb-terrain-toggle');
    await waitFor(dom, () => terrainToggle.disabled === false);
    terrainToggle.click();
    await waitFor(dom, () => terrainMessages.some(message => message.type === 'init'));
    assert.deepEqual(JSON.parse(JSON.stringify(
        terrainMessages.find(message => message.type === 'init')!.camera,
    )), { center: [48.72, -121.79], zoom: 14 });
    win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: { __bpbTerrain: true, dir: 'toPage', type: 'loaded' },
    }));
    assert.equal(replacement.iframe.style.visibility, 'hidden');

    chartConfig!.options.onHover(null, [{ datasetIndex: 0, index: 0 }]);
    assert.deepEqual(JSON.parse(JSON.stringify(terrainMessages.at(-1)!.coordinates)), [-121.8, 48.7],
        'hovering the chart highlights the point in 3D');
    chartCanvas.dispatchEvent(new win.Event('mouseleave'));
    assert.deepEqual(JSON.parse(JSON.stringify(terrainMessages.at(-1))), {
        __bpbTerrain: true, dir: 'toCS', type: 'highlight', coordinates: null, series: 'distance',
    }, 'leaving the chart clears the 3D highlight too');
    const messagesAfterClear = terrainMessages.length;
    chartCanvas.dispatchEvent(new win.Event('mouseleave'));
    assert.equal(terrainMessages.length, messagesAfterClear,
        'a second exit with nothing highlighted stays silent');

    win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: {
            __bpbTerrain: true,
            dir: 'toPage',
            type: 'peaksRequest',
            requestId: 2,
            bounds: { miny: 48.6, maxy: 48.8, minx: -121.9, maxx: -121.7 },
        },
    }));
    await waitFor(dom, () => terrainMessages.some(message => message.type === 'peaks'));
    assert.equal(peakFeedRequests.length, 1);
    assert.match(peakFeedRequests[0]!, /cid=900002/,
        'the peak client is rebuilt from the replacement frame URL');

    win.dispatchEvent(new win.PageTransitionEvent('pagehide'));
    dom.window.close();
});

test('chart times use the mountain’s IANA timezone, not the viewer’s', async () => {
    const { dom, analysisText } = await loadOvernightAnalyzer();

    assert.match(analysisText(), /Summit time: Day 2/,
        'the summit after mountain-local midnight must be labelled Day 2');
    assert.match(analysisText(), /Possible Camping: Day 1/);
    assert.ok(analysisText().includes('Mountain time (PDT)'),
        'the stats bar must name the timezone resolved from the track start');

    dom.window.close();
});

test('when the resolved timezone is unavailable, times fall back to a labelled longitude estimate', async () => {
    const { dom, analysisText } = await loadOvernightAnalyzer({ forceTimeZoneFailure: true });

    assert.match(analysisText(), /Summit time: Day 2/);
    assert.match(analysisText(), /Possible Camping: Day 1/);
    assert.ok(analysisText().includes('Mountain time (UTC−8, estimated from longitude)'),
        'the stats bar must disclose the estimated mountain timezone');

    dom.window.close();
});

test('overnight camping remains visible when the track starts at its highest point', async () => {
    const { dom, analysisText } = await loadOvernightAnalyzer({
        elevations: [2200, 2000, 1800, 1600, 1400, 1200, 1000],
    });

    assert.doesNotMatch(analysisText(), /Summit time:/,
        'a summit-time breakdown is not meaningful when the summit is the first sample');
    assert.match(analysisText(), /Possible Camping: Day 1/,
        'camping is a day-boundary result and must not depend on summit timing');

    dom.window.close();
});

test('a missing GPS track is reported as missing instead of a parse failure', async () => {
    const dom = new FixtureDom(`<!doctype html><body>
      <p><a href="https://www.peakbagger.com/demo.gpx">Download this GPS track</a></p>
    </body>`, {
        url: 'https://www.peakbagger.com/climber/ascent.aspx?aid=1',
        runScripts: 'outside-only',
    });
    const win = dom.window as unknown as AnalyzerWindow;
    (win as unknown as { matchMedia: () => { matches: boolean } }).matchMedia = () => ({ matches: false });
    (win.HTMLCanvasElement.prototype as unknown as { getContext: () => Record<string, unknown> }).getContext = () => ({});
    (win as unknown as { fetch: () => Promise<FetchStubResponse> }).fetch = async () => ({ ok: false, status: 404, text: async () => 'not found' });
    win.Chart = class ChartStub implements ChartStubInstance {
        data: ChartConfig['data'];
        options: ChartConfig['options'];
        constructor(_context: unknown, config: ChartConfig) { this.data = config.data; this.options = config.options; }
        destroy() {}
    };
    (win as unknown as { postMessage: (message: BridgeMessage) => void }).postMessage = message => {
        if (!message || message.dir !== 'toCS' || message.kind !== 'get') return;
        win.queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', {
            source: win as unknown as Window,
            origin: win.location.origin,
            data: bridgeSnapshot(win, { units: 'imperial', theme: 'light' }),
        })));
    };

    Object.defineProperty(win.document, 'readyState', { configurable: true, value: 'complete' });
    win.eval(analyzerBundle);
    const analysisText = () => win.document.getElementById('bpb-gpx-analysis')?.textContent || '';
    await waitFor(dom, () => /could not find the requested GPS track/i.test(analysisText()));
    assert.match(analysisText(), /Peakbagger could not find the requested GPS track\./);
    assert.doesNotMatch(analysisText(), /No track points found/);

    dom.window.close();
});

interface ElevationAnalyzerOptions {
    clipboard?: { writeText(text: string): Promise<void> };
    theme?: string;
    withMap?: boolean;
    settings?: BridgeSettings;
    fetchImpl?: (() => FetchStubResponse | Promise<FetchStubResponse>) | null;
    ascentDate?: string;
}

const canvasClick = (win: FixtureWindow, setActiveElements: (elements: { datasetIndex: number; index: number }[]) => void) => {
    setActiveElements([{ datasetIndex: 0, index: 0 }]);
    win.document.querySelector('#bpb-gpx-analysis canvas').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
};

const loadElevationAnalyzer = async (gpxSource: string, {
    clipboard,
    theme = 'light',
    withMap = false,
    settings = {},
    fetchImpl = null,
    ascentDate = '',
}: ElevationAnalyzerOptions = {}) => {
    const dom = new FixtureDom(`<!doctype html><body>
      ${withMap ? '<iframe src="https://www.peakbagger.com/map/MasterMap.aspx?cy=47&cx=-121&z=14"></iframe>' : ''}
      ${ascentDate ? `<table><tr><td>Date:</td><td>${ascentDate}</td></tr></table>` : ''}
      <p><a href="https://www.peakbagger.com/demo.gpx">Download this GPS track</a></p>
    </body>`, {
        url: 'https://www.peakbagger.com/climber/ascent.aspx?aid=1',
        runScripts: 'outside-only',
    });
    const win = dom.window as unknown as AnalyzerWindow;
    let chartConfig: ChartConfig | null = null;
    let chartInstance: ChartStubInstance | null = null;
    let chartConstructions = 0;
    let chartDestructions = 0;
    let activeElements: { datasetIndex: number; index: number }[] = [];
    const updateModes: (string | undefined)[] = [];
    const eventQueries: { mode: string; intersect: boolean; axis: string }[] = [];
    const polylineCalls: { latLngs: unknown[]; options: Record<string, unknown> }[] = [];
    const markerMoves: number[][] = [];
    const markerStyles: Record<string, unknown>[] = [];
    const postedMessages: BridgeMessage[] = [];
    let replaceMap: (() => unknown) | null = null;
    let reparentLoaded: Promise<void> | null = null;
    if (withMap) {
        const iframe = win.document.querySelector('iframe') as unknown as HTMLIFrameElement;
        await waitForIframe(iframe);
        interface MinimalLayer { _map: MinimalMap | null; }
        interface MinimalMap { layers: MinimalLayer[]; removeLayer(layer: MinimalLayer): void; }
        const makeMap = (): MinimalMap => ({
            layers: [],
            removeLayer(layer) {
                this.layers = this.layers.filter(candidate => candidate !== layer);
                layer._map = null;
            },
        });
        const map = makeMap();
        const L = {
            polyline(latLngs: unknown[], options: Record<string, unknown>) {
                const layer = {
                    _map: null as MinimalMap | null,
                    addTo(target: MinimalMap) { this._map = target; target.layers.push(this); return this; },
                    bringToBack() { return this; },
                };
                polylineCalls.push({ latLngs, options });
                return layer;
            },
            circleMarker(latLng: number[], options: Record<string, unknown>) {
                return {
                    _map: null as MinimalMap | null,
                    latLng,
                    style: { ...options },
                    addTo(target: MinimalMap) {
                        this._map = target;
                        target.layers.push(this);
                        markerMoves.push([...latLng]);
                        return this;
                    },
                    setLatLng(next: number[]) {
                        this.latLng = next;
                        markerMoves.push([...next]);
                    },
                    setStyle(style: Record<string, unknown>) {
                        this.style = { ...this.style, ...style };
                        markerStyles.push({ ...this.style });
                    },
                };
            },
        };
        const attachMap = (nextMap: MinimalMap) => Object.defineProperty(iframe, 'contentWindow', {
            configurable: true,
            value: {
                mapsPlaceholder: nextMap,
                L,
                document: { getElementById: () => null },
                location: { href: 'https://www.peakbagger.com/map/MasterMap.aspx' },
            },
        });
        reparentLoaded = onReparentedIframeLoad(iframe, () => attachMap(map));
        replaceMap = () => {
            const nextMap = makeMap();
            attachMap(nextMap);
            iframe.dispatchEvent(new win.Event('load'));
            return nextMap;
        };
    }
    (win as unknown as { matchMedia: () => { matches: boolean } }).matchMedia = () => ({ matches: false });
    (win.HTMLCanvasElement.prototype as unknown as { getContext: () => Record<string, unknown> }).getContext = () => ({});
    (win as unknown as { fetch: () => FetchStubResponse | Promise<FetchStubResponse> }).fetch =
        fetchImpl || (async () => ({ ok: true, text: async () => gpxSource }));
    if (clipboard) {
        Object.defineProperty(win.navigator, 'clipboard', {
            configurable: true,
            value: clipboard,
        });
    }
    const setChartInstance = (instance: ChartStubInstance) => { chartInstance = instance; };
    win.Chart = class ChartStub implements ChartStubInstance {
        data: ChartConfig['data'];
        options: ChartConfig['options'];
        visibility: boolean[];
        constructor(_context: unknown, config: ChartConfig) {
            chartConstructions++;
            chartConfig = config;
            setChartInstance(this);
            this.data = config.data;
            this.options = config.options;
            this.visibility = config.data.datasets.map(dataset => dataset.hidden !== true);
        }
        destroy() { chartDestructions++; }
        update(mode?: string) { updateModes.push(mode); }
        isDatasetVisible(index: number) { return this.visibility[index] === true; }
        setDatasetVisibility(index: number, visible: boolean) { this.visibility[index] = visible; }
        getElementsAtEventForMode(_event: unknown, mode: string, options: { intersect: boolean; axis: string }) {
            eventQueries.push({ mode, intersect: options.intersect, axis: options.axis });
            return activeElements;
        }
    };
    (win as unknown as { postMessage: (message: BridgeMessage) => void }).postMessage = message => {
        postedMessages.push(structuredClone(message));
        if (!message || message.dir !== 'toCS' || message.kind !== 'get') return;
        win.queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', {
            source: win as unknown as Window,
            origin: win.location.origin,
            data: bridgeSnapshot(win, { units: 'metric', theme, ...settings }),
        })));
    };

    Object.defineProperty(win.document, 'readyState', { configurable: true, value: 'complete' });
    win.eval(analyzerBundle);
    if (reparentLoaded) await reparentLoaded;
    const analysisText = () => win.document.getElementById('bpb-gpx-analysis')?.textContent || '';
    return {
        dom,
        analysisText,
        chartConfig: () => chartConfig,
        chartInstance: () => chartInstance,
        chartConstructions: () => chartConstructions,
        chartDestructions: () => chartDestructions,
        setActiveElements: (elements: { datasetIndex: number; index: number }[]) => { activeElements = elements; },
        updateModes,
        eventQueries,
        polylineCalls,
        markerMoves,
        markerStyles,
        postedMessages,
        replaceMap,
    };
};

test('the analyzer 3D toggle anchors above a native zoom control built before the frame finishes loading', async () => {
    const { dom } = await loadElevationAnalyzer(gpx, { withMap: true });
    try {
        const win = dom.window;
        const iframe = win.document.querySelector('iframe') as unknown as HTMLIFrameElement;
        const toggle = win.document.getElementById('bpb-terrain-toggle')!;
        const frames = (count: number) => new Promise<void>(resolve => {
            const step = () => (--count <= 0 ? resolve() : win.requestAnimationFrame(step));
            win.requestAnimationFrame(step);
        });
        await waitFor(dom, () => !!toggle && iframe.isConnected);
        // The reparented native frame is still loading: Leaflet has not built
        // its zoom control, and the load event that would re-measure is pending.
        let zoom: { getBoundingClientRect(): DOMRect } | null = null;
        const { mapsPlaceholder, L, location } = iframe.contentWindow as unknown as Record<string, unknown>;
        Object.defineProperty(iframe, 'contentWindow', { configurable: true, value: {
            mapsPlaceholder, L, location,
            document: { getElementById: () => null, querySelector: (selector: string) => selector === '.leaflet-control-zoom' ? zoom : null },
        } });
        Object.defineProperty(iframe, 'contentDocument', { configurable: true, value: { readyState: 'loading', URL: 'https://www.peakbagger.com/map/MasterMap.aspx' } });
        await frames(6);
        win.dispatchEvent(new win.Event('resize'));
        await frames(6);
        assert.equal(toggle.style.bottom, '', 'no native zoom control exists yet');
        zoom = { getBoundingClientRect: () => rect({ top: 40, height: 200, width: 30 }) };
        await waitFor(dom, () => toggle.style.bottom !== '', 2000);
        assert.match(toggle.style.bottom, /^max\(var\(--bpb-terrain-toggle-bottom\), \d+px\)$/);
    } finally { dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pagehide')); dom.window.close(); }
});

test('GPX graph publishes hover time separately from clicked and keyboard selection', async () => {
    const { dom, chartConfig, setActiveElements, postedMessages } = await loadElevationAnalyzer(gpx);
    try {
        await waitFor(dom, () => chartConfig() !== null);
        const { window: win } = dom, canvas = win.document.querySelector('#bpb-gpx-analysis canvas');
        const latest = () => postedMessages.filter(message => message.type === 'bpb:gpx-time-cursor').at(-1);
        const points = chartConfig()!.data.datasets[0]!.data;
        setActiveElements([{ datasetIndex: 0, index: 0 }]);
        canvas.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        chartConfig()!.options.onHover({ type: 'click' }, [{ datasetIndex: 0, index: 0 }]);
        await waitFor(dom, () => latest()?.selectionTime === points[0]!._raw!.ms);
        assert.equal(latest()!.hovering, false, 'Chart.js click must not become transient hover');
        chartConfig()!.options.onHover(null, [{ datasetIndex: 0, index: 1 }]);
        await waitFor(dom, () => latest()?.hoverTime === points[1]!._raw!.ms);
        assert.equal(latest()!.selectionTime, points[0]!._raw!.ms);
        assert.deepEqual(Object.keys(latest()!).sort(), ['hoverTime', 'hovering', 'selected', 'selectionTime', 'type']);
        canvas.dispatchEvent(new win.MouseEvent('mouseleave'));
        await waitFor(dom, () => latest()?.hovering === false);
        assert.equal(latest()!.selectionTime, points[0]!._raw!.ms);
        canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight' }));
        await waitFor(dom, () => latest()?.selectionTime === points[1]!._raw!.ms);
        const legend = win.document.querySelectorAll('#bpb-gpx-chart-legend button');
        for (const button of legend) if (button.getAttribute('aria-pressed') === 'true') button.click();
        await waitFor(dom, () => latest()?.selected === false);
    } finally { dom.window.close(); }
});

test('GPX hover and selection do not invent time for missing or constant timestamps', async () => {
    for (const source of [gpx.replace(/<time>[^<]*<\/time>/, ''), gpx.replace(/<time>[^<]*<\/time>/g, '<time>2024-07-12T13:00:00Z</time>')]) {
        const { dom, chartConfig, setActiveElements, postedMessages } = await loadElevationAnalyzer(source, { settings: { chartDefaultSeries: 'distance' } });
        try {
            await waitFor(dom, () => chartConfig() !== null);
            const latest = () => postedMessages.filter(message => message.type === 'bpb:gpx-time-cursor').at(-1);
            chartConfig()!.options.onHover(null, [{ datasetIndex: 0, index: 0 }]);
            await waitFor(dom, () => latest()?.hovering === true);
            assert.equal(latest()!.hoverTime, null);
            setActiveElements([{ datasetIndex: 0, index: 0 }]);
            dom.window.document.querySelector('#bpb-gpx-analysis canvas').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
            await waitFor(dom, () => latest()?.selected === true);
            assert.equal(latest()!.selectionTime, null);
        } finally { dom.window.close(); }
    }
});

const analyzerResponse = ({
    status = 200,
    body = '',
    headers = {},
    url = 'https://www.peakbagger.com/demo.gpx',
}: { status?: number; body?: string; headers?: Record<string, string>; url?: string } = {}): FetchStubResponse => ({
    ok: status >= 200 && status < 300,
    status,
    url,
    redirected: false,
    headers: new Headers(headers),
    text: async () => body,
});

const assertUnavailableAnalyzer = (dom: FixtureDom, { retryable }: { retryable: boolean }) => {
    const panel = dom.window.document.getElementById('bpb-gpx-analysis');
    const canvas = panel.querySelector('canvas') as HTMLCanvasElement;
    const stats = panel.querySelector('.bpb-gpx-stats') as HTMLElement;
    const retry = panel.querySelector('.bpb-gpx-retry') as HTMLButtonElement;
    const visibleFocusable = [...panel.querySelectorAll<HTMLElement>('button, select, input, [tabindex]')]
        .filter(element => !(element as HTMLButtonElement).disabled && !element.closest('[hidden]') && element.tabIndex >= 0);

    assert.equal(canvas.parentElement!.hidden, true);
    assert.equal(canvas.tabIndex, -1);
    assert.equal(canvas.hasAttribute('role'), false);
    assert.equal(canvas.hasAttribute('aria-keyshortcuts'), false);
    assert.doesNotMatch(canvas.getAttribute('aria-label') || '', /Arrow/);
    assert.equal((panel.querySelector('.bpb-gpx-controls') as HTMLElement).hidden, true);
    assert.equal((panel.querySelector('.bpb-gpx-coordinate-controls') as HTMLElement).hidden, true);
    assert.equal((panel.querySelector('.bpb-gpx-chart-legend') as HTMLElement).hidden, true);
    assert.equal(stats.getAttribute('role'), 'status');
    assert.equal(stats.getAttribute('aria-live'), 'polite');
    assert.equal(retry.hidden, !retryable);
    assert.deepEqual(visibleFocusable, retryable ? [retry] : []);
};

test('terminal GPX outcomes remove chart semantics and expose only real retry actions', async t => {
    const cases: [string, () => FetchStubResponse | Promise<FetchStubResponse>, RegExp, boolean][] = [
        ['signed out', () => analyzerResponse({ status: 401, body: '<html>Log In</html>' }), /sign in/i, true],
        ['missing', () => analyzerResponse({ status: 404, body: 'not found' }), /could not find/i, false],
        ['challenge HTML', () => analyzerResponse({
            status: 403,
            headers: { 'cf-mitigated': 'challenge' },
            body: '<html>Just a moment</html>',
        }), /human check/i, true],
        ['invalid XML', () => analyzerResponse({ body: '<gpx><trk>' }), /could not parse/i, false],
        ['invalid root', () => analyzerResponse({ body: '<html><gpx/></html>' }), /document root is not GPX/i, false],
        ['timeout', async () => { throw Object.assign(new Error('slow'), { name: 'TimeoutError' }); }, /too long/i, true],
        ['no points', () => analyzerResponse({ body: '<gpx><trk><trkseg/></trk></gpx>' }), /No track points/i, false],
        ['no valid points', () => analyzerResponse({
            body: '<gpx><trk><trkseg><trkpt lat="north" lon="-121"><ele>100</ele></trkpt></trkseg></trk></gpx>',
        }), /No valid track points/i, false],
    ];

    for (const [name, fetchImpl, message, retryable] of cases) {
        await t.test(name, async () => {
            const { dom, analysisText } = await loadElevationAnalyzer('', { fetchImpl });
            try {
                await waitFor(dom, () => message.test(analysisText()));
                assertUnavailableAnalyzer(dom, { retryable });
            } finally {
                dom.window.close();
            }
        });
    }
});

test('a retryable GPX failure can recover into one fully interactive chart', async () => {
    let fetchCalls = 0;
    const validGpx = `<gpx><trk><trkseg>
      <trkpt lat="47" lon="-121"><ele>100</ele></trkpt>
      <trkpt lat="47.001" lon="-121.001"><ele>110</ele></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, analysisText, chartConfig } = await loadElevationAnalyzer('', {
        fetchImpl: async () => ++fetchCalls === 1
            ? analyzerResponse({ status: 503, body: 'temporarily unavailable' })
            : analyzerResponse({ body: validGpx }),
    });
    await waitFor(dom, () => /temporarily unavailable/i.test(analysisText()));
    assertUnavailableAnalyzer(dom, { retryable: true });

    dom.window.document.querySelector('.bpb-gpx-retry').click();
    await waitFor(dom, () => chartConfig() !== null);

    const panel = dom.window.document.getElementById('bpb-gpx-analysis');
    const canvas = panel.querySelector('canvas') as HTMLCanvasElement;
    assert.equal(fetchCalls, 2);
    assert.equal(canvas.parentElement!.hidden, false);
    assert.equal(canvas.tabIndex, 0);
    assert.equal(canvas.getAttribute('role'), 'application');
    assert.equal(canvas.getAttribute('aria-keyshortcuts'), 'ArrowLeft ArrowRight');
    assert.match(canvas.getAttribute('aria-label')!, /Interactive elevation chart/);
    assert.equal((panel.querySelector('.bpb-gpx-controls') as HTMLElement).hidden, false);
    assert.equal((panel.querySelector('.bpb-gpx-retry') as HTMLElement).hidden, true);
    assert.equal((panel.querySelector('.bpb-gpx-stats') as HTMLElement).dataset.state, undefined);

    dom.window.close();
});

test('GPX analyzer drops points whose elevation is missing or invalid', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47" lon="-121"><ele>100</ele></trkpt>
      <trkpt lat="47.01" lon="-121"></trkpt>
      <trkpt lat="47.01" lon="-120.995"><ele>unknown</ele></trkpt>
      <trkpt lat="47.01" lon="-120.99"><ele>110</ele></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, chartConfig } = await loadElevationAnalyzer(source);

    await waitFor(dom, () => chartConfig() !== null);
    const chartPoints = chartConfig()!.data.datasets[0]!.data;
    assert.deepEqual(Array.from(chartPoints, point => point._raw?.rawEleM ?? null), [100, null, 110]);
    assert.ok(chartPoints.every(point => point.y === null || point.y > 0),
        'missing elevation must not become a charted dip to sea level');
    assert.ok(chartPoints.at(-1)!._raw!.distM! > 1800,
        `distance must follow the coordinate-only bend, got ${chartPoints.at(-1)!._raw!.distM} m`);
    assert.match(dom.window.document.getElementById('bpb-gpx-analysis').textContent,
        /Elevation: 2 of 4 route points \(50%\); 1 missing, 1 malformed\. Gaps mark unavailable data\./);

    dom.window.close();
});

test('GPX analyzer renders timed coordinate-only data as route progress', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47" lon="-121"><time>2026-07-10T06:30:00Z</time></trkpt>
      <trkpt lat="47" lon="-121.001"><ele>unknown</ele><time>2026-07-10T07:30:00Z</time></trkpt>
      <trkpt lat="47" lon="-121.002"><time>2026-07-10T08:30:00Z</time></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, analysisText, chartConfig, polylineCalls } = await loadElevationAnalyzer(source, { withMap: true });

    await waitFor(dom, () => chartConfig() !== null);
    await waitFor(dom, () => polylineCalls.length === 2);
    assert.match(analysisText(), /Route Progress: 0\.15 km/);
    assert.match(dom.window.document.querySelector('.bpb-gpx-stats').textContent, / · 3 points$/);
    assert.match(analysisText(), /Time: 2h 0m/);
    assert.match(analysisText(), /Possible Camping: Day 1 \(47\.00000, -121\.00000\)/);
    assert.match(analysisText(), /Mountain time/);
    assert.match(analysisText(), /Elevation data is unavailable in this GPX\./);
    assert.doesNotMatch(analysisText(), /0 (?:m|ft) gain/);
    assert.deepEqual(Array.from(chartConfig()!.data.datasets, dataset => dataset.label), [
        'Distance over Time',
    ]);
    assert.equal(chartConfig()!.options.scales.xTime!.position, 'bottom');
    assert.equal(chartConfig()!.options.scales.yDistance!.title.text, 'Distance traveled (km)');
    assert.equal(dom.window.document.querySelector('#bpb-gpx-analysis canvas').parentElement!.hidden, false);
    assert.equal(dom.window.document.querySelector('#bpb-gpx-analysis canvas').parentElement!.style.height, '260px');
    assert.equal(dom.window.document.querySelector('.bpb-gpx-coordinate-controls').hidden, false);
    assert.match(
        dom.window.document.querySelector('#bpb-gpx-analysis canvas').getAttribute('aria-label')!,
        /route progress chart/i,
    );
    const progressCanvas = dom.window.document.querySelector('#bpb-gpx-analysis canvas');
    progressCanvas.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight' }));
    const progressStatus = dom.window.document.getElementById('bpb-gpx-coordinate-status').textContent;
    assert.match(progressStatus, /Selected point 1 of \d+: 47\.00000, -121\.00000/);
    assert.match(progressStatus, /Time: /);
    assert.match(progressStatus, /Distance traveled: 0\.00 km/);
    assert.doesNotMatch(progressStatus, /Elevation|Grade|Recorded route position/);
    assert.deepEqual(JSON.parse(JSON.stringify(polylineCalls[0]!.latLngs)), [
        [47, -121], [47, -121.001], [47, -121.002],
    ]);

    const units = dom.window.document.getElementById('bpb-gpx-units');
    units.value = 'imperial';
    units.dispatchEvent(new dom.window.Event('change'));
    assert.match(analysisText(), /Route Progress: 0\.09 miles/);
    assert.equal(chartConfig()!.options.scales.yDistance!.title.text, 'Distance traveled (miles)');
    assert.match(dom.window.document.getElementById('bpb-gpx-coordinate-status').textContent, /Distance traveled: 0\.00 miles/);

    dom.window.close();
});

test('GPX analyzer renders an untimed coordinate-only route as a distance scrubber', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47" lon="-121"/>
      <trkpt lat="47" lon="-121.001"/>
      <trkpt lat="47" lon="-121.002"/>
    </trkseg></trk></gpx>`;
    const { dom, analysisText, chartConfig } = await loadElevationAnalyzer(source);

    await waitFor(dom, () => chartConfig() !== null);
    assert.match(analysisText(), /Route: 0\.15 km/);
    assert.match(dom.window.document.querySelector('.bpb-gpx-stats').textContent, / · 3 points$/);
    assert.match(analysisText(), /Elevation data is unavailable in this GPX\./);
    assert.match(analysisText(), /Time data is unavailable in this GPX/);
    assert.deepEqual(Array.from(chartConfig()!.data.datasets, dataset => dataset.label), [
        'Route Position',
    ]);
    assert.equal(chartConfig()!.data.datasets[0]!._bpbSeries, 'distance');
    assert.equal(chartConfig()!.options.scales.x.title.text, 'Distance (km)');
    assert.equal(chartConfig()!.options.scales.yRoute!.display, false);
    assert.equal(chartConfig()!.options.plugins.legend.display, false);
    assert.equal(dom.window.document.querySelector('#bpb-gpx-analysis canvas').parentElement!.style.height, '110px');
    assert.match(
        dom.window.document.querySelector('#bpb-gpx-analysis canvas').getAttribute('aria-label')!,
        /route position chart/i,
    );
    const canvas = dom.window.document.querySelector('#bpb-gpx-analysis canvas');
    canvas.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight' }));
    const routeStatus = dom.window.document.querySelector('#bpb-gpx-coordinate-status').textContent;
    assert.match(routeStatus, /Selected point 1 of \d+: 47\.00000, -121\.00000/);
    assert.match(routeStatus, /Distance: 0\.00 km\. Recorded route position/);
    assert.doesNotMatch(routeStatus, /Elevation|Grade|Time:/);

    dom.window.close();
});

test('GPX analyzer excludes impossible elevations and falls back to recorded route progress', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47" lon="-121"><ele>999999</ele><time>2026-07-10T07:30:00Z</time></trkpt>
      <trkpt lat="47" lon="-121.001"><ele>-999999</ele><time>2026-07-10T08:30:00Z</time></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, analysisText, chartConfig } = await loadElevationAnalyzer(source);

    await waitFor(dom, () => chartConfig() !== null);
    assert.deepEqual(Array.from(chartConfig()!.data.datasets, dataset => dataset.label), [
        'Distance over Time',
    ]);
    assert.match(analysisText(), /Elevation data is unavailable in this GPX\. 2 outside the plausible elevation range\./);
    assert.doesNotMatch(analysisText(), /999999|-999999/);

    dom.window.close();
});

test('GPX analyzer hides the chart when no track point has valid coordinates', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="north" lon="-121"><ele>100</ele></trkpt>
      <trkpt lat="91" lon="-121"><ele>110</ele></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, analysisText, chartConfig } = await loadElevationAnalyzer(source);

    await waitFor(dom, () => analysisText().includes('No valid track points found.'));
    assert.equal(chartConfig(), null);
    assert.equal(dom.window.document.querySelector('#bpb-gpx-analysis canvas').parentElement!.hidden, true);
    assert.equal(dom.window.document.querySelector('.bpb-gpx-coordinate-controls').hidden, true);

    dom.window.close();
});

test('GPX analyzer geometry and metrics exclude descendant-owned fake points', async () => {
    const source = `<?xml version="1.0"?><gpx>
      <extensions><trk><trkseg><trkpt lat="0" lon="0"><ele>9000</ele></trkpt></trkseg></trk></extensions>
      <trk><trkseg>
        <trkpt lat="47.000" lon="-121.000"><ele>100</ele></trkpt>
        <extensions><trkpt lat="0" lon="0"><ele>9000</ele></trkpt></extensions>
        <trkseg><trkpt lat="1" lon="1"><ele>8000</ele></trkpt></trkseg>
        <trkpt lat="47.001" lon="-121.001"><ele>110</ele></trkpt>
      </trkseg></trk>
    </gpx>`;
    const { dom, analysisText, chartConfig, polylineCalls } =
        await loadElevationAnalyzer(source, { withMap: true });

    await waitFor(dom, () => chartConfig() !== null && polylineCalls.length >= 1);
    const recorded = chartConfig()!.data.datasets[0]!.data
        .map(point => point._raw)
        .filter((raw): raw is ChartPointRaw => Boolean(raw));
    assert.deepEqual(JSON.parse(JSON.stringify(recorded.map(point => [point.lat, point.lon]))), [
        [47, -121],
        [47.001, -121.001],
    ]);
    assert.ok(recorded.at(-1)!.distM! < 200,
        `direct points are about 135 m apart, got ${recorded.at(-1)!.distM} m`);
    assert.deepEqual(JSON.parse(JSON.stringify(polylineCalls[0]!.latLngs)), [
        [47, -121],
        [47.001, -121.001],
    ]);
    assert.doesNotMatch(analysisText(), /9000|8000|24,?588/);

    dom.window.close();
});

test('GPX analyzer hides the chart when the GPX contains no track points', async () => {
    const source = '<?xml version="1.0"?><gpx><trk><trkseg></trkseg></trk></gpx>';
    const { dom, analysisText, chartConfig } = await loadElevationAnalyzer(source);

    await waitFor(dom, () => analysisText().includes('No track points found.'));
    assert.equal(chartConfig(), null);
    assert.equal(dom.window.document.querySelector('#bpb-gpx-analysis canvas').parentElement!.hidden, true);
    assert.equal(dom.window.document.querySelector('.bpb-gpx-coordinate-controls').hidden, true);

    dom.window.close();
});

test('GPX analyzer omits time UI when every point has the same timestamp', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="40.27" lon="-105.56"><ele>2800</ele><time>2025-07-07T01:55:00Z</time></trkpt>
      <trkpt lat="40.26" lon="-105.57"><ele>3200</ele><time>2025-07-07T01:55:00Z</time></trkpt>
      <trkpt lat="40.25" lon="-105.58"><ele>3000</ele><time>2025-07-07T01:55:00Z</time></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, analysisText, chartConfig } = await loadElevationAnalyzer(source);

    await waitFor(dom, () => chartConfig() !== null);
    assert.deepEqual(Array.from(chartConfig()!.data.datasets, dataset => dataset.label), [
        'Elevation by Distance',
    ]);
    assert.equal(chartConfig()!.options.scales.xTime, undefined);
    assert.doesNotMatch(analysisText(), /Time: 0m/);
    assert.equal(dom.window.document.querySelector('.bpb-gpx-timing'), null);

    dom.window.close();
});

test('GPX analyzer sorts a combined track only for the time series', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47.000" lon="-121.000"><ele>100</ele><time>2026-07-10T12:01:00Z</time></trkpt>
      <trkpt lat="47.001" lon="-121.001"><ele>110</ele><time>2026-07-10T12:00:00Z</time></trkpt>
      <trkpt lat="47.002" lon="-121.002"><ele>120</ele><time>2026-07-10T12:00:30Z</time></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, analysisText, chartConfig } = await loadElevationAnalyzer(source);

    await waitFor(dom, () => chartConfig() !== null);
    const [distanceSeries, timeSeries] = chartConfig()!.data.datasets;
    assert.deepEqual(Array.from(distanceSeries!.data, point => point._raw!.lat), [47, 47.001, 47.002],
        'the distance series must retain GPX route order');
    assert.deepEqual(Array.from(timeSeries!.data, point => point._raw!.lat), [47.001, 47.002, 47],
        'the time series must use chronological order');
    assert.deepEqual(Array.from(timeSeries!.data, point => point.x), [
        Date.parse('2026-07-10T12:00:00Z'),
        Date.parse('2026-07-10T12:00:30Z'),
        Date.parse('2026-07-10T12:01:00Z'),
    ]);
    assert.match(analysisText(), /Time: 0h 1m/);

    dom.window.close();
});

test('GPX analyzer safely sequences reversed multi-day segments without reordering the map', async () => {
    const source = `<?xml version="1.0"?><gpx><trk>
      <trkseg>
        <trkpt lat="40.000" lon="-105.000"><ele>130</ele><time>2026-07-11T16:00:00Z</time></trkpt>
        <trkpt lat="40.100" lon="-105.100"><ele>120</ele><time>2026-07-11T17:00:00Z</time></trkpt>
      </trkseg>
      <trkseg>
        <trkpt lat="47.000" lon="-121.000"><ele>100</ele><time>2026-07-10T16:00:00Z</time></trkpt>
        <trkpt lat="47.100" lon="-121.100"><ele>110</ele><time>2026-07-10T23:00:00Z</time></trkpt>
      </trkseg>
    </trk></gpx>`;
    const { dom, analysisText, chartConfig, polylineCalls } =
        await loadElevationAnalyzer(source, { withMap: true });

    await waitFor(dom, () => chartConfig() !== null);
    await waitFor(dom, () => polylineCalls.length === 2);
    const [distanceSeries, timeSeries] = chartConfig()!.data.datasets;
    assert.deepEqual(Array.from(distanceSeries!.data, point => point._raw?.lat ?? null), [47, 47.1, null, 40, 40.1],
        'distance analysis must use safe chronological whole-segment order');
    assert.ok(distanceSeries!.data.at(-1)!._raw!.distM! > 25_000
        && distanceSeries!.data.at(-1)!._raw!.distM! < 30_000,
    `distance analysis must not bridge the segment gap, got ${distanceSeries!.data.at(-1)!._raw!.distM} m`);
    assert.deepEqual(Array.from(timeSeries!.data, point => point._raw?.lat ?? null), [47, 47.1, null, 40, 40.1],
        'time analysis must span the segments chronologically');
    assert.equal(chartConfig()!.options.scales.xTime!.min, Date.parse('2026-07-10T16:00:00Z'));
    assert.equal(chartConfig()!.options.scales.xTime!.max, Date.parse('2026-07-11T17:00:00Z'));
    assert.match(analysisText(), /Mountain time \(PDT\)/,
        'mountain time must come from the earliest route point, not the first appended segment');
    assert.doesNotMatch(analysisText(), /Possible Camping/,
        'disconnected recordings do not establish a campsite between them');
    assert.deepEqual(JSON.parse(JSON.stringify(polylineCalls[0]!.latLngs)), [
        [[40, -105], [40.1, -105.1]],
        [[47, -121], [47.1, -121.1]],
    ], 'the map overlay must retain GPX segment order and boundaries');

    dom.window.close();
});

test('GPX analyzer connects nearby track-segment boundaries in both chart series', async () => {
    const source = `<?xml version="1.0"?><gpx><trk>
      <trkseg>
        <trkpt lat="40.00000" lon="-105.00000"><ele>100</ele><time>2026-07-10T12:00:00Z</time></trkpt>
        <trkpt lat="40.00010" lon="-105.00000"><ele>110</ele><time>2026-07-10T12:01:00Z</time></trkpt>
      </trkseg>
      <trkseg>
        <trkpt lat="40.00020" lon="-105.00000"><ele>105</ele><time>2026-07-11T12:00:00Z</time></trkpt>
        <trkpt lat="40.00030" lon="-105.00000"><ele>150</ele><time>2026-07-11T12:01:00Z</time></trkpt>
      </trkseg>
      <trkseg>
        <trkpt lat="40.00035" lon="-105.00000"><ele>154</ele><time>2026-07-11T14:00:00Z</time></trkpt>
        <trkpt lat="40.00060" lon="-105.00000"><ele>135</ele><time>2026-07-11T14:01:00Z</time></trkpt>
      </trkseg>
    </trk></gpx>`;
    const { dom, chartConfig } = await loadElevationAnalyzer(source);

    await waitFor(dom, () => chartConfig() !== null);
    const [distanceSeries, timeSeries] = chartConfig()!.data.datasets;
    assert.equal(distanceSeries!.data.some(point => point._raw === null), false,
        'the distance profile should not force breaks at plausible recorder boundaries');
    assert.equal(timeSeries!.data.some(point => point._raw === null), false,
        'the time profile should not force breaks at plausible recorder boundaries');
    assert.deepEqual(
        Array.from(distanceSeries!.data, point => point._raw!.lat),
        Array.from(timeSeries!.data, point => point._raw!.lat),
        'distance and time series should share the same chronological segment sequence',
    );

    dom.window.close();
});

test('shipped GPX analyzer renders the full Capitol regression without artificial breaks', async () => {
    const { dom, analysisText, chartConfig } = await loadElevationAnalyzer(
        capitolRegressionGpx,
        { settings: { units: 'imperial' } },
    );

    await waitFor(dom, () => chartConfig() !== null);
    const [distanceSeries, timeSeries] = chartConfig()!.data.datasets;
    const canvasContainer = dom.window.document.querySelector('#bpb-gpx-analysis canvas').parentElement!;
    const canvasBudget = Math.max(256, Math.min(1200, Math.ceil(canvasContainer.getBoundingClientRect().width || 640)));

    assert.match(analysisText(),
        /Interactive Stats: 17\.53 miles \| 5735 ft gain \| Time: 36h 20m/);
    assert.match(analysisText(), /Adjusted GPX metrics \(raw GPX \+15824 ft gain\)/);
    const sourceCount = (capitolRegressionGpx.match(/<trkpt\b/g) || []).length;
    assert.equal(dom.window.document.querySelector('.bpb-gpx-point-count').textContent, ` · ${sourceCount.toLocaleString()} points`);
    assert.ok(distanceSeries!.data.length <= canvasBudget && distanceSeries!.data.length >= 256,
        `the distance series must honor the canvas budget (${canvasBudget}), got ${distanceSeries!.data.length}`);
    assert.ok(timeSeries!.data.length <= canvasBudget && timeSeries!.data.length >= 256,
        `the time series must honor the canvas budget (${canvasBudget}), got ${timeSeries!.data.length}`);
    assert.equal(chartConfig()!.options.animation, false,
        'large charts must not queue a long default Chart.js animation');
    assert.equal(distanceSeries!.data.some(point => point._raw === null), false,
        'the shipped distance chart must not reintroduce a break at any Capitol segment boundary');
    assert.equal(timeSeries!.data.some(point => point._raw === null), false,
        'the shipped time chart must not reintroduce a break at any Capitol segment boundary');
    assert.ok(distanceSeries!.data.every((point, index, points) =>
        index === 0 || point.x >= points[index - 1]!.x),
    'the shipped distance chart must use the safely sequenced route');
    assert.ok(timeSeries!.data.every((point, index, points) =>
        index === 0 || point.x >= points[index - 1]!.x),
    'the shipped time chart must remain chronological');

    dom.window.close();
});

test('a 20,000-point analyzer stays canvas-bounded and updates settings in place', async () => {
    const samples = Array.from({ length: 20_000 }, (_, index) => {
        const elevation = index >= 4_316 && index <= 4_326 ? 200
            : index >= 17_649 && index <= 17_659
                ? 3_000
                : Math.round(1_500 + Math.sin(index / 40) * 180);
        return `<trkpt lat="${(40 + index / 1_000_000).toFixed(6)}" lon="${(-105 - index / 1_000_000).toFixed(6)}">`
            + `<ele>${elevation}</ele><time>${new Date(Date.UTC(2026, 6, 10) + index * 1_000).toISOString()}</time></trkpt>`;
    }).join('');
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>${samples}</trkseg></trk></gpx>`;
    const {
        dom, chartConfig, chartConstructions, chartDestructions, setActiveElements, updateModes,
    } = await loadElevationAnalyzer(source, {
        ascentDate: 'Jul 10, 2026',
        settings: { chartDefaultSeries: 'both' },
    });
    const { window: win } = dom;

    await waitFor(dom, () => chartConfig() !== null, 10_000);
    const [distanceSeries, timeSeries] = chartConfig()!.data.datasets;
    const canvasContainer = win.document.querySelector('#bpb-gpx-analysis canvas').parentElement!;
    const canvasBudget = Math.max(256, Math.min(1200, Math.ceil(canvasContainer.getBoundingClientRect().width || 640)));
    assert.ok(distanceSeries!.data.length <= canvasBudget,
        `distance data exceeded the canvas budget (${canvasBudget}): ${distanceSeries!.data.length}`);
    assert.ok(timeSeries!.data.length <= canvasBudget,
        `time data exceeded the canvas budget (${canvasBudget}): ${timeSeries!.data.length}`);
    assert.equal(chartConfig()!.options.animation, false);
    assert.ok(distanceSeries!.data.some(point => point._raw?.sourceIndex === 0));
    assert.ok(distanceSeries!.data.some(point => point._raw?.sourceIndex === 19_999));
    assert.ok(distanceSeries!.data.some(point => point._raw?.rawEleM === 200));
    assert.ok(distanceSeries!.data.some(point => point._raw?.rawEleM === 3_000));

    const selectedDatasetIndex = distanceSeries!.data.findIndex(point => (point._raw?.sourceIndex ?? -1) > 10_000);
    const selected = distanceSeries!.data[selectedDatasetIndex]!._raw;
    setActiveElements([{ datasetIndex: 0, index: selectedDatasetIndex }]);
    win.document.querySelector('#bpb-gpx-analysis canvas')
        .dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    assert.match(win.document.querySelector('.bpb-sun-calculator__summary').textContent, /°/,
        'a sampled point remains available to Sun synchronization');

    win.dispatchEvent(new win.MessageEvent('message', {
        source: win as unknown as Window,
        origin: win.location.origin,
        data: bridgeSnapshot(win, {
            units: 'imperial', theme: 'dark', chartDefaultSeries: 'both', enable3dMap: true,
        }),
    }));
    await waitFor(dom, () => win.document.getElementById('bpb-gpx-analysis').dataset.theme === 'dark');

    assert.equal(chartConstructions(), 1, 'settings changes reuse the live Chart.js instance');
    assert.equal(chartDestructions(), 0, 'settings changes do not destroy the live chart');
    assert.ok(updateModes.includes('none'), 'the in-place rebuild skips animation');
    assert.ok(chartConfig()!.data.datasets[0]!.data.some(point => point._raw === selected),
        'the deliberate selection is retained across the in-place rebuild');

    dom.window.close();
});

test('GPX analyzer shows partial time runs without drawing through an invalid timestamp', async t => {
    const cases = [
        { name: 'missing time element', middleTime: '' },
        { name: 'invalid time element', middleTime: '<time>not-a-date</time>' },
        { name: 'nonexistent calendar date', middleTime: '<time>2026-02-30T12:00:00Z</time>' },
    ];

    for (const { name, middleTime } of cases) {
        await t.test(name, async () => {
            const source = `<?xml version="1.0"?><gpx><trk><trkseg>
              <trkpt lat="47.000" lon="-121.000"><ele>100</ele><time>2026-07-10T12:00:00Z</time></trkpt>
              <trkpt lat="47.001" lon="-121.001"><ele>110</ele>${middleTime}</trkpt>
              <trkpt lat="47.002" lon="-121.002"><ele>120</ele><time>2026-07-10T12:01:00Z</time></trkpt>
            </trkseg></trk></gpx>`;
            const { dom, analysisText, chartConfig } = await loadElevationAnalyzer(source);

            await waitFor(dom, () => chartConfig() !== null);
            assert.deepEqual(Array.from(chartConfig()!.data.datasets, dataset => dataset.label), [
                'Elevation by Distance',
                'Elevation by Time',
            ]);
            assert.deepEqual(
                Array.from(chartConfig()!.data.datasets[1]!.data, point => point._raw?.rawEleM ?? null),
                [100, null, 120],
                'the missing or invalid timestamp must become a visible chart break',
            );
            assert.ok(chartConfig()!.options.scales.xTime);
            assert.match(analysisText(), /Known time span: 0h 1m/);
            assert.match(analysisText(), /Time: 2 of 3 route points \(67%\)/);
            assert.match(analysisText(), /Gaps mark unavailable timestamps\./);
            const timing = dom.window.document.querySelector('.bpb-gpx-timing');
            assert.match(timing.textContent, /First known time:.*Last known time:/);
            assert.doesNotMatch(timing.textContent, /Summit time:|\([^)]* (up|back)\)/);
            assert.match(analysisText(), /Interactive Stats:/);

            dom.window.close();
        });
    }
});

test('GPX analyzer keeps mountain time owned by an untimed trailhead across a timezone border', async t => {
    const cases = [
        { name: 'missing trailhead time', trailheadTime: '' },
        { name: 'invalid trailhead time', trailheadTime: '<time>not-a-date</time>' },
    ];

    for (const { name, trailheadTime } of cases) {
        await t.test(name, async () => {
            const source = `<?xml version="1.0"?><gpx><trk><trkseg>
              <trkpt lat="27.700" lon="86.700"><ele>5000</ele>${trailheadTime}</trkpt>
              <trkpt lat="27.900" lon="87.100"><ele>5200</ele><time>2026-07-10T00:00:00Z</time></trkpt>
              <trkpt lat="27.910" lon="87.110"><ele>5100</ele><time>2026-07-10T01:00:00Z</time></trkpt>
            </trkseg></trk></gpx>`;
            const { dom, analysisText, chartConfig } = await loadElevationAnalyzer(source);

            await waitFor(dom, () => chartConfig() !== null);
            assert.match(analysisText(), /Mountain time \(GMT\+5:45\)/,
                'the untimed Nepal-side trailhead, not the first timed China-side point, owns civil time');
            assert.doesNotMatch(analysisText(), /GMT\+8/);

            dom.window.close();
        });
    }
});

test('GPX analyzer exposes every chart series as a semantic keyboard toggle', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47.10000" lon="-121.10000"><ele>100</ele><time>2026-07-10T12:00:00Z</time></trkpt>
      <trkpt lat="47.20000" lon="-121.20000"><ele>200</ele><time>2026-07-10T12:30:00Z</time></trkpt>
      <trkpt lat="47.30000" lon="-121.30000"><ele>120</ele><time>2026-07-10T13:00:00Z</time></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, chartConfig, chartInstance } = await loadElevationAnalyzer(source, {
        settings: { chartDefaultSeries: 'distance' },
    });
    const { window: win } = dom;

    await waitFor(dom, () => chartConfig() !== null);
    const legend = win.document.getElementById('bpb-gpx-chart-legend');
    const buttons = [...legend.querySelectorAll<HTMLButtonElement>('button')];
    assert.equal(legend.getAttribute('role'), 'group');
    assert.equal(legend.getAttribute('aria-label'), 'Chart series');
    assert.deepEqual(buttons.map(button => button.textContent), [
        'Elevation by Distance',
        'Elevation by Time',
    ]);
    assert.deepEqual(buttons.map(button => button.getAttribute('aria-pressed')), ['true', 'false']);
    assert.equal(chartConfig()!.options.plugins.legend.display, false,
        'the inaccessible canvas legend must not duplicate the semantic controls');

    const canvas = win.document.querySelector('#bpb-gpx-analysis canvas');
    const status = win.document.getElementById('bpb-gpx-coordinate-status');
    canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight' }));
    assert.match(status.textContent, /Elevation by Distance:/);
    assert.doesNotMatch(status.textContent, /Elevation by Time:/);
    assert.match(status.textContent, /Distance: .*\. Time: /);

    buttons[1]!.focus();
    buttons[1]!.click();
    assert.equal(win.document.activeElement, buttons[1]);
    assert.deepEqual(buttons.map(button => button.getAttribute('aria-pressed')), ['true', 'true']);
    assert.match(status.textContent, /Elevation by Distance:/);
    assert.match(status.textContent, /Elevation by Time:/);
    assert.deepEqual(JSON.parse(JSON.stringify(chartInstance()!.options.interaction)),
        { mode: 'nearest', intersect: true, axis: 'xy' });

    buttons[0]!.click();
    assert.deepEqual(buttons.map(button => button.getAttribute('aria-pressed')), ['false', 'true']);
    assert.doesNotMatch(status.textContent, /Elevation by Distance:/);
    assert.match(status.textContent, /Elevation by Time:/);
    assert.deepEqual(JSON.parse(JSON.stringify(chartInstance()!.options.interaction)),
        { mode: 'index', intersect: false });

    // Each real button can be toggled in either direction. The hidden series
    // disappears from the same semantic value owner the tooltip uses.
    buttons[1]!.click();
    assert.deepEqual(buttons.map(button => button.getAttribute('aria-pressed')), ['false', 'false']);
    assert.equal(status.textContent, 'Click the chart or use ←/→ to select a point');
    buttons[0]!.click();
    assert.deepEqual(buttons.map(button => button.getAttribute('aria-pressed')), ['true', 'false']);

    dom.window.close();
});

test('GPX analyzer announces only trustworthy active values across a time gap', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47.10000" lon="-121.10000"><ele>100</ele></trkpt>
      <trkpt lat="47.20000" lon="-121.20000"><ele>200</ele><time>2026-07-10T12:00:00Z</time></trkpt>
      <trkpt lat="47.30000" lon="-121.30000"><ele>120</ele><time>2026-07-10T13:00:00Z</time></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, chartConfig, setActiveElements } = await loadElevationAnalyzer(source, {
        settings: { chartDefaultSeries: 'distance' },
    });
    const { window: win } = dom;

    await waitFor(dom, () => chartConfig() !== null);
    const distanceData = chartConfig()!.data.datasets[0]!.data;
    const missingTimeIndex = distanceData.findIndex(point => point._raw?.lat === 47.1);
    assert.notEqual(missingTimeIndex, -1);
    const canvas = win.document.querySelector('#bpb-gpx-analysis canvas');
    const status = win.document.getElementById('bpb-gpx-coordinate-status');
    setActiveElements([{ datasetIndex: 0, index: missingTimeIndex }]);
    canvas.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    assert.match(status.textContent, /47\.10000, -121\.10000/);
    assert.match(status.textContent, /Elevation by Distance:/);
    assert.doesNotMatch(status.textContent, /Time:/,
        'an absent timestamp must not become a clock value in the live region');

    const [distanceButton, timeButton] = win.document.querySelectorAll(
        '#bpb-gpx-chart-legend button',
    );
    timeButton!.click();
    distanceButton!.click();
    assert.equal(status.textContent, 'Click the chart or use ←/→ to select a point',
        'a point absent from the remaining series must not survive as a ghost selection');

    canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight' }));
    assert.match(status.textContent, /47\.20000, -121\.20000/);
    assert.match(status.textContent, /Elevation by Time:/);
    assert.match(status.textContent, /Time: /);
    assert.doesNotMatch(status.textContent, /Elevation by Distance:/);

    dom.window.close();
});

test('GPX Sun display preference hides only the calculator and updates without rebuilding the chart', async () => {
    const { dom, chartConfig, chartInstance, chartConstructions } = await loadElevationAnalyzer(gpx, { settings: { showSunMoon: false } });
    const { window: win } = dom;
    try {
        await waitFor(dom, () => chartConfig() !== null);
        const calculator = win.document.querySelector('.bpb-sun-calculator'), chart = chartInstance();
        assert.equal(calculator.hidden, true);
        for (const showSunMoon of [true, false, true]) {
            win.dispatchEvent(new win.MessageEvent('message', {
                source: win as unknown as Window, origin: win.location.origin,
                data: bridgeSnapshot(win, { units: 'metric', theme: 'light', showSunMoon }),
            }));
            await waitFor(dom, () => calculator.hidden === !showSunMoon);
            assert.equal(chartInstance(), chart); assert.equal(chartConstructions(), 1);
        }
        assert.equal(win.document.querySelectorAll('.bpb-sun-calculator').length, 1);
    } finally { win.dispatchEvent(new win.PageTransitionEvent('pagehide')); win.close(); }
});

test('GPX Sun previews chart hover and restores timed selections across mountain-local midnight', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47.10000" lon="-121.10000"><ele>100</ele><time>2026-07-10T06:30:00Z</time></trkpt>
      <trkpt lat="47.20000" lon="-121.20000"><ele>200</ele><time>2026-07-10T18:00:00Z</time></trkpt>
      <trkpt lat="47.30000" lon="-121.30000"><ele>120</ele><time>2026-07-11T08:30:00Z</time></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, chartConfig, setActiveElements } = await loadElevationAnalyzer(source, {
        ascentDate: 'Jul 4, 2026',
    });
    const { window: win } = dom;
    await waitFor(dom, () => chartConfig() !== null);
    const calculator = win.document.querySelector('.bpb-sun-calculator');
    const legend = win.document.getElementById('bpb-gpx-chart-legend');
    const controls = win.document.querySelector('.bpb-gpx-coordinate-controls');
    const canvasContainer = win.document.querySelector('#bpb-gpx-analysis canvas').parentElement!;
    const button = calculator.querySelector('.bpb-sun-calculator__toggle') as HTMLButtonElement;
    const slider = calculator.querySelector('input[type="range"]') as HTMLInputElement;
    const canvas = win.document.querySelector('#bpb-gpx-analysis canvas');
    assert.ok(calculator);
    assert.equal(calculator.querySelector('input[type="date"]'), null);
    assert.ok(controls.compareDocumentPosition(calculator) & win.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.ok(legend.compareDocumentPosition(calculator) & win.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.equal(canvasContainer.nextElementSibling, controls,
        'coordinate feedback follows the chart so it cannot move its pointer target');
    const clockNotice = controls.nextElementSibling as HTMLElement;
    assert.ok(clockNotice.matches('.bpb-gpx-clock-notice[hidden]'));
    assert.equal(clockNotice.nextElementSibling, calculator,
        'the Sun card follows chart feedback so expanding a preview cannot move its pointer target');
    assert.equal(button.disabled, false, 'the disclosure explains how to choose its route subject');
    const initialSummary = calculator.querySelector('.bpb-sun-calculator__summary')!.textContent!;
    const initialEvents = calculator.querySelector('.bpb-sun-calculator__header-events')!.textContent!;
    assert.match(initialSummary, /Jul 9 · Trailhead/);
    assert.match(initialEvents, /Sunrise.*\d{2}:\d{2} AM.*Sunset.*\d{2}:\d{2} PM/);
    assert.equal((calculator.querySelector('.bpb-sun-calculator__panel') as HTMLElement).hidden, true);
    assert.equal(win.document.getElementById('bpb-gpx-copy-coordinates').disabled, true);

    const distance = chartConfig()!.data.datasets[0]!.data;
    const firstIndex = distance.findIndex(point => point._raw?.lat === 47.1);
    const lastIndex = distance.findIndex(point => point._raw?.lat === 47.3);

    chartConfig()!.options.onHover(null, [{ datasetIndex: 0, index: lastIndex }]);
    await waitFor(dom, () => slider.value === String(1 * 60 + 30)
        && /Jul 11, 2026/.test(calculator.textContent));
    assert.match(calculator.querySelector('.bpb-sun-calculator__summary')!.textContent!, /Jul 11 · Hovered point/);
    assert.notEqual(calculator.querySelector('.bpb-sun-calculator__header-events')!.textContent, initialEvents);
    assert.equal((calculator.querySelector('.bpb-sun-calculator__panel') as HTMLElement).hidden, true,
        'hover shows its reading without opening the disclosure');
    assert.equal(calculator.dataset.preview, 'true', 'the collapsed header shows the hovered reading');
    assert.equal(win.document.getElementById('bpb-gpx-copy-coordinates').disabled, true);
    assert.equal(chartConfig()!.data.datasets[0]!.pointRadius({ raw: distance[firstIndex]! }), 0,
        'hover previews the Sun without replacing deliberate chart selection');
    canvas.dispatchEvent(new win.Event('mouseleave'));
    await waitFor(dom, () => calculator.querySelector('.bpb-sun-calculator__summary')!.textContent
        === initialSummary);
    assert.equal(calculator.querySelector('.bpb-sun-calculator__header-events')!.textContent, initialEvents);
    assert.equal(calculator.dataset.preview, undefined, 'leaving the chart restores the sunrise and sunset row');

    setActiveElements([{ datasetIndex: 0, index: firstIndex }]);
    canvas.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    assert.equal(button.disabled, false);
    assert.match(calculator.querySelector<HTMLElement>('.bpb-sun-calculator__when')!.title, /Recorded at selected GPX point/);
    assert.match(calculator.textContent, /Jul 9, 2026/);
    assert.match(calculator.textContent, /Selected point · recorded time/);
    assert.equal(slider.value, String(23 * 60 + 30));

    chartConfig()!.options.onHover(null, [{ datasetIndex: 0, index: lastIndex }]);
    await waitFor(dom, () => slider.value === String(1 * 60 + 30)
        && /Jul 11, 2026/.test(calculator.textContent));
    assert.equal(chartConfig()!.data.datasets[0]!.pointRadius({ raw: distance[firstIndex]! }), 5,
        'hover leaves the selected chart point intact');
    canvas.dispatchEvent(new win.Event('mouseleave'));
    await waitFor(dom, () => slider.value === String(23 * 60 + 30)
        && /Jul 9, 2026/.test(calculator.textContent));

    slider.value = String(10 * 60);
    slider.dispatchEvent(new win.Event('input', { bubbles: true }));

    setActiveElements([{ datasetIndex: 0, index: lastIndex }]);
    canvas.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    assert.match(calculator.textContent, /Jul 11, 2026/,
        'the displayed date follows the point across mountain-local midnight');
    assert.equal(slider.value, String(1 * 60 + 30));
    win.dispatchEvent(new win.PageTransitionEvent('pagehide'));
    assert.equal(win.document.querySelector('.bpb-sun-calculator'), null);
    dom.window.close();
});

test('clicks, taps and page suspension leave the closed Sun card on its own subject', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47.10000" lon="-121.10000"><ele>100</ele><time>2026-07-10T16:30:00Z</time></trkpt>
      <trkpt lat="47.20000" lon="-121.20000"><ele>200</ele><time>2026-07-10T18:00:00Z</time></trkpt>
      <trkpt lat="47.30000" lon="-121.30000"><ele>120</ele><time>2026-07-10T20:30:00Z</time></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, chartConfig, setActiveElements } = await loadElevationAnalyzer(source, { ascentDate: 'Jul 10, 2026' });
    const { window: win } = dom;
    try {
        await waitFor(dom, () => chartConfig() !== null);
        const calculator = win.document.querySelector<HTMLElement>('.bpb-sun-calculator')!;
        const canvas = win.document.querySelector('#bpb-gpx-analysis canvas')!;
        const summary = () => calculator.querySelector('.bpb-sun-calculator__summary')!.textContent!;
        const data = chartConfig()!.data.datasets[0]!.data;
        const at = (lat: number) => [{ datasetIndex: 0, index: data.findIndex(point => point._raw?.lat === lat) }];
        const hover = (lat: number, type = 'mousemove') => chartConfig()!.options.onHover({ type } as never, at(lat));
        const frames = () => new Promise(resolve => win.requestAnimationFrame(() => win.requestAnimationFrame(resolve)));

        hover(47.2);
        await waitFor(dom, () => calculator.dataset.preview === 'true');
        // Chart.js replays the pointer for the selected point, then reports the click.
        setActiveElements(at(47.2));
        canvas.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        hover(47.2);
        hover(47.2, 'click');
        await frames();
        assert.equal(calculator.dataset.preview, undefined, 'the clicked point is the selection, not a preview');
        assert.match(summary(), /Selected point/);
        hover(47.3);
        await waitFor(dom, () => calculator.dataset.preview === 'true');
        assert.match(summary(), /Hovered point/, 'other points still preview after a click');
        hover(47.2);
        await waitFor(dom, () => calculator.dataset.preview === undefined);
        assert.match(summary(), /Selected point/, 'returning to the selected point shows the selection');

        // A drag has no mouseleave, and browsers send a mousemove after it.
        canvas.dispatchEvent(new win.Event('touchstart'));
        hover(47.3, 'touchmove');
        await waitFor(dom, () => calculator.dataset.preview === 'true');
        canvas.dispatchEvent(new win.Event('touchend'));
        assert.equal(calculator.dataset.preview, undefined, 'lifting the finger gives the row back');
        assert.match(summary(), /Hovered point/, 'the open card keeps the dragged point, like the chart');
        hover(47.1);
        await frames();
        assert.equal(calculator.dataset.preview, undefined);
        canvas.dispatchEvent(new win.PointerEvent('pointermove', { pointerType: 'mouse' }));
        hover(47.3);
        await waitFor(dom, () => calculator.dataset.preview === 'true');

        win.dispatchEvent(new win.PageTransitionEvent('pagehide', { persisted: true }));
        assert.equal(calculator.dataset.preview, undefined, 'a cached page does not come back mid-hover');
        assert.match(summary(), /Selected point/);
    } finally { win.dispatchEvent(new win.PageTransitionEvent('pagehide')); win.close(); }
});

test('manual Sun time is one-way and cannot move chart, Leaflet, route identity, or terrain highlight', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47.10000" lon="-121.10000"><ele>100</ele></trkpt>
      <trkpt lat="47.20000" lon="-121.20000"><ele>200</ele></trkpt>
      <trkpt lat="47.30000" lon="-121.30000"><ele>120</ele></trkpt>
    </trkseg></trk></gpx>`;
    const {
        dom, chartConfig, updateModes, markerMoves, markerStyles, postedMessages,
    } = await loadElevationAnalyzer(source, { withMap: true, ascentDate: 'Jul 4, 2026' });
    const { window: win } = dom;
    await waitFor(dom, () => chartConfig() !== null);
    const canvas = win.document.querySelector('#bpb-gpx-analysis canvas');
    canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    const calculator = win.document.querySelector('.bpb-sun-calculator');
    const slider = calculator.querySelector('input[type="range"]') as HTMLInputElement;
    assert.equal(slider.value, String(12 * 60), 'the first untimed point starts as an explicit noon preview');
    assert.match(calculator.querySelector<HTMLElement>('.bpb-sun-calculator__when')!.title, /Peakbagger ascent date/);
    assert.match(calculator.querySelector<HTMLElement>('.bpb-sun-calculator__when')!.title, /Preview time/);

    const status = win.document.getElementById('bpb-gpx-coordinate-status').textContent;
    const updates = updateModes.length;
    const moves = markerMoves.length;
    const styles = markerStyles.length;
    await waitFor(dom, () => postedMessages.some(message => message.type === 'bpb:gpx-time-cursor' && message.selected));
    const messages = postedMessages.length;
    slider.value = String(16 * 60 + 10);
    slider.dispatchEvent(new win.Event('input', { bubbles: true }));
    await waitFor(dom, () => slider.value === String(16 * 60 + 10)
        && /4:10\s*PM PDT/i.test(slider.getAttribute('aria-valuetext') || ''));
    assert.equal(win.document.getElementById('bpb-gpx-coordinate-status').textContent, status);
    assert.equal(updateModes.length, updates, 'manual solar time does not update Chart.js');
    assert.equal(markerMoves.length, moves, 'manual solar time does not move the Leaflet marker');
    assert.equal(markerStyles.length, styles, 'manual solar time does not restyle the Leaflet marker');
    assert.equal(postedMessages.length, messages, 'manual solar time posts no terrain highlight or map message');
    assert.equal(chartConfig()!.data.datasets[0]!.pointRadius({ raw: chartConfig()!.data.datasets[0]!.data[0]! }), 5,
        'the same selected route identity remains active');
    canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    assert.equal(slider.value, String(16 * 60 + 10),
        'another untimed point retains the current preview clock');
    dom.window.close();
});

test('persisted history traversal preserves and refreshes the analyzer surface', async () => {
    const { dom, chartConfig, postedMessages } = await loadElevationAnalyzer(gpx, { withMap: true });
    const { window: win } = dom;
    await waitFor(dom, () => chartConfig() !== null);
    const panel = win.document.getElementById('bpb-gpx-analysis');
    const calculator = panel.querySelector('.bpb-sun-calculator')!;
    const initialGets = postedMessages.filter(message =>
        message?.dir === 'toCS' && message.kind === 'get').length;

    win.dispatchEvent(new win.PageTransitionEvent('pagehide', { persisted: true }));
    assert.equal(panel.isConnected, true);
    assert.equal(calculator.isConnected, true);
    win.dispatchEvent(new win.PageTransitionEvent('pageshow', { persisted: true }));
    await waitFor(dom, () => postedMessages.filter(message =>
        message?.dir === 'toCS' && message.kind === 'get').length === initialGets + 1);
    win.dispatchEvent(new win.PageTransitionEvent('pagehide', { persisted: true }));
    win.dispatchEvent(new win.PageTransitionEvent('pageshow', { persisted: true }));
    await waitFor(dom, () => postedMessages.filter(message =>
        message?.dir === 'toCS' && message.kind === 'get').length === initialGets + 2);

    assert.equal(win.document.querySelectorAll('#bpb-gpx-analysis').length, 1);
    assert.equal(win.document.querySelectorAll('.bpb-sun-calculator').length, 1);
    win.dispatchEvent(new win.PageTransitionEvent('pagehide', { persisted: false }));
    assert.equal(calculator.isConnected, false, 'ordinary teardown still disposes the calculator');
    dom.window.close();
});

test('GPX Sun admits valid timestamps point by point but rejects all-equal generated timing', async t => {
    await t.test('partial timing', async () => {
        const source = `<?xml version="1.0"?><gpx><trk><trkseg>
          <trkpt lat="47.10000" lon="-121.10000"><ele>100</ele></trkpt>
          <trkpt lat="47.20000" lon="-121.20000"><ele>200</ele><time>2026-07-10T12:00:00Z</time></trkpt>
          <trkpt lat="47.30000" lon="-121.30000"><ele>120</ele><time>2026-07-10T13:00:00Z</time></trkpt>
        </trkseg></trk></gpx>`;
        const { dom, chartConfig, setActiveElements } = await loadElevationAnalyzer(source, {
            ascentDate: 'Jul 4, 2026', settings: { chartDefaultSeries: 'distance' },
        });
        const { window: win } = dom;
        await waitFor(dom, () => chartConfig() !== null);
        const canvas = win.document.querySelector('#bpb-gpx-analysis canvas');
        const data = chartConfig()!.data.datasets[0]!.data;
        const calculator = win.document.querySelector('.bpb-sun-calculator');
        assert.match(calculator.querySelector('.bpb-sun-calculator__summary')!.textContent!, /Jul 4 · Trailhead/);
        assert.match(calculator.querySelector('.bpb-sun-calculator__header-events')!.textContent!, /Sunrise.*Sunset/);
        assert.equal((calculator.querySelector('input[type="range"]') as HTMLInputElement).value, '720',
            'an untimed trailhead uses the saved ascent date and noon before any selection');
        setActiveElements([{ datasetIndex: 0, index: data.findIndex(point => point._raw?.lat === 47.1) }]);
        canvas.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        assert.match(calculator.querySelector<HTMLElement>('.bpb-sun-calculator__when')!.title, /Peakbagger ascent date/);
        setActiveElements([{ datasetIndex: 0, index: data.findIndex(point => point._raw?.lat === 47.3) }]);
        canvas.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
        assert.match(calculator.querySelector<HTMLElement>('.bpb-sun-calculator__when')!.title, /Recorded at selected GPX point/);
        dom.window.close();
    });

    await t.test('all-equal generated timing', async () => {
        const source = `<?xml version="1.0"?><gpx><trk><trkseg>
          <trkpt lat="40.27" lon="-105.56"><ele>2800</ele><time>2025-07-07T01:55:00Z</time></trkpt>
          <trkpt lat="40.26" lon="-105.57"><ele>3200</ele><time>2025-07-07T01:55:00Z</time></trkpt>
          <trkpt lat="40.25" lon="-105.58"><ele>3000</ele><time>2025-07-07T01:55:00Z</time></trkpt>
        </trkseg></trk></gpx>`;
        const { dom, chartConfig } = await loadElevationAnalyzer(source, { ascentDate: 'Jul 4, 2025' });
        const { window: win } = dom;
        await waitFor(dom, () => chartConfig() !== null);
        assert.match(win.document.querySelector('.bpb-sun-calculator__summary').textContent, /Jul 4 · Trailhead/);
        assert.equal(win.document.querySelector('.bpb-sun-calculator__time').value, '720',
            'generated timestamps must not become the default sunrise/sunset date or clock');
        win.document.querySelector('#bpb-gpx-analysis canvas').dispatchEvent(
            new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
        );
        const calculator = win.document.querySelector('.bpb-sun-calculator');
        assert.match(calculator.querySelector<HTMLElement>('.bpb-sun-calculator__when')!.title, /Peakbagger ascent date/);
        assert.doesNotMatch(calculator.querySelector<HTMLElement>('.bpb-sun-calculator__when')!.title, /Recorded at selected GPX point/);
        assert.equal((calculator.querySelector('input[type="range"]') as HTMLInputElement).value, String(12 * 60));
        dom.window.close();
    });
});

test('GPX Sun stays unavailable for missing or year-only ascent dates and clears stale results on failure', async t => {
    for (const ascentDate of ['', '2026']) {
        await t.test(ascentDate ? 'year-only date' : 'missing date', async () => {
            const source = `<?xml version="1.0"?><gpx><trk><trkseg>
              <trkpt lat="47.1" lon="-121.1"><ele>100</ele></trkpt>
              <trkpt lat="47.2" lon="-121.2"><ele>110</ele></trkpt>
            </trkseg></trk></gpx>`;
            const { dom, chartConfig } = await loadElevationAnalyzer(source, { ascentDate });
            const { window: win } = dom;
            await waitFor(dom, () => chartConfig() !== null);
            win.document.querySelector('#bpb-gpx-analysis canvas').dispatchEvent(
                new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
            );
            const calculator = win.document.querySelector('.bpb-sun-calculator');
            assert.equal((calculator.querySelector('button') as HTMLButtonElement).disabled, false,
                'the selected point failure remains openable so its cause is visible');
            assert.match(calculator.textContent, /No track or ascent date is available/);
            const button = calculator.querySelector<HTMLButtonElement>('.bpb-sun-calculator__toggle')!;
            if (button.getAttribute('aria-expanded') !== 'true') button.click();
            const shownTimes = [...calculator.querySelectorAll<HTMLElement>('.bpb-sun-calculator__header-event, .bpb-sun-calculator__event')]
                .filter(node => node.checkVisibility({ visibilityProperty: true }));
            assert.deepEqual(shownTimes, [], 'no sunrise or sunset is shown without a date');
            dom.window.close();
        });
    }
});

test('GPX analyzer selects coordinates by click and keyboard before copying them', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47.10000" lon="-121.10000"><ele>100</ele></trkpt>
      <trkpt lat="47.20000" lon="-121.20000"><ele>110</ele></trkpt>
      <trkpt lat="47.30000" lon="-121.30000"><ele>120</ele></trkpt>
    </trkseg></trk></gpx>`;
    const writes: string[] = [];
    const clipboard = { writeText: async (text: string) => { writes.push(text); } };
    const {
        dom, chartConfig, setActiveElements, updateModes, eventQueries,
    } = await loadElevationAnalyzer(source, { clipboard });
    const { window: win } = dom;

    await waitFor(dom, () => chartConfig() !== null);
    const canvas = win.document.querySelector('#bpb-gpx-analysis canvas');
    const copyButton = win.document.getElementById('bpb-gpx-copy-coordinates');
    const status = win.document.getElementById('bpb-gpx-coordinate-status');
    const points = chartConfig()!.data.datasets[0]!.data;
    assert.equal(points.length, 3, 'a chart below its display budget keeps every source point');

    assert.equal(canvas.tabIndex, 0);
    assert.equal(canvas.getAttribute('aria-describedby'), status.id);
    assert.equal(canvas.getAttribute('aria-keyshortcuts'), 'ArrowLeft ArrowRight');
    assert.equal(copyButton.disabled, true);

    setActiveElements([{ datasetIndex: 0, index: 0 }]);
    canvas.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    assert.equal(copyButton.disabled, false);
    assert.match(status.textContent,
        /^Selected point 1 of 3: 47\.10000, -121\.10000\. Distance: 0\.00 km\./);
    assert.match(status.textContent, /Elevation by Distance: 110 m/);
    assert.deepEqual(eventQueries[0], { mode: 'nearest', intersect: false, axis: 'xy' });
    assert.equal(chartConfig()!.data.datasets[0]!.pointRadius({ raw: points[0]! }), 5);
    assert.equal(chartConfig()!.data.datasets[0]!.pointRadius({ raw: points[1]! }), 0);
    assert.deepEqual(updateModes, ['none']);

    canvas.focus();
    canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    assert.match(status.textContent, /^Selected point 2 of 3: 47\.20000, -121\.20000\./);
    canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    assert.match(status.textContent, /^Selected point 3 of 3: 47\.30000, -121\.30000\./);
    canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    assert.match(status.textContent, /^Selected point 2 of 3: 47\.20000, -121\.20000\./);
    canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    assert.match(status.textContent, /^Selected point 1 of 3: 47\.10000, -121\.10000\./);

    copyButton.click();
    await waitFor(dom, () => status.dataset.state === 'success');
    assert.deepEqual(writes, ['47.10000, -121.10000']);
    assert.equal(status.dataset.state, 'success');
    assert.equal(status.textContent, 'Copied: 47.10000, -121.10000');

    // Mobile browsers synthesize the same click activation after a tap. The
    // double-click shortcut also delegates to the shared selection/copy path.
    setActiveElements([{ datasetIndex: 0, index: 2 }]);
    canvas.dispatchEvent(new win.Event('click', { bubbles: true }));
    assert.match(status.textContent, /^Selected point 3 of 3: 47\.30000, -121\.30000\./);
    canvas.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true }));
    await waitFor(dom, () => writes.length === 2 && status.dataset.state === 'success');
    assert.deepEqual(writes, [
        '47.10000, -121.10000',
        '47.30000, -121.30000',
    ]);

    dom.window.close();
});

test('GPX analyzer moves the route scrubber with keyboard selection', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47.10000" lon="-121.10000"><ele>100</ele></trkpt>
      <trkpt lat="47.20000" lon="-121.20000"><ele>110</ele></trkpt>
      <trkpt lat="47.30000" lon="-121.30000"><ele>120</ele></trkpt>
    </trkseg></trk></gpx>`;
    const {
        dom, chartConfig, markerMoves, markerStyles, replaceMap,
    } = await loadElevationAnalyzer(source, { withMap: true, ascentDate: 'Jul 4, 2026' });
    const { window: win } = dom;

    await waitFor(dom, () => chartConfig() !== null);
    const canvas = win.document.querySelector('#bpb-gpx-analysis canvas');
    canvas.focus();
    canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    const sunSummary = win.document.querySelector('.bpb-sun-calculator__summary').textContent;
    assert.match(sunSummary, /°/, 'the selected point has a calculated Sun reading before replacement');

    assert.deepEqual(markerMoves, [
        [47.1, -121.1],
        [47.2, -121.2],
        [47.3, -121.3],
    ], 'the map marker follows the same points selected on the chart');

    chartConfig()!.options.onHover({}, []);
    canvas.dispatchEvent(new win.MouseEvent('mouseleave'));
    assert.equal(markerStyles.at(-1)!.opacity, 1);
    assert.equal(markerStyles.at(-1)!.fillOpacity, 1,
        'ending a hover restores the persistent keyboard selection');

    const movesBeforeReplace = markerMoves.length;
    replaceMap!();
    await waitFor(dom, () => markerMoves.length > movesBeforeReplace);
    assert.deepEqual(markerMoves.at(-1), [47.3, -121.3],
        'replacing the native map replays the persistent selection');
    assert.equal(win.document.querySelector('.bpb-sun-calculator button').disabled, false);
    assert.equal(win.document.querySelector('.bpb-sun-calculator__summary').textContent, sunSummary,
        'an iframe identity replacement replays the persistent Sun selection');

    dom.window.close();
});

test('GPX analyzer keyboard traversal follows chronological time-series order', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47.30000" lon="-121.30000"><ele>120</ele><time>2026-01-01T12:02:00Z</time></trkpt>
      <trkpt lat="47.10000" lon="-121.10000"><ele>100</ele><time>2026-01-01T12:00:00Z</time></trkpt>
      <trkpt lat="47.20000" lon="-121.20000"><ele>110</ele><time>2026-01-01T12:01:00Z</time></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, chartConfig, markerMoves, markerStyles } = await loadElevationAnalyzer(source, {
        withMap: true,
        settings: { chartDefaultSeries: 'time' },
    });
    const { window: win } = dom;

    await waitFor(dom, () => chartConfig() !== null);
    const canvas = win.document.querySelector('#bpb-gpx-analysis canvas');
    const status = win.document.getElementById('bpb-gpx-coordinate-status');
    canvas.focus();
    canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    canvas.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));

    assert.deepEqual(markerMoves, [
        [47.1, -121.1],
        [47.2, -121.2],
    ], 'time-only traversal starts at the earliest timestamp rather than route order');
    assert.match(status.textContent,
        /^Selected point 2 of 3: 47\.20000, -121\.20000\./);
    assert.match(status.textContent, /Elevation by Time: 110 m/);
    assert.match(status.textContent, /Time: /);
    assert.equal(markerStyles.at(-1)!.fillColor, '#0055FF',
        'the route marker retains the time-series identity');

    dom.window.close();
});

test('GPX analyzer exposes a selected-text fallback when clipboard copy fails', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47.12345" lon="-121.54321"><ele>100</ele></trkpt>
      <trkpt lat="47.22345" lon="-121.64321"><ele>110</ele></trkpt>
    </trkseg></trk></gpx>`;
    const clipboard = {
        writeText: async () => { throw new Error('permission denied'); },
    };
    const { dom, chartConfig, setActiveElements } = await loadElevationAnalyzer(source, { clipboard });
    const { window: win } = dom;

    await waitFor(dom, () => chartConfig() !== null);
    const canvas = win.document.querySelector('#bpb-gpx-analysis canvas');
    const copyButton = win.document.getElementById('bpb-gpx-copy-coordinates');
    const fallback = win.document.querySelector('.bpb-gpx-coordinate-fallback') as unknown as HTMLInputElement;
    const status = win.document.getElementById('bpb-gpx-coordinate-status');

    setActiveElements([{ datasetIndex: 0, index: 0 }]);
    canvas.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    copyButton.click();

    await waitFor(dom, () => fallback.hidden === false);
    assert.equal(fallback.value, '47.12345, -121.54321');
    assert.equal(win.document.activeElement, fallback);
    assert.equal(fallback.selectionStart, 0);
    assert.equal(fallback.selectionEnd, fallback.value.length);
    assert.equal(status.dataset.state, 'error');
    assert.equal(status.textContent,
        'Copy unavailable. The coordinates are selected; press Ctrl/Cmd+C.');

    dom.window.close();
});

test('GPX analyzer coordinate focus styles use readable light and dark theme tokens', async () => {
    const source = `<?xml version="1.0"?><gpx><trk><trkseg>
      <trkpt lat="47.1" lon="-121.1"><ele>100</ele></trkpt>
      <trkpt lat="47.2" lon="-121.2"><ele>110</ele></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, chartConfig } = await loadElevationAnalyzer(source, { theme: 'dark' });

    await waitFor(dom, () => chartConfig() !== null);
    const analysis = dom.window.document.getElementById('bpb-gpx-analysis');
    const css = dom.window.document.getElementById('bpb-gpx-panel-style').textContent;
    assert.equal(analysis.dataset.theme, 'dark');
    assert.match(css, /--bpb-gpx-accent: #1f5597;/);
    assert.match(css, /#bpb-gpx-analysis\[data-theme="dark"\][\s\S]*--bpb-gpx-accent: #7ab6ff;/);
    assert.match(css, /\.bpb-gpx-copy-coordinates:focus-visible,[\s\S]*\.bpb-gpx-chart-legend button:focus-visible,[\s\S]*canvas:focus-visible,[\s\S]*outline: 3px solid var\(--bpb-gpx-accent\)/);
    assert.match(css, /#bpb-gpx-units:focus-visible,[\s\S]*outline: 3px solid var\(--bpb-gpx-accent\)/);
    assert.match(css, /#bpb-route-explorer\s*\{[\s\S]*display:\s*flex;[\s\S]*flex-wrap:\s*wrap/);
    assert.match(css, /#bpb-route-explorer > #bpb-gpx-analysis\s*\{[\s\S]*flex:\s*1 1 400px/);
    assert.match(css, /container:\s*bpb-route-analysis \/ inline-size/);
    assert.doesNotMatch(css, /bpb-sun-calculator__/,
        'the Sun & Moon card sizes itself; the split view must not override its layout');
    assert.match(css, /#bpb-route-explorer\[data-layout="side"\] > \.bpb-route-explorer__map-column\s*\{[\s\S]*position:\s*sticky/);
    assert.match(css, /#bpb-map-resize-handle\s*\{[\s\S]*background:\s*transparent !important;[\s\S]*outline:\s*none !important/);
    assert.match(css, /#bpb-map-resize-handle \.bpb-map-resize-grip\s*\{[\s\S]*opacity:\s*0\.58/);
    assert.match(css, /#bpb-map-resize-handle:focus-visible \.bpb-map-resize-grip\s*\{[\s\S]*outline:\s*2px solid Highlight/);

    dom.window.close();
});

test('healthy GPX includes the source point count on the existing metrics note', async () => {
    const { dom, chartConfig } = await loadElevationAnalyzer(gpx);
    await waitFor(dom, () => chartConfig() !== null);
    const note = dom.window.document.querySelector('.bpb-gpx-metric-note');
    assert.match(note.textContent, /^Adjusted GPX metrics.* · 4 points$/);
    assert.equal((note.querySelector('.bpb-gpx-point-count') as HTMLElement).title, 'Track points in the source GPX');
    assert.equal(note.querySelector('br'), null);
    assert.equal((note.querySelector('.bpb-gpx-metric-note-text') as HTMLElement).title,
        note.querySelector('.bpb-gpx-metric-note-text')!.textContent);
    dom.window.close();
});

test('compact timing keeps clocks, leg durations and mountain timezone together', async () => {
    const { dom, chartConfig } = await loadElevationAnalyzer(gpx);
    await waitFor(dom, () => chartConfig() !== null);
    const timing = dom.window.document.querySelector('.bpb-gpx-timing');
    assert.deepEqual(Array.from(timing.children, item => item.textContent), [
        'Start time: 05:00 AM',
        'Summit time: 06:00 AM (1h 0m up)',
        'Back to car: 06:30 AM (0h 30m back)',
        'Mountain time (PDT)',
    ]);
    assert.equal((timing.querySelector('.bpb-gpx-timezone') as HTMLElement).title, 'Times in the mountain’s local time');
    dom.window.close();
});

test('a GPX with local time saved as UTC offers one undoable reading and never applies it alone', async () => {
    const { dom, chartConfig, setActiveElements, postedMessages } = await loadElevationAnalyzer(localAsUtcGpx, { ascentDate: 'Feb 20, 2021' });
    try {
        await waitFor(dom, () => chartConfig() !== null);
        const { window: win } = dom, doc = win.document;
        const notice = doc.querySelector('.bpb-gpx-clock-notice') as HTMLElement;
        const [recordedButton, localButton] = [...notice.querySelectorAll('button')] as [HTMLButtonElement, HTMLButtonElement];
        const pressed = () => [recordedButton, localButton].map(button => button.getAttribute('aria-pressed'));
        const timing = () => Array.from(doc.querySelector('.bpb-gpx-timing').children, item => item.textContent);
        const latest = () => postedMessages.filter(message => message.type === 'bpb:gpx-time-cursor').at(-1);
        const sun = () => doc.querySelector('.bpb-sun-calculator__summary')!.textContent!;
        const recorded = [
            'Start time: 12:18 AM', 'Summit time: 03:06 AM (2h 48m up)',
            'Back to car: 08:51 AM (5h 45m back)', 'Mountain time (PST)',
        ];
        assert.equal(notice.hidden, false);
        assert.deepEqual(timing(), recorded);
        assert.equal(notice.querySelector('p')!.textContent, 'The uploaded GPX may have the wrong time zone. '
            + 'It may label local time as UTC. Choose the start time that fits this trip.');
        assert.deepEqual([recordedButton.textContent, localButton.textContent], ['As recorded 12:18 AM', 'As local time 08:18 AM']);
        assert.deepEqual(pressed(), ['true', 'false']);
        assert.ok(doc.querySelector('#bpb-gpx-analysis canvas').compareDocumentPosition(notice) & win.Node.DOCUMENT_POSITION_FOLLOWING,
            'the notice sits below the chart');
        assert.match(sun(), /below horizon/);

        canvasClick(win, setActiveElements);
        const startMs = Date.parse('2021-02-20T08:18:00Z');
        await waitFor(dom, () => latest()?.selectionTime === startMs);
        const place = () => [notice, recordedButton, localButton].map(element => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return [x, y, width, height].map(Math.round);
        });
        localButton.focus();
        const placed = place();
        localButton.click();
        assert.deepEqual(place(), placed, 'applying must not move or resize the notice or its button');
        assert.deepEqual(timing(), [
            'Start time: 08:18 AM', 'Summit time: 11:06 AM (2h 48m up)',
            'Back to car: 04:51 PM (5h 45m back)', 'Mountain time (PST)',
        ]);
        assert.deepEqual(pressed(), ['false', 'true']);
        assert.equal(doc.activeElement, localButton, 'the choice keeps keyboard focus');
        assert.match(sun(), /above horizon/);
        assert.match(doc.getElementById('bpb-gpx-coordinate-status').textContent, /Time: 08:18 AM/);
        await waitFor(dom, () => latest()?.selectionTime === startMs + 8 * 3_600_000);
        const summitMs = Date.parse('2021-02-20T11:06:00Z');
        const summit = chartConfig()!.data.datasets[0]!.data.findIndex(point => point._raw?.ms === summitMs);
        assert.ok(summit > 0, 'chart data keeps the recorded instants');
        chartConfig()!.options.onHover(null, [{ datasetIndex: 0, index: summit }]);
        await waitFor(dom, () => latest()?.hoverTime === summitMs + 8 * 3_600_000);

        recordedButton.click();
        assert.deepEqual(timing(), recorded);
        assert.deepEqual(place(), placed, 'going back must not move or resize the notice or its buttons');
        assert.deepEqual(pressed(), ['true', 'false']);
        assert.match(sun(), /below horizon/);
        await waitFor(dom, () => latest()?.selectionTime === startMs);
    } finally { dom.window.close(); }
});

test('reading a GPX as local time removes a false overnight day and camp', async () => {
    const source = `<gpx><trk><trkseg>
      <trkpt lat="35.36000" lon="138.73000"><ele>1000</ele><time>2026-11-10T08:00:00Z</time></trkpt>
      <trkpt lat="35.37000" lon="138.74000"><ele>1800</ele><time>2026-11-10T14:00:00Z</time></trkpt>
      <trkpt lat="35.36100" lon="138.73100"><ele>1000</ele><time>2026-11-10T16:00:00Z</time></trkpt>
    </trkseg></trk></gpx>`;
    const { dom, chartConfig } = await loadElevationAnalyzer(source);
    try {
        await waitFor(dom, () => chartConfig() !== null);
        const doc = dom.window.document, text = () => doc.querySelector('.bpb-gpx-substats').textContent;
        assert.match(text(), /Back to car: Day 2 01:00 AM/);
        assert.match(text(), /Possible Camping: Day 1/);
        const local = doc.querySelector('[data-reading="local"]'), top = () => Math.round(local.getBoundingClientRect().y);
        const before = top();
        local.click();
        assert.match(text(), /Start time: 08:00 AM.*Back to car: 04:00 PM/);
        assert.doesNotMatch(text(), /Day \d|Possible Camping/);
        assert.equal(top(), before, 'losing the camping line must not pull the choice from under the pointer');
        doc.querySelector('[data-reading="recorded"]').click();
        assert.match(text(), /Possible Camping: Day 1/);
        assert.equal(top(), before);
    } finally { dom.window.close(); }
});

test('a chosen local reading and the way back survive segment-view switches', async () => {
    const { dom, chartConfig } = await loadElevationAnalyzer(localAsUtcWithStrayPointGpx);
    try {
        await waitFor(dom, () => chartConfig() !== null);
        const doc = dom.window.document;
        const notice = doc.querySelector('.bpb-gpx-clock-notice');
        const local = doc.querySelector('[data-reading="local"]'), asRecorded = doc.querySelector('[data-reading="recorded"]');
        const view = doc.querySelector('.bpb-gpx-segment-view');
        const times = () => doc.querySelector('.bpb-gpx-timing').textContent;
        local.click();
        assert.match(times(), /Start time: 08:18 AM.*Back to car: 04:51 PM/);
        view.click();
        assert.equal(view.textContent, 'Use interpreted view');
        assert.match(times(), /Back to car: Day 3 04:51 PM/, 'the source view keeps the chosen reading');
        assert.equal(notice.hidden, false);
        assert.equal(local.getAttribute('aria-pressed'), 'true');
        view.click();
        assert.match(times(), /Start time: 08:18 AM/);
        view.click();
        asRecorded.click();
        assert.match(times(), /Back to car: Day 4 08:51 AM/, 'the recorded reading returns from the source view');
        view.click();
        assert.match(times(), /Start time: 12:18 AM/);
        assert.equal(asRecorded.getAttribute('aria-pressed'), 'true');
    } finally { dom.window.close(); }
});

test('a plausible daytime GPX shows no time zone notice', async () => {
    const { dom, chartConfig } = await loadElevationAnalyzer(gpx);
    try {
        await waitFor(dom, () => chartConfig() !== null);
        const notice = dom.window.document.querySelector('.bpb-gpx-clock-notice');
        assert.equal(dom.window.getComputedStyle(notice).display, 'none');
    } finally { dom.window.close(); }
});

test('source point count includes excluded coordinates and uses singular for one point', async () => {
    for (const [points, expected] of [
        ['<trkpt lat="47" lon="-121"><ele>100</ele></trkpt>', '1 point'],
        ['<trkpt lat="47" lon="-121"><ele>100</ele></trkpt><trkpt lat="bad" lon="-121"><ele>110</ele></trkpt>', '2 points'],
    ] as const) {
        const { dom, chartConfig } = await loadElevationAnalyzer(`<gpx><trk><trkseg>${points}</trkseg></trk></gpx>`);
        await waitFor(dom, () => chartConfig() !== null);
        assert.equal(dom.window.document.querySelector('.bpb-gpx-point-count').textContent, ` · ${expected}`);
        dom.window.close();
    }
});

test('suspect segments are reversible across metrics, source identities, overlays and terrain', async () => {
    const source = segmentsGpx(suspectSegments());
    const { dom, chartConfig, setActiveElements, polylineCalls, postedMessages } =
        await loadElevationAnalyzer(source, { withMap: true, settings: { enable3dMap: true } });
    const { window: win } = dom;
    const doc = win.document;
    try {
        await waitFor(dom, () => chartConfig() !== null && polylineCalls.length > 0);
        const panel = doc.querySelector('#bpb-gpx-analysis');
        const stats = panel.querySelector('.bpb-gpx-stats') as HTMLElement;
        const disclosure = panel.querySelector('.bpb-gpx-segment-disclosure') as HTMLButtonElement;
        const details = panel.querySelector('#bpb-gpx-segment-details') as HTMLElement;
        const toggle = details.querySelector('button') as HTMLButtonElement;
        const canvas = panel.querySelector('canvas') as HTMLCanvasElement;
        assert.match(stats.textContent!, /Time: 12h 32m/);
        assert.equal(disclosure.textContent, '2 segments excluded ▾');
        assert.match(panel.querySelector('.bpb-gpx-point-count')!.textContent!, /113 points/);
        assert.equal(details.hidden, true);
        disclosure.click();
        assert.equal(disclosure.getAttribute('aria-expanded'), 'true');
        assert.equal(details.hidden, false);
        assert.match(details.textContent!, /56 points used; 57 points excluded/);
        assert.match(details.textContent!, /GPX download and files sent to map providers are unchanged/);
        assert.equal(polylineCalls.at(-1)!.latLngs.length, 56);
        doc.querySelector('#bpb-terrain-toggle').click();
        assert.equal(postedMessages.filter(m => m.type === 'init').at(-1)!.routeSegments!.length, 1);
        const selectId = (id: string) => {
            const index = chartConfig()!.data.datasets[0]!.data.findIndex(p => p._raw?.sourcePointId === id);
            assert.ok(index >= 0, `missing source point ${id}`);
            setActiveElements([{ datasetIndex: 0, index }]);
            canvas.dispatchEvent(new win.MouseEvent('click'));
        };
        selectId('1:20');
        toggle.click();
        assert.match(stats.textContent!, /Time: 68h 28m/);
        assert.match(canvas.getAttribute('aria-label')!, /46.01000/);
        assert.match(details.textContent!, /113 points used; 0 points excluded/);
        assert.equal(postedMessages.filter(m => m.type === 'init').at(-1)!.routeSegments!.length, 2);
        assert.doesNotMatch(panel.querySelector('.bpb-gpx-substats')!.textContent!, /Possible Camping/);
        assert.equal(toggle.textContent, 'Use interpreted view');
        selectId('2:20');
        toggle.click();
        assert.match(stats.textContent!, /Time: 12h 32m/);
        assert.equal((panel.querySelector('.bpb-gpx-coordinate-controls button') as HTMLButtonElement).disabled, true);
        assert.match(panel.querySelector('.bpb-gpx-hint')!.textContent!, /selected point is excluded/);
        assert.match(panel.querySelector('.bpb-sun-calculator')!.textContent!, /Trailhead/);
        assert.equal(postedMessages.filter(m => m.type === 'init').at(-1)!.routeSegments!.length, 1);
        win.dispatchEvent(new win.MessageEvent('message', { source: win as unknown as Window, origin: win.location.origin,
            data: bridgeSnapshot(win, { units: 'imperial', theme: 'dark', enable3dMap: true }) }));
        await waitFor(dom, () => /miles/.test(stats.textContent!));
        assert.match(panel.querySelector('.bpb-gpx-hint')!.textContent!, /selected point is excluded/,
            'rebuilding the chart must preserve why its selection was cleared');
        selectId('1:20');
        assert.match(panel.querySelector('.bpb-gpx-hint')!.textContent!, /Selected point/);
        assert.equal((panel.querySelector('.bpb-gpx-coordinate-controls button') as HTMLButtonElement).disabled, false);
        toggle.click();
        selectId('2:20');
        toggle.click();
        assert.match(panel.querySelector('.bpb-gpx-hint')!.textContent!, /selected point is excluded/);
        toggle.click();
        assert.doesNotMatch(panel.querySelector('.bpb-gpx-hint')!.textContent!, /excluded/,
            'a new analysis view must clear the prior exclusion explanation');
        toggle.click();
        for (let i = 0; i < 4; i++) toggle.click();
        assert.match(details.textContent!, /56 points used; 57 points excluded/);
        assert.equal(doc.querySelectorAll('.bpb-gpx-segment-disclosure').length, 1);
        assert.equal(doc.querySelector('a').href, 'https://www.peakbagger.com/demo.gpx');
        assert.equal(source, segmentsGpx(suspectSegments()));
        win.dispatchEvent(new win.MessageEvent('message', { source: win as unknown as Window, origin: win.location.origin,
            data: bridgeSnapshot(win, { units: 'imperial', theme: 'dark', enable3dMap: true }) }));
        await waitFor(dom, () => /miles/.test(stats.textContent!));
        assert.match(stats.textContent!, /Time: 12h 32m/);
        assert.match(panel.querySelector('.bpb-gpx-point-count')!.textContent!, /113 points/);
    } finally { dom.window.close(); }
});

test('warning-only segment disclosure never claims to exclude source points', async () => {
    const segments = suspectSegments().slice(1);
    segments.push(structuredClone(segments[0]!));
    const { dom, chartConfig } = await loadElevationAnalyzer(segmentsGpx(segments));
    try {
        await waitFor(dom, () => chartConfig() !== null);
        const doc = dom.window.document;
        assert.match(doc.querySelector('.bpb-gpx-segment-disclosure').textContent, /1 segment to review/);
        assert.match(doc.querySelector('#bpb-gpx-segment-details').textContent, /168 points used/);
        const sourceView = doc.querySelector('.bpb-gpx-segment-view');
        assert.equal(sourceView.hidden, true);
        doc.querySelector('.bpb-gpx-segment-disclosure').click();
        assert.equal(doc.querySelector('#bpb-gpx-segment-details').hidden, false);
        assert.equal(dom.window.getComputedStyle(sourceView).display, 'none',
            'warning-only disclosure must not render an inert source-view button');
    } finally { dom.window.close(); }
});
