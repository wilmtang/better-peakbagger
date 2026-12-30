// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createEngineMap, isGpuInitializationError } from '../engine/create-map.ts';
import * as maplibre from 'maplibre-gl';
import type { MapMouseEvent, StyleSpecification } from 'maplibre-gl';
import { createVisibleDeadline } from '../../ui/visible-deadline.ts';
import { createTerrainSearchPin, TERRAIN_SEARCH_PIN_LAYER } from '../../terrain/terrain-search-pin.ts';
import { createSummitSnap } from '../../terrain/summit-snap.ts';
import { MAP_MAX_LATITUDE } from '../coordinate-parse.ts';
import type { InspectionPoint } from '../map-layer-inspection.ts';
import { readMapPoint } from '../map-location-menu.ts';
import { visibleInsets } from '../map-search-target.ts';
import { normalizeLongitude, PEAK_MAP_ZOOM, peakPageUrl, type MapPeak, type PeakBounds } from './peak-catalog.ts';
import { createPeakBasemaps, peakMapRequest, type BasemapStatus, type PeakBasemap } from './peak-map-basemaps.ts';
import { createPeakTerrain, type TerrainMode } from './peak-map-terrain.ts';

export type MapPoint = { lat: number; lon: number };
export type PeakMapCamera = { center: MapPoint; bounds: PeakBounds; zoom: number };
export type NamedMapSelection = { key: string; name: string; point: MapPoint; summitId: number | null };
export const isMapGPUError = (error: unknown) => isGpuInitializationError(maplibre, error);
interface RendererOptions {
    host: HTMLElement;
    start: MapPoint;
    zoom?: number;
    workerUrl: string;
    initialBasemap: PeakBasemap;
    baseCooldowns: Map<string, number>;
    terrainRetryAt: number;
    onReady: () => void;
    onStartupError: () => void;
    onLost: () => void;
    onMoving: (zoom: number, layout: boolean) => void;
    onCamera: (camera: PeakMapCamera) => void;
    onZoomBelowPeaks: () => void;
    onStatus: (status: BasemapStatus) => void;
    onBasemap: (choice: PeakBasemap, chosenAt: number | null) => void;
    onTerrain: (mode: TerrainMode, retryAt: number) => void;
    onBearing: (bearing: number) => void;
    onContext: (point: InspectionPoint, invoker: HTMLElement) => void;
    onPick: (ids: number[], point: InspectionPoint) => void;
    keepPointVisible: () => InspectionPoint | null;
}

const EMPTY_STYLE: StyleSpecification = { version: 8, sources: {}, layers: [] };
// Half of the 24 px mouse and 44 px touch targets the Peakbagger page map uses.
const hitRadius = (event: MouseEvent) => {
    const pointer = 'pointerType' in event && typeof event.pointerType === 'string' && event.pointerType
        ? event.pointerType : matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse';
    return pointer === 'mouse' ? 12 : 22;
};

function drawPoint(kind: 'inspection' | 'summit' | 'place') {
    const element = document.createElement('div');
    element.className = 'map-mark map-mark--' + kind;
    element.setAttribute('aria-hidden', 'true');
    // The name tag grows upward, so a wrapped name never covers its own dot.
    return new maplibre.Marker({ element, opacityWhenCovered: 1,
        ...kind === 'summit' ? { anchor: 'bottom' as const, offset: [0, -13] as [number, number] } : {} });
}

