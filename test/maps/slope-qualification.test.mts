// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { scoreSlope } from '../helpers/slope-score.ts';
import { decodeGrid } from '../helpers/slope-reference.mts';
import { borderedHeights, shadeRows, slopeField } from '../../src/maps/slope-grid.ts';

const tile = {x:675, y:1421, z:12};

test('missing and invalid angles count as missed steep cells even when paired errors look perfect', () => {
    const h = borderedHeights(), field = slopeField();
    h.forEach((_, i) => h[i] = (i % 258) * 22);
    shadeRows(tile, h, field);
    field.angles.set([NaN, Infinity, -1, 91]);
    const score = scoreSlope(tile, h, field.angles, field.colors);
    assert.equal(score.steep, 65536);
    assert.equal(score.paired, 65532);
    assert.equal(score.hits, 65532);
    assert.equal(score.missing, 4);
    assert.equal(score.baseline?.hits, 65536);
    assert.ok(score.p95 !== null && score.p95 < .00001);
    assert.equal(score.bands.reduce((total, row) => total + row[6], 0), 4);
});

test('flat controls distinguish false positives, unavailable baseline and missing reference neighbors', () => {
    const h = borderedHeights().fill(-100);
    h[0] = NaN;
    const field = slopeField();
    field.angles.fill(0);
    field.angles[1] = 30;
    const score = scoreSlope(tile, h, field.angles);
    assert.equal(score.baseline, null);
    assert.equal(score.paired, 65535);
    assert.equal(score.steep, 0);
    assert.equal(score.falsePositive, 1);
    assert.equal(score.median, 0);
    field.colors.set([255, 255, 255, 255], 4);
    assert.equal(scoreSlope(tile, h, field.angles, field.colors).baseline, null);
});

test('reference reader rejects unexpected, incomplete or unaligned grids', () => {
    const bytes = Buffer.alloc(1024);
    const parse = () => decodeGrid(bytes, 1, 20, 100);
    assert.throws(parse);
    bytes.writeUInt32LE(0x002a4949);
    bytes.writeUInt32LE(8, 4);
    const tags = [[256,258], [257,258], [258,32], [259,1], [277,1], [322,128], [323,128], [339,3],
        [33922,200], [33550,300], [324,400], [325,500]];
    bytes.writeUInt16LE(tags.length, 8);
    tags.forEach(([tag, value], i) => {
        bytes.writeUInt16LE(tag, 10 + 12 * i);
        bytes.writeUInt32LE(value, 18 + 12 * i);
    });
    assert.throws(parse, /alignment/);
    bytes.writeDoubleLE(20, 224); bytes.writeDoubleLE(100, 232);
    bytes.writeDoubleLE(1, 300); bytes.writeDoubleLE(1, 308);
    for (let i = 0; i < 9; i++) {
        bytes.writeUInt32LE(1024 + i * 65536, 400 + i * 4);
        bytes.writeUInt32LE(65536, 500 + i * 4);
    }
    assert.throws(parse);
    const full = Buffer.concat([bytes, Buffer.alloc(9 * 65536)]);
    full.writeFloatLE(233.5, 1024 + 8 * 65536 + 129 * 4);
    assert.equal(decodeGrid(full, 1, 20, 100).at(-1), 233.5);
});
