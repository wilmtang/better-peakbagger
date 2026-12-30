// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';

import raster from '@photostructure/tz-lookup';

import { mountainTime } from '../../src/time/mountain-time.ts';
import { timeZoneAt, zoneCountry } from '../../src/time/time-zone-at.ts';

const check = (points: Record<string, [lat: number, lon: number, zone: string]>): void => {
    for (const [name, [lat, lon, zone]] of Object.entries(points)) assert.equal(timeZoneAt(lat, lon), zone, name);
};

test('peaks just inside the US keep US clocks', () => {
    check({
        'Mount Shuksan': [48.8309, -121.6031, 'America/Los_Angeles'],
        'Mount Baker': [48.7768, -121.8145, 'America/Los_Angeles'],
        'American Border Peak': [48.9930, -121.6500, 'America/Los_Angeles'],
        'Smith Peak, Idaho': [48.8600, -116.6200, 'America/Los_Angeles'],
        'Kintla Peak': [48.9437, -114.1716, 'America/Denver'],
        'Mount Cleveland': [48.9250, -113.8480, 'America/Denver'],
        'Turtle Mountains, North Dakota': [48.8400, -100.1000, 'America/Chicago'],
        'Northwest Angle': [49.3000, -95.0500, 'America/Chicago'],
        'Point Roberts': [48.9850, -123.0600, 'America/Los_Angeles'],
    });
    const fairweather = timeZoneAt(58.9064, -137.5265);
    assert.match(fairweather, /^America\/(?:Yakutat|Juneau|Sitka)$/, 'Mount Fairweather');
});

test('peaks just inside Canada keep Canadian clocks', () => {
    check({
        'Slesse Mountain': [49.0206, -121.5920, 'America/Vancouver'],
        'Mount Frosty': [49.0170, -120.8400, 'America/Vancouver'],
        'Mount Blakiston': [49.0950, -114.0360, 'America/Edmonton'],
        'Mount Logan': [60.5670, -140.4050, 'America/Dawson'],
        'Mount Ratz': [57.3930, -132.3030, 'America/Vancouver'],
        'Mount Carleton': [47.3780, -66.8760, 'America/Moncton'],
        'Mont Mégantic': [45.4550, -71.1520, 'America/Toronto'],
    });
});

test('places away from the border, and other countries, keep the packaged answer', () => {
    check({
        'Mount Rainier': [46.8523, -121.7603, 'America/Los_Angeles'],
        'Denali': [63.0692, -151.0070, 'America/Anchorage'],
        'Mount Robson': [53.1106, -119.1566, 'America/Edmonton'],
        'Mount Washington': [44.2706, -71.3033, 'America/New_York'],
        'Pico de Orizaba': [19.0300, -97.2700, 'America/Mexico_City'],
        'Mont Blanc': [45.8326, 6.8652, 'Europe/Paris'],
    });
    assert.throws(() => timeZoneAt(91, 0), RangeError, 'the resolver still handles a rejected coordinate');
});

test('every zone near the border has a country, so a data update cannot skip the check', () => {
    const unknown = new Set<string>();
    for (let lat = 41; lat < 72; lat += 0.2) {
        for (let lon = -142; lon < -66; lon += 0.2) {
            const zone = raster(lat, lon);
            if (!zone.startsWith('Etc/') && !zoneCountry(zone)) unknown.add(zone);
        }
    }
    assert.deepEqual([...unknown], []);
});

test('regions that changed zones after 2019 use their current one', () => {
    check({ 'Cerro San Valentín, Chile': [-46.5950, -73.3450, 'America/Coyhaique'] });
});

test('the shared mountain clock uses the border', () => {
    assert.equal(mountainTime.resolve(48.8309, -121.6031)?.timeZone, 'America/Los_Angeles');
});
