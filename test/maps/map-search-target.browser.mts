/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// MAIN-world side of coordinate search against a Leaflet stub with real Web
// Mercator projection, so each auto-zoom branch is measured, not assumed.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureDom } from '../helpers/fixture-dom.mts';
import { rect } from '../helpers/page-types.mts';
import { createMapSearchTarget, searchZoom, visibleInsets, type SearchBinding } from '../../src/maps/map-search-target.ts';
import { installMapLayers } from '../../src/maps/map-layers.ts';

type Handler = (event?: unknown) => void;
type LatLngInput = [number, number] | { lat: number; lng: number };
const SUMMIT = { lat: 46.8529, lon: -121.7604 };
const SIZE = { x: 800, y: 400 };
const MAP_BOX = { left: 20, top: 40 };

// A Leaflet map that projects like Leaflet: 256 px tiles, integer zoom snap.
function leafletStub(win: Window, { zoom = 14, center = { lat: SUMMIT.lat, lng: SUMMIT.lon }, sloppy = false } = {}) {
    const container = win.document.createElement('div');
    win.document.body.append(container);
    container.getBoundingClientRect = () => rect({ left: MAP_BOX.left, top: MAP_BOX.top, width: SIZE.x, height: SIZE.y, right: MAP_BOX.left + SIZE.x, bottom: MAP_BOX.top + SIZE.y });
    const events = new Map<string, Set<Handler>>(), panes = new Map<string, HTMLElement>();
    const markers: { latlng: [number, number]; options: Record<string, unknown>; removed: boolean; fire(type: string): void }[] = [];
    const calls: string[] = [];
    let view = { zoom, center };
    const toArray = (value: LatLngInput): [number, number] => Array.isArray(value) ? value : [value.lat, value.lng];
    const project = (value: LatLngInput, z: number) => {
        const [lat, lng] = toArray(value), scale = 256 * 2 ** z, sin = Math.sin(lat * Math.PI / 180);
        return { x: (lng + 180) / 360 * scale, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale };
    };
    const unproject = (point: { x: number; y: number } | [number, number], z: number) => {
        const [x, y] = Array.isArray(point) ? point : [point.x, point.y], scale = 256 * 2 ** z;
        const n = Math.PI - 2 * Math.PI * y / scale;
        return { lat: 180 / Math.PI * Math.atan(Math.sinh(n)), lng: x / scale * 360 - 180 };
    };
    const fire = (type: string, event: unknown = {}) => { for (const handler of [...events.get(type) || []]) handler(event); };
    // Like Leaflet: a new move or stop() ends a running one with a synchronous
    // moveend. The view jumps at once; moveend follows after a short flight.
    let async = true, flight: ReturnType<typeof setTimeout> | null = null;
    const stop = () => { if (flight === null) return; clearTimeout(flight); flight = null; fire('moveend'); };
    const move = (next: { zoom: number; center: { lat: number; lng: number } }, name: string) => {
        stop(); calls.push(name); fire('movestart'); view = next;
        if (async) flight = setTimeout(() => { flight = null; fire('moveend'); }, 20); else fire('moveend');
    };
    const boundsZoom = (bounds: [number, number][], padding: [number, number]) => {
        for (let z = 19; z >= 0; z--) {
            const a = project(bounds[0], z), b = project(bounds[1], z);
            if (Math.abs(a.x - b.x) <= SIZE.x - padding[0] && Math.abs(a.y - b.y) <= SIZE.y - padding[1]) return z;
        }
        return 0;
    };
    const fit = (bounds: [number, number][], options: { paddingTopLeft: [number, number]; paddingBottomRight: [number, number]; maxZoom: number }, name: string) => {
        const tl = sloppy ? [0, 0] : options.paddingTopLeft, br = sloppy ? [0, 0] : options.paddingBottomRight;
        const z = Math.min(boundsZoom(bounds, [tl[0] + br[0], tl[1] + br[1]]), options.maxZoom);
        const a = project(bounds[0], z), b = project(bounds[1], z);
        const middle = { x: (a.x + b.x) / 2 + (br[0] - tl[0]) / 2, y: (a.y + b.y) / 2 + (br[1] - tl[1]) / 2 };
        move({ zoom: z, center: unproject(middle, z) }, name);
    };
    const map = {
        getContainer: () => container, getZoom: () => view.zoom, getSize: () => SIZE, getCenter: () => view.center,
        project, unproject,
        latLngToContainerPoint(value: LatLngInput) {
            const point = project(value, view.zoom), middle = project(view.center, view.zoom);
            return { x: point.x - middle.x + SIZE.x / 2, y: point.y - middle.y + SIZE.y / 2 };
        },
        getBoundsZoom: (bounds: [number, number][], _inside: boolean, padding: [number, number]) => boundsZoom(bounds, padding),
        flyToBounds: (bounds: [number, number][], options: Parameters<typeof fit>[1]) => fit(bounds, options, 'flyToBounds'),
        fitBounds: (bounds: [number, number][], options: Parameters<typeof fit>[1]) => fit(bounds, options, 'fitBounds'),
        flyTo: (target: LatLngInput, z: number) => { const [lat, lng] = toArray(target); move({ zoom: z, center: { lat, lng } }, 'flyTo'); },
        setView: (target: LatLngInput, z: number) => { const [lat, lng] = toArray(target); move({ zoom: z, center: { lat, lng } }, 'setView'); },
        panBy([dx, dy]: [number, number]) {
            const middle = project(view.center, view.zoom);
            move({ zoom: view.zoom, center: unproject({ x: middle.x + dx, y: middle.y + dy }, view.zoom) }, 'panBy');
        },
        stop() { calls.push('stop'); stop(); },
        getPane: (name: string) => panes.get(name),
        createPane(name: string) { const pane = win.document.createElement('div'); panes.set(name, pane); return pane; },
        on(type: string, handler: Handler) { if (!events.has(type)) events.set(type, new Set()); events.get(type)!.add(handler); },
        off(type: string, handler: Handler) { events.get(type)?.delete(handler); },
    };
    const L = {
        divIcon: (options: unknown) => options,
        latLngBounds: (a: [number, number], b: [number, number]) => [a, b],
        marker(latlng: [number, number], options: Record<string, unknown>) {
            const handlers = new Map<string, Handler>();
            const marker = { latlng, options, removed: false, fire: (type: string) => handlers.get(type)?.(),
                addTo() { markers.push(marker); return api; }, remove() { marker.removed = true; }, on(type: string, handler: Handler) { handlers.set(type, handler); } };
            const api = { addTo: marker.addTo, remove: marker.remove, on: marker.on };
            return api;
        },
    };
    return { map, L, container, markers, calls, fire, panes, view: () => view, setAsync(value: boolean) { async = value; } };
}

