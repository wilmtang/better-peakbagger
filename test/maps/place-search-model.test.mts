// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { buildPeakSearch } from '../../scripts/refresh-peak-search.mts';
import { readPeakCatalog, type CatalogPeak } from '../../src/maps/standalone/peak-catalog.ts';
import {
    classifyPlaceQuery, createSummitSearch, readPlaceReply, readSearchMetadata, searchBounds, validSearchEndpoint,
} from '../../src/maps/standalone/place-search-model.ts';

const date = '2026-11-29';
const peak = (id: number, name: string, lon = 0): CatalogPeak => ({
    id, name, item: 'Q' + id, latitude: 45, longitude: lon, unitedStates: false, elevation: null, prominence: null,
});

test('place names stay distinct from coordinates, number-only summits and unsupported links', () => {
    assert.deepEqual(classifyPlaceQuery('46.85N/121.76W'), {
        kind: 'coordinate', hit: { kind: 'coordinate', key: 'coordinate', name: 'Go to coordinates',
            point: { lat: 46.85, lon: -121.76 }, swapped: false, match: 0 },
    });
    for (const input of ['13,762', '7110', 'N 46.85', 'coordinates 45.12N 120.23W', 'Longitude 121',
        'https://www.peakbagger.com/peak.aspx?pid=2296', 'https:maps.example.com', 'maps.app.goo.gl', '//example.org',
        'Notes ftp://example.org/a', 'maps.app.goo.gl/saved note', 'pin 46.85 -121', 'my location 46 -121',
        'geo:??', '-46°', '99.5, -181.5', '９９９９９abc', 'N', 'UTM 10T 595000 5195000', 'Easting 595000 Northing 5195000',
        'zone 10 595000E 5195000N', 'MGRS 10TET9500095000', '595000 5195000 WA', 'Rainier 46.85234', '13762, CO']) {
        assert.equal(classifyPlaceQuery(input).kind, 'local', input);
    }
    assert.deepEqual(classifyPlaceQuery('Peak 7110'), { kind: 'name', query: { name: 'Peak 7110' } });
    assert.deepEqual(classifyPlaceQuery('Peak 13762'), { kind: 'name', query: { name: 'Peak 13762' } });
    assert.deepEqual(classifyPlaceQuery('Peak 17400'), { kind: 'name', query: { name: 'Peak 17400' } });
    assert.deepEqual(classifyPlaceQuery('K2'), { kind: 'name', query: { name: 'K2' } });
    assert.deepEqual(classifyPlaceQuery('Peak 13,762'), { kind: 'name', query: { name: 'Peak 13,762' } });
    assert.deepEqual(classifyPlaceQuery('Peak 13,762, CO'), { kind: 'name', query: { name: 'Peak 13,762', locality: 'CO' } });
    assert.deepEqual(classifyPlaceQuery('Lake Serene,WA'), { kind: 'name', query: { name: 'Lake Serene', locality: 'WA' } });
    assert.deepEqual(classifyPlaceQuery('Glacier Peak'), { kind: 'name', query: { name: 'Glacier Peak' } });
    assert.deepEqual(classifyPlaceQuery('Lake Serene, Snohomish, WA'), { kind: 'name', query: { name: 'Lake Serene', locality: 'Snohomish, WA' } });
    assert.deepEqual(classifyPlaceQuery('creek: Fryingpan, WA'), { kind: 'name', query: { name: 'Fryingpan', type: 'waterway', locality: 'WA' } });
    assert.deepEqual(classifyPlaceQuery('Mountain passes'), { kind: 'name', query: { name: '', type: 'pass' } });
});

test('Wikidata aliases and a locality join only to IDs in the same snapshot', () => {
    const row = (id: string, field: string, value: string) => '<http://www.wikidata.org/entity/' + id + '>\t"' + field + '"\t' + value;
    const exportText = ['?item\t?kind\t?value', row('Q1', 'alias', '"Mt. Hóod"@en'), row('Q1', 'alias', '"フッド山"@ja'),
        row('Q1', 'region', '"Oregon"@en'), row('Q1', 'country', '"United States"@en'), row('Q2', 'alias', '"Unmapped"@en')].join('\n');
    const snapshot = buildPeakSearch(exportText, [peak(1, 'Mount Hood')], date);
    assert.deepEqual(snapshot, { version: 1, date, rows: [[1, 'Oregon, United States', ['フッド山']]] });
    assert.deepEqual(readSearchMetadata(snapshot, date).get(1), [1, 'Oregon, United States', ['フッド山']]);
    assert.throws(() => readSearchMetadata(snapshot, '2026-11-30'), /Invalid summit search metadata/);
});

