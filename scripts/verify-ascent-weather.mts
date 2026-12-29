// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/// <reference lib="dom" />
/// <reference types="chrome" />

import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertFirefoxLaunchAllowed } from './browser-launch-guard.mts';
import { writeVerificationInstallation, createBrowserFixtureServer, waitForCondition as untypedWaitForCondition, webdriverScript } from './browser-verification-fixtures.mts';
import { createResourceStack } from './resource-stack.mts';
import { prepareFirefoxSource } from './run-firefox.mts';
import { quitFirefoxDriver, stopOwnedFirefoxProcesses } from './firefox-verifier-processes.mts';
import { PEAK_WEATHER_MODELS } from '../src/weather/peak-weather-models.ts';
import { weatherFixture, weatherModelFixture } from '../test/helpers/weather-fixture.mts';
import { verifyPeakWeatherCases } from './verify-peak-weather-cases.mts';
import { verifyWeatherClouds } from './verify-weather-clouds.mts';
import { verifyWeatherTabStyles } from './verify-weather-tab-styles.mts';
import { verifyWeatherCardDrag } from './verify-weather-card-drag.mts';
import { verifyWeatherModelRefresh, verifyAscentWeatherModelMemory } from './verify-weather-model-refresh.mts';
import { verifyPeakSnowCases } from './verify-peak-snow-cases.mts';
import { snotelStations, snotelFixture } from '../test/helpers/snotel-fixture.mts';
import { snowMapDocument, snowMapDem } from './verify-snow-map-fixture.mts';
import { verifySnowMapCases } from './verify-snow-map-cases.mts';
import { verifySnotelOptions } from './verify-snotel-options.mts';
import { verifyPeakCards } from './verify-peak-cards.mts';
import { airQualityFixture } from '../test/helpers/air-quality-fixture.mts';
import { wildfireFixture } from '../test/helpers/wildfire-fixture.mts';
import { verifyWildfires } from './verify-wildfires.mts';
import { avalancheReply, verifyAvalancheLayer } from './verify-avalanche-layer.mts';
import { verifyAirQuality } from './verify-air-quality.mts';
import { verifyPeakWeatherInteractions } from './verify-peak-weather-interactions.mts';
import { verifyMapLocationCases } from './verify-map-location-cases.mts';
import { assertVerificationBrowser } from './verification-browser-identity.mts';
import { retainBrowserFailure, verificationScreenshots, type RetainBrowserFailureOptions } from './browser-verification-evidence.mts';
import { settingsSchema } from '../src/settings/settings-schema.ts';
import { createVerificationRoot } from './verification-launch.mts';
import type { Driver as FirefoxDriver } from 'selenium-webdriver/firefox.js';
import type { Locator } from 'playwright';

const waitForCondition = untypedWaitForCondition as unknown as <T>(read: () => T | Promise<T>, options: { description: string; timeoutMs?: number; intervalMs?: number; isReady?: (value: T) => unknown }) => Promise<T>;
// Browser-neutral page access: Playwright evaluates the function, WebDriver its source.
type PageFn = <T>(fn: (...args: never[]) => T, ...args: unknown[]) => Promise<Awaited<T>>;
type Field = HTMLInputElement & HTMLDetailsElement;
type Header = { name: string; value: unknown };
type Reply = { status: number; headers: Record<string, string>; body: string | Buffer; contentType?: string };
type Settings = Record<string, unknown>;
// Experimental choices live in device storage; every other case starts from the defaults.
const splitSettings = ({ developmentInstall = false, experimentalFeatures = {}, ...portable }: Settings) =>
    ({ portable, installation: { developmentInstall, experimentalFeatures } });
let installationSettled = false;
// The analyzer page's Chart.js global; only the members these probes read.
interface ChartPoint { getCenterPoint(): { x: number; y: number } }
declare const Chart: { getChart(canvas: Element): { getSortedVisibleDatasetMetas(): { data: ChartPoint[]; index: number }[]; data: { datasets: { data: { _raw: { ms: number } }[] }[] } } | undefined };
// Card-matrix helpers share one browser-neutral driver shape across both browsers.
interface OptionsDriver { evaluate: PageFn; click(selector: string): Promise<unknown>; [action: string]: unknown }

export function createBidiRequestLifecycle(maxAbortedIds = 2000) {
    let navigationEpoch = 0;
    const abortedRequests = new Set<string>();
    return {
        get epoch() { return navigationEpoch; },
        beginNavigation() {
            navigationEpoch++;
            return navigationEpoch;
        },
        captureRequest() {
            return navigationEpoch;
        },
        recordFetchError(requestId: unknown) {
            if (typeof requestId !== 'string' || !requestId) return;
            abortedRequests.add(requestId);
            if (abortedRequests.size > maxAbortedIds) {
                const oldest = abortedRequests.values().next().value;
                if (oldest !== undefined) abortedRequests.delete(oldest);
            }
        },
        shouldIgnoreProvideError(requestId: string, requestEpoch: number, error: unknown) {
            const message = (error as Error | undefined)?.message ?? String(error);
            if (!/\bno such request\b/i.test(message)) return false;
            return requestEpoch !== navigationEpoch || abortedRequests.has(requestId);
        },
    };
}

