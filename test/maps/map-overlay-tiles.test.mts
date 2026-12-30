// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createOverlayTiles, type OverlayActivityState, type OverlayTileError } from '../../src/maps/map-overlay-tiles.ts';
import { slopePng, steepTerrain } from '../helpers/slope-png.mts';
import { deferred } from '../helpers/deferred.mts';
import { required } from '../helpers/required.mts';

// The renderer reads these canvas methods only. The tests observe publication
// without asking the host to decode an image or run a real canvas renderer.
type CanvasFixture = { width?: number; height?: number; getContext(): object };
const asCanvas = (fixture: CanvasFixture) => fixture as unknown as HTMLCanvasElement;
const asDocument = (createElement: () => CanvasFixture) => ({ createElement }) as unknown as Document;

type ResponseRelease = (response: Response) => void;
type HeldRequest = { url: RequestInfo | URL; signal: AbortSignal; resolve: ResponseRelease };
const rateLimited = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'rate-limit';
const png = slopePng(steepTerrain());
const document = asDocument(() => ({ width: 256, height: 256, getContext: () => ({ clearRect() {}, drawImage() {}, getImageData: () => ({data:new Uint8ClampedArray(steepTerrain())}), putImageData() {} }) }));
const tick = () => new Promise(resolve => setImmediate(resolve));
const mockBitmap = (t: TestContext) => {
    const previous = globalThis.createImageBitmap;
    globalThis.createImageBitmap = async () => ({ width: 256, height: 256, close() {} }) as ImageBitmap;
    t.after(() => { if (previous === undefined) Reflect.deleteProperty(globalThis, 'createImageBitmap'); else globalThis.createImageBitmap = previous; });
};

test('buffered tiles outside overlay coverage stay clear without contacting a provider', async () => {
    let requests = 0;
    const tiles = createOverlayTiles({ document, fetchImpl: async () => { requests++; throw new Error('Out-of-region request'); } });
    tiles.setScenes([{ id: 'polar_scene', bounds: [-180, -90, 180, 90] }]);
    const tile = (lon: number, lat: number) => ({ z: 12, x: Math.floor((lon + 180) / 360 * 4096), y: Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 4096) });
    try {
        for (const id of ['slope', 'land', 'snow']) await tiles.draw(id, tile(7.65, 45.98), tiles.canvas());
        await tiles.draw('sentinel', tile(-86, -78), tiles.canvas());
        assert.equal(requests, 0);
    } finally { tiles.dispose(); }
});

