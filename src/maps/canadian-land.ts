// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { readBoundedResponseText, type BoundedReadableStream, type BoundedResponseLike } from '../net/bounded-text.ts';
import { requestDeadline } from '../net/request-deadline.ts';
import { rateLimitError, cancelResponseBody, type RateLimitResponseLike } from '../net/rate-limit.ts';
import { temporaryHttpStatus } from '../net/retry-transient.ts';
import regionData from './canadian-land-regions.json' with { type: 'json' };
import { settingsSchema as Schema } from '../settings/settings-schema.ts';

export interface CanadianLandClass {
    value: string;
    label: string;
    color: number[];
}

export interface EsriPolygonSymbol {
    type: 'esriSFS';
    style: string;
    color?: number[];
    outline: { type: 'esriSLS'; style: string; color: number[]; width: number } | null;
}

export interface BcLandRenderer {
    type: 'uniqueValue';
    field1: string;
    defaultSymbol: EsriPolygonSymbol;
    uniqueValueInfos: { value: string; symbol: EsriPolygonSymbol }[];
}

export interface AlbertaLandContext {
    fillStyle: string | CanvasGradient | CanvasPattern;
    beginPath(): void;
    moveTo(x: number, y: number): void;
    lineTo(x: number, y: number): void;
    closePath(): void;
    fill(fillRule?: CanvasFillRule): void;
}

export interface AlbertaLandResponseLike extends BoundedResponseLike, RateLimitResponseLike {
    ok: boolean;
    status: number;
    headers?: { get?(name: string): string | null } | null;
    body?: BoundedReadableStream | null;
    text?(): Promise<string>;
}

export type AlbertaLandFetch = (url: string, init?: RequestInit) => Promise<AlbertaLandResponseLike>;

export interface DrawAlbertaLandOptions {
    context: AlbertaLandContext;
    bbox: readonly number[];
    fetchImpl?: AlbertaLandFetch;
    signal: AbortSignal;
    landTypes?: unknown;
}

type RegionPoint = readonly number[];
type RegionRing = readonly RegionPoint[];
interface ProvinceRing {
    ring: RegionRing;
    bbox: [number, number, number, number];
}

export const BC_LAND_ORIGIN = 'https://maps.gov.bc.ca';
export const BC_LAND_PERMISSION: { origins: string[] } = { origins: [`${BC_LAND_ORIGIN}/*`] };
export const AB_LAND_SERVICE = 'https://geospatial.alberta.ca/arcgis/rest/services/Hosted/Land_use_owndership_NN_project/FeatureServer/10';
export const CANADIAN_LAND_CLASSES: readonly CanadianLandClass[] = Object.freeze([
    { value: 'CROWN', label: 'Crown land', color: [230, 159, 0] },
    { value: 'FED', label: 'Federal', color: [145, 145, 145] },
    { value: 'AGENCY', label: 'Crown agency', color: [145, 145, 145] },
    { value: 'LOC', label: 'Municipal', color: [174, 133, 150] },
    { value: 'FIRST_NATIONS', label: 'First Nations', color: [105, 151, 131] },
]);
const color = (id: string): number[] => CANADIAN_LAND_CLASSES.find(category => category.value === id)!.color;
const bcTypes: Record<string, string> = {
    'Crown Provincial': 'CROWN',
    Federal: 'FED',
    'Crown Agency': 'AGENCY',
    'Local Government': 'LOC',
    'First Nations': 'FIRST_NATIONS',
};
export const BC_LAND_RENDERER: BcLandRenderer = {
    type: 'uniqueValue',
    field1: 'OWNER_TYPE',
    defaultSymbol: { type: 'esriSFS', style: 'esriSFSNull', outline: null },
    uniqueValueInfos: Object.entries(bcTypes).map(([value, category]) => ({
        value,
        symbol: {
            type: 'esriSFS',
            style: 'esriSFSSolid',
            color: [...color(category), 255],
            outline: { type: 'esriSLS', style: 'esriSLSSolid', color: [...color(category), 255], width: 0.6 },
        },
    })),
};

// US territories are not included in Natural Earth's US state/DC outlines.
export const US_TERRITORY_BOUNDS: number[][] = [
    [-68, 17.5, -64.4, 18.7], // Puerto Rico and US Virgin Islands.
    [144.5, 13.1, 146.2, 20.7], // Guam and Northern Mariana Islands.
    [-171.2, -14.6, -168, -10.8], // American Samoa, including Swains Island.
];
// Published query extent of Alberta's regional ownership layer (WGS84).
export const ALBERTA_PARCEL_EXTENT: number[] = [-117.84844, 49.13891, -113.58162, 53.64552];
export const intersectsLandBounds = (a: readonly number[], b: readonly number[]): boolean =>
    a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
