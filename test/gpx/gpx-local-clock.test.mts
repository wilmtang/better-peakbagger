// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import '../helpers/time-zones.mts';
import { suggestLocalClock } from '../../src/gpx/gpx-local-clock.ts';
import { mountainTime } from '../../src/time/mountain-time.ts';

const HOUR = 3_600_000;
const suggest = (lat: number, lon: number, start: string, end: string) => suggestLocalClock({
    lat, lon, zone: mountainTime.resolve(lat, lon), startMs: Date.parse(start), endMs: Date.parse(end),
});

test('a winter day trip stamped with local digits as UTC is suggested, not applied', () => {
    // Shape of ascent 1650074: an 08:18 PST start stored as 08:18Z.
    assert.deepEqual(suggest(47.38, -121.37, '2021-02-20T08:18:00Z', '2021-02-20T16:51:00Z'), { shiftMs: 8 * HOUR });
});

test('the shift follows daylight saving, eastern zones and part-hour offsets', () => {
    assert.equal(suggest(47.38, -121.37, '2026-07-10T07:00:00Z', '2026-07-10T15:00:00Z')?.shiftMs, 7 * HOUR);
    assert.equal(suggest(35.36, 138.73, '2026-11-10T08:00:00Z', '2026-11-10T15:00:00Z')?.shiftMs, -9 * HOUR);
    assert.equal(suggest(27.7, 85.3, '2026-11-10T10:00:00Z', '2026-11-10T16:30:00Z')?.shiftMs, -5.75 * HOUR);
});

test('correct daytime, alpine, night, overnight and UTC tracks get no suggestion', () => {
    for (const [label, lat, lon, start, end] of [
        ['daytime', 47.38, -121.37, '2021-02-20T16:18:00Z', '2021-02-21T00:51:00Z'],
        // About half dark: just under the recorded bound.
        ['Hood midnight start', 45.37, -121.7, '2026-05-15T07:00:00Z', '2026-05-15T17:00:00Z'],
        ['Rainier 11 PM start', 46.85, -121.76, '2026-07-11T06:00:00Z', '2026-07-11T18:00:00Z'],
        // Mostly dark as recorded; only the local bound rejects it.
        ['winter night climb', 45.37, -121.7, '2026-01-16T06:00:00Z', '2026-01-16T18:00:00Z'],
        ['overnight', 47.38, -121.37, '2026-07-10T19:00:00Z', '2026-07-12T19:00:00Z'],
        ['zero offset', 57.0, -3.6, '2026-01-10T02:00:00Z', '2026-01-10T07:00:00Z'],
    ] as const) assert.equal(suggest(lat, lon, start, end), null, label);
});

test('unusable input gets no suggestion', () => {
    const zone = mountainTime.resolve(47.38, -121.37);
    const base = { lat: 47.38, lon: -121.37, zone, startMs: Date.parse('2021-02-20T08:18:00Z'), endMs: Date.parse('2021-02-20T16:51:00Z') };
    assert.ok(suggestLocalClock(base));
    for (const bad of [{ zone: null }, { startMs: 0 }, { endMs: base.startMs }, { endMs: Number.NaN }, { lat: 95 }]) {
        assert.equal(suggestLocalClock({ ...base, ...bad }), null, JSON.stringify(bad));
    }
});
