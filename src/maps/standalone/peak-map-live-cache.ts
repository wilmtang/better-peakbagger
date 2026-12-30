// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Peakbagger answers a marker request for a box, so replies are kept as boxes:
// each area holds every peak Peakbagger listed inside it. A view needs no
// request while recent areas together cover it, and the newest area that
// contains a point answers for that point.

import { MAX_VIEW_PEAKS, normalizeLongitude, peakViewportBoxes, type MapPeak, type PeakBounds, type readPeakCatalog } from './peak-catalog.ts';

export const LIVE_CACHE_MS = 24 * 60 * 60_000;
export const LIVE_CACHE_KEY = 'bpbPeakMapLiveAreas';
// Session storage is shared with prepared drafts, so stay far below its quota.
const MAX_AREAS = 60;
const MAX_ROWS = 10_000;
// Requests round to six decimals. Panning back can miss an edge by less.
const EDGE = 1e-6;

export interface LivePeakRow { id: number; name: string; latitude: number; longitude: number; prominence: number }
export interface LivePeakArea { bounds: PeakBounds; peaks: LivePeakRow[] }
interface CachedArea extends LivePeakArea { at: number }
type PeakList = { peaks: MapPeak[]; total: number };
type Catalog = Pick<ReturnType<typeof readPeakCatalog>, 'get'>;

const contains = (box: PeakBounds, latitude: number, longitude: number) =>
    latitude >= box.south && latitude <= box.north && longitude >= box.west && longitude <= box.east;
const encloses = (outer: PeakBounds, inner: PeakBounds) =>
    contains(outer, inner.south, inner.west) && contains(outer, inner.north, inner.east);

// The parts of a box that another box leaves uncovered.
function subtract(box: PeakBounds, cover: PeakBounds): PeakBounds[] {
    const west = Math.max(box.west, cover.west), east = Math.min(box.east, cover.east);
    const south = Math.max(box.south, cover.south), north = Math.min(box.north, cover.north);
    if (west >= east || south >= north) return [box];
    return [
        { ...box, east: west }, { ...box, west: east },
        { west, east, south: box.south, north: south }, { west, east, south: north, north: box.north },
    ].filter(part => part.east - part.west > EDGE && part.north - part.south > EDGE);
}

interface Options {
    storage?: Pick<chrome.storage.StorageArea, 'get' | 'set'>;
    onRestore?: () => void;
    now?: () => number;
}

export function createLivePeakCache({ storage, onRestore, now = Date.now }: Options = {}) {
    let areas: CachedArea[] = []; // Newest first.
    let rows = new Map<number, LivePeakRow>();

    function keep(next: CachedArea[]) {
        const kept: CachedArea[] = [];
        let count = 0;
        rows = new Map();
        for (const area of next.sort((a, b) => b.at - a.at)) {
            if (now() - area.at > LIVE_CACHE_MS || kept.some(newer => encloses(newer.bounds, area.bounds))) continue;
            count += area.peaks.length;
            if (kept.length === MAX_AREAS || kept.length && count > MAX_ROWS) break;
            for (const row of area.peaks) {
                if (!rows.has(row.id) && !kept.some(newer => contains(newer.bounds, row.latitude, row.longitude))) rows.set(row.id, row);
            }
            kept.push(area);
        }
        areas = kept;
    }
    function prune() { if (areas.some(area => now() - area.at > LIVE_CACHE_MS)) keep(areas); }

    // Another map tab may have saved areas since this one read them.
    async function load() {
        const saved = (await storage?.get(LIVE_CACHE_KEY))?.[LIVE_CACHE_KEY];
        if (Array.isArray(saved) && saved.length) keep([...areas, ...saved as CachedArea[]]);
    }
    async function save() {
        await load();
        await storage?.set({ [LIVE_CACHE_KEY]: areas });
    }
    // Without session storage the cache still lasts as long as the page.
    void load().then(() => { if (areas.length) onRestore?.(); }, () => {});

    const locate = <T extends MapPeak>(peak: T): T => {
        const row = rows.get(peak.id);
        return row && (row.latitude !== peak.latitude || row.longitude !== peak.longitude)
            ? { ...peak, latitude: row.latitude, longitude: row.longitude } : peak;
    };

    return {
        add(next: LivePeakArea[]) {
            const at = now();
            keep([...next.map(area => ({ ...area, at })), ...areas]);
            void save().catch(() => {});
        },
        covers(bounds: PeakBounds) {
            prune();
            const boxes = peakViewportBoxes(bounds);
            return boxes.length > 0 && !areas.reduce((left, area) => left.flatMap(box => subtract(box, area.bounds)), boxes).length;
        },
        // Peakbagger's position for a peak, when a recent area lists it.
        locate(peak: MapPeak): MapPeak { prune(); return locate(peak); },
        // The bundled peaks for a view at Peakbagger's positions, then the peaks
        // only Peakbagger places there. Bundled names and details are kept.
        inView(bounds: PeakBounds, bundled: PeakList, catalog: Catalog): PeakList {
            prune();
            if (!rows.size) return bundled;
            const boxes = peakViewportBoxes(bounds);
            const visible = (peak: { latitude: number; longitude: number }) =>
                boxes.some(box => contains(box, peak.latitude, normalizeLongitude(peak.longitude)));
            const peaks = bundled.peaks.map(locate).filter(visible);
            const added: { peak: MapPeak; prominence: number }[] = [];
            for (const row of rows.values()) {
                if (!visible(row)) continue;
                const known = catalog.get(row.id);
                // Already counted, even when the view's cap leaves it undrawn.
                if (known && visible(known)) continue;
                added.push({ prominence: row.prominence, peak: known ? locate(known) : {
                    id: row.id, item: null, name: row.name, latitude: row.latitude, longitude: row.longitude,
                    elevation: null, prominence: null, unitedStates: false,
                } });
            }
            const drawn = added.sort((a, b) => b.prominence - a.prominence || a.peak.id - b.peak.id)
                .slice(0, MAX_VIEW_PEAKS - peaks.length).map(item => item.peak)
                .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
            return { peaks: [...peaks, ...drawn], total: bundled.total - (bundled.peaks.length - peaks.length) + added.length };
        },
    };
}
