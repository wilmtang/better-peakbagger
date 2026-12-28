// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Real unpacked extension; masked Peakbagger HTML, GPX and map APIs.
/// <reference lib="dom" />
/// <reference types="chrome" />
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBrowserFixtureServer, projectRoot } from './browser-verification-fixtures.mts';
import { assertChromeLaunchAllowed } from './chrome-launch-guard.mts';
import { createResourceStack } from './resource-stack.mts';
import { suspectSegments, segmentsGpx } from '../test/helpers/suspect-gpx.mts';
import { localAsUtcGpx } from '../test/helpers/local-as-utc-gpx.mts';
import { createVerificationRoot, launchVerificationChrome, PEAKBAGGER_HOST_RULE } from './verification-launch.mts';

type Box = { x: number; y: number; width: number; height: number };
type HeaderState = Record<'header' | 'controls' | 'stats' | 'legend' | 'chart' | 'following' | 'panel', Box> & {
    scroll: number; viewport: { width: number; height: number }; theme: string | undefined; background: string; overflow: (string | null)[]; fits: boolean;
};
// Browser-neutral: Chrome passes Playwright, the Firefox caller WebDriver.
export interface GpxHeaderDriver {
    evaluate: <T>(fn: () => T) => Promise<Awaited<T>>;
    resize(width: number, height: number): Promise<unknown>;
    click(selector: string): Promise<unknown>;
    press(selector: string, key: string): Promise<unknown>;
    wait(fn: () => unknown): Promise<unknown>;
    screenshot?: ((name: string) => Promise<unknown>) | null;
    setTheme?: (theme: string) => Promise<unknown>;
    checkCoordinateUnits?: boolean;
    expectClockNotice?: boolean;
}
interface HeaderProbe { __gpxHeaderProbe: { samples: HeaderState[]; running: boolean } }

