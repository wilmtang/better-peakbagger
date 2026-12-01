// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';

import { createRasterRequest, rasterProviderUrl, rasterSourceTemplate } from '../../src/maps/engine/raster-protocol.ts';
import { holdProtocol } from '../../src/maps/engine/protocols.ts';
import { rasterById } from '../../src/maps/catalog/basemaps.ts';

const topo = rasterById('L_AG')!;
const withUrl = (response: Response, url: string) => { Object.defineProperty(response, 'url', { value: url }); return response; };
const ok = (url: string, body = new Uint8Array([1, 2, 3]), headers: Record<string, string> = {}) =>
    withUrl(new Response(body, { status: 200, headers }), url);

test('raster protocol URLs map only to catalog templates with valid tile coordinates', () => {
    assert.equal(rasterSourceTemplate(topo), 'bpb-raster://L_AG/{z}/{x}/{y}');
    assert.equal(rasterProviderUrl('bpb-raster://L_AG/3/2/5')!.url,
        'https://services.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/3/5/2');
    for (const bad of ['bpb-raster://L_ZZ/3/2/5', 'bpb-raster://L_AG/3/8/1', 'bpb-raster://L_AG/25/1/1',
        'bpb-raster://L_AG/3/2/5/6', 'https://services.arcgisonline.com/x', 'bpb-raster://L_AG/3/2/-1', 'bpb-raster://BPB_MAPTOOLKIT/1/0/0']) {
        assert.equal(rasterProviderUrl(bad), null, bad);
    }
});

test('raster tiles are fetched without credentials, referrer or redirects and keep cache headers', async () => {
    const calls: [string, RequestInit][] = [];
    const request = createRasterRequest({ fetch: async (url, init) => {
        calls.push([String(url), init!]);
        return ok(String(url), new Uint8Array([9, 9]), { 'cache-control': 'max-age=60' });
    } });
    const reply = await request({ url: 'bpb-raster://L_AG/3/2/5' }, new AbortController());
    assert.equal(calls[0]![0], rasterProviderUrl('bpb-raster://L_AG/3/2/5')!.url);
    assert.equal(calls[0]![1].credentials, 'omit');
    assert.equal(calls[0]![1].referrerPolicy, 'no-referrer');
    assert.equal(calls[0]![1].redirect, 'error');
    assert.equal(reply.data.byteLength, 2);
    assert.equal(reply.cacheControl, 'max-age=60');
});

test('a 429 reports a rate limit with its retry time; other failures and foreign responses are errors', async () => {
    let limited: { id: string; retryAt?: number | null } | null = null;
    const now = Date.now();
    const request = createRasterRequest({
        onRateLimit: (entry, error) => { limited = { id: entry.id, retryAt: error.retryAt }; },
        fetch: async url => withUrl(new Response('', { status: 429, headers: { 'retry-after': '120' } }), String(url)),
    });
    await assert.rejects(request({ url: 'bpb-raster://L_AG/3/2/5' }, new AbortController()), (error: Error & { code?: string }) => error.code === 'rate-limit');
    assert.equal(limited!.id, 'L_AG');
    assert(limited!.retryAt! >= now + 119_000 && limited!.retryAt! <= now + 121_000 + 1000);

    const forbidden = createRasterRequest({ fetch: async url => withUrl(new Response('', { status: 403 }), String(url)) });
    await assert.rejects(forbidden({ url: 'bpb-raster://L_AG/3/2/5' }, new AbortController()), (error: Error & { status?: number }) => error.status === 403);
    const elsewhere = createRasterRequest({ fetch: async () => ok('https://evil.example/tile.png') });
    await assert.rejects(elsewhere({ url: 'bpb-raster://L_AG/3/2/5' }, new AbortController()), /Unapproved raster tile response/);
    await assert.rejects(createRasterRequest()({ url: 'bpb-raster://L_ZZ/1/0/0' }, new AbortController()), /Unapproved raster tile/);
});

test('a 429 whose Retry-After is not readable cross-origin still cools down for five minutes', async () => {
    let retryAt = 0;
    const now = Date.now();
    const request = createRasterRequest({ onRateLimit: (_, error) => { retryAt = error.retryAt!; },
        fetch: async url => withUrl(new Response('', { status: 429 }), String(url)) });
    await assert.rejects(request({ url: 'bpb-raster://L_AG/3/2/5' }, new AbortController()));
    assert(retryAt >= now + 299_000 && retryAt <= now + 301_000 + 1000);
});

test('an oversized tile is refused before its body is read', async () => {
    let read = false;
    const request = createRasterRequest({ fetch: async url => {
        const response = withUrl(new Response('x', { headers: { 'content-length': String(5 * 1024 * 1024) } }), String(url));
        Object.defineProperty(response, 'arrayBuffer', { value: async () => { read = true; return new ArrayBuffer(0); } });
        return response;
    } });
    await assert.rejects(request({ url: 'bpb-raster://L_AG/3/2/5' }, new AbortController()), /too large/);
    assert.equal(read, false);
});

test('cancellation stops a pending raster fetch', async () => {
    const controller = new AbortController();
    const request = createRasterRequest({ fetch: () => new Promise<Response>(() => {}) });
    const pending = request({ url: 'bpb-raster://L_AG/3/2/5' }, controller);
    controller.abort();
    await assert.rejects(pending, (error: Error) => error.name === 'AbortError');
});

test('a protocol has one owner per document and is removed with its last hold', () => {
    const added: string[] = [], removed: string[] = [];
    const maplibre = { addProtocol: (name: string) => { added.push(name); }, removeProtocol: (name: string) => { removed.push(name); } } as never;
    const handler = (async () => ({ data: new ArrayBuffer(0) })) as never;
    const first = holdProtocol(maplibre, 'bpb-x', handler);
    const second = holdProtocol(maplibre, 'bpb-x', handler);
    assert.throws(() => holdProtocol(maplibre, 'bpb-x', (async () => ({ data: new ArrayBuffer(0) })) as never), /another owner/);
    first(); first();
    assert.deepEqual(removed, []);
    second();
    assert.deepEqual([added, removed], [['bpb-x'], ['bpb-x']]);
});
