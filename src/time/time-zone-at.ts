// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// @ts-expect-error tz-lookup ships no type declarations.
import tzlookup from 'tz-lookup';

import border from './us-canada-border.json' with { type: 'json' };

type Point = readonly number[];
type Country = 'us' | 'canada';

const raster = tzlookup as (lat: number, lon: number) => string;

const US_ZONE = /^America\/(?:Anchorage|Boise|Chicago|Denver|Detroit|Indiana\/.+|Juneau|Kentucky\/.+|Los_Angeles|Menominee|New_York|North_Dakota\/.+|Sitka|Yakutat)$/;
const CANADA_ZONE = /^America\/(?:Atikokan|Blanc-Sablon|Creston|Dawson_Creek|Edmonton|Fort_Nelson|Goose_Bay|Halifax|Inuvik|Moncton|Regina|Toronto|Thunder_Bay|Vancouver|Whitehorse|Winnipeg|Yellowknife)$/;
const zoneCountry = (zone: string): Country | null =>
    US_ZONE.test(zone) ? 'us' : CANADA_ZONE.test(zone) ? 'canada' : null;

// The border closed around the US side, well clear of either coast.
const US_AREAS: readonly (readonly Point[])[] = [
    [...border.contiguous, [-66.9, 20], [-130, 20], [-130, 48.5]],
    [...border.alaska, [-141, 75], [-180, 75], [-180, 50], [-150, 50]],
];

function contains(area: readonly Point[], lat: number, lon: number): boolean {
    let inside = false;
    let [previousLon, previousLat] = area.at(-1)!;
    for (const [pointLon, pointLat] of area) {
        if ((pointLat > lat) !== (previousLat > lat)
            && lon < (previousLon - pointLon) * (lat - pointLat) / (previousLat - pointLat) + pointLon) inside = !inside;
        [previousLon, previousLat] = [pointLon, pointLat];
    }
    return inside;
}

const countryAt = (lat: number, lon: number): Country =>
    US_AREAS.some(area => contains(area, lat, lon)) ? 'us' : 'canada';

const SEARCH_STEP_DEG = 0.05;
const SEARCH_LIMIT_DEG = 4;
const SEARCH_BEARINGS = Array.from({ length: 16 }, (_, index) => index * Math.PI / 8);

// The packaged raster's cells are up to about 50 km tall and spill across the
// border, where the two countries can keep different clocks. When the cell
// belongs to the other country, use the nearest zone on this side.
export function timeZoneAt(lat: number, lon: number): string {
    const zone = raster(lat, lon);
    const found = zoneCountry(zone);
    // West of this the only US neighbour is Russia.
    if (!found || lon < -142 || lon > -66 || lat < 41) return zone;
    const country = countryAt(lat, lon);
    if (country === found) return zone;
    const lonScale = 1 / Math.cos(lat * Math.PI / 180);
    for (let distance = SEARCH_STEP_DEG; distance < SEARCH_LIMIT_DEG; distance += SEARCH_STEP_DEG) {
        for (const bearing of SEARCH_BEARINGS) {
            const nearLat = lat + distance * Math.cos(bearing);
            const nearLon = lon + distance * lonScale * Math.sin(bearing);
            const near = raster(nearLat, nearLon);
            if (zoneCountry(near) === country && countryAt(nearLat, nearLon) === country) return near;
        }
    }
    return zone;
}
