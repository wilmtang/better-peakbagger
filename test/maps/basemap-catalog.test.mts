// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';

import { BASEMAPS, RESERVED_BASEMAP_IDS, basemapById, basemapsFor, catalogMatch, creditsHtml, isCatalogTileUrl, rasterById } from '../../src/maps/catalog/basemaps.ts';
import { settingsSchema as Schema } from '../../src/settings/settings-schema.ts';
import { peakMapRequest, PEAK_BASEMAPS, initialPeakBasemap, startingPeakBasemap } from '../../src/maps/standalone/peak-map-basemaps.ts';
import { overlayRank } from '../../src/maps/maplibre-overlay-order.ts';
import { settingsSchema } from '../../src/settings/settings-schema.ts';
import { MAPTOOLKIT_BASEMAP } from '../../src/maps/vector-basemap.ts';

const tile = (template: string) => template.replace('{z}', '12').replace('{x}', '654').replace('{y}', '1432');

test('catalog entries have unique canonical IDs, HTTPS templates and valid zoom ranges', () => {
    const ids = BASEMAPS.map(entry => entry.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const reserved of RESERVED_BASEMAP_IDS) assert(!ids.includes(reserved), `${reserved} is reserved`);
    for (const entry of BASEMAPS) {
        assert(entry.surfaces.length > 0, `${entry.id} is offered somewhere`);
        assert(entry.credits.length > 0, `${entry.id} carries credits`);
        if (entry.kind !== 'raster') continue;
        assert.match(entry.tiles, /^https:\/\/[a-z0-9.-]+\//, entry.id);
        for (const token of ['{z}', '{x}', '{y}']) assert(entry.tiles.includes(token), `${entry.id} has ${token}`);
        assert(entry.minzoom >= 0 && entry.minzoom <= entry.maxzoom.drape && entry.maxzoom.drape <= entry.maxzoom.standalone
            && entry.maxzoom.standalone <= 22, `${entry.id} zoom range`);
    }
});

test('every raster template round-trips through the request allowlist and look-alikes are rejected', () => {
    for (const entry of BASEMAPS) {
        if (entry.kind !== 'raster') continue;
        const url = tile(entry.tiles);
        assert.equal(catalogMatch(url)?.id, entry.id, url);
        const host = new URL(url).host;
        for (const lookalike of [
            url.replace('https://', 'http://'),
            url.replace(host, host + '.evil.example'),
            url.replace(host, 'user@' + host),
            url + '/extra',
            url.replace('1432', '14x32'),
        ]) assert.equal(catalogMatch(lookalike), null, lookalike);
    }
    assert.equal(catalogMatch('https://tile.example.com/12/654/1432.png'), null);
});

test('credits render as escaped HTML from structured parts', () => {
    assert.equal(creditsHtml(rasterById('L_FS')!.credits),
        '&copy; <a href="https://caltopo.com" target="_blank" rel="noopener noreferrer">CalTopo</a> / USFS');
    assert.equal(creditsHtml([{ text: '<b>x</b>', href: 'https://a.example/?q="1"' }]),
        '<a href="https://a.example/?q=&#34;1&#34;" target="_blank" rel="noopener noreferrer">&#60;b&#62;x&#60;/b&#62;</a>');
});

test('every picker choice has a compatible saved layer and only native codes are portable', () => {
    for (const entry of BASEMAPS) {
        const kept = Schema.clean({ rememberMapLayer: true, mapLastLayer: entry.id }).mapLastLayer;
        if (entry.remember === 'native') assert.equal(kept, entry.id, `${entry.id} survives settings validation`);
        else assert.notEqual(kept, entry.id, `${entry.id} must not become mapLastLayer`);
        const standalone = entry.surfaces.includes('standalone');
        assert.equal(Schema.peakMapRaster(entry.id), standalone && entry.kind === 'raster', entry.id);
        if (entry.remember === 'device') assert.equal(entry.id, MAPTOOLKIT_BASEMAP.code);
        if (standalone) {
            const selection = entry.remember === 'native' ? { mapLastLayer: entry.id } : { rememberedAscentMaptoolkit: true };
            assert.equal(startingPeakBasemap(Schema.clean({ rememberMapLayer: true, ...selection })).id, entry.id);
            assert.equal(startingPeakBasemap(Schema.clean({ rememberMapLayer: true, peakMapLayerFallback: entry.id })).id, entry.id);
        }
    }
    for (const id of ['L_AU', 'L_RO', 'L_AL', 'L_MK', 'L_KO', 'G_SA', 'B_B1']) {
        assert.equal(Schema.clean({ rememberMapLayer: true, mapLastLayer: id }).mapLastLayer, id);
        assert.equal(Schema.clean({ rememberMapLayer: true, peakMapLayerFallback: id }).peakMapLayerFallback, '');
    }
});

test('legacy IDs resolve to canonical entries and the standalone picker comes from the catalog', () => {
    assert.equal(basemapById(MAPTOOLKIT_BASEMAP.id)?.id, MAPTOOLKIT_BASEMAP.code);
    assert.equal(basemapById('terrain'), null);
    assert.deepEqual(PEAK_BASEMAPS.map(entry => entry.id), basemapsFor('standalone').map(entry => entry.id));
    assert.equal(initialPeakBasemap('L_MT').id, PEAK_BASEMAPS[0]!.id, 'a drape-only layer never opens the standalone map');
    assert.equal(initialPeakBasemap('L_AI').id, 'L_AI');
});

test('a retired Light Gray selection falls back to Esri Topographic and cannot request tiles', () => {
    assert.equal(initialPeakBasemap('L_XX').id, 'L_AG');
    assert.equal(Schema.clean({ rememberMapLayer: true, mapLastLayer: 'L_XX' }).mapLastLayer, '');
    assert.throws(() => peakMapRequest('bpb-raster://L_XX/12/654/1432'), /Unapproved raster tile/);
});

test('the standalone map lets every raster overlay reach its tile protocol', () => {
    for (const id of ['sentinel', 'land', 'snow', 'slope', 'strava']) {
        const url = `bpb-overlay://${id}/0/12/654/1432`;
        assert.deepEqual(peakMapRequest(url), { url });
    }
    assert.throws(() => peakMapRequest('bpb-overlay://other/0/12/654/1432'), /Unapproved/);
});

test('the standalone map fetches catalog rasters only through the raster protocol', () => {
    for (const entry of PEAK_BASEMAPS) {
        if (entry.kind !== 'raster') continue;
        assert(isCatalogTileUrl(tile(entry.tiles), 'standalone'));
        assert.throws(() => peakMapRequest(tile(entry.tiles)), /Unapproved/, `${entry.id} is never requested directly`);
        assert.deepEqual(peakMapRequest(`bpb-raster://${entry.id}/12/654/1432`), { url: `bpb-raster://${entry.id}/12/654/1432` });
    }
    assert.throws(() => peakMapRequest('bpb-raster://L_MT/12/654/1432'), /Unapproved raster tile/,
        'a drape-only provider is refused even through the protocol');
});

test('the standalone map lets every tiled overlay through', () => {
    // MapLibre reports a refused address nowhere: the layer just loads forever.
    for (const id of settingsSchema.MAP_OVERLAY_IDS) {
        const url = `bpb-overlay://${id}/0/12/654/1432`;
        if (overlayRank(`bpb-overlay-${id}-1`, []) === undefined) assert.throws(() => peakMapRequest(url), Error, `${id} draws no tiles`);
        else assert.deepEqual(peakMapRequest(url), { url });
    }
});

test('zoom ceilings, LOD policies and drape attribution are pinned', () => {
    const zoom = (id: string) => rasterById(id)!.maxzoom;
    assert.deepEqual(zoom('L_OT'), { standalone: 17, drape: 15 });
    assert.deepEqual(zoom('L_AG'), { standalone: 19, drape: 19 });
    assert.deepEqual(BASEMAPS.filter(entry => entry.kind === 'raster' && entry.lod === 'thrifty').map(entry => entry.id), ['L_OT']);
    for (const entry of BASEMAPS) assert(creditsHtml(entry.credits).length < 600, `${entry.id} credits fit the frame's attribution limit`);
    // Esri's attribution terms: "Powered by Esri" with Esri linked, then the
    // service's own data-provider names.
    const esri = (sources: string) => `Powered by <a href="https://www.esri.com" target="_blank" rel="noopener noreferrer">Esri</a> · Sources: ${sources}`;
    assert.deepEqual(Object.fromEntries(['L_AG', 'L_AI', 'L_AU', 'L_CT', 'L_MT', 'L_OS'].map(id => [id, creditsHtml(rasterById(id)!.credits)])), {
        L_AG: esri('Esri, HERE, Garmin, Intermap, increment P Corp., GEBCO, USGS, FAO, NPS, NRCAN, GeoBase, IGN, Kadaster NL, Ordnance Survey, Esri Japan, METI, Esri China (Hong Kong), © OpenStreetMap contributors, and the GIS User Community'),
        L_AI: esri('Esri, Vantor, Earthstar Geographics, and the GIS User Community'),
        L_AU: esri('© 2013 National Geographic Society, i-cubed'),
        L_CT: '&copy; <a href="https://caltopo.com" target="_blank" rel="noopener noreferrer">CalTopo</a>',
        L_MT: '&copy; <a href="https://mytopo.com" target="_blank" rel="noopener noreferrer">MyTopo</a>',
        L_OS: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    });
});
