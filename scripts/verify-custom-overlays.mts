/// <reference lib="dom" />
/// <reference types="chrome" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/* global document, window, chrome, scrollY, innerWidth, getComputedStyle, location, requestAnimationFrame */
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { Locator, Page } from 'playwright';
import { fromGeojsonVt } from '@maplibre/vt-pbf';
import type { Driver as FirefoxDriver } from 'selenium-webdriver/firefox.js';
import { assertFirefoxLaunchAllowed } from './browser-launch-guard.mts';
import { createBrowserFixtureServer, createFixtureCertificate, waitForCondition, patchVerificationSettings } from './browser-verification-fixtures.mts';
import { createVerificationRoot, launchVerificationChrome, PEAKBAGGER_HOST_RULE } from './verification-launch.mts';
import { createResourceStack, listenServer, closeServer } from './resource-stack.mts';
import { snowMapDocument, snowMapDem } from './verify-snow-map-fixture.mts';
import { prepareFirefoxSource } from './run-firefox.mts';
import { quitFirefoxDriver, stopOwnedFirefoxProcesses } from './firefox-verifier-processes.mts';
import { verifyCustomEditor, verifyCustomHelp, readEditorFit } from './custom-overlay-editor-verification.mts';
import { setFirefoxContentViewport } from './firefox-content-viewport.mts';
import { SLOPE_HOSTS, verifySlopeSourceSwitch } from './slope-source-verification.mts';
import { verifyMapStats } from './map-stats-verification.mts';
import { slopePng, steepTerrain } from '../test/helpers/slope-png.mts';
import { readCustomLayerNavigation, assertCustomLayerNavigation } from './verify-settings-navigation.mts';

interface PageMap { _layers: Record<string, { options?: { pane?: string }; _tiles?: Record<string, { el: HTMLCanvasElement }> }>;
    getPane(name: string): { children: Iterable<HTMLElement>; lastElementChild: HTMLElement }; getContainer(): HTMLElement; invalidateSize(): void; remove(): void; }
declare global {
    interface Window {
        mapsPlaceholder: PageMap;
        extraCustomMap: PageMap;
        L?: {
            map(element: HTMLElement): { setView(center: [number, number], zoom: number): PageMap };
            Map?: { addInitHook?(hook: (this: { on(type: 'unload', listener: () => void): unknown }) => void): unknown };
        };
        releaseLayerOrder(): void;
        releaseLayerRemove(): void;
    }
}
type MutableRuntime = { sendMessage: (...args: unknown[]) => Promise<unknown> };
interface BidiConnection { send(request: BidiRequest): Promise<{ type: string; message?: string }>; subscribe(event: string): Promise<unknown>;
    on(event: string, listener: (event: BidiRequestEvent) => void): void; off(event: string, listener: (event: BidiRequestEvent) => void): void; }
interface BidiRequest { method: string; params: Record<string, unknown> }
interface BidiRequestEvent { isBlocked: boolean; request: { url: string; request: string } }
interface FirefoxVerification { temporaryRoot: string; origin: string; providerOrigin: string; setPng(value: Buffer): void; deny(value: boolean): void;
    requests: string[]; origins: Set<string | undefined>; holdSource(value: boolean, fail?: boolean): void; pendingSource(): boolean; }

// These helpers' JS-inferred signatures reflect their default values, not their contracts.
const waitFor = waitForCondition as <T>(read: () => T | Promise<T>, options: { description: string; timeoutMs?: number; isReady?: (value: T) => boolean }) => Promise<T>;
const createCertificate = createFixtureCertificate as unknown as (options: { directory: string }) => Promise<{ key: string; cert: string; chromeTrustArgs: string[]; remove(): Promise<void> }>;
const RECT_KEYS = ['x', 'y', 'width', 'height'] as const;
const box = async (locator: Locator) => { const rect = await locator.boundingBox(); assert.ok(rect, 'expected a rendered element'); return rect; };

