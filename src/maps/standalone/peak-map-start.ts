// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the standalone map starts before the user chooses anything. The time
// zone picks a nearby summit on the device: nothing is requested, stored or
// sent. Pure; the page passes in the bundled table.

import { validPoint } from '../coordinate-parse.ts';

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

/** zone: from the time zone; default: Mount Rainier; custom: a search result or coordinate opened before Load map. */
export type StartSource = 'zone' | 'default' | 'custom';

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
