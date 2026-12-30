import test from 'node:test';
import assert from 'node:assert/strict';
import { mountainTime } from '../../src/time/mountain-time.ts';
import { weatherPeakWindow, summarizeWeatherWeek } from '../../src/weather/weather-week.ts';
import { weatherDayWindow } from '../../src/weather/weather-day.ts';
import { createPeakWeatherClient, peakWeatherRequestUrl,
    validatePeakWeatherResponse, weatherRequestUrl, validateWeatherResponse, type WeatherDateWindow } from '../../src/weather/open-meteo-client.ts';
import { PEAK_WEATHER_MODELS } from '../../src/weather/peak-weather-models.ts';
import { WEATHER_MODELS } from '../../src/weather/weather-models.ts';
import '../helpers/time-zones.mts';
import { required } from '../helpers/required.mts';

const models = [required(PEAK_WEATHER_MODELS.find(model => model.id === 'gfs_global'))];
const summit = { latitude: 46.851731, longitude: -121.760395, elevation: 4391 };
const zone = required(mountainTime.resolve(summit.latitude, summit.longitude));
const window = weatherPeakWindow(zone, Date.parse('2024-03-12T12:00:00Z')).past;
function responseBody(dateWindow: WeatherDateWindow) {
    const start = Date.parse(dateWindow.startDate), end = Date.parse(dateWindow.endDate) + 86400_000;
    const time = Array.from({ length: (end - start) / 3600_000 }, (_, i) => (start + i * 3600_000) / 1000);
    const readings = (value: number): (number | null)[] => time.map(() => value);
    return { ...summit, utc_offset_seconds: 0,
        hourly_units: { time: 'unixtime', temperature_2m: '°C', precipitation: 'mm', wind_speed_10m: 'km/h', wind_gusts_10m: 'km/h', weather_code: 'wmo code', apparent_temperature: '°C', wind_direction_10m: '°', is_day: '' },
        hourly: { time, apparent_temperature: time.map(() => -2), wind_direction_10m: time.map(() => 225), is_day: time.map(() => 1), temperature_2m: readings(3), precipitation: readings(1), wind_speed_10m: readings(10), wind_gusts_10m: readings(20), weather_code: readings(0) } };
}

test('past summaries include midnight accumulation and exclude yesterday’s gust from today', () => {
    const body = responseBody(window), lastDay = required(window.days.at(-1));
    body.hourly.wind_gusts_10m[body.hourly.time.indexOf(lastDay.start / 1000)] = 500;
    body.hourly.wind_gusts_10m[body.hourly.time.indexOf(lastDay.end / 1000)] = 100;
    body.hourly.precipitation[body.hourly.time.indexOf(lastDay.end / 1000)] = 5;
    const days = summarizeWeatherWeek(validatePeakWeatherResponse(body, summit, window, models).models.gfs_global, window);
    assert.equal(days.at(-1)?.gust.high, 100);
    assert.equal(days.at(-1)?.precipitation.total, 28);
    assert.equal(days.find(day => day.window.date === '2024-03-10')?.hourly.length, 23);
    assert.ok(days.every(day => day.coreComplete));
    body.hourly.precipitation.fill(null);
    const missing = summarizeWeatherWeek(validatePeakWeatherResponse(body, summit, window, models).models.gfs_global, window);
    assert.ok(missing.every(day => day.partial && day.precipitation.total === null));
});

test('precipitation-only days retain useful partial totals instead of disappearing', () => {
    const body = responseBody(window);
    for (const field of ['temperature_2m', 'wind_speed_10m', 'wind_gusts_10m', 'weather_code'] as const) body.hourly[field].fill(null);
    const days = summarizeWeatherWeek(validatePeakWeatherResponse(body, summit, window, models).models.gfs_global, window);
    assert.ok(days.every(day => day.useful && day.partial && day.precipitation.complete));
    assert.ok(days.every(day => day.condition.label === 'Conditions unavailable' && day.temperature.high === null));
    assert.equal(days.at(-1)?.precipitation.total, 24);
});

