/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForCondition } from '../../scripts/browser-verification-fixtures.mts';
import { createSummitSearch } from '../../src/maps/standalone/place-search-model.ts';
import { createPlaceSearchQuota, type PlaceRequest } from '../../src/maps/standalone/place-search-online.ts';
import { createPlaceSearch, type PlaceSearchState } from '../../src/maps/standalone/place-search.ts';
import { deferred } from '../helpers/deferred.mts';

const endpoint = 'https://fixture.invalid/v1/place-search';
const date = '2026-11-29';
const localSearch = createSummitSearch([{ id: 2296, item: 'Q194057', name: 'Mount Rainier', latitude: 46.85,
    longitude: -121.76, elevation: 4392, prominence: 4027, unitedStates: true }], new Map(), date);
const row = { id: 42, kind: 'lake', name: 'Lake Serene', latitude: 47.8, longitude: -121.57, match: 0 };
const body = (results: Record<string, unknown>[]) => Response.json({ version: 1, dataset: date, truncated: false, results });

function setup(loadSummits = async () => localSearch, quota = createPlaceSearchQuota()) {
    let model: PlaceSearchState;
    const sends: Array<{ endpoint: string; init?: RequestInit; input: PlaceRequest; respond: (response: Response) => void }> = [];
    const search = createPlaceSearch({ endpoint, bias: () => ({ lat: 32, lon: 77 }), loadSummits, quota,
        fetcher: (url, init) => new Promise(resolve => sends.push({
            endpoint: String(url), init, input: JSON.parse(String(init?.body)) as PlaceRequest, respond: resolve,
        })),
    });
    search.subscribe(view => { model = view; });
    const wait = (description: string, check: () => boolean) => waitForCondition(check, { description, timeoutMs: 3000, intervalMs: 10 });
    return { search, model: () => model, sends, received: (index: number) => waitForCondition(() => sends[index],
        { description: 'place request ' + index, timeoutMs: 3000, intervalMs: 10 }), wait };
}

test('online search sends only consented name queries and explicit area, separating locality cache clauses', async () => {
    const { search, sends, received, model, wait } = setup();
    try {
        search.open();
        search.query('Lake Serene, near Lynnwood WA');
        await wait('local index ready', () => model().localState === 'ready');
        assert.equal(sends.length, 0);
        search.enable();
        const first = await received(0);
        assert.equal(first.endpoint, endpoint);
        assert.equal(first.init?.credentials, 'omit');
        assert.equal(first.init?.referrerPolicy, 'no-referrer');
        assert.equal(first.init?.redirect, 'error');
        assert.deepEqual(first.init?.headers, { 'Content-Type': 'text/plain' });
        assert.deepEqual(first.input, { version: 1, name: 'Lake Serene', locality: 'near Lynnwood WA' });
        first.respond(body([]));
        await wait('first lookup complete', () => model().online === 'ready');
        search.query('Lake Serene, near Lynnwood, WA');
        const second = await received(1);
        assert.equal(second.input.locality, 'near Lynnwood, WA');
        second.respond(body([row]));
        await wait('a result for the two locality clauses', () => model().hits[0]?.name === 'Lake Serene');
        for (const value of ['46.85N/121.76W', 'my location 46 -121', 'maps.app.goo.gl/fixture note', '13,762']) {
            search.query(value);
            search.submitShort();
            assert.notEqual(model().online, 'pending');
        }
        search.query('Lake Serene, near Lynnwood, WA');
        await wait('same query can reuse the cache', () => model().hits[0]?.name === 'Lake Serene');
        assert.equal(sends.length, 2);
        search.scope({ west: 178.5, east: 181, south: -22, north: -16 });
        const scoped = await received(2);
        assert.deepEqual(scoped.input.bounds, { west: 178.5, east: -179, south: -22, north: -16 });
        search.disable();
        assert.ok(scoped.init?.signal?.aborted);
        scoped.respond(body([row]));
        assert.equal(model().consent, false);
        assert.deepEqual(model().hits, []);
    } finally { search.dispose(); }
});

test('a highlighted remote summit keeps its result key when bundled data finishes', async () => {
    const load = deferred<typeof localSearch>();
    const { search, received, wait, model } = setup(() => load.promise);
    try {
        search.open();
        search.query('Mount Rainier');
        search.enable();
        const first = await received(0);
        first.respond(body([{ ...row, kind: 'mountain', name: 'Mount Rainier', peakbaggerId: 2296 }]));
        await wait('remote summit is available', () => model().hits[0]?.key === 'geo-42');
        search.freezeOrder();
        load.resolve(localSearch);
        await wait('local index has finished', () => model().localState === 'ready');
        assert.deepEqual(model().hits.map(hit => hit.key), ['geo-42']);
    } finally { search.dispose(); }
});

