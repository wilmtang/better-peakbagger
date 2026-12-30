// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStravaHeatmapRoutes, STRAVA_COOLDOWN_KEY, type StravaHeatmapRouteOptions } from '../../src/background/strava-heatmap-routes.ts';
import { createStravaTileFetch } from '../../src/maps/strava-heatmap.ts';
import { deferred } from '../helpers/deferred.mts';
import { fieldsOf } from '../helpers/result-fields.mts';
import { required } from '../helpers/required.mts';

const sender = { tab: { id: 1, windowId: 4 }, frameId: 0, url: 'https://www.peakbagger.com/Peak.aspx?pid=1' };
const coordinates = { z: 12, x: 663, y: 1442 }, sport = 'run';
const png = (size = 512) => {
    const bytes = new Uint8Array(24), view = new DataView(bytes.buffer);
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10]); view.setUint32(16, size); view.setUint32(20, size);
    return new Response(bytes, { headers: { 'content-type': 'image/png' } });
};
type Fetch = NonNullable<StravaHeatmapRouteOptions['fetchImpl']>;

function setup({ respond = async () => png(), session = {} }: { respond?: Fetch; session?: Record<string, unknown> } = {}) {
    const calls: { url: string; options: RequestInit }[] = [], opened: chrome.tabs.CreateProperties[] = [];
    const asked: chrome.permissions.Permissions[] = [];
    const access = { granted: true, gesture: true, enabled: true, unreadable: false, removed: 0 };
    const ext = {
        permissions: {
            contains: async () => access.granted,
            remove: async () => { access.removed++; access.granted = false; return true; },
            request: async (permission: chrome.permissions.Permissions) => {
                asked.push(permission);
                if (!access.gesture) throw new Error('permissions.request may only be called from a user input handler');
                return access.granted;
            },
        },
        storage: { session: { get: async (key: string) => ({ [key]: session[key] }), set: async (next: object) => { Object.assign(session, next); } } },
        runtime: { getURL: (path: string) => `moz-extension://self/${path}` },
        tabs: { create: async (tab: chrome.tabs.CreateProperties) => { opened.push(tab); return { ...tab, id: 9 }; } },
    };
    const start = () => {
        const owner = createStravaHeatmapRoutes({ ext: ext as unknown as typeof chrome, enabled: async () => { if (access.unreadable) throw new Error('Storage unavailable'); return access.enabled; },
            isPeakbaggerSender: value => value.url?.startsWith('https://www.peakbagger.com/') === true,
            fetchImpl: (url, options) => { calls.push({ url, options: required(options) }); return respond(url, options); } });
        let id = 0;
        return { ...owner, get: (patch: Record<string, unknown> = {}, from: object = sender) =>
            owner.handlers.STRAVA_TILE_GET({ coordinates, sport, requestId: `tile-${++id}`, ...patch }, from).then(fieldsOf) };
    };
    return { ...start(), start, calls, opened, asked, access, session };
}

test('Strava gets no request until the user grants access to it', async () => {
    const env = setup(); env.access.granted = false;
    assert.deepEqual(await env.get(), { ok: false, code: 'strava-permission-required' });
    assert.equal(env.calls.length, 0);
    assert.equal(env.asked.length, 0, 'a tile request never opens the prompt by itself');
});

test('the worker builds the only Strava URL and leaves the session to the browser', async () => {
    const env = setup();
    const reply = await env.get({ url: 'https://evil.example/', sport: 'sport_BackcountrySki', coordinates: { ...coordinates, sport: 'ride' } });
    assert.equal(reply.ok, true); assert.deepEqual(Object.keys(reply).sort(), ['image', 'ok'], 'nothing but pixels goes back to the page');
    const { url, options } = env.calls[0];
    assert.equal(url, 'https://content-a.strava.com/identified/globalheat/sport_BackcountrySki/grayscale/12/663/1442.png?v=20&missing=empty');
    assert.deepEqual([options.credentials, options.referrerPolicy, options.redirect, options.headers], ['include', 'no-referrer', 'error', undefined]);
});

test('foreign senders, bad coordinates and private windows never reach Strava', async () => {
    const env = setup();
    assert.equal((await env.get({}, { ...sender, url: 'https://evil.example/' })).code, 'forbidden');
    for (const bad of [{ z: 7, x: 1, y: 1 }, { z: 16, x: 1, y: 1 }, { z: 12, x: 1.5, y: 1 }, { z: 12, x: 1, y: 4096 }, '12/1/1', null]) {
        assert.equal((await env.get({ coordinates: bad })).code, 'forbidden');
    }
    for (const bad of [undefined, null, 'all', 'run/../ride', 'sport_Golf', ['run']]) assert.equal((await env.get({ sport: bad })).code, 'forbidden');
    assert.equal((await env.get({}, { ...sender, tab: { ...sender.tab, incognito: true } })).code, 'strava-private-window');
    assert.equal(env.calls.length, 0);
});

test('a refused session answers the whole view once, then lets a retry through', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
    let status = 403;
    const env = setup({ respond: async () => status === 200 ? png() : new Response('<Error>MissingKey</Error>', { status }) });
    assert.equal((await env.get()).code, 'strava-sign-in-required');
    assert.equal((await env.get()).code, 'strava-sign-in-required');
    assert.equal(env.calls.length, 1, 'the other tiles do not repeat a refused request');
    status = 200; t.mock.timers.tick(2001);
    assert.equal((await env.get()).ok, true, 'coming back from Strava’s heatmap page recovers');
});

