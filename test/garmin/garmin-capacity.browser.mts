/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GARMIN_ALARM } from '../../src/garmin/garmin-imports.ts';
import { garminImportsHarness, readyItem } from '../helpers/garmin-imports-harness.mts';

test('a full Garmin inbox resumes at Undo expiry without another inbox visit', async () => {
    const name = `garmin-capacity-${crypto.randomUUID()}`;
    const rows = ['12', '13'].map(id => ({ id, owner: '123', date: '2026-10-23', type: 'hiking' }));
    const h = await garminImportsHarness({ rows, database: {
        open: (_database: string, version?: number) => globalThis.indexedDB.open(name, version),
    } });
    try {
        await h.store.mutate(state => {
            for (let i = 1000; i < 1199; i++) state.items[i] = readyItem(String(i));
        });
        await h.imports.check();
        const paused = await h.imports.store.read();
        assert.equal(paused.error?.code, 'capacity');
        assert.equal(paused.scan?.offset, 0);
        assert.equal(paused.lastCheck, 0);
        assert.equal((await h.imports.store.summary()).pending, 200);
        assert.equal(h.alarms.size, 0);
        const alarm = () => (h.alarms.get(GARMIN_ALARM) as chrome.alarms.AlarmCreateInfo | undefined)?.when;
        assert.equal((await h.send('GARMIN_DISMISS', '12')).ok, true);
        assert.equal(alarm(), h.now() + 60000, 'wake at the end of the Undo window');
        assert.equal((await h.send('GARMIN_UNDO', '12')).ok, true);
        assert.equal(h.alarms.size, 0);
        await h.send('GARMIN_DISMISS', '12');
        await h.store.close();
        h.alarms.clear();
        await h.imports.reconcile();
        assert.equal(alarm(), h.now() + 60000);
        assert.equal((await h.imports.store.summary()).pending, 199);
        await h.imports.store.mutate(state => { state.retryAt = h.now() + 90000; });
        await h.imports.reconcile();
        assert.equal(alarm(), h.now() + 90000, 'respect the provider cooldown');
        h.advance(90000);
        await h.imports.check(false, true);
        const resumed = await h.imports.store.read();
        assert.equal(resumed.items['12'], undefined);
        assert.equal(resumed.receipts['12'].dismissed, true);
        assert.equal(resumed.items['13'].phase, 'ready');
        assert.equal(resumed.scan, null);
        assert.ok(resumed.lastCheck);
        assert.equal((await h.imports.store.summary()).pending, 200);
        assert.equal(h.counts.preparations, 2);
    } finally {
        await h.store.close();
        globalThis.indexedDB.deleteDatabase(name);
    }
});