test('local ranking applies locality and dateline bounds before ranking or truncation', () => {
    const mountains = [peak(1, 'Mount Example', 179.5), peak(2, 'Mount Example', -179.5), peak(3, 'Mount Example', 45),
        peak(4, 'Example Mountain', 179.6)];
    const metadata = readSearchMetadata({ version: 1, date, rows: [[2, 'Western Region', []], [4, null, ['Mount Example']]] }, date);
    const lookup = createSummitSearch(mountains, metadata, date);
    const area = searchBounds({ west: 179, east: 181, south: 44, north: 46 });
    assert.deepEqual(area, { west: 179, east: -179, south: 44, north: 46 });
    const query = { name: 'Mt. Example' };
    assert.deepEqual(lookup(query, area, { lat: 45, lon: -179.8 }).map(hit => hit.key), ['peak-2', 'peak-1', 'peak-4']);
    assert.deepEqual(lookup({ ...query, locality: 'western' }, null, null).map(hit => hit.key), ['peak-2']);
    assert.deepEqual(lookup({ name: '', type: 'mountain' }, area, null).map(hit => hit.key), ['peak-1', 'peak-2', 'peak-4']);
    assert.deepEqual(lookup({ name: '', type: 'lake' }, area, null), []);
});

test('the shipped snapshot finds distant, accented, localized, numeric and misspelled summits', async () => {
    const load = async (name: string) => JSON.parse(await readFile(new URL('../../src/maps/standalone/' + name, import.meta.url), 'utf8')) as unknown;
    const catalog = readPeakCatalog(await load('peak-catalog.json'));
    const metadata = readSearchMetadata(await load('peak-search.json'), catalog.date);
    assert.ok(metadata.size >= catalog.size * .7);
    const lookup = createSummitSearch(catalog.all(), metadata, catalog.date);
    const samples = [
        ['Tahoma', 'Mount Rainier'], ['雷尼爾山', 'Mount Rainier'], ['珠穆朗玛峰', 'Mount Everest'], ['सगरमाथा', 'Mount Everest'],
        ['K2', 'K2'], ['Aconcagua', 'Aconcagua'], ['Aoraki', 'Aoraki / Mount Cook'], ['Djebel Chelia', 'Djebel Chélia'],
        ['Mont Blanc', 'Mont Blanc'], ['Denali', 'Denali'], ['13,762', 'Peak 13,762'], ['Peak 13,762', 'Peak 13,762'], ['Bainier', 'Mount Rainier'], ['Rainer', 'Mount Rainier'],
        ['Mount Fuji', 'Mount Fuji'], ['富士山', 'Mount Fuji'], ['Fujiyama', 'Mount Fuji'],
    ];
    for (const [name, expected] of samples) {
        const shown = lookup({ name }, null, null).slice(0, 5).map(hit => hit.name);
        assert.ok(shown.includes(expected), name + ': ' + shown.join(', '));
    }
    // Without a view preference, a canonical-name prefix outranks an alias
    // prefix (Rainbow Mountain is an alias of Vinicunca) and higher summits
    // break the remaining ties rather than catalog IDs.
    const rain = lookup({ name: 'rain' }, null, null).map(hit => hit.name);
    assert.equal(rain[0], 'Mount Rainier', rain.join(', '));
    assert.ok(!rain.slice(0, 5).includes('Vinicunca'), rain.join(', '));
    assert.ok(lookup({ name: 'rainbow' }, null, null).some(hit => hit.name === 'Vinicunca'));
    for (const locality of ['Washington', 'WA', 'US', 'USA']) {
        assert.equal(lookup({ name: 'Rainier', locality }, null, null)[0]?.name, 'Mount Rainier');
    }
});

test('the online protocol accepts supported polar places and rejects invalid or duplicate identities', () => {
    const place = { id: 11, kind: 'lake', name: 'Fixture lake', latitude: 87, longitude: 180, match: 0 };
    const message = { version: 1, dataset: date, truncated: false, results: [place] };
    const result = readPlaceReply(message);
    assert.deepEqual(result?.rows[0].point, { lat: 87, lon: -180 });
    assert.equal(readPlaceReply({ ...message, version: 2 }), null);
    for (const bad of [{ ...place, latitude: 91 }, { ...place, kind: 'mixed' }, { ...place, id: -1 },
        { ...place, peakbaggerId: 2296 }, { ...place, kind: 'mountain', peakbaggerId: 1_000_000_000 }, { ...place, name: '\x00hello' }]) {
        assert.throws(() => readPlaceReply({ ...message, results: [bad] }), /Invalid place search result/);
    }
    assert.throws(() => readPlaceReply({ ...message, results: [place, place] }), /Invalid place search result/);
    assert.equal(validSearchEndpoint('https://search.example.test/v1/place-search'), 'https://search.example.test/v1/place-search');
    assert.equal(validSearchEndpoint('http://search.example.test/v1/place-search'), null);
    assert.equal(validSearchEndpoint('https://user@search.example.test/v1/place-search'), null);
    assert.equal(validSearchEndpoint('https://search.example.test/v1/place-search?leak=1'), null);
});
