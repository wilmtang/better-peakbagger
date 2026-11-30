// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The coordinate search pin on 3D terrain. The page's map owner
// (map-search-target.ts) sends `searchPin` through the terrain relay; the
// relay and the frame both read it through readSearchPin(). With `focus`, the
// frame applies the same keep-in-view rule as the 2D map (zooms one level
// lower for MapLibre's 512 px tiles), then reports the point's position so the
// page can open its location menu.

import type { Map as MapLibreMap, MapMouseEvent } from 'maplibre-gl';

const MAX_LAT = 85.0511287;
export interface SearchPadding { top: number; left: number; bottom: number; right: number }
export interface SearchPinMessage {
    readonly coordinates: [number, number] | null;
    readonly summit: [number, number] | null;
    readonly focus: boolean;
    readonly padding: SearchPadding | null;
}

const lngLat = (value: unknown): [number, number] | null | undefined => {
    if (value === null) return null;
    return Array.isArray(value) && value.length === 2 && Number.isFinite(value[0]) && Math.abs(value[0]) <= 180
        && Number.isFinite(value[1]) && Math.abs(value[1]) <= MAX_LAT ? [value[0], value[1]] : undefined;
};
// Undefined for anything malformed, so a bad message changes nothing.
export function readSearchPin(data: unknown): SearchPinMessage | undefined {
    if (!data || typeof data !== 'object') return undefined;
    const value = data as Record<string, unknown>;
    const coordinates = lngLat(value.coordinates);
    if (coordinates === undefined) return undefined;
    const summit = value.summit === undefined ? null : lngLat(value.summit);
    if (summit === undefined) return undefined;
    let padding: SearchPadding | null = null;
    if (value.padding !== null && value.padding !== undefined) {
        const raw = value.padding as Record<string, unknown>;
        const sides = ['top', 'left', 'bottom', 'right'] as const;
        if (typeof raw !== 'object' || !sides.every(side => Number.isFinite(raw[side]) && (raw[side] as number) >= 0 && (raw[side] as number) <= 4000)) return undefined;
        padding = { top: raw.top as number, left: raw.left as number, bottom: raw.bottom as number, right: raw.right as number };
    }
    return { coordinates, summit, focus: value.focus === true && coordinates !== null, padding };
}

const SOURCE = 'bpb-search-pin';
export const TERRAIN_SEARCH_PIN_LAYER = 'bpb-search-pin-halo';
const LAYERS = [TERRAIN_SEARCH_PIN_LAYER, 'bpb-search-pin-ring', 'bpb-search-pin-dot'];
const PIN_COLOR = '#1d5fd6';
// MapLibre zooms: Leaflet's 9 / 13 / 16, one level lower.
const ZOOM = { near: 8, floor: 12, cap: 15 };
const EDGE = 24, MOVE_TIMEOUT_MS = 4000, HIT_RADIUS = 14;

