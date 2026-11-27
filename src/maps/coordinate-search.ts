// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Isolated-world controller for the Peak page's "Go to coordinates" search.
// It gates on this peak's own map, waits for the empty slot the MAIN-world
// map owner (map-layers.ts → map-search-target.ts) adds to the Overlays row,
// mounts the Svelte view there, and talks to the map side over
// `__bpbMapSearch` messages. The query never leaves this page.

import { settings } from '../settings/settings.ts';
import { units } from '../ui/units.ts';
import { readPeakUnitSystem } from '../peakbagger/peak-units.ts';
import { readPeakMapContext, type PeakMapContext } from '../peakbagger/peak-map-context.ts';
import { mountIsland, type Island } from '../ui/svelte-island.ts';
import { describeOffset, summitOffset, validPoint } from './coordinate-parse.ts';
import CoordinateSearch from './CoordinateSearch.svelte';

type ViewProps = {
    query: string; placeholder: string; pinned: boolean; summary: string | null; mapReady: boolean; notice: string | null;
    onQuery: (text: string) => void; onSubmit: (point: { lat: number; lon: number }) => void; onClear: () => void;
};

const SLOT_SELECTOR = '.bpb-map-tools[data-bpb-slot="coordinate-search"]';

export function startCoordinateSearch(win: Window & typeof globalThis = window, context: PeakMapContext | null = readPeakMapContext(win.document, win.location.href)) {
    if (!context) return null;
    const doc = win.document;
    const summit = { lat: context.lat, lon: context.lon };
    let preference = settings.DEFAULTS;
    let query = '', pin: { lat: number; lon: number } | null = null, pinned = false, mapReady = false, notice: string | null = null;
    let requestId = 0, requested: { id: number } | null = null;
    let island: Island<ViewProps> | null = null, slot: Element | null = null, disposed = false;

    const post = (detail: Record<string, unknown>) => win.postMessage({ __bpbMapSearch: true, dir: 'toPage', ...detail }, win.location.origin);
    const summary = () => {
        if (!pin) return null;
        const system = units.resolveUnits(preference, () => readPeakUnitSystem(doc), 'distance');
        return describeOffset(summitOffset(summit, pin), system);
    };
    const render = () => island?.update({ query, pinned, summary: summary(), mapReady, notice });
    const props = (): ViewProps => ({
        query, placeholder: `e.g. ${summit.lat.toFixed(4)}, ${summit.lon.toFixed(4)}`, pinned, summary: summary(), mapReady, notice,
        onQuery(text) { query = text.slice(0, 2048); notice = null; render(); },
        onSubmit(point) {
            notice = null; requested = { id: ++requestId };
            post({ type: 'go', latitude: point.lat, longitude: point.lon, requestId });
            render();
        },
        onClear() { requested = null; post({ type: 'clear' }); },
    });

    const mount = () => {
        const next = doc.querySelector(SLOT_SELECTOR);
        if (next === slot && island) return;
        island?.dispose(); island = null; slot = next;
        if (!slot || disposed) return;
        try {
            island = mountIsland<ViewProps>(CoordinateSearch, { target: slot, props: props(), ownerWindow: win });
            post({ type: 'hello' });
        } catch (error) { console.warn('Better Peakbagger: coordinate search could not start', error); island = null; }
    };
    // The map owner adds the slot when it renders the Overlays row and may
    // replace it later. Mount into whichever slot is current.
    const observer = new win.MutationObserver(() => {
        if (!slot?.isConnected || slot !== doc.querySelector(SLOT_SELECTOR)) mount();
    });
    observer.observe(doc.documentElement, { childList: true, subtree: true });
    mount();

    const handle = (event: MessageEvent) => {
        const data = event.data;
        if (disposed || event.source !== win || event.origin !== win.location.origin || data?.__bpbMapSearch !== true || data.dir !== 'toCS' || data.type !== 'state') return;
        if (typeof data.mapReady !== 'boolean' || typeof data.pinned !== 'boolean') return;
        mapReady = data.mapReady;
        // Mirror the map side's pin, whichever search placed it.
        pin = data.pinned ? validPoint(data.latitude, data.longitude) : null;
        pinned = pin !== null;
        if (requested && data.requestId === requested.id) {
            if (data.outcome === 'loading') notice = 'Map is loading. Try again in a moment.';
            requested = null;
        }
        render();
    };
    win.addEventListener('message', handle);

    const unsubscribe = settings.subscribe(next => { preference = next; render(); });
    // Units only shape the distance line; defaults are a safe fallback.
    settings.get().then(next => { preference = next; render(); }).catch(() => {});

    return {
        dispose() {
            disposed = true; observer.disconnect(); unsubscribe(); win.removeEventListener('message', handle);
            island?.dispose(); island = null;
        },
    };
}

startCoordinateSearch();