test('a superseded response still shares a 429 deadline and local editing continues', async () => {
    const quota = createPlaceSearchQuota();
    const { search, received, wait, model, sends } = setup(undefined, quota);
    try {
        search.open();
        search.query('Lake Serene');
        search.enable();
        const stale = await received(0);
        search.query('Mount Rainier');
        assert.ok(stale.init?.signal?.aborted);
        stale.respond(new Response(null, { status: 429, headers: { 'Retry-After': '10' } }));
        await wait('quota retained and local summit available', () => model().online === 'limited' && model().hits[0]?.key === 'peak-2296');
        assert.ok(await quota.current() > Date.now());
        assert.equal(model().canRetry, false);
        assert.equal(sends.length, 1);
    } finally { search.dispose(); }
});

test('a 429 whose deadline has just passed ends loading and can be retried', async t => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const quota = createPlaceSearchQuota(), retained = deferred<void>();
    const { search, received, wait, model } = setup(undefined, { ...quota, async retain(retryAt) {
        now = retryAt;
        await quota.retain(retryAt);
        retained.resolve();
    } });
    try {
        search.open();
        search.query('Lake Serene');
        search.enable();
        (await received(0)).respond(new Response(null, { status: 429, headers: { 'Retry-After': '1' } }));
        await retained.promise;
        assert.equal(model().online, 'limited');
        assert.equal(model().canRetry, true);
        search.retry();
        (await received(1)).respond(body([row]));
        await wait('successful retry', () => model().online === 'ready' && model().hits[0]?.key === 'geo-42');
    } finally { search.dispose(); }
});

test('endpoint retirement revokes page consent and preserves offline results', async () => {
    const { search, received, wait, model } = setup();
    try {
        search.open();
        search.query('Mount Rainier');
        search.enable();
        const first = await received(0);
        first.respond(new Response(null, { status: 410 }));
        await wait('retired online source and local results', () => model().online === 'retired' && model().hits[0]?.key === 'peak-2296');
        assert.equal(model().consent, false);
        search.query('Rainier');
        search.enable();
        assert.equal(model().offerOnline, false);
        assert.equal(model().online, 'retired');
    } finally { search.dispose(); }
});

test('offline guidance yields to local matches and never suggests an unreachable place type', async () => {
    const peaks = createSummitSearch([{ id: 1, item: 'Q1', name: 'Peak 17400', latitude: 35, longitude: 77,
        elevation: 5304, prominence: null, unitedStates: false }], new Map(), date);
    let model: PlaceSearchState | undefined;
    const search = createPlaceSearch({ endpoint: null, bias: () => null, loadSummits: async () => peaks, quota: createPlaceSearchQuota() });
    const unsubscribe = search.subscribe(view => { model = view; });
    try {
        search.open();
        await waitForCondition(() => model?.localState === 'ready', { description: 'local index ready', timeoutMs: 3000, intervalMs: 10 });
        search.query('Peak 17400');
        assert.deepEqual(model?.hits.map(hit => hit.name), ['Peak 17400']);
        assert.equal(model?.guidance, null, 'a matched number-heavy name shows no coordinate guidance');
        search.query('Peak 99999');
        assert.equal(model?.guidance, null, 'a word and a long number name a place');
        search.query('99999');
        assert.equal(model?.guidance, 'Enter latitude and longitude');
        // Numeric text keeps its coordinate guidance even beside a match.
        search.query('17400');
        assert.deepEqual(model?.hits.map(hit => hit.name), ['Peak 17400']);
        assert.equal(model?.guidance, 'Enter latitude and longitude');
        for (const value of ['lake', 'Mountain passes', 'glacier: Emmons']) {
            search.query(value);
            assert.equal(model?.guidance, 'Only summits and coordinates are searchable here.', value);
        }
        search.query('peaks');
        assert.equal(model?.guidance, 'Choose Search this area or add a region.');
    } finally { unsubscribe(); search.dispose(); }
});

