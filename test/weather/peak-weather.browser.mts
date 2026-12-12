import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserWindow, builtBundle, fixtureDom, iifeBundle, type FixtureWindow } from '../helpers/fixture-dom.mts';
import { rect } from '../helpers/page-types.mts';
import type * as MapLocationMenu from '../../src/maps/map-location-menu.ts';
import { PEAK_WEATHER_MODELS } from '../../src/weather/peak-weather-models.ts';
import { airQualityFixture } from '../helpers/air-quality-fixture.mts';
import { weatherFixture, weatherModelFixture } from '../helpers/weather-fixture.mts';
import { readPeakWeatherSubject } from '../../src/weather/peak-weather-subject.ts';
import { peakUnitHeadings, withPeakElevation } from '../helpers/peak-unit-fixture.mts';

type Values = Record<string, unknown>;
type RequestOptions = RequestInit & { signal: AbortSignal };
type FixtureFetch = (url: string, init: RequestOptions) => Response | Promise<Response>;
type StorageListener = (changes: Record<string, { newValue?: Values }>, area: string) => void;
interface SetupOptions {
    beforeMount?: (win: WeatherWindow) => void;
    html?: string; fetchFn?: FixtureFetch; lazy?: boolean; now?: string; storedSettings?: Values; localModels?: Values;
    readSettings?: () => Promise<{ bpbSettings?: Values }>; readModels?: () => Promise<Values>;
    saveModels?: (values: Values) => Promise<unknown>; metadataFn?: FixtureFetch; aqiFn?: FixtureFetch;
}
interface CapturedRequest { url: string; init: RequestOptions }
// The stubbed extension API and the test-built location menu on the page window.
interface WeatherChrome {
    storage: {
        local: { get(key: string | string[]): Promise<Values>; set(values: Values): Promise<unknown> };
        sync: { get(): Promise<{ bpbSettings?: Values }> };
        onChanged: { addListener(fn: StorageListener): void; removeListener(fn: StorageListener): void };
    };
    runtime?: { sendMessage(message: { type: string; patch: Values }): Promise<unknown> };
}
type WeatherWindow = FixtureWindow & { chrome: WeatherChrome; testMapMenu: typeof MapLocationMenu };
interface HeldRequest { url: string; init: RequestOptions; resolve: (response: Response) => void }

const [peak, bundle] = await Promise.all([
    readFile(new URL('../fixtures/pages/peak-rainier.html', import.meta.url), 'utf8'),
    readFile(new URL('../../dist/content/peak-weather.js', import.meta.url), 'utf8'),
]);
// The stylesheets the manifest injects with peak-weather.js, so layout and
// scrolling match the extension on the page.
const manifest = JSON.parse(await readFile(new URL('../../manifest.json', import.meta.url), 'utf8')) as { content_scripts: { js?: string[]; css?: string[] }[] };
const weatherCss = (await Promise.all(manifest.content_scripts.find(entry => entry.js?.includes('content/peak-weather.js'))!.css!
    .map(file => builtBundle(file)))).join('\n');
const menuBundle = await iifeBundle('test/helpers/map-location-menu-harness.mts', { globalName: 'testMapMenu' });
const pause = () => new Promise(resolve => setImmediate(resolve));
const waitFor = async (predicate: () => unknown) => {
    const deadline = Date.now() + 2000;
    while (!predicate()) { if (Date.now() > deadline) throw new Error('Peak weather did not settle'); await new Promise(resolve => setTimeout(resolve, 0)); }
};
const reply = (url: string, _init?: RequestOptions) => {
    const query = new URL(url).searchParams;
    const hours = (Date.parse(query.get('end_date')!) - Date.parse(query.get('start_date')!)) / 3600_000 + 24;
    return new Response(JSON.stringify(weatherFixture({ startDate: query.get('start_date')!, hours,
        latitude: Number(query.get('latitude')), longitude: Number(query.get('longitude')),
        elevation: query.has('elevation') ? Number(query.get('elevation')) : 1200 })), { headers: { 'content-type': 'application/json' } });
};
function setup({ html = peak, fetchFn = reply, lazy = false, now = '2024-11-05T12:00:00Z', storedSettings = {}, readSettings, localModels = {}, readModels, saveModels, metadataFn, aqiFn, beforeMount }: SetupOptions = {}) {
    const fixture = fixtureDom(html, { url: 'https://www.peakbagger.com/peak.aspx?pid=2296' });
    const win = fixture.window as WeatherWindow;
    win.document.head.append(Object.assign(win.document.createElement('style'), { textContent: weatherCss }));
    const requests: CapturedRequest[] = [], metadataRequests: CapturedRequest[] = [], listeners: StorageListener[] = [];
    const observers: { callback: (entries: { isIntersecting: boolean }[]) => void; disconnected: boolean }[] = [], resizeObservers: { callback: () => void; disconnected: boolean }[] = [];
    let clock = Date.parse(now);
    win.Date.now = () => clock;
    win.scrollBy = () => {};
    win.chrome = { storage: { local: { get: async (key: string | string[]) => Array.isArray(key) && key.includes('bpbDeviceSettings') ? {} : (readModels ? readModels() : localModels), set: saveModels || (async (values: Values) => { Object.assign(localModels, values); }) }, sync: { get: readSettings || (async () => ({ bpbSettings: { units: 'imperial', ...storedSettings } })) }, onChanged: {
        addListener: (fn: StorageListener) => listeners.push(fn), removeListener: (fn: StorageListener) => listeners.splice(listeners.indexOf(fn), 1),
    } } };
    win.chrome.runtime = { sendMessage: async (message: { type: string; patch: Values }) => {
        if (message.type !== 'SETTINGS_PATCH') return;
        await win.chrome.storage.local.set(message.patch); // controlled persistence hooks for these UI tests
        Object.assign(storedSettings, message.patch);
        return { ok: true, settings: { units: 'imperial', ...storedSettings } };
    } };
    if (lazy) (win as { IntersectionObserver: unknown }).IntersectionObserver = class {
        callback: (entries: { isIntersecting: boolean }[]) => void; disconnected = false;
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { this.callback = callback; observers.push(this); }
        observe() {} disconnect() { this.disconnected = true; }
    };
    // Eager cases read without waiting for the viewport, as the gate does where
    // no observer exists; card-read-gate.browser.mts covers the real observer.
    else (win as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
    let chartWidth = 620;
    win.HTMLElement.prototype.getBoundingClientRect = () => rect({ width: chartWidth, height: 184, left: 0, top: 0 });
    win.SVGElement.prototype.getBoundingClientRect = () => rect({ width: chartWidth, height: 184, left: 0, top: 0 });
    (win as { ResizeObserver: unknown }).ResizeObserver = class {
        callback: () => void; disconnected = false;
        constructor(callback: () => void) { this.callback = callback; resizeObservers.push(this); }
        observe() {} disconnect() { this.disconnected = true; }
    };
    (win as { fetch: unknown }).fetch = async (url: string, init: RequestOptions) => {
        if (new URL(url).pathname.startsWith('/data/')) {
            metadataRequests.push({ url, init });
            return metadataFn ? metadataFn(url, init) : new Response(JSON.stringify({ last_run_initialisation_time: Math.floor(clock / 1000) - 3600,
                last_run_availability_time: Math.floor(clock / 1000) - 600, update_interval_seconds: 21600 }), { headers: { 'content-type': 'application/json' } });
        }
        requests.push({ url, init });
        if (new URL(url).hostname === 'air-quality-api.open-meteo.com') return aqiFn ? aqiFn(url, init) : new Response(JSON.stringify(airQualityFixture({ now: clock })), { headers: { 'content-type': 'application/json' } });
        const response = await fetchFn(url, init);
        if (!response.ok) return response;
        const body = weatherModelFixture(await response.json(), new URL(url).searchParams.get('models')!.split(','), Object.fromEntries(PEAK_WEATHER_MODELS.map(model => [model.id,
            Date.parse(new Date(clock).toISOString().slice(0, 10)) / 1000 + model.forecastDays * 86400])));
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    };
    win.postMessage = (data: unknown) => win.dispatchEvent(new win.MessageEvent('message', { source: browserWindow(win), origin: win.location.origin, data }));
    win.eval(menuBundle);
    const locationMenu = win.testMapMenu.createMapLocationMenu({ window: browserWindow(win), client: { lookup: async () => 1957, clear() {} } });
    beforeMount?.(win);
    win.eval(bundle);
    return { win, locationMenu, doc: win.document, requests, metadataRequests, listeners, observers, resizeObservers,
        setNow: (next: string) => { clock = Date.parse(next); },
        resize: (width: number) => { chartWidth = width; resizeObservers.filter(observer => !observer.disconnected).forEach(observer => observer.callback()); },
        close: () => { win.dispatchEvent(new win.PageTransitionEvent('pagehide')); locationMenu.dispose(); win.close(); } };
}
const settled = async (env: ReturnType<typeof setup>, { past = true } = {}) => {
    await waitFor(() => env.doc.querySelectorAll('.bpb-week-day').length === 16 && env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false');
    if (past) env.doc.querySelector('[data-period="past"]').click();
};
const chooseModel = (env: ReturnType<typeof setup>, id: string) => {
    const select = env.doc.querySelector('#bpb-peak-weather-model');
    select.value = id; select.dispatchEvent(new env.win.Event('change'));
};
const openLocationMenu = (env: ReturnType<typeof setup>, latitude = 46.8, longitude = -121.7, extra = {}) => {
    const frame = env.doc.getElementById('Gmap');
    frame.getBoundingClientRect = () => rect({ left: 10, top: 10, right: 650, bottom: 435, width: 640, height: 425 });
    env.locationMenu.show({ latitude, longitude, x: 100, y: 100, ...extra }, frame);
};
const selectLocation = (env: ReturnType<typeof setup>, latitude: number, longitude: number) => {
    openLocationMenu(env, latitude, longitude); env.doc.querySelector('#bpb-peak-weather-menu button').click();
};

test('map weather discovery stays visible across locations and is absent on mapless peaks', async () => {
    const env = setup();
    try {
        await settled(env, { past: false });
        const hint = env.doc.querySelector('.bpb-week-map-hint');
        assert.equal(hint.hidden, false);
        assert.equal(hint.textContent, 'Right-click the map for weather at any point.');
        assert.equal(env.requests.length, 1, 'showing the hint only loads the normal summit weather');
        selectLocation(env, 46.8, -121.7);
        await waitFor(() => env.doc.querySelector('.bpb-week-location-name').textContent === '46.8000, -121.7000');
        assert.equal(hint.hidden, false, 'users can discover how to choose another point');
        assert.equal(env.requests.length, 2, 'only explicit location selection requests more weather');
    } finally { env.close(); }
    const noMap = setup({ html: peak.replace(/<iframe id="Gmap"[\s\S]*?<\/iframe>/, '') });
    try {
        await settled(noMap, { past: false });
        assert.equal(noMap.doc.querySelector('.bpb-week-map-hint').hidden, true);
        assert.equal(noMap.requests.length, 1, 'mapless peaks still load summit weather');
    } finally { noMap.close(); }
});

test('map weather menu fetches only on activation, uses terrain elevation and resets from page memory', async () => {
    const env = setup();
    try {
        await settled(env, { past: false });
        const initialLabel = env.doc.querySelector('.bpb-week-sub').textContent;
        openLocationMenu(env);
        const menu = env.doc.querySelector('#bpb-peak-weather-menu');
        assert.equal(menu.hidden, false); assert.equal(env.doc.activeElement, menu.querySelector('button'));
        assert.equal(menu.querySelector('button').textContent, 'Forecast and archive for this location');
        assert.equal(env.requests.length, 1);
        menu.querySelector('button').click();
        await waitFor(() => env.requests.length === 2 && env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false');
        const query = new URL(env.requests[1].url).searchParams;
        assert.equal(query.get('latitude'), '46.8'); assert.equal(query.get('longitude'), '-121.7'); assert.equal(query.has('elevation'), false);
        assert.equal(menu.hidden, true); assert.equal(env.doc.querySelector('.bpb-week-location-reset').disabled, false);
        assert.equal(env.doc.querySelector('.bpb-week-location-name').textContent, '46.8000, -121.7000');
        env.doc.querySelector('[data-period="past"]').click();
        assert.equal(env.requests.length, 2); assert.match(env.doc.querySelector('.bpb-week-models').textContent, /Selected location timezone/);
        env.doc.querySelector('.bpb-week-location-reset').click();
        assert.equal(env.requests.length, 2); assert.equal(env.doc.querySelector('.bpb-week-location-name').textContent, 'At the summit');
        assert.equal(env.doc.querySelector('.bpb-week-location-reset').disabled, true);
        env.doc.querySelector('[data-period="forecast"]').click(); assert.equal(env.doc.querySelector('.bpb-week-sub').textContent, initialLabel);
    } finally { env.close(); }
});

test('location transactions preserve truthful old labels, cancel races and retain summit weather on failure', async () => {
    const held: HeldRequest[] = []; let hold = false, fail = false;
    const env = setup({ fetchFn: (url, init) => fail ? new Response('', { status: 503 }) : hold
        ? new Promise(resolve => held.push({ url, init, resolve })) : reply(url) });
    try {
        await settled(env, { past: false }); hold = true;
        selectLocation(env, 46.8, -121.7); await waitFor(() => held.length === 1);
        assert.equal(env.doc.querySelector('.bpb-week-location-name').textContent, 'At the summit');
        assert.match(env.doc.querySelector('.bpb-week-status').textContent, /Loading 46.8000, -121.7000/);
        const originalDays = env.doc.querySelector('.bpb-week-days').textContent;
        selectLocation(env, 46.7, -121.6); await waitFor(() => held.length === 2);
        assert.equal(held[0].init.signal.aborted, true);
        held[0].resolve(reply(held[0].url));
        assert.equal(env.doc.querySelector('.bpb-week-days').textContent, originalDays);
        env.doc.querySelector('.bpb-week-location-reset').click();
        assert.equal(held[1].init.signal.aborted, true);
        held[1].resolve(reply(held[1].url));
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(env.doc.querySelector('.bpb-week-location-name').textContent, 'At the summit');
        hold = false; fail = true; selectLocation(env, 46.6, -121.5);
        await waitFor(() => env.doc.querySelector('.bpb-week-status').textContent.includes('Could not load'));
        assert.equal(env.doc.querySelector('.bpb-week-location-name').textContent, 'At the summit');
        assert.equal(env.doc.querySelector('.bpb-week-days').textContent, originalDays);
        assert.match(env.doc.querySelector('.bpb-week-status').textContent, /46.6000, -121.5000/);
    } finally { env.close(); }
});

test('selected location resolves its own civil days and resets unavailable regional models without storing coordinates', async () => {
    const writes: Values[] = [], env = setup({ saveModels: async value => writes.push(value) });
    try {
        await settled(env, { past: false }); chooseModel(env, 'gfs_hrrr');
        await waitFor(() => env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false');
        selectLocation(env, 35.68, 139.76);
        await waitFor(() => env.doc.querySelector('.bpb-week-location-name').textContent === '35.6800, 139.7600');
        assert.match(env.doc.querySelector('.bpb-week-models').textContent, /Selected location timezone: Asia\/Tokyo/);
        assert.equal(env.doc.querySelector('.bpb-week-day').dataset.date, '2024-11-05');
        assert.equal(env.doc.querySelector('#bpb-peak-weather-model').value, 'gfs_global');
        assert.deepEqual(writes.map(value => ({ ...value })), [{ bpbPeakWeatherModelForecast: 'gfs_hrrr' }]);
    } finally { env.close(); }
});

test('known rate limits keep the map menu dismissible and prevent location requests during cooldown', async () => {
    let limited = false;
    const env = setup({ fetchFn: url => limited ? new Response('', { status: 429, headers: { 'retry-after': '120' } }) : reply(url) });
    try {
        await settled(env, { past: false }); limited = true; env.doc.querySelector('.bpb-week-refresh').click();
        await waitFor(() => env.doc.querySelector('.bpb-week-status').dataset.kind === 'rate-limit');
        const count = env.requests.length;
        openLocationMenu(env);
        const menu = env.doc.querySelector('#bpb-peak-weather-menu');
        assert.equal(menu.hidden, false); assert.equal(menu.querySelector('button').disabled, true);
        menu.querySelector('button').click(); assert.equal(env.requests.length, count);
        menu.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); assert.equal(menu.hidden, true);
    } finally { env.close(); }
});

test('an open menu becomes usable when the known cooldown expires without reopening it', async () => {
    let limited = false;
    const env = setup({ fetchFn: url => limited ? new Response('', { status: 429, headers: { 'retry-after': '120' } }) : reply(url) });
    try {
        await settled(env, { past: false }); limited = true; env.doc.querySelector('.bpb-week-refresh').click();
        await waitFor(() => env.doc.querySelector('.bpb-week-status').dataset.kind === 'rate-limit');
        openLocationMenu(env); const menu = env.doc.querySelector('#bpb-peak-weather-menu'), action = menu.querySelector('button');
        assert.equal(action.disabled, true); assert.equal(env.doc.activeElement, menu);
        env.setNow('2024-11-05T12:03:00Z');
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { units: 'imperial' } } }, 'sync')); await pause();
        assert.equal(action.disabled, false); assert.equal(action.title, ''); assert.equal(env.doc.activeElement, action);
        limited = false; action.click();
        await waitFor(() => env.doc.querySelector('.bpb-week-location-name').textContent === '46.8000, -121.7000');
    } finally { env.close(); }
});

