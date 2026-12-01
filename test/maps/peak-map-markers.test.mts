// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_VIEW_PEAKS, type MapPeak } from '../../src/maps/standalone/peak-catalog.ts';
import { carryLivePeaks } from '../../src/maps/standalone/peak-map-markers.ts';

const peak = (id: number, latitude: number, longitude: number): MapPeak => ({
    id, item: null, name: 'Peak ' + id, latitude, longitude, elevation: null, prominence: null, unitedStates: false,
});

test('carried live peaks stay only in view, outside the catalog and under the cap', () => {
    const bundled = { peaks: [peak(1, 51, 179.9)], total: 1 };
    const previous = [peak(1, 51, 179.9), peak(-2, 51, -179.9), peak(-3, 51, 170), peak(-4, 60, 179.95)];
    const across = { west: 179.5, east: -179.5, south: 50.5, north: 51.5 };
    assert.deepEqual(carryLivePeaks(bundled, previous, id => id > 0, across).peaks.map(item => item.id), [1, -2]);
    assert.equal(carryLivePeaks(bundled, previous, id => id > 0, across).total, 2);
    assert.equal(carryLivePeaks(bundled, previous, id => id > 0, { west: 0, east: 1, south: 0, north: 1 }), bundled);
    const full = { peaks: Array.from({ length: MAX_VIEW_PEAKS }, (_, index) => peak(index + 1, 51, 179.9)), total: 900 };
    assert.equal(carryLivePeaks(full, previous, id => id > 0, across), full);
});