export const intersectsWrapped = (bounds: readonly number[], extents: readonly (readonly number[])[]) => {
    const shift = Math.floor(((bounds[0] + bounds[2]) / 2 + 180) / 360) * 360;
    return [-360, 0, 360].some(offset => extents.some(extent => intersectsLandBounds(
        [bounds[0] - shift + offset, bounds[1], bounds[2] - shift + offset, bounds[3]], extent)));
};

const provinceRings: Record<string, ProvinceRing[]> = Object.fromEntries(
    Object.entries(regionData.regions as Record<string, number[][][]>).map(([province, rings]) => [
        province,
        rings.map(ring => ({
            ring,
            bbox: [
                Math.min(...ring.map(point => point[0])),
                Math.min(...ring.map(point => point[1])),
                Math.max(...ring.map(point => point[0])),
                Math.max(...ring.map(point => point[1])),
            ],
        })),
    ]),
);

export const inRing = (x: number, y: number, ring: RegionRing): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
};

const provinceIntersects = (bounds: readonly number[], province: string, padding: number, longitudePadding: number): boolean => {
    // Conservative 0.05-degree padding avoids gaps at the coarse outline.
    // This selects services only; ownership always comes from parcel records.
    const b: [number, number, number, number] = [
        bounds[0] - longitudePadding,
        bounds[1] - padding,
        bounds[2] + longitudePadding,
        bounds[3] + padding,
    ];
    return (provinceRings[province] ?? []).some(({ ring, bbox }) => {
        if (!intersectsLandBounds(b, bbox)) return false;
        if ([[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]].some(([x, y]) => inRing(x, y, ring))) return true;
        return ring.some((point, i) => {
            const previous = ring[(i + ring.length - 1) % ring.length];
            return intersectsLandBounds(b, [
                Math.min(point[0], previous[0]),
                Math.min(point[1], previous[1]),
                Math.max(point[0], previous[0]),
                Math.max(point[1], previous[1]),
            ]);
        });
    });
};

export const US_REGIONS: string[] = Object.keys(provinceRings).filter(key => key.startsWith('us_'));

export function regionCoverage(bounds: readonly number[], regions: readonly string[], padding = 0.05, longitudePadding = padding): boolean {
    const center = (bounds[0] + bounds[2]) / 2, shift = Math.floor((center + 180) / 360) * 360;
    return [-360, 0, 360].some(offset => {
        const candidate = [bounds[0] - shift + offset, bounds[1], bounds[2] - shift + offset, bounds[3]];
        return regions.some(region => provinceIntersects(candidate, region, padding, longitudePadding));
    });
}

export function landCoverage(bounds: readonly number[] | null | undefined): string[] {
    if (!bounds) return ['us'];
    const center = (bounds[0] + bounds[2]) / 2, shift = Math.floor((center + 180) / 360) * 360;
    const wrapped = [bounds[0] - shift, bounds[1], bounds[2] - shift, bounds[3]];
    return ['us', 'bc', 'ab'].filter(id => [-360, 0, 360].some(offset => {
        const candidate = [wrapped[0] + offset, wrapped[1], wrapped[2] + offset, wrapped[3]];
        return id === 'us' ? US_REGIONS.some(region => provinceIntersects(candidate, region, 0.05, 0.05)) || US_TERRITORY_BOUNDS.some(extent => intersectsLandBounds(candidate, extent))
            // The regional Alberta service is not province-wide coverage.
            : (id !== 'ab' || intersectsLandBounds(candidate, ALBERTA_PARCEL_EXTENT)) && provinceIntersects(candidate, id, 0.05, 0.05);
    }));
}

export function bcLandTileUrl(bbox: readonly number[], landTypes?: unknown): string {
    const selected = Schema.mapLandTypes(landTypes), owners = Object.entries(bcTypes).filter(([, category]) => selected.includes(category));
    const url = new URL(`${BC_LAND_ORIGIN}/arcgis/rest/services/whse/bcgw_pub_whse_cadastre/MapServer/export`);
    const params: Record<string, string> = {
        bbox: bbox.join(','), bboxSR: '3857', imageSR: '3857', size: '256,256', format: 'png32', f: 'image', transparent: 'true',
        dynamicLayers: JSON.stringify([{
            id: 0, source: { type: 'mapLayer', mapLayerId: 0 }, minScale: 0, maxScale: 0,
            definitionExpression: owners.length ? `OWNER_TYPE IN (${owners.map(([value]) => `'${value}'`).join(',')})` : '1=0',
            drawingInfo: { renderer: { ...BC_LAND_RENDERER, uniqueValueInfos: BC_LAND_RENDERER.uniqueValueInfos.filter(item => selected.includes(bcTypes[item.value])) }, showLabels: false },
        }]),
    };
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
    return url.href;
}