test('peak response validates fields, grid, timestamps and missing values', () => {
    const body = responseBody(window);
    assert.equal(validatePeakWeatherResponse(body, summit, window, models).models.gfs_global.samples.length, 408);
    const corruptions: ((body: ReturnType<typeof responseBody>) => void)[] = [
        payload => payload.hourly.time.push(required(payload.hourly.time.at(-1)) + 3600),
        payload => {
            // Deliberately corrupt a provider reading.
            const temperatures: unknown[] = payload.hourly.temperature_2m;
            temperatures[0] = '2';
        },
        payload => { payload.hourly_units.precipitation = 'inch'; },
        payload => { payload.hourly.wind_gusts_10m.pop(); },
        payload => { payload.longitude = 0; },
        payload => { payload.elevation = 0; },
        payload => { payload.hourly.time[1] = payload.hourly.time[0]; },
        payload => { payload.hourly.time[0] -= 3600; },
    ];
    for (const corrupt of corruptions) {
        const changed = responseBody(window); corrupt(changed);
        assert.throws(() => validatePeakWeatherResponse(changed, summit, window, models), { code: 'invalid-response' });
    }
    body.hourly.temperature_2m.fill(null);
    assert.equal(validatePeakWeatherResponse(body, summit, window, models).models.gfs_global.samples[0].temperature, null);
});

test('peak transport handles provider refusal, timeout and cancellation', async () => {
    const hanging = createPeakWeatherClient({ fetchFn: () => new Promise(() => {}), timeoutMs: 15 });
    await assert.rejects(hanging.request(summit, window, models), { code: 'timeout' });
    const controller = new AbortController(), pending = hanging.request(summit, window, models, { signal: controller.signal });
    controller.abort(); await assert.rejects(pending, { name: 'AbortError' });
    for (const status of [400, 404]) {
        await assert.rejects(createPeakWeatherClient({ fetchFn: async () => new Response('', { status }) })
            .request(summit, window, models), /This weather model selection is unavailable.*Choose another model/);
    }
});

test('peak window covers sixteen completed and sixteen forecast days without exceeding the UTC API horizon', () => {
    for (const [lat, lon, clock, first, last, hours, pastFirst, pastHours] of [
        [46.85, -121.76, '2024-03-09T12:00:00Z', '2024-03-09', '2024-03-24', 383, '2024-02-22', 384],
        [46.85, -121.76, '2024-11-02T12:00:00Z', '2024-11-02', '2024-11-17', 385, '2024-10-17', 384],
        [46.85, -121.76, '2024-03-12T12:00:00Z', '2024-03-12', '2024-03-27', 384, '2024-02-25', 383],
        [46.85, -121.76, '2024-11-05T12:00:00Z', '2024-11-05', '2024-11-20', 384, '2024-10-20', 385],
        [-43.6, 170.14, '2024-07-12T12:30:00Z', '2024-07-13', '2024-07-28', 384, '2024-06-27', 384],
        [27.7, 85.3, '2024-07-12T12:30:00Z', '2024-07-12', '2024-07-27', 384, '2024-06-26', 384],
        [46.85, -121.76, '2024-07-12T01:30:00Z', '2024-07-11', '2024-07-26', 384, '2024-06-25', 384],
        [1.87, -157.43, '2024-07-12T12:30:00Z', '2024-07-13', '2024-07-28', 384, '2024-06-27', 384],
        [46.85, -121.76, '2025-01-05T12:00:00Z', '2025-01-05', '2025-01-20', 384, '2024-12-20', 384],
    ] as const) {
        const now = Date.parse(clock), localZone = required(mountainTime.resolve(lat, lon)), peak = weatherPeakWindow(localZone, now);
        assert.equal(peak.forecast.days.length, 16); assert.equal(peak.past.days.length, 16);
        assert.equal(peak.past.days[0].date, pastFirst);
        const lastPast = required(peak.past.days.at(-1)), lastForecast = required(peak.forecast.days.at(-1));
        assert.equal((lastPast.end - peak.past.days[0].start) / 3600_000, pastHours);
        assert.equal(peak.today, first); assert.equal(lastForecast.date, last);
        assert.equal(lastPast.end, peak.forecast.days[0].start);
        assert.equal((lastForecast.end - peak.forecast.days[0].start) / 3600_000, hours);
        assert.ok(peak.forecast.days.every(day => day.cutoff === day.end && !day.partial));
        assert.ok(peak.past.days.every(day => day.end <= now && !day.partial));
        assert.ok(Date.parse(peak.startDate) <= peak.past.days[0].start);
        const apiLastDate = Date.parse(`${clock.slice(0, 10)}T00:00:00Z`) + 15 * 86400_000;
        assert.equal(Date.parse(peak.endDate), apiLastDate);
        assert.ok((apiLastDate - Date.parse(peak.startDate)) / 86400_000 <= 32);
        assert.doesNotThrow(() => peakWeatherRequestUrl(summit, peak, models));
        const data = validatePeakWeatherResponse(responseBody(peak), summit, peak, models).models.gfs_global;
        assert.ok(summarizeWeatherWeek(data, peak.past).every(day => day.coreComplete && !day.partial));
        const summaries = summarizeWeatherWeek(data, peak.forecast);
        assert.ok(summaries.slice(0, -1).every(day => day.coreComplete));
        assert.equal(summaries.at(-1)?.partial, lastForecast.end >= apiLastDate + 86400_000);
        assert.equal(peak.partial, true);
        assert.throws(() => weatherDayWindow(peak.forecast.days[1].date, localZone, now), /future ascent/);
    }
});

