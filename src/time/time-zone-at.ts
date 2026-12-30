// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { numberReader, type TimeZoneBorders } from './time-zone-codec.ts';

declare global {
    // Published by vendor/time-zones.js, which the build makes from geo-tz. It
    // loads ahead of every bundle that needs it, as Chart.js does, so a page
    // never carries a copy in each bundle.
    var BPBTimeZones: TimeZoneBorders | undefined;
}

interface Border {
    // The zone on each side, seen along the border: its position in `zones`
    // plus one, or 0 on the open sea.
    readonly left: number;
    readonly right: number;
    readonly x: number;
    readonly y: number;
    readonly south: number;
    readonly north: number;
    readonly east: number;
    readonly start: number;
    readonly end: number;
}

let indexed: { readonly data: TimeZoneBorders; readonly borders: readonly Border[] } | null = null;
function bordersOf(data: TimeZoneBorders): readonly Border[] {
    if (indexed?.data === data) return indexed.borders;
    const borders: Border[] = [];
    const reader = numberReader(data.borders);
    for (let start = 0; reader.position() < data.borders.length;) {
        const [left, right, x, y, south, north, east, length] = Array.from({ length: 8 }, () => reader.next());
        borders.push({ left, right, x, y, south, north, east, start, end: start + length });
        start += length;
    }
    indexed = { data, borders };
    return borders;
}

const nauticalZone = (lon: number): string => {
    const hours = Math.round(lon / 15);
    return hours ? `Etc/GMT${hours > 0 ? '-' : '+'}${Math.abs(hours)}` : 'Etc/GMT';
};

/**
 * The IANA time zone at a coordinate, or the nautical zone on the open sea.
 * Throws when the coordinate is invalid or the packaged borders did not load;
 * callers fall back to the labelled longitude estimate.
 */
export function timeZoneAt(lat: number, lon: number): string {
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw new RangeError('invalid coordinates');
    const data = globalThis.BPBTimeZones;
    if (!data) throw new Error('Time zone borders are not loaded.');
    // The source data ends just short of the antimeridian on both sides.
    const pointX = (Math.max(-179.999, Math.min(lon, 179.999)) + 180) / data.step;
    let pointY = (lat + 90) / data.step;
    // Borders meet only at grid positions, so between grid lines the nearest one
    // to the east is never a tie.
    if (Number.isInteger(pointY)) pointY += lat > 0 ? -1e-6 : 1e-6;

    // The nearest border to the east has this point's zone on its west side.
    let nearest = Infinity, zone = 0;
    for (const border of bordersOf(data)) {
        if (border.south > pointY || border.north < pointY || border.east < pointX) continue;
        const reader = numberReader(data.points, border.start);
        let { x, y } = border;
        while (reader.position() < border.end) {
            const nextX = x + reader.next(), nextY = y + reader.next();
            if ((y > pointY) !== (nextY > pointY)) {
                const crossing = x + (nextX - x) * (pointY - y) / (nextY - y);
                if (crossing >= pointX && crossing < nearest) {
                    nearest = crossing;
                    zone = nextY > y ? border.left : border.right;
                }
            }
            x = nextX; y = nextY;
        }
    }
    return zone ? data.zones[zone - 1] : nauticalZone(lon);
}
