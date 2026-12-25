// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import { singleTileSlope, terrainTileUrl, borderedHeights, copyPatch, formatSlope, shadeRows, slopeAt, slopeBand, slopeField, slopePatches, stride, type SlopeSource } from '../../src/maps/slope-grid.ts';
import { SLOPE_BANDS } from '../../src/maps/map-overlay-providers.ts';

const tile = { x: 675, y: 1421, z: 12 };
const sites = [{x: 673, y: 1419}, {x: 674, y: 1420}];

function requests(source: SlopeSource, point: {x: number; y: number}, shift = 0) {
    const urls = new Set<string>();
    for (let x = point.x + shift; x < point.x + shift + 3; x++) for (let y = point.y; y < point.y + 3; y++) {
        for (const patch of slopePatches(source, {x, y, z: 12})) urls.add(patch.url);
    }
    return urls;
}
test('the six-tile pan needs all new bordered inputs at both centers', () => {
    for (const point of sites) for (const source of ['aws', 'mapterhorn'] as const) {
        const initial = requests(source, point);
        assert.equal(initial.size, source === 'aws' ? 25 : 9);
        assert.equal([...requests(source, point, 6)].some(url => initial.has(url)), false);
    }
    assert.deepEqual(requests('mapterhorn', sites[0]), requests('mapterhorn', sites[0], 1));
    assert.throws(() => slopePatches('aws', {...tile, z: 16}));
    assert.throws(() => slopePatches('aws', {...tile, y: -1}));
    assert.deepEqual(slopePatches('mapterhorn', {...tile, x: 2150}), []);
    assert.deepEqual(slopePatches('aws', {...tile, x: tile.x - 4096}), slopePatches('aws', tile));
});

test('both axes, diagonals, flat and negative heights use ground spacing at each sample row', () => {
    for (const [east, south] of [[0, 0], [22, 0], [0, -15], [12, 12], [-6, 10]]) {
        const heights = borderedHeights(), field = slopeField();
        heights.forEach((_, i) => heights[i] = -300 + i % stride * east + Math.floor(i / stride) * south);
        shadeRows(tile, heights, field, 0, 81);
        shadeRows(tile, heights, field, 81);
        for (let row = 0; row < 256; row++) {
            const scale = 2 ** 20;
            const distance = 2 * Math.PI * 6378137 / scale / Math.cosh(Math.PI * (1 - 2 * (tile.y * 256 + row + .5) / scale));
            const expected = Math.atan2(Math.hypot(east, south), distance) * 180 / Math.PI;
            for (const x of [0, 50, 255]) {
                const i = row * 256 + x;
                assert.ok(Math.abs(field.angles[i] - expected) < .01);
                assert.equal(field.colors[i * 4 + 3], expected < 20 ? 0 : 255);
            }
        }
        const angle = slopeAt(tile, field, {latitude: 48.1494, longitude: -120.6329});
        assert.equal(angle, field.angles[72 * 256 + 119]);
        assert.equal(slopeAt(tile, field, {latitude: 48.2106, longitude: -120.7212}), null);
    }
});

test('real neighbors reconstruct every edge and corner across both encodings and all quadrants', () => {
    for (const x of [674, 675]) for (const y of [1420, 1421]) {
        const output = { x, y, z: 12 }, expected = borderedHeights();
        const value = (i: number, j: number) => ((i + 3 * j) % 1200 - 300) + .25;
        expected.forEach((_, k) => expected[k] = value(x * 256 - 1 + k % stride, y * 256 - 1 + Math.floor(k / stride)));
        for (const source of ['aws', 'mapterhorn'] as const) {
            const h = borderedHeights();
            for (const patch of slopePatches(source, output)) {
                const {size, url} = patch, pixels = new Uint8ClampedArray(size * size * 4);
                const [column, row] = url.split('/').slice(-2).map(part => parseInt(part, 10));
                for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
                    const n = value(column * size + i, row * size + j) + 32768, k = (j * size + i) * 4;
                    pixels[k] = n >> 8; pixels[k + 1] = n & 255; pixels[k + 2] = 64; pixels[k + 3] = 255;
                }
                copyPatch(h, patch, pixels);
            }
            assert.deepEqual(h, expected);
        }
    }
});

