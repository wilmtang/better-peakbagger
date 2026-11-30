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
import { createInspectionLayers, inspectionContext, subscribeLayerInspection, type InspectionPoint } from '../map-layer-inspection.ts';
import { mapOverlayCoverage } from '../map-overlay-providers.ts';
import { installCustomOverlayBridge } from '../custom-overlay-bridge.ts';
import { createElevationClient } from '../map-elevation.ts';
import { prepareMapPointReadings } from '../map-point-readings.ts';
import { readPeakCatalog, PEAK_MAP_ZOOM, type CatalogPeak, type PeakBounds } from './peak-catalog.ts';
import { createPeakMapRenderer, isMapGPUError, type PeakMapCamera, type MapPoint } from './peak-map-renderer.ts';
import { initialPeakBasemap, type PeakBasemap } from './peak-map-basemaps.ts';
import { coordinateLabel, type MapControlActions, type PeakMapState } from './peak-map-state.ts';
import { createPeakMapOverlays } from './peak-map-overlays.ts';
import { createPeakMapCards } from './peak-map-cards.ts';
import PeakMapPage from './PeakMapPage.svelte';

const mount = document.getElementById('peak-map')!;
const extension = globalThis.browser || chrome;
const runtime = extension.runtime;
const INITIAL_POINT = { lat: 46.8516667, lon: -121.7602778 };
const EMPTY_PEAKS: CatalogPeak[] = [];
const baseCooldowns = new Map<string, number>();
const state: PeakMapState = {
    settings: null, authorized: false, webgl: 'idle', basemap: null, graphicsRetrying: false, recovering: false,
    terrain: 'flat', terrainRetryAt: 0, terrainConsent: false, terrainSaving: false, terrainError: false, bearing: 0, layers: null, mapOnly: false,
    start: INITIAL_POINT, customStart: false, query: '', pin: null, searchNotice: null,
    inspecting: false, inspection: null, weatherPoint: null, weatherLimited: false, status: 'loading', peaks: EMPTY_PEAKS, total: 0, catalogDate: null,
    selected: null, choices: EMPTY_PEAKS,
};
const elevation = createElevationClient({ document });
const layers = createInspectionLayers(fetch.bind(globalThis));
let renderer: ReturnType<typeof createPeakMapRenderer> | null = null;
let overlays: ReturnType<typeof createPeakMapOverlays> | null = null;
let customBridge: ReturnType<typeof installCustomOverlayBridge> | null = null;
let catalog: ReturnType<typeof readPeakCatalog> | null = null;
let host: HTMLElement | null = null, invoker: HTMLElement | null = null, forecastInvoker: HTMLElement | null = null;
let customHost: HTMLElement | null = null, recoveryCamera: PeakMapCamera | null = null;
let recoveryBase: PeakBasemap | null = null;
let previousCustom: unknown, rebuildTerrain = false, focusCanvas = false;
let view: { zoom: number; bounds: PeakBounds } | null = null;
let dataRead: AbortController | null = null, pointRead: AbortController | null = null;
let settleTimer: number | undefined, inspectionId = 0;
let renderedBounds = '';
const model = () => ({ ...state });
const render = () => island.update({ model: model() });

function clearPeaks(status: PeakMapState['status']) {
    state.peaks = EMPTY_PEAKS; state.total = 0; state.status = status; renderedBounds = '';
    renderer?.setPeaks(state.peaks, state.selected?.id ?? null, false);
}

function paintPeaks() {
    if (lifecycle.state !== 'active' || !view) return;
    if (view.zoom < PEAK_MAP_ZOOM) return;
    if (!catalog) { state.status = dataRead ? 'loading' : 'unavailable'; render(); return; }
    const next = catalog.inView(view.bounds);
    state.status = next ? 'ready' : 'regional';
    state.peaks = next?.peaks ?? EMPTY_PEAKS; state.total = next?.total ?? 0;
    renderer?.setPeaks(state.peaks, state.selected?.id ?? null, true);
    render();
}

