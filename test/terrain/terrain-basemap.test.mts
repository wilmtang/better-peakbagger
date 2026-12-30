// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';

import { terrainBasemap } from '../../src/terrain/terrain-basemap.ts';

const load = () => terrainBasemap;

// A minimal #selmap-like select without a real DOM: enumerate/active only read
// .options, .value, .selectedIndex, and each option's .value/.textContent.
type SelectOption = { value: unknown; textContent: string | null; dataset?: { bpbSentinelCapture?: string } };
const makeSelect = (options: SelectOption[], selectedIndex = 0) => ({
    options,
    selectedIndex,
    get value() { return options[selectedIndex] ? options[selectedIndex].value : ''; }
});
const option = (value: string, textContent: string): SelectOption => ({ value, textContent });

test('drapeFromCode maps known #selmap codes to fixed xyz raster specs and rejects the rest', () => {
    const B = load();
    const calTopo = B.drapeFromCode('L_CT', 'CalTopo');
    assert.deepEqual(calTopo, {
        name: 'CalTopo',
        tiles: ['https://caltopo.s3.amazonaws.com/topo/{z}/{x}/{y}.png?v=1'],
        tileSize: 256,
        minzoom: 6,
        maxzoom: 16,
        scheme: 'xyz',
        thriftyLod: false,
        attribution: '&copy; <a href="https://caltopo.com" target="_blank" rel="noopener noreferrer">CalTopo</a>'
    });
    // A code with no drape spec (WMS/Google/Bing/etc.) stays 2D-only.
    assert.equal(B.drapeFromCode('L_GG', 'Google'), null);
    assert.equal(B.drapeFromCode('', 'Nameless'), null);
    // Missing/blank names fall back to the code itself.
    assert.equal(B.drapeFromCode('L_OS')!.name, 'L_OS');
    assert.equal(B.drapeFromCode('L_OS', '   ')!.name, 'L_OS');
});

test('enumerate mirrors the drape-able #selmap options in order, deduped', () => {
    const B = load();
    const select = makeSelect([
        option('L_CT', 'CalTopo'),
        option('L_GG', 'Google Terrain'), // no spec — dropped
        option('L_MT', 'MyTopo USA/Canada'),
        option('L_CT', 'CalTopo (dup)'),  // duplicate code — dropped
        option('L_OS', 'Open Street Map')
    ]);
    assert.deepEqual(B.enumerate(select).map(basemap => basemap.name),
        ['CalTopo', 'MyTopo USA/Canada', 'Open Street Map']);
    assert.deepEqual(B.enumerate(null), []);
    assert.deepEqual(B.enumerate({}), []);
});

test('active prefers the known-code spec for the selected layer', () => {
    const B = load();
    const select = makeSelect([option('L_CT', 'CalTopo'), option('L_MT', 'MyTopo USA/Canada')], 1);
    const map = { _layers: {}, hasLayer: () => true };
    const drape = B.active({}, map, select);
    assert.equal(drape!.name, 'MyTopo USA/Canada');
    assert.equal(drape!.tiles![0], B.TERRAIN_DRAPE_LAYERS.L_MT.tiles);
});

test('Light Gray stays out of 3D whether the native Leaflet map is active or covered', () => {
    const select = makeSelect([option('L_XX', 'Esri Light Gray'), option('L_AI', 'Satellite')]);
    const mapWin = { location: { href: 'https://www.peakbagger.com/map/MasterMap.aspx' } };
    const layer = { _url: 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}' };
    const map = { _layers: { active: layer } };
    assert.deepEqual(terrainBasemap.enumerate(select).map(entry => entry.name), ['Satellite']);
    assert.equal(terrainBasemap.active(mapWin, map, select), null);
    for (const [maptype, code] of [['GG', 'G_SA'], ['BB', 'B_B1']] as const) {
        const cover = makeSelect([option(code, 'Satellite')]);
        assert.equal(terrainBasemap.active({ ...mapWin, maptype }, map, cover), null, code);
    }
});

test('active falls back to the live Leaflet layer for a code it carries no spec for', () => {
    const B = load();
    // National basemap code with no built-in spec, but its live Leaflet layer is
    // a plain {z}/{x}/{y} raster MapLibre can sample.
    const liveLayer = {
        _url: 'https://{s}.national.example/{z}/{x}/{y}{r}.png',
        options: { subdomains: 'abc', minZoom: 3, maxZoom: 17, attribution: 'Nat', tileSize: 256 }
    };
    const select = makeSelect([option('L_NAT', 'National Basemap')]);
    const mapWin = { L_NAT: liveLayer, L: { Browser: { retina: false } }, location: { href: 'https://www.peakbagger.com/map/MasterMap.aspx' } };
    const map = { _layers: { active: liveLayer }, hasLayer: (layer: unknown) => layer === liveLayer };
    const drape = B.active(mapWin, map, select);
    assert.equal(drape!.name, 'National Basemap');
    assert.equal(drape!.tiles![0], 'https://a.national.example/{z}/{x}/{y}.png');
    assert.equal(drape!.minzoom, 3);
    assert.equal(drape!.maxzoom, 17);
});

test('active fails closed when there is no map or no selected option', () => {
    const B = load();
    const select = makeSelect([option('L_CT', 'CalTopo')]);
    assert.equal(B.active({}, null, select), null);
    assert.equal(B.active({}, { _layers: {} }, makeSelect([], -1)), null);
    assert.equal(B.active({}, { _layers: {} }, null), null);
});

