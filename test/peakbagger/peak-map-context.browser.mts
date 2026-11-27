// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The shared "this map is this peak's" gate (3D terrain, coordinate search)
// against the masked Peakbagger page captures.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixtureDom } from '../helpers/fixture-dom.mts';
import { readPeakMapContext } from '../../src/peakbagger/peak-map-context.ts';

const page = async (name: string, url: string) =>
    fixtureDom(await readFile(new URL(`../fixtures/pages/${name}.html`, import.meta.url), 'utf8'), { url }).window.document;
const read = async (name: string, url: string) => {
    const context = readPeakMapContext(await page(name, url), url);
    return context && { pid: context.pid, lat: context.lat, lon: context.lon, zoom: context.zoom, frame: context.iframe.id };
};

test('peak pages yield their own map center, zoom and pid', async () => {
    assert.deepEqual(await read('peak-rainier', 'https://www.peakbagger.com/Peak.aspx?pid=2296'), { pid: 2296, lat: 46.851731, lon: -121.760395, zoom: 14, frame: 'Gmap' });
    assert.deepEqual(await read('peak-garibaldi', 'https://www.peakbagger.com/peak.aspx?pid=875'), { pid: 875, lat: 49.850562, lon: -123.004672, zoom: 14, frame: 'Gmap' });
    assert.deepEqual(await read('peak-provisional', 'https://www.peakbagger.com/peak.aspx?pid=-34225'), { pid: -34225, lat: 47.548914, lon: -120.751269, zoom: 13, frame: 'Gmap' });
});

test('a mismatched pid or a page without the peak map yields nothing', async () => {
    assert.equal(await read('peak-rainier', 'https://www.peakbagger.com/Peak.aspx?pid=875'), null);
    assert.equal(await read('peak-rainier', 'https://www.peakbagger.com/Peak.aspx'), null);
    assert.equal(await read('climber-ascent', 'https://www.peakbagger.com/climber/ascent.aspx?aid=1'), null);
});
