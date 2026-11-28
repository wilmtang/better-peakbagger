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
const KEY = 'om-customer-key-0123456789';

type Reply = Record<string, unknown>;
type Handler = (message: StubMessage) => Reply | null | Promise<Reply | null>;
const page = async (handle: Handler, { local = {}, unreadableStorage = false }: { local?: Record<string, unknown>; unreadableStorage?: boolean } = {}) => {
    const sent: StubMessage[] = [];
    const dom = await loadOptions({}, { local, prepareChrome: chrome => {
        const fallback = chrome.runtime.sendMessage;
        chrome.runtime.sendMessage = async (message: StubMessage) => {
            if (String(message.type).startsWith('OPEN_METEO_')) { sent.push(message); return handle(message); }
            return fallback(message);
        };
        if (unreadableStorage) {
            const area = chrome.storage.local as { get: (keys: unknown) => Promise<unknown> };
            const get = area.get.bind(area);
            area.get = async keys => {
                if (keys === 'bpbOpenMeteoKeyed') throw new Error('storage unavailable');
                return get(keys);
            };
        }
    } });
    const doc = dom.window.document;
    const status = () => doc.getElementById('open-meteo-key-status')!;
    return { dom, doc, sent, status, detail: doc.getElementById('open-meteo-key-detail')!, input: doc.getElementById('open-meteo-key') as HTMLInputElement,
        save: doc.getElementById('open-meteo-key-save')!, remove: doc.getElementById('open-meteo-key-remove')! };
};

const box = (element: Element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) };
};

test('without a key, the row says weather uses the free service and offers no Remove', async () => {
    const p = await page(() => ({ ok: true, configured: false, issue: null }));
    await waitFor(p.dom, () => /free service/.test(p.status().textContent ?? ''));
    assert.equal(p.remove.hidden, true);
    assert.equal(p.input.type, 'password');
    assert.equal(p.input.getAttribute('aria-describedby'), 'open-meteo-key-desc open-meteo-key-status open-meteo-key-detail');
    assert.equal(p.detail.hidden, true);
    assert.match(p.doc.getElementById('open-meteo-key-desc')!.textContent ?? '', /works without a key/);
});

// Waits until the initial check has finished, whatever it shows, so a wrong
// result fails on the assertion rather than as a timeout.
const settled = (p: Awaited<ReturnType<typeof page>>) =>
    waitFor(p.dom, () => !/Checking this device/.test(p.status().textContent ?? ''));

// A worker that does not answer (restarting, or older than the page after an
// update) replies null. Whether a key is saved is still known from the flag
// stored beside it, so the no-key row never turns into an error.
test('an unanswered status check without a saved key still reads as the free service, not an error', async () => {
    const p = await page(() => null);
    await settled(p);
    assert.equal(p.status().textContent, 'Using Open-Meteo’s free service.');
    assert.equal(p.status().classList.contains('is-error'), false);
    assert.equal(p.remove.hidden, true, 'no key, so nothing to remove');
});

test('an unanswered status check with a saved key says a key is saved and keeps Remove available', async () => {
    const p = await page(() => null, { local: { bpbOpenMeteoKeyed: true } });
    await settled(p);
    // Only the worker can tell whether Open-Meteo still accepts the key, so
    // the row states what is known, in the neutral tone.
    assert.equal(p.status().textContent, 'An Open-Meteo key is saved on this device.');
    assert.equal(p.status().classList.contains('is-error'), false);
    assert.equal(p.status().classList.contains('is-set'), false);
    assert.equal(p.remove.hidden, false);
});

test('only an unreadable key state is an error, and it still offers Remove', async () => {
    const p = await page(() => ({ ok: false }), { unreadableStorage: true });
    await settled(p);
    assert.equal(p.status().textContent, 'The key could not be checked. Reload Settings and try again.');
    assert.equal(p.status().classList.contains('is-error'), true);
    assert.equal(p.remove.hidden, false);
});

