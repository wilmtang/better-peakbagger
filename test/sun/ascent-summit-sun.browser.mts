/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { FixtureDom, builtBundle, type FixtureWindow } from '../helpers/fixture-dom.mts';
import { waitFor } from '../helpers/fixture-page.mts';

// A saved ascent without a GPS track gets the summit Sun & Moon from the
// MAIN-world analyzer bundle; with a track, the analyzer keeps the only one.
const [ascent, peak, analyzerBundle, layoutBundle, weatherBundle, sunCss] = await Promise.all([
    readFile(new URL('../fixtures/pages/climber-ascent.html', import.meta.url), 'utf8'),
    readFile(new URL('../fixtures/pages/peak-rainier.html', import.meta.url), 'utf8'),
    builtBundle('content/gpx-analyzer.js'),
    builtBundle('content/ascent-layout.js'),
    builtBundle('content/ascent-weather.js'),
    // The stylesheets the manifest injects with ascent-layout.js and the analyzer.
    Promise.all(['css/column-resize.css', 'css/ascent-layout.css', 'css/sun-calculator.css'].map(file => builtBundle(file)))
        .then(sheets => sheets.join('\n')),
]);
const noTrack = ascent.replace(/<div id="gpxlinks">[\s\S]*?<\/div>/, '');
assert.notEqual(noTrack, ascent, 'the fixture must lose its GPS-track link');

type Settings = Record<string, unknown>;
interface SetupOptions {
    html?: string;
    settings?: Settings;
    fetchPeak?: (url: string, init?: RequestInit) => Response | Promise<Response>;
    withLayout?: boolean;
    withWeather?: boolean;
    holdSettings?: boolean;
    failRefresh?: boolean;
}

