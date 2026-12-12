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
    type Cache = { limitMb: number; reader: ReturnType<typeof terrainCache.create>; ready: Promise<boolean> | null };
    let cache: Cache | null = null;
    const retire = (current: Cache) => current.ready
        ? current.ready.then(() => current.reader.close()) : current.reader.close();
    const configureCache = (limitMb: number) => {
        if (cache?.limitMb === limitMb) return;
        // Readers are lazy. Drain the old writes before initializing the new
        // budget, even while flat, so a zero budget actually clears storage.
        const reader = terrainCache.create({ limitMb });
        const ready = cache ? retire(cache).then(() => reader.flush()) : null;
        cache = { limitMb, reader, ready };
    };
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
        configureCache(limitMb);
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
        const ownerGeneration = generation;
        const active = () => generation === ownerGeneration && !owner.signal.aborted
            && (mode === 'loading' || mode === 'terrain');
        while (cache && active() && Date.now() >= retryAt) {
            const current = cache;
            if (current.ready) await current.ready;
            if (cache !== current || !active() || Date.now() < retryAt) continue;
            try {
                const result = await current.reader.load(request, owner);
                if (!cache || !active()) break;
                return result;
            } catch (error) {
                const limit = (error as { retryAt?: number } | undefined)?.retryAt;
                if (typeof limit === 'number' && limit > Date.now()) {
                    retryAt = Math.max(retryAt, limit);
                    queueMicrotask(() => { if (cache && generation === ownerGeneration) unavailable(); });
                } else if (cache !== current && (error as Error)?.name === 'AbortError') {
                    // Closing the old owner cancels its subscribers. Only a
                    // still-live MapLibre request can move to the new reader.
                    continue;
                }
                throw error;
            }
        }
        throw new DOMException('Terrain inactive.', 'AbortError');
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
        setCacheLimit(limitMb: number) { if (cache) configureCache(limitMb); },
        reset() { if (mode !== 'flat') flatten(); },
        dispose() { map.off('sourcedata', watch); if (cache) void retire(cache); cache = null; deadline?.clear(); releaseDem(); },
    };
}
