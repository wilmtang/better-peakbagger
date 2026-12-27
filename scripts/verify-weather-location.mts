/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/* global document, window, requestAnimationFrame */
import assert from 'node:assert/strict';
import path from 'node:path';
import { waitForCondition } from './browser-verification-fixtures.mts';

interface LocationFrame {
    scroll: number;
    days: number;
    busy: boolean;
    overview: number;
    status: number;
    sub: number;
}

declare global {
    interface Window {
        __bpbMenuMessages?: unknown[];
        __bpbMenuListener?: (event: MessageEvent) => void;
        __bpbLocationTrace?: { stopped: boolean; frames: LocationFrame[] };
    }
}

export type WeatherLocationEvaluate = <R, A = undefined>(fn: (argument: A) => R | Promise<R>, argument?: A) => Promise<Awaited<R>>;

export interface VerifyWeatherLocationOptions {
    evaluate: WeatherLocationEvaluate;
    click: (selector: string) => Promise<unknown>;
    clickPoint: (x: number, y: number, button?: string) => Promise<unknown>;
    press: (key: string) => Promise<unknown>;
    resize: (width: number, height: number) => Promise<unknown>;
    wait: (fn: () => unknown, description: string) => Promise<unknown>;
    setSettings: (values: Record<string, unknown>) => Promise<unknown>;
    setMode: (mode: string) => void;
    release: () => void;
    evidence: unknown[];
    screenshot?: (file: string) => Promise<unknown>;
    screenshotPage: (file: string) => Promise<unknown>;
    output?: string;
    firefoxMode: boolean;
    navigate: (url: string, options?: { preserveModel?: boolean }) => Promise<unknown>;
    origin: string;
}