test('canonical summit names answer before aliases, and a failed alias read retries on the next open', async () => {
    const rainier = { id: 2296, item: 'Q194057', name: 'Mount Rainier', latitude: 46.85, longitude: -121.76,
        elevation: 4392, prominence: 4027, unitedStates: true };
    const canonical = createSummitSearch([rainier], new Map(), date);
    const aliased = createSummitSearch([rainier], new Map([[2296, [2296, 'Washington, United States', ['Tahoma']] as const]]), date);
    const reads: Array<ReturnType<typeof deferred<typeof aliased | null>>> = [];
    let model: PlaceSearchState | undefined;
    const search = createPlaceSearch({ endpoint: null, bias: () => null, quota: createPlaceSearchQuota(),
        loadSummits: async () => canonical,
        loadAliases: () => { const read = deferred<typeof aliased | null>(); reads.push(read); return read.promise; } });
    const unsubscribe = search.subscribe(view => { model = view; });
    const names = () => model?.hits.map(hit => hit.name) ?? [];
    const wait = (description: string, check: () => boolean) => waitForCondition(check, { description, timeoutMs: 3000, intervalMs: 10 });
    try {
        search.open();
        await wait('canonical index', () => model?.localState === 'ready');
        search.query('Rainier');
        assert.deepEqual(names(), ['Mount Rainier']);
        assert.equal(model?.localState, 'ready');
        search.query('Tahoma');
        assert.deepEqual(names(), []);
        assert.equal(model?.localState, 'loading', 'empty results are provisional while aliases load');
        await wait('first alias read', () => reads.length === 1);
        reads[0].resolve(null);
        await wait('fallback to canonical names', () => model?.localState === 'ready');
        search.close(); search.open();
        assert.equal(reads.length, 2);
        assert.equal(model?.localState, 'loading');
        search.query('Rainier');
        assert.deepEqual(names(), ['Mount Rainier'], 'a failed alias read keeps the canonical index');
        search.query('Tahoma');
        assert.deepEqual(names(), []);
        reads[1].resolve(aliased);
        await wait('alias match', () => model?.hits[0]?.name === 'Mount Rainier');
        assert.equal(model?.localState, 'ready');
        search.close(); search.open();
        assert.equal(reads.length, 2, 'a loaded alias index is not read again');
    } finally { unsubscribe(); search.dispose(); }
});

test('bundled search cancels stale work, preserves coordinates and recovers on reopen without network access', async () => {
    const reads: { query: PlaceRequest; signal: AbortSignal; finish: (failed: boolean) => void }[] = [];
    let model: PlaceSearchState;
    let closed = 0;
    const search = createPlaceSearch({ endpoint: null, bias: () => null, loadSummits: async () => localSearch,
        quota: createPlaceSearchQuota(), fetcher: async () => assert.fail('unexpected network fetch'),
        bundled: {
            close() { closed++; },
            search: (query, _bias, signal) => new Promise(resolve => reads.push({ query, signal, finish(failed) {
                resolve(failed ? null : { date, rows: [], truncated: false });
            } })),
        },
    });
    search.subscribe(next => { model = next; });
    const read = (i: number) => waitForCondition(() => reads[i], { description: 'offline lookup ' + i });
    try {
        search.open();
        search.query('lake');
        assert.match(model!.guidance!, /Search this area/);
        search.scope({ west: 178, east: 181, south: -19, north: -16 });
        const first = await read(0);
        assert.equal(first.query.type, 'lake');
        assert.equal(first.query.bounds?.east, -179);
        search.query('46.85, -121.76');
        assert.ok(first.signal.aborted);
        first.finish(false);
        await Promise.resolve();
        assert.equal(model!.hits[0].kind, 'coordinate');
        assert.equal(model!.bundled, 'idle');
        search.scope(null);
        search.query('Rainier');
        (await read(1)).finish(true);
        await waitForCondition(() => model.bundled === 'failed', { description: 'offline failure' });
        assert.equal(model!.hits[0].name, 'Mount Rainier');
        assert.equal(model!.offerOnline, false);
        search.close();
        assert.equal(closed, 1);
        search.open();
        (await read(2)).finish(false);
        await waitForCondition(() => model.bundled === 'ready', { description: 'offline recovery' });
        search.query('Serene');
        const third = await read(3);
        search.composition();
        assert.ok(third.signal.aborted);
        third.finish(false);
        search.query('Serene');
        const fourth = await read(4);
        search.suspend();
        assert.ok(fourth.signal.aborted);
        fourth.finish(false);
        search.resume();
        (await read(5)).finish(false);
        await waitForCondition(() => model.bundled === 'ready', { description: 'resumed search' });
    } finally { search.dispose(); }
});