function setup({ zoom = 14, sloppy = false, occluders = [] as DOMRect[], terrain = false, activation = true } = {}) {
    const dom = fixtureDom('<body></body>', { url: 'https://www.peakbagger.com/Peak.aspx?pid=2296', width: 1000, height: 700 });
    const win = dom.window as unknown as Window & typeof globalThis;
    const posted: Record<string, unknown>[] = [];
    win.postMessage = ((data: Record<string, unknown>) => posted.push(data)) as typeof win.postMessage;
    const slot = win.document.createElement('div');
    slot.dataset.bpbSummitLat = String(SUMMIT.lat); slot.dataset.bpbSummitLon = String(SUMMIT.lon);
    slot.innerHTML = '<button data-bpb-search-trigger>Go</button>';
    win.document.body.append(slot);
    const shown: { data: Record<string, number | boolean>; returnTo: HTMLElement | null | undefined }[] = [];
    const terrainPosts: Record<string, unknown>[] = [];
    const menu = { show(data: unknown, _target: HTMLElement, returnTo?: HTMLElement | null) { shown.push({ data: data as Record<string, number | boolean>, returnTo }); return true; }, close() {} };
    // fixtureDom cannot dispatch trusted events; the gate is replaced here and
    // proven against real input in test/dom/coordinate-search.dom.mts.
    const target = createMapSearchTarget({ win, slot, menu, occluders: () => occluders,
        terrain: (type, detail) => terrainPosts.push({ type, ...detail }), userGo: () => activation });
    const leaflet = leafletStub(win, { zoom, sloppy });
    if (!terrain) target.attach({ map: leaflet.map, L: leaflet.L, frame: null } as unknown as SearchBinding);
    else { const frame = win.document.createElement('div'); frame.id = 'bpb-terrain-frame'; frame.getBoundingClientRect = leaflet.container.getBoundingClientRect; win.document.body.append(frame); target.setTerrainReady(true); }
    const send = (detail: Record<string, unknown>) => win.dispatchEvent(new win.MessageEvent('message', { source: win, origin: win.location.origin, data: { __bpbMapSearch: true, dir: 'toPage', ...detail } }));
    const go = (lat: number, lon: number, requestId = 1) => send({ type: 'go', latitude: lat, longitude: lon, requestId });
    const states = () => posted.filter(message => message.__bpbMapSearch && message.type === 'state');
    const pinPoint = () => leaflet.map.latLngToContainerPoint(leaflet.markers.at(-1)!.latlng);
    const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 25)); };
    return { win, slot, target, leaflet, shown, terrainPosts, send, go, states, pinPoint, settle, setActivation(value: boolean) { activation = value; },
        close() { target.dispose(); win.close(); } };
}
const inInsets = (point: { x: number; y: number }, insets: ReturnType<typeof visibleInsets>) =>
    point.x >= insets.left - 0.5 && point.x <= SIZE.x - insets.right + 0.5 && point.y >= insets.top - 0.5 && point.y <= SIZE.y - insets.bottom + 0.5;
