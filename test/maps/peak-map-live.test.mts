// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForCondition } from '../../scripts/browser-verification-fixtures.mts';
import { readPeakCatalog } from '../../src/maps/standalone/peak-catalog.ts';
import { createLivePeaks, type SettledView } from '../../src/maps/standalone/peak-map-live.ts';
import { LIVE_CACHE_MS } from '../../src/maps/standalone/peak-map-live-cache.ts';
import { livePeakBoxes, type LivePeakReply, type LivePeakViewport } from '../../src/maps/standalone/peak-map-markers.ts';
import type { PeakMapState } from '../../src/maps/standalone/peak-map-state.ts';

(globalThis as { window?: unknown }).window ??= globalThis;

const catalog = readPeakCatalog({ version: 1, date: '2026-11-29', peaks: [[2296, 'Q194057', 'Mount Rainier', 46.85, -121.76, 4392, 4027, true]] });
const livePeak = { id: -9, name: 'Fixture Summit', latitude: 46.87, longitude: -121.74, prominence: 10 };
const movedRainier = { id: 2296, name: 'Rainier', latitude: 46.8523, longitude: -121.7604, prominence: 4027 };
const at = (west: number): SettledView => ({ zoom: 12, center: { lat: 46.85, lon: west + .1 }, bounds: { west, east: west + .2, south: 46.75, north: 46.95 } });

test('a covered view is answered without a request until its area expires', async () => {
    const state: Pick<PeakMapState, 'liveVisible' | 'livePending' | 'liveLimited' | 'liveState' | 'status'> = {
        liveVisible: true, livePending: false, liveLimited: false, liveState: 'idle', status: 'ready',
    };
    let clock = 1_000_000, view = at(-121.85), sent = 0;
    let reply: LivePeakReply = { kind: 'ready', documents: ['fixture'], viaTab: false };
    const live = createLivePeaks({
        state, view: () => view, catalog: () => catalog, canRequest: () => true, render() {}, onPeaks() {}, now: () => clock,
        send: async message => {
            if ((message as { type: string }).type.endsWith('CANCEL')) return { kind: 'cancelled' };
            sent++; return reply;
        },
        read: current => [{ bounds: current.bounds, peaks: [livePeak, movedRainier] }],
    });
    const settle = (next: SettledView) => { view = next; live.viewChanged(next); live.queue(next, false, 0); };
    const seen = () => live.peaksFor(view, catalog.inView(view.bounds)!).peaks.map(peak => [peak.id, peak.longitude]);
    try {
        settle(at(-121.85));
        assert.equal(state.liveState, 'idle');
        await waitForCondition(() => state.liveState === 'ready', { description: 'first live reply', timeoutMs: 3000, intervalMs: 5 });
        assert.deepEqual(seen(), [[2296, -121.7604], [-9, -121.74]], 'Peakbagger positions the bundled peak');

        settle({ zoom: 13, center: { lat: 46.85, lon: -121.75 }, bounds: { west: -121.8, east: -121.7, south: 46.8, north: 46.9 } });
        assert.equal(state.liveState, 'ready', 'zooming in needs no lookup');
        assert.equal(state.livePending, false);

        reply = { kind: 'verify' };
        settle(at(-121.83));
        await waitForCondition(() => state.liveState === 'verify', { description: 'verify reply', timeoutMs: 3000, intervalMs: 5 });
        assert.equal(sent, 2, 'new ground is looked up');
        assert.deepEqual(seen(), [[2296, -121.7604], [-9, -121.74]], 'earlier answers outlast a verification');
        settle(at(-121.85));
        assert.equal(state.liveState, 'verify', 'the pause stays until Refresh');

        reply = { kind: 'ready', documents: ['fixture'], viaTab: false };
        live.retry(view);
        await waitForCondition(() => state.liveState === 'ready', { description: 'Refresh reply', timeoutMs: 3000, intervalMs: 5 });
        assert.equal(sent, 3, 'Refresh asks again for a covered view');

        clock += LIVE_CACHE_MS + 1;
        assert.deepEqual(seen(), [[2296, -121.76]]);
        settle(at(-121.85));
        await waitForCondition(() => sent === 4, { description: 'lookup after expiry', timeoutMs: 3000, intervalMs: 5 });
    } finally { live.dispose(); }
});

test('a cooldown recheck waits out a briefly busy map instead of being lost', async () => {
    const state: Pick<PeakMapState, 'liveVisible' | 'livePending' | 'liveLimited' | 'liveState' | 'status'> = {
        liveVisible: true, livePending: false, liveLimited: false, liveState: 'idle', status: 'ready',
    };
    const view = at(-121.85);
    let busy = false;
    const sent: string[] = [];
    const live = createLivePeaks({
        state, view: () => view, catalog: () => catalog, canRequest: () => !busy, render() {}, onPeaks() {},
        send: async message => {
            const { type } = message as { type: string };
            if (type.endsWith('CANCEL')) return { kind: 'cancelled' };
            sent.push(type);
            return sent.length === 1 ? { kind: 'limited', retryAt: Date.now() + 200 } : { kind: 'unavailable' };
        },
    });
    try {
        live.queue(view, false, 0);
        await waitForCondition(() => state.liveState === 'limited', { description: 'rate limit', timeoutMs: 3000, intervalMs: 5 });
        busy = true;
        await waitForCondition(() => state.liveState === 'idle', { description: 'cooldown end', timeoutMs: 3000, intervalMs: 5 });
        assert.equal(sent.length, 1, 'no request while the map is busy');
        busy = false;
        await waitForCondition(() => sent.length === 2, { description: 'recheck once the map settles', timeoutMs: 6000, intervalMs: 20 });
        await waitForCondition(() => state.liveState === 'unavailable', { description: 'recheck reply', timeoutMs: 3000, intervalMs: 5 });
    } finally { live.dispose(); }
});