test('missing neighbors invalidate only dependent samples, including after refresh', () => {
    const field = slopeField(), h = borderedHeights().fill(300);
    h[0] = NaN; h[1] = Infinity;
    shadeRows(tile, h, field);
    assert.equal(field.angles.filter(Number.isNaN).length, 2);
    assert.equal(field.angles[2], 0);
    h.fill(50); h[1] = 2000; shadeRows(tile, h, field, 0, 1);
    assert.equal(field.colors[3], 255);
    h[1] = NaN; shadeRows(tile, h, field, 0, 1);
    assert.equal(field.colors[3], 0);
    assert.ok(Number.isNaN(field.angles[0]));
});

test('displayed tenths never cross an inclusive band break', () => {
    SLOPE_BANDS.forEach(({from}, index) => {
        assert.equal(slopeBand(from), index);
        assert.equal(slopeBand(from - .01), index - 1);
        assert.equal(formatSlope(from - .01), '<' + from + '°');
        assert.equal(formatSlope(from), '≈ ' + from + '.0°');
    });
    assert.equal(formatSlope(0), '≈ 0.0°');
    assert.equal(formatSlope(NaN), 'Unavailable');
});

test('a shared source crossing the eligibility edge stays clear outside, including date line wrapping', () => {
    const edge = {z: 8, x: 92, y: 100}, field = slopeField();
    shadeRows(edge, borderedHeights().fill(0), field);
    assert.equal(field.angles[0], 0);
    assert.ok(Number.isNaN(field.angles[255]));
    const wrapped = slopePatches('aws', {z: 8, x: 0, y: 84});
    assert.ok(wrapped.some(part => part.url.includes('/255/')));
});

test('nonlinear terrain matches an independent weighted convolution at edges and interior', () => {
    const h = borderedHeights(), field = slopeField();
    for (let i = 0; i < h.length; i++) h[i] = 50 * Math.sin(i * .73) + 35 * Math.cos(i * .2);
    shadeRows(tile, h, field);
    for (let y = 0; y < 256; y++) for (const x of [0, 20, 147, 255]) {
        let east = 0, south = 0;
        for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) {
            const height = h[(y + v + 1) * stride + x + u + 1];
            east += u * (v === 0 ? 2 : 1) * height;
            south += v * (u === 0 ? 2 : 1) * height;
        }
        const scale = 256 * 2 ** tile.z;
        const step = 2 * Math.PI * 6378137 / scale / Math.cosh(Math.PI * (1 - 2 * (tile.y * 256 + y + .5) / scale));
        const expected = Math.atan2(Math.hypot(east, south), step * 8) * 180 / Math.PI;
        const k = y * 256 + x;
        assert.ok(Math.abs(field.angles[k] - expected) < .00001);
        const band = SLOPE_BANDS.findLast(entry => expected >= entry.from);
        assert.deepEqual([...field.colors.subarray(k * 4, k * 4 + 4)], band ? [...band.color, 255] : [0, 0, 0, 0]);
    }
});

test('inspection wraps the date line and checks the actual point within a boundary cell', () => {
    const field = slopeField(), wrapped = {z: 8, x: -256, y: 84};
    shadeRows(wrapped, borderedHeights().fill(0), field);
    for (const longitude of [-180, 180]) assert.equal(slopeAt(wrapped, field, {latitude: 52, longitude}), 0);
    const edge = {z: 8, x: 92, y: 101};
    shadeRows(edge, borderedHeights().fill(0), field);
    assert.equal(slopeAt(edge, field, {latitude: 35, longitude: -49.99999}), null);
});

test('one AWS tile repeats its border and preserves invalid heights, wrap and native scale', () => {
    const rgba = new Uint8ClampedArray(256*256*4).fill(255);
    for (let i = 0; i < 65536; i++) {
        const h = 32768 + (i % 256) * 26;
        rgba.set([h >> 8, h & 255, 0], i * 4);
    }
    const url = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/675/1421.png';
    assert.equal(terrainTileUrl({...tile,x:tile.x-4096}), url);
    assert.throws(() => terrainTileUrl({...tile,z:16}));
    const {angles,colors} = singleTileSlope(tile,rgba);
    for (const row of [0,127,255]) {
        const i = row * 256;
        assert.ok(angles[i] > 26 && angles[i] < 28);
        assert.equal(angles[i],angles[i+255]);
        assert.ok(angles[i+1] > 45 && angles[i+1] < 46);
        assert.equal(colors[i*4+3],255);
    }
    rgba[3] = 0;
    const masked = singleTileSlope(tile,rgba);
    assert.ok(Number.isNaN(masked.angles[257]));
    assert.equal(masked.colors[257*4+3],0);
    assert.ok(Number.isFinite(masked.angles[258]));
});
