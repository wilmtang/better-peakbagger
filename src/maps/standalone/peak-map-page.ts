// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { tick } from 'svelte';
import { settings, type SettingsData } from '../../settings/settings.ts';
import { createRetryCooldown } from '../../ui/retry-cooldown.ts';
import { createPageLifecycle } from '../../ui/page-lifecycle.ts';
import { mountIsland } from '../../ui/svelte-island.ts';
import { requestDeadline } from '../../net/request-deadline.ts';
import { readBoundedResponseText } from '../../net/bounded-text.ts';
import { MAP_MAX_LATITUDE, validPoint } from '../coordinate-parse.ts';
import { createMapStats, statsZoomLabel, type MapStatsReading } from '../map-stats.ts';
import { createInspectionLayers, inspectionContext, subscribeLayerInspection, type InspectionPoint, type LayerReading } from '../map-layer-inspection.ts';
import { mapOverlayCoverage } from '../map-overlay-providers.ts';
import { installCustomOverlayBridge } from '../custom-overlay-bridge.ts';
import { createElevationClient } from '../map-elevation.ts';
import { prepareMapPointReadings } from '../map-point-readings.ts';
import { peakQueryBounds, readPeakCatalog, PEAK_MAP_ZOOM, type MapPeak } from './peak-catalog.ts';
import { createLivePeaks, viewKey, type SettledView } from './peak-map-live.ts';
import { createLiveAreaStore } from './peak-map-live-store.ts';
import { createPeakMapRenderer, isMapGPUError, type NamedMapSelection, type PeakMapCamera, type MapPoint } from './peak-map-renderer.ts';
import { startingPeakBasemap, type PeakBasemap } from './peak-map-basemaps.ts';
import { NARROW_LAYOUT, type MapControlActions, type PeakMapState } from './peak-map-state.ts';
import type { OverlayList } from '../overlay-list.ts';
import { layerZoom, createPeakMapOverlays } from './peak-map-overlays.ts';
import { createPeakMapCards } from './peak-map-cards.ts';
import { SEARCH_METADATA_LIMIT, createSummitSearch, normalizePlaceName, placeDistance, readSearchMetadata, validSearchEndpoint,
    type NamedPlace, type PlaceHit, type SearchMetadataRow } from './place-search-model.ts';
import { createPlaceWorker } from './place-worker-client.ts';
import { createPlaceSearch } from './place-search.ts';
import { createPlaceSearchQuota } from './place-search-online.ts';
import { createFocusTargets } from './peak-map-focus.ts';
import { deviceTimeZone, initialStart, type MapStart } from './peak-map-start.ts';
import { createStartLocation, type LocationState } from './peak-map-location.ts';
import startZones from './peak-start-zones.json' with { type: 'json' };
import PeakMapPage from './PeakMapPage.svelte';

const mount = document.getElementById('peak-map')!;
const extension = globalThis.browser || chrome;
const runtime = extension.runtime;
// Known before the first render, so the start card never changes its summit.
const firstStart = initialStart(deviceTimeZone(), startZones);
const EMPTY_PEAKS: MapPeak[] = [];
const baseCooldowns = new Map<string, number>();
const state: PeakMapState = {
    settings: null, settingsPending: true, authorized: false, webgl: 'idle', basemap: null, graphicsRetrying: false, recovering: false,
    terrain: 'flat', terrainRetryAt: 0, terrainConsent: false, terrainSaving: false, terrainError: false, bearing: 0, layers: null, mapOnly: false,
    start: firstStart.point, startSource: firstStart.source, startName: firstStart.name, location: 'unsupported', opening: false,
    pin: null, place: null, nearbyPeak: null,
    zoomLabel: statsZoomLabel({ zoom: null }), statsOpen: false,
    inspecting: false, inspection: null, weatherPoint: null, weatherLimited: false, status: 'loading', peaks: EMPTY_PEAKS, total: 0, catalogDate: null,
    selected: null, choices: EMPTY_PEAKS,
    liveVisible: false, livePending: false, liveLimited: false, liveState: 'idle', locateNotice: false,
};
const elevation = createElevationClient({ document });
const focus = createFocusTargets();
const layers = createInspectionLayers(fetch.bind(globalThis));
let renderer: ReturnType<typeof createPeakMapRenderer> | null = null;
let overlays: ReturnType<typeof createPeakMapOverlays> | null = null;
let customBridge: ReturnType<typeof installCustomOverlayBridge> | null = null;
let catalog: ReturnType<typeof readPeakCatalog> | null = null;
let host: HTMLElement | null = null, invoker: HTMLElement | null = null, forecastInvoker: HTMLElement | null = null;
let overlayList: OverlayList | null = null, recoveryCamera: PeakMapCamera | null = null;
let recoveryBase: PeakBasemap | null = null;
let previousCustom: unknown, rebuildTerrain = false, focusCanvas = false, noticeOnReady = false;
let view: SettledView | null = null;
let dataRead: AbortController | null = null, pointRead: AbortController | null = null;
let pointReads: { id: number; readings: ReturnType<typeof prepareMapPointReadings>; elevation: boolean; layers: Set<string>; peek(id: string): LayerReading | null } | null = null;
let dataPromise: Promise<ReturnType<typeof readPeakCatalog> | null> | null = null;
let searchRead: AbortController | null = null, aliasesInvalid = false;
let userCamera = false, centerSelectionOnReady = false;
let settleTimer: number | undefined, inspectionId = 0;
let renderedBounds = '';
let cameraMoving = false, bearingFrame = 0;
const model = () => ({ ...state });
const render = () => island.update({ model: model() });
const live = createLivePeaks({
    state, catalog: () => catalog, view: () => view, render,
    send: message => runtime.sendMessage(message),
    canRequest: () => !!renderer && !renderer.map.isMoving() && state.webgl === 'ready'
        && lifecycle.state === 'active' && !document.hidden && !cameraMoving,
    onPeaks(value) { showPeaks(value); updateNearbySummit(); },
    // A private window neither reads nor saves viewed areas.
    store: extension.extension?.inIncognitoContext ? undefined : createLiveAreaStore(indexedDB),
    onRestore() { if (state.status === 'ready') paintPeaks(); },
});