const mapRect = { left: MAP_BOX.left, top: MAP_BOX.top, right: MAP_BOX.left + SIZE.x, bottom: MAP_BOX.top + SIZE.y };

test('zoom rule: frame near pairs between 13 and 16, center far points alone', () => {
    assert.deepEqual(searchZoom(15, 17), { frame: true, zoom: 15 });
    assert.deepEqual(searchZoom(15, 10), { frame: true, zoom: 13 });
    assert.deepEqual(searchZoom(19, 18), { frame: true, zoom: 16 });
    assert.deepEqual(searchZoom(8, 10), { frame: false, zoom: 13 });
    assert.deepEqual(searchZoom(7, 12, 1), { frame: false, zoom: 12 });
    // Covering chrome insets the cheaper side; a tiny map keeps its center.
    assert.deepEqual(visibleInsets(mapRect, [{ left: 30, top: 50, right: 300, bottom: 200 }]), { top: 24, left: 288, bottom: 24, right: 24 });
    assert.deepEqual(visibleInsets(mapRect, [{ left: 30, top: 50, right: 700, bottom: 90 }]), { top: 58, left: 24, bottom: 24, right: 24 });
    assert.deepEqual(visibleInsets({ left: 0, top: 0, right: 100, bottom: 80 }, []), { top: 8, left: 8, bottom: 8, right: 8 });
});

test('a point already in view places the pin without moving the map and opens the menu', async () => {
    const env = setup();
    const before = env.leaflet.view();
    env.go(46.855, -121.755);
    await env.settle();
    assert.deepEqual(env.leaflet.calls, ['stop']);
    assert.equal(env.leaflet.view(), before);
    assert.equal(env.leaflet.markers.length, 1);
    assert.equal(env.leaflet.markers[0].options.keyboard, false);
    assert.equal(env.leaflet.markers[0].options.pane, 'bpbSearchPin');
    assert.equal(env.leaflet.panes.get('bpbSearchPin')!.style.zIndex, '640');
    assert.equal(env.shown.length, 1);
    assert.equal(env.shown[0].returnTo, env.slot.querySelector('[data-bpb-search-trigger]'));
    assert.deepEqual(env.states().at(-1), { __bpbMapSearch: true, dir: 'toCS', type: 'state', mapReady: true, pinned: true, latitude: 46.855, longitude: -121.755, requestId: 1, outcome: 'shown' });
    env.close();
});