const setup = ({ html = noTrack, settings = {}, fetchPeak, withLayout = true, withWeather = false, holdSettings = false, failRefresh = false }: SetupOptions = {}) => {
    const dom = new FixtureDom(html, { url: 'https://www.peakbagger.com/climber/ascent.aspx?aid=7654321' });
    const win = dom.window as FixtureWindow & Window;
    win.document.head.append(Object.assign(win.document.createElement('style'), { textContent: sunCss }));
    const requests: string[] = [];
    let revision = 0, settingsGets = 0;
    const current: Settings = { units: 'imperial', theme: 'light', ...settings };
    const publish = (refreshId?: number) => win.dispatchEvent(new win.MessageEvent('message', {
        source: win, origin: win.location.origin,
        data: { __bpb: true, dir: 'toPage', refreshId, kind: refreshId ? undefined : 'push', settings: { ...current }, snapshotRevision: ++revision, throughRequestId: 0 },
    }));
    // The isolated settings bridge answers the analyzer's page-world client,
    // optionally only once the test releases it.
    let held = holdSettings;
    (win as unknown as { postMessage: (message: { dir?: string; kind?: string; refreshId?: number }) => void }).postMessage = message => {
        if (message?.dir !== 'toCS' || message.kind !== 'get') return;
        settingsGets++;
        if (failRefresh && message.refreshId) {
            win.queueMicrotask(() => win.dispatchEvent(new win.MessageEvent('message', {
                source: win, origin: win.location.origin,
                data: { __bpb: true, dir: 'toPage', kind: 'refreshFailed', refreshId: message.refreshId },
            })));
        } else if (!held) win.queueMicrotask(() => publish(message.refreshId));
    };
    (win as unknown as { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> }).fetch = async (input, init) => {
        const url = String(input);
        requests.push(url);
        if (/\/peak\.aspx\?pid=2296$/i.test(url)) {
            return fetchPeak ? fetchPeak(url, init) : new Response(peak, { headers: { 'content-type': 'text/html' } });
        }
        return new Response('not found', { status: 404 });
    };
    if (withWeather) {
        // The isolated weather card shares the page; give it storage and no
        // viewport observer (see the ascent weather suite).
        (win as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
        (win as { chrome?: unknown }).chrome = {
            storage: {
                local: { get: async () => ({}), set: async () => {} },
                sync: { get: async () => ({ bpbSettings: { units: 'imperial' } }) },
                onChanged: { addListener: () => {}, removeListener: () => {} },
            },
            runtime: { sendMessage: async () => undefined },
        };
    }
    if (withLayout) win.eval(layoutBundle);
    if (withWeather) win.eval(weatherBundle);
    win.eval(analyzerBundle);
    const releaseSettings = () => { held = false; publish(); };
    const calculator = () => win.document.getElementById('bpb-ascent-sun');
    const update = (patch: Settings) => { Object.assign(current, patch); publish(); };
    const close = () => { win.dispatchEvent(new win.PageTransitionEvent('pagehide')); win.close(); };
    return { dom, win, doc: win.document, requests, calculator, update, close, releaseSettings, settingsGets: () => settingsGets };
};

test('a saved ascent without a GPS track shows summit Sun & Moon for the ascent date', async () => {
    const env = setup();
    try {
        await waitFor(env.dom, () => /Sunrise \d/.test(env.calculator()?.textContent || ''));
        const root = env.calculator()!;
        assert.equal(env.doc.querySelectorAll('.bpb-sun-calculator').length, 1);
        assert.equal(env.doc.getElementById('bpb-gpx-analysis'), null, 'no route analysis without a track');
        assert.equal(root.parentElement?.id, 'bpb-ascent-summary-column', 'the card follows the summary column');
        assert.equal(root.parentElement?.lastElementChild, root);
        assert.equal(root.hidden, false);
        assert.deepEqual(env.requests, ['https://www.peakbagger.com/peak.aspx?pid=2296']);

        const summary = root.querySelector('.bpb-sun-calculator__summary')!.textContent!;
        assert.match(summary, /Summit/);
        const times = [...root.querySelectorAll('.bpb-sun-calculator__header-time')].map(node => node.textContent);
        assert.equal(times.length, 2);
        for (const time of times) assert.match(time!, /\d/);
        // Rainier on 12 July 2026: sunrise before 6 a.m. and sunset after 8 p.m. PDT.
        assert.equal(root.querySelector('.bpb-sun-calculator__header-zone')!.textContent, 'PDT');

        const toggle = root.querySelector<HTMLButtonElement>('.bpb-sun-calculator__toggle')!;
        assert.equal(toggle.disabled, false);
        assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'collapsed by default, like the GPX card');
        toggle.click();
        assert.equal(toggle.getAttribute('aria-expanded'), 'true');
        assert.equal(root.querySelector('.bpb-sun-calculator__date-value')!.textContent, 'Sun, Jul 12, 2026');
        assert.equal(root.querySelector('.bpb-sun-calculator__context')!.textContent, 'Summit · preview time');
        assert.match(root.querySelector<HTMLElement>('.bpb-sun-calculator__when')!.title, /Peakbagger ascent date/);
        const slider = root.querySelector<HTMLInputElement>('.bpb-sun-calculator__time')!;
        assert.equal(slider.value, String(12 * 60), 'the preview starts at noon');
        const clock = root.querySelector('.bpb-sun-calculator__clock')!;
        const noon = clock.textContent;
        slider.value = String(6 * 60);
        slider.dispatchEvent(new env.win.Event('input', { bubbles: true }));
        await waitFor(env.dom, () => clock.textContent !== noon);
        assert.equal(env.requests.length, 1, 'changing the preview time never refetches the summit');
    } finally { env.close(); }
});

test('a saved ascent with a GPS track keeps the analyzer as the only Sun & Moon owner', async () => {
    const env = setup({ html: ascent });
    try {
        await waitFor(env.dom, () => env.doc.getElementById('bpb-gpx-analysis'));
        await waitFor(env.dom, () => env.requests.some(url => /GPXFile\.aspx/.test(url)));
        assert.equal(env.calculator(), null);
        assert.equal(env.doc.querySelectorAll('.bpb-sun-calculator').length, 1);
        assert.ok(!env.requests.some(url => /peak\.aspx/i.test(url)), 'the summit page is not read');
    } finally { env.close(); }
});

test('the Sun & Moon preference gates both the summit card and its summit read', async () => {
    const env = setup({ settings: { showSunMoon: false } });
    try {
        // The card mounts and reads its preference in the same task.
        await waitFor(env.dom, () => env.calculator());
        assert.equal(env.calculator()!.hidden, true);
        assert.deepEqual(env.requests, []);
        env.update({ showSunMoon: true });
        await waitFor(env.dom, () => /Sunrise \d/.test(env.calculator()!.textContent || ''));
        assert.equal(env.calculator()!.hidden, false);
        env.update({ showSunMoon: false });
        await waitFor(env.dom, () => env.calculator()!.hidden);
        env.update({ showSunMoon: true, theme: 'dark' });
        await waitFor(env.dom, () => !env.calculator()!.hidden && env.calculator()!.dataset.theme === 'dark');
        assert.equal(env.requests.length, 1, 'a resolved summit is reused');
    } finally { env.close(); }
});

