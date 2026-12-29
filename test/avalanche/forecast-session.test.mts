/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { canadianFixture, usCollection, usFixture, DAY } from '../helpers/avalanche-fixture.mts';
import { forecastRating } from '../../src/avalanche/forecast-core.ts';
import { FORECAST_PROVIDERS } from '../../src/avalanche/forecast-providers.ts';
import { createForecastSession } from '../../src/avalanche/forecast-session.ts';

const start = Date.parse('2026-12-29T06:00:00Z');
const json = (data: unknown, init?: ResponseInit) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' }, ...init });
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); };
const [CA, US] = FORECAST_PROVIDERS, BC = [-123.5, 49.5, -122.5, 50.5], COLORADO = [-107, 38, -106, 39];
function setup(t: TestContext, providers = [CA]) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: start });
    const calls: { url: string; init: RequestInit }[] = [], listeners = new Set<() => void>();
    const page = { visibilityState: 'visible' as DocumentVisibilityState,
        addEventListener: (_: string, listener: () => void) => { listeners.add(listener); }, removeEventListener: (_: string, listener: () => void) => { listeners.delete(listener); } };
    let changes = 0;
    const env = {
        calls, listeners, data: canadianFixture([{ id: 'coast', title: 'Coast', box: [-124, 49, -122, 51] }], start),
        reply: null as null | ((name: string, init: RequestInit) => Response | Promise<Response> | undefined),
        changes: () => changes,
        show(state: DocumentVisibilityState) { page.visibilityState = state; for (const listener of listeners) listener(); },
        async tick(ms: number) { t.mock.timers.tick(ms); await flush(); },
        session: null as unknown as ReturnType<typeof createForecastSession>,
    };
    env.session = createForecastSession({ document: page as unknown as Document, onChange: () => { changes++; },
        providers,
        fetchImpl: (async (input: string, init: RequestInit) => {
            calls.push({ url: input, init });
            const name = input.split('/').at(-1)!;
            return await env.reply?.(name, init) ?? json(name === 'map-layer' ? usCollection(usFixture()) : env.data[name as 'areas']);
        }) as typeof fetch });
    t.after(() => env.session.dispose());
    return env;
}

