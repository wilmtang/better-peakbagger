// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import * as maplibre from 'maplibre-gl';
import type { GeoJSONSource, MapMouseEvent, RequestParameters, StyleSpecification } from 'maplibre-gl';
import { createVisibleDeadline } from '../../ui/visible-deadline.ts';
import { terrainStyle } from '../../terrain/terrain-style.ts';
import { MAP_MAX_LATITUDE } from '../coordinate-parse.ts';
import { MAPTOOLKIT_BASEMAP } from '../vector-basemap.ts';
import { vectorMapAvailability } from '../vector-map-availability.ts';
import { createVectorMapRequest, VECTOR_PROTOCOL, vectorRequestUrl } from '../vector-map-request.ts';
import type { InspectionPoint } from '../map-layer-inspection.ts';
import { normalizeLongitude, PEAK_MAP_ZOOM, type CatalogPeak, type PeakBounds } from './peak-catalog.ts';

export type MapPoint = { lat: number; lon: number };
export type BaseMapStatus = { kind: 'loading' | 'ready' | 'unavailable' | 'unsupported'; retryAt?: number };
type Camera = { bounds: PeakBounds; zoom: number };

interface RendererOptions {
    host: HTMLElement;
    start: MapPoint;
    workerUrl: string;
    onMoving: (zoom: number, layout: boolean) => void;
    onCamera: (camera: Camera) => void;
    onZoomBelowPeaks: () => void;
    onStatus: (status: BaseMapStatus) => void;
    onContext: (point: InspectionPoint, invoker: HTMLElement) => void;
    onPick: (ids: number[], point: InspectionPoint) => void;
    keepPointVisible: () => InspectionPoint | null;
}

const EMPTY_STYLE: StyleSpecification = { version: 8, sources: {}, layers: [] };
const PEAKS = 'bpb-peaks', SELECTED = 'bpb-peaks-selected';
const HIT_RADIUS = 12;
const overlayTile = /^bpb-overlay:\/\/(?:land|snow|slope)\/\d+\/\d+\/\d+\/\d+$/;
const emptyCollection = () => ({ type: 'FeatureCollection' as const, features: [] });

function drawPoint(kind: 'inspection' | 'search' | 'summit') {
    const element = document.createElement('div');
    element.className = `map-mark map-mark--${kind}`;
    element.setAttribute('aria-hidden', 'true');
    return new maplibre.Marker({ element, offset: kind === 'summit' ? [0, -29] : [0, 0] });
}