test('Save checks the key, clears the field and keeps the actions anchored throughout', async () => {
    let release!: (reply: Reply) => void;
    const p = await page(message => message.type === 'OPEN_METEO_SAVE_KEY'
        ? new Promise<Reply>(resolve => { release = resolve; })
        : { ok: true, configured: false, issue: null });
    await waitFor(p.dom, () => /free service/.test(p.status().textContent ?? ''));
    const saveBefore = box(p.save);
    const slotBefore = box(p.remove.parentElement!);
    const rowBefore = box(p.save.closest('.row')!);
    p.input.value = `  ${KEY}  `;
    p.save.click();
    await waitFor(p.dom, () => /Checking the key/.test(p.status().textContent ?? ''));
    assert.equal(p.save.getAttribute('aria-busy'), 'true');
    assert.deepEqual(box(p.save), saveBefore, 'Save does not move while checking');
    p.save.click();
    assert.equal(p.sent.filter(message => message.type === 'OPEN_METEO_SAVE_KEY').length, 1, 'a busy Save does not send twice');
    release({ ok: true, configured: true, savedAt: '2026-11-25T12:00:00.000Z' });
    await waitFor(p.dom, () => /Using your Open-Meteo plan/.test(p.status().textContent ?? ''));
    assert.equal(p.sent.find(message => message.type === 'OPEN_METEO_SAVE_KEY')?.key, KEY);
    assert.equal(p.input.value, '');
    assert.equal(p.remove.hidden, false);
    assert.deepEqual(box(p.save), saveBefore, 'Save stays put after success');
    assert.deepEqual(box(p.remove.parentElement!), slotBefore, 'the Remove slot was reserved');
    assert.equal(box(p.save.closest('.row')!).height, rowBefore.height, 'the row does not grow on success');
});

test('a rejected key stays unsaved, keeps the typed value and shows Open-Meteo’s reason without moving the row', async () => {
    let release!: (reply: Reply) => void;
    const p = await page(message => message.type === 'OPEN_METEO_SAVE_KEY'
        ? new Promise<Reply>(resolve => { release = resolve; })
        : { ok: true, configured: false, issue: null });
    await waitFor(p.dom, () => /free service/.test(p.status().textContent ?? ''));
    const row = p.save.closest('.row')!, state = p.status().closest('.api-key-state')!;
    const before = { save: box(p.save), state: box(state), row: box(row) };
    p.input.value = KEY;
    p.input.dispatchEvent(new p.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitFor(p.dom, () => /Checking the key/.test(p.status().textContent ?? ''));
    assert.deepEqual({ save: box(p.save), state: box(state), row: box(row) }, before, 'pending state keeps the layout');
    release({ ok: false, error: { message: 'Open-Meteo didn’t accept this key: The supplied API key is invalid.' } });
    await waitFor(p.dom, () => /didn’t accept this key/.test(p.status().textContent ?? ''));
    assert.deepEqual({ save: box(p.save), state: box(state), row: box(row) }, before, 'the error fits the reserved status space');
    assert.equal(p.status().classList.contains('is-error'), true);
    assert.equal(p.input.value, KEY, 'the user can correct the typed key');
    assert.equal(p.remove.hidden, true);
});

test('a malformed key is caught before any request', async () => {
    const p = await page(() => ({ ok: true, configured: false, issue: null }));
    await waitFor(p.dom, () => /free service/.test(p.status().textContent ?? ''));
    p.input.value = 'has a space';
    p.save.click();
    await waitFor(p.dom, () => /with no spaces/.test(p.status().textContent ?? ''));
    assert.equal(p.sent.some(message => message.type === 'OPEN_METEO_SAVE_KEY'), false);
    assert.equal(p.doc.activeElement, p.input);
});

test('a declined API is explained in one sentence with Open-Meteo’s reason below, and Remove key returns to the free service', async () => {
    let configured = true;
    const p = await page(message => {
        if (message.type === 'OPEN_METEO_REMOVE_KEY') { configured = false; return { ok: true }; }
        return { ok: true, configured, issue: configured ? { at: '2026-11-25T12:00:00.000Z', status: 400, route: 'history', reason: 'Your plan does not include the Historical Weather API' } : null };
    });
    await waitFor(p.dom, () => /declined this key for ascent-day history/.test(p.status().textContent ?? ''));
    assert.equal(p.status().classList.contains('is-error'), true);
    assert.equal(p.detail.hidden, false);
    assert.equal(p.detail.textContent, 'Open-Meteo said: “Your plan does not include the Historical Weather API”');
    const state = p.status().closest('.api-key-state')!;
    const sizer = state.querySelector('[aria-hidden="true"]')!;
    assert.ok(box(p.status()).height <= box(sizer).height + 1, 'the issue sentence fits the reserved status space');
    // A focus refresh with the same state does not rewrite the live region.
    const node = p.status().firstChild;
    p.dom.window.dispatchEvent(new p.dom.window.Event('focus'));
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(p.status().firstChild, node, 'unchanged status text is not re-announced');
    p.remove.focus();
    p.remove.click();
    await waitFor(p.dom, () => /free service\.$/.test(p.status().textContent ?? '') && p.remove.hidden);
    assert.equal(p.doc.activeElement, p.save, 'focus moves to Save when Remove disappears');
    assert.equal(p.detail.hidden, true);
});
