// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { createPeakMapMarkerRoutes } from '../../src/background/peak-map-marker-routes.ts';
import { createPeakbaggerRequestScheduler } from '../../src/background/peakbagger-request-scheduler.ts';
import { LIVE_PEAKS_CANCEL, LIVE_PEAKS_REQUEST } from '../../src/maps/standalone/peak-map-markers.ts';
import { PEAKBAGGER_ORIGIN } from '../../src/peakbagger/peakbagger-origin.ts';
import { deferred } from '../helpers/deferred.mts';

const mapUrl = 'chrome-extension://bpb/map/peak-map.html';
const siteUrl = PEAKBAGGER_ORIGIN + '/Default.aspx';
const sender = {
    id: 'bpb', frameId: 0, url: mapUrl, documentId: 'map-document', tab: { id: 3, incognito: false, windowId: 2 },
} as chrome.runtime.MessageSender;
const view = { zoom: 11, bounds: { west: -122, south: 46.7, east: -121.1, north: 47 } };
const request = { type: LIVE_PEAKS_REQUEST, id: '98769876-9876-9876-9876-987698769876', view };
const tab = (id: number, additional = {}) => ({
    id, windowId: 2, incognito: false, status: 'complete', url: siteUrl, ...additional,
});

function harness() {
    const candidates = [tab(8)];
    const direct: string[] = [], page: number[] = [];
    const scheduler = createPeakbaggerRequestScheduler();
    const helpers = new Set<number>();
    let time = 20_000, cooldown = 0;
    let refusal: 'cloudflare' | 'rate-limit' | null = null, changedPage = false;
    let tabClosesBeforeRead = false, tabClosesDuringRead = false;
    let quotaSelfCancelled = false, lastDirectSignal: AbortSignal | null | undefined;
    let onDirect = async (_signal: AbortSignal | null | undefined) => {};
    const ext = {
        runtime: { id: 'bpb', getURL: (name: string) => 'chrome-extension://bpb/' + name },
        tabs: {
            query: async () => candidates,
            get: async (id: number) => {
                if (tabClosesBeforeRead) candidates.splice(0, candidates.length);
                const candidate = candidates.find(row => row.id === id);
                if (!candidate) throw new Error('No tab with this ID.');
                return candidate;
            },
        },
    } as unknown as typeof chrome;
    const base = (url: string) => ({ url, requestedUrl: url, status: 200, redirected: false });
    const routes = createPeakMapMarkerRoutes({
        ext, scheduler, now: () => time,
        runBounded: (operation, signal) => operation(AbortSignal.any([signal])),
        isHelperTab: async id => helpers.has(id),
        currentCooldown: async () => cooldown > time ? { retryAt: cooldown } : null,
        stopForCooldown: async (_value, signal) => {
            cooldown = time + 60_000;
            scheduler.stop(Object.assign(new Error('over quota'), { code: 'rate-limit', retryAt: cooldown }), { exceptSignal: signal });
            quotaSelfCancelled = signal.aborted || lastDirectSignal?.aborted === true;
            return cooldown;
        },
        async fetchResource(url, options) {
            lastDirectSignal = options?.signal;
            assert.equal(options?.kind, 'markers');
            assert.equal(options?.init?.redirect, 'error');
            direct.push(url);
            await onDirect(options?.signal);
            return refusal
                ? { kind: 'transient', ...base(url), error: { source: 'peakbagger', code: refusal }, reason: 'test refusal' }
                : { kind: 'ok', ...base(url), text: '<ts />' };
        },
        async requestThroughPage(id, url) {
            page.push(id);
            if (tabClosesDuringRead) {
                candidates.splice(0, candidates.length);
                throw new Error('The tab was closed.');
            }
            if (changedPage) candidates.splice(0, candidates.length, tab(id, { url: PEAKBAGGER_ORIGIN + '/changed.aspx' }));
            return { kind: 'ok', ...base(url), text: '<ts />' };
        },
    });
    return { ...routes, scheduler, direct, page, candidates, helpers, quotaSelfCancelled: () => quotaSelfCancelled, setTime(value: number) { time = value; },
        refuse(value: typeof refusal) { refusal = value; }, movePage() { changedPage = true; },
        closePageBeforeRead() { tabClosesBeforeRead = true; },
        closePageDuringRead() { tabClosesDuringRead = true; },
        hold(fn: typeof onDirect) { onDirect = fn; } };
}

test('only the top-level standalone map can request a bounded zoomed-in viewport', async () => {
    const map = harness();
    assert.equal((await map.handle(request, { ...sender, url: siteUrl })).kind, 'unavailable');
    assert.equal((await map.handle(request, { ...sender, frameId: 2 })).kind, 'unavailable');
    assert.equal((await map.handle({ ...request, view: { ...view, zoom: 10.9 } }, sender)).kind, 'unavailable');
    assert.equal((await map.handle({ ...request, view: { ...view, bounds: { ...view.bounds, east: 180 } } }, sender)).kind, 'unavailable');
    // Peakbagger answers these two with an empty list, so they are never sent.
    assert.equal((await map.handle({ ...request, view: { ...view, bounds: { ...view.bounds, east: -121 } } }, sender)).kind, 'unavailable');
    assert.equal((await map.handle({ ...request, view: { ...view, bounds: { ...view.bounds, north: 47.15 } } }, sender)).kind, 'unavailable');
    assert.deepEqual(map.direct, []);
    assert.equal((await map.handle(request, sender)).kind, 'ready');
    assert.deepEqual(map.direct, [PEAKBAGGER_ORIGIN + '/Async/PLLBB.aspx?miny=46.7&maxy=47&minx=-122&maxx=-121.1&t=A']);
    assert.equal((await map.handle(request, sender)).kind, 'busy');
});

