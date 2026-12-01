// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForCondition } from '../../scripts/browser-verification-fixtures.mts';
import { readPeakCatalog, type MapPeak } from '../../src/maps/standalone/peak-catalog.ts';
import { LIVE_CARRY_MS, createLivePeaks } from '../../src/maps/standalone/peak-map-live.ts';
import type { LivePeakReply, LivePeakViewport } from '../../src/maps/standalone/peak-map-markers.ts';
import type { PeakMapState } from '../../src/maps/standalone/peak-map-state.ts';

(globalThis as { window?: unknown }).window ??= globalThis;

const catalog = readPeakCatalog({ version: 1, date: '2026-11-29', peaks: [[2296, 'Q194057', 'Mount Rainier', 46.85, -121.76, 4392, 4027, true]] });
const livePeak: MapPeak = { id: -9, item: null, name: 'Fixture Summit', latitude: 46.87, longitude: -121.74, elevation: null, prominence: null, unitedStates: false };
const at = (west: number): LivePeakViewport => ({ zoom: 12, bounds: { west, east: west + .2, south: 46.75, north: 46.95 } });

test('carried live dots expire with age and after a verification reply', async () => {
    const state: Pick<PeakMapState, 'liveVisible' | 'livePending' | 'liveLimited' | 'liveState' | 'status'> = {
        liveVisible: true, livePending: false, liveLimited: false, liveState: 'idle', status: 'ready',
    };
    let clock = 1_000_000, view = at(-121.85), reply: LivePeakReply = { kind: 'ready', documents: ['fixture'], viaTab: false };
    const painted: number[][] = [];
    const live = createLivePeaks({
        state, view: () => view, catalog: () => catalog, canRequest: () => true, render() {}, now: () => clock,
        send: async message => (message as { type: string }).type.endsWith('CANCEL') ? { kind: 'cancelled' } : reply,
        onPeaks(value) { painted.push(value.peaks.map(peak => peak.id)); },
        merge: bundled => ({ peaks: [...bundled.peaks, livePeak], total: bundled.total + 1 }),
    });
    try {
        live.queue(view, false, 0);
        await waitForCondition(() => state.liveState === 'ready', { description: 'first live reply', timeoutMs: 3000, intervalMs: 5 });
        const panned = at(-121.83), bundled = catalog.inView(panned.bounds)!;
        assert.deepEqual(live.peaksFor(panned, bundled).peaks.map(peak => peak.id), [2296, -9], 'a recent reply carries across a pan');
        clock += LIVE_CARRY_MS + 1;
        assert.deepEqual(live.peaksFor(panned, bundled).peaks.map(peak => peak.id), [2296], 'an old reply no longer carries');

        clock += 1; view = at(-121.85); live.viewChanged();
        live.queue(view, false, 0);
        await waitForCondition(() => painted.length === 2, { description: 'second live reply', timeoutMs: 3000, intervalMs: 5 });
        view = panned; live.viewChanged(); reply = { kind: 'verify' };
        live.queue(view, false, 0);
        await waitForCondition(() => state.liveState === 'verify', { description: 'verify reply', timeoutMs: 3000, intervalMs: 5 });
        assert.deepEqual(painted.at(-1), [2296], 'verification removes carried dots from view');
        assert.deepEqual(live.peaksFor(at(-121.84), catalog.inView(at(-121.84).bounds)!).peaks.map(peak => peak.id), [2296]);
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
        merge: bundled => bundled,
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

test('an expired reply is refetched for its own view and carried dots leave without a repaint', async () => {
    const state: Pick<PeakMapState, 'liveVisible' | 'livePending' | 'liveLimited' | 'liveState' | 'status'> = {
        liveVisible: true, livePending: false, liveLimited: false, liveState: 'idle', status: 'ready',
    };
    let clock = 5_000_000, view = at(-121.85), sent = 0;
    const painted: number[][] = [];
    const live = createLivePeaks({
        state, view: () => view, catalog: () => catalog, canRequest: () => true, render() {}, now: () => clock, carryMs: 200,
        send: async message => {
            if ((message as { type: string }).type.endsWith('CANCEL')) return { kind: 'cancelled' };
            sent++;
            return sent === 1 ? { kind: 'ready', documents: ['fixture'], viaTab: false } : { kind: 'unavailable' };
        },
        onPeaks(value) { painted.push(value.peaks.map(peak => peak.id)); },
        merge: bundled => ({ peaks: [...bundled.peaks, livePeak], total: bundled.total + 1 }),
    });
    try {
        live.queue(view, false, 0);
        await waitForCondition(() => state.liveState === 'ready', { description: 'first reply', timeoutMs: 3000, intervalMs: 5 });
        const own = catalog.inView(view.bounds)!;
        live.queue(view, false, 0);
        assert.equal(sent, 1, 'a fresh reply is not fetched again for its view');
        clock += 201;
        assert.deepEqual(live.peaksFor(view, own).peaks.map(peak => peak.id), [2296], 'an expired reply is dropped for its own view');
        live.queue(view, false, 0);
        await waitForCondition(() => sent === 2, { description: 'refetch after expiry', timeoutMs: 3000, intervalMs: 5 });

        // A carried view that never repaints still drops the old dots on time.
        clock = 9_000_000; sent = 0; view = at(-121.85); live.viewChanged();
        live.queue(view, false, 0);
        await waitForCondition(() => state.liveState === 'ready', { description: 'second ready reply', timeoutMs: 3000, intervalMs: 5 });
        view = at(-121.83); live.viewChanged();
        assert.deepEqual(live.peaksFor(view, catalog.inView(view.bounds)!).peaks.map(peak => peak.id), [2296, -9]);
        const before = painted.length;
        clock += 201;
        await waitForCondition(() => painted.length > before, { description: 'carried dots expire', timeoutMs: 3000, intervalMs: 5 });
        assert.deepEqual(painted.at(-1), [2296]);
    } finally { live.dispose(); }
});