const readStats = (): MapStatsReading => {
    const map = state.webgl === 'ready' ? renderer?.map : null, control = state.layers, canvas = map?.getCanvas();
    return { renderer: state.terrain === 'terrain' ? 'MapLibre · 3D' : 'MapLibre', zoom: map ? layerZoom(map.getZoom()) : null, camera: map?.getZoom() ?? null,
        pitch: map?.getPitch() ?? null, bearing: map?.getBearing() ?? null, width: canvas?.clientWidth ?? null, height: canvas?.clientHeight ?? null,
        slope: { source: control?.slopeSource ?? null, enabled: control?.state.slope.enabled ?? false, opacity: control?.state.slope.opacity ?? 0,
            covered: control?.coverage.slope !== false, status: control?.statuses.slope ?? {} } };
};
const stats = createMapStats({ window, read: readStats,
    host: () => host!.parentElement!,
    area: () => state.webgl === 'ready' && host ? host.getBoundingClientRect() : null,
    obstacles: () => [...document.querySelectorAll('.map-top-controls > *, .map-navigation, .map-navigation .map-compass, .map-attribution, .map-notice, .maplibregl-ctrl-scale, .map-viewport .bpb-layers-panel:not([hidden]), .place-search-panel:not([hidden])')]
        .map(node => node.getBoundingClientRect()).filter(box => box.width > 1 && box.height > 1),
    cover: () => focus.get('pointPanel')?.getBoundingClientRect() ?? null,
    watch(update) {
        const map = renderer?.map, events = ['move', 'moveend', 'resize'] as const;
        for (const type of map ? events : []) map!.on(type, update);
        return () => { for (const type of map ? events : []) map!.off(type, update); };
    },
    focusMap: () => renderer?.canvas.focus({ preventScroll: true }),
    onToggle(open) { state.statsOpen = open; render(); },
});

function clearPeaks(status: PeakMapState['status']) {
    live.forget(); state.liveVisible = false;
    state.nearbyPeak = null;
    state.peaks = EMPTY_PEAKS; state.total = 0; state.status = status; renderedBounds = '';
    renderer?.setPeaks(state.peaks, state.selected?.id ?? null, false);
}

function showPeaks(result: { peaks: MapPeak[]; total: number } | null) {
    state.peaks = result?.peaks ?? EMPTY_PEAKS; state.total = result?.total ?? 0;
    // The open summit follows its dot, so the map never marks it twice. Without
    // a cached position, both return to the bundled one.
    const open = state.selected, bundled = open && catalog?.get(open.id);
    const located = open && live.locate(bundled?.item === open.item ? bundled : open);
    if (open && located && (located.latitude !== open.latitude || located.longitude !== open.longitude)) {
        state.selected = located; renderer?.namedPlace(mapSelection());
    }
    renderer?.setPeaks(state.peaks, state.selected?.id ?? null, state.status === 'ready');
}

function updateNearbySummit() {
    const place = state.place;
    if (place?.kind !== 'mountain' || state.selected || !validPoint(place.point.lat, place.point.lon)) return;
    const name = normalizePlaceName(place.name);
    const candidates = state.peaks.filter(peak => normalizePlaceName(peak.name) === name
        && placeDistance(place.point, { lat: peak.latitude, lon: peak.longitude }) <= 250);
    state.nearbyPeak = candidates.length === 1 ? candidates[0] : null;
}

function paintPeaks() {
    if (lifecycle.state !== 'active' || !view) return;
    if (view.zoom < PEAK_MAP_ZOOM) return;
    if (!catalog) { state.status = dataRead ? 'loading' : 'unavailable'; render(); return; }
    const next = catalog.inView(view.bounds);
    state.status = next ? 'ready' : 'regional';
    state.liveVisible = !!next && state.webgl === 'ready';
    showPeaks(state.liveVisible && next ? live.peaksFor(view, next) : next);
    if (state.liveVisible && live.isCurrent(view)) updateNearbySummit();
    render();
    live.queue(view);
}

function setCamera(next: NonNullable<typeof view>) {
    if (lifecycle.state !== 'active') return;
    const key = viewKey(next);
    if (!view || viewKey(view) !== key) {
        live.viewChanged(next);
        state.nearbyPeak = null;
    }
    cameraMoving = false;
    view = next;
    if (renderer && state.webgl === 'ready') overlays?.refresh();
    stats.update(); stats.place();
    const point = state.inspection?.point ?? state.choicePoint;
    if (point && renderer) {
        const anchor = renderer.project(point);
        if (!state.pointAnchor || Math.hypot(anchor.x - state.pointAnchor.x, anchor.y - state.pointAnchor.y) > .5) {
            state.pointAnchor = anchor; render();
        }
    }
    if (next.zoom < PEAK_MAP_ZOOM) {
        clearTimeout(settleTimer); clearPeaks('regional'); render(); return;
    }
    if (key === renderedBounds && state.status === 'ready') return;
    renderedBounds = key;
    clearTimeout(settleTimer);
    settleTimer = window.setTimeout(paintPeaks, 250);
}

