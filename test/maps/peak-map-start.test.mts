// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import test from 'node:test';
import {
    START_OVERRIDES, START_RADIUS_KM, START_ZONES_OUTPUT, buildPeakStartZones, parseLinks, parseZoneTab,
    pickStartSummits, readStartZoneInputs, serializeStartZones,
} from '../../scripts/build-peak-start-zones.mts';
import { readCatalogRow, type CatalogRow } from '../../src/maps/standalone/peak-catalog.ts';
import { DEFAULT_START, deviceTimeZone, initialStart, zoneStart } from '../../src/maps/standalone/peak-map-start.ts';
import startZones from '../../src/maps/standalone/peak-start-zones.json' with { type: 'json' };

const table = (zones: Record<string, unknown>, links: Record<string, unknown> = {}) =>
    ({ version: 1, tzdb: '2026e', catalog: '2026-11-29', zones, links });
const point = { lat: 46.378333, lon: 13.836667 };

test('the time zone or its link picks the bundled start summit', () => {
    assert.deepEqual(zoneStart('Europe/Ljubljana', startZones), { point, source: 'zone', name: 'Triglav' });
    assert.equal(zoneStart('America/Denver', startZones)?.name, 'Mount Elbert');
    assert.equal(zoneStart('Asia/Tokyo', startZones)?.name, 'Mount Fuji');
    assert.equal(zoneStart('Asia/Katmandu', startZones)?.name, 'Mount Everest', 'a legacy link resolves to its zone');
    assert.equal(zoneStart('US/Mountain', startZones)?.name, 'Mount Elbert');
    assert.equal(zoneStart('Europe/Oslo', startZones), null, 'a zone with no summit inside the radius has no entry');
    assert.equal(zoneStart('UTC', startZones), null);
    assert.equal(zoneStart('Mars/Olympus_Mons', startZones), null);
    assert.equal(initialStart('Europe/Oslo', startZones), DEFAULT_START);
    assert.equal(initialStart(null, startZones), DEFAULT_START);
    assert.equal(DEFAULT_START.name, 'Mount Rainier');
    assert.ok(Object.isFrozen(DEFAULT_START) && Object.isFrozen(DEFAULT_START.point));
});

test('a damaged or mismatched table falls back to the default start', () => {
    const entry = [10160, 'Triglav', point.lat, point.lon];
    assert.deepEqual(zoneStart('A/B', table({ 'A/B': entry })), { point, source: 'zone', name: 'Triglav' });
    assert.equal(zoneStart('L', table({ 'A/B': entry }, { L: 'A/B' }))?.name, 'Triglav');
    for (const [zone, bad] of [
        ['A/B', { ...table({ 'A/B': entry }), version: 2 }],
        ['A/B', { ...table({ 'A/B': entry }), zones: null }],
        ['A/B', { ...table({ 'A/B': entry }), links: undefined }],
        ['A/B', null],
        ['A/B', 'table'],
        ['A/B', table({ 'A/B': [10160, 'Triglav', 91, 13] })],
        ['A/B', table({ 'A/B': [10160, 'Triglav', '46', 13] })],
        ['A/B', table({ 'A/B': [10160, '  ', 46, 13] })],
        ['A/B', table({ 'A/B': [10160, 'Triglav', 46] })],
        ['A/B', table({ 'A/B': { name: 'Triglav' } })],
        ['L', table({ 'A/B': entry }, { L: 'C/D' })],
        ['L', table({ 'A/B': entry }, { L: 7 })],
        ['toString', table({ 'A/B': entry })],
        ['__proto__', table({ 'A/B': entry })],
        ['constructor', table({ 'A/B': entry }, {})],
    ] as const) {
        assert.equal(zoneStart(zone, bad), null, JSON.stringify([zone, bad]));
    }
    // Only own keys count: a parsed __proto__ key is plain data, not a prototype.
    const parsed = (text: string) => JSON.parse(text) as Record<string, unknown>;
    assert.equal(zoneStart('__proto__', table(parsed('{"__proto__":[1,"Proto",46,13]}')))?.name, 'Proto');
    assert.equal(zoneStart('__proto__', table({ 'A/B': entry }, parsed('{"__proto__":"A/B"}')))?.name, 'Triglav');
    assert.equal(zoneStart(42, startZones), null);
    assert.equal(zoneStart(' Triglav ', table({ T: [1, ' Triglav ', 46, 13] })), null);
    assert.equal(zoneStart('T', table({ T: [1, ' Triglav ', 46, 13] }))?.name, 'Triglav');
});

test('a time zone the browser cannot report falls back to the default start', t => {
    const zone = deviceTimeZone();
    assert.ok(zone === null || (typeof zone === 'string' && zone.length > 0));
    // One mock, restored once: stacking mocks of one property can leave a stub behind.
    let reply: () => unknown = () => 'Europe/Ljubljana';
    t.mock.property(Intl, 'DateTimeFormat', function DateTimeFormat() {
        return { resolvedOptions: () => ({ timeZone: reply() }) };
    } as unknown as typeof Intl.DateTimeFormat);
    assert.equal(initialStart(deviceTimeZone(), startZones).name, 'Triglav');
    for (const timeZone of [undefined, '', 7]) {
        reply = () => timeZone;
        assert.equal(deviceTimeZone(), null);
        assert.equal(initialStart(deviceTimeZone(), startZones), DEFAULT_START);
    }
    reply = () => { throw new RangeError('no zone'); };
    assert.equal(deviceTimeZone(), null);
});