const selections = process.argv.slice(2), firefoxMode = selections.includes('--firefox'), loadingOnly = selections.includes('--loading-only');
assert.ok(new Set(selections).size === selections.length && selections.every(value => ['--firefox', '--loading-only'].includes(value)), 'Usage: node scripts/verify-custom-overlays.mts [--firefox] [--loading-only]');
const resources = createResourceStack(); let failure: unknown, failurePage: Page | undefined, diagnostics: (() => Record<string, unknown>) | undefined;
try {
    const temporaryRoot = await createVerificationRoot(resources, 'bpb-custom-verify-', 'custom temporary profile');
    const nativeHtml = (await snowMapDocument()).replace('</script></body>', "mapsPlaceholder.eachLayer(layer=>{if(layer instanceof L.Polyline && !(layer instanceof L.Polygon))layer.on('mouseover',()=>{}).on('click',()=>{}).bindPopup('Native route');});</script></body>");
    // Preserve the required helper option despite its incomplete JS-inferred signature.
    const fixtureOptions = { temporaryRoot, masterMapDocument: nativeHtml, peakMapDocument: nativeHtml };
    const fixture = await createBrowserFixtureServer(fixtureOptions); resources.defer('custom HTTPS fixture', () => fixture.close());
    const providerDirectory = path.join(temporaryRoot, 'provider'); await mkdir(providerDirectory);
    const certificate = await createCertificate({ directory: providerDirectory }); resources.defer('provider certificate', () => certificate.remove());
    const requests: string[] = [], origins = new Set<string | undefined>(), releases: (() => void)[] = [], networkErrors: unknown[] = []; let denied = false, held = false, failDetection = false, png: Buffer | undefined;
    const holdSource = (value: boolean, fail = false) => { held = value;failDetection = fail;if (!value) releases.splice(0).forEach(resolve => resolve()); };
    const mvt = Buffer.from(fromGeojsonVt({ trails: { features: [{ type: 3, geometry: [[[0, 0], [4096, 0], [4096, 4096], [0, 4096], [0, 0]]], tags: {} }] } }, { version: 2, extent: 4096 }));
    const provider = createServer({ key: certificate.key, cert: certificate.cert }, async (request, response) => {
        const url = request.url!; requests.push(url); origins.add(request.headers.origin);
        assert.equal(request.headers.cookie, undefined); assert.equal(request.headers.referer, undefined);
        if (held) await new Promise<void>(resolve => releases.push(resolve));
        const geo = url.endsWith('.geojson'), vector = url.endsWith('.pbf');
        if (url === '/detect-slow.json' && failDetection) { response.writeHead(503, { 'access-control-allow-origin': '*' });response.end();return; }
        if (['/metadata.json', '/detect-vector.json', '/detect-geo.json', '/detect-slow.json'].includes(url)) {
            response.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
            response.end(JSON.stringify(url === '/detect-geo.json' ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-122, 47] } }] }
                : { tilejson: '3.0.0', minzoom: 2, maxzoom: 14, scheme: 'tms', tiles: [`https://${request.headers.host}/{z}/{x}/{y}.${url === '/detect-vector.json' ? 'pbf' : 'png'}`],
                    ...(url === '/detect-vector.json' && { vector_layers: [{ id: 'trails' }] }) })); return;
        }
        response.writeHead(200, { 'content-type': geo ? 'application/geo+json' : vector ? 'application/vnd.mapbox-vector-tile' : 'image/png', 'cache-control': 'no-store', ...denied ? {} : { 'access-control-allow-origin': '*' } });
        response.end(geo ? JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[-122, 46], [-121, 46], [-121, 48], [-122, 48], [-122, 46]]] } }] }) : vector ? mvt : png);
    });
    resources.defer('custom provider', () => closeServer(provider)); await listenServer(provider, 0, '127.0.0.1');
    const providerOrigin = `https://tiles.example.com:${(provider.address() as AddressInfo).port}`;
    diagnostics = () => ({ requests: requests.slice(-10), origins: [...origins], providerOrigin, networkErrors: networkErrors.slice(-10) });
    const dist = path.resolve('dist'), origin = `https://www.peakbagger.com:${fixture.port}`;
    resources.defer('custom held replies', () => releases.splice(0).forEach(resolve => resolve()));
    if (firefoxMode) {
        await verifyFirefox({ temporaryRoot, origin, providerOrigin, setPng: (value: Buffer) => { png = value; }, deny: (value: boolean) => { denied = value; }, requests, origins, holdSource, pendingSource: () => releases.length > 0 });
    } else {
        const trust = '--ignore-certificate-errors-spki-list=' + [fixture, certificate].flatMap(item => item.chromeTrustArgs.map((argument: string) => argument.split('=').slice(1).join('='))).join(',');
        const browser = await launchVerificationChrome(resources, 'custom Chromium', temporaryRoot, { viewport: { width: 1000, height: 760 },
            ignoreDefaultArgs: ['--enable-unsafe-swiftshader'], trustArgs: [trust], args: ['--no-proxy-server'],
            hosts: [PEAKBAGGER_HOST_RULE, 'tiles.example.com 127.0.0.1'], extension: dist });
        const page = failurePage = await browser.newPage(), errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
        page.on('requestfailed', request => { if (request.url().includes('tiles.example.com')) networkErrors.push({ url: request.url(), error: request.failure() }); });
        page.on('console', message => { if (message.type() === 'error' && message.text().includes('tiles.example.com')) networkErrors.push(message.text()); });
        await browser.route('https://tiles.mapterhorn.com/**', route => route.fulfill({ contentType: 'image/webp', headers: { 'access-control-allow-origin': '*' }, body: snowMapDem }));
        const slopeRequests: string[] = [], slopeTile = slopePng(steepTerrain());
        for (const host of Object.values(SLOPE_HOSTS)) await browser.route(`https://${host}/**`, route => { slopeRequests.push(host); return route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: slopeTile }); });
        const admin = await browser.newPage(); await admin.goto('chrome://extensions-internals/');
        const extension = await admin.waitForFunction(() => { try { return JSON.parse(document.body.innerText).find((item: { name: string }) => item.name === 'Better Peakbagger'); } catch { return false; } }).then(handle => handle.jsonValue());
        await admin.goto(`chrome-extension://${extension.id}/options/options.html`);
        await patchVerificationSettings(admin, { showSnotel: false, showWeather: false, showSunMoon: false, enable3dMap: true, terrainCacheLimitMb: 0, theme: 'dark' });
        await admin.goto(`chrome-extension://${extension.id}/custom-overlay/editor.html`);
        await admin.waitForURL('**/options/options.html#custom-map-layers');
        await admin.waitForFunction(() => document.documentElement.dataset.bpbTheme === 'dark');
        await page.goto(`${origin}/map/MasterMap.aspx?t=G&gt=rc`);
        await page.getByRole('button', { name: /^Overlays/ }).click();
        const addLink = page.getByRole('link', { name: 'Add custom layer…', exact: true });
        await addLink.waitFor();
        assert.ok((await box(page.locator('.bpb-layers-foot'))).height <= 40, 'the link for adding a layer takes one compact row');
        await addLink.click();
        await admin.waitForURL('**/options/options.html#custom-map-layers');
        await admin.getByRole('heading', { name: 'Custom map layers', level: 3, exact: true }).waitFor();
        await admin.waitForFunction(() => document.querySelector('.nav-subitem[href="#custom-map-layers"]')?.getAttribute('aria-current') === 'true');
        assertCustomLayerNavigation(await admin.evaluate(readCustomLayerNavigation));
        assert.equal(await page.locator('iframe[title="Custom map overlays"]').count(), 0, 'map navigation never opens an inline editor');
        const editor = admin.frameLocator('#custom-layer-dialog iframe');
        await admin.locator('#custom-layer-add').click();
        await editor.locator('#name').waitFor();
        const editorFrame = admin.frames().find(frame => frame.url().includes('/custom-overlay/editor.html'))!;
        const helpProof = loadingOnly ? { scope: 'not selected' } : await verifyCustomHelp({
            evaluate: (pageFunction: string, argument?: unknown) => editorFrame.evaluate(pageFunction, argument),
            press: async (selector: string, key: string) => { if (selector !== ':focus') await editor.locator(selector).focus(); await admin.keyboard.press(key); },
            wait: (condition: () => unknown, description: string) => waitFor(condition, { description, timeoutMs: 15000 }),
            viewport: (width: number) => admin.setViewportSize({ width, height: 800 }),
            zoom: async (factor: number) => {
                await admin.evaluate(async nextZoom => { const tabs = await chrome.tabs.query({}); const tab = tabs.find(item => item.url === location.href); await chrome.tabs.setZoom(tab!.id!, nextZoom); }, factor);
                await admin.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                return admin.evaluate(() => ({ width: innerWidth, height: window.innerHeight }));
            },
            screenshot: async (name: string) => { if (process.env.BPB_CUSTOM_SCREENSHOTS) { await mkdir(process.env.BPB_CUSTOM_SCREENSHOTS, { recursive: true }); await admin.screenshot({ path: path.join(process.env.BPB_CUSTOM_SCREENSHOTS, `editor-${name}.png`) }); } },
        });
        const editorProof = loadingOnly ? { scope: 'loading-only', editorTransitions: 'not selected' } : await verifyCustomEditor({ evaluate: (pageFunction: string, argument?: unknown) => editorFrame.evaluate(pageFunction, argument), click: (selector: string) => editor.locator(selector).click(),
            hover: (selector: string) => editor.locator(selector).hover(),
            press: (selector: string, key: string) => editor.locator(selector).press(key), fill: (selector: string, value: string) => editor.locator(selector).fill(value),
            wait: (condition: () => unknown, message: string) => waitFor(condition, { description: message, timeoutMs: 10000 }),
            viewport: (width: number) => admin.setViewportSize({ width, height: 800 }), providerOrigin, holdSource, pendingSource: () => releases.length > 0,
            screenshot: async (name: string) => { if (process.env.BPB_CUSTOM_SCREENSHOTS) { await mkdir(process.env.BPB_CUSTOM_SCREENSHOTS, { recursive: true }); await admin.screenshot({ path: path.join(process.env.BPB_CUSTOM_SCREENSHOTS, `editor-${name}.png`) }); } } });
        await editor.locator('#cancel').click(); await admin.locator('#custom-layer-add').click();
        await editorFrame.waitForFunction(() => (document.getElementById('name') as HTMLInputElement).value === '');
        await editor.locator('#name').fill('Custom raster'); await editor.locator('#url').fill(`${providerOrigin}/{z}/{x}/{y}.png`);
        png = Buffer.from(await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256; const context = canvas.getContext('2d')!; context.fillStyle = '#ef2719'; context.fillRect(0, 0, 256, 256); return canvas.toDataURL().split(',')[1]; }), 'base64');
        await editor.locator('#save').click(); await editor.locator('#feedback').filter({ hasText: 'Saved on this device' }).waitFor();
        await editor.locator('#cancel').click();
        const raster = page.getByRole('checkbox', { name: 'Custom raster', exact: true }); await raster.check();
        await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.bpb-custom-source .bpb-layers-row')].some(element => element.innerText.includes('Custom raster') && element.innerText.includes('60%')));
        assert.ok(requests.length > 0, 'enabled raster fetches directly');
        const nativePaint = await page.evaluate(() => Object.values(window.mapsPlaceholder._layers).filter(layer => layer.options?.pane?.startsWith('bpb-custom-overlay-')).flatMap(layer => Object.values(layer._tiles || {}).map(tile => [...tile.el.getContext('2d')!.getImageData(128, 128, 1, 1).data])));
        assert.ok(nativePaint.some(pixel => pixel[0] > 200 && pixel[3] > 0), 'custom raster actually painted');
        await raster.uncheck(); const stopped = requests.length;
        for (const [name, kind, url] of [['Custom polygons', 'geojson', `${providerOrigin}/data.geojson`], ['Custom MVT', 'mvt', `${providerOrigin}/{z}/{x}/{y}.pbf`]]) {
            await admin.locator('#custom-layer-add').click();
            await editor.locator('#advanced summary').click();
            await editor.locator('#name').fill(name); await editor.locator('#kind').selectOption(kind); await editor.locator('#url').fill(url);
            if (kind === 'mvt') await editor.locator('[id$="-sourceLayer"]').fill('trails');
            await editor.locator('[id$="-geometry"]').selectOption('polygon');
            await editor.locator('#save').click(); await editor.locator('#feedback').filter({ hasText: 'Saved on this device' }).waitFor(); await editor.locator('#cancel').click();
            await page.getByRole('checkbox', { name, exact: true }).check();
            await page.waitForFunction(layerName => [...document.querySelectorAll<HTMLElement>('.bpb-custom-source .bpb-layers-row')].some(element => element.innerText.includes(layerName) && element.innerText.includes('60%')), name);
        }
        assert.ok(requests.length > stopped, 'vector requests loaded through packaged workers');
        denied = true;
        const mvtRow = page.locator('.bpb-custom-source').filter({ hasText: 'Custom MVT' }); await mvtRow.locator('.bpb-layers-disclosure').click();
        await mvtRow.locator('.bpb-custom-actions button:not([data-bpb-private-layer])').click();
        await mvtRow.locator('.bpb-custom-feedback').filter({ hasText: /Check the URL or provider CORS/ }).waitFor();
        denied = false; held = true;
        const retry = mvtRow.locator('.bpb-custom-actions button:not([data-bpb-private-layer])'); const before = await box(retry);
        await retry.click(); await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.bpb-custom-source .bpb-layers-row')].some(element => element.innerText.includes('Custom MVT') && element.innerText.includes('Loading')));
        const during = await box(retry); assert.ok(Math.abs(before.y - during.y) <= 1, 'Retry stays anchored while pending');
        held = false; releases.splice(0).forEach(resolve => resolve());
        await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.bpb-custom-source .bpb-layers-row')].some(element => element.innerText.includes('Custom MVT') && element.innerText.includes('60%')));
        assert.deepEqual(errors, []);
        const screenshots = process.env.BPB_CUSTOM_SCREENSHOTS;
        await admin.goto(`chrome-extension://${extension.id}/options/options.html#custom-map-layers`);
        const library = admin.locator('#custom-layer-list'); await library.locator('li').nth(2).waitFor();
        assert.equal(await library.locator('li').count(), 3, 'central Options manager shows the shared library');
        const movedLayer = library.locator('li').filter({ hasText: 'Custom MVT' }), up = movedLayer.getByRole('button', { name: 'Move Custom MVT up', exact: true });
        const reorderGeometry = async () => ({ button: await box(up), heading: await box(admin.locator('#custom-map-layers-heading')), following: await box(admin.locator('#beta')), scroll: await admin.locator('.content').evaluate(element => element.scrollTop) });
        const assertOrderGeometry = (start: Awaited<ReturnType<typeof reorderGeometry>>, current: Awaited<ReturnType<typeof reorderGeometry>>, state: string) => {
            for (const key of ['button', 'heading', 'following'] as const) for (const property of RECT_KEYS) assert.ok(Math.abs(start[key][property] - current[key][property]) <= 1, `${state} reorder preserves ${key} ${property}`);
            // Scroll anchoring rounds a fractional layout, so it shares the rects' 1px tolerance.
            assert.ok(Math.abs(start.scroll - current.scroll) <= 1, `${state} reorder keeps the reading position: ${start.scroll} → ${current.scroll}`);
        };
        for (const fail of [true, false]) {
            await admin.evaluate(rejectWrite => { const runtime = chrome.runtime as unknown as MutableRuntime, send = runtime.sendMessage.bind(chrome.runtime); runtime.sendMessage = async (...args) => {
                if ((args[0] as { type?: string } | undefined)?.type === 'CUSTOM_OVERLAYS_REORDER') {
                    runtime.sendMessage = send; await new Promise<void>(resolve => { window.releaseLayerOrder = resolve; });
                    if (rejectWrite) return { ok: false, error: 'Layer order could not be saved. Try again.' };
                }
                return send(...args);
            }; }, fail);
            await admin.waitForFunction(() => {
                const panel = document.getElementById('custom-map-layers')!, pane = document.querySelector('.content')!;
                const margin = parseFloat(getComputedStyle(panel).scrollMarginTop) || 0;
                return Math.abs(panel.getBoundingClientRect().top - pane.getBoundingClientRect().top - margin) <= 1;
            });
            const beforeOrder = await reorderGeometry(); await up.click(); await admin.waitForFunction(() => document.getElementById('custom-layer-list')!.getAttribute('aria-busy') === 'true');
            assertOrderGeometry(beforeOrder, await reorderGeometry(), 'pending');
            await admin.evaluate(() => window.releaseLayerOrder());
            if (fail) {
                await admin.locator('#status-error').filter({ hasText: 'Layer order could not be saved. Try again.' }).waitFor();
                await admin.waitForFunction(() => !document.getElementById('custom-layer-list')!.hasAttribute('aria-busy'));
                assertOrderGeometry(beforeOrder, await reorderGeometry(), 'failed');
                assert.equal(await library.locator('li strong').last().innerText(), 'Custom MVT', 'failed write preserves the saved order');
                assert.equal(await up.getAttribute('aria-disabled'), 'false', 'failed write can be retried');
                await admin.locator('#status-error-dismiss').click();
            } else await admin.waitForFunction(() => document.querySelectorAll('#custom-layer-list li strong')[1]?.textContent === 'Custom MVT');
        }
        await up.press('Space'); await admin.waitForFunction(() => document.querySelector('#custom-layer-list li strong')?.textContent === 'Custom MVT');
        assert.equal(await up.evaluate(button => document.activeElement === button), true, 'reorder retains keyboard focus on its moved control');
        assert.equal(await up.getAttribute('aria-disabled'), 'true');
        await page.waitForFunction(() => document.querySelector('.bpb-custom-source .bpb-layers-row-name')?.textContent === 'Custom MVT');
        await page.getByRole('checkbox', { name: 'Custom raster', exact: true }).check();
        await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.bpb-custom-source .bpb-layers-row')].filter(element => element.innerText.includes('60%')).length === 3);
        await page.waitForFunction(() => [...document.querySelectorAll('[class*="leaflet-bpb-custom-overlay-"] .leaflet-tile')].every(tile => +getComputedStyle(tile).opacity >= .999));
        const composedPixel = async () => {
            const data = (await page.screenshot({ clip: { x: 700, y: 500, width: 1, height: 1 } })).toString('base64');
            return page.evaluate(async value => {
                const image = new window.Image(); image.src = 'data:image/png;base64,' + value; await image.decode();
                const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1; const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
                return [...context.getImageData(0, 0, 1, 1).data];
            }, data);
        };
        const matches = (pixel: number[], expected: number[]) => expected.every((value, index) => Math.abs(pixel[index] - value) <= 5);
        const initialPixel = await composedPixel(); assert.ok(matches(initialPixel, [185, 108, 89]), `composited pixels follow MVT over raster over GeoJSON: ${initialPixel}`);
        // Each layer owns a pane. Canvas vectors above every tile grid was the old fault.
        const restack = (faulty: boolean) => page.evaluate(broken => { for (const pane of document.querySelectorAll<HTMLElement>('[class*="leaflet-bpb-custom-overlay-"]')) {
            if (broken) { pane.dataset.stacked = pane.style.zIndex; pane.style.zIndex = pane.querySelector(':scope > canvas') ? '299' : '250'; } else pane.style.zIndex = pane.dataset.stacked!;
        } }, faulty);
        await restack(true);
        assert.equal(matches(await composedPixel(), [185, 108, 89]), false, 'pixel assertion detects the prior mixed Leaflet canvas/grid stacking');
        await restack(false);
        const topPixel = () => page.evaluate(() => {
            const top = [...document.querySelectorAll<HTMLElement>('[class*="leaflet-bpb-custom-overlay-"]')].filter(pane => pane.querySelector('canvas')).sort((a, b) => +b.style.zIndex - +a.style.zIndex)[0];
            const canvas = top.querySelector('canvas')!;
            return [...canvas.getContext('2d')!.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data];
        });
        assert.ok((await topPixel())[0] < 100, 'first saved MVT layer sits above the red raster');
        await library.locator('li').filter({ hasText: 'Custom raster' }).getByRole('button', { name: 'Move Custom raster up', exact: true }).click();
        await admin.waitForFunction(() => document.querySelector('#custom-layer-list li strong')?.textContent === 'Custom raster');
        await waitForCondition(topPixel, { description: 'the raster pane moves to the top', isReady: pixel => pixel[0] > 200 });
        assert.ok((await topPixel())[0] > 200, 'reordering places raster pixels above the vector layer');
        assert.ok(matches(await composedPixel(), [207, 100, 83]), 'composited pixels follow raster over MVT over GeoJSON');
        await up.click(); await admin.waitForFunction(() => document.querySelector('#custom-layer-list li strong')?.textContent === 'Custom MVT');
        await page.getByRole('checkbox', { name: 'Custom raster', exact: true }).uncheck();
        // Mixing custom and built-in rows survives a reload, and only the user can do it.
        const mixing = await page.context().newPage();
        const savedOrder = () => admin.evaluate(async () => ((await chrome.storage.local.get('bpbCustomMapOverlaysV1')).bpbCustomMapOverlaysV1 as { order?: string[] }).order ?? null);
        const openMenu = async () => { await mixing.goto(`${origin}/map/MasterMap.aspx?t=G&gt=rc`); await mixing.locator('.bpb-layers-trigger').click(); await mixing.getByRole('checkbox', { name: 'Custom MVT', exact: true }).waitFor(); };
        const rowNames = () => mixing.locator('.bpb-layers-row-name').allInnerTexts();
        await mixing.goto(`${origin}/map/MasterMap.aspx?t=G&gt=rc`); await mixing.locator('.bpb-layers-trigger').waitFor();
        const forged = await mixing.evaluate(() => new Promise<unknown>(resolve => {
            const say = (detail: object) => window.postMessage({ __bpbCustomOverlays: true, dir: 'toCS', mapId: 'forged', ...detail }, location.origin);
            window.addEventListener('message', event => { if (event.data?.mapId !== 'forged' || event.data.dir !== 'toPage') return; if (event.data.type === 'registry') say({ type: 'arrange', requestId: 'forged', order: ['sentinel', 'slope'] }); if (event.data.type === 'arranged') resolve(event.data.ok); });
            say({ type: 'get' });
        }));
        assert.equal(forged, false, 'page scripts cannot rearrange overlays'); assert.equal(await savedOrder(), null);
        await openMenu(); const standard = await rowNames(); assert.equal(standard.at(-1), 'Sentinel-2');
        await mixing.locator('.bpb-layers-edit').click();
        const grip = (await mixing.getByRole('button', { name: /^Move Custom MVT,/ }).boundingBox())!, place = (await mixing.locator('[data-layer="land"]').boundingBox())!;
        await mixing.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2); await mixing.mouse.down(); await mixing.mouse.move(grip.x + grip.width / 2, place.y + place.height / 2 + 4, { steps: 8 }); await mixing.mouse.up();
        const mixed = await waitForCondition(savedOrder, { description: 'the dragged order in storage', isReady: value => value !== null });
        assert.equal(await mixing.getByText('Order not saved').count(), 0);
        assert.ok(mixed![mixed!.indexOf('land') + 1].startsWith('custom:'), `Custom MVT drops below Public lands: ${mixed}`);
        await openMenu(); const reloaded = await rowNames(); assert.equal(reloaded[reloaded.indexOf('Public lands') + 1], 'Custom MVT', 'the order survives a reload'); assert.deepEqual([...reloaded].sort(), [...standard].sort());
        await mixing.locator('.bpb-layers-edit').click(); await mixing.getByRole('button', { name: 'Reset order' }).click();
        await waitForCondition(savedOrder, { description: 'the default order in storage', isReady: value => value === null });
        await mixing.close();
        await library.locator('li').filter({ hasText: 'Custom MVT' }).waitFor();
        // Reset keeps the library's own order, which the drag changed.
        while (await library.locator('li strong').first().innerText() !== 'Custom MVT') { await up.click(); await admin.waitForFunction(() => !document.getElementById('custom-layer-list')!.hasAttribute('aria-busy')); }
        const orderedFile = await admin.evaluate(async () => chrome.runtime.sendMessage({ type: 'SETTINGS_FILE_EXPORT' }));
        assert.equal(JSON.parse(orderedFile.content).customLayers.sources[0].name, 'Custom MVT', 'backup includes the saved order');
        if (process.env.BPB_PREVIOUS_PANEL_CSS) {
            const original = await readFile(process.env.BPB_PREVIOUS_PANEL_CSS, 'utf8');
            await admin.evaluate(() => { document.querySelector<HTMLLinkElement>('link[href$="panel.css"]')!.disabled = true; });
            const prior = await admin.addStyleTag({ content: original });
            const old = await admin.evaluate(() => ({ root: getComputedStyle(document.documentElement).overscrollBehaviorY,
                content: getComputedStyle(document.querySelector('.content')!).overscrollBehaviorY, canvas: getComputedStyle(document.documentElement).backgroundColor }));
            assert.equal(old.root, 'auto'); assert.equal(old.content, 'auto'); assert.equal(old.canvas, 'rgba(0, 0, 0, 0)', 'previous CSS reproduces the exposed unthemed root');
            await prior.evaluate(element => (element as ChildNode).remove()); await admin.evaluate(() => { document.querySelector<HTMLLinkElement>('link[href$="panel.css"]')!.disabled = false; });
        }
        await admin.setViewportSize({ width: 375, height: 800 }); await admin.evaluate(() => document.documentElement.dataset.bpbTheme = 'dark');
        await admin.locator('#custom-layer-add').click();
        const optionsEditor = admin.frameLocator('#custom-layer-dialog iframe');
        await optionsEditor.locator('#name').fill('Temporary options layer'); await optionsEditor.locator('#url').fill(`${providerOrigin}/{z}/{x}/{y}.png`);
        assert.equal(await optionsEditor.locator('#library button').count(), 0, 'embedded editor shows only the source form');
        await admin.evaluate(async () => { const saved = await chrome.storage.sync.get('bpbSettings'); await chrome.storage.sync.set({ bpbSettings: { ...saved.bpbSettings as object, theme: 'light' } }); });
        await optionsEditor.locator('html[data-theme="light"]').waitFor();
        await admin.evaluate(async () => { const saved = await chrome.storage.sync.get('bpbSettings'); await chrome.storage.sync.set({ bpbSettings: { ...saved.bpbSettings as object, theme: 'dark' } }); });
        await optionsEditor.locator('html[data-theme="dark"]').waitFor();
        if (screenshots) { await mkdir(screenshots, { recursive: true }); await admin.screenshot({ path: path.join(screenshots, 'custom-options-editor-dark.png') }); }
        await optionsEditor.locator('#save').click(); await optionsEditor.locator('#feedback').filter({ hasText: 'Saved on this device' }).waitFor();
        await optionsEditor.locator('#cancel').click();
        const temporary = library.locator('li').filter({ hasText: 'Temporary options layer' }); await temporary.getByRole('button', { name: 'Delete', exact: true }).click();
        await temporary.getByRole('button', { name: 'Keep layer', exact: true }).click();
        await temporary.getByRole('button', { name: 'Delete', exact: true }).click();
        await admin.evaluate(() => { const runtime = chrome.runtime as unknown as MutableRuntime, send = runtime.sendMessage.bind(chrome.runtime); runtime.sendMessage = async (...args) => { if ((args[0] as { type?: string } | undefined)?.type === 'CUSTOM_OVERLAYS_REMOVE') { runtime.sendMessage = send; await new Promise<void>(resolve => { window.releaseLayerRemove = resolve; }); } return send(...args); }; });
        const remove = temporary.getByRole('button', { name: 'Delete layer', exact: true }), bounds = await box(remove);
        await remove.click(); await admin.waitForFunction(() => document.querySelector('#custom-layer-list li:last-child .custom-layer-remove button')!.getAttribute('aria-disabled') === 'true');
        const pendingBounds = await box(remove); for (const key of RECT_KEYS) assert.ok(Math.abs(bounds[key] - pendingBounds[key]) <= 1, `layer removal keeps ${key} anchored`);
        await admin.evaluate(() => window.releaseLayerRemove());
        await temporary.waitFor({ state: 'detached' });
        for (const [width, theme] of [[1000, 'light'], [375, 'dark']] as const) {
            await admin.setViewportSize({ width, height: 800 });
            await admin.evaluate(nextTheme => document.documentElement.dataset.bpbTheme = nextTheme, theme);
            await admin.locator('#custom-map-layers').evaluate(section => section.scrollIntoView({ block: 'start', behavior: 'instant' }));
            const policy = await admin.evaluate(() => ({ background: getComputedStyle(document.documentElement).backgroundColor,
                root: getComputedStyle(document.documentElement).overscrollBehaviorY, content: getComputedStyle(document.querySelector('.content')!).overscrollBehaviorY,
                sidebar: getComputedStyle(document.querySelector('.side-nav')!).overscrollBehaviorY }));
            assert.equal(policy.root, 'none'); assert.equal(policy.content, 'none'); assert.equal(policy.sidebar, 'none');
            assert.ok(policy.background !== 'rgba(0, 0, 0, 0)', 'Options root canvas has a theme background');
            const scroller = admin.locator('.content');
            await scroller.evaluate(element => element.scrollTo({ top: 0, behavior: 'instant' }));
            const top = await box(scroller); await admin.mouse.move(top.x + top.width / 2, top.y + 30); await admin.mouse.wheel(0, -1200);
            assert.equal(await scroller.evaluate(element => element.scrollTop), 0, 'top boundary does not scroll the outer frame');
            await admin.mouse.wheel(0, 300); await admin.waitForFunction(() => document.querySelector('.content')!.scrollTop > 0);
            await scroller.evaluate(element => element.scrollTo({ top: element.scrollHeight, behavior: 'instant' })); await admin.mouse.wheel(0, 1200);
            assert.ok(await scroller.evaluate(element => Math.abs(element.scrollTop - (element.scrollHeight - element.clientHeight)) <= 1), 'bottom boundary remains clamped');
            assert.equal(await admin.evaluate(() => window.scrollY), 0, 'overscroll never chains into the root');
            await admin.locator('#custom-map-layers').evaluate(section => section.scrollIntoView({ block: 'start', behavior: 'instant' }));
            assert.ok(await admin.locator('#custom-map-layers').evaluate(element => element.scrollWidth <= element.clientWidth), 'central manager fits');
            if (screenshots) { await mkdir(screenshots, { recursive: true }); await admin.screenshot({ path: path.join(screenshots, `custom-options-${theme}.png`) }); }
        }
        const file = await admin.evaluate(async () => chrome.runtime.sendMessage({ type: 'SETTINGS_FILE_EXPORT' }));
        assert.equal(JSON.parse(file.content).customLayers.sources.length, 3, 'actual worker settings export includes layers');
        await admin.evaluate(async () => { const reply = await chrome.runtime.sendMessage({ type: 'CUSTOM_OVERLAYS_GET' }); const source = reply.registry.sources[0]; await chrome.runtime.sendMessage({ type: 'CUSTOM_OVERLAYS_REMOVE', id: source.id, expectedRevision: source.revision }); });
        await admin.locator('#settings-backup-file').setInputFiles({ name: 'restored-settings.json', mimeType: 'application/json', buffer: Buffer.from(file.content) });
        await admin.locator('#settings-backup-confirmation-detail').filter({ hasText: '3 saved layers' }).waitFor();
        await admin.locator('#settings-backup-confirm').click();
        await admin.locator('#settings-backup-confirmation').waitFor({ state: 'hidden' });
        await library.locator('li').nth(2).waitFor();
        await admin.setViewportSize({ width: 1000, height: 760 });
        if (screenshots) { await mkdir(screenshots, { recursive: true }); await page.screenshot({ path: path.join(screenshots, 'custom-map.png') }); }
        if (!loadingOnly) {
            await admin.locator('#custom-layer-add').click();
            await admin.setViewportSize({ width: 375, height: 800 });
            await editor.locator('#save').waitFor({ state: 'visible' });
            if (screenshots) await admin.screenshot({ path: path.join(screenshots, 'custom-editor-narrow.png') });
            assert.ok((await box(editor.locator('#save'))).width > 50);
            await admin.evaluate(async target => { const tabs = await chrome.tabs.query({}); const tab = tabs.find(item => item.url === target); await chrome.tabs.setZoom(tab!.id!, 2); }, admin.url());
            await waitFor(() => editorFrame.evaluate(readEditorFit), {
                description: 'editor fits after 200% browser zoom settles', isReady: value => value.fits,
            });
            await editor.locator('#advanced').evaluate((element: HTMLDetailsElement) => { element.open = true; });
            const hoverInfo = editor.locator('#kind-label .info');
            await hoverInfo.evaluate(button => button.scrollIntoView({ block: 'center' }));
            const hoverBefore = await box(hoverInfo); await hoverInfo.hover(); await hoverInfo.click();
            const hoverAfter = await box(hoverInfo);
            for (const key of RECT_KEYS) assert.ok(Math.abs(hoverBefore[key] - hoverAfter[key]) <= 1, `200% pointer help keeps its trigger ${key} stable`);
            await hoverInfo.press('Escape'); await hoverInfo.blur();
            for (const id of ['kind', 'format', 'minimum', 'scheme', 'tile-size', 'bounds']) {
                const info = editor.locator(`#${id}-label .info`); await info.focus();
                const readFit = () => editor.locator(`#${id}-help`).evaluate(tip => {
                    const tipRect = tip.getBoundingClientRect();
                    const button = document.querySelector(`[aria-describedby="${tip.id}"]`)!, anchor = button.getBoundingClientRect();
                    const hit = document.elementFromPoint(anchor.x + anchor.width / 2, anchor.y + anchor.height / 2);
                    return { left: tipRect.left, right: tipRect.right, top: tipRect.top, bottom: tipRect.bottom, width: innerWidth, height: window.innerHeight,
                        triggerVisible: anchor.top >= 0 && anchor.bottom <= window.innerHeight && button.contains(hit),
                        anchor: { top: anchor.top, bottom: anchor.bottom }, hit: hit?.outerHTML.slice(0, 150) };
                });
                const fit = await waitFor(readFit, { description: `200% ${id} tooltip and focused trigger are visible`, timeoutMs: 2000,
                    isReady: value => value.triggerVisible && value.left >= 0 && value.right <= value.width && value.top >= 0 && value.bottom <= value.height });
                assert.ok(fit.left >= 0 && fit.right <= fit.width && fit.top >= 0 && fit.bottom <= fit.height, `200% ${id} tooltip fits: ${JSON.stringify(fit)}`);
                assert.ok(fit.triggerVisible, `200% ${id} tooltip trigger remains visible above the actions: ${JSON.stringify(fit)}`);
                if (screenshots && id === 'bounds') await admin.screenshot({ path: path.join(screenshots, 'custom-editor-zoom-help.png') });
                await info.press('Escape');
            }
            await editor.locator('#advanced').evaluate((element: HTMLDetailsElement) => { element.open = false; });
            const wordsFit = () => editor.locator('footer.actions').evaluate(footer => [...footer.querySelectorAll('button')].filter(button => button.getClientRects().length).every(button => {
                const text = button.firstChild!;
                return [...text.textContent!.matchAll(/\S+/g)].every(match => { const range = document.createRange(); range.setStart(text, match.index); range.setEnd(text, match.index + match[0].length); return range.getClientRects().length === 1; });
            }));
            assert.ok(await wordsFit(), 'enlarged action labels never break inside words');
            await editor.locator('head').evaluate(head => { const style = document.createElement('style'); style.id = 'historical-footer'; style.textContent = '.actions button{padding:6px 12px;overflow-wrap:anywhere}'; head.append(style); });
            assert.equal(await wordsFit(), false, 'the assertion detects the historical enlarged-label regression');
            await editor.locator('#historical-footer').evaluate(style => style.remove()); assert.ok(await wordsFit());
            if (screenshots) await admin.screenshot({ path: path.join(screenshots, 'custom-editor-zoom.png') });
            await admin.evaluate(async target => { const tabs = await chrome.tabs.query({}); const tab = tabs.find(item => item.url === target); await chrome.tabs.setZoom(tab!.id!, 1); }, admin.url());
            await editor.locator('#cancel').click();
            await admin.setViewportSize({ width: 1000, height: 760 });
        }
        const surfaces = ['A','P','G','L','C','R','W','K','I','J','S','E','U','M','F'];
        for (const type of surfaces) {
            await page.goto(`${origin}/map/MasterMap.aspx?t=${type}&gt=rt`);
            await page.getByRole('button', { name: /^Overlays/ }).click();
            await page.getByRole('checkbox', { name: 'Custom raster', exact: true }).waitFor();
            assert.equal(await page.locator('.bpb-map-layers').count(), 1);
            assert.equal(await page.getByRole('checkbox', { name: 'Custom raster', exact: true }).isChecked(), false, 'unrelated maps start off');
            for (const name of ['Custom raster', 'Custom polygons', 'Custom MVT']) await page.getByRole('checkbox', { name, exact: true }).check();
            await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.bpb-custom-source .bpb-layers-row')].filter(element => element.innerText.includes('60%')).length === 3);
        }
        await page.evaluate(() => {
            const first = window.mapsPlaceholder.getContainer(); first.style.width = '50%'; window.mapsPlaceholder.invalidateSize();
            const container = document.createElement('div'); container.style.cssText = 'position:absolute;left:50%;top:0;width:50%;height:100%'; document.body.append(container);
            window.extraCustomMap = window.L!.map(container).setView([46.85, -121.76], 10);
        });
        await page.waitForFunction(() => document.querySelectorAll('.bpb-map-layers').length === 2);
        const secondary = page.locator('.bpb-map-layers').nth(1); await secondary.getByRole('button', { name: /^Overlays/ }).click();
        assert.equal(await secondary.getByRole('checkbox', { name: 'Custom MVT', exact: true }).isChecked(), false, 'second instance starts independently');
        await secondary.getByRole('checkbox', { name: 'Custom MVT', exact: true }).check();
        await page.evaluate(() => window.extraCustomMap.remove()); await page.waitForFunction(() => document.querySelectorAll('.bpb-map-layers').length === 1);
        await page.goto(`${origin}/peak.aspx?pid=2829`);
        await page.evaluate(() => { document.documentElement.dataset.bpbTheme = 'dark'; });
        assert.equal(await page.locator('html').evaluate(root => getComputedStyle(root).overscrollBehaviorY), 'none', 'dark Peakbagger page disables vertical bounce');
        await page.getByRole('button', { name: /^Overlays/ }).click(); await page.getByRole('checkbox', { name: 'Custom raster', exact: true }).check();
        // The open menu covers the links below a short map.
        await page.getByRole('button', { name: /^Overlays/ }).click();
        await page.getByRole('link', { name: 'Click Here for a Full Screen Map' }).click();
        await page.getByRole('button', { name: /^Overlays/ }).click();
        await page.getByRole('checkbox', { name: 'Custom raster', exact: true }).waitFor();
        await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[aria-label="Custom raster"]')?.checked);
        await page.reload(); await page.getByRole('button', { name: /^Overlays/ }).click();
        assert.equal(await page.getByRole('checkbox', { name: 'Custom raster', exact: true }).isChecked(), false, 'handoff is consumed once');
        await browser.route(`${origin}/map/BigMap.aspx*`, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>html,body{margin:0}iframe{width:100%;height:650px;border:0}</style><iframe id="if" src="/map/MasterMap.aspx?t=G&amp;d=2296&amp;gt=rc"></iframe>' }));
        await page.goto(`${origin}/map/BigMap.aspx?t=G&d=2296&gt=rc`);
        await page.getByRole('button', { name: /^Overlays/ }).click();
        for (const name of ['Custom raster', 'Custom MVT', 'Custom polygons']) await page.getByRole('checkbox', { name, exact: true }).check();
        await page.frameLocator('#if').locator('#map').evaluate(() => window.mapsPlaceholder.setZoom(12, { animate: false }));
        await page.locator('#bpb-terrain-toggle').click();
        if (await page.locator('.bpb-terrain-consent-primary').count()) await page.locator('.bpb-terrain-consent-primary').click();
        const terrain = page.frameLocator('#bpb-terrain-frame');
        await terrain.locator('canvas.maplibregl-canvas').waitFor();
        await page.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.bpb-custom-source .bpb-layers-row')].filter(element => element.innerText.includes('60%')).length === 3, null, { timeout: 30000 });
        const renderer = await terrain.locator('canvas.maplibregl-canvas').evaluate((canvas: HTMLCanvasElement) => { const gl = canvas.getContext('webgl2')!; const debugInfo = gl.getExtension('WEBGL_debug_renderer_info'); return debugInfo && gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL); });
        assert.ok(renderer && !/swiftshader|software|llvmpipe/i.test(renderer), `hardware renderer required: ${renderer}`);
        assert.ok(origins.has(origin) && origins.has(`chrome-extension://${extension.id}`), 'provider receives both actual renderer origins');
        await page.getByRole('link', { name: 'Add custom layer…', exact: true }).click();
        await admin.waitForURL('**/options/options.html#custom-map-layers');
        await admin.locator('#custom-layer-add').click();
        await editor.locator('#name').fill('3D navigation draft');
        const editorPolicy = await editor.locator('html').evaluate(root => ({ background: getComputedStyle(root).backgroundColor, overscroll: getComputedStyle(root).overscrollBehaviorY }));
        assert.equal(editorPolicy.overscroll, 'none'); assert.ok(editorPolicy.background !== 'rgba(0, 0, 0, 0)', 'Settings editor root canvas is painted');
        await editor.locator('#cancel').click();
        if (screenshots) await page.screenshot({ path: path.join(screenshots, 'custom-terrain.png') });
        const slopeSource = await verifySlopeSourceSwitch({ requests: slopeRequests,
            evaluate: (fn, value) => page.evaluate(fn as (value: string) => never, value), click: selector => page.locator(selector).click(),
            wait: (condition, description) => waitFor(condition, { description, timeoutMs: 20000 }),
            choose: async source => {
                await page.getByRole('link', { name: 'Change source' }).click();
                await admin.waitForURL('**/options/options.html#map-chart-map');
                await admin.locator(`#slope-source input[value="${source}"]`).check();
            } });
        await page.getByRole('button', { name: /^Overlays/ }).click();
        const statsRequests: string[] = []; page.on('request', request => statsRequests.push(request.url()));
        const stats = await verifyMapStats({ requests: statsRequests,
            evaluate: (fn, value) => page.evaluate(fn as (value: string) => never, value), click: selector => page.locator(selector).click(),
            wait: (condition, description) => waitFor(condition, { description, timeoutMs: 20000 }),
            context: (x, y) => page.mouse.click(x, y, { button: 'right' }), escape: () => page.keyboard.press('Escape'),
            focusMap: surface => (surface === '3D' ? terrain.locator('canvas.maplibregl-canvas') : page.frameLocator('#if').locator('#map')).focus(),
            screenshot: async name => { if (screenshots) await page.screenshot({ path: path.join(screenshots, `${name}-chrome.png`) }); } });
        assert.deepEqual(errors, []);
        console.log(JSON.stringify({ verification: 'custom-overlays', scope: loadingOnly ? 'loading-only' : 'full', browser: browser.browser()!.version(), hidden: true, requests: requests.length, surfaces: surfaces.length, renderer, slopeSource, stats, rasterPixels: true, vectorWorkers: true, corsRecovery: true, retryAnchored: true, scrollBoundaries: true, editorProof, helpProof, previousCanvasProof: !!process.env.BPB_PREVIOUS_PANEL_CSS }));
    }
} catch (error) { failure = error; try { const live = await failurePage?.frameLocator('iframe[title="Custom map overlays"]').locator('#feedback').textContent({ timeout: 1000 }); console.error(JSON.stringify({ live, ...diagnostics?.() })); } catch { /* Preserve the original failure. */ } }
await resources.dispose().catch((error: unknown) => { if (!failure) failure = error; else console.error(error); });
if (failure) throw failure;