test('failed location selection can retry the same map point and names the actual retry target', async () => {
    let fail = false;
    const env = setup({ fetchFn: url => fail ? new Response('', { status: 503 }) : reply(url) });
    try {
        await settled(env, { past: false }); fail = true; selectLocation(env, 46.8, -121.7);
        await waitFor(() => env.doc.querySelector('.bpb-week-status').textContent.includes('Could not load'));
        assert.equal(env.doc.querySelector('.bpb-week-location-name').textContent, 'At the summit');
        assert.equal(env.doc.querySelector('.bpb-week-refresh').textContent, 'Retry');
        assert.equal(env.doc.querySelector('.bpb-week-refresh').getAttribute('aria-label'), 'Retry weather for 46.8000, -121.7000');
        fail = false; selectLocation(env, 46.8, -121.7);
        await waitFor(() => env.doc.querySelector('.bpb-week-location-name').textContent === '46.8000, -121.7000');
        assert.equal(env.requests.length, 3); assert.equal(env.doc.querySelector('.bpb-week-refresh').textContent, 'Refresh');
    } finally { env.close(); }
});

test('failed reset remains retryable when a point supersedes the first summit request', async () => {
    const held: HeldRequest[] = []; let fail = false, hold = true;
    const env = setup({ fetchFn: (url, init) => fail ? new Response('', { status: 503 }) : hold
        ? new Promise(resolve => held.push({ url, init, resolve })) : reply(url) });
    try {
        await waitFor(() => held.length === 1); selectLocation(env, 46.8, -121.7);
        await waitFor(() => held.length === 2); held[1].resolve(reply(held[1].url));
        await waitFor(() => env.doc.querySelector('.bpb-week-location-name').textContent === '46.8000, -121.7000'
            && env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false');
        assert.equal(held[0].init.signal.aborted, true);
        fail = true; env.doc.querySelector('.bpb-week-location-reset').click();
        await waitFor(() => env.doc.querySelector('.bpb-week-status').textContent.includes('Could not load summit'));
        assert.equal(env.doc.querySelector('.bpb-week-location-reset').disabled, false);
        assert.equal(env.doc.querySelector('.bpb-week-refresh').getAttribute('aria-label'), 'Retry summit weather');
        fail = hold = false; env.doc.querySelector('.bpb-week-location-reset').click();
        await waitFor(() => env.doc.querySelector('.bpb-week-location-name').textContent === 'At the summit'
            && env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false');
        assert.equal(env.doc.querySelector('.bpb-week-location-reset').disabled, true); assert.equal(env.requests.length, 4);
    } finally { env.close(); }
});

test('a point selected before any readings load uses its own identity, elevation and civil day immediately', async () => {
    const held: HeldRequest[] = [], env = setup({ now: '2024-11-05T02:00:00Z', fetchFn: (url, init) => new Promise(resolve => held.push({ url, init, resolve })) });
    try {
        await waitFor(() => held.length === 1); selectLocation(env, 35.68, 139.76);
        await waitFor(() => held.length === 2);
        assert.equal(env.doc.querySelector('.bpb-week-location-name').textContent, '35.6800, 139.7600');
        assert.match(env.doc.querySelector('#bpb-peak-weather-heading').textContent, /Location weather/);
        assert.match(env.doc.querySelector('.bpb-week-sub').textContent, /^Terrain elevation · Today \+ 15 days$/);
        assert.equal(env.doc.querySelector('.bpb-week-location-name').getAttribute('aria-live'), 'polite');
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 0);
        env.doc.querySelector('.bpb-week-location-reset').click(); await waitFor(() => held.length === 3);
        assert.equal(held[1].init.signal.aborted, true);
        assert.equal(env.doc.querySelector('.bpb-week-location-name').textContent, 'At the summit');
        held[2].resolve(reply(held[2].url)); await settled(env, { past: false });
        held[1].resolve(reply(held[1].url));
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(env.doc.querySelector('.bpb-week-location-name').textContent, 'At the summit');
    } finally { env.close(); }
});

test('reset restores both summit model choices without persisting a regional fallback', async () => {
    const writes: Values[] = [], env = setup({ localModels: { bpbPeakWeatherModelForecast: 'gfs_hrrr', bpbPeakWeatherModelPast: 'icon_global' },
        saveModels: async value => writes.push({ ...value }) });
    try {
        await waitFor(() => env.doc.querySelectorAll('.bpb-week-day').length === 2 && env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false');
        selectLocation(env, 35.68, 139.76);
        await waitFor(() => env.doc.querySelector('.bpb-week-location-name').textContent === '35.6800, 139.7600');
        assert.equal(env.doc.querySelector('#bpb-peak-weather-model').value, 'gfs_global');
        const count = env.requests.length; env.doc.querySelector('.bpb-week-location-reset').click();
        assert.equal(env.doc.querySelector('#bpb-peak-weather-model').value, 'gfs_hrrr');
        assert.doesNotMatch(env.doc.querySelector('.bpb-week-status').textContent, /Showing|Updating/);
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 2);
        env.doc.querySelector('[data-period="past"]').click(); assert.equal(env.doc.querySelector('#bpb-peak-weather-model').value, 'icon_global');
        assert.equal(env.requests.length, count); assert.deepEqual(writes, []);
    } finally { env.close(); }
});

test('reset and BFCache preserve a known cooldown and its explanation', async () => {
    let limited = false;
    const env = setup({ fetchFn: url => limited ? new Response('', { status: 429, headers: { 'retry-after': '120' } }) : reply(url) });
    try {
        await settled(env, { past: false }); selectLocation(env, 46.8, -121.7);
        await waitFor(() => env.doc.querySelector('.bpb-week-location-name').textContent === '46.8000, -121.7000');
        limited = true; env.doc.querySelector('.bpb-week-refresh').click();
        await waitFor(() => env.doc.querySelector('.bpb-week-status').dataset.kind === 'rate-limit');
        env.doc.querySelector('.bpb-week-location-reset').click();
        assert.equal(env.doc.querySelector('.bpb-week-status').dataset.kind, 'rate-limit');
        assert.match(env.doc.querySelector('.bpb-week-status').textContent, /Showing summit weather/);
        const count = env.requests.length;
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide', { persisted: true }));
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pageshow', { persisted: true }));
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(env.requests.length, count); assert.equal(env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy'), 'false');
        assert.equal(env.doc.querySelector('.bpb-week-status').dataset.kind, 'rate-limit');
        assert.equal(env.doc.querySelector('.bpb-week-refresh').getAttribute('aria-disabled'), 'true');
    } finally { env.close(); }
});

test('Conditions is the initial hourly tab and rendering never writes a local preference', async () => {
    const writes: Values[] = [], env = setup({ saveModels: async values => { writes.push(values); } });
    try {
        await settled(env, { past: false });
        env.doc.querySelector('.bpb-week-day > summary').click();
        const day = env.doc.querySelector('.bpb-week-day[open]');
        assert.equal(day.querySelector('[aria-selected="true"]').dataset.metric, 'code');
        assert.equal(day.querySelector('[data-metric="code"]').tabIndex, 0);
        assert.equal(day.querySelector('.bpb-week-conditions').hidden, false);
        assert.equal(day.querySelector('.bpb-week-chart').hidden, true);
        assert.ok(day.querySelector('.bpb-weather-hourly-table'));
        env.doc.querySelector('.bpb-week-day:nth-child(2) > summary').click();
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { units: 'metric' } } }, 'sync')); await pause();
        assert.equal(env.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, 'code');
        assert.deepEqual(writes, []);
    } finally { env.close(); }
});

test('every hourly data tab survives navigation; keyboard choices persist without render writes', async () => {
    for (const metric of ['temperature', 'precipitation', 'freezing', 'cloud', 'wind', 'gust', 'code']) {
        const localModels = { bpbPeakWeatherHourlyMetric: 'wind' }, writes: Values[] = [];
        const env = setup({ localModels, saveModels: async values => { writes.push({ ...values }); Object.assign(localModels, values); } });
        try {
            await settled(env, { past: false });
            env.doc.querySelector('.bpb-week-day > summary').click();
            assert.equal(env.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, 'wind');
            assert.deepEqual(writes, []);
            env.doc.querySelector(`[data-metric="${metric}"]`).click();
            assert.equal(localModels.bpbPeakWeatherHourlyMetric, metric);
            assert.deepEqual(writes, [{ bpbPeakWeatherHourlyMetric: metric }]);
            env.doc.querySelector('.bpb-week-day:nth-child(2) > summary').click();
            env.doc.querySelector('[data-period="past"]').click();
            env.doc.querySelector('.bpb-week-day > summary').click();
            env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { units: 'metric' } } }, 'sync')); await pause();
            assert.equal(env.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, metric);
            assert.equal(writes.length, 1);
            assert.equal(env.requests.length, 1);
        } finally { env.close(); }
        const next = setup({ localModels });
        try {
            await settled(next, { past: false });
            next.doc.querySelector('.bpb-week-day > summary').click();
            const active = next.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]');
            assert.equal(active.dataset.metric, metric);
            active.focus(); active.dispatchEvent(new next.win.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
            assert.equal(localModels.bpbPeakWeatherHourlyMetric, 'gust');
            next.doc.activeElement.dispatchEvent(new next.win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
            assert.equal(localModels.bpbPeakWeatherHourlyMetric, 'code');
            assert.equal(next.requests.length, 1);
        } finally { next.close(); }
    }
});

test('cloud details retain their graph, preserve gaps and use a fixed percentage axis without another request', async () => {
    for (const units of ['imperial', 'metric']) {
        const env = setup({ storedSettings: { units } });
        try {
            await settled(env, { past: false });
            const query = new URL(env.requests[0].url).searchParams;
            assert.ok(query.get('hourly')!.split(',').includes('cloud_cover'));
            env.doc.querySelector('.bpb-week-day > summary').click();
            const day = env.doc.querySelector('.bpb-week-day[open]');
            assert.ok(day.querySelector('[data-weather-row="cloud"]'));
            day.querySelector('[data-metric="cloud"]').click();
            const chart = day.querySelector('.bpb-week-chart');
            const values = [...chart.querySelectorAll('.bpb-week-point title')].map(node => node.textContent);
            for (const value of ['0%', '25%', '50%', '100%']) assert.ok(values.some(text => text.endsWith(`· ${value}`)), value);
            assert.equal(chart.dataset.weatherMetric, 'cloud');
            assert.deepEqual([...chart.querySelectorAll('.bpb-week-axis')].slice(0, 3).map(node => node.textContent), ['0%', '50%', '100%']);
            assert.ok(chart.querySelector('.bpb-week-line').getAttribute('d')!.split('M').length > 2, 'missing cloud hours break the line');
            assert.ok(values.length < 24, 'missing cloud hours do not receive points');
            chart.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
            assert.ok(day.querySelector('.bpb-week-cursor'));
            assert.match(day.querySelector('.bpb-week-readout').textContent, /%|Unavailable/);
            assert.equal(env.requests.length, 1);
        } finally { env.close(); }
    }
});