// Alberta's published layer is regional, not a province-wide ownership fabric.
// Fetch only ownership class and geometry, never owner names or addresses.
export function albertaLandTileUrl(bbox: readonly number[], offset = 0, landTypes?: unknown): string {
    const selected = Schema.mapLandTypes(landTypes), owners = [['CROWN', 'Provincial'], ['LOC', 'Municipal']].filter(([id]) => selected.includes(id));
    const url = new URL(`${AB_LAND_SERVICE}/query`);
    const params: Record<string, string> = {
        f: 'json', where: owners.length ? `crownclass IN (${owners.map(([, value]) => `'${value}'`).join(',')})` : '1=0', outFields: 'objectid,crownclass',
        geometry: bbox.join(','), geometryType: 'esriGeometryEnvelope', spatialRel: 'esriSpatialRelIntersects', inSR: '3857', outSR: '3857',
        returnGeometry: 'true', returnZ: 'false', returnM: 'false', maxAllowableOffset: String((bbox[2] - bbox[0]) / 512),
        orderByFields: 'objectid ASC', resultRecordCount: '500', resultOffset: String(offset),
    };
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
    return url.href;
}

export async function drawAlbertaLand({ context, bbox, fetchImpl = globalThis.fetch, signal, landTypes }: DrawAlbertaLandOptions): Promise<void> {
    const selected = Schema.mapLandTypes(landTypes);
    const deadline = requestDeadline.createRequestDeadline();
    const abort = () => deadline.abort(); signal.addEventListener('abort', abort, { once: true });
    let vertices = 0; const seen = new Set<number>(), span = bbox[2] - bbox[0];
    let response: AlbertaLandResponseLike | undefined;
    try {
        for (let page = 0; page < 4; page++) {
            if (signal.aborted) throw new DOMException('Cancelled.', 'AbortError');
            response = await deadline.run(fetchImpl(albertaLandTileUrl(bbox, page * 500, selected), {
                signal: deadline.signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
            }));
            if (response.status === 429) throw rateLimitError('Alberta map service', response);
            if (!response.ok) throw Object.assign(new Error('Alberta parcels unavailable.'), { transient: temporaryHttpStatus(response.status) });
            const data = JSON.parse(await deadline.run(readBoundedResponseText(response, {
                maxBytes: 4 * 1024 * 1024, maxChars: 4 * 1024 * 1024, signal: deadline.signal,
            }))) as { error?: unknown; spatialReference?: { wkid?: unknown }; features?: unknown; exceededTransferLimit?: unknown } | null;
            if (!data || data.error || ![3857, 102100].includes(data.spatialReference?.wkid as number) || !Array.isArray(data.features) || data.features.length > 500) {
                throw new Error('Invalid Alberta parcels.');
            }
            for (const rawFeature of data.features as unknown[]) {
                const feature = rawFeature && typeof rawFeature === 'object'
                    ? rawFeature as { attributes?: { objectid?: unknown; crownclass?: unknown }; geometry?: { rings?: unknown } }
                    : null;
                const id = feature?.attributes?.objectid, category = feature?.attributes?.crownclass;
                if (typeof id !== 'number' || !Number.isSafeInteger(id) || seen.has(id)) throw new Error('Invalid Alberta parcel identity.');
                seen.add(id);
                if (category !== 'Provincial' && category !== 'Municipal') continue;
                if (!selected.includes(category === 'Provincial' ? 'CROWN' : 'LOC')) continue;
                const rings = feature?.geometry?.rings;
                if (!Array.isArray(rings) || rings.length > 5000) throw new Error('Invalid Alberta parcel geometry.');
                context.beginPath();
                for (const ring of rings as unknown[]) {
                    if (!Array.isArray(ring) || ring.length < 4 || (vertices += ring.length) > 50000) throw new Error('Alberta parcels need a closer zoom.');
                    for (let i = 0; i < ring.length; i++) {
                        const point = ring[i];
                        if (!Array.isArray(point) || point.length !== 2
                            || !point.every((value): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 25000000)) {
                            throw new Error('Invalid Alberta parcel coordinate.');
                        }
                        const x = (point[0] - bbox[0]) / span * 256, y = (bbox[3] - point[1]) / span * 256;
                        if (i === 0) context.moveTo(x, y); else context.lineTo(x, y);
                    }
                    context.closePath();
                }
                context.fillStyle = `rgb(${color(category === 'Provincial' ? 'CROWN' : 'LOC').join(',')})`; context.fill('evenodd');
            }
            if (data.exceededTransferLimit !== true) return;
            if (data.features.length !== 500) throw new Error('Incomplete Alberta parcels.');
        }
        throw new Error('Too many Alberta parcels. Zoom in.');
    } finally { cancelResponseBody(response); signal.removeEventListener('abort', abort); deadline.clear(); }
}
