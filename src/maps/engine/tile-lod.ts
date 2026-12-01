// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Tile level-of-detail tuning shared by every MapLibre map that shows terrain:
// the Peakbagger-page 3D frame and the standalone map. The measurements below
// were taken in the frame with terrain:lod and apply to both.

import type * as MapLibre from 'maplibre-gl';

// With terrain on, MapLibre picks a per-tile zoom for every source from a
// pitch-sensitive heuristic. At its stock setting a ~2 degree tilt can drop
// the drape under the camera a whole level, which halves the topo's
// resolution across most of the frame in one step and snaps back when the
// tilt is undone. Tightening the spread to 4 zoom levels holds the drape at
// full resolution through the pitches the 3D view actually uses, at the cost
// of roughly 2-3x more tile requests — so it is opt-out per layer (see
// thriftyLod).
//
// Measured with terrain:lod once the elevation ladder below was tuned, since
// the plan expected this setting to be buying sharpness the render targets
// then discard. It is not. The drape is painted into 2048px targets from
// 256px tiles, so the finest level each render-to-texture band can carry is
// its own level plus three, and a pitched frame holds several bands at once.
// At (4, 3) the drape sits exactly on that ceiling across the whole frame at
// every pitch measured. MapLibre's stock setting leaves the horizon band 2-3
// levels below what the pipeline would have carried, and (6, 1.5) leaves it
// 1-2 below. The extra tiles are buying real far-band detail, not waste.
export const DRAPE_LOD_ZOOM_LEVELS_ON_SCREEN = 4;
export const DRAPE_LOD_TILE_COUNT_RATIO = 3;

// A thrifty layer (see thriftyLod) still gets a setting, just a cheaper one.
// Leaving MapLibre's stock heuristic in place was not a neutral default: on
// OpenTopoMap, terrain:lod measured the drape falling to level 8 at pitch 70
// where the render targets were carrying level 11, and a 66->70 tilt stepping
// the far band three levels at once — an 8x change in texel size for four
// degrees of camera. One frame spanned seven zoom levels. That is visible,
// and it is the artifact users report after the elevation ladder is fixed.
//
// (6, 1.5) recovers most of it for a fraction of the traffic the full tuning
// costs: measured over the same sweep, the far band lands 1 level under the
// ceiling instead of 2-3, and the worst frame spans five levels instead of
// seven. Traffic goes to roughly 140-180 drape tiles from about 110 on the
// stock heuristic, where (4, 3) costs about 590. Call it 1.5x on a donated
// server to buy back most of the sharpness, against 5x for the rest of it.
// That ratio is the whole argument for keeping two settings.
//
// The per-pitch census numbers are stable run to run; the sweep total is not
// (136/151/151/176 over four runs), so treat the ratio as the finding and the
// totals as approximate.
export const THRIFTY_DRAPE_LOD_ZOOM_LEVELS_ON_SCREEN = 6;
export const THRIFTY_DRAPE_LOD_TILE_COUNT_RATIO = 1.5;

// The same tuning for the elevation source, which needs it for two reasons
// the drape setting cannot cover.
//
// First, MapLibre's stock ladder skips rungs: measured with terrain:lod, one
// frame holds level 13 near the camera and level 8 at the horizon while 9
// through 12 go unused. A fallback then has nowhere gradual to land — it
// drops several levels at once, which is what reads as a blink rather than
// as loading. At (6, 1.5) the horizon band moves up a level or more and no
// frame spans more than two levels.
//
// Second, MapLibre does not paint the drape straight onto the screen: it
// paints into render-to-texture tiles whose grid is sized from the *DEM*
// source's LOD function (TerrainTileManager.update passes
// tileManager._source.calculateTileZoom). So tuning only 'basemap' raises
// how many topo tiles are fetched without raising the ceiling they are
// painted into. Tuning the elevation source is what lifts that ceiling.
//
// (6, 1.5) was the best of the settings measured; tighter values pushed the
// render-target count from ~15 toward 20 (MapLibre pools 30) and made the
// per-degree behaviour worse, not better.
export const TERRAIN_LOD_ZOOM_LEVELS_ON_SCREEN = 6;
export const TERRAIN_LOD_TILE_COUNT_RATIO = 1.5;
// How many screenfuls of off-screen tiles MapLibre keeps per source before
// evicting; its own default is 5 (util/config.ts MAX_TILE_CACHE_ZOOM_LEVELS).
export const TILE_CACHE_ZOOM_LEVELS = 8;

export type LodPolicy = 'drape' | 'thrifty-drape' | 'dem';
const PARAMS: Record<LodPolicy, [number, number]> = {
    drape: [DRAPE_LOD_ZOOM_LEVELS_ON_SCREEN, DRAPE_LOD_TILE_COUNT_RATIO],
    'thrifty-drape': [THRIFTY_DRAPE_LOD_ZOOM_LEVELS_ON_SCREEN, THRIFTY_DRAPE_LOD_TILE_COUNT_RATIO],
    dem: [TERRAIN_LOD_ZOOM_LEVELS_ON_SCREEN, TERRAIN_LOD_TILE_COUNT_RATIO],
};

// Tune one source. Older MapLibre builds, or a source already removed, are ignored.
export function applyLod(map: Pick<MapLibre.Map, 'setSourceTileLodParams'> | null | undefined, sourceId: string, policy: LodPolicy) {
    if (!map || typeof map.setSourceTileLodParams !== 'function') return;
    try { map.setSourceTileLodParams(PARAMS[policy][0], PARAMS[policy][1], sourceId); }
    catch { /* An older MapLibre or a source that already went away. */ }
}
