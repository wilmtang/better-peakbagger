// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the standalone map starts before the user chooses anything. The time
// zone picks a nearby summit on the device: nothing is requested, stored or
// sent. Pure; the page passes in the bundled table.

import { MAP_MAX_LATITUDE, validPoint } from '../coordinate-parse.ts';
import { normalizeLongitude } from './peak-catalog.ts';

export const START_ZONES_VERSION = 1;

/** A zone's start summit: Peakbagger ID, name, latitude, longitude. */
export type StartZoneEntry = [id: number, name: string, lat: number, lon: number];

export interface StartZoneTable {
    version: number;
    /** The tzdb release the zone cities and links came from. */
    tzdb: string;
    /** The catalog snapshot date the summits came from. */
    catalog: string;
    zones: Record<string, StartZoneEntry>;
    /** Link names (often legacy, such as Asia/Calcutta) mapped to a key of `zones`. */
    links: Record<string, string>;
}

/**
 * zone: from the time zone; default: Mount Rainier; location: a coarsened fix
 * from Use my location; custom: a search result or coordinate opened before Load map.
 */
export type StartSource = 'zone' | 'default' | 'location' | 'custom';

export interface MapStart {
    point: { lat: number; lon: number };
    source: StartSource;
    name: string;
}

export const DEFAULT_START: MapStart = Object.freeze({
    point: Object.freeze({ lat: 46.8516667, lon: -121.7602778 }), source: 'default', name: 'Mount Rainier',
});

export function deviceTimeZone(): string | null {
    try {
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        return typeof zone === 'string' && zone ? zone : null;
    } catch {
        return null;
    }
}

export function zoneStart(timeZone: unknown, table: unknown): MapStart | null {
    if (typeof timeZone !== 'string' || !table || typeof table !== 'object') return null;
    const { version, zones, links } = table as Partial<StartZoneTable>;
    if (version !== START_ZONES_VERSION || !zones || typeof zones !== 'object' || !links || typeof links !== 'object') return null;
    const zone = Object.hasOwn(zones, timeZone) ? timeZone : Object.hasOwn(links, timeZone) ? links[timeZone] : null;
    const entry: unknown = typeof zone === 'string' && Object.hasOwn(zones, zone) ? zones[zone] : null;
    if (!Array.isArray(entry) || entry.length !== 4) return null;
    const [, name, lat, lon] = entry as unknown[];
    const point = validPoint(lat, lon);
    return point && typeof name === 'string' && name.trim() ? { point, source: 'zone', name: name.trim() } : null;
}

/** The start before any user choice: the time zone's summit, else Mount Rainier. */
export const initialStart = (timeZone: string | null, table: unknown): MapStart =>
    zoneStart(timeZone, table) ?? DEFAULT_START;

export const LOCATION_START_NAME = 'Near your location';

/**
 * Snaps a fix to the centre of a cell about 11 km on each side: latitude in
 * 0.1° rows, each row split into whole columns at least 0.1° / cos(row
 * latitude) wide, capped at 1°, so cells do not shrink towards the poles or
 * at the antimeridian. Rows beyond the map's latitude limit
 * clamp to it. Nothing finer than the cell survives.
 */
export function coarsenFix(lat: unknown, lon: unknown): { lat: number; lon: number } | null {
    if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)
        || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    // Multiplying by 10 keeps row edges exact (46.8 * 10 is 468; 46.8 / .1 is not).
    const round = (value: number) => Math.round(value * 1e6) / 1e6;
    const row = Math.min(Math.floor(lat * 10), 899);
    const cellLat = Math.max(-MAP_MAX_LATITUDE, Math.min(MAP_MAX_LATITUDE, round((row + .5) / 10)));
    // Whole columns per row, so no narrow leftover strip forms at 180°.
    const columns = Math.floor(360 / Math.min(1, .1 / Math.cos(cellLat * Math.PI / 180)));
    const step = 360 / columns;
    const column = Math.min(Math.floor((normalizeLongitude(lon) + 180) / step), columns - 1);
    return validPoint(cellLat, round(normalizeLongitude(-180 + (column + .5) * step)));
}

export function locationStart(lat: unknown, lon: unknown): MapStart | null {
    const point = coarsenFix(lat, lon);
    return point && { point, source: 'location', name: LOCATION_START_NAME };
}
