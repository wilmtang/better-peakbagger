// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createCustomOverlayControl } from './custom-overlay-control.ts';
import { settingsSchema as Schema, type SlopeProvider } from '../settings/settings-schema.ts';
import { DEFAULT_OVERLAY_ORDER, stackLeafletPanes } from './map-overlay-order.ts';
import { createMapLayerControl, mapLayerNeedsZoom } from './map-layer-control.ts';
import { createLeafletOverlays } from './map-overlay-leaflet.ts';
import { createSentinelSession } from './sentinel-session.ts';
import { createSnowDepthMetadata, SNOW_DEPTH_LEGEND } from './snow-depth.ts';
import { WILDFIRE_LEGEND } from './wildfire-core.ts';
import { EXPERIMENTAL_LAYER_IDS } from '../settings/experimental-features.ts';
import { STRAVA_LEGEND, STRAVA_LINKS, STRAVA_RETURN_GAP_MS, openStravaHeatmap } from './strava-heatmap.ts';
import { readStravaSports } from './strava-sports.ts';
import { createLeafletAvalanche, type AvalancheLeaflet, type AvalancheMap } from './avalanche-leaflet.ts';
import { slopeOwnsFill, type AvalancheView } from './avalanche-style.ts';
import { createMapSummit } from './map-summit.ts';
import { createForecastLayer } from '../avalanche/forecast-layer.ts';
import type { ForecastShape } from '../avalanche/forecast-shapes.ts';
import { sentinelTarget } from './sentinel-core.ts';
import { OVERLAY_MIN_ZOOM, SLOPE_BANDS, SLOPE_LEGEND, publicLandInfo, overlayBounds, rasterLoadingText, rasterTileStatus, SLOPE_SETTINGS_FAILED, SLOPE_SOURCE_FAILED, slopeStatusText, viewportStations, mapOverlayCoverage, needsStravaPage, offersRetry } from './map-overlay-providers.ts';
import { readLayerSnapshot, readLayerStatus, acceptSlopeStatus, mergeLandCooldowns, mergeSlopeCooldowns, readAttributionInset, readMapCenter, readTerrainStats, type TerrainStats } from './map-layer-protocol.ts';
import { readSnotelMapStations, type SnotelMapStation } from '../snow/snotel-map-data.ts';
import { createSnotelMapReveal } from '../snow/snotel-map-view.ts';
import { createMapFrameLifecycle } from '../gpx/map-frame-lifecycle.ts';
import { createPageLifecycle } from '../ui/page-lifecycle.ts';
import { watchPageReturn } from '../ui/page-return.ts';
import { createMapLocationMenu } from './map-location-menu.ts';
import { bindMapLocationMenu } from './peak-weather-map.ts';
import { createMapSearchTarget, type SearchBinding } from './map-search-target.ts';
import { createMapStats, statsZoomLabel, type MapStatsReading, type StatsBox } from './map-stats.ts';
import { VECTOR_FOOTER_EVENT } from './vector-basemap.ts';
import { readPeakMapContext } from '../peakbagger/peak-map-context.ts';

interface OverlayState { enabled: boolean; opacity: number; }
interface OverlayStatus {
    legend?: string; legendEntries?: { label: string; color: string; value?: string }[]; retryAt?: number; pending?: boolean; error?: boolean;
    retry?: boolean; saved?: boolean; overflow?: boolean; count?: number; message?: string; partial?: boolean; permission?: boolean; stravaPage?: boolean;
    providerCooldowns?: Record<string, number>; unavailable?: boolean; metadataRetryAt?: number; metadataPending?: boolean; guidanceKeys?: (string | false)[]; [field: string]: unknown;
}
// The minimal page-owned Leaflet contract this owner reads.
interface LayerMap {
    options?: { crs?: unknown };
    getPane(name: string): HTMLElement | undefined;
    getContainer(): HTMLElement & { __bpbOverlayContainer?: unknown }; getBounds(): { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number };
    getCenter(): { lat: number; lng: number }; getZoom(): number; _popup?: { options?: { closeOnEscapeKey?: boolean } } | null;
    on(type: string, listener: (event?: unknown) => void): unknown; off(type: string, listener: (event?: unknown) => void): unknown;
    eachLayer(callback: (layer: { options?: { bpbVector?: boolean }; painted?: unknown }) => void): void;
    __bpbOverlayOwner?: unknown; __bpbOverlayRemoved?: boolean;
}
type MapOwnerWindow = Window & typeof globalThis & {
    mapsPlaceholder?: LayerMap; map?: LayerMap; L?: { GridLayer?: unknown; marker?: unknown; CRS?: { EPSG3857?: unknown } };
    // Peakbagger MasterMap's active map: 'LL' Leaflet, or 'GG' Google / 'BB' Bing stacked over it.
    maptype?: unknown; [leafletMaps: symbol]: LayerMap[] | undefined;
};
interface MapBinding {
    win: MapOwnerWindow; frame: HTMLIFrameElement | null; map: LayerMap; moving: boolean; observer?: ResizeObserver;
    engine: ReturnType<typeof createLeafletOverlays>; avalanche: ReturnType<typeof createLeafletAvalanche>; sentinel: ReturnType<typeof createSentinelSession>;
    unbindLocation(): void; moveStarted(): void; unloaded(): void; removed(event: Event): void;
    nativeChange(event: Event): void; nativeObserver?: MutationObserver; basemapTimer?: number; searchBinding?: SearchBinding;
}
interface TerrainView { bounds: number[]; center: { lat: number; lng: number }; zoom: number; footer: number; }