test('a rate-limited or hidden Refresh still asks again over a covered view', async () => {
    const state: Pick<PeakMapState, 'liveVisible' | 'livePending' | 'liveLimited' | 'liveState' | 'status'> = {
        liveVisible: true, livePending: false, liveLimited: false, liveState: 'idle', status: 'ready',
    };
    const view = at(-121.85), sent: string[] = [];
    let kind: 'ready' | 'limited' | 'hold' = 'ready';
    const live = createLivePeaks({
        state, view: () => view, catalog: () => catalog, canRequest: () => true, render() {}, onPeaks() {},
        send: async message => {
            if ((message as { type: string }).type.endsWith('CANCEL')) return { kind: 'cancelled' };
            sent.push(kind);
            if (kind === 'hold') return new Promise(() => {});
            return kind === 'limited' ? { kind, retryAt: Date.now() + 200 } : { kind, documents: ['fixture'], viaTab: false };
        },
        read: current => [{ bounds: current.bounds, peaks: [livePeak] }],
    });
    const settled = (count: number, liveState: string) => waitForCondition(() => sent.length === count && !state.livePending && state.liveState === liveState,
        { description: `${liveState} after request ${count}`, timeoutMs: 4000, intervalMs: 5 });
    try {
        live.queue(view, false, 0);
        await settled(1, 'ready');
        kind = 'limited'; live.retry(view);
        await settled(2, 'limited');
        kind = 'ready';
        await settled(3, 'ready');

        kind = 'hold'; live.retry(view);
        await waitForCondition(() => sent.length === 4, { description: 'held Refresh', timeoutMs: 3000, intervalMs: 5 });
        live.cancel(); kind = 'ready'; live.queue(view);
        await settled(5, 'ready');
        live.queue(view);
        assert.equal(state.livePending, false, 'a settled Refresh is not repeated');

        // A second limit for the same view waits for the user.
        kind = 'limited'; live.retry(view);
        await settled(6, 'limited');
        await waitForCondition(() => sent.length === 7, { description: 'the one automatic recheck', timeoutMs: 3000, intervalMs: 5 });
        await waitForCondition(() => state.liveState === 'ready' && !state.liveLimited, { description: 'second cooldown end', timeoutMs: 3000, intervalMs: 5 });
        assert.equal(sent.length, 7);
    } finally { live.dispose(); }
});

test('a wide or tilted view asks only for ground Peakbagger will answer', async () => {
    const state: Pick<PeakMapState, 'liveVisible' | 'livePending' | 'liveLimited' | 'liveState' | 'status'> = {
        liveVisible: true, livePending: false, liveLimited: false, liveState: 'idle', status: 'ready',
    };
    // West of the capped lookup below, but inside the tilted view.
    const farPeak = { ...livePeak, id: -8, longitude: -122.8 };
    let view: SettledView = { zoom: 11, center: { lat: 46.85, lon: -122.8 }, bounds: { west: -122.9, east: -122.7, south: 46.75, north: 46.95 } };
    const sent: LivePeakViewport[] = [];
    const live = createLivePeaks({
        state, view: () => view, catalog: () => catalog, canRequest: () => true, render() {}, onPeaks() {},
        send: async message => {
            const request = message as { type: string; view: LivePeakViewport };
            if (request.type.endsWith('CANCEL')) return { kind: 'cancelled' };
            sent.push(request.view);
            return { kind: 'ready', documents: ['fixture'], viaTab: false };
        },
        // Like Peakbagger: an empty list for a box that is too large.
        read: ({ bounds }) => [{ bounds, peaks: bounds.east - bounds.west >= 1 || bounds.north - bounds.south >= .45 ? []
            : [livePeak, movedRainier, farPeak].filter(peak => peak.longitude >= bounds.west && peak.longitude <= bounds.east) }],
    });
    const ready = (count: number) => waitForCondition(() => sent.length === count && state.liveState === 'ready' && !state.livePending,
        { description: 'reply ' + count, timeoutMs: 3000, intervalMs: 5 });
    const seen = () => live.peaksFor(view, catalog.inView(view.bounds)!).peaks.map(peak => [peak.id, peak.longitude]);
    try {
        live.queue(view, false, 0);
        await ready(1);
        view = { zoom: 11, center: { lat: 46.85, lon: -121.76 }, bounds: { west: -123.5, east: -120, south: 46.7, north: 48.5 } };
        live.viewChanged(view); live.queue(view, false, 0);
        await ready(2);
        const { west, east, south, north } = sent[1].bounds;
        assert.ok(east - west < 1 && north - south < .45 && west < -121.76 && east > -121.76, JSON.stringify(sent[1]));
        assert.equal(livePeakBoxes(sent[1]).length, 1, 'the worker accepts the capped lookup');
        assert.equal(livePeakBoxes(view).length, 0, 'and refuses the whole view');
        assert.deepEqual(seen(), [[2296, -121.7604], [-9, -121.74], [-8, -122.8]], 'saved peaks outside the lookup stay');
        live.queue(view, true, 0);
        await ready(3);
        view = at(-121.85); live.viewChanged(view);
        assert.equal(state.liveState, 'ready');
        assert.deepEqual(seen(), [[2296, -121.7604], [-9, -121.74]], 'zooming in still shows them');
    } finally { live.dispose(); }
});
