// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The packaged worker gives the Strava permission back whenever the
// experimental switch is off. A browser prompt can be answered after that.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const bundle = readFileSync(new URL('../../dist/background.js', import.meta.url), 'utf8');
const STRAVA = 'https://content-a.strava.com/*';
type Permissions = { origins?: string[] };
type StorageListener = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void;

const boot = (settings: object | 'unreadable') => {
    const local: Record<string, unknown> = settings === 'unreadable' ? {} : { bpbDeviceSettings: { schemaVersion: 1, settings } };
    const origins = new Set<string>(), added: ((permissions: Permissions) => void)[] = [], storage: StorageListener[] = [];
    const event = () => ({ addListener() {} });
    const context = vm.createContext({
        console: { ...console, error() {}, warn() {} }, Math, Date, URL, URLSearchParams, structuredClone, btoa, setTimeout, clearTimeout, AbortController,
        fetch: async () => ({ ok: true, text: async () => '' }),
    }) as Record<string, unknown>;
    context.globalThis = context; context.self = context;
    context.chrome = {
        storage: {
            sync: { get: async () => ({}), set: async () => {} },
            session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
            local: { get: async () => { if (settings === 'unreadable') throw new Error('Storage unavailable'); return structuredClone(local); }, set: async () => {} },
            onChanged: { addListener: (listener: StorageListener) => storage.push(listener) },
        },
        permissions: {
            contains: async ({ origins: wanted = [] }: Permissions) => wanted.length > 0 && wanted.every(origin => origins.has(origin)),
            remove: async ({ origins: gone = [] }: Permissions) => { for (const origin of gone) origins.delete(origin); return true; },
            onAdded: { addListener: (listener: (permissions: Permissions) => void) => added.push(listener) }, onRemoved: event(),
        },
        runtime: { id: 'test-extension', getURL: (resource: string) => `chrome-extension://test-extension/${resource}`, onMessage: event() },
        tabs: { onRemoved: event(), onUpdated: event(), onActivated: event() },
        scripting: { executeScript: async () => [] }, action: {}, alarms: { get: async () => undefined, create() {}, onAlarm: event() },
    };
    vm.runInContext(bundle, context, { filename: 'dist/background.js' });
    const settle = () => new Promise(resolve => setTimeout(resolve, 20));
    return {
        allowed: () => origins.has(STRAVA),
        async grant() { origins.add(STRAVA); for (const listener of added) listener({ origins: [STRAVA] }); await settle(); },
        async change(next: object) {
            const oldValue = local.bpbDeviceSettings; local.bpbDeviceSettings = { schemaVersion: 1, settings: next };
            for (const listener of storage) listener({ bpbDeviceSettings: { oldValue, newValue: structuredClone(local.bpbDeviceSettings) } }, 'local');
            await settle();
        },
    };
};
const store = (stravaHeatmap: boolean) => ({ developmentInstall: false, experimentalFeatures: { stravaHeatmap } });

test('access allowed after the switch was turned off is given back', async () => {
    const worker = boot(store(true));
    await worker.change(store(false)); await worker.grant();
    assert.equal(worker.allowed(), false);
});

test('turning the switch off gives back access that was already allowed', async () => {
    const worker = boot(store(true));
    await worker.grant(); assert.equal(worker.allowed(), true, 'access is kept while the switch is on');
    await worker.change(store(false)); assert.equal(worker.allowed(), false);
});

test('development installs and unreadable settings keep the access', async () => {
    for (const settings of [{ developmentInstall: true }, 'unreadable'] as const) {
        const worker = boot(settings); await worker.grant(); assert.equal(worker.allowed(), true, JSON.stringify(settings));
    }
});