interface Options {
    post(type: string, detail: Record<string, unknown>): void;
    reducedMotion(): boolean;
}
export function createTerrainSearchPin({ post, reducedMotion }: Options) {
    let map: MapLibreMap | null = null, coordinates: [number, number] | null = null;
    let pending: { phase: 'moving' | 'rechecking'; timer: ReturnType<typeof setTimeout>; padding: SearchPadding } | null = null;

    const data = () => ({ type: 'FeatureCollection', features: coordinates
        ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates } }] : [] }) as GeoJSON.FeatureCollection;
    const paint = () => {
        const source = map?.getSource(SOURCE) as { setData?(value: GeoJSON.GeoJSON): void } | undefined;
        source?.setData?.(data());
    };
    const size = () => {
        const canvas = map!.getCanvas();
        return { width: canvas.clientWidth, height: canvas.clientHeight };
    };
    const inside = (padding: SearchPadding) => {
        if (!map || !coordinates) return false;
        const point = map.project(coordinates), { width, height } = size();
        return point.x >= padding.left && point.x <= width - padding.right && point.y >= padding.top && point.y <= height - padding.bottom;
    };
    const report = () => {
        if (!map || !coordinates) return;
        const point = map.project(coordinates), box = map.getContainer().getBoundingClientRect();
        const { width, height } = size();
        if (point.x < 0 || point.y < 0 || point.x > width || point.y > height) return;
        // Just past the ring, so the page's readout does not cover the pin.
        post('locationContext', { latitude: coordinates[1], longitude: coordinates[0], x: box.left + Math.min(point.x + 14, width), y: box.top + Math.min(point.y + 14, height), keyboard: true, source: 'search' });
    };
    const cancel = () => { if (pending) clearTimeout(pending.timer); pending = null; };
    const finish = () => { cancel(); report(); };
    const moveStarted = (event?: { originalEvent?: unknown }) => { if (pending && event?.originalEvent) cancel(); };
    const moveEnded = () => {
        if (!pending || !map || !coordinates) return;
        if (pending.phase === 'rechecking' || inside(pending.padding)) { finish(); return; }
        const padding = pending.padding, point = map.project(coordinates), { width, height } = size();
        const dx = point.x < padding.left ? point.x - padding.left : point.x > width - padding.right ? point.x - (width - padding.right) : 0;
        const dy = point.y < padding.top ? point.y - padding.top : point.y > height - padding.bottom ? point.y - (height - padding.bottom) : 0;
        pending.phase = 'rechecking';
        map.panBy([dx, dy], { duration: reducedMotion() ? 0 : 300 });
    };
    const focus = (summit: [number, number] | null, requested: SearchPadding | null) => {
        if (!map || !coordinates) return;
        cancel();
        // An earlier search's ease would otherwise finish after this one starts.
        map.stop();
        const { width, height } = size();
        let padding = requested ? { ...requested } : { top: EDGE, left: EDGE, bottom: EDGE, right: EDGE };
        if (width - padding.left - padding.right < 48 || height - padding.top - padding.bottom < 48) padding = { top: 8, left: 8, bottom: 8, right: 8 };
        if (inside(padding)) { report(); return; }
        const duration = reducedMotion() ? 0 : 750, zoomNow = map.getZoom();
        const bounds: [[number, number], [number, number]] | null = summit ? [[Math.min(coordinates[0], summit[0]), Math.min(coordinates[1], summit[1])],
            [Math.max(coordinates[0], summit[0]), Math.max(coordinates[1], summit[1])]] : null;
        const fit = bounds ? map.cameraForBounds(bounds, { padding, bearing: map.getBearing() }) : undefined;
        pending = { phase: 'moving', padding, timer: setTimeout(cancel, MOVE_TIMEOUT_MS) };
        if (bounds && fit && Number.isFinite(fit.zoom) && fit.zoom! >= ZOOM.near) {
            // The padding offset in the center depends on zoom: ask again at
            // the zoom actually chosen so the camera lands in one move.
            const zoom = Math.min(fit.zoom!, Math.max(zoomNow, ZOOM.floor), ZOOM.cap);
            const camera = map.cameraForBounds(bounds, { padding, bearing: map.getBearing(), maxZoom: zoom }) ?? fit;
            map.easeTo({ center: camera.center, zoom, duration });
        } else {
            map.easeTo({ center: coordinates, zoom: Math.max(zoomNow, ZOOM.floor), offset: [(padding.left - padding.right) / 2, (padding.top - padding.bottom) / 2], duration });
        }
    };

    return {
        install(next: MapLibreMap) {
            map = next;
            next.addSource(SOURCE, { type: 'geojson', data: data() });
            next.addLayer({ id: LAYERS[0], type: 'circle', source: SOURCE, paint: { 'circle-radius': 13, 'circle-color': 'rgba(255,255,255,0.35)', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });
            next.addLayer({ id: LAYERS[1], type: 'circle', source: SOURCE, paint: { 'circle-radius': 9, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': PIN_COLOR, 'circle-stroke-width': 3 } });
            next.addLayer({ id: LAYERS[2], type: 'circle', source: SOURCE, paint: { 'circle-radius': 3, 'circle-color': PIN_COLOR } });
            next.on('movestart', moveStarted); next.on('moveend', moveEnded);
        },
        set(message: SearchPinMessage) {
            cancel(); coordinates = message.coordinates; paint();
            if (message.focus) focus(message.summit, message.padding);
        },
        // A click on the pin reopens the page's location menu.
        click(event: MapMouseEvent): boolean {
            if (!map || !coordinates || !event?.point) return false;
            const point = map.project(coordinates);
            if (Math.hypot(point.x - event.point.x, point.y - event.point.y) > HIT_RADIUS) return false;
            cancel(); report(); return true;
        },
        cancel,
        dispose() { cancel(); map = null; },
    };
}
