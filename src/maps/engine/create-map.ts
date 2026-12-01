// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One construction path for every extension-origin MapLibre document: the
// Peakbagger-page 3D frame, the standalone map and the 2D vector paint frame.
// It owns the packaged worker and the defaults those maps had let drift.

import type * as MapLibre from 'maplibre-gl';
import { TILE_CACHE_ZOOM_LEVELS } from './tile-lod.ts';

export const ENGINE_MAP_DEFAULTS = Object.freeze({
    // Each surface renders its own credits from the basemap catalog.
    attributionControl: false,
    fadeDuration: 0,
    // MapLibre 6 defaults this to 4, which changes source overscaling and
    // queryRenderedFeatures results; every map keeps the v5 behavior.
    zoomLevelsToOverscale: undefined,
    // Tilting and tilting back must stay a cache hit (measured in terrain:lod).
    maxTileCacheZoomLevels: TILE_CACHE_ZOOM_LEVELS,
} satisfies Partial<MapLibre.MapOptions>);

export function createEngineMap(maplibre: typeof MapLibre, workerUrl: string, options: MapLibre.MapOptions): MapLibre.Map {
    maplibre.setWorkerUrl(workerUrl);
    return new maplibre.Map({ ...ENGINE_MAP_DEFAULTS, ...options });
}

// WebGL2 initialization failures are a reason to offer Retry, not a crash.
export const isGpuInitializationError = (maplibre: typeof MapLibre, error: unknown) =>
    typeof maplibre.GPUInitializationError === 'function' && error instanceof maplibre.GPUInitializationError;
