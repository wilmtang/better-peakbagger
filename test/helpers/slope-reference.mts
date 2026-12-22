// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { tileBounds, type OverlayTile } from '../../src/maps/map-overlay-providers.ts';

// Fixed sample protocol. Request heights with a one-cell halo, without the
// production server-side slope, remap or color functions.
export async function referenceGrid(tile: OverlayTile) {
    const [w, s, e, n] = tileBounds(tile), step = (e - w) / 256;
    const url = new URL('https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage');
    url.search = new URLSearchParams({
        bbox: [w - step, s - step, e + step, n + step].join(','), bboxSR: '3857', imageSR: '3857', size: '258,258',
        format: 'tiff', pixelType: 'F32', compression: 'NONE', interpolation: 'RSP_BilinearInterpolation', f: 'image',
    }).toString();
    const response = await fetch(url, {signal: AbortSignal.timeout(20000), credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer'});
    try {
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-type'), 'image/tiff');
        const length = Number(response.headers.get('content-length'));
        assert.ok(length > 0 && length <= 1048576);
        const bytes = Buffer.alloc(length);
        let index = 0;
        for await (const chunk of response.body!) {
            bytes.set(chunk, index);
            index += chunk.length;
        }
        assert.equal(index, length);
        return decodeGrid(bytes, step, w - step, n + step);
    } finally { await response.body?.cancel().catch(() => {}); }
}

// Accept only the uncompressed little-endian, 128px tiled float layout
// returned by this particular ImageServer. Fail on a differently aligned grid.
export function decodeGrid(bytes: Buffer, step: number, left: number, top: number) {
    assert.equal(bytes.readUInt32LE(), 0x002a4949);
    const directory = bytes.readUInt32LE(4), count = bytes.readUInt16LE(directory);
    const tags = new Map<number, number>();
    for (let i = 0; i < count; i++) {
        const offset = directory + 2 + i * 12;
        tags.set(bytes.readUInt16LE(offset), bytes.readUInt32LE(offset + 8));
    }
    for (const [tag, value] of [[256, 258], [257, 258], [258, 32], [259, 1], [277, 1], [322, 128], [323, 128], [339, 3]]) {
        assert.equal(tags.get(tag), value, 'Unexpected reference TIFF tag ' + tag);
    }
    const origin = tags.get(33922)!, spacing = tags.get(33550)!;
    for (const [offset, value] of [[origin, 0], [origin + 8, 0], [origin + 24, left], [origin + 32, top], [spacing, step], [spacing + 8, step]]) {
        assert.ok(Math.abs(bytes.readDoubleLE(offset) - value) < .001, 'Reference alignment');
    }
    const grid = new Float32Array(258 ** 2);
    for (let k = 0; k < 9; k++) {
        const start = bytes.readUInt32LE(tags.get(324)! + k * 4);
        assert.equal(bytes.readUInt32LE(tags.get(325)! + k * 4), 128 * 128 * 4);
        for (let row = 0; row < 128; row++) for (let col = 0; col < 128; col++) {
            const x = k % 3 * 128 + col, y = Math.floor(k / 3) * 128 + row;
            if (x >= 258 || y >= 258) continue;
            const h = bytes.readFloatLE(start + (row * 128 + col) * 4);
            grid[y * 258 + x] = h >= -12000 && h <= 10000 ? h : NaN;
        }
    }
    return grid;
}