export async function verifyGpxHeader({ evaluate, resize, click, press, wait, screenshot, setTheme, checkCoordinateUnits = false, expectClockNotice = false }: GpxHeaderDriver) {
    await wait(() => /^Interactive Stats:/.test(document.querySelector('.bpb-gpx-stats')?.textContent || ''));
    const original = await evaluate(() => {
        const panel = document.querySelector<HTMLElement>('#bpb-gpx-analysis')!;
        return { theme: panel.dataset.theme, fontSize: panel.style.fontSize };
    });
    const read = (): HeaderState => {
        const box = (element: Element | null): Box => {
            const r = element!.getBoundingClientRect();
            return { x: r.x + window.scrollX, y: r.y + window.scrollY, width: r.width, height: r.height };
        };
        const panel = document.querySelector<HTMLElement>('#bpb-gpx-analysis')!;
        const header = panel.querySelector('.bpb-gpx-header')!;
        const controls = panel.querySelector('.bpb-gpx-controls');
        return {
            header: box(header), controls: box(controls), stats: box(panel.querySelector('.bpb-gpx-stats')),
            legend: box(panel.querySelector('.bpb-gpx-chart-legend')), chart: box(panel.querySelector('canvas')),
            following: box(panel.querySelector('.bpb-gpx-coordinate-controls')), panel: box(panel),
            scroll: window.scrollY,
            viewport: { width: innerWidth, height: innerHeight },
            theme: panel.dataset.theme, background: getComputedStyle(panel).backgroundColor,
            overflow: [...header.querySelectorAll('select, label, .bpb-gpx-timing > span, .bpb-gpx-point-count, .bpb-gpx-segment-disclosure')].filter(element => {
                const r = element.getBoundingClientRect(), p = panel.getBoundingClientRect();
                return r.left < p.left || r.right > p.right + 1 || element.scrollWidth > element.clientWidth + 1;
            }).map(element => element.textContent),
            fits: panel.getBoundingClientRect().right <= innerWidth + 1,
        };
    };
    let cases = 0;
    const themes = setTheme ? ['light', 'dark'] : [original.theme as string];
    for (const theme of themes) {
        await setTheme?.(theme);
        for (const [width, scale] of [[1600, 1], [800, 1], [390, 1], [390, 2]] as const) {
            await resize(width, 900);
            await evaluate(new Function(`document.querySelector('#bpb-gpx-analysis').style.fontSize = '${16 * scale}px';`) as () => void);
            await wait(() => document.querySelector('canvas')!.getBoundingClientRect().width > 0);
            const state = await evaluate(read);
            await screenshot?.(`${theme}-${width}-text${scale}`);
            assert.equal(state.theme, theme);
            assert.deepEqual(state.viewport, { width, height: 900 }, 'header checks must use the requested content viewport');
            assert.equal(state.background, theme === 'dark' ? 'rgb(35, 38, 42)' : 'rgb(250, 250, 250)');
            assert.ok(state.fits, `${theme}/${width}/${scale}: panel overflow: ${JSON.stringify(state)}`);
            assert.deepEqual(state.overflow, [], `${theme}/${width}/${scale}: clipped header content`);
            if (width === 1600) {
                assert.ok(Math.abs(state.controls.y - state.stats.y) <= 4,
                    `controls and summary must share a row: ${JSON.stringify(state)}`);
                assert.ok(state.header.height <= 100, `compact header exceeded 100px: ${JSON.stringify(state)}`);
            }
            // Sample every painted frame: toggling a chart series must leave
            // controls, surrounding content and reading position anchored.
            await evaluate(async () => {
                const button = document.querySelector<HTMLElement>('.bpb-gpx-chart-legend button')!;
                button.scrollIntoView({ block: 'center' });
                button.focus({ preventScroll: true });
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            });
            await evaluate(new Function(`
                const read = (${read.toString()});
                window.__gpxHeaderProbe = { samples: [read()], running: true };
                const sample = () => {
                    if (!window.__gpxHeaderProbe.running) return;
                    window.__gpxHeaderProbe.samples.push(read());
                    requestAnimationFrame(sample);
                };
                requestAnimationFrame(sample);
            `) as () => void);
            await press('.bpb-gpx-chart-legend button:first-child', 'Enter');
            await wait(() => document.querySelector('.bpb-gpx-chart-legend button')!.getAttribute('aria-pressed') === 'false');
            await click('.bpb-gpx-chart-legend button:first-child');
            await wait(() => document.querySelector('.bpb-gpx-chart-legend button')!.getAttribute('aria-pressed') === 'true');
            const samples = await evaluate(async () => {
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const probe = (window as unknown as HeaderProbe).__gpxHeaderProbe;
                probe.running = false;
                return probe.samples;
            });
            for (const sample of samples) {
                assert.equal(sample.scroll, samples[0].scroll, 'legend changed document scroll');
                for (const region of ['header', 'controls', 'legend', 'chart', 'following', 'panel'] as const) {
                    for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(
                        Math.abs(sample[region][key] - samples[0][region][key]) <= 1,
                        `${theme}/${width}/${scale}: ${region}.${key} moved during legend interaction`);
                }
            }
            const focus = await evaluate(() => ({
                legend: document.activeElement!.matches('.bpb-gpx-chart-legend button'),
            }));
            assert.ok(focus.legend, 'series activation must retain focus');
            console.log(`${theme}/${width}/text${scale}: ${state.header.height}px header, readable controls, stable series toggles`);
            cases++;
        }
    }
    assert.equal(cases, themes.length * 4);
    await evaluate(new Function(`
        const original = ${JSON.stringify(original)};
        const panel = document.querySelector('#bpb-gpx-analysis');
        panel.style.fontSize = original.fontSize;
    `) as () => void);
    if (await evaluate(() => Boolean(document.querySelector('.bpb-gpx-segment-disclosure')))) {
        await resize(390, 900);
        await click('.bpb-gpx-segment-disclosure');
        const sourceAction = () => evaluate(() => {
            const r = document.querySelector('.bpb-gpx-segment-view')!.getBoundingClientRect();
            return { x: r.x + window.scrollX, y: r.y + window.scrollY, width: r.width, height: r.height };
        });
        const before = await sourceAction();
        await click('.bpb-gpx-segment-view');
        await wait(() => /Use interpreted view/.test(document.querySelector('.bpb-gpx-segment-view')!.textContent || ''));
        const after = await sourceAction();
        for (const key of Object.keys(before) as (keyof typeof before)[]) assert.ok(Math.abs(before[key] - after[key]) <= 1,
            `narrow source-view action ${key}: ${before[key]} → ${after[key]}`);
        await click('.bpb-gpx-segment-view');
        await wait(() => /Show all source segments/.test(document.querySelector('.bpb-gpx-segment-view')!.textContent || ''));
        await click('.bpb-gpx-segment-disclosure');
    }
    assert.equal(await evaluate(() => document.querySelector<HTMLElement>('.bpb-gpx-clock-notice')!.hidden), !expectClockNotice,
        'the time zone notice must appear only for the mislabelled GPX');
    if (expectClockNotice) {
        // The site dark theme restyles buttons, so prove the choice still shows
        // without the focus ring.
        for (const theme of themes) {
            await setTheme?.(theme);
            const [recorded, local] = await evaluate(() => {
                (document.activeElement as HTMLElement | null)?.blur();
                return [...document.querySelectorAll('.bpb-gpx-clock-choice button')].map(button => getComputedStyle(button).borderTopColor);
            });
            assert.notEqual(recorded, local, `${theme}: the chosen start time must look chosen`);
            await screenshot?.(`local-time-choice-${theme}`);
        }
        // Real Chart.js drops visibility with the dataset objects it replaces.
        const pressed = () => evaluate(() => [...document.querySelectorAll('.bpb-gpx-chart-legend button')].map(button => button.getAttribute('aria-pressed')));
        await click('.bpb-gpx-chart-legend button:first-child');
        assert.deepEqual(await pressed(), ['false', 'true']);
        await click('[data-reading="local"]');
        assert.deepEqual(await pressed(), ['false', 'true'], 'a redraw must keep the series the reader hid');
        await click('[data-reading="recorded"]');
        await click('.bpb-gpx-chart-legend button:first-child');
        assert.deepEqual(await pressed(), ['true', 'true']);
        for (const [width, scale] of [[1600, 1], [800, 1], [390, 1], [390, 2]] as const) {
            await resize(width, 900);
            await evaluate(new Function(`document.querySelector('#bpb-gpx-analysis').style.fontSize = '${16 * scale}px';`) as () => void);
            const layout = () => evaluate(() => {
                const panel = document.querySelector('#bpb-gpx-analysis')!;
                const box = (selector: string) => {
                    const r = panel.querySelector(selector)!.getBoundingClientRect();
                    return [r.x + window.scrollX, r.y + window.scrollY, r.width, r.height];
                };
                const notice = panel.querySelector('.bpb-gpx-clock-notice')!;
                return {
                    boxes: { local: box('[data-reading="local"]'), recorded: box('[data-reading="recorded"]'), notice: box('.bpb-gpx-clock-notice'), stats: box('.bpb-gpx-stats'), times: box('.bpb-gpx-timing'), chart: box('canvas') },
                    scroll: window.scrollY,
                    clipped: [...notice.querySelectorAll('p, button')].some(element => element.scrollWidth > element.clientWidth + 1),
                    focused: (document.activeElement as HTMLElement | null)?.dataset.reading,
                };
            });
            await evaluate(() => {
                const button = document.querySelector<HTMLElement>('[data-reading="local"]')!;
                button.scrollIntoView({ block: 'center' });
                button.focus({ preventScroll: true });
            });
            // The map column and Chart.js follow a resize asynchronously, so
            // start from a layout that has held still, not from the first one.
            await evaluate(() => { delete document.documentElement.dataset.settle; });
            await wait(() => {
                const root = document.documentElement;
                const [previous, count] = (root.dataset.settle || '|0').split('|');
                const now = [...document.querySelectorAll('#bpb-gpx-analysis canvas, .bpb-gpx-clock-notice button, #bpb-map-viewport')]
                    .map(element => element.getBoundingClientRect()).map(r => [r.x, r.y, r.width, r.height]).join();
                const held = now === previous ? Number(count) + 1 : 0;
                root.dataset.settle = `${now}|${held}`;
                return held >= 20;
            });
            const before = await layout();
            assert.equal(before.clipped, false, `${width}/${scale}: clipped time zone notice`);
            const unchanged = async (label: string, reading: string) => {
                const after = await layout();
                assert.equal(after.focused, reading, `${width}/${scale}: ${label} lost focus`);
                assert.equal(after.clipped, false, `${width}/${scale}: ${label} clipped the notice`);
                for (const region of ['local', 'recorded', 'notice', 'stats', 'times', 'chart'] as const) after.boxes[region].forEach((value, index) => assert.ok(
                    Math.abs(value - before.boxes[region][index]) <= 1,
                    `${width}/${scale}: ${label} moved ${region}: ${before.boxes[region]} → ${after.boxes[region]}`));
                assert.equal(after.scroll, before.scroll, `${width}/${scale}: ${label} scrolled the page`);
            };
            await press('[data-reading="local"]', 'Enter');
            await wait(() => /Start time: 08:18 AM/.test(document.querySelector('.bpb-gpx-timing')!.textContent || ''));
            await unchanged('reading as local', 'local');
            // An element screenshot may scroll; put the page back before undo.
            await screenshot?.(`local-time-${width}-text${scale}`);
            await evaluate(new Function(`window.scrollTo(0, ${before.scroll});`) as () => void);
            await click('[data-reading="recorded"]');
            await wait(() => /Start time: 12:18 AM/.test(document.querySelector('.bpb-gpx-timing')!.textContent || ''));
            await unchanged('reading as recorded', 'recorded');
            console.log(`time zone notice ${width}/text${scale}: stable in both readings`);
        }
        await evaluate(new Function(`document.querySelector('#bpb-gpx-analysis').style.fontSize = ${JSON.stringify(original.fontSize)};`) as () => void);
    }
    if (checkCoordinateUnits) {
        await press('#bpb-gpx-analysis canvas', 'ArrowRight');
        const originalUnits = await evaluate(() => {
            const units = document.getElementById('bpb-gpx-units') as HTMLSelectElement, previous = units.value;
            units.value = 'imperial'; units.dispatchEvent(new Event('change'));
            return previous;
        });
        await wait(() => /(?:miles|ft)/.test(document.getElementById('bpb-gpx-coordinate-status')!.textContent || ''));
        await evaluate(new Function(`const units = document.getElementById('bpb-gpx-units'); units.value = ${JSON.stringify(originalUnits)}; units.dispatchEvent(new Event('change'));`) as () => void);
    }

}

