// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { box, canadianBodies, canadianFixture, usCollection, usFixture, DAY } from '../helpers/avalanche-fixture.mts';
import { forecastRating, forecastZonesAt, nextForecastChange, type ForecastZone } from '../../src/avalanche/forecast-core.ts';
import { FORECAST_LIMITS, FORECAST_PROVIDERS } from '../../src/avalanche/forecast-providers.ts';

const now = Date.parse('2026-12-29T06:00:00Z');
const [CA, US] = FORECAST_PROVIDERS;
const readCanada = (areas: unknown, metadata: unknown, products: unknown) => CA.read([areas, metadata, products]);
const readUS = (body: unknown) => US.read([body]);
const canada = (...args: Parameters<typeof canadianFixture>) => CA.read(canadianBodies(...args));
const coast = { id: 'coast', title: 'Garibaldi-Tantalus', box: [-124, 49.5, -122, 51] };

const usZone = () => usFixture({ start_date: new Date(now - 1000).toISOString().slice(0, 19), end_date: new Date(now + DAY).toISOString().slice(0, 19) });
for (const [provider, bodies, geometries] of [
    [CA, () => canadianBodies([coast, { ...coast, id: 'second' }], now), (body: unknown[]) => (body[0] as { features: { geometry: unknown }[] }).features],
    [US, () => [usCollection(usZone(), usFixture({}, 2))], (body: unknown[]) => (body[0] as { features: { geometry: unknown }[] }).features],
] as const) test(`${provider.name} meets the shared provider contract`, () => {
    const zones = provider.read(bodies());
    assert.equal(zones.length, 2); assert.equal(forecastRating(zones[0], now).label, '3 Considerable');
    assert.ok(zones.every(zone => zone.id.startsWith(`${provider.id}:`) && zone.url.startsWith('https://') && zone.issuer));
    assert.ok(provider.urls.every(url => new URL(url).protocol === 'https:' && !new URL(url).search), 'requests carry no location');
    for (const geometry of [{ type: 'Point', coordinates: [0, 0] }, { type: 'Polygon', coordinates: [box(-122, 47, -121, 48).slice(0, 4)] }, null]) {
        const broken = bodies(); geometries(broken)[1].geometry = geometry;
        assert.throws(() => provider.read(broken), { code: 'invalid-response' }, 'one bad zone cannot become a silent gap');
    }
    for (const empty of [[], [null, null, null], [{ features: [] }, [], []]]) assert.throws(() => provider.read(empty));
});
test('Canadian areas, metadata and products join into one zone with the highest band', () => {
    const [zone] = canada([{ ...coast, ratings: ['moderate', 'high', 'low'], owner: 'Parks Canada' }], now);
    assert.equal(zone.name, 'Garibaldi-Tantalus'); assert.equal(zone.issuer, 'Parks Canada');
    assert.equal(zone.url, 'https://avalanche.ca/en/forecasts/coast-report_coast');
    assert.deepEqual(forecastRating(zone, now), { level: 4, expired: false, label: '4 High', until: now + DAY / 2 }, 'the bulletin ends before its open-ended rating');
    assert.deepEqual(forecastRating(zone, now + DAY / 2), { level: 0, expired: true, label: 'Forecast expired', until: null }, 'expiry outranks an open-ended rating');
});
test('a multi-day Canadian forecast uses the period containing now', () => {
    const rating = (value: string) => ({ alp: value, tln: 'low', btl: 'low' });
    const [zone] = canada([{ ...coast, validUntil: now + 3 * DAY, icons: [
        { from: '0001-01-01T00:00:00Z', to: '2026-12-29T19:45:00Z', ratings: rating('considerable') },
        { from: '2026-12-29T19:45:00Z', to: '2026-12-30T19:45:00Z', ratings: rating('moderate') },
        { from: '2026-12-30T19:45:00Z', to: '9999-12-31T00:00:00Z', ratings: { alp: 'norating', tln: 'norating', btl: 'norating' } }] }], now);
    const edge = Date.parse('2026-12-29T19:45:00Z');
    assert.equal(forecastRating(zone, edge - 1).level, 3); assert.equal(forecastRating(zone, edge).level, 2);
    assert.equal(forecastRating(zone, now).until, edge, 'a rating ends with its own period');
    assert.equal(nextForecastChange([zone], now), edge); assert.equal(nextForecastChange([zone], edge), edge + DAY);
    assert.equal(nextForecastChange([zone], now + 4 * DAY), null);
});
test('unrated and unknown Canadian words never become Low', () => {
    for (const word of ['norating', 'earlyseason', 'spring', 'toString', 'LOW']) {
        const [zone] = canada([{ ...coast, ratings: [word, word, word] }], now);
        assert.deepEqual(forecastRating(zone, now), { level: 0, expired: false, label: 'No rating', until: null }, word);
    }
});
test('a Canadian set read across an update is a mismatch, not a smaller map', () => {
    const other = { id: 'other', title: 'Other', box: [-120, 49.5, -119, 51] };
    const both = canadianFixture([coast, other], now), one = canadianFixture([coast], now);
    const mismatch = (error: unknown) => (error as { code: string }).code === 'mismatch';
    assert.throws(() => readCanada(both.areas, one.metadata, both.products), mismatch);
    assert.throws(() => readCanada(both.areas, both.metadata, one.products), mismatch);
    const renamed = structuredClone(both); renamed.products[0].id = 'newer';
    assert.throws(() => readCanada(renamed.areas, renamed.metadata, renamed.products), mismatch);
});
test('Canadian links must be forecasts on avalanche.ca', () => {
    for (const url of ['http://avalanche.ca/en/forecasts/a', 'https://avalanche.ca.example/en/forecasts/a', 'https://user@avalanche.ca/en/forecasts/a',
        'https://avalanche.ca/en/news', 'javascript:alert(1)', null]) {
        const data = canadianFixture([coast], now); (data.metadata[0] as { url: unknown }).url = url;
        assert.throws(() => readCanada(data.areas, data.metadata, data.products), /link/, String(url));
    }
});
test('US offset-free times are UTC in every local time zone', () => {
    const previous = process.env.TZ;
    try {
        for (const zone of ['America/Los_Angeles', 'Asia/Tokyo', 'UTC']) {
            process.env.TZ = zone;
            assert.equal(readUS(usCollection(usFixture()))[0].expiresAt, Date.parse('2026-12-30T02:00:00Z'), zone);
        }
    } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});
