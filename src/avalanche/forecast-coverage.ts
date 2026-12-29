// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { intersectsWrapped, regionCoverage, US_REGIONS } from '../maps/canadian-land.ts';

export type ForecastCountry = 'ca' | 'us';
type Coverage = (bounds: readonly number[]) => boolean;

// Where each provider could publish a zone, not where it does. Kept apart from
// the parsers so the 3D bundles can ask about coverage without carrying them.
// Boxes that follow the border: a wide one would report Canadian trouble in New
// Hampshire, and a missing corner would claim "no zone" where one exists.
const CANADA = [
    [-141.1, 48.95, -95, 84], [-129, 48.2, -123.2, 49], // the west; Vancouver Island
    [-95, 47.9, -84, 84], [-84.6, 45.4, -76.4, 84], [-83.2, 41.6, -78.9, 45.5], [-79, 43.6, -76.4, 45.5], // Ontario
    [-76.5, 44.9, -71.4, 84], [-71.5, 45.3, -70.3, 84], [-70.4, 47, -67.7, 84], [-67.8, 43.3, -52.5, 84], // Quebec to Newfoundland
];
// US centers forecast past the state outlines here: Haines into British Columbia
// and Yukon, and Cordova offshore.
const US_BEYOND_OUTLINES = [[-137, 59.3, -136, 60], [-146.2, 60.3, -144.6, 60.9]];
export const FORECAST_COVERAGE: Readonly<Record<ForecastCountry, Coverage>> = Object.freeze({
    ca: (bounds: readonly number[]) => intersectsWrapped(bounds, CANADA),
    us: (bounds: readonly number[]) => regionCoverage(bounds, US_REGIONS) || intersectsWrapped(bounds, US_BEYOND_OUTLINES),
});
export const forecastCoverage: Coverage = bounds => Object.values(FORECAST_COVERAGE).some(covers => covers(bounds));
