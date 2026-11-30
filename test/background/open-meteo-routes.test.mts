// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenMeteoRoutes } from '../../src/background/open-meteo-routes.ts';
import { openMeteoAuth as OpenMeteoAuth } from '../../src/weather/open-meteo-auth.ts';

const memoryArea = () => {
    const values: Record<string, unknown> = {};
    return {
        values,
        async get(keys: string | string[]) {
            return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(key => key in values).map(key => [key, structuredClone(values[key])]));
        },
        async set(items: Record<string, unknown>) { Object.assign(values, structuredClone(items)); },
        async remove(keys: string | string[]) { for (const key of Array.isArray(keys) ? keys : [keys]) delete values[key]; },
    };
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const ext = {
    runtime: { id: 'test-extension', getURL: (path: string) => `chrome-extension://test-extension/${path}` },
} as unknown as typeof chrome;
const settingsSender = { id: 'test-extension', url: 'chrome-extension://test-extension/options/options.html', tab: { id: 3 }, frameId: 0 } as chrome.runtime.MessageSender;
const peakSender = { id: 'test-extension', url: 'https://www.peakbagger.com/peak.aspx?pid=1', tab: { id: 4 }, frameId: 0 } as chrome.runtime.MessageSender;
const FREE = 'https://api.open-meteo.com/v1/forecast?latitude=46.85&longitude=-121.76&hourly=temperature_2m';

const harness = (respond: (url: string) => Response | Promise<Response> = () => json(200, { ok: true })) => {
    const area = memoryArea();
    const keyStore = OpenMeteoAuth.createKeyStore(area);
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        requests.push({ url, init });
        return respond(url);
    }) as typeof globalThis.fetch;
    const routes = createOpenMeteoRoutes({
        ext, keyStore, fetchFn, now: () => Date.parse('2026-11-25T12:00:00.000Z'),
        isPeakbaggerSender: sender => !!sender.url?.startsWith('https://www.peakbagger.com/'),
    });
    const call = (type: string, message: Record<string, unknown>, sender: chrome.runtime.MessageSender) =>
        (routes.handlers as Record<string, (m: Record<string, unknown>, s: chrome.runtime.MessageSender) => Promise<Record<string, unknown>>>)[type]!({ type, ...message }, sender);
    return { area, keyStore, requests, call };
};

test('only Settings manages the key', async () => {
    const h = harness();
    for (const type of ['OPEN_METEO_STATUS', 'OPEN_METEO_SAVE_KEY', 'OPEN_METEO_REMOVE_KEY']) {
        assert.equal((await h.call(type, { key: 'valid-key-123' }, peakSender)).ok, false, type);
    }
    assert.deepEqual((await h.call('OPEN_METEO_FETCH', { url: FREE }, settingsSender)).error, { code: 'forbidden' });
    assert.equal(h.requests.length, 0);
});

test('the standalone map can use the key only from its packaged top-level tab', async () => {
    const h = harness();
    await h.keyStore.setKey('valid-key-123');
    const mapSender = { ...settingsSender, url: ext.runtime.getURL('map/peak-map.html') };
    for (const sender of [
        { ...mapSender, frameId: 1 }, { ...mapSender, tab: undefined }, { ...mapSender, id: 'a-different-extension' },
        { ...mapSender, url: ext.runtime.getURL('map/another.html') },
    ]) {
        assert.deepEqual((await h.call('OPEN_METEO_FETCH', { url: FREE }, sender)).error, { code: 'forbidden' });
    }
    for (const type of ['OPEN_METEO_STATUS', 'OPEN_METEO_SAVE_KEY', 'OPEN_METEO_REMOVE_KEY']) {
        assert.equal((await h.call(type, { key: 'valid-key-123' }, mapSender)).ok, false);
    }
    assert.equal(h.requests.length, 0);
    assert.equal((await h.call('OPEN_METEO_FETCH', { url: FREE }, mapSender)).ok, true);
    assert.equal(h.requests.length, 1);
});

test('Save checks the key with one customer request before storing it', async () => {
    const h = harness();
    const saved = await h.call('OPEN_METEO_SAVE_KEY', { key: ' valid-key-123 ' }, settingsSender);
    assert.equal(saved.ok, true);
    assert.equal(h.requests.length, 1);
    const checked = new URL(h.requests[0]!.url);
    assert.equal(checked.hostname, 'customer-api.open-meteo.com');
    assert.equal(checked.searchParams.get('apikey'), 'valid-key-123');
    assert.equal(h.requests[0]!.init?.credentials, 'omit');
    assert.equal(h.requests[0]!.init?.referrerPolicy, 'no-referrer');
    assert.equal(await h.keyStore.getKey(), 'valid-key-123');
    assert.equal(h.area.values[OpenMeteoAuth.FLAG_KEY], true);
    const status = await h.call('OPEN_METEO_STATUS', {}, settingsSender);
    assert.equal(status.configured, true);
    assert.equal(status.issue, null);
    assert.equal(JSON.stringify(status).includes('valid-key-123'), false, 'status never returns the key');
});

