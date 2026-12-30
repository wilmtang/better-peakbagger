// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — the extension's route overlay on Peakbagger's MasterMap
// frame. Extracted from src/gpx/gpx-analyzer.ts.
//
// Everything here reaches into a same-origin frame the extension does not own,
// so every path fails closed: if Peakbagger renames its globals, replaces the
// frame, or restricts access, the native map is left exactly as it was. Per
// AGENTS.md the overlay must not mutate Peakbagger's own layers and must stay
// behind its native route and markers.
//
// Runs in the page's MAIN world, so the analyzer supplies its settings access
// and the shared route-style resolver.

import type { MapFrameLifecycle } from './map-frame-lifecycle.ts';
import type { ActiveBasemap, BasemapDrape, LeafletMapWindow, LeafletTileLayer, terrainBasemap as TerrainBasemapModule } from '../terrain/terrain-basemap.ts';

export type RoutePoint = readonly number[] | { lat: number; lng: number };
export type RouteSegment = readonly RoutePoint[];

export interface RouteStyle {
    color: string;
    width: number;
    casingColor: string;
    casingWidth: number;
}

interface OverlayLayer {
    _map?: OverlayMap | null;
    remove?(): unknown;
    addTo(map: OverlayMap): OverlayLayer;
    bringToBack?(): unknown;
}

interface OverlayMap {
    removeLayer?(layer: OverlayLayer): unknown;
    _layers?: Record<string, LeafletTileLayer | null | undefined>;
    hasLayer?(layer: LeafletTileLayer): boolean;
}

interface OverlayPolylineOptions {
    color: string;
    weight: number;
    opacity: number;
    interactive: boolean;
    lineCap: 'butt' | 'round' | 'square';
    lineJoin: 'miter' | 'round' | 'bevel';
    className: string;
}

interface OverlayLeaflet {
    Browser?: { retina?: boolean };
    polyline?(latlngs: RouteSegment | readonly RouteSegment[], options?: OverlayPolylineOptions): OverlayLayer;
}

type OverlayFrameWindow = Window & LeafletMapWindow & {
    mapsPlaceholder?: OverlayMap;
    L?: OverlayLeaflet;
};

export interface MapOverlayOptions<TSettings> {
    frameLifecycle?: Pick<MapFrameLifecycle, 'current'> | null;
    getSettings(): TSettings;
    getRouteSegments(): readonly RouteSegment[];
    routeStyleFor(settings: TSettings): RouteStyle;
    terrainBasemap?: Pick<typeof TerrainBasemapModule, 'fromWindow'> | null;
    onFrameReload?(): void;
}

export interface MapOverlay {
    dispose(): void;
    removeRouteOverlay(): void;
    scheduleRouteOverlay(): void;
    handleFrameChange(): void;
    ensureRouteOverlay(): boolean;
    getTerrainBasemap(): ActiveBasemap | null;
    enumerateTerrainBasemaps(): BasemapDrape[];
    nativePickerWidth(): number | null;
}