test('tile ownership bounds concurrency to four and off aborts queued and active work', async () => {
    const held: HeldRequest[] = [], failures: [string, OverlayTileError][] = [];
    const tiles = createOverlayTiles({ document, fetchImpl: (url, options) => new Promise(resolve => held.push({ url, signal: required(options?.signal), resolve })), onError: (...args) => failures.push(args) });
    const results = Array.from({ length: 10 }, (_, x) => tiles.draw('slope', { z: 11, x, y: 200 }, tiles.canvas()).then(() => 'unexpected', error => error.name));
    await tick(); assert.equal(held.length, 4);
    tiles.cancel('slope'); assert.ok(held.every(request => request.signal.aborted));
    for (const request of held) request.resolve(new Response(png, { headers: { 'content-type': 'image/png' } }));
    assert.deepEqual(await Promise.all(results), Array(10).fill('AbortError'));
    assert.equal(failures.length, 0); assert.equal(held.length, 4, 'cancelled queue cannot start another request'); tiles.dispose();
});
test('tile transport rejects over-budget responses before decoding and surfaces the provider error', async () => {
    const failures: [string, string][] = [], tiles = createOverlayTiles({ document, fetchImpl: async () => new Response('', { headers: { 'content-type': 'image/png', 'content-length': String(5 * 1024 * 1024) } }),
        onError: (id, error) => failures.push([id, error.message]) });
    await assert.rejects(tiles.draw('land', { z: 10, x: 163, y: 359 }, tiles.canvas()), /too large/);
    assert.deepEqual(failures, [['land', 'Map tile too large.']]); tiles.dispose();
});
test('a provider cooldown blocks new tile work until an explicit allowed retry', async () => {
    let requests = 0;
    const tiles = createOverlayTiles({ document, fetchImpl: async () => { requests++; return new Response('', { status: 429, headers: { 'retry-after': '120' } }); } });
    const draw = () => tiles.draw('land', { z: 10, x: 163, y: 359 }, tiles.canvas());
    await assert.rejects(draw(), rateLimited);
    assert.equal(tiles.retry('land'), false, 'a renderer command cannot bypass the provider deadline');
    await assert.rejects(draw(), rateLimited); assert.equal(requests, 1);
    tiles.dispose();
});
test('a snow catalogue rate limit cancels image work and blocks new tiles through the same owner', async () => {
    let requests = 0;
    const tiles = createOverlayTiles({ document, fetchImpl: async () => { requests++; throw new Error('Must remain idle'); } });
    try {
        tiles.cooldown('snow', Date.now() + 600000);
        await assert.rejects(tiles.draw('snow', { z: 9, x: 82, y: 180 }, tiles.canvas()), rateLimited);
        assert.equal(tiles.retry('snow'), false); assert.equal(requests, 0);
    } finally { tiles.dispose(); }
});
for (const retryAfter of ['5', null]) test(`concurrent public-land limits retain the longest provider deadline (${retryAfter ?? 'missing'} Retry-After)`, async t => {
    const now = Date.now(); t.mock.method(Date, 'now', () => now);
    const held: ResponseRelease[] = [], states: OverlayActivityState[] = [];
    const tiles = createOverlayTiles({ document, onActivity: (_id, state) => states.push(state),
        fetchImpl: () => new Promise(resolve => held.push(resolve)) });
    const draw = (x: number) => tiles.draw('land', { z: 10, x, y: 359 }, tiles.canvas()).catch((error: OverlayTileError) => error);
    try {
        const first = draw(163), second = draw(164); await tick(); assert.equal(held.length, 2);
        held[0](new Response('', { status: 429, headers: { 'retry-after': '600' } })); await first;
        held[1](new Response('', { status: 429, headers: retryAfter ? { 'retry-after': retryAfter } : {} })); await second;
        assert.equal(required(states.at(-1)).providerCooldowns?.us, now + 600000);
        tiles.landCooldowns({ us: now + 10000 });
        const blocked = await draw(165);
        assert.ok('retryAt' in blocked);
        assert.equal(blocked.retryAt, now + 600000, 'a shorter handoff cannot replace the retained provider limit');
        assert.equal(held.length, 2, 'no new request escapes the retained limit');
    } finally { tiles.dispose(); }
});
test('incomplete Alberta pages never publish a partially colored tile', async () => {
    let filled = 0, published = 0;
    const canvasDocument = asDocument(() => ({ getContext: () => ({ beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() { filled++; } }) }));
    const tiles = createOverlayTiles({ document: canvasDocument, fetchImpl: async () => new Response(JSON.stringify({ spatialReference: { wkid: 3857 }, exceededTransferLimit: true,
        features: [{ attributes: { objectid: 1, crownclass: 'Provincial' }, geometry: { rings: [[[0,0],[1,0],[1,1],[0,0]]] } }],
    })) });
    const z = 12, longitude = -115.57, latitude = 51.18;
    const coordinates = { z, x: Math.floor((longitude + 180) / 360 * 2 ** z), y: Math.floor((1 - Math.asinh(Math.tan(latitude * Math.PI / 180)) / Math.PI) / 2 * 2 ** z) };
    const output = asCanvas({ getContext: () => ({ clearRect() { published++; }, drawImage() { published++; } }) });
    await assert.rejects(tiles.draw('land', coordinates, output), /Incomplete Alberta/);
    assert.equal(filled, 1, 'a working polygon was drawn before the incomplete page was detected');
    assert.equal(published, 0, 'the visible canvas retains its prior content'); tiles.dispose();
});
test('tile activity reports pending through the body, then clears failures only after a successful retry', async t => {
    mockBitmap(t);
    const states: ({ id: string } & OverlayActivityState)[] = [], held: ResponseRelease[] = [];
    const tiles = createOverlayTiles({ document, onActivity: (id, state) => states.push({ id, ...state }),
        fetchImpl: () => new Promise(resolve => held.push(resolve)) });
    const draw = () => tiles.draw('land', { z: 10, x: 163, y: 359 }, tiles.canvas());
    const first = draw(); await tick(); assert.equal(required(states.at(-1)).pending, true);
    required(held.shift())(new Response('', { status: 404 })); await assert.rejects(first);
    assert.equal(required(states.at(-1)).pending, false); assert.equal(required(states.at(-1)).error, true);
    assert.equal(tiles.retry('land'), true);
    const next = draw(); await tick(); assert.equal(required(states.at(-1)).pending, true); assert.equal(required(states.at(-1)).error, false);
    let body: ReadableStreamDefaultController<Uint8Array> | undefined;
    required(held.shift())(new Response(new ReadableStream<Uint8Array>({ start(controller) { body = controller; } }), { headers: { 'content-type': 'image/png' } }));
    await tick(); assert.equal(required(states.at(-1)).pending, true, 'HTTP headers alone do not mean the tile is loaded');
    const stream = required(body);
    stream.enqueue(new Uint8Array([1])); stream.close(); await next;
    assert.deepEqual(states.at(-1), { id: 'land', pending: false, error: false, partial: false, complete: true, permission: false, retryAt: 0, providerCooldowns: {} }); tiles.dispose();
});
test('cancelled tile completions cannot clear a newer loading batch', async t => {
    mockBitmap(t);
    const states: OverlayActivityState[] = [], held: ResponseRelease[] = [];
    const tiles = createOverlayTiles({ document, onActivity: (_id, state) => states.push(state), fetchImpl: () => new Promise(resolve => held.push(resolve)) });
    const draw = () => tiles.draw('slope', { z: 11, x: 326, y: 718 }, tiles.canvas());
    const stale = draw().catch((error: OverlayTileError) => error.name); await tick(); tiles.retry('slope');
    const current = draw(); await tick();
    const image = () => new Response(png, { headers: { 'content-type': 'image/png' } });
    held[0](image()); assert.equal(await stale, 'AbortError'); assert.equal(required(states.at(-1)).pending, true);
    held[1](image()); await current; assert.equal(required(states.at(-1)).complete, true); tiles.dispose();
});

