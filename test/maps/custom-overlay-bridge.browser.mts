/// <reference lib="dom" />
// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { FixtureDom, builtBundle } from '../helpers/fixture-dom.mts';

const bundle = await builtBundle('content/custom-overlays-bridge.js');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('the page can only save a readable overlay order for its own map while someone uses the menu', async () => {
    const dom = new FixtureDom('<!doctype html><body><p></p><div class="bpb-map-layers"><button></button></div></body>', { url: 'https://www.peakbagger.com/map/MasterMap.aspx', runScripts: 'outside-only' });
    const win = dom.window as unknown as Omit<Window & typeof globalThis, 'chrome'> & { chrome: unknown };
    const saved: Record<string, unknown>[] = [], heard: Record<string, unknown>[] = [];
    let answer: () => Promise<unknown> = async () => ({ ok: true });
    win.chrome = { runtime: { getURL: (path: string) => `chrome-extension://test/${path}`, sendMessage: (message: Record<string, unknown>) => {
        if (message.type !== 'CUSTOM_OVERLAYS_ARRANGE') return Promise.resolve({ ok: true, registry: { schemaVersion: 1, revision: 0, sources: [] }, preferences: {} });
        saved.push(message); return answer();
    } }, storage: { onChanged: { addListener() {}, removeListener() {} } } };
    (win as unknown as { postMessage: (value: Record<string, unknown>) => void }).postMessage = value => { heard.push(value); };
    // Only the browser can make a trusted event, so hand one to the listeners.
    const listeners: [string, (event: unknown) => void][] = [], listen = win.document.addEventListener.bind(win.document);
    win.document.addEventListener = ((type: string, handler: (event: unknown) => void, options?: boolean) => { listeners.push([type, handler]); listen(type, handler, options); }) as typeof win.document.addEventListener;
    const use = (selector: string, isTrusted: boolean) => { for (const [type, handler] of listeners) if (type === 'pointerup') handler({ type, isTrusted, target: win.document.querySelector(selector) }); };
    win.eval(bundle);
    const send = (detail: Record<string, unknown>, origin = win.location.origin) => win.dispatchEvent(new win.MessageEvent('message',
        { source: win as unknown as Window, origin, data: { __bpbCustomOverlays: true, dir: 'toCS', ...detail } }));
    const order = ['sentinel', 'custom:0537a032-271c-4d11-9b8c-0edc566b47c1', 'slope'];
    const arrange = async (detail: Record<string, unknown> = {}, origin?: string) => { send({ type: 'arrange', mapId: 'map-1', requestId: 'one', order, ...detail }, origin); await tick(); };
    const replies = () => heard.splice(0).filter(message => message.type === 'arranged').map(({ mapId, requestId, ok }) => ({ mapId, requestId, ok }));
    try {
        await arrange(); assert.equal(saved.length, 0, 'an unknown map saves nothing');
        send({ type: 'get', mapId: 'map-1' }); await tick();
        await arrange(); use('button', false); use('p', true); await arrange(); win.document.querySelector('button')!.click(); await arrange();
        assert.equal(saved.length, 0, 'a script cannot rearrange overlays by itself'); assert.deepEqual(replies().map(({ ok }) => ok), [false, false, false]);
        use('button', true);
        for (const bad of [{ order: ['wildfire'] }, { order: ['slope', 'slope'] }, { order: 'slope' }, { order: ['custom:x'] }, { requestId: 'x'.repeat(100) }, { requestId: 7 }]) await arrange(bad);
        await arrange({}, 'https://example.com');
        assert.equal(saved.length, 0, 'invalid or foreign requests never reach the background'); assert.deepEqual(replies(), []);
        await arrange({ extra: 'dropped' });
        assert.deepEqual(structuredClone(saved), [{ type: 'CUSTOM_OVERLAYS_ARRANGE', order }], 'only the order is forwarded');
        assert.deepEqual(replies(), [{ mapId: 'map-1', requestId: 'one', ok: true }]);
        for (const failure of [async () => ({ ok: false }), async () => undefined, async () => { throw new Error('worker stopped'); }]) {
            answer = failure; await arrange({ requestId: 'two' });
            assert.deepEqual(replies(), [{ mapId: 'map-1', requestId: 'two', ok: false }], 'a failed save is reported so Retry can appear');
        }
        const real = Date.now, count = saved.length;
        try { (win as unknown as { Date: DateConstructor }).Date.now = () => real() + 16000; await arrange(); } finally { (win as unknown as { Date: DateConstructor }).Date.now = real; }
        assert.equal(saved.length, count, 'and that permission runs out');
    } finally { win.dispatchEvent(new win.PageTransitionEvent('pagehide')); win.close(); }
});