async function verifyFirefox({ temporaryRoot, origin, providerOrigin, setPng, deny, requests, origins, holdSource, pendingSource }: FirefoxVerification) {
    const { Builder, By, Key } = await import('selenium-webdriver');
    const firefox = (await import('selenium-webdriver/firefox.js')).default;
    const prepared = await prepareFirefoxSource({ temporaryRoot }); resources.defer('custom Firefox source', () => prepared.cleanup());
    resources.defer('custom Firefox processes', () => stopOwnedFirefoxProcesses(temporaryRoot));
    const profile = path.join(temporaryRoot, 'profile'); await mkdir(profile);
    const options = new firefox.Options();
    options.enableBidi(); options.setAcceptInsecureCerts(true);
    // Observed: without -no-remote, this run exited before its first page while a personal Firefox was open.
    options.addArguments('-headless', '-no-remote').setProfile(profile)
        .setPreference('network.dns.localDomains', 'www.peakbagger.com,peakbagger.com,tiles.example.com').setPreference('network.proxy.type', 0)
        .setPreference('webgl.sanitize-unmasked-renderer', false).setPreference('webgl.disable-angle', false);
    if (process.env.FIREFOX_BIN) options.setBinary(process.env.FIREFOX_BIN);
    assertFirefoxLaunchAllowed();
    const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options)
        .setFirefoxService(new firefox.ServiceBuilder().addArguments('--allow-system-access', `--profile-root=${temporaryRoot}`)).build() as FirefoxDriver;
    resources.defer('custom Firefox driver', () => quitFirefoxDriver(driver, temporaryRoot));
    const addon = await driver.installAddon(prepared.sourceDir, true);
    await driver.setContext(firefox.Context.CHROME);
    const extensionUrl = await driver.executeScript<string>('return WebExtensionPolicy.getByID(arguments[0]).getURL("custom-overlay/editor.html");', addon);
    await driver.setContext(firefox.Context.CONTENT);
    const evaluate = <Args extends unknown[], Result>(fn: (...args: Args) => Result, ...args: Args) => driver.executeScript<Awaited<Result>>(`return (${fn})(...arguments);`, ...args);
    const click = async (selector: string) => (await driver.findElement(By.css(selector))).click();
    const wheel = (x: number, y: number, deltaY: number) => (driver.actions({ async: true }) as unknown as { scroll(x: number, y: number, deltaX: number, deltaY: number): { perform(): Promise<void> } }).scroll(x, y, 0, deltaY).perform();
    const wait = <T,>(condition: () => T | Promise<T>, message: string) => driver.wait(condition, 15000, message);
    const bidi = await driver.getBidi() as unknown as BidiConnection, networkErrors: string[] = [];
    const send = async (request: BidiRequest) => { const result = await bidi.send(request); if (result.type === 'error') throw new Error(`${request.method}: ${result.message}`); return result; };
    await bidi.subscribe('network.beforeRequestSent');
    const slopeRequests: string[] = [], slopeTile = slopePng(steepTerrain());
    const dem = (event: BidiRequestEvent) => {
        const host = URL.canParse(event.request.url) ? new URL(event.request.url).hostname : '';
        const slope = (Object.values(SLOPE_HOSTS) as string[]).includes(host);
        if (!event.isBlocked || !slope && host !== 'tiles.mapterhorn.com') return;
        if (slope) slopeRequests.push(host);
        void send({ method: 'network.provideResponse', params: { request: event.request.request, statusCode: 200,
            headers: [{ name: 'content-type', value: { type: 'string', value: slope ? 'image/png' : 'image/webp' } }, { name: 'access-control-allow-origin', value: { type: 'string', value: '*' } }],
            body: { type: 'base64', value: (slope ? slopeTile : snowMapDem).toString('base64') } } }).catch(error => networkErrors.push(error.message));
    };
    bidi.on('network.beforeRequestSent', dem); resources.defer('custom Firefox network listener', () => bidi.off('network.beforeRequestSent', dem));
    await send({ method: 'network.addIntercept', params: { phases: ['beforeRequestSent'], urlPatterns: ['tiles.mapterhorn.com', ...Object.values(SLOPE_HOSTS)].map(hostname => ({ type: 'pattern', protocol: 'https', hostname })) } });
    await driver.get(extensionUrl);
    setPng(Buffer.from(await evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256; const context = canvas.getContext('2d')!; context.fillStyle = '#ef2719'; context.fillRect(0, 0, 256, 256); return canvas.toDataURL().split(',')[1]; }), 'base64'));
    const definitions = ['raster', 'geojson', 'mvt'].map(kind => ({ id: `custom:${crypto.randomUUID()}`, revision: 1, name: `Custom ${kind}`, kind,
        source: kind === 'geojson' ? { dataUrl: `${providerOrigin}/data.geojson` } : { tiles: [`${providerOrigin}/{z}/{x}/{y}.${kind === 'mvt' ? 'pbf' : 'png'}`], minNativeZoom: 0, maxNativeZoom: 18, scheme: 'xyz', tileSize: 256 },
        approvedOrigins: [providerOrigin], attribution: { text: 'Fixture data' }, appearance: { opacity: 60,
            rules: kind === 'raster' ? [] : [{ geometry: 'polygon', color: '#26734d', width: 2, radius: 5, fillOpacity: .3, ...kind === 'mvt' ? { sourceLayer: 'trails' } : {} }] } }));
    const setup = await evaluate(async sources => {
        const api = window.browser || window.chrome;
        await api.storage.sync.set({ bpbSettings: { theme: 'dark', showSnotel: false, showWeather: false, showSunMoon: false, enable3dMap: true, terrainCacheLimitMb: 0 } });
        return Promise.all(sources.map(source => api.runtime.sendMessage({ type: 'CUSTOM_OVERLAYS_SAVE', id: source.id, source, expectedRevision: 0 })));
    }, definitions);
    assert.ok(setup.every((reply: { ok?: boolean }) => reply.ok), 'packaged editor setup uses authorized store writes');
    const optionsUrl = extensionUrl.replace('custom-overlay/editor.html', 'options/options.html');
    await driver.get(optionsUrl + '#custom-map-layers');
    await wait(() => evaluate(() => document.querySelectorAll('#custom-layer-list li').length === 3), 'Firefox central layer manager');
    await wait(() => evaluate(() => document.querySelector('.nav-subitem[href="#custom-map-layers"]')?.getAttribute('aria-current') === 'true'), 'Firefox selects the nested custom-layer link');
    assertCustomLayerNavigation(await evaluate(readCustomLayerNavigation));
    await click('#custom-layer-list li:last-child .custom-layer-order button:first-child');
    await wait(() => evaluate(() => document.querySelectorAll('#custom-layer-list li strong')[1]?.textContent === 'Custom mvt'), 'Firefox reorder persisted');
    const moveAgain = await driver.findElement(By.css('#custom-layer-list li:nth-child(2) .custom-layer-order button:first-child'));
    await moveAgain.sendKeys(Key.SPACE);
    await wait(() => evaluate(() => document.querySelector('#custom-layer-list li strong')?.textContent === 'Custom mvt'), 'keyboard reorder persisted');
    assert.equal(await evaluate(() => document.activeElement!.getAttribute('aria-label')), 'Move Custom mvt up');

    await click('#custom-layer-add');
    await driver.switchTo().frame(await driver.findElement(By.css('#custom-layer-dialog iframe')));
    await wait(() => evaluate(() => document.getElementById('form-title')?.textContent === 'Add custom overlay'), 'Options editor initialized');
    const viewportEditor = async (width: number) => {
        await driver.switchTo().defaultContent(); await driver.get('about:blank');
        await setFirefoxContentViewport(driver, { width, height: 800 });
        await driver.get(optionsUrl + '#custom-map-layers');
        await waitFor(() => evaluate(() => ({ width: innerWidth, height: window.innerHeight })), {
            description: `Firefox editor content viewport ${width}x800`, isReady: value => value.width === width && value.height === 800,
        });
        await wait(() => evaluate(() => !(document.getElementById('custom-layer-add') as HTMLButtonElement).disabled), 'editor manager is ready');
        await click('#custom-layer-add');
        await wait(() => evaluate(() => !document.querySelector<HTMLIFrameElement>('#custom-layer-dialog iframe')!.hidden), 'editor frame is visible');
        await driver.switchTo().frame(await driver.findElement(By.css('#custom-layer-dialog iframe')));
        await wait(() => evaluate(() => document.getElementById('form-title')?.textContent === 'Add custom overlay'), 'editor open transaction completes');
    };
    const helpProof = loadingOnly ? { scope: 'not selected' } : await verifyCustomHelp({ evaluate, wait,
        viewport: viewportEditor,
        press: async (selector: string, key: string) => {
            const keys: Record<string, string> = { Tab: Key.TAB, 'Shift+Tab': Key.chord(Key.SHIFT, Key.TAB), Escape: Key.ESCAPE, ArrowDown: Key.ARROW_DOWN, Home: Key.HOME, End: Key.END };
            assert.ok(keys[key], `Unknown help key ${key}`);
            if (selector !== ':focus') await evaluate(target => document.querySelector<HTMLElement>(target)!.focus(), selector);
            await driver.actions().sendKeys(keys[key]).perform();
        },
        zoom: async (factor: number) => {
            await driver.switchTo().defaultContent();
            const size = await evaluate(async nextZoom => { const api = window.browser || window.chrome; const tabs = await api.tabs.query({}); const tab = tabs.find(item => item.url === location.href); await api.tabs.setZoom(tab!.id!, nextZoom);
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); return { width: innerWidth, height: window.innerHeight }; }, factor);
            await driver.switchTo().frame(await driver.findElement(By.css('#custom-layer-dialog iframe'))); return size;
        },
        screenshot: async (name: string) => { if (process.env.BPB_CUSTOM_SCREENSHOTS) { await mkdir(process.env.BPB_CUSTOM_SCREENSHOTS, { recursive: true }); await writeFile(path.join(process.env.BPB_CUSTOM_SCREENSHOTS, `editor-firefox-${name}.png`), await driver.takeScreenshot(), 'base64'); } },
    });
    const editorProof = loadingOnly ? { scope: 'loading-only', editorTransitions: 'not selected' } : await verifyCustomEditor({ evaluate, click, wait, providerOrigin, holdSource, pendingSource,
        hover: async (selector: string) => {
            const element = await driver.findElement(By.css(selector));
            await evaluate(target => document.querySelector(target)!.scrollIntoView({ block: 'center' }), selector);
            assert.equal(await evaluate(target => { const hit = document.querySelector(target)!, rect = hit.getBoundingClientRect(); return hit.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)); }, selector), true, 'hover target is hit-testable');
            await driver.actions({ async: true }).move({ origin: element }).perform();
        },
        press: async (selector: string, key: string) => { const keys: Record<string, string> = { Space: Key.SPACE, Escape: Key.ESCAPE, ArrowDown: Key.ARROW_DOWN }; assert.ok(keys[key], `Unknown editor key: ${key}`); await evaluate(target => document.querySelector<HTMLElement>(target)!.focus(), selector); await driver.actions().sendKeys(keys[key]).perform(); },
        fill: async (selector: string, value: string) => { const input = await driver.findElement(By.css(selector)); await input.clear(); await input.sendKeys(value); },
        viewport: viewportEditor,
        screenshot: async (name: string) => { if (process.env.BPB_CUSTOM_SCREENSHOTS) { await mkdir(process.env.BPB_CUSTOM_SCREENSHOTS, { recursive: true }); await writeFile(path.join(process.env.BPB_CUSTOM_SCREENSHOTS, `editor-firefox-${name}.png`), await driver.takeScreenshot(), 'base64'); } } });
    console.log(JSON.stringify({ verification: 'custom-overlay-editor', browser: 'Firefox', hidden: true, ...editorProof, helpProof }));
    await click('#cancel'); await driver.switchTo().defaultContent(); await click('#custom-layer-add');
    await driver.switchTo().frame(await driver.findElement(By.css('#custom-layer-dialog iframe')));
    await wait(() => evaluate(() => (document.getElementById('name') as HTMLInputElement).value === ''), 'fresh editor after verification');
    assert.equal(await evaluate(() => document.querySelectorAll('#library button').length), 0, 'Firefox embedded editor has no duplicate manager');
    await (await driver.findElement(By.id('name'))).sendKeys('Options Firefox source');
    await (await driver.findElement(By.id('url'))).sendKeys(`${providerOrigin}/{z}/{x}/{y}.png`);
    await click('#save'); await wait(() => evaluate(() => document.getElementById('feedback')!.textContent!.includes('Saved on this device')), 'Firefox manager saves layer');
    await click('#cancel'); await driver.switchTo().defaultContent();
    await wait(() => evaluate(() => document.querySelectorAll('#custom-layer-list li').length === 4), 'manager updates after save');
    const removeSelector = '#custom-layer-list li:last-child';
    await click(removeSelector + ' .custom-layer-actions > button:last-child'); await click(removeSelector + ' .custom-layer-remove button:first-of-type');
    await wait(() => evaluate(() => document.querySelectorAll('#custom-layer-list li').length === 3), 'manager removes layer');
    await evaluate(() => { document.documentElement.dataset.bpbTheme = 'dark'; });
    await driver.manage().window().setRect({ width: 480, height: 900 });
    await evaluate(() => document.getElementById('custom-map-layers')!.scrollIntoView());
    assert.ok(await evaluate(() => { const panel = document.getElementById('custom-map-layers')!; return panel.scrollWidth <= panel.clientWidth; }), 'Firefox Options layer list fits');
    assert.deepEqual(await evaluate(() => ['html', '.content', '.side-nav'].map(selector => getComputedStyle(document.querySelector(selector)!).overscrollBehaviorY)), ['none', 'none', 'none']);
    assert.notEqual(await evaluate(() => getComputedStyle(document.documentElement).backgroundColor), 'rgba(0, 0, 0, 0)');
    await evaluate(() => document.querySelector('.content')!.scrollTo({ top: 0, behavior: 'instant' }));
    const scrollTarget = await evaluate(() => { const rect = document.querySelector('.content')!.getBoundingClientRect(); return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + 30) }; });
    await wheel(scrollTarget.x, scrollTarget.y, -1200);
    assert.equal(await evaluate(() => document.querySelector('.content')!.scrollTop), 0);
    await wheel(scrollTarget.x, scrollTarget.y, 300);
    await wait(() => evaluate(() => document.querySelector('.content')!.scrollTop > 0), 'normal panel scrolling remains available');
    await evaluate(() => { const content = document.querySelector('.content')!; content.scrollTo({ top: content.scrollHeight, behavior: 'instant' }); });
    await wheel(scrollTarget.x, scrollTarget.y, 1200);
    assert.ok(await evaluate(() => { const content = document.querySelector('.content')!; return Math.abs(content.scrollTop - (content.scrollHeight - content.clientHeight)) <= 1 && scrollY === 0; }));
    await evaluate(() => document.getElementById('custom-map-layers')!.scrollIntoView());
    if (process.env.BPB_CUSTOM_SCREENSHOTS) { await mkdir(process.env.BPB_CUSTOM_SCREENSHOTS, { recursive: true }); await writeFile(path.join(process.env.BPB_CUSTOM_SCREENSHOTS, 'custom-options-firefox-dark.png'), await driver.takeScreenshot(), 'base64'); }
    await driver.get(`${origin}/map/MasterMap.aspx?t=G&gt=rc`);
    await send({ method: 'browsingContext.setViewport', params: { context: await driver.getWindowHandle(), viewport: { width: 1000, height: 760 } } });
    await wait(() => driver.findElements(By.css('.bpb-layers-trigger')).then(elements => elements.length === 1), 'native overlay control');
    await click('.bpb-layers-trigger');
    for (const source of definitions) await click(`input[aria-label="${source.name}"]`);
    const ready = () => evaluate(() => [...document.querySelectorAll<HTMLElement>('.bpb-custom-source .bpb-layers-row')].filter(element => element.innerText.includes('60%')).length === 3);
    await wait(ready, 'all native custom overlays loaded');
    assert.ok(await evaluate(() => [...document.querySelectorAll<HTMLCanvasElement>('[class*="leaflet-bpb-custom-overlay-"] canvas')].some(canvas => [...canvas.getContext('2d')!.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data].at(-1)! > 0)), 'native overlay pixels');
    const row = '.bpb-custom-source:has(input[aria-label="Custom mvt"])';
    await click(`${row} .bpb-layers-disclosure`);
    deny(true); await click(`${row} .bpb-custom-actions button:not([data-bpb-private-layer])`);
    await wait(() => evaluate(selector => document.querySelector(`${selector} .bpb-custom-feedback`)!.textContent!.includes('CORS'), row), 'actual missing CORS header is reported');
    const geometry = () => evaluate(selector => { const rect = document.querySelector(`${selector} .bpb-custom-actions`)!.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scroll: scrollY }; }, row);
    const before = await geometry(); deny(false);
    await (await driver.findElement(By.css(`${row} .bpb-custom-actions button:not([data-bpb-private-layer])`))).sendKeys(Key.SPACE);
    await wait(ready, 'Firefox keyboard retry recovers'); const after = await geometry();
    for (const key of Object.keys(before) as (keyof typeof before)[]) assert.ok(Math.abs(before[key] - after[key]) <= 1, `Firefox retry ${key} remains stable`);
    await evaluate(() => { document.documentElement.dataset.bpbTheme = 'dark'; });
    const mapWindow = await driver.getWindowHandle(), beforeWindows = await driver.getAllWindowHandles();
    await click('.bpb-layers-add');
    await wait(async () => (await driver.getAllWindowHandles()).length > beforeWindows.length, 'map link opens Settings');
    const settingsWindow = (await driver.getAllWindowHandles()).find(handle => !beforeWindows.includes(handle))!;
    await driver.switchTo().window(settingsWindow);
    await wait(async () => (await driver.getCurrentUrl()).endsWith('options/options.html#custom-map-layers'), 'fixed Settings destination');
    await wait(() => evaluate(() => document.querySelectorAll('#custom-layer-list li').length === 3), 'saved library available from map link');
    assert.equal(await evaluate(() => document.documentElement.dataset.bpbTheme), 'dark');
    await driver.manage().window().setRect({ width: 480, height: 900 });
    await click('#custom-layer-add');
    await driver.switchTo().frame(await driver.findElement(By.css('#custom-layer-dialog iframe')));
    await wait(() => evaluate(() => document.getElementById('form-title')?.textContent === 'Add custom overlay'), 'Settings editor ready');
    assert.equal(await evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY), 'none');
    assert.ok(await evaluate(() => document.documentElement.scrollWidth <= innerWidth && getComputedStyle(document.body).color !== 'rgb(26, 26, 26)'), 'narrow dark Settings editor fits');
    const screenshots = process.env.BPB_CUSTOM_SCREENSHOTS;
    if (screenshots) { await mkdir(screenshots, { recursive: true }); await writeFile(path.join(screenshots, 'custom-editor-firefox-narrow.png'), await driver.takeScreenshot(), 'base64'); }
    await click('#cancel'); await driver.switchTo().defaultContent(); await driver.close(); await driver.switchTo().window(mapWindow);
    await driver.get(`${origin}/map/BigMap.aspx?t=A&d=2296&c=900001`);
    await send({ method: 'browsingContext.setViewport', params: { context: await driver.getWindowHandle(), viewport: { width: 1000, height: 760 } } });
    await wait(() => driver.findElements(By.css('.bpb-layers-trigger')).then(elements => elements.length === 1), 'parent map owns one control');
    await click('.bpb-layers-trigger'); for (const source of definitions) await click(`input[aria-label="${source.name}"]`);
    await wait(() => driver.findElements(By.id('bpb-terrain-toggle')).then(elements => elements.length > 0), '3D toggle');
    await driver.switchTo().frame(await driver.findElement(By.id('if')));
    await evaluate(() => { window.mapsPlaceholder.setZoom(12, { animate: false }); });
    await driver.switchTo().defaultContent();
    await click('#bpb-terrain-toggle');
    if ((await driver.findElements(By.css('.bpb-terrain-consent-primary'))).length) await click('.bpb-terrain-consent-primary');
    await waitFor(() => evaluate(() => [...document.querySelectorAll<HTMLElement>('.bpb-custom-source .bpb-layers-row')].map(element => element.innerText)), {
        description: 'all custom overlays loaded in real Firefox terrain', timeoutMs: 30000,
        isReady: rows => rows.filter(text => text.includes('60%')).length === 3,
    });
    await driver.switchTo().frame(await driver.findElement(By.id('bpb-terrain-frame')));
    const renderer = await evaluate((): string | null | undefined => { const gl = document.querySelector<HTMLCanvasElement>('canvas.maplibregl-canvas')?.getContext('webgl2'); const extension = gl?.getExtension('WEBGL_debug_renderer_info'); return extension && gl!.getParameter(extension.UNMASKED_RENDERER_WEBGL); });
    assert.ok(renderer && !/swiftshader|software|llvmpipe/i.test(renderer), `Firefox hardware renderer required: ${renderer}`);
    await driver.switchTo().defaultContent();
    if (screenshots) await writeFile(path.join(screenshots, 'custom-terrain-firefox.png'), await driver.takeScreenshot(), 'base64');
    let settings = '';
    const slopeSource = await verifySlopeSourceSwitch({ requests: slopeRequests, evaluate, click, wait,
        choose: async source => {
            const map = await driver.getWindowHandle(), openTabs = await driver.getAllWindowHandles();
            await click('a[data-bpb-map-settings]');
            if (!settings) {
                await wait(async () => (await driver.getAllWindowHandles()).length > openTabs.length, 'Change source opens Settings');
                settings = (await driver.getAllWindowHandles()).find(handle => !openTabs.includes(handle))!;
            }
            await driver.switchTo().window(settings);
            await wait(async () => (await driver.getCurrentUrl()).endsWith('options/options.html#map-chart-map'), 'fixed map controls destination');
            await wait(() => evaluate(() => document.querySelector<HTMLInputElement>('#slope-source input')?.disabled === false), 'slope source is ready');
            await click(`#slope-source input[value="${source}"]`);
            await wait(() => evaluate(() => document.getElementById('status')!.textContent === 'Slope source saved.'), 'slope source saved');
            if (screenshots) await writeFile(path.join(screenshots, `slope-source-firefox-${source}.png`), await driver.takeScreenshot(), 'base64');
            await driver.switchTo().window(map);
        } });
    await click('.bpb-layers-trigger');
    const stats = await verifyMapStats({ requests: slopeRequests, evaluate, click, wait,
        context: (x, y) => driver.actions({ async: true }).move({ x: Math.round(x), y: Math.round(y) }).contextClick().perform(),
        escape: () => driver.actions({ async: true }).sendKeys(Key.ESCAPE).perform(),
        focusMap: surface => evaluate(name => { const frame = document.querySelector<HTMLIFrameElement>(name === '3D' ? '#bpb-terrain-frame' : '#if')!; frame.focus(); if (name === '2D') frame.contentDocument!.getElementById('map')!.focus(); }, surface),
        screenshot: async name => { if (screenshots) await writeFile(path.join(screenshots, `${name}-firefox.png`), await driver.takeScreenshot(), 'base64'); } });
    assert.ok(origins.has(origin) && [...origins].some(value => value?.startsWith('moz-extension://')), 'both real request origins reached the provider');
    assert.deepEqual(networkErrors, []);
    console.log(JSON.stringify({ verification: 'custom-overlays-firefox', scope: loadingOnly ? 'loading-only' : 'full', browser: (await driver.getCapabilities()).getBrowserVersion(), hidden: true, renderer, slopeSource, stats, requests: requests.length, nativePixels: true, vectorWorkers: true, corsRecovery: true, keyboardRetry: true, scrollBoundaries: true }));
}
