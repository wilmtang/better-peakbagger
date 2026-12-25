/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { loadBundledPlaces } from '../../src/maps/places-data/bundled.ts';
import dataset from '../../src/maps/places-data/bundled/dataset.json' with { type: 'json' };
import { PLACE_DATA_KINDS } from '../../src/maps/places-data/format.ts';
import { classifyPlaceQuery, searchBounds } from '../../src/maps/standalone/place-search-model.ts';
import queries from '../fixtures/place-search/worldwide.json' with { type: 'json' };

const file = (name: string) => readFile(new URL('../../dist/map/places/' + name + '.bin.gz', import.meta.url));

test('the shipped offline tables preserve every feature family, alias and crosswalk link', async () => {
    const rows = gunzipSync(await file('rows'));
    const names = gunzipSync(await file('names'));
    const n = dataset.places;
    assert.ok(n > 2_200_000 && dataset.aliases > 950_000 && dataset.linked > 6_000);
    assert.equal(rows.length, n * 19);
    const counts = Object.fromEntries(PLACE_DATA_KINDS.map(kind => [kind, 0]));
    let aliases = 0, linked = 0, previous = 0, offset = 0;
    for (let i = 0; i < n; i++) {
        const id = rows.readUInt32BE(i * 4);
        if (id <= previous) assert.fail('Duplicate or unsorted GeoNames ID ' + id);
        previous = id;
        const kind = PLACE_DATA_KINDS[rows[10 * n + i]];
        counts[kind]++;
        const end = offset + rows.readUInt16BE(17 * n + 2 * i);
        let separators = 0;
        for (; offset < end; offset++) {
            if (names[offset] !== 9) continue;
            if (++separators === 1 && names[offset + 1] !== 9) {
                if (kind !== 'mountain') assert.fail('Crosswalk links a non-mountain');
                linked++;
            }
        }
        if (separators < 2) assert.fail('Missing place labels');
        aliases += separators - 2;
    }
    assert.equal(offset, names.length);
    assert.deepEqual(counts, dataset.counts);
    assert.equal(aliases, dataset.aliases);
    assert.equal(linked, dataset.linked);
});

test('the packaged index answers the worldwide corpus, qualifiers, categories and wrapped map bounds', async () => {
    const search = await loadBundledPlaces(file);
    const lookup = (input: string) => {
        const parsed = classifyPlaceQuery(input);
        assert.equal(parsed.kind, 'name', input);
        return search({ version: 1, ...parsed.query }, null);
    };
    assert.equal(queries.length, 59);
    const misses = [];
    for (const { query, ids } of queries) {
        const { rows } = await lookup(query);
        if (!rows.some(row => row.source.kind === 'geonames' && ids.includes(row.source.id))) misses.push(query);
        assert.equal(new Set(rows.map(row => row.key)).size, rows.length);
        assert.ok(rows.length <= 12);
    }
    assert.deepEqual(misses, []);
    assert.equal((await lookup('Lake Como')).rows[0].key, 'geo-3178228');
    assert.ok((await lookup('Lake Serene, near Index, WA')).rows.some(row => row.locality === 'near Index, WA'));
    await assert.rejects(search({ version: 1, name: 'cre' }, null, () => true), /Superseded query/);
    const serene = await lookup('lake: Serene, WA, USA');
    assert.ok(serene.rows.some(row => row.name === 'Lake Serene'));
    assert.ok(serene.rows.every(row => row.kind === 'lake' && row.locality?.includes('WA')));
    assert.ok((await lookup('Mt Rainier, WA')).rows.some(row => row.source.kind === 'geonames' && row.source.peakbaggerId === 2296));
    const bounds = searchBounds({ west: 178, east: 182, south: -19, north: -16 })!;
    const rivers = await search({ version: 1, name: '', type: 'waterway', bounds }, { lat: -17, lon: 179 });
    assert.ok(rivers.truncated && rivers.rows.length === 12);
    assert.ok(rivers.rows.every(row => row.kind === 'waterway' && Math.abs(row.point.lon) >= 178
        && row.point.lat >= -19 && row.point.lat <= -16));
    assert.deepEqual((await lookup('Glacier: Emmons, France')).rows, []);
    assert.equal((await lookup('lakes, Washington')).rows.length, 12);
    assert.deepEqual((await lookup('lakes')).rows, []);
});

test('a corrupt packaged table cannot supply partial results', async () => {
    await assert.rejects(loadBundledPlaces(async () => new Uint8Array(1)), /Incorrect place data/);
});
