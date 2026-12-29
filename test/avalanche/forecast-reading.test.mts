// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { canadianFixture, usCollection, usFixture, DAY } from '../helpers/avalanche-fixture.mts';
import { readCanadianForecasts, readUSForecasts, type ForecastCountry } from '../../src/avalanche/forecast-core.ts';
import { forecastCenter, forecastReading, untilText } from '../../src/avalanche/forecast-reading.ts';

const now = Date.parse('2026-12-29T06:00:00Z'), { areas, metadata, products } = canadianFixture([{ id: 'coast', title: 'Coast', box: [-124, 48.5, -120, 51] }], now);
const canada = readCanadianForecasts(areas, metadata, products), us = readUSForecasts(usCollection(usFixture({}, 1, [[-122, 47], [-121, 47], [-121, 49.2], [-122, 49.2], [-122, 47]])));
const session = (zones = canada, failed: ForecastCountry[] = [], loaded: ForecastCountry[] = ['ca']) => ({ zones: () => zones, status: () => ({ pending: false, failed, loaded, saved: false, retryAt: 0 }) });
const garibaldi = { latitude: 49.85, longitude: -123 }, seattle = { latitude: 47.6, longitude: -122.33 }, regina = { latitude: 51, longitude: -104.6 };
const both = { us: { enabled: true }, ca: { enabled: true } };

test('a point in a zone links to that zone’s forecast with its rating and issuer', () => {
    const { links } = forecastReading(session(), garibaldi, now);
    assert.deepEqual(links, [{ title: 'Avalanche forecast', name: 'Coast', detail: `3 Considerable · ${untilText(now + DAY / 2, now)}`, source: 'Avalanche Canada', color: '#ff9933', href: 'https://avalanche.ca/en/forecasts/coast-report_coast' }]);
    assert.match(forecastReading(session(), garibaldi, now + DAY).links[0].detail, /^Forecast expired$/);
    assert.deepEqual(forecastCenter(session(), garibaldi, now), { value: '3 Considerable', message: 'Map center: Coast, 3 Considerable.' });
});
test('while US zones are off, US points get the national site and never “no zone”', () => {
    const { links, message } = forecastReading(session(), seattle, now);
    assert.equal(message, ''); assert.equal(links[0].title, 'Find a US forecast'); assert.equal(links[0].href, 'https://avalanche.org/');
    assert.equal(forecastCenter(session(), seattle, now).value, 'Canada only');
});
test('“no zone” needs a successful answer; a failure offers the issuer’s own map', () => {
    assert.deepEqual(forecastReading(session(), regina, now), { links: [], message: 'No avalanche forecast zone here' });
    const { links, message } = forecastReading(session([], ['ca'], []), regina, now);
    assert.equal(message, ''); assert.match(links[0].detail, /Couldn’t check Canadian forecasts/); assert.equal(links[0].href, 'https://avalanche.ca/map?lat=51.00000&lng=-104.60000');
    assert.equal(forecastReading(session(canada, ['ca'], ['ca']), regina, now).message, 'No avalanche forecast zone here', 'a failed refresh keeps the loaded coverage');
});
test('with US zones on, overlapping issuers are both offered and misses are explicit', () => {
    const on = session([...canada, ...us], [], ['ca', 'us']);
    assert.deepEqual(forecastReading(on, { latitude: 49, longitude: -121.5 }, now, both).links.map(link => link.name), ['Coast', 'Stevens Pass']);
    assert.equal(forecastCenter(on, { latitude: 49, longitude: -121.5 }, now, both).value, '2 zones');
    assert.equal(forecastReading(on, seattle, now, both).message, 'No avalanche forecast zone here');
    assert.equal(forecastReading(session(canada, ['us'], ['ca']), seattle, now, both).links[0].href, 'https://avalanche.org/');
});
// The time stays on one line; compare it with ordinary spaces.
const until = (end: number, current: number) => { const text = untilText(end, current); assert.doesNotMatch(text.slice(6), / /); return text.replace(/\s/g, ' '); };
test('expiry uses the local clock and names the day only when it is not today', () => {
    const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime(), today = at(28, 9);
    const clock = (time: number, minute = false) => new Date(time).toLocaleTimeString([], { hour: 'numeric', ...minute ? { minute: '2-digit' } : {} }).replace(/\s/g, ' ');
    assert.equal(until(at(28, 18), today), `until ${clock(at(28, 18))}`);
    assert.equal(until(at(28, 18, 30), today), `until ${clock(at(28, 18, 30), true)}`);
    assert.equal(until(at(29, 18), today), `until ${new Date(at(29, 18)).toLocaleDateString([], { weekday: 'short' })} ${clock(at(29, 18))}`);
});