const MAP_PAGES = /\/(?:ascent|peak|bigmap)\.aspx$/i;
// Overlays draw on the page's Leaflet map in Web Mercator tiles. Google and
// Bing basemaps are separate maps Peakbagger stacks over it, and its regional
// basemaps reproject Leaflet, so neither can show them.
const BASEMAP_BLOCKS = {
    cover: 'Overlays aren’t shown on Google or Bing maps. Choose another basemap to see them.',
    projection: 'Overlays aren’t shown on this regional basemap. Choose another basemap to see them.',
};
export function readBasemapBlock(owner: Pick<MapOwnerWindow, 'maptype' | 'L'>, map: Pick<LayerMap, 'options'>): string | null {
    if (owner.maptype === 'GG' || owner.maptype === 'BB') return BASEMAP_BLOCKS.cover;
    const crs = map.options?.crs, mercator = owner.L?.CRS?.EPSG3857;
    return crs && mercator && crs !== mercator ? BASEMAP_BLOCKS.projection : null;
}
// A vector basemap is a Leaflet layer showing frames MapLibre drew. Until its
// first frame, and after a failure, Leaflet's own tiles are what is on screen.
const showsVectorBasemap = (map: LayerMap) => {
    let shown = false;
    map.eachLayer(layer => { if (layer.options?.bpbVector && layer.painted) shown = true; });
    return shown;
};
const FRAME_SELECTOR = 'iframe#if, iframe[src*="MasterMap.aspx" i]';
export function installMapLayers(win = window as MapOwnerWindow, { fixedMap = null, secondary = false }: { fixedMap?: LayerMap | null; secondary?: boolean } = {}) {
    const doc = win.document;
    // An embedded MasterMap's outer page owns controls even before its map has
    // loaded. Standalone MasterMap and other native map shells own themselves.
    try { if (!fixedMap && win.parent !== win && MAP_PAGES.test(win.parent.location.pathname) && win.parent.document.querySelector(FRAME_SELECTOR) === win.frameElement) return null; } catch { /* Standalone owner. */ }
    const locationMenu = createMapLocationMenu({ window: win, stats: {
        label: () => statsZoomLabel(readStats()), isOpen: () => stats.isOpen(), close: () => stats.close(),
        open: how => stats.open(how), menuChanged: () => stats.place(),
    } });
    const state = Schema.mapOverlayState() as Record<string, OverlayState>;
    let custom: ReturnType<typeof createCustomOverlayControl> | null = null, handoffActive = !secondary;
    let touched = false, preferencesReady = false, revision = 1, capture: unknown = null, landTypes = Schema.mapLandTypes(), carriers = Schema.mapCarriers(), stravaSports = readStravaSports();
    // Until the bridge has read the experimental switches, and again after this
    // page was cached, every layer that has one waits. The user's choice is kept.
    let layersOff = EXPERIMENTAL_LAYER_IDS, switchesRead = false, development = false;
    const heldLayers = () => switchesRead ? layersOff : EXPERIMENTAL_LAYER_IDS;
    const isOn = (id: string) => state[id].enabled && !heldLayers().includes(id);
    let binding: MapBinding | null = null, polling: number | null = null, frameMode = false, active = true, disposed = false;
    let terrainStats: TerrainStats | null = null;
    let terrainView: TerrainView | null = null, snotelAllowed = false, requestId = 0, stations: SnotelMapStation[] = [], coverage: Record<string, boolean> | null = null;
    let stationTimer: number | null = null, relayFrame: number | null = null, relayed = '', terrainLaunching = false;
    let cardAvailable = false, nearbyRequest = 900000000, nearbyPending = false, nearbyReady = false;
    let revealPending = false, terrainMoving = false;
    // Why the bound native basemap cannot show overlays, if it cannot.
    let basemapBlock: string | null = null;
    const overlayOrder = () => custom?.order() ?? DEFAULT_OVERLAY_ORDER;
    const drawable = () => frameMode || !basemapBlock;
    // Null until the isolated bridge confirms the user's choice. Nothing here
    // may assume a provider in the meantime.
    let slopeSource: SlopeProvider | null = null, mapSettingsUrl = '', slopeSettingsFailed = false;
    let landViewKey = '', landInfo: OverlayStatus | null = null;
    // How the last access prompt ended, for each layer that needs one.
    const accessAnswer: Record<string, string> = { land: '', strava: '' };
    const revealOcclusions = () => {
        const target = frameMode ? doc.getElementById('bpb-terrain-frame') : binding?.frame || binding?.map.getContainer?.();
        const bounds = target?.getBoundingClientRect();
        if (!bounds?.width || !bounds.height || control.element.hidden) return [];
        const menu = control.element.querySelector('.bpb-layers-panel');
        const trigger = control.trigger.getBoundingClientRect(), rect = control.isOpen() ? menu!.getBoundingClientRect() : trigger;
        const overlay = {left:Math.min(rect.left,trigger.left),top:Math.min(rect.top,trigger.top),right:Math.max(rect.right,trigger.right),bottom:Math.max(rect.bottom,trigger.bottom)};
        const chrome = [...doc.querySelectorAll('#bpb-terrain-toggle, .bpb-map-compass'), ...toolBoxes(), ...stats.isOpen() ? [stats.element] : []].map(node => node.getBoundingClientRect())
            .filter(box => box.width > 0 && box.height > 0);
        return [overlay, ...chrome].slice(0, 8).map(box => [(box.left - bounds.left) / bounds.width, (box.top - bounds.top) / bounds.height,
            (box.right - bounds.left) / bounds.width, (box.bottom - bounds.top) / bounds.height].map(value => Math.max(0, Math.min(1, value))))
            .filter(box => box[0] < box[2] && box[1] < box[3]);
    };
    // Tool slots in the Overlays row and any panel a tool has open there.
    const toolBoxes = () => control.slots().flatMap(slot => [slot, ...slot.querySelectorAll('[data-bpb-map-panel]:not([hidden])')]);
    const chromeBoxes = () => {
        const panel = control.element.querySelector('.bpb-layers-panel');
        return [...control.element.hidden ? [] : [control.trigger, ...(control.isOpen() && panel ? [panel] : []), ...toolBoxes()], ...doc.querySelectorAll('#bpb-terrain-toggle, .bpb-map-compass')]
            .map(node => node.getBoundingClientRect()).filter(box => box.width > 0 && box.height > 0);
    };
    // Every piece of extension chrome over the map, for the coordinate search.
    const searchOccluders = () => {
        if (control.element.hidden) return [];
        const box = stats.box();
        return [...chromeBoxes(), ...box?.width ? [box] : []];
    };
    const mapElement = () => (frameMode ? doc.getElementById('bpb-terrain-frame') : null) || binding?.frame || binding?.map.getContainer?.() || null;
    const readStats = (): MapStatsReading => {
        const slope = { source: slopeSource, enabled: isOn('slope'), opacity: state.slope.opacity, covered: coverage?.slope !== false, status: statuses.slope };
        // The settled view already carries the zoom while the first camera reading is on its way.
        if (frameMode) return { renderer: 'MapLibre · 3D', zoom: terrainStats ? terrainStats.camera + 1 : terrainView?.zoom ?? null,
            camera: terrainStats?.camera ?? null, pitch: terrainStats?.pitch ?? null, bearing: terrainStats?.bearing ?? null,
            width: terrainStats?.width ?? null, height: terrainStats?.height ?? null, slope };
        if (!binding) return { renderer: null, zoom: null, width: null, height: null, slope };
        const container = binding.map.getContainer(), size = { width: container.clientWidth, height: container.clientHeight };
        // Google and Bing cover the Leaflet map, so its zoom says nothing about them.
        if (basemapBlock && ['GG', 'BB'].includes(binding.win.maptype as string)) return { renderer: binding.win.maptype === 'GG' ? 'Google Maps' : 'Bing Maps', zoom: null, ...size, slope: null };
        const zoom = binding.map.getZoom();
        return { renderer: showsVectorBasemap(binding.map) ? 'Leaflet + MapLibre' : 'Leaflet', zoom: Number.isFinite(zoom) ? zoom : null, native: !!basemapBlock, ...size, slope: basemapBlock ? null : slope };
    };
    // The renderer's own controls, which only the document that draws them can measure.
    const rendererBoxes = (): StatsBox[] => {
        const target = mapElement();
        if (!target) return [];
        const outer = target.getBoundingClientRect();
        if (frameMode) return (terrainStats?.boxes ?? []).map(([left, top, right, bottom]) => ({ left: outer.left + left * outer.width, top: outer.top + top * outer.height,
            right: outer.left + right * outer.width, bottom: outer.top + bottom * outer.height }));
        if (!binding) return [];
        const { frame, map, win: owner } = binding, offset = frame ? { left: outer.left + frame.clientLeft, top: outer.top + frame.clientTop } : { left: 0, top: 0 };
        return [...map.getContainer().querySelectorAll('.leaflet-control, .bpb-vector-maptoolkit-logo:not([hidden])'), ...owner.document.querySelectorAll('#selboxdiv, #selmap')]
            .map(node => node.getBoundingClientRect()).filter(box => box.width > 0 && box.height > 0)
            .map(box => ({ left: box.left + offset.left, top: box.top + offset.top, right: box.right + offset.left, bottom: box.bottom + offset.top }));
    };
    const stats = createMapStats({ window: win, host: () => doc.body, read: readStats,
        area() {
            const target = mapElement(), box = target?.getBoundingClientRect();
            // Inside a frame's own border, where the map starts.
            return target && box && box.width > 0 && box.height > 0 ? { left: box.left + target.clientLeft, top: box.top + target.clientTop,
                right: box.right - (target.offsetWidth - target.clientWidth - target.clientLeft), bottom: box.bottom - (target.offsetHeight - target.clientHeight - target.clientTop) } : null;
        },
        obstacles: () => [...chromeBoxes(), ...rendererBoxes()],
        cover: () => locationMenu.element.hidden ? null : locationMenu.element.getBoundingClientRect(),
        watch(update) {
            if (frameMode) {
                terrain('stats', { enabled: true });
                return () => { terrainStats = null; terrain('stats', { enabled: false }); };
            }
            // A basemap swaps its layers without moving the map.
            const map = binding?.map, events = ['zoom', 'zoomend', 'moveend', 'resize', 'layeradd', 'layerremove'];
            for (const type of map ? events : []) map!.on(type, update);
            return () => { for (const type of map ? events : []) map!.off(type, update); };
        },
        focusMap: () => mapElement()?.focus({ preventScroll: true }),
        isMap: target => target === mapElement() || target.ownerDocument !== doc || !!binding?.map.getContainer().contains(target) });
    // Keys pressed on the map itself. A frame's empty page counts as its map.
    const escapeStats = (event: Event) => {
        const owner = binding?.win.document, target = event.target as Element | null;
        if (!binding || target !== owner?.body && target !== owner?.documentElement && !binding.map.getContainer().contains(target)) return;
        // Leaflet closes its own popup on this press.
        if (binding.map._popup?.options?.closeOnEscapeKey && binding.map.getContainer().querySelector('.leaflet-popup')) return;
        stats.escape(event as KeyboardEvent);
    };
    // 3D exits on Escape from anywhere on the page. With nothing focused, or
    // focus still on the 3D button, the first press belongs to Stats.
    const escapeTerrainStats = (event: KeyboardEvent) => {
        const target = event.target as Element | null;
        if (!frameMode || !locationMenu.element.hidden || target !== doc.body && target !== doc.documentElement && target?.id !== 'bpb-terrain-toggle') return;
        stats.escape(event);
    };
    doc.addEventListener('keydown', escapeTerrainStats, true);
    const nativeReveal = createSnotelMapReveal({ window: win, getMap: () => binding?.map, getOcclusions: revealOcclusions } as Parameters<typeof createSnotelMapReveal>[0]);
    const cancelReveal = () => { revealPending = false; nativeReveal.cancel(); };
    const navigationStarted = () => {
        if (!revealPending) return;
        cancelReveal(); requestId++; post({ type: 'cancel' });
    };
    const selectable = new Set<string>();
    let snowInfo: OverlayStatus = {};
    const statuses: Record<string, OverlayStatus> = {
        snow: { legend: SNOW_DEPTH_LEGEND },
        wildfire: { legend: WILDFIRE_LEGEND },
        avalanche: {}, // The forecast layer owns its own row.
        cell: {}, // The menu states its source, date and caveat.
        sentinel: { legend: 'Copernicus Sentinel-2 · Microsoft Planetary Computer. Scene clouds can obscure coverage.' },
        slope: { legend: SLOPE_LEGEND,
            legendEntries: SLOPE_BANDS.map(band => ({ label: band.to === 91 ? '≥45°' : `${band.from}–${band.to}°`, color: `rgb(${band.color.join(',')})` })) },
        land: publicLandInfo(null),
        strava: { legend: STRAVA_LEGEND, legendLinks: STRAVA_LINKS },
        snotel: { legend: 'NRCS active stations in the visible map. Station observations may differ from route conditions.' },
    };
    const post = (detail: { type: string; [field: string]: unknown }) => { if (detail.type !== 'handoffState' || handoffActive) win.postMessage({ __bpbMapLayers: true, dir: 'toCS', ...detail }, win.location.origin); };
    const terrain = (type: string, detail: Record<string, unknown> = {}) => win.postMessage({ __bpbTerrain: true, dir: 'toCS', type, ...detail }, win.location.origin);
    const snowCard = (detail: Record<string, unknown>) => win.postMessage({ __bpbPeakSnow: true, dir: 'toCS', ...detail }, win.location.origin);
    const snowMetadata = createSnowDepthMetadata({ fetchImpl: win.fetch.bind(win), onStatus: (info: OverlayStatus) => {
        snowInfo = info;
        if (info.metadataRetryAt! > Date.now()) {
            statuses.snow.retryAt = Math.max(statuses.snow.retryAt || 0, info.metadataRetryAt!);
            if (!frameMode) binding?.engine.set('snow', { ...state.snow, retryAt: statuses.snow.retryAt });
            relay();
        }
        paint();
    } });
    const summit = createMapSummit({ document: doc, href: win.location.href, fetchImpl: win.fetch.bind(win), onChange() { if (!disposed) forecasts.changed(); } });
    const forecasts = createForecastLayer({ document: doc, fetchImpl: win.fetch.bind(win), inspect: 'Right-click',
        read() {
            const { opacity } = state.avalanche;
            if (!active || !drawable() || !frameMode && !binding || !isOn('avalanche') || opacity <= 0 || coverage?.avalanche === false) return null;
            const bounds = stationView(), center = frameMode ? terrainView?.center : binding!.map.getCenter();
            const zoom = (frameMode ? terrainView?.zoom : binding!.map.getZoom()) ?? 0;
            return { opacity, area: bounds && center ? { center, bounds } : null, summit: summit.read(),
                outlineOnly: slopeOwnsFill(drawnState().slope, coverage?.slope, zoom) };
        },
        onChange() { if (!disposed) paint(); },
        onSettled(message) { if (!disposed) control.announce(message); },
        onCooldown() { if (!disposed) { relay(); post({ type: 'handoffState', snapshot: snapshot() }); } } });
    // 3D draws in its own frame. Boundaries cross to it only when they change.
    let sentShapes: readonly ForecastShape[] | null = null, sentView = '';
    const drawZones = (view: AvalancheView, shapes: readonly ForecastShape[]) => {
        if (!frameMode) { binding?.avalanche.update(view, shapes); return; }
        const key = JSON.stringify(view), fresh = view.visible && shapes !== sentShapes;
        if (!fresh && key === sentView) return;
        sentView = key; if (fresh) sentShapes = shapes;
        terrain('avalanche', { view, ...(fresh ? { shapes } : {}) });
    };
    const frameLifecycle = createMapFrameLifecycle({ document: doc, MutationObserver: win.MutationObserver, selector: FRAME_SELECTOR } as Parameters<typeof createMapFrameLifecycle>[0]);
    const theme = () => doc.documentElement.dataset.bpbTheme === 'dark' || doc.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    const paint = () => {
        const bounds = stationView();
        if (bounds) {
            const key = JSON.stringify(bounds);
            if (key !== landViewKey) { landViewKey = key; landInfo = publicLandInfo(bounds); }
            const info = landInfo;
            if (statuses.land.permission && !info!.guidanceKeys!.includes('bc')) statuses.land = { ...statuses.land, permission: false, pending: false, error: false, retry: false, message: '' };
            statuses.land = { ...statuses.land, ...info };
        }
        // A view or opacity change can replay the last tile error. While
        // access is still missing, keep the answer to the last prompt.
        for (const [id, answer] of Object.entries(accessAnswer)) if (statuses[id].permission && answer) statuses[id].message = answer;
        forecasts.draw(drawZones);
        control.render({ state, landTypes, carriers, stravaSports, layersOff, layersHeld: heldLayers(), development, avalanche: forecasts.lookup(),
            statuses: { ...statuses, avalanche: forecasts.status(), snow: { ...statuses.snow, ...snowInfo, pending: statuses.snow.pending === true || snowInfo.metadataPending === true, retry: true } } as unknown as Parameters<typeof control.render>[0]['statuses'], coverage: coverage!, theme: theme(), zoom: frameMode ? terrainView?.zoom : binding?.map.getZoom(),
            blocked: drawable() ? undefined : basemapBlock!, slopeSource, slopeSettingsUrl: mapSettingsUrl, slopeSettingsFailed });
        custom?.refresh(); position(); stats.update(); locationMenu.refreshStats();
    };
    const snapshot = () => ({ revision, state, landTypes, carriers, stravaSports, capture, menuOpen: control.isOpen(), landCooldowns: statuses.land.providerCooldowns, slopeCooldowns: statuses.slope.providerCooldowns, forecastCooldowns: forecasts.cooldowns(),
        cooldowns: Object.fromEntries(Schema.MAP_OVERLAY_IDS.map(id => [id, statuses[id]?.retryAt || 0])), ...custom?.snapshot() });
    // The switches decide what is drawn. The user's own choice waits for the read.
    const drawnState = () => ({ ...state, ...Object.fromEntries(heldLayers().map(id => [id, { ...state[id], enabled: false }])) });
    const relay = () => {
        if (relayFrame !== null) return;
        // Keep the parked bridge current too. Otherwise its loaded replay could
        // briefly reactivate an overlay the user turned off while in 2D.
        relayFrame = win.requestAnimationFrame(() => {
            relayFrame = null;
            // Every 3D settle lands here; an unchanged menu has nothing to tell the frame.
            const next = { ...snapshot(), state: drawnState() }, key = JSON.stringify(next);
            if (key !== relayed) { relayed = key; terrain('layers', { snapshot: next }); }
        });
    };
    const slopeBusy = () => ({ pending: false, error: true, retry: true, message: slopeSource ? slopeStatusText(slopeSource, 'busy') : '' });
    // Each provider keeps its own deadline. The shown one follows the source.
    const slopeLimit = (incoming: unknown) => {
        const providerCooldowns = mergeSlopeCooldowns(statuses.slope.providerCooldowns, incoming);
        statuses.slope = { ...statuses.slope, providerCooldowns, retryAt: slopeSource && providerCooldowns[slopeSource] || 0 };
        return statuses.slope.retryAt! > 0;
    };
    const setSlopeSource = (next: SlopeProvider | null, failed = false) => {
        if (next !== slopeSource) { slopeSource = next; revision++; }
        else if (next) return;
        statuses.slope = { ...statuses.slope, pending: false, partial: false, error: failed, retry: failed, message: failed ? SLOPE_SOURCE_FAILED : '' };
        if (slopeLimit({})) Object.assign(statuses.slope, slopeBusy());
    };
    const save = () => post({ type: 'save', preferences: { ...Object.fromEntries(Schema.MAP_OVERLAY_IDS.map(id => [id, state[id].opacity])), landTypes, carriers, stravaSports } });
    const stationView = () => {
        if (frameMode) return terrainView?.bounds;
        const bounds = binding?.map.getBounds();
        return bounds ? overlayBounds([bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()]) : null;
    };
    const reconcileCoverage = () => {
        coverage = mapOverlayCoverage(stationView());
        let changed = false;
        for (const id of Schema.MAP_OVERLAY_IDS) if (coverage?.[id] === false && state[id].enabled) {
            state[id].enabled = false; changed = true;
            if (id === 'snotel') {
                cancelReveal(); requestId++; post({ type: 'cancel' }); stations = [];
                nearbyPending = false; nearbyRequest++; snowCard({ type: 'cancel' });
                statuses.snotel = { ...statuses.snotel, pending: false, saved: false, overflow: false, count: 0 };
            }
        }
        if (changed) revision++;
    };
    const sendStations = (reveal = false) => {
        const shown = isOn('snotel') && active && drawable() ? stations : [];
        if (frameMode) terrain('snowStations', { snowStations: shown, reveal: reveal && shown.length > 0, occlusions: revealOcclusions(),
            conditions: shown.filter(station => selectable.has(station.id)).map(station => station.id) });
        else {
            binding?.engine.stations(shown, { selectable, onSelect: (stationId: string) => snowCard({ type: 'select', stationId }) } as Parameters<MapBinding['engine']['stations']>[1]);
            if (reveal && shown.length) nativeReveal.show(shown);
        }
    };
    const loadNearby = () => {
        if (!active || !drawable() || !isOn('snotel') || !snotelAllowed || !cardAvailable || nearbyPending || nearbyReady) return;
        nearbyPending = true; snowCard({ type: 'get', requestId: ++nearbyRequest });
    };
    const loadStations = () => {
        clearTimeout(stationTimer!); stationTimer = null;
        const bounds = stationView();
        if (!active || !drawable() || !isOn('snotel') || !snotelAllowed || !bounds || statuses.snotel.retryAt! > Date.now()) return;
        requestId++; post({ type: 'cancel' });
        loadNearby();
        statuses.snotel = { ...statuses.snotel, pending: true, error: false, retry: statuses.snotel.retry === true, message: 'Loading stations…' }; paint();
        post({ type: 'stations', requestId, bounds, reveal: revealPending });
    };
    const refresh = (event?: unknown) => {
        if (event && binding) binding.moving = false;
        if (event && revealPending) { cancelReveal(); requestId++; post({ type: 'cancel' }); }
        apply();
        if (!frameMode) binding?.sentinel.refresh();
        clearTimeout(stationTimer!); stationTimer = win.setTimeout(loadStations, 300);
    };
    const apply = (opacityId: string | null = null) => {
        // An opacity input does not change the viewport or station membership.
        // Keep it synchronous without revisiting unrelated providers/popups.
        if (!opacityId) reconcileCoverage();
        relay();
        if (!opacityId || opacityId === 'snow') snowMetadata.update(active && drawable() && isOn('snow') && state.snow.opacity > 0 && coverage?.snow !== false
            && ((frameMode ? terrainView?.zoom : binding?.map.getZoom()) ?? -Infinity) >= OVERLAY_MIN_ZOOM);
        if (!frameMode && active && binding) {
            // A blocked basemap keeps the user's choices but draws and fetches nothing.
            for (const id of opacityId === 'avalanche' ? [] : opacityId ? [opacityId] : ['sentinel', 'land', 'cell', 'snow', 'slope', 'strava', 'wildfire']) binding.engine.set(id, { ...state[id], enabled: isOn(id) && !basemapBlock, landTypes, carriers, stravaSports, retryAt: statuses[id].retryAt, providerCooldowns: statuses[id].providerCooldowns, slopeSource });
            if (!opacityId || opacityId === 'sentinel') {
                binding.sentinel.cooldown(statuses.sentinel.retryAt);
                if (isOn('sentinel') && state.sentinel.opacity > 0 && !basemapBlock) binding.sentinel.activate(capture);
                else binding.sentinel.deactivate();
            }
        }
        summit.update(forecasts.lookup() !== undefined); forecasts.update();
        if (!opacityId) sendStations();
        paint();
        post({ type: 'handoffState', snapshot: snapshot() });
    };
    const changed = (opacityId?: string) => { touched = true; revision++; apply(opacityId); };
    const control = createMapLayerControl({ document: doc,
        getFooterInset() {
            if (frameMode) return readAttributionInset(terrainView?.footer) * (doc.getElementById('bpb-terrain-frame')?.getBoundingClientRect().height || 0);
            const container = binding?.map.getContainer?.(), logo = container?.querySelector('.bpb-vector-maptoolkit-logo:not([hidden])');
            if (!logo) return 0;
            const bounds = container!.getBoundingClientRect(), footer = logo.getBoundingClientRect();
            const scale = binding!.frame && bounds.height > 0 ? binding!.frame.getBoundingClientRect().height / bounds.height : 1;
            return (bounds.bottom - footer.top + 8) * scale;
        },
        onToggle(id: string, enabled: boolean) {
            if (coverage?.[id] === false) { paint(); return; }
            state[id].enabled = enabled;
            if (id in accessAnswer) accessAnswer[id] = '';
            if (id === 'snotel') {
                cancelReveal(); revealPending = enabled && !(frameMode ? terrainMoving : binding?.moving);
                requestId++; post({ type: 'cancel' }); stations = [];
                statuses.snotel.saved = false; statuses.snotel.overflow = false; statuses.snotel.count = 0;
                if (!enabled) { nearbyPending = false; nearbyRequest++; snowCard({ type: 'cancel' }); statuses.snotel.pending = false; }
            }
            changed(); if (id === 'snotel' && enabled) loadStations();
        },
        onOpacity(id: string, opacity: number) { state[id].opacity = opacity; changed(id); }, onCommit: save,
        onLandTypes(value: string[]) {
            const selected = Schema.mapLandTypes(value);
            if (JSON.stringify(selected) === JSON.stringify(landTypes)) return;
            landTypes = selected; accessAnswer.land = '';
            statuses.land = { ...statuses.land, pending: false, error: false, retry: false, partial: false, permission: false, message: '', retryAt: 0 };
            changed('land'); save();
        },
        onStravaSports(value: string[]) {
            const selected = readStravaSports(value);
            if (JSON.stringify(selected) === JSON.stringify(stravaSports)) return;
            stravaSports = selected;
            // A limit or missing access holds for every sport. Other failures belong to the last choice.
            if (!statuses.strava.permission && !statuses.strava.stravaPage && (statuses.strava.retryAt || 0) <= Date.now()) {
                statuses.strava = { ...statuses.strava, pending: false, error: false, retry: false, partial: false, message: '', failedSports: [] };
            }
            changed('strava'); save();
        },
        onCarriers(value: string[]) {
            const selected = Schema.mapCarriers(value);
            if (JSON.stringify(selected) === JSON.stringify(carriers)) return;
            carriers = selected;
            // The carriers share one host, so a deadline outlives the choice.
            if (!(statuses.cell.retryAt! > Date.now())) statuses.cell = {};
            changed('cell'); save();
        },
        onCapture(value: string) {
            if (coverage?.sentinel === false) return;
            if (frameMode) terrain('layerAction', { action: 'capture', id: 'sentinel', capture: value });
            else binding?.sentinel.select(value);
        },
        onRetry(id: string) {
            if (id === 'strava' && statuses.strava.stravaPage) openStravaHeatmap(win); else retry(id);
        },
        onOpen() { slopeSettingsFailed = false; relay(); },
    });
    function retry(id: string) {
        if (coverage?.[id] === false || !isOn(id)) return;
        if (id === 'snow') snowMetadata.retry();
        if (id === 'slope' && !slopeSource) {
            statuses.slope = { ...statuses.slope, pending: true, error: false, message: 'Reading your slope source…' };
            paint(); post({ type: 'slopeSource' });
            if (frameMode) terrain('layerAction', { action: 'retry', id });
            return;
        }
        if (id === 'avalanche') forecasts.retry();
        else if (id === 'snotel') loadStations();
        else if (frameMode) {
            statuses[id] = { ...statuses[id], pending: true, error: false, retry: true,
                message: id === 'wildfire' ? 'Loading fire reports…' : id === 'sentinel' ? 'Finding captures…' : rasterLoadingText(id, slopeSource) };
            paint(); terrain('layerAction', { action: 'retry', id });
        }
        else if (id === 'sentinel') binding?.sentinel.retry();
        else { statuses[id] = { ...statuses[id], pending: true, error: false, permission: false, retry: true,
            message: id === 'wildfire' ? 'Loading fire reports…' : rasterLoadingText(id, slopeSource) }; binding?.engine.retry(id); paint(); }
    }
    // Strava lets tiles through once its own page has been opened, in any tab.
    // Coming back is the moment to look again; nothing polls while it is away.
    const pageReturn = watchPageReturn(win, () => {
        const status = statuses.strava, zoom = frameMode ? terrainView?.zoom : binding?.map.getZoom();
        if (active && status.stravaPage && !status.pending && (status.retryAt || 0) <= Date.now() && state.strava.opacity > 0
            && drawable() && zoom !== undefined && !mapLayerNeedsZoom('strava', zoom)) retry('strava');
    }, STRAVA_RETURN_GAP_MS);
    custom = createCustomOverlayControl({ win, list: control.list, onChange: () => { revision++; if (binding) stackLeafletPanes(binding.map, overlayOrder()); relay(); post({ type: 'handoffState', snapshot: snapshot() }); },
        readView: () => frameMode && terrainView ? terrainView
            : binding ? { center: binding.map.getCenter(), zoom: binding.map.getZoom() } : null });
    const activateMap = () => win.dispatchEvent(new win.CustomEvent('bpb-map-owner', { detail: { mapId: custom.mapId } }));
    const activeMap = (event: Event) => { handoffActive = (event as CustomEvent).detail?.mapId === custom!.mapId; if (handoffActive) post({ type: 'handoffState', snapshot: snapshot() }); };
    control.element.addEventListener('pointerdown', activateMap); control.element.addEventListener('focusin', activateMap);
    win.addEventListener('bpb-map-owner', activeMap);
    control.element.hidden = true; doc.body.append(control.element);
    // Coordinate search exists only on a Peak page whose map is this peak's.
    // Its view mounts into the slot from the isolated world.
    const peakContext = !fixedMap && !secondary && /\/peak\.aspx$/i.test(win.location.pathname) ? readPeakMapContext(doc, win.location.href) : null;
    const search = peakContext ? (() => {
        const slot = control.slot('coordinate-search');
        slot.dataset.bpbSummitLat = String(peakContext.lat); slot.dataset.bpbSummitLon = String(peakContext.lon);
        return createMapSearchTarget({ win, slot, menu: locationMenu, occluders: searchOccluders, terrain });
    })() : null;
    // A press on the map itself closes open map tool panels.
    const mapTouched = () => doc.dispatchEvent(new win.CustomEvent('bpb-map-panel-open', { detail: 'map' }));
    const position = () => { positionControl(); stats.place(); };
    const positionControl = () => {
        // A visible control could mark defaults as user-owned before the
        // isolated bridge delivers saved opacity. Its absolute overlay occupies
        // no native layout space while the initial read is pending.
        if (!preferencesReady) { control.element.hidden = true; return; }
        const target = mapElement();
        if (!target) { control.element.hidden = true; return; }
        const rect = target.getBoundingClientRect();
        control.position(rect);
    };
    const unbind = (to3D = false) => {
        nativeReveal.cancel(); custom?.suspend();
        // Detach first: disposing reports cancelled tiles, and the repaint that
        // follows must not measure a map Peakbagger has already removed.
        const current = binding;
        if (!current) return;
        binding = null; basemapBlock = null; custom?.hold(false); stats.rebind();
        current.map.off('moveend', refresh);
        current.map.off('movestart', current.moveStarted);
        current.map.off('unload', current.unloaded);
        current.win.removeEventListener('bpb-map-removed', current.removed); current.win.removeEventListener(VECTOR_FOOTER_EVENT, position);
        current.win.removeEventListener('change', current.nativeChange, true);
        current.nativeObserver?.disconnect(); current.win.clearTimeout(current.basemapTimer);
        current.map.getContainer().removeEventListener('pointerdown', activateMap);
        current.map.getContainer().removeEventListener('pointerdown', mapTouched);
        current.map.getContainer().removeEventListener('keydown', escapeStats);
        if (current.frame) current.win.document.removeEventListener('keydown', escapeStats);
        search?.detach();
        current.unbindLocation();
        current.observer?.disconnect(); current.sentinel.dispose(); current.engine.dispose(); current.avalanche.dispose();
        if (current.map.__bpbOverlayOwner === win) delete current.map.__bpbOverlayOwner;
        if (!to3D) forecasts.suspend(); // the next map reuses a recent answer
    };
    const reconcileBasemap = () => {
        if (!binding || frameMode) return;
        const next = readBasemapBlock(binding.win, binding.map);
        // Google and Bing block overlays alike, but Stats names which one is showing.
        if (next === basemapBlock) { stats.update(); return; }
        basemapBlock = next;
        custom?.hold(!!next);
        if (next) search?.detach();
        else { custom?.bind(binding.win, binding.map); if (binding.searchBinding) search?.attach(binding.searchBinding); }
        // Nothing the user chose changed: the overlays resume by themselves.
        apply(); if (!next) refresh();
    };
    const bind = () => {
        if (!active || disposed || frameMode) return false;
        const frame = frameLifecycle.current();
        const candidates: { win: MapOwnerWindow; frame: HTMLIFrameElement | null }[] = [];
        try { if (!fixedMap && frame?.contentWindow) candidates.push({ win: frame.contentWindow as MapOwnerWindow, frame: frame as HTMLIFrameElement }); } catch { /* Wait for replacement. */ }
        candidates.push({ win, frame: null });
        for (const candidate of candidates) {
            try {
                const owner = candidate.win, map = (fixedMap ? [fixedMap] : [owner.mapsPlaceholder, owner.map, ...owner[Symbol.for('bpb.leafletMaps')] || []]).find(item => !item?.__bpbOverlayRemoved && (item as { getBounds?: unknown } | undefined)?.getBounds && (item as { eachLayer?: unknown } | undefined)?.eachLayer && (item as { on?: unknown } | undefined)?.on && (item as { off?: unknown } | undefined)?.off && (!item!.__bpbOverlayOwner || item!.__bpbOverlayOwner === win || candidate.frame));
                if (!map || !owner.L?.GridLayer || !owner.L?.marker) continue;
                if (binding?.map === map && binding.win.document === owner.document) { position(); return true; }
                const claim = map.__bpbOverlayOwner;
                if (claim && claim !== win) {
                    if (candidate.frame && claim === candidate.win) candidate.win.dispatchEvent(new candidate.win.CustomEvent('bpb-overlay-yield', { detail: { map } }));
                    else continue;
                }
                unbind(); map.__bpbOverlayOwner = win;
                const engine = createLeafletOverlays({ win: owner, bridgeWindow: win, map, slopeSource, overlayOrder, onWildfireStatus(status: OverlayStatus) {
                    if (!active || frameMode) return;
                    const previous = statuses.wildfire.retryAt || 0;
                    statuses.wildfire = { ...statuses.wildfire, ...status, retryAt: Math.max(previous, status.retryAt || 0) };
                    paint();
                    if (status.retryAt! > Date.now() && status.retryAt !== previous) { relay(); post({ type: 'handoffState', snapshot: snapshot() }); }
                }, onError(id: string, error: { code?: string; retryAt?: number; slopeSource?: SlopeProvider } | null | undefined) {
                    if (id === 'sentinel') binding?.sentinel.tileError(error);
                    else if (id === 'land' || ['cell', 'strava'].includes(id) && error?.code !== 'rate-limit') return; // Complete outcomes supply this feedback below.
                    else if (id === 'slope') {
                        const previous = JSON.stringify(statuses.slope.providerCooldowns);
                        const limited = slopeLimit(error?.slopeSource ? { [error.slopeSource]: error.retryAt } : {});
                        // A late limit from the previous source is kept for its
                        // return and says nothing about this shading.
                        if (!error?.slopeSource || error.slopeSource === slopeSource) Object.assign(statuses.slope, limited ? slopeBusy()
                            : { pending: false, error: true, retry: true, message: slopeSource ? slopeStatusText(slopeSource, 'failed') : '' });
                        paint();
                        if (previous !== JSON.stringify(statuses.slope.providerCooldowns)) { relay(); post({ type: 'handoffState', snapshot: snapshot() }); }
                    }
                    else { statuses[id] = { ...statuses[id], pending: false, error: true, retry: true, stravaPage: false, permission: error?.code === 'bc-permission-required', retryAt: Math.max(statuses[id].retryAt || 0, error?.retryAt || 0),
                        message: error?.code === 'bc-permission-required' ? 'Allow BC parcel maps.' : 'Some map tiles are unavailable. Retry.' }; paint();
                    if ((error?.retryAt ?? 0) > Date.now()) { relay(); post({ type: 'handoffState', snapshot: snapshot() }); } }
                }, onActivity(id: string, activity: Parameters<typeof offersRetry>[0]) {
                    if (!active || frameMode || !isOn(id) || state[id].opacity === 0) return;
                    if (id === 'sentinel') binding?.sentinel.tileActivity(activity);
                    else {
                        // Removing a held layer reports it idle. That must not lift a limit.
                        if (['slope', 'snow', 'cell', 'strava'].includes(id) && statuses[id].retryAt! > Date.now()) {
                            const { failedSports, pending, complete } = activity as { failedSports?: string[]; pending?: boolean; complete?: boolean };
                            // What is missing can change meanwhile, and decides what is said once the limit ends.
                            if (failedSports) {
                                statuses[id] = { ...statuses[id], failedSports, ...(pending ? {} : { error: !complete, retry: !complete, message: complete ? '' : 'Some map tiles are unavailable. Retry.' }) };
                                paint();
                            }
                            return;
                        }
                        const previous = JSON.stringify(statuses.land.providerCooldowns);
                        statuses[id] = { ...statuses[id], ...rasterTileStatus(id, activity, slopeSource), ...(id === 'slope' ? { retryAt: statuses.slope.retryAt } : {}),
                            retry: offersRetry(activity, statuses[id].retry), stravaPage: needsStravaPage(activity, statuses[id].stravaPage) };
                        paint();
                        if (id === 'land' && previous !== JSON.stringify(statuses.land.providerCooldowns)) { relay(); post({ type: 'handoffState', snapshot: snapshot() }); }
                    }
                } } as unknown as Parameters<typeof createLeafletOverlays>[0]);
                const sentinel = createSentinelSession({ readView: () => ({ bounds: map.getBounds(), zoom: map.getZoom() }), fetchImpl: owner.fetch.bind(owner),
                    replaceScenes: (scenes: unknown) => engine.scenes(scenes, state.sentinel.opacity), clearScenes: () => engine.clearSentinel(),
                    retryTiles: () => engine.retry('sentinel'),
                    onStatus: (status: OverlayStatus) => {
                        const previous = statuses.sentinel.retryAt;
                        statuses.sentinel = { ...statuses.sentinel, ...status, retryAt: Math.max(previous || 0, status.retryAt || 0) }; paint(); if (!status.pending && status.message) control.announce(status.message);
                        if (status.retryAt! > Date.now() && status.retryAt !== previous) { relay(); post({ type: 'handoffState', snapshot: snapshot() }); }
                    },
                    onCapture: (target: unknown) => { capture = target; revision++; relay(); post({ type: 'handoffState', snapshot: snapshot() }); },
                } as unknown as Parameters<typeof createSentinelSession>[0]);
                const avalanche = createLeafletAvalanche({ L: owner.L as unknown as AvalancheLeaflet, map: map as unknown as AvalancheMap, overlayOrder });
                const unbindLocation = bindMapLocationMenu({ ownerWindow: owner, map, frame: candidate.frame, menu: locationMenu });
                const moveStarted = () => { if (binding?.map === map) binding.moving = true; custom?.cancelTasks(); navigationStarted(); };
                const unloaded = () => { map.__bpbOverlayRemoved = true; if (secondary) lifecycle.dispose(); else { unbind(); control.element.hidden = true; start(); } };
                // Peakbagger's regional basemaps replace the map after `off()`
                // has stripped its 'unload' listeners; discovery still reports it.
                const removed = (event: Event) => { if ((event as CustomEvent).detail?.map === map) unloaded(); };
                // Leave the inline MapChange one task to finish its switch.
                const basemapChanged = () => {
                    if (binding?.map !== map) return;
                    owner.clearTimeout(binding.basemapTimer); binding.basemapTimer = owner.setTimeout(reconcileBasemap, 0);
                };
                // Capture on the window: vector-map stops the picker's own listeners.
                const nativeChange = (event: Event) => { if ((event.target as Element | null)?.id === 'selmap') basemapChanged(); };
                const searchBinding = { map, L: owner.L, frame: candidate.frame } as unknown as SearchBinding;
                binding = { ...candidate, map, engine, avalanche, sentinel, unbindLocation, moveStarted, unloaded, removed, nativeChange, searchBinding, moving: false };
                // The open menu ends above the provider logo, which arrives with its map.
                owner.addEventListener(VECTOR_FOOTER_EVENT, position);
                owner.addEventListener('bpb-map-removed', removed); owner.addEventListener('change', nativeChange, true);
                // MapChange restacks #map, #gmap and #bmap whenever Google or Bing
                // takes over or hands back, including calls no picker event announces.
                if (owner.MutationObserver) {
                    binding.nativeObserver = new owner.MutationObserver(basemapChanged);
                    for (const id of ['map', 'gmap', 'bmap']) {
                        const element = owner.document.getElementById(id);
                        if (element) binding.nativeObserver.observe(element, { attributes: true, attributeFilter: ['style'] });
                    }
                }
                // A replacement map in this container belongs to this owner, not to a
                // second control: claim the container before discovery reports it.
                if (!secondary) map.getContainer().__bpbOverlayContainer = win;
                basemapBlock = readBasemapBlock(owner, map);
                map.on('movestart', moveStarted);
                map.on('moveend', refresh);
                map.on('unload', unloaded); map.getContainer().addEventListener('pointerdown', activateMap);
                map.getContainer().addEventListener('pointerdown', mapTouched);
                map.getContainer().addEventListener('keydown', escapeStats);
                if (candidate.frame) owner.document.addEventListener('keydown', escapeStats);
                if (!basemapBlock) search?.attach(searchBinding);
                if (win.ResizeObserver) {
                    const observer = new win.ResizeObserver(position); binding.observer = observer;
                    // Expanding preceding content can move a same-size map.
                    // Keep body-mounted controls anchored through those reflows.
                    for (let target: Element | null = candidate.frame || map.getContainer(); target; target = target.parentElement) observer.observe(target);
                }
                custom?.mode(false); custom?.hold(!!basemapBlock); custom?.bind(owner, map); apply(); refresh(); stats.rebind(); return true;
            } catch (error) { console.warn('Better Peakbagger: map layers could not bind', error); unbind(); }
        }
        if (binding && (!binding.frame?.isConnected || binding.win.document !== binding.map.getContainer()?.ownerDocument)) unbind();
        return false;
    };
    const stopPolling = () => { clearInterval(polling!); polling = null; };
    const start = () => {
        stopPolling(); if (!active || disposed || frameMode || bind()) return;
        const began = Date.now(); polling = win.setInterval(() => { if (bind() || Date.now() - began >= 30000) stopPolling(); }, 250);
    };
    const handle = (event: MessageEvent) => {
        const data = event.data;
        if (event.source !== win || event.origin !== win.location.origin || !data || !active) return;
        if (data.__bpbMapLocation === true) {
            if (data.type === 'dismiss') { locationMenu.close(); mapTouched(); }
            else if (data.type === 'context' && data.map === 'terrain' && frameMode) {
                // A search's own reading returns Escape to the search trigger,
                // and opens only while the pin is on screen.
                const fromSearch = data.source === 'search';
                if (fromSearch && (!search || data.x < 0 || data.y < 0 || data.x > win.innerWidth || data.y > win.innerHeight)) return;
                locationMenu.show(data, doc.getElementById('bpb-terrain-frame')!, fromSearch ? search!.returnFocus() : null);
            }
            return;
        }
        if (data.__bpbPeakSnow === true && data.dir === 'toPage') {
            if (data.type === 'availability') {
                cardAvailable = data.enabled === true;
                if (!cardAvailable) { selectable.clear(); nearbyReady = nearbyPending = false; nearbyRequest++; sendStations(); }
                else loadNearby();
            }
            if (data.type === 'stations' && data.requestId === nearbyRequest && cardAvailable && state.snotel.enabled && snotelAllowed) {
                nearbyPending = false; selectable.clear();
                const nearby = data.error === true ? null : readSnotelMapStations(data.stations);
                nearbyReady = nearby !== null;
                for (const station of nearby || []) selectable.add(station.id);
                sendStations();
            }
        }
        if (data.__bpbMapLayers === true && data.dir === 'toPage') {
            const accessId = data.type === 'bcPermission' ? 'land' : data.type === 'stravaPermission' ? 'strava' : null;
            if (accessId) {
                const status = statuses[accessId], name = accessId === 'land' ? 'BC' : 'Strava';
                status.pending = data.pending === true; accessAnswer[accessId] = '';
                if (!status.pending) {
                    status.permission = status.error = status.retry = data.ok !== true;
                    status.message = accessAnswer[accessId] = data.ok ? '' : data.setup === true ? `Allow ${name} maps in opened tab.` : `${name} access not granted.`;
                    if (data.ok && isOn(accessId)) {
                        if (frameMode) terrain('layerAction', { action: 'granted', id: accessId }); else binding?.engine.retry(accessId);
                    }
                }
                paint(); return;
            }
            if (data.type === 'handoff') {
                const next = readLayerSnapshot(data.snapshot);
                if (next) forecasts.adopt(next.forecastCooldowns);
                if (next && touched) {
                    // Keep local choices, but a late Full Screen handoff can
                    // still carry a longer provider deadline for a mounted grid.
                    const previous = statuses.slope.retryAt || 0;
                    if (slopeLimit(next.slopeCooldowns) && statuses.slope.retryAt! > previous) Object.assign(statuses.slope, slopeBusy());
                    apply('slope');
                } else if (next) {
                    statuses.land.providerCooldowns = mergeLandCooldowns(statuses.land.providerCooldowns, next.landCooldowns);
                    custom?.adopt(next.custom); Object.assign(state, next.state); capture = next.capture; landTypes = next.landTypes; carriers = next.carriers; stravaSports = next.stravaSports;
                    if (switchesRead) for (const id of layersOff) state[id].enabled = false;
                    if (slopeLimit(next.slopeCooldowns)) Object.assign(statuses.slope, slopeBusy());
                    for (const id of Schema.MAP_OVERLAY_IDS) if (id !== 'slope' && next.cooldowns[id] > Date.now()) statuses[id] = { ...statuses[id], retryAt: Math.max(statuses[id].retryAt || 0, next.cooldowns[id]), error: true, retry: true, message: 'Map service is busy. Try again later.' };
                    changed(); loadStations();
                }
            } else if (data.type === 'mapSettings') {
                slopeSettingsFailed = data.ok !== true; paint();
                if (slopeSettingsFailed) control.announce(SLOPE_SETTINGS_FAILED);
            } else if (data.type === 'preferences') {
                locationMenu.setUnits({ units: data.units, elevationUnits: data.elevationUnits });
                preferencesReady = true;
                try {
                    const url = new URL(String(data.mapSettingsUrl ?? ''));
                    if (['chrome-extension:', 'moz-extension:'].includes(url.protocol) && url.pathname === '/options/options.html') mapSettingsUrl = url.href;
                } catch { /* The isolated bridge owns the destination either way. */ }
                // Never a session choice: every map follows the saved source.
                setSlopeSource(Schema.slopeSource(data.slopeSource), data.slopeSourceFailed === true);
                if (!touched) { const preferences = Schema.mapOverlayPreferences(data.preferences) as unknown as Record<string, number> & { landTypes: string[]; carriers: string[]; stravaSports: string[] }; for (const id of Schema.MAP_OVERLAY_IDS) state[id].opacity = preferences[id]; landTypes = preferences.landTypes; carriers = preferences.carriers; stravaSports = preferences.stravaSports; }
                const off = Array.isArray(data.layersOff) ? data.layersOff : EXPERIMENTAL_LAYER_IDS;
                layersOff = EXPERIMENTAL_LAYER_IDS.filter(id => off.includes(id)); switchesRead = true; development = data.development === true;
                for (const id of layersOff) {
                    state[id].enabled = false; if (id in accessAnswer) accessAnswer[id] = '';
                    statuses[id] = { ...statuses[id], pending: false, error: false, retry: false, permission: false, stravaPage: false, message: '' };
                }
                const wasAllowed = snotelAllowed; snotelAllowed = data.snotel === true;
                statuses.snotel.unavailable = !snotelAllowed;
                if (!snotelAllowed) statuses.snotel.message = 'Turn on SNOTEL snow observations in Settings.';
                else if (!wasAllowed) statuses.snotel.message = '';
                if (!snotelAllowed) { cancelReveal(); state.snotel.enabled = false; stations = []; requestId++; }
                apply(); if (!wasAllowed && state.snotel.enabled) loadStations();
            } else if (data.type === 'stations' && data.requestId === requestId && state.snotel.enabled && snotelAllowed) {
                const next = readSnotelMapStations(data.stations);
                let reveal = false;
                if (data.error === true || !next) {
                    const visible = viewportStations(stations, stationView());
                    statuses.snotel = { ...statuses.snotel, pending: false, error: true, retry: true, saved: visible.length > 0, overflow: false, count: visible.length,
                        message: visible.length ? 'Showing loaded locations.' : 'Couldn’t load station locations. Try again.',
                        retryAt: Math.max(statuses.snotel.retryAt || 0, Number.isFinite(data.retryAt) ? data.retryAt : 0) };
                }
                else {
                    stations = next; reveal = revealPending; revealPending = false;
                    statuses.snotel = { ...statuses.snotel, pending: false, error: false, retry: false, saved: false, overflow: data.overflow === true, count: next.length,
                        message: data.overflow === true ? 'More than 50 stations. Zoom in.'
                            : data.nearby === true ? next.length ? `${next.length} nearby stations.` : 'No SNOTEL stations within 50 km.'
                                : next.length ? `${next.length} stations in view.` : 'No SNOTEL stations in view.' };
                }
                sendStations(reveal); paint();
                control.announce(statuses.snotel.message!);
                if (statuses.snotel.retryAt! > Date.now()) { relay(); post({ type: 'handoffState', snapshot: snapshot() }); }
            }
        }
        if (data.__bpbTerrain !== true || secondary) return;
        if (data.dir === 'toPage' && data.type === 'customTaskReply') { custom?.taskReply(data); return; }
        if (data.dir === 'toPage' && data.type === 'customLayerStatus') { custom?.status(data.id, data.status); return; }
        if (data.dir === 'toCS' && data.type === 'init') {
            // The native map stays up, overlays included, until 3D covers it.
            locationMenu.close(); terrainLaunching = true;
        } else if (data.dir === 'toCS' && data.type === 'destroy') {
            terrainLaunching = false;
        } else if (data.dir === 'toPage' && data.type === 'loaded') {
            // A 'loaded' already queued when the user cancels can arrive after destroy.
            if (!terrainLaunching) return;
            terrainLaunching = false;
            stopPolling();
            custom?.mode(true);
            // Recreate the native adapter only when returning to 2D.
            unbind(true);
            requestId++; post({ type: 'cancel' });
            sentShapes = null; sentView = '';
            frameMode = true; terrainMoving = false; terrainStats = null; revision++; apply(); loadStations(); search?.setTerrainReady(true); stats.rebind();
        } else if (data.dir === 'toPage' && ['destroyed', 'error'].includes(data.type)) {
            custom?.mode(false); frameMode = terrainMoving = false; terrainView = null; search?.setTerrainReady(false); stats.rebind(); revision++; start(); apply(); refresh();
        } else if (data.dir === 'toPage' && data.type === 'stats' && frameMode) {
            // Numbers for the open panel only. Nothing here may reach layerView's
            // work, which visits every overlay and looks up stations.
            const next = readTerrainStats(data);
            if (!next || !stats.isOpen()) return;
            terrainStats = next.boxes ? next : { ...next, boxes: terrainStats?.boxes };
            stats.update(); if (next.boxes) stats.place();
        } else if (data.dir === 'toPage' && data.type === 'statsClose' && frameMode) {
            stats.close();
        } else if (data.dir === 'toPage' && data.type === 'layerMoveStart' && frameMode) {
            terrainMoving = true; navigationStarted();
        } else if (data.dir === 'toPage' && data.type === 'layerStatus' && frameMode) {
            const status = readLayerStatus(data);
            const slope = status?.id === 'slope' ? acceptSlopeStatus(statuses.slope.providerCooldowns, status, slopeSource) : undefined;
            if (status && status.revision === revision && slope !== null) {
                const previous = statuses[status.id].retryAt, previousLand = JSON.stringify(statuses.land.providerCooldowns);
                // Until a new 3D view has searched, it has no capture list. Keep showing
                // the choice it was sent; only that and Latest can still be picked.
                const known = statuses.sentinel, chosen = capture && known.capture || 'latest';
                const captures = status.id === 'sentinel' && !status.captures && Array.isArray(known.captures)
                    ? { capture: chosen, captures: known.captures.filter(({ id }: { id: string }) => id === 'latest' || id === chosen) } : {};
                statuses[status.id] = { ...statuses[status.id], ...status, ...captures,
                    retryAt: status.id === 'land' ? status.retryAt : Math.max(previous || 0, status.retryAt),
                    providerCooldowns: mergeLandCooldowns(statuses[status.id].providerCooldowns, status.providerCooldowns), ...slope };
                paint(); if (!status.pending && status.message) control.announce(statuses[status.id].message ?? '');
                if (status.retryAt > Date.now() && previous !== status.retryAt || status.id === 'land' && previousLand !== JSON.stringify(statuses.land.providerCooldowns)) { relay(); post({ type: 'handoffState', snapshot: snapshot() }); }
            }
        } else if (data.dir === 'toPage' && data.type === 'layerCapture' && frameMode) {
            // This acknowledges a choice the frame already applied. Advancing
            // the revision here would discard its immediately-following status.
            capture = sentinelTarget(data.target); relay(); post({ type: 'handoffState', snapshot: snapshot() });
        } else if (data.dir === 'toPage' && data.type === 'layerView' && frameMode) {
            terrainMoving = false;
            const bounds = overlayBounds(data.bounds);
            if (bounds) {
                if (revealPending && terrainView && bounds.some((value, i) => Math.abs(value - terrainView!.bounds[i]) > 1e-7)) {
                    cancelReveal(); requestId++; post({ type: 'cancel' });
                }
                terrainView = { bounds, zoom: data.zoom, center: readMapCenter(data.center) ?? { lat: (bounds[1] + bounds[3]) / 2, lng: (bounds[0] + bounds[2]) / 2 }, footer: readAttributionInset(data.footer) }; apply(); clearTimeout(stationTimer!); stationTimer = win.setTimeout(loadStations, 300);
            }
        }
    };
    win.addEventListener('message', handle);
    // Scrolling inside Stats moves nothing it is placed against.
    const scrolled = (event: Event) => { if (!event.target || !stats.element.contains(event.target as Node)) position(); };
    win.addEventListener('scroll', scrolled, { passive: true, capture: true }); win.addEventListener('resize', position);
    // Overlays opens, closes and grows over the map without repainting its layers.
    const layersPanel = control.element.querySelector('.bpb-layers-panel');
    const panelObserver = win.ResizeObserver && layersPanel ? new win.ResizeObserver(() => stats.place()) : null; panelObserver?.observe(layersPanel!);
    const themeObserver = new win.MutationObserver(paint); themeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-bpb-theme', 'data-theme'] });
    frameLifecycle.subscribe(start); frameLifecycle.start(); start(); post({ type: 'preferences' }); snowCard({ type: 'availability' });
    const lifecycle = createPageLifecycle({ ownerWindow: win,
        // Settings may change while this page is cached. Draw nothing until the
        // bridge has read the source again.
        onSuspend() { active = switchesRead = false; relayed = ''; summit.cancel(); forecasts.suspend(); setSlopeSource(null); snowMetadata.update(false); locationMenu.close(); cancelReveal(); stopPolling(); clearTimeout(stationTimer!); post({ type: 'cancel' }); unbind(); },
        onResume() {
            active = true; start();
            // A restored 3D frame repaints its last zones; send what holds now.
            if (frameMode) paint();
            post({ type: 'preferences' });
        },
        onDispose() { disposed = true; active = false; pageReturn.dispose(); summit.cancel(); forecasts.dispose(); snowMetadata.dispose(); releaseContainer(); stopPolling(); clearTimeout(stationTimer!); if (relayFrame !== null) win.cancelAnimationFrame(relayFrame);
            post({ type: 'cancel' }); unbind(); frameLifecycle.dispose(); themeObserver.disconnect(); custom?.dispose(); search?.dispose(); control.dispose(); locationMenu.dispose(); stats.dispose();
            win.removeEventListener('message', handle); win.removeEventListener('scroll', scrolled, true); doc.removeEventListener('keydown', escapeTerrainStats, true); panelObserver?.disconnect(); win.removeEventListener('resize', position); win.removeEventListener('bpb-overlay-yield', yieldMap); win.removeEventListener('bpb-map-owner', activeMap); },
    });
    function releaseContainer() {
        const container = binding?.map.getContainer?.();
        if (container?.__bpbOverlayContainer === win) delete container.__bpbOverlayContainer;
    }
    const yieldMap = (event: Event) => { if ((event as CustomEvent).detail?.map === binding?.map) lifecycle.dispose(); };
    win.addEventListener('bpb-overlay-yield', yieldMap);
    return { dispose: () => lifecycle.dispose() };
}
if (typeof window !== 'undefined') {
    installMapLayers();
    const extra = new WeakSet<LayerMap>();
    const page = window as MapOwnerWindow;
    const attach = (map?: LayerMap | null) => {
        // A map replacing one in a container an owner already controls is that owner's.
        if (!map?.getContainer || map.__bpbOverlayOwner || map.getContainer().__bpbOverlayContainer || extra.has(map)) return;
        extra.add(map); installMapLayers(page, { fixedMap: map, secondary: true });
    };
    for (const map of [page.mapsPlaceholder, page.map, ...page[Symbol.for('bpb.leafletMaps')] || []]) attach(map);
    window.addEventListener('bpb-map-ready', event => attach((event as CustomEvent).detail?.map));
}
