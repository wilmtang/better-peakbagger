// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { box, canadianBodies, usCollection, usFixture, DAY } from '../helpers/avalanche-fixture.mts';
import { FORECAST_PROVIDERS, type ForecastProvider } from '../../src/avalanche/forecast-providers.ts';
import { createForecastSession } from '../../src/avalanche/forecast-session.ts';
import { forecastReading, forecastStatus, untilText } from '../../src/avalanche/forecast-reading.ts';

const now = Date.parse('2026-12-29T06:00:00Z'), [CA, US] = FORECAST_PROVIDERS;
const canadian = canadianBodies([{ id: 'coast', title: 'Coast', box: [-124, 48.96, -120, 51] }], now), american = usCollection(usFixture({}, 1, box(-122, 47, -121, 49.04)));
/** A real session, settled unless `pending` holds a provider's replies. */
async function session({ failed = [], limited = [], pending = [] }: Partial<Record<'failed' | 'limited' | 'pending', ForecastProvider[]>> = {}, later: ForecastProvider[] = []) {
    let time = now, broken = failed; const timed = new Map<string, unknown>();
    CA.urls.forEach((url, i) => timed.set(url, canadian[i])); timed.set(US.urls[0], american);
    const has = (list: ForecastProvider[], url: string) => list.some(provider => provider.urls.includes(url));
    const forecasts = createForecastSession({ document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }, onChange() {}, now: () => time,
        fetchImpl: (async (url: string, init: RequestInit) => has(pending, url) ? new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')))) : has(limited, url) ? new Response('{}', { status: 429, headers: { 'retry-after': '3600' } })
            : has(broken, url) ? new Response('{}', { status: 503 }) : new Response(JSON.stringify(timed.get(url)))) as typeof fetch });
    const settle = () => new Promise(resolve => setTimeout(resolve, 5));
    forecasts.update({ enabled: true }); await settle();
    // A later refresh that fails keeps what the first one loaded.
    if (later.length) { broken = later; time += 1800000; forecasts.update({ enabled: false }); forecasts.update({ enabled: true }); await settle(); time = now; }
    opened.push(forecasts); return forecasts;
}
const opened: ReturnType<typeof createForecastSession>[] = [];
test.afterEach(() => { for (const forecasts of opened.splice(0)) forecasts.dispose(); });
const garibaldi = { latitude: 49.85, longitude: -123 }, stevens = { latitude: 47.75, longitude: -121.1 }, border = { latitude: 49, longitude: -121.5 },
    seattle = { latitude: 47.6, longitude: -122.33 }, regina = { latitude: 51, longitude: -104.6 };
const view = (center: typeof garibaldi, pad = .2) => ({ place: 'Map center' as const, point: center, bounds: [center.longitude - pad, center.latitude - pad, center.longitude + pad, center.latitude + pad] });