test('the name the browser reports for a zone.tab zone starts where the zone does', async () => {
    // V8 and Chrome report ICU's legacy names (Asia/Katmandu, Africa/Asmera).
    // A link must never send such a user to a summit in another country.
    const { cities } = buildPeakStartZones(await readStartZoneInputs());
    let renamed = 0;
    for (const { zone } of cities) {
        let reported: string;
        try {
            reported = new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
        } catch { continue; }
        if (reported !== zone) renamed++;
        assert.deepEqual(zoneStart(reported, startZones)?.point ?? null, zoneStart(zone, startZones)?.point ?? null, `${zone} reported as ${reported}`);
    }
    assert.ok(renamed > 0, 'this runtime reports some legacy names, so the check covers links');
    for (const name of ['Africa/Asmera', 'Pacific/Truk', 'Pacific/Ponape', 'MST', 'EET']) assert.equal(zoneStart(name, startZones), null, name);
    assert.equal(zoneStart('Asia/Katmandu', startZones)?.name, 'Mount Everest');
});

const peak = (id: number, lat: number, lon: number, elevation: number | null, prominence: number | null): CatalogRow =>
    readCatalogRow([id, `Q${id}`, `Peak ${id}`, lat, lon, elevation, prominence, false])!;

test('the pick is the most prominent summit within the radius, with stable tiebreaks', () => {
    const city = { zone: 'X/City', lat: 0, lon: 0 };
    const deg = START_RADIUS_KM / 111.2; // about one radius of latitude
    const peaks = [
        peak(1, 0.1, 0, 4000, 900),
        peak(2, 0.5, 0, 3000, 2000),
        peak(3, deg * 1.02, 0, 8000, 8000),
        peak(4, 0.4, 0, 3100, 2000),
        peak(5, 0.3, 0, 3100, 2000),
    ];
    const pick = (list: CatalogRow[]) => pickStartSummits([city], list, {})[0]?.peak[0];
    assert.equal(pick(peaks), 4, 'beyond the radius and below the prominence floor are skipped; elevation then the lower ID break ties');
    assert.equal(pick([...peaks].reverse()), 4, 'input order never changes the pick');
    assert.equal(pick([peaks[0]!, peaks[2]!]), undefined);
    assert.equal(pickStartSummits([city], peaks, { 'X/City': 1 })[0]?.override, true);
    assert.deepEqual(pickStartSummits([city], peaks, { 'X/City': null }), []);
    assert.throws(() => pickStartSummits([city], peaks, { 'Y/Other': 1 }), /unknown zone/);
    assert.throws(() => pickStartSummits([city], peaks, { 'X/City': 99 }), /not bundled/);
});

test('tzdb parsing reads ISO 6709 cities and rejects malformed lines', () => {
    assert.deepEqual(parseZoneTab('# c\nSI\t+4603+01431\tEurope/Ljubljana\nUS\t+394421-1045903\tAmerica/Denver\tMountain\n'), [
        { zone: 'Europe/Ljubljana', lat: 46 + 3 / 60, lon: 14 + 31 / 60 },
        { zone: 'America/Denver', lat: 39 + 44 / 60 + 21 / 3600, lon: -(104 + 59 / 60 + 3 / 3600) },
    ]);
    assert.throws(() => parseZoneTab('SI\t4603+01431\tEurope/Ljubljana\n'), /zone.tab/);
    assert.deepEqual([...parseLinks('# c\nAsia/Kathmandu\tAsia/Katmandu\n')], [['Asia/Katmandu', 'Asia/Kathmandu']]);
    assert.throws(() => parseLinks('Asia/Kathmandu\n'), /links.tab/);
});

test('the committed table is a fresh, deterministic build of the committed inputs', async () => {
    const inputs = await readStartZoneInputs();
    const built = buildPeakStartZones(inputs);
    const text = serializeStartZones(built.table);
    assert.equal(await readFile(START_ZONES_OUTPUT, 'utf8'), text, 'run node scripts/build-peak-start-zones.mts');
    assert.equal(serializeStartZones(buildPeakStartZones(inputs).table), text);
    assert.deepEqual(JSON.parse(text), startZones);
    assert.ok((await stat(START_ZONES_OUTPUT)).size < 16_384, 'the table stays small enough to bundle');
    assert.match(built.table.tzdb, /^\d{4}[a-z]$/);
    assert.equal(built.table.catalog, inputs.catalog.date);

    const ids = new Set((inputs.catalog.peaks as unknown[][]).map(row => row[0]));
    for (const [zone, [id]] of Object.entries(built.table.zones)) assert.ok(ids.has(id), `${zone} names a bundled summit`);
    for (const [link, target] of Object.entries(built.table.links)) {
        assert.ok(Object.hasOwn(built.table.zones, target), `${link} resolves`);
        assert.ok(!built.cities.some(city => city.zone === link), `${link} is not also a zone.tab zone`);
    }
    for (const zone of Object.keys(START_OVERRIDES)) assert.ok(built.picks.some(pick => pick.zone === zone && pick.override));
});
