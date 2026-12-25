// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { decodePng } from './browser-verification-png.mts';
import { singleTileSlope, terrainTileUrl } from '../src/maps/slope-grid.ts';
import { validateSlopeImage } from '../src/maps/slope-image.ts';
import { referenceGrid } from '../test/helpers/slope-reference.mts';
import { scoreSlope } from '../test/helpers/slope-score.ts';

// One request per source per fixed public sample. Do not substitute user coordinates.
assert.deepEqual(process.argv.slice(2), ['--live'], 'Use --live to compare four public tiles');
for (const [z,x,y] of [[12,674,1420], [15,5403,11370], [15,5395,11361], [12,675,1421]]) {
    const tile = {z,x,y};
    const response = await fetch(terrainTileUrl(tile), {redirect:'error', credentials:'omit',
        referrerPolicy:'no-referrer', signal:AbortSignal.timeout(15000), headers:{Origin:'https://www.peakbagger.com'}});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    const length = Number(response.headers.get('content-length'));
    assert.ok(length > 0 && length <= 1048576);
    const bytes = Buffer.alloc(length);
    let offset = 0;
    for await (const chunk of response.body!) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    assert.equal(offset, length);
    validateSlopeImage(bytes, 256);
    const {pixels, bpp} = decodePng(bytes);
    const rgba = new Uint8ClampedArray(256 * 256 * 4).fill(255);
    for (let i = 0; i < 65536; i++) rgba.set(pixels.subarray(i*bpp,(i+1)*bpp), i*4);
    const field = singleTileSlope(tile, rgba);
    const score = scoreSlope(tile, await referenceGrid(tile), field.angles);
    assert.equal(score.paired, 65536);
    const {paired, median, p95, steep, hits, falsePositive} = score;
    console.log({tile, paired, median, p95, steep, misses:steep-hits, falsePositive});
}
