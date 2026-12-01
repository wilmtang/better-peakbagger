// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type * as MapLibre from 'maplibre-gl';
import { terrainCache } from '../../terrain/terrain-cache.ts';
import { createVisibleDeadline } from '../../ui/visible-deadline.ts';
import { holdProtocol } from '../engine/protocols.ts';
import { applyLod } from '../engine/tile-lod.ts';

export type TerrainMode = 'flat' | 'loading' | 'terrain' | 'unavailable';
const SOURCE = 'bpb-peak-terrain';

export function createPeakTerrain(map: MapLibre.Map, maplibre: typeof MapLibre, onMode: (mode: TerrainMode, retryAt: number) => void, initialRetryAt: number) {
    let mode: TerrainMode = 'flat';
    let cache: ReturnType<typeof terrainCache.create> | null = null;
    let deadline: ReturnType<typeof createVisibleDeadline> | null = null;
    let retryAt = initialRetryAt, generation = 0;
    const show = (value: TerrainMode) => { mode = value; onMode(value, retryAt); };
    const flatten = (value: TerrainMode = 'flat') => {
        deadline?.clear(); deadline = null;
        generation++;
        if (map.getTerrain()) map.setTerrain(null);
        if (map.getSource(SOURCE)) map.removeSource(SOURCE);
        map.dragRotate.disable(); map.touchZoomRotate.disableRotation(); map.touchPitch.disable(); map.keyboard.disableRotation();
        map.jumpTo({ pitch: 0, bearing: 0 }, { layout: true });
        map.setMaxPitch(0);
        show(value);
    };
    const unavailable = () => flatten('unavailable');
    const loaded = () => {
        if (mode !== 'loading') return;
        deadline?.clear(); deadline = null; show('terrain');
    };
    const begin = (limitMb: number) => {
        if (mode !== 'flat' && mode !== 'unavailable' || Date.now() < retryAt) return;
        cache ??= terrainCache.create({ limitMb });
        show('loading');
        deadline = createVisibleDeadline(map.getContainer().ownerDocument, 15000, unavailable);
        try {
            map.addSource(SOURCE, { type: 'raster-dem', tiles: ['bpb-dem://{z}/{x}/{y}.webp'], encoding: 'terrarium', tileSize: 512, maxzoom: 18 });
            // The frame's measured elevation tuning: without it a small tilt
            // drops whole levels at once and the drape blinks.
            applyLod(map, SOURCE, 'dem');
            map.setTerrain({ source: SOURCE, exaggeration: 1 });
        } catch { unavailable(); }
    };
    const releaseDem = holdProtocol(maplibre, terrainCache.PROTOCOL, async (request, owner) => {
        const reader = cache, ownerGeneration = generation;
        if (!reader || mode === 'flat' || mode === 'unavailable') throw new DOMException('Terrain inactive.', 'AbortError');
        try {
            const result = await reader.load(request, owner);
            if (owner.signal.aborted || cache !== reader) throw new DOMException('Terrain inactive.', 'AbortError');
            return result;
        } catch (error) {
            const limit = (error as { retryAt?: number } | undefined)?.retryAt;
            if (typeof limit === 'number' && limit > Date.now()) {
                retryAt = Math.max(retryAt, limit);
                queueMicrotask(() => { if (cache === reader && generation === ownerGeneration && (mode === 'loading' || mode === 'terrain')) unavailable(); });
            }
            throw error;
        }
    });
    const watch = (event: MapLibre.MapSourceDataEvent) => {
        // Metadata or a completed 404 is insufficient. Wait for an actual DEM tile.
        if (mode !== 'loading' || event.sourceId !== SOURCE || event.tile?.state !== 'loaded') return;
        map.setMaxPitch(80); map.dragRotate.enable(); map.touchZoomRotate.enableRotation(); map.touchPitch.enable(); map.keyboard.enableRotation();
        map.jumpTo({ pitch: 60 }, { layout: true });
        loaded();
    };
    map.on('sourcedata', watch);
    return {
        toggle(limitMb: number) { if (mode === 'loading' || mode === 'terrain') flatten(); else begin(limitMb); },
        reset() { if (mode !== 'flat') flatten(); },
        dispose() { map.off('sourcedata', watch); void cache?.close(); cache = null; deadline?.clear(); releaseDem(); },
    };
}
