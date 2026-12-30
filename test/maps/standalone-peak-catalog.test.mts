// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { buildPeakCatalog } from '../../scripts/refresh-peak-catalog.mts';
import { MAX_VIEW_PEAKS, peakQueryBounds, peakViewportBoxes, readPeakCatalog } from '../../src/maps/standalone/peak-catalog.ts';

const fixture = (peaks: unknown[]) => ({ version: 1, date: '2026-11-29', peaks });
const row = (id: number, lon: number, prominence: number | null = null) => [id, `Q${Math.abs(id)}`, 'Peak', 51, lon, null, prominence, false];
const header = '?item\t?peak\t?point\t?label\t?height\t?heightUnit\t?country\t?prominence\t?prominenceUnit';
const entity = (id: number) => id ? `<http://www.wikidata.org/entity/Q${id}>` : '';
const exportRow = (qid: number, id: string, lon: number, height: string, unit: number, country: number) =>
    [entity(qid), JSON.stringify(id), `"Point(${lon} 51)"^^<http://www.opengis.net/ont/geosparql#wktLiteral>`,
        '"Peak"@en', height, entity(unit), entity(country), '', ''].join('\t');

test('refresh rejects ambiguous IDs and Earth coordinates and keeps optional quantities separate', () => {
    const result = buildPeakCatalog([header,
        exportRow(1, '2296', 178, '100', 3710, 30),
        exportRow(1, '2296', 178, '31', 11573, 16),
        exportRow(2, '002', -179, '100', 3710, 30),
        exportRow(3, '2', -179, '100', 3710, 30),
        exportRow(4, '-4', -179, '100', 3710, 30),
        exportRow(5, '5', -179, '100', 11573, 30),
        exportRow(5, '5', -175, '100', 11573, 30),
        exportRow(6, '6', 1, '', 0, 0).replace('Point(', '<http://www.wikidata.org/entity/Q111> Point('),
        exportRow(7, '7', 2, '', 0, 0),
        exportRow(7, '8', 2, '', 0, 0),
        // Two items share an ID: dropped unless the ID pins one of them.
        exportRow(9, '9', 3, '', 0, 0),
        exportRow(10, '9', 3, '', 0, 0),
        exportRow(11397889, '10882', 4, '', 0, 0),
        exportRow(39231, '10882', 4, '3776', 11573, 17),
    ].join('\n'), '2026-11-29');
    assert.deepEqual(result.peaks, [
        [-4, 'Q4', 'Peak', 51, -179, 30.48, null, true],
        [2296, 'Q1', 'Peak', 51, 178, null, null, false],
        [10882, 'Q39231', 'Peak', 51, 4, 3776, null, false],
    ]);
    assert.throws(() => buildPeakCatalog(header + '\ntruncated', '2026-11-29'), /Incomplete/);
    assert.throws(() => buildPeakCatalog(header, '2026-02-31'), /date/);
});

test('viewport handles signed IDs, wrapping and a peak on the date line', () => {
    const catalog = readPeakCatalog(fixture([row(1, 179.8), row(-2, -179.8), row(3, 180), row(4, -176)]));
    const read = (west: number, east: number) => catalog.inView({ west, east, south: 50, north: 52 });
    assert.deepEqual(read(179, 181)?.peaks.map(peak => peak.id), [-2, 1, 3]);
    assert.deepEqual(read(-181, -179), read(179, 181));
    assert.deepEqual(read(179, -179), read(179, 181));
    assert.deepEqual(read(179, 180)?.peaks.map(peak => peak.id), [1, 3]);
    assert.equal(read(-10, 10), null);
    assert.throws(() => readPeakCatalog(fixture([row(1, 1), row(1, 2)])), /duplicate/);
});

test('viewport retains the most prominent mapped peaks when capped', () => {
    const catalog = readPeakCatalog(fixture(Array.from({ length: 410 }, (_, index) => row(index + 1, 0, index === 409 ? 1000 : null))));
    const result = catalog.inView({ west: -1, east: 1, south: 50, north: 52 });
    assert.equal(result?.total, 410);
    assert.equal(result?.peaks.length, MAX_VIEW_PEAKS);
    assert.ok(result?.peaks.some(peak => peak.id === 410));
});

test('checked-in catalog maps known IDs and contains worldwide peaks', async () => {
    const catalog = readPeakCatalog(JSON.parse(await readFile(new URL('../../src/maps/standalone/peak-catalog.json', import.meta.url), 'utf8')));
    assert.ok(catalog.size >= 5000);
    for (const [id, item, latitude, longitude] of [[2296, 'Q194057', 46.8517, -121.7603], [10640, 'Q513', 27.9881, 86.925],
        [10882, 'Q39231', 35.3606, 138.7275]] as const) {
        const rows = catalog.inView({ west: longitude - .02, east: longitude + .02, south: latitude - .02, north: latitude + .02 });
        assert.equal(rows?.peaks.find(peak => peak.id === id)?.item, item);
    }
});

test('a steep tilt keeps peak queries within 3 degrees of the camera, across the date line', () => {
    const level = { west: -121.9, east: -121.6, south: 46.7, north: 47 };
    assert.equal(peakQueryBounds(level, { lat: 46.85, lon: -121.76 }), level);
    const tilted = peakQueryBounds({ west: -126, east: -117, south: 46.7, north: 55 }, { lat: 47, lon: -121.76 });
    assert.deepEqual(peakViewportBoxes(tilted).length, 1);
    assert.ok(Math.abs(tilted.west - -124.76) < 1e-6 && Math.abs(tilted.east - -118.76) < 1e-6, JSON.stringify(tilted));
    assert.equal(tilted.south, 46.7);
    assert.ok(Math.abs(tilted.north - 50) < 1e-6);
    const span = { width: .99, height: .44 };
    assert.equal(peakQueryBounds(level, { lat: 46.85, lon: -121.76 }, span), level);
    const near = peakQueryBounds({ west: -123, east: -120, south: 46.8, north: 48 }, { lat: 46.9, lon: -121.76 }, span);
    assert.ok(near.east - near.west <= .99 && near.north - near.south <= .44 && near.south === 46.8 && near.west < -121.76 && near.east > -121.76,
        JSON.stringify(near));
    const dateline = peakQueryBounds({ west: 170, east: -170, south: 50, north: 52 }, { lat: 51, lon: 179 });
    assert.equal(peakViewportBoxes(dateline).length, 2, JSON.stringify(dateline));
    assert.ok(Math.abs(dateline.west - 176) < 1e-6 && Math.abs(dateline.east - -178) < 1e-6, JSON.stringify(dateline));
});