test('clouds with no readings show an unavailable state while core weather remains complete', async () => {
    const env = setup({ fetchFn: async url => {
        const body = await (await reply(url)).json(); delete body.hourly.cloud_cover;
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await settled(env);
        assert.equal(env.doc.querySelectorAll('.bpb-week-partial').length, 0);
        env.doc.querySelector('.bpb-week-day > summary').click();
        env.doc.querySelector('[data-metric="cloud"]').click();
        const chart = env.doc.querySelector('.bpb-week-chart');
        assert.equal(chart.querySelector('.bpb-week-chart-empty').hidden, false);
        assert.match(chart.textContent, /Cloud cover is unavailable/);
        assert.equal(chart.querySelectorAll('.bpb-week-line').length, 0);
        assert.equal(chart.tabIndex, -1);
        env.doc.querySelector('[data-metric="temperature"]').click();
        assert.ok(chart.querySelector('.bpb-week-line'));
        assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('rain/snow explains the fixed conversion without a separate snowfall display or request', async () => {
    const env = setup({ storedSettings: { units: 'imperial', precipitationUnits: 'metric', elevationUnits: 'metric' } });
    try {
        await settled(env, { past: false });
        const params = new URL(env.requests[0].url).searchParams;
        env.doc.querySelector('.bpb-week-day > summary').click();
        const day = env.doc.querySelector('.bpb-week-day[open]');
        assert.equal(day.querySelector('[data-metric="snowfall"]'), null);
        assert.equal(day.querySelector('[data-weather-row="snowfall"]'), null);
        assert.equal(params.get('hourly')!.split(',').includes('snowfall'), false);
        assert.ok(params.get('hourly')!.split(',').includes('freezing_level_height'));
        day.querySelector('[data-metric="precipitation"]').click();
        const hint = day.querySelector('.bpb-week-chart-help > p').textContent;
        const info = day.querySelector('.bpb-week-info'), explanation = day.querySelector('.bpb-week-explanation');
        info.focus(); info.click();
        assert.equal(info.getAttribute('aria-expanded'), 'true');
        assert.equal(explanation.hidden, false);
        assert.match(explanation.textContent, /liquid water equivalent/);
        assert.match(explanation.textContent, /snow portion.*fixed 1:7 water-to-snow depth ratio/);
        assert.match(explanation.textContent, /1 cm.*water.*7 cm.*snow/);
        assert.match(explanation.textContent, /snow density varies/i);
        env.doc.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(explanation.hidden, true); assert.equal(env.doc.activeElement, info);
        info.click(); env.doc.body.dispatchEvent(new env.win.Event('pointerdown', { bubbles: true }));
        assert.equal(explanation.hidden, true);
        day.querySelector('[data-metric="freezing"]').click();
        assert.ok(day.querySelector('.bpb-week-reference'));
        assert.match(day.querySelector('.bpb-week-chart svg').textContent, /Summit 4391 m/);
        assert.equal(day.querySelector('.bpb-week-chart-help > p').textContent, hint, 'all graph hints keep the same text');
        assert.match(day.querySelector('.bpb-week-readout').textContent, /m/);
        assert.doesNotMatch(day.querySelector('.bpb-week-readout').textContent, /ft/);
        day.querySelector('[data-metric="code"]').click();
        assert.equal(day.querySelector('[data-weather-row="snowfall"]'), null);
        assert.ok(day.querySelector('[data-weather-row="freezing"]'));
        assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('unavailable freezing level retains complete core weather and a focusable fallback tab', async () => {
    const env = setup({ fetchFn: async url => {
        const body = await (await reply(url)).json();
        delete body.hourly.freezing_level_height;
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await settled(env); assert.equal(env.doc.querySelectorAll('.bpb-week-partial').length, 0);
        env.doc.querySelector('.bpb-week-day > summary').click();
        for (const key of ['freezing']) {
            env.doc.querySelector(`[data-metric="${key}"]`).click();
            assert.equal(env.doc.querySelector('.bpb-week-chart-empty').hidden, false);
            assert.equal(env.doc.querySelector('.bpb-week-chart').tabIndex, -1);
            assert.equal(env.doc.querySelector('.bpb-week-info').disabled, false);
        }
        env.doc.querySelector('[data-metric="temperature"]').click();
        assert.ok(env.doc.querySelector('.bpb-week-line')); assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('a saved snowfall selection opens Rain/snow without rewriting storage during mount', async () => {
    const writes: Values[] = [];
    const env = setup({ localModels: { bpbPeakWeatherHourlyMetric: 'snowfall' }, saveModels: async values => { writes.push(values); } });
    try {
        await settled(env, { past: false }); env.doc.querySelector('.bpb-week-day > summary').click();
        assert.equal(env.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, 'precipitation');
        assert.ok(env.doc.querySelector('.bpb-week-line'));
        assert.deepEqual(writes, []);
    } finally { env.close(); }
});

test('invalid saved hourly tabs and failed local reads fall back to usable Conditions', async () => {
    for (const value of [undefined, null, '', 'conditions', 'unknown', {}, ['wind']]) {
        const localModels = { bpbPeakWeatherHourlyMetric: value }, writes: Values[] = [];
        const env = setup({ localModels, saveModels: async values => { writes.push(values); } });
        try {
            await settled(env, { past: false }); env.doc.querySelector('.bpb-week-day > summary').click();
            assert.equal(env.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, 'code');
            assert.deepEqual(writes, []);
        } finally { env.close(); }
    }
    for (const synchronous of [false, true]) {
        const fail = () => { throw new Error('unavailable'); };
        const env = setup({ readModels: synchronous ? fail : async () => fail(), saveModels: synchronous ? fail : async () => fail() });
        try {
            await settled(env, { past: false }); env.doc.querySelector('.bpb-week-day > summary').click();
            assert.equal(env.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, 'code');
            env.doc.querySelector('[data-metric="temperature"]').click();
            await new Promise(resolve => setTimeout(resolve, 0));
            assert.equal(env.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, 'temperature');
            assert.ok(env.doc.querySelector('.bpb-week-day[open] .bpb-week-line'));
        } finally { env.close(); }
    }
});

test('a delayed local read restores the hourly tab before the weather card is usable', async () => {
    let release: ((values: Values) => void) | undefined;
    const env = setup({ readModels: () => new Promise(resolve => { release = resolve; }) });
    try {
        await waitFor(() => release);
        assert.equal(env.doc.querySelector('#bpb-peak-weather').hidden, true);
        assert.equal(env.requests.length, 0);
        release!({ bpbPeakWeatherHourlyMetric: 'gust' });
        await settled(env, { past: false }); env.doc.querySelector('.bpb-week-day > summary').click();
        assert.equal(env.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, 'gust');
    } finally { env.close(); }
});

test('an older page redraw cannot overwrite the last explicit choice from another page', async () => {
    const localModels: Values = {};
    const first = setup({ localModels }), second = setup({ localModels });
    try {
        await settled(first, { past: false }); await settled(second, { past: false });
        first.doc.querySelector('.bpb-week-day > summary').click();
        first.doc.querySelector('[data-metric="wind"]').click();
        second.doc.querySelector('.bpb-week-day > summary').click();
        assert.equal(localModels.bpbPeakWeatherHourlyMetric, 'wind');
        second.doc.querySelector('[data-metric="gust"]').click();
        first.doc.querySelector('.bpb-week-day:nth-child(2) > summary').click();
        first.listeners.forEach(fn => fn({ bpbSettings: { newValue: { units: 'metric' } } }, 'sync'));
        assert.equal(first.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, 'wind');
        assert.equal(localModels.bpbPeakWeatherHourlyMetric, 'gust');
    } finally { first.close(); second.close(); }
});

test('a negative historical ARPEGE sample becomes zero without marking the day partial or leaving an hourly gap', async () => {
    const env = setup({ now: '2026-10-12T04:00:00Z', storedSettings: { units: 'metric' },
        localModels: { bpbPeakWeatherModelPast: 'meteofrance_arpege_world' }, fetchFn: url => {
            const query = new URL(url).searchParams;
            const body = weatherModelFixture(weatherFixture({ startDate: query.get('start_date')!,
                hours: (Date.parse(query.get('end_date')!) - Date.parse(query.get('start_date')!)) / 3600_000 + 24 }), query.get('models')!.split(','));
            body.hourly.precipitation_meteofrance_arpege_world[45] = -0.1;
            return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        } });
    try {
        await settled(env, { past: false });
        assert.match(env.doc.querySelector('.bpb-week-models').textContent, /GFS/);
        env.doc.querySelector('[data-period="past"]').click();
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 16);
        assert.match(env.doc.querySelector('.bpb-week-models').textContent, /ARPEGE World/);
        assert.equal(env.doc.querySelector('.bpb-week-status').textContent, '');
        assert.equal(env.doc.querySelectorAll('.bpb-week-partial').length, 0);
        const affected = env.doc.querySelector('[data-date="2026-09-26"]');
        assert.doesNotMatch(affected.querySelector('.bpb-week-metrics').textContent, /partial/);
        affected.open = true;
        await waitFor(() => affected.querySelector('[role="tabpanel"]'));
        affected.querySelector('[data-metric="precipitation"]').click();
        assert.equal(affected.querySelectorAll('.bpb-week-point').length, 24);
        assert.doesNotMatch(affected.textContent, /-0\.1/);
        assert.equal(env.requests.length, 1, 'both periods and the hourly graph reuse the combined response');
    } finally { env.close(); }
});

for (const [heading, system] of peakUnitHeadings) {
    test(`automatic weather units follow the primary native elevation: ${heading}`, async () => {
        const env = setup({ html: withPeakElevation(peak, heading), storedSettings: { units: 'auto' } });
        try {
            await settled(env, { past: false });
            assert.match(env.doc.querySelector('.bpb-week-temp').textContent, system === 'metric' ? /°C/ : /°F/);
            assert.match(env.doc.querySelector('.bpb-week-metrics').textContent, system === 'metric' ? /mm.*km\/h/ : /in.*mph/);
            assert.match(env.doc.querySelector('.bpb-week-sub').textContent, system === 'metric' ? /4391 m/ : /14406 ft/);
            const count = env.requests.length;
            env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { units: 'auto', temperatureUnits: 'imperial', elevationUnits: 'metric' } } }, 'sync')); await pause();
            assert.match(env.doc.querySelector('.bpb-week-temp').textContent, /°F/);
            assert.match(env.doc.querySelector('.bpb-week-sub').textContent, /4391 m/);
            assert.equal(env.requests.length, count, 'unit changes reuse canonical data');
        } finally { env.close(); }
    });
}

test('mixed weather units update live without changing the default or refetching canonical data', async () => {
    const storedSettings = { units: 'imperial', temperatureUnits: 'metric', precipitationUnits: 'metric', elevationUnits: 'metric' };
    const env = setup({ storedSettings });
    try {
        await settled(env, { past: false });
        assert.match(env.doc.querySelector('.bpb-week-temp').textContent, /°C/);
        assert.match(env.doc.querySelector('.bpb-week-metrics').textContent, /mm.*mph/);
        assert.match(env.doc.querySelector('.bpb-week-sub').textContent, /\d+ m\b/);
        const day = env.doc.querySelector('.bpb-week-day'); day.open = true;
        await waitFor(() => day.querySelector('[role="tabpanel"]'));
        day.querySelector('[data-metric="precipitation"]').click();
        assert.match(day.querySelector('.bpb-week-chart svg').getAttribute('aria-label')!, /mm/);
        const requests = env.requests.length;
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { ...storedSettings, temperatureUnits: 'imperial', elevationUnits: 'imperial', windUnits: 'metric' } } }, 'sync')); await pause();
        assert.match(env.doc.querySelector('.bpb-week-temp').textContent, /°F/);
        assert.match(env.doc.querySelector('.bpb-week-metrics').textContent, /mm.*km\/h/);
        assert.match(env.doc.querySelector('.bpb-week-sub').textContent, /\d+ ft\b/);
        assert.equal(env.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, 'precipitation');
        assert.equal(env.requests.length, requests);
        const query = new URL(env.requests[0].url).searchParams;
        assert.equal(query.get('temperature_unit'), 'celsius');
        assert.equal(query.get('precipitation_unit'), 'mm');
        assert.equal(query.get('wind_speed_unit'), 'kmh');
    } finally { env.close(); }
});

test('named GFS is the default with independent locally remembered period choices', async () => {
    const env = setup({ fetchFn: url => {
        const query = new URL(url).searchParams;
        const body = weatherModelFixture(weatherFixture({ startDate: query.get('start_date')!,
            hours: (Date.parse(query.get('end_date')!) - Date.parse(query.get('start_date')!)) / 3600_000 + 24 }), query.get('models')!.split(','));
        for (const [key, values] of Object.entries(body.hourly as Record<string, (number | null)[]>)) if (key.startsWith('temperature_2m')) values.fill(20);
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await settled(env, { past: false });
        assert.equal(env.requests.length, 1); assert.equal(new URL(env.requests[0].url).searchParams.get('models'), 'gfs_global');
        assert.equal(env.doc.querySelector('select').value, 'gfs_global');
        assert.match(env.doc.querySelector('select').selectedOptions[0].textContent, /GFS.*16 days/);
        assert.match(env.doc.querySelector('.bpb-week-temp').textContent, /68°F/);
        env.doc.querySelector('[data-period="past"]').click();
        assert.match(env.doc.querySelector('.bpb-week-models').textContent, /GFS/);
        assert.match(env.doc.querySelector('.bpb-week-temp').textContent, /68°F/);
        chooseModel(env, 'icon_global');
        await waitFor(() => env.doc.querySelector('.bpb-week-models').textContent.includes('ICON Global'));
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 16);
        assert.match(env.doc.querySelector('.bpb-week-models').textContent, /ICON Global, 11 km/);
        env.doc.querySelector('[data-period="forecast"]').click();
        assert.equal(env.doc.querySelector('select').value, 'gfs_global');
        assert.match(env.doc.querySelector('.bpb-week-models').textContent, /GFS/);
        env.doc.querySelector('[data-period="past"]').click(); assert.equal(env.doc.querySelector('select').value, 'icon_global');
        assert.equal(env.requests.length, 2);
        chooseModel(env, 'gfs_global');
        await waitFor(() => env.doc.querySelector('.bpb-week-models').textContent.includes('GFS'));
        assert.equal(env.requests.length, 2, 'reverting reuses the exact cached model selection');
    } finally { env.close(); }
});

test('local choices load before the request, survive navigation and reject unavailable regional or unknown IDs', async () => {
    const localModels = { bpbPeakWeatherModelPast: 'ecmwf_ifs', bpbPeakWeatherModelForecast: 'icon_global' };
    let release: (() => void) | undefined;
    const env = setup({ localModels, readModels: () => new Promise(resolve => { release = () => resolve(localModels); }) });
    try {
        await waitFor(() => release);
        await new Promise(resolve => setTimeout(resolve, 0)); // Sync settings finish before the local read.
        assert.equal(env.requests.length, 0);
        release!();
        await waitFor(() => env.doc.querySelector('.bpb-week-models').textContent.includes('ICON Global'));
        assert.equal(new URL(env.requests[0].url).searchParams.get('models'), 'ecmwf_ifs,icon_global');
        assert.equal(env.doc.querySelector('select').options[0].value, 'best_match');
        chooseModel(env, 'gfs_global');
        await waitFor(() => env.doc.querySelector('.bpb-week-models').textContent.includes('GFS'));
        assert.deepEqual(localModels, { bpbPeakWeatherModelPast: 'ecmwf_ifs', bpbPeakWeatherModelForecast: 'gfs_global' });
    } finally { env.close(); }
    const next = setup({ localModels });
    try { await settled(next); assert.equal(next.doc.querySelector('select').value, 'ecmwf_ifs'); }
    finally { next.close(); }
    const invalid = setup({ localModels: { bpbPeakWeatherModelPast: 'icon_d2', bpbPeakWeatherModelForecast: 'not_a_model' } });
    try { await settled(invalid); assert.equal(new URL(invalid.requests[0].url).searchParams.get('models'), 'gfs_global'); }
    finally { invalid.close(); }
});

test('local storage failures retain a usable model picker and forecast', async () => {
    const env = setup({ readModels: async () => { throw new Error('unavailable'); }, saveModels: async () => { throw new Error('unavailable'); } });
    try {
        await settled(env, { past: false }); chooseModel(env, 'ecmwf_ifs');
        await waitFor(() => env.doc.querySelector('.bpb-week-models').textContent.includes('ECMWF IFS'));
        assert.equal(env.doc.querySelector('select').value, 'ecmwf_ifs');
    } finally { env.close(); }
});

test('explicit short-range forecast labels its horizon and preserves sixteen days of history', async () => {
    const env = setup();
    try {
        await settled(env, { past: false });
        assert.match(env.doc.querySelector('option[value="gfs_hrrr"]').textContent, /up to 2 days/);
        chooseModel(env, 'gfs_hrrr');
        await waitFor(() => env.doc.querySelector('[data-period="forecast"]').textContent === '2-day forecast');
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 2);
        assert.match(env.doc.querySelector('.bpb-week-sub').textContent, /Today \+ 1 day$/);
        assert.match(env.doc.querySelector('select').selectedOptions[0].textContent, /HRRR · 3 km · up to 2 days/);
        assert.equal(new URL(env.requests.at(-1)!.url).searchParams.get('models'), 'gfs_global,gfs_hrrr');
        env.doc.querySelector('[data-period="past"]').click();
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 16); assert.equal(env.doc.querySelector('select').value, 'gfs_global');
        env.doc.querySelector('[data-period="forecast"]').click(); assert.equal(env.doc.querySelector('select').value, 'gfs_hrrr');
        chooseModel(env, 'gfs_global');
        await waitFor(() => env.doc.querySelectorAll('.bpb-week-day').length === 16);
        assert.equal(env.requests.length, 2);
    } finally { env.close(); }
});

test('model changes cancel stale results; explicit failures keep the visible model without fallback', async () => {
    let slow: (() => void) | undefined, unavailable = false;
    const env = setup({ fetchFn: url => {
        const ids = new URL(url).searchParams.get('models');
        if (ids!.includes('icon_global')) return new Promise(resolve => { slow = () => resolve(reply(url)); });
        if (unavailable && ids!.includes('ecmwf_ifs')) return new Response('', { status: 400 });
        return reply(url);
    } });
    try {
        await settled(env, { past: false });
        assert.doesNotMatch(env.doc.querySelector('.bpb-week-status').textContent, /Showing|Updating/);
        assert.equal(env.doc.querySelector('select').getAttribute('aria-describedby'), 'bpb-peak-weather-status');
        chooseModel(env, 'icon_global');
        await waitFor(() => slow); const stale = env.requests.at(-1);
        assert.match(env.doc.querySelector('.bpb-week-status').textContent, /^Updating… Showing GFS · 13 km\.$/);
        unavailable = true; chooseModel(env, 'ecmwf_ifs');
        await waitFor(() => env.doc.querySelector('.bpb-week-status').textContent.includes('selection is unavailable'));
        assert.equal(stale!.init.signal.aborted, true); assert.equal(env.requests.length, 3);
        assert.equal(env.doc.querySelector('select').value, 'ecmwf_ifs');
        assert.match(env.doc.querySelector('.bpb-week-status').textContent, /Showing GFS · 13 km/);
        assert.equal(env.doc.querySelector('select').getAttribute('aria-describedby'), 'bpb-peak-weather-status');
        slow!(); await new Promise(resolve => setTimeout(resolve, 0));
        assert.match(env.doc.querySelector('.bpb-week-status').textContent, /Showing GFS · 13 km/);
        unavailable = false; env.doc.querySelector('.bpb-week-refresh').click();
        await waitFor(() => env.doc.querySelector('.bpb-week-models').textContent.includes('ECMWF IFS'));
        assert.doesNotMatch(env.doc.querySelector('.bpb-week-status').textContent, /Showing|Updating/);
        assert.equal(env.requests.length, 4); assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 15);
    } finally { env.close(); }
});

test('model loading reuses one live feedback row and preserves expanded weather until replacement', async () => {
    let finish: (() => void) | undefined;
    const env = setup({ fetchFn: url => new URL(url).searchParams.get('models')!.includes('best_match')
        ? new Promise(resolve => { finish = () => resolve(reply(url)); }) : reply(url) });
    try {
        await settled(env, { past: false });
        const day = env.doc.querySelector('.bpb-week-day');
        day.querySelector('summary').click();
        day.querySelector('[data-metric="temperature"]').click();
        const chart = day.querySelector('.bpb-week-chart');
        const days = [...env.doc.querySelectorAll('.bpb-week-day')];
        const status = env.doc.querySelector('.bpb-week-status');
        const reserved = [...status.querySelectorAll('[data-sizing-text]')].map(node => node.dataset.sizingText);
        assert.ok(reserved.includes('Updating… Showing GFS · 13 km.'));
        chooseModel(env, 'best_match');
        await waitFor(() => finish);
        assert.equal(env.doc.querySelector('.bpb-week-status'), status, 'retain the same live region');
        assert.match(status.textContent, /^Updating… Showing GFS · 13 km\.$/);
        assert.equal(status.getAttribute('role'), 'status');
        assert.equal(env.doc.querySelector('select').getAttribute('aria-describedby'), status.id);
        assert.deepEqual([...env.doc.querySelectorAll('.bpb-week-day')], days);
        assert.equal(day.querySelector('.bpb-week-chart'), chart);
        assert.equal(day.open, true);
        assert.equal(day.querySelector('[aria-selected="true"]').dataset.metric, 'temperature');
        finish!();
        await waitFor(() => env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false');
        assert.match(env.doc.querySelector('.bpb-week-models').textContent, /^Best Match\./);
        assert.doesNotMatch(status.textContent, /Updating|Showing GFS/);
        assert.equal(env.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, 'temperature');
    } finally { finish?.(); env.close(); }
});

test('summary activation expands only the requested day without collapsing context or scrolling the page', async () => {
    const env = setup();
    try {
        await settled(env, { past: false });
        const days = [...env.doc.querySelectorAll('.bpb-week-day')], first = days[0].querySelector('summary'), second = days[1].querySelector('summary');
        first.click();
        assert.equal(days[0].open, true); assert.ok(days[0].querySelector('.bpb-weather-hourly-table'));
        assert.equal(days[0].querySelector('[aria-selected="true"]').dataset.metric, 'code');
        const scrolls: number[] = []; (env.win as { scrollBy: unknown }).scrollBy = (value: ScrollToOptions) => scrolls.push(value.top || 0);
        second.getBoundingClientRect = () => rect({ top: days[0].open ? 500 : 200 });
        second.click();
        assert.equal(days[0].open, true); assert.equal(days[1].open, true);
        assert.equal(env.doc.querySelectorAll('.bpb-week-day[open]').length, 2);
        assert.ok(days[1].querySelector('.bpb-weather-hourly-table')); assert.equal(env.doc.activeElement, second);
        assert.deepEqual(scrolls, []);
        await waitFor(() => env.resizeObservers.filter(observer => !observer.disconnected).length === 2);
        assert.ok(days[1].querySelector('.bpb-weather-hourly-table'), 'queued close toggle cannot dispose the new hourly panel');
        second.click(); assert.equal(days[1].open, false); assert.equal(days[1].querySelector('[role="tabpanel"]'), null);
        assert.equal(days[0].open, true); assert.ok(days[0].querySelector('.bpb-weather-hourly-table'));
        assert.equal(env.resizeObservers.filter(observer => !observer.disconnected).length, 1);
        assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('each expanded day preserves its own tab, pinned reading and scroll through refresh and period changes', async () => {
    const env = setup();
    try {
        await settled(env, { past: false });
        const days = [...env.doc.querySelectorAll('.bpb-week-day')], dates = days.slice(0, 2).map(day => day.dataset.date);
        days[0].querySelector('summary').click();
        days[0].querySelector('[data-metric="temperature"]').click();
        const chart = days[0].querySelector('.bpb-week-chart');
        chart.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        const reading = days[0].querySelector('.bpb-week-readout').textContent;
        days[1].querySelector('summary').click();
        days[1].querySelector('[data-metric="code"]').click();
        const grid = days[1].querySelector('.bpb-week-conditions'); grid.scrollLeft = 240; grid.focus();
        const verify = () => {
            const [first, second] = dates.map(date => env.doc.querySelector(`[data-date="${date}"]`));
            assert.equal(first.open, true); assert.equal(second.open, true);
            assert.equal(first.querySelector('[aria-selected="true"]').dataset.metric, 'temperature');
            assert.equal(first.querySelector('.bpb-week-readout').textContent, reading);
            assert.ok(first.querySelector('.bpb-week-cursor'));
            assert.equal(second.querySelector('[aria-selected="true"]').dataset.metric, 'code');
            assert.equal(second.querySelector('.bpb-week-conditions').scrollLeft, 240);
        };
        env.doc.querySelector('.bpb-week-refresh').click();
        await waitFor(() => env.doc.getElementById('bpb-peak-weather').getAttribute('aria-busy') === 'false');
        verify(); assert.ok(env.doc.activeElement.matches('.bpb-week-conditions'));
        env.doc.querySelector('[data-period="past"]').click();
        env.doc.querySelector('.bpb-week-day > summary').click();
        env.doc.querySelector('[data-period="forecast"]').click(); verify();
        const before = env.requests.length;
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { units: 'metric' } } }, 'sync')); await pause();
        assert.equal(env.doc.querySelectorAll('.bpb-week-day[open]').length, 2);
        assert.equal(env.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, 'temperature');
        assert.equal(env.doc.querySelectorAll('.bpb-week-day[open]')[1].querySelector('[aria-selected="true"]').dataset.metric, 'code');
        assert.equal(env.requests.length, before);
    } finally { env.close(); }
});

test('multiple open days release every chart on close, opt-out and page lifecycle transitions', async () => {
    const env = setup();
    const count = () => env.resizeObservers.filter(observer => !observer.disconnected).length;
    try {
        await settled(env, { past: false });
        const days = [...env.doc.querySelectorAll('.bpb-week-day')];
        for (const [index, metric] of ['temperature', 'gust', 'code'].entries()) {
            days[index].querySelector('summary').click(); days[index].querySelector(`[data-metric="${metric}"]`).click();
        }
        assert.equal(count(), 3);
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide', { persisted: true }));
        assert.equal(count(), 0);
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pageshow', { persisted: true }));
        await settled(env, { past: false });
        assert.equal(count(), 3);
        assert.deepEqual([...env.doc.querySelectorAll('.bpb-week-day[open] [aria-selected="true"]')].map(tab => tab.dataset.metric), ['temperature', 'gust', 'code']);
        env.doc.querySelector('.bpb-week-day > summary').click(); assert.equal(count(), 2);
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { showWeather: false } } }, 'sync')); await pause();
        assert.equal(count(), 0);
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { showWeather: true } } }, 'sync')); await pause();
        await settled(env, { past: false }); assert.equal(count(), 2);
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide')); assert.equal(count(), 0);
    } finally { env.close(); }
});