function fallbackCamera(center = state.start) {
    const fallbackZoom = PEAK_MAP_ZOOM;
    const scale = 512 * 2 ** fallbackZoom;
    const y = (1 - Math.asinh(Math.tan(center.lat * Math.PI / 180)) / Math.PI) * scale / 2;
    const latitudeAt = (pixel: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * pixel / scale))) * 180 / Math.PI;
    const halfW = (host?.clientWidth || 800) * 180 / scale, halfH = (host?.clientHeight || 600) / 2;
    setCamera({ zoom: fallbackZoom, center, bounds: {
        west: center.lon - halfW, east: center.lon + halfW,
        south: Math.max(-MAP_MAX_LATITUDE, latitudeAt(y + halfH)), north: Math.min(MAP_MAX_LATITUDE, latitudeAt(y - halfH)),
    } });
}

async function readMapData(file: string, maxBytes: number, owner: AbortController, timeout: number): Promise<unknown> {
    const deadline = requestDeadline.createRequestDeadline(timeout);
    const signal = AbortSignal.any([owner.signal, deadline.signal!]);
    try {
        const response = await deadline.run(fetch(runtime.getURL('map/' + file), { signal }));
        if (!response.ok) throw new Error('Packaged map data unavailable.');
        const body = await deadline.run(readBoundedResponseText(response, { maxBytes, signal, label: 'Packaged map data' }));
        return JSON.parse(body) as unknown;
    } finally { deadline.clear(); }
}

function loadCatalog(): Promise<ReturnType<typeof readPeakCatalog> | null> {
    if (catalog || lifecycle.state !== 'active') return Promise.resolve(catalog);
    if (dataPromise) return dataPromise;
    const owner = new AbortController();
    dataRead = owner;
    state.status = view && view.zoom < PEAK_MAP_ZOOM ? 'regional' : 'loading'; render();
    dataPromise = (async () => {
        try {
            const value = await readMapData('peak-catalog.json', 2_000_000, owner, 10_000);
            if (dataRead !== owner) return null;
            catalog = readPeakCatalog(value);
            state.catalogDate = catalog.date;
            paintPeaks();
            render();
        } catch {
            if (dataRead !== owner) return null;
            if (!view || view.zoom >= PEAK_MAP_ZOOM) clearPeaks('unavailable');
            render();
        } finally {
            if (dataRead === owner) { dataRead = null; dataPromise = null; }
        }
        return catalog;
    })();
    return dataPromise;
}

const searchEndpoint = validSearchEndpoint(document.querySelector<HTMLMetaElement>('meta[name="bpb-place-search-endpoint"]')?.content);
const search = createPlaceSearch({
    endpoint: searchEndpoint,
    // Explicit local-service fixtures exercise the consent-gated client in isolation.
    bundled: searchEndpoint ? undefined : createPlaceWorker(runtime.getURL('map/place-worker.js')),
    quota: createPlaceSearchQuota(searchEndpoint ? extension.storage.session : undefined, navigator.locks),
    bias: () => userCamera ? renderer?.camera().center ?? state.start : null,
    async loadSummits() {
        const peaks = await loadCatalog();
        if (!peaks) return null;
        // Let the catalog's first paint and keyboard input proceed before
        // normalizing names for the search index.
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        return lifecycle.state === 'disposed' ? null : createSummitSearch(peaks.all(), new Map(), peaks.date);
    },
    async loadAliases() {
        const peaks = catalog;
        if (!peaks || aliasesInvalid) return null;
        const owner = new AbortController();
        searchRead = owner;
        try {
            const metadata = await readMapData('peak-search.json', SEARCH_METADATA_LIMIT, owner, 10_000);
            if (owner.signal.aborted) return null;
            let labels: Map<number, SearchMetadataRow>;
            // Invalid packaged metadata will not improve on a retry.
            try { labels = readSearchMetadata(metadata, peaks.date); } catch { aliasesInvalid = true; return null; }
            await new Promise<void>(resolve => setTimeout(resolve, 0));
            return owner.signal.aborted ? null : createSummitSearch(peaks.all(), labels, peaks.date);
        } finally { if (searchRead === owner) searchRead = null; }
    },
});

function closePoint({ restore = false, repaint = true } = {}) {
    const hadPoint = state.inspection !== null || state.choices.length > 0 || state.inspecting;
    pausePoint(); pointReads = null;
    state.inspecting = false; state.inspection = null; state.choices = EMPTY_PEAKS; state.choicePoint = undefined; state.pointAnchor = undefined;
    renderer?.setMode(false); renderer?.markPoint(null);
    if (!hadPoint) return;
    if (repaint) render();
    if (restore) (invoker?.isConnected && !invoker.closest('[hidden]') ? invoker : renderer?.canvas)?.focus();
    invoker = null;
}

function inspect(point: InspectionPoint, source: HTMLElement) {
    if (!renderer || state.webgl !== 'ready' || lifecycle.state !== 'active') return;
    dropLocate();
    const returnTo = state.inspecting && invoker ? invoker : source;
    closePoint({ repaint: false }); invoker = returnTo;
    state.zoomLabel = statsZoomLabel({ zoom: layerZoom(renderer.map.getZoom()) });
    const context = inspectionContext(document, point);
    if (context) context.coverage = { ...context.coverage, ...mapOverlayCoverage([point.longitude - .00001, point.latitude - .00001, point.longitude + .00001, point.latitude + .00001]) };
    const readings = prepareMapPointReadings(point, context, layers);
    // Loaded forecasts answer at once, so the panel opens at its final size.
    const peek = (layerId: string) => readings.applicable.find(layer => layer.id === layerId)?.peek?.(point, context!) ?? null;
    const actions = readings.applicable.filter(layer => layer.actions).map(layer => ({ id: layer.id, label: layer.label, reading: peek(layer.id) }));
    const id = ++inspectionId;
    state.inspection = { id, point, elevation: { kind: 'loading' },
        rows: readings.applicable.filter(layer => !layer.actions).map(layer => ({ id: layer.id, label: layer.label, heading: layer.heading, reading: { value: 'Loading…', detail: '' } })), actions };
    state.pointAnchor = point; renderer.markPoint(point); render();
    pointReads = { id, readings, elevation: true, peek, layers: new Set(readings.applicable.map(layer => layer.id).filter(layer => !actions.some(item => item.id === layer && item.reading))) };
    readPoint();
}

