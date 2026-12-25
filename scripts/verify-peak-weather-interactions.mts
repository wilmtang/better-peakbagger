/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/* eslint-disable @typescript-eslint/no-shadow -- serialized browser callbacks use their argument names. */
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
/* global document, window, Event, MutationObserver, PointerEvent */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { verificationScreenshots } from './browser-verification-evidence.mts';
import { SUMMIT_CLOUD_OFF, waitForCondition } from './browser-verification-fixtures.mts';

export function assertFormattingLocale(actual: string, expected: string) {
    // Firefox may omit the default region from its resolved locale. Preserve
    // regional/script/extension distinctions while accepting that spelling.
    assert.equal(new Intl.Locale(actual).maximize().toString(), new Intl.Locale(expected).maximize().toString(),
        `real browser formatting locale: observed ${actual}, requested ${expected}`);
}

type Evaluate = <T, A = undefined>(read: (argument: A) => T, argument?: A) => Promise<T>;
type Geometry = { [key: string]: number | Geometry };
export interface WeatherInteractionDependencies {
    origin: string; evaluate: Evaluate; navigate: (url: string) => Promise<unknown>;
    click: (selector: string) => Promise<unknown>; clickPoint: (x: number, y: number) => Promise<unknown>;
    movePointer: (x: number, y: number) => Promise<unknown>; press: (key: string) => Promise<unknown>;
    resize: (width: number, height: number) => Promise<unknown>; setZoom: (zoom: number) => Promise<unknown>;
    setSettings: (settings: Record<string, unknown>) => Promise<unknown>; wait: (read: () => unknown, message: string) => Promise<unknown>;
    setMode: (mode: string) => void; heldCount: () => number; release: () => void; releaseOne: () => void;
    evidence: unknown[]; networkErrors: unknown[]; firefoxMode: boolean; screenshotPage: (filename: string) => Promise<unknown>;
    writeLocal: (settings: Record<string, unknown>) => Promise<unknown>; verificationLocale: string;
}

export async function waitForWeatherRefresh({ pending, heldCount, evidence }: {
    pending: () => Promise<boolean>; heldCount: () => number; evidence: unknown[];
}, before: number) {
    await waitForCondition(async () => {
        const state = { pending: await pending(), held: heldCount(), requests: evidence.length - before };
        if (!state.pending || state.held <= 0 || state.requests <= 0) throw new Error(`Weather refresh state: ${JSON.stringify(state)}`);
        return state;
    }, { description: 'one held weather refresh while the weather card is pending' });
    assert.equal(evidence.length, before + 1, 'a pending weather refresh starts exactly one weather request');
}

