// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import { createPeakMapTabOpener } from '../../src/background/peak-map-tab.ts';
import { PEAK_MAP_PAGE } from '../../src/maps/standalone/peak-map-path.ts';

test('only the popup opens or reuses a peak map, serialized within the current window', async () => {
    const getURL = (page: string) => `chrome-extension://bpb/${page}`;
    let windowId = 4, nextId = 7;
    const tabs = [{ id: 6, windowId: 5, url: getURL(PEAK_MAP_PAGE) }];
    const updates: number[] = [];
    const api = {
        runtime: { id: 'bpb', getURL },
        windows: { getCurrent: async () => ({ id: windowId }) },
        tabs: {
            query: async (query: { windowId: number }) => tabs.filter(tab => tab.windowId === query.windowId),
            create: async (create: { url: string; windowId: number }) => {
                const tab = { id: nextId++, ...create };
                tabs.push(tab); return tab;
            },
            update: async (id: number) => { updates.push(id); },
        },
    } as unknown as typeof chrome;
    const open = createPeakMapTabOpener(api);
    const popup = { id: 'bpb', url: getURL('popup/popup.html') };
    assert.deepEqual(await open({ ...popup, url: 'https://www.peakbagger.com/peak.aspx?pid=2296' }), { ok: false });
    assert.deepEqual(await open({ ...popup, frameId: 2, tab: { id: 1 } } as chrome.runtime.MessageSender), { ok: false });
    const [first, second] = await Promise.all([open(popup), open(popup)]);
    assert.deepEqual(first, { ok: true, tabId: 7 });
    assert.deepEqual(second, first);
    assert.deepEqual(await open(popup), first);
    windowId = 5;
    assert.deepEqual(await open(popup), { ok: true, tabId: 6 });
    assert.deepEqual(updates, [7, 6]);
    assert.equal(tabs.length, 2);
});