test('combined request validates padded future data without widening ascent bounds', () => {
    const peak = weatherPeakWindow(zone, Date.parse('2024-11-05T12:00:00Z'));
    const url = new URL(peakWeatherRequestUrl(summit, peak, models));
    assert.equal(url.origin + url.pathname, 'https://api.open-meteo.com/v1/forecast');
    assert.equal(url.searchParams.get('models'), 'gfs_global');
    assert.equal(url.searchParams.get('start_date'), peak.startDate);
    assert.equal(url.searchParams.get('end_date'), peak.endDate);
    assert.equal(url.searchParams.get('elevation'), '4391');
    assert.equal(url.searchParams.get('timeformat'), 'unixtime');
    assert.equal(url.searchParams.get('timezone'), 'GMT');
    const body = responseBody(peak), data = validatePeakWeatherResponse(body, summit, peak, models).models.gfs_global;
    const forecast = summarizeWeatherWeek(data, peak.forecast);
    assert.ok(forecast.slice(0, -1).every(day => day.coreComplete && day.precipitation.total === 24 && day.hourly.length === 24));
    assert.equal(forecast.at(-1)?.hourly.length, 16);
    assert.equal(forecast.at(-1)?.precipitation.total, 15);
    assert.equal(forecast.at(-1)?.partial, true);
    assert.ok(forecast[0].hourly.some(row => row.time > Date.parse('2024-11-05T12:00:00Z')));
    assert.throws(() => weatherRequestUrl(summit, peak, WEATHER_MODELS[0]));
    assert.throws(() => validateWeatherResponse(body, summit, peak, WEATHER_MODELS[0]), { code: 'invalid-response' });
    assert.throws(() => peakWeatherRequestUrl(summit, { ...peak, startDate: '2024-02-30' }, models));
    assert.throws(() => peakWeatherRequestUrl(summit, { ...peak, endDate: '2024-12-01' }, models));
    const maximum = { startDate: '2024-11-01', endDate: '2024-12-03' };
    assert.equal(validatePeakWeatherResponse(responseBody(maximum), summit, maximum, models).models.gfs_global.samples.length, 792);
    assert.doesNotThrow(() => peakWeatherRequestUrl(summit, maximum, models));
    const oversizedWindow = { ...maximum, endDate: '2024-12-04' }, oversized = responseBody(oversizedWindow);
    assert.throws(() => peakWeatherRequestUrl(summit, oversizedWindow, models));
    assert.throws(() => validatePeakWeatherResponse(oversized, summit, oversizedWindow, models), { code: 'invalid-response' });
});

test('past and forecast share one private request with a five-minute cache and known limit cooldown', async () => {
    const peak = weatherPeakWindow(zone, Date.parse('2024-11-05T12:00:00Z'));
    let calls = 0, now = Date.parse('2024-11-05T12:00:00Z'), limited = false;
    const client = createPeakWeatherClient({ now: () => now, fetchFn: async (url, init) => {
        assert.ok(init); assert.ok(typeof url === 'string');
        calls++; assert.equal(init.credentials, 'omit'); assert.equal(init.referrerPolicy, 'no-referrer');
        assert.equal(init.redirect, 'error');
        assert.ok(!/[?&](?:pid|cid|name|gpx)=/.test(url));
        return limited ? new Response('', { status: 429, headers: { 'retry-after': '120' } })
            : new Response(JSON.stringify(responseBody(peak)), { headers: { 'content-type': 'application/json' } });
    } });
    const [past, forecast] = await Promise.all([client.request(summit, peak, models), client.request(summit, peak, models)]);
    assert.equal(past, forecast); assert.equal(calls, 1);
    assert.equal(summarizeWeatherWeek(past.models.gfs_global, peak.past).length, 16);
    assert.equal(summarizeWeatherWeek(forecast.models.gfs_global, peak.forecast).length, 16);
    now += 299_999; await client.request(summit, peak, models); assert.equal(calls, 1);
    now += 1; await client.request(summit, peak, models); assert.equal(calls, 2);
    limited = true; client.clear(); await assert.rejects(client.request(summit, peak, models), { code: 'rate-limit' });
    client.clear(); await assert.rejects(client.request(summit, peak, models), { code: 'rate-limit' }); assert.equal(calls, 3);
});