test('a point under the open panel counts as out of view', async () => {
    const panel = rect({ left: 30, top: 50, right: 300, bottom: 260, width: 270, height: 210 });
    const env = setup({ occluders: [panel] });
    // Inside the map, but under the panel.
    const target = env.leaflet.map.unproject([env.leaflet.map.project([SUMMIT.lat, SUMMIT.lon], 14).x - 300, env.leaflet.map.project([SUMMIT.lat, SUMMIT.lon], 14).y - 100], 14);
    env.go(target.lat, target.lng);
    await env.settle();
    assert.notDeepEqual(env.leaflet.calls, []);
    assert.ok(inInsets(env.pinPoint(), visibleInsets(mapRect, [panel])), JSON.stringify(env.pinPoint()));
    env.close();
});

test('near pairs: zoom out from 17 only as needed, in from 10 to 13, cap at 16', async () => {
    const out = setup({ zoom: 17 });
    out.go(46.8529, -121.7404); // ~1.5 km east, off screen at 17
    await out.settle();
    assert.deepEqual(out.leaflet.calls, ['stop', 'flyToBounds']);
    const fitted = out.leaflet.view().zoom;
    assert.ok(fitted < 17 && fitted >= 13, String(fitted));
    // One more level would no longer fit both points.
    const insets = visibleInsets(mapRect, []);
    const a = out.leaflet.map.project([SUMMIT.lat, SUMMIT.lon], fitted + 1), b = out.leaflet.map.project([46.8529, -121.7404], fitted + 1);
    assert.ok(Math.abs(a.x - b.x) > SIZE.x - insets.left - insets.right);
    assert.ok(out.shown.length === 1);
    out.close();

    const up = setup({ zoom: 10 });
    up.leaflet.map.setView([47.3, -121.0], 10); up.leaflet.calls.length = 0; await up.settle();
    up.go(46.8529, -121.7504);
    await up.settle();
    assert.equal(up.leaflet.view().zoom, 13);
    up.close();

    const cap = setup({ zoom: 18 });
    cap.leaflet.map.setView([46.86, -121.75], 18); cap.leaflet.calls.length = 0; await cap.settle();
    cap.go(46.8531, -121.7601);
    await cap.settle();
    assert.equal(cap.leaflet.view().zoom, 16);
    cap.close();
});

test('a far point centers alone at max(current, 13) inside the visible area', async () => {
    const env = setup({ zoom: 11 });
    env.go(47.6062, -122.3321); // ~95 km away
    await env.settle();
    assert.deepEqual(env.leaflet.calls, ['stop', 'flyTo']);
    assert.equal(env.leaflet.view().zoom, 13);
    const point = env.pinPoint();
    assert.ok(Math.abs(point.x - SIZE.x / 2) < 1 && Math.abs(point.y - SIZE.y / 2) < 1, JSON.stringify(point));
    env.close();
});

test('the re-check after moveend pans a clipped point back in', async () => {
    const panel = rect({ left: 30, top: 50, right: 300, bottom: 260, width: 270, height: 210 });
    // A renderer that ignores padding lands the western point under the panel.
    const env = setup({ zoom: 17, sloppy: true, occluders: [panel] });
    env.go(46.8529, -121.7804);
    await env.settle();
    assert.deepEqual(env.leaflet.calls, ['stop', 'flyToBounds', 'panBy']);
    assert.ok(inInsets(env.pinPoint(), visibleInsets(mapRect, [panel])), JSON.stringify(env.pinPoint()));
    assert.equal(env.shown.length, 1);
    env.close();
});

test('a second go during the first flight stops it and frames the new point', async () => {
    const env = setup({ zoom: 17 });
    env.go(46.8529, -121.7404);
    env.go(46.8529, -121.7804, 2); // before the first flight's moveend
    await env.settle();
    // The second search stops the first flight before measuring anything.
    assert.deepEqual(env.leaflet.calls.slice(0, 3), ['stop', 'flyToBounds', 'stop']);
    assert.deepEqual(env.leaflet.markers.at(-1)!.latlng, [46.8529, -121.7804]);
    assert.ok(inInsets(env.pinPoint(), visibleInsets(mapRect, [])), JSON.stringify(env.pinPoint()));
    // One menu, for the second search only.
    assert.equal(env.shown.length, 1);
    assert.equal(env.shown[0].data.longitude, -121.7804);
    env.close();
});

