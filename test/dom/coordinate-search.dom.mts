/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Coordinate search across both shipped bundles on the Peakbagger Peak
// fixture (which carries the page's ASP.NET Form1): dist/content/map-layers.js
// owns the map side and the slot; dist/content/coordinate-search.js mounts the
// Svelte view. The embedded MasterMap is a Leaflet stub that projects like
// Leaflet. The DOM tier evaluates both bundles in one world, so this proves
// behavior and geometry, not the real MAIN/isolated split (verify -- chrome).

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { defineDomSuite, type DomContext } from '../../scripts/dom-tier.mts';

const rawRainierHtml = await readFile(new URL('../fixtures/pages/peak-rainier.html', import.meta.url), 'utf8');
const PEAK_PAGE_HTML = rawRainierHtml
    .replace(/background-image\s*:\s*url\([^)]*\)\s*;?/gi, '')
    .replace(/<link\b[^>]*rel=["']shortcut icon["'][^>]*>/gi, '')
    .replace(/<img\b[^>]*>/gi, '<span></span>')
    .replace('</head>', '<link rel="stylesheet" href="/dist/css/map-layers.css"><link rel="stylesheet" href="/dist/css/experimental-mark.css"><link rel="stylesheet" href="/dist/css/coordinate-search.css"></head>');

const MASTER_MAP_HTML = `<!doctype html><html><head><link rel="stylesheet" href="/dist/css/map-layers.css"><link rel="stylesheet" href="/dist/css/experimental-mark.css">
<style>html,body{margin:0;height:100%}#map{position:relative;width:100%;height:100%;overflow:hidden}.leaflet-marker-icon{position:absolute}</style></head>
<body><div id="map"></div><script src="/map/leaflet-stub.js"></script></body></html>`;

// Only what the map owner and the search target call. 256 px Web Mercator.
const LEAFLET_STUB = `(() => {
    const container = document.getElementById('map');
    const events = new Map(), panes = new Map(), markers = new Set();
    let view = { zoom: 14, center: { lat: 46.851731, lng: -121.760395 } };
    const arr = v => Array.isArray(v) ? v : [v.lat, v.lng];
    const size = () => ({ x: container.clientWidth, y: container.clientHeight });
    const project = (v, z) => { const [lat, lng] = arr(v), s = 256 * 2 ** z, sin = Math.sin(lat * Math.PI / 180);
        return { x: (lng + 180) / 360 * s, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s }; };
    const unproject = (p, z) => { const [x, y] = Array.isArray(p) ? p : [p.x, p.y], s = 256 * 2 ** z, n = Math.PI - 2 * Math.PI * y / s;
        return { lat: 180 / Math.PI * Math.atan(Math.sinh(n)), lng: x / s * 360 - 180 }; };
    const fire = (type, event = {}) => { for (const h of [...(events.get(type) || [])]) h(event); };
    const toPoint = v => { const p = project(v, view.zoom), c = project(view.center, view.zoom), s = size(); return { x: p.x - c.x + s.x / 2, y: p.y - c.y + s.y / 2 }; };
    const place = () => { for (const m of markers) { const p = toPoint(m.latlng); m.el.style.left = (p.x - 11) + 'px'; m.el.style.top = (p.y - 11) + 'px'; } };
    const move = next => { window.__bpbMoves.push(next.zoom); fire('movestart'); view = next; place(); setTimeout(() => { place(); fire('moveend'); }, 40); };
    const boundsZoom = (b, pad) => { const s = size(); for (let z = 19; z >= 0; z--) { const a = project(b[0], z), c = project(b[1], z);
        if (Math.abs(a.x - c.x) <= s.x - pad[0] && Math.abs(a.y - c.y) <= s.y - pad[1]) return z; } return 0; };
    const fit = (b, o) => { const tl = o.paddingTopLeft, br = o.paddingBottomRight, z = Math.min(boundsZoom(b, [tl[0] + br[0], tl[1] + br[1]]), o.maxZoom);
        const a = project(b[0], z), c = project(b[1], z); move({ zoom: z, center: unproject({ x: (a.x + c.x) / 2 + (br[0] - tl[0]) / 2, y: (a.y + c.y) / 2 + (br[1] - tl[1]) / 2 }, z) }); };
    window.__bpbMoves = [];
    const map = {
        getContainer: () => container, getZoom: () => view.zoom, getCenter: () => view.center, getSize: size,
        getBounds() { const s = size(), nw = unproject({ x: project(view.center, view.zoom).x - s.x / 2, y: project(view.center, view.zoom).y - s.y / 2 }, view.zoom),
            se = unproject({ x: project(view.center, view.zoom).x + s.x / 2, y: project(view.center, view.zoom).y + s.y / 2 }, view.zoom);
            return { getWest: () => nw.lng, getNorth: () => nw.lat, getEast: () => se.lng, getSouth: () => se.lat }; },
        eachLayer() {}, removeLayer() {}, stop() {}, project, unproject, latLngToContainerPoint: toPoint,
        getBoundsZoom: (b, _inside, pad) => boundsZoom(b, pad), flyToBounds: fit, fitBounds: fit,
        flyTo: (c, z) => { const [lat, lng] = arr(c); move({ zoom: z, center: { lat, lng } }); },
        setView: (c, z) => { const [lat, lng] = arr(c); move({ zoom: z, center: { lat, lng } }); },
        panBy([dx, dy]) { const c = project(view.center, view.zoom); move({ zoom: view.zoom, center: unproject({ x: c.x + dx, y: c.y + dy }, view.zoom) }); },
        getPane: name => panes.get(name) || (name === 'overlayPane' || name === 'markerPane' ? container : undefined),
        createPane(name) { const pane = document.createElement('div'); pane.className = 'leaflet-pane'; pane.dataset.pane = name; container.append(pane); panes.set(name, pane); return pane; },
        on(type, h) { if (!events.has(type)) events.set(type, new Set()); events.get(type).add(h); },
        off(type, h) { events.get(type)?.delete(h); },
    };
    window.L = {
        GridLayer: { extend: () => class { constructor() {} on() { return this; } addTo() { return this; } setOpacity() { return this; } remove() {} } },
        divIcon: options => options, latLngBounds: (a, b) => [a, b], layerGroup: () => ({ addTo() { return this; }, clearLayers() {}, remove() {} }),
        marker(latlng, options = {}) {
            const handlers = new Map(), el = document.createElement('div');
            el.className = 'leaflet-marker-icon ' + (options.icon?.className || ''); el.innerHTML = options.icon?.html || '';
            el.style.width = el.style.height = '22px'; el.addEventListener('click', () => handlers.get('click')?.());
            const marker = { latlng, el, addTo(m) { (m.getPane(options.pane) || container).append(el); markers.add(marker); place(); return api; } };
            const api = { addTo: marker.addTo, remove() { el.remove(); markers.delete(marker); }, on(type, h) { handlers.set(type, h); return api; }, bindPopup() { return api; } };
            return api;
        },
    };
    window.mapsPlaceholder = map;
})();`;

const RAINIER = { lat: 46.851731, lon: -121.760395 };

const openPeakPage = async (context: DomContext) => {
    const { page } = context;
    await context.route('/peak.aspx', PEAK_PAGE_HTML);
    await context.route('/map/MasterMap.aspx', MASTER_MAP_HTML);
    await context.route('/map/leaflet-stub.js', LEAFLET_STUB, 'text/javascript');
    // The location menu may read terrain elevation; answer without the network.
    await page.route('https://tiles.mapterhorn.com/**', route => route.fulfill({ status: 404, body: '' }));
    await context.open('/peak.aspx?pid=2296');
    await page.waitForFunction(() => {
        const frame = document.getElementById('Gmap') as HTMLIFrameElement | null;
        return Boolean((frame?.contentWindow as unknown as { mapsPlaceholder?: unknown } | null)?.mapsPlaceholder);
    });
    await context.inject('content/map-layers.js', 'content/coordinate-search.js');
    // The isolated bridge's saved preferences release the Overlays row.
    await page.evaluate(() => window.postMessage({ __bpbMapLayers: true, dir: 'toPage', type: 'preferences', preferences: {}, snotel: false }, location.origin));
    // The row shows only while the map is on screen.
    await page.evaluate(() => document.getElementById('Gmap')!.scrollIntoView({ block: 'center' }));
    await page.locator('.bpb-map-layers:not([hidden]) [data-bpb-search-trigger]').waitFor();
    await page.evaluate(() => { (window as unknown as { __bpbAlive: number }).__bpbAlive = 1; });
};

const geometry = (context: DomContext) => context.page.evaluate(() => {
    const box = (selector: string) => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const { left, top, width, height } = node.getBoundingClientRect();
        return [left, top, width, height].map(value => Math.round(value * 10) / 10);
    };
    return { trigger: box('[data-bpb-search-trigger]'), overlays: box('.bpb-layers-trigger'), input: box('.bpb-search-input'), go: box('.bpb-search-go'),
        panel: box('.bpb-search-panel'), scroll: Math.round(window.scrollY) };
});
const frameDoc = 'document.getElementById("Gmap").contentDocument';

export default defineDomSuite({
    name: 'coordinate search',
    cases: [
        {
            name: 'searches from the Overlays row without posting Form1, keeps its layout, pins, frames and clears',
            viewport: { width: 1280, height: 900 },
            async run(context) {
                const { page } = context;
                await openPeakPage(context);
                const click = (selector: string) => page.click(selector).catch((error: Error) => { throw new Error(`${selector}: ${error.message.split('\n').slice(0, 8).join(' ')}`); });

                const structure = await page.evaluate(() => {
                    const slot = document.querySelector<HTMLElement>('.bpb-map-layers > .bpb-map-tools[data-bpb-slot="coordinate-search"]')!;
                    const input = slot.querySelector<HTMLInputElement>('.bpb-search-input')!;
                    const trigger = slot.querySelector<HTMLButtonElement>('[data-bpb-search-trigger]')!;
                    return { previous: slot.previousElementSibling?.className, inForm: Boolean(slot.closest('form')), formAttr: input.getAttribute('form'), form: input.form,
                        label: trigger.getAttribute('aria-label'), expanded: trigger.getAttribute('aria-expanded'), hasForm1: Boolean(document.getElementById('Form1')),
                        panelHidden: slot.querySelector<HTMLElement>('.bpb-search-panel')!.hidden };
                });
                assert.deepEqual(structure, { previous: 'bpb-layers-trigger', inForm: false, formAttr: '', form: null, label: 'Go to coordinates', expanded: 'false', hasForm1: true, panelHidden: true });
                const row = await geometry(context);
                assert.equal(row.trigger![1], row.overlays![1], 'search trigger shares the Overlays row');
                assert.ok(row.trigger![0] >= row.overlays![0] + row.overlays![2] + 7.5, 'search trigger sits after Overlays with its gap');

                // A page script's go is ignored even while the window has user
                // activation from a real click elsewhere on the page.
                await page.mouse.click(5, 5);
                const spoofed = await page.evaluate(() => new Promise<boolean>(resolve => {
                    const reply = (event: MessageEvent) => {
                        if (event.data?.__bpbMapSearch !== true || event.data.dir !== 'toCS') return;
                        window.removeEventListener('message', reply);
                        resolve(event.data.pinned === true);
                    };
                    window.addEventListener('message', reply);
                    const active = navigator.userActivation?.isActive === true;
                    window.postMessage({ __bpbMapSearch: true, dir: 'toPage', type: 'go', latitude: 46.86, longitude: -121.75, requestId: 99 }, location.origin);
                    // Messages are ordered: the hello's reply follows the go's handling.
                    window.postMessage({ __bpbMapSearch: true, dir: 'toPage', type: 'hello' }, location.origin);
                    if (!active) resolve(true);
                }));
                assert.equal(spoofed, false, 'a forged go must not place a pin (and the window must have had activation)');
                assert.equal(await page.evaluate(`${frameDoc}.querySelectorAll('.bpb-search-pin').length`), 0);

                // Open: the input takes focus; Overlays and search close each other.
                await click('[data-bpb-search-trigger]');
                await page.waitForFunction(() => document.activeElement?.classList.contains('bpb-search-input'));
                await click('.bpb-layers-trigger');
                await page.waitForFunction(() => document.querySelector<HTMLElement>('.bpb-search-panel')!.hidden);
                await click('[data-bpb-search-trigger]');
                await page.waitForFunction(() => document.querySelector<HTMLElement>('.bpb-layers-panel')!.hidden && !document.querySelector<HTMLElement>('.bpb-search-panel')!.hidden);
                const idle = await geometry(context);

                // Invalid: the reading explains, Enter does not post the page.
                await page.fill('.bpb-search-input', '46 51 121 45');
                await page.press('.bpb-search-input', 'Enter');
                const invalid = await page.evaluate(() => ({ hint: document.querySelector('.bpb-search-hint')!.textContent, aria: document.querySelector('.bpb-search-input')!.getAttribute('aria-invalid'),
                    live: document.querySelector('.bpb-search-live')!.textContent, alive: (window as unknown as { __bpbAlive?: number }).__bpbAlive, focus: document.activeElement?.className }));
                assert.equal(invalid.hint, 'Add N/S/E/W or ° to use degrees and minutes');
                assert.equal(invalid.aria, 'true');
                assert.equal(invalid.alive, 1, 'Enter must not submit the host ASP.NET form');
                assert.match(invalid.focus || '', /bpb-search-input/);
                await page.waitForFunction(() => document.querySelector('.bpb-search-live')!.textContent === 'Add N/S/E/W or ° to use degrees and minutes');
                const afterInvalid = await geometry(context);


                // Valid, ~5 km from the summit and off screen at zoom 14: frame both.
                await page.fill('.bpb-search-input', '46.8800, -121.7000');
                assert.equal(await page.textContent('.bpb-search-hint'), '46.88000° N, 121.70000° W');
                const afterValid = await geometry(context);
                await page.press('.bpb-search-input', 'Enter');
                await page.waitForFunction(() => /of the summit$/.test(document.querySelector('.bpb-search-summary')!.textContent || ''));
                const pinned = await page.evaluate(() => ({ summary: document.querySelector('.bpb-search-summary')!.textContent, clear: Boolean(document.querySelector('.bpb-search-clear')),
                    label: document.querySelector('[data-bpb-search-trigger]')!.getAttribute('aria-label'), alive: (window as unknown as { __bpbAlive?: number }).__bpbAlive }));
                assert.match(pinned.summary!, /^\d+(?:\.\d)? (?:mi|km) NE of the summit$/);
                assert.equal(pinned.clear, true);
                assert.equal(pinned.label, 'Go to coordinates, pin placed');
                assert.equal(pinned.alive, 1);
                // The move settles, then the location menu opens at the pin.
                await page.waitForFunction(() => !document.getElementById('bpb-peak-weather-menu')!.hidden);
                const view = await page.evaluate(`(() => {
                    const frame = document.getElementById('Gmap'), doc = frame.contentDocument, pin = doc.querySelector('.bpb-search-pin');
                    const pane = pin.parentElement, map = frame.contentWindow.mapsPlaceholder;
                    const point = map.latLngToContainerPoint([46.88, -121.70]), summit = map.latLngToContainerPoint([${RAINIER.lat}, ${RAINIER.lon}]), size = map.getSize();
                    return { pane: pane.dataset.pane, zIndex: pane.style.zIndex, zoom: map.getZoom(), moves: frame.contentWindow.__bpbMoves, point, summit, size };
                })()`) as { pane: string; zIndex: string; zoom: number; moves: number[]; point: { x: number; y: number }; summit: { x: number; y: number }; size: { x: number; y: number } };
                assert.equal(view.pane, 'bpbSearchPin');
                assert.equal(view.zIndex, '640');
                // Near pair: zoom out from 14 to the fit (the open panel narrows it), never to the far-point branch.
                assert.ok(view.zoom >= 9 && view.zoom < 14, `zoomed out to frame both: ${view.zoom}`);
                assert.deepEqual(view.moves, [view.zoom], 'one move, no corrective pan');
                for (const point of [view.point, view.summit]) {
                    assert.ok(point.x >= 24 && point.x <= view.size.x - 24 && point.y >= 24 && point.y <= view.size.y - 24, `framed: ${JSON.stringify(point)}`);
                }
                const afterPinned = await geometry(context);

                // Escape in the menu returns focus to the search trigger.
                await page.evaluate(() => document.getElementById('bpb-peak-weather-menu')!.focus());
                await page.keyboard.press('Escape');
                await page.waitForFunction(() => document.activeElement?.hasAttribute('data-bpb-search-trigger'));

                // The panel stayed open through Go and the menu. Clear pin removes
                // the pin from the map and keeps the query.
                assert.equal(await page.evaluate(() => document.querySelector<HTMLElement>('.bpb-search-panel')!.hidden), false);
                await click('.bpb-search-clear');
                await page.waitForFunction(() => !document.querySelector('.bpb-search-clear'));
                assert.equal(await page.evaluate(`${frameDoc}.querySelectorAll('.bpb-search-pin').length`), 0);
                assert.equal(await page.inputValue('.bpb-search-input'), '46.8800, -121.7000');
                const cleared = await geometry(context);

                for (const [state, measured] of Object.entries({ afterInvalid, afterValid, afterPinned, cleared })) {
                    for (const key of ['trigger', 'overlays', 'input', 'go', 'panel', 'scroll'] as const) {
                        assert.deepEqual(measured[key], idle[key], `${key} moved or resized in ${state}`);
                    }
                }

                // Escape closes the panel back to its trigger.
                await page.focus('.bpb-search-input');
                await page.keyboard.press('Escape');
                await page.waitForFunction(() => document.querySelector<HTMLElement>('.bpb-search-panel')!.hidden
                    && document.activeElement?.hasAttribute('data-bpb-search-trigger'));
            },
        },
    ],
});
