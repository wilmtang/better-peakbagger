// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForCondition } from '../../scripts/browser-verification-fixtures.mts';
import { MAX_VIEW_PEAKS, readPeakCatalog, type CatalogRow, type PeakBounds } from '../../src/maps/standalone/peak-catalog.ts';
import { LIVE_CACHE_KEY, LIVE_CACHE_MS, createLivePeakCache, type LivePeakRow } from '../../src/maps/standalone/peak-map-live-cache.ts';

const box = (west: number, south: number, east: number, north: number): PeakBounds => ({ west, south, east, north });
const row = (id: number, latitude: number, longitude: number, prominence = 0): LivePeakRow => ({ id, name: 'Live ' + id, latitude, longitude, prominence });
const catalogOf = (...rows: CatalogRow[]) => readPeakCatalog({ version: 1, date: '2026-11-29', peaks: rows });
const jimHill: CatalogRow = [2164, 'Q49039819', 'Jim Hill Mountain', 47.7379, -121.0107, 2062, null, true];

test('Peakbagger places a bundled peak and the bundle keeps its name and details', () => {
    const catalog = catalogOf(jimHill), cache = createLivePeakCache();
    const view = box(-121.1, 47.7, -120.9, 47.8), bundled = catalog.inView(view)!;
    assert.equal(cache.inView(view, bundled, catalog), bundled, 'an empty cache changes nothing');
    cache.add([{ bounds: view, peaks: [row(2164, 47.73777, -121.00993), row(-9, 47.75, -121)] }]);
    const { peaks, total } = cache.inView(view, bundled, catalog);
    assert.deepEqual(peaks[0], { ...bundled.peaks[0], latitude: 47.73777, longitude: -121.00993 });
    assert.deepEqual([peaks.length, peaks[1].name, total], [2, 'Live -9', 2]);
    assert.equal(cache.locate(bundled.peaks[0]).longitude, -121.00993, 'search opens the same position');
});

test('a corrected position decides which view a bundled peak belongs to', () => {
    const catalog = catalogOf(jimHill), cache = createLivePeakCache();
    const west = box(-121.03, 47.72, -121.01, 47.75), east = box(-121.01, 47.72, -120.99, 47.75);
    cache.add([{ bounds: box(-121.03, 47.72, -120.99, 47.75), peaks: [row(2164, 47.73777, -121.00993)] }]);
    assert.deepEqual(cache.inView(west, catalog.inView(west)!, catalog), { peaks: [], total: 0 });
    const moved = cache.inView(east, catalog.inView(east)!, catalog);
    assert.deepEqual([moved.peaks[0].name, moved.peaks[0].elevation, moved.total], ['Jim Hill Mountain', 2062, 1]);
});

test('areas together cover a view, and a gap between them does not', () => {
    const cache = createLivePeakCache();
    cache.add([{ bounds: box(0, 0, 1, 1), peaks: [] }]);
    assert.equal(cache.covers(box(.2, .2, .8, .8)), true, 'zooming in');
    assert.equal(cache.covers(box(-1e-9, 1e-9, 1 + 1e-9, 1)), true, 'panning back within rounding');
    assert.equal(cache.covers(box(.5, 0, 1.5, 1)), false, 'panning onto new ground');
    cache.add([{ bounds: box(1.1, 0, 2, 1), peaks: [] }]);
    assert.equal(cache.covers(box(.5, 0, 1.5, 1)), false, 'a strip between areas is still unknown');
    cache.add([{ bounds: box(.9, 0, 1.2, 1), peaks: [] }]);
    assert.equal(cache.covers(box(.5, 0, 1.5, 1)), true);
    assert.equal(cache.covers(box(0, 0, 10, 1)), false, 'too wide to look up');
});

test('a view across the antimeridian is covered by its two areas', () => {
    const cache = createLivePeakCache(), view = box(179.5, 50.5, -179.5, 51.5), catalog = catalogOf(jimHill);
    cache.add([{ bounds: box(179.5, 50.5, 180, 51.5), peaks: [row(-1, 51, 179.9)] }]);
    assert.equal(cache.covers(view), false);
    cache.add([{ bounds: box(-180, 50.5, -179.5, 51.5), peaks: [row(-2, 51, -179.9)] }]);
    assert.equal(cache.covers(view), true);
    assert.deepEqual(cache.inView(view, { peaks: [], total: 0 }, catalog).peaks.map(peak => peak.id), [-1, -2]);
});