// Starts the open readout's unfinished reads. A hidden tab aborts them and
// keeps the readout; showing the tab again resumes only what was missing.
function readPoint() {
    const reads = pointReads;
    if (!reads || state.inspection?.id !== reads.id || pointRead || !reads.elevation && !reads.layers.size) return;
    const { id } = reads, owner = new AbortController(); pointRead = owner;
    reads.readings.start(elevation, owner.signal, {
        elevation(reading) {
            if (state.inspection?.id !== id) return;
            reads.elevation = false;
            state.inspection = { ...state.inspection, elevation: reading }; render();
        },
        layer(layer, reading) {
            if (state.inspection?.id !== id) return;
            reads.layers.delete(layer.id);
            const settle = <T extends { id: string }>(items: T[]) => items.map(item => item.id === layer.id ? { ...item, reading } : item);
            state.inspection = { ...state.inspection, rows: settle(state.inspection.rows), actions: settle(state.inspection.actions) }; render();
        },
    }, { elevation: reads.elevation, layer: layer => reads.layers.has(layer.id) });
}

// A forecast can expire or be replaced while its readout is open. Unfinished
// reads still settle through readPoint().
function refreshPointActions() {
    const reads = pointReads, open = state.inspection;
    if (!reads || open?.id !== reads.id) return;
    const actions = open.actions.map(item => {
        const next = item.reading && reads.peek(item.id);
        return next && JSON.stringify(next) !== JSON.stringify(item.reading) ? { ...item, reading: next } : item;
    });
    if (actions.some((item, index) => item !== open.actions[index])) state.inspection = { ...open, actions };
}

function pausePoint() { pointRead?.abort(); pointRead = null; }

function selectPeak(id: number) {
    if (state.status !== 'ready') return;
    const peak = state.peaks.find(candidate => candidate.id === id);
    if (!peak) return;
    dropLocate();
    closePoint({ repaint: false }); state.weatherPoint = null; state.selected = peak; state.mapOnly = false;
    state.place = null; state.nearbyPeak = null; renderer?.namedPlace(mapSelection());
    overlays?.subjectChanged();
    renderer?.setPeaks(state.peaks, id, true); render();
}

function focusGraphicsRecovery() {
    void tick().then(() => {
        const active = document.activeElement;
        if (!active || active === document.body || !active.isConnected || active.closest('[hidden], [inert]')) focus.focus('graphicsRetry');
    });
}

function stopGraphics(kind: 'lost' | 'error') {
    if (!renderer || lifecycle.state !== 'active') return;
    dropLocate();
    live.forget();
    const lostRenderer = renderer, lostOverlays = overlays;
    recoveryCamera = lostRenderer.camera();
    recoveryBase = state.basemap?.active ?? state.basemap?.selected ?? null;
    rebuildTerrain = state.terrain === 'terrain' || state.terrain === 'loading';
    previousCustom = overlays?.customSelection();
    const active = document.activeElement;
    const restoreFocus = focus.contains('viewport', active) || focus.contains('pointPanel', active) || focus.is('panelToggle', active);
    renderer = null; overlays = null; state.webgl = kind; state.bearing = 0; stats.rebind(); state.graphicsRetrying = false; state.mapOnly = false; state.terrainConsent = false;
    state.basemap = state.basemap && { ...state.basemap, active: null };
    closePoint({ repaint: false });
    if (!view || view.zoom < PEAK_MAP_ZOOM) fallbackCamera(recoveryCamera.center);
    else paintPeaks();
    render();
    if (restoreFocus || focusCanvas) focusGraphicsRecovery();
    focusCanvas = false;
    // The renderer also handles this native event. Release it after dispatch.
    queueMicrotask(() => { try { lostOverlays?.dispose(); } finally { lostRenderer.dispose(); } });
}

function basemapCommitted(choice: PeakBasemap, chosenAt: number | null) {
    overlays?.basemapChanged();
    if (chosenAt === null || !state.settings?.rememberMapLayer) return;
    const patch = choice.remember === 'native' ? { mapLastLayer: choice.id } : { rememberedAscentMaptoolkit: true };
    void settings.set(patch, { mapChoiceAt: chosenAt })
        .catch(error => console.warn('Better Peakbagger: could not remember the standalone basemap', error));
}