test('a failed summit read stays openable with its cause and can be retried in place', async () => {
    let fail = true;
    const env = setup({
        fetchPeak: () => fail ? new Response('down', { status: 503 }) : new Response(peak, { headers: { 'content-type': 'text/html' } }),
    });
    try {
        await waitFor(env.dom, () => /Summit location unavailable/.test(env.calculator()?.textContent || ''));
        const root = env.calculator()!;
        const toggle = root.querySelector<HTMLButtonElement>('.bpb-sun-calculator__toggle')!;
        assert.equal(toggle.disabled, false, 'the cause can be read');
        assert.doesNotMatch(root.querySelector('.bpb-sun-calculator__header-events')!.textContent!, /Loading/);
        toggle.click();
        const retry = root.querySelector<HTMLButtonElement>('.bpb-sun-calculator__action')!;
        assert.equal(retry.hidden, false);
        assert.equal(retry.textContent, 'Try again');
        // A failed retry keeps the action, focused, in the same place.
        const position = () => {
            const box = retry.getBoundingClientRect();
            return { left: box.left + env.win.scrollX, top: box.top + env.win.scrollY, width: box.width, height: box.height };
        };
        const before = position();
        // Firefox places centred boxes on 1/60px steps, so equal means visually equal.
        const assertInPlace = () => {
            const now = position();
            for (const key of ['left', 'top', 'width', 'height'] as const) {
                assert.ok(Math.abs(now[key] - before[key]) < 0.1, `${key}: ${now[key]} was ${before[key]}`);
            }
        };
        retry.focus();
        retry.click();
        assert.equal(retry.getAttribute('aria-disabled'), 'true', 'busy while retrying');
        assertInPlace();
        await waitFor(env.dom, () => env.requests.length === 2 && retry.getAttribute('aria-disabled') !== 'true');
        assert.equal(env.doc.activeElement, retry);
        assertInPlace();
        fail = false;
        retry.click();
        await waitFor(env.dom, () => /Sunrise \d/.test(root.textContent || '') && !/unavailable/i.test(
            root.querySelector('.bpb-sun-calculator__header-events')!.textContent!));
        assert.equal(retry.hidden, true);
        assert.equal(env.doc.activeElement, toggle, 'success hands focus to the open disclosure');
        assert.equal(toggle.getAttribute('aria-expanded'), 'true');
        assert.equal(env.requests.length, 3);
    } finally { env.close(); }
});

test('an ascent without a complete date or a single summit gets no summit calculator', async t => {
    for (const [name, html] of [
        ['year-only date', noTrack.replace('Sunday, July 12, 2026', '2026')],
        ['no peak link', noTrack.replace('<h1><a href="/peak.aspx?pid=2296">Mount Rainier</a></h1>', '<h1>Mount Rainier</h1>')],
    ] as const) {
        await t.test(name, async () => {
            const env = setup({ html });
            try {
                // The subject is rejected synchronously, before settings are read.
                assert.equal(env.settingsGets(), 0);
                await new Promise(resolve => env.win.setTimeout(resolve, 0));
                assert.equal(env.settingsGets(), 0);
                assert.equal(env.doc.querySelector('.bpb-sun-calculator'), null);
                assert.deepEqual(env.requests, []);
            } finally { env.close(); }
        });
    }
});

test('the summit card follows a table split that appears after it mounts', async () => {
    const env = setup({ withLayout: false });
    try {
        await waitFor(env.dom, () => /Sunrise \d/.test(env.calculator()?.textContent || ''));
        assert.equal(env.calculator()!.previousElementSibling?.id, 'summarydata');
        env.win.eval(layoutBundle);
        await waitFor(env.dom, () => env.calculator()!.parentElement?.id === 'bpb-ascent-summary-column');
    } finally { env.close(); }
});

test('the summit card waits for the settings bridge, even past its init timeout', async () => {
    const env = setup({ holdSettings: true, settings: { showSunMoon: false } });
    try {
        await waitFor(env.dom, () => env.settingsGets() > 0);
        // PageSettingsClient.init() settles on defaults (Sun & Moon on) after
        // 800 ms; wait for that fallback deadline itself, not a guess.
        await new Promise(resolve => env.win.setTimeout(resolve, 900));
        assert.equal(env.calculator(), null);
        assert.deepEqual(env.requests, [], 'defaults never authorize the summit read');
        env.releaseSettings();
        await waitFor(env.dom, () => env.calculator());
        assert.equal(env.calculator()!.hidden, true);
        assert.deepEqual(env.requests, []);
    } finally { env.close(); }
});

