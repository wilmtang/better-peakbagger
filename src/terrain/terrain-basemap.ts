// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Better Peakbagger — shared MAIN-world helpers that turn Peakbagger's Leaflet
// basemap layers into MapLibre raster "drape" specs for the 3D terrain view.
// Used by the ascent GPX analyzer, Full Screen BigMap, and Peak-page map so the
// 2D layer menu and the 3D drape picker cannot diverge. Pure with respect to
// the extension: it only reads the same-origin page/frame that owns Leaflet.

import { SENTINEL_CODE, SENTINEL_NAME, sentinelTarget } from '../maps/sentinel-core.ts';
import { vectorBasemap } from '../maps/vector-basemap.ts';
import { BASEMAPS, creditsHtml, type RasterBasemap } from '../maps/catalog/basemaps.ts';


// Peakbagger builds each 2D basemap on demand inside its MasterMap
// MapChange() switch, so there is no per-layer global to read and only the
// *active* layer is ever present on the map — reading globals could
// therefore only ever surface one layer. To mirror the full 2D menu in 3D we
// carry drape specs for the well-known layers that are plain {z}/{x}/{y}
// raster tiles AND serve CORS-clean tiles WebGL/MapLibre can sample. WMS
// layers, dynamic image exports, funky projections, and the Google/Bing
// layers cannot drape and are omitted; the live active layer (below) still
// covers national basemaps we carry no spec for. Codes match #selmap option
// values; any {s} is pre-resolved because a MapLibre raster source takes one
// fixed URL template.
interface DrapeSpec { tiles: string; minzoom: number; maxzoom: number; attribution: string; thriftyLod?: boolean; }
export interface BasemapDrape {
    name: string; tiles: string[]; tileSize: number; minzoom: number; maxzoom: number; scheme: string;
    thriftyLod: boolean; attribution: string;
}
export interface LeafletTileLayer {
    _url?: unknown; wmsParams?: unknown;
    options?: {
        zoomReverse?: boolean; zoomOffset?: number; subdomains?: unknown; minZoom?: number; maxZoom?: number;
        tileSize?: unknown; tms?: boolean; attribution?: unknown; zIndex?: unknown; bpbOverlay?: boolean;
    };
}
export interface LeafletMapWindow { L?: { Browser?: { retina?: boolean } }; location?: { href: string }; [code: string]: unknown; }
interface BasemapSelect {
    value?: unknown; selectedIndex?: number; offsetWidth?: number;
    options?: ArrayLike<{ value?: unknown; textContent: string | null; dataset?: { bpbSentinelCapture?: string } }>;
}
export type ActiveBasemap = (BasemapDrape & { kind?: undefined; provider?: undefined; capture?: undefined })
    | { kind: 'vector' | 'sentinel'; name: string; provider?: string; capture?: unknown; tiles?: undefined; minzoom?: undefined; maxzoom?: undefined };
interface BasemapMap { _layers?: Record<string, LeafletTileLayer | null | undefined>; hasLayer?(layer: LeafletTileLayer): boolean; }

// Derived from the shared basemap catalog: every raster a 3D picker may drape.
const TERRAIN_DRAPE_LAYERS: Readonly<Record<string, DrapeSpec>> = Object.freeze(Object.fromEntries(BASEMAPS
    .filter((entry): entry is RasterBasemap => entry.kind === 'raster' && entry.surfaces.includes('drape'))
    .map(entry => [entry.id, { tiles: entry.tiles, minzoom: entry.minzoom, maxzoom: entry.maxzoom.drape,
        attribution: creditsHtml(entry.credits), thriftyLod: entry.lod === 'thrifty' }])));

const drapeFromCode = (code: unknown, name?: unknown): BasemapDrape | null => {
    const spec = TERRAIN_DRAPE_LAYERS[code as string];
    if (!spec) return null;
    return {
        name: String(name || '').trim().slice(0, 80) || String(code),
        tiles: [spec.tiles],
        tileSize: 256,
        minzoom: spec.minzoom,
        maxzoom: spec.maxzoom,
        scheme: 'xyz',
        thriftyLod: spec.thriftyLod === true,
        attribution: spec.attribution
    };
};

const expandLeafletTileUrl = (layer: LeafletTileLayer | null | undefined, mapWin: LeafletMapWindow) => {
    const options: NonNullable<LeafletTileLayer['options']> = layer && layer.options && typeof layer.options === 'object' ? layer.options : {};
    if (!layer || typeof layer._url !== 'string' || !layer._url || layer.wmsParams
            || options.zoomReverse === true || (Number.isFinite(options.zoomOffset) && options.zoomOffset !== 0)) return null;

    let template = layer._url;
    if (template.includes('{s}')) {
        const subdomains: unknown[] = Array.isArray(options.subdomains)
            ? options.subdomains
            : typeof options.subdomains === 'string' ? options.subdomains.split('') : [];
        const subdomain = subdomains.find(value => /^[a-z0-9-]{1,20}$/i.test(String(value)));
        if (!subdomain) return null;
        template = template.replaceAll('{s}', String(subdomain));
    }
    template = template.replaceAll('{r}', mapWin.L && mapWin.L.Browser && mapWin.L.Browser.retina ? '@2x' : '');

    const placeholders: Record<string, string> = { z: '__BPB_TILE_Z__', x: '__BPB_TILE_X__', y: '__BPB_TILE_Y__' };
    const protectedUrl = template.replace(/\{([zxy])\}/g, (_match, token: string) => placeholders[token]!);
    let absolute;
    try { absolute = new URL(protectedUrl, mapWin.location && mapWin.location.href || location.href).href; } catch (error) { return null; }
    template = absolute
        .replaceAll(placeholders.z, '{z}')
        .replaceAll(placeholders.x, '{x}')
        .replaceAll(placeholders.y, '{y}');

    const tokens = Array.from(template.matchAll(/\{([^{}]+)\}/g), match => match[1]!);
    return ['z', 'x', 'y'].every(token => tokens.includes(token))
            && tokens.every(token => ['z', 'x', 'y'].includes(token))
        ? template
        : null;
};