test('unrelated settings keep nodes and pinned readings; units and refresh restore focus and selected instant', async () => {
    const env = setup();
    const update = (values: Values) => env.listeners.forEach(fn => fn({ bpbSettings: { newValue: values } }, 'sync'));
    try {
        await settled(env, { past: false });
        env.doc.querySelector('.bpb-week-day > summary').click();
        env.doc.querySelector('[data-metric="temperature"]').click();
        let frame = env.doc.querySelector('.bpb-week-chart'); frame.focus();
        frame.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        const readout = env.doc.querySelector('.bpb-week-readout'), pinned = readout.textContent;
        update({ units: 'imperial', fillTripInfo: false }); await pause();
        assert.equal(env.doc.querySelector('.bpb-week-chart'), frame); assert.equal(env.doc.activeElement, frame);
        assert.equal(readout.textContent, pinned);
        update({ units: 'metric', fillTripInfo: false }); await pause();
        frame = env.doc.querySelector('.bpb-week-chart');
        assert.equal(env.doc.activeElement, frame); assert.match(env.doc.querySelector('.bpb-week-readout').textContent, /12:00 AM PST.*°C/);
        assert.ok(env.doc.querySelector('.bpb-week-cursor'));
        env.doc.querySelector('.bpb-week-refresh').click();
        await waitFor(() => env.requests.length === 2 && env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false');
        assert.equal(env.doc.activeElement, env.doc.querySelector('.bpb-week-chart'));
        assert.match(env.doc.querySelector('.bpb-week-readout').textContent, /12:00 AM PST.*°C/);
        const wind = env.doc.querySelector('[data-metric="wind"]'); wind.click(); wind.focus();
        update({ units: 'imperial' }); await pause();
        assert.equal(env.doc.activeElement, env.doc.querySelector('[data-metric="wind"]'));
        update({ showWeather: false }); await pause();
        assert.equal(env.doc.querySelector('#bpb-peak-weather').hidden, true);
    } finally { env.close(); }
});

test('refresh crossing the date window clears expired selection and gives focus a usable fallback', async () => {
    const env = setup();
    try {
        await settled(env, { past: false }); env.doc.querySelector('.bpb-week-day > summary').click();
        env.doc.querySelector('[data-metric="temperature"]').click();
        const frame = env.doc.querySelector('.bpb-week-chart'); frame.focus();
        frame.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        env.setNow('2024-12-05T12:00:00Z'); env.doc.querySelector('.bpb-week-refresh').click();
        await waitFor(() => env.requests.length === 2 && env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false');
        assert.equal(env.doc.querySelector('.bpb-week-cursor'), null);
        assert.equal(env.doc.querySelector('.bpb-week-day[open]'), null);
        assert.equal(env.doc.activeElement, env.doc.querySelector('[data-period="forecast"]'));
    } finally { env.close(); }
});

test('weather opt-out hides the whole table row, skips requests and updates live across BFCache', async () => {
    const env = setup({ storedSettings: { showWeather: false } });
    const update = (showWeather: boolean) => env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { showWeather } } }, 'sync'));
    try {
        await new Promise(resolve => setTimeout(resolve, 0));
        const card = env.doc.getElementById('bpb-peak-weather'), row = card.closest('tr');
        assert.equal(card.hidden, true); assert.equal(row!.hidden, true); assert.equal(env.requests.length, 0);
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide', { persisted: true }));
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pageshow', { persisted: true }));
        assert.equal(env.requests.length, 0);
        update(true); await waitFor(() => !card.hidden); await settled(env);
        assert.equal(card.hidden, false); assert.equal(row!.hidden, false);
        const count = env.requests.length;
        update(false); await waitFor(() => card.hidden); assert.equal(card.hidden, true); assert.equal(row!.hidden, true);
        card.querySelector('.bpb-week-refresh').click();
        env.win.dispatchEvent(new env.win.Event('visibilitychange'));
        assert.equal(env.requests.length, count);
        update(true); await waitFor(() => !card.hidden); await settled(env);
        assert.equal(env.doc.querySelectorAll('#bpb-peak-weather').length, 1);
    } finally { env.close(); }
});

test('disabling weather aborts an in-flight forecast and ignores a late result', async () => {
    let finish: (() => void) | undefined;
    const env = setup({ fetchFn: url => new Promise(resolve => { finish = () => resolve(reply(url)); }) });
    try {
        await waitFor(() => env.requests.length === 1);
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { showWeather: false } } }, 'sync')); await pause();
        assert.equal(env.requests[0].init.signal.aborted, true);
        finish!(); await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(env.doc.getElementById('bpb-peak-weather').hidden, true);
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 0);
        assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('a late startup read cannot override a weather opt-out and a failed read starts no request', async () => {
    let finish: ((values: { bpbSettings: Values }) => void) | undefined;
    const env = setup({ readSettings: () => new Promise(resolve => { finish = resolve; }) });
    try {
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { showWeather: false } } }, 'sync')); await pause();
        finish!({ bpbSettings: { showWeather: true } });
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(env.doc.getElementById('bpb-peak-weather').hidden, true); assert.equal(env.requests.length, 0);
    } finally { env.close(); }
    const failed = setup({ readSettings: async () => { throw new Error('Sync unavailable'); } });
    try {
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(failed.doc.getElementById('bpb-peak-weather').hidden, true); assert.equal(failed.requests.length, 0);
    } finally { failed.close(); }
});

test('peak identity and unique native coordinates fail closed without remote geocoding', () => {
    const doc = fixtureDom(peak).window.document;
    assert.equal(readPeakWeatherSubject(doc, 'https://www.peakbagger.com/Peak.aspx?pid=2296')!.elevation, 4391);
    for (const url of ['https://evil.test/Peak.aspx?pid=2296', 'https://www.peakbagger.com/Peak.aspx?pid=2296&pid=2829', 'https://www.peakbagger.com/Peak.aspx?pid=0']) assert.equal(readPeakWeatherSubject(doc, url), null);
    doc.querySelector('h1').after(doc.querySelector('h1').cloneNode(true));
    assert.equal(readPeakWeatherSubject(doc, 'https://www.peakbagger.com/Peak.aspx?pid=2296'), null);
    doc.querySelectorAll('h1')[1].remove();
    const coordinate = [...doc.querySelectorAll<HTMLTableRowElement>('tr')].find(row => row.cells[0]?.textContent.trim() === 'Latitude/Longitude (WGS84)');
    coordinate!.after(coordinate!.cloneNode(true));
    assert.equal(readPeakWeatherSubject(doc, 'https://www.peakbagger.com/Peak.aspx?pid=2296'), null);
});

test('weather stays beside the map when native peak details follow it', async () => {
    const fixture = fixtureDom(peak);
    const mapRow = fixture.window.document.getElementById('Gmap').closest('tr');
    mapRow!.parentElement!.prepend(mapRow!);
    const nativeDetails = mapRow!.nextElementSibling!.textContent;
    const env = setup({ html: fixture.serialize() });
    fixture.window.close();
    try {
        await settled(env);
        const map = env.doc.getElementById('Gmap').closest('tr');
        const weather = env.doc.getElementById('bpb-peak-weather-row');
        assert.equal(map!.nextElementSibling, weather);
        assert.equal(weather.nextElementSibling!.textContent, nativeDetails);
    } finally { env.close(); }
});

test('card stays in the right native table below map and includes sixteen completed local days', async () => {
    const env = setup();
    try {
        await settled(env);
        const card = env.doc.getElementById('bpb-peak-weather'), map = env.doc.getElementById('Gmap');
        assert.equal(card.closest('table'), map.closest('table'));
        assert.equal(card.closest('table')!.getAttribute('align'), 'right');
        assert.equal(map.closest('tr')!.nextElementSibling, card.closest('tr'));
        assert.ok(map.compareDocumentPosition(card) & env.win.Node.DOCUMENT_POSITION_FOLLOWING);
        assert.deepEqual([...env.doc.querySelectorAll('.bpb-week-day')].map(day => day.dataset.date), ['2024-11-04', '2024-11-03', '2024-11-02', '2024-11-01', '2024-10-31', '2024-10-30', '2024-10-29', '2024-10-28', '2024-10-27', '2024-10-26', '2024-10-25', '2024-10-24', '2024-10-23', '2024-10-22', '2024-10-21', '2024-10-20']);
        assert.match(card.querySelector('.bpb-week-range').textContent, /Oct 20.*Nov 4, 2024/);
        assert.match(card.querySelector('.bpb-week-sub').textContent, /14406 ft.*16 completed days.*Today excluded/);
        assert.equal(card.querySelector('[data-period="past"]').textContent, 'Past 16 days');
        assert.equal(env.requests.length, 1); assert.equal(new URL(env.requests[0].url).host, 'api.open-meteo.com');
        assert.equal(env.requests[0].init.credentials, 'omit'); assert.equal(env.requests[0].init.referrerPolicy, 'no-referrer');
        assert.equal(card.querySelector('.bpb-week-attribution').textContent, 'Powered by Open-Meteo');
        assert.equal(card.querySelector('.bpb-week-attribution a').href, 'https://open-meteo.com/');
        env.win.eval(bundle); assert.equal(env.doc.querySelectorAll('#bpb-peak-weather').length, 1);
    } finally { env.close(); }
});

test('independent hourly disclosures retain local DST folds and change units without fetching', async () => {
    const env = setup();
    try {
        await settled(env);
        const fold = env.doc.querySelector('[data-date="2024-11-03"]'); fold.open = true;
        await waitFor(() => fold.querySelector('[role="tabpanel"]'));
        fold.querySelector('[data-metric="temperature"]').click();
        assert.equal(fold.querySelectorAll('.bpb-week-point').length, 25);
        assert.match(fold.textContent, /01:00 AM PDT/); assert.match(fold.textContent, /01:00 AM PST/);
        const conditions = fold.querySelector('[data-metric="code"]'); conditions.click();
        assert.equal(fold.querySelectorAll('.bpb-weather-conditions-hour').length, 25);
        assert.ok([...fold.querySelectorAll('[data-weather-row="code"] [role="img"]')].some(icon => icon.getAttribute('aria-label') === 'Light snow'));
        assert.equal(env.requests.length, 1);
        const previous = env.doc.querySelector('[data-date="2024-11-02"]'); previous.open = true;
        await waitFor(() => previous.querySelectorAll('.bpb-weather-conditions-hour').length === 24);
        assert.equal(fold.open, true);
        assert.equal(previous.querySelector('[aria-selected="true"]').dataset.metric, 'code');
        previous.querySelector('[data-metric="temperature"]').click();
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { units: 'metric' } } }, 'sync')); await pause();
        const next = env.doc.querySelector('[data-date="2024-11-02"]');
        assert.equal(next.open, true); assert.match(next.textContent, /°C/); assert.match(next.textContent, /km\/h/);
        assert.match(next.querySelector('.bpb-week-chart svg').getAttribute('aria-label')!, /°C/);
        assert.equal(env.doc.querySelector('[data-date="2024-11-03"]').open, true);
        assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('unchanged hourly pointer samples do not replace cursor or reading nodes', async () => {
    const env = setup();
    try {
        await settled(env, { past: false });
        const day = env.doc.querySelector('.bpb-week-day'); day.open = true;
        await waitFor(() => day.querySelector('[data-metric="temperature"]'));
        day.querySelector('[data-metric="temperature"]').click();
        const frame = day.querySelector('.bpb-week-chart'), readout = day.querySelector('.bpb-week-readout');
        frame.dispatchEvent(new env.win.MouseEvent('pointermove', { clientX: 250 }));
        const text = readout.textContent, cursor = day.querySelector('.bpb-week-cursor');
        const observer = new env.win.MutationObserver(() => {});
        observer.observe(frame.parentElement!, { childList: true, subtree: true });
        for (let index = 0; index < 120; index++) frame.dispatchEvent(new env.win.MouseEvent('pointermove', { clientX: 250 }));
        assert.equal(observer.takeRecords().length, 0, 'unchanged samples must not churn the cursor or readout');
        assert.equal(day.querySelector('.bpb-week-cursor'), cursor);
        assert.equal(readout.textContent, text);
        frame.dispatchEvent(new env.win.MouseEvent('pointermove', { clientX: 500 }));
        assert.notEqual(readout.textContent, text);
        assert.ok(observer.takeRecords().length > 0, 'a changed sample still paints');
        const priorViewBox = frame.querySelector('svg').getAttribute('viewBox');
        env.resize(400);
        assert.notEqual(frame.querySelector('svg').getAttribute('viewBox'), priorViewBox, 'resize invalidates geometry');
        frame.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'ArrowRight' }));
        assert.equal(readout.getAttribute('aria-live'), 'polite');
        observer.disconnect();
        day.open = false; await waitFor(() => !day.querySelector('.bpb-week-chart'));
        assert.equal(frame.onpointermove, null, 'disposed charts cannot repaint');
    } finally { env.close(); }
});

