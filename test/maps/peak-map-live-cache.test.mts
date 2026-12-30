// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import { waitForCondition } from '../../scripts/browser-verification-fixtures.mts';
import { MAX_VIEW_PEAKS, readPeakCatalog, type CatalogRow, type PeakBounds } from '../../src/maps/standalone/peak-catalog.ts';
import { LIVE_CACHE_MS, createLivePeakCache, type CachedArea, type LivePeakRow } from '../../src/maps/standalone/peak-map-live-cache.ts';
import { LIVE_AREAS_DB, createLiveAreaStore } from '../../src/maps/standalone/peak-map-live-store.ts';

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

test('a distant match is a wrong Wikidata link, so the two peaks stay apart', () => {
    const catalog = catalogOf(jimHill), cache = createLivePeakCache();
    const home = box(-121.1, 47.7, -120.9, 47.8), away = box(-106.6, 39.4, -106.4, 39.6);
    cache.add([{ bounds: away, peaks: [row(2164, 39.5, -106.5)] }]);
    assert.deepEqual(cache.inView(home, catalog.inView(home)!, catalog), catalog.inView(home));
    const { peaks: [peak] } = cache.inView(away, catalog.inView(away)!, catalog);
    assert.deepEqual([peak.name, peak.item, peak.elevation], ['Live 2164', null, null]);
    assert.equal(cache.locate(catalog.get(2164)!), catalog.get(2164), 'search still opens the bundled summit');
});

test('random views always match the newest reply for every point', () => {
    let clock = 1_000_000, seed = 7;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const cache = createLivePeakCache({ now: () => clock }), catalog = catalogOf(jimHill);
    const world = Array.from({ length: 3000 }, (_, index) => row(-1 - index, random() * 2, random() * 2));
    const answered = new Map<number, boolean>();
    for (let step = 0; step < 400; step++) {
        clock++;
        const west = random() * 1.6, south = random() * 1.6, size = .02 + random() * .35, view = box(west, south, west + size, south + size);
        const inside = world.filter(item => item.latitude >= south && item.latitude <= south + size && item.longitude >= west && item.longitude <= west + size);
        // Peakbagger drops and restores peaks between replies.
        for (const item of inside) answered.set(item.id, random() > .1);
        cache.add([{ bounds: view, peaks: inside.filter(item => answered.get(item.id)) }]);
        assert.equal(cache.covers(view), true);
        const wide = box(west / 2, south / 2, west / 2 + 1, south / 2 + 1);
        assert.equal(cache.inView(wide, { peaks: [], total: 0 }, catalog).total, world.filter(item => answered.get(item.id)
            && item.latitude >= wide.south && item.latitude <= wide.north && item.longitude >= wide.west && item.longitude <= wide.east).length);
    }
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
    assert.equal(cache.covers(box(179.6, 50.6, 180, 51)), true, 'a view that ends on the line');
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

test('panning trims older areas instead of piling them up', () => {
    let clock = 1_000_000;
    const cache = createLivePeakCache({ now: () => clock }), catalog = catalogOf(jimHill);
    for (let step = 0; step < 1500; step++) {
        clock++;
        const west = (step % 50) * .01;
        cache.add([{ bounds: box(west, 0, west + .2, .1), peaks: [row(-1 - step, .05, west + .1)] }]);
    }
    assert.equal(cache.covers(box(0, 0, .69, .1)), true, 'the whole strip is still known');
    assert.equal(cache.inView(box(0, 0, .69, .1), { peaks: [], total: 0 }, catalog).total <= 50, true, 'replaced peaks are gone');
});

test('areas last a week across map tabs, and expired or damaged ones are deleted', async () => {
    const factory = new IDBFactory(), store = createLiveAreaStore(factory);
    let clock = 1_000_000;
    const open = () => new Promise<ReturnType<typeof createLivePeakCache>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Nothing was restored.')), 2000);
        const cache = createLivePeakCache({ store, now: () => clock, onRestore() { clearTimeout(timer); resolve(cache); } });
    });
    const saved = async () => { let value: unknown; await store.update(current => { value = current; return undefined; }); return value as CachedArea[]; };
    const first = createLivePeakCache({ store, now: () => clock }), second = createLivePeakCache({ store, now: () => clock });
    // Saved together: neither tab may drop the other's reply.
    first.add([{ bounds: box(0, 0, 1, 1), peaks: [row(-1, .5, .5)] }]);
    second.add([{ bounds: box(2, 0, 3, 1), peaks: [] }]);
    await waitForCondition(saved, { description: 'both areas saved', timeoutMs: 2000, intervalMs: 5, isReady: value => value?.length === 2 });
    clock += LIVE_CACHE_MS;
    const later = await open();
    assert.equal(later.covers(box(0, 0, 1, 1)) && later.covers(box(2, 0, 3, 1)), true);

    await store.update(current => [...current as CachedArea[], { at: clock, bounds: box(4, 0, 5, 1), peaks: [{ id: 'x' }] }, null,
        { at: clock + 1, bounds: box(6, 0, 7, 1), peaks: [] }, { at: clock, bounds: box(8, 0, 9, 1), peaks: [] }]);
    const repaired = await open();
    assert.deepEqual([4, 6, 8].map(west => repaired.covers(box(west, 0, west + 1, 1))), [false, false, true]);
    clock++;
    await open();
    assert.deepEqual((await saved()).map(area => area.bounds.west), [8]);
});

