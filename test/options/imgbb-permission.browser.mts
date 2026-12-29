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

test('ImgBB permission recovery only requests the upload host and rechecks the saved key after the prompt', async () => {
    const calls: object[] = [];
    let configured = true, permissionGranted = false;
    let finish: (granted: boolean) => void;
    const dom = await loadOptions({}, { prepareChrome: chrome => {
        chrome.permissions = {
            request: request => {
                calls.push(structuredClone(request));
                return new Promise<boolean>(resolve => { finish = resolve; });
            },
        };
        chrome.runtime.sendMessage = async (message: StubMessage) => {
            if (message.type?.startsWith('PHOTO_')) calls.push(structuredClone(message));
            return { ok: true, configured, permissionGranted };
        };
    } });
    const doc = dom.window.document;
    const grant = doc.getElementById('imgbb-grant');
    const input = doc.getElementById('imgbb-key');
    await waitFor(dom, () => !grant.hidden);
    input.value = 'unsaved-replacement';
    grant.focus();
    calls.length = 0;
    grant.click();
    const request = { origins: ['https://api.imgbb.com/*'] };
    assert.deepEqual(calls, [request], 'request synchronously within the gesture');
    doc.getElementById('imgbb-key-save').click();
    input.focus();
    configured = false;
    permissionGranted = true;
    finish!(true);
    await waitFor(dom, () => /No key saved/.test(doc.getElementById('imgbb-key-status').textContent));
    assert.deepEqual(calls, [request, { type: 'PHOTO_IMGBB_STATUS' }]);
    assert.equal(input.value, 'unsaved-replacement');
    assert.equal(doc.activeElement, input);
    assert.equal(grant.hidden, true);
    assert.equal(doc.getElementById('imgbb-key-remove').hidden, true);
});

test('ImgBB access stays granted when saving a replacement key fails', async () => {
    const dom = await loadOptions({}, { prepareChrome: chrome => {
        chrome.permissions = { request: async () => true };
        chrome.runtime.sendMessage = async (message: StubMessage) =>
            message.type === 'PHOTO_IMGBB_SAVE_KEY' ? { ok: false }
                : { ok: true, configured: true, permissionGranted: false };
    } });
    const doc = dom.window.document;
    const grant = doc.getElementById('imgbb-grant');
    await waitFor(dom, () => !grant.hidden);
    doc.getElementById('imgbb-key').value = 'abc123';
    doc.getElementById('imgbb-key-save').click();
    await waitFor(dom, () => /could not be saved/.test(doc.getElementById('imgbb-key-status').textContent));
    assert.equal(grant.hidden, true, 'do not offer an already granted permission');
    assert.equal(doc.getElementById('imgbb-key').value, 'abc123');
    assert.equal(doc.getElementById('imgbb-key-remove').hidden, false);
});

// Firefox refuses permissions.request() once the click handler has awaited
// anything, including permissions.contains(). The request must be the first
// call the Save click makes.
test('Save key asks for the ImgBB permission before anything awaits', async () => {
    const order: string[] = [];
    const dom = await loadOptions({}, { prepareChrome: chrome => {
        chrome.permissions = {
            contains: async () => { order.push('contains'); return false; },
            request: () => { order.push('request'); return Promise.resolve(true); },
        };
        chrome.runtime.sendMessage = async (message: StubMessage) => {
            if (message.type === 'PHOTO_IMGBB_SAVE_KEY') { order.push('save'); return { ok: true }; }
            return { ok: true, configured: false, permissionGranted: false };
        };
    } });
    const doc = dom.window.document;
    await waitFor(dom, () => /No key saved/.test(doc.getElementById('imgbb-key-status').textContent));
    doc.getElementById('imgbb-key').value = 'abcdef0123456789abcdef0123456789';
    order.length = 0;
    doc.getElementById('imgbb-key-save').click();
    assert.deepEqual(order, ['request'], 'the request runs synchronously inside the click');
    await waitFor(dom, () => /configured on this device/.test(doc.getElementById('imgbb-key-status').textContent));
    assert.deepEqual(order, ['request', 'save']);
});

test('a declined permission leaves the key unsaved with a way to retry', async () => {
    const saved: string[] = [];
    const dom = await loadOptions({}, { prepareChrome: chrome => {
        chrome.permissions = { contains: async () => false, request: () => Promise.resolve(false) };
        chrome.runtime.sendMessage = async (message: StubMessage) => {
            if (message.type === 'PHOTO_IMGBB_SAVE_KEY') saved.push(String(message.key));
            return { ok: true, configured: false, permissionGranted: false };
        };
    } });
    const doc = dom.window.document;
    await waitFor(dom, () => /No key saved/.test(doc.getElementById('imgbb-key-status').textContent));
    doc.getElementById('imgbb-key').value = 'abcdef0123456789abcdef0123456789';
    doc.getElementById('imgbb-key-save').click();
    await waitFor(dom, () => /choose Save key again/.test(doc.getElementById('imgbb-key-status').textContent));
    assert.deepEqual(saved, []);
});