test('hiding the card abandons a pending summit read and a later show reads again', async () => {
    const pending: { resolve: () => void; signal?: AbortSignal | null }[] = [];
    const env = setup({
        fetchPeak: (_url, init) => new Promise<Response>(resolve => {
            pending.push({ signal: init?.signal, resolve: () => resolve(new Response(peak, { headers: { 'content-type': 'text/html' } })) });
        }),
    });
    try {
        await waitFor(env.dom, () => pending.length === 1);
        env.update({ showSunMoon: false });
        await waitFor(env.dom, () => env.calculator()!.hidden);
        assert.equal(pending[0].signal?.aborted, true);
        env.update({ showSunMoon: true });
        await waitFor(env.dom, () => pending.length === 2);
        pending[0].resolve();
        pending[1].resolve();
        await waitFor(env.dom, () => /Sunrise \d/.test(env.calculator()!.textContent || ''));
        assert.equal(env.requests.length, 2);
    } finally { env.close(); }
});

test('back navigation waits for the saved opt-out before restarting a summit read', async () => {
    const env = setup({ fetchPeak: () => new Promise<Response>(() => {}) });
    try {
        await waitFor(env.dom, () => env.requests.length === 1);
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide', { persisted: true }));
        const before = env.settingsGets();
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pageshow', { persisted: true }));
        assert.equal(env.settingsGets(), before + 1);
        env.update({ showSunMoon: false });
        await waitFor(env.dom, () => env.calculator()?.hidden === true);
        assert.equal(env.requests.length, 1, 'the stale enabled value cannot authorize a second request');
    } finally { env.close(); }
});

test('a failed resume hides the pending card until settings recover', async () => {
    const env = setup({ failRefresh: true, fetchPeak: () => new Promise<Response>(() => {}) });
    try {
        await waitFor(env.dom, () => env.requests.length === 1);
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide', { persisted: true }));
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pageshow', { persisted: true }));
        await waitFor(env.dom, () => env.calculator()?.hidden === true);
        assert.equal(env.requests.length, 1);
        env.update({ showSunMoon: true });
        await waitFor(env.dom, () => env.requests.length === 2);
        assert.equal(env.calculator()?.hidden, false);
    } finally { env.close(); }
});

test('a back/forward cache round trip abandons and restarts a pending summit read', async () => {
    const pending: { resolve: () => void; signal?: AbortSignal | null }[] = [];
    const env = setup({
        fetchPeak: (_url, init) => new Promise<Response>(resolve => {
            pending.push({ signal: init?.signal, resolve: () => resolve(new Response(peak, { headers: { 'content-type': 'text/html' } })) });
        }),
    });
    try {
        await waitFor(env.dom, () => pending.length === 1);
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pagehide', { persisted: true }));
        assert.equal(pending[0].signal?.aborted, true);
        env.win.dispatchEvent(new env.win.PageTransitionEvent('pageshow', { persisted: true }));
        await waitFor(env.dom, () => pending.length === 2);
        pending[1].resolve();
        await waitFor(env.dom, () => /Sunrise \d/.test(env.calculator()!.textContent || ''));
        assert.equal(env.doc.querySelectorAll('.bpb-sun-calculator').length, 1);
    } finally { env.close(); }
});

test('the summit and weather cards settle together with and without a table split', async t => {
    for (const withLayout of [true, false]) {
        await t.test(withLayout ? 'split columns' : 'native tables', async () => {
            const env = setup({ withWeather: true, withLayout });
            try {
                await waitFor(env.dom, () => /Sunrise \d/.test(env.calculator()?.textContent || '')
                    && env.doc.getElementById('bpb-ascent-weather')?.isConnected);
                const sun = env.calculator()!, weather = env.doc.getElementById('bpb-ascent-weather')!;
                assert.equal(sun.parentElement, weather.parentElement, 'both cards share the summary area');
                // Two owners that kept re-anchoring at one spot would swap
                // forever; a settled page records no further moves. That
                // regression loops in microtasks, so it shows up as this case
                // hanging until the verifier is stopped, not as a failure.
                const records: MutationRecord[] = [];
                const observer = new env.win.MutationObserver(list => { records.push(...list); });
                observer.observe(sun.parentElement!, { childList: true });
                for (let tick = 0; tick < 5; tick++) await new Promise(resolve => env.win.setTimeout(resolve, 0));
                observer.disconnect();
                assert.equal(records.filter(record => [...record.addedNodes].some(node => node === sun || node === weather)).length, 0);
            } finally { env.close(); }
        });
    }
});