function setCamera(next: NonNullable<typeof view>) {
    if (lifecycle.state !== 'active') return;
    view = next;
    if (renderer && state.webgl === 'ready') overlays?.refresh();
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
    const key = Object.values(next.bounds).map(value => value.toFixed(6)).join('/');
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
    setCamera({ zoom: fallbackZoom, bounds: {
        west: center.lon - halfW, east: center.lon + halfW,
        south: Math.max(-MAP_MAX_LATITUDE, latitudeAt(y + halfH)), north: Math.min(MAP_MAX_LATITUDE, latitudeAt(y - halfH)),
    } });
}

function loadCatalog() {
    if (catalog || dataRead || lifecycle.state !== 'active') return;
    const owner = new AbortController();
    dataRead = owner;
    state.status = view && view.zoom < PEAK_MAP_ZOOM ? 'regional' : 'loading'; render();
    const deadline = requestDeadline.createRequestDeadline(10_000);
    const signal = AbortSignal.any([owner.signal, deadline.signal!]);
    void (async () => {
        try {
            const response = await deadline.run(fetch(runtime.getURL('map/peak-catalog.json'), { signal }));
            if (!response.ok) throw new Error('Catalog missing.');
            const body = await deadline.run(readBoundedResponseText(response, { maxBytes: 2_000_000, signal, label: 'Peak catalog' }));
            if (dataRead !== owner) return;
            catalog = readPeakCatalog(JSON.parse(body));
            state.catalogDate = catalog.date;
            paintPeaks();
            render();
        } catch {
            if (dataRead !== owner) return;
            if (!view || view.zoom >= PEAK_MAP_ZOOM) clearPeaks('unavailable');
            render();
        } finally { deadline.clear(); if (dataRead === owner) dataRead = null; }
    })();
}

function closePoint({ restore = false, repaint = true } = {}) {
    const hadPoint = state.inspection !== null || state.choices.length > 0 || state.inspecting;
    pointRead?.abort(); pointRead = null;
    state.inspecting = false; state.inspection = null; state.choices = EMPTY_PEAKS; state.choicePoint = undefined; state.pointAnchor = undefined;
    renderer?.setMode(false); renderer?.markPoint(null);
    if (!hadPoint) return;
    if (repaint) render();
    if (restore) (invoker?.isConnected && !invoker.closest('[hidden]') ? invoker : renderer?.canvas)?.focus({ preventScroll: true });
    invoker = null;
}

function inspect(point: InspectionPoint, source: HTMLElement) {
    if (!renderer || state.webgl !== 'ready' || lifecycle.state !== 'active') return;
    const returnTo = state.inspecting && invoker ? invoker : source;
    closePoint({ repaint: false }); invoker = returnTo;
    const context = inspectionContext(document, point);
    if (context) context.coverage = { ...context.coverage, ...mapOverlayCoverage([point.longitude - .00001, point.latitude - .00001, point.longitude + .00001, point.latitude + .00001]) };
    const readings = prepareMapPointReadings(point, context, layers);
    const id = ++inspectionId;
    state.inspection = { id, point, elevation: { kind: 'loading' },
        rows: readings.applicable.map(layer => ({ id: layer.id, label: layer.label, reading: { value: 'Loading…', detail: '' } })) };
    state.pointAnchor = point; renderer.markPoint(point); render();
    const owner = new AbortController(); pointRead = owner;
    readings.start(elevation, owner.signal, {
        elevation(reading) {
            if (state.inspection?.id !== id) return;
            state.inspection = { ...state.inspection, elevation: reading }; render();
        },
        layer(layer, reading) {
            if (state.inspection?.id !== id) return;
            state.inspection = { ...state.inspection, rows: state.inspection.rows.map(row => row.id === layer.id ? { ...row, reading } : row) }; render();
        },
    });
}

function selectPeak(id: number) {
    if (state.status !== 'ready') return;
    const peak = state.peaks.find(candidate => candidate.id === id);
    if (!peak) return;
    closePoint({ repaint: false }); state.weatherPoint = null; state.selected = peak; state.mapOnly = false;
    overlays?.subjectChanged();
    renderer?.setPeaks(state.peaks, id, true); render();
}