export async function verifyPeakWeatherInteractions({ origin, evaluate, navigate, click, clickPoint, movePointer, press, resize, setZoom,
    setSettings, wait, setMode, heldCount, release, releaseOne, evidence, networkErrors, firefoxMode, screenshotPage, writeLocal, verificationLocale }: WeatherInteractionDependencies) {
    const cases: { width: number; theme: string; zoom: number; states: string[] }[] = [], chartCases: { width: number; theme: string; zoom: number; repeatedEvents: number; childListMutations: number; states: string[] }[] = [], observedLocales = new Set<string>(), output = process.env.BPB_VERIFY_WEATHER_INTERACTIONS_SCREENSHOT_DIR;
    if (output) await mkdir(output, { recursive: true });
    const captureRequested = verificationScreenshots();
    const key = (name: 'Enter' | 'Space' | 'ArrowDown' | 'ArrowRight' | 'Tab') => firefoxMode ? { Enter: '\uE007', Space: '\uE00D', ArrowDown: '\uE015', ArrowRight: '\uE014', Tab: '\uE004' }[name] : name;
    const focus = (selector: string) => evaluate(selector => {
        const node = document.querySelector<HTMLElement>(selector)!; node.scrollIntoView({ block: 'center' }); node.focus({ preventScroll: true });
    }, selector);
    const focused = (selector: string) => evaluate(selector => document.activeElement === document.querySelector<HTMLElement>(selector)!, selector);
    // Locator.click deliberately waits for aria-disabled to clear. Exercise a
    // real pointer click now, while unavailable, instead of after the timeout.
    const clickRefresh = async () => {
        const point = await evaluate(() => { const r = document.querySelector<HTMLElement>('.bpb-week-refresh')!.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
        await clickPoint(point.x, point.y);
    };
    const ready = () => wait(() => document.querySelectorAll('.bpb-week-day').length === 16
        && document.querySelector<HTMLElement>('#bpb-peak-weather')!.getAttribute('aria-busy') === 'false', 'settled weather');
    const pending = () => evaluate(() => document.querySelector<HTMLElement>('#bpb-peak-weather')?.getAttribute('aria-busy') === 'true'
        && document.querySelector<HTMLElement>('.bpb-week-refresh')?.getAttribute('aria-disabled') === 'true');
    const geometry = () => evaluate(() => {
        const rect = (selector: string) => {
            const r = document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
            return { x: r.x + window.scrollX, y: r.y + window.scrollY, width: r.width, height: r.height };
        };
        return { action: rect('.bpb-week-refresh'), heading: rect('#bpb-peak-weather header'),
            panel: rect('#bpb-peak-weather'), following: rect('#bpb-peak-snow'), native: rect('h1'), scroll: window.scrollY };
    });
    const stable = (before: Geometry, after: Geometry, label: string) => {
        for (const [name, value] of Object.entries(before)) {
            if (typeof value === 'object') stable(value, after[name] as Geometry, `${label}.${name}`);
            else assert.ok(Math.abs(value - (after[name] as number)) <= 1, `${label}.${name}: ${value} → ${after[name]}`);
        }
    };
    const metadataGeometry = () => evaluate(() => {
        const rect = (selector: string) => { const r = document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
            return { x: r.x + window.scrollX, y: r.y + window.scrollY, width: r.width, height: r.height }; };
        return { trigger: rect('.bpb-week-source summary'), source: rect('.bpb-week-source'),
            table: rect('.bpb-week-updates'), footer: rect('#bpb-peak-weather footer'),
            following: rect('#bpb-peak-snow'), native: rect('h1'), scroll: window.scrollY };
    });
    for (const width of [1440, 375]) for (const theme of ['light', 'dark']) for (const zoom of [1, 2]) {
        const label = `${width}-${theme}-zoom${zoom}`;
        console.log(`Weather interaction case: ${label}`);
        // Reset real tab zoom before changing BiDi viewport emulation. Firefox
        // can otherwise stall resizing directly from a zoomed desktop page.
        if (cases.length) await setZoom(1);
        await resize(width, 1100); setMode('complete');
        await writeLocal({ bpbPeakWeatherModelForecast: 'gfs_global', bpbPeakWeatherModelPast: 'gfs_global' });
        // Pressure-profile requests share Open-Meteo with weather; keep the
        // separate cloud card from entering this focused refresh counter.
        await setSettings({ theme, units: 'metric', showWeather: true, showSnotel: true, ...SUMMIT_CLOUD_OFF, peakWeatherCollapsed: false });
        await navigate(`${origin}/peak.aspx?pid=2296&week-weather=map-first`);
        await setZoom(zoom);
        const actualLocale = await evaluate(() => Intl.DateTimeFormat().resolvedOptions().locale);
        assertFormattingLocale(actualLocale, verificationLocale); observedLocales.add(actualLocale);
        await focus('.bpb-week-refresh'); await ready();
        // Settle the following card before comparing reading positions.
        await evaluate(() => document.querySelector<HTMLElement>('#bpb-peak-snow')!.scrollIntoView({ block: 'center' }));
        await wait(() => document.querySelector<HTMLElement>('.bpb-snow-status')?.textContent!.includes('Hourly readings'), 'following snow ready');
        setMode('metadata-loading');
        await focus('.bpb-week-source summary'); await press(key('Enter'));
        await waitForCondition(() => heldCount() === 2, { description: 'two held GFS metadata replies' });
        await wait(() => document.querySelector<HTMLDetailsElement>('.bpb-week-source')!.open && document.querySelectorAll('[data-update-model]').length === 2, 'open metadata table');
        const metadataBefore = await metadataGeometry();
        if (output && captureRequested() && width === 375 && zoom === 1) await screenshotPage(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-${label}-metadata-pending.png`));
        setMode('metadata-delayed'); releaseOne();
        await wait(() => document.querySelector<HTMLElement>('.bpb-week-updates')!.textContent!.includes('(delayed)'), 'first delayed model clock');
        stable(metadataBefore, await metadataGeometry(), `${label}: first metadata reply`);
        setMode('metadata-error'); release();
        await wait(() => document.querySelector<HTMLElement>('.bpb-week-updates')!.textContent!.includes('Unavailable')
            && !document.querySelector<HTMLElement>('.bpb-week-updates')!.textContent!.includes('Loading'), 'second model unavailable');
        stable(metadataBefore, await metadataGeometry(), `${label}: metadata failure`);
        if (output && captureRequested(true) && width === 375 && zoom === 1) await screenshotPage(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-${label}-metadata-ready.png`));
        await press(key('Enter')); await wait(() => !document.querySelector<HTMLDetailsElement>('.bpb-week-source')!.open, 'source closed');
        setMode('complete');
        if (width === 1440 && zoom === 1) {
            const firstDay = '#bpb-peak-weather .bpb-week-day:first-child';
            await click(`${firstDay} > summary`); await click(`${firstDay} [data-metric="temperature"]`);
            await wait(() => !!document.querySelector<HTMLElement>('.bpb-week-day[open] .bpb-week-line')!, 'hourly temperature graph');
            const points = await evaluate(() => {
                const frame = document.querySelector<HTMLElement>('.bpb-week-day[open] .bpb-week-chart')!; frame.scrollIntoView({ block: 'center' });
                const r = frame.querySelector('svg')!.getBoundingClientRect(); return [.3, .7].map(f => ({ x: r.x + r.width * f, y: r.y + r.height / 2 }));
            });
            await movePointer(points[0].x, points[0].y);
            await wait(() => !!document.querySelector<HTMLElement>('.bpb-week-cursor')!, 'physical hover cursor');
            const churn = await evaluate(point => {
                const frame = document.querySelector<HTMLElement>('.bpb-week-day[open] .bpb-week-chart')!;
                const readout = frame.previousElementSibling!, cursor = frame.querySelector('.bpb-week-cursor'), text = readout.textContent;
                const observer = new MutationObserver(() => {}); observer.observe(frame.parentElement!, { childList: true, subtree: true });
                for (let i = 0; i < 120; i++) frame.dispatchEvent(new PointerEvent('pointermove', { clientX: point.x, clientY: point.y }));
                const records = observer.takeRecords().length; observer.disconnect();
                return { records, cursorRetained: frame.querySelector('.bpb-week-cursor') === cursor, textRetained: readout.textContent === text, text };
            }, points[0]);
            assert.equal(churn.records, 0, '120 identical hourly samples produce no child-list mutations');
            assert.equal(churn.cursorRetained, true); assert.equal(churn.textRetained, true);
            await movePointer(points[1].x, points[1].y);
            assert.notEqual(await evaluate(() => document.querySelector<HTMLElement>('.bpb-week-day[open] .bpb-week-readout')!.textContent), churn.text);
            await clickPoint(points[1].x, points[1].y); await movePointer(1, 1);
            const pinned = await evaluate(() => document.querySelector<HTMLElement>('.bpb-week-day[open] .bpb-week-readout')!.textContent);
            await focus('.bpb-week-day[open] .bpb-week-chart'); await press(key('ArrowRight'));
            assert.notEqual(await evaluate(() => document.querySelector<HTMLElement>('.bpb-week-day[open] .bpb-week-readout')!.textContent), pinned);
            assert.equal(await evaluate(() => document.querySelector<HTMLElement>('.bpb-week-day[open] .bpb-week-readout')!.getAttribute('aria-live')), 'polite');
            await click(`${firstDay} > summary`);
            chartCases.push({ width, theme, zoom, repeatedEvents: 120, childListMutations: churn.records,
                states: ['physical-hover', 'same-sample', 'changed-sample', 'pointer-selection', 'keyboard-selection'] });
        }
        await focus('.bpb-week-refresh');
        const before = await geometry(), count = evidence.length;
        setMode('loading'); await press(key('Enter'));
        await waitForWeatherRefresh({ pending, heldCount, evidence }, count);
        assert.equal(await focused('.bpb-week-refresh'), true, `${label}: pending focus`);
        stable(before, await geometry(), `${label}: pending`);
        await press(key('Enter')); await press(key('Space')); await clickRefresh();
        assert.equal(evidence.length, count + 1, 'repeated keyboard and pointer activation does not duplicate work');
        if (output && captureRequested() && width === 375 && theme === 'dark') await screenshotPage(path.join(output, `${firefoxMode ? 'firefox' : 'chrome'}-${label}-pending.png`));
        setMode('service-error'); release(); await ready();
        await wait(() => document.querySelector<HTMLElement>('.bpb-week-status')!.textContent!.includes('weather service is unavailable'), 'service failure');
        assert.equal(await focused('.bpb-week-refresh'), true, `${label}: failure focus`);
        stable(before.action, (await geometry()).action, `${label}: failed action`);
        const retryCount = evidence.length;
        setMode('loading'); await press(key('Space'));
        await waitForWeatherRefresh({ pending, heldCount, evidence }, retryCount);
        assert.equal(await focused('.bpb-week-refresh'), true, `${label}: Space retry focus`);
        // A user may leave the busy action; completion must respect that choice.
        await press(key('Tab'));
        const nextFocus = await evaluate(() => document.activeElement!.id || document.activeElement!.tagName);
        const moved = await geometry();
        setMode('complete'); release(); await ready();
        assert.equal(await evaluate(() => document.activeElement!.id || document.activeElement!.tagName), nextFocus);
        const recovered = await geometry();
        stable({ ...before, scroll: recovered.scroll }, recovered, `${label}: recovered`);
        stable({ scroll: moved.scroll }, { scroll: recovered.scroll }, `${label}: completion reading position`);
        await focus('.bpb-week-refresh'); await press(key('Enter')); await ready();
        assert.equal(await focused('.bpb-week-refresh'), true, `${label}: success focus`);
        await focus('#bpb-peak-weather-model'); setMode('error');
        await evaluate(() => { const select = document.querySelector<HTMLSelectElement>('#bpb-peak-weather-model')!; select.value = 'best_match'; select.dispatchEvent(new Event('change')); });
        await wait(() => document.querySelector<HTMLElement>('.bpb-week-status')!.dataset.kind === 'rate-limit'
            && document.querySelector<HTMLElement>('#bpb-peak-weather')!.getAttribute('aria-busy') === 'false', 'model cooldown');
        assert.equal(await focused('#bpb-peak-weather-model'), true, `${label}: cooldown focus`);
        const limited = evidence.length;
        await press(key('ArrowDown'));
        await evaluate(() => { const select = document.querySelector<HTMLSelectElement>('#bpb-peak-weather-model')!; select.value = 'gfs_global'; select.dispatchEvent(new Event('change')); });
        assert.equal(await evaluate(() => document.querySelector<HTMLSelectElement>('#bpb-peak-weather-model')!.value), 'best_match');
        await focus('.bpb-week-refresh'); await press(key('Enter')); await press(key('Space')); await clickRefresh();
        assert.equal(evidence.length, limited, 'cooldown rejects model and Refresh activation');
        assert.equal(await focused('.bpb-week-refresh'), true, `${label}: cooldown Refresh focus`);
        await press(key('Tab')); assert.equal(await focused('.bpb-week-refresh'), false, 'Tab remains usable during cooldown');
        cases.push({ width, theme, zoom, states: ['metadata-pending', 'staggered-clock', 'delayed-clock', 'metadata-error', 'pending', 'duplicate-input', 'service-error', 'Space-retry', 'focus-moved', 'success', 'model-cooldown'] });
    }
    assert.equal(cases.length, 8, 'the complete interaction matrix executed');
    assert.equal(chartCases.length, 2, 'both desktop chart input cases executed');
    assert.deepEqual(networkErrors, []);
    return { cases, chartCases, locale: verificationLocale, observedLocales: [...observedLocales], screenshots: output || null };
}