export const createMapOverlay = <TSettings>({
    frameLifecycle,
    getSettings,
    getRouteSegments,
    routeStyleFor,
    terrainBasemap,
    onFrameReload = () => {},
}: MapOverlayOptions<TSettings>): MapOverlay => {
    let routeOverlay: { map: OverlayMap; layers: OverlayLayer[] } | null = null;
    // Leaving Google, Bing or a regional basemap makes Peakbagger replace its
    // Leaflet map, and the route with it. Discovery announces the new map.
    let boundMapWindow: Window | null = null;
    const mapReady = () => scheduleRouteOverlay();
    const findMapIframe = () => frameLifecycle?.current() || null;

    const removeOverlayLayers = (map: OverlayMap | null | undefined, layers: OverlayLayer[]) => {
        layers.forEach(layer => {
            try {
                if (map && typeof map.removeLayer === 'function') map.removeLayer(layer);
                else if (layer && typeof layer.remove === 'function') layer.remove();
            } catch (e) { /* Peakbagger may already have discarded the old map. */ }
        });
    };

    const removeRouteOverlay = () => {
        if (!routeOverlay) return;
        removeOverlayLayers(routeOverlay.map, routeOverlay.layers);
        routeOverlay = null;
    };

    // Drape/basemap logic is shared with the Full Screen BigMap via
    // src/terrain/terrain-basemap.js (terrainBasemap) so the 2D layer
    // menu and the 3D drape picker cannot diverge. These wrappers only
    // resolve the Ascent page's MasterMap frame and delegate.
    const nativeBasemaps = () => {
        const B = terrainBasemap;
        if (!B) return { basemap: null, basemaps: [], pickerWidth: null };
        try {
            const iframeWin = findMapIframe()?.contentWindow as OverlayFrameWindow | null | undefined;
            return B.fromWindow(iframeWin as never, iframeWin?.mapsPlaceholder as never);
        } catch { return { basemap: null, basemaps: [], pickerWidth: null }; } // Peakbagger may replace or restrict its map frame.
    };
    const getTerrainBasemap = (): ActiveBasemap | null => nativeBasemaps().basemap;
    const enumerateTerrainBasemaps = (): BasemapDrape[] => nativeBasemaps().basemaps;
    const nativePickerWidth = (): number | null => nativeBasemaps().pickerWidth;

    const ensureRouteOverlay = (): boolean => {
        if (!getRouteSegments().length) return false;

        try {
            const iframe = findMapIframe();
            const iframeWin = iframe ? iframe.contentWindow as OverlayFrameWindow | null : null;
            const map = iframeWin && iframeWin.mapsPlaceholder;
            const L = iframeWin && iframeWin.L;
            if (!map || !L || typeof L.polyline !== 'function') return false;

            if (routeOverlay && routeOverlay.map === map && routeOverlay.layers.every(layer => layer && layer._map === map)) {
                return true;
            }

            removeRouteOverlay();
            const layers: OverlayLayer[] = [];

            try {
                const segments = getRouteSegments();
                const routeGeometry = segments.length === 1 ? segments[0] : segments;
                const routeStyle = routeStyleFor(getSettings());
                const outline = L.polyline(routeGeometry, {
                    color: routeStyle.casingColor,
                    weight: routeStyle.casingWidth,
                    opacity: 0.92,
                    interactive: false,
                    lineCap: 'round',
                    lineJoin: 'round',
                    className: 'bpb-route-outline'
                }).addTo(map);
                layers.push(outline);
                const route = L.polyline(routeGeometry, {
                    color: routeStyle.color,
                    weight: routeStyle.width,
                    opacity: 1,
                    interactive: false,
                    lineCap: 'round',
                    lineJoin: 'round',
                    className: 'bpb-route-highlight'
                }).addTo(map);
                layers.push(route);

                // Keep native markers and Peakbagger's own thin route on
                // top. Calling these in reverse order preserves the white
                // casing beneath the red line in Leaflet's shared path pane.
                if (typeof route.bringToBack === 'function') route.bringToBack();
                if (typeof outline.bringToBack === 'function') outline.bringToBack();
            } catch (e) {
                removeOverlayLayers(map, layers);
                return false;
            }

            routeOverlay = { map, layers };
            return true;
        } catch (e) {
            // Same-origin access and Leaflet globals are Peakbagger-owned.
            // If either changes, retain the native map without disruption.
            return false;
        }
    };

    const resetFrameBindings = () => {
        try { boundMapWindow?.removeEventListener('bpb-map-ready', mapReady); } catch (e) { /* old frame discarded */ }
        boundMapWindow = null;
    };

    function handleFrameChange() {
        onFrameReload();
        removeRouteOverlay();
        resetFrameBindings();
        try {
            boundMapWindow = findMapIframe()?.contentWindow ?? null;
            boundMapWindow?.addEventListener('bpb-map-ready', mapReady);
        } catch { /* The frame may no longer be same-origin. */ }
        scheduleRouteOverlay();
    }

    // A bounded retry covers Leaflet becoming usable between lifecycle events.
    const CONDITION_RETRY_MS = 250;
    const CONDITION_CEILING_MS = 30000;

    const createConditionRetry = (label: string, attempt: () => boolean) => {
        let timer: ReturnType<typeof setInterval> | null = null;
        let deadline = 0;

        const stop = () => {
            if (timer) { clearInterval(timer); timer = null; }
        };

        const satisfied = () => {
            let done: boolean;
            try {
                done = attempt();
            } catch (e) {
                // A torn-down document throws from these DOM reads. There
                // is nothing left to satisfy, so stop rather than raise
                // once per mutation on a page that is going away.
                done = true;
            }
            if (done) stop();
            return done;
        };

        const start = () => {
            if (satisfied()) return;
            deadline = Date.now() + CONDITION_CEILING_MS;
            if (!timer) {
                timer = setInterval(() => {
                    if (satisfied()) return;
                    if (Date.now() < deadline) return;
                    stop();
                    console.warn(`Better Peakbagger: gave up waiting for ${label}`);
                }, CONDITION_RETRY_MS);
            }
        };

        return { start, stop };
    };

    const routeOverlayRetry = createConditionRetry(
        'the Peakbagger map frame to accept the route overlay', ensureRouteOverlay);

    function scheduleRouteOverlay() {
        if (!getRouteSegments().length) return;
        routeOverlayRetry.start();
    }

    const dispose = () => {
        routeOverlayRetry.stop();
        removeRouteOverlay();
        resetFrameBindings();
    };

    return {
        dispose,
        removeRouteOverlay,
        scheduleRouteOverlay,
        handleFrameChange,
        // The chart's hover handler re-asserts the overlay before drawing its
        // marker, so a frame that reloaded mid-hover still shows the route.
        ensureRouteOverlay,
        getTerrainBasemap,
        enumerateTerrainBasemaps,
        nativePickerWidth,
    };
};

export const mapOverlay = { create: createMapOverlay };