test('a key Open-Meteo rejects is not saved, and the reason is shown', async () => {
    const h = harness(() => json(400, { error: true, reason: 'The supplied API key is invalid.' }));
    const reply = await h.call('OPEN_METEO_SAVE_KEY', { key: 'wrong-key-123' }, settingsSender);
    assert.equal(reply.ok, false);
    assert.match(String((reply.error as { message?: string }).message), /didn’t accept this key: The supplied API key is invalid\./);
    assert.equal(await h.keyStore.read(), null);
    assert.equal(h.area.values[OpenMeteoAuth.FLAG_KEY], undefined);
});

test('Save reports network failures and rate limits without storing the key', async () => {
    const offline = harness(() => { throw new TypeError('offline'); });
    const failed = await offline.call('OPEN_METEO_SAVE_KEY', { key: 'valid-key-123' }, settingsSender);
    assert.equal((failed.error as { code?: string }).code, 'network');
    assert.equal(await offline.keyStore.read(), null);
    const limited = harness(() => json(429, { error: true, reason: 'limit' }));
    assert.equal(((await limited.call('OPEN_METEO_SAVE_KEY', { key: 'valid-key-123' }, settingsSender)).error as { code?: string }).code, 'rate-limit');
    assert.equal(await limited.keyStore.read(), null);
    const malformed = harness();
    assert.equal(((await malformed.call('OPEN_METEO_SAVE_KEY', { key: 'has space' }, settingsSender)).error as { code?: string }).code, 'invalid-key');
    assert.equal(malformed.requests.length, 0);
});

test('a keyed request returns status, the headers clients read, and the body, but never the keyed URL', async () => {
    const h = harness(() => json(429, { reason: 'Too many' }, { 'retry-after': '60', 'set-cookie': 'x=1', 'x-other': 'y' }));
    await h.keyStore.setKey('valid-key-123');
    const reply = await h.call('OPEN_METEO_FETCH', { url: FREE }, peakSender);
    assert.equal(reply.ok, true);
    assert.equal(reply.status, 429);
    assert.deepEqual(reply.headers, { 'content-type': 'application/json', 'retry-after': '60' });
    assert.equal(JSON.stringify(reply).includes('valid-key-123'), false);
    const keyed = new URL(h.requests[0]!.url);
    assert.equal(keyed.hostname, 'customer-api.open-meteo.com');
    assert.equal(keyed.searchParams.get('latitude'), '46.85');
    assert.equal(keyed.searchParams.get('apikey'), 'valid-key-123');
    assert.equal(h.requests[0]!.init?.redirect, 'error');
});

test('a declined key asks the card to fall back and records why for Settings', async () => {
    const h = harness(() => json(401, { error: true, reason: 'API key expired' }));
    await h.keyStore.setKey('valid-key-123');
    const reply = await h.call('OPEN_METEO_FETCH', { url: FREE }, peakSender);
    assert.deepEqual(reply, { ok: false, fallback: true, error: { code: 'declined' } });
    const status = await h.call('OPEN_METEO_STATUS', {}, settingsSender);
    assert.equal((status.issue as { reason?: string }).reason, 'API key expired');
    assert.equal((status.issue as { status?: number }).status, 401);
});

test('an unrecognised 400 falls back without a note, and a missing key or network failure are classified separately', async () => {
    const bad = harness(() => json(400, { error: true, reason: 'Parameter \'models\' is invalid' }));
    await bad.keyStore.setKey('valid-key-123');
    const badReply = await bad.call('OPEN_METEO_FETCH', { url: FREE }, peakSender);
    assert.deepEqual(badReply, { ok: false, fallback: true, error: { code: 'declined' } }, 'the free service answers it the same way');
    assert.equal(await bad.keyStore.readIssue(), null, 'an ordinary bad request is not blamed on the key');
    await bad.call('OPEN_METEO_FETCH', { url: FREE }, peakSender);
    assert.equal(bad.requests.length, 2, 'only recognised declines are skipped');

    const outage = harness(() => json(503, { error: true, reason: 'down' }));
    await outage.keyStore.setKey('valid-key-123');
    assert.equal((await outage.call('OPEN_METEO_FETCH', { url: FREE }, peakSender)).status, 503);

    const none = harness();
    assert.deepEqual(await none.call('OPEN_METEO_FETCH', { url: FREE }, peakSender), { ok: false, fallback: true, error: { code: 'not-configured' } });
    assert.equal(none.requests.length, 0);

    const offline = harness(() => { throw new TypeError('offline'); });
    await offline.keyStore.setKey('valid-key-123');
    assert.deepEqual(await offline.call('OPEN_METEO_FETCH', { url: FREE }, peakSender), { ok: false, error: { code: 'network' } });

    assert.deepEqual((await none.call('OPEN_METEO_FETCH', { url: 'https://example.com/v1/forecast' }, peakSender)).error, { code: 'invalid-url' });
});