function createNameTag(map: maplibre.Map, canvas: HTMLCanvasElement) {
    const marker = drawPoint('summit'), element = marker.getElement();
    const link = document.createElement('a');
    link.target = '_blank'; link.rel = 'noopener noreferrer'; link.title = 'View on Peakbagger';
    // MapLibre cancels every context menu inside the map. Keep the browser's
    // link menu, except where a right-drag rotation ends on the tag and for
    // touch, where MapLibre's long press already inspects the point.
    link.addEventListener('contextmenu', event => {
        if (!map.isMoving() && !('pointerType' in event && event.pointerType === 'touch')) event.stopPropagation();
    });
    // Shift+click opens a window; MapLibre's box zoom would swallow the click.
    link.addEventListener('mousedown', event => { if (event.shiftKey) event.stopPropagation(); });
    /** A tag panned out of view must not take Tab focus. */
    const settle = () => {
        const tag = link.getBoundingClientRect(), view = canvas.getBoundingClientRect();
        const shown = tag.right > view.left && tag.left < view.right && tag.bottom > view.top && tag.top < view.bottom;
        link.tabIndex = shown || link === document.activeElement ? 0 : -1;
    };
    return {
        owns: (target: EventTarget | null) => target instanceof Node && link.contains(target),
        /** Only a summit has a Peakbagger page; other places keep a plain label. */
        show(name: string, point: MapPoint, summitId: number | null) {
            if (summitId === null) {
                element.setAttribute('aria-hidden', 'true');
                element.textContent = name;
            } else {
                element.removeAttribute('aria-hidden');
                link.href = peakPageUrl(summitId); link.textContent = name;
                // Repainting must not detach a focused link.
                if (link.parentElement !== element) element.replaceChildren(link);
            }
            marker.setLngLat([point.lon, point.lat]);
            if (!element.isConnected) marker.addTo(map);
            settle();
        },
        settle,
        hide() {
            const focused = element.contains(document.activeElement);
            marker.remove();
            if (focused) canvas.focus({ preventScroll: true });
        },
        dispose() { marker.remove(); },
    };
}

