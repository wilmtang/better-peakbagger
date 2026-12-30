// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Hidden, real unpacked extension on a disposable HTTPS Peakbagger fixture.
/* global chrome */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBrowserFixtureServer, readSunCalculatorGeometry } from './browser-verification-fixtures.mts';
import { createResourceStack } from './resource-stack.mts';
import { createVerificationRoot, launchVerificationChrome, PEAKBAGGER_HOST_RULE } from './verification-launch.mts';
import { moonPhaseLabel } from '../src/sun/sun-position.ts';

// Page functions run in the fixture document; these type-only globals are erased.
type PageValue = ReturnType<typeof JSON.parse>;
declare const document: PageValue, window: PageValue;
const MOON_PHASE_NAMES = Array.from({ length: 8 }, (_, index) => moonPhaseLabel(index / 8));

if (process.argv.length > 2) throw new Error('Usage: node scripts/verify-peak-map-layout.mts');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifacts = process.env.BPB_VERIFY_PEAK_LAYOUT_ARTIFACTS;
const resources = createResourceStack();
let primaryError: unknown = null;
try {
    const profile = await createVerificationRoot(resources, 'bpb-peak-layout-', 'peak layout profile');
    const fixture = await createBrowserFixtureServer({ temporaryRoot: profile } as never);
    resources.defer('peak layout fixture', () => fixture.close());
    const context = await launchVerificationChrome(resources, 'peak layout browser', profile, {
        ignoreDefaultArgs: ['--enable-unsafe-swiftshader'], viewport: { width: 1280, height: 1000 },
        trustArgs: fixture.chromeTrustArgs, extension: path.join(root, 'dist'), hosts: [PEAKBAGGER_HOST_RULE],
    });
    // Sun geometry and native map resizing are offline checks. Unrelated
    // default weather/catalog readers must not turn them into live probes.
    await context.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.hostname === 'www.peakbagger.com' && url.port === String(fixture.port) ? route.continue() : route.abort();
    });
    console.log(`Hidden Chrome ${context.browser()!.version()}; disposable profile ${profile}`);
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`https://www.peakbagger.com:${fixture.port}/Peak.aspx?pid=2829`);
    await page.locator('.bpb-sun-calculator__panel').waitFor({ state: 'visible' });
    // Representative native table sizing without a 760px mobile minimum.
    await page.addStyleTag({ content: 'body { margin: 12px; } table { max-width: 100%; }' });
    if (artifacts) await mkdir(artifacts, { recursive: true });

    const readBounds = () => page.evaluate(() => {
        const rect = (element: PageValue) => {
            const box = element.getBoundingClientRect();
            return { x: box.x + window.scrollX, y: box.y + window.scrollY, width: box.width, height: box.height };
        };
        return {
            map: rect(document.querySelector('#bpb-map-viewport')),
            sun: rect(document.querySelector('.bpb-sun-calculator')),
            link: rect(Array.from(document.querySelectorAll('a')).find((link: PageValue) => link.textContent.includes('Full Screen Map'))),
        };
    });
    // Both worlds on this page read the packaged time zone borders. Without them
    // the clock is only an estimate.
    assert.match(await page.locator('.bpb-sun-calculator__header-zone').textContent() ?? '', /^P[SD]T$/, 'Mount Shuksan keeps Pacific time');
    const bordersLoaded = (file: string) => Promise.all((['MAIN', 'ISOLATED'] as const).map(world => worker.evaluate(async ([name, target]) => {
        const [tab] = await chrome.tabs.query({ url: `https://www.peakbagger.com/${name}*` });
        const [found] = await chrome.scripting.executeScript({ target: { tabId: tab.id! }, world: target as 'MAIN' | 'ISOLATED', func: () => 'BPBTimeZones' in globalThis });
        return found.result;
    }, [file, world])));
    assert.deepEqual(await bordersLoaded('Peak.aspx'), [true, true], 'both worlds of a Peak page receive the borders');
    for (const file of ['climber/ascent.aspx', 'climber/ascentedit.aspx']) {
        const other = await context.newPage();
        await other.goto(`https://www.peakbagger.com:${fixture.port}/${file}?aid=1`);
        assert.deepEqual(await bordersLoaded(file), [true, true], `both worlds of ${file} receive the borders`);
        await other.close();
    }
    for (const theme of ['light', 'dark']) {
        await worker.evaluate(value => chrome.storage.sync.set({ bpbSettings: {
            theme: value, enable3dMap: true, showSunMoon: true,
        } }), theme);
        await page.waitForFunction(value => document.querySelector('.bpb-sun-calculator').dataset.theme === value, theme);
        for (const width of [1280, 780, 640, 390, 320]) {
            await page.setViewportSize({ width, height: 1000 });
            const bounds = await readBounds();
            assert.ok(bounds.map.x >= 0 && bounds.map.x + bounds.map.width <= width, `map overflow: ${JSON.stringify(bounds.map)}`);
            assert.ok(bounds.sun.height < (bounds.sun.width >= 750 ? 180 : bounds.sun.width >= 480 ? 250 : bounds.sun.width > 343 ? 300 : 330), JSON.stringify(bounds));
            for (const date of ['2026-06-21', '2026-12-21']) {
                await page.locator('.bpb-sun-calculator__date').fill(date);
                await page.locator('.bpb-sun-calculator__date').dispatchEvent('change');
                for (const [minute, clock] of [[0, '12:00 AM'], [720, '12:00 PM'], [1439, '11:59 PM']]) {
                    await page.locator('.bpb-sun-calculator__time').evaluate((slider: PageValue, value: number) => {
                        slider.value = String(value);
                        slider.dispatchEvent(new Event('input', { bubbles: true }));
                    }, minute as never);
                    await page.waitForFunction(value => document.querySelector('.bpb-sun-calculator__clock').textContent === value
                        && document.querySelector('.bpb-sun-calculator__time').getAttribute('aria-valuetext').startsWith(`${value} `), clock);
                    const geometry = await page.evaluate(readSunCalculatorGeometry);
                    assert.deepEqual(geometry.overflowingText, [], `${theme}/${width}/${date}/${minute}: ${JSON.stringify(geometry)}`);
                    assert.deepEqual(geometry.overflowingContainers, [], JSON.stringify(geometry));
                    assert.deepEqual(await readBounds(), bounds, `date/time moved content at ${theme}/${width}`);
                }
            }
            // Dates reach only some phases; every name must fit the narrowest column.
            const clippedPhases = await page.locator('.bpb-sun-calculator__moon-phase').evaluate((value: PageValue, names: string[]) => {
                const label = value.querySelector('.bpb-sun-calculator__moon-name')!, original = label.textContent;
                const clipped = names.filter((name: string) => { label.textContent = name; return value.scrollWidth > value.clientWidth + 1; });
                label.textContent = original;
                return clipped;
            }, MOON_PHASE_NAMES as never);
            assert.deepEqual(clippedPhases, [], `${theme}/${width}: moon phase names must not clip`);
            assert.ok(await page.locator('.bpb-sun-calculator__time').evaluate(slider => slider.getBoundingClientRect().height >= 44));
            if (artifacts) await page.locator('.bpb-sun-calculator').screenshot({ path: path.join(artifacts, `sun-${theme}-${width}.png`) });
            console.log(`${theme}/${width}: Sun & Moon ${bounds.sun.height}px; no overflow or date/time movement`);
        }
    }
    await page.setViewportSize({ width: 1280, height: 1000 });
    const handle = page.locator('#bpb-map-resize-handle');
    await handle.waitFor({ state: 'visible' });
    const native = page.locator('#Gmap');
    const initial = (await native.boundingBox())!;
    assert.equal(initial.height, 425, 'the compact rail leaves the native content height intact');
    await native.evaluate((frame: PageValue) => {
        const map = frame.contentWindow.mapsPlaceholder;
        map.resizeCalls = 0;
        map.invalidateSize = () => map.resizeCalls++;
    });
    await handle.focus();
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => document.querySelector('#Gmap').getBoundingClientRect().height === 435);
    const sunBefore = (await readBounds()).sun;
    const grip = (await handle.boundingBox())!;
    const point = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x - 50, point.y + 40, { steps: 12 });
    const dragged = (await handle.boundingBox())!;
    assert.ok(Math.abs(dragged.x - grip.x + 50) < 1, `the centered resize edge follows the pointer: ${JSON.stringify({ grip, dragged, map: (await readBounds()).map })}`);
    assert.ok(Math.abs(dragged.y - grip.y - 40) < 1, 'vertical resize follows the pointer');
    assert.equal((await readBounds()).sun.height, sunBefore.height, 'resizing the map cannot reshape Sun & Moon');
    await page.mouse.up();
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('pbPeakMapViewport.v1')!));
    assert.equal(saved.height, 475);
    await page.waitForFunction(() => document.querySelector('#Gmap').contentWindow.mapsPlaceholder.resizeCalls > 0);
    let previousWidth = 802;
    await page.setViewportSize({ width: previousWidth, height: 1000 });
    let previousMap = (await readBounds()).map;
    for (const width of [801, 800, 799, 790, 789, 780, 779, 760, 759]) {
        await page.setViewportSize({ width, height: 1000 });
        const map = (await readBounds()).map;
        assert.ok(Math.abs(map.x - previousMap.x) <= Math.abs(width - previousWidth) / 2 + 1,
            `window sizing jumped the map: ${JSON.stringify({ previousWidth, width, previousMap, map })}`);
        assert.equal(map.height, previousMap.height);
        previousWidth = width;
        previousMap = map;
    }
    await page.setViewportSize({ width: 1280, height: 1000 });
    const beforeReload = await readBounds();
    await page.reload();
    await page.locator('#bpb-map-resize-handle').waitFor({ state: 'visible' });
    await page.addStyleTag({ content: 'body { margin: 12px; } table { max-width: 100%; }' });
    assert.deepEqual((await readBounds()).map, beforeReload.map, 'the chosen dimensions survive reload');
    await page.locator('#bpb-map-resize-handle').dblclick();
    assert.equal(await page.evaluate(() => localStorage.getItem('pbPeakMapViewport.v1')), null);
    assert.equal((await native.boundingBox())!.height, 425);
    if (artifacts) await page.locator('#bpb-map-viewport').screenshot({ path: path.join(artifacts, 'peak-map-resize.png') });
    console.log('Peak resize: keyboard, centered drag, smooth window sizing, Leaflet invalidation, stable panel, reload, and reset passed');
    assert.deepEqual(errors, []);
} catch (error) {
    primaryError = error;
}
await resources.dispose(primaryError as never);
