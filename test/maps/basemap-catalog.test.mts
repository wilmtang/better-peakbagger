// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';

import { BASEMAPS, RESERVED_BASEMAP_IDS, basemapById, basemapsFor, catalogMatch, creditsHtml, isCatalogTileUrl, rasterById } from '../../src/maps/catalog/basemaps.ts';
import { settingsSchema as Schema } from '../../src/settings/settings-schema.ts';
import { peakMapRequest, PEAK_BASEMAPS, initialPeakBasemap } from '../../src/maps/standalone/peak-map-basemaps.ts';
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

test('only native #selmap codes are rememberable, and the settings schema accepts each of them', () => {
    for (const entry of BASEMAPS) {
        const kept = Schema.clean({ rememberMapLayer: true, mapLastLayer: entry.id }).mapLastLayer;
        if (entry.remember === 'native') assert.equal(kept, entry.id, `${entry.id} survives settings validation`);
        else assert.notEqual(kept, entry.id, `${entry.id} must not become mapLastLayer`);
        if (entry.id.startsWith('BPB_')) assert.equal(entry.remember, 'none', `${entry.id} is not a #selmap code`);
    }
});

test('legacy IDs resolve to canonical entries and the standalone picker comes from the catalog', () => {
    assert.equal(basemapById(MAPTOOLKIT_BASEMAP.id)?.id, MAPTOOLKIT_BASEMAP.code);
    assert.equal(basemapById('terrain'), null);
    assert.deepEqual(PEAK_BASEMAPS.map(entry => entry.id), basemapsFor('standalone').map(entry => entry.id));
    assert.equal(initialPeakBasemap('L_MT').id, PEAK_BASEMAPS[0]!.id, 'a drape-only layer never opens the standalone map');
    assert.equal(initialPeakBasemap('L_AI').id, 'L_AI');
});

test('the standalone map admits only its own catalog rasters directly', () => {
    for (const entry of PEAK_BASEMAPS) {
        if (entry.kind !== 'raster') continue;
        assert.deepEqual(peakMapRequest(tile(entry.tiles)), { url: tile(entry.tiles) });
        assert(isCatalogTileUrl(tile(entry.tiles), 'standalone'));
    }
    const drapeOnly = rasterById('L_MT')!;
    assert(!isCatalogTileUrl(tile(drapeOnly.tiles), 'standalone'));
    assert.throws(() => peakMapRequest(tile(drapeOnly.tiles)), /Unapproved/,
        'a drape-only provider is refused rather than fetched directly');
});
