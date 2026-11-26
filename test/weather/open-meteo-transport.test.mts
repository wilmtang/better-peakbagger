// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenMeteoFetch } from '../../src/weather/open-meteo-transport.ts';
import { openMeteoKey as Key } from '../../src/weather/open-meteo-key.ts';

const FREE = 'https://api.open-meteo.com/v1/forecast?latitude=1&longitude=2';
const META = 'https://api.open-meteo.com/data/ncep_gfs013/static/meta.json';

const harness = ({ keyed = true, reply = (_message: unknown): unknown => ({ ok: true, status: 200, headers: { 'content-type': 'application/json' }, body: '{"a":1}' }) } = {}) => {
    const sent: unknown[] = [];
    const direct: string[] = [];
    let listener: ((changes: Record<string, { newValue?: unknown }>, area: string) => void) | null = null;
    const extensionApi = {
        runtime: { id: 'test', sendMessage: async (message: unknown) => { sent.push(message); return reply(message); } },
        storage: {
            local: { get: async () => (keyed ? { [Key.FLAG_KEY]: true } : {}) },
            onChanged: { addListener: (next: typeof listener) => { listener = next; } },
        },
    };
    const fetchFn = (async (input: RequestInfo | URL) => {
        direct.push(String(input));
        return new Response('{"free":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof globalThis.fetch;
    return { fetch: createOpenMeteoFetch({ extensionApi, fetchFn }), sent, direct, change: (value: unknown) => listener?.({ [Key.FLAG_KEY]: { newValue: value } }, 'local') };
};

test('without a saved key every request goes straight to the free service', async () => {
    const h = harness({ keyed: false });
    const response = await h.fetch(FREE);
    assert.deepEqual(await response.json(), { free: true });
    assert.deepEqual(h.direct, [FREE]);
    assert.equal(h.sent.length, 0);
});

test('with a saved key, data requests go through the worker and come back as a normal Response', async () => {
    const h = harness();
    const response = await h.fetch(FREE, { credentials: 'omit' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.deepEqual(await response.json(), { a: 1 });
    assert.deepEqual(h.sent, [{ type: Key.FETCH_MESSAGE, url: FREE }]);
    assert.equal(h.direct.length, 0);
});

test('metadata requests never go through the worker', async () => {
    const h = harness();
    await h.fetch(META);
    assert.deepEqual(h.direct, [META]);
    assert.equal(h.sent.length, 0);
});

test('a declined key, a missing key or an unavailable worker falls back to the free service once', async () => {
    for (const reply of [
        () => ({ ok: false, fallback: true, error: { code: 'declined' } }),
        () => ({ ok: false, fallback: true, error: { code: 'not-configured' } }),
        () => undefined,
        () => { throw new Error('Extension context invalidated.'); },
    ]) {
        const h = harness({ reply });
        assert.deepEqual(await (await h.fetch(FREE)).json(), { free: true });
        assert.deepEqual(h.direct, [FREE]);
    }
});

test('a keyed network failure or timeout is reported without spending a free request', async () => {
    for (const code of ['network', 'timeout']) {
        const h = harness({ reply: () => ({ ok: false, error: { code } }) });
        await assert.rejects(h.fetch(FREE), TypeError);
        assert.equal(h.direct.length, 0);
    }
});

test('a worker error reply still falls back to the free service', async () => {
    for (const reply of [
        () => ({ ok: false, error: { code: 'forbidden' } }),
        () => ({ phase: 'error', error: { message: 'storage unavailable' } }),
        () => ({ ok: true, status: 'bad', body: 1 }),
    ]) {
        const h = harness({ reply });
        assert.deepEqual(await (await h.fetch(FREE)).json(), { free: true });
        assert.deepEqual(h.direct, [FREE]);
    }
});

test('an HTTP error status passes through for the client to classify', async () => {
    const h = harness({ reply: () => ({ ok: true, status: 429, headers: { 'retry-after': '30' }, body: '' }) });
    const response = await h.fetch(FREE);
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('retry-after'), '30');
});

test('cancelling rejects with AbortError while the worker reply is pending', async () => {
    let release!: () => void;
    const h = harness({ reply: () => new Promise(resolve => { release = () => resolve({ ok: true, status: 200, headers: {}, body: '{}' }); }) });
    const controller = new AbortController();
    const pending = h.fetch(FREE, { signal: controller.signal });
    await new Promise(resolve => setTimeout(resolve, 0));
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    release();
    const already = new AbortController(); already.abort();
    await assert.rejects(h.fetch(FREE, { signal: already.signal }), { name: 'AbortError' });
});

test('saving or removing a key in Settings takes effect without reloading the page', async () => {
    const h = harness({ keyed: false });
    await h.fetch(FREE);
    h.change(true);
    await h.fetch(FREE);
    h.change(undefined);
    await h.fetch(FREE);
    assert.equal(h.direct.length, 2);
    assert.equal(h.sent.length, 1);
});
