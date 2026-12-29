// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { box, canadianBodies, DAY } from '../helpers/avalanche-fixture.mts';
import { FORECAST_LIMITS, FORECAST_PROVIDERS } from '../../src/avalanche/forecast-providers.ts';
import { forecastShapes, readForecastDrawing } from '../../src/avalanche/forecast-shapes.ts';

const now = Date.parse('2026-12-29T06:00:00Z');
const zones = () => FORECAST_PROVIDERS[0].read(canadianBodies([{ id: 'a', title: 'A', box: [-124, 49, -122, 51] }], now));
const view = { visible: true, opacity: 40, outlineOnly: false }, shape = { level: 3, polygons: [[box(-122, 46, -121, 47)]] };

test('shapes keep their identity until a rating or a boundary changes', () => {
    const source = zones(), first = forecastShapes(source, now);
    assert.deepEqual(first.map(({ level }) => level), [3]); assert.equal(forecastShapes(source, now + 1000, first), first);
    const expired = forecastShapes(source, now + DAY, first); assert.notEqual(expired, first); assert.equal(expired[0].level, 0);
    assert.notEqual(forecastShapes(zones(), now, first), first, 'a refreshed boundary is a new drawing'); assert.deepEqual(forecastShapes([], now, first), []);
});
test('a posted drawing keeps only what is drawn', () => {
    assert.deepEqual(readForecastDrawing({ view: { ...view, extra: 1 }, shapes: [{ ...shape, name: 'x', url: 'https://example.com' }] }), { view, shapes: [shape] });
    assert.deepEqual(readForecastDrawing({ view }), { view }, 'a style change needs no boundaries');
});
test('an invalid drawing is refused whole', () => {
    const ring = box(-122, 46, -121, 47), far = Array.from({ length: FORECAST_LIMITS.vertices * 2 }, () => [0, 0]);
    for (const shapes of [null, {}, [null], [{ level: 6, polygons: [[ring]] }], [{ level: 2.5, polygons: [[ring]] }], [{ level: 3 }], [{ level: 3, polygons: [[ring.slice(1)]] }],
        [{ level: 3, polygons: [[[...ring.slice(0, 4), [NaN, 46]]]] }], [{ level: 3, polygons: [[[[999, 0], [1, 0], [1, 1], [999, 0]]]] }],
        [shape, { level: 3, polygons: [[far]] }], Array.from({ length: FORECAST_LIMITS.zones * 2 + 1 }, () => shape)]) assert.equal(readForecastDrawing({ view, shapes }), null);
    for (const bad of [null, {}, { ...view, opacity: '40' }, { ...view, opacity: 101 }, { ...view, opacity: NaN }]) assert.equal(readForecastDrawing({ view: bad }), null);
});

test('a page cannot slip missing geometry or oversized lists into the 3D frame', () => {
    const polygons = [[box(-122, 46, -121, 47)]], hole = (list: unknown[]) => { list.length++; return list; };
    const read = (shapes: unknown) => readForecastDrawing({ view, shapes });
    assert.ok(read([{ level: 3, polygons }]));
    assert.equal(read(hole([{ level: 3, polygons }])), null);
    for (const sparse of [hole([...polygons]), [hole([...polygons[0]])], [[hole([...polygons[0][0]])]], new Array(200000)]) assert.equal(read([{ level: 3, polygons: sparse }]), null);
});