async function runWeatherVerification() {
    verificationScreenshots(); // Reject invalid evidence configuration before any browser launch.
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const firefoxMode = process.argv.includes('--firefox');
    const live = process.argv.includes('--live'); // one optional public-coordinate CORS proof
    const mapLocationMode = process.argv.includes('--map-location');
    const snowMapMode = process.argv.includes('--snow-map');
    const interactionsMode = process.argv.includes('--interactions');
    const verificationLocale = Intl.getCanonicalLocales(process.env.BPB_VERIFY_WEATHER_LOCALE || 'en-US')[0];
    const cardsPlacementMode = process.argv.includes('--cards-placement');
    const cardsMode = process.argv.includes('--cards') || cardsPlacementMode || interactionsMode;
    const wildfireMode = process.argv.includes('--wildfire');
    const avalancheMode = process.argv.includes('--avalanche');
    const airQualityMode = process.argv.includes('--air-quality');
    const cloudMode = process.argv.includes('--clouds');
    const snowMode = process.argv.includes('--snow') || snowMapMode || cardsMode;
    const unknown = process.argv.slice(2).filter(arg => !['--firefox', '--live', '--peak', '--snow', '--snow-map', '--cards', '--cards-placement', '--interactions', '--clouds', '--map-location', '--air-quality', '--wildfire', '--avalanche'].includes(arg));
    if (unknown.length || (avalancheMode && process.argv.slice(2).some(arg => !['--avalanche', '--firefox'].includes(arg))) || (wildfireMode && process.argv.slice(2).some(arg => !['--wildfire', '--firefox'].includes(arg))) || (airQualityMode && process.argv.slice(2).some(arg => !['--air-quality', '--firefox'].includes(arg))) || (snowMode && live) || (cloudMode && (snowMode || live))
    || (cardsPlacementMode && process.argv.slice(2).some(arg => !['--cards-placement', '--firefox'].includes(arg)))
    || (mapLocationMode && (snowMode || cloudMode || live))) throw new Error(`Unsupported weather verification arguments: ${process.argv.slice(2).join(' ')}`);
    const peakMode = process.argv.includes('--peak') || snowMode || cloudMode || mapLocationMode || airQualityMode || wildfireMode || avalancheMode;
    const cardId = snowMode ? 'bpb-peak-snow' : peakMode ? 'bpb-peak-weather' : 'bpb-ascent-weather';
    const resources = createResourceStack();
    let primaryError: unknown = null, summary: unknown;
    const failureEvidence: RetainBrowserFailureOptions<Locator> = { fixtureOrigin: '' };
    try {
        const temporaryRoot = await createVerificationRoot(resources, 'bpb-ascent-weather-verify-', 'weather verification profile');
        const nativeMap = snowMapMode || mapLocationMode || peakMode ? await snowMapDocument() : null;
        // Preserve the required helper option despite its incomplete JS-inferred signature.
        const fixture = await createBrowserFixtureServer({ temporaryRoot, ...(nativeMap ? { peakMapDocument: nativeMap, ...(mapLocationMode || wildfireMode || avalancheMode ? { masterMapDocument: nativeMap } : {}) } : {}) } as never);
        resources.defer('weather HTTPS fixtures', () => fixture.close());
        const origin = `https://www.peakbagger.com:${fixture.port}`;
        failureEvidence.fixtureOrigin = origin;
        const elevationEvidence: string[] = [], evidence: { host?: string; [field: string]: unknown }[] = [], snowEvidence: object[] = [], metadataEvidence: object[] = [], networkErrors: string[] = [], held: (() => void)[] = [];
        resources.defer('weather held responses', () => held.splice(0).forEach(resolve => resolve()));
        let mode = 'complete', evaluate: PageFn, evaluateTerrain: PageFn, navigate: (url: string) => Promise<unknown>, click: (selector: string) => Promise<unknown>,
            press: (key: string) => Promise<unknown>, movePointer: (x: number, y: number) => Promise<unknown>, pointerDown: (x: number, y: number) => Promise<unknown>,
            pointerUp: () => Promise<unknown>, clickPoint: (x: number, y: number, button?: string) => Promise<unknown>, screenshot: (file: string) => Promise<unknown>,
            screenshotPage: (file: string) => Promise<unknown>, resize: (width: number, height: number) => Promise<unknown>, setSettings: (values: Settings) => Promise<unknown>,
            readSettings: () => Promise<Settings>, setZoom: (zoom: number) => Promise<unknown>, readLocal: (key: string) => Promise<Record<string, unknown>>,
            writeLocal: (values: Settings) => Promise<unknown>, version: string, withOptions: <T>(run: (driver: OptionsDriver) => Promise<T>) => Promise<T>;
        const providerPattern = /^https:\/\/(?:(?:api|archive-api|historical-forecast-api|air-quality-api)\.open-meteo\.com|wcc\.sc\.egov\.usda\.gov|services3\.arcgis\.com|tiles\.mapterhorn\.com|api\.avalanche\.(?:ca|org))\//;
        const replyFor = (url: string): Reply => {
            const requested = new URL(url);
            if (/^api\.avalanche\./.test(requested.hostname)) return avalancheReply(requested.pathname.split('/').at(-1)!, mode);
            if (requested.hostname === 'services3.arcgis.com') {
                const kind = requested.pathname.includes('Interagency') ? 'perimeters' : 'incidents';
                return { status: mode === 'fire-error' || mode === 'fire-perimeter-error' && kind === 'perimeters' ? 400 : 200, headers: {}, body: JSON.stringify(wildfireFixture(kind, mode === 'fire-empty' ? 0 : 1)) };
            }
            if (requested.hostname === 'air-quality-api.open-meteo.com') return { status: mode === 'service-error' ? 503 : 200, headers: {}, body: JSON.stringify(airQualityFixture()) };
            if (requested.hostname === 'tiles.mapterhorn.com') return { status: mode === 'elevation-missing' ? 404 : mode === 'elevation-error' ? 503 : mode === 'elevation-limited' ? 429 : 200,
                body: snowMapDem, contentType: 'image/webp', headers: { 'cache-control': 'no-store', ...(mode === 'elevation-limited' ? { 'retry-after': '120' } : {}) } };
            if (requested.hostname === 'wcc.sc.egov.usda.gov') {
                const body = !snowMode || mode === 'no-stations' ? snotelStations().map(station => ({ ...station, latitude: 40, longitude: -111 })) : requested.pathname.endsWith('/stations')
                    ? mode === 'map-selection' ? Array.from({ length: 4 }, (_item, index) => ({ ...snotelStations()[0],
                        stationTriplet: `${991 + index}:WA:SNTL`, name: `Station ${index + 1}`, latitude: 46.78 + index * .01 }))
                        : snotelStations().map(station => mode === 'long-station' ? { ...station, name: `${station.name} · Experimental Mountain Snow Observation Station` } : station)
                    : snotelFixture(requested.searchParams.get('stationTriplets')!, requested.searchParams.get('duration')!, Date.now(), 49);
            type Readings = { data: { values: { value: number | null }[] }[] }[];
            if (mode === 'map-selection' && requested.pathname.endsWith('/data')) {
                (body as unknown as Readings)[0].data[0].values.forEach(reading => { if (reading.value !== null) reading.value = requested.searchParams.get('stationTriplets') === '991:WA:SNTL' ? 41 : 21; });
            }
            if (mode === 'missing' && requested.pathname.endsWith('/data')) (body as unknown as Readings)[0].data[0].values.forEach(reading => { reading.value = null; });
            return { status: mode === 'error' ? 429 : mode === 'service-error' ? 503 : 200,
                headers: mode === 'error' ? { 'retry-after': '120' } : {}, body: JSON.stringify(body) };
            }
            if (requested.pathname.startsWith('/data/')) return { status: mode === 'metadata-error' ? 503 : 200, headers: {}, body: JSON.stringify({
                last_run_initialisation_time: Math.floor(Date.now() / 1000) - (mode === 'metadata-delayed' ? 400000 : 3600),
                last_run_availability_time: Math.floor(Date.now() / 1000) - (mode === 'metadata-delayed' ? 390000 : 600), update_interval_seconds: 21600,
            }) };
            const fields = requested.searchParams.get('hourly')!.split(',');
            const startDate = requested.searchParams.get('start_date')!, endDate = requested.searchParams.get('end_date')!;
            const body = weatherFixture({ startDate, fields,
                hours: (Date.parse(endDate) - Date.parse(startDate)) / 3600_000 + 24,
                latitude: Number(requested.searchParams.get('latitude')), longitude: Number(requested.searchParams.get('longitude')), elevation: Number(requested.searchParams.get('elevation')) });
            const series = body.hourly;
            if (peakMode) series.time.forEach((_item, index) => {
                const day = Math.floor(index / 24), codes = [0, 2, 3, 61, 71, 2, 0, 45, 3], code = codes[day % codes.length];
                series.weather_code[index] = code;
                series.temperature_2m[index] = Number(series.temperature_2m[index]) + (day - 4);
                series.precipitation[index] = [61, 71].includes(code) && index % 24 >= 15 && index % 24 <= 18 ? .3 : 0;
                series.wind_speed_10m[index] = 12 + day * 3;
                series.wind_gusts_10m[index] = 20 + day * 3;
            });
            if (mode === 'cold-temperature') body.hourly.temperature_2m = body.hourly.temperature_2m.map((_item, index) => index % 2 ? -29 : -35);
            if (mode === 'temperature-alignment') body.hourly.temperature_2m = body.hourly.temperature_2m.map((_item, index) => {
                const ranges = [[-5, 1], [-8, -1], [-8, 2], [-6, -.4], [-8, 0], [-35, -29], [-1, 9], [10, 60]];
                return ranges[Math.floor(index / 24) % ranges.length][index % 24 < 12 ? 0 : 1];
            });
            if (mode === 'partial' && body.hourly.precipitation) {
                if (peakMode) body.hourly.precipitation.fill(null);
                else body.hourly.precipitation[40] = null;
            }
            if (mode === 'missing-cloud') for (const field of ['cloud_cover', 'freezing_level_height']) delete body.hourly[field];
            if (mode === 'empty') Object.entries(body.hourly).forEach(([key, values]) => { if (key !== 'time') values.fill(null); });
            const replyBody = peakMode ? weatherModelFixture(body, requested.searchParams.get('models')!.split(','), Object.fromEntries(PEAK_WEATHER_MODELS.map(model => [model.id,
                Date.parse(new Date().toISOString().slice(0, 10)) / 1000 + model.forecastDays * 86400]))) : body;
            if (mode === 'negative-precipitation') for (const [key, values] of Object.entries(replyBody.hourly)) {
                if (key === 'precipitation' || key === 'precipitation_meteofrance_arpege_world') values[45] = -0.1;
            }
            return { status: !snowMapMode && mode === 'error' ? 429 : !snowMapMode && ['service-error', 'aqi-weather-error'].includes(mode) ? 503 : 200,
                body: JSON.stringify(replyBody), headers: !snowMapMode && mode === 'error' ? { 'retry-after': '120' } : {} };
        };
        const checkRequest = (url: string, headers: Header[]) => {
            assert.ok(!headers.some(header => ['cookie', 'referer', 'authorization'].includes(header.name.toLowerCase())), 'weather request leaked credentials/referrer');
            assert.ok(!/[?&](?:aid|cid|name|gpx)=/i.test(url));
            if (/^api\.avalanche\./.test(new URL(url).hostname)) { assert.equal(new URL(url).search, '', 'forecast requests carry no location'); evidence.push({ host: new URL(url).hostname, path: new URL(url).pathname }); return; }
            if (new URL(url).hostname === 'services3.arcgis.com') { evidence.push({ host: 'services3.arcgis.com', path: new URL(url).pathname }); return; }
            if (new URL(url).hostname === 'tiles.mapterhorn.com') { elevationEvidence.push(url); return; }
            if (new URL(url).hostname === 'wcc.sc.egov.usda.gov') {
                assert.ok(!/[?&](?:latitude|longitude|pid)=/i.test(url));
                snowEvidence.push({ path: new URL(url).pathname, query: new URL(url).search }); return;
            }
            if (new URL(url).pathname.startsWith('/data/')) { metadataEvidence.push({ host: new URL(url).host, path: new URL(url).pathname, query: new URL(url).search }); return; }
            evidence.push({ host: new URL(url).host, model: new URL(url).searchParams.get('models'),
                fields: new URL(url).searchParams.get('hourly')!.split(','), origin: headers.find(header => header.name.toLowerCase() === 'origin')?.value });
        };
        if (firefoxMode) {
            const { Builder, By, Key } = await import('selenium-webdriver');
            const firefox = (await import('selenium-webdriver/firefox.js')).default;
            const prepared = await prepareFirefoxSource({ temporaryRoot } as never);
            resources.defer('weather Firefox source', () => prepared.cleanup());
            resources.defer('weather Firefox processes', () => stopOwnedFirefoxProcesses(temporaryRoot));
            const profile = path.join(temporaryRoot, 'profile'); await mkdir(profile);
            const options = new firefox.Options().addArguments('-headless', '-no-remote').setProfile(profile)
                .setPreference('network.dns.localDomains', 'www.peakbagger.com,peakbagger.com');
            options.enableBidi(); options.setAcceptInsecureCerts(true);
            if (interactionsMode) options.setPreference('intl.locale.requested', verificationLocale)
                .setPreference('intl.accept_languages', verificationLocale).setPreference('intl.regional_prefs.use_os_locales', false)
            // Intl in content uses web-exposed locales, independently of the
            // language packs installed for browser chrome (LocaleService.cpp).
                .setPreference('intl.locale.privacy.web_exposed', verificationLocale);
            if (snowMapMode || mapLocationMode) {
                options.setPreference('webgl.sanitize-unmasked-renderer', false);
                if (process.platform === 'darwin') options.setPreference('webgl.disable-angle', false);
            }
            if (process.env.FIREFOX_BIN) options.setBinary(process.env.FIREFOX_BIN);
            const service = new firefox.ServiceBuilder().addArguments('--allow-system-access', `--profile-root=${temporaryRoot}`);
            assertFirefoxLaunchAllowed();
            const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options).setFirefoxService(service).build() as FirefoxDriver;
            resources.defer('weather Firefox driver', () => quitFirefoxDriver(driver, temporaryRoot));
            failureEvidence.driver = driver;
            version = (await driver.getCapabilities()).getBrowserVersion() as string;
            const addon = await driver.installAddon(prepared.sourceDir, true);
            await driver.setContext(firefox.Context.CHROME);
            if (interactionsMode) {
            // The installed en-US application has no German UI language pack.
            // Select the formatting locale in this disposable test profile;
            // this verifies Intl/content layout, not translated browser chrome.
                await driver.executeScript('Services.locale.availableLocales = [arguments[0], "en-US"]; Services.locale.requestedLocales = [arguments[0]];', verificationLocale);
            }
            const extensionUrl = await driver.executeScript<string>('return WebExtensionPolicy.getByID(arguments[0]).getURL("options/options.html");', addon);
            await driver.setContext(firefox.Context.CONTENT);
            const bidi = await driver.getBidi();
        type BidiResult = { type: string; error?: string; message?: string; result?: { type?: string; exceptionDetails?: { text?: string }; result?: { value?: unknown } } };
        type BidiRequest = { method: string; params: object };
        interface BidiEvent { isBlocked: boolean; request: { url: string; method: string; request: string; headers: { name: string; value: { value: string } }[] } }
        const send = async (request: BidiRequest) => {
            let result: BidiResult;
            try { result = await bidi.send(request) as BidiResult; }
            catch (cause) { throw new Error(`Weather BiDi ${request.method} failed: ${(cause as Error).message}`, { cause }); }
            if (result.type === 'error') throw new Error(`${request.method}: ${result.error}: ${result.message}`);
            return result;
        };
        const bidiLifecycle = createBidiRequestLifecycle();
        if (!live) {
            await bidi.subscribe('network.beforeRequestSent');
            await bidi.subscribe('network.fetchError');
            const fetchErrorListener = (params: { request?: { request?: string } }) => {
                bidiLifecycle.recordFetchError(params.request?.request);
            };
            bidi.on('network.fetchError', fetchErrorListener);
            resources.defer('weather BiDi fetchError listener', () => bidi.off('network.fetchError', fetchErrorListener));
            const listener = (params: BidiEvent) => {
                if (!params.isBlocked) return;
                const url = params.request.url;
                if (!providerPattern.test(url)) return;
                const requestId = params.request.request;
                const requestEpoch = bidiLifecycle.captureRequest();
                void (async () => {
                    const headers = params.request.headers.map(header => ({ name: header.name, value: header.value.value }));
                    checkRequest(url, headers);
                    if (mode === 'fire-live-probe' && new URL(url).hostname === 'services3.arcgis.com') { await send({ method: 'network.continueRequest', params: { request: requestId } }); return; }
                    if (mode === 'avalanche-loading' && new URL(url).hostname.startsWith('api.avalanche.') || mode === 'fire-loading' && new URL(url).hostname === 'services3.arcgis.com' || mode === 'metadata-loading' && new URL(url).pathname.startsWith('/data/')
                        || mode === 'elevation-loading' && new URL(url).hostname === 'tiles.mapterhorn.com' || mode === 'loading' && (!snowMode || cardsMode || new URL(url).hostname === 'wcc.sc.egov.usda.gov')) await new Promise<void>(resolve => held.push(resolve));
                    const reply = replyFor(url);
                    try {
                        await send({ method: 'network.provideResponse', params: { request: requestId, statusCode: reply.status,
                            headers: [{ name: 'content-type', value: { type: 'string', value: reply.contentType || 'application/json' } }, { name: 'access-control-allow-origin', value: { type: 'string', value: '*' } }, { name: 'access-control-expose-headers', value: { type: 'string', value: 'retry-after' } }, ...Object.entries(reply.headers).map(([name, value]) => ({ name, value: { type: 'string', value } }))],
                            body: Buffer.isBuffer(reply.body) ? { type: 'base64', value: reply.body.toString('base64') } : { type: 'string', value: reply.body } } });
                    } catch (error) {
                        const message = (error as Error).message;
                        if (!bidiLifecycle.shouldIgnoreProvideError(requestId, requestEpoch, error) && /\bno such request\b/i.test(message)) {
                            await new Promise(resolve => setTimeout(resolve, 50));
                        }
                        if (bidiLifecycle.shouldIgnoreProvideError(requestId, requestEpoch, error)) return;
                        throw error;
                    }
                })().catch(error => networkErrors.push((error as Error).message));
            };
            bidi.on('network.beforeRequestSent', listener);
            resources.defer('weather BiDi listener', () => bidi.off('network.beforeRequestSent', listener));
            await send({ method: 'network.addIntercept', params: { phases: ['beforeRequestSent'], urlPatterns: [
                { type: 'pattern', protocol: 'https', hostname: 'archive-api.open-meteo.com' },
                { type: 'pattern', protocol: 'https', hostname: 'historical-forecast-api.open-meteo.com' },
                { type: 'pattern', protocol: 'https', hostname: 'api.open-meteo.com' },
                { type: 'pattern', protocol: 'https', hostname: 'air-quality-api.open-meteo.com' },
                { type: 'pattern', protocol: 'https', hostname: 'services3.arcgis.com' },
                { type: 'pattern', protocol: 'https', hostname: 'api.avalanche.ca' },
                { type: 'pattern', protocol: 'https', hostname: 'api.avalanche.org' },
                { type: 'pattern', protocol: 'https', hostname: 'wcc.sc.egov.usda.gov' },
                { type: 'pattern', protocol: 'https', hostname: 'tiles.mapterhorn.com' },
            ] } });
        } else {
            await bidi.subscribe('network.beforeRequestSent');
            const listener = (params: BidiEvent) => {
                if (/^https:\/\/(api|archive-api|historical-forecast-api|air-quality-api)\.open-meteo\.com\//.test(params.request.url) && params.request.method === 'GET') {
                    checkRequest(params.request.url, params.request.headers.map(header => ({ name: header.name, value: header.value.value })));
                }
            };
            bidi.on('network.beforeRequestSent', listener);
            resources.defer('weather live BiDi listener', () => bidi.off('network.beforeRequestSent', listener));
        }
        evaluate = (fn, ...args) => driver.executeScript(webdriverScript(fn, ...args)) as Promise<never>;
        evaluateTerrain = async (fn, ...args) => {
            await driver.switchTo().frame(await driver.findElement(By.id('bpb-terrain-frame')));
            try { return await (driver.executeScript(webdriverScript(fn, ...args)) as Promise<never>); }
            finally { await driver.switchTo().defaultContent(); }
        };
        navigate = url => {
            bidiLifecycle.beginNavigation();
            return driver.get(url);
        };
        click = async selector => {
            const target = await driver.findElement(By.css(selector));
            // Element screenshots and responsive reflows can leave a tab on
            // the viewport edge. Gate the physical click on its exposed centre
            // instead of relying on Marionette's minimum scrolling heuristic.
            await driver.executeScript('const e=arguments[0], r=e.getBoundingClientRect(); if(r.top+r.height/2<0 || r.top+r.height/2>=innerHeight) e.scrollIntoView({block:"center",inline:"nearest"});', target);
            let last: { exposed: boolean } | undefined;
            try {
                await waitForCondition(async () => {
                    last = await driver.executeScript<{ exposed: boolean }>(`const e=arguments[0], r=e.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2;
                        const hit=document.elementFromPoint(x,y); return {x,y,width:r.width,height:r.height,viewport:innerHeight,
                            hit:hit?.tagName,exposed:r.width>0&&r.height>0&&y>=0&&y<innerHeight&&(hit===e||e.contains(hit))};`, target);
                    return last!.exposed;
                }, { description: `exposed weather control ${selector}`, timeoutMs: 5000 });
            } catch (error) { throw new Error(`${(error as Error).message}; live geometry: ${JSON.stringify(last)}`); }
            await target.click();
        };
        press = key => {
            const sequence = [...key], actions = driver.actions({ async: true });
            // Actions.sendKeys releases modifiers immediately; these callers
            // pass WebElement-style chords, which need an explicit held Shift.
            if (sequence[0] === Key.SHIFT && sequence.at(-1) === Key.NULL) {
                return actions.keyDown(Key.SHIFT).sendKeys(...sequence.slice(1, -1)).keyUp(Key.SHIFT).perform();
            }
            return actions.sendKeys(key).perform();
        };
        movePointer = (x, y) => driver.actions({ async: true }).move({ origin: 'viewport' as never, x: Math.round(x), y: Math.round(y) }).perform();
        pointerDown = (x, y) => driver.actions({ async: true }).move({ origin: 'viewport' as never, x: Math.round(x), y: Math.round(y) }).press().perform();
        pointerUp = () => driver.actions({ async: true }).release().perform();
        clickPoint = (x, y, button = 'left') => driver.actions({ async: true }).move({ origin: 'viewport' as never, x: Math.round(x), y: Math.round(y) }).press(button === 'right' ? 2 : 0).release(button === 'right' ? 2 : 0).perform();
        resize = async (width, height) => send({ method: 'browsingContext.setViewport', params: { context: await driver.getWindowHandle(), viewport: { width, height } } });
        screenshot = async output => writeFile(output, await driver.findElement(By.id(cardId)).takeScreenshot(true), 'base64');
        screenshotPage = async output => writeFile(output, await driver.takeScreenshot(), 'base64');
        const weatherWindow = await driver.getWindowHandle();
        await driver.switchTo().newWindow('tab');
        const settingsWindow = await driver.getWindowHandle();
        await driver.get(extensionUrl);
        await driver.switchTo().window(weatherWindow);
        withOptions = async run => {
            const previousRect = await driver.manage().window().getRect();
            await driver.switchTo().window(settingsWindow);
            try {
                // BiDi refuses viewport emulation on privileged extension
                // pages. Resize this isolated headless window instead.
                const resizeOptions = async (width: number, height: number) => {
                    const bounds = await driver.manage().window().getRect();
                    const viewport = await evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
                    await driver.manage().window().setRect({ width: bounds.width + width - viewport.width, height: bounds.height + height - viewport.height });
                };
                return await run({ evaluate, click, resize: resizeOptions, screenshot: screenshotPage, reload: () => driver.navigate().refresh(), firefoxMode } as OptionsDriver);
            } finally {
                await driver.manage().window().setRect(previousRect);
                await driver.switchTo().window(weatherWindow);
            }
        };
        setSettings = async values => {
            await driver.switchTo().window(settingsWindow);
            try {
                const { portable, installation } = splitSettings(values);
                const outcome = await driver.executeAsyncScript(`const done=arguments[arguments.length-1], values=arguments[0], keys=arguments[1];
                    (${writeVerificationInstallation})(arguments[2]).then(() => chrome.storage.sync.get('bpbSettings')).then(saved => chrome.storage.sync.set({ bpbSettings: {
                        ...Object.fromEntries(Object.entries(saved.bpbSettings || {}).filter(([key]) => keys.includes(key))), ...values
                    } })).then(()=>done(true),error=>done(String(error)));`, portable, settingsSchema.PERSONAL_KEYS, { installation, settle: !installationSettled });
                assert.equal(outcome, true); installationSettled = true;
            } finally { await driver.switchTo().window(weatherWindow); }
        };
        readSettings = async () => {
            // Persistence polling must not hide the interaction page or
            // disturb the native keyboard target between pointer and Enter.
            const response = await send({ method: 'script.evaluate', params: {
                expression: 'chrome.storage.sync.get("bpbSettings").then(saved => JSON.stringify(saved.bpbSettings || {}))',
                target: { context: settingsWindow }, awaitPromise: true, resultOwnership: 'none',
            } });
            if (response.result?.type === 'exception') throw new Error(response.result.exceptionDetails?.text || 'settings read failed');
            return JSON.parse(response.result?.result?.value as string);
        };
        setZoom = async factor => {
            await driver.switchTo().window(settingsWindow);
            try {
                const result = await driver.executeAsyncScript<unknown>(`const done=arguments[arguments.length-1];
                    chrome.tabs.query({url:'https://www.peakbagger.com/*'}).then(async tabs=>{
                        if(tabs.length!==1) throw new Error('Snow zoom target is ambiguous');
                        await chrome.tabs.setZoom(tabs[0].id,arguments[0]);return true;
                    }).then(done,error=>done(String(error)));`, factor);
                assert.equal(result, true);
            } finally { await driver.switchTo().window(weatherWindow); }
        };
        readLocal = async key => {
            // Reading the extension realm through BiDi avoids blurring the
            // weather tab and canceling an in-progress pointer gesture.
            const response = await send({ method: 'script.evaluate', params: {
                expression: settingsSchema.PERSONAL_KEYS.includes(key)
                    ? `chrome.storage.sync.get('bpbSettings').then(saved => saved.bpbSettings?.[${JSON.stringify(key)}] ?? null)`
                    : `chrome.storage.local.get(${JSON.stringify(key)}).then(saved => saved[${JSON.stringify(key)}] ?? null)`,
                target: { context: settingsWindow }, awaitPromise: true, resultOwnership: 'none',
            } });
            if (response.result?.type === 'exception') throw new Error(response.result.exceptionDetails?.text || 'local storage read failed');
            return { [key]: response.result?.result?.value };
        };
        writeLocal = async values => {
            const portable = Object.fromEntries(Object.entries(values).filter(([key]) => settingsSchema.PERSONAL_KEYS.includes(key)));
            const local = Object.fromEntries(Object.entries(values).filter(([key]) => !settingsSchema.PERSONAL_KEYS.includes(key)));
            const response = await send({ method: 'script.evaluate', params: {
                expression: `(async () => {
                    if (Object.keys(${JSON.stringify(portable)}).length) {
                        const saved = await chrome.storage.sync.get('bpbSettings');
                        await chrome.storage.sync.set({ bpbSettings: { ...saved.bpbSettings, ...${JSON.stringify(portable)} } });
                    }
                    if (Object.keys(${JSON.stringify(local)}).length) await chrome.storage.local.set(${JSON.stringify(local)});
                    return true;
                })()`,
                target: { context: settingsWindow }, awaitPromise: true, resultOwnership: 'none',
            } });
            if (response.result?.type === 'exception') throw new Error(response.result.exceptionDetails?.text || 'local storage write failed');
        };
        } else {
        // Loaded here so the Firefox path does not need Playwright installed.
            const { launchVerificationChrome, PEAKBAGGER_HOST_RULE } = await import('./verification-launch.mts');
            const dist = path.join(root, 'dist');
            const context = await launchVerificationChrome(resources, 'weather Chrome context', temporaryRoot, {
                ...(interactionsMode ? { locale: verificationLocale } : {}),
                chromeBinary: process.env.CHROME_BIN,
                ignoreDefaultArgs: ['--enable-unsafe-swiftshader'], viewport: { width: 1440, height: 1100 },
                trustArgs: fixture.chromeTrustArgs, extension: dist, hosts: [PEAKBAGGER_HOST_RULE] });
            failureEvidence.context = context;
            version = context.browser()!.version();
            const page = await context.newPage();
            const screenshotSession = await context.newCDPSession(page);
            resources.defer('weather screenshot session', () => screenshotSession.detach());
            if (!live) await context.route(providerPattern, async route => {
                // A rejected Playwright route handler otherwise escapes the
                // verifier before its browser and temporary profile teardown.
                try {
                    checkRequest(route.request().url(), Object.entries(await route.request().allHeaders()).map(([name, value]) => ({ name, value })));
                    if (mode === 'fire-live-probe' && new URL(route.request().url()).hostname === 'services3.arcgis.com') {
                        await route.continue();
                        return;
                    }
                    if (mode === 'avalanche-loading' && new URL(route.request().url()).hostname.startsWith('api.avalanche.') || mode === 'fire-loading' && new URL(route.request().url()).hostname === 'services3.arcgis.com' || mode === 'metadata-loading' && new URL(route.request().url()).pathname.startsWith('/data/')
                    || mode === 'elevation-loading' && new URL(route.request().url()).hostname === 'tiles.mapterhorn.com' || mode === 'loading' && (!snowMode || cardsMode || new URL(route.request().url()).hostname === 'wcc.sc.egov.usda.gov')) await new Promise<void>(resolve => held.push(resolve));
                    const reply = replyFor(route.request().url());
                    await route.fulfill({ status: reply.status, body: reply.body, headers: { 'content-type': reply.contentType || 'application/json', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'retry-after', ...reply.headers } });
                } catch (error) {
                    networkErrors.push(error instanceof Error ? error.message : String(error));
                    await route.abort().catch(() => {});
                }
            });
            else page.on('request', request => {
                if (/^https:\/\/(api|archive-api|historical-forecast-api|air-quality-api)\.open-meteo\.com\//.test(request.url()) && request.method() === 'GET') {
                    void request.allHeaders().then(headers => checkRequest(request.url(), Object.entries(headers).map(([name, value]) => ({ name, value }))))
                        .catch(error => networkErrors.push((error as Error).message));
                }
            });
            page.on('pageerror', error => networkErrors.push((error as Error).message));
            const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
            withOptions = async run => {
                const options = await context.newPage();
                try {
                    await options.goto(await worker.evaluate(() => chrome.runtime.getURL('options/options.html')));
                    await options.bringToFront();
                    return await run({ evaluate: ((fn: (arg: unknown) => unknown, arg?: unknown) => options.evaluate(fn, arg)) as PageFn, click: (selector: string) => options.locator(selector).click(),
                        resize: (width: number, height: number) => options.setViewportSize({ width, height }), screenshot: (output: string) => options.screenshot({ path: output }),
                        reload: () => options.reload(), firefoxMode });
                } finally { await options.close(); await page.bringToFront(); }
            };
            evaluate = ((fn: (arg: unknown) => unknown, arg?: unknown) => page.evaluate(fn, arg)) as PageFn;
            evaluateTerrain = ((fn: (arg: unknown) => unknown, arg?: unknown) => page.frames().find(frame => /\/terrain\/terrain.html/.test(frame.url()))!.evaluate(fn, arg)) as PageFn;
            // Only the isolated headless context is affected. An install-time
            // extension tab must not leave the fixture's compositor inactive.
            navigate = async url => { await page.bringToFront(); return page.goto(url, { waitUntil: 'load' }); };
            click = selector => page.locator(selector).click(); resize = (width, height) => page.setViewportSize({ width, height });
            press = key => page.keyboard.press(key);
            movePointer = (x, y) => page.mouse.move(x, y); clickPoint = (x, y, button = 'left') => page.mouse.click(x, y, { button: button as 'left' | 'right' });
            pointerDown = async (x, y) => { await page.mouse.move(x, y); await page.mouse.down(); };
            pointerUp = () => page.mouse.up();
            screenshot = output => page.locator(`#${cardId}`).screenshot({ path: output });
            // Capture the visible compositor surface. Playwright's document-space
            // screenshot clipping can capture only the background after tab zoom.
            screenshotPage = async output => {
                const { data } = await screenshotSession.send('Page.captureScreenshot', {
                    format: 'png', fromSurface: true, captureBeyondViewport: false,
                });
                await writeFile(output, Buffer.from(data, 'base64'));
            };
            setSettings = async values => {
                const { portable, installation } = splitSettings(values);
                await worker.evaluate(writeVerificationInstallation, { installation, settle: !installationSettled });
                installationSettled = true;
                await worker.evaluate(async ({ patch, keys }) => {
                    const saved = await chrome.storage.sync.get('bpbSettings');
                    await chrome.storage.sync.set({ bpbSettings: {
                        ...Object.fromEntries(Object.entries(saved.bpbSettings || {}).filter(([key]) => keys.includes(key))), ...patch,
                    } });
                }, { patch: portable, keys: settingsSchema.PERSONAL_KEYS });
            };
            readSettings = () => worker.evaluate(async () => (await chrome.storage.sync.get('bpbSettings')).bpbSettings as Settings);
            setZoom = async factor => {
                await worker.evaluate(async value => {
                    const tabs = await chrome.tabs.query({ url: 'https://www.peakbagger.com/*' });
                    if (tabs.length !== 1) throw new Error('Snow zoom target is ambiguous');
                    await chrome.tabs.setZoom(tabs[0].id!, value);
                }, factor);
                await page.bringToFront();
            };
            // Compatibility names for verifier adapters: portable card choices now
            // live in the authoritative sync record; catalogs remain local. Reads
            // stay in the worker realm so pointer checks never blur the fixture.
            readLocal = key => worker.evaluate(async ({ key: storageKey, portable }) => portable
                ? { [storageKey]: ((await chrome.storage.sync.get('bpbSettings')).bpbSettings as Settings | undefined)?.[storageKey] }
                : chrome.storage.local.get(storageKey), { key, portable: settingsSchema.PERSONAL_KEYS.includes(key) });
            writeLocal = values => worker.evaluate(async ({ portable, local }) => {
                if (Object.keys(portable).length) {
                    const saved = await chrome.storage.sync.get('bpbSettings');
                    await chrome.storage.sync.set({ bpbSettings: { ...(saved.bpbSettings as Settings), ...portable } });
                }
                if (Object.keys(local).length) await chrome.storage.local.set(local);
            }, { portable: Object.fromEntries(Object.entries(values).filter(([key]) => settingsSchema.PERSONAL_KEYS.includes(key))),
                local: Object.fromEntries(Object.entries(values).filter(([key]) => !settingsSchema.PERSONAL_KEYS.includes(key))) });
        }
        failureEvidence.fixtureScreenshot = screenshotPage;
        const browserName = firefoxMode ? 'firefox' : 'chromium';
        console.log(`Verification browser: ${assertVerificationBrowser({ name: browserName, version, expectedName: browserName,
            expectedVersion: process.env[firefoxMode ? 'BPB_EXPECT_FIREFOX_VERSION' : 'BPB_EXPECT_CHROME_VERSION'] })}`);
        const navigatePage = navigate;
        navigate = async (url: string, { preserveModel = false } = {}) => {
        // Independent archive fixtures begin from an explicit default. The
        // persistence cases bypass this reset and verify the real saved choice.
            if (!peakMode && !preserveModel) await writeLocal({ bpbAscentWeatherModel: 'best_match' });
            return navigatePage(url);
        };
        const wait = (fn: () => unknown, description: string) => waitForCondition(() => evaluate(fn), { description, timeoutMs: 20_000 });
        const checkGpxCursor = async () => {
            const before = evidence.length;
            await resize(1440, 1100);
            await wait(() => {
                const canvas = document.querySelector<Field>('#bpb-gpx-analysis canvas')!;
                return canvas && (Chart.getChart(canvas)?.getSortedVisibleDatasetMetas()[0]?.data.length ?? 0) > 2;
            }, 'real MAIN-world Chart.js data');
            const targets = await evaluate(() => {
                const canvas = document.querySelector<Field>('#bpb-gpx-analysis canvas')!;
                canvas.scrollIntoView({ block: 'center' });
                const chart = Chart.getChart(canvas)!, meta = chart.getSortedVisibleDatasetMetas()[0], rect = canvas.getBoundingClientRect();
                return [.2, .8].map(fraction => {
                    const index = Math.floor(meta.data.length * fraction), pixel = meta.data[index].getCenterPoint();
                    return { x: rect.left + pixel.x, y: rect.top + pixel.y, time: chart.data.datasets[meta.index].data[index]._raw.ms };
                });
            });
            await movePointer(targets[0].x, targets[0].y);
            await wait(() => document.querySelector<Field>('.bpb-weather-cursor-label')?.textContent.startsWith('Hover'), 'GPX hover crosses into the isolated weather card');
            assert.equal(await evaluate(() => document.querySelector<Field>('.bpb-weather-disclosure')!.getAttribute('aria-expanded')), 'false', 'hover must not expand hourly weather');
            await movePointer(1, 1);
            await wait(() => document.querySelector<Field>('.bpb-weather-cursor-label')!.textContent === '', 'hover clears without a selection');
            await clickPoint(targets[0].x, targets[0].y);
            await movePointer(1, 1);
            await wait(() => document.querySelector<Field>('.bpb-weather-cursor-label')!.textContent.startsWith('Selected'), 'clicked GPX time survives pointer exit');
            await click('.bpb-weather-disclosure');
            assert.equal(await evaluate(() => document.querySelector<Field>('[role="tab"]')!.getAttribute('aria-selected')), 'true');
            assert.equal(await evaluate(() => document.querySelector<Field>('[role="tab"]')!.dataset.metric), 'conditions');
            await click('[data-metric="temperature"]');
            assert.equal(Number(await evaluate(() => document.querySelector<Field>('.bpb-weather-cursor')!.dataset.time)), targets[0].time);
            // The weather disclosure may scroll in WebDriver. Re-read chart geometry
            // before the next physical pointer gesture.
            const next = await evaluate(() => {
                const canvas = document.querySelector<Field>('#bpb-gpx-analysis canvas')!; canvas.scrollIntoView({ block: 'center' });
                const chart = Chart.getChart(canvas)!, meta = chart.getSortedVisibleDatasetMetas()[0], index = Math.floor(meta.data.length * .8);
                const pixel = meta.data[index].getCenterPoint(), rect = canvas.getBoundingClientRect();
                return { x: rect.left + pixel.x, y: rect.top + pixel.y, time: chart.data.datasets[meta.index].data[index]._raw.ms };
            });
            await movePointer(next.x, next.y);
            await wait(() => document.querySelector<Field>('.bpb-weather-cursor')?.dataset.mode === 'hover', 'transient weather line');
            assert.equal(Number(await evaluate(() => document.querySelector<Field>('.bpb-weather-cursor')!.dataset.time)), next.time);
            await movePointer(1, 1);
            await wait(() => document.querySelector<Field>('.bpb-weather-cursor')?.dataset.mode === 'selected', 'weather restores clicked point');
            assert.equal(Number(await evaluate(() => document.querySelector<Field>('.bpb-weather-cursor')!.dataset.time)), targets[0].time);
            const bounds = await evaluate(() => {
                const line = document.querySelector<Field>('.bpb-weather-cursor')!, svg = line.closest('svg')!;
                return { x: Number(line.getAttribute('x1')), width: Number(svg.getAttribute('viewBox')!.split(' ')[2]), time: Number(line.dataset.time) };
            });
            const dayStart = Date.parse('2024-07-12T07:00:00Z');
            assert.ok(Math.abs(bounds.x - (42 + (bounds.width - 58) * (bounds.time - dayStart) / 86400_000)) < .01, 'weather cursor uses the summit local day');
            assert.equal(evidence.length, before, 'GPX interaction makes no additional weather request');
        };
        const explorerGeometry = () => {
            const explorer = (document.getElementById('bpb-route-explorer') as Field);
            const mapColumn = explorer.querySelector<Field>('.bpb-route-explorer__map-column')!;
            const map = (document.getElementById('bpb-map-viewport') as Field);
            const frame = map.querySelector<Field>('iframe')!;
            const analysis = (document.getElementById('bpb-gpx-analysis') as Field);
            const mapRect = map.getBoundingClientRect(), frameRect = frame.getBoundingClientRect();
            const columnRect = mapColumn.getBoundingClientRect(), analysisRect = analysis.getBoundingClientRect();
            return { layout: explorer.dataset.layout, position: getComputedStyle(mapColumn).position,
                width: mapRect.width, frameContained: frameRect.bottom <= mapRect.bottom + 1,
                beside: columnRect.right <= analysisRect.left + 1,
                below: analysisRect.top >= Math.max(columnRect.bottom, frameRect.bottom) - 1 };
        };
        const checkExplorerReflow = async (output: string | undefined) => {
            await resize(1440, 1100);
            await wait(() => (document.getElementById('bpb-route-explorer') as Field | null)?.dataset.layout === 'side', 'side layout before container resize');
            const before = await evaluate(explorerGeometry);
            assert.ok(before.beside && before.frameContained, JSON.stringify(before));
            const original = await evaluate(() => {
                const host = (document.getElementById('bpb-route-explorer') as Field).parentElement!;
                return { style: host.getAttribute('style'), x: window.scrollX, y: window.scrollY };
            });
            try {
            // Change only the containing column. The map and browser keep their
            // dimensions, so neither existing map/window resize handler fires.
                await evaluate(() => {
                    const explorer = (document.getElementById('bpb-route-explorer') as Field);
                explorer.parentElement!.style.width = `${(document.getElementById('bpb-map-viewport') as Field).getBoundingClientRect().width + 350}px`;
                });
                await wait(() => (document.getElementById('bpb-route-explorer') as Field | null)?.dataset.layout === 'stacked', 'container resize clears sticky map layout');
                await evaluate(() => window.scrollBy(0, (document.getElementById('bpb-map-viewport') as Field).getBoundingClientRect().top + 200));
                const stacked = await evaluate(explorerGeometry);
                assert.ok(stacked.below && stacked.frameContained && stacked.position === 'static', JSON.stringify(stacked));
                assert.equal(stacked.width, before.width, 'container reflow does not resize the map');
                if (output) {
                    await evaluate(() => (document.getElementById('bpb-route-explorer') as Field).scrollIntoView({ block: 'start' }));
                    await screenshotPage(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-gpx-stacked.png`));
                }
            } finally {
                await evaluate((saved: { style: string | null; x: number; y: number }) => {
                    const host = (document.getElementById('bpb-route-explorer') as Field).parentElement!;
                    if (saved.style === null) host.removeAttribute('style');
                    else host.setAttribute('style', saved.style);
                    window.scrollTo(saved.x, saved.y);
                }, original);
            }
            await wait(() => (document.getElementById('bpb-route-explorer') as Field | null)?.dataset.layout === 'side', 'widening the container restores sticky side layout');
            const restored = await evaluate(explorerGeometry);
            assert.ok(restored.beside && restored.frameContained && restored.position === 'sticky', JSON.stringify(restored));
            assert.equal(restored.width, before.width);
        };
        const geometryForCard = () => {
            const card = (document.getElementById('bpb-ascent-weather') as Field), box = card.getBoundingClientRect();
            const header = card.querySelector<Field>('header')!, headingBox = header.querySelector<Field>('h2')!.getBoundingClientRect();
            const dateBox = header.querySelector<Field>('.bpb-weather-date-navigation')!.getBoundingClientRect();
            const dateStart = dateBox.top >= headingBox.bottom - 1 ? headingBox.left : headingBox.right + parseFloat(getComputedStyle(header).columnGap);
            const column = (document.getElementById('bpb-ascent-summary-column') as Field), columnBox = column.getBoundingClientRect();
            const summaryBox = column.querySelector<Field>('.bpb-ascent-table-split__summary')!.getBoundingClientRect();
            const reportBox = document.querySelector<Field>('.bpb-ascent-table-split__report')!.getBoundingClientRect();
            const stacked = getComputedStyle(document.getElementById('bpb-ascent-table-split')!).display !== 'grid';
            const overflow = [...card.querySelectorAll('*')].filter(node => {
                if (node.closest('details:not([open])') && !node.closest('summary')) return false;
                // Hour columns deliberately extend inside their clipped scroll
                // region. Check the region itself against the card, not its cells.
                if (node.parentElement?.closest('.bpb-weather-hourly-scroll')) return false;
                const bounds = node.getBoundingClientRect(); return bounds.width > 0 && !node.closest('[hidden]') && (bounds.left < box.left - 1 || bounds.right > box.right + 1);
            }).map(node => node.tagName + '.' + node.className);
            const gps = (document.getElementById('bpb-ascent-gpx-details') as Field), gpsBox = gps?.getBoundingClientRect();
            const gpsOverflow = gps ? [...gps.querySelectorAll('*')].filter(node => {
                const bounds = node.getBoundingClientRect(); return bounds.width > 0 && !node.closest('[hidden]')
                && (bounds.left < columnBox.left - 1 || bounds.right > columnBox.right + 1);
            }).map(node => node.tagName + '.' + node.className) : [];
            return { width: box.width, overflow, gpsOverflow, cardCount: document.querySelectorAll('#bpb-ascent-weather').length,
                summaryHeight: card.querySelector<Field>('.bpb-weather-hourly')!.getBoundingClientRect().top - box.top,
                metricColumns: getComputedStyle(card.querySelector<Field>('.bpb-weather-metrics')!).gridTemplateColumns.split(' ').length,
                headingFits: headingBox.height <= Math.ceil(2 * parseFloat(getComputedStyle(header.querySelector('h2')!).lineHeight)),
                dateWithHeading: Math.abs(dateBox.left - dateStart) <= 1,
                inSummaryColumn: card.parentElement === column, belowSummary: box.top >= summaryBox.bottom,
                gpsBeforeWeather: !gps || (gps.parentElement === column && gps.nextElementSibling === card && gpsBox.bottom <= box.top),
                withinColumn: box.left >= columnBox.left - 1 && box.right <= columnBox.right + 1,
                besideReport: stacked || box.left >= reportBox.right - 1,
                reportRight: reportBox.right, cardLeft: box.left,
                beforeReportEnd: stacked || box.top < reportBox.bottom };
        };
        const assertPlacement = (geometry: ReturnType<typeof geometryForCard>) => {
            assert.deepEqual(geometry.overflow, [], JSON.stringify(geometry));
            assert.deepEqual(geometry.gpsOverflow, [], JSON.stringify(geometry));
            if (geometry.width >= 150) assert.ok(geometry.headingFits, `archive title splits a word: ${JSON.stringify(geometry)}`);
            // Extreme divider positions must let text wrap, even into a taller card.
            if (geometry.width >= 300) assert.ok(geometry.summaryHeight <= ({ 1: 700, 2: 500, 4: 310 } as Record<number, number>)[geometry.metricColumns], `archive summary is too tall: ${JSON.stringify(geometry)}`);
            for (const key of ['dateWithHeading', 'inSummaryColumn', 'belowSummary', 'gpsBeforeWeather', 'withinColumn', 'besideReport'] as const) assert.equal(geometry[key], true, JSON.stringify(geometry));
            assert.equal(geometry.cardCount, 1);
        };
        if (cloudMode) {
            summary = { browser: firefoxMode ? 'firefox' : 'chromium', version, hidden: true, profile: temporaryRoot,
                ...await verifyWeatherClouds({ origin, evaluate, navigate, click, press, resize, screenshotPage, setSettings, setZoom, wait,
                    setMode: (next: string) => { mode = next; }, release: () => held.splice(0).forEach(resolve => resolve()), evidence, networkErrors, firefoxMode }) };
        } else if (mapLocationMode) {
            const output = process.env.BPB_VERIFY_WEATHER_SCREENSHOT_DIR;
            if (output) await mkdir(output, { recursive: true });
            summary = { browser: firefoxMode ? 'firefox' : 'chromium', version, hidden: true, profile: temporaryRoot,
                ...await verifyMapLocationCases({ evaluate, evaluateTerrain, navigate, click, clickPoint, press, resize, wait, setSettings, setZoom,
                    setMode: (next: string) => { mode = next; }, release: () => held.splice(0).forEach(resolve => resolve()), elevationEvidence, evidence, origin, screenshotPage, output, firefoxMode }) };
        } else if (interactionsMode) {
            summary = { browser: firefoxMode ? 'firefox' : 'chromium', version, hidden: true, profile: temporaryRoot,
                ...await verifyPeakWeatherInteractions({ origin, evaluate, navigate, click, clickPoint, movePointer, press, resize, setZoom, setSettings, wait,
                    setMode: (next: string) => { mode = next; }, heldCount: () => held.length, release: () => held.splice(0).forEach(resolve => resolve()),
                    releaseOne: () => held.shift()?.(), evidence, networkErrors, firefoxMode, screenshotPage, writeLocal, verificationLocale }) };
        } else if (cardsMode) {
            summary = { browser: firefoxMode ? 'firefox' : 'chromium', version, hidden: true, profile: temporaryRoot,
                ...await verifyPeakCards({ origin, evaluate, navigate, click, press, resize, screenshotPage, setSettings, readSettings, setZoom, wait,
                    movePointer, pointerDown, pointerUp, setMode: (next: string) => { mode = next; }, heldCount: () => held.length,
                    release: () => held.splice(0).forEach(resolve => resolve()), writeLocal, networkErrors, firefoxMode, placementOnly: cardsPlacementMode,
                    weatherRequestCount: () => evidence.filter(request => request.host === 'api.open-meteo.com').length }) };
        } else if (snowMapMode) {
            const optionsCases = await withOptions(verifySnotelOptions as unknown as (driver: OptionsDriver) => ReturnType<typeof verifySnotelOptions>);
            summary = { browser: firefoxMode ? 'firefox' : 'chromium', version, hidden: true, profile: temporaryRoot,
                optionsCases,
                ...await verifySnowMapCases({ origin, evaluate, evaluateTerrain, navigate, click, clickPoint, press, resize, screenshotPage, setSettings, setZoom, wait, writeLocal,
                    setMode: (next: string) => { mode = next; }, release: () => held.splice(0).forEach(resolve => resolve()), snowEvidence, networkErrors, firefoxMode }) };
        } else if (snowMode) {
            summary = { browser: firefoxMode ? 'firefox' : 'chromium', version, hidden: true, profile: temporaryRoot,
                ...await verifyPeakSnowCases({ origin, evaluate, navigate, click, press, movePointer, clickPoint, resize, screenshot, screenshotPage, setSettings, setZoom, wait, writeLocal,
                    setMode: (next: string) => { mode = next; }, release: () => held.splice(0).forEach(resolve => resolve()), snowEvidence, networkErrors, firefoxMode }) };
        } else if (wildfireMode) {
            summary = { browser: firefoxMode ? 'firefox' : 'chromium', version, hidden: true,
                ...await verifyWildfires({ origin, evaluate, evaluateTerrain, navigate, click, clickPoint, press, resize, setZoom, setSettings, wait, setMode: (next: string) => { mode = next; }, release: () => held.splice(0).forEach(resolve => resolve()), heldCount: () => held.length, evidence, screenshotPage, firefoxMode }) };
        } else if (avalancheMode) {
            summary = { browser: firefoxMode ? 'firefox' : 'chromium', version, hidden: true,
                ...await verifyAvalancheLayer({ origin, evaluate, navigate, click, clickPoint, press, resize, setZoom, setSettings, wait, setMode: (next: string) => { mode = next; }, release: () => held.splice(0).forEach(resolve => resolve()), heldCount: () => held.length, evidence, networkErrors, screenshotPage, firefoxMode }) };
        } else if (airQualityMode) {
            summary = { browser: firefoxMode ? 'firefox' : 'chromium', version, hidden: true,
                ...await verifyAirQuality({ origin, evaluate, navigate, click, press, resize, setZoom, setSettings, wait, setMode: (next: string) => { mode = next; }, release: () => held.splice(0).forEach(resolve => resolve()), evidence: evidence as { host: string }[], networkErrors, screenshotPage, firefoxMode }) };
        } else if (peakMode) {
            summary = { browser: firefoxMode ? 'firefox' : 'chromium', version, hidden: true, profile: temporaryRoot,
                ...await verifyPeakWeatherCases({ origin, evaluate, navigate, click, press, clickPoint, resize, screenshot, screenshotPage, setSettings, wait,
                    setMode: (next: string) => { mode = next; }, release: () => held.splice(0).forEach(resolve => resolve()), evidence, metadataEvidence, networkErrors, live, firefoxMode }) };
        } else {
            await setSettings({ theme: 'light', units: 'imperial' });
            await navigate(`${origin}/climber/ascent.aspx?aid=7654321&weather=no-gpx`);
            await resize(1440, 1100);
            await evaluate(() => (document.getElementById('bpb-ascent-weather') as Field).scrollIntoView());
            await wait(() => document.querySelector<Field>('#bpb-ascent-weather .bpb-weather-model-description')?.textContent.includes('Using Best Match'), 'weather result from the real isolated bundle');
            await wait(() => (document.getElementById('bpb-ascent-weather') as Field | null)?.getAttribute('aria-busy') === 'false', 'settled weather card');
            assert.equal(await evaluate(() => document.querySelector<HTMLSelectElement>('.bpb-weather-model select')!.options[0].value), 'best_match');
            if (live) {
                summary = { browser: firefoxMode ? 'firefox' : 'chromium', version, hidden: true, liveCors: 'passed', viewport: { width: 1440, height: 1100 }, profile: temporaryRoot };
            } else {
                const output = process.env.BPB_VERIFY_WEATHER_SCREENSHOT_DIR;
                if (output) await mkdir(output, { recursive: true });
                const archiveToggle = '#bpb-ascent-weather-heading button';
                const waitForCollapse = (collapsed: boolean) => waitForCondition(async () => (await readSettings()).ascentWeatherCollapsed === collapsed,
                    { description: `saved archive collapse = ${collapsed}` });
                const beforeCollapse = evidence.length;
                await click(archiveToggle);
                await waitForCollapse(true);
                await setZoom(2);
                await wait(() => window.innerWidth < 1000 && document.querySelector('#bpb-ascent-weather-heading button')?.getAttribute('aria-expanded') === 'false',
                    'collapsed archive at double zoom');
                assert.ok(await evaluate(() => document.querySelector('#bpb-ascent-weather-heading button')!.getBoundingClientRect().right
                    < document.querySelector('#bpb-ascent-weather .bpb-card-drag-handle')!.getBoundingClientRect().left));
                if (output) await screenshotPage(path.join(output, `${browserName}-light-archive-collapsed-zoom.png`));
                await setZoom(1);
                await wait(() => window.innerWidth >= 1400, 'restore archive zoom');
                await click(archiveToggle);
                await waitForCollapse(false);
                await wait(() => document.querySelector('.bpb-weather-result')?.getClientRects().length
                    && document.querySelector('#bpb-ascent-weather')?.getAttribute('aria-busy') === 'false', 'cached archive reopened');
                assert.equal(evidence.length, beforeCollapse, 'reopening a fresh archive does not redownload weather');
                await verifyAscentWeatherModelMemory({ evaluate, navigate, resize, wait, setSettings, readLocal, writeLocal,
                    evidence, origin, screenshotPage, output, firefoxMode } as Parameters<typeof verifyAscentWeatherModelMemory>[0]);
                await verifyWeatherCardDrag({ evaluate, navigate, click, press, resize, movePointer, pointerDown, pointerUp, wait, readLocal,
                    setSettings, origin, evidence, screenshotPage, output, firefoxMode });
                await verifyWeatherModelRefresh({ evaluate, navigate, click, resize, wait, setSettings,
                    setMode: (next: string) => { mode = next; }, release: () => held.splice(0).forEach(resolve => resolve()), evidence, origin, screenshotPage, output, firefoxMode });
                await setSettings({ theme: 'light', units: 'imperial' });
                const mixedUnits = { theme: 'light', units: 'imperial', temperatureUnits: 'metric', precipitationUnits: 'metric', windUnits: 'imperial' };
                const beforeUnitChange = evidence.length;
                await setSettings(mixedUnits);
                await wait(() => document.querySelector<Field>('[data-weather-value="temperature"]')?.textContent.includes('°C')
                && document.querySelector<Field>('[data-weather-value="precipitation"]')?.textContent.includes('mm')
                && document.querySelector<Field>('[data-weather-value="gust"]')?.textContent.includes('mph'), 'mixed weather units');
                await click('.bpb-weather-disclosure');
                await click('[data-metric="temperature"]');
                await wait(() => document.querySelector<Field>('.bpb-weather-chart')?.getAttribute('aria-label')?.includes('°C'), 'Celsius chart axis');
                await click('[data-metric="conditions"]');
                await wait(() => document.querySelector<Field>('[data-weather-row="temperature"] td')?.textContent.includes('°C')
                && document.querySelector<Field>('[data-weather-row="precipitation"] td')?.textContent.includes('mm'), 'mixed hourly weather units');
                const unitOutput = process.env.BPB_VERIFY_UNIT_SCREENSHOTS_DIR;
                if (unitOutput) {
                    await mkdir(unitOutput, { recursive: true });
                    await screenshot(path.join(unitOutput, `${firefoxMode ? 'firefox' : 'chrome'}-mixed-weather-units.png`));
                }
                await setSettings({ ...mixedUnits, temperatureUnits: 'imperial', windUnits: 'metric' });
                await wait(() => document.querySelector<Field>('[data-weather-value="temperature"]')?.textContent.includes('°F')
                && document.querySelector<Field>('[data-weather-value="gust"]')?.textContent.includes('km/h')
                && document.querySelector<Field>('[data-weather-row="precipitation"] td')?.textContent.includes('mm'), 'independent live weather unit changes');
                assert.equal(evidence.length, beforeUnitChange, 'display preferences must not refetch weather');
                for (const theme of ['light', 'dark']) {
                    await setSettings({ theme, units: theme === 'dark' ? 'metric' : 'imperial' });
                    for (const kind of ['gpx', 'no-gpx', 'no-map', 'long-report']) {
                        await navigate(`${origin}/climber/ascent.aspx?aid=7654321&weather=${kind}`);
                        await evaluate(() => (document.getElementById('bpb-ascent-weather') as Field).scrollIntoView());
                        await wait(() => document.querySelector<Field>('#bpb-ascent-weather .bpb-weather-model-description')?.textContent.includes('Using Best Match'), 'weather with and without GPX');
                        if (kind === 'gpx') {
                            await wait(() => !!document.getElementById('bpb-route-explorer'), 'complete GPX route explorer before placement check');
                            await wait(() => document.querySelectorAll('#bpb-ascent-gpx-details .bpb-map-handoff-button').length === 4, 'original provider controls above weather');
                            assert.equal(await evaluate(() => (document.getElementById('gps-track-note') as Field).parentElement!.id), 'bpb-ascent-gpx-details');
                        }
                        assert.equal(await evaluate(() => document.querySelector<Field>('#bpb-ascent-weather h2')!.textContent), 'Weather archive');
                        assert.equal(await evaluate(() => document.querySelector<Field>('.bpb-weather-attribution')!.textContent), 'Powered by Open-Meteo');
                        assert.deepEqual(await evaluate(() => [...document.querySelectorAll<HTMLElement>('.bpb-weather-day-button')].map(button => ({
                            name: button.getAttribute('aria-label'), visible: !button.hidden, enabled: button.getAttribute('aria-disabled') === 'false',
                            target: button.getBoundingClientRect().width >= 44 && button.getBoundingClientRect().height >= 44,
                        }))), [{ name: 'Previous day', visible: true, enabled: true, target: true }, { name: 'Next day', visible: true, enabled: true, target: true }]);
                        assert.deepEqual(await evaluate(() => {
                            const button = document.querySelector<Field>('.bpb-weather-disclosure')!, style = getComputedStyle(button);
                            return { label: button.firstElementChild!.textContent, expanded: button.getAttribute('aria-expanded'),
                                bordered: parseFloat(style.borderTopWidth) >= 1, height: button.getBoundingClientRect().height >= 44 };
                        }), { label: 'Show hourly weather', expanded: 'false', bordered: true, height: true });
                        if (output) await screenshot(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-${theme}-${kind}-disclosure.png`));
                        if (kind === 'gpx') {
                            await checkGpxCursor();
                            await checkExplorerReflow(output);
                        }
                        else {
                            await click('.bpb-weather-disclosure');
                            assert.equal(await evaluate(() => document.querySelector<Field>('[role="tab"]')!.dataset.metric), 'conditions');
                            assert.equal(await evaluate(() => document.querySelector<Field>('[role="tab"]')!.getAttribute('aria-selected')), 'true');
                            await click('[data-metric="temperature"]');
                        }
                        assert.equal(await evaluate(() => document.querySelector<Field>('.bpb-weather-disclosure')!.firstElementChild!.textContent), 'Hide hourly weather');
                        for (const width of [1440, 768, 375]) {
                            await resize(width, 1100);
                            await wait(() => {
                                const card = (document.getElementById('bpb-ascent-weather') as Field), svg = card.querySelector<Field>('.bpb-weather-chart')!;
                                return Math.abs(Number(svg.getAttribute('viewBox')?.split(' ')[2]) - svg.getBoundingClientRect().width) < 1;
                            }, 'responsive chart width');
                            const geometry = await evaluate(geometryForCard);
                            assertPlacement(geometry);
                            if (kind === 'gpx') assert.equal(await evaluate(() => document.querySelector<Field>('.bpb-weather-cursor')!.dataset.mode), 'selected', 'resize retains selection');
                            if (kind === 'long-report') assert.equal(geometry.beforeReportEnd, true, JSON.stringify(geometry));
                            if (output) await screenshot(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-${theme}-${kind}-${width}.png`));
                            if (kind === 'gpx' && output) {
                                await evaluate(() => (document.getElementById('bpb-ascent-gpx-details') as Field).scrollIntoView());
                                await screenshotPage(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-${theme}-gps-weather-${width}.png`));
                            }
                            const requestsBeforeConditions = evidence.length;
                            await click('[data-metric="conditions"]');
                            await verifyWeatherTabStyles(evaluate, '.bpb-weather-tabs button');
                            await wait(() => !document.querySelector<Field>('.bpb-weather-conditions')!.hidden
                        && document.querySelectorAll('.bpb-weather-conditions thead th[data-weather-time]').length === 24, 'horizontal hourly conditions');
                            assert.equal(await evaluate(() => document.querySelector<Field>('#bpb-ascent-weather .bpb-weather-chart')!.hasAttribute('hidden')), true);
                            assert.ok(await evaluate(() => !!document.querySelector('.bpb-weather-conditions [aria-label="Light snow"]')));
                            assert.deepEqual(await evaluate(() => [...document.querySelectorAll('.bpb-weather-hourly-table tbody th')].map(cell => cell.textContent)), ['Conditions', 'Temperature', 'Rain/snow', 'Wind', 'Gusts']);
                            assert.ok(await evaluate(() => {
                                const grid = document.querySelector<Field>('.bpb-weather-conditions')!;
                                return grid.scrollWidth > grid.clientWidth && grid.scrollHeight <= grid.clientHeight + 1;
                            }), 'all metric rows fit without vertical scrolling');
                            if (kind === 'gpx') {
                                const selection = await evaluate(() => {
                                    const row = document.querySelector<Field>('.bpb-weather-conditions [aria-current="time"]')!;
                                    const cursor = document.querySelector<Field>('.bpb-weather-cursor')!;
                                    return { mode: row?.dataset.mode, hour: Number(row?.dataset.weatherTime), time: Number(cursor.dataset.time) };
                                });
                                assert.equal(selection.mode, 'selected');
                                assert.equal(selection.hour, Math.floor(selection.time / 3600_000) * 3600_000);
                            }
                            assertPlacement(await evaluate(geometryForCard));
                            if (kind !== 'gpx') await evaluate(() => { document.querySelector<Field>('.bpb-weather-conditions')!.scrollLeft = 0; });
                            if (output) await screenshot(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-${theme}-${kind}-conditions-${width}.png`));
                            assert.equal(evidence.length, requestsBeforeConditions, 'the condition tab uses the same response');
                            await evaluate(() => { document.querySelector<Field>('.bpb-weather-conditions')!.scrollLeft = 320; });
                            assert.equal(await evaluate(() => getComputedStyle(document.querySelector('.bpb-weather-hourly-table tbody th')!).position), 'sticky');
                            await click('[data-metric="temperature"]');
                            await wait(() => !document.querySelector<Field>('#bpb-ascent-weather .bpb-weather-chart')!.hasAttribute('hidden'), 'return to the numeric graph');
                        }
                        if (kind === 'long-report') {
                            await resize(1440, 1100);
                            await evaluate(() => (document.getElementById('bpb-ascent-table-split') as Field).scrollIntoView());
                            if (output) await screenshotPage(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-${theme}-right-column.png`));
                        }
                        if (kind === 'no-gpx') {
                            for (const width of [1440, 375]) {
                                await resize(width, 1100);
                                await evaluate(() => document.querySelector<Field>('#bpb-ascent-weather header')!.scrollIntoView({ block: 'start' }));
                                await click('[data-metric="conditions"]');
                                const before = await evaluate(() => ({ date: document.querySelector<Field>('.bpb-weather-date')!.textContent,
                                    scroll: window.scrollY, cardTop: (document.getElementById('bpb-ascent-weather') as Field).getBoundingClientRect().top }));
                                await click('[aria-label="Previous day"]');
                                await wait(() => document.querySelector<Field>('#bpb-ascent-weather')!.getAttribute('aria-busy') === 'false'
                                && document.querySelector<Field>('.bpb-weather-date')!.textContent.includes('July 11, 2024'), 'previous archive day and readings committed');
                                assertPlacement(await evaluate(geometryForCard));
                                assert.equal(await evaluate(() => document.activeElement!.getAttribute('aria-label')), 'Previous day', 'archive navigation retains the button focus');
                                assert.equal(await evaluate(() => document.querySelector<Field>('.bpb-weather-disclosure')!.getAttribute('aria-expanded')), 'true');
                                assert.equal(await evaluate(() => document.querySelector<Field>('[data-metric="conditions"]')!.getAttribute('aria-selected')), 'true');
                                assert.equal(await evaluate(() => document.querySelector('input[type="date"]')), null);
                                const after = await evaluate(() => ({ scroll: window.scrollY, cardTop: (document.getElementById('bpb-ascent-weather') as Field).getBoundingClientRect().top }));
                                assert.ok(Math.abs(after.scroll - before.scroll) <= 1 && Math.abs(after.cardTop - before.cardTop) <= 1,
                                    `archive navigation moved the viewport: ${JSON.stringify({ before, after })}`);
                                if (output) await screenshot(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-${theme}-archive-previous-${width}.png`));
                                await evaluate(() => document.querySelector<Field>('[aria-label="Next day"]')!.focus({ preventScroll: true }));
                                await press(firefoxMode ? '\uE007' : 'Enter');
                                await wait(() => document.querySelector<Field>('#bpb-ascent-weather')!.getAttribute('aria-busy') === 'false'
                                && document.querySelector<Field>('.bpb-weather-date')!.textContent.includes('July 12, 2024'), 'next day returns to saved ascent date');
                                assert.equal(await evaluate(() => document.querySelector<Field>('.bpb-weather-date')!.textContent), before.date);
                            }
                        }
                        if (kind === 'gpx' || kind === 'long-report') {
                            // Both column extremes must fit; also exercise the narrowest
                            // desktop width immediately before the stacked layout.
                            for (const width of [1440, 681]) {
                                await resize(width, 1100);
                                await evaluate(() => (document.getElementById('bpb-ascent-table-resize-handle') as Field).dispatchEvent(new document.defaultView!.KeyboardEvent('keydown', { key: 'End' })));
                                await wait(() => {
                                    const svg = document.querySelector<Field>('#bpb-ascent-weather .bpb-weather-chart')!;
                                    return Math.abs(Number(svg.getAttribute('viewBox')?.split(' ')[2]) - svg.getBoundingClientRect().width) < 1;
                                }, 'weather chart after divider resize');
                                assertPlacement(await evaluate(geometryForCard));
                                await click('[data-metric="conditions"]');
                                assertPlacement(await evaluate(geometryForCard));
                                if (output) await screenshot(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-${theme}-${kind}-conditions-narrow-${width}.png`));
                                await click('[data-metric="temperature"]');
                            }
                            await resize(1440, 1100);
                            await evaluate(() => (document.getElementById('bpb-ascent-table-resize-handle') as Field).dispatchEvent(new document.defaultView!.KeyboardEvent('keydown', { key: 'Home' })));
                            await wait(() => {
                                const svg = document.querySelector<Field>('#bpb-ascent-weather .bpb-weather-chart')!;
                                return Math.abs(Number(svg.getAttribute('viewBox')?.split(' ')[2]) - svg.getBoundingClientRect().width) < 1;
                            }, 'weather chart after widening the summary column');
                            assertPlacement(await evaluate(geometryForCard));
                            assert.equal(await evaluate(() => {
                                const label = document.querySelector<Field>('.bpb-weather-model label')!.getBoundingClientRect();
                                const select = document.querySelector<Field>('.bpb-weather-model select')!.getBoundingClientRect();
                                return label.right <= select.left && Math.abs((label.top + label.bottom - select.top - select.bottom) / 2) <= 1;
                            }), true, 'wide archive model label and picker share a row');
                            if (output) await screenshot(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-${theme}-${kind}-wide-summary.png`));
                            await evaluate(() => (document.getElementById('bpb-ascent-table-resize-handle') as Field).dispatchEvent(new document.defaultView!.MouseEvent('dblclick')));
                        }
                    }
                }
                mode = 'cold-temperature'; await navigate(`${origin}/climber/ascent.aspx?aid=7654321&weather=no-map`);
                await wait(() => document.querySelector<Field>('.bpb-weather-model-description')!.textContent.includes('Using Best Match'), 'cold temperature fixture');
                const coldRequests = evidence.length;
                for (const theme of ['light', 'dark']) {
                    for (const [system, expected] of [['metric', '−35° / −29°C'], ['imperial', '−31° / −20°F']]) {
                        await setSettings({ theme, units: system });
                        await waitForCondition(async () => {
                            const state = await evaluate(() => ({ theme: document.documentElement.dataset.bpbTheme,
                                text: document.querySelector<Field>('[data-weather-value="temperature"]')!.textContent }));
                            return state.theme === theme && state.text === expected;
                        }, { description: 'cold temperature unit and theme update', timeoutMs: 20_000 });
                        assert.equal(await evaluate(() => document.querySelector<Field>('[data-weather-value="temperature"]')!.textContent), expected);
                        for (const width of [1440, 768, 375]) {
                            await resize(width, 1100); assertPlacement(await evaluate(geometryForCard));
                            assert.deepEqual(await evaluate(() => [...document.querySelectorAll('.bpb-weather-low, .bpb-weather-high')].map(node => {
                                const bounds = node.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(node);
                                return { wrapped: range.getClientRects().length > 1, contained: range.getBoundingClientRect().width <= bounds.width + 1 };
                            })), [{ wrapped: false, contained: true }, { wrapped: false, contained: true }]);
                            if (output) await screenshot(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-${theme}-cold-temperature-${system}-${width}.png`));
                        }
                    }
                }
                assert.equal(evidence.length, coldRequests, 'formatting and unit changes reuse the loaded cold weather');
                await click(archiveToggle);
                await waitForCollapse(true);
                mode = 'loading'; await navigate(`${origin}/climber/ascent.aspx?aid=7654321&weather=no-map`);
                await wait(() => document.querySelector('#bpb-ascent-weather-heading button')?.getAttribute('aria-expanded') === 'false',
                    'another ascent restores the collapsed archive');
                await evaluate(() => {
                    const toggle = document.querySelector<HTMLElement>('#bpb-ascent-weather-heading button')!;
                    toggle.scrollIntoView({ block: 'center', behavior: 'instant' }); toggle.focus({ preventScroll: true });
                });
                const toggleGeometry = () => {
                    const button = document.querySelector('#bpb-ascent-weather-heading button')!;
                    const { left, top, width, height } = button.getBoundingClientRect();
                    return { left, top, width, height, scroll: window.scrollY, focused: document.activeElement === button };
                };
                const collapsedBox = await evaluate(toggleGeometry);
                assert.ok(collapsedBox.height >= 44 && collapsedBox.focused);
                assert.ok(await evaluate(() => [...document.querySelectorAll('#bpb-ascent-weather-days, #bpb-ascent-weather-body')]
                    .every(node => !node.getClientRects().length)));
                if (output) await screenshotPage(path.join(output, `${browserName}-dark-archive-collapsed-375.png`));
                assert.equal(evidence.length, coldRequests, 'saved collapse avoids provider reads');
                await press(firefoxMode ? '\uE007' : 'Enter');
                await waitForCondition(() => held.length === 1, { description: 'one deferred archive request after expansion' });
                await wait(() => document.querySelector<Field>('.bpb-weather-status')!.textContent.includes('Loading'), 'visible loading feedback');
                assert.deepEqual(await evaluate(toggleGeometry), collapsedBox, 'expansion keeps the keyboard target anchored');
                // An element screenshot scrolls a tall pending card into view, moving the heading.
                if (output) await screenshotPage(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-loading.png`));
                mode = 'complete'; held.splice(0).forEach(resolve => resolve());
                await wait(() => document.querySelector<Field>('.bpb-weather-model-description')!.textContent.includes('Using Best Match'), 'loading settles');
                await waitForCollapse(false);
                assert.deepEqual(await evaluate(toggleGeometry), collapsedBox, 'archive arrival keeps the keyboard target anchored');
                assert.equal(evidence.length, coldRequests + 1);
                await evaluate(() => { const select = document.querySelector<Field>('.bpb-weather-model select')!; select.value = 'ecmwf_ifs_analysis_long_window'; select.dispatchEvent(new Event('change')); });
                await wait(() => document.querySelector<Field>('.bpb-weather-model-description')!.textContent.includes('Using IFS Assimilation'), 'explicit model without precipitation');
                assert.equal(await evaluate(() => document.querySelector<Field>('[data-weather-value="precipitation"]')!.textContent), '—');
                await click('.bpb-weather-disclosure');
                await click('[data-metric="conditions"]');
                await wait(() => document.querySelector<Field>('[role="tabpanel"]')!.textContent.includes('This model does not provide hourly conditions')
                && !!document.querySelector('.bpb-weather-conditions [data-weather-row="temperature"]'), 'model condition field limitation retains other readings');
                await click('.bpb-weather-sources summary');
                if (output) await screenshot(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-long-model.png`));
                mode = 'complete'; await navigate(`${origin}/climber/ascent.aspx?aid=7654321&weather=no-gpx`);
                await evaluate(() => (document.getElementById('bpb-ascent-weather') as Field).scrollIntoView());
                await wait(() => document.querySelector<Field>('.bpb-weather-model-description')!.textContent.includes('Using Best Match'), 'numeric keyboard fixture loaded');
                await click('.bpb-weather-disclosure'); await click('[data-metric="wind"]');
                await evaluate(() => document.querySelector<Field>('[data-metric="wind"]')!.focus());
                await press(firefoxMode ? '\uE004' : 'Tab');
                assert.equal(await evaluate(() => document.activeElement!.matches('.bpb-weather-chart-frame')), true);
                await press(firefoxMode ? '\uE011' : 'Home');
                await wait(() => document.querySelector<Field>('.bpb-weather-readout')!.textContent.includes('12:00 AM PDT'), 'first wind reading by keyboard');
                await press(firefoxMode ? '\uE010' : 'End');
                await wait(() => document.querySelector<Field>('.bpb-weather-readout')!.textContent.includes('11:00 PM PDT'), 'last wind reading by keyboard');
                await press(firefoxMode ? '\uE00C' : 'Escape');
                await wait(() => !document.querySelector('.bpb-weather-reading-cursor'), 'Escape clears weather reading');
                await press(firefoxMode ? '\uE004' : 'Tab');
                assert.equal(await evaluate(() => document.activeElement!.matches('.bpb-weather-sources summary')), true, 'numeric graph never traps Tab');
                await setSettings({ showWeather: false, units: 'metric' });
                const beforeOptOut = evidence.length;
                await navigate(`${origin}/climber/ascent.aspx?aid=7654321&weather=gpx`);
                await wait(() => document.querySelector<Field>('#bpb-ascent-weather')?.hidden, 'weather initially disabled');
                assert.equal(await evaluate(() => !!document.querySelector('#bpb-ascent-gpx-details')), false);
                assert.equal(evidence.length, beforeOptOut);
                await evaluate(() => {
                    const node = document.querySelector<Field>('#gpxlinks')!;
                    (window as unknown as { __bpbGpsOrigin?: { node: Node; parent: ParentNode | null; next: ChildNode | null } }).__bpbGpsOrigin = { node, parent: node.parentNode, next: node.nextSibling };
                });
                await setSettings({ showWeather: true, units: 'metric' });
                await wait(() => document.querySelector('#bpb-ascent-gpx-details #gpxlinks'), 'enabled weather places native GPS blocks');
                await setSettings({ showWeather: false, units: 'metric' });
                await wait(() => !document.querySelector('#bpb-ascent-gpx-details'), 'disabled weather restores native GPS blocks');
                assert.equal(await evaluate(() => {
                    const original = (window as unknown as { __bpbGpsOrigin?: { node: Node; parent: ParentNode | null; next: ChildNode | null } }).__bpbGpsOrigin!;
                    return original.node.isConnected && original.node.parentNode === original.parent && original.node.nextSibling === original.next;
                }), true);
                await evaluate(() => { delete (window as unknown as { __bpbGpsOrigin?: { node: Node; parent: ParentNode | null; next: ChildNode | null } }).__bpbGpsOrigin; });
                await setSettings({ showWeather: true, units: 'metric' });
                mode = 'partial'; await navigate(`${origin}/climber/ascent.aspx?aid=7654321&weather=no-map`);
                await evaluate(() => (document.getElementById('bpb-ascent-weather') as Field).scrollIntoView());
                await wait(() => document.querySelector<Field>('.bpb-weather-status')!.textContent.includes('Partial data'), 'partial-data label');
                mode = 'error'; await evaluate(() => { const select = document.querySelector<Field>('.bpb-weather-model select')!; select.value = 'gfs_global'; select.dispatchEvent(new Event('change')); });
                await wait(() => document.querySelector<Field>('.bpb-weather-status')!.textContent.includes('Open-Meteo request limit reached'), 'rate-limit recovery state');
                assert.ok(await evaluate(() => !document.querySelector<Field>('.bpb-weather-result')!.hidden));
                assert.equal(await evaluate(() => document.querySelector<Field>('.bpb-weather-retry')!.disabled), true);
                assert.equal(await evaluate(() => [...document.querySelectorAll('.bpb-weather-day-button')].every(button => button.getAttribute('aria-disabled') === 'true')), true);
                assert.equal(await evaluate(() => document.querySelector<Field>('.bpb-weather-status')!.dataset.kind), 'rate-limit');
                for (const width of [1440, 375]) {
                    await resize(width, 1100);
                    await evaluate(() => document.querySelector<Field>('.bpb-weather-status')!.scrollIntoView({ block: 'center' }));
                    if (output) await screenshot(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-rate-limit-${width}.png`));
                }
                const before = evidence.length;
                await navigate(`${origin}/climber/ascent.aspx?aid=7654321&weather=invalid`);
                await wait(() => document.querySelector<Field>('.bpb-weather-status')?.textContent.includes('valid ascent date'), 'invalid date explanation');
                assert.equal(evidence.length, before);
                await navigate(`${origin}/climber/ascent.aspx?aid=7654321&weather=challenge`);
                await wait(() => document.readyState === 'complete' && document.querySelector('#challenge-form'), 'loaded verification document');
                assert.equal(await evaluate(() => !!document.getElementById('bpb-ascent-weather')), false, 'verification must not mount weather');
                assert.equal(evidence.length, before, 'verification must not request weather');
                for (const width of [1440, 375]) {
                    await resize(width, 1100);
                    if (output) await screenshotPage(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-challenge-${width}.png`));
                }
                mode = 'complete';
                await navigate(`${origin}/climber/ascent.aspx?aid=7654321&weather=no-gpx`);
                await evaluate(() => (document.getElementById('bpb-ascent-weather') as Field).scrollIntoView());
                await wait(() => document.querySelector<Field>('.bpb-weather-model-description')?.textContent.includes('Using Best Match'), 'weather after verification navigation');
                assert.deepEqual(networkErrors, []);
                summary = { browser: firefoxMode ? 'firefox' : 'chromium', version, hidden: true, viewports: [375, 681, 768, 1440], themes: ['light', 'dark'], fixtures: ['archive-collapse', 'local-model-memory', 'model-refresh-layout', 'negative-temperature', 'archive-day-navigation', 'gpx-container-reflow', 'hourly-conditions', 'conditions-without-model-field', 'gpx-hover-selection-cursor', 'no-gpx', 'no-map', 'long-report', 'divider-resize', 'loading', 'long-model', 'partial', 'rate-limit', 'invalid', 'challenge-navigation'], requests: evidence, profile: temporaryRoot };
            }
        }
        assert.deepEqual(networkErrors, []);
    } catch (error) {
        primaryError = error;
        await retainBrowserFailure(failureEvidence);
    }
    await resources.dispose(primaryError as null);
    console.log(JSON.stringify({ ...(summary as object), teardown: 'passed' }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await runWeatherVerification();
}
