// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Moves a peak dot from its database coordinates to the summit the 3D terrain
// draws, for the Peakbagger-page frame and the standalone map alike.

import type { Map as MapLibreMap } from 'maplibre-gl';

export interface SnapPoint { readonly lon: number; readonly lat: number }
export interface SnapPeak extends SnapPoint { readonly id: number | string }
type SnapMap = Pick<MapLibreMap, 'getCenter' | 'getZoom' | 'queryTerrainElevation'>;

// Peakbagger's database coordinate is commonly a few dozen meters off the
// DEM's rendered apex, which a pitched camera turns into a ring sitting visibly
// downslope. Each dot is walked uphill on the rendered terrain to the nearest
// local summit — but never further than the leash, never onto ground that keeps
// rising past it (that is a neighboring, bigger mountain, not this dot's
// summit), and never up more than the rise leash: matching the horizontal
// leash, 100 m of gain exceeds any plausible coordinate error times any
// plausible smoothed-DEM slope, so such a "summit" is a taller neighbor whose
// own apex sits inside the horizontal leash, or a DEM artifact. Peakbagger's
// feed carries no peak elevation, so gain above the feed point's own terrain is
// the only vertical reference every dot has.
const LEASH_M = 100, RISE_M = 100, STRIDE_M = 24, FINEST_STRIDE_M = 3;
const METERS_PER_DEGREE_LAT = 111320;
// The eight compass directions a snap step can move in.
const COMPASS_STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;
// ~10 dense screenfuls; a long pan session stays bounded.
const CACHE_LIMIT = 4000;

// Walk one dot uphill on the rendered terrain to the local summit near its
// database coordinates, so it reads as "on top" once relief exists to betray a
// few dozen meters of coordinate error. The climb queries the same DEM the
// mountains are drawn from, in shrinking compass strides. Everything fails
// closed to the feed's own coordinates:
// - MapLibre reports elevation 0 for a DEM tile it has not loaded, which is
//   indistinguishable from the sea — an unreadable start (null) must not
//   "climb" toward whatever ground happens to be loaded nearby.
// - A resting point must be a genuine local maximum: if the ground keeps
//   rising in some direction just past it (a leash-length slope), the dot is on
//   a neighboring, bigger mountain's flank — not its own summit.
// - The climb may not gain more than RISE_M: within one leash, that much height
//   is a taller neighboring feature's own summit (or a DEM spike), never a
//   plausible correction of the feed coordinate.
function climbToLocalSummit(map: SnapMap, feed: SnapPoint): SnapPoint | null {
    const metersPerDegreeLon = METERS_PER_DEGREE_LAT * Math.cos(feed.lat * Math.PI / 180);
    if (!(metersPerDegreeLon > 0)) return null;
    // MapLibre reads only the world copy on screen, which past the 180th
    // meridian is a full turn from the database longitude.
    const turn = 360 * Math.round((map.getCenter().lng - feed.lon) / 360);
    const elevationAt = (lon: number, lat: number) => {
        try {
            const elevation = map.queryTerrainElevation([lon + turn, lat]);
            return elevation !== null && Number.isFinite(elevation) ? elevation : 0;
        } catch {
            return 0;
        }
    };
    const metersFromFeed = (lon: number, lat: number) =>
        Math.hypot((lon - feed.lon) * metersPerDegreeLon, (lat - feed.lat) * METERS_PER_DEGREE_LAT);
    const startElevation = elevationAt(feed.lon, feed.lat);
    if (!(startElevation > 0)) return null;
    let best = startElevation, { lon, lat } = feed;
    for (let stride = STRIDE_M; stride >= FINEST_STRIDE_M; stride /= 2) {
        for (let moved = true; moved;) {
            moved = false;
            for (const [east, north] of COMPASS_STEPS) {
                const stepLon = lon + east * stride / metersPerDegreeLon;
                const stepLat = lat + north * stride / METERS_PER_DEGREE_LAT;
                if (metersFromFeed(stepLon, stepLat) > LEASH_M) continue;
                const elevation = elevationAt(stepLon, stepLat);
                if (elevation > best) {
                    best = elevation;
                    lon = stepLon;
                    lat = stepLat;
                    moved = true;
                }
            }
        }
    }
    if (best - startElevation > RISE_M) return feed;
    if (lon !== feed.lon || lat !== feed.lat) {
        for (const [east, north] of COMPASS_STEPS) {
            const beyondLon = lon + east * FINEST_STRIDE_M / metersPerDegreeLon;
            const beyondLat = lat + north * FINEST_STRIDE_M / METERS_PER_DEGREE_LAT;
            if (elevationAt(beyondLon, beyondLat) > best) return feed;
        }
    }
    return { lon, lat };
}

/**
 * Remembers one verdict per peak and reuses it until the camera crosses into a
 * higher integer zoom level. queryTerrainElevation reads whatever terrain tiles
 * happen to be loaded, and tilting the camera can change their resolution — on
 * a knife-edge ridge the coarser DEM's apex sits somewhere else entirely, so an
 * uncached dot wandered with every tilt. A higher integer zoom is the only
 * event allowed to adopt a potentially finer DEM sample; it also leaves every
 * settle after a readable verdict free of climbing. See docs/3d-peak-markers.md,
 * "Known limitations".
 */
export function createSummitSnap() {
    // Recency-ordered, so the least-recently used verdict trims first.
    const verdicts = new Map<string, SnapPoint & { readonly zoom: number }>();
    const keyOf = ({ id, lon, lat }: SnapPeak) => `${id}:${lon}:${lat}`;
    return {
        /** Climbs where no verdict covers this zoom yet; the peak's own point when none is readable. */
        snap(map: SnapMap, peak: SnapPeak): SnapPoint {
            const zoom = Math.floor(map.getZoom()), key = keyOf(peak);
            let verdict = verdicts.get(key);
            if (!verdict || verdict.zoom < zoom) {
                const climbed = climbToLocalSummit(map, peak);
                if (climbed) verdict = { zoom, lon: climbed.lon, lat: climbed.lat };
                // An unreadable start is missing data, not a verdict — leave the
                // dot at the feed position and let the next call retry.
                else if (!verdict) return peak;
                // An unreadable climb with a stale verdict means zooming in outran
                // the finer DEM tile: hold the stale verdict (its zoom stays old,
                // so the next call re-climbs once the tile loads) rather than
                // hopping to the feed coordinates and back off the summit.
            }
            // Delete-then-set refreshes recency: dots still on screen must never
            // be the ones trimmed.
            verdicts.delete(key);
            verdicts.set(key, verdict);
            while (verdicts.size > CACHE_LIMIT) verdicts.delete(verdicts.keys().next().value!);
            return verdict;
        },
        /** The remembered verdict, or the peak's own point; never climbs. */
        held(peak: SnapPeak): SnapPoint { return verdicts.get(keyOf(peak)) ?? peak; },
        clear() { verdicts.clear(); },
    };
}