for (const id of ['slope', 'land', 'snow', 'sentinel', 'strava']) test(`a temporary ${id} failure recovers once without showing a terminal layer error`, async t => {
    mockBitmap(t);
    let calls = 0; const errors: OverlayTileError[] = [], states: OverlayActivityState[] = [];
    const answer = async () => ++calls === 1 ? new Response('', { status: 503 }) : new Response(png, { headers: { 'content-type': 'image/png' } });
    const tiles = createOverlayTiles({ document, retryDelayMs: 0, onError: (_id, error) => errors.push(error), onActivity: (_id, state) => states.push(state),
        ...(id === 'strava' ? { fetchImpl: async () => { throw new Error('Strava tiles come from the worker.'); }, fetchStravaTile: answer } : { fetchImpl: answer }) });
    if (id === 'sentinel') tiles.setScenes([{ id: 'scene_new', bounds: [-122, 46, -121, 47] }]);
    try {
        await tiles.draw(id, { z: 14, x: 2666, y: 5796 }, tiles.canvas());
        assert.equal(calls, 2); assert.equal(errors.length, 0);
        assert.equal(required(states.at(-1)).error, false); assert.equal(required(states.at(-1)).complete, true);
    } finally { tiles.dispose(); }
});

test('a BC permission or service failure cannot erase validated US coverage in the same land tile', async t => {
    mockBitmap(t);
    for (const failure of [Object.assign(new Error('Allow BC'), { code: 'bc-permission-required' }), Object.assign(new Error('BC limited'), { code: 'rate-limit', retryAt: Date.now() + 120000 })]) {
        const states: OverlayActivityState[] = []; let usCalls = 0, bcCalls = 0;
        const tiles = createOverlayTiles({ document, onActivity: (_id, state) => states.push(state),
            fetchImpl: async () => { usCalls++; return new Response(png, { headers: { 'content-type': 'image/png' } }); },
            fetchBCTile: async () => { bcCalls++; throw failure; } });
        try {
            const coordinates = { z: 10, x: 164, y: 351 };
            await tiles.draw('land', coordinates, tiles.canvas());
            assert.equal(required(states.at(-1)).partial, true); assert.equal(required(states.at(-1)).error, true);
            assert.equal(required(states.at(-1)).permission, failure.code === 'bc-permission-required');
            assert.equal(tiles.failed('land', coordinates), true);
            assert.equal(usCalls, 1); assert.equal(bcCalls, 1);
            if (failure.code === 'rate-limit') {
                await tiles.draw('land', { ...coordinates, x: 163 }, tiles.canvas());
                assert.equal(bcCalls, 1, 'BC cooldown does not replay provider requests');
                assert.equal(usCalls, 2, 'the same cooldown does not block valid US coverage');
                assert.ok('retryAt' in failure);
                assert.equal(required(states.at(-1)).providerCooldowns?.bc, failure.retryAt);
            }
        } finally { tiles.dispose(); }
    }
});

