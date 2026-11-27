// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — injectable MapLibre renderer runtime.

import { MAX_MAP_ROUTE_POINTS, MAX_MAP_ROUTE_SEGMENTS } from '../gpx/map-route-limits.ts';
import { isPeakbaggerPageOrigin } from '../peakbagger/peakbagger-origin.ts';
import { settingsSchema } from '../settings/settings-schema.ts';
import type * as MapLibre from 'maplibre-gl';
import type { LngLat, Map as MapLibreMap, MapMouseEvent, Popup, PointLike } from 'maplibre-gl';
import { terrainStyle as TerrainStyle } from './terrain-style.ts';
import type { VectorSprite, VectorStyle } from './terrain-style.ts';
import { MAPTOOLKIT_BASEMAP, MAPTOOLKIT_ATTRIBUTION, VECTOR_BASEMAPS, readVectorPaint, vectorBasemap, vectorPaintCorners } from '../maps/vector-basemap.ts';
import type { VectorBasemap, VectorPaint } from '../maps/vector-basemap.ts';
import { createVisibleDeadline } from '../ui/visible-deadline.ts';
import type { VisibleDeadline } from '../ui/visible-deadline.ts';
import { VECTOR_PROTOCOL, createVectorMapRequest, vectorRequestUrl } from '../maps/vector-map-request.ts';
import { terrainCache as TerrainCache } from './terrain-cache.ts';
import { terrainCamera } from './terrain-camera.ts';
import { terrainTiles as TerrainTiles } from './terrain-tiles.ts';
import { createTerrainOverlays } from './terrain-overlays.ts';
import { readLayerSnapshot } from '../maps/map-layer-protocol.ts';
import { rateLimitMessage, readRetryAt } from '../net/rate-limit.ts';
import { readSnotelMapStations, readSnotelMapOcclusions, type SnotelMapStation } from '../snow/snotel-map-data.ts';
import { createTerrainSnotelMarkers } from '../snow/snotel-map-marker.ts';
import { createSnotelMapReveal } from '../snow/snotel-map-view.ts';
import { createTerrainSearchPin, readSearchPin } from './terrain-search-pin.ts';

export const TERRAIN_FRAME_LOAD_TIMEOUT_MS = 15000;

interface TerrainDrape {
    name: string; tiles: string[]; tileSize: number; minzoom: number; maxzoom: number; scheme: 'xyz' | 'tms';
    attribution: string; thriftyLod: boolean;
}
interface PeakProperties { id: number; name: string; state: string; }
interface PeakFeature { type: 'Feature'; geometry: { type: 'Point'; coordinates: [number, number] }; properties: PeakProperties; }
type PeakMarker = MapLibre.Marker;
interface StyleResources { glyphs?: string | null; sprite?: VectorSprite | null; }
interface FrameData { [field: string]: unknown; }
interface TerrainFrameData {
    conditions?: string[]; snowStations?: unknown; basemap?: { kind?: string; provider?: string } | null; basemaps?: unknown;
    routeStyle?: unknown; theme?: unknown; zoomControl?: unknown; routeSegments?: unknown; camera?: unknown;
}
type RateLimitedError = Error & { status?: number; retryAt?: number; code?: string; url?: string };
interface MapErrorEvent { error?: RateLimitedError; sourceId?: string; tile?: unknown; dataType?: string; }
type Point = { x: number; y: number };
type DataSource = { setData?(data: unknown): unknown };
// Legacy modules infer only their default parameter values; these are their real contracts.
const limitMessage = rateLimitMessage as (service: string, retryAt?: unknown) => string;
const retryDeadline = readRetryAt as (value: unknown) => number | null;

const authorizeThroughWorker = async ({ token, action }: { token?: unknown; action: string }) => {
    const runtime = ((globalThis as unknown as { browser?: typeof chrome }).browser || globalThis.chrome)?.runtime;
    if (!runtime || typeof runtime.sendMessage !== 'function'
        || typeof token !== 'string' || !token) return false;
    try {
        const reply = await runtime.sendMessage({
            type: 'TERRAIN_ACTIVATION_CONSUME',
            token,
            action,
        });
        return reply?.ok === true;
    } catch {
        return false;
    }
};

