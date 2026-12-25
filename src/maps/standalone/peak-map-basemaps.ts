// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type * as MapLibre from 'maplibre-gl';
import type { SettingsData } from '../../settings/settings.ts';
import { experimentalFeatureEnabled } from '../../settings/experimental-features.ts';
import { settingsSchema } from '../../settings/settings-schema.ts';
import { createVisibleDeadline } from '../../ui/visible-deadline.ts';
import { terrainStyle } from '../../terrain/terrain-style.ts';
import type { VectorSprite } from '../../terrain/terrain-style.ts';
import { MAPTOOLKIT_BASEMAP } from '../vector-basemap.ts';
import { vectorMapAvailability } from '../vector-map-availability.ts';
import { createVectorMapRequest, VECTOR_PROTOCOL, vectorRequestUrl } from '../vector-map-request.ts';
import { normalizeLongitude } from './peak-catalog.ts';
import { basemapById, basemapsFor, type CatalogBasemap } from '../catalog/basemaps.ts';
import { createRasterRequest, rasterProviderUrl, rasterSourceTemplate, RASTER_PROTOCOL } from '../engine/raster-protocol.ts';
import { holdProtocol } from '../engine/protocols.ts';
import { applyLod } from '../engine/tile-lod.ts';

// The standalone picker lists the catalog's standalone basemaps in catalog order.
export const PEAK_BASEMAPS: readonly CatalogBasemap[] = basemapsFor('standalone');

// What the picker offers under these settings. The start card reserves room for
// all of PEAK_BASEMAPS instead, because settings arrive after its first paint.
export const offeredPeakBasemaps = (settings: SettingsData | null): readonly CatalogBasemap[] =>
    settings && experimentalFeatureEnabled(settings, 'maptoolkit')
        ? PEAK_BASEMAPS : PEAK_BASEMAPS.filter(base => base.id !== MAPTOOLKIT_BASEMAP.code);

export const initialPeakBasemap = (id: unknown): PeakBasemap => {
    const entry = basemapById(id);
    return entry && entry.surfaces.includes('standalone') ? entry : PEAK_BASEMAPS[0]!;
};
// The basemap a new map opens on: the remembered layer when that preference is on.
export function startingPeakBasemap(settings: SettingsData | null) {
    return initialPeakBasemap(settings && settingsSchema.peakMapLayer(settings));
}
export type PeakBasemap = CatalogBasemap;
export type BasemapStatus = { kind: 'loading' | 'ready' | 'unavailable'; selected: PeakBasemap; active: PeakBasemap | null; retryAt?: number };

const OVERLAY_TILE = /^bpb-overlay:\/\/(?:sentinel|land|snow|slope)\/\d+\/\d+\/\d+\/\d+$/;
const CUSTOM_TILE = /^bpb-custom-[a-z0-9]+:\/\/tile\/[a-z0-9_~-]+\/\d+\/\d+\/\d+$/i;
export function peakMapRequest(url: string): MapLibre.RequestParameters {
    if (OVERLAY_TILE.test(url) || CUSTOM_TILE.test(url) || /^bpb-dem:\/\/\d+\/\d+\/\d+\.webp$/.test(url)) return { url };
    // Catalog rasters arrive through the credential-free raster protocol.
    if (url.startsWith(RASTER_PROTOCOL + '://')) {
        const target = rasterProviderUrl(url);
        if (!target || !target.entry.surfaces.includes('standalone')) throw new Error('Unapproved raster tile.');
        return { url };
    }
    return { url: vectorRequestUrl(url) }; // The protocol fetch omits credentials and referrers.
}

interface BaseLayers {
    choice: PeakBasemap;
    sources: string[];
    layers: string[];
    firstSymbol?: string;
    glyphs?: string | null;
    sprite?: VectorSprite | null;
}

interface Options {
    map: MapLibre.Map;
    maplibre: typeof MapLibre;
    initial: PeakBasemap;
    before: string;
    cooldowns: Map<string, number>;
    onStatus(status: BasemapStatus): void;
    onCommit(choice: PeakBasemap, chosenAt: number | null): void;
}