test('Maptoolkit selected in 2D retains its fixed provider identity when entering 3D', () => {
    assert.deepEqual(terrainBasemap.active({}, {}, { value: 'BPB_MAPTOOLKIT', selectedIndex: 0, options: [{ textContent: 'page-owned label' }] }),
        { kind: 'vector', provider: 'maptoolkit', name: 'Maptoolkit Hiking' });
});

test('the custom Leaflet Sentinel choice starts the matching 3D provider, not its native fallback tiles', () => {
    const select = makeSelect([option('BPB_SENTINEL', 'Sentinel-2')]);
    const native = { _url: 'https://native.example/{z}/{x}/{y}.png' };
    assert.deepEqual(load().active({}, { _layers: { native } }, select), { kind: 'sentinel', name: 'Sentinel-2' });
    const capture = { time: Date.parse('2026-10-03T19:02:31Z'), platform: 'Sentinel-2C', orbit: '13' };
    select.options[0].dataset = { bpbSentinelCapture: JSON.stringify({ ...capture, tiles: ['https://evil.example/'] }) };
    assert.deepEqual(load().active({}, { _layers: { native } }, select)!.capture, capture,
        'only the validated capture identity crosses into the 3D renderer');
    select.options[0].dataset.bpbSentinelCapture = '{bad';
    assert.equal(load().active({}, { _layers: { native } }, select)!.capture, undefined);
});

test('fromLayer rejects WMS and reprojected layers, expands subdomains and retina, and absolutizes', () => {
    const B = load();
    const mapWin = { L: { Browser: { retina: true } }, location: { href: 'https://www.peakbagger.com/map/MasterMap.aspx' } };

    // Retina + subdomain expansion + absolute passthrough.
    const retina = B.fromLayer({
        _url: 'https://{s}.tiles.example/{z}/{x}/{y}{r}.png',
        options: { subdomains: 'abc', minZoom: 2, maxZoom: 16 }
    }, 'Example', mapWin);
    assert.equal(retina!.tiles[0], 'https://a.tiles.example/{z}/{x}/{y}@2x.png');

    // A relative Leaflet URL is resolved against the map window's location.
    const relative = B.fromLayer({ _url: '/tiles/{z}/{x}/{y}.png', options: {} }, 'Rel', mapWin);
    assert.equal(relative!.tiles[0], 'https://www.peakbagger.com/tiles/{z}/{x}/{y}.png');

    // WMS and reprojected layers cannot drape.
    assert.equal(B.fromLayer({ _url: 'https://wms.example/', wmsParams: {}, options: {} }, 'WMS', mapWin), null);
    assert.equal(B.fromLayer({ _url: 'https://z.example/{z}/{x}/{y}.png', options: { zoomOffset: -1 } }, 'Off', mapWin), null);
});

// The tightened drape LOD trades roughly 2-3x more tile requests for a drape
// that does not step down a level on a small tilt. That trade is only ours to
// make against hosts that tolerate the volume, so the opt-out is a boundary
// worth pinning: OpenTopoMap is volunteer-run under a tile usage policy, and a
// live Leaflet layer is an unknown host on unknown terms.
test('drape specs use the thrifty LOD for OpenTopoMap and unknown live layers', () => {
    const B = load();

    assert.equal(B.drapeFromCode('L_OT', 'OpenTopoMap')!.thriftyLod, true,
        'OpenTopoMap takes the cheaper LOD to respect its tile usage policy');

    for (const code of ['L_CT', 'L_FS', 'L_MT', 'L_OS', 'L_AG', 'L_AI', 'L_AU']) {
        assert.equal(B.drapeFromCode(code, code)!.thriftyLod, false,
            `${code} is hosted on infrastructure that tolerates the volume, so it takes the tuned LOD`);
    }

    // A basemap read off the live Leaflet map is whatever the page had active.
    const live = B.fromLayer({ _url: 'https://tiles.example/{z}/{x}/{y}.png', options: {} }, 'National', {
        L: { Browser: { retina: false } },
        location: { href: 'https://www.peakbagger.com/map/MasterMap.aspx' }
    });
    assert.equal(live!.thriftyLod, true, 'an unknown live host must not be handed tripled tile requests');
});

test('fromWindow reads the active drape and menu from one native map window, failing closed', () => {
    const B = load();
    const select = Object.assign(makeSelect([option('L_CT', 'CalTopo'), option('L_OT', 'OpenTopoMap')], 1), { tagName: 'SELECT', offsetWidth: 184 });
    const win = { document: { getElementById: (id: string) => id === 'selmap' ? select : null }, L: { Browser: { retina: false } } };
    const read = B.fromWindow(win as never, { _layers: {}, hasLayer: () => true });
    assert.equal(read.basemap!.name, 'OpenTopoMap');
    assert.deepEqual(read.basemaps.map(drape => drape.name), ['CalTopo', 'OpenTopoMap']);
    assert.equal(read.pickerWidth, 184, '3D can match the native picker, whose 2D-only names may be longer');
    assert.equal(B.fromWindow(win as never, null).basemap, null, 'without a live map there is no active drape');
    assert.deepEqual(B.fromWindow(win as never, null).basemaps.length, 2, 'the menu is still readable');
    const blocked = { get document(): never { throw new Error('cross-origin'); } };
    assert.deepEqual(B.fromWindow(blocked as never, {}), { basemap: null, basemaps: [], pickerWidth: null });
    assert.deepEqual(B.fromWindow(null, null), { basemap: null, basemaps: [], pickerWidth: null });
});