export function createPeakMapRenderer(options: RendererOptions) {
    const { host, start, workerUrl, onStatus } = options;
    let disposed = false, suspended = false, canPick = false, mode = false, awaitingTiles = false, checkingView = false;
    let attempt = 0, retryAt = 0, sourceIds: string[] = [];
    let controller: AbortController | null = null;
    let delay: ReturnType<typeof createVisibleDeadline> | null = null;
    const requests = new Set<AbortController>();
    let map: maplibre.Map;
    try {
        maplibre.setWorkerUrl(workerUrl);
        map = new maplibre.Map({
            container: host, style: EMPTY_STYLE, center: [start.lon, start.lat], zoom: PEAK_MAP_ZOOM,
            maxZoom: 19, maxPitch: 0, dragRotate: false, touchPitch: false,
            attributionControl: false, trackResize: false, fadeDuration: 0,
            transformRequest: url => (overlayTile.test(url) ? { url } : {
                url: vectorRequestUrl(url), credentials: 'omit', referrerPolicy: 'no-referrer',
            }) as RequestParameters,
        });
    } catch (error) {
        host.replaceChildren();
        throw error;
    }
    const canvas = map.getCanvas();
    canvas.setAttribute('aria-label', 'Hiking map. Use arrow keys to move and the context menu key to inspect the center.');
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    const markers = { inspection: drawPoint('inspection'), search: drawPoint('search'), summit: drawPoint('summit') };
    let peaks: CatalogPeak[] = [], selected: number | null = null, search: MapPoint | null = null;

    const paintPeaks = () => {
        const points = map.getZoom() >= PEAK_MAP_ZOOM ? peaks : [];
        const source = map.getSource<GeoJSONSource>(PEAKS);
        if (!source) return;
        source.setData({ type: 'FeatureCollection', features: points.map(peak => ({
            type: 'Feature', id: peak.id, geometry: { type: 'Point', coordinates: [peak.longitude, peak.latitude] },
            properties: { peakId: peak.id, selected: selected === peak.id },
        })) });
        const peak = points.find(candidate => candidate.id === selected);
        markers.summit.remove();
        if (peak) {
            markers.summit.getElement().textContent = peak.name;
            markers.summit.setLngLat([peak.longitude, peak.latitude]).addTo(map);
        }
    };
    const install = () => {
        if (map.getSource(PEAKS)) return;
        map.addSource(PEAKS, { type: 'geojson', data: emptyCollection() });
        map.addLayer({ id: PEAKS, type: 'circle', source: PEAKS, minzoom: PEAK_MAP_ZOOM, paint: {
            'circle-radius': 5, 'circle-color': '#ffc45d',
            'circle-stroke-color': '#59400e', 'circle-stroke-width': 1.5,
        } });
        map.addLayer({ id: SELECTED, type: 'circle', source: PEAKS, minzoom: PEAK_MAP_ZOOM,
            filter: ['==', ['get', 'selected'], true], paint: {
                'circle-radius': 8, 'circle-color': '#ffd174', 'circle-stroke-color': '#264330', 'circle-stroke-width': 2,
            } });
        paintPeaks();
    };
    const camera = (): Camera => {
        const bounds = map.getBounds();
        return { zoom: map.getZoom(), bounds: {
            west: bounds.getWest(), east: bounds.getEast(),
            south: Math.max(-MAP_MAX_LATITUDE, bounds.getSouth()), north: Math.min(MAP_MAX_LATITUDE, bounds.getNorth()),
        } };
    };
    const stopRequests = () => {
        attempt++;
        delay?.clear(); delay = null; awaitingTiles = false; checkingView = false;
        controller?.abort(); controller = null;
        for (const item of requests) item.abort();
        requests.clear();
    };
    const fail = (error?: unknown) => {
        if (disposed || suspended) return;
        const limit = (error as { retryAt?: number } | undefined)?.retryAt;
        if (typeof limit === 'number' && Number.isFinite(limit)) retryAt = Math.max(retryAt, limit);
        stopRequests();
        sourceIds = [];
        map.setStyle(EMPTY_STYLE, { diff: false });
        onStatus({ kind: 'unavailable', retryAt });
    };
    maplibre.addProtocol(VECTOR_PROTOCOL, (request, owner) => {
        if (disposed || suspended || !sourceIds.length) return Promise.reject(new DOMException('Map inactive.', 'AbortError'));
        const generation = attempt;
        const vectorRequest = createVectorMapRequest({ onRateLimit: error => {
            if (generation === attempt && !owner.signal.aborted) fail(error);
        } });
        requests.add(owner);
        return vectorRequest(request, owner).finally(() => requests.delete(owner));
    });
    const inspectTiles = (progress = false) => {
        if ((!awaitingTiles && !checkingView) || !map.getSource(PEAKS)) return;
        if (progress && !awaitingTiles || !progress && !map.areTilesLoaded()) return;
        try {
            const style = { tileManagers: Object.fromEntries(sourceIds.map(id => [id, map.style?.tileManagers?.[id]]).filter(([, value]) => value)) };
            const center = map.getCenter();
            const availability = vectorMapAvailability({ style }, progress ? { center: [center.lat, normalizeLongitude(center.lng)] } : {});
            if (!availability.usable) { if (!progress) fail(); return; }
            delay?.clear(); delay = null; checkingView = false;
            if (awaitingTiles) { awaitingTiles = false; onStatus({ kind: 'ready' }); }
        } catch (error) { fail(error); }
    };
    const load = () => {
        if (disposed || suspended || controller || retryAt > Date.now()) return;
        onStatus({ kind: 'loading' });
        const generation = ++attempt, owner = new AbortController();
        controller = owner;
        const basemap = MAPTOOLKIT_BASEMAP;
        const fetchStyle = globalThis.fetch.bind(globalThis);
        const loader = terrainStyle.createVectorStyleLoader({
            styleUrl: basemap.styleUrl, basemap,
            fetch: (url, init) => fetchStyle(url, { ...init,
                signal: init?.signal ? AbortSignal.any([init.signal, owner.signal]) : owner.signal,
            }),
        });
        void loader.load().then(style => {
            if (generation !== attempt || disposed || suspended) return;
            controller = null;
            sourceIds = Object.keys(style.sources);
            awaitingTiles = true;
            delay = createVisibleDeadline(host.ownerDocument, 15000, fail);
            map.setStyle(terrainStyle.renderingStyle(style) as unknown as StyleSpecification, { diff: false });
        }).catch(error => { if (generation === attempt) fail(error); });
    };
    const toInspection = (x: number, y: number) => {
        const { lat, lng } = map.unproject([x, y]);
        const rect = canvas.getBoundingClientRect();
        return { x: x + rect.left, y: y + rect.top, latitude: Math.max(-90, Math.min(90, lat)), longitude: normalizeLongitude(lng) };
    };
    const inspectCenter = (invoker = canvas) => options.onContext(toInspection(canvas.clientWidth / 2, canvas.clientHeight / 2), invoker);
    const context = (event: MouseEvent) => {
        event.preventDefault();
        const rect = canvas.getBoundingClientRect();
        options.onContext(toInspection(event.clientX - rect.left, event.clientY - rect.top), canvas);
    };
    const click = (event: MapMouseEvent) => {
        if (event.originalEvent.ctrlKey) return; // Control-click is a context gesture on macOS.
        const { x, y } = event.point;
        const point = toInspection(x, y);
        if (mode) { options.onContext(point, canvas); return; }
        if (!canPick || !map.getLayer(PEAKS) || map.getZoom() < PEAK_MAP_ZOOM) return;
        const ids = new Set(map.queryRenderedFeatures([[x - HIT_RADIUS, y - HIT_RADIUS], [x + HIT_RADIUS, y + HIT_RADIUS]],
            { layers: [PEAKS] }).map(feature => feature.properties.peakId as number));
        if (ids.size) options.onPick([...ids], point);
    };
    const keydown = (event: KeyboardEvent) => {
        if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey || event.key === 'Enter' && mode) {
            event.preventDefault(); event.stopPropagation(); inspectCenter();
        }
    };
    canvas.addEventListener('contextmenu', context);
    canvas.addEventListener('keydown', keydown);
    map.on('click', click);
    map.on('style.load', install);
    map.on('idle', () => { inspectTiles(); });
    map.on('render', () => { inspectTiles(true); });
    map.on('zoom', () => {
        if (map.getZoom() < PEAK_MAP_ZOOM) { markers.summit.remove(); canPick = false; options.onZoomBelowPeaks(); }
    });
    map.on('movestart', event => {
        if (suspended) return;
        canPick = false;
        options.onMoving(map.getZoom(), 'layout' in event && event.layout === true);
    });
    map.on('moveend', () => {
        if (suspended) return;
        checkingView = sourceIds.length > 0;
        options.onCamera(camera());
    });
    canvas.addEventListener('webglcontextlost', () => { stopRequests(); onStatus({ kind: 'unsupported' }); });
    canvas.addEventListener('webglcontextrestored', () => { sourceIds = []; load(); });
    const observer = new ResizeObserver(() => {
        if (suspended || disposed) return;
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
    return {
        map, canvas, camera, load, inspectCenter,
        project(point: InspectionPoint) {
            const center = map.getCenter().lng;
            const projected = map.project([center + normalizeLongitude(point.longitude - center), point.latitude]);
            const rect = canvas.getBoundingClientRect();
            return { x: rect.left + projected.x, y: rect.top + projected.y };
        },
        setMode(value: boolean) { mode = value; canvas.dataset.inspecting = String(value); },
        setPeaks(next: CatalogPeak[], id: number | null, interactive: boolean) {
            canPick = interactive;
            if (peaks === next && selected === id) return;
            peaks = next; selected = id; paintPeaks();
        },
        markPoint(point: InspectionPoint | null) {
            markers.inspection.remove();
            if (point) markers.inspection.setLngLat([point.longitude, point.latitude]).addTo(map);
        },
        go(point: MapPoint) {
            search = point;
            markers.search.setLngLat([point.lon, point.lat]).addTo(map);
            map.jumpTo({ center: [point.lon, point.lat], zoom: Math.max(map.getZoom(), PEAK_MAP_ZOOM) });
        },
        clearSearch() { search = null; markers.search.remove(); },
        zoom(delta: number) { map.jumpTo({ zoom: map.getZoom() + delta }); },
        zoomToPeaks() { map.jumpTo({ zoom: PEAK_MAP_ZOOM }); },
        suspend() {
            suspended = true; map.stop(); stopRequests();
            sourceIds = []; map.setStyle(EMPTY_STYLE, { diff: false });
        },
        resume() {
            suspended = false; map.resize({ layout: true }); options.onCamera(camera());
            if (search) markers.search.setLngLat([search.lon, search.lat]).addTo(map);
            if (retryAt > Date.now()) onStatus({ kind: 'unavailable', retryAt });
            else load();
        },
        dispose() {
            disposed = true; stopRequests(); observer.disconnect(); map.remove();
            maplibre.removeProtocol(VECTOR_PROTOCOL);
        },
    };
}
