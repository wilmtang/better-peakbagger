// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { find } from 'geo-tz/all';

import '../helpers/time-zones.mts';
import { mountainTime } from '../../src/time/mountain-time.ts';
import { timeZoneAt } from '../../src/time/time-zone-at.ts';
import { encodeNumber, numberReader } from '../../src/time/time-zone-codec.ts';

const exact = find;
const check = (points: Record<string, [lat: number, lon: number, zone: string]>): void => {
    for (const [name, [lat, lon, zone]] of Object.entries(points)) assert.equal(timeZoneAt(lat, lon), zone, name);
};

test('peaks beside a border keep their own clock', () => {
    check({
        'Mount Shuksan': [48.8309, -121.6031, 'America/Los_Angeles'],
        'Mount Baker': [48.7768, -121.8145, 'America/Los_Angeles'],
        'American Border Peak': [48.9930, -121.6500, 'America/Los_Angeles'],
        'Slesse Mountain': [49.0206, -121.5920, 'America/Vancouver'],
        'Smith Peak, Idaho': [48.8600, -116.6200, 'America/Los_Angeles'],
        'Idaho, 5 km from Montana': [48.5000, -116.1200, 'America/Los_Angeles'],
        'Mount Cleveland': [48.9250, -113.8480, 'America/Denver'],
        'Mount Blakiston': [49.0950, -114.0360, 'America/Edmonton'],
        'Turtle Mountains, North Dakota': [48.8400, -100.1000, 'America/Chicago'],
        'Mount Fairweather, Alaska side': [58.9050, -137.5350, 'America/Yakutat'],
        'Quebec, north of Maine': [47.5000, -68.9500, 'America/Toronto'],
        'Cerro San Valentín, Chile': [-46.5950, -73.3450, 'America/Coyhaique'],
        'Muztagh Ata, Xinjiang': [38.2800, 75.1200, 'Asia/Urumqi'],
    });
});

test('every catalog summit has the exact zone, or sits within 150 m of it', async () => {
    const { peaks } = JSON.parse(await readFile(new URL('../../src/maps/standalone/peak-catalog.json', import.meta.url), 'utf8')) as {
        peaks: [number, string, string, number, number][];
    };
    const wrong = peaks.filter(([, , , lat, lon]) => {
        const zone = timeZoneAt(lat, lon);
        if (exact(lat, lon).includes(zone)) return false;
        // Many summits are the border. The packaged one is simplified to 100 m.
        const step = 0.00135, scale = Math.cos(lat * Math.PI / 180);
        return !Array.from({ length: 16 }, (_, index) => index * Math.PI / 8).some(bearing =>
            exact(lat + step * Math.cos(bearing), lon + step * Math.sin(bearing) / scale).includes(zone));
    });
    assert.ok(peaks.length > 5000);
    assert.deepEqual(wrong.map(([, , name]) => name), []);
});

test('land and sea across the whole world match the exact zones', () => {
    let seed = 11, wrong = 0;
    const random = () => (seed = seed * 48_271 % 2_147_483_647) / 2_147_483_647;
    for (let index = 0; index < 3000; index++) {
        const lat = Math.asin(random() * 2 - 1) * 180 / Math.PI, lon = random() * 360 - 180;
        if (!exact(lat, lon).includes(timeZoneAt(lat, lon))) wrong++;
    }
    assert.ok(wrong <= 2, `${wrong} of 3000 points differ`);
});

test('the edges of the world and unusable input are handled', () => {
    check({
        'Wrangel Island, west of the date line': [71.2, 179.9, 'Asia/Anadyr'],
        'the antimeridian from the east': [71.2, -180, 'Asia/Anadyr'],
        'the antimeridian from the west': [71.2, 180, 'Asia/Anadyr'],
        'the South Pole': [-90, 0, 'Antarctica/McMurdo'],
        'the open Pacific': [30, -150, 'Etc/GMT+10'],
        'the Gulf of Guinea': [0, 0, 'Etc/GMT'],
    });
    for (const [lat, lon] of [[91, 0], [0, 181], [NaN, 0], [0, Infinity]]) assert.throws(() => timeZoneAt(lat, lon), RangeError);
});

test('a page without the borders falls back to the labelled estimate', () => {
    const borders = globalThis.BPBTimeZones;
    globalThis.BPBTimeZones = undefined;
    try {
        assert.deepEqual(mountainTime.resolve(48.8309, -121.6031), { timeZone: null, offsetMs: -8 * 3_600_000, estimated: true });
    } finally {
        globalThis.BPBTimeZones = borders;
    }
    assert.equal(mountainTime.resolve(48.8309, -121.6031)?.timeZone, 'America/Los_Angeles');
});

test('the compact numbers survive a round trip', () => {
    const numbers = [0, 1, -1, 22, 23, -23, 45, 46, 57, 1057, -1058, 720_000, -720_000];
    const text = numbers.map(encodeNumber).join('');
    assert.doesNotMatch(text, /["\\]|[^\x20-\x7e]/, 'safe inside a JSON string');
    const reader = numberReader(text);
    assert.deepEqual(numbers.map(() => reader.next()), numbers);
    assert.equal(reader.position(), text.length);
});