test('slope feedback describes partial coverage and retires unloaded failures', async t => {
    mockBitmap(t);
    const states: OverlayActivityState[] = []; let fail = true, calls = 0;
    const tiles = createOverlayTiles({ document, retryDelayMs: 0, onActivity: (_id, state) => states.push(state), fetchImpl: async () => {
        calls++; return fail ? new Response('', { status: 503 }) : new Response(png, { headers: { 'content-type': 'image/png' } });
    } });
    const missing = { z: 14, x: 2666, y: 5796 }, loaded = { ...missing, x: 2667 };
    try {
        await assert.rejects(tiles.draw('slope', missing, tiles.canvas())); assert.equal(calls, 2, 'automatic recovery is bounded');
        fail = false; await tiles.draw('slope', loaded, tiles.canvas());
        assert.equal(required(states.at(-1)).error, true, 'a real missing tile remains reported');
        assert.equal(required(states.at(-1)).partial, true, 'available shading is distinct from a failed layer');
        tiles.forget('slope', missing);
        assert.equal(required(states.at(-1)).error, false, 'an unloaded tile cannot leave a permanent warning');
        assert.equal(required(states.at(-1)).complete, true);
    } finally { tiles.dispose(); }
});

test('permanent slope errors and rate limits are not automatically retried', async () => {
    for (const status of [400, 404, 429]) {
        let calls = 0;
        const tiles = createOverlayTiles({ document, retryDelayMs: 0, fetchImpl: async () => { calls++; return new Response('', { status }); } });
        try { await assert.rejects(tiles.draw('slope', { z: 14, x: 2666, y: 5796 }, tiles.canvas())); assert.equal(calls, 1); }
        finally { tiles.dispose(); }
    }
});

test('turning slope off during recovery cancels its delay and starts no replacement request', async () => {
    let calls = 0;
    const reachedFailure = deferred<void>();
    const tiles = createOverlayTiles({ document, retryDelayMs: 60000, fetchImpl: async () => { calls++; reachedFailure.resolve(); return new Response('', { status: 503 }); } });
    const drawing = tiles.draw('slope', { z: 14, x: 2666, y: 5796 }, tiles.canvas());
    await reachedFailure.promise; await tick(); tiles.cancel('slope');
    await assert.rejects(drawing, { name: 'AbortError' }); assert.equal(calls, 1); tiles.dispose();
});

test('a late offscreen slope failure cannot poison the new view', async t => {
    mockBitmap(t);
    const held: ResponseRelease[] = [], states: OverlayActivityState[] = [], errors: OverlayTileError[] = [];
    const tiles = createOverlayTiles({ document, onActivity: (_id, state) => states.push(state), onError: (_id, error) => errors.push(error),
        fetchImpl: () => new Promise(resolve => held.push(resolve)) });
    const stale = { z: 14, x: 2666, y: 5796 }, current = { ...stale, x: 2670 };
    try {
        const first = tiles.draw('slope', stale, tiles.canvas()).catch((error: OverlayTileError) => error.status); await tick();
        const next = tiles.draw('slope', current, tiles.canvas()); await tick();
        tiles.retain('slope', [current]);
        held[1](new Response(png, { headers: { 'content-type': 'image/png' } })); await next;
        held[0](new Response('', { status: 404 })); assert.equal(await first, 404);
        assert.equal(required(states.at(-1)).error, false); assert.equal(errors.length, 0);
    } finally { tiles.dispose(); }
});


test('changing land types cancels stale pixels and empty selection contacts no provider', async t => {
    mockBitmap(t);
    const held: HeldRequest[] = []; let published = 0;
    const tiles = createOverlayTiles({ document, fetchImpl: (url, options) => new Promise(resolve => held.push({ url, signal: required(options?.signal), resolve })) });
    const output = asCanvas({ getContext: () => ({ clearRect() { published++; }, drawImage() { published++; } }) });
    try {
        const old = tiles.draw('land', { z: 10, x: 163, y: 359 }, output).catch((error: OverlayTileError) => error.name);
        await tick(); assert.equal(held.length, 1);
        assert.equal(tiles.setLandTypes(['BLM']), true); assert.equal(held[0].signal.aborted, true);
        held[0].resolve(new Response(png, { headers: { 'content-type': 'image/png' } }));
        assert.equal(await old, 'AbortError'); assert.equal(published, 0, 'old selection cannot recolor a visible tile');
        assert.equal(tiles.setLandTypes(['BLM']), false, 'opacity and pan updates leave the current filter attached');
        tiles.setLandTypes([]);
        await tiles.draw('land', { z: 10, x: 163, y: 359 }, output);
        assert.equal(held.length, 1); assert.equal(published, 2, 'empty selection commits a clear tile without a request');
    } finally { tiles.dispose(); }
});

