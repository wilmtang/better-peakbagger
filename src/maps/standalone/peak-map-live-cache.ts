// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Peakbagger answers a marker request for a box, so replies are kept as boxes:
// each area holds every peak Peakbagger listed inside it. A new reply replaces
// the ground it covers, so areas never overlap and the newest answer holds
// everywhere. A view needs no request while areas together cover it.

import { MAX_VIEW_PEAKS, normalizeLongitude, peakViewportBoxes, type MapPeak, type PeakBounds, type readPeakCatalog } from './peak-catalog.ts';
import { placeDistance } from './place-search-model.ts';
import type { LiveAreaStore } from './peak-map-live-store.ts';

// Peaks rarely move, and Refresh asks again at any time.
export const LIVE_CACHE_MS = 7 * 24 * 60 * 60_000;
const MAX_AREAS = 3000;
const MAX_ROWS = 30_000;
// Requests round to six decimals. Panning back can miss an edge by less.
const EDGE = 1e-6;
// A larger gap means Wikidata links the wrong Peakbagger peak, not that its
// coordinates are loose. Keep the two apart rather than mix their details.
const MAX_CORRECTION_METERS = 5000;

export interface LivePeakRow { id: number; name: string; latitude: number; longitude: number; prominence: number }
export interface LivePeakArea { bounds: PeakBounds; peaks: LivePeakRow[] }
export interface CachedArea extends LivePeakArea { at: number }
type PeakList = { peaks: MapPeak[]; total: number };
type Catalog = Pick<ReturnType<typeof readPeakCatalog>, 'get'>;

const contains = (box: PeakBounds, latitude: number, longitude: number) =>
    latitude >= box.south && latitude <= box.north && longitude >= box.west && longitude <= box.east;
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

const finite = (...values: unknown[]) => values.every(Number.isFinite);
// A saved area can predate this version of the extension or a clock change.
function isArea(value: unknown, now: number): value is CachedArea {
    const area = value as Partial<CachedArea> | null, bounds = area?.bounds;
    return !!bounds && finite(area.at, bounds.west, bounds.south, bounds.east, bounds.north)
        && area.at! <= now && now - area.at! <= LIVE_CACHE_MS && Array.isArray(area.peaks)
        && area.peaks.every(row => !!row && Number.isInteger(row.id) && typeof row.name === 'string'
            && finite(row.latitude, row.longitude, row.prominence) && contains(bounds, row.latitude, row.longitude));
}

// New areas take their ground from older ones. What is left of an older area
// keeps its own age and the peaks standing on it. The oldest leave first.
function overlay(older: CachedArea[], newer: CachedArea[]): CachedArea[] {
    let left = older;
    for (const { bounds: cover } of newer) {
        left = left.flatMap(area => {
            const parts = subtract(area.bounds, cover);
            if (parts[0] === area.bounds) return [area];
            const peaks = area.peaks.filter(row => !contains(cover, row.latitude, row.longitude));
            return parts.map(bounds => ({ at: area.at, bounds, peaks: peaks.filter(row => contains(bounds, row.latitude, row.longitude)) }));
        });
    }
    const kept: CachedArea[] = [];
    let count = 0;
    for (const area of [...newer, ...left].sort((a, b) => b.at - a.at)) {
        count += area.peaks.length;
        if (kept.length === MAX_AREAS || kept.length && count > MAX_ROWS) break;
        kept.push(area);
    }
    return kept;
}

interface Options {
    store?: LiveAreaStore;
    onRestore?: () => void;
    now?: () => number;
}

export function createLivePeakCache({ store, onRestore, now = Date.now }: Options = {}) {
    let areas: CachedArea[] = []; // Newest first.
    let rows = new Map<number, LivePeakRow>();

    function keep(next: CachedArea[]) {
        areas = next; rows = new Map();
        for (const area of next) for (const row of area.peaks) if (!rows.has(row.id)) rows.set(row.id, row);
    }
    const valid = (saved: unknown) => Array.isArray(saved) ? saved.filter(area => isArea(area, now())) : [];
    function prune() {
        const fresh = areas.filter(area => now() - area.at <= LIVE_CACHE_MS);
        if (fresh.length !== areas.length) keep(fresh);
    }

    // Without a store the cache still lasts as long as the page.
    void store?.update(saved => {
        const restored = valid(saved);
        // Replies that arrived during the read are newer than anything saved.
        if (restored.length) keep(overlay(restored, areas));
        // Expired ground is deleted rather than left on disk.
        return Array.isArray(saved) && restored.length !== saved.length ? restored : undefined;
    }).then(() => { if (areas.length) onRestore?.(); }, () => {});

    const near = (peak: MapPeak, row: LivePeakRow) => placeDistance({ lat: peak.latitude, lon: peak.longitude },
        { lat: row.latitude, lon: row.longitude }) <= MAX_CORRECTION_METERS;
    const locate = <T extends MapPeak>(peak: T): T => {
        const row = rows.get(peak.id);
        return row && (row.latitude !== peak.latitude || row.longitude !== peak.longitude) && near(peak, row)
            ? { ...peak, latitude: row.latitude, longitude: row.longitude } : peak;
    };

    return {
        add(next: LivePeakArea[]) {
            const at = now(), added = next.map(area => ({ ...area, at }));
            keep(overlay(areas, added));
            // Another map tab may have saved areas since this one read them.
            void store?.update(saved => overlay(valid(saved), added)).catch(() => {});
        },
        covers(bounds: PeakBounds) {
            prune();
            // An edge exactly on the antimeridian leaves an empty second box.
            const boxes = peakViewportBoxes(bounds).filter(box => box.east - box.west > EDGE);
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
                added.push({ prominence: row.prominence, peak: known && near(known, row) ? locate(known) : {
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
