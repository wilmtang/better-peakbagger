#!/usr/bin/env node
/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/* global location, requestAnimationFrame */

import { createServer } from 'node:https';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

import { firefox } from 'playwright';
import type { Locator, Page } from 'playwright';
import { assertFirefoxLaunchAllowed } from './browser-launch-guard.mts';
import { installTerrainLifecycleProbe, readTerrainReadiness } from './terrain-readiness-diagnostics.mts';
import { waitForPeakPopupSnapshot } from './verify-terrain-popup.mts';
import { verifyTerrainCredits, verifyTerrainProviderRecovery, verifyTerrainVectorPending } from './verify-terrain-provider-ui.mts';

import {
    createFixtureCertificate,
    resolveFixtureFile,
    sendFixtureError,
    sendFixtureFile,
    sendFixtureNotFound,
    sendFixtureText,
    instrumentTerrainFrameHtml,
    instrumentTerrainFrameModule,
    waitForCondition,
} from './browser-verification-fixtures.mts';
import {
    closeServer,
    createResourceStack,
    listenServer,
} from './resource-stack.mts';

// Page functions serialize into fixture documents whose test seams (the frame's
// map, instrumented globals) have no declarations; the module-scoped page globals
// below are type-only and erased, so those functions still run in the page.
type PageValue = ReturnType<typeof JSON.parse>;
type RequestListener = NonNullable<Parameters<typeof createServer>[1]>;
type IncomingMessage = Parameters<RequestListener>[0];
type ServerResponse = Parameters<RequestListener>[1];
declare const document: PageValue, window: PageValue;
const viewport = { width: 1000, height: 760 };
const args = process.argv.slice(2);
if (args.some(value => value !== '--provider-ui') || args.length > 1) throw new Error('Usage: verify-firefox-terrain.mts [--provider-ui]');
const providerUiOnly = args.includes('--provider-ui');
const fixtureHost = 'www.peakbagger.com';
const TERRAIN_CAMERA_SETTLE_TIMEOUT_MS = 20_000;
const syntheticTerrariumWebp = Buffer.from(
    'UklGRoIAAABXRUJQVlA4THYAAAAv/8F/AD8gFkzyR94dhICgyHPTY/6zQwZFtW1TKqigggoqqKCC/rM/wx3R/wkI/M//A+P38h+YpefnP1DLz8t/4Fauz38gV4/Pf2DXtuc/0OvT+Y//+I/41uc/wDsv/wHdffkP4N6T/4DtvfkP0P6T/4CM/8Ef',
    'base64',
);
let providerRasterMode = 'normal';
const heldRasterResponses: { request: IncomingMessage; response: ServerResponse }[] = [], expectedBlockedTiles = new Set();
const rejectProviderRaster = (request: IncomingMessage, response: ServerResponse) => {
    expectedBlockedTiles.add(`https://${request.headers.host}${request.url}`);
    response.setHeader('Cache-Control', 'no-store');
    sendFixtureText(response, 403, 'Synthetic provider policy block');
};
// The showcase must be served over HTTPS. src/peakbagger/peakbagger-request.js
// refuses any URL whose protocol is not https: — a deliberate security property
// — and the analyzer fetches its GPX through that guard, so over http:// the
// route never loads and the 3D toggle never enables.
function createFixtureServer({ key, cert }: { key: Buffer; cert: Buffer }) {
    const server = createServer({ key, cert }, async (request, response) => {
        try {
            const url = new URL(request.url!, `https://${fixtureHost}`);
            if (url.pathname.startsWith('/scripts/showcase/terrain-tiles/')) {
                if (providerRasterMode === 'hold') { heldRasterResponses.push({ request, response }); return; }
                if (providerRasterMode === 'blocked') { rejectProviderRaster(request, response); return; }
            }
            if (url.pathname.toLowerCase() === '/async/pllbb.aspx') {
                const bounds = ['miny', 'maxy', 'minx', 'maxx'].map(name =>
                    Number(url.searchParams.get(name)));
                if (bounds.some(value => !Number.isFinite(value))) {
                    sendFixtureText(response, 400, 'bad bounds');
                    return;
                }
                const [miny, maxy, minx, maxx] = bounds;
                const latitude = (miny + maxy) / 2;
                const longitude = (minx + maxx) / 2;
                sendFixtureText(
                    response, 200,
                    `<ts><t i="58603" n="Iron Mountain" a="${latitude}" o="${longitude}" c="1" r="246"/></ts>`,
                    'text/xml; charset=utf-8');
                return;
            }

            const showcaseRoutes = {
                '/climber/ascent.aspx': '/scripts/showcase/terrain.html',
                '/peak.aspx': '/scripts/showcase/peak-map.html',
                '/map/mastermap.aspx': '/scripts/showcase/terrain-native-map.html',
            };
            let pathname = (showcaseRoutes as Record<string, string>)[url.pathname.toLowerCase()] || decodeURIComponent(url.pathname);
            if (pathname.startsWith('/scripts/showcase/terrain-tiles/')) {
                pathname = '/scripts/showcase/terrain-basemap-tile.png';
            }
            const file = await resolveFixtureFile(pathname);
            if (!file) {
                sendFixtureNotFound(response, 'not found');
                return;
            }
            await sendFixtureFile(response, file, {
                transform: (url.pathname === '/dist/terrain/terrain.html'
                    ? instrumentTerrainFrameHtml
                    : (url.pathname === '/dist/terrain/terrain-frame.js'
                        ? instrumentTerrainFrameModule
                        : null)) as never,
            });
        } catch (error) {
            sendFixtureError(response, error);
        }
    });
    return server;
}