function startMap(takeFocus = true) {
    if (!host || !overlayList) return;
    if (!state.graphicsRetrying) state.webgl = 'starting';
    focusCanvas = takeFocus;
    const initialBasemap = recoveryBase ?? startingPeakBasemap(state.settings);
    // Keep the disclosed provider tied to this load if another tab saves
    // a different preference before MapLibre reports its first status.
    state.basemap = { kind: 'loading', selected: initialBasemap, active: null };
    try {
        renderer = createPeakMapRenderer({
            host, start: recoveryCamera?.center ?? state.start, zoom: recoveryCamera?.zoom,
            workerUrl: runtime.getURL('vendor/maplibre-gl-worker.mjs'), initialBasemap, baseCooldowns, terrainRetryAt: state.terrainRetryAt,
            onReady() {
                if (!renderer || !overlayList || lifecycle.state !== 'active') return;
                state.webgl = 'ready'; state.graphicsRetrying = false;
                renderedBounds = ''; // A rebuilt renderer starts without peak markers.
                if (!overlays) {
                    customBridge ??= installCustomOverlayBridge(window, { packagedPage: true });
                    overlays = createPeakMapOverlays({ renderer, list: overlayList, client: cards.stationClient,
                        subject: () => state.selected, previous: state.layers, previousCustom,
                        onView(next) { state.layers = next; refreshPointActions(); render(); stats.update(); },
                    });
                    overlays.preferences(state.settings, settingsCurrent);
                } else overlays.resume();
                const focusPin = centerSelectionOnReady && state.pin;
                renderer.pin(state.pin, null, focusPin ? focus.get('searchTrigger') : null);
                renderer.namedPlace(mapSelection(), centerSelectionOnReady && state.place !== null);
                centerSelectionOnReady = false;
                const restoreTerrain = rebuildTerrain && state.settings?.enable3dMap;
                state.terrain = state.terrainRetryAt > Date.now() ? 'unavailable' : 'flat';
                state.bearing = renderer.map.getBearing();
                if (restoreTerrain) toggleTerrain();
                previousCustom = undefined; rebuildTerrain = false; recoveryCamera = null; recoveryBase = null;
                render(); stats.rebind();
                // The status region mounts with the ready map. Fill it afterwards,
                // so screen readers announce why the map opened elsewhere.
                if (noticeOnReady) void tick().then(() => {
                    if (!noticeOnReady) return;
                    noticeOnReady = false; state.locateNotice = true; render();
                });
                if (focusCanvas) {
                    focusCanvas = false;
                    // Load map and Retry map leave once the map is ready, so focus
                    // the canvas only when nothing else took focus meanwhile.
                    if (!focusPin) void tick().then(() => {
                        const active = document.activeElement;
                        if (!focus.shown('searchPanel') && (!active || active === document.body)) renderer?.canvas.focus({ preventScroll: true });
                    });
                }
            },
            onLost: () => stopGraphics('lost'),
            onStartupError: () => stopGraphics('error'),
            onMoving(zoom, layout) {
                if (layout) return;
                userCamera = true; dropLocate();
                cameraMoving = true; live.cancel();
                state.nearbyPeak = null;
                clearTimeout(settleTimer); renderedBounds = ''; closePoint();
                if (zoom < PEAK_MAP_ZOOM) clearPeaks('regional');
                else if (state.peaks.length) state.status = 'moving';
                render();
            },
            onZoomBelowPeaks() {
                if (state.status !== 'regional') { clearPeaks('regional'); render(); }
            },
            onCamera: camera => setCamera({ zoom: camera.zoom, center: camera.center, bounds: peakQueryBounds(camera.bounds, camera.center) }),
            onStatus(status) {
                if (state.webgl !== 'ready') return;
                const restore = status.kind === 'ready' && focus.is('basemapRetry', document.activeElement);
                state.basemap = status;
                if (status.kind !== 'loading') state.recovering = false;
                render();
                if (restore) void tick().then(() => focus.focus('basemap'));
            },
            onBasemap: basemapCommitted,
            onTerrain(mode, retryAt) {
                const restore = mode !== 'terrain' && focus.is('compass', document.activeElement);
                state.terrain = mode; state.terrainRetryAt = retryAt; render(); stats.update();
                if (restore) void tick().then(() => focus.focus('terrain'));
            },
            onBearing(bearing) {
                // Rotation fires every frame; repaint the compass at most once per frame.
                state.bearing = bearing;
                bearingFrame ||= requestAnimationFrame(() => { bearingFrame = 0; render(); });
            },
            onContext: inspect,
            onPick(ids, point) {
                const candidates = state.peaks.filter(peak => ids.includes(peak.id));
                if (candidates.length === 1) selectPeak(candidates[0].id);
                else if (candidates.length) {
                    dropLocate(); closePoint({ repaint: false }); invoker = renderer?.canvas ?? null; state.choices = candidates; state.choicePoint = point; state.pointAnchor = point; render();
                }
            },
            keepPointVisible: () => focus.shown('searchPanel') ? null : state.inspection?.point ?? state.choicePoint ?? null,
        });
    } catch (error) {
        state.webgl = isMapGPUError(error) ? 'unavailable' : 'error';
        const takeRecoveryFocus = focusCanvas;
        state.graphicsRetrying = false; focusCanvas = false; noticeOnReady = false;
        fallbackCamera(recoveryCamera?.center);
        if (takeRecoveryFocus) focusGraphicsRecovery();
    }
    render();
}

function onLoad(event: MouseEvent) {
    if (!event.isTrusted || !host || !overlayList || state.settingsPending || state.authorized || lifecycle.state !== 'active') return;
    // Load map freezes the start: a fix still pending is abandoned.
    state.authorized = true; state.opening = false; startLocation.cancel();
    startMap(); loadCatalog();
}

// With location allowed on an earlier visit, opening the page replaces both
// start card clicks: one read, then the map. It waits for the settings that name the
// provider and for a visible tab, so a restored background tab reads nothing.
// Load map or a search choice takes over; a read dropped by suspension restarts.
function openNearby() {
    if (!state.opening || !state.settings || document.hidden || !host || !overlayList || lifecycle.state !== 'active') return;
    // Revoked while this tab waited: a read would prompt, so offer the card instead.
    if (!startLocation.allowed) { state.opening = false; render(); return; }
    startLocation.request();
}