test('areas saved before lookups were capped are cleared once', async () => {
    const factory = new IDBFactory();
    await new Promise<void>((resolve, reject) => {
        const request = factory.open(LIVE_AREAS_DB, 1);
        request.onerror = () => reject(request.error);
        request.onupgradeneeded = () => {
            request.result.createObjectStore('areas').put([{ at: Date.now(), bounds: box(-122.3, 47, -119.66, 48.35), peaks: [] }], 'current');
        };
        request.onsuccess = () => { request.result.close(); resolve(); };
    });
    const read = async () => { let value: unknown; await createLiveAreaStore(factory).update(saved => { value = saved; return undefined; }); return value; };
    assert.equal(await read(), undefined);
    await createLiveAreaStore(factory).update(() => ['kept']);
    assert.deepEqual(await read(), ['kept'], 'later openings keep new areas');
});

test('a reply that beats the restore wins over the saved area', async () => {
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    let restored = 0;
    const cache = createLivePeakCache({ now: () => 2_000_000, onRestore() { restored++; }, store: { async update(change) {
        await held;
        change([{ at: 1_000_000, bounds: box(0, 0, 2, 1), peaks: [row(-1, .5, .5), row(-2, .5, 1.5)] }]);
    } } });
    cache.add([{ bounds: box(0, 0, 1, 1), peaks: [row(-3, .5, .5)] }]);
    release();
    await waitForCondition(() => restored, { description: 'restore', timeoutMs: 1000, intervalMs: 5 });
    assert.deepEqual(cache.inView(box(0, 0, 2, 1), { peaks: [], total: 0 }, catalogOf(jimHill)).peaks.map(peak => peak.id), [-2, -3]);
});

test('the oldest rows leave first', () => {
    let clock = 1_000_000;
    const cache = createLivePeakCache({ now: () => clock });
    for (const west of [10, 12]) {
        clock++;
        cache.add([{ bounds: box(west, 10, west + 1, 11), peaks: Array.from({ length: 20_000 }, (_, index) => row(-1 - index, 10.5, west + .5)) }]);
    }
    assert.deepEqual([10, 12].map(west => cache.covers(box(west, 10, west + 1, 11))), [false, true]);
});

test('storage failures leave the page cache working', async () => {
    const cache = createLivePeakCache({ store: { update: async () => { throw new Error('blocked'); } } });
    cache.add([{ bounds: box(0, 0, 1, 1), peaks: [] }]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(cache.covers(box(0, 0, 1, 1)), true);
});
