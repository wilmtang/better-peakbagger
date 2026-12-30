// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createLeafletWildfires } from './wildfire-leaflet.ts';
import { createOverlayTiles, type OverlayActivityState, type OverlayScene, type OverlayTileError } from './map-overlay-tiles.ts';
import { createPageBCTileFetch } from './bc-land-client.ts';
import { createPageStravaTileFetch } from './strava-heatmap.ts';
import { overlayAttribution, OVERLAY_MAX_TILE_ZOOM, OVERLAY_MIN_ZOOM, SLOPE_MIN_ZOOM, type OverlayTile } from './map-overlay-providers.ts';
import { DEFAULT_OVERLAY_ORDER, overlayPaneZ } from './map-overlay-order.ts';
import { CELL_MAX_TILE_ZOOM } from './cell-coverage.ts';
import { SNOW_DEPTH_MAX_ZOOM } from './snow-depth.ts';
import { SENTINEL_ATTRIBUTION } from './sentinel-core.ts';
import { creditLeafletLayer, type CreditedMap } from './leaflet-credit.ts';
import { snotelSymbol, snotelPopup, updateSnotelPopupAction } from '../snow/snotel-map-marker.ts';
import type { SnotelMapStation } from '../snow/snotel-map-data.ts';
import { settingsSchema as Schema, type SlopeProvider } from '../settings/settings-schema.ts';

export interface LeafletOverlayState {
    enabled: boolean;
    opacity: number;
    landTypes?: string[];
    carriers?: string[];
    stravaSports?: string[];
    retryAt?: number;
    providerCooldowns?: Record<string, number>;
    // Slope only. Null holds the layer until a choice is confirmed.
    slopeSource?: SlopeProvider | null;
}

interface LeafletGridLayer {
    on(type: 'tileunload', listener: (event: { tile: HTMLCanvasElement }) => void): unknown;
    on(type: 'add' | 'remove', listener: () => void): unknown;
    setOpacity(value: number): LeafletGridLayer;
    addTo(map: LeafletOverlayMap): unknown;
}

interface LeafletLayerGroup {
    addTo(map: LeafletOverlayMap): unknown;
}

interface LeafletMarker {
    bindPopup(content: HTMLElement, options: { maxWidth: number }): { addTo(group: LeafletLayerGroup): unknown };
}

export interface LeafletOverlayMap extends CreditedMap {
    getPane(name: string): HTMLElement | undefined;
    createPane(name: string): HTMLElement;
    removeLayer(layer: unknown): unknown;
    hasLayer?(layer: unknown): boolean;
}

export interface LeafletOverlayWindow {
    document: Document;
    fetch: typeof fetch;
    location: Location;
    addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
    postMessage(message: unknown, targetOrigin: string): void;
    L: {
        GridLayer: {
            extend(methods: {
                createTile(coordinates: OverlayTile, done: (error: unknown, tile: HTMLCanvasElement) => void): HTMLCanvasElement;
            }): new (options: Record<string, unknown>) => LeafletGridLayer;
        };
        layerGroup(): LeafletLayerGroup;
        divIcon(options: { className: string; html: HTMLElement; iconSize: [number, number]; iconAnchor: [number, number] }): unknown;
        marker(latLng: [number, number], options: Record<string, unknown>): LeafletMarker;
    };
}

export interface LeafletOverlaysOptions {
    win: LeafletOverlayWindow;
    map: LeafletOverlayMap;
    onError?: (id: string, error: OverlayTileError) => void;
    // Required so no caller sends viewed areas to a provider by omission.
    slopeSource: SlopeProvider | null;
    onActivity?: (id: string, state: OverlayActivityState) => void;
    bridgeWindow?: Pick<LeafletOverlayWindow, 'document' | 'location' | 'addEventListener' | 'removeEventListener' | 'postMessage'>;
    onWildfireStatus?: (status: Record<string, unknown>) => void;
    overlayOrder?: () => readonly string[];
}

export interface LeafletOverlays {
    set(id: string, state: LeafletOverlayState): void;
    scenes(next: readonly OverlayScene[], opacity: number): void;
    scenes(next: unknown, opacity: number): void;
    clearSentinel(): void;
    retry(id: string): void;
    stations(next: SnotelMapStation[], options?: { selectable?: Set<string>; onSelect?: (stationId: string) => void }): void;
    dispose(): void;
}

interface TileRecord {
    id: string;
    coordinates: OverlayTile;
    canvas: HTMLCanvasElement;
    done: (error: unknown, tile: HTMLCanvasElement) => void;
    failed: boolean;
    loaded: boolean;
}

