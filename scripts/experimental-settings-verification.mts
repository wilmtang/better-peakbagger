/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Settings → General → Experimental in a real packaged page. The verifiers load
// an unpacked or temporary build, so the browser itself must report a
// development install; the store view then uses the same page.

import assert from 'node:assert/strict';
import { waitForCondition as untypedWaitForCondition } from './browser-verification-fixtures.mts';

const waitForCondition = untypedWaitForCondition as unknown as <T>(read: () => Promise<T>, options: { description: string; isReady: (value: T) => boolean }) => Promise<T>;
interface DeviceRecord { settings?: { experimentalFeatures?: Record<string, boolean>; [key: string]: unknown }; [key: string]: unknown }
interface ExperimentalDriver {
    evaluate(fn: (arg: never) => unknown, arg?: unknown): Promise<unknown>;
    navigate(hash: string): Promise<unknown>;
    resize(width: number, height: number): Promise<unknown>;
    press(selector: string): Promise<unknown>;
    configure(prefs: object): Promise<unknown>;
    screenshot?: ((name: string) => Promise<unknown>) | undefined;
}

const readState = async () => {
    const { storage } = (globalThis as { browser?: typeof chrome }).browser || globalThis.chrome;
    const box = (node: Element) => {
        const { left, top, right, bottom } = node.getBoundingClientRect();
        return { left, top, right, bottom };
    };
    const popup = document.getElementById('experimental-info')!;
    const { bpbDeviceSettings } = await storage.local.get<{ bpbDeviceSettings?: DeviceRecord }>('bpbDeviceSettings');
    const { bpbSettings } = await storage.sync.get<{ bpbSettings?: Record<string, unknown> }>('bpbSettings');
    return {
        switches: [...document.querySelectorAll<HTMLInputElement>('#experimental-features input')]
            .filter(input => input.getClientRects().length)
            .map(({ id, checked, disabled }) => ({ id, checked, disabled })),
        note: document.getElementById('experimental-development-note')!.getClientRects().length > 0,
        stored: (bpbDeviceSettings?.settings?.experimentalFeatures ?? {}),
        synced: Object.keys(bpbSettings ?? {}),
        card: box(document.getElementById('experimental-features')!), button: box(document.getElementById('experimental-info-button')!),
        popup: box(popup), open: popup.matches(':popover-open'),
        viewport: { width: innerWidth, height: innerHeight },
        overflow: document.documentElement.scrollWidth > innerWidth,
    };
};
type State = Awaited<ReturnType<typeof readState>>;

export async function verifyExperimentalSettings({ evaluate, navigate, resize, press, configure, screenshot }: ExperimentalDriver) {
    const read = () => evaluate(readState) as Promise<State>;
    const until = (description: string, isReady: (state: State) => boolean) => waitForCondition(read, { description, isReady });
    const setInstall = (developmentInstall: boolean) => evaluate((async (value: boolean) => {
        const { storage } = (globalThis as { browser?: typeof chrome }).browser || globalThis.chrome;
        const { bpbDeviceSettings } = await storage.local.get<{ bpbDeviceSettings?: DeviceRecord }>('bpbDeviceSettings');
        await storage.local.set({ bpbDeviceSettings: { ...bpbDeviceSettings, settings: { ...bpbDeviceSettings?.settings, developmentInstall: value } } });
    }) as (arg: never) => unknown, developmentInstall);

    await resize(1000, 760); await navigate('#general-experimental');
    const development = await until('the browser reports a development install', state => state.note);
    assert(development.switches.length && development.switches.every(({ checked, disabled }) => checked && disabled),
        `A development install keeps every experimental feature on: ${JSON.stringify(development.switches)}`);
    await screenshot?.('experimental-development');
    try {
        await setInstall(false);
        const store = await until('store installs unlock the switches', state => !state.note && state.switches.every(({ disabled }) => !disabled));
        for (const { id, checked } of store.switches) for (const on of [!checked, checked]) {
            await press(`#${id}`);
            const saved = await until(`${id} saves on this device`, state => state.stored[id.replace('experimental-', '')] === on);
            assert.equal(saved.switches.find(input => input.id === id)?.checked, on);
            assert(!saved.synced.some(key => ['experimentalFeatures', 'developmentInstall'].includes(key)), 'Browser sync must not receive experimental choices');
        }
        for (const theme of ['light', 'dark']) for (const width of [1000, 480]) {
            await configure({ theme }); await resize(width, 760); await navigate('#general-experimental');
            const closed = await until('the store view renders', state => !state.note && state.switches.length > 0 && !state.open);
            assert(closed.button.right - closed.button.left >= 24 && closed.button.bottom - closed.button.top >= 24, 'The info button needs a usable target');
            assert.equal(closed.overflow, false);
            await press('#experimental-info-button');
            const open = await until('the info popup opens', state => state.open), detail = JSON.stringify({ closed, open });
            assert.deepEqual([open.card, open.button], [closed.card, closed.button], `The popup must not move the page: ${detail}`);
            assert(open.popup.left >= 0 && open.popup.top >= 0 && open.popup.right <= open.viewport.width && open.popup.bottom <= open.viewport.height,
                `The popup must fit the window: ${detail}`);
            await screenshot?.(`experimental-popup-${theme}-${width}`);
            await press('#experimental-info-button'); await until('the info popup closes', state => !state.open);
        }
        await press('#experimental-info-button'); await until('the info popup reopens', state => state.open);
        await evaluate(() => document.querySelector<HTMLAnchorElement>('#experimental-info a')!.click());
        await until('following the popup link closes it', state => !state.open);
        assert.equal(await evaluate(() => location.hash), '#github-settings-backup');
    } finally { await setInstall(true); }
    return { switches: development.switches.length, layouts: 4 };
}
