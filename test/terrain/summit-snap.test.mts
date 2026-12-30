// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The climb's own rules are pinned through the 3D frame in terrain-map.browser.mts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { LngLat } from 'maplibre-gl';
import { createSummitSnap } from '../../src/terrain/summit-snap.ts';

const METERS = 111320, peak = { id: 7, lon: 0, lat: 0 };
const coneMap = (northM: number) => {
    const map = { queries: 0, zoom: 13, readable: true, getZoom: () => map.zoom, getCenter: () => new LngLat(0, 0), queryTerrainElevation(at: unknown) {
        map.queries++;
        const [lon, lat] = at as [number, number];
        return map.readable ? 1000 - Math.hypot(lon * METERS, lat * METERS - northM) : null;
    } };
    return map;
};

test('a held position never reads terrain, and is the verdict once one exists', () => {
    const snap = createSummitSnap(), map = coneMap(40);
    assert.deepEqual(snap.held(peak), peak);
    map.readable = false;
    assert.deepEqual(snap.snap(map, peak), peak, 'unreadable terrain keeps the database point');
    assert.deepEqual(snap.held(peak), peak, 'and leaves nothing to hold');
    map.readable = true;
    const summit = snap.snap(map, peak);
    assert.ok(Math.abs(summit.lat * METERS - 40) < 5 && Math.abs(summit.lon * METERS) < 5, JSON.stringify(summit));
    const queries = map.queries;
    assert.deepEqual(snap.held(peak), summit);
    assert.deepEqual(snap.snap(map, peak), summit);
    assert.equal(map.queries, queries, 'a verdict for this zoom is reused');
});

test('a corrected database point or a cleared map starts over', () => {
    const snap = createSummitSnap(), map = coneMap(40), corrected = { ...peak, lat: 10 / METERS };
    snap.snap(map, peak);
    assert.deepEqual(snap.held(corrected), corrected);
    snap.clear();
    assert.deepEqual(snap.held(peak), peak);
});

test('a peak across the 180th meridian reads the world copy on screen and keeps its own longitude', () => {
    const across = { id: 8, lon: -179.99, lat: 0 }, asked: number[] = [];
    const map = { getZoom: () => 13, getCenter: () => new LngLat(179.99, 0), queryTerrainElevation(at: unknown) {
        const [lon, lat] = at as [number, number];
        asked.push(lon);
        return lon > 180 ? 1000 - Math.hypot((lon - 180.01) * METERS, lat * METERS - 40) : 0;
    } };
    const summit = createSummitSnap().snap(map, across);
    assert.ok(asked.every(lon => lon > 180), 'every read is on the drawn side');
    assert.ok(Math.abs(summit.lat * METERS - 40) < 5 && Math.abs(summit.lon - across.lon) * METERS < 5, JSON.stringify(summit));
});
