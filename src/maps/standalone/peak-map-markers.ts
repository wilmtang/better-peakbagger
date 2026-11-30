// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { peakMarkers } from '../peak-markers.ts';
import { MAX_VIEW_PEAKS, PEAK_MAP_ZOOM, normalizeLongitude, peakViewportBoxes, type MapPeak, type PeakBounds } from './peak-catalog.ts';

export const LIVE_PEAKS_REQUEST = 'PEAK_MAP_MARKERS';
export const LIVE_PEAKS_CANCEL = 'PEAK_MAP_MARKERS_CANCEL';

export interface LivePeakViewport { zoom: number; bounds: PeakBounds }
export type LivePeakReply =
    | { kind: 'ready'; documents: string[]; viaTab: boolean }
    | { kind: 'busy' | 'limited'; retryAt: number }
    | { kind: 'verify' | 'unavailable' | 'cancelled' };

export function livePeakBoxes(value: unknown) {
    const view = value as Partial<LivePeakViewport> | null;
    if (typeof view?.zoom !== 'number' || !Number.isFinite(view.zoom) || view.zoom < PEAK_MAP_ZOOM
        || !view.bounds || typeof view.bounds !== 'object') return [];
    return peakViewportBoxes(view.bounds).flatMap(box => {
        const url = peakMarkers.standaloneUrl({ miny: box.south, maxy: box.north, minx: box.west, maxx: box.east });
        return url ? [{ ...box, url }] : [];
    });
}

export function mergeLivePeaks(
    bundled: { peaks: MapPeak[]; total: number },
    inCatalog: (id: number) => boolean,
    view: LivePeakViewport,
    documents: unknown,
) {
    const boxes = livePeakBoxes(view);
    if (!boxes.length || !Array.isArray(documents) || boxes.length !== documents.length) return null;
    const distinct = new Map<number, NonNullable<ReturnType<typeof peakMarkers.parseStandalone>>[number]>();
    for (const [index, box] of boxes.entries()) {
        const rows = peakMarkers.parseStandalone(documents[index]);
        if (!rows) return null;
        for (const row of rows) {
            const { id, lat, lon } = row.peak;
            if (inCatalog(id) || distinct.has(id) || lat < box.south || lat > box.north || lon < box.west || lon > box.east) continue;
            distinct.set(id, row);
        }
    }
    const added: MapPeak[] = [...distinct.values()]
        .sort((a, b) => b.prominence - a.prominence || a.peak.id - b.peak.id)
        .slice(0, MAX_VIEW_PEAKS - bundled.peaks.length)
        .map(({ peak }) => ({
            id: peak.id, item: null, name: peak.name, latitude: peak.lat, longitude: peak.lon,
            elevation: null, prominence: null, unitedStates: false,
        }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
    return { peaks: added.length ? [...bundled.peaks, ...added] : bundled.peaks, total: bundled.total + distinct.size };
}

// Until the next reply for a new view arrives, keep the previous reply's
// live-only summits that are still in view. Otherwise every pan, resize or
// rail toggle blinks them off, and a cooldown or verification keeps them off.
export function carryLivePeaks(
    bundled: { peaks: MapPeak[]; total: number },
    previous: readonly MapPeak[],
    inCatalog: (id: number) => boolean,
    bounds: PeakBounds,
) {
    const boxes = peakViewportBoxes(bounds);
    const kept = previous.filter(peak => !inCatalog(peak.id) && boxes.some(box => {
        const longitude = normalizeLongitude(peak.longitude);
        return peak.latitude >= box.south && peak.latitude <= box.north && longitude >= box.west && longitude <= box.east;
    })).slice(0, Math.max(0, MAX_VIEW_PEAKS - bundled.peaks.length));
    return kept.length ? { peaks: [...bundled.peaks, ...kept], total: bundled.total + kept.length } : bundled;
}