test('a challenge reuses one matching site tab and subsequent reads can prefer it directly', async () => {
    const map = harness();
    map.refuse('cloudflare');
    const otherSite = tab(12);
    map.candidates.unshift(tab(4, { windowId: 9 }), tab(5, { incognito: true }),
        tab(6, { cookieStoreId: 'firefox-container-1' }), tab(7, { discarded: true }), otherSite);
    map.helpers.add(12);
    assert.deepEqual(await map.handle(request, sender), { kind: 'ready', documents: ['<ts />'], viaTab: true });
    assert.deepEqual(map.page, [8]);
    assert.equal(map.scheduler.state().stopped, false);
    map.setTime(22_000);
    assert.equal((await map.handle({ ...request, preferTab: true }, sender)).kind, 'ready');
    assert.equal(map.direct.length, 1);
    assert.deepEqual(map.page, [8, 8]);
});

test('the fallback stops when the site tab navigates and a personal container never borrows the default session', async () => {
    const map = harness();
    const inContainer = { ...sender, tab: { ...sender.tab, cookieStoreId: 'firefox-container-1' } } as chrome.runtime.MessageSender;
    assert.equal((await map.handle(request, inContainer)).kind, 'verify');
    assert.deepEqual(map.direct, []);
    assert.deepEqual(map.page, []);
    map.setTime(22_000);
    map.refuse('cloudflare'); map.movePage();
    assert.equal((await map.handle(request, sender)).kind, 'verify');
    assert.deepEqual(map.page, [8]);
});

test('a vanished preferred tab falls back to the ordinary window session', async () => {
    const map = harness();
    map.closePageBeforeRead();
    assert.deepEqual(await map.handle({ ...request, preferTab: true }, sender),
        { kind: 'ready', documents: ['<ts />'], viaTab: false });
    assert.equal(map.direct.length, 1);
    assert.deepEqual(map.page, []);
});

test('losing the fallback tab during a read still asks for verification after a challenge', async () => {
    const map = harness();
    map.refuse('cloudflare');
    map.closePageDuringRead();
    assert.equal((await map.handle(request, sender)).kind, 'verify');
    assert.equal(map.direct.length, 1);
    assert.deepEqual(map.page, [8]);
});

test('date-line views split into two small reads and a refusal retains the shared cooldown without a tab fallback', async () => {
    const map = harness();
    const crossed = { ...request, view: { ...view, bounds: { ...view.bounds, west: 179.5, east: -179.6 } } };
    assert.deepEqual(await map.handle(crossed, sender), { kind: 'ready', documents: ['<ts />', '<ts />'], viaTab: false });
    assert.deepEqual(map.direct.map(url => [new URL(url).searchParams.get('minx'), new URL(url).searchParams.get('maxx')]),
        [['179.5', '180'], ['-180', '-179.6']]);
    map.setTime(22_000); map.refuse('rate-limit');
    assert.deepEqual(await map.handle(request, sender), { kind: 'limited', retryAt: 82_000 });
    assert.equal(map.quotaSelfCancelled(), false, '429 stops sibling work while the admitting viewport can publish the cooldown');
    assert.deepEqual(await map.handle({ ...request, retry: true }, sender), { kind: 'limited', retryAt: 82_000 });
    assert.equal(map.scheduler.state().stopped, true);
    assert.deepEqual(map.page, []);
    assert.equal(map.direct.length, 3);
    map.setTime(82_001); map.refuse(null);
    assert.equal((await map.handle(request, sender)).kind, 'ready', 'an expired quota does not require verification');
});

test('a slow viewport blocks concurrent map traffic even after the start interval elapses', async () => {
    const map = harness();
    const entered = deferred<void>();
    const release = deferred<void>();
    map.hold(async () => { entered.resolve(undefined); await release.promise; });
    const pending = map.handle(request, sender);
    await entered.promise;
    map.setTime(22_000);
    const otherMap = { ...sender, tab: { ...sender.tab!, id: 9 } };
    assert.equal((await map.handle(request, otherMap)).kind, 'busy');
    assert.equal(map.direct.length, 1);
    release.resolve(undefined);
    assert.equal((await pending).kind, 'ready');
});

test('cancel is scoped to the initiating document and response work stops after the view is superseded', async () => {
    const map = harness();
    const entered = deferred<AbortSignal>();
    const release = deferred<void>();
    map.refuse('cloudflare');
    map.hold(async signal => { entered.resolve(signal!); await release.promise; });
    const pending = map.handle(request, sender);
    const signal = await entered.promise;
    await map.handle({ type: LIVE_PEAKS_CANCEL, id: request.id }, { ...sender, documentId: 'another-document' });
    assert.equal(signal.aborted, false);
    await map.handle({ type: LIVE_PEAKS_CANCEL, id: request.id }, sender);
    assert.equal(signal.aborted, true);
    release.resolve(undefined);
    assert.equal((await pending).kind, 'cancelled');
    assert.deepEqual(map.page, []);
});