for (const change of ['retain','forget','replace']) test(`an AWS terrain cooldown survives ${change} without attaching the old failure to a new tile`, async t => {
    mockBitmap(t);
    let now = Date.now();
    t.mock.method(Date,'now',() => now);
    const deadlines: number[] = [], held = deferred<Response>();
    let requests = 0;
    const tiles = createOverlayTiles({document, onError: (_id,error) => deadlines.push(error.retryAt!),
        fetchImpl: async () => ++requests === 1 ? held.promise : new Response(png,{headers:{'content-type':'image/png'}})});
    const stale = {z:12,x:675,y:1421}, current = {...stale,x:676};
    const draw = (id = 'slope', tile = current) => tiles.draw(id,tile,tiles.canvas());
    try {
        const first = draw('slope',stale); await tick();
        if (change === 'replace') await draw('slope',stale);
        else if (change === 'forget') tiles.forget('slope',stale);
        else tiles.retain('slope',[current]);
        held.resolve(new Response('',{status:429,headers:{'retry-after':'120'}}));
        await assert.rejects(first,rateLimited);
        const before = requests;
        await assert.rejects(draw(),rateLimited);
        assert.equal(requests,before);
        assert.deepEqual(deadlines,[now+120000]);
        assert.equal(tiles.failed('slope',stale),false);
        assert.equal(tiles.retry('slope'),false);
        await draw('snow'); assert.equal(requests,before+1);
        now += 120001;
        assert.equal(tiles.retry('slope'),true);
        await draw(); assert.equal(requests,before+2);
    } finally { tiles.dispose(); }
});

test('simultaneous slope 429s keep the longest deadline and stop the queued fifth request', async t => {
    const now = Date.now(), held: ResponseRelease[] = [], deadlines: number[] = [];
    t.mock.method(Date,'now',() => now);
    const tiles = createOverlayTiles({document,onError: (_id,error) => deadlines.push(error.retryAt!),
        fetchImpl: () => new Promise(resolve => held.push(resolve))});
    const draw = (x:number) => tiles.draw('slope',{z:12,x,y:1421},tiles.canvas());
    try {
        const results = Promise.allSettled([673,674,675,676,677].map(draw));
        await tick();
        for (const [index,resolve] of held.entries()) resolve(new Response('',{status:429,
            headers:{'retry-after':['10','120','600','5'][index]}}));
        await results;
        assert.equal(held.length,4);
        tiles.cooldown('slope',now+1000);
        await assert.rejects(draw(678),{retryAt:now+600000});
        assert.equal(deadlines.at(-1),now+600000);
        assert.equal(held.length,4);
    } finally { tiles.dispose(); }
});

test('disposal silences late slope limits', async () => {
    const held = deferred<Response>(), errors: string[] = [];
    const tiles = createOverlayTiles({document,fetchImpl: () => held.promise,onError: id => errors.push(id)});
    const first = tiles.draw('slope',{z:12,x:675,y:1421},tiles.canvas());
    await tick(); tiles.dispose();
    held.resolve(new Response('',{status:429}));
    await assert.rejects(first);
    assert.deepEqual(errors,[]);
});

test('a sibling releasing its permit cannot dispatch more slope work after 429 headers', async () => {
    const held: ResponseRelease[] = [];
    const tiles = createOverlayTiles({document,fetchImpl: () => new Promise(resolve => held.push(resolve))});
    const results = Promise.allSettled([673,674,675,676,677].map(x => tiles.draw('slope',{z:12,x,y:1421},tiles.canvas())));
    try {
        await tick();
        held[0](new Response('',{status:404}));
        // The first failure is already unwinding through retryTransient
        // when the second request sees the provider's stop instruction.
        await Promise.resolve();
        held[1](new Response('',{status:429}));
        await tick();
        assert.equal(held.length,4,'an observed 429 prevents dispatch from a concurrently released slot');
    } finally {
        tiles.dispose();
        for (const resolve of held.slice(2)) resolve(new Response('',{status:404}));
        await results;
    }
});

