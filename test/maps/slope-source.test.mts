// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSettingsStore, type SettingsStorageListener } from '../../src/settings/settings.ts';
import { watchSlopeSource } from '../../src/maps/slope-source.ts';

const KEY = 'bpbDeviceSettings';
function setup() {
    let stored: unknown = { schemaVersion: 1, settings: { slopeSource: 'aws' } }, failing = false, notify!: SettingsStorageListener;
    const area = (key: string | null) => ({
        async get() { if (failing) throw new Error('unreadable'); return key ? { [key]: stored } : {}; },
        async set() {}, async remove() {},
    });
    const store = createSettingsStore({ area: area(null), localArea: area(KEY),
        onChanged: { addListener(listener) { notify = listener; }, removeListener() {} } });
    const heard: [string | null, boolean][] = [];
    const watch = watchSlopeSource(store, (source, failed) => heard.push([source, failed]));
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    const save = (slopeSource: string) => { stored = { schemaVersion: 1, settings: { slopeSource } }; };
    return { heard, watch, settle, save, fail: (value: boolean) => { failing = value; },
        async change(slopeSource: string) { save(slopeSource); await notify({ [KEY]: { newValue: stored } }, 'local'); await settle(); } };
}

test('a page restored after a missed change still follows a switch back to its first source', async () => {
    const env = setup(); await env.settle(); assert.deepEqual(env.heard.at(-1), ['aws', false]);
    // The cached page receives no event for this one.
    env.save('usgs'); env.watch.refresh(); await env.settle(); assert.deepEqual(env.heard.at(-1), ['usgs', false]);
    await env.change('aws'); assert.deepEqual(env.heard.at(-1), ['aws', false]);
});

test('a change that cannot be read stops shading instead of keeping the old provider', async () => {
    const env = setup(); await env.settle();
    env.fail(true); await env.change('usgs'); assert.deepEqual(env.heard.at(-1), [null, true]);
    env.fail(false); env.watch.refresh(); await env.settle(); assert.deepEqual(env.heard.at(-1), ['usgs', false]);
    env.watch.dispose(); const count = env.heard.length; await env.change('aws'); assert.equal(env.heard.length, count);
});