const coastUntil = untilText(now + DAY / 2, now), stevensUntil = untilText(Date.parse('2026-12-30T02:00:00Z'), now);
test('either country’s zone links to its own forecast, in one format', async () => {
    const all = await session();
    assert.deepEqual(forecastReading(all, garibaldi, now)!.links, [{ title: 'Avalanche forecast', name: 'Coast', detail: `3\u00a0Considerable · ${coastUntil}`, source: 'Avalanche Canada', color: '#ff9933', href: 'https://avalanche.ca/en/forecasts/coast-report_coast' }]);
    assert.deepEqual(forecastReading(all, stevens, now)!.links, [{ title: 'Avalanche forecast', name: 'Stevens Pass', detail: `3\u00a0Considerable · ${stevensUntil}`, source: 'Northwest Avalanche Center', color: '#ff9933', href: 'https://nwac.us/forecasts/avalanche/stevens-pass' }]);
    assert.match(forecastReading(all, stevens, now + 2 * DAY)!.links[0].detail, /^Forecast expired$/);
    assert.deepEqual(forecastReading(all, border, now)!.links.map(link => link.name), ['Coast', 'Stevens Pass'], 'overlapping zones are both offered');
});
test('“no zone” needs an answer from every provider that could cover the point', async () => {
    const none = { links: [], message: 'No avalanche forecast zone here' };
    assert.deepEqual(forecastReading(await session(), seattle, now), none);
    assert.equal(forecastReading(await session({ pending: [US] }), seattle, now), null);
    assert.deepEqual(forecastReading(await session({ failed: [CA] }), seattle, now), none, 'Canada could not cover Seattle');
    const noUS = await session({ failed: [US] });
    for (const point of [seattle, { latitude: 59.8053, longitude: -136.349 }]) { // the second is a US zone inside British Columbia
        const [us] = forecastReading(noUS, point, now)!.links;
        assert.match(us.detail, /Couldn’t check US forecasts/); assert.equal(us.href, 'https://avalanche.org/');
    }
    const [ca] = forecastReading(await session({ failed: [CA] }), regina, now)!.links;
    assert.match(ca.detail, /Couldn’t check Canadian forecasts/); assert.equal(ca.href, 'https://avalanche.ca/map?lat=51.00000&lng=-104.60000');
    assert.deepEqual(forecastReading(await session({}, [CA]), regina, now), none, 'a failed refresh keeps the loaded coverage');
});
test('a slow provider never holds back a zone that has loaded', async () => {
    const slow = await session({ pending: [CA] });
    assert.deepEqual(forecastReading(slow, border, now)!.links.map(link => link.name), ['Stevens Pass']);
    const row = forecastStatus(slow, view(border), now); assert.equal(row.pending, true); assert.equal(row.rating, '3 Considerable'); assert.equal(row.placeLinks.length, 1);
});
test('coverage follows the border instead of blaming Canada for US views', () => {
    for (const [name, longitude, latitude, ca, us] of [
        ['Mount Washington', -71.3, 44.27, false, true], ['Boston', -71.06, 42.36, false, true], ['Chicago', -87.6, 41.9, false, true], ['Mount Baker', -121.81, 48.78, false, true], ['Glacier Park', -113.8, 48.7, false, true],
        ['Garibaldi', -123, 49.85, true, false], ['Chic-Chocs', -66.1, 48.95, true, false], ['Long Range Mountains', -57.8, 49.6, true, false], ['Mount Logan', -140.4, 60.57, true, false], ['Haines Pass', -136.35, 59.8, true, true],
        ['Torngat Mountains', -64, 59, true, false], ['Toronto', -79.4, 43.7, true, false], ['Mont-Sainte-Anne', -70.9, 47.1, true, false],
        ['Mexico City', -99, 19, false, false],
    ] as const) assert.deepEqual([CA, US].map(provider => provider.covers([longitude, latitude, longitude, latitude])), [ca, us], name);
});
test('the row reports the center rating and only trouble that could affect the view', async () => {
    const row = (forecasts: Awaited<ReturnType<typeof session>>, center: typeof garibaldi) => { const { rating: value, placeText, message, error, partial, saved } = forecastStatus(forecasts, view(center), now); return { value, placeText, message, error, partial, saved }; };
    const fine = { message: '', error: false, partial: false, saved: false }, all = await session(), coast = `Map center: 3\u00a0Considerable ${coastUntil}.`, pass = `Map center: 3\u00a0Considerable ${stevensUntil}.`;
    assert.deepEqual(row(all, garibaldi), { ...fine, value: '3 Considerable', placeText: coast });
    assert.deepEqual(forecastStatus(all, view(garibaldi), now).placeLinks, [{ label: 'Coast forecast', href: 'https://avalanche.ca/en/forecasts/coast-report_coast' }]);
    assert.deepEqual(row(all, border), { ...fine, value: '3 Considerable', placeText: `Map center: Coast, 3\u00a0Considerable ${coastUntil}; Stevens Pass, 3\u00a0Considerable ${stevensUntil}.` });
    assert.deepEqual(row(all, regina), { ...fine, value: 'No zone here', placeText: 'No forecast zone at the map center.' });
    assert.deepEqual(row(await session({ failed: [US] }), { latitude: 50.5, longitude: -123 }), { ...fine, value: '3 Considerable', placeText: coast });
    assert.deepEqual(row(await session({ failed: [CA] }), border), { error: true, partial: true, saved: false, value: '3 Considerable', placeText: pass, message: 'Couldn’t load Canadian forecasts.' });
    const neither = await session({ failed: [CA, US] }), unchecked = forecastStatus(neither, view(border), now);
    assert.equal(unchecked.message, 'Couldn’t load Canadian and US forecasts.'); assert.equal(unchecked.placeText, 'Map center: forecast unavailable.', 'an unchecked center is not “no zone”'); assert.equal(unchecked.rated, false);
    assert.deepEqual(unchecked.placeLinks, [{ label: 'Check Avalanche Canada', href: 'https://avalanche.ca/map?lat=49.00000&lng=-121.50000' }, { label: 'Check Avalanche.org', href: 'https://avalanche.org/' }]);
    neither.retry(); const again = forecastStatus(neither, view(border), now);
    assert.equal(again.placeText, unchecked.placeText); assert.equal(again.message, 'Loading avalanche forecasts…'); assert.deepEqual(again.placeLinks, unchecked.placeLinks, 'Retry moves no link');
    // One provider never loaded and the other could not refresh: both are named.
    assert.equal(row(await session({ failed: [US] }, [CA, US]), border).message, 'Couldn’t load US forecasts. Couldn’t refresh Canadian forecasts. Showing loaded ones until they expire.');
    const busy = row(await session({ limited: [CA] }), border).message;
    assert.ok(busy.startsWith('Couldn’t load Canadian forecasts. Avalanche Canada is busy until '), busy);
    assert.deepEqual(row(await session({}, [US]), stevens), { error: true, partial: false, saved: true, value: '3 Considerable', placeText: pass, message: 'Couldn’t refresh US forecasts. Showing loaded ones until they expire.' });
});
test('a summit is rated wherever the map has moved, and says so while it is being looked up', async () => {
    const all = await session(), away = view(regina).bounds, summit = (point: typeof garibaldi | null, forecasts = all) => forecastStatus(forecasts, { place: 'Summit', point, bounds: away }, now);
    const rated = summit(garibaldi); assert.equal(rated.placeLabel, 'Summit'); assert.equal(rated.rating, '3 Considerable'); assert.equal(rated.placeText, `Summit: 3\u00a0Considerable ${coastUntil}.`);
    assert.equal(summit(regina).placeText, 'No forecast zone at the summit.');
    const waiting = summit(null); assert.equal(waiting.placeText, 'Summit: loading…'); assert.equal(waiting.pending, true); assert.equal(waiting.rated, false); assert.deepEqual(waiting.placeLinks, []);
    // A summit can be rated before its map has said where it is looking.
    assert.equal(forecastStatus(all, { place: 'Summit', point: garibaldi, bounds: null }, now).rating, '3 Considerable');
    // Between Maine and Montana lies Canada, which neither place needs.
    const noCanada = await session({ failed: [CA] }), montana = { latitude: 46, longitude: -110 };
    assert.equal(forecastStatus(noCanada, { place: 'Summit', point: { latitude: 45.9, longitude: -68.92 }, bounds: view(montana).bounds }, now).error, false);
    // The view needs only Canada; the summit's own provider still counts.
    const noUS = summit(stevens, await session({ failed: [US] })); assert.equal(noUS.retry, true); assert.equal(noUS.message, 'Couldn’t load US forecasts.'); assert.equal(noUS.placeText, 'Summit: forecast unavailable.');
    assert.equal(summit(garibaldi, await session({ pending: [US] })).message, '', 'a first load is not reported twice');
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
