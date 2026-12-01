// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The live Peakbagger supplement for the standalone map: one settled-view
// request at a time, its cooldown, and the last reply's live-only summits.
// The page owns the camera, the catalog and what is painted.

import { createRetryCooldown } from '../../ui/retry-cooldown.ts';
import { PEAK_MAP_ZOOM, type MapPeak, type readPeakCatalog } from './peak-catalog.ts';
import { LIVE_PEAKS_CANCEL, LIVE_PEAKS_REQUEST, carryLivePeaks, mergeLivePeaks, type LivePeakReply, type LivePeakViewport } from './peak-map-markers.ts';
import type { PeakMapState } from './peak-map-state.ts';

type PeakList = { peaks: MapPeak[]; total: number };
type LiveState = Pick<PeakMapState, 'liveVisible' | 'livePending' | 'liveLimited' | 'liveState' | 'status'>;

// Carried live-only dots expire, so an old reply cannot resurface long after
// it was fetched.
export const LIVE_CARRY_MS = 10 * 60_000;

export const viewKey = ({ bounds }: LivePeakViewport) => Object.values(bounds).map(value => value.toFixed(6)).join('/');

interface Options {
    state: LiveState;
    send: (message: object) => Promise<unknown>;
    catalog: () => ReturnType<typeof readPeakCatalog> | null;
    // The current settled view, and whether the map can take a request now.
    view: () => LivePeakViewport | null;
    canRequest: () => boolean;
    onPeaks: (peaks: PeakList) => void;
    render: () => void;
    now?: () => number;
    // Tests replace the DOMParser-backed reply merge and shorten the carry.
    merge?: typeof mergeLivePeaks;
    carryMs?: number;
}