export function createLeafletOverlays({ win, map, onError, onActivity, slopeSource: initialSlopeSource, bridgeWindow = win, onWildfireStatus = () => {}, overlayOrder = () => DEFAULT_OVERLAY_ORDER }: LeafletOverlaysOptions): LeafletOverlays {
    const L = win.L, layers = new Map<string, LeafletGridLayer>(), controllers = new Map<HTMLCanvasElement, AbortController>();
    const records = new Map<HTMLCanvasElement, TileRecord>(), states = new Map<string, LeafletOverlayState>();
    const fetchBCTile = createPageBCTileFetch(bridgeWindow as unknown as Parameters<typeof createPageBCTileFetch>[0]);
    const fetchStravaTile = createPageStravaTileFetch(bridgeWindow as unknown as Parameters<typeof createPageStravaTileFetch>[0]);
    const tiles = createOverlayTiles({ document: win.document, fetchImpl: win.fetch.bind(win), fetchBCTile, fetchStravaTile, onError, onActivity, slopeSource: initialSlopeSource });
    let wildfire: ReturnType<typeof createLeafletWildfires> | null = null;
    let stations: LeafletLayerGroup | null = null, stationPopups: { station: SnotelMapStation; content: HTMLDivElement }[] = [];
    let stationKey = '', hasScenes = false, slopeSource = initialSlopeSource;
    const draw = (record: TileRecord) => {
        const { id, coordinates, canvas, done } = record, controller = new AbortController();
        controllers.set(canvas, controller); record.failed = false;
        tiles.draw(id, coordinates, canvas, controller.signal).then(() => {
            record.failed = tiles.failed(id, coordinates);
            if (records.get(canvas) === record && controllers.get(canvas) === controller && !record.loaded) {
                // Leaflet's ready callback restarts its tile fade. A canvas
                // already on screen only needs its pixels replaced, once.
                // Decide once per canvas. A live :only-child style would
                // expose Leaflet's unfinished fade as soon as a zoom adds
                // another level, dimming the pixels already on screen.
                if (id === 'slope' && canvas.parentElement?.matches('.leaflet-tile-container:only-child')) {
                    canvas.classList.add('bpb-slope-ready');
                }
                record.loaded = true; done(null, canvas);
            }
        }, (error: unknown) => {
            if (records.get(canvas) !== record || controllers.get(canvas) !== controller) return;
            // A provider cooldown also aborts neighboring visible requests.
            // Those holes need retry too; unloaded records were removed above.
            record.failed = true; if (!record.loaded) done(error, canvas);
        }).finally(() => { if (controllers.get(canvas) === controller) controllers.delete(canvas); });
    };
    const nothingPicked = (id: string, state: LeafletOverlayState) => (id === 'land' ? state.landTypes : id === 'cell' ? state.carriers : id === 'strava' ? state.stravaSports : undefined)?.length === 0;
    const remove = (id: string) => {
        const layer = layers.get(id); if (layer) { map.removeLayer(layer); layers.delete(id); }
        tiles.cancel(id);
    };
    // A layer someone else took off the map is gone, not merely hidden:
    // updating its opacity would leave an overlay that is on but never drawn.
    const mounted = (id: string) => {
        const layer = layers.get(id);
        if (layer && map.hasLayer && !map.hasLayer(layer)) { remove(id); return undefined; }
        return layer;
    };
    const add = (id: string): LeafletGridLayer => {
        const pane = `bpb-overlay-${id}`;
        if (!map.getPane(pane)) { map.createPane(pane); map.getPane(pane)!.style.cssText = `z-index:${overlayPaneZ(overlayOrder(), id)};pointer-events:none`; }
        const Grid = L.GridLayer.extend({
            createTile(coordinates: OverlayTile, done: (error: unknown, tile: HTMLCanvasElement) => void) {
                const canvas = tiles.canvas(), record: TileRecord = { id, coordinates, canvas, done, failed: false, loaded: false };
                records.set(canvas, record); draw(record);
                return canvas;
            },
        });
        const layer = new Grid({ pane, tileSize: 256, minZoom: id === 'slope' ? SLOPE_MIN_ZOOM : OVERLAY_MIN_ZOOM, maxNativeZoom: id === 'sentinel' ? 14 : id === 'snow' ? SNOW_DEPTH_MAX_ZOOM : id === 'cell' ? CELL_MAX_TILE_ZOOM : OVERLAY_MAX_TILE_ZOOM,
            maxZoom: 24, keepBuffer: 1, updateWhenIdle: true, bpbOverlay: true });
        // No Leaflet attribution: the native basemap switch removes attributed layers.
        creditLeafletLayer(layer, map, id === 'sentinel' ? SENTINEL_ATTRIBUTION : overlayAttribution(id, slopeSource));
        layer.on('tileunload', event => {
            controllers.get(event.tile)?.abort(); controllers.delete(event.tile);
            const record = records.get(event.tile); records.delete(event.tile);
            if (record) tiles.forget(id, record.coordinates);
        });
        layers.set(id, layer); layer.addTo(map); return layer;
    };
    return {
        set(id, state) {
            if (id === 'wildfire') {
                if (!wildfire && state.enabled) {
                    wildfire = createLeafletWildfires({
                        win: win as unknown as Parameters<typeof createLeafletWildfires>[0]['win'],
                        map: map as unknown as Parameters<typeof createLeafletWildfires>[0]['map'],
                        document: bridgeWindow.document,
                        onStatus: onWildfireStatus,
                    });
                }
                wildfire?.update(state); return;
            }
            if (id === 'snotel') return;
            states.set(id, { ...state });
            if (id === 'slope') {
                if (state.slopeSource !== undefined && state.slopeSource !== slopeSource) {
                    // Take the old provider's pixels and credit away together,
                    // before anything can be drawn or named for the new one.
                    remove(id); slopeSource = state.slopeSource; tiles.setSlopeSource(slopeSource);
                }
                for (const source of Schema.SLOPE_SOURCES) tiles.cooldown(id, state.providerCooldowns?.[source], source);
                if (!slopeSource) { remove(id); return; }
            }
            if (['snow', 'slope', 'cell', 'strava'].includes(id)) tiles.cooldown(id, state.retryAt);
            if (id === 'land') {
                tiles.landCooldowns(state.providerCooldowns);
                // An explicit filter change must remove deselected pixels,
                // even if a replacement fails. Ordinary pans retain tiles.
                if (tiles.setLandTypes(state.landTypes)) remove(id);
            }
            if (id === 'cell' && tiles.setCarriers(state.carriers)) remove(id);
            // Tiles stay up while a new sport loads into them. A sport turned off
            // leaves at once, because the others are drawn from kept tiles.
            if (id === 'strava' && tiles.setStravaSports(state.stravaSports)) {
                for (const record of records.values()) if (record.id === id) draw(record);
            }
            if (!state.enabled || state.opacity === 0 || nothingPicked(id, state)) { remove(id); return; }
            if ((state.retryAt ?? 0) > Date.now() && !mounted(id) && !(id === 'land' && Object.keys(state.providerCooldowns || {}).length)) return;
            if (id === 'sentinel' && !hasScenes) return; // Wait for a validated capture.
            (mounted(id) || add(id)).setOpacity(state.opacity / 100);
        },
        scenes(next: unknown, opacity: number) {
            const list = Array.isArray(next) ? next as OverlayScene[] : [];
            hasScenes = list.length > 0; states.set('sentinel', { enabled: hasScenes, opacity }); tiles.setScenes(list);
            if (!hasScenes || opacity === 0) { remove('sentinel'); return; }
            const layer = mounted('sentinel');
            // Panning can change the selected pass's scene mosaic. Keep the
            // loaded canvases attached until each replacement paints in place.
            if (layer) for (const record of records.values()) if (record.id === 'sentinel') draw(record);
            (layer || add('sentinel')).setOpacity(opacity / 100);
        },
        clearSentinel() { remove('sentinel'); hasScenes = false; tiles.setScenes([]); },
        retry(id) {
            if (id === 'wildfire') { wildfire?.retry(); return; }
            const state = states.get(id);
            if (!state?.enabled || state.opacity === 0 || (state.retryAt ?? 0) > Date.now()
                || nothingPicked(id, state) || id === 'sentinel' && !hasScenes) return;
            if (!tiles.retry(id)) return;
            if (!mounted(id)) { add(id).setOpacity(state.opacity / 100); return; }
            const visible = [...records.values()].filter(record => record.id === id);
            const failed = visible.filter(record => record.failed);
            // Retry only holes. An explicit Reload refreshes in place, leaving
            // each successful canvas painted until its replacement is ready.
            for (const record of failed.length ? failed : visible) draw(record);
        },
        stations(next, { selectable = new Set<string>(), onSelect } = {}) {
            const key = JSON.stringify(next);
            if (key === stationKey) {
                for (const { station, content } of stationPopups) updateSnotelPopupAction(content, station, selectable.has(station.id) ? onSelect : undefined);
                return;
            }
            stationKey = key; stationPopups = [];
            if (stations) { map.removeLayer(stations); stations = null; }
            if (!next.length) return;
            const group = L.layerGroup();
            stations = group;
            for (const station of next) {
                const content = win.document.createElement('div'); content.append(snotelSymbol(win.document));
                const icon = L.divIcon({ className: 'bpb-snotel-marker', html: content, iconSize: [24, 24], iconAnchor: [12, 12] });
                const popup = snotelPopup(win.document, station, selectable.has(station.id) ? onSelect : undefined);
                stationPopups.push({ station, content: popup });
                L.marker([station.latitude, station.longitude], { icon, title: `${station.name} · SNOTEL`, keyboard: true, bpbOverlay: true })
                    .bindPopup(popup, { maxWidth: 240 }).addTo(group);
            }
            group.addTo(map);
        },
        dispose() {
            wildfire?.dispose();
            for (const id of [...layers.keys()]) remove(id);
            if (stations) map.removeLayer(stations);
            for (const controller of controllers.values()) controller.abort();
            controllers.clear(); tiles.dispose(); fetchBCTile.dispose(); fetchStravaTile.dispose();
        },
    };
}
