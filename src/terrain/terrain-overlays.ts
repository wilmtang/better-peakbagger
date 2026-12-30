// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Map as MapLibreMap, RasterTileSource } from 'maplibre-gl';
import type { ForecastShape } from '../avalanche/forecast-shapes.ts';
import type { AvalancheRenderer, AvalancheView } from '../maps/avalanche-style.ts';
import { createTerrainAvalanche } from './terrain-avalanche.ts';
import { createTerrainWildfires } from './terrain-wildfires.ts';
import { createOverlayTiles, type OverlayScene } from '../maps/map-overlay-tiles.ts';
import { createSentinelSession } from '../maps/sentinel-session.ts';
import { CELL_MAX_TILE_ZOOM } from '../maps/cell-coverage.ts';
import { SNOW_DEPTH_MAX_ZOOM } from '../maps/snow-depth.ts';
import { SENTINEL_ATTRIBUTION } from '../maps/sentinel-core.ts';
import { overlayAttribution, OVERLAY_MAX_TILE_ZOOM, OVERLAY_MIN_ZOOM, SLOPE_MIN_ZOOM, needsStravaPage, offersRetry, rasterLoadingText, rasterTileStatus, SLOPE_SOURCE_FAILED, STRAVA_BUSY, slopeStatusText } from '../maps/map-overlay-providers.ts';
import { readLayerSnapshot, mergeLandCooldowns, mergeSlopeCooldowns } from '../maps/map-layer-protocol.ts';
import { settingsSchema as Schema, type SlopeProvider } from '../settings/settings-schema.ts';
import { createBCTileFetch } from '../maps/bc-land-client.ts';
import { createStravaTileFetch, type StravaReason } from '../maps/strava-heatmap.ts';
import { createCustomRenderer } from '../maps/custom-overlay-render.ts';
import { createCustomParser } from '../maps/custom-overlay-parser.ts';
import { readCustomRegistry } from '../maps/custom-overlay-schema.ts';
import { createCustomClient, createCustomPool, customFailure } from '../maps/custom-overlay-client.ts';
import { probeCustomSource } from '../maps/custom-overlay-probe.ts';
import { DEFAULT_OVERLAY_ORDER } from '../maps/map-overlay-order.ts';
import { overlayBefore, restackOverlays } from '../maps/maplibre-overlay-order.ts';