test('nothing is requested until the layer is on; then each provider once, anonymously', async t => {
    const env = setup(t, [CA, US]); await env.tick(DAY); assert.equal(env.calls.length, 0);
    env.session.update({ enabled: true }); assert.equal(env.session.status().pending, true); await flush();
    assert.deepEqual(env.calls.map(call => call.url).sort(), [...CA.urls, ...US.urls].sort());
    for (const { init } of env.calls) {
        assert.equal(init.credentials, 'omit'); assert.equal(init.referrerPolicy, 'no-referrer'); assert.equal(init.redirect, 'error'); assert.equal(init.cache, 'no-cache');
        assert.equal(init.headers, undefined, 'a custom header would need a preflight');
    }
    assert.equal(env.session.zones().length, 2); assert.deepEqual(env.session.status(), { pending: false, retrying: false, failed: [], missing: [], unloaded: [], partial: false, retryAt: 0 });
    // Reload: nothing failed, so every provider is asked once more.
    env.session.retry(); env.session.retry(); assert.equal(env.session.status().retrying, true); await flush(); assert.equal(env.calls.length, 8);
    assert.deepEqual([env.session.status().retrying, env.session.status().unloaded], [false, []]);
    // A refresh the user did not ask for stays quiet, also after one they did.
    env.reply = () => new Promise(() => {}); await env.tick(1800000); assert.equal(env.calls.length, 12); assert.equal(env.session.status().retrying, false);
});
test('visible maps refresh every 30 minutes; hidden ones wait and recheck validity on return', async t => {
    const env = setup(t); env.session.update({ enabled: true }); await flush();
    await env.tick(1799000); assert.equal(env.calls.length, 3); await env.tick(1000); assert.equal(env.calls.length, 6);
    env.show('hidden'); await env.tick(DAY); assert.equal(env.calls.length, 6);
    const before = env.changes(); env.show('visible'); assert.ok(env.changes() > before, 'repaints before the network answers'); await flush();
    assert.equal(env.calls.length, 9);
});
test('expiry repaints on time, then asks once for the next bulletin', async t => {
    const env = setup(t); env.data = canadianFixture([{ id: 'coast', title: 'Coast', box: [-124, 49, -122, 51], validUntil: start + 600000 }], start);
    env.session.update({ enabled: true }); await flush(); const before = env.changes();
    await env.tick(599000); assert.equal(env.changes(), before); await env.tick(1000);
    assert.equal(env.changes(), before + 1); assert.equal(env.calls.length, 3);
    await env.tick(120000); assert.equal(env.calls.length, 6, 'the next bulletin is not left for half an hour');
    await env.tick(1799000); assert.equal(env.calls.length, 6, 'a late bulletin is not polled for'); await env.tick(1000); assert.equal(env.calls.length, 9);
});
test('a page restored after expiry asks again and never shows the old rating as current', async t => {
    const env = setup(t); env.session.update({ enabled: true }); await flush(); env.session.update({ enabled: false });
    await env.tick(DAY); assert.equal(env.calls.length, 3); env.session.update({ enabled: true });
    assert.equal(forecastRating(env.session.zones()[0], Date.now()).expired, true); await flush(); assert.equal(env.calls.length, 6);
});
test('turning off cancels a load; turning on again reuses a recent answer', async t => {
    const env = setup(t); let signal: AbortSignal | null | undefined;
    env.reply = (_, init) => { signal = init.signal; return new Promise(() => {}); };
    env.session.update({ enabled: true }); await flush(); env.session.update({ enabled: false });
    assert.equal(signal!.aborted, true); assert.equal(env.session.zones().length, 0);
    env.reply = null; env.session.update({ enabled: true }); await flush(); assert.equal(env.calls.length, 6, 'a cancelled load is not an answer');
    env.session.update({ enabled: false }); await env.tick(60000); env.session.update({ enabled: true }); await flush();
    assert.equal(env.calls.length, 6); assert.equal(env.session.zones().length, 1);
});
test('a late reply after turning off cannot publish', async t => {
    const env = setup(t); const held: (() => void)[] = [];
    env.reply = name => new Promise(resolve => held.push(() => resolve(json(env.data[name as 'areas']))));
    env.session.update({ enabled: true }); await flush(); env.session.update({ enabled: false }); const before = env.changes();
    held.forEach(release => release()); await flush();
    assert.equal(env.changes(), before); assert.equal(env.session.zones().length, 0);
});
test('a failed refresh keeps loaded zones, retries after five minutes and on request', async t => {
    const env = setup(t); env.session.update({ enabled: true }); await flush();
    env.reply = () => json({}, { status: 503 }); await env.tick(1800000);
    assert.equal(env.session.zones().length, 1); assert.deepEqual(env.session.status().failed, [CA]); assert.deepEqual(env.session.status().missing, []);
    const failed = env.calls.length; env.reply = null; env.session.retry(); await flush();
    assert.equal(env.calls.length, failed + 3); assert.deepEqual(env.session.status().failed, []);
    env.reply = () => json({}, { status: 503 }); await env.tick(1800000); const again = env.calls.length; await env.tick(300000); assert.equal(env.calls.length, again + 3);
});
test('a rate limit is honored by refresh, Retry and an adopted cooldown', async t => {
    const env = setup(t); env.reply = () => json({}, { status: 429, headers: { 'retry-after': '3600' } });
    env.session.update({ enabled: true }); await flush(); const calls = env.calls.length;
    assert.equal(env.session.status().retryAt, start + 3600000);
    env.session.retry(); await env.tick(3500000); assert.equal(env.calls.length, calls); await env.tick(100000); assert.ok(env.calls.length > calls);
});
test('a deadline from another page holds back only its own provider', async t => {
    const env = setup(t, [CA, US]); env.session.adopt({ us: start + 60000 }); env.session.update({ enabled: true }); await flush();
    assert.deepEqual(env.calls.map(call => call.url), CA.urls); assert.deepEqual(env.session.cooldowns(), { us: start + 60000 });
    assert.deepEqual(env.session.status(COLORADO).missing, [US]); assert.deepEqual(env.session.status(BC).failed, []);
    await env.tick(60000); assert.equal(env.calls.at(-1)!.url, US.urls[0]); assert.deepEqual(env.session.status().failed, []); assert.deepEqual(env.session.cooldowns(), {});
});
test('a rate limit counts even when another reply failed first', async t => {
    const env = setup(t); env.reply = name => name === 'areas' ? json({}, { status: 503 }) : json({}, { status: 429, headers: { 'retry-after': '3600' } });
    env.session.update({ enabled: true }); await flush(); assert.deepEqual(env.session.cooldowns(), { ca: start + 3600000 });
});
test('Retry shows its progress, and one provider’s deadline does not block it for the other', async t => {
    const env = setup(t, [CA, US]);
    env.reply = name => name === 'map-layer' ? json({}, { status: 503 }) : json({}, { status: 429, headers: { 'retry-after': '3600' } });
    env.session.update({ enabled: true }); await flush(); assert.equal(env.session.status().retryAt, 0, 'the US would answer Retry now');
    env.reply = () => new Promise(() => {}); await env.tick(300000);
    assert.deepEqual([env.session.status(COLORADO).pending, env.session.status(COLORADO).retrying], [false, false], 'an automatic retry stays quiet');
    env.session.retry(); assert.equal(env.session.status(COLORADO).pending, true); assert.equal(env.session.status(BC).pending, false);
    assert.equal(env.session.status(BC).retryAt, start + 3600000);
});
test('Reload asks the providers of the view, whatever is failing elsewhere', async t => {
    const env = setup(t, [CA, US]); env.reply = name => name === 'map-layer' ? json({}, { status: 503 }) : undefined; env.session.update({ enabled: true }); await flush();
    const before = env.calls.length; env.session.retry(BC); assert.deepEqual(env.calls.slice(before).map(({ url }) => url), CA.urls); assert.equal(env.session.status(BC).retrying, true);
});
test('Retry after a failed refresh is visible but never blocks a reading', async t => {
    const env = setup(t); env.session.update({ enabled: true }); await flush();
    env.reply = () => json({}, { status: 503 }); await env.tick(1800000); env.reply = null; env.session.retry();
    assert.deepEqual([env.session.status().pending, env.session.status().retrying], [false, true]); await flush();
    assert.deepEqual([env.session.status().retrying, env.session.status().failed.length], [false, 0]);
});
test('a set split by an update is read once more, then reported', async t => {
    const env = setup(t); const other = canadianFixture([{ id: 'new', title: 'New', box: [-124, 49, -122, 51] }], start);
    let areas = 0; env.reply = name => name === 'areas' && areas++ === 0 ? json(other.areas) : undefined;
    env.session.update({ enabled: true }); await flush(); assert.equal(env.calls.length, 6); assert.equal(env.session.zones().length, 1);
    env.reply = name => name === 'areas' ? json(other.areas) : undefined; await env.tick(1800000);
    assert.equal(env.calls.length, 12); assert.deepEqual(env.session.status().failed, [CA]);
});
test('a stalled provider becomes a failure', async t => {
    const env = setup(t); env.reply = () => new Promise(() => {});
    env.session.update({ enabled: true }); await flush(); await env.tick(20000);
    assert.deepEqual(env.session.status().failed, [CA]); assert.equal(env.session.status().pending, false);
});
test('one provider’s trouble never delays, hides or is reported over the other', async t => {
    const env = setup(t, [CA, US]); let release = () => {}; const gate = new Promise<void>(resolve => { release = resolve; });
    env.reply = async name => { if (name === 'map-layer') return json(usCollection(usFixture())); await gate; return json({}, { status: 429, headers: { 'retry-after': '3600' } }); };
    env.session.update({ enabled: true }); await flush();
    assert.deepEqual(env.session.zones().map(zone => zone.id), ['us:3024'], 'the US draws while Canada is still loading');
    assert.equal(env.session.status(COLORADO).pending, false); assert.equal(env.session.status(BC).pending, true);
    await env.session.ready(new AbortController().signal, COLORADO);
    release(); await flush();
    assert.deepEqual(env.session.status(COLORADO).failed, []); assert.deepEqual(env.session.status(BC).missing, [CA]);
    assert.equal(env.session.status().partial, true); assert.equal(env.session.status(BC).partial, false);
    const calls = env.calls.length; await env.tick(1800000);
    assert.deepEqual(env.calls.slice(calls).map(call => call.url), US.urls, 'the US refreshes on time while Canada waits');
});
test('ready waits for the first answer only and yields to a closed menu', async t => {
    const env = setup(t); let release = () => {}; const gate = new Promise<void>(resolve => { release = resolve; });
    env.reply = async name => { await gate; return json(env.data[name as 'areas']); };
    env.session.update({ enabled: true }); let done = false; const wait = env.session.ready(new AbortController().signal).then(() => { done = true; });
    const closed = new AbortController(), other = env.session.ready(closed.signal); closed.abort(); await other;
    await flush(); assert.equal(done, false); release(); await wait; assert.equal(env.session.zones().length, 1);
    env.reply = () => new Promise(() => {}); await env.tick(1800000); await env.session.ready(new AbortController().signal);
});
test('dispose stops timers and listeners', async t => {
    const env = setup(t); env.session.update({ enabled: true }); await flush(); env.session.dispose();
    assert.equal(env.listeners.size, 0); await env.tick(DAY); assert.equal(env.calls.length, 3);
});