test('a declined API is skipped for this key, other APIs still use it, and success clears the note', async () => {
    const HISTORY = 'https://archive-api.open-meteo.com/v1/archive?latitude=1&longitude=2';
    let declineHistory = true;
    const h = harness(url => new URL(url).hostname.startsWith('customer-archive') && declineHistory
        ? json(400, { error: true, reason: 'Your API key secret-plan-key does not include this API' })
        : json(200, { ok: true }));
    await h.keyStore.setKey('secret-plan-key', '2026-11-25T10:00:00.000Z');
    assert.equal((await h.call('OPEN_METEO_FETCH', { url: HISTORY }, peakSender)).fallback, true);
    const issue = (await h.call('OPEN_METEO_STATUS', {}, settingsSender)).issue as { route?: string; reason?: string };
    assert.equal(issue.route, 'history');
    assert.equal(issue.reason, 'Your API key … does not include this API', 'the key is redacted from the stored reason');
    assert.equal((await h.call('OPEN_METEO_FETCH', { url: HISTORY }, peakSender)).fallback, true);
    assert.equal(h.requests.length, 1, 'the declined API is not retried with the key during the cooldown');
    assert.equal((await h.call('OPEN_METEO_FETCH', { url: FREE }, peakSender)).ok, true, 'forecasts still use the plan');
    assert.notEqual((await h.call('OPEN_METEO_STATUS', {}, settingsSender)).issue, null, 'success on another API keeps the note');

    // A newly saved key starts without the cooldown or the note.
    declineHistory = false;
    await h.call('OPEN_METEO_SAVE_KEY', { key: 'secret-plan-key' }, settingsSender);
    assert.equal((await h.call('OPEN_METEO_FETCH', { url: HISTORY }, peakSender)).ok, true);
    assert.equal((await h.call('OPEN_METEO_STATUS', {}, settingsSender)).issue, null);
});

test('an accepted request to the declined API clears the note', async () => {
    let decline = true;
    const h = harness(() => decline ? json(403, { error: true, reason: 'Forbidden' }) : json(200, { ok: true }));
    let clock = Date.parse('2026-11-25T12:00:00.000Z');
    const routes = createOpenMeteoRoutes({ ext, keyStore: h.keyStore, now: () => clock,
        fetchFn: (async () => decline ? json(403, { error: true, reason: 'Forbidden' }) : json(200, { ok: true })) as typeof fetch,
        isPeakbaggerSender: () => true });
    await h.keyStore.setKey('valid-key-123');
    await routes.handlers.OPEN_METEO_FETCH({ url: FREE }, peakSender);
    assert.equal((await h.keyStore.readIssue())?.status, 403);
    decline = false;
    clock += 31 * 60_000;
    assert.equal((await routes.handlers.OPEN_METEO_FETCH({ url: FREE }, peakSender) as { ok?: boolean }).ok, true);
    assert.equal(await h.keyStore.readIssue(), null);
});

test('Save distinguishes an Open-Meteo outage from a rejected key', async () => {
    const h = harness(() => json(502, { error: true, reason: 'Bad gateway' }));
    const reply = await h.call('OPEN_METEO_SAVE_KEY', { key: 'valid-key-123' }, settingsSender);
    assert.equal((reply.error as { code?: string }).code, 'service');
    assert.match(String((reply.error as { message?: string }).message), /unavailable right now/);
    assert.equal(await h.keyStore.read(), null);
});

test('Remove key clears the key, its flag and any recorded issue', async () => {
    const h = harness();
    await h.keyStore.setKey('valid-key-123');
    await h.keyStore.recordIssue({ status: 401, reason: 'x', route: 'forecast', at: '2026-11-25T12:00:00.000Z' }, 'valid-key-123');
    assert.equal((await h.call('OPEN_METEO_REMOVE_KEY', {}, settingsSender)).ok, true);
    assert.deepEqual(h.area.values, {});
});