test('an interrupting drag suppresses the menu; a scrolled-away pin opens none', async () => {
    const env = setup({ zoom: 17 });
    env.go(46.8529, -121.7404);
    env.leaflet.fire('movestart'); // the user's own drag
    await env.settle();
    assert.equal(env.shown.length, 0);
    env.close();

    const away = setup();
    MAP_BOX.top = -2000;
    try {
        away.go(46.855, -121.755);
        await away.settle();
        assert.equal(away.shown.length, 0);
    } finally { MAP_BOX.top = 40; away.close(); }
});

test('a go the gate refuses, or with a bad point, does nothing', async () => {
    const env = setup({ activation: false });
    env.go(46.855, -121.755);
    env.setActivation(true);
    env.send({ type: 'go', latitude: 'x', longitude: 1, requestId: 2 });
    env.send({ type: 'go', latitude: -121.7, longitude: 46.8, requestId: 3 });
    await env.settle();
    assert.equal(env.leaflet.markers.length, 0);
    assert.equal(env.states().length, 1); // only the attach report
    env.close();
});

test('the pin is replaced, cleared, and re-added on a new map binding', async () => {
    const env = setup();
    env.go(46.855, -121.755);
    env.go(46.856, -121.756, 2);
    await env.settle();
    assert.deepEqual(env.leaflet.markers.map(marker => marker.removed), [true, false]);
    const next = leafletStub(env.win);
    env.target.detach();
    env.target.attach({ map: next.map, L: next.L, frame: null } as unknown as SearchBinding);
    assert.deepEqual(next.markers.map(marker => marker.latlng), [[46.856, -121.756]]);
    // Clicking the pin reopens the menu.
    env.shown.length = 0; next.markers[0].fire('click');
    assert.equal(env.shown.length, 1);
    // Like a right-click on the map: no forced keyboard focus, Escape returns to the map.
    assert.equal(env.shown[0].data.keyboard, false);
    assert.equal(env.shown[0].returnTo, null);
    env.send({ type: 'clear' });
    assert.equal(next.markers[0].removed, true);
    assert.equal(env.states().at(-1)!.pinned, false);
    assert.deepEqual(env.terrainPosts.at(-1), { type: 'searchPin', coordinates: null, focus: false, padding: null });
    env.close();
});

test('in 3D, go relays a focused pin with padding and the summit', () => {
    const env = setup({ terrain: true });
    env.go(46.855, -121.755);
    assert.equal(env.leaflet.markers.length, 0);
    const relayed = env.terrainPosts.at(-1)!;
    assert.equal(relayed.type, 'searchPin');
    assert.deepEqual(relayed.coordinates, [-121.755, 46.855]);
    assert.deepEqual(relayed.summit, [SUMMIT.lon, SUMMIT.lat]);
    assert.equal(relayed.focus, true);
    assert.deepEqual(relayed.padding, { top: 24, left: 24, bottom: 24, right: 24 });
    env.close();
});

test('the map owner adds the search slot only on this peak\'s own map', () => {
    const html = (pid: number, d: number) => `<body><iframe id="Gmap"></iframe><a href="/map/BigMap.aspx?cy=46.8529&cx=-121.7604&z=12&t=P&d=${d}">Full map</a></body>`;
    for (const [url, d, expected] of [['https://www.peakbagger.com/Peak.aspx?pid=2296', 2296, 1], ['https://www.peakbagger.com/Peak.aspx?pid=2296', 2297, 0],
        ['https://www.peakbagger.com/climber/Ascent.aspx?aid=5&pid=2296', 2296, 0]] as const) {
        const dom = fixtureDom(html(2296, d), { url });
        const win = dom.window as unknown as Parameters<typeof installMapLayers>[0] & Window;
        win.postMessage = (() => {}) as typeof win.postMessage;
        const owner = installMapLayers(win);
        const slots = win.document.querySelectorAll('.bpb-map-layers > .bpb-map-tools[data-bpb-slot="coordinate-search"]');
        assert.equal(slots.length, expected, `${url} d=${d}`);
        if (expected) assert.equal((slots[0] as HTMLElement).dataset.bpbSummitLat, '46.8529');
        owner?.dispose(); win.close();
    }
});
