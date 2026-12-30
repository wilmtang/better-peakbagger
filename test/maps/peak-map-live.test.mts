// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForCondition } from '../../scripts/browser-verification-fixtures.mts';
import { readPeakCatalog } from '../../src/maps/standalone/peak-catalog.ts';
import { createLivePeaks } from '../../src/maps/standalone/peak-map-live.ts';
import { LIVE_CACHE_MS } from '../../src/maps/standalone/peak-map-live-cache.ts';
import type { LivePeakReply, LivePeakViewport } from '../../src/maps/standalone/peak-map-markers.ts';
import type { PeakMapState } from '../../src/maps/standalone/peak-map-state.ts';

(globalThis as { window?: unknown }).window ??= globalThis;

const catalog = readPeakCatalog({ version: 1, date: '2026-11-29', peaks: [[2296, 'Q194057', 'Mount Rainier', 46.85, -121.76, 4392, 4027, true]] });
const livePeak = { id: -9, name: 'Fixture Summit', latitude: 46.87, longitude: -121.74, prominence: 10 };
const movedRainier = { id: 2296, name: 'Rainier', latitude: 46.8523, longitude: -121.7604, prominence: 4027 };
const at = (west: number): LivePeakViewport => ({ zoom: 12, bounds: { west, east: west + .2, south: 46.75, north: 46.95 } });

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
    const settle = (next: LivePeakViewport) => { view = next; live.viewChanged(next); live.queue(next, false, 0); };
    const seen = () => live.peaksFor(view, catalog.inView(view.bounds)!).peaks.map(peak => [peak.id, peak.longitude]);
    try {
        settle(at(-121.85));
        assert.equal(state.liveState, 'idle');
        await waitForCondition(() => state.liveState === 'ready', { description: 'first live reply', timeoutMs: 3000, intervalMs: 5 });
        assert.deepEqual(seen(), [[2296, -121.7604], [-9, -121.74]], 'Peakbagger positions the bundled peak');

        settle({ zoom: 13, bounds: { west: -121.8, east: -121.7, south: 46.8, north: 46.9 } });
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