export function createPeakMapRenderer(options: RendererOptions) {
    const { host, start, workerUrl } = options;
    let active = true, ready = false, disposed = false, canPick = false, inspecting = false;
    let map: maplibre.Map;
    try {
        map = createEngineMap(maplibre, workerUrl, {
            container: host, style: EMPTY_STYLE, center: [start.lon, start.lat], zoom: options.zoom ?? PEAK_MAP_ZOOM,
            maxZoom: 19, maxPitch: 0, dragRotate: false, touchPitch: false, pitchWithRotate: true,
            trackResize: false, transformRequest: peakMapRequest,
        });
    } catch (error) {
        host.replaceChildren();
        throw error;
    }
    const canvas = map.getCanvas();
    let startup = createVisibleDeadline(host.ownerDocument, 15000, failStartup);
    function failStartup() {
        if (!active || ready || disposed) return;
        active = false; startup.clear(); options.onStartupError();
    }
    canvas.setAttribute('aria-label', 'Peak map. Use arrow keys to move and the context menu key to inspect the center.');
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    const markers = { inspection: drawPoint('inspection'), place: drawPoint('place') };
    const nameTag = createNameTag(map, canvas);
    const peakMarkers = new Map<number, maplibre.Marker>();
    let peaks: MapPeak[] = [], selected: number | null = null, searchInvoker: HTMLElement | null = null;
    let named: NamedMapSelection | null = null;
    const search = createTerrainSearchPin({
        reducedMotion: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
        post(_type, data) {
            const point = readMapPoint(data), source = searchInvoker ?? canvas;
            searchInvoker = null;
            if (point && active && ready) options.onContext(point, source);
        },
    });

    // In 3D a dot sits on the summit the terrain draws, so relief beside it
    // cannot cover it. Only a settled map picks that summit: a verdict lasts
    // until a closer zoom, so it must not come from a tile still on its way.
    // 2D draws no relief and keeps the database point.
    const summitSnap = createSummitSnap();
    const dotPositions = () => {
        const terrainShown = map.getTerrain() !== null, settled = terrainShown && map.loaded() && !map.isMoving();
        return ({ id, longitude: lon, latitude: lat }: MapPeak): MapPoint =>
            settled ? summitSnap.snap(map, { id, lon, lat }) : terrainShown ? summitSnap.held({ id, lon, lat }) : { lat, lon };
    };
    const paintPeaks = () => {
        if (!ready) return;
        const positionOf = dotPositions();
        const visible = map.getZoom() >= PEAK_MAP_ZOOM ? peaks : [];
        const ids = new Set(visible.map(peak => peak.id));
        const selectedDot = visible.find(peak => peak.id === selected && (!named
            || peak.latitude === named.point.lat && normalizeLongitude(peak.longitude) === normalizeLongitude(named.point.lon)));
        for (const [id, marker] of peakMarkers) if (!ids.has(id)) { marker.remove(); peakMarkers.delete(id); }
        for (const peak of visible) {
            const { lat, lon } = positionOf(peak);
            let marker = peakMarkers.get(peak.id);
            if (!marker) {
                const element = document.createElement('div');
                element.className = 'map-peak-dot'; element.dataset.peakId = String(peak.id);
                element.setAttribute('aria-hidden', 'true');
                // Use the native terrain map's billboard approach. A coplanar
                // circle can vanish into the mesh while layer queries still hit it.
                // A dot behind a mountain fades, as it does there.
                marker = new maplibre.Marker({ element, opacityWhenCovered: 0.2, subpixelPositioning: true })
                    .setLngLat([lon, lat]).addTo(map);
                peakMarkers.set(peak.id, marker);
            } else {
                const position = marker.getLngLat();
                if (position.lat !== lat || normalizeLongitude(position.lng) !== normalizeLongitude(lon)) marker.setLngLat([lon, lat]);
            }
            marker.getElement().dataset.selected = String(peak === selectedDot);
        }
        const ring = markers.place.getElement();
        if (named && !selectedDot) {
            ring.dataset.placeKey = named.key;
            ring.dataset.summit = String(named.summitId !== null);
            markers.place.setLngLat([named.point.lon, named.point.lat]);
            if (!ring.isConnected) markers.place.addTo(map);
        } else markers.place.remove();
        // The tag names the drawn dot, wherever that sits.
        if (named) nameTag.show(named.name, selectedDot ? positionOf(selectedDot) : named.point, named.summitId);
        else if (selectedDot) nameTag.show(selectedDot.name, positionOf(selectedDot), selectedDot.id);
        else nameTag.hide();
    };
    let levelling = false;
    /** Centres on a point by the shorter way round, at least at the dot threshold. */
    const centerOn = (point: MapPoint) => {
        const currentLongitude = map.getCenter().lng;
        map.jumpTo({ center: [currentLongitude + normalizeLongitude(point.lon - currentLongitude), point.lat],
            zoom: Math.max(map.getZoom(), PEAK_MAP_ZOOM), ...levelling ? { bearing: 0, pitch: 0 } : {} });
    };
    const camera = (): PeakMapCamera => {
        const bounds = map.getBounds(), center = map.getCenter();
        return { center: { lat: center.lat, lon: normalizeLongitude(center.lng) }, zoom: map.getZoom(), bounds: {
            west: bounds.getWest(), east: bounds.getEast(),
            south: Math.max(-MAP_MAX_LATITUDE, bounds.getSouth()), north: Math.min(MAP_MAX_LATITUDE, bounds.getNorth()),
        } };
    };
    map.once('load', () => {
        if (disposed) return;
        startup.clear();
        search.install(map);
        map.addControl(new maplibre.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-left');
        ready = true; paintPeaks();
        // The observer ignores resizes during startup, such as the side panel
        // that Load map reveals; measure the settled host once before use.
        if (active) { map.resize({ layout: true }); options.onReady(); basemaps.start(); options.onCamera(camera()); }
    });
    const toInspection = (x: number, y: number) => {
        const { lat, lng } = map.unproject([x, y]);
        const rect = canvas.getBoundingClientRect();
        return { x: x + rect.left, y: y + rect.top, latitude: Math.max(-90, Math.min(90, lat)), longitude: normalizeLongitude(lng) };
    };
    const context = (event: MapMouseEvent) => {
        if (!active || !ready || event.originalEvent.target && event.originalEvent.target !== canvas) return;
        options.onContext(toInspection(event.point.x, event.point.y), canvas);
    };
    const click = (event: MapMouseEvent) => {
        if (!active || !ready || nameTag.owns(event.originalEvent.target)) return;
        if (event.originalEvent.ctrlKey) { event.preventDefault(); return; }
        const { x, y } = event.point;
        const point = toInspection(x, y);
        if (inspecting) { event.preventDefault(); options.onContext(point, canvas); return; }
        if (search.click(event)) { event.preventDefault(); return; }
        if (!canPick || map.getZoom() < PEAK_MAP_ZOOM) return;
        const hits: number[] = [], radius = hitRadius(event.originalEvent);
        for (const [id, marker] of peakMarkers) {
            const rect = marker.getElement().getBoundingClientRect();
            if (Math.hypot(point.x - rect.left - rect.width / 2, point.y - rect.top - rect.height / 2) <= radius) hits.push(id);
        }
        if (hits.length) { event.preventDefault(); options.onPick(hits, point); }
    };
    const keydown = (event: KeyboardEvent) => {
        if (!active || !ready) return;
        if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey || event.key === 'Enter' && inspecting) {
            event.preventDefault(); event.stopPropagation();
            options.onContext(toInspection(canvas.clientWidth / 2, canvas.clientHeight / 2), canvas);
        }
    };
    map.on('contextmenu', context);
    canvas.addEventListener('keydown', keydown);
    map.on('error', event => {
        if (!ready && !('sourceId' in event)) failStartup();
    });
    map.on('webglcontextlost', () => {
        if (!active || disposed) return;
        active = false; canPick = false; search.cancel(); options.onLost(); host.inert = true;
    });
    map.on('click', click);
    map.on('rotate', () => { if (active) options.onBearing(map.getBearing()); });
    map.on('zoom', () => {
        if (active && map.getZoom() < PEAK_MAP_ZOOM) {
            if (!named) nameTag.hide();
            canPick = false; options.onZoomBelowPeaks();
        }
    });
    map.on('movestart', event => {
        if (!active || !ready) return;
        const layout = 'layout' in event && event.layout === true;
        if (!layout) canPick = false;
        options.onMoving(map.getZoom(), layout);
    });
    map.on('moveend', () => { nameTag.settle(); if (active && ready) options.onCamera(camera()); });
    map.on('idle', () => { if (active && map.getTerrain()) paintPeaks(); });
    const observer = new ResizeObserver(() => {
        if (!active || !ready) return;
        map.resize({ layout: true });
        const point = options.keepPointVisible();
        if (point) {
            const projected = map.project([point.longitude, point.latitude]);
            const width = canvas.clientWidth, height = canvas.clientHeight;
            if (projected.x < 12 || projected.x > width - 12 || projected.y < 12 || projected.y > height - 12) {
                map.jumpTo({ center: [point.longitude, point.latitude] }, { layout: true });
            }
        }
        options.onCamera(camera());
    });
    observer.observe(host);
    function searchPadding() {
        const viewport = host.parentElement!, canvasRect = canvas.getBoundingClientRect();
        const top = viewport.querySelector('.map-top-controls')?.getBoundingClientRect();
        const navigation = viewport.querySelector('.map-navigation')?.getBoundingClientRect();
        const footer = viewport.querySelector('.map-attribution')?.getBoundingClientRect();
        // Stats takes room from whichever side costs the least.
        const stats = viewport.querySelector('.bpb-map-stats')?.getBoundingClientRect();
        const clear = visibleInsets(canvasRect, stats ? [stats] : []);
        const controlsToSide = navigation && navigation.height > navigation.width;
        return { left: Math.max(24, clear.left), top: Math.max(24, clear.top, (top?.bottom ?? canvasRect.top) - canvasRect.top + 8),
            right: Math.max(24, clear.right, controlsToSide ? canvasRect.right - navigation.left + 8 : 0),
            bottom: Math.max(24, clear.bottom, canvasRect.bottom - (controlsToSide ? footer?.top ?? canvasRect.bottom : navigation?.top ?? canvasRect.bottom) + 8) };
    }
    // Take the document-global protocol holds last, so nothing above can throw
    // while they are held; a failed terrain setup releases the basemap hold.
    const basemaps = createPeakBasemaps({ map, maplibre, initial: options.initialBasemap, before: TERRAIN_SEARCH_PIN_LAYER, cooldowns: options.baseCooldowns,
        onStatus: options.onStatus, onCommit: options.onBasemap });
    let terrain: ReturnType<typeof createPeakTerrain>;
    try { terrain = createPeakTerrain(map, maplibre, (mode, retryAt) => { paintPeaks(); options.onTerrain(mode, retryAt); }, options.terrainRetryAt); }
    catch (error) { basemaps.dispose(); throw error; }
    return {
        map, maplibre, canvas, camera, basemaps, terrain,
        project(point: InspectionPoint) {
            const center = map.getCenter().lng;
            const projected = map.project([center + normalizeLongitude(point.longitude - center), point.latitude]);
            const rect = canvas.getBoundingClientRect();
            return { x: rect.left + projected.x, y: rect.top + projected.y };
        },
        setMode(value: boolean) { inspecting = value; canvas.dataset.inspecting = String(value); },
        setPeaks(next: MapPeak[], id: number | null, interactive: boolean) {
            canPick = interactive;
            if (peaks === next && selected === id) return;
            peaks = next; selected = id; paintPeaks();
        },
        namedPlace(place: NamedMapSelection | null, focus = false) {
            named = place;
            paintPeaks();
            if (place && focus && ready && active) centerOn(place.point);
        },
        markPoint(point: InspectionPoint | null) {
            markers.inspection.remove();
            if (point && active) markers.inspection.setLngLat([point.longitude, point.latitude]).addTo(map);
        },
        pin(point: MapPoint | null, summit: MapPoint | null = null, source?: HTMLElement | null) {
            searchInvoker = source ?? null;
            search.set({ coordinates: point ? [point.lon, point.lat] : null, summit: summit ? [summit.lon, summit.lat] : null, focus: !!source, padding: source ? searchPadding() : null });
        },
        zoom(delta: number) { map.jumpTo({ zoom: map.getZoom() + delta }); },
        zoomToPeaks() { map.jumpTo({ zoom: Math.max(map.getZoom(), PEAK_MAP_ZOOM) }); },
        center: centerOn,
        north() {
            // A jump would freeze this ease partway; centerOn finishes the levelling instead.
            // Listen only after easeTo: stopping an earlier movement fires its own moveend.
            map.easeTo({ bearing: 0, pitch: 0, duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 600 });
            levelling = map.isMoving();
            if (levelling) map.once('moveend', () => { levelling = false; });
        },
        suspend() {
            active = false; startup.clear(); search.cancel(); map.stop(); basemaps.suspend(); terrain.reset();
        },
        resume() {
            active = true;
            if (ready) { map.resize({ layout: true }); options.onReady(); basemaps.start(); options.onCamera(camera()); }
            else startup = createVisibleDeadline(host.ownerDocument, 15000, failStartup);
        },
        dispose() {
            disposed = true; active = false; startup.clear(); observer.disconnect(); search.dispose();
            for (const marker of peakMarkers.values()) marker.remove();
            nameTag.dispose(); markers.inspection.remove(); markers.place.remove();
            basemaps.dispose(); terrain.dispose(); map.remove();
        },
    };
}
