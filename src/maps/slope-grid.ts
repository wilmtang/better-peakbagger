// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Terrain heights are data. Work at native resolution and never interpolate
// elevation bytes or infer an angle from the rendered, opacity-adjusted color.
import { SLOPE_BANDS, slopePointCovered, tileBounds, mapOverlayCoverage, type OverlayTile } from './map-overlay-providers.ts';
import { sampleElevation } from './map-elevation.ts';

export type SlopeSource = 'aws' | 'mapterhorn';
export interface Patch {
    url: string;
    size: 256 | 512;
    // Top left of the source in the bordered 258 x 258 output grid.
    left: number;
    top: number;
}
export const stride = 258;
const wrap = (x: number, n: number) => (x % n + n) % n;
const latitude = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;

export function terrainTileUrl(tile: OverlayTile) {
    tileBounds(tile);
    const {z, x, y} = tile;
    if (!Number.isSafeInteger(x) || z < 8 || z > 15) throw new RangeError('Invalid slope tile');
    return `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${wrap(x, 2 ** z)}/${y}.png`;
}

export function slopePatches(source: SlopeSource, tile: OverlayTile): Patch[] {
    const { x, y, z } = tile;
    if (!Number.isSafeInteger(x) || z < 8 || z > 15) throw new RangeError('Invalid slope tile');
    tileBounds(tile); // Reject invalid z and y before constructing any URL.
    const size = source === 'aws' ? 256 : 512;
    const level = size === 256 ? z : z - 1;
    const originX = wrap(x, 2 ** z) * 256 - 1, originY = y * 256 - 1;
    const covered = (tx: number, ty: number, n: number) => mapOverlayCoverage([
        tx / n * 360 - 180, latitude((ty + 1) / n), (tx + 1) / n * 360 - 180, latitude(ty / n),
    ])?.slope;
    if (!covered(wrap(x, 2 ** z), y, 2 ** z)) return [];
    const patches: Patch[] = [];
    for (let j = Math.floor(originY / size); j * size < originY + stride; j++) {
        if (j < 0 || j >= 2 ** level) continue;
        for (let i = Math.floor(originX / size); i * size < originX + stride; i++) {
            const column = wrap(i, 2 ** level);
            if (!covered(column, j, 2 ** level)) continue;
            const path = `${level}/${column}/${j}`;
            patches.push({ size, left: i * size - originX, top: j * size - originY,
                url: size === 256 ? terrainTileUrl({z, x:column, y:j}) : `https://tiles.mapterhorn.com/${path}.webp` });
        }
    }
    // Fetch the interior first, then edges, then diagonal corners.
    const area = ({left, top}: Patch) => (Math.min(stride, left + size) - Math.max(0, left))
        * (Math.min(stride, top + size) - Math.max(0, top));
    return patches.sort((a, b) => area(b) - area(a));
}

export function borderedHeights() {
    return new Float32Array(stride * stride).fill(NaN);
}

export function copyPatch(grid: Float32Array, {left, top, size}: Patch, pixels: Uint8ClampedArray) {
    if (pixels.length !== size * size * 4 || grid.length !== stride * stride) throw new RangeError('Invalid slope grid');
    for (let y = Math.max(0, top); y < Math.min(stride, top + size); y++) {
        for (let x = Math.max(0, left); x < Math.min(stride, left + size); x++) {
            grid[y * stride + x] = sampleElevation(pixels, x - left, y - top, size) ?? NaN;
        }
    }
}

export function slopeBand(angle: number) {
    return SLOPE_BANDS.findIndex(({from, to}) => angle >= from && angle < to);
}

export function formatSlope(angle: number) {
    if (!Number.isFinite(angle) || angle < 0 || angle > 90) return 'Unavailable';
    const rounded = angle.toFixed(1);
    return slopeBand(angle) === slopeBand(Number(rounded)) ? `≈ ${rounded}°` : `<${Number(rounded)}°`;
}