test('hourly tabs, keyboard sampling, hover and pinned readings reuse data and resize inside the card', async () => {
    const env = setup();
    try {
        await settled(env);
        const day = env.doc.querySelector('.bpb-week-day'); day.open = true;
        await waitFor(() => day.querySelector('[role="tabpanel"]'));
        day.querySelector('[data-metric="temperature"]').click();
        const temperature = day.querySelector('[data-metric="temperature"]'), rain = day.querySelector('[data-metric="precipitation"]');
        const tabs = [...day.querySelectorAll('[role="tab"]')];
        assert.deepEqual(tabs.map(tab => tab.textContent), ['Conditions', 'Temperature', 'Rain/snow', 'Freezing level', 'Clouds', 'Wind', 'Gusts']);
        assert.deepEqual(tabs.map(tab => tab.dataset.label), tabs.map(tab => tab.textContent));
        assert.deepEqual(tabs.map(tab => tab.getAttribute('aria-label')), tabs.map(tab => tab.textContent));
        assert.equal(temperature.getAttribute('aria-selected'), 'true'); assert.equal(temperature.tabIndex, 0); assert.equal(rain.tabIndex, -1);
        temperature.focus(); temperature.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        assert.equal(env.doc.activeElement, tabs[0]); assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
        assert.equal(day.querySelector('.bpb-week-conditions').hidden, false);
        tabs[0].dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        assert.equal(env.doc.activeElement, tabs.at(-1)); assert.equal(tabs.at(-1)!.dataset.metric, 'gust');
        tabs.at(-1)!.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        tabs[0].dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        assert.equal(env.doc.activeElement, temperature);
        temperature.focus(); temperature.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        assert.equal(env.doc.activeElement, rain); assert.equal(rain.getAttribute('aria-selected'), 'true');
        assert.equal(day.querySelector('[role="tabpanel"]').getAttribute('aria-labelledby'), rain.id);
        assert.equal(day.querySelector('.bpb-week-point title').textContent.includes('in'), true);
        const frame = day.querySelector('.bpb-week-chart'), readout = day.querySelector('.bpb-week-readout');
        frame.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        assert.match(readout.textContent, /next midnight.*in/);
        assert.equal(day.querySelectorAll('.bpb-week-cursor').length, 1);
        frame.dispatchEvent(new env.win.MouseEvent('pointermove', { clientX: 250 }));
        assert.doesNotMatch(readout.textContent, /next midnight/);
        frame.dispatchEvent(new env.win.MouseEvent('pointerleave'));
        assert.match(readout.textContent, /next midnight/);
        frame.dispatchEvent(new env.win.MouseEvent('click', { clientX: 250 }));
        const pinned = readout.textContent;
        frame.dispatchEvent(new env.win.MouseEvent('pointermove', { clientX: 500 }));
        assert.notEqual(readout.textContent, pinned);
        frame.dispatchEvent(new env.win.MouseEvent('pointerleave')); assert.equal(readout.textContent, pinned);
        frame.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        assert.match(readout.textContent, /Low.*High/); assert.equal(day.querySelectorAll('.bpb-week-cursor').length, 0);
        env.resize(300); assert.equal(day.querySelector('.bpb-week-chart svg').getAttribute('viewBox'), '0 0 300 184');
        assert.equal(env.requests.length, 1);
        day.open = false; await waitFor(() => env.resizeObservers.every(observer => observer.disconnected));
        env.resize(700); assert.equal(day.querySelector('.bpb-week-hourly').childElementCount, 0);
    } finally { env.close(); }
});

