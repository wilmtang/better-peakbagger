// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import test from 'node:test';
import assert from 'node:assert/strict';
import { openMeteoKey as Key } from '../../src/weather/open-meteo-key.ts';
import { openMeteoAuth as OpenMeteoAuth } from '../../src/weather/open-meteo-auth.ts';

test('Open-Meteo keys are opaque URL-safe tokens of a bounded size', () => {
    assert.equal(Key.clean('  abc123DEF  '), 'abc123DEF');
    assert.equal(Key.clean('a.b_c~d-e'), 'a.b_c~d-e');
    for (const value of ['short', 'has space inside', 'key&apikey=x', 'key#frag', 'é-key-value', 'x'.repeat(257), 42, null]) {
        assert.equal(Key.clean(value), null, String(value));
    }
});

test('each free data endpoint maps to its customer host with the key appended', () => {
    const cases = [
        ['https://api.open-meteo.com/v1/forecast?latitude=1&longitude=2', 'customer-api.open-meteo.com', '/v1/forecast'],
        ['https://archive-api.open-meteo.com/v1/archive?latitude=1', 'customer-archive-api.open-meteo.com', '/v1/archive'],
        ['https://historical-forecast-api.open-meteo.com/v1/forecast?latitude=1', 'customer-historical-forecast-api.open-meteo.com', '/v1/forecast'],
        ['https://air-quality-api.open-meteo.com/v1/air-quality?latitude=1', 'customer-air-quality-api.open-meteo.com', '/v1/air-quality'],
    ] as const;
    for (const [free, host, path] of cases) {
        assert.equal(Key.isKeyedUrl(free), true, free);
        const keyed = new URL(Key.customerUrl(free, 'secret-key-1') ?? '');
        assert.equal(keyed.hostname, host);
        assert.equal(keyed.pathname, path);
        assert.equal(keyed.searchParams.get('apikey'), 'secret-key-1');
        assert.equal(keyed.searchParams.get('latitude'), '1');
    }
});

test('metadata, unknown and hostile URLs are never keyed', () => {
    for (const url of [
        'https://api.open-meteo.com/data/ncep_gfs013/static/meta.json',
        'http://api.open-meteo.com/v1/forecast',
        'https://api.open-meteo.com:444/v1/forecast',
        'https://user@api.open-meteo.com/v1/forecast',
        'https://api.open-meteo.com/v1/forecast?apikey=someone-else',
        'https://api.open-meteo.com/v1/forecast#x',
        'https://api.open-meteo.com/v1/archive',
        'https://customer-api.open-meteo.com/v1/forecast',
        'https://api.open-meteo.com.example.com/v1/forecast',
        'https://example.com/v1/forecast',
        'not a url',
    ]) {
        assert.equal(Key.isKeyedUrl(url), false, url);
        assert.equal(Key.customerUrl(url, 'secret-key-1'), null, url);
    }
    assert.equal(Key.customerUrl('https://api.open-meteo.com/v1/forecast', 'bad key'), null);
});

test('declined-key classification covers auth statuses and key or plan reasons only', () => {
    assert.equal(Key.isDeclined(401, null), true);
    assert.equal(Key.isDeclined(403, null), true);
    assert.equal(Key.isDeclined(400, 'The supplied API key is invalid.'), true);
    assert.equal(Key.isDeclined(400, 'Your subscription does not include this API'), true);
    assert.equal(Key.isDeclined(400, 'Parameter \'hourly\' is invalid'), false);
    assert.equal(Key.isDeclined(400, null), false);
    assert.equal(Key.isDeclined(429, 'API key rate limited'), false);
    assert.equal(Key.isDeclined(200, null), false);
    assert.equal(Key.errorReason('{"error":true,"reason":"The supplied API key is invalid."}'), 'The supplied API key is invalid.');
    assert.equal(Key.errorReason('{"reason":"line\\nbreak"}'), 'line break');
    assert.equal(Key.errorReason('not json'), null);
    assert.equal(Key.errorReason(`{"reason":"${'x'.repeat(5000)}"}`), null);
    assert.equal(Key.errorReason('{"reason":"Key secret-key-1 expired"}', 'secret-key-1'), 'Key … expired');
    for (const status of [400, 401, 402, 403]) assert.equal(Key.shouldUseFreeService(status), true, String(status));
    for (const status of [200, 404, 429, 500, 503]) assert.equal(Key.shouldUseFreeService(status), false, String(status));
});

test('each keyed URL belongs to one plan API', () => {
    assert.equal(Key.route('https://api.open-meteo.com/v1/forecast?x=1'), 'forecast');
    assert.equal(Key.route('https://archive-api.open-meteo.com/v1/archive'), 'history');
    assert.equal(Key.route('https://historical-forecast-api.open-meteo.com/v1/forecast'), 'history');
    assert.equal(Key.route('https://air-quality-api.open-meteo.com/v1/air-quality'), 'air-quality');
    assert.equal(Key.route('https://api.open-meteo.com/data/x/static/meta.json'), null);
    assert.equal(Key.isRoute('history'), true);
    assert.equal(Key.isRoute('toString'), false);
});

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

test('the key store writes the content-script flag with the key and ties issues to that key', async () => {
    const area = memoryArea();
    const store = OpenMeteoAuth.createKeyStore(area);
    assert.equal(await store.read(), null);
    await store.setKey('first-key-123', '2026-11-25T10:00:00.000Z');
    assert.equal(area.values[OpenMeteoAuth.FLAG_KEY], true);
    assert.deepEqual(await store.read(), { key: 'first-key-123', savedAt: '2026-11-25T10:00:00.000Z' });

    assert.equal(await store.recordIssue({ status: 401, reason: 'expired', route: 'history', at: '2026-11-25T11:00:00.000Z' }, 'other-key-123'), false);
    assert.equal(await store.readIssue(), null);
    assert.equal(await store.recordIssue({ status: 401, reason: 'expired', route: 'history', at: '2026-11-25T11:00:00.000Z' }, 'first-key-123'), true);
    assert.equal((await store.readIssue())?.reason, 'expired');
    assert.equal(await store.clearIssue('forecast', 'first-key-123'), false, 'success on another API keeps the note');
    assert.equal((await store.readIssue())?.route, 'history');
    await store.replace({ key: 'first-key-123', savedAt: '2026-11-25T10:00:00.000Z' });
    assert.equal((await store.readIssue())?.route, 'history', 'restoring the same record (a rollback) keeps its note');
    assert.equal(await store.clearIssue('history', 'first-key-123'), true);
    assert.equal(await store.readIssue(), null);
    await store.recordIssue({ status: 401, reason: 'expired', route: 'history', at: '2026-11-25T11:00:00.000Z' }, 'first-key-123');

    await store.setKey('second-key-123', '2026-11-25T12:00:00.000Z');
    assert.equal(await store.readIssue(), null, 'a replaced key starts without the old issue');

    await store.clear();
    assert.deepEqual(area.values, {});
    await assert.rejects(store.setKey('bad key'), /invalid/);
});