function openingChanged(next: LocationState, start: MapStart | null) {
    state.location = next;
    if (next === 'denied') state.opening = false;
    if (start) applyLocationStart(start);
    if (start || next === 'failed' || next === 'refused') {
        // Without a fix, open at the device's starting summit and say why.
        noticeOnReady = !start;
        state.authorized = true; state.opening = false;
        // Nobody clicked, so take focus only from a Load map button about to go.
        startMap(focus.is('loadMap', document.activeElement)); loadCatalog();
    } else render();
}

// Use my location only changes the start before Load map. After it, only a
// Go to my location click moves the map (see locateChanged).
const startLocation = createStartLocation({
    geolocation: navigator.geolocation,
    permissions: navigator.permissions,
    onChange(next, start) {
        if (state.authorized) { locateChanged(next, start); return; }
        // Load map and suspension cancel a pending read; this guard keeps the
        // card from claiming a start that can no longer apply.
        if (start && lifecycle.state !== 'active') return;
        if (state.opening) { openingChanged(next, start); return; }
        // A fix or a block removes the button, so focus would fall to the page:
        // hand it to Load map unless the user has already moved on.
        const handOff = (next === 'located' || next === 'denied') && focus.is('useLocation', document.activeElement);
        state.location = next;
        if (start) applyLocationStart(start);
        render();
        if (handOff) void tick().then(() => { if (!state.authorized) focus.focus('loadMap'); });
    },
    onAllowedAtOpen() {
        // A start chosen, or a map loaded, before the permission answered wins.
        // After a failed settings read, only an explicit Load map opens the map.
        if (state.authorized || !state.settingsPending && !state.settings || state.startSource === 'custom' || state.place) return;
        state.opening = true; render(); openNearby();
    },
});
state.location = startLocation.state;

// The location is the latest start choice: it replaces a searched place or
// coordinate, and like any start it leaves search ranking alone.
function applyLocationStart(start: MapStart) {
    state.start = start.point; state.startSource = start.source; state.startName = start.name;
    state.pin = null; state.place = null; state.selected = null; state.nearbyPeak = null;
    userCamera = false; centerSelectionOnReady = false;
}

// Go to my location on the loaded map: the same single coarse read, and the
// camera moves only when a click asked for it. Moving the map, choosing a
// search result or a summit, inspecting a point, losing graphics or leaving
// the page drops a pending read.
function locateChanged(next: LocationState, start: MapStart | null) {
    state.location = next;
    if (start && renderer && state.webgl === 'ready' && lifecycle.state === 'active') {
        renderer.center(start.point);
        // The jump above counts as a move; show the result after it.
        state.locateNotice = true;
    }
    render();
}

function onLocate(event: MouseEvent) {
    if (!event.isTrusted || !renderer || state.webgl !== 'ready' || lifecycle.state !== 'active') return;
    state.locateNotice = true;
    startLocation.request();
    render();
}

function dropLocate() {
    startLocation.cancel();
    state.locateNotice = false; noticeOnReady = false;
}

function onUseLocation(event: MouseEvent) {
    if (!event.isTrusted || state.authorized || lifecycle.state !== 'active') return;
    startLocation.request();
}

function goToCoordinate(value: MapPoint) {
    const point = validPoint(value.lat, value.lon);
    if (!point) return;
    closePoint();
    state.place = null; state.nearbyPeak = null; renderer?.namedPlace(mapSelection()); userCamera = true;
    if (state.webgl === 'ready' && renderer) {
        state.pin = point;
        const summit = state.selected ? { lat: state.selected.latitude, lon: state.selected.longitude } : null;
        renderer.pin(point, summit, focus.get('searchTrigger') ?? renderer.canvas);
    } else {
        if (!state.authorized) startLocation.clear();
        state.start = point; state.startSource = 'custom'; state.pin = point;
        if (state.webgl === 'starting' || state.graphicsRetrying) centerSelectionOnReady = true;
        if (state.authorized) {
            recoveryCamera = null; fallbackCamera(point);
        }
    }
    render();
}

function selectedSearchPeak(place: NamedPlace): MapPeak | null {
    const source = place.source;
    if (source.kind === 'wikidata') return live.locate(source.peak);
    if (source.peakbaggerId === null) return null;
    return live.locate(catalog?.get(source.peakbaggerId) ?? {
        id: source.peakbaggerId, name: place.name, latitude: place.point.lat, longitude: place.point.lon,
        item: null, elevation: place.elevation, prominence: null, unitedStates: false,
    });
}

function namedSelection(): NamedMapSelection | null {
    const place = state.place, peak = state.selected;
    if (!place) return null;
    const point = peak ? validPoint(peak.latitude, peak.longitude) : validPoint(place.point.lat, place.point.lon);
    return point ? { key: place.key, name: peak?.name ?? place.name, point, summitId: peak?.id ?? null } : null;
}

// The map keeps marking the open summit, whether it came from search or the
// peak list, after zooming below the dot threshold or panning past it.
function mapSelection(): NamedMapSelection | null {
    const named = namedSelection(), peak = state.selected;
    if (named || !peak) return named;
    const point = validPoint(peak.latitude, peak.longitude);
    return point ? { key: 'peak-' + peak.id, name: peak.name, point, summitId: peak.id } : null;
}

function openNamedPlace(place: NamedPlace, peak: MapPeak | null) {
    closePoint({ repaint: false });
    state.weatherPoint = null; state.place = place; state.selected = peak; state.nearbyPeak = null;
    state.mapOnly = false; state.pin = null; renderer?.pin(null);
    const named = namedSelection();
    if (named) {
        if (!state.authorized) startLocation.clear();
        userCamera = true; state.start = named.point; state.startSource = 'custom';
        if (state.webgl === 'starting' || state.graphicsRetrying) centerSelectionOnReady = true;
        if (state.authorized && state.webgl !== 'ready') { recoveryCamera = null; fallbackCamera(named.point); }
    } else if (!state.authorized) startLocation.cancel();
    renderer?.setPeaks(state.peaks, peak?.id ?? null, state.status === 'ready');
    renderer?.namedPlace(named, true);
    if (view && live.isCurrent(view) && state.status === 'ready') updateNearbySummit();
    overlays?.subjectChanged(); render();
}

