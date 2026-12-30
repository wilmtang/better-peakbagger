// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { peakMarkers } from '../peak-markers.ts';
import { PEAK_MAP_ZOOM, peakViewportBoxes, type PeakBounds } from './peak-catalog.ts';
import type { LivePeakArea } from './peak-map-live-cache.ts';

export const LIVE_PEAKS_REQUEST = 'PEAK_MAP_MARKERS';
export const LIVE_PEAKS_CANCEL = 'PEAK_MAP_MARKERS_CANCEL';

// Peakbagger answers a box 1° wide or 0.45° tall, or larger, with a valid but
// empty list (measured 2026-12-29). Stay below both, or an empty reply would
// read as ground without peaks.
export const LIVE_LOOKUP_SPAN = { width: .99, height: .44 };

export interface LivePeakViewport { zoom: number; bounds: PeakBounds }
export type LivePeakReply =
    | { kind: 'ready'; documents: string[]; viaTab: boolean }
    | { kind: 'busy' | 'limited'; retryAt: number }
    | { kind: 'verify' | 'unavailable' | 'cancelled' };

export function livePeakBoxes(value: unknown) {
    const view = value as Partial<LivePeakViewport> | null;
    if (typeof view?.zoom !== 'number' || !Number.isFinite(view.zoom) || view.zoom < PEAK_MAP_ZOOM
        || !view.bounds || typeof view.bounds !== 'object') return [];
    const boxes = peakViewportBoxes(view.bounds);
    if (boxes.some(box => box.east - box.west > LIVE_LOOKUP_SPAN.width || box.north - box.south > LIVE_LOOKUP_SPAN.height)) return [];
    return boxes.flatMap(box => {
        const url = peakMarkers.standaloneUrl({ miny: box.south, maxy: box.north, minx: box.west, maxx: box.east });
        return url ? [{ ...box, url }] : [];
    });
}

// One area per requested box, holding every peak the reply lists inside it.
// Null when any document is missing or invalid.
export function readLiveAreas(view: LivePeakViewport, documents: unknown): LivePeakArea[] | null {
    const boxes = livePeakBoxes(view);
    if (!boxes.length || !Array.isArray(documents) || boxes.length !== documents.length) return null;
    const areas: LivePeakArea[] = [];
    for (const [index, { west, south, east, north }] of boxes.entries()) {
        const rows = peakMarkers.parseStandalone(documents[index]);
        if (!rows) return null;
        const peaks = new Map<number, LivePeakArea['peaks'][number]>();
        for (const { peak: { id, name, lat, lon }, prominence } of rows) {
            if (peaks.has(id) || lat < south || lat > north || lon < west || lon > east) continue;
            peaks.set(id, { id, name, latitude: lat, longitude: lon, prominence });
        }
        areas.push({ bounds: { west, south, east, north }, peaks: [...peaks.values()] });
    }
    return areas;
}
