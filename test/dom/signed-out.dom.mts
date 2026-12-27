/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// When favorites come from the Peakbagger Buddy List, a signed-out visitor is
// offered a way to sign in, and a failed read can be retried without anything
// around the filter moving. The Buddy List reply and the worker are stubbed.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import { defineDomSuite, type DomCase } from '../../scripts/dom-tier.mts';
import { darkCss } from '../../src/theme/site-dark-css.ts';

type BuddyWindow = Window & { buddyList: { requests: number; pending: number; complete(success: boolean): void } };
const withoutPageAssets = (html: string) => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/background-image\s*:\s*url\([^)]*\)\s*;?/gi, '').replace(/<link\b[^>]*>/gi, '').replace(/<img\b[^>]*>/gi, '<span></span>');
const fixture = async (file: string) => withoutPageAssets(await readFile(new URL(`../fixtures/${file}`, import.meta.url), 'utf8'));
const SURFACES = [
    { name: 'peak page', path: '/Peak.aspx', html: await fixture('pages/peak-rainier.html'), bundle: 'content/peak-report-filter.js', toolbar: '#bpb-peak-report-tools' },
    { name: 'ascent list', path: '/climber/PeakAscents.aspx', html: await fixture('peakascents/2296-rainier-y9999-sort-ascentdate.html'), bundle: 'content/ascent-filter.js', toolbar: '#pbaf-bar' },
];
type Surface = typeof SURFACES[number];

/** Fails the first Buddy List read and holds each later one until the case answers it. */
function installBuddyList() {
    const held: ((response: Response) => void)[] = [];
    const buddyList = { requests: 0, get pending() { return held.length; }, complete(success: boolean) {
        const body = success ? '<div>Logged in: Test | <a href="/climber/climber.aspx?cid=900001">My Home Page</a></div><h1>Buddy List</h1><table id="RGridView"><tr><th>Climber</th></tr></table>' : 'Service unavailable';
        for (const answer of held.splice(0)) answer(new Response(body, { status: success ? 200 : 503 }));
    } };
    Object.assign(window, { buddyList });
    const nativeFetch = window.fetch;
    window.fetch = (url, init) => {
        if (!String(url).includes('/report/report.aspx')) return nativeFetch(url, init);
        return ++buddyList.requests === 1 ? Promise.resolve(new Response('Service unavailable', { status: 503 }))
            : new Promise<Response>(resolve => { held.push(resolve); });
    };
    // The worker owns these two writes.
    const { runtime, storage } = chrome, send = runtime.sendMessage.bind(runtime) as (message: unknown) => Promise<unknown>;
    runtime.sendMessage = (async (message: { type: string; favoritesOnly?: boolean; phase?: string; observedAt?: unknown; cache?: unknown }) => {
        if (message.type === 'PEAK_REPORT_PREFERENCE') {
            await storage.local.set({ bpbPeakReportFilter: { schemaVersion: 1, favoritesOnly: message.favoritesOnly } });
            return { ok: true };
        }
        if (message.type === 'BUDDY_CACHE_UPDATE') {
            if (message.phase === 'begin') return { ok: true, snapshot: { version: null, observedAt: message.observedAt } };
            await storage.local.set({ bpbBuddyCache: message.cache });
            return { ok: true, written: true };
        }
        return { ok: true, ...await send(message) as object };
    }) as typeof runtime.sendMessage;
    localStorage.setItem('pbAscentBetaFilter.v1', JSON.stringify({ beta: false, tr: false, gps: false, link: false, fav: true }));
}

const readGeometry = (page: Page, toolbar: string) => page.evaluate(async selector => {
    await new Promise(requestAnimationFrame);
    const retry = [...document.querySelectorAll('button')].find(button => button.textContent === 'Retry')!;
    const box = (element: Element) => { const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height }; };
    return { boxes: { retry: box(retry), toolbar: box(document.querySelector(selector)!), heading: box(document.querySelector('h1')!) },
        page: [scrollY, document.documentElement.scrollHeight], focused: document.activeElement === retry };
}, toolbar);
type Geometry = Awaited<ReturnType<typeof readGeometry>>;
const assertStill = (before: Geometry, after: Geometry, label: string, regions: (keyof Geometry['boxes'])[] = ['retry', 'toolbar', 'heading']) => {
    for (const region of regions) for (const key of ['x', 'y', 'width', 'height'] as const)
        assert.ok(Math.abs(after.boxes[region][key] - before.boxes[region][key]) <= 1, `${label} moved ${region} ${key}: ${JSON.stringify({ before, after })}`);
    assert.equal(after.focused, true, `${label} lost focus on Retry`);
};
const retrySettled = (page: Page) => page.waitForFunction(() =>
    [...document.querySelectorAll('button')].find(button => button.textContent === 'Retry')?.getAttribute('aria-busy') === 'false');