function chooseSearchHit(hit: PlaceHit) {
    state.opening = false;
    if (state.authorized) dropLocate();
    if (hit.kind === 'coordinate') goToCoordinate(hit.point);
    else openNamedPlace(hit, validPoint(hit.point.lat, hit.point.lon) ? selectedSearchPeak(hit) : null);
}

const weatherCooldown = createRetryCooldown(active => { state.weatherLimited = active; render(); });
const cards = createPeakMapCards(extension.storage.local, until => weatherCooldown.set(until));

function forecastHere(event?: MouseEvent) {
    const named = event ? namedSelection()?.point : null;
    const point = named ? { latitude: named.lat, longitude: named.lon, x: 0, y: 0 } : state.inspection?.point;
    if (!point || !state.settings?.showWeather || weatherCooldown.active()) return;
    // Read view coordinates only. Terrain inspection never supplies weather elevation.
    forecastInvoker = event?.currentTarget instanceof HTMLElement ? event.currentTarget : invoker;
    const previous = state.weatherPoint;
    state.weatherPoint = point; state.mapOnly = false;
    closePoint();
    render();
    if (previous?.latitude === point.latitude && previous.longitude === point.longitude) {
        focus.focus('locationWeather');
    }
}

function closeForecast() {
    if (!state.weatherPoint) return;
    state.weatherPoint = null;
    render();
    const target = forecastInvoker?.isConnected ? forecastInvoker : renderer?.canvas;
    void tick().then(() => target?.focus({ preventScroll: true }));
    forecastInvoker = null;
}

function toggleTerrain() {
    if (state.webgl !== 'ready' || !state.settings?.enable3dMap) return;
    renderer?.terrain.toggle(state.settings.terrainCacheLimitMb);
}

function dismissTerrainConsent() {
    state.terrainConsent = false; render();
    void tick().then(() => focus.focus('terrain'));
}

const controls: MapControlActions = {
    basemap(id, event) {
        if (state.webgl === 'ready') renderer?.basemaps.select(id, event.isTrusted && state.settings?.rememberMapLayer === true);
    },
    zoom(delta) { if (state.webgl === 'ready') renderer?.zoom(delta); },
    terrain(event) {
        if (!event.isTrusted || state.webgl !== 'ready' || state.terrainRetryAt > Date.now()) return;
        if (state.settings?.enable3dMap) toggleTerrain();
        else {
            closePoint({ repaint: false }); state.terrainError = false; state.terrainConsent = true; render();
        }
    },
    exitTerrain() { renderer?.terrain.reset(); },
    dismissTerrainConsent,
    async consentTerrain(event) {
        if (!event.isTrusted || !state.terrainConsent || state.terrainSaving || state.webgl !== 'ready') return;
        state.terrainSaving = true; state.terrainError = false; render();
        try {
            const next = await settings.set({ enable3dMap: true });
            if (!next.enable3dMap) throw new Error('Setting was not saved.');
            apply(next);
            if (state.terrainConsent) { dismissTerrainConsent(); toggleTerrain(); }
        } catch { state.terrainError = true; }
        finally { state.terrainSaving = false; render(); }
    },
    north() { if (state.webgl === 'ready') renderer?.north(); },
    locate: onLocate,
    overlayList(list) { overlayList = list; },
    overlaysOpen(open) { overlays?.setOpen(open); void tick().then(stats.place); },
    layer(id, enabled) { overlays?.select(id, enabled); },
    opacity(id, value) { overlays?.opacity(id, value); },
    saveLayers() { overlays?.save(); },
    landTypes(types) { overlays?.landTypes(types); },
    carriers(ids) { overlays?.carriers(ids); },
    stravaSports(sports) { overlays?.stravaSports(sports); },
    capture(id) { overlays?.capture(id); },
    retryLayer(id, event) { overlays?.retry(id, event); },
};