const fromLayer = (layer: LeafletTileLayer | null | undefined, name: unknown, mapWin: LeafletMapWindow): BasemapDrape | null => {
    const tiles = expandLeafletTileUrl(layer, mapWin);
    if (!tiles) return null;
    const options = layer!.options || {};
    const minzoom = Number.isInteger(options.minZoom) ? Math.min(22, Math.max(0, options.minZoom!)) : 0;
    const maxzoom = Number.isInteger(options.maxZoom) ? Math.min(24, Math.max(minzoom, options.maxZoom!)) : 19;
    return {
        name: String(name || '').trim().slice(0, 80),
        tiles: [tiles],
        tileSize: Number(options.tileSize) === 512 ? 512 : 256,
        minzoom,
        maxzoom,
        scheme: options.tms === true ? 'tms' : 'xyz',
        // A live Leaflet layer is whatever national basemap the page had
        // active — an unknown host on unknown terms. Give those the thrifty
        // LOD rather than tripling tile requests to a stranger.
        thriftyLod: true,
        attribution: typeof options.attribution === 'string' ? options.attribution.slice(0, 600) : ''
    };
};

// The same drape-able choices the native #selmap lists, so the 3D view
// mirrors the 2D layer menu. Only layers we carry a drape spec for are
// offered; the rest stay 2D-only because MapLibre cannot sample them.
const enumerate = (select: BasemapSelect | null | undefined): BasemapDrape[] => {
    try {
        if (!select || !select.options) return [];
        const basemaps = [];
        const seen = new Set();
        for (const option of Array.from(select.options!)) {
            const code = typeof option.value === 'string' ? option.value : '';
            if (!code || seen.has(code)) continue;
            const drape = drapeFromCode(code, option.textContent);
            if (drape) {
                seen.add(code);
                basemaps.push(drape);
            }
        }
        return basemaps;
    } catch (error) { /* Peakbagger may replace or restrict its map frame. */ }
    return [];
};

// The active drape for the currently-selected #selmap option. `mapWin` owns
// the Leaflet globals; `map` is the live Leaflet map; `select` is #selmap.
const active = (mapWin: LeafletMapWindow | null | undefined, map: BasemapMap | null | undefined, select: BasemapSelect | null | undefined): ActiveBasemap | null => {
    try {
        const option = select && select.options && select.options[select.selectedIndex!];
        if (!mapWin || !map || !option || !select) return null;
        const vector = vectorBasemap(select.value);
        if (vector) return { kind: 'vector', provider: vector.id, name: vector.name };
        if (select.value === SENTINEL_CODE) {
            let capture = null;
            try { capture = sentinelTarget(JSON.parse(option.dataset?.bpbSentinelCapture || 'null')); } catch { /* Page-owned metadata is optional. */ }
            return { kind: 'sentinel', name: SENTINEL_NAME, ...(capture ? { capture } : {}) };
        }

        // A well-known active layer reuses its shared drape spec so it
        // dedupes cleanly against the picker list.
        const drape = drapeFromCode(select.value, option.textContent);
        if (drape) return drape;

        // Don't rediscover Light Gray through Leaflet. Google and Bing also
        // leave the previous Leaflet layer underneath their own map.
        if (select.value === 'L_XX' || mapWin.maptype === 'GG' || mapWin.maptype === 'BB') return null;

        // Otherwise read the live Leaflet layer, so a national basemap we
        // carry no spec for still drapes when it is the active choice.
        const selectedLayer = typeof select.value === 'string' ? mapWin[select.value] as LeafletTileLayer | null | undefined : null;
        const activeLayers = Object.values(map._layers || {})
            .sort((left, right) => (Number(left && left.options && left.options.zIndex) || 0)
                    - (Number(right && right.options && right.options.zIndex) || 0));
        const candidates = [selectedLayer, ...activeLayers]
            .filter(layer => layer && layer.options?.bpbOverlay !== true && typeof layer._url === 'string'
                    && (typeof map.hasLayer !== 'function' || map.hasLayer(layer!)))
            .filter((layer, index, layers) => layers.indexOf(layer) === index);

        for (const layer of candidates) {
            const basemap = fromLayer(layer, option.textContent, mapWin);
            if (basemap) return basemap;
        }
    } catch (error) { /* Peakbagger may replace or restrict its map frame. */ }
    return null;
};

// The native #selmap inside a MasterMap window, if that window is readable.
const selectIn = (win: LeafletMapWindow | null | undefined): BasemapSelect | null => {
    try {
        const select = (win as { document?: Document } | null | undefined)?.document?.getElementById('selmap');
        return select && select.tagName === 'SELECT' ? select as unknown as BasemapSelect : null;
    } catch { return null; } // A replaced or cross-origin frame cannot provide a drape.
};

// One read of a native map's drape state for every Peakbagger-page surface:
// the active layer (needs the live Leaflet map), the drape-able menu, and the
// picker's width, which its 2D-only choices can make wider than 3D's own list.
const fromWindow = (win: LeafletMapWindow | null | undefined, map: BasemapMap | null | undefined) => {
    const select = selectIn(win);
    return { basemap: win && map ? active(win, map, select) : null, basemaps: enumerate(select), pickerWidth: select?.offsetWidth || null };
};

export const terrainBasemap = { TERRAIN_DRAPE_LAYERS, drapeFromCode, fromLayer, enumerate, active, fromWindow };
