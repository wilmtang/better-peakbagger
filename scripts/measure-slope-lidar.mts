// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { decodePng } from './browser-verification-png.mts';
import { singleTileSlope, terrainTileUrl } from '../src/maps/slope-grid.ts';
import { overlayTileUrl, tileBounds, type OverlayTile } from '../src/maps/map-overlay-providers.ts';
import { scoreSlope } from '../test/helpers/slope-score.ts';

// Score both shading sources against 1 m lidar at fixed public tiles. Each
// sample locks named 3DEP rasters, so the reference never depends on which
// raster the service prefers. `where` limits scoring to cells the displayed
// survey covers, leaving `rasters` as a reference from a separate flight.
const samples: { site: string; tile: number[]; rasters: number[]; where?: number[] }[] = [
    { site: 'Linked Cascades view, WA', tile: [15, 5403, 11370], rasters: [37352] },
    { site: 'Martin Peak, WA', tile: [15, 5395, 11361], rasters: [116033] },
    { site: 'Capitol Peak, CO', tile: [15, 6637, 12505], rasters: [135482, 38283] },
    { site: 'Mount Whitney, CA', tile: [15, 5616, 12802], rasters: [125090] },
    { site: 'Borah Peak, ID', tile: [15, 6027, 11897], rasters: [112799, 142654] },
    { site: 'Mount Washington, NH (separate flight)', tile: [15, 9893, 11880], rasters: [73948], where: [37544] },
    { site: 'Martin Peak, WA', tile: [14, 2697, 5680], rasters: [31038, 37352, 104092, 116033] },
    { site: 'Mount Whitney, CA', tile: [14, 2808, 6401], rasters: [125090] },
    { site: 'Martin Peak, WA', tile: [13, 1348, 2840], rasters: [31038, 37352, 104092, 116033] },
    { site: 'Mount Whitney, CA', tile: [13, 1404, 3200], rasters: [125090] },
    { site: 'Linked Cascades view, WA', tile: [12, 675, 1421], rasters: [37352] },
    { site: 'Martin Peak, WA', tile: [12, 674, 1420], rasters: [31038, 37352, 104092, 116033] },
];
assert.deepEqual(process.argv.slice(2), ['--live'], 'Use --live to contact AWS and USGS at fixed public tiles');

const waiting: (() => void)[] = [];
let active = 0;
// The dynamic service often answers 502 or 504. Retry those, never a rate limit.
async function read(url: string, type: string) {
    if (active === 4) await new Promise<void>(resolve => waiting.push(resolve)); else active++;
    try {
        for (let attempt = 0; ; attempt++) {
            const response = await fetch(url, {redirect:'error', credentials:'omit', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(20000)})
                .catch((error: Error) => error);
            if (response instanceof Response && response.status === 200) {
                assert.equal(response.headers.get('content-type'), type);
                return Buffer.from(await response.arrayBuffer());
            }
            if (response instanceof Response) await response.body?.cancel();
            const reason = response instanceof Response ? 'HTTP ' + response.status : response.message;
            if (attempt === 5 || response instanceof Response && response.status < 500) throw new Error(reason);
            await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
        }
    } finally { const next = waiting.shift(); if (next) next(); else active--; }
}

// The shipped rule omits outputPixelType, so the service rounds slope to whole
// degrees before Remap and every color starts 0.5 degrees early. Score the F32
// rule that docs/plans/slope-angle-source.md requires for the USGS choice.
function usgsUrl(tile: OverlayTile) {
    const url = new URL(overlayTileUrl('slope', tile)), rule = JSON.parse(url.searchParams.get('renderingRule')!);
    rule.rasterFunctionArguments.Raster.rasterFunctionArguments.Raster.outputPixelType = 'F32';
    url.searchParams.set('renderingRule', JSON.stringify(rule));
    return url.href;
}