// The production entry passes the statically imported MapLibre namespace and
// consumes activation through the worker. Tests inject a narrow MapLibre stub
// and an explicit authorization decision so tests never allocate WebGL.
export const startTerrainFrame = (maplibre: typeof MapLibre, { authorize = authorizeThroughWorker }: { authorize?: (request: { token?: unknown; action: string }) => Promise<boolean> } = {}) => {
    let snowConditions = new Set<string>();
    const snowMarkers = createTerrainSnotelMarkers({ maplibre, document,
        canSelect: ((id: string) => snowConditions.has(id)) as () => boolean,
        onSelect: (stationId: string) => post('snowSelect', { stationId }) });
    let snowStations: SnotelMapStation[] = [];
    const snowReveal = createSnotelMapReveal({ window, terrain: true, getMap: () => map });
    const FRAME_MESSAGE_TAG = '__bpbTerrainFrame';
    const TERRAIN_TILE_TEMPLATE = 'bpb-dem://{z}/{x}/{y}.webp';
    // The producer on the far side of the bridge samples routes down to these
    // same bounds. Reading them from the shared module keeps a payload this
    // frame would reject from being one src/gpx/gpx-metrics.js thought valid;
    // the user-visible symptom of that drift is a lost route reported as a
    // renderer failure, not a bounds mismatch.
    const MAX_ROUTE_POINTS = MAX_MAP_ROUTE_POINTS;
    const MAX_ROUTE_SEGMENTS = MAX_MAP_ROUTE_SEGMENTS;
    const MAX_MERCATOR_LAT = 85.0511287;
    const MAX_BASEMAP_URL_LENGTH = 2048;
    const MAX_BASEMAP_ATTRIBUTION_LENGTH = 600;
    const TERRAIN_EXAGGERATION = 1;
    const TERRAIN_SOURCE_MAX_ZOOM = 18;
    const GESTURE_HINT_TIMEOUT_MS = 6000;
    // Warming the elevation tiles a tilt is about to ask for. A tilt from a warm
    // cache re-levels the picture invisibly; the visible collapse is the wait for
    // a download, so the fix is to have already done it.
    //
    // The levels are not relative to the camera's zoom. MapLibre paints the drape
    // into render-to-texture tiles twice the elevation tile size and backs each
    // with an elevation tile one level coarser again (TerrainTileManager sets
    // tileSize = source.tileSize * 2 ** deltaZoom, then resolves overscaledZ -
    // deltaZoom). So the finest elevation level a terrain frame ever draws is two
    // below the camera's zoom, and the rungs a tilt falls back to are below that.
    // Aiming at the zoom itself warms levels the renderer never asks for.
    //
    // Only those coarser rungs are warmed. The near level is what the renderer is
    // already fetching for the ground in front of the camera; the rungs below it
    // are where a fallback lands and where the horizon band is drawn, and they
    // are cheap, because each step down quarters the tiles per unit of ground.
    const TERRAIN_NEAR_LEVEL_OFFSET = -2;
    const TILT_WARM_LEVEL_OFFSETS = [-1, -2, -3, -4, -5, -6]
        .map(offset => offset + TERRAIN_NEAR_LEVEL_OFFSET);
    // Each rung's rectangle doubles, because each coarser level is used further
    // from the camera. The camera's own bounds are the wrong size for the far
    // rungs on their own: MapLibre inflates the terrain frustum by the elevation
    // range, so a 2,900 m skyline pulls tiles from tens of kilometres past the
    // flat-plane horizon getBounds() reports. Doubling matches the tile size,
    // so the cost per rung stays flat while the reach grows with the ladder.
    //
    // Warming the far rungs is not an attempt to have the exact level a distant
    // band will ask for. It is enough that its *ancestor* is present: a fallback
    // then lands one level short instead of four, which is the difference between
    // a soft edge and a blink.
    const TILT_WARM_VIEW_EXPAND = 2;
    const TILT_WARM_VIEW_EXPAND_STEP = 2;
    // A pitched camera's own bounds can reach the horizon; past this span the
    // rectangle says more about the projection than about where the user is
    // looking, and warming it would be guesswork.
    const TILT_WARM_MAX_LON_SPAN = 90;
    // Explicit and bounded, like the background prefetch's own cap: this must
    // never turn into a second, unbounded tile source.
    const TILT_WARM_TILE_CAP = 32;
    // Only warm once the camera has been still for a moment, never during a
    // gesture, and never more often than this.
    const TILT_WARM_IDLE_MS = 350;
    const TILT_WARM_MIN_INTERVAL_MS = 800;
    const TILT_WARM_CONCURRENCY = 2;
    // Roughly forty warm passes' worth of tile keys; a long session stays bounded.
    const TILT_WARM_MEMORY_LIMIT = 1000;
    const HIGHLIGHT_COLORS = Object.freeze({ distance: '#ff3b30', time: '#0055ff' });
    // Peakbagger's native group map paints the hovered track black and thickens
    // it so the one under the cursor is unmistakable among ten colors. 3D
    // mirrors that cue exactly, so hovering means the same thing on both maps.
    // The grown line stays a pixel inside the casing (the shared schema keeps
    // the casing at least two pixels wider), so the route still reads as cased.
    const ROUTE_HOVER_COLOR = '#000000';
    const ROUTE_HOVER_WIDTH_GAIN = 2;
    // Built-in vector styles are grafted into the live terrain style so the
    // mesh and route remain owned here. Labels stay upright above the route;
    // resource requests are scoped to the selected catalog provider.
    const VECTOR_PREFIX = 'bpb-vector:';
    const DRAPE_ID = 'bpb-drape-2d', DRAPE_FADE_MS = 200, DRAPE_MAX_MS = 15000;
    const PALETTES = {
        light: {
            background: '#d9ded2',
            relief: ['#607f75', '#7f9879', '#a8ad82', '#b6a47f', '#9c8875', '#cac5b8', '#f2f0ea'],
            hillShadow: '#312d26',
            hillHighlight: '#ffffff',
            hillAccent: '#6d6657'
        },
        dark: {
            background: '#252a27',
            relief: ['#263a38', '#35493b', '#555946', '#665b49', '#65564b', '#77746d', '#a7a59f'],
            hillShadow: '#080b0a',
            hillHighlight: '#c9c6bc',
            hillAccent: '#111512'
        }
    };
    // Peak markers: Peakbagger's own dot feed, relayed by the host page on
    // request as the camera settles. Every visual and behavioral knob lives in
    // this one spec so the normal terrain-positioned buttons and reduced-API
    // circle fallback cannot drift in color, geometry, or interaction bounds.
    const PEAK_MARKERS = {
        sourceId: 'bpb-peaks',
        layerId: 'bpb-peaks-ring',
        // The native 2D map hides its dots below Leaflet z12; MapLibre's z11
        // shows the same ground area (512px vs 256px tiles), so this is the
        // same "no dots when the map covers too big an area" rule.
        minZoom: 11,
        debounceMs: 250,
        maxCount: 400,
        // Ask for at most this multiple of the straight-down viewport around
        // the camera center: a pitched camera's raw bounds stretch to the
        // horizon, where dots would be sub-pixel clutter anyway.
        boundsFactor: 3,
        // Peakbagger's native ring colors (image/GreenCircle16.gif,
        // PinkCircle16.gif, SmallOrangeCircle.gif). 'unknown' is what the
        // feed reports when nobody is signed in.
        states: {
            climbed: { color: '#00ff00' },
            unclimbed: { color: '#ff6699' },
            unknown: { color: '#ffcc33' }
        },
        fallbackState: 'unknown',
        // Hollow ring like the 16x16 2D marker gifs: transparent fill keeps
        // the terrain visible through the center.
        ring: { radius: 6, strokeWidth: 2.5, opacity: 0.95 },
        // Extra pixels beyond the drawn ring edge that still count as a hit —
        // a small touch allowance that also absorbs the slight offset between
        // the shader's terrain sample and map.project()'s at high pitch.
        hitSlopPx: 4,
        // Peakbagger's database coordinate is commonly a few dozen meters off
        // the DEM's rendered apex, which a pitched camera turns into a ring
        // sitting visibly downslope. Each dot is walked uphill on the rendered
        // terrain to the nearest local summit — but never further than the
        // leash, never onto ground that keeps rising past it (that is a
        // neighboring, bigger mountain, not this dot's summit), and never up
        // more than the rise leash: matching the horizontal leash, 100 m of
        // gain exceeds any plausible coordinate error times any plausible
        // smoothed-DEM slope, so such a "summit" is a taller neighbor whose
        // own apex sits inside the horizontal leash, or a DEM artifact. The
        // feed carries no peak elevation, so gain above the feed point's own
        // terrain is the only vertical reference available.
        snap: { leashM: 100, riseM: 100, strideM: 24, finestStrideM: 3 }
    };

    // The eight compass directions a snap step can move in.
    const COMPASS_STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

    let map: MapLibreMap | null = null;
    let mapElement: HTMLElement | null = null;
    let rendererCanvas: HTMLCanvasElement | null = null;
    let contextLostHandler: ((event: Event) => void) | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let loadTimer: VisibleDeadline | null = null;
    let gestureHintTimer: ReturnType<typeof setTimeout> | null = null;
    let gestureHintElement: HTMLElement | null = null;
    let loaded = false;
    let suspended = false;
    let parentOrigin: string | null = null;
    let activeGeneration: unknown = null;
    let authorized = false;
    let authorizationRevision = 0;
    let activeTheme = 'light';
    let activeBasemap: TerrainDrape | null = null;
    let drapedBasemapTiles: string | null = null;
    let availableBasemaps: TerrainDrape[] = [];
    let activeBasemapIndex = -1;
    let initialVectorBasemap: VectorBasemap | null = null;
    let basemapErrored = false;
    let basemapContentLoaded = false;
    let basemapChecked = false;
    let overlays: ReturnType<typeof createTerrainOverlays> | null = null;
    // True once the user chose a drape in the 3D picker. A resume then keeps
    // their choice; otherwise it re-resolves the drape from the page so a 2D
    // layer change is reflected.
    let userPickedBasemap = false;
    // The picker is rendered before MapLibre finishes its terrain-only boot. A
    // very fast user may choose a drape in that window; retain the choice and
    // apply it as soon as the base style is ready instead of marking a swap that
    // never happened.
    let pendingBasemapSelection: number | string | null = null;
    let pickerElement: HTMLSelectElement | null = null;
    let noticeElement: HTMLElement | null = null;
    let terrainCache: ReturnType<typeof TerrainCache.create> | null = null;
    let terrainProtocolRegistered = false;
    // Elevation outcomes for this frame, counted at the protocol because that is
    // the only place that sees them: MapLibre answers a missing DEM tile with a
    // coarser ancestor and reports elevation 0 where it has none, so a view over
    // ground the provider does not cover renders as a convincing flat plane
    // rather than as a failure. A cache hit counts as data, since it is.
    const demOutcomes = new Map();
    let elevationChecked = false;
    // Warming writes into the DEM cache, so a zero cache budget makes it pure
    // waste: every tile would be fetched and then thrown away.
    let terrainCacheWarmable = false;
    let tiltWarmTimer: ReturnType<typeof setTimeout> | null = null;
    let tiltWarmController: AbortController | null = null;
    let tiltWarmAt = 0;
    const tiltWarmedTiles = new Set();
    let activeRouteStyle = { ...settingsSchema.ROUTE_STYLE };
    let vectorActive = false;
    let vectorLoading = false;
    let vectorInstalling = false;
    const vectorStyleLoaders = new Map(VECTOR_BASEMAPS.map(basemap => [basemap.id, TerrainStyle.createVectorStyleLoader({ basemap, styleUrl: basemap.styleUrl })]));
    const vectorCooldowns = new Map();
    let vectorCooldownTimer: ReturnType<typeof setTimeout> | null = null;
    // The 2D paint lent for the moment before this renderer's own tiles arrive.
    let lentDrape: { bitmap: ImageBitmap; paint: VectorPaint; generation: unknown } | null = null;
    let highlightBusy = false, highlightNext: { coordinates: unknown; series: string } | null = null;
    let drapeInstalled = false, drapeFading = false, drapeTimer: ReturnType<typeof setTimeout> | null = null;
    let vectorChoice: VectorBasemap | null = null, attributionControl: MapLibre.AttributionControl | null = null, attributionProvider: boolean | null = null, maptoolkitLogo: HTMLAnchorElement | null = null;
    let vectorSwapToken = 0;
    const vectorRequests = new Set<AbortController>();
    const cancelVectorRequests = () => { for (const controller of vectorRequests) controller.abort(); vectorRequests.clear(); };
    let vectorLayerIds: string[] = [];
    let vectorSourceIds: string[] = [];
    let vectorStyleResources: StyleResources | null = null;
    // True when the route carries per-track colors (group maps), so the route
    // line is painted data-driven from each feature instead of one flat color.
    let routeHasFeatureColors = false;
    // True when every route feature carries the index of the native track it
    // was cut from, which is what makes a whole-track hover highlight possible.
    let routeHasTrackIds = false;
    // The track index under the pointer, or null when nothing is hovered.
    let hoveredRouteTrack: unknown = null;
    let peakPopup: Popup | null = null;
    let routePopup: Popup | null = null;
    let peaksRequestId = 0;
    let peaksDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    let peaksUnavailable = false;
    let peaksLimitedUntil = 0;
    let lastPeaksBoundsKey: string | null = null;
    // The currently rendered peak features, kept for the screen-space hit
    // test, and the pointer's last position for the frame-throttled hover.
    let peakFeatures: PeakFeature[] = [];
    let peakMarkers: PeakMarker[] = [];
    let peakMarkerIndex = new Map<string, PeakMarker>(), peakPopupKey: string | null = null;
    // Peak pages pass their subject explicitly because Peakbagger's `t=P`
    // nearby-marker feed may exclude that same peak. Keep it independent of
    // each replace-style feed response so the summit never disappears.
    let focusPeakFeature: PeakFeature | null = null;
    let peakPointerPoint: Point | null = null;
    let peakPointerFrame: number | null = null;
    // Throttles the bearing/pitch stream the page compass reads to one post per
    // painted frame, like the peak-hover throttle.
    let viewFrame: number | null = null;
    // MapLibre 6 source updates are asynchronous. Track the newest operation
    // per source so a late rejection from an update superseded by a newer one,
    // or from a map already torn down, cannot hide/fail the current renderer.
    const sourceDataRevisions = new Map();
    // Summit-snap verdicts by peak, recency-ordered so the least-recently used
    // entry trims first. ~10 dense screenfuls; a long pan session stays bounded.
    const peakSnapCache = new Map();
    const PEAK_SNAP_CACHE_LIMIT = 4000;

    const post = (type: string, detail: Record<string, unknown> = {}) => {
        if (!parentOrigin) return;
        window.parent.postMessage({
            [FRAME_MESSAGE_TAG]: true,
            dir: 'toParent',
            type,
            ...(activeGeneration !== null ? { generation: activeGeneration } : {}),
            ...detail
        }, parentOrigin);
    };

    const prefersReducedMotion = () =>
        !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    // The page's coordinate search pin; it outlives a map teardown so a
    // rebuilt map draws it again.
    const searchPin = createTerrainSearchPin({ post, reducedMotion: prefersReducedMotion });

    // The page-world compass (next to the 2D/3D toggle) renders live bearing and
    // pitch; feed it from the current camera, throttled to one post per frame.
    const postView = () => {
        if (!map || typeof map.getBearing !== 'function') return;
        post('view', { bearing: map.getBearing(), pitch: map.getPitch() });
    };
    const postOverlayView = () => {
        if (!map?.getBounds || typeof map.getZoom !== 'function' || !loaded) return;
        const bounds = map.getBounds();
        const surface = mapElement?.getBoundingClientRect(), logo = maptoolkitLogo && !maptoolkitLogo.hidden ? maptoolkitLogo.getBoundingClientRect() : null;
        const footer = (surface?.height ?? 0) > 0 && logo ? Math.max(0, Math.min(1, (surface!.bottom - logo.top + 8) / surface!.height)) : 0;
        post('layerView', { bounds: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()], zoom: map.getZoom() + 1, ...(footer ? { footer } : {}) });
    };
    const scheduleView = () => {
        if (viewFrame !== null) return;
        viewFrame = requestAnimationFrame(() => {
            viewFrame = null;
            postView();
        });
    };

    // Distance from the frame's bottom edge to the top of the bottom-right zoom
    // stack, so the host page can float its 2D/3D toggle just above it — this
    // frame is cross-origin, so the page cannot measure the stack itself.
    const measureNavTop = () => {
        const group = mapElement && mapElement.querySelector('.maplibregl-ctrl-bottom-right .maplibregl-ctrl-group');
        if (!group) return 0;
        return Math.max(0, Math.round(window.innerHeight - group.getBoundingClientRect().top));
    };

    const removeLoadTimer = () => {
        if (loadTimer !== null) {
            loadTimer.clear();
            loadTimer = null;
        }
    };

    const clearGestureHintDismissal = () => {
        if (gestureHintTimer !== null) {
            clearTimeout(gestureHintTimer);
            gestureHintTimer = null;
        }
        if (!mapElement) return;
        mapElement.removeEventListener('pointerdown', dismissGestureHint);
        mapElement.removeEventListener('wheel', dismissGestureHint);
        mapElement.removeEventListener('keydown', dismissGestureHint);
    };

    function dismissGestureHint() {
        clearGestureHintDismissal();
        if (!gestureHintElement) return;
        gestureHintElement.classList.add('bpb-terrain-hint-dismissed');
        gestureHintElement.setAttribute('aria-hidden', 'true');
    }

    const armGestureHintDismissal = () => {
        if (!mapElement || !gestureHintElement) return;
        gestureHintElement.hidden = false;
        mapElement.addEventListener('pointerdown', dismissGestureHint, { passive: true });
        mapElement.addEventListener('wheel', dismissGestureHint, { passive: true });
        mapElement.addEventListener('keydown', dismissGestureHint);
        gestureHintTimer = setTimeout(dismissGestureHint, GESTURE_HINT_TIMEOUT_MS);
    };

    const cancelTiltWarm = () => {
        if (tiltWarmTimer !== null) clearTimeout(tiltWarmTimer);
        tiltWarmTimer = null;
        tiltWarmController?.abort();
        tiltWarmController = null;
    };

    const removeTerrain = () => {
        searchPin.dispose();
        removeDrape();
        highlightBusy = false; highlightNext = null;
        cancelVectorRequests();
        clearTimeout(vectorCooldownTimer!); vectorCooldownTimer = null;
        snowReveal.cancel();
        snowMarkers.clear(); snowStations = [];
        removeLoadTimer();
        clearGestureHintDismissal();
        gestureHintElement = null;
        if (resizeObserver) {
            resizeObserver.disconnect();
            resizeObserver = null;
        }
        if (peaksDebounceTimer !== null) {
            clearTimeout(peaksDebounceTimer);
            peaksDebounceTimer = null;
        }
        cancelTiltWarm();
        if (peakPopup) {
            try { peakPopup.remove(); } catch (error) { /* Already detached with its map. */ }
            peakPopup = null;
        }
        if (routePopup) {
            try { routePopup.remove(); } catch (error) { /* Already detached with its map. */ }
            routePopup = null;
        }
        peaksRequestId = 0;
        peaksUnavailable = false;
        peaksLimitedUntil = 0;
        lastPeaksBoundsKey = null;
        peakSnapCache.clear();
        peakFeatures = [];
        for (const marker of peakMarkers) {
            try { marker.remove(); } catch (error) { /* Already detached with its map. */ }
        }
        peakMarkers = [];
        peakMarkerIndex = new Map();
        focusPeakFeature = null;
        peakPointerPoint = null;
        if (peakPointerFrame !== null) {
            cancelAnimationFrame(peakPointerFrame);
            peakPointerFrame = null;
        }
        if (viewFrame !== null) {
            cancelAnimationFrame(viewFrame);
            viewFrame = null;
        }
        sourceDataRevisions.clear();
        if (rendererCanvas && contextLostHandler && typeof rendererCanvas.removeEventListener === 'function') {
            rendererCanvas.removeEventListener('webglcontextlost', contextLostHandler);
        }
        rendererCanvas = null;
        contextLostHandler = null;
        overlays?.dispose();
        overlays = null;
        if (map) {
            // Clear the identity before remove(): teardown may itself emit a
            // final MapLibre error, which must not recurse through fail().
            const terrainMap = map;
            map = null;
            try { terrainMap.remove(); } catch (error) { /* The frame may already be unloading. */ }
        }
        if (terrainProtocolRegistered && typeof maplibre?.removeProtocol === 'function') {
            try { maplibre.removeProtocol(TerrainCache.PROTOCOL); } catch (error) { /* The frame may already be unloading. */ }
            try { maplibre.removeProtocol(VECTOR_PROTOCOL); } catch (error) { /* The frame may already be unloading. */ }
        }
        if (terrainCache) void terrainCache.close();
        terrainCache = null;
        terrainCacheWarmable = false;
        demOutcomes.clear();
        elevationChecked = false;
        tiltWarmAt = 0;
        tiltWarmedTiles.clear();
        terrainProtocolRegistered = false;
        if (mapElement) {
            mapElement.remove();
            mapElement = null;
        }
        activeBasemap = null;
        availableBasemaps = [];
        activeBasemapIndex = -1;
        routeHasFeatureColors = false;
        routeHasTrackIds = false;
        hoveredRouteTrack = null;
        vectorActive = false;
        vectorLoading = false;
        vectorInstalling = false;
        vectorSwapToken++;
        vectorLayerIds = [];
        vectorSourceIds = [];
        drapedBasemapTiles = null;
        vectorChoice = null; attributionControl = null; attributionProvider = null; maptoolkitLogo = null;
        basemapErrored = false;
        basemapContentLoaded = false;
        basemapChecked = false;
        userPickedBasemap = false;
        pendingBasemapSelection = null;
        pickerElement = null;
        reservedLabels = null;
        noticeElement = null;
        loaded = false;
        suspended = false;
    };

    // Park the live map without tearing it down: stop ambient work so a hidden
    // frame does no polling or hit-testing, but keep the map, cache, protocol,
    // and DOM alive so a resume is instant. An idle MapLibre at opacity 0 renders
    // nothing.
    const suspendTerrain = () => {
        suspended = true;
        searchPin.cancel();
        highlightBusy = false; highlightNext = null;
        removeDrape(); dropLentDrape();
        showNotice('');
        if (routePopup) { routePopup.remove(); routePopup = null; }
        cancelTiltWarm();
        map?.stop?.();
        snowReveal.cancel();
        snowMarkers.closePopup();
        overlays?.suspend();
        if (peaksDebounceTimer !== null) {
            clearTimeout(peaksDebounceTimer);
            peaksDebounceTimer = null;
        }
        if (peakPopup) {
            try { peakPopup.remove(); } catch (error) { /* Already detached. */ }
            peakPopup = null;
        }
        if (peakPointerFrame !== null) {
            cancelAnimationFrame(peakPointerFrame);
            peakPointerFrame = null;
        }
        if (viewFrame !== null) {
            cancelAnimationFrame(viewFrame);
            viewFrame = null;
        }
        // The pointer left with the parked frame; a resume re-paints the route
        // anyway, so drop the hover rather than restoring it under no cursor.
        peakPointerPoint = null;
        setRouteHover(null);
    };

    const fail = (reason: string) => {
        dropLentDrape();
        removeTerrain();
        post('error', { reason });
    };

    const setLayerVisibility = (layerId: string, visible: boolean, terrainMap: MapLibreMap | null = map) => {
        if (!terrainMap || typeof terrainMap.setLayoutProperty !== 'function') return;
        try {
            terrainMap.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
        } catch (error) { /* The layer may be mid-style-swap or teardown. */ }
    };

    // MapLibre 5 returned the source; MapLibre 6 returns Promise<void>. Route
    // every v6 outcome explicitly and apply it only while this exact source and
    // revision still belong to the live map. A teardown rejection is expected
    // stale work, but an active rejection must reach the owning overlay policy.
    const setSourceData = (sourceId: string, data: unknown, { onSuccess, onFailure }: { onSuccess?: (terrainMap: MapLibreMap, source: unknown) => void; onFailure?: (error: unknown, terrainMap: MapLibreMap, source: unknown) => void } = {}) => {
        const terrainMap = map;
        const source = terrainMap && typeof terrainMap.getSource === 'function'
            ? terrainMap.getSource(sourceId)
            : null;
        if (!source || typeof (source as DataSource).setData !== 'function') return false;

        const revision = (sourceDataRevisions.get(sourceId) || 0) + 1;
        sourceDataRevisions.set(sourceId, revision);
        const isCurrent = () => {
            if (map !== terrainMap || sourceDataRevisions.get(sourceId) !== revision) return false;
            try { return terrainMap!.getSource(sourceId) === source; } catch (error) { return false; }
        };
        const succeed = () => {
            if (!isCurrent()) return;
            try {
                onSuccess?.(terrainMap!, source);
            } catch (error) {
                reject(error);
            }
        };
        const reject = (error: unknown) => {
            if (!isCurrent()) return;
            try {
                onFailure?.(error, terrainMap!, source);
            } catch (handlerError) {
                // Promise handlers must terminate here rather than turning an
                // already-routed source failure into an unhandled rejection.
                console.error('Better Peakbagger: 3D source failure handler failed', handlerError);
            }
        };

        let outcome;
        try {
            outcome = (source as DataSource).setData!(data);
        } catch (error) {
            reject(error);
            return false;
        }
        if (outcome && typeof (outcome as Promise<unknown>).then === 'function') {
            void Promise.resolve(outcome).then(succeed, reject);
        } else {
            succeed();
        }
        return true;
    };

    const validateRoute = (segments: unknown, colors: unknown, links: unknown, tracks: unknown) => {
        if (!Array.isArray(segments) || !segments.length || segments.length > MAX_ROUTE_SEGMENTS) return null;
        const colorList = Array.isArray(colors) ? colors : [];
        const linkList = Array.isArray(links) ? links : [];
        const trackList = Array.isArray(tracks) ? tracks : [];
        const hexColor = (value: unknown) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : null;
        const trackId = (value: unknown) =>
            Number.isInteger(value) && (value as number) >= 0 && (value as number) < MAX_ROUTE_SEGMENTS ? value : null;
        const cleanLink = (value: unknown) => {
            if (!value || typeof value !== 'object') return null;
            const { id, label } = value as { id?: unknown; label?: unknown };
            if (!Number.isInteger(id) || (id as number) <= 0 || (id as number) > 1e9
                || typeof label !== 'string' || !label || label.length > 200
                || /[\u0000-\u001f\u007f]/.test(label)) return null;
            return { id, label };
        };

        let pointCount = 0;
        let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
        const features = [];
        let hasFeatureColors = false;
        // Hover identity is all-or-nothing: a route whose segments are only
        // partly attributed would highlight part of a track, which reads as a
        // rendering fault rather than a hover.
        let hasTrackIds = true;

        for (let index = 0; index < segments.length; index++) {
            const segment = segments[index];
            if (!Array.isArray(segment) || segment.length < 2) return null;
            const converted = [];
            for (const point of segment) {
                if (!Array.isArray(point) || point.length !== 2) return null;
                const [lat, lon] = point;
                if (!Number.isFinite(lat) || !Number.isFinite(lon)
                    || Math.abs(lat) > MAX_MERCATOR_LAT || Math.abs(lon) > 180) return null;

                converted.push([lon, lat]);
                minLat = Math.min(minLat, lat);
                minLon = Math.min(minLon, lon);
                maxLat = Math.max(maxLat, lat);
                maxLon = Math.max(maxLon, lon);
                pointCount++;
                if (pointCount > MAX_ROUTE_POINTS) return null;
            }
            const color = hexColor(colorList[index]);
            const link = cleanLink(linkList[index]);
            const track = trackId(trackList[index]);
            if (color) hasFeatureColors = true;
            if (track === null) hasTrackIds = false;
            features.push({
                type: 'Feature',
                properties: {
                    ...(color ? { color } : {}),
                    ...(track === null ? {} : { track }),
                    ...(link ? { ascentId: link.id, label: link.label } : {})
                },
                geometry: { type: 'LineString', coordinates: converted }
            });
        }

        if (maxLon - minLon >= 180) return null;

        return {
            geojson: { type: 'FeatureCollection', features },
            bounds: [[minLon, minLat], [maxLon, maxLat]],
            hasFeatureColors,
            hasTrackIds
        };
    };

    const validateFocus = (value: unknown, requestedZoom: unknown) => {
        if (!Array.isArray(value) || value.length !== 2) return null;
        const [lat, lon] = value;
        if (!Number.isFinite(lat) || Math.abs(lat) > MAX_MERCATOR_LAT
            || !Number.isFinite(lon) || Math.abs(lon) > 180) return null;
        const zoom = Number.isFinite(requestedZoom) && (requestedZoom as number) >= 0 && (requestedZoom as number) <= 18
            ? requestedZoom
            : 13;
        return { center: [lon, lat], zoom };
    };

    // The host page is cross-origin to this frame, so its style is untrusted;
    // the shared schema keeps this check identical to the page-world and
    // storage-side ones.
    const validateStyle = (style: unknown) => settingsSchema.routeStyle(style);

    const isPublicHostname = (hostname: string) => {
        const host = hostname.toLowerCase();
        if (!host || host === 'localhost' || host.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false;
        if (['.localhost', '.local', '.internal', '.test', '.invalid'].some(suffix => host.endsWith(suffix))) return false;
        return host.includes('.');
    };

    const validateRemoteUrl = (value: unknown, allowTemplate = false) => {
        if (typeof value !== 'string' || !value || value.length > MAX_BASEMAP_URL_LENGTH || /[\u0000-\u001f\u007f]/.test(value)) return null;
        if (allowTemplate && !/^https?:\/\//i.test(value)) return null;

        let parsed;
        try { parsed = new URL(value, parentOrigin || undefined); } catch (error) { return null; }
        if (parsed.username || parsed.password || parsed.hash) return null;

        const samePeakbaggerOrigin = parsed.origin === parentOrigin;
        if (parsed.protocol !== 'https:' && !samePeakbaggerOrigin) return null;
        if (!samePeakbaggerOrigin && (!isPublicHostname(parsed.hostname) || (parsed.port && parsed.port !== '443'))) return null;

        if (allowTemplate) {
            const tokens = Array.from(value.matchAll(/\{([^{}]+)\}/g), match => match[1]);
            if (!['z', 'x', 'y'].every(token => tokens.includes(token))
                || tokens.some(token => !['z', 'x', 'y'].includes(token))) return null;
        }
        return allowTemplate ? value : parsed.href;
    };

    const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character: string) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    } as Record<string, string>)[character]!);

    const sanitizeAttribution = (value: unknown) => {
        if (typeof value !== 'string' || value.length > MAX_BASEMAP_ATTRIBUTION_LENGTH) return '';
        const parsed = new DOMParser().parseFromString(value, 'text/html');

        const serialize = (input: Node): string => {
            const node = input as Element;
            if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.textContent || '');
            if (node.nodeType === Node.ELEMENT_NODE && ['SCRIPT', 'STYLE'].includes(node.tagName)) return '';
            const children = Array.from(node.childNodes || [], serialize).join('');
            if (node.nodeType !== Node.ELEMENT_NODE || node.tagName !== 'A') return children;
            const href = validateRemoteUrl(node.getAttribute('href'));
            return href
                ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${children}</a>`
                : children;
        };

        return Array.from(parsed.body.childNodes, serialize).join('').trim();
    };

    const validateBasemap = (input: unknown): TerrainDrape | null => {
        const value = input as Partial<TerrainDrape> | null | undefined;
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        const name = typeof value.name === 'string' ? value.name.trim() : '';
        const tileUrl = Array.isArray(value.tiles) && value.tiles.length === 1
            ? validateRemoteUrl(value.tiles[0], true)
            : null;
        if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name) || !tileUrl) return null;

        const integer = (candidate: unknown, min: number, max: number, fallback: number) =>
            Number.isInteger(candidate) && (candidate as number) >= min && (candidate as number) <= max ? candidate as number : fallback;
        const minzoom = integer(value.minzoom, 0, 22, 0);
        const maxzoom = integer(value.maxzoom, minzoom, 24, Math.max(minzoom, 19));
        return {
            name,
            tiles: [tileUrl],
            tileSize: value.tileSize === 512 ? 512 : 256,
            minzoom,
            maxzoom,
            scheme: value.scheme === 'tms' ? 'tms' : 'xyz',
            thriftyLod: value.thriftyLod === true,
            attribution: sanitizeAttribution(value.attribution)
        };
    };

    // With terrain on, MapLibre picks a per-tile zoom for every source from a
    // pitch-sensitive heuristic. At its stock setting a ~2 degree tilt can drop
    // the drape under the camera a whole level, which halves the topo's
    // resolution across most of the frame in one step and snaps back when the
    // tilt is undone. Tightening the spread to 4 zoom levels holds the drape at
    // full resolution through the pitches the 3D view actually uses, at the cost
    // of roughly 2-3x more tile requests — so it is opt-out per layer (see
    // thriftyLod).
    //
    // Measured with terrain:lod once the elevation ladder below was tuned, since
    // the plan expected this setting to be buying sharpness the render targets
    // then discard. It is not. The drape is painted into 2048px targets from
    // 256px tiles, so the finest level each render-to-texture band can carry is
    // its own level plus three, and a pitched frame holds several bands at once.
    // At (4, 3) the drape sits exactly on that ceiling across the whole frame at
    // every pitch measured. MapLibre's stock setting leaves the horizon band 2-3
    // levels below what the pipeline would have carried, and (6, 1.5) leaves it
    // 1-2 below. The extra tiles are buying real far-band detail, not waste.
    const DRAPE_LOD_ZOOM_LEVELS_ON_SCREEN = 4;
    const DRAPE_LOD_TILE_COUNT_RATIO = 3;

    // A thrifty layer (see thriftyLod) still gets a setting, just a cheaper one.
    // Leaving MapLibre's stock heuristic in place was not a neutral default: on
    // OpenTopoMap, terrain:lod measured the drape falling to level 8 at pitch 70
    // where the render targets were carrying level 11, and a 66->70 tilt stepping
    // the far band three levels at once — an 8x change in texel size for four
    // degrees of camera. One frame spanned seven zoom levels. That is visible,
    // and it is the artifact users report after the elevation ladder is fixed.
    //
    // (6, 1.5) recovers most of it for a fraction of the traffic the full tuning
    // costs: measured over the same sweep, the far band lands 1 level under the
    // ceiling instead of 2-3, and the worst frame spans five levels instead of
    // seven. Traffic goes to roughly 140-180 drape tiles from about 110 on the
    // stock heuristic, where (4, 3) costs about 590. Call it 1.5x on a donated
    // server to buy back most of the sharpness, against 5x for the rest of it.
    // That ratio is the whole argument for keeping two settings.
    //
    // The per-pitch census numbers are stable run to run; the sweep total is not
    // (136/151/151/176 over four runs), so treat the ratio as the finding and the
    // totals as approximate.
    const THRIFTY_DRAPE_LOD_ZOOM_LEVELS_ON_SCREEN = 6;
    const THRIFTY_DRAPE_LOD_TILE_COUNT_RATIO = 1.5;

    // The same tuning for the elevation source, which needs it for two reasons
    // the drape setting cannot cover.
    //
    // First, MapLibre's stock ladder skips rungs: measured with terrain:lod, one
    // frame holds level 13 near the camera and level 8 at the horizon while 9
    // through 12 go unused. A fallback then has nowhere gradual to land — it
    // drops several levels at once, which is what reads as a blink rather than
    // as loading. At (6, 1.5) the horizon band moves up a level or more and no
    // frame spans more than two levels.
    //
    // Second, MapLibre does not paint the drape straight onto the screen: it
    // paints into render-to-texture tiles whose grid is sized from the *DEM*
    // source's LOD function (TerrainTileManager.update passes
    // tileManager._source.calculateTileZoom). So tuning only 'basemap' raises
    // how many topo tiles are fetched without raising the ceiling they are
    // painted into. Tuning the elevation source is what lifts that ceiling.
    //
    // (6, 1.5) was the best of the settings measured; tighter values pushed the
    // render-target count from ~15 toward 20 (MapLibre pools 30) and made the
    // per-degree behaviour worse, not better.
    const TERRAIN_LOD_ZOOM_LEVELS_ON_SCREEN = 6;
    const TERRAIN_LOD_TILE_COUNT_RATIO = 1.5;
    // How many screenfuls of off-screen tiles MapLibre keeps per source before
    // evicting; its own default is 5 (util/config.ts MAX_TILE_CACHE_ZOOM_LEVELS).
    const TILE_CACHE_ZOOM_LEVELS = 8;

    const setSourceLod = (sourceId: string, levelsOnScreen: number, tileCountRatio: number) => {
        if (!map || typeof map.setSourceTileLodParams !== 'function') return;
        try {
            map.setSourceTileLodParams(levelsOnScreen, tileCountRatio, sourceId);
        } catch (error) { /* An older MapLibre or a source that already went away. */ }
    };

    const applyBasemapLod = (basemap: TerrainDrape) => {
        if (!basemap) return;
        if (basemap.thriftyLod) {
            setSourceLod('basemap',
                THRIFTY_DRAPE_LOD_ZOOM_LEVELS_ON_SCREEN, THRIFTY_DRAPE_LOD_TILE_COUNT_RATIO);
            return;
        }
        setSourceLod('basemap', DRAPE_LOD_ZOOM_LEVELS_ON_SCREEN, DRAPE_LOD_TILE_COUNT_RATIO);
    };

    const applyTerrainLod = () =>
        setSourceLod('terrain', TERRAIN_LOD_ZOOM_LEVELS_ON_SCREEN, TERRAIN_LOD_TILE_COUNT_RATIO);

    const reliefExpression = (palette: typeof PALETTES.light) => [
        'interpolate', ['linear'], ['elevation'],
        -100, palette.relief[0],
        0, palette.relief[1],
        750, palette.relief[2],
        1500, palette.relief[3],
        2500, palette.relief[4],
        3500, palette.relief[5],
        5000, palette.relief[6]
    ];

    const terrainStyle = (theme: string) => {
        const palette = PALETTES[theme as keyof typeof PALETTES];
        const sources = {
            terrain: {
                type: 'raster-dem',
                tiles: [TERRAIN_TILE_TEMPLATE],
                encoding: 'terrarium',
                tileSize: 512,
                minzoom: 0,
                maxzoom: TERRAIN_SOURCE_MAX_ZOOM,
                attribution: '<a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener noreferrer">© Mapterhorn</a>'
            }
        };
        const layers: Record<string, unknown>[] = [
            { id: 'terrain-background', type: 'background', paint: { 'background-color': palette.background } },
            {
                id: 'terrain-relief', type: 'color-relief', source: 'terrain',
                paint: { 'color-relief-color': reliefExpression(palette), 'color-relief-opacity': 1 }
            }
        ];

        layers.push({
            id: 'terrain-hillshade', type: 'hillshade', source: 'terrain',
            paint: {
                // Anchor the light to the map's north, not the viewport. The
                // default 'viewport' pins the light to the top of the screen, so
                // a small right-drag (which rotates as well as tilts) swings the
                // light across the terrain and the shading flips dramatically.
                // 'map' keeps the sun fixed as the camera moves.
                'hillshade-illumination-anchor': 'map',
                'hillshade-illumination-direction': 335,
                'hillshade-exaggeration': 0.48,
                'hillshade-shadow-color': palette.hillShadow,
                'hillshade-highlight-color': palette.hillHighlight,
                'hillshade-accent-color': palette.hillAccent
            }
        });

        return {
            version: 8,
            name: 'Better Peakbagger terrain',
            sources,
            layers,
            terrain: { source: 'terrain', exaggeration: TERRAIN_EXAGGERATION }
        };
    };

    // The same reservation the native picker uses (src/maps/vector-map.ts): the
    // longest label plus its arrow, so a choice never resizes the control.
    let reservedLabels: string | null = null;
    const reservePickerWidth = () => {
        const picker = pickerElement, metrics = document.createElement('canvas').getContext('2d');
        const labels = [...picker?.options || []].map(option => option.textContent || '').join('\n');
        if (!picker?.isConnected || !metrics || labels === reservedLabels) return;
        reservedLabels = labels;
        const style = getComputedStyle(picker);
        metrics.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        // Text scales with the font and the arrow does not, so enlarged text stays reserved.
        const text = Math.max(...[...picker.options].map(option => metrics.measureText(option.textContent || '').width));
        picker.style.width = `calc(${(text / parseFloat(style.fontSize)).toFixed(3)}em + 40px)`;
    };

    const renderPicker = () => {
        clearTimeout(vectorCooldownTimer!);
        const next = Math.min(...[...vectorCooldowns.values()].map(value => retryDeadline(value)).filter((value): value is number => !!value));
        if (Number.isFinite(next)) vectorCooldownTimer = setTimeout(() => { if (map && loaded) renderPicker(); }, Math.max(1, next - Date.now() + 1));
        const choices: { id: string; label: string; disabled?: boolean }[] = [
            ...availableBasemaps.map((basemap, index) => ({ id: String(index), label: basemap.name || `Map ${index + 1}`, disabled: false })),
            ...VECTOR_BASEMAPS.map(basemap => ({ id: basemap.id, label: basemap.name, disabled: !!readRetryAt(vectorCooldowns.get(basemap.id)) })), { id: 'terrain', label: 'Terrain only' },
        ];
        const selection = vectorActive || vectorLoading ? vectorChoice!.id : activeBasemapIndex >= 0 ? String(activeBasemapIndex) : 'terrain';
        if (pickerElement) {
            pickerElement.replaceChildren(...choices.map(choice => {
                const option = document.createElement('option');
                option.value = choice.id; option.textContent = choice.label; option.disabled = choice.disabled === true;
                return option;
            }));
            pickerElement.value = selection;
            reservePickerWidth();
        }
        post('layerBasemaps', { choices, selection });
    };

    const selectBasemap = (selection: string) => {
        const vector = vectorBasemap(selection);
        const choice = selection === 'terrain' ? -1 : vector ? vector.id
            : /^\d{1,3}$/.test(selection) ? Number(selection) : null;
        if (choice === null) return;
        if (!loaded) pendingBasemapSelection = choice;
        else if (swapBasemap(choice)) userPickedBasemap = true;
    };

    const showNotice = (text: string, kind = 'error') => {
        if (!noticeElement) return;
        if (noticeElement.textContent === text && noticeElement.dataset.kind === kind) return;
        noticeElement.textContent = text;
        noticeElement.dataset.kind = kind;
        noticeElement.hidden = !text;
    };

    const dropLentDrape = () => { lentDrape?.bitmap.close(); lentDrape = null; };
    const removeDrape = () => {
        clearTimeout(drapeTimer!); drapeTimer = null; drapeFading = false;
        if (!drapeInstalled) return;
        drapeInstalled = false;
        map?.off('sourcedata', retireDrape); map?.off('idle', retireDrape);
        try {
            if (map?.getLayer(DRAPE_ID)) map.removeLayer(DRAPE_ID);
            if (map?.getSource(DRAPE_ID)) map.removeSource(DRAPE_ID);
        } catch (error) { /* The style may be tearing down. */ }
    };
    const fadeDrape = () => {
        if (!drapeInstalled || drapeFading) return;
        const duration = prefersReducedMotion() ? 0 : DRAPE_FADE_MS;
        if (!duration) { removeDrape(); return; }
        drapeFading = true; clearTimeout(drapeTimer!);
        map!.setPaintProperty(DRAPE_ID, 'raster-opacity-transition', { duration, delay: 0 });
        map!.setPaintProperty(DRAPE_ID, 'raster-opacity', 0);
        drapeTimer = setTimeout(removeDrape, duration + 50);
    };
    function retireDrape() {
        if (!map || !drapeInstalled || !vectorActive) return;
        try { if (!vectorSourceIds.every(id => map!.isSourceLoaded(id))) return; } catch (error) { /* A removed source cannot hold the drape back. */ }
        fadeDrape();
    }
    // Reuse the pixels already on screen so the vector map appears on the
    // terrain at once. Nothing is fetched for it, and it only ever stands in for
    // a vector map still loading: any other choice discards it.
    const installLentDrape = () => {
        const lent = lentDrape;
        if (!lent || !map || !loaded || suspended || !authorized || lent.generation !== activeGeneration) return;
        lentDrape = null;
        const corners = vectorPaintCorners(lent.paint);
        const canvas = corners && vectorChoice ? document.createElement('canvas') : null;
        const context = canvas?.getContext('2d');
        if (!canvas || !context || !corners) { lent.bitmap.close(); return; }
        canvas.width = lent.bitmap.width; canvas.height = lent.bitmap.height;
        context.drawImage(lent.bitmap, 0, 0); lent.bitmap.close();
        removeDrape();
        try {
            map.addSource(DRAPE_ID, { type: 'canvas', canvas, animate: false, coordinates: corners } as unknown as MapLibre.SourceSpecification);
            map.addLayer({ id: DRAPE_ID, type: 'raster', source: DRAPE_ID, paint: { 'raster-opacity': 1, 'raster-fade-duration': 0 } }, 'terrain-hillshade');
        } catch (error) {
            console.warn('Better Peakbagger: 2D drape unavailable', error);
            return;
        }
        drapeInstalled = true;
        map.on('sourcedata', retireDrape); map.on('idle', retireDrape);
        // A provider that stalls must not leave an old image over the terrain.
        drapeTimer = setTimeout(fadeDrape, DRAPE_MAX_MS);
    };

    const addBasemapLayer = (basemap: TerrainDrape) => {
        drapedBasemapTiles = basemap.tiles[0];
        map!.addSource('basemap', {
            type: 'raster',
            tiles: basemap.tiles,
            tileSize: basemap.tileSize,
            minzoom: basemap.minzoom,
            maxzoom: basemap.maxzoom,
            scheme: basemap.scheme,
            attribution: basemap.attribution
        });
        // Keep the drape beneath the hillshade so relief still reads through it.
        map!.addLayer({
            id: 'basemap', type: 'raster', source: 'basemap',
            paint: { 'raster-opacity': 0.78, 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
        }, typeof map!.getLayer === 'function' && map!.getLayer('terrain-hillshade') ? 'terrain-hillshade' : undefined);
        applyBasemapLod(basemap);
    };

    const removeBasemapLayer = () => {
        drapedBasemapTiles = null;
        try {
            if (typeof map!.getLayer === 'function' && map!.getLayer('basemap')) map!.removeLayer('basemap');
            if (map!.getSource('basemap') && typeof map!.removeSource === 'function') map!.removeSource('basemap');
        } catch (error) { /* A failed raster source may already be absent. */ }
    };

    // Bounded fetch, shape validation, and per-lifetime memoization all live in
    // the pure loader; only the grafting below needs MapLibre.
    const fetchVectorStyle = (basemap: VectorBasemap) => vectorStyleLoaders.get(basemap.id)!.load()
        .then((style: VectorStyle) => TerrainStyle.renderingStyle(style, { terrain: true }));

    const setVectorSprite = (sprite: VectorSprite | null | undefined) => {
        if (!Array.isArray(sprite)) { map!.setSprite?.(sprite as string | null); return; }
        map!.setSprite(null);
        for (const item of sprite) map!.addSprite(item.id, item.url);
    };

    const updateVectorAttribution = () => {
        const toolkit = vectorChoice === MAPTOOLKIT_BASEMAP;
        if (maptoolkitLogo) maptoolkitLogo.hidden = !toolkit;
        if (map && attributionControl && attributionProvider !== toolkit && typeof map.removeControl === 'function') {
            const previous = mapElement?.querySelector('.maplibregl-ctrl-attrib');
            if (previous) resizeObserver?.unobserve(previous);
            map.removeControl(attributionControl);
            attributionControl = new maplibre.AttributionControl({ compact: false, ...(toolkit ? { customAttribution: MAPTOOLKIT_ATTRIBUTION } : {}) });
            map.addControl(attributionControl, 'bottom-right'); attributionProvider = toolkit;
            const current = mapElement?.querySelector('.maplibregl-ctrl-attrib');
            if (current) resizeObserver?.observe(current);
        }
        positionCreditControls(); postOverlayView();
    };

    // Graft the provider style into the live inline style instead of
    // map.setStyle, so the Mapterhorn terrain mesh, hillshade, and route
    // layers survive untouched. Everything is added under prefixed ids so it
    // can be removed wholesale and can never collide with extension layers.
    const restoreVectorResources = (resources: StyleResources | null) => {
        if (!resources) return;
        try {
            if (typeof map!.setGlyphs === 'function') map!.setGlyphs(resources.glyphs);
        } catch (error) { /* The style may be tearing down. */ }
        try {
            if (typeof map!.setSprite === 'function') setVectorSprite(resources.sprite);
        } catch (error) { /* The style may be tearing down. */ }
    };

    const removeVectorResources = ({ layers, sources, resources }: { layers: string[]; sources: string[]; resources: StyleResources | null }) => {
        let pendingLayers = [...layers].reverse();
        for (let pass = 0; pass < 2 && pendingLayers.length; pass++) {
            const failed = [];
            for (const id of pendingLayers) {
                try {
                    if (typeof map!.getLayer === 'function' && map!.getLayer(id)) map!.removeLayer(id);
                } catch (error) { failed.push(id); }
            }
            pendingLayers = failed;
        }
        let pendingSources = [...sources].reverse();
        for (let pass = 0; pass < 2 && pendingSources.length; pass++) {
            const failed = [];
            for (const id of pendingSources) {
                try {
                    if (map!.getSource(id) && typeof map!.removeSource === 'function') map!.removeSource(id);
                } catch (error) { failed.push(id); }
            }
            pendingSources = failed;
        }
        restoreVectorResources(resources);
    };

    const addVectorBasemap = (style: VectorStyle) => {
        const currentStyle = typeof map!.getStyle === 'function' ? map!.getStyle() : null;
        const currentSprite = currentStyle?.sprite;
        const resources = {
            glyphs: typeof currentStyle?.glyphs === 'string' ? currentStyle.glyphs : null,
            sprite: typeof currentSprite === 'string'
                ? currentSprite
                : Array.isArray(currentSprite) ? currentSprite.map(item => ({ ...item })) : null
        };
        const addedLayers = [];
        const addedSources = [];
        vectorInstalling = true;
        try {
            if (typeof style.glyphs === 'string' && typeof map!.setGlyphs === 'function') map!.setGlyphs(style.glyphs);
            if (style.sprite != null && typeof map!.setSprite === 'function') setVectorSprite(style.sprite);
            for (const [id, source] of Object.entries(style.sources)) {
                const prefixed = `${VECTOR_PREFIX}${id}`;
                map!.addSource(prefixed, source as unknown as MapLibre.SourceSpecification);
                addedSources.push(prefixed);
            }
            const hasLayer = (id: string) => typeof map!.getLayer === 'function' && map!.getLayer(id);
            for (const layer of style.layers) {
                const copy = { ...layer, id: `${VECTOR_PREFIX}${layer.id}` };
                if (typeof copy.source === 'string') copy.source = `${VECTOR_PREFIX}${copy.source}`;
                // Ground geometry slides under the hillshade so relief keeps
                // shading the map exactly as it does raster drapes; labels go
                // above the route (below the hover highlight) so text stays
                // crisp, upright, and readable over both terrain and track.
                const before = layer.type === 'symbol'
                    ? (hasLayer('bpb-highlight') ? 'bpb-highlight' : undefined)
                    : (hasLayer('terrain-hillshade') ? 'terrain-hillshade' : undefined);
                map!.addLayer(copy as unknown as MapLibre.AddLayerObject, before);
                addedLayers.push(copy.id);
            }
            vectorLayerIds = addedLayers;
            vectorSourceIds = addedSources;
            vectorStyleResources = resources;
            vectorActive = true;
        } catch (error) {
            removeVectorResources({ layers: addedLayers, sources: addedSources, resources });
            throw error;
        } finally {
            vectorInstalling = false;
        }
    };

    const removeVectorBasemap = () => {
        removeVectorResources({
            layers: vectorLayerIds,
            sources: vectorSourceIds,
            resources: vectorStyleResources,
        });
        vectorLayerIds = [];
        vectorSourceIds = [];
        vectorStyleResources = null;
        vectorActive = false;
        vectorLoading = false;
        vectorInstalling = false;
        if (vectorChoice) { vectorChoice = null; updateVectorAttribution(); }
    };

    // Switch the draped layer live. index < 0 selects terrain-only, a vector id
    // selects the extension-provided vector basemap. Each swap re-arms the
    // one-shot tile check so the new layer is judged on its own.
    const swapBasemap = (selection: number | string) => {
        if (!map || !loaded) return false;
        // Repeated selection and mode-resume must not rebuild the same vector graph.
        if ((vectorActive || vectorLoading) && vectorBasemap(selection) === vectorChoice) return true;
        removeDrape();
        removeBasemapLayer();
        removeVectorBasemap();
        vectorSwapToken++;
        cancelVectorRequests();
        basemapErrored = false;
        basemapContentLoaded = false;
        basemapChecked = false;
        activeBasemapIndex = -1;
        activeBasemap = null;
        showNotice('');
        const selectedVector = vectorBasemap(selection);
        if (selectedVector) {
            const retryAt = readRetryAt(vectorCooldowns.get(selectedVector.id));
            if (retryAt) { renderPicker(); showNotice(limitMessage(selectedVector.provider, retryAt)); return true; }
            vectorChoice = selectedVector;
            vectorLoading = true;
            updateVectorAttribution();
            renderPicker();
            showNotice('Loading map…', 'loading');
            const token = vectorSwapToken;
            fetchVectorStyle(selectedVector)
                .then(style => {
                    if (!map || !loaded || token !== vectorSwapToken) return;
                    vectorLoading = false;
                    addVectorBasemap(style);
                    // The vector ground layers are opaque; keep the stand-in above them.
                    if (drapeInstalled) map.moveLayer(DRAPE_ID, 'terrain-hillshade');
                    overlays?.basemapChanged();
                    renderPicker();
                    showNotice('');
                })
                .catch(error => {
                    if (!map || !loaded || token !== vectorSwapToken) return;
                    if (error?.code === 'rate-limit') vectorCooldowns.set(selectedVector.id, readRetryAt(error.retryAt) || Date.now() + 300000);
                    removeDrape();
                    removeVectorBasemap();
                    vectorActive = false;
                    renderPicker();
                    showNotice(error?.code === 'rate-limit' ? `${error.message} Showing terrain only.`
                        : `${selectedVector.name} is unavailable right now. Showing terrain only.`);
                });
            return true;
        }
        const index = selection as number;
        activeBasemapIndex = index >= 0 && index < availableBasemaps.length ? index : -1;
        activeBasemap = activeBasemapIndex >= 0 ? availableBasemaps[activeBasemapIndex] : null;
        if (activeBasemap) addBasemapLayer(activeBasemap);
        overlays?.basemapChanged();
        renderPicker();
        return true;
    };

    // No usable tiles after an error: retain the map and a natural retry via
    // the existing picker. A tile error cannot establish CORS as the cause.
    const markBasemapFailed = (index: number) => {
        const name = index >= 0 && index < availableBasemaps.length ? availableBasemaps[index].name : '';
        swapBasemap(-1);
        showNotice(`${name || 'That map layer'} couldn’t load. Select it again to retry.`);
    };

    // Build the switchable drape list from the layers the page offered, deduped
    // by tile template, with the initially-selected layer as the active one
    // (falling back to the first available, then terrain-only). Resets the
    // per-drape tile-check flags so the resolved layer is judged fresh. Used by
    // the initial boot and by resume (to reflect a 2D layer change).
    const resolveBasemaps = (data: FrameData & { basemap?: { kind?: string; provider?: string } | null; basemaps?: unknown }) => {
        initialVectorBasemap = data.basemap?.kind === 'vector' ? vectorBasemap(data.basemap.provider) : null;
        const initialBasemap = validateBasemap(data.basemap);
        const offered = Array.isArray(data.basemaps) ? data.basemaps : [];
        availableBasemaps = [];
        const seenTiles = new Set();
        // Keep the native control's order; append the initial layer only if the
        // offered list somehow omitted it.
        for (const candidate of [...offered.map(validateBasemap), initialBasemap]) {
            if (!candidate) continue;
            const key = candidate.tiles[0];
            if (seenTiles.has(key)) continue;
            seenTiles.add(key);
            availableBasemaps.push(candidate);
        }
        activeBasemapIndex = initialBasemap
            ? availableBasemaps.findIndex(basemap => basemap.tiles[0] === initialBasemap.tiles[0])
            : -1;
        activeBasemap = activeBasemapIndex >= 0 ? availableBasemaps[activeBasemapIndex] : null;
        basemapErrored = false;
        basemapContentLoaded = false;
        basemapChecked = false;
    };

    // Group maps paint each track its own color (falling back to the preferred
    // color for any track without one); single tracks use one flat color.
    const routeBaseColor = (style: { color: string }) => routeHasFeatureColors
        ? ['coalesce', ['get', 'color'], style.color]
        : style.color;

    // While a track is hovered, only that track's features take the hover look;
    // everything else keeps the base paint.
    const onHoveredTrack = (hovered: unknown, base: unknown) => hoveredRouteTrack === null
        ? base
        : ['case', ['==', ['get', 'track'], hoveredRouteTrack], hovered, base];

    const routeLineColor = (style: { color: string }) => onHoveredTrack(ROUTE_HOVER_COLOR, routeBaseColor(style)) as MapLibre.DataDrivenPropertyValueSpecification<string>;
    const routeLineWidth = (style: { width: number; casingWidth: number }) => onHoveredTrack(
        Math.min(style.width + ROUTE_HOVER_WIDTH_GAIN, style.casingWidth - 1), style.width);

    const setRoutePaint = (routeStyle: unknown) => {
        const style = validateStyle(routeStyle);
        activeRouteStyle = style;
        if (!map || !loaded) return;
        map.setPaintProperty('bpb-route-casing', 'line-color', style.casingColor);
        map.setPaintProperty('bpb-route-casing', 'line-width', style.casingWidth);
        map.setPaintProperty('bpb-route', 'line-color', routeLineColor(style));
        map.setPaintProperty('bpb-route', 'line-width', routeLineWidth(style) as MapLibre.DataDrivenPropertyValueSpecification<number>);
    };

    // Repaint only the route line when the hovered track changes; the casing
    // and every other layer are untouched by hover.
    const setRouteHover = (track: unknown) => {
        const next = routeHasTrackIds && Number.isInteger(track) ? track : null;
        if (next === hoveredRouteTrack) return;
        hoveredRouteTrack = next;
        if (!map || !loaded) return;
        try {
            map.setPaintProperty('bpb-route', 'line-color', routeLineColor(activeRouteStyle));
            map.setPaintProperty('bpb-route', 'line-width', routeLineWidth(activeRouteStyle) as MapLibre.DataDrivenPropertyValueSpecification<number>);
        } catch (error) { /* The route layer may be mid-teardown; hover is decoration. */ }
    };

    const setZoomControl = (input: unknown) => {
        const value = input as Record<string, number> | null | undefined;
        if (!mapElement || !value || !['right', 'bottom', 'width', 'height'].every(key =>
            Number.isFinite(value[key]) && value[key] >= 0 && value[key] <= 10000)
            || value.width < 16 || value.height < 32) return;
        for (const key of ['right', 'bottom', 'width', 'height']) {
            mapElement.style.setProperty(`--bpb-zoom-${key}`, `${value[key]}px`);
        }
        positionCreditControls();
    };

    const positionCreditControls = () => {
        // Additional terrain credits can wrap one line beyond Leaflet's. Flow
        // that text around the anchored zoom column instead of moving buttons
        // or hiding attribution. Resolve wrapping before the next paint.
        for (let pass = 0; pass < 4; pass++) {
            const credits = mapElement?.querySelector('.maplibregl-ctrl-attrib')?.getBoundingClientRect();
            const zoom = mapElement?.querySelector('.maplibregl-ctrl-group')?.getBoundingClientRect();
            if (!credits || !zoom) break;
            const height = Math.max(0, zoom.bottom + 4 - credits.top);
            const width = height > 0 ? Math.max(64, credits.right - zoom.left + 4) : 0;
            const values = [['width', width], ['height', height]];
            if (values.every(([key, value]) => mapElement!.style.getPropertyValue(`--bpb-credit-obstruction-${key}`) === `${value}px`)) break;
            for (const [key, value] of values) mapElement!.style.setProperty(`--bpb-credit-obstruction-${key}`, `${value}px`);
        }
        const credits = mapElement?.querySelector('.maplibregl-ctrl-attrib')?.getBoundingClientRect();
        const left = mapElement?.querySelector('.maplibregl-ctrl-bottom-left')?.getBoundingClientRect();
        if (credits && left) mapElement!.style.setProperty('--bpb-credits-inset',
            `${credits.left < left.right ? credits.height : 0}px`);
        if (loaded) postOverlayView();
    };

    const setTheme = (theme: unknown) => {
        const nextTheme = theme === 'dark' ? 'dark' : 'light';
        activeTheme = nextTheme;
        if (mapElement) mapElement.dataset.theme = nextTheme;
        if (!map || !loaded) return;

        const palette = PALETTES[nextTheme];
        map.setPaintProperty('terrain-background', 'background-color', palette.background);
        map.setPaintProperty('terrain-relief', 'color-relief-color', reliefExpression(palette) as unknown as MapLibre.ExpressionSpecification);
        map.setPaintProperty('terrain-hillshade', 'hillshade-shadow-color', palette.hillShadow);
        map.setPaintProperty('terrain-hillshade', 'hillshade-highlight-color', palette.hillHighlight);
        map.setPaintProperty('terrain-hillshade', 'hillshade-accent-color', palette.hillAccent);
    };

    // MapLibre supports Ctrl + primary-button drag as an alternative to a
    // secondary-button drag. On macOS Firefox, however, the browser rewrites
    // that mousedown as button=2 while leaving buttons=1. MapLibre records the
    // inconsistent secondary-button start, then rejects the primary-button
    // move events that follow, so the camera never tilts. Normalize only that
    // impossible physical-button combination into the Chrome-shaped event;
    // real secondary-button drags report buttons=2 and pass through untouched.
    const normalizeControlPrimaryDrag = (container: HTMLElement) => {
        container.addEventListener('mousedown', (event: MouseEvent) => {
            if (!event.ctrlKey || event.button !== 2 || event.buttons !== 1) return;
            const target = event.target;
            if (!target || typeof target.dispatchEvent !== 'function') return;
            event.preventDefault();
            event.stopImmediatePropagation();
            target.dispatchEvent(new MouseEvent('mousedown', {
                bubbles: true,
                cancelable: true,
                composed: true,
                view: window,
                detail: event.detail,
                screenX: event.screenX,
                screenY: event.screenY,
                clientX: event.clientX,
                clientY: event.clientY,
                ctrlKey: true,
                shiftKey: event.shiftKey,
                altKey: event.altKey,
                metaKey: event.metaKey,
                button: 0,
                buttons: 1,
                relatedTarget: event.relatedTarget
            }));
        }, true);
    };

    // One update in flight, newest wins, so unthrottled chart hovers cannot queue
    // work in the worker. The dot reappears once the newest position lands, and a
    // clear never waits.
    const setHighlight = (coordinates: unknown, series: string) => {
        if (!map || !loaded) return;
        const source = map.getSource('bpb-highlight');
        if (!source || typeof (source as DataSource).setData !== 'function') return;
        const valid = Array.isArray(coordinates) && coordinates.length === 2
            && Number.isFinite(coordinates[0]) && Math.abs(coordinates[0]) <= 180
            && Number.isFinite(coordinates[1]) && Math.abs(coordinates[1]) <= MAX_MERCATOR_LAT;
        if (valid && highlightBusy) { highlightNext = { coordinates, series }; return; }
        highlightNext = null;
        const settle = () => {
            highlightBusy = false;
            const queued = highlightNext;
            if (queued) setHighlight(queued.coordinates, queued.series);
        };
        if (valid) {
            const color = Object.hasOwn(HIGHLIGHT_COLORS, series)
                ? HIGHLIGHT_COLORS[series as keyof typeof HIGHLIGHT_COLORS]
                : HIGHLIGHT_COLORS.distance;
            map.setPaintProperty('bpb-highlight', 'circle-color', color);
        }
        const data = valid ? {
            type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates }
        } : { type: 'FeatureCollection', features: [] };
        // Never leave a stale scrubber dot visible while its replacement is
        // unconfirmed. A successful current update restores it; an active
        // rejection leaves this optional overlay hidden without killing 3D.
        setLayerVisibility('bpb-highlight', false);
        highlightBusy = true;
        const started = setSourceData('bpb-highlight', data, {
            onSuccess: (terrainMap: MapLibreMap) => { setLayerVisibility('bpb-highlight', valid && !highlightNext, terrainMap); settle(); },
            onFailure: error => {
                console.warn('Better Peakbagger: 3D highlight update failed', error);
                settle();
            }
        });
        if (started === false) highlightBusy = false;
    };

    // === Peak markers ===
    // The frame owns when to ask (camera settle, zoom cutoff) and how to draw;
    // the host page owns the actual same-origin feed request. Everything the
    // page sends back is re-validated here — a bad batch renders no dots, and
    // the terrain view never fails because of them.

    const peakStateColor = () => {
        const expression = ['match', ['get', 'state']];
        for (const [state, style] of Object.entries(PEAK_MARKERS.states)) expression.push(state, style.color);
        expression.push(PEAK_MARKERS.states[PEAK_MARKERS.fallbackState as keyof typeof PEAK_MARKERS.states].color);
        return expression;
    };

    // The single place that decides what a peak marker looks like. The rings
    // billboard at a constant screen size ('circle-pitch-scale': 'viewport'),
    // like the native map's fixed 16px gifs — which also keeps the drawn
    // extent identical to peakFeatureAt()'s screen-space hit radius at every
    // camera pitch and distance.
    const buildPeakLayers = () => [{
        id: PEAK_MARKERS.layerId, type: 'circle', source: PEAK_MARKERS.sourceId,
        paint: {
            'circle-radius': PEAK_MARKERS.ring.radius,
            'circle-color': 'rgba(0, 0, 0, 0)',
            'circle-pitch-scale': 'viewport',
            'circle-stroke-width': PEAK_MARKERS.ring.strokeWidth,
            'circle-stroke-color': peakStateColor(),
            'circle-stroke-opacity': PEAK_MARKERS.ring.opacity
        }
    }];

    // All-or-nothing like validateRoute: one malformed row drops the batch.
    const validatePeaks = (value: unknown): PeakFeature[] | null => {
        if (!Array.isArray(value) || value.length > PEAK_MARKERS.maxCount) return null;
        const features: PeakFeature[] = [];
        for (const peak of value) {
            if (!peak || typeof peak !== 'object') return null;
            const { id, name, lat, lon, state } = peak;
            if (!Number.isInteger(id) || id === 0 || Math.abs(id) > 1e9) return null;
            if (typeof name !== 'string' || !name || name.length > 120
                || /[\u0000-\u001f\u007f]/.test(name)) return null;
            if (!Number.isFinite(lat) || Math.abs(lat) > MAX_MERCATOR_LAT
                || !Number.isFinite(lon) || Math.abs(lon) > 180) return null;
            features.push({
                type: 'Feature',
                properties: {
                    id,
                    name,
                    state: Object.hasOwn(PEAK_MARKERS.states, state) ? state : PEAK_MARKERS.fallbackState
                },
                geometry: { type: 'Point', coordinates: [lon, lat] }
            });
        }
        return features;
    };

    // The drawn extent of a ring in screen pixels (MapLibre strokes outward
    // from the fill radius), plus the spec's touch allowance.
    const PEAK_HIT_RADIUS = PEAK_MARKERS.ring.radius + PEAK_MARKERS.ring.strokeWidth + PEAK_MARKERS.hitSlopPx;

    // Circle layers sit exactly on MapLibre's terrain depth surface. After a
    // terrain tile/GeoJSON refresh that coplanar depth can hide the whole ring,
    // even though queryRenderedFeatures still reports it. MapLibre's DOM
    // Marker path has an explicit terrain-depth tolerance, so use it for the
    // fixed-size rings and keep the circle layer as the API-reduced fallback.
    // The same dot refreshes in place, so an unchanged settle costs no DOM work
    // and a focused marker keeps keyboard focus.
    const replacePeakMarkers = (features: PeakFeature[], terrainMap: MapLibreMap) => {
        const Marker = maplibre?.Marker;
        const previous = peakMarkerIndex, next = new Map<string, PeakMarker>();
        peakMarkerIndex = next;
        const removeAll = (markers: Iterable<PeakMarker>) => {
            for (const marker of markers) {
                try { marker.remove(); } catch (error) { /* Already detached. */ }
            }
        };
        if (typeof Marker !== 'function') { removeAll(previous.values()); peakMarkers = []; return false; }
        try {
            for (const feature of features) {
                const key = JSON.stringify(feature), kept = previous.get(key);
                if (next.has(key)) continue; // The feed can repeat a row; it is one dot.
                if (kept) { previous.delete(key); next.set(key, kept); continue; }
                const state = feature.properties.state;
                const element = document.createElement('button');
                element.type = 'button';
                element.className = 'bpb-terrain-peak-marker';
                element.title = feature.properties.name;
                element.setAttribute('aria-label', feature.properties.name);
                element.style.setProperty('--bpb-peak-color', PEAK_MARKERS.states[state as keyof typeof PEAK_MARKERS.states].color);
                element.addEventListener('click', event => {
                    event.stopPropagation();
                    showPeakPopup(feature);
                });
                const marker = new Marker({
                    element,
                    anchor: 'center',
                    opacity: PEAK_MARKERS.ring.opacity,
                    // Peakbagger's summit dots are navigational overlays, not
                    // ground objects. Keep them readable like the native 2D
                    // feed even when a coarse terrain depth sample classifies
                    // their exact summit anchor as covered.
                    opacityWhenCovered: PEAK_MARKERS.ring.opacity,
                    subpixelPositioning: true
                })
                    .setLngLat(feature.geometry.coordinates)
                    .addTo(terrainMap);
                next.set(key, marker);
            }
        } catch (error) {
            removeAll(previous.values()); removeAll(next.values());
            peakMarkerIndex = new Map(); peakMarkers = [];
            return false;
        }
        removeAll(previous.values());
        peakMarkers = [...next.values()];
        return true;
    };

    // Screen-space hit test against the rendered rings. MapLibre's own
    // layer-scoped events cannot be used here: with terrain enabled the
    // library resolves the cursor through the terrain surface behind the
    // pixel, so a click on a ring billboarded over a summit "lands" wherever
    // the grazing ray strikes ground — kilometers past the peak, or in the
    // sky — the peak's tile is never queried, and the dots go dead as the
    // camera tilts toward horizontal (see docs/3d-peak-markers.md). The rings
    // are drawn as fixed-size billboards around a terrain-elevated anchor,
    // and map.project() returns exactly that anchor in screen pixels, so a
    // pixel-distance test against the ring spec reproduces the drawn shape at
    // any pitch. Nearest hit wins; anything unprojectable is a miss.
    const peakFeatureAt = (point: Point) => {
        if (!map || !loaded || typeof map.project !== 'function'
            || !point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
        let best = null;
        let bestDistance = PEAK_HIT_RADIUS;
        try {
            for (const feature of peakFeatures) {
                const coordinates = feature.geometry.coordinates;
                const projected = map.project([coordinates[0], coordinates[1]]);
                if (!projected || !Number.isFinite(projected.x) || !Number.isFinite(projected.y)) continue;
                const distance = Math.hypot(projected.x - point.x, projected.y - point.y);
                if (distance <= bestDistance) {
                    best = feature;
                    bestDistance = distance;
                }
            }
        } catch (error) {
            return null;
        }
        return best;
    };

    // A line lies on the terrain, so unlike the billboarded peak rings it can
    // be resolved with MapLibre's own rendered-layer query.
    const routeFeaturesAt = (point: Point) => {
        if (!map || !loaded || typeof map.queryRenderedFeatures !== 'function' || !point) return [];
        try {
            const features = map.queryRenderedFeatures(point as unknown as PointLike, { layers: ['bpb-route'] });
            return Array.isArray(features) ? features : [];
        } catch (error) {
            return [];
        }
    };

    // Only group-map segments carry an ascent link, and only those are clickable.
    const routeLinkIn = (features: MapLibre.MapGeoJSONFeature[]) => features.find(feature => {
        const properties = feature && feature.properties;
        return properties && Number.isInteger(Number(properties.ascentId))
            && Number(properties.ascentId) > 0
            && typeof properties.label === 'string' && properties.label;
    }) || null;

    // The topmost drawn track wins the hover, which is the one the user sees.
    const routeTrackIn = (features: MapLibre.MapGeoJSONFeature[]) => {
        for (const feature of features) {
            const raw = feature && feature.properties ? Number(feature.properties.track) : NaN;
            if (Number.isInteger(raw) && raw >= 0) return raw;
        }
        return null;
    };

    // One pass per pointer position: the peak rings, the ascent-link cursor,
    // and the hovered group track all read the same point.
    const updatePointer = (point: Point) => {
        const routeFeatures = routeFeaturesAt(point);
        setRouteHover(routeTrackIn(routeFeatures));
        const canvas = map && typeof map.getCanvas === 'function' ? map.getCanvas() : null;
        if (canvas) canvas.style.cursor = peakFeatureAt(point) || routeLinkIn(routeFeatures) ? 'pointer' : '';
    };

    // Hover hit tests are deferred to the next animation frame so a fast
    // pointer costs at most one scan of the (≤400) dots per painted frame.
    const schedulePointerUpdate = (point: Point) => {
        peakPointerPoint = point;
        if (peakPointerFrame !== null) return;
        peakPointerFrame = requestAnimationFrame(() => {
            peakPointerFrame = null;
            if (peakPointerPoint) updatePointer(peakPointerPoint);
        });
    };

    // Walk one dot uphill on the rendered terrain to the local summit near
    // its database coordinates, so it reads as "on top" once relief exists to
    // betray a few dozen meters of coordinate error. The climb queries the
    // same DEM the mountains are drawn from, in shrinking compass strides,
    // leashed to snap.leashM. Everything fails closed to the feed's own
    // coordinates:
    // - MapLibre reports elevation 0 for a DEM tile it has not loaded, which
    //   is indistinguishable from the sea — an unreadable start must not
    //   "climb" toward whatever ground happens to be loaded nearby.
    // - A resting point must be a genuine local maximum: if the ground keeps
    //   rising in some direction just past it (a leash-length slope), the dot
    //   is on a neighboring, bigger mountain's flank — not its own summit.
    // - The climb may not gain more than snap.riseM: within one leash, that
    //   much height is a taller neighboring feature's own summit (or a DEM
    //   spike), never a plausible correction of the feed coordinate.
    //
    // A verdict is cached per peak and reused until the camera crosses into a
    // higher integer zoom level. queryTerrainElevation reads whatever terrain
    // tiles happen to be loaded, and tilting the camera can change their
    // resolution — on a knife-edge ridge the coarser DEM's apex sits somewhere
    // else entirely, so an uncached dot wandered with every tilt. A higher
    // integer zoom is the only event allowed to adopt a potentially finer DEM
    // sample; it also leaves every settle after a readable verdict free of
    // climbing. When the zoom crossing outruns the DEM stream and the climb
    // is unreadable, the previous verdict keeps rendering at its old zoom —
    // never an interim hop back to the feed coordinates — and the re-climb
    // retries on the next batch (see docs/3d-peak-markers.md, "Known
    // limitations").
    const climbToLocalSummit = (feature: PeakFeature) => {
        const { leashM, riseM, strideM, finestStrideM } = PEAK_MARKERS.snap;
        const [feedLon, feedLat] = feature.geometry.coordinates;
        const metersPerDegreeLat = 111320;
        const metersPerDegreeLon = metersPerDegreeLat * Math.cos(feedLat * Math.PI / 180);
        if (!(metersPerDegreeLon > 0)) return null;
        const elevationAt = (lon: number, lat: number) => {
            try {
                const elevation = map!.queryTerrainElevation([lon, lat]);
                return Number.isFinite(elevation) ? elevation : 0;
            } catch (error) {
                return 0;
            }
        };
        const metersFromFeed = (lon: number, lat: number) =>
            Math.hypot((lon - feedLon) * metersPerDegreeLon, (lat - feedLat) * metersPerDegreeLat);
        let best = elevationAt(feedLon, feedLat);
        if (!(best! > 0)) return null;
        const startElevation = best;
        let lon = feedLon;
        let lat = feedLat;
        for (let stride = strideM; stride >= finestStrideM; stride /= 2) {
            for (let moved = true; moved;) {
                moved = false;
                for (const [east, north] of COMPASS_STEPS) {
                    const stepLon = lon + east * stride / metersPerDegreeLon;
                    const stepLat = lat + north * stride / metersPerDegreeLat;
                    if (metersFromFeed(stepLon, stepLat) > leashM) continue;
                    const elevation = elevationAt(stepLon, stepLat);
                    if (elevation! > best!) {
                        best = elevation;
                        lon = stepLon;
                        lat = stepLat;
                        moved = true;
                    }
                }
            }
        }
        // Gaining more than the rise leash means the walk summited a taller
        // neighboring feature inside the horizontal leash, or a DEM spike —
        // a few dozen meters of database error never buys this much height.
        if (best! - startElevation! > riseM) return { lon: feedLon, lat: feedLat };
        if (lon !== feedLon || lat !== feedLat) {
            for (const [east, north] of COMPASS_STEPS) {
                const beyondLon = lon + east * finestStrideM / metersPerDegreeLon;
                const beyondLat = lat + north * finestStrideM / metersPerDegreeLat;
                if (elevationAt(beyondLon, beyondLat)! > best!) return { lon: feedLon, lat: feedLat };
            }
        }
        return { lon, lat };
    };

    const snapToLocalSummit = (feature: PeakFeature) => {
        if (!map || typeof map.queryTerrainElevation !== 'function'
            || typeof map.getZoom !== 'function') return feature;
        const [feedLon, feedLat] = feature.geometry.coordinates;
        const zoom = Math.floor(map.getZoom());
        const cacheKey = `${feature.properties.id}:${feedLon}:${feedLat}`;
        let verdict = peakSnapCache.get(cacheKey);
        if (!verdict || verdict.zoom < zoom) {
            const climbed = climbToLocalSummit(feature);
            if (climbed) {
                verdict = { zoom, lon: climbed.lon, lat: climbed.lat };
            } else if (!verdict) {
                // An unreadable start is missing data, not a verdict — leave
                // the dot at the feed position and let the next batch retry.
                return feature;
            }
        // An unreadable climb with a stale verdict means zooming in outran
        // the finer DEM tile: hold the stale verdict (its zoom stays old,
        // so the next batch re-climbs once the tile loads) rather than
        // hopping to the feed coordinates and back off the summit.
        }
        // Delete-then-set refreshes recency: the cache trims from the oldest
        // end, and dots still on screen must never be the ones trimmed.
        peakSnapCache.delete(cacheKey);
        peakSnapCache.set(cacheKey, verdict);
        while (peakSnapCache.size > PEAK_SNAP_CACHE_LIMIT) {
            peakSnapCache.delete(peakSnapCache.keys().next().value);
        }
        return verdict.lon === feedLon && verdict.lat === feedLat
            ? feature
            : { ...feature, geometry: { type: 'Point', coordinates: [verdict.lon, verdict.lat] } };
    };

    const setPeakData = (features: PeakFeature[]) => {
        const merged = focusPeakFeature
            ? [focusPeakFeature, ...features
                .filter(feature => feature.properties.id !== focusPeakFeature!.properties.id)
                .slice(0, PEAK_MARKERS.maxCount - 1)]
            : features;
        const nextPeakFeatures = merged.map(snapToLocalSummit) as PeakFeature[];
        setSourceData(PEAK_MARKERS.sourceId, {
            type: 'FeatureCollection', features: nextPeakFeatures
        }, {
            onSuccess: terrainMap => {
                peakFeatures = nextPeakFeatures;
                const hasDomMarkers = replacePeakMarkers(nextPeakFeatures, terrainMap);
                setLayerVisibility(PEAK_MARKERS.layerId, !hasDomMarkers, terrainMap);
                // A popup never outlives the dot it points at. An unchanged dot
                // survives a settle, so its popup does too.
                if (peakPopup && !(peakPopupKey && peakMarkerIndex.has(peakPopupKey))) {
                    try { peakPopup.remove(); } catch (error) { /* Already detached. */ }
                    peakPopup = null;
                }
                // Keep the hover cursor honest when dots refresh or clear
                // under a resting pointer.
                if (peakPointerPoint) updatePointer(peakPointerPoint);
            },
            onFailure: error => {
                peakFeatures = [];
                replacePeakMarkers([], map!);
                setLayerVisibility(PEAK_MARKERS.layerId, false);
                console.warn('Better Peakbagger: 3D peak update failed', error);
            }
        });
    };

    // The visible bounds, clamped to boundsFactor × the straight-down viewport
    // around the camera center so a pitched camera never asks for the horizon.
    const peakRequestBounds = () => {
        const rawBounds = map!.getBounds();
        const center = map!.getCenter();
        const canvas = typeof map!.getCanvas === 'function' ? map!.getCanvas() : null;
        const width = canvas ? (canvas.clientWidth || canvas.width) : 0;
        const height = canvas ? (canvas.clientHeight || canvas.height) : 0;
        if (!rawBounds || !center || !(width > 0) || !(height > 0)) return null;
        const degreesPerPixel = 360 / (512 * Math.pow(2, map!.getZoom()));
        const halfLon = (width * degreesPerPixel * PEAK_MARKERS.boundsFactor) / 2;
        const halfLat = (height * degreesPerPixel * PEAK_MARKERS.boundsFactor) / 2
            * Math.cos(center.lat * Math.PI / 180);
        const round = (value: number) => Math.round(value * 1e4) / 1e4;
        const bounds = {
            miny: round(Math.max(rawBounds.getSouth(), center.lat - halfLat)),
            maxy: round(Math.min(rawBounds.getNorth(), center.lat + halfLat)),
            minx: round(Math.max(rawBounds.getWest(), center.lng - halfLon)),
            maxx: round(Math.min(rawBounds.getEast(), center.lng + halfLon))
        };
        return bounds.miny < bounds.maxy && bounds.minx < bounds.maxx ? bounds : null;
    };

    const requestPeaks = () => {
        if (!map || !loaded || suspended) return;
        try {
            if (map.getZoom() < PEAK_MARKERS.minZoom) {
                peaksRequestId++;
                lastPeaksBoundsKey = null;
                setPeakData([]);
                return;
            }
            if (peaksUnavailable || peaksLimitedUntil > Date.now()) return;
            const bounds = peakRequestBounds();
            if (!bounds) return;
            const key = JSON.stringify(bounds);
            if (key === lastPeaksBoundsKey) return;
            lastPeaksBoundsKey = key;
            peaksRequestId++;
            post('peaksRequest', { requestId: peaksRequestId, bounds });
        } catch (error) { /* Peak dots are an overlay; the terrain view never fails for them. */ }
    };

    const schedulePeaksRequest = () => {
        if (suspended) return;
        if (peaksDebounceTimer !== null) clearTimeout(peaksDebounceTimer);
        peaksDebounceTimer = setTimeout(() => {
            peaksDebounceTimer = null;
            requestPeaks();
        }, PEAK_MARKERS.debounceMs);
    };

    const cameraIsMoving = () => (['isMoving', 'isZooming', 'isRotating'] as const)
        .some(name => typeof map![name] === 'function' && map![name]());

    // Fetch the coarse elevation levels a tilt from here would ask for, so the
    // tilt itself finds them cached instead of stalling on a download. Runs only
    // while the camera is still, through the same cache loader MapLibre reads
    // through, so anything warmed here is a cache hit for the renderer later.
    const warmTiltTiles = async () => {
        if (!map || !loaded || suspended || !terrainCache || !terrainCacheWarmable || tiltWarmController) return;
        if (cameraIsMoving()) return;
        const now = Date.now();
        if (now - tiltWarmAt < TILT_WARM_MIN_INTERVAL_MS) return;

        const canvas = typeof map.getCanvas === 'function' ? map.getCanvas() : null;
        const width = canvas ? (canvas.clientWidth || canvas.width) : 0;
        const height = canvas ? (canvas.clientHeight || canvas.height) : 0;
        const zoom = map.getZoom();
        if (!(width > 0) || !(height > 0) || !Number.isFinite(zoom)) return;
        // The camera's own visible rectangle, so the warm set follows the pitched
        // view rather than a guess reconstructed from pitch and field of view.
        const visible = typeof map.getBounds === 'function' ? map.getBounds() : null;
        if (!visible) return;
        const bounds = {
            minLat: visible.getSouth(), maxLat: visible.getNorth(),
            minLon: visible.getWest(), maxLon: visible.getEast()
        };
        if (!Object.values(bounds).every(Number.isFinite)
            || !(bounds.maxLat > bounds.minLat)
            || !(bounds.maxLon > bounds.minLon)
            || bounds.maxLon - bounds.minLon > TILT_WARM_MAX_LON_SPAN) return;

        const fresh = TerrainTiles.tilesForView({
            bounds,
            zoom,
            viewport: { width, height },
            // Not the fitBounds cap: the level here is the one the live camera is
            // rendering, which may be deeper than an opening view ever is.
            maxZoom: TERRAIN_SOURCE_MAX_ZOOM,
            cap: TILT_WARM_TILE_CAP,
            levelOffsets: TILT_WARM_LEVEL_OFFSETS,
            expand: TILT_WARM_VIEW_EXPAND,
            expandStep: TILT_WARM_VIEW_EXPAND_STEP,
            capPolicy: TerrainTiles.CAP_POLICY.SHED_FINEST
        } as unknown as Parameters<typeof TerrainTiles.tilesForView>[0]).map(tile => ({ tile, key: `${tile.z}/${tile.x}/${tile.y}` }))
            .filter(entry => !tiltWarmedTiles.has(entry.key));
        if (!fresh.length) return;
        tiltWarmAt = now;

        const token = map;
        const cache = terrainCache;
        const controller = new AbortController();
        tiltWarmController = controller;
        let next = 0;
        const worker = async () => {
            while (next < fresh.length) {
                const { tile, key } = fresh[next++];
                // A gesture that starts mid-warm must not compete for bandwidth
                // with the tiles the user is actually waiting for.
                if (controller.signal.aborted || map !== token || suspended || cameraIsMoving()) return;
                tiltWarmedTiles.add(key);
                try {
                    await cache.load({ url: `${TerrainCache.PROTOCOL}://${tile.z}/${tile.x}/${tile.y}.webp` }, controller);
                } catch (error) {
                    // A failed warm stays retryable on a later settle — but a
                    // tile the provider says does not exist is a settled answer,
                    // and retrying it every time the camera rests would spend a
                    // donated server's bandwidth on ground it does not cover.
                    if (map === token && !TerrainCache.isMissingTile(error)) tiltWarmedTiles.delete(key);
                }
            }
        };
        await Promise.all(Array.from({ length: TILT_WARM_CONCURRENCY }, worker));
        if (tiltWarmController === controller) tiltWarmController = null;
        if (map !== token) return;
        while (tiltWarmedTiles.size > TILT_WARM_MEMORY_LIMIT) {
            tiltWarmedTiles.delete(tiltWarmedTiles.values().next().value);
        }
    };

    const scheduleTiltWarm = () => {
        if (!terrainCacheWarmable || suspended) return;
        if (tiltWarmTimer !== null) clearTimeout(tiltWarmTimer);
        tiltWarmTimer = setTimeout(() => {
            tiltWarmTimer = null;
            void warmTiltTiles();
        }, TILT_WARM_IDLE_MS);
    };

    const applyPeaks = (data: FrameData) => {
        if (!map || !loaded || suspended) return;
        if (map.getZoom() < PEAK_MARKERS.minZoom) return;
        if (data.unavailable === true) {
            // This surface has no peak feed (e.g. group maps): stop asking.
            peaksUnavailable = true;
            setPeakData([]);
            return;
        }
        // Only the newest request may answer; stale replies are dropped.
        if (data.requestId !== peaksRequestId) return;
        if (data.rateLimited === true) {
            const now = Date.now();
            const retryAt = Number.isFinite(data.retryAt) && (data.retryAt as number) > now && (data.retryAt as number) <= now + 86400_000 ? data.retryAt as number : null;
            peaksLimitedUntil = retryAt || now + 60000;
            lastPeaksBoundsKey = null;
            showNotice(`${limitMessage('Peakbagger', retryAt)} ${peakFeatures.length ? 'Showing the last loaded peaks.' : 'Nearby peaks could not be loaded.'}`);
            return;
        }
        peaksLimitedUntil = 0;
        setPeakData(validatePeaks(data.peaks) || []);
    };

    // The same white name-link bubble the 2D markers open, rebuilt from
    // validated fields only: the link target is derived from the integer peak
    // id, never from received markup.
    const showPeakPopup = (feature: PeakFeature) => {
        peakPopupKey = JSON.stringify(feature);
        const properties = (feature && feature.properties) || {};
        const id = properties.id;
        const name = properties.name;
        const coordinates = feature && feature.geometry && feature.geometry.coordinates;
        if (!Number.isInteger(id) || id === 0 || typeof name !== 'string' || !name
            || !Array.isArray(coordinates) || !parentOrigin
            || !maplibre || typeof maplibre.Popup !== 'function') return;
        if (peakPopup) {
            try { peakPopup.remove(); } catch (error) { /* Already detached. */ }
            peakPopup = null;
        }
        if (routePopup) {
            try { routePopup.remove(); } catch (error) { /* Already detached. */ }
            routePopup = null;
        }
        const content = document.createElement('div');
        content.className = 'bpb-peak-popup';
        const link = document.createElement('a');
        link.href = `${parentOrigin}/peak.aspx?pid=${id}`;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = name;
        content.append(link);
        peakPopup = new maplibre.Popup({
            closeButton: true,
            closeOnClick: true,
            maxWidth: '280px',
            offset: PEAK_MARKERS.ring.radius + PEAK_MARKERS.ring.strokeWidth
        })
            .setLngLat([coordinates[0], coordinates[1]])
            .setDOMContent(content)
            .addTo(map!);
    };

    const showRoutePopup = (feature: MapLibre.MapGeoJSONFeature, lngLat: LngLat) => {
        const properties = (feature && feature.properties) || {};
        const id = Number(properties.ascentId);
        const label = properties.label;
        const position = lngLat && Number.isFinite(lngLat.lng) && Number.isFinite(lngLat.lat)
            ? [lngLat.lng, lngLat.lat]
            : null;
        if (!Number.isInteger(id) || (id as number) <= 0 || (id as number) > 1e9
            || typeof label !== 'string' || !label || !position || !parentOrigin
            || !maplibre || typeof maplibre.Popup !== 'function') return;
        if (peakPopup) {
            try { peakPopup.remove(); } catch (error) { /* Already detached. */ }
            peakPopup = null;
        }
        if (routePopup) {
            try { routePopup.remove(); } catch (error) { /* Already detached. */ }
            routePopup = null;
        }
        const content = document.createElement('div');
        content.className = 'bpb-route-popup';
        const link = document.createElement('a');
        link.href = `${parentOrigin}/climber/ascent.aspx?aid=${id}`;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = label;
        content.append(link);
        routePopup = new maplibre.Popup({ closeButton: true, closeOnClick: true, maxWidth: '420px' })
            .setLngLat(position as [number, number])
            .setDOMContent(content)
            .addTo(map!);
    };

    const createTerrain = (data: FrameData & TerrainFrameData) => {
        if (map || mapElement) return;
        snowStations = readSnotelMapStations(data.snowStations) || [];
        snowConditions = new Set(Array.isArray(data.conditions) ? data.conditions.filter((id: string) => snowStations.some(station => station.id === id)) : []);
        const route = validateRoute(data.routeSegments, data.routeColors, data.routeLinks, data.routeTracks);
        const focus = validateFocus(data.focus, data.focusZoom);
        const requestedCamera = terrainCamera.toMapLibre(data.camera);
        routeHasFeatureColors = Boolean(route && route.hasFeatureColors);
        routeHasTrackIds = Boolean(route && route.hasTrackIds);
        hoveredRouteTrack = null;
        const cacheLimitMb = settingsSchema.terrainCacheLimitMb(data.cacheLimitMb);
        if ((!route && !focus) || !maplibre || !globalThis.chrome?.runtime?.getURL) {
            fail('unavailable');
            return;
        }

        const focusPeak = focus ? validatePeaks([data.focusPeak]) : null;
        focusPeakFeature = focusPeak && focusPeak.length === 1
            && Math.abs(focusPeak[0].geometry.coordinates[0] - focus!.center[0]) < 1e-6
            && Math.abs(focusPeak[0].geometry.coordinates[1] - focus!.center[1]) < 1e-6
            ? focusPeak[0]
            : null;

        activeRouteStyle = validateStyle(data.routeStyle);
        activeTheme = data.theme === 'dark' ? 'dark' : 'light';

        resolveBasemaps(data);
        userPickedBasemap = false;
        pendingBasemapSelection = null;

        mapElement = document.createElement('div');
        mapElement.id = 'bpb-terrain-map';
        mapElement.dataset.theme = activeTheme;
        setZoomControl(data.zoomControl);
        mapElement.setAttribute('role', 'region');
        mapElement.setAttribute('aria-label', 'Interactive 3D terrain map');
        const weatherRoot = mapElement;
        const dismissWeatherMenu = () => { if (mapElement === weatherRoot) post('locationDismiss'); };
        weatherRoot.addEventListener('pointerdown', dismissWeatherMenu, { capture: true, passive: true });
        weatherRoot.addEventListener('wheel', dismissWeatherMenu, { capture: true, passive: true });

        const canvas = document.createElement('div');
        canvas.id = 'bpb-terrain-canvas';
        normalizeControlPrimaryDrag(canvas);

        const controls = document.createElement('div');
        controls.className = 'bpb-terrain-controls';
        // Peakbagger's native control is a boxed select; 3D wears the same one
        // so the control does not change when the map changes mode.
        const pickerBox = document.createElement('div');
        pickerBox.className = 'bpb-terrain-picker-box';
        const picker = document.createElement('select');
        picker.className = 'bpb-terrain-picker';
        picker.setAttribute('aria-label', 'Base map');
        picker.addEventListener('change', () => selectBasemap(picker.value));
        pickerElement = picker;
        const notice = document.createElement('p');
        notice.className = 'bpb-terrain-notice';
        notice.setAttribute('role', 'status');
        notice.hidden = true;
        noticeElement = notice;
        pickerBox.append(picker);
        controls.append(pickerBox, notice);
        renderPicker();

        // Scroll zooms directly, matching the native 2D map. Pan and tilt are
        // still not discoverable, so briefly teach those gestures without
        // permanently covering the map or its attribution.
        const hint = document.createElement('p');
        hint.className = 'bpb-terrain-hint';
        hint.textContent = 'Drag to pan · scroll to zoom · right-drag to tilt';
        hint.hidden = true;
        gestureHintElement = hint;

        const status = document.createElement('p');
        status.className = 'bpb-terrain-status';
        status.setAttribute('role', 'status');
        status.textContent = 'Loading terrain…';
        mapElement.append(canvas, controls, hint, status);
        document.body.append(mapElement);
        reservePickerWidth();

        try {
            maplibre.setWorkerUrl(chrome.runtime.getURL('vendor/maplibre-gl-worker.mjs'));
            terrainCache = TerrainCache.create({ limitMb: cacheLimitMb } as Parameters<typeof TerrainCache.create>[0]);
            terrainCacheWarmable = cacheLimitMb > 0;
            const cacheOwner = terrainCache;
            const recordDem = (url: string, outcome: string) => {
                if (terrainCache !== cacheOwner) return;
                demOutcomes.delete(url); demOutcomes.set(url, outcome);
                if (demOutcomes.size > 1000) demOutcomes.delete(demOutcomes.keys().next().value);
            };
            maplibre.addProtocol(TerrainCache.PROTOCOL, (parameters, controller) =>
                cacheOwner.load(parameters, controller).then(result => {
                    recordDem(parameters.url, 'data'); return result;
                }, error => {
                    if (TerrainCache.isMissingTile(error)) recordDem(parameters.url, 'missing');
                    throw error;
                }));
            terrainProtocolRegistered = true;
            maplibre.addProtocol(VECTOR_PROTOCOL, (parameters, controller) => {
                const owner = map, basemap = vectorChoice, token = vectorSwapToken;
                if (!basemap) return Promise.reject(Object.assign(new Error('Vector map removed.'), { name: 'AbortError' }));
                const isCurrent = () => map === owner && vectorChoice === basemap && vectorSwapToken === token;
                const obsolete = (error?: RateLimitedError) => Object.assign(new Error('Vector map replaced.'), { name: 'AbortError',
                    ...(error?.status === 429 ? { status: 429, retryAt: error.retryAt } : {}) });
                vectorRequests.add(controller);
                return createVectorMapRequest({ basemap, onRateLimit(error) {
                    vectorCooldowns.set(basemap.id, Math.max(vectorCooldowns.get(basemap.id) || 0, readRetryAt(error.retryAt) || Date.now() + 300000));
                    if (map !== owner || vectorChoice !== basemap) return;
                    swapBasemap(-1); showNotice(limitMessage(basemap.provider, vectorCooldowns.get(basemap.id)));
                } })(parameters, controller).then(result => {
                    if (!isCurrent()) throw obsolete();
                    return result;
                }, error => {
                    // The limit callback already applies provider policy and
                    // can itself replace the map. Never forward its late error
                    // (or an old HTTP/parse outcome) into the replacement graph.
                    throw isCurrent() ? error : obsolete(error);
                }).finally(() => vectorRequests.delete(controller));
            });
            // Start at the live 2D camera when one was available; otherwise
            // route views frame the track and Peak pages center on their summit.
            // Initialising at a placeholder camera and moving only after 'load'
            // would fetch and mesh a throwaway tileset the user never sees.
            const initialCamera = requestedCamera
                || (route
                    ? {
                        bounds: route.bounds,
                        fitBoundsOptions: { padding: 46, maxZoom: 15.5, pitch: 60, bearing: 0 }
                    }
                    : { center: focus!.center, zoom: focus!.zoom });
            map = new maplibre.Map({
                container: canvas,
                // A raster drape must never gate MapLibre's initial `load`:
                // throttled or pending provider tiles can otherwise hold the
                // entire 3D surface behind the page timeout. Add it only after
                // the terrain style is ready, like every live picker swap.
                style: terrainStyle(activeTheme) as unknown as MapLibre.StyleSpecification,
                ...initialCamera,
                pitch: 60,
                bearing: 0,
                maxPitch: 80,
                maxZoom: 18,
                attributionControl: false,
                fadeDuration: 0,
                // MapLibre 6 defaults this to 4, which changes source
                // overscaling and queryRenderedFeatures results. Preserve the
                // v5 behavior for this migration; LOD changes need their own
                // measured decision.
                zoomLevelsToOverscale: undefined,
                // Tilting a few degrees and tilting back is the most common
                // gesture in this view, and MapLibre's stock retention (5x the
                // on-screen tile count per source) can evict the tiles of the
                // pitch just left. Keeping 8x makes the reversal a cache hit.
                // The cost is memory and it is bounded: retention is a multiple
                // of the *visible* tile count, measured by terrain:lod at 96
                // rather than 60 retained elevation tiles for an 1100x700 frame.
                maxTileCacheZoomLevels: TILE_CACHE_ZOOM_LEVELS,
                transformRequest: (url: string, resourceType?: MapLibre.ResourceType) => {
                    if (!(vectorInstalling || vectorActive)) return { url };
                    if (vectorChoice && TerrainStyle.providerUrl(url, { basemap: vectorChoice })) {
                        return { url: vectorRequestUrl(url, vectorChoice), credentials: 'omit', referrerPolicy: 'no-referrer' } as unknown as MapLibre.RequestParameters;
                    }
                    let parsed;
                    try { parsed = new URL(url); } catch { return { url }; }
                    if (['Source', 'Tile', 'Glyphs', 'SpriteImage', 'SpriteJSON'].includes(resourceType as string)
                        && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) {
                        throw new Error('Vector basemap requested an unapproved provider origin.');
                    }
                    return { url };
                }
            } as unknown as MapLibre.MapOptions);
            const terrainMap = map;
            // Register the failure route before controls or canvas inspection:
            // MapLibre 6 reports WebGL2 initialization through its error event,
            // and no setup step may race ahead and leave the host on a spinner.
            terrainMap.on('error', (mapError: unknown) => {
                const event = mapError as MapErrorEvent;
                if (map !== terrainMap) return;
                if (event?.error?.name === 'AbortError') return;
                if (event?.sourceId?.startsWith(VECTOR_PREFIX) && (!vectorChoice
                    || !vectorInstalling && !vectorSourceIds.includes(event.sourceId))) return;
                if (event?.error?.status === 429) {
                    const source = event.sourceId || '';
                    if (source.startsWith('bpb-overlay-')) {
                        overlays?.tileError(source, event.error);
                        return;
                    }
                    if (source === 'terrain' && !loaded) { fail('elevation-rate-limit'); return; }
                    const service = source === 'basemap' ? activeBasemap?.name || 'Map provider'
                        : source.startsWith(VECTOR_PREFIX) ? vectorChoice?.provider || 'Vector provider'
                            : source === 'terrain' ? 'Mapterhorn' : 'Map service';
                    if (source === 'basemap' || source.startsWith(VECTOR_PREFIX)) swapBasemap(-1);
                    showNotice(limitMessage(service, event.error.retryAt));
                    return;
                }
                if (event && event.sourceId === 'basemap') {
                    // Authentication/policy denials apply even when a cached
                    // tile previously rendered. Cancel the denied source and
                    // expose a retry, rather than silently retaining holes.
                    if (event.error?.status === 401 || event.error?.status === 403) {
                        if (activeBasemap) markBasemapFailed(activeBasemapIndex);
                        return;
                    }
                    basemapErrored = true;
                    basemapChecked = false;
                    return;
                }
                if (event?.sourceId?.startsWith('bpb-overlay-')) {
                    overlays?.tileError(event.sourceId, event.error);
                    return;
                }
                if (event?.sourceId?.startsWith(VECTOR_PREFIX) || vectorChoice && TerrainStyle.providerUrl(event?.error?.url, { basemap: vectorChoice })) {
                    const name = vectorChoice?.name || 'Vector map';
                    swapBasemap(-1);
                    showNotice(`${name} is unavailable right now. Showing terrain only.`);
                    return;
                }
                // Loaded source errors are ordinary network gaps and remain
                // fail-open. A source-less error is a renderer/style failure,
                // which cannot recover into a trustworthy interactive map.
                if (loaded) {
                    if (!event || !event.sourceId) fail('renderer');
                    return;
                }
                // Before load the elevation source is the only one in the style,
                // so a boot failure is usually its. Whether the provider can be
                // reached is not a fact about the browser, and saying otherwise
                // sends the user to check a GPU that is working: name the source
                // that failed instead. A missing tile never lands here — the
                // protocol reports its 404 status and MapLibre falls back to a
                // coarser level rather than raising an error at all.
                fail(event && event.sourceId ? 'elevation' : 'maplibre');
            });
            rendererCanvas = typeof terrainMap.getCanvas === 'function' ? terrainMap.getCanvas() : null;
            if (rendererCanvas && typeof rendererCanvas.addEventListener === 'function') {
                contextLostHandler = (event: Event) => {
                    if (map !== terrainMap) return;
                    // We are abandoning this renderer and falling back to the
                    // native map, so suppress MapLibre's competing restoration
                    // attempt before tearing its canvas down.
                    if (event && typeof event.preventDefault === 'function') event.preventDefault();
                    fail('renderer');
                };
                rendererCanvas.addEventListener('webglcontextlost', contextLostHandler);
            }
            // Match Leaflet's flush bottom-right credits. Navigation has its
            // own measured anchor, so wrapping credits cannot move its buttons.
            terrainMap.addControl(new maplibre.NavigationControl({ showCompass: false }), 'bottom-right');
            terrainMap.addControl(new maplibre.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-left');
            attributionControl = new maplibre.AttributionControl({ compact: false }); attributionProvider = false;
            terrainMap.addControl(attributionControl, 'bottom-right');
            terrainMap.addControl({ onAdd: () => hint, onRemove: () => hint.remove() }, 'bottom-left');
            const logo = document.createElement('a'); logo.className = 'maplibregl-ctrl bpb-terrain-maptoolkit-logo';
            logo.href = 'https://www.maptoolkit.org/'; logo.setAttribute('aria-label', 'Maptoolkit'); logo.hidden = true;
            logo.target = '_blank'; logo.rel = 'noopener noreferrer';
            logo.style.backgroundImage = `url("${chrome.runtime.getURL('images/maptoolkit-attribution.png')}")`;
            maptoolkitLogo = logo;
            terrainMap.addControl({ onAdd: () => logo, onRemove: () => logo.remove() }, 'bottom-left');
            positionCreditControls();
            // A raster tile that loads fires a 'source' data event carrying the
            // tile. One such event proves the drape can render, so a handful of
            // later tile failures must not tear the whole layer down.
            terrainMap.on('data', (event: MapErrorEvent) => {
                if (map === terrainMap && event && event.sourceId === 'basemap'
                    && event.dataType === 'source' && event.tile) basemapContentLoaded = true;
            });
            // Decide the drape's fate once, after the first full settle: drop it
            // only when it errored and never loaded a single tile (an entire
            // layer blocked by CORS), but keep it through partial coverage gaps.
            terrainMap.on('idle', () => {
                if (map !== terrainMap || !loaded || suspended) return;
                // A view whose every elevation tile was absent has no surface to
                // render. MapLibre draws that as a flat plane at sea level, which
                // is a far worse answer than 2D: it looks like a working 3D map of
                // a mountain that has been paved. Decide once, after the first
                // full settle, so a view still fetching is never mistaken for one
                // the provider does not cover.
                if (!elevationChecked) {
                    elevationChecked = true;
                    const bounds = demOutcomes.size ? terrainMap.getBounds() : null;
                    const outcomes = [...demOutcomes].filter(([url]) => {
                        const match = /^bpb-dem:\/\/(\d+)\/(\d+)\/(\d+)\.webp$/.exec(url);
                        if (!match) return false;
                        const [, z, x, y] = match.map(Number);
                        return x >= TerrainTiles.lonToTileX(bounds!.getWest(), z) && x <= TerrainTiles.lonToTileX(bounds!.getEast(), z)
                            && y >= TerrainTiles.latToTileY(bounds!.getNorth(), z) && y <= TerrainTiles.latToTileY(bounds!.getSouth(), z);
                    }).map(([, outcome]) => outcome);
                    if (outcomes.includes('missing') && !outcomes.includes('data')) {
                        fail('coverage');
                        return;
                    }
                }
                if (basemapChecked) return;
                if (!basemapErrored && !basemapContentLoaded) return;
                basemapChecked = true;
                if (activeBasemap && basemapErrored && !basemapContentLoaded) markBasemapFailed(activeBasemapIndex);
            });

            terrainMap.once('load', () => {
                if (map !== terrainMap || !mapElement) return;
                removeLoadTimer();
                // The inline style is never replaced (see addVectorBasemap), so
                // the elevation source outlives every drape swap and this is the
                // only place it needs tuning.
                applyTerrainLod();
                terrainMap.addSource('bpb-route', {
                    type: 'geojson',
                    data: (route ? route.geojson : { type: 'FeatureCollection', features: [] }) as GeoJSON.GeoJSON
                });
                terrainMap.addLayer({
                    id: 'bpb-route-casing', type: 'line', source: 'bpb-route',
                    layout: { 'line-join': 'round', 'line-cap': 'round' },
                    paint: { 'line-color': activeRouteStyle.casingColor, 'line-width': activeRouteStyle.casingWidth }
                });
                terrainMap.addLayer({
                    id: 'bpb-route', type: 'line', source: 'bpb-route',
                    layout: { 'line-join': 'round', 'line-cap': 'round' },
                    paint: { 'line-color': routeLineColor(activeRouteStyle), 'line-width': activeRouteStyle.width }
                });
                terrainMap.addSource(PEAK_MARKERS.sourceId, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
                for (const layer of buildPeakLayers()) terrainMap.addLayer(layer as MapLibre.AddLayerObject);
                setPeakData([]);
                // Click and hover go through the screen-space hit test —
                // never layer-scoped events, which die on a pitched terrain
                // camera (see peakFeatureAt).
                terrainMap.on('click', (event: MapMouseEvent) => {
                    if (map !== terrainMap || !event) return;
                    if (searchPin.click(event)) return;
                    const feature = peakFeatureAt(event.point);
                    if (feature) showPeakPopup(feature);
                    else {
                        const routeFeature = routeLinkIn(routeFeaturesAt(event.point));
                        if (routeFeature) showRoutePopup(routeFeature, event.lngLat);
                    }
                });
                terrainMap.on('contextmenu', (event: MapMouseEvent) => {
                    if (map !== terrainMap || !event?.lngLat || !event.originalEvent) return;
                    post('locationContext', { latitude: event.lngLat.lat, longitude: event.lngLat.wrap().lng,
                        x: event.originalEvent.clientX, y: event.originalEvent.clientY });
                });
                terrainMap.getCanvas?.()?.addEventListener?.('keydown', (event: KeyboardEvent) => {
                    if (map !== terrainMap || !event.isTrusted
                        || !(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return;
                    const center = terrainMap.getCenter(), rect = terrainMap.getCanvas().getBoundingClientRect();
                    event.preventDefault(); event.stopPropagation();
                    post('locationContext', { latitude: center.lat, longitude: center.wrap().lng, keyboard: true,
                        x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
                });
                terrainMap.on('mousemove', (event: MapMouseEvent) => {
                    if (map === terrainMap && event && event.point) schedulePointerUpdate(event.point);
                });
                terrainMap.on('mouseout', () => {
                    if (map !== terrainMap) return;
                    peakPointerPoint = null;
                    setRouteHover(null);
                    const mapCanvas = typeof terrainMap.getCanvas === 'function' ? terrainMap.getCanvas() : null;
                    if (mapCanvas) mapCanvas.style.cursor = '';
                });
                terrainMap.addSource('bpb-highlight', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
                terrainMap.addLayer({
                    id: 'bpb-highlight', type: 'circle', source: 'bpb-highlight',
                    paint: { 'circle-radius': 8, 'circle-color': HIGHLIGHT_COLORS.distance, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 }
                });
                searchPin.install(terrainMap);
                terrainMap.on('moveend', () => {
                    if (map !== terrainMap || suspended) return;
                    overlays?.refresh();
                    postOverlayView();
                    const camera = terrainCamera.fromMapLibre(terrainMap);
                    if (camera) post('camera', { camera });
                    schedulePeaksRequest();
                    scheduleTiltWarm();
                    // A scroll-zoom moves the map under a resting pointer, so
                    // the track it is over can change without a mouse event.
                    if (peakPointerPoint) schedulePointerUpdate(peakPointerPoint);
                });
                terrainMap.on('move', () => {
                    if (map === terrainMap && !suspended) scheduleView();
                });
                terrainMap.on('movestart', () => {
                    cancelTiltWarm();
                    if (map === terrainMap && !suspended) post('layerMoveStart', {});
                });
                loaded = true;
                if (!snowMarkers.replace(terrainMap, snowStations)) showNotice('SNOTEL stations could not be drawn. Toggle SNOTEL to try again.');
                try {
                    if (pendingBasemapSelection !== null) {
                        if (swapBasemap(pendingBasemapSelection)) userPickedBasemap = true;

                    } else if (initialVectorBasemap) {
                        swapBasemap(initialVectorBasemap.id);
                    } else if (activeBasemap) {
                        addBasemapLayer(activeBasemap);
                    }
                } catch (error) {
                    fail('maplibre');
                    return;
                } finally {
                    pendingBasemapSelection = null;
                }
                overlays = createTerrainOverlays({ map: terrainMap, maplibre, document, post });
                installLentDrape();
                renderPicker();
                postOverlayView();
                setTheme(activeTheme);
                status.remove();
                mapElement.style.pointerEvents = 'auto';
                armGestureHintDismissal();
                post('loaded', {
                    navTop: measureNavTop(),
                    camera: terrainCamera.fromMapLibre(terrainMap)
                });
                postView();
                schedulePeaksRequest();
                scheduleTiltWarm();
            });

            loadTimer = createVisibleDeadline(document, TERRAIN_FRAME_LOAD_TIMEOUT_MS, () => fail('timeout'));
            if (typeof ResizeObserver === 'function') {
                resizeObserver = new ResizeObserver(() => {
                    // A parked frame is invisible; resumeTerrain resizes it once.
                    if (!map || suspended) return;
                    positionCreditControls();
                    map.resize();
                    // resize() re-allocates the canvas backing store, which the
                    // browser clears to transparent, and MapLibre only repaints
                    // on the next animation frame — so every drag step of the
                    // host page's resize handle would composite one blank frame
                    // and the 3D view flickers. ResizeObserver callbacks run
                    // before paint, so a synchronous redraw here refills the
                    // canvas before the browser ever shows it.
                    if (typeof map.redraw === 'function') map.redraw();
                    if (loaded) post('metrics', { navTop: measureNavTop() });
                });
                resizeObserver.observe(mapElement);
                const credits = mapElement.querySelector('.maplibregl-ctrl-attrib');
                if (credits) resizeObserver.observe(credits);
            }
        } catch (error) {
            fail('renderer');
        }
    };

    // Re-apply a fresh route/camera/theme to the parked (suspended) map instead
    // of rebuilding it. Returns false when there is no live map to resume, so
    // the caller boots fresh via createTerrain.
    const resumeTerrain = (data: FrameData & TerrainFrameData) => {
        if (!map || !loaded) return false;
        suspended = false;
        elevationChecked = false;
        const drapeBefore = drapedBasemapTiles, drapeProven = basemapContentLoaded;
        basemapChecked = basemapErrored = basemapContentLoaded = false;
        snowStations = readSnotelMapStations(data.snowStations) || [];
        snowConditions = new Set(Array.isArray(data.conditions) ? data.conditions.filter((id: string) => snowStations.some(station => station.id === id)) : []);
        if (!snowMarkers.replace(map, snowStations)) showNotice('SNOTEL stations could not be drawn. Toggle SNOTEL to try again.');
        const route = validateRoute(data.routeSegments, data.routeColors, data.routeLinks, data.routeTracks);
        const focus = validateFocus(data.focus, data.focusZoom);
        if (!route && !focus) {
            fail('unavailable');
            return true;
        }
        const requestedCamera = terrainCamera.toMapLibre(data.camera);
        routeHasFeatureColors = Boolean(route && route.hasFeatureColors);
        routeHasTrackIds = Boolean(route && route.hasTrackIds);
        // The resumed view starts under no pointer and with different features.
        hoveredRouteTrack = null;
        peakPointerPoint = null;

        const focusPeak = focus ? validatePeaks([data.focusPeak]) : null;
        focusPeakFeature = focusPeak && focusPeak.length === 1
            && Math.abs(focusPeak[0].geometry.coordinates[0] - focus!.center[0]) < 1e-6
            && Math.abs(focusPeak[0].geometry.coordinates[1] - focus!.center[1]) < 1e-6
            ? focusPeak[0]
            : null;

        // Route, style, and theme applied to the existing sources/layers.
        const routeSource = typeof map.getSource === 'function' ? map.getSource('bpb-route') : null;
        if (routeSource && typeof (routeSource as DataSource).setData === 'function') {
            setSourceData('bpb-route', route ? route.geojson : { type: 'FeatureCollection', features: [] }, {
                // Showing the previous trip's route is materially wrong. If
                // the live worker rejects the replacement, abandon this 3D
                // renderer and restore the authoritative native 2D map.
                onFailure: () => fail('renderer')
            });
        }
        if (routePopup) {
            try { routePopup.remove(); } catch (error) { /* Already detached. */ }
            routePopup = null;
        }
        setRoutePaint(data.routeStyle);
        setTheme(data.theme);
        setZoomControl(data.zoomControl);

        // Drape: keep the user's in-3D pick; otherwise re-resolve from the page
        // so a 2D layer change made while in 2D is reflected.
        if (!userPickedBasemap) {
            resolveBasemaps(data);
            // An unchanged raster drape keeps its loaded source across the mode switch.
            if (activeBasemap?.tiles[0] !== drapedBasemapTiles || !map.getSource('basemap')) {
                swapBasemap(initialVectorBasemap ? initialVectorBasemap.id : activeBasemapIndex);
            }
        }
        // A retained drape loads no new tile to prove itself; one later gap must
        // not read as a layer that never worked.
        if (drapeBefore && drapedBasemapTiles === drapeBefore) basemapContentLoaded = drapeProven;

        // The host may have resized while parked, and fitting below reads this size.
        if (typeof map.resize === 'function') map.resize();
        positionCreditControls();

        // Camera: the live 2D camera wins; else frame the route; else center the
        // focus. Pitch/bearing reset to the fresh-boot defaults either way.
        if (requestedCamera) {
            map.jumpTo({ ...requestedCamera, pitch: 60, bearing: 0 } as MapLibre.JumpToOptions);
        } else if (route) {
            map.fitBounds(route.bounds as unknown as MapLibre.LngLatBoundsLike, { padding: 46, maxZoom: 15.5, pitch: 60, bearing: 0, duration: 0 });
        } else {
            map.jumpTo({ center: focus!.center, zoom: focus!.zoom, pitch: 60, bearing: 0 } as MapLibre.JumpToOptions);
        }

        // Peaks: clear stale dots (keeping the focus peak) and refetch for the
        // new view.
        peaksUnavailable = false;
        peaksLimitedUntil = 0;
        lastPeaksBoundsKey = null;
        setPeakData([]);
        schedulePeaksRequest();
        // A jumpTo/fitBounds with duration 0 does not always emit 'moveend', so
        // the resumed camera arms warming explicitly rather than relying on it.
        scheduleTiltWarm();

        // After the camera: a pan in 2D leaves the parked sources loaded for the old
        // view, so only the next settle can say whether the stand-in is still needed.
        installLentDrape();
        // Resizing clears the canvas until the next frame; refill it before reveal.
        if (typeof map.redraw === 'function') map.redraw();
        // A parked renderer can preserve a user-selected base without swapping
        // it. Republish its choices before the outer menu switches back to 3D.
        renderPicker();
        post('loaded', {
            navTop: measureNavTop(),
            camera: terrainCamera.fromMapLibre(map)
        });
        postView();
        return true;
    };

    window.addEventListener('message', event => {
        const data = event.data;
        if (event.source !== window.parent || !isPeakbaggerPageOrigin(event.origin)
            || !data || data[FRAME_MESSAGE_TAG] !== true || data.dir !== 'toFrame') return;
        if (data.type === 'drape') {
            // Can outrun the launch's asynchronous authorization, so it waits
            // here until that launch's map is ready to take it.
            const paint = readVectorPaint(data), { bitmap } = data;
            if (typeof ImageBitmap !== 'function' || !(bitmap instanceof ImageBitmap)) return;
            dropLentDrape();
            if (!paint) { bitmap.close(); return; }
            lentDrape = { bitmap, paint, generation: data.generation };
            installLentDrape();
            return;
        }
        if (data.type === 'init' || data.type === 'resume') {
            const nextGeneration = data.generation === undefined
                ? null
                : Number.isSafeInteger(data.generation) && data.generation > 0
                    ? data.generation
                    : undefined;
            if (nextGeneration === undefined) return;
            const revision = ++authorizationRevision;
            const finishAuthorization = (allowed: boolean) => {
                if (!allowed || revision !== authorizationRevision) return;
                parentOrigin = event.origin;
                activeGeneration = nextGeneration;
                authorized = true;
                if (data.type === 'init') createTerrain(data);
                else if (!resumeTerrain(data)) createTerrain(data);
            };
            try {
                const decision = authorize({ token: data.activation, action: 'init' });
                if (decision && typeof decision.then === 'function') {
                    void decision.then(finishAuthorization, () => {});
                } else {
                    finishAuthorization(decision as unknown as boolean);
                }
            } catch {
                // Authorization failure is deliberately silent and starts no
                // renderer, cache, or provider request.
            }
            return;
        }
        if (activeGeneration !== null && data.generation !== activeGeneration) return;
        if (data.type === 'destroy') {
            authorizationRevision++;
            dropLentDrape();
            if (!authorized) return;
            removeTerrain();
            authorized = false;
            post('destroyed');
            activeGeneration = null;
            return;
        }
        if (!authorized) return;

        if (data.type === 'layers') {
            const snapshot = readLayerSnapshot(data.snapshot);
            if (loaded && snapshot && overlays?.update(snapshot)) postOverlayView();
        } else if (data.type === 'customTask') {
            if (loaded) void overlays?.customTask(data);
        } else if (data.type === 'layerAction') {
            if (data.action === 'basemap') {
                selectBasemap(data.selection);
            } else overlays?.action(data);
        } else if (data.type === 'suspend') suspendTerrain();
        else if (data.type === 'cameraRequest') {
            const camera = terrainCamera.fromMapLibre(map);
            if (camera && Number.isSafeInteger(data.requestId) && data.requestId > 0) {
                post('camera', { camera, requestId: data.requestId });
            }
        } else if (data.type === 'highlight') setHighlight(data.coordinates, data.series);
        else if (data.type === 'searchPin') {
            const message = readSearchPin(data);
            if (message) searchPin.set(loaded && !suspended ? message : { ...message, focus: false });
        }
        else if (data.type === 'resetNorth') {
            if (map && typeof map.easeTo === 'function') {
                map.easeTo({ bearing: 0, pitch: 0, duration: prefersReducedMotion() ? 0 : 600 });
            }
        } else if (data.type === 'snowStations') {
            const stations = readSnotelMapStations(data.snowStations);
            if (!stations) return;
            snowStations = stations;
            if (Array.isArray(data.conditions)) snowConditions = new Set(data.conditions.filter((id: string) => stations.some(station => station.id === id)));
            if (loaded && !snowMarkers.replace(map, stations)) showNotice('SNOTEL stations could not be drawn. Toggle SNOTEL to try again.');
            if (!stations.length) snowReveal.cancel();
            else if (loaded && data.reveal === true) snowReveal.show(stations, readSnotelMapOcclusions(data.occlusions));
        } else if (data.type === 'peaks') applyPeaks(data);
        else if (data.type === 'zoomControl') setZoomControl(data.zoomControl);
        else if (data.type === 'update') {
            if (data.routeStyle !== undefined) setRoutePaint(data.routeStyle);
            if (data.theme !== undefined) setTheme(data.theme);
        }
    });

    // A cached document can keep its authorized terrain map. Release overlay
    // transports before freezing, then request the bridge's latest snapshot.
    window.addEventListener('pagehide', () => overlays?.suspend());
    window.addEventListener('pageshow', event => { if (event.persisted && authorized && loaded) post('layerResume'); });

    // Escape leaves the 3D view, the way it leaves any full-bleed mode. This
    // frame is cross-origin to the Peakbagger page, so a key pressed while the
    // map holds focus is visible only here; ask the page to make its ordinary
    // return to 2D. An open popup is the nearer layer and closes first.
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !map || !loaded) return;
        // Native pickers and editable controls own their Escape interaction.
        // Closing a layer list must not also leave the terrain view.
        if ((event.target as Element | null)?.closest?.('select, input, textarea, [contenteditable]:not([contenteditable="false" i]), [role="combobox"], [role="slider"]')) return;
        if (snowMarkers.closePopup()) { event.preventDefault(); return; }
        if (peakPopup || routePopup) {
            event.preventDefault();
            for (const popup of [peakPopup, routePopup]) {
                try { popup?.remove(); } catch (error) { /* Already detached. */ }
            }
            peakPopup = null;
            routePopup = null;
            return;
        }
        event.preventDefault();
        post('exit');
    });

    // The iframe load event can fire before this listener is installed in
    // Chromium. Tell the bridge when it is safe to deliver the initial route.
    //
    // '*' is correct here and only here: the frame has not yet been told who
    // its parent is, and this message is a bare wake-up with no payload to
    // disclose. Every later post goes to the parentOrigin recorded above, and
    // the bridge likewise addresses this frame by its exact extension origin.
    window.parent.postMessage({
        [FRAME_MESSAGE_TAG]: true,
        dir: 'toParent',
        type: 'ready'
    }, '*');
};