export function slopeField() {
    return { angles: new Float32Array(256 * 256).fill(NaN), colors: new Uint8ClampedArray(256 * 256 * 4) };
}
export type SlopeField = ReturnType<typeof slopeField>;

// A single Terrarium request supplies every output cell. Repeat the outer
// samples for the Horn stencil. This biases the outermost row/column and
// must also be included when measuring differences against a reference DEM.
export function singleTileSlope(tile: OverlayTile, pixels: Uint8ClampedArray): SlopeField {
    const heights = borderedHeights();
    copyPatch(heights, {size:256, left:1, top:1, url:terrainTileUrl(tile)}, pixels);
    for (let row = 1; row <= 256; row++) {
        const i = row * stride;
        heights[i] = heights[i + 1];
        heights[i + 257] = heights[i + 256];
    }
    heights.copyWithin(0, stride, 2 * stride);
    heights.copyWithin(257 * stride, 256 * stride, 257 * stride);
    const field = slopeField();
    shadeRows(tile, heights, field);
    return field;
}

// The distance represented by a Mercator pixel varies even within a tile.
// Process independent rows so the same kernel can yield or run in a worker.
export function shadeRows(tile: OverlayTile, h: Float32Array, field: SlopeField, first = 0, end = 256) {
    const world = 256 * 2 ** tile.z, left = wrap(tile.x, 2 ** tile.z) * 256;
    if (h.length !== stride * stride || !Number.isInteger(first) || !Number.isInteger(end)
        || first < 0 || end > 256 || first >= end) throw new RangeError('Invalid slope rows');
    field.angles.fill(NaN, first * 256, end * 256);
    field.colors.fill(0, first * 1024, end * 1024);
    for (let y = first; y < end; y++) {
        const lat = latitude((tile.y * 256 + y + .5) / world);
        const distance = 40075016.68557849 * Math.cos(lat * Math.PI / 180) / world;
        for (let x = 0; x < 256; x++) {
            const i = (y + 1) * stride + x + 1, k = y * 256 + x;
            if (!Number.isFinite(h[i]) || !slopePointCovered({ latitude: lat, longitude: (left + x + .5) / world * 360 - 180 })) continue;
            const nw = h[i - stride - 1], ne = h[i - stride + 1], sw = h[i + stride - 1], se = h[i + stride + 1];
            const dx = ne - nw + 2 * (h[i + 1] - h[i - 1]) + se - sw;
            const dy = sw - nw + 2 * (h[i + stride] - h[i - stride]) + se - ne;
            // Missing border values propagate through the weighted derivatives.
            const magnitude = Math.sqrt(dx * dx + dy * dy);
            if (!Number.isFinite(magnitude)) continue;
            const angle = Math.fround(Math.atan(magnitude / (8 * distance)) * 180 / Math.PI);
            field.angles[k] = angle;
            const band = slopeBand(angle);
            if (band < 0) continue;
            const color = SLOPE_BANDS[band].color;
            field.colors[k * 4] = color[0];
            field.colors[k * 4 + 1] = color[1];
            field.colors[k * 4 + 2] = color[2];
            field.colors[k * 4 + 3] = 255;
        }
    }
}

export function slopeAt(tile: OverlayTile, field: SlopeField, point: {latitude: number; longitude: number}): number | null {
    if (!slopePointCovered(point)) return null;
    const n = 2 ** tile.z;
    const x = Math.floor(wrap(point.longitude + 180, 360) / 360 * n * 256) - wrap(tile.x, n) * 256;
    const y = Math.floor((1 - Math.asinh(Math.tan(point.latitude * Math.PI / 180)) / Math.PI) * n * 128) - tile.y * 256;
    if (x < 0 || x >= 256 || y < 0 || y >= 256) return null;
    const angle = field.angles[y * 256 + x];
    return Number.isFinite(angle) ? angle : null;
}