const waitForTerrainCameraSettled = async (page: Page, label: string) => {
    try {
        await page.waitForFunction(() => {
            const map = document.getElementById('bpb-terrain-frame')?.contentWindow?.__bpbTerrainTestMap;
            return Boolean(map) && !map.isMoving();
        }, null, { timeout: TERRAIN_CAMERA_SETTLE_TIMEOUT_MS });
    } catch (error) {
        const state = await page.evaluate(() => {
            const map = document.getElementById('bpb-terrain-frame')?.contentWindow?.__bpbTerrainTestMap;
            return map ? {
                isMoving: map.isMoving(),
                isZooming: map.isZooming(),
                isRotating: map.isRotating(),
                zoom: map.getZoom(),
                bearing: map.getBearing(),
                pitch: map.getPitch(),
            } : null;
        });
        throw new Error(`Timed out waiting for Firefox terrain camera to settle after ${label}: ${JSON.stringify(state)}`, {
            cause: error,
        });
    }
};

const getExposedCanvasDragTarget = async (canvas: Locator, label: string) => {
    const box = await canvas.boundingBox();
    if (!box || box.width <= 200 || box.height <= 200) {
        throw new Error(`${label}: Firefox terrain canvas had no drag target`);
    }
    const target = await canvas.evaluate((element: PageValue) => {
        const rect = element.getBoundingClientRect();
        const candidates = [[0.25, 0.7], [0.25, 0.3], [0.4, 0.75], [0.4, 0.25]];
        for (const [xRatio, yRatio] of candidates) {
            const x = rect.left + rect.width * xRatio;
            const y = rect.top + rect.height * yRatio;
            if (rect.right - x < 170 || y - rect.top < 190 || rect.bottom - y < 110) continue;
            if (document.elementFromPoint(x, y) !== element) continue;
            return { xRatio, yRatio };
        }
        return null;
    });
    if (!target) throw new Error(`${label}: Firefox terrain canvas had no exposed drag target`);
    return {
        x: box.x + box.width * target.xRatio,
        y: box.y + box.height * target.yRatio,
    };
};