const island = mountIsland(PeakMapPage, { target: mount, props: {
    model: model(), cards, controls, search, focus, onForecastHere: () => forecastHere(), onPlaceForecast: forecastHere, onCloseForecast: closeForecast,
    onHost: (target: HTMLElement) => { host = target; },
    onLoad,
    onUseLocation,
    onRetryMap(event: MouseEvent) {
        if (!event.isTrusted || !renderer || state.basemap?.kind !== 'unavailable' || (state.basemap?.retryAt ?? 0) > Date.now()) return;
        state.recovering = true; renderer.basemaps.retry(state.settings?.rememberMapLayer === true);
    },
    onRetryGraphics(event: MouseEvent) {
        if (!event.isTrusted || renderer || state.graphicsRetrying || lifecycle.state !== 'active') return;
        state.graphicsRetrying = true; startMap();
    },
    onRetryPeaks: loadCatalog,
    onRetryLive(event: MouseEvent) { if (event.isTrusted && view) live.retry(view); },
    onZoomToPeaks() {
        if (renderer) renderer.zoomToPeaks();
        else fallbackCamera();
    },
    onSearchHit: chooseSearchHit,
    onSearchScope(useArea: boolean) {
        if (!useArea) search.scope(null);
        else if (renderer && state.webgl === 'ready') search.scope(renderer.camera().bounds);
    },
    onInspectPlace(event: MouseEvent) {
        const named = namedSelection();
        if (!named || !renderer || state.webgl !== 'ready' || !(event.currentTarget instanceof HTMLElement)) return;
        const location = { latitude: named.point.lat, longitude: named.point.lon, x: 0, y: 0 };
        // Overlay rows read the canvas, so bring a place panned out of view back
        // before inspecting it; otherwise only elevation could be read.
        const rect = renderer.canvas.getBoundingClientRect(), shown = renderer.project(location);
        if (shown.x < rect.left || shown.x > rect.right || shown.y < rect.top || shown.y > rect.bottom) renderer.namedPlace(named, true);
        inspect({ ...location, ...renderer.project(location) }, event.currentTarget);
    },
    onNearbySummit(peak: MapPeak) {
        if (state.place && state.nearbyPeak === peak) openNamedPlace(state.place, peak);
    },
    onClear() { state.pin = null; renderer?.pin(null); render(); },
    onInspectMode() {
        if (!renderer || state.webgl !== 'ready') return;
        if (state.inspecting) { closePoint({ restore: true }); return; }
        closePoint();
        invoker = focus.get('inspectMode');
        state.inspecting = true; renderer.setMode(true); render(); renderer.canvas.focus({ preventScroll: true });
    },
    onClosePoint: () => closePoint({ restore: true }),
    onStats(keyboard: boolean) {
        const returnTo = invoker, turnOff = stats.isOpen();
        closePoint({ restore: true });
        if (turnOff) stats.close(); else stats.open({ focus: keyboard, returnTo });
    },
    onStatsEscape: (event: KeyboardEvent) => stats.escape(event),
    onPanelsMoved: () => stats.place(),
    onSelectPeak: selectPeak,
    onBack() {
        state.selected = null; state.place = null; state.nearbyPeak = null;
        renderer?.namedPlace(null); overlays?.subjectChanged(); renderer?.setPeaks(state.peaks, null, state.status === 'ready'); render();
    },
    onToggleRail() { state.mapOnly = !state.mapOnly; render(); },
    // The reply carries the saved settings, so the page need not wait for the change event.
    onPanelWidth: (width: number | null) => settings.set({ peakMapPanelWidth: width }).then(apply),
    onRevealSnow() { closePoint({ repaint: false }); state.weatherPoint = null; state.mapOnly = false; render(); },
} });

let settingsRevision = 0, settingsCurrent = false;
const apply = (next: SettingsData) => {
    settingsRevision++; settingsCurrent = true;
    state.settingsPending = false;
    state.settings = next;
    if (!next.showWeather) closeForecast();
    if (!next.enable3dMap) renderer?.terrain.reset();
    renderer?.terrain.setCacheLimit(next.terrainCacheLimitMb);
    overlays?.preferences(next); render();
    openNearby();
};
// The second callback asks for every change, also one back to the value first read.
const unsubscribe = settings.subscribe(apply, () => {});
const readSettings = () => {
    const started = ++settingsRevision, current = () => lifecycle.state === 'active' && started === settingsRevision;
    void settings.requireCurrent().then(next => { if (current()) apply(next); }, () => {
        if (!current()) return;
        // A failed read still permits an explicit load of the disclosed default.
        // SNOTEL stays off until a real settings snapshot arrives, and each
        // experimental layer keeps its last known switch or its default.
        if (state.settingsPending) { state.settingsPending = false; state.opening = false; }
        settingsCurrent = true; overlays?.preferences(state.settings); render();
    });
};
readSettings();
const unsubscribeInspection = subscribeLayerInspection(document, () => closePoint());
const hide = () => {
    if (document.hidden) { pausePoint(); live.cancel(); render(); return; }
    openNearby();
    readPoint();
    if (view) live.queue(view);
};
document.addEventListener('visibilitychange', hide);
const dismissOutside = (event: Event) => {
    if (!state.inspection && !state.choices.length || matchMedia(NARROW_LAYOUT).matches) return;
    if (focus.contains('searchTrigger', event.target) || focus.contains('searchPanel', event.target)
        || focus.contains('panelResize', event.target)) return;
    if (focus.get('pointPanel') && !focus.contains('pointPanel', event.target)) closePoint();
};
document.addEventListener('pointerdown', dismissOutside, true);
document.addEventListener('focusin', dismissOutside);

function suspend() {
    dropLocate(); closePoint(); clearTimeout(settleTimer); live.suspend(); cancelAnimationFrame(bearingFrame); bearingFrame = 0;
    search.suspend(); search.disable(); searchRead?.abort(); searchRead = null;
    dataRead?.abort(); dataRead = null; dataPromise = null;
    weatherCooldown.suspend(); settingsCurrent = false; overlays?.suspend();
    rebuildTerrain = state.terrain === 'terrain' || state.terrain === 'loading';
    renderer?.suspend();
}
const lifecycle = createPageLifecycle({
    onSuspend: suspend,
    onResume() {
        stats.update();
        search.resume();
        // A cached page heard no settings changes, so read them again.
        readSettings();
        if (!state.authorized) { openNearby(); return; }
        weatherCooldown.resume(); live.resume(); renderedBounds = ''; renderer?.resume(); loadCatalog();
        if (!renderer) fallbackCamera();
    },
    onDispose() {
        suspend(); unsubscribe(); unsubscribeInspection(); document.removeEventListener('visibilitychange', hide);
        document.removeEventListener('pointerdown', dismissOutside, true); document.removeEventListener('focusin', dismissOutside);
        startLocation.dispose(); search.dispose(); weatherCooldown.dispose(); live.dispose(); elevation.clear(); stats.dispose(); overlays?.dispose(); customBridge?.dispose(); renderer?.dispose(); island.dispose(); cards.dispose();
    },
});
