// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
// @browser-origin https://options.better-peakbagger.test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadOptions as untypedLoadOptions, registerCleanup } from '../helpers/options-page.mts';
import { waitFor } from '../helpers/fixture-page.mts';
import type { LoadPage, StubMessage } from '../helpers/page-types.mts';

registerCleanup();

const loadOptions = untypedLoadOptions as unknown as LoadPage;
const ERROR = 'The key could not be checked. Reload Settings and try again.';

// A worker that does not answer (restarting, or older than the page after an
// update) replies null. Settings then reads the non-secret flag the worker
// keeps beside the key, so no key never turns into an error.
const page = async ({ local = {}, permission = true, unreadableStorage = false }:
    { local?: Record<string, unknown>; permission?: boolean; unreadableStorage?: boolean } = {}) => {
    const dom = await loadOptions({}, { local, prepareChrome: chrome => {
        const fallback = chrome.runtime.sendMessage;
        chrome.runtime.sendMessage = async (message: StubMessage) =>
            String(message.type).startsWith('PHOTO_IMGBB_') ? null : fallback(message);
        chrome.permissions = { contains: async () => permission, request: () => Promise.resolve(permission) };
        if (unreadableStorage) {
            const area = chrome.storage.local as { get: (keys: unknown) => Promise<unknown> };
            const get = area.get.bind(area);
            area.get = async keys => {
                if (keys === 'bpbImgbbKeyed') throw new Error('storage unavailable');
                return get(keys);
            };
        }
    } });
    const doc = dom.window.document;
    const status = doc.getElementById('imgbb-key-status')!;
    const remove = doc.getElementById('imgbb-key-remove')!;
    // Waits until the first check has finished, whatever it shows, so a wrong
    // result fails on the assertion rather than as a timeout.
    await waitFor(dom, () => !/Checking this device/.test(status.textContent ?? ''));
    return { dom, chrome: dom.chrome, status, remove, grant: doc.getElementById('imgbb-grant')! };
};

test('an unanswered ImgBB status check without a saved key reads as no key, not an error', async () => {
    const p = await page({ local: { bpbImgbbKeyed: false } });
    assert.equal(p.status.textContent, 'No key saved on this device.');
    assert.equal(p.status.classList.contains('is-error'), false);
    assert.equal(p.remove.hidden, true, 'no key, so nothing to remove');
    assert.equal(p.grant.hidden, true);
});

test('an unanswered ImgBB status check with a saved key reports it and its permission', async () => {
    const ready = await page({ local: { bpbImgbbKeyed: true } });
    assert.equal(ready.status.textContent, 'ImgBB is configured on this device.');
    assert.equal(ready.remove.hidden, false);
    assert.equal(ready.grant.hidden, true);
    const blocked = await page({ local: { bpbImgbbKeyed: true }, permission: false });
    assert.equal(blocked.status.textContent, 'Key saved. Uploads need access to api.imgbb.com.');
    assert.equal(blocked.remove.hidden, false);
    assert.equal(blocked.grant.hidden, false);
});

test('an ImgBB key state nothing has recorded, or storage cannot read, stays an error with Remove', async () => {
    for (const options of [{}, { local: { bpbImgbbKeyed: true }, unreadableStorage: true }]) {
        const p = await page(options);
        assert.equal(p.status.textContent, ERROR);
        assert.equal(p.status.classList.contains('is-error'), true);
        assert.equal(p.remove.hidden, false);
        assert.equal(p.grant.hidden, true);
    }
});

test('when a just-started worker records the ImgBB flag after the first check, Settings updates to it', async () => {
    const p = await page();
    assert.equal(p.status.textContent, ERROR);
    await p.chrome.storage.local.set({ bpbImgbbKeyed: false });
    await waitFor(p.dom, () => p.status.textContent === 'No key saved on this device.');
    assert.equal(p.status.classList.contains('is-error'), false);
    assert.equal(p.remove.hidden, true);
});