async function main() {
    const resources = createResourceStack();
    let primaryError = null;
    try {
        const certificate = (await createFixtureCertificate({ host: fixtureHost, label: 'firefox-terrain' }))!;
        resources.defer('Firefox terrain certificate', () => certificate.remove());
        const server = createFixtureServer(certificate);
        resources.defer('Firefox terrain server', () => closeServer(server));
        await listenServer(server, 0, '127.0.0.1');
        const port = (server.address() as { port: number }).port;

        assertFirefoxLaunchAllowed();
        const browser = await firefox.launch({
            headless: true,
            firefoxUserPrefs: {
                'network.dns.localDomains': fixtureHost,
                'webgl.disabled': false,
                // Firefox 155 supports ANGLE Metal on macOS. Native OpenGL
                // stalls during terrain startup on GitHub's virtual Macs.
                ...(process.platform === 'darwin' ? { 'webgl.disable-angle': false } : {}),
                // Synthetic isolated profile: report the actual adapter rather
                // than Firefox's generic "Apple M1, or similar" privacy label.
                'webgl.sanitize-unmasked-renderer': false,
            },
        });
        resources.defer('Firefox terrain browser', () => browser.close());
        // The fixture certificate is generated per run for this host only, and the
        // route handler below is the thing that keeps live origins unreachable.
        const context = await browser.newContext({ viewport, ignoreHTTPSErrors: true });
        resources.defer('Firefox terrain context', () => context.close());
        // Hold only the style response at the fetch boundary, before the frame
        // captures fetch. Raster failures still use real HTTPS responses. This
        // gives the Firefox pending-state check a deterministic release point.
        await context.addInitScript(() => {
            const nativeFetch = globalThis.fetch.bind(globalThis);
            globalThis.fetch = (input, init) => {
                if (input !== 'https://styles.maptoolkit.org/hiking.json') return nativeFetch(input, init);
                return new Promise((resolve, reject) => {
                    const abort = () => reject(init!.signal!.reason);
                    init!.signal!.addEventListener('abort', abort, { once: true });
                    ((globalThis as PageValue).__bpbHeldVectorStyles ??= []).push(() => {
                        init!.signal!.removeEventListener('abort', abort);
                        const response = new Response('{}', { headers: { 'content-type': 'application/json' } });
                        Object.defineProperty(response, 'url', { value: input }); resolve(response);
                    });
                });
            };
        });
        const page = await context.newPage();
        const startupRenderer = await page.evaluate(() => {
            const gl = document.createElement('canvas').getContext('webgl2');
            const info = gl?.getExtension('WEBGL_debug_renderer_info');
            const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER);
            gl?.getExtension('WEBGL_lose_context')?.loseContext();
            return renderer;
        });
        console.log(`Firefox ${browser.version()} startup renderer: ${startupRenderer}`);
        if (!startupRenderer || /swiftshader|software|llvmpipe/i.test(startupRenderer)) {
            throw new Error(`Firefox requires hardware WebGL: ${startupRenderer}`);
        }
        if (process.platform === 'darwin' && !/ANGLE Metal Renderer/.test(startupRenderer)) {
            throw new Error(`Firefox requires ANGLE Metal on macOS: ${startupRenderer}`);
        }
        await page.addInitScript(installTerrainLifecycleProbe);
        const errors: string[] = [];
        const requests = { terrain: 0, basemap: 0, peaks: 0 };
        page.on('pageerror', error => errors.push(String(error)));
        page.on('console', message => {
            if (expectedBlockedTiles.has(message.location().url) && /403/.test(message.text())) return;
            if (message.type() === 'error') errors.push(message.text());
        });
        page.on('request', request => {
            const url = request.url();
            if (url.startsWith('https://tiles.mapterhorn.com/')) requests.terrain += 1;
            if (url.includes('/terrain-tiles/')) requests.basemap += 1;
            if (/\/Async\/PLLBB\.aspx/i.test(url)) requests.peaks += 1;
        });
        // One handler rather than a mock plus a blanket abort: the fixture origin is
        // itself https now, so an unconditional `https://**` abort would tear down
        // the page under test. Everything not explicitly allowed still fails closed.
        const fixtureOrigin = `https://${fixtureHost}:${port}/`;
        await context.route('https://**', route => {
            const url = route.request().url();
            if (url.startsWith('https://tiles.mapterhorn.com/')) {
                return route.fulfill({
                    status: 200,
                    contentType: 'image/webp',
                    headers: {
                        'Access-Control-Allow-Origin': '*',
                        'Cache-Control': 'no-store',
                        'X-BPB-Terrain-Fixture': 'synthetic-terrarium-v1',
                    },
                    body: syntheticTerrariumWebp,
                });
            }
            if (url.startsWith(fixtureOrigin)) return route.continue();
            return route.abort();
        });
        const captureTime = Date.now() - 3 * 86400000;
        const sentinelCatalog = [1, 0].map(offset => ({ id: `scene_${offset}`, collection: 'sentinel-2-l2a',
            properties: { datetime: new Date(captureTime + offset * 86400000).toISOString(),
                platform: 'Sentinel-2B', 'sat:relative_orbit': 13, 'eo:cloud_cover': 4 },
            geometry: { type: 'Polygon', coordinates: [[[-122, 48], [-121, 48], [-121, 49], [-122, 49], [-122, 48]]] } }));
        const sentinelPixels = await page.evaluate(() => Object.fromEntries(['#315bb0', '#347d61'].map(color => {
            const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
            const painter = canvas.getContext('2d'); painter.fillStyle = color; painter.fillRect(0, 0, 256, 256);
            return [color, canvas.toDataURL().split(',')[1]];
        })));
        await page.route('https://planetarycomputer.microsoft.com/**', route => {
            const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type',
                'access-control-allow-methods': 'GET, POST, OPTIONS' };
            if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
            if (route.request().url().includes('/api/stac/')) return route.fulfill({ contentType: 'application/json',
                headers: cors, body: JSON.stringify({ features: sentinelCatalog }) });
            return route.fulfill({ contentType: 'image/png', headers: cors,
                body: Buffer.from(sentinelPixels[route.request().url().includes('scene_0') ? '#315bb0' : '#347d61'], 'base64') });
        });

        await page.goto(
            `${fixtureOrigin}climber/ascent.aspx?mode=idle&map=wide`,
            { waitUntil: 'load' },
        );
        await page.waitForFunction(() => {
            const toggle = document.getElementById('bpb-terrain-toggle');
            const nativeMap = document.querySelector('iframe[src*="MasterMap.aspx" i]');
            try {
                return Boolean(toggle && !toggle.disabled && nativeMap?.contentWindow?.mapsPlaceholder);
            } catch {
                return false;
            }
        });
        const terrainBeforeAuthorizationProbe = requests.terrain;
        const syntheticState = await page.evaluate(async () => {
            document.getElementById('bpb-terrain-toggle').click();
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return {
                issueAttempts: (globalThis as PageValue).__bpbTerrainFixtureIssueAttempts,
                frame: Boolean(document.getElementById('bpb-terrain-frame')),
            };
        });
        if (syntheticState.issueAttempts !== 0 || syntheticState.frame) {
            throw new Error(`A synthetic Firefox terrain click crossed the activation boundary: ${JSON.stringify(syntheticState)}`);
        }
        await page.evaluate(async () => {
            const frame = document.createElement('iframe');
            frame.id = 'bpb-direct-terrain-probe';
            frame.src = '/dist/terrain/terrain.html';
            document.body.append(frame);
        });
        await page.waitForFunction(() => {
            const frame = document.getElementById('bpb-direct-terrain-probe');
            frame?.contentWindow?.postMessage({
                __bpbTerrainFrame: true,
                dir: 'toFrame',
                type: 'init',
                activation: 'guessed-fixture-capability',
            }, location.origin);
            return (globalThis as PageValue).__bpbTerrainFixtureAuthorizationAttempts > 0;
        }).catch(async error => {
            const frameState = await page.evaluate(() => {
                const frame = document.getElementById('bpb-direct-terrain-probe');
                return { url: frame?.contentWindow?.location.href, ready: frame?.contentDocument?.readyState,
                    body: frame?.contentDocument?.body?.innerHTML, attempts: (globalThis as PageValue).__bpbTerrainFixtureAuthorizationAttempts };
            });
            throw new Error(`Direct-frame authorization probe failed: ${JSON.stringify({ frameState, errors: errors.slice(-8) })}`, { cause: error });
        });
        const directFrameState = await page.evaluate(() => {
            const frame = document.getElementById('bpb-direct-terrain-probe');
            const result = {
                map: Boolean(frame?.contentWindow?.__bpbTerrainTestMap),
                issueAttempts: (globalThis as PageValue).__bpbTerrainFixtureIssueAttempts,
                authorizationAttempts: (globalThis as PageValue).__bpbTerrainFixtureAuthorizationAttempts,
            };
            frame?.remove();
            return result;
        });
        if (directFrameState.map || directFrameState.issueAttempts !== 0
            || requests.terrain !== terrainBeforeAuthorizationProbe) {
            throw new Error(`Direct Firefox terrain embedding started provider work: ${JSON.stringify(directFrameState)}`);
        }

        await page.goto(
            `${fixtureOrigin}climber/ascent.aspx?mode=terrain&map=wide`,
            { waitUntil: 'load' },
        );
        await page.waitForFunction(() => document.documentElement.dataset.bpbTerrainFixtureReady === 'true');
        await page.locator('#bpb-terrain-toggle').click();
        try {
            await page.waitForFunction(() => {
                const frame = document.getElementById('bpb-terrain-frame');
                const win = frame?.contentWindow;
                const map = win?.__bpbTerrainTestMap;
                // map.loaded() includes transient dirty flags. A RAF-polled
                // probe can repeatedly run before MapLibre clears them even
                // while the visible map and all its sources are ready.
                return frame?.style.opacity === '1' && map?.isStyleLoaded() && map.areTilesLoaded()
          && map.getLayer('bpb-route') && map.getLayer('bpb-peaks-ring')
          && map.getSource('basemap')
          && frame.contentDocument.querySelector('.bpb-terrain-peak-marker');
            }, null, { timeout: 45_000 });
        } catch (error) {
            const state = await page.evaluate(readTerrainReadiness)
                .catch(probeError => ({ probeError: String(probeError) }));
            throw new Error(`Timed out waiting for Firefox terrain readiness: ${JSON.stringify({ state, requests, errors })}`, {
                cause: error,
            });
        }

        const frame = page.frameLocator('#bpb-terrain-frame');
        const rendererState = await frame.locator('canvas.maplibregl-canvas').evaluate(canvas => {
            const gl = (canvas as PageValue).getContext('webgl2') || (canvas as PageValue).getContext('webgl');
            const info = gl?.getExtension('WEBGL_debug_renderer_info');
            const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER);
            const map = (globalThis as PageValue).__bpbTerrainTestMap;
            return {
                renderer,
                zoom: map.getZoom(),
                pitch: map.getPitch(),
                canvas: { width: (canvas as PageValue).width, height: (canvas as PageValue).height },
                terrain: Boolean(map.getTerrain()),
                route: Boolean(map.getLayer('bpb-route')),
                basemap: Boolean(map.getSource('basemap')),
                peaks: Boolean(map.getLayer('bpb-peaks-ring')),
                peakMarker: Boolean(document.querySelector('.bpb-terrain-peak-marker')),
            };
        });
        if (!rendererState.renderer) throw new Error('Firefox exposed no WebGL renderer');
        if (/swiftshader|software|llvmpipe/i.test(rendererState.renderer)) {
            throw new Error(`Refusing Firefox terrain verification on software WebGL (${rendererState.renderer})`);
        }
        if (!rendererState.terrain || !rendererState.route || !rendererState.basemap
      || !rendererState.peaks || !rendererState.peakMarker
      || rendererState.canvas.width === 0 || rendererState.canvas.height === 0) {
            throw new Error(`Firefox terrain surface was incomplete: ${JSON.stringify(rendererState)}`);
        }
        await page.locator('#bpb-gpx-analysis canvas').focus();
        await verifyTerrainCredits({ evaluate: expression => page.evaluate(expression) });
        await verifyTerrainProviderRecovery({
            evaluate: expression => page.evaluate(expression),
            retryWithKeyboard: () => page.keyboard.press('s'),
            blockRaster: async () => { providerRasterMode = 'hold'; },
            releaseRaster: async status => {
                if (status === 403) await waitForCondition(() => heldRasterResponses.some(({ response }) => !response.destroyed),
                    { description: 'held provider recovery raster tiles' });
                providerRasterMode = status === 403 ? 'blocked' : 'normal';
                await Promise.all(heldRasterResponses.splice(0).filter(({ response }) => !response.destroyed)
                    .map(async ({ request, response }) => status === 403 ? rejectProviderRaster(request, response)
                        : sendFixtureFile(response, await resolveFixtureFile('/scripts/showcase/terrain-basemap-tile.png'))));
            },
        });
        await verifyTerrainVectorPending({
            evaluate: expression => page.evaluate(expression),
            waitForStyle: () => page.waitForFunction(() => document.getElementById('bpb-terrain-frame').contentWindow.__bpbHeldVectorStyles?.length > 0),
            releaseStyle: () => page.evaluate(() => document.getElementById('bpb-terrain-frame').contentWindow.__bpbHeldVectorStyles?.splice(0).forEach((release: () => void) => release())),
        });
        if (providerUiOnly) {
            if (errors.length) throw new Error(`Firefox terrain runtime errors:\n${errors.join('\n')}`);
            await resources.dispose();
            console.log(`Hidden Firefox ${browser.version()} terrain provider UI verification passed (${viewport.width}x${viewport.height}).`);
            return;
        }
        await page.keyboard.press('ArrowRight');
        await page.waitForFunction(() =>
            document.querySelector('.bpb-sun-calculator__toggle')?.disabled === false);
        const analyzerSunToggle = page.locator('.bpb-sun-calculator__toggle');
        if (await analyzerSunToggle.getAttribute('aria-expanded') !== 'true') {
            await analyzerSunToggle.click();
        }
        const analyzerSunInitial = await page.evaluate(() => {
            const calculator = document.querySelector('.bpb-sun-calculator');
            const rect = calculator?.getBoundingClientRect();
            const parentRect = calculator?.parentElement?.getBoundingClientRect();
            return {
                summary: calculator?.querySelector('.bpb-sun-calculator__summary')?.textContent || '',
                direction: calculator?.querySelector('.bpb-sun-calculator__direction')?.textContent || '',
                moon: calculator?.querySelector('.bpb-sun-calculator__moon')?.textContent || '',
                north: calculator?.querySelector('[data-azimuth="0"]')?.style.transform || '',
                sun: calculator?.querySelector('.bpb-sun-calculator__sun')?.style.transform || '',
                moonMarker: calculator?.querySelector('.bpb-sun-calculator__moon-marker')
                    ?.style.transform || '',
                insideParent: Boolean(rect && parentRect) && rect.left >= parentRect.left - 1
                    && rect.right <= parentRect.right + 1,
            };
        });
        if (!analyzerSunInitial.insideParent
            || !/Sun direction\s*\d+°/i.test(analyzerSunInitial.direction)
            || !/Moon phase/i.test(analyzerSunInitial.moon)
            || !/\d+°\s+[NSEW]{1,3}/.test(analyzerSunInitial.moon)
            || !/^rotate\(/.test(analyzerSunInitial.moonMarker)) {
            throw new Error(`Firefox Analyzer Sun and Moon calculator is clipped or incomplete: ${JSON.stringify(analyzerSunInitial)}`);
        }
        const peakMarker = frame.locator('.bpb-terrain-peak-marker').first();
        await peakMarker.waitFor({ state: 'visible', timeout: 10_000 });
        await peakMarker.click();
        const peakLink = frame.locator('.maplibregl-popup .bpb-peak-popup a');
        await peakLink.waitFor({ state: 'visible', timeout: 8_000 });
        if (!/\/peak\.aspx\?pid=58603$/.test(await peakLink.getAttribute('href') || '')) {
            throw new Error('Firefox peak marker opened the wrong popup link');
        }

        const canvas = frame.locator('canvas.maplibregl-canvas');
        let dragTarget = await getExposedCanvasDragTarget(canvas, 'Analyzer zoom');
        await page.mouse.move(dragTarget.x, dragTarget.y);
        await page.mouse.wheel(0, -360);
        await page.waitForFunction(previous => {
            const map = document.getElementById('bpb-terrain-frame')?.contentWindow?.__bpbTerrainTestMap;
            return map?.getZoom() > previous;
        }, rendererState.zoom, { timeout: 8_000 });
        await waitForTerrainCameraSettled(page, 'scroll zoom');

        const bearingBefore = await canvas.evaluate(() => (globalThis as PageValue).__bpbTerrainTestMap.getBearing());
        // Run bearing before pitch. Firefox intermittently loses a synthetic
        // horizontal secondary drag at the iframe boundary immediately after a
        // vertical one; separating the gestures by a settled camera makes each
        // postcondition own exactly one input.
        dragTarget = await getExposedCanvasDragTarget(canvas, 'Analyzer bearing');
        await page.mouse.move(dragTarget.x, dragTarget.y);
        await page.mouse.down({ button: 'right' });
        await page.mouse.move(dragTarget.x + 150, dragTarget.y, { steps: 8 });
        await page.mouse.up({ button: 'right' });
        await page.waitForFunction(previous => {
            const map = document.getElementById('bpb-terrain-frame')?.contentWindow?.__bpbTerrainTestMap;
            const delta = Math.abs((((map?.getBearing() ?? previous) - previous + 540) % 360) - 180);
            return delta > 5;
        }, bearingBefore, { timeout: 8_000 });
        const analyzerSunRotated = await page.waitForFunction(({ north, sun, moonMarker }) => {
            const calculator = document.querySelector('.bpb-sun-calculator');
            const nextNorth = calculator?.querySelector('[data-azimuth="0"]')?.style.transform || '';
            const nextSun = calculator?.querySelector('.bpb-sun-calculator__sun')?.style.transform || '';
            const nextMoonMarker = calculator?.querySelector('.bpb-sun-calculator__moon-marker')
                ?.style.transform || '';
            return nextNorth !== north && nextSun !== sun && nextMoonMarker !== moonMarker ? {
                north: nextNorth,
                sun: nextSun,
                moonMarker: nextMoonMarker,
                summary: calculator.querySelector('.bpb-sun-calculator__summary')?.textContent || '',
                direction: calculator.querySelector('.bpb-sun-calculator__direction')?.textContent || '',
                moon: calculator.querySelector('.bpb-sun-calculator__moon')?.textContent || '',
            } : false;
        }, {
            north: analyzerSunInitial.north,
            sun: analyzerSunInitial.sun,
            moonMarker: analyzerSunInitial.moonMarker,
        },
        { timeout: 8_000 }).then(handle => handle.jsonValue());
        if ((analyzerSunRotated as PageValue).summary !== (analyzerSunInitial as PageValue).summary
            || (analyzerSunRotated as PageValue).direction !== (analyzerSunInitial as PageValue).direction
            || (analyzerSunRotated as PageValue).moon !== (analyzerSunInitial as PageValue).moon) {
            throw new Error(`Firefox Analyzer bearing changed absolute Sun or Moon text: ${JSON.stringify({ analyzerSunInitial, analyzerSunRotated })}`);
        }

        await waitForTerrainCameraSettled(page, 'Analyzer bearing');
        const pitchBefore = await canvas.evaluate(() => (globalThis as PageValue).__bpbTerrainTestMap.getPitch());
        dragTarget = await getExposedCanvasDragTarget(canvas, 'Analyzer pitch');
        await page.mouse.move(dragTarget.x, dragTarget.y);
        await page.mouse.down({ button: 'right' });
        await page.mouse.move(dragTarget.x, dragTarget.y - 180, { steps: 8 });
        await page.mouse.up({ button: 'right' });
        await page.waitForFunction(previous => {
            const map = document.getElementById('bpb-terrain-frame')?.contentWindow?.__bpbTerrainTestMap;
            return Math.abs((map?.getPitch() ?? previous) - previous) > 2;
        }, pitchBefore, { timeout: 8_000 });

        // Firefox on macOS rewrites Ctrl+primary into a secondary-button gesture.
        // Exercise that production alternative separately from the normal right drag.
        await waitForTerrainCameraSettled(page, 'Analyzer pitch');
        const ctrlPitchBefore = await canvas.evaluate(() => (globalThis as PageValue).__bpbTerrainTestMap.getPitch());
        dragTarget = await getExposedCanvasDragTarget(canvas, 'Analyzer Control-drag');
        await page.keyboard.down('Control');
        await page.mouse.move(dragTarget.x, dragTarget.y);
        await page.mouse.down({ button: 'left' });
        await page.mouse.move(dragTarget.x, dragTarget.y + 100, { steps: 6 });
        await page.mouse.up({ button: 'left' });
        await page.keyboard.up('Control');
        await page.waitForFunction(previous => {
            const map = document.getElementById('bpb-terrain-frame')?.contentWindow?.__bpbTerrainTestMap;
            return Math.abs((map?.getPitch() ?? previous) - previous) > 1;
        }, ctrlPitchBefore, { timeout: 8_000 }).catch(async cause => {
            const state = await canvas.evaluate(() => {
                const map = (globalThis as PageValue).__bpbTerrainTestMap;
                return { pitch: map.getPitch(), moving: map.isMoving(), rotating: map.isRotating() };
            });
            throw new Error(`Firefox Control-drag did not change pitch: ${JSON.stringify({ before: ctrlPitchBefore, ...state })}`, { cause });
        });
        await waitForTerrainCameraSettled(page, 'Analyzer Control-drag');

        const widthBeforeResize = await canvas.evaluate((element: PageValue) => element.width);
        await page.locator('#bpb-map-resize-handle').press('Shift+ArrowLeft');
        const resized = await page.waitForFunction(previousWidth => {
            const frameElement = document.getElementById('bpb-terrain-frame');
            const win = frameElement?.contentWindow;
            const canvasElement = frameElement?.contentDocument?.querySelector('canvas.maplibregl-canvas');
            const map = win?.__bpbTerrainTestMap;
            return canvasElement?.width > 0 && canvasElement.width < previousWidth - 20
        && map?.isStyleLoaded() && map.areTilesLoaded() && map.getLayer('bpb-route') ? {
                    width: canvasElement.width,
                    height: canvasElement.height,
                    route: Boolean(map.getLayer('bpb-route')),
                } : false;
        }, widthBeforeResize, { timeout: 10_000 }).then(handle => handle.jsonValue());
        if (!(resized as PageValue).route || requests.terrain === 0 || requests.basemap === 0 || requests.peaks === 0) {
            throw new Error(`Firefox terrain fixtures were incomplete: ${JSON.stringify({ resized, requests })}`);
        }
        await waitForTerrainCameraSettled(page, 'Analyzer resize');
        await page.locator('#bpb-terrain-toggle').click();
        await page.waitForFunction(() =>
            document.getElementById('bpb-terrain-toggle')?.textContent === '3D',
        null, { timeout: 8_000 });
        await page.waitForFunction(expected => {
            const north = document.querySelector('.bpb-sun-calculator [data-azimuth="0"]');
            const direction = document.querySelector('.bpb-sun-calculator__direction');
            const moon = document.querySelector('.bpb-sun-calculator__moon');
            const moonMarker = document.querySelector('.bpb-sun-calculator__moon-marker');
            const northAngle = Number(/^rotate\((-?[\d.]+)deg\)/.exec(north?.style.transform || '')?.[1]);
            const moonAngle = Number(/^rotate\((-?[\d.]+)deg\)/
                .exec(moonMarker?.style.transform || '')?.[1]);
            const initialMoonAngle = Number(/^rotate\((-?[\d.]+)deg\)/
                .exec(expected.moonMarker)?.[1]);
            const normalizedNorth = Math.abs(((((northAngle + 180) % 360) + 360) % 360) - 180);
            const normalizedMoonDelta = Math.abs(
                (((((moonAngle - initialMoonAngle) + 180) % 360) + 360) % 360) - 180,
            );
            return Number.isFinite(northAngle) && normalizedNorth < 0.01
                && normalizedMoonDelta < 0.01
                && direction?.textContent === expected.direction
                && moon?.textContent === expected.moon;
        }, analyzerSunInitial, { timeout: 8_000 }).catch(async (error) => {
            const state = await page.evaluate(() => ({
                expanded: document.querySelector('.bpb-sun-calculator__toggle')?.getAttribute('aria-expanded'),
                north: document.querySelector('.bpb-sun-calculator [data-azimuth="0"]')?.style.transform || '',
                direction: document.querySelector('.bpb-sun-calculator__direction')?.textContent || '',
                moon: document.querySelector('.bpb-sun-calculator__moon')?.textContent || '',
                moonMarker: document.querySelector('.bpb-sun-calculator__moon-marker')
                    ?.style.transform || '',
            }));
            throw new Error(`Firefox Analyzer Sun and Moon compass did not reset in 2D: ${JSON.stringify(state)}`, {
                cause: error,
            });
        });

        await page.goto(`${fixtureOrigin}peak.aspx?pid=2829`, { waitUntil: 'load' });
        await page.waitForFunction(() => {
            const toggle = document.getElementById('bpb-terrain-toggle');
            return Boolean(toggle && !toggle.disabled && document.querySelector('.bpb-sun-calculator'));
        });
        await page.locator('#bpb-terrain-toggle').click();
        await page.waitForFunction(() => {
            const terrainFrame = document.getElementById('bpb-terrain-frame');
            const map = terrainFrame?.contentWindow?.__bpbTerrainTestMap;
            return terrainFrame?.style.opacity === '1' && map?.isStyleLoaded() && map.areTilesLoaded();
        }, null, { timeout: 45_000 });
        const peakNameOutput = process.env.BPB_VERIFY_PEAK_NAME_SCREENSHOT_DIR;
        if (peakNameOutput) await mkdir(peakNameOutput, { recursive: true });
        for (const width of [1000, 375]) for (const theme of ['light', 'dark']) {
            await page.setViewportSize({ width, height: 760 });
            await page.evaluate(nextTheme => {
                document.getElementById('bpb-map-viewport').scrollIntoView({ block: 'start' });
                window.postMessage({ __bpbTerrain: true, dir: 'toCS', type: 'update', theme: nextTheme }, location.origin);
            }, theme);
            await page.waitForFunction(nextTheme => {
                const terrainFrame = document.getElementById('bpb-terrain-frame'), map = terrainFrame?.contentWindow?.__bpbTerrainTestMap;
                return terrainFrame?.contentDocument?.getElementById('bpb-terrain-map')?.dataset.theme === nextTheme
                    && map.loaded() && !map.isMoving() && map.getCanvas().clientWidth === terrainFrame.clientWidth;
            }, theme);
            const peakFrame = page.frameLocator('#bpb-terrain-frame');
            let captured = false;
            for (let attempt = 0; attempt < 5 && !captured; attempt++) {
                await peakFrame.locator('.bpb-terrain-peak-marker[aria-label="Mount Shuksan"]').evaluate(node => {
                    window.__bpbPeakNameMarker = node;
                });
                // Synthetic neighboring dots can overlap at narrow widths.
                // Exercise the marker's native keyboard activation directly;
                // pointer hit-testing is covered by the Chrome popup matrix.
                await peakFrame.locator('.bpb-terrain-peak-marker[aria-label="Mount Shuksan"]').focus();
                await page.keyboard.press('Enter');
                const state = await waitForPeakPopupSnapshot(page);
                if (state.replaced) continue;
                assert.equal(state.name, 'Mount Shuksan');
                assert.match(state.href, /\/peak\.aspx\?pid=2829$/);
                if (peakNameOutput) await page.screenshot({ path: `${peakNameOutput}/firefox-peak-name-${theme}-${width}.png` });
                const finalState = await peakFrame.locator('body').evaluate(() => ({ replaced: !window.__bpbPeakNameMarker.isConnected,
                    name: document.querySelector('.bpb-peak-popup a')?.textContent }));
                if (finalState.replaced) continue;
                assert.equal(finalState.name, 'Mount Shuksan', 'popup vanished without a marker refresh');
                captured = true;
                await peakFrame.locator('body').evaluate(() => document.querySelector('.maplibregl-popup-close-button')?.click());
            }
            assert.equal(captured, true, `Peak popup never settled after marker reconciliation: ${theme}/${width}`);
        }
        await page.setViewportSize(viewport);
        const peakSunToggle = page.locator('.bpb-sun-calculator__toggle');
        if (await peakSunToggle.getAttribute('aria-expanded') !== 'true') {
            await peakSunToggle.click();
        }
        const peakSunInitial = await page.evaluate(() => {
            const calculator = document.querySelector('.bpb-sun-calculator');
            return {
                summary: calculator?.querySelector('.bpb-sun-calculator__summary')?.textContent || '',
                direction: calculator?.querySelector('.bpb-sun-calculator__direction')?.textContent || '',
                moon: calculator?.querySelector('.bpb-sun-calculator__moon')?.textContent || '',
                north: calculator?.querySelector('[data-azimuth="0"]')?.style.transform || '',
                sun: calculator?.querySelector('.bpb-sun-calculator__sun')?.style.transform || '',
                moonMarker: calculator?.querySelector('.bpb-sun-calculator__moon-marker')
                    ?.style.transform || '',
            };
        });
        const peakCanvas = page.frameLocator('#bpb-terrain-frame').locator('canvas.maplibregl-canvas');
        await waitForTerrainCameraSettled(page, 'Peak startup');
        const peakBearingBefore = await peakCanvas.evaluate(() => (globalThis as PageValue).__bpbTerrainTestMap.getBearing());
        const peakDragTarget = await getExposedCanvasDragTarget(peakCanvas, 'Peak bearing');
        await page.mouse.move(peakDragTarget.x, peakDragTarget.y);
        await page.mouse.down({ button: 'right' });
        await page.mouse.move(peakDragTarget.x + 150, peakDragTarget.y, { steps: 8 });
        await page.mouse.up({ button: 'right' });
        await page.waitForFunction(previous => {
            const map = document.getElementById('bpb-terrain-frame')?.contentWindow?.__bpbTerrainTestMap;
            const delta = Math.abs((((map?.getBearing() ?? previous) - previous + 540) % 360) - 180);
            return delta > 5;
        }, peakBearingBefore, { timeout: 8_000 });
        const peakSunRotated = await page.waitForFunction(({ north, sun, moonMarker }) => {
            const calculator = document.querySelector('.bpb-sun-calculator');
            const nextNorth = calculator?.querySelector('[data-azimuth="0"]')?.style.transform || '';
            const nextSun = calculator?.querySelector('.bpb-sun-calculator__sun')?.style.transform || '';
            const nextMoonMarker = calculator?.querySelector('.bpb-sun-calculator__moon-marker')
                ?.style.transform || '';
            return nextNorth !== north && nextSun !== sun && nextMoonMarker !== moonMarker ? {
                summary: calculator.querySelector('.bpb-sun-calculator__summary')?.textContent || '',
                direction: calculator.querySelector('.bpb-sun-calculator__direction')?.textContent || '',
                moon: calculator.querySelector('.bpb-sun-calculator__moon')?.textContent || '',
            } : false;
        }, {
            north: peakSunInitial.north,
            sun: peakSunInitial.sun,
            moonMarker: peakSunInitial.moonMarker,
        },
        { timeout: 8_000 }).then(handle => handle.jsonValue());
        if ((peakSunRotated as PageValue).summary !== (peakSunInitial as PageValue).summary
            || (peakSunRotated as PageValue).direction !== (peakSunInitial as PageValue).direction
            || (peakSunRotated as PageValue).moon !== (peakSunInitial as PageValue).moon) {
            throw new Error(`Firefox Peak bearing changed absolute Sun or Moon text: ${JSON.stringify({ peakSunInitial, peakSunRotated })}`);
        }
        await waitForTerrainCameraSettled(page, 'Peak bearing');
        await page.locator('#bpb-terrain-toggle').click();
        await page.waitForFunction(() =>
            document.getElementById('bpb-terrain-toggle')?.textContent === '3D',
        null, { timeout: 8_000 });
        await page.waitForFunction(expected => {
            const north = document.querySelector('.bpb-sun-calculator [data-azimuth="0"]');
            const direction = document.querySelector('.bpb-sun-calculator__direction');
            const moon = document.querySelector('.bpb-sun-calculator__moon');
            const moonMarker = document.querySelector('.bpb-sun-calculator__moon-marker');
            const northAngle = Number(/^rotate\((-?[\d.]+)deg\)/.exec(north?.style.transform || '')?.[1]);
            const moonAngle = Number(/^rotate\((-?[\d.]+)deg\)/
                .exec(moonMarker?.style.transform || '')?.[1]);
            const initialMoonAngle = Number(/^rotate\((-?[\d.]+)deg\)/
                .exec(expected.moonMarker)?.[1]);
            const normalizedNorth = Math.abs(((((northAngle + 180) % 360) + 360) % 360) - 180);
            const normalizedMoonDelta = Math.abs(
                (((((moonAngle - initialMoonAngle) + 180) % 360) + 360) % 360) - 180,
            );
            return Number.isFinite(northAngle) && normalizedNorth < 0.01
                && normalizedMoonDelta < 0.01
                && direction?.textContent === expected.direction
                && moon?.textContent === expected.moon;
        }, peakSunInitial, { timeout: 8_000 }).catch(async (error) => {
            const state = await page.evaluate(() => ({
                expanded: document.querySelector('.bpb-sun-calculator__toggle')?.getAttribute('aria-expanded'),
                north: document.querySelector('.bpb-sun-calculator [data-azimuth="0"]')?.style.transform || '',
                direction: document.querySelector('.bpb-sun-calculator__direction')?.textContent || '',
                moon: document.querySelector('.bpb-sun-calculator__moon')?.textContent || '',
                moonMarker: document.querySelector('.bpb-sun-calculator__moon-marker')
                    ?.style.transform || '',
            }));
            throw new Error(`Firefox Peak Sun and Moon compass did not reset in 2D: ${JSON.stringify(state)}`, {
                cause: error,
            });
        });
        await page.goto(`${fixtureOrigin}climber/ascent.aspx?mode=idle&map=wide`);
        await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')?.disabled === false);
        const toggle = page.locator('#bpb-terrain-toggle');
        await toggle.click();
        const sentinelFrame = page.frameLocator('#bpb-terrain-frame');
        await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle')?.getAttribute('aria-pressed') === 'true');
        await page.locator('.bpb-layers-trigger').click().catch(async error => {
            const state = await page.evaluate(() => ({ scroll: window.scrollY,
                menu: document.querySelector('.bpb-map-layers')?.outerHTML.slice(0, 500),
                frame: document.getElementById('bpb-terrain-frame')?.getBoundingClientRect().toJSON(),
                toggle: document.getElementById('bpb-terrain-toggle')?.outerHTML }));
            throw new Error(`Firefox terrain overlays unavailable: ${JSON.stringify(state)}`, { cause: error });
        });
        await page.locator('[data-layer="sentinel"] input').check();
        const sentinelDetails = page.locator('[data-layer="sentinel"] .bpb-layers-disclosure');
        if (await sentinelDetails.getAttribute('aria-expanded') !== 'true') await sentinelDetails.click();
        const capturePicker = page.locator('[aria-label="Sentinel-2 capture"]');
        await page.waitForFunction(() => document.querySelector('[aria-label="Sentinel-2 capture"]').options.length > 1);
        const dateKey = await capturePicker.locator('option').nth(1).getAttribute('value');
        const settle = async (value: string | null) => {
            await page.waitForFunction(expected => {
                const map = document.getElementById('bpb-terrain-frame').contentWindow.__bpbTerrainTestMap;
                const ids = Object.keys(map.getStyle().sources).filter(id => id.startsWith('bpb-overlay-sentinel-'));
                return document.querySelector('[aria-label="Sentinel-2 capture"]').value === expected
                    && ids.length === 1 && ids.every(id => map.isSourceLoaded(id)) && !map.isMoving();
            }, value);
        };
        await settle('latest');await capturePicker.selectOption(dateKey);await settle(dateKey);
        await toggle.click();await page.waitForFunction(() => document.getElementById('bpb-terrain-toggle').getAttribute('aria-pressed') === 'false');
        await toggle.click();await settle(dateKey);
        assert.equal(await page.locator('.bpb-layers-panel').isVisible(),true,'renderer changes preserve the expanded Layers menu');
        await capturePicker.selectOption('latest');await settle('latest');
        const output = process.env.BPB_VERIFY_FIREFOX_SENTINEL_SCREENSHOT_DIR;
        if(output)await mkdir(output,{recursive:true});
        for(const [width,theme] of [[1000,'light'],[1000,'dark'],[375,'light'],[375,'dark']] as const){
            await page.setViewportSize({width,height:760});await settle('latest');
            await page.evaluate(nextTheme => {document.documentElement.dataset.bpbTheme=nextTheme;const win=document.getElementById('bpb-terrain-frame').contentWindow;const map=win.__bpbTerrainTestMap;const sourceId=Object.keys(map.getStyle().sources).find(id=>id.startsWith('bpb-overlay-sentinel-'));map.fire('error',{sourceId,error:Object.assign(new Error('fixture tile limit'),{status:429,retryAt:Date.now()+60000})});},theme);
            await page.waitForFunction(()=>document.querySelector('[data-layer="sentinel"]').dataset.status==='error');
            const geometry=await page.locator('.bpb-layers-panel').evaluate(element=>{const r=element.getBoundingClientRect();return{width:r.width,right:r.right,viewport:window.innerWidth};});
            assert.ok(geometry.width<=233&&geometry.right<=geometry.viewport,JSON.stringify(geometry));
            if(output)await page.locator('.bpb-map-layers').screenshot({path:`${output}/sentinel-${width}-${theme}.png`});
        }
        assert.equal(await sentinelFrame.locator('.bpb-sentinel').count(),0);
        assert.equal(await sentinelFrame.locator('.bpb-terrain-picker').count(),1);
        if (errors.length) throw new Error(`Firefox terrain runtime errors:\n${errors.join('\n')}`);

        console.log('Firefox terrain verification passed:');
        console.log(`  - Firefox ${browser.version()}, hidden/headless ${viewport.width}x${viewport.height}`);
        console.log(`  - renderer: ${rendererState.renderer}`);
        console.log('  - synthetic activation and direct-frame authorization negatives passed');
        console.log('  - terrain/basemap/route/peaks rendered; scroll zoom, right-drag tilt, bearing sync, Ctrl-drag, and resize passed');
        console.log('  - Analyzer and Peak Sun and Moon compasses followed accepted 3D bearing, kept absolute text fixed, and reset in 2D');
        console.log('  - split Key Col legend preserved the exact summit name in light/dark 1000/375px hardware-rendered popups');
        console.log('  - shared-menu Sentinel choices survived suspend/resume; loaded MapLibre sources and light/dark warning geometry passed');
        console.log(`  - resized canvas ${(resized as PageValue).width}x${(resized as PageValue).height}; native focus/window placement was not tested`);
    } catch (error) {
        primaryError = error;
    }
    await resources.dispose(primaryError as never);
}

main().catch(error => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
});