test('missing hours break numeric lines and remain unavailable in conditions; missing rain never plots zero', async () => {
    const env = setup({ fetchFn: async url => {
        const body = await reply(url).json();
        body.hourly.precipitation.fill(null);
        const absent = body.hourly.time.indexOf(Date.parse('2024-11-04T16:00:00Z') / 1000);
        for (const values of Object.values(body.hourly as Record<string, (number | null)[]>)) values.splice(absent, 1);
        const missingTemperature = body.hourly.time.indexOf(Date.parse('2024-11-04T18:00:00Z') / 1000);
        body.hourly.temperature_2m[missingTemperature] = null;
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await settled(env);
        const day = env.doc.querySelector('.bpb-week-day'); day.open = true;
        await waitFor(() => day.querySelector('[role="tabpanel"]'));
        day.querySelector('[data-metric="temperature"]').click();
        assert.equal(day.querySelectorAll('.bpb-week-point').length, 22);
        assert.equal((day.querySelector('.bpb-week-line').getAttribute('d')!.match(/M/g) || []).length, 3);
        const frame = day.querySelector('.bpb-week-chart');
        frame.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        for (let i = 0; i < 8; i++) frame.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        assert.match(day.querySelector('.bpb-week-readout').textContent, /08:00 AM PST.*Unavailable/);
        day.querySelector('[data-metric="code"]').click();
        assert.equal(day.querySelectorAll('.bpb-weather-conditions-hour').length, 24);
        assert.equal(day.querySelectorAll('[data-weather-row="code"] [role="img"]')[8].getAttribute('aria-label'), 'Unavailable');
        day.querySelector('[data-metric="precipitation"]').click();
        assert.equal(day.querySelector('.bpb-week-chart-empty').hidden, false);
        assert.equal(day.querySelector('.bpb-week-chart svg').hasAttribute('hidden'), true);
        assert.equal(day.querySelectorAll('.bpb-week-line').length, 0);
        assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('Conditions keeps the nine compact rows, interval values and scroll on a unit change', async () => {
    const env = setup();
    try {
        await settled(env); env.doc.querySelector('.bpb-week-day > summary').click();
        env.doc.querySelector('[data-metric="code"]').click();
        const grid = env.doc.querySelector('.bpb-week-conditions');
        assert.deepEqual([...grid.querySelectorAll('.bpb-weather-hourly-table > tbody > tr > th')].map(node => node.textContent),
            ['Weather', 'Temperature°F', 'Windmph', 'Gustsmph', 'Wind from', 'Rain/snowin', 'Cloud cover%', 'Feels like°F', 'Freezing levelft']);
        assert.equal(grid.querySelectorAll('.bpb-weather-conditions-hour').length, 24);
        assert.match(grid.querySelector('[data-weather-row="temperature"]').textContent, /°F/);
        const rain = [...grid.querySelectorAll('[data-weather-row="precipitation"] td')];
        assert.match(rain[0].title, /12:00 AM PST.*01:00 AM PST/);
        assert.match(rain.at(-1)!.title, /11:00 PM PST.*12:00 AM PST/);
        grid.scrollLeft = 340; grid.focus();
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { units: 'metric' } } }, 'sync')); await pause();
        const next = env.doc.querySelector('.bpb-week-conditions');
        assert.equal(next.scrollLeft, 340); assert.equal(env.doc.activeElement, next);
        assert.match(next.querySelector('[data-weather-row="temperature"]').textContent, /°C/);
        assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('Temperature and Wind expose the matching hour feels-like and direction readings without a request', async () => {
    const env = setup();
    try {
        await settled(env); env.doc.querySelector('.bpb-week-day > summary').click();
        const firstReading = (metric: string) => {
            const day = env.doc.querySelector('.bpb-week-day[open]');
            day.querySelector(`[data-metric="${metric}"]`).click();
            day.querySelector('.bpb-week-chart').dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
            return day.querySelector('.bpb-week-readout').textContent;
        };
        assert.match(firstReading('temperature'), /12:00 AM PST.*Feels like 18°F/);
        const day = env.doc.querySelector('.bpb-week-day[open]');
        assert.match(day.querySelector('.bpb-week-point title').textContent, /Feels like 18°F/);
        assert.match(firstReading('wind'), /12:00 AM PST.*Wind from SW \(225°\)/);
        assert.match(day.querySelector('.bpb-week-point title').textContent, /Wind from SW \(225°\)/);
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { units: 'metric' } } }, 'sync')); await pause();
        assert.match(firstReading('temperature'), /Feels like −8°C/);
        assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('detail readings keep missing hours unavailable and accept a north wind of zero degrees', async () => {
    const env = setup({ fetchFn: async url => {
        const body = await reply(url).json();
        body.hourly.apparent_temperature.fill(null); body.hourly.wind_direction_10m.fill(null);
        body.hourly.wind_direction_10m[body.hourly.time.indexOf(Date.parse('2024-11-04T08:00:00Z') / 1000)] = 0;
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await settled(env); env.doc.querySelector('.bpb-week-day > summary').click();
        const day = env.doc.querySelector('.bpb-week-day[open]');
        const read = (key: string) => day.querySelector('.bpb-week-chart').dispatchEvent(new env.win.KeyboardEvent('keydown', { key, bubbles: true }));
        day.querySelector('[data-metric="temperature"]').click(); read('Home');
        assert.match(day.querySelector('.bpb-week-readout').textContent, /°F · Feels like Unavailable/);
        day.querySelector('[data-metric="wind"]').click(); read('Home');
        assert.match(day.querySelector('.bpb-week-readout').textContent, /Wind from N \(0°\)/);
        read('ArrowRight');
        assert.match(day.querySelector('.bpb-week-readout').textContent, /01:00 AM PST.*mph · Wind from Unavailable/);
        assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('expanded graph observers suspend, restore the chosen tab and disconnect on disposal', async () => {
    const env = setup();
    try {
        await settled(env);
        const day = env.doc.querySelector('.bpb-week-day'); day.open = true;
        await waitFor(() => day.querySelector('[role="tabpanel"]'));
        day.querySelector('[data-metric="gust"]').click();
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide', { persisted: true }));
        assert.equal(env.resizeObservers.every(observer => observer.disconnected), true);
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pageshow', { persisted: true }));
        await settled(env);
        assert.equal(env.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, 'gust');
        assert.equal(env.resizeObservers.filter(observer => !observer.disconnected).length, 1);
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide'));
        assert.equal(env.resizeObservers.every(observer => observer.disconnected), true);
        assert.equal(env.listeners.length, 0);
    } finally { env.close(); }
});

test('a dry day plots a flat rain line with distinct axis labels in both unit systems', async () => {
    const env = setup({ fetchFn: async url => {
        const body = await reply(url).json(); body.hourly.precipitation.fill(0);
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await settled(env);
        const day = env.doc.querySelector('.bpb-week-day'); day.open = true;
        await waitFor(() => day.querySelector('[role="tabpanel"]'));
        day.querySelector('[data-metric="precipitation"]').click();
        const assertDry = () => {
            const graph = env.doc.querySelector('.bpb-week-day[open]');
            assert.equal(graph.querySelector('.bpb-week-chart-empty').hidden, true);
            assert.equal(new Set([...graph.querySelectorAll('.bpb-week-point')].map(node => node.getAttribute('cy'))).size, 1);
            assert.equal(new Set([...graph.querySelectorAll('.bpb-week-axis')].slice(0, 3).map(node => node.textContent)).size, 3);
        };
        assertDry();
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { units: 'metric' } } }, 'sync')); await pause();
        assertDry(); assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('collapsed peak weather waits for expansion and never refetches on unchanged visibility', async () => {
    const storedSettings = { peakWeatherCollapsed: true }, env = setup({ storedSettings });
    try {
        const card = env.doc.getElementById('bpb-peak-weather');
        await waitFor(() => !card.hidden); await pause();
        assert.equal(env.requests.length, 0, 'saved collapse must suppress the first forecast');
        storedSettings.peakWeatherCollapsed = false;
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { units: 'imperial', ...storedSettings } } }, 'sync'));
        await settled(env, { past: false });
        assert.equal(env.requests.length, 1);
        card.dataset.bpbCardCollapsed = 'false'; await pause();
        env.doc.dispatchEvent(new env.win.Event('visibilitychange')); await pause();
        assert.equal(env.requests.length, 1, 'unchanged visibility must reuse the loaded forecast');
    } finally { env.close(); }
});

test('collapsing peak weather aborts a pending read and preserves the last result on expansion', async () => {
    let release: (() => void) | undefined, hold = false;
    const env = setup({ fetchFn: async url => { if (hold) await new Promise<void>(resolve => { release = resolve; }); return reply(url); } });
    try {
        await settled(env, { past: false });
        const card = env.doc.getElementById('bpb-peak-weather'), firstDay = env.doc.querySelector('.bpb-week-day');
        hold = true; env.doc.querySelector('.bpb-week-refresh').click(); await waitFor(() => env.requests.length === 2);
        card.dataset.bpbCardCollapsed = 'true';
        await pause();
        assert.equal(env.requests[1].init.signal.aborted, true, 'collapse must cancel the transport');
        assert.equal(card.getAttribute('aria-busy'), 'false');
        release!(); await pause();
        assert.equal(env.doc.querySelector('.bpb-week-day'), firstDay, 'cancelled completion must not replace retained content');
        card.dataset.bpbCardCollapsed = 'false'; await pause();
        assert.equal(env.requests.length, 2, 'fresh retained data needs no request on expansion');
    } finally { release?.(); env.close(); }
});

test('missing map retains right-column card; lazy loading never starts before visibility', async () => {
    const env = setup({ html: peak.replace(/<iframe id="Gmap"[\s\S]*?<\/iframe>/, ''), lazy: true });
    try {
        assert.ok(env.doc.getElementById('bpb-peak-weather')); assert.equal(env.requests.length, 0);
        assert.equal(env.doc.getElementById('bpb-peak-weather').closest('table')!.getAttribute('align'), 'right');
        await waitFor(() => env.observers.length === 1);
        env.observers[0].callback([{ isIntersecting: true }]);
        await settled(env); assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('missing map with multiple right tables fails closed, and empty weather leaves no false day controls', async () => {
    const noMap = fixtureDom(peak.replace(/<iframe id="Gmap"[\s\S]*?<\/iframe>/, '')).window.document;
    const table = noMap.querySelector('table.gray[align="right"]'); table.after(table.cloneNode(true));
    assert.equal(readPeakWeatherSubject(noMap, 'https://www.peakbagger.com/Peak.aspx?pid=2296'), null);
    const env = setup({ fetchFn: url => {
        const query = new URL(url).searchParams, hours = (Date.parse(query.get('end_date')!) - Date.parse(query.get('start_date')!)) / 3600_000 + 24;
        const body = weatherFixture({ startDate: query.get('start_date')!, hours });
        Object.entries(body.hourly as Record<string, (number | null)[]>).forEach(([key, values]) => { if (key !== 'time') values.fill(null); });
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await waitFor(() => env.doc.querySelector('.bpb-week-status').textContent.includes('unavailable for this summit'));
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 0);
        assert.equal(env.doc.querySelector('.bpb-week-help').hidden, true);
        assert.equal(env.doc.querySelector('.bpb-week-source').hidden, true);
        assert.equal(env.doc.querySelector('.bpb-week-refresh').disabled, false);
    } finally { env.close(); }
});

test('Refresh remains focusable and rejects repeated activation while pending', async () => {
    let release: (() => void) | undefined, hold = false;
    const env = setup({ fetchFn: url => hold ? new Promise(resolve => { release = () => resolve(reply(url)); }) : reply(url) });
    try {
        await settled(env, { past: false });
        const refresh = env.doc.querySelector('.bpb-week-refresh');
        refresh.focus(); hold = true; refresh.click();
        await waitFor(() => env.requests.length === 2);
        assert.equal(refresh.disabled, false);
        assert.equal(refresh.getAttribute('aria-disabled'), 'true');
        assert.equal(env.doc.activeElement, refresh);
        refresh.click(); refresh.dispatchEvent(new env.win.MouseEvent('click', { bubbles: true }));
        assert.equal(env.requests.length, 2);
        env.doc.querySelector('#bpb-peak-weather-model').focus();
        release!();
        await waitFor(() => refresh.getAttribute('aria-disabled') === 'false');
        assert.equal(env.doc.activeElement.id, 'bpb-peak-weather-model', 'completion does not steal deliberately moved focus');
    } finally { env.close(); }
});

test('cooldown preserves the focused model selector and rejects native and scripted changes', async () => {
    let limited = false;
    const env = setup({ fetchFn: url => limited ? new Response('', { status: 429, headers: { 'retry-after': '1' } }) : reply(url) });
    try {
        await settled(env, { past: false });
        const select = env.doc.querySelector('#bpb-peak-weather-model');
        select.focus(); limited = true; chooseModel(env, 'best_match');
        await waitFor(() => env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false');
        assert.equal(select.disabled, false);
        assert.equal(select.getAttribute('aria-disabled'), 'true');
        assert.equal(env.doc.activeElement, select);
        const requests = env.requests.length;
        for (const type of ['pointerdown', 'keydown']) {
            const event = type === 'keydown' ? new env.win.KeyboardEvent(type, { key: 'ArrowDown', cancelable: true })
                : new env.win.MouseEvent(type, { cancelable: true });
            select.dispatchEvent(event); assert.equal(event.defaultPrevented, true);
        }
        chooseModel(env, 'gfs_global');
        assert.equal(select.value, 'best_match');
        assert.equal(env.requests.length, requests);
        env.setNow('2024-11-05T12:00:02Z');
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide', { persisted: true }));
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pageshow', { persisted: true }));
        await waitFor(() => select.getAttribute('aria-disabled') === 'false');
    } finally { env.close(); }
});

test('weather timeout leaves Refresh focused and immediately retryable', async () => {
    let timeout = false;
    const env = setup({ fetchFn: url => timeout ? Promise.reject(Object.assign(new Error('deadline'), { name: 'TimeoutError' })) : reply(url) });
    try {
        await settled(env, { past: false });
        const refresh = env.doc.querySelector('.bpb-week-refresh');
        refresh.focus(); timeout = true; refresh.click();
        await waitFor(() => env.doc.querySelector('.bpb-week-status').textContent.includes('Weather took too long'));
        assert.equal(env.doc.activeElement, refresh);
        assert.equal(refresh.getAttribute('aria-disabled'), 'false');
        timeout = false; refresh.click(); await settled(env, { past: false });
        assert.equal(env.doc.activeElement, refresh);
        assert.equal(env.requests.length, 3);
    } finally { env.close(); }
});

test('partial data survives a refused refresh while a headerless limit blocks another request', async () => {
    let limited = false;
    const env = setup({ fetchFn: url => {
        if (limited) return new Response('', { status: 429 });
        const query = new URL(url).searchParams, hours = (Date.parse(query.get('end_date')!) - Date.parse(query.get('start_date')!)) / 3600_000 + 24;
        const body = weatherFixture({ startDate: query.get('start_date')!, hours }); body.hourly.precipitation.fill(null);
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await settled(env);
        assert.equal(env.doc.querySelectorAll('.bpb-week-partial').length, 16);
        assert.ok([...env.doc.querySelectorAll('.bpb-week-metrics')].every(node => node.textContent.includes('Rain/snow —')));
        const range = env.doc.querySelector('.bpb-week-range').textContent;
        limited = true; env.doc.querySelector('.bpb-week-refresh').click();
        await waitFor(() => env.doc.querySelector('.bpb-week-status').textContent.includes('Open-Meteo request limit reached'));
        assert.equal(env.doc.querySelector('.bpb-week-range').textContent, range);
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 16);
        assert.equal(env.doc.querySelector('.bpb-week-status').dataset.kind, 'rate-limit');
        assert.equal(env.doc.querySelector('.bpb-week-refresh').getAttribute('aria-disabled'), 'true');
        assert.equal(env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy'), 'false');
        const requests = env.requests.length;
        env.doc.querySelector('.bpb-week-refresh').click();
        assert.equal(env.requests.length, requests, 'local cooldown blocks an immediate repeated refresh');
    } finally { env.close(); }
});

test('BFCache cancels stale requests and resolves a new completed date range on restore', async () => {
    let release: (() => void) | undefined;
    const env = setup({ fetchFn: url => new Promise(resolve => { release = () => resolve(reply(url)); }) });
    try {
        await waitFor(() => env.requests.length === 1);
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide', { persisted: true }));
        assert.equal(env.requests[0].init.signal.aborted, true);
        release!();
        await waitFor(() => env.doc.getElementById('bpb-peak-weather').getAttribute('aria-busy') === 'false');
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 0);
        env.win.Date.now = () => Date.parse('2024-11-06T12:00:00Z');
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pageshow', { persisted: true }));
        await waitFor(() => env.requests.length === 2); release!(); await settled(env);
        assert.equal(env.doc.querySelector('.bpb-week-day').dataset.date, '2024-11-05');
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide'));
        assert.equal(env.listeners.length, 0);
    } finally { env.close(); }
});

test('forecast and history both show sixteen days and share one response, retaining a truncated final forecast day', async () => {
    const env = setup();
    try {
        await settled(env, { past: false });
        const dates = () => [...env.doc.querySelectorAll('.bpb-week-day')].map(day => day.dataset.date);
        assert.equal(dates().length, 16); assert.equal(dates()[0], '2024-11-05'); assert.equal(dates().at(-1), '2024-11-20');
        assert.ok(dates().every((date, index) => !index || date! > dates()[index - 1]!));
        assert.equal(env.doc.querySelector('[data-period="forecast"]').textContent, '16-day forecast');
        assert.equal(new URL(env.requests[0].url).searchParams.get('end_date'), '2024-11-20');
        assert.equal(new URL(env.requests[0].url).searchParams.get('start_date'), '2024-10-20');
        assert.match(env.doc.querySelector('.bpb-week-day:last-child .bpb-week-partial').textContent, /Incomplete hours/);
        assert.match(env.doc.querySelector('.bpb-week-day:last-child .bpb-week-metrics').textContent, /\(partial\)/);
        assert.equal(env.doc.querySelector('.bpb-week-date strong').textContent, 'Today');
        assert.match(env.doc.querySelector('.bpb-week-sub').textContent, /Today \+ 15 days/);
        assert.equal(env.doc.querySelector('[data-period="forecast"]').getAttribute('aria-selected'), 'true');
        const first = env.doc.querySelector('.bpb-week-day'); first.open = true;
        await waitFor(() => first.querySelector('[role="tabpanel"]'));
        first.querySelector('[data-metric="temperature"]').click();
        assert.deepEqual([...first.querySelectorAll('[role="tab"]')].map(tab => tab.textContent), ['Conditions', 'Temperature', 'Rain/snow', 'Freezing level', 'Clouds', 'Wind', 'Gusts']);
        assert.equal(first.querySelectorAll('.bpb-week-point').length, 24);
        assert.ok([...first.querySelectorAll('.bpb-week-point')].some(point => Number(point.dataset.time) > env.win.Date.now()));
        first.querySelector('[data-metric="precipitation"]').click();
        assert.equal(first.querySelectorAll('.bpb-week-point').length, 24);
        const past = env.doc.querySelector('[data-period="past"]');
        env.doc.querySelector('[data-period="forecast"]').focus();
        env.doc.activeElement.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        assert.equal(env.doc.activeElement, past); assert.equal(past.getAttribute('aria-selected'), 'true');
        assert.equal(env.doc.querySelector('#bpb-peak-weather-period').getAttribute('aria-labelledby'), past.id);
        assert.equal(dates().length, 16); assert.equal(dates()[0], '2024-11-04'); assert.equal(dates().at(-1), '2024-10-20');
        assert.match(env.doc.querySelector('.bpb-week-sub').textContent, /16 completed days.*Today excluded/);
        const oldest = env.doc.querySelector('.bpb-week-day:last-child'); oldest.open = true;
        await waitFor(() => oldest.querySelectorAll('.bpb-week-point').length === 24);
        assert.equal(oldest.querySelector('.bpb-week-partial'), null);
        env.doc.querySelector('[data-period="forecast"]').click();
        assert.equal(env.doc.querySelector('.bpb-week-day[open]').dataset.date, '2024-11-05');
        assert.equal(env.doc.querySelector('.bpb-week-day[open] [aria-selected="true"]').dataset.metric, 'precipitation');
        assert.equal(env.resizeObservers.filter(observer => !observer.disconnected).length, 1);
        assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('source details distinguish the clicked location from the returned weather grid', async () => {
    const env = setup({ fetchFn: async url => {
        const body = await (await reply(url)).json();
        body.latitude = 46.5074; body.longitude = -121.4852;
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await settled(env, { past: false });
        selectLocation(env, 46.4947, -121.4636);
        await waitFor(() => env.doc.querySelector('.bpb-week-location-name').textContent === '46.4947, -121.4636');
        const day = env.doc.querySelector('.bpb-week-day'); day.open = true;
        await waitFor(() => day.querySelector('.bpb-week-conditions'));
        assert.match(day.querySelector('.bpb-week-conditions').getAttribute('aria-label')!, /local time at selected point/i);
        assert.match(day.querySelector('.bpb-week-sub').textContent, /Local time at selected point/);
        day.querySelector('[data-metric="temperature"]').click();
        assert.match(day.querySelector('.bpb-week-chart svg').getAttribute('aria-label')!, /local time at selected point/i);
        const request = new URL(env.requests.at(-1)!.url);
        assert.equal(request.searchParams.get('latitude'), '46.4947');
        assert.equal(request.searchParams.get('longitude'), '-121.4636');
        const source = env.doc.querySelector('.bpb-week-source-location').textContent;
        assert.match(source, /Selected location: 46\.4947, -121\.4636/);
        assert.match(source, /Weather grid point: 46\.5074, -121\.4852/);
        assert.match(source, /calculated on a grid.*differ from your location/);
        env.doc.querySelector('.bpb-week-location-reset').click();
        assert.match(env.doc.querySelector('.bpb-week-source-location').textContent, /^Summit: 46\.8517, -121\.7604/);
    } finally { env.close(); }
});

test('accuracy warning and accessible source disclosure identify the requested named model', async () => {
    const env = setup();
    try {
        await settled(env, { past: false });
        const accuracy = env.doc.querySelector('.bpb-week-accuracy'), source = env.doc.querySelector('.bpb-week-source');
        assert.equal(accuracy.hidden, false); assert.match(accuracy.textContent, /may be inaccurate.*farther ahead.*mountain summits/);
        assert.equal(source.hidden, false); assert.equal(source.open, false);
        assert.equal(source.querySelector('summary').textContent, 'Source details');
        source.open = true;
        const model = source.querySelector('.bpb-week-models').textContent;
        assert.match(model, /^GFS, 13 km\. Hourly forecast estimates\./);
        assert.match(model, /Summit timezone: America\/Los_Angeles/);
        assert.match(source.querySelector('.bpb-week-source-location').textContent, /Summit: [\d.-]+, [\d.-]+\. Weather grid point: [\d.-]+, [\d.-]+/);
        assert.match(model, /Temperature adjusted to 4391 m\. Loaded/);
        assert.doesNotMatch(source.textContent, /Model grids may differ/);
        env.doc.querySelector('[data-period="past"]').click();
        assert.equal(accuracy.hidden, true); assert.equal(source.open, true);
        assert.match(source.textContent, /Model estimates, not station observations/);
        assert.match(env.doc.querySelector('footer').textContent, /Estimates may be inaccurate/);
        env.doc.querySelector('[data-period="forecast"]').click();
        assert.equal(accuracy.hidden, false); assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('model update times and cadence load only on disclosure, cover both GFS products and reuse metadata without weather requests', async () => {
    const stamp = Date.parse('2024-11-05T12:00:00Z') / 1000;
    const env = setup({ metadataFn: url => new Response(JSON.stringify({ last_run_initialisation_time: stamp - 3600,
        last_run_availability_time: stamp - 600, temporal_resolution_seconds: 3600,
        update_interval_seconds: url.includes('/ncep_gfs025/') ? 43200 : 21600 }), { headers: { 'content-type': 'application/json' } }) });
    try {
        await settled(env, { past: false }); assert.equal(env.metadataRequests.length, 0);
        const source = env.doc.querySelector('.bpb-week-source'); source.open = true;
        await waitFor(() => env.doc.querySelectorAll('[data-update-model]').length > 1 && !env.doc.querySelector('.bpb-week-updates').textContent.includes('Loading'));
        assert.equal(env.doc.querySelectorAll('[data-update-model]').length, 2);
        assert.equal(env.doc.querySelectorAll('[data-update-model="gfs_global"]').length, 2);
        assert.deepEqual(env.metadataRequests.map(({ url }) => new URL(url).pathname).sort(),
            ['/data/ncep_gfs013/static/meta.json', '/data/ncep_gfs025/static/meta.json']);
        assert.match(env.doc.querySelector('.bpb-week-updates').textContent, /GFS · 13 km.*GFS · 25 km/);
        assert.match(env.doc.querySelector('.bpb-week-updates').textContent, /Nov 5.*PST/);
        assert.deepEqual([...env.doc.querySelectorAll('.bpb-week-updates-table thead th')].map(cell => cell.textContent), ['Model', 'Last update', 'Next expected', 'Update interval']);
        const nextCells = env.doc.querySelectorAll('[data-update-model] td:nth-child(3)');
        assert.match(nextCells[0].textContent, /Nov 5 09:50 AM PST/);
        assert.match(nextCells[1].textContent, /Nov 5 03:50 PM PST/);
        assert.deepEqual([...env.doc.querySelectorAll('[data-update-model] td:last-child')].map(cell => cell.textContent), ['Every 6 h', 'Every 12 h']);
        assert.match(env.doc.querySelector('.bpb-week-updates-note').textContent, /Next updates are estimates.*Provider-wide/);
        const count = env.metadataRequests.length;
        source.open = false; await new Promise(resolve => setTimeout(resolve, 0)); source.open = true;
        await waitFor(() => !env.doc.querySelector('.bpb-week-updates').textContent.includes('Loading'));
        assert.equal(env.metadataRequests.length, count); assert.equal(env.requests.length, 1);
        assert.ok(env.metadataRequests.every(({ url, init }) => !new URL(url).search && init.credentials === 'omit' && init.referrerPolicy === 'no-referrer'));
        env.setNow('2024-11-05T22:00:00Z');
        source.open = false; await new Promise(resolve => setTimeout(resolve, 0)); source.open = true;
        await waitFor(() => env.metadataRequests.length === count + 2 && !env.doc.querySelector('.bpb-week-updates').textContent.includes('Loading'));
        const refreshedNext = env.doc.querySelectorAll('[data-update-model] td:nth-child(3)');
        assert.match(refreshedNext[0].textContent, /\(delayed\)/);
        assert.doesNotMatch(refreshedNext[1].textContent, /\(delayed\)/);
        assert.deepEqual([...env.doc.querySelectorAll('[data-update-model] td:last-child')].map(cell => cell.textContent), ['Every 6 h', 'Every 12 h']);
        assert.equal(env.metadataRequests.length, count + 2); assert.equal(env.requests.length, 1);
    } finally { env.close(); }
});

test('metadata reserves readable states and keeps known clocks during refresh and failure', async () => {
    let hold = false, release: (() => void) | undefined;
    const env = setup({ metadataFn: () => hold ? new Promise(resolve => { release = () => resolve(new Response('', { status: 503 })); })
        : new Response(JSON.stringify({ last_run_initialisation_time: 1730790000,
            last_run_availability_time: 1730793000, update_interval_seconds: 21600 }), { headers: { 'content-type': 'application/json' } }) });
    try {
        await settled(env, { past: false });
        const source = env.doc.querySelector('.bpb-week-source'); source.open = true;
        await waitFor(() => env.metadataRequests.length === 2 && !source.textContent.includes('Loading'));
        const previous = [...source.querySelectorAll('tbody td')].map(node => node.textContent);
        assert.ok(previous.some(text => text.includes('PST')));
        const reservations = [...source.querySelectorAll('[data-sizing-text]')];
        assert.ok(reservations.length > 0);
        assert.ok(reservations.every(node => node.getAttribute('aria-hidden') === 'true' && node.tabIndex === -1));
        hold = true; env.doc.querySelector('.bpb-week-refresh').click();
        await waitFor(() => env.metadataRequests.length === 4);
        assert.deepEqual([...source.querySelectorAll('tbody td')].map(node => node.textContent), previous);
        // One failing domain must not erase its previous clock or its sibling.
        release!();
        await waitFor(() => !!source.querySelector('td[title*="latest check unavailable"]'));
        assert.deepEqual([...source.querySelectorAll('tbody td')].map(node => node.textContent), previous);
    } finally { env.close(); }
});

test('update clocks follow only the active period model and reuse cached products', async () => {
    const env = setup({ localModels: { bpbPeakWeatherModelPast: 'icon_global', bpbPeakWeatherModelForecast: 'gfs_global' } });
    const rows = () => [...env.doc.querySelectorAll('[data-update-model]')].map(row => row.dataset.updateModel);
    const ready = (id: string) => rows().length && rows().every(model => model === id) && !env.doc.querySelector('.bpb-week-updates').textContent.includes('Loading');
    try {
        await settled(env, { past: false });
        assert.equal(env.metadataRequests.length, 0);
        env.doc.querySelector('.bpb-week-source').open = true;
        await waitFor(() => ready('gfs_global'));
        assert.deepEqual(rows(), ['gfs_global', 'gfs_global']);
        assert.equal(env.metadataRequests.length, 2);
        env.doc.querySelector('[data-period="past"]').click();
        await waitFor(() => ready('icon_global'));
        assert.deepEqual(rows(), ['icon_global']);
        assert.equal(env.metadataRequests.length, 3);
        assert.equal(new URL(env.metadataRequests[2].url).pathname, '/data/dwd_icon/static/meta.json');
        chooseModel(env, 'ecmwf_ifs');
        await waitFor(() => ready('ecmwf_ifs'));
        assert.equal(env.metadataRequests.length, 4);
        assert.equal(new URL(env.metadataRequests[3].url).pathname, '/data/ecmwf_ifs/static/meta.json');
        env.doc.querySelector('[data-period="forecast"]').click();
        await waitFor(() => ready('gfs_global'));
        assert.equal(env.metadataRequests.length, 4, 'returning to GFS reuses its cached products');
        env.doc.querySelector('.bpb-week-refresh').click();
        await waitFor(() => env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false' && ready('gfs_global'));
        assert.equal(env.metadataRequests.length, 6, 'explicit refresh reloads only the active model products');
        assert.ok(env.metadataRequests.slice(4).every(({ url }) => /\/data\/ncep_gfs0(13|25)\//.test(url)));
    } finally { env.close(); }
});

test('model changes cancel old update requests and failed changes keep clocks with retained weather', async () => {
    let failWeather = false, metadataCalls = 0;
    const env = setup({ fetchFn: url => failWeather ? new Response('', { status: 503 }) : reply(url),
        metadataFn: (_url, init) => ++metadataCalls <= 2 ? new Promise((_, reject) => {
            init.signal.addEventListener('abort', () => reject(Object.assign(new Error('Cancelled'), { name: 'AbortError' })), { once: true });
        }) : Promise.resolve(new Response(JSON.stringify({ last_run_initialisation_time: 1730797200,
            last_run_availability_time: 1730807400, update_interval_seconds: 21600 }), { headers: { 'content-type': 'application/json' } })) });
    try {
        await settled(env, { past: false });
        env.doc.querySelector('.bpb-week-source').open = true;
        await waitFor(() => env.metadataRequests.length === 2);
        failWeather = true; chooseModel(env, 'ecmwf_ifs');
        assert.ok(env.metadataRequests.every(({ init }) => init.signal.aborted), 'selection immediately cancels the old metadata');
        await waitFor(() => env.doc.querySelector('.bpb-week-status').textContent.includes('Showing GFS · 13 km.'));
        await waitFor(() => !env.doc.querySelector('.bpb-week-updates').textContent.includes('Loading'));
        assert.equal(env.doc.querySelector('select').value, 'ecmwf_ifs');
        assert.deepEqual([...env.doc.querySelectorAll('[data-update-model]')].map(row => row.dataset.updateModel), ['gfs_global', 'gfs_global']);
        assert.equal(env.metadataRequests.length, 4);
        assert.ok(env.metadataRequests.every(({ url }) => /\/data\/ncep_gfs0(13|25)\//.test(url)));
    } finally { env.close(); }
});

test('Best Match and unmapped selected models show one row without metadata requests', async () => {
    for (const [id, text] of [['best_match', 'Varies by model'], ['bom_access_global', 'Unavailable']]) {
        const env = setup({ localModels: { bpbPeakWeatherModelPast: id, bpbPeakWeatherModelForecast: id } });
        try {
            await waitFor(() => env.doc.querySelectorAll('.bpb-week-day').length > 0
                && env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false');
            assert.equal(env.doc.querySelector('select').value, id);
            env.doc.querySelector('.bpb-week-source').open = true;
            await waitFor(() => env.doc.querySelector(`[data-update-model="${id}"]`));
            assert.equal(env.doc.querySelectorAll('[data-update-model]').length, 1);
            assert.deepEqual([...env.doc.querySelectorAll('[data-update-model] td')].map(cell => cell.textContent), [text, text, text]);
            assert.equal(env.metadataRequests.length, 0);
        } finally { env.close(); }
    }
});

test('selected-model update requests stay bounded, cancel on opt-out and do not replace usable weather on failure', async () => {
    let held = [], active = 0, maximum = 0;
    const env = setup({ metadataFn: (_, init) => new Promise(resolve => {
        active++; maximum = Math.max(maximum, active);
        const finish = () => { active--; resolve(new Response('', { status: 503 })); };
        held.push(finish); init.signal.addEventListener('abort', finish, { once: true });
    }) });
    try {
        await settled(env); const days = env.doc.querySelectorAll('.bpb-week-day').length;
        env.doc.querySelector('.bpb-week-source').open = true;
        await waitFor(() => env.metadataRequests.length === 2);
        assert.equal(maximum, 2);
        env.listeners.forEach(fn => fn({ bpbSettings: { newValue: { showWeather: false } } }, 'sync')); await pause();
        assert.ok(env.metadataRequests.every(({ init }) => init.signal.aborted));
        held = []; await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(env.metadataRequests.length, 2); assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, days);
    } finally { env.close(); }
    const failed = setup({ metadataFn: async () => new Response('', { status: 503 }) });
    try {
        await settled(failed); failed.doc.querySelector('.bpb-week-source').open = true;
        await waitFor(() => failed.metadataRequests.length === 2 && !failed.doc.querySelector('.bpb-week-updates').textContent.includes('Loading'));
        assert.match(failed.doc.querySelector('.bpb-week-updates').textContent, /Unavailable/);
        assert.equal(failed.doc.querySelectorAll('.bpb-week-day').length, 16); assert.equal(failed.requests.length, 1);
    } finally { failed.close(); }
});

test('a failed weather refresh cannot leave cancelled model metadata loading forever', async () => {
    let failWeather = false, metadataCalls = 0;
    const env = setup({ fetchFn: url => failWeather ? new Response('', { status: 503 }) : reply(url),
        metadataFn: () => ++metadataCalls <= 2 ? new Promise(() => {}) : Promise.resolve(new Response('', { status: 503 })) });
    try {
        await settled(env); env.doc.querySelector('.bpb-week-source').open = true;
        await waitFor(() => env.metadataRequests.length === 2);
        failWeather = true; env.doc.querySelector('.bpb-week-refresh').click();
        await waitFor(() => env.doc.querySelector('.bpb-week-status').textContent.includes('Showing GFS · 13 km.'));
        await waitFor(() => !env.doc.querySelector('.bpb-week-updates').textContent.includes('Loading'));
        assert.ok(env.metadataRequests.slice(0, 2).every(({ init }) => init.signal.aborted));
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 16);
    } finally { env.close(); }
});

test('forecast weather uses expected language and missing forecast hours cannot fabricate future conditions', async () => {
    const snowy = setup({ fetchFn: async url => {
        const body = await reply(url).json(); body.hourly.weather_code.fill(71);
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await settled(snowy, { past: false });
        assert.equal(snowy.doc.querySelector('.bpb-week-condition').textContent, 'Snow expected');
        snowy.doc.querySelector('[data-period="past"]').click();
        assert.equal(snowy.doc.querySelector('.bpb-week-condition').textContent, 'Snow occurred');
    } finally { snowy.close(); }
    const absent = setup({ fetchFn: async url => {
        const body = await reply(url).json();
        for (let index = 0; index < body.hourly.time.length; index++) {
            if (body.hourly.time[index] * 1000 >= Date.parse('2024-11-05T08:00:00Z')) {
                for (const [key, values] of Object.entries(body.hourly as Record<string, (number | null)[]>)) if (key !== 'time') values[index] = null;
            }
        }
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await waitFor(() => absent.doc.querySelector('.bpb-week-status').textContent.includes('Forecast is unavailable'));
        assert.equal(absent.doc.querySelectorAll('.bpb-week-day').length, 0);
        absent.doc.querySelector('[data-period="past"]').click();
        assert.equal(absent.doc.querySelectorAll('.bpb-week-day').length, 16);
        assert.equal(absent.requests.length, 1);
    } finally { absent.close(); }
});

test('switching periods preserves the previous response and a known rate-limit warning', async () => {
    let limited = false;
    const env = setup({ fetchFn: url => limited ? new Response('', { status: 429, headers: { 'retry-after': '120' } }) : reply(url) });
    try {
        await settled(env, { past: false });
        limited = true; env.doc.querySelector('.bpb-week-refresh').click();
        await waitFor(() => env.doc.querySelector('.bpb-week-status').dataset.kind === 'rate-limit');
        const warning = env.doc.querySelector('.bpb-week-status').textContent;
        env.doc.querySelector('[data-period="past"]').click();
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 16);
        assert.equal(env.doc.querySelector('.bpb-week-status').textContent, warning);
        assert.equal(env.doc.querySelector('.bpb-week-refresh').getAttribute('aria-disabled'), 'true');
        env.doc.querySelector('[data-period="forecast"]').click();
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 16);
        assert.equal(env.doc.querySelector('.bpb-week-status').dataset.kind, 'rate-limit');
        assert.equal(env.requests.length, 2);
    } finally { env.close(); }
});

test('returning to a visible card refreshes an expired forecast without looping after a limit', async () => {
    let limited = false;
    const env = setup({ fetchFn: url => limited ? new Response('', { status: 429 }) : reply(url) });
    try {
        await settled(env, { past: false });
        env.setNow('2024-11-05T12:04:59Z');
        env.doc.dispatchEvent(new env.win.Event('visibilitychange'));
        assert.equal(env.requests.length, 1);
        env.setNow('2024-11-05T12:05:00Z');
        env.doc.dispatchEvent(new env.win.Event('visibilitychange'));
        await waitFor(() => env.requests.length === 2);
        await settled(env, { past: false });
        limited = true; env.setNow('2024-11-05T12:10:00Z');
        env.doc.dispatchEvent(new env.win.Event('visibilitychange'));
        await waitFor(() => env.doc.querySelector('.bpb-week-status').dataset.kind === 'rate-limit');
        env.setNow('2024-11-05T12:20:00Z');
        env.doc.dispatchEvent(new env.win.Event('visibilitychange'));
        assert.equal(env.requests.length, 3);
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 16);
    } finally { env.close(); }
});

test('weather summaries name low/high and max wind; shared icons retain night and unavailable semantics', async () => {
    const env = setup({ fetchFn: async url => {
        const body = await reply(url).json();
        body.hourly.weather_code.fill(0);
        body.hourly.weather_code[body.hourly.time.indexOf(Date.parse('2024-11-04T10:00:00Z') / 1000)] = null;
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await settled(env);
        const day = env.doc.querySelector('.bpb-week-day');
        const temperatures = day.querySelector('.bpb-week-temp');
        assert.match(temperatures.textContent, /^Low .*°F High .*°F$/);
        assert.equal(temperatures.textContent.includes('·'), false, 'temperature columns use spacing without a separator');
        assert.match(temperatures.querySelector('.bpb-week-low').textContent, /^Low .*°F$/);
        assert.match(temperatures.querySelector('.bpb-week-high').textContent, /^High .*°F$/);
        assert.match(day.querySelector('.bpb-week-metrics').textContent, /Max wind/);
        assert.equal(day.querySelector('.bpb-week-icon').getAttribute('aria-hidden'), 'true');
        day.open = true;
        await waitFor(() => day.querySelector('[role="tabpanel"]'));
        day.querySelector('[data-metric="code"]').click();
        const icons = [...day.querySelectorAll('[data-weather-row="code"] [role="img"]')];
        assert.equal(icons[0].dataset.condition, 'moon');
        assert.equal(icons[0].getAttribute('aria-label'), 'Clear');
        assert.equal(icons[2].dataset.condition, 'unknown');
        assert.equal(icons[2].getAttribute('aria-label'), 'Unavailable');
        assert.ok(icons.some(icon => icon.dataset.condition === 'sun'));
        assert.equal(env.requests.length, 1, 'illustrations do not request remote assets');
    } finally { env.close(); }
});

test('peak Best Match choices persist independently, share requests and disclose automatic provenance', async () => {
    const localModels = { bpbPeakWeatherModelPast: 'best_match', bpbPeakWeatherModelForecast: 'gfs_global' };
    const env = setup({ localModels });
    try {
        await settled(env, { past: false });
        assert.equal(env.doc.querySelector('select').options[0].value, 'best_match');
        assert.equal(new URL(env.requests[0].url).searchParams.get('models'), 'best_match,gfs_global');
        env.doc.querySelector('[data-period="past"]').click();
        assert.equal(env.doc.querySelector('select').value, 'best_match');
        assert.match(env.doc.querySelector('.bpb-week-models').textContent, /Best Match\. Open-Meteo automatic blend; source models vary/);
        assert.match(env.doc.querySelector('.bpb-week-source-location').textContent, /Model grids may differ/);
        assert.equal(env.requests.length, 1);
        env.doc.querySelector('.bpb-week-source').open = true;
        await waitFor(() => env.doc.querySelector('[data-update-model="best_match"]'));
        assert.equal(env.doc.querySelector('[data-update-model="best_match"] td').textContent, 'Varies by model');
        env.doc.querySelector('[data-period="forecast"]').click();
        assert.equal(env.doc.querySelector('select').value, 'gfs_global');
        chooseModel(env, 'best_match');
        await waitFor(() => env.doc.querySelector('.bpb-week-models').textContent.includes('Best Match'));
        assert.equal(new URL(env.requests[1].url).searchParams.get('models'), 'best_match');
        assert.equal(env.doc.querySelectorAll('.bpb-week-day').length, 16);
        assert.equal(localModels.bpbPeakWeatherModelForecast, 'best_match');
        assert.equal(localModels.bpbPeakWeatherModelPast, 'best_match');
        const day = env.doc.querySelector('.bpb-week-day'); day.open = true;
        await waitFor(() => day.querySelector('[role="tabpanel"]'));
        assert.equal(env.requests.length, 2);
    } finally { env.close(); }
    const next = setup({ localModels });
    try {
        await settled(next, { past: false });
        assert.equal(next.doc.querySelector('select').value, 'best_match');
        assert.equal(new URL(next.requests[0].url).searchParams.get('models'), 'best_match');
    } finally { next.close(); }
});

for (const now of ['2024-11-05T12:06:00Z', '2024-11-06T12:00:00Z']) test(`summit reset refreshes expired/day-stale weather at ${now}`, async () => {
    const env = setup();
    try {
        await settled(env, { past: false });
        openLocationMenu(env); env.doc.querySelector('#bpb-peak-weather-menu button').click();
        await waitFor(() => env.requests.length === 2 && env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false');
        env.setNow(now); env.doc.querySelector('.bpb-week-location-reset').click();
        await waitFor(() => env.doc.querySelector('.bpb-week-location-name').textContent === 'At the summit'
            && env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false');
        assert.equal(env.requests.length, 3, 'Reset must not present an expired summit snapshot as current');
    } finally { env.close(); }
});


test('air quality is lazy until its tab is selected and reuses the forecast on return', async () => {
    const env = setup();
    const count = () => env.requests.filter(request => request.url.includes('air-quality-api.')).length;
    try {
        await settled(env, { past: false }); assert.equal(count(), 0);
        env.doc.querySelector('[data-period="past"]').click(); assert.equal(count(), 0);
        env.doc.querySelector('[data-period="aqi"]').click();
        await waitFor(() => env.doc.querySelectorAll('.bpb-air-table tbody tr').length > 0);
        assert.equal(count(), 1); assert.equal(env.doc.getElementById('bpb-peak-weather-period').hidden, true);
        assert.equal(env.doc.querySelector('[data-period="aqi"]').getAttribute('aria-selected'), 'true');
        assert.match(env.doc.querySelector('.bpb-air-summary').textContent, /US AQI/);
        env.doc.querySelector('[data-period="forecast"]').click();
        assert.equal(env.doc.getElementById('bpb-peak-weather-air').hidden, true);
        env.doc.querySelector('[data-period="aqi"]').click(); await pause(); assert.equal(count(), 1);
        env.doc.querySelector('[aria-label="Refresh air quality"]').click();
        await waitFor(() => count() === 2 && env.doc.getElementById('bpb-peak-weather-air').getAttribute('aria-busy') === 'false');
    } finally { env.close(); }
});
test('air quality uses two aligned hourly rows with a complete category key', async () => {
    const env = setup();
    try {
        await settled(env, { past: false }); env.doc.querySelector('[data-period="aqi"]').click();
        await waitFor(() => env.doc.querySelectorAll('.bpb-air-table tbody tr').length > 0);
        const table = env.doc.querySelector<HTMLTableElement>('.bpb-air-table');
        assert.equal(table.tBodies[0].rows.length, 2);
        assert.deepEqual([...table.tBodies[0].rows].map(row => row.dataset.airRow), ['aqi', 'pm']);
        const hours = table.tHead!.querySelectorAll('[data-air-time]');
        assert.equal(hours.length, 108);
        assert.equal(table.tBodies[0].rows[0].cells.length, hours.length + 1);
        assert.equal(table.tBodies[0].rows[1].cells.length, hours.length + 1);
        assert.equal(env.doc.querySelectorAll('.bpb-air-scale li').length, 6);
        assert.match(env.doc.querySelector('.bpb-air-scale').getAttribute('aria-label')!, /US AQI/);
        assert.equal(table.querySelector<HTMLElement>('[aria-current="time"]')!.dataset.airTime, (hours[0] as HTMLElement).dataset.airTime);
    } finally { env.close(); }
});

test('AQI inspection keeps independent nulls, zero readings and local keyboard navigation without requests', async () => {
    const now = Date.parse('2024-11-05T12:00:00Z');
    const env = setup({ aqiFn: () => {
        const body = airQualityFixture({ now });
        const hourly = body.hourly as { time: number[]; us_aqi: (number | null)[]; pm2_5: (number | null)[] };
        hourly.us_aqi[12] = null; hourly.pm2_5[12] = 6.8;
        hourly.us_aqi[13] = 72; hourly.pm2_5[13] = null;
        hourly.us_aqi[14] = 0; hourly.pm2_5[14] = 0;
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await settled(env, { past: false }); env.doc.querySelector('[data-period="aqi"]').click();
        await waitFor(() => env.doc.querySelectorAll('.bpb-air-table tbody tr').length === 2);
        const list = env.doc.querySelector('.bpb-air-hours'), requests = env.requests.length;
        assert.match(env.doc.querySelector('.bpb-air-summary').textContent, /AQI unavailable.*PM2.5 6.8/);
        assert.equal(env.doc.querySelector('[data-air-row="aqi"] td').textContent, '—');
        assert.equal(env.doc.querySelector('[data-air-row="aqi"] td').hasAttribute('data-band'), false);
        list.focus(); list.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        assert.match(env.doc.querySelector('.bpb-air-summary').textContent, /72 US AQI · Moderate.*PM2.5 Unavailable/);
        list.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        assert.match(env.doc.querySelector('.bpb-air-summary').textContent, /0 US AQI · Good.*PM2.5 0.0/);
        assert.equal(env.doc.querySelector('th[aria-current="time"]').dataset.airTime, String(now + 2 * 3600000));
        assert.equal(env.requests.length, requests); assert.equal(env.doc.activeElement, list);
    } finally { env.close(); }
});

test('AQI refresh preserves the selected UTC hour and scroll when older hours leave the forecast', async () => {
    let now = Date.parse('2024-11-05T12:00:00Z');
    const env = setup({ aqiFn: () => new Response(JSON.stringify(airQualityFixture({ now })), { headers: { 'content-type': 'application/json' } }) });
    try {
        await settled(env, { past: false }); env.doc.querySelector('[data-period="aqi"]').click();
        await waitFor(() => env.doc.querySelectorAll('.bpb-air-table tbody tr').length === 2);
        const selected = now + 4 * 3600000;
        env.doc.querySelector(`th[data-air-time="${selected}"]`).click(); env.doc.querySelector('.bpb-air-hours').scrollLeft = 210;
        now += 3600000; env.setNow(new Date(now).toISOString());
        env.doc.querySelector('[aria-label="Refresh air quality"]').click();
        await waitFor(() => env.doc.querySelector('#bpb-peak-weather-air').getAttribute('aria-busy') === 'false');
        assert.equal(env.doc.querySelector('th[aria-current="time"]').dataset.airTime, String(selected));
        assert.equal(env.doc.querySelector('.bpb-air-hours').scrollLeft, 210);
        assert.equal(env.doc.querySelectorAll('.bpb-air-table thead [data-air-time]').length, 107);
    } finally { env.close(); }
});

test('AQI keyboard time remains inside the atomic live reading when consecutive values are equal', async () => {
    const env = setup({ aqiFn: () => {
        const body = airQualityFixture({ now: Date.parse('2024-11-05T12:00:00Z') }); body.hourly.us_aqi.fill(35); body.hourly.pm2_5.fill(10);
        return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await settled(env, { past: false }); env.doc.querySelector('[data-period="aqi"]').click();
        await waitFor(() => env.doc.querySelectorAll('.bpb-air-table tbody tr').length === 2);
        const readout = env.doc.querySelector('.bpb-air-time').closest('[aria-live]'), list = env.doc.querySelector('.bpb-air-hours');
        assert.ok(readout, 'the selected time belongs to a live reading');
        assert.equal(readout.getAttribute('aria-live'), 'polite'); assert.equal(readout.getAttribute('aria-atomic'), 'true');
        assert.ok(readout.contains(env.doc.querySelector('.bpb-air-time')));
        assert.equal(readout.querySelector('[aria-live]'), null, 'there are no competing nested live regions');
        const before = readout.textContent, value = env.doc.querySelector('.bpb-air-summary').textContent;
        list.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        assert.equal(env.doc.querySelector('.bpb-air-summary').textContent, value);
        assert.notEqual(readout.textContent, before, 'the live readout changes even when values do not');
    } finally { env.close(); }
});

test('AQI expiry erases readings and retains the noninteractive grid until retry', async () => {
    const env = setup(); let expire: (() => void) | undefined;
    const originalTimeout = env.win.setTimeout;
    (env.win as { setTimeout: unknown }).setTimeout = (callback: () => void, delay: number) => {
        if (delay >= 1700000 && delay <= 1800000) { expire = callback; return -1; }
        return originalTimeout(callback, delay);
    };
    try {
        await settled(env, { past: false }); env.doc.querySelector('[data-period="aqi"]').click();
        await waitFor(() => expire);
        const rows = [...env.doc.querySelectorAll('.bpb-air-table tbody tr')];
        expire!();
        assert.match(env.doc.querySelector('#bpb-peak-weather-air [role="status"]').textContent, /expired/);
        assert.deepEqual([...env.doc.querySelectorAll('.bpb-air-table tbody tr')], rows);
        assert.ok([...env.doc.querySelectorAll('.bpb-air-table td')].every(cell => cell.textContent === '—' && !cell.hasAttribute('data-band')));
        assert.equal(env.doc.querySelector('.bpb-air-table [aria-current]'), null);
        assert.equal(env.doc.querySelector('.bpb-air-loaded').textContent, '');
        assert.match(env.doc.querySelector('.bpb-air-summary').textContent, /unavailable/i);
        env.doc.querySelector('[aria-label="Refresh air quality"]').click();
        await waitFor(() => env.doc.querySelectorAll('.bpb-air-table td[data-band]').length > 0);
    } finally { env.close(); }
});

for (const scenario of ['503', '429', 'limited', 'pending']) test(`AQI expiry survives a tab switch and failed or pending refresh (${scenario})`, async () => {
    let requests = 0;
    const timers = new Map<number, { callback: () => void; delay: number }>();
    const env = setup({
        aqiFn: () => ++requests === 1
            ? new Response(JSON.stringify(airQualityFixture({ now: Date.parse('2024-11-05T12:00:00Z') })), { headers: { 'content-type': 'application/json' } })
            : scenario === 'pending' ? new Promise<Response>(() => {})
                : new Response('', { status: scenario === '503' ? 503 : 429, headers: { 'retry-after': '3600' } }),
        beforeMount(win) {
            const { setTimeout, clearTimeout } = win;
            let id = 0;
            (win as { setTimeout: unknown }).setTimeout = (callback: () => void, delay: number) => {
                if (delay !== 1000 && (!delay || delay < 600000)) return setTimeout(callback, delay);
                timers.set(--id, { callback, delay }); return id;
            };
            (win as { clearTimeout: unknown }).clearTimeout = (timer: number) => {
                if (!timers.delete(timer)) clearTimeout(timer);
            };
        },
    });
    const advance = (iso: string, delay: number) => {
        env.setNow(iso);
        const pending = [...timers].filter(([, task]) => task.delay === delay);
        for (const [timer, task] of pending) { timers.delete(timer); task.callback(); }
        return pending.length;
    };
    try {
        await settled(env, { past: false });
        const aqi = env.doc.querySelector('[data-period="aqi"]'), forecast = env.doc.querySelector('[data-period="forecast"]');
        const summary = () => env.doc.querySelector('.bpb-air-summary').textContent;
        aqi.click(); await waitFor(() => summary().includes('US AQI'));
        forecast.click(); env.setNow(scenario === 'pending' ? '2024-11-05T12:29:59Z' : '2024-11-05T12:06:00Z'); aqi.click();
        const refresh = env.doc.querySelector('[aria-label="Refresh air quality"]');
        const feedback = () => env.doc.querySelector('#bpb-peak-weather-air [role="status"]').textContent;
        await waitFor(() => requests === 2 && feedback() === (scenario === 'pending' ? 'Refreshing…' : scenario === '503' ? 'Refresh failed.' : 'Service busy.'));
        assert.match(summary(), /US AQI/);
        refresh.focus();
        let fired = 0;
        if (scenario === '429') { forecast.click(); env.setNow('2024-11-05T12:31:00Z'); aqi.click(); }
        else fired = advance('2024-11-05T12:30:00Z', scenario === 'pending' ? 1000 : 24 * 60000);
        assert.match(summary(), /unavailable/i, 'the original reading must expire despite the failed refresh');
        assert.equal(env.doc.querySelector('.bpb-air-table [data-band]'), null);
        assert.equal(env.doc.querySelector('.bpb-air-loaded').textContent, '');
        if (scenario === '429') {
            assert.equal(refresh.getAttribute('aria-disabled'), 'true');
            refresh.focus(); refresh.click();
            fired = advance('2024-11-05T13:06:00Z', 35 * 60000);
            assert.equal(env.doc.activeElement, refresh);
        }
        if (scenario === 'pending' || scenario === 'limited') {
            assert.equal(feedback(), scenario === 'pending' ? 'Loading…' : 'Service busy.');
            assert.equal(refresh.getAttribute('aria-disabled'), 'true');
            assert.equal(env.doc.activeElement, refresh);
        } else assert.equal(refresh.getAttribute('aria-disabled'), 'false');
        assert.equal(fired, 1);
        assert.equal(requests, 2, 'expiry and recovery must not retry automatically');
    } finally { env.close(); }
});

test('returning after a cancelled AQI refresh restores the cached reading without stale busy feedback', async () => {
    let hold = false, pending: AbortSignal | undefined;
    const env = setup({ aqiFn: (_url, init) => {
        if (hold) { pending = init.signal; return new Promise<Response>(() => {}); }
        return new Response(JSON.stringify(airQualityFixture({ now: Date.parse('2024-11-05T12:00:00Z') })), { headers: { 'content-type': 'application/json' } });
    } });
    try {
        await settled(env, { past: false }); env.doc.querySelector('[data-period="aqi"]').click();
        await waitFor(() => env.doc.querySelectorAll('.bpb-air-table tbody tr').length === 2);
        hold = true; env.doc.querySelector('[aria-label="Refresh air quality"]').click(); await waitFor(() => pending);
        env.doc.querySelector('[data-period="forecast"]').click(); assert.equal(pending!.aborted, true);
        env.doc.querySelector('[data-period="aqi"]').click();
        assert.equal(env.doc.querySelector('#bpb-peak-weather-air [role="status"]').textContent, '');
        assert.equal(env.doc.querySelector('#bpb-peak-weather-air').getAttribute('aria-busy'), 'false');
        assert.equal(env.requests.filter(request => request.url.includes('air-quality-api.')).length, 2);
        assert.match(env.doc.querySelector('.bpb-air-summary').textContent, /US AQI/);
    } finally { env.close(); }
});

test('leaving the AQI tab cancels transport and ignores late completions', async () => {
    let finish: ((response: Response) => void) | undefined, signal: AbortSignal | undefined;
    const env = setup({ aqiFn: (_, init) => { signal = init.signal; return new Promise(resolve => { finish = resolve; }); } });
    try {
        await settled(env, { past: false }); env.doc.querySelector('[data-period="aqi"]').click();
        await waitFor(() => signal); env.doc.querySelector('[data-period="past"]').click();
        assert.equal(signal!.aborted, true);
        finish!(new Response(JSON.stringify(airQualityFixture({ now: env.win.Date.now() })), { headers: { 'content-type': 'application/json' } }));
        await pause(); assert.equal(env.doc.querySelectorAll('.bpb-air-table tbody tr').length, 0);
    } finally { env.close(); }
});
test('AQI does not request in a hidden browser tab and starts on visibility', async () => {
    const env = setup();
    try {
        await settled(env, { past: false });
        Object.defineProperty(env.doc, 'visibilityState', { configurable: true, value: 'hidden' });
        env.doc.querySelector('[data-period="aqi"]').click(); await pause(); assert.equal(env.requests.length, 1);
        Object.defineProperty(env.doc, 'visibilityState', { configurable: true, value: 'visible' });
        env.doc.dispatchEvent(new env.win.Event('visibilitychange'));
        await waitFor(() => env.doc.querySelectorAll('.bpb-air-table tbody tr').length > 0);
        assert.equal(env.requests.filter(request => request.url.includes('air-quality-api.')).length, 1);
    } finally { env.close(); }
});

test('AQI aborts on card collapse, weather opt-out and page suspension', async () => {
    for (const action of ['collapse', 'disable', 'suspend', 'hidden']) {
        let signal: AbortSignal | undefined;
        const env = setup({ aqiFn: (_, init) => { signal = init.signal; return new Promise(() => {}); } });
        try {
            await settled(env, { past: false }); env.doc.querySelector('[data-period="aqi"]').click(); await waitFor(() => signal);
            if (action === 'collapse') env.doc.getElementById('bpb-peak-weather').dataset.bpbCardCollapsed = 'true';
            if (action === 'disable') env.listeners.forEach(listener => listener({ bpbSettings: { newValue: { showWeather: false } } }, 'sync'));
            if (action === 'suspend') env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide', { persisted: true }));
            if (action === 'hidden') { Object.defineProperty(env.doc, 'visibilityState', { configurable: true, value: 'hidden' }); env.doc.dispatchEvent(new env.win.Event('visibilitychange')); }
            await waitFor(() => signal!.aborted); assert.equal(signal!.aborted, true, action);
        } finally { env.close(); }
    }
});

test('unchanged card visibility preserves AQI rows instead of triggering a layout repaint loop', async () => {
    const env = setup();
    try {
        await settled(env, { past: false }); env.doc.querySelector('[data-period="aqi"]').click();
        await waitFor(() => env.doc.querySelectorAll('.bpb-air-table tbody tr').length > 0);
        const first = env.doc.querySelector('.bpb-air-table tbody tr');
        env.doc.getElementById('bpb-peak-weather').dataset.bpbCardCollapsed = 'false';
        await pause();
        assert.equal(env.doc.querySelector('.bpb-air-table tbody tr'), first, 'layout notifications must not replace the forecast and retrigger layout');
    } finally { env.close(); }
});

test('AQI labels the requested point when weather fails and restores retained weather identity on return', async () => {
    const env = setup({ fetchFn: url => Number(new URL(url).searchParams.get('latitude')) === 46.8 ? new Response('', { status: 503 }) : reply(url) });
    try {
        await settled(env, { past: false }); env.doc.querySelector('[data-period="aqi"]').click();
        await waitFor(() => env.doc.querySelectorAll('.bpb-air-table tbody tr').length > 0);
        selectLocation(env, 46.8, -121.7);
        await waitFor(() => env.doc.querySelector('#bpb-peak-weather').getAttribute('aria-busy') === 'false'
            && env.doc.querySelector('#bpb-peak-weather-air').getAttribute('aria-busy') === 'false');
        assert.equal(env.doc.querySelector('.bpb-week-location-name').textContent, '46.8000, -121.7000', 'AQI must name its own request location despite retained summit weather');
        assert.equal(new URL(env.requests.filter(request => request.url.includes('air-quality-api.')).at(-1)!.url).searchParams.get('latitude'), '46.8');
        env.doc.querySelector('[data-period="forecast"]').click();
        assert.equal(env.doc.querySelector('.bpb-week-location-name').textContent, 'At the summit', 'retained weather still names its actual source location');
        env.doc.querySelector('[data-period="aqi"]').click();
        assert.equal(env.doc.querySelector('.bpb-week-location-name').textContent, '46.8000, -121.7000');
    } finally { env.close(); }
});
