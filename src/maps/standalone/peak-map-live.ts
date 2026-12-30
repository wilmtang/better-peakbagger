// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The live Peakbagger supplement for the standalone map: one settled-view
// request at a time, its cooldown, and the areas already answered.
// The page owns the camera, the catalog and what is painted.

import { createRetryCooldown } from '../../ui/retry-cooldown.ts';
import { PEAK_FEED_SPAN } from '../peak-feed-limit.ts';
import { PEAK_MAP_ZOOM, peakQueryBounds, type MapPeak, type readPeakCatalog } from './peak-catalog.ts';
import { createLivePeakCache } from './peak-map-live-cache.ts';
import type { LiveAreaStore } from './peak-map-live-store.ts';
import { LIVE_PEAKS_CANCEL, LIVE_PEAKS_REQUEST, readLiveAreas, type LivePeakReply, type LivePeakViewport } from './peak-map-markers.ts';
import type { PeakMapState } from './peak-map-state.ts';

type PeakList = { peaks: MapPeak[]; total: number };
type LiveState = Pick<PeakMapState, 'liveVisible' | 'livePending' | 'liveLimited' | 'liveState' | 'status'>;

export interface SettledView extends LivePeakViewport { center: { lat: number; lon: number } }

// The part of a view that one lookup can ask about. The rest of a wide or
// tilted view keeps its bundled and saved peaks.
const lookup = ({ zoom, bounds, center }: SettledView): LivePeakViewport => ({ zoom, bounds: peakQueryBounds(bounds, center, PEAK_FEED_SPAN) });

export const viewKey = ({ bounds }: LivePeakViewport) => Object.values(bounds).map(value => value.toFixed(6)).join('/');

interface Options {
    state: LiveState;
    send: (message: object) => Promise<unknown>;
    catalog: () => ReturnType<typeof readPeakCatalog> | null;
    // The current settled view, and whether the map can take a request now.
    view: () => SettledView | null;
    canRequest: () => boolean;
    onPeaks: (peaks: PeakList) => void;
    render: () => void;
    // Areas saved by an earlier map tab became available.
    onRestore?: () => void;
    store?: LiveAreaStore;
    now?: () => number;
    // Tests replace the DOMParser-backed reader.
    read?: typeof readLiveAreas;
}

export function createLivePeaks({ state, send, catalog, view, canRequest, onPeaks, render, onRestore, store, now = Date.now, read = readLiveAreas }: Options) {
    let timer: number | undefined, request: string | null = null;
    let attempted = '', cooldownRecheck = '', preferTab = false;
    // A Refresh of this view that no reply has settled yet. It must still ask
    // Peakbagger after a cooldown or a hidden tab, even if the view is covered.
    let refreshing = false;
    let recheckTimer: number | undefined, recheckTries = 0;
    const cache = createLivePeakCache({ store, onRestore, now });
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
        if (!current || state.liveState !== 'idle') return;
        if (cooldownRecheck === viewKey(current)) { answered(current); return; }
        attempted = '';
        queue(current, false, 350, () => { cooldownRecheck = viewKey(current); });
        if (timer === undefined && request === null && recheckTries++ < 10) recheckTimer = window.setTimeout(recheck, 500);
    }

    // Recent replies that together cover the view need no new request.
    function answered(current: SettledView) {
        if (!cache.covers(lookup(current).bounds)) return false;
        state.liveState = 'ready';
        return true;
    }

    function cancel() {
        clearTimeout(recheckTimer); recheckTimer = undefined;
        if (timer !== undefined || request) attempted = '';
        clearTimeout(timer); timer = undefined;
        if (request) void send({ type: LIVE_PEAKS_CANCEL, id: request }).catch(() => {});
        request = null; state.livePending = false;
    }

    function queue(current: SettledView, explicit = false, delay = 350, onSend?: () => void) {
        const key = viewKey(current), retry = explicit || refreshing;
        const eligible = () => {
            const settled = view();
            return canRequest() && state.liveVisible && state.status === 'ready'
                && !!settled && settled.zoom >= PEAK_MAP_ZOOM && viewKey(settled) === key;
        };
        if (!eligible() || request || timer !== undefined || cooldown.active()
            || !retry && state.liveState === 'verify') return;
        if (!retry && answered(current)) { render(); return; }
        if (!retry && attempted === key) return;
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
            // Saved areas can arrive while this request waits.
            if (!retry && answered(current)) { state.livePending = false; render(); return; }
            const owner = crypto.randomUUID();
            request = owner; attempted = key; onSend?.();
            let reply: LivePeakReply | undefined;
            try {
                reply = await send({ type: LIVE_PEAKS_REQUEST, id: owner, view: lookup(current), preferTab, retry }) as LivePeakReply | undefined;
            } catch { /* A stopped or disconnected worker leaves bundled peaks in view. */ }
            if (request !== owner) return;
            request = null; state.livePending = false;
            if (!eligible()) { attempted = ''; render(); return; }
            if (reply?.kind === 'busy' && Number.isFinite(reply.retryAt) && reply.retryAt <= now() + 5000) {
                attempted = '';
                queue(current, retry, Math.max(100, reply.retryAt - now() + 25));
                return;
            }
            // One automatic recheck follows a cooldown; then Refresh is up to the user.
            refreshing = retry && reply?.kind === 'limited' && cooldownRecheck !== key;
            if (reply?.kind === 'ready') {
                const bundled = peaks.inView(current.bounds), areas = read(lookup(current), reply.documents);
                if (bundled && areas) {
                    preferTab = reply.viaTab === true; cooldownRecheck = '';
                    cache.add(areas); state.liveState = 'ready';
                    onPeaks(cache.inView(current.bounds, bundled, peaks)); render(); return;
                }
            }
            if (reply?.kind === 'verify') {
                preferTab = true; state.liveState = 'verify';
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
        retry(current: SettledView) {
            if (cooldown.active()) return;
            cooldownRecheck = ''; refreshing = true; queue(current);
        },
        cooling: () => cooldown.active(),
        // A new settled view cancels the old request; its status restarts.
        // Verification and a cooldown outlast the view: the next new area needs them.
        viewChanged(next: SettledView) {
            cancel(); attempted = ''; refreshing = false;
            if (state.liveState !== 'verify' && !cooldown.active()) state.liveState = cache.covers(lookup(next).bounds) ? 'ready' : 'idle';
        },
        // A view's bundled peaks, corrected and extended by recent replies.
        peaksFor(current: LivePeakViewport, next: PeakList): PeakList {
            const peaks = catalog();
            return peaks ? cache.inView(current.bounds, next, peaks) : next;
        },
        locate: cache.locate,
        isCurrent: (current: SettledView) => cache.covers(lookup(current).bounds),
        // Zooming out or losing graphics ends the request, not the cache.
        forget() { cancel(); attempted = ''; refreshing = false; },
        suspend() { cancel(); cooldown.suspend(); },
        resume() { cooldown.resume(); },
        dispose() { cancel(); cooldown.dispose(); },
    };
}
