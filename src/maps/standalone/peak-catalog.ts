// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { PEAKBAGGER_ORIGIN } from '../../peakbagger/peakbagger-origin.ts';
import { MAP_MAX_LATITUDE } from '../coordinate-parse.ts';

export const PEAK_MAP_ZOOM = 11;
export const MAX_VIEW_PEAKS = 400;
export const MAX_CATALOG_PEAKS = 20_000;
export const peakPageUrl = (id: number) => `${PEAKBAGGER_ORIGIN}/peak.aspx?pid=${id}`;

export type CatalogRow = readonly [
    id: number, item: string, name: string, latitude: number, longitude: number,
    meters: number | null, prominence: number | null, unitedStates: boolean,
];

export interface MapPeak {
    id: number;
    item: string | null;
    name: string;
    latitude: number;
    longitude: number;
    elevation: number | null;
    prominence: number | null;
    unitedStates: boolean;
}

export interface CatalogPeak extends MapPeak { item: string }

export interface PeakBounds {
    west: number;
    south: number;
    east: number;
    north: number;
}

export const normalizeLongitude = (longitude: number): number =>
    longitude >= -180 && longitude < 180 ? longitude : ((longitude + 180) % 360 + 360) % 360 - 180;

const boundedNumber = (value: unknown, min: number, max: number): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

export function isCatalogDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function readCatalogRow(value: unknown): CatalogRow | null {
    if (!Array.isArray(value) || value.length !== 8) return null;
    const [id, item, name, latitude, longitude, meters, prominence, unitedStates] = value as unknown[];
    if (!boundedNumber(id, -999_999_999, 999_999_999) || !Number.isInteger(id) || id === 0
        || typeof item !== 'string' || !/^Q[1-9]\d{0,11}$/.test(item)
        || typeof name !== 'string' || !name.trim() || name.length > 150 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name)
        || !boundedNumber(latitude, -MAP_MAX_LATITUDE, MAP_MAX_LATITUDE)
        || !boundedNumber(longitude, -180, 180)
        || (meters !== null && !boundedNumber(meters, -500, 9000))
        || (prominence !== null && !boundedNumber(prominence, 0, 9000))
        || typeof unitedStates !== 'boolean') return null;
    return [id, item, name, latitude, longitude, meters, prominence, unitedStates];
}

const MAX_QUERY_SPAN = 6;

export function peakViewportBoxes(bounds: PeakBounds): PeakBounds[] {
    const { west, east, south, north } = bounds;
    const width = east < west && east >= -180 && west <= 180 ? east + 360 - west : east - west;
    if (![west, east, south, north].every(Number.isFinite)
        || width <= 0 || width > MAX_QUERY_SPAN || north <= south || north - south > MAX_QUERY_SPAN
        || south < -MAP_MAX_LATITUDE - 1e-6 || north > MAP_MAX_LATITUDE + 1e-6) return [];
    const start = normalizeLongitude(west);
    const end = start + width;
    return end < 180
        ? [{ west: start, east: end, south, north }]
        : [{ west: start, east: 180, south, north }, { west: -180, east: end - 360, south, north }];
}

// A steep 3D tilt can show a far horizon wider than a peak query allows, 6° by
// default. Keep the lookup to the part of the view nearest the camera center, so
// a tilted view at summit scale still lists its nearby peaks.
export function peakQueryBounds(bounds: PeakBounds, center: { lat: number; lon: number },
    { width, height } = { width: MAX_QUERY_SPAN, height: MAX_QUERY_SPAN }): PeakBounds {
    const west = bounds.west;
    let east = bounds.east, lon = center.lon;
    while (east < west) east += 360;
    while (lon < west) lon += 360;
    while (lon - 360 >= west) lon -= 360;
    if (peakViewportBoxes(bounds).length && east - west <= width && bounds.north - bounds.south <= height) return bounds;
    const halfWidth = width / 2 - 1e-9, halfHeight = height / 2 - 1e-9;
    return {
        west: normalizeLongitude(Math.max(west, lon - halfWidth)), east: normalizeLongitude(Math.min(east, lon + halfWidth)),
        south: Math.max(bounds.south, center.lat - halfHeight), north: Math.min(bounds.north, center.lat + halfHeight),
    };
}

export function readPeakCatalog(value: unknown) {
    const record = value as { version?: unknown; date?: unknown; peaks?: unknown } | null;
    if (!record || record.version !== 1 || !isCatalogDate(record.date)
        || !Array.isArray(record.peaks) || !record.peaks.length || record.peaks.length > MAX_CATALOG_PEAKS) {
        throw new Error('Invalid peak catalog.');
    }
    const buckets = new Map<number, CatalogPeak[]>();
    const peaksById = new Map<number, CatalogPeak>(), items = new Set<string>();
    const key = (latitude: number, longitude: number) => (Math.floor(latitude) + 90) * 360 + Math.floor(longitude) + 180;
    for (const entry of record.peaks) {
        const row = readCatalogRow(entry);
        if (!row || peaksById.has(row[0]) || items.has(row[1])) throw new Error('Invalid or duplicate peak in catalog.');
        const [id, item, name, latitude, rawLongitude, elevation, prominence, unitedStates] = row;
        items.add(item);
        const longitude = normalizeLongitude(rawLongitude);
        const bucket = key(latitude, longitude);
        const peak = { id, item, name, latitude, longitude, elevation, prominence, unitedStates };
        peaksById.set(id, peak);
        if (buckets.has(bucket)) buckets.get(bucket)!.push(peak);
        else buckets.set(bucket, [peak]);
    }
    const sortName = (a: CatalogPeak, b: CatalogPeak) => a.name.localeCompare(b.name) || a.id - b.id;
    return {
        date: record.date,
        size: peaksById.size,
        has(id: number) { return peaksById.has(id); },
        get(id: number) { return peaksById.get(id); },
        all() { return peaksById.values(); },
        inView(bounds: PeakBounds) {
            const boxes = peakViewportBoxes(bounds);
            if (!boxes.length) return null;
            const peaks: CatalogPeak[] = [];
            for (const { west, east, south, north } of boxes) {
                for (let y = Math.floor(south); y <= Math.floor(north); y++) {
                    for (let x = Math.floor(west); x <= Math.min(179, Math.floor(east)); x++) {
                        for (const peak of buckets.get(key(y, x)) ?? []) {
                            if (peak.latitude >= south && peak.latitude <= north
                                && peak.longitude >= west && peak.longitude <= east) peaks.push(peak);
                        }
                    }
                }
            }
            const total = peaks.length;
            if (total > MAX_VIEW_PEAKS) {
                peaks.sort((a, b) => (b.prominence ?? -1) - (a.prominence ?? -1) || sortName(a, b));
                peaks.length = MAX_VIEW_PEAKS;
            }
            return { total, peaks: peaks.sort(sortName) };
        },
    };
}