test('the newest area answers for its ground until it expires', () => {
    let clock = 1_000_000;
    const cache = createLivePeakCache({ now: () => clock }), catalog = catalogOf(jimHill), wide = box(0, 0, 1, 1);
    const ids = () => cache.inView(wide, { peaks: [], total: 0 }, catalog).peaks.map(peak => peak.id);
    cache.add([{ bounds: wide, peaks: [row(-1, .5, .5), row(-2, .9, .9)] }]);
    clock += 1000;
    cache.add([{ bounds: box(.4, .4, .6, .6), peaks: [row(-3, .5, .5)] }]);
    assert.deepEqual(ids(), [-2, -3], 'a peak missing from the newer reply is gone');
    clock += LIVE_CACHE_MS;
    assert.deepEqual(ids(), [-3]);
    assert.equal(cache.covers(wide), false);
    clock += 1001;
    assert.deepEqual(ids(), []);
});

test('live-only peaks fill the space bundled peaks leave, by prominence', () => {
    const cache = createLivePeakCache(), view = box(0, 0, 1, 1);
    const catalog = catalogOf(...Array.from({ length: MAX_VIEW_PEAKS + 5 }, (_, index): CatalogRow =>
        [index + 1, 'Q' + (index + 1), 'Peak ' + index, .5, .5, null, index, false]));
    cache.add([{ bounds: view, peaks: [row(1, .5, .5), row(-1, .5, .5, 9000)] }]);
    const full = cache.inView(view, catalog.inView(view)!, catalog);
    assert.deepEqual([full.peaks.length, full.total], [MAX_VIEW_PEAKS, MAX_VIEW_PEAKS + 6]);
    assert.equal(full.peaks.some(peak => peak.id < 0), false);
    const open = cache.inView(view, { peaks: [], total: 0 }, catalogOf(jimHill));
    assert.deepEqual(open.peaks.map(peak => peak.id).sort(), [-1, 1]);
});

test('the browser session keeps areas for the next map tab and bounds them', async () => {
    const saved: Record<string, unknown> = {};
    const storage = {
        async get() { return structuredClone(saved); },
        async set(values: Record<string, unknown>) { Object.assign(saved, structuredClone(values)); },
    } as unknown as Pick<chrome.storage.StorageArea, 'get' | 'set'>;
    const count = () => (saved[LIVE_CACHE_KEY] as unknown[] | undefined)?.length ?? 0;
    const first = createLivePeakCache({ storage }), second = createLivePeakCache({ storage });
    first.add([{ bounds: box(0, 0, 1, 1), peaks: [row(-1, .5, .5)] }]);
    await waitForCondition(count, { description: 'first tab saved', timeoutMs: 1000, intervalMs: 5, isReady: value => value === 1 });
    second.add([{ bounds: box(2, 0, 3, 1), peaks: [] }]);
    await waitForCondition(count, { description: 'second tab keeps the first tab’s area', timeoutMs: 1000, intervalMs: 5, isReady: value => value === 2 });
    let restored = 0;
    const third = createLivePeakCache({ storage, onRestore() { restored++; } });
    await waitForCondition(() => restored, { description: 'restore', timeoutMs: 1000, intervalMs: 5 });
    assert.equal(third.covers(box(0, 0, 1, 1)) && third.covers(box(2, 0, 3, 1)), true);

    const many = Array.from({ length: 6000 }, (_, index) => row(-1 - index, 10.5, 10.5));
    third.add([{ bounds: box(10, 10, 11, 11), peaks: many }]);
    third.add([{ bounds: box(12, 10, 13, 11), peaks: many.map(item => ({ ...item, longitude: 12.5 })) }]);
    assert.equal(third.covers(box(12, 10, 13, 11)), true);
    assert.equal(third.covers(box(10, 10, 11, 11)), false, 'the oldest rows leave first');
});

test('storage failures leave the page cache working', async () => {
    const fail = async () => { throw new Error('blocked'); };
    const cache = createLivePeakCache({ storage: { get: fail, set: fail } as unknown as Pick<chrome.storage.StorageArea, 'get' | 'set'> });
    cache.add([{ bounds: box(0, 0, 1, 1), peaks: [] }]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(cache.covers(box(0, 0, 1, 1)), true);
});