test('US -1 and undated zones have no rating; an unknown rating rejects the feed', () => {
    const rate = (patch: object) => forecastRating(readUS(usCollection(usFixture(patch as Record<string, unknown>)))[0], now);
    assert.equal(rate({}).label, '3 Considerable');
    assert.equal(rate({ danger_level: -1 }).label, 'No rating'); assert.equal(rate({ danger_level: 0 }).label, 'No rating');
    assert.equal(rate({ danger_level: -1, start_date: null, end_date: null }).expired, false);
    assert.equal(rate({ start_date: null, end_date: null }).label, 'No rating', 'a rating without validity is not current');
    assert.equal(rate({ end_date: '2026-12-29T05:59:00' }).label, 'Forecast expired');
    for (const danger_level of ['3', 6, 2.5, null, undefined]) assert.throws(() => rate({ danger_level }), /rating/);
});
test('US links are HTTPS, with one named upgrade and safe fallbacks', () => {
    const link = (value: unknown, center: unknown = 'https://nwac.us/') => readUS(usCollection(usFixture({ link: value, center_link: center })))[0].url;
    assert.equal(link('http://www.missoulaavalanche.org/forecasts/#/seeley-lake'), 'https://www.missoulaavalanche.org/forecasts/#/seeley-lake');
    assert.equal(link('http://nwac.us/zone'), 'https://nwac.us/');
    assert.equal(link('javascript:alert(1)', 'http://nwac.us/'), 'https://avalanche.org/');
    assert.equal(link('https://user:pass@nwac.us/', null), 'https://avalanche.org/');
});
test('point lookup honors holes, separate polygons and overlaps', () => {
    const feature = usFixture(); feature.geometry = { type: 'MultiPolygon', coordinates: [
        [box(-122, 47, -121, 48), box(-121.6, 47.4, -121.4, 47.6)], [box(-120, 47, -119, 48)]] } as never;
    const zones = [...readUS(usCollection(feature)), ...canada([{ ...coast, box: [-122, 47.8, -120, 49] }], now)];
    const names = (lon: number, lat: number) => forecastZonesAt(zones, lon, lat).map(zone => zone.id.slice(0, 2));
    assert.deepEqual(names(-121.8, 47.2), ['us']); assert.deepEqual(names(-121.5, 47.5), [], 'inside the hole');
    assert.deepEqual(names(-119.5, 47.5), ['us']); assert.deepEqual(names(-121.5, 47.9), ['us', 'ca']);
    assert.deepEqual(names(-100, 40), []);
});
test('malformed boundaries, times and oversized feeds are rejected whole', () => {
    const bad = (geometry: unknown) => () => readUS(usCollection({ ...usFixture(), geometry }));
    assert.throws(bad({ type: 'Point', coordinates: [0, 0] }), /boundary/);
    assert.throws(bad({ type: 'Polygon', coordinates: [box(-122, 47, -121, 48).slice(0, 4)] }), /Unclosed/);
    assert.throws(bad({ type: 'Polygon', coordinates: [box(-190, 47, -121, 48)] }), /boundary/);
    assert.throws(bad({ type: 'Polygon', coordinates: [Array(FORECAST_LIMITS.vertices + 1).fill([0, 0])] }), { code: 'overflow' });
    assert.throws(() => readUS(usCollection(usFixture({ end_date: 'tomorrow' }))), /time/);
    assert.throws(() => readUS(usCollection(...Array.from({ length: FORECAST_LIMITS.zones + 1 }, (_, id) => usFixture({}, id)))), /zones/);
    assert.throws(() => readUS(usCollection(usFixture(), usFixture())), /zone/, 'duplicate IDs');
});
test('provider text is bounded and stripped of control and direction marks', () => {
    const zone: ForecastZone = canada([{ ...coast, title: `A\u202e\n${'b'.repeat(400)}` }], now)[0];
    assert.equal(zone.name.length, 200); assert.match(zone.name, /^A b+$/);
});