export function createLivePeaks({ state, send, catalog, view, canRequest, onPeaks, render, now = Date.now, merge = mergeLivePeaks, carryMs = LIVE_CARRY_MS }: Options) {
    let timer: number | undefined, request: string | null = null;
    let attempted = '', cooldownRecheck = '', preferTab = false;
    let recheckTimer: number | undefined, recheckTries = 0, expiryTimer: number | undefined;
    let last: { key: string; value: PeakList; at: number } | null = null;
    const cooldown = createRetryCooldown(active => {
        state.liveLimited = active;
        // Once Peakbagger's cooldown ends, drop the busy message and check the
        // current view once more. A repeated limit for the same view waits for
        // a pan or Refresh, so an idle tab cannot poll on every Retry-After.
        if (!active && state.liveState === 'limited') {
            state.liveState = 'idle'; recheckTries = 0; recheck();
        }
        render();
    });

    // The recheck counts as used only once its request is sent. If the map is
    // briefly busy (moving, resizing), try again a few times, locally only.
    function recheck() {
        clearTimeout(recheckTimer); recheckTimer = undefined;
        const current = view();
        if (!current || state.liveState !== 'idle' || cooldownRecheck === viewKey(current)) return;
        attempted = '';
        queue(current, false, 350, () => { cooldownRecheck = viewKey(current); });
        if (timer === undefined && request === null && recheckTries++ < 10) recheckTimer = window.setTimeout(recheck, 500);
    }

    function forgetReply() {
        clearTimeout(expiryTimer); expiryTimer = undefined;
        last = null; attempted = '';
    }

    // Carried dots on a view that never repaints still leave on time; the
    // view keeps its bundled peaks and is not fetched again by this timer.
    function expireCarried() {
        if (!last || expiryTimer !== undefined) return;
        expiryTimer = window.setTimeout(() => {
            expiryTimer = undefined;
            const current = view();
            if (!last || current && last.key === viewKey(current)) return;
            last = null;
            const local = current && catalog()?.inView(current.bounds);
            if (local && state.liveVisible) onPeaks(local);
            render();
        }, Math.max(0, last.at + carryMs - now() + 1));
    }

    function cancel() {
        clearTimeout(recheckTimer); recheckTimer = undefined;
        if (timer !== undefined || request) attempted = '';
        clearTimeout(timer); timer = undefined;
        if (request) void send({ type: LIVE_PEAKS_CANCEL, id: request }).catch(() => {});
        request = null; state.livePending = false;
    }

    function queue(current: LivePeakViewport, retry = false, delay = 350, onSend?: () => void) {
        const key = viewKey(current);
        const eligible = () => {
            const settled = view();
            return canRequest() && state.liveVisible && state.status === 'ready'
                && !!settled && settled.zoom >= PEAK_MAP_ZOOM && viewKey(settled) === key;
        };
        if (!eligible() || request || timer !== undefined || cooldown.active()
            || !retry && (attempted === key || state.liveState === 'verify')) return;
        state.livePending = true;
        // Bundled markers and the local list are already committed. Allow a
        // paint before the supplement starts, even if Peakbagger replies quickly.
        timer = window.setTimeout(async () => {
            timer = undefined;
            const peaks = catalog();
            if (!eligible() || !peaks) {
                state.livePending = false; render();
                if (onSend && recheckTries++ < 10) recheckTimer = window.setTimeout(recheck, 500);
                return;
            }
            const owner = crypto.randomUUID();
            request = owner; attempted = key; onSend?.();
            let reply: LivePeakReply | undefined;
            try {
                reply = await send({ type: LIVE_PEAKS_REQUEST, id: owner, view: current, preferTab, retry }) as LivePeakReply | undefined;
            } catch { /* A stopped or disconnected worker leaves bundled peaks in view. */ }
            if (request !== owner) return;
            request = null; state.livePending = false;
            if (!eligible()) { attempted = ''; render(); return; }
            if (reply?.kind === 'busy' && Number.isFinite(reply.retryAt) && reply.retryAt <= now() + 5000) {
                attempted = '';
                queue(current, retry, Math.max(100, reply.retryAt - now() + 25));
                return;
            }
            if (reply?.kind === 'ready') {
                const bundled = peaks.inView(current.bounds);
                const value = bundled && merge(bundled, peaks.has, current, reply.documents);
                if (value) {
                    preferTab = reply.viaTab === true; cooldownRecheck = '';
                    clearTimeout(expiryTimer); expiryTimer = undefined;
                    last = { key, value, at: now() }; state.liveState = 'ready';
                    onPeaks(value); render(); return;
                }
            }
            if (reply?.kind === 'verify') {
                // Peakbagger wants a fresh check: stop carrying earlier dots.
                preferTab = true; state.liveState = 'verify';
                const local = last && catalog()?.inView(current.bounds);
                clearTimeout(expiryTimer); expiryTimer = undefined; last = null;
                if (local) onPeaks(local);
            } else if (reply?.kind === 'limited') {
                state.liveState = 'limited'; cooldown.set(reply.retryAt);
            } else state.liveState = 'unavailable';
            render();
        }, delay);
        render();
    }

    return {
        cancel,
        queue,
        // An explicit Refresh may also earn one more automatic recheck.
        retry(current: LivePeakViewport) { cooldownRecheck = ''; queue(current, true); },
        cooling: () => cooldown.active(),
        // A new settled view cancels the old request; its status restarts.
        viewChanged() {
            cancel(); attempted = '';
            if (state.liveState !== 'verify' && !cooldown.active()) state.liveState = 'idle';
        },
        // Live peaks for a view: the reply for it, or the last reply's
        // live-only summits still inside it until that reply expires.
        peaksFor(current: LivePeakViewport, next: PeakList): PeakList {
            const peaks = catalog();
            if (!last || !peaks) return next;
            // An expired reply is dropped even for its own view, so returning
            // to a cached page fetches again instead of showing old dots.
            if (now() - last.at > carryMs) { forgetReply(); return next; }
            if (last.key === viewKey(current)) return last.value;
            expireCarried();
            return carryLivePeaks(next, last.value.peaks, peaks.has, current.bounds);
        },
        isCurrent: (current: LivePeakViewport) => last?.key === viewKey(current),
        // Zooming out or losing graphics ends the carried supplement.
        forget() { cancel(); forgetReply(); },
        suspend() { cancel(); cooldown.suspend(); },
        resume() { cooldown.resume(); },
        dispose() { cancel(); clearTimeout(expiryTimer); cooldown.dispose(); },
    };
}