// The authorized renderer searches its own catalog. No scene geometry, remote
// tile URLs or executable styles cross the page/frame boundary.
type Snapshot = NonNullable<ReturnType<typeof readLayerSnapshot>>;
type Failure = { code?: string; retryAt?: number | null; name?: string; message?: string; slopeSource?: SlopeProvider };
interface OverlayOptions {
    map: MapLibreMap; maplibre: typeof import('maplibre-gl'); document: Document;
    includeBC?: boolean;
    // The surface that owns settings supplies this, and snapshots never do: a
    // page can forge those. Null draws no slope until a choice is confirmed.
    slopeSource: SlopeProvider | null;
    onSlopeSourceRetry?: () => void;
    beforeLayer?: () => string | undefined;
    post(type: string, detail?: Record<string, unknown>): void;
}
// More than a tilted 3D view shows at once. Each is one small PNG.
const STRAVA_PAINTED_TILES = 384;
export function createTerrainOverlays({ map, maplibre, document: doc, post, slopeSource: initialSlopeSource, onSlopeSourceRetry, includeBC = true, beforeLayer }: OverlayOptions) {
    let snapshot: Snapshot | null = null, scenes: OverlayScene[] = [], sceneRevision = 0, landRevision = 0, cellRevision = 0, stravaRevision = 0, slopeRevision = 0, sourceRevision = 0, disposed = false, registered = false;
    let slopeSource = initialSlopeSource, slopeSourceFailed = false;
    let order: readonly string[] = DEFAULT_OVERLAY_ORDER;
    const overlayOrder = () => order;
    let sentinelStatus: Record<string, unknown> = {}, wildfireStatus: Record<string, unknown> = {}, wildfire: ReturnType<typeof createTerrainWildfires> | null = null, avalanche: AvalancheRenderer | null = null, zones: readonly ForecastShape[] = [];
    const rasterStatus: Record<string, Record<string, unknown>> = {};
    let custom: ReturnType<typeof createCustomRenderer> | null = null, customParser: ReturnType<typeof createCustomParser> | null = null, customGeneration = 0, customSignature = '', customOpacitySignature = '', customApplied: { selected: never[]; preferences: Record<string, unknown> } | null = null;
    const customPool = createCustomPool(), customTasks = new Map(); let taskListener = false;
    const cancelCustomTasks = () => { for (const controller of customTasks.values()) controller.abort(); customTasks.clear(); };
    const updateCustom = (next: Snapshot) => {
        const signature = JSON.stringify([next.custom, next.customSession, next.customRevision, next.customReloads]);
        const opacity = JSON.stringify(next.customOpacity), opacityChanged = opacity !== customOpacitySignature;
        customOpacitySignature = opacity;
        if (signature === customSignature) {
            // A slider applies directly; only what selects or reloads a source needs the worker.
            if (opacityChanged && customApplied) custom?.update(customApplied.selected, { ...customApplied.preferences, ...next.customOpacity }, next.customReloads);
            else custom?.report();
            return;
        }
        customSignature = signature; customApplied = null; const generation = ++customGeneration;
        if (!next.custom?.length) { custom?.dispose(); custom = null; customParser?.dispose(); customParser = null; return; }
        const runtime = (globalThis.browser || globalThis.chrome)?.runtime;
        if (!runtime) return;
        void runtime.sendMessage({ type: 'CUSTOM_OVERLAYS_GET', mapId: next.customSession }).then(reply => {
            if (disposed || generation !== customGeneration) return;
            const registry = reply?.ok && readCustomRegistry(reply.registry);
            if (!registry) return;
            if (!custom) {
                customParser = createCustomParser(runtime.getURL('custom-overlay/worker.js'));
                custom = createCustomRenderer({ win: doc.defaultView, map, maplibre, beforeLayer, overlayOrder, pool: customPool, parse: customParser.parse, onStatus(id: string, status: unknown) {
                    post('customLayerStatus', { id, status, revision: snapshot?.revision });
                } });
            }
            const selected = registry.sources.filter((source: { id: string; revision: number }) => next.custom.some(item => item.id === source.id && item.sourceRevision === source.revision && item.enabled)) as never[];
            customApplied = { selected, preferences: reply.preferences };
            // A slider may have moved while the worker answered.
            custom.update(selected, { ...reply.preferences, ...snapshot?.customOpacity }, next.customReloads);
        }).catch(() => {});
    };
    const loadingMessage = (id: string) => rasterLoadingText(id, slopeSource);
    const busyMessage = (id: string) => id === 'slope' && slopeSource ? slopeStatusText(slopeSource, 'busy') : id === 'strava' ? STRAVA_BUSY : 'Map service is busy. Try again later.';
    const reportRaster = (id: string, patch: Record<string, unknown>) => {
        rasterStatus[id] = { ...rasterStatus[id], ...patch };
        post('layerStatus', { id, revision: snapshot?.revision, ...rasterStatus[id],
            ...(id === 'slope' ? { slopeSource, providerCooldowns: snapshot?.slopeCooldowns } : {}) });
    };
    const reportSlopeSource = () => {
        if (!slopeSource && slopeSourceFailed) reportRaster('slope', { pending: false, error: true, retry: true, permission: false, retryAt: 0, message: SLOPE_SOURCE_FAILED });
    };
    const layers = new Map(), protocol = 'bpb-overlay';
    const tileRevision = (id: string) => id === 'sentinel' ? sceneRevision : id === 'land' ? landRevision : id === 'cell' ? cellRevision : id === 'slope' ? slopeRevision : id === 'strava' ? stravaRevision : 0;
    const nothingPicked = (id: string) => id === 'land' && !snapshot?.landTypes.length || id === 'cell' && !snapshot?.carriers.length || id === 'strava' && !snapshot?.stravaSports.length;
    const error = (id: string, failure: Failure) => {
        if (disposed || failure?.name === 'AbortError') return;
        if (snapshot && id === 'slope' && failure?.slopeSource && (failure.retryAt ?? 0) > Date.now()) {
            snapshot.slopeCooldowns = mergeSlopeCooldowns(snapshot.slopeCooldowns, { [failure.slopeSource]: failure.retryAt });
            // The previous provider's deadline is kept for its return, but
            // says nothing about the shading now on screen.
            if (failure.slopeSource !== slopeSource) { reportRaster('slope', {}); return; }
        }
        if (snapshot && id !== 'land' && (failure?.retryAt ?? 0) > Date.now()) snapshot.cooldowns[id] = Math.max(snapshot.cooldowns[id], failure.retryAt!);
        if (id === 'sentinel') sentinel.tileError(failure);
        else if (id === 'land' || ['cell', 'strava'].includes(id) && failure?.code !== 'rate-limit') return; // Aggregate outcomes say what is missing and why.
        else reportRaster(id, { pending: false, error: true, retry: true, retryAt: snapshot?.cooldowns[id] || failure?.retryAt,
            permission: failure?.code === 'bc-permission-required', stravaPage: false,
            message: failure?.code === 'bc-permission-required' ? 'Allow BC parcel maps.'
                : failure?.code === 'rate-limit' ? busyMessage(id) : id === 'slope' && slopeSource ? slopeStatusText(slopeSource, 'failed') : 'Some map tiles are unavailable. Retry.' });
    };
    // This packaged extension frame can call the worker. MAIN-world Leaflet
    // maps use the isolated bridge instead; privileged APIs stay out of them.
    const askWorker = (message: unknown) => ((globalThis as unknown as { browser?: typeof chrome }).browser || globalThis.chrome).runtime.sendMessage(message);
    const fetchBCTile = createBCTileFetch(askWorker), fetchStravaTile = createStravaTileFetch(askWorker);
    const tiles = createOverlayTiles({ document: doc, slopeSource, fetchBCTile, fetchStravaTile, includeBC, onError: error, onActivity(id: string, activity: { error?: boolean; pending?: boolean; reason?: StravaReason; providerCooldowns?: Record<string, number>; retryAt?: number }) {
        if (disposed || !snapshot?.state[id]?.enabled || snapshot.state[id].opacity === 0) return;
        if (id === 'sentinel') sentinel.tileActivity(activity);
        else {
            if (['slope', 'snow', 'cell'].includes(id) && snapshot.cooldowns[id] > Date.now()) return;
            if (id === 'land') { snapshot.landCooldowns = activity.providerCooldowns || {}; snapshot.cooldowns.land = activity.retryAt || 0; }
            if (id === 'strava') snapshot.cooldowns.strava = Math.max(snapshot.cooldowns.strava, activity.retryAt || 0);
            reportRaster(id, { ...rasterTileStatus(id, activity, slopeSource),
                retry: offersRetry(activity, rasterStatus[id]?.retry), stravaPage: needsStravaPage(activity, rasterStatus[id]?.stravaPage) });
        }
    } } as never);
    const drawTile = async (request: { url: string }, controller: AbortController) => {
        const match = /^bpb-overlay:\/\/(sentinel|snow|slope|land|cell|strava)\/(\d+)\/(\d+)\/(\d+)\/(\d+)$/.exec(request.url);
        if (!match || disposed) throw new Error('Invalid overlay tile.');
        const [, id, revision, z, x, y] = match;
        if (Number(revision) !== tileRevision(id)) throw new DOMException('Cancelled.', 'AbortError');
        const canvas = tiles.canvas();
        await tiles.draw(id, { z: Number(z), x: Number(x), y: Number(y) }, canvas, controller.signal);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob || controller.signal.aborted || disposed || id !== 'sentinel' && Number(revision) !== tileRevision(id)) throw new DOMException('Cancelled.', 'AbortError');
        return { data: await (blob as Blob).arrayBuffer() };
    };
    // MapLibre blanks a tile whose request fails, cancelled ones included. When a
    // new sport overtakes a tile, answer with its last picture so the sports
    // already shown stay up until the next request replaces it.
    const stravaPainted = new Map<string, ArrayBuffer>();
    const tileProtocol = async (request: { url: string }, controller: AbortController) => {
        const key = /^bpb-overlay:\/\/strava\/\d+\/(.+)$/.exec(request.url)?.[1];
        if (!key) return drawTile(request, controller);
        try {
            const tile = await drawTile(request, controller);
            stravaPainted.delete(key); stravaPainted.set(key, tile.data.slice(0));
            if (stravaPainted.size > STRAVA_PAINTED_TILES) stravaPainted.delete(stravaPainted.keys().next().value!);
            return tile;
        } catch (failure) {
            const last = stravaPainted.get(key);
            if (last && !disposed && !controller.signal.aborted && (failure as Failure).name === 'AbortError') return { data: last.slice(0) };
            stravaPainted.delete(key);
            throw failure;
        }
    };
    const remove = (id: string) => {
        if (id === 'strava') stravaPainted.clear();
        const source = layers.get(id);
        if (source && map.getLayer(source)) map.removeLayer(source);
        if (source && map.getSource(source)) map.removeSource(source);
        layers.delete(id); tiles.cancel(id);
    };
    const beforeVectors = () => beforeLayer?.() ?? map.getLayersOrder().find(id => map.getLayer(id)?.type === 'symbol'
        || ['bpb-route', 'bpb-peaks', 'bpb-highlight'].some(prefix => id.startsWith(prefix)));
    const restack = () => restackOverlays(map, map.getLayersOrder(), beforeVectors(), order);
    const paint = () => {
        if (!snapshot || disposed) return;
        for (const id of ['sentinel', 'land', 'cell', 'snow', 'slope', 'strava']) {
            const state = snapshot.state[id];
            if (!state.enabled || state.opacity === 0 || nothingPicked(id) || id === 'sentinel' && !scenes.length || id === 'slope' && !slopeSource) { remove(id); continue; }
            let source = layers.get(id);
            if (snapshot.cooldowns[id] > Date.now() && !source && !(id === 'land' && Object.keys(snapshot.landCooldowns).length)) continue;
            if (!source) {
                if (!registered) { maplibre.addProtocol(protocol, tileProtocol); registered = true; }
                source = `bpb-overlay-${id}-${++sourceRevision}`;
                map.addSource(source, { type: 'raster', tiles: [`${protocol}://${id}/${tileRevision(id)}/{z}/{x}/{y}`],
                    tileSize: 256, minzoom: id === 'slope' ? SLOPE_MIN_ZOOM : OVERLAY_MIN_ZOOM, maxzoom: id === 'sentinel' ? 14 : id === 'snow' ? SNOW_DEPTH_MAX_ZOOM : id === 'cell' ? CELL_MAX_TILE_ZOOM : OVERLAY_MAX_TILE_ZOOM,
                    attribution: id === 'sentinel' ? SENTINEL_ATTRIBUTION : overlayAttribution(id, slopeSource).split(' · ').filter(part => includeBC || !part.includes('ParcelMap BC')).join(' · ') });
                // Rank, not toggle order, decides where a new overlay goes.
                const before = overlayBefore(map.getLayersOrder(), source, beforeVectors(), order);
                map.addLayer({ id: source, source, type: 'raster', paint: { 'raster-opacity': state.opacity / 100, 'raster-fade-duration': 0, ...(id === 'snow' || id === 'slope' ? { 'raster-resampling': 'nearest' } : {}) } }, before);
                layers.set(id, source);
                if (id !== 'sentinel') reportRaster(id, { pending: true, error: false, permission: false, retryAt: 0, retry: rasterStatus[id]?.retry === true, message: loadingMessage(id) });
            }
            map.setPaintProperty(source, 'raster-opacity', state.opacity / 100);
        }
    };
    const sentinel = (createSentinelSession as (options: unknown) => ReturnType<typeof createSentinelSession>)({ readView: () => ({ bounds: map.getBounds(), zoom: map.getZoom() + 1 }),
        replaceScenes(next: OverlayScene[]) {
            scenes = next; sceneRevision++; tiles.setScenes(next);
            const source = layers.get('sentinel');
            // setTiles reloads the source while retaining renderable textures;
            // removing it would expose the basemap during every mosaic change.
            if (source) map.getSource<RasterTileSource>(source)?.setTiles([`${protocol}://sentinel/${sceneRevision}/{z}/{x}/{y}`]);
            paint();
        },
        clearScenes() { remove('sentinel'); scenes = []; tiles.setScenes([]); },
        retryTiles() { if (tiles.retry('sentinel')) map.getSource<RasterTileSource>(layers.get('sentinel')!)?.setTiles([`${protocol}://sentinel/${sceneRevision}/{z}/{x}/{y}`]); },
        onStatus: (status: Record<string, unknown>) => { sentinelStatus = status; post('layerStatus', { id: 'sentinel', revision: snapshot?.revision, ...status }); },
        onCapture: ((target: Snapshot['capture']) => { if (snapshot) snapshot.capture = target; post('layerCapture', { target }); }) as never,
    });
    const retainOverlays = () => {
        for (const id of ['slope', 'land', 'cell', 'snow', 'sentinel', 'strava']) if (snapshot?.state[id].enabled && map.coveringTiles) tiles.retain(id,
            map.coveringTiles({ tileSize: 256, roundZoom: ['slope', 'strava'].includes(id), minzoom: id === 'slope' ? SLOPE_MIN_ZOOM : OVERLAY_MIN_ZOOM, maxzoom: id === 'sentinel' ? 14 : id === 'snow' ? SNOW_DEPTH_MAX_ZOOM : id === 'cell' ? CELL_MAX_TILE_ZOOM : OVERLAY_MAX_TILE_ZOOM }).map(tile => tile.canonical));
    };
    return {
        async customTask(data: { requestId: string; mapId: string; action: string; id: string; sourceRevision: number }) {
            if (data.action === 'cancel') { customTasks.get(data.requestId)?.abort(); return; }
            cancelCustomTasks();
            const controller = new AbortController(), runtime = (globalThis.browser || globalThis.chrome)?.runtime;
            if (!runtime || disposed) return;
            if (!taskListener) { map.on('movestart', cancelCustomTasks); taskListener = true; }
            customTasks.set(data.requestId, controller);
            const parser = createCustomParser(runtime.getURL('custom-overlay/worker.js'));
            const client = createCustomClient({ fetchImpl: doc.defaultView!.fetch.bind(doc.defaultView), parse: parser.parse, pool: customPool });
            try {
                // Resolve only an editor-approved draft from this tab's worker registry.
                // Arbitrary page-supplied provider URLs never cross into this frame.
                const reply = await runtime.sendMessage({ type: 'CUSTOM_OVERLAYS_GET', mapId: data.mapId });
                const registry = reply?.ok && readCustomRegistry(reply.registry);
                const source = registry?.sources.find((item: { id: string; revision: number }) => item.id === data.id && item.revision === data.sourceRevision);
                if (!source || controller.signal.aborted) throw new DOMException('Cancelled.', 'AbortError');
                const value = data.action === 'resolve' ? await client.resolve(source, controller.signal, false)
                    : await probeCustomSource(client, source, { center: map.getCenter(), zoom: map.getZoom() }, controller.signal, '3D');
                if (!controller.signal.aborted) post('customTaskReply', { requestId: data.requestId, mapId: data.mapId, reply: { ok: true, value } });
            } catch (failure) {
                post('customTaskReply', { requestId: data.requestId, mapId: data.mapId, reply: { ok: false, error: (failure as Failure).name === 'AbortError' ? 'Test cancelled. The map or source changed.' : customFailure(failure) } });
            } finally { customTasks.delete(data.requestId); client.clear(); parser.dispose(); if (!customTasks.size && taskListener) { map.off('movestart', cancelCustomTasks); taskListener = false; } }
        },
        update(value: unknown) {
            const next = readLayerSnapshot(value); if (!next || snapshot && next.revision < snapshot.revision) return;
            const first = snapshot === null;
            if (snapshot) {
                for (const id of ['snow', 'cell', 'sentinel', 'strava']) next.cooldowns[id] = Math.max(snapshot.cooldowns[id], next.cooldowns[id]);
                next.landCooldowns = mergeLandCooldowns(snapshot.landCooldowns, next.landCooldowns);
                next.slopeCooldowns = mergeSlopeCooldowns(snapshot.slopeCooldowns, next.slopeCooldowns);
            }
            next.cooldowns.slope = slopeSource && next.slopeCooldowns[slopeSource] || 0;
            snapshot = next;
            if (next.order.join() !== order.join()) { order = next.order; restack(); }
            updateCustom(next);
            if (!wildfire && next.state.wildfire.enabled) wildfire = createTerrainWildfires({ map, maplibre, document: doc, beforeLayer, onStatus: status => {
                wildfireStatus = status; post('layerStatus', { id: 'wildfire', revision: snapshot?.revision, ...status });
            } });
            wildfire?.update({ ...next.state.wildfire, retryAt: next.cooldowns.wildfire });
            if (next.state.wildfire.enabled && Object.keys(wildfireStatus).length) post('layerStatus', { id: 'wildfire', revision: next.revision, ...wildfireStatus });
            tiles.landCooldowns(next.landCooldowns);
            for (const id of ['snow', 'cell', 'strava']) tiles.cooldown(id, next.cooldowns[id]);
            for (const source of Schema.SLOPE_SOURCES) tiles.cooldown('slope', next.slopeCooldowns[source], source);
            if (tiles.setLandTypes(next.landTypes)) { landRevision++; remove('land'); rasterStatus.land = {}; }
            if (tiles.setCarriers(next.carriers)) { cellRevision++; remove('cell'); rasterStatus.cell = {}; }
            if (tiles.setStravaSports(next.stravaSports)) {
                stravaRevision++; rasterStatus.strava = {};
                // Current textures stay until each redrawn tile is ready.
                const source = layers.get('strava');
                if (source && next.stravaSports.length) {
                    map.getSource<RasterTileSource>(source)?.setTiles([`${protocol}://strava/${stravaRevision}/{z}/{x}/{y}`]);
                    rasterStatus.strava = { pending: true, error: false, permission: false, retryAt: 0, retry: false, message: loadingMessage('strava') };
                }
            }
            for (const id of ['land', 'cell', 'snow', 'slope', 'strava']) if (!next.state[id].enabled || next.state[id].opacity === 0) rasterStatus[id] = {};
            sentinel.cooldown(next.cooldowns.sentinel);
            if (next.state.sentinel.enabled && next.state.sentinel.opacity > 0) sentinel.activate(next.capture);
            else sentinel.deactivate();
            paint();
            retainOverlays();
            // A response can settle while a newer opacity/menu snapshot is in
            // transit. Reattach the current provider model to the accepted
            // revision so the outer menu cannot remain stuck in pending.
            post('layerStatus', { id: 'sentinel', revision: next.revision, ...sentinelStatus });
            if (next.state.slope.enabled) reportSlopeSource();
            for (const id of ['land', 'cell', 'snow', 'slope', 'strava']) if (next.state[id].enabled) {
                if (next.cooldowns[id] > Date.now()) reportRaster(id, { pending: false, error: true, permission: false, stravaPage: false, retry: true,
                    retryAt: next.cooldowns[id], message: busyMessage(id) });
                else if (Object.keys(rasterStatus[id] || {}).length) reportRaster(id, {});
            }
            return first;
        },
        // A confirmed choice, or null while it is unread. `failed` offers Retry.
        slopeSource(next: SlopeProvider | null, failed = false) {
            if (disposed) return;
            slopeSourceFailed = !next && failed;
            if (next !== slopeSource) {
                // Remove the old pixels and credit before naming the new source.
                remove('slope'); slopeSource = next; tiles.setSlopeSource(next); slopeRevision++; rasterStatus.slope = {};
                if (snapshot) snapshot.cooldowns.slope = next && snapshot.slopeCooldowns[next] || 0;
            }
            if (!snapshot?.state.slope.enabled) return;
            reportSlopeSource();
            if (next && snapshot.cooldowns.slope > Date.now()) reportRaster('slope', { pending: false, error: true, permission: false, retry: true,
                retryAt: snapshot.cooldowns.slope, message: busyMessage('slope') });
            paint(); retainOverlays();
        },
        action({ id, action, capture }: { id: string; action?: string; capture?: unknown }) {
            if (id === 'wildfire') { if (action === 'retry') wildfire?.retry(); return; }
            if (id === 'slope' && action === 'retry' && !slopeSource) { onSlopeSourceRetry?.(); return; }
            if (action === 'capture' && id === 'sentinel' && typeof capture === 'string') sentinel.select(capture);
            if (action === 'retry' && (id === 'sentinel' ? sentinelStatus.pending : rasterStatus[id]?.pending)) return;
            // Access was just granted. A load already in flight started without
            // it and would only ask again, so restart that one too.
            const retry = action === 'retry' || action === 'granted' && ['land', 'strava'].includes(id);
            if (retry && snapshot?.state[id]?.enabled && !nothingPicked(id) && snapshot.cooldowns[id] <= Date.now()) {
                if (id === 'sentinel') sentinel.retry(); else if (tiles.retry(id)) {
                    reportRaster(id, { pending: true, error: false, permission: false, retry: true, message: loadingMessage(id) });
                    const mounted = layers.get(id);
                    const source = mounted ? map.getSource<RasterTileSource>(mounted) : undefined;
                    if (source?.setTiles) source.setTiles([`${protocol}://${id}/${tileRevision(id)}/{z}/{x}/{y}`]);
                    else { remove(id); paint(); }
                }
            }
        },
        /** Zones come from the map's owner, which loads them and answers clicks.
         *  Without shapes, the last ones stand. */
        avalanche(view: AvalancheView, shapes: readonly ForecastShape[] = zones) {
            if (disposed) return;
            zones = shapes;
            if (view.visible) avalanche ??= createTerrainAvalanche({ map, anchor: beforeVectors, overlayOrder });
            avalanche?.update(view, shapes);
        },
        refresh() { custom?.refresh(); retainOverlays(); sentinel.refresh(); wildfire?.refresh(); paint(); }, // paint revives an overlay whose cooldown has passed.
        tileError(source: string, failure: Failure | undefined) {
            for (const [id, current] of layers) if (current === source && !(id === 'sentinel' ? sentinelStatus.error : rasterStatus[id]?.error)) error(id, failure as Failure);
        },
        menuOpen: () => snapshot?.menuOpen === true,
        suspend() { cancelCustomTasks(); customGeneration++; customSignature = ''; customOpacitySignature = ''; customApplied = null; custom?.dispose(); custom = null; customParser?.dispose(); customParser = null; wildfire?.dispose(); wildfire = null; avalanche?.dispose(); avalanche = null; snapshot = null; sentinel.deactivate(); for (const id of [...layers.keys()]) remove(id); },
        // A swap inserts basemap layers around the band and may move the anchor; restack
        // every overlay (rasters, zones, custom, fires) below it in the saved order.
        basemapChanged() { restack(); paint(); wildfire?.paint(); },
        dispose() { disposed = true; cancelCustomTasks(); if (taskListener) { map.off('movestart', cancelCustomTasks); taskListener = false; } customGeneration++; custom?.dispose(); customParser?.dispose(); wildfire?.dispose(); wildfire = null; avalanche?.dispose(); avalanche = null; sentinel.dispose(); for (const id of [...layers.keys()]) remove(id); tiles.dispose(); if (registered) maplibre.removeProtocol(protocol); },
    };
}