function focusGraphicsRecovery() {
    void tick().then(() => mount.querySelector<HTMLElement>('.map-graphics-retry')?.focus({ preventScroll: true }));
}

function stopGraphics(kind: 'lost' | 'error') {
    if (!renderer || lifecycle.state !== 'active') return;
    const lostRenderer = renderer, lostOverlays = overlays;
    recoveryCamera = lostRenderer.camera();
    recoveryBase = state.basemap?.active ?? state.basemap?.selected ?? null;
    rebuildTerrain = state.terrain === 'terrain' || state.terrain === 'loading';
    previousCustom = overlays?.customSelection();
    const restoreFocus = host?.contains(document.activeElement) || !!document.activeElement?.closest('.map-viewport, .point-panel');
    renderer = null; overlays = null; state.webgl = kind; state.graphicsRetrying = false; state.mapOnly = false; state.terrainConsent = false;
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

function persistBasemap(choice: PeakBasemap) {
    overlays?.basemapChanged();
    if (state.settings?.rememberMapLayer && choice.provider === 'Esri' && choice.id !== state.settings.mapLastLayer) {
        void settings.set({ mapLastLayer: choice.id }).catch(() => {});
    }
}

function startMap() {
    if (!host || !customHost) return;
    state.webgl = 'starting'; state.searchNotice = null; focusCanvas = true;
    const initialBasemap = recoveryBase ?? initialPeakBasemap(state.settings?.rememberMapLayer ? state.settings.mapLastLayer : '');
    try {
        renderer = createPeakMapRenderer({
            host, start: recoveryCamera?.center ?? state.start, zoom: recoveryCamera?.zoom,
            workerUrl: runtime.getURL('vendor/maplibre-gl-worker.mjs'), initialBasemap, baseCooldowns, terrainRetryAt: state.terrainRetryAt,
            onReady() {
                if (!renderer || !customHost || lifecycle.state !== 'active') return;
                state.webgl = 'ready'; state.graphicsRetrying = false;
                renderedBounds = ''; // A rebuilt renderer starts without peak markers.
                if (!overlays) {
                    customBridge ??= installCustomOverlayBridge(window, { packagedPage: true });
                    overlays = createPeakMapOverlays({ renderer, customHost, client: cards.stationClient,
                        subject: () => state.selected, previous: state.layers, previousCustom,
                        onView(next) { state.layers = next; render(); },
                    });
                    if (state.settings) overlays.preferences(state.settings);
                } else overlays.resume();
                renderer.pin(state.pin);
                const restoreTerrain = rebuildTerrain && state.settings?.enable3dMap;
                state.terrain = state.terrainRetryAt > Date.now() ? 'unavailable' : 'flat';
                state.bearing = renderer.map.getBearing();
                if (restoreTerrain) toggleTerrain();
                previousCustom = undefined; rebuildTerrain = false; recoveryCamera = null; recoveryBase = null;
                render();
                if (focusCanvas) {
                    focusCanvas = false;
                    void tick().then(() => renderer?.canvas.focus({ preventScroll: true }));
                }
            },
            onLost: () => stopGraphics('lost'),
            onStartupError: () => stopGraphics('error'),
            onMoving(zoom, layout) {
                if (layout) return;
                clearTimeout(settleTimer); renderedBounds = ''; closePoint();
                if (zoom < PEAK_MAP_ZOOM) clearPeaks('regional');
                else if (state.peaks.length) state.status = 'moving';
                render();
            },
            onZoomBelowPeaks() {
                if (state.status !== 'regional') { clearPeaks('regional'); render(); }
            },
            onCamera: setCamera,
            onStatus(status) {
                if (state.webgl !== 'ready') return;
                const restore = status.kind === 'ready' && document.activeElement?.classList.contains('map-basemap-retry');
                state.basemap = status;
                if (status.kind !== 'loading') state.recovering = false;
                render();
                if (restore) void tick().then(() => mount.querySelector<HTMLElement>('.map-basemap')?.focus({ preventScroll: true }));
            },
            onBasemap: persistBasemap,
            onTerrain(mode, retryAt) {
                const restore = mode !== 'terrain' && document.activeElement?.classList.contains('map-compass');
                state.terrain = mode; state.terrainRetryAt = retryAt; render();
                if (restore) void tick().then(() => mount.querySelector<HTMLElement>('.map-terrain')?.focus({ preventScroll: true }));
            },
            onBearing(bearing) { state.bearing = bearing; render(); },
            onContext: inspect,
            onPick(ids, point) {
                const candidates = state.peaks.filter(peak => ids.includes(peak.id));
                if (candidates.length === 1) selectPeak(candidates[0].id);
                else if (candidates.length) {
                    closePoint({ repaint: false }); invoker = renderer?.canvas ?? null; state.choices = candidates; state.choicePoint = point; state.pointAnchor = point; render();
                }
            },
            keepPointVisible: () => state.inspection?.point ?? state.choicePoint ?? null,
        });
    } catch (error) {
        state.webgl = isMapGPUError(error) ? 'unavailable' : 'error';
        state.graphicsRetrying = false; focusCanvas = false;
        fallbackCamera(recoveryCamera?.center);
        focusGraphicsRecovery();
    }
    render();
}

function onLoad(event: MouseEvent) {
    if (!event.isTrusted || !host || !customHost || state.authorized || lifecycle.state !== 'active') return;
    state.authorized = true;
    startMap(); loadCatalog();
}

function goToCoordinate(value: MapPoint) {
    const point = validPoint(value.lat, value.lon);
    if (!point) return;
    closePoint();
    if (state.webgl === 'ready' && renderer) {
        state.pin = point;
        const summit = state.selected ? { lat: state.selected.latitude, lon: state.selected.longitude } : null;
        renderer.pin(point, summit, mount.querySelector<HTMLElement>('[data-bpb-search-trigger]') ?? renderer.canvas);
    } else {
        state.start = point; state.customStart = true;
        if (state.authorized) {
            recoveryCamera = null; fallbackCamera(point);
            state.searchNotice = 'Looking up peaks near ' + coordinateLabel(point.lat, point.lon) + '.';
        } else state.searchNotice = 'Starting point set to ' + coordinateLabel(point.lat, point.lon) + '.';
    }
    render();
}

const weatherCooldown = createRetryCooldown(active => { state.weatherLimited = active; render(); });
const cards = createPeakMapCards(extension.storage.local, until => weatherCooldown.set(until));

function forecastHere() {
    const point = state.inspection?.point;
    if (!point || !state.settings?.showWeather || weatherCooldown.active()) return;
    // Read view coordinates only. Terrain inspection never supplies weather elevation.
    forecastInvoker = invoker;
    const previous = state.weatherPoint;
    state.weatherPoint = point; state.mapOnly = false;
    closePoint();
    if (previous?.latitude === point.latitude && previous.longitude === point.longitude) {
        mount.querySelector<HTMLElement>('.location-weather-heading')?.focus({ preventScroll: true });
    }
}

function closeForecast() {
    if (!state.weatherPoint) return;
    state.weatherPoint = null;
    render();
    const target = forecastInvoker?.isConnected ? forecastInvoker : renderer?.canvas;
    target?.focus({ preventScroll: true });
    forecastInvoker = null;
}

function toggleTerrain() {
    if (state.webgl !== 'ready' || !state.settings?.enable3dMap) return;
    renderer?.terrain.toggle(state.settings.terrainCacheLimitMb);
}

function dismissTerrainConsent() {
    state.terrainConsent = false; render();
    void tick().then(() => mount.querySelector<HTMLElement>('.map-terrain')?.focus({ preventScroll: true }));
}

const controls: MapControlActions = {
    basemap(id) { if (state.webgl === 'ready') renderer?.basemaps.select(id); },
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
    customHost(target) { customHost = target; },
    overlaysOpen(open) { overlays?.setOpen(open); },
    layer(id, enabled) { overlays?.select(id, enabled); },
    opacity(id, value) { overlays?.opacity(id, value); },
    saveLayers() { overlays?.save(); },
    landTypes(types) { overlays?.landTypes(types); },
    capture(id) { overlays?.capture(id); },
    retryLayer(id, event) { overlays?.retry(id, event); },
};

const island = mountIsland(PeakMapPage, { target: mount, props: {
    model: model(), cards, controls, onForecastHere: forecastHere, onCloseForecast: closeForecast,
    onHost: (target: HTMLElement) => { host = target; },
    onLoad,
    onRetryMap(event: MouseEvent) {
        if (!event.isTrusted || !renderer || state.basemap?.kind !== 'unavailable' || (state.basemap?.retryAt ?? 0) > Date.now()) return;
        state.recovering = true; renderer.basemaps.retry();
    },
    onRetryGraphics(event: MouseEvent) {
        if (!event.isTrusted || renderer || state.graphicsRetrying || lifecycle.state !== 'active') return;
        state.graphicsRetrying = true; startMap();
    },
    onRetryPeaks: loadCatalog,
    onZoomToPeaks() {
        if (renderer) renderer.zoomToPeaks();
        else fallbackCamera();
    },
    onQuery(query: string) { state.query = query.slice(0, 2048); state.searchNotice = null; render(); },
    onGo: goToCoordinate,
    onClear() { state.pin = null; renderer?.pin(null); render(); },
    onInspectMode() {
        if (!renderer || state.webgl !== 'ready') return;
        if (state.inspecting) { closePoint({ restore: true }); return; }
        closePoint();
        invoker = mount.querySelector<HTMLButtonElement>('.inspect-mode');
        state.inspecting = true; renderer.setMode(true); render(); renderer.canvas.focus({ preventScroll: true });
    },
    onClosePoint: () => closePoint({ restore: true }),
    onSelectPeak: selectPeak,
    onBack() {
        state.selected = null; overlays?.subjectChanged(); renderer?.setPeaks(state.peaks, null, state.status === 'ready'); render();
    },
    onToggleRail() { state.mapOnly = !state.mapOnly; render(); },
    onRevealSnow() { closePoint({ repaint: false }); state.weatherPoint = null; state.mapOnly = false; render(); },
} });

const apply = (next: SettingsData) => {
    state.settings = next;
    if (!next.showWeather) closeForecast();
    if (!next.enable3dMap) renderer?.terrain.reset();
    overlays?.preferences(next); render();
};
const unsubscribe = settings.subscribe(apply);
void settings.requireCurrent().then(next => { if (!state.settings && lifecycle.state !== 'disposed') apply(next); }).catch(() => {});
const unsubscribeInspection = subscribeLayerInspection(document, () => closePoint());
const hide = () => { if (document.hidden) closePoint(); };
document.addEventListener('visibilitychange', hide);
const dismissOutside = (event: Event) => {
    if (!state.inspection && !state.choices.length || matchMedia('(width < 760px)').matches) return;
    const panel = mount.querySelector('.point-panel');
    if (panel && event.target instanceof Node && !panel.contains(event.target)) closePoint();
};
document.addEventListener('pointerdown', dismissOutside, true);
document.addEventListener('focusin', dismissOutside);

function suspend() {
    closePoint(); clearTimeout(settleTimer);
    dataRead?.abort(); dataRead = null;
    weatherCooldown.suspend(); overlays?.suspend();
    rebuildTerrain = state.terrain === 'terrain' || state.terrain === 'loading';
    renderer?.suspend();
}
const lifecycle = createPageLifecycle({
    onSuspend: suspend,
    onResume() {
        if (!state.authorized) return;
        weatherCooldown.resume(); renderedBounds = ''; renderer?.resume(); loadCatalog();
        if (!renderer) fallbackCamera();
    },
    onDispose() {
        suspend(); unsubscribe(); unsubscribeInspection(); document.removeEventListener('visibilitychange', hide);
        document.removeEventListener('pointerdown', dismissOutside, true); document.removeEventListener('focusin', dismissOutside);
        weatherCooldown.dispose(); elevation.clear(); overlays?.dispose(); customBridge?.dispose(); renderer?.dispose(); island.dispose(); cards.dispose();
    },
});
