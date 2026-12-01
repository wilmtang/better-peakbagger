// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The one list of basemaps every map surface can offer. Pure data and
// derivations: it is bundled into the MAIN world (native 3D picker
// discovery), the terrain frame and the standalone map, so it must not touch
// the DOM or extension APIs.

import { MAPTOOLKIT_BASEMAP, type VectorBasemap } from '../vector-basemap.ts';

export interface Credit { readonly text: string; readonly href?: string; readonly copyright?: boolean }
export interface License { readonly label: string; readonly href: string; readonly nonCommercial?: boolean }
// standalone: listed in the standalone map's picker.
// drape: offered in a Peakbagger page's 3D picker when its #selmap lists it.
// extension-drape: offered in that 3D picker even when #selmap does not.
export type Surface = 'standalone' | 'drape' | 'extension-drape';

interface Common {
    readonly id: string;
    readonly name: string;
    readonly provider: string;
    readonly credits: readonly Credit[];
    readonly license?: License;
    readonly surfaces: readonly Surface[];
    // Only a real #selmap code can become mapLastLayer: the ascent page
    // overwrites a remembered layer its native picker does not list.
    readonly remember: 'native' | 'none';
}
export interface RasterBasemap extends Common {
    readonly kind: 'raster';
    readonly tiles: string;
    readonly tileSize: 256 | 512;
    readonly minzoom: number;
    // The 3D drape ceiling is a measured load and LOD decision (docs/3d-map.md),
    // separate from how far the 2D standalone map asks the host for detail.
    readonly maxzoom: { readonly standalone: number; readonly drape: number };
    readonly scheme: 'xyz' | 'tms';
    // thrifty: a volunteer or unknown host gets the cheaper drape LOD tuning.
    readonly lod: 'standard' | 'thrifty';
}
export interface VectorCatalogBasemap extends Common {
    readonly kind: 'vector';
    readonly vector: VectorBasemap;
}
export type CatalogBasemap = RasterBasemap | VectorCatalogBasemap;

const esri: readonly Credit[] = [{ text: 'Esri', href: 'https://www.esri.com', copyright: true }];
const raster = (entry: Omit<RasterBasemap, 'kind' | 'tileSize' | 'scheme'> & Partial<Pick<RasterBasemap, 'tileSize' | 'scheme'>>): RasterBasemap =>
    Object.freeze({ kind: 'raster', tileSize: 256, scheme: 'xyz', ...entry });
const same = (zoom: number) => ({ standalone: zoom, drape: zoom });