async function main() {
    assert.equal(process.argv.length, 2, 'Usage: node scripts/verify-gpx-header.mts');
    assertChromeLaunchAllowed();
    const resources = createResourceStack();
    let primaryError: unknown = null;
    try {
        const profile = await createVerificationRoot(resources, 'bpb-gpx-header-', 'GPX header profile');
        const fixture = await createBrowserFixtureServer({ temporaryRoot: profile,
            analyzerGpxByCase: { suspect: segmentsGpx(suspectSegments()), 'local-as-utc': localAsUtcGpx } } as never);
        resources.defer('GPX header fixture', () => fixture.close());
        const context = await launchVerificationChrome(resources, 'GPX header browser', profile, {
            ignoreDefaultArgs: ['--enable-unsafe-swiftshader'],
            viewport: { width: 1600, height: 900 },
            trustArgs: fixture.chromeTrustArgs, extension: path.join(projectRoot, 'dist'), hosts: [PEAKBAGGER_HOST_RULE],
        });
        console.log(`Hidden Chrome ${context.browser()!.version()}; disposable profile ${profile}; native 2D canvas`);
        const page = await context.newPage();
        const artifacts = process.env.BPB_VERIFY_GPX_HEADER_ARTIFACTS;
        if (artifacts) await mkdir(artifacts, { recursive: true });
        for (const variant of ['success', 'suspect', 'local-as-utc']) {
            await page.goto(`https://www.peakbagger.com:${fixture.port}/climber/ascent.aspx?aid=analyzer-${variant}`);
            const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
            await verifyGpxHeader({
                checkCoordinateUnits: true,
                expectClockNotice: variant === 'local-as-utc',
                evaluate: fn => page.evaluate(fn) as Promise<never>,
                resize: (width, height) => page.setViewportSize({ width, height }),
                click: selector => page.locator(selector).click(),
                press: (selector, key) => page.locator(selector).press(key),
                wait: fn => page.waitForFunction(fn),
                setTheme: async theme => {
                    await worker.evaluate(async next => {
                        const { bpbSettings } = await chrome.storage.sync.get('bpbSettings');
                        await chrome.storage.sync.set({ bpbSettings: { ...(bpbSettings as object), theme: next } });
                    }, theme);
                    await page.waitForFunction(next => document.querySelector<HTMLElement>('#bpb-gpx-analysis')?.dataset.theme === next, theme);
                },
                screenshot: artifacts ? (name: string) => page.locator(name.startsWith('local-time') ? '#bpb-gpx-analysis' : '.bpb-gpx-header').screenshot({ path: path.join(artifacts, `${variant}-${name}.png`) }) : null,
            });
        }
    } catch (error) {
        primaryError = error;
    }
    await resources.dispose(primaryError as null);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
