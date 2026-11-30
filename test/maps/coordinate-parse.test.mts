// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCoordinates, describeParse, describeOffset, summitOffset, validPoint, PARSE_MESSAGES as M, type ParseResult } from '../../src/maps/coordinate-parse.ts';

const near = (result: ParseResult, lat: number, lon: number, swapped = false) => {
    assert.equal(result.kind, 'point', JSON.stringify(result));
    if (result.kind !== 'point') return;
    assert.ok(Math.abs(result.lat - lat) < 1e-5, `lat ${result.lat} ≠ ${lat}`);
    assert.ok(Math.abs(result.lon - lon) < 1e-5, `lon ${result.lon} ≠ ${lon}`);
    assert.equal(result.swapped, swapped);
};
const error = (text: string, message: string) => assert.deepEqual(parseCoordinates(text), { kind: 'error', message }, text);

test('signed decimal pairs in every separator', () => {
    for (const text of ['46.8529, -121.7604', '46.8529 -121.7604', '46.8529;-121.7604', '46.8529,-121.7604', '(46.8529, -121.7604)',
        ' 46.8529 −121.7604 ', '+46.8529 -121.7604', '[46.8529, -121.7604]']) near(parseCoordinates(text), 46.8529, -121.7604);
});

test('decimal commas only with ; or whitespace and one comma per token', () => {
    near(parseCoordinates('46,8529; -121,7604'), 46.8529, -121.7604);
    near(parseCoordinates('46,8529 -121,7604'), 46.8529, -121.7604);
    near(parseCoordinates('46,-121'), 46, -121);
    near(parseCoordinates('46, 85'), 46, 85);
    error('46,85', M.lone);
    error('46,8529,-121,7604', M.comma);
    error('46,8,529; -121,7604', M.pair);
});

test('hemisphere letters decide axes, including longitude first', () => {
    near(parseCoordinates('46.8529N 121.7604W'), 46.8529, -121.7604);
    near(parseCoordinates('N46.8529 W121.7604'), 46.8529, -121.7604);
    near(parseCoordinates('121.7604W 46.8529N'), 46.8529, -121.7604);
    near(parseCoordinates('46.8529 n, 121.7604 w'), 46.8529, -121.7604);
    near(parseCoordinates('33.9S 18.4E'), -33.9, 18.4);
    near(parseCoordinates('-33.9S 18.4E'), -33.9, 18.4);
    // A slash pair looks like "host/path"; its numeric last label is no domain.
    near(parseCoordinates('46.8529N/121.7604W'), 46.8529, -121.7604);
    near(parseCoordinates('N46.8529/W121.7604'), 46.8529, -121.7604);
    near(parseCoordinates('33.9s/18.4e'), -33.9, 18.4);
    error('-46.85N 121.76W', M.sign);
    error('46.85N 21.76S', M.axes);
    error('46.85N -121.76', M.mark);
});

test('DMS and DDM with marks or letters', () => {
    near(parseCoordinates('46°51\'10.4"N 121°45\'37.4"W'), 46 + 51 / 60 + 10.4 / 3600, -(121 + 45 / 60 + 37.4 / 3600));
    near(parseCoordinates('46° 51.174\' N, 121° 45.624\' W'), 46 + 51.174 / 60, -(121 + 45.624 / 60));
    near(parseCoordinates('46 51 10.4 N 121 45 37.4 W'), 46 + 51 / 60 + 10.4 / 3600, -(121 + 45 / 60 + 37.4 / 3600));
    near(parseCoordinates('46º51′10.4″N 121º45′37.4″W'), 46 + 51 / 60 + 10.4 / 3600, -(121 + 45 / 60 + 37.4 / 3600));
    near(parseCoordinates('46°51\' -121°45\''), 46 + 51 / 60, -(121 + 45 / 60));
    near(parseCoordinates('46° 59.999\' N 121° 0\' W'), 46 + 59.999 / 60, -121);
    error('46° 60\' N 121° 0\' W', M.sixty);
    error('46 51.5 10 N 121 45 37 W', M.pair);
});

test('bare groups need markers, single numbers need a pair', () => {
    error('46 51 121 45', M.grouping);
    error('46.85', M.pair);
    error('hello there', M.pair);
    assert.deepEqual(parseCoordinates('   '), { kind: 'empty' });
});