export const BASEMAPS: readonly CatalogBasemap[] = Object.freeze([
    raster({ id: 'L_AG', name: 'Esri Topographic', provider: 'Esri', credits: esri, surfaces: ['standalone', 'drape'], remember: 'native',
        tiles: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', minzoom: 0, maxzoom: same(19), lod: 'standard' }),
    raster({ id: 'L_AI', name: 'Esri Satellite', provider: 'Esri', credits: esri, surfaces: ['standalone', 'drape'], remember: 'native',
        tiles: 'https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', minzoom: 0, maxzoom: same(19), lod: 'standard' }),
    raster({ id: 'L_XX', name: 'Esri Light Gray', provider: 'Esri', credits: esri, surfaces: ['standalone', 'drape'], remember: 'native',
        tiles: 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', minzoom: 0, maxzoom: same(16), lod: 'standard' }),
    // Volunteer-run under a tile usage policy: thrifty drape LOD.
    // The 3D drape stays at 15, the ceiling docs/3d-map.md measured; the 2D
    // standalone map asks for the service's full depth.
    raster({ id: 'L_OT', name: 'OpenTopoMap', provider: 'OpenTopoMap',
        credits: [{ text: 'Map data:' }, { text: 'OpenStreetMap contributors', href: 'https://www.openstreetmap.org/copyright', copyright: true },
            { text: 'SRTM ·' }, { text: 'Map style:' }, { text: 'OpenTopoMap', href: 'https://opentopomap.org', copyright: true },
            { text: '(CC-BY-SA)', href: 'https://creativecommons.org/licenses/by-sa/3.0/' }],
        license: { label: 'CC-BY-SA 3.0', href: 'https://creativecommons.org/licenses/by-sa/3.0/' },
        surfaces: ['standalone', 'drape'], remember: 'native',
        tiles: 'https://a.tile.opentopomap.org/{z}/{x}/{y}.png', minzoom: 0, maxzoom: { standalone: 17, drape: 15 }, lod: 'thrifty' }),
    // Sentinel-2 cloudless: a keyless, global, openly licensed mosaic of about
    // 10 m. The service upsamples above z14, so MapLibre overzooms instead.
    // Not a #selmap code, so never remembered and appended to 3D pickers.
    raster({ id: 'BPB_S2C', name: 'Satellite (EOX, cloud-free)', provider: 'EOX',
        credits: [{ text: 'Sentinel-2 cloudless', href: 'https://s2maps.eu' }, { text: 'by EOX IT Services GmbH' },
            { text: '(Contains modified Copernicus Sentinel data 2024)' }, { text: 'CC BY-NC-SA 4.0', href: 'https://creativecommons.org/licenses/by-nc-sa/4.0/' }],
        license: { label: 'CC BY-NC-SA 4.0', href: 'https://creativecommons.org/licenses/by-nc-sa/4.0/', nonCommercial: true },
        surfaces: ['standalone', 'extension-drape'], remember: 'none',
        tiles: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg', minzoom: 0, maxzoom: same(14), lod: 'thrifty' }),
    // Partner keys or unclear third-party terms: mirrored only where Peakbagger offers them.
    raster({ id: 'L_CT', name: 'CalTopo', provider: 'CalTopo', credits: [{ text: 'CalTopo', href: 'https://caltopo.com', copyright: true }],
        surfaces: ['drape'], remember: 'native', tiles: 'https://caltopo.s3.amazonaws.com/topo/{z}/{x}/{y}.png?v=1', minzoom: 6, maxzoom: same(16), lod: 'standard' }),
    raster({ id: 'L_FS', name: 'USFS Topo', provider: 'CalTopo', credits: [{ text: 'CalTopo', href: 'https://caltopo.com', copyright: true }, { text: '/ USFS' }],
        surfaces: ['drape'], remember: 'native', tiles: 'https://ctusfs.s3.amazonaws.com/fstopo/{z}/{x}/{y}.png', minzoom: 6, maxzoom: same(16), lod: 'standard' }),
    raster({ id: 'L_MT', name: 'MyTopo', provider: 'MyTopo', credits: [{ text: 'MyTopo', href: 'https://mytopo.com', copyright: true }],
        surfaces: ['drape'], remember: 'native',
        tiles: 'https://tileserver.trimbleoutdoors.com/SecureTile/TileHandler.ashx?mapType=Topo&partnerID=12153&hash=b19f07d8-6f01-4981-9146-40875a18d2fa&x={x}&y={y}&z={z}',
        minzoom: 9, maxzoom: same(16), lod: 'standard' }),
    raster({ id: 'L_OS', name: 'OpenStreetMap', provider: 'OpenStreetMap',
        credits: [{ text: 'OpenStreetMap', href: 'https://www.openstreetmap.org/copyright', copyright: true }, { text: 'contributors' }],
        surfaces: ['drape'], remember: 'native', tiles: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', minzoom: 0, maxzoom: same(18), lod: 'standard' }),
    raster({ id: 'L_AU', name: 'USA Topo Maps', provider: 'Esri', credits: esri, surfaces: ['drape'], remember: 'none',
        tiles: 'https://services.arcgisonline.com/ArcGIS/rest/services/USA_Topo_Maps/MapServer/tile/{z}/{y}/{x}.png', minzoom: 0, maxzoom: same(15), lod: 'standard' }),
    Object.freeze({ kind: 'vector', id: MAPTOOLKIT_BASEMAP.code, name: MAPTOOLKIT_BASEMAP.name, provider: 'Maptoolkit and Mapterhorn',
        credits: [{ text: 'Maptoolkit', href: 'https://www.maptoolkit.com/copyright/', copyright: true },
            { text: 'OpenStreetMap', href: 'https://www.openstreetmap.org/copyright', copyright: true }],
        surfaces: ['standalone'], remember: 'none', vector: MAPTOOLKIT_BASEMAP } satisfies VectorCatalogBasemap),
]);

// Legacy identifiers resolve to their canonical catalog ID.
const ALIASES: Readonly<Record<string, string>> = Object.freeze({ [MAPTOOLKIT_BASEMAP.id]: MAPTOOLKIT_BASEMAP.code });
// The 3D picker's empty choice and the page's uncatalogued active layer.
export const RESERVED_BASEMAP_IDS = Object.freeze(['terrain', 'live']);

export const basemapById = (id: unknown): CatalogBasemap | null => {
    if (typeof id !== 'string') return null;
    const canonical = ALIASES[id] ?? id;
    return BASEMAPS.find(entry => entry.id === canonical) ?? null;
};
export const rasterById = (id: unknown): RasterBasemap | null => {
    const entry = basemapById(id);
    return entry?.kind === 'raster' ? entry : null;
};
export const basemapsFor = (surface: Surface) => BASEMAPS.filter(entry => entry.surfaces.includes(surface));

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
// MapLibre's attribution control renders HTML; build it from structured credits
// so no provider string is trusted as markup.
export const creditsHtml = (credits: readonly Credit[]) => credits.map(credit => {
    const text = escapeHtml(credit.text);
    const body = credit.href ? `<a href="${escapeHtml(credit.href)}" target="_blank" rel="noopener noreferrer">${text}</a>` : text;
    return credit.copyright ? `&copy; ${body}` : body;
}).join(' ');

// The template a MapLibre raster source would request, as an exact URL pattern.
const templatePattern = (template: string) => new RegExp('^' + template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\\{[zxy]\\\}/g, '\\d+') + '$');
const PATTERNS = new Map(BASEMAPS.filter((entry): entry is RasterBasemap => entry.kind === 'raster')
    .map(entry => [entry.id, templatePattern(entry.tiles)]));
// The catalog raster whose template produced this tile URL, if any.
export const catalogMatch = (url: string): RasterBasemap | null => {
    for (const [id, pattern] of PATTERNS) if (pattern.test(url)) return rasterById(id);
    return null;
};
export const isCatalogTileUrl = (url: string, surface?: Surface) => {
    const entry = catalogMatch(url);
    return !!entry && (!surface || entry.surfaces.includes(surface));
};