// Stage fresh source IDs under the current imagery. The shared overlay and
// peak sources keep their identity across a slow, failed, or superseded swap.
export function createPeakBasemaps({ map, maplibre, initial, before, cooldowns, onStatus, onCommit }: Options) {
    let selected = initial, active: BaseLayers | null = null, pending: BaseLayers | null = null;
    let generation = 0, attempt: AbortController | null = null, deadline: ReturnType<typeof createVisibleDeadline> | null = null;
    let status: BasemapStatus['kind'] = 'loading';
    let inspectActive = false;
    let chosenAt: number | null = null;
    const vectorRequests = new Set<AbortController>();
    const announce = (kind: BasemapStatus['kind']) => {
        status = kind;
        onStatus({ kind, active: active?.choice ?? null, selected, retryAt: cooldowns.get(selected.id) });
    };
    const commit = (entry: BaseLayers) => {
        const remember = chosenAt;
        chosenAt = null;
        announce('ready'); onCommit(entry.choice, remember);
    };
    const setResources = (glyphs: string | null, sprite: VectorSprite | null) => {
        map.setGlyphs(glyphs);
        map.setSprite(Array.isArray(sprite) ? null : sprite);
        if (Array.isArray(sprite)) for (const item of sprite) map.addSprite(item.id, item.url);
    };
    const remove = (entry: BaseLayers | null) => {
        if (!entry) return;
        for (const id of entry.layers.toReversed()) if (map.getLayer(id)) map.removeLayer(id);
        for (const id of entry.sources.toReversed()) if (map.getSource(id)) map.removeSource(id);
    };
    const cancel = () => {
        generation++; attempt?.abort(); attempt = null; deadline?.clear(); deadline = null;
        if (pending) {
            remove(pending); pending = null;
            setResources(active?.glyphs ?? null, active?.sprite ?? null);
        }
    };
    const fail = (error?: unknown) => {
        const retryAt = (error as { retryAt?: number } | undefined)?.retryAt;
        if (typeof retryAt === 'number' && Number.isFinite(retryAt)) cooldowns.set(selected.id, Math.max(cooldowns.get(selected.id) ?? 0, retryAt));
        cancel(); announce('unavailable');
    };
    const vector = createVectorMapRequest({ onRateLimit(error) {
        const id = MAPTOOLKIT_BASEMAP.code;
        cooldowns.set(id, Math.max(error.retryAt ?? 0, cooldowns.get(id) ?? 0));
        if (selected.id === id) queueMicrotask(() => {
            if (selected.id === id && (cooldowns.get(id) ?? 0) > Date.now()) fail(error);
        });
    } });
    const releaseVector = holdProtocol(maplibre, VECTOR_PROTOCOL, (parameters, owner) => {
        const retryAt = cooldowns.get(MAPTOOLKIT_BASEMAP.code) ?? 0;
        if (retryAt > Date.now()) return Promise.reject(Object.assign(new Error('Map service is busy.'), { retryAt }));
        vectorRequests.add(owner);
        return vector(parameters, owner).finally(() => vectorRequests.delete(owner));
    });
    // A provider's 429 cools that basemap down; the selected one fails over to Retry.
    const raster = createRasterRequest({ onRateLimit(entry, error) {
        cooldowns.set(entry.id, Math.max(error.retryAt ?? 0, cooldowns.get(entry.id) ?? 0));
        if (selected.id === entry.id) queueMicrotask(() => {
            if (selected.id === entry.id && (cooldowns.get(entry.id) ?? 0) > Date.now()) fail(error);
        });
    } });
    const releaseRaster = holdProtocol(maplibre, RASTER_PROTOCOL, (parameters, owner) => {
        const target = rasterProviderUrl(parameters.url);
        const retryAt = target ? cooldowns.get(target.entry.id) ?? 0 : 0;
        if (retryAt > Date.now()) return Promise.reject(Object.assign(new Error('Map service is busy.'), { retryAt }));
        vectorRequests.add(owner);
        return raster(parameters, owner).finally(() => vectorRequests.delete(owner));
    });

    const load = async (choice: PeakBasemap, action: 'start' | 'select' | 'retry', remember = false) => {
        const picked = action === 'select';
        if (attempt && selected.id === choice.id || picked && status === 'ready' && active?.choice.id === choice.id) return;
        cancel(); selected = choice;
        // Retry carries the picker's intent. Starting or resuming a renderer
        // may restore imagery but must not change the saved default.
        chosenAt = remember && (picked || chosenAt !== null) ? Date.now() : null;
        if ((cooldowns.get(choice.id) ?? 0) > Date.now()) { announce('unavailable'); return; }
        // The retained source may have lost all usable tiles after a move.
        // Only skip staging when it can still paint the current viewport.
        if (picked && active?.choice.id === choice.id) {
            try {
                if (coverageAt(active, true).usable) { commit(active); return; }
            } catch { fail(); return; }
        }
        const owner = new AbortController(); attempt = owner;
        deadline = createVisibleDeadline(map.getContainer().ownerDocument, 15000, fail);
        announce('loading');
        const prefix = `bpb-base-${generation}-`;
        const style = choice.kind === 'vector' ? await (async () => {
            // The shared loader bounds the request and body. This signal also
            // cancels the transport when a newer basemap choice replaces it.
            const fetchStyle = globalThis.fetch.bind(globalThis);
            const loader = terrainStyle.createVectorStyleLoader({ styleUrl: choice.vector.styleUrl,
                fetch: (url, init) => fetchStyle(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, owner.signal]) : owner.signal }) });
            return terrainStyle.renderingStyle(await loader.load());
        })().catch(error => { if (!owner.signal.aborted) fail(error); return null; }) : null;
        if (owner.signal.aborted) return;
        const entry: BaseLayers = { choice, sources: [], layers: [], glyphs: style?.glyphs, sprite: style?.sprite };
        pending = entry;
        const insert = active?.layers[0] ?? before;
        try {
            if (style) {
                setResources(entry.glyphs ?? null, entry.sprite ?? null);
                for (const [id, source] of Object.entries(style.sources)) {
                    map.addSource(prefix + id, source as MapLibre.SourceSpecification); entry.sources.push(prefix + id);
                }
                for (const layer of style.layers) {
                    const id = prefix + layer.id;
                    map.addLayer({ ...layer, id, ...(layer.source ? { source: prefix + layer.source } : {}) } as MapLibre.AddLayerObject, insert);
                    entry.layers.push(id);
                    if (layer.type === 'symbol') entry.firstSymbol ??= id;
                }
            } else {
                if (choice.kind !== 'raster') throw new Error('Unsupported basemap.');
                const id = prefix + 'raster';
                map.addSource(id, { type: 'raster', tiles: [rasterSourceTemplate(choice)], tileSize: choice.tileSize, minzoom: choice.minzoom,
                    maxzoom: choice.maxzoom.standalone, scheme: choice.scheme }); entry.sources.push(id);
                applyLod(map, id, choice.lod === 'thrifty' ? 'thrifty-drape' : 'drape');
                map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-fade-duration': 0 } }, insert); entry.layers.push(id);
            }
        } catch (error) { fail(error); }
    };

    const coverageAt = (entry: BaseLayers, settled: boolean) => {
        const style = { tileManagers: Object.fromEntries(entry.sources.map(id => [id, map.style?.tileManagers?.[id]]).filter(([, manager]) => manager)) };
        const center = map.getCenter();
        const isVector = entry.choice.kind === 'vector';
        return vectorMapAvailability({ style }, isVector && !settled ? { center: [center.lat, normalizeLongitude(center.lng)] } : {});
    };
    const check = (settled = false) => {
        if (!pending?.sources.length) {
            if (settled && inspectActive && active && selected.id === active.choice.id && !attempt) {
                inspectActive = false;
                const coverage = coverageAt(active, true);
                if (coverage.requested && !coverage.usable) announce('unavailable');
                else if (coverage.usable && (cooldowns.get(selected.id) ?? 0) <= Date.now() && status === 'unavailable') announce('ready');
            }
            return;
        }
        const coverage = coverageAt(pending, settled);
        if (!coverage.usable) {
            if (settled && coverage.requested) fail();
            return;
        }
        const old = active;
        active = pending; pending = null; attempt = null; deadline?.clear(); deadline = null;
        remove(old);
        if (!active.sprite && !active.glyphs && (old?.sprite || old?.glyphs)) setResources(null, null);
        commit(active);
    };
    const progress = () => { try { check(); } catch { fail(); } };
    const idle = () => { try { check(true); } catch { fail(); } };
    const moved = () => { inspectActive = true; };
    map.on('render', progress); map.on('idle', idle); map.on('moveend', moved);
    const suspend = () => {
        cancel(); remove(active); active = null; inspectActive = false;
        for (const owner of vectorRequests) owner.abort();
        vectorRequests.clear();
    };
    return {
        start() { void load(selected, 'start'); },
        select(id: string, remember: boolean) {
            const choice = PEAK_BASEMAPS.find(item => item.id === id);
            if (choice) void load(choice, 'select', remember);
        },
        retry(remember: boolean) { if (status === 'unavailable') void load(selected, 'retry', remember); },
        beforeOverlay: () => active?.firstSymbol ?? before,
        suspend,
        dispose() { map.off('render', progress); map.off('idle', idle); map.off('moveend', moved); suspend(); releaseVector(); releaseRaster(); },
    };
}