test('range boundaries and the swap rule', () => {
    near(parseCoordinates('85.0511, 180'), 85.0511, 180);
    near(parseCoordinates('-85.0511, -180'), -85.0511, -180);
    error('85.06, 10', M.coverage);
    error('95, 100', M.latitude);
    near(parseCoordinates('90.5, 10'), 10, 90.5, true);
    error('120, 130', M.latitude);
    error('10, 180.5', M.longitude);
    near(parseCoordinates('-121.7604, 46.8529'), 46.8529, -121.7604, true);
    assert.equal(describeParse(parseCoordinates('-121.7604, 46.8529')).text, 'Read as 46.85290° N, 121.76040° W (longitude was first)');
    assert.deepEqual(describeParse(parseCoordinates('46.8529, -121.7604')), { text: '46.85290° N, 121.76040° W', invalid: false });
    assert.deepEqual(describeParse(parseCoordinates('91, 95')), { text: M.latitude, invalid: true });
});

test('map links, with the selected place over the view', () => {
    near(parseCoordinates('https://www.google.com/maps/place/Mount+Rainier/@46.80,-121.70,12z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d46.8529!4d-121.7604'), 46.8529, -121.7604);
    near(parseCoordinates('https://www.google.com/maps/@46.8529,-121.7604,14z'), 46.8529, -121.7604);
    near(parseCoordinates('www.google.com/maps/@46.8529,-121.7604,14z'), 46.8529, -121.7604);
    near(parseCoordinates('openstreetmap.org/?mlat=46.8529&mlon=-121.7604'), 46.8529, -121.7604);
    error('example.com/nothing-here', M.link);
    near(parseCoordinates('https://maps.google.com/?q=46.8529,-121.7604'), 46.8529, -121.7604);
    near(parseCoordinates('https://maps.google.com/?ll=46.8529,-121.7604&z=12'), 46.8529, -121.7604);
    near(parseCoordinates('https://www.openstreetmap.org/#map=14/46.8529/-121.7604'), 46.8529, -121.7604);
    near(parseCoordinates('https://www.openstreetmap.org/?mlat=46.8529&mlon=-121.7604#map=12/46.80/-121.70'), 46.8529, -121.7604);
    near(parseCoordinates('https://www.peakbagger.com/map/BigMap.aspx?cy=46.8529&cx=-121.7604&z=12&t=P&d=2296'), 46.8529, -121.7604);
    near(parseCoordinates('geo:46.8529,-121.7604;u=35'), 46.8529, -121.7604);
    error('https://example.com/nothing-here', M.link);
    // A directions link's '@' is the view between stops, never a place.
    error('https://www.google.com/maps/dir/46.85,-121.76/47.6,-122.3/@47,-122,9z', M.directions);
});

test('page-boundary validation never swaps', () => {
    assert.deepEqual(validPoint(46.85, -121.76), { lat: 46.85, lon: -121.76 });
    assert.equal(validPoint(-121.76, 46.85), null);
    assert.equal(validPoint('46', 1), null);
    assert.equal(validPoint(86, 1), null);
});

test('summit offset reads distance and eight-point direction', () => {
    const summit = { lat: 46.8529, lon: -121.7604 };
    const northEast = summitOffset(summit, { lat: 46.866, lon: -121.741 });
    assert.equal(northEast.compass, 'NE');
    assert.ok(Math.abs(northEast.meters - 2000) < 100, String(northEast.meters));
    assert.equal(describeOffset(northEast, 'metric'), `${(northEast.meters / 1000).toFixed(1)} km NE of the summit`);
    assert.equal(describeOffset(summitOffset(summit, { lat: 46.8530, lon: -121.7604 }), 'metric'), 'At the summit');
    assert.equal(describeOffset(summitOffset(summit, { lat: 46.8529, lon: -121.7564 }), 'metric'), '300 m E of the summit');
    assert.equal(describeOffset(summitOffset(summit, { lat: 46.8529, lon: -121.7564 }), 'imperial'), '0.2 mi E of the summit');
    assert.equal(describeOffset(summitOffset(summit, { lat: 46.8529, lon: -121.7591 }), 'imperial'), '320 ft E of the summit');
    // A dropped minus sign is far away and says so.
    const dropped = summitOffset(summit, { lat: 46.8529, lon: 121.7604 });
    assert.match(describeOffset(dropped, 'metric'), /^\d{1,2},\d{3} km [NSEW]{1,2} of the summit$/);
    assert.equal(summitOffset({ lat: 0, lon: 179.9 }, { lat: 0, lon: -179.9 }).compass, 'E');
    // Rounding never shows "1000 m" or "100.0 km".
    const at = (meters: number) => ({ meters, bearing: 0, compass: 'N' as const });
    assert.equal(describeOffset(at(996), 'metric'), '1.0 km N of the summit');
    assert.equal(describeOffset(at(994), 'metric'), '990 m N of the summit');
    assert.equal(describeOffset(at(99_970), 'metric'), '100 km N of the summit');
    assert.equal(describeOffset(at(155), 'imperial'), '0.1 mi N of the summit');
    assert.equal(describeOffset(at(160_920), 'imperial'), '100 mi N of the summit');
});