async function image(url: string) {
    const {pixels, bpp} = decodePng(await read(url, 'image/png'));
    const rgba = new Uint8ClampedArray(256 * 256 * 4).fill(255);
    for (let i = 0; i < 65536; i++) rgba.set(pixels.subarray(i * bpp, (i + 1) * bpp), i * 4);
    return rgba;
}

// Average 4 x 4 lidar samples into each cell of the bordered 258 x 258 grid.
// The service leaves blocks outside a survey unwritten and pads partial
// blocks with zero. Every sample site is far above 50 m.
async function lidar(tile: OverlayTile, rasters: number[]) {
    const [w, s, e, n] = tileBounds(tile), step = (e - w) / 256, size = 258 * 4;
    const url = new URL('https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage');
    url.search = new URLSearchParams({
        bbox: [w - step, s - step, e + step, n + step].join(','), bboxSR: '3857', imageSR: '3857', size: `${size},${size}`,
        format: 'tiff', pixelType: 'F32', compression: 'NONE', interpolation: 'RSP_BilinearInterpolation', f: 'image',
        mosaicRule: JSON.stringify({ mosaicMethod: 'esriMosaicLockRaster', lockRasterIds: rasters, mosaicOperation: 'MT_FIRST' }),
    }).toString();
    const bytes = await read(url.href, 'image/tiff'), directory = bytes.readUInt32LE(4), tags = new Map<number, number>();
    for (let i = 0; i < bytes.readUInt16LE(directory); i++) {
        tags.set(bytes.readUInt16LE(directory + 2 + i * 12), bytes.readUInt32LE(directory + 10 + i * 12));
    }
    for (const [tag, value] of [[256, size], [257, size], [258, 32], [259, 1], [322, 128], [323, 128], [339, 3]]) assert.equal(tags.get(tag), value);
    const sums = new Float64Array(258 ** 2), across = Math.ceil(size / 128);
    for (let block = 0; block < across ** 2; block++) {
        const start = bytes.readUInt32LE(tags.get(324)! + block * 4);
        for (let i = 0; i < 16384; i++) {
            const x = block % across * 128 + i % 128, y = Math.floor(block / across) * 128 + (i >> 7);
            if (x >= size || y >= size) continue;
            const height = start ? bytes.readFloatLE(start + i * 4) : NaN;
            sums[(y >> 2) * 258 + (x >> 2)] += height > 50 && height < 7000 ? height / 16 : NaN;
        }
    }
    return Float32Array.from(sums);
}

const percent = (part: number, whole: number) => (100 * part / whole).toFixed(1) + '%';
const rows = await Promise.all(samples.map(async ({site, tile: [z, x, y], rasters, where}) => {
    const tile = {z, x, y}, name = `${z}/${x}/${y} ${site}`;
    try {
        const [aws, usgs, reference, mask] = await Promise.all([image(terrainTileUrl(tile)), image(usgsUrl(tile)),
            lidar(tile, rasters), where && lidar(tile, where)]);
        if (mask) reference.forEach((_, i) => { if (Number.isNaN(mask[i])) reference[i] = NaN; });
        const {paired, steep, hits, falsePositive, median, p95, baseline} = scoreSlope(tile, reference, singleTileSlope(tile, aws).angles, usgs);
        assert.ok(paired >= 30000, `Only ${paired} cells have lidar`);
        assert.ok(baseline, 'Unexpected USGS colors');
        return {name, cells: paired, 'lidar ≥30°': steep, 'AWS missed': percent(steep - hits, steep), 'USGS missed': percent(steep - baseline.hits, steep),
            'AWS over': percent(falsePositive, paired - steep), 'USGS over': percent(baseline.falsePositive, paired - steep),
            'AWS median': median?.toFixed(2), 'AWS p95': p95?.toFixed(2)};
    } catch (error) {
        process.exitCode = 1;
        return {name, failed: (error as Error).message};
    }
}));
console.table(rows);
