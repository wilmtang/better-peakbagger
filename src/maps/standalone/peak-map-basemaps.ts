// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import type * as MapLibre from 'maplibre-gl';
import { createVisibleDeadline } from '../../ui/visible-deadline.ts';
import { terrainBasemap } from '../../terrain/terrain-basemap.ts';
import { terrainStyle } from '../../terrain/terrain-style.ts';
import type { VectorSprite } from '../../terrain/terrain-style.ts';
import { MAPTOOLKIT_BASEMAP } from '../vector-basemap.ts';
import { vectorMapAvailability } from '../vector-map-availability.ts';
import { createVectorMapRequest, VECTOR_PROTOCOL, vectorRequestUrl } from '../vector-map-request.ts';
import { normalizeLongitude } from './peak-catalog.ts';

export const PEAK_BASEMAPS = [
    { id: 'L_AG', name: 'Esri Topographic', provider: 'Esri' },
    { id: 'L_AI', name: 'Esri Satellite', provider: 'Esri' },
    { id: 'L_XX', name: 'Esri Light Gray', provider: 'Esri' },
    { id: MAPTOOLKIT_BASEMAP.code, name: MAPTOOLKIT_BASEMAP.name, provider: 'Maptoolkit and Mapterhorn' },
] as const;

export const initialPeakBasemap = (id: unknown) => PEAK_BASEMAPS.find(choice => choice.id === id) ?? PEAK_BASEMAPS[0];
// The basemap a new map opens on: the remembered layer when that preference is on.
export const startingPeakBasemap = (settings: { rememberMapLayer: boolean; mapLastLayer: string } | null) =>
    initialPeakBasemap(settings?.rememberMapLayer ? settings.mapLastLayer : null);
export type PeakBasemap = typeof PEAK_BASEMAPS[number];
export type BasemapStatus = { kind: 'loading' | 'ready' | 'unavailable'; selected: PeakBasemap; active: PeakBasemap | null; retryAt?: number };

const ESRI_TILE = /^https:\/\/services\.arcgisonline\.com\/arcgis\/rest\/services\/(?:World_Topo_Map|World_Imagery|Canvas\/World_Light_Gray_Base)\/MapServer\/tile\/\d+\/\d+\/\d+$/i;
const OVERLAY_TILE = /^bpb-overlay:\/\/(?:sentinel|land|snow|slope)\/\d+\/\d+\/\d+\/\d+$/;
const CUSTOM_TILE = /^bpb-custom-[a-z0-9]+:\/\/tile\/[a-z0-9_~-]+\/\d+\/\d+\/\d+$/i;
export function peakMapRequest(url: string): MapLibre.RequestParameters {
    if (OVERLAY_TILE.test(url) || CUSTOM_TILE.test(url) || /^bpb-dem:\/\/\d+\/\d+\/\d+\.webp$/.test(url)) return { url };
    if (ESRI_TILE.test(url)) return { url }; // Cross-origin tiles use MapLibre's same-origin credential policy.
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
    onCommit(choice: PeakBasemap): void;
}

// Stage fresh source IDs under the current imagery. The shared overlay and
// peak sources keep their identity across a slow, failed, or superseded swap.
export function createPeakBasemaps({ map, maplibre, initial, before, cooldowns, onStatus, onCommit }: Options) {
    let selected = initial, active: BaseLayers | null = null, pending: BaseLayers | null = null;
    let generation = 0, attempt: AbortController | null = null, deadline: ReturnType<typeof createVisibleDeadline> | null = null;
    let status: BasemapStatus['kind'] = 'loading';
    let inspectActive = false;
    const vectorRequests = new Set<AbortController>();
    const announce = (kind: BasemapStatus['kind']) => {
        status = kind;
        onStatus({ kind, active: active?.choice ?? null, selected, retryAt: cooldowns.get(selected.id) });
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
    maplibre.addProtocol(VECTOR_PROTOCOL, (parameters, owner) => {
        const retryAt = cooldowns.get(MAPTOOLKIT_BASEMAP.code) ?? 0;
        if (retryAt > Date.now()) return Promise.reject(Object.assign(new Error('Map service is busy.'), { retryAt }));
        vectorRequests.add(owner);
        return vector(parameters, owner).finally(() => vectorRequests.delete(owner));
    });

    const load = async (choice: PeakBasemap, retry = false) => {
        if (attempt && selected.id === choice.id || !retry && status === 'ready' && active?.choice.id === choice.id) return;
        cancel(); selected = choice;
        if (!retry && active?.choice.id === choice.id) { announce('ready'); return; }
        if ((cooldowns.get(choice.id) ?? 0) > Date.now()) { announce('unavailable'); return; }
        const owner = new AbortController(); attempt = owner;
        deadline = createVisibleDeadline(map.getContainer().ownerDocument, 15000, fail);
        announce('loading');
        const prefix = `bpb-base-${generation}-`;
        const style = choice.id === MAPTOOLKIT_BASEMAP.code ? await (async () => {
            // The shared loader bounds the request and body. This signal also
            // cancels the transport when a newer basemap choice replaces it.
            const fetchStyle = globalThis.fetch.bind(globalThis);
            const loader = terrainStyle.createVectorStyleLoader({ styleUrl: MAPTOOLKIT_BASEMAP.styleUrl,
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
                const drape = terrainBasemap.drapeFromCode(choice.id, choice.name);
                if (!drape) throw new Error('Unsupported basemap.');
                const { tiles, tileSize, minzoom, maxzoom } = drape;
                const id = prefix + 'raster';
                map.addSource(id, { type: 'raster', tiles, tileSize, minzoom, maxzoom }); entry.sources.push(id);
                map.addLayer({ id, type: 'raster', source: id, paint: { 'raster-fade-duration': 0 } }, insert); entry.layers.push(id);
            }
        } catch (error) { fail(error); }
    };

    const coverageAt = (entry: BaseLayers, settled: boolean) => {
        const style = { tileManagers: Object.fromEntries(entry.sources.map(id => [id, map.style?.tileManagers?.[id]]).filter(([, manager]) => manager)) };
        const center = map.getCenter();
        const isVector = entry.choice.id === MAPTOOLKIT_BASEMAP.code;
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
        announce('ready'); onCommit(active.choice);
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
        start() { void load(selected, true); },
        select(id: string) { const choice = PEAK_BASEMAPS.find(item => item.id === id); if (choice) void load(choice); },
        retry() { if (status === 'unavailable') void load(selected, true); },
        beforeOverlay: () => active?.firstSymbol ?? before,
        suspend,
        dispose() { map.off('render', progress); map.off('idle', idle); map.off('moveend', moved); suspend(); maplibre.removeProtocol(VECTOR_PROTOCOL); },
    };
}