export async function verifyWeatherLocation({ evaluate, click, clickPoint, press, resize, wait, setSettings,
    setMode, release, evidence, screenshotPage, output, firefoxMode, navigate, origin }: VerifyWeatherLocationOptions) {
    const measurements = [];
    const wrapping = await evaluate(() => {
        const card = document.getElementById('bpb-peak-weather')!, header = card.querySelector('header')!;
        const title = header.querySelector('.bpb-peak-card-toggle .bpb-peak-card-title')?.lastChild;
        if (!title || title.nodeType !== 3) throw new Error('Missing weather disclosure title text');
        const toolbar = card.querySelector('.bpb-peak-card-toolbar')!;
        const location = card.querySelector('.bpb-week-location-name')!;
        const reset = card.querySelector<HTMLButtonElement>('.bpb-week-location-reset')!;
        const refresh = card.querySelector('.bpb-week-refresh')!;
        const actions = toolbar.querySelector('.bpb-week-actions')!;
        if (!toolbar.querySelector('.bpb-week-heading')?.contains(location) || !actions.contains(reset) || !actions.contains(refresh)) {
            throw new Error('Expected the location and both weather actions in the weather toolbar');
        }
        const previous = { style: card.style.cssText, title: title.textContent, location: location.textContent, disabled: reset.disabled };
        const failures: { width: number; heights: number[][] }[] = [];
        const actionMismatches: { width: number; label: string; reset: number; refresh: number }[] = [];
        try {
            card.style.maxWidth = 'none'; card.style.minWidth = '0';
            for (let width = 280; width <= 500; width += 2) {
                card.style.width = `${width}px`;
                const heights = ['Summit weather', 'Location weather'].map((label, index) => {
                    title.textContent = label; location.textContent = index ? '35.3946, 139.0917' : 'At the summit'; reset.disabled = !index;
                    if (Math.abs(reset.getBoundingClientRect().height - refresh.getBoundingClientRect().height) > 1) {
                        actionMismatches.push({ width, label, reset: reset.getBoundingClientRect().height, refresh: refresh.getBoundingClientRect().height });
                    }
                    return [header, toolbar].map(node => node.getBoundingClientRect().height);
                });
                if (heights[0].some((height, i) => Math.abs(height - heights[1][i]) > 1)) failures.push({ width, heights });
            }
        } finally {
            card.style.cssText = previous.style; title.textContent = previous.title;
            location.textContent = previous.location; reset.disabled = previous.disabled;
        }
        return { failures, actionMismatches };
    });
    assert.deepEqual(wrapping.actionMismatches, [], 'weather toolbar actions share the same height');
    assert.deepEqual(wrapping.failures, [], 'location changes must not resize the header or toolbar at intermediate widths');
    const mapPoint = async (offset: number) => {
        await evaluate(() => document.getElementById('Gmap')!.scrollIntoView({ block: 'center', behavior: 'instant' }));
        let previous = '';
        const result = await waitForCondition(() => evaluate((dx: number) => {
            const frame = document.querySelector<HTMLIFrameElement>('#Gmap')!;
            const map = (frame.contentWindow as unknown as { mapsPlaceholder?: {
                getContainer(): HTMLElement; mouseEventToLatLng?: unknown;
            } }).mapsPlaceholder;
            const rect = frame.getBoundingClientRect();
            const layers = document.querySelector<HTMLElement>('.bpb-map-layers');
            const ready = !!(map?.mouseEventToLatLng && layers?.style.left && !layers.hidden && document.getElementById('bpb-peak-weather-menu'));
            const x = Math.round(rect.left + rect.width * .4 + dx), y = Math.round(rect.top + rect.height * .55);
            const hit = frame.contentDocument?.elementFromPoint(x - rect.left - frame.clientLeft, y - rect.top - frame.clientTop);
            const usable = ready && document.elementFromPoint(x, y) === frame && hit && map!.getContainer().contains(hit)
                && !hit.closest('.leaflet-control, .leaflet-popup, a, button, input, textarea, select');
            return { x, y, ready, usable, hit: hit?.tagName, scroll: window.scrollY };
        }, offset), { description: 'settled native map and unobstructed location', isReady: point => {
            const key = JSON.stringify(point);
            const settled = previous === key;
            previous = key;
            return point.usable && settled;
        } });
        return { x: result.x, y: result.y };
    };
    for (const theme of ['light', 'dark']) {
        await setSettings({ theme, units: 'imperial' });
        await waitForCondition(() => evaluate(() => document.documentElement.getAttribute('data-bpb-theme')).then(value => value === theme), { description: 'weather theme ready' });
        for (const width of [1440, 375]) {
            await resize(width, 1100);
            const pointer = await mapPoint(measurements.length * 8);
            const before = evidence.length;
            await evaluate(() => {
                window.__bpbMenuMessages = [];
                window.__bpbMenuListener = (event: MessageEvent) => { if (event.data?.__bpbPeakWeather) window.__bpbMenuMessages!.push(event.data); };
                window.addEventListener('message', window.__bpbMenuListener);
            });
            await clickPoint(pointer.x, pointer.y, 'right');
            try { await wait(() => !document.getElementById('bpb-peak-weather-menu')!.hidden, 'native map weather context menu'); }
            catch (error) {
                const state = await evaluate(({ x, y }: { x: number; y: number }) => ({ messages: window.__bpbMenuMessages, mounted: !!document.querySelector('#bpb-map-viewport'),
                    x, y, hit: document.elementFromPoint(x, y)?.tagName,
                    hidden: document.getElementById('bpb-peak-weather')!.hidden,
                    projection: typeof ((document.getElementById('Gmap') as HTMLIFrameElement).contentWindow as unknown as { mapsPlaceholder?: { mouseEventToLatLng?: unknown } } | null)?.mapsPlaceholder?.mouseEventToLatLng,
                    frame: document.getElementById('Gmap')!.getBoundingClientRect().toJSON() }), pointer);
                throw new Error(`${error instanceof Error ? error.message : String(error)}: ${JSON.stringify(state)}`);
            }
            assert.equal(evidence.length, before, 'opening a map menu sends no weather request');
            const menu = await evaluate(() => {
                const menuElement = document.getElementById('bpb-peak-weather-menu')!, rect = menuElement.getBoundingClientRect();
                return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
                    width: window.innerWidth, height: window.innerHeight, focused: document.activeElement === menuElement.querySelector('button') };
            });
            assert.ok(menu.left >= 7 && menu.right <= menu.width - 7 && menu.top >= 7 && menu.bottom <= menu.height - 7, JSON.stringify(menu));
            assert.equal(menu.focused, true);
            if (output) await screenshotPage(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-peak-location-menu-${theme}-${width}.png`));
            for (const key of [firefoxMode ? '\uE00C' : 'Escape', firefoxMode ? '\uE004' : 'Tab', firefoxMode ? '\uE008\uE004\uE000' : 'Shift+Tab']) {
                const scroll = await evaluate(() => window.scrollY);
                await press(key);
                if (key === (firefoxMode ? '\uE004' : 'Tab')) {
                    assert.equal(await evaluate(() => document.activeElement?.className), 'bpb-map-location-stats', 'Tab reaches Stats before leaving');
                    await press(key);
                }
                assert.equal(await evaluate(() => document.getElementById('bpb-peak-weather-menu')!.hidden), true);
                assert.equal(await evaluate(() => document.activeElement === document.getElementById('Gmap')), true);
                assert.equal(await evaluate(() => window.scrollY), scroll, 'dismissal does not restart page navigation');
                await clickPoint(pointer.x, pointer.y, 'right');
                await wait(() => !document.getElementById('bpb-peak-weather-menu')!.hidden, 'reopened weather menu');
            }
            await evaluate(() => {
                const frame = document.getElementById('Gmap') as HTMLIFrameElement;
                const FrameWheelEvent = (frame.contentWindow as unknown as { WheelEvent: typeof WheelEvent }).WheelEvent;
                frame.contentDocument!.dispatchEvent(new FrameWheelEvent('wheel', { bubbles: true, deltaY: 120 }));
            });
            await wait(() => document.getElementById('bpb-peak-weather-menu')!.hidden, 'native wheel zoom dismisses weather menu');
            await clickPoint(pointer.x, pointer.y, 'right');
            await wait(() => !document.getElementById('bpb-peak-weather-menu')!.hidden, 'menu usable after wheel dismissal');
            setMode('loading');
            const original = await evaluate(() => {
                const rect = (node: Element) => { const r = node.getBoundingClientRect(); return { top: r.top + window.scrollY, height: r.height }; };
                window.__bpbLocationTrace = { stopped: false, frames: [] };
                const trace = window.__bpbLocationTrace;
                const collect = () => {
                    if (trace.stopped) return;
                    trace.frames.push({ scroll: window.scrollY, days: rect(document.querySelector('.bpb-week-days')!).top,
                        busy: document.getElementById('bpb-peak-weather')!.getAttribute('aria-busy') === 'true',
                        overview: rect(document.querySelector('.bpb-week-overview')!).height,
                        status: rect(document.querySelector('.bpb-week-status')!).height,
                        sub: rect(document.querySelector('.bpb-week-sub')!).height });
                    requestAnimationFrame(collect);
                };
                requestAnimationFrame(collect);
                return { scroll: window.scrollY, days: rect(document.querySelector('.bpb-week-days')!).top, card: rect(document.getElementById('bpb-peak-weather')!) };
            });
            await click('#bpb-peak-weather-menu .bpb-map-location-weather');
            await wait(() => document.getElementById('bpb-peak-weather')!.getAttribute('aria-busy') === 'true', 'selected-location loading state');
            assert.equal(await evaluate(() => document.querySelector('.bpb-week-location-name')!.textContent), 'At the summit');
            assert.ok(await evaluate(() => document.querySelector('.bpb-week-status')!.textContent?.startsWith('Loading ')));
            await wait(() => window.__bpbLocationTrace?.frames.some(frame => frame.busy), 'rendered pending location frame');
            setMode('complete'); release();
            await wait(() => document.getElementById('bpb-peak-weather')!.getAttribute('aria-busy') === 'false'
                && document.querySelector('.bpb-week-location-name')!.textContent !== 'At the summit', 'selected location replaces summit weather');
            const trace = await evaluate(async () => {
                for (let frame = 0; frame < 5; frame++) await new Promise(resolve => requestAnimationFrame(resolve));
                window.__bpbLocationTrace!.stopped = true;
                const frames = window.__bpbLocationTrace!.frames; delete window.__bpbLocationTrace; return frames;
            });
            assert.ok(trace.some(frame => !frame.busy), 'the completed location must render');
            const shifted = trace.find(frame => Math.abs(frame.scroll - original.scroll) > 1 || Math.abs(frame.days - original.days) > 1);
            assert.ok(!shifted, `location load shifted the page: ${JSON.stringify({ original, first: trace[0], shifted })}`);
            const selected = await evaluate(() => ({ label: document.querySelector('.bpb-week-location-name')!.textContent ?? '',
                elevation: document.querySelector('.bpb-week-models')!.textContent ?? '', enabled: !document.querySelector<HTMLButtonElement>('.bpb-week-location-reset')!.disabled }));
            assert.match(selected.label, /^46\.\d{4}, -121\.\d{4}$/); assert.equal(selected.enabled, true);
            assert.ok(selected.elevation.includes('Terrain elevation'));
            await evaluate(() => document.getElementById('bpb-peak-weather')!.scrollIntoView({ block: 'start', behavior: 'instant' }));
            if (output) await screenshotPage(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-peak-selected-location-${theme}-${width}.png`));
            const selectedRequests = evidence.length;
            await click('.bpb-week-location-reset');
            await wait(() => document.querySelector('.bpb-week-location-name')!.textContent === 'At the summit', 'reset restores summit result');
            assert.equal(evidence.length, selectedRequests, 'reset immediately reuses the summit response');
            await evaluate(() => {
                window.removeEventListener('message', window.__bpbMenuListener!);
                delete window.__bpbMenuListener; delete window.__bpbMenuMessages;
            });
            measurements.push({ theme, width, stableFrames: trace.length, menuFits: true });
        }
    }
    await setSettings({ theme: 'light', units: 'imperial' });
    await resize(375, 1100);
    const point = await mapPoint(48);
    setMode('service-error');
    await clickPoint(point.x, point.y, 'right');
    await wait(() => !document.getElementById('bpb-peak-weather-menu')!.hidden, 'failed-location menu');
    await click('#bpb-peak-weather-menu .bpb-map-location-weather');
    await wait(() => document.querySelector('.bpb-week-refresh')!.textContent === 'Retry', 'failed location has an explicit retry action');
    assert.equal(await evaluate(() => document.querySelector('.bpb-week-location-name')!.textContent), 'At the summit');
    const failedRequests = evidence.length;
    setMode('complete');
    // Restore the same map viewport; the failure text must not make Tab or
    // retry selection send the user to unrelated page content.
    await evaluate(() => document.getElementById('Gmap')!.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await clickPoint(point.x, point.y, 'right');
    await wait(() => !document.getElementById('bpb-peak-weather-menu')!.hidden, 'same-point retry menu');
    await click('#bpb-peak-weather-menu .bpb-map-location-weather');
    await wait(() => document.querySelector('.bpb-week-location-name')!.textContent !== 'At the summit'
        && document.getElementById('bpb-peak-weather')!.getAttribute('aria-busy') === 'false', 'same map point retries successfully');
    assert.equal(evidence.length, failedRequests + 1);
    if (output) {
        await evaluate(() => document.getElementById('bpb-peak-weather')!.scrollIntoView({ block: 'start', behavior: 'instant' }));
        await screenshotPage(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-peak-location-retry-375.png`));
    }
    await click('.bpb-week-location-reset');
    setMode('loading');
    await navigate(`${origin}/peak.aspx?pid=2296&week-weather=map&location-audit=initial`);
    await evaluate(() => document.getElementById('bpb-peak-weather')!.scrollIntoView({ block: 'start', behavior: 'instant' }));
    await wait(() => document.getElementById('bpb-peak-weather')!.getAttribute('aria-busy') === 'true', 'first summit request held');
    const initialPoint = await mapPoint(64);
    await clickPoint(initialPoint.x, initialPoint.y, 'right');
    await wait(() => !document.getElementById('bpb-peak-weather-menu')!.hidden, 'point selected before first summit response');
    await click('#bpb-peak-weather-menu .bpb-map-location-weather');
    await wait(() => document.querySelector('.bpb-week-location-name')!.textContent !== 'At the summit', 'initial loading labels identify selected point');
    assert.equal(await evaluate(() => document.querySelectorAll('.bpb-week-day').length), 0);
    assert.ok(await evaluate(() => document.querySelector('.bpb-week-sub')!.textContent?.startsWith('Terrain elevation')));
    if (output) {
        await evaluate(() => document.getElementById('bpb-peak-weather')!.scrollIntoView({ block: 'start', behavior: 'instant' }));
        await screenshotPage(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-peak-initial-location-loading-375.png`));
    }
    setMode('complete'); release();
    await wait(() => document.getElementById('bpb-peak-weather')!.getAttribute('aria-busy') === 'false'
        && document.querySelectorAll('.bpb-week-day').length === 16, 'selected point replaces canceled initial summit request');
    await click('.bpb-week-location-reset');
    await wait(() => document.getElementById('bpb-peak-weather')!.getAttribute('aria-busy') === 'false'
        && document.querySelector('.bpb-week-location-name')!.textContent === 'At the summit', 'initial summit reset loads summit readings');
    await click('[data-period="past"]');
    return measurements;
}