test('a Strava rate limit is honored across tabs and worker restarts', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
    const env = setup({ respond: async () => new Response('', { status: 429, headers: { 'retry-after': '900' } }) });
    const until = Date.now() + 900_000;
    assert.deepEqual(await env.get(), { ok: false, code: 'rate-limit', retryAt: until });
    assert.equal(env.session[STRAVA_COOLDOWN_KEY], until);
    const restarted = env.start();
    assert.deepEqual(await restarted.get({}, { ...sender, tab: { id: 2 } }), { ok: false, code: 'rate-limit', retryAt: until });
    assert.equal(env.calls.length, 1);
});

test('a longer wait than a deadline can hold still pauses for a day', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
    const minutes = 60_000, day = 24 * 60 * minutes;
    for (const [header, least, most] of [['172800', day - minutes, day], [new Date(Date.now() + 2 * day).toUTCString(), day - minutes, day],
        ['', 5 * minutes, 5 * minutes], ['soon', 5 * minutes, 5 * minutes]] as const) {
        const env = setup({ respond: async () => new Response('', { status: 429, headers: header ? { 'retry-after': header } : {} }) });
        const wait = Number((await env.get()).retryAt) - Date.now();
        assert.ok(wait >= least && wait <= most, `${header || 'no header'} waits ${wait} ms`);
        assert.equal((await env.start().get()).code, 'rate-limit', 'a restarted worker still reads the saved pause');
    }
});

test('an empty answer is a quiet area, while a missing or unreadable one is a failure', async () => {
    const answers: [Response, object][] = [
        [new Response(null, { status: 204 }), { ok: true, image: '' }],
        [new Response(new Uint8Array(), { headers: { 'content-type': 'image/png' } }), { ok: true, image: '' }],
        [new Response('gone', { status: 404 }), { ok: false }],
        [new Response('<html>', { headers: { 'content-type': 'text/html' } }), { ok: false }],
        [png(1024), { ok: false }],
        [new Response(new Uint8Array(1048577), { headers: { 'content-type': 'image/png' } }), { ok: false }],
        [new Response('', { status: 503 }), { ok: false, code: 'temporary' }],
    ];
    for (const [answer, expected] of answers) assert.deepEqual(await setup({ respond: async () => answer }).get(), expected);
    const env = setup({ respond: async () => new Response(null, { status: 204 }) });
    const fetchTile = createStravaTileFetch(async message => (env.handlers as Record<string, (message: object, from: object) => unknown>)[message.type](message, sender));
    assert.equal((await fetchTile(coordinates, { signal: new AbortController().signal, sport })).status, 204);
});

test('revoking access or closing the tab stops tiles already on their way', async () => {
    for (const stop of ['revoke', 'close', 'cancel'] as const) {
        const started = deferred<AbortSignal>();
        const env = setup({ respond: (_url, options) => new Promise((_, reject) => {
            const signal = required(options?.signal);
            signal.addEventListener('abort', () => reject(new DOMException('Cancelled.', 'AbortError')), { once: true });
            started.resolve(signal);
        }) });
        const pending = env.get({ requestId: 'held' }), signal = await started.promise;
        await env.accessChanged(); assert.equal(signal.aborted, false, 'an unrelated site change leaves tiles alone');
        if (stop === 'revoke') { env.access.granted = false; await env.accessChanged(); }
        else if (stop === 'close') env.cancelTab(1);
        else env.handlers.STRAVA_TILE_CANCEL({ requestId: 'held' }, sender);
        assert.equal(signal.aborted, true, stop); assert.equal((await pending).ok, false);
    }
});

test('Allow asks for Strava’s tile host alone, or opens the packaged page when the click cannot', async () => {
    const env = setup();
    assert.deepEqual(await env.handlers.STRAVA_PERMISSION_REQUEST({ origins: ['https://*/*'] }, sender), { ok: true });
    assert.deepEqual(env.asked, [{ origins: ['https://content-a.strava.com/*'] }]);
    env.access.gesture = false;
    assert.equal((await env.handlers.STRAVA_PERMISSION_REQUEST({}, sender)).code, 'permission-setup-opened');
    assert.deepEqual(env.opened, [{ url: 'moz-extension://self/strava-heatmap/access.html?tab=1', active: true, windowId: 4 }]);
    assert.deepEqual(await env.handlers.STRAVA_PERMISSION_REQUEST({}, { ...sender, url: 'https://evil.example/' }), { ok: false });
});

test('Strava hears nothing while the experimental switch is off, and gets its permission taken back', async () => {
    const env = setup(); env.access.enabled = false;
    assert.deepEqual(await env.get(), { ok: false, code: 'forbidden' }); assert.equal(env.calls.length, 0);
    await env.settingsChanged(); assert.deepEqual([env.access.removed, env.access.granted], [1, false]);
    await env.settingsChanged(); assert.equal(env.access.removed, 1, 'there is nothing left to take back');
});

test('turning the switch off stops tiles on their way, and other settings change nothing', async () => {
    const hold = deferred<Response>(), env = setup({ respond: (_url, options) => {
        options?.signal?.addEventListener('abort', () => hold.reject(new DOMException('Cancelled.', 'AbortError'))); return hold.promise; } });
    const reply = env.get(); while (!env.calls.length) await new Promise(resolve => setImmediate(resolve));
    await env.settingsChanged(); assert.equal(env.access.removed, 0);
    env.access.enabled = false; await env.settingsChanged();
    assert.equal((await reply).ok, false); assert.equal(env.access.removed, 1);
});

test('settings that cannot be read send nothing and keep the permission', async () => {
    const env = setup(); env.access.unreadable = true;
    assert.equal((await env.get()).ok, false); assert.equal(env.calls.length, 0);
    await assert.rejects(env.settingsChanged()); assert.equal(env.access.removed, 0);
});