const readBuddyList = (page: Page, key: 'requests' | 'pending') => page.evaluate(name => (window as unknown as BuddyWindow).buddyList[name], key);
const answerBuddyList = (page: Page, success: boolean) => page.evaluate(ok => (window as unknown as BuddyWindow).buddyList.complete(ok), success);

const recoveryCase = (surface: Surface, theme: 'light' | 'dark', width: number, zoom: number, signedIn: boolean): DomCase => ({
    name: `the ${surface.name} ${signedIn ? 'retries a failed Buddy List read in place' : 'offers signed-out visitors a way in'} at ${width}px ${theme} ${zoom}x`,
    viewport: { width, height: 900 },
    stub: { settings: { favoritesSource: 'buddies', theme }, local: {
        bpbIgnoredClimbers: { schemaVersion: 1, revision: 0, entries: [] },
        bpbFavoriteClimbers: { schemaVersion: 1, entries: [] },
        bpbPeakReportFilter: { schemaVersion: 1, favoritesOnly: true },
    } },
    async run(context) {
        const { page } = context;
        await page.emulateMedia({ colorScheme: theme });
        await page.addInitScript(installBuddyList);
        await context.route(surface.path, signedIn ? surface.html
            : surface.html.replace(/<div\b[^>]*>\s*(?:&nbsp;|\s)*Logged in:[\s\S]*?<\/div>/i, ''));
        // The dark theme's page texture is the site's own image.
        await context.route('/image/mewallp.gif', Buffer.from('R0lGODlhAQABAAAAACwAAAAAAQABAAA=', 'base64'), 'image/gif');
        await context.open(`${surface.path}?pid=2296&y=9999`);
        await page.evaluate(config => {
            document.documentElement.dataset.bpbTheme = config.theme;
            document.documentElement.style.zoom = String(config.zoom);
        }, { theme, zoom });
        await page.addStyleTag({ content: darkCss });
        await context.inject(surface.bundle);
        const toolbar = page.locator(surface.toolbar), retry = page.getByRole('button', { name: 'Retry', exact: true });
        await toolbar.filter({ hasText: 'Peakbagger' }).waitFor();

        if (!signedIn) {
            assert.equal(await toolbar.locator('a').filter({ hasText: 'Sign in to Peakbagger' }).count(), 1);
            assert.equal(await toolbar.locator('a').filter({ hasText: 'Use custom favorites…' }).count(), 1);
            assert.equal(await readBuddyList(page, 'requests'), 0, 'a signed-out page never asks for the Buddy List');
            assert.equal(await retry.isVisible(), false);
            return;
        }
        await retry.scrollIntoViewIfNeeded();
        await retry.focus();
        const before = await readGeometry(page, surface.toolbar);
        const pending = () => page.waitForFunction(() => (window as unknown as BuddyWindow).buddyList.pending === 1);
        await retry.press('Enter');
        await pending();
        const waiting = await readGeometry(page, surface.toolbar);
        assertStill(before, waiting, 'a pending retry');
        assert.deepEqual(waiting.page, before.page, 'a pending retry keeps the scroll position and page height');
        await retry.press('Space');
        assert.equal(await readBuddyList(page, 'requests'), 2, 'a pending retry ignores another press');
        await answerBuddyList(page, false);
        await retrySettled(page);
        const failed = await readGeometry(page, surface.toolbar);
        assertStill(before, failed, 'a repeated error');
        assert.deepEqual(failed.page, before.page, 'a repeated error keeps the scroll position and page height');
        await retry.press('Enter');
        await pending();
        await answerBuddyList(page, true);
        await retrySettled(page);
        // The list itself may now filter, so only the action has to hold still.
        assertStill(before, await readGeometry(page, surface.toolbar), 'success', ['retry']);
    },
});

export default defineDomSuite({ name: 'signed-out recovery',
    cases: SURFACES.flatMap(surface => (['light', 'dark'] as const).flatMap(theme => [1000, 375].flatMap(width => [1, 2].flatMap(zoom =>
        [false, true].map(signedIn => recoveryCase(surface, theme, width, zoom, signedIn)))))) });