test('a transferred slope cooldown cancels backoff before a second attempt', async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    let requests = 0;
    const tiles = createOverlayTiles({document,fetchImpl: async () => { requests++; return new Response('',{status:503}); }});
    try {
        const work = tiles.draw('slope',{z:12,x:675,y:1421},tiles.canvas());
        await tick();
        tiles.cooldown('slope',Date.now()+120000);
        t.mock.timers.tick(350);
        await assert.rejects(work,{name:'AbortError'});
        assert.equal(requests,1);
    } finally { tiles.dispose(); }
});

test('local slope fetches one anonymous elevation tile and publishes classified pixels only', async t => {
    mockBitmap(t);
    const urls: string[] = [];
    const colors: number[][] = [];
    const doc = asDocument(() => ({getContext:()=>({
        drawImage() {}, clearRect() {},
        getImageData:()=>({data:new Uint8ClampedArray(steepTerrain())}),
        putImageData(pixels:ImageData) { colors.push(Array.from(pixels.data.slice(512,516))); },
    })}));
    const tiles = createOverlayTiles({document:doc, fetchImpl:async (url,options)=>{
        urls.push(String(url));
        assert.equal(options?.credentials,'omit');
        assert.equal(options?.referrerPolicy,'no-referrer');
        assert.equal(options?.redirect,'error');
        return new Response(png,{headers:{'content-type':'image/png'}});
    }});
    try {
        await tiles.draw('slope',{z:10,x:168,y:355},tiles.canvas());
        assert.deepEqual(urls,[]);
        await tiles.draw('slope',{z:12,x:675-4096,y:1421},tiles.canvas());
        assert.deepEqual(urls,['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/675/1421.png']);
        assert.deepEqual(colors,[[70,45,112,255]]);
    } finally { tiles.dispose(); }
});

test('switching the slope source cancels old work and keeps each provider’s limit apart', async t => {
    mockBitmap(t);
    const held: HeldRequest[] = [], errors: OverlayTileError[] = [], outcomes: OverlayActivityState[] = [];
    const tiles = createOverlayTiles({ document, slopeSource: null, onError: (_id, error) => errors.push(error), onActivity: (_id, state) => outcomes.push(state),
        fetchImpl: (url, options) => new Promise((resolve, reject) => {
            const signal = options!.signal!; held.push({ url, signal, resolve });
            signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')));
        }) });
    const draw = (x = 675) => tiles.draw('slope', { z: 12, x, y: 1421 }, tiles.canvas());
    const image = () => new Response(png, { headers: { 'content-type': 'image/png' } });
    try {
        await assert.rejects(draw(), { name: 'AbortError' }); assert.equal(held.length, 0, 'no source means no request');
        assert.equal(tiles.setSlopeSource('aws'), true); assert.equal(tiles.setSlopeSource('aws'), false);
        const first = draw(); await tick();
        assert.match(String(held[0].url), /^https:\/\/s3\.amazonaws\.com\/elevation-tiles-prod\/terrarium\/12\/675\/1421\.png$/);
        tiles.setSlopeSource('usgs'); assert.equal(held[0].signal.aborted, true);
        await assert.rejects(first, { name: 'AbortError' });
        const second = draw(); await tick();
        const url = new URL(String(held[1].url)); assert.equal(url.hostname, 'elevation.nationalmap.gov');
        assert.match(url.searchParams.get('renderingRule')!, /"outputPixelType":"F32"/);
        assert.equal(held.length, 2, 'only the selected provider is contacted');
        held[1].resolve(new Response('', { status: 429, headers: { 'retry-after': '120' } }));
        await assert.rejects(second, rateLimited); assert.equal(errors.at(-1)!.slopeSource, 'usgs');
        await assert.rejects(draw(), rateLimited); assert.equal(held.length, 2, 'the limited provider is not asked again');
        tiles.setSlopeSource('aws'); const third = draw(); await tick(); assert.equal(held.length, 3, 'the other provider is free');
        // A transferred limit for the source not in use must not stop this one.
        tiles.cooldown('slope', Date.now() + 300000, 'usgs'); assert.equal(held[2].signal.aborted, false);
        held[2].resolve(image()); await third; assert.equal(outcomes.at(-1)!.complete, true);
        tiles.setSlopeSource('usgs'); await assert.rejects(draw(676), rateLimited); assert.equal(held.length, 3, 'its limit outlives AWS → USGS → AWS → USGS');
        tiles.setSlopeSource(null); await assert.rejects(draw(677), { name: 'AbortError' }); assert.equal(held.length, 3);
    } finally { tiles.dispose(); }
});
